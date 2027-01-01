"""Variant-specific public operator reference for the offline viewer.

A form has a unique chess ID. Display its own traits and public talents only.
The index is static for the entire rule pack, so which units appear later in
a replay is not observable through the presence of a record.
"""

from __future__ import annotations

from pathlib import Path

from .rules._bundle import read_json
from .viewer_effects import plain_text
from .viewer_stats import _visible


def _text(value):
    if not isinstance(value, dict) or not _visible(value):
        return ""
    return plain_text(value.get("desc") or value.get("descRaw"))


def operator_book(root: Path) -> dict:
    season = root / "season"
    chess = read_json(season / "chess.json")
    garrisons = read_json(season / "garrisons.json")
    return build_book(chess, garrisons)


def build_book(chess: dict, garrisons: dict) -> dict:
    book = {}
    for key, row in chess.items():
        elite = row.get("isGolden")
        if (
            row.get("chessId") != key
            or type(elite) is not bool
            or row.get("goldenId" if elite else "baseId") != key
            or row.get("visible") is not True
            or row.get("chessType") not in ("NORMAL", "PRESET")
            or not _visible(row)
        ):
            continue
        talents = [
            {"name": plain_text(item.get("name")), "text": _text(item)}
            for item in row.get("talents") or []
            if _text(item) and not item.get("fromModule")
        ]
        skills = {}
        for item in [row.get("skill") or {}, *(row.get("skills") or [])]:
            if not isinstance(item, dict) or not _visible(item):
                continue
            index = item.get("index")
            if type(index) is int and index >= 0 and item.get("name"):
                skills[str(index + 1)] = {
                    "name": plain_text(item.get("name")),
                    "text": _text(item),
                    "cost": item.get("spCost"),
                    "initial": item.get("initSp"),
                    "duration": item.get("duration"),
                    "level": item.get("level"),
                    "recovery": item.get("spType"),
                    "trigger": item.get("skillType"),
                }
        traits = [
            _text(garrisons[k])
            for k in row.get("garrisonIds") or []
            if k in garrisons and _text(garrisons[k])
        ]
        book[key] = {
            "base": row["baseId"],
            "elite": elite,
            "name": row["name"],
            "job": row.get("subProfessionName"),
            "traits": traits,
            "feature": _text(row.get("trait") or {}),
            "talents": talents,
            "skills": skills,
        }
    return book
