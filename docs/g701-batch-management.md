# 版本级批量协作（v1.6.0-E）

减少主管在多个小目标上的重复管理动作：**不是把多个 Goal 合并成一个大任务，而是让管理操作具有批量
处理能力**。批量操作一次提交多个目标、**逐目标返回结果**；每个目标的判据、证据、候选绑定与授权记录
仍各自独立。验收指标：**批量操作破坏独立授权 = 0**。

- **核心实现（唯一派生/执行源）**：`core/batch.ts`
  - `batchAccept(root, { goals, actor, version? })`：批量验收交付（逐目标调用既有单目标门禁）；
  - `batchCandidates(root, { version? })`：只读的版本级可批量集合汇总；
  - `batchRecord(root, { batch_id? })`：按批次回看记录（事件流为唯一真源）。
- **正式工具**：`graph_batch_manage(action, goals?, version?, batch_id?)`
  - `action="candidates"`：只读投影（不写盘、确定性）；
  - `action="accept"`：批量验收交付（写；归主管日常层 `SUPERVISOR_DAILY_TOOLS`，普通会话不暴露）；
  - `action="record"`：按 `batch_id` 回看（不传则按开始顺序倒序列出全部批次）。
- **既有客户端批量接受（g-273）保持不变**：浏览器确认列「批量接受」仍是逐个 `POST /api/dsh-graph/accept`
  写 `review.requested`，不新增 HTTP 端点、不改既有 HTTP 契约、不绕过门禁。本目标是新增原生批量
  管理入口，不替换也不破坏 g-273 流程。

### 选型与「不绕过单目标门禁」的论证

采用**新增工具 + 新模块**（`graph_batch_manage` / `core/batch.ts`），不扩展
`graph_resolve_accept` 的单目标参数，也不改既有 HTTP 契约：

- `graph_resolve_accept` 的契约是「一个 goal 的一次裁决」；把 goals[] 塞进同一入口会让单目标裁决与
  批量编排共享参数面，容易在 force / fast_track / statePrep 这些特殊分支上出现「批量自动带过」的
  风险。新增工具只提供 `action="accept"` 这一种批量验收动作，**不暴露 force / fast_track /
  statePrep / actor 参数**。
- 批量验收**逐目标调用同一个** `resolveAccept(root, id, { actor, verdict: "accept" })`：与单目标
  `graph_resolve_accept(verdict="accept")` 完全同一入口、同一状态机、同一交付完整性门禁。
  `core/batch.ts` 不复制任何门禁判定（不重写状态/判据/交付完整性逻辑），因此不存在第二套判定；
  门禁拒绝的目标在 `resolveAccept` 内先抛错（写入前），batch 只把该目标记为失败。
- 授权者 `actor` 只取宿主注入的 `actorOf(ex)`（`agent:<session>`），工具参数面不暴露 `actor`
  （防自报身份）；复核子代理身份同样被 `assertNotReviewerIdentity` 拒绝
  （`graph_batch_manage(accept)` 标注在拒绝文案中，与单目标裁决同口径）。

## 1. 批量操作口径与五条硬约束

| 硬约束 | 实现方式（可核对） |
| --- | --- |
| 每个 Goal **独立判据** | 批量从不改写判据正文/`rules_snapshot`；`resolveAccept` 只走既有接受映射，目标各自保留判据 |
| 每个 Attempt **独立证据** | 批量不触碰任何 attempt 目录、`attempt.md`、候选绑定或 `results-att-*.md`；每个目标仍由自己的 attempt 交付事实过门禁 |
| 每个候选**独立绑定** | 批量不合并/不重绑 `attempt.bound` / `child_id` / `review` 记录；成功目标的绑定原样保留 |
| 每个目标**独立的授权记录** | 每个成功目标各自写一条 `batch.authorized` 事件（带 `goal` 与 `batch_id`，事件 `actor` = 授权者；`details.authorization_events` 列出该目标本次的标准接受事件名），**不是一条共享授权事件**；标准接受事件（`goal.transition` / `review.passed` 等）也各自带 `goal` |
| 部分成功与部分失败**明确结果** | 一次调用返回逐目标 `results[]`（`ok` / `result` / `error` / `error_code`）；失败项只影响自己，不中断其余目标；失败目标不写以它为目标的任何事件、不改 `goal.md` |

**批量范围（同一版本）**：
- 显式 `version`：必须存在（`versions/<slug>/version.md`）；目标不属于该版本时该项失败
  （`error_code="version_mismatch"`），同批合格目标照常处理。
- 省略 `version`：从本批存在目标的所属版本推导；必须同属一个版本，混版本 / 独立目标（standalone）/
  Backlog 一律在写入前**整体拒绝**（零副作用）。
- `goals` 必须是非空、无重复的目标 id 数组；不存在或不在看板的目标逐项失败（`goal_not_found`）。

**失败原因代码（闭集）**：`goal_not_found`（不存在）、`version_mismatch`（不属于批次版本）、
`gate_rejected`（单目标门禁拒绝，`error` 为 `resolveAccept` 原始可读理由，例如状态不允许、
交付材料不完整等）。

## 2. 动作映射

| 读侧集合 | 含义（与既有投影同源） | 后续动作（只声明，批量不代执行） |
| --- | --- | --- |
| `waiting_review` | 版本内 `status=review` 的目标（等待负责人验收裁决） | 单目标 `graph_resolve_accept(verdict="accept"/"object")`；批量 `graph_batch_manage(action="accept", goals=[...])`；仍有未决异议（最近决定流事件为 `review.objected`）时 `batch_eligible=false`，宜先裁决异议 |
| `dispatchable` | 版本内 `planning/collecting/ready`、判据已确认（含 `criteria.confirmed` 事件、判据数 ≥1、`rules_snapshot` 非空）且 `depends_on` 全部 `delivered` | `graph_start_attempt`（仍走既有派发/描述/human gate） |
| `blocked` | 版本内 `status=blocked`（带 `blocked_reason` / `blocked_from`） | `graph_transition`（解除阻塞）/ `graph_message_subagent` / `graph_postpone_goal` / `graph_abandon_attempt` |
| `shared_external_dependencies` | 版本内阻塞目标中**共同**阻塞分组（≥2 个目标）：① 同一条未交付的 `depends_on` 前置（`kind="dependency"`）；② 规范化后相同的 `blocked_reason`（`kind="reason"`） | 同 `blocked`；分组只是汇总，不改变任何目标 |

读入口：`graph_batch_manage(action="candidates", version=<slug>)`（省略 `version` 返回全部版本）。
返回结构：`{ ok, kind:"batch_candidates", version, versions:[{ version, name, status,
waiting_review[], dispatchable[], blocked[], shared_external_dependencies[], counts }],
total_goals, actions, warnings }`。每个条目带 `goal/title/status/reason/batch_eligible/basis/evidence`
（`evidence[].index` 为 `readEvents(root)` 的 0 基事件下标，可回事件流核对）。

**与 `graph_delta` / `graph_decision_center` 的关系（不冲突、不产生第二真源）**：
- `graph_delta`（g-699）是**游标增量**视图（「自上次处理以来」的变化，窗口/游标语义）；本模块的
  `candidates` 是**当前状态**的版本级静态分类（无游标、可随时重算），两者都只是 `goal.md` +
  `events.jsonl` 的只读投影，不写盘、不存缓存。
- `graph_decision_center`（g-700）是**用户授权/裁决队列**（需要用户回应的事项）；本模块不重复
  决策队列、不自动执行任何动作、不声称替用户裁决。`blocked` 的解除/上报仍由人或正式工具处理。
- 三者没有各自的状态文件；事件流与 `goal.md` 始终是唯一真源。

## 3. 批次记录格式（唯一真源 = `events.jsonl`）

一次 `batchAccept` 写入三类事件（均可用 `details.batch_id` 精确回查）：

| 事件 | `goal` | 何时写 | `details` |
| --- | --- | --- | --- |
| `batch.started` | 无（批次级） | 任何目标处理之前（事件先行） | `batch_id`, `action:"accept"`, `version`, `goals[]`, `started_at` |
| `batch.authorized` | **成功目标 id** | 该目标经 `resolveAccept` 成功之后，**每目标一条** | `batch_id`, `action:"accept"`, `verdict:"accept"`, `order`（1 基）, `batch_size`, `pre_status`, `post_status`, `authorization_events[]`（该目标本次的标准接受事件名） |
| `batch.completed` | 无（批次级） | 全部目标处理结束后 | `batch_id`, `action:"accept"`, `version`, `goals[]`, `counts{total,succeeded,failed}`, `results[]`（逐目标 `goal/ok/result/error/error_code/pre_status/post_status/authorization_event/authorization_event_index`）, `started_at`, `completed_at` |

- 事件顶层 `actor` = 授权者；`ts` = 时间；批次 id 形如 `batch-<YYYYMMDDTHHmmss>-<8hex>`。
- 回看：`graph_batch_manage(action="record", batch_id=<id>)` 返回
  `{ ok, kind:"batch_record", mode:"single", batch_id, found, batch, batches, count }`，其中 `batch`
  含 `batch_id/action/actor/version/goals/started_at/completed_at/status/counts/results/
  authorization_records[]/trace{event_indices,started_index,completed_index,authorization_indices}`；
  `authorization_records[]` 逐目标给出 `goal/event_index/ts/actor/batch_id/action/verdict/order/
  pre_status/post_status/authorization_events`。
- 不传 `batch_id` 时 `mode="list"`，按开始事件倒序返回全部批次记录。
- 部分/中断恢复：`status="in_progress"` 表示只有 `batch.started`（或尚无 `batch.completed`）；
  `status="incomplete"` 表示只有授权/完成事件而无 `batch.started`；均如实返回，不伪造完成。
- 失败目标不会出现 `batch.authorized`，也不会出现以它为 `goal` 的任何新事件；失败原因只在
  `batch.completed.details.results[]` 与返回值里。

## 4. 提示词与文档同步

- `prompts/supervisor-guide.zh.md` / `.en.md`：新增「版本级批量管理（graph_batch_manage）」一节，
  写明「可批量处理时使用批量操作，但仍逐目标授权留痕」及与单目标门禁/决策队列的边界。
- `prompts/usage.zh.md` / `.en.md`：新增 `graph_batch_manage(action[, goals][, version][, batch_id])` 速查条目。
- `dsh-graph-host/lib/server-i18n.js`：`tool.graph_batch_manage`（中英）、`toolShort.graph_batch_manage`
  与 `TOOL_TAXONOMY`（归 `exec` 类）。
- `core/tool-surface.ts`：归主管日常层（`SUPERVISOR_DAILY_TOOLS`）；普通会话不可见、维护类不新增。
- README（根与 `dsh-graph-host/README.md` 中英工具表）与计数同步为 61 个工具。

## 5. 测试与负向对照

`core/tests/g701-batch-manage.test.ts`（shakedown）覆盖：
- 真实工具入口 `graph_batch_manage`：全部成功 / 部分成功 / 全部失败（状态不对、版本不匹配、目标不存在）
  的逐目标结果与批次记录；
- 五条硬约束：每目标独立判据、attempt/候选绑定与结果文件不被改动；每目标一条独立
  `batch.authorized`（不同事件下标、带目标与批次 id、非共享）；失败目标文件字节/事件数不变；
- 门禁不被绕过：非 review/in_progress 目标被 `resolveAccept` 拒绝；复核子代理身份被拒；普通工具
  参数面不暴露 `actor/force/fast_track/statePrep`；
- 批次可追溯：`action="record"` 按 `batch_id` 回看（actor、目标清单、时间、逐目标结果、逐目标授权
  记录与事件下标），以及列表模式；`candidates` 只读 + 确定性 + 版本过滤 + 共同阻塞分组；
- 负向对照：dist 私有副本真实变异（把批量调用改成 `force:true` 绕过门禁 ⇒ 不变量判红）以及
  「把授权合并成一条共享事件」「失败目标也被改动」的构造输入 ⇒ 不变量判红；
- 既有 g-273 客户端批量接受契约与测试保持不变；普通 `graph_delta` / `graph_decision_center` 行为不受影响。

## 6. 已知边界

- **仅验收批量**：本次原生批量动作只提供 `accept`（对应现实中的手工批量授权/交付收口）；批量派发/
  批量迁移等未纳入，避免在人工 gate 之外扩张。`candidates` 只汇总可批量处理集合，不代执行。
- **不做 force 批量**：`resolveAccept` 的 `force/fast_track/statePrep` 特殊分支不对批量开放；
  需要强制接受的目标应逐项走单目标正式工具并写明理由。
- **不改 HTTP 契约**：不新增后端端点；浏览器端 g-273 批量接受仍逐目标 POST。外部 MCP 写模式
  `WRITE_MODE_COMMAND_LIST` 不包含本工具（与 `graph_resolve_accept` 同属人工裁决边界）。
- **版本范围**：批量验收仅接受同一版本内的目标；独立目标/Backlog 请显式 `graph_resolve_accept`
  或先排期入版本。
- **失败目标零改动**：仅限 `resolveAccept` 在写入前拒绝的门禁失败（状态不允许、交付材料不完整等）；
  I/O 级故障不在保证范围内（与单目标路径同口径）。
