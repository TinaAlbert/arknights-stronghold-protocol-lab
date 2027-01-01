# 安装与使用指南

[项目首页](../README.md) · [文档目录](README.md) · [Python API](Python-API.md)

第一次使用，建议先让固定策略跑一局，再回到第一次购买前换一件商品，比较两条路线。只想看已有训练日志或采集进度，可以跳到[只读监控](#只读监控)。

## 在 Windows 上启动

将社区源码完整解压到可写的独立目录。打开含有 `prepare.ps1` 和 `pyproject.toml` 的文件夹，在地址栏输入 `powershell` 并回车。下文所有命令都从这里运行，无需手动激活虚拟环境。

### 完整对局实验室

1. 安装 uv、Python 3.12、Git 和 Rust 1.88 或以上版本（含 Cargo）。缺少 Python 3.12 时，可用 `uv python install 3.12` 安装。Windows 上还需要本机 C/C++ 链接工具，可在 Visual Studio Build Tools 中选「使用 C++ 的桌面开发」，包含 MSVC 和 Windows SDK。
2. 安装工具后重新打开 PowerShell，依次执行下列命令。第一行若找不到某个命令，先补齐对应工具。首次准备需要联网下载依赖、上游源码和赛季表格，并在本地编译。

~~~powershell
Get-Command uv, git, rustc, cargo
.\prepare.ps1
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env doctor
~~~

3. 看到 `rules_version`、`engine_sha256` 和大于零的 `available_actions`，说明已能开局。双击 **打开对局实验室.cmd**，或在 PowerShell 中运行 `.\打开对局实验室.cmd`。以后可以直接用这个入口。

[准备脚本](../prepare.ps1)按 [uv.lock](../uv.lock) 恢复 `.venv`，再按[内核锁文件](../config/engine.lock.json)准备 Arknights-Stronghold-Rust 和赛季数据。标准规则在 `data/base`，运行内核在 `build/runtime`。源码包不附编译好的内核、赛季表格、游戏素材包、对局记录或训练好的权重。首页截图使用了可选图片，未配置时棋盘用职业标记显示干员。详见[更换规则和外观](#更换规则和外观)。

### 只读监控

只需 uv 和 Python 3.12，无需准备模拟器。首次执行 `uv sync --frozen`，然后双击 **打开训练监控.cmd** 查看 `outputs/training` 下的训练日志。还没接入日志时会显示引导页。

**采集进度不会自动查找批次**。要看进度，请在启动时用 `--watch` 指向一次命令行采集的输出目录，然后点「采集进度」。例如，跟踪下文的 `outputs/my-batch` 可以运行 `.\打开训练监控.cmd --watch outputs/my-batch`。也可直接启动 Python 服务，用 `--training-root` 指定存放多次训练的根目录。

~~~powershell
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env.viewer --monitor-only --port 0 --training-root outputs/training --watch outputs/my-batch --open
~~~

### 打开和关闭页面

服务只监听本机。社区版实验室优先使用 `127.0.0.1:8771`，默认端口被占用时会自动换端口。独立监控每次自动分配端口。**以这次启动窗口打印的地址为准**，浏览器没有自动打开时复制完整地址。

完整实验室在同一地址提供对局 `/`、模型试跑 `/studio`、接入手册 `/guide`、训练监控 `/training` 和采集进度 `/progress`。也能从「记录库」进入「采集进度」。

使用时保留终端窗口。关闭浏览器标签页后服务仍在运行。先导出要保留的记录，若有教学作业，到启动它的实验室点「停止作业」，再回到相应终端按 `Ctrl+C` 结束服务。外部训练程序由它自己控制。

## 回到购买前改一步

1. 在「赛前设置」选单人难度 1、仅复奏开局，保留标准规则和默认配装，地图留空。在「高级选项」打开「沿用种子」，把局内种子设为 `1`，开局抽签种子设为 `0`。点「应用设置」，回到首页点「开始新局」。固定策略会先生成一条可回放的路线。
2. 按 `End` 跳到最后一步。「操作记录」只列出截至当前进度已完成的操作。打开它，按「购买」筛选。这个例子的第一次购买在第 5 步，点旁边的「改这一步」回到付款前。
3. 在商店点另一件买得起的商品。沿用旧动作会进入已有节点，改选才会分叉。点「对照」查看结果，点「上一分叉」再试另一种选择。手动改选后的自动续推由固定策略执行。
4. 结算后棋盘停止操作，仍可回到更早的节点改选。「返回首页」后可在同一标签页点「继续本局」。**刷新、另开一局或关闭服务前，先保存或导出。**

| 要保留什么 | 用哪个入口 |
| --- | --- |
| 下次在实验室重看当前分支和直接来源 | 点「此前操作」旁的保存图标，再从「记录库」打开 |
| 所有分支和后续推演 | 点「此前操作 → 导出」，选 JSON、JSON Lines 或可用的压缩 JSON。整树供离线分析，目前不能整棵导回界面 |
| 让模型试跑页按某条路线走 | 点「模型试跑」旁的下拉按钮，在「本局操作序列」里点「导出」，同时记下开局条件 |

浏览器不支持「另存为」时，可选「浏览器下载」。文件结构和逐路读取示例见[操作树导出](操作树导出.md)。

### 直接在棋盘和商店操作

用空格播放或暂停，左右方向键逐步查看。打开「关键节点」可按掉血、晋升等事件筛选，用 `[` 和 `]` 前后跳转。右下角「此前操作」的圆点代表动作**完成后**的局面。要改第 5 步，就先点第 4 步。

| 操作 | 做法 |
| --- | --- |
| 购买、升级、冻结、刷新 | 点商品购买，点商店最左侧等级升级。休整时按 `S` 冻结未售商品，按 `D` 刷新并解冻 |
| 部署、移动、互换 | 将干员拖到亮格，松手后指向箭头预览范围。点箭头、按方向键或从圆心向外划动确认朝向 |
| 转向、撤回、出售 | 选中干员后点原格转向，拖到手牌空位撤回。拖到商店右侧资金区，看清卖价或换牌提示，亮起时松手出售，移开取消 |
| 换装备 | 把临时区装备拖给高亮干员。满槽时选一件换下再确认。悬停或用 `Tab` 聚焦可查看效果 |
| 使用策略指令 | 悬停或聚焦战场右上角的策略头像查看条件。已就绪的无目标指令单击施放，有目标时拖到高亮对象，或点击头像再点「选择目标」 |

按 `Esc` 逐层取消选择。悬停盟约可看关联干员，暗色头像表示选池禁用。有限制时，先看它限制的是招募还是效果，单纯限制选池的盟约仍可能激活。

## 固定开局和批量比较

在「赛前设置」中，开局和地图单选固定，多选从可用项中抽取。地图不选时按难度自带的分布抽取。「干员配装」可改技能和模组。「我的方案」可保存、导出或导入。首页点「应用设置」，已有对局时点「应用到下局」，当前回放保持原样。仅关闭设置面板会留下草稿。

**重现一次抽签**时，在「高级选项」打开「沿用种子」。局内种子影响地图和局内随机过程，开局抽签种子只控制多选开局。已有一局时可点「用本局配置替换草稿」。只点「取用当前局的种子」时，还要保持开局名单及顺序、地图池、配装和规则一致。限定地图可能使实际种子 `seed` 不同于请求值 `requestedSeed`，请把两者都留在记录里。手动改选需要另存操作记录。

| 要回答的问题 | 在「批量对局」里选择 |
| --- | --- |
| 同一策略从不同开局开始，结果怎样 | 「按赛前设置」。使用已应用的方案，按启用的导入策略或固定策略重新开局 |
| 同一阵容只换后续抽卡，结果怎样 | 停在尚未结算的节点，点「开始新局」旁的批量按钮，选「从当前步续演」。已出现的商店和操作保持不变，后续由固定策略接手 |

每批可生成 1–100 局。先试 3 局，点「本局后暂停」等本局结束，再点「查看」逐局复盘。刷新或开始下一批前点「导出整批」。ZIP 或 JSONL 包含已生成的全部记录，筛选只改变显示。续演共享前期经历，统计独立开局时按父局计数。详见[批量对局](批量对局.md)。

## 试跑模型和教学训练

打开「模型试跑」，先选「优先部署 · 手写评分」或导入[示例评分器](../examples/agent-dense.json)，点「开始试跑」。这两项都用于检查接入流程。还可以导入符合[模型试跑协议](模型试跑协议.md)的 NPZ 权重。

想看一个可复现的短例子，导入[首轮试走](../examples/agent-sequence.json)，选单人难度 1、仅复奏、默认配装和标准规则，不选地图，打开「固定种子」并把对局种子设为 `1`。它只执行购买、部署、再购买三步，序列用完就停止。打开回放后可手动接管。

- **比较两个模型**时，点「跨种子配对」，选好第一个模型后点「将当前模型设为 A」，再选择 B。输入 `1,2,3`，点「开始配对」。两边共用开局设置和这份种子清单。点 A 或 B 的结果可回到首次分歧。模型内部的随机数仍需自行固定。
- **体验训练**时，从完整实验室进「训练监控 → 新建教学训练」，选难度和开局后点「开始训练」。结束后点「试跑模型」或「导出权重」。用另一组种子比较表现，单看训练损失无法判断胜率。
- **接入外部训练器**时，用 `TrainingWriter` 向训练根目录上报指标。点曲线可查看某次更新，选择「按更新次数对比」可对照另一组记录。详见[训练指标接入](训练指标接入.md)。

### 让自己的程序做决策

保持实验室运行，在项目根目录另开 PowerShell，启动可信的[本机 Agent 示例](../examples/serve_agent.py)。

~~~powershell
.\.venv\Scripts\python.exe -I -B -X utf8 examples\serve_agent.py --public
~~~

保留这个窗口，在「模型试跑」点「刷新列表 → 本机 Agent → 本机公开局面策略」，再点「开始试跑」。示例先登记连接，试跑时才接收请求。替换 `public_game` 里的决策函数时，返回本步合法候选中**从 0 开始的整数下标**。每局重新初始化记忆，权重可在工厂外加载一次。结束时在 Agent 窗口按 `Ctrl+C`。

## 从命令行采集和复验

无需打开浏览器。先在标准规则下核对随包三步序列，再采集复奏开局、种子 1 和 2 的两局记录。`outputs/my-batch` 必须是新目录，重复运行时请把后续命令里的目录一并换掉。

~~~powershell
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env validate examples/agent-sequence.json --mode mode_single_1 --seed 1 --band band_bonus
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env run --band 复奏 --seed 1 --seeds 2 --record --out outputs/my-batch
~~~

第一条报告应有 `valid=true`、`kept_steps=3`、`complete=false`，表示三步合法，对局还没结算。第二条使用内置策略。批次完成后查看 `report.json`，第一局在 `episode-00000`。其中 `checkpoint.json` 存放操作和回执，`summary.json` 给出单局摘要，`--record` 另存 `events.jsonl.gz` 中的观测、动作和反馈。

~~~powershell
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env replay outputs/my-batch/episode-00000
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env validate outputs/my-batch/episode-00000 --level strict
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env.viewer --replay outputs/my-batch/episode-00000 --watch outputs/my-batch --open
~~~

`replay` 按回执复算，成功时返回 `verified=true`。`validate` 可诊断单局或整棵树，`--level strict` 要求有足够的原始凭据，另加 `--require-complete` 可要求已结算。最后一行在实验室打开这局，也可进入「采集进度」查看该批次。批量检查、保留有效前缀和跨版本比较见[离线记录校验](离线记录校验.md)。

换成自己的采集策略时，先运行[采集示例](../examples/collect_agent.py)。

~~~powershell
.\.venv\Scripts\python.exe -I -B -X utf8 examples\collect_agent.py run --band 复奏 --seeds 2 --record --out outputs/my-agent
~~~

这里每局创建一个实例，`choose` 返回当前合法表中的**完整动作**。把你的策略源码、权重和配置列入 `files`，便于核对版本。不要把环境种子、未来分支和终局结果作为决策输入。接口差异见 [Python API](Python-API.md)。

## 更换规则和外观

**规则版本**可在赛前设置或模型试跑页选择。「最新」指项目锁定的标准包。已有对局和分支仍用原规则。要新增开局、干员或盟约，先准备扩展内核。用以下命令查看本地版本、支持的修改类型和复奏开局的原值。

~~~powershell
.\prepare.ps1 -Research
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env versions
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env.rules supported
.\.venv\Scripts\python.exe -I -B -X utf8 -m weishu_env.rules show band_bonus
~~~

在「赛前设置 → 自定义规则」新增开局时，点「添加并只选它」即可用于下一局。只点「添加到列表」会保留原选择。其他修改需点「加入修改单」。在「我的方案」导出完整方案或修改单，单独分享选择池时，对方还需要对应规则。修改单绑定父版本完整的 `base_sha256`，生成新目录后原版仍可用。新结算机制需要扩展内核代码。

**战场小人**可从棋盘上方的「小人」导入，或把自备的静态 PNG、JPEG、WebP 拖到干员上，预览后点「保存图片」。每张最多 8 MiB。单张图片和本机方案保存在当前浏览器的站点数据里，换端口或清理站点数据后可能看不到。请保留原图并导出方案。图片不影响模型输入。

已有预渲染素材时，把索引和对应 PNG 放到 `config/user.figures/`，刷新页面。支持 `weishu-figures/1` 和 `weishu-figures/2`。第二版可配合 `config/user.deploy/` 中的 `weishu-deploy/1` 入场片段。点「小人」可切换「部署与待机动画」，系统减少动态效果设置优先。

## 常见问题

| 现象 | 排查办法 |
| --- | --- |
| PowerShell 拒绝执行准备脚本 | 先检查脚本来源和内容，再按设备管理要求运行。若提示找不到 uv，确认新终端可以运行 `uv --version` |
| 首次准备失败 | 从第一条报错查起。Python 同步失败时核对 3.12 和网络。Cargo 链接失败时检查 MSVC 和 Windows SDK。`-Offline` 只适合已备齐 Python、uv 与 Cargo 缓存、上游 Git 检出和规则数据的环境 |
| 页面没有「新建教学训练」 | 独立监控只读。完成内核准备后改用「打开对局实验室.cmd」。监控没有曲线时先确认训练根目录与记录器写入位置相同 |
| 同一份旧档提示 `unverifiable` | 先用 `versions` 和 `doctor` 核对完整规则与内核摘要。缺少对应版本时无法严格复验。保留原始文件，跨版本试验用 `compatibility` |
| 重编译后仍是旧内核 | 对照 `built_sha256` 和 `active_sha256`。确认要切换后，关闭使用该内核的进程，再运行 `.\prepare.ps1 -Activate`。恢复已归档版本时加 `-Restore` 和完整的 64 位十六进制内核摘要，扩展版另加 `-Research` |

若下载处提供同名 `.sha256`，可在解压前用 `Get-FileHash` 核对 ZIP。带有 `MANIFEST.sha256` 的源码包可在本地编辑前运行下面的检查。准备好内核后再运行末行测试，依赖缺失时部分测试会跳过。

~~~powershell
Get-Content -LiteralPath .\MANIFEST.sha256 -Encoding UTF8 | ForEach-Object {
    $expected, $file = $_ -split '  ', 2
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256 -ErrorAction Stop).Hash -ne $expected) {
        throw "文件已变化 $file"
    }
}
.\.venv\Scripts\python.exe -I -B -X utf8 -m pytest -q
~~~

分享时请区分模拟和实局。单人 9–19 级的敌人强度使用上游估计值。反馈问题时附上最短复现步骤、实际种子、版本摘要和第一条报错，先检查记录中的个人配置、本机路径和模型名称。详见[平台使用边界与反馈](平台使用边界与反馈.md)和[第三方声明](../THIRD-PARTY-NOTICES.md)。
