"""Trusted process examples. All policies here are untrained wiring checks."""

import argparse
from pathlib import Path

import numpy as np

from weishu_env.actions import ACTION_CODES
from weishu_env.policy import CoveragePolicy
from weishu_env.viewer_adapter import serve, serve_public


def new_game():
    # Load expensive weights once outside this factory. Reset per-episode memory here.
    priorities = np.zeros(len(ACTION_CODES) + 1, dtype=np.float32)
    for kind, value in {
        "pickCommand": 15,
        "pickCard": 15,
        "pickReward": 15,
        "pickPersonalChoice": 15,
        "deploy": 12,
        "buy": 10,
        "levelUp": 9,
        "end": 8,
    }.items():
        priorities[ACTION_CODES[kind]] = value

    def model(obs, mask):
        rows = obs["actions"]
        score = priorities[rows[:, 0]]
        for row, col in obs["pieces"][obs["pieces"][:, 0] == 2, 6:8]:
            # This example avoids swapping two reserve units indefinitely.
            swap = (
                (rows[:, 0] == ACTION_CODES["deploy"])
                & (rows[:, 3] == row + 1)
                & (rows[:, 4] == col + 1)
            )
            score[swap] -= 100
        return int(np.where(mask, score, -np.inf).argmax())

    return model


def public_game():
    # The viewer owns pickBand. This policy only needs the public data at the decision.
    teacher = CoveragePolicy("band_bonus")

    def decide(view, actions):
        choice = teacher.choose(view["observation"], view["phase"], actions)
        return actions.index(choice)

    return decide


def make_weights(path: Path):
    """A reproducible 59→512→512→1 scorer, with an untrained tie-break projection."""
    from weishu_env.viewer_training import starter
    from weishu_env.viewer_trial import WIDTH

    rng = np.random.default_rng(409)
    prior = np.array(starter()["layers"][0]["weight"][0], dtype=np.float32)
    w1 = rng.standard_normal((512, WIDTH), dtype=np.float32) / 12
    w2 = rng.standard_normal((512, 512), dtype=np.float32) / 24
    w3 = rng.standard_normal((1, 512), dtype=np.float32) / 10000
    # Positive and negative ReLU channels carry the hand-specified class score.
    w1[0], w1[1] = prior, -prior
    w2[:2, :] = 0
    w2[0, 0] = w2[1, 1] = 1
    w3[0, :2] = (1, -1)
    path.parent.mkdir(exist_ok=True, parents=True)
    with path.open("xb") as stream:
        np.savez(
            stream,
            w1=w1,
            b1=np.zeros(512, dtype="<f4"),
            w2=w2,
            b2=np.zeros(512, dtype="<f4"),
            w3=w3,
            b3=np.zeros(1, dtype="<f4"),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="本机 Agent 与数值权重接入示例")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--public", action="store_true", help="用公开局面和精确动作表决策")
    mode.add_argument("--make-weights", action="store_true", help="写入一份可直接导入的 NPZ 示例")
    parser.add_argument("--manifest", action="store_true", help="另存快速导入所需的 JSON 连接文件")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1] / "outputs" / "live-models"
    if args.make_weights:
        target = root / "deployment-example.npz"
        try:
            make_weights(target)
        except FileExistsError:
            print("已保留同名文件，如需重新生成请先另存它。")
        print(target)
    elif args.public:
        serve_public(public_game, name="本机公开局面策略", output=root if args.manifest else None)
    else:
        serve(new_game, name="本机部署策略", output=root if args.manifest else None)
