"""A single opt-in, headless teaching job. Never runs scripts or paths received over HTTP."""

from __future__ import annotations

import hashlib
import logging
import math
import re
import secrets
import threading
from dataclasses import asdict, dataclass
from datetime import datetime
from functools import lru_cache
from itertools import islice
from pathlib import Path
from time import perf_counter

import numpy as np

from . import __version__
from .actions import ACTION_CODES, FIRST_BANDS
from .catalog import OpeningCatalog
from .encoding import OBSERVATION_VERSION, SCALARS
from .gym_env import WeishuEnv
from .policy import CoveragePolicy
from .rollout import POLICY, write_json
from .rules._bundle import fingerprint, is_digest, parse_json
from .session import DEFAULT_DATA_DIR
from .training_metrics import _SCAN, TrainingMonitor, TrainingWriter, _root, validate_run_id
from .viewer_adapter import FORMAT
from .viewer_portraits import _directory, _read
from .viewer_rules import ViewerError
from .viewer_trial import MAX_BYTES, WIDTH, Trial, candidate_features

_BATCH = 8
_TEACHING = "教学模仿 SGD"
_FIRST = 3_900_000_000
_END = 3_901_000_000
_REQUIRED = {"mode", "cycles", "seed"}
SCHEDULES = ("fixed", "linear", "cosine")


@lru_cache(maxsize=1)
def _default_catalog():
    return OpeningCatalog(DEFAULT_DATA_DIR)


def _title(mode):
    return (
        "极速模拟" if mode == "mode_single_funny" else "单人 " + mode.removeprefix("mode_single_")
    )


def _lesson_pool(catalog, mode, bands):
    if (
        not isinstance(mode, str)
        or not mode.startswith("mode_single_")
        or catalog.modes.get(mode, {}).get("type") != "SINGLE"
    ):
        raise ViewerError("请选择当前规则支持的单人难度。", 422)
    if (
        not isinstance(bands, list)
        or not 1 <= len(bands) <= len(catalog.rows)
        or any(not isinstance(key, str) or key not in catalog.rows for key in bands)
    ):
        raise ViewerError("请选择至少一个可用开局。", 422)
    try:
        return catalog.resolve(bands, mode)
    except ValueError as exc:
        raise ViewerError("开局重复或在当前难度不可用，请重新选择。", 422) from exc


@dataclass(frozen=True)
class Lesson:
    mode: str
    cycles: int
    seed: int
    learningRate: float = 0.05
    bands: tuple[str, ...] = FIRST_BANDS
    schedule: str = "fixed"
    endLearningRate: float | None = None
    decayUpdates: int | None = None

    @property
    def schedule_label(self) -> str:
        """Preserve distinct rates within the 64-character version label."""
        if self.schedule == "fixed":
            return f"fixed {self.learningRate}"
        end = self.endLearningRate or 0
        return f"{self.schedule} {self.learningRate}至{end} n{self.decayUpdates}"

    def rate_at(self, update: int) -> float:
        """One-based optimizer update. Empty minibatches and log rows never advance it."""
        if type(update) is not int or update < 1:
            raise ValueError("更新序号从 1 开始。")
        if self.schedule == "fixed" or update == 1:
            return self.learningRate
        if update >= self.decayUpdates:
            return self.endLearningRate
        t = (update - 1) / (self.decayUpdates - 1)
        weight = 1 - t if self.schedule == "linear" else (1 + math.cos(math.pi * t)) / 2
        return self.endLearningRate + (self.learningRate - self.endLearningRate) * weight

    @classmethod
    def parse(cls, body, *, catalog=None):
        if (
            not isinstance(body, dict)
            or body.keys()
            - {"bands", "learningRate", "schedule", "decayUpdates", "endLearningRate"}
            != _REQUIRED
            or type(body["cycles"]) is not int
            or not 1 <= body["cycles"] <= 6
            or type(body["seed"]) is not int
            or type(body.get("learningRate", 0.05)) not in (int, float)
            or not 0 < body.get("learningRate", 0.05) <= 0.1
            or body.get("schedule", "fixed") not in SCHEDULES
        ):
            raise ViewerError("请核对教学训练的难度、批次、学习率和保留种子范围。", 422)
        # Preserve the original request without bands. An explicit list always
        # has to pass in full, in order, against the actual loaded rules.
        bands = _lesson_pool(
            catalog or _default_catalog(), body["mode"], body.get("bands", list(FIRST_BANDS))
        )
        lesson = cls(**(body | {"bands": bands}))
        if lesson.schedule == "fixed":
            if lesson.endLearningRate is not None or lesson.decayUpdates is not None:
                raise ViewerError("固定学习率无需衰减参数。", 422)
        elif (
            type(lesson.endLearningRate) not in (int, float)
            or not 0 <= lesson.endLearningRate < lesson.learningRate
            or type(lesson.decayUpdates) is not int
            or not 2 <= lesson.decayUpdates <= 1_000_000
        ):
            raise ViewerError(
                "结束学习率须非负且低于初始值，结束更新序号应在 2 到 1000000 之间。", 422
            )
        if not _FIRST <= lesson.seed <= _END - lesson.total:
            raise ViewerError(f"起始种子应在 {_FIRST} 到 {_END - lesson.total} 之间。", 422)
        return lesson

    @property
    def total(self):
        return self.cycles * len(self.bands)


def _policy(name, weights, control="play"):
    return {
        "format": FORMAT,
        "name": name,
        "kind": "dense",
        "control": control,
        "layers": [{"weight": [weights.astype(np.float32).tolist()], "bias": [0]}],
    }


def starter():
    """The hand-written deployment scorer is also the lesson's explicitly disclosed prior."""
    weights = np.zeros(WIDTH, dtype=np.float32)
    for key, value in {
        "pickCard": 15,
        "pickReward": 15,
        "pickCommand": 15,
        "pickPersonalChoice": 15,
        "deploy": 12,
        "buy": 10,
        "levelUp": 9,
        "end": 8,
    }.items():
        weights[len(SCALARS) + ACTION_CODES[key] - 1] = value
    weights[-1] = -100
    return _policy("优先部署 · 手写评分", weights, control="all")


def _gradient(weights, x, target):
    # Stable softmax over the current legal menu only. No future result enters the features.
    logits = np.einsum("ij,j->i", x, weights)
    logits -= logits.max()
    probs = np.exp(logits)
    total = probs.sum()
    loss = float(np.log(total) - logits[target])
    probs /= total
    return loss, np.einsum("i,ij->j", probs, x) - x[target]


class Learner:
    def __init__(self, rate):
        self.weights = np.asarray(starter()["layers"][0]["weight"][0], dtype=np.float64)
        self.rate = rate
        self.steps = self.updates = self.completed = self.samples = 0
        self.count = 0
        self.loss = 0.0
        self.grad = np.zeros(WIDTH, dtype=np.float64)
        self.metrics = {}

    def observe(self, obs, index):
        loss, gradient = _gradient(self.weights, candidate_features(obs), index)
        self.grad += gradient
        self.loss += loss
        self.count += 1

    def update(self, lesson=None):
        if not self.count:
            return
        if lesson is not None:
            self.rate = lesson.rate_at(self.updates + 1)
        self.grad /= self.count
        self.metrics = {
            "loss": self.loss / self.count,
            "grad_norm": float(np.linalg.norm(self.grad)),
        }
        self.weights -= self.rate * self.grad
        self.samples += self.count
        self.updates += 1
        self.count = 0
        self.loss = 0.0
        self.grad.fill(0)

    def counters(self):
        return {
            **({"learning_rate": self.rate} if self.updates else {}),
            "episodes": self.completed,
            "samples": self.samples,
        }


def train(lesson: Lesson, root: Path, run_id: str, viewer, event, progress):
    """Use a fresh simulator, one shared scorer and one distinct seed per scheduled game."""
    learner = Learner(lesson.learningRate)
    rows = []
    folder = root / run_id
    difficulty = _title(lesson.mode)
    count = len(lesson.bands)
    # Identical difficulty, seed and number of games may still use different
    # ordered pools. Keep the full list in lesson.json, a compact tag in metrics.
    pool = fingerprint({"bands": list(lesson.bands)})[:12]
    with (
        WeishuEnv(
            executable=viewer.executable,
            data_dir=viewer.data_dir,
            mode=lesson.mode,
            allowed_bands=lesson.bands,
            rules_version=viewer._base.digest,
        ) as env,
        TrainingWriter(
            root,
            run_id,
            algorithm=_TEACHING,
            model=f"动作评分器 {difficulty} {count}种开局",
            versions={
                "rules": env.session.rules_version,
                "engine": env.session.engine_sha256,
                "code": __version__,
                "observation": str(OBSERVATION_VERSION),
                "model": "dense-59-deploy-prior-v1",
                "schedule": lesson.schedule_label,
                "data": f"{POLICY} {difficulty} {lesson.cycles}组 开局{pool} 种子{lesson.seed}",
            },
        ) as writer,
    ):
        write_json(
            folder / "lesson.json",
            {
                "schema": 1,
                **asdict(lesson),
                "batch": _BATCH,
                "teacher": POLICY,
                "initial": starter(),
                "plannedEpisodes": lesson.total,
            },
        )
        writer.log(
            0,
            learner.counters(),
            env_steps=0,
            message=f"开始教学训练。独立种子 {lesson.seed} 起，计划 {lesson.total} 局",
        )
        progress(0)
        for i in range(lesson.total):
            if event.is_set():
                writer.finish("stopped")
                return False
            band = lesson.bands[i % count]
            seed = lesson.seed + i
            teacher = CoveragePolicy(band)
            started = perf_counter()
            obs, _ = env.reset(seed=seed)
            while True:
                if event.is_set():
                    writer.finish("stopped")
                    return False
                phase = env.view["phase"]
                action = teacher.choose(env.view["observation"], phase, env.actions)
                index = env.action_index(action)
                sample = phase not in {"band", "bond", "info", "diy"} and len(env.actions) > 1
                next_obs, _, done, truncated, _ = env.step(index)
                if truncated:
                    raise RuntimeError("teaching episode exceeded its decision budget")
                learner.steps += 1
                if sample:
                    learner.observe(obs, index)
                obs = next_obs
                if learner.count == _BATCH or done:
                    learner.update(lesson)
                    if not done:
                        writer.log(
                            learner.updates,
                            learner.counters() | learner.metrics,
                            env_steps=learner.steps,
                        )
                if done:
                    break
            if env.view["result"]["players"][0]["bandId"] != band:
                raise RuntimeError("teaching opening differs from the completed game")
            learner.completed += 1
            rows.append(
                {
                    "band": band,
                    "seed": seed,
                    "decisions": env.steps,
                    "receipt": env.session.checkpoint(env.view)["digest"],
                    "updates": learner.updates,
                    "samples": learner.samples,
                }
            )
            metrics = (
                learner.counters()
                | learner.metrics
                | {"decisions_per_s": env.steps / max(1e-6, perf_counter() - started)}
            )
            name = viewer.catalog.rows[band]["name"].strip("“”")
            if not re.fullmatch(r"[\w .+()·「」\-]{1,40}", name):
                name = f"第 {1 + i % count} 个开局"
            writer.log(
                learner.updates,
                metrics,
                env_steps=learner.steps,
                message=f"第 {i + 1} 局 {name}，种子 {seed}，教师完成 {env.steps} 次决策",
            )
            progress(learner.completed)
        # Commit under the same lock as stop(), so an accepted cancellation can
        # never race publication of a completed artifact.
        if not progress(learner.completed, saving=True):
            writer.finish("stopped")
            return False
        if not learner.updates:
            raise RuntimeError("no eligible samples")
        writer.log(
            learner.updates,
            learner.counters() | learner.metrics,
            env_steps=learner.steps,
            status="saving",
            message="保存评分器与教学采样回执",
        )
        spec = _policy(f"教学 · {difficulty} · {count}种开局 · {run_id[-6:]}", learner.weights)
        Trial(spec)  # A job cannot publish a policy that the viewer cannot accept.
        write_json(folder / "agent.json", spec)
        write_json(
            folder / "receipts.json",
            {
                "schema": 1,
                "episodes": rows,
                "agentSha256": hashlib.sha256((folder / "agent.json").read_bytes()).hexdigest(),
            },
        )
    return True


def _artifact(path, label, required):
    raw = _read(path, MAX_BYTES)
    if raw:
        return raw
    if not required:
        # An absent optional file is fine. Never downgrade an unreadable,
        # linked, empty or oversized one to "no receipt supplied".
        try:
            path.lstat()
        except FileNotFoundError:
            return None
        except OSError:
            pass
    raise ViewerError(f"{label}缺失或无法安全读取，请检查实验文件。", 409)


def _verified(folder, run, digest, teaching):
    raw = _artifact(folder / "receipts.json", "训练回执", teaching)
    if raw is None:
        return False
    try:
        doc = parse_json(raw, "receipts")
    except ValueError as exc:
        raise ViewerError("训练回执无法解析，请检查实验文件。", 409) from exc
    if (
        type(doc.get("schema")) is not int
        or doc["schema"] != 1
        or not is_digest(doc.get("agentSha256"))
    ):
        raise ViewerError("训练回执的格式或权重摘要无效。", 409)
    if doc["agentSha256"] != digest:
        raise ViewerError("模型权重的 SHA-256 与训练回执不符，请核对原始文件。", 409)
    episodes = doc.get("episodes")
    if not isinstance(episodes, list) or not episodes or not run["points"] or run["pendingTail"]:
        raise ViewerError("训练回执或日志不完整，无法核对最后一次更新。", 409)
    decisions = samples = updates = 0
    for row in episodes:
        if (
            not isinstance(row, dict)
            or not is_digest(row.get("receipt"))
            or any(type(row.get(k)) is not int for k in ("decisions", "samples", "updates"))
            or row["decisions"] <= 0
            or not 0 <= row["updates"] - updates <= row["samples"] - samples <= row["decisions"]
        ):
            raise ViewerError("训练回执中的逐局记录无效。", 409)
        decisions += row["decisions"]
        samples, updates = row["samples"], row["updates"]
    last = run["points"][-1]
    if (
        not updates
        or updates != last["step"]
        or decisions != last["envSteps"]
        or samples != last["metrics"].get("samples")
        or len(episodes) != last["metrics"].get("episodes")
    ):
        raise ViewerError("训练回执的更新次数、决策数、样本数或局数与末条训练日志不符。", 409)
    return True


def _published_agent(folder, run, expected_sha256):
    if not _directory(folder):
        raise ViewerError("实验目录已移除或无法安全读取。", 409)
    teaching = run["algorithm"] == _TEACHING
    raw = _artifact(folder / "agent.json", "模型权重", teaching)
    if raw is None:
        return None
    # Hash and parse the same bytes even when the experiment is being replaced.
    digest = hashlib.sha256(raw).hexdigest()
    if expected_sha256 is not None and digest != expected_sha256:
        raise ViewerError("此实验的模型权重已变更，请刷新列表后重新选择。", 409)
    try:
        agent = parse_json(raw, "agent")
        if agent.get("kind") != "dense":
            raise ValueError
        info = Trial(agent).info()
    except (TypeError, ValueError, KeyError, OverflowError, RecursionError) as exc:
        raise ViewerError("模型文件不是可用的评分网络，请核对格式和权重。", 409) from exc
    rules = run["versions"].get("rules")
    return (
        raw,
        agent,
        {
            "id": run["id"],
            "name": info["name"],
            "control": info["control"],
            "sha256": digest,
            "verified": _verified(folder, run, digest, teaching),
            "update": run["points"][-1]["step"] if run["points"] else None,
            **({"ruleVersion": rules} if is_digest(rules) else {}),
        },
    )


def published(
    monitor: TrainingMonitor,
    requested=None,
    *,
    catalog=None,
    expected_sha256=None,
    errors=None,
    raw=False,
):
    """List completed policies, or return one validated policy as a dict or its exact bytes."""
    if expected_sha256 is not None and (requested is None or not is_digest(expected_sha256)):
        raise ViewerError("请提供实验标识和有效的模型 SHA-256 摘要。", 422)
    result = []
    for run in monitor.snapshot()["runs"]:
        if run["status"] != "completed" or (requested is not None and run["id"] != requested):
            continue
        try:
            validate_run_id(run["id"])
        except ValueError:
            continue
        folder = monitor.root / run["id"]
        try:
            artifact = _published_agent(folder, run, expected_sha256)
        except ViewerError as exc:
            if errors is not None:
                errors.append({"id": run["id"], "message": str(exc)})
            if requested is not None:
                raise
            continue
        if artifact is None:
            continue
        content, agent, model = artifact
        if requested is not None:
            return content if raw else agent
        # Suggest only a validated setup. An incompatible record can still
        # be used as a model, without applying its settings in another season.
        if run["algorithm"] == _TEACHING:
            try:
                plan = parse_json(_read(folder / "lesson.json", 64 * 1024), "lesson")
                bands = _lesson_pool(catalog or _default_catalog(), plan["mode"], plan["bands"])
                model.update(mode=plan["mode"], bands=list(bands))
            except (KeyError, TypeError, ValueError, OSError, RecursionError):
                pass
        result.append(model)
    if requested is not None:
        raise ViewerError("该实验暂无可用权重，或已不在最近实验列表中。", 404)
    return result


class Jobs:
    """One trusted job per full viewer. A browser cannot supply a command, path or process ID."""

    def __init__(self, monitor: TrainingMonitor):
        self.monitor = monitor
        self._lock = threading.Lock()
        self._job = None
        self._cancel = None
        self._worker = None
        self._closed = False

    def status(self):
        with self._lock:
            return self._job.copy() if self._job else None

    def start(self, body, viewer):
        lesson = Lesson.parse(body, catalog=getattr(viewer, "catalog", None))
        with self._lock:
            if self._closed:
                raise ViewerError("查看器正在关闭。", 503)
            if self._cancel is not None:
                raise ViewerError("本机已有教学作业运行中。", 409)
            root = self.monitor.root
            try:
                if _root(root) and len(list(islice(root.iterdir(), _SCAN))) == _SCAN:
                    raise ViewerError("当前目录已达到可见上限，请换用新的训练目录。", 409)
            except ViewerError:
                raise
            except (OSError, ValueError) as exc:
                raise ViewerError("训练目录不可用，请检查查看器启动位置。", 409) from exc
            run_id = "learn-" + datetime.now().strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(3)
            cancel = threading.Event()
            self._job = {
                "id": run_id,
                "phase": "starting",
                "completed": 0,
                "total": lesson.total,
                **asdict(lesson),
            }
            self._cancel = cancel
            # The browser can close at any time. The hosting server owns the worker.
            worker = threading.Thread(
                target=self._run,
                args=(lesson, run_id, viewer, cancel),
                daemon=False,
                name="weishu-teaching",
            )
            try:
                worker.start()
            except RuntimeError as exc:
                self._job = self._cancel = None
                raise ViewerError("无法启动教学作业，请检查系统资源。", 503) from exc
            self._worker = worker
            return self._job.copy()

    def close(self):
        """Stop at a decision boundary or finish an in-progress atomic publication."""
        with self._lock:
            self._closed = True
            if self._cancel is not None and self._job["phase"] != "saving":
                self._cancel.set()
                self._job["phase"] = "stopping"
            worker = self._worker
        # Interpreter shutdown tears down the simulator's I/O executor first.
        # Join here while the viewer and that executor are both still available.
        if worker is not None:
            worker.join()

    def _run(self, lesson, run_id, viewer, event):
        def progress(count, *, saving=False):
            with self._lock:
                active = not event.is_set()
                phase = "stopping" if not active else "saving" if saving else "running"
                self._job.update(completed=count, phase=phase)
            self.monitor.changed()
            return active

        try:
            done = train(lesson, self.monitor.root, run_id, viewer, event, progress)
            phase = "completed" if done else "stopped"
        except Exception:
            logging.getLogger(__name__).exception("教学训练失败")
            phase = "failed"
        finally:
            self.monitor.changed()
        with self._lock:
            self._job["phase"] = phase
            self._cancel = None

    def stop(self, body):
        with self._lock:
            if self._cancel is None or body != {"id": self._job["id"]}:
                raise ViewerError("该作业已结束，或由外部训练器管理。", 409)
            if self._job["phase"] == "saving":
                raise ViewerError("该作业已完成训练，正在保存权重。", 409)
            self._cancel.set()
            self._job["phase"] = "stopping"
            return self._job.copy()
