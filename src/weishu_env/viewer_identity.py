"""Resolve figure identities from public cards and this replay's own season tables."""

from __future__ import annotations

import re
from typing import NamedTuple


class Figure(NamedTuple):
    id: str
    name: str
    profession: str | None


def _disclosed(record: dict) -> bool:
    return not (
        record.get("hidden")
        or record.get("isHidden")
        or record.get("tag") == "hidden"
        or record.get("visible", True) is not True
        or "weishuCustom" in record
    )


def _character(row: dict) -> Figure | None:
    key = row.get("charId")
    name = row.get("name")
    if (
        isinstance(key, str)
        and re.fullmatch(r"char_[a-zA-Z0-9_]{1,59}", key)
        and isinstance(name, str)
        and name
        and _disclosed(row)
    ):
        return Figure(key, name, row.get("profession"))
    return None


class FigureIndex:
    """Keep only display fields. A DIY slot or an owner's UID is never a model key."""

    def __init__(self, chess: dict, tokens: dict, backups: dict):
        self._tokens = {}
        for table in (backups.get("tokens", {}), tokens):
            for key, row in table.items():
                if (
                    row.get("tokenId") == key
                    and re.fullmatch(r"token_[a-zA-Z0-9_]{1,58}", key)
                    and row.get("kind") == "summon"
                    and row.get("placeable") is True
                    and _disclosed(row)
                ):
                    self._tokens[key] = Figure(key, row.get("name") or key, None)

        self._units = {
            key: unit
            for key, row in backups.get("units", {}).items()
            if (unit := _character(row)) and unit.id == key
        }
        self._forms = {}
        self._stand_ins = {}
        self._picks = {}
        diy = backups.get("diy", {})
        for key, row in chess.items():
            elite = row.get("isGolden")
            if (
                row.get("chessId") != key
                or type(elite) is not bool
                or row.get("goldenId" if elite else "baseId") != key
                or key.startswith("chess_custom_")
                or "weishuCustom" in row
            ):
                continue
            if row.get("isDiy") is True and row.get("chessType") == "DIY":
                # The unbound slot itself is not visible. A published pick names the unit.
                slot = diy.get("slots", {}).get(row.get("baseId"))
                if (
                    slot
                    and not row.get("isHidden")
                    and slot.get("goldenId") == row.get("goldenId")
                    and slot.get("tier") == row.get("tier")
                ):
                    prototypes = diy.get("prototypes", {}).get(str(slot["tier"]), [])
                    self._picks[key, elite] = set(prototypes).union(diy.get("ownedPool", []))
                continue
            if (
                row.get("isDiy")
                or row.get("visible") is not True
                or row.get("chessType") not in ("NORMAL", "PRESET")
                or not (unit := _character(row))
            ):
                continue
            self._forms[key, elite] = unit
            backup = row.get("backup") or {}
            if row["chessType"] == "NORMAL" and backup.get("charId") != unit.id:
                self._stand_ins[key, elite] = self._units.get(backup.get("charId"))

    def resolve(self, card: dict, row: dict) -> Figure | None:
        key = card.get("id")
        if not isinstance(key, str) or not _disclosed(card):
            return None
        kind = card.get("kind", "chess")
        if kind == "token":
            if card.get("charId", key) != key or card.get("diy") or card.get("standIn"):
                return None
            return self._tokens.get(key)
        elite = card.get("golden", row.get("isGolden"))
        if kind != "chess" or type(elite) is not bool:
            return None
        form = (key, elite)
        pick = card.get("diy")
        original = card.get("standInFor")
        replaced = card.get("standIn", original is not None)
        if type(replaced) is not bool or (original is not None and not replaced):
            return None
        if form in self._picks:
            if replaced or (pick is not None and not isinstance(pick, dict)):
                return None
            selected = pick.get("charId") if pick is not None else card.get("charId")
            if not isinstance(selected, str) or selected not in self._picks[form]:
                return None
            unit = self._units.get(selected)
        else:
            unit = self._forms.get(form)
            if not unit or pick is not None or card.get("isDiy"):
                return None
            if replaced:
                # The decision names the substitute; the terminal row names whom it replaced.
                if original is not None and original != unit.id:
                    return None
                unit = self._stand_ins.get(form)
        # The ordinary shop and the terminal lineup may omit charId. A conflicting
        # identity, even another real operator, must not inherit the template's art.
        return unit if unit and card.get("charId", unit.id) == unit.id else None
