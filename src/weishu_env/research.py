"""Opt-in measurement of detailed battles, never attached to policy observations.

Each research process is bound to one immutable rules directory. No approximation
can currently be committed. A cache hit uses the exact ordered battle input.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
from collections.abc import Callable, Iterable
from pathlib import Path
from time import perf_counter

from .rollout import compact, read_json, write_json
from .session import (
    DEFAULT_DATA_DIR,
    DEFAULT_EXECUTABLE,
    EXTENDED_EXECUTABLE,
    ReplayError,
    Session,
    SessionError,
    _wire,
)

RESEARCH_ENGINE = EXTENDED_EXECUTABLE


def configure(session: Session, *, entries: int = 0, capture: bool = False) -> None:
    """Begin a fresh experiment, clearing the old cache, counters and diagnostic stream."""
    if type(entries) is not int or not 0 <= entries <= 512 or type(capture) is not bool:
        raise ValueError("entries 必须是 0 到 512 的整数，capture 必须为布尔值")
    with session._lock:
        result, _ = session._call(_wire({"op": "research", "entries": entries, "capture": capture}))
    if result != {"research": 1, "entries": entries, "capture": capture}:
        raise SessionError("Wrong research protocol")


def readback(session: Session) -> dict:
    """Drain diagnostic events. Counters are cumulative until configure() or process restart."""
    with session._lock:
        result, _ = session._call(_wire({"op": "readback"}))
    if result.get("research") != 1 or result.get("enabled") is not True:
        raise SessionError("Call configure on the current process before requesting telemetry")
    if result.get("dropped") != 0:
        raise SessionError(
            "Incomplete telemetry. Reconfigure and repeat from the original checkpoint. "
            "Drain before 32 batches or 8 MiB."
        )
    return result


def _compare_once(session: Session, events: list[dict]) -> dict:
    before = readback(session)
    start = perf_counter()
    # Re-run every accepted action, requiring the original receipt at every boundary.
    # Only this explicit comparison can cross binary builds. Normal restore stays strict.
    view = session._replay(events)
    elapsed = perf_counter() - start
    stats = readback(session)
    delta = {
        k: stats[k] - before[k] for k in ("hits", "computed", "bypassed", "evictions", "elapsed_us")
    }
    return {
        **delta,
        "seconds": elapsed,
        "done": view["done"],
        "last_round": view["round"],
        "events": stats["events"],
    }


def compare(
    checkpoint: Path,
    *,
    data_dir: Path = DEFAULT_DATA_DIR,
    baseline: Path = DEFAULT_EXECUTABLE,
    engine: Path = RESEARCH_ENGINE,
    entries: int = 32,
    save: Path | None = None,
) -> dict:
    """Read a trusted local checkpoint, validate its original version and check both paths."""
    cp = read_json(checkpoint)
    with Session(baseline, data_dir) as original:
        events = original._validate(cp)
        original._replay(events)
    if save:
        save.mkdir(parents=True, exist_ok=False)
    with Session(engine, data_dir, rules_version=cp["rules_version"]) as research:
        configure(research, entries=entries, capture=save is not None)
        cold = _compare_once(research, events)
        warm = _compare_once(research, events)
        initial = cold.pop("events")
        repeat = warm.pop("events")
        report = {
            "format": "battle-comparison/1",
            "checkpoint": cp["digest"],
            "rules_version": cp["rules_version"],
            "baseline_sha256": cp["engine_sha256"],
            "research_sha256": research.engine_sha256,
            "capacity": entries,
            "receipts_verified_per_pass": len(events),
            "cold": cold,
            "repeat": warm,
            "captured_battles": len(initial),
        }
        if initial or repeat:
            if len(initial) != len(repeat):
                raise ReplayError("不同计算路径的战斗批次数不同")
            for i, (one, two) in enumerate(zip(initial, repeat, strict=True)):
                for key in ("round", "eligible", "valid", "fields", "reports"):
                    if one[key] != two[key] or not one["valid"]:
                        raise ReplayError(f"第 {i + 1} 场战斗 {key} 不一致或战报无效")
        if save:
            # The reference runner can independently execute ordinary field packets.
            checked = 0
            with Session(baseline, data_dir, rules_version=cp["rules_version"]) as reference:
                if reference.engine_sha256 != cp["engine_sha256"]:
                    raise ReplayError("原版引擎在测量过程中发生变化")
                for event in initial:
                    if event["eligible"]:
                        actual = reference.battle(event["fields"][0])
                        actual.pop("frames", None)
                        if actual != event["reports"][0]:
                            raise ReplayError(f"第 {event['round']} 轮复算的独立战报与整局不符")
                        checked += 1
            report["ordinary_fields_verified"] = checked
            report["captured_fields"] = sum(len(e["fields"]) for e in initial)
            with gzip.open(save / "battles.jsonl.gz", "xt", encoding="utf-8", compresslevel=1) as f:
                for event in initial:
                    f.write(compact(event) + "\n")
            with (save / "battles.jsonl.gz").open("rb") as raw:
                report["battles_sha256"] = hashlib.file_digest(raw, "sha256").hexdigest()
            write_json(save / "comparison.json", report)
        return report


def shadow_rows(folder: Path, predict: Callable[[dict], dict]) -> Iterable[dict]:
    """Evaluate a private formula on ordinary fields, never passing the reference label to it.

    Diagnostic-only field inputs may contain hidden battle details. These may be used for
    simulation calibration but must never be used as the agent's observation.
    """
    report = read_json(folder / "comparison.json")
    if report.get("format") != "battle-comparison/1":
        raise ValueError("Unknown measurement format")
    with (folder / "battles.jsonl.gz").open("rb") as raw:
        if hashlib.file_digest(raw, "sha256").hexdigest() != report.get("battles_sha256"):
            raise ValueError("战斗记录与摘要不一致")
    seen = 0
    with gzip.open(folder / "battles.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            event = json.loads(line)
            seen += 1
            if not event["eligible"] or not event["valid"] or event["source"] != "detailed":
                continue
            (field,) = event["fields"]
            field.pop("seed", None)
            (truth,) = event["reports"]
            estimate = predict(field)
            if not isinstance(estimate, dict):
                raise TypeError("Prediction must be a dictionary")
            yield {
                "round": event["round"],
                "rules_version": report["rules_version"],
                "prediction": estimate,
                "reference": truth,
            }
    if seen != report["captured_battles"]:
        raise ValueError("战斗数据不完整")


def main():
    cli = argparse.ArgumentParser(description="逐决策、逐战场核验研究引擎，并可导出独立诊断数据")
    cli.add_argument("checkpoint", type=Path)
    cli.add_argument("--save", type=Path, help="新建独立目录，仅限模拟校准")
    cli.add_argument("--data", type=Path, default=DEFAULT_DATA_DIR)
    cli.add_argument("--entries", type=int, default=32)
    cli.add_argument("--engine", type=Path, default=RESEARCH_ENGINE)
    cli.add_argument("--baseline", type=Path, default=DEFAULT_EXECUTABLE)
    args = cli.parse_args()
    try:
        print(
            json.dumps(
                compare(
                    args.checkpoint,
                    data_dir=args.data,
                    engine=args.engine,
                    baseline=args.baseline,
                    entries=args.entries,
                    save=args.save,
                ),
                indent=2,
            )
        )
    except (OSError, ValueError, RuntimeError) as exc:
        cli.exit(1, f"战斗核验失败，{exc}\n")


if __name__ == "__main__":
    main()
