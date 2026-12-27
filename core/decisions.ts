/**
 * g-700（v1.6.0-D）：统一用户决策中心 —— 把**需要用户授权/裁决**的事项集中成一个队列。
 *
 * 架构边界（硬约束）：
 * 1. **只读投影、单一派生源**：本模块只读（零写盘、零事件、不落新文件）；队列完全由既有真源
 *    （看板状态 `goal.md` + `events.jsonl` + care_state 快照）派生，不是新状态机，不另存待办清单。
 *    刷新即重算：未处理项自然保留，已处理项随状态/裁决记录自然消失。
 * 2. **人工 gate 不降级**：队列项只给出「指向既有正式工具」的选项（`graph_resolve_accept` /
 *    `graph_transition` / `graph_postpone_goal` / `graph_message_subagent` /
 *    `graph_abandon_attempt`），**本模块绝不执行任何动作**，没有「一键裁决」；机器证据不能替
 *    用户做决定（评审 PASS 不等于负责人授权交付），处理仍走既有门禁与留痕。
 * 3. **不打断普通活动**：只有必须由人裁决/授权的事项进入队列：
 *      · `goal_acceptance`  —— 目标处于 review，等待负责人验收裁决（accept / object）
 *      · `review_objection` —— 目标处于 review 且最近决定流事件是未决 `review.objected`
 *      · `execution_blocked` —— 目标处于 blocked（含阻塞原因与原状态）
 *      · `care_escalation`  —— 最新 care_state 快照里 `humanLocked=true` 的关照任务
 *    in_progress 的正常执行、状态汇报、进展/观测、等待中的关照巡检、draft/planning/collecting/
 *    ready/delivered 等**一律不进入**队列（不产生需要用户回应的条目）。
 *    范围变更/建议等若没有可核对的「未决决定」事实，不凭空从文本推断（宁缺勿造）。
 * 4. **同一事项不重复堆积**：同 `goal + kind` 只有一条（care 同目标多个锁定任务合并为一条，
 *    选项按 child/attempt 展开）；条目带稳定 `id` 与排序编号 `seq`。
 * 5. **确定性**：输出不含 wall clock；同一状态重复调用逐字段相同。取证引用事件下标
 *    （`readEvents(root)` 的下标，同 `core/delta.ts` 口径），可回到事件流逐条核对。
 */
import { readEvents, readEventsSkipped, type GraphEvent } from "./events.ts";
import { latestCareStateView } from "./care-store.ts";
import { STATUSES } from "./machine.ts";
import { boardProjection, currentAttemptOf, type BoardGoal, type HostExecutionFacts } from "./ops.ts";
import { goalReviewFacts } from "./review-facts.ts";
import type { ObservationEvidence } from "./domain/observation.ts";

export const DECISION_CENTER_VERSION = 1;

/** 需要用户裁决的事项类型（闭集；顺序即 `by_kind` 键序）。 */
export const DECISION_KINDS = [
  "review_objection",
  "goal_acceptance",
  "execution_blocked",
  "care_escalation",
] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

export const DECISION_KIND_LABELS: Record<DecisionKind, { zh: string; en: string }> = Object.freeze({
  review_objection: { zh: "评审异议", en: "Review objection" },
  goal_acceptance: { zh: "目标验收", en: "Goal acceptance" },
  execution_blocked: { zh: "执行阻塞", en: "Execution blocked" },
  care_escalation: { zh: "关照升级", en: "Care escalation" },
});

/** 排序优先级：越靠前越先处理（文档口径，稳定排序；同级按 goal id 升序）。 */
export const DECISION_KIND_PRIORITY: Record<DecisionKind, number> = Object.freeze({
  review_objection: 0,
  goal_acceptance: 1,
  execution_blocked: 2,
  care_escalation: 3,
});

export interface DecisionEvidenceRef {
  /** 在 `readEvents(root)` 解析结果中的 0 基下标（确定性定位）。 */
  index: number;
  ts: string;
  actor: string;
  event: string;
  goal: string | null;
  /** 仅保留 details 的原始标量字段（有界、可核对；完整事件在 events.jsonl 对应位置）。 */
  details: Record<string, string | number | boolean | null>;
}

/** 一个可选项/动作：**只指向既有正式工具**，由人显式确认后执行；队列自身绝不自动执行。 */
export interface DecisionOption {
  id: string;
  label: string;
  label_en: string;
  /** 既有正式工具名（必须是当前注册工具面里的真实工具）。 */
  tool: string;
  /** 已知参数（调用时再按人裁决结果补 `needs` 里列出的输入）。 */
  args: Record<string, unknown>;
  /** 仍需调用方显式提供的参数名（例如 objection / reason / message）。 */
  needs: string[];
  /** 该动作必须由人显式确认；本队列只声明，不代执行。 */
  requires_human: true;
  note?: string;
}

export interface DecisionItem {
  /** 队列内稳定编号（1 基，按优先级 + goal id 排序后连续）。 */
  seq: number;
  /** 稳定身份：`<goal>:<kind>`（同 goal+kind 只有一条未决项）。 */
  id: string;
  kind: DecisionKind;
  kind_label_zh: string;
  kind_label_en: string;
  goal: string;
  title: string;
  /** 一句人读原因/依据。 */
  reason: string;
  /** 机器可核对的依据事实（当前状态 + 关键事件来源）。 */
  basis: Record<string, unknown>;
  /** 可追溯的事件引用（可回到 events.jsonl 对应下标核对）。 */
  evidence: DecisionEvidenceRef[];
  /** 可选项/动作（全部指向既有正式工具；点击/调用仍需人裁决并经既有门禁）。 */
  options: DecisionOption[];
}

export interface DecisionWarning {
  code: string;
  message: string;
  [k: string]: string | number | boolean | null;
}

export interface DecisionQueueResult {
  ok: true;
  kind: "decision_center";
  version: number;
  count: number;
  empty: boolean;
  items: DecisionItem[];
  by_kind: Record<DecisionKind, number>;
  /** 其余在看板上、但无需用户裁决的目标计数（不逐条列出，避免普通活动打断用户）。 */
  normal: { goals: number };
  /**
   * g-751（G-14）：**只读的宿主执行异常/待核对候选**（`source: system-observed`）。
   * 仅收录工作流状态仍为 in_progress、但宿主执行事实无法确认有运行中执行者的目标：
   * 执行子代理已退出 / 宿主错误退出 / 无运行执行者 / 活动未知。
   * 它们不是 blocked、不是用户裁决项（不进 items、不提供动作、不自动写状态）；
   * 等待子代理 / idle / 长时间无事件不在此列。
   */
  execution_alerts: ExecutionAlert[];
  /**
   * g-751（G-14）：**陈旧 review**（目标位于已发布版本的 review 状态）不混入当前版本裁决队列；
   * 只在此处以只读引用列出并标注，既有 review 记录与 delivered 人工 gate 语义不变。
   */
  stale_reviews: StaleReviewRef[];
  warnings: DecisionWarning[];
}

/** 只读的宿主执行异常/待核对候选（系统观测，不是模型写的 blocked）。 */
export interface ExecutionAlert {
  goal: string;
  title: string;
  source: "system-observed";
  state: HostExecutionFacts["state"];
  label: string;
  summary: string;
  workflow_status: string;
  needs_check: true;
  attempt: string | null;
  child_id: string | null;
  parent_session_id: string | null;
  last_activity_at: string | null;
  evidence: ObservationEvidence[];
}

/** 陈旧 review 的只读引用（按版本标注，不删除既有 review 记录）。 */
export interface StaleReviewRef {
  goal: string;
  title: string;
  kind: "goal_acceptance" | "review_objection";
  version: string;
  version_status: string;
  source: "system-observed";
  reason: string;
}

const FLOW_EVENTS = new Set([
  "review.objected",
  "review.requested",
  "review.passed",
  "review.fast_track",
  "goal.transition",
  "criteria.confirmed",
  "description.confirmed",
]);

function eventRef(ev: GraphEvent, index: number): DecisionEvidenceRef {
  const details: Record<string, string | number | boolean | null> = {};
  const raw = ev.details && typeof ev.details === "object" && !Array.isArray(ev.details) ? ev.details : {};
  for (const key of Object.keys(raw).sort()) {
    const v = (raw as Record<string, unknown>)[key];
    if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      details[key] = v;
    }
  }
  return {
    index,
    ts: String(ev.ts ?? ""),
    actor: String(ev.actor ?? ""),
    event: String(ev.event ?? ""),
    goal: ev.goal === undefined || ev.goal === null ? null : String(ev.goal),
    details,
  };
}

function option(
  id: string,
  label: string,
  label_en: string,
  tool: string,
  args: Record<string, unknown>,
  needs: string[] = [],
  note?: string,
): DecisionOption {
  return {
    id,
    label,
    label_en,
    tool,
    args,
    needs,
    requires_human: true,
    ...(note ? { note } : {}),
  };
}

type IndexedEvent = { ev: GraphEvent; index: number };

function latestFlowEvent(list: IndexedEvent[]): IndexedEvent | null {
  let latest: IndexedEvent | null = null;
  for (const e of list) {
    if (FLOW_EVENTS.has(e.ev.event)) latest = e;
  }
  return latest;
}

function lastEventOf(list: IndexedEvent[], event: string, predicate?: (ev: GraphEvent) => boolean): IndexedEvent | null {
  let latest: IndexedEvent | null = null;
  for (const e of list) {
    if (e.ev.event !== event) continue;
    if (predicate && !predicate(e.ev)) continue;
    latest = e;
  }
  return latest;
}

function pickEvidence(list: IndexedEvent[], include: (e: IndexedEvent) => boolean, limit = 8): DecisionEvidenceRef[] {
  const seen = new Map<number, DecisionEvidenceRef>();
  for (const e of list) {
    if (!include(e)) continue;
    seen.set(e.index, eventRef(e.ev, e.index));
  }
  return [...seen.values()].sort((a, b) => a.index - b.index).slice(-limit);
}

function reviewRequestInfo(list: IndexedEvent[]): Record<string, unknown> | null {
  const hit = lastEventOf(list, "review.requested");
  if (!hit) return null;
  return {
    event_index: hit.index,
    ts: String(hit.ev.ts ?? ""),
    actor: String(hit.ev.actor ?? ""),
    what: typeof hit.ev.details?.what === "string" ? hit.ev.details.what : null,
    target_stage: typeof hit.ev.details?.targetStage === "string" ? hit.ev.details.targetStage : null,
  };
}

interface LockedCareTask {
  child: string | null;
  attempt: string | null;
  human_reason: string | null;
  stagnant_rounds: number | null;
  reminders_sent: number | null;
  dormant: boolean;
}

interface CareSnapshot {
  index: number;
  ev: GraphEvent;
  /** 快照状态（旧格式内联完整 care_state；新格式为 care_snapshot.summary 有界摘要）。 */
  state: Record<string, unknown> | null;
  malformed?: boolean;
}

/** 最新 care 快照（旧内联 care_state 或新 care_snapshot 引用，按事件流顺序；common 口径在 care-store.ts）。 */
function latestCareSnapshot(events: GraphEvent[]): CareSnapshot | null {
  const view = latestCareStateView(events);
  if (!view) return null;
  return { index: view.index, ev: view.event as GraphEvent, state: view.state, malformed: view.malformed };
}

function normalizeRootForCompare(root: string): string {
  return String(root ?? "").replace(/\/+$/, "") || "/";
}

/**
 * g-700 返工：care_state 快照里的 humanLocked 任务**是否仍是当前活动绑定**
 * （过期锁过滤的唯一口径；decision_center 与 delta 共用同一语义）。
 *
 * 事件流中针对某个 goal/attempt 的「绑定失效」事实：attempt 被放弃（`attempt.abandoned`）、
 * 解绑/分离（`attempt.detached` / `attempt.unbound`）、被取代/复用（`attempt.superseded` /
 * `attempt.reused`）、结果占位（`attempt.results_written` 的 source=abandon/detach）。
 *
 * 判定（fail-closed，按「有效绑定」而非「快照自称」）：
 *  - goal 当前绑定的 attempt = `currentAttemptOf(root, goal)`（与交付门禁同一函数）；无绑定 ⇒ 无有效锁；
 *  - 目标状态必须是 `in_progress`（review/blocked/delivered/draft 等都不是活动执行）；
 *  - 锁定任务的 `attempt` 必须等于当前 attempt（换 attempt ⇒ 旧锁不再对应当前绑定）；
 *  - 该 attempt 在事件流中**没有**放弃/解绑/取代事件（硬件证据优先于快照缓存）。
 *  - child 字段若与当前绑定 attempt 的 child_id 不一致也算失效（防止旧 child 的锁挂到新轮）。
 */
export function careLockStillActive(
  root: string,
  events: GraphEvent[],
  goal: BoardGoal,
  task: { attempt: string | null; child: string | null },
): boolean {
  if (String(goal.status ?? "") !== "in_progress") return false;
  const attempt = typeof task.attempt === "string" && task.attempt ? task.attempt : null;
  if (!attempt) return false;
  let current: string | null = null;
  try {
    current = currentAttemptOf(root, goal.id);
  } catch {
    current = null;
  }
  if (current && current !== attempt) return false; // 换 attempt ⇒ 旧锁不再对应当前绑定
  // 当前绑定的 child（看板绑定；attempt 不一致时才用绑定值，缺绑定不臆造）
  let boundChild: string | null = null;
  try {
    boundChild = goal.attempt_binding?.attempt === attempt ? (goal.attempt_binding?.child_id ?? null) : null;
  } catch {
    boundChild = null;
  }
  if (boundChild && task.child && task.child !== boundChild) return false;
  // 事件流：该 attempt（或同 goal 同 child 的放弃/解绑/取代）的绑定失效事实
  // （硬件证据优先；快照未刷新也不影响）。
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (!ev || String(ev.goal ?? "") !== String(goal.id)) continue;
    const details = (ev.details ?? {}) as Record<string, unknown>;
    const evAttempt = String(details.attempt ?? "");
    const evChild = String(details.child_id ?? details.child ?? "");
    const sameAttempt = evAttempt === attempt;
    const sameChild = !evAttempt && task.child && evChild === task.child;
    if (!sameAttempt && !sameChild) continue;
    if (
      ev.event === "attempt.abandoned"
      || ev.event === "attempt.detached"
      || ev.event === "attempt.unbound"
      || ev.event === "attempt.superseded"
      || ev.event === "attempt.reused"
    ) {
      return false;
    }
    if (ev.event === "attempt.results_written") {
      const src = String(details.source ?? "");
      if (src === "abandon" || src === "detach") return false;
    }
  }
  return true;
}

/**
 * 主入口：读取统一用户决策队列（只读、零写盘、确定性）。
 */
export function decisionCenter(root: string): DecisionQueueResult {
  const events = readEvents(root);
  const skippedLines = readEventsSkipped(root);
  const warnings: DecisionWarning[] = [];
  if (skippedLines > 0) {
    warnings.push({
      code: "event_stream_corrupted",
      message: `events.jsonl 有 ${skippedLines} 行坏行或不完整行被 readEvents 跳过（未计入事件与证据下标）`,
      skipped_lines: skippedLines,
    });
  }

  const eventsByGoal = new Map<string, IndexedEvent[]>();
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev?.goal) continue;
    const id = String(ev.goal);
    const arr = eventsByGoal.get(id) ?? [];
    arr.push({ ev, index: i });
    eventsByGoal.set(id, arr);
  }

  const board = boardProjection(root, { events });
  const ordered: BoardGoal[] = [
    ...board.versions.flatMap((v) => v.goals),
    ...board.standalone,
    ...board.backlog,
  ];
  const goalById = new Map<string, BoardGoal>();
  for (const g of ordered) if (!goalById.has(g.id)) goalById.set(g.id, g);
  // g-751：目标所属版本与版本状态（用于把陈旧 review 从当前版本裁决队列中分离/标注）。
  const goalVersion = new Map<string, { slug: string; status: string }>();
  for (const v of board.versions) {
    for (const g of v.goals) {
      if (!goalVersion.has(g.id)) goalVersion.set(g.id, { slug: v.slug, status: v.status });
    }
  }

  const rawItems: Array<Omit<DecisionItem, "seq">> = [];
  const usedGoals = new Set<string>();
  const staleReviews: StaleReviewRef[] = [];

  // ── 1) 目标验收 / 评审异议 / 执行阻塞（看板状态 + 事件流） ──────────────────────
  for (const g of [...goalById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const id = g.id;
    const list = eventsByGoal.get(id) ?? [];
    if (g.status === "review") {
      const flow = latestFlowEvent(list);
      // g-751：已发布版本里遗留的 review 目标属于陈旧 review（版本生命周期事实），
      // 不混入当前版本裁决队列；只保留只读引用与标注（既有 review 记录不删除）。
      const vinfo = goalVersion.get(id);
      if (vinfo && vinfo.status === "released") {
        staleReviews.push({
          goal: id,
          title: g.title,
          kind: flow && flow.ev.event === "review.objected" ? "review_objection" : "goal_acceptance",
          version: vinfo.slug,
          version_status: vinfo.status,
          source: "system-observed",
          reason: `目标位于已发布版本 ${vinfo.slug} 的 review 状态；不混入当前版本裁决队列（既有 review 记录保留，未自动修改状态）`,
        });
        continue;
      }
      // g-699 att-002：可审事实不成立（当前轮未收尾 / 异常收尾 / 阻断 / 归档阻断等）时，
      // 这不是用户可裁决事项：不呈报 goal_acceptance / review_objection，也不给 accept 选项。
      // 省略（而非列成异常项）：决策队列的闭集只收「必须由用户授权/裁决」的事项，目标仍留在
      // 看板上，并在 graph_delta.unreviewable 里带证据可见。仅对真实 review 状态应用。
      const reviewFacts = String(g.status) === "review" ? goalReviewFacts(root, id) : null;
      if (reviewFacts && !reviewFacts.reviewable) continue;
      const reqInfo = reviewRequestInfo(list);
      const lastReviewTrans = lastEventOf(list, "goal.transition", (ev) => String(ev.details?.to ?? "") === "review");
      const lastReviewTransInfo = lastReviewTrans
        ? { event_index: lastReviewTrans.index, ts: String(lastReviewTrans.ev.ts ?? ""), actor: String(lastReviewTrans.ev.actor ?? "") }
        : null;
      if (flow && flow.ev.event === "review.objected") {
        const objection = typeof flow.ev.details?.objection === "string" ? flow.ev.details.objection : "";
        const actor = String(flow.ev.actor ?? "");
        const ts = String(flow.ev.ts ?? "");
        rawItems.push({
          id: `${id}:review_objection`,
          kind: "review_objection",
          kind_label_zh: DECISION_KIND_LABELS.review_objection.zh,
          kind_label_en: DECISION_KIND_LABELS.review_objection.en,
          goal: id,
          title: g.title,
          reason: objection
            ? `存在未决评审异议：${objection}${actor ? `（由 ${actor}${ts ? ` 于 ${ts}` : ""} 提出）` : ""}`
            : "存在未决评审异议（review.objected 之后尚无新的裁决/迁移记录）",
          basis: {
            status: g.status,
            objection,
            objected_by: actor || null,
            objected_at: ts || null,
            objection_event_index: flow.index,
            review_requested: reqInfo,
            last_review_transition: lastReviewTransInfo,
            criteria_count: g.criteria_count ?? 0,
          },
          evidence: pickEvidence(
            list,
            (e) => e.index === flow.index || e.ev.event === "review.requested" || (e.ev.event === "goal.transition" && String(e.ev.details?.to ?? "") === "review"),
          ),
          options: [
            option("accept", "接受交付（verdict=accept，仍走既有交付门禁）", "Accept delivery (verdict=accept; existing delivery gate still applies)", "graph_resolve_accept", { goal: id, verdict: "accept" }, [], "人工裁决：逐项显式调用后由既有门禁与留痕记录；本队列不代执行。"),
            option("rework", "接受异议并打回返工（review → in_progress）", "Accept the objection and send back (review → in_progress)", "graph_transition", { goal: id, to: "in_progress" }, ["reason"]),
          ],
        });
      } else {
        rawItems.push({
          id: `${id}:goal_acceptance`,
          kind: "goal_acceptance",
          kind_label_zh: DECISION_KIND_LABELS.goal_acceptance.zh,
          kind_label_en: DECISION_KIND_LABELS.goal_acceptance.en,
          goal: id,
          title: g.title,
          reason: "目标处于 review，等待负责人验收裁决（accept 或 object；机器评审/证据不能代替人工裁决）",
          basis: {
            status: g.status,
            reviewer: g.reviewer ?? null,
            attempt: g.observation?.attempt ?? g.attempt_binding?.attempt ?? null,
            attempt_child_id: g.attempt_child_id ?? null,
            status_line: g.status_line ?? null,
            criteria_count: g.criteria_count ?? 0,
            rules_snapshot: g.rules_snapshot ?? null,
            review_requested: reqInfo,
            last_review_transition: lastReviewTransInfo,
          },
          evidence: pickEvidence(
            list,
            (e) =>
              e.ev.event === "review.requested"
              || e.ev.event === "attempt.results_written"
              || e.ev.event === "attempt.started"
              || e.ev.event === "attempt.bound"
              || e.ev.event === "criteria.confirmed"
              || (e.ev.event === "goal.transition" && String(e.ev.details?.to ?? "") === "review"),
          ),
          options: [
            option("accept", "接受交付（review → delivered，走既有交付门禁）", "Accept delivery (review → delivered; existing delivery gate)", "graph_resolve_accept", { goal: id, verdict: "accept" }),
            option("object", "提出异议（写明 objection，记录 review.objected）", "Object (provide objection; records review.objected)", "graph_resolve_accept", { goal: id, verdict: "object" }, ["objection"]),
            option("rework", "打回返工（review → in_progress）", "Send back to in_progress (review → in_progress)", "graph_transition", { goal: id, to: "in_progress" }, ["reason"]),
          ],
        });
      }
      usedGoals.add(id);
      continue;
    }
    if (g.status === "blocked") {
      const lastBlocked = lastEventOf(list, "goal.transition", (ev) => String(ev.details?.to ?? "") === "blocked");
      const transitionedReason = lastBlocked && typeof lastBlocked.ev.details?.reason === "string" ? lastBlocked.ev.details.reason : "";
      const reason = String(g.blocked_reason ?? transitionedReason ?? "").trim() || "未记录阻塞原因";
      const blockedFrom = typeof g.blocked_from === "string" && (STATUSES as readonly string[]).includes(g.blocked_from) ? g.blocked_from : null;
      const options: DecisionOption[] = [];
      if (blockedFrom) {
        options.push(option("unblock", `解除阻塞（回到原状态 ${blockedFrom}）`, `Unblock (back to ${blockedFrom})`, "graph_transition", { goal: id, to: blockedFrom }, ["reason"]));
      } else {
        options.push(option("unblock", "解除阻塞（需显式给出目标状态）", "Unblock (explicit target state required)", "graph_transition", { goal: id }, ["to", "reason"], "blocked 缺少 blocked_from；由负责人显式指定合法回退状态。"));
      }
      options.push(option("postpone", "暂缓目标（移回 Backlog / draft）", "Postpone (back to Backlog / draft)", "graph_postpone_goal", { goal: id }, ["reason"]));
      rawItems.push({
        id: `${id}:execution_blocked`,
        kind: "execution_blocked",
        kind_label_zh: DECISION_KIND_LABELS.execution_blocked.zh,
        kind_label_en: DECISION_KIND_LABELS.execution_blocked.en,
        goal: id,
        title: g.title,
        reason: `执行阻塞：${reason}${blockedFrom ? `（原状态 ${blockedFrom}）` : ""}`,
        basis: {
          status: g.status,
          blocked_reason: reason,
          blocked_from: blockedFrom,
          blocked_event_index: lastBlocked?.index ?? null,
          blocked_by: lastBlocked ? String(lastBlocked.ev.actor ?? "") : null,
          blocked_at: lastBlocked ? String(lastBlocked.ev.ts ?? "") : null,
        },
        evidence: lastBlocked
          ? [eventRef(lastBlocked.ev, lastBlocked.index)]
          : pickEvidence(list, (e) => e.ev.event === "goal.transition"),
        options,
      });
      usedGoals.add(id);
      continue;
    }
  }

  // ── 2) 关照升级（最新 care_state 快照，仅 humanLocked=true 的任务） ──────────────
  const snapshot = latestCareSnapshot(events);
  if (snapshot) {
    const state = snapshot.state && typeof snapshot.state === "object" && !Array.isArray(snapshot.state) ? snapshot.state : null;
    if (!state) {
      warnings.push({ code: snapshot.malformed ? "care_snapshot_malformed" : "care_state_malformed", message: "最新 care_state 快照形状非法，已忽略关照升级来源", event_index: snapshot.index });
    } else if (state.version !== 1) {
      warnings.push({
        code: "care_state_version_unsupported",
        message: `care_state 快照版本 ${String(state.version)} 不在支持范围（1），已忽略关照升级来源`,
        event_index: snapshot.index,
      });
    } else if (typeof state.root === "string" && normalizeRootForCompare(state.root) !== normalizeRootForCompare(root)) {
      warnings.push({
        code: "care_state_root_mismatch",
        message: "最新 care_state 快照的 root 与当前图根不一致，已忽略关照升级来源",
        event_index: snapshot.index,
      });
    } else {
      const byGoal = new Map<string, LockedCareTask[]>();
      const collect = (raws: unknown, dormant: boolean): void => {
        for (const raw of Array.isArray(raws) ? raws : []) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
          const t = raw as Record<string, unknown>;
          if (t.humanLocked !== true) continue;
          const goal = typeof t.goal === "string" ? t.goal : "";
          if (!goal) continue;
          const entry: LockedCareTask = {
            child: typeof t.child === "string" && t.child ? t.child : null,
            attempt: typeof t.attempt === "string" && t.attempt ? t.attempt : null,
            human_reason: t.humanReason === "no_response_limit" || t.humanReason === "no_progress_limit" ? String(t.humanReason) : null,
            stagnant_rounds: Number.isFinite(Number(t.stagnantRounds)) ? Number(t.stagnantRounds) : null,
            reminders_sent: Number.isFinite(Number(t.remindersSent)) ? Number(t.remindersSent) : null,
            dormant,
          };
          const arr = byGoal.get(goal) ?? [];
          arr.push(entry);
          byGoal.set(goal, arr);
        }
      };
      collect(state.tasks, false);
      collect(state.dormant, true);

      // g-700 返工：快照里 humanLocked=true 的任务若绑定已失效（attempt 已放弃/解绑/取代，
      // 或不再是当前 attempt / 目标已不在 in_progress），不得作为 message/abandon 选项出现；
      // 无有效锁时该 goal 不产生 care_escalation（不得输出已放弃 attempt 的选项）。
      for (const [gid, arr] of [...byGoal.entries()]) {
        const g = goalById.get(gid);
        const kept = g ? arr.filter((t) => careLockStillActive(root, events, g, t)) : [];
        if (kept.length === 0) byGoal.delete(gid);
        else byGoal.set(gid, kept);
      }

      for (const goalId of [...byGoal.keys()].sort()) {
        const goal = goalById.get(goalId);
        if (!goal) continue; // 已归档/已删除的目标不是待裁决事项
        if (goal.status === "delivered") continue; // 已交付：人工裁决已完成
        if (goal.status === "draft") continue; // 暂缓回 backlog 的陈旧快照不冒充待办
        const tasks = byGoal.get(goalId) ?? [];
        if (tasks.length === 0) continue;
        const options: DecisionOption[] = [];
        const taskSummaries: Array<Record<string, unknown>> = [];
        for (const t of tasks) {
          taskSummaries.push({
            child: t.child,
            attempt: t.attempt,
            human_reason: t.human_reason,
            stagnant_rounds: t.stagnant_rounds,
            reminders_sent: t.reminders_sent,
            dormant: t.dormant,
          });
          if (t.child) {
            options.push(option(
              `message:${t.child}`,
              `向子代理 ${t.child} 发消息（继续指导）`,
              `Message subagent ${t.child} (continue guidance)`,
              "graph_message_subagent",
              { child_id: t.child },
              ["message"],
            ));
          }
          if (t.attempt) {
            options.push(option(
              `abandon:${t.attempt}`,
              `放弃当前 attempt ${t.attempt}（人工裁决后再重派）`,
              `Abandon attempt ${t.attempt} (re-dispatch after the human verdict)`,
              "graph_abandon_attempt",
              { goal: goalId, attempt: t.attempt },
              ["reason"],
              "维护类正式工具（默认会话可见面不暴露，由维护入口/CLI 执行）；放弃后需经 graph_start_attempt 重新派发。",
            ));
          }
        }
        options.push(option("postpone", "暂缓目标（移回 Backlog / draft）", "Postpone (back to Backlog / draft)", "graph_postpone_goal", { goal: goalId }, ["reason"]));
        const reasons = tasks
          .map((t) => t.human_reason ?? "human_locked")
          .filter((v, i, arr) => arr.indexOf(v) === i);
        rawItems.push({
          id: `${goalId}:care_escalation`,
          kind: "care_escalation",
          kind_label_zh: DECISION_KIND_LABELS.care_escalation.zh,
          kind_label_en: DECISION_KIND_LABELS.care_escalation.en,
          goal: goalId,
          title: goal.title,
          reason: `关照升级：${tasks.length} 个任务已进入人工裁决（${reasons.join(" / ")}）`,
          basis: {
            human_locked: true,
            snapshot: {
              event_index: snapshot.index,
              event: String(snapshot.ev.event ?? ""),
              ts: String(snapshot.ev.ts ?? ""),
              actor: String(snapshot.ev.actor ?? ""),
            },
            tasks: taskSummaries,
          },
          evidence: [
            eventRef(snapshot.ev, snapshot.index),
          ],
          options,
        });
        usedGoals.add(goalId);
      }
    }
  }

  // ── 3) 排序 + 编号（同级按 goal id）；同一 goal+kind 去重（防御性，理论上已天然唯一） ──
  const deduped = new Map<string, Omit<DecisionItem, "seq">>();
  for (const item of rawItems) {
    if (!deduped.has(item.id)) deduped.set(item.id, item);
  }
  const sorted = [...deduped.values()].sort((a, b) => {
    const pa = DECISION_KIND_PRIORITY[a.kind] ?? 99;
    const pb = DECISION_KIND_PRIORITY[b.kind] ?? 99;
    if (pa !== pb) return pa - pb;
    return a.goal < b.goal ? -1 : a.goal > b.goal ? 1 : 0;
  });
  const items: DecisionItem[] = sorted.map((item, i) => ({ seq: i + 1, ...item }));

  const by_kind = Object.fromEntries(DECISION_KINDS.map((k) => [k, 0])) as Record<DecisionKind, number>;
  for (const item of items) by_kind[item.kind] += 1;

  // ── 4) g-751：宿主执行异常/待核对候选（只读、系统观测；不是 blocked、不是用户裁决项） ──
  const executionAlerts: ExecutionAlert[] = [];
  for (const g of [...goalById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (String(g.status ?? "") !== "in_progress") continue;
    const h = g.host_execution;
    if (!h || h.needs_check !== true) continue;
    executionAlerts.push({
      goal: g.id,
      title: g.title,
      source: "system-observed",
      state: h.state,
      label: h.label,
      summary: h.summary,
      workflow_status: String(g.status ?? ""),
      needs_check: true,
      attempt: h.attempt,
      child_id: h.child_id,
      parent_session_id: h.parent_session_id,
      last_activity_at: h.last_activity_at,
      evidence: Array.isArray(h.evidence) ? h.evidence : [],
    });
  }

  return {
    ok: true,
    kind: "decision_center",
    version: DECISION_CENTER_VERSION,
    count: items.length,
    empty: items.length === 0,
    items,
    by_kind,
    normal: { goals: Math.max(0, goalById.size - usedGoals.size) },
    execution_alerts: executionAlerts,
    stale_reviews: staleReviews.sort((a, b) => (a.goal < b.goal ? -1 : a.goal > b.goal ? 1 : 0)),
    warnings,
  };
}
