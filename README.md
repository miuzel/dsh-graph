# dsh-graph

把工作组织成**目标看板**的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件 —— 基于图的目标管理（Graph-based Goal Management）。

<p align="center">
  <img src="docs/banner.webp" alt="dsh-graph —— Agent 工作的目标化管理" width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-graph"><img src="https://img.shields.io/npm/v/dsh-graph?style=flat-square&label=npm&color=cb3837" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/dsh-graph"><img src="https://img.shields.io/npm/dm/dsh-graph?style=flat-square&label=downloads&color=cb3837" alt="npm downloads"></a>
  <a href="https://github.com/miuzel/dsh-graph/blob/main/dsh-graph-host/package.json"><img src="https://img.shields.io/node/v/dsh-graph?style=flat-square" alt="node engine"></a>
  <a href="https://awesome-dsh-plugin.com"><img src="https://img.shields.io/badge/awesome--dsh--plugin-listed-2f6feb?style=flat-square" alt="awesome-dsh-plugin listed"></a>
  <a href="https://github.com/miuzel/dsh-graph/blob/main/dsh-graph-host/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="license MIT"></a>
  <a href="https://github.com/miuzel/dsh-graph/blob/main/dsh-graph-host/package.json"><img src="https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5%20%3C0.3.1--0-2f6feb?style=flat-square" alt="DSH host range"></a>
</p>

**当前版本 v1.3.1** —— DSH 插件本体 npm 包名 `dsh-graph`，本开发分支提供面向 Agent 的 58 个 `graph_*` 工具（含 `/api/dsh-graph*` REST 端点）、内嵌 DSH Web 的二维泳道看板，以及跨宿主独立的 `goal-graph` 命令行与本地服务。

**最新亮点（v1.3.1）**

- **看板更干净：撤掉重复入口**：目标卡片泳道上的「📝 定义/润色」「🚀 执行/派发」两枚快捷按钮已移除——同样的操作 DSH 原生界面已经承担，入口保留在卡片弹窗与抽屉里；纸条面板的「手动新建纸条」表单也已删除，想给主管留待办直接对话即可。纸条核心能力（待办、认领与回执、作废、归档、「已作废」折叠泳道）全部保留。
- **子代理管辖自有工具**：新增 `graph_list_subagents` 列出真实子会话 ID、短名、运行态与看板归属，`graph_message_subagent` 给可继续的直接子代理发消息（可唤醒空闲子代理）；修复 Agent Teams 开启时采集子代理定位与卡片回填的失败。
- **跟上 DSH 0.3.0 宿主**：声明范围 `>=0.2.2-rc.5 <0.3.1-0`，修复 0.3.0 上可续轮子代理派发探针的失效；`0.3.0-rc.1` 与 `0.3.0-rc.2` 已实测通过，`0.3.0` 正式版尚未发布。
- **发布包补齐看板静态资源**：`goal-graph-cli` 与 `goal-graph-service` 的发布包带上 `lib/` 与 `diagrams/`，安装后本地 Web 看板不再资源 404，并补上打包自检。
- **关照弹窗浅色主题修复**：关照弹窗背景回退链改用宿主浅/深两套主题都定义的变量，不再在浅色 DSH 主题下显示深色底。

变更史见 [CHANGELOG.md](https://github.com/miuzel/dsh-graph/blob/main/CHANGELOG.md)。

## 平台状态

| 平台 | 本版状态 |
|------|----------|
| Linux / WSL2 | ✅ 已实测通过（v1.3.1 候选树：构建、类型检查、打包三步与受影响套件全绿；无参全集门禁的退出码与计数见下方注） |
| macOS | ⚠️ **本版未验证**：v1.3.1 尚未在原生 macOS 跑 `win-smoke-test.mjs` / `platform-smoke-test.mjs`（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 [platform-gate §7.14](docs/platform-gate.md)） |
| 原生 Windows | ✅ **已实测通过**（原生 `win32/x64`，Node `v24.21.0`）：T1–T5 **PASS 通过 21 / 失败 0 / 告警 1**，T3 生命周期 32 步，harness 组合 **5/6**（H3 显式跳过：需真机/实例）。唯一告警为 tarball 模式的 T1 台账层未对账，已由仓库根 `win-smoke-test.mjs --static-only .` 补跑 **8/0/0**（台账 93 项 / 307 处）闭环。被测产物 `sha256:6a161675…`；记录见 [docs/windows-gate-v1.3.1.md](docs/windows-gate-v1.3.1.md)。[上一版 v1.3.0 的实测记录](docs/windows-gate-v1.3.0.md)（同样 Node `v24.21.0` 下 T1–T5 **PASS 21/0/1**，T3 生命周期 32 步）归属于 **v1.3.0**，为历史留档 |

> **全集门禁注**：Linux/WSL2 行指的是 v1.3.1 候选树上的实测；无参全集门禁的退出码与计数在本版发布清单 `docs/release-checklist-v1.3.1.md` 中逐条登记。


三平台共用同一安装包。已知限制：① macOS 默认文件系统 APFS 大小写不敏感——仅大小写不同的目标编号 / 版本泳道会落到**同一实体**，请勿只用大小写区分；② macOS 上**经显式传入且含符号链接**的工作区路径（如位于 `/tmp`、`/var` 之下）会被拒绝并报 `graph root symlink is not allowed`，由 `process.cwd()` 推导的路径不受影响。

## HTTP 鉴权（Web 入口）

Web 宿主里的 `/api/dsh-graph/**` 走**单一受保护入口**：只注册一条 `prefix` 路由，每请求先由宿主公开的 `connection.admit` 鉴权、再判定 owner，之后才分发业务。未通过 ⇒ `401`（匿名/凭证无效）、`403`（信任边界或非 owner）、**`503`**（宿主没有 `admit` 等能力不可判定情形，fail-closed）。该入口**只影响 HTTP**：`graph_*` 工具面不经过它。

鉴权行为已在 DSH `0.2.2-rc.5`、`0.2.3-alpha.2` 与 `0.2.3-alpha.3` 上实测（匿名 `401`、非 owner 拒绝、宿主缺鉴权能力时 `503` fail-closed、owner 经一次性令牌换取会话后 `200`）；`0.1.x`、`0.2.0`、`0.2.1` 各版本已不在支持范围。完整口径见 [dsh-graph-host/README.md](dsh-graph-host/README.md#http-鉴权web-看板的-rest-入口)。

## 安装

```sh
dsh plugin --profile <name> add dsh-graph
```

推荐经上述 DSH 官方插件安装器（plugin-manager）安装，该路径已在实测宿主上验证。已知限制：在声明区间内、宿主携带**预发布**版本 cordis（如 `4.2.0-alpha.2`）时，直接用 `npm install` 安装本插件可能因 npm 严格 peer 解析报 `ERESOLVE`（npm 不把预发布版匹配进 caret 范围）——请改用宿主官方安装器，勿把 `--legacy-peer-deps` 当作常规用法。

兼容声明不等于逐版验证：声明范围为 `>=0.2.2-rc.5 <0.3.1-0`；`0.2.2-rc.5`、`0.2.3-alpha.2`、`0.2.3-alpha.3`、`0.3.0-rc.1` 与 `0.3.0-rc.2` 已实测；`0.2.2-rc.3` / `rc.4` 不再声明支持且 **UNVERIFIED**；未实测的其他 `0.2.3` alpha/rc/正式版以及尚未发布的 `0.3.0` 正式版均 **UNVERIFIED**。本次精确版本证据与真实模型验证边界见 [兼容矩阵](docs/g642-compatibility-investigation.md) 与 [0.3.0-rc.2 实测报告](docs/host-compat-0.3.0-rc.2.md)。

需要 Node ≥ 22。依赖说明、宿主兼容范围（`engines.dsh` 声明与实测宿主）、侧边栏用法、数据目录等完整内容，见 **[dsh-graph-host/README.md](dsh-graph-host/README.md)**（即 npm 包内 README）。升级宿主后若 Web 看板半边不激活（`web boot: … did not activate`），见该 README 的「[升级残留自检与清理](dsh-graph-host/README.md#升级残留自检与清理)」。

## 命令行（goal-graph）

包内提供轻量 CLI（独立包 `goal-graph-cli`，不依赖常驻服务、网络或第三方 CLI 框架），可直接读写工作区的 `.dsh-graph/`：

```sh
npx --package goal-graph-cli goal-graph info          # 环境自检：Node 版本 / graph root / 初始化状态 / 关键文件可读性
npx --package goal-graph-cli goal-graph status        # 目标数、事件数、最近事件、规则库版本
npx --package goal-graph-cli goal-graph goal list     # 列出目标（--all 含归档）
npx --package goal-graph-cli goal-graph goal show g-1 # 单个目标（元信息 + 正文）
npx --package goal-graph-cli goal-graph claim g-1     # 认领目标：推进到 in_progress 并输出「目标 + 判据 + 边界」任务单
npx --package goal-graph-cli goal-graph mcp           # 零配置 stdio MCP（供 Claude Code / Codex / OpenCode 自动拉起）
```

`goal-graph mcp` 的工具面随运行形态变化：同进程自启内嵌 Web 共享权威时默认 45 个读写工具（`--read-only` 为 12 个只读工具）；复用他人进程 Web 或 `--no-web` 时为 43 / 11；显式 `goal-graph serve` 默认只读 12 个，`--allow-write` 为 45 个（11 只读 + 32 写 + 2 个纸条工具）。

> 除 `sync`（投影上下文）与 `claim`（认领目标）外，其余命令全部只读。`claim` 是**唯一会写看板**的命令：
> 它经 core 状态机把 `planning`/`collecting`/`ready` 推进到 `in_progress`（事件先行），
> 然后把轻量任务单打到 stdout；已是 `in_progress` 时幂等成功（不写事件）。

> `npx --package goal-graph-cli goal-graph …` 是**不预先安装**的写法（临时拉包后执行其 `bin` 条目）；
> 已装进 `devDependencies` 时直接用 `npx goal-graph …` 或 `./node_modules/.bin/goal-graph …`。
> 本 CLI 的实测平台为 **Linux / WSL2**；**Windows / macOS 未验证**（未做真机兼容性测试，
> 尤其未经 Windows 上 `npx` 与路径分隔符链路验证）。注：v1.3.1 的 Windows 真机 T1–T5 已 PASS
> （见上表与 [docs/windows-gate-v1.3.1.md](docs/windows-gate-v1.3.1.md)），但覆盖的是冒烟脚本的
> 安装/生命周期/REST 链路，并不等于 `npx goal-graph …` 这条 CLI 分发路径已单独验证。

用法、退出码、路径定位规则与冷启动实测口径见 **[docs/dsh-graph-guide.md](docs/dsh-graph-guide.md)**。

## 核心概念

- **基于图的目标管理**：目标是自足实体 —— 自然语言任务 + 动态生成的取证计划与质量判据；任务类型不预先模板化，结构化的是生命周期与求值语义。
- **四阶段生命周期**：`描述 → 收集 → 执行 → 确认`，由引擎强制的状态机：`draft → planning → collecting → ready → in_progress → review → delivered`（任意阶段可进入 `blocked`）。
- **判据先于执行**：进入执行前先登记质量判据，评审按逐条判据核验产出物。
- **上下文卡片**：目标 Runner 的种子上下文，生命周期 `empty → collecting → filled → reviewed`；形态分文本 / 文件 / 图片 / 数据。
- **排期**：Backlog（暂存池）↔ Version（批量质量管理）↔ 独立目标（standalone）；看板泳道顺序是展示态，可拖拽调整。
- **分级评审与策略配置**：支持配置项目专属模块区域 `review.regions`、冻结契约 `review.contract_paths` 与排除前缀 `review.non_product_prefixes`，未登记区域自动安全升级 strict，空契约默认 M1 不触发。
- **换会话交接**：`graph_handoff` 生成交接文档（board 投影 + 长期记忆 + 环境事实），`graph_claim_supervisor` 由新会话幂等接管。
- **目标间关系**：目标之间可标记「取代 / 调整 / 补充 / 相关」四类关系（`graph_set_relation`，可增可删）；关系只记在目标 frontmatter 这一处真源，看板卡片与目标弹窗直接可见。
- **Profile 全局设置**：子代理默认 provider / model、推理档位、执行模式、提示词语言与补充提示词，可在「设置 → 看板设置」「右侧栏 → 插件 → dsh-graph」两处任一打开，两处读写同一份 profile 配置（workspace `project.yaml` 明确配置优先）。

## 提供的工具

58 个 `graph_*` 工具，按功能分组（逐个说明见 [dsh-graph-host/README.md](dsh-graph-host/README.md) 或 `graph_help`）：

| 分组 | 工具 |
|------|------|
| 目标生命周期 | `graph_create_goal` · `graph_rename_goal` · `graph_set_description` · `graph_set_goal_type` · `graph_set_goal_tags` · `graph_set_goal_budget` · `graph_amend_goal` · `graph_transition` · `graph_postpone_goal` · `graph_archive_goal` · `graph_unarchive_goal` · `graph_delete_goal` · `graph_clean_worktree` · `graph_list_worktrees` |
| 目标关系 | `graph_set_relation` |
| 质量判据 | `graph_set_criteria` · `graph_set_goal_scope` |
| 上下文卡片 | `graph_add_card` · `graph_fill_card` · `graph_review_card` · `graph_bind_collect_card` · `graph_delete_card` · `graph_convert_card_to_shared` · `graph_convert_card_to_owned` · `graph_attach_shared_card` · `graph_detach_shared_card` · `graph_list_shared_cards` |
| 附件 | `graph_store_attachment` · `graph_delete_attachment` |
| 排期 | `graph_move_goal` |
| 执行派发 | `graph_start_attempt` · `graph_start_review` · `graph_set_directive` · `graph_record_attempt_handoff` · `graph_unbind_goal_child` · `graph_abandon_attempt` · `graph_list_subagents` · `graph_message_subagent` |
| 记忆 | `graph_memory_add` · `graph_memory_recall` · `graph_memory_remove` · `graph_memory_replace` |
| 配置管理 | `graph_get_settings` · `graph_update_settings` |
| 校验 / 对账 | `graph_validate` · `graph_rebuild` |
| 状态汇报 | `graph_report_status` · `graph_report_supervisor_status` · `graph_care_outcome` |
| 评审裁决 | `graph_resolve_accept` |
| 历史讨论 | `graph_add_comment` |
| 完成摘要 | `graph_write_results` · `graph_refresh_results` |
| 换会话 | `graph_handoff` · `graph_claim_supervisor` |
| 看板纸条 | `graph_claim_request` · `graph_ack_request`（身份取宿主会话；纸条永不自动执行） |
| 帮助 | `graph_help` |

### 复用专家子代理（`graph_start_attempt(child_id=...)`）

把任务交给**已存在的专家子代理**时，用 `graph_start_attempt(goal, child_id=<专家 id>)` 派发，
不要对它直接 `send_message` 私聊派活——前者会把目标推进 `in_progress`、落到 attempt 归属、
纳入关照调度并留 `attempt.bound` / `attempt.reused` 事件。

- **只接受空闲**子代理：运行中一律拒绝（可读错误、零副作用），因为向运行中的子代理投递会被宿主当作
  steer 合入当前步；
- **跨目标独占**：同一 child 不得同时绑定多个未交付目标的活跃 attempt；归属与关照键含
  项目+目标+attempt+child+绑定版本+代际，`A/att-001` 与 `B/att-001` 不串账；
- **投递不确定即 fail-closed**：只有宿主确证受理才回 `delivery=accepted / started=true`，
  否则回 `child_error` 并记 `attempt.reuse_failed`；
- 旧轮迟到的 `subagent/end` 不污染新目标；复用后关照按新绑定重新计时；
- **复用不切换工作目录、不改变工具权限**（继承创建时的父会话），也不创建 worktree
  （`worktree=false`、`worktree_reason=reused_child`）。**worktree 是工作位置隔离，不是权限隔离**
  ——同属工作区根的兄弟树仍可写，只有越出沙箱根才被拒绝。

## 看板（浏览器客户端）

浏览器二维泳道看板：横向为生命周期阶段列（描述 / 收集 / 执行 / 确认 / 交付 / 阻塞），每个版本一条泳道，另有 Backlog 与独立目标区；支持拖拽排期、判据 / 上下文卡片抽屉、实时状态显示、阻塞折叠等。以下为虚构演示数据（nebula-notes）截图：

![看板总览](screenshot/screenshot-1.png)
![目标详情弹窗](screenshot/screenshot-2.png)
![侧边栏看板（窄档：阶段列纵向堆叠、工具条折叠为 `⋯ 工具`）](screenshot/sidebar-kanban.png)

## 侧边栏与数据目录

侧边栏入口、窄档（<480px）分档行为与「怎么把看板放进窄档」的实测说明，以及数据目录 `<workspace>/.dsh-graph`（纯文本 + 只追加 `events.jsonl`，git 友好、可 `graph_rebuild` 对账）的完整说明，均见 [dsh-graph-host/README.md](dsh-graph-host/README.md)。

## 仓库结构（monorepo）

- `core/` —— 核心层源码（唯一事实源），经 `scripts/sync-core.sh` 编译成 `dist/core/*.js` 进发布包；核心层不依赖 DSH。
- `dsh-graph-host/` —— 单包发布物源码：`index.js`（工具 + REST 端点）、`lib/client/*.js`（看板源模块，构建产物为 `dist/lib/client.js`）、`cordis.patch.yml`、`supervisor-guide.{zh,en}.md`、`README.md`、`LICENSE`。
- `schema/`、`docs/`、`scripts/` —— 数据 / 设计文档 / 构建脚本；一切构建产物落在 `dist/`（gitignored）。

## 开发

```sh
bash scripts/build.sh                 # 同步 core + 客户端产物 + 复制发布资产到 dist/
node --test core/tests/*.test.ts      # 全量测试
./node_modules/.bin/tsc --noEmit -p tsconfig.json
# 隔离测试实例（不碰主 GUI）：DSH_HOME 与 workspace 均在 ./tmp/dsh-test/ 下
bash scripts/dsh-test-web.sh <DSH版本> [--port PORT]
```

构建与实验一律在隔离 worktree（`.worktrees/<goal>-att-<NN>`）内进行；约定见 [AGENTS.md](AGENTS.md)，隔离实例参数与开发回路见 [docs/dev-instance-guide.md](docs/dev-instance-guide.md)。README 截图用 `scripts/dsh-graph-mock-seed.mjs` 生成虚构演示数据后复现。

## License

MIT（Copyright © 2026 miuzel）—— 见 [dsh-graph-host/LICENSE](dsh-graph-host/LICENSE)。
