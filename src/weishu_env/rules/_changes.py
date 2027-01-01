"""Semantic edits to the r6 projections. Every updater owns all mirrors of its field."""

import hashlib
from pathlib import Path

from ..schema import MAX_BONDS_PER_PIECE
from . import _members, _openings
from ._battle import BattleTable
from ._bundle import RuleError, encode, parse_json, read_json

# Opt in fields with a known consumer in crates/effects/src/synergies. Exclude IDs,
# trigger order and parameters duplicated across different buffs.
PARAMETERS = {
    "ursusShip": {
        "atk_base",
        "atk_per_stack",
        "hp_base",
        "hp_per_stack",
        "atk_scale_base",
        "atk_scale_per_stack",
        "damage_one_minus_base",
        "damage_one_minus_per_stack",
        "damage_one_minus_max",
        "temp_bond_stack_cnt",
        "temp_bond_stack_cnt[power]",
    },
    "yanShip": {"atk_base", "atk_per_stack"},
    "arcaneShip": {"atk_base", "atk_per_stack"},
    "victoriaShip": {"atk_normal_equip", "atk_golden_equip"},
    "egirShip": {"base_max_hp", "max_hp_per_stack", "damage_value"},
    "raidShip": {"base_attack_speed", "attack_speed_per_stack", "base_atk", "atk_per_stack"},
    "docShip": {"heal_base", "heal_per_stack", "ep_heal_base", "ep_heal_per_stack"},
    "preciShip": {
        "base_atk",
        "atk_per_stack",
        "power_def_penetrate",
        "power_magic_resist_penetrate",
    },
    "steadShip": {"base_max_hp", "max_hp_per_stack", "base_damage_value", "damage_value_per_stack"},
    "deputShip": {"base_def", "def_per_stack"},
    "swiftShip": {"base_prob", "prob_per_stack", "normal_sp", "power_sp"},
    "indomShip": {"base_prob", "prob_per_stack", "sp"},
    "skillfulShip": {"base_attack_speed", "attack_speed_per_stack"},
    "soloShip": {"atk", "max_hp", "sp"},
    "suntShip": {"power_atk", "sp_ratio"},
}
# Positive 32-bit integers except where the original engine accepts zero.
CONFIG_MIN = {
    ("economy", "refreshPrice"): 0,
    ("economy", "deployCap"): 1,
    ("economy", "goldenCopies"): 1,
    ("lpCapPerRound",): 1,
}


def _require(condition, why: str) -> None:
    if not condition:
        raise RuleError(why)


def _check_row(row: dict, key: str, expected) -> None:
    actual = row.get(key)
    _require(
        type(actual) is type(expected) and actual == expected,
        f"{key} 旧值不符，应为 {expected!r}，读取到 {actual!r}",
    )


def _validate_change(change: dict) -> tuple:
    if not isinstance(change, dict):
        raise RuleError("每项修改必须是一个对象")
    op = change.get("op")
    if not isinstance(op, str):
        raise RuleError("修改操作名须为字符串")
    if op in _openings.OPS:
        return _openings.validate(change)
    if op in _members.OPS:
        return _members.validate(change)
    common = {"op", "before", "after"}
    if op == "bond_param":
        _require(set(change) == common | {"bond", "param"}, "盟约参数字段不完整或有多余字段")
        bond, key, value = change["bond"], change["param"], change["after"]
        _require(
            isinstance(bond, str) and isinstance(key, str) and key in PARAMETERS.get(bond, ()),
            f"尚未适配 {bond}.{key}，需确认该数值的实际读取点与关联表",
        )
        _require(type(value) in (int, float) and 0 <= value <= 2**31 - 1, "新参数必须为非负有限数")
        if key in ("base_prob", "prob_per_stack", "damage_one_minus_max"):
            _require(value <= 1, "概率或比例上限不能超过 1")
        if key.startswith("temp_bond_stack_cnt"):
            _require(type(value) is int, "临时层数必须为整数")
        target = op, bond, key
    elif op == "chess_bonds":
        _require(set(change) == common | {"chess"}, "干员归属字段不完整或有多余字段")
        _require(isinstance(change["chess"], str), "chess 必须是基础棋子 ID")
        for key in ("before", "after"):
            ids = change[key]
            _require(
                isinstance(ids, list)
                and ids
                and all(isinstance(i, str) for i in ids)
                and len(set(ids)) == len(ids),
                "盟约列表必须非空、无重复，所有 ID 均为字符串",
            )
            _require(
                len(ids) <= MAX_BONDS_PER_PIECE,
                f"当前观测最多容纳 {MAX_BONDS_PER_PIECE} 个所属盟约，需先升级训练接口",
            )
        target = op, change["chess"]
    elif op == "config":
        _require(set(change) == common | {"path"}, "配置修改字段不完整或有多余字段")
        fields = change["path"]
        _require(
            isinstance(fields, list)
            and all(isinstance(item, str) for item in fields)
            and tuple(fields) in CONFIG_MIN,
            f"尚未适配的配置路径 {fields!r}",
        )
        value = change["after"]
        _require(
            type(value) is int and CONFIG_MIN[tuple(fields)] <= value < 2**31,
            f"配置项要求范围为 {CONFIG_MIN[tuple(fields)]} 到 {2**31 - 1} 的整数",
        )
        target = op, *fields
    else:
        raise RuleError(f"未知修改类型 {op!r}")
    _require(change["before"] != change["after"], f"修订前后相同 {target}")
    return target


def validate_changes(changes: list) -> None:
    _require(isinstance(changes, list) and changes, "changes 必须是非空列表")
    seen = set()
    for change in changes:
        target = _validate_change(change)
        if target in seen:
            raise RuleError(f"同一字段有多次修改 {target}")
        seen.add(target)


class Changes:
    def __init__(self, directory: Path, files: dict[str, str]):
        self.directory = directory
        self.files = files
        self.tables: dict[str, dict] = {}
        self._battle = None
        self.impact = []

    def _table(self, key: str) -> dict:
        name = f"season/{key}.json"
        if name not in self.tables:
            self.tables[name] = read_json(self.directory / name)
        return self.tables[name]

    def _packed(self) -> BattleTable:
        if self._battle is None:
            self._battle = BattleTable(self.directory / "battle.json", self.files["battle.json"])
        return self._battle

    def _bond_param(self, bond, param, before, after):
        season = self._table("bonds")[bond]
        eid = season["effectId"]
        effect = self._table("effects")[eid]
        packed = self._packed().effect
        synergy = packed["synergies"][bond]
        _require(
            season["bondId"] == bond and effect["effectId"] == synergy["effect_id"] == eid,
            f"{bond} 的效果引用不一致",
        )
        # Aggregate fields and the individual battle handlers must agree before editing.
        mirrors = [season["bb"], effect["params"]]
        for buffs, params in (
            (season["buffs"], "bb"),
            (effect["buffs"], "bb"),
            (synergy["buffs"], "p"),
            (packed["effects"][eid], "p"),
        ):
            matches = [buff for buff in buffs if param in buff[params]]
            _require(
                len(matches) == 1 and matches[0]["key"] == "env_gbuff_new",
                f"{eid}.{param} 缺失或有多个来源，需显式适配",
            )
            mirrors.append(matches[0][params])
        _require(type(before) in (int, float), "旧参数必须为数值")
        for mirror in mirrors:
            _check_row(mirror, param, before)
        for mirror in mirrors:
            mirror[param] = after
        self.impact.append(
            {"bond": bond, "effect_id": eid, "parameter": param, "mirrors": len(mirrors)}
        )

    def _chess_bonds(self, chess, before, after):
        records = self._table("chess")
        bonds = self._table("bonds")
        _require(set(before + after) <= bonds.keys(), "包含本赛季不存在的盟约 ID")
        piece = records[chess]
        _require(
            piece["baseId"] == chess and not piece["isGolden"] and not piece["isDiy"],
            "归属修改须指向非甄选基础棋子，晋升形态自动同步",
        )
        golden = piece["goldenId"]
        _require(golden != chess and records[golden]["isGolden"], "晋升形态缺失")
        affected = [chess, golden]
        count = 0
        for cid in affected:
            row = records[cid]
            _require(
                row["chessId"] == cid and row["baseId"] == chess and not row["isDiy"],
                f"{cid} 形态不一致",
            )
            _check_row(row, "bonds", before)
            count += self._packed().replace_membership(cid, before, after)
            row["bonds"] = after
        for bid, bond in bonds.items():
            members = bond["members"]
            _require(
                members.count(chess) == int(bid in before) and golden not in members,
                f"{bid} 的成员反向索引不一致",
            )
            if bid in before and bid not in after:
                members.remove(chess)
            elif bid not in before and bid in after:
                members.append(chess)
                members.sort()
        self.impact.append(
            {"chess_ids": affected, "bonds": sorted(set(before + after)), "loadouts": count}
        )

    def _config(self, path, before, after):
        record = self._table("config")
        for key in path[:-1]:
            record = record[key]
        _check_row(record, path[-1], before)
        record[path[-1]] = after
        self.impact.append({"config": path})

    def apply(self, changes: list) -> None:
        handlers = {
            "bond_param": self._bond_param,
            "chess_bonds": self._chess_bonds,
            "config": self._config,
        }
        for index, change in enumerate(changes):
            try:
                op = change["op"]
                if op in _openings.OPS or op in _members.OPS:
                    # Only the recipe is unordered. Leave IDs, template tables, and
                    # all ordered lists as supplied by the source data.
                    change = parse_json(encode(change, canonical=True), op)
                if op in _openings.OPS:
                    _openings.apply(self, change)
                elif op in _members.OPS:
                    _members.apply(self, change)
                else:
                    handlers[op](**{k: v for k, v in change.items() if k != "op"})
            except (RuleError, KeyError, IndexError, TypeError, AttributeError) as exc:
                raise RuleError(f"第 {index + 1} 项与规则包不兼容，{exc}") from exc
        if _members.OPS and any(
            c["op"] in _members.OPS or c["op"] == "chess_bonds" for c in changes
        ):
            _members.finalize(self)

    def _parts(self):
        for name, table in self.tables.items():
            yield name, (encode(table),)
        if self._battle is not None:
            yield "battle.json", self._battle.parts()

    def write(self, output: Path) -> None:
        for name, parts in self._parts():
            with (output / name).open("xb") as out:
                out.writelines(parts)

    def predicted_files(self) -> dict[str, str]:
        result = self.files.copy()
        for name, parts in self._parts():
            digest = hashlib.sha256()
            for chunk in parts:
                digest.update(chunk)
            result[name] = digest.hexdigest()
        return result
