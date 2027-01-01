"""Small deterministic coverage policy for exercising a live offline environment.

It has no learned parameters and never receives the simulator seed or a future report.
The output is a regular legal action. Choices aim to exercise the pipeline, not win rate.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from typing import Any

from .actions import Action


@dataclass
class CoveragePolicy:
    opening: str
    last_round: int = -1
    steps_in_round: int = 0
    kind_counts: Counter = field(default_factory=Counter)

    def choose(self, observation: dict[str, Any], phase: str, actions: list[Action]) -> Action:
        if not actions:
            raise ValueError("No actions at a nonterminal decision")
        if phase == "band":
            requested = ["pickBand", self.opening]
            if requested not in actions:
                raise ValueError(f"本局不可选择指定的开局 {self.opening}")
            return requested
        if phase != "prep":
            return actions[0]
        round_id = observation["round"]
        if round_id != self.last_round:
            self.steps_in_round = 0
            self.kind_counts.clear()
            self.last_round = round_id
        self.steps_in_round += 1
        by_kind: dict[str, list[Action]] = {}
        for action in actions:
            by_kind.setdefault(action[0], []).append(action)
        result = self._prepare(observation["self"], by_kind)
        self.kind_counts[result[0]] += 1
        return result

    def _prepare(self, me: dict, choices: dict[str, list[Action]]) -> Action:
        # A pending pick may suppress the regular end-of-preparation action.
        for pick in ("pickCommand", "pickPersonalChoice", "pickReward", "pickCard"):
            if pick in choices:
                return choices[pick][0]
        if "end" not in choices:
            return next(iter(choices.values()))[0]
        end = choices["end"][0]
        if self.steps_in_round > 32:
            return end
        board = [p for p in me["board"] if p and p["kind"] == "chess"]
        hand = [p for p in me["hand"] if p and p["kind"] == "chess"]
        occupied = {(p["row"], p["col"]) for p in me["board"] if p}
        units = {p["uid"]: p for p in hand}
        free = [
            a for a in choices.get("deploy", ()) if a[1] in units and (a[2], a[3]) not in occupied
        ]
        if free and len(board) < me["deployCap"]:

            def placement(a: Action):
                p = units[a[1]]
                # Favour the exit side on the standard board, using only visible legal tiles.
                row = 9 if p["position"] == "melee" else 10
                return (
                    -int(p["golden"]),
                    -p["tier"],
                    abs(a[2] - row) + abs(a[3] - 3),
                    a[4] != "RIGHT",
                    a[1],
                    a[2],
                    a[3],
                )

            return min(free, key=placement)
        if choices.get("equip"):
            return choices["equip"][0]
        if "useCommand" in choices and not self.kind_counts["useCommand"]:
            return choices["useCommand"][0]
        shop = me["shop"]
        slots = shop["slots"]
        copies = Counter(p["id"] for p in board + hand if not p["golden"])
        owned = Counter(b for p in board for b in p["bonds"])
        units_for_sale = [a for a in choices.get("buy", ()) if slots[a[1]]["kind"] == "chess"]
        matches = [a for a in units_for_sale if copies[slots[a[1]]["id"]]]
        if matches:
            return max(matches, key=lambda a: copies[slots[a[1]]["id"]])
        if "levelUp" in choices and len(board) >= min(4, me["deployCap"]):
            return choices["levelUp"][0]
        if units_for_sale and len(board) + len(hand) < me["deployCap"]:

            def purchase(a: Action):
                item = slots[a[1]]
                return (item["tier"], sum(owned[b] for b in item["bonds"]), -item["price"])

            return max(units_for_sale, key=purchase)
        items = [a for a in choices.get("buy", ()) if slots[a[1]]["kind"] == "item"]
        if items and board and not any(p and p["kind"] == "item" for p in me["hand"]):
            return items[0]
        if (
            "refresh" in choices
            and self.kind_counts["refresh"] < 2
            and (shop["freeRefreshes"] or me["funds"] >= shop["refreshPrice"] + 2)
        ):
            return choices["refresh"][0]
        return end
