"""Bridge a trusted, already running policy to the viewer, without importing user code.

The browser supplies only an opaque local registration id. It never selects a port,
file path, module, command or weights. A match owns one connection and one policy.
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import re
import secrets
import socket
import struct
import threading
from collections.abc import Callable
from contextlib import closing, contextmanager
from itertools import islice
from pathlib import Path

from .encoding import OBSERVATION_VERSION, encode, preset_rows
from .model_play import Model, select_model_action
from .viewer_portraits import _directory, _read

FORMAT = "weishu-agent/1"
_REGISTRY = Path(__file__).resolve().parents[2] / "build" / "viewer-agents"
_MAX_PACKET = 4 * 1024 * 1024
_ID = re.compile("[0-9a-f]{32}")
_KEY = re.compile("[0-9a-f]{64}")
_LOCAL = "127.0.0.1"


class AdapterError(ValueError):
    """Only fixed, public messages may cross the process boundary."""


def valid_name(name):
    return (
        isinstance(name, str)
        and 1 <= len(name) <= 48
        and name == name.strip()
        and name.isprintable()
        and not any(x in name for x in '<>\\/"')
        and not any(0xD800 <= ord(c) <= 0xDFFF for c in name)
    )


def _send(stream, payload):
    body = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    if len(body) > _MAX_PACKET:
        raise AdapterError("观测超过本地适配器容量。")
    stream.sendall(struct.pack(">I", len(body)) + body)


def _exact(stream, n):
    parts = bytearray()
    while len(parts) < n:
        chunk = stream.recv(n - len(parts))
        if not chunk:
            raise EOFError
        parts.extend(chunk)
    return bytes(parts)


def _receive(stream, limit):
    size = struct.unpack(">I", _exact(stream, 4))[0]
    if not 0 < size <= limit:
        raise ValueError("invalid packet size")
    return json.loads(_exact(stream, size).decode())


def _authenticate(stream, key, *, worker):
    # Both endpoints prove possession before a public observation is sent.
    nonce = secrets.token_bytes(32)
    stream.sendall(nonce)
    peer = _exact(stream, 32)
    mine, theirs = (b"worker", b"viewer") if worker else (b"viewer", b"worker")
    stream.sendall(hmac.digest(key, mine + nonce + peer, "sha256"))
    if not hmac.compare_digest(
        _exact(stream, 32), hmac.digest(key, theirs + peer + nonce, "sha256")
    ):
        raise ValueError("unknown peer")


def _lookup(spec):
    identifier = spec.get("id")
    offline = AdapterError("本机 Agent 未连接。请在本机启动对应程序，刷新模型列表后重新选择。")
    if (
        not isinstance(identifier, str)
        or not _ID.fullmatch(identifier)
        or not _directory(_REGISTRY)
    ):
        raise offline
    try:
        record = json.loads(_read(_REGISTRY / (identifier + ".json"), 1024))
        port, key = record["port"], record["key"]
        if (
            record["agent"] != spec
            or type(port) is not int
            or not 1024 <= port <= 65535
            or not isinstance(key, str)
            or not _KEY.fullmatch(key)
            or record["observation"] != OBSERVATION_VERSION
        ):
            raise offline
        return port, bytes.fromhex(key)
    except (OSError, TypeError, ValueError, KeyError, RecursionError) as exc:
        raise offline from exc


def discover() -> list[dict]:
    """List public manifests only. No network probe and no factory call on a GET."""
    if not _directory(_REGISTRY):
        return []
    result = []
    try:
        with os.scandir(_REGISTRY) as entries:
            for entry in islice(entries, 64):
                if not re.fullmatch(r"[0-9a-f]{32}\.json", entry.name):
                    continue
                try:
                    spec = json.loads(_read(_REGISTRY / entry.name, 1024))["agent"]
                    if (
                        not isinstance(spec, dict)
                        or spec.keys() != {"format", "kind", "name", "control", "id"}
                        or spec["id"] != entry.name[:-5]
                        or spec["format"] != FORMAT
                        or spec["kind"] != "adapter"
                        or not valid_name(spec["name"])
                        or spec["control"] not in ("all", "play")
                    ):
                        continue
                    _lookup(spec)
                    result.append(spec)
                except (OSError, TypeError, ValueError, KeyError, RecursionError):
                    continue
    except OSError:
        return []
    return sorted(result, key=lambda row: (row["name"], row["id"]))


class Link:
    def __init__(self, spec):
        self.spec = spec
        self.stream = None

    def check(self):
        _lookup(self.spec)

    def start(self, players):
        port, key = _lookup(self.spec)
        try:
            self.stream = socket.create_connection((_LOCAL, port), timeout=2.0)
            self.stream.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            _authenticate(self.stream, key, worker=False)
            self.stream.settimeout(8.0)
            # Pass only the encoded preset, never account metadata or a reset request.
            preset = preset_rows(players[0] if players else {})
            _send(self.stream, {"preset": preset.tolist() if preset is not None else None})
            reply = _receive(self.stream, 128)
            if reply == "error":
                raise AdapterError("本地模型初始化失败，请查看适配器终端。")
            if reply != "ready":
                raise ValueError
        except AdapterError:
            self.close()
            raise
        except (OSError, EOFError, TypeError, ValueError, RecursionError) as exc:
            self.close()
            raise AdapterError("无法连接本地模型，请确认它正在运行且未被其他对局占用。") from exc

    def decide(self, view, actions):
        # The same acting seat's observation and exact candidate order as Gym.
        public = {k: view[k] for k in ("observation", "phase", "round", "done", "seat")}
        try:
            _send(self.stream, [public, actions])
            answer = _receive(self.stream, 128)
        except TimeoutError as exc:
            raise AdapterError("模型单步响应超过 8 秒。") from exc
        except (OSError, EOFError, TypeError, ValueError, RecursionError) as exc:
            raise AdapterError("模型连接中断或返回格式无效。") from exc
        if answer == "capacity":
            raise AdapterError("候选数超过模型容量，请调整 max_actions。")
        if answer == "error":
            raise AdapterError("本地模型推理失败，请查看适配器终端。")
        if type(answer) is not int or not 0 <= answer < len(actions):
            raise AdapterError("模型必须返回当前合法候选的整数编号。")
        return answer

    def close(self):
        if self.stream is not None:
            self.stream.close()
            self.stream = None


def _serve_game(peer, key, factory, max_actions, public=False):
    import numpy as np

    peer.settimeout(3.0)
    peer.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    _authenticate(peer, key, worker=True)
    peer.settimeout(12.0)
    initial = _receive(peer, _MAX_PACKET)
    preset = initial["preset"]
    if preset is not None:
        preset = np.asarray(preset, dtype=np.int32)
    try:
        model = factory()
        if not callable(model):
            raise TypeError("factory must return model(obs, mask)")
    except Exception:
        logging.getLogger(__name__).exception("本地模型初始化失败")
        _send(peer, "error")
        return
    _send(peer, "ready")
    while True:
        # Transport errors close the connection. A model may itself raise OSError or
        # EOFError, so keep its call separate from the socket reads and writes.
        view, actions = _receive(peer, _MAX_PACKET)
        if len(actions) > max_actions:
            _send(peer, "capacity")
            return
        try:
            if public:
                if view.keys() != {"observation", "phase", "round", "done", "seat"}:
                    raise ValueError("unexpected public view")
                count = len(actions)
                answer = model(view, actions)
                if not (type(answer) is int or isinstance(answer, np.integer)):
                    raise TypeError("return an integer candidate index")
                answer = int(answer)
                if not 0 <= answer < count:
                    raise ValueError("candidate out of bounds")
            else:
                obs = encode(view, actions, max_actions, preset=preset)
                answer = select_model_action(model, obs)
        except Exception:
            logging.getLogger(__name__).exception("本地模型推理失败")
            _send(peer, "error")
            return
        _send(peer, answer)


class LocalAdapter:
    def __init__(self, sock, key, manifest, factory, capacity, public):
        self.manifest = manifest
        self._sock, self._key = sock, key
        self._factory, self._capacity = factory, capacity
        self._public = public

    def serve_forever(self, stop: threading.Event | None = None):
        self._sock.settimeout(0.25)
        while not (stop and stop.is_set()):
            try:
                peer, _ = self._sock.accept()
            except TimeoutError:
                continue
            with closing(peer):
                try:
                    _serve_game(peer, self._key, self._factory, self._capacity, self._public)
                except (OSError, EOFError, KeyError, ValueError, TypeError, RecursionError):
                    continue


@contextmanager
def register(
    factory: Callable[[], Model],
    *,
    name: str,
    max_actions: int = 4096,
    control: str = "all",
    public: bool = False,
):
    """Register one already trusted local callable factory. Never run a browser-provided path."""
    if not callable(factory) or not valid_name(name):
        raise ValueError("请提供模型工厂和不超过 48 个字符的名称。")
    if (
        type(max_actions) is not int
        or not 1 <= max_actions <= 65536
        or control not in ("all", "play")
        or type(public) is not bool
    ):
        raise ValueError("请核对模型容量和接管范围。")
    _REGISTRY.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not _directory(_REGISTRY):
        raise ValueError("模型登记目录应在本机项目的 build 下。")
    identifier = secrets.token_hex(16)
    manifest = {
        "format": FORMAT,
        "kind": "adapter",
        "name": name,
        "id": identifier,
        "control": control,
    }
    key = secrets.token_bytes(32)
    with socket.socket() as listener:
        listener.bind((_LOCAL, 0))
        listener.listen(2)
        record = {
            "port": listener.getsockname()[1],
            "agent": manifest,
            "key": key.hex(),
            "observation": OBSERVATION_VERSION,
        }
        file = _REGISTRY / (identifier + ".json")
        fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                json.dump(record, stream, ensure_ascii=False)
            yield LocalAdapter(listener, key, manifest, factory, max_actions, public)
        finally:
            file.unlink(missing_ok=True)


def serve(factory: Callable[[], Model], *, name: str, output: Path | str | None = None, **options):
    """Register a trusted model and optionally write a portable local connection label."""
    with register(factory, name=name, **options) as worker:
        if output is not None:
            path = Path(output)
            path.mkdir(exist_ok=True, parents=True)
            target = path / ("agent-" + worker.manifest["id"][:10] + ".json")
            with target.open("x", encoding="utf-8") as stream:
                json.dump(worker.manifest, stream, ensure_ascii=False, indent=2)
            print(f"可选连接文件 {target.resolve()}", flush=True)
        print(f"在「模型试跑」刷新本机 Agent，选择「{name}」。按 Ctrl+C 退出。", flush=True)
        try:
            worker.serve_forever()
        except KeyboardInterrupt:
            pass


def serve_public(
    factory: Callable,
    *,
    name: str,
    output: Path | str | None = None,
    control: str = "all",
    max_actions: int = 4096,
):
    """Serve decide(public_view, legal_actions) -> int without Gym array preprocessing."""
    serve(factory, name=name, output=output, control=control, max_actions=max_actions, public=True)
