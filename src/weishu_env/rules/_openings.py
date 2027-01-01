"""Declarative opening variants. No user-supplied code, file names or gameplay scripts."""

from __future__ import annotations

import re
from copy import deepcopy

from ._bundle import RuleError

OPS = {"add_band", "band_hp"}


def _require(ok, reason):
    if not ok:
        raise RuleError(reason)


def _hp(n):
    _require(type(n) is int and 1 <= n <= 999, "初始生命应为 1 至 999 的整数")


def validate(change: dict) -> tuple:
    op = change["op"]
    key = change.get("band")
    _require(isinstance(key, str) and key, "缺少开局稳定 ID")
    if op == "band_hp":
        _require(set(change) == {"op", "band", "before", "after"}, "修改生命需给开局与前后值")
        _hp(change["before"])
        _hp(change["after"])
        _require(change["before"] != change["after"], "没有修改生命")
        return "band", key
    required = {"op", "band", "name", "template", "hp"}
    _require(
        required <= change.keys() <= required | {"passive", "cost", "uses"},
        "新增开局字段不完整或有未知字段",
    )
    _require(
        re.fullmatch("band_custom_[a-z][a-z0-9_]{0,31}", key),
        "新开局 ID 请用 band_custom_ 加 1–32 个小写字母、数字或下划线，以字母开头",
    )
    name = change["name"]
    _require(
        isinstance(name, str)
        and 0 < len(name) <= 24
        and name.isprintable()
        and name == name.strip()
        and not any(c in name for c in '<>\\/"')
        and not name.startswith("band_"),
        "名称限 1–24 个可见字符，去掉首尾空格和特殊符号",
    )
    _hp(change["hp"])
    _require(isinstance(change["template"], str), "请指定内置开局模板")
    if "passive" in change:
        from ..catalog import PASSIVE_TEMPLATES

        _require(
            isinstance(change["passive"], str) and change["passive"] in PASSIVE_TEMPLATES,
            "该附加效果未适配",
        )
    for k, start in (("uses", 1), ("cost", 0)):
        if k in change:
            _require(
                type(change[k]) is int and start <= change[k] <= 99,
                f"{k} 应为 {start} 至 99 的整数",
            )
    return "band", key


def _append_effects(row: dict, extra: dict, field: str = "buffs"):
    keys = {b["key"] for b in row[field]}
    _require(not any(b["key"] in keys for b in extra[field]), "主指令和附加效果重复或冲突")
    row[field].extend(deepcopy(extra[field]))


def apply(manager, change: dict) -> None:
    from ..catalog import CUSTOM_PREFIX, PASSIVE_TEMPLATES, OpeningCatalog, normalize_name
    from ..schema import MAX_CHOICES

    key = change["band"]
    table = manager._table("bands")
    if change["op"] == "band_hp":
        _require(
            key in table and table[key]["totalHp"] == change["before"],
            "开局不存在或初始生命旧值不符",
        )
        table[key]["totalHp"] = change["after"]
        manager.impact.append({"band": key, "initial_hp": change["after"]})
        return
    label = normalize_name(change["name"])
    _require(
        key not in table
        and label
        and not any(label == normalize_name(b["name"]) for b in table.values()),
        "开局 ID 或名称已存在",
    )
    _require(len(table) < MAX_CHOICES, "开局数量超过当前观测版本的上限，请先升级接口")
    template = change["template"]
    _require(
        template in table and not template.startswith(CUSTOM_PREFIX),
        "请选择一个内置模板，不能递归派生",
    )
    base = table[template]
    _require(base["bandId"] == template and base.get("skills"), "开局模板缺少可执行指令")
    extra = None
    if "uses" in change or "cost" in change:
        _require(
            OpeningCatalog.command_limits(base) is not None,
            "仅支持固定费用、单阶段、按回合或整局限次的主动指令修改费用和次数",
        )
    if "passive" in change:
        _require(OpeningCatalog.can_combine(base), "换指令开局会替换附加效果，请使用独立模板")
        extra = table[change["passive"]]
        _require(
            len(extra["skills"]) == 1
            and extra["skills"][0]["type"] == "PASSIVE"
            and {b["key"] for b in extra["skills"][0]["buffs"]}
            == {PASSIVE_TEMPLATES[change["passive"]]},
            "附加效果与当前适配版本不一致",
        )
    packed = manager._packed().effect
    effects = manager._table("effects")
    _require(template in packed["presets"] and key not in packed["presets"], "战斗预设缺失或重复")
    item = deepcopy(base)
    item.update(
        bandId=key,
        name=change["name"],
        totalHp=change["hp"],
        sortId=max(b["sortId"] for b in table.values()) + 1,
        weishuCustom=deepcopy(change),
    )
    if extra:
        _append_effects(item, extra)
        item["inactiveModeIds"] = list(
            dict.fromkeys(
                (item.get("inactiveModeIds") or []) + (extra.get("inactiveModeIds") or [])
            )
        )
        _require(extra.get("modeTypeList") is None, "该附加效果有额外模式限制")
    old_ids = [s["effectId"] for s in item["skills"]]
    mapping = {v: f"weishu_{key}_{i}" for i, v in enumerate(old_ids)}
    _require(len(old_ids) == len(mapping) and item["effectId"] in mapping, "模板技能链存在歧义")
    for skill in item["skills"]:
        old = skill["effectId"]
        new = mapping[old]
        _require(new not in effects and new not in packed["effects"], "新指令 ID 已存在")
        skill["effectId"] = new
        if skill.get("next") is not None:
            _require(skill["next"] in mapping, "技能链指向模板外部")
            skill["next"] = mapping[skill["next"]]
        if "cost" in change:
            skill["cost"] = change["cost"]
        if "uses" in change:
            skill["availCount"] = change["uses"]
        ef = deepcopy(effects[old])
        ef["effectId"] = new
        packed["effects"][new] = deepcopy(packed["effects"][old])
        if extra is not None:
            _append_effects(skill, extra["skills"][0])
            _append_effects(ef, effects[extra["effectId"]])
            packed["effects"][new].extend(deepcopy(packed["effects"][extra["effectId"]]))
            ef["name"] += " + " + extra["effectName"]
        note = f"自定义 · {ef['name']} · 初始生命 {change['hp']}"
        if "cost" in change or "uses" in change:
            note += f" · 费用 {skill['cost']} · 限次 {skill['availCount']}"
        for record in (skill, ef):
            record.update(desc=note, descRaw=note)
        effects[new] = ef
    item["effectId"] = mapping[item["effectId"]]
    item["effectName"] = effects[item["effectId"]]["name"]
    item["desc"] = item["descRaw"] = effects[item["effectId"]]["desc"]
    table[key] = item
    packed["presets"][key] = deepcopy(packed["presets"][template])
    manager.impact.append(
        {
            "band": key,
            "template": template,
            "command_ids": list(mapping.values()),
            "initial_hp": change["hp"],
            "added_passive": change.get("passive"),
            "included_in_shared_command_draft": False,
        }
    )


def recognized(old, new):
    for k, b in new.items():
        if k not in old and isinstance(b, dict) and isinstance(b.get("weishuCustom"), dict):
            metadata = b["weishuCustom"]
            if metadata.get("op") == "add_band" and metadata.get("band") == k:
                yield deepcopy(metadata)
        elif k in old and isinstance(b, dict) and isinstance(old[k], dict):
            a = old[k].get("totalHp")
            if a != b.get("totalHp"):
                yield {"op": "band_hp", "band": k, "before": a, "after": b.get("totalHp")}
