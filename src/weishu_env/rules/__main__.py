"""Local CLI. UTF-8 paths, digests or JSON go to standard output, errors to standard error."""

import argparse
import json
import sys
from pathlib import Path

from . import RuleError, _members, build_rules, diff_rules, rules_digest, verify_rules
from ._bundle import MANIFEST, read_json
from ._changes import CONFIG_MIN, PARAMETERS


def _show(base: Path, query: str) -> dict:
    """Resolve a printed name or stable ID to the fields an editor can change."""
    digest = verify_rules(base)
    rows = []
    if query == "config":
        config = read_json(base / "season/config.json")
        for path in CONFIG_MIN:
            value = config
            for key in path:
                if not isinstance(value, dict) or key not in value:
                    raise RuleError(f"当前赛季缺少配置 {'.'.join(path)}")
                value = value[key]
            rows.append({"op": "config", "path": list(path), "before": value})
    else:
        bands = read_json(base / "season/bands.json")
        for key, band in bands.items():
            if isinstance(band, dict) and query in (key, band.get("name")):
                rows.append(
                    {
                        "band": key,
                        "name": band["name"],
                        "before": band["totalHp"],
                        "command": band.get("effectName"),
                        "inactive": band.get("inactiveModeIds") or [],
                        "custom": band.get("weishuCustom"),
                    }
                )
        bonds = read_json(base / "season/bonds.json")
        for key, bond in bonds.items():
            if query not in (key, bond.get("name")):
                continue
            values = bond.get("bb", {})
            source = bond.get("weishuCustom")
            parameters = PARAMETERS.get(source["template"] if source else key, ())
            rows.append(
                {
                    "bond": key,
                    "name": bond.get("name"),
                    "effect_id": bond.get("effectId"),
                    "bond_param": {p: values[p] for p in sorted(parameters) if p in values},
                }
            )
            if source:
                rows[-1]["custom_bond"] = {
                    "template": source["template"],
                    "threshold": bond["activeCount"],
                    "maxCount": bond["maxCount"],
                    "params": rows[-1]["bond_param"],
                    "members": bond["members"],
                }
        chess = read_json(base / "season/chess.json")
        for key, piece in chess.items():
            if piece.get("isGolden") or query not in (
                key,
                piece.get("name"),
                piece.get("goldenId"),
                piece.get("charId"),
            ):
                continue
            ids = piece["bonds"]
            rows.append(
                {
                    "chess": key,
                    "name": piece.get("name"),
                    "golden": piece.get("goldenId"),
                    "editable": not piece.get("isDiy"),
                    "before": ids,
                    "bond_names": [bonds[k].get("name", k) for k in ids],
                }
            )
            if source := piece.get("weishuCustom"):

                def attributes(card):
                    return {k: card["stats"][k] for k in ("atk", "maxHp", "def")}

                rows[-1]["custom_chess"] = {
                    "template": source["template"],
                    "price": piece["price"],
                    "sellPrice": piece["sellPrice"],
                    "stats": attributes(piece),
                    "goldenStats": attributes(chess[piece["goldenId"]]),
                }
    if not rows:
        raise RuleError("未找到该名称或 ID，请使用准确的棋子名、盟约名、ID 或 config")
    return {"base_sha256": digest, "matches": rows}


def main() -> int:
    parser = argparse.ArgumentParser(description="生成可复用的本地研究规则包")
    commands = parser.add_subparsers(dest="command", required=True)
    show = commands.add_parser("show", help="按名称、ID 或 config 查找可编辑的当前值")
    show.add_argument("query")
    show.add_argument("--base", type=Path, default=Path("data/base"))
    diff = commands.add_parser("diff", help="只读比较两个本地目录并列出待核文件")
    diff.add_argument("before", type=Path)
    diff.add_argument("after", type=Path)
    diff.add_argument("--strict", action="store_true", help="存在待核项时返回 1")
    for command, help_text in (
        ("digest", "计算引擎输入文件摘要"),
        ("verify", "核对赛季和已有清单"),
        ("inspect", "查看已构建版本的修改记录"),
    ):
        cmd = commands.add_parser(command, help=help_text)
        cmd.add_argument("directory", type=Path)
    commands.add_parser("supported", help="列出当前适配的盟约和配置字段")
    build = commands.add_parser("build", help="从修改单构建新版本或复用同版本")
    build.add_argument("patch", type=Path)
    build.add_argument("--base", type=Path, default=Path("data/base"))
    build.add_argument("--out", type=Path, default=Path("data/versions"))
    args = parser.parse_args()
    try:
        if args.command == "show":
            print(json.dumps(_show(args.base, args.query), ensure_ascii=False, indent=2))
        elif args.command == "diff":
            report = diff_rules(args.before, args.after)
            print(json.dumps(report, ensure_ascii=False, indent=2))
            if args.strict and not report["exact_rebuild"]:
                return 1
        elif args.command == "build":
            print(build_rules(args.base, args.patch, args.out))
        elif args.command == "supported":
            print(
                json.dumps(
                    {
                        "bond_param": {key: sorted(values) for key, values in PARAMETERS.items()},
                        "chess_bonds": "本赛季有普通和晋升形态的非甄选基础棋子",
                        "config": list(CONFIG_MIN),
                        "add_band": "内置指令模板、初始生命，可选附加被动",
                        "band_hp": "调整现有开局初始生命",
                        "custom_members": sorted(_members.OPS),
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
        elif args.command == "digest":
            print(rules_digest(args.directory))
        elif args.command == "verify":
            print(verify_rules(args.directory))
        else:
            verify_rules(args.directory)
            meta = read_json(args.directory / MANIFEST)
            print(json.dumps(meta, ensure_ascii=False, indent=2))
    except (RuleError, OSError) as exc:
        parser.error(str(exc))
    except (KeyError, TypeError, AttributeError, IndexError) as exc:
        parser.error(f"当前规则表结构超出适配范围，{exc}")
    return 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    raise SystemExit(main())
