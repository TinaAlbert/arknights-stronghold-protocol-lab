"""Read-only catalog of local model runs and saved comparisons. Browser inputs are never file names."""

from __future__ import annotations

import gzip
import hashlib
import io
import os
import re
import stat
from contextlib import contextmanager
from pathlib import Path
from zlib import error as CompressionError

from . import model_play, viewer_archive, viewer_models
from .rules import verify_rules
from .rules._bundle import fingerprint, is_digest, parse_json
from .session import DEFAULT_DATA_DIR
from .training_metrics import validate_run_id
from .viewer_rules import ViewerError, saved_version
from .viewer_runs import DEFAULT_BAND

_REJECTED = (
    OSError,
    EOFError,
    CompressionError,
    ValueError,
    KeyError,
    IndexError,
    TypeError,
    AttributeError,
    RecursionError,
    OverflowError,
)
_LIMIT = 4 * 1024 * 1024


def _require(condition):
    if not condition:
        raise ValueError("记录格式或校验不符")


def _directory(path: Path, *, optional=False):
    # Called on each component before descending. A junction can be a directory on Windows.
    try:
        info = path.lstat()
    except FileNotFoundError:
        if optional:
            return False
        raise
    _require(stat.S_ISDIR(info.st_mode) and not path.is_junction() and not path.is_symlink())
    try:
        (path / "failure.json").lstat()
    except FileNotFoundError:
        return True
    raise ValueError("未完成的记录")


def _read(path: Path, limit=_LIMIT) -> bytes:
    info = path.lstat()
    _require(
        stat.S_ISREG(info.st_mode)
        and info.st_nlink == 1
        and not path.is_symlink()
        and 0 < info.st_size <= limit
        and not (getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    )
    with path.open("rb") as stream:
        _require(os.path.samestat(info, os.fstat(stream.fileno())))
        data = stream.read(info.st_size + 1)
    _require(len(data) == info.st_size)
    return data


def _observations(raw, indices):
    """Read only selected public rows, bounding line length and total inflation."""
    end = max(indices)
    _require(type(end) is int and 0 <= end <= 1024)
    result = {}
    size = 0
    with gzip.GzipFile(fileobj=io.BytesIO(raw), mode="rb") as stream:
        for i in range(end + 1):
            line = stream.readline(_LIMIT + 1)
            size += len(line)
            _require(0 < len(line) <= _LIMIT and size <= 32 * _LIMIT)
            if i in indices:
                result[i] = parse_json(line, "observation")
    return result


def _json(path: Path, inventory=None):
    raw = _read(path)
    if inventory is not None:
        root, files = inventory
        files[path.relative_to(root).as_posix()] = _sha(raw)
    return parse_json(raw, path.name)


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _clean(text):
    _require(
        isinstance(text, str)
        and 0 < len(text) <= 120
        and text.isprintable()
        and not set(text).intersection("/\\:<>&")
    )
    return text


def _seed(number):
    _require(type(number) is int and 0 <= number < 2**32)
    return number


def _version(doc):
    identity = (doc["rules_version"], doc["engine_sha256"])
    _require(all(is_digest(k) for k in identity))
    return identity


def _checkpoint(cp, digest, versions, mode, seed):
    _require(cp["format"] == "weishu-session/1" and _version(cp) == versions)
    _require(cp["digest"] == digest == fingerprint({k: v for k, v in cp.items() if k != "digest"}))
    events = cp["events"]
    _require(isinstance(events, list) and 1 <= len(events) <= 2049)
    reset = events[0]["request"]
    _require(
        reset["op"] == "reset"
        and _seed(reset["seed"]) == _seed(seed)
        and reset["mode"] == mode
        and reset["seats"] == 1
    )
    moves = []
    for i, event in enumerate(events):
        req = event["request"]
        _require(is_digest(event["receipt"]) and "session" not in req)
        if i:
            _require(req["op"] in ("step", "clone"))
            if req["op"] == "step":
                move = req["action"] if "action" in req else ["layout", req["layout"]]
                _require(isinstance(move, list) and move and isinstance(move[0], str))
                moves.append(move)
    _require(len(moves) <= 1024)
    opening = next((a[1] for a in moves if a[0] == "pickBand"), None)
    return opening, moves


class _Library:
    def __init__(self, viewer, requested=None):
        self.viewer = viewer
        self.root = viewer_archive._PROJECT / "outputs"
        self.requested = requested
        self.rows = {}
        self.skipped = 0
        self.models_limited = False
        self.rules = {viewer._base.digest: viewer._base}

    @contextmanager
    def _guard(self):
        try:
            yield
        except _REJECTED:
            self.skipped += 1

    def _token(self, folder, receipt):
        return fingerprint({"record": folder.relative_to(self.root).as_posix(), "receipt": receipt})

    def _needed(self, folder, digest):
        return self.requested is None or self.requested == self._token(folder, digest)

    def _row(
        self,
        folder,
        digest,
        group,
        mode,
        seed,
        steps,
        win,
        opening,
        title,
        detail,
        priority,
        versions,
    ):
        _require(type(steps) is int and 0 <= steps <= 1024 and (win is None or type(win) is bool))
        _require(
            isinstance(mode, str)
            and mode.startswith("mode_single_")
            and mode in self.viewer.catalog.modes
        )
        label = (
            "未选开局"
            if group == "saved" and opening is None
            else _clean(self.rules[versions[0]].catalog.rows[opening]["name"])
        )
        token = self._token(folder, digest)
        row = {
            "id": token,
            "title": f"{label} · {title}",
            "detail": _clean(detail),
            "group": group,
            "seed": _seed(seed),
            "steps": steps,
            "opening": label,
            "mode": mode,
            "win": win,
            "priority": priority,
        }
        return token, (row, folder / "checkpoint.json")

    def _saved(self, folder):
        raw = _read(folder / "manifest.json")
        _require(_sha(raw) == folder.name)
        meta = parse_json(raw, "manifest.json")
        _require(meta["format"] == "weishu-branch/1" and meta["source"] == "offline_simulation")
        from .viewer_trial import archived_trial

        viewer_models.archived_origin(meta)
        archived_trial(meta)
        _require(
            meta["intervention"] == "manual_single_action"
            and meta["parent_digest"] != meta["child_digest"]
        )
        versions = _version(meta)
        if not any(
            self._needed(folder / side, meta[side + "_digest"]) for side in ("parent", "child")
        ):
            return
        version = versions[0]
        if version not in self.rules:
            _require(self.viewer.data_dir == DEFAULT_DATA_DIR.resolve())
            source = saved_version(version)
            _require(source is not None and verify_rules(source) == version)
            self.rules[version] = self.viewer._context_for(source)

        def content(name):
            # All callers use fixed archive member names, never a name from an imported manifest.
            raw = _read(folder / name, 64 * _LIMIT if name.endswith(".gz") else _LIMIT)
            _require(_sha(raw) == meta["file_sha256"][name])
            return raw

        choices = parse_json(content("choices.json"), "choices")["decision"]
        outcomes = parse_json(content("outcomes.json"), "outcomes")
        i = meta["index"]
        _require(type(i) is int and 0 <= i < 1024)
        local = {}
        base = None
        for side, caption in (("parent", "原选择"), ("child", "改选")):
            sub = folder / side
            _directory(sub)
            digest = meta[side + "_digest"]
            view = _observations(content(f"{side}/observations.jsonl.gz"), {i})[i]
            _require(view["step"] == i)
            cp = parse_json(content(f"{side}/checkpoint.json"), "checkpoint")
            key, moves = _checkpoint(cp, digest, versions, meta["mode"], meta["seed"])
            _require(i <= len(moves) and (side == "parent" or i < len(moves)))
            selected = moves[i] if i < len(moves) else None
            decision = choices[side]
            _require(decision["step"] == i and decision["selected"] == selected)
            if side == "parent":
                base = moves[:i]
            else:
                _require(base == moves[:i] and choices["parent"]["selected"] != selected)
            outcome = outcomes[side]
            _require(outcome["steps"] == len(moves) and type(outcome["done"]) is bool)
            win = outcome["result"]["victory"] if outcome["done"] else None
            label = (
                self.rules[version].projector.action_label(selected, view)
                if selected
                else "记录到此"
            )
            if key is None and "model_origin" not in meta:
                pool = meta["allowed_bands"]
                key = DEFAULT_BAND if DEFAULT_BAND in pool else pool[0]
            token, row = self._row(
                sub,
                digest,
                "saved",
                meta["mode"],
                meta["seed"],
                len(moves),
                win,
                key,
                "已存对照",
                f"第 {i + 1} 步 · {caption} · {label}",
                1000,
                versions,
            )
            local[token] = row
        self.rows.update(local)

    def _models(self, filters=None):
        indexed = []
        candidates, self.models_limited, skipped = viewer_models.candidates(
            self.viewer, self.requested, filters
        )
        self.skipped += skipped
        for token, folder in candidates:
            with self._guard():
                doc = model_play.read_model_episode(folder)
                if filters:
                    _require(all(doc[key] == value for key, value in filters.items()))
                version, _ = _version(doc)
                if version == self.viewer._base.digest:
                    pool = self.viewer.catalog.resolve(doc["allowed_bands"], doc["mode"])
                    _require(list(pool) == doc["allowed_bands"])
                    label = (
                        _clean(self.viewer.catalog.rows[doc["band"]]["name"])
                        if doc["band"]
                        else "未选开局"
                    )
                else:
                    # Do not hash or load a full rule pack for every row in a browser list.
                    _require(self.viewer.data_dir == DEFAULT_DATA_DIR.resolve())
                    _require(saved_version(version) is not None)
                    label = "其他版本开局" if doc["band"] else "未选开局"
                status = "截断" if doc["truncated"] else "已结算"
                row = {
                    "id": token,
                    "group": "models",
                    "title": f"{label} · {doc['model_version']}",
                    "detail": f"{doc['run_id']} · 更新 {doc['update']} · {status}",
                    "runId": doc["run_id"],
                    "update": doc["update"],
                    "modelVersion": doc["model_version"],
                    "weightsSha256": doc["weights_sha256"],
                    "rulesVersion": version,
                    "truncated": doc["truncated"],
                    "steps": doc["steps"],
                    "mode": doc["mode"],
                    "seed": doc["seed"],
                    "opening": label,
                    "win": doc["victory"],
                    "priority": 900,
                }
                indexed.append((doc["created_utc"], token, row, folder / "checkpoint.json"))
        for _, token, row, path in sorted(indexed, reverse=True):
            self.rows[token] = (row, path)

    def collect(self):
        # Only the user's saved comparisons and their explicitly configured model games.
        with self._guard():
            self._models()
        if self.requested in self.rows:
            return self
        with self._guard():
            if not _directory(self.root, optional=True):
                return self
            folder = self.root / "branches"
            if not _directory(folder, optional=True):
                return self
            for path in sorted(folder.iterdir()):
                if is_digest(path.name):
                    with self._guard():
                        _directory(path)
                        self._saved(path)
                if self.requested in self.rows:
                    break
        return self


def _index(viewer, requested=None):
    return getattr(type(viewer), "record_index", _Library)(viewer, requested).collect()


def _listing(found) -> dict:
    rows = [row for row, _ in found.rows.values()]
    rows.sort(key=lambda r: -r["priority"])
    response = {"rows": rows, "skipped": found.skipped}
    if found.models_limited:
        response["modelsLimited"] = True
    return response


def records(viewer) -> dict:
    """Publish display fields only. No import paths, actions, model inputs or private handles."""
    return _listing(_index(viewer))


def model_records(viewer, run, update=None, *, weights=None, rules=None) -> dict:
    """Filter model publications before applying the result cap. Never open saved branches."""
    try:
        validate_run_id(run)
    except ValueError as exc:
        raise ViewerError("请使用有效的实验标识。") from exc
    filters = {"run_id": run}
    if update is not None:
        if (
            not isinstance(update, str)
            or not re.fullmatch(r"0|[1-9][0-9]{0,15}", update)
            or int(update) >= 2**53
        ):
            raise ViewerError("更新次数须为非负安全整数。")
        filters["update"] = int(update)
    for key, digest in (("weights_sha256", weights), ("rules_version", rules)):
        if digest is not None:
            if not is_digest(digest):
                raise ViewerError("权重和规则须使用完整的小写 SHA-256 摘要。")
            filters[key] = digest
    found = _Library(viewer)
    with found._guard():
        found._models(filters)
    return _listing(found)


def record_path(viewer, record_id: str) -> Path:
    """Revalidate a current local record. The caller then replays the exact simulator receipts."""
    if not is_digest(record_id):
        raise ViewerError("请从本机记录库选择记录。", 400)
    selected = _index(viewer, record_id).rows.get(record_id)
    if selected is None:
        raise ViewerError("记录已变更、缺失或核验未通过，请刷新记录库。", 404)
    viewer_archive._local(selected[1])
    return selected[1]
