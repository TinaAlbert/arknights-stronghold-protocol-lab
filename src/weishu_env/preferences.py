"""Player-side tie breakers and explicit loadouts, independent of training defaults."""

from __future__ import annotations

import json
from collections import Counter
from copy import deepcopy
from pathlib import Path

from .policy import CoveragePolicy
from .rules._bundle import fingerprint, read_json


class PreferenceError(ValueError):
    """A player preference could not be honored by this local rule set."""


def preferences_digest(preferences: dict) -> str:
    """Hash the normalized, ordered preference lists and canonical JSON object keys."""
    return fingerprint(preferences)


def read_preferences(path: Path) -> dict:
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise PreferenceError("打法偏好中存在重复字段")
        return result

    doc = json.loads(Path(path).read_bytes(), object_pairs_hook=unique)
    if not isinstance(doc, dict):
        raise PreferenceError("打法偏好文件应为 JSON 对象")
    return doc


def loadout_options(base: dict, promoted: dict) -> dict:
    """Mirror player/basics.rs. The 'none' module is an explicit opt-out, not a module ID."""

    def skills(row):
        entries = {
            s["index"]: s.get("name")
            for s in row.get("skills") or []
            if type(s.get("index")) is int and 0 <= s["index"] <= 9
        }
        default = row.get("skill") or {}
        if not entries and type(default.get("index")) is int:
            entries[default["index"]] = default.get("name")
        return entries

    normal, elite = skills(base), skills(promoted)
    common = normal.keys() & elite.keys() if elite else normal.keys()
    modules = promoted.get("modules")
    if isinstance(modules, list):
        ids = {
            m["uniEquipId"]: m.get("name")
            for m in modules
            if m.get("uniEquipId") and m["uniEquipId"] != "none"
        }
    else:
        module = promoted.get("module") or {}
        ids = (
            {module["id"]: module.get("name")} if module.get("active") and module.get("id") else {}
        )
    return {
        "skills": [
            {"index": i, "name": normal[i] or elite.get(i) or f"技能 {i + 1}"}
            for i in sorted(common)
        ],
        "modules": [{"id": key, "name": title or key} for key, title in ids.items()],
    }


def validate_preferences(raw: dict | None, data_dir: Path) -> dict:
    """Validate only public base operators and loadouts selectable in this rule pack."""
    if raw is None:
        return {}
    if not isinstance(raw, dict) or raw.keys() - {"bonds", "operators", "loadouts"}:
        raise PreferenceError("打法偏好仅支持 bonds、operators、loadouts")
    prefs = {}
    for field in ("bonds", "operators"):
        items = raw.get(field, [])
        if (
            not isinstance(items, list)
            or any(not isinstance(x, str) or not x for x in items)
            or len(set(items)) != len(items)
        ):
            raise PreferenceError(f"{field} 应为不重复的非空 ID 字符串列表")
        if items:
            prefs[field] = list(items)
    loadouts = raw.get("loadouts", {})
    if not isinstance(loadouts, dict) or len(loadouts) > 160:
        raise PreferenceError("loadouts 应为对象，至多指定 160 名干员")
    if not prefs and not loadouts:
        return {}
    season = Path(data_dir) / "season"
    if prefs.get("bonds"):
        bonds = read_json(season / "bonds.json")
        for key in prefs["bonds"]:
            if key not in bonds:
                raise PreferenceError(f"未知盟约 {key}")
    if not prefs.get("operators") and not loadouts:
        return prefs
    cards = read_json(season / "chess.json")
    for key in (*prefs.get("operators", ()), *loadouts):
        base = cards.get(key)
        if (
            not base
            or base.get("isGolden")
            or base.get("isDiy")
            or base.get("isHidden")
            or base.get("visible") is False
            or base.get("baseId") != key
        ):
            raise PreferenceError(f"请选择本版本可见的普通干员 ID，收到 {key}")
    for key, choice in loadouts.items():
        if not isinstance(choice, dict) or not choice or choice.keys() - {"skill", "module"}:
            raise PreferenceError(f"{key} 需指定 skill 和 module 中的至少一项")
        base = cards[key]
        elite = cards.get(base.get("goldenId")) or {}
        options = loadout_options(base, elite)
        indices = [o["index"] for o in options["skills"]]
        if not indices or (
            "skill" in choice
            and (type(choice["skill"]) is not int or choice["skill"] not in indices)
        ):
            raise PreferenceError(f"{key} 的 skill 应为从 0 开始的技能序号，可选 {indices}")
        modules = [o["id"] for o in options["modules"]]
        if elite:
            modules.append("none")
        if "module" in choice and choice["module"] not in modules:
            raise PreferenceError(f"{key} 的 module 不可用，可选 {modules}")
    if loadouts:
        prefs["loadouts"] = deepcopy(loadouts)
    return prefs


def preference_players(preferences: dict, players: list | None) -> list | None:
    """Merge explicit settings without mutating either source or overriding contradictions."""
    if not preferences:
        return players
    if players is not None and (
        not isinstance(players, list) or len(players) != 1 or not isinstance(players[0], dict)
    ):
        raise PreferenceError("打法偏好需要单个玩家配置")
    result = deepcopy(players) if players else [{}]
    account = result[0]
    requested = preferences.get("loadouts", {})
    unavailable = set(account.get("notOwned") or ()) & (
        set(requested) | set(preferences.get("operators", ()))
    )
    if unavailable:
        raise PreferenceError(f"玩家未持有指定干员，无法套用打法偏好 {sorted(unavailable)}")
    if not requested:
        return result if players else None
    existing = account.setdefault("loadout", {})
    if not isinstance(existing, dict):
        raise PreferenceError("玩家 loadout 格式错误")
    for key, fields in requested.items():
        values = existing.setdefault(key, {})
        if not isinstance(values, dict):
            raise PreferenceError(f"{key} 的玩家 loadout 格式错误")
        for name, value in fields.items():
            if name in values and (type(value) is not type(values[name]) or value != values[name]):
                raise PreferenceError(f"{key} 的 {name} 与玩家配置冲突，请只保留一份或填相同值")
            values[name] = value
    if len(existing) > 160:
        raise PreferenceError("合并后玩家 loadout 超过 160 名干员")
    return result


class PreferencePolicy(CoveragePolicy):
    """Change only equally costly purchases or same-tier deployments already selected."""

    def __init__(self, opening: str, preferences: dict):
        super().__init__(opening)
        self._operators = {
            k: i for i, k in enumerate(reversed(preferences.get("operators", [])), 1)
        }
        self._bonds = {k: i for i, k in enumerate(reversed(preferences.get("bonds", [])), 1)}

    def _rank(self, piece):
        key = piece["id"]
        # The season uses paired _a and _b IDs. A player's preferences always use _a.
        if piece.get("golden") and key.endswith("_b"):
            key = key[:-2] + "_a"
        bonds = [self._bonds.get(b, 0) for b in piece.get("bonds") or []]
        return self._operators.get(key, 0), max(bonds, default=0), sum(bonds)

    def _prepare(self, me, choices):
        planned = super()._prepare(me, choices)
        if not (self._operators or self._bonds) or planned[0] not in ("buy", "deploy"):
            return planned
        kind, target = planned[:2]
        hand = {p["uid"]: p for p in me["hand"] if p and p["kind"] == "chess"}
        if kind == "buy":
            slots = me["shop"]["slots"]
            if slots[target]["kind"] != "chess":
                return planned
            copies = Counter(
                p["id"]
                for p in (*hand.values(), *me["board"])
                if p and p["kind"] == "chess" and not p["golden"]
            )

            def purchase_group(card):
                return card["tier"], card["price"], copies[card["id"]]

            group = purchase_group(slots[target])
            peers = {
                a[1]: slots[a[1]]
                for a in choices[kind]
                if slots[a[1]]["kind"] == "chess" and purchase_group(slots[a[1]]) == group
            }
        else:
            occupied = {(p["row"], p["col"]) for p in me["board"] if p}
            free = {a[1] for a in choices[kind] if (a[2], a[3]) not in occupied}
            original = hand[target]
            peers = {
                uid: p
                for uid, p in hand.items()
                if uid in free
                and (p["tier"], p["golden"]) == (original["tier"], original["golden"])
            }
        ranks = {key: self._rank(card) for key, card in peers.items()}
        best = max(ranks.values())
        if ranks[target] == best:
            return planned
        preferred = [a for a in choices[kind] if ranks.get(a[1]) == best]
        # Retain the baseline's legal positioning and remaining tie breakers.
        return super()._prepare(me, choices | {kind: preferred})
