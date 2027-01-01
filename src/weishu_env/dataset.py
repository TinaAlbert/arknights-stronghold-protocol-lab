"""Read-only streaming supervised samples from completed offline rollout batches."""

from __future__ import annotations

import gzip
import hashlib
import json
import math
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from zlib import error as CompressionError

import numpy as np

from .actions import legal_actions
from .encoding import OBSERVATION_VERSION, encode, preset_rows
from .preferences import preference_players, preferences_digest
from .session import _wire

Split = Literal["train", "validation", "test"]


class DatasetError(ValueError):
    """The selected files cannot be interpreted as one consistent training batch."""


@dataclass(frozen=True, slots=True)
class Episode:
    """Metadata for splitting and diagnostics. Never attach these fields to policy inputs."""

    directory: str
    seed: int
    opening: str
    steps: int
    last_round: int
    max_candidates: int
    boss_entered: bool
    split: Split
    split_group: str
    ending: Literal["truncated", "early_defeat", "boss_settlement"]
    outcome: str
    victory: bool | None
    receipt_digest: str
    events_sha256: str


@dataclass(frozen=True, slots=True)
class DecisionSample:
    """Only observation is an input. The remaining attributes are targets or metadata."""

    observation: dict[str, np.ndarray]
    action_index: int
    reward: float
    terminated: bool
    truncated: bool
    step: int
    episode: Episode


def split_for_seed(seed: int) -> Split:
    """One deterministic 80/10/10 bucket per seed, shared across versions and openings."""
    if type(seed) is not int or not 0 <= seed < 2**32:
        raise DatasetError("Expected a uint32 simulation seed")
    digest = hashlib.sha256(f"simcore-seed-{seed}".encode()).digest()
    bucket = int.from_bytes(digest[:8], "big") % 100
    return "train" if bucket < 80 else "validation" if bucket < 90 else "test"


def _require(condition, message: str):
    if not condition:
        raise DatasetError(message)


def _read(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _digest(value):
    return (
        isinstance(value, str) and len(value) == 64 and all(c in "0123456789abcdef" for c in value)
    )


def _preference_metadata(doc: dict) -> tuple[dict, str | None, str | None]:
    """Older batches omit all three fields. Read custom packs without a local rules tree."""
    keys = {"preferences", "preference_source", "preferences_sha256"}
    if keys.isdisjoint(doc):
        return {}, None, None
    _require(keys <= doc.keys(), "Incomplete preference metadata")
    value, source, digest = doc["preferences"], doc["preference_source"], doc["preferences_sha256"]
    _require(
        isinstance(value, dict)
        and value
        and value.keys() <= {"operators", "bonds", "loadouts"}
        and isinstance(source, str)
        and source.strip()
        and _digest(digest)
        and preferences_digest(value) == digest,
        "Invalid preference metadata or digest",
    )
    for key in ("operators", "bonds"):
        if key in value:
            ids = value[key]
            _require(
                isinstance(ids, list)
                and ids
                and all(isinstance(i, str) and i for i in ids)
                and len(ids) == len(set(ids)),
                f"Invalid preference {key}",
            )
    if "loadouts" in value:
        loadouts = value["loadouts"]
        _require(
            isinstance(loadouts, dict)
            and 0 < len(loadouts) <= 160
            and all(
                unit
                and isinstance(fields, dict)
                and fields
                and fields.keys() <= {"skill", "module"}
                and (
                    "skill" not in fields
                    or (type(fields["skill"]) is int and 0 <= fields["skill"] <= 9)
                )
                and (
                    "module" not in fields
                    or (isinstance(fields["module"], str) and fields["module"])
                )
                for unit, fields in loadouts.items()
            ),
            "Invalid preference loadouts",
        )
    return value, source, digest


def _view(row: dict) -> dict:
    # Explicit projection: no label, seed, requested opening, ranking, report or future view.
    visible = row["observation"]
    _require(row["seat"] == visible["self"]["seat"] == 0, "Seat mismatch")
    _require(row["round"] == visible["round"], "Round mismatch")
    return {
        "done": False,
        "phase": row["phase"],
        "round": row["round"],
        "seat": row["seat"],
        "observation": visible,
        "legal": row["menu"],
    }


_BAD_FILES = (
    OSError,
    EOFError,
    CompressionError,
    ValueError,
    TypeError,
    KeyError,
    IndexError,
    AttributeError,
    OverflowError,
)


class TrajectoryDataset:
    """Load batch metadata once and reconstruct one current-decision observation at a time.

    The optional expected rule and engine hashes pin the exact environment. Re-iterating
    opens fresh streams, without starting the simulator or loading a training framework.
    """

    def __init__(
        self,
        folder: str | Path,
        *,
        split: Split | None = None,
        rules_version: str | None = None,
        engine_sha256: str | None = None,
    ):
        self.folder = Path(folder)
        _require(split in {None, "train", "validation", "test"}, "Unknown dataset split")
        try:
            manifest = _read(self.folder / "manifest.json")
            report = _read(self.folder / "report.json")
            _require(not (self.folder / "failure.json").exists(), "Failed batch")
            _require(
                manifest["schema"] == 1 and manifest["observation"] == OBSERVATION_VERSION,
                "Unsupported manifest or observation version",
            )
            config = manifest["config"]
            _require(config["record"] is True, "Batch was collected without trajectory recording")
            self.policy = manifest["policy"]
            # Provenance only. Do not add preferences to the observation or action labels.
            self.preferences, self.preference_source, self.preferences_sha256 = (
                _preference_metadata(manifest)
            )
            self.mode = config["mode"]
            self.max_actions = config["max_actions"]
            self.max_steps = config["max_steps"]
            self._custom = config["players"] == "custom"
            self.bands = tuple(config["bands"])
            _require(
                self.mode.startswith("mode_single_")
                and self.bands
                and len(self.bands) == len(set(self.bands))
                and self.max_actions > 0
                and self.max_steps > 0,
                "Inconsistent collection settings",
            )
            self.rules_version = report["rules_version"]
            self.engine_sha256 = report["engine_sha256"]
            for value, expected in (
                (self.rules_version, rules_version),
                (self.engine_sha256, engine_sha256),
            ):
                _require(
                    _digest(value) and (expected is None or value == expected),
                    "Unexpected rules or engine version",
                )
            details = report["episodes_detail"]
            _require(
                len(details) == report["episodes"] == len(self.bands) * config["seeds_per_band"]
                and sum(row["steps"] for row in details) == report["decisions"]
                and sum(row["terminated"] for row in details) == report["terminated"]
                and sum(row["truncated"] for row in details) == report["truncated"]
                and sum(row["boss_entered"] for row in details) == report["boss_entries"]
                and sum(row["victory"] is True for row in details) == report["wins"],
                "Incomplete batch",
            )
            episodes = []
            for i, row in enumerate(details):
                seed = config["first_seed"] + i // len(self.bands)
                subset = split_for_seed(seed)
                name = f"episode-{i:05d}"
                band = self.bands[i % len(self.bands)]
                _require(
                    (row["directory"], row["seed"], row["opening"]) == (name, seed, band),
                    "Misplaced episode or seed",
                )
                _require(
                    row["rules_version"] == self.rules_version
                    and row["engine_sha256"] == self.engine_sha256
                    and _digest(row["events_sha256"])
                    and _digest(row["receipt_digest"]),
                    f"{name}: inconsistent provenance",
                )
                _require(
                    type(row["truncated"]) is bool
                    and row["terminated"] is (not row["truncated"])
                    and type(row["boss_entered"]) is bool
                    and (row["truncated"] or type(row["victory"]) is bool)
                    and 0 < row["steps"] <= self.max_steps
                    and row["max_candidates"] <= self.max_actions,
                    f"{name}: invalid trajectory boundaries",
                )
                if row["truncated"]:
                    _require(
                        row["steps"] == self.max_steps
                        and row["victory"] is None
                        and row["outcome"] == "step_limit",
                        f"{name}: invalid truncation",
                    )
                    ending = "truncated"
                elif row["boss_entered"]:
                    ending = "boss_settlement"
                else:
                    _require(row["victory"] is False, f"{name}: premature victory")
                    ending = "early_defeat"
                if split is None or subset == split:
                    episodes.append(
                        Episode(
                            name,
                            seed,
                            band,
                            row["steps"],
                            row["last_round"],
                            row["max_candidates"],
                            row["boss_entered"],
                            subset,
                            f"simcore-seed-{seed}",
                            ending,
                            row["outcome"],
                            row["victory"],
                            row["receipt_digest"],
                            row["events_sha256"],
                        )
                    )
            self.episodes = tuple(episodes)
            self._selected = frozenset(episodes)
            self._count = sum(ep.steps for ep in self.episodes)
        except _BAD_FILES as exc:
            raise DatasetError(f"{self.folder}: {exc}") from exc

    def __len__(self) -> int:
        return self._count

    def __iter__(self) -> Iterator[DecisionSample]:
        for episode in self.episodes:
            yield from self.iter_episode(episode)

    def verify(self) -> int:
        """Exhaust all selected episodes, including final records and gzip checksums."""
        return sum(1 for _ in self)

    def _metadata(self, ep: Episode, folder: Path):
        s = _read(folder / "summary.json")
        _require(
            not (folder / "failure.json").exists()
            and s["recorded"] is True
            and s["schema"] == 1
            and s["observation_version"] == OBSERVATION_VERSION,
            "Incomplete or incompatible episode",
        )
        _require(
            s["source"] == "offline_simulation"
            and s["battle"] == "detailed"
            and s["policy"] == self.policy
            and tuple(s["allowed_bands"]) == self.bands
            and s["mode"] == self.mode
            and s["rules_version"] == self.rules_version
            and s["engine_sha256"] == self.engine_sha256,
            "Episode provenance mismatch",
        )
        _require(
            _preference_metadata(s)
            == (self.preferences, self.preference_source, self.preferences_sha256),
            "Episode preference metadata mismatch",
        )
        for key in (
            "steps",
            "last_round",
            "max_candidates",
            "boss_entered",
            "seed",
            "opening",
            "split_group",
            "outcome",
            "victory",
            "receipt_digest",
            "events_sha256",
        ):
            _require(s[key] == getattr(ep, key), f"Episode {key} mismatch")
        _require(
            s["truncated"] is (ep.ending == "truncated")
            and s["terminated"] is (ep.ending != "truncated")
            and (s["truncated"] or s["boss_entered"] is (ep.ending == "boss_settlement")),
            "Episode boundary mismatch",
        )

        checkpoint = _read(folder / "checkpoint.json")
        _require(
            checkpoint.pop("digest") == ep.receipt_digest
            and hashlib.sha256(_wire(checkpoint, sort_keys=True)).hexdigest() == ep.receipt_digest,
            "Checkpoint digest mismatch",
        )
        _require(
            checkpoint["format"] == "weishu-session/1"
            and checkpoint["engine_sha256"] == self.engine_sha256
            and checkpoint["rules_version"] == self.rules_version,
            "Checkpoint version mismatch",
        )
        events = checkpoint["events"]
        _require(len(events) == ep.steps + 1, "Missing checkpoint events")
        reset = events[0]["request"]
        _require(
            reset["op"] == "reset"
            and reset["seed"] == ep.seed
            and reset["mode"] == self.mode
            and reset["seats"] == 1,
            "Reset request mismatch",
        )
        players = reset.get("players")
        _require(
            (players is not None) == self._custom and (not self._custom or len(players) == 1),
            "Missing or unexpected account preset",
        )
        # Re-applying a claimed loadout must not add or change a single reset field.
        _require(
            preference_players(self.preferences, players) == players,
            "Preference loadouts missing from the recorded reset",
        )
        return s, events, preset_rows(players[0] if players else {})

    def iter_episode(self, ep: Episode) -> Iterator[DecisionSample]:
        """A bounded-memory pass with no simulator calls, reading actions in recorded order."""
        _require(ep in self._selected, "Episode does not belong to this split")
        folder = self.folder / ep.directory
        step = 0
        try:
            summary, history, preset = self._metadata(ep, folder)
            with (folder / "events.jsonl.gz").open("rb") as raw:
                _require(
                    hashlib.file_digest(raw, "sha256").hexdigest() == ep.events_sha256,
                    "Compressed event file checksum mismatch",
                )
                raw.seek(0)
                counts = Counter()
                boss = False
                peak = 0
                total = 0.0
                with gzip.open(raw, "rt", encoding="utf-8") as stream:
                    for step in range(ep.steps):
                        row = json.loads(stream.readline())
                        _require(
                            row["type"] == "decision" and row["step"] == step,
                            "Nonconsecutive decision",
                        )
                        view = _view(row)
                        _require(view["observation"]["modeId"] == self.mode, "Mode mismatch")
                        actions = legal_actions(view, allowed_bands=self.bands)
                        obs = encode(view, actions, self.max_actions, preset=preset)
                        # No outcome or teacher information has been read into obs.
                        index = row["action_index"]
                        _require(
                            type(index) is int
                            and 0 <= index < len(actions)
                            and actions[index] == row["action"],
                            "Incorrect action label",
                        )
                        action = actions[index]
                        request = history[step + 1]["request"]
                        _require(
                            request["op"] == "step" and request["action"] == action,
                            "Checkpoint and event disagree",
                        )
                        if action[0] == "pickBand":
                            _require(action[1] == ep.opening, "Wrong opening")
                        counts[action[0]] += 1
                        boss |= view["round"] == summary["boss_round"] and action == ["end"]
                        peak = max(peak, len(actions))
                        last = step + 1 == ep.steps
                        _require(
                            row["terminated"] is (last and summary["terminated"])
                            and row["truncated"] is (last and summary["truncated"]),
                            "Incorrect transition boundary",
                        )
                        reward = row["reward"]
                        _require(
                            type(reward) in (int, float) and math.isfinite(reward),
                            "Nonfinite reward",
                        )
                        total += reward
                        yield DecisionSample(
                            obs, index, float(reward), row["terminated"], row["truncated"], step, ep
                        )
                    boundary = json.loads(stream.readline())
                    _require(not stream.readline(), "Unexpected trailing records")
                    if summary["truncated"]:
                        _require(
                            boundary["type"] == "truncated"
                            and boundary["round"] == summary["last_round"]
                            and _view(boundary)["observation"]["modeId"] == self.mode,
                            "Missing truncation observation",
                        )
                    else:
                        result = boundary["result"]
                        _require(
                            boundary["type"] == "terminal"
                            and result["seed"] == ep.seed
                            and result["modeId"] == self.mode
                            and result["reason"] == ep.outcome
                            and result["victory"] is ep.victory
                            and result["players"][0]["bandId"] == ep.opening,
                            "Inconsistent terminal record",
                        )
                    _require(
                        dict(counts) == summary["action_counts"]
                        and peak == summary["max_candidates"]
                        and boss == summary["boss_entered"]
                        and math.isclose(total, summary["total_reward"]),
                        "Summary totals disagree",
                    )
        except _BAD_FILES as exc:
            raise DatasetError(f"{ep.directory}, decision {step}: {exc}") from exc
