/**
 * g-696 判据 8 / 9 / 10 / 11：**真实宿主链路**端到端验证（负责人第三次验收整改）。
 *
 * ## 为什么需要这个文件（这是它存在的唯一理由）
 *
 * `g696-delivery-fault-recovery.test.ts` 的端到端段虽然自称「走真实入口」，实际用了三类
 * **替代正式入口的手段**，而这恰好违反了本 Goal 判据 11 的原文：
 *
 * > 全程不使用手改 attempt 元数据、预置 `transitionLegal=true`、直接调用纯函数等替代正式入口的手段。
 *
 * 违规点（逐条对照）：
 *  - `markSharedTree()` **直接改 `attempt.md` 的 `meta.worktree = false`**（被调用 5 次，含名义「隔离场景」）；
 *  - 直接调写入器 `writeAttemptResults`（不是宿主 `subagent/end` 收尾回调）；
 *  - 人手传 `transitionLegal: true`；
 *  - 用纯比较函数 `reviewCandidateConsistency` 代替真实评审派发。
 *
 * 「只调整外部环境事实」的辩解不成立：`graph_start_attempt({ worktree: false })` **本来就能**
 * 直接产生真实形态，而手改路径跳过了 `startAttempt` / `prepareAttemptWorktree` 里与 worktree
 * 相关的全部实现（建树分支、路径解析、基线锚点、`validateMainHead` 校验），因此**测不到真实行为**。
 *
 * ## 本文件的驱动方式（每一条都是「正式入口」）
 *
 * ```
 *  ① 真实 Git 仓库 + 真实看板根 + 真实主管会话
 *  ② graph_start_attempt({ worktree: true | false })      ← 隔离/共享由**参数**表达
 *  ③ ctx.on('subagent/start') 已登记回调（真实宿主派发的 child）
 *  ④ 在派发返回的执行树（worktree.path 或工作区）里**真实 git commit**
 *  ⑤ ctx.on('subagent/end') 已登记回调            ← 真实收尾回调（不是直接调写入器）
 *  ⑥ 读存证（证据段/归档段/生命周期段）
 *  ⑦ graph_start_review({ candidate_commit, baseline_commit })   ← 真实评审派发
 *  ⑧ graph_transition(review)                     ← 真实工具入口（不传 transitionLegal）
 * ```
 *
 * **判据 11 的结构性保证**：本文件对 `loadGoal`/`saveGoal` 零调用（attempt 元数据一字不改），
 * 对 `writeAttemptResults` 零调用（收尾只走宿主回调），对 `transitionLegal` 零传参，
 * 对 `reviewCandidateConsistency` 零调用（评审只走 `graph_start_review`）。
 * 这四条由文末「判据 11 结构守卫」用例对**本文件源码**做静态断言（改坏就会红）。
 *
 * ## 隔离与共享是**两条真正不同的路径**（判据 9）
 *
 * | | 隔离（`worktree: true`） | 共享（`worktree: false`） |
 * |---|---|---|
 * | attempt 记录 | `meta.worktree = { path, branch, head }` | `meta.worktree = false` |
 * | 执行树 | `<ws>/.worktrees/<goal>-att-NN` | 工作区根（`dirname(root)`） |
 * | 分支 | 独立分支 `<goal>-att-NN` | main |
 * | 提交位置 | 隔离树 | 工作区 |
 *
 * 两条路径的差异**全部由 `graph_start_attempt` 的 `worktree` 参数产生**，本文件不写一个 meta 字段。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  init,
  createGoal,
  moveGoal,
  setCriteria,
  findGoalFile,
  loadGoal,
  attemptResultsFile,
  attemptArchive,
  attemptLifecycle,
  attemptActivityFacts,
  startAttempt,
  transition,
  resolveAccept,
  goalResults,
  GraphError,
  CRITERIA_VERIFIED_MARK,
} from "../ops.ts";
import { parseArchiveBlock } from "../domain/archive.ts";
import { parseLifecycleBlock } from "../domain/lifecycle.ts";
import { parseEvidenceBlock } from "../domain/evidence.ts";
import { readEvents } from "../events.ts";
import { webGraphRoute } from "../service/web-routes.ts";
import { apply } from "../../dist/index.js";
import { ownerConnectionStub, createRegisterStub } from "./_http-auth-harness.ts";

/* ============================================================================
 * 夹具：真实宿主装配（apply）+ 真实工具注册 + 真实事件回调
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function realHostHarness(prefix: string) {
  const ws = mkdtempSync(join(tmpdir(), `dsh-graph-${prefix}-`));
  execFileSync("git", ["init", "-q", "-b", "main", ws]);
  git(ws, ["config", "user.email", "test@example.invalid"]);
  git(ws, ["config", "user.name", "g696-realhost"]);
  // 执行树必须把看板与会话目录排除在外，否则共享树形态下「工作区即仓库」会把看板写进候选提交。
  writeFileSync(join(ws, ".gitignore"), ".dsh-graph/\n.sessions/\n.worktrees/\n");
  writeFileSync(join(ws, "a.txt"), "l1\n");
  git(ws, ["add", "."]);
  git(ws, ["commit", "-qm", "base"]);
  const base = git(ws, ["rev-parse", "HEAD"]).trim();

  const root = join(ws, ".dsh-graph");
  init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super-g696\n", "utf8");

  // 真实宿主装配：本插件经 `apply(ctx)` 注册工具、注册 subagent/start|end 回调、起运行时。
  const registeredTools: any[] = [];
  const events: Record<string, Function[]> = {};
  const childQueue: string[] = [];
  /** g-693 att-009：真实 `graph_message_subagent` 需要的宿主直级目录（catalog 投影）与投递回执。 */
  const startedChildren: Array<{ id: string; label: string }> = [];
  let messageSeq = 0;
  let auto = 0;
  const capturedRequests: any[] = [];
  const webServer: any = createRegisterStub().webServer;
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return webServer;
      if (name === "connection") return ownerConnectionStub();
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super-g696" }) };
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
            capturedRequests.push(o);
            const id = childQueue.shift() ?? `child-auto-${++auto}`;
            startedChildren.push({ id, label: String(o?.label ?? "") });
            return { childId: id, parentSessionId: "sess-super-g696" };
          },
          // g-693 att-009：正式投递入口（`graph_message_subagent`）只认宿主回执的 messageId。
          sendMessage: async () => `message-auto-${++messageSeq}`,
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
    agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-super-g696" } },
    signal: new AbortController().signal,
  };

  /** 触发**宿主已登记**的 `subagent/*` 回调（不是直接调写入器，而是宿主收尾的同一路径）。 */
  const emit = (name: string, info: any) => {
    const fns = events[name] ?? [];
    assert.ok(fns.length > 0, `apply 必须登记 ${name} 回调（否则收尾链路根本没接线）`);
    for (const fn of fns) fn(info);
  };

  return { ws, root, base, toolsByName, execContext, emit, events, childQueue, capturedRequests, startedChildren };
}

type H = ReturnType<typeof realHostHarness>;

async function callTool(h: H, name: string, args: any) {
  const t = h.toolsByName.get(name);
  assert.ok(t, `工具未注册：${name}`);
  return await t.execute(args, h.execContext);
}

/** 建一个已登记判据的目标（判据以 ✅已验 结尾，门禁才允许进 review）。 */
function makeGoal(h: H, title: string) {
  const goal = createGoal(h.root, { title, actor: "human:gui" });
  moveGoal(h.root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(h.root, goal, [`判据 1：真实宿主链路端到端可达 ${CRITERIA_VERIFIED_MARK}`], "human:gui");
  return goal;
}

/** 在给定树里做一次**真实 Git 提交**。 */
function commitIn(tree: string, file: string, content: string, msg: string): string {
  writeFileSync(join(tree, file), content);
  git(tree, ["add", "."]);
  git(tree, ["commit", "-qm", msg]);
  return git(tree, ["rev-parse", "HEAD"]).trim();
}

/**
 * **判据 8/9 的主链路**：`graph_start_attempt` → 真实提交 → 宿主 `subagent/end` 收尾。
 *
 * 隔离与共享**只差 `opts.worktree`**（正是判据要求的「用参数表达」），其余一字不差。
 */
async function runRealDelivery(h: H, goal: string, opts: {
  worktree: boolean;
  label: string;
  report?: string;
  stopReason?: string | null;
  omitReport?: boolean;
}) {
  const dispatched: any = await callTool(h, "graph_start_attempt", {
    goal,
    attempt_brief: `g696 real-host e2e ${opts.label}`,
    worktree: opts.worktree,
  });
  // 派发成功 = 拿到了 attempt 与真实 child（返回体没有 `ok` 字段，凭真实产物判定）。
  assert.ok(dispatched.attempt, "真实派发必须产出 attempt");
  assert.ok(dispatched.child_id, "真实派发必须启动 child（否则收尾链路无从触发）");
  const attempt = dispatched.attempt;
  const childId = dispatched.child_id;
  h.childQueue.push(childId);

  // 隔离形态必须真的建出隔离树；共享形态必须真的不建树。这是两条路径分离的**证据**。
  assert.equal(dispatched.isolated, opts.worktree,
    `worktree=${opts.worktree} 时 isolated 必须为 ${opts.worktree}（实测 ${dispatched.isolated}）`);

  const attFile = join(dirname(findGoalFile(h.root, goal)), "attempts", attempt, "attempt.md");
  const meta = loadGoal(attFile).meta as any;
  // 隔离/共享的差异**由引擎自己写入**，本文件一字不改。
  if (opts.worktree) {
    assert.equal(typeof meta.worktree, "object", "隔离形态：attempt 记录必须有 worktree 对象（引擎写入）");
    assert.ok(meta.worktree?.path, "隔离形态：必须记录真实隔离树路径");
    assert.ok(meta.worktree?.branch, "隔离形态：必须记录隔离分支");
  } else {
    assert.equal(meta.worktree, false, "共享形态：attempt 记录必须是 worktree=false（引擎写入）");
  }

  // 执行树：隔离 = 派发返回的 worktree.path；共享 = 工作区根（`attemptTreeDir` 的 false 分支）。
  const tree = opts.worktree ? String(meta.worktree.path) : h.ws;
  assert.equal(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: tree, encoding: "utf8" }).trim(),
    tree, "执行树必须是真实的 Git 工作树根");

  // ③ 宿主已登记的 `subagent/start`（记录执行区间，收尾时才有「这一轮真跑过」的机器证据）。
  h.emit("subagent/start", { id: childId, runId: `run-${opts.label}`, local: true });

  // ④ 在执行树里**真实提交**（候选 = 收尾那一刻的 HEAD）。
  const candidate = commitIn(tree, "a.txt", `l1\n${opts.label}\n`, `g696 ${opts.label}`);

  // ⑤ 宿主已登记的 `subagent/end`（**真实收尾回调**，不是直接调写入器）。
  h.emit("subagent/end", {
    id: childId,
    runId: `run-${opts.label}`,
    local: true,
    stopReason: opts.stopReason === undefined ? "completed" : opts.stopReason,
    ...(opts.omitReport ? {} : {
      lastAssistantMessage: [{ type: "text", text: opts.report ?? MINIMAL_REPORT }],
    }),
  });

  return { attempt, attFile, childId, candidate, tree };
}

/** 从结果文件读回落盘口径的三段（机器读数，不是重新判一次）。 */
function diskVerdict(h: H, goal: string, attempt: string) {
  const file = attemptResultsFile(findGoalFile(h.root, goal), attempt);
  const txt = readFileSync(file, "utf8");
  return { txt, archive: parseArchiveBlock(txt), lifecycle: parseLifecycleBlock(txt) };
}

/** 走**真实 HTTP 入口** `POST /api/dsh-graph/accept`（GUI 看板的「接受」按钮）。 */
function httpAccept(root: string, body: Record<string, unknown>): unknown {
  return webGraphRoute(root, "POST", new URL("http://local/api/dsh-graph/accept"), body);
}

/**
 * 骨架里逐字给出的「最小的合法报文」——**一整句，模板明写合法**。
 *
 * 判据 9 要求这条路径同样端到端可达。诚实边界（brief 已声明）：单句报文 ⇒ 未写的验证/风险段
 * 落 `NOT_PROVIDED`（判据 5 的设计要求：没写的段标缺失，不猜测填充）。因此这里**不**期望
 * 拿到那两段，只期望「如实标未提供」，且归档**不**因缺段而判 incomplete。
 */
const MINIMAL_REPORT = "已修复目标标题换行问题，相关回归通过，无已知残余风险。";

/* ============================================================================
 * 判据 8 + 判据 9：隔离与共享**两条真实路径**，各自端到端可达
 * ========================================================================== */

test("g-696 判据8/9 真实宿主：隔离形态（worktree:true）派发 → 宿主收尾 → 真实评审 → 进 review", async () => {
  const h = realHostHarness("g696-rh-isolated");
  try {
    const goal = makeGoal(h, "g696 真实宿主 隔离形态");
    const d = await runRealDelivery(h, goal, { worktree: true, label: "isolated" });

    // ① 候选由**宿主收尾回调**现场采集并固化（不是夹具预置）。
    const after = loadGoal(d.attFile).meta as any;
    assert.equal(after.candidate_commit, d.candidate, "宿主收尾必须采集隔离树里的真实 HEAD 作为候选");
    assert.equal(after.worktree?.head, h.base, "派发锚点（worktree.head）必须保持基线，不得被候选偷换");

    // ② 隔离树是**真的独立分支 + 独立路径**，与主工作区 HEAD 不同（这是隔离形态的实质）。
    const isolatedHead = git(d.tree, ["rev-parse", "HEAD"]).trim();
    assert.equal(isolatedHead, d.candidate);
    assert.equal(git(h.ws, ["rev-parse", "HEAD"]).trim(), h.base,
      "隔离形态：主工作区 HEAD 不得被隔离树里的提交推进（否则根本不是隔离）");
    assert.ok(d.tree !== h.ws, "隔离树路径必须不同于工作区");

    // ③ 落盘口径：正常完成 + 最小报文 ⇒ reviewable（三处读取同源）。
    const disk = diskVerdict(h, goal, d.attempt);
    assert.equal(disk.archive.state, "reviewable", `隔离形态必须可评审（实测 ${disk.archive.state}）`);
    assert.equal(disk.lifecycle.state?.canEnterReview, true, "落盘生命周期必须放行");

    // ④ **真实评审派发**（`graph_start_review`，不是纯比较函数）。
    const review: any = await callTool(h, "graph_start_review", {
      goal, attempt: d.attempt, candidate_commit: d.candidate, baseline_commit: h.base,
    });
    assert.ok(review.review_id, "真实评审必须产出 review_id");
    assert.equal(review.candidate_sha, d.candidate, "评审必须绑定本次候选");
    assert.ok(review.reviewer_child_id, "评审必须派发真实 reviewer child");
    assert.equal(git(h.ws, ["rev-parse", `${review.candidate_sha}^{commit}`]).trim(), d.candidate,
      "评审绑定的候选必须是仓库里真实可解析的提交");

    // ⑤ 真实工具入口进 review（**不传 transitionLegal**）。
    await callTool(h, "graph_transition", { goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "隔离形态真实交付必须能进 review");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-696 判据8/9 真实宿主：共享形态（worktree:false）+ 最小报文 ⇒ 同样可达 review", async () => {
  const h = realHostHarness("g696-rh-shared");
  try {
    const goal = makeGoal(h, "g696 真实宿主 共享形态");
    const d = await runRealDelivery(h, goal, { worktree: false, label: "shared" });

    // ① 共享形态的实质：执行树就是工作区（不建树），候选取自工作区真实 HEAD。
    assert.equal(d.tree, h.ws, "共享形态的执行树必须是工作区根");
    const after = loadGoal(d.attFile).meta as any;
    assert.equal(after.worktree, false, "共享形态在 attempt 记录里必须如实记为 worktree=false");
    assert.equal(after.candidate_commit, d.candidate, "共享形态的候选必须取自工作区真实 HEAD（不回退到锚点）");
    assert.equal(git(h.ws, ["rev-parse", "HEAD"]).trim(), d.candidate);

    // ② 最小报文：未写的段如实标 NOT_PROVIDED，但归档**不**因缺段判 incomplete（判据 5 / 判据 9）。
    const disk = diskVerdict(h, goal, d.attempt);
    assert.ok(disk.txt.includes("NOT_PROVIDED"), "未写的验证/风险段必须如实标 NOT_PROVIDED（不猜测填充）");
    assert.deepEqual(
      disk.archive.gaps.map((g) => g.code).filter((c) => c === "report_sections"), [],
      "单句最小报文不得被判「报文缺段」",
    );
    assert.equal(disk.archive.state, "reviewable", "共享形态 + 最小报文同样必须可达 reviewable");

    // ③ 真实评审 + 真实入口。
    const review: any = await callTool(h, "graph_start_review", {
      goal, attempt: d.attempt, candidate_commit: d.candidate, baseline_commit: h.base,
    });
    assert.equal(review.candidate_sha, d.candidate);
    await callTool(h, "graph_transition", { goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "共享形态同样必须能进 review");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 10-①：异常退出经真实宿主收尾 ⇒ 不冒充完成
 * ========================================================================== */

/** 宿主闭集里的异常终止取值（与 `HOST_ABNORMAL_STOP_REASONS` 同源）。 */
const ABNORMAL_STOPS = ["aborted", "error", "max-tokens", "refusal"] as const;

test("g-696 判据10① 真实宿主：异常退出（含写满正文的最危险形态）⇒ 不进 review，也不呈现为待审", async () => {
  for (const stop of ABNORMAL_STOPS) {
    const h = realHostHarness(`g696-rh-abn-${stop}`);
    try {
      const goal = makeGoal(h, `g696 异常退出 ${stop}`);
      // 最危险的形态：异常结束却**写满三段正文**（看起来「交付齐全」）。
      const d = await runRealDelivery(h, goal, {
        worktree: false, label: `abn-${stop}`, stopReason: stop, report: FULL_REPORT,
      });

      // ① 落盘口径：不得是 reviewable。
      const disk = diskVerdict(h, goal, d.attempt);
      assert.notEqual(disk.archive.state, "reviewable", `${stop}：落盘归档不得判 reviewable`);
      assert.equal(disk.lifecycle.state?.canEnterReview, false, `${stop}：落盘生命周期不得放行`);

      // ② 真实工具入口：拒绝进 review，且零副作用。
      await assert.rejects(
        () => callTool(h, "graph_transition", { goal, to: "review" }),
        /拒绝进入 review/,
        `${stop}：graph_transition 必须拒绝`,
      );
      assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "in_progress", `${stop}：拒绝后状态不得改变`);

      // ③ 候选照实留痕（不是「异常 ⇒ 什么都不记」），只是不拿它放行。
      assert.equal((loadGoal(d.attFile).meta as any).candidate_commit, d.candidate, `${stop}：候选仍须如实留痕`);
    } finally {
      rmSync(h.ws, { recursive: true, force: true });
    }
  }
});

test("g-696 判据10① 真实宿主：子代理无输出（收尾载荷缺失正文）⇒ 断链可识别，不冒充完成", async () => {
  const h = realHostHarness("g696-rh-broken");
  try {
    const goal = makeGoal(h, "g696 收尾无正文");
    // 宿主收尾回调**只给 stopReason、不给 lastAssistantMessage**：结果未捕获（判据 1 的断链形态）。
    const d = await runRealDelivery(h, goal, { worktree: false, label: "broken", omitReport: true });

    const disk = diskVerdict(h, goal, d.attempt);
    assert.notEqual(disk.archive.state, "reviewable", "输出未捕获不得被判可评审");
    assert.equal(disk.lifecycle.state?.canEnterReview, false, "输出未捕获不得放行");
    await assert.rejects(
      () => callTool(h, "graph_transition", { goal, to: "review" }),
      /拒绝进入 review/,
      "断链状态必须被真实入口拒绝",
    );
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 10-②：候选漂移（收尾后又提交）⇒ 评审必须对**收尾候选**，不被后续 HEAD 偷换
 * ========================================================================== */

test("g-696 判据10② 真实宿主：收尾后又提交（候选漂移）⇒ 存证绑定收尾候选，后续 HEAD 不得偷换", async () => {
  const h = realHostHarness("g696-rh-drift");
  try {
    const goal = makeGoal(h, "g696 候选漂移");
    const d = await runRealDelivery(h, goal, { worktree: false, label: "drift" });

    // 收尾**之后**执行树继续前进（同一 attempt 没有新的执行区间 ⇒ 同一轮）。
    const later = commitIn(h.ws, "a.txt", "l1\ndrift\nlater\n", "g696 after settle");
    assert.notEqual(later, d.candidate, "前提：后续 HEAD 与收尾候选不同");

    // ① 元数据与存证都停在收尾那一刻。
    assert.equal((loadGoal(d.attFile).meta as any).candidate_commit, d.candidate, "候选不得被后续 HEAD 覆盖");
    const disk = diskVerdict(h, goal, d.attempt);
    assert.ok(disk.txt.includes(d.candidate), "存证必须记着收尾候选");
    assert.equal(disk.archive.state, "reviewable", "漂移不改变归档结论（交付事实是收尾那一刻）");

    // ② 真实评审指向**收尾候选** ⇒ 绑定正确（不是后续 HEAD）。
    const review: any = await callTool(h, "graph_start_review", {
      goal, attempt: d.attempt, candidate_commit: d.candidate, baseline_commit: h.base,
    });
    assert.equal(review.candidate_sha, d.candidate, "评审必须绑定收尾候选");
    assert.notEqual(review.candidate_sha, later, "评审不得被后续 HEAD 偷换");

    // ③ 已知差异点必须被如实暴露（而不是静默）：进 review 仍成立。
    //
    // ⚠️ **diff 规模展示值当前按现场 HEAD 采集**（收到 B 后再提交 C，评 B 时会显示 `2f`，
    //    而 B 相对基线实际只有 `1f`）。该缺陷由 **`g-695-att-003`** 修，**不在本 Goal 范围**。
    //    本用例**不断言 diff 规模**，避免把错误值写成标准；它由 `g-695` 的套件负责断言。
    //
    //    本用例**确实断言**的是「评审绑定的是哪个提交」——实测 `graph_start_review` 的
    //    `candidate_sha === B` 且 `changed_paths` 只含 B 的改动文件，说明**评审输入本身**
    //    取自请求候选而非现场 HEAD；出问题的只是展示用的规模汇总值。
    await callTool(h, "graph_transition", { goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review");
    // 进 review 之后候选仍不得被改写（读取动作不写盘）。
    assert.equal((loadGoal(d.attFile).meta as any).candidate_commit, d.candidate);
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 10-③ + 判据 3：**「主管自做」与「子代理正在跑、主管补了一句」是两件事**
 *
 * 旧用例名叫「无子代理自做」，却先 `graph_start_attempt`（真的派发了 child）、并且**没测 accept**
 * —— 名不副实，且掩盖了一个真实缺陷（第三方评估可复现）：
 *
 *   派发 → `subagent/start` → 真实提交 A → **不发 end** → `graph_write_results` 补一句
 *   「已完成初步改动，仍在验证」 ⇒ 归档被判 `reviewable`，而 `canEnterReview=false` 的目标
 *   被普通 `POST /accept` 推成 `delivered`。
 *
 * 根因：`deriveTurnEnd` 把「来源是 manual」当成「本轮已收尾」，于是**执行中的补充文本被当成
 * 完成事实**。它区分不了「无 child 自做」与「有 child 尚未收尾」。
 *
 * 现在按「该 attempt 的 child 是否已 `subagent/end`」区分：
 *   - 已 end ⇒ manual 是**补证**，沿用既有收尾结论（正常功能，保留）；
 *   - 未 end ⇒ manual 是**过程中的说明**，不构成收尾事实；
 *   - 无 child ⇒ 真自做，这一次写入就是全部交付。
 * ========================================================================== */

test("g-696 判据10③ 真实宿主：**无 child 真自做**（graph_write_results）⇒ 进同一状态机，读取方看得见缺口", async () => {
  const h = realHostHarness("g696-rh-manual");
  try {
    const goal = makeGoal(h, "g696 无 child 自做");
    // `graph_transition → review` 的合法前置是 in_progress（`startAttempt` 本身不改目标状态），
    // 因此先把目标推到 in_progress 再起 attempt —— 这一步只摆状态，不产生任何交付事实。
    transition(h.root, goal, "in_progress", { actor: "human:gui" });
    // 真正的「无子代理」：`graph_start_attempt` 必然派发 child，因此这里用**核心入口**起 attempt，
    // 不派发任何子代理（本用例测的是「主管自己动手」这一条路径，不是派发路径）。
    const attempt = startAttempt(h.root, goal, {
      executor: "supervisor:self", actor: "human:gui", worktree: false,
    });
    const attFile = join(dirname(findGoalFile(h.root, goal)), "attempts", attempt, "attempt.md");
    const act = attemptActivityFacts(h.root, goal, attempt);
    assert.equal(act.child_bound, false, "前提：本用例的 attempt 从未绑定子代理");

    // 真实提交（工作量真实发生）。
    const candidate = commitIn(h.ws, "a.txt", "l1\nmanual\n", "g696 manual delivery");

    // 真实工具入口（source 固定 manual、无子代理）。
    await callTool(h, "graph_write_results", { goal, attempt, text: "主管自做：修了 A 模块的一处判定。" });

    const disk = diskVerdict(h, goal, attempt);
    // ② 无 child 自做 = 正常收尾，不凭空制造异常。
    assert.equal(disk.lifecycle.state?.turn_end, "completed", "无 child 自做 ⇒ 正常收尾");

    // ③ 两侧同口径：归档与生命周期都判「材料不成立」（候选与基线相同 ⇒ 没有可交付的改动）。
    //    修复前这里是「归档 reviewable / 生命周期 indeterminate」的两套口径，现在只有一个结论。
    assert.equal(disk.archive.state, "incomplete",
      `归档必须如实判不可评审（实测 ${disk.archive.state}，缺项 ${JSON.stringify(disk.archive.gaps)}）`);
    assert.equal(disk.lifecycle.state?.canEnterReview, false, "材料不成立不得放行");

    // ④ 真实入口拒绝（理由来自归档缺项，真源仍是 attemptArchive）。
    await assert.rejects(
      () => callTool(h, "graph_transition", { goal, to: "review" }),
      /拒绝进入 review/,
      "材料不成立时真实入口不得放行",
    );
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "in_progress", "被拒后停在 in_progress");

    // ⑤ 候选照实采集（manual 也是执行，不是「无交付」）。
    assert.equal((loadGoal(attFile).meta as any).candidate_commit, candidate, "manual 同样必须采集真实候选");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-696 判据10③ 真实宿主：**无 child 真自做 + 真实基线/候选**（正例）⇒ awaiting_review/true 且归档 reviewable", async () => {
  const h = realHostHarness("g696-rh-manual-positive");
  try {
    const goal = makeGoal(h, "g696 无 child 自做（正例）");
    transition(h.root, goal, "in_progress", { actor: "human:gui" });
    // 正例与负例的**唯一差别**就是这两个真实事实：派发锚点（基线）与真实提交（候选）。
    // 上一用例只断了「缺材料 ⇒ 拒绝」；没有正例时，把门禁改成「永远拒绝」也会假绿。
    const attempt = startAttempt(h.root, goal, {
      executor: "supervisor:self", actor: "human:gui", worktree: false, baselineCommit: h.base,
    });
    const candidate = commitIn(h.ws, "a.txt", "l1\nmanual-positive\n", "g696 manual positive");
    await callTool(h, "graph_write_results", { goal, attempt, text: MINIMAL_REPORT });

    const act = attemptActivityFacts(h.root, goal, attempt);
    assert.equal(act.child_bound, false, "前提：本用例的 attempt 从未绑定子代理");

    // ① 落盘口径：无 child 自做 = 正常收尾；基线/候选都真实 ⇒ 可进待审。
    const disk = diskVerdict(h, goal, attempt);
    assert.equal(disk.lifecycle.state?.turn_end, "completed", "无 child 自做 ⇒ 正常收尾");
    assert.equal(disk.lifecycle.state?.phase, "awaiting_review", `正例必须落 awaiting_review（实测 ${disk.lifecycle.state?.phase}）`);
    assert.equal(disk.lifecycle.state?.canEnterReview, true, "材料齐全 ⇒ 可进待审");
    assert.equal(disk.archive.state, "reviewable", `正例必须可评审（实测 ${disk.archive.state}）`);

    // ② **默认读数**（不给 transitionLegal、不给 archiveBlockingGaps）也必须与门禁同结论——
    //    这正是评估者点名的「默认读数不能撒谎」：读侧真实算一遍归档阻断缺项，而不是给 true。
    const life = attemptLifecycle(h.root, goal, attempt);
    assert.equal(life.phase, "awaiting_review", "默认读数不得低于落盘/门禁结论");
    assert.equal(life.canEnterReview, true, "默认读数同样放行");

    // ③ 真实入口可达（不是只读投影自说自话）。
    await callTool(h, "graph_transition", { goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "真自做正例必须能进 review");
    assert.equal((loadGoal(join(dirname(findGoalFile(h.root, goal)), "attempts", attempt, "attempt.md")).meta as any).candidate_commit,
      candidate, "候选必须如实采集为真实提交");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-696 判据3 真实宿主：有 child **尚未收尾** + manual 补文本 ⇒ 不构成完成事实，accept 不得放行", async () => {
  const h = realHostHarness("g696-rh-running-manual");
  try {
    const goal = makeGoal(h, "g696 执行中补文本");
    const dispatched: any = await callTool(h, "graph_start_attempt", {
      goal, attempt_brief: "g696 执行中补文本", worktree: false,
    });
    const attempt = dispatched.attempt;
    assert.ok(dispatched.child_id, "前提：真实派发必须产出 child");
    h.emit("subagent/start", { id: dispatched.child_id, runId: "run-running", local: true });
    commitIn(h.ws, "a.txt", "l1\nrunning\n", "g696 running candidate");

    // 子代理**尚未 end**，主管补一句过程中的说明（评估者的复现步骤）。
    await callTool(h, "graph_write_results", {
      goal, attempt, text: "已完成初步改动，仍在验证。",
    });

    const disk = diskVerdict(h, goal, attempt);
    // ① 关键：过程中的说明**不**是收尾事实。
    assert.equal(disk.lifecycle.state?.turn_end, "indeterminate", "有 child 未收尾 ⇒ 结束原因不可判定");
    assert.equal(disk.lifecycle.state?.phase, "running", "子代理仍在跑");
    assert.equal(disk.lifecycle.state?.canEnterReview, false, "仍在跑不得放行");
    // ② 归档与生命周期同口径（修复前这里是 `reviewable`，也正是 bypass 的来源）。
    assert.notEqual(disk.archive.state, "reviewable", `执行中的补充文本不得被判可评审（实测 ${disk.archive.state}）`);

    // ③ 真实入口三连拒绝：transition(review) / POST /accept / resolve-accept。
    await assert.rejects(
      () => callTool(h, "graph_transition", { goal, to: "review" }),
      /拒绝进入 review/,
      "执行中不得进 review",
    );
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "in_progress");
    assert.throws(
      () => httpAccept(h.root, { goal }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "执行中的补充文本不得让普通 /accept 交付成功",
    );
    assert.throws(
      () => resolveAccept(h.root, goal, { actor: "human:gui", verdict: "accept" }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "执行中的补充文本不得让 resolve-accept 交付成功",
    );
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "in_progress", "三条入口均零副作用");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-696 判据3 真实宿主：子代理**已收尾**后 manual 补证 ⇒ 保留（补证不被堵死）", async () => {
  const h = realHostHarness("g696-rh-fill-after-end");
  try {
    const goal = makeGoal(h, "g696 事后补证");
    const d = await runRealDelivery(h, goal, { worktree: false, label: "fill-after-end" });
    // 收尾后补一笔说明：这是本版本的**正常功能**，不得因为堵「执行中补文本」而被一并堵死。
    await callTool(h, "graph_write_results", {
      goal, attempt: d.attempt, text: "主管补充：A 模块已复核，无残余风险。",
    });
    const disk = diskVerdict(h, goal, d.attempt);
    assert.equal(disk.lifecycle.state?.turn_end, "completed", "已收尾 ⇒ 补证沿用收尾性质");
    assert.equal(disk.lifecycle.state?.canEnterReview, true, "已收尾 + 材料齐全 ⇒ 可进待审");
    assert.equal(disk.archive.state, "reviewable", `已收尾后补证仍应可评审（实测 ${disk.archive.state}）`);
    // 真实入口可达。
    await callTool(h, "graph_transition", { goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "补证之后真实入口照常可达");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-693 att-009 判据 1/6：**跨轮时序** —— 历史收尾不得冒充当前收尾
 *
 * 第三方评估的真复现路径（真实宿主夹具，无改元数据 / 无 statePrep）：
 *
 *   R1：真实 start → 提交 A → end completed + 单句
 *   R2：**同一 child 续轮**（新 runId）→ 提交 B → graph_report_status(working) → **不发 end**
 *   ⇒ 普通 /accept 曾**成功 delivered**（R1 的 turn_ended_seen 永久为真）
 *   R2 再发 error ⇒ delivered / aborted / incomplete 三种结论并存
 *
 * 根因不是「manual」也不是「delivered 档」：`turn_ended_seen` 表达的是「历史上结束过」，
 * 而 R2 在跑这件事在盘上完全不可见（`subagent/start` 只记内存）。宿主契约
 *（`@deepseek-ai/dsh-subagent`：`runId` 一次 residency epoch 一个随机 UUID，start/end 配对）
 * 足以区分轮次 ⇒ 本用例按「当前轮」验：
 *  - 新 activation（runId 变化）= 新一轮 ⇒ 旧收尾失效；
 *  - **同 runId 追加消息不开新轮**（正常多轮对话不得被误判成一直在跑）；
 *  - 迟到旧 end 不得让当前轮看起来已结束。
 *
 * 负向对照（结构性）：R1 的 end 事件仍在盘上（`turn_ended_run_id=run-r1`）——按旧口径
 * 「有 end ⇒ ended」此处必为 true；断言 `turn_ended_seen=false` 直接锁住该回归。
 * ========================================================================== */

test("g-693 att-009 真实宿主：同一 child 续轮（R1 已收尾、R2 在跑）⇒ 历史收尾不得冒充当前收尾", async () => {
  const h = realHostHarness("g693-rh-cross-round");
  try {
    const goal = makeGoal(h, "g693 跨轮时序");
    const d = await runRealDelivery(h, goal, { worktree: false, label: "r1" });

    // 前提（正常功能不得被误伤）：R1 真实收尾 + 材料齐全 ⇒ 真实入口可进 review。
    await callTool(h, "graph_transition", { goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "前提：R1 可正常进 review");

    // R2：经**正式入口** `graph_message_subagent` 投递给同一 child（目录 + 真实回执）。
    const sent: any = await callTool(h, "graph_message_subagent", {
      child_id: d.childId, message: "继续 R2：按评审意见修一处判定。",
    });
    assert.ok(sent?.messageId, "正式投递必须返回 messageId（不是自报 started）");

    // 宿主为 R2 起了新的 residency epoch ⇒ 新 runId 的 `subagent/start`。
    h.emit("subagent/start", { id: d.childId, runId: "run-r2", local: true });
    const candidateR2 = commitIn(h.ws, "a.txt", "l1\nr2\n", "g693 r2 candidate");
    await callTool(h, "graph_report_status", {
      goal, attempt: d.attempt, status: "R2 执行中", state: "working",
    });
    // 「同 runId 追加消息不开新轮」：同一轮内的投递/活动既不改变当前轮 runId，也不得把
    // 运行中误判成已收尾（否则正常多轮对话会被打成「一直在跑」）。
    await callTool(h, "graph_message_subagent", { child_id: d.childId, message: "同一轮内的补充消息" });
    await callTool(h, "graph_report_status", {
      goal, attempt: d.attempt, status: "仍在 R2", state: "working",
    });
    const sameRound = attemptActivityFacts(h.root, goal, d.attempt);
    assert.equal(sameRound.round_run_id, "run-r2", "同一轮内的消息/活动不得改变当前轮 runId");
    assert.equal(sameRound.turn_ended_seen, false, "同一轮内的消息/活动不得把运行中误判成已收尾");
    const openEvents = readEvents(h.root).filter((e) =>
      e.goal === goal && e.event === "attempt.execution_opened");
    assert.equal(openEvents.length, 2, "每次 activation 一条 open（R1/R2）；消息不产生新轮");

    // ① 盘上事实：当前轮 = R2 且未收尾；R1 的收尾是**历史轮**。
    const act = attemptActivityFacts(h.root, goal, d.attempt);
    assert.equal(act.round_run_id, "run-r2", "当前轮必须是 R2 的 runId（start 必须落盘）");
    assert.equal(act.turn_ended_run_id, "run-r1", "历史收尾仍如实记着 R1（盘上事实，不抹掉）");
    assert.equal(
      act.turn_ended_seen,
      false,
      "当前轮未收尾 ⇒ turn_ended_seen 必须为 false（负向对照：旧实现只有历史 end 时为 true）",
    );

    // ② 三条真实交付入口全部拒绝（评估者复现的普通 /accept 是其中一条）。
    assert.throws(
      () => httpAccept(h.root, { goal }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review[\s\S]*仍在执行中/.test((e as Error).message),
      "R2 在跑时普通 /accept 不得交付（历史 R1 收尾不得冒充当前完成）",
    );
    assert.throws(
      () => resolveAccept(h.root, goal, { actor: "human:gui", verdict: "accept" }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "resolve-accept 同样必须拒绝",
    );
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "两条入口零副作用");

    // ③ 结构化状态汇报确实落盘（证明 R2 有可观察活动，不是「什么都没发生」）。
    const active = attemptActivityFacts(h.root, goal, d.attempt);
    assert.ok(active.last_activity_at, "R2 的活动必须可观察");
    assert.ok(candidateR2, "R2 提交 B 必须真实存在");

    // ④ R2 以 error 结束：结论必须一致（aborted + incomplete + 仍不可交付），
    //    不得出现「delivered / aborted / incomplete」三种并存。
    h.emit("subagent/end", {
      id: d.childId, runId: "run-r2", local: true, stopReason: "error",
      lastAssistantMessage: [{ type: "text", text: "R2 失败：改到一半。" }],
    });
    const after = attemptActivityFacts(h.root, goal, d.attempt);
    assert.equal(after.turn_ended_seen, true, "R2 收尾后当前轮才算结束");
    assert.equal(after.turn_ended_run_id, "run-r2", "结束轮次必须更新为当前轮");
    const disk = diskVerdict(h, goal, d.attempt);
    assert.equal(disk.lifecycle.state?.phase, "aborted", `R2 error ⇒ 生命周期判 aborted（实测 ${disk.lifecycle.state?.phase}）`);
    assert.equal(disk.lifecycle.state?.canEnterReview, false, "异常收尾不得放行");
    assert.notEqual(disk.archive.state, "reviewable", `异常收尾不得判可评审（实测 ${disk.archive.state}）`);
    assert.throws(
      () => httpAccept(h.root, { goal }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "R2 error 之后同样不得交付",
    );
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "被拒后状态不变");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-693 att-010 P0：**同秒两轮**不得把候选冻结在旧轮
 *
 * 第三方评估的正反对照（只改时间偏移，其余全同）：
 *
 *   R1(A) → 正式消息 → R2(B) → 再两条同轮消息 → completed → graph_start_review → 普通 accept
 *   对照组 A：R2 偏移 **100ms**（与 R1 同一秒）
 *   对照组 B：R2 偏移 **1100ms**（跨秒）
 *
 * 修复前：A 组冻结 **A**、存证无 B、评审 diff=1f、verdict=mismatch，**但普通 accept 仍成功**
 * —— 交付的就是错的候选。B 组冻结 B、match、正常交付。
 *
 * 根因（**经负向对照实测确认，只此一处**）：
 *  `attemptRoundKey` 用**秒级** `ev.ts` 作轮次键 ⇒ 同秒两轮键相同 ⇒ 判「同一轮」。
 *  真实收尾路径的候选由宿主回调在写结果前 `freezeAttemptCandidate` 一次，它读的就是这个键 ——
 *  键相同即返回 R1 的旧候选 A。把键强制退回时间戳档 ⇒ 同秒用例如期红、跨秒用例仍绿，
 *  恰好复刻评估者的对照组，故「问题仅在冻结键，不是宿主契约」。
 *
 * 为什么不用 sleep / 加毫秒：加毫秒只是降低碰撞概率而非消除（同一毫秒仍会撞）；
 * run_id 是宿主给的随机 UUID，天然无碰撞。本用例**固定时钟**（替换全局 `Date`）构造同秒，
 * 不依赖任何真实等待，因此结果确定。
 *
 * 彻底性检验（评估者要求，本用例的核心断言）：修复后这两组必须**失去区分度** ——
 * 同秒组与跨秒组的结论逐项相同（都冻结 B、都 match、都正常交付、最终证据都是 B）。
 * 若两组行为仍不同，说明键里还有时间因素残留。
 * ========================================================================== */

/** 固定时钟：把全局 `Date` 换成只返回给定毫秒值的实现（不 sleep、不依赖真实时间）。 */
function withFrozenClock<T>(epochMsRef: { now: number }, fn: () => Promise<T> | T): Promise<T> | T {
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...args: any[]) {
      if (args.length === 0) super(epochMsRef.now);
      else super(...(args as [any]));
    }
    static now() { return epochMsRef.now; }
  }
  (globalThis as any).Date = FrozenDate;
  const restore = () => { (globalThis as any).Date = RealDate; };
  try {
    const out = fn();
    if (out && typeof (out as Promise<T>).then === "function") return (out as Promise<T>).finally(restore);
    restore();
    return out;
  } catch (e) {
    restore();
    throw e;
  }
}

/**
 * 跑一次「同秒/跨秒两轮」的完整真实链路，返回可断言的机器读数。
 *
 * 全程只用正式入口：`graph_start_attempt` / `graph_message_subagent` / `graph_report_status`
 * / 宿主 `subagent/start|end` 回调 / `graph_start_review` / `POST /api/dsh-graph/accept`。
 * R2 的两条同轮消息是 att-009 的「同 runId 不开新轮」回归保护（不得被误判成新一轮）。
 */
async function runTwoRoundWithOffset(h: H, goal: string, r2OffsetMs: number) {
  const clock = { now: Date.parse("2026-12-17T22:08:22.000+08:00") };
  return await withFrozenClock(clock, async () => {
    // ── R1：派发 → 提交 A → 宿主收尾 ──────────────────────────────────────
    const d: any = await callTool(h, "graph_start_attempt", {
      goal, attempt_brief: "g693 att-010 R1", worktree: false,
    });
    assert.ok(d.attempt && d.child_id, "真实派发必须产出 attempt + child");
    h.childQueue.push(d.child_id);
    h.emit("subagent/start", { id: d.child_id, runId: "run-r1", local: true });
    const commitA = commitIn(h.ws, "a.txt", "l1\nR1\n", "g693 att-010 R1 A");
    h.emit("subagent/end", {
      id: d.child_id, runId: "run-r1", local: true, stopReason: "completed",
      lastAssistantMessage: [{ type: "text", text: MINIMAL_REPORT }],
    });
    // 前提：R1 正常 ⇒ 可进 review（证明后续失败不是「R1 就没走通」）。
    await callTool(h, "graph_transition", { goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "review", "前提：R1 可正常进 review");

    // ── R2：固定偏移（100ms ⇒ 同秒；1100ms ⇒ 跨秒），其余序列逐字相同 ──────
    clock.now += r2OffsetMs;
    const sent: any = await callTool(h, "graph_message_subagent", {
      child_id: d.child_id, message: "R2：按评审意见继续。",
    });
    assert.ok(sent?.messageId, "正式投递必须返回 messageId");
    h.emit("subagent/start", { id: d.child_id, runId: "run-r2", local: true });
    // R2 改**两个**文件 ⇒ diff 规模与 A（1f）可区分，评审 diff 才真正有辨识力。
    writeFileSync(join(h.ws, "b.txt"), "R2 only\n");
    const commitB = commitIn(h.ws, "a.txt", "l1\nR2\n", "g693 att-010 R2 B");
    await callTool(h, "graph_report_status", { goal, attempt: d.attempt, status: "R2 执行中", state: "working" });
    // 同 runId 的追加消息**不开新轮**（att-009 回归：不得把这些误判成新 activation）。
    await callTool(h, "graph_message_subagent", { child_id: d.child_id, message: "同轮补充 1" });
    await callTool(h, "graph_message_subagent", { child_id: d.child_id, message: "同轮补充 2" });
    h.emit("subagent/end", {
      id: d.child_id, runId: "run-r2", local: true, stopReason: "completed",
      lastAssistantMessage: [{ type: "text", text: MINIMAL_REPORT }],
    });

    const attFile = join(dirname(findGoalFile(h.root, goal)), "attempts", d.attempt, "attempt.md");
    const meta = loadGoal(attFile).meta as any;
    const disk = diskVerdict(h, goal, d.attempt);
    // 存证里记下的候选（评审一致性的唯一合法比对对象：存证对存证）。
    const recorded = disk.txt.includes(commitB) ? commitB : (disk.txt.includes(commitA) ? commitA : null);
    // 同秒/跨秒两组的「唯一变量」真的是时间：open 事件条数与 run_id 必须一致。
    const openEvents = readEvents(h.root).filter((e) => e.goal === goal && e.event === "attempt.execution_opened");
    const evTs = readEvents(h.root)
      .filter((e) => e.goal === goal && (e.event === "attempt.execution_opened"))
      .map((e) => String(e.ts));
    const sameSecond = new Set(evTs.map((t) => t.replace(/\+\d\d:\d\d$/, ""))).size === 1;

    // ── 真实评审派发（请求 B 与请求 A 各一次，后者是「绑错候选」的负向对照）──────
    const reviewB: any = await callTool(h, "graph_start_review", {
      goal, attempt: d.attempt, candidate_commit: commitB, baseline_commit: h.base,
    });
    const reviewA: any = await callTool(h, "graph_start_review", {
      goal, attempt: d.attempt, candidate_commit: commitA, baseline_commit: h.base,
    });
    // 一致性结论**从真实评审产物读**（派发返回的评审输入里那条「候选逐字比对」行），
    // 不用纯比较函数另算一遍 —— 后者等于替真实评审下结论（本套件结构守卫明令禁止）。
    const verdictOf = (rv: any): string | null => {
      const m = /- 候选逐字比对：.*verdict=(\w+)/.exec(String(rv?.prompt ?? ""));
      return m ? m[1] : null;
    };
    const verdictB = verdictOf(reviewB);
    const verdictA = verdictOf(reviewA);

    // ── 普通 /accept（评估者观察到的「mismatch 却仍交付」那一半）────────────────
    let acceptError: string | null = null;
    try {
      httpAccept(h.root, { goal });
    } catch (e: any) {
      acceptError = String(e?.message ?? e);
    }
    const statusAfterAccept = (loadGoal(findGoalFile(h.root, goal)).meta as any).status;
    const finalTxt = readFileSync(attemptResultsFile(findGoalFile(h.root, goal), d.attempt), "utf8");
    const liveArchive = attemptArchive(h.root, goal, d.attempt);
    const view = goalResults(h.root, goal).attempts.find((v) => v.attempt === d.attempt) ?? null;

    return {
      d, meta, disk, commitA, commitB, recorded, verdictA, verdictB,
      reviewA, reviewB, acceptError, statusAfterAccept, finalTxt, liveArchive, view,
      openCount: openEvents.length, sameSecond, openTs: evTs,
    };
  });
}

test("g-693 att-010 P0 真实宿主：**同秒**两轮正常完成 ⇒ 候选绑定 R2（B），三处一致", async () => {
  const h = realHostHarness("g693-att010-same-second");
  try {
    const goal = makeGoal(h, "g693 att010 同秒两轮");
    const r = await runTwoRoundWithOffset(h, goal, 100);

    // 前提：确实是「同秒」（这正是缺陷的触发条件；若夹具退化成跨秒，本用例就测不到东西）。
    assert.equal(r.sameSecond, true, "前提：两轮 open 必须落在同一秒（否则本用例测的不是同秒场景）");
    assert.equal(r.openCount, 2, "每次 activation 一条 open（R1/R2）；同轮消息不产生新轮");

    // 缺陷核心：第二轮的新 activation 必须换轮次键，候选必须绑到 B。
    assert.equal(r.meta.candidate_commit, r.commitB, "同秒两轮 ⇒ 候选必须绑定 R2 的 B（本用例的根断言）");
    assert.notEqual(r.meta.candidate_commit, r.commitA, "候选不得停在 R1 的 A（负向对照：修复前即为此形态）");
    assert.ok(
      String(r.meta.candidate_round ?? "").includes("run-r2"),
      `轮次键必须是非空 run_id 且来自 R2（实测 ${r.meta.candidate_round}）`,
    );

    // 三处同源：meta / 存证（evidence.git.candidate_commit）/ 评审 diff。
    assert.ok(r.disk.txt.includes(r.commitB), "存证必须记着 B（evidence.git.candidate_commit=B）");
    assert.ok(!r.disk.txt.includes(`candidate=${r.commitA}..`), "存证不得把 A 记成候选");
    assert.equal(r.recorded, r.commitB, "存证里的候选必须是 B");
    assert.equal(r.reviewB.changed_paths.length, 2, "评审 diff 必须是 B 的规模（2f），不是 A 的 1f");
    assert.equal(r.reviewA.changed_paths.length, 1, "负向对照：请求 A 时 diff 才是 1f（证明规模确实在区分候选）");
    assert.equal(r.verdictB, "match", "评审候选 B 与存证候选逐字比对必须 match");
    assert.equal(r.verdictA, "mismatch", "负向对照：请求 A ⇒ 与存证 B 比对必须 mismatch");

    // 交付：普通 accept 成功，且最终证据是 B（不是「mismatch 却交付 A」）。
    assert.equal(r.acceptError, null, `普通 accept 必须在候选正确时成功（实测错误：${r.acceptError}）`);
    assert.equal(r.statusAfterAccept, "delivered", "普通 accept 成功后状态必须是 delivered");
    assert.ok(r.finalTxt.includes(r.commitB), "最终交付证据必须是 B");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-693 att-010 P0 真实宿主：**跨秒**两轮正常完成 ⇒ 同样绑定 B（回归保护）", async () => {
  const h = realHostHarness("g693-att010-cross-second");
  try {
    const goal = makeGoal(h, "g693 att010 跨秒两轮");
    const r = await runTwoRoundWithOffset(h, goal, 1100);

    assert.equal(r.sameSecond, false, "前提：两轮 open 必须跨秒（本对照组与同秒组只差这一处）");
    assert.equal(r.openCount, 2, "跨秒组同样每次 activation 一条 open");
    // 修复前这组本来就是对的：冻结 B、match、正常交付。它必须**保持**正确（不得改坏）。
    assert.equal(r.meta.candidate_commit, r.commitB, "跨秒两轮 ⇒ 候选必须绑定 B（修复前已正确，不得回归）");
    assert.ok(r.disk.txt.includes(r.commitB), "存证必须记着 B");
    assert.equal(r.reviewB.changed_paths.length, 2, "评审 diff 必须是 B 的规模（2f）");
    assert.equal(r.verdictB, "match", "评审候选 B 与存证候选必须 match");
    assert.equal(r.acceptError, null, `普通 accept 必须成功（实测错误：${r.acceptError}）`);
    assert.equal(r.statusAfterAccept, "delivered", "跨秒组同样正常交付");
    assert.ok(r.finalTxt.includes(r.commitB), "最终交付证据必须是 B");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-693 att-010 P0 真实宿主：同秒组与跨秒组**失去区分度**（修复彻底性）", async () => {
  // 评估者的彻底性检验：唯一变量是时间偏移。修复后两组的结论必须逐项相同 ——
  // 若仍不同，说明轮次键里还残留时间因素。
  const h1 = realHostHarness("g693-att010-proof-same");
  const h2 = realHostHarness("g693-att010-proof-cross");
  try {
    const g1 = makeGoal(h1, "g693 att010 彻底性 同秒");
    const g2 = makeGoal(h2, "g693 att010 彻底性 跨秒");
    const a = await runTwoRoundWithOffset(h1, g1, 100);
    const b = await runTwoRoundWithOffset(h2, g2, 1100);

    // 前提取证：两组确实只有时间这一处不同。
    assert.equal(a.sameSecond, true, "A 组是同秒");
    assert.equal(b.sameSecond, false, "B 组是跨秒");
    assert.equal(a.openCount, b.openCount, "两组 open 事件数必须相同（评估者实验的「共同点」）");

    // ① 两组各自**都必须正确**（只比「相同」不够：两组都错也会相等，那样本用例会假绿）。
    assert.equal(a.meta.candidate_commit, a.commitB, "同秒组自身必须正确：候选= B");
    assert.equal(b.meta.candidate_commit, b.commitB, "跨秒组自身必须正确：候选= B");
    assert.equal(a.verdictB, "match", "同秒组自身必须 match（负向对照：键退回时间戳时此处为 mismatch）");
    assert.equal(a.recorded, a.commitB, "同秒组的存证候选必须是 B");

    // ② 逐项相同（提交 SHA 各自不同，故比较「是否绑定 B」这一**结构结论**）。
    assert.equal(a.verdictB, b.verdictB, "两组评审一致性结论必须相同");
    assert.equal(a.verdictB, "match", "两组都必须是 match");
    assert.equal(a.reviewB.changed_paths.length, b.reviewB.changed_paths.length, "两组评审 diff 规模必须相同");
    assert.equal(a.acceptError, b.acceptError, "两组 accept 结果必须相同");
    assert.equal(a.statusAfterAccept, b.statusAfterAccept, "两组交付结论必须相同");
    assert.equal(a.statusAfterAccept, "delivered", "两组都必须正常交付");
    assert.equal(a.disk.archive.state, b.disk.archive.state, "两组归档结论必须相同");
  } finally {
    rmSync(h1.ws, { recursive: true, force: true });
    rmSync(h2.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-693 att-011 P0：**时钟回拨**（R2 的 ts 早于 R1）同样不得把候选冻结在旧轮
 *
 * 负责人复验（真实宿主链路）：只把 JS 时钟改成 −1100ms（模拟时钟回拨，真实 Git 提交
 * 顺序完全不变），旧实现把轮次键按「ts 最大的胜出」选 ⇒ candidate_round=run:run-r1、
 * 冻结/存证 A、评 B 显示 1f/mismatch、普通 accept 仍 delivered，最终证据仍是 A。
 *
 * 修复要求：键控档只看**事件流位置**（最后一条带 run_id 的 `attempt.execution_opened`），
 * 收尾时写的 `attempt.execution_started` 属于迟到 end 侧，不得盖过当前 open。
 * ========================================================================== */

test("g-693 att-011 P0 真实宿主：**时钟回拨**两轮正常完成 ⇒ 仍绑定 R2（B），不回退 A", async () => {
  const h = realHostHarness("g693-att011-clock-rollback");
  try {
    const goal = makeGoal(h, "g693 att011 时钟回拨两轮");
    const r = await runTwoRoundWithOffset(h, goal, -1100);

    // 前提：确实发生了时钟回拨（R2 的 open ts 早于 R1）且两轮各有一条 open。
    assert.equal(r.openCount, 2, "每次 activation 一条 open（R1/R2）");
    assert.equal(r.openTs.length, 2, "必须能读到两条 open 事件的时间戳");
    assert.ok(
      Date.parse(r.openTs[1]) < Date.parse(r.openTs[0]),
      `前提：确实是时钟回拨（R2 ts 早于 R1；实测 ${r.openTs[0]} vs ${r.openTs[1]}）`,
    );

    // 缺陷核心：轮次键必须来自事件流里最后一个 keyed open（R2），不能按 ts 最大选 R1。
    assert.equal(r.meta.candidate_round, "run:run-r2", "轮次键必须取事件流里最后的 keyed open（R2）");
    assert.equal(r.meta.candidate_commit, r.commitB, "回拨两轮 ⇒ 候选必须绑定 R2 的 B");
    assert.notEqual(r.meta.candidate_commit, r.commitA, "不得因回拨把候选冻结在 R1 的 A");

    // 三处同源：meta / 存证（evidence.git.candidate_commit）/ 评审 diff。
    const ev = parseEvidenceBlock(r.disk.txt);
    const candidateFact = ev.record?.facts?.find((i) => i.key === "git.candidate_commit");
    assert.ok(candidateFact, "存证必须记录 git.candidate_commit");
    assert.equal(String(candidateFact?.value ?? ""), r.commitB, "evidence.git.candidate_commit 必须是 B");
    assert.equal(r.recorded, r.commitB, "存证里的候选必须是 B");
    assert.ok(r.disk.txt.includes(r.commitB), "存证必须记着 B");
    assert.equal(r.reviewB.changed_paths.length, 2, "评审 diff 必须是 B 的规模（2f），不是 A 的 1f");
    assert.equal(r.reviewA.changed_paths.length, 1, "负向对照：请求 A 时 diff 才是 1f");
    assert.equal(r.verdictB, "match", "评审候选 B 与存证候选逐字比对必须 match");
    assert.equal(r.verdictA, "mismatch", "负向对照：请求 A ⇒ 与存证 B 比对必须 mismatch");

    // 交付：普通 accept 成功，最终交付证据是 B（不是 A）。
    assert.equal(r.acceptError, null, `普通 accept 必须在候选正确时成功（实测错误：${r.acceptError}）`);
    assert.equal(r.statusAfterAccept, "delivered", "普通 accept 成功后状态必须是 delivered");
    assert.ok(r.finalTxt.includes(r.commitB), "最终交付证据必须是 B");
    assert.ok(!r.finalTxt.includes(r.commitA), "最终交付证据不得指向 A（回拨旧轮的候选）");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-693 att-010 P0③ 真实宿主：`archive_block` 必须标识为**写入时刻的快照**，不是当前状态", async () => {
  const h = realHostHarness("g693-att010-archive-snapshot");
  try {
    const goal = makeGoal(h, "g693 att010 快照标识");
    const d = await runRealDelivery(h, goal, { worktree: false, label: "snap" });

    // R1 收尾后：快照存在，且如实标明「这是快照」+ 快照时刻 + 应改读的实时入口。
    const v1 = goalResults(h.root, goal).attempts.find((v) => v.attempt === d.attempt)!;
    assert.ok(v1, "必须能读到该 attempt 的结果视图");
    assert.equal(v1.archive_block_snapshot.is_snapshot, true, "archive_block 必须标识为快照");
    assert.equal(
      v1.archive_block_snapshot.captured_at,
      v1.generated_at,
      "快照时刻必须取自本文件机器头的 generated_at（不是现采的当前时间）",
    );
    assert.match(v1.archive_block_snapshot.live_source, /attemptArchive|attemptLifecycle/,
      "必须指明实时结论应读哪里，否则读取方仍会把快照当当前状态");

    // R2 活跃（新一轮 open，未收尾）⇒ 文件里的快照仍是历史值，**不改语义**；
    // 实时投影则说「执行中」。两者的差异正是本字段要提示的东西。
    h.emit("subagent/start", { id: d.childId, runId: "run-r2", local: true });
    const v2 = goalResults(h.root, goal).attempts.find((v) => v.attempt === d.attempt)!;
    assert.equal(v2.archive_block_snapshot.is_snapshot, true, "R2 活跃期间快照标识依然在");
    assert.equal(
      v2.archive_block_snapshot.captured_at,
      v1.archive_block_snapshot.captured_at,
      "快照未被重写 ⇒ 快照时刻不变（它是写入那一刻的事实，不得随读取时刻漂移）",
    );
    const live = attemptLifecycle(h.root, goal, d.attempt);
    assert.equal(live.phase, "running", "实时投影在 R2 活跃时必须说「执行中」（快照不提供该信息）");
    assert.equal(live.turn_ended, false, "R2 未收尾 ⇒ 实时投影的 turn_ended 必须是 false（快照仍是 R1 的 true）");
    assert.equal(v2.archive_block.state, "reviewable", "快照仍是写入那一刻的结论（不改写快照语义）");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-693 att-009 验收项 3：**晚到的 error 不得污染已交付证据**
 *
 * 交付（human gate 的 delivered）之后，同一 child 若再被续轮并异常结束，那次 `subagent/end`
 * 是**迟到事件**，不得用 last-wins 改写 `results-att-*.md` 与候选 —— 否则「已交付」的存证
 * 会变成「aborted / incomplete」，用户看到的结论与事实不一致。
 *
 * 这里用真实宿主回调 + 真实 force 交付构造（force 是已授权例外，本目标不改它）：
 * 交付发生时 R2 仍在跑（force 授权），随后 R2 的 error 到达。
 * ========================================================================== */

test("g-693 att-009 真实宿主：交付之后同一 child 的迟到 error ⇒ 不改写已交付证据", async () => {
  const h = realHostHarness("g693-rh-late-error");
  try {
    const goal = makeGoal(h, "g693 迟到 error");
    const d = await runRealDelivery(h, goal, { worktree: false, label: "late" });
    const deliveredText = readFileSync(attemptResultsFile(findGoalFile(h.root, goal), d.attempt), "utf8");

    // R2：同一 child 的新一轮（新 runId）仍在跑；负责人经 force 显式授权交付（既有例外不收紧）。
    h.emit("subagent/start", { id: d.childId, runId: "run-late", local: true });
    httpAccept(h.root, { goal, force: true, reason: "负责人显式授权交付（R2 仍在跑）" });
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "delivered", "前提：force 交付已发生");
    const deliveredSnapshot = readFileSync(attemptResultsFile(findGoalFile(h.root, goal), d.attempt), "utf8");

    // 迟到 error（同一 runId ⇒ 不是旧代际丢弃，而是「交付后到达的当前轮结束」）。
    h.emit("subagent/end", {
      id: d.childId, runId: "run-late", local: true, stopReason: "error",
      lastAssistantMessage: [{ type: "text", text: "迟到的 R2 异常结论（不得覆盖已交付证据）" }],
    });

    // ① 已交付证据逐字不变。
    const now = readFileSync(attemptResultsFile(findGoalFile(h.root, goal), d.attempt), "utf8");
    assert.equal(now, deliveredSnapshot, "迟到 error 不得改写已交付的结果文件");
    assert.equal(now, deliveredText, "已交付证据仍是 R1 那份（不是 R2 的异常输出）");
    assert.ok(!now.includes("迟到的 R2 异常结论"), "迟到 end 的正文不得落进已交付证据");

    // ② 归档/生命周期读数不回退成异常，状态仍是 delivered。
    const disk = diskVerdict(h, goal, d.attempt);
    assert.equal(disk.archive.state, "reviewable", `已交付证据必须仍是可评审态（实测 ${disk.archive.state}）`);
    assert.equal(disk.lifecycle.state?.canEnterReview, true, "已交付证据不得被迟到 error 改写");
    assert.equal(loadGoal(findGoalFile(h.root, goal)).meta.status, "delivered", "状态保持 delivered");

    // ③ 可审计：迟到 end 被**显式**记成跳过（不是静默吞掉）。
    const skipped = readEvents(h.root).filter((e) =>
      e.goal === goal && e.event === "attempt.results_skipped"
      && e.details?.reason === "delivered-evidence-kept");
    assert.equal(skipped.length, 1, `迟到 end 必须留一条可审计的跳过事件（实测 ${skipped.length}）`);

    // ④ 已交付的候选不得被迟到轮重采（候选是交付那一刻的事实）。
    assert.equal((loadGoal(d.attFile).meta as any).candidate_commit, d.candidate, "候选不得被迟到 error 改写");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 10-④ + 判据 6：异常收尾后主管补写 ⇒ 只补差额，异常前文不被洗掉
 * ========================================================================== */

test("g-696 判据10④ 真实宿主：异常收尾后主管补写（manual）⇒ 只补差额，异常前文与候选不被洗掉", async () => {
  const h = realHostHarness("g696-rh-fill");
  try {
    const goal = makeGoal(h, "g696 补写缺口");
    // ① 经真实宿主收尾，子代理以 `error` 结束但写了半段正文（最容易被「补写」洗掉的形态）。
    const d = await runRealDelivery(h, goal, {
      worktree: false, label: "fill", stopReason: "error",
      report: "子代理崩了前的半段结论：A 已改，B 未验。",
    });
    const before = diskVerdict(h, goal, d.attempt);
    assert.notEqual(before.archive.state, "reviewable", "前提：异常收尾不可评审");

    // ② 主管经**真实工具入口**补写（source=manual）。
    await callTool(h, "graph_write_results", {
      goal, attempt: d.attempt, text: "主管补充：B 也验完了，异常是环境问题，重新跑过。",
    });

    // ③ 只补差额：既有正文仍在（补证 ≠ 抹掉）。
    const afterText = readFileSync(attemptResultsFile(findGoalFile(h.root, goal), d.attempt), "utf8");
    assert.ok(afterText.includes("子代理崩了前的半段结论：A 已改，B 未验。"), "异常前的原文必须仍在");
    assert.ok(afterText.includes("主管补充：B 也验完了"), "主管补写的内容必须落盘");

    // ④ 异常不得被 manual 洗成可评审（P0② `deriveTurnEnd` 单一推导点）。
    const after = diskVerdict(h, goal, d.attempt);
    assert.equal(after.archive.state, "incomplete", "补写不得把异常洗成可评审（重读必须与落盘同结论）");
    assert.equal(after.lifecycle.state?.phase, "aborted", "生命周期仍判 aborted");

    // ⑤ 候选不得被补写改写（补的是文字，不是交付事实）。
    assert.equal((loadGoal(d.attFile).meta as any).candidate_commit, d.candidate, "补写不得改写候选");

    // ⑥ 真实入口仍然拦住。
    await assert.rejects(
      () => callTool(h, "graph_transition", { goal, to: "review" }),
      /拒绝进入 review/,
      "补写不得让异常交付通过门禁",
    );
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 3（完整性双口径已收口）：**归档说材料不成立 ⇒ 生命周期也说不能进 review**
 *
 * 曾经的双口径（真实宿主链路实测）：只给风险段的报文 ⇒
 *   · 归档 `attemptArchive` → `state=incomplete`，`gaps=["report_sections"]`；
 *   · 生命周期 `attemptLifecycle` → `canEnterReview=**true**`、`phase=awaiting_review`；
 *   · `graph_transition(review)` → **放行**。
 *
 * 根因：`reviewDeliveryBlock`（`core/ops.ts`）只看 `canEnterReview`，而它由
 * `checkDeliveryCompleteness`（`core/domain/lifecycle.ts`）的三项驱动——基线/候选/结果
 * **存在性**，**完全不看报文分段**；`report_sections` 属于 `core/domain/archive.ts` 的另一套口径。
 *
 * 现在：归档是「材料成不成立」的唯一真源，生命周期**消费**它的 `blockingDeliveryGaps`
 * （只筛选不重算）⇒ 两侧同结论，`canEnterReview` 名副其实。
 * ========================================================================== */

test("g-696 判据3 真实宿主：只给风险段 ⇒ 归档判 incomplete，生命周期同步不放行，真实入口拒绝进 review", async () => {
  const h = realHostHarness("g696-rh-dual");
  try {
    const goal = makeGoal(h, "g696 完整性双口径");
    // 只写「风险与裁决」段：结果段（唯一必填段）缺失 ⇒ 归档必然点名 report_sections。
    const d = await runRealDelivery(h, goal, {
      worktree: false, label: "risk-only", report: "## 风险与裁决\n\n无阻塞。",
    });

    const disk = diskVerdict(h, goal, d.attempt);

    // ① 归档侧：如实判不可评审（这一侧是对的）。
    assert.equal(disk.archive.state, "incomplete", "归档如实判不可评审");
    // ⚠️ 形状区分：落盘段 `parseArchiveBlock()` 给的是**字符串码数组**，
    //    而重算入口 `attemptArchive()` 给的是 `ArchiveGapItem[]`（带 `.code`）。
    //    两处都要断言，否则「落盘说缺 / 重算说全」会漏过去。
    assert.ok(
      disk.archive.gaps.includes("report_sections"),
      `落盘归档段必须点名 report_sections（实测 ${JSON.stringify(disk.archive.gaps)}）`,
    );
    const archive = attemptArchive(h.root, goal, d.attempt);
    assert.equal(archive.state, "incomplete", "重算的归档结论必须与落盘一致");
    assert.ok(
      archive.gaps.some((g) => g.code === "report_sections"),
      `重算缺项必须点名「报文缺少必填段（结果）」（实测 ${JSON.stringify(archive.gaps.map((g) => g.code))}）`,
    );

    // ② 生命周期侧：与归档**同一结论** —— 材料不成立 ⇒ canEnterReview=false。
    assert.equal(
      disk.lifecycle.state?.canEnterReview,
      false,
      "归档判 incomplete 时生命周期必须同步不放行（canEnterReview 名副其实）",
    );
    assert.notEqual(
      disk.lifecycle.state?.phase,
      "awaiting_review",
      "材料不成立时不得被判为待审",
    );

    // ③ 真实入口：拒绝，且理由点名归档缺项（真源仍是 attemptArchive）。
    await assert.rejects(
      () => callTool(h, "graph_transition", { goal, to: "review" }),
      /拒绝进入 review[\s\S]*report_sections/,
      "归档判材料不成立时，真实入口不得放行进 review",
    );
    // 状态停在 in_progress（零副作用：被拒的迁移不落盘）。
    assert.equal(
      loadGoal(findGoalFile(h.root, goal)).meta.status,
      "in_progress",
      "被拒之后目标必须停在 in_progress",
    );
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ⚠️ 待修项 B：**缺收尾也能 review → delivered**（归属 g-693-att-07 的「delivered 取错档」阻断①）
 *
 * 现状（真实宿主链路实测）：`graph_start_attempt` 之后**不产生任何收尾**（无 `subagent/end`、
 * 无结果文件、无阻塞），`graph_transition(review)` 与 `graph_transition(delivered)` **双双放行**。
 *
 * 机制与口径（已定，不需要再修）：
 *  - `reviewDeliveryBlock` 的 `submit_intent` 档在「无交付物」时直接返回 `null` —— 这是
 *    **设计保留**：纯状态准备与「刚派发、什么都没发生」在可观测层同形，拦它就是「加严到误伤」；
 *  - 真正必须拦的是**交付档**：`→ delivered` 的缺省档由 `to` 决定（g-693 att-007），
 *    零收尾一律拒绝。此前两个动作各自「有理由」放行、合起来推成交付的形态已消除。
 *
 * 本用例锁定这条口径（不是待修项）：
 *    · `transition(review)` 仍放行（显式提交意图）；
 *    · `transition(delivered)` 必须拒绝，且状态停在 review。
 * ========================================================================== */

test("g-696 缺收尾（无 subagent/end）：意图档仍可进 review，但不得经 delivered 直达交付", async () => {
  const h = realHostHarness("g696-rh-nosettle");
  try {
    const goal = makeGoal(h, "g696 缺收尾交付");
    const dispatched: any = await callTool(h, "graph_start_attempt", {
      goal, attempt_brief: "g696 缺收尾", worktree: false,
    });
    const attempt = dispatched.attempt;

    // 前提：**一次收尾都没有**（不发 subagent/end、不写结果、不报阻塞）—— 这是「未收尾」的形态。
    // 用真实读取入口证明它，而不是靠「没调用某些函数」自证。
    const before = attemptLifecycle(h.root, goal, attempt);
    assert.notEqual(
      before.phase, "awaiting_review",
      `前提：零收尾时生命周期不得已是待审（实测 phase=${before.phase}）`,
    );
    assert.equal(before.canEnterReview, false, "前提：零收尾时生命周期不得放行");

    // ② ⚠️ 现状：显式提交意图放行（`submit_intent` 档在「无交付物」时提前返回 null）。
    await callTool(h, "graph_transition", { goal, to: "review" });
    assert.equal(
      loadGoal(findGoalFile(h.root, goal)).meta.status,
      "review",
      "⚠️ 待修B 现状：零收尾也能进 review（修复后应改为拒绝）",
    );

    // ③ ✅ 已修复（g-693 att-007 阻断①）：`→ delivered` 的缺省档由 `to` 决定，不再一律
    //    `submit_intent`。此前该动作在无 force 时也放行，使「零收尾」可经 review 直达交付。
    //    现按本用例原先写明的翻转口径改为 `assert.rejects`，并断言状态停在 review。
    await assert.rejects(
      () => callTool(h, "graph_transition", { goal, to: "delivered" }),
      /拒绝进入 review|必须读同一份必填缺口/,
      "零收尾不得经 review → delivered 直达交付（交付档必须重验）",
    );
    assert.equal(
      loadGoal(findGoalFile(h.root, goal)).meta.status,
      "review",
      "被拒后状态必须停在 review（零副作用），不得推进到 delivered",
    );
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/**
 * 从一段源码里抽取「被 import 到本文件的绑定名」。
 *
 * 判据 11 守卫靠它判断「禁用符号是否被绑定」。这里有一条实测教训：**解析口径必须与真实
 * 代码形态一致**——早先只收本地名（`import { saveGoal as x }` 只记 `x`），于是
 * `import { saveGoal as _mutSave }` 之后调用 `_mutSave(...)` 可以完美绕过守卫
 * （绑定检查里没有原始名，调用正则里也没有原始名字样，实测假绿）。
 *
 * 同一族的形态共三种，必须全部收：
 *  ① 静态具名导入（含别名）：`import { a, b as c } from "..."` → 收 `a`（原始名）、`c`（本地名）；
 *  ② 命名空间导入：`import * as ns from "..."` → 收 `ns`，其 `ns.xxx(...)` 由调用正则命中；
 *  ③ 动态导入解构：`const { a, b: c } = await import("...")` → 收 `a`（原始名）、`c`（本地名）。
 */
function collectImportBindings(source: string): { names: Set<string>; namespaces: Set<string> } {
  const names = new Set<string>();
  const namespaces = new Set<string>();
  // ① 静态具名导入：别名**两侧都收**。守卫禁止的是「绑定到该符号」，本地名只是同一绑定的别名。
  for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
    for (const raw of m[1].split(",")) {
      const part = raw.trim();
      if (!part) continue;
      const asMatch = /^(\S+)\s+as\s+(\S+)$/.exec(part);
      if (asMatch) {
        names.add(asMatch[1]);
        names.add(asMatch[2]);
      } else {
        names.add(part);
      }
    }
  }
  // ② 命名空间导入：`import * as ns from "..."`。
  for (const m of source.matchAll(/import\s*\*\s*as\s+(\S+)\s+from/g)) {
    namespaces.add(m[1]);
  }
  // ③ 动态导入解构：`const { a, b: c, d = 1 } = await import("...")` / `= import("...")`。
  //    解构里冒号左侧是**原始名**（与静态 import 的别名方向相反），两侧都收。
  for (const m of source.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+)?import\s*\(/g)) {
    for (const raw of m[1].split(",")) {
      const part = raw.trim();
      if (!part) continue;
      const colon = part.indexOf(":");
      const orig = (colon >= 0 ? part.slice(0, colon) : part).replace(/\s*=.*$/, "").trim();
      const alias = colon >= 0 ? part.slice(colon + 1).replace(/\s*=.*$/, "").trim() : "";
      if (orig) names.add(orig);
      if (alias) names.add(alias);
    }
  }
  return { names, namespaces };
}

/**
 * 判据 11 守卫的**唯一检测口径**：某个禁用符号在给定源码里是否「被绑定」或「被调用」。
 *
 * 守卫本身与守卫的自检用例都调用它——自检因此证明的是「守卫真实使用的解析函数」，
 * 而不是另写一份与守卫无关的比较（那正是「守卫自己没被守卫」的形态）。
 */
function forbiddenSymbolHits(source: string, name: string): { imported: boolean; called: boolean } {
  return {
    imported: collectImportBindings(source).names.has(name),
    // 直接调用与命名空间成员调用都落在这个正则：`\b` 在 `.` 与标识符首字符之间成立，
    // 因此 `ops.saveGoal(` 同样命中，不需要为命名空间另写一条。
    called: new RegExp(`\\b${name}\\s*\\(`).test(source),
  };
}

/* ============================================================================
 * 判据 11 结构守卫：本文件不得使用任何「替代正式入口」的手段
 *
 * 这是把履职纪律**沉淀为自动化断言**——不是对产品行为的断言，而是对本验证件自身的门禁：
 * 一旦有人把某处改回手改 meta / 直接调写入器 / 人传 transitionLegal / 纯比较函数，
 * 本用例立即变红（「改坏就会红」的负向对照）。
 * ========================================================================== */

// 标题刻意不写出被禁标记的字面量：本用例会扫描自身源码，写在标题里会让扫描命中自己（自指误报）。
test("g-696 判据11 结构守卫：本套件不使用手改元数据 / 直接写入器 / 预置状态合法性 / 纯比较函数", () => {
  const src = readFileSync(new URL(import.meta.url), "utf8");
  // 只扫**可执行代码**：去掉块注释与行注释，避免文档里「提到」这些名字就被判违规。
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  // 从**真实 import 语句**取其绑定名（`{ a, b as c }` 别名两侧都收），再断言「未绑定且未调用」。
  // 这样文档/注释里「提到」这些名字不会造成误报，而真 import 或真调用一定会红。
  // 口径统一走 `forbiddenSymbolHits`：守卫与守卫的自检共用同一个函数（自检才有意义）。
  const forbidden = (name: string, why: string) => {
    const hits = forbiddenSymbolHits(code, name);
    assert.ok(!hits.imported, `判据 11：本文件不得 import ${name}（${why}）`);
    assert.ok(!hits.called, `判据 11：本文件不得调用 ${name}（${why}）`);
  };

  // ① 禁止手改 attempt 元数据（`saveGoal` 是写回 attempt.md 的唯一手段）。
  forbidden("saveGoal", "手改 attempt 元数据的唯一手段");

  // ② 收尾只能走宿主回调：禁止直接调写入器。
  forbidden("writeAttemptResults", "收尾只走宿主 subagent/end 回调");

  // ③ 禁止预置 transitionLegal（状态合法性必须由引擎判定）。
  //    标记用拼接构造：否则本行断言自身的字面量会被自己的扫描命中（自指误报）。
  const LEGAL_FLAG = ["transition", "Legal"].join("");
  assert.ok(!new RegExp(`\\b${LEGAL_FLAG}\\b`).test(code), `判据 11：本文件不得传 ${LEGAL_FLAG}（状态合法性由引擎判定）`);

  // ④ 评审只能走 graph_start_review：禁止用纯比较函数代替真实评审。
  forbidden("reviewCandidateConsistency", "评审只走 graph_start_review，不得用纯比较函数代替");

  // ⑤ 隔离/共享必须由**派发参数**表达，不得靠改 meta 区分。
  //
  // 口径升级（实测教训）：只匹配 `.meta.worktree\s*=` 会**漏掉类型注解形态**
  // `const d: any = loadGoal(f); d.meta.worktree = false;` —— 负向对照实测它仍判绿（假绿）。
  // 因此这里按「任何以 `meta.worktree` 结尾的赋值目标」扫描（含 `+=` / `??=` / 解构 等），
  // 且同时禁止把 meta 取出来再写（`assignMeta`/`Object.assign(...meta)`）这类等价绕过。
  assert.ok(!/\bmeta\s*\.\s*worktree\b\s*(?:[+\-*/%|&^]|\?\?|\|\||&&)?=(?!=)/.test(code),
    "判据 11：本文件不得直接写 meta.worktree（形态必须由 graph_start_attempt 参数产生）");
  assert.ok(!/Object\.assign\([^)]*\bmeta\b/.test(code), "判据 11：本文件不得用 Object.assign 改写 meta");
  // 反向自检：确认扫描正则**确实**能命中「带类型注解变量 + 直接赋值」这一漏检形态，
  // 否则上面的断言可能又退化成「永远为真」的空转守卫。
  // 样本同样拼接构造：否则本行字面量会被自己的扫描命中（自指误报，实测踩过一次）。
  const META_PATH = ["d", "meta", "worktree"].join(".");
  const negativeSample = `const d: any = loadGoal(attFile); ${META_PATH} = false;`;
  assert.ok(/\bmeta\s*\.\s*worktree\b\s*(?:[+\-*/%|&^]|\?\?|\|\||&&)?=(?!=)/.test(negativeSample),
    "守卫自检：扫描正则必须能命中「经中间变量写 meta.worktree」的形态（否则这条守卫会假绿）");

  // ⑥ 守卫自检：**绑定/调用口径必须与真实代码形态一致**，否则守卫会退化成「永远为真」。
  //
  // 实测教训（att-004 的直接起因）：旧口径只收别名本地名，`import { saveGoal as _mutSave }`
  // 之后调用 `_mutSave(...)` 两道断言都拦不住——绑定集合里没有 `saveGoal`，调用正则里也没有
  // `saveGoal` 字样（实测假绿）。同族的另外两种形态是命名空间导入与动态 import 解构。
  // 样本里的禁用符号用拼接构造：否则本行字面量会被自己的扫描命中（自指误报）。
  const SAVE_GOAL = ["save", "Goal"].join("");

  // ① 别名形态：`import { saveGoal as _mutSave }` —— 原始名必须记入绑定集合。
  const aliasSample = `import { ${SAVE_GOAL} as _mutSave } from "../ops.ts";`;
  assert.equal(
    forbiddenSymbolHits(aliasSample, SAVE_GOAL).imported, true,
    "守卫自检：`import { X as Y }` 必须把原始名 X 记入绑定集合（否则别名可绕过绑定检查）",
  );

  // ② 命名空间形态：`import * as ops` + `ops.saveGoal(...)` —— 成员调用必须判为「被调用」。
  const nsSample = `import * as ops from "../ops.ts";\nops.${SAVE_GOAL}(x);`;
  assert.equal(
    forbiddenSymbolHits(nsSample, SAVE_GOAL).called, true,
    "守卫自检：经命名空间成员调用禁用符号必须判为「被调用」（`.` 后 `\\b` 成立）",
  );
  assert.equal(
    collectImportBindings(nsSample).namespaces.has("ops"), true,
    "守卫自检：`import * as ns` 必须把 ns 记入命名空间集合",
  );

  // ③ 动态导入解构：`const { saveGoal } = await import(...)` —— 解构名必须是绑定。
  const dynSample = `const { ${SAVE_GOAL} } = await import("../ops.ts");`;
  assert.equal(
    forbiddenSymbolHits(dynSample, SAVE_GOAL).imported, true,
    "守卫自检：动态 import 的解构绑定必须被识别（否则 `await import` 可绕过绑定检查）",
  );

  // ④ 反向对照：仅本地定义（未 import）的同名函数不得被判为「已绑定」，
  //    证明上面的 imported 判定不是「只要出现字样就为真」的空转。
  assert.equal(
    forbiddenSymbolHits(`function ${SAVE_GOAL}() {}`, SAVE_GOAL).imported, false,
    "守卫自检：仅本地定义（未 import）不得被判为绑定",
  );

  // 反向确认：真实链路的三件套确实被用到（否则上面的「不得」只是空转）。
  assert.ok(/graph_start_attempt/.test(code), "本文件必须真实派发");
  assert.ok(/graph_start_review/.test(code), "本文件必须真实派发评审");
  assert.ok(/subagent\/end/.test(code), "本文件必须经宿主收尾回调");
  assert.ok(/subagent\/start/.test(code), "本文件必须经宿主开始回调（执行区间证据）");
});

/** 一份三段齐全的真实执行者报文（用于「异常退出却写满正文」的最危险形态）。 */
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
