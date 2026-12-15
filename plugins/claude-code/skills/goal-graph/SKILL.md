---
name: goal-graph
description: 通过 MCP 连接本地 goal-graph 看板读写目标（零配置 stdio `goal-graph mcp` 自启内嵌 Web 共享权威时 44 个读写工具，`--read-only` 为 12 个；复用他人 Web 或 `--no-web` 维持 fail-closed 为 42 / 11；显式 HTTP `goal-graph serve` 默认只读 12 个，`--allow-write` 后 44 个）。人工裁决（accept/delivered）与 DSH 内部派发在外部宿主不可达，需回 DSH 看板或本地 GUI。
---

# goal-graph（外部宿主版）

本技能供 **Claude Code / Codex / OpenCode** 这类外部宿主使用。它与 DSH 插件内置的技能正文**不是同一份**：
DSH 插件版能调用完整工具集，外部宿主只能看见 MCP 服务实际注册的工具。请以本文为准，不要套用 DSH 版做法。

## 1. 连接形态与工具模式

外部宿主插件默认以**零配置 stdio** 方式拉起当前工作区的 `goal-graph mcp`（无需手动起 `serve`、无需固定端口、无需导出 token），
同时按工作区自动检查/复用或以 `127.0.0.1:0` 自动分配空闲端口启动本地 Web 看板服务。

调用 `graph_board` 或 `graph_list_goals` 即可确认状态：

- 成功返回数据 ⇒ MCP 连接正常、看板已初始化。
- 返回 `E_NOT_INITIALIZED` ⇒ 当前工作区尚无 `.dsh-graph/events.jsonl`（可按需创建或先初始化看板）。
- 返回 `E_UNKNOWN_COMMAND` ⇒ 该工具**未注册**（当前处于只读模式，或碰了人工裁决保留项）。
- HTTP 401 ⇒ 仅显式 HTTP 模式出现，表示 `GOAL_GRAPH_MCP_TOKEN` 缺失或错误，见 INSTALL.md 排障。

**工具模式由服务端启动参数决定**（客户端无法通过请求参数开启/关闭）：

| 入口形态 | 启动方式 | 可见工具数 | 说明 |
|---|---|---|---|
| **零配置 stdio（插件默认）** | `goal-graph mcp` | **44**（自启内嵌 Web 共享权威；复用他人 Web / `--no-web` 为 **42**） | 11 只读 + 31 执行类写工具 + 2 纸条工具（actor=`mcp:local-service`），自动起/复用本地 Web 看板；自启（`started pid=<self>`）时与内嵌 Web 共享内存权威，可认领/回执纸条；复用他人进程 Web 或 `--no-web` 无共享权威，fail-closed |
| **stdio 只读** | `goal-graph mcp --read-only` | **12**（共享权威 11 + `graph_pending_requests`；无共享权威为 **11**） | 仅注册只读查询工具（含只读纸条列表），写工具与写类纸条工具 `graph_request_action` 未注册 |
| **显式 HTTP（默认只读）** | `goal-graph serve` | **12**（11 + `graph_pending_requests`） | 需先 `serve init` 并注入 `GOAL_GRAPH_MCP_TOKEN` |
| **显式 HTTP（写模式）** | `goal-graph serve --allow-write` | **44**（11 只读 + 31 写 + 2 纸条） | 服务端显式开启写模式 |

## 2. 只读模式（11 个基础查询工具；共享权威时另含只读纸条工具 `graph_pending_requests`，共 12 个）

| 工具 | 必填参数 | 用途 |
|---|---|---|
| `graph_board` | — | 看板派生投影（版本/独立/backlog + 主管状态 + 共享卡摘要） |
| `graph_list_goals` | — | 列出目标（`includeArchived` 含归档） |
| `graph_list_versions` | — | 列出版本 |
| `graph_query_goal` | `goal` | 单个目标的描述/判据/状态/卡片/结果摘要 |
| `graph_query_criteria` | `goal` | 目标判据条目与是否已验 |
| `graph_list_cards` | `goal` | 目标的上下文卡片 |
| `graph_query_results` | `goal` | 目标完成摘要投影 |
| `graph_settings` | — | 脱敏项目设置 |
| `graph_list_attachments` | — | 附件安全引用名（不含绝对路径） |
| `graph_read_attachment` | `name` | 按引用名读附件（base64） |
| `graph_events` | `goal` | 只读事件信封（可加 `limit`） |

当以 `goal-graph mcp --read-only` 或默认 `goal-graph serve` 运行时，**不要尝试**任何写操作——`graph_create_goal` 等名字此时根本不存在，调用只会得到 `E_UNKNOWN_COMMAND`。
共享权威形态（自启内嵌 Web 或显式 HTTP `serve`）下还存在只读的 `graph_pending_requests`（需本地 `expected_root_fp`，可经请求头 `X-Goal-Graph-Root-Fp` 或入参提供）。

## 3. 写模式额外可用的 32 个工具（`goal-graph mcp` 默认可用；`serve` 需 `--allow-write`）

写模式可用时额外注册以下 32 个执行类写工具（共 43 个基础工具）；共享权威形态（自启内嵌 Web 或显式 HTTP `serve --allow-write`）再注册 2 个纸条工具（`graph_pending_requests` + `graph_request_action`，共 45 个工具；复用他人进程 Web 或 `--no-web` 无共享权威，保持 43 个且不注册纸条工具）：

**目标生命周期**：`graph_create_goal`（`title`）、`graph_rename_goal`、`graph_set_description`、
`graph_set_criteria`、`graph_set_goal_scope`、`graph_update_criteria`、`graph_set_directive`、`graph_set_goal_tags`、
`graph_set_goal_type`、`graph_set_goal_budget`、`graph_move_goal`、`graph_archive_goal`、`graph_delete_goal`。

**阶段迁移**：`graph_transition`（`goal` + `to`）—— 只接受 `draft / planning / collecting / ready /
in_progress / review / blocked`。**`delivered` 会被拒（`E_FORBIDDEN`）**，那需要人在 DSH 看板裁决。

**协作记录**：`graph_add_comment` / `graph_append_comment`、`graph_add_card`、`graph_fill_card`、
`graph_delete_card`、`graph_add_relation`、`graph_remove_relation`、`graph_store_attachment`、
`graph_report_supervisor_status`。

**记忆与配置**：`graph_memory_add`、`graph_memory_remove`、`graph_update_settings`、
`graph_set_memory_tools_enabled`。

**attempt 清理**：`graph_abandon_attempt`（标记陈旧 attempt 为已放弃，**不启动**执行体；仍受 core 角色校验）。

所有写操作使用服务端固定的外部 MCP 身份（例如 `mcp:local-service`），绝不冒充 human 或 DSH 内部会话。

**主管接管/交接与结果**：`graph_claim_supervisor`（仅在人明确要求时）、`graph_handoff`、
`graph_write_results`（`goal` + 已存在的 `attempt` + `text`）、`graph_refresh_results`（`goal` 或 `goals`，可给 `content`）。
接管更新 project.yaml 的主管记录；交接写 HANDOFF.md 并归档旧稿；结果写入 results.md，均使用服务端外部身份。
结果工具仅零 LLM 模式，**禁止 `llm: true`**；外部原生子代理不会创建 DSH attempt，没有已有 attempt 时用刷新结果工具。
主管工作流见同插件的 goal-graph-supervisor 技能；不得自动接管。

### 写模式边界（客户端做不到）

写模式**只能由服务端启动方式决定**（`goal-graph mcp` 默认可写、`--read-only` 切回只读；显式 HTTP `goal-graph serve` 默认只读、需 `--allow-write`）。
请求里传 `actor` / `owner` / `human` / `approval` / `allowWrite` / `writeMode` / `mode` 不会生效，还会被当保留参数拒绝。

## 4. 外部宿主**做不到**的事（人工裁决保留项）

以下操作在任何模式下都不可达，**不要尝试，也不要向用户承诺**：

| 不可用操作 | 原因 | 替代做法 |
|---|---|---|
| `graph_resolve_accept` | 接受/异议必须人在本地 GUI 裁决 | 请用户在 DSH 看板或本地 GUI 点击裁决 |
| `graph_transition` 到 `delivered` | 同上（工具可用，但该目标状态被拒） | 迁到 `review` 后交给人 |
| `graph_start_attempt` | 派发会启动真实执行体 | 使用宿主原生子代理；参见 goal-graph-supervisor 技能 |

**口径**：你能把工作推进到 `review`，但**不能自己判定交付完成**。到 `review` 就停下并告诉用户去裁决。

## 5. 推荐工作流（外部宿主）

1. 用 `graph_board` / `graph_list_goals` 了解现状，用 `graph_query_goal` 读目标描述与判据。
2. 需要上下文时用 `graph_list_cards` + `graph_query_results`，附件用 `graph_list_attachments` + `graph_read_attachment`。
3. 写模式可用时：先 `graph_set_criteria` 登记判据（判据先于执行），再动手改代码。
4. 过程中用 `graph_add_comment` 留可追溯记录（不要倾倒长日志，只写结论 + 文件路径 + 关键行）。
5. 完成后把目标迁到 `review`（`graph_transition`），写完成摘要，然后**请用户裁决**。

## 6. 错误码速查

服务错误码共 7 个（`core/service/queries.ts` 的 `ServiceErrorCode`），全部是可预期拒绝，响应体只带 code + message：

| 错误码 | 含义 | 处理 |
|---|---|---|
| `E_UNKNOWN_COMMAND` | 工具未注册（只读模式下请求写工具 / 人工裁决保留项） | 确认启动模式；人工裁决走 GUI |
| `E_FORBIDDEN` | 已注册但该参数/目标被拒（如 `to=delivered` 或保留参数） | 改到允许范围 |
| `E_INPUT` | 参数不合法 | 按提示修正参数 |
| `E_NOT_FOUND` | 目标/卡片/附件不存在 | 先列表确认 id |
| `E_NOT_INITIALIZED` | 看板未初始化（缺 `events.jsonl`） | 在目标项目初始化看板后重试 |
| `E_NOT_READ_ONLY` | 只读模式下请求了写路由 | 按只读模式工作，或改用可写启动方式 |
| `E_STORAGE` | 存储层失败（磁盘/权限/损坏） | 检查目录权限与 stderr 诊断日志 |

并发写冲突表现为 `E_INPUT` 提示基线不一致：先重读最新条目，再用 `force` 或新基线重试。
