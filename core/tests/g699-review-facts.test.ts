/**
 * g-699 att-002：**可审事实**（单一真源 `goalReviewFacts`）在 delta / decisions 的一致性。
 *
 * 真实链路（不使用改 status 字符串等替代入口）：apply(ctx) 装配真实宿主回调 +
 * `graph_start_attempt`（worktree:false）→ 真实 git 提交 → 宿主 `subagent/start` /
 * `subagent/end` 回调 → `graph_transition(review)`；必要时按真实轮次再次触发
 * `subagent/start`（R2 新一轮运行中）。
 *
 * 覆盖四态：
 *  1. 无收尾（running）⇒ 不可审；
 *  2. 异常收尾（aborted/error + 写满正文）⇒ 不可审（含未决评审异议同源处理）；
 *  3. R1 正常 review 后 R2 新一轮运行中（当前轮未收尾）⇒ 不可审；
 *  4. 真正 reviewable ⇒ 可审。
 * 断言 delta 与 decisions 对同一事实一致：可审 ↔ completed / goal_acceptance（含 accept）；
 * 不可审 ↔ unreviewable / 决策队列省略（不给 accept、不呈报 goal_acceptance/review_objection），
 * 并与 `resolveAccept` 交付门禁同结论。
 *
 * 负向对照：在 dist 私有副本把可审判据改回「只看 status=review」（reviewable 恒 true）⇒
 * 一致性断言判红，且不可审目标被误列为已完成 / goal_acceptance。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  init,
  createGoal,
  moveGoal,
  setCriteria,
  findGoalFile,
  loadGoal,
  attemptLifecycle,
  attemptArchive,
  resolveAccept,
  CRITERIA_VERIFIED_MARK,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import { goalDelta, type DeltaOk } from "../delta.ts";
import { decisionCenter, type DecisionQueueResult } from "../decisions.ts";
import { goalReviewFacts } from "../review-facts.ts";
import { apply } from "../../dist/index.js";
import { createRegisterStub, ownerConnectionStub } from "./_http-auth-harness.ts";

const repoRoot = join(import.meta.dirname, "../..");
const DIST = join(repoRoot, "dist");
const TMP_ROOT = join(repoRoot, "tmp");
const ACTOR = "human:gui";

const FULL_REPORT = [
  "## 结果",
  "",
  "改完了 A 模块。",
  "",
  "## 验证与未验证",
  "",
  "跑了 focused 测试。",
  "",
  "## 风险与裁决",
  "",
  "无阻塞。",
].join("\n");

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function commitIn(tree: string, file: string, content: string, msg: string): string {
  writeFileSync(join(tree, file), content);
  git(tree, ["add", "."]);
  git(tree, ["commit", "-qm", msg]);
  return git(tree, ["rev-parse", "HEAD"]).trim();
}

function realHostHarness(prefix: string) {
  const ws = mkdtempSync(join(tmpdir(), `dsh-graph-g699-rf-${prefix}-`));
  execFileSync("git", ["init", "-q", "-b", "main", ws]);
  git(ws, ["config", "user.email", "test@example.invalid"]);
  git(ws, ["config", "user.name", "g699-review-facts"]);
  writeFileSync(join(ws, ".gitignore"), ".dsh-graph/\n.sessions/\n.worktrees/\n");
  writeFileSync(join(ws, "a.txt"), "l1\n");
  git(ws, ["add", "."]);
  git(ws, ["commit", "-qm", "base"]);

  const root = join(ws, ".dsh-graph");
  init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super-g699\n", "utf8");

  const registeredTools: any[] = [];
  const events: Record<string, Function[]> = {};
  let auto = 0;
  const startedChildren: Array<{ id: string; label: string }> = [];
  const webServer: any = createRegisterStub().webServer;
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return webServer;
      if (name === "connection") return ownerConnectionStub();
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super-g699" }) };
      if (name === "sessionQuery") {
        return {
          observeSession: async () => ({
            projections: { values: { subagentCatalog: startedChildren.map((c) => ({ ...c, mode: "continuable" })) } },
            [Symbol.dispose]: () => {},
          }),
        };
      }
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (o: any) => {
            const id = `child-auto-${++auto}`;
            startedChildren.push({ id, label: String(o?.label ?? "") });
            return { childId: id, parentSessionId: "sess-super-g699" };
          },
          sendMessage: async () => "message-auto",
          interruptByParent: () => {},
        };
      }
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    webServer,
    tools: { register: (def: any) => { registeredTools.push(def); return () => {}; }, get: () => ({}) },
    on: (name: string, fn: Function) => { (events[name] = events[name] ?? []).push(fn); return () => {}; },
  };
  apply(ctx, { root });
  const toolsByName = new Map<string, any>(registeredTools.map((t: any) => [t.name, t]));
  const execContext = {
    // g-702 授权边界：工具调用者必须是当前主管会话（supervisor.session）；本夹具的 callTool 均为主管动作。
    agent: { id: "sess-super-g699", session: { header: { cwd: ws }, id: "sess-super-g699" } },
    signal: new AbortController().signal,
  };
  const emit = (name: string, info: any) => {
    const fns = events[name] ?? [];
    assert.ok(fns.length > 0, `apply 必须登记 ${name} 回调`);
    for (const fn of fns) fn(info);
  };
  const callTool = async (name: string, args: any) => {
    const t = toolsByName.get(name);
    assert.ok(t, `工具未注册：${name}`);
    return await t.execute(args, execContext);
  };
  const makeGoal = (title: string) => {
    const goal = createGoal(root, { title, actor: ACTOR });
    moveGoal(root, goal, { to: "standalone", actor: ACTOR });
    setCriteria(root, goal, [`判据 1：可审事实链路可达 ${CRITERIA_VERIFIED_MARK}`], ACTOR);
    return goal;
  };
  return { ws, root, emit, callTool, makeGoal };
}

type H = ReturnType<typeof realHostHarness>;

async function beginDelivery(h: H, goal: string, label: string) {
  const dispatched: any = await h.callTool("graph_start_attempt", {
    goal,
    attempt_brief: `g699 review facts ${label}`,
    worktree: false,
  });
  assert.ok(dispatched.attempt, "真实派发必须产出 attempt");
  assert.ok(dispatched.child_id, "真实派发必须启动 child");
  const runId = `run-${label}`;
  h.emit("subagent/start", { id: dispatched.child_id, runId, local: true });
  const candidate = commitIn(h.ws, "a.txt", `l1\n${label}\n`, `g699 rf ${label}`);
  return { attempt: String(dispatched.attempt), childId: String(dispatched.child_id), runId, candidate };
}

async function enterReview(h: H, goal: string) {
  await h.callTool("graph_transition", { goal, to: "review" });
  assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "真实入口必须进入 review");
}

function statusOf(h: H, goal: string): string {
  return String(loadGoal(findGoalFile(h.root, goal)).meta.status ?? "");
}

/**
 * 一致性不变量（真实输出与负向变异体共用）：
 *  - 可审 review ⇒ delta.completed(kind=review) 且 decisions 有 goal_acceptance/review_objection（含 accept 选项）；
 *  - 不可审 review ⇒ delta.unreviewable（且不在 completed），decisions 不出现目标且无 accept 选项。
 */
function consensusProblems(
  root: string,
  delta: DeltaOk,
  queue: DecisionQueueResult,
  cases: Array<{ goal: string; reviewable: boolean; expectedPhase?: string | null }>,
): string[] {
  const problems: string[] = [];
  const events = readEvents(root);
  for (const { goal, reviewable, expectedPhase } of cases) {
    const inCompleted = delta.completed.some((i) => i.goal === goal);
    const unre = delta.unreviewable.find((i) => i.goal === goal);
    const qItems = queue.items.filter((i) => i.goal === goal);
    const hasAccept = qItems.some((i) => i.options.some((o) => o.tool === "graph_resolve_accept" && o.args.verdict === "accept"));
    if (reviewable) {
      if (!inCompleted) problems.push(`可审 ${goal} 未列入 delta.completed`);
      if (unre) problems.push(`可审 ${goal} 被误列入 unreviewable`);
      if (!qItems.some((i) => i.kind === "goal_acceptance" || i.kind === "review_objection")) {
        problems.push(`可审 ${goal} 未在决策队列呈报`);
      }
      if (!hasAccept) problems.push(`可审 ${goal} 决策项缺 accept 选项`);
    } else {
      if (inCompleted) problems.push(`不可审 ${goal} 被误列为 completed（把意图当完成）`);
      if (!unre) problems.push(`不可审 ${goal} 在 delta 中静默消失（应列入 unreviewable）`);
      if (unre) {
        if (unre.basis?.reviewable !== false) problems.push(`不可审 ${goal} 的 basis.reviewable 必须为 false`);
        if (expectedPhase && unre.basis?.lifecycle_phase !== expectedPhase) {
          problems.push(`不可审 ${goal} 的 lifecycle_phase=${String(unre.basis?.lifecycle_phase)} ≠ ${expectedPhase}`);
        }
        if (typeof unre.basis?.archive_state !== "string") problems.push(`不可审 ${goal} 缺 archive_state 证据`);
        if (!Array.isArray(unre.reasons) || unre.reasons.length === 0) problems.push(`不可审 ${goal} 缺 reasons 证据`);
        if (unre.evidence.length === 0) problems.push(`不可审 ${goal} 缺可追溯事件证据`);
        for (const ref of unre.evidence) {
          const ev = events[ref.index];
          if (!ev || ev.event !== ref.event || ev.ts !== ref.ts) {
            problems.push(`不可审 ${goal} 证据下标 ${ref.index} 与事件流不一致`);
          }
        }
      }
      if (qItems.length > 0) {
        problems.push(`不可审 ${goal} 仍进入决策队列：${qItems.map((i) => i.kind).join(",")}`);
      }
      if (hasAccept) problems.push(`不可审 ${goal} 仍提供 accept 选项`);
    }
  }
  return problems;
}

/* ============================================================================
 * ① 无收尾（running）⇒ 不可审
 * ========================================================================== */

test("g-699-att-002 ① 无收尾（running）review：delta=unreviewable、decisions 不呈报、门禁一致", async () => {
  const h = realHostHarness("running");
  try {
    const goal = h.makeGoal("无收尾 review");
    const d = await beginDelivery(h, goal, "no-end");
    await enterReview(h, goal);

    const facts = goalReviewFacts(h.root, goal);
    assert.equal(facts.reviewable, false);
    assert.equal(facts.attempt, d.attempt);
    assert.equal(facts.lifecycle_phase, "running");
    assert.equal(attemptLifecycle(h.root, goal, d.attempt).phase, "running");
    assert.notEqual(attemptArchive(h.root, goal, d.attempt).state, "reviewable");

    const delta = goalDelta(h.root) as DeltaOk;
    assert.equal(delta.ok, true);
    const queue = decisionCenter(h.root);
    assert.deepEqual(
      consensusProblems(h.root, delta, queue, [{ goal, reviewable: false, expectedPhase: "running" }]),
      [],
    );
    assert.match(delta.unreviewable.find((i) => i.goal === goal)!.reason, /不可审|running/);

    // 与 resolveAccept 交付门禁同结论：不可审 ⇒ accept 被拒、零副作用。
    assert.throws(
      () => resolveAccept(h.root, goal, { actor: ACTOR, verdict: "accept" }),
      /拒绝进入 review/,
    );
    assert.equal(statusOf(h, goal), "review", "被拒后状态不变");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ② 异常收尾（error + 写满正文）⇒ 不可审（含 review.objected 同源）
 * ========================================================================== */

test("g-699-att-002 ② 异常收尾（error+正文）review：delta=unreviewable、decisions 省略（异议同源）", async () => {
  const h = realHostHarness("aborted");
  try {
    const goal = h.makeGoal("异常收尾 review");
    const d = await beginDelivery(h, goal, "error-end");
    await enterReview(h, goal);
    // 未决异议不是「可验收」的替代：不可审时同样不进 decision/review_objection。
    resolveAccept(h.root, goal, { actor: ACTOR, verdict: "object", objection: "证据不足，需要补测试" });
    // 真实宿主收尾回调：异常终止但写满正文（最危险的「看起来齐全」形态）。
    h.emit("subagent/end", {
      id: d.childId,
      runId: d.runId,
      local: true,
      stopReason: "error",
      lastAssistantMessage: [{ type: "text", text: FULL_REPORT }],
    });
    assert.equal(statusOf(h, goal), "review", "异常收尾不自行改变状态（仍停在 review）");

    const life = attemptLifecycle(h.root, goal, d.attempt);
    assert.equal(life.phase, "aborted");
    assert.equal(life.canEnterReview, false);
    assert.notEqual(attemptArchive(h.root, goal, d.attempt).state, "reviewable");
    const facts = goalReviewFacts(h.root, goal);
    assert.equal(facts.reviewable, false);
    assert.equal(facts.lifecycle_phase, "aborted");

    const delta = goalDelta(h.root) as DeltaOk;
    const queue = decisionCenter(h.root);
    assert.deepEqual(
      consensusProblems(h.root, delta, queue, [{ goal, reviewable: false, expectedPhase: "aborted" }]),
      [],
    );
    const item = delta.unreviewable.find((i) => i.goal === goal)!;
    assert.equal(item.basis.objection_pending, true, "未决异议在 basis 如实标注");
    assert.ok(!delta.decision.some((i) => i.goal === goal), "不可审 + 异议不得进入 decision");
    assert.equal(queue.items.some((i) => i.goal === goal), false, "不可审 review_objection 同源省略");

    assert.throws(
      () => resolveAccept(h.root, goal, { actor: ACTOR, verdict: "accept" }),
      /拒绝进入 review/,
    );
    assert.equal(statusOf(h, goal), "review");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ③ R1 正常 review 后 R2 新一轮运行中（当前轮未收尾）⇒ 不可审
 * ========================================================================== */

test("g-699-att-002 ③ R1 正常 review 后 R2 新一轮运行中：从可审翻转回不可审", async () => {
  const h = realHostHarness("r2-running");
  try {
    const goal = h.makeGoal("R1 review 后 R2 运行中");
    const d = await beginDelivery(h, goal, "r1");
    h.emit("subagent/end", {
      id: d.childId,
      runId: d.runId,
      local: true,
      stopReason: "completed",
      lastAssistantMessage: [{ type: "text", text: FULL_REPORT }],
    });
    await enterReview(h, goal);

    // R1 正常收尾 + 进 review：此刻真正可审。
    const before = goalReviewFacts(h.root, goal);
    assert.equal(before.reviewable, true, "R1 正常 review 后应可审");
    assert.equal(before.lifecycle_phase, "awaiting_review");
    const cursorBeforeR2 = (goalDelta(h.root) as DeltaOk).cursor;

    // R2：同一 child 的新一轮 activation（真实宿主 subagent/start 回调）——当前轮未收尾。
    h.emit("subagent/start", { id: d.childId, runId: "run-r2", local: true });
    assert.equal(statusOf(h, goal), "review", "R2 新一轮运行中，目标仍停留在 review");

    const after = goalReviewFacts(h.root, goal);
    assert.equal(after.reviewable, false);
    assert.equal(after.lifecycle_phase, "running");
    const life = attemptLifecycle(h.root, goal, d.attempt);
    assert.equal(life.phase, "running");
    assert.equal(life.canEnterReview, false);

    const delta = goalDelta(h.root, { cursor: cursorBeforeR2 }) as DeltaOk;
    assert.equal(delta.ok, true);
    assert.ok(delta.events.pending > 0, "R2 start 事件应进入增量窗口");
    const queue = decisionCenter(h.root);
    assert.deepEqual(
      consensusProblems(h.root, delta, queue, [{ goal, reviewable: false, expectedPhase: "running" }]),
      [],
    );
    assert.throws(
      () => resolveAccept(h.root, goal, { actor: ACTOR, verdict: "accept" }),
      /拒绝进入 review/,
    );
    assert.equal(statusOf(h, goal), "review");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ④ 真正 reviewable ⇒ 可审（正常路径不被误伤）
 * ========================================================================== */

test("g-699-att-002 ④ 真正 reviewable：delta=completed、decisions=goal_acceptance（含 accept），accept 成功", async () => {
  const h = realHostHarness("reviewable");
  try {
    const goal = h.makeGoal("正常可审 review");
    const d = await beginDelivery(h, goal, "ok");
    h.emit("subagent/end", {
      id: d.childId,
      runId: d.runId,
      local: true,
      stopReason: "completed",
      lastAssistantMessage: [{ type: "text", text: FULL_REPORT }],
    });
    await enterReview(h, goal);

    const facts = goalReviewFacts(h.root, goal);
    assert.equal(facts.reviewable, true);
    assert.equal(facts.reason, "reviewable");
    assert.equal(facts.lifecycle_phase, "awaiting_review");
    assert.equal(facts.archive_state, "reviewable");
    const life = attemptLifecycle(h.root, goal, d.attempt);
    assert.equal(life.canEnterReview, true);
    assert.equal(attemptArchive(h.root, goal, d.attempt).state, "reviewable");

    const delta = goalDelta(h.root) as DeltaOk;
    const queue = decisionCenter(h.root);
    assert.deepEqual(
      consensusProblems(h.root, delta, queue, [{ goal, reviewable: true }]),
      [],
    );
    const completed = delta.completed.find((i) => i.goal === goal)!;
    assert.equal(completed.kind, "review");
    assert.match(completed.reason, /等待评审/);
    assert.equal(completed.basis.reviewable, true);
    const item = queue.items.find((i) => i.goal === goal && i.kind === "goal_acceptance")!;
    assert.ok(item.options.some((o) => o.tool === "graph_resolve_accept" && o.args.verdict === "accept"));
    assert.ok(item.options.some((o) => o.tool === "graph_resolve_accept" && o.args.verdict === "object" && o.needs.includes("objection")));
    assert.ok(item.options.some((o) => o.tool === "graph_transition" && o.args.to === "in_progress"));

    // 正常可审路径交付仍成功（门禁未被误伤），处理完队列项自然消失。
    resolveAccept(h.root, goal, { actor: "human:owner", verdict: "accept" });
    assert.equal(statusOf(h, goal), "delivered");
    assert.equal(decisionCenter(h.root).items.some((i) => i.goal === goal), false);
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ⑤ 负向对照：把判据改回只看 status=review ⇒ 一致性断言判红
 * ========================================================================== */

test("g-699-att-002 ⑤ 负向对照：dist 私有副本把可审判据改回 status=review ⇒ 判红", async () => {
  const h = realHostHarness("negative");
  try {
    const bad = h.makeGoal("不可审 review");
    const badRun = await beginDelivery(h, bad, "neg-bad");
    await enterReview(h, bad);
    assert.ok(badRun.attempt);

    const good = h.makeGoal("可审 review");
    const goodRun = await beginDelivery(h, good, "neg-good");
    h.emit("subagent/end", {
      id: goodRun.childId,
      runId: goodRun.runId,
      local: true,
      stopReason: "completed",
      lastAssistantMessage: [{ type: "text", text: FULL_REPORT }],
    });
    await enterReview(h, good);

    const cases = [
      { goal: bad, reviewable: false, expectedPhase: "running" },
      { goal: good, reviewable: true },
    ];
    const realDelta = goalDelta(h.root) as DeltaOk;
    const realQueue = decisionCenter(h.root);
    assert.deepEqual(consensusProblems(h.root, realDelta, realQueue, cases), [], "真实实现必须一致");

    mkdirSync(TMP_ROOT, { recursive: true });
    const copy = mkdtempSync(join(TMP_ROOT, "g699-rf-mut-"));
    try {
      cpSync(DIST, copy, { recursive: true });
      const factsPath = join(copy, "core", "review-facts.js");
      const src = readFileSync(factsPath, "utf8");
      const anchor = "const reviewable = blocking.length === 0 && state.canEnterReview;";
      assert.equal(src.split(anchor).length - 1, 1, "变异锚点必须恰好出现一次");
      // 等价于把判据改回只看 `g.status === "review"`：reviewable 恒真。
      writeFileSync(factsPath, src.replace(anchor, "const reviewable = true;"));

      const mutDelta: any = await import(pathToFileURL(join(copy, "core", "delta.js")).href + "?mut=status-only");
      const mutDecisions: any = await import(pathToFileURL(join(copy, "core", "decisions.js")).href + "?mut=status-only");
      const mutDeltaRes: DeltaOk = mutDelta.goalDelta(h.root);
      const mutQueue: DecisionQueueResult = mutDecisions.decisionCenter(h.root);
      assert.ok(
        consensusProblems(h.root, mutDeltaRes, mutQueue, cases).length > 0,
        "把判据改回只看 status=review 必须让一致性断言判红",
      );
      assert.ok(
        mutDeltaRes.completed.some((i: any) => i.goal === bad && i.kind === "review"),
        "变异体必须把不可审 review 误列为已完成",
      );
      assert.ok(
        mutQueue.items.some((i: any) => i.goal === bad && i.kind === "goal_acceptance"
          && i.options.some((o: any) => o.tool === "graph_resolve_accept" && o.args.verdict === "accept")),
        "变异体必须对不可审 review 呈报 goal_acceptance 并给出 accept 选项",
      );
    } finally {
      const resolved = resolve(copy);
      assert.ok(resolved.startsWith(resolve(TMP_ROOT) + sep), `拒绝删除 TMP_ROOT 之外的路径：${resolved}`);
      rmSync(resolved, { recursive: true, force: true });
    }
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});
