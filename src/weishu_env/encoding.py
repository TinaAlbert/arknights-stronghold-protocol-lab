"""Fixed-shape public features and per-decision candidate rows for a single seat."""

from __future__ import annotations

from functools import lru_cache
from zlib import crc32

import numpy as np
from gymnasium import spaces

from .actions import ACTION_CODES, DIRECTION_CODES, Action, View
from .schema import MAX_BONDS_PER_PIECE, MAX_CHOICES

OBSERVATION_VERSION = 2
SCALARS = (
    "round",
    "seat",
    "seatCount",
    "lp",
    "funds",
    "pendingFunds",
    "itemIncome",
    "deployCap",
    "canArrange",
    "overflowWarning",
    "roundGained",
    "perfectStreak",
    "shopLevel",
    "frozen",
    "freeRefreshes",
    "refreshPrice",
    "upgradePrice",
    "hasOffer",
    "offerPicks",
    "offerTaken",
    "commandCost",
    "commandUsesLeft",
    "cooldown",
    "usable",
    "lastRound",
    "lastLeaks",
    "lastPerfect",
    "handCapacity",
    "tempCapacity",
    "terminated",
)
CONTEXT = (
    "phase",
    "choiceKind",
    "modeId",
    "map",
    "boss",
    "strategy",
    "commandBand",
    "commandEffect",
    "commandTarget",
    "commandType",
    "commandReason",
    "deployField",
    "offerSource",
    "choiceFamily",
    "commandAvailType",
    "targetFilterType",
)
# First column 0 means padding in every table. Unknown scalars use -1.
TABLES = {
    "shop": (32, 15),  # slot, id, kind, cost, tier, sold, frozen, equip effect, 4 bonds, 3 DIY
    "pieces": (96, 25),  # region, slot, type, id, char, position, row, col, direction, ...
    "preset": (588, 5),  # 160 loadouts + 256 operator settings + 160 stand-ins + 12 DIY
    "diy_bring": (12,),
    "equipment": (128, 3),  # owner row, item slot, item ID
    "bonds": (64, 7),  # id, count, layers, tier, active, off, noStack
    "bond_groups": (3, 64),  # disabled, group 1, group 2
    "tiles": (128, 4),  # valid, row, col, terrain
    "choices": (MAX_CHOICES, 12),  # slot, id, kind, tier, cost, coin, enemy, count, payout, 3 DIY
    "enemies": (128, 9),  # enemy, count, gate, milliseconds, fly, elite, boss, source, tag
    "effects": (128, 9),  # kind, id, enemy, count, rounds, payout, coin, team, counter
    "marks": (128, 10),  # valid, tag, unit, row, col, shop slot, count, coin, heal, enemy
    "factions": (16,),
}
_MAX_ID = 2**31 - 2
_LABELS: dict[int, str] = {}


@lru_cache(maxsize=16384)
def symbol(value: str | None) -> int:
    """Stable categorical ID, independent of private state, seed and lookup order.

    These are labels, not continuous inputs or embedding indices. A policy can fit its
    own vocabulary on training data. Check collisions instead of conflating two IDs.
    """
    if value is None:
        return 0
    if not isinstance(value, str):
        raise TypeError(f"Expected public string identifier, got {value!r}")
    token = (crc32(value.encode()) % _MAX_ID) + 1
    if _LABELS.setdefault(token, value) != value:
        raise ValueError("Public ID collision, update observation encoding before training")
    return token


def _num(value):
    return -1 if value is None else value


def _check(name, size, limit):
    if size > limit:
        raise ValueError(f"{name} has {size} entries, capacity {limit}. No entries were dropped.")


def _ids(values, size):
    _check("IDs", len(values), size)
    return [symbol(x) for x in values] + [0] * (size - len(values))


def _diy(pick):
    return symbol(pick["charId"]), _num(pick.get("skillIndex")), symbol(pick.get("uniEquipId"))


def preset_rows(player: dict) -> np.ndarray | None:
    """Only explicitly supplied gameplay settings. Never infer the equipped configuration."""
    rows = []
    for key, item in sorted((player.get("loadout") or {}).items()):
        rows.append((1, symbol(key), _num(item.get("skill")), symbol(item.get("module")), 0))
    for key, item in sorted((player.get("ops") or {}).items()):
        rows.append((2, symbol(key), _num(item.get("potential")), _num(item.get("cultivate")), 0))
    for key in sorted(player.get("notOwned") or ()):
        rows.append((3, symbol(key), 0, 0, 0))
    for key, item in sorted((player.get("diy") or {}).items()):
        if item:
            rows.append((4, symbol(key), *_diy(item)))
    _check("preset", len(rows), TABLES["preset"][0])
    return np.asarray(rows, dtype=np.int32) if rows else None


def observation_space(max_actions: int) -> spaces.Dict:
    return spaces.Dict(
        {
            "scalars": spaces.Box(-1e15, 1e15, shape=(len(SCALARS),), dtype=np.float32),
            "context": spaces.Box(0, _MAX_ID, shape=(len(CONTEXT),), dtype=np.int32),
            "actions": spaces.Box(0, 32766, shape=(max_actions, 6), dtype=np.int16),
            "action_mask": spaces.MultiBinary(max_actions),
            **{
                key: spaces.Box(-_MAX_ID, _MAX_ID, shape=shape, dtype=np.int32)
                for key, shape in TABLES.items()
            },
        }
    )


def _public_tables(tables, obs, me, actions):
    """Project an explicit allowlist. UIDs are joined here and never emitted."""
    shop = me["shop"]
    current_page = shop["offer"] or shop
    slots = current_page["slots"]
    _check("shop", len(slots), len(tables["shop"]))
    for i, card in enumerate(slots):
        if card:
            tables["shop"][i] = (
                i + 1,
                symbol(card["id"]),
                symbol(card["kind"]),
                card["price"],
                _num(card["tier"]),
                card["sold"],
                card["frozen"],
                symbol(card.get("onEquip")),
                *_ids(card["bonds"], MAX_BONDS_PER_PIECE),
                *(_diy(card["diy"]) if card.get("diy") else (0, -1, 0)),
            )

    pieces = [
        (region, i, p)
        for region, key in enumerate(("hand", "board", "temp"), 1)
        for i, p in enumerate(me[key])
        if p
    ]
    _check("pieces", len(pieces), len(tables["pieces"]))
    refs = {p["uid"]: i for i, (_, _, p) in enumerate(pieces, 1)}
    if len(refs) != len(pieces):
        raise ValueError("Duplicate visible piece UID")
    item_slots = {}
    for i, (region, slot, p) in enumerate(pieces):
        gear = p.get("loadout") or {}
        tables["pieces"][i] = (
            region,
            slot + 1,
            symbol(p["kind"]),
            symbol(p["id"]),
            symbol(p.get("charId")),
            symbol(p.get("position")),
            _num(p.get("row")),
            _num(p.get("col")),
            DIRECTION_CODES.get(p.get("dir"), 0),
            _num(p["tier"]),
            p["golden"],
            _num(p.get("sellPrice")),
            _num(p.get("equipCapacity")),
            _num(gear.get("skillIndex")),
            symbol(gear.get("moduleId")),
            _num(gear.get("potential")),
            _num(gear.get("cultivate")),
            refs.get(p.get("owner"), 0),
            _num(p.get("count")),
            symbol(p.get("onEquip")),
            *_ids(p.get("bonds", []), MAX_BONDS_PER_PIECE),
            _num(p.get("standIn")),
        )
        for j, item in enumerate(p["items"], 1):
            _check("equipment", len(item_slots) + 1, len(tables["equipment"]))
            tables["equipment"][len(item_slots)] = i + 1, j, symbol(item["id"])
            item_slots[item["uid"]] = j

    choice = obs["choice"] or {}
    groups = [obs["disabledBonds"], *choice.get("groups", [])]
    _check("bond groups", len(groups), len(tables["bond_groups"]))
    for i, group in enumerate(groups):
        tables["bond_groups"][i] = _ids(group, tables["bond_groups"].shape[1])

    cards = choice.get("cards", choice.get("slots", []))
    if choice.get("kind") == "band":
        cards = [{"id": a[1], "kind": "band"} for a in actions if a[0] == "pickBand"]
    _check("choices", len(cards), len(tables["choices"]))
    indexes = {}
    for i, c in enumerate(cards):
        ident = c.get("id", c.get("effectId"))
        indexes[ident] = i + 1
        tables["choices"][i] = (
            i + 1,
            symbol(ident),
            symbol(c.get("kind")),
            _num(c.get("tier")),
            _num(c.get("cost", c.get("price"))),
            _num(c.get("coin")),
            symbol(c.get("enemyKey")),
            _num(c.get("count")),
            symbol(c.get("payout")),
            *(_diy(c["pick"]) if c.get("pick") else (0, -1, 0)),
        )

    for key, rows in (
        ("bonds", me["bonds"]),
        ("tiles", me["deployMap"]),
        ("enemies", obs["nextEnemies"]),
        ("marks", obs["commandMarks"]),
    ):
        _check(key, len(rows), len(tables[key]))
    for i, b in enumerate(me["bonds"]):
        tables["bonds"][i] = (
            symbol(b["bondId"]),
            b["count"],
            b["layers"],
            b["tier"],
            b["active"],
            b["off"],
            b["noStack"],
        )
    for i, tile in enumerate(me["deployMap"]):
        tables["tiles"][i] = 1, tile["row"], tile["col"], symbol(tile["position"])
    for i, enemy in enumerate(obs["nextEnemies"]):
        tables["enemies"][i] = (
            symbol(enemy["enemyKey"]),
            enemy["count"],
            symbol(enemy["gate"]),
            round(1000 * enemy["t"]),
            enemy["fly"],
            enemy["elite"],
            enemy["boss"],
            symbol(enemy["source"]),
            symbol(enemy["tag"]),
        )
    for i, mark in enumerate(obs["commandMarks"]):
        tables["marks"][i] = (
            1,
            symbol(mark.get("tag")),
            refs.get(mark.get("uid"), 0),
            _num(mark.get("row")),
            _num(mark.get("col")),
            _num(mark.get("slot")),
            _num(mark.get("count")),
            _num(mark.get("coin")),
            _num(mark.get("heal")),
            symbol(mark.get("enemyId")),
        )
    effects = [
        (kind, e)
        for kind, key in enumerate(("activeTactics", "activeBounties"), 1)
        for e in obs[key]
    ]
    _check("effects", len(effects), len(tables["effects"]))
    for i, (kind, e) in enumerate(effects):
        tables["effects"][i] = (
            kind,
            symbol(e.get("id")),
            symbol(e.get("enemyKey")),
            _num(e.get("count")),
            _num(e.get("roundsLeft")),
            symbol(e.get("payout")),
            _num(e.get("coin")),
            _num(e.get("team")),
            _num(e.get("counter")),
        )
    tables["factions"][:] = _ids(obs["factions"], len(tables["factions"]))
    tables["diy_bring"][:] = _ids(me["diyBring"] or [], len(tables["diy_bring"]))
    return refs, item_slots, indexes


def _action_row(a, refs, item_slots, choices):
    kind = a[0]
    code = ACTION_CODES[kind]
    if kind in ("deploy", "move", "turn"):
        return code, refs[a[1]], 0, a[2] + 1, a[3] + 1, DIRECTION_CODES[a[4]]
    if kind in ("sell", "destroy", "withdraw"):
        return code, refs[a[1]], 0, 0, 0, 0
    if kind == "equip":
        return code, refs[a[1]], refs[a[2]], item_slots[a[3]] if len(a) > 3 else 0, 0, 0
    if kind == "reorder":
        return code, refs[a[1]], a[2] + 1, 0, 0, 0
    if kind == "pickDiy":
        ids = [choices[x] for x in a[1]]
        _check("pickDiy", len(ids), 5)
        return (code, *ids, *([0] * (5 - len(ids))))
    if kind == "pickBand":
        return code, 0, choices[a[1]], 0, 0, 0
    if kind == "pickCommand":
        return code, 0, a[2] + 1, 0, 0, 0
    if kind in ("pickBondGroup", "buy", "pickReward", "pickCard", "pickPersonalChoice"):
        return code, 0, a[1] + 1, 0, 0, 0
    if kind == "useCommand":
        t = a[2]
        if t.keys() - {"uid", "slot", "row", "col"}:
            raise ValueError("Unknown command target")
        owner = refs[t["uid"]] if "uid" in t else 0
        return code, owner, t.get("slot", -1) + 1, t.get("row", -1) + 1, t.get("col", -1) + 1, 0
    if len(a) != 1:
        raise ValueError(f"Unknown parameters for {kind}")
    return code, 0, 0, 0, 0, 0


def encode(
    view: View, actions: list[Action], max_actions: int, *, preset: np.ndarray | None = None
) -> dict[str, np.ndarray]:
    """Project a fresh observation. A terminal result never becomes a policy input."""
    _check("actions", len(actions), max_actions)
    result = {key: np.zeros(shape, dtype=np.int32) for key, shape in TABLES.items()}
    result["scalars"] = np.full(len(SCALARS), -1, dtype=np.float32)
    result["context"] = np.zeros(len(CONTEXT), dtype=np.int32)
    result["actions"] = np.zeros((max_actions, 6), dtype=np.int16)
    result["action_mask"] = np.zeros(max_actions, dtype=np.int8)
    if view["done"]:
        result["scalars"][0] = view["round"]
        result["scalars"][-1] = 1
        result["context"][0] = symbol("result")
        return result

    obs = view["observation"]
    me = obs["self"]
    if preset is not None:
        result["preset"][: len(preset)] = preset
    command = me["command"] or {}
    history = obs["lastBattle"] or {}
    shop = me["shop"]
    offer = shop["offer"] or {}
    result["scalars"][:] = [
        _num(v)
        for v in (
            obs["round"],
            me["seat"],
            obs["seatCount"],
            me["lp"],
            me["funds"],
            me["pendingFunds"],
            me["itemIncome"],
            me["deployCap"],
            me["canArrange"],
            me["overflowWarning"],
            me["roundGained"],
            me["perfectStreak"],
            shop["level"],
            shop["frozen"],
            shop["freeRefreshes"],
            shop["refreshPrice"],
            shop["upgradePrice"],
            bool(offer),
            offer.get("picks"),
            offer.get("taken"),
            command.get("currentCost"),
            command.get("usesLeft"),
            command.get("cooldown"),
            command.get("usable"),
            history.get("round"),
            history.get("leaks"),
            history.get("perfect"),
            len(me["hand"]),
            len(me["temp"]),
            0,
        )
    ]
    result["context"][:] = [
        symbol(v)
        for v in (
            view["phase"],
            (obs["choice"] or {}).get("kind"),
            obs["modeId"],
            obs["map"],
            obs["boss"],
            me["strategy"],
            command.get("bandId"),
            command.get("effectId"),
            command.get("targetType"),
            command.get("type"),
            command.get("reason"),
            me["deployField"],
            offer.get("source"),
            (obs["choice"] or {}).get("family"),
            command.get("availType"),
            command.get("targetFilterType"),
        )
    ]
    refs, items, choices = _public_tables(result, obs, me, actions)
    if actions:
        result["actions"][: len(actions)] = [_action_row(a, refs, items, choices) for a in actions]
        result["action_mask"][: len(actions)] = 1
    return result
