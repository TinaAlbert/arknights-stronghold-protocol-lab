"""Public collection works with an explicit factory and no application import hook."""

import gzip
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from weishu_env import rollout
from weishu_env.__main__ import parser
from weishu_env.dataset import TrajectoryDataset
from weishu_env.exploration import PolicyFactory
from weishu_env.rollout import POLICY, RunConfig, read_json, replay_one, run_batch
from weishu_env.session import DEFAULT_DATA_DIR, DEFAULT_EXECUTABLE
from weishu_env.viewer_progress import ProgressSource

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "examples/collect_agent.py"
NATIVE = pytest.mark.skipif(
    not DEFAULT_EXECUTABLE.is_file() or not (DEFAULT_DATA_DIR / "battle.json").is_file(),
    reason="requires local simcore and data/base",
)


class _Agent:
    def __init__(self, opening, index, preferences):
        self.opening, self.index, self.steps = opening, index, 0
        if preferences is not None:
            preferences.clear()

    def choose(self, observation, phase, actions):
        self.steps += 1
        assert "seed" not in observation and "result" not in observation
        observation.clear()
        choice = ["pickBand", self.opening] if phase == "band" else actions[0]
        actions.clear()
        return choice


class _Messages(PolicyFactory):
    def annotations(self, agent, *, final):
        return {"diagnostic": {"index": agent.index, "step": agent.steps, "final": final}}


def _progress(folder):
    return ProgressSource(folder.parent, folder).snapshot()["batches"][0]


@pytest.mark.parametrize("bad", ["", "a b", ".hidden", "a/b", "-name", "a" * 49, 1])
def test_bad_policy_names_are_never_recorded(bad):
    with pytest.raises(ValueError):
        PolicyFactory(bad, _Agent, (DEMO,))


def test_a_label_never_loads_an_agent_or_selects_another_implementation(tmp_path):
    factory = PolicyFactory("suite-v1", _Agent, (DEMO,))
    assert parser().parse_args(["run"]).policy == POLICY
    assert parser(factory=factory).parse_args(["run"]).policy == factory.policy_id
    assert parser(factory=factory).parse_args(["run", "--policy", POLICY]).policy == POLICY
    with pytest.raises(SystemExit):
        parser().parse_args(["run", "--policy", factory.policy_id])
    dest = tmp_path / "bad"
    with pytest.raises(ValueError, match="未知采集策略"):
        run_batch(RunConfig(policy=factory.policy_id), dest)
    with pytest.raises(ValueError, match="不匹配"):
        run_batch(RunConfig(policy="custom-other"), dest, factory=factory)
    assert not dest.exists()


def test_source_digest_identifies_order_and_contents_without_local_paths(tmp_path):
    a, b, c = [tmp_path / name for name in ("code.py", "weights.bin", "copy.py")]
    a.write_bytes(b"source")
    b.write_bytes(b"weights")
    c.write_bytes(a.read_bytes())
    factory = PolicyFactory("suite", _Agent, (a, b))
    expected = factory.fingerprint()
    assert PolicyFactory("suite", _Agent, (c, b)).fingerprint() == expected
    assert PolicyFactory("suite", _Agent, (b, c)).fingerprint() != expected
    b.write_bytes(b"new")
    assert factory.fingerprint() != expected
    with pytest.raises(ValueError):
        PolicyFactory("suite", _Agent, ())
    with pytest.raises(TypeError):
        PolicyFactory("suite", "not a callable", (a,))
    with pytest.raises(ValueError):
        PolicyFactory("suite", _Agent, (tmp_path,)).fingerprint()


@pytest.mark.parametrize("field", ["action", "events_sha256", "policy_sha256", 1])
def test_agent_annotations_cannot_replace_evidence(field):
    record = {"action": ["end"]}
    with pytest.raises(ValueError, match="不能覆盖"):
        rollout._annotate(record, {field: "tampered"}, "custom-agent")
    assert record == {"action": ["end"]}


@pytest.mark.integration
@NATIVE
def test_public_example_runs_from_another_directory(tmp_path):
    out = tmp_path / "fresh"
    subprocess.run(
        [
            sys.executable,
            "-I",
            "-B",
            "-X",
            "utf8",
            str(DEMO),
            "run",
            "--band",
            "band_bonus",
            "--seeds",
            "2",
            "--record",
            "--max-steps",
            "7",
            "--out",
            str(out),
        ],
        cwd=tmp_path,
        check=True,
        env={**os.environ, "OPENBLAS_NUM_THREADS": "1"},
        capture_output=True,
    )
    doc = read_json(out / "manifest.json")
    assert doc["policy"] == "custom-demo-v1"
    assert str(ROOT) not in json.dumps(doc, ensure_ascii=False)
    assert TrajectoryDataset(out).verify() == 14
    assert _progress(out)["status"] == "reported"


@pytest.mark.integration
@NATIVE
def test_factory_is_per_episode_and_cannot_mutate_archived_inputs(tmp_path):
    out = tmp_path / "policy"
    factory = _Messages("suite-v2", _Agent, (Path(__file__),))
    args = RunConfig(bands=("band_bonus",), record=True, max_steps=8, seeds_per_band=2)
    report = run_batch(args, out, factory=factory)
    manifest = read_json(out / "manifest.json")
    assert manifest["policy_sha256"] == factory.fingerprint() == report["policy_sha256"]
    assert report["policy"] == manifest["policy"] == "custom-suite-v2"
    assert args.policy == POLICY
    assert TrajectoryDataset(out).verify() == 16
    assert _progress(out)["status"] == "reported"
    for i in range(2):
        ep = out / f"episode-{i:05d}"
        assert replay_one(ep / "checkpoint.json")["verified"]
        summary = read_json(ep / "summary.json")
        assert summary["diagnostic"] == {"index": i, "step": 8, "final": True}
        with gzip.open(ep / "events.jsonl.gz", "rt", encoding="utf-8") as f:
            events = [json.loads(line) for line in f]
        for step, event in enumerate(events[:-1], 1):
            assert event["observation"] and event["menu"]
            assert "diagnostic" not in event["observation"]
            assert event["diagnostic"] == {"index": i, "step": step, "final": False}
    for name in ("manifest.json", "report.json", "episode-00001/summary.json"):
        path = out / name
        original = path.read_bytes()
        data = json.loads(original)
        data["policy_sha256"] = "0" * 64
        path.write_text(json.dumps(data), encoding="utf8")
        assert _progress(out)["status"] == "invalid"
        data.pop("policy_sha256")
        path.write_text(json.dumps(data), encoding="utf8")
        assert _progress(out)["status"] == "invalid"
        path.write_bytes(original)
        assert _progress(out)["status"] == "reported"


@pytest.mark.integration
@NATIVE
def test_changing_the_model_during_collection_blocks_a_report(tmp_path):
    source = tmp_path / "weights.bin"
    source.write_bytes(b"v1")
    out = tmp_path / "unstable"

    def create(*args):
        source.write_bytes(b"v2")
        return _Agent(*args)

    with pytest.raises(RuntimeError, match="策略文件变化"):
        run_batch(
            RunConfig(bands=("band_bonus",), max_steps=3),
            out,
            factory=PolicyFactory("switch", create, (source,)),
        )
    assert (out / "failure.json").exists() and not (out / "report.json").exists()
    assert _progress(out)["status"] == "failed"


@pytest.mark.integration
@NATIVE
def test_changing_a_scheduled_opening_fails_even_for_truncated_games(tmp_path):
    def wrong(opening, *args):
        return _Agent("band_gain", *args)

    out = tmp_path / "wrong"
    with pytest.raises(ValueError, match="本局指定的开局"):
        run_batch(
            RunConfig(bands=("band_bonus", "band_gain"), max_steps=3),
            out,
            factory=PolicyFactory("other", wrong, (Path(__file__),)),
        )
    assert not (out / "report.json").exists()
