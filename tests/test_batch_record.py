"""Public inputs from the standard collector, including tampered and missing records."""

import gzip
import hashlib
import json
import shutil

import pytest

from weishu_env._batch_record import verify_episode
from weishu_env._record_input import BadRecord
from weishu_env.rollout import RunConfig, read_json, run_batch, write_json
from weishu_env.rules._bundle import fingerprint
from weishu_env.session import DEFAULT_DATA_DIR, DEFAULT_EXECUTABLE, Session

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        not DEFAULT_EXECUTABLE.is_file() or not (DEFAULT_DATA_DIR / "battle.json").is_file(),
        reason="requires local simcore and data/base",
    ),
]


@pytest.fixture(scope="module")
def sim():
    with Session() as session:
        yield session


@pytest.fixture(scope="module")
def source(tmp_path_factory):
    batch = tmp_path_factory.mktemp("recorded") / "test"
    run_batch(RunConfig(record=True, bands=("band_bonus",), max_steps=7), batch)
    return batch


@pytest.fixture
def folder(tmp_path, source):
    return (shutil.copytree(source, tmp_path / "copy") / "episode-00000").resolve()


def _verify(folder, sim):
    return verify_episode(folder, sim, read_json(folder / "checkpoint.json"))


def _revise_digest(folder, key, value):
    summary, report = folder / "summary.json", folder.parent / "report.json"
    write_json(summary, read_json(summary) | {key: value})
    doc = read_json(report)
    doc["episodes_detail"][0][key] = value
    write_json(report, doc)


def test_only_selected_episode_is_replayed(tmp_path, sim):
    batch = tmp_path / "pair"
    run_batch(RunConfig(record=True, bands=("band_gain", "band_bonus")), batch)
    (batch / "episode-00000" / "events.jsonl.gz").write_bytes(b"bad")
    view = _verify((batch / "episode-00001").resolve(), sim)
    assert view["done"] and view["result"]["players"][0]["bandId"] == "band_bonus"


def test_truncation_preserves_actual_last_view(folder, sim):
    view = _verify(folder, sim)
    assert not view["done"]
    assert sim.checkpoint(view) == read_json(folder / "checkpoint.json")


@pytest.mark.parametrize(
    ("change", "code", "step"),
    [
        ("action", "illegal_action", 1),
        ("observation", "observation_mismatch", 1),
        ("boundary", "observation_mismatch", 7),
        ("reward", "reward_mismatch", 1),
        ("extra", "invalid_boundary", 7),
    ],
)
def test_recomputed_gzip_digest_cannot_hide_edits(folder, sim, change, code, step):
    path = folder / "events.jsonl.gz"
    rows = [json.loads(line) for line in gzip.decompress(path.read_bytes()).splitlines()]
    if change == "action":
        assert rows[0]["action"] == ["pickBondGroup", 0]
        rows[0]["action"][1] = False
    elif change in ("observation", "boundary"):
        rows[-1 if change == "boundary" else 0]["observation"]["self"]["funds"] = 999
    elif change == "reward":
        rows[0]["reward"] = 1
        rows[1]["reward"] = -1
    else:
        rows.append(rows[-1])
    raw = gzip.compress("".join(json.dumps(row) + "\n" for row in rows).encode())
    path.write_bytes(raw)
    _revise_digest(folder, "events_sha256", hashlib.sha256(raw).hexdigest())
    with pytest.raises(BadRecord) as exc:
        _verify(folder, sim)
    assert (exc.value.issue["code"], exc.value.issue["step"]) == (code, step)


def test_recomputed_checkpoint_digest_cannot_hide_wrong_receipt(folder, sim):
    path = folder / "checkpoint.json"
    checkpoint = read_json(path)
    checkpoint["events"][3]["receipt"] = "0" * 64
    checkpoint.pop("digest")
    checkpoint["digest"] = fingerprint(checkpoint)
    write_json(path, checkpoint)
    _revise_digest(folder, "receipt_digest", checkpoint["digest"])
    with pytest.raises(BadRecord) as exc:
        _verify(folder, sim)
    assert exc.value.issue["code"] == "receipt_mismatch" and exc.value.issue["step"] == 3


def test_metadata_is_verified_even_if_raw_steps_are_correct(folder, sim):
    _revise_digest(folder, "events_sha256", "0" * 64)
    with pytest.raises(BadRecord) as exc:
        _verify(folder, sim)
    assert exc.value.issue["code"] == "batch_mismatch"


def test_no_record_is_distinct_from_missing_source(tmp_path, sim, folder):
    batch = tmp_path / "unrecorded"
    run_batch(RunConfig(record=False, bands=("band_bonus",), max_steps=3), batch)
    with pytest.raises(BadRecord) as exc:
        _verify((batch / "episode-00000").resolve(), sim)
    assert exc.value.unknown and exc.value.issue["code"] == "not_recorded"
    (folder.parent / "report.json").unlink()
    with pytest.raises(BadRecord) as exc:
        _verify(folder, sim)
    assert exc.value.unknown and exc.value.issue["code"] == "missing_source"


def test_unexpected_folder_name_is_rejected(folder, sim):
    with pytest.raises(BadRecord) as exc:
        verify_episode(folder.parent, sim, read_json(folder / "checkpoint.json"))
    assert exc.value.issue["code"] == "invalid_path"
