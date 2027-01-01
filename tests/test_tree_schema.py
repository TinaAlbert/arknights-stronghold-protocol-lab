"""Only structural properties, independent of rule packs and native simulation."""

from copy import deepcopy

import pytest

from weishu_env._tree_schema import TreeError, check_tree


def _node(i, parent, depth, route):
    return {
        "id": f"n{i}",
        "parent": parent,
        "children": [],
        "route": route,
        "depth": depth,
        "round": 1,
        "kind": "end" if parent else "root",
        "label": "测试",
        "actor": None,
        "visited": i == 0,
        "visible": True,
        "action": ["end"] if parent else None,
        "actionLabel": None,
        "frame": {"index": depth, "round": 1, "phase": "prep", "done": False},
    }


def _route(tip, base=None, fork=None):
    return {
        "id": tip["route"],
        "tip": tip["id"],
        "base": base,
        "fork": fork,
        "seenThrough": tip["depth"],
        "settings": {
            "mode": "mode",
            "steps": tip["depth"],
            "seed": 1,
            "band": "band",
            "engineVersion": "E",
            "ruleVersion": "R",
        },
    }


@pytest.fixture
def tree():
    # r1 forks at n1, r2 edits r1 at the earlier shared root, r3 extends r2's tip.
    nodes = [_node(0, None, 0, "r0")]
    for parent, rid in [(0, "r0"), (1, "r0"), (1, "r1"), (3, "r1"), (0, "r2"), (5, "r3")]:
        p = nodes[parent]
        n = _node(len(nodes), p["id"], p["depth"] + 1, rid)
        p["children"].append(n["id"])
        nodes.append(n)
    return {
        "format": "weishu-action-tree/1",
        "exportedAt": "2027-01-01T12:01:02.345Z",
        "catalog": {"bands": [], "operatorBook": {}, "modes": []},
        "nodes": nodes,
        "routes": [
            _route(nodes[2]),
            _route(nodes[4], "r0", "n1"),
            _route(nodes[5], "r1", "n0"),
            _route(nodes[6], "r2", "n5"),
        ],
        "root": "n0",
        "current": "n0",
        "activeRoute": "r2",
    }


def test_shared_forks_and_extensions_in_any_order(tree):
    tree.update(extra={"future": True}, exportedAt="2027-01-01T20:01:02+08:00")
    tree["nodes"].reverse()
    tree["routes"].reverse()
    tree["routes"][0]["settings"]["future"] = []
    original = deepcopy(tree)
    assert check_tree(tree) is None
    assert tree == original


def test_action_contents_and_frames_are_for_replay(tree):
    n = tree["nodes"][1]
    n["action"] = ["unknown", False, {"new": [3]}]
    n["frame"].update(index=9, done=True)
    tree["routes"][1]["settings"].update(engineVersion="other", seed=9, band="other")
    check_tree(tree)


def test_deep_chain_of_routes_and_single_root(tree):
    root = tree["nodes"][0]
    root["children"] = []
    tree.update(nodes=[root], routes=[_route(root)], activeRoute="r0")
    check_tree(tree)
    parent = root
    for i in range(1, 4001):
        node = _node(i, parent["id"], i, f"r{i}")
        parent["children"].append(node["id"])
        tree["nodes"].append(node)
        tree["routes"].append(_route(node, parent["route"], parent["id"]))
        parent = node
    tree["routes"].reverse()
    check_tree(tree)


@pytest.mark.parametrize(
    ("path", "bad"),
    [
        (("format",), "weishu-action-tree/2"),
        (("exportedAt",), "2027-02-29T12:01:02Z"),
        (("exportedAt",), "2027-01-01T12:01:02"),
        (("catalog",), {"bands": [], "modes": []}),
        (("nodes",), []),
        (("routes",), [None]),
        (("root",), "n1"),
        (("current",), "n3"),
        (("activeRoute",), "r99"),
        (("nodes", 0, "action"), ["buy"]),
        (("nodes", 0, "parent"), "n1"),
        (("nodes", 0, "children"), ["n1", "n1", "n5"]),
        (("nodes", 0, "children"), ["n1", []]),
        (("nodes", 0, "children"), ["n1", "n99"]),
        (("nodes", 0, "children"), ["n1"]),
        (("nodes", 1, "children"), ["n0", "n2", "n3"]),
        (("nodes", 1, "parent"), None),
        (("nodes", 1, "depth"), True),
        (("nodes", 1, "depth"), 2),
        (("nodes", 1, "route"), "r3"),
        (("nodes", 1, "route"), "r99"),
        (("nodes", 1, "visible"), 0),
        (("nodes", 1, "visited"), None),
        (("nodes", 1, "action"), None),
        (("nodes", 1, "action"), []),
        (("nodes", 1, "action"), [1]),
        (("nodes", 1, "frame", "done"), 1),
        (("nodes", 1, "frame", "index"), -1),
        (("nodes", 1, "frame", "phase"), []),
        (("nodes", 1, "frame", "round"), False),
        (("nodes", 2, "id"), "n０"),
        (("nodes", 2, "id"), "n1"),
        (("routes", 1, "id"), "r0"),
        (("routes", 1, "base"), "r99"),
        (("routes", 1, "base"), "r2"),
        (("routes", 1, "fork"), "n0"),
        (("routes", 1, "fork"), None),
        (("routes", 1, "tip"), "n2"),
        (("routes", 1, "tip"), "n99"),
        (("routes", 1, "seenThrough"), -2),
        (("routes", 1, "seenThrough"), 4),
        (("routes", 1, "settings", "steps"), 1),
        (("routes", 1, "settings", "seed"), True),
        (("routes", 1, "settings", "engineVersion"), None),
        (("routes", 3, "base"), "r1"),
    ],
)
def test_reject_malformed_tree(tree, path, bad):
    record = tree
    for key in path[:-1]:
        record = record[key]
    record[path[-1]] = bad
    with pytest.raises(TreeError, match="[\u4e00-\u9fff]"):
        check_tree(tree)


def test_node_may_not_be_left_out_of_its_route(tree):
    tree["routes"][0] = _route(tree["nodes"][1])
    with pytest.raises(TreeError) as error:
        check_tree(tree)
    assert (error.value.node, error.value.route) == ("n2", "r0")


def test_nullable_fields_still_required(tree):
    del tree["routes"][0]["base"]
    with pytest.raises(TreeError, match="base") as error:
        check_tree(tree)
    assert (error.value.node, error.value.route) == (None, "r0")
