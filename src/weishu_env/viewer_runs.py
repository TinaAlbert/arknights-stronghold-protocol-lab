"""Local, read-only scene snapshots and counterfactual rollouts for the viewer."""

from __future__ import annotations

import json
import secrets
import sqlite3
import zlib
from collections import OrderedDict
from contextlib import closing, contextmanager
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from threading import Lock

from . import model_play, viewer_models
from .actions import legal_actions
from .policy import CoveragePolicy
from .preferences import PreferencePolicy, preference_players, preferences_digest
from .rollout import read_json, replay_engine
from .rule_selector import list_rule_versions, resolve_rules
from .rules._bundle import SEASON, is_digest
from .session import DEFAULT_DATA_DIR, DEFAULT_EXECUTABLE, ReplayError, Session, SessionError
from .viewer_archive import replay_metadata, write_branch
from .viewer_maps import matches_selection, select_map, terrain_parameters, validate_map
from .viewer_rules import (
    RuleContext,
    ViewerError,
    derive,
    invalid_input,
    opening_draw,
    preview,
    saved_version,
    validate_draw,
)
from .viewer_trial import Trial, archived_trial

DEFAULT_BAND = "band_bonus"
DEFAULT_MODE = "mode_single_1"
MAX_STEPS = 1024
HISTORY = 8
_OMITTED = object()


def encode(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def _canonical(action: list) -> str:
    # Comparing lists in Python alone would accept true in place of 1.
    return json.dumps(action, allow_nan=False, sort_keys=True, separators=(",", ":"))


def _settings(rules, band, mode, pool, preferences, draw):
    """Only a new, explicit draw can replace the fixed opening of an ordinary run."""
    if draw is _OMITTED:
        fixed = DEFAULT_BAND if band is _OMITTED else band
        return (*rules.settings(fixed, mode, pool, preferences), None)
    validate_draw(draw, pool)
    placeholder = pool[0] if band is _OMITTED else band
    # Resolve aliases, duplicates, disabled modes and custom IDs before drawing.
    _, allowed, pref = rules.settings(placeholder, mode, pool, preferences)
    origin = opening_draw(allowed, draw["seed"])
    return origin["band"], allowed, pref, origin


@dataclass(frozen=True)
class Episode:
    state: dict
    checkpoint: dict
    views: list[bytes]
    root_id: str
    root_digest: str
    rules: RuleContext

    def at(self, index: int) -> dict:
        if type(index) is not int or not 0 <= index < len(self.views):
            raise ViewerError("步骤超出本局范围。")
        return json.loads(self.views[index])

    def prefix(self, index: int) -> list[dict]:
        """Keep clone/reseed events but count only player decisions on the slider."""
        count = 0
        events = self.checkpoint["events"]
        for pos, event in enumerate(events):
            if event["request"]["op"] == "step":
                if count == index:
                    return events[:pos]
                count += 1
        return events

    def pack(self) -> bytes:
        """Private cache only. Views are already single-line JSON, not executable objects."""
        header = encode([self.state, self.checkpoint, self.root_digest])
        return zlib.compress(b"\n".join((header, *self.views)), level=1)

    @classmethod
    def unpack(cls, blob: bytes, root: str, rules: RuleContext) -> Episode:
        header, *views = zlib.decompress(blob).split(b"\n")
        state, checkpoint, digest = json.loads(header)
        if len(views) != state["steps"] + 1 or rules.digest != state["ruleVersion"]:
            raise ValueError("cache metadata mismatch")
        return cls(state, checkpoint, views, root, digest, rules)


def _recorded_action(request: dict) -> list:
    if "layout" in request:
        return ["layout", request["layout"]]
    return request["action"]


def _check_continuation(record: dict, events: list[dict], band: str) -> None:
    """The last clone follows the exact prefix and precedes the policy suffix."""
    fork = next(
        (i for i in reversed(range(len(events))) if events[i]["request"]["op"] == "clone"),
        None,
    )
    if (
        fork is None
        or not isinstance(record, dict)
        or record.keys() != {"parent", "index", "seed", "prefix"}
        or not is_digest(record["parent"])
        or type(record["index"]) is not int
        or type(record["seed"]) is not int
        or events[fork]["request"] != {"op": "clone", "seed": record["seed"]}
        or sum(e["request"]["op"] == "step" for e in events[:fork]) != record["index"]
        or sha256(encode(events[:fork])).hexdigest() != record["prefix"]
        or not any(e["request"].get("action") == ["pickBand", band] for e in events)
    ):
        raise ReplayError("续演起点、种子或开局与检查点不符。")


def _policy_step(policy: CoveragePolicy, view: dict, actions: list, forced: list | None) -> list:
    """Advance the same deterministic policy state, accounting for actual prefix decisions."""
    planned = policy.choose(view["observation"], view["phase"], actions)
    if forced is None:
        return planned
    if view["phase"] == "prep" and planned[0] != forced[0]:
        policy.kind_counts[planned[0]] -= 1
        policy.kind_counts[forced[0]] += 1
    return forced


class Viewer:
    """Serialize simulator writes while leaving all previously committed scenes readable."""

    def __init__(
        self,
        executable: Path | None = None,
        data_dir: Path = DEFAULT_DATA_DIR,
        players: list | None = None,
    ):
        self.executable = executable
        self.data_dir = Path(data_dir).resolve()
        self.players = players
        self.model_games: Path | None = None
        self._session: Session | None = None
        self._requested_executable: Path | None = None
        self._closed = False
        self._writer = Lock()
        self._lock = Lock()
        self._episodes: OrderedDict[str, Episode] = OrderedDict()
        # Hot nodes and retained trees have independent limits. Reading an older node
        # must not change the current episode or evict a different comparison.
        self._roots: OrderedDict[str, RuleContext] = OrderedDict()
        self._cold: sqlite3.Connection | None = None
        self._base = RuleContext(self.data_dir)
        self.catalog = self._base.catalog
        self._options = self._base.player_options() | {"modes": self._base.modes}
        if players is not None and (
            not isinstance(players, list) or len(players) != 1 or not isinstance(players[0], dict)
        ):
            raise ViewerError("单人配置应为仅含一个席位对象的 JSON 数组。")

    def close(self):
        with self._writer:
            self._closed = True
            try:
                self._disconnect()
            finally:
                with self._lock:
                    self._episodes.clear()
                    self._roots.clear()
                    if self._cold is not None:
                        self._cold.close()
                        self._cold = None

    def _disconnect(self):
        if self._session is not None:
            self._session.close()
            self._session = None

    @contextmanager
    def _exclusive(self):
        if not self._writer.acquire(blocking=False):
            raise ViewerError("正在推演或保存，请稍后重试。", 409)
        try:
            if self._closed:
                raise ViewerError("查看器已停止。", 503)
            yield
        except SessionError:
            self._disconnect()
            raise
        finally:
            self._writer.release()

    def player_options(self) -> dict:
        return self._options

    def rule_versions(self) -> dict:
        """Advertise only verified local identities. Never send filesystem paths."""
        rows = list_rule_versions()
        if not any(r["rules_version"] == self._base.digest for r in rows):
            rows.append(
                {
                    "selector": self._base.digest,
                    "name": "启动时指定",
                    "rules_version": self._base.digest,
                    "season": SEASON,
                    "source": "startup",
                    "latest": False,
                    "required_extensions": [],
                }
            )
        return {"default": self._base.digest, "versions": rows}

    def selected_rules(self, ruleVersion=_OMITTED) -> RuleContext:
        if ruleVersion is _OMITTED or ruleVersion == self._base.digest:
            return self._base
        if not is_digest(ruleVersion):
            raise ViewerError("请从本机规则列表选择已核验的版本。", 422)
        try:
            directory = resolve_rules(ruleVersion)
            context = self._context_for(directory)
            if context.digest != ruleVersion:
                raise ValueError("规则已变化")
            return context
        except (OSError, ValueError, KeyError) as exc:
            raise ViewerError("该规则包不可用或已更改，请刷新后重新选择。", 409) from exc

    def setup_state(self) -> dict:
        """Project the default settings without launching the engine or creating a root."""
        rules = self._base
        band, pool, preferences, _ = _settings(rules, _OMITTED, DEFAULT_MODE, None, None, _OMITTED)
        return {
            "band": band,
            "bandName": rules.catalog.rows[band]["name"],
            "seed": 1,
            "mode": DEFAULT_MODE,
            "bandPool": pool,
            "bands": rules.catalog.entries(DEFAULT_MODE),
            "operatorBook": rules.operator_book,
            "modes": rules.modes,
            "preferences": preferences,
            "customRules": False,
            "customPatch": None,
            "ruleVersion": rules.digest,
            "source": "setup",
            "id": None,
            "steps": 0,
            "frames": [],
            "branch": None,
            "allowStartupProfile": True,
        }

    def _context_for(self, data_dir: Path) -> RuleContext:
        if data_dir == self.data_dir:
            return self._base
        with self._lock:
            for rules in self._roots.values():
                if rules.data_dir == data_dir:
                    return rules
        return RuleContext(data_dir)

    def _connect(self, rules: RuleContext, *, expected=None) -> Session:
        # Only one process is resident, even after editing many rule versions.
        if (
            expected is not None
            and self._session is not None
            and self._session.engine_sha256 == expected
            and self._session.data_dir == rules.data_dir
        ):
            return self._session
        selected = (
            replay_engine(expected, self.executable)
            if expected is not None
            else self.executable or DEFAULT_EXECUTABLE
        )
        if self._session is not None and (
            self._session.data_dir != rules.data_dir or self._requested_executable != selected
        ):
            self._disconnect()
        if self._session is None:
            self._session = Session(selected, rules.data_dir, rules_version=rules.digest)
            self._requested_executable = selected
        return self._session

    def _spill(self) -> sqlite3.Connection:
        """Use a private automatically deleted temporary database under self._lock."""
        if self._cold is None:
            # Empty filename requests a disk-backed SQLite temp file, not :memory:.
            db = sqlite3.connect("", check_same_thread=False)
            try:
                db.execute("PRAGMA auto_vacuum=FULL")
                db.execute(
                    "CREATE TABLE nodes(id TEXT PRIMARY KEY, root TEXT NOT NULL, data BLOB NOT NULL)"
                )
                db.execute("CREATE INDEX by_root ON nodes(root)")
            except Exception:
                db.close()
                raise
            self._cold = db
        return self._cold

    def _publish(self, *episodes: Episode):
        """Publish a run or restored pair atomically, including any required spill."""
        with self._lock:
            roots = self._roots.copy()
            hot = self._episodes.copy()
            for episode in episodes:
                roots[episode.root_id] = episode.rules
                roots.move_to_end(episode.root_id)
                hot[episode.state["id"]] = episode
            while len(roots) > HISTORY:
                roots.popitem(last=False)
            expired = self._roots.keys() - roots.keys()
            for key, entry in list(hot.items()):
                if entry.root_id in expired:
                    del hot[key]
            try:
                if len(hot) > HISTORY or (expired and self._cold is not None):
                    with self._spill() as db:
                        db.executemany("DELETE FROM nodes WHERE root=?", ((r,) for r in expired))
                        while len(hot) > HISTORY:
                            key, entry = hot.popitem(last=False)
                            db.execute(
                                "INSERT INTO nodes VALUES(?,?,?)",
                                (key, entry.root_id, entry.pack()),
                            )
            except (sqlite3.Error, OSError, ValueError, zlib.error) as exc:
                raise ViewerError(
                    "分支缓存写入失败，请检查临时磁盘空间。已保留原局。", 507
                ) from exc
            self._roots, self._episodes = roots, hot

    def get(self, episode_id: str | None = None) -> Episode:
        with self._lock:
            if episode_id is None and self._episodes:
                return next(reversed(self._episodes.values()))
            if isinstance(episode_id, str):
                if episode_id in self._episodes:
                    return self._episodes[episode_id]
                if self._cold is not None and len(episode_id) == 16 and episode_id.isascii():
                    try:
                        row = self._cold.execute(
                            "SELECT root,data FROM nodes WHERE id=?", (episode_id,)
                        ).fetchone()
                        if row:
                            root, blob = row
                            episode = Episode.unpack(blob, root, self._roots[root])
                            if episode.state["id"] != episode_id:
                                raise ValueError("cache ID mismatch")
                            return episode
                    except (sqlite3.Error, zlib.error, KeyError, ValueError, TypeError) as exc:
                        raise ViewerError("该分支缓存已损坏，请重新载入。", 409) from exc
            raise ViewerError("找不到这局记录，可能已被移出缓存。请重新载入。", 404)

    def touch_root(self, episode_id: str) -> None:
        """Protect the source tree when publishing a replay, if it is still cached."""
        try:
            root = self.get(episode_id).root_id
        except ViewerError as exc:
            if exc.status == 404:
                return
            raise
        with self._lock:
            if root in self._roots:
                self._roots.move_to_end(root)

    def actions(self, index: int, episode_id: str | None = None) -> dict:
        episode = self.get(episode_id)
        view = episode.at(index)
        selected = episode.state["frames"][index]["nextAction"]
        return {
            "id": episode.state["id"],
            "index": index,
            "actions": [
                {
                    "action": a,
                    "label": episode.rules.projector.action_label(a, view),
                    "kind": a[0],
                    "selected": a == selected,
                }
                for a in legal_actions(view, allowed_bands=episode.state["bandPool"])
            ],
        }

    def run(
        self,
        band=_OMITTED,
        seed: int = 1,
        mode: str = DEFAULT_MODE,
        *,
        bandPool: list | None = None,
        preferences: dict | None = None,
        ruleVersion=_OMITTED,
        openingDraw=_OMITTED,
        mapId: str | None = None,
        mapPool: list[str] | None = None,
        trial: Trial | None = None,
        validate_episode=None,
        collect=None,
    ) -> dict:
        with self._exclusive():
            base = self.selected_rules(ruleVersion)
            return self._produce(
                base,
                band,
                seed,
                mode,
                bandPool,
                preferences,
                selected_base=base,
                draw_request=openingDraw,
                map_id=mapId,
                map_pool=mapPool,
                trial=trial,
                collect=collect,
                validate_episode=validate_episode,
            )

    def run_custom(
        self,
        patch: dict,
        band=_OMITTED,
        seed: int = 1,
        mode: str = DEFAULT_MODE,
        *,
        bandPool: list | None = None,
        preferences: dict | None = None,
        ruleVersion=_OMITTED,
        openingDraw=_OMITTED,
        mapId: str | None = None,
        mapPool: list[str] | None = None,
        trial: Trial | None = None,
        collect=None,
    ) -> dict:
        with self._exclusive():
            base = self.selected_rules(ruleVersion)
            base.check_mode_seed(mode, seed)

            def prepublish(path: Path):
                validate_map(path, mode, mapId, mapPool)
                self._check_settings(
                    RuleContext(path), band, mode, bandPool, preferences, openingDraw
                )

            rules = self._context_for(derive(base, patch, prepublish=prepublish))
            return self._produce(
                rules,
                band,
                seed,
                mode,
                bandPool,
                preferences,
                selected_base=base,
                draw_request=openingDraw,
                map_id=mapId,
                map_pool=mapPool,
                trial=trial,
                collect=collect,
            )

    def _check_settings(self, rules: RuleContext, band, mode, pool, preferences, draw) -> None:
        _, _, pref, _ = _settings(rules, band, mode, pool, preferences, draw)
        try:
            preference_players(pref, self.players)
        except ValueError as exc:
            raise invalid_input(exc, "本方案的技能或模组与账号配置冲突。") from exc

    def check_setup(
        self,
        band=_OMITTED,
        mode=DEFAULT_MODE,
        seed=1,
        bandPool=None,
        preferences=None,
        patch=None,
        *,
        ruleVersion=_OMITTED,
        openingDraw=_OMITTED,
        mapId: str | None = None,
        mapPool: list[str] | None = None,
    ) -> dict:
        """Preflight an import or a profile save. Neither advances the current episode."""
        with self._exclusive():
            base = self.selected_rules(ruleVersion)
            base.check_mode_seed(mode, seed)

            def validate(rules: RuleContext):
                validate_map(rules.data_dir, mode, mapId, mapPool)
                self._check_settings(rules, band, mode, bandPool, preferences, openingDraw)

            preview(base, patch, validate)
            return {"valid": True}

    def save(self, episode_id: str) -> dict:
        if not isinstance(episode_id, str):
            raise ViewerError("请指定要保存的分支。")
        with self._exclusive():
            child = self.get(episode_id)
            branch = child.state["branch"]
            if not branch:
                raise ViewerError("请先改选一个动作并生成分支。", 409)
            parent = self.get(branch["baseId"])
            if parent.state["frames"][branch["index"]]["nextAction"] == branch["action"]:
                raise ViewerError("选择与原局相同，请改选一个动作后保存。", 409)
            try:
                relative = write_branch(parent, child)
            except (OSError, ValueError) as exc:
                raise ViewerError("无法安全保存分支，请检查固定输出目录或已有记录。", 409) from exc
            return {"saved": True, "path": relative, "id": episode_id}

    def replay(self, path: Path) -> dict:
        path = Path(path).absolute()
        if path.is_dir():
            path = path / "checkpoint.json"
        with self._exclusive():
            # Use Session's exact version/digest checks. Replay additionally projects each step.
            model = None
            model_record = viewer_models.is_model_path(self, path)
            if model_record:
                try:
                    meta, _, checkpoint = model_play._read(path.parent)
                except ValueError as exc:
                    raise ReplayError("模型对局缺少完整材料或摘要不符。") from exc
            else:
                checkpoint = read_json(path)
            rules = self._base
            if isinstance(checkpoint, dict) and self.data_dir == DEFAULT_DATA_DIR.resolve():
                digest = checkpoint.get("rules_version")
                if digest != rules.digest and (version := saved_version(digest)):
                    rules = self._context_for(version)
            if not isinstance(checkpoint, dict):
                raise ReplayError("存档格式不符")
            if model_record:
                try:
                    model = viewer_models.verified(meta, path.parent, self.executable, rules)
                except ValueError as exc:
                    raise ReplayError("模型对局未通过复算，当前回放已保留。") from exc
            sim = self._connect(rules, expected=checkpoint.get("engine_sha256"))
            events = sim._validate(checkpoint)
            if not model_record:
                meta = replay_metadata(path, checkpoint["digest"])
            preferences = meta.get("preferences")
            if preferences and preferences_digest(preferences) != meta.get("preferences_sha256"):
                raise ReplayError("偏好记录与摘要不匹配。")
            reset = events[0]["request"]
            if reset.get("seats") != 1 or len(events) > 2 * MAX_STEPS + 1:
                raise ViewerError("仅能打开单人检查点，最多 1024 步。")
            pool = meta.get("allowed_bands")
            band = DEFAULT_BAND if not pool or DEFAULT_BAND in pool else pool[0]
            for event in events:
                action = event["request"].get("action")
                if action and action[0] == "pickBand":
                    band = action[1]
                    break
            else:
                if "opening_draw" in meta:
                    raise ReplayError("抽签记录缺少实际的开局选择。")
            return self._produce(
                rules,
                band,
                reset["seed"],
                reset["mode"],
                pool,
                preferences,
                prefix=events,
                pinned_session=sim,
                lineage=meta["receipt_digest"] if model_record else meta.get("root_digest"),
                stored_draw=meta.get("opening_draw", _OMITTED),
                model=model,
                model_origin=viewer_models.archived_origin(meta),
                trial_origin=archived_trial(meta),
                map_origin=meta.get("map_selection"),
            )

    def open_record(self, record_id: str) -> dict:
        """Only library IDs may enter through the UI. Restoring a pair is all-or-nothing."""
        from .viewer_archive import _local
        from .viewer_library import record_path

        try:
            path = record_path(self, record_id)
            if path.parent.name != "child":
                return self.replay(path)
            parent_path = path.parent.parent / "parent" / "checkpoint.json"
            _local(parent_path.parent)
            _local(parent_path)
            with self._exclusive():
                self._disconnect()
                # Verify both archived trajectories before replacing a single visible frame.
                with closing(Viewer(self.executable, self.data_dir, self.players)) as stage:
                    parent_state = stage.replay(parent_path)
                    parent = stage.get(parent_state["id"])
                    child_state = stage.replay(path)
                    child = stage.get(child_state["id"])
                    meta = replay_metadata(path, child.checkpoint["digest"])
                    index = meta["index"]
                    if (
                        type(index) is not int
                        or not 0 <= index <= parent_state["steps"]
                        or index >= child_state["steps"]
                        or parent.prefix(index) != child.prefix(index)
                        or parent.root_digest != child.root_digest
                        or parent_state["frames"][index]["nextAction"]
                        == child_state["frames"][index]["nextAction"]
                    ):
                        raise ViewerError("已存对照的起点或分歧步骤不一致，已保留原局。", 409)
                    child_state["branch"] = {
                        "index": index,
                        "baseId": parent_state["id"],
                        "action": child_state["frames"][index]["nextAction"],
                        "restored": True,
                    }
                    child_state["source"] = "branch"
                    child = Episode(
                        child_state,
                        child.checkpoint,
                        child.views,
                        parent.root_id,
                        child.root_digest,
                        child.rules,
                    )
                self._publish(parent, child)
                return child_state
        except ViewerError:
            raise
        except (OSError, SessionError, ValueError, KeyError, TypeError, IndexError) as exc:
            raise ViewerError(
                "无法复核此记录。请检查原检查点、规则和内核版本。当前对局已保留。", 409
            ) from exc

    def _fork_session(self, base: Episode) -> Session:
        state = base.state
        sim = self._connect(base.rules, expected=state["engineVersion"])
        if (sim.rules_version, sim.engine_sha256) != (
            state["ruleVersion"],
            state["engineVersion"],
        ):
            raise ViewerError("内核或规则版本已变化，请重新启动并载入原局。", 409)
        return sim

    def continue_from(self, episode_id: str, index: int, seed: int, *, collect) -> dict:
        """Reseed only future draws at a confirmed decision. Never publish a batch run."""
        if not isinstance(episode_id, str) or not callable(collect):
            raise ViewerError("请指定续演原局和结果收集方式。")
        with self._exclusive():
            base = self.get(episode_id)
            if base.at(index)["done"]:
                raise ViewerError("本局已结算，请回到此前的决策。", 422)
            state = base.state
            base.rules.check_mode_seed(state["mode"], seed)
            prefix = base.prefix(index)
            return self._produce(
                base.rules,
                state["band"],
                state["seed"],
                state["mode"],
                state["bandPool"],
                state["preferences"],
                prefix=prefix,
                pinned_session=self._fork_session(base),
                parent=base,
                continuation={
                    "parent": base.root_digest,
                    "index": index,
                    "seed": seed,
                    "prefix": sha256(encode(prefix)).hexdigest(),
                },
                collect=collect,
            )

    def branch(self, episode_id: str, index: int, action: list) -> dict:
        if not isinstance(episode_id, str) or not isinstance(action, list) or not action:
            raise ViewerError("请指定原局和一个可用动作。")
        with self._exclusive():
            base = self.get(episode_id)
            view = base.at(index)
            if view["done"]:
                raise ViewerError("本局已结算，请回到此前的决策。", 422)
            state = base.state
            choices = legal_actions(view, allowed_bands=state["bandPool"])
            # Send only the simulator's own canonical action, never arbitrary browser input.
            try:
                key = _canonical(action)
            except (ValueError, RecursionError) as exc:
                raise ViewerError("动作格式无效。") from exc
            choice = next((a for a in choices if a == action and _canonical(a) == key), None)
            if choice is None:
                raise ViewerError("该动作在此步骤不可用，请重新选择。", 422)
            band = choice[1] if choice[0] == "pickBand" else state["band"]
            return self._produce(
                base.rules,
                band,
                state["seed"],
                state["mode"],
                state["bandPool"],
                state["preferences"],
                prefix=base.prefix(index),
                pinned_session=self._fork_session(base),
                branch={"baseId": episode_id, "index": index, "action": choice},
                parent=base,
            )

    def _produce(
        self,
        rules: RuleContext,
        band: str,
        seed: int,
        mode: str,
        pool: list | None,
        preferences: dict | None,
        *,
        selected_base: RuleContext | None = None,
        draw_request=_OMITTED,
        stored_draw=_OMITTED,
        prefix: list | None = None,
        branch: dict | None = None,
        continuation: dict | None = None,
        parent: Episode | None = None,
        lineage: str | None = None,
        pinned_session: Session | None = None,
        model: dict | None = None,
        model_origin: dict | None = None,
        trial_origin: dict | None = None,
        map_origin: dict | None = None,
        map_id: str | None = None,
        map_pool: list[str] | None = None,
        trial: Trial | None = None,
        validate_episode=None,
        collect=None,
    ) -> dict:
        rules.check_mode_seed(mode, seed)
        band, pool, preferences, origin = _settings(
            rules, band, mode, pool, preferences, draw_request
        )
        if parent is not None and "openingDraw" in parent.state:
            # A changed pick can differ from the original draw, even in nested branches.
            stored_draw = {
                k: v for k, v in parent.state["openingDraw"].items() if k != "overridden"
            }
        if stored_draw is not _OMITTED:
            if not isinstance(stored_draw, dict):
                raise ReplayError("开局抽签记录格式错误。")
            try:
                origin = opening_draw(pool, stored_draw.get("seed"))
            except ViewerError as exc:
                raise ReplayError("开局抽签记录格式错误。") from exc
            if origin != stored_draw:
                raise ReplayError("开局抽签结果与选择池或算法不匹配。")
        replay_only = prefix is not None and branch is None and parent is None
        try:
            reset = (
                prefix[0]["request"]
                if prefix
                else {"players": preference_players(preferences, self.players)}
            )
        except ValueError as exc:
            raise invalid_input(exc, "当前玩家配置与所选技能或模组冲突。") from exc
        sim = pinned_session or self._connect(rules)
        if trial:
            trial.prepare(
                sim,
                mode=mode,
                seed=seed,
                mapped=bool(map_pool or map_id),
                players=reset.get("players"),
                standard=rules is self._base and not preferences,
                band=band,
                pool=pool,
            )
        selection = None
        if map_pool is not None or map_id not in (None, ""):
            selection = select_map(
                sim,
                mode,
                seed,
                map_id,
                map_pool,
                players=reset.get("players"),
                team_share=reset.get("teamShare"),
            )
            seed = selection["seed"]
        view = sim.reset(
            mode, seed, players=reset.get("players"), team_share=reset.get("teamShare")
        )
        if selection and view["observation"].get("map") != selection["id"]:
            raise ViewerError("地图复核失败，未替换当前回放。", 409)
        policy = PreferencePolicy(band, preferences) if preferences else CoveragePolicy(band)
        if trial:
            trial.start(reset.get("players"))
        mode_spec = rules.catalog.modes[mode]
        frames, views = [], []
        previous_action = None
        pending = prefix or []
        cursor = 1
        while True:
            while cursor < len(pending) and pending[cursor]["request"]["op"] == "clone":
                before = view
                view = sim.clone(view, seed=pending[cursor]["request"].get("seed"))
                if before["session"] != 0:
                    sim.drop(before)
                cursor += 1
            if pending and cursor == len(pending):
                # Check every receipt including the branch point before taking a new action.
                if sim.checkpoint(view)["events"] != pending:
                    raise ReplayError("检查点的动作或回执与当前推演不一致。")
                pending = []
                if continuation is not None and not replay_only:
                    # Replay already contains this clone. A fresh run adds it once.
                    before = view
                    view = sim.clone(before, seed=continuation["seed"])
                    if sim.receipt(view) != sim.receipt(before):
                        raise ReplayError("续演更换种子后当前局面发生变化。")
                    if before["session"] != 0:
                        sim.drop(before)
            index = len(frames)
            previous = frames[-1] if frames else None
            frame = rules.projector.project(view, action=previous_action, previous=previous)
            if previous:
                frame["action_label"] = previous["nextLabel"]
            actions = legal_actions(view, allowed_bands=pool)
            # Match the original shelf slot, never a sparse array index, price or future choice.
            for zone, operation in (("shop", "buy"), ("offer", "pickReward")):
                slots = {a[1] for a in actions if a[0] == operation}
                for card in frame[zone]:
                    card["selectable"] = (
                        not frame["done"] and not card["sold"] and card["slot"] in slots
                    )
                    if card["selectable"] and rules.projector.promotes(
                        card, frame["board"] + frame["hand"] + frame["temp"]
                    ):
                        card["promotes"] = True
            frame["canPickReward"] = any(card["selectable"] for card in frame["offer"])
            # Rewards can cover the goods while levelUp remains legal. Use the menu,
            # never a balance comparison or a later frame, to authorize the shortcut.
            frame["canLevelUp"] = ["levelUp"] in actions
            frame["canRefresh"] = ["refresh"] in actions
            frame["canFreeze"] = ["freeze"] in actions
            frame["maxShopLevel"] = mode_spec.get("maxShopLevel")
            level = frame.get("shop_level")
            layout = (mode_spec.get("shopSlots") or {}).get(str(level + 1)) if level else None
            frame["upgradeSlots"] = (
                {key: layout.get(key) for key in ("chess", "item")} if layout else None
            )
            obs = view.get("observation") or {}
            frame["shopChoice"] = (obs.get("choice") or {}).get("kind")
            me = obs.get("self") or {}
            frame["strategyInfo"] = (
                previous.get("strategyInfo")
                if previous and frame["done"]
                else rules.strategy_info(me, actions)
            )
            # The visible temporary bar is separate from equipped and hidden overflow items.
            frame["tempCapacity"] = (
                previous["tempCapacity"]
                if previous and frame["done"]
                else len(me["temp"])
                if isinstance(me.get("temp"), list)
                else None
            )
            # The scene card list is sparse. An upgrade can open an empty slot before
            # the last item, whose original grid position must remain unchanged.
            shop = (obs.get("self") or {}).get("shop") or {}
            frame["shopSlotCount"] = (
                previous["shopSlotCount"]
                if previous and frame["done"]
                else len(shop.get("slots") or [])
            )
            frame.update(index=index, actionCount=len(actions), nextAction=None, nextLabel="")
            frames.append(frame)
            # Compact raw snapshots keep thousands of move candidates out of /api/state.
            if collect is None:
                views.append(encode(view))
            if view["done"] or (replay_only and not pending):
                if pending:
                    raise ReplayError("检查点在结算后还有待执行操作。")
                break
            if index >= MAX_STEPS:
                if trial:
                    trial.stop("limit", "已达到 1024 步上限。")
                    break
                raise ViewerError("超过 1024 步，已停止本次推演。", 422)
            forced = None
            if pending:
                forced = _recorded_action(pending[cursor]["request"])
                cursor += 1
            elif branch and index == branch["index"]:
                forced = branch["action"]
            # A verified recording has no policy suffix. Branches still advance the
            # fixed policy's counters before it takes over at the intervention.
            if model is not None:
                if forced is None or forced not in actions:
                    raise ReplayError("模型动作与当前候选不符。")
                action = forced
            elif trial:
                action = trial.choose(view, actions, frame, policy)
                if action is None:
                    break
            else:
                action = _policy_step(policy, view, actions, forced)
            frame.update(nextAction=action, nextLabel=rules.projector.action_label(action, view))
            previous_action = action
            if action[0] == "layout":
                view = sim.step(view, layout=action[1])
            else:
                view = sim.step(view, action)

        selected_base = selected_base or self._base
        episode_id = secrets.token_hex(8)
        result = view.get("result") or {}
        state = {
            "id": episode_id,
            "band": band,
            "bandName": rules.catalog.rows[band]["name"],
            "mode": mode,
            "seed": seed,
            "frames": frames,
            "steps": len(frames) - 1,
            "done": view["done"],
            "outcome": result.get("reason"),
            "victory": result.get("victory"),
            "ruleVersion": sim.rules_version,
            "engineVersion": sim.engine_sha256,
            "bands": rules.catalog.entries(mode),
            "operatorBook": rules.operator_book,
            "bandPool": pool,
            "preferences": preferences,
            "customRules": rules.digest != selected_base.digest,
            "customPatch": rules.direct_patch(selected_base),
            "modes": rules.modes,
            "branch": branch,
            "source": "branch" if branch else "replay" if replay_only else "baseline",
        }
        if parent and "baseRuleVersion" in parent.state:
            # A branch keeps the original selection even when the library has changed.
            for key in ("baseRuleVersion", "customRules", "customPatch"):
                state[key] = parent.state[key]
        elif selected_base.digest != self._base.digest:
            state["baseRuleVersion"] = selected_base.digest
        parameters = terrain_parameters(
            rules.data_dir, frames[0]["map"], {t["kind"] for t in frames[0]["terrain"]}
        )
        if parameters:
            state["terrainParameters"] = parameters
        checkpoint = sim.checkpoint(view)
        if continuation is not None:
            _check_continuation(continuation, checkpoint["events"], band)
            lineage = continuation["parent"]
            state["continuation"] = dict(continuation)
        if trial:
            state.update(source="trial", trial=trial.summary(view["done"]))
        elif parent:
            trial_origin = parent.state.get("trial") or parent.state.get("trialOrigin")
        if trial_origin:
            state["trialOrigin"] = dict(trial_origin)
        if selection:
            state["mapSelection"] = selection
        elif parent and "mapSelection" in parent.state:
            state["mapSelection"] = dict(parent.state["mapSelection"])
        elif map_origin is not None:
            if not matches_selection(rules.data_dir, mode, seed, frames[0]["map"], map_origin):
                raise ReplayError("选图记录与实际起点不一致。")
            state["mapSelection"] = dict(map_origin)
        if parent is not None:
            model_origin = parent.state.get("model") or parent.state.get("modelOrigin")
        if model is not None:
            if (
                not replay_only
                or checkpoint["digest"] != lineage
                or state["steps"] != model["steps"]
                or state["done"] == model["truncated"]
            ):
                raise ReplayError("模型记录的末步与复算边界不符。")
            state.update(source="model", model=dict(model))
        elif model_origin is not None:
            state["modelOrigin"] = dict(model_origin)
        if (model is not None or model_origin is not None) and not any(
            event["request"].get("action", [None])[0] == "pickBand"
            for event in checkpoint["events"]
        ):
            state["bandName"] = "未选开局"
        if origin is not None:
            overridden = origin["band"] != band
            if overridden and parent is None and lineage in (None, checkpoint["digest"]):
                raise ReplayError("原局选择与开局抽签结果不一致。")
            state["openingDraw"] = origin | {"overridden": overridden}
        if validate_episode is not None:
            validate_episode(state, view)
        if collect is not None:
            return collect(state, checkpoint, rules)
        encode(state)  # Finish validating the projection before publishing it.
        episode = Episode(
            state,
            checkpoint,
            views,
            parent.root_id if parent else episode_id,
            parent.root_digest if parent else lineage or checkpoint["digest"],
            rules,
        )
        self._publish(episode)
        return state
