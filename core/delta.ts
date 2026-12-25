/**
 * g-699（v1.6.0-C）：**主管增量视图** —— 从事件流 + 看板状态投影「自上次处理以来」的变化。
 *
 * 架构边界（硬约束）：
 * 1. **摘要只是投影，不是新真源**：本模块只读（零写盘、零事件、不落文件）；游标是调用方持有的
 *    不透明字符串（指针），从不替代 `events.jsonl` 与 `goal.md`。冲突时以事件流/看板为准。
 * 2. **按事件位置而非秒级 ts 定位**：事件流没有 `seq`，且 `ts` 只有秒级精度（同秒多条会撞）。
 *    游标位置 = 已消费的**已解析事件条数**（`readEvents(root)` 的下标），因此顺序稳定、同秒不丢。
 * 3. **游标可校验前缀**：游标同时携带已消费前缀的摘要（sha256 前 16 hex，规范化为
 *    `JSON.stringify(event)` 逐行拼接）。事件流被改写（前缀变化）或截断（位置越界）⇒
 *    **显式 `cursor_invalid`**，绝不静默从中间继续。
 * 4. **确定性**：输出不包含读取时刻（wall clock）；观测的三概念用事件流最后一条事件时间作为
 *    固定参考时刻重算，因此同一游标 + 同一事件流重复调用得逐字段相同的结果。
 * 5. **不静默漏变化**：游标失效时返回明确恢复路径；事件流有坏行/不完整行时带 `warnings`；
 *    窗口内有事件但已不在看板（已归档/已删除）的目标进入 `removed` 补充段而非消失。
 */
import { createHash } from "node:crypto";
import { readEvents, readEventsSkipped, type GraphEvent } from "./events.ts";
import {
  attemptObservation,
  boardProjection,
  listGoalFiles,
  loadGoal,
  type AttemptObservation,
  type BoardGoal,
} from "./ops.ts";
import { goalReviewFacts } from "./review-facts.ts";
import { careLockStillActive } from "./decisions.ts";
import { collectTestGateTestedTrees, evaluateGateReuseForAttempt, type TestGateTestedTree } from "./test-gate.ts";

/** 游标版本前缀（格式 `dg1:<position>:<digest16>`）。 */
export const DELTA_CURSOR_VERSION = "dg1";
export const DELTA_CURSOR_DIGEST_LEN = 16;
/** events.jsonl 解析失败时用于观测的固定参考时刻（无事件）。 */
const EPOCH_REFERENCE = "1970-01-01T00:00:00.000Z";

export type DeltaCursorInvalidCode =
  | "cursor_malformed"
  | "cursor_position_beyond_stream"
  | "cursor_prefix_mismatch";

export interface DeltaEventRef {
  /** 在 `readEvents(root)` 解析结果中的 0 基下标（事件流无 seq，这是确定性定位）。 */
  index: number;
  ts: string;
  actor: string;
  event: string;
  goal: string | null;
  /** 仅保留 details 的原始标量字段（有界、可核对；完整事件在 events.jsonl 对应位置）。 */
  details: Record<string, string | number | boolean | null>;
}

export interface DeltaReason {
  code: string;
  detail: string;
}

export interface DeltaItem {
  goal: string;
  title: string;
  status: string;
  /** completed: delivered | review；其余类别为 null。 */
  kind: string | null;
  /** 人类可读的一句话结论（已完成/阻塞/异议/可派发原因）。 */
  reason: string;
  /** 机器可核对的分类依据。 */
  reasons?: DeltaReason[];
  status_line: string | null;
  blocked_reason: string | null;
  /** g-697 三概念观测（Activity/Progress/Health 各自独立，带证据来源）；无 attempt 为 null。 */
  observation: AttemptObservation | null;
  /** 推导该条目所依据的当前状态事实（可核对）。 */
  basis: Record<string, any>;
  /** 可追溯的事件引用（delta 窗口内该目标的事件；可派发另含前置目标完成事件）。 */
  evidence: DeltaEventRef[];
  /** g-760 att-005：该目标已测树 × 层级与凭证复用结论（reviewer 同源真源；无任何凭证时缺省）。 */
  test_gate?: DeltaTestGateFacts | null;
}

/** g-760 att-005：主管在增量状态里直接看到的「哪些树测过什么层级 / 凭证是否可复用」。 */
export interface DeltaTestGateFacts {
  attempt: string | null;
  required_level: string;
  reusable: boolean;
  credential_id: string | null;
  reasons: Array<{ code: string; detail: string }>;
  summary: string;
  tested_trees: TestGateTestedTree[];
}

export interface DeltaOk {
  ok: true;
  mode: "delta" | "baseline";
  /** 下一次读取应回传的游标。 */
  cursor: string;
  previous_cursor: string | null;
  /** 基线原因；delta 模式为 null。 */
  baseline_reason: "no_cursor" | "rebase_requested" | "invalid_cursor_rebased" | null;
  events: {
    total: number;
    /** 本次读取之前游标已消费的事件数（baseline 为 0）。 */
    consumed: number;
    /** 本次纳入增量的事件数。 */
    pending: number;
    /** 当前完整事件流前缀摘要（游标内含同一值）。 */
    digest: string;
  };
  completed: DeltaItem[];
  /**
   * 状态为 `review` 但**可审事实不成立**（当前轮未收尾/异常收尾/阻断等）的目标。
   *
   * 不冒充「已完成，等待评审」，也不静默消失：带 lifecycle phase / archive state /
   * 阻断缺项等证据如实列出，供主管干预（等收尾或处理异常）。
   */
  unreviewable: DeltaItem[];
  blocked: DeltaItem[];
  decision: DeltaItem[];
  dispatchable: DeltaItem[];
  /** 窗口内有事件但当前不在看板（已归档/已删除）的目标；不冒充正常执行计数。 */
  removed: DeltaItem[];
  /** 其余无需干预的目标计数（包含未变化目标；不逐条列出目标 id）。 */
  normal: { count: number };
  total_goals: number;
  warnings: Array<{ code: string; message: string; [k: string]: any }>;
}

export interface DeltaCursorInvalid {
  ok: false;
  error: "cursor_invalid";
  code: DeltaCursorInvalidCode;
  message: string;
  cursor: string | null;
  recovery: {
    action: "rebaseline";
    instruction: string;
    options: Array<{ action: string; how: string }>;
  };
}

export type DeltaResult = DeltaOk | DeltaCursorInvalid;

export interface GoalDeltaOptions {
  /** 上次读取返回的游标；缺失/空 ⇒ 基线（rebaseline）。 */
  cursor?: string | null;
  /** 显式重新基线：忽略（或纠正失效的）游标，按当前事件流重新给出基线并发放新游标。 */
  rebase?: boolean;
}

export interface ParsedDeltaCursor {
  position: number;
  digest: string;
}

function normalizeRootForCompare(root: string): string {
  return String(root ?? "").replace(/\/+$/, "") || "/";
}

/** 事件流前缀摘要：规范化逐事件 JSON（逐行）+ sha256 前 16 hex。 */
export function deltaEventsDigest(events: readonly GraphEvent[]): string {
  const hash = createHash("sha256");
  for (const ev of events) {
    hash.update(JSON.stringify(ev));
    hash.update("\n");
  }
  return hash.digest("hex").slice(0, DELTA_CURSOR_DIGEST_LEN);
}

export function encodeDeltaCursor(position: number, digest: string): string {
  return `${DELTA_CURSOR_VERSION}:${position}:${digest}`;
}

export function parseDeltaCursor(raw: unknown): { ok: true; value: ParsedDeltaCursor } | { ok: false; reason: "cursor_malformed" } {
  if (typeof raw !== "string") return { ok: false, reason: "cursor_malformed" };
  const m = /^dg1:(\d+):([0-9a-f]{16})$/.exec(raw.trim());
  if (!m) return { ok: false, reason: "cursor_malformed" };
  const position = Number(m[1]);
  if (!Number.isSafeInteger(position) || position < 0) return { ok: false, reason: "cursor_malformed" };
  return { ok: true, value: { position, digest: m[2] } };
}

function eventRef(ev: GraphEvent, index: number): DeltaEventRef {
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
    goal: ev.goal === undefined ? null : String(ev.goal),
    details,
  };
}

function invalidCursor(
  code: DeltaCursorInvalidCode,
  message: string,
  cursor: string | null,
): DeltaCursorInvalid {
  return {
    ok: false,
    error: "cursor_invalid",
    code,
    message,
    cursor,
    recovery: {
      action: "rebaseline",
      instruction: "游标与当前事件流不再一致，未返回增量且未静默跳过任何事件。请重新基线：调用 graph_delta 不传 cursor（或传 rebase=true），按当前看板重新分类全部目标并获取新游标；随后用新游标继续增量读取。",
      options: [
        { action: "rebaseline", how: "graph_delta()（不传 cursor）或 graph_delta(rebase=true)" },
        { action: "replay", how: "同一游标 + 同一事件流重复调用结果逐字段相同，可重放核对；失效游标重放仍返回 cursor_invalid" },
      ],
    },
  };
}

/** 主入口：读取增量视图（只读、零写盘）。 */
export function goalDelta(root: string, opts: GoalDeltaOptions = {}): DeltaResult {
  const events = readEvents(root);
  const skippedLines = readEventsSkipped(root);
  const total = events.length;
  const givenCursor = opts.cursor === undefined || opts.cursor === null || opts.cursor === ""
    ? null
    : String(opts.cursor);

  let startPos = 0;
  let mode: "delta" | "baseline" = "baseline";
  let baselineReason: DeltaOk["baseline_reason"] = "no_cursor";
  let cursorInvalid: DeltaCursorInvalid | null = null;

  if (givenCursor !== null) {
    const parsed = parseDeltaCursor(givenCursor);
    if (!parsed.ok) {
      cursorInvalid = invalidCursor("cursor_malformed", "游标格式非法（应为 dg1:<位置>:<16位十六进制摘要>）", givenCursor);
    } else if (parsed.value.position > total) {
      cursorInvalid = invalidCursor(
        "cursor_position_beyond_stream",
        `游标位置 ${parsed.value.position} 超出当前已解析事件数 ${total}（事件流被截断或重写）`,
        givenCursor,
      );
    } else {
      const prefixDigest = deltaEventsDigest(events.slice(0, parsed.value.position));
      if (prefixDigest !== parsed.value.digest) {
        cursorInvalid = invalidCursor(
          "cursor_prefix_mismatch",
          `游标前缀摘要 ${parsed.value.digest} 与当前事件流前 ${parsed.value.position} 条事件的摘要 ${prefixDigest} 不一致（事件流前缀被改写/重排）`,
          givenCursor,
        );
      } else if (opts.rebase === true) {
        startPos = total;
        mode = "baseline";
        baselineReason = "rebase_requested";
      } else {
        startPos = parsed.value.position;
        mode = "delta";
        baselineReason = null;
      }
    }
  } else if (opts.rebase === true) {
    startPos = total;
    mode = "baseline";
    baselineReason = "rebase_requested";
  }

  if (cursorInvalid) {
    if (opts.rebase !== true) return cursorInvalid;
    // 显式要求重新基线：明确告知旧游标失效（不静默）。
    startPos = total;
    mode = "baseline";
    baselineReason = "invalid_cursor_rebased";
  }

  const fullDigest = deltaEventsDigest(events);
  const newCursor = encodeDeltaCursor(total, fullDigest);
  const windowEvents = events.slice(startPos);
  const baseline = mode === "baseline";

  const warnings: DeltaOk["warnings"] = [];
  if (skippedLines > 0) {
    warnings.push({
      code: "event_stream_corrupted",
      message: `events.jsonl 有 ${skippedLines} 行坏行或不完整行被 readEvents 跳过（未计入事件与游标位置）`,
      skipped_lines: skippedLines,
    });
  }
  if (baselineReason === "invalid_cursor_rebased" && cursorInvalid) {
    warnings.push({
      code: "cursor_invalid_rebased",
      message: `原游标已失效（${cursorInvalid.code}），已按 rebase=true 重新基线；失效窗口内的变化无法从旧游标恢复，仅能从新基线继续增量`,
      invalid_code: cursorInvalid.code,
    });
  }

  // 事件索引：按目标分组（保留全局下标）。
  const eventsByGoal = new Map<string, Array<{ ev: GraphEvent; index: number }>>();
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev.goal) continue;
    const arr = eventsByGoal.get(String(ev.goal)) ?? [];
    arr.push({ ev, index: i });
    eventsByGoal.set(String(ev.goal), arr);
  }
  const windowByGoal = new Map<string, Array<{ ev: GraphEvent; index: number }>>();
  for (let i = startPos; i < total; i++) {
    const ev = events[i];
    if (!ev.goal) continue;
    const arr = windowByGoal.get(String(ev.goal)) ?? [];
    arr.push({ ev, index: i });
    windowByGoal.set(String(ev.goal), arr);
  }

  const board = boardProjection(root, { events });
  const ordered: BoardGoal[] = [
    ...board.versions.flatMap((v) => v.goals),
    ...board.standalone,
    ...board.backlog,
  ];
  const goalById = new Map<string, BoardGoal>();
  for (const g of ordered) goalById.set(g.id, g);

  // 全量目标状态（含归档），用于 depends_on 前置是否已交付。
  const allStatus = new Map<string, string>();
  try {
    for (const file of listGoalFiles(root, { includeArchived: true })) {
      try {
        const meta = loadGoal(file).meta as Record<string, any>;
        if (meta?.id && typeof meta.status === "string") allStatus.set(String(meta.id), meta.status);
      } catch { /* 坏文件忽略（validate 管） */ }
    }
  } catch { /* 读取失败保持空表，前置按未满足处理 */ }
  for (const g of ordered) allStatus.set(g.id, g.status);

  const lastEventTs = total > 0 ? String(events[total - 1].ts ?? "") : "";
  const referenceNow = lastEventTs || EPOCH_REFERENCE;

  const observationFor = (g: BoardGoal): AttemptObservation | null => {
    const attempt = g.observation?.attempt;
    if (!attempt) return null;
    try {
      return attemptObservation(root, g.id, attempt, { events, now: referenceNow });
    } catch {
      return null;
    }
  };

  // g-760 att-005：树 × 层级已测记录 + 复用结论（与 reviewer 提示词/主管返回体同一真源；
  // 只读凭证文件，不记事件。无任何凭证 ⇒ 不附加该字段，保持旧输出逐字不变）。
  const testGateFor = (goalId: string, attempt: string | null): DeltaTestGateFacts | null => {
    try {
      const tested_trees = collectTestGateTestedTrees(root, goalId);
      if (tested_trees.length === 0) return null;
      const r = evaluateGateReuseForAttempt(root, goalId, attempt, "supervisor");
      return {
        attempt,
        required_level: r.required_level,
        reusable: r.decision.reusable,
        credential_id: r.credential_id,
        reasons: r.decision.reasons,
        summary: r.decision.summary,
        tested_trees,
      };
    } catch {
      return null;
    }
  };

  const refsFor = (goalId: string, opts2: { windowOnly: boolean; limit?: number } = { windowOnly: true }): DeltaEventRef[] => {
    const list = opts2.windowOnly
      ? (windowByGoal.get(goalId) ?? [])
      : (eventsByGoal.get(goalId) ?? []);
    const sliced = typeof opts2.limit === "number" ? list.slice(-opts2.limit) : list;
    return sliced.map((e) => eventRef(e.ev, e.index));
  };

  const hasInWindow = (goalId: string, eventName: string, predicate?: (ev: GraphEvent) => boolean): boolean =>
    (windowByGoal.get(goalId) ?? []).some((e) => e.ev.event === eventName && (!predicate || predicate(e.ev)));

  const transitionedInWindow = (goalId: string, to: string): boolean =>
    hasInWindow(goalId, "goal.transition", (ev) => String(ev.details?.to ?? "") === to);

  /**
   * g-699 返工（v1.6.0-alpha.2 缺陷）：**可能使 review 可审事实翻转**的事件名（窗口证据用）。
   *
   * 背景：`status === "review"` 的目标可能在游标之前就停在 review（reviewable=false，在
   * unreviewable），窗口内 receipt（`attempt.results_written` 的 subagent/end 等）使其变为
   * reviewable=true，但状态未变、窗口里没有新的 `goal.transition → review`。旧实现只认
   * 「窗口内迁 review」，于是同终点重放 c0 得 completed=1，而 c1 增量却 completed=0。
   *
   * 判定口径（确定性、不依赖窗口外事件重放）：
   *   · 当前 review 且可审 ⇒ 只要**本窗口**（即游标之后）存在可能改变可审事实的事件，就视为
   *     「窗口内变为可审」，列入 completed（reviewable:true）；
   *   · 窗口内没有任何可能改变可审事实的事件 ⇒ 不列入 completed（无变化不进 completed）；
   *   · 当前 review 且不可审 ⇒ 永远走 unreviewable（可审→不可审必须进 unreviewable）。
   *
   * 事件集合与会审事实真源（review-facts / attemptLifecycle / attemptArchive）的消费面同源：
   * 状态汇报（blocked）、执行区间开/关、收尾落盘、绑定/解绑/放弃、结果文件/候选/归档槽位写入。
   */
  const REVIEWABILITY_CHANGING_EVENTS = new Set<string>([
    "goal.transition",
    "attempt.started",
    "attempt.bound",
    "attempt.child_bound",
    "attempt.execution_opened",
    "attempt.execution_started",
    "attempt.execution_unobserved",
    "attempt.results_written",
    "attempt.results_skipped",
    "attempt.candidate_frozen",
    "attempt.status_reported",
    "attempt.settled",
    "attempt.abandoned",
    "attempt.detached",
    "attempt.unbound",
    "attempt.superseded",
    "attempt.reused",
    "attempt.handoff",
    "attempt.manual_results",
  ]);
  const reviewFactsChangedInWindow = (goalId: string): boolean =>
    (windowByGoal.get(goalId) ?? []).some((e) => REVIEWABILITY_CHANGING_EVENTS.has(String(e.ev.event ?? "")));

  const criteriaConfirmed = (goalId: string): boolean =>
    (eventsByGoal.get(goalId) ?? []).some((e) => e.ev.event === "criteria.confirmed");

  const dependencyDeliveredInWindow = (deps: string[]): string[] =>
    deps.filter((dep) => transitionedInWindow(dep, "delivered"));

  /** 未决异议：当前在 review 且最近一条决定流事件是 review.objected。 */
  const unresolvedObjection = (goalId: string): { index: number; ev: GraphEvent } | null => {
    const list = eventsByGoal.get(goalId) ?? [];
    let latest: { index: number; ev: GraphEvent } | null = null;
    for (const e of list) {
      if (
        e.ev.event === "review.objected" ||
        e.ev.event === "review.requested" ||
        e.ev.event === "review.passed" ||
        e.ev.event === "review.fast_track" ||
        e.ev.event === "goal.transition" ||
        e.ev.event === "criteria.confirmed" ||
        e.ev.event === "description.confirmed"
      ) {
        latest = e;
      }
    }
    if (!latest) return null;
    return latest.ev.event === "review.objected" ? latest : null;
  };

  /**
   * g-700 返工：care_state 快照里的 humanLocked 任务——**只认最新 care_state 快照**且
   * 绑定仍有效（与 decision_center 共用 `careLockStillActive` 同一口径）。
   * 过期锁（attempt 已放弃/解绑/取代、换 attempt、目标不在 in_progress）按无锁处理。
   * 返回 null 表示该目标没有需要 care 决策的有效锁（按无该锁的常规分类）。
   */
  const careLockedFor = (goal: BoardGoal): Array<{ child: string | null; attempt: string | null }> | null => {
    let state: any = null;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (!ev || !String(ev.event ?? "").startsWith("care.")) continue;
      const cs = ev.details && typeof ev.details === "object" ? (ev.details as Record<string, any>).care_state : null;
      if (!cs || typeof cs !== "object" || Array.isArray(cs)) continue;
      state = cs;
      break;
    }
    if (!state || state.version !== 1) return null;
    if (typeof state.root === "string" && normalizeRootForCompare(state.root) !== normalizeRootForCompare(root)) return null;
    const out: Array<{ child: string | null; attempt: string | null }> = [];
    const collect = (raws: unknown): void => {
      for (const raw of Array.isArray(raws) ? raws : []) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const t = raw as Record<string, unknown>;
        if (t.humanLocked !== true) continue;
        if (String(t.goal ?? "") !== goal.id) continue;
        out.push({
          child: typeof t.child === "string" && t.child ? t.child : null,
          attempt: typeof t.attempt === "string" && t.attempt ? t.attempt : null,
        });
      }
    };
    collect(state.tasks);
    collect(state.dormant);
    const active = out.filter((t) => careLockStillActive(root, events, goal, t));
    return active.length > 0 ? active : null;
  };

  const completed: DeltaItem[] = [];
  const unreviewable: DeltaItem[] = [];
  const blocked: DeltaItem[] = [];
  const decision: DeltaItem[] = [];
  const dispatchable: DeltaItem[] = [];
  const listed = new Set<string>();

  for (const g of [...ordered].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const id = g.id;
    const ownWindowRefs = refsFor(id, { windowOnly: true });
    const baselineEvidence = () => refsFor(id, { windowOnly: false, limit: 10 });

    // 0) g-700 返工：有效 care 人工锁 ⇒ 需要决策（过期锁按无锁处理，继续常规分类）。
    const careLocked = careLockedFor(g);
    if (careLocked) {
      const careSnapIdx = (() => {
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const ev = events[i];
          if (!ev || !String(ev.event ?? "").startsWith("care.")) continue;
          const cs = ev.details && typeof ev.details === "object" ? (ev.details as Record<string, any>).care_state : null;
          if (cs && typeof cs === "object" && !Array.isArray(cs)) return i;
        }
        return -1;
      })();
      const caretEv = careSnapIdx >= 0 ? events[careSnapIdx] : null;
      const careRefs = caretEv && careSnapIdx >= 0 ? [eventRef(caretEv, careSnapIdx)] : [];
      decision.push({
        goal: id,
        title: g.title,
        status: g.status,
        kind: null,
        reason: `关照升级：${careLocked.length} 个任务进入人工裁决（${careLocked.map((t) => t.attempt ?? t.child ?? "unknown").join("、")}）`,
        status_line: g.status_line ?? null,
        blocked_reason: null,
        observation: observationFor(g),
        basis: {
          status: g.status,
          human_locked: true,
          care_tasks: careLocked.map((t) => ({ child: t.child, attempt: t.attempt })),
        },
        evidence: [...careRefs, ...ownWindowRefs].sort((a, b) => a.index - b.index),
      });
      listed.add(id);
      continue;
    }

    // 1) review 目标先看**可审事实**（与 resolveAccept 交付门禁同口径），再区分需要决策/新完成：
    //    不可审的 review 不进 completed（不把意图当完成），也不静默消失，统一进 unreviewable。
    if (g.status === "review") {
      const facts = goalReviewFacts(root, id);
      const obj = unresolvedObjection(id);
      if (!facts.reviewable) {
        if (baseline || ownWindowRefs.length > 0) {
          const objection = obj && typeof obj.ev.details?.objection === "string" ? obj.ev.details.objection : null;
          const reasons: DeltaReason[] = [{ code: facts.reason, detail: facts.summary }];
          if (facts.lifecycle_phase) {
            reasons.push({
              code: `lifecycle_${facts.lifecycle_phase}`,
              detail: facts.lifecycle_summary ?? facts.summary,
            });
          }
          for (const gap of facts.archive_blocking_gaps) {
            reasons.push({ code: `archive_${gap.code}`, detail: gap.detail });
          }
          unreviewable.push({
            goal: id,
            title: g.title,
            status: g.status,
            kind: null,
            reason: objection
              ? `${facts.summary}（另有未决评审异议${objection ? `：${objection}` : ""}）`
              : facts.summary,
            reasons,
            status_line: g.status_line ?? null,
            blocked_reason: null,
            observation: observationFor(g),
            basis: {
              status: g.status,
              reviewable: false,
              review_reason: facts.reason,
              attempt: facts.attempt,
              lifecycle_phase: facts.lifecycle_phase,
              lifecycle_turn_end: facts.lifecycle_turn_end,
              lifecycle_can_enter_review: facts.lifecycle_can_enter_review,
              archive_state: facts.archive_state,
              archive_blocking_gaps: facts.archive_blocking_gaps.map((gap) => gap.code),
              delivery_gaps: facts.delivery_gaps,
              objection_pending: objection !== null,
              summary: facts.summary,
            },
            evidence: baseline ? baselineEvidence() : ownWindowRefs,
          });
          listed.add(id);
        }
        continue;
      }
      // 1a) 需要决策：当前 review 且未决异议（优先于「等待评审」，避免异议被已完成掩盖）。
      if (obj && (baseline || obj.index >= startPos)) {
        const objection = typeof obj.ev.details?.objection === "string" ? obj.ev.details.objection : "";
        decision.push({
          goal: id,
          title: g.title,
          status: g.status,
          kind: null,
          reason: objection ? `评审异议待处理：${objection}` : "评审异议待处理",
          status_line: g.status_line ?? null,
          blocked_reason: null,
          observation: observationFor(g),
          basis: { status: g.status, objection_event_index: obj.index, objection_by: obj.ev.actor },
          evidence: baseline ? baselineEvidence() : ownWindowRefs,
        });
        listed.add(id);
        continue;
      }
      // 1b) 新完成（review 且可审）：只有可审事实成立才标「已完成，等待评审」。
      //     窗口内要么迁入 review，要么存在可能翻转可审事实的事件（跨游标：c0 时不可审、
      //     窗口中 receipt 使其可审，状态不变也必须在 completed 出现，与同终点重放 c0 一致）。
      if (baseline || transitionedInWindow(id, "review") || reviewFactsChangedInWindow(id)) {
        const testGate = testGateFor(id, facts.attempt);
        completed.push({
          goal: id,
          title: g.title,
          status: g.status,
          kind: "review",
          reason: "已完成，等待评审",
          status_line: g.status_line ?? null,
          blocked_reason: null,
          observation: observationFor(g),
          basis: {
            status: g.status,
            reviewable: true,
            review_reason: facts.reason,
            attempt: facts.attempt,
            lifecycle_phase: facts.lifecycle_phase,
            archive_state: facts.archive_state,
          },
          evidence: baseline ? baselineEvidence() : ownWindowRefs,
          ...(testGate ? { test_gate: testGate } : {}),
        });
        listed.add(id);
      }
      continue;
    }

    // 2) 新完成：delivered（证据齐全）。
    if (g.status === "delivered" && (baseline || transitionedInWindow(id, "delivered"))) {
      const testGate = testGateFor(id, g.observation?.attempt ?? null);
      completed.push({
        goal: id,
        title: g.title,
        status: g.status,
        kind: "delivered",
        reason: "已完成，证据齐全",
        status_line: g.status_line ?? null,
        blocked_reason: null,
        observation: observationFor(g),
        basis: { status: g.status },
        evidence: baseline ? baselineEvidence() : ownWindowRefs,
        ...(testGate ? { test_gate: testGate } : {}),
      });
      listed.add(id);
      continue;
    }

    // 3) 新阻塞：当前 blocked 且窗口内进入 blocked（基线则所有 blocked）。
    if (g.status === "blocked" && (baseline || transitionedInWindow(id, "blocked"))) {
      const transitionReason = [...(windowByGoal.get(id) ?? [])]
        .reverse()
        .find((e) => e.ev.event === "goal.transition" && String(e.ev.details?.to ?? "") === "blocked")
        ?.ev.details?.reason;
      const reason = String(g.blocked_reason ?? transitionReason ?? "").trim() || "未记录阻塞原因";
      blocked.push({
        goal: id,
        title: g.title,
        status: g.status,
        kind: null,
        reason,
        status_line: g.status_line ?? null,
        blocked_reason: g.blocked_reason ?? (typeof transitionReason === "string" ? transitionReason : null),
        observation: observationFor(g),
        basis: { status: g.status, blocked_from: g.blocked_from ?? null },
        evidence: baseline ? baselineEvidence() : ownWindowRefs,
      });
      listed.add(id);
      continue;
    }

    // 4) 可派发：前置全部交付 + 判据已确认，且本次有就绪相关变化（或基线）。
    if (g.status === "planning" || g.status === "collecting" || g.status === "ready") {
      const criteriaReady = (g.criteria_count ?? 0) >= 1
        && g.rules_snapshot !== null && g.rules_snapshot !== undefined && String(g.rules_snapshot) !== ""
        && criteriaConfirmed(id);
      const deps = Array.isArray(g.depends_on) ? g.depends_on : [];
      const depsOk = deps.every((dep) => allStatus.get(dep) === "delivered");
      if (criteriaReady && depsOk) {
        const depsDeliveredNow = dependencyDeliveredInWindow(deps);
        const readinessChanged = baseline
          || hasInWindow(id, "criteria.confirmed")
          || hasInWindow(id, "goal.created")
          || hasInWindow(id, "goal.transition")
          || depsDeliveredNow.length > 0;
        if (readinessChanged) {
          const reasons: DeltaReason[] = [];
          if (deps.length > 0) {
            reasons.push({ code: "prerequisites_delivered", detail: `前置目标已交付：${deps.join("、")}` });
          }
          reasons.push({ code: "criteria_confirmed", detail: `判据已确认（${g.criteria_count} 条）` });
          const depEvidence: DeltaEventRef[] = [];
          if (!baseline) {
            for (const dep of depsDeliveredNow) {
              for (const e of windowByGoal.get(dep) ?? []) {
                if (e.ev.event === "goal.transition" && String(e.ev.details?.to ?? "") === "delivered") {
                  depEvidence.push(eventRef(e.ev, e.index));
                }
              }
            }
          }
          const evidence = baseline
            ? baselineEvidence()
            : [...ownWindowRefs, ...depEvidence].sort((a, b) => a.index - b.index);
          dispatchable.push({
            goal: id,
            title: g.title,
            status: g.status,
            kind: null,
            reason: reasons.map((r) => r.detail).join("；"),
            reasons,
            status_line: g.status_line ?? null,
            blocked_reason: null,
            observation: observationFor(g),
            basis: {
              status: g.status,
              criteria_count: g.criteria_count ?? 0,
              rules_snapshot: g.rules_snapshot ?? null,
              depends_on: deps,
              depends_on_status: Object.fromEntries(deps.map((dep) => [dep, allStatus.get(dep) ?? "missing"])),
            },
            evidence,
          });
          listed.add(id);
          continue;
        }
      }
    }
  }

  // 5) 窗口内有事件但已不在看板（归档/删除）：如实列出，不算正常执行。
  const removed: DeltaItem[] = [];
  if (!baseline) {
    const goneIds = [...windowByGoal.keys()].filter((id) => !goalById.has(id)).sort();
    for (const id of goneIds) {
      const refs = refsFor(id, { windowOnly: true });
      const status = allStatus.get(id) ?? "archived_or_deleted";
      removed.push({
        goal: id,
        title: id,
        status,
        kind: "removed",
        reason: "窗口内有事件但当前不在看板（已归档/已删除）",
        status_line: null,
        blocked_reason: null,
        observation: null,
        basis: { status },
        evidence: refs,
      });
    }
  }

  const normalCount = Math.max(0, ordered.length - listed.size);

  return {
    ok: true,
    mode,
    cursor: newCursor,
    previous_cursor: givenCursor,
    baseline_reason: baselineReason,
    events: {
      total,
      consumed: baseline ? 0 : startPos,
      pending: baseline ? 0 : windowEvents.length,
      digest: fullDigest,
    },
    completed,
    unreviewable,
    blocked,
    decision,
    dispatchable,
    removed,
    normal: { count: normalCount },
    total_goals: ordered.length,
    warnings,
  };
}
