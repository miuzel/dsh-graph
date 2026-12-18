# g-699（v1.6.0-C）：主管增量摘要（按游标投影）

> **摘要只是投影，不是新的真源。** 完整事件仍保存在 `.dsh-graph/events.jsonl`，
> 目标正文与元数据仍以 `goal.md` 为准；冲突时一律以事件流与看板为准。
> 本能力只读、零写盘（不写 summaries、不写 HANDOFF、不追加事件）。

## 1. 入口

- **正式工具（主管日常工具层）**：`graph_delta(cursor?, rebase?)`
  - `cursor`：上次调用返回的游标（可选；缺失/空 ⇒ 基线）。
  - `rebase`：显式重新基线（可选；`true` 时忽略旧游标或纠正失效游标）。
  - 实现入口：`core/delta.ts` 的 `goalDelta(root, opts)`，host 工具直接转调同一函数。
- 读取入口返回结构化 JSON：`completed` / `blocked` / `decision` / `dispatchable` /
  `unreviewable` / `removed`（补充）/`normal.count` / `events` / `cursor` / `warnings`。

## 2. 游标定义

事件流没有 `seq` 字段，`ts` 只有秒级精度（同秒多条会撞），因此游标**不能靠时间戳**：

```
dg1:<position>:<digest16>
```

- `position`：已消费的**已解析事件条数**（`readEvents(root)` 结果的下标），0 基；
- `digest16`：该前缀（前 `position` 条已解析事件）的规范化摘要——逐条
  `JSON.stringify(event)` + `\n` 拼接口取 `sha256` 前 16 位十六进制；
- 新游标总是 `position = 当前事件总数`，`digest = 整个当前事件流的摘要`。

### 校验与检测

读取带游标的请求时：

1. 解析失败 ⇒ `cursor_invalid` / `cursor_malformed`；
2. `position > 当前已解析事件数` ⇒ `cursor_invalid` / `cursor_position_beyond_stream`
   （事件流被**截断**或重写变短）；
3. 重算前 `position` 条的摘要 != 游标内摘要 ⇒ `cursor_invalid` / `cursor_prefix_mismatch`
   （事件流**前缀被改写/重排**）；
4. 通过 ⇒ 增量事件 = `events.slice(position)`。

游标是调用方持有的不透明字符串，**不落盘**；它是投影指针，永远不替代事件流与 `goal.md`。

## 3. 分类口径

### 3.0 「可审事实」（g-699 att-002，单一真源 `core/review-facts.ts` 的 `goalReviewFacts`）

`status === "review"` 只表示目标在待审列，**不代表这份交付现在可审**。分类前先按既有真源
判定可审事实——与 `resolveAccept` 的交付门禁（`reviewDeliveryBlock(..., "deliver")`）同口径：

```
当前 attempt = currentAttemptOf(root, goalId)        // 与交付门禁同一函数（最新 att-NNN）
归档 = attemptArchive(root, goalId, attempt, { transitionLegal: true })
阻断缺项 = blockingDeliveryGaps(归档)                 // 只取交付材料不成立的四槽
生命周期 = attemptLifecycle(root, goalId, attempt, {
  transitionLegal: true,
  archiveBlockingGaps: 阻断缺项,
})
reviewable = 阻断缺项为空 && 生命周期.canEnterReview
```

> 交付门禁在「实际交付」档另传 `forDelivery: true`；它只把「完全没有交付事实」时的 phase
> 标签从 `running` 改写为 `reviewably_empty`，**不改变 `canEnterReview`**（两者恒为 false）。
> 本派生采用默认进度口径，使证据里的 phase 与负责人/读取方看到的 `attemptLifecycle` 一致
> （running / aborted / running / awaiting_review），可审布尔与门禁完全同式。

- 无收尾（`lifecycle=running` / `dispatched`）⇒ 不可审；
- 异常收尾（`aborted`）或子代理报告阻塞（`blocked`）⇒ 不可审；
- R1 已正常 review 后 R2 新一轮运行中（`attempt.execution_opened` 当前轮未收尾）⇒ 不可审；
- 真正通过交付完整性且正常收尾（`awaiting_review`）⇒ 可审。
- 当前 attempt 取值口径：本判定只认 `currentAttemptOf`（与交付门禁一致）；看板
  `observation.attempt`（最新有 attempt.md）与 `attempt_binding.attempt`（最新未 detach 且绑定
  child）是展示投影，可能在 detach/缺文件时不同，不作为可审判据。
- 边界（与门禁同口径）：无 attempt 的纯状态/存量 review 目标，门禁在 `currentAttemptOf` 为 null
  时不进入 `reviewDeliveryBlock`，本判定也按可审返回（`reason=no_attempt`），不另造第二套门禁。
- 读盘失败 fail-closed（`reviewable=false`，`reason=facts_unavailable`）。

`delta` 模式只考察**窗口内发生变化/受影响**的目标；**未变化的目标不逐条出现**，只在
`normal.count` 汇总里。`baseline` 模式（无游标 / `rebase=true`）把当前全部目标按下列口径分类。
每个条目带 `goal`、`title`、`status`、`reason`、`basis` 与可追溯的 `evidence`（事件流下标/事件名/ts/actor/标量 details），
并可带 g-697 的三概念观测 `observation`（Activity / Progress / Health）。

优先级与判定（同一目标只归入一类）：

1. **`unreviewable`（review 但不可审）**：当前 `review` 且可审事实不成立
   （见 3.0）；基线或窗口内该目标有事件时列出（不静默消失、不标完成）。`reason` 是人读结论，
   `reasons` 含机器码（`review_reason` / `lifecycle_<phase>` / `archive_<gap>`），`basis` 带
   `attempt`、`lifecycle_phase`、`archive_state`、`archive_blocking_gaps`、`delivery_gaps`、
   `review_reason` 等证据；若有未决评审异议也在 `basis.objection_pending` 如实标注。
   不可审优先于 `decision` 与 `completed`（不把意图当完成）。
2. **`decision`（需要决策）**：当前 `review` **且可审**，且该目标事件流中最近一条决定流事件
   （`review.objected` / `review.requested` / `review.passed` / `review.fast_track` /
   `goal.transition` / `criteria.confirmed` / `description.confirmed`）是 `review.objected`
   （未决评审异议），且该异议发生在窗口内（基线则直接成立）。
3. **`completed`（新完成）**：
   - 当前 `delivered` 且窗口内进入过 `delivered`（基线：当前即 `delivered`）⇒ `已完成，证据齐全`；
   - 当前 `review` **且可审** 且窗口内进入过 `review`（基线：当前即 `review`）且没有未决异议
     ⇒ `已完成，等待评审`（`basis` 带 `reviewable:true` / `attempt` / `lifecycle_phase` / `archive_state`）；
     不可审的 review 只进 `unreviewable`，绝不标「已完成，等待评审」。
4. **`blocked`（新阻塞）**：当前 `blocked` 且窗口内进入过 `blocked`（基线：当前即 `blocked`）；
   `reason` 取 `blocked_reason`（或进入 blocked 事件的原因），缺失时标「未记录阻塞原因」。
5. **`dispatchable`（可派发）**：当前处于 `planning` / `collecting` / `ready`，且：
   - 判据已确认：`criteria_count ≥ 1`、`rules_snapshot` 非空、事件流存在 `criteria.confirmed`；
   - 前置满足：`depends_on` 全部为 `delivered`（含已归档目标）；
   - 本次就绪相关变化：`criteria.confirmed` / `goal.created` / `goal.transition` 在窗口内，
     **或任一前置目标在本窗口内交付**（依赖目标自身可能没有任何事件），基线则全部成立；
   - `reasons` 给出 `criteria_confirmed` / `prerequisites_delivered` 及证据（含前置目标的交付事件）。
6. **`normal.count`（正常执行计数）**：其余无需干预的当前看板目标数 = 看板目标总数 − 上述已列出的目标数。
   不输出目标 id。
7. **`removed`（补充）**：窗口内有事件但当前不在看板（已归档/已删除）的目标，如实列出而非消失；
   不计入 `normal.count`。

## 4. 连续读取 / 恢复 / 重放

- **前移**：把上次返回的 `cursor` 再传回即可继续读取后续变化；连续两次读取不重不漏。
  无新事件时返回空增量，`cursor` 与上一轮相同（不前移也不回退）。
- **丢失游标**：不传 `cursor`（或传空）调用 ⇒ `mode:"baseline"`、`baseline_reason:"no_cursor"`，
  返回当前全部目标的分类与新游标。
- **游标失效 / 事件流被重写或截断**：返回 `ok:false, error:"cursor_invalid", code, recovery`，
  **不返回增量、不静默跳过**。恢复路径：
  1. `graph_delta()`（不传 cursor）或 `graph_delta(rebase=true)` 重新基线；
  2. `rebase=true` 且原游标失效时，结果带 `baseline_reason:"invalid_cursor_rebased"` 与
     `warnings: [{code:"cursor_invalid_rebased", ...}]`（明确告知旧窗口内的变化无法从旧游标恢复）；
  3. 新游标随后照常继续增量。
- **重放核对**：同一 `cursor` + 同一事件流重复调用，结果逐字段一致（无 wall-clock 字段）；
  增量条目 `evidence[].index` 是 `readEvents(root)` 的下标，可直接回到事件流核对。
- **确定性细节**：条目的 `observation` 用事件流最后一条事件的时间作为固定参考时刻重算，
  不依赖调用时刻的挂钟。
- **损坏事件行**：`readEvents` 跳过的坏行/不完整行以 `warnings: [{code:"event_stream_corrupted",
  skipped_lines}]` 明示；它们不占游标位置，也不冒充有效事件。

## 5. 已知限制

- 增量变化以**事件流**为准：直接手工编辑 `goal.md`/attempt 文件且不产生事件的改动不会被识别为变化
  （`graph_validate` / `graph_rebuild` 负责对账）；冲突时仍以事件流/看板为准。
- 游标只能校验**已消费前缀**：游标之后的尾部被整体改写，与「新增事件」不可区分，会作为本次增量
  如实报告（不会漏报）；若前缀被改写或位置越界则显式报错。
- 游标不跨工作区/图根通用；每个看板根的事件流独立。
- 预置分类是确定性口径，不调用模型；需要解释或判断时仍需主管读条目依据与既有读取入口。
