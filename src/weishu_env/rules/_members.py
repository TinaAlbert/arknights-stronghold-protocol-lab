"""Versioned, additive members. New cards keep the template's authored skill dispatch."""

from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Iterable
from copy import deepcopy
from pathlib import Path

from ..schema import MAX_BONDS_PER_PIECE
from ._bundle import RuleError, read_json, verify_rules

OPS: set[str] = {"custom_chess", "custom_bond"}
_ID = r"[a-z][a-z0-9_]{0,31}"
_ROLES = {"custom_chess": "chess", "custom_bond": "bond"}
_STATS = ("atk", "maxHp", "def")
_PARAMS = ("atk", "max_hp", "sp")


def _require(ok, message: str) -> None:
    if not ok:
        raise RuleError(message)


def _integer(value, lower: int, key: str) -> None:
    _require(
        type(value) is int and lower <= value <= 2**31 - 2,
        f"{key} 须为不小于 {lower} 的有符号 32 位整数",
    )


def _ids(value, key: str, *, allow_empty=False) -> None:
    _require(
        isinstance(value, list)
        and (allow_empty or value)
        and all(isinstance(x, str) and x for x in value)
        and len(set(value)) == len(value),
        f"{key} 应为没有重复值的 ID 列表",
    )


def _normalized(name: str) -> str:
    return unicodedata.normalize("NFKC", name).casefold()


def validate(change: dict) -> tuple:
    op = change["op"]
    field = _ROLES[op]
    _require(
        set(change) == {"op", field, "before", "after"} and change["before"] is None,
        "新增项目要求 before 为 null，并只填写 op、对象 ID、before、after",
    )
    key, spec = change[field], change["after"]
    pattern = "chess_custom_" + _ID + "_a" if field == "chess" else "custom_" + _ID
    _require(isinstance(key, str) and re.fullmatch(pattern, key), f"{field} ID 格式应为 {pattern}")
    _require(isinstance(spec, dict), "after 应为对象")
    name = spec.get("name")
    _require(
        isinstance(name, str)
        and 1 <= len(name) <= 24
        and name.isprintable()
        and name == name.strip()
        and not any(c in name for c in '<>\\/"')
        and not name.startswith(("chess_", "custom_")),
        "名称限 1–24 个可见字符，去掉首尾空格和特殊符号",
    )
    if field == "chess":
        required = {"template", "name", "price", "sellPrice", "bonds"}
        _require(
            required <= spec.keys() <= required | {"stats", "goldenStats"},
            "新增干员字段不完整或有未知字段",
        )
        _require(isinstance(spec["template"], str), "请指定基础棋子模板 ID")
        _integer(spec["price"], 0, "price")
        _integer(spec["sellPrice"], 0, "sellPrice")
        _ids(spec["bonds"], "bonds")
        _require(
            len(spec["bonds"]) <= MAX_BONDS_PER_PIECE,
            f"每位干员最多归属 {MAX_BONDS_PER_PIECE} 个盟约",
        )
        for form in ("stats", "goldenStats"):
            stats = spec.get(form, {})
            _require(
                isinstance(stats, dict) and stats.keys() <= set(_STATS),
                "战斗属性只支持 atk、maxHp 和 def",
            )
            for stat, value in stats.items():
                _integer(value, 1 if stat == "maxHp" else 0, stat)
    else:
        required = {"template", "name", "threshold", "params", "members"}
        _require(
            required <= spec.keys() <= required | {"maxCount"}, "新增盟约字段不完整或有未知字段"
        )
        _require(spec["template"] == "soloShip", "当前只适配 soloShip 的成员加成机制")
        _integer(spec["threshold"], 1, "threshold")
        if spec.get("maxCount") is not None:
            _integer(spec["maxCount"], spec["threshold"], "maxCount")
        params = spec["params"]
        _require(
            isinstance(params, dict) and set(params) == set(_PARAMS),
            "参数必须完整给出 atk、max_hp、sp",
        )
        _require(
            all(
                type(v) in (float, int) and 0 <= v <= 2**31 - 2 and math.isfinite(v)
                for v in params.values()
            ),
            "成员加成应为非负有限数",
        )
        _ids(spec["members"], "members", allow_empty=True)
    return op, key


def _eligible(chess, key):
    row = chess.get(key)
    if (
        not row
        or key != row.get("baseId")
        or row.get("isGolden")
        or not key.startswith("chess_char_")
    ):
        return False
    golden = chess.get(row["goldenId"])
    if not golden or golden["baseId"] != key or not golden["isGolden"]:
        return False
    # This character's v3 handler branches on the original chess ID.
    return all(
        not c.get("weishuCustom")
        and c["visible"]
        and not c["isHidden"]
        and not c["isDiy"]
        and c["chessType"] == "PRESET"
        and not c.get("tokens")
        and c["charId"] != "char_308_swire"
        for c in (row, golden)
    )


def template_options(data_dir: str | Path) -> list[dict]:
    """Return display defaults. Omitted stats preserve each skill/module/potential variant."""
    data_dir = Path(data_dir)
    verify_rules(data_dir)
    chess = read_json(data_dir / "season/chess.json")

    def stats(key):
        return {stat: chess[key]["stats"][stat] for stat in _STATS}

    return [
        {
            "id": key,
            **{k: row[k] for k in ("name", "tier", "price", "sellPrice", "bonds")},
            "stats": stats(key),
            "goldenStats": stats(row["goldenId"]),
        }
        for key, row in chess.items()
        if _eligible(chess, key)
    ]


def _unused(table, key, name):
    _require(key not in table, f"ID 已存在，不能覆盖 {key}")
    _require(
        all(
            _normalized(v["name"]) != _normalized(name)
            for v in table.values()
            if isinstance(v.get("name"), str)
        ),
        f"名称已存在，{name}",
    )


def _marker(spec):
    return {"schema": 1, "template": spec["template"], "settings": deepcopy(spec)}


def _add_chess(manager, key, spec):
    chess = manager._table("chess")
    bonds = manager._table("bonds")
    name = spec["name"]
    template = spec["template"]
    golden = key[:-1] + "b"
    _unused(chess, key, name)
    _require(golden not in chess, "晋升形态 ID 已存在")
    _require(
        _eligible(chess, template),
        "模板须为适配的内置基础干员，不能有替补、甄选、召唤依赖或专用编号",
    )
    _require(set(spec["bonds"]) <= bonds.keys(), "包含未知盟约，先声明自定义盟约")
    # Mode overrides would supersede the card's prices in GameData::chess_price/sell_price.
    tier = str(chess[template]["tier"])
    for mode in manager._table("config")["modes"].values():
        economy = mode.get("economy", {})
        _require(
            not any(economy.get(k, {}).get(tier) for k in ("chessPrice", "chessSell")),
            "当前模式存在按阶覆盖价格，不能保证自定义价格生效",
        )
    identifier = max(x["identifier"] for x in chess.values()) + 1
    sort = (
        max(
            x["shopSortId"]
            for x in chess.values()
            if x.get("tier") == chess[template]["tier"] and type(x.get("shopSortId")) is int
        )
        + 1
    )
    garrisons = manager._table("garrisons")
    packed = manager._packed()
    count = 0
    for source, target, stats, index in (
        (template, key, "stats", identifier),
        (chess[template]["goldenId"], golden, "goldenStats", identifier + 1),
    ):
        row = deepcopy(chess[source])
        row.update(
            chessId=target,
            baseId=key,
            goldenId=golden,
            upgradeChessId=None if row["isGolden"] else golden,
            identifier=index,
            shopSortId=sort,
            name=name,
            appellation=name,
            price=spec["price"],
            sellPrice=spec["sellPrice"],
            bonds=list(spec["bonds"]),
            weishuCustom=_marker(spec),
        )
        values = spec.get(stats, {})
        row["stats"].update(values)
        _require(
            row["garrisonIds"] == packed.effect["units"][source]["traits"],
            f"{source} 的天赋定义不一致",
        )
        for gid in row["garrisonIds"]:
            owners = garrisons[gid]["owners"]
            _require(source in owners and target not in owners, f"{gid} 的干员反向索引不一致")
            owners.append(target)
        count += packed.derive_member(source, target, name, row["bonds"], values)
        chess[target] = row
    for bid in spec["bonds"]:
        members = bonds[bid]["members"]
        _require(key not in members and golden not in members, f"{bid} 已有同名成员")
        members.append(key)
        members.sort()
    manager.impact.append(
        {
            "chess_ids": [key, golden],
            "template": template,
            "bonds": spec["bonds"],
            "loadouts": count,
        }
    )


def _add_bond(manager, key, spec):
    table = manager._table("bonds")
    _unused(table, key, spec["name"])
    _require(len(table) < 64, "超出当前观测的 64 个盟约容量")
    master = table["soloShip"]
    effects = manager._table("effects")
    packed = manager._packed().effect
    effect_id = f"bondeffect_{key}"
    _require(
        effect_id not in effects
        and effect_id not in packed["effects"]
        and key not in packed["synergies"],
        "自定义效果 ID 冲突",
    )
    source = master["effectId"]
    bond = deepcopy(master)
    effect = deepcopy(effects[source])
    synergy = deepcopy(packed["synergies"]["soloShip"])
    battle_buffs = deepcopy(packed["effects"][source])
    _require(effect["effectId"] == source == synergy["effect_id"], "模板效果引用不一致")
    # Update all six consumers of the same three gameplay parameters.
    mirrors = [bond["bb"], effect["params"]]
    for buffs, mapping in (
        (bond["buffs"], "bb"),
        (effect["buffs"], "bb"),
        (synergy["buffs"], "p"),
        (battle_buffs, "p"),
    ):
        _require(len(buffs) == 1 and buffs[0]["key"] == "env_gbuff_new", "成员加成模板不兼容")
        mirrors.append(buffs[0][mapping])
    for target in mirrors:
        _require(
            all(k in target and target[k] == master["bb"][k] for k in _PARAMS),
            "成员加成模板的关联数值不一致",
        )
        target.update(spec["params"])
    n = spec["threshold"]
    maximum = spec.get("maxCount")
    name = spec["name"]
    gate = f"至少 {n}" if maximum is None else f"{n} 至 {maximum}"
    if maximum == n:
        gate = f"恰好 {n}"
    p = spec["params"]
    desc = (
        f"场上有 {gate} 名不同的【{name}】干员时，成员攻击力 +{p['atk'] * 100:.10g}%，"
        f"生命值 +{p['max_hp'] * 100:.10g}%，初始技力 +{p['sp']}。"
    )
    bond.update(
        bondId=key,
        name=name,
        effectName=name,
        identifier=max(b["identifier"] for b in table.values()) + 1,
        activeCount=n,
        thresholds=[n],
        maxCount=maximum,
        thresholdTemplate="count_threshold_downward"
        if maximum is not None
        else "count_threshold_upward",
        effectId=effect_id,
        members=[],
        desc=desc,
        descRaw=desc,
        weishuCustom=_marker(spec),
    )
    effect.update(effectId=effect_id, name=name, desc=desc, descRaw=desc)
    synergy.update(effect_id=effect_id, thresholds=[n], weishuCustom={"template": "soloShip"})
    table[key] = bond
    effects[effect_id] = effect
    packed["synergies"][key] = synergy
    packed["effects"][effect_id] = battle_buffs
    for mode in manager._table("config")["modes"].values():
        _require(
            key not in mode["activeBondIds"] and key not in mode["inactiveBondIds"],
            f"模式中已有 {key}，不能覆盖",
        )
        mode["activeBondIds"].append(key)
    chess = manager._table("chess")
    for cid in spec["members"]:
        if cid not in chess and re.fullmatch(rf"chess_custom_{_ID}_a", cid):
            # A following custom_chess must explicitly include this bond. finalize checks it.
            continue
        _require(cid in chess, f"盟约成员 {cid} 不存在")
        before = chess[cid]["bonds"]
        _require(len(before) < MAX_BONDS_PER_PIECE, f"{cid} 的盟约数量已达到上限")
        manager._chess_bonds(cid, before, [*before, key])
    manager.impact.append(
        {
            "bond": key,
            "effect_id": effect_id,
            "template": "soloShip",
            "mirrors": len(mirrors),
            "threshold": n,
            "max_count": maximum,
        }
    )


def apply(changes_obj, change: dict) -> None:
    op, key = validate(change)
    handler = _add_bond if op == "custom_bond" else _add_chess
    handler(changes_obj, key, change["after"])


def finalize(changes_obj) -> None:
    """Validate the complete graph, including forward references to cards in the same recipe."""
    table = changes_obj._table("bonds")
    chess = changes_obj._table("chess")
    created = {item["bond"] for item in changes_obj.impact if "bond" in item and "template" in item}
    for bid, bond in table.items():
        if not bid.startswith("custom_"):
            continue
        members = bond["members"]
        refs = {cid for cid, c in chess.items() if not c["isGolden"] and bid in c["bonds"]}
        _require(set(members) == refs and len(members) == len(refs), f"{bid} 的成员索引不一致")
        if bid in created:
            # The marker captures the original recipe. Later chess_bonds patches may
            # legitimately change membership, provided the bond remains attainable.
            declared = bond["weishuCustom"]["settings"]["members"]
            _require(set(declared) <= refs, f"{bid} 所列成员缺失，检查新增干员的 bonds")
        _require(len(refs) >= bond["activeCount"], f"{bid} 成员不足，无法达到激活门槛")
        capacity = changes_obj._table("config")["economy"]["deployCap"]
        _require(bond["activeCount"] <= capacity, f"{bid} 激活人数超过部署上限")


def recognized(name: str, old: dict, new: dict) -> Iterable[dict]:
    """Candidate metadata only. The caller verifies every byte of the reconstructed bundle."""
    field = {"season/chess.json": "chess", "season/bonds.json": "bond"}.get(name)
    if not field:
        return
    for key, row in new.items():
        if key in old or not isinstance(row, dict) or row.get("isGolden"):
            continue
        marker = row.get("weishuCustom")
        if (
            isinstance(marker, dict)
            and marker.get("schema") == 1
            and isinstance(marker.get("settings"), dict)
        ):
            yield {
                "op": f"custom_{field}",
                field: key,
                "before": None,
                "after": deepcopy(marker["settings"]),
            }


def normalize_changes(edits: list[dict]) -> list[dict]:
    """Do not write an existing piece twice when a new bond already enrolled it."""
    added = {}
    for change in edits:
        if change["op"] == "custom_bond":
            members = change["after"].get("members")
            if isinstance(members, list):
                for cid in members:
                    if isinstance(cid, str):
                        added.setdefault(cid, []).append(change["bond"])
    result = []
    for change in edits:
        if (
            change["op"] == "chess_bonds"
            and change["chess"] in added
            and isinstance(change["before"], list)
        ):
            before = change["before"] + added[change["chess"]]
            if before == change["after"]:
                continue
            change = {**change, "before": before}
        result.append(change)
    return result
