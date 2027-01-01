"""Ordered, bounded validation of offline recordings with independent simulator sessions."""

from __future__ import annotations

import json
import re
from collections import Counter, deque
from collections.abc import Callable, Iterable, Mapping
from collections.abc import Set as AbstractSet
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from copy import deepcopy
from itertools import islice
from pathlib import Path
from threading import Lock

from .rule_selector import RuleSelectionError, _select_rules

__all__ = ["validate_dataset"]

_EPISODE = re.compile(r"episode-[0-9]{5,}")
_SUFFIXES = (".json", ".json.gz", ".jsonl", ".jsonl.gz")
_STATUSES = ("valid", "invalid", "unverifiable")


class _Pins:
    """Pin each selection once per batch, including failures without retaining tracebacks."""

    def __init__(self):
        self._lock = Lock()
        self._choices = {}
        self._failures = {}
        self._rules = {}
        self._engines = {}

    def resolve(self, rules, *, data_dir=None, recorded=None, versions_dir=None):
        # A batch has one selector. Only auto without a pinned directory may
        # choose different packs for recordings with different provenance.
        key = recorded if rules == "auto" and data_dir is None else None
        with self._lock:
            if key not in self._choices and key not in self._failures:
                try:
                    path, digest = _select_rules(
                        rules, data_dir=data_dir, recorded=key, versions_dir=versions_dir
                    )
                except (ValueError, OSError) as exc:
                    self._failures[key] = getattr(exc, "code", "rules_unavailable"), str(exc)
                else:
                    self._choices[key] = path
                    self._rules.setdefault(path, digest)
            if key in self._failures:
                raise RuleSelectionError(*self._failures[key])
            path = self._choices[key]
            if recorded is not None and self._rules[path] != recorded:
                raise RuleSelectionError(
                    "version_mismatch", f"批次固定规则 {self._rules[path]} 与原记录 {recorded} 不符"
                )
            return path

    def check(self, path, rules_version, executable, engine_sha256):
        with self._lock:
            if self._rules.get(path) != rules_version:
                raise RuntimeError("本批次校验期间规则包发生变化，已停止校验该记录")
            if self._engines.setdefault(executable, engine_sha256) != engine_sha256:
                raise RuntimeError("本批次校验期间内核发生变化，已停止校验该记录")


def _discover(path):
    if not path.is_dir() or _EPISODE.fullmatch(path.absolute().name):
        yield path
        return
    entries = sorted(p for p in path.iterdir() if not p.is_symlink() and not p.is_junction())
    names = {p.name for p in entries}
    # Renaming an episode must not downgrade it to a standalone checkpoint.
    if "checkpoint.json" in names and names.intersection({"events.jsonl.gz", "summary.json"}):
        yield path
        return
    batch = any(_EPISODE.fullmatch(p.name) and p.is_dir() for p in entries)
    for entry in entries:
        if entry.is_dir():
            yield from _discover(entry)
        elif batch and entry.name in {"manifest.json", "report.json", "failure.json"}:
            continue
        elif entry.name.lower().endswith(_SUFFIXES) and entry.is_file():
            yield entry


def _paths(source, output):
    if isinstance(source, (str, Path)):
        source = [source]
    elif isinstance(source, Mapping):
        raise TypeError("批量校验需要目录或路径集合，单份记录请用 validate_record")
    elif isinstance(source, AbstractSet):
        source = sorted(source, key=str)
    destination = output.resolve() if output is not None else None
    paths = []
    for root in map(Path, source):
        if destination is not None and root.resolve().is_relative_to(destination):
            raise FileExistsError(f"输出目录不能包含输入路径，{root}")
        paths.extend(_discover(root))
    return paths


def _ordered(paths, workers, validate):
    # Executor.map on Python 3.12 eagerly submits every path. Keep at most
    # workers full reports (including cleaned trees) alive at any time.
    if workers == 1 or len(paths) < 2:
        yield from map(validate, paths)
        return
    todo = iter(paths)
    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="validate") as pool:
        pending = deque(pool.submit(validate, p) for p in islice(todo, workers))
        while pending:
            yield pending.popleft().result()
            if (path := next(todo, None)) is not None:
                pending.append(pool.submit(validate, path))


def _write(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(value, stream, ensure_ascii=False, allow_nan=False)
        stream.write("\n")


def _compact(report):
    # Keep scalar metadata and the first problem location. Large action payloads,
    # saved routes and complete issue lists only go to the optional JSONL file.
    def scalars(row):
        return {
            key: value[:512] if isinstance(value, str) else value
            for key, value in row.items()
            if value is None or type(value) in (bool, int, float, str)
        }

    issues = report["issues"]
    return dict(
        scalars(report),
        source=report["source"],
        first_issue=scalars(issues[0]) if issues else None,
        issue_counts=dict(Counter(issue["code"] for issue in issues)),
    )


def _summary(reports):
    counts = dict.fromkeys(_STATUSES, 0)
    issues = Counter()
    groups = {}
    for report in reports:
        status = report["status"]
        counts[status] += 1
        issues.update(report["issue_counts"])
        key = report["rules_version"], report["engine_sha256"]
        if key not in groups:
            groups[key] = {
                "rules_version": key[0],
                "engine_sha256": key[1],
                "total": 0,
                "counts": dict.fromkeys(_STATUSES, 0),
            }
        groups[key]["total"] += 1
        groups[key]["counts"][status] += 1
    return {
        "total": len(reports),
        "valid": bool(reports) and counts["valid"] == len(reports),
        "counts": counts,
        "issue_counts": dict(issues),
        "groups": list(groups.values()),
    }


def validate_dataset(
    source: str | Path | Iterable[str | Path],
    *,
    workers: int = 4,
    rules: str = "auto",
    level: str = "legal",
    require_complete: bool = False,
    on_error: str = "keep_valid",
    mode=None,
    seed=None,
    band=None,
    players=None,
    team_share=None,
    executable=None,
    data_dir=None,
    versions_dir=None,
    progress: Callable[[int, int, dict], None] | None = None,
    output_dir: str | Path | None = None,
) -> dict:
    """Validate paths in supplied order, scanning directories in lexical order.

    Each collector episode counts once. Directory scans ignore links and files
    other than JSON/JSONL and their gzip variants. The progress callback receives
    (done, total, compact_report) on the caller thread. Empty batches never pass.

    Return compact reports with first_issue and issue_counts. To retain complete
    diagnostics and any allowed cleaned copies, supply a new or empty output_dir.
    Paths in cleaned_path are relative to it. summary.json is written last.
    """
    from .validation import _options, _report, _validate_record

    _options(level, on_error, require_complete, rules)
    if type(workers) is not int or workers < 1:
        raise ValueError("workers 需为正整数")
    if progress is not None and not callable(progress):
        raise TypeError("progress 应为可调用对象")
    output = Path(output_dir) if output_dir is not None else None
    paths = _paths(source, output)
    if output is not None:
        if output.exists() and (not output.is_dir() or any(output.iterdir())):
            raise FileExistsError(f"请使用新的或空的输出目录，{output}")
        output.mkdir(parents=True, exist_ok=True)

    pins = _Pins()
    if paths and level != "schema":
        try:
            pins.resolve(rules, data_dir=data_dir, versions_dir=versions_dir)
        except RuleSelectionError:
            # Only records that need this selection should receive the cached error.
            pass
    options = {
        "rules": rules,
        "level": level,
        "on_error": on_error,
        "require_complete": require_complete,
        "mode": mode,
        "seed": seed,
        "band": band,
        "players": deepcopy(players),
        "team_share": team_share,
        "executable": executable,
        "data_dir": data_dir,
        "versions_dir": versions_dir,
        "_pins": pins,
    }

    def validate(path):
        try:
            result = _validate_record(path, **options)
        except Exception as exc:  # noqa: BLE001
            # Isolate unexpected per-file failures. Callback and output errors
            # still propagate to the caller and prevent a success summary.
            result = _report(
                "unverifiable",
                rules_version=None,
                engine_sha256=None,
                action_legal=None,
                issues=[{"code": "worker_error", "message": f"{type(exc).__name__}: {exc}"}],
            )
        result["source"] = str(path)
        return result

    reports = []
    sink = (
        (output / "reports.jsonl").open("x", encoding="utf-8", newline="\n")
        if output is not None
        else nullcontext()
    )
    with sink as stream:
        for index, report in enumerate(_ordered(paths, workers, validate), 1):
            cleaned = report.pop("cleaned")
            report.update(has_cleaned=cleaned is not None, cleaned_path=None)
            if output is not None:
                if cleaned is not None:
                    relative = f"cleaned/{index:06d}.json"
                    (output / "cleaned").mkdir(exist_ok=True)
                    _write(output / relative, cleaned)
                    report["cleaned_path"] = relative
                json.dump(report, stream, ensure_ascii=False, allow_nan=False)
                stream.write("\n")
            row = _compact(report)
            reports.append(row)
            if progress is not None:
                progress(index, len(paths), deepcopy(row))
            del report, cleaned

    summary = _summary(reports)
    summary.update(
        workers=workers,
        rules_requested=rules,
        level=level,
        on_error=on_error,
        require_complete=require_complete,
        output_dir=str(output) if output is not None else None,
    )
    if output is not None:
        _write(output / "summary.json", summary)
    return dict(summary, reports=reports)
