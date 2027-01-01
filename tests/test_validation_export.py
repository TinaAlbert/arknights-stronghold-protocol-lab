"""Reproduce history.js exports from live public frames without starting a web server."""

import gzip
import json
from contextlib import closing

import pytest

from weishu_env.session import DEFAULT_DATA_DIR, DEFAULT_EXECUTABLE
from weishu_env.validation import validate_record
from weishu_env.viewer_runs import Viewer

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        not DEFAULT_EXECUTABLE.is_file() or not (DEFAULT_DATA_DIR / "battle.json").is_file(),
        reason="requires local simcore and data/base",
    ),
]


def _export(*games):
    """Mirror ActionTree.add/documentData, including unvisited automatic continuations."""
    catalog = {"bands", "operatorBook", "modes", "terrainParameters"}
    tree = {
        "format": "weishu-action-tree/1",
        "exportedAt": "2027-01-01T00:00:00.000Z",
        "catalog": {k: v for k, v in games[0].items() if k in catalog},
        "root": "n0",
        "nodes": [],
        "routes": [],
    }
    paths = {}
    for game in games:
        branch = game["branch"]
        base, path = None, []
        if branch:
            base, parent_path = paths[branch["baseId"]]
            path = parent_path[: branch["index"] + 1]
        fork = path[-1]["id"] if path else None
        route = f"r{len(paths)}"
        first = len(path)
        for i in range(first, game["steps"] + 1):
            frame = game["frames"][i]
            before = game["frames"][i - 1] if i else {}
            action = before.get("nextAction")
            node = {
                "id": f"n{len(tree['nodes'])}",
                "parent": path[-1]["id"] if path else None,
                "children": [],
                "route": route,
                "depth": i,
                "round": before.get("round", frame["round"]),
                "kind": action[0] if action else "root",
                "label": (frame.get("action_label") or before["nextLabel"]) if i else "开局",
                "actor": "manual" if branch and i == first else before.get("actor"),
                "visited": i == first,
                "visible": i == first,
                "action": action,
                "actionLabel": before.get("nextLabel"),
                "frame": {
                    k: v for k, v in frame.items() if k not in {"nextAction", "nextLabel", "actor"}
                },
            }
            if path:
                path[-1]["children"].append(node["id"])
            path.append(node)
            tree["nodes"].append(node)
        paths[game["id"]] = route, path
        # Open each edit from the preceding route, then stop just after the last edit.
        seen = games[len(paths)]["branch"]["index"] + 1 if len(paths) < len(games) else first
        seen = max(first, seen)
        for node in path[: seen + 1]:
            node["visible"] = True
        tree["routes"].append(
            {
                "id": route,
                "base": base,
                "fork": fork,
                "tip": path[-1]["id"],
                "seenThrough": seen,
                "settings": {
                    k: v for k, v in game.items() if k not in catalog | {"id", "frames", "branch"}
                },
            }
        )
        tree.update(activeRoute=route, current=path[first]["id"])

    # Browser JSON.stringify serializes 2.0 as 2, including frame.funds.
    def browser_number(s):
        number = float(s)
        return int(number) if number.is_integer() else number

    return json.loads(json.dumps(tree), parse_float=browser_number)


@pytest.fixture(scope="module")
def exported():
    with closing(Viewer()) as viewer:
        base = viewer.run()
        buy = next(f["index"] for f in base["frames"][:-1] if f["nextAction"][0] == "buy")
        alternative = next(
            o["action"]
            for o in viewer.actions(buy, base["id"])["actions"]
            if o["kind"] == "buy" and not o["selected"]
        )
        edited = viewer.branch(base["id"], buy, alternative)
        # This route's direct source is the edit, but its actual fork is above that edit.
        band = next(f["index"] for f in edited["frames"] if f["phase"] == "band")
        earlier = viewer.branch(edited["id"], band, ["pickBand", "band_gain"])
        return _export(base, edited, earlier)


def _edges(nodes):
    return {n["id"]: (n["parent"], n["action"]) for n in nodes}


@pytest.mark.parametrize("suffix", [".jsonl", ".json.gz"])
def test_read_browser_export_with_branch_above_parent_fork(exported, tmp_path, suffix):
    path = tmp_path / ("操作树" + suffix)
    if suffix == ".jsonl":
        meta = {k: v for k, v in exported.items() if k not in {"nodes", "routes"}}
        with path.open("w", encoding="utf-8") as stream:
            for kind, entries in (
                ("meta", [meta]),
                ("node", reversed(exported["nodes"])),
                ("route", exported["routes"]),
            ):
                for entry in entries:
                    print(
                        json.dumps({"type": kind, "data": entry}, ensure_ascii=False), file=stream
                    )
    else:
        with gzip.open(path, "wt", encoding="utf-8") as stream:
            json.dump(exported, stream, ensure_ascii=False)
    report = validate_record(path)
    assert report["valid"] and report["status"] == "valid", report["issues"][:3]
    assert _edges(report["cleaned"]["nodes"]) == _edges(exported["nodes"])


@pytest.mark.parametrize("damage", ["purchase", "funds", "shared_opening", "empty"])
def test_bad_step_does_not_poison_other_routes(exported, damage):
    nodes = exported["nodes"].copy()
    if damage == "shared_opening":
        i = next(i for i, n in enumerate(nodes) if n["route"] == "r0" and n["kind"] == "pickBand")
        nodes[i] = nodes[i] | {"action": ["pickBand", "not_in_pool"]}
        good = _edges(
            n for n in exported["nodes"] if n["depth"] < nodes[i]["depth"] or n["route"] == "r2"
        )
    else:
        i = next(i for i, n in enumerate(nodes) if n["route"] == "r1")
        assert nodes[i]["kind"] == "buy"
        if damage == "empty":
            nodes[i] = nodes[i] | {"action": []}
        elif damage == "purchase":
            nodes[i] = nodes[i] | {"action": ["buy", 99999]}
        else:
            frame = nodes[i]["frame"]
            nodes[i] = nodes[i] | {"frame": frame | {"funds": frame["funds"] + 1}}
        good = _edges(n for n in exported["nodes"] if n["route"] != "r1")
    bad_id = nodes[i]["id"]
    report = validate_record(exported | {"nodes": nodes})
    assert not report["valid"] and report["status"] == "invalid"
    assert any(issue.get("node") == bad_id for issue in report["issues"]), report["issues"][:3]
    kept = _edges(report["cleaned"]["nodes"])
    assert all(kept.get(key) == edge for key, edge in good.items())
    if damage != "funds":
        assert kept == good
        again = validate_record(report["cleaned"])
        assert again["valid"] and again["status"] == "valid", again["issues"][:3]
        assert _edges(again["cleaned"]["nodes"]) == good


@pytest.mark.parametrize(
    "key,value", [("refresh_price", 99999), ("upgrade_price", -99), ("disabled_bond_ids", ["bad"])]
)
def test_frame_economy_and_restrictions(exported, key, value):
    rows = exported["nodes"].copy()
    n = next(i for i, r in enumerate(rows) if r["route"] == "r1")
    rows[n] = rows[n] | {"frame": rows[n]["frame"] | {key: value}}
    report = validate_record(exported | {"nodes": rows})
    assert report["status"] == "invalid"
    assert any(
        issue.get("node") == rows[n]["id"] and issue.get("field") == key
        for issue in report["issues"]
    )
