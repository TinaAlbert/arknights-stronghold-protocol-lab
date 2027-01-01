"""Pull-only, bounded progress of offline rollouts. No simulator, events or checkpoints."""

from __future__ import annotations

import math
import os
import re
import stat
from copy import deepcopy
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from time import monotonic

from .encoding import OBSERVATION_VERSION
from .exploration import EXPLORATION, is_custom_policy
from .rollout import BAND_NAMES, POLICY
from .rules._bundle import fingerprint, is_digest, parse_json

_COUNTS = ("episodes", "terminated", "truncated", "wins", "bossEntries", "decisions")
_PER_POLL = 32
_TTL = 1.0
_SMALL = 96 * 1024
_REPORT = 8 * 1024 * 1024
_REJECT = (OSError, ValueError, TypeError, KeyError, OverflowError, RecursionError)


def _require(ok):
    if not ok:
        raise ValueError("采集信息不完整或不一致")


def _integer(n, minimum=0):
    return type(n) is int and minimum <= n <= 2**53 - 1


def _stamp(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _inspect(path, *, directory=False, limit=_SMALL):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    _require(not (getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT))
    if directory:
        _require(stat.S_ISDIR(info.st_mode))
    else:
        _require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= limit)
    return _stamp(info)


def _folder(root):
    # Check each component before descending, including Windows junctions. Don't resolve links.
    _require(not str(root).startswith(("//", "\\\\")))
    for path in (*reversed(root.parents), root):
        if not _inspect(path, directory=True):
            return False
    return True


def _read(path, stamp):
    with path.open("rb") as stream:
        before = os.fstat(stream.fileno())
        # On Windows fstat and lstat may disagree about creation vs. change time.
        _require(_stamp(before)[:4] == stamp[:4] and before.st_nlink == 1)
        data = stream.read(before.st_size + 1)
        _require(
            len(data) == before.st_size and _stamp(os.fstat(stream.fileno())) == _stamp(before)
        )
    _require(_inspect(path, limit=_REPORT) == stamp)
    return parse_json(data, path.name)


def _empty(key, status):
    return {
        "id": key,
        "status": status,
        "policy": None,
        "mode": None,
        "expected": None,
        "workers": None,
        **dict.fromkeys(_COUNTS, 0),
        "seconds": None,
        "decisionsPerSecond": None,
        "stepMsP95": None,
        "lastResultUtc": None,
        "bands": [],
    }


def _plan(doc):
    _require(_integer(doc["schema"]) and doc["schema"] == 1)
    _require(doc.get("source", "offline_simulation") == "offline_simulation")
    _require(doc.get("battle", "detailed") == "detailed")
    _require(_integer(doc["observation"]) and doc["observation"] == OBSERVATION_VERSION)
    _require(is_digest(doc["code_sha256"]))
    if is_custom_policy(doc["policy"]):
        _require(is_digest(doc["policy_sha256"]))
    else:
        _require(doc["policy"] in (POLICY, EXPLORATION))
        if "policy_sha256" in doc:
            _require(doc["policy"] == EXPLORATION and is_digest(doc["policy_sha256"]))
    cfg = doc["config"]
    _require(re.fullmatch(r"mode_single_[A-Za-z0-9_]{1,48}", cfg["mode"]))
    bands = cfg["bands"]
    _require(isinstance(bands, list) and 1 <= len(bands) <= 512)
    _require(all(re.fullmatch(r"band_[A-Za-z0-9_]{1,96}", k) for k in bands))
    _require(len(set(bands)) == len(bands))
    _require(_integer(cfg["workers"], 1) and cfg["workers"] <= 8)
    _require(_integer(cfg["first_seed"]) and _integer(cfg["seeds_per_band"], 1))
    _require(cfg["first_seed"] + cfg["seeds_per_band"] <= 2**32)
    _require(_integer(cfg["max_steps"], 1) and _integer(cfg["max_actions"], 1))
    _require(type(cfg["record"]) is bool)
    if "preferences" in doc:
        _require(isinstance(doc["preferences"], dict))
        _require(fingerprint(doc["preferences"]) == doc["preferences_sha256"])
        _require(isinstance(doc["preference_source"], str) and doc["preference_source"].strip())
    else:
        _require("preferences_sha256" not in doc and "preference_source" not in doc)
    return len(bands) * cfg["seeds_per_band"]


def _job(doc, cfg, index):
    bands = cfg["bands"]
    _require(_integer(doc["seed"]) and doc["seed"] == cfg["first_seed"] + index // len(bands))
    _require(doc["opening"] == bands[index % len(bands)])


def _summary(doc, manifest, index):
    cfg = manifest["config"]
    _job(doc, cfg, index)
    _require(_integer(doc["schema"]) and doc["schema"] == 1)
    _require(doc["source"] == "offline_simulation" and doc["battle"] == "detailed")
    _require(doc["mode"] == cfg["mode"] and doc["policy"] == manifest["policy"])
    _require(doc["split_group"] == f"simcore-seed-{doc['seed']}")
    _require(doc["allowed_bands"] == cfg["bands"] and doc["recorded"] is cfg["record"])
    _require(
        _integer(doc["observation_version"])
        and doc["observation_version"] == manifest["observation"]
    )
    for field in ("preferences", "preferences_sha256", "preference_source", "policy_sha256"):
        _require(doc.get(field) == manifest.get(field))
    if manifest["policy"] == EXPLORATION:
        _require(doc["exploration"]["stream_id"] == f"weishu/{EXPLORATION}/job-{index:05d}")
    else:
        _require("exploration" not in doc)
    _require(all(is_digest(doc[k]) for k in ("engine_sha256", "rules_version", "receipt_digest")))
    _require(is_digest(doc["events_sha256"]) if cfg["record"] else doc["events_sha256"] is None)
    _require(_integer(doc["steps"], 1) and doc["steps"] <= cfg["max_steps"])
    _require(_integer(doc["max_candidates"], 1) and doc["max_candidates"] <= cfg["max_actions"])
    counts = doc["action_counts"]
    _require(isinstance(counts, dict) and all(_integer(c) for c in counts.values()))
    _require(sum(counts.values()) == doc["steps"])
    _require(_integer(doc["boss_round"], 1) and _integer(doc["last_round"]))
    _require(all(type(doc[k]) is bool for k in ("terminated", "truncated", "boss_entered")))
    _require(not doc["boss_entered"] or doc["last_round"] >= doc["boss_round"])
    _require(isinstance(doc["outcome"], str) and 0 < len(doc["outcome"]) <= 128)
    _require(doc["truncated"] != doc["terminated"])
    if doc["truncated"]:
        _require(doc["victory"] is None and doc["outcome"] == "step_limit")
        _require(doc["steps"] == cfg["max_steps"])
    else:
        _require(type(doc["victory"]) is bool and doc["outcome"] != "step_limit")
    # Keep only fields which can be reconciled with the final report.
    return {
        k: doc[k]
        for k in (
            "seed",
            "opening",
            "steps",
            "terminated",
            "truncated",
            "victory",
            "boss_entered",
            "last_round",
            "max_candidates",
            "outcome",
            "rules_version",
            "engine_sha256",
            "receipt_digest",
            "events_sha256",
            "boss_round",
        )
    }


def _check_report(view, report, entries):
    _require(_integer(report.get("schema", 1)) and report.get("schema", 1) == 1)
    _require(report.get("source", "offline_simulation") == "offline_simulation")
    _require(report.get("policy", view["policy"]) == view["policy"])
    details = report["episodes_detail"]
    _require(isinstance(details, list) and len(details) == view["expected"])
    for index, (_, row) in entries.items():
        detail = details[index]
        _require(detail["directory"] == f"episode-{index:05d}")
        for key, value in row.items():
            if key != "boss_round":
                _require(type(detail[key]) is type(value) and detail[key] == value)
        _require(all(report[k] == row[k] for k in ("engine_sha256", "rules_version")))
    for key in (*_COUNTS, "workers"):
        value = report["boss_entries" if key == "bossEntries" else key]
        _require(_integer(value) and value == view[key])
    _require(
        _integer(report["max_candidates"])
        and report["max_candidates"] == max(row["max_candidates"] for _, row in entries.values())
    )
    for key in (
        "seconds",
        "decisions_per_s",
        "complete_games_per_s",
        "step_ms_p95",
        "step_ms_max",
        "step_ms_mean",
    ):
        _require(
            type(report[key]) in (float, int) and math.isfinite(report[key]) and report[key] >= 0
        )
    _require(report["seconds"] > 0)
    _require(math.isclose(report["decisions_per_s"], view["decisions"] / report["seconds"]))
    _require(math.isclose(report["complete_games_per_s"], view["terminated"] / report["seconds"]))
    _require(max(report["step_ms_mean"], report["step_ms_p95"]) <= report["step_ms_max"])
    view.update(
        status="reported",
        seconds=report["seconds"],
        decisionsPerSecond=report["decisions_per_s"],
        stepMsP95=report["step_ms_p95"],
    )


class _Batch:
    def __init__(self, key, root):
        self.key, self.root = key, root.absolute()
        self.reset()

    def reset(self):
        self.manifest_stamp = self.report_stamp = self.report = None
        self.entries = {}
        self.failures = set()
        self.checked = 0
        self.cursor = 0

    def _failed(self, directory, index=None):
        path = directory / "failure.json"
        stamp = _inspect(path)
        if stamp is None:
            return False
        doc = _read(path, stamp)
        _require(isinstance(doc["type"], str) and isinstance(doc["message"], str))
        if index is not None:
            _job(doc, self.manifest["config"], index)
        return True

    def _scan(self, expected, reported):
        # Each worker publishes its own strided jobs in order. Avoid scanning a large
        # unstarted tail, revisiting the first holes as soon as new results arrive.
        count = min(_PER_POLL, expected)
        for n in range(count):
            index = (self.cursor + n) % expected
            directory = self.root / f"episode-{index:05d}"
            summary = directory / "summary.json"
            stamp = None
            self.failures.discard(index)
            if _inspect(directory, directory=True):
                if self._failed(directory, index):
                    self.failures.add(index)
                stamp = _inspect(summary)
            if not stamp:
                _require(not reported and index not in self.entries)
            elif index not in self.entries or self.entries[index][0] != stamp:
                self.entries[index] = stamp, _summary(_read(summary, stamp), self.manifest, index)
        if reported:
            self.cursor = (self.cursor + count) % expected
            self.checked = min(expected, self.checked + count)
        else:
            while self.cursor in self.entries and self.cursor < expected:
                self.cursor += 1
            self.cursor %= expected

    def _poll(self):
        if not _folder(self.root):
            self.reset()
            return _empty(self.key, "waiting")
        path = self.root / "manifest.json"
        stamp = _inspect(path)
        report_path = self.root / "report.json"
        report_stamp = _inspect(report_path, limit=_REPORT)
        failed = self._failed(self.root)
        if not stamp:
            _require(not report_stamp and not failed)
            self.reset()
            return _empty(self.key, "waiting")
        if self.manifest_stamp != stamp:
            self.reset()
            self.manifest = _read(path, stamp)
            self.expected = _plan(self.manifest)
            self.manifest_stamp = stamp
        cfg = self.manifest["config"]
        expected = self.expected
        _require(not _inspect(self.root / f"episode-{expected:05d}", directory=True))
        if self.report_stamp != report_stamp:
            # Verify every job against this report, including those seen before publication.
            # Keep the circular cursor so the newest summaries are counted first. Starting
            # at zero again hides the last jobs for an entire pass through a large batch.
            self.report_stamp, self.report = report_stamp, None
            self.checked = 0
            if not report_stamp:
                self.cursor = 0
        self._scan(expected, bool(report_stamp))
        failed = failed or bool(self.failures)
        _require(not (failed and report_stamp))
        _require(_inspect(path) == stamp)

        view = _empty(self.key, "failed" if failed else "partial")
        view.update(
            policy=self.manifest["policy"],
            mode=cfg["mode"],
            expected=expected,
            workers=min(cfg["workers"], expected),
        )
        bands = {
            k: {
                "id": k,
                "name": BAND_NAMES.get(k, k),
                "expected": cfg["seeds_per_band"],
                **dict.fromkeys(_COUNTS, 0),
            }
            for k in cfg["bands"]
        }
        versions = set()
        latest = None
        for stamp, row in self.entries.values():
            versions.add((row["engine_sha256"], row["rules_version"], row["boss_round"]))
            latest = max(stamp[3], latest or stamp[3])
            band = bands[row["opening"]]
            band["episodes"] += 1
            band["terminated"] += row["terminated"]
            band["truncated"] += row["truncated"]
            band["wins"] += row["victory"] is True
            band["bossEntries"] += row["boss_entered"]
            band["decisions"] += row["steps"]
        _require(len(versions) <= 1)
        view["bands"] = list(bands.values())
        for key in _COUNTS:
            view[key] = sum(b[key] for b in view["bands"])
        if latest is not None:
            view["lastResultUtc"] = datetime.fromtimestamp(latest / 1e9, UTC).isoformat()
        if report_stamp and self.checked < expected:
            view["reportChecked"] = self.checked
        elif report_stamp:
            if self.report is None:
                self.report = _read(report_path, report_stamp)
            _require(len(self.entries) == expected)
            _require(self.report.get("policy_sha256") == self.manifest.get("policy_sha256"))
            if "policy_sha256" in self.manifest:
                _require(self.report["policy"] == self.manifest["policy"])
            _check_report(view, self.report, self.entries)
        return view

    def poll(self):
        try:
            return self._poll()
        except _REJECT:
            self.reset()
            return _empty(self.key, "invalid")


class ProgressSource:
    """A viewer owns one source. Neither the request nor file contents choose a path."""

    def __init__(self, project: Path, watch: Path | None = None):
        # Keep the project argument for existing callers. Never infer a directory from it.
        self._batches = [] if watch is None else [_Batch("watch", watch)]
        self._lock = Lock()
        self._expires = 0.0
        self._cache = None

    def snapshot(self) -> dict:
        with self._lock:
            if self._cache is None or monotonic() >= self._expires:
                self._cache = {
                    "schema": 1,
                    "batches": [b.poll() for b in self._batches],
                }
                self._expires = monotonic() + _TTL
            return deepcopy(self._cache)
