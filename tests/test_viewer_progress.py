"""A progress read never starts a job, opens a replay, or infers a live trainer."""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from weishu_env import viewer_progress as progress

BANDS = ["band_gain", "band_substitute"]


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


def manifest(seeds=1):
    return {
        "schema": 1,
        "policy": "coverage-v1",
        "observation": 2,
        "code_sha256": "0" * 64,
        "config": {
            "mode": "mode_single_1",
            "bands": BANDS.copy(),
            "first_seed": 9,
            "seeds_per_band": seeds,
            "workers": 3,
            "max_steps": 7,
            "max_actions": 25,
            "record": False,
        },
    }


def summary(index):
    seed = 9 + index // 2
    won = index % 2 == 0
    return {
        "schema": 1,
        "source": "offline_simulation",
        "battle": "detailed",
        "policy": "coverage-v1",
        "split_group": f"simcore-seed-{seed}",
        "seed": seed,
        "opening": BANDS[index % 2],
        "mode": "mode_single_1",
        "rules_version": "a" * 64,
        "engine_sha256": "b" * 64,
        "observation_version": 2,
        "allowed_bands": BANDS.copy(),
        "receipt_digest": "c" * 64,
        "recorded": False,
        "events_sha256": None,
        "steps": 6 if won else 7,
        "action_counts": {"end": 6 if won else 7},
        "max_candidates": 4,
        "boss_round": 6,
        "last_round": 6 if won else 5,
        "boss_entered": won,
        "terminated": won,
        "truncated": not won,
        "outcome": "victory" if won else "step_limit",
        "victory": True if won else None,
    }


def report(seeds=1):
    n = 2 * seeds
    return {
        "episodes": n,
        "terminated": seeds,
        "truncated": seeds,
        "wins": seeds,
        "boss_entries": seeds,
        "decisions": 13 * seeds,
        "workers": min(3, n),
        "seconds": 2,
        "decisions_per_s": 6.5 * seeds,
        "complete_games_per_s": seeds / 2,
        "step_ms_p95": 3,
        "step_ms_mean": 1,
        "step_ms_max": 4,
        "max_candidates": 4,
        "rules_version": "a" * 64,
        "engine_sha256": "b" * 64,
        "episodes_detail": [summary(i) | {"directory": f"episode-{i:05d}"} for i in range(n)],
    }


def build(folder, seeds=1):
    write(folder / "manifest.json", manifest(seeds))
    for i in range(2 * seeds):
        write(folder / f"episode-{i:05d}/summary.json", summary(i))
    write(folder / "report.json", report(seeds))


def watch(project, folder):
    return progress.ProgressSource(project, folder).snapshot()["batches"][0]


def test_wait_partial_all_summaries_still_need_report_and_no_replay_io(tmp_path, monkeypatch):
    now = [0.0]
    monkeypatch.setattr(progress, "monotonic", lambda: now[0])
    folder = tmp_path / "in progress"
    source = progress.ProgressSource(tmp_path, folder)
    opened = []
    real_open = Path.open

    def observe(path, *args, **kwargs):
        if args and args[0] == "rb":
            opened.append(path.name)
        return real_open(path, *args, **kwargs)

    def poll():
        now[0] += 2
        return source.snapshot()["batches"][0]

    monkeypatch.setattr(Path, "open", observe)
    assert poll()["status"] == "waiting" and not folder.exists()
    write(folder / "manifest.json", manifest())
    write(folder / "episode-00000/summary.json.tmp", summary(0))
    write(folder / "episode-00000/checkpoint.json", {"private": True})
    write(folder / "episode-00000/events.jsonl.gz", {"private": True})
    write(folder / "episode-00001/summary.json", summary(1))
    row = poll()
    assert row["status"] == "partial" and row["expected"] == 2 and row["episodes"] == 1
    assert row["truncated"] == 1 and row["wins"] == row["terminated"] == row["bossEntries"] == 0
    assert row["decisions"] == 7 and row["stepMsP95"] is None and row["lastResultUtc"]
    assert [b["episodes"] for b in row["bands"]] == [0, 1]
    (folder / "episode-00000/summary.json.tmp").rename(folder / "episode-00000/summary.json")
    row = poll()
    assert row["status"] == "partial" and row["episodes"] == 2
    assert row["decisionsPerSecond"] is None and row["seconds"] is None
    write(folder / "report.json", report())
    row = poll()
    assert row["status"] == "reported" and row["terminated"] == row["truncated"] == 1
    assert row["decisionsPerSecond"] == 6.5 and row["stepMsP95"] == 3
    assert row["workers"] == 2 and row["wins"] == row["bossEntries"] == 1
    assert row["bands"][0]["name"] == "铃兰" and row["bands"][0]["decisions"] == 6
    assert opened == ["manifest.json", "summary.json", "summary.json", "report.json"]
    assert str(tmp_path) not in json.dumps(row, ensure_ascii=False)


def test_failures_do_not_leak_tracebacks_or_paths(tmp_path):
    folder = tmp_path / "private"
    failure = {"type": "ValueError", "message": str(tmp_path / "private-input")}
    write(folder / "manifest.json", manifest())
    write(folder / "episode-00000/summary.json", summary(0))
    write(folder / "episode-00001/failure.json", failure | {"seed": 9, "opening": BANDS[1]})
    for root in (False, True):
        if root:
            write(folder / "failure.json", failure)
        row = watch(tmp_path, folder)
        assert row["status"] == "failed" and row["episodes"] == 1 and row["stepMsP95"] is None
        assert "private" not in json.dumps(row) and "ValueError" not in json.dumps(row)
    build(folder)
    assert watch(tmp_path, folder)["status"] == "invalid"


@pytest.mark.parametrize(
    "file,change",
    [
        ("manifest.json", {"schema": True}),
        ("manifest.json", {"policy": "manual"}),
        ("manifest.json", {"observation": 100}),
        ("manifest.json", {"code_sha256": "invalid"}),
        ("episode-00000/summary.json", {"engine_sha256": "1" * 64}),
        ("episode-00000/summary.json", {"rules_version": "1" * 64}),
        ("episode-00000/summary.json", {"source": "manual"}),
        ("episode-00000/summary.json", {"battle": "proxy"}),
        ("episode-00000/summary.json", {"mode": "mode_single_2"}),
        ("episode-00000/summary.json", {"opening": BANDS[1]}),
        ("episode-00000/summary.json", {"policy": "explore-v1"}),
        ("episode-00000/summary.json", {"observation_version": True}),
        ("episode-00000/summary.json", {"steps": False}),
        ("episode-00000/summary.json", {"seed": 10}),
        ("episode-00000/summary.json", {"truncated": True}),
        ("episode-00000/summary.json", {"action_counts": {"end": 2}}),
        ("episode-00001/summary.json", {"victory": False}),
        ("report.json", {"workers": 3}),
        ("report.json", {"episodes": 1}),
        ("report.json", {"terminated": 2}),
        ("report.json", {"decisions": 7}),
        ("report.json", {"wins": True}),
        ("report.json", {"boss_entries": 2}),
        ("report.json", {"seconds": 0}),
        ("report.json", {"decisions_per_s": 500}),
        ("report.json", {"step_ms_p95": float("nan")}),
        ("report.json", {"step_ms_p95": 40}),
        ("report.json", {"episodes_detail": list(reversed(report()["episodes_detail"]))}),
    ],
)
def test_reject_mixed_inconsistent_and_wrong_types(tmp_path, file, change):
    build(tmp_path)
    path = tmp_path / file
    write(path, json.loads(path.read_bytes()) | change)
    row = watch(tmp_path, tmp_path)
    assert row["status"] == "invalid" and row["episodes"] == 0 and not row["bands"]
    assert row["stepMsP95"] is None


def test_recover_when_incomplete_file_is_replaced_and_drop_stale_reports(tmp_path, monkeypatch):
    monkeypatch.setattr(progress, "_TTL", 0)
    build(tmp_path)
    source = progress.ProgressSource(tmp_path, tmp_path)
    path = tmp_path / "episode-00001/summary.json"
    for data in (b'{"schema":', b'{"schema":1,"schema":1}', b"!" * (progress._SMALL + 1)):
        path.write_bytes(data)
        assert source.snapshot()["batches"][0]["status"] == "invalid"
        write(path, summary(1))
        assert source.snapshot()["batches"][0]["status"] == "reported"
    path.unlink()
    assert source.snapshot()["batches"][0]["status"] == "invalid"


def test_reject_aliases_even_above_the_batch(tmp_path):
    trusted = tmp_path / "regular" / "a"
    build(trusted)
    (trusted / "alias.json").hardlink_to(trusted / "manifest.json")
    assert watch(tmp_path, trusted)["status"] == "invalid"
    (trusted / "alias.json").unlink()
    link = tmp_path / "redirect"
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(trusted.parent), str(link))
    else:
        link.symlink_to(trusted.parent, target_is_directory=True)
    assert watch(tmp_path, link / "a")["status"] == "invalid"
    if os.name == "nt":
        link.rmdir()
        return
    file = trusted / "episode-00001/summary.json"
    file.rename(trusted / "redirect.json")
    file.symlink_to(trusted / "redirect.json")
    assert watch(tmp_path, trusted)["status"] == "invalid"


def test_bounded_reads_and_shared_ttl_across_parallel_requests(tmp_path, monkeypatch):
    build(tmp_path, seeds=20)
    now = [0.0]
    monkeypatch.setattr(progress, "monotonic", lambda: now[0])
    real_read = progress._read
    reads = []

    def count(path, stamp):
        reads.append(path.name)
        return real_read(path, stamp)

    monkeypatch.setattr(progress, "_read", count)
    source = progress.ProgressSource(tmp_path, tmp_path)
    with ThreadPoolExecutor(max_workers=4) as pool:
        rows = list(pool.map(lambda _: source.snapshot()["batches"][0], range(8)))
    assert reads.count("summary.json") == progress._PER_POLL
    assert all(row["episodes"] == progress._PER_POLL and row["status"] == "partial" for row in rows)
    rows[0]["bands"].clear()
    assert len(source.snapshot()["batches"][0]["bands"]) == 2
    now[0] += 2
    row = source.snapshot()["batches"][0]
    assert row["episodes"] == 40 and row["status"] == "reported"
    now[0] += 2
    assert row == source.snapshot()["batches"][0]
    assert reads.count("summary.json") == 40 and reads.count("report.json") == 1


def test_report_uses_next_unseen_jobs_first_but_checks_the_entire_batch(tmp_path, monkeypatch):
    monkeypatch.setattr(progress, "_TTL", 0)
    folder = tmp_path / "collect"
    source = progress.ProgressSource(tmp_path, folder)
    write(folder / "manifest.json", manifest(60))
    for i in range(102):
        write(folder / f"episode-{i:05d}/summary.json", summary(i))
    for count in (32, 64, 96, 102):
        row = source.snapshot()["batches"][0]
        assert row["episodes"] == count and "reportChecked" not in row
    for i in range(102, 120):
        write(folder / f"episode-{i:05d}/summary.json", summary(i))
    write(folder / "report.json", report(60))
    for count in (32, 64, 96):
        row = source.snapshot()["batches"][0]
        assert row["status"] == "partial" and row["reportChecked"] == count
        assert row["episodes"] == 120 and row["seconds"] is None
    row = source.snapshot()["batches"][0]
    assert row["status"] == "reported" and "reportChecked" not in row


def test_no_implicit_batches_or_file_access(tmp_path, monkeypatch):
    build(tmp_path / "outputs" / "my-batch")

    def unexpected(*args, **kwargs):
        pytest.fail("viewer must not inspect the project without --watch")

    with monkeypatch.context() as m:
        m.setattr(Path, "open", unexpected)
        m.setattr(Path, "lstat", unexpected)
        m.setattr(os, "scandir", unexpected)
        source = progress.ProgressSource(tmp_path)
        first = source.snapshot()
        first["batches"].append({})
        assert source.snapshot() == {"schema": 1, "batches": []}


def test_only_explicit_watch_is_polled_including_exploration(tmp_path):
    build(tmp_path / "outputs" / "other")
    folder = tmp_path / "selected"
    policy = "explore-v1"
    write(folder / "manifest.json", manifest() | {"policy": policy})
    doc = report() | {"policy": policy}
    for i, row in enumerate(doc["episodes_detail"]):
        row.update(policy=policy, exploration={"stream_id": f"weishu/{policy}/job-{i:05d}"})
        write(folder / f"episode-{i:05d}/summary.json", row)
    write(folder / "report.json", doc)
    result = progress.ProgressSource(tmp_path, folder).snapshot()
    assert set(result) == {"schema", "batches"}
    (data,) = result["batches"]
    assert data["id"] == "watch" and data["policy"] == policy
    assert data["status"] == "reported" and data["episodes"] == data["expected"] == 2
    assert "selected" not in json.dumps(result)
