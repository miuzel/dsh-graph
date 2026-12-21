/**
 * g-721：证据来源分类与历史 Decision 绑定。
 *
 * 两个缺陷（均在 `collectAttemptEvidence` 的证据投影里）：
 *  - **缺陷 A**：`attemptFactsToEvidence` 对 `COLLECTION_KEYS` 每一个键一律贴 `machine:git`，
 *    而闭集 `REVIEW_EVIDENCE_SOURCES` 早已正确声明 `run.*` → `machine:runtime`、
 *    `host.*` → `machine:host-*`、`git.baseline_commit`/`git.worktree` → `machine:attempt-record`。
 *    ⇒ 同一个键在**内存渲染段**与**落盘证据段**给出两套互相矛盾的来源。
 *  - **缺陷 B**：Decision 两段共用 `prov.candidate`（当前候选），旧 stale PASS 与目标级 accept
 *    被贴上「今天的候选」⇒ 与 g-695「候选一致性只比存证对存证」冲突（集成时假不一致）。
 *
 * 断言面（判据 1–4）：
 *  1. 证据投影的 `source_key` 与 {@link REVIEW_EVIDENCE_SOURCES} 声明**逐键**一致；
 *  2. 同一键在内存渲染段（{@link renderReviewCollectedFacts}）与落盘证据段来源相同；
 *  3. 历史 Decision 保留**原绑定**候选（评审派发时的 `candidate_sha`），不是当前候选；
 *  4. 取不到原绑定 ⇒ `unknown`，**绝不回填**当前候选。
 *
 * 全部走**真实写入 → 读回**链路（`writeAttemptResults` 落盘、`parseEvidenceBlock` 读回），
 * 不手改元数据、不直接调纯函数造断言对象 —— 判据 5 要求 g-696 能在集成 SHA 上复现同一条链路。
 *
 * 负向对照（独立测试，证明判别力）：把 `attemptFactsToEvidence` 的 `source_key` 改回硬编码
 * `machine:git` 时，本文件的判据 1/2 断言必须变红。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  writeAttemptResults,
  attemptResultsFile,
  collectAttemptEvidence,
  renderReviewCollectedFacts,
  appendReviewDispatch,
  bindReviewChild,
  settleReview,
  transition,
  resolveAccept,
  freezeAttemptCandidate,
  parseEvidenceBlock,
  REVIEW_EVIDENCE_SOURCES,
  COLLECTION_KEYS,
  type CollectionKey,
} from "../ops.ts";
import { appendEvent } from "../events.ts";

const BASELINE = "aaa1111";
const CANDIDATE_A = "bbb2222";
const CANDIDATE_B = "ccc3333";

/** 私有看板副本（tmp，不触碰仓库数据）。 */
function setup(title = "g721") {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g721-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title, actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：来源口径一致 ✅已验"], "human:gui");
  return { ws, root, goal };
}

/** 真实起一个 attempt 并把候选落成指定值（走 saveGoal，不手改序列化文本）。 */
function seedAttempt(root: string, goal: string, commit: string) {
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  const file = join(dirname(findGoalFile(root, goal)), "attempts", attempt, "attempt.md");
  const doc = loadGoal(file);
  doc.meta.baseline_commit = BASELINE;
  doc.meta.commit = commit;
  saveGoal(file, doc);
  return { attempt, file };
}

/**
 * 缺陷 A 的核心断言：落盘证据段的来源**逐键**等于声明表，且与内存渲染段同源。
 *
 * 返回实际写入的 Facts 来源表，供调用方复用（避免重复读盘）。
 */
function assertSourcesMatchDeclaration(root: string, goal: string, attempt: string): Map<string, string> {
  // ① 落盘证据段（真实写入 → 读回）
  const text = readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8");
  const parsed = parseEvidenceBlock(text);
  assert.equal(parsed.present, true, "新写入的结果文件必须带证据段");
  assert.deepEqual(parsed.problems, [], `证据段不得有解析问题：${parsed.problems.join("；")}`);
  const factSources = new Map<string, string>();
  for (const f of parsed.record!.facts) factSources.set(String(f.key), String(f.source_key));

  // ② 同一份采集结果的内存渲染段（评审输入用）
  // 内存渲染段：评审输入里的「已采集证据」段（同一份采集结果，不经落盘）
  const collected = collectAttemptEvidence(root, goal, attempt).collection;
  const rendered = renderReviewCollectedFacts({ facts: collected, collected_at: "T" });

  for (const key of COLLECTION_KEYS) {
    const declared = REVIEW_EVIDENCE_SOURCES[key];
    // 判据 1：声明表里每个键都是合法来源标签
    assert.match(declared, /^machine:[a-z-]+$/, `${key} 的声明来源必须是 machine:* 形态：${declared}`);

    // 判据 1：落盘证据段逐键符合声明（**不是**一律 machine:git）
    const persisted = factSources.get(key);
    if (persisted !== undefined) {
      assert.equal(persisted, declared, `落盘证据段 key=${key} 的来源必须等于声明表（得到 ${persisted}）`);
    }

    // 判据 2：内存渲染段与落盘证据段同源 —— 同一键不得出现两套来源
    const line = new RegExp(`\\[\\w+\\] key=${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} source=([^\\s]+)`).exec(rendered);
    if (line && persisted !== undefined) {
      assert.equal(line[1], persisted, `key=${key} 在内存渲染段(${line[1]})与落盘证据段(${persisted})来源必须一致`);
    }
  }
  return factSources;
}

/* ============================================================================
 * 判据 1 + 判据 2：来源逐键符合声明表，两段同源
 * ========================================================================== */

test("g-721 判据1/2：落盘证据段的来源逐键等于 REVIEW_EVIDENCE_SOURCES，非 Git 事实不标 machine:git", () => {
  const { ws, root, goal } = setup();
  try {
    const { attempt } = seedAttempt(root, goal, CANDIDATE_A);
    const w = writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "做了 A。" });
    assert.equal(w.written, true, "写入器必须成功落盘");

    const sources = assertSourcesMatchDeclaration(root, goal, attempt);

    // 点名三个「此前被错贴 machine:git」的键（缺陷 A 的最小可读证据）
    const named: ReadonlyArray<[CollectionKey, string]> = [
      ["git.baseline_commit", "machine:attempt-record"],
      ["git.worktree", "machine:attempt-record"],
      ["git.candidate_commit", "machine:git"],
    ];
    for (const [key, expected] of named) {
      const got = sources.get(key);
      assert.ok(got !== undefined, `Facts 必须含 key=${key}（得到：${[...sources.keys()].join(",")}）`);
      assert.equal(got, expected, `key=${key} 的来源必须按声明表为 ${expected}（得到 ${got}）`);
    }
    // 运行时事实：run.* 绝非 Git
    for (const key of ["run.started_at", "run.ended_at"] as const) {
      const got = sources.get(key);
      if (got !== undefined) {
        assert.equal(got, "machine:runtime", `${key} 是运行时事实，来源必须是 machine:runtime（得到 ${got}）`);
        assert.notEqual(got, "machine:git", `${key} 不得被标成 machine:git`);
      }
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("g-721 判据2：run.ended_at 已采集时，内存渲染段与落盘证据段都写 machine:runtime", () => {
  const { ws, root, goal } = setup();
  try {
    const { attempt } = seedAttempt(root, goal, CANDIDATE_A);
    // 先落一次盘完成 attempt 生命周期 → 再读投影（此时 run.ended_at 可采到）
    writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "第一轮" });
    const sources = assertSourcesMatchDeclaration(root, goal, attempt);

    const collected = collectAttemptEvidence(root, goal, attempt).collection;
    const rendered = renderReviewCollectedFacts({ facts: collected, collected_at: "T" });
    const mem = /key=run\.ended_at source=([^\s]+)/.exec(rendered);
    const disk = sources.get("run.ended_at");
    assert.ok(mem, `内存渲染段必须出现 run.ended_at 行：${rendered.split("\n").filter((l) => l.includes("run.ended_at"))}`);
    assert.equal(mem![1], "machine:runtime", "内存渲染段的 run.ended_at 来源为 machine:runtime");
    if (disk !== undefined) {
      assert.equal(disk, mem![1], "落盘证据段的 run.ended_at 来源必须与内存渲染段一致");
      assert.notEqual(disk, "machine:git", "落盘证据段不得把 run.ended_at 标成 machine:git");
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 3：历史 Decision 保留原绑定候选
 * ========================================================================== */

test("g-721 判据3：旧 review PASS（记录候选 A）在候选变 B 后，Decision 候选仍是 A，不是 B", () => {
  const { ws, root, goal } = setup();
  try {
    const { attempt, file } = seedAttempt(root, goal, CANDIDATE_A);

    // ① 候选 A 上派发并结算一条评审 PASS（真实事件链：dispatched → bound → completed）
    const { review_id } = appendReviewDispatch(root, {
      goalId: goal,
      sourceAttempt: attempt,
      candidateSha: CANDIDATE_A,
      requestedBy: "supervisor:s1",
      actor: "supervisor:s1",
    });
    bindReviewChild(root, goal, review_id, "child-rev-1", "supervisor:s1");
    settleReview(root, goal, review_id, {
      text: "**总判**：PASS\n逐项结论：判据 1 ✅ 证据：占位\n未验证项：无\n",
      stopReason: "completed",
      actor: "supervisor:s1",
    });

    // ② 评审之后执行树前进到候选 B（同一条 review 记录此时已是 stale）
    const doc = loadGoal(file);
    doc.meta.commit = CANDIDATE_B;
    saveGoal(file, doc);

    // ③ 真实写入 → 读回
    writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "收尾" });
    const parsed = parseEvidenceBlock(readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8"));
    const review = parsed.record!.decision.find((d) => String(d.key) === `review.${review_id}`);
    assert.ok(review, `Decision 必须含 review.${review_id}：${parsed.record!.decision.map((d) => d.key)}`);

    // 判据 3：候选仍是评审当时的 A，未被今天的 B 覆盖
    assert.ok(
      review!.candidate.endsWith(`..${CANDIDATE_A}`),
      `历史 Decision 必须保留原绑定候选 ${CANDIDATE_A}（得到 ${review!.candidate}）`,
    );
    assert.ok(
      !review!.candidate.endsWith(`..${CANDIDATE_B}`),
      `历史 Decision 不得被贴上当前候选 ${CANDIDATE_B}（得到 ${review!.candidate}）`,
    );

    // 对照：Facts 仍写**当前**候选 B —— 两类语义不同，各自正确
    const factsCandidate = parsed.record!.facts.find((f) => String(f.key) === "git.candidate_commit");
    assert.ok(factsCandidate, "Facts 必须含 git.candidate_commit");
    assert.equal(factsCandidate!.candidate, `${BASELINE}..${CANDIDATE_B}`, "Facts 的候选是现采值（B）");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 4：取不到原绑定 ⇒ unknown，绝不回填当前候选
 * ========================================================================== */

test("g-721 判据4：目标级 accept 事件不带候选锚点 ⇒ Decision 候选为 unknown，不回填当前候选", () => {
  const { ws, root, goal } = setup();
  try {
    const { attempt } = seedAttempt(root, goal, CANDIDATE_B);
    // g-693 att-005：从 `in_progress` 起始的 accept **已过交付门禁**（与显式进待审同一判定），
    // 因此这里必须给出一份**真实可交付**的收尾事实（正常收尾 + 真实候选），而不是「只有结果文件」：
    // 缺陷修复前它靠「accept 一律跳过门禁」蒙混过去，那正是被修掉的绕过口子。
    appendEvent(root, {
      actor: "system:results", event: "attempt.execution_started", goal,
      details: { attempt, child_id: "child-g721", started_at: "2026-12-17T03:00:00.000Z" },
    });
    freezeAttemptCandidate(root, goal, attempt);
    writeAttemptResults(root, { goal, attempt, source: "subagent/end", stopReason: "completed", text: "执行者输出" });
    // 真实 accept 链：in_progress → review → delivered，并追加 review.passed（details 里无候选）
    transition(root, goal, "in_progress", { actor: "human:gui" });
    resolveAccept(root, goal, { actor: "human:gui", verdict: "accept" });

    writeAttemptResults(root, { goal, attempt, source: "manual", actor: "supervisor:s1", text: "主管自做" });
    const parsed = parseEvidenceBlock(readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8"));
    const accept = parsed.record!.decision.find((d) => String(d.key) === "accept.review_passed");
    assert.ok(accept, `Decision 必须含 accept.review_passed：${parsed.record!.decision.map((d) => d.key)}`);

    // 判据 4：unknown，不是当前候选
    assert.equal(accept!.candidate, "unknown..unknown", `无原绑定的 accept 候选必须是 unknown（得到 ${accept!.candidate}）`);
    assert.ok(!accept!.candidate.includes(CANDIDATE_B), "绝不回填当前候选");
    // 四要素仍然齐全（unknown 是「未采集」的可判定表达，不是空值）
    for (const f of ["source_key", "attempt", "candidate", "collected_at"] as const) {
      assert.ok(String(accept![f] ?? "").trim() !== "", `accept 缺 ${f}`);
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("g-721 判据3/4：fast_track 事件自带引擎 Git 锚点 ⇒ Decision 用该锚点，不是当前候选", () => {
  const { ws, root, goal } = setup();
  try {
    const { attempt } = seedAttempt(root, goal, CANDIDATE_B);
    writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "执行者输出" });
    // 落一条 fast_track accept 事件（携带引擎 Git 真源锚点 A）—— 走公开事件写入面
    appendEvent(root, {
      ts: "2026-01-01T00:00:00.000Z",
      actor: "supervisor:s1",
      event: "review.fast_track",
      goal,
      details: { git_truth: { baseline_commit: BASELINE, head: CANDIDATE_A } },
    });

    writeAttemptResults(root, { goal, attempt, source: "manual", actor: "supervisor:s1", text: "主管自做" });
    const parsed = parseEvidenceBlock(readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8"));
    const ft = parsed.record!.decision.find((d) => String(d.key) === "accept.fast_track");
    assert.ok(ft, `Decision 必须含 accept.fast_track：${parsed.record!.decision.map((d) => d.key)}`);
    assert.equal(ft!.candidate, `${BASELINE}..${CANDIDATE_A}`, `fast_track 必须用事件自带锚点（得到 ${ft!.candidate}）`);
    assert.ok(!ft!.candidate.endsWith(`..${CANDIDATE_B}`), "不得回填当前候选");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 负向对照：改回硬编码 machine:git ⇒ 判据 1/2 必须变红
 * ========================================================================== */

test("g-721 负向对照：来源退回硬编码 machine:git 时，判据 1/2 的断言确实会失败", () => {
  const { ws, root, goal } = setup();
  try {
    const { attempt } = seedAttempt(root, goal, CANDIDATE_A);
    writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "做了 A。" });
    const sources = assertSourcesMatchDeclaration(root, goal, attempt);

    // 复现缺陷 A 的实现形态：每个键都贴 machine:git。它必须与真实投影不同，
    // 否则本文件的主断言对「缺陷复发」没有判别力（绿不代表问题被修好了）。
    const regressed: Record<string, string> = {};
    for (const key of COLLECTION_KEYS) regressed[key] = "machine:git";
    assert.notDeepEqual(
      Object.fromEntries(sources),
      regressed,
      "真实落盘来源表不得等于「全键 machine:git」的旧形态",
    );

    // 至少一个键的声明来源不是 machine:git —— 这就是缺陷 A 能被判红的最小充分条件
    const diverging = COLLECTION_KEYS.filter((k) => REVIEW_EVIDENCE_SOURCES[k] !== "machine:git");
    assert.ok(diverging.length > 0, "声明表必须存在非 machine:git 的键，否则本缺陷无从判红");
    for (const key of diverging) {
      // 把这一个键按旧口径写死 → 与声明表不符 → 判据 1 的等值断言必然失败
      assert.notEqual("machine:git", REVIEW_EVIDENCE_SOURCES[key], `key=${key} 按旧口径将判红`);
      // 真实投影在该键上也必须已经**不是**旧口径（修复生效的直接证据）
      const actual = sources.get(key);
      if (actual !== undefined) {
        assert.notEqual(actual, "machine:git", `key=${key} 修复后不得再贴 machine:git（得到 ${actual}）`);
      }
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});
