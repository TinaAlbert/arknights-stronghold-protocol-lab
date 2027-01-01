"""Bounded batch history. Only a verified replay enters the interactive viewer."""

from __future__ import annotations

import json
import re
import secrets
import zlib
from collections import OrderedDict
from io import BytesIO
from threading import Lock
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from .viewer_rules import ViewerError
from .viewer_runs import encode

FORMAT = "weishu-viewer-batch/1"
MAX_GAMES = 100
_TOKEN = re.compile("[0-9a-f]{32}")
_MAX_RECORD = 1024 * 1024
_TRIAL = (
    "name",
    "kind",
    "control",
    "length",
    "decisions",
    "firstStep",
    "reason",
    "detail",
    "meanMs",
    "p95Ms",
)
_MODEL = (
    "runId",
    "update",
    "modelVersion",
    "weightsSha256",
    "meanMs",
    "p95Ms",
    "steps",
    "truncated",
    "createdUtc",
)


def _public(item, keys):
    return {k: item[k] for k in keys if k in item} if item else None


def _summary(state, checkpoint):
    """Project setup and provenance only. No frame snapshots, controller handles or weights."""
    opening, last = state["frames"][0], state["frames"][-1]
    trial = _public(state.get("trial"), _TRIAL)
    selection = state.get("mapSelection")
    return {
        **{
            k: state[k]
            for k in (
                "band",
                "bandName",
                "mode",
                "seed",
                "steps",
                "done",
                "victory",
                "outcome",
                "ruleVersion",
                "engineVersion",
                "bandPool",
                "preferences",
                "customRules",
                "customPatch",
            )
        },
        "baseRuleVersion": state.get("baseRuleVersion"),
        "bandConfirmed": any(
            e["request"].get("action") == ["pickBand", state["band"]] for e in checkpoint["events"]
        ),
        "openingDraw": state.get("openingDraw"),
        "map": opening["map"],
        "mapName": opening["map_name"],
        "mapSelection": selection,
        "requestedSeed": selection["requestedSeed"] if selection else state["seed"],
        "continuation": state.get("continuation"),
        "trial": trial,
        "trialOrigin": _public(state.get("trialOrigin"), _TRIAL),
        "modelOrigin": _public(state.get("model") or state.get("modelOrigin"), _MODEL),
        "detail": trial.get("detail") if trial else None,
        "result": last.get("result") if state["done"] else None,
        "receipt": checkpoint["digest"],
    }


class BatchShelf:
    """Keep private rule locations separate from immutable, portable game records."""

    def __init__(self, capacity=256):
        self.capacity = capacity
        self._lock = Lock()
        self._items = OrderedDict()

    def capture(self, state, checkpoint, rules):
        summary = _summary(state, checkpoint)
        record = encode({"summary": summary, "checkpoint": checkpoint})
        # Bound each entry before compression. A large game cannot evict the rest of its batch.
        if len(record) > _MAX_RECORD or self.capacity < 1:
            raise ViewerError("批量记录超出缓存容量，未保存本局。", 507)
        blob = zlib.compress(record, 1)
        token = secrets.token_hex(16)
        with self._lock:
            self._items[token] = (rules.data_dir, blob)
            if len(self._items) > self.capacity:
                self._items.popitem(last=False)
        return {"id": token, **summary}

    def _snapshot(self, ids):
        # Pin the whole selection under one lock, then release it before replay or compression.
        with self._lock:
            try:
                return [self._items[token] for token in ids]
            except (KeyError, TypeError) as exc:
                raise ViewerError("所选批量对局已过期，请重新运行。", 404) from exc

    def reopen(self, viewer, token):
        path, blob = self._snapshot([token])[0]
        record = json.loads(zlib.decompress(blob))
        summary, checkpoint = record["summary"], record["checkpoint"]
        meta = {}
        if draw := summary["openingDraw"]:
            meta["stored_draw"] = {k: v for k, v in draw.items() if k != "overridden"}
        trial = summary["trial"] or summary["trialOrigin"]
        if trial and trial["kind"] != "reference":
            meta["trial_origin"] = trial
        with viewer._exclusive():
            if base := summary["baseRuleVersion"]:
                meta["selected_base"] = viewer.selected_rules(base)
            rules = viewer._context_for(path)
            sim = viewer._connect(rules, expected=checkpoint["engine_sha256"])
            events = sim._validate(checkpoint)
            reset = events[0]["request"]
            # _produce checks the full prefix (including clone receipts) before publication.
            game = viewer._produce(
                rules,
                summary["band"],
                reset["seed"],
                reset["mode"],
                summary["bandPool"],
                summary["preferences"],
                prefix=events,
                pinned_session=sim,
                lineage=checkpoint["digest"],
                continuation=summary["continuation"],
                map_origin=summary["mapSelection"],
                model_origin=summary["modelOrigin"],
                **meta,
            )
            return {"id": game["id"], "steps": game["steps"]}

    def export(self, ids, fmt):
        if fmt not in ("zip", "jsonl"):
            raise ViewerError("请选择 ZIP 或 JSONL 格式。")
        if (
            not isinstance(ids, list)
            or not 1 <= len(ids) <= MAX_GAMES
            or not all(isinstance(t, str) and _TOKEN.fullmatch(t) for t in ids)
            or len(set(ids)) != len(ids)
        ):
            raise ViewerError("请选择 1 至 100 个不同的批量对局编号。")
        rows = self._snapshot(ids)
        output = BytesIO()
        if fmt == "jsonl":
            for index, (_, blob) in enumerate(rows, 1):
                record = json.loads(zlib.decompress(blob))
                output.write(encode({"format": FORMAT, "index": index, **record}) + b"\n")
            return output.getvalue(), "application/x-ndjson"

        games = []
        with ZipFile(output, "w") as archive:
            for index, (_, blob) in enumerate(rows, 1):
                record = json.loads(zlib.decompress(blob))
                name = f"games/{index:03d}/checkpoint.json"
                games.append({"index": index, "summary": record["summary"], "checkpoint": name})
                archive.writestr(ZipInfo(name), encode(record["checkpoint"]), ZIP_DEFLATED)
            manifest = {"format": FORMAT, "count": len(games), "games": games}
            archive.writestr(ZipInfo("manifest.json"), encode(manifest), ZIP_DEFLATED)
        return output.getvalue(), "application/zip"
