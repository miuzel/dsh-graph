/**
 * g-701（v1.6.0-E）：版本级批量协作 —— 批量管理操作（同一版本内多个目标，一次调用逐目标返回结果）。
 *
 * 架构边界（五条硬约束 + 人工 gate 不降级）：
 * 1. **不是任务合并**：批量只是管理操作的入口；每个目标仍各自拥有独立判据、独立 attempt 证据、
 *    独立候选绑定。批量验收**逐目标调用既有单目标门禁** `resolveAccept(root, id, { actor, verdict:"accept" })`
 *    —— 不传 force / fast_track / statePrep，不复制门禁判定、不绕过状态机与交付完整性检查。
 * 2. **每个目标独立的授权记录**：每个成功目标各自写一条 `batch.authorized` 事件（带 `goal` 与
 *    `batch_id`，事件 actor 即授权者）；不会用一条共享事件代替逐目标授权。
 *    批次本身另有 `batch.started` / `batch.completed` 记录（授权者、目标清单、时间、逐目标结果）。
 *    失败目标不写任何以它为目标的事件、不改其 goal.md —— 结果只在批次记录中如实出现。
 * 3. **部分成功与部分失败明确**：逐目标返回 `{ goal, ok, result, error?, error_code? }`；单个目标
 *    门禁拒绝只影响该项，不影响同批其他合格目标；批量工具本身不做 force/跳过。
 * 4. **批次可追溯**：批次 id 形如 `batch-<YYYYMMDDTHHmmss>-<8hex>`；`batch.started` / 逐目标
 *    `batch.authorized` / `batch.completed` 全部落事件流（唯一真源），可按 batch_id 回看。
 * 5. **读侧汇总只是投影**：`batchCandidates` 只读（零写盘、确定性、不含 wall clock），从看板投影 +
 *    事件流派生同一版本内适合批量的集合（等待评审候选 / 可派发 / 阻塞与共同阻塞分组）。
 *    它不是第二真源，与 `graph_delta`（增量）、`graph_decision_center`（用户决策队列）互不替代。
 *
 * 版本范围：批量验收仅支持**同一版本内**的目标（`versions/<slug>/goals|archived/...`）；显式传
 * `version` 时，不属于该版本的目标逐项失败（不影响同批合格目标）；未传时由本批目标所属版本推导，
 * 混版本 / 独立目标 / Backlog 一律在写入前整体拒绝（零副作用）。
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import { appendEvent, nowIso, readEvents, type GraphEvent } from "./events.ts";
import { GraphError } from "./machine.ts";
import { isVersionSlug } from "./schema.ts";
import {
  boardProjection,
  findGoalFile,
  listGoalFiles,
  loadGoal,
  resolveAccept,
  type BoardGoal,
  type BoardVersion,
} from "./ops.ts";

export const BATCH_ACTIONS = ["candidates", "accept", "record"] as const;
export type BatchAction = (typeof BATCH_ACTIONS)[number];

export const BATCH_EVENT_STARTED = "batch.started";
export const BATCH_EVENT_AUTHORIZED = "batch.authorized";
export const BATCH_EVENT_COMPLETED = "batch.completed";

const BATCH_EVENT_NAMES: readonly string[] = Object.freeze([
  BATCH_EVENT_STARTED,
  BATCH_EVENT_AUTHORIZED,
  BATCH_EVENT_COMPLETED,
]);

/** 读侧集合的行动映射（文档口径；只声明，不代执行）。 */
export const BATCH_ACTION_MAP = Object.freeze({
  waiting_review: { single_tool: "graph_resolve_accept", batch_tool: "graph_batch_manage", batch_action: "accept" },
  dispatchable: { tool: "graph_start_attempt" },
  blocked: { tools: ["graph_transition", "graph_message_subagent", "graph_postpone_goal", "graph_abandon_attempt"] },
  trace: { tool: "graph_batch_manage", action: "record" },
});

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function normalizeBlockedReason(raw: unknown): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ");
}

/* ============================================================================
 * 批量验收（写；逐目标经 resolveAccept 单目标门禁）
 * ========================================================================== */

export interface BatchItemResult {
  goal: string;
  ok: boolean;
  result: "accepted" | "rejected";
  error?: string;
  error_code?: "goal_not_found" | "version_mismatch" | "gate_rejected";
  pre_status?: string | null;
  post_status?: string | null;
  authorization_event?: "batch.authorized" | null;
  authorization_event_index?: number | null;
}

export interface BatchAcceptOptions {
  goals: string[];
  actor: string;
  /** 显式批次版本；省略时从本批目标所属版本推导（须同一版本）。 */
  version?: string | null;
}

export interface BatchAcceptResult {
  ok: true;
  kind: "batch";
  action: "accept";
  batch_id: string;
  actor: string;
  version: string;
  started_at: string;
  completed_at: string;
  goals: string[];
  counts: { total: number; succeeded: number; failed: number };
  all_ok: boolean;
  partial: boolean;
  results: BatchItemResult[];
  record_event: { event: "batch.completed"; index: number };
}

function makeBatchId(now: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(now);
  const compact = m ? `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6]}` : String(Date.now());
  return `batch-${compact}-${randomBytes(4).toString("hex")}`;
}

function versionSlugOfFile(root: string, file: string): string | null {
  const rel = relative(root, file).replace(/\\/g, "/");
  const m = /^versions\/([^/]+)\/(?:goals|archived)\/[^/]+\/goal\.md$/.exec(rel);
  return m ? m[1]! : null;
}

function locateGoalForBatch(
  root: string,
  id: string,
): { found: true; version: string | null; status: string } | { found: false } {
  try {
    const file = findGoalFile(root, id);
    const doc = loadGoal(file);
    return { found: true, version: versionSlugOfFile(root, file), status: String(doc.meta.status ?? "") };
  } catch {
    return { found: false };
  }
}

function versionLaneExists(root: string, version: string): boolean {
  return existsSync(`${root}/versions/${version}/version.md`);
}

/**
 * 批量验收交付：一次提交同一版本内的多个目标，逐目标返回结果。
 *
 * 每个目标走的判定与单目标 `graph_resolve_accept(verdict="accept")` **完全同一条** `resolveAccept`
 * 路径（非 force / 非 fast_track / 非 statePrep）；门禁拒绝时该目标零改动，仅本项失败。
 */
export function batchAccept(root: string, opts: BatchAcceptOptions): BatchAcceptResult {
  const actor = typeof opts?.actor === "string" ? opts.actor.trim() : "";
  if (!actor) throw new GraphError("批量验收需要可信 actor（由宿主会话注入）");
  if (!Array.isArray(opts?.goals)) throw new GraphError("批量验收需要 goals：目标 id 数组");
  const goals: string[] = [];
  for (const raw of opts.goals) {
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new GraphError("批量验收 goals 的每一项都必须是非空目标 id 字符串");
    }
    const id = raw.trim();
    if (goals.includes(id)) throw new GraphError(`批量验收 goals 含重复目标 id：${id}`);
    goals.push(id);
  }
  if (goals.length === 0) throw new GraphError("批量验收至少需要一个目标");

  const requestedVersion =
    typeof opts.version === "string" && opts.version.trim() !== "" ? opts.version.trim() : null;
  if (requestedVersion !== null && !isVersionSlug(requestedVersion)) {
    throw new GraphError(`批量验收的 version 非法：${requestedVersion}`);
  }

  const located = goals.map((id) => ({ id, loc: locateGoalForBatch(root, id) }));
  const existingVersions = new Set<string | null>();
  for (const entry of located) if (entry.loc.found) existingVersions.add(entry.loc.version);

  let version: string;
  if (requestedVersion !== null) {
    if (!versionLaneExists(root, requestedVersion)) {
      throw new GraphError(`版本不存在：${requestedVersion}`);
    }
    version = requestedVersion;
  } else {
    const slugs = [...existingVersions];
    if (slugs.length === 0) {
      throw new GraphError("批量验收无法确定批次版本：本批目标均不存在");
    }
    if (slugs.includes(null) || slugs.filter((s): s is string => s !== null).length !== 1) {
      const shown = slugs.map((s) => s ?? "（无版本/独立目标/Backlog）").join("、");
      throw new GraphError(
        `批量验收仅支持同一版本内的目标：未传 version 时本批目标必须同属一个版本（实际：${shown}）；` +
          "请显式传 version 或只选择同一版本内的目标",
      );
    }
    version = slugs.find((s): s is string => s !== null)!;
  }

  const startedAt = nowIso();
  const batchId = makeBatchId(startedAt);
  appendEvent(root, {
    actor,
    event: BATCH_EVENT_STARTED,
    details: {
      batch_id: batchId,
      action: "accept",
      version,
      goals,
      started_at: startedAt,
    },
  });

  const results: BatchItemResult[] = [];

  for (let i = 0; i < goals.length; i += 1) {
    const id = goals[i]!;
    const loc = located[i]!.loc;

    if (!loc.found) {
      results.push({
        goal: id,
        ok: false,
        result: "rejected",
        error_code: "goal_not_found",
        error: `目标 ${id} 不存在（未找到 goal.md）`,
      });
      continue;
    }
    if (loc.version !== version) {
      results.push({
        goal: id,
        ok: false,
        result: "rejected",
        error_code: "version_mismatch",
        error: `目标 ${id} 不属于版本 ${version}（实际：${loc.version ?? "无版本/独立目标/Backlog"}）`,
        pre_status: loc.status,
      });
      continue;
    }

    const preStatus = loc.status;
    const beforeCount = readEvents(root).length;
    try {
      // 单目标门禁唯一入口：与 graph_resolve_accept 同一判定（不传 force/fast_track/statePrep）。
      resolveAccept(root, id, { actor, verdict: "accept" });
    } catch (e) {
      results.push({
        goal: id,
        ok: false,
        result: "rejected",
        error_code: "gate_rejected",
        error: errorText(e),
        pre_status: preStatus,
      });
      continue;
    }

    const afterEvents = readEvents(root);
    const authorizationEvents = afterEvents
      .slice(beforeCount)
      .filter((ev) => ev.goal === id)
      .map((ev) => String(ev.event));
    let postStatus: string | null = null;
    try {
      postStatus = String(loadGoal(findGoalFile(root, id)).meta.status ?? "");
    } catch {
      postStatus = null;
    }

    // 每目标独立的授权记录（注明批次）：事件带 goal，授权者 = 事件 actor。
    appendEvent(root, {
      actor,
      event: BATCH_EVENT_AUTHORIZED,
      goal: id,
      details: {
        batch_id: batchId,
        action: "accept",
        verdict: "accept",
        order: i + 1,
        batch_size: goals.length,
        pre_status: preStatus,
        post_status: postStatus,
        authorization_events: authorizationEvents,
      },
    });
    const authIndex = readEvents(root).length - 1;
    results.push({
      goal: id,
      ok: true,
      result: "accepted",
      pre_status: preStatus,
      post_status: postStatus,
      authorization_event: BATCH_EVENT_AUTHORIZED,
      authorization_event_index: authIndex,
    });
  }

  const completedAt = nowIso();
  const succeeded = results.filter((r) => r.ok).length;
  const failed = results.length - succeeded;
  const counts = { total: results.length, succeeded, failed };
  const completedEvent = appendEvent(root, {
    actor,
    event: BATCH_EVENT_COMPLETED,
    details: {
      batch_id: batchId,
      action: "accept",
      version,
      goals,
      counts,
      results,
      started_at: startedAt,
      completed_at: completedAt,
    },
  });
  const allEvents = readEvents(root);
  const completedIndex = allEvents.length - 1;

  return {
    ok: true,
    kind: "batch",
    action: "accept",
    batch_id: batchId,
    actor,
    version,
    started_at: startedAt,
    completed_at: completedAt,
    goals,
    counts,
    all_ok: failed === 0,
    partial: succeeded > 0 && failed > 0,
    results,
    record_event: { event: completedEvent.event as "batch.completed", index: completedIndex },
  };
}

/* ============================================================================
 * 批次记录回看（只读；事件流为唯一真源）
 * ========================================================================== */

export interface BatchAuthorizationRecord {
  goal: string;
  event_index: number;
  ts: string;
  actor: string;
  batch_id: string;
  action: string | null;
  verdict: string | null;
  order: number | null;
  pre_status: string | null;
  post_status: string | null;
  authorization_events: string[];
}

export interface BatchRecord {
  batch_id: string;
  action: string | null;
  actor: string | null;
  version: string | null;
  goals: string[];
  started_at: string | null;
  completed_at: string | null;
  status: "completed" | "in_progress" | "incomplete";
  counts: { total: number; succeeded: number; failed: number } | null;
  results: BatchItemResult[];
  authorization_records: BatchAuthorizationRecord[];
  trace: {
    event_indices: number[];
    started_index: number | null;
    completed_index: number | null;
    authorization_indices: number[];
  };
}

export interface BatchRecordResult {
  ok: true;
  kind: "batch_record";
  mode: "single" | "list";
  batch_id: string | null;
  found: boolean;
  batch: BatchRecord | null;
  batches: BatchRecord[];
  count: number;
}

function normalizeStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

function normalizeBatchItem(raw: unknown): BatchItemResult | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.goal !== "string") return null;
  const ok = obj.ok === true;
  const out: BatchItemResult = {
    goal: obj.goal,
    ok,
    result: obj.result === "accepted" ? "accepted" : "rejected",
  };
  if (typeof obj.error === "string") out.error = obj.error;
  if (
    obj.error_code === "goal_not_found"
    || obj.error_code === "version_mismatch"
    || obj.error_code === "gate_rejected"
  ) {
    out.error_code = obj.error_code;
  }
  if (typeof obj.pre_status === "string" || obj.pre_status === null) out.pre_status = obj.pre_status;
  if (typeof obj.post_status === "string" || obj.post_status === null) out.post_status = obj.post_status;
  if (obj.authorization_event === BATCH_EVENT_AUTHORIZED) out.authorization_event = BATCH_EVENT_AUTHORIZED;
  if (typeof obj.authorization_event_index === "number") out.authorization_event_index = obj.authorization_event_index;
  return out;
}

function buildBatchRecord(events: readonly GraphEvent[], batchId: string): BatchRecord | null {
  let started: { ev: GraphEvent; index: number } | null = null;
  let completed: { ev: GraphEvent; index: number } | null = null;
  const authorization: BatchAuthorizationRecord[] = [];
  const indices: number[] = [];

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]!;
    if (!BATCH_EVENT_NAMES.includes(String(ev.event))) continue;
    const details = ev.details && typeof ev.details === "object" && !Array.isArray(ev.details) ? ev.details : {};
    if (details.batch_id !== batchId) continue;
    indices.push(i);
    if (ev.event === BATCH_EVENT_STARTED) started = { ev, index: i };
    else if (ev.event === BATCH_EVENT_COMPLETED) completed = { ev, index: i };
    else if (ev.event === BATCH_EVENT_AUTHORIZED && typeof ev.goal === "string") {
      authorization.push({
        goal: ev.goal,
        event_index: i,
        ts: String(ev.ts ?? ""),
        actor: String(ev.actor ?? ""),
        batch_id: batchId,
        action: typeof details.action === "string" ? details.action : null,
        verdict: typeof details.verdict === "string" ? details.verdict : null,
        order: typeof details.order === "number" ? details.order : null,
        pre_status: typeof details.pre_status === "string" ? details.pre_status : null,
        post_status: typeof details.post_status === "string" ? details.post_status : null,
        authorization_events: normalizeStringArray(details.authorization_events),
      });
    }
  }
  if (indices.length === 0) return null;

  const startedDetails = started?.ev.details ?? {};
  const completedDetails = completed?.ev.details ?? {};
  const rawResults = Array.isArray(completedDetails.results) ? completedDetails.results : [];
  const results = rawResults
    .map((item) => normalizeBatchItem(item))
    .filter((item): item is BatchItemResult => item !== null);
  const goals = normalizeStringArray(startedDetails.goals).length > 0
    ? normalizeStringArray(startedDetails.goals)
    : normalizeStringArray(completedDetails.goals);
  let counts: BatchRecord["counts"] = null;
  if (completedDetails.counts && typeof completedDetails.counts === "object" && !Array.isArray(completedDetails.counts)) {
    const c = completedDetails.counts as Record<string, unknown>;
    if (typeof c.total === "number" && typeof c.succeeded === "number" && typeof c.failed === "number") {
      counts = { total: c.total, succeeded: c.succeeded, failed: c.failed };
    }
  }
  if (counts === null && completed) {
    const succeeded = results.filter((r) => r.ok).length;
    counts = { total: results.length, succeeded, failed: results.length - succeeded };
  }
  const status: BatchRecord["status"] = completed ? "completed" : started ? "in_progress" : "incomplete";

  return {
    batch_id: batchId,
    action: typeof startedDetails.action === "string"
      ? startedDetails.action
      : typeof completedDetails.action === "string"
        ? completedDetails.action
        : null,
    actor: started ? String(started.ev.actor ?? "") : completed ? String(completed.ev.actor ?? "") : null,
    version: typeof startedDetails.version === "string"
      ? startedDetails.version
      : typeof completedDetails.version === "string"
        ? completedDetails.version
        : null,
    goals,
    started_at: started ? String(started.ev.ts ?? "") : typeof completedDetails.started_at === "string" ? completedDetails.started_at : null,
    completed_at: completed ? String(completed.ev.ts ?? "") : null,
    status,
    counts,
    results,
    authorization_records: authorization,
    trace: {
      event_indices: indices,
      started_index: started?.index ?? null,
      completed_index: completed?.index ?? null,
      authorization_indices: authorization.map((a) => a.event_index),
    },
  };
}

/** 按 batch_id 回看单个批次；不传 batch_id 时按开始顺序倒序列出全部批次（只读）。 */
export function batchRecord(root: string, opts: { batch_id?: string | null } = {}): BatchRecordResult {
  const events = readEvents(root);
  const requested = typeof opts.batch_id === "string" && opts.batch_id.trim() !== "" ? opts.batch_id.trim() : null;
  if (requested !== null) {
    const record = buildBatchRecord(events, requested);
    if (!record) {
      return {
        ok: true,
        kind: "batch_record",
        mode: "single",
        batch_id: requested,
        found: false,
        batch: null,
        batches: [],
        count: 0,
      };
    }
    return {
      ok: true,
      kind: "batch_record",
      mode: "single",
      batch_id: requested,
      found: true,
      batch: record,
      batches: [record],
      count: 1,
    };
  }
  const ids: string[] = [];
  for (const ev of events) {
    if (!BATCH_EVENT_NAMES.includes(String(ev.event))) continue;
    const id = ev.details?.batch_id;
    if (typeof id === "string" && id.trim() !== "" && !ids.includes(id)) ids.push(id);
  }
  const batches = ids
    .map((id) => buildBatchRecord(events, id))
    .filter((r): r is BatchRecord => r !== null)
    .sort((a, b) => {
      const ia = a.trace.started_index ?? a.trace.event_indices[0] ?? -1;
      const ib = b.trace.started_index ?? b.trace.event_indices[0] ?? -1;
      return ib - ia;
    });
  return {
    ok: true,
    kind: "batch_record",
    mode: "list",
    batch_id: null,
    found: batches.length > 0,
    batch: null,
    batches,
    count: batches.length,
  };
}

/* ============================================================================
 * 读侧汇总：同一版本中适合批量的目标集合（只读投影、零写盘、确定性）
 * ========================================================================== */

export interface BatchCandidateEvidence {
  index: number;
  event: string;
  ts: string;
  actor: string;
}

export interface BatchCandidateItem {
  goal: string;
  title: string;
  status: string;
  reason: string;
  /** 是否可直接作为批量验收候选（review 但有未决异议时为 false：应先裁决异议）。 */
  batch_eligible: boolean;
  basis: Record<string, unknown>;
  evidence: BatchCandidateEvidence[];
}

export interface SharedBlockerGroup {
  key: string;
  kind: "dependency" | "reason";
  label: string;
  goals: string[];
  count: number;
}

export interface BatchVersionCandidates {
  version: string;
  name: string;
  status: string;
  waiting_review: BatchCandidateItem[];
  dispatchable: BatchCandidateItem[];
  blocked: BatchCandidateItem[];
  shared_external_dependencies: SharedBlockerGroup[];
  counts: {
    total: number;
    waiting_review: number;
    dispatchable: number;
    blocked: number;
    shared_external_dependency_groups: number;
  };
}

export interface BatchCandidatesResult {
  ok: true;
  kind: "batch_candidates";
  version: string | null;
  versions: BatchVersionCandidates[];
  total_goals: number;
  actions: typeof BATCH_ACTION_MAP;
  warnings: Array<{ code: string; message: string }>;
}

interface IndexedEvent {
  ev: GraphEvent;
  index: number;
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

function evidenceRef(ev: GraphEvent, index: number): BatchCandidateEvidence {
  return {
    index,
    event: String(ev.event ?? ""),
    ts: String(ev.ts ?? ""),
    actor: String(ev.actor ?? ""),
  };
}

function latestOf(list: IndexedEvent[], predicate: (ev: GraphEvent) => boolean): IndexedEvent | null {
  let latest: IndexedEvent | null = null;
  for (const entry of list) if (predicate(entry.ev)) latest = entry;
  return latest;
}

function pickEvidence(
  list: IndexedEvent[],
  predicate: (entry: IndexedEvent) => boolean,
  limit = 6,
): BatchCandidateEvidence[] {
  const picked = list.filter(predicate).slice(-limit);
  return picked.map((entry) => evidenceRef(entry.ev, entry.index));
}

function buildVersionCandidates(
  version: BoardVersion,
  eventsByGoal: Map<string, IndexedEvent[]>,
  allStatus: Map<string, string>,
): BatchVersionCandidates {
  const waiting_review: BatchCandidateItem[] = [];
  const dispatchable: BatchCandidateItem[] = [];
  const blocked: BatchCandidateItem[] = [];
  const blockerGroups = new Map<string, SharedBlockerGroup>();

  const addBlocker = (key: string, kind: SharedBlockerGroup["kind"], label: string, goal: string): void => {
    const existing = blockerGroups.get(key);
    if (existing) {
      if (!existing.goals.includes(goal)) {
        existing.goals.push(goal);
        existing.goals.sort();
        existing.count = existing.goals.length;
      }
      return;
    }
    blockerGroups.set(key, { key, kind, label, goals: [goal], count: 1 });
  };

  const goals: BoardGoal[] = [...version.goals].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const g of goals) {
    const id = g.id;
    const list = eventsByGoal.get(id) ?? [];

    if (g.status === "review") {
      const flow = latestOf(list, (ev) => FLOW_EVENTS.has(String(ev.event ?? "")));
      const openObjection = flow !== null && flow.ev.event === "review.objected";
      const objection = openObjection && typeof flow?.ev.details?.objection === "string" ? flow.ev.details.objection : "";
      const req = latestOf(list, (ev) => ev.event === "review.requested");
      waiting_review.push({
        goal: id,
        title: g.title,
        status: g.status,
        reason: openObjection
          ? `review 存在未决评审异议${objection ? `：${objection}` : ""}（先裁决异议，再考虑验收）`
          : "处于 review，等待负责人验收裁决（可按单目标或同版本批量验收）",
        batch_eligible: !openObjection,
        basis: {
          status: g.status,
          criteria_count: g.criteria_count ?? 0,
          open_objection: openObjection,
          objection: objection || null,
          objection_event_index: openObjection ? flow!.index : null,
          review_requested_index: req?.index ?? null,
          last_flow_event_index: flow?.index ?? null,
          last_flow_event: flow ? String(flow.ev.event) : null,
        },
        evidence: pickEvidence(
          list,
          (e) =>
            (flow !== null && e.index === flow.index)
            || e.ev.event === "review.requested"
            || (e.ev.event === "attempt.results_written")
            || (e.ev.event === "goal.transition" && String(e.ev.details?.to ?? "") === "review"),
        ),
      });
      continue;
    }

    if (g.status === "planning" || g.status === "collecting" || g.status === "ready") {
      const criteriaEvent = latestOf(list, (ev) => ev.event === "criteria.confirmed");
      const criteriaReady =
        (g.criteria_count ?? 0) >= 1
        && g.rules_snapshot !== null
        && g.rules_snapshot !== undefined
        && String(g.rules_snapshot) !== ""
        && criteriaEvent !== null;
      const deps = Array.isArray(g.depends_on) ? g.depends_on : [];
      const depsOk = deps.every((dep) => allStatus.get(dep) === "delivered");
      if (criteriaReady && depsOk) {
        const reasons: string[] = [];
        if (deps.length > 0) reasons.push(`前置目标已交付：${deps.join("、")}`);
        reasons.push(`判据已确认（${g.criteria_count ?? 0} 条）`);
        dispatchable.push({
          goal: id,
          title: g.title,
          status: g.status,
          reason: reasons.join("；"),
          batch_eligible: false,
          basis: {
            status: g.status,
            criteria_count: g.criteria_count ?? 0,
            rules_snapshot: g.rules_snapshot ?? null,
            criteria_confirmed_index: criteriaEvent.index,
            depends_on: deps,
            depends_on_status: Object.fromEntries(deps.map((dep) => [dep, allStatus.get(dep) ?? "missing"])),
          },
          evidence: pickEvidence(
            list,
            (e) => e.ev.event === "criteria.confirmed" || e.ev.event === "goal.transition" || e.ev.event === "goal.created",
          ),
        });
      }
      continue;
    }

    if (g.status === "blocked") {
      const blockedEvent = latestOf(
        list,
        (ev) => ev.event === "goal.transition" && String(ev.details?.to ?? "") === "blocked",
      );
      const transitionReason = typeof blockedEvent?.ev.details?.reason === "string" ? blockedEvent.ev.details.reason : "";
      const reason = String(g.blocked_reason ?? transitionReason ?? "").trim() || "未记录阻塞原因";
      const blockedFrom =
        typeof g.blocked_from === "string" && g.blocked_from !== "" ? g.blocked_from : null;
      const deps = Array.isArray(g.depends_on) ? g.depends_on : [];
      blocked.push({
        goal: id,
        title: g.title,
        status: g.status,
        reason,
        batch_eligible: false,
        basis: {
          status: g.status,
          blocked_reason: reason,
          blocked_from: blockedFrom,
          blocked_event_index: blockedEvent?.index ?? null,
          depends_on: deps,
          depends_on_status: Object.fromEntries(deps.map((dep) => [dep, allStatus.get(dep) ?? "missing"])),
        },
        evidence: blockedEvent
          ? [evidenceRef(blockedEvent.ev, blockedEvent.index)]
          : pickEvidence(list, (e) => e.ev.event === "goal.transition"),
      });

      for (const dep of deps) {
        if (allStatus.get(dep) !== "delivered") {
          addBlocker(`dependency:${dep}`, "dependency", `共同前置依赖 ${dep} 尚未交付`, id);
        }
      }
      const reasonKey = normalizeBlockedReason(reason);
      if (reasonKey !== "" && reasonKey !== "未记录阻塞原因") {
        addBlocker(`reason:${reasonKey}`, "reason", `相同阻塞原因：${reasonKey}`, id);
      }
    }
  }

  const shared_external_dependencies = [...blockerGroups.values()]
    .filter((group) => group.goals.length >= 2)
    .sort((a, b) => (a.kind === b.kind ? a.key.localeCompare(b.key) : a.kind.localeCompare(b.kind)));

  return {
    version: version.slug,
    name: version.name,
    status: version.status,
    waiting_review,
    dispatchable,
    blocked,
    shared_external_dependencies,
    counts: {
      total: goals.length,
      waiting_review: waiting_review.length,
      dispatchable: dispatchable.length,
      blocked: blocked.length,
      shared_external_dependency_groups: shared_external_dependencies.length,
    },
  };
}

/**
 * 只读汇总同一版本（或全部版本）中适合批量处理的目标集合。
 * 纯投影：不写盘、不产生事件、输出不含读取时刻（同一状态重复调用逐字段相同）。
 */
export function batchCandidates(
  root: string,
  opts: { version?: string | null } = {},
): BatchCandidatesResult {
  const requested =
    typeof opts.version === "string" && opts.version.trim() !== "" ? opts.version.trim() : null;
  if (requested !== null && !isVersionSlug(requested)) {
    throw new GraphError(`批量候选查询的 version 非法：${requested}`);
  }
  const events = readEvents(root);
  const eventsByGoal = new Map<string, IndexedEvent[]>();
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]!;
    if (!ev.goal) continue;
    const id = String(ev.goal);
    const arr = eventsByGoal.get(id) ?? [];
    arr.push({ ev, index: i });
    eventsByGoal.set(id, arr);
  }

  const allStatus = new Map<string, string>();
  try {
    for (const file of listGoalFiles(root, { includeArchived: true })) {
      try {
        const meta = loadGoal(file).meta as Record<string, unknown>;
        if (typeof meta?.id === "string" && typeof meta?.status === "string") allStatus.set(meta.id, meta.status);
      } catch {
        /* 坏文件忽略（validate 管） */
      }
    }
  } catch {
    /* 读取失败保持空表：前置按未满足处理 */
  }

  const board = boardProjection(root, { events });
  for (const version of board.versions) {
    for (const g of version.goals) allStatus.set(g.id, g.status);
  }

  let versions = board.versions;
  if (requested !== null) {
    versions = board.versions.filter((v) => v.slug === requested);
    if (versions.length === 0) throw new GraphError(`版本不存在：${requested}`);
  }

  const sections = versions.map((version) => buildVersionCandidates(version, eventsByGoal, allStatus));
  return {
    ok: true,
    kind: "batch_candidates",
    version: requested,
    versions: sections,
    total_goals: sections.reduce((sum, section) => sum + section.counts.total, 0),
    actions: BATCH_ACTION_MAP,
    warnings: [],
  };
}
