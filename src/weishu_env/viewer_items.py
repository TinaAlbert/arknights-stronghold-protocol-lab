"""Display-only equipment descriptions from the current replay's own rule tables."""

from __future__ import annotations

from .viewer_effects import plain_text


def _visible(row: dict) -> bool:
    return not (
        row.get("hidden")
        or row.get("isHidden")
        or row.get("visible") is False
        or row.get("tag") == "hidden"
    )


def _effect_key(record: dict) -> str | None:
    buffs = record.get("buffs")
    if isinstance(buffs, list) and buffs and isinstance(buffs[0], dict):
        key = buffs[0].get("key")
        if isinstance(key, str):
            return key
    return None


def _description(record: dict) -> str:
    text = plain_text(record.get("desc") or record.get("descRaw"))
    # The engine never publishes held rounds or a running balance on an item instance.
    # A shop slot, a hand card and the final lineup must all avoid guessing its payout.
    if "{showtag_value_1}资金" in text and _effect_key(record) == "equip_destory_gain_coin":
        text = text.replace("{showtag_value_1}资金", "当前存款") + "。当前金额未显示。"
    return "" if "{" in text or "}" in text else text


def _usage(record: dict) -> str:
    kind = record.get("kind")
    if kind == "consume_on_equip":
        return "装备时消耗"
    if kind == "consume_on_equip_or_delayed":
        # The two versions of 博士投影 share a name, a kind and a duration, but differ in
        # decision/prep.rs::equip_effect. Never infer immediate promotion from duration=0.
        return {
            "equip_round_start_upgrade_char": "延迟消耗",
            "use_equip_upgrade_char": "装备时消耗",
        }.get(_effect_key(record), "")
    return "持续装备" if record.get("duration") == -1 else ""


class ItemDetails:
    """Precompute static scalars once. Project only IDs already visible in this seat's view."""

    def __init__(self, items: dict, bonds: dict):
        self._hidden = {key for key, row in items.items() if not _visible(row)}
        equipment = {
            key: row
            for key, row in items.items()
            if key not in self._hidden
            and row.get("id", key) == key
            and row.get("itemType", "EQUIP") == "EQUIP"
        }
        converters = {
            row["name"]
            for row in equipment.values()
            if row.get("canGiveBond") is True and row.get("name")
        }
        self._options = []
        self._templates = {}
        for key, record in equipment.items():
            base = record.get("baseId", key)
            if base == key and record.get("name") and not record.get("hideInShop"):
                self._options.append(
                    {
                        "id": key,
                        "baseId": key,
                        "name": record["name"],
                        "iconId": record.get("iconId"),
                    }
                )
            # Per bonds_meta.rs::piece_bonds_for_record the ordinary item alone grants nothing.
            bond = bonds.get(record.get("giveBondId"))
            hint = ""
            if bond and len(converters) == 1 and record.get("canGiveBond") is False:
                hint = f"与「{next(iter(converters))}」同时装备时，可为携带者补充「{bond}」盟约。"
            copies = record.get("upgradeNum")
            target = record.get("upgradeChessId") or record.get("goldenId")
            if not (
                record.get("itemType") == "EQUIP"
                and record.get("mergeable") is True
                and not record.get("isGolden")
                and type(copies) is int
                and 2 <= copies < 100
                and target != key
                and target in equipment
                and equipment[target].get("isGolden") is True
            ):
                copies = None
            self._templates[key] = {
                "id": key,
                "base_id": base if base in equipment else None,
                "name": record.get("name") or key,
                "tier": record.get("tier"),
                "golden": record.get("isGolden"),
                "desc": _description(record),
                "usage": _usage(record),
                "merge_count": copies,
                "bond_hint": hint,
            }

    def options(self) -> list[dict]:
        """One public identity per base icon. Includes standalone fusion results."""
        return [dict(row) for row in self._options]

    def visible(self, card: dict) -> bool:
        return _visible(card) and card.get("id") not in self._hidden

    def project(self, item: str | dict) -> dict | None:
        # Equipped items appear as {id,uid} in decisions and as ID strings at settlement.
        card = {"id": item} if isinstance(item, str) else item
        if not isinstance(card, dict) or not isinstance(card.get("id"), str) or not card["id"]:
            return None
        if not self.visible(card):
            return None
        key = card["id"]
        template = self._templates.get(key)
        name = card.get("name") if isinstance(card.get("name"), str) else None
        if template:
            return dict(template, name=name or template["name"])
        # An observed but unknown item has no reliable stats. Never match another item by name.
        return {
            "id": key,
            "base_id": None,
            "name": name or key,
            "tier": None,
            "golden": None,
            "desc": "",
            "usage": "",
            "merge_count": None,
            "bond_hint": "",
        }
