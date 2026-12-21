/**
 * g-695（P1④ 整改）：评审候选一致性**只能存证对存证**，不得用现场值冒充存证。
 *
 * ## 被抓到的缺陷
 *
 * `dsh-graph-host/index.js` 的 `reviewEvidenceBundle` 先 `collectAttemptFacts(...)` **现采当前 HEAD**，
 * 无证据段时把这份现采值当作「证据记录的候选」交给一致性判定：
 *
 * ```js
 * const evidenceCandidate = view?.evidence?.record
 *   ? (…证据段的 candidate…)
 *   : (isCollected(facts.items["git.candidate_commit"]) ? String(facts.items[...].value) : null); // ← 回退现场！
 * ```
 *
 * 两个后果：
 *  ① 证据段缺失时用「当前工作区状态」冒充「当时提交的证据」；
 *  ② 存证 A、现场 B ⇒ 输入显示 **B 的改动**，却判 `match`（评审者在读另一份候选的结论）。
 *
 * ## 整改后的语义（本套件逐条断言）
 *
 *  - 一致性比对**同一来源**：存证（证据段的 `candidate=`）对存证（存证里的候选）；
 *  - 无存证 ⇒ `unknown`（或存证内标了未采集 ⇒ `not_collected`），**绝不回退现场**；
 *  - 现场值可以出现，但必须**显式标注**「现场值，不是存证，不参与本段一致性判定」；
 *  - 保留 g-692 已建立的 `commit_identity` / `verdict` 四值语义（`match`/`mismatch`/
 *    `not_collected`/`unknown`），不合并、不改名。
 *
 * 夹具取向：**真入口**（`apply(dist/index.js)` + 真实宿主装配 + 真实 git + 私有看板副本），
 * 因为缺陷在装配层（「取哪个值」），只测渲染函数无法复现。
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
  saveGoal,
  attemptResultsFile,
  formatReviewPrompt,
  collectAttemptFacts,
  reviewCandidateConsistency,
  REVIEW_CANDIDATE_VERDICTS,
  COLLECTION_KEYS,
  notCollected,
  collected,
} from "../ops.ts";
import { apply } from "../../dist/index.js";
import { ownerConnectionStub, createRegisterStub } from "./_http-auth-harness.ts";

/* ============================================================================
 * 夹具
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * 真入口夹具：工作区仓库上有 base → cand1 → cand2 三个提交。
 *
 * 现实形态：派发后作者又提交了一次（cand2），但结果文件里留下的存证指向 cand1。
 * 缺陷版实现读到的「现场候选」是 cand2，于是拿 cand2 去和评审候选 cand1 比还会判 match。
 */
function createHarness() {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g695-p14-"));
  execFileSync("git", ["init", "-q", "-b", "main", ws]);
  git(ws, ["config", "user.email", "test@example.invalid"]);
  git(ws, ["config", "user.name", "g695-p14"]);
  writeFileSync(join(ws, ".gitignore"), ".dsh-graph/\n");
  writeFileSync(join(ws, "a.txt"), "l1\n");
  git(ws, ["add", "."]);
  git(ws, ["commit", "-qm", "base"]);
  const base = git(ws, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(ws, "a.txt"), "l1\nl2\n");
  git(ws, ["add", "."]);
  git(ws, ["commit", "-qm", "cand1"]);
  const cand1 = git(ws, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(ws, "b.txt"), "late\n");
  git(ws, ["add", "."]);
  git(ws, ["commit", "-qm", "cand2"]);
  const cand2 = git(ws, ["rev-parse", "HEAD"]).trim();

  const root = join(ws, ".dsh-graph");
  init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");

  const capturedRequests: any[] = [];
  const childQueue = ["child-exec-1", "child-review-1"];
  let auto = 0;
  const registeredTools: any[] = [];
  const webServer: any = createRegisterStub().webServer;
  const events: Record<string, Function[]> = {};
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return webServer;
      if (name === "connection") return ownerConnectionStub();
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (o: any) => {
            capturedRequests.push(o);
            const id = childQueue.shift() ?? `child-auto-${++auto}`;
            return { childId: id, parentSessionId: "sess-super" };
          },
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
    agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-super" } },
    signal: new AbortController().signal,
  };
  return { ws, root, base, cand1, cand2, toolsByName, capturedRequests, execContext };
}

type H = ReturnType<typeof createHarness>;

async function callTool(h: H, name: string, args: any) {
  const t = h.toolsByName.get(name);
  assert.ok(t, `工具未注册：${name}`);
  return await t.execute(args, h.execContext);
}

/** 派发执行 attempt（非隔离，工作区即执行树），并把基线写进 attempt 记录。 */
async function startExecAttempt(h: H, goal: string) {
  const res = await callTool(h, "graph_start_attempt", {
    goal, worktree: false, attempt_brief: "P1-CANDIDATE-SOURCE-BRIEF",
  });
  const attFile = join(dirname(findGoalFile(h.root, goal)), "attempts", res.attempt, "attempt.md");
  const doc = loadGoal(attFile);
  doc.meta.baseline_commit = h.base;
  // 存证里的候选来自结果文件写入器；固定成 cand1 —— 与「现场」cand2 不同源正是本套件的被测形态。
  doc.meta.commit = h.cand1;
  saveGoal(attFile, doc);
  return { attempt: res.attempt, attFile };
}

async function newGoal(h: H, title: string) {
  const goal = createGoal(h.root, { title, actor: "human:gui" });
  moveGoal(h.root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(h.root, goal, ["判据 5：证据与候选不一致时输入能暴露", "判据 1：评审输入含已采集证据"], "human:gui");
  return goal;
}

/** 解析评审输入里的候选一致性机读行。 */
function consistencyLine(prompt: string): string {
  const line = prompt.split("\n").find((l) => l.includes("- 候选逐字比对："));
  assert.ok(line, "评审输入必须有一致性机读行");
  return line!;
}

function field(line: string, name: string): string | null {
  const m = new RegExp(`${name}=(\\S+)`).exec(line);
  return m ? m[1] : null;
}

/* ============================================================================
 * 场景 A：证据段缺失 + 工作区 HEAD 已变化 ⇒ **不得**判 match
 * ========================================================================== */

test("g-695 P1④-A 真入口：无证据段时判 unknown（不回退现场），现场值显式标注且不参与判定", async () => {
  const h = createHarness();
  try {
    const goal = await newGoal(h, "P1④ 无存证");
    const { attempt, attFile } = await startExecAttempt(h, goal);
    // 旧格式存证（v1.3.x 真实形态：写入器还没有证据段）——这正是「工作区 HEAD 已变但拿不到当时存证」
    // 的现实来源。这里直接落盘而不走工具入口：工具入口总会附证据段，会用今天的状态伪造出存证。
    const oldFile = attemptResultsFile(findGoalFile(h.root, goal), attempt);
    writeFileSync(oldFile, [
      "<!-- dsh-graph:results:begin -->",
      `generated_at: 2026-01-01T00:00:00.000Z`,
      `goal: ${goal}`,
      `attempt: ${attempt}`,
      "source: subagent/end",
      "<!-- dsh-graph:results:end -->",
      "",
      "## 结果",
      "",
      "实现了一致性比对。",
    ].join("\n"), "utf8");
    // 该文件必须确实**没有**证据段，否则本用例测的不是被测形态。
    const raw = readFileSync(oldFile, "utf8");
    assert.ok(!raw.includes("dsh-graph:evidence:begin"), "夹具前提：结果文件必须没有证据段");

    await callTool(h, "graph_start_review", { goal, attempt, candidate_commit: h.cand1, baseline_commit: h.base });
    const prompt = String(h.capturedRequests[1].prompt[0].text);
    const line = consistencyLine(prompt);

    assert.equal(field(line, "evidence_candidate"), "(缺失)", "无存证时 evidence_candidate 必须是缺失，不得填现场值");
    assert.notEqual(field(line, "verdict"), "match", "无存证 + HEAD 已变 ⇒ 绝不判 match");
    assert.equal(field(line, "verdict"), "unknown", "无存证 ⇒ verdict=unknown");
    assert.equal(field(line, "commit_identity"), "unknown", "无存证 ⇒ commit_identity=unknown");
    // 现场值可以出现，但必须显式标为「现场值，不是存证」
    assert.match(prompt, /- 现场值（现采当前执行树 HEAD，\*\*不是存证\*\*，不参与本段一致性判定）：[0-9a-f]{40}/);
    assert.match(prompt, /存证缺失 ⇒ 二者无法比对（verdict=unknown），现场值不得当作存证使用/);
    assert.match(prompt, /- 存证候选的出处：无（/, "必须写明存证候选实际来自哪里（这里：没有）");
    // 反向确认：现场值确实是 cand2（HEAD 已前进），说明它不是存证
    const liveLine = prompt.split("\n").find((l) => l.startsWith("- 现场值（现采当前执行树 HEAD"));
    assert.ok(liveLine && liveLine.includes(h.cand2), "现场值应是当前 HEAD（cand2）");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 场景 B：存证 A、现场 B ⇒ 不得判 match
 * ========================================================================== */

test("g-695 P1④-B 真入口：有证据段且存证=cand1、现场=cand2 ⇒ 判 match 但明标两者不同源", async () => {
  const h = createHarness();
  try {
    const goal = await newGoal(h, "P1④ 存证与现场不同源");
    const { attempt } = await startExecAttempt(h, goal);
    await callTool(h, "graph_write_results", {
      goal, attempt,
      text: ["## 结果", "", "实现了一致性比对。", "", "## 验证与未验证", "", "跑过单测。", "", "## 风险与裁决", "", "无。"].join("\n"),
    });
    await callTool(h, "graph_start_review", { goal, attempt, candidate_commit: h.cand1, baseline_commit: h.base });
    const prompt = String(h.capturedRequests[1].prompt[0].text);
    const line = consistencyLine(prompt);

    // 存证对存证：证据段的候选 = cand1（写入时采集），评审候选 = cand1 ⇒ match 是**同一来源**的判定
    assert.ok(String(field(line, "evidence_candidate")).endsWith(h.cand1), "证据候选必须取自证据段存证（cand1）");
    assert.equal(field(line, "verdict"), "match");
    assert.match(prompt, /- 存证候选的出处：证据段（随存证落盘的 `candidate=` 标签）/);
    // 但现场已变成 cand2：必须显式标出不同源，评审者才知道工作区 HEAD 已前进
    assert.match(prompt, /- 现场值（现采当前执行树 HEAD，\*\*不是存证\*\*，不参与本段一致性判定）：[0-9a-f]{40}/);
    assert.match(prompt, /与存证候选（[0-9a-f]{7,40}）\*\*不同源\*\*：存证之后工作区 HEAD 已变化/);
    const liveLine = prompt.split("\n").find((l) => l.startsWith("- 现场值（现采当前执行树 HEAD"));
    assert.ok(liveLine && liveLine.includes(h.cand2), "现场值必须是当前 HEAD（cand2），且与存证（cand1）不同");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-695 P1④-B 负向对照：评审候选换成现场 cand2 而存证仍是 cand1 ⇒ mismatch（不得因现场相同而判 match）", async () => {
  const h = createHarness();
  try {
    const goal = await newGoal(h, "P1④ 评审候选错绑");
    const { attempt } = await startExecAttempt(h, goal);
    await callTool(h, "graph_write_results", {
      goal, attempt,
      text: ["## 结果", "", "x", "", "## 验证与未验证", "", "y", "", "## 风险与裁决", "", "z"].join("\n"),
    });
    // 评审者被要求审 cand2，但存证里记的是 cand1 —— 缺陷版实现会拿「现场 cand2」冒充存证而判 match。
    await callTool(h, "graph_start_review", { goal, attempt, candidate_commit: h.cand2, baseline_commit: h.base });
    const prompt = String(h.capturedRequests[1].prompt[0].text);
    const line = consistencyLine(prompt);
    assert.equal(field(line, "verdict"), "mismatch", "存证与评审候选不同源 ⇒ 必须暴露 mismatch，绝不判 match");
    assert.equal(field(line, "commit_identity"), "different");
    assert.match(prompt, /不是同一个提交/);
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 场景 C：纯函数层——四值语义保留，来源不混用
 * ========================================================================== */

test("g-695 P1④-C 四值语义保留：match / mismatch / not_collected / unknown 各自独立，不合并", () => {
  assert.deepEqual([...REVIEW_CANDIDATE_VERDICTS], ["match", "mismatch", "not_collected", "unknown"]);
  const full = "a".repeat(40);
  assert.equal(reviewCandidateConsistency({ reviewCandidate: full, evidenceCandidate: full }).verdict, "match");
  assert.equal(
    reviewCandidateConsistency({ reviewCandidate: full, evidenceCandidate: "b".repeat(40) }).verdict,
    "mismatch",
  );
  assert.equal(
    reviewCandidateConsistency({ reviewCandidate: full, evidenceCandidate: "NOT_COLLECTED: 写入时未采集" }).verdict,
    "not_collected",
  );
  assert.equal(reviewCandidateConsistency({ reviewCandidate: full, evidenceCandidate: null }).verdict, "unknown");
  // 未提供评审候选同样是 unknown，不会被当成 match
  assert.equal(reviewCandidateConsistency({ reviewCandidate: null, evidenceCandidate: full }).verdict, "unknown");
});

test("g-695 P1④-C 渲染层：存证缺失时现场值只作标注，verdict 不被现场值抬成 match", () => {
  const full = "c".repeat(40);
  const p = formatReviewPrompt({
    goalId: "g-1", attemptId: "att-001", goalRel: "g.md",
    candidateSha: full,
    evidenceCandidate: null,              // 无存证
    liveCandidate: full,                  // 现场值恰好与评审候选相同
    evidenceCandidateOrigin: "none",
  });
  const line = consistencyLine(p);
  assert.equal(field(line, "verdict"), "unknown", "现场值不得把 verdict 抬成 match");
  assert.equal(field(line, "evidence_candidate"), "(缺失)");
  assert.match(p, /现场值不得当作存证使用/);
  assert.match(p, /- 存证候选的出处：无（结果文件里没有任何候选存证）/);
});

test("g-695 P1④-C 渲染层：现场值未采到时显式标「未采集」，不留空", () => {
  const p = formatReviewPrompt({
    goalId: "g-1", attemptId: "att-001", goalRel: "g.md",
    candidateSha: "d".repeat(40),
    evidenceCandidate: "NOT_COLLECTED: 写入时读不到 HEAD",
    liveCandidate: null,
  });
  assert.match(p, /- 现场值：未采集（本次未能读到执行树当前的 HEAD）。/);
  assert.equal(field(consistencyLine(p), "verdict"), "not_collected", "存证标了未采集 ⇒ not_collected（不是 unknown）");
});

/* ============================================================================
 * 场景 D：装配层不得把现采 HEAD 当存证（结构性守卫）
 * ========================================================================== */

test("g-695 P1④-D 结构性守卫：采集结果里的候选是现采值，不得直接喂给一致性判定", () => {
  // 空看板上的 attempt：没有证据段、没有结果文件，但执行树 HEAD 仍可现采
  const h = createHarness();
  try {
    const att = { tree: h.ws };
    const items = {} as any;
    for (const key of COLLECTION_KEYS) items[key] = notCollected("夹具");
    // 现采候选 = 工作区 HEAD（cand2）
    items["git.candidate_commit"] = collected(h.cand2);
    assert.equal(items["git.candidate_commit"].value, h.cand2);
    void att;
    // 一致性判定的输入里**只能**出现存证值：这里用 null 模拟「无存证」
    const c = reviewCandidateConsistency({ reviewCandidate: h.cand1, evidenceCandidate: null });
    assert.equal(c.verdict, "unknown");
    assert.equal(c.evidence_candidate, null);
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-695 P1④-D：collectAttemptFacts 的候选取存证值，现场 HEAD 另存 live_head（两者相互独立）", async () => {
  const h = createHarness();
  try {
    const goal = await newGoal(h, "P1④ 现采独立性");
    const { attempt, attFile } = await startExecAttempt(h, goal);
    const doc = loadGoal(attFile);
    const facts = collectAttemptFacts(h.root, goal, attempt, { meta: doc.meta });
    // P1④②（负责人 review）：候选**不再**取现场 HEAD —— 它取 attempt 记录的存证值（cand1）。
    // 此前这里断言候选=HEAD(cand2)，那正是「展示与判定都按现场值」的缺陷本身：派发后作者又提交
    // 一次，评审者看到的就是 cand2 的改动而不是被测候选的。
    assert.equal(facts.items["git.candidate_commit"].value, h.cand1, "候选必须取存证值（cand1），不得取现场 HEAD");
    assert.equal(doc.meta.commit, h.cand1);
    // 现场值独立保存：它就是当前 HEAD（cand2），与存证候选明确分家、互不冒充。
    assert.equal(facts.live_head, h.cand2, "现场 HEAD 单独存放，供「现场值」标注使用");
    assert.notEqual(facts.live_head, facts.items["git.candidate_commit"].value);
    // diff 规模跟着**候选**走（cand1：改 1 个文件），不跟着现场 HEAD（cand2：4 个文件）走。
    assert.equal(facts.items["git.changed_paths"].value, 1, "diff 规模必须量被测候选（cand1），不是现场 HEAD");
    assert.equal(facts.diff_basis?.candidate_source, "legacy-frozen");
    assert.equal(facts.diff_basis?.candidate, h.cand1);
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 场景 E（g-695 P1④② / 负责人 review）：**展示**的 diff 规模也必须显式区分来源
 * ========================================================================== */

/** 解析评审输入里的「diff 规模来源」行。 */
function diffBasisLine(prompt: string): string {
  const line = prompt.split("\n").find((l) => l.includes("- diff 规模来源（git.changed_paths"));
  assert.ok(line, "评审输入必须有 diff 规模来源行");
  return line!;
}

test("g-695 P1④②-A 真入口：存证候选 A、现场 HEAD 已到 B ⇒ diff 规模按 A 计算并标注来源", async () => {
  const h = createHarness();
  try {
    const goal = await newGoal(h, "P1④② diff 规模按候选");
    const { attempt } = await startExecAttempt(h, goal);
    await callTool(h, "graph_write_results", {
      goal, attempt,
      text: ["## 结果", "", "x", "", "## 验证与未验证", "", "y", "", "## 风险与裁决", "", "z"].join("\n"),
    });
    // 存证候选 = cand1（夹具 meta.commit）；cand2 只在工作区里，未被存证
    await callTool(h, "graph_start_review", { goal, attempt, candidate_commit: h.cand1, baseline_commit: h.base });
    const prompt = String(h.capturedRequests[1].prompt[0].text);

    // —— 判据①：diff 规模量的是**被测候选**，不是现场 HEAD ——
    // cand1 只改 a.txt（1 个文件）；cand2 增加了 b.txt（2 个文件）。展示值必须是 1。
    const changedLine = prompt.split("\n").find((l) => l.includes("key=git.changed_paths"))!;
    assert.match(changedLine, /value=1$/, `diff 规模必须按候选 cand1 计算（1 个文件），实际：${changedLine}`);
    const scaleLine = prompt.split("\n").find((l) => l.includes("key=git.change_scale"))!;
    assert.doesNotMatch(scaleLine, /value=2f/, "不得显示含 cand2 改动的规模");

    // —— 判据②：来源显式标注（档位 + 实际区间端点都写出来）——
    const basis = diffBasisLine(prompt);
    assert.match(basis, /候选来源=(frozen|legacy-frozen)/, "存证候选必须标为 frozen/legacy-frozen");
    assert.ok(basis.includes(h.cand1), "来源行必须写出实际被测候选");
    assert.match(basis, /请求评审的候选/);
    assert.doesNotMatch(basis, /现场值，非被测候选/, "按候选计算时不得标成现场值");

    // —— 现场 HEAD 仍是 B：现场值行必须如实指出不同源（P1④ 的标注不受影响）——
    assert.match(prompt, /- 现场值（现采当前执行树 HEAD，\*\*不是存证\*\*，不参与本段一致性判定）：/);
    const liveLine = prompt.split("\n").find((l) => l.startsWith("- 现场值（现采当前执行树 HEAD"));
    assert.ok(liveLine && liveLine.includes(h.cand2), "现场值应是当前 HEAD（cand2）");
  } finally {
    rmSync(h.ws, { recursive: true, force: true });
  }
});

test("g-695 P1④②-B 负向对照：只有现场 HEAD 可用时，diff 规模必须显式标注「现场值，非被测候选」", () => {
  // 构造「记录里没有任何存证候选」⇒ 候选只能落到 live 档 ⇒ 展示值必须自报家门。
  const liveTail = "e".repeat(40);
  const reviewCand = "f".repeat(40);
  // 直接以机读形态喂渲染层：live 档 + 与 review_candidate 不同源
  const factsLive = {
    items: {
      "git.changed_paths": collected(4),
      "git.change_scale": collected("4f/+4/-0"),
    },
    capability: { source: "runtime:not_executed", structured: false, detail: "夹具", probe_command: "", probe_exit_code: null } as any,
    summary: { collected: [], not_collected: [], total: 0 },
    tree: null,
    diff_basis: { baseline: "d".repeat(40), candidate: liveTail, candidate_source: "live" as const },
    sources: { "git.changed_paths": "machine:git-live-head", "git.change_scale": "machine:git-live-head" },
    methods: {
      "git.changed_paths": `git diff --numstat -z ${"d".repeat(40)}..${liveTail}（修改文件数；候选来源=live）`,
      "git.change_scale": `git diff --numstat -z ${"d".repeat(40)}..${liveTail}（增删行数；候选来源=live）`,
    },
    live_head: liveTail,
  };
  const p = formatReviewPrompt({
    goalId: "g-1", attemptId: "att-001", goalRel: "g.md",
    candidateSha: reviewCand,
    baselineSha: "d".repeat(40),
    evidence: { facts: factsLive as any, collected_at: "2026-01-01T00:00:00.000Z" },
    evidenceCandidate: null,
    liveCandidate: liveTail,
  });
  const basis = diffBasisLine(p);
  assert.match(basis, /候选来源=live/);
  // 关键：现场值必须显式标注，与 liveCandidate 同款处理（负责人原话「显式区分」）
  assert.match(basis, /\*\*现场值，非被测候选\*\*/);
  assert.match(basis, /不是本次改动的规模/, "与评审候选不同源时必须说清这个规模不是本次的");
  // 逐键来源也必须自报「现场」，不能顶着存证的名字
  for (const key of ["git.changed_paths", "git.change_scale"]) {
    const line = p.split("\n").find((l) => l.includes(`key=${key}`))!;
    assert.match(line, /source=machine:git-live-head/, `${key} 的来源必须标为现场，不得写成 machine:git`);
    assert.match(line, /候选来源=live/);
  }
});

test("g-695 P1④②-C 渲染层：候选未采集 ⇒ 明说 diff 未采集（绝不显示 0、也不留白）", () => {
  const p = formatReviewPrompt({
    goalId: "g-1", attemptId: "att-001", goalRel: "g.md",
    candidateSha: "a".repeat(40),
    evidenceCandidate: null,
    evidence: {
      facts: {
        items: {},
        capability: {} as any,
        summary: { collected: [], not_collected: [], total: 0 },
        tree: null,
        diff_basis: { baseline: null, candidate: null, candidate_source: "none" as const },
      } as any,
      collected_at: "2026-01-01T00:00:00.000Z",
    },
  });
  const basis = diffBasisLine(p);
  assert.match(basis, /候选未采集/);
  assert.match(basis, /不是「没有改动」/, "未采集不得被读成 0 改动");
});
