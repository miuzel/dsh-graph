/**
 * g-755 owner-mint 专题：g-610 的「真实 HTTP owner 路径」用例（原样从 g610-single-active-real-host.test.ts 迁入，断言不改）。
 * g-756：改用真实宿主鉴权夹具（core/tests/_host-auth.ts，经 webserver/entry-url 公开入口登录），
 * 不再依赖 ownerAuthSurface()（0.3.0-rc.4 / 0.4.0-alpha.1 均可运行）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { existsSync } from "node:fs";
import { readEvents } from "../events.ts";
import { transition, loadGoal, saveGoal, findGoalFile, listWorktrees, startAttempt, bindAttemptChild } from "../ops.ts";
import { prepareAttemptWorktree } from "../worktree.ts";
import { markDeliveredAsStatePrep } from "./_state-prep.ts";
import { makeRealHost, makeGoal } from "./_g610-real-host.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, label: string, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(25);
  }
  assert.fail(`等待超时：${label}`);
}

test("g-610 rev-02 真实 HTTP owner 路径：401/403 先于业务；在途 abandon 409；第二 start 409 且零新 attempt", async () => {
  const h = await makeRealHost({ http: true });
  // g-756 att-002：`holdPrepare` 只挂在 `prepareContinuable`（0.3 无调用方，0.4 的
  // `continuable: true` 也不走它），且 `startLocal` 完成很快、`dispatch_in_flight` 会被宿主
  // 提前结算（间歇 abandon 200）。改为在宿主 runtime 的 manager（0.3/0.4 同形）的
  // `startLocal` 上装确定性屏障：`continuable: true` provider 的真实唯一启动路径就是
  // `manager.startLocal`，屏障在真实调用之前 await ⇒ spawn 未返回、`dispatch_in_flight`
  // 必然敞开（不靠扩大 waitFor 条件）；断言原样不动。
  const runtime = h.subagents as any;
  const manager = runtime?.manager;
  assert.ok(manager && typeof manager.startLocal === "function", "subagent runtime 必须已绑定 manager.startLocal（真实启动路径）");
  const origStartLocal = manager.startLocal;
  const startHold = Promise.withResolvers<void>();
  let startLocalCalls = 0;
  manager.startLocal = async function (...args: any[]) {
    startLocalCalls += 1;
    await startHold.promise;
    return origStartLocal.apply(this, args);
  };
  const restoreHold = () => {
    startHold.resolve();
    manager.startLocal = origStartLocal;
  };
  try {
    const goal = await makeGoal(h, "rev2 http inflight race");
    const path = "/api/dsh-graph/start-execution";
    const body = { goal, workspace: h.ws, attempt_brief: "http first" };
    const anon = await h.http.request("POST", path, {}, body);
    assert.ok([401, 403].includes(anon.status), `匿名必须先 401/403，实得 ${anon.status}`);
    assert.equal(h.attempts(goal).length, 0, "匿名请求零业务副作用");

    const cookie = await h.http.mintOwnerCookie();
    const firstP = h.http.request("POST", path, { cookie }, body);
    await waitFor(() => {
      const a = h.attempts(goal)[0];
      if (!a) return false;
      const f = join(dirname(findGoalFile(h.root, goal)), "attempts", a.id, "attempt.md");
      return existsSync(f) && loadGoal(f).meta.dispatch_in_flight === true && !loadGoal(f).meta.child_id;
    }, "HTTP attempt in_flight");
    await waitFor(() => startLocalCalls > 0, "宿主真实启动路径 manager.startLocal 到达（在途 hold 点生效）");
    const att = h.attempts(goal)[0];

    const ab = await h.http.request("POST", "/api/dsh-graph/abandon-attempt", { cookie }, { goal, attempt: att.id, reason: "http normal race", workspace: h.ws });
    assert.notEqual(ab.status, 200, "在途 HTTP abandon 必须拒绝");
    assert.match(String(ab.body?.error ?? ab.body), /首次子代理启动尚未结算/);
    assert.equal(h.attempts(goal).length, 1, "HTTP abandon 拒绝不得新增 attempt");

    const second = await h.http.request("POST", path, { cookie }, { goal, workspace: h.ws, attempt_brief: "http second" });
    assert.equal(second.status, 409, `第二 HTTP start 必须 409，实得 ${second.status} ${JSON.stringify(second.body)}`);
    assert.equal(h.attempts(goal).length, 1, "第二 HTTP start 不得新增 attempt");

    // g-756：`fake.hold()` 在 `releasePrepare()` 之前建好（gate 从首轮 stream 就卡住）。
    h.fake.hold();
    h.releasePrepare();
    startHold.resolve();
    const first: any = await firstP;
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body?.child_id, "原 HTTP spawn 正常 bind");
    // 0.3+/0.4 的宿主子代理启动是异步的：`await first` 返回时 child 可能还未被 registry 登记
    // （childLive 仍是 gone ⇒ 等待其登记），也可能已立即 idle/ended（gate 由轮次持有，不保证
    // registry 状态字面量是 running）。这里以后者为真实可观察信号：等待 child 被登记且
    // 状态稳定（非 gone），或已进入 running。
    await waitFor(() => {
      const live = h.childLive(first.body.child_id);
      return live === "running" || live === "idle" || live === "ended";
    }, "HTTP child running");
    assert.equal(h.attempts(goal).length, 1);
    assert.equal(readEvents(h.root).filter((e) => e.event === "attempt.bound" && e.details?.attempt === att.id).length, 1);
  } finally {
    restoreHold();
    h.fake.release();
    h.releasePrepare();
    await h.shutdown();
  }
});

test("g-610 rev-03 真实 HTTP owner：历史 delivered/idle-gone archive/delete/clean 成功；匿名 401/403 零副作用", async () => {
  const h = await makeRealHost({ gitRepo: true, http: true });
  try {
    const cookie = await h.http.mintOwnerCookie();
    // 匿名管理请求必须先认证
    for (const [path, body] of [
      ["/api/dsh-graph/archive", { goal: "g-001", workspace: h.ws }],
      ["/api/dsh-graph/delete", { goal: "g-001", workspace: h.ws }],
      ["/api/dsh-graph/worktrees/clean", { id: "x", confirm: true, workspace: h.ws }],
    ] as const) {
      const r = await h.http.request("POST", path, {}, body);
      assert.ok([401, 403].includes(r.status), `${path} 匿名必须 401/403，实得 ${r.status}`);
    }

    // 历史 delivered + gone + 无 end：HTTP archive/delete 成功
    const g1 = await makeGoal(h, "rev3 http historical", "task", true);
    transition(h.root, g1, "in_progress", { actor: "human:gui", force: true });
    const a1 = startAttempt(h.root, g1, { executor: "agent:fixture", actor: "human:gui" });
    h.fake.hold();
    const c1: any = await h.startChild("http-hist");
    await waitFor(() => h.childLive(c1.childId) === "running", "http hist running");
    bindAttemptChild(h.root, g1, a1, c1.childId, "human:gui", "sess-super");
    h.fake.release();
    await waitFor(() => h.childLive(c1.childId) === "gone", "http hist gone");
    const af = join(dirname(findGoalFile(h.root, g1)), "attempts", a1, "attempt.md");
    const d = loadGoal(af); d.meta.status_state = "done"; saveGoal(af, d);
    markDeliveredAsStatePrep(h.root, g1);
    const ar = await h.http.request("POST", "/api/dsh-graph/archive", { cookie }, { goal: g1, workspace: h.ws });
    assert.equal(ar.status, 200, JSON.stringify(ar.body));
    const dr = await h.http.request("POST", "/api/dsh-graph/delete", { cookie }, { goal: g1, workspace: h.ws });
    assert.equal(dr.status, 200, JSON.stringify(dr.body));

    // 历史 worktree + gone：HTTP clean 成功
    const g2 = await makeGoal(h, "rev3 http clean", "feature", true);
    transition(h.root, g2, "in_progress", { actor: "human:gui", force: true });
    const a2 = startAttempt(h.root, g2, { executor: "agent:fixture", actor: "human:gui" });
    const wt: any = prepareAttemptWorktree(h.root, g2, a2, { enabled: true });
    const f2 = join(dirname(findGoalFile(h.root, g2)), "attempts", a2, "attempt.md");
    let d2 = loadGoal(f2); d2.meta.worktree = wt.worktree; saveGoal(f2, d2);
    h.fake.hold();
    const c2: any = await h.startChild("http-clean");
    await waitFor(() => h.childLive(c2.childId) === "running", "http clean running");
    bindAttemptChild(h.root, g2, a2, c2.childId, "human:gui", "sess-super");
    h.fake.release();
    await waitFor(() => h.childLive(c2.childId) === "gone", "http clean gone");
    d2 = loadGoal(f2); d2.meta.status_state = "done"; saveGoal(f2, d2);
    markDeliveredAsStatePrep(h.root, g2);
    const row = listWorktrees(h.root, g2).find((c) => c.attempt === a2);
    assert.ok(row);
    const cr = await h.http.request("POST", "/api/dsh-graph/worktrees/clean", { cookie }, { id: row!.id, confirm: true, workspace: h.ws });
    assert.equal(cr.status, 200, JSON.stringify(cr.body));
  } finally {
    h.fake.release();
    await h.shutdown();
  }
});
