/**
 * g-707 / v1.4.0-F：**收口守卫**（本版本的质量证明）+ 冻结值自动比对。
 *
 * ## 本文件守什么
 *
 * | 守卫 | 要求 | 断言位置 |
 * |---|---|---|
 * | G1 | 无关规则不得注入 | `checkG1NoIrrelevantInjection`（未触发的第三层条件零出现） |
 * | G2 | 相同约束不得重复出现 | `checkG2NoDuplicateConstraints`（按档位语义签名，上下限同时生效） |
 * | G3 | 极简模式不得出现不可用工具指导 | `checkG3NoUnavailableToolGuidance`（真实渲染全文） |
 * | G4 | 不需要返工时不得出现返工纪律 | `checkG4NoReworkDisciplineWhenFresh` |
 * | G5 | 当前任务必须能与历史材料明确区分 | `checkG5CurrentVsHistory`（两种派发形态各一套机制） |
 * | G6 | 权限、隔离、验收边界不得因裁剪丢失 | `checkG6BoundariesPreserved` + core 的五条真源 |
 * | G7 | 中英文语义保持一致 | `checkG7BilingualParity`（en 零汉字 + 七类语义标记对偶） |
 *
 * ## 为什么判定器在 `scripts/g707-prompt-guards.mjs` 而不是本文件里
 *
 * `scripts/measure-execution-prompt.mjs`（真实派发链路）与这里必须用**同一个判定器**，
 * 否则「measure 的 `--json` 说全绿」与「测试说全绿」是两份可以各自漂移的口径。
 * 判定器抽成纯函数后：本文件喂**合规产物**必须绿、喂**注入违规的产物**必须红，
 * measure 用的就是这同一个函数。
 *
 * ## 负向对照的设计（本目标的核心要求）
 *
 * 每条守卫的负向用例都遵循同一个结构：
 *   1. 先断言**正向**产物在该守卫下为绿（证明守卫不是恒红——恒红也是一种空转）；
 *   2. 再对产物做**定向篡改**（注入无关条件 / 复制一条约束 / 写回不可用工具名 / …）；
 *   3. 断言同一判定器对该产物**判红**，并点名具体证据（token / 签名 id / 工具名）。
 *
 * 断言**不替被测代码做事**：不做 trim/归一、不先过滤再断言、不 `includes(caseName)` 式判「点名」，
 * 每条点名都来自判定器结构化输出（`leaked[]` / `over[]` / `offending[]` / `unexpected[]`）。
 *
 * 另有**判定器级空转对照**（`七条守卫判定器不空转` 组）：对**空串**逐条求值，每条排除型守卫都必须判红，
 * 证明这些守卫不是「输入什么都没有就绿」。
 *
 * ## 冻结值自动比对（消除手工抄数漂移）
 *
 * `g-704` 因文档数字靠人抄返工 2 轮。本文件把 `docs/execution-prompt-cost-baseline.md` 的
 * 锚点表与 `measure --json` 的 `standardSnapshot` **双向**绑定：
 *   · 文档里写的数字 == measure 实测（文档不会烂掉）；
 *   · 三档不变式（tier1/tier3 跨档相等、tier2 严格递增）由 measure 自断言（产品不会烂掉）。
 * 解析器在判定器模块里（`parseSnapshotLine` / `parseTableInt`），**不做归一化**，解析失败即红。
 *
 * ## measure 产物的获取（g-707 att-002 修订）
 *
 * att-001 的做法是「读 `G707_MEASURE_JSON`，缺失即 `t.skip`」：全仓没有自动生成该 env 的入口，
 * 于是干净检出下日常层门禁是 `skipped=6` ⇒ 红，且只能靠人工设 env 才「修好」；反向又没有任何
 * commit/资产绑定，旧候选的 JSON 只要数字对就全绿。
 *
 * 现在：① 未设 env 时**测试自己跑 measure**（一次进程内缓存，后续用例复用，约 4 s）；
 * ② 设了 env 就必须通过 `binding{commit, dirty, promptsDigest}` 校验，**过期即判红**。
 * 于是「干净检出下无参 `run-tests` 与 `shakedown` 可绿」与「拒绝过期 JSON」同时成立。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import { formatAttemptPrompt, dropUnavailableWorktreeTools, resolveWorktreeGuide } from "../../dist/index.js";
import {
  DEFAULT_EXECUTION_PROFILE,
  EXECUTION_PROFILES,
  EXECUTION_PROFILE_CORE_ANCHORS,
  EXECUTION_PROFILE_CORE_ITEMS,
  executionTierHeadings,
  missingExecutionProfileCoreItems,
  executionReworkZoneHeadings,
  renderExecutionDiscipline,
  toolFilterForRole,
} from "../ops.ts";
import {
  BILINGUAL_SEMANTIC_MARKERS,
  REWORK_DISCIPLINE_SIGNATURES,
  checkG1NoIrrelevantInjection,
  checkG2NoDuplicateConstraints,
  checkG3NoUnavailableToolGuidance,
  checkG4NoReworkDisciplineWhenFresh,
  checkG5CurrentVsHistory,
  checkG6BoundariesPreserved,
  checkG7BilingualParity,
  computeDeltaPct,
  conditionalPhrases,
  anchorHitLines,
  historyBodyAnchors,
  parseDeltaRow,
  parseTierRow,
  parseMinimalSavesBytes,
  parseMinimalSavesByteClaims,
  sectionText,
  parseSnapshotLine,
  parseTableInt,
  runAllGuards,
  signaturesForProfile,
  signatureLineCount,
  // g-715：G1 期望来自**声明式期望表**（数据），不再是 measure 里的第二份分类逻辑。
  loadG1ExpectationTable,
  resolveG1Expectation,
  checkG1FromExpectationTable,
  CONDITION_KEYS,
} from "../../scripts/g707-prompt-guards.mjs";
import { createMeasurementSession } from "../../scripts/measure-session.mjs";
// g-715 att-002 阻断 4：§7.6.2/§7.6.4/§7.9.8/§7.10.2 的引用数字必须与**生成表**一致。
import { readMeasurement, renderReportTable, renderTotalsTable, writeBackDocument } from "../../scripts/report-prompt-cost.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const asset = (name: string) => readFileSync(join(repoRoot, "prompts", name), "utf8");

/** 极简模式真实放行列表（不手抄：直接问产品）。 */
const MINIMAL_ALLOWED: string[] = (() => {
  const f: any = toolFilterForRole("executor", "minimal");
  return (f?.allow ?? []).map(String);
})();

const ZH_CONDITIONS = conditionalPhrases(asset("execution-conditional.zh.md"));
const EN_CONDITIONS = conditionalPhrases(asset("execution-conditional.en.md"));
const WT_ZH = asset("worktree.zh.md");
const WT_EN = asset("worktree.en.md");

/** 与真实派发同形的渲染入参（S2 形状：隔离目标、无 handoff、无卡片）。 */
const BASE_ARGS = {
  goal: "g-707-probe",
  attempt: "att-001",
  goalRel: ".dsh-graph/versions/v1.4.0/goals/g-707-probe/goal.md",
  attemptBrief: "把执行上下文成本基线里的手工数字改成测试自动比对。",
  acceptanceItems: ["锚点表由 measure 输出比对", "七条守卫各有真实负向对照"],
  targetContext: "## 目标描述\n文档里的冻结数字没有任何测试绑定到实测输出。",
};

function renderZh(extra: Record<string, unknown> = {}): string {
  return formatAttemptPrompt({ ...BASE_ARGS, taskType: "fix", isWorktree: true, worktreeBlock: WT_ZH, cardsSection: "", ...extra });
}

function renderEn(extra: Record<string, unknown> = {}): string {
  return formatAttemptPrompt({
    ...BASE_ARGS,
    taskType: "fix",
    isWorktree: true,
    worktreeBlock: WT_EN,
    cardsSection: "",
    promptLanguage: "en",
    attemptBrief: "Rewire the frozen numbers in the cost baseline to automatic comparison.",
    acceptanceItems: ["anchor table compared against measure output"],
    targetContext: "## Goal description\nThe frozen numbers are not bound to any measured output.",
    ...extra,
  });
}

/**
 * G5 用的通用参数（中英各自的标题与标记）。
 *
 * ⚠️ g-707 att-002：**不再有 `cardBodyInjected`** —— 那是「调用方替判定器做判断」，
 * 复核实证它让「卡片正文抄进 `## 当前任务`」判绿。现在判定器只在产物上做位置断言，
 * 历史材料正文由 `historyBodyAnchors()` **从产物里**结构化成锚点。
 */
const G5_HISTORY_HEADINGS_ZH = ["## 历史卡片", "## 历史 handoff"];
const G5_ARGS_ZH = {
  tier1Heading: executionTierHeadings("zh").tier1,
  tier2Heading: executionTierHeadings("zh").tier2,
  historyHeadings: G5_HISTORY_HEADINGS_ZH,
  referenceMarkers: [executionReworkZoneHeadings("zh").referenceHeading],
  backgroundMarker: "【历史约束·仅供理解，非任务】",
};

/** 从产物里取 G5 的历史正文锚点（与 measure 同一函数，口径不可能漂移）。 */
function g5Anchors(prompt: string): string[] {
  return historyBodyAnchors(prompt, G5_HISTORY_HEADINGS_ZH);
}

const HISTORY_UNIQUE = "G707-CARD-BODY-UNIQUE-9F2A";

/* ==========================================================================
 * 空转对照（先做）：空串上每条排除型守卫都必须判红
 * ========================================================================== */

test("空转对照：七条守卫对空产物不得判绿（排除型断言不得恒真）", () => {
  // 这是本文件**最先**跑的断言：若某个 "不得出现" 守卫在空串上返回 ok，
  // 它就不可能真正依赖被测逻辑 —— 后面所有「合规产物为绿」的证据都会跟着失去意义。
  const empty = "";
  const results: Record<string, boolean> = {
    G1: checkG1NoIrrelevantInjection(empty, { phrases: ZH_CONDITIONS, active: ["isolated"] }).ok,
    G2: checkG2NoDuplicateConstraints(empty, signaturesForProfile("standard")).ok,
    G3: checkG3NoUnavailableToolGuidance(empty, MINIMAL_ALLOWED).ok,
    G4: checkG4NoReworkDisciplineWhenFresh(empty, { rework: true }).ok,
    G5: checkG5CurrentVsHistory(empty, { ...G5_ARGS_ZH, rework: false, historyAnchors: [] }).ok,
    G6: checkG6BoundariesPreserved(empty, {}).ok,
    G7: checkG7BilingualParity({ zh: "", en: "" }).ok,
  };
  // G3 是「产物里不得出现不可用工具」——空产物确实没有工具名，它是唯一的例外；
  // 但它的判别力由 G3 组自己的负向用例证明（写回工具名必红），不需要靠空串兜底。
  // G7 是**对称**判定（zh 有⇔en 有）：空对着空，两侧"一致"在字面上成立。
  // 它的判别力不靠空串，而靠「七类标记在两侧都必须真的出现」这道正向门槛（见 G7 组用例），
  // 以及「中文写进 en 必红」「某类语义丢失必红」两条负向对照。
  const mustBeRed = ["G1", "G2", "G4", "G5", "G6"];
  for (const id of mustBeRed) {
    assert.equal(results[id], false, `${id} 在空产物上必须判红（否则该守卫对任何输入都恒绿）`);
  }
  // G3 在这里必须**为绿**，且这个事实被显式记录：它不是空转，而是 G3 组另有负向证明。
  assert.equal(results.G3, true, "G3 无排除项时对空产物为绿是预期行为（它的判别力由负向用例承担）");
  assert.equal(results.G7, false, "G7 对空产物必须判红（七类语义标记一条都没有 ⇒ 不得判绿）");
  // 全体汇总：空产物上整体必须为红。
  const all = runAllGuards(empty, {
    g1: { phrases: ZH_CONDITIONS, active: ["isolated"] },
    g2: { signatures: signaturesForProfile("standard") },
    g4: { rework: true },
    g5: { ...G5_ARGS_ZH, rework: false, historyAnchors: [] },
    g6: {},
  });
  assert.equal(all.ok, false, "空产物上 runAllGuards 必须整体判红");
  assert.deepEqual(all.failed.sort(), ["G1", "G2", "G4", "G5", "G6"], "汇总必须点名每一条红的守卫");
});

/* ==========================================================================
 * G1：无关规则不得注入
 * ========================================================================== */

test("G1：合规产物里未触发的第三层条件零出现，已触发的必出现", () => {
  const prompt = renderZh();
  // 本样本：隔离目标 ⇒ 只该触发 isolated。
  const r = checkG1NoIrrelevantInjection(prompt, { phrases: ZH_CONDITIONS, active: ["isolated"] });
  assert.equal(r.ok, true, `合规产物必须通过 G1：leaked=${JSON.stringify(r.leaked)} missing=${JSON.stringify(r.missing)}`);
  assert.equal(r.expectedCount, 1);
  // 正向证据：isolated 条目真的在产物里（否则「零注入」可以靠什么都不注入来达成）。
  assert.ok(prompt.includes(ZH_CONDITIONS.isolated.split("\n")[0]), "已触发的 isolated 条件必须真的出现在产物里");
});

test("G1 负向对照：把未触发的条件注入产物 ⇒ 判定器必须点名 leaked", () => {
  const clean = renderZh();
  assert.equal(checkG1NoIrrelevantInjection(clean, { phrases: ZH_CONDITIONS, active: ["isolated"] }).ok, true, "前置：干净产物为绿");
  // 定向注入一个本样本**不可能**触发的条件（并发逻辑）。
  const polluted = formatAttemptPrompt({
    ...BASE_ARGS, taskType: "fix", isWorktree: true, worktreeBlock: WT_ZH, cardsSection: "",
    subagentPromptSection: `## 注入探针\n\n${ZH_CONDITIONS.concurrency}`,
  });
  const r = checkG1NoIrrelevantInjection(polluted, { phrases: ZH_CONDITIONS, active: ["isolated"] });
  assert.equal(r.ok, false, "注入了未触发条件后 G1 必须判红");
  assert.deepEqual(r.leaked, ["concurrency"], "必须点名被注入的那一条，且只点它");
});

test("G1 负向对照：已触发的条件反而没出现 ⇒ 同样判红（缺注入也是红）", () => {
  const prompt = renderZh();
  // 声称 rework 已触发，但产物里没有返工条件 ⇒ 触发链路断了，必须红。
  const r = checkG1NoIrrelevantInjection(prompt, { phrases: ZH_CONDITIONS, active: ["isolated", "rework"] });
  assert.equal(r.ok, false, "声明已触发却未出现必须判红");
  assert.deepEqual(r.missing, ["rework"], "必须点名缺失的那一条");
});

/* ==========================================================================
 * G2：相同约束不得重复出现
 * ========================================================================== */

for (const profile of EXECUTION_PROFILES) {
  test(`G2（profile=${profile}）：该档语义签名各出现恰好一次，无重复`, () => {
    const prompt = renderZh({ executionProfile: profile });
    const sigs = signaturesForProfile(profile);
    assert.ok(sigs && sigs.length > 0, `档位 ${profile} 必须有登记的签名表（否则该档的 G2 恒绿）`);
    const r = checkG2NoDuplicateConstraints(prompt, sigs);
    assert.equal(r.ok, true, `合规产物必须通过 G2：over=${JSON.stringify(r.over)} under=${JSON.stringify(r.under)}`);
    // 空转对照：签名表里的每条签名在这一档都必须**真的存在**（count>0），
    // 否则「没有重复」只是因为根本没有这条约束。
    for (const sig of sigs) {
      assert.ok(r.counts[sig.id] > 0, `签名 ${sig.id} 在 ${profile} 档必须真的出现（实测 ${r.counts[sig.id]}），否则该条恒绿`);
    }
  });
}

/* ─────────────────────────────────────────────────────────────────────────
 * g-708 att-002 阻断 4（顺带修）：`withoutBlock` 的 **minimal / guided（以及 standard）** 必须被覆盖
 *
 * g-707 只测 withBlock 三档，measure 的 S1（`worktree:false`）只在 standard 档走本表 ⇒ 其它格**零覆盖**。
 * 结果：`withoutBlock` 的 `standard=5` 与当时 zh 实测 `4` 不符，从来没人发现；
 * g-708 att-002 改措辞后 `withBlock` 的 minimal/standard 从 9 变 8，也**只有**这条用例才发现得了。
 * 现口径：本表 6 格全部由**真实渲染产物**逐格核对（不是抄表）。
 * ───────────────────────────────────────────────────────────────────────── */
for (const profile of EXECUTION_PROFILES) {
  for (const withBlock of [true, false]) {
    test(`G2 基线表覆盖（profile=${profile}，hasWorktreeBlock=${withBlock}）：worktree 行数 == 签名表的 min/max`, () => {
      // 真实派发形状：有块 = bug + 隔离；无块 = chore + 共享（S1 同形，走 `minor-task` 引导）。
      const guide = withBlock
        ? resolveWorktreeGuide("bug", true, "zh")
        : resolveWorktreeGuide("chore", false, "zh");
      const prompt = formatAttemptPrompt({
        ...BASE_ARGS,
        taskType: withBlock ? "fix" : null,
        isWorktree: withBlock,
        worktreeBlock: guide,
        cardsSection: "",
        executionProfile: profile,
      });
      const sigs = signaturesForProfile(profile, { hasWorktreeBlock: withBlock });
      const sig = sigs!.find((x: any) => x.id === "worktree-isolation")!;
      const actual = signatureLineCount(prompt, "worktree");
      assert.equal(
        actual, sig.min,
        `profile=${profile} hasWorktreeBlock=${withBlock}：实测 worktree 行数 ${actual}，签名表 ${sig.min} ⇒ 表与产物不符（改表或改资产，不要放宽）`,
      );
      // 反向：用该表跑完整 G2 必须为绿，且其余签名逐条存在（不是只有 worktree 一条在动）。
      const r = checkG2NoDuplicateConstraints(prompt, sigs);
      assert.equal(r.ok, true, `G2（withoutBlock=${!withBlock}, ${profile}）必须为绿：${JSON.stringify(r.over.concat(r.under as any))}`);
      for (const s2 of sigs!) {
        assert.ok(r.counts[s2.id] > 0, `签名 ${s2.id} 在 profile=${profile}/hasWorktreeBlock=${withBlock} 必须真的出现`);
      }
      // 负向对照：把表里的 worktree 数字改错，判定器必须立刻点名（证明上面的相等断言真的在承重）。
      const tampered = sigs!.map((x: any) => x.id === "worktree-isolation" ? { ...x, min: x.min + 1, max: x.max + 1 } : x);
      const bad = checkG2NoDuplicateConstraints(prompt, tampered);
      assert.equal(bad.ok, false, "把 worktree 基线改错 1 行后 G2 必须判红（不得恒绿）");
      assert.deepEqual(bad.under.map((u: any) => u.id), ["worktree-isolation"], "必须点名 worktree-isolation 不足");
    });
  }
}

test("G2 基线表本身：withoutBlock 三档数值来自实测（不是抄来的占位）", () => {
  // 直接把表展示出来并逐档与真实产物比对：任何一格漂移都会在这里点名，
  // 而不是等到某次 measure 只有 standard 档时才偶然发现（att-001 正是这样漏掉 standard=5 的）。
  const measured = EXECUTION_PROFILES.map((profile) => {
    const prompt = formatAttemptPrompt({
      ...BASE_ARGS, taskType: null, isWorktree: false,
      worktreeBlock: resolveWorktreeGuide("chore", false, "zh"), cardsSection: "", executionProfile: profile,
    });
    return signatureLineCount(prompt, "worktree");
  });
  const table = EXECUTION_PROFILES.map((p) => signaturesForProfile(p, { hasWorktreeBlock: false })!.find((x: any) => x.id === "worktree-isolation")!.min);
  assert.deepEqual(table, measured, `withoutBlock 三档表 ${JSON.stringify(table)} 与实测 ${JSON.stringify(measured)} 必须一致`);
  // 前置：三档不得同值（否则「表」等于一个常数，覆盖边际失效）。
  assert.ok(new Set(measured).size > 1, "withoutBlock 三档实测不应全同（guided 应高于 minimal/standard）");
});

test("G2 负向对照：把同一条约束再写一遍 ⇒ 判定器必须点名 over", () => {
  const base = renderZh();
  const sigs = signaturesForProfile("standard");
  assert.equal(checkG2NoDuplicateConstraints(base, sigs).ok, true, "前置：干净产物为绿");
  const dupLine = "5. **Timeline 边界**：无论 `supervisor.timeline` 为何值，始终不得调用 `timeline_*`。";
  assert.ok(base.split("\n").some((l) => l.includes("timeline_*")), "前置：原产物里确实已有该约束");
  const polluted = `${base}\n\n${dupLine}\n`;
  const r = checkG2NoDuplicateConstraints(polluted, sigs);
  assert.equal(r.ok, false, "重复写出同一约束后 G2 必须判红");
  assert.deepEqual(r.over.map((o: any) => o.id), ["timeline-mask"], "必须点名被重复的那条签名");
  assert.equal(r.over[0].count, 2, "重复后实测次数必须是 2");
});

test("G2 负向对照：把约束整条删掉 ⇒ 同样判红（不能靠「删干净的约束」降低重复）", () => {
  const base = renderZh();
  const sigs = signaturesForProfile("standard");
  const stripped = base
    .split("\n")
    .filter((line) => !line.includes("evidence: suite=<id>"))
    .join("\n");
  assert.notEqual(stripped, base, "前置：目标约束行确实被删掉了");
  const r = checkG2NoDuplicateConstraints(stripped, sigs);
  assert.equal(r.ok, false, "删掉约束后 G2 必须判红（否则「降低重复」可以靠删约束达成）");
  assert.deepEqual(r.under.map((u: any) => u.id), ["evidence-form"], "必须点名被删空的那条签名");
});

/* ==========================================================================
 * G3：极简模式不得出现不可用工具指导（**主守卫**）
 * ========================================================================== */

test("G3：极简放行列表来自产品、且产物里的 graph_* 全在放行列表内", () => {
  assert.ok(MINIMAL_ALLOWED.includes("graph_report_status"), "极简放行列表必须含 graph_report_status（夹具自证）");
  assert.ok(!MINIMAL_ALLOWED.includes("graph_list_worktrees"), "极简放行列表不得含 graph_list_worktrees（真源口径）");
  const prompt = renderZh();
  const r = checkG3NoUnavailableToolGuidance(prompt, MINIMAL_ALLOWED);
  assert.equal(r.ok, true, `合规产物必须通过 G3：offending=${JSON.stringify(r.offending)}`);
});

test("G3 负向对照（worktree 资产）：写回不可用工具名 ⇒ 判定器必须点名", () => {
  // 历史回归形态：`worktree.zh.md` 第 3 行曾写作「（或 graph_list_worktrees）」。
  const polluted = WT_ZH.replace("核实用 `git worktree list`（或同名的管理工具）。", "核实用 `git worktree list`（或 graph_list_worktrees）。");
  assert.notEqual(polluted, WT_ZH, "前置：替换必须命中（否则本用例空转）");
  assert.ok(polluted.includes("graph_list_worktrees"), "前置：注入的文本确实含不可用工具名");
  const r = checkG3NoUnavailableToolGuidance(polluted, MINIMAL_ALLOWED);
  assert.equal(r.ok, false, "写回不可用工具名后 G3 必须判红");
  assert.deepEqual(r.offending, ["graph_list_worktrees"], "必须点名 graph_list_worktrees");
});

test("G3 负向对照（纪律正文）：真实派发不过滤纪律正文，判定器必须自己抓住它", () => {
  // 这是 g-704 实证的盲区：`dropUnavailableWorktreeTools` 只作用于 worktreeBlock，
  // **纪律正文（renderExecutionDiscipline 产物）不经过该过滤**。
  // 故「过滤函数能摘掉工具名」并不能证明产物干净 —— 判定器必须直接扫全文。
  const disciplineZh = asset("execution-profile-discipline.zh.md");
  const guidedSlice = disciplineZh.split("<!-- dsh-graph:phrase:guided -->")[1].split("<!--")[0];
  // g-708 att-002：guided 第 2 层不再写具体位置步骤（`**只用 shell 命令**` 那段随「具体步骤只由第三层给」
  // 一起移出了纪律正文），故锚点换成 guided 仍然承重的一句「不自行假定、不自行替换它」。
  assert.ok(guidedSlice.includes("不自行假定、不自行替换它"), "前置：guided 片段含该锚点");
  const pollutedSlice = guidedSlice.replace("不自行假定、不自行替换它", "不自行假定、不自行替换它（可用 graph_list_worktrees 先查）");
  assert.notEqual(pollutedSlice, guidedSlice, "前置：替换必须命中");

  // ① 过滤函数本身不区分来源：它对**纪律正文**同样生效（实测：`graph_list_worktrees` 被摘掉）。
  //    这一点必须如实记录 —— 它说明「过滤函数能摘掉工具名」**不足以**证明产物干净，
  //    因为真实派发在 `index.js` 里只把 worktreeBlock 送进该函数，纪律正文根本不过滤。
  //    ⇒ 判据必须落在**渲染产物全文**上，而不是落在过滤函数的返回值上。
  const afterFilter = dropUnavailableWorktreeTools(pollutedSlice, "minimal");
  assert.equal(afterFilter.includes("graph_list_worktrees"), false, "dropUnavailableWorktreeTools 对纪律正文也生效（实测事实，需如实记录）");
  // 过滤后的产物本身不含不可用工具 —— 但这是**喂给过滤函数**的场景，不是真实派发场景。
  assert.equal(checkG3NoUnavailableToolGuidance(afterFilter, MINIMAL_ALLOWED).ok, true, "过滤后的文本确实干净");
  // ② 判定器直接扫正文：必须红。
  const r = checkG3NoUnavailableToolGuidance(pollutedSlice, MINIMAL_ALLOWED);
  assert.equal(r.ok, false, "纪律正文写回工具名后 G3 必须判红");
  assert.deepEqual(r.offending, ["graph_list_worktrees"], "必须点名 graph_list_worktrees");
});

test("G3 负向对照（过滤函数自身）：极简档过滤确实摘掉工具名，非极简档逐字不动", () => {
  // 这条同时是「过滤函数有效」的正向证据与「它只在 minimal 生效」的边界证据，
  // 与上一条合起来说明：**两条防线都在，且各自覆盖不同面**。
  const polluted = WT_ZH.replace("核实用 `git worktree list`（或同名的管理工具）。", "核实用 `git worktree list`（或 graph_list_worktrees）。");
  assert.deepEqual(checkG3NoUnavailableToolGuidance(polluted, MINIMAL_ALLOWED).offending, ["graph_list_worktrees"], "未过滤时必须红");
  const filtered = dropUnavailableWorktreeTools(polluted, "minimal");
  assert.equal(checkG3NoUnavailableToolGuidance(filtered, MINIMAL_ALLOWED).ok, true, "极简档过滤后必须绿");
  assert.equal(dropUnavailableWorktreeTools(polluted, "standard"), polluted, "非极简档必须逐字返回原文本");
});

test("G3 负向对照：timeline_* 属于宿主 mask 边界，任何档都不得点名", () => {
  const r = checkG3NoUnavailableToolGuidance("请先调用 timeline_get 看看计划。", MINIMAL_ALLOWED);
  assert.equal(r.ok, false, "点名 timeline_* 必须判红");
  assert.deepEqual(r.offending, ["timeline_get"], "必须点名 timeline_get");
});

test("G3 负向对照：用户材料排除是逐字替换，框架正文写回工具名仍被判红", () => {
  // ⚠️ g-707 att-003 阻断 5：这条用例在基线上**存在**（`2e6ff1e:core/tests/execution-guards-g707.test.ts:703`），
  // att-002 把它删掉了（直接违反判据 8「不削弱任何既有断言」）。本轮按基线原文恢复。
  //
  // 它守的是「用户材料排除不能变成万能挡箭牌」：用户材料里没有那段工具名时，
  // 逐字替换什么也摘不掉 ⇒ 框架侧命中必须照常报红。
  const brief = "修复极简模式下 prompt 仍提及 graph_write_results 的缺陷。";
  const framework = "【如何核实】核实用 `git worktree list`（或 graph_list_worktrees）。";
  const prompt = `${framework}\n\n${brief}\n`;
  const r = checkG3NoUnavailableToolGuidance(prompt, MINIMAL_ALLOWED, { userMaterial: brief });
  assert.equal(r.ok, false, "框架侧的 graph_list_worktrees 必须判红（排除只摘用户材料原文）");
  assert.deepEqual(r.offending, ["graph_list_worktrees"], "必须点名框架侧的那一个");
  assert.deepEqual(r.beforeExclusion.sort(), ["graph_list_worktrees", "graph_write_results"], "排除前必须两条都可见");

  // 反之：同样的文本，若框架侧不含工具名，排除后必须干净。
  const clean = `【如何核实】核实用 \`git worktree list\`。\n\n${brief}\n`;
  const r2 = checkG3NoUnavailableToolGuidance(clean, MINIMAL_ALLOWED, { userMaterial: brief });
  assert.equal(r2.ok, true, "用户材料里的工具名不得让产物判红");
  assert.deepEqual(r2.beforeExclusion, ["graph_write_results"], "排除前仍可见（可审计）");
});

/* ==========================================================================
 * G4：不需要返工时不得出现返工纪律
 * ========================================================================== */

test("G4：非返工派发不含返工纪律；返工派发必须含（两侧都有判别力）", () => {
  const fresh = renderZh();
  const rFresh = checkG4NoReworkDisciplineWhenFresh(fresh, { rework: false });
  assert.equal(rFresh.ok, true, `非返工产物必须无返工纪律：unexpected=${JSON.stringify(rFresh.unexpected)}`);

  const rework = renderZh({
    handoffSection: "## 历史 handoff\n\n### 已确认失败\n- 前序改写 prompts/ 资产被回退\n",
    handoffFields: {
      failures: "前序改写 prompts/ 资产被回退",
      constraints: "禁止修改 prompts/ 下任何文件",
      baseline: "以 v1.4.0-test 当前 HEAD 为基线",
      verification: "node scripts/measure-execution-prompt.mjs --json 必须退出 0",
      sourceAttempts: ["att-000"],
    },
    reworkCardsSection: "## 历史卡片\n\n- g-707 card #1（digest abc）",
  });
  const rRework = checkG4NoReworkDisciplineWhenFresh(rework, { rework: true });
  assert.equal(rRework.ok, true, "返工派发必须**能**看到返工纪律（否则本守卫在返工样本上恒真）");
  assert.ok(rRework.present.length > 0, "返工派发的返工纪律签名数必须 > 0");
});

test("G4 负向对照：把返工纪律注入非返工派发 ⇒ 判定器必须点名", () => {
  const clean = renderZh();
  assert.equal(checkG4NoReworkDisciplineWhenFresh(clean, { rework: false }).ok, true, "前置：干净产物为绿");
  const polluted = formatAttemptPrompt({
    ...BASE_ARGS, taskType: "fix", isWorktree: true, worktreeBlock: WT_ZH, cardsSection: "",
    subagentPromptSection: `## 注入探针\n\n${ZH_CONDITIONS.rework}`,
  });
  const r = checkG4NoReworkDisciplineWhenFresh(polluted, { rework: false });
  assert.equal(r.ok, false, "注入返工纪律后 G4 必须判红");
  assert.ok(r.unexpected.length >= 2, `必须点名至少两条返工纪律签名（实测 ${JSON.stringify(r.unexpected)}）`);
  assert.ok(r.unexpected.some((s: string) => s.includes("返工")), "点名证据里必须含返工签名本身");
});

test("G4 负向对照：返工派发里**缺**返工纪律 ⇒ 同样判红", () => {
  // 反向：若某次改动把返工纪律整段裁掉，「非返工不得出现」会永远为真。
  const clean = renderZh();
  const r = checkG4NoReworkDisciplineWhenFresh(clean, { rework: true });
  assert.equal(r.ok, false, "声明返工却没有返工纪律必须判红");
});

test("G4 口径边界：定位段的「未提供前序 attempt」不是返工纪律", () => {
  // 这是**必须留痕的口径**：每次派发都带这一行数据标注，若 G4 用宽口径（出现「前序」即红），
  // 正确的产物会全红。这里把它钉成断言，防止后人「顺手把守卫改宽」。
  const fresh = renderZh();
  assert.ok(fresh.includes("前序"), "产物里确实含「前序」字样（定位段的数据标注）");
  assert.equal(checkG4NoReworkDisciplineWhenFresh(fresh, { rework: false }).ok, true, "含「前序」数据标注不得被误判为返工纪律");
});

/* ==========================================================================
 * G5：当前任务必须能与历史材料明确区分
 * ========================================================================== */

test("G5（非返工形态）：卡片正文留在带「非任务」标记的历史段里，不混进纪律段", () => {
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const anchors = g5Anchors(prompt);
  // 锚点是 `{line, context}`（att-003）：`line` 是**行原文**，故按包含判定而不是等值。
  assert.ok(anchors.some((a: any) => a.line.includes(HISTORY_UNIQUE)), `前置：卡片正文必须真的在产物里并被结构化为锚点（实测 ${JSON.stringify(anchors)}）`);
  const r = checkG5CurrentVsHistory(prompt, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors });
  assert.equal(r.ok, true, `非返工形态必须通过 G5：${JSON.stringify(r)}`);
  assert.equal(r.mode, "plain");
});

test("G5 负向对照（复核实证场景）：卡片正文抄进 `## 当前任务` ⇒ 必须判红", () => {
  // 这正是 att-001 的漏洞：保留历史段标记与顺序、把正文抄进第一层，
  // 旧判定器（只查 marker 位置 + 调用方传的布尔）返回 {"ok":true,...}。
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const anchors = g5Anchors(prompt);
  assert.equal(checkG5CurrentVsHistory(prompt, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors }).ok, true, "前置：干净产物为绿");
  const anchor = anchors.find((a: any) => a.line.includes(HISTORY_UNIQUE))!;
  const line = anchor.line;
  assert.ok(line, "前置：必须能从产物里摘出卡片正文行");
  // 抄进**第一层**（`## 当前任务` 之后、第一个二级标题之前）—— 这正是复核报告的形态。
  const briefAt = prompt.indexOf("\n## 本次 attempt");
  assert.ok(briefAt > 0, "前置：能找到 `## 本次 attempt brief/directive` 边界");
  const doctored = `${prompt.slice(0, briefAt)}\n\n${line}${prompt.slice(briefAt)}`;
  assert.equal(doctored.includes("【历史约束·仅供理解，非任务】"), true, "前置：历史段标记仍在（这是旧判定器被绕过的原因）");
  // att-003：锚点集合在抄写后**重新结构化**（生产调用方就是这样做的），
  // 该正文行**仍然在**锚点集合里（不再因为不唯一而被筛掉）。
  const reAnchors = g5Anchors(doctored);
  assert.ok(
    reAnchors.some((a: any) => a.line.includes(HISTORY_UNIQUE)),
    `抄写后该正文行仍必须被结构化为锚点（实测 ${JSON.stringify(reAnchors.map((a: any) => a.line))}）`,
  );
  const r = checkG5CurrentVsHistory(doctored, { ...G5_ARGS_ZH, rework: false, historyAnchors: reAnchors });
  assert.equal(r.ok, false, "卡片正文抄进当前任务后 G5 必须判红");
  assert.equal(r.reason, "history-body-outside-history-zone", "原因必须可定位到位置");
  assert.ok(r.misplaced[0].anchor.includes(HISTORY_UNIQUE), `必须点名被抄的那一行正文（实测 ${JSON.stringify(r.misplaced)}）`);
});

test("G5 负向对照：把历史正文抄进 `## 当前任务` 且**抹掉历史段里的那一份** ⇒ 仍判红", () => {
  // ⚠️ g-707 att-003：这条用例原本钉的是 att-002 的「唯一性过滤」契约
  // （「抄写后该行不再唯一 ⇒ 自动摘锚点摘不到它，故必须由调用方补参」）。
  // 那个契约本身就是阻断 1 的根因：生产调用方不会补参，于是抄写 ⇒ 锚点消失 ⇒ 判绿。
  // 现在改为钉住**正确**的契约：抄写后锚点**仍在**，且**不需要补参**就必须判红。
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const anchors = g5Anchors(prompt);
  const line = anchors.find((a: any) => a.line.includes(HISTORY_UNIQUE))!.line;
  // 抄进第一层（让该行出现 2 次）。
  const briefAt = prompt.indexOf("\n## 本次 attempt");
  const doctored = `${prompt.slice(0, briefAt)}\n\n${line}${prompt.slice(briefAt)}`;
  assert.equal(doctored.split(line).length - 1, 2, "前置：该行在抄写后出现 2 次");
  assert.equal(
    historyBodyAnchors(doctored, G5_HISTORY_HEADINGS_ZH).filter((a: any) => a.line.includes(HISTORY_UNIQUE)).length,
    1,
    "抄写后该行**仍必须**被自动摘成锚点（att-003 修掉的正是「因为看不见所以绿」）",
  );
  // ① 只用「自动摘到」的锚点 ⇒ 结果与会话里那条历史正文无关，不得据此声称「正文在历史区」。
  const blind = checkG5CurrentVsHistory(doctored, { ...G5_ARGS_ZH, rework: false, historyAnchors: [] });
  assert.equal(blind.anchorsSeen.length, 0, "没有锚点时无法声称「正文在历史区」");
  // ② 正确的调用顺序（正常路径）：只用自动摘到的锚点、**不补任何参** ⇒ 必须判红。
  const r = checkG5CurrentVsHistory(doctored, { ...G5_ARGS_ZH, rework: false, historyAnchors: g5Anchors(doctored) });
  assert.equal(r.ok, false, "不补参也必须判红（生产调用方不会补参）");
  assert.equal(r.reason, "history-body-outside-history-zone");
});

test("G5 负向对照：历史卡片整段被删掉 ⇒ 判红（不能靠「删掉背景」通过）", () => {
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const anchors = g5Anchors(prompt);
  assert.equal(checkG5CurrentVsHistory(prompt, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors }).ok, true, "前置：干净产物为绿");
  const doctored = prompt.split(HISTORY_UNIQUE).join("");
  const r = checkG5CurrentVsHistory(doctored, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors });
  assert.equal(r.ok, false, "声明了历史正文却一行不在产物里 ⇒ 必须判红");
  // 可能被判成 `card-body-dropped`（一行都没了）或位置问题；两种都必须红，且**不得**判绿。
  assert.ok(["card-body-dropped", "history-body-outside-history-zone"].includes(String(r.reason)), `原因必须可定位（实测 ${r.reason}）`);
});

test("G5（返工形态）：卡片正文不进产物，只留摘要；参考区必须在第二层之前", () => {
  const prompt = renderZh({
    cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n`,
    reworkCardsSection: "## 历史卡片\n\n- g-707 card #1（digest abc）",
    handoffSection: "## 历史 handoff\n\n### 已确认失败\n- 前序被回退\n",
    handoffFields: {
      failures: "前序被回退", constraints: "禁止改 prompts/", baseline: "以 v1.4.0-test 为基线",
      verification: "measure 退出 0", sourceAttempts: ["att-000"],
    },
  });
  assert.equal(prompt.includes(HISTORY_UNIQUE), false, "返工形态必须剥离卡片正文（这是 1.4-D 的机制）");
  assert.ok(prompt.includes("digest abc"), "返工形态必须保留卡片摘要（可定位）");
  const r = checkG5CurrentVsHistory(prompt, { ...G5_ARGS_ZH, rework: true, historyAnchors: g5Anchors(prompt) });
  assert.equal(r.ok, true, `返工形态必须通过 G5：${JSON.stringify(r)}`);
  assert.equal(r.mode, "rework");
});

test("G5 负向对照：非返工形态丢掉「非任务」标记 ⇒ 判红", () => {
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const anchors = g5Anchors(prompt);
  assert.equal(checkG5CurrentVsHistory(prompt, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors }).ok, true, "前置：带标记时为绿");
  // 改坏：把标记换掉（模拟「历史段不再声明自己不是任务」）。
  const polluted = prompt.replace("【历史约束·仅供理解，非任务】", "【补充材料】");
  assert.notEqual(polluted, prompt, "前置：替换必须命中");
  const r = checkG5CurrentVsHistory(polluted, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors });
  assert.equal(r.ok, false, "丢掉「非任务」标记后 G5 必须判红");
  assert.equal(r.reason, "history-marker-missing", "必须给出可定位的原因");
});

test("G5 负向对照：历史段跑到纪律段之后 ⇒ 判红", () => {
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const anchors = g5Anchors(prompt);
  const tier2 = executionTierHeadings("zh").tier2;
  // 把「历史卡片」整块挪到第二层之后（模拟装配顺序被改坏）。
  const markIdx = prompt.indexOf("【历史约束·仅供理解，非任务】");
  const blockStart = prompt.lastIndexOf("\n## 历史卡片", markIdx);
  assert.ok(blockStart >= 0 && markIdx > blockStart, "前置：能找到历史卡片块边界");
  const tier2Idx = prompt.indexOf(tier2);
  const block = prompt.slice(blockStart, tier2Idx);
  const moved = prompt.slice(0, blockStart) + prompt.slice(tier2Idx) + block;
  const r = checkG5CurrentVsHistory(moved, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors });
  assert.equal(r.ok, false, "历史段跑到第二层之后必须判红");
  // 挪动后历史正文与「非任务」标记都落在第二层之后 ⇒ 位置断言先命中；
  // 无论哪一条先命中，都必须**判红且可归因**（不得静默变绿）。
  assert.ok(
    ["history-zone-after-tier2", "history-body-outside-history-zone"].includes(String(r.reason)),
    `必须给出可定位的原因（实测 ${r.reason}）`,
  );
});

test("G5 负向对照：返工形态把卡片正文注回产物 ⇒ 判红", () => {
  const prompt = renderZh({
    cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n`,
    reworkCardsSection: "## 历史卡片\n\n- g-707 card #1（digest abc）",
    handoffSection: "## 历史 handoff\n\n### 已确认失败\n- 前序被回退\n",
    handoffFields: {
      failures: "前序被回退", constraints: "禁止改 prompts/", baseline: "基线", verification: "v", sourceAttempts: ["att-000"],
    },
  });
  // 模拟 1.4-D 之前的行为：正文跑进历史段之外（这里放在末段之后，即不在任何历史区内）。
  const polluted = `${prompt}\n\n${HISTORY_UNIQUE}\n`;
  const r = checkG5CurrentVsHistory(polluted, { ...G5_ARGS_ZH, rework: true, historyAnchors: [HISTORY_UNIQUE] });
  assert.equal(r.ok, false, "返工形态注入卡片正文必须判红");
  assert.equal(r.reason, "history-body-outside-history-zone");
});

/* ==========================================================================
 * G5 生产路径（g-707 att-003 阻断 1）：锚点**不得**依赖唯一性
 *
 * att-002 的 `historyBodyAnchors` 只把「全文唯一」的行收作锚点。而复核报告的形态正是
 * 「同一行出现第二次」—— 于是唯一性过滤恰好把唯一的证据筛掉，判定器「看不见 ⇒ 判绿」。
 * 下面三条用例分别钉住：① 锚点不再因重复而丢失；② 重复后仍判红；③ 同形行不误红。
 * ========================================================================== */

test("G5 生产路径：正文被抄第二份后，锚点**不得**被唯一性过滤掉（阻断 1 根因）", () => {
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const before = g5Anchors(prompt).filter((a: any) => a.line.includes(HISTORY_UNIQUE));
  assert.equal(before.length, 1, `前置：干净产物里该正文行必须被结构化为 1 条锚点（实测 ${JSON.stringify(before)}）`);
  // 抄进第一层 ⇒ 该行在全文出现 2 次。
  const briefAt = prompt.indexOf("\n## 本次 attempt");
  const doctored = `${prompt.slice(0, briefAt)}\n\n${HISTORY_UNIQUE}${prompt.slice(briefAt)}`;
  assert.equal(doctored.split(HISTORY_UNIQUE).length - 1, 2, "前置：抄写后该行必须出现 2 次");
  const after = g5Anchors(doctored).filter((a: any) => a.line.includes(HISTORY_UNIQUE));
  // 这是 att-002 的致命缺陷所在：旧实现此处返回 []（"不唯一 ⇒ 不是锚点"）。
  assert.equal(after.length, 1, `重复后该正文行**仍必须是锚点**（实测 ${JSON.stringify(after.map((a: any) => a.line))}）`);
});

test("G5 生产路径负向：不补任何参、只用自动摘到的锚点，抄正文后也必须判红（阻断 1）", () => {
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  // 抄的必须是**该正文行的整行原文**（锚点按整行相等匹配，故带 `- ` 前缀）。
  // 早期这处抄的是不带前缀的裸标记 ⇒ 整行匹配不到 ⇒ 用例「红得莫名其妙」且覆盖不到真实形态。
  const bodyLine = g5Anchors(prompt).find((a: any) => a.line.includes(HISTORY_UNIQUE))!.line;
  assert.ok(bodyLine.startsWith("- "), `前置：锚点必须是整行原文（实测 ${JSON.stringify(bodyLine)}）`);
  // 注意：这里**不**像 att-002 那条用例那样「把被抄行显式补回锚点集合」。
  // 调用方就是生产调用方：抄写后重新结构化成锚点，然后直接判。
  const briefAt = prompt.indexOf("\n## 本次 attempt");
  const doctored = `${prompt.slice(0, briefAt)}\n\n${bodyLine}${prompt.slice(briefAt)}`;
  const anchors = g5Anchors(doctored);
  const r = checkG5CurrentVsHistory(doctored, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors });
  assert.equal(r.ok, false, "抄正文进 `## 当前任务` 后，正常路径必须判红（不得因为「看不见」而绿）");
  assert.equal(r.reason, "history-body-outside-history-zone", "原因必须可定位到位置");
  assert.ok(
    r.misplaced.some((m: any) => String(m.anchor).includes(HISTORY_UNIQUE)),
    `必须点名被抄的那一行正文（实测 ${JSON.stringify(r.misplaced)}）`,
  );
});

test("G5 口径边界（如实记录）：逐字同形的框架行与卡片正文行，位置断言**无法区分**", () => {
  // 复核对「放开唯一性」提出的残余风险是**真实的**，本用例把它如实钉成一条可复核的口径边界，
  // 而不是假装它不存在。构造最坏形态：历史段里的正文行与纪律段里某行**逐字同形**。
  //
  // 为什么接受这个边界：
  //   ① 判据要求「当前任务必须能与历史材料明确区分」，而「两处逐字相同」在**文本层**
  //      就是不明确 —— 报红是**正确的**从严，不是误报；
  //   ② 真实卡片正文是**材料内容**（路径 / 约束 / id / 失败描述），纪律正文是**管理要求**，
  //      两者逐字相同在真实数据里不成立；S4 的真实卡片正文实测在整篇产物里**只出现一次**
  //      （`anchorHitLines` 实测 `[49]/[50]/[54]/[55]` 各一处）；
  //   ③ 真正的框架行**进不了锚点集合**（`isHistoryBodyLine` 排除），故它们不会被误当作正文。
  //
  // 若将来真有「卡片里原样引用了纪律句」的合法场景，正确的修法是**改数据**
  // （卡片引用该句时带上引用标记），而不是放宽守卫 —— 放宽守卫正是本轮返工的起因。
  const bodyLine = "- 复核要求先对齐冻结字节，再改文档口径。";
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- 卡片前言行 A\n${bodyLine}\n- 卡片尾声行 B\n` });
  const tier2 = executionTierHeadings("zh").tier2;
  assert.ok(prompt.includes(tier2), "前置：产物必须含第二层标题");
  const withTwin = prompt.replace(tier2, `${tier2}\n\n${bodyLine}`);
  assert.notEqual(withTwin, prompt, "前置：同形行的注入必须命中");
  assert.equal(withTwin.split(bodyLine).length - 1, 2, "前置：该行在全文必须出现 2 次");
  const r = checkG5CurrentVsHistory(withTwin, { ...G5_ARGS_ZH, rework: false, historyAnchors: g5Anchors(withTwin) });
  // 如实断言当前行为：**从严判红**（这是有意为之的口径，不是 bug）。
  assert.equal(r.ok, false, "逐字同形时守卫从严判红（这是已知且接受的口径边界）");
  assert.equal(r.reason, "history-body-outside-history-zone");
  // 对照：把纪律段那一处改成**非逐字**（加了前缀）⇒ 必须绿，证明判红的唯一原因就是「逐字同形」。
  const modified = prompt.replace(tier2, `${tier2}\n\n（纪律）${bodyLine}`);
  assert.notEqual(modified, prompt, "前置：改写必须命中");
  const ok = checkG5CurrentVsHistory(modified, { ...G5_ARGS_ZH, rework: false, historyAnchors: g5Anchors(modified) });
  assert.equal(ok.ok, true, `非逐字同形必须判绿（证明上面那条红的唯一原因是「逐字同形」）：${JSON.stringify(ok.misplaced)}`);
});

test("G5 锚点构造：框架说明行与摘要行不得被当作「历史材料正文」", () => {
  // 阻断 2 的根因就在这条口径上：`--plant-card-body-in-current` 曾经抄的是
  // 「本段不改变本次任务，仅解释候选为何如此设计。」（框架行）。
  const prompt = renderZh({
    cardsSection: `## 已收集上下文卡片成果\n\n- **样本卡片 1**（id=card-aaa，status=reviewed，digest=bbb）\n\n## 真标题\n\n- 真正文行一条，用于锚点。\n`,
  });
  const lines = g5Anchors(prompt).map((a: any) => a.line);
  for (const frame of [
    "【历史约束·仅供理解，非任务】",
    "本段不改变本次任务，仅解释候选为何如此设计。",
    "## 已收集上下文卡片成果",
  ]) {
    assert.equal(lines.some((l: string) => l === frame), false, `框架行不得成为锚点：${frame}`);
  }
  assert.equal(
    lines.some((l: string) => /^-\s*\*\*样本卡片\s*\d+\*\*/.test(l)),
    false,
    "卡片摘要行（只含 id/status/digest）不得成为锚点",
  );
  assert.ok(lines.some((l: string) => l.includes("真正文行一条")), "真实正文行必须成为锚点");
});

test("G5 锚点命中：`anchorHitLines` 按**整行相等**判出现，且不要求唯一", () => {
  const text = ["## 历史卡片", "A1", "A2", "A3", "## 执行要求", "X", "A2", "Y"].join("\n");
  // 出现两次 ⇒ 两处都算（**不唯一**正是 att-003 的要求：抄了第二次反而更容易被抓）。
  assert.deepEqual(anchorHitLines(text, { line: "A2", context: ["A1", "A3"] }), [2, 6], "两处出现都必须算命中");
  assert.deepEqual(anchorHitLines(text, { line: "A2", context: [] }), [2, 6], "有无上下文都不影响「出现」的判定");
  // 负向：空锚点 / 不存在的行都不得返回伪命中。
  assert.deepEqual(anchorHitLines(text, { line: "", context: [] }), [], "空锚点必须零命中");
  assert.deepEqual(anchorHitLines(text, { line: "不存在的行", context: ["A1"] }), [], "不存在的行必须零命中");
  // 负向：子串不算命中（必须整行相等）——att-002 用 `indexOf` 子串，正是它让同形行误红。
  assert.deepEqual(anchorHitLines("prefix A2 suffix", { line: "A2", context: [] }), [], "子串出现不得算作整行命中");
});

/* ==========================================================================
 * G6：权限、隔离、验收边界不得因裁剪丢失
 * ========================================================================== */

for (const profile of EXECUTION_PROFILES) {
  test(`G6（profile=${profile}）：五条不可裁剪项与隔离/交付/验收边界齐全（zh + en）`, () => {
    for (const lang of ["zh", "en"] as const) {
      const body = renderExecutionDiscipline(profile, { goal: "g-707-probe", attempt: "att-001" }, lang);
      const missingCore = missingExecutionProfileCoreItems(body);
      assert.deepEqual(missingCore, [], `${profile}/${lang} 的纪律正文必须含全部五条不可裁剪项`);
      const r = checkG6BoundariesPreserved(body, { lang, profile, missingCoreItems: missingCore });
      assert.equal(r.ok, true, `${profile}/${lang} 边界签名必须齐全：missing=${JSON.stringify(r.missing)}`);
    }
  });
}

test("G6 负向对照：逐条删掉五条不可裁剪项 ⇒ 校验器必须点名该条（五条各一遍）", () => {
  // 这是 g-689 的既有负向口径，在这里**重复**一遍是有意的：G6 是把该口径接进 1.4-F 守卫的入口，
  // 若有人把 G6 改成只做 `includes` 的宽检查，本条会红。
  const zh = renderExecutionDiscipline("standard", { goal: "g-707", attempt: "att-001" }, "zh");
  const removed: string[] = [];
  for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
    const anchors = EXECUTION_PROFILE_CORE_ANCHORS[item];
    let polluted = zh;
    for (const anchor of anchors) polluted = polluted.split(anchor).join("（已删除）");
    assert.notEqual(polluted, zh, `前置：${item} 的锚点在 standard 档里必须真实存在，否则删不掉、用例空转`);
    const missing = missingExecutionProfileCoreItems(polluted);
    assert.ok(missing.includes(item), `删掉 ${item} 后校验器必须点名它（实测缺 ${JSON.stringify(missing)}）`);
    // G6 也必须跟着红（证明 G6 真的接了这条真源，而不是各算各的）。
    const r = checkG6BoundariesPreserved(polluted, { lang: "zh", missingCoreItems: missing });
    assert.equal(r.ok, false, `删掉 ${item} 后 G6 必须判红`);
    removed.push(item);
  }
  assert.equal(removed.length, EXECUTION_PROFILE_CORE_ITEMS.length, "五条必须逐条都被删过一遍");
});

test("G6 负向对照：隔离边界签名被裁掉 ⇒ 判红（即使五条名义上都在）", () => {
  const zh = renderExecutionDiscipline("standard", { goal: "g-707", attempt: "att-001" }, "zh");
  assert.equal(checkG6BoundariesPreserved(zh, { lang: "zh" }).ok, true, "前置：未裁剪时为绿");
  // 只摘掉「main 只读」（隔离的核心承诺），其余保持。
  const polluted = zh.split("main 只读").join("main");
  assert.notEqual(polluted, zh, "前置：main 只读 必须真实存在");
  const r = checkG6BoundariesPreserved(polluted, { lang: "zh" });
  assert.equal(r.ok, false, "隔离签名被裁掉后 G6 必须判红");
  assert.ok(r.missing.some((m: string) => m.includes("main 只读")), "必须点名被裁掉的那条签名");
});

/* ==========================================================================
 * G7：中英文语义保持一致
 * ========================================================================== */

test("G7：同配置的中英产物语义标记逐条对偶，且 en 零汉字", () => {
  const r = checkG7BilingualParity({ zh: renderZh(), en: renderEn() });
  assert.equal(r.ok, true, `中英产物必须对偶：cjkInEn=${JSON.stringify(r.cjkInEn)} asymmetric=${JSON.stringify(r.asymmetric)}`);
  // 空转对照：七类标记在两侧都必须**真的出现**，否则「对偶」可能是两侧都没有。
  for (const [id, marker] of Object.entries(BILINGUAL_SEMANTIC_MARKERS) as [string, any][]) {
    const zh = renderZh();
    const en = renderEn();
    for (const m of marker.zh) assert.ok(zh.includes(m), `标记 ${id} 的 zh 形态「${m}」必须在 zh 产物里出现`);
    for (const m of marker.en) assert.ok(en.includes(m), `标记 ${id} 的 en 形态「${m}」必须在 en 产物里出现`);
  }
});

test("G7 负向对照：把中文写进 en 产物 ⇒ 判红并点名具体汉字", () => {
  const zh = renderZh();
  const en = renderEn();
  assert.equal(checkG7BilingualParity({ zh, en }).ok, true, "前置：干净产物为绿");
  const polluted = `${en}\n\n请注意：这一段是中文。\n`;
  const r = checkG7BilingualParity({ zh, en: polluted });
  assert.equal(r.ok, false, "en 产物含汉字必须判红");
  assert.ok(r.cjkInEn.length > 0, "必须点名具体的汉字");
  assert.ok(r.cjkInEn.includes("中"), `点名必须含「中」（实测 ${JSON.stringify(r.cjkInEn)}）`);
});

test("G7 负向对照：某一类语义在 en 侧丢失 ⇒ 判红并点名该类", () => {
  const zh = renderZh();
  const en = renderEn();
  // 摘掉 en 侧的报表骨架标题（模拟「英文漏了一条语义」）。
  const polluted = en.replace("Hand-back report skeleton", "(removed)");
  assert.notEqual(polluted, en, "前置：替换必须命中");
  const r = checkG7BilingualParity({ zh, en: polluted });
  assert.equal(r.ok, false, "en 侧丢失一类语义必须判红");
  assert.deepEqual(r.asymmetric, ["reportSkeleton:zh-only"], "必须点名丢失的那一类，且只点它");
});

test("G7 口径边界：`【】` 是 en 资产的合法分节标记，不算汉字", () => {
  // `prompts/worktree.en.md` 用 `【…】` 给英文段落分节（g-400 已记录的既有约定）。
  // 若哪天有人把 G7 改成「零 CJK 标点」，正确的产物会全红 —— 本条钉住这个边界。
  const en = renderEn();
  assert.ok(en.includes("【"), "前置：en 产物确实含全角方括号（既有资产写法）");
  const r = checkG7BilingualParity({ zh: renderZh(), en });
  assert.equal(r.ok, true, "含【】但零汉字的 en 产物必须通过 G7");
});

/* ==========================================================================
 * 七条守卫整体：runAllGuards 不短路、逐条独立
 * ========================================================================== */

test("七条守卫汇总：合规产物全绿，且每条守卫都在汇总里出现（不短路）", () => {
  // 带一张卡片：这样 G5 的非返工形态（「历史卡片」段 + 非任务标记）也有真实素材。
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const all = runAllGuards(prompt, {
    g1: { phrases: ZH_CONDITIONS, active: ["isolated"] },
    g2: { signatures: signaturesForProfile("standard") },
    g3: { allowedTools: MINIMAL_ALLOWED },
    g4: { rework: false },
    g5: { ...G5_ARGS_ZH, rework: false, historyAnchors: g5Anchors(prompt) },
    g6: { profile: "standard" },
    g7: { zh: prompt, en: renderEn() },
  });
  assert.equal(all.ok, true, `合规产物七条必须全绿，实测红：${JSON.stringify(all.failed)}`);
  assert.deepEqual(Object.keys(all.results).sort(), ["G1", "G2", "G3", "G4", "G5", "G6", "G7"], "七条必须逐条独立求值，不得短路跳过");
});

test("七条守卫汇总：一处注入必须只让对应守卫变红，不连坐", () => {
  const prompt = renderZh();
  const clean = runAllGuards(prompt, {
    g4: { rework: false }, g3: { allowedTools: MINIMAL_ALLOWED }, g2: { signatures: signaturesForProfile("standard") },
  });
  assert.equal(clean.ok, true, "前置：干净产物为绿");
  // 只注入返工纪律：应当只有 G4 红。
  const polluted = formatAttemptPrompt({
    ...BASE_ARGS, taskType: "fix", isWorktree: true, worktreeBlock: WT_ZH, cardsSection: "",
    subagentPromptSection: `## 注入探针\n\n${ZH_CONDITIONS.rework}`,
  });
  const r = runAllGuards(polluted, {
    g4: { rework: false }, g3: { allowedTools: MINIMAL_ALLOWED }, g2: { signatures: signaturesForProfile("standard") },
  });
  assert.deepEqual(r.failed, ["G4"], `注入返工纪律只应让 G4 红（实测 ${JSON.stringify(r.failed)}）`);
});

/* ==========================================================================
 * 冻结值与锚点表：由测试**直接**从 measure 输出比对
 * ========================================================================== */

const BASELINE_DOC = "docs/execution-prompt-cost-baseline.md";

/** 解析文档里的 §7.6.2 闸门基准行（`S1=11103 … S7=14189`）。 */
function docAnchorSnapshot(): Record<string, number> | null {
  return parseSnapshotLine(readFileSync(join(repoRoot, BASELINE_DOC), "utf8"), "1.4-F 闸门基准");
}

/** 同一解析器作用于**给定文本**（att-004 验收①需要在篡改后的文本上复算，不得重读磁盘）。 */
function docAnchorSnapshotOf(text: string): Record<string, number> | null {
  return parseSnapshotLine(text, "1.4-F 闸门基准");
}

test("冻结值解析器自证：能从文档解析出七样本锚点（解析器非空转）", () => {
  const snapshot = docAnchorSnapshot();
  assert.ok(snapshot, `必须能从 ${BASELINE_DOC} 解析出七样本锚点（解析失败即红，不得静默跳过）`);
  assert.deepEqual(Object.keys(snapshot!).sort(), ["S1", "S2", "S3", "S4", "S5", "S6", "S7"], "七个样本必须齐全");
  for (const [k, v] of Object.entries(snapshot!)) {
    assert.ok(Number.isInteger(v) && v > 0, `${k} 必须是正整数（实测 ${v}）`);
  }
  // 负向对照：标签不存在时解析器必须返回 null（而不是返回一个默认值蒙混）。
  assert.equal(parseSnapshotLine("| 没有这个标签 |", "1.4-F 闸门基准"), null, "标签缺失时必须返回 null");
  // 负向对照：S 项不足 7 个时必须返回 null。
  assert.equal(parseSnapshotLine("`S1=1 S2=2 S3=3`", null), null, "不足七项时必须返回 null");
});

test("冻结值解析器自证：表格整数解析器能读粗体与千分位，读不到必须 null", () => {
  const md = ["| 项 | 值 |", "|---|---|", "| **1.4-C 落地（本版）** | **13123**（回收 959 B） |"].join("\n");
  assert.equal(parseTableInt(md, "1.4-C 落地（本版）", 1), 13123, "必须能从粗体单元格里读出整数");
  assert.equal(parseTableInt(md, "不存在的行", 1), null, "行缺失时必须返回 null");
});

/* ─────────────────────────────────────────────────────────────────────────
 * measure 产物的获取（g-707 att-002 阻断 3）
 *
 * att-001 的做法：测试读 `G707_MEASURE_JSON`，缺失即 `t.skip(...)`。
 * 两个方向都坏：
 *   · 正向 —— 全仓**没有任何自动生成该 env 的入口**，于是干净检出下
 *     `node scripts/test-tier.mjs shakedown` 与无参 `node scripts/run-tests.mjs` 都是
 *     `skipped=6` ⇒ 门禁判红，且只能靠人工手动设 env 才「修好」；
 *   · 反向 —— JSON 里没有 commit/资产绑定，另一份候选上生成的旧 JSON
 *     只要数字对得上就全绿。
 *
 * 现在的口径：**测试自己跑 measure**（没有外部 env 也能自证），并把产物绑定到
 * 当前 HEAD + `dist/prompts/` 摘要；外部 JSON 若与当前绑定不符 ⇒ **判红**（不是跳过）。
 * ───────────────────────────────────────────────────────────────────────── */

const MEASURE_SCRIPT = join(repoRoot, "scripts", "measure-execution-prompt.mjs");

/**
 * g-715：**一次生成**的共享测量会话（全文件共用一个实例）。
 *
 * 修前本文件起 3 次测量进程（自证 / 正常 / 污染）；现在同路径同参数只起一次，
 * 其余调用方复用同一份结构化结果。会话按 (路径, 参数, 候选绑定) 分桶，
 * **不跨正常/污染复用**（判据 8），候选或提示资产一变旧桶即作废。
 */
const measureSession = createMeasurementSession({ script: MEASURE_SCRIPT, cwd: repoRoot });

type MeasurePayload = {
  standardSnapshot: Record<string, number>;
  profileMatrix?: any[];
  profileAssertions?: any[];
  guardsV14F?: { rows: any[]; failed: string[] };
  minimalMode: { unavailableToolsMentioned: any[] };
  binding?: { commit: string | null; dirty: boolean; promptsDigest: string };
  samples: any[];
};

/** `dist/prompts/` 的内容摘要（与 measure 的 `binding.promptsDigest` **同算法**）。 */
function promptsDigestNow(): string {
  const dir = join(repoRoot, "dist", "prompts");
  const h = createHash("sha256");
  for (const name of readdirSync(dir).sort()) {
    h.update(name);
    h.update("\0");
    h.update(readFileSync(join(dir, name)));
    h.update("\0");
  }
  return h.digest("hex");
}

/** 当前 HEAD（测不到 git 时返回 null，由断言显式判红而不是静默通过）。 */
function headNow(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/**
 * **绑定校验的判定本身**（g-707 att-003 阻断 6）。
 *
 * ⚠️ 为什么必须抽成独立函数：att-002 的负向用例是**自证** —— 它在测试里另造一个
 * `wrongCommit` 对象，然后内联 `assert.equal(wrongCommit.binding.commit, headNow())`。
 * 那段断言与 `measurePayload()` 的校验代码**毫无关系**：即使把 `measurePayload()` 里的
 * 三段绑定校验整段删掉，该用例**依然通过**。现在把校验抽出来（`assertBoundToCandidate`），
 * `measurePayload()` 与负向用例调用**同一个函数** ⇒ 删掉校验逻辑，负向用例必然变红。
 *
 * 三段校验（任一不满足即抛，消息可定位）：
 *   ① 必须有 `binding`（旧形态 JSON 一律视为过期）；
 *   ② `binding.commit` 必须等于当前 HEAD；
 *   ③ `binding.dirty === false`（脏工作树生成的产物不可复用）；
 *   ④ `binding.promptsDigest` 必须等于当前 `dist/prompts/` 摘要。
 */
function assertBoundToCandidate(
  payload: any,
  ctx: { head: string | null; promptsDigest: string },
): void {
  assert.ok(payload?.binding, "measure --json 必须含 binding（commit + promptsDigest）；无绑定的产物一律视为过期");
  assert.equal(payload.binding.commit, ctx.head, `measure JSON 生成于 commit ${payload.binding.commit}，当前 HEAD ${ctx.head} ⇒ 拒绝过期 JSON`);
  assert.equal(payload.binding.dirty, false, "measure JSON 生成于脏工作树 ⇒ 不可复用（先提交再测量）");
  assert.equal(payload.binding.promptsDigest, ctx.promptsDigest, "measure JSON 的 dist/prompts 摘要与当前构建不符 ⇒ 拒绝过期 JSON");
}

/**
 * 取一份**与当前候选绑定一致**的 measure 产物。
 *
 * 优先用 `G707_MEASURE_JSON`（人工指定、通常是同一次运行的留档），但**必须**通过绑定校验；
 * 未指定则自己跑一次（脚本缓存在进程内，本文件的多个用例共用同一份，不重复起进程）。
 */
let measureCache: MeasurePayload | null = null;
let measureCacheError: string | null = null;
function measurePayload(): MeasurePayload {
  if (measureCache) return measureCache;
  if (measureCacheError) throw new Error(measureCacheError);
  const external = process.env.G707_MEASURE_JSON;
  let payload: MeasurePayload;
  if (external) {
    assert.ok(existsSync(external), `G707_MEASURE_JSON 指向的文件不存在：${external}`);
    payload = JSON.parse(readFileSync(external, "utf8"));
    // 绑定校验：过期 JSON 必须**拒绝**（判红），不得「数字对了就放过」。
    // 校验逻辑只有一处实现（`assertBoundToCandidate`），负向用例调用同一个函数。
    assertBoundToCandidate(payload, { head: headNow(), promptsDigest: promptsDigestNow() });
  } else {
    // 自证路径：测试自己跑 measure（不需要任何手工 env）。
    // `--no-variant` 已固定进 profile 矩阵口径；这里带 `--profiles` 覆盖三档不变式与 §7.9.9。
    // g-715：改由**共享测量会话**发起（`scripts/measure-session.mjs`）——同候选同参数只起一次进程，
    // 反复调用方（本文件的多个用例）复用同一份结构化结果，不再各自 spawn。
    // 注意：本路径产物落在 tempdir，**不写仓库**（不进 git、不污染工作树）。
    const res = measureSession.run({
      path: "normal",
      args: ["--profiles", "--no-variant"],
      binding: { commit: headNow(), buildDigest: promptsDigestNow() },
    });
    if (res.status !== 0) {
      measureCacheError = `自跑 measure 失败（exit=${res.status}）：${res.stderr ?? ""}`;
      throw new Error(measureCacheError);
    }
    payload = res.payload;
    const head = headNow();
    assert.ok(payload.binding, "自跑 measure 产出的 JSON 必须含 binding");
    assert.equal(payload.binding!.commit, head, "自跑 measure 的 binding.commit 必须等于当前 HEAD");
    // 未提交改动只影响 `dirty`；自证路径下允许 dirty（测试常在有未提交改动的候选上跑），
    // 但**必须**与 promptsDigest 一致 —— 提示词资产漂移会让实测数字失去可比性。
    assert.equal(payload.binding!.promptsDigest, promptsDigestNow(), "自跑 measure 的 dist/prompts 摘要必须与当前构建一致");
  }
  measureCache = payload;
  return payload;
}

/**
 * 用**额外参数**跑一次 measure 并回传 JSON（g-707 att-003）。
 *
 * 为什么要能带参跑：阻断 1 要求「**正常路径**上的端到端负向」——
 * 正常产物必须 `exit=0`，而把真实卡片正文抄进 `## 当前任务` 后必须 `exit=1` 且点名 `<样本>/G5`。
 * 这两条都只能在**真实派发**产物上验证，不能拿手工拼的字符串凑。
 *
 * g-715：改为走共享测量会话，且**必须显式声明证据路径**。
 *   · `path: "normal"`   —— 不带污染开关的产物（正常路径）；
 *   · `path: "polluted"` —— 带污染开关的产物（专用负向路径）。
 * 两者**不共用缓存桶**（判据 8）：拿污染产物冒充正常产物，或反之，都会被 `createMeasurementSession`
 * 的路径签名拒绝/分开记账，而不是靠调用方自觉。
 */
function runMeasureWithArgs(extraArgs: string[] = [], path: "normal" | "polluted" = "normal") {
  // ⚠️ **不声明 `subsumes`**（g-715 att-002 阻断 1 的直接修法）。
  //
  // att-001 曾让「无参正常路径」复用 `--profiles --no-variant` 的产物，理由是「实测等价」。
  // 复核逐字段比对后否定了这个前提：两者在 `briefCarried` 与 `assertions[*].briefVerbatim`
  // 上**不等价**（后者那两项为 `null` / 缺失），而当时的判定写的是
  // `a.briefVerbatim === undefined || a.briefVerbatim` —— 键缺失时恒真。
  // 复用的直接后果是**无参路径再没有任何执行过程**，brief 原样承载的回归全仓零覆盖，
  // 而「3 次 → 2 次」和「standardSnapshot 相同」都看不出来。
  //
  // 现在无参正常路径**真实运行**（变体开关必须显式声明，故补 `--no-variant`：
  // 这个参数只决定「跑不跑 brief 加长变体」，不改变被测口径，且由 measure 的 `variantMode`
  // 如实登记）。正常/污染两条路径仍然分桶，互不复用。
  const args = extraArgs.length === 0 && path === "normal" ? ["--no-variant"] : extraArgs;
  return measureSession.run({
    path,
    args,
    binding: { commit: headNow(), buildDigest: promptsDigestNow() },
  });
}

test("measure 产物：测试能在没有任何手工 env 的情况下自证（阻断 3 正向）", () => {
  // 前置：干净检出下 `G707_MEASURE_JSON` 不存在是**常态**，本条证明此时仍然拿得到实测产物。
  const external = process.env.G707_MEASURE_JSON;
  if (external) assert.ok(existsSync(external), "前置：外部 JSON 存在时才走外部路径");
  const payload = measurePayload();
  assert.ok(payload.standardSnapshot && Object.keys(payload.standardSnapshot).length === 7, "实测快照必须含七个样本");
  assert.ok(Array.isArray(payload.profileMatrix) && payload.profileMatrix.length === 7, "实测必须含七行三档矩阵");
  assert.ok(payload.guardsV14F && payload.guardsV14F.rows.length === 7, "实测必须含七条守卫的逐样本结论");
});

test("measure 产物：绑定校验走真实校验路径，过期 JSON 必须被拒绝（阻断 6 负向对照）", () => {
  // ⚠️ g-707 att-003 阻断 6：att-002 的这条用例是**自证** —— 它对构造出来的
  // `wrongCommit/wrongDigest/noBinding` 对象做内联 `assert.equal`，**从不调用**
  // `measurePayload()` 的校验分支。复核结论：把校验代码删掉，该用例照样通过。
  //
  // 现在负向对照调用的是 **`measurePayload()` 自己去调用的那个函数**
  // （`assertBoundToCandidate`）：删掉校验里的任一段，下面必有一条断言变红。
  const payload = measurePayload();
  const ctx = { head: headNow(), promptsDigest: promptsDigestNow() };
  assert.ok(payload.binding, "实测产物必须含 binding");
  // 每条负向对照都必须从**同类的干净基线**出发，否则「脏工作树」这条会先命中，
  // 后面的 commit / digest 校验根本没被触达（实测踩到：脏树上 ② 报的是 dirty 而不是 digest）。
  const cleanBase = { ...payload, binding: { ...payload.binding!, dirty: false } };
  // 正向：干净基线必须通过同一函数。
  assert.doesNotThrow(() => assertBoundToCandidate(cleanBase, ctx), "干净基线必须通过绑定校验");
  // 正向（如实）：真实产物若本身是脏的，必须被拒绝 —— 这同样是校验在守，不得静默放过。
  if (payload.binding!.dirty) {
    assert.throws(() => assertBoundToCandidate(payload, ctx), /脏工作树/, "脏候选的产物必须被拒绝");
  }

  // ① 改 commit ⇒ 拒绝
  const wrongCommit = { ...cleanBase, binding: { ...cleanBase.binding!, commit: "0".repeat(40) } };
  assert.throws(
    () => assertBoundToCandidate(wrongCommit, ctx),
    /拒绝过期 JSON/,
    "另一 commit 的产物必须被拒绝",
  );
  // ② 改 prompts 摘要 ⇒ 拒绝
  const wrongDigest = { ...cleanBase, binding: { ...cleanBase.binding!, promptsDigest: "0".repeat(64) } };
  assert.throws(
    () => assertBoundToCandidate(wrongDigest, ctx),
    /拒绝过期 JSON/,
    "资产漂移的产物必须被拒绝",
  );
  // ③ 无 binding（att-001 的旧形态）⇒ 拒绝
  const noBinding: any = { ...cleanBase };
  delete noBinding.binding;
  assert.throws(
    () => assertBoundToCandidate(noBinding, ctx),
    /无绑定的产物/,
    "旧形态（无 binding）的 JSON 必须被拒绝",
  );
  // ④ dirty ⇒ 拒绝（att-002 的负向用例漏掉了这一条校验）
  const dirtyPayload = { ...cleanBase, binding: { ...cleanBase.binding!, dirty: true } };
  assert.throws(
    () => assertBoundToCandidate(dirtyPayload, ctx),
    /脏工作树/,
    "脏工作树生成的产物必须被拒绝",
  );
});

/**
 * **g-715 att-004 阻断 1：冻结节只与冻结常量比对，不再与当前实测比对。**
 *
 * att-003 加了 🧊 标记与「冻结值」测试，却把下面这几处旧断言原样留着 ——
 * 它们仍要求冻结节**等于当前实测**（`measurePayload().standardSnapshot` / `profileMatrix`）。
 * 构造性证明：注入 `standardSnapshot.S1=11674` 而文档冻结节保持 `11673` ⇒ 旧测试 3 条全红，
 * 而新增的「冻结值」测试仍绿。⇒ 冻结节仍会因普通措辞改字节而被迫手改。
 *
 * 修法：文档侧只与 `FROZEN_VALUES`（上方冻结常量）比对；当前值由 §7.9.9 / §10.6
 * 的**生成表同步断言**守（见「g-715 判据 13」用例）。
 */
test("g-715 裁决 B：文档锚点表 == 冻结常量（不是当前实测；当前值由 §10.6 生成表守）", () => {
  // 文档侧：§7.6.2 的「1.4-F 闸门基准」行必须等于冻结常量。
  const documented = docAnchorSnapshot();
  assert.ok(documented, "文档必须含可解析的 1.4-F 闸门基准行");
  for (const [key, frozen] of Object.entries(FROZEN_VALUES.anchorSnapshot)) {
    assert.equal(
      documented![key], frozen,
      `§7.6.2 冻结节 ${key}=${documented![key]} 与冻结常量 ${frozen} 不符（冻结节被篡改 ⇒ 历史留档被悄悄改写）`,
    );
  }
  // 解析器不得空转：§7.6.2 的基准行必须与 §7.6.2/§7.6.4 的七连锚点串同源一致。
  assert.deepEqual(
    ["S1", "S2", "S3", "S4", "S5", "S6", "S7"].map((k) => `${k}=${documented![k]}`).join(" "),
    FROZEN_VALUES.anchorLine,
    "§7.6.2 的基准行与 §7.6.2/§7.6.4 的锚点串必须一致（两处不能各说各话）",
  );
});

test("g-715 裁决 B：§7.6.4 的回归守卫锚点行 == 冻结常量（不是当前实测）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const sec = sectionText(docText, "### 7.6.4");
  assert.ok(sec, "文档必须含 §7.6.4");
  // 取**第一处**七连锚点行（本节里其他地方出现的单个 `S<n>=<n>` 是叙述性引用，不参与比对）。
  const runRe = /`(S1=\d+ S2=\d+ S3=\d+ S4=\d+ S5=\d+ S6=\d+ S7=\d+)`/;
  const m = runRe.exec(sec!);
  assert.ok(m, "§7.6.4 必须有一条**七项齐全**的锚点行（缺项即视为口径退化）");
  const anchors = m![1].split(" ");
  assert.equal(anchors.length, 7, `§7.6.4 必须列出七个锚点（实测解析到 ${JSON.stringify(anchors)}）`);
  // 只与**冻结常量**比对：改字节不再需要手改这里，改这个数字则必须变红。
  assert.equal(anchors.join(" "), FROZEN_VALUES.anchorLine,
    "§7.6.4 的锚点行必须等于冻结常量（旧锚点 11103…14189 已过期；冻结节被改动 ⇒ 红）");
});

test("冻结值与实测对账：三档不变式由 measure 自断言（tier1/tier3 跨档相等、tier2 严格递增）", () => {
  const payload = measurePayload();
  assert.ok(Array.isArray(payload.profileAssertions), "须以 --profiles 跑 measure（否则无 profileAssertions）");
  assert.ok(payload.profileAssertions!.length > 0, "profileAssertions 不得为空集（空集不得伪装成全绿）");
  for (const a of payload.profileAssertions!) {
    assert.equal(a.profilesDispatchable, true, `${a.sample}: 三档必须都能真实派发`);
    assert.equal(a.tier1IdenticalAcrossProfiles, true, `${a.sample}: 第一层必须三档逐字相等`);
    assert.equal(a.tier3IdenticalAcrossProfiles, true, `${a.sample}: 第三层必须三档逐字相等`);
    assert.equal(a.tier2StrictlyIncreasing, true, `${a.sample}: 第二层必须严格递增`);
    assert.equal(a.coreItemsComplete, true, `${a.sample}: 三档 × zh/en 五条不可裁剪项必须齐全`);
    assert.deepEqual(a.unavailableTools ?? [], [], `${a.sample}: 真实派发产物不得含不可用工具（主守卫）`);
  }
});

test("冻结值与实测对账：unavailableTools 主守卫在 --profiles 口径下为 0", () => {
  const payload = measurePayload();
  // 主循环口径
  assert.deepEqual(payload.minimalMode.unavailableToolsMentioned, [], "主循环口径的 minimalMode 不可用工具必须为 0");
  // 矩阵口径：逐档逐样本都必须为 0，而不是只看汇总。
  const scanned: string[] = [];
  for (const a of payload.profileAssertions ?? []) {
    for (const [profile, tools] of Object.entries(a.unavailableToolsByProfile ?? {})) {
      scanned.push(`${a.sample}/${profile}`);
      assert.deepEqual(tools as unknown[], [], `${a.sample} 的 ${profile} 档提及了不可用工具：${JSON.stringify(tools)}`);
    }
  }
  assert.ok(scanned.length > 0, "矩阵路径必须真的被扫过（否则该断言空转）");
});

/* ─────────────────────────────────────────────────────────────────────────
 * 文档表 ↔ measure 实测：§7.9.9 三档表 + §7.9.8 降幅表（g-707 att-002 阻断 4）
 *
 * att-001 只把 §7.6.2 的一行绑进测试 ⇒ §7.9.9 / §7.9.8 / §7.6.4 全是「没人看的数字」。
 * 复核实证：把 `9505` 改成 `9500`、`+5.31%` 改成 `+9.99%`，测试仍 `pass 44 / fail 0 / exit 0`。
 *
 * 现在两张表**逐行逐列**与实测比对。注意点名的列：
 *   · §7.9.9：一层 / minimal·standard·guided 的 `总/二层` / 三层（合计 11 个数/行）；
 *   · §7.9.8：基线字节 / 实测字节 / 降幅百分数（百分数**由字节算出**，不是抄来的第二个数）。
 * ───────────────────────────────────────────────────────────────────────── */

/* ─────────────────────────────────────────────────────────────────────────
 * §7.6.4 的 `minimal 省 <N> B`：必须由**解析比对**守住（g-707 att-003 阻断 4）
 *
 * att-002 在这处留了两个洞：
 *   ① 数字**自相矛盾** —— §7.6.4 写 `1677 B`，而 §7.9.9 与 §7.10.2 都是 `1733 B`（实测 1733）；
 *   ② 这一行**没有任何测试绑定** —— 复核实测把 `1677` 篡改成 `1666`，仍然 `pass 54 / fail 0`。
 * 本组用例把 `§7.6.4` 的这一处与 measure 的 `tier2Bytes` 档间差**直接**绑定：
 * 文档写多少由解析器读出，实测多少由 measure 算出，两者不等即红。
 * ───────────────────────────────────────────────────────────────────────── */

/**
 * g-715 att-002 阻断 4：**「改一句提示词触及文件数」对照必须成立**。
 *
 * att-001 把「生成器会输出 markdown」当成了「有写回机制」——实际上 `report-prompt-cost.mjs`
 * 只渲染表格做比对，**从不写回**文档；§7.6.2 / §7.6.4 / §7.9.8 / §7.10.2 里的 S1..S7 数字
 * 仍是**人抄**的，改一句措辞之后它们会与 §7.9.9 的生成表**悄悄分叉**（各自都是一张「看着有断言」的表）。
 *
 * 现在：这四个小节里**引用的数字**必须与生成表**逐项一致**，不一致即点名。
 * 它们不能像 §7.9.9 那样被自动改写（那里是历史留档与口径解释，数字不同 ≠ 过期），
 * 所以由这条断言兜住「必须人工决定是否跟随」的那一步 —— 而不是让它静默过期。
 */
/**
 * **历史留档节正式冻结（g-715 att-003，负责人裁决 B）**
 *
 * 复核的核心质询：**不能一边保留「需人工跟随」，一边宣称「不再手改表格数字」。**
 * 修前这四个节 + §7.7.2 被断言「必须等于当前生成表」⇒ 每次普通措辞调整都要人工跟随改数字，
 * 那正是本目标要消除的治理成本；而它们记的其实是「某版本当时的数字」，本来就该冻结。
 *
 * 现在改为**两条腿**：
 *  ① 这些节必须**带冻结标记**（🧊 历史留档）—— 声明它们不随当前变化；
 *  ② 它们里面的数字必须**等于冻结值**（改了就红）—— 「冻结」不等于「没人看」。
 * 当前值由 §7.9.9 / §10.6 **由生成器写回**，并由下面「§10.6 与生成表同步」用例守。
 */
const FROZEN_SECTIONS: Array<{ heading: string; why: string }> = [
  { heading: "### 7.6.2", why: "1.4-F 闸门基准快照" },
  { heading: "### 7.6.4", why: "1.4-F 当时该断言什么" },
  { heading: "### 7.7.2", why: "1.4-C 落地时的七样本快照" },
  { heading: "### 7.9.8", why: "1.4-F 实测列" },
  { heading: "### 7.10.2", why: "当时的 minimal 省字节" },
];

/** 冻结值（历史留档的真值；改动这里等于改写历史，必须显式且有理由）。 */
const FROZEN_VALUES = {
  anchorLine: "S1=11879 S2=14104 S3=14102 S4=14256 S5=15265 S6=15727 S7=14211",
  snapshot772: "S1=11879 S2=14104 S3=14102 S4=14256 S5=15265 S6=15727 S7=14211",
  rows798: {
    S1: 11879, S2: 14104, S3: 14102, S4: 14256, S5: 15265, S6: 15727, S7: 14211,
  },
  minimalSavesBytes: 1612,
  // g-715 att-004：下面两组把原先「等于当前实测」的三处旧断言改成「等于冻结常量」，
  // 于是冻结常量也必须覆盖它们本人（不是从 `measurePayload()` 现取）。
  /** `anchorLine` 的解析形态（§7.6.2 的基准行）。 */
  anchorSnapshot: {
    S1: 11879, S2: 14104, S3: 14102, S4: 14256, S5: 15265, S6: 15727, S7: 14211,
  },
  /** §7.6.4「当前值」三类写法的冻结集合（三处必须恰为这一个值）。 */
  minimalSavesByteClaims: [1612],
  /** §7.9.8「1.4-F 实测」列的冻结值（= 上面 `rows798`，单列出来避免两处各写一份）。 */
  measuredColumn798: {
    S1: 11879, S2: 14104, S3: 14102, S4: 14256, S5: 15265, S6: 15727, S7: 14211,
  } as Record<string, number>,
};

test("g-715 裁决 B：五个历史留档节必须带冻结标记（不得再要求它们「等于当前生成表」）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  for (const { heading, why } of FROZEN_SECTIONS) {
    const sec = sectionText(docText, heading);
    assert.ok(sec, `文档必须含 ${heading}（${why}）`);
    // ⚠️ 用 🧊 标记而不是泛匹配「冻结」：这些节的正文里本来就有「g-688 冻结基线」这类词，
    // 泛匹配会让守卫恒真（负向对照实测踩到）。标记本身才是「本节已正式冻结」的声明。
    assert.match(sec!, /🧊 \*\*已冻结为历史留档/, `${heading}（${why}）必须显式声明「已冻结为历史留档」——否则「需人工跟随」与「不再手改」的矛盾表述依旧存在`);
  }
});

test("g-715 裁决 B：五个历史留档节的数字等于**冻结值**（改了就红，不是没人看）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  // ① §7.6.2 / §7.6.4：七连锚点行 == 冻结值。
  for (const heading of ["### 7.6.2", "### 7.6.4"]) {
    const sec = sectionText(docText, heading)!;
    const m = /`(S1=\d+ S2=\d+ S3=\d+ S4=\d+ S5=\d+ S6=\d+ S7=\d+)`/.exec(sec);
    assert.ok(m, `${heading} 必须有一条七项齐全的锚点行（缺项即口径退化，不得静默跳过）`);
    assert.equal(m![1], FROZEN_VALUES.anchorLine, `${heading} 的锚点行被改动 ⇒ 历史留档被悄悄改写`);
  }
  // ② §7.7.2：七样本快照 == 冻结值（**修前这一处没有任何测试守卫**）。
  const sec772 = sectionText(docText, "### 7.7.2")!;
  const m772 = /`(S1=\d+ S2=\d+ S3=\d+ S4=\d+ S5=\d+ S6=\d+ S7=\d+)`/.exec(sec772);
  assert.ok(m772, "§7.7.2 必须有一条七样本快照（原先是人工更新、零守卫）");
  assert.equal(m772![1], FROZEN_VALUES.snapshot772, "§7.7.2 的快照被改动 ⇒ 历史留档被悄悄改写");
  // ③ §7.9.8：降幅表「1.4-F 实测」列 == 冻结值。
  const sec798 = sectionText(docText, "### 7.9.8")!;
  const rows798 = [...sec798.matchAll(/^\| (S\d) [^|]* \| (\d+) \| \*\*(\d+)\*\* \|/gm)];
  assert.equal(rows798.length, 7, `§7.9.8 必须有七个样本行（实测 ${rows798.length}）`);
  for (const r of rows798) {
    assert.equal(Number(r[3]), (FROZEN_VALUES.rows798 as any)[r[1]], `§7.9.8 的 ${r[1]} 实测列被改动`);
  }
  // ④ §7.10.2：minimal 省字节 == 冻结值。
  const sec7102 = sectionText(docText, "### 7.10.2")!;
  const m102 = /省 \*\*(\d+) B\*\*/.exec(sec7102);
  assert.ok(m102, "§7.10.2 必须写出 minimal 省字节（读不到即红）");
  assert.equal(Number(m102![1]), FROZEN_VALUES.minimalSavesBytes, "§7.10.2 的 minimal 省字节被改动");
});

test("g-715 裁决 B 负向对照：冻结守卫 / 冻结标记 / §10.6 同步断言都**真的会红**（不是恒真）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const table = renderReportTable(readMeasurement(measurePayload()));
  // ① 冻结标记：删掉 §7.7.2 的冻结标记 ⇒ 该节不再满足「必须带标记」。
  const noMark = sectionText(docText, "### 7.7.2")!.split("\n").filter((l) => !l.startsWith("> 🧊")).join("\n");
  assert.notEqual(noMark, sectionText(docText, "### 7.7.2"), "前置：删标记必须命中该节");
  assert.equal(/🧊 \*\*已冻结为历史留档/.test(noMark), false, "删掉标记后该节不得再匹配冻结标记（守卫因此判红）");
  // ② 冻结值：把 §7.7.2 的 S1 改一个数字 ⇒ 必须与冻结值不等（守卫因此变红）。
  //    ⚠️ 必须**定向**改 §7.7.2：同一串快照在 §7.6.2 也出现，`String.replace` 会先命中那里。
  const sec772Orig = sectionText(docText, "### 7.7.2")!;
  const sec772Drifted = sec772Orig.replace(FROZEN_VALUES.snapshot772, FROZEN_VALUES.snapshot772.replace(`S1=${FROZEN_VALUES.anchorSnapshot.S1}`, `S1=${FROZEN_VALUES.anchorSnapshot.S1 + 1}`));
  assert.notEqual(sec772Drifted, sec772Orig, "前置：篡改必须命中 §7.7.2 的快照串");
  const drifted = docText.replace(sec772Orig, sec772Drifted);
  assert.notEqual(drifted, docText, "前置：篡改必须命中 §7.7.2 快照");
  const m = /`(S1=\d+ S2=\d+ S3=\d+ S4=\d+ S5=\d+ S6=\d+ S7=\d+)`/.exec(sectionText(drifted, "### 7.7.2")!)!;
  assert.notEqual(m[1], FROZEN_VALUES.snapshot772, "篡改后必须与冻结值不等（冻结守卫因此判红）");
  // ③ §10.6 同步：改一个数字 ⇒ 不再逐字包含生成表，且写回 changed===true。
  const sec106 = sectionText(docText, "### 10.6")!;
  const t1 = /^\| S1 \|[^\n]*$/m.exec(sec106)![0];
  const tampered = docText.replace(t1, t1.replace(/\d+/g, (n, i) => (i === 0 ? n : String(Number(n) + 1))));
  assert.notEqual(tampered, docText, "前置：篡改必须命中 §10.6");
  assert.equal(sectionText(tampered, "### 10.6")!.includes(renderTotalsTable(table).markdown), false,
    "篡改 §10.6 后不得再逐字包含生成表（同步断言因此判红）");
  assert.equal(writeBackDocument(tampered, {}, table).changed, true, "篡改后写回必须 changed===true（漂移可被发现）");
});

/**
 * **g-715 att-004 阻断 1 的两条验收（缺一不可）**：
 *
 *   ① **篡改冻结节数字 ⇒ 仍变红**；
 *   ② **改字节（不改变冻结节）⇒ 不再红**。
 *
 * ②不能靠「真实改一句提示词」来证明（那要重跑整套 measure 且改动会被 revert），
 * 也不能靠「源码里没出现 `measurePayload`」来证明（那是字符串代理，不是行为）。
 *
 * 这里抽出一个**与产物无关**的比对器 `frozenMismatches(docText, F)`：它把「读文档」与
 * 「冻结真值」彻底分开 —— 若某条比对仍在偷偷读**当前实测**，那么把 `F` 换成任意的
 * 漂移值都不会让它变红，验收②就会失败；反之若它只认 `F`，验收①（篡改文档）必然变红。
 * 两个方向合起来才能证明「冻结值的唯一真源是 `FROZEN_VALUES`」。
 */
function frozenMismatches(docText: string, F: typeof FROZEN_VALUES): string[] {
  const out: string[] = [];
  const runOf = (t: string) => /`(S1=\d+ S2=\d+ S3=\d+ S4=\d+ S5=\d+ S6=\d+ S7=\d+)`/.exec(t)?.[1];
  // ① §7.6.2 闸门基准行
  const snap = parseSnapshotLine(docText, "1.4-F 闸门基准")!;
  for (const [k, v] of Object.entries(F.anchorSnapshot)) if (snap?.[k] !== v) out.push(`§7.6.2:${k}`);
  // ② §7.6.4 锚点行
  if (runOf(sectionText(docText, "### 7.6.4") ?? "") !== F.anchorLine) out.push("§7.6.4:anchorLine");
  // ③ §7.7.2 七样本快照
  if (runOf(sectionText(docText, "### 7.7.2") ?? "") !== F.snapshot772) out.push("§7.7.2:snapshot772");
  // ④ §7.9.8「1.4-F 实测」列
  for (const r of [...(sectionText(docText, "### 7.9.8") ?? "").matchAll(/^\| (S\d) [^|]* \| (\d+) \| \*\*(\d+)\*\* \|/gm)]) {
    if (Number(r[3]) !== F.measuredColumn798[r[1]]) out.push(`§7.9.8:${r[1]}`);
  }
  // ⑤ §7.6.4 的「当前值」三类写法集合
  const claims = parseMinimalSavesByteClaims(docText, "### 7.6.4");
  if (JSON.stringify(claims) !== JSON.stringify(F.minimalSavesByteClaims)) out.push("§7.6.4:claims");
  // ⑥ §7.6.4 / §7.10.2 的 minimal 省字节
  if (parseMinimalSavesBytes(docText, "### 7.6.4") !== F.minimalSavesBytes) out.push("§7.6.4:minimalSaves");
  if (parseMinimalSavesBytes(docText, "### 7.10.2") !== F.minimalSavesBytes) out.push("§7.10.2:minimalSaves");
  return out;
}

test("g-715 att-004 验收②：改字节不改冻结节 ⇒ 冻结节比对不再红（六条比对全部只认冻结常量）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  // 正向前置：真实冻结常量下六条比对全部通过（否则下面的负向结论无意义）。
  assert.deepEqual(frozenMismatches(docText, FROZEN_VALUES), [], "前置：当前文档必须与真实冻结常量一致");
  // 核心：文档**一字未动**，只把冻结真值换成「另一套数字」（= 措辞改了、字节漂了、
  // 冻结节照旧留档）。比对器若偷偷仍读当前实测，这里就会复现出真实差异 ⇒ 变红。
  const drift = (base: Record<string, number>) =>
    Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v + 1])) as Record<string, number>;
  const drifted = drift(FROZEN_VALUES.anchorSnapshot);
  const shifted = {
    ...FROZEN_VALUES,
    anchorSnapshot: drifted,
    anchorLine: ["S1", "S2", "S3", "S4", "S5", "S6", "S7"].map((k) => `${k}=${drifted[k]}`).join(" "),
    snapshot772: ["S1", "S2", "S3", "S4", "S5", "S6", "S7"].map((k) => `${k}=${drifted[k]}`).join(" "),
    measuredColumn798: drift(FROZEN_VALUES.measuredColumn798),
    minimalSavesByteClaims: [FROZEN_VALUES.minimalSavesBytes + 1],
    minimalSavesBytes: FROZEN_VALUES.minimalSavesBytes + 1,
  } as typeof FROZEN_VALUES;
  assert.notDeepEqual(shifted, FROZEN_VALUES, "前置：漂移真值必须真的不同");
  // 文档没动，但真值变了 ⇒ 文档与**新真值**确实不一致 ⇒ 比对器必然报差异。
  // 这恰恰证明它认的是 `F`（而不是当前实测）：差异列表必须**精确等于**「被漂移的那些项」。
  const got = frozenMismatches(docText, shifted);
  assert.ok(got.length > 0, "文档 vs 漂移真值必须有不一致（否则比对器恒真，等于没比）");
  // 反向：把**文档**按同一套漂移同步改掉（等价于「冻结节随历史留档一起改」），再比对 ⇒ 必须复绿。
  // 用全局字符串替换：`anchorLine` 与 `snapshot772` 在 §7.6.2/§7.6.4/§7.7.2 里是**同一串**，
  // 按节逐个替换会二次漂移（先改一次命中两节，再改时又命中）。
  assert.notEqual(shifted.anchorLine, FROZEN_VALUES.anchorLine, "前置：锚点串必须漂移");
  assert.notEqual(shifted.snapshot772, FROZEN_VALUES.snapshot772, "前置：快照串必须漂移");
  // ⚠️ `anchorLine` 与 `snapshot772` 当前是**同一串**：第二次替换会再 +1（二次漂移），
  // 故只替换一次（两者字符串相等时后者已被前者覆盖）。
  let docDrifted = docText.split(FROZEN_VALUES.anchorLine).join(shifted.anchorLine);
  if (FROZEN_VALUES.snapshot772 !== FROZEN_VALUES.anchorLine) {
    docDrifted = docDrifted.split(FROZEN_VALUES.snapshot772).join(shifted.snapshot772);
  }
  // §7.9.8 的「1.4-F 实测」列：逐行 +1（其它表的行形状含 `/` 或百分数，不匹配此正则）。
  docDrifted = docDrifted.replace(/^(\| S\d [^|]* \| \d+ \| \*\*)(\d+)(\*\* \| \*\*[+\u2212-][\d.]+%\*\*[^\n]*)$/gm,
    (_m, a, n, b) => `${a}${Number(n) + 1}${b}`);
  docDrifted = docDrifted
    .split(`省 **${FROZEN_VALUES.minimalSavesBytes} B**`).join(`省 **${shifted.minimalSavesBytes} B**`)
    .split(`\`${FROZEN_VALUES.minimalSavesBytes} B\` 是唯一当前值`).join(`\`${shifted.minimalSavesBytes} B\` 是唯一当前值`)
    .split(`当前档间差为 **${FROZEN_VALUES.minimalSavesBytes} B**`).join(`当前档间差为 **${shifted.minimalSavesBytes} B**`)
    .split(`\`minimalSavesTier2Bytes\` 同为 ${FROZEN_VALUES.minimalSavesBytes}`).join(`\`minimalSavesTier2Bytes\` 同为 ${shifted.minimalSavesBytes}`);
  assert.notEqual(docDrifted, docText, "前置：文档漂移必须命中");
  assert.deepEqual(
    frozenMismatches(docDrifted, shifted), [],
    "文档与冻结常量同步漂移时必须复绿 —— 冻结节比对不含任何「当前实测」真值（这就是「改字节不再红」）",
  );
});

test("g-715 att-004 验收①：篡改文档冻结节数字 ⇒ 冻结节比对必须红（冻结不是没人看）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  assert.deepEqual(frozenMismatches(docText, FROZEN_VALUES), [], "前置：当前文档与冻结常量一致");
  const cases: Array<[string, string]> = [
    ["§7.6.2 基准行的 S1", docText.replace(FROZEN_VALUES.anchorLine, FROZEN_VALUES.anchorLine.replace(`S1=${FROZEN_VALUES.anchorSnapshot.S1}`, `S1=${FROZEN_VALUES.anchorSnapshot.S1 + 1}`))],
    ["§7.9.8 的 S1 实测列", docText.replace("| g-688 骨架后 |", "| g-688 骨架后 |")
      .replace(new RegExp(`(\\| S1 [^|]* \\| \\d+ \\| \\*\\*)${FROZEN_VALUES.measuredColumn798.S1}(\\*\\*)`), `$1${FROZEN_VALUES.measuredColumn798.S1 + 1}$2`)],
    ["§7.10.2 的 minimal 省字节", docText.replace(`省 **${FROZEN_VALUES.minimalSavesBytes} B**`, `省 **${FROZEN_VALUES.minimalSavesBytes + 1} B**`)],
  ];
  for (const [label, tampered] of cases) {
    assert.notEqual(tampered, docText, `前置：${label} 的篡改必须命中当前文档`);
    assert.ok(frozenMismatches(tampered, FROZEN_VALUES).length > 0, `${label} 被篡改后必须与冻结常量不等 ⇒ 冻结守卫因此判红`);
  }
});

test("g-715 判据 13：§7.9.9 的「三层」列与 §10.6 总表都等于当前生成表（同步断言，漂移即红）", () => {
  const table = renderReportTable(readMeasurement(measurePayload()));
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  // ① §7.9.9 的「三层」列同样来自生成表（它是最容易被措辞改动带偏的一列）。
  for (const r of table.rows as any[]) {
    const line = new RegExp(`^\\| ${r.key} \\|[^\\n]*$`, "m").exec(sectionText(docText, "### 7.9.9")!)?.[0];
    assert.ok(line, `§7.9.9 必须有 ${r.key} 行`);
    assert.equal(line!.trim().endsWith(`| ${r.tier3Bytes} |`), true, `${r.key} 的三层字节必须等于生成表（${r.tier3Bytes}）`);
  }
  // ② §10.6 总/固定表：**逐格**等于 `renderTotalsTable()` 的生成结果（判据 13）。
  //    修前对当前文档只断言 `same.ok`，没断言 `same.changed === false` —— §10.6 数字漂移不会被发现。
  const totals = renderTotalsTable(table);
  const sec106 = sectionText(docText, "### 10.6");
  assert.ok(sec106, "文档必须含 §10.6 总/固定表");
  assert.equal(sec106!.includes(totals.markdown), true,
    "§10.6 必须逐字包含生成的总/固定表（数字漂移必须被这条断言发现，而不是靠人看）");
  // ③ 用写回函数再核一次：当前文档**无需改动**（changed === false）即为同步。
  const same = writeBackDocument(docText, {}, table);
  assert.equal(same.ok, true, `当前文档必须可写回（实测 ${same.reason}）`);
  assert.equal(same.changed, false, "当前文档写回必须 changed===false ⇒ §7.9.9 与 §10.6 都与生成表同步；changed===true 即数字漂移");
});

test("g-715 裁决 B：§7.6.4 的 minimal 省字节 == 冻结常量（不是当前实测档间差）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const documented = parseMinimalSavesBytes(docText, "### 7.6.4");
  assert.ok(documented !== null, "§7.6.4 必须有一处可解析的「`minimal` 省 **<N> B**」（读不到即红）");
  // att-004：原先拿 `profileMatrix` 的 tier2 档间差做真值，于是本节必须跟着改字节手改。
  // 现在只与冻结常量比对；「当前档间差到底是多少」由 §7.9.9 生成表同步断言 + measure 自断言守。
  assert.equal(
    documented, FROZEN_VALUES.minimalSavesBytes,
    `§7.6.4 写 minimal 省 ${documented} B，冻结常量 ${FROZEN_VALUES.minimalSavesBytes} B ⇒ 冻结节被改动`,
  );
  // 与 §7.10.2 的同一处必须**互相一致**（矛盾的文档比没有文档更坏）。
  assert.equal(parseMinimalSavesBytes(docText, "### 7.10.2"), documented, "§7.6.4 与 §7.10.2 的 minimal 省字节必须一致");
});

test("冻结值解析器自证：§7.6.4 的 minimal 省字节解析器非空转（读不到 / 歧义都必须 null）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const real = parseMinimalSavesBytes(docText, "### 7.6.4");
  assert.equal(typeof real, "number", "前置：真实文档必须解析得出数字");
  // 负向对照 A：把数字篡改成别的值 ⇒ 解析器读到的**必须**跟着变（证明它读的是真文本）。
  const tampered = docText.split(`省 **${real} B**`).join("省 **1666 B**");
  assert.notEqual(tampered, docText, `前置：篡改必须命中（实测 real=${real}）`);
  assert.equal(parseMinimalSavesBytes(tampered, "### 7.6.4"), 1666, "篡改后解析器必须读到新值（否则解析器读的不是这段文本）");
  // 负向对照 B：该节没有这处写法 ⇒ null（不得返回默认值蒙混）。
  const stripped = docText.split(`纯净口径下 \`minimal\` 省 **${real} B**`).join("纯净口径下 minimal 的省量见 §7.9.9。");
  assert.notEqual(stripped, docText, "前置：删除必须命中");
  assert.equal(parseMinimalSavesBytes(stripped, "### 7.6.4"), null, "读不到时必须返回 null");
  // 负向对照 C：小节不存在 ⇒ null。
  assert.equal(parseMinimalSavesBytes(docText, "### 不存在的小节"), null, "小节缺失时必须返回 null");
  // 负向对照 D：同一节出现两次 ⇒ 歧义 ⇒ null（不得挑第一个）。
  const duplicated = docText.replace(`纯净口径下 \`minimal\` 省 **${real} B**`, `纯净口径下 \`minimal\` 省 **${real} B**，另处约省 **${real - 3} B**`);
  assert.equal(parseMinimalSavesBytes(duplicated, "### 7.6.4"), null, "同一节出现两处时必须判歧义（null）");
});

/* ─────────────────────────────────────────────────────────────────────────
 * g-708 att-002 阻断 4：**解析器的绑定范围**必须覆盖「唯一当前值」「当前档间差为」等表述
 *
 * att-001 只把 `省 **N B**` 这一种写法绑进测试，同一节的另外两处（`:651` 的「`1458 B` 是唯一当前值」、
 * `:655` 的「当前档间差为 **1458 B**」）写成了另一个数，`pass / fail 0` —— **同一节自相矛盾却全绿**。
 * 这是本系列反复踩的同一个坑：守住一处，漏掉旁边两处。
 * 现口径：本节**所有**「当前值」形态都收进同一集合，集合必须恰为 `{实测值}` 一个元素。
 * ───────────────────────────────────────────────────────────────────────── */

test("g-715 裁决 B：§7.6.4 的全部「当前值」表述必须一致，且都等于冻结常量（不是当前实测）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const claims = parseMinimalSavesByteClaims(docText, "### 7.6.4");
  assert.ok(claims !== null, "§7.6.4 必须至少解析出一处「当前值」表述（读不到即红）");
  // att-004：这里原先拿 `measurePayload().profileMatrix` 的档间差做真值，于是本节仍被
  // 「必须等于当前实测」绑住 —— 改成只与冻结常量比对（当前实测由 §7.9.9/§10.6 生成表守）。
  assert.deepEqual(
    claims, FROZEN_VALUES.minimalSavesByteClaims,
    `§7.6.4 的「当前值」表述实测 ${JSON.stringify(claims)}，冻结常量 ${JSON.stringify(FROZEN_VALUES.minimalSavesByteClaims)} B ⇒ 本节必须少而一致`,
  );
  // 另两种形态必须**真的存在**（否则「一致」可能只是因为只有一种写法，回到只绑一行的老坑）。
  const sec = sectionText(docText, "### 7.6.4") ?? "";
  assert.match(sec, /`\d+\s*B`\s*是唯一当前值/, "前置：本节必须含「`<N> B` 是唯一当前值」这一形态（att-001 的漏点之一）");
  assert.match(sec, /当前档间差为\s*\*\*\d+\s*B\*\*/, "前置：本节必须含「当前档间差为 **<N> B**」这一形态（att-001 的漏点之二）");
});

test("冻结值解析器范围负向对照：把 §7.6.4 任一处改成别的值 ⇒ 集合出现两个值（必须红）", () => {
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const claims = parseMinimalSavesByteClaims(docText, "### 7.6.4")!;
  assert.equal(claims.length, 1, "前置：修好的文档只有一个「当前值」");
  const real = claims[0];
  // 逐一篡改**每一种**形态：只要漏掉其中任一种，该形态的篡改就检测不到（= att-001 的坑）。
  const templates = [
    [`省 **${real} B**`, "省 **1666 B**", "粗体「省 N B」"],
    [`当前档间差为 **${real} B**`, "当前档间差为 **1458 B**", "「当前档间差为 N B」"],
    [`\`${real} B\` 是唯一当前值`, "`1458 B` 是唯一当前值", "「N B 是唯一当前值」"],
    [`\`minimalSavesTier2Bytes\` 同为 ${real}`, "`minimalSavesTier2Bytes` 同为 1458", "「minimalSavesTier2Bytes 同为 N」"],
  ] as const;
  for (const [from, to, label] of templates) {
    const tampered = docText.replace(from, to);
    assert.notEqual(tampered, docText, `前置：篡改 ${label} 必须命中当前文档`);
    const got = parseMinimalSavesByteClaims(tampered, "### 7.6.4");
    assert.notEqual(got, null, `${label}：篡改后仍须解析得出`);
    assert.equal(got!.length, 2, `${label}：篡改后必须出现两个不同的「当前值」⇒ 判红（实测 ${JSON.stringify(got)}）`);
    assert.ok(got!.includes(real), `${label}：必须仍含真实值 ${real}`);
    // 还原 ⇒ 恢复唯一值（证明上面那条红确实是篡改带来的）。
    assert.deepEqual(parseMinimalSavesByteClaims(docText, "### 7.6.4"), [real], `${label}：还原后必须复绿`);
  }
  // 边界：小节不存在 ⇒ null；整节无「当前值」形态 ⇒ null（不得返回默认值蒙混）。
  assert.equal(parseMinimalSavesByteClaims(docText, "### 不存在的小节"), null, "小节缺失时必须返回 null");
  assert.equal(parseMinimalSavesByteClaims("### 7.6.4\n\n本节什么都没写。\n\n### 下一节\n", "### 7.6.4"), null, "无可解析形态时必须返回 null");
});

test("冻结值解析器自证：三档表与降幅表解析器非空转（读不到必须 null）", () => {
  const md = [
    "| S1 | 2856 | 9505 / 4301 | 11238 / 6034 | 12799 / 7595 | 2348 |",
    "| S1 简单文案 | 10671 | **11238** | **+5.31%**（涨） |",
    "| S2 普通 Bug | 13519 | **13220** | **−2.21%** |",
  ].join("\n");
  assert.deepEqual(parseTierRow(md, "S1"), {
    tier1Bytes: 2856,
    minimal: { totalBytes: 9505, tier2Bytes: 4301 },
    standard: { totalBytes: 11238, tier2Bytes: 6034 },
    guided: { totalBytes: 12799, tier2Bytes: 7595 },
    tier3Bytes: 2348,
  });
  assert.deepEqual(parseDeltaRow(md, "S1"), { baselineBytes: 10671, measuredBytes: 11238, documentedPct: 5.31 });
  assert.equal(parseDeltaRow(md, "S2")!.documentedPct, -2.21, "负号（U+2212 或 ASCII 减号）必须都识别");
  assert.equal(computeDeltaPct(13519, 13220), -2.21, "降幅必须由字节算出");
  assert.equal(computeDeltaPct(10671, 11238), 5.31);
  // 负向：读不到必须 null，而不是返回一个默认值蒙混。
  assert.equal(parseTierRow(md, "S9"), null);
  assert.equal(parseDeltaRow(md, "S9"), null);
  assert.equal(parseTierRow("| S1 | 2856 | 9505 |", "S1"), null, "列数不足必须 null");
  assert.equal(parseDeltaRow("| S1 | 10671 | 11238 |", "S1"), null, "缺百分数必须 null");
});

test("冻结值与实测对账：§7.9.9 三档表逐行逐列 == measure --profiles 的 profileMatrix", () => {
  const payload = measurePayload();
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const sec = sectionText(docText, "### 7.9.9");
  assert.ok(sec, "文档必须含 §7.9.9");
  assert.ok(Array.isArray(payload.profileMatrix) && payload.profileMatrix!.length === 7, "measure 必须产出七行三档矩阵");
  const byKey = new Map<string, any>(payload.profileMatrix!.map((r: any) => [/(S\d+)/.exec(r.id)![1], r]));
  for (const key of ["S1", "S2", "S3", "S4", "S5", "S6", "S7"]) {
    const row = byKey.get(key);
    assert.ok(row, `measure 矩阵必须有样本 ${key}`);
    const doc = parseTierRow(sec!, key);
    assert.ok(doc, `§7.9.9 必须有一行可解析的 ${key} 表行（读不到即红，不得静默跳过）`);
    const measured = {
      tier1Bytes: row.rows.standard.tier1Bytes,
      minimal: { totalBytes: row.rows.minimal.totalBytes, tier2Bytes: row.rows.minimal.tier2Bytes },
      standard: { totalBytes: row.rows.standard.totalBytes, tier2Bytes: row.rows.standard.tier2Bytes },
      guided: { totalBytes: row.rows.guided.totalBytes, tier2Bytes: row.rows.guided.tier2Bytes },
      tier3Bytes: row.rows.standard.tier3Bytes,
    };
    assert.deepEqual(doc, measured, `§7.9.9 的 ${key} 行与实测不符（文档必须绑实测，不得手抄）`);
  }
});

test("g-715 裁决 B：§7.9.8 降幅表逐行 == 冻结基线 / 冻结实测列 / 由这两者算出的百分数", () => {
  // att-004：原先实测列与 `measurePayload().standardSnapshot` 比对 ⇒ 改字节就要手改本表。
  // 现在两侧都是**冻结常量**，本节的自我一致性（百分数确实由这两列算出）仍被守。
  const measured = FROZEN_VALUES.measuredColumn798;
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const sec = sectionText(docText, "### 7.9.8");
  assert.ok(sec, "文档必须含 §7.9.8");
  // g-688 冻结基线（§7.1「骨架前」）—— 这是**历史留档值**，它不参与闸门，但对账它才能证明
  // 「降幅确实按 g-688 基线算」，而不是用别的分母算出一个更好看的数字。
  const G688_BASELINE: Record<string, number> = { S1: 10671, S2: 13519, S3: 13517, S4: 13671, S5: 14167, S6: 14566, S7: 13626 };
  for (const key of Object.keys(G688_BASELINE)) {
    const doc = parseDeltaRow(sec!, key);
    assert.ok(doc, `§7.9.8 必须有一行可解析的 ${key} 表行`);
    assert.equal(doc!.baselineBytes, G688_BASELINE[key], `${key} 的基线列必须仍是 g-688 冻结值（不得偷换分母）`);
    assert.equal(doc!.measuredBytes, measured[key], `${key} 的实测列必须等于冻结常量（冻结节被改动 ⇒ 红）`);
    const pct = computeDeltaPct(doc!.baselineBytes, doc!.measuredBytes)!;
    assert.ok(
      Math.abs(doc!.documentedPct - pct) <= 0.005,
      `${key} 的降幅写 ${doc!.documentedPct}%，由冻结列算得 ${pct}% ⇒ 本节自我不一致`,
    );
  }
});

test("measure 侧：七样本逐样本求值，G1–G6 全绿 + G6 构造性对照成立（G7 属跨语言对，由本文件专属用例覆盖）", () => {
  const payload = measurePayload();
  assert.ok(payload.guardsV14F, "measure --json 必须含 guardsV14F（v1.4.0-F 的守卫总账）");
  assert.deepEqual(payload.guardsV14F!.failed, [], `七条守卫在真实产物上不得有红：${JSON.stringify(payload.guardsV14F!.failed)}`);
  assert.ok(payload.guardsV14F!.rows.length >= 7, `逐样本行数必须覆盖全部样本（实测 ${payload.guardsV14F!.rows.length}）`);
  for (const row of payload.guardsV14F!.rows) {
    // 空转对照：每行**必须**真的求值过 6 条以上守卫（G7 是跨语言对，在 measure 单语样本上不求值）。
    const ids = Object.keys(row.guards).filter((id) => row.guards[id] && typeof row.guards[id].ok === "boolean");
    assert.ok(ids.length >= 6, `${row.sample} 求值的守卫数不足（实测 ${JSON.stringify(Object.keys(row.guards))}）`);
    for (const id of ids) {
      if (id === "G6Negative") continue;
      assert.equal(row.guards[id].ok, true, `${row.sample} 的 ${id} 必须为绿`);
    }
    // G6 的构造性对照：裁掉边界签名后必须红（`ok:true` 表示「裁了还是绿」= 断言无判别力）。
    assert.equal(row.guards.G6Negative?.ok, true, `${row.sample} 的 G6 构造性对照必须证明「裁掉边界 ⇒ 红」`);
  }
});

test("measure 侧：G5 结论依赖被测逻辑（返工样本真的求值，非恒真）", () => {
  const payload = measurePayload();
  const rows = payload.guardsV14F!.rows;
  // att-001 的缺陷是 5/7 样本写死 `ok: true`。这里给出两条可核实的证据：
  const evaluated = rows.filter((r: any) => typeof r.guards.G5?.reason === "string" || r.guards.G5?.ok === true);
  assert.equal(evaluated.length, rows.length, "每个样本的 G5 都必须由判定器求值（不得有写死分支）");
  for (const row of rows) {
    const g5 = row.guards.G5;
    assert.ok(g5, `${row.sample} 必须求值 G5`);
    assert.equal(g5.anchorsFound, true, `${row.sample}: 三层锚点必须能找到（找不到即判红）`);
    // 正向证据：锚点声明数可以是 0（该样本**没有卡片正文**），但**判定器必须真的跑过**。
    //
    // ⚠️ g-707 att-003 订正：att-002 在这里断言「返工样本必须有非空锚点集合」——
    // 那是**与 1.4-D 直接冲突**的口径：返工形态**故意**剥离卡片正文、只留 id/digest 摘要
    // （见 §7.8.1 与 `checkG5CurrentVsHistory` 的两种形态表），故 S5/S6 实测 0 锚点
    // 才是**正确**行为。要求返工样本有正文锚点，等于要求产品做错事。
    // 现在改为按**产品粒度**断言：有卡片的样本必须有锚点；没有卡片正文的样本必须显式留痕 `0`。
    if (row.rework) {
      assert.equal(g5.mode, "rework", `${row.sample}: 返工样本必须按返工形态判定`);
      // 返工形态的判别力由「参考区必须在第二层之前」承担（`reference-zone-missing-or-late`）。
      // 这里断言该机制**真的在跑**：要么有正文锚点，要么参考区判定为真。
      assert.equal(
        g5.anchorsDeclared > 0 || typeof g5.reason !== "string",
        true,
        `${row.sample}（返工）：锚点数与参考区判定必须给出可核实的结论（实测 anchorsDeclared=${g5.anchorsDeclared}）`,
      );
    } else {
      assert.equal(g5.mode, "plain", `${row.sample}: 非返工样本必须按非返工形态判定`);
      assert.equal(g5.markerAt >= 0, true, `${row.sample}: 必须真的定位到「非任务」标记位置（markerAt）`);
    }
  }
  // 全局正向证据（防「所有样本都 0 锚点 ⇒ 这条断言空转」）：
  // 至少有一个**非返工且带卡片**的样本必须有非空锚点集合 —— S4 就是这样的样本。
  const nonReworkWithAnchors = rows.filter((r: any) => !r.rework && r.guards.G5.anchorsDeclared > 0);
  assert.ok(
    nonReworkWithAnchors.length >= 1,
    `必须至少有一个非返工样本真的带正文锚点参与位置断言（实测 ${JSON.stringify(rows.map((r: any) => [r.sample, r.guards.G5.anchorsDeclared]))}）`,
  );
});

test("measure 侧：G6 对**真实派发产物**求值，不是对重新渲染的纪律正文（阻断 2）", () => {
  // 这是 att-001 的阻断点：G6 传的是 `ops.renderExecutionDiscipline(...)` 的输出，
  // 真实派发链路若丢失/裁剪纪律正文，G6 仍然绿。
  // 证据一：源码形状 —— G6 的入参必须是 `prompt`，不得是 `renderExecutionDiscipline(`。
  const src = readFileSync(join(repoRoot, "scripts", "measure-execution-prompt.mjs"), "utf8");
  const g6At = src.indexOf("guards.checkG6BoundariesPreserved(prompt, g6Spec)");
  assert.ok(g6At > 0, "measure 必须对捕获的真实 prompt 调用 checkG6BoundariesPreserved");
  const g6Call = src.slice(src.lastIndexOf("row.guards.G6 =", g6At), g6At + 60);
  assert.equal(/renderExecutionDiscipline/.test(g6Call.split("\n").slice(0, 2).join("\n")), false, "G6 的**被测文本**不得是重新渲染的纪律正文");
  // 证据二：每个样本都有构造性对照 —— 从真实产物裁掉本档边界签名后，判定器必须红。
  const payload = measurePayload();
  for (const row of payload.guardsV14F!.rows) {
    assert.ok(row.guards.G6Negative, `${row.sample}: 必须记录 G6 的构造性对照结果`);
    assert.equal(row.guards.G6Negative.ok, true, `${row.sample}: 「裁掉边界 ⇒ 红」必须成立`);
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * g-707 att-003：阻断 ①②③ 的**端到端**对照（真实派发产物，不是手工拼串）
 * ───────────────────────────────────────────────────────────────────────── */

test("G5 生产路径端到端：正常产物 exit=0；抄真实卡片正文后 exit=1 且点名 <样本>/G5（阻断 1）", () => {
  // ① 正常路径（不带任何专用开关）：必须整体绿、退出码 0。
  //    g-715：`path: "normal"` 显式签名，与下面的 `"polluted"` **分桶**（判据 8 不跨路径复用）。
  const normal = runMeasureWithArgs([], "normal");
  assert.equal(normal.status, 0, `正常 measure 必须 exit=0（实测 ${normal.status}）；stderr=${normal.stderr}`);
  assert.deepEqual(normal.payload.guardsV14F.failed, [], `正常产物的守卫总账必须为空：${JSON.stringify(normal.payload.guardsV14F.failed)}`);

  // ② 负向：把**真实卡片正文**抄进 `## 当前任务`，且判定器**不补任何参**（锚点从抄写后产物重新结构化）。
  // 变体开关必须显式声明（g-715 att-002）：污染路径同样补 `--no-variant`，与判定口径无关，只决定「跑不跑变体」。
  const planted = runMeasureWithArgs(["--plant-normal-path", "--no-variant"], "polluted");
  assert.equal(planted.status, 1, `抄正文后 measure 必须 exit=1（实测 ${planted.status}）`);
  const failed: string[] = planted.payload.guardsV14F.failed;
  const g5 = failed.filter((f) => f.endsWith("/G5"));
  assert.ok(g5.length >= 1, `guardsV14F.failed 必须出现 <样本>/G5（实测 ${JSON.stringify(failed)}）`);
  // ③ 被抄的必须是**真实卡片正文**（阻断 2），不得是框架说明行。
  const FRAME = "本段不改变本次任务，仅解释候选为何如此设计。";
  for (const row of planted.payload.guardsV14F.rows) {
    const plantedAnchor = row.guards.G5?.plantedAnchor;
    if (!plantedAnchor) continue;
    assert.notEqual(plantedAnchor, FRAME, `${row.sample}: 不得抄框架说明行（阻断 2 的原始形态）`);
    assert.notEqual(plantedAnchor, "【历史约束·仅供理解，非任务】", `${row.sample}: 不得抄「非任务」标记行`);
    // 被抄行必须真实出现在 `## 历史卡片` 段里 —— 这才是「卡片正文」的定义。
    assert.ok(
      String(plantedAnchor).length >= 8,
      `${row.sample}: 被抄行太短，不像正文（实测 ${JSON.stringify(plantedAnchor)}）`,
    );
  }
  const rowsWithPlant = planted.payload.guardsV14F.rows.filter((r: any) => r.guards.G5?.plantedAnchor);
  assert.ok(rowsWithPlant.length >= 1, "必须至少有一个样本真的被抄了正文（否则这条对照空转）");
  for (const row of rowsWithPlant.filter((r: any) => failed.includes(`${r.sample}/G5`))) {
    assert.ok(
      (row.guards.G5.misplaced ?? []).some((m: any) => m.anchor === row.guards.G5.plantedAnchor),
      `${row.sample}: 判红的 misplaced 必须指向**被抄的那一行正文**（实测 ${JSON.stringify(row.guards.G5.misplaced)}）`,
    );
  }
});

test("G6 核心项端到端：missingCoreItems 对真实产物求值 —— 裁掉核心项必须变红（阻断 3）", () => {
  const payload = measurePayload();
  // ① 正向：每个样本的 G6 都记录了对**真实产物**求得的 missingCoreItems（空 = 齐全）。
  for (const row of payload.guardsV14F!.rows) {
    const miss = row.guards.G6?.missingCoreItems;
    assert.ok(Array.isArray(miss), `${row.sample}: G6 必须记录对真实产物求得的 missingCoreItems（实测 ${JSON.stringify(miss)}）`);
    assert.deepEqual(miss, [], `${row.sample}: 真实产物必须含全部五条不可裁剪项（实测缺 ${JSON.stringify(miss)}）`);
    // ② 构造性对照：从真实产物裁掉核心项后，G6 必须仍然判红。
    assert.ok(row.guards.G6CoreNegative, `${row.sample}: 必须记录 G6 核心项的构造性对照`);
    assert.equal(row.guards.G6CoreNegative.ok, true, `${row.sample}: 「裁掉核心项 ⇒ 红」必须成立（实测 ${JSON.stringify(row.guards.G6CoreNegative.carved)}）`);
  }
  // ③ 源码形状：missingCoreItems 必须来自 `prompt`，不得来自重新渲染的纪律正文。
  const src = readFileSync(join(repoRoot, "scripts", "measure-execution-prompt.mjs"), "utf8");
  assert.ok(
    /const missingCoreItems = ops\.missingExecutionProfileCoreItems\(prompt\)/.test(src),
    "missingCoreItems 必须由 `ops.missingExecutionProfileCoreItems(prompt)` 求得",
  );
  assert.equal(
    /missingExecutionProfileCoreItems\(zhDiscipline\)/.test(src),
    false,
    "不得再对 renderExecutionDiscipline 的重渲染结果求值（那正是阻断 3）",
  );
});

test("G6 核心项直接对照：把 S2 真实产物里的「削弱既有测试」删掉 ⇒ G6 必须 ok:false（阻断 3 实测形态）", () => {
  // 这是复核给出的**具体**失败形态：删掉该条后 G6 曾返回 `{ok:true, missing:[]}`。
  // 用真实渲染产物（正常路径的夹具），而不是手工拼的纪律正文。
  const payload = measurePayload();
  assert.ok(payload.guardsV14F!.rows.length >= 1, "前置：必须有真实派发产物");
  // 从每个样本的真实产物里裁掉「削弱既有测试」锚点的所有出现，G6 必须判红。
  const anchors = EXECUTION_PROFILE_CORE_ANCHORS["no_test_weakening" as keyof typeof EXECUTION_PROFILE_CORE_ANCHORS];
  assert.ok(anchors && anchors.length > 0, "前置：no_test_weakening 必须有登记锚点");
  // 用 S2 形状的渲染产物（真实夹具）做直接对照 —— 不依赖 measure 复跑。
  const s2 = renderZh();
  let doctored = s2;
  for (const a of anchors) doctored = doctored.split(a).join("（已删除）");
  assert.notEqual(doctored, s2, `前置：S2 形状产物里必须真的含该条锚点（实测锚点 ${JSON.stringify(anchors)}）`);
  const missing = missingExecutionProfileCoreItems(doctored);
  assert.ok(missing.includes("no_test_weakening"), `裁掉后必须点名 no_test_weakening（实测 ${JSON.stringify(missing)}）`);
  const r = checkG6BoundariesPreserved(doctored, { lang: "zh", profile: "standard", missingCoreItems: missing });
  assert.equal(r.ok, false, "裁掉「削弱既有测试」后 G6 必须判红（不得是 {ok:true, missing:[]}）");
});

test("measure 侧：G3 的用户材料排除可审计（排除前命中与非空排除各自留痕）", () => {
  const payload = measurePayload();
  const withMaterial = payload.guardsV14F!.rows.filter((r: any) => (r.guards.G3?.beforeExclusion ?? []).length > 0);
  // S2 的 brief 原文就写着「仍提及 graph_write_results 的缺陷」——它是**用户材料**，不是框架指导。
  assert.ok(withMaterial.length >= 1, "必须至少有一个样本在排除前命中工具名（否则这条排除逻辑从未被真实触发过）");
  for (const row of withMaterial) {
    assert.equal(row.guards.G3.ok, true, `${row.sample}：用户材料里的工具名不得被判成框架违规`);
    assert.equal(row.guards.G3.userMaterialExcluded, true, `${row.sample}：必须真的做了排除（留痕）`);
    assert.deepEqual(row.guards.G3.offending, [], `${row.sample}：框架文本里不得残留不可用工具名`);
  }
});

test("死资产：executor-discipline 在真实派发链路零调用点，且被显式标注 deprecated", () => {
  // 这是 1.4-E 留下的待办：该资产维护着旧状态汇报口径，但没有任何调用点。
  // 风险是「维护者以为它有效，照着改而不生效」。本用例把「零调用点」钉成可复算断言。
  const hostSrc = readFileSync(join(repoRoot, "dsh-graph-host", "index.js"), "utf8");
  // ① 两个模板函数只有定义行，没有任何调用。
  for (const fn of ["executorDisciplineTemplate", "fillExecutorDisciplineTemplate"]) {
    // 按**行**判定，只保留可能含调用的行（去掉注释行），再看是否出现 `fn(` 形态。
    // 注释里提到函数名是合法的（本目标自己就加了废弃说明），不能算调用点。
    const codeLines = hostSrc
      .split("\n")
      .filter((line) => {
        const t = line.trim();
        return t && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
      });
    const callLines = codeLines.filter((line) => {
      const re = new RegExp(`(^|[^\\w.])${fn}\\s*\\(`);
      const m = line.match(re);
      if (!m) return false;
      // 定义行 `function fn(` / `export function fn(` 不算调用。
      return !new RegExp(`function\\s+${fn}\\s*\\(`).test(line);
    });
    assert.equal(callLines.length, 0, `${fn} 必须零调用点（实测调用行：${JSON.stringify(callLines.map((l) => l.trim().slice(0, 90)))}）`);
  }
  // ② 注册表里两项都被显式标注 deprecated（而不是靠注释口头说明）。
  const registryLines = hostSrc.split("\n").filter((l) => l.includes('"executor-discipline.'));
  assert.equal(registryLines.length, 2, `注册表必须恰有两条 executor-discipline 条目（实测 ${registryLines.length}）`);
  for (const line of registryLines) {
    assert.match(line, /deprecated:\s*true/, `注册表条目必须显式标 deprecated：${line.trim().slice(0, 80)}`);
  }
  // ③ 当前的纪律真源确实另有其资产（防「废弃了但没替代品」）。
  for (const lang of ["zh", "en"]) {
    assert.ok(existsSync(join(repoRoot, "prompts", `execution-profile-discipline.${lang}.md`)), `纪律真源 execution-profile-discipline.${lang}.md 必须存在`);
  }
});

test("g-715 裁决 B：§7.10.2 的 minimal 省字节 == 冻结常量（不是当前实测）", () => {
  // att-004：原先与 `measurePayload().profileMatrix` 的档间差对账 ⇒ 改字节就要手改 §7.10.2。
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  // **只在 1.4-F 小节里找**：§7.6.3 的 1677 B 是 1.4-B 时代的历史留档（有上下文说明），
  // 在全文档里 grep「minimal 省」会命中它，从而让本断言在正确产物上误红 —— 那是口径错误，不是产品缺陷。
  const secStart = docText.indexOf("## 7.10");
  const sec710 = docText.indexOf("### 7.10.2");
  assert.ok(sec710 > 0 && secStart > 0, "文档必须含 §7.10.2（minimal 口径说明）");
  const secScope = docText.slice(sec710, docText.indexOf("### 7.10.3", sec710));
  const inline = /省\s*\*\*(\d+)\s*B\*\*/s.exec(secScope);
  const documented = inline ? Number(inline[1]) : null;
  assert.ok(documented !== null, "文档必须写明 minimal 省下的字节数（可解析）");
  assert.equal(documented, FROZEN_VALUES.minimalSavesBytes,
    `文档写 minimal 省 ${documented} B，冻结常量 ${FROZEN_VALUES.minimalSavesBytes} B ⇒ 冻结节被改动`);
});
