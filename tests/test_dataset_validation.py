"""Public, ordered dataset checks and regressions for mixed evidence and versions."""

import gzip
import json
from pathlib import Path
from threading import Event, get_ident

import pytest

from weishu_env import dataset_validation as batch
from weishu_env import validation
from weishu_env.dataset_validation import validate_dataset
from weishu_env.rollout import RunConfig, run_batch
from weishu_env.session import DEFAULT_DATA_DIR, DEFAULT_EXECUTABLE

LIVE = pytest.mark.skipif(
    not DEFAULT_EXECUTABLE.is_file() or not (DEFAULT_DATA_DIR / "battle.json").is_file(),
    reason="local runtime required",
)
START = {"mode": "mode_single_1", "seed": 1}


def _record(path, **values):
    path.parent.mkdir(exist_ok=True, parents=True)
    if "nodes" not in values:
        values.setdefault("actions", [])
    path.write_text(json.dumps(START | values), encoding="utf-8")
    return path


def test_schema_scan_and_explicit_paths(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("schema must never resolve versions or launch a session")

    monkeypatch.setattr(batch, "_select_rules", forbidden)
    monkeypatch.setattr(validation, "Session", forbidden)
    source = tmp_path / "记录"
    a = _record(source / "1" / "same.json", actions=[["unseen"]])
    b = source / "2.JSON.gz"
    b.write_bytes(gzip.compress(b'{"actions":[]}'))
    c = source / "3.jsonl.gz"
    c.write_bytes(gzip.compress(b'{"type":"invalid"}'))
    d = source / "4.json"
    d.write_text('{"actions":[],"actions":[]}', encoding="utf-8")
    (source / "skip.txt").write_text("not JSON", encoding="utf-8")
    result = validate_dataset(source, level="schema", workers=3)
    assert result["counts"] == {"valid": 2, "invalid": 2, "unverifiable": 0}
    assert result["issue_counts"] == {"invalid_jsonl": 1, "duplicate_key": 1}
    assert len(result["groups"]) == 1 and result["groups"][0]["rules_version"] is None
    assert [Path(r["source"]) for r in result["reports"]] == [a, b, c, d]
    assert not any(r["has_cleaned"] or r["action_legal"] for r in result["reports"])
    explicit = validate_dataset(iter([b, a, tmp_path / "missing"]), level="schema")
    assert [r["source"] for r in explicit["reports"][:2]] == [str(b), str(a)]
    assert explicit["reports"][-1]["status"] == "unverifiable"
    assert validate_dataset({a, b}, level="schema")["reports"] == result["reports"][:2]


def test_workers_are_bounded_and_progress_is_ordered(tmp_path, monkeypatch):
    inputs = [_record(tmp_path / f"{i}.json") for i in range(7)]
    original = validation._validate_record
    second_started = Event()
    started = []
    seen = []
    caller = get_ident()

    def check(path, **kwargs):
        started.append(path)
        if path == inputs[0]:
            assert second_started.wait(5)
        if path == inputs[1]:
            second_started.set()
            raise RuntimeError("isolated failure")
        return original(path, **kwargs)

    def progress(done, total, row):
        assert get_ident() == caller
        assert len(started) <= done + 1
        seen.append((done, total, row["source"]))
        row.clear()

    monkeypatch.setattr(validation, "_validate_record", check)
    got = validate_dataset(inputs, workers=2, level="schema", progress=progress)
    assert got["counts"] == {"valid": 6, "invalid": 0, "unverifiable": 1}
    assert got["reports"][1]["first_issue"]["code"] == "worker_error"
    assert seen == [(i, len(inputs), str(path)) for i, path in enumerate(inputs, 1)]


def test_input_guards_and_exclusive_outputs(tmp_path):
    output = tmp_path / "output"
    source = _record(tmp_path / "input.json")
    before = source.read_bytes()
    for workers in (True, 0, -1, 0.5):
        with pytest.raises(ValueError, match="workers"):
            validate_dataset([], workers=workers, output_dir=output)
    with pytest.raises(ValueError):
        validate_dataset([], level="schema", require_complete=True, output_dir=output)
    with pytest.raises(TypeError):
        validate_dataset({"actions": []})
    with pytest.raises(FileExistsError):
        validate_dataset(output / "reports.jsonl", level="schema", output_dir=output)
    assert not output.exists()
    assert not validate_dataset([])["valid"]
    output.mkdir()
    got = validate_dataset(source, level="schema", output_dir=output)
    assert got["valid"] and not (output / "cleaned").exists()
    with pytest.raises(FileExistsError):
        validate_dataset(source, level="schema", output_dir=output)
    with pytest.raises(FileExistsError):
        validate_dataset(source, level="schema", output_dir=tmp_path)
    assert source.read_bytes() == before


def test_freeze_resolution_and_group_by_actual_engine_and_rules(tmp_path, monkeypatch):
    base, mod, missing = "a" * 64, "b" * 64, "c" * 64
    first, second = "1" * 64, "2" * 64
    calls = []

    def resolve(rules, *, recorded, **kwargs):
        calls.append(recorded)
        if recorded == missing:
            raise batch.RuleSelectionError("rules_unavailable", "missing")
        return tmp_path / (recorded or base), recorded or base

    class Session:
        def __init__(self, executable, data_dir):
            self.data_dir = data_dir
            self.rules_version = data_dir.name
            self.executable = executable or tmp_path / first
            self.engine_sha256 = self.executable.name

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def reset(self, *args, **kwargs):
            return {"done": False}

    monkeypatch.setattr(batch, "_select_rules", resolve)
    monkeypatch.setattr(validation, "replay_engine", lambda digest, _: tmp_path / digest)
    monkeypatch.setattr(validation, "Session", Session)
    inputs = [_record(tmp_path / "new.json")]
    versions = [(base, first), (base, second), (mod, second), (missing, first), (missing, second)]
    for i, (rules, engine) in enumerate(versions):
        inputs.append(_record(tmp_path / f"{i}.json", rules_version=rules, engine_sha256=engine))
    result = validate_dataset(inputs, workers=3)
    assert set(calls) == {None, base, mod, missing} and len(calls) == 4
    assert result["issue_counts"] == {"rules_unavailable": 2}
    assert [(g["rules_version"], g["engine_sha256"], g["total"]) for g in result["groups"]] == [
        (base, first, 2),
        (base, second, 1),
        (mod, second, 1),
        (None, None, 2),
    ]
    calls.clear()
    result = validate_dataset(inputs, workers=2, rules="latest")
    assert calls == [None]
    assert result["issue_counts"] == {"version_mismatch": 3}
    pins = batch._Pins()
    path = pins.resolve("latest")
    pins.check(path, base, tmp_path, first)
    with pytest.raises(RuntimeError, match="规则包"):
        pins.check(path, mod, tmp_path, first)
    with pytest.raises(RuntimeError, match="内核"):
        pins.check(path, base, tmp_path, second)


@LIVE
@pytest.mark.integration
def test_reports_and_cleaned_files_are_separate_and_replayable(tmp_path):
    root = tmp_path / "raw"
    output = tmp_path / "checked"
    good = _record(root / "a" / "same.json", actions=[["pickBondGroup", 0]])
    bad = _record(
        root / "b" / "same.json",
        nodes=[
            {"id": "root", "parent": None, "action": None},
            {"id": "ok", "parent": "root", "action": ["pickBondGroup", 0]},
            {"id": "bad", "parent": "root", "action": ["pickBondGroup", 999]},
            {"id": "bad2", "parent": "root", "action": ["buy", 0]},
        ],
    )
    before = {path: path.read_bytes() for path in (good, bad)}
    result = validate_dataset(root, output_dir=output, workers=2)
    reports = result.pop("reports")
    assert not result["valid"] and result["counts"]["invalid"] == 1
    assert result["issue_counts"] == {"illegal_action": 2}
    assert result == json.loads((output / "summary.json").read_text(encoding="utf-8"))
    details = [json.loads(s) for s in (output / "reports.jsonl").read_text("utf-8").splitlines()]
    assert len(details[1]["issues"]) == 2
    assert reports[1]["first_issue"]["node"] in {"bad", "bad2"}
    assert "action" not in reports[1]["first_issue"]
    assert [r["source"] for r in reports] == [str(good), str(bad)]
    assert [r["cleaned_path"] for r in reports] == ["cleaned/000001.json", "cleaned/000002.json"]
    assert all(validation.validate_record(output / r["cleaned_path"])["valid"] for r in reports)
    assert not validate_dataset(bad, on_error="reject")["reports"][0]["has_cleaned"]
    assert not validate_dataset(good, on_error="report")["reports"][0]["has_cleaned"]
    assert {path: path.read_bytes() for path in (good, bad)} == before


@LIVE
@pytest.mark.integration
def test_collector_episodes_count_once_and_missing_events_do_not_pass(tmp_path):
    folder = tmp_path / "batch"
    run_batch(RunConfig(record=True, bands=("band_bonus", "band_gain"), max_steps=3), folder)
    second = folder / "episode-00001"
    (second / "events.jsonl.gz").unlink()
    result = validate_dataset(folder, workers=2)
    assert result["counts"] == {"valid": 1, "invalid": 0, "unverifiable": 1}
    assert result["reports"][0]["evidence"] == "episode"
    assert result["reports"][1]["source"] == str(second)
    assert validate_dataset(second / "checkpoint.json")["valid"]
