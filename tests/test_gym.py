"""The compact movement and candidate contracts need no local data pack."""

import numpy as np
import pytest
from gymnasium.error import InvalidAction, ResetNeeded

from weishu_env.actions import ACTION_CODES, legal_actions
from weishu_env.encoding import encode, observation_space
from weishu_env.gym_env import CandidateSpace, terminal_outcome


@pytest.fixture()
def drag_view():
    return {
        "done": False,
        "phase": "prep",
        "legal": [["end"], ["buy", 3], ["useCommand", "effect", {"slot": 3}]],
        "observation": {
            "self": {
                "board": [{"uid": 4, "row": 2, "col": 1}],
                "hand": [None, {"uid": 5}],
                "temp": [{"uid": 7}],
                "canArrange": True,
                "directions": ["LEFT", "RIGHT", "UP", "DOWN"],
                "deployMap": [{"row": 2, "col": 1}, {"row": 2, "col": 2}],
                "moves": [
                    {"uid": 4, "withdraw": True, "mask": [3, 8], "handMask": 0},
                    {"uid": 5, "withdraw": False, "mask": [0, 0], "handMask": 1},
                    {"uid": 7, "withdraw": False, "mask": [0, 6], "handMask": 0},
                ],
            }
        },
    }


def test_menu_priority_and_move_mask_decoding(drag_view):
    actions = legal_actions(drag_view)
    drag_view["legal"].reverse()
    assert actions == legal_actions(drag_view)
    assert actions[3:] == [
        ["turn", 4, 2, 1, "LEFT"],
        ["turn", 4, 2, 1, "RIGHT"],
        ["move", 4, 2, 2, "DOWN"],
        ["withdraw", 4],
        ["reorder", 5, 0],
        ["deploy", 7, 2, 2, "RIGHT"],
        ["deploy", 7, 2, 2, "UP"],
    ]
    next(a for a in actions if a[0] == "useCommand")[2]["slot"] = 0
    assert next(a for a in drag_view["legal"] if a[0] == "useCommand")[2]["slot"] == 3
    drag_view["observation"]["self"]["canArrange"] = False
    assert len(legal_actions(drag_view)) == 3
    assert len(set(ACTION_CODES.values())) == len(ACTION_CODES)


@pytest.mark.parametrize("bad", [{"mask": [31, 0]}, {"mask": [1]}, {"uid": 123}, {"handMask": 4}])
def test_inconsistent_protocol_fails_before_action(drag_view, bad):
    drag_view["observation"]["self"]["moves"][0].update(bad)
    with pytest.raises(ValueError):
        legal_actions(drag_view)


def test_no_silent_fallback_on_incompatible_opening():
    view = {"phase": "band", "done": False, "legal": [["pickBand", "band_other"]]}
    with pytest.raises(ValueError, match="No allowed"):
        legal_actions(view, allowed_bands=("band_random",))
    with pytest.raises(TypeError):
        legal_actions(view, allowed_bands="band_other")


def test_candidate_masked_sampling():
    space = CandidateSpace(5)
    with pytest.raises(ResetNeeded):
        space.sample()
    space.available = 2
    assert {int(space.sample()) for _ in range(200)} == {0, 1}
    assert int(space.sample(mask=np.array([0, 1, 0, 0, 0], dtype=np.int8))) == 1
    with pytest.raises(InvalidAction):
        space.sample(mask=np.zeros(5, dtype=np.int8))
    with pytest.raises(InvalidAction):
        space.sample(probability=np.full(5, 0.2))


def test_result_not_in_policy_observation():
    view = {
        "round": 15,
        "done": True,
        "result": {"seed": 5, "hiddenBossId": "secret", "victory": True},
    }
    won = encode(view, [], 10)
    assert terminal_outcome({}, [], view) == 1.0
    view["result"].update(seed=15, hiddenBossId="different", victory=False)
    lost = encode(view, [], 10)
    assert all(np.array_equal(won[k], lost[k]) for k in won)
    assert observation_space(10).contains(lost)
    assert not lost["action_mask"].any()
    assert terminal_outcome({}, [], view) == -1.0
    assert terminal_outcome({}, [], {"done": False}) == 0.0
