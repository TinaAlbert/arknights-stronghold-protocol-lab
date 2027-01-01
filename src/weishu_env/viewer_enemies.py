"""Read-only, static enemy references for the viewer. Never load a battle or a wave."""

from __future__ import annotations

import re
import secrets
from pathlib import Path
from types import MappingProxyType

from . import viewer_portraits as portraits
from .rules._bundle import RuleError, parse_json

_KEY = re.compile(r"enemy_[a-z0-9_]{1,64}")
_STATS = (
    "maxHp",
    "atk",
    "def",
    "res",
    "moveSpeed",
    "bat",
    "aspd",
    "rangeRadius",
    "blockCnt",
    "massLevel",
    "hpRecoveryPerSec",
)
_IMMUNITIES = ("stun", "silence", "sleep", "frozen", "levitate")


def enemy_key(path: str) -> str | None:
    """The HTTP path selects a prevalidated image key, never a path on disk."""
    if not path.startswith("/enemies/") or not path.endswith(".png"):
        return None
    key = path[len("/enemies/") : -4]
    return key if _KEY.fullmatch(key) else None


def _text(value: object, limit: int) -> str | None:
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        return None
    try:
        value.encode("utf-8")
    except UnicodeError:
        return None
    return value.strip()


def _stats(raw: object) -> dict:
    if not isinstance(raw, dict):
        return {}
    result = {}
    for field in _STATS:
        value = raw.get(field)
        if type(value) not in (int, float) or not 0 <= value < 2**31:
            continue
        if field in ("blockCnt", "massLevel") and type(value) is not int:
            continue
        if field in ("maxHp", "bat", "aspd") and not value:
            continue
        result[field] = value
    if raw.get("motion") in ("WALK", "FLY"):
        result["motion"] = raw["motion"]
    if raw.get("dmgType") in ("phys", "arts"):
        result["dmgType"] = raw["dmgType"]
    immunities = raw.get("immunities")
    if isinstance(immunities, dict):
        result["immunities"] = [k for k in _IMMUNITIES if immunities.get(k) is True]
    return result


def _entry(key: str, row: object) -> dict | None:
    if not _KEY.fullmatch(key) or not isinstance(row, dict) or key != row.get("key"):
        return None
    if (
        row.get("hidden")
        or row.get("isHidden")
        or row.get("visible", True) is not True
        or row.get("tag") == "hidden"
    ):
        return None
    name = _text(row.get("name"), 128)
    if name is None:
        return None
    # Abilities contain the human-facing effect text. Internal prefab keys, skill
    # timers and blackboards can't be reliably matched to it and stay private.
    lines = []
    abilities = row.get("abilities")
    if isinstance(abilities, list):
        for ability in abilities[:64]:
            if isinstance(ability, dict) and (text := _text(ability.get("text"), 1024)):
                lines.append({"text": text, "heading": ability.get("format") == "TITLE"})
    entry = {
        "name": name,
        "desc": _text(row.get("desc"), 1024),
        "abilities": lines,
        "stats": _stats(row.get("stats")),
    }
    if row.get("rank") in ("NORMAL", "ELITE", "BOSS"):
        entry["rank"] = row["rank"]
    if row.get("applyWay") in ("MELEE", "RANGED", "ALL", "NONE"):
        entry["applyWay"] = row["applyWay"]
    return entry


def _catalog(data_dir: Path) -> dict:
    """Pin the visible rules to the loaded session, even when the user adds art."""
    folder = Path(data_dir).absolute() / "season"
    if not portraits._directory(folder):
        return {}
    try:
        raw = portraits._read(folder / "enemies.json", 4 * 1024 * 1024)
        rows = parse_json(raw, "enemies.json")
    except RuleError:
        return {}
    if len(rows) > 4096:
        return {}
    return {key: entry for key, row in rows.items() if (entry := _entry(key, row))}


def _with_pictures(
    entries: dict, verified: MappingProxyType[str, bytes] | None = None
) -> tuple[dict, MappingProxyType[str, bytes]]:
    roots = tuple(
        root / "enemies" for root in portraits._roots() if portraits._directory(root / "enemies")
    )
    catalog = {key: entry.copy() for key, entry in entries.items()}
    images = {}
    remaining = portraits._TOTAL_LIMIT
    for key, entry in catalog.items():
        if not remaining:
            break
        cached = verified.get(key) if verified is not None else None
        for root in roots:
            if not remaining:
                break
            png = portraits._read(root / f"{key}.png", min(remaining, portraits._FILE_LIMIT))
            if not png:
                continue
            # Even rejected files consume this page's read budget.
            remaining -= len(png)
            # Same-size replacements can preserve mtime. Reuse a previously validated
            # image only for identical bytes, and retry temporary read failures.
            if cached is not None and png == cached:
                png = cached
            elif not portraits._valid_png(png):
                continue
            entry["image"] = True
            images[key] = png
            break
    return catalog, MappingProxyType(images)


def build_enemies(data_dir: Path) -> tuple[dict, MappingProxyType[str, bytes]]:
    """Build one snapshot for offline consumers. Same names never imply shared art."""
    return _with_pictures(_catalog(data_dir))


class EnemyStore:
    """Recheck installed pictures on book load, never per wave or per thumbnail."""

    def __init__(self, data_dir: Path, version: str):
        self._entries = _catalog(data_dir)
        catalog, pictures = _with_pictures(self._entries)
        self.snapshot = catalog, pictures, version

    def refresh(self):
        # Caller holds the viewer's catalog lock. A concurrent image request gets
        # a matching (catalog, bytes, version) tuple rather than mixed generations.
        previous = self.snapshot[1]
        catalog, pictures = _with_pictures(self._entries, previous)
        if pictures != previous:
            self.snapshot = catalog, pictures, secrets.token_hex(8)
        return self.snapshot
