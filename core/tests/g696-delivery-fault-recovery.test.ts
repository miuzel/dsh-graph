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
 * ## 端到端（判据 8 / 9 / 10 / 11）**不在本文件**
 *
 * 本文件只测**读取方判定**：给定一份结果/attempt 记录，归档/生命周期/门禁判得对不对。
 * 「从派发到交付」的链路验证在 `g696-real-host-e2e.test.ts`，用 `apply(ctx)` 装配真实宿主、
 * 经 `graph_start_attempt` → 宿主 `subagent/end` → `graph_start_review` → `graph_transition`
 * 驱动。原因见文中对应小节：本文件此前那段「端到端」手改 attempt 元数据、直接调写入器、
 * 人传 `transitionLegal`、用纯比较函数代替评审，**违反了它自己要验证的判据 11**，已整体删除。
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
  writeAttemptResults,
  attemptArchive,
  attemptLifecycle,
  attemptResultsFile,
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
} from "../ops.ts";

// 判据 11（负责人第三次验收整改）：本文件**不再**包含端到端交付用例，因此不再需要
// `transition` / `GraphError` / `webGraphRoute` / `WRITE_MODE_COMMANDS` / `appendEvent` /
// `parseArchiveBlock` / `parseLifecycleBlock` / `attemptActivityFacts` —— 它们原先只服务于
// 已删除的「手改 meta + 直接调写入器 + 人传 transitionLegal」伪端到端段。
// 真实链路见 `g696-real-host-e2e.test.ts`。

/* ============================================================================
 * 夹具：真实看板 + 真实 git 仓库 + 真实 attempt（与 g-694 同构）
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function realRepo(ws: string) {
  const repo = join(ws, "repo");
  // g-756 att-002：不依赖机器全局 init.defaultBranch，显式建 main 分支。
  execFileSync("git", ["init", "-q", repo]);
  git(repo, ["symbolic-ref", "HEAD", "refs/heads/main"]);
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
 * 判据 8 / 9 / 10 的端到端验证 → 已迁至 **真实宿主链路** 套件
 * `core/tests/g696-real-host-e2e.test.ts`
 *
 * ## 为什么必须迁走（负责人第三次验收整改，判据 11）
 *
 * 本文件此处原有一个「版本级端到端」段，自称走真实入口，实际用了四类**替代正式入口**的手段，
 * 恰好违反本 Goal 判据 11 的原文：
 *
 * > 全程不使用手改 attempt 元数据、预置 `transitionLegal=true`、直接调用纯函数等
 * > 替代正式入口的手段。
 *
 * 违规点（已逐条删除，勿再引入）：
 *  1. `markSharedTree()` 直接改 `attempt.md` 的 `meta.worktree = false` —— 被调用 5 次，
 *     其中一次还是**名义上的「隔离场景」**。这让隔离与共享两条路径从未被真正区分验证；
 *  2. 直接调写入器 `writeAttemptResults`，而不是宿主的 `subagent/end` 收尾回调；
 *  3. 人手传 `transitionLegal: true`（状态合法性本应由引擎判定）；
 *  4. 用纯比较函数 `reviewCandidateConsistency` 代替真实评审派发。
 *
 * 当时的辩解是「只调整执行树位置这一项外部环境事实」。**这不成立**：
 * `graph_start_attempt({ worktree: false })` 本来就能直接产生真实形态，而手改路径跳过了
 * `startAttempt` / `prepareAttemptWorktree` 里与 worktree 相关的全部实现（建树分支、路径解析、
 * 基线锚点、主工作树 HEAD 校验），因此**测不到真实行为**。
 *
 * ## 迁到哪了
 *
 * `core/tests/g696-real-host-e2e.test.ts` 用 `apply(ctx)` 装配真实宿主，按
 * `graph_start_attempt` → 宿主 `subagent/start` / `subagent/end` 回调 → `graph_start_review`
 * → `graph_transition` 的完整链路驱动；隔离（`worktree: true`）与共享（`worktree: false`）
 * **由派发参数真正分开**；六类场景的语义断言一条不少，并新增「判据 11 结构守卫」对该套件
 * 源码做静态断言（改回手改手段就会红）。
 *
 * ## 本文件保留什么
 *
 * 上方各段测的是**读取方判定**（给定一份结果/attempt 记录，归档/生命周期/门禁判得对不对），
 * 用真实写入器产物 + 真实读取入口已足够，不涉及「从派发到交付」的链路本身，因此保留不动。
 * 本文件不再包含任何端到端伪造交付。
 * ========================================================================== */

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
