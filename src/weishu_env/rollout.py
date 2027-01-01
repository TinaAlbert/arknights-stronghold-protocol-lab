"""Single-player reproducibility runs. One warm simulator per worker, no shared sessions."""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import platform
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from contextlib import nullcontext
from copy import deepcopy
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from time import perf_counter

import gymnasium
import numpy
from gymnasium.error import InvalidAction

from . import __version__
from .actions import FIRST_BANDS
from .catalog import OpeningCatalog
from .encoding import OBSERVATION_VERSION
from .exploration import EXPLORATION, PolicyFactory, is_custom_policy
from .gym_env import WeishuEnv
from .policy import CoveragePolicy
from .preferences import (
    PreferencePolicy,
    preference_players,
    preferences_digest,
    validate_preferences,
)
from .rule_selector import _select_rules, required_extensions
from .rules._bundle import is_digest
from .session import DEFAULT_EXECUTABLE, EXTENDED_EXECUTABLE, ReplayError, Session

POLICY = "coverage-v1"
BAND_NAMES = dict(
    zip(FIRST_BANDS, ("铃兰", "巫恋", "复奏", "缪尔赛思", "妮芙", "追随者们"), strict=True)
)


def compact(value) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path: Path, obj) -> None:
    staging = path.with_name(path.name + ".tmp")
    with staging.open("x", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False, allow_nan=False)
        f.write("\n")
    staging.replace(path)


def code_digest() -> str:
    root = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for p in sorted(root.rglob("*.py")):
        # Separate offline runners and presentation never participate in this collector.
        if p.parent == root and (
            p.stem.startswith(("viewer", "scene")) or p.stem in {"training_metrics", "model_play"}
        ):
            continue
        digest.update(p.relative_to(root).as_posix().encode())
        digest.update(hashlib.sha256(p.read_bytes()).digest())
    return digest.hexdigest()


@dataclass(frozen=True)
class RunConfig:
    mode: str = "mode_single_1"
    bands: tuple[str, ...] = FIRST_BANDS
    first_seed: int = 1
    seeds_per_band: int = 1
    workers: int = 1
    record: bool = False
    check_observations: bool = False
    max_steps: int = 1024
    max_actions: int = 4096
    cache_entries: int = 0
    players: list | None = None
    executable: Path = DEFAULT_EXECUTABLE
    data_dir: Path | None = None
    policy: str = POLICY
    preferences: dict | None = None
    preference_source: str = "api"
    rules: str = "auto"
    versions_dir: Path | None = None

    def preference_metadata(self) -> dict:
        if not self.preferences:
            return {}
        return {
            "preferences": self.preferences,
            "preference_source": self.preference_source,
            "preferences_sha256": preferences_digest(self.preferences),
        }

    def validate(self, *, factory: PolicyFactory | None = None) -> None:
        self.resolved(factory=factory)

    def resolved(self, *, factory: PolicyFactory | None = None) -> RunConfig:
        """Validate before creating output and keep the ordered pool as canonical rule IDs."""
        if factory is not None:
            if not isinstance(factory, PolicyFactory) or not (
                is_custom_policy(factory.policy_id) or factory.policy_id == EXPLORATION
            ):
                raise ValueError("请提供有效的采集策略工厂")
            if self.policy not in (POLICY, factory.policy_id):
                raise ValueError("采集策略和给定工厂不匹配")
        elif self.policy != POLICY:
            raise ValueError(f"未知采集策略 {self.policy}")
        if type(self.cache_entries) is not int or not 0 <= self.cache_entries <= 512:
            raise ValueError("缓存条数为 0 到 512 的整数")
        if not isinstance(self.mode, str) or not self.mode.startswith("mode_single_"):
            raise ValueError("批量采集只开放单人模式")
        if type(self.workers) is not int or not 1 <= self.workers <= 8:
            raise ValueError("workers 取 1 到 8")
        if (
            type(self.first_seed) is not int
            or type(self.seeds_per_band) is not int
            or not 0 <= self.first_seed < self.first_seed + self.seeds_per_band <= 2**32
        ):
            raise ValueError("要求至少一个种子且所有种子为 uint32")
        if any(type(n) is not int or n < 1 for n in (self.max_steps, self.max_actions)):
            raise ValueError("步数和动作数上限必须是正整数")
        if type(self.record) is not bool or type(self.check_observations) is not bool:
            raise ValueError("记录与观测检查开关必须是布尔值")
        if not isinstance(self.bands, (tuple, list)) or not self.bands:
            raise ValueError("请指定非空的有序开局列表")
        if self.players is not None and (
            not isinstance(self.players, list)
            or len(self.players) != 1
            or not isinstance(self.players[0], dict)
        ):
            raise ValueError("单人配置应为仅含一个席位对象的 JSON 数组")
        data_dir, digest = _select_rules(
            self.rules, data_dir=self.data_dir, recorded=None, versions_dir=self.versions_dir
        )
        bands = OpeningCatalog(data_dir).resolve(self.bands, self.mode)
        preferences = validate_preferences(self.preferences, data_dir)
        if preferences and (
            not isinstance(self.preference_source, str) or not self.preference_source.strip()
        ):
            raise ValueError("非空偏好必须标明配置来源")
        return replace(
            self,
            policy=factory.policy_id if factory is not None else POLICY,
            bands=bands,
            data_dir=data_dir,
            rules=digest,
            versions_dir=None,
            executable=(
                EXTENDED_EXECUTABLE
                if (self.cache_entries or required_extensions(data_dir))
                and Path(self.executable).resolve() == DEFAULT_EXECUTABLE.resolve()
                else self.executable
            ),
            preferences=preferences or None,
            players=preference_players(preferences, self.players),
        )


def _annotate(record, extra, policy_id):
    if (
        not isinstance(extra, dict)
        or not all(isinstance(key, str) for key in extra)
        or ("exploration" in extra and policy_id != EXPLORATION)
        or extra.keys() & (record.keys() | {"events_sha256", "battle_work", "policy_sha256"})
    ):
        raise ValueError("策略附加信息应为独立 JSON 字段，不能覆盖已有记录")
    record.update(extra)


def _episode(
    env: WeishuEnv,
    seed: int,
    band: str,
    boss_round: int,
    out: Path,
    cfg: RunConfig,
    job_index: int = 0,
    factory: PolicyFactory | None = None,
    policy_digest: str | None = None,
) -> tuple[dict, list[float]]:
    if factory is not None:
        policy = factory.build(band, job_index, deepcopy(cfg.preferences))
        if not callable(getattr(policy, "choose", None)):
            raise ValueError("策略工厂应返回带 choose 方法的对象")
    elif cfg.preferences:
        policy = PreferencePolicy(band, cfg.preferences)
    else:
        policy = CoveragePolicy(band)
    # Keep all branches, rules and opening variants of this seed together for splitting.
    group = f"simcore-seed-{seed}"
    latencies = []
    count = Counter()
    reached_boss = False
    before_boss = None
    candidates = 0
    total_reward = 0.0
    started = perf_counter()
    obs, info = env.reset(seed=seed)
    reset_ms = (perf_counter() - started) * 1000
    path = out / "events.jsonl.gz.part"
    with (
        gzip.open(path, "xt", encoding="utf-8", compresslevel=1) if cfg.record else nullcontext()
    ) as f:
        while True:
            if cfg.check_observations and not env.observation_space.contains(obs):
                raise ValueError(f"第 {env.steps} 步的观测超出声明范围")
            before = env.view
            me = before["observation"]["self"]
            if factory is None:
                chosen = policy.choose(before["observation"], before["phase"], env.actions)
            else:
                # Agents can sort and mutate their copies without corrupting the evidence.
                chosen = policy.choose(
                    deepcopy(before["observation"]), before["phase"], deepcopy(env.actions)
                )
            try:
                index = env.action_index(chosen)
            except InvalidAction as exc:
                raise ValueError("采集策略必须返回当前菜单中的一个完整动作") from exc
            action = env.actions[index]
            if factory is not None:
                # Python compares False and 0 as equal. The action protocol does not.
                if not isinstance(chosen, list) or json.dumps(chosen, sort_keys=True) != json.dumps(
                    action, sort_keys=True
                ):
                    raise ValueError("请按合法动作菜单中的原始类型返回动作")
                if before["phase"] == "band" and action != ["pickBand", band]:
                    raise ValueError("采集策略必须选用本局指定的开局")
            candidates = max(candidates, len(env.actions))
            if action == ["end"] and before["round"] == boss_round:
                reached_boss = True
                before_boss = {"lp": me["lp"], "bonds": me["bonds"]}
            count[action[0]] += 1
            t = perf_counter()
            obs, reward, terminated, truncated, info = env.step(index)
            elapsed_ms = (perf_counter() - t) * 1000
            latencies.append(elapsed_ms)
            total_reward += reward
            if f:
                # The next decision is stored once, as the following row. End with a boundary.
                row = {
                    "type": "decision",
                    "step": env.steps - 1,
                    "phase": before["phase"],
                    "observation": before["observation"],
                    "menu": before["legal"],
                    "seat": before["seat"],
                    "round": before["round"],
                    "action": action,
                    "action_index": index,
                    "reward": reward,
                    "terminated": terminated,
                    "truncated": truncated,
                    "step_ms": elapsed_ms,
                }
                if factory is not None:
                    _annotate(row, factory.annotations(policy, final=False), cfg.policy)
                f.write(compact(row) + "\n")
            if terminated or truncated:
                if cfg.check_observations and not env.observation_space.contains(obs):
                    raise ValueError("终止或截断边界超出观测范围")
                if f:
                    boundary = (
                        {"type": "terminal", "result": env.view["result"]}
                        if terminated
                        else {
                            "type": "truncated",
                            "phase": env.view["phase"],
                            "observation": env.view["observation"],
                            "menu": env.view["legal"],
                            "round": env.view["round"],
                            "seat": env.view["seat"],
                        }
                    )
                    f.write(compact(boundary) + "\n")
                break
    result = env.view.get("result") or {}
    player = result["players"][0] if terminated else {}
    if terminated and player["bandId"] != band:
        raise RuntimeError("开局与实际终局策略不一致")
    checkpoint = env.session.checkpoint(env.view)
    summary = {
        "schema": 1,
        "source": "offline_simulation",
        "battle": "detailed",
        "policy": cfg.policy,
        **cfg.preference_metadata(),
        "split_group": group,
        "seed": seed,
        "opening": band,
        "mode": cfg.mode,
        "rules_version": env.session.rules_version,
        "engine_sha256": env.session.engine_sha256,
        "observation_version": OBSERVATION_VERSION,
        "allowed_bands": list(cfg.bands),
        "receipt_digest": checkpoint["digest"],
        "reset_ms": reset_ms,
        "steps": env.steps,
        "action_counts": dict(count),
        "max_candidates": candidates,
        "last_round": env.view["round"],
        "boss_round": boss_round,
        "boss_entered": reached_boss,
        "before_boss": before_boss,
        "terminated": terminated,
        "truncated": truncated,
        "outcome": result.get("reason", info.get("truncation")),
        "victory": result.get("victory"),
        "stats": player.get("stats"),
        "total_reward": total_reward,
        "recorded": cfg.record,
    }
    if factory is not None:
        summary["policy_sha256"] = policy_digest
        _annotate(summary, factory.annotations(policy, final=True), cfg.policy)
    write_json(out / "checkpoint.json", checkpoint)
    summary["events_sha256"] = None
    if cfg.record:
        with path.open("rb") as raw:
            summary["events_sha256"] = hashlib.file_digest(raw, "sha256").hexdigest()
        path.rename(out / "events.jsonl.gz")
    write_json(out / "summary.json", summary)
    return summary, latencies


def _worker(
    config: RunConfig,
    folder: Path,
    jobs: list[tuple[int, int, str]],
    factory: PolicyFactory | None = None,
    policy_digest: str | None = None,
):
    if factory is not None and factory.fingerprint() != policy_digest:
        raise RuntimeError("工作进程的策略版本不匹配")
    outcomes = []
    times = []
    boss_round = read_json(config.data_dir / "season/config.json")["modes"][config.mode][
        "bossRound"
    ]
    with WeishuEnv(
        executable=config.executable,
        data_dir=config.data_dir,
        rules_version=config.rules,
        mode=config.mode,
        players=config.players,
        allowed_bands=config.bands,
        max_steps=config.max_steps,
        max_actions=config.max_actions,
    ) as env:
        if config.cache_entries:
            from .research import configure, readback

            configure(env.session, entries=config.cache_entries)
            stats = readback(env.session)
        for i, seed, band in jobs:
            out = folder / f"episode-{i:05d}"
            out.mkdir()
            try:
                summary, latencies = _episode(
                    env, seed, band, boss_round, out, config, i, factory, policy_digest
                )
                if config.cache_entries:
                    current = readback(env.session)
                    summary["battle_work"] = {
                        k: current[k] - stats[k]
                        for k in ("hits", "computed", "bypassed", "evictions", "elapsed_us")
                    }
                    stats = current
                    write_json(out / "summary.json", summary)
                else:
                    summary["battle_work"] = None
            except Exception as exc:
                write_json(
                    out / "failure.json",
                    {
                        "type": type(exc).__name__,
                        "message": str(exc),
                        "seed": seed,
                        "opening": band,
                    },
                )
                raise
            times.extend(latencies)
            outcomes.append(
                (
                    i,
                    {
                        k: summary[k]
                        for k in (
                            "seed",
                            "opening",
                            "steps",
                            "last_round",
                            "boss_entered",
                            "terminated",
                            "truncated",
                            "victory",
                            "outcome",
                            "max_candidates",
                            "receipt_digest",
                            "engine_sha256",
                            "rules_version",
                            "reset_ms",
                            "events_sha256",
                            "battle_work",
                        )
                    },
                )
            )
    return outcomes, times


def _percentile(values: list[float], fraction: float) -> float:
    return sorted(values)[max(0, math.ceil(len(values) * fraction) - 1)]


def run_batch(config: RunConfig, folder: Path, *, factory: PolicyFactory | None = None) -> dict:
    """Use a trusted in-process factory or the built-in coverage example.

    A batch without a final report is incomplete. Never overwrite earlier output.
    """
    config = config.resolved(factory=factory)
    policy_digest = factory.fingerprint() if factory is not None else None
    folder = folder.resolve()
    folder.mkdir(parents=True, exist_ok=False)
    jobs = [
        (i, config.first_seed + i // len(config.bands), config.bands[i % len(config.bands)])
        for i in range(len(config.bands) * config.seeds_per_band)
    ]
    width = min(config.workers, len(jobs))
    spec = asdict(config)
    for key in ("policy", "preferences", "preference_source"):
        spec.pop(key)  # Policy provenance belongs at the top level.
    spec.pop("versions_dir")
    spec["rules_version"] = spec.pop("rules")
    spec["executable"] = config.executable.name
    spec["data_dir"] = config.data_dir.name
    spec["players"] = "custom" if config.players is not None else "upstream_default"
    source_id = code_digest()
    manifest = {
        "schema": 1,
        "config": spec,
        "policy": config.policy,
        **({"policy_sha256": policy_digest} if factory is not None else {}),
        **config.preference_metadata(),
        "observation": OBSERVATION_VERSION,
        "created_utc": datetime.now(UTC).isoformat(),
        "package": __version__,
        "code_sha256": source_id,
        "python": platform.python_version(),
        "gymnasium": gymnasium.__version__,
        "numpy": numpy.__version__,
    }
    write_json(folder / "manifest.json", manifest)
    start = perf_counter()
    try:
        if width == 1:
            batches = [_worker(config, folder, jobs, factory, policy_digest)]
        else:
            with ProcessPoolExecutor(max_workers=width) as pool:
                pending = [
                    pool.submit(_worker, config, folder, jobs[i::width], factory, policy_digest)
                    for i in range(width)
                ]
                batches = [f.result() for f in pending]
        seconds = perf_counter() - start
        runs = [
            row | {"directory": f"episode-{i:05d}"}
            for i, row in sorted(pair for results, _ in batches for pair in results)
        ]
        versions = {(r["engine_sha256"], r["rules_version"]) for r in runs}
        if len(versions) != 1 or code_digest() != source_id:
            raise RuntimeError("采集过程中引擎、规则或环境代码变化，拒绝混合")
        if factory is not None and factory.fingerprint() != policy_digest:
            raise RuntimeError("采集过程中策略文件变化，拒绝混合")
        latencies = [x for _, times in batches for x in times]
        finished = sum(r["terminated"] for r in runs)
        report = {
            "episodes": len(runs),
            "terminated": finished,
            "truncated": len(runs) - finished,
            "boss_entries": sum(r["boss_entered"] for r in runs),
            "wins": sum(r["victory"] is True for r in runs),
            "decisions": len(latencies),
            "workers": width,
            "seconds": seconds,
            "decisions_per_s": len(latencies) / seconds,
            "complete_games_per_s": finished / seconds,
            "step_ms_mean": sum(latencies) / len(latencies),
            "step_ms_p95": _percentile(latencies, 0.95),
            "step_ms_max": max(latencies),
            "max_candidates": max(r["max_candidates"] for r in runs),
            "rules_version": runs[0]["rules_version"],
            "engine_sha256": runs[0]["engine_sha256"],
            "episodes_detail": runs,
        }
        if factory is not None:
            report.update(policy=config.policy, policy_sha256=policy_digest)
        if config.cache_entries:
            report["battle_work"] = {
                k: sum(r["battle_work"][k] for r in runs)
                for k in ("hits", "computed", "bypassed", "evictions", "elapsed_us")
            }
        write_json(folder / "report.json", report)
        return report
    except Exception as exc:
        write_json(folder / "failure.json", {"type": type(exc).__name__, "message": str(exc)})
        raise


def replay_engine(expected, explicit=None) -> Path:
    """Choose only a trusted installed binary. Never derive an executable path from a recording."""
    if not is_digest(expected):
        raise ReplayError("存档缺少有效的内核摘要")
    paths = (Path(explicit),) if explicit is not None else (DEFAULT_EXECUTABLE, EXTENDED_EXECUTABLE)
    for candidate in paths:
        if candidate.is_file():
            with candidate.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() == expected:
                    return candidate
    if explicit is not None:
        raise ReplayError(f"指定的内核与存档不匹配，需要 SHA-256 {expected}")
    raise ReplayError(
        f"当前普通版和研究版均与存档不符，需要 SHA-256 {expected}。"
        "请用 --engine 指定已核对的原版文件，或按 README.md 恢复对应内核。"
    )


def replay_one(
    checkpoint: Path, *, executable=None, data_dir=None, rules="auto", versions_dir=None
):
    checkpoint = Path(checkpoint)
    saved = read_json(checkpoint / "checkpoint.json" if checkpoint.is_dir() else checkpoint)
    if not isinstance(saved, dict):
        raise ReplayError("存档格式不符")
    selected = replay_engine(saved.get("engine_sha256"), executable)
    if not is_digest(saved.get("rules_version")):
        raise ReplayError("存档缺少有效的规则摘要")
    with Session(
        executable=selected,
        data_dir=data_dir,
        rules_version=saved["rules_version"],
        rules=rules,
        versions_dir=versions_dir,
    ) as sim:
        view = sim.restore(saved)
        return {
            "verified": True,
            "engine_sha256": sim.engine_sha256,
            "round": view["round"],
            "done": view["done"],
            "outcome": (view.get("result") or {}).get("reason"),
            "rules": sim.rules_version,
        }
