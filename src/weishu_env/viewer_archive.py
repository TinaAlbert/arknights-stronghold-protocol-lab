"""Explicitly save one paired intervention, separate from the rollout training dataset."""

from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING

from .actions import ACTION_CODES, legal_actions
from .preferences import preferences_digest
from .rollout import POLICY
from .viewer_models import archived_origin
from .viewer_rules import opening_draw
from .viewer_trial import archived_trial

if TYPE_CHECKING:
    from .viewer_runs import Episode

_PROJECT = Path(__file__).resolve().parents[2]


def _json(value) -> bytes:
    return (
        json.dumps(
            value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")
        ).encode()
        + b"\n"
    )


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def replay_metadata(checkpoint: Path, digest: str) -> dict:
    """Keep ancestry when the user reopens a saved branch in another viewer process."""
    file = checkpoint.resolve()
    folder = file.parent.parent
    if (
        folder.parent != _PROJECT / "outputs" / "branches"
        or file.parent.name not in {"parent", "child"}
        or file.name != "checkpoint.json"
    ):
        summary = file.parent / "summary.json"
        if file.name == "checkpoint.json" and summary.is_file():
            _local(summary)
            meta = json.loads(summary.read_bytes())
            if meta.get("receipt_digest") != digest:
                raise ValueError("采集清单与检查点不匹配。")
            if "opening_draw" in meta:
                raise ValueError("开局抽签来源需要完整的对照存档。")
            if (
                "model_origin" in meta
                or "trial_origin" in meta
                or meta.get("format") == "weishu-model-episode/1"
            ):
                raise ValueError("模型来源需要完整的对局或对照存档。")
            return meta
        return {}
    manifest_path = folder / "manifest.json"
    _local(manifest_path)
    content = manifest_path.read_bytes()
    meta = json.loads(content)
    if (
        _sha(content) != folder.name
        or meta["format"] != "weishu-branch/1"
        or meta[f"{file.parent.name}_digest"] != digest
    ):
        raise ValueError("对照记录的来源标识与检查点不符。")
    archived_origin(meta)
    archived_trial(meta)
    return meta


def _observations(episode: Episode) -> bytes:
    # No action labels, future state, seed, result or simulator handle in observation rows.
    rows = bytearray()
    for step, raw in enumerate(episode.views):
        view = json.loads(raw)
        if not view["done"]:
            rows.extend(
                _json(
                    {
                        "step": step,
                        "seat": view["seat"],
                        "phase": view["phase"],
                        "round": view["round"],
                        "observation": view["observation"],
                        "menu": view["legal"],
                    }
                )
            )
    return gzip.compress(bytes(rows), compresslevel=3, mtime=0)


def _options(episode: Episode, index: int) -> dict | None:
    if not 0 <= index < len(episode.views):
        return None
    view = episode.at(index)
    if view["done"]:
        return None
    bands = episode.state["bandPool"]
    candidates = legal_actions(view, allowed_bands=bands)
    selected = episode.state["frames"][index]["nextAction"]
    return {
        "step": index,
        "phase": view["phase"],
        "round": view["round"],
        "candidates": candidates,
        "selected": selected,
        "action_index": candidates.index(selected) if selected in candidates else None,
        "action_code": ACTION_CODES.get(selected[0]) if selected else None,
    }


def _outcome(episode: Episode, index: int) -> dict:
    final = episode.at(len(episode.views) - 1)
    return {
        "steps": episode.state["steps"],
        "done": final["done"],
        "last_round": final["round"],
        "next_observation_step": index + 1
        if index + 1 < len(episode.views) and not episode.at(index + 1)["done"]
        else None,
        "result": final.get("result"),
    }


def _files(parent: Episode, child: Episode) -> tuple[str, dict[str, bytes]]:
    index = child.state["branch"]["index"]
    if parent.prefix(index) != child.prefix(index) or parent.root_digest != child.root_digest:
        raise ValueError("Inconsistent branch ancestry")
    arms = {"parent": parent, "child": child}
    files = {}
    for side, episode in arms.items():
        files[f"{side}/checkpoint.json"] = _json(episode.checkpoint)
        files[f"{side}/observations.jsonl.gz"] = _observations(episode)
    files["choices.json"] = _json(
        {
            "previous": _options(parent, index - 1),
            "decision": {side: _options(ep, index) for side, ep in arms.items()},
            "next": {side: _options(ep, index + 1) for side, ep in arms.items()},
        }
    )
    files["outcomes.json"] = _json({side: _outcome(ep, index) for side, ep in arms.items()})
    seed = parent.state["seed"]
    # Stable checkpoint digests identify lineages across restarts. Browser IDs are transient.
    manifest = {
        "format": "weishu-branch/1",
        "source": "offline_simulation",
        "intervention": "manual_single_action",
        "suffix_policy": POLICY,
        "expert": False,
        "independent_episode": False,
        "split_group": f"simcore-seed-{seed}",
        "seed": seed,
        "mode": parent.state["mode"],
        "rules_version": parent.checkpoint["rules_version"],
        "engine_sha256": parent.checkpoint["engine_sha256"],
        "allowed_bands": parent.state["bandPool"],
        "index": index,
        "root_digest": parent.root_digest,
        "parent_digest": parent.checkpoint["digest"],
        "child_digest": child.checkpoint["digest"],
        "parent_source": parent.state["source"],
        "file_sha256": {name: _sha(data) for name, data in files.items()},
    }
    origin_trial = parent.state.get("trial") or parent.state.get("trialOrigin")
    if origin_trial is not None:
        if origin_trial != child.state.get("trialOrigin") or "trial" in child.state:
            raise ValueError("Inconsistent trial ancestry")
        manifest["trial_origin"] = {
            k: origin_trial[k] for k in ("name", "kind", "control", "decisions")
        }
        archived_trial(manifest)
    if parent.state.get("mapSelection"):
        manifest["map_selection"] = dict(parent.state["mapSelection"])
    source = parent.state.get("model") or parent.state.get("modelOrigin")
    if source != child.state.get("modelOrigin") or "model" in child.state:
        raise ValueError("Inconsistent model ancestry")
    if source is not None:
        manifest["model_origin"] = dict(source)
        archived_origin(manifest)
    if "openingDraw" in parent.state or "openingDraw" in child.state:
        # The two checkpoints already contain their actual picks. Record the
        # independent original draw once, never in machine observation rows.
        origin = opening_draw(
            parent.state["bandPool"], parent.state.get("openingDraw", {}).get("seed")
        )
        for ep in arms.values():
            expected = origin | {"overridden": ep.state["band"] != origin["band"]}
            if ep.state["bandPool"] != origin["pool"] or ep.state.get("openingDraw") != expected:
                raise ValueError("Inconsistent opening draw ancestry")
        manifest["opening_draw"] = origin
    preferences = parent.state["preferences"]
    if preferences:
        manifest.update(
            preferences=preferences,
            preferences_sha256=preferences_digest(preferences),
            preference_source="recorded" if parent.state["source"] == "replay" else "api",
        )
    files["manifest.json"] = _json(manifest)
    return _sha(files["manifest.json"]), files


def _local(path: Path):
    if path.is_symlink() or path.is_junction() or path.resolve() != path:
        raise ValueError("Unsafe archive path")


def _verify_existing(folder: Path, files: dict[str, bytes]):
    _local(folder)
    for relative, expected in files.items():
        path = folder / relative
        _local(path.parent)
        _local(path)
        if (
            not path.is_file()
            or path.stat().st_size != len(expected)
            or path.read_bytes() != expected
        ):
            raise FileExistsError("Refusing to replace a conflicting archive")


def write_branch(parent: Episode, child: Episode) -> str:
    """Publish a complete archive under the project only, without accepting any path input."""
    key, files = _files(parent, child)
    base = _PROJECT
    for component in ("outputs", "branches"):
        base /= component
        _local(base)
        base.mkdir(exist_ok=True)
        _local(base)

    destination = base / key
    _local(destination)
    if destination.exists():
        _verify_existing(destination, files)
    else:
        with TemporaryDirectory(prefix=".pending-", dir=base) as temporary:
            staged = Path(temporary) / "record"
            staged.mkdir()
            for relative, data in files.items():
                path = staged / relative
                path.parent.mkdir(exist_ok=True)
                with path.open("xb") as fp:
                    fp.write(data)
            try:
                staged.rename(destination)
            except FileExistsError:
                _verify_existing(destination, files)
    return destination.relative_to(_PROJECT).as_posix()
