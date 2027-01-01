"""Run the local, browser-based offline simulator viewer with python -m weishu_env.viewer."""

from __future__ import annotations

import argparse
import errno
import gzip
import json
import re
import secrets
import sys
import webbrowser
from contextlib import closing, suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore, Lock
from urllib.parse import parse_qsl

from . import viewer_archive
from .preferences import read_preferences
from .rollout import read_json
from .rules import build_rules
from .session import DEFAULT_DATA_DIR, SessionError
from .training_metrics import TrainingMonitor
from .viewer_adapter import discover
from .viewer_batch import BatchShelf
from .viewer_pairs import PairShelf, Reference
from .viewer_portraits import build_index, portrait_key
from .viewer_progress import ProgressSource
from .viewer_rules import validate_draw
from .viewer_runs import DEFAULT_BAND, DEFAULT_MODE, Viewer, ViewerError, encode
from .viewer_training import SCHEDULES, Jobs, published, starter
from .viewer_trial import MAX_BYTES, Trial, TrialSlot
from .viewer_weights import MAX_WEIGHTS, WeightStore

DEFAULT_PORT = 8771
MAX_BODY = 32 * 1024
_WEB = Path(__file__).resolve().with_name("web")
_FILES = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/progress": ("progress.html", "text/html"),
    "/progress.css": ("progress.css", "text/css"),
    "/progress.js": ("progress.js", "text/javascript"),
    "/training": ("training.html", "text/html"),
    "/training.css": ("training.css", "text/css"),
    "/training.js": ("training.js", "text/javascript"),
    "/studio": ("studio.html", "text/html"),
    "/studio.css": ("studio.css", "text/css"),
    "/pairs.js": ("pairs.js", "text/javascript"),
    "/batch.js": ("batch.js", "text/javascript"),
    "/batch.css": ("batch.css", "text/css"),
    "/studio.js": ("studio.js", "text/javascript"),
    "/guide": ("studio-guide.html", "text/html"),
    "/guide.js": ("studio-guide.js", "text/javascript"),
    "/terrain.css": ("terrain.css", "text/css"),
    "/terrain.js": ("terrain.js", "text/javascript"),
    "/dock.css": ("dock.css", "text/css"),
    "/dock.js": ("dock.js", "text/javascript"),
    "/trays.css": ("trays.css", "text/css"),
    "/enemy.css": ("enemy.css", "text/css"),
    "/enemy.js": ("enemy.js", "text/javascript"),
    "/maps.css": ("maps.css", "text/css"),
    "/maps.js": ("maps.js", "text/javascript"),
    "/trial.css": ("trial.css", "text/css"),
    "/trial.js": ("trial.js", "text/javascript"),
    "/scene.css": ("scene.css", "text/css"),
    "/scene.js": ("scene.js", "text/javascript"),
    "/profiles.css": ("profiles.css", "text/css"),
    "/openings.js": ("openings.js", "text/javascript"),
    "/effects.css": ("effects.css", "text/css"),
    "/effects.js": ("effects.js", "text/javascript"),
    "/bonds.js": ("bonds.js", "text/javascript"),
    "/bonds.css": ("bonds.css", "text/css"),
    "/history.js": ("history.js", "text/javascript"),
    "/focus.js": ("focus.js", "text/javascript"),
    "/focus.css": ("focus.css", "text/css"),
    "/history.css": ("history.css", "text/css"),
    "/piece.js": ("piece.js", "text/javascript"),
    "/piece.css": ("piece.css", "text/css"),
    "/figures.js": ("figures.js", "text/javascript"),
    "/platform.css": ("platform.css", "text/css"),
    "/dossier.js": ("dossier.js", "text/javascript"),
    "/scout.js": ("scout.js", "text/javascript"),
    "/scout.css": ("scout.css", "text/css"),
    "/portraits.js": ("portraits.js", "text/javascript"),
    "/portrait-view.js": ("portrait-view.js", "text/javascript"),
    "/portraits.css": ("portraits.css", "text/css"),
    "/profiles.js": ("profiles.js", "text/javascript"),
    "/records.js": ("records.js", "text/javascript"),
}
_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; "
    "base-uri 'none'; form-action 'none'"
)


def _fields(items):
    result = dict(items)
    if len(result) != len(items):
        raise ViewerError("请求参数不能重复。")
    return result


def _invalid_number(_):
    raise ViewerError("请求含无效数字。")


class ViewerServer(ThreadingHTTPServer):
    """A single loopback host with bounded readers, one simulation writer and no file API."""

    # A single page may fetch styles, scripts and images on several simultaneous connections.
    # Keep the OS accept backlog separate from the existing cap on concurrent request handlers.
    request_queue_size = 64

    allow_reuse_address = False

    def __init__(
        self,
        viewer: Viewer | None,
        port: int,
        watch: Path | None = None,
        training_root: Path | None = None,
        *,
        handler=None,
    ):
        self.viewer = viewer
        self.progress = ProgressSource(viewer_archive._PROJECT, watch)
        self.training = TrainingMonitor(
            training_root
            if training_root is not None
            else viewer_archive._PROJECT / "outputs/training"
        )
        self.startup_episode = None
        self.trials = TrialSlot()
        self.pairs = PairShelf()
        self.batches = BatchShelf()
        self.weights = WeightStore()
        self.jobs = Jobs(self.training)
        self._requests = BoundedSemaphore(12)
        self._portrait_lock = Lock()
        self._portraits = None
        self._figures = None
        self._tiles = None
        self._enemies = None
        self._maps = None
        self.portrait_version = secrets.token_hex(8)
        super().__init__(("127.0.0.1", port), handler or ViewerHandler)
        self.url = f"http://127.0.0.1:{self.server_port}"

    def server_close(self):
        try:
            self.jobs.close()
        finally:
            super().server_close()

    def portraits(self):
        # The simulator, catalog, and headless runs never probe the user's image directories.
        with self._portrait_lock:
            if self._portraits is None:
                self._portraits = build_index(self.viewer.player_options())
            return self._portraits

    def figures(self, *, refresh=False):
        from .viewer_figures import FigureStore

        with self._portrait_lock:
            if refresh or self._figures is None:
                self._figures = FigureStore(
                    viewer_archive._PROJECT / "config/user.figures", include_deploy=True
                )
            return self._figures

    def tiles(self):
        from .viewer_tiles import build_tiles

        with self._portrait_lock:
            if self._tiles is None:
                self._tiles = build_tiles(viewer_archive._PROJECT / "config/user.terrain")
            return self._tiles

    def enemies(self, *, refresh=False):
        from .viewer_enemies import EnemyStore

        with self._portrait_lock:
            if self._enemies is None:
                self._enemies = EnemyStore(self.viewer.data_dir, self.portrait_version)
            elif refresh:
                return self._enemies.refresh()
            return self._enemies.snapshot

    def maps(self):
        from .viewer_maps import build_maps

        with self._portrait_lock:
            if self._maps is None:
                self._maps = build_maps(viewer_archive._PROJECT / "config/user.maps")
            return self._maps

    def process_request(self, request, client_address):
        request.settimeout(5)
        if not self._requests.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self._requests.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._requests.release()


class ViewerHandler(BaseHTTPRequestHandler):
    server: ViewerServer
    server_version = "WeishuViewer"
    sys_version = ""

    def log_message(self, format, *args):
        # Avoid storing requested URLs, browser parameters or local paths.
        pass

    def _reply(self, status: int, body: bytes, mime: str = "application/json", *, cache=False):
        compressed = False
        encodings = getattr(self, "headers", {}).get("Accept-Encoding", "").lower().split(",")
        if (
            mime not in {"image/png", "application/zip"}
            and len(body) >= 8192
            and any(item.strip() == "gzip" for item in encodings)
        ):
            body = gzip.compress(body, compresslevel=1)
            compressed = True
        self.send_response(status)
        binary = mime in {"image/png", "application/zip"}
        self.send_header("Content-Type", mime if binary else f"{mime}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "private, max-age=300" if cache else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", _CSP)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Vary", "Accept-Encoding")
        if compressed:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_error(self, code, message=None, explain=None):
        self._reply(code, encode({"error": "无法处理此请求。"}))

    def _check_request(self):
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            hosts.update({"127.0.0.1", "localhost"})
        host = self.headers.get("Host")
        if (
            len(self.headers.get_all("Host", [])) != 1
            or host not in hosts
            or self.headers.get_all("Origin", []) not in ([], [f"http://{host}"])
            or self.headers.get("Sec-Fetch-Site", "none") not in ("same-origin", "none")
        ):
            raise ViewerError("请直接在本机打开终端给出的地址。", 403)
        if len(self.path) > 512:
            raise ViewerError("地址过长。", 414)
        if "Transfer-Encoding" in self.headers or "Content-Encoding" in self.headers:
            raise ViewerError("该请求编码不受支持。")

    def _payload(self, limit, mime) -> bytes:
        if (
            len(self.headers.get_all("Content-Type", [])) != 1
            or self.headers.get_content_type() != mime
        ):
            raise ViewerError(f"请使用 {mime}。", 415)
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
            raise ViewerError("请提供正确的请求长度。", 411)
        if len(lengths[0]) > len(str(limit)) or int(lengths[0]) > limit:
            raise ViewerError(f"请求超过 {limit // 1024} KiB。", 413)
        length = int(lengths[0])
        raw = self.rfile.read(length)
        self._read_body = True
        if len(raw) != length:
            raise ViewerError("请求不完整。")
        return raw

    def _body(self, limit=MAX_BODY) -> dict:
        raw = self._payload(limit, "application/json")
        try:
            body = json.loads(
                raw.decode("utf-8"), object_pairs_hook=_fields, parse_constant=_invalid_number
            )
        except (ValueError, RecursionError) as exc:
            raise ViewerError("请提供完整、有效的 UTF-8 JSON。") from exc
        if not isinstance(body, dict):
            raise ViewerError("请求正文应为 JSON 对象。")
        return body

    def _discard_rejected_body(self):
        # Closing a Windows socket with an unread POST can discard the error response.
        # Do not parse rejected payloads or wait for an unbounded client upload.
        if self.command != "POST" or getattr(self, "_read_body", False):
            return
        length = self.headers.get("Content-Length", "")
        if length.isascii() and length.isdigit() and len(length) <= 6:
            with suppress(OSError):
                self.connection.settimeout(0.15)
                self.rfile.read(min(int(length), MAX_BODY * 2))

    trial_type = Trial
    agent_list = staticmethod(discover)

    def _studio_extras(self, viewer):
        return {}

    def _decorate(self, name, content):
        return content

    def _route(self):
        self._check_request()
        path, _, query = self.path.partition("?")
        return self._dispatch(path, query)

    def _dispatch(self, path, query):
        viewer = self.server.viewer
        if viewer is None:
            if path in {"/", "/index.html"}:
                path = "/training"
            if (
                path
                not in {
                    "/training",
                    "/training.css",
                    "/training.js",
                    "/api/training",
                    "/api/training-history",
                    "/progress",
                    "/progress.css",
                    "/progress.js",
                    "/api/progress",
                }
                or self.command == "POST"
            ):
                raise ViewerError("独立监控只提供指标与采集进度。", 404)
        if self.command == "POST":
            if query or path not in {
                "/api/run",
                "/api/agent",
                "/api/weights",
                "/api/training-start",
                "/api/training-stop",
                "/api/trial",
                "/api/trial-stop",
                "/api/pair-trial",
                "/api/pair-open",
                "/api/batch-run",
                "/api/batch-continue",
                "/api/batch-open",
                "/api/batch-export",
                "/api/custom",
                "/api/branch",
                "/api/save",
                "/api/check",
                "/api/open",
            }:
                raise ViewerError("找不到该接口。", 404)
            if path == "/api/weights":
                store = self.server.weights
                if not store.upload.acquire(blocking=False):
                    raise ViewerError("另有权重正在导入，请稍后重试。", 409)
                try:
                    data = store.add(self._payload(MAX_WEIGHTS, "application/octet-stream"))
                finally:
                    store.upload.release()
                return self._reply(200, encode(data))
            paired = path == "/api/pair-trial"
            batching = path == "/api/batch-run"
            if path.startswith("/api/batch-") and self.trial_type is not Trial:
                raise ViewerError("请在对局实验室里使用批量对局。", 404)
            if (paired or path == "/api/pair-open") and self.trial_type is not Trial:
                raise ViewerError("请在对局实验室里进行配对评估。", 404)
            if paired or batching:
                path = "/api/trial"
            limit = {"/api/agent": MAX_BYTES, "/api/trial": MAX_BYTES + MAX_BODY + 1024}
            body = self._body(limit.get(path, MAX_BODY))
            if path == "/api/batch-continue" and body.keys() == {"id", "index", "seed"}:
                result = viewer.continue_from(
                    body["id"], body["index"], body["seed"], collect=self.server.batches.capture
                )
                return self._reply(200, encode(result))
            if path == "/api/batch-open" and body.keys() in ({"id"}, {"id", "keep"}):
                if "keep" in body:
                    if not isinstance(body["keep"], str) or not re.fullmatch(
                        "[0-9a-f]{16}", body["keep"]
                    ):
                        raise ViewerError("原局编号格式错误。")
                    viewer.touch_root(body["keep"])
                return self._reply(200, encode(self.server.batches.reopen(viewer, body["id"])))
            if path == "/api/batch-export" and body.keys() == {"ids", "format"}:
                data, mime = self.server.batches.export(body["ids"], body["format"])
                return self._reply(200, data, mime)
            if path == "/api/pair-open" and body.keys() == {"id"}:
                return self._reply(200, encode(self.server.pairs.reopen(viewer, body["id"])))
            if path == "/api/training-start":
                return self._reply(202, encode(self.server.jobs.start(body, viewer)))
            if path == "/api/training-stop":
                return self._reply(202, encode(self.server.jobs.stop(body)))
            if path == "/api/agent":
                return self._reply(
                    200, encode(self.trial_type(body, weights=self.server.weights).info())
                )
            if path == "/api/trial-stop" and body.keys() == {"id"}:
                return self._reply(200, encode(self.server.trials.status(body["id"], cancel=True)))
            if path in {"/api/run", "/api/custom", "/api/check", "/api/trial"}:
                if path == "/api/trial":
                    if body.keys() != {"id", "agent", "setup"} or not isinstance(
                        body["setup"], dict
                    ):
                        raise ViewerError("试跑需要模型与开局设置。")
                    token, agent, body = body["id"], body["agent"], body["setup"]
                    try:
                        if len(encode(body)) > MAX_BODY or len(encode(agent)) > MAX_BYTES:
                            raise ViewerError("模型或开局设置过大。", 413)
                    except (UnicodeError, RecursionError) as exc:
                        raise ViewerError("请核对模型与开局格式。") from exc
                    if (paired or batching) and agent == {"kind": "reference"}:
                        trial = Reference()
                    else:
                        trial = self.trial_type(agent, weights=self.server.weights)
                required = {"seed", "mode"}
                if "openingDraw" in body:
                    required.update({"openingDraw", "bandPool"})
                    validate_draw(body["openingDraw"], body.get("bandPool"))
                else:
                    required.add("band")
                if path == "/api/custom" or (
                    path in {"/api/check", "/api/trial"} and "patch" in body
                ):
                    required.add("patch")
                    if not isinstance(body.get("patch"), dict):
                        raise ViewerError("规则修改单需要是 JSON 对象。")
                if (
                    not required
                    <= body.keys()
                    <= required
                    | {"band", "bandPool", "preferences", "mapId", "mapPool", "ruleVersion"}
                ):
                    raise ViewerError("请检查开局、种子、模式和规则字段。")
                if "ruleVersion" in body and (
                    not isinstance(body["ruleVersion"], str)
                    or not re.fullmatch("[0-9a-f]{64}", body["ruleVersion"])
                ):
                    raise ViewerError("请选择有效的规则版本。")
                if "band" in body and not isinstance(body["band"], str):
                    raise ViewerError("请提供开局名称或标识。")
                if "bandPool" in body and not isinstance(body["bandPool"], list):
                    raise ViewerError("选择池应为非空开局列表。")
                if "mapPool" in body and not isinstance(body["mapPool"], list):
                    raise ViewerError("地图池应为地图编号列表。")
                if "preferences" in body and not isinstance(body["preferences"], dict):
                    raise ViewerError("偏好需要是 JSON 对象。")
                if path == "/api/check":
                    result = viewer.check_setup(**body)
                elif path == "/api/trial":
                    with self.server.trials.reserve(token, trial):
                        run = viewer.run_custom if "patch" in body else viewer.run
                        if batching:
                            result = run(**body, trial=trial, collect=self.server.batches.capture)
                        elif paired:
                            result = run(**body, trial=trial, collect=self.server.pairs.capture)
                        else:
                            result = run(**body, trial=trial)
                else:
                    result = viewer.run(**body) if path == "/api/run" else viewer.run_custom(**body)
            elif path == "/api/branch" and body.keys() == {"id", "index", "action"}:
                result = viewer.branch(body["id"], body["index"], body["action"])
            elif path == "/api/save" and body.keys() == {"id"}:
                result = viewer.save(body["id"])
            elif path == "/api/open" and body.keys() == {"id"}:
                if not isinstance(body["id"], str) or not body["id"] or len(body["id"]) > 128:
                    raise ViewerError("请选择记录库中的记录。")
                result = viewer.open_record(body["id"])
            else:
                raise ViewerError("请检查请求字段。")
            return self._reply(200, encode(result))

        if path == "/api/rule-versions" and not query:
            return self._reply(200, encode(viewer.rule_versions()))
        selected = None
        if query and path in {"/api/catalog", "/api/maps", "/api/studio", "/api/enemies"}:
            match = re.fullmatch("id=([0-9a-f]{64})", query)
            if not match:
                raise ViewerError("请选择有效规则版本。", 404)
            selected = viewer.selected_rules(match[1])
            if path == "/api/catalog":
                return self._reply(
                    200, encode(selected.player_options() | {"modes": selected.modes})
                )
            query = ""
        if path == "/api/catalog" and not query:
            return self._reply(200, encode(viewer.player_options()))
        if path == "/api/jobs" and not query:
            errors = []
            return self._reply(
                200,
                encode(
                    {
                        "job": self.server.jobs.status(),
                        "models": published(
                            self.server.training,
                            catalog=getattr(viewer, "catalog", None),
                            errors=errors,
                        ),
                        **({"modelErrors": errors} if errors else {}),
                    }
                ),
            )
        if path == "/api/studio" and not query:
            errors = []
            options = selected.player_options() if selected else viewer.player_options()
            return self._reply(
                200,
                encode(
                    {
                        "modes": (selected or viewer._base).modes,
                        "bands": [
                            {
                                key: b[key]
                                for key in (
                                    "id",
                                    "name",
                                    "command",
                                    "disabledModes",
                                    "desc",
                                    "hp",
                                    "limits",
                                )
                            }
                            for b in options["bands"]
                        ],
                        "trainingPool": options["trainingPool"],
                        "sha256": options["sha256"],
                        "models": published(
                            self.server.training,
                            catalog=getattr(viewer, "catalog", None),
                            errors=errors,
                        ),
                        **({"modelErrors": errors} if errors else {}),
                        "agents": self.agent_list(),
                        "starter": starter(),
                        "paired": self.trial_type is Trial,
                        "learningSchedules": SCHEDULES,
                        **self._studio_extras(viewer),
                    }
                ),
            )
        if query and path in {"/progress", "/api/progress", "/training", "/api/training"}:
            raise ViewerError("采集或训练目录仅可在启动时指定。", 404)
        if path == "/api/training":
            info = self.server.training.snapshot()
            return self._reply(200, encode(info | {"standalone": True} if viewer is None else info))
        if path == "/api/training-history":
            try:
                params = _fields(parse_qsl(query, strict_parsing=True, max_num_fields=1))
                if params.keys() != {"run"}:
                    raise ViewerError("请选择一个实验。", 400)
                history = self.server.training.history(params["run"])
            except BlockingIOError as exc:
                raise ViewerError("已有日志正在导出，请稍后再试。", 429) from exc
            except OverflowError as exc:
                raise ViewerError(
                    "日志超过 8 MiB 或 32,000 行，请在本机读取原始日志。", 413
                ) from exc
            except ValueError as exc:
                raise ViewerError("实验已变更或历史日志不完整，请刷新核对。", 409) from exc
            return self._reply(200, encode({"schema": 1, "run": history}))
        if path == "/api/progress":
            return self._reply(200, encode(self.server.progress.snapshot()))
        if path == "/api/portraits" and not query:
            index = self.server.portraits()
            return self._reply(
                200, encode({"ids": sorted(index), "version": self.server.portrait_version})
            )
        if path == "/api/figures" and not query:
            return self._reply(200, encode({"actors": self.server.figures(refresh=True).actors}))
        if path.startswith("/figures/"):
            match = re.fullmatch(r"/figures/([a-f0-9]{64})\.png", path)
            if match and not query:
                data = self.server.figures().get(match.group(1))
                if data:
                    return self._reply(200, data, "image/png", cache=True)
            raise ViewerError("未提供这个姿态。", 404)
        if path == "/api/terrain" and not query:
            index = self.server.tiles()
            return self._reply(
                200, encode({"ids": sorted(index), "version": self.server.portrait_version})
            )
        if path == "/api/enemies" and not query:
            catalog, images, version = self.server.enemies(refresh=True)
            if selected is not None and selected is not viewer._base:
                from .viewer_enemies import _catalog

                # Artwork stays in the trusted local store. Stats and names
                # must come from the requested pack, even for the same ID.
                catalog = _catalog(selected.data_dir)
                for enemy in images.keys() & catalog.keys():
                    catalog[enemy]["image"] = True
            return self._reply(
                200,
                encode(
                    {
                        "enemies": catalog,
                        "version": version,
                        "ruleVersion": (selected or viewer._base).digest,
                    }
                ),
            )
        if path == "/api/maps" and not query:
            from .viewer_maps import map_options

            return self._reply(
                200,
                encode(
                    {
                        "maps": map_options((selected or viewer).data_dir, self.server.maps()),
                        "images": sorted(self.server.maps()),
                        "version": self.server.portrait_version,
                    }
                ),
            )
        if path.startswith(("/maps/", "/enemies/")):
            from .viewer_enemies import enemy_key
            from .viewer_maps import map_key

            is_map = path.startswith("/maps/")
            key = map_key(path) if is_map else enemy_key(path)
            if key and (not query or re.fullmatch(r"v=[a-f0-9]{16}", query)):
                if is_map:
                    images, version = self.server.maps(), self.server.portrait_version
                else:
                    _, images, version = self.server.enemies()
                if not query or query == f"v={version}":
                    data = images.get(key)
                    if data is not None:
                        return self._reply(200, data, "image/png", cache=bool(query))
            raise ViewerError("未提供该图片。", 404)
        if path.startswith("/tiles/"):
            from .viewer_tiles import tile_key

            key = tile_key(path)
            if key and (not query or query == f"v={self.server.portrait_version}"):
                data = self.server.tiles().get(key)
                if data is not None:
                    return self._reply(200, data, "image/png", cache=bool(query))
            raise ViewerError("未配置该地块。", 404)
        if path.startswith("/portraits/"):
            key = portrait_key(path)
            if key and (not query or query == f"v={self.server.portrait_version}"):
                data = self.server.portraits().get(key)
                if data is not None:
                    return self._reply(200, data, "image/png", cache=bool(query))
            raise ViewerError("未提供该图标。", 404)
        if path == "/api/records" and not query:
            from .viewer_library import records

            return self._reply(200, encode(records(viewer)))
        if path in _FILES:
            name, mime = _FILES[path]
            file = _WEB / name
            try:
                if file.resolve() != file or file.is_symlink() or _WEB.is_junction():
                    raise ViewerError("界面文件位置无效。", 404)
                content = file.read_bytes()
            except OSError as exc:
                raise ViewerError("缺少界面文件。", 404) from exc
            if viewer is not None and name in {"index.html", "training.html", "progress.html"}:
                content = content.replace(b"data-workbench hidden", b"data-workbench")
                if name == "index.html" and self.trial_type is Trial:
                    content = content.replace(
                        b"<!-- viewer:batch -->",
                        b'<link rel="stylesheet" href="/batch.css">'
                        b'<script defer src="/batch.js"></script>',
                    )
                if name == "training.html":
                    content = content.replace(
                        b"<!-- viewer:opening-tips -->",
                        b'<link rel="stylesheet" href="/effects.css">'
                        b'<script defer src="/effects.js"></script>',
                    )
            if name in {"index.html", "progress.html"}:
                # An older running viewer may still serve the same workspace's HTML.
                # Only a server that owns these routes enables the new optional controls.
                content = content.replace(b"data-monitor hidden", b"data-monitor")
                content = content.replace(
                    b"<!-- viewer:terrain -->",
                    b'<link rel="stylesheet" href="/terrain.css">'
                    b'<script defer src="/terrain.js"></script>'
                    b'<link rel="stylesheet" href="/dock.css"><script defer src="/dock.js"></script>',
                )
                content = content.replace(
                    b"<!-- viewer:lab -->",
                    b'<link rel="stylesheet" href="/trays.css">'
                    b'<link rel="stylesheet" href="/focus.css">'
                    b'<link rel="stylesheet" href="/maps.css">'
                    b'<link rel="stylesheet" href="/enemy.css">'
                    b'<link rel="stylesheet" href="/trial.css">'
                    b'<script defer src="/enemy.js"></script>'
                    b'<script defer src="/focus.js"></script>',
                )
                content = content.replace(
                    b"<!-- viewer:figures -->",
                    b'<link rel="stylesheet" href="/platform.css">'
                    b'<script defer src="/figures.js"></script>'
                    b'<script defer src="/dossier.js"></script>',
                )
                content = content.replace(
                    b"<!-- viewer:map-control -->",
                    b'<script defer src="/maps.js"></script>'
                    b'<script defer src="/trial.js"></script>',
                )
                if viewer is None:
                    content = content.replace(
                        b'<html lang="zh-CN">', b'<html lang="zh-CN" data-standalone>'
                    )
            return self._reply(200, self._decorate(name, content), mime)
        try:
            args = _fields(
                parse_qsl(
                    query,
                    keep_blank_values=True,
                    strict_parsing=True,
                    max_num_fields=4 if path == "/api/records" else 2,
                )
            )
        except ValueError as exc:
            raise ViewerError("请检查查询参数。") from exc
        episode_id = args.pop("id", None)
        if (
            path == "/api/records"
            and episode_id is None
            and "run" in args
            and args.keys() <= {"run", "update", "weights", "rules"}
        ):
            from .viewer_library import model_records

            return self._reply(
                200,
                encode(
                    model_records(
                        viewer,
                        args["run"],
                        args.get("update"),
                        weights=args.get("weights"),
                        rules=args.get("rules"),
                    )
                ),
            )
        if path == "/api/policy" and args.keys() <= {"sha256"} and episode_id:
            return self._reply(
                200,
                published(
                    self.server.training,
                    episode_id,
                    catalog=getattr(viewer, "catalog", None),
                    expected_sha256=args.get("sha256"),
                    raw=True,
                ),
            )
        if path == "/api/trial-status" and not args and episode_id:
            return self._reply(200, encode(self.server.trials.status(episode_id)))
        if path == "/api/setup" and not args and episode_id is None:
            return self._reply(200, encode(viewer.setup_state()))
        if path == "/api/state" and not args:
            state = viewer.get(episode_id).state
            if episode_id is None and self.server.startup_episode == state["id"]:
                state = state | {"allowStartupProfile": True}
            return self._reply(200, encode(state))
        if path == "/api/actions" and args.keys() == {"index"}:
            index = args["index"]
            if index.isascii() and index.isdigit():
                return self._reply(200, encode(viewer.actions(int(index), episode_id)))
        if path in {"/api/state", "/api/actions"}:
            raise ViewerError("请检查查询参数和步骤编号。")
        raise ViewerError("找不到此页面。", 404)

    def do_GET(self):
        try:
            try:
                self._route()
            except ViewerError as exc:
                self._discard_rejected_body()
                self._reply(exc.status, encode({"error": str(exc)}))
            except SessionError:
                self._reply(503, encode({"error": "内核未能完成推演。已保留原局，请重试。"}))
            except (TimeoutError, ConnectionError):
                raise
            except (ValueError, RuntimeError, KeyError, TypeError, IndexError, OSError):
                # Engine messages may contain paths or command payloads. Never echo them.
                self._reply(500, encode({"error": "推演或场景生成失败，已保留原局。"}))
        except (TimeoutError, ConnectionError):
            self.close_connection = True

    do_HEAD = do_GET
    do_POST = do_GET


def make_server(
    viewer: Viewer | None,
    port: int = DEFAULT_PORT,
    *,
    watch: Path | None = None,
    training_root: Path | None = None,
    allow_fallback: bool = True,
) -> ViewerServer:
    if not 0 <= port <= 65535:
        raise ViewerError("端口必须在 0 到 65535 之间。")
    try:
        return ViewerServer(viewer, port, watch, training_root)
    except OSError as exc:
        if (
            not allow_fallback
            or port != DEFAULT_PORT
            or exc.errno not in (errno.EADDRINUSE, errno.EACCES)
        ):
            raise
        return ViewerServer(viewer, 0, watch, training_root)


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    cli = argparse.ArgumentParser(description="卫戍模型 · 单人离线推演与分支对照")
    cli.add_argument(
        "--port", type=int, default=DEFAULT_PORT, help=f"默认 {DEFAULT_PORT}，0 自动分配"
    )
    cli.add_argument("--open", action="store_true", help="自动打开本机浏览器")
    cli.add_argument("--watch", type=Path, help="在采集进度中只读跟踪一个本机 run 批次目录")
    cli.add_argument(
        "--training-root", type=Path, help="指标与教学作业根目录，默认 outputs/training"
    )
    cli.add_argument(
        "--model-games", type=Path, help="已完成的模型对局目录，默认 outputs/model-games"
    )
    cli.add_argument("--monitor-only", action="store_true", help="只看训练和采集，不启动模拟器")
    cli.add_argument("--engine", type=Path, help="锁定内核路径，默认按存档摘要匹配已安装的版本")
    cli.add_argument("--data", type=Path)
    cli.add_argument("--rules", default="auto", help="默认最新标准规则，也可指定已安装版本名或摘要")
    cli.add_argument("--patch", type=Path, help="应用规则增量，保留原目录")
    cli.add_argument("--versions", type=Path, default=DEFAULT_DATA_DIR.parent / "versions")
    cli.add_argument("--mode", default=DEFAULT_MODE, help="单人难度 ID")
    cli.add_argument("--band", default=DEFAULT_BAND, help="可用开局名称或 ID，默认复奏")
    cli.add_argument("--pool", type=Path, help="开局选择池 JSON 文件")
    cli.add_argument("--preferences", type=Path, help="本地打法偏好 JSON 文件")
    cli.add_argument("--seed", type=int, default=1)
    cli.add_argument("--players", type=Path, help="本地单人技能和模组 JSON 数组")
    cli.add_argument("--replay", type=Path, help="打开本地 checkpoint.json 或单局目录")
    arguments = list(sys.argv[1:] if argv is None else argv)
    args = cli.parse_args(arguments)
    auto_port = not any(a.split("=", 1)[0] == "--port" for a in arguments)
    # A browser preference must never replace an explicit CLI experiment, replay or archive.
    launch_args = {"--replay", "--band", "--mode", "--pool", "--preferences", "--seed", "--patch"}
    default_launch = not args.replay and not any(
        option.split("=", 1)[0] in launch_args for option in arguments
    )
    try:
        if args.monitor_only:
            with make_server(
                None,
                args.port,
                watch=args.watch,
                training_root=args.training_root,
                allow_fallback=auto_port,
            ) as server:
                print(server.url + "/training", flush=True)
                print("独立监控，仅限本机。关闭监控不会停止训练。", flush=True)
                if args.open:
                    webbrowser.open(server.url + "/training")
                server.serve_forever()
            return
        from .rule_selector import resolve_rules

        data = resolve_rules(args.rules, data_dir=args.data)
        if args.patch:
            data = build_rules(data, args.patch, args.versions)
        players = read_json(args.players) if args.players else None
        with closing(Viewer(args.engine, data, players)) as viewer:
            if args.model_games is not None:
                viewer.model_games = args.model_games.absolute()
            if args.replay:
                viewer.replay(args.replay)
            elif not default_launch:
                pool = list(viewer.catalog.from_pool(args.pool, args.mode)) if args.pool else None
                prefs = read_preferences(args.preferences) if args.preferences else None
                viewer.run(args.band, args.seed, args.mode, bandPool=pool, preferences=prefs)
            with make_server(
                viewer,
                args.port,
                watch=args.watch,
                training_root=args.training_root,
                allow_fallback=auto_port,
            ) as server:
                url = server.url
                if not default_launch:
                    url += "/#trial=" + viewer.get().state["id"]
                print(url, flush=True)
                print("训练监控 " + server.url + "/training", flush=True)
                if args.watch is not None:
                    print("采集进度 " + server.url + "/progress", flush=True)
                print("仅限本机。按 Ctrl+C 停止查看和推演。", flush=True)
                if args.open:
                    webbrowser.open(url)
                server.serve_forever()
    except KeyboardInterrupt:
        return
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, IndexError) as exc:
        cli.exit(1, f"无法启动场景查看器，{exc}\n")


if __name__ == "__main__":
    main()
