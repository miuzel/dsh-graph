# g-698 异常驱动关照：正常等待不升级，只处理真异常（v1.6.0-B）

**目标**：关照机制不再要求主管定期证明所有子代理都在正常工作。主管与用户只处理**变化与需要判断的事**；
事实仍如实可见、可追溯、可核对，授权仍由人逐项裁决。

## 1. 决策树（单一判定源）

到期（或出现可提前确认的异常）时，机器先分类，再按分类动作：

```
任务超过预算（或出现明确异常/阻塞）
      │
      ▼
机器检查可用信号（core/domain/care-triage.ts classifyCareSignal）
      │
      ├── 正常构建、测试等待  → normal_wait        → 延迟观察（不投递、不计任何处罚）
      ├── 正常持续执行        → normal_active      → 记录活动（不投递、不计任何处罚）
      ├── 证据不足            → insufficient_evidence → 退避观察；持续未知才触发健康检查（≠ 已确认无进展）
      ├── 存在异常迹象        → abnormal            → 请求主管诊断（带异常类别与事实）
      └── 明确阻塞            → blocked             → 进入待处理队列 + 请求主管处理
```

- **单一判定源**：`core/domain/care-triage.ts` 的纯函数 `classifyCareSignal(facts)`（零 fs、零副作用、
  零抛错、不新增落盘状态）；宿主 `dsh-graph-host/index.js` 只从既有读取面采集事实并调用它，
  `core/care.ts` 的 `decideCare` 消费同一份分类结果（`signals` 按 `careSignalKey(goal, attempt)` 索引）。
- **调度接入**：`decideCare` 返回 `signalActions`（`defer`/`deliver`/`queue`）、`signalDeferredTasks`、
  `pendingQueue`；宿主以 `applyCareSignalAction` 落状态，延迟/退避写 `care.signal` 事件（快照可恢复），
  投递类随 `care.inspection` 的 `signals` / `wake_type` 与 `care_state` 快照留痕。
- **可提前动作**：`blocked`、`repeated_error`、`repeated_ineffective_change`、`abnormal_turn` 不等预算到期，
  下一次调度扫描（宿主 timer 上限 30s）即请求主管；单次 `reported_error` 与 `unreliable_state` 在预算到期复核时请求。

## 2. 五类与可复核判据

| 类别 | 机器判据（全部来自既有事实） | 调度动作 |
|---|---|---|
| `normal_active` | Health=normal（近期活动且无异常事实）或最新结构化状态 `working` | 记录活动；不投递、不推进 lastCareAt/reminders/stagnant |
| `normal_wait` | Health=waiting（长时间无新活动且无异常事实；静默永不判异常） | 延迟观察（+生效复查间隔）；不投递、不计处罚 |
| `insufficient_evidence` | 有部分事实但不足以判定（如结束原因未采集 Health=unknown） | 退避观察 `复查间隔 × 2^(streak-1)`（封顶 1h）；连续 3 次才触发一次健康检查 |
| `abnormal` | 见下方异常类别 | 请求主管诊断（唤醒正文带异常类别 + 事实证据） |
| `blocked` | 最新结构化状态 `status_state=blocked`（或观测阻塞证据且无更新状态覆盖） | 进入待处理队列（投影 `pending_queue` 可见）+ 请求主管处理 |

异常类别（`CARE_ANOMALY_KINDS`）：

- `repeated_error`：最新结构化状态为 `error`，且结尾连续 error 汇报中同一归一化文本（去首尾空白/折叠空白/小写）
  出现 ≥2 次；证据给事件时间、文本摘要与重复次数。
- `reported_error`：最新结构化状态为 `error`（单次；预算到期复核时请求诊断）。
- `repeated_ineffective_change`：本 attempt 异常收尾轮次（`attempt.results_written` 的 `subagent/end` 且
  `stop_reason` 非 `completed`）≥2 且 Progress 无实质成果（无新候选/无完整交付）；不检查 diff 内容。
- `abnormal_turn`：Health=needs_attention 且非阻塞（异常 `stop_reason`）。
- `child_reported_blocked`：结构化阻塞（见 `blocked` 类）。
- `unreliable_state`：完全没有可采集的执行事实（观测三概念全为默认占位、无状态/收尾事实），或显式运行态 unknown。

## 3. 两条硬约束的落实

1. **已知正常等待不累计无响应处罚**：`normal_wait` / `normal_active` 走 `defer` 动作——只写观察状态与
   `care.signal` 事件、只把下一到期时刻 `signalDeferUntil` 推到未来；**不调用** `applyCareDelivery`，
   不增加 `remindersSent` / `stagnantRounds`，不置 `humanLocked`，不要求中断。`careStatusProjection`
   的 `tasks[]` 另给 `signal`、`signal_defer_until`、`no_progress_confirmed`，`normal_wait` 不会呈现为「被怀疑卡死」。
2. **持续未知可触发健康检查，且与已确认无进展区分展示、不得直接中断**：`insufficient_evidence` 退避观察，
   连续 `CARE_SIGNAL_UNKNOWN_HEALTH_CHECK_AFTER`（3）次才投递一次健康检查；唤醒正文/事件类型为
   `insufficient_health_check`，明示「证据不足，不等于已确认无进展」；`stagnantRounds` 不增，
   插件仍**绝不**自动 `interrupt` / `resume` / `abandon_and_restart`。

## 4. 保留的机制（未放松）

- 任务预算（`graph_set_goal_budget` / goal 预算覆盖）、两级配置与 timing 来源不变；`signalDeferUntil` 只作为
  额外的最早观察下界并入 `careTaskDueAt`，不改 `budget_due_at` 的纯预算口径。
- 关照绑定：inspection id、live 主管身份、target 绑定版本、新鲜度、一次性/幂等校验原样保留。
- 权限校验、防误中断（`CARE_NEVER_AUTOMATIC_ACTIONS`、自动干预默认关闭）、人工 gate 原样保留。
- `graph_care_outcome` 三值语义与计数规则不变：progress 归零（不解人工锁）、no-progress 递增至上限升级人工、
  unknown 不增不清；未回复/unknown 的 3 次提醒上限与人工锁规则不变。
- 正常等待/证据不足的延迟观察不写伪 no-progress；`pending_queue` 中的阻塞只是待处理事实，不是 no-progress 结论。

## 5. 诚实边界：哪些只能交主管判断

现有机器事实**无法可靠检测**、本实现**不猜、不造信号**的异常（如实落为证据不足/交给主管判断）：

- **任务范围明显漂移**：没有与范围/判据做机器比对的持久事实；
- **已知等待条件失效**：现有事件流没有带截止时刻的结构化等待条件（`status_line` 是自由文本，不做语义解析）；
- **工具级「反复无效修改」的内容判据**：宿主不持久化逐工具参数/退出码，只以「异常收尾轮次 ≥2 且无新候选」近似；
- **语义级重复错误**：仅认结构化 `status_state=error` 且文本归一化相同的重复；不同措辞的同一根因需主管判断。

## 6. 展示面

- 唤醒正文（zh/en）：`formatCareWakeMessage` 在提供 `signal` 时输出「信号判定 + 异常类别 + 事实证据 + 说明」，
  并加一行本次唤醒类型（异常诊断请求 / 明确阻塞待处理 / 证据不足健康检查 / 正常观察）；未提供 `signal`
  的旧调用正文逐字不变。
- 状态投影 `careStatusProjection`：`tasks[].signal`、`signal_action`、`signal_defer_until`、`signal_checked_at`、
  `signal_unknown_streak`、`blocked_queued_at`、`no_progress_confirmed`，以及顶层 `pending_queue`。
- 客户端关照面板：逐任务显示信号判定/异常类别/已确认无进展标记/下次观察倒计时，并列出待处理阻塞队列。
- 文档/提示词：`prompts/care-discipline.{zh,en}.md` 与精简兜底纪律同步说明「正常等待/执行不处罚；
  证据不足健康检查 ≠ 已确认无进展」。

## 7. 测试对应

- `core/tests/g698-care-signals.test.ts`：分类器五类 + 异常判据边界 + 决策路由 + 两条硬约束 +
  投影/唤醒正文区分 + 负向对照（把正常等待当 no-progress / 放行异常必须判红）。
- 既有 care 回归（g506 / g612 / g616 / g618 / g628 等）：真实宿主里依赖「正常执行也会周期性唤醒」的旧用例，
  显式注入一条结构化 `error` 汇报（`abnormal/reported_error`；仍在预算到期时投递），把旧契约假设与新契约分开，
  断言强度与机制覆盖不变；新增 g698 用例验证正常等待/正常执行零投递、零处罚。
- `core/tests/g359-two-rename-fallback.test.ts`：`DIST_FILE_COUNT` 随 `dist/core/domain/care-triage.js` 增为 143。
