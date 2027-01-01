"""接入按局创建的策略，示例只演示协议，能结束休整时就结束。

在项目根目录运行（每次请用新的输出目录）

    python examples/collect_agent.py run --band 复奏 --seeds 2 --record --out outputs/my-batch

从采集进度查看结果

    python -m weishu_env.viewer --watch outputs/my-batch --open
"""

from pathlib import Path

from weishu_env.__main__ import main
from weishu_env.exploration import PolicyFactory


class Agent:
    def __init__(self, opening):
        self.opening = opening

    def choose(self, observation, phase, actions):
        # 替换成你的决策函数。每次都要返回本步合法菜单中的完整动作。
        if phase == "band":
            return ["pickBand", self.opening]
        return ["end"] if ["end"] in actions else actions[0]


def create(opening, job_index, preferences):
    # 每局都会调用一次。job_index 只用于复现本局随机流，不要作为模型特征。
    return Agent(opening)


if __name__ == "__main__":
    # 把用到的其他源码、权重和配置也加入 files。记录中只会保存文件组合摘要。
    main(factory=PolicyFactory("demo-v1", create, files=(Path(__file__),)))
