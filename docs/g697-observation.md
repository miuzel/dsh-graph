# g-697 运行时活动观测：Activity / Progress / Health 三概念分离（v1.6.0-A）

**目标**：主管与用户只处理**变化与需要判断的事**。把「智能体正在做什么（Activity）」「已经取得
什么实质成果（Progress）」「当前执行是否需要干预（Health）」三个概念分开呈现，各自带事实证据
来源，不让读取方或智能体再维护一个模糊的综合状态。

本页是**展示口径**与**证据来源**的唯一说明；实现真源在：

- `core/domain/observation.ts`：纯派生函数 `deriveAttemptObservation(facts)`（三概念闭集、标签、
  证据规则；零 fs、零抛错、不新增落盘状态）；
- `core/ops.ts`：正式读取入口 `attemptObservation(root, goalId, attempt, opts?)`，把既有事实读成值；
- 读取面接入：`goalDetail().attempts[].observation`、`boardProjection` 目标的
  `observation`、关照唤醒正文 `formatCareWakeMessage`、关照状态投影
  `careStatusProjection`（`tasks[].observation` 与 `pending_inspections[].targets[].observation`）；
- 客户端展示：目标详情弹窗的 `ObservationPanel`、看板卡片的 `ObservationLine`、关照面板的逐任务观测行。

## 1. 三概念边界（不合并）

| 概念 | 含义 | 取值闭集（ASCII） | 判断依据 |
|---|---|---|---|
| **Activity** | 智能体正在进行什么操作 | `none` / `active` / `waiting` / `ended` | 事件流活动、当前轮是否结束、`status_line` 汇报、结构化阻塞、静默是否超过展示分界 |
| **Progress** | 已经取得什么**实质成果** | `none` / `substantive` | 真实候选提交（候选与基线不同、由既有候选解析器确认可用）；或正常收尾且结果文件非占位/未截断/来源不是管理占位 |
| **Health** | 当前执行是否需要干预 | `normal` / `waiting` / `needs_attention` / `unknown` | 异常 `stop_reason`、结构化阻塞（`status_state=blocked`）、结束原因是否可判定、是否正常执行/等待 |

三条明确不变量：

1. **有工具/操作活动不代表取得实质进展**：`Activity=active/waiting`、`status_line` 文本、
   `status_state=done` 都**不是** Progress 证据；Progress 只认机器事实（候选提交 / 完整交付结果）。
2. **没有最近活动也不代表陷入死循环或异常**：静默只让 Activity 显示 `waiting`、Health 显示
   `waiting`（正常等待，无需干预）；异常只来自异常 `stop_reason` 或结构化阻塞汇报。静默永不
   改判成 `needs_attention` / `no-progress`。
3. **异常退出或明确阻塞不冒充完成**：`Health=needs_attention`；异常收尾/未收尾/结束原因缺失时
   结果文件不计为 Progress（`turn_end` 必须为 `completed` 且结果机器事实完整）。Progress 的
   `substantive` 只表示「已取得实质成果」，不表示「工作完成」。

## 2. 取值 → 产品文案（展示映射，不参与判定）

| 维度 | 取值 | 展示标签（zh） |
|---|---|---|
| Activity | `none` / `active` / `waiting` / `ended` | 无活动 / 正在执行 / 等待中 / 本轮已结束 |
| Progress | `none` / `substantive` | 尚无实质成果 / 已有实质成果 |
| Health | `normal` / `waiting` / `needs_attention` / `unknown` | 正常（无需干预）/ 正常等待（无需干预）/ 需要干预 / 无法判断（不冒充正常） |

- **静默展示分界**：默认 60 秒（`OBSERVATION_SILENCE_THRESHOLD_MS`，可由读取入口
  `silenceThresholdMs` 覆盖）。它只决定 Activity 显示「正在执行」还是「等待中」、Health 显示
  「正常」还是「正常等待」——**两侧都无需干预**，不参与任何异常/完成判定；读取时刻（`now`）
  只用于这一分桶，不写入任何状态。
- 结束原因缺失（`turn_end=indeterminate` 且本轮已结束）：Health = `unknown`（不冒充正常或异常），
  Progress 不把结果计为成果。这是 g-693「不可区分时保留显式提交」的同一立场。

## 3. 事实证据来源（每条证据是 `source / value / at`）

每个维度都返回非空 `evidence[]`：`source` 指明哪条事件/哪个字段，`value` 是取值摘要，`at` 是
该来源携带的时间（有则给）。证据只来自既有事实，可从事件流/落盘字段重算核对：

| 维度 | 可能的证据来源 |
|---|---|
| Activity | `event:attempt.started`（派发 ts）、`event:attempt.execution_opened`（当前轮开放 ts）、`event:<最近活动事件>`（如 `attempt.status_reported` / `attempt.results_written`，带 `at`）、`field:attempt.md#status_line`（带最近一次 status_reported 时间）、`event:attempt.status_reported`（`status_state=...`） |
| Progress | `field:attempt.md#candidate_commit`（候选 + 基线）、`field:attempt.md#baseline_commit`、`results:results-<attempt>.md`（presence/placeholder/truncated/source + 生成时间）、`event:attempt.results_written`（`turn_end` / `stop_reason` + 事件时间） |
| Health | `event:attempt.results_written`（异常 `stop_reason` / 正常结束）、`event:attempt.status_reported`（`status_state=blocked`）、`field:attemptActivityFacts.last_activity_at`（静默等待，带最近活动时间）、`field:attemptActivityFacts.turn_ended_seen`、`attempt.facts`（未采集时的显式占位） |

所有读取面共享同一个读取入口与同一个纯派生函数，因此不存在「一处显示有进展、另一处显示无进展」
的第二套口径。读取观测**只读**：不改写 `attempt.md`、不追加事件、不新增需要人工同步的
meta 字段。

## 4. 读取入口与展示面

- `attemptObservation(root, goalId, attempt, { now?, silenceThresholdMs?, activity?, events? })`
  （`core/ops.ts` 导出；纯读取、异常时降级为保守观测而不抛错）。
- `goalDetail(root, goalId).attempts[]`：每个 attempt 都带 `observation`（三概念 + 证据），
  也是 `graph_query_goal` / 详情弹窗的读取来源。
- `boardProjection` / `boardPayload`：目标项带 `observation`（取最新 attempt），看板卡片据此显示
  紧凑三概念行；`getCachedBoardPayload` 随事件流/磁盘变化失效，不缓存过期观测。
- 关照唤醒（`graph_care` 巡检）：`formatCareWakeMessage` 的每个 target 可带 `observation`，
  正文按目标附一行三概念取值与来源；未提供时正文与旧行为逐字一致（兼容既有调用方）。
- 关照状态投影 `careStatusProjection`：宿主传入 `observations` 映射后，`tasks[]` 与
  `pending_inspections[].targets[]` 带 `observation`，关照面板逐任务显示三概念。
- 客户端：`ObservationPanel`（目标详情弹窗）、`ObservationLine`（看板卡片 / 关照面板），
  i18n 键 `observation.*`（zh/en 对称）。

## 5. 与 `graph_care_outcome` 的关系

- **计数规则与人工锁边界不变**：`progress` 归零计数、`no-progress` 递增并在上限升级人工、
  `unknown` 不增不清，progress 不解除人类锁；`outcome` 枚举仍为
  `progress|no-progress|unknown`。
- 本次只改**展示/读取口径**：唤醒正文与巡检信息把 Activity / Progress / Health 分开呈现，
  让主管的判断有事实来源可核对，而不是只看 elapsed 与一句综合结论。
- 1.6-B（g-698）已把关照调度改为异常驱动（见 `docs/g698-care-exception-driven.md`）：本模块仍是唯一观测模型，
  分类器只消费它的三概念与既有事件/状态事实；1.6-C 才会做增量摘要。

## 6. 已知不可区分 / 不声称的能力

- **工具级操作名与退出码**：宿主不提供持久化的工具退出码/逐工具活动事实（见
  `docs/g693-lifecycle.md` §1.3）。Activity 只能基于事件流活动与 `status_line` 汇报；文本只作
  展示，绝不被提升成 Progress/Health 的结构化判定依据。
- **「还在跑」与「宿主已崩溃但事件未到」**：没有活动事件不代表死循环，也不代表已结束；此时
  Activity/Health 只如实显示 `waiting`/`none` 分桶，不判异常。
- **静默分界不是诊断**：超过分界只是「等待中」展示；是否存在僵局由关照巡检（人工/主管判断 +
  人工锁）决定，不靠时间自动升级。
- **不重构宿主观测层**：本目标只做基于既有事件/宿主能力和既有读取面的增量模型；不新增落盘
  状态、不改 `attemptLifecycle` / `attemptArchive` 的既有判定、不改判据完整性/交付证据要求/人工裁决边界。

## 7. 测试对应

- `core/tests/g697-observation.test.ts`（shakedown）：真实看板 + 真实 git 仓库 + 正式读取入口
  （`attemptObservation` / `goalDetail` / `boardPayload` / `formatCareWakeMessage` /
  `careStatusProjection`）覆盖：有活动无成果、长时静默正常等待、真实提交候选无最近活动仍呈现
  成果、异常退出、明确阻塞、结束原因不可判定、证据来源与事件流重算一致、读取不写盘/不新增字段、
  循环重复读取同一结论，以及「活动⇒成果 / 静默⇒异常 / 结果⇒完成」负向对照。
- `core/tests/g697-observation-ui.test.ts`（integration）：vm 装载真实 `dist/lib/client.js`，
  用正式读取入口产出的观测渲染 `ObservationPanel` / `ObservationLine`，断言三概念与来源可见。
