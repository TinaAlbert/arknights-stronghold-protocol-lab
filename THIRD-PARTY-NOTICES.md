# 第三方声明

卫戍模型社区平台（weishu-env）是独立的非官方研究工具。本项目有权授权的公开平台代码采用 GNU 通用公共许可证第 3 版或任何后续版本（GPL-3.0-or-later），见 [LICENSE](LICENSE)。保留第三方原有权利和声明。

## 模拟内核与接口扩展

本平台通过本机进程调用 Arknights-Stronghold-Rust。版本为 v0.3.3，提交 `9fc8a15ffef0a74477b93eaacc7a063046d8aba9`，仓库及校验信息见[引擎锁](config/engine.lock.json)。上游贡献者以 GPL-3.0-or-later 发布内核源码。标准内核由使用者另行获取和构建。上游的 LICENSE、UPSTREAM-NOTICE.md 和 THIRD-PARTY-NOTICES.md 随上游源码保留。

**本项目修改说明 · 2027-01-01**　平台扩展构建脚本包含用于匹配上游实现的源码片段。脚本在单独副本中加入开局与成员扩展、会话操作、特定战斗的结果捕获及缓存。相关文件为 [build_research.py](tools/build_research.py)、[members_native.py](tools/members_native.py) 和 [research.rs](native/research.rs)。修改位置详见[使用边界](docs/平台使用边界与反馈.md)。本源码清单不分发已编译的内核或上游仓库副本。

## 另行安装的依赖

[项目声明](pyproject.toml)和[依赖锁](uv.lock)指定 Python 包及版本。Gymnasium 采用 MIT，NumPy 及其所含组件采用 BSD-3-Clause、0BSD、MIT、Zlib 和 CC0-1.0。测试和代码检查使用 pytest、Ruff，均采用 MIT。构建后端为 Hatchling。上述软件、间接依赖以及 Rust 依赖由相应包管理器安装，原许可与声明见各依赖发行文件。本源码清单不附第三方依赖的安装目录或二进制。

## 游戏资料与可选图像

《明日方舟》的名称、角色、游戏数据、画面与动画等内容的权利归相应权利人。赛季规则数据单独获取，适用其自身的使用条件。[首页界面截图](docs/images/lab.png)展示了本地加载的干员小人、商店头像和图标。仓库不附这些运行用素材包。截图中的游戏美术不在本平台软件许可的授权范围内。

开发中参考了 arkpedia/arkpedia-sd-assets（提交 `ff26da984d4bbcbde5f36f20c83abb914dced3eb`）。该仓库的 MIT 许可仅适用于 Arkpedia 贡献者编写的软件，范围见其 LICENSE 和 NOTICE.md。本源码清单未包含其脚本、模型、纹理、动画或用这些素材制成的图集。另行接入素材或第三方运行时请遵守对应条款。
