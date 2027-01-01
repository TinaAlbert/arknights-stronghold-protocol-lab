# Python API 参考

[项目首页](../README.md) · [文档目录](./README.md) · [安装与启动](./getting-started.md) · [平台使用边界](./平台使用边界与反馈.md)

适用于 `weishu-env 0.5.0`、Python 3.12、观测版本 2。用项目的 Python 环境运行示例。各段 `python` 代码可单独运行，`text` 代码块只展示签名。签名中的 `*` 表示后面的参数必须按名称传递。运行对局需要已准备好的规则包和模拟内核，读取已录制的训练样本、写训练日志和单独检查记录格式可跳过内核。

| 要做的事 | 从这里开始 | 调用要点 |
| --- | --- | --- |
| 操作一局、分叉和还原 | [Session](#会话与分支) | `step(view, action)` 传完整列表，如 `["buy", 0]` |
| 对接强化学习框架 | [WeishuEnv](#gymnasium-环境) | `step(i)` 传当前合法候选的零基下标 |
| 读懂输入与动作参数 | [候选表与数值观测](#候选表与数值观测) | 第 `i` 行对应第 `i` 个完整动作 |
| 批量采集和读取样本 | [run_batch 与 TrajectoryDataset](#批量采集与训练样本) | 采集策略的 `choose` 返回完整列表 |
| 运行模型、登记本机 Agent | [模型接口](#模型对接) | 两种模型回调都返回零基下标 |
| 记录训练曲线 | [TrainingWriter](#训练指标) | 按更新次数写指标 |
| 选择或生成规则 | [版本与开局](#规则版本与开局) | 复算时按完整摘要选版本 |
| 清洗动作序列或整树、比较版本 | [离线校验](#记录与操作树校验) | 每步保存完整列表，保留参数类型 |

**包顶层** `weishu_env` 导出 `list_rule_versions`、`resolve_rules`、`validate_record`、`validate_dataset`、`check_compatibility`，可用 `weishu_env.__version__` 读取包版本。环境类和其他函数请从下文标明的子模块导入。下划线开头的模块与成员、查看器内部状态和传输协议不作为 Python 接入入口。

**默认难度有差异。** `Session.reset` 和 `WeishuEnv` 默认单人难度 20，`RunConfig` 和 `run_model_episode` 默认单人难度 1。比较两次运行时，显式对齐模式、开局池、种子、玩家设置和版本。

## 会话与分支

这段代码让两条路线从同一开局出发。主线留在原处，分支选完盟约后保存。释放分支，再从存档恢复，检查恢复后的回执。

~~~python
from weishu_env.actions import legal_actions
from weishu_env.session import Session

with Session() as sim:
    main = sim.reset(mode="mode_single_1", seed=1)
    branch = sim.clone(main)
    branch = sim.step(branch, legal_actions(branch)[0])
    saved = sim.checkpoint(branch)
    receipt = sim.receipt(branch)
    sim.drop(branch)
    assert sim.observe() == main

    current = sim.restore(saved)
    assert sim.receipt(current) == receipt
    print(current["phase"], current["round"])
~~~

### weishu_env.session

~~~text
Session(executable=None, data_dir=None, timeout=30.0, rules_version=None,
        *, rules="auto", versions_dir=None)
~~~

每个 `Session` 管理一场主局及其分支，同一实例的调用串行执行。并行对局各建一个实例。用 `with` 管理进程，手动管理时在 `finally` 中调用 `close()`。关闭后不能复用。

`executable` 可传可信内核路径。默认内核遇到需要扩展的规则包时会切换到扩展内核。`timeout` 是一次请求写入和等待回复的总秒数，须为有限正数。`data_dir`、`rules`、`versions_dir` 见[规则版本与开局](#规则版本与开局)。`rules_version` 传预期的完整规则摘要。实例属性 `engine_sha256`、`rules_version` 标明本次实际使用的版本。

| 方法 | 返回及约束 |
| --- | --- |
| `reset(mode="mode_single_20", seed=1, seats=1, players=None, team_share=None)` | 返回首个 `View`。`mode` 为模式 ID，`seed` 为环境种子，`seats` 为席位数。可给每席提供玩家配置字典组成的列表，`team_share` 以 `teamShare` 传入内核。成功后原有分支和视图全部失效 |
| `observe(view=None)` | 重新读取该分支的 `View`，省略参数时读主局。不会推进决策 |
| `step(view, action=None, *, layout=None)` | 提交一个完整动作或一份完整目标布局，恰选其一。返回下一份 `View`。布局使用内核的 `pieces`、`summons` 等字段，普通部署直接选候选动作即可 |
| `clone(view, seed=None)` | 返回独立分支的 `View`。指定新种子仅改变后续随机抽取。父分支仍可用 |
| `drop(view)` | 释放该分支，返回 `None`。释放主局会抛出 `ValueError` |
| `receipt(view)` | 返回当前视图的回执摘要 `str`，不含进程内的分支句柄 |
| `checkpoint(view=None)` | 返回可序列化为 JSON 的 `weishu-session/1` 字典。默认取主局，只含选中路线已确认的重置、分叉、操作及回执，并记录规则、内核与内容摘要 |
| `restore(checkpoint)` | 在新进程逐项核对，通过后将该路线设为主局并返回最新 `View`。旧视图全部失效，其他分支不会随存档恢复 |
| `table(name, mode="mode_single_20")` | 返回公开元数据字典。`name` 只支持 `"enemy_traits"`、`"wave_sites"` |
| `battle(spec)` | 接收内核的独立战斗规格字典，返回战报字典。与 `table` 一样，不推进本局，也不写入检查点 |

`View` 是带会话身份的字典。按只读方式使用，每条分支保留最新对象。未结束时读 `phase`、`round`、`seat`、`observation` 和 `legal`，其中 `observation["self"]` 对应正在行动的席位。先检查 `done`，终局从 `result` 取 `victory`、`roundsPassed`、`reason` 等。`session` 和 `id` 用于定位进程内的决策，不能靠复制字段或反序列化 JSON 恢复活动视图。

**异常处理** 下列异常均可从 `weishu_env.session` 导入，前四种都继承 `SessionError`，捕获时把具体异常放在前面。

| 异常 | 如何处理 |
| --- | --- |
| `StaleDecision` | 检查是否尚未重置、已经结算、混用分支或重用了上一步的视图。主局可通过 `observe()` 重新读取 |
| `EngineRejected` | 内核明确拒绝，原决策仍有效。重新核对该步的合法操作 |
| `ReplayError` | 检查存档摘要、规则、内核及失败事件，避免改写凭据绕过校验 |
| `SessionTimeout` | 请求超时，执行结果未知。保留已确认的检查点，从它恢复后再决策 |
| `SessionError` | 检查进程、扩展支持和通信。若操作未收到可靠回复，切勿直接重发。尚未关闭的会话可用 `checkpoint()` 提取已确认的主线 |

找不到内核文件时，构造器还可能抛出 `FileNotFoundError`。只需从磁盘复查一条路线时，用 `weishu_env.rollout.replay_one(checkpoint, *, executable=None, data_dir=None, rules="auto", versions_dir=None)`。传 `checkpoint.json` 路径或其父目录，成功得到含 `verified`、`engine_sha256`、`rules`、`round`、`done`、`outcome` 的字典。`verified=True` 也可能只复现了一段未结算的路线。

### 扩展内核的战斗诊断

以下函数从 `weishu_env.research` 导入，仅用于核对模拟。诊断数据可能包含决策时不可见的信息，请与策略输入分开。

| 函数 | 用法 |
| --- | --- |
| `configure(session, *, entries=0, capture=False)` | 在使用扩展内核的会话中清空缓存、计数和旧事件。`entries` 为 0 至 512 的缓存容量，`capture=True` 开启战斗事件记录。成功返回 `None` |
| `readback(session)` | 返回累计计数与本次取出的事件字典，读后清空事件队列。进程重启后需重新配置。事件溢出时抛出 `SessionError`，应缩短两次读取之间的间隔 |
| `compare(checkpoint, *, data_dir=DEFAULT_DATA_DIR, baseline=DEFAULT_EXECUTABLE, engine=RESEARCH_ENGINE, entries=32, save=None)` | 传检查点文件 `Path`，先用原内核核验，再在扩展内核重复两次，返回含 `cold` 和 `repeat` 的字典。`save` 可传新的目录 `Path` 保存战斗明细 |
| `shadow_rows(folder, predict)` | 读取 `compare` 保存的目录，为符合条件的普通战斗逐行产出含 `prediction`、`reference` 的字典。`predict(field)` 接收去掉种子的战场规格，须返回字典 |

## 候选表与数值观测

### weishu_env.actions

`legal_actions(view, *, allowed_bands=None) -> list[list]` 返回本次完整候选，终局返回空列表。`view["legal"]` 只含内核菜单。函数先稳定排序菜单，再在可布阵的 `prep` 阶段展开移动掩码，补入部署、移动、转向、撤回和手牌重排动作。每步都要重新计算，不能把上一步的编号沿用到下一步。

`allowed_bands` 在这里传**开局 ID 集合**，如 `("band_bonus",)`，仅在 `band` 阶段筛选 `pickBand`。传单个字符串会触发 `TypeError`，筛选后无可用开局会触发 `ValueError`。需要中文名称解析或检查重复项时先用 `OpeningCatalog.resolve`。

### weishu_env.encoding

~~~text
encode(view, actions, max_actions, *, preset=None) -> dict[str, numpy.ndarray]
observation_space(max_actions) -> gymnasium.spaces.Dict
preset_rows(player) -> numpy.ndarray | None
symbol(value) -> int
~~~

`encode` 接收同一步的视图和完整候选列表。`preset` 可由 `preset_rows(player)` 从单个玩家字典提取，只编码明确配置的内容。可用 `observation_space(max_actions).contains(obs)` 检查返回值。候选或表格超过容量会报 `ValueError`，不会丢弃尾行。下面的 `M` 代表 `max_actions`。

| `obs` 的键 | 类型与形状 | 读取方法 |
| --- | --- | --- |
| `scalars` | `float32 (30,)` | 按 `SCALARS` 查列序，例如 `SCALARS.index("funds")`。缺失数值通常为 −1 |
| `context` | `int32 (16,)` | 按 `CONTEXT` 查阶段、模式、地图等类别。`symbol(None)` 为 0，字符串映射到稳定整数标签。建嵌入表前应自行压缩词表 |
| `actions` | `int16 (M, 6)` | 首列为 `actions.ACTION_CODES` 中的动作码，其余五列依动作而定。填充行全零 |
| `action_mask` | `int8 (M,)` | 从第 0 行起连续的 1 为合法候选，其他为 0 |
| `shop`、`pieces`、`equipment`、`choices` | `int32`，依次为 `(32,15)`、`(96,25)`、`(128,3)`、`(128,12)` | 商店、棋子、已装备物品及当前选择。棋子按手牌、棋盘、临时区排列 |
| `preset`、`diy_bring`、`bonds`、`bond_groups`、`tiles`、`enemies`、`effects`、`marks`、`factions` | `int32`，各形状见 `TABLES` | 预设、携带项、盟约与分组、地块、来敌、效果、标记和阵营 |

例如 `["buy", 0]` 编码为 `[ACTION_CODES["buy"], 0, 1, 0, 0, 0]`。`deploy`、`move`、`turn` 的六列依次为动作码、棋子行号、0、行坐标加一、列坐标加一、方向码。棋子行号从 1 开始，用于关联 `pieces`，原始 UID 不进入数值表。方向码见 `DIRECTION_CODES`。执行动作时用原始列表或其候选下标，不能把这六列直接交给 `Session.step`。完整列序可查[编码器](../src/weishu_env/encoding.py)和[动作码表](../src/weishu_env/actions.py)。

终局观测只标明轮次、结束标志和结果阶段，其余位置使用缺失值或填充，掩码全零。模型输入使用当前公开观测，单独保存种子、回执、终局结果和训练标签。

## Gymnasium 环境

### weishu_env.gym_env

~~~text
WeishuEnv(executable=None, data_dir=None, *, mode="mode_single_20", players=None,
          allowed_bands=None, rules_version=None, rules="auto", versions_dir=None,
          max_steps=1024, max_actions=4096, reward_fn=terminal_outcome, timeout=30.0)
~~~

只支持单人模式。`players` 最多含一个玩家字典。`allowed_bands` 接受一组开局名称或 ID，默认不筛选。`max_actions` 是固定的离散空间容量，`max_steps` 是每局决策上限，设为 `None` 可取消步数限制。内核、规则和超时参数与 `Session` 相同。下例用固定种子选择复奏、购买第一件商品，并在第 5 步检查截断。

~~~python
from weishu_env.gym_env import WeishuEnv

with WeishuEnv(mode="mode_single_1", allowed_bands=["复奏"], max_steps=5) as env:
    obs, info = env.reset(seed=1)
    while True:
        assert env.observation_space.contains(obs)
        assert info["action_count"] == int(obs["action_mask"].sum())
        index = env.action_index(["buy", 0]) if info["phase"] == "prep" else 0
        obs, reward, terminated, truncated, info = env.step(index)
        if terminated or truncated:
            break
    print(env.steps, reward, terminated, truncated)
    print(info.get("outcome"), info.get("truncation"))
    if truncated:
        assert obs["action_mask"].any() and not env.action_masks().any()
~~~

| 方法 | 行为 |
| --- | --- |
| `reset(*, seed=None, options=None)` | 返回 `(obs, info)`。`seed` 用 0 至 4294967295 的 Python 整数，省略时从环境随机数生成器抽取。非空 `options` 会触发 `ValueError`，模式等配置在构造时设置 |
| `step(action)` | 返回 `(obs, reward, terminated, truncated, info)`。传入当步整数下标，越界、被屏蔽或传入布尔值均触发 `gymnasium.error.InvalidAction` |
| `action_index(action)` | 用完整动作查当前下标，找不到时抛出 `InvalidAction` |
| `action_masks()` | 返回长度 `max_actions` 的布尔数组。`env.action_space.sample()` 默认仅在当前合法区间抽样，需固定抽样序列时另调 `env.action_space.seed(seed)` |
| `step_layout(layout)` | 提交完整目标布局，返回与 `step` 相同的五元组。此入口不占离散候选行，奖励函数收到的动作是 `["layout", layout]` |
| `close()` | 清除候选并关闭会话，使用 `with` 时自动执行 |

`info` 给出 `phase`、`round`、`seat`、`action_count`、`observation_version`。`terminated=True` 表示已结算，`info["outcome"]` 包含 `victory`、`roundsPassed` 和 `reason`。仅达到步数上限时 `truncated=True`，`info["truncation"]` 为 `"step_limit"`。此时返回的 `obs` 仍保留真实的下一步掩码，方便估计后续价值，但环境的活动候选已清空。两种结束情况都要再次 `reset`，否则继续 `step` 会抛出 `gymnasium.error.ResetNeeded`。

默认 `terminal_outcome(before, action, after)` 在获胜、失败、未结算时分别返回 `1.0`、`-1.0`、`0.0`。自定义 `reward_fn` 接收前后原始视图和完整动作，返回有限数值。奖励在内核推进后才计算，回调异常或返回非有限值时应重置环境。`env.view`、`env.actions` 供只读诊断，不要绕过环境推进 `env.session`。

## 批量采集与训练样本

### weishu_env.rollout

~~~text
RunConfig(mode="mode_single_1", bands=FIRST_BANDS, first_seed=1, seeds_per_band=1,
          workers=1, record=False, check_observations=False, max_steps=1024,
          max_actions=4096, cache_entries=0, players=None, executable=DEFAULT_EXECUTABLE,
          data_dir=None, policy="coverage-v1", preferences=None, preference_source="api",
          rules="auto", versions_dir=None)
run_batch(config, folder, *, factory=None) -> dict
~~~

以下示例会写入临时目录，退出时自动清理。若要保留数据，把 `folder` 改成其他尚不存在的 `Path`。

~~~python
from pathlib import Path
from tempfile import TemporaryDirectory

from weishu_env import validate_dataset
from weishu_env.dataset import TrajectoryDataset
from weishu_env.rollout import RunConfig, replay_one, run_batch

if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        folder = Path(tmp) / "batch"
        cfg = RunConfig(bands=("band_bonus",), record=True, max_steps=8)
        report = run_batch(cfg, folder)
        data = TrajectoryDataset(folder)
        assert data.verify() == len(data) == report["decisions"]
        sample = next(iter(data))
        assert sample.observation["action_mask"][sample.action_index] == 1
        print(replay_one(folder / data.episodes[0].directory))
        print(validate_dataset(folder, level="strict")["counts"])
~~~

- `bands` 为有序且不重复的开局名称或 ID 列表或元组，默认值见 `weishu_env.actions.FIRST_BANDS`。从 `first_seed` 起连续取 `seeds_per_band` 个 uint32 种子，每个种子按顺序运行所有开局。总局数为 `len(bands) * seeds_per_band`。
- `workers` 为 1 至 8 个工作进程，`max_steps`、`max_actions` 均要求正整数。`check_observations=True` 会逐步检查观测空间。`cache_entries` 为 0 至 512，启用精确战斗缓存需要扩展内核。
- `players` 如提供须为只含一个字典的列表。`preferences` 支持 `operators`、`bonds`、`loadouts`，用 `preference_source` 标明来源。`weishu_env.preferences.validate_preferences(raw, data_dir)` 校验并返回偏好字典。配装与玩家预设冲突时抛出 `PreferenceError`。
- `cfg.validate(*, factory=None)` 检查配置，成功返回 `None`。`cfg.resolved(*, factory=None)` 返回含规则摘要、规范化开局 ID 和合并预设的新配置。`run_batch` 会自行执行解析。无效配置通常抛出 `ValueError`，已存在的 `folder` 会触发 `FileExistsError`。
- 成功时写出 `manifest.json`、每局的 `summary.json` 与 `checkpoint.json`，最后写 `report.json` 并返回该报告字典。`episodes`、`decisions`、`terminated`、`truncated`、`wins` 为汇总，`episodes_detail` 按任务顺序列出单局。缺最终报告的目录视为未完成。**需要训练样本时必须传 `record=True`**，这会额外生成每局的 `events.jsonl.gz`。

### weishu_env.exploration

`PolicyFactory(name, build, files)` 传给 `run_batch(..., factory=factory)`。`name` 用 1 至 48 个英文字母、数字、下划线或短横线，以字母或数字开头。`files` 为按固定顺序排列的非空路径元组，列出策略代码、配置和权重。`factory.fingerprint()` 只覆盖策略标识和所列文件。没有工厂时使用内置采集示例。

每局调用一次 `build(opening, job_index, preferences)`。返回的对象实现 `choose(observation, phase, actions)`，接收当前席位的原始公开观测、阶段和完整候选列表，返回其中一个**完整列表**。到 `band` 阶段必须返回 `["pickBand", opening]`。交回下标、换用布尔值代替整数、改选其他开局都会触发 `ValueError`。多进程时将工厂函数定义在可导入模块的顶层，批次调用放在主程序保护块内。参见[自定义采集器](../examples/collect_agent.py)。

### weishu_env.dataset

`TrajectoryDataset(folder, *, split=None, rules_version=None, engine_sha256=None)` 只读已完成且录制轨迹的采集批次。可传完整规则、内核摘要限定来源。读取无需启动内核，文件、摘要、动作或边界不一致时可在构造或迭代期间抛出 `DatasetError`。

| 接口 | 结果 |
| --- | --- |
| `data.episodes`、`len(data)` | 前者是筛选后的 `Episode` 元组，后者是决策样本数 |
| `iter(data)`、`data.iter_episode(ep)` | 依次读取全部选中样本或一局样本。`ep` 取自 `data.episodes` |
| `DecisionSample` | `observation` 为动作前数值观测，`action_index` 为标签，另有 `reward`、`terminated`、`truncated`、从 0 起的 `step` 和 `episode` |
| `data.verify()` | 读完整个选定集合，检查压缩流、动作、摘要和末尾边界，返回样本数。需要用内核重新执行动作时调用 `validate_dataset` |
| `split_for_seed(seed)` | 按种子固定分桶，返回 `"train"`、`"validation"` 或 `"test"`，分别占 80、10、10 个桶。`split=None` 读取全部，小批次各组实际比例会波动 |

同一种子跨开局和版本共享分组。操作树的同源分支也要随父局一起划分。`Episode` 中的种子、结局、开局和分组均为元数据，不能加入策略输入。

[网页批量导出](./批量对局.md) 是 `weishu-viewer-batch/1`，不能用 `TrajectoryDataset` 直接读取。ZIP 解压后逐份检查 `games/001/checkpoint.json` 等文件。JSONL 则逐行解析，把每行的 `checkpoint` 字典交给 `validate_record`。

## 模型对接

| 入口 | 每步参数 | 谁选择 `pickBand` |
| --- | --- | --- |
| `run_model_episode` | `model(obs, mask)`，数值观测与布尔掩码 | 模型选择，包括池中只有一个开局时 |
| 试跑页 `serve` 默认模式 | `decide(obs, mask)`，与上行相同 | 平台按赛前设置选择 |
| 试跑页 `serve_public` | `decide(view, actions)`，公开视图与完整候选列表 | 平台按赛前设置选择 |

三个接口均返回当前候选表的零基下标。以下示例在每步只选第一个合法候选，演示记录与复算。示例运行 5 步即截断，临时记录会自动清理。

~~~python
from tempfile import TemporaryDirectory
from weishu_env.model_play import run_model_episode, verify_model_episode

def first_legal(obs, mask):
    return int(mask.nonzero()[0][0])

with TemporaryDirectory() as tmp:
    folder = run_model_episode(
        first_legal, output_dir=tmp, run_id="demo", update=0,
        model_version="first-v1", allowed_bands=["band_bonus"], max_steps=5,
    )
    summary = verify_model_episode(folder)
    print(summary["steps"], summary["truncated"], summary["outcome"])
~~~

### weishu_env.model_play

~~~text
select_model_action(model, obs) -> int
run_model_episode(model, *, output_dir=DEFAULT_OUTPUT_DIR, run_id, update,
                  model_version, weights_sha256=None, seed=1, mode="mode_single_1",
                  allowed_bands=None, players=None, max_steps=1024, max_actions=4096,
                  executable=None, data_dir=None, rules="auto", versions_dir=None,
                  stop_requested=None) -> Path
read_model_episode(directory) -> dict
verify_model_episode(directory, *, executable=None, data_dir=None,
                     rules="auto", versions_dir=None) -> dict
~~~

- `select_model_action` 从 `obs["action_mask"]` 构造布尔掩码副本，调用一次模型。允许 Python 或 NumPy 整数标量。返回布尔值、数组或分数会触发 `TypeError`。无合法掩码、下标越界或选中填充行时抛出 `ValueError`。
- `run_model_episode` 在开局后调用模型可选的 `reset()`。必填 `run_id` 为实验短名，`update` 为非负更新次数，`model_version` 为模型版本标签。可传完整小写 `weights_sha256` 标注权重来源。限制为 1 至 1024 步、1 至 65536 行候选。默认在 `outputs/model-games` 下发布单局目录，包含 `summary.json`、`decisions.json`、`checkpoint.json`。无参回调 `stop_requested()` 返回真会抛出 `ModelEpisodeCancelled`。取消或模型出错不发布残局，达到步数上限则发布带截断标记的记录。
- `read_model_episode` 只检查文件格式和摘要。`verify_model_episode` 还用匹配的内核重新计算观测、候选身份、回执与结局。两者成功都返回摘要字典，材料校验失败会抛出 `ValueError`。复算过程不调用原模型，无法证明指定权重会作出同样选择。

### weishu_env.viewer_adapter

~~~text
serve(factory, *, name, output=None, **options)
serve_public(factory, *, name, output=None, control="all", max_actions=4096)
register(factory, *, name, max_actions=4096, control="all", public=False)
~~~

`factory()` 每局创建一个新的决策函数。`serve` 和 `serve_public` 在本机登记并阻塞服务，正常退出时移除登记，可传 `output` 目录另存连接说明。`serve` 把 `options` 传给 `register`。`public=True` 对应 `serve_public`，此时 `view` 只含 `observation`、`phase`、`round`、`done` 和 `seat`，完整动作由第二个参数单独提供。

`control="all"` 接管除选择开局外的赛前和局内决策，`"play"` 跳过初始赛前流程。名称限 1 至 48 个可打印字符，候选容量为 1 至 65536，配置错误会抛出 `ValueError`。需要自己管理生命周期时，在 `with register(factory, name="demo") as worker` 内调用 `worker.serve_forever(stop=None)`，可传 `threading.Event` 通知服务停止。`worker.manifest` 是本次登记信息。参见[模型试跑协议](./模型试跑协议.md)和[完整服务示例](../examples/serve_agent.py)。

## 训练指标

### weishu_env.training_metrics

~~~text
TrainingWriter(root, run_id, *, algorithm, model, versions=None, custom_metrics=None)
writer.log(step, metrics, *, env_steps=None, status="running", message=None)
writer.finish(status="completed")
TrainingMonitor(root)
~~~

`root` 指向训练日志根目录，`run_id` 为新实验短名。`TrainingWriter` 独占创建实验目录，重名抛出 `FileExistsError`。用 `with` 管理时正常退出记为 `completed`，异常退出记为 `failed`。主动停止可先调用 `finish("stopped")`。`log` 和 `finish` 均返回 `None`。

`step` 为累计更新次数，可同一步分次写入不同指标。`env_steps` 为累计环境决策数，首次上报后不能省略或回退。`metrics` 是非空字典，值用有限的 Python 数值。运行状态可选 `running`、`saving`、`evaluating`。无效指标或计数回退会抛出 `ValueError`。`TrainingMonitor(root).snapshot()` 返回近期实验概览，`history(run_id)` 复查一个可见实验的日志并返回详情。指标清单、自定义字段、版本标签和完整代码见[训练指标接入](./训练指标接入.md)。

## 规则版本与开局

~~~python
from weishu_env import list_rule_versions, resolve_rules
from weishu_env.catalog import OpeningCatalog
from weishu_env.rules import verify_rules

standard = next(row for row in list_rule_versions() if row["latest"])
directory = resolve_rules(recorded=standard["rules_version"])
assert verify_rules(directory) == standard["rules_version"]
catalog = OpeningCatalog(directory)
print(catalog.resolve(["复奏"], "mode_single_1"))
~~~

### weishu_env

`list_rule_versions(*, versions_dir=None) -> list[dict]` 列出本地已校验的规则包。每项包含 `selector`、`name`、`rules_version`、`season`、`source`、`latest` 和 `required_extensions`。示例需要已安装标准包。

`resolve_rules(rules="auto", *, data_dir=None, recorded=None, versions_dir=None) -> Path` 选择规则目录。

- `"auto"` 默认遵循 `recorded` 的完整小写 SHA-256，没有记录时使用项目锁定的标准包。显式传入 `data_dir` 则固定该目录，仍核对原档摘要。
- `"latest"` 和 `"base"` 指向项目锁定的标准包。也可使用包名、完整摘要或唯一的 8 至 63 位小写十六进制前缀。`rules` 不接收路径。
- `versions_dir` 指定版本库根目录，替代默认的 `data/versions` 与 `data/viewer-versions`，标准包仍从 `data/base` 读取。选择无效、版本缺失、匹配不唯一或与原档不符时抛出 `weishu_env.rule_selector.RuleSelectionError`，具体原因见 `exc.code`。

### weishu_env.catalog 与 weishu_env.rules

`OpeningCatalog(data_dir)` 按指定版本读取开局目录。`entries(mode)` 返回含 `id`、`name`、`enabled` 和停用原因 `reason` 等字段的列表。`id_for(value)` 将名称或 ID 解析成 ID。`resolve(values, mode)` 还会校验模式适用性并返回有序 ID 元组，`values=None` 取该模式全部适用开局。`from_pool(path, mode)` 从含 `schema=1`、`name`、`bands` 的 JSON 文件读取。同名不唯一、重复、空池或模式禁用时抛出 `RuleError`。

| 规则函数 | 返回及约束 |
| --- | --- |
| `rules_digest(data_dir)` | 计算内核输入文件路径及内容的组合摘要 `str` |
| `verify_rules(data_dir)` | 核对赛季及适用的锁文件或清单，再返回摘要。无清单的外部原始包只能识别内容，来源需另行核实 |
| `build_rules(base_dir, patch, output_root, *, prepublish=None)` | `patch` 用字典或 JSON 文件路径，含 `schema=1`、`name`、`base_sha256`、`changes` 四项。父包摘要由 `verify_rules` 取得。输出根目录必须位于父包之外。返回新建或复用的版本目录 `Path`。可选 `prepublish(path)` 接收待发布目录 |
| `diff_rules(before, after)` | 返回差异字典。`recognized_changes` 列出识别的修改，同时检查 `exact_rebuild`、`unverified_files`、`warnings`，确认这些修改能否解释全部文件差异 |

规则内容或修改单无效时通常抛出 `weishu_env.rules.RuleError`，它继承 `ValueError`。可用 `python -m weishu_env.rules supported` 查询当前支持的操作。

## 记录与操作树校验

### weishu_env

~~~text
validate_record(source, *, mode=None, seed=None, band=None, players=None,
                team_share=None, executable=None, data_dir=None, rules="auto",
                versions_dir=None, level="legal", require_complete=False,
                on_error="keep_valid") -> dict
validate_dataset(source, *, workers=4, rules="auto", level="legal",
                 require_complete=False, on_error="keep_valid", mode=None,
                 seed=None, band=None, players=None, team_share=None, executable=None,
                 data_dir=None, versions_dir=None, progress=None, output_dir=None) -> dict
check_compatibility(source, *, target=None, level="state", rules="auto",
                    data_dir=None, target_data_dir=None, executable=None,
                    target_executable=None, versions_dir=None, mode=None, seed=None,
                    band=None, players=None, team_share=None, reward_fn=None) -> dict
~~~

### 单份记录

`validate_record` 接受字典、原始动作列表、单份文件路径或采集器的单局目录。字符串按路径处理。裸动作列表复算时补上 `mode` 和实际 `seed`，静态试跑序列还要给 `band`。需要匹配原始玩家预设时传 `players`、`team_share`。支持普通 JSON、[操作树](./操作树导出.md) 的 JSONL 和相应 gzip 文件。检查不会修改原件。

下例包含一个非法分支。原件检查失败，保留的兄弟分支可单独复算。

~~~python
from weishu_env import check_compatibility, validate_record

tree = {
    "mode": "mode_single_1",
    "seed": 1,
    "nodes": [
        {"id": "root", "parent": None, "action": None},
        {"id": "left", "parent": "root", "action": ["pickBondGroup", 0]},
        {"id": "right", "parent": "root", "action": ["buy", 0]},
    ],
}
report = validate_record(tree)
print(report["status"], report["issues"][0]["node"])
clean = report["cleaned"]
assert clean is not None and validate_record(clean)["valid"]
print(check_compatibility(clean, target="latest")["status"])
~~~

| 选项 | 含义 |
| --- | --- |
| `level="schema"` | 只查结构、现有封装与树拓扑，不启动内核，不生成清洗副本 |
| `level="legal"` | 依次复算动作，核对已有证据。允许有效片段 |
| `level="strict"` | 还要求原始回执或完整公开帧等证据。仅有动作可能得到 `missing_evidence` |
| `require_complete=True` | 每条原始路线都必须结算，战败也算完成。与 `schema` 同用会抛出 `ValueError` |
| `on_error` | `"keep_valid"` 尽量保留有效前缀或子树，`"reject"` 只为通过的记录生成副本，`"report"` 只诊断。严格校验失败或无法核验时不生成副本 |

先读 `status`。`valid` 表示满足本次标准，`invalid` 表示发现错误，`unverifiable` 表示缺少起点、证据或对应运行环境。`valid` 布尔字段只在通过时为真，`complete` 单独说明是否已结算。`issues` 记录问题，动作的 `step` 从 1 开始，检查点的 `event` 从 0 开始，树还可定位到 `node`、`parent`。`kept_steps`、`rejected_steps`、`skipped_steps` 区分保留、直接拒绝和因前序失败跳过的动作。`cleaned` 可能为 `None`，清洗出的轻量树可用 `legal` 复查。

### 多份记录

`validate_dataset` 接受文件路径、目录或路径集合。目录按路径排序扫描，每个采集单局目录作为一份记录。`workers` 是正整数线程数。`progress(done, total, row)` 在调用线程按输入顺序收到精简报告。返回值含 `total`、`valid`、`counts`、`issue_counts`、按版本归组的 `groups` 和逐份 `reports`。空批次不通过。

要保存完整诊断和可用副本，传入新的或空的 `output_dir`，非空目录会触发 `FileExistsError`。逐份报告写入 `reports.jsonl`，其中 `cleaned_path` 相对输出目录，最后写 `summary.json`。进度回调异常与写入错误会向调用者传播。

### 跨版复验

`check_compatibility` 先核对单份原始记录，通过后才在目标内核和规则上重放相同操作。`rules`、`data_dir`、`executable` 指定来源，`target`、`target_data_dir`、`target_executable` 指定目标。省略 `target` 时默认对照 `"latest"`，若已传 `target_data_dir` 则按该目录选择。

`level="legal"` 只比较动作是否仍可执行，`"state"` 加查公开状态、候选和结局，`"reward"` 再比较奖励和完整路线的收益。仅奖励级别可传确定性的 `reward_fn(before, action, after)`，返回有限数值。级别或回调配置错误会触发 `ValueError`。

返回的 `status` 为 `compatible`、`incompatible` 或 `unverifiable`。查看 `actions_compatible`、`state_compatible`、`reward_compatible` 及 `first_state_difference` 等字段定位差异。未检查的项目可能为 `None`，未结算片段无法确定整局收益。复验只覆盖给出的路线。字段细节和格式限制见[离线记录校验](./离线记录校验.md)。
