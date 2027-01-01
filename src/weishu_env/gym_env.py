"""Single-seat Gymnasium environment backed by a persistent simcore session."""

from __future__ import annotations

import math
from collections.abc import Callable, Collection
from copy import deepcopy
from pathlib import Path
from typing import ClassVar

import gymnasium as gym
import numpy as np
from gymnasium import spaces
from gymnasium.error import InvalidAction, ResetNeeded

from .actions import Action, View, legal_actions
from .catalog import OpeningCatalog
from .encoding import OBSERVATION_VERSION, encode, observation_space, preset_rows
from .rule_selector import _select_rules
from .session import DEFAULT_DATA_DIR, EngineRejected, Session, SessionError

RewardFn = Callable[[View, Action, View], float]


def terminal_outcome(before: View, action: Action, after: View) -> float:
    """A replaceable sparse reference objective. Truncation carries no loss label."""
    if not after["done"]:
        return 0.0
    return 1.0 if after["result"]["victory"] else -1.0


class CandidateSpace(spaces.Discrete):
    """Stable capacity with sampling restricted to the current legal prefix."""

    def __init__(self, capacity: int):
        super().__init__(capacity)
        self.available = 0

    def sample(self, mask=None, probability=None):
        if not self.available:
            raise ResetNeeded("No decision available. Call reset() first.")
        if mask is None and probability is None:
            return self.np_random.integers(self.available, dtype=self.dtype)
        if isinstance(mask, np.ndarray) and mask.dtype == np.bool_:
            mask = mask.astype(np.int8)
        if mask is not None and (not mask[: self.available].any() or mask[self.available :].any()):
            raise InvalidAction("Mask must allow a nonempty subset of current actions")
        if probability is not None and probability[self.available :].any():
            raise InvalidAction("Probability assigned to an unavailable action")
        return super().sample(mask=mask, probability=probability)


class WeishuEnv(gym.Env[dict[str, np.ndarray], int]):
    """Expose one decision at a time. Action indices expire on every transition.

    Treat view and actions as read-only diagnostic handles. Pass only the arrays from
    reset()/step() to a policy. Use one environment per independent rollout worker.
    """

    metadata: ClassVar = {"render_modes": []}

    def __init__(
        self,
        executable: str | Path | None = None,
        data_dir: str | Path | None = None,
        *,
        mode: str = "mode_single_20",
        players: list | None = None,
        allowed_bands: Collection[str] | None = None,
        rules_version: str | None = None,
        rules: str = "auto",
        versions_dir: str | Path | None = None,
        max_steps: int | None = 1024,
        max_actions: int = 4096,
        reward_fn: RewardFn = terminal_outcome,
        timeout: float = 30.0,
    ):
        super().__init__()
        if not isinstance(mode, str) or not mode.startswith("mode_single_"):
            raise ValueError("WeishuEnv supports single-player modes only")
        if players is not None and (
            not isinstance(players, list)
            or len(players) > 1
            or any(not isinstance(p, dict) for p in players)
        ):
            raise ValueError("Provide at most one player configuration")
        if max_steps is not None and (type(max_steps) is not int or max_steps <= 0):
            raise ValueError("max_steps must be a positive integer or None")
        if type(max_actions) is not int or max_actions < 1:
            raise ValueError("max_actions must be a positive integer")
        if not callable(reward_fn):
            raise TypeError("reward_fn must be callable")
        # Validate the whole request before converting it to a set. A partial
        # intersection with the native menu could hide disabled or duplicate entries.
        if rules != "auto" or (rules_version is not None and data_dir is None):
            data_dir, rules_version = _select_rules(
                rules, data_dir=data_dir, recorded=rules_version, versions_dir=versions_dir
            )
        pool = OpeningCatalog(data_dir or DEFAULT_DATA_DIR).resolve(allowed_bands, mode)
        self.mode = mode
        self.players = deepcopy(players)
        self.allowed_bands = None if allowed_bands is None else frozenset(pool)
        self.max_steps = max_steps
        self.max_actions = max_actions
        self.reward_fn = reward_fn
        self.action_space = CandidateSpace(max_actions)
        self.observation_space = observation_space(max_actions)
        self.session = Session(executable, data_dir, timeout=timeout, rules_version=rules_version)
        self.view: View | None = None
        self._preset = None
        self.actions: list[Action] = []
        self.steps = 0
        self._finished = True

    def _clear_candidates(self):
        self.actions = []
        self._finished = True
        self.action_space.available = 0

    def _receive(self, view: View):
        # If decoding fails, the native session has moved. Never reuse stale candidates.
        self.view = view
        self._clear_candidates()
        actions = legal_actions(view, allowed_bands=self.allowed_bands)
        obs = encode(view, actions, self.max_actions, preset=self._preset)
        self.actions = actions
        self.action_space.available = len(actions)
        self._finished = view["done"]
        info = {
            "phase": view["phase"],
            "round": view["round"],
            "seat": view.get("seat"),
            "action_count": len(actions),
            "observation_version": OBSERVATION_VERSION,
        }
        if self._finished:
            result = view["result"]
            info["outcome"] = {k: result[k] for k in ("victory", "roundsPassed", "reason")}
        return obs, info

    def reset(self, *, seed: int | None = None, options: dict | None = None):
        if options:
            raise ValueError("Configure mode, players and allowed_bands when constructing the env")
        if seed is not None and (type(seed) is not int or not 0 <= seed < 2**32):
            raise ValueError("simcore seed must be a uint32 integer")
        super().reset(seed=seed)
        engine_seed = seed if seed is not None else int(self.np_random.integers(2**32))
        self._clear_candidates()
        self.view = None
        self.steps = 0
        view = self.session.reset(mode=self.mode, seed=engine_seed, seats=1, players=self.players)
        self._preset = preset_rows(self.players[0] if self.players else {})
        return self._receive(view)

    def action_index(self, action: Action) -> int:
        """Find a raw menu or drag operation in the current candidate set."""
        try:
            return self.actions.index(action)
        except ValueError as exc:
            raise InvalidAction("Requested action is unavailable at this decision") from exc

    def action_masks(self) -> np.ndarray:
        """Boolean mask for external masked policies. Gym's observation mask uses int8."""
        mask = np.zeros(self.max_actions, dtype=bool)
        mask[: len(self.actions)] = True
        return mask

    def step(self, action: int):
        if self._finished:
            raise ResetNeeded("Call reset() before acting or after termination/truncation")
        if isinstance(action, (bool, np.bool_)) or not self.action_space.contains(action):
            raise InvalidAction("Action must be an index in the declared discrete space")
        index = int(action)
        if index >= len(self.actions):
            raise InvalidAction("Masked action was not sent to the engine")
        return self._advance(self.actions[index])

    def step_layout(self, layout: dict):
        """Optional planner entry point for an entire target board, outside Discrete."""
        if self._finished:
            raise ResetNeeded("No decision available")
        return self._advance(["layout", layout], layout=layout)

    def _advance(self, action: Action, *, layout: dict | None = None):
        before = self.view
        assert before is not None
        try:
            view = (
                self.session.step(before, action)
                if layout is None
                else self.session.step(before, layout=layout)
            )
        except EngineRejected:
            # A confirmed rejection leaves the prior decision live.
            raise
        except SessionError:
            # A missing receipt is different: even retrying the same action is unsafe.
            self._clear_candidates()
            self.view = None
            raise
        self.steps += 1
        obs, info = self._receive(view)
        terminated = view["done"]
        truncated = not terminated and self.max_steps is not None and self.steps >= self.max_steps
        if truncated:
            # Preserve the last real observation, including its mask, for bootstrapping.
            info["truncation"] = "step_limit"
        # Expose the next decision only after the reward was computed successfully.
        # The returned observation keeps its own candidate mask even on truncation.
        candidates = self.actions
        self._clear_candidates()
        reward = float(self.reward_fn(before, action, view))
        if not math.isfinite(reward):
            raise ValueError("Reward must be finite")
        if not (terminated or truncated):
            self.actions = candidates
            self.action_space.available = len(candidates)
            self._finished = False
        return obs, reward, terminated, truncated, info

    def close(self):
        self._clear_candidates()
        self.view = None
        self.session.close()
