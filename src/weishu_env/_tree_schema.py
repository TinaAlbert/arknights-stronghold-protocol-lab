"""Structural checks for a decoded public action tree, independent of the engine."""

import re
from datetime import datetime


class TreeError(ValueError):
    """The entire document is unusable, even if some paths look valid."""

    def __init__(self, message: str, *, node: str | None = None, route: str | None = None):
        super().__init__(message)
        self.node = node
        self.route = route


# Required fields only. Additional fields are allowed within the same format version.
_NULLABLE_TEXT = (str, type(None))
_META = {
    "format": str,
    "exportedAt": str,
    "catalog": dict,
    "root": str,
    "current": str,
    "activeRoute": str,
    "nodes": list,
    "routes": list,
}
_NODE = {
    "parent": _NULLABLE_TEXT,
    "children": list,
    "depth": int,
    "route": str,
    "round": int,
    "kind": str,
    "label": str,
    "actor": _NULLABLE_TEXT,
    "visited": bool,
    "visible": bool,
    "action": (list, type(None)),
    "actionLabel": _NULLABLE_TEXT,
    "frame": dict,
}
_EDGE = {k: v for k, v in _NODE.items() if k != "action"}
_FRAME = {"index": int, "round": int, "phase": str, "done": bool}
_ROUTE = {
    "base": _NULLABLE_TEXT,
    "fork": _NULLABLE_TEXT,
    "tip": str,
    "seenThrough": int,
    "settings": dict,
}
_SETTINGS = {
    "mode": str,
    "steps": int,
    "seed": int,
    "band": str,
    "engineVersion": str,
    "ruleVersion": str,
}
_TIMESTAMP = re.compile(
    r"\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)",
    re.ASCII,
)


def _fields(record, spec, name, **where):
    for field, expected in spec.items():
        if field not in record:
            raise TreeError(f"{name}缺少 {field} 字段", **where)
        value = record[field]
        if not isinstance(value, expected):
            raise TreeError(f"{name}的 {field} 类型不符", **where)
        if expected is int:
            minimum = -1 if field == "seenThrough" else 0
            if type(value) is not int or value < minimum:
                raise TreeError(f"{name}的 {field} 必须是大于等于 {minimum} 的整数", **where)


def _index(rows, prefix, name):
    if not rows:
        raise TreeError(f"{name}列表为空")
    result = {}
    for i, row in enumerate(rows):
        key = row.get("id") if isinstance(row, dict) else None
        if not isinstance(key, str) or not re.fullmatch(prefix + "[0-9]+", key):
            raise TreeError(f"第 {i + 1} 个{name}的 id 无效")
        if key in result:
            where = {"node": key} if prefix == "n" else {"route": key}
            raise TreeError(f"{name}编号重复", **where)
        result[key] = row
    return result


def _check_routes(routes, nodes, root):
    for rid, route in routes.items():
        _fields(route, _ROUTE, "路线", route=rid)
        _fields(route["settings"], _SETTINGS, "路线设置", route=rid)
        base, fork, tip = route["base"], route["fork"], route["tip"]
        if base is None:
            if fork is not None or nodes[root].get("route") != rid:
                raise TreeError("初始路线必须拥有根节点且没有分叉点", route=rid)
        elif base not in routes or fork not in nodes:
            raise TreeError("来源路线或分叉点不存在", route=rid, node=fork)
        if tip not in nodes or nodes[tip].get("route") != rid:
            raise TreeError("路线的末端节点不存在或归属错误", route=rid, node=tip)
        steps = route["settings"]["steps"]
        if nodes[tip].get("depth") != steps or route["seenThrough"] > steps:
            raise TreeError("路线步数、末端深度或已展示前缀不一致", route=rid, node=tip)

    # All chains must reach the one initial route, even for forks at the same depth.
    checked = set()
    for rid in routes:
        cursor = rid
        chain = set()
        while cursor is not None and cursor not in checked:
            if cursor in chain:
                raise TreeError("路线来源形成环", route=cursor)
            chain.add(cursor)
            cursor = routes[cursor]["base"]
        checked.update(chain)


def _walk(nodes, routes, root, defer_actions):
    # A subtree occupies one half-open interval in preorder. No per-route paths.
    # Reserve the end marker on discovery so a node cannot enter the stack twice.
    start, stop = {}, {root: None}
    stack = [(root, None)]
    while stack:
        nid, parent = stack.pop()
        if nid is None:
            stop[parent] = len(start)
            continue
        n = nodes[nid]
        # Replay can quarantine malformed incoming actions without losing siblings.
        fields = _NODE if not defer_actions or parent is None else _EDGE
        _fields(n, fields, "节点", node=nid)
        rid = n["route"]
        _fields(n["frame"], _FRAME, "公开帧", node=nid, route=rid)
        if rid not in routes:
            raise TreeError("节点所属路线不存在", node=nid, route=rid)
        depth = 0 if parent is None else nodes[parent]["depth"] + 1
        if n["parent"] != parent or n["depth"] != depth:
            raise TreeError("父子关系或深度不一致", node=nid, route=rid)
        action = n.get("action")
        if parent is None:
            if action is not None:
                raise TreeError("根节点不能有入边动作", node=nid, route=rid)
        elif not defer_actions and (not action or not isinstance(action[0], str)):
            raise TreeError("非根节点需要以字符串开头的动作数组", node=nid, route=rid)
        elif rid != nodes[parent]["route"] and routes[rid]["fork"] != parent:
            raise TreeError("路线的首个自有节点没有接在分叉点后", node=nid, route=rid)

        start[nid] = len(start)
        stack.append((None, nid))
        for child in n["children"]:
            if not isinstance(child, str) or child not in nodes:
                raise TreeError("子节点编号无效或不存在", node=nid, route=rid)
            if child in stop:
                raise TreeError("子节点重复或父子关系形成环", node=child, route=rid)
            stop[child] = None
            stack.append((child, nid))
    if len(start) != len(nodes):
        missing = next(nid for nid in nodes if nid not in start)
        raise TreeError("有节点无法从根节点到达", node=missing)
    return start, stop


def check_tree(doc: dict, *, defer_actions: bool = False) -> None:
    """Validate structure only. The replay checks actual actions and public state."""
    if not isinstance(doc, dict):
        raise TreeError("操作树必须是对象")
    _fields(doc, _META, "操作树")
    if doc["format"] != "weishu-action-tree/1":
        raise TreeError("不支持的操作树格式")
    if not {"bands", "operatorBook", "modes"} <= doc["catalog"].keys():
        raise TreeError("共享图鉴缺少必要字段")
    try:
        if not _TIMESTAMP.fullmatch(doc["exportedAt"]):
            raise ValueError
        datetime.fromisoformat(doc["exportedAt"].upper())
    except ValueError:
        raise TreeError("exportedAt 必须是带时区的有效日期时间") from None

    nodes = _index(doc["nodes"], "n", "节点")
    routes = _index(doc["routes"], "r", "路线")
    root, current, active = doc["root"], doc["current"], doc["activeRoute"]
    if root not in nodes:
        raise TreeError("根节点不存在", node=root)
    if current not in nodes or active not in routes:
        raise TreeError("当前节点或当前路线不存在", node=current, route=active)
    _check_routes(routes, nodes, root)
    start, stop = _walk(nodes, routes, root, defer_actions)

    def on_route(nid, rid):
        return start[nid] <= start[routes[rid]["tip"]] < stop[nid]

    if not on_route(current, active):
        raise TreeError("当前节点不在当前路线上", node=current, route=active)
    for rid, route in routes.items():
        # A branch can start on a shared prefix owned by an earlier route.
        if route["base"] is not None and not on_route(route["fork"], route["base"]):
            raise TreeError("分叉点不在来源路线上", node=route["fork"], route=rid)
    for nid, n in nodes.items():
        if not on_route(nid, n["route"]):
            raise TreeError("节点不在所属路线的路径上", node=nid, route=n["route"])
