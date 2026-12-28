/**
 * g-748（v1.8.0）— 共享工作目录写入 attempt 并发准入（G-09）。
 *
 * G-09 事故（devshelf-review Round 2）：两个不同 goal 的 `worktree=false` Worker 在**同一物理
 * 工作目录**真实并发编辑同一批文件（约 7 分钟），造成「混合提交 + 归档失真」：旧目标 zero-diff
 * 却以 review 状态收尾。当时 `graph_start_attempt` 只按 `目标 ID + attempt ID` 管理生命周期，
 * **不校验同一工作目录是否已有未完成 attempt**。
 *
 * 本目标的不变式（判据 1–6）：
 *  1. 同一物理工作目录上的两个**活跃** attempt（`worktree=false`）并发写入被拒绝：返回已有
 *     goal/attempt/child 标识并建议等待或改用 worktree 隔离；按**规范化物理目录**（realpath /
 *     软链 / 相对路径 / 大小写别名）判定，别名不绕过；
 *  2. 独立 worktree 的并行 attempt 不被阻止；无写入风险的活跃形态不被误拒（collector、
 *     已 detached/superseded 等非写形）；
 *  3. 检查失败零副作用（不迁移状态、不建 attempt、不启动子代理）；派发失败或前序 attempt
 *     settled（result 终态）后同一目录可继续；**不以 idle 代替终态**；
 *  4. 先复现原问题（两个不同 goal 的 worktree=false 在同一物理目录并发编辑 → 混合提交 /
 *     归档失真）——修复前同目录并发**成功的两条**均会 spawn，修复后被拒绝，该复现路径被拒绝；
 *  5. G-06：Worker 本目标提交 review 是既有设计（不禁止）；只验证能否越权迁移其他目标或最终交付；
 *     确有漏洞才窄修并回归，否则记录结论（不新增门禁）；
 *  6. 复用既有 attempt 生命周期/派发准入实现（不建分布式锁）；相关既有守卫测试全部通过。
 *
 * hermetic：全部在 tmp 目录的私有看板副本内进行，不触碰仓库数据。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  init,
  createGoal,
  setCriteria,
  findGoalFile,
  loadGoal,
  startAttempt,
  transition,
  assertNoConcurrentSharedWorkdirWrite,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import { apply } from "../../dist/index.js";
import { ownerConnectionStub, entryHandler, createRegisterStub, OWNER_HEADER } from "./_http-auth-harness.ts";
// g-507：捕获到的注册定义（setup/fixture 内赋值；helper 经唯一门禁入口分发时读取）
let routeDefs: any[] = [];
let webServer: any = null;

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function canonical(p: string): string {
  try { return realpathSync(p); } catch { return p; }
}

/** 私有夹具仓库 + 分布式子代理桩；记录每次真实 spawn 以断言「零副作用」。 */
function createHarness({ gitRepo = true, spawnError = null }: { gitRepo?: boolean; spawnError?: string | null } = {}) {
  const ws = mkdtempSync(join(tmpdir(), "g748-board-"));
  if (gitRepo) {
    git(ws, ["init", "-q", "-b", "main"]);
    writeFileSync(join(ws, "README"), "x");
    writeFileSync(join(ws, ".gitignore"), ".worktrees/\n.dsh-graph/\n", "utf8");
    git(ws, ["add", "."]);
    git(ws, ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
    git(ws, ["branch", "v1.0-test"]);
  }
  const root = join(ws, ".dsh-graph");
  init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");

  const spawned: Array<{ label: string }> = [];
  const registeredTools: any[] = [];
  const stub = createRegisterStub();
  // g-748：可控的子代理 live 状态（默认 gone）。idle/running 需显式设置，避免夹具把
  // 「默认对象」误当 idle/gone 而让判据 3 的 idle 断言名不副实。
  const childStates = new Map<string, "running" | "idle">();
  routeDefs = stub.routes;
  webServer = stub.webServer;

  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return webServer;
      if (name === "connection") return ownerConnectionStub();
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return {
        get: (id: any) => {
          const key = String(id ?? "");
          if (key === "sess-super") return { id: "sess-super" };
          const st = childStates.get(key);
          if (st === "running") return { id: key, running: true };
          if (st === "idle") return { id: key, running: false };
          return null; // 未登记的 child ⇒ registry gone
        },
      };
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          listChildren: async () => [],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (opts: any) => {
            spawned.push({ label: opts.label });
            if (spawnError) throw new Error(spawnError);
            const childId = "child-" + Math.random().toString(36).slice(2, 8);
            // 新启动的 child 默认「已登记未终结」（registry=idle）；gone/running 由用例显式设置。
            childStates.set(childId, "idle");
            return { childId, parentSessionId: "sess-super" };
          },
        };
      }
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    webServer,
    tools: {
      register: (def: any) => { registeredTools.push(def); return () => {}; },
      get: () => ({}),
    },
  };

  apply(ctx, { root });
  const toolsByName = new Map(registeredTools.map((t) => [t.name, t]));
  const execContext = (agentId = "a1", sid = "sess-super") => ({
    agent: { id: agentId, session: { header: { cwd: ws }, id: sid } },
    signal: new AbortController().signal,
  });

  return {
    ws,
    root,
    spawned,
    childStates,
    setChildState: (childId: string, state: "running" | "idle" | "gone") => {
      if (state === "gone") childStates.delete(childId);
      else childStates.set(childId, state);
    },
    toolsByName,
    execContext,
    start: (args: any, ex = execContext()) => toolsByName.get("graph_start_attempt")!.execute(args, ex),
  };
}

function mkGoal(root: string, title: string, type = "task"): string {
  const goal = createGoal(root, { title, version: "v1.0", type, actor: "human:gui" });
  setCriteria(root, goal, ["判据"], "human:gui");
  return goal;
}

/** 把 attempt 落成 settled 终态（与 abandon/解绑同一 result 字段语义：终态才不再占用写入面）。 */
function settleAttempt(root: string, goalId: string, attemptId: string): void {
  const f = join(dirname(findGoalFile(root, goalId)), "attempts", attemptId, "attempt.md");
  const doc = loadGoal(f);
  doc.meta.result = "completed";
  writeFileSync(f, `${JSON.stringify(doc, null, 2)}\n`);
}

function attemptIds(root: string, goalId: string): string[] {
  const dir = join(dirname(findGoalFile(root, goalId)), "attempts");
  return existsSync(dir) ? readdirSync(dir).filter((d) => d.startsWith("att-")).sort() : [];
}

function fakeReq(method: string, query: string, body: any) {
  const listeners: Record<string, Function> = {};
  return {
    headers: { [OWNER_HEADER]: "1" },
    method,
    url: query,
    on: (e: string, fn: Function) => { listeners[e] = fn; },
    _emit: () => { listeners.data?.(JSON.stringify(body)); listeners.end?.(); },
  };
}
function fakeRes() {
  const res: any = { _code: 0, _body: null, writeHead: (c: number) => { res._code = c; }, end: (b: string) => { res._body = b ? JSON.parse(b) : null; } };
  return res;
}

/** 判定「拒绝」错误的公共断言：文案契约（并发原因 + 已有标识 + 建议）。 */
function assertConcurrencyRejection(e: any, expect: { goal?: string; attempt?: string; child?: string }) {
  assert.match(String(e?.message ?? e), /共享物理目录|同一物理目录|并发/, `拒绝文案须说明并发写入原因：${e?.message ?? e}`);
  if (expect.goal) assert.ok(e.message.includes(expect.goal), `拒绝文案须回带已有 goal 标识 ${expect.goal}：${e.message}`);
  if (expect.attempt) assert.ok(e.message.includes(expect.attempt), `拒绝文案须回带已有 attempt 标识 ${expect.attempt}：${e.message}`);
  if (expect.child) assert.ok(e.message.includes(expect.child), `拒绝文案须回带已有 child 标识 ${expect.child}：${e.message}`);
  assert.match(e.message, /等待|worktree/, `拒绝文案须建议等待或改用 worktree 隔离：${e.message}`);
  return true;
}

// ============================================================================
// 判据 4：先复现原问题（修复前同目录并发两条 worktree=false 均 spawn → 混合提交）
// ============================================================================

test("g-748 判据 4：复现 G-09——两个不同 goal 的 worktree=false 在同一物理目录并发派发", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "共享目录目标一", "task");
  const g2 = mkGoal(h.root, "共享目录目标二", "chore");

  // 修复前：两条都走 type_default（干净工作区下 task/chore 不建树）⇒ 同一物理目录两个 Worker 并发。
  const results = await Promise.allSettled([
    h.start({ goal: g1, worktree: false, attempt_brief: "改同一批文件" }),
    h.start({ goal: g2, worktree: false, attempt_brief: "也改同一批文件" }),
  ]);

  // 修复后：恰好一条被拒绝（并发准入），另一条成功；被拒者带已有 goal/attempt/child 标识。
  const rejected = results.filter((r) => r.status === "rejected");
  const accepted = results.filter((r) => r.status === "fulfilled");
  assert.equal(rejected.length, 1, `同目录并发必须恰好拒绝一条（实际拒绝 ${rejected.length} 条）`);
  const err = (rejected[0] as PromiseRejectedResult).reason;
  assert.match(String(err?.message ?? err), /共享物理目录|同一物理目录|并发/, `拒绝文案须说明并发原因：${err?.message}`);
  // 被拒者零副作用：只有一条 attempt 被创建、只有一个 child 被 spawn
  assert.equal([...attemptIds(h.root, g1), ...attemptIds(h.root, g2)].length, 1, "同目录并发只能创建一条 attempt");
  assert.equal(h.spawned.length, 1, "同目录并发只能启动一个子代理");

  // 成功的一条记录了 worktree=false（真正共享物理目录），证明复现路径即 G-09 形态
  const ok = (accepted[0] as PromiseFulfilledResult<any>).value;
  assert.equal(ok.worktree, false, "成功派发走的正是 worktree=false 共享目录路径");
});

// ============================================================================
// 判据 1：同目录并发写入被拒（带已有 goal/attempt/child 标识 + 等待/隔离建议）
// ============================================================================

test("g-748 判据 1：已有活跃共享 attempt 时，第二个不同 goal 的 worktree=false 派发被拒绝并回带已占用标识", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "先派发的共享目标", "task");
  const g2 = mkGoal(h.root, "后派发的共享目标", "chore");

  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "先开始" });
  assert.equal(r1.worktree, false, "task 干净工作区默认不建树 ⇒ 占用主工作目录");
  assert.ok(r1.attempt && r1.child_id);

  await assert.rejects(
    () => h.start({ goal: g2, worktree: false, attempt_brief: "后开始" }),
    (e: any) => assertConcurrencyRejection(e, { goal: g1, attempt: r1.attempt, child: r1.child_id }),
  );
  // 零副作用：g2 未迁移、未建 attempt、未 spawn
  const g2Doc = loadGoal(findGoalFile(h.root, g2));
  assert.notEqual(String(g2Doc.meta.status), "in_progress", "被拒目标状态不得被迁移");
  assert.deepEqual(attemptIds(h.root, g2), [], "被拒目标不得创建 attempt");
  assert.equal(h.spawned.length, 1, "被拒派发不得启动子代理");
});

test("g-748 判据 1：同一目标已有活跃共享 attempt 时再派（in_progress 幂等放行不等于可并发写）同样拒绝", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "单目标再派", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "第一次" });
  assert.ok(r1.attempt);
  // 同目标再派先撞既有 g-610 同目标活跃守卫（同一结论：不得并发建第二个 child）；
  // 其余门禁也拒绝。断言「拒绝 + 回带既有 attempt 标识 + 零副作用」。
  await assert.rejects(
    () => h.start({ goal: g1, worktree: false, attempt_brief: "第二次" }),
    (e: any) => {
      assert.match(e.message, /并发|共享物理目录|同一物理目录|已登记未终结|第二个 child/);
      assert.ok(e.message.includes(r1.attempt), `拒绝文案须回带既有 attempt 标识 ${r1.attempt}`);
      return true;
    },
  );
  assert.equal(attemptIds(h.root, g1).length, 1, "同目录并发写入不得建第二条 attempt");
  assert.equal(h.spawned.length, 1);
});

// ============================================================================
// 判据 1（别名）：规范化物理目录判定 —— 软链 / 相对路径不绕过
// ============================================================================

test("g-748 判据 1：经软链 workspace 的第二个目标同样命中同一物理目录冲突（realpath 归一）", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "真目录目标", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "先开始" });
  assert.ok(r1.attempt);

  // 造一个指向同一物理 workspace 的软链别名目录，并以该别名作为第二个请求的 workspace。
  const aliasWs = join(tmpdir(), `g748-alias-${Math.random().toString(36).slice(2, 8)}`);
  symlinkSync(h.ws, aliasWs, "dir");
  try {
    const g2 = mkGoal(h.root, "经软链别名目标", "chore");
    const handler = entryHandler(routeDefs);
    const req = fakeReq("POST", "/api/dsh-graph/start-execution?workspace=" + encodeURIComponent(aliasWs), { goal: g2, worktree: false, attempt_brief: "经软链别名" });
    const res = fakeRes();
    const p = handler(req, res);
    req._emit();
    await p;
    assert.equal(res._code, 409, `经软链别名 workspace 的派发应被判并发冲突（实际 ${res._code}: ${JSON.stringify(res._body)}）`);
    assert.ok(String(res._body?.error ?? "").includes(g1), "拒绝错误须回带已有 goal 标识");
    assert.equal(h.spawned.length, 1, "软链别名不得绕过并发准入");
  } finally {
    try { execFileSync("rm", ["-f", aliasWs]); } catch { /* ignore */ }
  }
});

// ============================================================================
// 判据 2：独立 worktree 并行不被阻止；非写入风险的活跃形态不被误拒
// ============================================================================

test("g-748 判据 2：feature/bug 独立 worktree 并行派发不被阻止（正常并行成功）", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "隔离目标一", "feature");
  const g2 = mkGoal(h.root, "隔离目标二", "bug");
  const [r1, r2] = await Promise.all([
    h.start({ goal: g1, attempt_brief: "隔离并行一" }),
    h.start({ goal: g2, attempt_brief: "隔离并行二" }),
  ]);
  assert.equal(r1.isolated, true, "feature 应建独立 worktree");
  assert.equal(r2.isolated, true, "bug 应建独立 worktree");
  assert.notEqual(canonical(r1.worktree.path), canonical(r2.worktree.path), "两棵独立 worktree 不得同路径");
  assert.equal(h.spawned.length, 2, "独立 worktree 并行均须正常启动");
});

test("g-748 判据 2：collector attempt（agent:collect）不视为写入风险，不误拒共享目录派发", async () => {
  // 手工造一条活跃的 agent:collect 共享 attempt（与真实 collector 同形：worktree=false 且 agent:collect）。
  const h = createHarness();
  const g1 = mkGoal(h.root, "collector 目标", "task");
  const a = startAttempt(h.root, g1, { executor: "agent:collect", actor: "human:gui", worktree: false, worktreeReason: "type_default" });
  const af = join(dirname(findGoalFile(h.root, g1)), "attempts", a, "attempt.md");
  const doc = loadGoal(af);
  doc.meta.child_id = "collect-child";
  writeFileSync(af, `${JSON.stringify(doc, null, 2)}\n`);

  const g2 = mkGoal(h.root, "后来共享目标", "chore");
  const r2 = await h.start({ goal: g2, worktree: false, attempt_brief: "collector 之后派发" });
  assert.ok(r2.attempt, "collector 不占写入风险 ⇒ 共享目录派发照常成功");
  assert.equal(h.spawned.length, 1, "只有后来的派发启动子代理");
});

test("g-748 判据 2：已 detached 的共享 attempt 不阻塞共享目录派发（非活跃形态）", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "已解绑目标", "task");
  const a = startAttempt(h.root, g1, { executor: "human:supervisor", actor: "human:gui", worktree: false, worktreeReason: "type_default" });
  const af = join(dirname(findGoalFile(h.root, g1)), "attempts", a, "attempt.md");
  const doc = loadGoal(af);
  doc.meta.detached = true;
  doc.meta.result = "detached";
  writeFileSync(af, `${JSON.stringify(doc, null, 2)}\n`);

  const g2 = mkGoal(h.root, "后继目标", "chore");
  const r2 = await h.start({ goal: g2, worktree: false, attempt_brief: "detached 之后派发" });
  assert.ok(r2.attempt, "detached（非活跃）不阻塞共享目录派发");
  assert.equal(h.spawned.length, 1);
});

// ============================================================================
// 判据 3：检查失败零副作用；派发失败/settled 后可继续；不以 idle 代替终态
// ============================================================================

test("g-748 判据 3：并发拒绝零副作用（不迁移状态、不建 attempt、不启动子代理）", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "持锁目标", "task");
  const g2 = mkGoal(h.root, "被拒目标", "task");
  await h.start({ goal: g1, worktree: false, attempt_brief: "占住共享目录" });
  const g2Before = loadGoal(findGoalFile(h.root, g2));
  await assert.rejects(() => h.start({ goal: g2, worktree: false, attempt_brief: "应被拒" }));
  const g2After = loadGoal(findGoalFile(h.root, g2));
  assert.equal(String(g2After.meta.status), String(g2Before.meta.status), "被拒目标状态不得变化");
  assert.deepEqual(attemptIds(h.root, g2), [], "被拒目标不得创建 attempt 目录");
  assert.equal(h.spawned.length, 1, "被拒派发不得启动子代理");
  assert.equal(readEvents(h.root).some((e) => e.event === "attempt.started" && e.goal === g2), false);
});

test("g-748 判据 3：前序共享 attempt settled（result 终态）后同一目录可继续派发", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "先绑定目标", "task");
  const g2 = mkGoal(h.root, "后继目标", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "先开始" });
  assert.ok(r1.attempt);

  settleAttempt(h.root, g1, r1.attempt);
  const r2 = await h.start({ goal: g2, worktree: false, attempt_brief: "前序已 settled" });
  assert.ok(r2.attempt, "前序 settled 后同一目录可继续派发");
  assert.equal(h.spawned.length, 2);
});

test("g-748 判据 3：不以 idle 代替终态——前序 attempt 的 child 在 registry=idle 但仍未 settled 时拒绝", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "idle 前序", "task");
  const g2 = mkGoal(h.root, "后继", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "先开始" });
  assert.ok(r1.attempt && r1.child_id);

  // 前序 child 在 registry 中真实报告 idle（{id, running:false}），但 attempt.result 仍 pending
  // 且无结束事件 ⇒ 并发准入不得把 idle 当作终态放行。
  h.setChildState(r1.child_id, "idle");
  await assert.rejects(
    () => h.start({ goal: g2, worktree: false, attempt_brief: "前序 child 仍 idle" }),
    (e: any) => assertConcurrencyRejection(e, { goal: g1, attempt: r1.attempt, child: r1.child_id }),
    "未 settled 的活跃 attempt（child registry=idle）不得被当作终态放行",
  );
});

test("g-748 判据 3（BLOCK 1）：孤立 pending attempt（无 child）不永久阻塞共享目录派发", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "旧 pending 残留", "task");
  // 模拟历史残留：落盘 result=pending、无 child、无 dispatch_in_flight、无结束事件。
  startAttempt(h.root, g1, { executor: "agent:executor", actor: "human:gui", worktree: false, worktreeReason: "type_default" });
  const g2 = mkGoal(h.root, "后继目标", "task");
  const r2 = await h.start({ goal: g2, worktree: false, attempt_brief: "旧残留之后派发" });
  assert.ok(r2.attempt, "无 child 的孤立 pending 残留不得永久占死共享目录");
});

test("g-748 判据 3（BLOCK 1）：前序 child 已在 registry=gone 的 pending 残留不阻塞共享目录派发", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "child 已 gone", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "先开始" });
  assert.ok(r1.child_id);
  // 显式把前序 child 标记为 registry=gone（真实残留：child 早已不存在）。
  h.setChildState(r1.child_id, "gone");
  const g2 = mkGoal(h.root, "后继目标", "task");
  const r2 = await h.start({ goal: g2, worktree: false, attempt_brief: "gone 之后派发" });
  assert.ok(r2.attempt, "child 已 gone 的 pending 残留不得永久阻塞共享目录");
});

test("g-748 判据 1/4（BLOCK 2）：review 状态父目标 + result=pending attempt 仍阻断同目录新目标", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "review 父目标", "task");
  const g2 = mkGoal(h.root, "后来目标", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "先开始" });
  assert.ok(r1.attempt && r1.child_id);
  // 目标进入 review（attempt.result 仍 pending，review 不结束 attempt；Worker 仍可能继续编辑）。
  transition(h.root, g1, "review", { reason: "提交 review", actor: "human:gui" });
  assert.equal(String(loadGoal(findGoalFile(h.root, g1)).meta.status), "review");
  // 让前序 child 仍以 idle 形态存活。
  h.setChildState(r1.child_id, "idle");

  await assert.rejects(
    () => h.start({ goal: g2, worktree: false, attempt_brief: "review 期间再派发" }),
    (e: any) => assertConcurrencyRejection(e, { goal: g1, attempt: r1.attempt, child: r1.child_id }),
    "review 目标只有其 attempt 终态后才放行；pending attempt 必须继续占用写入面",
  );
  assert.equal(h.spawned.length, 1, "review 目标 pending attempt 存在时不得启动第二个写入子代理");
});

test("g-748 判据 1（BLOCK 4）：跨看板（root 外 .dsh-graph* 看板根）共享同一物理工作目录仍被检出", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "看板 A 的目标", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "看板 A 占用共享目录" });
  assert.ok(r1.child_id);
  h.setChildState(r1.child_id, "idle");

  // 同一物理 workspace 下另起一块看板（不同 root，如 .dsh-graph-b），在其上派发/检查。
  const otherRoot = join(h.ws, ".dsh-graph-b");
  init(otherRoot);
  writeFileSync(join(otherRoot, "project.yaml"), "supervisor:\n  session: sess-super-b\n", "utf8");
  assert.throws(
    () => assertNoConcurrentSharedWorkdirWrite(otherRoot, {
      targetDir: h.ws,
      workspaceDir: h.ws,
      liveCheck: (id: string) => (h.childStates.get(id) ?? "gone"),
    }),
    (e: any) => assertConcurrencyRejection(e, { goal: g1, attempt: r1.attempt, child: r1.child_id }),
    "跨看板共享同一物理目录不得漏判",
  );
});

test("g-748 判据 3：派发失败（spawn 抛错）后前序 attempt 未 settled 仍拒绝；settled 后可继续", async () => {
  const h = createHarness({ spawnError: "boom" });
  const g1 = mkGoal(h.root, "spawn 失败目标", "task");
  const g2 = mkGoal(h.root, "后继目标", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "spawn 会失败" });
  assert.ok(r1.child_error, "spawn 抛错返 child_error（既有语义）");
  const a1 = attemptIds(h.root, g1)[0];
  assert.ok(a1, "spawn 失败仍留下 attempt 记录（既有语义）");
  await assert.rejects(
    () => h.start({ goal: g2, worktree: false, attempt_brief: "后继" }),
    (e: any) => assertConcurrencyRejection(e, { goal: g1, attempt: a1 }),
    "首次派发失败但 attempt 未 settled ⇒ 仍拒绝同目录并发",
  );
  settleAttempt(h.root, g1, a1);
  const r2 = await h.start({ goal: g2, worktree: false, attempt_brief: "结算后继续" });
  assert.ok(r2.attempt, "前序 settled 后同目录可继续派发");
});

// ============================================================================
// 判据 5：G-06 窄验证——Worker 本目标提交 review 是既有设计；核查越权迁移/交付
// ============================================================================

test("g-748 判据 5（G-06 核查结论）：Worker 本目标提交 review 允许；越权迁移其他目标与最终交付不可达", async () => {
  const h = createHarness();
  const g1 = mkGoal(h.root, "Worker 本目标提交 review", "task");
  const r1 = await h.start({ goal: g1, worktree: false, attempt_brief: "提交 review" });
  const workerId = r1.child_id;
  assert.ok(workerId);
  const workerExec = {
    agent: { id: workerId, session: { header: { cwd: h.ws, parentSession: "sess-super" }, id: workerId } },
    signal: new AbortController().signal,
  };

  // ① 越权：executor child 不得迁移**其他目标**（跨目标越权，G-06 窄修）。
  const g2 = mkGoal(h.root, "其他目标", "task");
  const g2Before = String(loadGoal(findGoalFile(h.root, g2)).meta.status);
  let otherMoveError: any = null;
  try {
    await h.toolsByName.get("graph_transition")!.execute({ goal: g2, to: "in_progress" }, workerExec);
  } catch (e) { otherMoveError = e; }
  assert.ok(otherMoveError, "G-06：executor child 不得迁移其他目标（须被拒绝）");
  assert.match(String(otherMoveError?.message ?? ""), /只能迁移自己的目标|不得越权迁移其他目标/, "越权须有明确拒绝文案");
  assert.equal(String(loadGoal(findGoalFile(h.root, g2)).meta.status), g2Before, "越权被拒时其他目标状态不得变化");

  // ② 越权：executor child 不得把目标直接推进 delivered（最终交付是 Human Gate）。
  let deliveredError: any = null;
  try {
    await h.toolsByName.get("graph_transition")!.execute({ goal: g1, to: "delivered" }, workerExec);
  } catch (e) { deliveredError = e; }
  assert.ok(deliveredError, "G-06：executor child 不得直接推进 delivered（最终交付归于主管/负责人）");
  assert.notEqual(String(loadGoal(findGoalFile(h.root, g1)).meta.status), "delivered", "越权被拒时目标不得 delivered");

  // ③ 既有设计：Worker 提交**本目标** review 被允许（不因 G-06 新增门禁阻断）。
  //    结果为「成功」或「被既有交付完整性门禁拦下（非 G-06 新门禁）」都算符合 G-06 结论。
  let reviewOutcome: any = null;
  try {
    reviewOutcome = await h.toolsByName.get("graph_transition")!.execute({ goal: g1, to: "review", reason: "Worker 提交 review" }, workerExec);
  } catch (e) { reviewOutcome = e; }
  if (reviewOutcome instanceof Error) {
    // 既有完整性/交付门禁可拦；但不能是 G-06 新增的「角色越权」类型拒绝
    assert.doesNotMatch(String(reviewOutcome.message), /复核子代理身份不得执行|G-06|越权/, "本目标提交 review 不得被 G-06 新门禁阻断");
  }
});
