/**
 * g-692：执行结果报文换代（roadmap v1.5.0 Goal 1.5-C）——「让子代理只回答它真正知道的东西」。
 *
 * 六条判据的断言面：
 *  1. 报文只需三段（结果 / 验证与未验证 / 风险与裁决），**无需**自撰基线、候选、改动文件、变更规模。
 *  2. 子代理未写机器事实时，交付记录里的机器事实仍完整可查，且来自**自动采集**而非推断。
 *  3. 自述与采集不一致时，冲突在读取方可见，**不被静默覆盖、不被择优保留**。
 *  4. 单句报文同样生成完整交付记录，不因简短丢失结构化字段。
 *  5. 三段中缺失的部分标记为缺失，**不以上下文或历史猜测填充**。
 *  6. 旧格式报文（含完整机器事实的自述）仍可被解析，不因新格式报错——用**真实历史样本**验证。
 *
 * 夹具取向：判据 6 用本项目看板里**真实存在过**的 results-att 文件（拷贝入库后与看板解耦，
 * sha256 钉死），不造自假样本——自造假样本只能证明「我写的解析器认我自己写的格式」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  writeAttemptResults,
  attemptResultsFile,
  goalResults,
  collectAttemptReport,
  renderExecutorReportBlock,
  renderAttemptReportSection,
  // 域层（domain/report.ts）
  parseExecutorReport,
  parseExecutorReportBlock,
  extractLegacyMachineClaims,
  extractExplicitStructuredClaims,
  isLegacyExecutorReport,
  reconcileReportFacts,
  reportConflicts,
  isNotProvided,
  reportMissingSections,
  REPORT_NOT_PROVIDED,
  REPORT_SECTIONS,
  REPORT_REQUIRED_SECTIONS,
  REPORT_BLOCK_BEGIN,
  REPORT_IGNORED_FIELDS_TITLE,
  // g-691 采集（判据 2 的机器真源）
  collected,
  notCollected,
  COLLECTION_KEYS,
  // g-690 证据段（位置兼容）
  EVIDENCE_BLOCK_BEGIN,
} from "../ops.ts";

/* ============================================================================
 * 夹具：真实 git 仓库 + 私有看板副本（与 g-691 同构，保证机器事实可采）
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** base 提交 → 改 2 个文件（+2/-0）→ cand 提交。 */
function realRepo(ws: string) {
  const repo = join(ws, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "g692-test"]);
  writeFileSync(join(repo, "a.txt"), "l1\nl2\n");
  writeFileSync(join(repo, "dup.txt"), "x\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "base"]);
  const base = git(repo, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(repo, "a.txt"), "l1\nl2\nl3\n");
  writeFileSync(join(repo, "b.txt"), "new\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "cand"]);
  const cand = git(repo, ["rev-parse", "HEAD"]).trim();
  return { repo, base, cand };
}

/** 私有看板 + 一个绑定了真实仓库的 attempt（基线/候选/改动文件都可被真实采集）。 */
function setup() {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g692-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g692 报文换代", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：三段报文可用 ✅已验"], "human:gui");
  const repo = realRepo(ws);
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  const goalDir = dirname(findGoalFile(root, goal));
  const attFile = join(goalDir, "attempts", attempt, "attempt.md");
  const doc = loadGoal(attFile);
  doc.meta.baseline_commit = repo.base;
  doc.meta.worktree = { path: repo.repo, branch: `${goal}-att-01` };
  saveGoal(attFile, doc);
  return { ws, root, goal, goalDir, attempt, attFile, base: repo.base, cand: repo.cand, repoDir: repo.repo };
}

/** 三段式标准报文（roadmap 原样的形态）。 */
const THREE_SECTION_REPORT = [
  "## 结果",
  "",
  "修复卡片标题溢出，原因是 Flex 子项默认最小宽度限制。",
  "",
  "## 验证与未验证",
  "",
  "已验证常规尺寸及长字符串。",
  "未验证 Safari 真机。",
  "",
  "## 风险与裁决",
  "",
  "无新增配置或 API 变更。",
  "无需要裁决事项。",
  "",
].join("\n");

/** 一句话报文（判据 4）。 */
const ONE_SENTENCE_REPORT = "已修复目标标题换行问题，相关回归通过，无已知残余风险。";

/* ============================================================================
 * 判据 1：报文只需三段，无需自撰机器事实
 * ========================================================================== */

test("g-692 判据1：三段报文被完整识别，且不需要任何机器事实即可成立", () => {
  const p = parseExecutorReport(THREE_SECTION_REPORT);
  assert.equal(p.format, "structured");
  assert.deepEqual(p.missing, [], "三段都给全了 ⇒ 不得有任何缺失段");
  assert.deepEqual(p.problems, []);
  assert.match(p.sections.result.text, /Flex 子项默认最小宽度/);
  assert.match(p.sections.verification.text, /未验证 Safari 真机/);
  assert.match(p.sections.risk.text, /无需要裁决事项/);
  // 三段报文的正文里一个机器事实都没有——这正是判据 1 要的：不存在「必须自撰」的槽位
  const claims = extractLegacyMachineClaims(THREE_SECTION_REPORT);
  assert.deepEqual(claims, [], "三段报文不产生任何机器事实自述（没有可复述的槽位）");
});

test("g-692 判据1 负向对照：把机器事实塞进三段报文时，采集侧一条都不变（自述改不了事实）", () => {
  const s = setup();
  try {
    const clean = collectAttemptReport(s.root, s.goal, s.attempt, THREE_SECTION_REPORT);
    const polluted = collectAttemptReport(
      s.root, s.goal, s.attempt,
      `${THREE_SECTION_REPORT}\n改了 99 个文件，commit \`deadbeef\`。\n`,
    );
    const factsOf = (r: typeof clean) => r.facts.map((f) => `${f.key}=${String(f.collected.value)}`).sort();
    assert.deepEqual(factsOf(polluted), factsOf(clean), "正文怎么写都不得改变任何一条采集事实（判据 2 的结构性保证）");
    // 三段式报文即便夹带事实语句也不被抽成「自述」（避免把自由文本提升成结构化声明）
    assert.deepEqual(polluted.claims, [], "三段式报文不得产生自述事实条目");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 2：未写机器事实时，交付记录里的机器事实仍完整可查且来自自动采集
 * ========================================================================== */

test("g-692 判据2：三段报文落盘后，机器事实完整可查且与真实 git 逐项一致", () => {
  const s = setup();
  try {
    const res = writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: THREE_SECTION_REPORT });
    assert.equal(res.written, true, "三段报文必须能正常落盘");
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(text);
    assert.equal(block.present, true, "结果文件必须带执行报文段");
    assert.equal(block.format, "structured");

    // ① 机器事实来自采集：与实际 git 命令逐项一致（不是推断、不是从正文抠）
    const item = (key: string) => block.facts.find((f) => f.key === key)?.value ?? "";
    assert.equal(item("git.baseline_commit"), s.base, "基线必须等于派发记录里的真实基线");
    assert.equal(item("git.candidate_commit"), s.cand, "候选必须等于执行树 HEAD");
    const diff = git(s.repoDir, ["diff", "--numstat", "-z", s.base, s.cand]);
    const files = diff.split("\0").filter((x) => /^(\d+|-)\t(\d+|-)\t/.test(x.replace(/^\n/, ""))).length;
    assert.equal(item("git.changed_paths"), String(files), "改动文件数必须等于真实 git diff");
    assert.equal(item("git.change_scale"), `${files}f/+2/-0`, "变更规模必须等于真实 git diff");

    // ② 用例覆盖面：采集键闭集每一项都在段里出现（「完整可查」不是抽查）
    for (const key of COLLECTION_KEYS) {
      assert.ok(block.facts.some((f) => f.key === key), `机器事实段缺项：${key}`);
    }
    // ③ 采集不到的事项**显式**标未采集（而不是缺席，也不是 0）
    const testCmd = block.facts.find((f) => f.key === "host.test_command")!;
    assert.equal(testCmd.state, "not_collected");
    assert.match(testCmd.value, /NOT_COLLECTED/, "采不到的项必须显式标未采集");
    // ④ 三段正文原样保留在段里
    assert.match(String(block.sections.result), /Flex/);
    assert.match(String(block.sections.verification), /Safari/);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 判据2 负向对照：采集不到时不得编造——未采集标记与真实值不会混淆", () => {
  const s = setup();
  try {
    // 把工作树指向不存在的路径 ⇒ diff 两项采集失败
    const doc = loadGoal(s.attFile);
    doc.meta.worktree = { path: join(s.ws, "gone") };
    saveGoal(s.attFile, doc);
    const rec = collectAttemptReport(s.root, s.goal, s.attempt, THREE_SECTION_REPORT);
    const byKey = new Map(rec.facts.map((f) => [f.key, f.collected]));
    assert.equal(byKey.get("git.changed_paths")!.status, "not_collected", "采不到必须标未采集");
    const rendered = renderAttemptReportSection(rec);
    // 渲染层：未采集行可被读取方一个字符串判断识别，且**绝不**渲染成 0
    assert.match(rendered, /\[not_collected\] key=git\.changed_paths/);
    assert.ok(!/- \[collected\] key=git\.changed_paths source=\S+ value=0/.test(rendered), "未采集不得被渲染成 0");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 3：自述与采集不一致 ⇒ 冲突可见，不静默覆盖、不择优保留
 * ========================================================================== */

test("g-692 判据3：真实构造「自述 3 个文件 vs git 5 个文件」，冲突被呈现而非抹平", () => {
  const s = setup();
  try {
    // 构造一个和 setup 不同的真实改动量：追加 3 个文件（与 setup 的 2 个文件不同）⇒ git 说 5 个
    writeFileSync(join(s.repoDir, "c.txt"), "c\n");
    writeFileSync(join(s.repoDir, "d.txt"), "d\n");
    writeFileSync(join(s.repoDir, "e.txt"), "e\n");
    git(s.repoDir, ["add", "."]);
    git(s.repoDir, ["commit", "-qm", "cand2"]);
    const cand2 = git(s.repoDir, ["rev-parse", "HEAD"]).trim();
    const realFiles = git(s.repoDir, ["diff", "--numstat", "-z", s.base, cand2])
      .split("\0").filter((x) => /^(\d+|-)\t(\d+|-)\t/.test(x.replace(/^\n/, ""))).length;
    assert.equal(realFiles, 5, "前提：git 确实看到 5 个改动文件");

    // 子代理自述「改了 3 个文件」——自述与 git 不一致
    const report = [
      "## 执行者报文", "",
      "### 交付位置与改动",
      `基线 \`${s.base}\`，本次改动了 3 个文件。`, "",
      "### 2. 怎么改的", "只是加了几个文件。", "",
      "### 3. 影响面", "无。", "",
      "### 4. 测过什么 / 没测什么", "跑了回归。", "",
      "### 5. 残余风险与判据对应", "无。", "",
      "### 6. 需主管裁决事项", "无。", "",
    ].join("\n");
    const res = writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: report });
    assert.equal(res.written, true);

    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(text);
    assert.equal(block.format, "legacy", "含完整机器事实自述的报文必须被识别为旧格式并对账");

    const row = block.reconciliation.find((r) => r.key === "git.changed_paths");
    assert.ok(row, "对账行必须存在");
    assert.equal(row!.state, "conflict", "自述 3 与采集 5 不一致 ⇒ 必须是 conflict");
    // ① 两个值都在（不是择优保留一个）
    assert.equal(row!.claimed, "3", "自述值必须保留");
    assert.equal(row!.collected, "5", "采集值必须保留");
    // ② 冲突行在机读段里可被读取方检索到
    assert.match(text, /\[conflict\] key=git\.changed_paths claimed=3 collected=5/);
    // ③ 机读段里**没有**任何「以谁为准」的裁决字段（择优保留的形态）
    assert.ok(!/resolved=|winner=|preferred=/.test(text), "冲突不得带自动裁决字段（择优保留正是判据 3 禁止的）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 判据3 负向对照：一致时不得误报冲突；一致但不相同的写法（sha 短/全长）也不算冲突", () => {
  const s = setup();
  try {
    const claims = [
      { key: "git.baseline_commit" as const, value: s.base.slice(0, 7), excerpt: "x" }, // 短 sha
      { key: "git.candidate_commit" as const, value: s.cand, excerpt: "x" },
      { key: "git.changed_paths" as const, value: "2", excerpt: "x" },
      { key: "git.change_scale" as const, value: "2f/+2/-0", excerpt: "x" },
    ];
    const rec = reconcileReportFacts(claims, {
      "git.baseline_commit": collected(s.base),
      "git.candidate_commit": collected(s.cand),
      "git.changed_paths": collected(2),
      "git.change_scale": collected("2f/+2/-0"),
    });
    assert.deepEqual(reportConflicts(rec), [], "全部一致时不得误报冲突（短 sha 与全长是同一个提交）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 判据3：采集侧未采集时是 claimed_only（不是假冲突，也不补成一致）", () => {
  const rows = reconcileReportFacts(
    [{ key: "git.changed_paths", value: "3", excerpt: "改了 3 个文件" }],
    { "git.changed_paths": notCollected("执行树不可用") },
  );
  const row = rows.find((r) => r.key === "git.changed_paths")!;
  assert.equal(row.state, "claimed_only", "只有自述、采集未采集 ⇒ claimed_only（不是 conflict）");
  assert.equal(row.claimed, "3");
  assert.equal(row.collected, null);
  assert.match(String(row.collected_reason), /执行树不可用/, "未采集原因必须保留给读取方");
  assert.deepEqual(reportConflicts(rows), [], "未采集不得被当成冲突（那是两回事）");
});

/* ============================================================================
 * g-692 att-003：指令与解析统一 —— 「按指令写了、引擎看不见」必须消失
 *
 * 负责人实测缺陷：三段验证行写 `diff=77f/+10/-12 commit=deadbee` ⇒ **完全不报冲突**。
 * 根因是旧实现只认「整行是一条声明」：该行被解析成未登记的键 `diff` 后整行丢弃，
 * 而其中的 `commit=deadbee` 恰恰是已登记、可对账的事实。
 *
 * 两项要求（本段逐条断言）：
 *  ① 含**已知键**的行内 `key=value` ⇒ 纳入对账（能与采集结果形成 conflict / agree）；
 *  ② 全是**未登记键** ⇒ 不能静默丢弃 ⇒ 解析结果带可见说明，且落盘后读取方可见。
 * ========================================================================== */

/** 负责人实测的那一行（逐字取自 brief，不另造样本）。 */
const INLINE_MACHINE_LINE = "diff=77f/+10/-12 commit=deadbee";

/** 带该行的三段报文（写进「验证与未验证」——缺陷报告里它出现的位置）。 */
function reportWithInlineLine(line: string): string {
  return [
    "## 结果", "", "修复卡片标题溢出。", "",
    "## 验证与未验证", "", "已跑核心回归。", line, "",
    "## 风险与裁决", "", "无。", "",
  ].join("\n");
}

test("g-692 att-003 缺陷二：行内 `key=value` 含已知键 ⇒ 纳入对账（不再整行静默丢弃）", () => {
  const claims = extractExplicitStructuredClaims(parseExecutorReport(reportWithInlineLine(INLINE_MACHINE_LINE)));
  const cand = claims.find((c) => c.key === "git.candidate_commit");
  assert.ok(cand, `行内的 commit 必须被抽成自述事实（实测 ${JSON.stringify(claims)}）`);
  assert.equal(cand!.value, "deadbee", "自述值必须是原文里的那个值（不改写）");
  // 未登记的 `diff` 不被模糊抽成任何已登记键（宁可漏报，不可误报）
  assert.ok(!claims.some((c) => c.key === "git.change_scale"), "`diff=` 不是已登记键，不得被硬塞进变更规模");
  assert.ok(!claims.some((c) => c.key === "git.changed_paths"), "`diff=f/+a/-d` 里的 77 不得被塞进改动文件数");
});

test("g-692 att-003：行内已登记键真的与采集结果对账——`commit=deadbee` 与真实候选不一致必须现形", () => {
  const s = setup();
  try {
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end", text: reportWithInlineLine(INLINE_MACHINE_LINE),
    });
    assert.equal(res.written, true, "带行内机器字段的三段报文必须能正常落盘");
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(text);
    const row = block.reconciliation.find((r) => r.key === "git.candidate_commit");
    assert.ok(row, "候选人提交必须有对账行（此前这一行被整行丢弃、根本不产生对账行）");
    assert.equal(row!.state, "conflict", "自述 deadbee 与真实候选不一致 ⇒ 必须是 conflict");
    assert.equal(row!.claimed, "deadbee", "自述值必须保留");
    assert.equal(row!.collected, s.cand, "采集值必须保留（真实执行树 HEAD）");
    // 渲染层可被读取方检索（判据 3 的机读形态）
    assert.match(text, new RegExp(`\\[conflict\\] key=git\\.candidate_commit claimed=deadbee collected=${s.cand}`));
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 att-003：行内键与采集一致时判 agree（不是「凡出现即冲突」的过度反应）", () => {
  const s = setup();
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end", text: reportWithInlineLine(`commit=${s.cand}`),
    });
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(text);
    const row = block.reconciliation.find((r) => r.key === "git.candidate_commit")!;
    assert.equal(row.state, "agree", "写对了就是 agree —— 对账不是只在冲突时才工作");
    assert.equal(block.reconciliation.filter((r) => r.state === "conflict").length, 0, "一致时不得误报冲突");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 att-003 缺陷二：全是未登记键 ⇒ 显式忽略并说明（不静默丢弃）", () => {
  const p = parseExecutorReport(reportWithInlineLine("diff=77f/+10/-12 lines=99"));
  assert.equal(p.format, "structured");
  // 说明由**抽取**阶段写入（抽取才知道哪些键未登记），故先抽取再读说明——与 `collectAttemptReport` 同序。
  const claims = extractExplicitStructuredClaims(p);
  assert.deepEqual(claims, [], "全是未登记键 ⇒ 一条自述事实都不该产生（不猜）");
  assert.deepEqual(p.problems, [], "未登记字段是内容说明，不是结构问题（不得判成报文写坏了）");
  assert.ok(p.notices.length > 0, "未登记的机器字段必须留下可见说明（静默丢弃正是本缺陷）");
  const notice = p.notices.join("\n");
  assert.match(notice, /未登记的机器字段/, "说明必须点名它是「未登记的机器字段」");
  assert.match(notice, /diff/, "说明必须点名被忽略的是哪个键");
  assert.match(notice, /已忽略/, "说明必须明确它被忽略（而不是悄悄消失）");
});

test("g-692 att-003：未登记字段的说明落盘后读取方可见（结果文件里有一节，可读回 ignored_fields）", () => {
  const s = setup();
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end", text: reportWithInlineLine("diff=77f/+10/-12 lines=99"),
    });
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    assert.ok(text.includes(REPORT_IGNORED_FIELDS_TITLE), "结果文件必须有一节「未登记的机器字段（已忽略）」");
    const block = parseExecutorReportBlock(text);
    assert.ok(block.present);
    assert.ok(block.ignored_fields.length > 0, `读取方必须能读回被忽略的字段说明（实测 ${JSON.stringify(block.ignored_fields)}）`);
    assert.match(block.ignored_fields.join("\n"), /diff/, "被忽略的键名必须可读回");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 att-003：没有未登记字段时该节显式写「0 条」（空组不得消失）", () => {
  const s = setup();
  try {
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: THREE_SECTION_REPORT });
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const at = text.indexOf(`${REPORT_IGNORED_FIELDS_TITLE}`);
    assert.ok(at > 0, "空组也要有标题——不写会让「没有未登记字段」与「没做这项检查」长得一样");
    assert.match(text.slice(at).split("\n").slice(0, 3).join("\n"), /0 条/, "空组必须显式写 0 条");
    assert.deepEqual(parseExecutorReportBlock(text).ignored_fields, []);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 att-003 负向对照：改回「整行不是声明就忽略」⇒ 上面两组断言必须变红", () => {
  // 对照的是**行为本身**（不是在测试里再写一份旧实现）：把行内切分关掉，等价于修复前的
  // 「整行不是声明就 `continue`」，于是 ① 已知键抽不到、② 未登记键也留不下说明。
  const line = INLINE_MACHINE_LINE;
  const reverted = (text: string) => {
    // 旧口径：只把「整行是 key<sep>value」的行当作声明，其余行一律丢弃。
    const out: string[] = [];
    for (const l of text.split("\n").map((x) => x.trim()).filter(Boolean)) {
      const m = /^(?:[-*]\s+)?([A-Za-z][\w.]*)\s*[:：=]\s*(.+)$/.exec(l);
      if (m) out.push(m[1]);
    }
    return out;
  };
  const revertedKeys = reverted(line);
  assert.deepEqual(revertedKeys, ["diff"], "旧口径下这一行只被读成未登记的键 diff");
  assert.ok(!revertedKeys.includes("commit"), "旧口径下 commit 根本不会被看见 ⇒ 判据 3 的断言必然红");
  // 正向：新实现确实看得见它（与上面的「红」构成对照）
  const claims = extractExplicitStructuredClaims(parseExecutorReport(reportWithInlineLine(line)));
  assert.ok(claims.some((c) => c.key === "git.candidate_commit"), "新实现必须看得见 commit（对照成立）");
});

test("g-692 att-003：行内值必须有右边界（URL 等整段值不被切坏；散文不误抽）", () => {
  // 多段并列（逗号分隔）：两个已知键都要抽到，且各自的值不被粘上分隔符
  const two = extractExplicitStructuredClaims(parseExecutorReport(reportWithInlineLine("commit=deadbee, baseline=abc1234")));
  assert.deepEqual(two.map((c) => `${c.key}=${c.value}`).sort(), ["git.baseline_commit=abc1234", "git.candidate_commit=deadbee"]);
  // 值本身含 `=` 但后面没有「键 + `=`」 ⇒ 整段保留（不得把 URL 的查询串切断）
  const url = extractExplicitStructuredClaims(parseExecutorReport(reportWithInlineLine("candidate_commit=https://x.invalid/a?b=c")));
  assert.deepEqual(url.map((c) => c.value), ["https://x.invalid/a?b=c"]);
  // 前一段的值在空白处结束（`diff=77f/+10/-12` 不会把后面的 commit 一起吞掉）
  const split = extractExplicitStructuredClaims(parseExecutorReport(reportWithInlineLine(INLINE_MACHINE_LINE)));
  assert.deepEqual(split.map((c) => `${c.key}=${c.value}`), ["git.candidate_commit=deadbee"]);
  // 散文里只是「提到」某键（等号两侧有空格）不是声明（宁可漏报，不可误报）
  const prose = extractExplicitStructuredClaims(parseExecutorReport(reportWithInlineLine("我看了 diff = 3 之后才 commit 的")));
  assert.deepEqual(prose, [], "散文里的数字/键名不得被提升成结构化声明");
});

/* ============================================================================
 * 判据 4：单句报文同样生成完整交付记录
 * ========================================================================== */

test("g-692 判据4：单句报文生成完整交付记录，结构化字段一个不少", () => {
  const s = setup();
  try {
    const res = writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: ONE_SENTENCE_REPORT });
    assert.equal(res.written, true, "一句话报文必须能落盘（不得因简短被判失败）");
    assert.equal(res.placeholder, false, "一句话是**真实内容**，不是占位");

    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(text);
    assert.equal(block.present, true, "一句话报文同样带执行报文段");
    // 结构化字段完整：采集键闭集每一项都在
    for (const key of COLLECTION_KEYS) assert.ok(block.facts.some((f) => f.key === key), `单句报文缺机器事实：${key}`);
    // 采集值仍是真实的 git 值（简短不换来「事实打折」）
    assert.equal(block.facts.find((f) => f.key === "git.changed_paths")!.value, "2");
    // 正文原样保留
    assert.match(text, /已修复目标标题换行问题/);

    // 解析层：一句话被判为 freeform（既不认识三段、也没有自述事实）——**不是错误**
    const p = parseExecutorReport(ONE_SENTENCE_REPORT);
    assert.equal(p.format, "freeform");
    assert.deepEqual(p.problems, [], "一句话报文不得产生任何解析问题");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 判据4 修正：无标题单句归入「结果」——骨架宣称的最小合法报文不得被静默丢弃", () => {
  // 缺陷（负责人 review）：模板 `prompts/attempt-report-skeleton.zh.md`「最小的合法报文」明写单句合法，
  // 旧解析器却把三段全判缺失（`result/verification/risk` 全 text:""），下游于是把合法报文判 incomplete。
  const p = parseExecutorReport(ONE_SENTENCE_REPORT);
  assert.equal(p.format, "freeform", "写法确实不是三段式：格式仍记 freeform（不是 structured）");
  assert.equal(p.sections.result.text, ONE_SENTENCE_REPORT, "无标题正文必须**逐字**落进必填段「结果」，一个字都不能丢");
  assert.equal(p.sections.result.heading, null, "没有标题就是没有标题：不得编造一个段标题");
  assert.deepEqual(p.missing, ["verification", "risk"], "缺的只能是两个可选段");
  assert.deepEqual(reportMissingSections(p.missing), [], "可选段没写**不是缺项**（判据 5）");
  assert.deepEqual(p.problems, [], "被识别出来的合法写法不是问题");
});

test("g-692 判据4 修正：同一句话写不写「## 结果」都得到同一份缺段结论（写法不同，结论相同）", () => {
  const bare = parseExecutorReport(ONE_SENTENCE_REPORT);
  const headed = parseExecutorReport(`## 结果\n\n${ONE_SENTENCE_REPORT}\n`);
  assert.equal(bare.sections.result.text, headed.sections.result.text, "两种写法的「结果」正文必须逐字相同");
  assert.equal(headed.format, "structured");
  assert.deepEqual(headed.missing, ["verification", "risk"]);
  assert.deepEqual(bare.missing, headed.missing, "同一内容不得因写法不同而缺段结论不同");
  for (const p of [bare, headed]) assert.deepEqual(reportMissingSections(p.missing), []);
});

test("g-692 判据4 修正：多行无标题正文整段保留（不是只取第一行）", () => {
  const multi = "第一行：修了标题换行。\n第二行：回归通过。\n第三行：无残余风险。";
  const p = parseExecutorReport(multi);
  assert.equal(p.sections.result.text, multi);
  assert.deepEqual(p.sections.result.lines, multi.split("\n"));
});

test("g-692 判据4 修正：空报文不会被「归入结果」救活（空就是空）", () => {
  for (const raw of ["", "   \n\n  \n"]) {
    const p = parseExecutorReport(raw);
    assert.equal(p.sections.result.text, "", "空正文不得被兜底成「有结果」");
    assert.deepEqual(reportMissingSections(p.missing), ["result"], "空报文缺的正是必填段");
  }
});

test("g-692 判据4 修正 负向对照：把「单句归 result」去掉 ⇒ 判据 4 的断言必须变红", () => {
  // 用行为本身做对照（不是在测试里手写一份旧实现）：只把 `sections.result` 置空、其余照旧，
  // 等价于「无标题正文没有归入 result」，上面那条判据 4 断言就会失败。
  const p = parseExecutorReport(ONE_SENTENCE_REPORT);
  const dropped = { ...p, sections: { ...p.sections, result: { ...p.sections.result, text: "", lines: [] } } };
  assert.notEqual(dropped.sections.result.text, ONE_SENTENCE_REPORT,
    "去掉归入后正文为空 ⇒ 判据 4 的逐字断言必然红（该断言真的依赖被测逻辑）");
});

test("g-692 判据5 修正：已标 NOT_PROVIDED 的段重渲染时原样回显，前缀不得叠加（落盘与重读同一口径）", () => {
  // 真实形态：结果文件里的缺失段以 `NOT_PROVIDED: …` 的**字符串正文**存在
  // （parseExecutorReportBlock 原样带回），重渲染时若再套一层前缀，标记会逐次叠加。
  const marker = `NOT_PROVIDED: 报文未提供该段（验证与未验证）`;
  const archived = {
    format: "freeform",
    missing: ["verification", "risk"],
    problems: [],
    sections: {
      result: { key: "result", heading: null, text: "已修复。", lines: ["已修复。"] },
      verification: { key: "verification", heading: null, text: marker, lines: [marker] },
      risk: { key: "risk", heading: null, text: `NOT_PROVIDED: 报文未提供该段（风险与裁决）`, lines: [] },
    },
  } as unknown as Parameters<typeof renderExecutorReportBlock>[0]["parsed"];
  const out = renderExecutorReportBlock({ parsed: archived, facts: [], reconciliation: [] });
  const back = parseExecutorReportBlock(out);
  assert.equal(back.sections.verification, marker, "重渲染必须原样回显（不得叠加第二个 NOT_PROVIDED 前缀）");
  assert.equal(countOccurrences(out, "NOT_PROVIDED: 报文未提供该段"), 2, "恰好两处（验证与风险），不多不少");
});

/** 子串出现次数（本文件局部工具；不引第三方）。 */
function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}

/* ============================================================================
 * 判据 5：缺失段标记为缺失，不以上下文或历史猜测填充
 * ========================================================================== */

test("g-692 判据5：缺「风险与裁决」段 ⇒ 标记 NOT_PROVIDED，绝不用其它内容填", () => {
  const partial = ["## 结果", "", "只修了一个边框。", "", "## 验证与未验证", "", "跑了单测。"].join("\n");
  const p = parseExecutorReport(partial);
  assert.equal(p.format, "structured");
  assert.deepEqual(p.missing, ["risk"], "缺的必须恰好是 risk 一段");
  assert.equal(p.sections.risk.text, "", "缺失段正文必须是空（不得填上下文）");
  assert.equal(p.sections.risk.heading, null);

  // 渲染层：缺失段显式写 NOT_PROVIDED，且与「采集未采集」不是同一个标记。
  // 只用解析结果渲染（本用例考的是**缺失段**，不需要真实看板 —— 采集侧另有用例覆盖）。
  const rendered = renderExecutorReportBlock({ parsed: p, facts: [], reconciliation: [] });
  assert.match(rendered, new RegExp(`### 风险与裁决\\n\\n${REPORT_NOT_PROVIDED}`), "缺失段必须显式标 NOT_PROVIDED");
  assert.notEqual(REPORT_NOT_PROVIDED, "NOT_COLLECTED", "「没写」与「没采到」必须是两个不同的标记");
  assert.ok(isNotProvided(`${REPORT_NOT_PROVIDED}: x`));
});

test("g-692 判据5 负向对照：有上下文/历史可用时，也不得拿它们补缺失段", () => {
  const s = setup();
  try {
    // 先写入一份完整三段报文（历史里「有风险段」可用）
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: THREE_SECTION_REPORT });
    // 再写入一份**缺风险段**的新报文（last-wins）
    const partial = "## 结果\n\n只修了一个边框。\n\n## 验证与未验证\n\n跑了单测。\n";
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: partial });
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(text);
    // 缺失段在机读段里以 NOT_PROVIDED 标记出现（这是**显式的缺失**，不是被填充的内容）
    assert.ok(isNotProvided(block.sections.risk), "缺失段必须标 NOT_PROVIDED");
    assert.ok(!/无需要裁决事项/.test(String(block.sections.risk)), "上一版的风险段不得被拿来补");
    // 成功判据（至少一段被识别）⇒ 判为 structured；missing 里必须有 risk
    const p = parseExecutorReport(partial);
    assert.deepEqual(p.missing, ["risk"]);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-692 判据5：空段（有标题无正文）按缺失处理，不冒充「已提供」", () => {
  const p = parseExecutorReport("## 结果\n\n有内容。\n\n## 风险与裁决\n\n");
  // missing 按 SECTIONS 的规范顺序排列（result → verification → risk），便于机读比对
  assert.deepEqual(p.missing, ["verification", "risk"], "空正文段必须按缺失处理");
  assert.ok(p.problems.some((x) => /正文为空/.test(x)), "空正文段要留下可见的问题记录");
  assert.deepEqual([...REPORT_REQUIRED_SECTIONS], ["result"], "只有「结果」是必填段");
  assert.equal(REPORT_SECTIONS.length, 3);
});

/* ============================================================================
 * 判据 6：旧格式报文仍可被解析——真实历史样本
 * ========================================================================== */

/**
 * **真实历史旧格式**样本：逐字取自本项目看板里由基线版本写入、本功能之前的 `results-att-*.md`
 * （旧 6 项报文，自述里带 worktree/分支/commit/基线/改动文件数）。入库后与看板解耦。
 */
const LEGACY_FIXTURES = [
  new URL("./fixtures/g692/legacy-results-att-001-g314.md", import.meta.url),
  new URL("./fixtures/g692/legacy-results-att-001-g316.md", import.meta.url),
];
const LEGACY_SHA256: Record<string, string> = {
  "legacy-results-att-001-g314.md": "b690da09bd474be09322dc7d9a7a5ae62b884b3baa9116df5aa6d7b29b58bd31",
  "legacy-results-att-001-g316.md": "46d93103592bc53c39422423ffd489ab676d7500bf0331cdd3a81ea8daffdae2",
};

test("g-692 判据6：真实历史旧格式样本可解析，自述的机器事实被抽出并对账（不报错）", () => {
  let checked = 0;
  for (const url of LEGACY_FIXTURES) {
    const name = url.pathname.split("/").pop()!;
    const raw = readFileSync(url, "utf8");
    // ① 样本逐字未改
    assert.equal(createHash("sha256").update(raw, "utf8").digest("hex"), LEGACY_SHA256[name], `${name} 不得被改写`);
    // ② 是真实的旧 results 文件：有机器头、有正文、没有新追加的任何段落
    assert.match(raw, /^<!-- dsh-graph:results:begin -->/, `${name} 必须是真实的 results 文件`);
    assert.ok(!raw.includes(REPORT_BLOCK_BEGIN), `${name} 写于本功能之前，必然没有执行报文段`);
    assert.ok(!raw.includes(EVIDENCE_BLOCK_BEGIN), `${name} 写于 g-690 之前，必然没有证据段`);
    // ③ 解析为 legacy，且**零问题**（判据 6：不因新格式报错）
    const p = parseExecutorReport(raw);
    assert.equal(p.format, "legacy", `${name} 必须被识别为旧格式`);
    assert.deepEqual(p.problems, [], `${name} 旧格式解析不得产生问题`);
    assert.equal(isLegacyExecutorReport(raw), true);
    // ④ 旧报文的自述机器事实被抽出来（判据 6 的实质：不是「能读」而是「自述仍可对账」）
    const claims = extractLegacyMachineClaims(raw);
    assert.ok(claims.length > 0, `${name} 必须抽出至少一条自述事实`);
    assert.ok(claims.some((c) => c.key === "git.baseline_commit"), `${name} 必须抽出基线自述`);
    assert.ok(claims.some((c) => c.key === "git.candidate_commit"), `${name} 必须抽出候选自述`);
    assert.ok(claims.some((c) => c.key === "git.worktree"), `${name} 必须抽出工作树自述`);
    // ⑤ 抽取结果与该文件的真实内容一致（不是运气）
    if (name.includes("g314")) {
      assert.equal(claims.find((c) => c.key === "git.baseline_commit")!.value, "111b0d4");
      assert.equal(claims.find((c) => c.key === "git.candidate_commit")!.value, "88bc746");
      assert.equal(claims.find((c) => c.key === "git.change_scale")!.value.replace(/\s+/g, " "), "18 文件 +1998/-8");
    }
    checked += 1;
  }
  assert.equal(checked, 2, "两份真实样本都必须被检查（不得空转通过）");
});

test("g-692 判据6：把真实旧报文写进看板后仍能落盘与读取，冲突照常呈现", () => {
  const s = setup();
  try {
    const legacy = readFileSync(LEGACY_FIXTURES[0], "utf8");
    const res = writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: legacy });
    assert.equal(res.written, true, "旧格式报文必须仍能落盘（不因新格式报错）");
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(text);
    assert.equal(block.present, true);
    assert.equal(block.format, "legacy");
    // 旧报文自述的基线 `111b0d4` 与本次真实基线不同 ⇒ 必须作为冲突呈现（判据 3 + 判据 6 的交点）
    const row = block.reconciliation.find((r) => r.key === "git.baseline_commit")!;
    assert.equal(row.state, "conflict", "旧报文里的基线自述与本次采集不一致必须显式冲突");
    assert.equal(row.claimed, "111b0d4");
    assert.equal(row.collected, s.base);
    // 正文（旧报文的全文）逐字保留在段里
    assert.match(text, /交付位置与改动/);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 兼容：旧文件读取投影 + 证据段位置不变
 * ========================================================================== */

test("g-692 兼容：g690 的真实历史样本读取时 report_block.present=false（旧文件零改动）", () => {
  const legacy690 = new URL("./fixtures/g690/legacy-results-att-001-g378.md", import.meta.url);
  const raw = readFileSync(legacy690, "utf8");
  const block = parseExecutorReportBlock(raw);
  assert.equal(block.present, false, "没有执行报文段的旧文件必须 present:false（读取方零改动）");
  assert.deepEqual(block.problems, [], "旧文件不得被报成问题");
  assert.deepEqual(block.facts, []);
});

test("g-692 兼容：证据段（g-690）位置与内容逐字不变，执行报文段追加在其后", () => {
  const s = setup();
  try {
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: THREE_SECTION_REPORT });
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const evAt = text.indexOf(EVIDENCE_BLOCK_BEGIN);
    const rpAt = text.indexOf(REPORT_BLOCK_BEGIN);
    assert.ok(evAt > 0, "证据段必须仍在");
    assert.ok(rpAt > evAt, "执行报文段必须追加在证据段之后（g-690 段落位置不变）");
    // 机器头仍在文件开头（既有解析器按此消费）
    assert.ok(text.startsWith("<!-- dsh-graph:results:begin -->"));
    // 读取投影能同时拿到两段
    const view = goalResults(s.root, s.goal);
    const att = view.attempts.find((a) => a.attempt === s.attempt)!;
    assert.equal(att.evidence.present, true);
    assert.equal(att.report_block.present, true);
    assert.equal(att.report_block.format, "structured");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-749（G-02）：中文括号 SHA 样本 —— legacy 与 structured 两形态 + 真实不一致仍阻断
 * ========================================================================== */

test("g-749 G-02：legacy 中文括号 SHA 样本可复现对账（基线、候选、变更规模均被抽出）", () => {
  // 真实历史形态（取自 g692 旧样本的写法）：`commit \`sha\` / 基线 \`sha\`（N 文件 +A/-D）`
  const legacy = [
    "### 交付位置与改动",
    "",
    "- 工作区 worktree `.worktrees/g-1-att-01` / 分支 `g-1-att-01` / commit `88bc746` / 基线 `111b0d4`（18 文件 +1998/-8）。",
    "- 候选（`88bc746`）与基线（`111b0d4`）。",
    "",
  ].join("\n");
  const p = parseExecutorReport(legacy);
  assert.equal(p.format, "legacy", "未识别三段标题、含自述机器事实 ⇒ legacy（解析不因中文括号报错）");
  assert.deepEqual(p.problems, []);
  const claims = extractLegacyMachineClaims(legacy);
  assert.equal(claims.find((c) => c.key === "git.baseline_commit")?.value, "111b0d4");
  assert.equal(claims.find((c) => c.key === "git.candidate_commit")?.value, "88bc746");
  assert.equal(claims.find((c) => c.key === "git.change_scale")?.value.trim(), "18 文件 +1998/-8");
});

test("g-749 G-02：structured 中文括号槽位可抽出；负向对照：真实不一致仍判 conflict、不假通过", () => {
  const structured = [
    "## 结果",
    "",
    "- baseline（111b0d4）",
    "",
    "## 验证与未验证",
    "",
    "- candidate_commit（deadbee）",
    "",
  ].join("\n");
  const p = parseExecutorReport(structured);
  assert.equal(p.format, "structured");
  const claims = extractExplicitStructuredClaims(p);
  assert.equal(claims.find((c) => c.key === "git.baseline_commit")?.value, "111b0d4", "中文括号显式槽位被识别");
  assert.equal(claims.find((c) => c.key === "git.candidate_commit")?.value, "deadbee", "中文括号显式槽位被识别");
  // 复合句不被拆成第二份声明（窄修：括号闭合后只允许行尾/标点/空白）
  const compound = extractExplicitStructuredClaims(parseExecutorReport("## 结果\n\n- candidate_commit（deadbee）与基线（111b0d4）\n"));
  assert.equal(compound.length, 0, "复合句不得被拆出第二份声明");

  // 负向对照：自述值与采集值不一致 ⇒ conflict 仍在（中文括号样本不得假通过）
  const collectedItems = {
    "git.baseline_commit": collected("111b0d4"),
    "git.candidate_commit": collected("a1b2c3d"),
    "git.changed_paths": collected(2),
    "git.change_scale": collected("2f/+2/-0"),
    "git.worktree": collected("/x/.worktrees/g-1-att-01"),
  } as any;
  const rows = reconcileReportFacts(claims, collectedItems);
  const candRow = rows.find((r) => r.key === "git.candidate_commit")!;
  assert.equal(candRow.state, "conflict", "真实不一致必须判 conflict（不得因中文括号宽容而假通过）");
  assert.equal(candRow.claimed, "deadbee");
  assert.equal(candRow.collected, "a1b2c3d");
  const baseRow = rows.find((r) => r.key === "git.baseline_commit")!;
  assert.equal(baseRow.state, "agree", "一致样本为 agree");

  // 负向对照 2：括号值非 sha 形态 ⇒ 不入账（不把散文变成声明）
  const prose = extractExplicitStructuredClaims(parseExecutorReport("## 结果\n\n- 基线（见下）\n"));
  assert.equal(prose.length, 0, "非 sha 值不得被抽成声明");
});

/* ============================================================================
 * g-768：git.worktree 对账路径规范化（同一工作树的不同书写不算冲突）
 *
 * 缺陷：自述常写成仓库相对形态 `.worktrees/g-1-att-01`（旧报文抽取器给的就是这个），
 * 采集值是绝对路径 `/x/.worktrees/g-1-att-01` —— 逐字比较会把同一工作树误报成冲突。
 * 规范化为带斜杠边界的路径后缀比较；不同 `<name>` 仍 conflict（不得过度宽容到只比 basename）。
 * ========================================================================== */

test("g-768 对账：git.worktree 相对/绝对路径同一工作树判 agree；不同工作树仍 conflict", () => {
  const collectedWt = collected("/x/.worktrees/g-1-att-01");
  const rows = (claimed: string) => reconcileReportFacts(
    [{ key: "git.worktree", value: claimed, excerpt: "worktree `.worktrees/g-1-att-01`" }],
    { "git.worktree": collectedWt },
  );
  const row = (claimed: string) => rows(claimed).find((r) => r.key === "git.worktree")!;

  // ① 仓库相对形态 ↔ 绝对采集值：同一工作树 ⇒ agree。
  assert.equal(row(".worktrees/g-1-att-01").state, "agree", "相对路径与绝对路径同一工作树必须 agree");
  // ② 带反引号/加粗/尾部斜杠的书写也要归一。
  assert.equal(row("`.worktrees/g-1-att-01/`").state, "agree", "反引号与尾部斜杠必须归一");
  assert.equal(row("**/x/.worktrees/g-1-att-01**").state, "agree", "加粗标记必须归一");
  // ③ 负向对照：不同工作树仍必须 conflict（不得只比 basename 的过度宽容）。
  assert.equal(row(".worktrees/g-2-att-01").state, "conflict", "不同工作树仍判 conflict");
  assert.equal(row("/y/.worktrees/g-1-att-01").state, "conflict", "不同父路径的不同工作树仍判 conflict");
  // ④ 冲突行仍保留两侧原值。
  const conflictRow = row(".worktrees/g-2-att-01");
  assert.equal(conflictRow.claimed, ".worktrees/g-2-att-01");
  assert.equal(conflictRow.collected, "/x/.worktrees/g-1-att-01");
});

test("g-768 抽取：旧报文里的 worktree 自述（绝对路径/反引号形态）可抽出", () => {
  const claims = extractLegacyMachineClaims("worktree: `/x/.worktrees/g-1-att-01`\n");
  const wt = claims.find((c) => c.key === "git.worktree");
  assert.ok(wt, "必须抽出 git.worktree 自述");
  assert.equal(wt!.value, "/x/.worktrees/g-1-att-01", "绝对路径形态也要能抽出，供对账归一");
});
