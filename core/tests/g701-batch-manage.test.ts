/**
 * g-701（v1.6.0-E）：版本级批量协作（批量管理操作，逐目标独立判据/证据/候选/授权）。
 *
 * 断言面走正式工具入口 `graph_batch_manage`（host 注册的同一实现）、真实事件写入 API
 * （createGoal / setCriteria / transition / requestAcceptReview / resolveAccept / appendEvent）
 * 与 core/batch.ts 的公开函数。
 *
 * 覆盖：
 *  1. 一次调用逐目标返回结果：全部成功 / 部分成功 / 全部失败（状态不对、材料不完整、版本不匹配、
 *     目标不存在）；失败目标不被改动、不影响同批合格目标。
 *  2. 五条硬约束：每目标独立判据/attempt 证据/候选绑定不受影响；每成功目标一条独立 `batch.authorized`
 *     授权记录（带目标与批次 id、不同事件下标、非共享）；失败目标零事件/零文件改动。
 *  3. 门禁不被绕过：逐目标走 `resolveAccept` 同一判定；reviewer 身份被拒；参数面不暴露
 *     actor/force/fast_track/statePrep。
 *  4. 批次可追溯：`action="record"` 按 batch_id 回看（授权者、目标清单、时间、逐目标结果与授权记录），
 *     以及列表模式与不存在 batch_id。
 *  5. 读侧汇总：`action="candidates"` 按版本过滤、等待评审/可派发/阻塞与共同阻塞分组、只读、确定性，
 *     与 graph_delta 游标互不干扰。
 *  6. 负向对照：dist 私有副本真实变异（批量自动带 force 绕过门禁 ⇒ 不变量判红）；
 *     把授权合并成一条共享记录 / 失败目标被改动 ⇒ 判红。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  init,
  createGoal,
  setCriteria,
  transition,
  findGoalFile,
  loadGoal,
  saveGoal,
  validate,
  resolveAccept,
} from "../ops.ts";
import { appendEvent, readEvents } from "../events.ts";
import {
  batchAccept,
  batchCandidates,
  batchRecord,
  BATCH_EVENT_STARTED,
  BATCH_EVENT_AUTHORIZED,
  BATCH_EVENT_COMPLETED,
} from "../batch.ts";
import { goalDelta } from "../delta.ts";
import { createHarness } from "./_g374-harness.ts";

const repoRoot = join(import.meta.dirname, "../..");
const DIST = join(repoRoot, "dist");
const TMP_ROOT = join(repoRoot, "tmp");
const ACTOR = "human:test";

/** g-702 返工：批量写入口要求当前主管会话；夹具登记 execContext 的会话为真实主管。 */
function makeSupervisorHarness(): ReturnType<typeof createHarness> {
  const h = createHarness();
  writeFileSync(join(h.root, "project.yaml"), "supervisor:\n  session: sess-exec\n", "utf8");
  return h;
}

function tempRoot(): string {
  mkdirSync(tmpdir(), { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-g701-"));
  init(dir);
  return dir;
}

function withTempRoot(fn: (root: string) => void | Promise<void>): Promise<void> | void {
  const root = tempRoot();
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

function mkGoal(root: string, title: string, version = "v-batch"): string {
  return createGoal(root, { title, version, actor: ACTOR });
}

function toReview(root: string, id: string): void {
  setCriteria(root, id, ["判据一：产品行为"], ACTOR);
  transition(root, id, "in_progress", { actor: ACTOR });
  transition(root, id, "review", { actor: ACTOR });
}

function toInProgress(root: string, id: string): void {
  setCriteria(root, id, ["判据一：产品行为"], ACTOR);
  transition(root, id, "in_progress", { actor: ACTOR });
}

/** 造一个真实的 in_progress 执行 attempt（attempt.md + attempt.started；无交付物）。 */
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

function setDependsOn(root: string, goal: string, deps: string[]): void {
  const file = findGoalFile(root, goal);
  const doc = loadGoal(file);
  doc.meta.depends_on = deps;
  saveGoal(file, doc);
}

function goalSnapshot(root: string, goal: string): { bytes: string | null; events: number } {
  let bytes: string | null = null;
  try {
    bytes = readFileSync(findGoalFile(root, goal), "utf8");
  } catch {
    bytes = null;
  }
  return { bytes, events: readEvents(root).filter((e) => e.goal === goal).length };
}

function snapshotMany(root: string, goals: string[]): Map<string, { bytes: string | null; events: number }> {
  return new Map(goals.map((g) => [g, goalSnapshot(root, g)]));
}

/** 批量验收不变量（真实实现与变异体共用）：独立授权、门禁、失败零改动、批次记录。 */
function batchInvariantProblems(
  root: string,
  before: Map<string, { bytes: string | null; events: number }>,
  res: any,
): string[] {
  const problems: string[] = [];
  const events = readEvents(root);
  const indexed = events.map((ev, index) => ({ ev, index }));
  const auth = indexed.filter(
    (x) => x.ev.event === BATCH_EVENT_AUTHORIZED && x.ev.details?.batch_id === res.batch_id,
  );
  if (auth.some((x) => !x.ev.goal)) problems.push("授权记录缺少 goal（共享授权）");
  if (!Array.isArray(res.results) || res.results.length !== res.goals.length) {
    problems.push("逐目标结果数与目标清单不一致");
  }
  const successes = res.results.filter((r: any) => r.ok);
  const failures = res.results.filter((r: any) => !r.ok);
  for (const r of res.results) {
    const own = auth.filter((x) => x.ev.goal === r.goal);
    if (r.ok) {
      if (!["review", "in_progress"].includes(String(r.pre_status))) {
        problems.push(`绕过门禁：${r.goal} pre_status=${r.pre_status} 仍被接受`);
      }
      if (r.post_status !== "delivered") {
        problems.push(`门禁/落地异常：${r.goal} post_status=${r.post_status}`);
      }
      try {
        if (String(loadGoal(findGoalFile(root, r.goal)).meta.status) !== "delivered") {
          problems.push(`${r.goal} 结果声称成功但当前状态非 delivered`);
        }
      } catch {
        problems.push(`${r.goal} 结果声称成功但目标不存在`);
      }
      if (own.length !== 1) problems.push(`独立授权记录数=${own.length}（应恰 1）：${r.goal}`);
      else {
        if (own[0].ev.actor !== res.actor) problems.push(`授权者不一致：${r.goal}`);
        if (own[0].ev.details?.verdict !== "accept") problems.push(`授权裁决缺失：${r.goal}`);
        if (!Array.isArray(own[0].ev.details?.authorization_events)) {
          problems.push(`授权记录缺标准接受事件：${r.goal}`);
        }
      }
    } else {
      if (own.length !== 0) problems.push(`失败目标被写授权记录：${r.goal}`);
      const prev = before.get(r.goal);
      const now = goalSnapshot(root, r.goal);
      if (prev && (prev.bytes !== now.bytes || prev.events !== now.events)) {
        problems.push(`失败目标被改动：${r.goal}`);
      }
    }
  }
  if (auth.length !== successes.length) {
    problems.push(`授权记录数 ${auth.length} ≠ 成功数 ${successes.length}`);
  }
  if (new Set(auth.map((x) => x.ev.goal)).size !== auth.length) {
    problems.push("同一目标出现多条授权记录（授权被合并/重复）");
  }
  if (new Set(auth.map((x) => x.index)).size !== auth.length) {
    problems.push("授权记录共享同一事件下标");
  }
  const started = indexed.filter(
    (x) => x.ev.event === BATCH_EVENT_STARTED && x.ev.details?.batch_id === res.batch_id,
  );
  const completed = indexed.filter(
    (x) => x.ev.event === BATCH_EVENT_COMPLETED && x.ev.details?.batch_id === res.batch_id,
  );
  if (started.length !== 1) problems.push(`batch.started 应恰 1 条（实得 ${started.length}）`);
  if (completed.length !== 1) problems.push(`batch.completed 应恰 1 条（实得 ${completed.length}）`);
  if (started.length === 1 && completed.length === 1) {
    if (started[0].index > completed[0].index) problems.push("batch.started 不在 batch.completed 之前");
    if (started[0].ev.details?.goals?.join(",") !== res.goals.join(",")) {
      problems.push("batch.started 目标清单不一致");
    }
    const cRes = completed[0].ev.details?.results;
    if (!Array.isArray(cRes) || cRes.length !== res.results.length) {
      problems.push("batch.completed 缺逐目标结果");
    } else if (failures.length > 0 && !cRes.some((x: any) => x.ok === false && x.error)) {
      problems.push("batch.completed 未记录失败原因");
    }
    if (completed[0].ev.actor !== res.actor) problems.push("batch.completed 授权者不一致");
  }
  return problems;
}

/** 记录级独立授权不变量（供「合并成一条」负向对照共用）。 */
function recordIndependenceProblems(record: any): string[] {
  const problems: string[] = [];
  const okGoals = record.results
    .filter((r: any) => r.ok)
    .map((r: any) => r.goal)
    .sort();
  const auth = Array.isArray(record.authorization_records) ? record.authorization_records : [];
  if (auth.some((a: any) => !a.goal)) problems.push("共享授权：授权记录缺少 goal");
  if (auth.length !== okGoals.length) {
    problems.push(`独立授权记录数 ${auth.length} ≠ 成功目标数 ${okGoals.length}`);
  }
  const authGoals = auth.map((a: any) => a.goal).sort();
  if (JSON.stringify(authGoals) !== JSON.stringify(okGoals)) {
    problems.push("授权记录目标集合与成功目标不一致");
  }
  if (new Set(auth.map((a: any) => a.event_index)).size !== auth.length) {
    problems.push("授权记录共享同一事件下标");
  }
  if (auth.some((a: any) => a.batch_id !== record.batch_id)) problems.push("授权记录批次不一致");
  return problems;
}

async function toolCall(h: ReturnType<typeof createHarness>, name: string, args: any, exec?: any) {
  const tool = h.toolsByName.get(name);
  assert.ok(tool, `工具未注册：${name}`);
  return await tool.execute(args, exec ?? h.execContext);
}

async function toolError(h: ReturnType<typeof createHarness>, name: string, args: any, exec?: any): Promise<string> {
  try {
    await toolCall(h, name, args, exec);
  } catch (e) {
    return String((e as Error)?.message ?? e);
  }
  throw new Error(`工具 ${name} 未抛错（应被拒绝）`);
}

/* ============================================================================
 * ① 真实工具入口：一次调用逐目标返回结果（部分成功/部分失败）
 * ========================================================================== */

test("g-701 ① 真实入口批量验收：部分成功逐目标返回结果，失败目标零改动，每目标独立授权记录", async () => {
  const h = makeSupervisorHarness();
  try {
    const gReview = mkGoal(h.root, "待验收目标 A");
    toReview(h.root, gReview);
    const gProgress = mkGoal(h.root, "待验收目标 B（in_progress 自动补迁移）");
    toInProgress(h.root, gProgress);
    const gWrongStatus = mkGoal(h.root, "状态不对目标");
    setCriteria(h.root, gWrongStatus, ["判据一"], ACTOR); // planning：非 review/in_progress
    const gUnrelated = mkGoal(h.root, "正常活动的 in_progress 目标");
    toInProgress(h.root, gUnrelated);
    const gOtherVersion = mkGoal(h.root, "其他版本目标", "v-other");
    toReview(h.root, gOtherVersion);
    const gMissing = "g-999999";

    const input = [gReview, gWrongStatus, gProgress, gOtherVersion, gMissing];
    const before = snapshotMany(h.root, input);
    const unrelatedBefore = goalSnapshot(h.root, gUnrelated);

    const res: any = await toolCall(h, "graph_batch_manage", {
      action: "accept",
      goals: input,
      version: "v-batch",
    });

    assert.equal(res.ok, true);
    assert.equal(res.kind, "batch");
    assert.equal(res.action, "accept");
    assert.match(res.batch_id, /^batch-\d{8}T\d{6}-[0-9a-f]{8}$/);
    assert.equal(res.actor, "agent:a1", "授权者取宿主注入 actor，不接受参数自报");
    assert.equal(res.version, "v-batch");
    assert.deepEqual(res.goals, input, "目标清单与输入顺序一致");
    assert.deepEqual(res.counts, { total: 5, succeeded: 2, failed: 3 });
    assert.equal(res.partial, true);
    assert.equal(res.all_ok, false);
    assert.equal(res.results.length, 5);
    assert.deepEqual(res.results.map((r: any) => r.goal), input, "逐目标结果顺序与输入一致");

    const [rReview, rWrong, rProgress, rOther, rMissing] = res.results;
    assert.equal(rReview.ok, true);
    assert.equal(rReview.result, "accepted");
    assert.equal(rReview.pre_status, "review");
    assert.equal(rReview.post_status, "delivered");
    assert.equal(rProgress.ok, true);
    assert.equal(rProgress.pre_status, "in_progress");
    assert.equal(rProgress.post_status, "delivered");
    assert.equal(rWrong.ok, false);
    assert.equal(rWrong.result, "rejected");
    assert.equal(rWrong.error_code, "gate_rejected");
    assert.match(String(rWrong.error), /不允许直接 accept/, "门禁拒绝原因来自 resolveAccept 原文");
    assert.equal(rOther.ok, false);
    assert.equal(rOther.error_code, "version_mismatch");
    assert.match(String(rOther.error), /不属于版本 v-batch/);
    assert.equal(rMissing.ok, false);
    assert.equal(rMissing.error_code, "goal_not_found");

    assert.equal(String(loadGoal(findGoalFile(h.root, gReview)).meta.status), "delivered");
    assert.equal(String(loadGoal(findGoalFile(h.root, gProgress)).meta.status), "delivered");
    assert.equal(String(loadGoal(findGoalFile(h.root, gWrongStatus)).meta.status), "planning");
    assert.equal(String(loadGoal(findGoalFile(h.root, gOtherVersion)).meta.status), "review");

    assert.deepEqual(batchInvariantProblems(h.root, before, res), [], "真实实现必须满足全部批量不变量");

    // 失败目标零改动 + 无关普通活动不受影响
    assert.deepEqual(goalSnapshot(h.root, gWrongStatus), before.get(gWrongStatus));
    assert.deepEqual(goalSnapshot(h.root, gOtherVersion), before.get(gOtherVersion));
    assert.deepEqual(goalSnapshot(h.root, gMissing), before.get(gMissing));
    assert.deepEqual(goalSnapshot(h.root, gUnrelated), unrelatedBefore, "普通 in_progress 活动不受影响");
    assert.deepEqual(validate(h.root), [], "批量验收后看板不变式仍全绿");

    // 每目标独立授权记录：带 goal + batch_id，互不共享
    const events = readEvents(h.root);
    const authEvents = events.filter(
      (e) => e.event === BATCH_EVENT_AUTHORIZED && e.details?.batch_id === res.batch_id,
    );
    assert.equal(authEvents.length, 2, "两个成功目标各自一条授权记录");
    assert.deepEqual(authEvents.map((e) => e.goal).sort(), [gReview, gProgress].sort());
    const authIndices = events
      .map((e, i) => ({ e, i }))
      .filter((x) => x.e.event === BATCH_EVENT_AUTHORIZED && x.e.details?.batch_id === res.batch_id)
      .map((x) => x.i);
    assert.equal(new Set(authIndices).size, 2, "授权记录必须是不同事件，不是共享一条");
    for (const ev of authEvents) {
      assert.equal(ev.actor, "agent:a1");
      assert.equal(ev.details.batch_id, res.batch_id);
      assert.equal(ev.details.verdict, "accept");
      assert.ok(Array.isArray(ev.details.authorization_events));
      assert.ok(ev.details.authorization_events.includes("review.passed"), "标准接受事件仍逐目标落盘");
      assert.ok(ev.details.authorization_events.includes("goal.transition"));
    }
    // 每个成功目标都有自己独立的 review.passed / 迁移 delivered 事件
    for (const g of [gReview, gProgress]) {
      const own = events.filter((e) => e.goal === g);
      assert.ok(own.some((e) => e.event === "review.passed"), `${g} 独立 review.passed`);
      assert.ok(
        own.some((e) => e.event === "goal.transition" && String(e.details?.to ?? "") === "delivered"),
        `${g} 独立 delivered 迁移`,
      );
    }

    // 判据正文未被批量合并/改写
    for (const g of [gReview, gProgress]) {
      const text = readFileSync(findGoalFile(h.root, g), "utf8");
      assert.ok(text.includes("判据一：产品行为"), `${g} 保留自己的判据`);
    }
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ② 批次记录可追溯：按 batch_id 回看 + 列表 + 不存在
 * ========================================================================== */

test("g-701 ② 批次记录可追溯：授权者/目标清单/时间/逐目标结果与独立授权记录可按批次回查", async () => {
  const h = makeSupervisorHarness();
  try {
    const g1 = mkGoal(h.root, "批次目标 1");
    toReview(h.root, g1);
    const g2 = mkGoal(h.root, "批次目标 2");
    toReview(h.root, g2);
    const gFail = mkGoal(h.root, "批次失败目标");
    setCriteria(h.root, gFail, ["判据一"], ACTOR);

    const res: any = await toolCall(h, "graph_batch_manage", {
      action: "accept",
      goals: [g1, gFail, g2],
      version: "v-batch",
    });

    const lookup: any = await toolCall(h, "graph_batch_manage", {
      action: "record",
      batch_id: res.batch_id,
    });
    assert.equal(lookup.ok, true);
    assert.equal(lookup.kind, "batch_record");
    assert.equal(lookup.mode, "single");
    assert.equal(lookup.found, true);
    const rec = lookup.batch;
    assert.equal(rec.batch_id, res.batch_id);
    assert.equal(rec.action, "accept");
    assert.equal(rec.actor, "agent:a1");
    assert.equal(rec.version, "v-batch");
    assert.deepEqual(rec.goals, [g1, gFail, g2]);
    assert.ok(rec.started_at && rec.completed_at, "记录包含起止时间");
    assert.equal(rec.status, "completed");
    assert.deepEqual(rec.counts, { total: 3, succeeded: 2, failed: 1 });
    assert.equal(rec.results.length, 3);
    assert.deepEqual(rec.results.map((r: any) => r.goal), [g1, gFail, g2]);
    assert.equal(rec.results[1].ok, false);
    assert.equal(rec.results[1].error_code, "gate_rejected");
    assert.ok(String(rec.results[1].error).length > 0, "失败原因可查");

    assert.equal(rec.authorization_records.length, 2, "每成功目标一条独立授权记录");
    assert.deepEqual(rec.authorization_records.map((a: any) => a.goal).sort(), [g1, g2].sort());
    for (const a of rec.authorization_records) {
      assert.equal(a.batch_id, res.batch_id);
      assert.equal(a.actor, "agent:a1");
      assert.equal(a.verdict, "accept");
      assert.equal(typeof a.event_index, "number");
      assert.ok(Array.isArray(a.authorization_events) && a.authorization_events.includes("review.passed"));
    }
    assert.deepEqual(recordIndependenceProblems(rec), [], "批次记录满足逐目标独立授权");

    // trace 事件下标可回到事件流逐条核对
    const events = readEvents(h.root);
    for (const idx of rec.trace.event_indices) {
      assert.ok(events[idx], `trace 下标 ${idx} 必须对应真实事件`);
    }
    assert.equal(events[rec.trace.started_index].event, BATCH_EVENT_STARTED);
    assert.equal(events[rec.trace.completed_index].event, BATCH_EVENT_COMPLETED);
    for (const a of rec.authorization_records) {
      assert.equal(events[a.event_index].event, BATCH_EVENT_AUTHORIZED);
      assert.equal(events[a.event_index].goal, a.goal);
    }

    // 列表模式（不传 batch_id）：按开始倒序返回全部批次
    const list: any = await toolCall(h, "graph_batch_manage", { action: "record" });
    assert.equal(list.ok, true);
    assert.equal(list.mode, "list");
    assert.ok(list.count >= 1);
    assert.ok(list.batches.some((b: any) => b.batch_id === res.batch_id));
    assert.equal(list.batches[0].batch_id, res.batch_id, "最新批次排在最前");

    // 不存在的 batch_id：显式 found=false
    const missing: any = await toolCall(h, "graph_batch_manage", { action: "record", batch_id: "batch-nope" });
    assert.equal(missing.found, false);
    assert.equal(missing.batch, null);
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ③ 全部失败 + 门禁不被绕过（状态不对 / 材料不完整 / reviewer 身份 / 参数面）
 * ========================================================================== */

test("g-701 ③ 全部失败：门禁拒绝逐目标回报，目标零改动、无授权记录，批次仍有明确记录", async () => {
  const h = makeSupervisorHarness();
  try {
    const gPlanning = mkGoal(h.root, "状态不对目标 1");
    setCriteria(h.root, gPlanning, ["判据一"], ACTOR);
    const gBlocked = mkGoal(h.root, "阻塞目标 2");
    setCriteria(h.root, gBlocked, ["判据一"], ACTOR);
    transition(h.root, gBlocked, "blocked", { actor: ACTOR, reason: "等待外部依赖" });

    // 材料不完整：review 且有 attempt（无交付物/无收尾结果）⇒ 交付档门禁拒绝
    const gEmptyReview = mkGoal(h.root, "材料不完整目标 3");
    setCriteria(h.root, gEmptyReview, ["判据一"], ACTOR);
    transition(h.root, gEmptyReview, "in_progress", { actor: ACTOR });
    makeAttempt(h.root, gEmptyReview, "att-001", "child-empty");
    transition(h.root, gEmptyReview, "review", { actor: ACTOR });
    const attemptFileBefore = readFileSync(
      join(dirname(findGoalFile(h.root, gEmptyReview)), "attempts", "att-001", "attempt.md"),
      "utf8",
    );

    const input = [gPlanning, gBlocked, gEmptyReview];
    const before = snapshotMany(h.root, input);
    const res: any = await toolCall(h, "graph_batch_manage", {
      action: "accept",
      goals: input,
      version: "v-batch",
    });

    assert.equal(res.counts.succeeded, 0);
    assert.equal(res.counts.failed, 3);
    assert.equal(res.all_ok, false);
    assert.equal(res.partial, false, "全部失败不是部分成功");
    for (const r of res.results) {
      assert.equal(r.ok, false);
      assert.equal(r.error_code, "gate_rejected");
      assert.ok(String(r.error).length > 0, "拒绝原因明确");
    }
    assert.deepEqual(batchInvariantProblems(h.root, before, res), []);
    assert.equal(
      readEvents(h.root).filter((e) => e.event === BATCH_EVENT_AUTHORIZED).length,
      0,
      "失败目标不得写授权记录",
    );
    assert.equal(
      readFileSync(join(dirname(findGoalFile(h.root, gEmptyReview)), "attempts", "att-001", "attempt.md"), "utf8"),
      attemptFileBefore,
      "门禁拒绝不触碰 attempt 证据",
    );
    const rec: any = batchRecord(h.root, { batch_id: res.batch_id });
    assert.equal(rec.found, true);
    assert.equal(rec.batch.status, "completed");
    assert.equal(rec.batch.results.length, 3);
    assert.equal(rec.batch.authorization_records.length, 0);
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-701 ③ 门禁与身份：参数面不暴露 actor/force/fast_track/statePrep；reviewer 身份被拒且零副作用", async () => {
  const h = makeSupervisorHarness();
  try {
    const tool = h.toolsByName.get("graph_batch_manage");
    assert.ok(tool, "graph_batch_manage 必须注册");
    const props = Object.keys(tool.parameters.properties).sort();
    assert.deepEqual(props, ["action", "batch_id", "goals", "version"]);
    for (const forbidden of ["actor", "force", "fast_track", "machine_report", "state_prep", "statePrep", "verdict"]) {
      assert.ok(!props.includes(forbidden), `参数面不得暴露 ${forbidden}`);
    }
    assert.deepEqual([...tool.parameters.required].sort(), ["action"]);
    assert.equal(tool.parameters.additionalProperties, false, "参数严格白名单");

    const g = mkGoal(h.root, "reviewer 越权目标");
    toReview(h.root, g);
    appendEvent(h.root, {
      actor: "agent:rev-child-1",
      event: "review.bound",
      goal: g,
      details: {
        review_id: "rev-att-001-01",
        source_attempt: "att-001",
        candidate_sha: "abc123",
        reviewer_child_id: "rev-child-1",
        parent_session_id: "sess-exec",
      },
    });
    const before = snapshotMany(h.root, [g]);
    const reviewerExec = {
      agent: { id: "rev-child-1", session: { id: "rev-child-1", header: { cwd: h.ws, parentSession: "sess-exec" } } },
      signal: new AbortController().signal,
    };
    const msg = await toolError(h, "graph_batch_manage", { action: "accept", goals: [g] }, reviewerExec);
    assert.match(msg, /复核子代理身份不得执行「graph_batch_manage\(accept\)」/);
    assert.deepEqual(goalSnapshot(h.root, g), before.get(g), "reviewer 被拒零副作用");
    assert.equal(String(loadGoal(findGoalFile(h.root, g)).meta.status), "review");
    assert.equal(readEvents(h.root).filter((e) => e.event === BATCH_EVENT_STARTED).length, 0, "被拒不得写批次事件");

    // 非法 action / 缺 goals / 重复 goals / 版本不存在：拒绝且零副作用
    const eventsBefore = readEvents(h.root).length;
    assert.match(await toolError(h, "graph_batch_manage", { action: "explode" }), /action 非法/);
    assert.match(await toolError(h, "graph_batch_manage", { action: "accept" }), /goals/);
    assert.match(
      await toolError(h, "graph_batch_manage", { action: "accept", goals: [g, g] }),
      /重复目标 id/,
    );
    assert.match(
      await toolError(h, "graph_batch_manage", { action: "accept", goals: [g], version: "v-nope" }),
      /版本不存在/,
    );
    assert.equal(readEvents(h.root).length, eventsBefore, "被拒调用不得写事件");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ④ 版本范围 + 全部成功（省略 version 推导）
 * ========================================================================== */

test("g-701 ④ 全部成功 + 版本推导：省略 version 时同版本目标全部交付；混版本/独立目标/Backlog 整体拒绝零副作用", async () => {
  const h = makeSupervisorHarness();
  try {
    const g1 = mkGoal(h.root, "同版本成功 1");
    toReview(h.root, g1);
    const g2 = mkGoal(h.root, "同版本成功 2");
    toInProgress(h.root, g2);
    const before = snapshotMany(h.root, [g1, g2]);
    const res: any = await toolCall(h, "graph_batch_manage", { action: "accept", goals: [g1, g2] });
    assert.equal(res.all_ok, true);
    assert.equal(res.partial, false);
    assert.deepEqual(res.counts, { total: 2, succeeded: 2, failed: 0 });
    assert.equal(res.version, "v-batch", "省略 version 时由同版本目标推导");
    assert.deepEqual(batchInvariantProblems(h.root, before, res), []);

    // 混版本：写入前整体拒绝（零副作用）
    const gA = mkGoal(h.root, "混合 A", "v-a");
    toReview(h.root, gA);
    const gB = mkGoal(h.root, "混合 B", "v-b");
    toReview(h.root, gB);
    // 独立目标（standalone）/ backlog 目标不属于任何版本 ⇒ 整体拒绝
    const gStandalone = createGoal(h.root, { title: "独立目标", version: "standalone", actor: ACTOR });
    toReview(h.root, gStandalone);
    const gBacklog = createGoal(h.root, { title: "backlog 目标", actor: ACTOR });
    const eventsBefore = readEvents(h.root).length;
    const bytesA = goalSnapshot(h.root, gA).bytes;
    const bytesB = goalSnapshot(h.root, gB).bytes;
    const bytesStandalone = goalSnapshot(h.root, gStandalone).bytes;
    assert.match(
      await toolError(h, "graph_batch_manage", { action: "accept", goals: [gA, gB] }),
      /仅支持同一版本内的目标/,
    );
    assert.match(
      await toolError(h, "graph_batch_manage", { action: "accept", goals: [gStandalone] }),
      /仅支持同一版本内的目标/,
    );
    assert.match(
      await toolError(h, "graph_batch_manage", { action: "accept", goals: [gBacklog] }),
      /仅支持同一版本内的目标/,
    );
    assert.equal(readEvents(h.root).length, eventsBefore, "混版本/非版本目标拒绝零事件");
    assert.equal(goalSnapshot(h.root, gA).bytes, bytesA, "混版本拒绝不改目标");
    assert.equal(goalSnapshot(h.root, gB).bytes, bytesB, "混版本拒绝不改目标");
    assert.equal(goalSnapshot(h.root, gStandalone).bytes, bytesStandalone, "独立目标拒绝不改目标");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ⑤ 适合批量的读侧汇总（candidates）：版本过滤 + 三类集合 + 共同阻塞分组
 * ========================================================================== */

test("g-701 ⑤ 读侧汇总：同版本等待评审/可派发/共同阻塞分组；只读、确定性、版本过滤、不干扰 delta", async () => {
  const root = tempRoot();
  try {
    const gWait = mkGoal(root, "等待评审候选");
    toReview(root, gWait);
    const gWaitObjected = mkGoal(root, "有待裁决异议的评审候选");
    toReview(root, gWaitObjected);
    appendEvent(root, { actor: ACTOR, event: "review.requested", goal: gWaitObjected, details: { what: "review" } });
    appendEvent(root, {
      actor: "human:gui",
      event: "review.objected",
      goal: gWaitObjected,
      details: { objection: "证据不完整" },
    });

    const gDispatchable = mkGoal(root, "可派发目标");
    setCriteria(root, gDispatchable, ["判据一"], ACTOR); // planning + criteria.confirmed + 无前置

    const gDependsNotReady = mkGoal(root, "前置未交付目标");
    setCriteria(root, gDependsNotReady, ["判据一"], ACTOR);
    setDependsOn(root, gDependsNotReady, [gWait]);

    const gBlocked1 = mkGoal(root, "共同阻塞 A");
    setCriteria(root, gBlocked1, ["判据一"], ACTOR);
    setDependsOn(root, gBlocked1, [gWait]);
    transition(root, gBlocked1, "blocked", { actor: ACTOR, reason: "等待外部 CI 环境" });
    const gBlocked2 = mkGoal(root, "共同阻塞 B");
    setCriteria(root, gBlocked2, ["判据一"], ACTOR);
    setDependsOn(root, gBlocked2, [gWait]);
    transition(root, gBlocked2, "blocked", { actor: ACTOR, reason: "等待外部 CI 环境" });

    const gNormal = mkGoal(root, "正常执行目标");
    toInProgress(root, gNormal);
    const gDelivered = mkGoal(root, "已交付目标");
    toReview(root, gDelivered);
    resolveAccept(root, gDelivered, { actor: ACTOR, verdict: "accept" });
    // 另一版本目标：不得混入 v-batch 的结果
    const gOtherVersion = mkGoal(root, "其他版本候选", "v-other");
    toReview(root, gOtherVersion);

    const beforeEvents = readEvents(root).length;
    const beforeDeltaCursor = (goalDelta(root) as any).cursor;
    const first = batchCandidates(root, { version: "v-batch" });
    const second = batchCandidates(root, { version: "v-batch" });
    assert.deepEqual(second, first, "同一状态重复读取逐字段相同（确定性）");
    assert.equal(readEvents(root).length, beforeEvents, "candidates 只读：零事件");
    const deltaSame = goalDelta(root, { cursor: beforeDeltaCursor }) as any;
    assert.equal(deltaSame.events.pending, 0, "candidates 不改事件流，不影响 delta 游标");
    assert.ok(!JSON.stringify(first).includes(gOtherVersion), "版本过滤：其他版本目标不混入");

    assert.equal(first.ok, true);
    assert.equal(first.kind, "batch_candidates");
    assert.equal(first.version, "v-batch");
    assert.equal(first.versions.length, 1);
    const v = first.versions[0]!;
    assert.equal(v.version, "v-batch");
    assert.deepEqual(v.waiting_review.map((i) => i.goal).sort(), [gWait, gWaitObjected].sort());
    const waitItem = v.waiting_review.find((i) => i.goal === gWait)!;
    const objectedItem = v.waiting_review.find((i) => i.goal === gWaitObjected)!;
    assert.equal(waitItem.batch_eligible, true);
    assert.equal(objectedItem.batch_eligible, false, "未决异议时应先裁决异议");
    assert.equal(objectedItem.basis.open_objection, true);
    assert.deepEqual(v.dispatchable.map((i) => i.goal), [gDispatchable], "只列判据确认且前置已交付的可派发目标");
    assert.deepEqual(v.blocked.map((i) => i.goal).sort(), [gBlocked1, gBlocked2].sort());
    for (const forbidden of [gNormal, gDelivered, gDependsNotReady]) {
      const allListed = [
        ...v.waiting_review,
        ...v.dispatchable,
        ...v.blocked,
      ].map((i) => i.goal);
      assert.ok(!allListed.includes(forbidden), `正常/前置未就绪目标不得出现在可批量集合：${forbidden}`);
    }
    assert.deepEqual(v.counts, {
      total: 8,
      waiting_review: 2,
      dispatchable: 1,
      blocked: 2,
      shared_external_dependency_groups: 2,
    });

    // 共同阻塞分组：同一未交付前置（dependency）与相同阻塞原因（reason）各一组
    const depGroup = v.shared_external_dependencies.find((gr) => gr.kind === "dependency");
    assert.ok(depGroup, "必须给出共同前置依赖分组");
    assert.equal(depGroup!.key, `dependency:${gWait}`);
    assert.deepEqual(depGroup!.goals, [gBlocked1, gBlocked2].sort());
    const reasonGroup = v.shared_external_dependencies.find((gr) => gr.kind === "reason");
    assert.ok(reasonGroup, "必须给出相同阻塞原因分组");
    assert.equal(reasonGroup!.kind, "reason");
    assert.deepEqual(reasonGroup!.goals, [gBlocked1, gBlocked2].sort());
    assert.match(reasonGroup!.label, /等待外部 CI 环境/);

    // 证据下标可回到事件流核对；判定口径与 delta 的 dispatchable 一致
    const events = readEvents(root);
    for (const item of [...v.waiting_review, ...v.dispatchable, ...v.blocked]) {
      for (const e of item.evidence) {
        assert.ok(events[e.index], `evidence 下标 ${e.index} 必须对应真实事件`);
        assert.equal(events[e.index].event, e.event);
      }
    }
    const deltaBase = goalDelta(root) as any;
    assert.ok(
      deltaBase.dispatchable.some((i: any) => i.goal === gDispatchable),
      "可派发口径与 graph_delta 基线一致（同一真源投影）",
    );

    // 不传 version：返回全部版本分节
    const all = batchCandidates(root);
    assert.equal(all.version, null);
    assert.deepEqual(
      all.versions.map((x) => x.version).sort(),
      ["v-batch", "v-other"].sort(),
    );
    // 未知版本 / 非法 slug 明确拒绝
    assert.throws(() => batchCandidates(root, { version: "v-nope" }), /版本不存在/);
    assert.throws(() => batchCandidates(root, { version: "../x" }), /version 非法/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ⑥ 负向对照：绕过门禁 / 授权合并 / 失败目标被改动 ⇒ 判红
 * ========================================================================== */

test("g-701 ⑥ 负向对照：dist 变异强制 acceptance 绕过门禁 / 授权合并成一条 / 失败目标被改动 ⇒ 判红", async () => {
  // —— 真实实现先绿 ——
  const root = tempRoot();
  try {
    const gReview = mkGoal(root, "对照-待验收");
    toReview(root, gReview);
    const gPlanning = mkGoal(root, "对照-状态不对");
    setCriteria(root, gPlanning, ["判据一"], ACTOR);
    const input = [gReview, gPlanning];
    const before = snapshotMany(root, input);
    const real = batchAccept(root, { goals: input, actor: "agent:test", version: "v-batch" });
    assert.deepEqual(batchInvariantProblems(root, before, real), [], "真实实现不变量全绿");
    const realRecord = batchRecord(root, { batch_id: real.batch_id }).batch!;
    assert.deepEqual(recordIndependenceProblems(realRecord), [], "真实记录独立授权不变量全绿");

    // 变异 A：把批量里的 resolveAccept 调用改成 force:true + 人工 actor（模拟「批量伪造人工授权 force 绕过门禁」）
    // g-739（G-001 新契约）：agent:* 的 force 现在被 core 拒绝，唯一能绕过门禁的 force 是 human:* 人工授权；
    // 变异体改用它，仍证明「批量若自动带 force 绕过门禁」⇒ 不变量必判红（判别力不变）。
    mkdirSync(TMP_ROOT, { recursive: true });
    const copy = mkdtempSync(join(TMP_ROOT, "g701-mut-"));
    try {
      cpSync(DIST, copy, { recursive: true });
      const batchPath = join(copy, "core", "batch.js");
      const src = readFileSync(batchPath, "utf8");
      const anchor = 'resolveAccept(root, id, { actor, verdict: "accept" });';
      assert.equal(src.split(anchor).length - 1, 1, "变异锚点（单目标门禁调用）必须恰好出现一次");
      const mutatedSrc = src.replace(
        anchor,
        'resolveAccept(root, id, { actor: "human:gui", verdict: "accept", force: true, reason: "变异" });',
      );
      writeFileSync(batchPath, mutatedSrc);
      const mut: any = await import(pathToFileURL(batchPath).href + `?mut=force`);
      const mutRoot = tempRoot();
      try {
        const mReview = mkGoal(mutRoot, "变异-待验收");
        toReview(mutRoot, mReview);
        const mPlanning = mkGoal(mutRoot, "变异-状态不对");
        setCriteria(mutRoot, mPlanning, ["判据一"], ACTOR);
        const mBefore = snapshotMany(mutRoot, [mReview, mPlanning]);
        const mutRes = mut.batchAccept(mutRoot, {
          goals: [mReview, mPlanning],
          actor: "agent:test",
          version: "v-batch",
        });
        // force 让 planning 目标也被「接受」（绕过状态门禁）⇒ 不变量必须报红
        assert.equal(
          mutRes.results.find((r: any) => r.goal === mPlanning)?.ok,
          true,
          "变异体必须真的绕过门禁（planning 被接受）",
        );
        const problems = batchInvariantProblems(mutRoot, mBefore, mutRes);
        assert.ok(
          problems.some((p) => /绕过门禁|门禁\/落地异常/.test(p)),
          `变异 A（force 绕过门禁）必须让不变量判红，实际：${JSON.stringify(problems)}`,
        );
      } finally {
        rmSync(mutRoot, { recursive: true, force: true });
      }

      // 变异 B（dist 真实变异）：去掉逐目标授权事件的 goal 字段 ⇒ 授权记录变成共享一条
      const mergedAnchor = 'event: BATCH_EVENT_AUTHORIZED,\n            goal: id,';
      assert.equal(src.split(mergedAnchor).length - 1, 1, "变异锚点（逐目标授权事件的 goal）必须恰好出现一次");
      writeFileSync(batchPath, src.replace(mergedAnchor, "event: BATCH_EVENT_AUTHORIZED,"));
      const mutShared: any = await import(pathToFileURL(batchPath).href + `?mut=shared`);
      const sharedRoot = tempRoot();
      try {
        const s1 = mkGoal(sharedRoot, "共享变异 A");
        toReview(sharedRoot, s1);
        const s2 = mkGoal(sharedRoot, "共享变异 B");
        toReview(sharedRoot, s2);
        const sBefore = snapshotMany(sharedRoot, [s1, s2]);
        const sRes = mutShared.batchAccept(sharedRoot, {
          goals: [s1, s2],
          actor: "agent:test",
          version: "v-batch",
        });
        const sProblems = batchInvariantProblems(sharedRoot, sBefore, sRes);
        assert.ok(
          sProblems.some((p) => /共享授权|独立授权记录数/.test(p)),
          `变异 B（授权合并成共享一条）必须让不变量判红，实际：${JSON.stringify(sProblems)}`,
        );
      } finally {
        rmSync(sharedRoot, { recursive: true, force: true });
      }
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }

    // 变异 B′：记录级把逐目标授权合并成一条共享记录（无 goal / 只有一条）⇒ 不变量判红
    // 用两个成功目标构造合并场景，确保「合并成一条」有判别力
    const root2 = tempRoot();
    try {
      const a = mkGoal(root2, "合并对照 A");
      toReview(root2, a);
      const b = mkGoal(root2, "合并对照 B");
      toReview(root2, b);
      const res2 = batchAccept(root2, { goals: [a, b], actor: "agent:test", version: "v-batch" });
      const rec2 = batchRecord(root2, { batch_id: res2.batch_id }).batch!;
      assert.equal(rec2.authorization_records.length, 2);
      assert.deepEqual(recordIndependenceProblems(rec2), [], "真实双成功记录独立授权不变量全绿");
      const merged = {
        ...rec2,
        authorization_records: [rec2.authorization_records[0], rec2.authorization_records[0]],
      };
      assert.ok(
        recordIndependenceProblems(merged).length > 0,
        "变异 B（把授权合并成共享/重复一条）必须判红",
      );
      const sharedOnly = {
        ...rec2,
        authorization_records: [{ ...rec2.authorization_records[0], goal: "" }],
      };
      const sharedProblems = recordIndependenceProblems(sharedOnly);
      assert.ok(sharedProblems.some((p) => /共享授权/.test(p)), "共享授权（缺 goal）必须判红");
    } finally {
      rmSync(root2, { recursive: true, force: true });
    }

    // 变异 C：失败目标也被改动（直接把失败目标文件改掉）⇒ 同一不变量判红
    const touchedFile = findGoalFile(root, gPlanning);
    const touchedBefore = readFileSync(touchedFile, "utf8");
    writeFileSync(touchedFile, touchedBefore + "\n<!-- touched -->\n");
    const touchedProblems = batchInvariantProblems(root, before, real);
    assert.ok(
      touchedProblems.some((p) => p.includes(`失败目标被改动：${gPlanning}`)),
      `变异 C（失败目标被改动）必须让不变量判红，实际：${JSON.stringify(touchedProblems)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
