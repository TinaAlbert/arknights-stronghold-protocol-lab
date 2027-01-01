"""Decode the acting seat's compact legal moves at a single decision."""

from __future__ import annotations

import json
from collections.abc import Collection, Iterator
from copy import deepcopy
from typing import Any

Action = list[Any]
View = dict[str, Any]
# IDs are part of the training schema. Append new actions, do not renumber old ones.
ACTION_NAMES = (
    "pickBondGroup",
    "infoReady",
    "pickBand",
    "skipBand",
    "pickDiy",
    "pickCard",
    "pickPersonalChoice",
    "pickCommand",
    "pickReward",
    "end",
    "buy",
    "freeze",
    "refresh",
    "levelUp",
    "useCommand",
    "sell",
    "destroy",
    "equip",
    "deploy",
    "move",
    "turn",
    "withdraw",
    "reorder",
)
ACTION_CODES = {name: i for i, name in enumerate(ACTION_NAMES, start=1)}
DIRECTION_CODES = {"UP": 1, "RIGHT": 2, "DOWN": 3, "LEFT": 4}
FIRST_BANDS = (
    "band_gain",
    "band_substitute",
    "band_bonus",
    "band_upgrade",
    "band_dance",
    "band_random",
)


def _movements(me: View) -> Iterator[Action]:
    """Use the actual per-piece bit sets, including visible temporary pieces."""
    board = {p["uid"]: (p["row"], p["col"]) for p in me["board"] if p}
    reserve = {p["uid"] for region in ("hand", "temp") for p in me[region] if p}
    directions = me["directions"]
    if set(directions) != DIRECTION_CODES.keys() or len(directions) != len(DIRECTION_CODES):
        raise ValueError(f"Unknown deployment directions: {directions!r}")
    for entry in me["moves"]:
        uid = entry["uid"]
        origin = board.get(uid)
        if origin is None and uid not in reserve:
            raise ValueError("Movement refers to a piece outside the public view")
        for tile, mask in zip(me["deployMap"], entry["mask"], strict=True):
            if not mask:
                continue
            if mask < 0 or mask >> len(directions):
                raise ValueError("Unrecognized direction bit")
            row, col = tile["row"], tile["col"]
            kind = "deploy" if origin is None else ("turn" if origin == (row, col) else "move")
            for bit, direction in enumerate(directions):
                if mask & (1 << bit):
                    yield [kind, uid, row, col, direction]
        if entry["withdraw"]:
            yield ["withdraw", uid]
        hand = entry["handMask"]
        if hand < 0 or hand >> len(me["hand"]):
            raise ValueError("Reorder target outside the public hand")
        while hand:
            bit = hand & -hand
            yield ["reorder", uid, bit.bit_length() - 1]
            hand ^= bit


def legal_actions(view: View, *, allowed_bands: Collection[str] | None = None) -> list[Action]:
    """All public single-step menu and position actions in reproducible order.

    Returned lists are independent of the input. A user's opening whitelist applies only
    during strategy selection. It must never restrict subsequent command drafts.
    """
    if view["done"]:
        return []
    menu = view["legal"]
    if view["phase"] == "band" and allowed_bands is not None:
        if isinstance(allowed_bands, str):
            raise TypeError("Pass a collection of strategy IDs, not a single string")
        menu = [a for a in menu if a[0] == "pickBand" and a[1] in allowed_bands]
        if not menu:
            raise ValueError("No allowed opening strategy is available")
    if not menu:
        raise ValueError("Engine returned an empty menu for an unfinished decision")
    # Semantic order ignores any upstream ordering of menu choices. JSON also handles
    # map targets and nested DIY selections, which are not Python-orderable.
    actions = sorted(deepcopy(menu), key=lambda a: json.dumps(a, sort_keys=True))
    me = view["observation"]["self"]
    if view["phase"] == "prep" and me.get("canArrange"):
        actions.extend(_movements(me))
    return actions
