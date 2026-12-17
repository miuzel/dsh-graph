/**
 * g-694：结果归档状态机（roadmap v1.5.0 Goal 1.5-E）。
 *
 * > 目前主管自做轻量改动、截获结果失败等情况，**仍然需要主动补写结果**。
 *
 * 本套件把「不留结果真空」从**纪律**断言成**引擎状态**。六条判据的断言面：
 *
 *  1. 五态各有明确进入条件，且状态只从**原子真源**推导（闭集 + 进入条件 + 真实写入器各态）。
 *  2. 证据不完整 ⇒ `incomplete` 而不是 `reviewable`，且**缺失项可枚举**（槽位化、落盘可读）。
 *  3. **只补差额**：已采集项补写后**逐字不变**（逐字节断言；负向对照见判据 3 段）。
 *  4. **主管自做（无子代理）同样进状态机**：走真实 `writeAttemptResults(source=manual)`，
 *     不调用任何「补写工具」也能拿到归档状态（真实构造，不是声明）。
 *  5. **截获失败**（占位 / 无输出）⇒ 停在 `pending`或`incomplete`，**永不** assembled/reviewable。
 *  6. 状态迁移**不改变已有结果文件正文**：新增归档段是尾部独立段落，正文与前序三段逐字不变。
 *
 * ## 负向对照怎么做真的
 *
 *  - 判据 3：先写一份「部分已采集」的结果，再执行一次补写，断言**已存在的小节逐字节不变**，
 *    并且断言「重填整份」的实现（{@link naiveRefillAll}）会**改变**这些字节 —— 两条断言方向相反，
 *    把实现改成重填整份时第二条立刻变红。
 *  - 判据 5：用**真实写入器**分别产出「占位（无文本）」「子代理异常且无输出」两份结果文件，
 *    断言归档状态不是 assembled/reviewable；再断言偷懒实现（{@link naiveAnyFileIsReviewable}）
 *    会给 reviewable —— 两者结论必须不同。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// g-696 审查：夹具必须用**写入器真正落盘的**标记常量，不能手抄字面量。
// 手抄版本曾在实现漂移时与原实现共享同一错误假设，导致实现错、测试陪跑一起绿
// （本该守住的 run 反而掩盖了缺陷）。改为 import 单一真源后，实现再漂移必红。
import { REPORT_BLOCK_BEGIN, REPORT_BLOCK_END } from "../domain/report.ts";

import {
  init,
  createGoal,
  moveGoal,
  setCriteria,
  transition,
  startAttempt,
  findGoalFile,
  loadGoal,
  saveGoal,
  writeAttemptResults,
  attemptResultsFile,
  attemptLifecycle,
  collectAttemptFacts,
  ATTEMPT_RESULTS_SOURCES,
  // 域层（domain/archive.ts）
  ARCHIVE_STATES,
  ARCHIVE_STATE_LABELS,
  ARCHIVE_STATE_ENTRY_CONDITIONS,
  ARCHIVE_GAPS,
  ARCHIVE_GAP_LABELS,
  ARCHIVE_CODES,
  ARCHIVE_SLOTS,
  ARCHIVE_BLOCK_BEGIN,
  ARCHIVE_BLOCK_END,
  projectArchive,
  isCapturedOutput,
  emptyResultsFacts,
  mergeArchiveFill,
  archiveDelta,
  renderArchiveBlock,
  parseArchiveBlock,
  summarizeArchive,
  notCollectedKeys,
  looksNotCollected,
  attemptArchive,
  // 既有原语（判定口径的同源证据）
  checkDeliveryCompleteness,
  renderEvidenceBlock,
  parseEvidenceBlock,
  renderLifecycleBlock,
  projectLifecycle,
  collected,
  notCollected,
  DELIVERY_GAPS,
  type ArchiveResultsFacts,
  type ArchiveInput,
} from "../ops.ts";

/* ============================================================================
 * 夹具：真实看板 + 真实 git 仓库 + 真实 attempt
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function realRepo(ws: string) {
  const repo = join(ws, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "g694-test"]);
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

function setup(prefix = "g694") {
  const ws = mkdtempSync(join(tmpdir(), `dsh-graph-${prefix}-`));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g694 归档状态机", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：五态可判定 ✅已验"], "human:gui");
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

/** 三段齐备的结果事实（逐用例覆盖某一项以构造缺项）。 */
function facts(over: Partial<ArchiveResultsFacts> = {}): ArchiveResultsFacts {
  return {
    ...emptyResultsFacts(),
    present: true,
    source: "subagent/end",
    actor: "agent:exec",
    evidence_present: true,
    report_present: true,
    lifecycle_present: true,
    ...over,
  };
}

/** 三要素齐备的交付检查结论（判据 1 的单位用例用）。 */
function deliveryOk(over: Partial<Parameters<typeof checkDeliveryCompleteness>[0]> = {}) {
  return checkDeliveryCompleteness({
    baseline_commit: "aaaaaaa1111111111111111111111111111111111",
    candidate_commit: "bbbbbbb2222222222222222222222222222222222",
    transition_legal: true,
    results_present: true,
    results_placeholder: false,
    results_truncated: false,
    results_source: "subagent/end",
    ...over,
  });
}

function input(over: Partial<ArchiveInput> = {}): ArchiveInput {
  return {
    attempt_exists: true,
    results: facts(),
    collected: {},
    delivery: deliveryOk(),
    turn_ended: true,
    // g-696：默认夹具模拟**正常收尾**（stop_reason=completed）。结束性质必须显式给出，
    // 否则「回合结束了但不知为何结束」会被 fail-closed 当作缺项（abnormal_turn_end）。
    turn_end: "completed",
    ...over,
  };
}

/**
 * 判据 3 的**负向对照实现**：重填整份（把 `fill` 里每一段都当成「要重写」）。
 *
 * 这不是产品代码，而是一个**显式建模的偷懒实现**：它不看既存段落，直接把所有段落
 * 重新追加/替换。断言它的输出与 {@link mergeArchiveFill} **不同**，就等于断言
 * 「我们没有变成它」；谁把 mergeArchiveFill 改成重填整份，第一条断言立刻变红。
 */
function naiveRefillAll(text: string, fill: Record<string, string>): string {
  // 偷懒实现：对每个槽位，**先把既有段落删掉**再写新的（这正是「重填整份」的破坏形态）。
  let out = text;
  for (const [slot, body] of Object.entries(fill)) {
    const marks = ARCHIVE_SLOTS[slot];
    if (!marks) continue;
    const begin = out.indexOf(marks.begin);
    const end = out.indexOf(marks.end);
    if (begin !== -1 && end !== -1) {
      out = out.slice(0, begin) + body.trim() + out.slice(end + marks.end.length);
    } else {
      out = `${out.trimEnd()}\n\n${body.trim()}\n`;
    }
  }
  return out;
}

/**
 * 判据 5 的**负向对照实现**：只要结果文件存在就算可评审（忽略占位/无输出）。
 */
function naiveAnyFileIsReviewable(present: boolean): { state: string } {
  return { state: present ? "reviewable" : "pending" };
}

/* ============================================================================
 * 判据 1：五态可判定 + 进入条件明确
 * ========================================================================== */

test("g-694 判据 1：五态闭集与进入条件齐备（不会有第六个没写条件的态）", () => {
  assert.deepEqual([...ARCHIVE_STATES], ["pending", "captured", "assembled", "incomplete", "reviewable"]);
  for (const s of ARCHIVE_STATES) {
    assert.ok(ARCHIVE_STATE_LABELS[s] && ARCHIVE_STATE_LABELS[s].trim().length > 0, `${s} 必须有说明`);
    assert.ok(ARCHIVE_STATE_ENTRY_CONDITIONS[s] && ARCHIVE_STATE_ENTRY_CONDITIONS[s].trim().length > 0, `${s} 必须有进入条件`);
    assert.ok(ARCHIVE_STATE_ENTRY_CONDITIONS[s].length <= 120, `${s} 的进入条件要一句话读完`);
  }
  // 进入条件表与状态闭集一一对应（没有多余的键，也没有漏掉的态）。
  assert.deepEqual(Object.keys(ARCHIVE_STATE_ENTRY_CONDITIONS).sort(), [...ARCHIVE_STATES].sort());
  assert.deepEqual(Object.keys(ARCHIVE_STATE_LABELS).sort(), [...ARCHIVE_STATES].sort());
  // 缺项闭集与文案一一对应。
  assert.deepEqual(Object.keys(ARCHIVE_GAP_LABELS).sort(), [...ARCHIVE_GAPS].sort());
});

test("g-694 判据 1：每个状态都由一组明确的原子事实进入（逐态构造）", () => {
  // pending：无 attempt 记录。
  assert.equal(projectArchive(input({ attempt_exists: false })).state, "pending");
  // pending：有 attempt 但无结果文件。
  assert.equal(projectArchive(input({ results: emptyResultsFacts() })).state, "pending");
  // captured：抓到输出，但三段未组装齐。
  assert.equal(projectArchive(input({ results: facts({ report_present: false }) })).state, "captured");
  // incomplete：三段齐，但 g-693 交付检查不通过。
  assert.equal(projectArchive(input({ delivery: deliveryOk({ results_source: "child_error" }) })).state, "incomplete");
  // assembled：缺项为空但本轮尚未结束 ⇒ 不提前发绿灯。
  assert.equal(projectArchive(input({ turn_ended: false })).state, "assembled");
  // reviewable：缺项为空 + 本轮已结束 + 交付检查通过。
  assert.equal(projectArchive(input()).state, "reviewable");
  // 五态都被覆盖到（本用例不会因为少一个分支而空过）。
  const reached = new Set([
    projectArchive(input({ attempt_exists: false })).state,
    projectArchive(input({ results: emptyResultsFacts() })).state,
    projectArchive(input({ results: facts({ report_present: false }) })).state,
    projectArchive(input({ delivery: deliveryOk({ results_source: "child_error" }) })).state,
    projectArchive(input()).state,
  ]);
  for (const s of ["pending", "captured", "incomplete", "reviewable"]) assert.ok(reached.has(s as any), `未到达 ${s}`);
});

test("g-694 判据 1：状态只从原子真源推导——正文怎么写都不改变结论", () => {
  const base = projectArchive(input());
  // 同一组机器事实，无论「正文」是什么（本函数根本不接收正文）结论恒同。
  const again = projectArchive(input());
  assert.equal(base.state, again.state);
  // `source` 是机器头字段；把它改成占位来源，结论必须**降级**（正文无法把占位救回来）。
  const asPlaceholder = projectArchive(input({ results: facts({ placeholder: true }) }));
  assert.equal(asPlaceholder.state, "pending", "占位来源 ⇒ pending");
  assert.ok(asPlaceholder.state !== base.state, "占位与正常必须可分");
});

test("g-694 判据 1：消费 g-693 判定口径，不另造第二套「完整性」", () => {
  // 本模块的 delivery_gaps 槽位直接来自 checkDeliveryCompleteness 的 gaps（同源）。
  for (const g of DELIVERY_GAPS) {
    const check = checkDeliveryCompleteness({
      baseline_commit: g === "candidate_binding" ? "" : "aaaaaaa1111",
      candidate_commit: "bbbbbbb2222",
      transition_legal: g !== "state_transition",
      results_present: g !== "delivery_record",
      results_placeholder: false,
      results_truncated: false,
      results_source: "subagent/end",
    } as any);
    assert.equal(check.ok, false, `${g} 必须让 g-693 检查不通过`);
    assert.ok(check.gaps.includes(g), `${g} 必须出现在 g-693 的 gaps 里`);
    const v = projectArchive(input({ delivery: check }));
    assert.equal(v.state, "incomplete", `${g} ⇒ 归档 incomplete`);
    const item = v.gaps.find((x) => x.code === ARCHIVE_CODES.DELIVERY_GAPS);
    assert.ok(item, "缺项里有 delivery_gaps 槽位");
    assert.ok(item!.detail.includes(g), `g-693 的 gap 名必须原样进归档缺项详情：${item!.detail}`);
  }
});

/* ============================================================================
 * 判据 2：incomplete 而非 reviewable，且缺失项可枚举
 * ========================================================================== */

test("g-694 判据 2：证据不完整 ⇒ incomplete，且缺失项逐项可枚举（不是一句「不完整」）", () => {
  const v = projectArchive(input({
    results: facts({
      truncated: true,
      report_missing_sections: ["risk"],
      reconciliation_conflicts: ["git.changed_paths"],
    }),
    collected: { "git.baseline_commit": collected("abc"), "host.test_stats": notCollected("宿主未提供测试统计") },
    delivery: deliveryOk({ results_truncated: true, results_source: "child_error" }),
  }));
  assert.equal(v.state, "incomplete", "有缺项就不是 reviewable");
  const codes = v.gaps.map((g) => g.code);
  // 四项缺项全部枚举，且顺序稳定（按闭集）。
  assert.ok(codes.includes(ARCHIVE_CODES.TRUNCATED));
  assert.ok(codes.includes(ARCHIVE_CODES.REPORT_SECTIONS));
  assert.ok(codes.includes(ARCHIVE_CODES.RECONCILIATION_CONFLICT));
  assert.ok(codes.includes(ARCHIVE_CODES.DELIVERY_GAPS));
  // 每个缺项都有非空说明（读取方要能指着某一行说「补这个」）。
  for (const g of v.gaps) assert.ok(g.label && g.label.trim().length > 0, `${g.code} 要有文案`);
  // 详情里带具体键名（可枚举的落点：不是「缺了一些东西」）。
  assert.match(v.gaps.find((g) => g.code === ARCHIVE_CODES.REPORT_SECTIONS)!.detail, /risk/);
  assert.match(v.gaps.find((g) => g.code === ARCHIVE_CODES.RECONCILIATION_CONFLICT)!.detail, /git\.changed_paths/);
  // 能力缺失（宿主没这个通道）**不是**缺项，但必须仍然可见（否则等于静默吞掉）。
  assert.deepEqual(v.capability_absent, ["host.test_stats"]);
  assert.ok(!codes.includes(ARCHIVE_CODES.NOT_COLLECTED), "能力缺失不得计入缺项");
  // delta.missing 与 gaps 恒一致（读取方不会看到两张对不上的清单）。
  assert.deepEqual(v.delta.missing, v.gaps);
});

test("g-694 判据 2：未采集分两种成因——能力缺失不计缺项，取值失败计入", () => {
  // ① 只有能力缺失 ⇒ 不是缺项（否则每个结果都永远 incomplete，状态机退化成噪音）。
  const onlyCapability = projectArchive(input({
    collected: {
      "host.exit_code_capability": notCollected("未探测"),
      "host.test_command": notCollected("未探测"),
      "host.test_stats": notCollected("未探测"),
    },
  }));
  assert.equal(onlyCapability.state, "reviewable", "能力缺失不该把结果判成 incomplete");
  assert.deepEqual(onlyCapability.gaps, []);
  assert.deepEqual(onlyCapability.capability_absent, ["host.exit_code_capability", "host.test_command", "host.test_stats"]);

  // ② 取值失败（通道在、这次没拿到）⇒ 算缺项，且点名到键。
  const realFailure = projectArchive(input({
    collected: { "git.candidate_commit": notCollected("执行树 HEAD 读不到") },
  }));
  assert.equal(realFailure.state, "incomplete");
  const gap = realFailure.gaps.find((g) => g.code === ARCHIVE_CODES.NOT_COLLECTED);
  assert.ok(gap, "取值失败必须计入缺项");
  assert.match(gap!.detail, /git\.candidate_commit/);

  // ③ 两者并存：缺项只报可补的那一项，能力缺失单独列出。
  const both = projectArchive(input({
    collected: {
      "host.test_stats": notCollected("未探测"),
      "git.changed_paths": notCollected("git diff 失败"),
    },
  }));
  assert.equal(both.state, "incomplete");
  assert.match(both.gaps.find((g) => g.code === ARCHIVE_CODES.NOT_COLLECTED)!.detail, /git\.changed_paths/);
  assert.deepEqual(both.capability_absent, ["host.test_stats"]);
});

test("g-694 判据 2：证据完整时缺项为空，状态前进到 reviewable", () => {
  const v = projectArchive(input());
  assert.equal(v.state, "reviewable");
  assert.deepEqual(v.gaps, [], "完整时缺项必须为空");
  assert.deepEqual(v.delta.missing, []);
  assert.equal(v.captured, true);
  assert.equal(v.assembled, true);
});

test("g-694 判据 2：缺项清单落盘后可读回（渲染/解析往返）", () => {
  const v = projectArchive(input({ delivery: deliveryOk({ results_source: "child_error" }) }));
  const block = renderArchiveBlock(v, archiveDelta(v, ["证据段（Facts / Assessment / Decision）", "执行报文段", "执行生命周期段"]));
  const parsed = parseArchiveBlock(block);
  assert.equal(parsed.present, true);
  assert.equal(parsed.state, "incomplete");
  assert.deepEqual(parsed.gaps, [ARCHIVE_CODES.DELIVERY_GAPS]);
  assert.deepEqual(parsed.missing, [ARCHIVE_CODES.DELIVERY_GAPS], "落盘的「需要补充」与 gaps 一致");
  assert.equal(parsed.problems.length, 0, `渲染/解析不得有结构问题：${parsed.problems.join("; ")}`);
  // gap 编码只出现在闭集里（不会写出一个读取方不认识的槽位）。
  for (const g of parsed.gaps) assert.ok((ARCHIVE_GAPS as readonly string[]).includes(g));
});

/* ============================================================================
 * 判据 3：只补差额 —— 已采集项补写后逐字不变（含负向对照）
 * ========================================================================== */

test("g-694 判据 3：补写只补缺失差额，已采集项逐字不变（逐字节断言 + 负向对照）", () => {
  const original = [
    "<!-- dsh-graph:results:begin -->",
    "generated_at: 2026-12-17T00:00:00.000+08:00",
    "goal: g-694",
    "attempt: att-001",
    "<!-- dsh-graph:results:end -->",
    "",
    "## att-001 完成摘要",
    "",
    "<!-- dsh-graph:evidence:begin -->",
    "## 证据分类（Facts / Assessment / Decision）",
    "- [facts] source_key=machine:git attempt=att-001 candidate=a..b collected_at=t key=git.changed_paths value=3",
    "<!-- dsh-graph:evidence:end -->",
    "",
    "## 结果",
    "",
    "已采集的正文：改动 3 个文件。",
    "",
  ].join("\n");
  // 只补**缺失**的两项：报文段与归档段；证据/正文已经存在，必须原样保留。
  // g-696：标记必须与**写入器真正落盘的**标记逐字一致（`executor-report` 而非 `report`），
  // 否则「已存在的段」会被误判成缺失并重复追加 —— 本用例此前手写了不存在的标记，掩盖了该缺陷。
  const fill = {
    report: `${REPORT_BLOCK_BEGIN}\n## 执行报文\n- format: structured\n${REPORT_BLOCK_END}`,
    archive: "<!-- dsh-graph:archive:begin -->\n## 结果归档状态\n\n- state: reviewable\n<!-- dsh-graph:archive:end -->",
    // 已存在的槽位：即便调用方传了内容，也必须被跳过（不重填）。
    evidence: "<!-- dsh-graph:evidence:begin -->\n被篡改的证据\n<!-- dsh-graph:evidence:end -->",
  };
  // ── 槽位标记与**真实写入器**同源自证 ──────────────────────────────────────
  // g-696 审查教训（变异 7）：`ARCHIVE_SLOTS.report` 曾手写 `dsh-graph:report:*`，
  // 而写入器实际落 `dsh-graph:executor-report:*` —— 于是「补差额」会把**已存在**的
  // 报文段当缺失并重复追加。当时 g-694 全绿，因为它的夹具手写了同样的错标记
  // （实现与夹具共享同一个错误假设，一起变绿）。只把夹具改成 import 常量还不够：
  // 实现若退回手写字面量，常量侧仍「对」，两边再次分叉。
  // 故此处直接对**真实写入器落盘的字面字节**断言槽位标记，与常量值无关。
  {
    const probeRoot = mkdtempSync(join(tmpdir(), "dsh-graph-g694-slot-"));
    try {
      init(probeRoot);
      const gid = createGoal(probeRoot, { title: "g-694 槽位自证", actor: "human:test" });
      moveGoal(probeRoot, gid, { to: "standalone", actor: "human:test" });
      setCriteria(probeRoot, gid, ["槽位自证用例"], "human:test");
      const att = startAttempt(probeRoot, gid, { actor: "human:test" });
      const written = writeAttemptResults(probeRoot, {
        goal: gid, attempt: att, source: "manual", actor: "human:test",
        text: "## 结果\n槽位自证：写入器真实产出的字节。",
      } as any);
      const raw = readFileSync(written.file, "utf8");
      // 每个会由写入器落盘的槽位，其 begin/end 标记必须逐字出现在真实产物里。
      // 覆盖**全部**槽位：审查发现手写清单漏了 lifecycle —— 下次新增槽位同样会漏。
      // 用 Object.keys(ARCHIVE_SLOTS) 让新增槽位自动纳入。
      for (const slot of Object.keys(ARCHIVE_SLOTS)) {
        const marks = ARCHIVE_SLOTS[slot];
        assert.ok(marks, `槽位 ${slot} 必须在 ARCHIVE_SLOTS 中登记`);
        if (!marks) continue;
        assert.ok(
          raw.includes(marks.begin),
          `ARCHIVE_SLOTS.${slot}.begin = ${marks.begin} 不在**真实写入器产物**里；`
          + "补写会把它当成缺失并重复追加（g-696 变异 7 的原始缺陷形态）",
        );
        assert.ok(raw.includes(marks.end), `ARCHIVE_SLOTS.${slot}.end 不在真实写入器产物里`);
      }
    } finally {
      rmSync(probeRoot, { recursive: true, force: true });
    }
  }

  const merged = mergeArchiveFill({ text: original, fill });
  assert.deepEqual(merged.filled, ["report", "archive"], "只补了两项");
  assert.deepEqual(merged.skipped.sort(), ["evidence"], "已存在的证据段被跳过");
  // ① 已采集项**逐字节**不变：原文是补写结果的前缀。
  assert.ok(merged.text.startsWith(original), "既有全文（含已采集段与正文）必须是补写结果的前缀");
  assert.equal(merged.text.slice(0, original.length), original, "逐字节相同，不是「差不多」");
  // ② 被跳过的证据段内容确实没被改写。
  assert.ok(!merged.text.includes("被篡改的证据"), "已存在段落绝不被重填");
  // ③ 新补的小节确实进去了。
  assert.ok(merged.text.includes("## 执行报文"));
  assert.ok(merged.text.includes("## 结果归档状态"));

  // ④ **负向对照**：重填整份的实现会改变已采集项的字节 —— 两条结论必须不同。
  const naive = naiveRefillAll(original, fill);
  assert.ok(!naive.startsWith(original), "重填整份会破坏「原文是前缀」这条性质");
  assert.ok(naive.includes("被篡改的证据"), "重填整份会把已存在的证据段改掉");
  assert.notEqual(naive, merged.text, "本实现与偷懒实现必须给出不同结果");
});

test("g-694 判据 3：未登记的补写槽位不猜位置（拒绝而不是插进别人的正文）", () => {
  const original = "## 结果\n\n正文。\n";
  const merged = mergeArchiveFill({ text: original, fill: { "made-up-slot": "x", "": "y" } });
  assert.deepEqual(merged.filled, [], "未登记槽位一律不补");
  assert.equal(merged.text, original, "文本逐字不变");
  // 空内容也不补（不写空段）。
  const empty = mergeArchiveFill({ text: original, fill: { report: "   " } });
  assert.deepEqual(empty.filled, []);
  assert.equal(empty.text, original);
  // 登记的槽位集合是闭集且都带起止标记。
  for (const [k, v] of Object.entries(ARCHIVE_SLOTS)) {
    assert.ok(v.begin.startsWith("<!--") && v.end.startsWith("<!--"), `${k} 必须有起止标记`);
    assert.ok(v.end.includes(k) || k === "evidence" || k === "report" || k === "lifecycle" || k === "archive", `${k} 的标记应可辨识`);
  }
});

test("g-694 判据 3：真实写入器的补写只动缺项——已捕获结果被保留（keepExisting 路径）", () => {
  const s = setup("g694-delta");
  try {
    // 第一次：子代理交付（真实写入器），自带证据/报文/生命周期/归档四段。
    const first = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed",
      text: "## 结果\n\n已采集正文，不得被补写改动。",
    });
    assert.equal(first.written, true);
    const before = readFileSync(first.file, "utf8");
    // 第二次：主管补写（manual）。keepExisting=true ⇒ 既有真实输出**逐字保留**。
    const second = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui",
      text: "补写正文", keepExisting: true,
    });
    assert.equal(second.written, false, "keepExisting 不覆盖已捕获结果");
    const after = readFileSync(first.file, "utf8");
    assert.equal(after, before, "已采集项在补写后逐字不变（整文件逐字节相同）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 4：主管自做（无子代理）同样进状态机（真实构造）
 * ========================================================================== */

test("g-694 判据 4：主管自做走真实写入器自动得到归档状态，无需调用补写工具", () => {
  const s = setup("g694-manual");
  try {
    // 真实构造：**只有主管**写入（source=manual，无子代理、无 childId），
    // 全程**不**调用任何补写工具 —— 归档状态必须自己出现。
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui",
      text: "## 结果\n\n主管自做的轻量改动：更新了一段文案。\n\n## 验证与未验证\n\n已验证：构建通过。\n\n## 风险与裁决\n\n无。",
    });
    assert.equal(res.written, true);
    assert.equal(res.placeholder, false);
    const raw = readFileSync(res.file, "utf8");
    // ① 归档段确实落盘了（自动，不靠人记得调用）。
    assert.ok(raw.includes(ARCHIVE_BLOCK_BEGIN), "主管自做也必须写入归档状态段");
    const block = parseArchiveBlock(raw);
    assert.equal(block.present, true);
    // ② 主管自做被当作「真的抓到了输出」（否则判据 4 等于又回到靠人记着）。
    assert.equal(block.captured, true, "manual 来源必须算捕获（否则主管自做永远 pending）");
    // ③ 三段齐 ⇒ 状态前进（不是停在 pending）。
    assert.ok(["assembled", "incomplete", "reviewable"].includes(block.state as string), `主管自做应前进，实际 ${block.state}`);
    // ④ 走同一个 attempt：机器头 actor 记录了写入者（用于区分自做与子代理）。
    assert.ok(raw.includes("source: manual"));
    assert.ok(raw.includes("actor: human:gui"));
    // ⑤ 与 attemptArchive 的读回结论一致（同一判定入口，不是两套口径）。
    const readBack = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(readBack.state, block.state, "落盘状态与重新读取的状态必须一致");
    assert.ok(["assembled", "incomplete", "reviewable"].includes(readBack.state));
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-694 判据 4：没有 attempt 记录的主管改动 ⇒ pending + no_attempt（引擎指出来，不是假装有结果）", () => {
  const s = setup("g694-noattempt");
  try {
    const v = attemptArchive(s.root, s.goal, "att-999", { transitionLegal: true });
    assert.equal(v.state, "pending");
    assert.deepEqual(v.gaps.map((g) => g.code), [ARCHIVE_CODES.NO_ATTEMPT]);
    assert.match(v.gaps[0].label, /attempt/);
    assert.equal(isCapturedOutput(facts()), true, "对照组：正常事实是捕获的");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/**
 * 回归守卫：**写入时判定的状态必须与事后重读的状态一致**。
 *
 * 为什么单列一条：本目标实现过程中真实踩到过一次 —— 写入时把采集项传成空对象，
 * 于是落盘写 `reviewable`、重读却说 `incomplete`（两套口径）。那正是「结果真空」
 * 换了个形态复发：文件里说齐了，引擎读到不齐。这个用例把它钉死。
 */
test("g-694 判据 4/2 回归：落盘状态与重读状态必须一致（真实写入器 + 真实采集）", () => {
  const s = setup("g694-consistency");
  try {
    // 真实写入：三段齐备的报文，但仍会有「能力缺失」的采集项（宿主未探测）。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui",
      text: "## 结果\n\n改动说明。\n\n## 验证与未验证\n\n已验证构建。\n\n## 风险与裁决\n\n无。",
    });
    const file = attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt);
    const written = parseArchiveBlock(readFileSync(file, "utf8"));
    const reread = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(written.state, reread.state, `落盘 ${written.state} ≠ 重读 ${reread.state}`);
    assert.deepEqual(written.gaps, reread.gaps.map((g) => g.code), "落盘缺项与重读缺项必须一致");
    // 能力缺失在两边都可见（不是「重读才发现」）。
    assert.ok(written.capability_absent.length > 0, "能力缺失必须落盘可见");
    assert.deepEqual(written.capability_absent, reread.capability_absent);
    // 能力缺失不进缺项：即便宿主未探测退出码，也不该让主管自做的结果永远 incomplete。
    assert.ok(!written.gaps.includes(ARCHIVE_CODES.NOT_COLLECTED), "能力缺失不得计入缺项");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 5：截获失败停在 pending/incomplete（含负向对照）
 * ========================================================================== */

test("g-694 判据 5：截获失败（真实写入器产出占位）⇒ pending，永不 assembled/reviewable", () => {
  const s = setup("g694-nooutput");
  try {
    // 真实构造：子代理结束但它**没有**可用的最后一条 assistant 文本 ⇒ 写入器写占位。
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: null,
    });
    assert.equal(res.written, true);
    assert.equal(res.placeholder, true, "无输出必须落成占位");
    const raw = readFileSync(res.file, "utf8");
    const block = parseArchiveBlock(raw);
    assert.equal(block.present, true, "截获失败也要有归档状态（否则又是结果真空）");
    assert.equal(block.state, "pending", `截获失败必须停在 pending，实际 ${block.state}`);
    assert.equal(block.captured, false);
    assert.equal(block.assembled, false);
    assert.ok(block.gaps.includes(ARCHIVE_CODES.NO_OUTPUT), "缺项必须点名 no_output");

    // ④ **负向对照**：偷懒实现（有文件 ⇒ reviewable）会给出相反结论。
    const naive = naiveAnyFileIsReviewable(true);
    assert.equal(naive.state, "reviewable");
    assert.notEqual(naive.state, block.state, "本实现不得把「有文件」当成「可评审」");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-694 判据 5：子代理异常终止且无输出 ⇒ 仍停 pending（不因有文件而前进）", () => {
  const s = setup("g694-abnormal");
  try {
    for (const stop of ["error", "aborted", "max-tokens", "refusal"]) {
      const res = writeAttemptResults(s.root, {
        goal: s.goal, attempt: s.attempt, source: "subagent/end",
        childId: "c1", stopReason: stop, text: null,
      });
      assert.equal(res.placeholder, true);
      const block = parseArchiveBlock(readFileSync(res.file, "utf8"));
      assert.equal(block.state, "pending", `${stop} 且无输出 ⇒ pending，实际 ${block.state}`);
      assert.notEqual(block.state, "assembled");
      assert.notEqual(block.state, "reviewable");
    }
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-694 判据 5：无结果文件 ⇒ pending；异常来源占位一律不算捕获", () => {
  // 域层：无文件。
  assert.equal(projectArchive(input({ results: emptyResultsFacts() })).state, "pending");
  // 管理/异常留痕来源不是子代理输出（与 g-693 同口径）。
  for (const src of ["child_error", "abandon", "detach", "history"]) {
    assert.equal(isCapturedOutput(facts({ source: src })), false, `${src} 不算捕获`);
    assert.equal(projectArchive(input({ results: facts({ source: src }) })).state, "pending");
  }
  // 对照：manual / subagent-end 算捕获。
  assert.equal(isCapturedOutput(facts({ source: "manual" })), true);
  assert.equal(isCapturedOutput(facts({ source: "subagent/end" })), true);
  // 缺失/无值不猜成捕获。
  assert.equal(isCapturedOutput(null), false);
  assert.equal(isCapturedOutput(undefined), false);
});

/* ============================================================================
 * 判据 6：状态迁移不改变已有正文
 * ========================================================================== */

test("g-694 判据 6：归档段追加在既有段落之后，正文与前序三段逐字不变", () => {
  const s = setup("g694-body");
  try {
    const body = "## 结果\n\n正文首句逐字保留。\n\n## 验证与未验证\n\n已验证 focused。\n\n## 风险与裁决\n\n无。";
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: body,
    });
    const raw = readFileSync(res.file, "utf8");
    const iEv = raw.indexOf("<!-- dsh-graph:evidence:begin -->");
    const iRep = raw.indexOf(REPORT_BLOCK_BEGIN);
    const iLife = raw.indexOf("<!-- dsh-graph:lifecycle:begin -->");
    const iArc = raw.indexOf(ARCHIVE_BLOCK_BEGIN);
    assert.ok(iEv > 0, "证据段存在");
    assert.ok(iRep > iEv, "报文段紧随证据段");
    assert.ok(iLife > iRep, "生命周期段紧随报文段（前三段位置逐字不变）");
    assert.ok(iArc > iLife, "归档段追加在生命周期段之后");
    assert.ok(raw.includes(ARCHIVE_BLOCK_END));
    // 正文逐字保留。
    for (const line of body.split("\n")) {
      if (line.trim() === "") continue;
      assert.ok(raw.includes(line), `正文行必须逐字保留：${line}`);
    }
    // 机器头仍在文件开头（既有解析器不受影响）。
    assert.ok(raw.startsWith("<!-- dsh-graph:results:begin -->"));
    // 归档段本身不含正文（判定只写状态与缺项，不重复正文）。
    const block = raw.slice(iArc, raw.indexOf(ARCHIVE_BLOCK_END, iArc));
    assert.ok(!block.includes("正文首句逐字保留"), "归档段不得复制正文");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-694 判据 6：旧结果文件（无归档段）零迁移可读，正文逐字不变", () => {
  const legacy = [
    "<!-- dsh-graph:results:begin -->",
    "generated_at: 2026-01-01T00:00:00.000+08:00",
    "goal: g-694",
    "attempt: att-001",
    "source: subagent/end",
    "placeholder: false",
    "truncated: false",
    "<!-- dsh-graph:results:end -->",
    "",
    "## att-001 完成摘要",
    "",
    "旧文件正文逐字保留。",
    "",
  ].join("\n");
  const parsed = parseArchiveBlock(legacy);
  assert.equal(parsed.present, false, "旧文件无归档段 ⇒ present=false（不报错）");
  assert.equal(parsed.state, null);
  assert.deepEqual(parsed.problems, []);
  // 读取方拿到的是「没有这段」，而不是一个编造的状态。
  assert.equal(summarizeArchive(null), "无归档读数");
  // 补写既有文本时，旧正文仍是前缀（判据 3/6 的共同性质）。
  const merged = mergeArchiveFill({ text: legacy, fill: { archive: renderArchiveBlock(projectArchive(input())) } });
  assert.ok(merged.text.startsWith(legacy), "旧正文逐字不变");
});

test("g-694 判据 6：归档段渲染/解析往返无损，且非法取值不抛错", () => {
  for (const st of ARCHIVE_STATES) {
    const base = projectArchive(input());
    const v = { ...base, state: st };
    const parsed = parseArchiveBlock(renderArchiveBlock(v, { acquired: [], missing: [] }));
    assert.equal(parsed.state, st);
    assert.equal(parsed.problems.length, 0);
  }
  // 缺结束标记 ⇒ 不解析但不抛错。
  const broken = parseArchiveBlock(`${ARCHIVE_BLOCK_BEGIN}\n- state: reviewable\n`);
  assert.equal(broken.present, false);
  assert.ok(broken.problems.length > 0);
  // 非法 state 取值 ⇒ problems 点名，不猜。
  const bad = parseArchiveBlock(`${ARCHIVE_BLOCK_BEGIN}\n- state: nonsense\n${ARCHIVE_BLOCK_END}`);
  assert.equal(bad.present, true);
  assert.equal(bad.state, null);
  assert.ok(bad.problems.some((p) => p.includes("state")));
  // 脏输入一律不抛错。
  assert.equal(parseArchiveBlock(null).present, false);
  assert.equal(parseArchiveBlock(undefined).present, false);
  assert.equal(projectArchive(null).state, "pending");
  assert.equal(projectArchive(undefined).state, "pending");
});

/* ============================================================================
 * 判据 6（续）：与 g-693 的边界 —— 不重叠、不留缝
 * ========================================================================== */

test("g-694 × g-693 边界：生命周期与归档回答两个不同问题，且缺项口径同源", () => {
  const s = setup("g694-boundary");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed",
      text: "## 结果\n\n正文。\n\n## 验证与未验证\n\n已验证。\n\n## 风险与裁决\n\n无。",
    });
    const life = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    const arc = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: true });
    // 生命周期：执行层读数（能进待审 / 停在何处）。
    assert.ok(life.phase === "awaiting_review", `生命周期应可待审，实际 ${life.phase}`);
    // 归档：结果层读数（材料齐不齐）。两者都说「齐」时并不矛盾，但**字段不同**。
    assert.equal(arc.state, "reviewable");
    // 归档不产出 canEnterReview —— 迭代层裁决仍归 g-693 与人工 gate。
    assert.equal((arc as any).canEnterReview, undefined, "归档读数不得冒充「已批准进入待审」");
    // 缺项口径同源：g-693 说缺、归档也说缺，且归档侧能看到同一个 gap 名。
    const bad = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: false });
    assert.equal(bad.canEnterReview, false);
    const arcBad = attemptArchive(s.root, s.goal, s.attempt, { transitionLegal: false });
    assert.equal(arcBad.state, "incomplete");
    const deliveryItem = arcBad.gaps.find((g) => g.code === ARCHIVE_CODES.DELIVERY_GAPS);
    assert.ok(deliveryItem && deliveryItem.detail.includes("state_transition"), "同一个 gap 名必须出现");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 采集面与工具函数（判据 2 的读取面）
 * ========================================================================== */

test("g-694 工具：未采集键清单与采集结果同源（判据 2 的读取面）", () => {
  const items = {
    "git.baseline_commit": collected("abc"),
    "git.changed_paths": collected([]),
    "host.test_command": notCollected("宿主不支持结构化退出码"),
  };
  assert.deepEqual(notCollectedKeys(items), ["host.test_command"]);
  assert.deepEqual(notCollectedKeys(null), []);
  // 「采到空值」不是「未采集」——两者必须可区分。
  assert.equal(projectArchive(input({ collected: { "git.changed_paths": collected([]) } })).state, "reviewable");
  // host.test_command 是能力缺失 ⇒ 不计缺项；换一个真正可补的键才应判 incomplete。
  assert.equal(projectArchive(input({ collected: items })).state, "reviewable");
  assert.equal(
    projectArchive(input({ collected: { ...items, "git.candidate_commit": notCollected("HEAD 读不到") } })).state,
    "incomplete",
  );
  // 未采集标记可辨识。
  assert.equal(looksNotCollected("NOT_COLLECTED: x"), true);
  assert.equal(looksNotCollected("[]"), false);
});

test("g-694：两栏差额（已获取 / 需要补充）与状态判定同源", () => {
  const v = projectArchive(input({ delivery: deliveryOk({ results_source: "detach" }) }));
  const delta = archiveDelta(v, ["证据段（Facts / Assessment / Decision）", "执行报文段", "证据段（Facts / Assessment / Decision）"]);
  assert.deepEqual(delta.acquired, ["执行报文段", "证据段（Facts / Assessment / Decision）"], "去重且排序");
  assert.deepEqual(delta.missing.map((m) => m.code), v.gaps.map((g) => g.code), "需要补充恒等于缺项");
  assert.equal(summarizeArchive(v), `incomplete gaps=${v.gaps.length}`);
});
