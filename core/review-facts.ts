/**
 * g-699 att-002：**可审事实**（只读派生，单一真源）。
 *
 * 背景：`status === "review"` 只表示目标处于待审列，不代表这一份交付**现在可审**。
 * 同一份「可审」口径已经存在于 `resolveAccept` 的交付门禁（`reviewDeliveryBlock(..., "deliver")`）：
 * 它读 `currentAttemptOf` → `attemptArchive`（`blockingDeliveryGaps`）→ `attemptLifecycle`
 * （`forDelivery: true`，并喂入归档阻断缺项）。本模块**不另造定义**，直接消费同三个真源，
 * 让 `delta` / `decisions` 与门禁对同一事实给出同一结论：
 *
 *   reviewable = 归档无交付阻断缺项 && lifecycle.canEnterReview
 *
 * 因此：
 *  - 当前 attempt 无收尾（running / dispatched）⇒ 不可审；
 *  - 当前 attempt 异常收尾（aborted）或被子代理报告阻塞（blocked）⇒ 不可审；
 *  - 当前轮（最近一次 `attempt.execution_opened`）未收尾，即使旧轮已正常 review ⇒ 不可审；
 *  - 真正通过交付完整性且已正常收尾（awaiting_review）⇒ 可审。
 *
 * ## 当前 attempt 口径（三个字段不要混用）
 *
 * - 本模块使用 `currentAttemptOf(root, goalId)` —— 与交付门禁**同一函数**：按 attempt 目录名
 *   最新序号（`att-NNN`）取当前 attempt，不论是否已收尾。
 * - `BoardGoal.observation?.attempt` 是看板展示投影（取有 `attempt.md` 的最新 attempt）；
 *   `BoardGoal.attempt_binding?.attempt` 取最新未 detach 且绑定 child 的 attempt（供 UI 定位）。
 *   二者在「最新 attempt 已 detach / 缺 attempt.md」时可能与门禁口径不同；可审判定只认
 *   `currentAttemptOf`，避免出现「展示说可审、门禁不可审」的第二套结论。
 *
 * ## 无 attempt 的边界
 *
 * 纯状态准备/存量目标没有 attempt：`resolveAccept` 的交付门禁在 `currentAttemptOf` 为 null 时
 * 不进入 `reviewDeliveryBlock`（没有 attempt 可判），因此本模块按**可审**返回
 * （`reason: "no_attempt"`），不凭「没有 attempt」另造一个门禁。
 *
 * 只读、零写盘、确定性；读盘失败 fail-closed（`reviewable: false`）。
 */
import {
  attemptArchive,
  attemptLifecycle,
  currentAttemptOf,
} from "./ops.ts";
import { blockingDeliveryGaps, type ArchiveState } from "./domain/archive.ts";
import type { DeliveryGap, LifecyclePhase, TurnEndKind } from "./domain/lifecycle.ts";

export type ReviewFactReason =
  | "reviewable"
  | "no_attempt"
  | "archive_blocking_gaps"
  | "lifecycle_not_reviewable"
  | "facts_unavailable";

export interface ReviewFacts {
  goal: string;
  /** 当前 attempt（与交付门禁同一 `currentAttemptOf` 口径）；无 attempt 为 null。 */
  attempt: string | null;
  /** 该 review 目标现在是否可审（与 `resolveAccept` 交付门禁同口径）。 */
  reviewable: boolean;
  reason: ReviewFactReason;
  lifecycle_phase: LifecyclePhase | null;
  lifecycle_turn_end: TurnEndKind | null;
  lifecycle_can_enter_review: boolean | null;
  lifecycle_summary: string | null;
  archive_state: ArchiveState | null;
  archive_summary: string | null;
  /** 归档侧「交付材料不成立」缺项（`blockingDeliveryGaps` 原样，不是全量 archive.gaps）。 */
  archive_blocking_gaps: Array<{ code: string; detail: string }>;
  delivery_gaps: DeliveryGap[];
  /** 一句话人读结论（含 lifecycle phase / archive state 与为何不可审）。 */
  summary: string;
}

function unavailable(goal: string, attempt: string | null, summary: string): ReviewFacts {
  return {
    goal,
    attempt,
    reviewable: false,
    reason: "facts_unavailable",
    lifecycle_phase: null,
    lifecycle_turn_end: null,
    lifecycle_can_enter_review: null,
    lifecycle_summary: null,
    archive_state: null,
    archive_summary: null,
    archive_blocking_gaps: [],
    delivery_gaps: [],
    summary,
  };
}

/**
 * 读取一个 review 目标的**可审事实**（只读、零写盘、确定性）。
 * 与 `reviewDeliveryBlock(..., "deliver")` 消费同一组真源、同一判据。
 */
export function goalReviewFacts(root: string, goalId: string): ReviewFacts {
  let attempt: string | null = null;
  try {
    attempt = currentAttemptOf(root, goalId);
  } catch (e) {
    return unavailable(goalId, null, `无法读取当前 attempt（fail-closed）：${String((e as any)?.message ?? e)}`);
  }
  if (!attempt) {
    return {
      goal: goalId,
      attempt: null,
      reviewable: true,
      reason: "no_attempt",
      lifecycle_phase: null,
      lifecycle_turn_end: null,
      lifecycle_can_enter_review: null,
      lifecycle_summary: null,
      archive_state: null,
      archive_summary: null,
      archive_blocking_gaps: [],
      delivery_gaps: [],
      summary: "无当前 attempt（交付门禁无 attempt 可判，按同口径可审）",
    };
  }
  try {
    // 与交付门禁同一读法：归档先判「材料是否成立」，生命周期消费同一份阻断缺项。
    const archive = attemptArchive(root, goalId, attempt, { transitionLegal: true });
    const blocking = blockingDeliveryGaps(archive).map((g) => ({ code: g.code, detail: g.detail }));
    // 不传 `forDelivery: true`：它只把「没有任何交付事实」时的 phase 标签从 running/dispatched
    // 改写为 reviewably_empty，**不改变** `canEnterReview`（两者恒为 false）；默认口径保留
    // 与负责人/读取方看到的 `attemptLifecycle` phase 一致（running / aborted / running / awaiting_review）。
    // 可审布尔仍与交付门禁完全同式：归档无交付阻断缺项 && lifecycle.canEnterReview。
    const state = attemptLifecycle(root, goalId, attempt, {
      transitionLegal: true,
      archiveBlockingGaps: blocking.map((g) => g.code),
    });
    const reviewable = blocking.length === 0 && state.canEnterReview;
    const reason: ReviewFactReason = blocking.length > 0
      ? "archive_blocking_gaps"
      : state.canEnterReview
        ? "reviewable"
        : "lifecycle_not_reviewable";
    const summary = reviewable
      ? `可审（lifecycle=${state.phase}，archive=${archive.state}，无交付阻断缺项）`
      : blocking.length > 0
        ? `不可审：归档阻断缺项 ${blocking.map((g) => g.code).join(",")}（lifecycle=${state.phase}，archive=${archive.state}；${state.summary}）`
        : `不可审：lifecycle=${state.phase}（${state.summary}；archive=${archive.state}）`;
    return {
      goal: goalId,
      attempt,
      reviewable,
      reason,
      lifecycle_phase: state.phase,
      lifecycle_turn_end: state.turn_end,
      lifecycle_can_enter_review: state.canEnterReview,
      lifecycle_summary: state.summary,
      archive_state: archive.state,
      archive_summary: archive.summary,
      archive_blocking_gaps: blocking,
      delivery_gaps: [...state.delivery_gaps],
      summary,
    };
  } catch (e) {
    return unavailable(goalId, attempt, `无法完成可审事实判定（fail-closed）：${String((e as any)?.message ?? e)}`);
  }
}
