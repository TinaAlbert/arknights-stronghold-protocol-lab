"""Inert input documents for offline validation. Never load code, paths or adapters from data."""

from __future__ import annotations

import gzip
import json
import math
from pathlib import Path

TRACE = "weishu-trace/1"
TREE = "weishu-action-tree/1"
SESSION = "weishu-session/1"
REPLAY = "weishu-replay/1"
SEQUENCE = "weishu-agent/1"
MAX_BYTES = 256 * 1024 * 1024


class BadRecord(ValueError):
    def __init__(self, code, message, *, unknown=False, **where):
        super().__init__(message)
        self.unknown = unknown
        self.issue = {"code": code, "message": message, **where}


def _object(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise BadRecord("duplicate_key", f"JSON 字段重复：{key[:60]}")
        obj[key] = value
    return obj


def _strict(value):
    if isinstance(value, dict):
        for k, v in value.items():
            if type(k) is not str:
                raise BadRecord("invalid_json", "对象键必须是字符串")
            k.encode("utf-8")
            _strict(v)
    elif isinstance(value, list):
        for item in value:
            _strict(item)
    elif isinstance(value, str):
        value.encode("utf-8")
    elif (
        value is not None
        and type(value) not in (int, bool)
        and not (type(value) is float and math.isfinite(value))
    ):
        raise BadRecord("invalid_json", "只接受有限数值和标准 JSON 字段")


def _jsonl(text):
    doc = None
    for i, line in enumerate(text.split("\n"), 1):
        if not line.strip():
            continue
        try:
            item = json.loads(line, object_pairs_hook=_object)
        except json.JSONDecodeError as exc:
            raise BadRecord("invalid_json", f"第 {i} 行 JSON 解析失败") from exc
        if not isinstance(item, dict) or not isinstance(item.get("data"), dict):
            raise BadRecord("invalid_jsonl", f"第 {i} 行不是操作树记录")
        kind, data = item.get("type"), item["data"]
        if doc is None and kind == "meta" and not ({"nodes", "routes"} & data.keys()):
            if data.get("format") != TREE:
                raise BadRecord("unknown_format", "JSON Lines 需要操作树元数据")
            doc = dict(data, nodes=[], routes=[])
        elif doc is not None and kind in ("node", "route"):
            doc[kind + "s"].append(data)
        else:
            raise BadRecord("invalid_jsonl", f"第 {i} 行需要唯一的元数据或有效节点、路线")
    if doc is None:
        raise BadRecord("empty_input", "空记录")
    return doc


def load_record(source):
    """Decode paths or accept JSON-shaped Python input without changing the original."""
    size = 0
    if isinstance(source, (str, Path)):
        path = Path(source)
        if path.is_dir():
            path = path / "checkpoint.json"
        if path.stat().st_size > MAX_BYTES:
            raise BadRecord("size_limit", "文件超过 256 MiB", unknown=True)
        with path.open("rb") as raw:
            if raw.peek(2)[:2] == b"\x1f\x8b":
                with gzip.GzipFile(fileobj=raw) as stream:
                    payload = stream.read(MAX_BYTES + 1)
            else:
                payload = raw.read(MAX_BYTES + 1)
        size = len(payload)
        if size > MAX_BYTES:
            raise BadRecord("size_limit", "解压后超过 256 MiB", unknown=True)
        text = payload.decode("utf-8-sig")
        if path.name.lower().removesuffix(".gz").endswith(".jsonl"):
            source = _jsonl(text)
        else:
            source = json.loads(text, object_pairs_hook=_object)
    if isinstance(source, list):
        source = {"actions": source}
    if not isinstance(source, dict):
        raise BadRecord("invalid_record", "需要记录对象或从开局开始的动作数组")
    _strict(source)
    if source.get("format") == REPLAY and size > 256 * 1024:
        raise BadRecord("size_limit", "原局回放超过 256 KiB")
    return source


def simple_tree(rows):
    """Parent links only. An invalid incoming action is isolated during replay."""
    if not isinstance(rows, list) or not rows:
        raise BadRecord("invalid_tree", "需要至少一个根节点")
    nodes = {}
    root = None
    for row in rows:
        if not isinstance(row, dict) or row.keys() != {"id", "parent", "action"}:
            raise BadRecord("invalid_tree", "轻量节点应包含且仅包含 id、parent、action")
        uid, parent = row["id"], row["parent"]
        if not isinstance(uid, str) or not uid or uid in nodes:
            raise BadRecord("invalid_tree", "节点 id 需为不重复的非空字符串", node=uid)
        if parent is None:
            if root is not None or row["action"] is not None:
                raise BadRecord("invalid_tree", "需要唯一无动作的根节点", node=uid)
            root = uid
        elif not isinstance(parent, str):
            raise BadRecord("invalid_tree", "父节点 id 应为字符串", node=uid)
        nodes[uid] = dict(row, children=[])
    if root is None:
        raise BadRecord("invalid_tree", "缺少根节点")
    for uid, row in nodes.items():
        if uid != root:
            if row["parent"] not in nodes:
                raise BadRecord("invalid_tree", "父节点不存在", node=uid)
            nodes[row["parent"]]["children"].append(uid)
    stack = [root]
    seen = set()
    while stack:
        uid = stack.pop()
        seen.add(uid)
        stack.extend(nodes[uid]["children"])
    if len(seen) != len(nodes):
        raise BadRecord(
            "invalid_tree", "节点未连到根，存在环", node=next(k for k in nodes if k not in seen)
        )
    return root, nodes
