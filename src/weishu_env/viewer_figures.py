"""Serve indexed, content-addressed PNGs from the viewer's local figure directory."""

from __future__ import annotations

import hashlib
import json
import re
import struct
from pathlib import Path
from threading import Lock

from .viewer_portraits import _directory, _read, _valid_png

_ACTOR = re.compile(r"char_[a-zA-Z0-9_]{1,59}|token_[a-zA-Z0-9_]{1,58}")
_KEY = re.compile(r"[a-f0-9]{64}")
_STILL = {"key", "w", "h"}
_IDLE = _STILL | {"cols", "frames", "ms"}
_PIN = {"ax", "ay", "uw", "uh"}
_MIB = 1024 * 1024


def _unique(pairs: list) -> dict:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate figure index field")
    return result


def _index(root: Path, schemas: tuple[str, ...]) -> dict:
    if not _directory(root):
        return {}
    try:
        data = _read(root / "index.json", _MIB).decode("utf-8-sig")
        index = json.loads(data, object_pairs_hook=_unique)
    except (ValueError, RecursionError):
        return {}
    if (
        not isinstance(index, dict)
        or index.keys() != {"schema", "actors"}
        or index["schema"] not in schemas
        or not isinstance(index["actors"], dict)
        or len(index["actors"]) > 512
    ):
        return {}
    return index


def _size(view: object, idle: bool, *, grounded: bool = False) -> tuple[int, int] | None:
    fields = _IDLE if idle else _STILL
    if grounded:
        fields = fields | _PIN
    if (
        not isinstance(view, dict)
        or view.keys() != fields
        or not isinstance(view["key"], str)
        or not _KEY.fullmatch(view["key"])
        or any(type(view[name]) is not int for name in fields - {"key"})
    ):
        return None
    w, h = view["w"], view["h"]
    limit = 224 if idle else 384
    if not (1 <= w <= limit and 1 <= h <= limit):
        return None
    if grounded:
        # Foot origin in basis points, bounds in tenths of a rig unit.
        # Flying props can have an origin slightly below the picture.
        if not (
            500 <= view["ax"] <= 9500
            and 4800 <= view["ay"] <= 11000
            and 1 <= view["uw"] <= 100000
            and 1 <= view["uh"] <= 100000
        ):
            return None
        if abs(view["uw"] * h / (view["uh"] * w) - 1) > 0.08:
            return None
    if not idle:
        return w, h
    cols, frames = view["cols"], view["frames"]
    if not (1 <= cols <= 16 and 2 <= frames <= 144 and 200 <= view["ms"] <= 15_000):
        return None
    sheet = w * cols, h * ((frames + cols - 1) // cols)
    return sheet if max(sheet) <= 3072 else None


class FigureStore:
    """Load only metadata at startup. The index is the complete allowlist for HTTP reads."""

    def __init__(self, root: Path, *, include_deploy: bool = False):
        self._lock = Lock()
        self.actors: dict[str, dict] = {}
        self._sheets: dict[str, tuple[Path, tuple[int, int]]] = {}
        index = _index(root, ("weishu-figures/1", "weishu-figures/2"))
        grounded = index.get("schema") == "weishu-figures/2"
        names = ("front", "back", "idle", "idleBack") if grounded else ("front", "back", "idle")
        for actor, views in index.get("actors", {}).items():
            if (
                not _ACTOR.fullmatch(actor)
                or not isinstance(views, dict)
                or not views.keys() <= set(names)
            ):
                continue
            accepted = {}
            for name in names:
                if name == "idleBack" and "back" not in accepted:
                    continue
                view = views.get(name)
                size = _size(view, name in ("idle", "idleBack"), grounded=grounded)
                if size and self._register(root, view["key"], size):
                    accepted[name] = view
                elif name == "front":
                    break
            if accepted:
                self.actors[actor] = accepted
        if include_deploy and grounded and self.actors:
            self._add_deployments(root.parent / "user.deploy")

    def _register(self, root: Path, key: str, size: tuple[int, int]) -> bool:
        # An identical digest may be shared but can never change size or redirect a base image.
        return self._sheets.setdefault(key, (root, size))[1] == size

    def _add_deployments(self, root: Path) -> None:
        # The optional pack can extend existing, grounded poses only. It cannot
        # introduce actors, change a still/idle, or supply a path to the reader.
        actions = _index(root, ("weishu-deploy/1",)).get("actors", {})
        for actor, accepted in self.actors.items():
            views = actions.get(actor)
            if not isinstance(views, dict) or not views.keys() <= {"deploy", "deployBack"}:
                continue
            for name, pose in (("deploy", "front"), ("deployBack", "back")):
                if pose not in accepted or name not in views:
                    continue
                view = views[name]
                size = _size(view, True, grounded=True)
                if size and self._register(root, view["key"], size):
                    accepted[name] = view

    def get(self, key: str) -> bytes | None:
        if not isinstance(key, str) or key not in self._sheets:
            return None
        root, size = self._sheets[key]
        # Bound temporary memory for large sheets under the threaded HTTP server.
        with self._lock:
            if not _directory(root):
                return None
            data = _read(root / f"{key}.png", 20 * _MIB)
            if (
                len(data) < 24
                or struct.unpack_from(">II", data, 16) != size
                or hashlib.sha256(data).hexdigest() != key
                or not _valid_png(data, max(size))
            ):
                return None
            return data
