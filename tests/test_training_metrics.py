"""Local metrics protocol checks. Only synthetic counters under pytest temporary directories."""

import json
import os
from concurrent.futures import ThreadPoolExecutor

import pytest

from weishu_env import training_metrics as tm


def writer(root, name="case-a", **versions):
    return tm.TrainingWriter(root, name, algorithm="测试算法", model="测试夹具", versions=versions)


def current(monitor):
    (run,) = monitor.snapshot()["runs"]
    return run


def test_empty_never_writes_and_reopens_without_simulator(tmp_path, monkeypatch):
    root = tmp_path / "log"
    monitor = tm.TrainingMonitor(root)
    now = [1_800_000_000_000]
    monkeypatch.setattr(tm, "_TTL", 0)
    monkeypatch.setattr(tm, "_ms", lambda: now[0])
    assert monitor.snapshot()["runs"] == [] and not root.exists()
    with writer(root, rules="r1", evaluation="固定条件 A") as w:
        assert current(monitor)["status"] == "waiting"
        w.log(step=0, metrics={"loss": 0.5}, env_steps=4)
        assert current(monitor)["status"] == "running"
        now[0] += 91_000
        stale = current(monitor)
        assert stale["status"] == "stale" and len(stale["points"]) == 1
        w.log(
            1,
            {"eval_episodes": 4, "eval_wins": 1, "eval_boss_entries": 2},
            env_steps=8,
            status="evaluating",
        )
        assert current(monitor)["status"] == "evaluating"
        w.log(1, {"learning_rate": 0.00001}, env_steps=9, status="saving")
        assert current(monitor)["status"] == "saving"
    now[0] += 91_000
    done = current(tm.TrainingMonitor(root))
    assert done["status"] == "completed" and done["versions"]["rules"] == "r1"
    assert [p["step"] for p in done["points"]] == [0, 1, 1]
    assert done["points"][2]["metrics"] == {"learning_rate": 0.00001}
    assert "stream" not in done and str(tmp_path) not in json.dumps(done)
    with pytest.raises(ValueError):
        w.log(2, {"loss": 0})
    with pytest.raises(FileExistsError):
        writer(root)


def test_finish_and_exception_do_not_include_private_details(tmp_path):
    with writer(tmp_path, "stopped") as w:
        w.finish("stopped")
    with pytest.raises(RuntimeError), writer(tmp_path, "error"):
        raise RuntimeError("private: demo/user-profile")
    data = tm.TrainingMonitor(tmp_path).snapshot()
    assert {r["status"] for r in data["runs"]} == {"stopped", "failed"}
    assert all(not r["points"] for r in data["runs"])
    assert b"private" not in (tmp_path / "error/metrics.jsonl").read_bytes()


def test_custom_metrics_and_resources_round_trip_with_sparse_updates(tmp_path):
    declared = {"custom_actor_lr": "策略学习率", "custom_critic_lr": "价值学习率"}
    versions = {"schedule": "warmup-v1", "metrics": "groups-v2"}
    first = {
        "learning_rate": 0.000030000005,
        "custom_actor_lr": 0.000030000005,
        "custom_critic_lr": 1.5e-8,
        "cpu_percent": 0,
        "gpu_percent": 100,
        "ram_mib": 256.375,
        "vram_mib": 0,
    }
    with tm.TrainingWriter(
        tmp_path,
        "groups",
        algorithm="测试",
        model="分组",
        versions=versions,
        custom_metrics=declared.copy(),
    ) as log:
        log.log(1, first)
        log.log(1, {"gpu_percent": 0, "cpu_percent": 100})
        log.log(2, {"custom_actor_lr": 0})
    run = current(tm.TrainingMonitor(tmp_path))
    assert run["customMetrics"] == declared and run["versions"] == versions
    assert [p["metrics"] for p in run["points"]] == [
        first,
        {"gpu_percent": 0, "cpu_percent": 100},
        {"custom_actor_lr": 0},
    ]


def test_full_custom_metadata_has_its_own_byte_limit(tmp_path):
    declared = {"custom_" + "x" * 31 + chr(97 + i): "值" * 27 + chr(0x5100 + i) for i in range(16)}
    versions = {name: "版" * 64 for name in tm._VERSIONS}
    with tm.TrainingWriter(
        tmp_path,
        "a" * 64,
        algorithm="法" * 64,
        model="模" * 64,
        versions=versions,
        custom_metrics=declared,
    ) as log:
        log.log(1, {key: -0.25 for key in declared})
    meta = tmp_path / ("a" * 64) / "run.json"
    assert 4096 < meta.stat().st_size <= 8192
    assert current(tm.TrainingMonitor(tmp_path))["customMetrics"] == declared
    with pytest.raises(ValueError, match="4096"):
        tm._line({"long": "x" * 4096})


@pytest.mark.parametrize(
    "bad",
    [
        [],
        {"loss": "会撞名"},
        {"custom_": "空标识"},
        {"custom_2x": "数字开头"},
        {"custom_Test": "混合大小写"},
        {"custom_" + "a" * 33: "过长"},
        {"custom_test": ""},
        {"custom_test": "a" * 29},
        {"custom_test": "demo/private"},
        {"custom_a": "同名", "custom_b": "同名"},
        {f"custom_k{i}": f"指标{i}" for i in range(17)},
    ],
)
def test_invalid_custom_declaration_is_rejected_before_creating_run(tmp_path, bad):
    with pytest.raises(ValueError):
        tm.TrainingWriter(tmp_path, "bad", algorithm="算法", model="夹具", custom_metrics=bad)
    assert not list(tmp_path.iterdir())


def test_custom_values_require_a_declaration_and_finite_numbers(tmp_path):
    with tm.TrainingWriter(
        tmp_path, "case", algorithm="测试", model="夹具", custom_metrics={"custom_score": "分数"}
    ) as log:
        for invalid in [
            {"custom_other": 0},
            {"custom_score": True},
            {"custom_score": float("inf")},
            {"custom_score": float("nan")},
            {"custom_score": 2**53},
        ]:
            with pytest.raises(ValueError):
                log.log(1, invalid)
        log.log(1, {"custom_score": -1})
    assert current(tm.TrainingMonitor(tmp_path))["points"][0]["seq"] == 1
    # Tampered declarations must not contaminate an adjacent legacy run.
    meta = tmp_path / "case/run.json"
    doc = json.loads(meta.read_bytes())
    del doc["customMetrics"]
    meta.write_text(json.dumps(doc), encoding="utf8")
    with writer(tmp_path, "legacy") as log:
        log.log(1, {"loss": 0})
    snap = tm.TrainingMonitor(tmp_path).snapshot()
    (legacy,) = snap["runs"]
    assert snap["skipped"] == 1 and legacy["id"] == "legacy" and "customMetrics" not in legacy


@pytest.mark.parametrize(
    "bad",
    [
        "",
        ".",
        "..",
        "../private",
        "a/b",
        "a\\b",
        "a:b",
        "x.",
        "A..B",
        "NUL",
        "lPt9.json",
        "con.test",
        "a" * 65,
    ],
)
def test_unsafe_run_id_rejected_before_any_write(tmp_path, bad):
    with pytest.raises(ValueError):
        writer(tmp_path / "new", bad)
    assert not (tmp_path / "new").exists()


@pytest.mark.parametrize(
    "bad",
    [
        {},
        {"unknown": 0},
        {"loss": True},
        {"loss": None},
        {"loss": 10**500},
        {"loss": float("nan")},
        {"reward_mean": float("inf")},
        {"clip_fraction": 1.1},
        {"decisions_per_s": -1},
        {"learning_rate": -0.1},
        {"cpu_percent": -0.01},
        {"cpu_percent": 100.01},
        {"gpu_percent": -0.01},
        {"gpu_percent": 100.01},
        {"ram_mib": -1},
        {"vram_mib": -1},
        {"custom_undeclared": 1},
        {"episodes": 2.5},
        {"eval_episodes": 0, "eval_wins": 0, "eval_boss_entries": 0},
        {"eval_episodes": 5, "eval_wins": 8, "eval_boss_entries": 5},
        {"eval_wins": 1},
    ],
)
def test_bad_scalar_does_not_commit_or_consume_sequence(tmp_path, bad):
    with writer(tmp_path, evaluation="dev") as w:
        with pytest.raises(ValueError):
            w.log(3, bad)
        w.log(3, {"loss": 0})
    assert current(tm.TrainingMonitor(tmp_path))["points"][0]["seq"] == 1


def test_counts_need_a_protocol_and_must_not_go_backwards(tmp_path):
    with writer(tmp_path) as w:
        with pytest.raises(ValueError):
            w.log(1, {"eval_episodes": 1, "eval_wins": 0, "eval_boss_entries": 1})
        w.log(5, {"policy_loss": -0.5}, env_steps=10)
        for step, env in [(True, 10), (4, 15), (6, 9), (7, None), (2**53, 10)]:
            with pytest.raises(ValueError):
                w.log(step, {"loss": 1}, env_steps=env)
    assert len(current(tm.TrainingMonitor(tmp_path))["points"]) == 1


def test_incomplete_tail_keeps_only_the_committed_prefix(tmp_path, monkeypatch):
    monkeypatch.setattr(tm, "_TTL", 0)
    with writer(tmp_path) as w:
        w.log(1, {"loss": 1})
        w.log(2, {"loss": 2})
    log = tmp_path / "case-a/metrics.jsonl"
    one, two, end = log.read_bytes().splitlines(keepends=True)
    monitor = tm.TrainingMonitor(tmp_path)
    log.write_bytes(one + two[:15])
    run = current(monitor)
    assert run["pendingTail"] and run["status"] == "running" and len(run["points"]) == 1
    with log.open("ab") as stream:
        stream.write(two[15:] + end)
    run = current(monitor)
    assert not run["pendingTail"] and run["status"] == "completed" and len(run["points"]) == 2
    log.write_bytes(one + b'{"seq":2,"seq":2}\n' + end)
    assert monitor.snapshot()["skipped"] == 1 and monitor.snapshot()["runs"] == []


@pytest.mark.parametrize(
    "change",
    [
        {"seq": 8},
        {"stream": "bad"},
        {"atMs": 0},
        {"status": "test"},
        {"step": True},
        {"envSteps": -1},
        {"metrics": {"loss": float("nan")}},
        {"metrics": {"file": "demo/private"}},
        {"extra": "private"},
    ],
)
def test_mixed_or_invalid_log_skipped_without_poisoning_another(tmp_path, change):
    with writer(tmp_path, "safe") as a, writer(tmp_path, "bad") as b:
        a.log(1, {"loss": 1})
        b.log(1, {"loss": 1})
    log = tmp_path / "bad/metrics.jsonl"
    row, end = log.read_bytes().splitlines(keepends=True)
    log.write_bytes(json.dumps(json.loads(row) | change).encode() + b"\n" + end)
    data = tm.TrainingMonitor(tmp_path).snapshot()
    assert data["skipped"] == 1 and [r["id"] for r in data["runs"]] == ["safe"]
    assert "private" not in json.dumps(data)


def test_files_are_bounded_and_links_never_followed(tmp_path):
    root = tmp_path / "runs"
    with writer(root):
        pass
    meta = root / "case-a/run.json"
    alias = tmp_path / "alias"
    alias.hardlink_to(meta)
    assert tm.TrainingMonitor(root).snapshot()["skipped"] == 1
    alias.unlink()
    link = tmp_path / "link"
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(root), str(link))
    else:
        link.symlink_to(root, target_is_directory=True)
    try:
        assert tm.TrainingMonitor(link).snapshot()["unavailable"]
        with pytest.raises(ValueError):
            writer(link, "blocked")
        assert not (root / "blocked").exists()
    finally:
        link.rmdir() if os.name == "nt" else link.unlink()
    meta.write_bytes(b"x" * 8200)
    assert tm.TrainingMonitor(root).snapshot()["skipped"] == 1


def test_tail_and_snapshot_cache_are_bounded_across_tabs(tmp_path, monkeypatch):
    with writer(tmp_path) as w:
        for i in range(1000):
            w.log(i, {"loss": i})
    sizes = []
    real = tm._read

    def read(*args):
        data = real(*args)
        sizes.append(len(data))
        return data

    clock = [0]
    monkeypatch.setattr(tm, "_read", read)
    monkeypatch.setattr(tm, "monotonic", lambda: clock[0])
    source = tm.TrainingMonitor(tmp_path)
    with ThreadPoolExecutor(max_workers=4) as pool:
        runs = list(pool.map(lambda _: current(source), range(8)))
    assert len(sizes) == 2 and max(sizes) == tm._TAIL
    assert runs[0]["trimmed"] and len(runs[0]["points"]) == tm._POINTS
    runs[0]["points"].clear()
    clock[0] += 5
    assert current(source)["points"][-1]["step"] == 999 and len(sizes) == 2
    with writer(tmp_path, "more"):
        pass
    clock[0] += 5
    monkeypatch.setattr(tm, "_RUNS", 1)
    snap = source.snapshot()
    assert len(snap["runs"]) == 1 and snap["limited"]
