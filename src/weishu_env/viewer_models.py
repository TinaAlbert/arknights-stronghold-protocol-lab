"""Bounded index and public provenance for offline, already published model games."""

from __future__ import annotations

import math
import os
import stat
from datetime import UTC, datetime
from itertools import islice
from pathlib import Path

from . import model_play
from .rules._bundle import fingerprint, is_digest
from .training_metrics import validate_label, validate_run_id

_SCAN = 512
_LIMIT = 64
_BUDGET = 16 * 1024 * 1024


def root(viewer) -> Path:
    from . import viewer_archive

    if viewer.model_games is not None:
        return Path(viewer.model_games).absolute()
    return viewer_archive._PROJECT / "outputs" / "model-games"


def is_model_path(viewer, checkpoint: Path) -> bool:
    """Recognize archives outside the index for explicit local --replay as well."""
    folder = checkpoint.parent
    if checkpoint.name != "checkpoint.json":
        return False
    return (
        folder.parent == root(viewer)
        or os.path.lexists(folder / "decisions.json")
        or is_digest(folder.name)
        and os.path.lexists(folder / "summary.json")
    )


def candidates(viewer, requested, filters=None):
    """Never follow a redirected root, read arbitrary names or walk an entire run tree."""
    directory = root(viewer)
    try:
        checked = model_play._folder(directory)
    except FileNotFoundError:
        return [], False, 0
    latest = []
    skipped = 0
    with os.scandir(checked) as entries:
        for entry in islice(entries, _SCAN):
            if not is_digest(entry.name):
                continue
            token = fingerprint({"model_episode": entry.name})
            if requested is not None and requested != token:
                continue
            try:
                info = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            if stat.S_ISDIR(info.st_mode) and model_play._local(info):
                latest.append((info.st_mtime_ns, token, Path(entry.path)))
        # Peek one entry past the bound without following or reading its contents.
        limited = next(entries, None) is not None
    budget = _BUDGET
    result = []
    for _, token, folder in sorted(latest, reverse=True):
        if filters:
            # Only a digest-checked summary is needed to reject an unrelated game.
            # Charge that read too. A hit still goes through full archive validation.
            try:
                model_play._folder(folder)
                cost = (folder / "summary.json").lstat().st_size
                if not 0 < cost <= model_play._LIMITS["summary.json"]:
                    skipped += 1
                    continue
                if cost > budget:
                    limited = True
                    continue
                budget -= cost
                summary = model_play._file(folder, "summary.json", folder.name)
                if any(summary[key] != value for key, value in filters.items()):
                    continue
            except (OSError, ValueError, KeyError, OverflowError, RecursionError):
                skipped += 1
                continue
        if len(result) == _LIMIT:
            limited = True
            break
        size = 0
        for name, maximum in model_play._LIMITS.items():
            try:
                size += min(maximum, (folder / name).lstat().st_size)
            except OSError:
                # An incomplete publication is counted by the library's normal guard.
                continue
        if size > budget:
            limited = True
            continue
        budget -= size
        result.append((token, folder))
    return result, limited, skipped


def verified(summary, folder, executable, rules):
    """Do not run inference. Re-read and validate the immutable identity before projection."""
    if rules.digest != summary["rules_version"]:
        raise ValueError("模型对局的规则版本不可用")
    checked = model_play.verify_model_episode(
        folder, executable=executable, data_dir=rules.data_dir
    )
    if checked != summary:
        raise ValueError("模型对局在读取时发生变化")
    return public(summary)


def public(doc):
    return {
        "runId": doc["run_id"],
        "update": doc["update"],
        "modelVersion": doc["model_version"],
        "weightsSha256": doc["weights_sha256"],
        "meanMs": doc["inference_mean_ms"],
        "p95Ms": doc["inference_p95_ms"],
        "steps": doc["inference_steps"],
        "truncated": doc["truncated"],
        "createdUtc": doc["created_utc"],
    }


def archived_origin(meta):
    """Archived labels document ancestry. They never establish a verified model episode."""
    if "model_origin" not in meta:
        if meta.get("parent_source") == "model":
            raise ValueError("缺少模型来源")
        return None
    label = meta["model_origin"]
    if not isinstance(label, dict) or label.keys() != {
        "runId",
        "update",
        "modelVersion",
        "weightsSha256",
        "meanMs",
        "p95Ms",
        "steps",
        "truncated",
        "createdUtc",
    }:
        raise ValueError("模型来源格式不符")
    validate_run_id(label["runId"])
    validate_label(label["modelVersion"])
    if not (
        meta["format"] == "weishu-branch/1"
        and is_digest(meta.get("root_digest"))
        and (meta.get("parent_source") != "model" or meta["parent_digest"] == meta["root_digest"])
        and type(label["update"]) is int
        and 0 <= label["update"] < 2**53
        and type(label["steps"]) is int
        and 1 <= label["steps"] <= 1024
        and type(label["truncated"]) is bool
        and (label["weightsSha256"] is None or is_digest(label["weightsSha256"]))
        and all(
            type(n) in (int, float) and 0 <= n <= 2**53 and math.isfinite(n)
            for n in (label["meanMs"], label["p95Ms"])
        )
        and isinstance(label["createdUtc"], str)
        and datetime.fromisoformat(label["createdUtc"]).tzinfo == UTC
        and datetime.fromisoformat(label["createdUtc"]).isoformat(timespec="microseconds")
        == label["createdUtc"]
    ):
        raise ValueError("模型来源标识不符")
    return dict(label)
