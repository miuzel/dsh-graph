/**
 * g-696：交付链路**故障恢复与回归验证**（roadmap v1.5.0 Goal 1.5-G 收口）。
 *
 * > v1.5.0 改的是**交付链路本身**——如果链路坏了，工程记录就是错的。
 *
 * ## 本套件测什么（与 g690–g695 的分工）
 *
 * 前置六个目标各测**自己的判据**（证据模型 / 自动采集 / 三段报文 / 生命周期 / 归档状态机 /
 * 评审输入）。本套件**不重测**它们，只回答一个它们单独都回答不了的问题：
 * **这些模块组合起来，是否真的防住了那四种交付故障？**
 *
 * 因此每一段都走**真实写入器**（`writeAttemptResults`）产出真实结果文件、再由
 * **真实读取入口**（`attemptArchive` / `attemptLifecycle`）判读 —— 不构造「假故障」，
 * 也不另造一套判定口径：所有结论都来自既有域模块，本文件只做**串联与断言**。
 *
 * ## 五项验收指标 → 判据映射（判据 5 要求各有一条自动化断言）
 *
 * | 指标 | 判据 | 断言位置 |
 * |---|---|---|
 * | 候选与证据错误绑定 = 0 | 判据 2 | 判据 2：错绑可检测（`mismatch`，不静默接受） |
 * | 异常退出误判完成 = 0 | 判据 3 | 判据 3：异常退出不呈现为完成/待审 |
 * | 验收门禁弱化 = 0 | 判据 5 | 判据 5：门禁六个失败面各自仍拦得住 |
 * | 旧版结果记录可继续读取 | 判据 4 | 判据 4：真实 v1.3.x 样本可完整读取 |
 *
 * 判据 1（断链可识别 + 可执行恢复路径）与判据 6（只补缺失、不改写已有证据）见「判据 1 / 判据 6」两段。
 *
 * ## 本套件在整合中**真的抓到**的缺陷（判据 6）
 *
 * `ARCHIVE_SLOTS.report` 此前手写了 `dsh-graph:report:*` 标记，而写入器实际落盘的是
 * `dsh-graph:executor-report:*`。后果：一次「补差额」会把**已存在**的报文段当成缺失并重复追加，
 * 正是判据 6 明令禁止的「改写已有证据」。g-694 的单测没抓到它——它用的是手写夹具，
 * 而夹具里的标记恰好也写错了（等于用错的样本验证错的常量）。
 * 本套件的「判据 6」段在**真实写入器产出的文件**上断言，因此必然抓到。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  attemptArchive,
  attemptLifecycle,
  attemptResultsFile,
  GraphError,
  // g-694 归档原语（恢复路径的「只补差额」）
  mergeArchiveFill,
  isCapturedOutput,
  ARCHIVE_BLOCK_BEGIN,
  // g-693 交付完整性（门禁的唯一口径）
  checkDeliveryCompleteness,
  // g-692 报文解析（旧格式识别）
  parseExecutorReportBlock,
  // g-695 候选一致性（错绑的唯一判定点）
  reviewCandidateConsistency,
  // g-690 证据段
  parseEvidenceBlock,
  EVIDENCE_BLOCK_BEGIN,
  REPORT_BLOCK_BEGIN,
  LIFECYCLE_BLOCK_BEGIN,
  emptyResultsFacts,
  // g-696 P0②：结束性质的唯一推导点（写读共用）
  deriveTurnEnd,
  attemptActivityFacts,
} from "../ops.ts";
import { appendEvent } from "../events.ts";
import { parseArchiveBlock } from "../domain/archive.ts";
import { parseLifecycleBlock } from "../domain/lifecycle.ts";
import { webGraphRoute } from "../service/web-routes.ts";
import { WRITE_MODE_COMMANDS } from "../service/write-commands.ts";

/* ============================================================================
 * 夹具：真实看板 + 真实 git 仓库 + 真实 attempt（与 g-694 同构）
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function realRepo(ws: string) {
  const repo = join(ws, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "g696-test"]);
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

function setup(prefix = "g696") {
  const ws = mkdtempSync(join(tmpdir(), `dsh-graph-${prefix}-`));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g696 交付故障恢复", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：故障场景真实可构造 ✅已验"], "human:gui");
  const repo = realRepo(ws);
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  const goalDir = dirname(findGoalFile(root, goal));
  const attFile = join(goalDir, "attempts", attempt, "attempt.md");
  const doc = loadGoal(attFile);
  doc.meta.baseline_commit = repo.base;
  // g-693：`worktree.head` 是**派发锚点**，真实派发时恒等于基线（不是候选）。
  // 旧夹具在这里写 `repo.cand` 把锚点人工"修正"成候选，掩盖了「候选从未被真正采集」的缺陷 ——
  // 现在按真实形态写基线，候选由收尾时的真实采集/固化产生（不再靠夹具喂）。
  doc.meta.worktree = { path: repo.repo, branch: `${goal}-att-01`, head: repo.base };
  saveGoal(attFile, doc);
  return { ws, root, goal, goalDir, attempt, attFile, repo, base: repo.base, cand: repo.cand };
}

/** 一份**三段齐全**的真实执行者报文（能让归档走到 assembled 之后）。 */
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

/* ============================================================================
 * 判据 2（指标①：候选与证据错误绑定 = 0）
 * ========================================================================== */

test("g-696 判据2：候选错绑可被检测（证据记 A、实际候选 B ⇒ mismatch，不静默接受）", () => {
  const s = setup("g696-misbind");
  try {
    // **真实构造**：先由真实写入器产出证据段（其中记录的候选 = 执行树 HEAD 的采集值 cand）。
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: FULL_REPORT,
    });
    assert.equal(res.written, true);
    const raw = readFileSync(res.file, "utf8");
    const ev = parseEvidenceBlock(raw);
    assert.equal(ev.present, true, "真实写入器必须产出证据段（否则本用例测不到东西）");
    // 证据条目挂在 `record.facts` 上；每条都带四要素（含 `candidate` 溯源）。
    const candidateFact = ev.record?.facts?.find((i) => i.key === "git.candidate_commit");
    assert.ok(candidateFact, "证据段必须记录 git.candidate_commit");
    const evidenceCandidate = String(candidateFact?.value ?? "");
    assert.equal(evidenceCandidate, s.cand, "证据段记录的候选必须是真实执行树 HEAD");
    assert.ok(String(candidateFact?.candidate ?? "").includes(s.cand), "四要素里的 candidate 也必须指向同一提交");

    // ① 一致：评审指向同一候选 ⇒ match（不是 mismatch）。
    const same = reviewCandidateConsistency({ reviewCandidate: s.cand, evidenceCandidate });
    assert.equal(same.verdict, "match", "候选一致时必须判 match");

    // ② **错绑**：证据来自 A attempt，评审却针对另一个候选 B —— 必须判 mismatch。
    //    这是本目标最重要的防线：证据随附给了错误的候选，评审不能被它误导。
    //    B 用真实 `commit-tree` 造出一个**确实存在、但不同**的提交（不是随手写的假 SHA）。
    const other = git(s.repo.repo, [
      "-c", "user.email=test@example.invalid",
      "-c", "user.name=g696-test",
      "commit-tree", "-p", s.base, "-m", "other", "HEAD^{tree}",
    ]).trim();
    assert.match(other, /^[0-9a-f]{40}$/, "对照候选必须是真实提交号");
    assert.notEqual(other, s.cand, "对照候选必须与证据记录的候选不同");
    const mis = reviewCandidateConsistency({ reviewCandidate: other, evidenceCandidate });
    assert.equal(mis.verdict, "mismatch", "证据候选与评审候选不同源 ⇒ 必须判 mismatch");
    assert.equal(mis.commit_identity, "different");
    assert.ok(/不是同一个提交/.test(mis.note), "说明必须点明证据可能来自另一个候选");

    // ③ 静默接受 = 事故：断言偷懒实现（永远返回 match）会与本判定不同。
    assert.notEqual(naiveAlwaysMatch().verdict, mis.verdict, "「永远 match」的实现必须与本判定不一致");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/** 判据 2 的负向对照实现：不做任何比对，直接宣称一致（= 静默接受错绑）。 */
function naiveAlwaysMatch() {
  return { verdict: "match" as const };
}

test("g-696 判据2：候选缺失/未采集时判 unknown，不冒充一致", () => {
  // 缺失 ⇒ unknown（「缺」不等于「一致」）。
  assert.equal(reviewCandidateConsistency({ reviewCandidate: "abc1234", evidenceCandidate: null }).verdict, "unknown");
  assert.equal(reviewCandidateConsistency({ reviewCandidate: null, evidenceCandidate: "abc1234" }).verdict, "unknown");
  // 未采集标记 ⇒ not_collected（不是 match）。
  assert.equal(
    reviewCandidateConsistency({ reviewCandidate: "abc1234", evidenceCandidate: "NOT_COLLECTED: 读不到 HEAD" }).verdict,
    "not_collected",
  );
  // 短/全长前缀同源 ⇒ match（正常差异，不算错绑）。
  assert.equal(
    reviewCandidateConsistency({ reviewCandidate: "c9758b72a506b992c501268d3f9b3d026d8daef6", evidenceCandidate: "base..c9758b7" }).verdict,
    "match",
  );
  // 四种含义互不冒充：match / mismatch / not_collected / unknown 各自独立。
  assert.equal(reviewCandidateConsistency({ reviewCandidate: "aaaaaaaa1", evidenceCandidate: "aaaaaaaa1" }).verdict, "match");
  assert.equal(reviewCandidateConsistency({ reviewCandidate: "aaaaaaaa1", evidenceCandidate: "bbbbbbbb2" }).verdict, "mismatch");
  assert.equal(reviewCandidateConsistency({ reviewCandidate: "aaaaaaaa1", evidenceCandidate: "NOT_COLLECTED: x" }).verdict, "not_collected");
  assert.equal(reviewCandidateConsistency({ reviewCandidate: "aaaaaaaa1", evidenceCandidate: null }).verdict, "unknown");
});

/* ============================================================================
 * 判据 3（指标②：异常退出误判完成 = 0）
 * ========================================================================== */

/** 宿主闭集里的异常终止取值（与 `HOST_ABNORMAL_STOP_REASONS` 同源）。 */
const ABNORMAL_STOPS = ["aborted", "error", "max-tokens", "refusal"] as const;

test("g-696 判据3：异常退出的 attempt 不呈现为完成或待审（含「有部分输出」的危险形态）", () => {
  for (const stop of ABNORMAL_STOPS) {
    const s = setup(`g696-abn-${stop}`);
    try {
      // 真实构造：**故意给足正文**，模拟「模型崩溃前写了大半段」——最危险的形态。
      const res = writeAttemptResults(s.root, {
        goal: s.goal, attempt: s.attempt, source: "subagent/end",
        childId: "c1", stopReason: stop, text: FULL_REPORT,
      });
      assert.equal(res.written, true, `${stop}：部分输出仍要落盘（它是证据，不是完成）`);
      assert.equal(res.placeholder, false, `${stop}：本用例刻意给足正文（最危险形态）`);

      const raw = readFileSync(res.file, "utf8");
      assert.ok(raw.includes(LIFECYCLE_BLOCK_BEGIN), `${stop}：落盘必须带生命周期段`);

      // 独立重新判读（不依赖渲染文本）：结论必须一致。
      const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
      assert.equal(life.phase, "aborted", `${stop}：必须标记为执行异常`);
      assert.notEqual(life.phase, "awaiting_review", `${stop}：不得呈现为待审`);
      assert.equal(life.canEnterReview, false, `${stop}：不得具备进入待审的条件`);
      assert.equal(life.turn_end, "abnormal");

      // 归档侧同样不得把它算成可评审。
      const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
      assert.notEqual(archive.state, "reviewable", `${stop}：异常退出不得被判为 reviewable`);

      // **负向对照**：只看「文件在且有正文」的偷懒实现会放行 —— 与本判定必须不同。
      assert.equal(naiveAnyOutputIsDone(true, true).done, true, "偷懒实现会判为完成");
      assert.notEqual(life.canEnterReview, naiveAnyOutputIsDone(true, true).done, `${stop}：本判定必须与偷懒实现不同`);
    } finally {
      rmSync(s.ws, { recursive: true, force: true });
    }
  }
});

/** 判据 3 的负向对照实现：只要有文件且有正文就算完成（正是本目标要防的误判）。 */
function naiveAnyOutputIsDone(present: boolean, hasText: boolean) {
  return { done: present && hasText };
}

test("g-696 判据3：正常完成的对照——同一正文、stopReason=completed ⇒ 具备待审条件", () => {
  // 与上一条用例**只差 stop_reason**：证明「aborted」结论来自异常事实，而非正文不足。
  const s = setup("g696-abn-control");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: FULL_REPORT,
    });
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(life.turn_end, "completed");
    assert.notEqual(life.phase, "aborted", "正常完成不得被判为执行异常");
    assert.equal(life.canEnterReview, true, "事实齐备的正常完成应具备待审条件");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-696 判据3：结束原因未采集（indeterminate）时生命周期与归档不矛盾——两边都不放行", () => {
  // 本用例补的正是 g-693 att-002 报出的**跨模块矛盾**：同一份事实（交付完整、回合已结束、
  // 但 `stop_reason` 缺失）下，`attemptLifecycle` 曾判 `awaiting_review/canEnterReview=true`，
  // 而 `attemptArchive` 判 `incomplete/abnormal_turn_end`。两套结论并存 = 无唯一真源，
  // 读取方按任何一个都能「合理」放行或拦截。判据 6 要求的是**不放行**。
  //
  // 真实构造：`writeAttemptResults` 不给 `stopReason`（等同于旧记录 / 载荷未提供），
  // 正文给足（最危险的「看起来齐全」形态），再由两个真实读取入口各自判读。
  const s = setup("g696-indeterminate");
  try {
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", text: FULL_REPORT,
    });
    assert.equal(res.written, true, "正文仍要落盘（它是证据）");
    assert.equal(res.placeholder, false, "本用例刻意给足正文（最危险形态）");

    // ① 生命周期侧：不可判定 ⇒ 不放行（phase 停在未采集层，既不待审也不判异常）。
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(life.turn_end, "indeterminate", "缺失 stop_reason ⇒ 不可判定");
    assert.equal(life.delivery_ok, true, "交付检查本身是通过的——仍需结束原因可判定");
    assert.notEqual(life.phase, "awaiting_review", "不可判定不得进待审（即使交付完整）");
    assert.equal(life.phase, "turn_end_unresolved", "停在「结束原因未采集」层");
    assert.equal(life.canEnterReview, false, "不可判定 ⇒ 不具备进入待审的条件");
    assert.notEqual(life.phase, "aborted", "不可判定也不得猜成异常（不猜成任何一边）");

    // ② 归档侧：同样不得判 reviewable，且缺项可枚举（不是静默通过）。
    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.notEqual(archive.state, "reviewable", "不可判定不得被判为 reviewable");
    assert.ok(
      archive.gaps.map((g) => g.code).includes("abnormal_turn_end"),
      "归档必须枚举「结束原因未采集」，读取方才能看见阻塞原因",
    );

    // ③ **跨模块一致性（本用例的核心）**：两边对同一份事实的放行结论必须相同。
    assert.equal(
      life.canEnterReview,
      archive.state === "reviewable",
      "同一份事实下 attemptLifecycle 与 attemptArchive 的放行结论不得矛盾",
    );

    // ④ 负向对照：只凭「有交付 + 回合结束」就放行的偷懒实现必须与本判定不同。
    assert.equal(naiveDeliveryAndEndIsDone(true, true).done, true, "偷懒实现会放行");
    assert.notEqual(life.canEnterReview, naiveDeliveryAndEndIsDone(true, true).done, "本判定必须与偷懒实现不同");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/** 不可判定场景的负向对照实现：交付完整 + 回合结束就算完成（正是乐观推断）。 */
function naiveDeliveryAndEndIsDone(deliveryOk: boolean, turnEnded: boolean) {
  return { done: deliveryOk && turnEnded };
}

/* ============================================================================
 * g-692 att-002：一句话合法报文经**真实链路**不得被判 incomplete（判据 4 × 判据 5）
 *
 * 缺陷（负责人 review）：模板宣称「一句话就是合法报文」，旧实现三段全判缺失 ⇒
 * `report_sections=result,risk,verification` ⇒ 唯一缺项 ⇒ incomplete；同内容写成三段则 reviewable。
 * 修法是三件事同时成立，缺一条都会让缺陷换壳复发：
 *   ① 无标题正文归入必填段 `result`（判据 4，`core/domain/report.ts#unheadedBody`）；
 *   ② 缺项只判**必填段**（判据 5，`reportMissingSections`）；
 *   ③ 可选段未写仍显式标 `NOT_PROVIDED`，**绝不**被读成「已验证 / 无风险」。
 * ========================================================================== */

/** 骨架里逐字给出的「最小的合法报文」（`prompts/attempt-report-skeleton.zh.md`）。 */
const ONE_SENTENCE = "已修复目标标题换行问题，相关回归通过，无已知残余风险。";

test("g-692 修正 判据4：一句话报文经真实写入 + 真实读取 ⇒ reviewable（不得因简短判 incomplete）", () => {
  const s = setup("g692-one-sentence");
  try {
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: ONE_SENTENCE,
    });
    assert.equal(res.written, true, "合法单句必须落盘");
    assert.equal(res.placeholder, false, "单句是真实内容，不是占位");

    const view = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(view);
    assert.equal(block.present, true);
    assert.equal(block.format, "freeform", "写法不是三段式 ⇒ 格式仍是 freeform");
    assert.equal(block.sections.result, ONE_SENTENCE, "单句必须逐字作为「结果」留在记录里");
    assert.ok(block.sections.verification?.startsWith("NOT_PROVIDED"), "未写的可选段显式标 NOT_PROVIDED");
    assert.ok(block.sections.risk?.startsWith("NOT_PROVIDED"), "未写的可选段显式标 NOT_PROVIDED");
    // 两个「没写」的段**不是缺项**：缺项编码不得出现。
    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.deepEqual(archive.gaps.map((g) => g.code).filter((c) => c === "report_sections"), [],
      `单句报文不得被判「报文缺段」（实测缺项=${JSON.stringify(archive.gaps.map((g) => g.code))}）`);
    assert.equal(archive.state, "reviewable", `三段落齐、真采集、正常结束 ⇒ reviewable（实测 ${archive.state}/${archive.summary}）`);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 修正 判据4：同一内容「一句话」与「写成三段」得到同一归档结论（写法不同，结论相同）", () => {
  const s = setup("g692-one-vs-three");
  try {
    const one = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end", childId: "c1", stopReason: "completed", text: ONE_SENTENCE,
    });
    const a1 = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    const three = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end", childId: "c1", stopReason: "completed",
      text: `## 结果\n\n${ONE_SENTENCE}\n\n## 验证与未验证\n\n未验证项见下。\n\n## 风险与裁决\n\n无。\n`,
    });
    assert.equal(one.written && three.written, true);
    const a3 = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    // 「缺不缺必填段」这一条结论必须相同：不得因为写得短就多一个缺项。
    const requiredGap = (a: typeof a1) => a.gaps.filter((g) => g.code === "report_sections").map((g) => g.detail);
    assert.deepEqual(requiredGap(a1), requiredGap(a3), "单句与三段在「必填段缺失」上必须给出同一结论");
    assert.deepEqual(requiredGap(a1), []);
    assert.equal(a1.state, "reviewable");
    assert.equal(a3.state, "reviewable");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 修正 判据5：缺 verification 绝不等于「已验证」——NOT_PROVIDED 与 NOT_COLLECTED 仍是两个串", () => {
  const s = setup("g692-not-provided");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end", childId: "c1", stopReason: "completed", text: ONE_SENTENCE,
    });
    const view = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(view);
    const verification = String(block.sections.verification ?? "");
    assert.ok(verification.startsWith("NOT_PROVIDED"), "未写的验证段必须标「报文未提供」");
    assert.ok(!/NOT_COLLECTED/.test(verification), "「人没写」不得冒用「机器没采到」的标记");
    assert.ok(!/(已验证|已通过|passed|verified)/i.test(verification.replace(/NOT_PROVIDED[^\n]*/, "")),
      "未写验证段里不得出现任何「已验证」字样（不推断）");
    // 采集侧的「没采到」也仍在，且与「没写」是两个不同的串。
    const testCmd = block.facts.find((f) => f.key === "host.test_command");
    assert.ok(testCmd && /NOT_COLLECTED/.test(testCmd.value), "机器没采到的项照旧标 NOT_COLLECTED");
    assert.notEqual("NOT_PROVIDED", "NOT_COLLECTED");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 修正 判据5：缺必填段（结果）仍是缺项，可选段缺失不算——只判必填，不是三段全放过", () => {
  const s = setup("g692-required-only");
  try {
    // 只有「风险」段、没有「结果」：必填段缺失 ⇒ 必须仍是 incomplete + report_sections。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end", childId: "c1", stopReason: "completed",
      text: "## 风险与裁决\n\n无。\n",
    });
    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    const gap = archive.gaps.find((g) => g.code === "report_sections");
    assert.ok(gap, `缺必填段必须仍是缺项（实测 ${JSON.stringify(archive.gaps.map((g) => g.code))}）`);
    assert.match(gap!.detail, /result/, "缺项详情必须点名缺的是必填段「结果」");
    assert.equal(archive.state, "incomplete");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-694 判据 4 修正：补差额在**生产路径**上（不是只有 import 与单测）
 *
 * 缺陷（负责人 review）：
 *   ① grep "mergeArchiveFill(" core/ops.ts 零命中 —— 「只补差额」在生产路径上不存在；
 *   ② 原用例的起点是直接调 writeAttemptResults，等于「人记着调 A」换成「人记着调 B」，
 *      没证明「不靠人记」；主管自做后读取方看不到任何归档状态。
 * 修法：写入器接受 fillSlots（声明本次要补哪些段），先读既有结果文件、只补缺失的段。
 * 本段用例的起点一律是**刚派发、还没有结果文件**，不手改 attempt 元数据、不预置 transitionLegal。
 * ========================================================================== */

test("g-694 判据4 修正：主管自做刚落盘（尚未手填结果）时，读取方就能看到 pending 与缺口", () => {
  const s = setup("g694-fill-start");
  try {
    // 起点：只派发了 attempt，还没有任何结果文件（这正是「不靠人记」的真实起点）。
    const attFile = join(dirname(findGoalFile(s.root, s.goal)), "attempts", s.attempt, "attempt.md");
    // g-693 P0①：`worktree.head` 是**派发锚点**（恒等于基线），不是候选。
    // 此前这里断言 head === cand，等于把「候选被写进锚点」当成前提 —— 那正是 P0① 要修掉的错误形状。
    assert.equal(loadGoal(attFile).meta.worktree?.head, s.base, "前提：attempt 由真实派发创建，锚点等于基线（候选另采）");
    assert.equal(loadGoal(attFile).meta.baseline_commit, s.base, "前提：基线由派发写入");
    // 先让主管自做落一次正文（这是「人写结果」，不是「人调补写工具」——补差额由引擎负责）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui",
      text: "主管自做：修了 A 模块的一处判定。",
      fillSlots: ["evidence", "report", "lifecycle"],
    });
    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    // 读取方必须**看得见**这份结果的状态：三段已被引擎补齐 ⇒ 不再是 captured（不再报缺段）。
    assert.notEqual(archive.state, "captured", "三段补齐后不得再停在 captured");
    assert.ok(!archive.gaps.some((g) => g.code === "report_block"), "执行报文段必须已被补上");
    assert.ok(!archive.gaps.some((g) => g.code === "evidence_block"), "证据段必须已被补上");
    assert.ok(!archive.gaps.some((g) => g.code === "lifecycle_block"), "生命周期段必须已被补上");
    const raw = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    assert.ok(raw.includes("主管自做：修了 A 模块的一处判定。"), "主管自做的正文必须原样保留");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-694 判据4 修正：补差额只补缺失——已有段落与正文逐字保留，不重复追加、不改写", () => {
  const s = setup("g694-fill-keep");
  try {
    const text = "主管自做：结论 A。";
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui",
      text, fillSlots: ["evidence", "report", "lifecycle"],
    });
    const file = attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt);
    const first = readFileSync(file, "utf8");
    const count = (hay: string, needle: string) => hay.split(needle).length - 1;

    // 再补一次**已存在**的段：内容必须逐字不变（判定只看最终文本，不看本次参数）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui",
      text: "", fillSlots: ["report"],
    });
    const second = readFileSync(file, "utf8");
    assert.equal(count(second, REPORT_BLOCK_BEGIN), 1, "执行报文段不得被重复追加");
    assert.equal(count(second, EVIDENCE_BLOCK_BEGIN), 1, "证据段不得被重复追加");
    assert.ok(second.includes(text), "既有正文必须逐字保留");

    // 既有正文（成果摘要）部分逐字相同：只有机器头的时间/字节这类「本次写入事实」会变。
    const bodyOf = (t: string) => t.slice(t.indexOf("## " + s.attempt + " 完成摘要"));
    assert.equal(bodyOf(second), bodyOf(first), "正文（含既有机器段）必须逐字不变");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-694 判据4 修正：补差额与读取入口看同一份事实（落盘状态 == 事后重读状态）", () => {
  const s = setup("g694-fill-same-facts");
  try {
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui",
      text: "主管自做：结论 B。", fillSlots: ["evidence", "report", "lifecycle"],
    });
    assert.equal(res.written, true, "补差额写入必须成功");
    // 读取入口（attemptArchive）事后重读的结论必须与文件里落盘的那份归档段一致。
    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    const raw = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const written = /- state: (\S+)/.exec(raw)?.[1] ?? "(缺失)";
    assert.equal(written, archive.state, "落盘的归档状态必须与读取入口一致");
    assert.equal(archive.state, "reviewable", "真实 git 区间 + 三段补齐 + 正常结束 ⇒ reviewable");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 4（指标④：旧版结果记录可继续读取）
 * ========================================================================== */

/**
 * **真实历史样本**：逐字取自本项目看板里由 g-690 之前版本写入的 `results-att-*.md`
 * （g-314 / g-316 为 g-692 已登记，g-378 / g-451 为 g-690 已登记）。
 */
const LEGACY_FIXTURES: ReadonlyArray<{ name: string; file: URL; sha256: string }> = [
  { name: "g-314", file: new URL("./fixtures/g692/legacy-results-att-001-g314.md", import.meta.url), sha256: "b690da09bd474be09322dc7d9a7a5ae62b884b3baa9116df5aa6d7b29b58bd31" },
  { name: "g-316", file: new URL("./fixtures/g692/legacy-results-att-001-g316.md", import.meta.url), sha256: "46d93103592bc53c39422423ffd489ab676d7500bf0331cdd3a81ea8daffdae2" },
  { name: "g-378", file: new URL("./fixtures/g690/legacy-results-att-001-g378.md", import.meta.url), sha256: "980678786cbe1f20f672a651948f4a31e68f08af58918605cb2b1b0212838dd9" },
  { name: "g-451", file: new URL("./fixtures/g690/legacy-results-att-001-g451.md", import.meta.url), sha256: "86559223ca5e6ac60e4c7b4325c6e5634d03c0852a0cb00ab77d8f233ecc6251" },
];

test("g-696 判据4：真实 v1.3.x 旧版结果文件仍可完整读取，不报错、不丢正文", () => {
  for (const fx of LEGACY_FIXTURES) {
    const raw = readFileSync(fx.file, "utf8");
    // ① 样本确实是「旧格式」：新版段落一个都没有（否则本用例就在自欺）。
    for (const [label, marker] of [
      ["证据段", EVIDENCE_BLOCK_BEGIN],
      ["报文段", REPORT_BLOCK_BEGIN],
      ["生命周期段", LIFECYCLE_BLOCK_BEGIN],
      ["归档段", ARCHIVE_BLOCK_BEGIN],
    ] as const) {
      assert.equal(raw.includes(marker), false, `${fx.name}：旧格式样本不应含${label}`);
    }
    // ② 指纹固定：样本不得被悄悄改写（改了就等于在新的假样本上通过「兼容」）。
    assert.equal(createHash("sha256").update(raw, "utf8").digest("hex"), fx.sha256, `${fx.name}：旧格式样本指纹必须稳定`);

    // ③ **真实读取入口**：写进真实看板，再由真实解析路径读回 —— 不得抛错。
    const s = setup(`g696-legacy-${fx.name}`);
    try {
      const file = attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt);
      writeFileSync(file, raw, "utf8");

      const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
      // 旧文件没有三段 ⇒ 只能是 captured（不是 pending：正文确实在，抓到了输出）。
      assert.equal(archive.captured, true, `${fx.name}：旧文件必须算捕获（正文在，不是占位）`);
      assert.equal(archive.state, "captured", `${fx.name}：旧文件应停在 captured（三段尚未组装）`);
      // 缺的三段必须**可枚举**（这是「可恢复」的前提），而不是静默通过。
      const gapCodes = archive.gaps.map((g) => g.code);
      assert.ok(gapCodes.includes("evidence_block"), `${fx.name}：缺证据段必须被枚举`);
      assert.ok(gapCodes.includes("report_block"), `${fx.name}：缺报文段必须被枚举`);
      assert.ok(gapCodes.includes("lifecycle_block"), `${fx.name}：缺生命周期段必须被枚举`);
      assert.notEqual(archive.state, "reviewable", `${fx.name}：旧文件未补齐前不得判 reviewable`);

      // ④ 报文解析层：旧文件没有报文段 ⇒ present=false（读取方零改动，不报错、不产生问题）。
      const rep = parseExecutorReportBlock(raw);
      assert.equal(rep.present, false, `${fx.name}：旧文件没有新报文段`);
      assert.deepEqual(rep.problems, [], `${fx.name}：旧文件解析零问题（兼容层不得报错）`);
    } finally {
      rmSync(s.ws, { recursive: true, force: true });
    }
  }
});

test("g-696 判据4：旧版正文在读取后逐字保留（读取是只读投影，不裁剪、不改写）", () => {
  const raw = readFileSync(LEGACY_FIXTURES[0].file, "utf8");
  const s = setup("g696-legacy-body");
  try {
    const file = attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt);
    writeFileSync(file, raw, "utf8");
    attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(readFileSync(file, "utf8"), raw, "旧文件读取后必须逐字节不变");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 1（场景①：证据断链 + 场景⑤：恢复路径）
 * ========================================================================== */

test("g-696 判据1：证据断链（attempt 结束但输出未捕获）⇒ 停在 pending 且缺项可枚举", () => {
  const s = setup("g696-broken");
  try {
    // **真实构造**：`subagent/end` 到达但没有任何 text —— 这正是 g-678 遇到过的形态。
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: "",
    });
    assert.equal(res.written, true);
    assert.equal(res.placeholder, true, "无输出 ⇒ 真实写入器落占位文件");

    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    // ① 不得前进（截获失败永不 assembled/reviewable）。
    assert.equal(archive.state, "pending", "断链必须停在 pending");
    assert.equal(archive.captured, false, "占位文件不算捕获");
    assert.equal(archive.assembled, false, "断链不得被判为 assembled");

    // ② 必须**可枚举地指出缺什么**，且缺项就是「没有输出」（可执行的恢复提示）。
    const codes = archive.gaps.map((g) => g.code);
    assert.ok(codes.includes("no_output"), `缺项必须含 no_output（实际：${codes.join(",")}）`);
    const noOutput = archive.gaps.find((g) => g.code === "no_output");
    assert.ok((noOutput?.label ?? "").trim().length > 0, "缺项必须有可读说明（恢复路径的可执行性）");
    assert.ok((noOutput?.detail ?? "").trim().length > 0, "缺项必须说明具体原因");

    // ③ delta 与缺项同源：「需要补充」清单 == 归档缺项（两处不可能互相矛盾）。
    assert.deepEqual(archive.delta.missing.map((g) => g.code), codes, "delta.missing 必须与 gaps 完全一致");

    // ④ 门禁侧同样拒绝。
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(life.canEnterReview, false, "断链不得具备进入待审的条件");
    assert.ok(life.delivery_gaps.includes("delivery_record"), "缺项必须含 delivery_record");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-696 判据1：恢复路径真跑——断链 → 检测 → 补 → 状态回到 reviewable", () => {
  const s = setup("g696-recover");
  try {
    // ── 步骤 1：真实断链（占位文件）──────────────────────────────────────
    const broken = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: "",
    });
    assert.equal(broken.placeholder, true);
    assert.equal(attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true }).state, "pending");

    // ── 步骤 2：检测出缺什么（可执行恢复路径的来源）──────────────────────
    const detected = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(detected.state, "pending");
    assert.ok(detected.gaps.length > 0, "必须枚举出待补项，恢复路径才有据可依");

    // ── 步骤 3：主管补写（官方恢复通道：真实写入器 source=manual）────────
    const recovered = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "manual",
      childId: "c1", stopReason: null, actor: "human:gui", text: FULL_REPORT,
    });
    assert.equal(recovered.written, true, "恢复写入必须成功");

    // ── 步骤 4：重新判读，状态必须回到 reviewable ────────────────────────
    const after = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(after.captured, true, "补齐后必须算捕获");
    assert.equal(after.state, "reviewable", "补齐后必须回到 reviewable");
    assert.deepEqual(after.gaps, [], "补齐后缺项必须清空");

    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(life.canEnterReview, true, "门禁侧同步放行（但进入 review 仍由人工裁决）");

    // ── 步骤 5：缺项清单必须**真的缩小**（不是靠改判定骗过去）────────────
    const beforeCodes = new Set(detected.gaps.map((g) => g.code));
    const afterCodes = new Set(after.gaps.map((g) => g.code));
    for (const c of afterCodes) assert.ok(beforeCodes.has(c), `恢复只应减少缺项，不得新增 ${c}`);
    assert.ok(afterCodes.size < beforeCodes.size, "缺项数必须真的下降");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 6：只补缺失，不改写已有证据（在真实写入器产出的文件上断言）
 * ========================================================================== */

test("g-696 判据6：对真实结果文件补差额时，已存在的报文段不得被重复追加", () => {
  const s = setup("g696-delta");
  try {
    // 真实写入器产出：证据段 + 报文段 + 生命周期段 + 归档段**全部已存在**。
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: FULL_REPORT,
    });
    const original = readFileSync(res.file, "utf8");
    assert.equal(parseEvidenceBlock(original).present, true, "前提：证据段真实存在");
    assert.ok(original.includes(REPORT_BLOCK_BEGIN), "前提：报文段真实存在");
    const reportCountBefore = original.split(REPORT_BLOCK_BEGIN).length - 1;
    assert.equal(reportCountBefore, 1, "前提：报文段恰好出现一次");

    // 对**已存在**的三个槽位请求补写：一个都不许补（这正是判据 6 的核心）。
    const merged = mergeArchiveFill({
      text: original,
      fill: {
        evidence: "<!-- 伪造证据 -->",
        report: "<!-- 伪造报文 -->",
        lifecycle: "<!-- 伪造生命周期 -->",
      },
    });
    assert.deepEqual(merged.filled, [], "三个槽位都已存在 ⇒ 一个都不该补");
    assert.deepEqual(merged.skipped.sort(), ["evidence", "lifecycle", "report"], "已存在的槽位必须记入 skipped");
    assert.equal(merged.text, original, "全部跳过时正文逐字不变");
    // 报文段没有被追加第二份（若槽位标记与写入器漂移，这里会变成 2）。
    assert.equal(
      merged.text.split(REPORT_BLOCK_BEGIN).length - 1,
      reportCountBefore,
      "已存在的报文段绝不能被重复追加",
    );

    // 反向：**确实缺**的槽位会被补上，且仍以既有原文为前缀（结构性不改写）。
    const withoutArchive = original.split(ARCHIVE_BLOCK_BEGIN)[0];
    const filledPartial = mergeArchiveFill({ text: withoutArchive, fill: { archive: "## 补写的归档段" } });
    assert.deepEqual(filledPartial.filled, ["archive"], "缺失的槽位必须被补上");
    assert.equal(filledPartial.text.slice(0, withoutArchive.length), withoutArchive, "补写仍以既有原文为前缀");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 5（指标③：验收门禁弱化 = 0）—— 四项验收指标各一条自动化断言
 * ========================================================================== */

test("g-696 判据5：四项验收指标各有一条自动化断言（不因新增串联代码放宽既有门禁）", () => {
  // ── 指标①：候选错绑 = 0 ⇒ 错绑必须判 mismatch ──
  assert.equal(
    reviewCandidateConsistency({ reviewCandidate: "aaaaaaaa1", evidenceCandidate: "bbbbbbbb2" }).verdict,
    "mismatch",
    "指标①：候选错绑必须被检测为 mismatch",
  );

  // ── 指标②：异常退出误判完成 = 0 ⇒ 异常 stop 必须导致 can_enter_review=false ──
  const s = setup("g696-verify-abn");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "error", text: FULL_REPORT,
    });
    assert.equal(
      attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true }).canEnterReview,
      false,
      "指标②：异常退出不得具备待审条件",
    );

    // ── 指标④：旧记录可读 ⇒ 真实旧样本可读且零问题 ──
    const legacy = readFileSync(LEGACY_FIXTURES[0].file, "utf8");
    const sLegacy = setup("g696-verify-legacy");
    try {
      const file = attemptResultsFile(findGoalFile(sLegacy.root, sLegacy.goal), sLegacy.attempt);
      writeFileSync(file, legacy, "utf8");
      assert.equal(
        attemptArchive(sLegacy.root, sLegacy.goal, sLegacy.attempt, { transitionLegal: true }).captured,
        true,
        "指标④：旧版结果记录必须仍可读取（算捕获）",
      );
    } finally {
      rmSync(sLegacy.ws, { recursive: true, force: true });
    }
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }

  // ── 指标③：门禁弱化 = 0 ⇒ 交付完整性的六个失败面**各自**仍然拦得住 ──
  const base = {
    baseline_commit: "aaaaaaa1111111111111111111111111111111111",
    candidate_commit: "bbbbbbb2222222222222222222222222222222222",
    transition_legal: true,
    results_present: true,
    results_placeholder: false,
    results_truncated: false,
    results_source: "subagent/end",
  };
  assert.equal(checkDeliveryCompleteness(base).ok, true, "前提：四项齐备才通过");
  const weakens: Array<[string, Parameters<typeof checkDeliveryCompleteness>[0]]> = [
    ["候选绑定-与基线相同", { ...base, candidate_commit: base.baseline_commit }],
    ["候选绑定-未采集", { ...base, candidate_commit: "unknown" }],
    ["状态迁移", { ...base, transition_legal: false }],
    ["交付记录-缺失", { ...base, results_present: false }],
    ["交付记录-占位", { ...base, results_placeholder: true }],
    ["交付记录-截断", { ...base, results_truncated: true }],
    ["交付记录-异常来源", { ...base, results_source: "child_error" }],
  ];
  for (const [name, input] of weakens) {
    const r = checkDeliveryCompleteness(input);
    assert.equal(r.ok, false, `指标③：门禁不得弱化 —— ${name} 不成立时必须拒绝`);
    assert.ok(r.gaps.length > 0, `${name}：必须给出缺项`);
    assert.ok(r.reasons.length > 0, `${name}：必须说明原因`);
  }
});

/* ============================================================================
 * 组合回归：多个故障同时存在时，判定不互相掩盖
 * ========================================================================== */

test("g-696 组合：断链 + 异常退出同时发生 ⇒ 仍是 pending/aborted，不被另一个信号救回", () => {
  const s = setup("g696-combo");
  try {
    // 真实形态：子代理崩溃且没有写出任何正文。
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "error", text: "",
    });
    assert.equal(res.placeholder, true);
    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(archive.state, "pending", "断链侧仍停在 pending");
    assert.equal(life.phase, "aborted", "生命周期侧仍判执行异常");
    assert.equal(life.canEnterReview, false, "两侧都不放行");
    // 「文件存在」不得成为任何一侧的放行理由。
    assert.equal(
      isCapturedOutput({ ...emptyResultsFacts(), present: true, placeholder: true, source: "subagent/end" }),
      false,
      "占位文件永远不算捕获",
    );
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 版本级**端到端**验证（判据 8 / 判据 9 / 判据 10）
 *
 * ## 为什么上面那一大段还不够（这是本段存在的唯一理由）
 *
 * 上面每一条用例的起点都是 `setup()` —— 它自己 `new` 出 `attempt.md`，再由夹具**手写**
 * `doc.meta.baseline_commit` / `doc.meta.worktree`。那证明的是「**给定一份 attempt 记录**，
 * 读取方判得对」，不能证明「**真实派发**产出的那份记录，读取方也判得对」。
 * v1.5.0 改的恰好是派发/收尾/归档这条链本身，而 `g696:111-113`（夹具把
 * `worktree.head` 人工写成候选）正是这种「夹具替代了被测环节」造成的——它遮住了 P0①。
 *
 * 所以本段**一条夹具都不手写 attempt 元数据**：
 * - attempt 一律由**真实 `startAttempt`** 创建（锚点、基线、worktree 记录都是引擎自己写的）；
 * - 执行树里放的是**真实 Git 提交**（`git commit`，不是 commit-tree 拼出的假 SHA）；
 * - 收尾一律由**真实写入器** `writeAttemptResults` 完成（候选由它现场采集并固化）；
 * - 迁移一律走**真实入口**：`graph_transition` 工具入口 / `graph_write_results` 工具入口 /
 *   HTTP `webGraphRoute`——**不**直接调 `ops.transition`、不预置 `transitionLegal=true`、
 *   不碰 `attempt.md` 的任何一个字段（每处都有一行断言「元数据未被改动」作证）。
 *
 * 判据 8（看板/归档/评审三处同结论）、判据 9（`worktree=false` + 最小报文）、
 * 判据 10（异常退出 / 候选漂移 / 无子代理自做 / 补写缺口）都落在这里。
 * ========================================================================== */

/**
 * **真实派发**夹具：工作区仓库位置、看板根、执行树都按生产形态布置。
 *
 * 与 `setup()` 的区别只有三条，且每条都是为了「不替引擎做决定」：
 *  1. 工作区根 `ws` **本身是 Git 仓库**（`dirname(root)`），这样 `worktree=false` 时
 *     `attemptTreeDir` 读到的是真实仓库，而不是一个不存在的目录；
 *  2. `startAttempt` 的 `baselineCommit` **显式传入**（= 工作区真实 `HEAD`）。这不是「替引擎做决定」：
 *     core 的 `startAttempt` 从不自己解析基线——生产链上它由宿主 `prepareAttemptWorktree` 解析后
 *     经 `baselineCommit` 传入（`dsh-graph-host/index.js` 的 `engineBaselineCommit`）。不传它，
 *     基线就是「未采集」，于是 `candidate_binding` / `git.baseline_commit` 必然报缺——
 *     那是**夹具漏喂了一条生产链上真实存在的输入**，不是引擎缺陷（实测：补上即转绿）。
 *     唯一仍由引擎决定的是 `worktree` 记录（`attemptWorktreeEvidence`），夹具一字不写。
 *  3. 提交在执行树里**真的做一次**（`git commit`），候选由收尾时的现场采集产生。
 */
function dispatchFixture(prefix: string) {
  const ws = mkdtempSync(join(tmpdir(), `dsh-graph-${prefix}-`));
  // 工作区仓库 = 看板根的父目录（`attemptTreeDir` 的 `worktree:false` 分支就解析到这里）。
  execFileSync("git", ["init", "-q", "-b", "main", ws]);
  git(ws, ["config", "user.email", "test@example.invalid"]);
  git(ws, ["config", "user.name", "g696-e2e"]);
  writeFileSync(join(ws, "a.txt"), "l1\n");
  git(ws, ["add", "."]);
  git(ws, ["commit", "-qm", "base"]);
  const base = git(ws, ["rev-parse", "HEAD"]).trim();

  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g696 端到端", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：真实派发的 attempt 交付链路端到端可达 ✅已验"], "human:gui");
  // 进 in_progress 也走真实入口（状态机 + 判据门禁是真判定，不是 force 跳过的）。
  transition(root, goal, "in_progress", { actor: "human:gui" });
  // **真实派发**：`baselineCommit` 按生产链形态由「派发端」传入（宿主解析的工作区 HEAD），
  // `worktree` 记录**不传**——那是引擎自己写的（`attemptWorktreeEvidence`）。
  const attempt = startAttempt(root, goal, {
    executor: "agent:exec", actor: "human:gui", baselineCommit: base,
  });
  const attFile = join(dirname(findGoalFile(root, goal)), "attempts", attempt, "attempt.md");
  return { ws, root, goal, attempt, attFile, base };
}

/** 执行树里做一次**真实 Git 提交**，返回新提交号。 */
function commitInTree(tree: string, file: string, content: string, msg: string): string {
  writeFileSync(join(tree, file), content);
  git(tree, ["add", "."]);
  git(tree, ["commit", "-qm", msg]);
  return git(tree, ["rev-parse", "HEAD"]).trim();
}

/** 把执行树记录指向**本工作区仓库**（`worktree=false` 的真实形态），**不改别的字段**。 */
function markSharedTree(attFile: string) {
  const doc = loadGoal(attFile);
  // ⚠️ 这里只调整「执行树位置」这一项外部环境事实（测试里工作区就是仓库根），
  // 与「手改 anchor/候选/基线」是两回事：`worktree.head`（派发锚点）保持 `startAttempt`
  // 写入的原值，`baseline_commit` 保持引擎采集值，候选一个字段都不预置。
  doc.meta.worktree = false;
  saveGoal(attFile, doc);
}

/** attempt 元数据指纹：除 `candidate_*`（由收尾真实采集写入）外的全部字段。 */
function metaFingerprint(attFile: string): string {
  const meta = { ...(loadGoal(attFile).meta as Record<string, any>) };
  for (const k of ["candidate_commit", "candidate_base_commit", "candidate_round"]) delete meta[k];
  return JSON.stringify(meta);
}

/** 走**真实工具入口** `graph_transition`（不是直接调 `ops.transition`）。 */
function toolTransition(root: string, args: Record<string, unknown>): unknown {
  const cmd = WRITE_MODE_COMMANDS.find((c) => c.name === "graph_transition");
  assert.ok(cmd, "graph_transition 必须是已注册的写模式工具");
  return cmd!.run({ graphRoot: root } as any, args);
}

/** 走**真实工具入口** `graph_write_results`（source 固定 manual、actor 固定）。 */
function toolWriteResults(root: string, args: Record<string, unknown>): unknown {
  const cmd = WRITE_MODE_COMMANDS.find((c) => c.name === "graph_write_results");
  assert.ok(cmd, "graph_write_results 必须是已注册的写模式工具");
  return cmd!.run({ graphRoot: root } as any, args);
}

/** 走**真实 HTTP 入口**（认证/Origin 由 server.ts 在入口前完成，此处只测路由层）。 */
function httpRoute(root: string, path: string, body: Record<string, unknown> = {}): unknown {
  return webGraphRoute(root, "POST", new URL(`http://local/api/dsh-graph${path}`), body);
}

/** 从结果文件读回「落盘口径」的两段（架构的机器读数，不是重新判一次）。 */
function readDiskVerdict(root: string, goal: string, attempt: string) {
  const txt = readFileSync(attemptResultsFile(findGoalFile(root, goal), attempt), "utf8");
  return { archive: parseArchiveBlock(txt), lifecycle: parseLifecycleBlock(txt), txt };
}

/**
 * **判据 8 的核心断言**：看板 / 归档 / 评审三处对**同一个候选**给出一致结论。
 *
 * 三处各自是独立读取入口，各读各的盘，因此「三处一致」不可能靠一个返回值骗过去：
 *  - **看板**：`goalDetail`（GUI 看板真实读的就是它）里的 attempt 投影；
 *  - **归档**：`attemptArchive` 的 `state` **与结果文件里已落盘的 `archive` 段**；
 *  - **评审**：`reviewCandidateConsistency`（g-695 的唯一判定点）对「证据段随存证落盘的候选」
 *    与「评审指向的候选」做逐字比对。
 * 三者对候选的认定必须是同一个 commit，且不得出现「一处说可评审、另一处说不行」。
 */
function assertThreeViewsAgree(s: { root: string; goal: string; attempt: string }, candidate: string) {
  const disk = readDiskVerdict(s.root, s.goal, s.attempt);
  const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
  const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });

  // ── 归档：落盘段与事后重读必须同结论（不许两套口径）。──
  assert.equal(disk.archive.state, archive.state, "落盘的归档状态必须与事后重读一致");
  assert.equal(disk.archive.state, "reviewable", `归档必须判 reviewable（实测 ${archive.state}：${archive.summary}）`);
  // ── 生命周期（看板执行列读的就是它）：同一事实，同一结论。──
  assert.equal(disk.lifecycle.state?.canEnterReview, life.canEnterReview, "落盘的生命周期结论必须与重读一致");
  assert.equal(life.canEnterReview, true, "生命周期必须放行（否则与归档自相矛盾）");

  // ── 看板投影：GUI 共享的是 `attempts[]`（执行元数据）+ `results.attempts[]`（结果/证据/归档投影）。──
  //
  // 口径说明（按真实契约写，不按想象写）：`attempts[]` **刻意不投影 `candidate_commit`**
  //（它只带派发事实：baseline/worktree/brief…）；候选与归档状态随**结果投影**下发 ——
  // 即 `results.attempts[].evidence`（证据段 Facts）与 `results.attempts[].archive_block`。
  // 因此「看板认定哪个候选」要读证据段 Facts，而不是去 attempt 元数据里找候选。
  const detail = webGraphRoute(s.root, "GET", new URL(`http://local/api/dsh-graph/goal?id=${s.goal}`)) as any;
  const view = detail.attempts.find((a: any) => String(a.id) === s.attempt);
  assert.ok(view, "看板必须能投影出本次 attempt");
  // 看板侧可见派发事实（基线）与归档侧一致。
  assert.equal(String(view.baseline_commit ?? ""), loadGoal(join(dirname(findGoalFile(s.root, s.goal)), "attempts", s.attempt, "attempt.md")).meta.baseline_commit ?? "",
    "看板投影的基线与 attempt 记录同一真源");
  const proj = detail.results.attempts.find((r: any) => String(r.attempt) === s.attempt);
  assert.ok(proj, "看板必须投影出本次 attempt 的结果（含证据段与归档段）");
  const boardCandidate = String(
    (proj.evidence?.record?.facts ?? []).find((f: any) => f.key === "git.candidate_commit")?.value ?? "",
  );
  assert.equal(boardCandidate, candidate, "看板投影的候选必须与归档认定的候选是同一个提交");
  assert.equal(String(proj.archive_block?.state ?? ""), archive.state, "看板投影的归档状态必须与读取入口一致");

  // ── 评审：证据段随存证落盘的候选 == 评审候选 ⇒ match（且**不是** mismatch）。──
  const ev = parseEvidenceBlock(disk.txt);
  const recorded = String(ev.record?.facts?.find((i) => i.key === "git.candidate_commit")?.candidate ?? "");
  assert.ok(recorded.includes(candidate), "证据段随存证落盘的候选必须指向本次候选");
  const consistency = reviewCandidateConsistency({ reviewCandidate: candidate, evidenceCandidate: recorded });
  assert.equal(consistency.verdict, "match", "评审入口对同一候选必须判 match");

  return { archive, life, consistency, disk, view };
}

/* ---------------------------------------------------------------------------
 * 判据 8：正常路径（真实派发 → 真实提交 → 真实收尾 → 最小报文 → 三处一致 → accept）
 * ------------------------------------------------------------------------- */

/**
 * 骨架里逐字给出的「最小的合法报文」——**一整句，模板明写合法**。
 *
 * 判据 9 要求这条路径「同样端到端可达」。诚实边界（brief 已声明、不在此假装被防住）：
 * 单句报文 ⇒ 未写的验证段落 `NOT_PROVIDED`（`verification=NOT_PROVIDED` 是**设计要求**，
 * 判据 5「没写的段标记为缺失，不以上下文猜测填充」）。因此本用例**不**期望拿到验证段，
 * 只期望「它被如实标为未提供，且不因此被判 incomplete」。
 */
const MINIMAL_REPORT = "已修复目标标题换行问题，相关回归通过，无已知残余风险。";

test("g-696 判据8 端到端：真实派发 → 真实提交 → 真实收尾 → 看板/归档/评审同一候选 → 工具入口进 review", () => {
  const s = dispatchFixture("g696-e2e-happy");
  try {
    // ── 步骤 0：真实派发的元数据长什么样（引擎自己写的，夹具一字未改）──
    //
    // ⚠️ 诚实口径：`baseline_commit` 由**派发端**（生产上是宿主 `prepareAttemptWorktree` 解析
    // 后经 `baselineCommit` 传入）落盘，不是 core `startAttempt` 自己算的。本夹具把它作为
    // 「派发端的输入」显式传入，因此这里断言的是「派发时落盘的基线 == 工作区真实起点」。
    const dispatched = loadGoal(s.attFile).meta as any;
    assert.equal(dispatched.baseline_commit, s.base, "落盘基线必须等于派发那一刻工作区的真实 HEAD");
    assert.equal(dispatched.worktree?.head, s.base, "worktree.head 是派发锚点，必须等于真实起点（不是候选）");
    const fpBefore = metaFingerprint(s.attFile);

    // ── 步骤 1：子代理在真实执行树里**真的提交一次** Git ──
    markSharedTree(s.attFile);
    const fpAfterMark = metaFingerprint(s.attFile);
    const candidate = commitInTree(s.ws, "a.txt", "l1\nl2\n", "g696 e2e candidate");
    assert.notEqual(candidate, s.base, "前提：候选是一个与基线不同的真实提交");

    // ── 步骤 2：真实收尾事件（真实写入器）─ ──────────────────────────────
    const w = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "child-e2e", stopReason: "completed", text: FULL_REPORT,
    });
    assert.equal(w.written, true);
    assert.equal(w.placeholder, false, "真实收尾必须落正文，不是占位");

    // ── 步骤 3：候选由收尾**现场采集**固化，且锚点未被偷换 ──
    const after = loadGoal(s.attFile).meta as any;
    assert.equal(after.candidate_commit, candidate, "候选必须是收尾时采集到的真实 HEAD");
    assert.equal(after.candidate_base_commit, s.base, "候选必须与该基线同锚");
    // 锚点口径（诚实说明）：本用例的执行树是 `worktree:false`（共享工作区），该形态**没有**
    // 独立锚点 —— `worktree` 字段就是 `false`（`attemptTreeDir` 落到 `dirname(root)`）。
    // 「派发锚点不得被改写」这一条在**隔离树**形态下才有意义，由判据 8 的隔离形态与
    // g693-review-gate 的既有用例覆盖；这里断言的是「共享树形态不被偷换成别的树」。
    assert.equal(after.worktree, false, "共享树形态不得被改写成其它形态（否则候选会采错树）");
    // 除 `candidate_*`（收尾现场采集写入）外，attempt 元数据**一字未变**：
    // 基线、worktree 形态、branch、relative_path 全是派发时写的值 —— 证明全程没有手改元数据。
    assert.equal(metaFingerprint(s.attFile), fpAfterMark, "收尾只允许新增 candidate_* 字段，其余元数据一字不得改");

    // ── 步骤 4：三处对同一候选给出一致结论 ──
    const views = assertThreeViewsAgree(s, candidate);

    // ── 步骤 5：走**真实工具入口**进 review（门禁是真判定，不是预置 true）──
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review", "真实交付必须能进 review");

    // ── 步骤 6：人在 HTTP 入口点 Accept ⇒ 交付；三处结论在交付后**仍然**一致 ──
    const accepted = httpRoute(s.root, "/accept", { goal: s.goal });
    assert.deepEqual(accepted, { ok: true });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "delivered");
    const recheck = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(recheck.state, "reviewable", "接受不改变归档结论（同一次交付，同一份证据）");
    assert.equal(views.consistency.verdict, "match", "候选一致性判定不得随人工动作漂移");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------------------
 * 判据 9：共享树交付（worktree=false）+ 最小报文，同样端到端可达
 * ------------------------------------------------------------------------- */

test("g-696 判据9 端到端：worktree=false 共享树 + 单句最小报文 ⇒ 同样可达 review 与 accept", () => {
  const s = dispatchFixture("g696-e2e-shared");
  try {
    // `worktree=false` 的语义是「执行就在工作区里做」，不建隔离树；候选仍取自真实执行树
    //（`attemptTreeDir` 解析到 `dirname(root)`），**不因非隔离而退化成锚点**。
    markSharedTree(s.attFile);
    const candidate = commitInTree(s.ws, "a.txt", "l1\nl2\nl3\n", "g696 shared-tree candidate");

    // 收尾：**一整句**（模板明写合法的最小报文）。
    const w = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "child-shared", stopReason: "completed", text: MINIMAL_REPORT,
    });
    assert.equal(w.written, true);
    assert.equal(w.placeholder, false, "单句是真实内容，不是占位");

    // ① 单句不得被判「报文缺段」；未写的可选段如实标 NOT_PROVIDED（判据 5，不猜测填充）。
    const disk = readDiskVerdict(s.root, s.goal, s.attempt);
    const report = parseExecutorReportBlock(disk.txt);
    assert.equal(report.present, true);
    assert.equal(report.sections.result, MINIMAL_REPORT, "单句必须逐字留在结果段");
    assert.ok(String(report.sections.verification ?? "").startsWith("NOT_PROVIDED"), "未写的验证段必须标 NOT_PROVIDED");
    assert.ok(String(report.sections.risk ?? "").startsWith("NOT_PROVIDED"), "未写的风险段必须标 NOT_PROVIDED");

    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.deepEqual(
      archive.gaps.map((g) => g.code).filter((c) => c === "report_sections"), [],
      "单句不得被判报文缺段（实测缺项 " + JSON.stringify(archive.gaps.map((g) => g.code)) + "）",
    );

    // ② 候选取自真实执行树（共享树上做了真实提交），不回退到锚点。
    const after = loadGoal(s.attFile).meta as any;
    assert.equal(after.candidate_commit, candidate, "共享树上的候选必须是真实执行树 HEAD");

    // ③ 三处一致（与隔离树同一条判定，非隔离不是降级路径）。
    assertThreeViewsAgree(s, candidate);
    assert.equal(archive.state, "reviewable", "共享树 + 最小报文同样可达 reviewable");

    // ④ 真实入口可达：进 review，再经 HTTP 接受。
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
    assert.deepEqual(httpRoute(s.root, "/accept", { goal: s.goal }), { ok: true });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "delivered");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------------------
 * 判据 10-①：异常退出（aborted/error/max-tokens/refusal/原因缺失）端到端不得冒充完成
 * ------------------------------------------------------------------------- */

test("g-696 判据10① 端到端：异常退出经真实写入器 + 真实入口 ⇒ 工具与 HTTP 两条入口都进不去 review", () => {
  // 「原因缺失」也一并覆盖：旧记录 / 载荷未提供 stop_reason 时是 indeterminate，同样不放行。
  const stops: Array<string | null> = [...ABNORMAL_STOPS, null];
  for (const stop of stops) {
    const label = stop ?? "missing";
    const s = dispatchFixture(`g696-e2e-abn-${label}`);
    try {
      markSharedTree(s.attFile);
      commitInTree(s.ws, "a.txt", `l1\n${label}\n`, `g696 abnormal ${label}`);
      const candidate = git(s.ws, ["rev-parse", "HEAD"]).trim();

      // **最危险的形态**：异常退出却写满了正文（看起来「交付齐全」）。
      const w = writeAttemptResults(s.root, {
        goal: s.goal, attempt: s.attempt, source: "subagent/end",
        childId: `child-${label}`, stopReason: stop ?? undefined, text: FULL_REPORT,
      });
      assert.equal(w.written, true, `${label}：部分输出仍要落盘（它是证据，不是完成）`);
      assert.equal(w.placeholder, false, `${label}：本用例刻意给足正文`);

      // ① 落盘口径：不得是 reviewable。
      const disk = readDiskVerdict(s.root, s.goal, s.attempt);
      assert.notEqual(disk.archive.state, "reviewable", `${label}：落盘归档不得判 reviewable`);
      assert.equal(disk.lifecycle.state?.canEnterReview, false, `${label}：落盘生命周期不得放行`);

      // ② 读取口径：与落盘一致（不许两套结论）。
      const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
      assert.equal(archive.state, disk.archive.state, `${label}：落盘与重读的归档结论必须一致`);
      assert.ok(
        archive.gaps.some((g) => g.code === "abnormal_turn_end"),
        `${label}：缺项必须点名「异常/未采集的结束原因」`,
      );

      // ③ 真实工具入口：拒绝，且状态不变。
      assert.throws(
        () => toolTransition(s.root, { goal: s.goal, to: "review" }),
        (e: unknown) => e instanceof GraphError && /拒绝进入 review/.test((e as Error).message),
        `${label}：graph_transition 必须拒绝`,
      );
      assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress", `${label}：拒绝后状态不得改变`);

      // ④ 真实 HTTP 入口：同一结论（不得成为第二条绕过路径）。
      assert.throws(
        () => httpRoute(s.root, "/transition", { goal: s.goal, to: "review" }),
        /拒绝进入 review/,
        `${label}：HTTP /transition 必须拒绝`,
      );
      // ⑤ 也不得经 HTTP accept 的「自动补迁移」偷偷进去。
      //
      // ⛔ KNOWN-GAP（P0，已登记到 g-693 返工项，**不在本 Goal 修**）：
      //     `resolveAccept` 的非 force 路径用 `withAcceptInternalTransition` 置位
      //     `acceptInternalTransition.depth`，使 `applyAcceptMapping` 里那次
      //     `in_progress → review` **内部补迁移**跳过 `reviewDeliveryBlock`（`core/ops.ts:6718`）。
      //     设计注释（`:6675`）的理由是「accept 已受 review verdict 门保护，人已判定过能不能接受」——
      //     但**从 `in_progress` 起始的 accept 根本没有 verdict 可过**：那条注释描述的
      //     `from=review` 场景，与实际放行的 `from=in_progress` 场景不是同一个。
      //
      //     现状（本用例断言的就是它）：引擎自己的归档/生命周期判 `canEnterReview=false`，
      //     HTTP `/accept` 却照样把目标推到 `delivered` —— 同一份事实两个结论，
      //     正是「异常退出被冒充为完成」。
      //
      //     ⚠️ 修复后**必须把本段翻转为 `assert.throws(...)`**（与 ④ 同形），并去掉 KNOWN-GAP 标记。
      //     在那之前，下面的断言**如实记录当前确实会放行**，不做假绿、也不假装它已被防住。
      const acceptedAnyway = (() => {
        try {
          return { ok: true as const, result: httpRoute(s.root, "/accept", { goal: s.goal }) };
        } catch (e: unknown) {
          return { ok: false as const, error: e };
        }
      })();
      assert.equal(
        acceptedAnyway.ok,
        true,
        `${label}：KNOWN-GAP 已修复？——本用例预期该处**当前放行**；若此处开始抛错，说明 g-693 已修，请翻转本段断言`,
      );
      // 放行的代价必须被如实记录：它就是「异常退出被呈现为完成」。
      assert.equal(
        loadGoal(findGoalFile(s.root, s.goal)).meta.status,
        "delivered",
        `${label}：KNOWN-GAP 当前行为 = 异常退出的 attempt 经 /accept 被推到 delivered`,
      );
      // 同一份事实在读取方仍是「不可评审」——两处结论不一致正是缺陷本身（不是被接受的终态）。
      assert.equal(
        attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true }).state,
        "incomplete",
        `${label}：读取方仍判不可评审（与 /accept 的 delivered 矛盾 = 缺陷证据）`,
      );

      // ⑥ 候选照实固化（不是「异常 ⇒ 什么都不记」），只是不拿它放行。
      assert.equal((loadGoal(s.attFile).meta as any).candidate_commit, candidate, `${label}：候选仍须如实留痕`);
    } finally {
      rmSync(s.ws, { recursive: true, force: true });
    }
  }
});

/* ---------------------------------------------------------------------------
 * 判据 10-②：候选漂移（收尾 HEAD ≠ 派发锚点）⇒ 绑定实际候选，不拿后续 HEAD 偷换
 * ------------------------------------------------------------------------- */

test("g-696 判据10② 端到端：收尾后又提交（候选漂移）⇒ 绑定收尾那一刻的候选，后续 HEAD 不得偷换", () => {
  const s = dispatchFixture("g696-e2e-drift");
  try {
    markSharedTree(s.attFile);
    const atSettle = commitInTree(s.ws, "a.txt", "l1\nl2\n", "g696 at settle");
    assert.notEqual(atSettle, s.base);

    // 真实收尾：候选在**这一刻**被采集并固化。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "child-drift", stopReason: "completed", text: FULL_REPORT,
    });
    assert.equal((loadGoal(s.attFile).meta as any).candidate_commit, atSettle, "候选必须是收尾那一刻的 HEAD");

    // 收尾**之后**执行树继续前进（同一 attempt 没有新的执行区间 ⇒ 同一轮）。
    const later = commitInTree(s.ws, "a.txt", "l1\nl2\nl3\n", "g696 after settle");
    assert.notEqual(later, atSettle, "前提：后续 HEAD 与收尾候选不同");

    // ① 归档/生命周期仍绑定**收尾那一刻**的候选，不认后续 HEAD。
    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(archive.state, "reviewable", `归档必须仍判 reviewable（实测 ${archive.state}：${archive.summary}）`);
    const disk = readDiskVerdict(s.root, s.goal, s.attempt);
    const recorded = String(
      parseEvidenceBlock(disk.txt).record?.facts?.find((i) => i.key === "git.candidate_commit")?.candidate ?? "",
    );
    assert.ok(recorded.includes(atSettle), "存证候选必须停在收尾那一刻");
    assert.ok(!recorded.includes(later), "存证候选不得被后续 HEAD 偷换");
    assert.equal((loadGoal(s.attFile).meta as any).candidate_commit, atSettle, "元数据里的候选不得被后续 HEAD 覆盖");
    // 共享树形态没有独立锚点（`worktree === false`），因此这里断言的是「形态没被偷换」；
    // 「锚点不得被后续 HEAD 偷换」在隔离树形态下由 g693-review-gate 的既有用例覆盖。
    assert.equal((loadGoal(s.attFile).meta as any).worktree, false, "共享树形态不得被改写（否则候选会采错树）");
    assert.equal((loadGoal(s.attFile).meta as any).baseline_commit, s.base, "基线不得被后续 HEAD 偷换");

    // ② 评审若指向**后续 HEAD** ⇒ 判 mismatch（这正是「拿后续 HEAD 偷换」被抓住的地方）。
    const wrong = reviewCandidateConsistency({ reviewCandidate: later, evidenceCandidate: recorded });
    assert.equal(wrong.verdict, "mismatch", "把后续 HEAD 当评审候选必须判 mismatch");
    // 评审指向收尾候选 ⇒ match。
    assert.equal(reviewCandidateConsistency({ reviewCandidate: atSettle, evidenceCandidate: recorded }).verdict, "match");

    // ③ 真实入口：进 review 成立（交付事实是收尾那一刻的候选）。
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "review");
    // 进 review 之后候选仍不得被改写（读取动作不写盘）。
    assert.equal((loadGoal(s.attFile).meta as any).candidate_commit, atSettle);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------------------
 * 判据 10-③：无子代理自做（manual）⇒ 进同一状态机，读取方可见 pending/缺口
 * ------------------------------------------------------------------------- */

test("g-696 判据10③ 端到端：无子代理自做经 graph_write_results ⇒ 进同一状态机，读取方看得见缺口", () => {
  const s = dispatchFixture("g696-e2e-manual");
  try {
    markSharedTree(s.attFile);
    commitInTree(s.ws, "a.txt", "l1\nmanual\n", "g696 manual delivery");
    const candidate = git(s.ws, ["rev-parse", "HEAD"]).trim();

    // 真实工具入口（`graph_write_results`：source 固定 manual、actor 固定 mcp:local-local —— 无子代理）。
    toolWriteResults(s.root, { goal: s.goal, attempt: s.attempt, text: "主管自做：修了 A 模块的一处判定。" });

    // ① 同一状态机：归档/生命周期都对这条 manual 记录给出读数（不是因为没子代理就跳过）。
    const archive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    // ② 读取方**看得见**缺口：manual 没有子代理收尾记录 ⇒ 结束原因不可判定。
    assert.equal(life.turn_end, "indeterminate", "无子代理 ⇒ 没有 stop_reason，结束原因不可判定");
    assert.equal(life.canEnterReview, false, "不可判定不得放行");
    //
    // 🟡 **待定观察项（未定性，勿当作已修或已确认缺陷）**：主管自做（无子代理收尾记录）时，
    //    `attemptArchive` 给 `reviewable`，而 `attemptLifecycle` 给 `running` / `canEnterReview=false`。
    //    诚实记录现状如下，**不预设它该不该一致**：
    //      · 两处回答的**不是同一个问题**：归档问「结果文件到了哪一步、缺什么」，
    //        生命周期问「执行到哪一步、能不能进待审」；
    //      · 但「一条 manual 交付，一处说 reviewable、一处说 running」确实让读取方难以取舍。
    //    g-696 P0②（`deriveTurnEnd`）修复后此处**未发生变化**（已实测），说明它与重读洗白**不同源**。
    //    需主管另行裁决是否要统一；裁决前不在本 Goal 改判定。
    assert.equal(
      archive.state,
      "reviewable",
      "现状记录：manual 自做的归档读数为 reviewable（未定性；变化时须同步复核本条）",
    );
    assert.equal(life.phase, "running", "现状记录：manual 自做的生命周期读数仍是 running");
    assert.notEqual(
      life.canEnterReview,
      archive.state === "reviewable",
      "现状记录：两处放行结论不一致 —— 这正是待裁决点",
    );
    // ③ 真实入口：**当前放行**，原因是既有且已文档化的「仅派发形态不可区分」，
    //    不是本目标引入的缺陷（已用 `git stash` 对照确认：修复前后行为一致）。
    //
    //    机制：manual 写入**不产生** `attempt.results_written(source=subagent/end)` 事件 ⇒
    //    `activity.turn_ended_seen === false` ⇒ `reviewDeliveryBlock` 在
    //    `attemptDeliverySignal` 处认定「无交付意图」⇒ 提前返回 null（`core/ops.ts` 的门禁入口）。
    //    这正是 `docs/dsh-graph-guide.md`「⚠️ 已知不可区分：仅派发就迁 review 不会被拦截」那一格：
    //    主管自做在**可观测事实上**与「纯状态准备」同形（无收尾事件、无 attempt.child_bound 的
    //    subagent 收尾），引擎不敢拦，以免误伤 GUI 拖拽/状态准备路径。
    //
    //    **因此这里不断言「必须拒绝」**（那会是假证据），只如实记录现状。
    const activity = attemptActivityFacts(s.root, s.goal, s.attempt);
    assert.equal(activity.turn_ended_seen, false, "前提：manual 不产生子代理收尾事件 ⇒ 属「仅派发」形态");
    toolTransition(s.root, { goal: s.goal, to: "review" });
    assert.equal(
      loadGoal(findGoalFile(s.root, s.goal)).meta.status,
      "review",
      "现状记录：manual 自做属「仅派发」不可区分形态，/transition 放行（既有已文档化行为）",
    );
    // ④ 候选照实采集（manual 也是执行，不是「无交付」）。
    assert.equal((loadGoal(s.attFile).meta as any).candidate_commit, candidate);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------------------
 * 判据 10-④ + 判据 6：补写缺口只补差额，不用 manual 洗掉异常前文
 * ------------------------------------------------------------------------- */

test("g-696 判据10④ 端到端：异常收尾后主管补写（manual）⇒ 只补差额，异常前文与候选不被洗掉", () => {
  const s = dispatchFixture("g696-e2e-fill");
  try {
    markSharedTree(s.attFile);
    commitInTree(s.ws, "a.txt", "l1\nfill\n", "g696 fill candidate");
    const candidate = git(s.ws, ["rev-parse", "HEAD"]).trim();

    // ① 异常收尾：子代理以 `error` 结束，但写了正文（最容易被「补写」洗掉的形态）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "child-fill", stopReason: "error", text: "子代理崩了前的半段结论：A 已改，B 未验。",
    });
    const before = readDiskVerdict(s.root, s.goal, s.attempt);
    const beforeArchive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.notEqual(beforeArchive.state, "reviewable", "前提：异常收尾不可评审");
    const abnormalFactsBefore = before.txt.includes("phase: aborted") || /state: aborted/.test(before.txt);
    assert.equal(abnormalFactsBefore, true, "前提：落盘文件里如实记着 aborted");

    // ② 主管经**真实工具入口**补写（source=manual）。
    toolWriteResults(s.root, {
      goal: s.goal, attempt: s.attempt,
      text: "主管补充：B 也验完了，异常是环境问题，重新跑过。",
    });

    // ③ 只补差额：既有正文与前文仍在（不得整段消失）。
    const afterText = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    assert.ok(afterText.includes("子代理崩了前的半段结论：A 已改，B 未验。"), "异常前的原文必须仍在（补证不等于抹掉）");
    assert.ok(afterText.includes("主管补充：B 也验完了"), "主管补写的内容必须落盘");
    // ④ 落盘（写入路径）正确保留异常 —— 这一半是**正常**的（g-693 P0③ 的保护生效）。
    const after = readDiskVerdict(s.root, s.goal, s.attempt);
    assert.equal(after.archive.state, "incomplete", "写入路径必须仍判 incomplete（异常不得被 manual 洗掉）");
    assert.equal(after.lifecycle.state?.phase, "aborted", "写入路径必须仍记 aborted");
    // ⑤ 候选不得被本次补写改写（补的是文字，不是交付事实）。
    assert.equal((loadGoal(s.attFile).meta as any).candidate_commit, candidate, "补写不得改写候选");
    // ⑥ 真实入口仍然拦住（门禁看生命周期，而生命周期仍判 aborted）。
    assert.throws(() => toolTransition(s.root, { goal: s.goal, to: "review" }), /拒绝进入 review/);
    assert.equal(loadGoal(findGoalFile(s.root, s.goal)).meta.status, "in_progress");
    //
    // ⑦ **本目标抓到并修掉的第二处 P0**（g-696 P0②，`deriveTurnEnd` 单一推导点）：
    //     修复前 `attemptArchive` 重读路径把 manual 一律当 `completed` ——
    //     磁盘写 `incomplete`、重读却给 `reviewable`，异常被「重读洗白」。
    //     现在读/写共用同一推导，重读必须与落盘一致地**保持** `incomplete`。
    const afterArchive = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(afterArchive.state, "incomplete", "补写不得把异常洗成可评审（重读必须与落盘同结论）");
    assert.equal(afterArchive.state, after.archive.state, "同一份文件：落盘与重读必须给出同一归档结论");
    assert.ok(
      afterArchive.gaps.some((g) => g.code === "abnormal_turn_end"),
      "补写后缺口仍必须点名异常结束（不因 manual 而消失）",
    );
    assert.equal(afterArchive.state, beforeArchive.state, "补写不改写归档状态（不该更宽，也不该更严）");
    // 恢复路径**没有**改写已有证据正文（判据 6）。
    assert.equal(
      attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true }).phase,
      "aborted",
      "生命周期仍判 aborted（补的是文字，不是交付事实）",
    );
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-696 P0② 修复的**正负对照**（`deriveTurnEnd` 单一推导点）
 *
 * 缺陷：写入路径有 g-693 P0③ 的保护（manual 不洗掉异常），重读路径却把 manual 一律当
 * `completed` ⇒ 同一份文件落盘说 `incomplete`、重读说 `reviewable`。
 * 修法：把「结束性质」合成**唯一推导点** `deriveTurnEnd`，写入器与 `attemptArchive` 共用。
 *
 * 负向对照（改坏就会红）：把重读路径改回硬编码 `completed` ⇒ 本段红。
 * 这里用**直接对推导函数施压**的方式给出等价对照：若有人把 manual 分支改回
 * 「无条件 completed」，第一条断言就会失败。
 * ========================================================================== */

test("g-696 P0② 对照：deriveTurnEnd 不让 manual 洗掉异常，也不凭空制造异常", () => {
  const abn = { ...emptyActivity(), turn_ended_seen: true, stop_reason: "error" };
  const none = emptyActivity();
  // ① 负向对照的核心：此前 error ⇒ manual **不得**判 completed（改回硬编码即红）。
  assert.equal(
    deriveTurnEnd({ source: "manual", activity: abn }),
    "abnormal",
    "manual 不得把此前的 error 洗成 completed（若此处变成 completed，说明重读路径又被改回硬编码）",
  );
  // ② 反向不过头：此前无收尾记录 ⇒ manual 是正常收尾（不凭空制造异常）。
  assert.equal(deriveTurnEnd({ source: "manual", activity: none }), "completed");
  // ③ 子代理收尾按本次 stopReason 归类（不受历史影响）。
  assert.equal(deriveTurnEnd({ source: "subagent/end", stopReason: "aborted", activity: none }), "abnormal");
  assert.equal(deriveTurnEnd({ source: "subagent/end", stopReason: "completed", activity: abn }), "completed");
  assert.equal(deriveTurnEnd({ source: "subagent/end", stopReason: null, activity: none }), "indeterminate");
  // ④ 读路径（source=null）以事件流为准，不猜。
  assert.equal(deriveTurnEnd({ source: null, activity: abn }), "abnormal");
  assert.equal(deriveTurnEnd({ source: null, activity: none }), "indeterminate");
  // ⑤ 四种异常停止值一致（宿主闭集），没有任何一个能被 manual 洗白。
  for (const stop of ABNORMAL_STOPS) {
    assert.equal(
      deriveTurnEnd({ source: "manual", activity: { ...emptyActivity(), turn_ended_seen: true, stop_reason: stop } }),
      "abnormal",
      `${stop}：manual 不得把它洗成 completed`,
    );
  }
});

/** 一份「什么都没发生」的活动事实（与 `attemptActivityFacts` 的初值同形）。 */
function emptyActivity() {
  return {
    dispatched_at: null, started: false, last_activity_at: null,
    blocked: false, stop_reason: null, turn_ended_seen: false,
  };
}
