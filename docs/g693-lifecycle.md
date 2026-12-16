# g-693 执行生命周期状态（roadmap v1.5.0 Goal 1.5-D）

**目标**：把**可自动判定**的生命周期状态交给引擎，同时确保**异常退出不得误判为完成**。

> **「停止运行」≠「工作完成」**。若宿主无法可靠区分完成与中断：**则继续保留显式提交动作，不做乐观推断。**

本页是**判定口径**与**可观察性边界**的唯一真源；实现真源在 `core/domain/lifecycle.ts`（纯函数）+
`core/ops.ts`（`attemptActivityFacts()` / `attemptLifecycle()` / 写入器接线）。

---

## 1. 三个必须回答的问题（本目标的实质内容）

### 1.1 「本轮输出结束」与「工作完成」如何区分

**结论：两者是正交的两个字段，不是同一条时间线的前后态。**

断电前的现有语义（**这是本目标立项的实证依据，不是推测**）：

| 现有事实 | 实际语义 | 被误读成 |
|---|---|---|
| `attempt.settled`（`ATTEMPT_END_EVENTS` 的成员） | **从未被任何代码发出**（全局 grep 只有声明处一处命中） | 「执行已结算」 |
| `attempt.results_written` | 结果文件**落盘**（异常终止的占位/部分输出也照样落盘） | 「本轮完成」 |
| `result !== "pending"` | 只由 abandon / detach / supersede 写入，正常执行**从不**置 `completed` | 「已交付」 |

关键点：`writeAttemptResults` 在 `stopReason !== "completed"` 时**依然写入**（这是对的——部分输出
也是证据）。所以「有结果文件」同时覆盖正常结束与异常终止，**不能**用作完成信号。

因此生命周期按**分层**表达，而不是压成一个 `done` 布尔：

```
turn_ended   本轮输出结束   ← 宿主 subagent/end 到达（stopReason 可为任意值）
delivery     交付材料完整   ← 三项机器检查（§1.2）
settled      显式收尾       ← 只有显式提交动作才产生，保留不乐观推断
```

`turn_ended=true` 且 `delivery_ok=false` 是**合法且常见**的组合（子代理跑完了，但东西不全）。
把二者压成一个布尔值，就必然在某一侧犯错。

### 1.2 「交付材料完整性检查」的判据

三项**必须同时**成立才允许进入待审（任何一项不成立 ⇒ `ok:false` 并给出缺项原因）：

| 缺项键 | 判据（机器可判） | 不成立的判定 |
|---|---|---|
| `candidate_binding` | `baseline_commit` 与 `candidate_commit` 都是已采集的机器值（`null`/`unknown` 不算），且候选 ≠ 基线 | 缺少任一端 ⇒ 无法证明绑定正确；两端相同 ⇒ 没有可交付物 |
| `state_transition` | 调用方传入的 **既有状态机判定结论** `transition_legal` | `false` 或无法判定（`null`）⇒ 不成立 |
| `delivery_record` | 结果文件存在、非占位、未被截断、来源不是 `child_error`/`abandon`/`detach`/`history` | 任一不满足 ⇒ 不成立 |

**不通过时状态怎么表示**：`delivery_ok=false` + `delivery_gaps[]` + 逐项 `delivery_reasons[]`，
生命周期停在 `turn_ended`（本轮结束但未通过），**不前进**；`canEnterReview=false`。

两条刻意的**保守**取向：
- 「没法证明」与「证明不成立」在检查里**同样**导致 `ok:false` —— 因为后果相同：不能确定交付完整，就不能进待审；
- 本模块**不重新实现**迁移规则，`state_transition` 只接受既有 `assertTransition` 的结论，
  从而与 g-682 的状态机门禁**同源**，不存在第二套口径。

### 1.3 宿主可观察性边界（实测，不假设）

平台 `0.2.2-rc.5`（本项目 host profile）的 `docs/subsystems/subagent.zh.md` 与 `tools.zh.md` 实测：

| 运行时事实 | 宿主是否提供 | 本插件能否采到 | 结论来源 |
|---|---|---|---|
| 子代理**开始** | 是 | 是 | `subagent/start`（`docs/subsystems/subagent.zh.md` §`subagent/start`） |
| 回合**结束**及原因 | 是 | 是 | `subagent/end` 的 `SubagentRunEndInfo.stopReason` |
| 结束原因是闭集 | 是 | 是 | `SubagentStopReasonMap`：`completed` / `aborted` / `error` / `max-tokens` / `refusal` |
| **工作是否真的完成** | **否** | **否** | `completed` 只表示「**本轮** finished its turn normally」，没有任何字段声明工作完成 |
| 结构化工具退出码 | **否** | 否 | `exitCode` 只存在于 **`ToolResultView`**（展示视图，`tools.zh.md` 实测），不是持久化执行事实——与 g-691 §1.2 同一结论 |
| 进程被 kill 的具体信号 | 部分 | 是（**当** `subagent/end` 到达时） | 归入 `aborted` / `error`；**若事件根本没到**（宿主崩溃）⇒ 完全不可观察 |

**由这张表得出的边界**：

1. **能可靠区分**：回合是否正常结束（`completed` vs 其余闭集值），以及「是否还没结束」。
2. **不能区分**：工作是否完成。所以 `delivery` 只能由 §1.2 的**机器检查**给出，
   **绝不**用 `stopReason === "completed"` 推断。
3. **连结束都不可观察时**（宿主崩溃、事件丢失）：`turn_ended_seen=false` ⇒ 停在 `running`/`dispatched`。
   长时间静默**不**改判（§3.4），这也是宿主无法区分「还在跑」与「已经死了」的直接后果 ——
   按 roadmap 的原话，这种情况**保留显式提交动作**，不做乐观推断。

闭集可被后端合并扩展，因此**未知非空 `stopReason` 一律按异常处理**（fail-closed），
只有字面 `completed` 才算正常结束；`complete` 之类近义词不认。

---

## 2. 自动状态转移表（roadmap 1.5-D 逐行落点）

| 事件 | roadmap 自动行为 | 本实现 |
|---|---|---|
| 派发成功 | 显示已派发 | `phase=dispatched`（有 `attempt.started` 即成立） |
| 子代理实际启动 | 显示执行中 | `phase=running`（`attempt.child_bound` / 事件带 `child_id`） |
| 获得可观察执行活动 | 更新最近活动 | `last_activity_at` = 相关事件 ts 的**最大绝对时刻** |
| 子代理主动报告阻塞 | 显示阻塞 | `phase=blocked`（只认结构化 `status_state==="blocked"`，不解析文本） |
| 子代理输出完成 | **记录本轮输出结束**（≠ 工作完成） | `turn_ended=true`，另有 `delivery_ok` 独立字段 |
| 交付材料通过完整性检查 | 进入待审流程 | `phase=awaiting_review`（**要求** `turn_ended` **且** `delivery_ok`） |
| 子代理异常退出 | 标记执行异常 | `phase=aborted`，`canEnterReview=false`（优先级最高） |

优先级：**异常终止 > 阻塞 > 待审 > 本轮结束 > 执行中 > 已派发**。

为什么「本轮结束」是待审的**必要条件**：仍在执行的 attempt 也可能已有「看起来齐全」的检查输入
（例如中途落过一版结果），只看 `delivery_ok` 抬高到待审就是乐观推断。**这是实测发现的真实缺陷**
（见 §5 负向对照记录）。

---

## 3. 判据逐条落点

| 判据 | 落点 | 证据 |
|---|---|---|
| 1 停止运行不自动标记完成 | `turn_ended` / `delivery_ok` 正交；`settled` 无自动发出路径 | `g693-lifecycle.test.ts` 判据 1 三例 |
| 2 异常退出标记执行异常 | `phase=aborted`，闭集逐个真实构造 | 判据 2：宿主闭集 4 值 + 无正文占位 |
| 3 三者同时成立才进待审 | `checkDeliveryCompleteness` 三项闭集，不短路 | 判据 3：每项缺失 + 多项缺失 |
| 4 最近活动随活动更新、静默不改判 | `last_activity_at` 取最大绝对时刻；`shouldReclassifyOnSilence` 恒 false | 判据 4：真实事件流推进 + 3h/24h 静默 |
| 5 三者互不混淆 | 同一输入三变体 → 三个不同 phase | 判据 5：闭集 + 真实事件流阻塞/解锁 |
| 6 不可区分时保留显式提交 | 缺失 ⇒ `indeterminate`；未检查 ⇒ 不成立；`canEnterReview=false` | 判据 6：负向对照 + 不乐观用例 |

---

## 4. 格式与兼容

- 结果文件追加第三段机读段落 `<!-- dsh-graph:lifecycle:begin/end -->`，位于证据段与报文段**之后**；
  两段的**位置与内容逐字不变**，正文仍逐字不动，机器头仍逐字位于文件开头（与 g-690/g-692 同一演进策略）。
- 旧文件无此段 ⇒ `parseLifecycleBlock()` 返回 `present:false`，调用方保持既有行为，**零迁移**。
- 该段是**机读段落**，因此 `stripMachineBlocks()` 一并剔除，交付快照首行仍取正文第一句人话
  （否则摘要会显示 `- phase: …`）。
- 事件时间戳是**秒精度**本地 ISO（`nowIso()`：`…:ss+08:00`）：同一秒内的多次活动时间戳相等，
  这是存储精度而非缺陷；比较一律用**解析后的绝对时刻**（带偏移的 ISO 字典序不可靠）。

---

## 5. 负向对照记录（改坏就必须红）

把实现改成「停止运行 ⇒ 完成」（`turnEnded || deliveryOk` 抬到待审、`canEnterReview` 同步放宽）后：

```
✖ 判据 1 ✖ 判据 2 ✖ 判据 3 ✖ 判据 4 ✖ 判据 5 ✖ 判据 6   → tests 17 / pass 11 / fail 6
```

恢复后：`tests 17 / pass 17 / fail 0`。说明这 6 条断言**确实在守**判据 1/2/3/5/6 与「静默不改判」，
不是恒真的装饰。

---

## 6. 不改变的东西

- **不新增第七个工具**：六工具极简模式完全兼容，本目标只改判定与落盘段落；
- **不改判据完整性、交付证据要求、人工裁决边界**：`canEnterReview` 只是「条件具备」，不是授权；
  `review`/`delivered` 仍走既有门禁与人工 gate；
- **不放宽任何迁移**：`state_transition` 只消费既有状态机结论，与 g-682 同源；
- 不改 `main`、不打 tag、不发布。
