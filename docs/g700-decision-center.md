# 统一用户决策中心（v1.6.0-D）

把用户交互从大量会话消息逐步收敛为**明确的决策队列**：需要用户授权/裁决的事项集中进入同一队列，
普通活动与进展不进入队列、不打断用户。人工 gate 的权威性不因集中化而降低 —— 队列只是**只读投影**，
处理仍由人经既有正式工具逐项执行并留痕。

- **核心实现（唯一派生源）**：`core/decisions.ts` 的 `decisionCenter(root)`（纯只读：零写盘、零事件）。
- **正式工具（普通会话与主管会话都可见，只读）**：`graph_decision_center()`。
- **HTTP 入口**：
  - 插件：`GET /api/dsh-graph/decisions?workspace=<ws>`（受宿主 `connection.admit` + owner 门禁保护；
    非 GET 返回 405；未认证 401）；
  - 独立服务：`GET /api/dsh-graph/decisions`（`core/service/web-routes.ts` 同一实现）。
- **展示说明**：前端读取上述 GET 端点即可渲染队列；条目已带 `seq` / `kind` / `goal` / `title` /
  `reason` / `basis` / `evidence` / `options`，按 `seq` 展示「需要你处理 N 项」，选项按钮调用
  `options[].tool` 指向的既有正式工具/端点（`args` 为已知参数，`needs` 为仍需人显式填写的参数）。
  客户端不另存待办状态：刷新即从服务端重算，已处理项自然消失。

### 选型（新工具 vs 扩展既有读入口）

采用**新增只读工具** `graph_decision_center`（而不是扩展 `graph_delta` 或 `graph_help`）：
- `graph_delta` 是**主管日常层**的游标增量视图（关注「自上次处理以来的变化」），语义与状态是游标/窗口；
  决策队列是**任意会话可读**的「当前全部未决事项」视图（无游标、可随时重算），生命周期与权威口径不同。
  把两种语义塞进同一返回结构会让「窗口增量」与「当前待办」互相污染，也会破坏既有 delta 游标契约。
- 新增只读工具归普通会话可见层（与其他只读查询一致），不新增写工具/维护工具；其返回值与 HTTP
  `GET /api/dsh-graph/decisions`、独立服务 `web-routes` 的 `/decisions` 共用 `core/decisions.ts`
  同一实现，不存在第二套队列推导。
- 工具的 `options` 只是**声明**（指向既有正式工具与参数），队列本身无任何执行能力。

## 1. 队列口径（唯一派生源：看板状态 + 事件流 + care_state 快照）

只有**必须由用户授权/裁决**的事项进入队列（闭集 `DECISION_KINDS`）：

| kind | 中文 | 进入条件（可核对事实） | 依据/证据 |
| --- | --- | --- | --- |
| `review_objection` | 评审异议 | 目标状态 `review` **且可审事实成立**且该目标最近一条决定流事件是 `review.objected`（同 `graph_delta` 的未决异议口径） | 异议文本、提出人/时间、`review.objected` 事件下标、最近 `review.requested` 与进入 review 的迁移 |
| `goal_acceptance` | 目标验收 | 目标状态 `review` **且可审事实成立**且无未决异议（等待负责人 accept/object） | `review.requested`（若有）、最近进入 review 的迁移、attempt / 判据数 / rules_snapshot |
| `execution_blocked` | 执行阻塞 | 目标状态 `blocked` | `blocked_reason`、`blocked_from`、进入 blocked 的事件下标/actor/ts |
| `care_escalation` | 关照升级 | 最新 `care.*` 事件 `details.care_state` 快照（version=1、root 一致）中 `humanLocked=true` 的任务/休眠任务；目标仍非 delivered、非 draft 且在看板上 | 快照事件下标/事件/actor/ts，任务列表（child/attempt/human_reason/stagnant_rounds/reminders_sent） |

**不进入队列**（普通活动与进展，不产生需要用户回应的提示）：
`in_progress` 正常执行、`attempt.status_reported` / 状态汇报、`attempt.started` / 结果摘要写入、
等待回复中的关照巡检（`humanLocked=false` / `awaitingReply`）、`draft` / `planning` / `collecting` /
`ready` / `delivered` 目标、非锁定 care 任务、已归档/已删除目标。它们只在 `normal.goals` 计数里出现。

**范围变更/建议**：当前数据模型没有可核对的「未决范围变更/建议」事实（没有对应的 pending 状态或事件），
故不凭自由文本猜测；范围/判据分歧若导致执行阻塞，会以 `execution_blocked` 的原因文本如实呈现。
若将来引入可核对的 pending 事实，再在此表补充来源（届时同一模块添加）。

### 1.1 「可审事实」与不可审 review 的选型（g-699 att-002）

`status === "review"` 只是位置，不是可验收事实。`goal_acceptance` / `review_objection`
要求与 `resolveAccept` 交付门禁**同口径**的可审事实（唯一派生源
`core/review-facts.ts` 的 `goalReviewFacts`，见 `docs/g699-delta-view.md` §3.0）：

- 当前 attempt 无收尾（`running` / `dispatched`）、异常收尾（`aborted`）、子代理报告阻塞
  （`blocked`）、归档交付阻断缺项、或 R2 新一轮运行中（当前轮未收尾）⇒ **不可审**；
- 只有归档无交付阻断缺项且 `attemptLifecycle.canEnterReview`（`awaiting_review`）才可审；
- 当前 attempt 只认 `currentAttemptOf`（与门禁同一函数）；`observation.attempt` /
  `attempt_binding.attempt` 是展示投影，不参与判定；无 attempt 的存量/状态准备 review 按门禁
  同口径视为可审（`reason=no_attempt`）。

**不可审目标的选择：从决策队列省略（不呈报 `goal_acceptance` / `review_objection`，不给 accept
选项）**。理由：本队列闭集只收「必须由用户授权/裁决」的事项；不可审的 review 当前没有有效的
验收裁决可做（accept 会被门禁拒绝，object/rework 也不是针对一份有效交付的裁决），把它列成
`goal_acceptance` 或给出 accept 选项就是把「意图」当「可裁决事实」。它不会被静默抹掉：
目标仍在看板，`graph_delta` 的 `unreviewable` 类目带 lifecycle phase / archive state /
阻断缺项等证据列出；待它真正可审（当前轮正常收尾且交付完整）后，下一次 `decisionCenter`
刷新会自然恢复 `goal_acceptance` / `review_objection`（不落持久清单，无第二真源）。不可审目标
不计入 `items`，只计入 `normal.goals`（无需用户当下裁决）。

## 2. 排序 / 编号 / 去重

- 排序优先级：`review_objection` → `goal_acceptance` → `execution_blocked` → `care_escalation`；
  同级按 `goal` id 升序；排序后连续编号 `seq = 1..N`。
- 去重键：`goal + kind`（稳定条目 `id = "<goal>:<kind>"`）。同目标多个 humanLocked care 任务合并为**一条**
  care 项（`basis.tasks` 逐条列出，`options` 按 child/attempt 展开）。
- 空队列：`count=0`、`empty=true`、`items=[]`、`by_kind` 全 0。
- 确定性：输出不含 wall clock；同一状态重复调用逐字段相同。

## 3. 动作映射（全部指向既有正式工具；队列自身绝不执行、无一键裁决）

| 来源 | 选项 id | 工具 | known args | 仍需人填写 (`needs`) | 说明 |
| --- | --- | --- | --- | --- | --- |
| `goal_acceptance` | `accept` | `graph_resolve_accept` | `{goal, verdict:"accept"}` | — | 走既有交付门禁（结果档/判据等）；人工显式确认 |
| `goal_acceptance` | `object` | `graph_resolve_accept` | `{goal, verdict:"object"}` | `objection` | 只写 `review.objected`，状态仍为 review |
| `goal_acceptance` | `rework` | `graph_transition` | `{goal, to:"in_progress"}` | `reason` | 打回返工，不自动开始执行 |
| `review_objection` | `accept` | `graph_resolve_accept` | `{goal, verdict:"accept"}` | — | 仍走既有交付门禁 |
| `review_objection` | `force_accept` | `graph_resolve_accept` | `{goal, verdict:"accept", force:true}` | `reason` | 已授权特殊流程，必须保留理由；不抹掉异议历史 |
| `review_objection` | `rework` | `graph_transition` | `{goal, to:"in_progress"}` | `reason` | 按异议返工 |
| `execution_blocked` | `unblock` | `graph_transition` | `{goal, to:<blocked_from>}`（缺失时为 `{goal}` + `needs:["to","reason"]`） | `reason` | blocked 只能回原状态 |
| `execution_blocked` | `postpone` | `graph_postpone_goal` | `{goal}` | `reason` | 暂缓回 Backlog / draft |
| `care_escalation` | `message:<child>` | `graph_message_subagent` | `{child_id}` | `message` | 向锁定任务的子代理发消息（继续指导） |
| `care_escalation` | `abandon:<attempt>` | `graph_abandon_attempt` | `{goal, attempt}` | `reason` | 维护类正式工具（默认会话可见面不暴露，由维护入口/CLI 执行）；放弃后需重新派发 |
| `care_escalation` | `postpone` | `graph_postpone_goal` | `{goal}` | `reason` | 暂缓目标（存在活跃子代理时会按既有规则拒绝） |

**人工 gate 不降级**：
- 队列模块不 import / 不调用任何写操作（无 `appendEvent`、无 `resolveAccept`、无 `transition` 等）；
- 每个选项 `requires_human: true`；机器证据（`review.requested`、`attempt.results_written`、测试结果、
  评审 PASS 等）**不会**让条目消失，也不会产生 `review.passed` / `delivered`；
- 处理结果仍落回对应目标与既有裁决/事件记录（`review.passed`、`review.objected`、
  `goal.transition`、`attempt.abandoned` 等），逐项授权记录不丢失；
- 选项参数与真实工具 schema 对齐（测试从注册真源校验：必填参数必在 `args ∪ needs` 内，参数均属该工具）。

## 4. 状态语义

- **已处理 → 消失**：`delivered`（accept 后）不再出现；object 后验收项变为异议项；打回返工（离开 review）
  后异议项消失；解除阻塞后阻塞项消失；care 快照不再 `humanLocked` / 新 attempt / 目标 delivered 后
  关照项消失。没有独立的「已完成」持久清单（不制造第二真源）。
- **未处理 → 刷新保留**：投影每次从当前真源重算，条目与证据下标稳定可复现。
- **不重复堆积**：同 goal+kind 一条；多条 `review.requested`、多个锁定 care 任务都不产生多条。
- **空队列**：显式 `count=0` / `empty=true`。

## 5. 普通活动 / 工具可见性与提示词

- `graph_decision_center` 归入普通会话可见层（`core/tool-surface.ts` 的 `NORMAL_SESSION_TOOLS`）：
  只读查询，普通会话与主管会话都能读取；不新增任何维护/写工具。
- 工具分类（`dsh-graph-host/lib/server-i18n.js` 的 `TOOL_TAXONOMY`）归 `handoff`（协同交接/视图类），
  带 zh/en 描述与简称；README 工具表、usage 资产同步到 61 个工具。
- 主管守则 `prompts/supervisor-guide.zh.md` / `.en.md` 增加「需要用户授权或裁决的事项集中成一个决策队列
  一次呈现」的指引；usage 增加 `graph_decision_center()` 速查条目。

## 6. 测试与负向对照

`core/tests/g700-decision-center.test.ts`（shakedown）覆盖：四类来源 + 条目形状/动作映射、普通活动不入队 +
空队列、已处理消失/未处理保留/不重复/空队列、只读与机器证据不能替人裁决、真实工具与 HTTP 入口，
并在 dist 私有副本上真实变异做负向对照：
- 把 `in_progress` 普通活动放进队列 ⇒ 不变量判红；
- 让 `review.requested` / 结果摘要等机器证据隐藏 review 项（模拟机器替人裁决）⇒ 漏报待裁决判红；
- 让 `delivered`（已处理）仍出现 ⇒ 不变量判红。

## 7. 已知边界

- **不作为新真源**：结算/裁决仍以 `events.jsonl` 与 `goal.md` 为准；队列不落文件、无游标、无缓存。
- **旧版/畸形 care_state**：最新快照 version≠1 或 root 不一致时忽略关照来源并给出 `warnings`
  （`care_state_version_unsupported` / `care_state_root_mismatch`），不误读旧锁；事件流坏行同样带
  `event_stream_corrupted` 警告。
- **没有 UI 面板**：本次提供正式工具与受鉴权的 HTTP 只读入口；前端可按上面「展示说明」接入，
  不新增客户端模块（避免把队列逻辑长成第二套前端真源）。
- **HTTP 路由全集守卫**：新增的 `GET /api/dsh-graph/decisions` 已纳入 g-507 路由全集/拒绝矩阵
  （exact 67 条 + prefix 4 条 = 71 条）。
