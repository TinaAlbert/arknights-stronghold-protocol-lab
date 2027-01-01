"""Live policy trials, separate from training records and verified model-game evidence."""

from __future__ import annotations

import json
import math
import re
import threading
from contextlib import contextmanager
from time import monotonic, perf_counter_ns

import numpy as np

from .actions import ACTION_CODES
from .encoding import SCALARS, encode, preset_rows
from .viewer_adapter import FORMAT, AdapterError, Link, valid_name
from .viewer_rules import ViewerError

WIDTH = len(SCALARS) + len(ACTION_CODES) + 6
MAX_BYTES = 256 * 1024
_COMMON = {"format", "kind", "name", "control"}
_TOKEN = re.compile("[a-f0-9]{32}")
_SETUP = {"band", "bond", "info", "diy"}


def _require(ok, message):
    if not ok:
        raise ViewerError(message, 422)


def _value(v):
    return type(v) in (int, float) and -10000 <= v <= 10000


def _network(spec):
    layers = spec.get("layers")
    _require(isinstance(layers, list) and 1 <= len(layers) <= 4, "评分网络需要 1 至 4 层。")
    result = []
    n = WIDTH
    for layer in layers:
        _require(
            isinstance(layer, dict) and layer.keys() == {"weight", "bias"}, "请核对网络层字段。"
        )
        w, b = layer["weight"], layer["bias"]
        _require(
            isinstance(w, list)
            and 1 <= len(w) <= 64
            and isinstance(b, list)
            and len(w) == len(b)
            and all(map(_value, b))
            and all(isinstance(r, list) and len(r) == n and all(map(_value, r)) for r in w),
            f"请核对权重和偏置，本层应接收 {n} 个特征，最多输出 64 个数。",
        )
        result.append((np.asarray(w, dtype=np.float32), np.asarray(b, dtype=np.float32)))
        n = len(w)
    _require(n == 1, "评分网络的最后一层须为每个候选输出一个分数。")
    return result


def candidate_features(obs):
    """Portable dense/1 feature order, also usable when fitting the same scorer offline."""
    rows = obs["actions"][obs["action_mask"].astype(bool)]
    n = len(rows)
    x = np.zeros((n, WIDTH), dtype=np.float32)
    x[:, : len(SCALARS)] = np.clip(obs["scalars"] / 100, -1, 1)
    x[np.arange(n), len(SCALARS) + rows[:, 0].astype(np.int64) - 1] = 1.0
    x[:, -6:-1] = np.clip(rows[:, 1:] / 100, -1, 1)
    # A legal deploy may swap a unit back into the hand. Include public occupancy
    # explicitly so even a tiny scorer can tell a swap from an empty deployment.
    board = obs["pieces"]
    for row, col in board[board[:, 0] == 2, 6:8]:
        x[
            (rows[:, 0] == ACTION_CODES["deploy"])
            & (rows[:, 3] == row + 1)
            & (rows[:, 4] == col + 1),
            -1,
        ] = 1
    return x


def _apply(layers, obs):
    features = candidate_features(obs)
    # A wide layer must not allocate a full action-count × 2048 temporary
    # tensor for a large legal menu. Keep each hidden array within 4 MiB.
    rows = (1024 * 1024) // max(len(b) for _, b in layers)
    scores = np.empty(len(features), dtype=np.float32)
    with np.errstate(over="ignore", invalid="ignore"):
        for start in range(0, len(features), rows):
            x = features[start : start + rows]
            for i, (w, b) in enumerate(layers):
                x = x @ w.T
                x += b
                if not np.isfinite(x).all():
                    raise AdapterError("评分网络输出了无效分数。")
                if i < len(layers) - 1:
                    np.maximum(x, 0, out=x)
            scores[start : start + rows] = x[:, 0]
    return int(scores.argmax())


def _canonical(action):
    return json.dumps(action, allow_nan=False, sort_keys=True, separators=(",", ":"))


def _check_action(a):
    if not isinstance(a, list) or not a or not isinstance(a[0], str) or a[0] not in ACTION_CODES:
        return False
    if a[0] in ("pickBand", "skipBand"):
        return False

    def valid(v, depth=0):
        if depth > 4:
            return False
        if type(v) is int:
            return abs(v) < 2**53
        if isinstance(v, str):
            return valid_name(v)
        if isinstance(v, list):
            return len(v) <= 16 and all(valid(e, depth + 1) for e in v)
        if isinstance(v, dict):
            return len(v) <= 12 and all(valid_name(k) and valid(e, depth + 1) for k, e in v.items())
        return v is None or (isinstance(v, bool) and depth >= 2)

    return valid(a)


class Trial:
    """One bounded, cancellable test. No implicit fallback or forced invalid action."""

    extension = None

    def prepare(self, sim, *, mode, seed, mapped, players, standard, band, pool):
        """An embedded application can bind its own controller before the first observation."""

    def __init__(self, spec, *, weights=None):
        _require(
            isinstance(spec, dict) and (spec.get("format") == FORMAT or spec == self.extension),
            "请选择 weishu-agent/1 模型 JSON。",
        )
        self.name, self.kind = spec.get("name"), spec.get("kind")
        _require(valid_name(self.name), "模型名应为 1 至 48 个可显示字符。")
        self.control = spec.get("control", "play")
        _require(self.control in ("play", "all"), "请选择局内或全局接管。")
        self.sequence = self.link = self.network = self.preset = self.planner = None
        if self.kind == "sequence":
            actions = spec.get("actions")
            _require(
                spec.keys() <= _COMMON | {"actions"}
                and isinstance(actions, list)
                and 1 <= len(actions) <= 1024,
                "请提供 1 至 1024 个操作，开局策略由赛前设置指定。",
            )
            for i, action in enumerate(actions):
                _require(
                    _check_action(action), f"第 {i + 1} 个操作格式错误，选开局由赛前设置处理。"
                )
            self.sequence = actions
        elif self.kind == "dense" and weights is not None and "weights" in spec:
            self.network = weights.get(spec)
        elif self.kind == "dense":
            _require(spec.keys() <= _COMMON | {"layers"}, "评分网络含未知字段。")
            self.network = _network(spec)
        elif spec == self.extension:
            # Bound privately by Viewer only after checking the actual rules and setup.
            pass
        elif self.kind == "adapter":
            _require(spec.keys() == _COMMON | {"id"}, "本地适配器文件字段不完整或有多余字段。")
            self.link = Link(spec)
            try:
                self.link.check()
            except AdapterError as exc:
                raise ViewerError(str(exc), 422) from exc
        else:
            raise ViewerError("不支持该模型类型，可导入操作序列、评分网络或本地适配器。", 422)
        self._times = []
        self._cancel = threading.Event()
        self._status = {"step": 0, "round": 0, "decisions": 0}
        self._started = None
        self._first = None
        self.reason = ""
        self.detail = ""

    def info(self):
        return {
            "name": self.name,
            "kind": self.kind,
            "control": self.control,
            "length": len(self.sequence) if self.sequence else None,
        }

    def status(self):
        return dict(self._status) | ({"search": self.planner.stats()} if self.planner else {})

    def cancel(self):
        self._cancel.set()

    def start(self, players):
        self._started = monotonic()
        _require(
            not self.extension or self.kind != self.extension["kind"] or self.planner is not None,
            "请先连接控制器。",
        )
        try:
            if self.link:
                self.link.start(players)
            elif self.network:
                self.preset = preset_rows(players[0] if players else {})
        except (ValueError, TypeError, KeyError) as exc:
            raise ViewerError(
                str(exc) if isinstance(exc, AdapterError) else "无法编码赛前预设。", 422
            ) from exc

    def close(self):
        self.planner = None
        if self.link:
            self.link.close()

    def stop(self, reason, detail):
        self.reason, self.detail = reason, detail

    def _halt(self):
        if self._cancel.is_set():
            self.stop("cancelled", "已手动停止。")
        elif monotonic() - self._started >= 180:
            self.stop("timeout", "本次试跑已达 180 秒。")
        return bool(self.reason)

    def choose(self, view, actions, frame, policy):
        step, count = frame["index"], len(self._times)
        self._status = {"step": step, "round": view["round"], "decisions": count}
        if self._halt():
            return None
        phase = view["phase"]
        if phase == "band" and self.planner:
            answer = self.planner.decide(view, actions, frame)
            frame["actor"] = "setup"
            return actions[answer]
        if phase == "band" or (self.control == "play" and phase in _SETUP and self._first is None):
            frame["actor"] = "setup"
            return policy.choose(view["observation"], phase, actions)
        if self._first is None:
            self._first = step
        begin = perf_counter_ns()
        if self.sequence is not None:
            if count == len(self.sequence):
                self.stop("sequence_end", "操作序列已用完。")
                return None
            expected = self.sequence[count]
            answer = next(
                (
                    i
                    for i, a in enumerate(actions)
                    if a == expected and _canonical(a) == _canonical(expected)
                ),
                None,
            )
            if answer is None:
                self.stop("unavailable", f"序列第 {count + 1} 项在当前局面不可用。")
                frame["rejectedAction"] = expected
                return None
        else:
            try:
                if self.planner:
                    answer = self.planner.decide(view, actions, frame)
                elif self.link:
                    answer = self.link.decide(view, actions)
                else:
                    obs = encode(view, actions, len(actions), preset=self.preset)
                    answer = _apply(self.network, obs)
            except AdapterError as exc:
                self.stop("error", str(exc))
                return None
            except (ValueError, KeyError, IndexError, TypeError, OverflowError):
                self.stop("error", "当前观测无法按模型协议编码。")
                return None
        if self._halt():
            return None
        us = max(1, (perf_counter_ns() - begin) // 1000)
        self._times.append(us)
        frame.update(actor="agent", agentIndex=count, candidateIndex=answer, decisionUs=us)
        return actions[answer]

    def summary(self, done):
        count = len(self._times)
        left = len(self.sequence) - count if self.sequence else 0
        if done:
            self.reason = "complete"
            self.detail = f"已结算，另有 {left} 项未执行。" if left else "已正常结算。"
        return self.info() | {
            **({"search": self.planner.stats()} if self.planner else {}),
            "decisions": count,
            "firstStep": self._first,
            "reason": self.reason,
            "detail": self.detail,
            "meanMs": round(sum(self._times) / count / 1000, 3) if count else None,
            "p95Ms": round(sorted(self._times)[math.ceil(0.95 * count) - 1] / 1000, 3)
            if count
            else None,
        }


def archived_trial(meta, *, extension=None):
    """Only descriptive provenance. Restoring a comparison never reconnects an adapter."""
    item = meta.get("trial_origin")
    if item is None and meta.get("parent_source") != "trial":
        return None
    if (
        not isinstance(item, dict)
        or item.keys() != {"name", "kind", "control", "decisions"}
        or not valid_name(item["name"])
        or (
            item["kind"] not in ("sequence", "adapter", "dense")
            and (not extension or any(item[k] != extension[k] for k in ("kind", "name", "control")))
        )
        or item["control"] not in ("play", "all")
        or type(item["decisions"]) is not int
        or not 0 <= item["decisions"] <= 1024
        or "model_origin" in meta
    ):
        raise ValueError("对照中的试跑来源无效")
    return dict(item) | {"detail": "已存对照"}


class TrialSlot:
    """Per-viewer reservation. A different browser tab cannot cancel an unrelated game."""

    def __init__(self):
        self._lock = threading.Lock()
        self._active = None

    @contextmanager
    def reserve(self, token, trial):
        if not isinstance(token, str) or not _TOKEN.fullmatch(token):
            raise ViewerError("请重新开始一次试跑。")
        with self._lock:
            if self._active is not None:
                raise ViewerError("已有试跑进行中。", 409)
            self._active = (token, trial)
        try:
            yield
        finally:
            with self._lock:
                self._active = None
            trial.close()

    def status(self, token, cancel=False):
        with self._lock:
            if not self._active or self._active[0] != token:
                return {"active": False}
            trial = self._active[1]
            if cancel:
                trial.cancel()
            return {"active": True, **trial.status()}
