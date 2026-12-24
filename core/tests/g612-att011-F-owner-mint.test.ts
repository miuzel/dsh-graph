/**
 * g-755 owner-mint 专题：g-612 att-011 的 F 用例（真实 owner HTTP pause/resume）。
 * 原样从 g612-att011-start-budget-race.test.ts 迁入，断言不改；需要宿主公开 owner mint 面
 * （0.2.2-rc.5 共享栈）；参考栈 0.3.0-rc.4 无公开 mint 面 ⇒ ownerAuthSurface() 如实 fail-closed。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { claimSupervisor, closeWatchers } from "../ops.ts";
import { makeGoal, makeRealHost } from "./_g610-real-host.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sig = () => new AbortController().signal;
async function waitFor<T>(cond: () => T | null | Promise<T | null>, label: string, timeoutMs = 20000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { const v = await cond(); if (v) return v as T; await sleep(10); }
  throw new Error(`等待超时：${label}`);
}
const PROJECT30 = `supervisor:\n  session: sess-super\n  care: "true"\n  care_threshold_seconds: 30\n  care_recheck_seconds: 3600\n`;
const careOf = async (h: any) => (await h.tools.get("graph_get_settings").execute({}, { agent: h.parent, signal: sig() })).supervisor_care;
const taskOf = (st: any, childId: string) => (st.tasks ?? []).find((t: any) => t.child === childId) ?? null;
const runOf = (st: any, childId: string) => (st.runs ?? []).find((r: any) => r.child === childId) ?? null;
const setBudget = (h: any, goal: string, seconds: number | null) =>
  h.tools.get("graph_set_goal_budget").execute({ goal, budget_seconds: seconds }, { agent: h.parent, signal: sig() });
async function dispatchHeld(h: any, goal: string, marker: string) {
  h.fake.hold(marker);
  const d: any = await h.dispatch(goal, marker, { worktree: false });
  const childId = String(d.child_id ?? "");
  assert.ok(childId, "真实 child 必须已派发");
  await waitFor(() => (h.childLive(childId) === "running" ? true : null), "child running");
  return { childId, attempt: String(d.attempt ?? "att-001") };
}
async function stopAndRun(h: any, childId: string) {
  h.fake.releaseAll();
  await waitFor(() => (h.childLive(childId) !== "running" ? true : null), "child stopped");
  await sleep(250);
  return waitFor(async () => runOf(await careOf(h), childId), "run recorded");
}

test("att011-F 消息/预算编辑即时重算 + 暂停冻结预算 + 暂停态 budget_due_at 如实 null", async () => {
  const h = await makeRealHost({ relativeRoot: true, projectYaml: PROJECT30, sessionQuery: true, http: true });
  try {
    const goal = await makeGoal(h, "att011 F care semantics");
    claimSupervisor(h.root, h.parent.id, "att011:F");
    assert.equal((await setBudget(h, goal, 30) as any).new_seconds, 30);
    const { childId } = await dispatchHeld(h, goal, "ATT011-F-CHILD");
    const t0: any = taskOf(await waitFor(async () => {
      const s = await careOf(h);
      return taskOf(s, childId) ? s : null;
    }, "F first sampling"), childId);
    const base0 = Number(t0.budget_base_at);
    assert.ok(base0 > 0);

    // 真实主管消息：以当时预算重置基准（不改变 run 起点）。
    const msgAt = Date.now();
    const msgId = await h.subagents.sendMessage(h.parent, childId, [{ type: "text", text: "ATT011-F steer" }], { signal: sig() });
    assert.ok(msgId);
    await sleep(50);
    const t1: any = taskOf(await careOf(h), childId);
    assert.ok(Number(t1.budget_base_at) >= msgAt - 1_000, "消息建立新基准");
    assert.ok(Number(t1.budget_base_at) > base0);
    assert.equal(Number(t1.effective_budget_seconds), 30, "消息按当前预算 30");
    assert.equal(Number(t1.run_started_at), Number(t0.run_started_at), "消息不改变 run 起点");

    // goal 预算编辑：立即按最近基准 + 新预算重算。
    assert.equal((await setBudget(h, goal, 60) as any).new_seconds, 60);
    await sleep(30);
    const t2: any = taskOf(await careOf(h), childId);
    assert.equal(Number(t2.effective_budget_seconds), 60);
    assert.equal(Number(t2.budget_base_at), Number(t1.budget_base_at), "预算编辑不伪造消息基准");
    assert.ok(Number(t2.dueAt) > Number(t2.budget_base_at), "due 必须晚于基准");

    // 真实 owner HTTP pause：预算冻结、公开 budget_due_at 如实 null，next_due 无倒计时。
    const cookie = await h.http.mintOwnerCookie();
    const paused = await h.http.request("POST", "/api/dsh-graph/care/control", { cookie }, {
      action: "pause", workspace: h.ws, request_id: "att011-f-pause",
    });
    assert.equal(paused.status, 200, `真实 owner pause 成功：${JSON.stringify(paused.body)}`);
    const st: any = await careOf(h);
    assert.equal(st.paused, true, "paused=true");
    assert.ok(Number(st.paused_remaining_ms) > 0, "冻结剩余预算可见");
    const tp: any = taskOf(st, childId);
    assert.equal(tp.budget_due_at, null, "暂停态独立预算截止如实 null（不伪造未来时刻）");
    assert.equal(Number(tp.effective_budget_seconds), 60, "暂停不改变预算时长");

    const resumed = await h.http.request("POST", "/api/dsh-graph/care/control", { cookie }, {
      action: "resume", workspace: h.ws, request_id: "att011-f-resume",
    });
    assert.equal(resumed.status, 200, `真实 owner resume 成功：${JSON.stringify(resumed.body)}`);
    const st2: any = await careOf(h);
    assert.equal(st2.paused, false);
    assert.equal(Number(taskOf(st2, childId)?.effective_budget_seconds), 60, "恢复后预算时长仍可见");

    const run: any = await stopAndRun(h, childId);
    console.log("ATT011-F-RUN", JSON.stringify({ initial: run.budget_seconds, source: run.budget_source, changes: run.budget_changes }));
    assert.equal(run.budget_seconds, 30, "历史起点仍是 30（消息/编辑不改写历史）");
    assert.deepEqual(run.budget_changes.map((c: any) => [c.seconds, c.source]), [[60, "goal"]]);
  } finally {
    h.fake.releaseAll();
    closeWatchers();
    try { await h.shutdown(); } catch {}
  }
});

// ═════════════ D2：起点不可证的轮次里真实 goal 编辑不得被静默丢成“未变更” ═════════════
