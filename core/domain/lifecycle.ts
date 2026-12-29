/**
 * g-693：**执行生命周期状态**（roadmap v1.5.0 Goal 1.5-D）。
 *
 * > **「停止运行」≠「工作完成」**。若宿主无法可靠区分完成与中断：则继续保留显式提交动作，不做乐观推断。
 *
 * ## 为什么要有这个模块（问题诊断）
 *
 * 本目标立项时，现有收尾语义里有一个**真实的混淆点**，不是假想风险：
 *
 * | 现有事实 | 实际语义 | 曾被误读成 |
 * |---|---|---|
 * | `attempt.settled`（`ATTEMPT_END_EVENTS` 成员） | **从未被任何代码发出**（幽灵事件） | 「执行已结算」 |
 * | `attempt.results_written` | 结果文件**落盘**（含异常终止的占位/部分输出） | 「本轮完成」 |
 * | `result !== "pending"` | 只由 abandon/detach/supersede 写入 | 「已交付」 |
 *
 * 关键在于：`writeAttemptResults` 在 `stopReason` 非 `completed` 时**照样落盘**（这是对的——
 * 部分输出也是证据），所以「结果已写」**同时覆盖正常结束与异常终止**。任何把「结果已写」
 * 直接当「工作完成」的推断，都会在一次 `error` / `max-tokens` / `aborted` 之后把目标
 * 显示成完成 —— 正是本目标要禁的乐观推断。
 *
 * ## 三层可区分事件（判据 1）
 *
 * ```
 * turn_ended  本轮输出结束   ← 宿主的回合结束（stopReason 任意值都能到这里）
 * delivery   交付材料完整   ← 机器检查通过：候选绑定正确 + 状态迁移合法 + 交付记录完整
 * settled    显式收尾       ← 只有显式提交动作才产生（保留，不乐观推断）
 * ```
 *
 * **`turn_ended` 与 `delivery` 是两个独立字段**，不是同一条时间线上的前后态：一次 attempt 可以
 * `turn_ended=true` 而 `delivery=failed`（子代理跑完了但东西不全），也可以
 * `turn_ended=false` 却在等待（长任务静默）。把二者压成一个 `done` 布尔值就是本目标禁止的混淆。
 *
 * ## 可判定性（判据 6：不可区分 ⇒ 退回显式提交）
 *
 * 宿主 `subagent/end` 的 `stopReason` 闭集（`docs/subsystems/subagent.zh.md`，0.2.2-rc.5 实测）：
 * `completed` / `aborted` / `error` / `max-tokens` / `refusal`。其中**没有**任何一个值声明
 * 「工作完成」—— `completed` 只表示**本轮回合正常结束**。所以：
 *
 * - 能从 `stopReason` 判定的：回合是否正常结束（`completed`） vs 异常终止（其余闭集值）；
 * - **不能**从宿主判定的：工作是否真的完成。⇒ `delivery` 只能由**机器检查**给出，
 *   且检查不通过时一律 `failed`（带缺项），绝不因「子代理停了」推断通过。
 * - `stopReason` **缺失**（旧记录 / 载荷未提供）⇒ `indeterminate`，**不猜**成任何一边。
 *
 * ## 与 g-682 / 状态机的关系
 *
 * 本模块**不**新增目标状态，也**不**放宽任何迁移：它只投影「这个 attempt 现在处在哪一层」，
 * 并把「能否进入待审」表达为 {@link LifecycleState.canEnterReview}（`review` 仍要经既有
 * `attemptIsActive` / 准入 / 人工 gate）。`in_progress` 幂等放行等门禁逻辑一行未改。
 *
 * 依赖方向纪律（与 `domain/evidence.ts`、`domain/collection.ts` 一致）：
 * **零 fs、零抛错、纯函数**，不 import 宿主服务 / Node 内置 / SDK / GUI / 提示词资产。
 */

/** 生命周期层（ASCII 闭集；中文展示名由客户端 i18n 渲染，不在此硬编码）。 */
export const LIFECYCLE_PHASES = [
  "dispatched",
  "running",
  "blocked",
  "turn_end_unresolved",
  "turn_ended",
  "aborted",
  "awaiting_review",
  /**
   * g-693 att-006 P0①：**没有一条可交付事实**（无交付物、无收尾、无阻塞）。
   *
   * 为什么需要一个独立的层：`startAttempt` 之后**什么都没发生**时，上一档落在 `dispatched`
   * （"已派发，尚未观察到启动"）—— 那是**进度描述**，不是拒绝理由。而「实际交付」这一刻
   * 必须能说出「凭什么不许交付」。这个层就是那句话：交付材料一件都没有。
   *
   * 它**只由 `projectLifecycle` 在选择「显式提交意图 vs 实际交付」口径时触达**
   * （见 `core/ops.ts` 的 `projectLifecycleInput`），属正常投影路径，不是门禁自己编的阶段。
   */
  "reviewably_empty",
] as const;
export type LifecyclePhase = (typeof LIFECYCLE_PHASES)[number];

/** 每层的说明（唯一定义点：文档、GUI 提示、测试锚点共用；不参与判定）。 */
export const LIFECYCLE_PHASE_LABELS: Readonly<Record<LifecyclePhase, string>> = Object.freeze({
  dispatched: "已派发（尚未观察到子代理启动）",
  running: "执行中（已观察到启动/活动）",
  blocked: "阻塞（子代理主动报告）",
  turn_end_unresolved: "回合结束原因未采集（结束 ≠ 完成，也不判为异常）",
  turn_ended: "本轮输出已结束（≠ 工作完成）",
  aborted: "执行异常（异常终止，不得呈现为完成/待审）",
  awaiting_review: "待审（交付完整性检查通过）",
  reviewably_empty: "无任何可交付事实（未收尾、无结果 ⇒ 不可交付）",
});

/**
 * 本轮输出结束的判定（判据 1 / 判据 6）。
 *
 * - `completed`：子代理正常结束回合 ⇒ 本轮输出结束（**仍不代表工作完成**）；
 * - `abnormal`：`aborted` / `error` / `max-tokens` / `refusal`，或任何未知非空值
 *   （闭集可合并扩展 ⇒ 未知值按异常处理，**fail-closed 不当作正常结束**）；
 * - `indeterminate`：`stopReason` 缺失（旧记录 / 载荷未提供）⇒ **不猜**。
 */
export const TURN_END_KINDS = ["completed", "abnormal", "indeterminate"] as const;
export type TurnEndKind = (typeof TURN_END_KINDS)[number];

/** 宿主 `subagent/end` 已文档化的 `stopReason` = `completed` 的已知异常值（用于归因文案）。 */
export const HOST_ABNORMAL_STOP_REASONS = ["aborted", "error", "max-tokens", "refusal"] as const;

/**
 * 把宿主 `stopReason` 归到 {@link TurnEndKind}。
 *
 * 语义边界：`completed` **只**表示「本轮回合正常结束」，**不**表示工作完成。
 * 缺失 ⇒ `indeterminate`（不猜）；未知非空值 ⇒ `abnormal`（闭集可扩展，fail-closed）。
 */
export function classifyTurnEnd(stopReason: unknown): TurnEndKind {
  if (stopReason === null || stopReason === undefined) return "indeterminate";
  const s = String(stopReason).trim();
  if (s === "") return "indeterminate";
  return /^completed$/i.test(s) ? "completed" : "abnormal";
}

/* ============================================================================
 * 交付材料完整性检查（判据 3）
 * ========================================================================== */

/**
 * 完整性检查缺项（ASCII 闭集）。三项**必须同时**成立才允许进入待审：
 *
 * | 缺项 | 含义 | 机器判据 |
 * |---|---|---|
 * | `candidate_binding` | 候选绑定正确 | `baseline_commit` 非空且 `candidate_commit` 非空，且候选 ≠ 基线（无改动 ⇒ 没有可交付物）；无法证明 ⇒ 缺 |
 * | `state_transition` | 状态迁移合法 | 由调用方传入的 `transitionLegal`（复用既有状态机判定结果），false ⇒ 缺 |
 * | `delivery_record` | 交付记录完整 | 结果文件存在、非占位、未被截断、非异常来源 |
 *
 * 三项是**独立的**缺项槽位：缺哪项就报哪项，绝不因为其中一项通过就顺带放行另一项。
 */
export const DELIVERY_GAPS = [
  "candidate_binding",
  "state_transition",
  "delivery_record",
] as const;
export type DeliveryGap = (typeof DELIVERY_GAPS)[number];

/** 缺项文案（读取方可见；判据 3 要求「保持原状态**并说明阻塞原因**」）。 */
export const DELIVERY_GAP_LABELS: Readonly<Record<DeliveryGap, string>> = Object.freeze({
  candidate_binding: "候选绑定不成立（基线或候选缺失，或候选与基线相同 ⇒ 没有可交付物）",
  state_transition: "状态迁移不合法（未通过既有状态机判定）",
  delivery_record: "交付记录不完整（结果文件缺失/占位/被截断/来源异常）",
});

/** 完整性检查报告：`ok === (gaps.length === 0)`，两者恒一致。 */
export interface DeliveryCheck {
  ok: boolean;
  gaps: DeliveryGap[];
  /** 逐项归因（人读；与 `gaps` 一一对应，不含猜测）。 */
  reasons: string[];
  /**
   * 未计入缺项、但读取方**必须看见**的说明（目前只有一项：迁移尚未尝试、无从判定）。
   *
   * 为什么要有它：`undefined` 的 `transition_legal` 不算缺项（那是正常中间态），但
   * 「不扣分」不等于「可以静默」——读取方必须知道这一项**没被评估过**，而不是评估通过。
   */
  notes: string[];
}

/** 三项检查的机器输入（全部来自原子真源，**没有**任何自由文本参数）。 */
export interface DeliveryCheckInput {
  baseline_commit: string | null;
  candidate_commit: string | null;
  /**
   * 既有状态机对该次迁移的判定（调用方复用 `assertTransition` 结论）。
   *
   * **三态，不是二态**（g-693 修正：此前调用方硬编码 `true`，等于跳过该项检查）：
   *  - `true`：已通过既有状态机判定；
   *  - `false`：判定失败（迁移不合法）⇒ 计入缺项 `state_transition`；
   *  - **缺失 / `undefined`**：该 attempt **尚未尝试**该迁移，无从判定 ⇒ **不计缺项**，
   *    但结论里会显式声明「尚未迁移，无从判定」（不静默跳过）。
   *
   * 为什么用三态而不是「尚未尝试也填 false」：`false` 的字面语义是「**未通过**判定」，
   * 拿它表达「还没发生的事」就是用错的字段表达不存在的事实，任何读取方都会误认为迁移失败了；
   * 这与 `Collected<T>` 里「未采集 ≠ 空值」是同一条原则 —— 三种状态三种表示。
   */
  transition_legal?: boolean;
  /** 结果文件的三项机器事实（来自 results 文件解析/写入器）。 */
  results_present: boolean;
  results_placeholder: boolean;
  results_truncated: boolean;
  /** 结果来源：`child_error` / `abandon` / `detach` / `history` 等**不是**子代理交付。 */
  results_source: string | null;
  /**
   * 交付模式（g-768）：`"assessment"` 表示**评估型交付**（本轮不要求代码改动，只交评估结论）。
   *
   * 只影响「候选 == 基线」这一条对 `candidate_binding` 的判定：
   *  - `"assessment"` 且基线与候选**都真实采集**（非 null/unknown）且**相同** ⇒ 不记缺项，
   *    改为一条 note（评估型本来就无交付物）；
   *  - 未声明 / 其它任何取值（含未知/非法串）⇒ 逐字沿用原行为（候选==基线仍记缺项，fail-closed）。
   * 任一端**未采集**时即使声明了 assessment 仍记缺项（没采到与「确实没改动」是两回事）。
   */
  delivery_mode?: string | null;
}

/**
 * **交付材料完整性检查**（判据 3 的唯一判定点）。
 *
 * 设计取向：**只有证据充分才放行**。每一项取不到（null / 缺失）都算不成立 ——
 * 「没法证明」与「证明不成立」在这里**同样**导致 `ok:false`，因为前者的后果完全相同：
 * 不能确定交付材料是完整的，就不能进入待审。
 *
 * 纯函数、零抛错：任何脏输入都落进某个 `gap`，绝不 throw。
 */
export function checkDeliveryCompleteness(input: DeliveryCheckInput): DeliveryCheck {
  const gaps: DeliveryGap[] = [];
  const reasons: string[] = [];
  const notes: string[] = [];
  // g-768：只有显式声明 `assessment` 才改变「候选==基线」的口径；未知/非法值一律按未声明处理。
  const assessment = input?.delivery_mode === "assessment";

  // ① 候选绑定正确：两端都是机器采集值，且候选确实比基线新（无改动 ⇒ 无可交付物）。
  const base = norm(input?.baseline_commit);
  const cand = norm(input?.candidate_commit);
  // `unknown` 是 g-690 约定的「未采集」占位，不是提交号。
  const baseReal = base !== null && base !== "unknown";
  const candReal = cand !== null && cand !== "unknown";
  if (!baseReal || !candReal) {
    gaps.push("candidate_binding");
    reasons.push(
      !baseReal && !candReal ? "基线与候选均未采集"
        : !baseReal ? "基线未采集（无法证明候选绑定到正确基线）"
          : "候选未采集（执行树 HEAD 取不到）",
    );
  } else if (sameCommit(base as string, cand as string)) {
    if (assessment) {
      notes.push("交付模式为评估（assessment，无交付物）：候选与基线相同，不要求代码改动");
    } else {
      gaps.push("candidate_binding");
      reasons.push("候选与基线相同（没有可交付的改动）");
    }
  }

  // ② 状态迁移合法：既有状态机的结论，本模块不重新发明一套。
  //
  // 三态（见 {@link DeliveryCheckInput.transition_legal}）：
  //  - `false` ⇒ 判定失败，**计缺项**；
  //  - 缺失/undefined ⇒ 尚未尝试迁移，**不计缺项**，但必须显式声明（不得静默跳过）；
  //  - `true` ⇒ 通过。
  // 这里刻意**不**把缺失折叠成 false：那会让「写入结果文件那一刻还没迁移」这种正常中间态
  // 被读成「迁移不合法」，进而每次写入都显得不完整 —— 那正是「用错的字段表达不存在的事实」。
  if (input?.transition_legal === false) {
    gaps.push("state_transition");
    reasons.push("未通过既有状态机判定（迁移不合法）");
  } else if (input?.transition_legal !== true) {
    // 尚未尝试迁移：不计缺项，但**显式声明**没评估过这一项（不静默跳过）。
    notes.push("状态迁移：尚未尝试迁移，无从判定（本项未评估，不是评估通过）");
  }

  // ③ 交付记录完整：四项机器事实全部要成立。
  const src = norm(input?.results_source);
  const nonDeliverySources = new Set(["child_error", "abandon", "detach", "history"]);
  const deliveryMissing: string[] = [];
  if (input?.results_present !== true) deliveryMissing.push("结果文件不存在");
  if (input?.results_placeholder === true) deliveryMissing.push("结果是占位（无子代理输出）");
  if (input?.results_truncated === true) deliveryMissing.push("结果被截断");
  if (src !== null && nonDeliverySources.has(src)) deliveryMissing.push(`结果来源为 ${src}（不是子代理交付）`);
  if (deliveryMissing.length > 0) {
    gaps.push("delivery_record");
    reasons.push(deliveryMissing.join("；"));
  }

  return { ok: gaps.length === 0, gaps, reasons, notes };
}

/* ============================================================================
 * 生命周期投影（判据 1/2/4/5）
 * ========================================================================== */

/** 一个 attempt 的生命周期观测输入（全部是原子真源的值，不含自由文本）。 */
export interface LifecycleInput {
  /** `attempt.started` 是否已发生（派发）。 */
  dispatched: boolean;
  /** 是否观察到子代理实际启动 / 执行活动（宿主 registry 或结构化状态汇报）。 */
  started: boolean;
  /** 最近一次可观察活动的时间（ISO 8601；取事件流/汇报的真实 ts）。 */
  last_activity_at: string | null;
  /** 子代理**主动报告**的阻塞（结构化 `status_state==="blocked"`，不是文本猜测）。 */
  blocked: boolean;
  /** 宿主 `subagent/end` 的 `stopReason`（null ⇒ 未结束或载荷缺失）。 */
  stop_reason: string | null;
  /** 是否已收到 `subagent/end`（与 `stop_reason` 分开：结束事实 ≠ 结束原因可判定）。 */
  turn_ended_seen: boolean;
  /** 交付完整性检查结论（null ⇒ 尚未检查，等同于未通过）。 */
  delivery: DeliveryCheck | null;
  /**
   * g-693 att-006 P0①：本次判定所处的**口径** —— `true` 表示「实际交付」（此刻盘上的
   * 交付事实必须成立），缺省 `false` 表示「显式提交意图」（只描述进度，不拒绝）。
   *
   * 为什么不用第三个 phase 枚举值表达：`phase` 是**事实层**的投影结果，本身不该带
   * 「这次是谁在问」。口径是调用方的语境，所以它是输入，而不是输出。
   * 缺省 `false` ⇒ 既有读取方（GUI / 结果文件 / 归档）的投影**逐字不变**。
   */
  empty_delivery?: boolean;
  /**
   * g-693 att-008：**归档侧已判定的「交付材料不成立」**（缺项码）。
   *
   * 为什么要有它：`canEnterReview` 字面就是「能不能进 review」，而归档（`attemptArchive`）
   * 在同一个时间点已经能判定「材料不成立」（例如缺必填的结果段）。若这里仍返回 `true`，
   * 对同一个问题就给出相反答案 —— 那正是负责人裁决要消除的双口径。
   *
   * 语义：**只消费，不重算**。值由调用方（`ops`）从 `attemptArchive` 的
   * `blockingDeliveryGaps` 原样传入，本模块不新增任何归档/完整性判定，只把它翻成
   * `canEnterReview=false` + 一条如实的 `summary`。
   *
   * 缺省 `undefined`（零缺项）：既有读取方（GUI / 结果文件 / 归档自身投影）逐字不变；
   * 只有交付门禁（`reviewDeliveryBlock`）与结果写入器传它，二者本来就要查归档。
   */
  archive_blocking_gaps?: readonly string[];
}

/**
 * 生命周期状态：**分层**表达，不压成单一布尔。
 *
 * `phase` 是「现在处于哪一层」；`turn_ended` / `delivery_ok` 是两条**正交**事实，
 * 保留下来让读取方可以独立核验（例如「已结束但交付不全」必须同时看见两个字段）。
 */
export interface LifecycleState {
  phase: LifecyclePhase;
  turn_ended: boolean;
  turn_end: TurnEndKind;
  delivery_ok: boolean;
  /** 完整性缺项（`delivery_ok=false` 时非空；判据 3 要求说明阻塞原因）。 */
  delivery_gaps: DeliveryGap[];
  delivery_reasons: string[];
  /** 未计入缺项但读取方必须看见的说明（见 `DeliveryCheck.notes`）；无则空数组。 */
  delivery_notes: string[];
  last_activity_at: string | null;
  /** 能否进入 `review`（**不是**授权进入：review 仍由既有门禁 + 人工裁决决定）。 */
  canEnterReview: boolean;
  /** 一句话归因（读取方可见；不含猜测）。 */
  summary: string;
}

/**
 * 由原子观测投影生命周期状态（**唯一判定点**）。
 *
 * 优先级（从高到低）：异常终止 > 阻塞 > 结束原因不可判定 > 待审（本轮结束 **且** 结束原因
 * 可判定为正常 **且** 交付完整）> 本轮结束 > 执行中 > 已派发。
 *
 * 为什么异常终止优先于待审：一次 `error` / `aborted` 之后即使结果文件看起来齐全，
 * 也不能声称交付完整 —— 停止运行不是工作完成（判据 2）。
 * 为什么阻塞优先于本轮结束：主动报告阻塞是子代理的**显式声明**，比「回合结束」更强。
 * 为什么「结束原因不可判定」高于待审：`indeterminate` 意味着宿主没能说清这回合是正常收尾
 * 还是被打断，把它当可放行就是乐观推断（判据 6）。交付完整也不足以替代这个缺失的事实，
 * 因此停在 {@link LIFECYCLE_PHASES} 的 `turn_end_unresolved`，等显式提交或补齐 `stop_reason`。
 * 为什么「本轮结束」是待审的必要条件：仍在执行中的 attempt 可能已有「看起来齐全」的检查输入，
 * 把它提前抬到待审就是乐观推断（判据 6）。
 *
 * 纯函数、零抛错（脏输入 ⇒ 退到能证明的最弱层，绝不乐观）。
 */
export function projectLifecycle(input: LifecycleInput): LifecycleState {
  const turnEnd = input?.turn_ended_seen === true
    ? classifyTurnEnd(input?.stop_reason)
    : "indeterminate";
  const turnEnded = input?.turn_ended_seen === true || turnEnd !== "indeterminate";
  const delivery = input?.delivery ?? null;
  const deliveryOk = delivery?.ok === true;
  const gaps = delivery?.gaps ? [...delivery.gaps] : [];
  const reasons = delivery?.reasons ? [...delivery.reasons] : [];
  const notes = delivery?.notes ? [...delivery.notes] : [];
  const lastActivity = norm(input?.last_activity_at);

  const base: Omit<LifecycleState, "phase" | "canEnterReview" | "summary"> = {
    turn_ended: turnEnded,
    turn_end: turnEnd === "indeterminate" && turnEnded ? "indeterminate" : turnEnd,
    delivery_ok: deliveryOk,
    delivery_gaps: gaps,
    delivery_reasons: reasons,
    delivery_notes: notes,
    last_activity_at: lastActivity,
  };

  let phase: LifecyclePhase;
  let summary: string;

  if (turnEnded && turnEnd === "abnormal") {
    phase = "aborted";
    summary = `执行异常（stop_reason=${norm(input?.stop_reason) ?? "unknown"}）：不得呈现为完成或待审`;
  } else if (input?.blocked === true) {
    phase = "blocked";
    summary = "子代理主动报告阻塞";
  } else if (turnEnded && turnEnd === "indeterminate") {
    // 回合已结束但**结束原因未采集**：宿主不可区分「正常收尾」与「中断」，本模块不猜成任何一边。
    // 安全方向是**不放行**：把不可判定当成可放行，正是判据 6 与 roadmap 明令禁止的乐观推断
    // （「若宿主无法可靠区分完成与中断，则继续保留显式提交动作，不做乐观推断」）。
    // 因此即使交付检查通过也停在不可判定层，等显式提交（manual）或结束原因补齐。
    phase = "turn_end_unresolved";
    summary = "回合结束原因未采集（indeterminate）⇒ 不放行：请显式提交或补齐 stop_reason";
  } else if (deliveryOk && turnEnded && (input?.archive_blocking_gaps?.length ?? 0) === 0) {
    // 待审要求**三个条件同时**成立：本轮已结束 **且** 结束原因可判定为正常 **且** 交付完整性通过。
    // 为什么不能只看 deliveryOk：仍在执行中的 attempt 也可能有「看起来齐全」的检查输入
    // （例如中途落过一版结果），把它提前抬到待审就是判据 6 禁止的乐观推断。
    //
    // g-693 att-008：另需**归档侧也不反对**（`archive_blocking_gaps` 为空）。归档与生命周期
    // 对「材料成不成立」必须给同一个答案；归档已判不成立时不许在这里放进 awaiting_review。
    phase = "awaiting_review";
    summary = "本轮输出已结束且交付材料完整性检查通过 ⇒ 可进入待审流程";
  } else if (turnEnded && deliveryOk && (input?.archive_blocking_gaps?.length ?? 0) > 0) {
    // 生命周期侧那 6 项都过了，但归档侧点名了必填材料缺口（例如缺必填的结果段）——
    // 停在 `turn_ended`：本轮确实结束了，但材料不成立，不能说「可进入待审」。
    phase = "turn_ended";
    summary = `本轮输出已结束，但归档判定交付材料不成立：${[...(input?.archive_blocking_gaps ?? [])].join(" / ")}`;
  } else if (turnEnded) {
    // 本轮结束但交付未通过：**停在 turn_ended**，不前进（判据 1/3）。
    phase = "turn_ended";
    summary = gaps.length > 0
      ? `本轮输出已结束，但交付完整性未通过：${reasons.join("；")}`
      : "本轮输出已结束（交付完整性尚未检查）⇒ 不是工作完成";
  } else if (input?.empty_delivery === true && !turnEnded && !deliveryOk) {
    // g-693 att-006 P0①：**实际交付**口径下「一条可交付事实都没有」⇒ 不可交付。
    //
    // 位置必须在 `started` **之前**：`startAttempt` 之后 `started` 会是 true，落到
    // `running`（"执行中"）—— 那是**进度描述**，不是拒绝理由，`canEnterReview` 也仍是 false，
    // 门禁就没有一句能说清的拒绝。放在这里，`canEnterReview` 同样为 false，但 phase/summary
    // 直接说出「没有任何可交付事实」—— 同一判定、可审计的理由。
    //
    // **`!deliveryOk` 不可省略**（att-006 返工，实测 g-436）：`delivery.ok === true` 表示
    // 「交付材料完整性检查通过」——那本身就是**有交付事实**的确凿证据（基线/候选/结果俱在）。
    // 没有 `subagent/end` 收尾事件不等于「没有交付物」（主管自做、manual 落盘都是这样）。
    // 少了这一条，一份材料齐全的真实交付会被判成「没有任何可交付事实」而拒绝 —— 灾难性误伤。
    //
    // 只有「实际交付」口径才走这里（`empty_delivery` 由调用方按事件类型置位）；
    // 进度投影口径（GUI / 结果文件 / 归档）标志为 false ⇒ 既有行为逐字不变。
    phase = "reviewably_empty";
    summary = "没有任何可交付事实（未收尾、无结果、无阻塞）⇒ 不可交付，请先完成收尾或显式授权";
  } else if (input?.started === true) {
    phase = "running";
    summary = "执行中";
  } else if (input?.dispatched === true) {
    phase = "dispatched";
    summary = "已派发（尚未观察到启动）";
  } else {
    // 什么都没观察到：不猜成任何进行中的层。
    // （`empty_delivery` 已在上面那一支处理，到这里它必然为假 ⇒ phase 只能是 dispatched。）
    phase = "dispatched";
    summary = "无任何可观察事实（按已派发处理，不做乐观推断）";
  }

  // 进待审的条件与 phase 判定**同源**：phase 落在 `awaiting_review` 才算可以推进；
  // 即「本轮已结束 + 结束原因可判定为正常 + 交付完整性通过」三者缺一即 false。
  // 因此 `aborted`（异常）与 `turn_end_unresolved`（不可判定）天然为 false，
  // 「仍在执行」也不许因为检查输入看着齐备就当已结束。
  const canEnterReview = phase === "awaiting_review";

  return { ...base, phase, canEnterReview, summary };
}

/**
 * 长时间无活动是否应当改判（判据 4）。
 *
 * **恒返回 false**，这是有意为之的判定结果，不是「没实现」：
 *
 * - roadmap 生命周期表里没有任何一行把「静默」映射成异常或完成；「获得可观察执行活动 ⇒
 *   更新最近活动」**只更新时间戳**，不改变分层。
 * - 「多久算久」取决于目标预算与任务性质（一个 `pnpm build` 可能十分钟没有任何事件），
 *   一刀切阈值会把正常的长构建误判成卡死 —— 那正是判据 4 明令禁止的。
 * - 真正的卡死处置属于**关照巡检**（`core/care.ts` 的 no-progress 分类 + 人工升级），
 *   它有服务端下发的 inspection id 与人工锁，不是本模块能独自决定的。
 *
 * 因此本模块只**如实报告** `last_activity_at` 与 `silentMs`，把「是否升级」留给读取方。
 */
export function shouldReclassifyOnSilence(_silentMs: number | null): boolean {
  return false;
}

/**
 * 静默时长（毫秒）——**纯观测**，不参与任何判定。
 *
 * `now` 与 `last` 任一不可解析 ⇒ `null`（未采集，不当作 0）。
 */
export function silentForMs(lastActivityAt: string | null, now: string | number | Date): number | null {
  const last = Date.parse(String(lastActivityAt ?? ""));
  if (!Number.isFinite(last)) return null;
  const at = now instanceof Date ? now.getTime() : typeof now === "number" ? now : Date.parse(String(now ?? ""));
  if (!Number.isFinite(at)) return null;
  return Math.max(0, at - last);
}

/**
 * 渲染成结果文件里的机读段（`<!-- dsh-graph:lifecycle:begin/end -->`）。
 *
 * 与 g-690 证据段、g-692 报文段同一手法：**独立段落、正文逐字不动**，旧文件无此段
 * ⇒ 解析返回 `present:false`，调用方保持既有行为（零迁移）。
 */
export const LIFECYCLE_BLOCK_BEGIN = "<!-- dsh-graph:lifecycle:begin -->";
export const LIFECYCLE_BLOCK_END = "<!-- dsh-graph:lifecycle:end -->";
export const LIFECYCLE_BLOCK_TITLE = "## 执行生命周期";

export function renderLifecycleBlock(state: LifecycleState): string {
  const lines = [
    LIFECYCLE_BLOCK_BEGIN,
    LIFECYCLE_BLOCK_TITLE,
    "",
    `- phase: ${state.phase}`,
    `- turn_ended: ${state.turn_ended}`,
    `- turn_end: ${state.turn_end}`,
    `- delivery_ok: ${state.delivery_ok}`,
    `- delivery_gaps: ${state.delivery_gaps.length > 0 ? state.delivery_gaps.join(",") : "-"}`,
    `- delivery_notes: ${(state.delivery_notes ?? []).length > 0 ? state.delivery_notes.map(oneLine).join(" | ") : "-"}`,
    `- can_enter_review: ${state.canEnterReview}`,
    `- last_activity_at: ${state.last_activity_at ?? "not_collected"}`,
    `- summary: ${oneLine(state.summary)}`,
    LIFECYCLE_BLOCK_END,
  ];
  return lines.join("\n");
}

/** 解析结果：`present:false` ⇒ 旧文件（无生命周期段），调用方保持既有行为。 */
export interface LifecycleParseResult {
  present: boolean;
  state: LifecycleState | null;
  problems: string[];
}

/** 解析生命周期段（**永不抛错**；语法问题进 `problems`）。 */
export function parseLifecycleBlock(text: string): LifecycleParseResult {
  const raw = String(text ?? "");
  const begin = raw.indexOf(LIFECYCLE_BLOCK_BEGIN);
  if (begin === -1) return { present: false, state: null, problems: [] };
  const end = raw.indexOf(LIFECYCLE_BLOCK_END, begin + LIFECYCLE_BLOCK_BEGIN.length);
  if (end === -1) return { present: false, state: null, problems: ["生命周期段缺少结束标记"] };
  const body = raw.slice(begin + LIFECYCLE_BLOCK_BEGIN.length, end);
  const problems: string[] = [];
  const fields = new Map<string, string>();
  for (const line of body.split("\n")) {
    const m = /^-\s*([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    fields.set(m[1], m[2].trim());
  }
  const phaseRaw = fields.get("phase") ?? "";
  const phase = (LIFECYCLE_PHASES as readonly string[]).includes(phaseRaw) ? phaseRaw as LifecyclePhase : null;
  if (!phase) problems.push(`phase 取值非法：${phaseRaw || "(空)"}`);
  const turnEndRaw = fields.get("turn_end") ?? "";
  const turnEnd = (TURN_END_KINDS as readonly string[]).includes(turnEndRaw) ? turnEndRaw as TurnEndKind : "indeterminate";
  const gapsRaw = fields.get("delivery_gaps") ?? "-";
  const gaps = gapsRaw === "-" ? [] : gapsRaw.split(",").map((s) => s.trim()).filter((s) => (DELIVERY_GAPS as readonly string[]).includes(s)) as DeliveryGap[];
  const lastRaw = fields.get("last_activity_at") ?? "not_collected";
  // `delivery_notes` 为 g-693 追加字段：旧文件没有该行 ⇒ 空数组（零迁移，不是解析失败）。
  const notesRaw = fields.get("delivery_notes") ?? "-";
  const notes = notesRaw === "-" ? [] : notesRaw.split(" | ").map((s) => s.trim()).filter(Boolean);
  return {
    present: true,
    state: {
      phase: phase ?? "dispatched",
      turn_ended: fields.get("turn_ended") === "true",
      turn_end: turnEnd,
      delivery_ok: fields.get("delivery_ok") === "true",
      delivery_gaps: gaps,
      delivery_reasons: [],
      delivery_notes: notes,
      last_activity_at: lastRaw === "not_collected" ? null : lastRaw,
      canEnterReview: fields.get("can_enter_review") === "true",
      summary: fields.get("summary") ?? "",
    },
    problems,
  };
}

/* ============================================================================
 * 内部工具
 * ========================================================================== */

function norm(v: unknown): string | null {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s === "" ? null : s;
}

/** 提交号等价比较：容忍短 SHA 前缀与大小写（两端都是机器值，不猜内容）。 */
function sameCommit(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (x === y) return true;
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
}

function oneLine(s: unknown): string {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}
