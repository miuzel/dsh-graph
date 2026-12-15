/**
 * g-682：进入 in_progress 的门禁对称性 / 幂等放行 / 报错聚合 / 还原豁免。
 *
 * 来源事故（负责人 2026-12-16 真实 DSH 实测）：一个**判据为空**的 test goal 已处于
 * in_progress，在描述列点「执行」按钮（/start-execution，不带 force）→
 * `ops.assertExecutionAdmission` 的 in_progress 幂等分支**直接放行、完全跳过准入预演** →
 * 子代理启动 → 执行中目标转入 blocked → 从 blocked 拖回执行列才报
 * 「进入 in_progress 前必须记录 rules_snapshot」（用户看到的是内部字段，且进去容易回来难）。
 *
 * 本文件锁定四件事：
 * 1. in_progress 幂等放行不再绕过准入（区分「本来就合规」与「从未过门禁」）；
 * 2. 四条路径（首进 / 还原 / 执行按钮 / 主管派发）行为一致且可预测；
 * 3. 报错一次列出全部缺项，并说明「登记判据可一次性补齐」；
 * 4. 借道 blocked 无法绕过门禁（负向）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  init,
  createGoal,
  setCriteria,
  transition,
  assertExecutionAdmission,
  findGoalFile,
  loadGoal,
  saveGoal,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import * as machine from "../domain/machine.ts";
import { apply } from "../../dist/index.js";
import { ownerConnectionStub, entryHandler, createRegisterStub, OWNER_HEADER } from "./_http-auth-harness.ts";

// ---------------------------------------------------------------------------
// 夹具：真实看板骨架（与 execution-admission-g237.test.ts 同款）
// ---------------------------------------------------------------------------

let routeDefs: any[] = [];
let webServer: any = null;

function makeBoard() {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g682-ws-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: ws });
  writeFileSync(join(ws, ".gitignore"), ".dsh-graph/\n.worktrees/\n");
  execFileSync("git", ["add", ".gitignore"], { cwd: ws });
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=t@e", "commit", "-qm", "init"], { cwd: ws });
  execFileSync("git", ["branch", "v1.0-test"], { cwd: ws });
  const root = join(ws, ".dsh-graph");
  init(root);
  return { ws, root };
}

function fakeReq(queryParams: string, body: any) {
  const listeners: Record<string, Function> = {};
  return {
    headers: { [OWNER_HEADER]: "1" },
    method: "POST",
    url: queryParams,
    on: (e: string, fn: Function) => { listeners[e] = fn; },
    _emit: () => {
      listeners.data?.(JSON.stringify(body));
      listeners.end?.();
    },
  };
}

function fakeRes() {
  const res: any = { _code: 0, _body: null };
  res.writeHead = (code: number) => { res._code = code; };
  res.end = (s: string) => { res._body = s ? JSON.parse(s) : null; };
  return res;
}

/** 插件宿主桩：只捕捉 /start-execution 的行为（spawn 次数是关键证据）。 */
function createHarness() {
  const { ws, root } = makeBoard();
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
  const capturedRequests: any[] = [];
  const registeredTools: any[] = [];
  { const stub = createRegisterStub(); routeDefs = stub.routes; webServer = stub.webServer; }

  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return webServer;
      if (name === "connection") return ownerConnectionStub();
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          listChildren: async () => [],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (opts: any) => {
            capturedRequests.push(opts);
            return { childId: "child-x", parentSessionId: "sess-super" };
          },
          interrupt: () => ({}),
        };
      }
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    webServer,
    tools: { register: (def: any) => { registeredTools.push(def); return () => {}; }, get: () => ({}) },
  };
  apply(ctx, { root });
  const toolsByName = new Map(registeredTools.map((t) => [t.name, t]));
  const execContext = {
    agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-exec" } },
    signal: new AbortController().signal,
  };
  const status = (id: string) => String(loadGoal(findGoalFile(root, id)).meta.status);
  const attemptIds = (id: string) => {
    const dir = join(root, "versions", "v1.0", "goals", id, "attempts");
    return existsSync(dir) ? readdirSync(dir).filter((d) => d.startsWith("att-")) : [];
  };
  return { ws, root, capturedRequests, toolsByName, execContext, status, attemptIds };
}

async function startExecutionHttp(h: ReturnType<typeof createHarness>, body: any) {
  const handler = entryHandler(routeDefs);
  const req = fakeReq("/api/dsh-graph/start-execution?workspace=" + encodeURIComponent(h.ws), body);
  const res = fakeRes();
  const p = handler(req, res);
  req._emit();
  await p;
  return res;
}

/** 清空质量判据小节（保留 criteria.confirmed 事件与 rules_snapshot），精确制造「判据为空但其他项在」。 */
function clearCriteriaBody(root: string, goalId: string) {
  const file = findGoalFile(root, goalId);
  const doc = loadGoal(file);
  doc.body = doc.body.replace(/## 质量判据\n[\s\S]*?(?=\n## |$)/, "## 质量判据\n\n");
  saveGoal(file, doc);
}

/** 清掉 rules_snapshot（模拟「从未过门禁」的存量脏数据）。 */
function clearRulesSnapshot(root: string, goalId: string) {
  const file = findGoalFile(root, goalId);
  const doc = loadGoal(file);
  doc.meta.rules_snapshot = null;
  saveGoal(file, doc);
}

/** 直接改写 frontmatter 的 status（绕过状态机，模拟存量脏数据 / 历史版本遗留）。 */
function forceStatus(root: string, goalId: string, status: string, extra: Record<string, any> = {}) {
  const file = findGoalFile(root, goalId);
  const doc = loadGoal(file);
  doc.meta.status = status;
  Object.assign(doc.meta, extra);
  saveGoal(file, doc);
}

function goodContext(body = "\n## 质量判据\n\n1. 有判据\n"): machine.TransitionContext {
  return { body, criteriaConfirmed: true };
}

// ===========================================================================
// 判据 1：in_progress 幂等放行不再绕过准入（本次事故的病灶）
// ===========================================================================

test("g-682 判据1（负向·病灶）：判据为空 + 已在 in_progress 的目标被 /start-execution 拒绝，不 spawn", async () => {
  const h = createHarness();
  const gid = createGoal(h.root, { title: "空判据已在执行", version: "v1.0", actor: "test" });
  // 目标本来正经（有判据/快照/确认），然后人为清空判据 —— 与负责人实测的「空 test goal」同形。
  setCriteria(h.root, gid, ["判据 A"], "test");
  transition(h.root, gid, "in_progress", { actor: "test" });
  clearCriteriaBody(h.root, gid);
  assert.equal(h.status(gid), "in_progress");

  const res = await startExecutionHttp(h, { goal: gid, worktree: false });
  assert.notEqual(res._code, 200, "判据为空且已在 in_progress 时不得放行");
  assert.match(String(res._body?.error), /执行准入拒绝/);
  assert.match(String(res._body?.error), /质量判据小节为空/, "必须点名判据为空（用户唯一能动手补的项）");
  assert.equal(h.capturedRequests.length, 0, "拒绝时不得启动子代理（spawn=0）");
  assert.equal(h.status(gid), "in_progress", "拒绝后状态不变");
  assert.deepEqual(h.attemptIds(gid), [], "拒绝时不得创建 attempt");
});

test("g-682 判据1（负向·病灶）：无 rules_snapshot 的 in_progress 目标同样被拒，不再静默放行", async () => {
  const h = createHarness();
  const gid = createGoal(h.root, { title: "无快照已在执行", version: "v1.0", actor: "test" });
  setCriteria(h.root, gid, ["判据 A"], "test");
  transition(h.root, gid, "in_progress", { actor: "test" });
  clearRulesSnapshot(h.root, gid);

  const res = await startExecutionHttp(h, { goal: gid, worktree: false });
  assert.notEqual(res._code, 200);
  assert.match(String(res._body?.error), /rules_snapshot/);
  assert.equal(h.capturedRequests.length, 0, "spawn=0");
});

test("g-682 判据1（负向·对照）：改坏前该分支会放行——直接调用 assertExecutionAdmission 也必须拒绝", () => {
  const { root } = makeBoard();
  const gid = createGoal(root, { title: "直调准入", version: "v1.0", actor: "test" });
  setCriteria(root, gid, ["判据 A"], "test");
  transition(root, gid, "in_progress", { actor: "test" });
  clearCriteriaBody(root, gid);
  // 未加门禁时这里会返回 { needsTransition: false } 并启动子代理；现在必须抛。
  assert.throws(
    () => assertExecutionAdmission(root, gid),
    /执行准入拒绝[\s\S]*质量判据小节为空/,
  );
});

test("g-682 判据1（正向）：本来就合规的 in_progress 目标续跑不受影响（幂等放行）", async () => {
  const h = createHarness();
  const gid = createGoal(h.root, { title: "合规已在执行", version: "v1.0", actor: "test" });
  setCriteria(h.root, gid, ["判据 A"], "test");
  transition(h.root, gid, "in_progress", { actor: "test" });

  const res = await startExecutionHttp(h, { goal: gid, worktree: false });
  assert.equal(res._code, 200, `合规目标必须续跑成功；body=${JSON.stringify(res._body)}`);
  assert.equal(h.capturedRequests.length, 1, "必须正常派发一次子代理");
  assert.equal(h.status(gid), "in_progress");
});

// ===========================================================================
// 判据 2：四条路径行为一致
// ===========================================================================

test("g-682 判据2：四条进入执行中路径的门禁结论一致（首进/还原/执行按钮/主管派发）", async () => {
  // 合规目标：首进（transition 无 force）、主管派发、执行按钮都放行。
  {
    const { root } = makeBoard();
    const gid = createGoal(root, { title: "合规首进", version: "v1.0", actor: "test" });
    setCriteria(root, gid, ["判据 A"], "test");
    assert.doesNotThrow(() => transition(root, gid, "in_progress", { actor: "test" }), "首进（非 force）应放行");
    assert.doesNotThrow(() => assertExecutionAdmission(root, gid), "主管派发应放行");
  }
  // 未过门禁目标：首进（非 force）与主管派发都必须拒绝。
  {
    const { root } = makeBoard();
    const gid = createGoal(root, { title: "未过门禁首进", version: "v1.0", actor: "test" });
    assert.throws(() => transition(root, gid, "in_progress", { actor: "test" }), /进入 in_progress 前需满足/);
    assert.throws(() => assertExecutionAdmission(root, gid), /执行准入拒绝/);
  }
  // 执行按钮（/start-execution）在合规目标上放行。
  {
    const h = createHarness();
    const gid = createGoal(h.root, { title: "合规执行按钮", version: "v1.0", actor: "test" });
    setCriteria(h.root, gid, ["判据 A"], "test");
    const res = await startExecutionHttp(h, { goal: gid, worktree: false });
    assert.equal(res._code, 200, `执行按钮路径对合规目标应放行；body=${JSON.stringify(res._body)}`);
  }
});

test("g-682 判据2：force 只豁免判据三项，永不豁免状态迁移合法性", () => {
  const base = { status: "planning", rules_snapshot: "v1" };
  const bad = { body: "", criteriaConfirmed: false, force: true };
  // 判据三项被 force 豁免：
  assert.doesNotThrow(() => machine.assertTransition(base, "in_progress", bad));
  // 但非法边、未变化、blocked_from 约束仍被拦：
  assert.throws(() => machine.assertTransition({ status: "draft" }, "in_progress", bad), /非法迁移/);
  assert.throws(() => machine.assertTransition({ status: "ready" }, "ready", bad), /状态未变化/);
  assert.throws(
    () => machine.assertTransition({ status: "blocked", blocked_from: "planning", rules_snapshot: "v1" }, "in_progress", bad),
    /只能解除回原状态 planning/,
  );
});

// ===========================================================================
// 判据 3：报错聚合 + 文案锁定
// ===========================================================================

test("g-682 判据3：三项全缺时一次列出全部，并说明登记判据可一次性补齐", () => {
  const missing = machine.inProgressGateMissing({ rules_snapshot: null }, "", false);
  assert.deepEqual(missing, ["criteria", "criteria-confirmed", "rules-snapshot"], "必须按用户可动手顺序列出全部三项");

  const msg = machine.formatInProgressGateError(missing);
  assert.match(msg, /^进入 in_progress 前需满足：/, "必须以用户可理解的标题开头");
  assert.match(msg, /^- 质量判据小节为空（用 graph_set_criteria 登记）/m);
  assert.match(msg, /^- 缺少 criteria\.confirmed 事件（登记判据时自动写入）/m);
  assert.match(msg, /^- 未记录 rules_snapshot（登记判据时自动写入）/m);
  assert.match(msg, /一次 graph_set_criteria 即可全部补齐/, "必须告诉用户一个动作补齐三项");
  // 三项都在场时不得把内部字段名 rules_snapshot 排在最前（本次事故的误导点）
  const firstItem = msg.split("\n").find((l) => l.startsWith("- "))!;
  assert.doesNotMatch(firstItem, /rules_snapshot/, "首条必须是判据，不能是内部字段");
});

test("g-682 判据3：只缺单项时只列该单项，且提示语按情形分流", () => {
  const onlyCriteria = machine.formatInProgressGateError(machine.inProgressGateMissing({ rules_snapshot: "v1" }, "", true));
  assert.match(onlyCriteria, /质量判据小节为空/);
  assert.doesNotMatch(onlyCriteria, /rules_snapshot/, "已满足项不得出现");

  const onlySnapshot = machine.formatInProgressGateError(machine.inProgressGateMissing({ rules_snapshot: null }, "\n## 质量判据\n\n1. x\n", true));
  assert.match(onlySnapshot, /未记录 rules_snapshot/);
  assert.match(onlySnapshot, /判据已在/, "判据已在时不得暗示再补一遍判据");
});

test("g-682 判据3：聚合文案仍包含旧版单项片段（既有调用方/CLI 契约兼容）", () => {
  const msg = machine.formatInProgressGateError(["criteria", "criteria-confirmed", "rules-snapshot"]);
  assert.match(msg, /质量判据小节必须非空/);
  assert.match(msg, /必须存在 criteria\.confirmed 事件/);
  assert.match(msg, /必须记录 rules_snapshot/);
});

test("g-682 判据3：machine 与 ops 抛出的缺项集合完全一致（防两处漂移）", () => {
  const { root } = makeBoard();
  const gid = createGoal(root, { title: "漂移守卫", version: "v1.0", actor: "test" });
  let machineErr = "";
  try {
    transition(root, gid, "in_progress", { actor: "test" });
  } catch (e) {
    machineErr = String((e as Error).message);
  }
  let opsErr = "";
  try {
    assertExecutionAdmission(root, gid);
  } catch (e) {
    opsErr = String((e as Error).message);
  }
  assert.match(machineErr, /进入 in_progress 前需满足/);
  assert.match(opsErr, /进入 in_progress 前需满足/);
  // 两者必须给出同一组缺项（同一真源函数）
  for (const frag of [/质量判据小节为空/, /缺少 criteria\.confirmed 事件/, /未记录 rules_snapshot/]) {
    assert.match(machineErr, frag);
    assert.match(opsErr, frag);
  }
});

// ===========================================================================
// 判据 4：负向 —— 借道 blocked 无法绕过门禁
// ===========================================================================

test("g-682 判据4（负向）：planning → blocked(blocked_from=planning) 无法以 in_progress 为目标借道", () => {
  const { root } = makeBoard();
  const gid = createGoal(root, { title: "借道目标", version: "v1.0", actor: "test" });
  // planning → blocked：合法（只需 reason）
  transition(root, gid, "blocked", { reason: "借道尝试", actor: "test" });
  const doc = loadGoal(findGoalFile(root, gid));
  assert.equal(doc.meta.blocked_from, "planning", "blocked_from 必须记真实来源");
  // blocked → in_progress：被 blocked_from 约束直接拒绝，根本到不了门禁豁免
  assert.throws(
    () => transition(root, gid, "in_progress", { actor: "test", force: true }),
    /只能解除回原状态 planning/,
  );
  // 只能回到 planning（还原），不触发 in_progress 门禁
  assert.doesNotThrow(() => transition(root, gid, "planning", { actor: "test" }));
  assert.equal(String(loadGoal(findGoalFile(root, gid)).meta.status), "planning");
});

test("g-682 判据4（负向）：blocked_from 缺失/非法时仍走完整门禁，不产生豁免", () => {
  const { root } = makeBoard();
  const gid = createGoal(root, { title: "脏 blocked_from", version: "v1.0", actor: "test" });
  setCriteria(root, gid, ["判据 A"], "test");
  transition(root, gid, "in_progress", { actor: "test" });
  transition(root, gid, "blocked", { reason: "阻塞", actor: "test" });
  forceStatus(root, gid, "blocked", { blocked_from: "unknown" });
  assert.throws(
    () => transition(root, gid, "in_progress", { actor: "test" }),
    /只能解除回原状态 unknown/,
    "非法 blocked_from 不得豁免",
  );
});

test("g-682 判据4（负向）：blocked_from=in_progress 的还原放行，但不会因此写入任何门禁凭据", () => {
  const { root } = makeBoard();
  const gid = createGoal(root, { title: "还原不补凭据", version: "v1.0", actor: "test" });
  setCriteria(root, gid, ["判据 A"], "test");
  transition(root, gid, "in_progress", { actor: "test" });
  transition(root, gid, "blocked", { reason: "阻塞", actor: "test" });
  // 制造「门禁变严」：清空判据后还原
  clearCriteriaBody(root, gid);
  const confirmedBefore = readEvents(root).filter((e) => e.goal === gid && e.event === "criteria.confirmed").length;
  const snapshotBefore = loadGoal(findGoalFile(root, gid)).meta.rules_snapshot;
  assert.doesNotThrow(
    () => transition(root, gid, "in_progress", { actor: "test" }),
    "还原（blocked → blocked_from=in_progress）不重复门禁",
  );
  const confirmedAfter = readEvents(root).filter((e) => e.goal === gid && e.event === "criteria.confirmed").length;
  assert.equal(confirmedAfter, confirmedBefore, "还原绝不得伪造 criteria.confirmed");
  assert.equal(loadGoal(findGoalFile(root, gid)).meta.rules_snapshot, snapshotBefore, "还原不得改动 rules_snapshot");
  assert.ok(snapshotBefore, "前置：本用例要求 rules_snapshot 原本在场");
});

test("g-682 判据4（正向）：还原豁免只对 to === blocked_from 生效，错误目标仍被拦", () => {
  const meta = { status: "blocked", blocked_from: "in_progress", rules_snapshot: null };
  // 还原到 in_progress：豁免，判据/快照缺失也放行
  assert.doesNotThrow(() => machine.assertTransition(meta, "in_progress", { body: "", criteriaConfirmed: false }));
  // 非还原目标：先撞 blocked_from 约束
  assert.throws(
    () => machine.assertTransition(meta, "review", { body: "", criteriaConfirmed: true }),
    /只能解除回原状态 in_progress/,
  );
});

test("g-682 判据4（正向）：blocked_from=planning 的还原回 planning 不需门禁（也不进 in_progress）", () => {
  const meta = { status: "blocked", blocked_from: "planning", rules_snapshot: null };
  assert.doesNotThrow(() => machine.assertTransition(meta, "planning", { body: "", criteriaConfirmed: false }));
  // 同一份 meta 要到 in_progress 仍被 blocked_from 约束拦
  assert.throws(() => machine.assertTransition(meta, "in_progress", { body: "", criteriaConfirmed: false }), /只能解除回原状态/);
});
