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
  <a href="https://github.com/miuzel/dsh-graph/blob/main/dsh-graph-host/package.json"><img src="https://img.shields.io/badge/DSH-%3E%3D0.3.0--0%20%3C0.5.0--0-2f6feb?style=flat-square" alt="DSH host range"></a>
</p>

**当前版本 v1.8.2** —— DSH 插件本体 npm 包名 `dsh-graph`，本开发分支提供面向 Agent 的 64 个 `graph_*` 工具（含 `/api/dsh-graph*` REST 端点）、内嵌 DSH Web 的二维泳道看板，以及跨宿主独立的 `goal-graph` 命令行与本地服务。

**本版做了什么**、**各平台实测到哪一版**，各只有一个真源，本文不复制：

- 每个版本的变更结论见 **[CHANGELOG.md](CHANGELOG.md)**；
- 平台门禁的逐项实测明细（哪一版在哪台机器跑了什么、结论与留痕）见 **[docs/platform-gate.md](docs/platform-gate.md)**，每版的原始报告见 `docs/windows-gate-v<ver>.md`。

三平台共用同一安装包。已知限制：① macOS 默认文件系统 APFS 大小写不敏感——仅大小写不同的目标编号 / 版本泳道会落到**同一实体**，请勿只用大小写区分；② macOS 上**经显式传入且含符号链接**的工作区路径（如位于 `/tmp`、`/var` 之下）会被拒绝并报 `graph root symlink is not allowed`，由 `process.cwd()` 推导的路径不受影响。

## HTTP 鉴权（Web 入口）

Web 宿主里的 `/api/dsh-graph/**` 走**单一受保护入口**：只注册一条 `prefix` 路由，每请求先由宿主公开的 `connection.admit` 鉴权、再判定 owner，之后才分发业务。未通过 ⇒ `401`（匿名/凭证无效）、`403`（信任边界或非 owner）、**`503`**（宿主没有 `admit` 等能力不可判定情形，fail-closed）。该入口**只影响 HTTP**：`graph_*` 工具面不经过它。

鉴权行为已在 DSH `0.3.0-rc.4`、`0.4.0-alpha.1` 与 `0.4.0-rc.1` 上实测（匿名 `401`、非 owner 拒绝、宿主缺鉴权能力时 `503` fail-closed、owner 经一次性令牌换取会话后 `200`）；`0.2.x` 线（含 `0.2.2-rc.5`、`0.2.3-alpha.2`、`0.2.3-alpha.3`）已随声明收口放弃，不再声明支持。完整口径见 [dsh-graph-host/README.md](dsh-graph-host/README.md#http-鉴权web-看板的-rest-入口)。

## 安装

```sh
dsh plugin --profile <name> add dsh-graph
```

推荐经上述 DSH 官方插件安装器（plugin-manager）安装，该路径已在实测宿主上验证。已知限制：在声明区间内、宿主携带**预发布**版本 cordis（如 `4.2.0-alpha.2`）时，直接用 `npm install` 安装本插件可能因 npm 严格 peer 解析报 `ERESOLVE`（npm 不把预发布版匹配进 caret 范围）——请改用宿主官方安装器，勿把 `--legacy-peer-deps` 当作常规用法。

兼容声明不等于逐版验证：声明范围以 `dsh-graph-host/package.json` 的 `engines.dsh` 为准（覆盖 0.3.x 与 0.4.x 线，含预发布；精确区间只在该真源维护）：当前 DSH `0.3.0-rc.4` / `0.3.0-rc.5` 与 `0.4.0-alpha.1` / `0.4.0-alpha.2` / `0.4.0-rc.1` 可直接安装，无需 `allow-version`；`0.3.0-rc.4`、`0.4.0-alpha.1` 与 `0.4.0-rc.1` 已实测；`0.2.x` 线（含 `0.2.2-rc.5`、`0.2.3-alpha.2`、`0.2.3-alpha.3`）已随声明收口放弃、不再支持；`0.5.0` 整线（含 `0.5.0-alpha.1` 等预发布）不在声明范围内；未逐版实测的版本均 **UNVERIFIED**。精确版本证据与真实模型验证边界见 [兼容矩阵](docs/g642-compatibility-investigation.md) 与 [0.4.0 兼容适配记录](docs/host-compat-0.4.0.md)。

需要 Node ≥ 22。依赖说明、宿主兼容范围（`engines.dsh` 声明与实测宿主）、侧边栏用法、数据目录等完整内容，见 **[dsh-graph-host/README.md](dsh-graph-host/README.md)**（仓库内完整使用文档；npm 包内 README 是稳定极简版，完整文档从这里看）。升级宿主后若 Web 看板半边不激活（`web boot: … did not activate`），见该 README 的「[升级残留自检与清理](dsh-graph-host/README.md#升级残留自检与清理)」。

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

`goal-graph mcp` 的工具面随运行形态变化：默认 43 个读写工具（11 只读 + 32 写），`--read-only` 为 11 个只读工具；工作区显式开启 `modules.request_notes: true` 后，同进程自启内嵌 Web 共享权威时另加 2 个纸条工具（45 个读写 / 12 个只读），复用他人进程 Web 或 `--no-web` 时仍为 43 / 11。显式 `goal-graph serve` 默认只读 11 个，`--allow-write` 为 43 个（11 只读 + 32 写；开启纸条后为 45 个，含 2 个纸条工具）。

> 除 `sync`（投影上下文）与 `claim`（认领目标）外，其余命令全部只读。`claim` 是**唯一会写看板**的命令：
> 它经 core 状态机把 `planning`/`collecting`/`ready` 推进到 `in_progress`（事件先行），
> 然后把轻量任务单打到 stdout；已是 `in_progress` 时幂等成功（不写事件）。

> `npx --package goal-graph-cli goal-graph …` 是**不预先安装**的写法（临时拉包后执行其 `bin` 条目）；
> 已装进 `devDependencies` 时直接用 `npx goal-graph …` 或 `./node_modules/.bin/goal-graph …`。
> **限制说明**：CLI 的 `npx` 分发路径（尤其 Windows 上的 `npx` 与路径分隔符链路）**未单独验证**；
> 冒烟脚本覆盖的安装 / 生命周期 / REST 链路与它不是同一件事。各版本、各平台的实测结论一律以
> **[docs/platform-gate.md](docs/platform-gate.md)** 为唯一真源，本文不复述。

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
- **工作区级模块开关**：`project.yaml` 的 `modules` 段可关闭标签、记忆、共享卡、自动化提示词、附件、纸条（`request_notes`）六个模块；纸条是阶段高级功能，未配置默认关闭（显式 `true` 开启），其余五个模块未配置/畸形默认开启。关闭只隐藏入口与裁剪能力、停止相关运行时，**不删除数据**，重新开启即恢复。

## 提供的工具

64 个 `graph_*` 工具，按功能分组（逐个说明见 [dsh-graph-host/README.md](dsh-graph-host/README.md) 或 `graph_help`）：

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
| 配置管理 | `graph_get_settings` · `graph_update_settings` · `graph_maintenance_mode`（维护通道开关，仅当前主管） |
| 校验 / 对账 | `graph_validate` · `graph_rebuild` |
| 状态汇报 | `graph_report_status` · `graph_report_supervisor_status` · `graph_care_outcome` |
| 评审裁决 | `graph_resolve_accept` · `graph_batch_manage` |
| 历史讨论 | `graph_add_comment` |
| 完成摘要 | `graph_write_results` · `graph_refresh_results` |
| 看板读取 | `graph_board` · `graph_query_goal` |
| 增量与交接 | `graph_delta` · `graph_decision_center` · `graph_handoff` · `graph_claim_supervisor` |
| 看板纸条 | `graph_claim_request` · `graph_ack_request`（默认关闭，需 `modules.request_notes: true` 显式开启；身份取宿主会话；纸条永不自动执行） |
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

MIT（Copyright © 2026 miuzel）—— 见仓库根 [LICENSE](LICENSE)（与 [dsh-graph-host/LICENSE](dsh-graph-host/LICENSE) 内容一致）。

Licensed under the [MIT License](LICENSE) (Copyright © 2026 miuzel); see the repository-root [LICENSE](LICENSE) (identical to [dsh-graph-host/LICENSE](dsh-graph-host/LICENSE)).
