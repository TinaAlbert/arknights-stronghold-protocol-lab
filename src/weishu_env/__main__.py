"""Local, versioned environment entry point."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC, datetime
from pathlib import Path

from .actions import FIRST_BANDS
from .catalog import DEFAULT_POOL, OpeningCatalog
from .exploration import PolicyFactory
from .preferences import (
    preference_players,
    preferences_digest,
    read_preferences,
    validate_preferences,
)
from .rollout import POLICY, RunConfig, read_json, replay_one, run_batch
from .rule_selector import list_rule_versions, resolve_rules
from .rules import build_rules, verify_rules
from .session import DEFAULT_DATA_DIR, DEFAULT_EXECUTABLE, Session, SessionError


def _seed(value: str) -> int:
    number = int(value)
    if not 0 <= number < 2**32:
        raise argparse.ArgumentTypeError("种子必须是 0 到 4294967295 之间的整数")
    return number


def _players(path: Path | None) -> list | None:
    if path is None:
        return None
    players = read_json(path)
    if not isinstance(players, list) or len(players) != 1 or not isinstance(players[0], dict):
        raise ValueError("单人配置应为仅含一个席位对象的 JSON 数组")
    return players


def parser(*, factory: PolicyFactory | None = None) -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description="卫戍模型 · 离线训练环境")
    cmd = cli.add_subparsers(dest="command", required=True)
    check = cmd.add_parser("doctor", help="核对规则和引擎，可选构建增量后试开局")
    play = cmd.add_parser("run", help="运行离线对局并保存可重放记录")
    replay = cmd.add_parser("replay", help="逐项验证确认过的回执")
    catalog = cmd.add_parser("catalog", help="列出规则目录里的开局和当前模式的禁用原因")
    validate = cmd.add_parser("validate", help="离线检查一条轨迹或整棵操作树")
    versions = cmd.add_parser("versions", help="列出已校验的本地规则版本")
    versions.add_argument("--versions", type=Path, help="指定本地版本库")
    batch = cmd.add_parser("validate-batch", help="批量检查记录目录或多个文件")
    batch.add_argument("files", nargs="+", type=Path)
    batch.add_argument("--workers", type=int, default=4)
    batch.add_argument("--out", type=Path, help="另存汇总、逐条诊断和清洗结果至新目录")
    batch.add_argument("--progress", action="store_true", help="在标准错误流显示进度")
    compare = cmd.add_parser("compatibility", help="先验证原记录，再按指定目标版本重放并比较")
    compare.add_argument("file", type=Path)
    compare.add_argument("--target", help="目标规则名称或摘要，默认 latest")
    compare.add_argument("--target-data", type=Path, help="目标规则目录")
    compare.add_argument("--target-engine", type=Path)
    compare.add_argument("--level", choices=("legal", "state", "reward"), default="state")
    validate.add_argument("file", type=Path, help="记录文件或单局目录")
    validate.add_argument("--clean", type=Path, help="另存可复验的 JSON，拒绝覆盖")
    for c in (validate, batch, compare):
        c.add_argument("--mode", help="无起点的序列所用模式")
        c.add_argument("--seed", type=_seed, help="实际开局种子")
        c.add_argument("--band", help="sequence 文件的开局 ID")
        c.add_argument("--players", type=Path, help="原始开局玩家配置")
        c.add_argument("--team-share", type=float)
    for c in (validate, batch):
        c.add_argument("--level", choices=("schema", "legal", "strict"), default="legal")
        c.add_argument(
            "--on-error", choices=("reject", "keep_valid", "report"), default="keep_valid"
        )
        c.add_argument("--require-complete", action="store_true", help="要求所有原路线已结算")
    for c in (check, play, replay, validate, batch, compare):
        c.add_argument(
            "--engine", type=Path, default=DEFAULT_EXECUTABLE if c in (check, play) else None
        )
    for c in (check, play, replay, catalog, validate, batch, compare):
        c.add_argument("--data", type=Path, help="指定已核对的规则包目录")
        c.add_argument("--rules", default="auto", help="auto、latest、已安装规则名称或摘要")
        c.add_argument("--patch", type=Path, help="对所选数据应用一次规则增量，不覆盖旧目录")
        c.add_argument("--versions", type=Path, help="版本库或规则增量输出目录")
    for c in (check, play, catalog):
        c.add_argument("--mode", default="mode_single_1")
    for c in (check, play):
        c.add_argument("--seed", type=_seed, default=1)
        c.add_argument("--players", type=Path, help="本地单人技能和模组 JSON 数组")
        c.add_argument("--preferences", type=Path, help="可选的干员、盟约和技能模组偏好 JSON 文件")
    pool = play.add_mutually_exclusive_group()
    pool.add_argument("--band", action="append", help="开局名称或策略 ID，可多次给出，默认六种")
    pool.add_argument("--pool", type=Path, help="指定开局选择池 JSON 文件")
    pool.add_argument("--all-bands", action="store_true", help="使用该模式下全部可用开局")
    play.add_argument(
        "--policy",
        choices=(POLICY, factory.policy_id) if factory is not None else (POLICY,),
        default=factory.policy_id if factory is not None else POLICY,
        help="选择本程序提供的采集策略。接入自己的策略见 examples/collect_agent.py",
    )
    play.add_argument("--seeds", type=int, default=1, help="每种开局从 seed 起的连续种子数")
    play.add_argument("--workers", type=int, default=1, help="独立常驻进程数，1 至 8")
    play.add_argument("--max-steps", type=int, default=1024)
    play.add_argument(
        "--cache-entries",
        type=int,
        default=0,
        help="使用研究版引擎缓存完全相同的单人普通战，0 关闭",
    )
    play.add_argument("--check", action="store_true", help="检查每次观测均符合训练空间")
    play.add_argument("--record", action="store_true", help="保存压缩的可见观测、动作和反馈")
    play.add_argument("--out", type=Path, help="新输出目录，已有目录不会被覆盖")
    replay.add_argument("file", type=Path)
    return cli


def _select_bands(args, data: Path) -> tuple[str, ...]:
    catalog = OpeningCatalog(data)
    if args.pool is not None:
        return catalog.from_pool(args.pool, args.mode)
    if args.all_bands or args.band:
        return catalog.resolve(args.band, args.mode)
    if DEFAULT_POOL.exists():
        return catalog.from_pool(DEFAULT_POOL, args.mode)
    return catalog.resolve(FIRST_BANDS, args.mode)


def main(argv=None, *, factory: PolicyFactory | None = None) -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    cli = parser(factory=factory)
    args = cli.parse_args(argv)
    try:
        if args.command == "versions":
            print(
                json.dumps(
                    list_rule_versions(versions_dir=args.versions), ensure_ascii=False, indent=2
                )
            )
            return
        data = args.data
        if args.patch or args.command in ("catalog", "doctor", "run"):
            data = resolve_rules(args.rules, data_dir=data, versions_dir=args.versions)
        if args.patch:
            data = build_rules(
                data, args.patch, args.versions or DEFAULT_DATA_DIR.parent / "versions"
            )
            args.rules = "auto"
        if args.command in {"validate", "validate-batch", "compatibility"}:
            from .validation import check_compatibility, validate_dataset, validate_record

            options = {
                "mode": args.mode,
                "seed": args.seed,
                "band": args.band,
                "executable": args.engine,
                "data_dir": data,
                "rules": args.rules,
                "versions_dir": args.versions,
                "level": args.level,
                "players": _players(args.players),
                "team_share": args.team_share,
            }
            if args.command == "compatibility":
                result = check_compatibility(
                    args.file,
                    **options,
                    target=args.target or ("auto" if args.target_data else "latest"),
                    target_data_dir=args.target_data,
                    target_executable=args.target_engine,
                )
                print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
                if result["status"] != "compatible":
                    cli.exit(2 if result["status"] == "unverifiable" else 1)
                return
            options.update(require_complete=args.require_complete, on_error=args.on_error)
            if args.command == "validate-batch":

                def progress(done, total, row):
                    print(f"{done}/{total}  {row['status']}  {row['source']}", file=sys.stderr)

                result = validate_dataset(
                    args.files,
                    workers=args.workers,
                    output_dir=args.out,
                    progress=progress if args.progress else None,
                    **options,
                )
                if args.out:
                    result.pop("reports")
                print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
                if not result["valid"]:
                    cli.exit(2 if result["counts"]["unverifiable"] or not result["total"] else 1)
                return
            if args.clean and (args.level == "schema" or args.on_error == "report"):
                raise ValueError("只查格式或只报告时不生成副本，请移除 --clean")
            report = validate_record(args.file, **options)
            cleaned = report.pop("cleaned")
            if args.clean is not None and cleaned is not None:
                if args.clean.suffix.lower() != ".json":
                    raise ValueError("清洗副本应以 .json 结尾")
                content = json.dumps(
                    cleaned, ensure_ascii=False, allow_nan=False, separators=(",", ":")
                )
                with args.clean.open("x", encoding="utf-8") as out:
                    out.write(content + "\n")
                report["saved"] = str(args.clean)
            print(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False))
            if not report["valid"]:
                cli.exit(2 if report["status"] == "unverifiable" else 1)
            return
        if args.command == "replay":
            report = replay_one(
                args.file,
                executable=args.engine,
                data_dir=data,
                rules=args.rules,
                versions_dir=args.versions,
            )
        elif args.command == "catalog":
            version = verify_rules(data)
            entries = OpeningCatalog(data).entries(args.mode)
            report = {
                "rules_version": version,
                "mode": args.mode,
                "enabled": sum(e["enabled"] for e in entries),
                "entries": entries,
            }
        elif args.command == "doctor":
            OpeningCatalog(data).resolve(None, args.mode)
            players = _players(args.players)
            preferences = validate_preferences(
                read_preferences(args.preferences) if args.preferences else None, data
            )
            players = preference_players(preferences, players)
            with Session(args.engine, data) as sim:
                view = sim.reset(seed=args.seed, mode=args.mode, players=players)
                report = {
                    "engine": str(sim.executable),
                    "engine_sha256": sim.engine_sha256,
                    "data": str(sim.data_dir),
                    "rules_version": sim.rules_version,
                    "mode": args.mode,
                    "first_phase": view["phase"],
                    "available_actions": len(view["legal"]),
                }
                if preferences:
                    report["preferences_sha256"] = preferences_digest(preferences)
                    report["preference_source"] = args.preferences.name
        else:
            bands = _select_bands(args, data)
            settings = RunConfig(
                policy=args.policy,
                preferences=read_preferences(args.preferences) if args.preferences else None,
                preference_source=args.preferences.name if args.preferences else "api",
                cache_entries=args.cache_entries,
                mode=args.mode,
                first_seed=args.seed,
                seeds_per_band=args.seeds,
                workers=args.workers,
                record=args.record,
                check_observations=args.check,
                max_steps=args.max_steps,
                bands=bands,
                players=_players(args.players),
                executable=args.engine.resolve(),
                data_dir=data,
            )
            out = args.out or Path("outputs") / datetime.now(UTC).strftime("run-%Y%m%d-%H%M%S-%f")
            if factory is not None and args.policy == factory.policy_id:
                result = run_batch(settings, out, factory=factory)
            else:
                result = run_batch(settings, out)
            report = {
                "output": str(out.resolve()),
                **{k: v for k, v in result.items() if k != "episodes_detail"},
            }
        print(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False))
    except (ValueError, SessionError, OSError, RuntimeError) as exc:
        cli.exit(1, f"环境未完成本次请求，{exc}\n")


if __name__ == "__main__":
    main()
