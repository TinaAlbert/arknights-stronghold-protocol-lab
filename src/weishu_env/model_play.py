"""Headless, masked inference and independently replayable single-game evidence.

The policy is a trusted in-process callable, never a path, a serialized object or
a network request. Only production calls the policy. Verification replays indices.
"""

from __future__ import annotations

import hashlib
import math
import os
import re
import stat
from collections.abc import Callable, Collection
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter_ns

import numpy as np

from .actions import ACTION_CODES
from .catalog import OpeningCatalog
from .encoding import OBSERVATION_VERSION, TABLES
from .gym_env import WeishuEnv
from .rollout import replay_engine
from .rule_selector import _select_rules
from .rules._bundle import encode, fingerprint, is_digest, parse_json
from .schema import MAX_CHOICES
from .session import DEFAULT_DATA_DIR, SessionError
from .training_metrics import validate_label, validate_run_id

DEFAULT_OUTPUT_DIR = Path(__file__).resolve().parents[2] / "outputs" / "model-games"
MODEL_EPISODE_FORMAT = "weishu-model-episode/1"
_MAX_INT = 2**53 - 1
_MAX_STEPS = 1024  # viewer replay boundary
_MAX_ACTIONS = 65536
_PUBLIC = frozenset(TABLES) | {"scalars", "context", "actions", "action_mask"}
_LIMITS = {"summary.json": 32768, "decisions.json": 256 * 1024, "checkpoint.json": 4 * 1024**2}
Model = Callable[[dict[str, np.ndarray], np.ndarray], int | np.integer]


class ModelEpisodeCancelled(RuntimeError):
    """Stopped between decisions. No incomplete episode is offered for replay."""


def _require(ok, message="模型对局格式或校验不符"):
    if not ok:
        raise ValueError(message)


def _integer(n, lower=0, upper=_MAX_INT):
    return type(n) is int and lower <= n <= upper


def _config(run_id, update, model_version, weights_sha256, mode, seed, max_steps, max_actions):
    validate_run_id(run_id)
    validate_label(model_version)
    _require(_integer(update), "更新次数须为非负安全整数")
    _require(weights_sha256 is None or is_digest(weights_sha256), "请使用小写 SHA-256 权重摘要")
    _require(isinstance(mode, str) and re.fullmatch(r"mode_single_[A-Za-z0-9_]{1,48}", mode))
    _require(_integer(seed, 0, 2**32 - 1), "局内种子须为 uint32 整数")
    _require(_integer(max_steps, 1, _MAX_STEPS), f"决策上限须为 1 至 {_MAX_STEPS}")
    _require(_integer(max_actions, 1, _MAX_ACTIONS), f"候选容量须为 1 至 {_MAX_ACTIONS}")
    return {
        "run_id": run_id,
        "update": update,
        "model_version": model_version,
        "weights_sha256": weights_sha256,
        "mode": mode,
        "seed": seed,
        "max_steps": max_steps,
        "max_actions": max_actions,
    }


def select_model_action(model: Model, obs: dict[str, np.ndarray]) -> int:
    """One call for a current Gym observation. Never repair, sample or reuse a bad answer."""
    _require(
        isinstance(obs, dict)
        and {"action_mask", "actions"} <= obs.keys() <= _PUBLIC
        and all(isinstance(v, np.ndarray) and v.dtype.kind in "biuf" for v in obs.values()),
        "模型只接收公开的数值观测，不能附带回执或调试信息",
    )
    mask = obs["action_mask"]
    _require(
        mask.ndim == 1
        and len(mask) == len(obs["actions"])
        and np.any(mask)
        and np.all((mask == 1) | (mask == 0)),
        "本步没有可用的合法动作掩码",
    )
    # Hold a private snapshot even if an adapter mutates either of its arguments.
    permitted = mask.astype(np.bool_, copy=True)
    answer = model(obs, permitted.copy())
    if type(answer) is not int and not (
        isinstance(answer, np.integer) and answer.dtype.kind in "iu"
    ):
        raise TypeError("模型须返回单个整数候选编号，不接受布尔值、数组或分数")
    index = int(answer)
    _require(0 <= index < len(permitted) and permitted[index], "模型选择了本步不可用的候选编号")
    return index


def _obs_hash(obs):
    """Bind public features including candidate order, never retain hidden engine views."""
    h = hashlib.sha256()
    for key in sorted(obs):
        a = obs[key]
        little = a.dtype.newbyteorder("<")
        h.update(f"{key}:{little.str}:{a.shape}\n".encode())
        h.update(memoryview(np.ascontiguousarray(a, dtype=little)).cast("B"))
    return h.hexdigest()


def _timing(rows):
    values = sorted(row["inference_ns"] for row in rows)
    count = len(values)
    total = sum(values)
    _require(_integer(total))
    return {
        "inference_steps": count,
        "inference_ns": total,
        "inference_mean_ms": total / count / 1e6,
        "inference_p95_ms": values[math.ceil(count * 0.95) - 1] / 1e6,
    }


def _ending(view, terminated, truncated):
    result = view.get("result") or {}
    return {
        "last_round": view["round"],
        "terminated": bool(terminated),
        "truncated": bool(truncated),
        "outcome": result.get("reason") if terminated else "step_limit",
        "victory": result.get("victory") if terminated else None,
    }


def run_model_episode(
    model: Model,
    *,
    output_dir: Path | str = DEFAULT_OUTPUT_DIR,
    run_id: str,
    update: int,
    model_version: str,
    weights_sha256: str | None = None,
    seed: int = 1,
    mode: str = "mode_single_1",
    allowed_bands: Collection[str] | None = None,
    players: list | None = None,
    max_steps: int = 1024,
    max_actions: int = 4096,
    executable: Path | str | None = None,
    data_dir: Path | str | None = None,
    rules: str = "auto",
    versions_dir: Path | str | None = None,
    stop_requested: Callable[[], bool] | None = None,
) -> Path:
    """Evaluate one trusted callable and atomically publish a replay folder.

    An explicit step limit produces a labeled truncation. A cancellation, model
    error, illegal action or failed simulator call never publishes a partial game.
    """
    cfg = _config(run_id, update, model_version, weights_sha256, mode, seed, max_steps, max_actions)
    _require(callable(model), "请提供本地可调用的模型")
    _require(stop_requested is None or callable(stop_requested), "停止条件须为无参数函数")
    rules_version = None
    if rules != "auto":
        data_dir, rules_version = _select_rules(
            rules, data_dir=data_dir, recorded=None, versions_dir=versions_dir
        )
    pool = list(OpeningCatalog(data_dir or DEFAULT_DATA_DIR).resolve(allowed_bands, mode))
    root = _folder(output_dir, create=True)
    rows = []
    band = None

    def check_stop():
        if stop_requested is not None and stop_requested():
            raise ModelEpisodeCancelled("模型对局已中止，未发布记录")

    check_stop()
    with WeishuEnv(
        executable,
        data_dir,
        rules_version=rules_version,
        mode=mode,
        players=players,
        allowed_bands=pool,
        max_steps=max_steps,
        max_actions=max_actions,
    ) as env:
        obs, info = env.reset(seed=seed)
        reset = getattr(model, "reset", None)
        if reset is not None:
            reset()
        while True:
            check_stop()
            digest = _obs_hash(obs)
            start = perf_counter_ns()
            index = select_model_action(model, obs)
            elapsed = perf_counter_ns() - start
            check_stop()
            rows.append(
                {
                    "action_index": index,
                    "action_count": info["action_count"],
                    "inference_ns": elapsed,
                    "observation_sha256": digest,
                }
            )
            action = env.actions[index]
            if action[0] == "pickBand":
                band = action[1]
            obs, _, terminated, truncated, info = env.step(index)
            if terminated or truncated:
                break
        checkpoint = env.session.checkpoint(env.view)
        summary = {
            "format": MODEL_EPISODE_FORMAT,
            **cfg,
            "created_utc": datetime.now(UTC).isoformat(timespec="microseconds"),
            "engine_sha256": checkpoint["engine_sha256"],
            "rules_version": checkpoint["rules_version"],
            "observation_version": OBSERVATION_VERSION,
            "receipt_digest": checkpoint["digest"],
            "allowed_bands": pool,
            "band": band,
            "steps": env.steps,
            **_ending(env.view, terminated, truncated),
            **_timing(rows),
        }
    check_stop()
    return _publish(root, summary, checkpoint, rows)


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _local(info):
    return not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT


def _folder(directory, *, create=False):
    path = Path(directory).absolute()
    _require(not str(path).startswith(("//", "\\\\")) and ".." not in path.parts)
    for component in (*reversed(path.parents), path):
        try:
            info = component.lstat()
        except FileNotFoundError:
            if not create:
                raise
            component.mkdir(exist_ok=True)
            info = component.lstat()
        _require(stat.S_ISDIR(info.st_mode) and _local(info), "对局目录不可使用链接或重定向")
    return path


def _file(folder, name, digest):
    """Access a fixed, bounded, ordinary file. Never use a filename from its contents."""
    path = folder / name
    info = path.lstat()
    _require(
        stat.S_ISREG(info.st_mode)
        and _local(info)
        and info.st_nlink == 1
        and 0 < info.st_size <= _LIMITS[name]
    )
    with path.open("rb") as stream:
        actual = os.fstat(stream.fileno())
        _require(os.path.samestat(info, actual) and actual.st_nlink == 1)
        raw = stream.read(info.st_size + 1)
    _require(len(raw) == info.st_size and _sha(raw) == digest, "模型对局材料摘要不匹配")
    return parse_json(raw, name)


def _publish(root, summary, checkpoint, rows):
    # Do not sort gameplay maps in a reset request. Session receipts preserve field order.
    files = {
        "checkpoint.json": encode(checkpoint) + b"\n",
        "decisions.json": encode({"steps": rows}) + b"\n",
    }
    summary["checkpoint_sha256"] = _sha(files["checkpoint.json"])
    summary["decisions_sha256"] = _sha(files["decisions.json"])
    files["summary.json"] = encode(summary, canonical=True) + b"\n"
    target = root / _sha(files["summary.json"])
    with TemporaryDirectory(dir=root, prefix=".pending-") as temporary:
        stage = Path(temporary) / "payload"
        stage.mkdir()
        for name, raw in files.items():
            with (stage / name).open("xb") as stream:
                stream.write(raw)
        _read(stage, expected=target.name)
        if os.path.lexists(target):
            raise FileExistsError("该摘要的记录已存在，原记录已保留")
        stage.rename(target)
    return target


def _validate_summary(doc, rows):
    cfg = _config(
        doc["run_id"],
        doc["update"],
        doc["model_version"],
        doc["weights_sha256"],
        doc["mode"],
        doc["seed"],
        doc["max_steps"],
        doc["max_actions"],
    )
    _require(doc["format"] == MODEL_EPISODE_FORMAT)
    stamp = datetime.fromisoformat(doc["created_utc"])
    _require(stamp.tzinfo == UTC and stamp.isoformat(timespec="microseconds") == doc["created_utc"])
    _require(
        type(doc["observation_version"]) is int
        and doc["observation_version"] == OBSERVATION_VERSION
    )
    pool = doc["allowed_bands"]
    _require(isinstance(pool, list) and 1 <= len(pool) <= MAX_CHOICES)
    _require(all(re.fullmatch(r"band_[A-Za-z0-9_]{1,96}", x) for x in pool))
    _require(len(set(pool)) == len(pool) and (doc["band"] is None or doc["band"] in pool))
    _require(_integer(doc["steps"], 1, doc["max_steps"]) and doc["steps"] == len(rows))
    _require(_integer(doc["last_round"]))
    _require(type(doc["terminated"]) is bool)
    if doc["terminated"]:
        _require(doc["truncated"] is False and type(doc["victory"]) is bool)
        _require(doc["band"] in pool and re.fullmatch(r"[A-Za-z0-9_]{1,64}", doc["outcome"]))
        _require(doc["outcome"] != "step_limit")
    else:
        _require(doc["truncated"] is True and doc["steps"] == doc["max_steps"])
        _require(doc["victory"] is None and doc["outcome"] == "step_limit")
    for row in rows:
        _require(
            row.keys() == {"action_index", "action_count", "inference_ns", "observation_sha256"}
        )
        _require(_integer(row["action_count"], 1, doc["max_actions"]))
        _require(_integer(row["action_index"], 0, row["action_count"] - 1))
        _require(_integer(row["inference_ns"]) and is_digest(row["observation_sha256"]))
    timing = _timing(rows)
    _require(encode(timing) == encode({key: doc[key] for key in timing}))
    _require(
        doc.keys()
        == cfg.keys()
        | timing.keys()
        | {
            "format",
            "created_utc",
            "observation_version",
            "engine_sha256",
            "rules_version",
            "allowed_bands",
            "band",
            "steps",
            "last_round",
            "terminated",
            "truncated",
            "outcome",
            "victory",
            "receipt_digest",
            "checkpoint_sha256",
            "decisions_sha256",
        }
    )


def _validate_checkpoint(doc, checkpoint):
    _require(checkpoint.keys() == {"format", "engine_sha256", "rules_version", "events", "digest"})
    _require(checkpoint["format"] == "weishu-session/1")
    for key in ("engine_sha256", "rules_version"):
        _require(is_digest(doc[key]) and doc[key] == checkpoint[key])
    body = {key: value for key, value in checkpoint.items() if key != "digest"}
    _require(fingerprint(body) == checkpoint["digest"] == doc["receipt_digest"])
    events = checkpoint["events"]
    _require(isinstance(events, list) and len(events) == doc["steps"] + 1)
    band = None
    for step, event in enumerate(events):
        _require(event.keys() == {"request", "receipt"} and is_digest(event["receipt"]))
        req = event["request"]
        if step == 0:
            _require(req.keys() - {"players"} == {"op", "mode", "seats", "seed"})
            _require(req["op"] == "reset" and _integer(req["seats"], 1, 1))
            _require(
                _integer(req["seed"]) and req["seed"] == doc["seed"] and req["mode"] == doc["mode"]
            )
            if "players" in req:
                players = req["players"]
                _require(isinstance(players, list) and len(players) <= 1)
                _require(all(isinstance(p, dict) for p in players))
            continue
        _require(
            req.keys() == {"op", "id", "action"} and req["op"] == "step" and _integer(req["id"])
        )
        action = req["action"]
        _require(isinstance(action, list) and action and action[0] in ACTION_CODES)
        if action[0] == "pickBand":
            _require(band is None and len(action) == 2 and action[1] in doc["allowed_bands"])
            band = action[1]
    _require(band == doc["band"])


def _read(directory, *, expected=None):
    try:
        folder = _folder(directory)
        digest = folder.name if expected is None else expected
        _require(is_digest(digest))
        with os.scandir(folder) as entries:
            for item in entries:
                _require(item.name in _LIMITS, "对局目录只接受已发布的三份 JSON 材料")
        summary = _file(folder, "summary.json", digest)
        trace = _file(folder, "decisions.json", summary["decisions_sha256"])
        _require(trace.keys() == {"steps"} and isinstance(trace["steps"], list))
        _validate_summary(summary, trace["steps"])
        checkpoint = _file(folder, "checkpoint.json", summary["checkpoint_sha256"])
        _validate_checkpoint(summary, checkpoint)
        return summary, trace["steps"], checkpoint
    except (
        OSError,
        TypeError,
        AttributeError,
        KeyError,
        ValueError,
        OverflowError,
        RecursionError,
    ) as exc:
        raise ValueError("模型对局未完整发布或校验失败") from exc


def read_model_episode(directory: Path | str) -> dict:
    """Check bounded files and their digests, returning only allowlisted, path-free metadata."""
    return _read(directory)[0]


def verify_model_episode(
    directory: Path | str,
    *,
    executable: Path | str | None = None,
    data_dir: Path | str | None = None,
    rules: str = "auto",
    versions_dir: Path | str | None = None,
) -> dict:
    """Recompute public inputs, candidate identities, engine receipts and the final boundary.

    Only the installed engine, or one explicitly supplied by the trusted Python caller,
    may run. Nothing in the episode selects model code, weights or a filesystem path.
    """
    summary, rows, checkpoint = _read(directory)
    events = checkpoint["events"]
    try:
        engine = replay_engine(summary["engine_sha256"], executable)
        with WeishuEnv(
            engine,
            data_dir,
            mode=summary["mode"],
            players=events[0]["request"].get("players"),
            allowed_bands=summary["allowed_bands"],
            rules_version=summary["rules_version"],
            rules=rules,
            versions_dir=versions_dir,
            max_steps=summary["max_steps"],
            max_actions=summary["max_actions"],
        ) as env:
            obs, info = env.reset(seed=summary["seed"])
            for step, row in enumerate(rows, 1):
                index = row["action_index"]
                request = events[step]["request"]
                _require(info["action_count"] == row["action_count"])
                _require(_obs_hash(obs) == row["observation_sha256"], "公开观测与记录不符")
                _require(obs["action_mask"][index] == 1 and env.view["id"] == request["id"])
                _require(
                    encode(env.actions[index]) == encode(request["action"]),
                    "候选编号对应的动作不符",
                )
                obs, _, done, cut, info = env.step(index)
                _require((done or cut) == (step == len(rows)), "对局边界与记录不符")
            _require(env.session.checkpoint(env.view)["digest"] == summary["receipt_digest"])
            end = _ending(env.view, done, cut)
            _require(all(summary[key] == value for key, value in end.items()))
    except (
        OSError,
        SessionError,
        ValueError,
        TypeError,
        KeyError,
        IndexError,
        AttributeError,
        OverflowError,
        RecursionError,
    ) as exc:
        raise ValueError("模型对局复算失败，请核对内核、规则与决策记录") from exc
    return summary
