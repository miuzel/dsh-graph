/**
 * g-693 追加（负责人 review 第二批 P0①②③）：**真实入口**回归 —— 状态机绕过与候选绑定。
 *
 * 本文件不测纯投影，只测「用户/主管真正会走的入口」：
 *  - `graph_transition` 工具入口（`core/service/write-commands.ts` 的 `run`）
 *  - HTTP 入口（`core/service/web-routes.ts` 的 `webGraphRoute`）
 *  - `ops.transition` 核心入口
 * 以及真实写入器 `writeAttemptResults` 的**落盘 → 读回一致**。
 *
 * ## 它守的四个真实缺陷（都是先实证复现、再修）
 *
 * ① **`transition_legal` 硬编码 true** —— 写入器与 `attemptArchive` 都写死 `true`，
 *    等于把「状态迁移合法」这一项检查整个跳过。现在用三态：`false` 计缺项，
 *    缺失 = 尚未尝试迁移（不计缺项，但显式声明）。
 * ② **候选绑定恒失败** —— `worktree.head` 是**派发锚点**，正常流里恒等于基线，
 *    用它当候选 ⇒ `candidate_binding` 必然判「候选与基线相同」，每次真实交付都失败。
 *    现在收尾采集一次真实 HEAD 固化为 `candidate_commit`，写/读路径统一读它。
 * ③ **零结果/异常终态可迁 review** —— `graph_transition(to="review")` 与 HTTP
 *    两条真实入口都不查交付完成条件。现在门禁落在 `transition` 入口，`force` 不豁免。
 * ④ **manual 补写抹掉异常** —— `graph_write_results`（source=manual）整体覆盖，
 *    把 `aborted` 洗成更宽的 `turn_end_unresolved`，前文整段消失。
 *
 * ## 夹具取向（负责人特别要求）
 *
 * **不人工修正 attempt 元数据**：`worktree.head` 一律写成真实派发锚点（= 基线），
 * 候选由收尾时的真实采集产生。旧夹具里 `head: repo.cand` 那行正是掩盖②的元凶。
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
  startAttempt,
  findGoalFile,
  loadGoal,
  saveGoal,
  transition,
  writeAttemptResults,
  attemptResultsFile,
  attemptArchive,
  attemptLifecycle,
  resolveAttemptCandidate,
  freezeAttemptCandidate,
  reportStatus,
  attemptActivityFacts,
  GraphError,
  resolveAccept,
} from "../ops.ts";
import { appendEvent, readEvents } from "../events.ts";
import { parseArchiveBlock } from "../domain/archive.ts";
import { parseLifecycleBlock } from "../domain/lifecycle.ts";
import { webGraphRoute } from "../service/web-routes.ts";
import { markDeliveredAsStatePrep } from "./_state-prep.ts";
import { cleanSandboxContainer } from "./_clean-sandbox.ts";
import { WRITE_MODE_COMMANDS } from "../service/write-commands.ts";

/* ============================================================================
 * 夹具：真实看板 + 真实 git 仓库 + 真实 attempt（**不**人工改元数据）
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function realRepo(ws: string) {
  const repo = join(ws, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "g693-gate-test"]);
  writeFileSync(join(repo, "a.txt"), "l1\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "base"]);
  const base = git(repo, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(repo, "a.txt"), "l1\nl2\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "cand"]);
  const cand = git(repo, ["rev-parse", "HEAD"]).trim();
  return { repo, base, cand };
}

/**
 * 真实派发链路：`in_progress` 迁移 → `startAttempt` → 落**真实**元数据。
 *
 * 关键：`worktree.head` 写 `repo.base`（= 派发锚点，真实派发时就是基线），
 * **不写** `repo.cand` —— 候选必须由收尾采集产生，否则测的就不是生产路径。
 */
function setup(prefix = "g693-gate", baseDir?: string, opts: { deliveryMode?: "deliverable" | "assessment" } = {}) {
  const ws = mkdtempSync(join(baseDir ?? tmpdir(), `dsh-graph-${prefix}-`));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g693 review 门禁", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：真实入口不得绕过完成条件 ✅已验"], "human:gui");
  const repo = realRepo(ws);
  transition(root, goal, "in_progress", { actor: "human:gui" });
  const attempt = startAttempt(root, goal, {
    executor: "agent:exec", actor: "human:gui",
    ...(opts.deliveryMode !== undefined ? { deliveryMode: opts.deliveryMode } : {}),
  });
  const goalDir = dirname(findGoalFile(root, goal));
  const attFile = join(goalDir, "attempts", attempt, "attempt.md");
  const doc = loadGoal(attFile);
  doc.meta.baseline_commit = repo.base;
  doc.meta.worktree = { path: repo.repo, branch: `${goal}-att-01`, head: repo.base };
  saveGoal(attFile, doc);
  return { ws, root, goal, goalDir, attempt, attFile, repo, base: repo.base, cand: repo.cand };
}

/** 三段式完整报文（满足归档的报文段要求）。 */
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
  "无。",
].join("\n");

/** 走**真实工具入口** `graph_transition`（不是直接调 ops.transition）。 */
function toolTransition(root: string, args: Record<string, unknown>): unknown {
  const cmd = WRITE_MODE_COMMANDS.find((c) => c.name === "graph_transition");
  assert.ok(cmd, "graph_transition 必须是已注册的写模式工具");
  return cmd!.run({ graphRoot: root } as any, args);
}

/** 走**真实 HTTP 入口** `POST /api/dsh-graph/transition`。 */
function httpTransition(root: string, body: Record<string, unknown>): unknown {
  return webGraphRoute(root, "POST", new URL("http://local/api/dsh-graph/transition"), body);
}

/** 走**真实 HTTP 入口** `POST /api/dsh-graph/accept`（GUI 看板的「接受」按钮）。 */
function httpAccept(root: string, body: Record<string, unknown>): unknown {
  return webGraphRoute(root, "POST", new URL("http://local/api/dsh-graph/accept"), body);
}

/** 走**真实 HTTP 入口** `POST /api/dsh-graph/resolve-accept`（GUI 的裁决面板）。 */
function httpResolveAccept(root: string, body: Record<string, unknown>): unknown {
  return webGraphRoute(root, "POST", new URL("http://local/api/dsh-graph/resolve-accept"), body);
}

/** 从结果文件读两段的机器读数（落盘口径）。 */
function readBlocks(root: string, goal: string, attempt: string) {
  const txt = readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8");
  return { archive: parseArchiveBlock(txt), lifecycle: parseLifecycleBlock(txt), txt };
}

/* ============================================================================
 * P0②：真实入口不得绕过交付完成条件（工具 / HTTP / ops 三条入口一致）
 * ========================================================================== */

test("g-693 P0② 工具入口：已收尾但结果缺失时 graph_transition→review 必须被拒且状态不变", () => {
  const s = setup("zero-tool");
  try {
    // 真实形态：宿主报了本轮结束（`subagent/end`），但结果文件没有留下来
    //（截获失败 / 被外部删除 / 写入失败）。这正是「停止运行 ≠ 工作完成」的可判定形态：
    // `turn_ended_seen=true` 说明真有子代理跑过并收尾，此时交付不完整就不该宣告可评审。
    //
    // 注意与「只 `startAttempt` 就迁 review」的区别：后者在引擎可观测层面与**
    // 纯状态准备**完全同形（无收尾、无结果），无法区分，按 g-693 判据 6「保留显式提交、
    // 不做乐观推断」不拦；这里测的是**可判定**的那一半。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: "", source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    rmSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), { force: true });
    assert.equal(attemptActivityFacts(s.root, s.goal, s.attempt).turn_ended_seen, true, "前置：收尾事实必须存在");
    assert.throws(
      () => toolTransition(s.root, { goal: s.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "已收尾但无结果文件不得推进 review",
    );
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress", "拒绝后状态必须不变");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0② HTTP 入口：已收尾但结果缺失时 POST /transition 必须被拒（与工具入口同结论）", () => {
  const s = setup("zero-http");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: "", source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    rmSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), { force: true });
    assert.throws(
      () => httpTransition(s.root, { goal: s.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "HTTP 入口不得成为第二条绕过路径",
    );
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0② 占位结果（无子代理输出）同样不得推进 review", () => {
  const s = setup("placeholder");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: "", source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    assert.throws(
      () => toolTransition(s.root, { goal: s.goal, to: "review" }),
      /拒绝进入 review/,
      "占位结果没有可交付输出",
    );
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0② 异常终态（stop_reason=error）即便有正文也不得推进 review", () => {
  const s = setup("abnormal");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "error", actor: "system:results",
    });
    // 落盘口径必须先说「不可进待审」（否则就是两套口径）。
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.lifecycle.state?.phase, "aborted");
    assert.equal(b.lifecycle.state?.canEnterReview, false);
    assert.throws(() => toolTransition(s.root, { goal: s.goal, to: "review" }), /拒绝进入 review/);
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress", "崩溃结果不得进入待审");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0② force 不豁免 review 门禁（与 g-682 同口径）", () => {
  const s = setup("force");
  try {
    // 构造一个**确定不可评审**的交付：子代理异常终止（aborted）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "aborted", actor: "system:results",
    });
    assert.throws(
      () => transition(s.root, s.goal, "review", { actor: "human:gui", force: true }),
      /拒绝进入 review/,
      "force 只豁免判据三项，交付完成条件永不豁免",
    );
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ⚠️ 已知不拦截（**不要**在这里加断言假装它被防住）
 * ============================================================================
 *
 * `in_progress → review` 在「已派发但既无收尾记录也无结果文件」时**不触发**完整性门禁：
 *
 * ```
 * g282 夹具：startAttempt → transition(review)   仅 attempt.started，无 subagent/end，无结果文件
 * 真实零结果：startAttempt → transition(review)   仅 attempt.started，无 subagent/end，无结果文件
 * ```
 *
 * 两者在**可观测事实上完全同形**，引擎无法区分「状态准备」与「零结果交付」。
 * 按 roadmap「宿主无法可靠区分完成与中断时保留显式提交、不做乐观推断」，此处**选择不阻塞** ——
 * 宁可放行一个可疑的零结果迁移，也不误伤合法的状态转移（g-282/g-690 等既有路径依赖它）。
 *
 * **代价**：仅派发就迁 review 的真实场景不会被引擎拦截，需靠人工裁决发现。
 * 这不是「已验证正确」，是**已知不完美**。详见 `docs/dsh-graph-guide.md`
 * 的「已知不可区分：仅派发就迁 review 不会被拦截」一节。
 *
 * 因此本套件**故意不写**「零结果迁 review 被拒」的断言 —— 那会是假证据。
 * 可判定的那一半（有收尾 / 有结果文件）已在上方用例中覆盖。
 */

/* ============================================================================
 * P0① + 正向对照：真实交付（真实锚点、真实提交）必须能进入 review
 * ========================================================================== */

test("g-693 P0① 真实交付：派发锚点=基线时，收尾固化真实候选 ⇒ 工具入口可进 review", () => {
  const s = setup("happy");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const meta = loadGoal(s.attFile).meta as any;
    // 锚点不动、候选为真值 —— 这两条同时成立才叫「没有拿后续 HEAD 偷换锚点」。
    assert.equal(meta.worktree.head, s.base, "派发锚点不得被改写");
    assert.equal(meta.candidate_commit, s.cand, "候选必须是收尾时采集到的真实 HEAD");

    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(life.phase, "awaiting_review", `真实交付应可待审，实际 ${life.phase}: ${life.summary}`);
    assert.equal(life.canEnterReview, true);

    // 工具入口与 HTTP 入口都能成功（同一判定，不是两条口径）。
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/**
 * 断言改写理由（att-004 返工，主管 2026-12-17 裁决 #3）：
 *
 * 本用例原断言「候选==基线 ⇒ 判 `candidate_binding` 缺项并 `assert.throws` 拒绝」。该断言
 * 与 g-693 缺陷三（`candidate==baseline` 的测试夹具与纯状态准备不得被误拦）直接冲突 ——
 * 引擎在 `candidate == baseline` 时**无法区分**三种情形：
 *   ① 这一轮真的没改动；② 改动发生在别的执行树；③ 夹具/状态准备根本没有提交。
 * 把三者一律判成「没有可交付的改动」并拒绝，正是本轮要修的误伤（实测拦死 g-610 真实宿主）。
 *
 * 裁决口径：`candidate_binding` 降为**显式 note**（如实呈现「看不到与基线不同的位置」），
 * 由「完整性检查是否真的缺」与 lifecycle 的 turn/abort/blocked 事实共同决定能否进待审。
 *
 * 因此本用例改为断言**机器事实如实呈现**，而不是断言 `assert.throws`。
 */
test("g-693 P0① 候选与基线相同 ⇒ candidate_binding 降为显式 note（不判缺项，也不静默）", () => {
  const s = setup("nochange");
  try {
    // 执行树退回基线（没有可交付改动）。
    git(join(s.ws, "repo"), ["reset", "--hard", s.base]);
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    // ① 不再作为缺项（缺陷三）：不得因为「候选==基线」就判 incomplete。
    assert.ok(
      !life.delivery_gaps.includes("candidate_binding"),
      `候选==基线不得判缺项，实际缺项 ${life.delivery_gaps.join(",")}`,
    );
    // ② 也不许静默：必须有一条显式 note 说明「看不到与基线不同的位置」。
    assert.ok(
      life.delivery_notes.some((n) => n.includes("候选绑定") && n.includes("看不到与基线")),
      `必须显式声明该项未被判通过，实际 notes=${JSON.stringify(life.delivery_notes)}`,
    );
    // ③ 归档读数：归档的缺项码是 **`delivery_gaps`**，不是 `candidate_binding`（后者不在
    //    归档枚举 `ARCHIVE_GAPS` 里）。旧断言用了这个不存在的 code ⇒ 恒为真、什么都没验。
    //    真实结论：归档（= 交付门禁的唯一真源）如实把「候选==基线」判成交付完整性缺项，
    //    缺项 detail 必须指名是哪一项不成立，而不是只给一个笼统码。
    const v = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    const deliveryGap = v.gaps.find((g) => g.code === "delivery_gaps");
    assert.ok(
      deliveryGap,
      `归档必须如实点名交付完整性缺项（实际 ${v.gaps.map((g) => `${g.code}:${g.detail}`).join(",")}）`,
    );
    assert.match(
      String(deliveryGap?.detail ?? ""),
      /candidate_binding/,
      "缺项 detail 必须指名 candidate_binding（候选==基线）",
    );
    // ④ 读侧与门禁同结论（g-693 att-009 读写矛盾②）：**默认读数**（不给 archiveBlockingGaps）
    //    也必须是拒绝，不能出现「归档 incomplete、默认读数 awaiting_review/true」两套结论。
    const defaultRead = attemptLifecycle(s.root, s.goal, s.attempt);
    assert.equal(defaultRead.canEnterReview, false, "默认读数必须与归档/门禁同结论");
    // ⑤ 真实交付的证据仍在：这一轮**确有收尾**，候选被如实固化（只是与基线相同）。
    const meta = loadGoal(s.attFile).meta as any;
    assert.equal(meta.candidate_commit, s.base, "候选必须如实落盘为执行树真实 HEAD");
    assert.equal(meta.candidate_base_commit, s.base, "候选与基线同锚必须留痕");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0① 候选固化只做一次：后续 HEAD 变动不得偷换已固化的候选", () => {
  const s = setup("freeze-once");
  try {
    const first = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(first.commit, s.cand);
    assert.equal(first.frozen_now, true);
    // 执行树继续前进（模拟收尾后又提交）。
    const repoDir = join(s.ws, "repo");
    writeFileSync(join(repoDir, "a.txt"), "l1\nl2\nl3\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-qm", "later"]);
    const later = git(repoDir, ["rev-parse", "HEAD"]).trim();
    assert.notEqual(later, s.cand);
    // att-004 返工注记（主管 2026-12-17 裁决 #4）：本用例是**同一轮次内**的重复调用。
    // 没有新的执行区间（没有 `attempt.execution_started`、也没有新的结果落盘）⇒ 轮次键取不到
    // ⇒ 按「同一轮」处理 ⇒ 不重复采、返回首次固化值。换轮次的重新采集由下一条用例覆盖。
    const second = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(second.frozen_now, false, "同一轮次内不得重复采（已固化不得被覆盖）");
    assert.equal(second.commit, s.cand, "候选必须保持首次采集值，不得被后续 HEAD 偷换");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0① 换轮次后重新采集：新执行区间到来才允许覆盖上一轮候选", () => {
  const s = setup("freeze-next-round");
  try {
    const first = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(first.commit, s.cand);
    assert.equal(first.frozen_now, true);
    // 执行树继续前进 + 宿主报告了**新的执行区间**（= 新的一轮）。
    const repoDir = join(s.ws, "repo");
    writeFileSync(join(repoDir, "a.txt"), "l1\nl2\nl3\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-qm", "round-2"]);
    const round2 = git(repoDir, ["rev-parse", "HEAD"]).trim();
    assert.notEqual(round2, s.cand);
    appendEvent(s.root, {
      actor: "system:subagent/end", event: "attempt.execution_started", goal: s.goal,
      details: { attempt: s.attempt, child_id: "child-round-2", started_at: "2026-12-17T03:00:00.000Z" },
    });
    const second = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(second.frozen_now, true, "新一轮必须重新采集（不得被上一轮的假候选永久占位）");
    assert.equal(second.commit, round2, "新一轮候选必须是这一轮结束时的真实 HEAD");
    // 新轮**内**再调一次：不重复采。
    const third = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(third.frozen_now, false, "同一新轮内仍不重复采");
    assert.equal(third.commit, round2);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-693 att-010 P0：**轮次键必须是 run_id**（同秒两轮不得撞键）
 *
 * 序列层（不走宿主）验证三件事：
 *  ① 两条 `attempt.execution_opened` **同一秒**、run_id 不同 ⇒ 键必须不同（换轮才换绑）；
 *  ② 缺 run_id 的**旧数据**（att-009 之前的事件）⇒ 退回时间戳兼容（存量仍能换轮）；
 *  ③ 一条有 run_id、另一条没有 ⇒ **只用有键的那条**，绝不混用两档。
 * 真实宿主链路的端到端验证在 `g696-real-host-e2e.test.ts` 的 att-010 用例。
 * ========================================================================== */

/** 在同一个「秒」落一条 open 事件（run_id 可缺省，用于复刻旧数据）。 */
function openEvent(s: ReturnType<typeof setup>, runId: string | null, ts: string) {
  appendEvent(s.root, {
    actor: "system:subagent/start",
    event: "attempt.execution_opened",
    goal: s.goal,
    ts,
    details: { attempt: s.attempt, child_id: "child-x", ...(runId === null ? {} : { run_id: runId }) },
  });
}

test("g-693 att-010 P0① 同秒两轮 run_id 不同 ⇒ 候选必须换绑到新一轮（不靠时间精度）", () => {
  const s = setup("round-key-same-second");
  try {
    const T = "2026-12-17T22:08:22+08:00"; // 两轮**完全同秒**：秒级 ts 无法区分
    openEvent(s, "run-r1", T);
    const first = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(first.commit, s.cand, "R1 首轮候选");
    assert.equal(first.frozen_now, true);

    // 执行树前进 + R2（新 activation，同一秒）
    const repoDir = s.repo.repo;
    writeFileSync(join(repoDir, "b.txt"), "r2\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-qm", "round-r2"]);
    const r2 = git(repoDir, ["rev-parse", "HEAD"]).trim();
    openEvent(s, "run-r2", T);
    const second = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    // 负向对照：键退回秒级 ts 时两条事件同键 ⇒ 返回 R1 的旧候选（本断言即变红）。
    assert.equal(second.frozen_now, true, "同一秒内的新 run_id 必须算新一轮（负向对照：秒级 ts 时此处为 false）");
    assert.equal(second.commit, r2, "新一轮候选必须是这一轮结束时的真实 HEAD");
    assert.equal((loadGoal(s.attFile).meta as any).candidate_round, "run:run-r2", "轮次键必须是非空 run_id");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-010 P0① 缺 run_id 的**旧数据** ⇒ 退回时间戳兼容（存量仍能换轮）", () => {
  const s = setup("round-key-legacy");
  try {
    // att-009 之前的事件没有 run_id：只能靠 started_at 分轮。
    appendEvent(s.root, {
      actor: "system:subagent/end", event: "attempt.execution_started", goal: s.goal,
      ts: "2026-12-17T03:00:00+08:00",
      details: { attempt: s.attempt, child_id: "child-legacy" },
    });
    const first = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(first.commit, s.cand);
    const repoDir = s.repo.repo;
    writeFileSync(join(repoDir, "c.txt"), "legacy r2\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-qm", "legacy-round-2"]);
    const r2 = git(repoDir, ["rev-parse", "HEAD"]).trim();
    // 跨秒的新执行区间（无 run_id）⇒ 兼容档仍能识别为新轮。
    appendEvent(s.root, {
      actor: "system:subagent/end", event: "attempt.execution_started", goal: s.goal,
      ts: "2026-12-17T03:00:05+08:00",
      details: { attempt: s.attempt, child_id: "child-legacy" },
    });
    const second = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(second.frozen_now, true, "缺 run_id 的旧数据必须仍能按时间戳换轮（兼容路径不得丢）");
    assert.equal(second.commit, r2, "兼容路径同样换绑到新一轮候选");
    assert.equal((loadGoal(s.attFile).meta as any).candidate_round, "2026-12-17T03:00:05+08:00",
      "旧数据无可用的 run_id ⇒ 轮次键如实落时间戳（不伪造 run: 前缀）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-010 P0① 一条有 run_id、一条没有 ⇒ 只用有键的那条，不混用两档", () => {
  const s = setup("round-key-mixed");
  try {
    const T = "2026-12-17T22:08:22+08:00";
    // 先有一条无键旧事件（同一秒），再来一条带键的新事件。
    openEvent(s, null, T);
    openEvent(s, "run-keyed", T);
    const first = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(first.frozen_now, true);
    assert.equal(
      (loadGoal(s.attFile).meta as any).candidate_round,
      "run:run-keyed",
      "存在带 run_id 的事件时，键必须来自它（不因同秒的无键旧事件退回时间戳）",
    );
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-693 att-011 P0：**轮次键按事件流顺序**（不按 ts 最大）—— 时钟回拨不得回退旧轮
 *
 * 负责人复验（真实宿主链路复现）：只把时钟设在回拨方向，R2 的 ts 早于 R1，旧实现按
 * 「ts 更大的胜出」把 R1 判成最新 ⇒ candidate_round=run:run-r1、冻结 A。事件流位置里
 * R2 的 open 始终在 R1 之后，因此键必须来自事件流顺序；收尾侧迟到的 started 不得盖过。
 * ========================================================================== */

test("g-693 att-011 P0① 时钟回拨（R2 ts 早于 R1）⇒ 轮次键仍取事件流里最后的 keyed open", () => {
  const s = setup("round-key-clock-rollback");
  try {
    const T = "2026-12-17T22:08:22.000+08:00";
    openEvent(s, "run-r1", T);
    const first = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(first.commit, s.cand, "R1 首轮候选 A");
    assert.equal(first.frozen_now, true);

    // 执行树推进到 B + R2 的 open（时钟回拨 1100ms：ts 早于 R1）。
    const repoDir = s.repo.repo;
    writeFileSync(join(repoDir, "b.txt"), "rollback r2\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-qm", "rollback-r2"]);
    const r2 = git(repoDir, ["rev-parse", "HEAD"]).trim();
    openEvent(s, "run-r2", "2026-12-17T22:08:20.900+08:00");

    const second = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(second.frozen_now, true, "回拨下的新 open 仍必须算新一轮（负向对照：按 ts 最大时此处为 false）");
    assert.equal(second.commit, r2, "回拨下必须换绑到 R2 的 B，不得停在 A");
    assert.equal((loadGoal(s.attFile).meta as any).candidate_round, "run:run-r2", "轮次键必须是 R2 的 runId");
    // 与 attemptActivityFacts 同源：当前轮 runId 必须就是 roundKey 用的那个。
    assert.equal(attemptActivityFacts(s.root, s.goal, s.attempt).round_run_id, "run-r2",
      "attemptActivityFacts.round_run_id 必须与轮次键同源");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-011 P0① 历史迟到 end（execution_started）不得盖过当前 open 的 runId", () => {
  const s = setup("round-key-late-end");
  try {
    const T = "2026-12-17T22:08:22.000+08:00";
    openEvent(s, "run-r1", T);
    const first = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(first.commit, s.cand);

    const repoDir = s.repo.repo;
    writeFileSync(join(repoDir, "b.txt"), "late-end r2\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-qm", "late-end-r2"]);
    const r2 = git(repoDir, ["rev-parse", "HEAD"]).trim();
    // R2 已 open（ts 更早，模拟回拨）；随后旧轮 R1 的收尾事件迟到且 ts 很大。
    openEvent(s, "run-r2", "2026-12-17T22:08:20.900+08:00");
    appendEvent(s.root, {
      actor: "system:subagent/end", event: "attempt.execution_started", goal: s.goal,
      ts: "2026-12-17T22:09:22.000+08:00",
      details: {
        attempt: s.attempt, child_id: "child-x", run_id: "run-r1",
        started_at: "2026-12-17T22:08:22.000+08:00", ended_at: "2026-12-17T22:09:22.000+08:00",
      },
    });
    const second = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(second.frozen_now, true);
    assert.equal(second.commit, r2, "迟到的旧轮 end 不得改变当前轮候选");
    assert.equal((loadGoal(s.attFile).meta as any).candidate_round, "run:run-r2",
      "存在 keyed open 时，execution_started（收尾侧）不得盖过当前 open 的 runId");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-011 P0① 无 keyed open 的旧数据：keyed started 也按事件流顺序（回拨仍换轮）", () => {
  const s = setup("round-key-started-fallback");
  try {
    const T = "2026-12-17T22:08:22.000+08:00";
    appendEvent(s.root, {
      actor: "system:subagent/end", event: "attempt.execution_started", goal: s.goal,
      ts: T,
      details: { attempt: s.attempt, child_id: "child-old", run_id: "run-old-1" },
    });
    const first = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(first.commit, s.cand);
    assert.equal((loadGoal(s.attFile).meta as any).candidate_round, "run:run-old-1");

    const repoDir = s.repo.repo;
    writeFileSync(join(repoDir, "b.txt"), "started rollback r2\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-qm", "started-rollback-r2"]);
    const r2 = git(repoDir, ["rev-parse", "HEAD"]).trim();
    // 没有 execution_opened，只有带 run_id 的 started；事件流靠后但 ts 更早（回拨）。
    appendEvent(s.root, {
      actor: "system:subagent/end", event: "attempt.execution_started", goal: s.goal,
      ts: "2026-12-17T22:08:20.900+08:00",
      details: { attempt: s.attempt, child_id: "child-old", run_id: "run-old-2" },
    });
    const second = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(second.frozen_now, true, "无 open 时 keyed started 必须按事件流位置换轮");
    assert.equal(second.commit, r2);
    assert.equal((loadGoal(s.attFile).meta as any).candidate_round, "run:run-old-2",
      "keyed started 兜底不得按 ts 最大判最新（负向对照：按 ts 最大会停在 run-old-1）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0① worktree=false 路径：候选仍取自真实执行树，不回退锚点", () => {
  // g-757：本用例的前提是「工作区仓库不是 git 仓库」——而 prep 入口把 TMPDIR 设为 worktree 私有运行态，
  // 其祖先链（worktree）带 `.git`，node 侧 HEAD 读取会沿祖先命中它。故把工作区放在**祖先链无 .git** 的
  // 仓库外干净根（prep 会话的干净根 / 通用 shell 的 os.tmpdir()）里，前提才真正成立；断言原样不变。
  const cleanBase = cleanSandboxContainer("g693-nonisolated");
  const s = setup("nonisolated", cleanBase);
  try {
    // `worktree:false` ⇒ 读工作区仓库（= 看板根的父目录）。
    const doc = loadGoal(s.attFile);
    doc.meta.worktree = false;
    saveGoal(s.attFile, doc);
    const resolved = resolveAttemptCandidate(doc.meta as any);
    assert.equal(resolved.source, "none", "未固化时不得凭空造候选");
    assert.equal(resolved.commit, null);
    const frozen = freezeAttemptCandidate(s.root, s.goal, s.attempt);
    assert.equal(frozen.commit, null, "工作区仓库不是 git 仓库时如实取不到（不猜）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
    // 收掉本用例独占的干净容器（g-757：只删自己 mkdtemp 的容器与其空根，不碰他人目录）。
    try { rmSync(cleanBase, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

/* ============================================================================
 * P0② 三处矛盾：落盘 / 重读 / 状态机必须同源
 * ========================================================================== */

test("g-693 P0② 三处一致：落盘 archive ≠ reviewable 时，重读与状态机必不同调", () => {
  const s = setup("consistency-bad");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    // 先合法进入 review。
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
    // 此时三层必须说同一件事：本轮结束 + 交付完整 ⇒ 可待审。
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.lifecycle.state?.canEnterReview, true);
    assert.equal(b.archive.state, "reviewable", `落盘应为 reviewable，实际 ${b.archive.state}`);
    const reread = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(reread.state, "reviewable", "重读必须与落盘同结论");
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(life.canEnterReview, true, "状态机与读路径同源");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0② 三处一致：异常终态下 review 根本进不去（不再出现 status=review 而 phase=aborted）", () => {
  const s = setup("consistency-abnormal");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "aborted", actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.lifecycle.state?.phase, "aborted");
    assert.equal(b.lifecycle.state?.canEnterReview, false);
    // 门禁拦住 ⇒ 不会出现「状态 review 但生命周期 aborted」的矛盾组合。
    assert.throws(() => toolTransition(s.root, { goal: s.goal, to: "review" }), /拒绝进入 review/);
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * P0② blocked：主动报告阻塞时写入不得谎称可待审
 * ========================================================================== */

test("g-693 P0② 阻塞态：落盘 can_enter_review 必须为 false（blocked 不得写出 reviewable）", () => {
  const s = setup("blocked");
  try {
    reportStatus(s.root, s.goal, s.attempt, "子代理报告阻塞", "agent:exec", "blocked");
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.lifecycle.state?.phase, "blocked");
    assert.equal(b.lifecycle.state?.canEnterReview, false, "阻塞态不得写出 can_enter_review=true");
    assert.notEqual(b.archive.state, "reviewable", "阻塞态不得判 reviewable");
    assert.throws(() => toolTransition(s.root, { goal: s.goal, to: "review" }), /拒绝进入 review/);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * P0③：manual 补写不得抹掉异常，也不得销毁前文（mergeArchiveFill 首次接线）
 * ========================================================================== */
/* ============================================================================
 * P0③：manual 补写不得抹掉异常，也不得销毁前文
 * ============================================================================
 *
 * att-004 返工（主管 2026-12-17 裁决 #2）：这里测的是**跨来源**补证，
 * 与 g-374 F4 的**同来源**重复写入是两种场景，必须分流：
 *
 *   既有 manual       → 本次 manual       ⇒ **整体覆盖**（F4：同一作者两次手填，后一次是修正）
 *   既有 subagent/end → 本次 manual       ⇒ **保留既有正文**（本节：manual 是补证不是重写）
 *
 * 本节与下方「manual 补写：保留异常终态与前文正文」正是后半条；前半条（manual→manual 覆盖）
 * 由 `g374-results-tools.test.ts` 的 F4 用例守 —— 两处都绿才叫「分流正确」。
 */

test("g-693 P0③ manual→manual 整体覆盖：同来源重复手填仍是 last-wins（F4 契约不破）", () => {
  const s = setup("manual-manual");
  try {
    // 两次都是 manual（同一作者的两次手填）⇒ 后一次是**修正**，必须整体覆盖。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: `${FULL_REPORT}\n\n第一版手填\n`, source: "manual", actor: "human:gui",
    });
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: `${FULL_REPORT}\n\n第二版手填\n`, source: "manual", actor: "human:gui",
    });
    const raw = readFileSync(join(s.goalDir, `results-${s.attempt}.md`), "utf8");
    assert.ok(raw.includes("第二版手填"), "后写必须落盘");
    assert.ok(!raw.includes("第一版手填"), "manual→manual 必须整体覆盖（F4 显式契约，非静默 no-op）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0③ subagent→manual 保留前文：跨来源补证不得销毁捕获到的证据", () => {
  const s = setup("subagent-manual");
  try {
    // 子代理真实落盘（带异常），随后主管补证 —— 前文必须留下。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: `${FULL_REPORT}\n\n子代理捕获的证据A\n`,
      source: "subagent/end", stopReason: "error", actor: "system:results",
    });
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: `${FULL_REPORT}\n\n主管补证B\n`, source: "manual", actor: "human:gui",
    });
    const raw = readFileSync(join(s.goalDir, `results-${s.attempt}.md`), "utf8");
    assert.ok(raw.includes("子代理捕获的证据A"), "subagent→manual 必须保留既有正文（补证不是重写）");
    assert.ok(raw.includes("主管补证B"), "本次补证内容也必须真的落盘（不得写了个寂寞）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});


test("g-693 P0③ manual 补写：保留异常终态与前文正文（不得洗成正常收尾）", () => {
  const s = setup("manual-preserve");
  try {
    const crashText = `${FULL_REPORT}\n\n崩溃前的部分输出（不可丢失）\n`;
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: crashText, source: "subagent/end",
      stopReason: "error", actor: "system:results",
    });
    const before = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(before.lifecycle.state?.phase, "aborted");

    // 主管用手填方式补证（真实的 graph_write_results 语义：source=manual）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "manual", actor: "human:gui",
    });
    const after = readBlocks(s.root, s.goal, s.attempt);
    // ① 异常不得被洗掉：必须仍是 aborted，而不是更宽的 turn_end_unresolved。
    assert.equal(after.lifecycle.state?.phase, "aborted", "manual 不得把 aborted 洗成正常收尾");
    assert.equal(after.lifecycle.state?.turn_end, "abnormal");
    // ② 前文不得被销毁。
    assert.ok(after.txt.includes("崩溃前的部分输出"), "manual 补写必须保留既有正文（不只补差额）");
    // ③ 归档仍必须报缺陷（不得因为手工补写就变得可以评审）。
    assert.notEqual(after.archive.state, "reviewable");
    assert.throws(() => toolTransition(s.root, { goal: s.goal, to: "review" }), /拒绝进入 review/);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0③ 主管自做（无子代理）仍可正常收尾：manual 不凭空制造异常", () => {
  const s = setup("manual-pure");
  try {
    // 从未有子代理收尾记录的 attempt，由主管直接写结果。
    const other = startAttempt(s.root, s.goal, { executor: "human:self", actor: "human:gui" });
    const attFile = join(s.goalDir, "attempts", other, "attempt.md");
    const doc = loadGoal(attFile);
    doc.meta.baseline_commit = s.base;
    doc.meta.worktree = { path: join(s.ws, "repo"), branch: `${s.goal}-att-02`, head: s.base };
    saveGoal(attFile, doc);

    writeAttemptResults(s.root, {
      goal: s.goal, attempt: other, text: FULL_REPORT, source: "manual", actor: "human:gui",
    });
    const b = readBlocks(s.root, s.goal, other);
    assert.ok(
      !b.archive.gaps.includes("abnormal_turn_end"),
      `主管自做不得被扣 abnormal_turn_end，实际缺项 ${b.archive.gaps.join(",")}`,
    );
    assert.notEqual(b.lifecycle.state?.phase, "aborted", "主管自做不是异常");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 自述对账：`reconciliation_conflicts` 不再硬编码空（g-692 判据 3）
 * ========================================================================== */

test("g-693 对账：三段里**显式键值**写错候选 ⇒ 冲突落盘且进入归档缺项", () => {
  const s = setup("recon-explicit");
  try {
    // 显式声明（执行者明确写了这个事实）—— 与真实采集的候选必然不一致。
    const text = [
      "## 结果",
      "",
      "改完了。",
      "",
      "- candidate_commit: deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      "",
      "## 验证与未验证",
      "",
      "跑了测试。",
      "",
      "## 风险与裁决",
      "",
      "无。",
    ].join("\n");
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    // 冲突必须**落盘可见**（此前硬编码 [] 等于跳过整个对账）。
    assert.ok(
      b.archive.gaps.includes("reconciliation_conflict"),
      `显式自述与采集不一致必须成为归档缺项，实际 gaps=${b.archive.gaps.join(",")}`,
    );
    assert.notEqual(b.archive.state, "reviewable", "有未裁决冲突时不得判 reviewable");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 对账：散文里的数字/哈希**不得**被提升成自述（判据 1 不回退）", () => {
  const s = setup("recon-prose");
  try {
    // 与 g-692 判据 1 负向对照同一形态：句子里的数字与哈希不是「显式声明」。
    const text = `${FULL_REPORT}\n改了 99 个文件，commit \`deadbeef\`。\n`;
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.ok(
      !b.archive.gaps.includes("reconciliation_conflict"),
      `散文不得产生对账冲突，实际 gaps=${b.archive.gaps.join(",")}`,
    );
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 三态 transition_legal：写入那一刻「尚未迁移」不得谎报成「已判定通过」
 * ========================================================================== */

test("g-693 三态：写入时目标尚未迁移 ⇒ 落盘必须声明「本项未评估」，而不是假装通过", () => {
  const s = setup("tri-state");
  try {
    // 目标此刻仍是 in_progress（这正是写结果的真实时刻）。
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    // ① 不得因为「还没迁移」而扣 `state_transition` 缺项（那是正常中间态，不是失败）。
    assert.ok(
      !b.lifecycle.state?.delivery_gaps.includes("state_transition"),
      `尚未尝试迁移不得计入缺项，实际 ${b.lifecycle.state?.delivery_gaps.join(",")}`,
    );
    // ② 但必须**显式声明**这一项没被评估过 —— 硬编码 true 会让这里空掉。
    assert.ok(
      (b.lifecycle.state?.delivery_notes ?? []).some((n) => /尚未尝试迁移/.test(n)),
      `落盘必须声明「尚未尝试迁移，无从判定」，实际 notes=${JSON.stringify(b.lifecycle.state?.delivery_notes)}`,
    );
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * P0④：`/accept` 从 `in_progress` 起始不得绕过交付门禁（g-696 收口时实测）
 * ============================================================================
 *
 * 缺陷（实测，非夹具）：`stop=aborted` / `stop=error` / `stop=null` 且归档 `incomplete`、
 * `canEnterReview=false` 时，`POST /api/dsh-graph/accept` 仍 **ACCEPTED** 并把目标推到
 * `delivered`；同一批数据走 `/transition (to=review)` 与 `graph_transition` 都被正确拒绝。
 *
 * 根因：`applyAcceptMapping` 的 `from=in_progress` 分支会**替调用方补**一次
 * `in_progress → review`，而那次补迁移被 `acceptInternalTransition` 无条件置位 ⇒ 门禁跳过。
 * 设计注释的理由是「accept 已受 review verdict 门保护，人已判定过能不能接受」——
 * 但从 `in_progress` 起始的 accept **没有任何 review verdict 可过**，注释描述的场景
 * 与放行的场景不是同一个。
 *
 * 修法：只有 `from=review`（人已裁决过）才跳过门禁；`from=in_progress` 必须与显式
 * `graph_transition(to="review")` 走同一道门禁，不放行 ⇒ 整条 accept 失败且零副作用。
 *
 * 每条用例都断言同一组**真实入口结论**：
 *  ① HTTP `/accept` 被拒；② HTTP `/resolve-accept`（verdict=accept）被拒；
 *  ③ 核心入口 `resolveAccept` 被拒；④ 目标**没变** `delivered`（仍停在 `in_progress`）；
 *  ⑤ 零副作用：没有 `review.passed`、没有 `→review` / `→delivered` 迁移事件。
 * ========================================================================== */

/** 断言 accept 的真实入口结论：三条入口全部拒绝、目标未变 delivered、零副作用。 */
function assertAcceptBlocked(s: ReturnType<typeof setup>, label: string): void {
  const file = findGoalFile(s.root, s.goal);
  // 只按**契约**判错误类型 + 门禁文案：`GraphError` 是 `extends Error {}` 的**空子类**
  //（`core/domain/machine.ts`），不设 `name`/`code`，唯一可稳定断言的就是构造器名。
  // 不用 `instanceof`：这三条拒绝都在 `ops.ts` **内部**跨越模块边界抛出，同一份源码
  // 在测试 loader 下可能是另一个运行时类 ⇒ `instanceof` 会在契约成立时假红（实测如此）。
  const rejected = () => (e: unknown) =>
    typeof e === "object" && e !== null
    && (e as any).constructor?.name === "GraphError"
    && /拒绝进入 review/.test(String((e as Error).message ?? ""));
  assert.throws(() => httpAccept(s.root, { goal: s.goal }), rejected(), `${label}：HTTP /accept 必须被拒`);
  assert.throws(
    () => httpResolveAccept(s.root, { goal: s.goal, verdict: "accept" }),
    rejected(),
    `${label}：HTTP /resolve-accept 必须被拒`,
  );
  assert.throws(
    () => resolveAccept(s.root, s.goal, { actor: "human:gui", verdict: "accept" }),
    rejected(),
    `${label}：核心入口 resolveAccept 必须被拒`,
  );
  assert.equal(loadGoal(file).meta.status, "in_progress", `${label}：目标必须停在 in_progress，不得变成 delivered`);
  const evs = readFileSnapshot(s.root).filter((e) => e.goal === s.goal);
  assert.equal(
    evs.filter((e) => e.event === "review.passed").length,
    0,
    `${label}：不得追加 review.passed（那是「已判定通过」的记录）`,
  );
  for (const to of ["review", "delivered"]) {
    assert.equal(
      evs.filter((e) => e.event === "goal.transition" && (e.details as any)?.to === to && (e.details as any)?.from !== "blocked").length,
      0,
      `${label}：不得留下 →${to} 迁移事件（零副作用）`,
    );
  }
}

/** 只读事件快照（判定「有没有留下痕迹」用）。 */
function readFileSnapshot(root: string) {
  return readEvents(root);
}

test("g-693 P0④ /accept：stop=aborted 从 in_progress 起始必须被拒（实测曾放行到 delivered）", () => {
  const s = setup("accept-aborted");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "aborted", actor: "system:results",
    });
    // 前置：引擎自己的归档与生命周期都判「不可评审」—— accept 不得给它第二个结论。
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.lifecycle.state?.phase, "aborted");
    assert.equal(b.lifecycle.state?.canEnterReview, false, "前置：aborted 不可进待审");
    assert.notEqual(b.archive.state, "reviewable", "前置：归档必须判 incomplete");
    assertAcceptBlocked(s, "stop=aborted");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0④ /accept：stop=error 从 in_progress 起始必须被拒（实测曾放行到 delivered）", () => {
  const s = setup("accept-error");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "error", actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.lifecycle.state?.phase, "aborted");
    assert.equal(b.lifecycle.state?.canEnterReview, false, "前置：error 不可进待审");
    assert.notEqual(b.archive.state, "reviewable", "前置：归档必须判 incomplete");
    assertAcceptBlocked(s, "stop=error");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0④ /accept：stop=null（结束原因不可判定）从 in_progress 起始必须被拒", () => {
  const s = setup("accept-nullstop");
  try {
    // `stop_reason` 缺失 = 宿主无法区分「正常收尾」与「中断」⇒ 判据 6 明令不得乐观推断。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.lifecycle.state?.phase, "turn_end_unresolved");
    assert.equal(b.lifecycle.state?.canEnterReview, false, "前置：结束原因不可判定时不可进待审");
    assert.notEqual(b.archive.state, "reviewable", "前置：归档必须判 incomplete");
    assertAcceptBlocked(s, "stop=null");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0④ /accept：result 缺失（已收尾但无结果文件）从 in_progress 起始同样被拒", () => {
  const s = setup("accept-noresult");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: "", source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    rmSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), { force: true });
    assert.equal(attemptActivityFacts(s.root, s.goal, s.attempt).turn_ended_seen, true, "前置：收尾事实存在");
    assertAcceptBlocked(s, "结果缺失");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0④ 回归：from=review 的 accept 在交付事实仍成立时正常交付（人已裁决过）", () => {
  const s = setup("accept-from-review");
  try {
    // 真实交付：正常收尾 + 真实候选 ⇒ 合法进入 review（与 happy path 同一条链）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
    // att-006 P0① 修订（负责人已驳回旧断言）：旧实现「人已裁决 ⇒ 此后永不重查」正是绕过口子。
    // 现在 from=review 的 accept 在**交付那一刻**按盘上事实复核一次 —— 事实仍然成立就正常交付。
    assert.equal(attemptLifecycle(s.root, s.goal, s.attempt).canEnterReview, true, "前置：交付事实成立");
    const r = httpAccept(s.root, { goal: s.goal });
    assert.deepEqual(r, { ok: true });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "delivered");
    const evs = readEvents(s.root).filter((e) => e.goal === s.goal);
    assert.ok(evs.some((e) => e.event === "review.passed"), "review 起始的 accept 仍须记 review.passed");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 P0④ 对照：同一份 aborted 数据走 /transition 也被拒（accept 与显式入口同结论）", () => {
  const s = setup("accept-parity");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "aborted", actor: "system:results",
    });
    assert.throws(
      () => httpTransition(s.root, { goal: s.goal, to: "review" }),
      /拒绝进入 review/,
      "显式进待审入口被拒 —— accept 必须给出同一结论（单一口径）",
    );
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * P0①（att-006）：先迁 review 再收尾 ⇒ 实际交付时必须重验（负责人实测路径）
 * ============================================================================
 *
 * 缺陷（负责人跑出，两例均 delivered）：
 *
 * ```
 * 正式 startAttempt（worktree.head=base）→ 真实提交 A
 * → 先 graph_transition(review)        （此刻无收尾/无结果 ⇒ 门禁放行：显式提交意图）
 * → writeAttemptResults(subagent/end, error+正文 或 completed+空)
 * → webGraphRoute POST /accept         （from=review ⇒ 旧门禁直接 return null）⇒ delivered
 * ```
 *
 * 定性：这**不是**绕过人类授权，而是**普通接受绕过了交付条件**。修法是区分「显式提交意图」
 * 与「实际交付」：前者可以只描述进度，后者必须在交付那一刻按盘上事实重验一次。
 * `force`（负责人显式授权）与「人已裁决的 accept」都**保留**（见下方正向对照）。
 * ========================================================================== */

/** 断言一条 accept 被拒且**零副作用**（目标不动、无 review.passed、无 delivered 迁移）。 */
function assertNoSideEffects(s: ReturnType<typeof setup>, label: string, expectStatus: string): void {
  assert.equal(
    loadGoal(findGoalFile(s.root, s.goal)).meta.status,
    expectStatus,
    `${label}：目标必须停在 ${expectStatus}`,
  );
  const evs = readEvents(s.root).filter((e) => e.goal === s.goal);
  assert.equal(
    evs.filter((e) => e.event === "review.passed").length,
    0,
    `${label}：零副作用 —— 不得追加 review.passed`,
  );
  assert.equal(
    evs.filter((e) => e.event === "goal.transition" && (e.details as any)?.to === "delivered").length,
    0,
    `${label}：零副作用 —— 不得留下 →delivered 迁移事件`,
  );
}

test("g-693 att-006 P0① 先迁 review 再以 error 收尾 ⇒ /accept 在实际交付时重验并拒绝", () => {
  const s = setup("p0a-review-then-error");
  try {
    // 步骤 1：此刻没有任何收尾/结果 ⇒ 显式提交意图放行（旧口径逐字不变，这是**有意保留**的）。
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
    // 步骤 2：迁 review **之后**才写结果，且是异常收尾（目标已在 review，不受进门禁约束）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "error", actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.lifecycle.state?.phase, "aborted", "前置：盘上事实已是执行异常");
    // 步骤 3：真实 HTTP accept —— 必须在**交付那一刻**按盘上事实拒绝。
    assert.throws(
      () => httpAccept(s.root, { goal: s.goal }),
      /拒绝进入 review/,
      "from=review 的 accept 必须重验交付事实，不得因「人已裁决过」就跳过",
    );
    // 同时真实 HTTP transition 也不放行（两条真实入口同一结论）。
    assert.throws(() => httpTransition(s.root, { goal: s.goal, to: "delivered" }), /拒绝进入 review/);
    assertNoSideEffects(s, "先 review 后 error", "review");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-006 P0① 先迁 review 再写空结果（completed+空）⇒ /accept 必须拒绝", () => {
  const s = setup("p0a-review-then-empty");
  try {
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
    // 收尾原因看似正常，但**没有任何可交付输出**（占位）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: "", source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    assert.throws(() => httpAccept(s.root, { goal: s.goal }), /拒绝进入 review/);
    assertNoSideEffects(s, "先 review 后空结果", "review");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-006 P0① 零收尾直接 /accept 必须被拒（不经 transition(review)）", () => {
  const s = setup("p0a-zero-settle");
  try {
    // 真实派发后什么都没有：无收尾、无结果、无阻塞。
    assert.equal(attemptActivityFacts(s.root, s.goal, s.attempt).turn_ended_seen, false);
    assert.throws(
      () => httpAccept(s.root, { goal: s.goal }),
      /拒绝进入 review/,
      "零收尾的 accept 没有可交付事实，不得交付",
    );
    // 零副作用的准确含义：**不得交付**。accept 内部的补迁移（`in_progress → review`）是
    // 独立事件，口径与显式 `graph_transition(to="review")` 一致（提交意图）—— 目标停在
    // `review` 是**正确**状态，不是副作用。关键断言是「没有 review.passed、没有 →delivered」。
    // 拒绝发生在**任何写入之前**（交付档复核在补迁移之前）——真正的零副作用：目标停在 in_progress。
    assert.equal(
      loadGoal(findGoalFile(s.root, s.goal)).meta.status,
      "in_progress",
      "零收尾 accept：拒绝必须早于补迁移（目标不得被推进到 review）",
    );
    const evs = readEvents(s.root).filter((e) => e.goal === s.goal);
    assert.equal(evs.filter((e) => e.event === "review.passed").length, 0, "零副作用：不记 review.passed");
    assert.equal(
      evs.filter((e) => e.event === "goal.transition" && (e.details as any)?.to === "delivered").length,
      0,
      "零副作用：不迁移到 delivered",
    );
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-006 P0① 保留已授权特殊流程：force accept 仍可交付（负责人显式授权）", () => {
  const s = setup("p0a-force");
  try {
    // 同样的零收尾/异常事实 —— 但 force 是**负责人显式授权**，必须继续可用。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "aborted", actor: "system:results",
    });
    const r = httpAccept(s.root, { goal: s.goal, force: true, reason: "负责人显式授权交付" });
    assert.deepEqual(r, { ok: true }, "force 路径不得被本次整改堵死");
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "delivered");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * P0① 附（att-006）：`currentAttemptOf` 必须优先**最新** attempt
 * ========================================================================== */

test("g-693 att-006 P0① 附：旧已收尾 attempt 不得盖过新 attempt 的 blocked", () => {
  const s = setup("p0a-latest-attempt");
  try {
    // att-001：正常收尾 + 真实候选（若按旧实现，它会被优先选中 ⇒ 门禁放行）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    assert.equal(attemptActivityFacts(s.root, s.goal, s.attempt).turn_ended_seen, true);
    // att-002：真实派发后子代理**主动报告阻塞**（没有收尾）。
    const att2 = startAttempt(s.root, s.goal, { executor: "agent:exec", actor: "human:gui" });
    const att2File = join(s.goalDir, "attempts", att2, "attempt.md");
    const doc2 = loadGoal(att2File);
    doc2.meta.baseline_commit = s.base;
    doc2.meta.worktree = { path: join(s.ws, "repo"), branch: `${s.goal}-att-02`, head: s.base };
    saveGoal(att2File, doc2);
    reportStatus(s.root, s.goal, att2, "子代理报告阻塞", "agent:exec", "blocked");
    assert.equal(attemptActivityFacts(s.root, s.goal, att2).blocked, true, "前置：att-002 确实报过阻塞");

    // 门禁必须去看 att-002（最新），并且因为阻塞拒绝 —— 理由里点名 att-002。
    assert.throws(
      () => toolTransition(s.root, { goal: s.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError
        && /拒绝进入 review/.test((e as Error).message)
        && (e as Error).message.includes(att2),
      `门禁必须命中最新 attempt（${att2}），而不是已收尾的旧 attempt`,
    );
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-006 P0① 附：最新 attempt 无收尾时，旧 attempt 的成功不得被当成交付事实", () => {
  const s = setup("p0a-latest-empty");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    // att-002：只是派发，什么都没发生。
    const att2 = startAttempt(s.root, s.goal, { executor: "agent:exec", actor: "human:gui" });

    // 口径分两层（与 g-282「纯状态准备」同形，按判据 6 不做乐观推断）：
    // ① **显式提交意图**（`in_progress → review`）不拦 —— 一个刚派发、什么都没发生的 attempt
    //    与合法状态准备在可观测层完全同形，拦它就是「加严到误伤」（既有契约，见本文件上方
    //    「已知不拦截」一节）。**注意**：`transition(delivered)` 不再走这一档 ——
    //    att-007 起 `→ delivered` 缺省即 `deliver` 档（零收尾一律拒绝），两者不是同一口径。
    // ② **accept（用户点接受）** 必须按**最新** attempt 判 —— 那里没有任何可交付事实 ⇒ 拒绝。
    //    关键：理由必须指向 att-002，绝不能拿 att-001 的成功放行（P0① 附的核心）。
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
    assert.throws(
      () => httpAccept(s.root, { goal: s.goal }),
      (e: unknown) => e instanceof GraphError
        && /拒绝进入 review/.test((e as Error).message)
        && (e as Error).message.includes(att2),
      `实际交付时理由必须指向最新 attempt（${att2}），不得被旧 attempt（${s.attempt}）的成功放行`,
    );
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review", "accept 被拒后状态不变");
    const evs = readEvents(s.root).filter((e) => e.goal === s.goal);
    assert.equal(evs.filter((e) => e.event === "review.passed").length, 0, "零副作用：不记 review.passed");
    assert.equal(
      evs.filter((e) => e.event === "goal.transition" && (e.details as any)?.to === "delivered").length,
      0,
      "零副作用：不迁移到 delivered",
    );
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * P0②（att-006）：补录不得改绑候选；第二次 manual 不得抹掉自动正文
 * ========================================================================== */

test("g-693 att-006 P0② 补录 manual 不得改绑候选：meta 与 evidence 来自同一冻结快照", () => {
  const s = setup("p0b-rebind");
  try {
    // 完整三段在 A 收尾 ⇒ 冻结候选 A。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const frozen = loadGoal(s.attFile).meta as any;
    assert.equal(frozen.candidate_commit, s.cand, "前置：收尾冻结候选 = A");

    // 收尾之后追加真实提交 B（执行树继续前进）。
    const repoDir = join(s.ws, "repo");
    writeFileSync(join(repoDir, "a.txt"), "l1\nl2\nl3\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-qm", "B"]);
    const B = git(repoDir, ["rev-parse", "HEAD"]).trim();
    assert.notEqual(B, s.cand);

    // 主管经真实入口补录（graph_write_results ⇒ source=manual）。
    const cmd = WRITE_MODE_COMMANDS.find((c) => c.name === "graph_write_results");
    assert.ok(cmd, "graph_write_results 必须是已注册的写模式工具");
    (cmd!.run as any)({ graphRoot: s.root } as any, { goal: s.goal, attempt: s.attempt, text: "主管补录" });

    const after = loadGoal(s.attFile).meta as any;
    assert.equal(after.candidate_commit, s.cand, "补录不得改绑已冻结的候选（仍是 A）");
    const txt = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const evCands = [...txt.matchAll(/key=git\.candidate_commit value=([0-9a-f]{7,40})/g)].map((m) => m[1]);
    assert.ok(evCands.length > 0, "证据段必须落盘 git.candidate_commit 事实");
    assert.deepEqual(
      [...new Set(evCands)],
      [s.cand],
      `results.evidence 的候选必须与 meta 同一冻结快照（A=${s.cand}），实际 ${evCands.join(",")}（B=${B}）`,
    );
    // 归档与门禁同口径：不得因为补录后 HEAD 前进就变得「有新的可交付物」。
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.archive.state, "reviewable", `补录后归档应仍为 reviewable，实际 ${b.archive.state}`);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-006 P0② 第二次 manual 不得抹掉第一次保留的自动正文", () => {
  const s = setup("p0b-manual-manual");
  try {
    // 子代理真实收尾（自动捕获正文）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: `${FULL_REPORT}\n\n子代理自动正文AUTO\n`,
      source: "subagent/end", stopReason: "completed", actor: "system:results",
    });
    // 第一次主管补录：按既有口径保留自动正文。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: "主管补录①\n", source: "manual", actor: "human:gui",
    });
    const f = attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt);
    assert.ok(readFileSync(f, "utf8").includes("子代理自动正文AUTO"), "前置：第一次 manual 已保留自动正文");
    // 第二次主管补录：**不得**把第一次保留下来的自动正文抹掉。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: "主管补录②\n", source: "manual", actor: "human:gui",
    });
    const txt = readFileSync(f, "utf8");
    assert.ok(txt.includes("子代理自动正文AUTO"), "第二次 manual 不得抹掉子代理捕获的自动正文");
    assert.ok(txt.includes("主管补录②"), "本次补录内容必须落盘（不得写了个寂寞）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * att-007（负责人 2026-12-17 第三次验收 123ba2f）
 *
 * ## 阻断① 最终动作取错档
 *
 * 缺陷：`transition(to)` 的档位此前**一律缺省 `submit_intent`**，于是
 * `POST /transition {to:'delivered'}` 走意图档 ⇒ 无交付信号时直接放行（实测：已绑定 child 的
 * 新 attempt、无收尾无结果 ⇒ 成功 `delivered`，**无需 force**）。
 *
 * 修法：档位**由 `to` 决定** —— `→ review` 是宣告可评审（意图，保持 `submit_intent`），
 * `→ delivered` 是**实际交付**（终局动作，缺省 `deliver`）。已授权特殊流程（force /
 * fast_track / `statePrep`）保留，走各自的显式声明。
 *
 * ## 阻断② 完整性双口径
 *
 * 缺陷：生命周期侧 `checkDeliveryCompleteness` 只看 6 项，而 `report_sections` /
 * `reconciliation_conflict` 只存在于归档的缺项枚举里 ⇒ 归档称 `incomplete`、
 * 生命周期称 `canEnterReview=true`，普通 `/accept` 照常交付。
 *
 * 修法：`deliver` 档**消费**归档判定（`attemptArchive` → `blockingDeliveryGaps`），
 * 交付与归档读同一份必填缺口。不新增第三套口径：缺口真源仍是 `ARCHIVE_GAPS`。
 * ========================================================================== */

/** 一次真实派发（含真实 git 仓库与基线），用于阻断①的负向对照。 */
function setupBlocked1(prefix: string) {
  const s = setup(prefix);
  // 已绑定 child（负责人实测的形态：绑定着 child、但这一轮什么都没产出）
  const doc = loadGoal(s.attFile);
  doc.meta.child_id = "child-att-007";
  doc.meta.binding_token = "tok-att-007";
  doc.meta.binding_version = 1;
  saveGoal(s.attFile, doc);
  return s;
}

test("g-693 att-007 阻断① 零收尾零结果：POST /transition{to:'delivered'} 必须被拒（与 resolveAccept 同档）", () => {
  const s = setupBlocked1("att007-deliver-zero");
  try {
    // 前置：真实派发后什么都没有 —— 无收尾、无结果、无阻塞。
    assert.equal(attemptActivityFacts(s.root, s.goal, s.attempt).turn_ended_seen, false, "前置：零收尾");
    // 先按「显式提交意图」迁 review（这一格是**有意**放行的：宣告可评审 ≠ 已经交付）。
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");

    // 负责人实测路径：直接 POST /transition {to:'delivered'}（无 force）。
    assert.throws(
      () => httpTransition(s.root, { goal: s.goal, to: "delivered" }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "最终交付动作必须过交付档：零收尾零结果不得被推成 delivered（旧实现缺省 submit_intent ⇒ 放行）",
    );
    assertNoSideEffects(s, "att-007 阻断① 零收尾 delivered", "review");

    // 同一条路径也走真实 resolveAccept（两个实际交付入口同档，不得「堵一个漏一个」）。
    assert.throws(
      () => httpAccept(s.root, { goal: s.goal }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "accept 必须与显式 transition(delivered) 同档",
    );
    assertNoSideEffects(s, "att-007 阻断① 零收尾 accept", "review");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-007 阻断① 负向对照：交付事实成立时 delivered 正常通过（门禁没被加严到误伤）", () => {
  const s = setup("att007-deliver-ok");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(attemptLifecycle(s.root, s.goal, s.attempt).canEnterReview, true, "前置：交付事实成立");
    // 真实交付：同一条入口必须放行（证明拒绝来自「事实不成立」，不是入口一律拦死）。
    httpTransition(s.root, { goal: s.goal, to: "delivered" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "delivered");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-007 阻断① 保留已授权特殊流程：force 与 statePrep 仍可交付", () => {
  const s = setupBlocked1("att007-authorized");
  try {
    // force 是负责人显式授权 —— 零收尾也必须继续可用（不能为了堵漏把已授权流程堵死）。
    const r = httpAccept(s.root, { goal: s.goal, force: true, reason: "负责人显式授权交付" });
    assert.deepEqual(r, { ok: true }, "force 路径保留");
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "delivered");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
  // statePrep（纯状态准备）同样保留，且只经既有显式出口生效。
  const s2 = setup("att007-stateprep");
  try {
    markDeliveredAsStatePrep(s2.root, s2.goal);
    assert.equal(loadGoal(findGoalFile(s2.root, s2.goal)).meta.status, "delivered", "statePrep 路径保留");
  } finally {
    rmSync(s2.ws, { recursive: true, force: true });
  }
});

test("g-693 att-007 阻断② 例①：completed 正文缺必填 result 段 ⇒ 交付与归档同结论拒绝", () => {
  const s = setup("att007-gap-sections");
  try {
    // 负责人实测形态：只有「## 风险与裁决」段，缺必填的「## 结果」。
    const text = ["## 风险与裁决", "", "需复核"].join("\n");
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    // 前置：归档确实判它缺 report_sections（这一直是对的）。
    assert.ok(
      readBlocks(s.root, s.goal, s.attempt).archive.gaps.includes("report_sections"),
      "前置：归档必须以 report_sections 记缺",
    );
    // g-693 att-008：**进 review 这一步就被拒**（旧实现到这里放行，直到 accept 才拦）。
    // 理由必须点名归档缺项 —— 「材料不成立」的判定真源仍是 attemptArchive。
    assert.throws(
      () => toolTransition(s.root, { goal: s.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError
        && /拒绝进入 review/.test((e as Error).message)
        && /report_sections/.test((e as Error).message),
      "缺必填段时进 review 就必须被拒，且理由要点名 report_sections",
    );
    // 关键：最终交付与归档给出**同一结论**（accept 同样被拒，理由同源）。
    assert.throws(
      () => httpAccept(s.root, { goal: s.goal }),
      (e: unknown) => e instanceof GraphError
        && /拒绝进入 review/.test((e as Error).message)
        && /report_sections/.test((e as Error).message),
      "缺必填段时交付必须被拒，且理由要点名 report_sections（旧实现只判正文非空 ⇒ 放行）",
    );
    assertNoSideEffects(s, "att-007 阻断② 例①", "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-007 阻断② 例②：三段中单列 candidate_commit 与采集冲突 ⇒ 交付拒绝", () => {
  const s = setup("att007-gap-conflict");
  try {
    const text = [
      "## 结果", "", "改完了。", "",
      "- candidate_commit: deadbeefdeadbeefdeadbeefdeadbeefdeadbeef", "",
      "## 验证与未验证", "", "跑了测试。", "",
      "## 风险与裁决", "", "无。",
    ].join("\n");
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    assert.ok(
      readBlocks(s.root, s.goal, s.attempt).archive.gaps.includes("reconciliation_conflict"),
      "前置：归档必须记 reconciliation_conflict",
    );
    // g-693 att-008：进 review 这一步就被拒（旧实现放到 accept 才拦）。
    assert.throws(
      () => toolTransition(s.root, { goal: s.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError
        && /拒绝进入 review/.test((e as Error).message)
        && /reconciliation_conflict/.test((e as Error).message),
      "自述与采集冲突未裁决时不得进 review，且理由要点名 reconciliation_conflict",
    );
    assert.throws(
      () => httpAccept(s.root, { goal: s.goal }),
      (e: unknown) => e instanceof GraphError
        && /拒绝进入 review/.test((e as Error).message)
        && /reconciliation_conflict/.test((e as Error).message),
      "自述与采集冲突未裁决时不得交付（旧实现生命周期侧根本看不到这个字段）",
    );
    assertNoSideEffects(s, "att-007 阻断② 例②", "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-007 阻断② 例③：候选 == 基线 ⇒ 交付拒绝（归档与交付同一结论）", () => {
  const s = setup("att007-gap-same");
  try {
    // 真实形态：这一轮收尾了、材料齐全，但**执行树上没有任何改动** —— 回滚执行树到基线，
    // 再把候选钉成基线（`candidate_commit == baseline_commit`），HEAD 也是基线。
    // 这样 `selectAttemptCandidate` 的「live HEAD 救回」路径也救不回候选，形态与负责人实测一致。
    const repoDir = join(s.ws, "repo");
    git(repoDir, ["reset", "--hard", s.base]);
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const doc = loadGoal(s.attFile);
    doc.meta.baseline_commit = s.base;
    doc.meta.candidate_commit = s.base;
    doc.meta.candidate_base_commit = s.base;
    saveGoal(s.attFile, doc);
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.ok(b.archive.gaps.includes("delivery_gaps"), `前置：归档必须记 delivery_gaps，实际 ${b.archive.gaps.join(",")}`);
    // g-693 att-008：进 review 这一步就被拒（旧实现放到 accept 才拦）。
    assert.throws(
      () => toolTransition(s.root, { goal: s.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError
        && /拒绝进入 review/.test((e as Error).message)
        && /delivery_gaps/.test((e as Error).message),
      "候选==基线时不得进 review（归档称 incomplete，交付不得放行）",
    );
    assert.throws(
      () => httpAccept(s.root, { goal: s.goal }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "候选==基线时交付必须被拒（归档称 incomplete，交付不得放行）",
    );
    assertNoSideEffects(s, "att-007 阻断② 例③", "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 att-007 阻断② 负向对照：材料齐全的交付仍然通过（同一入口，只差事实）", () => {
  const s = setup("att007-gap-ok");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    const b = readBlocks(s.root, s.goal, s.attempt);
    assert.equal(b.archive.state, "reviewable", `前置：归档判 reviewable，实际 ${b.archive.state}`);
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.deepEqual(httpAccept(s.root, { goal: s.goal }), { ok: true }, "材料齐全必须正常交付");
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "delivered");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-768：评估型交付（delivery_mode=assessment）贯通真实入口
 *
 * 缺陷：评估型目标（只交评估结论、不要求代码改动）收尾时 `candidate == baseline`，
 * 被 `candidate_binding` 缺口误挡在 review 之外。现在 `delivery_mode=assessment` 显式声明
 * 后，候选与基线相同不记该缺项；未声明/非法值仍按原口径拒绝（fail-closed）。
 * ========================================================================== */

test("g-768 评估型交付：delivery_mode=assessment + 候选==基线 ⇒ 真实入口可进 review 并交付", () => {
  const s = setup("g768-assessment", undefined, { deliveryMode: "assessment" });
  try {
    assert.equal((loadGoal(s.attFile).meta as any).delivery_mode, "assessment", "前置：attempt 记录必须落盘 delivery_mode");
    // 执行树退回基线：评估型本轮没有代码改动。
    git(join(s.ws, "repo"), ["reset", "--hard", s.base]);
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    // ① 归档不报 delivery_gaps，且生命周期 canEnterReview=true（评估型口径）。
    const v = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.ok(
      !v.gaps.some((g) => g.code === "delivery_gaps"),
      `评估型交付不得报 delivery_gaps，实际 ${v.gaps.map((g) => `${g.code}:${g.detail}`).join(",")}`,
    );
    assert.equal(v.state, "reviewable", `评估型材料齐全且收尾 ⇒ reviewable，实际 ${v.state}`);
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(life.canEnterReview, true, "评估型交付可进待审");
    assert.ok(
      life.delivery_notes.some((n) => n.includes("评估")),
      "评估型不判缺项但必须留显式 note",
    );
    // ② 真实工具入口：transition→review 放行。
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
    // ③ 真实 HTTP 入口：accept 放行并最终 delivered。
    assert.deepEqual(httpAccept(s.root, { goal: s.goal }), { ok: true });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "delivered");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-768 评估型交付负向对照：未声明 delivery_mode 时候选==基线仍拒绝（原口径逐字不变）", () => {
  const s = setup("g768-no-assessment");
  try {
    assert.equal((loadGoal(s.attFile).meta as any).delivery_mode, undefined, "未传时不落盘 delivery_mode");
    git(join(s.ws, "repo"), ["reset", "--hard", s.base]);
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "completed", actor: "system:results",
    });
    assert.throws(
      () => toolTransition(s.root, { goal: s.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "未声明评估模式时零改动仍不得进 review",
    );
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-768 评估型交付：材料不全仍拒绝（评估模式不放宽交付记录要求）", () => {
  // 缺必填「结果」段。
  const s1 = setup("g768-assessment-noreport", undefined, { deliveryMode: "assessment" });
  try {
    git(join(s1.ws, "repo"), ["reset", "--hard", s1.base]);
    writeAttemptResults(s1.root, {
      goal: s1.goal, attempt: s1.attempt,
      text: "## 验证与未验证\n\n跑了 focused。\n\n## 风险与裁决\n\n无。\n",
      source: "subagent/end", stopReason: "completed", actor: "system:results",
    });
    assert.throws(
      () => toolTransition(s1.root, { goal: s1.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError && /report_sections/.test((e as Error).message),
      "缺必填结果段时即使评估模式也必须拒绝",
    );
  } finally {
    rmSync(s1.ws, { recursive: true, force: true });
  }
  // 异常收尾（stop=error）。
  const s2 = setup("g768-assessment-error", undefined, { deliveryMode: "assessment" });
  try {
    git(join(s2.ws, "repo"), ["reset", "--hard", s2.base]);
    writeAttemptResults(s2.root, {
      goal: s2.goal, attempt: s2.attempt, text: FULL_REPORT, source: "subagent/end",
      stopReason: "error", actor: "system:results",
    });
    assert.throws(
      () => toolTransition(s2.root, { goal: s2.goal, to: "review" }),
      (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
      "异常收尾时即使评估模式也必须拒绝",
    );
  } finally {
    rmSync(s2.ws, { recursive: true, force: true });
  }
});

test("g-768 startAttempt 拒绝非法 deliveryMode；合法值持久化落盘", () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g768-invalid-mode-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g768 非法交付模式", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：非法 delivery_mode 必须拒绝 ✅已验"], "human:gui");
  transition(root, goal, "in_progress", { actor: "human:gui" });
  try {
    assert.throws(
      () => startAttempt(root, goal, {
        executor: "agent:exec", actor: "human:gui", deliveryMode: "bogus" as any,
      }),
      (e: unknown) => e instanceof GraphError && /delivery_mode 只允许/.test((e as Error).message),
      "非法 deliveryMode 必须抛错拒绝（fail-closed）",
    );
    // 非法被拒后不得留下 attempt 目录（零副作用）。
    const goalDir = dirname(findGoalFile(root, goal));
    assert.equal(loadGoal(findGoalFile(root, goal)).meta.attempts ?? null, null, "拒绝不得产生 attempt 记录");
    void goalDir;
    // 合法值：落盘并可读回。
    const att = startAttempt(root, goal, {
      executor: "agent:exec", actor: "human:gui", deliveryMode: "assessment",
    });
    const attFile = join(dirname(findGoalFile(root, goal)), "attempts", att, "attempt.md");
    assert.equal((loadGoal(attFile).meta as any).delivery_mode, "assessment");
    // 事件流也留痕。
    const ev = readEvents(root).find((e) => e.event === "attempt.started" && e.goal === goal);
    assert.equal((ev!.details as any).delivery_mode, "assessment", "attempt.started 事件必须记 delivery_mode");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});
