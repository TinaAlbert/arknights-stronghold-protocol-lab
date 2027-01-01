"""Public card reference values for the replay inspector, separate from live battle stats."""

from __future__ import annotations

_ATTRIBUTES = {
    "maxHp": "hp",
    "atk": "atk",
    "def": "def",
    "res": "res",
    "blockCnt": "block",
    "bat": "interval",
    "aspd": "aspd",
    "cost": "cost",
    "respawnTime": "redeploy",
}


def _visible(row: dict) -> bool:
    return not (
        row.get("hidden")
        or row.get("isHidden")
        or row.get("visible", True) is not True
        or row.get("tag") == "hidden"
        or row.get("standIn")
        or row.get("standInFor")
        or row.get("isDiy")
        or row.get("diy") is not None
    )


def _overrides(key: str, row: dict) -> dict | None:
    """Custom member v1 changes all battle variants, but leaves statsBase inherited."""
    if not key.startswith("chess_custom_"):
        return {} if "weishuCustom" not in row else None
    marker = row.get("weishuCustom")
    if (
        not isinstance(marker, dict)
        or type(marker.get("schema")) is not int
        or marker["schema"] != 1
    ):
        return None
    settings = marker.get("settings")
    if (
        not isinstance(settings, dict)
        or not isinstance(marker.get("template"), str)
        or settings.get("template") != marker["template"]
    ):
        return None
    field = "goldenStats" if row["isGolden"] else "stats"
    changes = settings.get(field, {})
    stats = row.get("stats")
    if not isinstance(stats, dict) or not isinstance(changes, dict):
        return None
    for attr, value in changes.items():
        if (
            attr not in ("maxHp", "atk", "def")
            or type(value) is not int
            or stats.get(attr) != value
        ):
            return None
    return changes


def _attributes(row: dict, overrides: dict) -> dict:
    # Compare against the no-module, potential-6 loadouts. On promoted cards stats
    # can already include a default module. Never subtract a guessed module bonus.
    status = row.get("status")
    if not isinstance(status, dict):
        status = {}
    source = row.get("statsBase")
    if "statsBase" not in row:
        module = row.get("module")
        if type(status.get("equipLevel")) is not int or status["equipLevel"] != 0:
            return {}
        if module is not None and (
            not isinstance(module, dict) or module.get("active") is not False
        ):
            return {}
        source = row.get("stats")
    if not isinstance(source, dict):
        return {}
    result = {}
    for raw, public in _ATTRIBUTES.items():
        value = overrides.get(raw, source.get(raw))
        if type(value) not in (float, int) or not 0 <= value < 2**31:
            continue
        if value == 0 and public in ("hp", "interval", "aspd"):
            continue
        if public == "block" and type(value) is not int:
            continue
        result[public] = value
    if result:
        phase, level = status.get("phase"), status.get("level")
        if type(phase) is int and 0 <= phase <= 2:
            result["phase"] = phase
        if type(level) is int and 0 < level < 2**31:
            result["level"] = level
    return result


def _range(grid: object) -> list[list[int]] | None:
    # model/src/grid.rs: offsets face right, +row is up, +col is right. No skill,
    # module extension, rotation, seat transform or current-target prediction.
    if not isinstance(grid, list) or not 0 < len(grid) <= 21 * 21:
        return None
    for cell in grid:
        if not isinstance(cell, list) or len(cell) != 2:
            return None
        if any(type(n) is not int or abs(n) > 20 for n in cell):
            return None
    if len(set(map(tuple, grid))) != len(grid):
        return None
    return [cell.copy() for cell in grid]


def distinct_skill_range(
    skill: dict, basic: list[list[int]] | None, index: object
) -> list[list[int]] | None:
    """Only the disclosed skill of this exact form. Cell ordering carries no meaning."""
    if (
        not basic
        or type(index) is not int
        or index < 0
        or type(skill.get("index")) is not int
        or skill["index"] != index
        or not _visible(skill)
    ):
        return None
    grid = _range(skill.get("rangeGrid"))
    return grid if grid and set(map(tuple, grid)) != set(map(tuple, basic)) else None


class UnitStats:
    """Index exactly this replay's public forms, never the fallback or future promotion."""

    def __init__(self, chess: dict):
        self._forms = {}
        for key, row in chess.items():
            golden = row.get("isGolden")
            if (
                row.get("chessId") != key
                or not isinstance(row.get("charId"), str)
                or not row["charId"]
                or type(golden) is not bool
                or row.get("goldenId" if golden else "baseId") != key
                or row.get("visible") is not True
                or row.get("chessType") not in ("NORMAL", "PRESET")
                or not _visible(row)
            ):
                continue
            overrides = _overrides(key, row)
            if overrides is not None:
                self._forms[key] = (
                    row.get("charId"),
                    golden,
                    _attributes(row, overrides),
                    _range(row.get("rangeGrid")),
                )

    def project(self, card: dict) -> tuple[dict | None, list | None]:
        form = self._forms.get(card.get("id"))
        if not form or card.get("kind", "chess") != "chess" or not _visible(card):
            return None, None
        char_id, golden, stats, grid = form
        # A shop slot or old terminal lineup can lack charId. Never choose a form
        # by name, or use a regular card's values for a stand-in or a DIY pick.
        if card.get("charId", char_id) != char_id or card.get("golden", golden) is not golden:
            return None, None
        return stats.copy() or None, [cell.copy() for cell in grid] if grid else None
