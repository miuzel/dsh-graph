/**
 * g-751（G-14）：看板与裁决中心区分「目标工作流状态」与「宿主执行事实」，并处理陈旧 review。
 *
 * 断言面：
 *  - 纯派生 deriveHostExecutionFacts：已退出/宿主错误退出/无运行执行者/未知/等待；
 *    idle、等待子代理、长时间无事件不判 blocked；未知不冒充正常；
 *  - 看板投影 BoardGoal.host_execution 与工作流 status 分开下发；
 *  - 决策中心 execution_alerts（source=system-observed，只读，不进 items、不给动作）；
 *  - 陈旧 review（已发布版本 review 目标）不混入当前版本裁决队列，仅 stale_reviews 标注；
 *  - 只读：投影不写盘、不改 goal 状态、不产生事件。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  init,
  createGoal,
  setCriteria,
  transition,
  saveGoal,
  findGoalFile,
  boardProjection,
  deriveHostExecutionFacts,
  type HostExecutionFacts,
} from "../ops.ts";
import { appendEvent, readEvents } from "../events.ts";
import { decisionCenter } from "../decisions.ts";
import type { AttemptObservation } from "../domain/observation.ts";

const ACTOR = "human:test";

function makeRoot(): string {
  mkdirSync(tmpdir(), { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-g751-"));
  init(dir);
  return dir;
}

function withRoot(fn: (root: string) => void): void {
  const root = makeRoot();
  try { fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

function obs(activity: AttemptObservation["activity"]["kind"], health: AttemptObservation["health"]["kind"]): AttemptObservation {
  const dimension = <K extends string>(kind: K) => ({
    kind,
    label: String(kind),
    summary: String(kind),
    evidence: [{ source: "event:attempt.started", value: String(kind), at: "2026-12-27T00:00:00+08:00" }],
  });
  return {
    attempt: "att-001",
    activity: dimension(activity) as AttemptObservation["activity"],
    progress: dimension("none") as AttemptObservation["progress"],
    health: dimension(health) as AttemptObservation["health"],
  };
}

function inProgressGoal(root: string): string {
  const id = createGoal(root, { title: "执行目标", version: "v-g751", actor: ACTOR });
  setCriteria(root, id, ["判据一"], ACTOR);
  transition(root, id, "in_progress", { actor: ACTOR });
  return id;
}

/** 写入真实形状的 attempt 元数据。 */
function writeAttempt(root: string, goal: string, attempt: string, child: string | null, status = "in_progress"): void {
  const dir = dirname(findGoalFile(root, goal));
  mkdirSync(join(dir, "attempts", attempt), { recursive: true });
  saveGoal(join(dir, "attempts", attempt, "attempt.md"), {
    meta: {
      id: attempt,
      goal,
      status,
      result: "pending",
      child_id: child,
      started_at: "2026-12-27T00:00:00+08:00",
      baseline_commit: "abc123",
      status_line: "执行中",
      status_state: "working",
    },
    body: "",
  } as any);
}

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, base: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p, base);
      else out[p.slice(base.length + 1)] = readFileSync(p, "utf8");
    }
  };
  walk(root, root);
  return out;
}

function goalOf(root: string, id: string) {
  const board = boardProjection(root);
  return [...board.versions.flatMap((v) => v.goals), ...board.standalone, ...board.backlog].find((g) => g.id === id)!;
}

/* ============================================================================
 * ① 纯派生：宿主执行事实闭集与 needs_check 语义
 * ========================================================================== */

test("g-751 ① 宿主执行事实纯派生：已退出/错误退出/无执行者/未知/等待，不把等待判 blocked", () => {
  const base = { workflow_status: "in_progress", attempt: "att-001", child_id: "child-1", parent_session_id: "sess-1" };

  // 无任何事实（in_progress 无 attempt/child）⇒ 无运行执行者，待核对
  const none = deriveHostExecutionFacts({ workflow_status: "in_progress", attempt: null, child_id: null, observation: null });
  assert.equal(none.state, "no_running_executor");
  assert.equal(none.needs_check, true);
  assert.ok(none.evidence.length > 0);

  // 有 attempt 但活动事实不足 ⇒ unknown（不冒充正常），不是 blocked
  const unknown = deriveHostExecutionFacts({ workflow_status: "in_progress", attempt: "att-001", child_id: "child-1", observation: obs("none", "unknown") });
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.needs_check, true);

  // 等待（含长时间无活动的 waiting/health waiting）⇒ waiting，不判 blocked、不 alert
  const waiting = deriveHostExecutionFacts({ ...base, observation: obs("waiting", "waiting") });
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.needs_check, false);
  // 子代理主动报告阻塞（health=needs_attention，但活动仍 waiting）也不冒充宿主错误退出
  const reportedBlocked = deriveHostExecutionFacts({ ...base, observation: obs("waiting", "needs_attention") });
  assert.equal(reportedBlocked.state, "waiting");
  assert.equal(reportedBlocked.needs_check, false);

  // 运行中 ⇒ running，不 alert
  const running = deriveHostExecutionFacts({ ...base, observation: obs("active", "normal") });
  assert.equal(running.state, "running");
  assert.equal(running.needs_check, false);

  // 本轮正常结束 ⇒ 已退出（in_progress 旧状态仍待核对）
  const exited = deriveHostExecutionFacts({ ...base, observation: obs("ended", "normal") });
  assert.equal(exited.state, "exited");
  assert.equal(exited.needs_check, true);

  // 本轮异常结束（宿主错误退出）⇒ host_error_exit
  const errorExit = deriveHostExecutionFacts({ ...base, observation: obs("ended", "needs_attention") });
  assert.equal(errorExit.state, "host_error_exit");
  assert.equal(errorExit.needs_check, true);

  // 结束原因未采集 ⇒ 已退出 + 待核对（不冒充正常）
  const unknownEnd = deriveHostExecutionFacts({ ...base, observation: obs("ended", "unknown") });
  assert.equal(unknownEnd.state, "exited");
  assert.equal(unknownEnd.needs_check, true);
  assert.match(unknownEnd.summary, /待核对/);

  // 非执行态无 attempt ⇒ 不适用，不 alert
  const notApplicable = deriveHostExecutionFacts({ workflow_status: "delivered", attempt: null, child_id: null, observation: null });
  assert.equal(notApplicable.state, "not_applicable");
  assert.equal(notApplicable.needs_check, false);
});

/* ============================================================================
 * ② 看板/裁决中心：分开呈现 + execution_alerts + 不误报等待
 * ========================================================================== */

test("g-751 ② 看板下发 host_execution；in_progress 已退出/错误退出/无执行者进入 execution_alerts（非 blocked、无动作）", () => {
  withRoot((root) => {
    const gNoExec = inProgressGoal(root);
    const gWaiting = inProgressGoal(root);
    writeAttempt(root, gWaiting, "att-001", "child-wait");
    // 长时间无新活动（旧时间戳）⇒ 既有观测为 waiting；不得被判成 blocked/告警。
    appendEvent(root, { ts: "2026-12-20T00:00:00+08:00", actor: "agent:child-wait", event: "attempt.started", goal: gWaiting, details: { attempt: "att-001", child: "child-wait" } });

    const gExited = inProgressGoal(root);
    writeAttempt(root, gExited, "att-001", "child-exit");
    appendEvent(root, { actor: "agent:child-exit", event: "attempt.started", goal: gExited, details: { attempt: "att-001", child: "child-exit" } });
    appendEvent(root, { actor: "agent:child-exit", event: "attempt.results_written", goal: gExited, details: { attempt: "att-001", source: "subagent/end", stop_reason: "completed" } });

    const gError = inProgressGoal(root);
    writeAttempt(root, gError, "att-001", "child-error");
    appendEvent(root, { actor: "agent:child-error", event: "attempt.started", goal: gError, details: { attempt: "att-001", child: "child-error" } });
    appendEvent(root, { actor: "agent:child-error", event: "attempt.results_written", goal: gError, details: { attempt: "att-001", source: "subagent/end", stop_reason: "error" } });

    // 工作流状态保持 in_progress（投影不得自动改状态）
    const beforeStatus = (id: string) => goalOf(root, id).status;
    assert.equal(beforeStatus(gNoExec), "in_progress");
    assert.equal(beforeStatus(gExited), "in_progress");

    const noExec = goalOf(root, gNoExec).host_execution as HostExecutionFacts;
    assert.equal(noExec.state, "no_running_executor");
    assert.equal(noExec.needs_check, true);
    assert.equal(noExec.workflow_status, "in_progress");
    assert.ok(noExec.evidence.length > 0);

    const waiting = goalOf(root, gWaiting).host_execution as HostExecutionFacts;
    assert.equal(waiting.state, "waiting");
    assert.equal(waiting.needs_check, false);

    const exited = goalOf(root, gExited).host_execution as HostExecutionFacts;
    assert.equal(exited.state, "exited");
    assert.equal(exited.needs_check, true);

    const error = goalOf(root, gError).host_execution as HostExecutionFacts;
    assert.equal(error.state, "host_error_exit");
    assert.equal(error.needs_check, true);

    const filesBefore = snapshot(root);
    const eventsBefore = readEvents(root).length;
    const queue = decisionCenter(root);
    assert.equal(queue.count, 0, "宿主执行异常不是用户裁决项，不得进入 items");
    assert.deepEqual(queue.items, []);
    assert.equal(queue.empty, true);

    const alertGoals = queue.execution_alerts.map((a) => a.goal).sort();
    assert.deepEqual(alertGoals, [gNoExec, gExited, gError].sort(), "等待目标不得进入告警候选（不误报 idle/等待）");
    for (const a of queue.execution_alerts) {
      assert.equal(a.source, "system-observed");
      assert.equal(a.workflow_status, "in_progress");
      assert.equal(a.needs_check, true);
      assert.ok(a.label && a.summary);
      assert.ok(Array.isArray(a.evidence) && a.evidence.length > 0);
      assert.equal(a.state === "waiting" || a.state === "running", false);
    }
    assert.equal(queue.execution_alerts.find((a) => a.goal === gError)!.state, "host_error_exit");
    assert.equal(queue.execution_alerts.find((a) => a.goal === gExited)!.state, "exited");
    assert.equal(queue.execution_alerts.find((a) => a.goal === gNoExec)!.state, "no_running_executor");

    // 只读：不写盘、不产生事件、目标状态不变
    assert.deepEqual(snapshot(root), filesBefore, "board/decision 投影不得写盘");
    assert.equal(readEvents(root).length, eventsBefore, "投影不得追加事件");
    for (const id of [gNoExec, gWaiting, gExited, gError]) assert.equal(goalOf(root, id).status, "in_progress");
    assert.deepEqual(decisionCenter(root), queue, "重复读取确定性");
  });
});

/* ============================================================================
 * ③ 陈旧 review 按版本过滤/标注，不混入当前版本裁决队列
 * ========================================================================== */

function toReview(root: string, id: string): void {
  transition(root, id, "review", { actor: ACTOR });
}

function forceVersionReleased(root: string, slug: string): void {
  const file = join(root, "versions", slug, "version.md");
  const text = readFileSync(file, "utf8");
  const next = text.replace(/"status":\s*"planning"/, '"status": "released"').replace(/"status":\s*"active"/, '"status": "released"');
  assert.notEqual(next, text, "版本状态应可被测试夹具改为 released");
  writeFileSync(file, next, "utf8");
}

test("g-751 ③ 已发布版本的陈旧 review 不进入当前版本裁决队列，只在 stale_reviews 标注且记录保留", () => {
  withRoot((root) => {
    const oldGoal = createGoal(root, { title: "旧版本待验收", version: "v-old", actor: ACTOR });
    setCriteria(root, oldGoal, ["判据一"], ACTOR);
    transition(root, oldGoal, "in_progress", { actor: ACTOR });
    toReview(root, oldGoal);
    forceVersionReleased(root, "v-old");

    const currentGoal = createGoal(root, { title: "当前版本待验收", version: "v-current", actor: ACTOR });
    setCriteria(root, currentGoal, ["判据一"], ACTOR);
    transition(root, currentGoal, "in_progress", { actor: ACTOR });
    toReview(root, currentGoal);

    const eventsBefore = readEvents(root).length;
    const filesBefore = snapshot(root);
    const queue = decisionCenter(root);

    assert.deepEqual(queue.items.map((i) => `${i.goal}:${i.kind}`), [`${currentGoal}:goal_acceptance`], "旧版本 review 不得污染当前队列");
    assert.deepEqual(queue.stale_reviews.map((r) => r.goal), [oldGoal]);
    const stale = queue.stale_reviews[0];
    assert.equal(stale.kind, "goal_acceptance");
    assert.equal(stale.version, "v-old");
    assert.equal(stale.version_status, "released");
    assert.equal(stale.source, "system-observed");
    assert.match(stale.reason, /v-old/);

    // 既有 review 记录与目标状态保留（不删除、不改状态）
    assert.equal(goalOf(root, oldGoal).status, "review");
    assert.equal(readEvents(root).length, eventsBefore);
    assert.deepEqual(snapshot(root), filesBefore, "读取决策队列不得写盘");

    // 当前版本 review 仍可正常验收（delivered 人工 gate 语义不变）
    const accept = queue.items.find((i) => i.goal === currentGoal)!;
    assert.ok(accept.options.some((o) => o.tool === "graph_resolve_accept" && o.args.verdict === "accept"));
    assert.ok(accept.options.some((o) => o.tool === "graph_resolve_accept" && o.args.verdict === "object"));
  });
});
