"""Build a public replay directly from a local single-player run."""

from copy import deepcopy

import pytest

from weishu_env._replay_record import InvalidReplay, verify_replay
from weishu_env.actions import legal_actions
from weishu_env.policy import CoveragePolicy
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
def recorded(sim):
    mode, seed, band = "mode_single_1", 1, "band_amiya"
    view = sim.reset(mode, seed)
    stage = view["observation"]["map"]
    policy = CoveragePolicy(band)
    moves = []
    while not view["done"]:
        action = policy.choose(view["observation"], view["phase"], legal_actions(view))
        moves.append([view["phase"], view["round"], action])
        view = sim.step(view, action)
    result = view["result"]
    stats = result["players"][0]["stats"]
    doc = {
        "format": "weishu-replay/1",
        "policy": "LocalAgent_1",
        "style": "test-v1",
        "rules": sim.rules_version,
        "engine": sim.engine_sha256,
        "start": {
            "mode": mode,
            "band": band,
            "bands": ["band_gain", band],
            "drawSeed": 1,
            "maps": [stage],
            "map": stage,
            "requestedSeed": seed,
            "seed": seed,
        },
        "moves": moves,
        "receipts": [event["receipt"] for event in sim.checkpoint(view)["events"]],
        "finish": fingerprint(result),
        "result": {
            "victory": result["victory"],
            "reason": result["reason"],
            "rounds_passed": result["roundsPassed"],
            "leaks": int(stats["leaks"]),
            "kills": int(stats["kills"]),
            "perfect_rounds": int(stats["perfectRounds"]),
            "boss_damage": int(stats["bossDamage"]),
            "activated_layers": int(stats["activatedLayers"]),
        },
    }
    doc["sha256"] = fingerprint(doc)
    return doc


@pytest.fixture
def doc(recorded):
    return deepcopy(recorded)


def _refresh(doc):
    doc.pop("sha256")
    doc["sha256"] = fingerprint(doc)


def _reject(sim, doc, code, step, *, refresh=True):
    if refresh:
        _refresh(doc)
    with pytest.raises(InvalidReplay) as exc:
        verify_replay(doc, sim)
    assert (exc.value.code, exc.value.step) == (code, step)
    assert str(exc.value)


def test_verify_draw_and_fixed_opening_without_mutating_source(sim, doc, recorded):
    view = verify_replay(doc, sim)
    assert view["done"] and fingerprint(view["result"]) == doc["finish"]
    assert doc == recorded
    doc["start"].update(bands=[doc["start"]["band"]], drawSeed=None, maps=[])
    _refresh(doc)
    assert verify_replay(doc, sim)["done"]


def test_file_digest_and_recomputed_version(sim, doc):
    doc["engine"] = "0" * 64
    _reject(sim, doc, "digest_mismatch", None, refresh=False)
    _reject(sim, doc, "version_mismatch", None)


@pytest.mark.parametrize(
    ("key", "value", "code"),
    [
        ("path", "unused.json", "invalid_format"),
        ("style", "MyStyle", "invalid_format"),
        ("policy", "a/b", "invalid_format"),
        ("policy", "x" * (256 * 1024), "too_large"),
        ("receipts", [], "receipt_mismatch"),
        ("moves", [], "invalid_moves"),
        ("moves", [[]] * 801, "invalid_moves"),
    ],
)
def test_invalid_file(sim, doc, key, value, code):
    doc[key] = value
    _reject(sim, doc, code, None)


@pytest.mark.parametrize(
    "change",
    [
        {"mode": []},
        {"requestedSeed": True},
        {"seed": 2},
        {"seed": 2**32},
        {"map": "missing"},
        {"maps": ["invalid"]},
        {"maps": ["b", "a"]},
        {"bands": ["band_amiya", "band_amiya"]},
        {"bands": ["missing", "band_amiya"]},
        {"drawSeed": 0},
        {"drawSeed": True},
        {"drawSeed": None},
    ],
)
def test_recomputed_digest_does_not_hide_invalid_setup(sim, doc, change):
    doc["start"].update(change)
    _reject(sim, doc, "invalid_start", 0)


@pytest.mark.parametrize("step", [0, 1, 4])
def test_receipt_is_checked_before_the_next_move(sim, doc, step):
    doc["receipts"][step] = "0" * 64
    doc["moves"][step] = []
    _reject(sim, doc, "receipt_mismatch", step)


@pytest.mark.parametrize(
    ("field", "value", "code"),
    [
        (0, "prep", "phase_mismatch"),
        (1, False, "invalid_step"),
        (1, 1, "round_mismatch"),
        (2, ["pickBondGroup", False], "illegal_action"),
        (2, ["pickBondGroup", 0.0], "illegal_action"),
        (2, ["buy", 0], "illegal_action"),
    ],
)
def test_first_move_is_typed_and_legal(sim, doc, field, value, code):
    assert doc["moves"][0] == ["bond", 0, ["pickBondGroup", 0]]
    doc["moves"][0][field] = value
    _reject(sim, doc, code, 1)


def test_otherwise_legal_opening_must_match_the_draw(sim, doc):
    index = next(i for i, row in enumerate(doc["moves"]) if row[0] == "band")
    doc["moves"][index][2] = ["pickBand", "band_gain"]
    _reject(sim, doc, "illegal_action", index + 1)


def test_cannot_silently_truncate_or_append_moves(sim, doc):
    doc["moves"].append(doc["moves"][-1])
    doc["receipts"].append(doc["receipts"][-1])
    _reject(sim, doc, "extra_action", len(doc["moves"]))
    del doc["moves"][-2:]
    del doc["receipts"][-2:]
    _reject(sim, doc, "incomplete", len(doc["moves"]))


def test_native_and_public_results_are_independently_verified(sim, doc):
    doc["result"]["victory"] = int(doc["result"]["victory"])
    _reject(sim, doc, "result_mismatch", len(doc["moves"]))
    doc["finish"] = "0" * 64
    _reject(sim, doc, "finish_mismatch", len(doc["moves"]))
