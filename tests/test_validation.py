"""Public recording validation, no server required."""

import json
from copy import deepcopy

import pytest

from weishu_env.__main__ import main
from weishu_env.actions import legal_actions
from weishu_env.policy import CoveragePolicy
from weishu_env.session import DEFAULT_DATA_DIR, DEFAULT_EXECUTABLE, Session
from weishu_env.validation import validate_record

LIVE = pytest.mark.skipif(
    not DEFAULT_EXECUTABLE.is_file() or not DEFAULT_DATA_DIR.is_dir(),
    reason="local runtime required",
)
START = {"mode": "mode_single_1", "seed": 1}


def node(i, parent=None, action=None):
    return {"id": i, "parent": parent, "action": action}


@pytest.mark.parametrize(
    "rows",
    [
        [],
        [node("a"), node("a")],
        [node("a"), node("b")],
        [node("a"), node("b", "c", ["end"])],
        [node("a"), node("c", "b", ["end"]), node("b", "c", ["end"])],
        [node("a", "a", ["end"])],
    ],
)
def test_untrusted_topology_stops_before_replay(rows):
    report = validate_record(dict(START, nodes=rows))
    assert report["status"] == "invalid" and report["cleaned"] is None
    assert report["issues"][0]["code"] == "invalid_tree"


def test_fail_closed(tmp_path):
    path = tmp_path / "a.json"
    path.write_text('{"seed":1,"seed":2}', encoding="utf8")
    assert validate_record(path)["issues"][0]["code"] == "duplicate_key"
    path.write_text('{"seed":NaN}', encoding="utf8")
    assert validate_record(path)["status"] == "invalid"
    assert validate_record([["end"]])["status"] == "unverifiable"
    assert (
        validate_record({"format": "weishu-agent/1", "kind": "adapter", "id": "test"})["cleaned"]
        is None
    )
    assert (
        validate_record(dict(START, actions=[]), seed=2)["issues"][0]["code"] == "context_conflict"
    )
    assert validate_record(dict(START, actions=[], nodes=[]))["status"] == "invalid"
    assert (
        validate_record(dict(START, actions=[], engine_sha256="0" * 64, rules_version="0" * 64))[
            "status"
        ]
        == "unverifiable"
    )
    assert validate_record(tmp_path / "missing.json")["status"] == "unverifiable"


@LIVE
@pytest.mark.integration
def test_tree_cleaning_is_local_and_replayable():
    doc = dict(
        START,
        nodes=[
            node("grandchild", "bad", ["infoReady"]),
            node("bad", "root", ["pickBondGroup", False]),
            node("root"),
            node("ok", "root", ["pickBondGroup", 0]),
            node("also", "root", ["pickBondGroup", 1]),
            node("ok2", "ok", ["infoReady"]),
            node("end", "also", []),
        ],
    )
    before = deepcopy(doc)
    report = validate_record(doc)
    assert report["status"] == "invalid" and report["complete"] is False
    assert (report["kept_steps"], report["rejected_steps"], report["skipped_steps"]) == (3, 2, 1)
    assert {issue["node"] for issue in report["issues"]} == {"bad", "end"}
    clean = report["cleaned"]
    assert {n["id"] for n in clean["nodes"]} == {"ok", "also", "ok2", "root"}
    assert validate_record(clean)["valid"]
    clean["nodes"][1]["action"][1] = 99
    assert doc == before


@LIVE
@pytest.mark.integration
def test_prefix_and_cli(tmp_path, capsys):
    path = tmp_path / "input.json"
    raw = json.dumps(
        dict(START, actions=[["pickBondGroup", 0], ["infoReady"], ["buy", 0], ["end"]])
    )
    path.write_text(raw, encoding="utf8")
    target = tmp_path / "clean.json"
    with pytest.raises(SystemExit) as invalid:
        main(["validate", str(path), "--clean", str(target)])
    assert invalid.value.code == 1
    got = json.loads(capsys.readouterr().out)
    assert got["issues"][0]["step"] == 3 and got["skipped_steps"] == 1 and got["kept_steps"] == 2
    assert path.read_text(encoding="utf8") == raw
    main(["validate", str(target)])
    ok = json.loads(capsys.readouterr().out)
    assert ok["valid"] and ok["complete"] is False
    with pytest.raises(SystemExit):
        main(["validate", str(target), "--clean", str(path)])
    assert path.read_text(encoding="utf8") == raw
    with pytest.raises(SystemExit) as missing:
        main(["validate", str(tmp_path / "missing.json")])
    assert missing.value.code == 2


@LIVE
@pytest.mark.integration
def test_checkpoint_and_sequences_and_extra_action():
    with Session() as sim:
        v = sim.reset(**START)
        policy = CoveragePolicy("band_bonus")
        actions = []
        while not v["done"]:
            a = policy.choose(v["observation"], v["phase"], legal_actions(v))
            actions.append(a)
            v = sim.step(v, a)
        cp = sim.checkpoint(v)
    assert validate_record(cp)["complete"]
    cp["events"][-1]["receipt"] = "0" * 64
    assert validate_record(cp)["cleaned"] is None
    doc = {
        "format": "weishu-agent/1",
        "kind": "sequence",
        "control": "all",
        "name": "sample",
        "actions": [a for a in actions if a[0] != "pickBand"],
    }
    assert validate_record(doc, **START)["status"] == "unverifiable"
    r = validate_record(doc, band="band_bonus", **START)
    assert r["valid"] and r["complete"] and r["cleaned"]["actions"] == actions
    bad = validate_record(actions + [["end"]], **START)
    assert not bad["valid"] and bad["issues"][0]["code"] == "after_terminal"
    assert bad["cleaned"]["actions"] == actions


@LIVE
@pytest.mark.integration
def test_all_auto_opening_at_end_and_bad_opening():
    doc = {
        "format": "weishu-agent/1",
        "kind": "sequence",
        "control": "all",
        "name": "setup",
        "actions": [["pickBondGroup", 0], ["infoReady"]],
    }
    got = validate_record(doc, band="band_bonus", **START)
    assert got["valid"] and got["setup_steps"] == [3]
    assert got["cleaned"]["actions"] == doc["actions"] + [["pickBand", "band_bonus"]]
    assert not validate_record(doc, band="bad", **START)["valid"]


def test_unpaired_unicode_cannot_leak_into_report():
    bad = validate_record([["buy", {chr(0xD800): 0}]], **START)
    assert not bad["valid"]
    json.dumps(bad, ensure_ascii=False).encode("utf-8")


@LIVE
@pytest.mark.integration
def test_incomplete_batch_cannot_be_silently_downgraded(tmp_path):
    with Session() as sim:
        sim.reset(**START)
        cp = sim.checkpoint()
    folder = tmp_path / "episode-00000"
    folder.mkdir()
    path = folder / "checkpoint.json"
    path.write_text(json.dumps(cp), encoding="utf8")
    assert validate_record(folder)["status"] == "unverifiable"
    assert validate_record(path)["valid"]
