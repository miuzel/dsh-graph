/**
 * g-700（v1.6.0-D）：统一用户决策中心（只读队列投影）。
 *
 * 断言面走正式入口 `decisionCenter(root)`（host 工具 `graph_decision_center` 的同一实现）、
 * 真实事件写入 API（createGoal / setCriteria / transition / requestAcceptReview / resolveAccept /
 * reportStatus / appendEvent）与宿主 HTTP 入口 GET /api/dsh-graph/decisions。
 *
 * 覆盖：
 *  1. 队列来源：目标验收（review）、未决评审异议（review.objected）、执行阻塞（blocked）、
 *     关照升级（humanLocked）；每项带类型/目标/标题/原因依据/可追溯事件证据/编号/可选项；
 *     可选项只指向既有正式工具，且参数覆盖目标工具 schema 的必填项。
 *  2. 普通活动与进展（in_progress 正常执行 / 状态汇报 / 等待中的巡检 / 其他状态）不进入队列；
 *     空队列明确返回 count=0、empty=true。
 *  3. 处理结果落回既有记录：accept/object/rework/unblock/care 解锁后待办消失；未处理刷新后保留；
 *     同一 goal+类型只有一条（多任务合并）；重复读取确定性。
 *  4. 只读 + 人工 gate：调用不写盘、不产生事件、不自动裁决；机器证据不能让 review 项消失。
 *  5. 真实工具入口与 HTTP 只读入口（GET 200 / POST 405 / 未认证 401）。
 *  6. 负向对照（dist 私有副本真实变异）：把普通活动放进队列 / 机器证据替用户裁决 / 已处理仍出现 ⇒ 判红。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  init,
  createGoal,
  setCriteria,
  transition,
  resolveAccept,
  requestAcceptReview,
  reportStatus,
  findGoalFile,
  loadGoal,
  saveGoal,
  boardProjection,
} from "../ops.ts";
import { appendEvent, readEvents } from "../events.ts";
import {
  decisionCenter,
  DECISION_KINDS,
  DECISION_KIND_LABELS,
  type DecisionQueueResult,
} from "../decisions.ts";
import { goalDelta } from "../delta.ts";
import { apply } from "../../dist/index.js";
import { createRegisterStub, entryHandler, ownerConnectionStub, OWNER_HEADER } from "./_http-auth-harness.ts";

const repoRoot = join(import.meta.dirname, "../..");
const DIST = join(repoRoot, "dist");
const TMP_ROOT = join(repoRoot, "tmp");
const ACTOR = "human:test";

function makeRoot(): string {
  mkdirSync(tmpdir(), { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-g700-"));
  init(dir);
  return dir;
}

function withRoot(fn: (root: string) => void | Promise<void>): Promise<void> | void {
  const root = makeRoot();
  try {
    const out = fn(root);
    if (out && typeof (out as Promise<void>).then === "function") {
      return (out as Promise<void>).finally(() => rmSync(root, { recursive: true, force: true }));
    }
  } catch (e) {
    rmSync(root, { recursive: true, force: true });
    throw e;
  }
  rmSync(root, { recursive: true, force: true });
}

function versionGoal(root: string, title: string): string {
  return createGoal(root, { title, version: "v-decision", actor: ACTOR });
}

/** 把目标推进到 review（真实状态机 + 判据确认）。 */
function toReview(root: string, id: string): void {
  setCriteria(root, id, ["判据一"], ACTOR);
  transition(root, id, "in_progress", { actor: ACTOR });
  transition(root, id, "review", { actor: ACTOR });
}

/** 造一个真实的 in_progress 执行 attempt（attempt.md + attempt.started）。 */
function makeAttempt(root: string, goal: string, attempt = "att-001", child = "child-1"): void {
  const goalDir = dirname(findGoalFile(root, goal));
  mkdirSync(join(goalDir, "attempts", attempt), { recursive: true });
  saveGoal(join(goalDir, "attempts", attempt, "attempt.md"), {
    meta: {
      id: attempt,
      goal,
      status: "in_progress",
      result: "pending",
      child_id: child,
      started_at: "2026-12-18T00:00:00+08:00",
      baseline_commit: "abc123",
      status_line: "执行中",
      status_state: "working",
    },
    body: "",
  } as any);
  appendEvent(root, { actor: `agent:${child}`, event: "attempt.started", goal, details: { attempt, child } });
}

function careTask(goal: string, child: string, attempt: string, extra: Record<string, unknown> = {}) {
  return {
    child,
    attempt,
    goal,
    bindingVersion: 1,
    startedAt: 1000,
    lastProgressAt: null,
    lastProgressFingerprint: null,
    stagnantRounds: 3,
    humanLocked: true,
    humanReason: "no_progress_limit",
    lastCareAt: null,
    frozenRemainingMs: null,
    scheduleDueAt: null,
    remindersSent: 3,
    awaitingReply: false,
    ...extra,
  };
}

/** 追加一条真实形状的 care_state 快照事件（host 只在 care.* 事件 details.care_state 里持久化）。 */
function appendCareSnapshot(
  root: string,
  opts: { tasks?: unknown[]; dormant?: unknown[]; version?: number; rootPath?: string },
): void {
  appendEvent(root, {
    actor: "system:care",
    event: "care.outcome",
    details: {
      care_state: {
        version: opts.version ?? 1,
        root: opts.rootPath ?? root,
        supervisor: "supervisor:test",
        group: { paused: false, escalated: false, revision: 1 },
        tasks: opts.tasks ?? [],
        dormant: opts.dormant ?? [],
        inspections: [],
        runs: [],
        transportFailures: 0,
        lastOutcome: null,
        seq: 1,
        disciplineSeen: null,
      },
    },
  });
}

function listFilesRecursive(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...listFilesRecursive(p, base));
    else out.push(p.slice(base.length + 1));
  }
  return out.sort();
}

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of listFilesRecursive(root)) out[rel] = readFileSync(join(root, rel), "utf8");
  return out;
}

/** 取真实注册工具定义（含 schema.required / properties）用于校验可选项只指向既有正式工具。 */
function captureRegistered(): Map<string, any> {
  const scope = mkdtempSync(join(tmpdir(), "dsh-graph-g700-reg-"));
  init(scope);
  const registered = new Map<string, any>();
  const ctx: any = {
    get: () => undefined,
    effect: (fn: () => unknown) => fn(),
    tools: {
      register: (def: any) => { registered.set(def.name, def); return () => {}; },
      get: () => ({}),
    },
  };
  try {
    apply(ctx, { root: scope });
  } finally {
    try { rmSync(scope, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return registered;
}

const REGISTERED = captureRegistered();

const FLOW_EVENTS = new Set([
  "review.objected",
  "review.requested",
  "review.passed",
  "review.fast_track",
  "goal.transition",
  "criteria.confirmed",
  "description.confirmed",
]);

function latestFlow(root: string, goal: string): string | null {
  let hit: string | null = null;
  for (const ev of readEvents(root)) {
    if (ev.goal !== goal) continue;
    if (FLOW_EVENTS.has(ev.event)) hit = ev.event;
  }
  return hit;
}

function latestCareLockedGoals(root: string): Set<string> {
  const events = readEvents(root);
  let state: any = null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (!String(ev.event ?? "").startsWith("care.")) continue;
    const cs = (ev.details as any)?.care_state;
    if (cs && typeof cs === "object" && !Array.isArray(cs)) { state = cs; break; }
  }
  const out = new Set<string>();
  if (!state) return out;
  for (const raw of [...(Array.isArray(state.tasks) ? state.tasks : []), ...(Array.isArray(state.dormant) ? state.dormant : [])]) {
    if (raw && typeof raw === "object" && raw.humanLocked === true && typeof raw.goal === "string" && raw.goal) out.add(raw.goal);
  }
  return out;
}

function goalStatuses(root: string): Map<string, string> {
  const board = boardProjection(root);
  const map = new Map<string, string>();
  for (const g of [...board.versions.flatMap((v) => v.goals), ...board.standalone, ...board.backlog]) {
    map.set(g.id, g.status);
  }
  return map;
}

/**
 * 队列不变量（真实输出与变异体共用）：
 *  · 结构完整、编号连续、goal+kind 唯一；
 *  · 条目类型与当前目标状态必然一致（普通活动状态不得进入队列）；
 *  · 证据下标可回到事件流核对；
 *  · 可选项只指向真实注册的既有正式工具，required 必须由 args + needs 覆盖。
 */
function queueProblems(root: string, queue: DecisionQueueResult): string[] {
  const problems: string[] = [];
  const events = readEvents(root);
  const statuses = goalStatuses(root);
  const careLocked = latestCareLockedGoals(root);
  if (queue?.ok !== true || queue?.kind !== "decision_center" || queue?.version !== 1) {
    problems.push(`顶层形状非法：${JSON.stringify({ ok: queue?.ok, kind: (queue as any)?.kind, version: queue?.version })}`);
  }
  if (!Array.isArray(queue.items)) return [...problems, "items 不是数组"];
  if (queue.count !== queue.items.length) problems.push(`count=${queue.count} ≠ items.length=${queue.items.length}`);
  if (queue.empty !== (queue.items.length === 0)) problems.push("empty 标志与 items 不一致");
  if (!queue.empty && queue.count === 0) problems.push("非空队列 count 不得为 0");
  const byKindSum = DECISION_KINDS.reduce((n, k) => n + Number(queue.by_kind?.[k] ?? 0), 0);
  if (byKindSum !== queue.items.length) problems.push(`by_kind 合计 ${byKindSum} ≠ 条目数 ${queue.items.length}`);
  if (Object.keys(queue.by_kind ?? {}).sort().join(",") !== [...DECISION_KINDS].sort().join(",")) problems.push("by_kind 键集合必须恰为闭集类型");
  const seenId = new Set<string>();
  const seenKey = new Set<string>();
  queue.items.forEach((item, i) => {
    if (item.seq !== i + 1) problems.push(`${item.id}: seq=${item.seq} ≠ ${i + 1}`);
    if (!item.id || seenId.has(item.id)) problems.push(`条目 id 缺失或重复：${item.id}`);
    seenId.add(item.id);
    const key = `${item.goal}\u0000${item.kind}`;
    if (seenKey.has(key)) problems.push(`同一 goal+类型重复堆积：${item.goal} / ${item.kind}`);
    seenKey.add(key);
    if (!DECISION_KINDS.includes(item.kind)) problems.push(`${item.id}: 未知类型 ${item.kind}`);
    if (DECISION_KIND_LABELS[item.kind] && (item.kind_label_zh !== DECISION_KIND_LABELS[item.kind].zh || item.kind_label_en !== DECISION_KIND_LABELS[item.kind].en)) {
      problems.push(`${item.id}: 类型文案与真源不一致`);
    }
    if (!item.title || !item.reason || !item.basis || typeof item.basis !== "object") problems.push(`${item.id}: 缺标题/原因/依据`);
    if (!Array.isArray(item.evidence) || item.evidence.length === 0) problems.push(`${item.id}: 缺可追溯事件证据`);
    for (const ref of item.evidence ?? []) {
      const ev = events[ref.index];
      if (!ev) { problems.push(`${item.id}: 证据下标 ${ref.index} 越界`); continue; }
      if (String(ev.event ?? "") !== ref.event || String(ev.actor ?? "") !== ref.actor || String(ev.ts ?? "") !== ref.ts) {
        problems.push(`${item.id}: 证据下标 ${ref.index} 与事件流不一致`);
      }
    }
    const status = statuses.get(item.goal);
    if (!status) problems.push(`${item.id}: 目标 ${item.goal} 不在看板上（已归档/删除不应入队）`);
    if (item.kind === "goal_acceptance" || item.kind === "review_objection") {
      if (status !== "review") problems.push(`${item.id}: 类型 ${item.kind} 却对应状态 ${status}（普通活动不得入队）`);
      const flow = latestFlow(root, item.goal);
      if (item.kind === "review_objection" && flow !== "review.objected") problems.push(`${item.id}: 声称未决异议但最近决定流事件是 ${flow}`);
      if (item.kind === "goal_acceptance" && flow === "review.objected") problems.push(`${item.id}: 未决异议被误报为普通验收`);
    }
    if (item.kind === "execution_blocked" && status !== "blocked") problems.push(`${item.id}: 阻塞项对应状态 ${status}`);
    if (item.kind === "care_escalation") {
      if (status === "delivered" || status === "draft") problems.push(`${item.id}: 关照升级项对应状态 ${status}（已处理/陈旧不应入队）`);
      if (!careLocked.has(item.goal)) problems.push(`${item.id}: 最新 care_state 无 humanLocked 任务却进入队列`);
      if (item.basis?.human_locked !== true) problems.push(`${item.id}: care 项缺 human_locked=true 依据`);
    }
    if (!Array.isArray(item.options) || item.options.length === 0) problems.push(`${item.id}: 缺可选项/动作`);
    for (const opt of item.options ?? []) {
      if (opt.requires_human !== true) problems.push(`${item.id}/${opt.id}: requires_human 必须为 true`);
      if (!opt.label || !opt.label_en) problems.push(`${item.id}/${opt.id}: 缺 zh/en 文案`);
      const def = REGISTERED.get(opt.tool);
      if (!def) { problems.push(`${item.id}/${opt.id}: 动作指向未注册工具 ${opt.tool}`); continue; }
      if (opt.tool === "graph_decision_center") problems.push(`${item.id}/${opt.id}: 动作不得递归指向本队列`);
      const props = Object.keys(def.parameters?.properties ?? {});
      const required = Array.isArray(def.parameters?.required) ? def.parameters.required : [];
      const supplied = new Set([...Object.keys(opt.args ?? {}), ...(Array.isArray(opt.needs) ? opt.needs : [])]);
      for (const k of Object.keys(opt.args ?? {})) {
        if (!props.includes(k)) problems.push(`${item.id}/${opt.id}: args 含 ${opt.tool} 未声明参数 ${k}`);
      }
      for (const k of opt.needs ?? []) {
        if (!props.includes(k)) problems.push(`${item.id}/${opt.id}: needs 含 ${opt.tool} 未声明参数 ${k}`);
        if (Object.hasOwn(opt.args ?? {}, k)) problems.push(`${item.id}/${opt.id}: 参数 ${k} 同时出现在 args 与 needs`);
      }
      for (const k of required) {
        if (!supplied.has(k)) problems.push(`${item.id}/${opt.id}: 缺少 ${opt.tool} 必填参数 ${k}`);
      }
    }
  });
  return problems;
}

/** 待裁决来源是否被漏报：review / blocked / care humanLocked 都必须出现在队列里（同 goal 至多按类型）。 */
function missingPendingProblems(root: string, queue: DecisionQueueResult): string[] {
  const statuses = goalStatuses(root);
  const ids = new Set(queue.items.map((i) => `${i.goal}:${i.kind}`));
  const problems: string[] = [];
  for (const [goal, status] of statuses) {
    if (status === "review") {
      const kind = latestFlow(root, goal) === "review.objected" ? "review_objection" : "goal_acceptance";
      if (!ids.has(`${goal}:${kind}`)) problems.push(`漏报 review 待裁决：${goal}:${kind}`);
    }
    if (status === "blocked" && !ids.has(`${goal}:execution_blocked`)) problems.push(`漏报执行阻塞：${goal}`);
  }
  for (const goal of latestCareLockedGoals(root)) {
    if (statuses.get(goal) && statuses.get(goal) !== "delivered" && statuses.get(goal) !== "draft" && !ids.has(`${goal}:care_escalation`)) {
      problems.push(`漏报关照升级：${goal}`);
    }
  }
  // 没有任何待裁决目标时队列必须为空（普通活动不得入队）
  const anyPending = queue.items.length > 0;
  if (!anyPending && queue.empty !== true) problems.push("空队列必须显式 empty=true");
  return problems;
}

/* ============================================================================
 * ① 队列来源 + 条目形状 + 动作映射
 * ========================================================================== */

test("g-700 ① 四类待裁决事项集中成一个队列：类型/依据/证据/编号/可选项与排序", () => {
  withRoot((root) => {
    // 1) 目标验收（review，可 accept/object）
    const gAccept = versionGoal(root, "待验收目标");
    toReview(root, gAccept);
    requestAcceptReview(root, gAccept, "human:gui");

    // 2) 评审异议（review + 未决 review.objected）
    const gObj = versionGoal(root, "有异议的目标");
    toReview(root, gObj);
    requestAcceptReview(root, gObj, "human:gui");
    resolveAccept(root, gObj, { actor: "human:gui", verdict: "object", objection: "证据不足，需要补测试" });

    // 3) 执行阻塞（blocked，带原因与原状态）
    const gBlocked = versionGoal(root, "阻塞目标");
    setCriteria(root, gBlocked, ["判据一"], ACTOR);
    transition(root, gBlocked, "in_progress", { actor: ACTOR });
    transition(root, gBlocked, "blocked", { actor: ACTOR, reason: "需要确认目标环境" });

    // 4) 关照升级（care_state humanLocked）
    const gCare = versionGoal(root, "关照升级目标");
    setCriteria(root, gCare, ["判据一"], ACTOR);
    transition(root, gCare, "in_progress", { actor: ACTOR });
    makeAttempt(root, gCare, "att-007", "child-care-1");
    appendCareSnapshot(root, {
      tasks: [
        careTask(gCare, "child-care-1", "att-007", { humanReason: "no_progress_limit" }),
        // 非锁定任务不得产生条目
        careTask(gCare, "child-other", "att-008", { humanLocked: false, humanReason: null, stagnantRounds: 1, remindersSent: 1 }),
      ],
    });

    // 普通活动：in_progress 正常执行 + 状态汇报（不得入队）
    const gNormal = versionGoal(root, "正常执行目标");
    setCriteria(root, gNormal, ["判据一"], ACTOR);
    transition(root, gNormal, "in_progress", { actor: ACTOR });
    makeAttempt(root, gNormal, "att-001", "child-normal");
    reportStatus(root, gNormal, "att-001", "正在实现", "agent:child-normal", "working");

    const queue = decisionCenter(root);
    assert.deepEqual(queueProblems(root, queue), [], "队列结构/来源/动作不变量必须全绿");
    assert.deepEqual(missingPendingProblems(root, queue), [], "所有待裁决来源都必须被报出");

    // 排序优先级：review_objection → goal_acceptance → execution_blocked → care_escalation
    assert.deepEqual(queue.items.map((i) => i.kind), [
      "review_objection", "goal_acceptance", "execution_blocked", "care_escalation",
    ]);
    assert.deepEqual(queue.items.map((i) => i.seq), [1, 2, 3, 4]);
    assert.equal(queue.count, 4);
    assert.equal(queue.empty, false);
    assert.equal(queue.by_kind.review_objection, 1);
    assert.equal(queue.by_kind.goal_acceptance, 1);
    assert.equal(queue.by_kind.execution_blocked, 1);
    assert.equal(queue.by_kind.care_escalation, 1);
    assert.equal(queue.items.some((i) => i.goal === gNormal), false, "普通 in_progress 活动不得进入决策队列");

    // 目标验收：依据 + 选项指向既有正式工具
    const acceptItem = queue.items.find((i) => i.kind === "goal_acceptance")!;
    assert.equal(acceptItem.goal, gAccept);
    assert.equal(acceptItem.title, "待验收目标");
    assert.equal(acceptItem.basis.status, "review");
    assert.equal((acceptItem.basis.review_requested as any).actor, "human:gui");
    assert.ok(acceptItem.options.some((o) => o.tool === "graph_resolve_accept" && o.args.verdict === "accept"));
    assert.ok(acceptItem.options.some((o) => o.tool === "graph_resolve_accept" && o.args.verdict === "object" && o.needs.includes("objection")));
    assert.ok(acceptItem.options.some((o) => o.tool === "graph_transition" && o.args.to === "in_progress"));
    assert.ok(acceptItem.evidence.some((e) => e.event === "review.requested"));

    // 评审异议：依据带 objection 文本与事件下标
    const objItem = queue.items.find((i) => i.kind === "review_objection")!;
    assert.equal(objItem.goal, gObj);
    assert.match(objItem.reason, /证据不足，需要补测试/);
    assert.equal(objItem.basis.objection, "证据不足，需要补测试");
    // g-739（G-001 新契约）：force 仅限人工授权通道，公开工具已无 force 参数 ⇒ 队列不得再给出 force 选项。
    assert.equal(objItem.options.some((o) => o.args.force === true), false, "g-739：决策中心不得再提供 force 选项（公开 force 入口已删除）");
    assert.ok(objItem.options.some((o) => o.tool === "graph_resolve_accept" && o.args.verdict === "accept"));
    assert.ok(objItem.options.some((o) => o.tool === "graph_transition" && o.args.to === "in_progress"));
    const objRef = objItem.evidence.find((e) => e.event === "review.objected")!;
    assert.equal((objRef.details as any).objection, "证据不足，需要补测试");

    // 执行阻塞：依据带原因与原状态；解除阻塞回到原状态
    const blockedItem = queue.items.find((i) => i.kind === "execution_blocked")!;
    assert.equal(blockedItem.goal, gBlocked);
    assert.match(blockedItem.reason, /需要确认目标环境/);
    assert.equal(blockedItem.basis.blocked_from, "in_progress");
    assert.ok(blockedItem.options.some((o) => o.tool === "graph_transition" && o.args.to === "in_progress"));
    assert.ok(blockedItem.options.some((o) => o.tool === "graph_postpone_goal"));

    // 关照升级：合并同目标锁定任务、带 child/attempt 与人工裁决动作
    const careItem = queue.items.find((i) => i.kind === "care_escalation")!;
    assert.equal(careItem.goal, gCare);
    assert.match(careItem.reason, /人工裁决/);
    assert.equal((careItem.basis.tasks as any[]).length, 1, "非 humanLocked 任务不得出现在 care 项依据里");
    assert.equal((careItem.basis.tasks as any[])[0].child, "child-care-1");
    assert.ok(careItem.options.some((o) => o.tool === "graph_message_subagent" && o.args.child_id === "child-care-1" && o.needs.includes("message")));
    assert.ok(careItem.options.some((o) => o.tool === "graph_abandon_attempt" && o.args.attempt === "att-007" && o.needs.includes("reason")));
    assert.ok(careItem.options.some((o) => o.tool === "graph_postpone_goal"));
  });
});

/* ============================================================================
 * ② 普通活动不进入队列 / 空队列
 * ========================================================================== */

test("g-700 ② 普通活动与进展不进入队列；空队列明确返回空（只读、确定性）", () => {
  withRoot((root) => {
    // in_progress 正常执行 + attempt + 状态汇报
    const gRun = versionGoal(root, "正常执行中");
    setCriteria(root, gRun, ["判据一"], ACTOR);
    transition(root, gRun, "in_progress", { actor: ACTOR });
    makeAttempt(root, gRun, "att-001", "child-run");
    reportStatus(root, gRun, "att-001", "正在跑测试", "agent:child-run", "working");
    // 等待回复中的关照任务（未 humanLocked、未升级）：不是用户决策
    appendCareSnapshot(root, {
      tasks: [
        careTask(gRun, "child-run", "att-001", {
          humanLocked: false, humanReason: null, stagnantRounds: 1, remindersSent: 1, awaitingReply: true,
        }),
      ],
    });
    // 已交付目标 / 规划中目标 / backlog 草稿
    const gDelivered = versionGoal(root, "已交付目标");
    toReview(root, gDelivered);
    requestAcceptReview(root, gDelivered, "human:gui");
    resolveAccept(root, gDelivered, { actor: "human:gui", verdict: "accept" });
    versionGoal(root, "规划中目标");
    createGoal(root, { title: "Backlog 草稿", actor: ACTOR });

    const before = snapshot(root);
    const evBefore = readEvents(root).length;
    const queue = decisionCenter(root);
    assert.equal(queue.count, 0, `队列必须为空，实得：${queue.items.map((i) => `${i.goal}:${i.kind}`).join(",")}`);
    assert.equal(queue.empty, true);
    assert.deepEqual(queue.items, []);
    assert.deepEqual(queue.by_kind, { review_objection: 0, goal_acceptance: 0, execution_blocked: 0, care_escalation: 0 });
    assert.deepEqual(queueProblems(root, queue), []);
    assert.deepEqual(missingPendingProblems(root, queue), []);
    assert.ok(queue.normal.goals >= 4, "正常活动只在 normal.goals 计数，不逐条进入队列");

    // 确定性：重复调用逐字段相同
    assert.deepEqual(decisionCenter(root), queue, "重复读取必须逐字段相同（未处理项刷新后保留）");

    // 只读：不写盘、不产生事件
    assert.deepEqual(snapshot(root), before, "decisionCenter 不得写盘（文件逐字节不变）");
    assert.equal(readEvents(root).length, evBefore, "decisionCenter 不得追加事件");
  });
});

/* ============================================================================
 * ③ 状态语义：已处理消失、未处理保留、不重复堆积、空队列
 * ========================================================================== */

test("g-700 ③ 已处理项消失 / 未处理项保留 / 同一事项不重复堆积 / 空队列", () => {
  withRoot((root) => {
    // —— 目标验收：未处理保留，accept 后消失 ——
    const gAccept = versionGoal(root, "验收后消失");
    toReview(root, gAccept);
    assert.deepEqual(decisionCenter(root).items.map((i) => `${i.goal}:${i.kind}`), [`${gAccept}:goal_acceptance`]);
    requestAcceptReview(root, gAccept, "human:gui");
    requestAcceptReview(root, gAccept, "human:gui"); // 多条 review.requested 不得堆积
    const beforeAccept = decisionCenter(root);
    assert.equal(beforeAccept.items.filter((i) => i.goal === gAccept).length, 1, "同一 goal+类型只一条");
    assert.equal(beforeAccept.items[0].kind, "goal_acceptance", "多条 review.requested 不制造异议");
    resolveAccept(root, gAccept, { actor: "human:gui", verdict: "accept" });
    assert.equal(goalStatuses(root).get(gAccept), "delivered");
    const afterAccept = decisionCenter(root);
    assert.equal(afterAccept.items.some((i) => i.goal === gAccept), false, "已接受交付后待办必须消失");
    assert.equal(afterAccept.empty, true);

    // —— 评审异议：object 后从验收变异议；打回返工后消失 ——
    const gObj = versionGoal(root, "异议后处理");
    toReview(root, gObj);
    resolveAccept(root, gObj, { actor: "human:gui", verdict: "object", objection: "需要补充" });
    const withObj = decisionCenter(root);
    assert.deepEqual(withObj.items.map((i) => `${i.goal}:${i.kind}`), [`${gObj}:review_objection`]);
    transition(root, gObj, "in_progress", { actor: "human:gui", reason: "按异议返工" });
    assert.equal(decisionCenter(root).items.some((i) => i.goal === gObj), false, "打回返工后异议项消失");

    // —— 执行阻塞：解除后消失 ——
    const gBlocked = versionGoal(root, "阻塞后解除");
    setCriteria(root, gBlocked, ["判据一"], ACTOR);
    transition(root, gBlocked, "in_progress", { actor: ACTOR });
    transition(root, gBlocked, "blocked", { actor: ACTOR, reason: "缺环境" });
    assert.deepEqual(decisionCenter(root).items.map((i) => `${i.goal}:${i.kind}`), [`${gBlocked}:execution_blocked`]);
    transition(root, gBlocked, "in_progress", { actor: ACTOR });
    assert.equal(decisionCenter(root).items.some((i) => i.goal === gBlocked), false, "解除阻塞后项消失");

    // —— 关照升级：同目标多个锁定任务只一条；新快照解锁后消失 ——
    const gCare = versionGoal(root, "关照解锁");
    setCriteria(root, gCare, ["判据一"], ACTOR);
    transition(root, gCare, "in_progress", { actor: ACTOR });
    appendCareSnapshot(root, {
      tasks: [
        careTask(gCare, "child-a", "att-001", { humanReason: "no_progress_limit" }),
        careTask(gCare, "child-b", "att-002", { humanReason: "no_response_limit" }),
      ],
    });
    const careQueue = decisionCenter(root);
    const careItems = careQueue.items.filter((i) => i.goal === gCare);
    assert.equal(careItems.length, 1, "同 goal+类型只一条（多个锁定任务合并）");
    assert.equal((careItems[0].basis.tasks as any[]).length, 2);
    assert.ok(careItems[0].options.some((o) => o.tool === "graph_message_subagent" && o.args.child_id === "child-a"));
    assert.ok(careItems[0].options.some((o) => o.tool === "graph_message_subagent" && o.args.child_id === "child-b"));
    // 新快照：任务已不再 humanLocked ⇒ 已处理消失
    appendCareSnapshot(root, {
      tasks: [
        careTask(gCare, "child-a", "att-001", { humanLocked: false, humanReason: null, stagnantRounds: 0, remindersSent: 0 }),
      ],
    });
    assert.equal(decisionCenter(root).items.some((i) => i.goal === gCare), false, "解锁后关照项消失");
    assert.equal(decisionCenter(root).empty, true, "全部处理后队列明确返回空");
  });
});

/* ============================================================================
 * ④ 只读 + 机器证据不能替用户裁决
 * ========================================================================== */

test("g-700 ④ 机器证据不能替用户裁决：只读取、不写盘、不自动 accept；人工裁决后才落地", () => {
  withRoot((root) => {
    const g = versionGoal(root, "证据齐全但待裁决");
    toReview(root, g);
    requestAcceptReview(root, g, "human:gui");
    // 机器证据/评审事实（不是人工裁决）
    appendEvent(root, { actor: "supervisor:test", event: "attempt.results_written", goal: g, details: { attempt: "att-001" } });
    appendEvent(root, { actor: "agent:child", event: "attempt.status_reported", goal: g, details: { attempt: "att-001", status: "tests passed", state: "done" } });
    const filesBefore = snapshot(root);
    const eventsBefore = readEvents(root).length;

    const q1 = decisionCenter(root);
    assert.deepEqual(q1.items.map((i) => `${i.goal}:${i.kind}`), [`${g}:goal_acceptance`], "证据齐全不等于人工裁决：项必须保留");
    assert.equal(q1.items[0].options.every((o) => o.requires_human === true), true, "所有动作必须由人显式确认");
    assert.equal(q1.items[0].options.some((o) => o.tool === "graph_decision_center"), false);
    assert.deepEqual(snapshot(root), filesBefore, "队列读取不得写盘");
    assert.equal(readEvents(root).length, eventsBefore, "队列读取不得追加事件");
    // 重复读取：仍待裁决、无变化
    assert.deepEqual(decisionCenter(root), q1);
    assert.equal(goalStatuses(root).get(g), "review", "机器证据后仍是 review，未自动交付");
    assert.equal(readEvents(root).some((e) => e.event === "review.passed"), false, "不得产生 review.passed");

    // 人工显式 accept 后才从队列消失（既有门禁 + 留痕）
    resolveAccept(root, g, { actor: "human:owner", verdict: "accept" });
    assert.equal(goalStatuses(root).get(g), "delivered");
    assert.ok(readEvents(root).some((e) => e.event === "review.passed" && e.actor === "human:owner"), "人工裁决必须留痕");
    assert.equal(decisionCenter(root).items.some((i) => i.goal === g), false);
  });
});

/* ============================================================================
 * ⑤ 真实工具入口 + HTTP 只读入口
 * ========================================================================== */

test("g-700 ⑤ 正式工具 graph_decision_center 与 HTTP GET /api/dsh-graph/decisions 共用同一队列投影", async () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g700-ws-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  try {
    const g = createGoal(root, { title: "工具入口目标", version: "v-tool", actor: ACTOR });
    setCriteria(root, g, ["判据一"], ACTOR);
    transition(root, g, "in_progress", { actor: ACTOR });
    transition(root, g, "review", { actor: ACTOR });

    // 真实 apply：捕获注册工具 + 唯一受保护 HTTP 入口
    const registered = new Map<string, any>();
    const stub = createRegisterStub();
    const ctx: any = {
      inject: () => ctx,
      effect: (fn: any) => fn(),
      get: (name: string) => (name === "webServer" ? stub.webServer : name === "connection" ? ownerConnectionStub() : undefined),
      tools: { register: (def: any) => { registered.set(def.name, def); return () => {}; }, get: () => undefined },
      webServer: stub.webServer,
    };
    apply(ctx, { root });
    const tool = registered.get("graph_decision_center");
    assert.ok(tool, "graph_decision_center 必须已注册");
    assert.deepEqual(tool.parameters.required, [], "只读队列无必填参数");
    assert.deepEqual(Object.keys(tool.parameters.properties ?? {}), [], "只读队列无参数（避免过滤误语义）");
    const agent = { id: "agent-g700", session: { id: "agent-g700", header: { cwd: ws } } };
    const toolOut: any = await tool.execute({}, { agent, signal: new AbortController().signal });
    const direct = decisionCenter(root);
    assert.deepEqual(toolOut, direct, "工具返回值必须与核心投影逐字段相同");
    assert.deepEqual(queueProblems(root, toolOut), []);

    // HTTP 只读入口
    const handler = entryHandler(stub.routes);
    const call = async (method: string, url: string, headers: Record<string, string>) => {
      let status = 0;
      let body = "";
      const res: any = { writeHead(code: number) { status = code; }, end(b: any) { body = b == null ? "" : String(b); } };
      await handler({ method, url, headers } as any, res);
      return { status, body };
    };
    const okRes = await call("GET", "/api/dsh-graph/decisions", { [OWNER_HEADER]: "1" });
    assert.equal(okRes.status, 200);
    assert.deepEqual(JSON.parse(okRes.body), direct, "HTTP 入口返回同一队列投影");
    const postRes = await call("POST", "/api/dsh-graph/decisions", { [OWNER_HEADER]: "1" });
    assert.equal(postRes.status, 405, "只读入口拒绝写方法");
    const anon = await call("GET", "/api/dsh-graph/decisions", {});
    assert.equal(anon.status, 401, "未认证请求不得读取队列");
    assert.equal(goalStatuses(root).get(g), "review", "HTTP 只读读取不改状态");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ⑥ 负向对照：dist 私有副本真实变异 ⇒ 对应断言判红
 * ========================================================================== */

test("g-700 ⑥ 负向对照：普通活动入队 / 机器证据替人裁决 / 已处理仍出现 ⇒ 判红", async () => {
  // 场景固定：一个 in_progress 正常执行目标 + 一个证据齐全但待人工裁决的 review 目标
  const root = makeRoot();
  try {
    const gNormal = versionGoal(root, "普通执行");
    setCriteria(root, gNormal, ["判据一"], ACTOR);
    transition(root, gNormal, "in_progress", { actor: ACTOR });
    makeAttempt(root, gNormal, "att-001", "child-n");

    const gReview = versionGoal(root, "待人工裁决");
    toReview(root, gReview);
    requestAcceptReview(root, gReview, "human:gui");
    appendEvent(root, { actor: "supervisor:test", event: "attempt.results_written", goal: gReview, details: { attempt: "att-001" } });

    // —— 真实实现：不变量全绿 ——
    const real = decisionCenter(root);
    assert.deepEqual(queueProblems(root, real), [], "真实实现队列不变量必须全绿");
    assert.deepEqual(missingPendingProblems(root, real), [], "真实实现不得漏报待裁决");
    assert.equal(real.items.some((i) => i.goal === gNormal), false, "真实实现：普通 in_progress 不入队");

    // —— 变异体（dist 私有副本）——
    mkdirSync(TMP_ROOT, { recursive: true });
    const copy = mkdtempSync(join(TMP_ROOT, "g700-mut-"));
    try {
      cpSync(DIST, copy, { recursive: true });
      const decisionsPath = join(copy, "core", "decisions.js");
      const src = readFileSync(decisionsPath, "utf8");
      const anchor = 'if (g.status === "review") {';
      assert.equal(src.split(anchor).length - 1, 1, "变异锚点（review 分支）必须恰好出现一次");

      // 变异 A：把普通活动（in_progress）放进队列 ⇒ 不变量判红
      writeFileSync(decisionsPath, src.replace(anchor, 'if (g.status === "review" || g.status === "in_progress") {'));
      const mutA: any = await import(pathToFileURL(decisionsPath).href + `?mut=normal`);
      const queueA: DecisionQueueResult = mutA.decisionCenter(root);
      assert.ok(queueA.items.some((i: any) => i.goal === gNormal), "变异 A 必须把 in_progress 放进队列");
      assert.ok(queueProblems(root, queueA).length > 0, "变异 A（普通活动入队）必须让不变量判红");

      // 变异 B：机器证据（review.requested / results）替用户裁决 ⇒ 漏报待裁决判红
      const machineMerge = src.replace(
        anchor,
        'if (g.status === "review" && !events.some((e) => e.goal === id && (e.event === "review.requested" || e.event === "attempt.results_written"))) {',
      );
      writeFileSync(decisionsPath, machineMerge);
      const mutB: any = await import(pathToFileURL(decisionsPath).href + `?mut=machine`);
      const queueB: DecisionQueueResult = mutB.decisionCenter(root);
      assert.equal(queueB.items.some((i: any) => i.goal === gReview), false, "变异 B 必须把 review 目标从队列隐藏");
      assert.ok(missingPendingProblems(root, queueB).length > 0, "变异 B（机器证据替人裁决）必须判红");

      // 变异 C：已处理（delivered）仍出现 ⇒ 不变量判红
      resolveAccept(root, gReview, { actor: "human:owner", verdict: "accept" });
      assert.equal(goalStatuses(root).get(gReview), "delivered");
      const stillShow = src.replace(anchor, 'if (g.status === "review" || g.status === "delivered") {');
      writeFileSync(decisionsPath, stillShow);
      const mutC: any = await import(pathToFileURL(decisionsPath).href + `?mut=processed`);
      const queueC: DecisionQueueResult = mutC.decisionCenter(root);
      assert.ok(queueC.items.some((i: any) => i.goal === gReview), "变异 C 必须让 delivered 仍出现在队列");
      assert.ok(queueProblems(root, queueC).some((p) => p.includes("普通活动不得入队") || p.includes("status")), "变异 C（已处理仍出现）必须判红");
    } finally {
      const resolved = resolve(copy);
      assert.ok(resolved.startsWith(resolve(TMP_ROOT) + sep), `拒绝删除 TMP_ROOT 之外的路径：${resolved}`);
      rmSync(resolved, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ⑦ g-700 返工（1.6.0-alpha.2）：过期 care 锁过滤（decision_center + delta）
 * ========================================================================== */

test("g-700 返工 ① 旧快照 humanLocked + attempt 已放弃（快照未刷新）⇒ 不产生 care_escalation 项（无 message/abandon 过期选项）", () => {
  withRoot((root) => {
    const goal = versionGoal(root, "放弃后残留锁");
    setCriteria(root, goal, ["判据一"], ACTOR);
    transition(root, goal, "in_progress", { actor: ACTOR });
    makeAttempt(root, goal, "att-007", "child-old");
    // 旧快照把 att-007（child-old）锁成 humanLocked。
    appendCareSnapshot(root, {
      tasks: [careTask(goal, "child-old", "att-007", { humanReason: "no_progress_limit" })],
    });
    // 快照后：attempt 被放弃成功（事件先行 attempt.abandoned + 清绑定），但快照未刷新。
    appendEvent(root, {
      actor: "human:gui",
      event: "attempt.abandoned",
      goal,
      details: { attempt: "att-007", child_id: "child-old", reason: "失联已放弃", actor: "human:gui" },
    });
    // 放弃后 attempt.md 已被标记 detached/cancelled（与真实 abandonAttempt 落盘同形）。
    const attFile = join(dirname(findGoalFile(root, goal)), "attempts", "att-007", "attempt.md");
    const attDoc = loadGoal(attFile);
    attDoc.meta.result = "cancelled";
    attDoc.meta.detached = true;
    attDoc.meta.child_id = null;
    attDoc.meta.detached_at = "2026-12-19T00:00:00+08:00";
    attDoc.meta.detached_by = "human:gui";
    saveGoal(attFile, attDoc);

    const queue = decisionCenter(root);
    assert.deepEqual(queueProblems(root, queue), []);
    const careItems = queue.items.filter((i) => i.goal === goal && i.kind === "care_escalation");
    assert.equal(careItems.length, 0, "过期锁（attempt 已放弃）不得产生 care_escalation 项");
    assert.equal(
      queue.items.some((i) => i.goal === goal && i.options.some((o) => o.id.startsWith("message:") || o.id.startsWith("abandon:"))),
      false,
      "不得输出 message:旧child / abandon:已放弃attempt 选项",
    );

    // delta：仅有过期 care 锁的目标不得把该锁当作需要决策的新增项；按无锁处理（不进 decision）。
    const c0 = (goalDelta(root) as any).cursor;
    appendEvent(root, { actor: "human:gui", event: "goal.comment_added", goal, details: { text: "无害事件", ts: "2030-01-01T00:00:00+08:00" } });
    const d = goalDelta(root, { cursor: c0 }) as any;
    assert.equal(d.ok, true);
    assert.equal(d.decision.some((i: any) => i.goal === goal), false, "过期 care 锁不得列为 decision（无有效绑定）");
    const listed = [...d.completed, ...d.blocked, ...d.decision, ...d.dispatchable, ...d.removed].some((i: any) => i.goal === goal);
    assert.equal(listed, false, "过期锁按无锁处理：目标不在任何新增条目（记入 normal）");
    assert.ok(d.normal.count >= 1, "过期锁目标计入 normal 而非 decision");
  });
});

test("g-700 返工 ③ 快照后更换 attempt（旧锁指向旧 attempt）⇒ 旧锁过期、无 care_escalation", () => {
  withRoot((root) => {
    const goal = versionGoal(root, "换 attempt 后残留锁");
    setCriteria(root, goal, ["判据一"], ACTOR);
    transition(root, goal, "in_progress", { actor: ACTOR });
    makeAttempt(root, goal, "att-001", "child-a");
    appendCareSnapshot(root, {
      tasks: [careTask(goal, "child-a", "att-001", { humanReason: "no_progress_limit" })],
    });
    // 新 attempt 出现（更晚序号）——旧锁的 attempt 不再是当前 attempt。
    makeAttempt(root, goal, "att-002", "child-b");
    const queue = decisionCenter(root);
    assert.equal(
      queue.items.some((i) => i.goal === goal && i.kind === "care_escalation"),
      false,
      "旧 attempt 的锁不得对当前绑定生效",
    );
  });
});

test("g-700 返工 ④ 快照后解绑（attempt.unbound）⇒ 锁失效、无选项", () => {
  withRoot((root) => {
    const goal = versionGoal(root, "解绑后残留锁");
    setCriteria(root, goal, ["判据一"], ACTOR);
    transition(root, goal, "in_progress", { actor: ACTOR });
    makeAttempt(root, goal, "att-005", "child-u");
    appendCareSnapshot(root, {
      tasks: [careTask(goal, "child-u", "att-005", { humanReason: "no_response_limit" })],
    });
    appendEvent(root, {
      actor: "human:gui",
      event: "attempt.unbound",
      goal,
      details: { attempt: "att-005", child_id: "child-u", reason: "人工解绑", detached_at: "2026-12-19T00:00:00+08:00" },
    });
    const queue = decisionCenter(root);
    const item = queue.items.find((i) => i.goal === goal && i.kind === "care_escalation");
    assert.equal(item, undefined, "已解绑 attempt 的过期锁不得产生 care_escalation");
  });
});

test("g-700 返工 ② 活动绑定仍在（有效锁）⇒ care_escalation 保留且 delta 列为 decision", () => {
  withRoot((root) => {
    const goal = versionGoal(root, "有效锁目标");
    setCriteria(root, goal, ["判据一"], ACTOR);
    transition(root, goal, "in_progress", { actor: ACTOR });
    makeAttempt(root, goal, "att-009", "child-live");
    appendCareSnapshot(root, {
      tasks: [careTask(goal, "child-live", "att-009", { humanReason: "no_progress_limit" })],
    });
    const queue = decisionCenter(root);
    const item = queue.items.find((i) => i.goal === goal && i.kind === "care_escalation")!;
    assert.ok(item, "有效绑定锁必须产生 care_escalation");
    assert.ok(item.options.some((o) => o.tool === "graph_message_subagent" && o.args.child_id === "child-live"));
    assert.ok(item.options.some((o) => o.tool === "graph_abandon_attempt" && o.args.attempt === "att-009"));

    const c0 = (goalDelta(root) as any).cursor;
    appendEvent(root, { actor: "human:gui", event: "goal.comment_added", goal, details: { text: "无害事件", ts: "2030-01-01T00:00:00+08:00" } });
    const d = goalDelta(root, { cursor: c0 }) as any;
    const dec = d.decision.find((i: any) => i.goal === goal);
    assert.ok(dec, "有效 care 锁应按需要决策列入 delta.decision");
    assert.equal(dec.basis.human_locked, true);
    assert.deepEqual(dec.basis.care_tasks, [{ child: "child-live", attempt: "att-009" }]);
  });
});
