"""Compact, branchable evaluation trials. No model execution when reopening a trace."""

from __future__ import annotations

import json
import secrets
import zlib
from collections import OrderedDict
from hashlib import sha256
from threading import Lock
from time import monotonic, perf_counter_ns

from .viewer_rules import ViewerError
from .viewer_runs import encode
from .viewer_trial import Trial


class Reference(Trial):
    """Same deterministic controller as an ordinary simulator run."""

    def __init__(self):
        self.extension = {"name": "平台默认策略", "kind": "reference", "control": "all"}
        super().__init__(self.extension)

    def start(self, players):
        self._started = monotonic()

    def choose(self, view, actions, frame, policy):
        count = len(self._times)
        self._status = {"step": frame["index"], "round": view["round"], "decisions": count}
        if self._halt():
            return None
        start = perf_counter_ns()
        action = policy.choose(view["observation"], view["phase"], actions)
        if view["phase"] == "band":
            frame["actor"] = "setup"
            return action
        if self._first is None:
            self._first = frame["index"]
        us = max(1, (perf_counter_ns() - start) // 1000)
        self._times.append(us)
        frame.update(actor="agent", agentIndex=count, decisionUs=us)
        return action


class PairShelf:
    """Keep checked events, never weights, adapter handles or per-step observations."""

    def __init__(self, capacity=256, budget=32 * 1024 * 1024):
        self.capacity, self.budget = capacity, budget
        self._lock = Lock()
        self._items = OrderedDict()
        self._size = 0

    def capture(self, state, checkpoint, rules):
        frames, trial = state["frames"], state["trial"]
        opening = frames[0]
        events = checkpoint["events"]
        # pickBondGroup can precede pickBand and belongs to the policy, not the setup.
        pick = next((f["nextAction"] for f in frames if f["phase"] == "band"), None)
        evidence = [events[0], state["band"], state["bandPool"], state["preferences"]]
        metadata = {k: state[k] for k in ("band", "bandPool", "preferences")}
        if "baseRuleVersion" in state:
            metadata["baseRuleVersion"] = state["baseRuleVersion"]
        if draw := state.get("openingDraw"):
            metadata["stored_draw"] = {k: v for k, v in draw.items() if k != "overridden"}
        if state.get("mapSelection"):
            metadata["map_origin"] = state["mapSelection"]
        if trial["kind"] != "reference":
            metadata["trial_origin"] = {
                k: trial[k] for k in ("name", "kind", "control", "decisions")
            }
            metadata["trial_origin"]["detail"] = "配对动作复演 · " + trial["detail"]
        blob = zlib.compress(encode([metadata, checkpoint]), 1)
        token = None
        if len(blob) <= self.budget and self.capacity:
            token = secrets.token_hex(16)
            with self._lock:
                self._items[token] = (rules.data_dir, blob)
                self._size += len(blob)
                while len(self._items) > self.capacity or self._size > self.budget:
                    _, (_, removed) = self._items.popitem(last=False)
                    self._size -= len(removed)
        score = frames[-1].get("result") if state["done"] else None
        return {
            **{
                k: state[k]
                for k in (
                    "engineVersion",
                    "ruleVersion",
                    "mode",
                    "seed",
                    "band",
                    "bandName",
                    "steps",
                    "done",
                    "trial",
                )
            },
            "map": opening["map"],
            "victory": state["victory"],
            "bandConfirmed": pick == ["pickBand", state["band"]],
            "bossEntered": any(
                f.get("boss_round") is not None
                and f["round"] == f["boss_round"]
                and f["nextAction"] == ["end"]
                for f in frames
            ),
            "opening": sha256(encode(evidence)).hexdigest(),
            "receipt": checkpoint["digest"],
            "replay": token,
            "result": score,
            "actions": [frame["nextAction"] for frame in frames[:-1]],
        }

    def reopen(self, viewer, token):
        with self._lock:
            row = self._items.get(token) if isinstance(token, str) else None
        if row is None:
            raise ViewerError("这局的回放缓存已过期。请用相同设置和种子重新配对。", 404)
        path, blob = row
        meta, checkpoint = json.loads(zlib.decompress(blob))
        with viewer._exclusive():
            if "baseRuleVersion" in meta:
                meta["selected_base"] = viewer.selected_rules(meta.pop("baseRuleVersion"))
            rules = viewer._context_for(path)
            sim = viewer._connect(rules, expected=checkpoint["engine_sha256"])
            events = sim._validate(checkpoint)
            reset = events[0]["request"]
            # _produce verifies every receipt before publishing even a truncated prefix.
            game = viewer._produce(
                rules,
                meta.pop("band"),
                reset["seed"],
                reset["mode"],
                meta.pop("bandPool"),
                meta.pop("preferences"),
                prefix=events,
                pinned_session=sim,
                lineage=checkpoint["digest"],
                **meta,
            )
            return {"id": game["id"], "steps": game["steps"]}
