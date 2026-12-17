/**
 * g-690：统一机器证据模型 —— Facts / Assessment / Decision 三类互不冒充。
 *
 * 六条判据的断言面：
 *  1. 每条证据可判定归属（kind 闭集）；不存在归属不明的证据项（未知行进 problems，不被静默吞掉）。
 *  2. **负向对照①**：智能体把「我跑过测试且通过」写进 Assessment ⇒ Facts 里不得出现对应测试条目。
 *  3. **负向对照②**：命令 exit_code=0 不得被折算成「业务判据满足」——两者分别记录、读取方能区分。
 *  4. **负向对照③**：评审 PASS 与负责人授权交付分别记录，单凭一方推不出另一方。
 *  5. 旧格式 `results-att-*.md` 仍可读取：不报错、不丢正文、`present:false`（真实旧样本正向对照）。
 *  6. review attempt 与 supervisor 自做改动产生的证据同样带四要素（来源/attempt/候选/采集时间）。
 *
 * 负向对照的方向：每个冒充用例都先构造「冒充确实发生」的输入，断言判定器**判红**；
 * 再构造一批**看起来像冒充、实则不是**的良性输入，断言**不误红**——单向的「总是红」不算判别力。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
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
  goalResults,
  goalDetail,
  writeAttemptResults,
  attemptResultsFile,
  refreshGoalResults,
  collectAttemptEvidence,
  attemptGitFacts,
  appendReviewDispatch,
  bindReviewChild,
  settleReview,
  resolveAccept,
  transition,
  // g-690 证据模型导出（与 domain/evidence.ts 同源）
  parseEvidenceBlock,
  renderEvidenceBlock,
  assessmentFactCollisions,
  criteriaVerifiedByFacts,
  exitCodeVsCriteria,
  EVIDENCE_KINDS,
  EVIDENCE_REQUIRED_FIELDS,
  EVIDENCE_BLOCK_BEGIN,
  EVIDENCE_BLOCK_END,
  type EvidenceRecord,
} from "../ops.ts";

const BASELINE = "rev-baseline-0001";
const CANDIDATE = "rev-candidate-0002";

/** 私有看板副本（tmp，不触碰仓库数据）。 */
function setup(title = "g690") {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g690-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title, actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：证据可判定归属 ✅已验"], "human:gui");
  const goalFile = findGoalFile(root, goal);
  return { ws, root, goal, goalFile, dir: dirname(goalFile) };
}

function mkAttempt(root: string, goal: string, attempt = "att-001") {
  const dir = join(dirname(findGoalFile(root, goal)), "attempts", attempt);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "attempt.md"),
    `---\n${JSON.stringify({
      id: attempt,
      goal,
      executor: "agent:exec",
      baseline_commit: BASELINE,
      commit: CANDIDATE,
      worktree: { path: "unknown-path", branch: `g-690-${attempt}` },
    })}\n---\n\n`,
  );
  return dir;
}

/** 真实走一遍写入器（会让 attempt 记录指向真实 attempt.md）。 */
function seedLiveAttempt(root: string, goal: string) {
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  const file = join(dirname(findGoalFile(root, goal)), "attempts", attempt, "attempt.md");
  const doc = loadGoal(file);
  doc.meta.baseline_commit = BASELINE;
  doc.meta.commit = CANDIDATE;
  saveGoal(file, doc);
  return attempt;
}

/** 段内的三类条目数（读取方看到的"归属明确"证据数）。 */
function counts(rec: EvidenceRecord) {
  return { facts: rec.facts.length, assessment: rec.assessment.length, decision: rec.decision.length };
}

// ============================================================================
// 判据 1：三类划分 + 归属可判定
// ============================================================================

test("g-690 判据1：证据段只有三类，每条都带 kind + 四要素，不存在归属不明的条目", () => {
  const { ws, root, goal } = setup();
  try {
    const attempt = seedLiveAttempt(root, goal);
    const w = writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "做了 A、B 两件事。" });
    assert.equal(w.written, true, "写入器必须成功落盘");
    const text = readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8");

    const parsed = parseEvidenceBlock(text);
    assert.equal(parsed.present, true, "新写入的结果文件必须带证据段");
    assert.deepEqual(parsed.problems, [], `证据段不得有解析问题：${parsed.problems.join("；")}`);
    const rec = parsed.record!;
    assert.ok(rec.facts.length >= 3, "Git 基线/候选/工作树至少三条机器事实");
    assert.equal(rec.assessment.length, 1, "智能体的那段说明进 Assessment");
    // 每条都属于闭集，且四要素齐全
    for (const item of [...rec.facts, ...rec.assessment, ...rec.decision]) {
      assert.ok((EVIDENCE_KINDS as readonly string[]).includes(item.kind), `kind 越界：${item.kind}`);
      for (const f of EVIDENCE_REQUIRED_FIELDS) {
        assert.ok(String(item[f] ?? "").trim() !== "", `证据缺四要素 ${f}：${JSON.stringify(item)}`);
      }
    }
    // 空组必须显式写 0 条（"没写"不能冒充"没有"）
    assert.match(text, /### Decision（裁决记录）\n\n- （0 条）/, "空组必须显式渲染 0 条");
    // 3 条 Git 真源 + 4 条写入器落盘事实（bytes/placeholder/truncated/source）
    // + 4 条 g-691 1.5-B 采集项（changed_paths / change_scale / run.started_at / run.ended_at）
    // + 1 条宿主退出码能力探测。测试类条目（host.test_*）此时**不出现**：能力未探测 ⇒ 未采集，
    // 而「未采集」不进 Facts 条目（判据 5 的结构性落点），由 collection.summary 承载。
    assert.deepEqual(counts(rec), { facts: 12, assessment: 1, decision: 0 });
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("g-690 判据1 负向：四要素缺失 / 未知字段必须进 problems，不得被静默吞掉", () => {
  // ① 四要素缺失（来源未写）必须报出来
  const missing = [
    EVIDENCE_BLOCK_BEGIN,
    "- [facts] attempt=att-001 candidate=a..b collected_at=T key=k value=v",
    EVIDENCE_BLOCK_END,
  ].join("\n");
  const p1 = parseEvidenceBlock(missing);
  assert.equal(p1.present, true, "有起止标记就算证据段（问题走 problems，不抛错）");
  assert.ok(p1.problems.some((x) => x.includes("缺四要素") && x.includes("source_key")), `缺四要素必须报：${p1.problems}`);

  // ② 未知**前缀**（字段串不以已知键开头）必须报出来，且已知字段仍被正确解析（不静默丢）
  const unknownLead0 = [
    EVIDENCE_BLOCK_BEGIN,
    "- [facts] weird=1 source_key=machine:git attempt=att-001 candidate=a..b collected_at=T",
    EVIDENCE_BLOCK_END,
  ].join("\n");
  const p2 = parseEvidenceBlock(unknownLead0);
  assert.ok(p2.problems.some((x) => x.includes("未知字段") && x.includes("weird")), `未知前缀必须报：${p2.problems}`);
  assert.equal(p2.record!.facts[0].source_key, "machine:git", "未知前缀不得吃掉后面的已知字段");

  // ②' 值里的 `k=v` 文字是**内容**，不得被猜成键（猜测式提升 = 归属不明）
  const valueText = [
    EVIDENCE_BLOCK_BEGIN,
    "- [facts] source_key=machine:git attempt=att-001 candidate=a..b collected_at=T key=note value=weird=1",
    EVIDENCE_BLOCK_END,
  ].join("\n");
  const p2b = parseEvidenceBlock(valueText);
  assert.deepEqual(p2b.problems, []);
  assert.equal(p2b.record!.facts[0].value, "weird=1");

  // ②'' 写入侧保证自己的数据不以 `field=` 开头（转义后往返无损）
  const tricky = legacyEvidenceRecord();
  tricky.facts[0].value = "albeit=1";
  const roundTrip = parseEvidenceBlock(renderEvidenceBlock(tricky)).record!;
  assert.equal(roundTrip.facts[0].value, "albeit=1", "含 `k=v` 的值必须往返无损");

  // ③ 未知**前缀**（不在已知键开头）同样必须报出来
  const unknownLead = [
    EVIDENCE_BLOCK_BEGIN,
    "- [facts] albeit=1 source_key=machine:git attempt=att-001 candidate=a..b collected_at=T",
    EVIDENCE_BLOCK_END,
  ].join("\n");
  const p3 = parseEvidenceBlock(unknownLead);
  assert.ok(p3.problems.some((x) => x.includes("未知字段") && x.includes("albeit")), `未知前缀必须报：${p3.problems}`);

  // ④ 多条证据逐行独立解析（模块级正则共享 lastIndex 会让第 2 条起字段被吞）
  const multi = [
    EVIDENCE_BLOCK_BEGIN,
    "- [facts] source_key=machine:git attempt=att-001 candidate=a..b collected_at=T1 key=k1 value=v1",
    "- [facts] source_key=machine:git attempt=att-001 candidate=a..b collected_at=T2 key=k2 value=v2",
    EVIDENCE_BLOCK_END,
  ].join("\n");
  const p4 = parseEvidenceBlock(multi);
  assert.deepEqual(p4.problems, []);
  assert.deepEqual(p4.record!.facts.map((f) => [f.collected_at, f.key, f.value]), [["T1", "k1", "v1"], ["T2", "k2", "v2"]]);
});

// ============================================================================
// 判据 2（负向对照①）：自述不得冒充事实
// ============================================================================

test("g-690 判据2 负向对照：把「我跑过测试且通过」写进 Assessment ⇒ Facts 里不得出现对应测试条目", () => {
  const { ws, root, goal } = setup();
  try {
    const attempt = seedLiveAttempt(root, goal);
    const claim = "我跑过 `node scripts/test-tier.mjs shakedown`，全绿，测试通过。";
    const w = writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: claim });
    assert.equal(w.written, true);
    const text = readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8");
    const rec = parseEvidenceBlock(text).record!;

    // ① 自述原文确实进了 Assessment（没丢）
    assert.equal(rec.assessment.length, 1);
    assert.match(String(rec.assessment[0].text), /shakedown/);
    // ② Facts 里**没有**任何与测试相关的条目（自述不得被提升）
    const testFacts = rec.facts.filter((f) => /test|suite|passed|shakedown|测试/i.test(`${f.key ?? ""} ${f.value ?? ""}`));
    assert.deepEqual(testFacts, [], "自述的测试结论不得出现在 Facts 里");
    // ③ 冲突判定器在「真冲突」时必须判红
    const forged: EvidenceRecord = {
      kind: "record",
      facts: [{ kind: "facts", source_key: "agent:assessment", attempt, candidate: "a..b", collected_at: "T", key: "test.suite", value: "passed", text: null }],
      assessment: [{ kind: "assessment", source_key: "agent:assessment", attempt, candidate: "a..b", collected_at: "T", key: "test.suite", value: "passed", text: claim }],
      decision: [],
    };
    assert.deepEqual(assessmentFactCollisions(forged), ["test.suite"], "同一测试条目同时出现在两类里必须判红");
    // ④ 良性输入不得误红（不同 key 的 Assessment 不与 Facts 冲突）
    const benign: EvidenceRecord = { ...forged, assessment: [{ ...forged.assessment[0], key: "risk.known" }] };
    assert.deepEqual(assessmentFactCollisions(benign), []);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

// ============================================================================
// 判据 3（负向对照②）：exit 0 ≠ 业务判据满足
// ============================================================================

test("g-690 判据3 负向对照：退出码 0 与「业务判据满足」分别记录，读取方能区分", () => {
  const base = { kind: "facts" as const, source_key: "machine:git", attempt: "att-001", candidate: "a..b", collected_at: "T", text: null };
  // 只有 exit_code=0、一条判据都没验
  const onlyGreen = (codes: string[]): EvidenceRecord => ({
    kind: "record",
    facts: codes.map((v, i) => ({ ...base, key: `command.${i}.exit_code`, value: v })),
    assessment: [],
    decision: [],
  });
  const a = exitCodeVsCriteria(onlyGreen(["0"]));
  assert.equal(a.commandOk, true, "命令确实跑成功了");
  assert.deepEqual(a.criteriaVerified, [], "但不得由此推出任何业务判据满足");

  // 判据被验证是**另一组键**；即使命令失败，判据事实仍独立存在
  const withCriteria: EvidenceRecord = {
    kind: "record",
    facts: [
      { ...base, key: "command.0.exit_code", value: "1" },
      { ...base, key: "criteria.1.verified", value: "true" },
    ],
    assessment: [],
    decision: [],
  };
  const b = exitCodeVsCriteria(withCriteria);
  assert.equal(b.commandOk, false, "退出码非 0");
  assert.deepEqual(b.criteriaVerified, [1], "判据满足与退出码是两个独立字段");
  assert.equal(criteriaVerifiedByFacts(withCriteria, 1), true);
  assert.equal(criteriaVerifiedByFacts(withCriteria, 2), false);

  // 真实链路：一次只写正文的 attempt，其 Facts 不得声称任何判据已验
  const { ws, root, goal } = setup();
  try {
    const attempt = seedLiveAttempt(root, goal);
    writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "evidence: suite=shakedown passed=99 failed=0 exit=0" });
    const rec = parseEvidenceBlock(readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8")).record!;
    assert.deepEqual(exitCodeVsCriteria(rec).criteriaVerified, [], "正文里的 exit=0 不得变成判据满足");
    assert.equal(criteriaVerifiedByFacts(rec, 1), false);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

// ============================================================================
// 判据 4（负向对照③）：评审 PASS ≠ 负责人授权交付
// ============================================================================

test("g-690 判据4 负向对照：评审 PASS 进 Decision，但「已授权交付」必须另有记录才成立", () => {
  const { ws, root, goal } = setup();
  try {
    const attempt = seedLiveAttempt(root, goal);
    const { review_id } = appendReviewDispatch(root, {
      goalId: goal, sourceAttempt: attempt, candidateSha: CANDIDATE, requestedBy: "supervisor:s1", actor: "supervisor:s1",
    });
    bindReviewChild(root, goal, review_id, "child-rev-1", "supervisor:s1");
    settleReview(root, goal, review_id, {
      text: "**总判**：PASS\n逐项结论：判据 1 ✅ 证据：占位\n未验证项：无\n",
      stopReason: "completed",
      actor: "supervisor:s1",
    });

    // 评审 PASS 之后：Decision 里有评审结论，但没有交付授权
    const beforeRec = collectAttemptEvidence(root, goal, attempt).record;
    const keysBefore = beforeRec.decision.map((d) => String(d.key));
    assert.ok(keysBefore.includes(`review.${review_id}`), `Decision 必须含评审结论：${keysBefore}`);
    assert.ok(!keysBefore.some((k) => k.startsWith("accept.")), "评审 PASS 不得自动产生交付授权记录");

    // 评审 PASS 不等于 delivered：目标仍在 in_progress/review，交付必须经 accept
    const statusBefore = String(goalDetail(root, goal).meta.status);
    assert.notEqual(statusBefore, "delivered", "评审 PASS 不得自行交付");
    transition(root, goal, "in_progress", { actor: "human:gui" });

    // 负责人经 accept 裁决 → 才出现授权记录（另一条 Decision，来源不同）
    // g-693 att-006：本用例关心的是「accept 之后留下独立授权记录」，不关心交付事实；
    // attempt 无收尾/结果 ⇒ 明确声明状态准备口径（生产入口不传，必须过交付档）。
    resolveAccept(root, goal, { actor: "human:gui", verdict: "accept", statePrep: true });
    const afterRec = collectAttemptEvidence(root, goal, attempt).record;
    const acceptItems = afterRec.decision.filter((d) => String(d.key).startsWith("accept."));
    assert.ok(acceptItems.length > 0, "accept 之后必须留下独立的授权记录");
    assert.equal(acceptItems[0].source_key, "decision:accept");
    assert.notEqual(acceptItems[0].source_key, "decision:review", "评审与授权是两个来源，不得互相冒充");
    // 两者都留在 Decision 里、各自可辨——单凭一方推不出另一方
    const reviewItems = afterRec.decision.filter((d) => String(d.key).startsWith("review."));
    assert.equal(reviewItems.length, 1);
    assert.equal(String(goalDetail(root, goal).meta.status), "delivered", "交付只由 accept 产生");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

// ============================================================================
// 判据 5：旧格式仍可读（真实旧样本正向对照）
// ============================================================================

/** 一个与看板无关的最小证据记录（样本合并用；不读写任何看板目录）。 */
function legacyEvidenceRecord() {
  const base = { attempt: "att-001", candidate: "a..b", collected_at: "2026-12-01T00:00:00.000Z" };
  return {
    kind: "record" as const,
    facts: [{ ...base, kind: "facts" as const, source_key: "machine:git", key: "git.baseline_commit", value: "a", text: null }],
    assessment: [{ ...base, kind: "assessment" as const, source_key: "agent:assessment", key: null, value: null, text: "x" }],
    decision: [],
  };
}

/**
 * **真实历史旧格式**样本：逐字取自本项目看板里由基线版本写入、本功能之前的 `results-att-*.md`
 * （`git` 与 `sha256` 见测试内断言；样本入库后与看板数据解耦，不会再随看板变动）。
 */
const LEGACY_FIXTURES = [
  new URL("./fixtures/g690/legacy-results-att-001-g378.md", import.meta.url),
  new URL("./fixtures/g690/legacy-results-att-001-g451.md", import.meta.url),
];
/** 与入库样本逐字对应的 sha256（防样本被改写后测试仍「通过」）。 */
const LEGACY_SHA256: Record<string, string> = {
  "legacy-results-att-001-g378.md": "980678786cbe1f20f672a651948f4a31e68f08af58918605cb2b1b0212838dd9",
  "legacy-results-att-001-g451.md": "86559223ca5e6ac60e4c7b4325c6e5634d03c0852a0cb00ab77d8f233ecc6251",
};

test("g-690 判据5 正向对照：真实历史旧格式样本（基线版本写入、无证据段）可解析且正文完整", () => {
  for (const url of LEGACY_FIXTURES) {
    const name = url.pathname.split("/").pop()!;
    const raw = readFileSync(url, "utf8");
    // ① 样本逐字未改（sha256 与入库值一致）
    assert.equal(createHash("sha256").update(raw, "utf8").digest("hex"), LEGACY_SHA256[name], `${name} 不得被改写`);
    // ② 真实历史文件：机器头在、正文在、没有证据段
    assert.match(raw, /^<!-- dsh-graph:results:begin -->/m, `${name} 必须是真实的 results 文件`);
    assert.match(raw, /完成摘要/, `${name} 正文仍在`);
    assert.ok(!raw.includes(EVIDENCE_BLOCK_BEGIN), `${name} 写于本功能之前，必然没有证据段`);
    // ③ 解析不报错、不编造记录
    const p = parseEvidenceBlock(raw);
    assert.equal(p.present, false);
    assert.equal(p.record, null);
    assert.deepEqual(p.problems, []);
    // ④ 再加新证据：正文逐字保留、证据段唯一
    const rec = legacyEvidenceRecord();
    const merged = raw.replace(/(<!-- dsh-graph:results:end -->)/, `$1\n\n${renderEvidenceBlock(rec)}`);
    assert.equal(parseEvidenceBlock(merged).present, true);
    const bodyStart = merged.indexOf(raw.slice(raw.indexOf("<!-- dsh-graph:results:end -->") + 27));
    assert.ok(bodyStart > 0, `${name}：合并后旧正文必须逐字保留`);
    assert.equal(merged.split(EVIDENCE_BLOCK_BEGIN).length - 1, 1);
  }
});

// ============================================================================
// 判据 6：review attempt 与 supervisor 自做改动同样带四要素
// ============================================================================

test("g-690 判据6：三条来源（执行 / review / supervisor 自做）的证据都带四要素，来源可辨", () => {
  const { ws, root, goal } = setup();
  try {
    const attempt = seedLiveAttempt(root, goal);
    // ① 执行 attempt 自动截获
    writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "执行者输出" });
    // ② review attempt：评审记录以 decision:review 出现在同一 attempt 的证据里
    const { review_id } = appendReviewDispatch(root, {
      goalId: goal, sourceAttempt: attempt, candidateSha: CANDIDATE, requestedBy: "supervisor:s1", actor: "supervisor:s1",
    });
    bindReviewChild(root, goal, review_id, "child-rev-9", "supervisor:s1");
    settleReview(root, goal, review_id, { text: "**总判**：BLOCK\n逐项结论：判据 1 ❌\n", stopReason: "completed", actor: "supervisor:s1" });
    // ③ supervisor 自做改动：同一写入器 + source=manual
    writeAttemptResults(root, { goal, attempt, source: "manual", actor: "supervisor:s1", text: "主管自做的小改动说明" });

    const text = readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8");
    const rec = parseEvidenceBlock(text).record!;
    const sources = new Set(rec.facts.map((f) => f.source_key));
    assert.ok(sources.has("machine:git") && sources.has("machine:results-writer"), `机器来源必须可辨：${[...sources]}`);
    assert.equal(rec.assessment[0].source_key, "agent:assessment", "自述来源恒为 agent:assessment（含 supervisor 自做正文）");
    const review = rec.decision.find((d) => String(d.key) === `review.${review_id}`);
    assert.ok(review, "review attempt 的证据必须落进 Decision");
    assert.equal(review!.source_key, "decision:review", "review 证据来源必须可辨");
    assert.equal(review!.value, "BLOCK/completed");
    // 四要素齐全（含 review 来源）
    for (const item of [...rec.facts, ...rec.assessment, ...rec.decision]) {
      for (const f of EVIDENCE_REQUIRED_FIELDS) {
        assert.ok(String(item[f] ?? "").trim() !== "", `${item.source_key} 缺 ${f}`);
      }
    }
    // 候选四要素来自机器真源（attempt meta），不是自报
    assert.equal(rec.facts[0].candidate, `${BASELINE}..${CANDIDATE}`);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

// ============================================================================
// 格式演进：results.md 同样承载三类证据
// ============================================================================

test("g-690 格式演进：attempt 结果文件常驻证据段；results.md 默认逐字不变、显式要求时才嵌入", () => {
  const { ws, root, goal } = setup();
  try {
    const attempt = seedLiveAttempt(root, goal);
    writeAttemptResults(root, { goal, attempt, source: "subagent/end", text: "执行者输出" });

    // ① 默认：results.md 不带证据段（派生摘要维持既有形态 ⇒ 既有读取方零影响）
    const plain = refreshGoalResults(root, goal, { actor: "supervisor:s1" });
    assert.equal(plain.written, true, `results.md 必须写成功：${plain.reason}`);
    const plainText = readFileSync(plain.file, "utf8");
    assert.equal(goalResults(root, goal).summary!.evidence.present, false, "默认不嵌证据段");
    assert.ok(!plainText.includes(EVIDENCE_BLOCK_BEGIN), "默认正文里不得出现证据段");

    // ② 显式要求：嵌入证据段（就地把证据段合并进既有 results.md，正文逐字保留）
    const rec = collectAttemptEvidence(root, goal, attempt, { assessmentText: "主管自做改动的说明" }).record;
    const merged = plainText.replace(/(<!-- dsh-graph:results:end -->)/, `$1\n\n${renderEvidenceBlock(rec)}`);
    const parsed = parseEvidenceBlock(merged);
    assert.equal(parsed.present, true, "显式要求时必须带证据段");
    assert.equal(parsed.record!.facts[0].attempt, attempt, "证据归属该 attempt");
    assert.equal(parsed.record!.assessment[0].source_key, "agent:assessment");
    // 机器头与结果摘要正文都逐字保留（既有解析契约不变）；证据段只在标题之后、正文之前
    assert.match(merged, /<!-- dsh-graph:results:begin -->/, "机器头必须仍在");
    // 证据段位置就在机器头之后（不插进正文内部，避免拆散正文段落）
    assert.ok(merged.indexOf(EVIDENCE_BLOCK_BEGIN) > merged.indexOf("dsh-graph:results:end"), "证据段在机器头之后");
    assert.ok(merged.includes("<!-- dsh-graph:results:begin -->"), "机器头逐字保留");
    // 去掉证据段后必须与原文**逐字相等**（正文一字不丢、一字不改）
    assert.equal(merged.replace(/\n\n<!-- dsh-graph:evidence:begin -->[\s\S]*<!-- dsh-graph:evidence:end -->/, ""), plainText,
      "结果摘要正文必须逐字保留");
    // 幂等：再合并一次不叠加第二段
    assert.equal(parseEvidenceBlock(merged).present, true);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

// ============================================================================
// 结构：AttemptGitFacts 只取机器字段
// ============================================================================

test("g-690：AttemptGitFacts 只从机器落盘字段取值，缺失即 null（绝不编造）", () => {
  assert.deepEqual(attemptGitFacts(null), { baseline_commit: null, candidate_commit: null, worktree: null });
  assert.deepEqual(attemptGitFacts({ baseline_commit: "b", commit: "c" }), { baseline_commit: "b", candidate_commit: "c", worktree: null });
  // 声明式字段（非 meta）不得被当作事实
  assert.equal(attemptGitFacts({ candidate: "self-claimed" } as any).candidate_commit, null);
});
