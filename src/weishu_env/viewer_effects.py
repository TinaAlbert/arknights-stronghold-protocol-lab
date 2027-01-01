"""Static public descriptions for the setup catalog, independent of replay state."""

from __future__ import annotations

import re

from .preferences import loadout_options

# These are the table's attribute deltas, not the operator's post-deployment totals.
_ATTRIBUTES = {
    "atk": "攻击",
    "def": "防御",
    "maxHp": "生命上限",
    "aspd": "攻击速度",
    "res": "法术抗性",
    "cost": "部署费用",
    "blockCnt": "阻挡数",
    "respawnTime": "再部署时间",
}
_FORMATTING = re.compile(r"<(?:[@$][^<>]*|/)>")
_LIMITED_TEXT = re.compile(r"^在(集成战略|生息演算)中[，,]")


def plain_text(value: str | None) -> str:
    """Remove game formatting only. <获得时> and <Touch> are text, never HTML."""
    if not isinstance(value, str):
        return ""
    return _FORMATTING.sub("", value).strip()


def _description(record: dict) -> str:
    return plain_text(record.get("desc") or record.get("descRaw"))


def display_bond(record: dict) -> dict:
    """Public rules only. Live tier, eligibility and actual layers come from the frame."""
    return {
        "iconId": record.get("iconId"),
        "desc": _description(record),
        "isCore": record.get("isCore"),
        "activeCount": record.get("activeCount"),
        "maxCount": record.get("maxCount"),
        "countMode": record.get("countMode"),
        "thresholdTemplate": record.get("thresholdTemplate"),
        "noStack": record.get("noStack"),
        "layerMilestones": [
            {k: step.get(k) for k in ("layer", "mode", "effect")}
            for step in record.get("layerMilestones") or []
        ],
        # These describe the static version. Only the separate params subset is editable.
        "bb": {k: n for k, n in (record.get("bb") or {}).items() if type(n) in (int, float)},
    }


def _skills(row: dict) -> dict[int, dict]:
    records = {s["index"]: s for s in row.get("skills") or [] if type(s.get("index")) is int}
    default = row.get("skill") or {}
    if type(default.get("index")) is int:
        records.setdefault(default["index"], default)
    return records


def _module_info(module: dict, base_trait: str) -> dict:
    stats = [
        f"{_ATTRIBUTES[key]} {value:+}"
        for key, value in (module.get("attr") or {}).items()
        if key in _ATTRIBUTES and type(value) in (int, float)
    ]
    trait = module.get("traitOverride") or {}
    extra = plain_text(trait.get("moduleDesc"))
    replacement = _description(trait)
    texts = []
    # traitOverride.desc can simply repeat the unmodified trait. In that case the
    # actual addition is in moduleDesc. A changed desc replaces the base trait.
    if replacement and replacement != base_trait and replacement != extra:
        if base_trait:
            texts.append("替换后特性 · " + replacement)
        elif not extra:
            texts.append("特性 · " + replacement)
    if extra:
        texts.append(extra)
    for talent in module.get("talentChanges") or []:
        effect = _description(talent)
        if not effect or talent.get("hidden"):
            continue
        name = plain_text(talent.get("name"))
        texts.append((f"天赋「{name}」" if name else "天赋") + " · " + effect)
    # Keep the condition verbatim. This qualifies the description only, not the
    # attribute deltas or the behavior of a simulator implementation.
    limited = _LIMITED_TEXT.match(extra or replacement)
    return {
        "level": module.get("level"),
        "type": module.get("typeName") or module.get("type"),
        "stats": stats,
        "texts": texts,
        "textMode": limited.group(1) if limited else None,
    }


def display_loadout(base: dict, elite: dict) -> dict:
    """Annotate exactly the choices exposed by preferences.loadout_options."""
    options = loadout_options(base, elite)
    normal, promoted = _skills(base), _skills(elite)
    for skill in options["skills"]:
        before = normal.get(skill["index"], {})
        after = promoted.get(skill["index"], {})
        skill.update(
            baseText=_description(before),
            eliteText=_description(after),
            baseLevel=before.get("level"),
            eliteLevel=after.get("level"),
        )

    # Match simcore-match's player/basics.rs::loadout_options. A skill must
    # survive the base/elite intersection. Only the elite module is selectable.
    wanted = next((i for i, row in normal.items() if row.get("isDefault")), None)
    if wanted is None:
        wanted = (base.get("skill") or {}).get("index")
    allowed = [s["index"] for s in options["skills"]]
    if allowed and wanted not in allowed:
        wanted = allowed[0]

    equipped = elite.get("module") or {}
    rows = elite.get("modules")
    modules = (
        {m.get("uniEquipId"): m for m in rows}
        if isinstance(rows, list)
        else {equipped.get("id"): equipped}
    )
    default = next((key for key, m in modules.items() if key and m.get("isDefault")), None)
    if default is None:
        default = "none" if elite else None
        if equipped.get("active") and any(
            m["id"] == equipped.get("id") for m in options["modules"]
        ):
            default = equipped["id"]
    trait = _description(elite.get("traitBase") or {})
    for item in options["modules"]:
        item.update(_module_info(modules[item["id"]], trait))
    return {
        "iconId": base.get("charId"),
        "defaultSkill": wanted if type(wanted) is int else None,
        "defaultModule": default,
        **options,
    }
