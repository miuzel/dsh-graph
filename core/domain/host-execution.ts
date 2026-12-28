/**
 * g-751（G-14）：**宿主执行事实**的纯派生投影。
 *
 * 目标工作流状态（`goal.md` 的 `status`）由模型/负责人写入，回答「目标处于哪一步」；
 * 它不是宿主执行器是否仍在运行的证据。本模块只做一件事：把**既有事实**——已派发的
 * attempt 绑定（`attempt` / `child_id` / `parent_session_id`）与既有三概念观测
 * （`AttemptObservation` 的 Activity / Health，见 observation.ts）——投影成一条独立的
 * 「宿主执行事实」，供看板与裁决中心分开展示。
 *
 * ## 硬边界
 *
 * - **不新增真源、不新增状态判定**：不读事件流、不重新解释 `turn/end`；只消费既有
 *   `AttemptObservation`（其口径已经由 `attemptActivityFacts` / `deriveTurnEnd` 唯一推导）。
 * - **只读、确定性、零副作用**：纯函数，无 fs、无时钟、无抛错。
 * - **不把等待/静默/空闲判成 blocked**：`waiting` 是独立状态，`needs_check` 只表示
 *   「工作流状态声称在执行，但宿主执行事实无法确认」，绝不冒充 `blocked`。
 * - **未知不冒充正常**：事实不足 ⇒ `unknown`（或 in_progress 无执行者 ⇒ `no_running_executor`）。
 */
import type { AttemptObservation, ObservationEvidence } from "./observation.ts";

/** 宿主执行事实取值闭集（ASCII，供机读）。 */
export const HOST_EXECUTION_STATES = [
  "running",
  "waiting",
  "exited",
  "host_error_exit",
  "no_running_executor",
  "unknown",
  "not_applicable",
] as const;
export type HostExecutionState = (typeof HOST_EXECUTION_STATES)[number];

export const HOST_EXECUTION_LABELS: Readonly<Record<HostExecutionState, string>> = Object.freeze({
  running: "执行子代理运行中",
  waiting: "等待中（不判为阻塞）",
  exited: "执行子代理已退出",
  host_error_exit: "宿主错误退出",
  no_running_executor: "无运行执行者",
  unknown: "执行状态未知（待核对）",
  not_applicable: "不适用（未进入执行）",
});

/** 与工作流状态分开下发的宿主执行事实（不合并进 goal.status）。 */
export interface HostExecutionFacts {
  state: HostExecutionState;
  label: string;
  summary: string;
  /**
   * 是否需要负责人/主管核对：仅当工作流状态声称正在执行（`in_progress`），而宿主执行事实
   * 不能确认有运行中的执行者（已退出 / 错误退出 / 无执行者 / 未知）时为 true。
   * 注意：这不是 `blocked`，也不触发任何自动状态修改或唤醒。
   */
  needs_check: boolean;
  /** 工作流状态（原样引用，便于读取方对照两套事实）。 */
  workflow_status: string;
  attempt: string | null;
  child_id: string | null;
  parent_session_id: string | null;
  /** 最近一条既有事实的时间戳（来自观测证据的 `at`；没有则 null）。 */
  last_activity_at: string | null;
  /** 支撑本结论的既有事实来源（永不为空；直接复用观测证据来源）。 */
  evidence: ObservationEvidence[];
}

export interface HostExecutionInput {
  workflow_status: string;
  attempt?: string | null;
  child_id?: string | null;
  parent_session_id?: string | null;
  /** 已派发 attempt 的既有三概念观测；未派发/不可读为 null。 */
  observation?: AttemptObservation | null;
  /** attempt 的 started_at（仅用于证据时间戳；缺省 null）。 */
  started_at?: string | null;
}

const ACTIVE_WORKFLOW_STATUSES = new Set(["in_progress"]);

function textOrNull(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}

function latestAt(ex: ObservationEvidence[]): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const e of ex) {
    const at = textOrNull(e?.at);
    if (!at) continue;
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) continue;
    if (ms > bestMs) {
      bestMs = ms;
      best = at;
    }
  }
  return best;
}

/**
 * 既有事实 ⇒ 宿主执行事实（纯派生）。
 *
 * 判定顺序（不新增第二套活动判定，只读 observation 的既有取值）：
 *  1. 本轮已结束且异常收尾（activity=ended, health=needs_attention）⇒ `host_error_exit`；
 *  2. 本轮已结束（其余 health）⇒ `exited`（health=unknown 时摘要注明结束原因未知，待核对）；
 *  3. 工作流 in_progress 但没有任何执行子代理绑定（child_id 为空）⇒ `no_running_executor`；
 *  4. 有真实活动/等待事实且有 child ⇒ `running` / `waiting`（健康等待不判阻塞）；
 *  5. 有 attempt 但活动事实不足 ⇒ `unknown`；无 attempt 且非执行态 ⇒ `not_applicable`。
 */
export function deriveHostExecutionFacts(input: HostExecutionInput): HostExecutionFacts {
  const status = textOrNull(input?.workflow_status) ?? "unknown";
  const attempt = textOrNull(input?.attempt);
  const childId = textOrNull(input?.child_id);
  const parentSessionId = textOrNull(input?.parent_session_id);
  const startedAt = textOrNull(input?.started_at);
  const obs = input?.observation && typeof input.observation === "object" ? input.observation : null;
  const activity = obs?.activity?.kind ?? null;
  const health = obs?.health?.kind ?? null;
  const claimedActive = ACTIVE_WORKFLOW_STATUSES.has(status);

  let state: HostExecutionState;
  let summary: string;

  if (activity === "ended") {
    if (health === "needs_attention") {
      state = "host_error_exit";
      summary = "宿主报告本轮异常退出（执行子代理已结束），需要核对";
    } else if (health === "unknown") {
      state = "exited";
      summary = "执行子代理已退出；结束原因未采集，无法确认是否正常（待核对）";
    } else {
      state = "exited";
      summary = "执行子代理已退出（本轮已结束）";
    }
  } else if (!childId && claimedActive) {
    state = "no_running_executor";
    summary = "目标仍为 in_progress，但没有绑定的执行子代理在运行（待核对，不判为 blocked）";
  } else if (activity === "active" && childId) {
    state = "running";
    summary = "执行子代理运行中（有近期活动事实）";
  } else if (activity === "waiting" && childId) {
    state = "waiting";
    summary = "等待执行子代理/长任务（空闲、等待或无新活动不等于 blocked）";
  } else if (activity === "none" || activity === null) {
    if (attempt) {
      state = "unknown";
      summary = "已有 attempt 但缺少可核对的宿主活动事实，无法判断执行子代理是否仍在运行（待核对，不冒充正常）";
    } else if (claimedActive) {
      state = "no_running_executor";
      summary = "目标仍为 in_progress，但没有已派发的执行子代理（待核对，不判为 blocked）";
    } else {
      state = "not_applicable";
      summary = "目标未进入执行，无宿主执行事实";
    }
  } else if (claimedActive) {
    state = "unknown";
    summary = "执行事实不足，无法判断执行子代理是否仍在运行（待核对，不冒充正常）";
  } else {
    state = "not_applicable";
    summary = "目标未处于执行态，无运行中的执行者";
  }

  const needsCheck = claimedActive
    && state !== "running"
    && state !== "waiting"
    && state !== "not_applicable";

  // 证据：直接复用既有观测证据（活动/健康），再补上绑定事实；永不为空。
  const evidence: ObservationEvidence[] = [];
  const push = (e: ObservationEvidence | null | undefined) => {
    if (!e || typeof e.source !== "string" || !e.source) return;
    if (evidence.some((x) => x.source === e.source && x.value === e.value && (x.at ?? null) === (e.at ?? null))) return;
    evidence.push(e);
  };
  if (obs) {
    for (const e of obs.activity?.evidence ?? []) push(e);
    for (const e of obs.health?.evidence ?? []) push(e);
  }
  if (childId) {
    push({ source: "field:attempt.md#child_id", value: childId, at: startedAt });
  } else {
    push({ source: "field:attempt.md#child_id", value: "none", at: startedAt });
  }
  push({ source: "field:goal.md#status", value: status });
  if (attempt) push({ source: "field:attempt.md#id", value: attempt });

  return {
    state,
    label: HOST_EXECUTION_LABELS[state],
    summary,
    needs_check: needsCheck,
    workflow_status: status,
    attempt,
    child_id: childId,
    parent_session_id: parentSessionId,
    last_activity_at: latestAt(evidence),
    evidence: evidence.slice(0, 6),
  };
}
