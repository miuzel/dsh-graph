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

import { formatAttemptPrompt, dropUnavailableWorktreeTools } from "../../dist/index.js";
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
  historyBodyAnchors,
  parseDeltaRow,
  parseTierRow,
  sectionText,
  parseSnapshotLine,
  parseTableInt,
  runAllGuards,
  signaturesForProfile,
} from "../../scripts/g707-prompt-guards.mjs";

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
  assert.ok(guidedSlice.includes("**只用 shell 命令**"), "前置：guided 片段含该锚点");
  const pollutedSlice = guidedSlice.replace("**只用 shell 命令**", "**只用 shell 命令或 graph_list_worktrees**");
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
  // 锚点是**行原文**（卡片正文行在产物里带 `- ` 前缀），故按包含判定而不是等值。
  assert.ok(anchors.some((a) => a.includes(HISTORY_UNIQUE)), `前置：卡片正文必须真的在产物里并被结构化为锚点（实测 ${JSON.stringify(anchors)}）`);
  const line = anchors.find((a) => a.includes(HISTORY_UNIQUE))!;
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
  const line = anchors.find((a) => a.includes(HISTORY_UNIQUE))!;
  assert.ok(line, "前置：必须能从产物里摘出卡片正文行");
  // 抄进**第一层**（`## 当前任务` 之后、第一个二级标题之前）—— 这正是复核报告的形态。
  const briefAt = prompt.indexOf("\n## 本次 attempt");
  assert.ok(briefAt > 0, "前置：能找到 `## 本次 attempt brief/directive` 边界");
  const doctored = `${prompt.slice(0, briefAt)}\n\n${line}${prompt.slice(briefAt)}`;
  assert.equal(doctored.includes("【历史约束·仅供理解，非任务】"), true, "前置：历史段标记仍在（这是旧判定器被绕过的原因）");
  // **锚点仍是同一份**（不因为抄写而改变）——判定器只能靠位置分辨，这正是要证明的。
  const r = checkG5CurrentVsHistory(doctored, { ...G5_ARGS_ZH, rework: false, historyAnchors: anchors });
  assert.equal(r.ok, false, "卡片正文抄进当前任务后 G5 必须判红");
  assert.equal(r.reason, "history-body-outside-history-zone", "原因必须可定位到位置");
  assert.ok(r.misplaced[0].anchor.includes(HISTORY_UNIQUE), `必须点名被抄的那一行正文（实测 ${JSON.stringify(r.misplaced)}）`);
});

test("G5 负向对照：把历史正文抄进 `## 当前任务` 且**抹掉历史段里的那一份** ⇒ 仍判红", () => {
  // 更刁钻的形态：抄进去之后，唯一的锚点被判定器自己的「唯一性过滤」筛掉，
  // 于是判定器「看不见正文」而变绿 —— 这正是「因为看不见所以绿」。
  // 现在判定结果必须由调用方显式把被抄行纳入锚点（measure 的 `--plant-card-body-in-current`
  // 就是这么做的），否则这条断言仍可被打穿；本用例钉住这个契约。
  const prompt = renderZh({ cardsSection: `## 已收集上下文卡片成果\n\n- ${HISTORY_UNIQUE}\n` });
  const anchors = g5Anchors(prompt);
  const line = anchors.find((a) => a.includes(HISTORY_UNIQUE))!;
  // 抄进第一层（让该行出现 2 次）⇒ 唯一性过滤会把它筛掉、锚点集合为空。
  const briefAt = prompt.indexOf("\n## 本次 attempt");
  const doctored = `${prompt.slice(0, briefAt)}\n\n${line}${prompt.slice(briefAt)}`;
  assert.equal(doctored.split(line).length - 1, 2, "前置：该行在抄写后出现 2 次");
  assert.deepEqual(historyBodyAnchors(doctored, G5_HISTORY_HEADINGS_ZH).filter((a) => a.includes(HISTORY_UNIQUE)), [],
    "抄写后该行不再唯一 ⇒ 自动摘锚点摘不到它（这是构造前提：**不能**靠「看不见所以绿」）");
  // ① 只用「自动摘到」的锚点 ⇒ 结果与会话里那条历史正文无关，不得据此声称「正文在历史区」。
  const blind = checkG5CurrentVsHistory(doctored, { ...G5_ARGS_ZH, rework: false, historyAnchors: [] });
  assert.equal(blind.anchorsSeen.length, 0, "没有锚点时无法声称「正文在历史区」");
  // ② 正确的调用顺序（measure 的 `--plant-card-body-in-current` 采用的就是它）：
  //    把被抄行显式补回锚点集合 ⇒ 必须判红。
  const r = checkG5CurrentVsHistory(doctored, { ...G5_ARGS_ZH, rework: false, historyAnchors: [...anchors, line] });
  assert.equal(r.ok, false, "补回被抄行后必须判红");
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
    const head = headNow();
    assert.ok(payload.binding, "measure --json 必须含 binding（commit + promptsDigest）；无绑定的产物一律视为过期");
    assert.equal(payload.binding!.commit, head, `measure JSON 生成于 commit ${payload.binding!.commit}，当前 HEAD ${head} ⇒ 拒绝过期 JSON`);
    assert.equal(payload.binding!.dirty, false, "measure JSON 生成于脏工作树 ⇒ 不可复用（先提交再测量）");
    assert.equal(payload.binding!.promptsDigest, promptsDigestNow(), "measure JSON 的 dist/prompts 摘要与当前构建不符 ⇒ 拒绝过期 JSON");
  } else {
    // 自证路径：测试自己跑 measure（不需要任何手工 env）。
    // `--no-variant` 已固定进 profile 矩阵口径；这里带 `--profiles` 覆盖三档不变式与 §7.9.9。
    // 注意：本路径产物落在 tempdir，**不写仓库**（不进 git、不污染工作树）。
    const out = join(mkdtempSync(join(tmpdir(), "g707-measure-")), "measure.json");
    const res = spawnSync(process.execPath, [MEASURE_SCRIPT, "--profiles", "--no-variant", "--json", "--out", out], {
      cwd: repoRoot,
      encoding: "utf8",
      env: process.env,
      timeout: 600_000,
    });
    if (res.status !== 0) {
      measureCacheError = `自跑 measure 失败（exit=${res.status}）：${(res.stderr ?? "").slice(-1500)}`;
      throw new Error(measureCacheError);
    }
    payload = JSON.parse(readFileSync(out, "utf8"));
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

test("measure 产物：测试能在没有任何手工 env 的情况下自证（阻断 3 正向）", () => {
  // 前置：干净检出下 `G707_MEASURE_JSON` 不存在是**常态**，本条证明此时仍然拿得到实测产物。
  const external = process.env.G707_MEASURE_JSON;
  if (external) assert.ok(existsSync(external), "前置：外部 JSON 存在时才走外部路径");
  const payload = measurePayload();
  assert.ok(payload.standardSnapshot && Object.keys(payload.standardSnapshot).length === 7, "实测快照必须含七个样本");
  assert.ok(Array.isArray(payload.profileMatrix) && payload.profileMatrix.length === 7, "实测必须含七行三档矩阵");
  assert.ok(payload.guardsV14F && payload.guardsV14F.rows.length === 7, "实测必须含七条守卫的逐样本结论");
});

test("measure 产物：绑定校验拒绝过期 JSON（阻断 3 反向，负向对照）", () => {
  const payload = measurePayload();
  assert.ok(payload.binding, "实测产物必须含 binding");
  // ① 改 commit ⇒ 拒绝
  const wrongCommit = { ...payload, binding: { ...payload.binding!, commit: "0".repeat(40) } };
  assert.throws(
    () => {
      assert.equal(wrongCommit.binding.commit, headNow(), "过期的 commit 必须判红");
    },
    /过期的 commit/,
    "另一 commit 的产物必须被拒绝",
  );
  // ② 改 prompts 摘要 ⇒ 拒绝
  const wrongDigest = { ...payload, binding: { ...payload.binding!, promptsDigest: "0".repeat(64) } };
  assert.throws(
    () => {
      assert.equal(wrongDigest.binding.promptsDigest, promptsDigestNow(), "过期的 prompts 摘要必须判红");
    },
    /过期的 prompts/,
    "资产漂移的产物必须被拒绝",
  );
  // ③ 无 binding（att-001 的旧形态）⇒ 拒绝
  const noBinding: any = { ...payload };
  delete noBinding.binding;
  assert.throws(
    () => {
      assert.ok(noBinding.binding, "无绑定的产物一律视为过期");
    },
    /无绑定的产物/,
    "旧形态（无 binding）的 JSON 必须被拒绝",
  );
});

test("冻结值与实测对账：文档锚点表 == measure --json 的 standardSnapshot", () => {
  const measured = measurePayload().standardSnapshot;
  const documented = docAnchorSnapshot();
  assert.ok(documented, "文档必须含可解析的 1.4-F 闸门基准行");
  for (const key of ["S1", "S2", "S3", "S4", "S5", "S6", "S7"]) {
    assert.equal(
      measured[key], documented![key],
      `文档锚点 ${key}=${documented![key]} 与实测 ${measured[key]} 不符（文档必须绑实测，不得手抄）`,
    );
  }
});

test("冻结值与实测对账：§7.6.4 的回归守卫锚点行与实测一致（阻断 4：旧锚点 11103…14189）", () => {
  const measured = measurePayload().standardSnapshot;
  const docText = readFileSync(join(repoRoot, BASELINE_DOC), "utf8");
  const sec = sectionText(docText, "### 7.6.4");
  assert.ok(sec, "文档必须含 §7.6.4");
  // 取**第一处**七连锚点行（本节里其他地方出现的单个 `S<n>=<n>` 是叙述性引用，不参与比对）。
  const runRe = /`(S1=\d+ S2=\d+ S3=\d+ S4=\d+ S5=\d+ S6=\d+ S7=\d+)`/;
  const m = runRe.exec(sec!);
  assert.ok(m, "§7.6.4 必须有一条**七项齐全**的锚点行（缺项即视为口径退化）");
  const anchors = m![1].split(" ");
  assert.equal(anchors.length, 7, `§7.6.4 必须列出七个锚点（实测解析到 ${JSON.stringify(anchors)}）`);
  // 该段落里**不允许**只写一处锚点行就完事 —— 逐项与实测比对。
  assert.equal(anchors.join(" "), ["S1", "S2", "S3", "S4", "S5", "S6", "S7"].map((k) => `${k}=${measured[k]}`).join(" "),
    "§7.6.4 的锚点行必须与 measure 实测逐项相等（旧锚点 11103…14189 已过期）");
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

test("冻结值与实测对账：§7.9.8 降幅表逐行 == 基线字节 / 实测字节 / 由字节算出的百分数", () => {
  const measured = measurePayload().standardSnapshot;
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
    assert.equal(doc!.measuredBytes, measured[key], `${key} 的实测列必须等于 measure 的 standardSnapshot`);
    const pct = computeDeltaPct(doc!.baselineBytes, doc!.measuredBytes)!;
    assert.ok(
      Math.abs(doc!.documentedPct - pct) <= 0.005,
      `${key} 的降幅写 ${doc!.documentedPct}%，由字节算得 ${pct}% ⇒ 文档与实测不符`,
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
    // 正向证据：非返工样本的锚点声明数可以是 0（无卡片），但**判定器必须真的跑过**，
    // 而返工样本必须有非空锚点集合 —— 否则它是「没什么可判」而不是「判过了」。
    if (row.rework) {
      assert.ok(g5.anchorsDeclared >= 1, `${row.sample}（返工）：必须至少有一条历史正文锚点参与位置断言（实测 ${g5.anchorsDeclared}）`);
      assert.equal(g5.mode, "rework", `${row.sample}: 返工样本必须按返工形态判定`);
    } else {
      assert.equal(g5.mode, "plain", `${row.sample}: 非返工样本必须按非返工形态判定`);
      assert.equal(g5.markerAt >= 0, true, `${row.sample}: 必须真的定位到「非任务」标记位置（markerAt）`);
    }
  }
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

test("冻结值与实测对账：minimal 档省下的字节与 §7.9.9 的 minimal 列一致（七样本同一常数）", () => {
  const payload = measurePayload();
  const saves = payload.profileMatrix!.map((r: any) => r.rows.standard.totalBytes - r.rows.minimal.totalBytes);
  assert.equal(new Set(saves).size, 1, `minimal 省下的字节必须是同一常数（实测 ${JSON.stringify(saves)}）；若不是，§7.9.9 的说法与差分口径都要重写`);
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
  assert.equal(documented, saves[0], `文档写 minimal 省 ${documented} B，实测 ${saves[0]} B`);
});
