"""Optional, local training summaries. Only the trainer writes. Browsers pull a bounded tail."""

from __future__ import annotations

import json
import math
import os
import re
import secrets
import stat
from copy import deepcopy
from datetime import UTC, datetime
from itertools import islice
from pathlib import Path
from threading import Lock
from time import monotonic, time_ns

from .rules._bundle import parse_json

_TTL = 1.0
_STALE_MS = 90_000
_MAX_INT = 2**53 - 1
_MAX_LOG = 1024**3
_MAX_META = 8192
_MAX_ROW = 4096
_TAIL = 96 * 1024
_POINTS = 160
_EXPORT_BYTES = 8 * 1024**2
_EXPORT_ROWS = 32_000
_SCAN = 64
_RUNS = 12
_LIVE = {"running", "saving", "evaluating"}
_DONE = {"completed", "stopped", "failed"}
_EVAL = {"eval_episodes", "eval_boss_entries", "eval_wins"}
_COUNTS = _EVAL | {"episodes", "samples"}
_NONNEGATIVE = {
    "learning_rate",
    "grad_norm",
    "decisions_per_s",
    "step_ms_p95",
    "ram_mib",
    "vram_mib",
}
_USAGE = {"cpu_percent", "gpu_percent"}
_METRICS = (
    _USAGE
    | _COUNTS
    | _NONNEGATIVE
    | {"loss", "policy_loss", "value_loss", "reward_mean", "entropy", "approx_kl", "clip_fraction"}
)
_VERSIONS = {
    "model",
    "code",
    "engine",
    "rules",
    "data",
    "reward",
    "observation",
    "evaluation",
    "schedule",
    "metrics",
}
_REJECTED = (ValueError, TypeError, OSError, KeyError, OverflowError, RecursionError)


def _ms():
    return time_ns() // 1_000_000


def _utc(ms):
    return datetime.fromtimestamp(ms / 1000, UTC).isoformat(timespec="milliseconds")


def _check(ok, message="训练指标格式不符"):
    if not ok:
        raise ValueError(message)


def _integer(n):
    return type(n) is int and 0 <= n <= _MAX_INT


def validate_run_id(value: str) -> None:
    """Require a short local directory component shared with evaluation records."""
    _check(
        isinstance(value, str)
        and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}", value)
        and ".." not in value
        and not value.endswith(".")
        and not re.fullmatch(r"CON|NUL|AUX|PRN|COM[1-9]|LPT[1-9]", value.split(".")[0].upper()),
        "实验标识需为安全的目录短名",
    )


def validate_label(text: str) -> None:
    """Allow compact model and revision labels, excluding paths and markup."""
    _check(
        isinstance(text, str) and text.strip() and re.fullmatch(r"[\w .+()\-]{1,64}", text),
        "请用不含路径的简短名称或版本号",
    )


def _message(text: str) -> None:
    _check(
        isinstance(text, str)
        and text.strip()
        and re.fullmatch(r"[\w .+()\-，。；、·（）%「」]{1,128}", text),
        "训练日志请用 128 字内的公开短句，避免路径、凭据和异常正文",
    )


def _metadata(doc):
    _check(
        doc.keys() - {"customMetrics"}
        == {"schema", "id", "stream", "algorithm", "model", "versions", "createdMs"}
    )
    _check(_integer(doc["schema"]) and doc["schema"] == 1 and _integer(doc["createdMs"]))
    _check(0 < doc["createdMs"] <= _ms() + 300_000)
    _check(re.fullmatch("[0-9a-f]{16}", doc["stream"]))
    validate_run_id(doc["id"])
    validate_label(doc["algorithm"])
    validate_label(doc["model"])
    custom = doc.get("customMetrics", {})
    _check(isinstance(custom, dict) and len(custom) <= 16, "最多声明 16 个自定义指标")
    for key, label in custom.items():
        _check(
            isinstance(key, str) and re.fullmatch(r"custom_[a-z][a-z0-9_]{0,31}", key),
            "自定义指标请用 custom_ 加小写英文标识",
        )
        validate_label(label)
        _check(len(label) <= 28, "指标标签请控制在 28 字内")
    _check(len(set(custom.values())) == len(custom), "请区分各自定义指标标签")
    versions = doc["versions"]
    _check(isinstance(versions, dict) and versions.keys() <= _VERSIONS, "不支持的版本字段")
    for value in versions.values():
        validate_label(value)


def _metrics(values, versions, custom=()):
    _check(
        isinstance(values, dict) and values and values.keys() <= _METRICS.union(custom),
        "请检查指标名称",
    )
    for name, value in values.items():
        _check(
            type(value) in (int, float) and abs(value) <= _MAX_INT and math.isfinite(value),
            "指标必须是有限的数值",
        )
        if name in _USAGE:
            _check(0 <= value <= 100, "使用率应在 0 至 100 之间")
        if name in _COUNTS:
            _check(_integer(value), "计数必须是非负整数")
        if name in _NONNEGATIVE:
            _check(value >= 0, "耗时、吞吐、内存、显存、梯度范数和学习率不能为负")
    if "clip_fraction" in values:
        _check(0 <= values["clip_fraction"] <= 1, "裁剪比例应在 0 至 1 之间")
    if _EVAL & values.keys():
        _check(
            _EVAL <= values.keys() and "evaluation" in versions, "请一并提供评估条件版本和三项计数"
        )
        n = values["eval_episodes"]
        _check(
            n > 0 and max(values["eval_boss_entries"], values["eval_wins"]) <= n,
            "评估分母与计数不一致",
        )


def _entry(doc, meta, previous):
    _check(isinstance(doc, dict) and doc["stream"] == meta["stream"])
    _check(_integer(doc["seq"]) and doc["seq"] > 0)
    _check(_integer(doc["atMs"]) and meta["createdMs"] <= doc["atMs"] <= _ms() + 300_000)
    if previous:
        _check(previous["status"] in _LIVE and doc["seq"] == previous["seq"] + 1)
        _check(doc["atMs"] >= previous["atMs"])
    keys = {"stream", "seq", "status", "atMs"}
    if doc["status"] in _DONE:
        _check(doc.keys() == keys)
        return
    if "message" in doc:
        _message(doc["message"])
        keys.add("message")
    _check(doc["status"] in _LIVE and doc.keys() == keys | {"step", "envSteps", "metrics"})
    _check(_integer(doc["step"]), "模型更新次数必须为非负整数")
    _check(doc["envSteps"] is None or _integer(doc["envSteps"]), "环境决策数必须为非负整数")
    if previous:
        _check(doc["step"] >= previous["step"], "模型更新次数不能回退")
        if previous["envSteps"] is not None:
            _check(
                doc["envSteps"] is not None and doc["envSteps"] >= previous["envSteps"],
                "已上报的累计环境决策数不能丢失或回退",
            )
    _metrics(doc["metrics"], meta["versions"], meta.get("customMetrics", {}))


def _stamp(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _safe(path, *, directory=False, limit=_MAX_META):
    info = path.lstat()
    _check(not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    if directory:
        _check(stat.S_ISDIR(info.st_mode))
    else:
        _check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= limit)
    return _stamp(info)


def _root(path, create=False):
    _check(not str(path).startswith(("//", "\\\\")), "请使用本机实验目录")
    for part in (*reversed(path.parents), path):
        try:
            _safe(part, directory=True)
        except FileNotFoundError:
            if not create:
                return False
            part.mkdir(exist_ok=True)
            _safe(part, directory=True)
    return True


def _line(data, *, limit=_MAX_ROW):
    raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    _check(len(raw) < limit, f"训练记录超过 {limit} 字节限制")
    return raw + b"\n"


class TrainingWriter:
    """One already-aggregated metrics stream per experiment. Never opens an existing run."""

    def __init__(
        self,
        root: Path,
        run_id: str,
        *,
        algorithm: str,
        model: str,
        versions: dict | None = None,
        custom_metrics: dict[str, str] | None = None,
    ):
        meta = {
            "schema": 1,
            "id": run_id,
            "stream": secrets.token_hex(8),
            "algorithm": algorithm,
            "model": model,
            "versions": {} if versions is None else dict(versions),
            "createdMs": _ms(),
        }
        if custom_metrics is not None:
            _check(isinstance(custom_metrics, dict))
            meta["customMetrics"] = dict(custom_metrics)
        _metadata(meta)
        raw = _line(meta, limit=_MAX_META)
        root = Path(root).absolute()
        _root(root, create=True)
        folder = root / run_id
        folder.mkdir()
        _safe(folder, directory=True)
        self._meta = meta
        self._last = None
        self._file = (folder / "metrics.jsonl").open("xb", buffering=0)
        try:
            temp = folder / "run.tmp"
            with temp.open("xb") as f:
                f.write(raw)
            temp.replace(folder / "run.json")
        except BaseException:
            self._file.close()
            raise

    def _write(self, status, **fields):
        _check(not self._file.closed, "该实验已经结束")
        row = {
            "stream": self._meta["stream"],
            "seq": self._last["seq"] + 1 if self._last else 1,
            "status": status,
            "atMs": _ms(),
            **fields,
        }
        _entry(row, self._meta, self._last)
        raw = _line(row)
        _check(self._file.tell() + len(raw) <= _MAX_LOG, "请创建新实验分段记录")
        if self._file.write(raw) != len(raw):
            self._file.close()
            raise OSError("指标未完整写入")
        self._last = row

    def log(
        self,
        step: int,
        metrics: dict,
        *,
        env_steps: int | None = None,
        status="running",
        message: str | None = None,
    ):
        """Report the optimizer update count and optional cumulative environment decisions."""
        _check(status in _LIVE, "请用 finish 结束实验")
        extra = {"message": message} if message is not None else {}
        self._write(status, step=step, metrics=metrics, envSteps=env_steps, **extra)

    def finish(self, status="completed"):
        _check(status in _DONE, "请指定 completed、stopped 或 failed")
        try:
            self._write(status)
        finally:
            self._file.close()

    def __enter__(self):
        return self

    def __exit__(self, kind, exc, traceback):
        if not self._file.closed:
            self.finish("completed" if kind is None else "failed")


def _read(path, stamp, limit):
    # A concurrent append is safe. Consume just the size captured before opening.
    start = max(0, stamp[2] - limit)
    with path.open("rb") as stream:
        info = os.fstat(stream.fileno())
        _check(_stamp(info)[:2] == stamp[:2] and info.st_nlink == 1 and info.st_size >= stamp[2])
        stream.seek(start)
        data = stream.read(stamp[2] - start)
        _check(len(data) == stamp[2] - start)
    return data


def _run(folder, stamps, *, complete=False):
    meta = parse_json(_read(folder / "run.json", stamps[0], _MAX_META), "run")
    _metadata(meta)
    _check(meta["id"] == folder.name)
    limit = _EXPORT_BYTES if complete else _TAIL
    if complete and stamps[1][2] > limit:
        raise OverflowError
    raw = _read(folder / "metrics.jsonl", stamps[1], limit)
    if complete and raw.count(b"\n") > _EXPORT_ROWS:
        raise OverflowError
    trimmed = stamps[1][2] > limit
    if trimmed:
        raw = raw.partition(b"\n")[2]
    lines = raw.split(b"\n")
    tail = lines.pop()
    _check(len(tail) < _MAX_ROW and (lines or not trimmed))
    previous, points = None, []
    for line in lines:
        _check(len(line) < _MAX_ROW)
        row = parse_json(line, "metric")
        _entry(row, meta, previous)
        if not previous and not trimmed:
            _check(row["seq"] == 1)
        previous = row
        if row["status"] in _LIVE:
            points.append(
                {
                    key: row[key]
                    for key in ("seq", "atMs", "step", "envSteps", "metrics", "status", "message")
                    if key in row
                }
            )
    updated = previous["atMs"] if previous else meta["createdMs"]
    return {
        "id": meta["id"],
        "model": meta["model"],
        "algorithm": meta["algorithm"],
        "versions": meta["versions"],
        **({"customMetrics": meta["customMetrics"]} if "customMetrics" in meta else {}),
        "createdUtc": _utc(meta["createdMs"]),
        "updatedUtc": _utc(updated),
        "updatedMs": updated,
        "status": previous["status"] if previous else "waiting",
        "points": points if complete else points[-_POINTS:],
        "trimmed": trimmed or (not complete and len(points) > _POINTS),
        "pendingTail": bool(tail),
    }


class TrainingMonitor:
    """Read recent local runs on demand. No watcher thread, trainer calls or weights."""

    def __init__(self, root: Path):
        self.root = Path(root).absolute()
        self._lock = Lock()
        self._export_lock = Lock()
        self._runs = {}
        self._snapshot = None
        self._expires = 0.0

    def _refresh(self):
        result = {"schema": 1, "runs": [], "skipped": 0, "limited": False, "unavailable": False}
        candidates, cache = [], {}
        try:
            if not _root(self.root):
                self._runs.clear()
                return result
            with os.scandir(self.root) as paths:
                for i, entry in enumerate(islice(paths, _SCAN + 1)):
                    if i == _SCAN:
                        result["limited"] = True
                        break
                    try:
                        validate_run_id(entry.name)
                        folder = self.root / entry.name
                        _safe(folder, directory=True)
                        stamps = (
                            _safe(folder / "run.json"),
                            _safe(folder / "metrics.jsonl", limit=_MAX_LOG),
                        )
                        candidates.append((stamps[1][3], folder, stamps))
                    except _REJECTED:
                        result["skipped"] += 1
        except _REJECTED:
            result["unavailable"] = True
            self._runs.clear()
            return result
        result["limited"] |= len(candidates) > _RUNS
        for _, folder, stamps in sorted(candidates, reverse=True)[:_RUNS]:
            try:
                prior = self._runs.get(folder.name)
                run = prior[1] if prior and prior[0] == stamps else _run(folder, stamps)
                cache[folder.name] = stamps, run
                if run["status"] in _LIVE and _ms() - run["updatedMs"] > _STALE_MS:
                    run = run | {"status": "stale"}
                result["runs"].append(run)
            except _REJECTED:
                result["skipped"] += 1
        self._runs = cache
        result["runs"].sort(key=lambda r: r["updatedMs"], reverse=True)
        return result

    def changed(self):
        """A local writer has committed a new record. Refresh on the next request."""
        with self._lock:
            self._expires = 0.0

    def history(self, run_id: str) -> dict:
        """Recheck the full prefix of one visible experiment, only on explicit request."""
        validate_run_id(run_id)
        if not self._export_lock.acquire(blocking=False):
            raise BlockingIOError
        try:
            with self._lock:
                if run_id not in self._runs:
                    self._snapshot = self._refresh()
                _check(run_id in self._runs)
                prior = self._runs[run_id][0]
            folder = self.root / run_id
            _check(_root(folder))
            stamps = (_safe(folder / "run.json"), _safe(folder / "metrics.jsonl", limit=_MAX_LOG))
            _check(stamps[0] == prior[0] and stamps[1][:2] == prior[1][:2])
            _check(stamps[1][2] >= prior[1][2])
            return _run(folder, stamps, complete=True)
        except OverflowError:
            raise
        except _REJECTED as exc:
            raise ValueError("实验已变更或历史记录校验失败") from exc
        finally:
            self._export_lock.release()

    def snapshot(self) -> dict:
        with self._lock:
            if self._snapshot is None or monotonic() >= self._expires:
                self._snapshot = self._refresh()
                self._expires = monotonic() + _TTL
            return deepcopy(self._snapshot)
