/**
 * g-709：任务条件分类器——词边界 / 中英对称 / 否定语义 / 两维度解耦。
 *
 * 修的是两个已实测的缺陷：
 *   ① `/race|CAS/i` 无词边界 ⇒ `trace` 命中 `race`、`case` 命中 `cas`（误判与漏判同时存在）
 *   ② `if (!active.includes("integration") && …)` ⇒ integration 与 contract 被强制互斥
 *
 * 本文件只断言**产品行为**（真实渲染路径 `formatAttemptPrompt` 的第三层产物）。
 *
 * ⚠️ 负向对照纪律（g-688/g-689/g-710 反复踩坑）：**不写「关键词出现即通过」型断言**。
 * 每条断言都必须能在被测逻辑被改坏时**真的变红**；「改坏」通过把源码还原成旧实现后
 * 用同一求值路径重算来验证（见「构造性反证」小节），不是构造上恒真的比较。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { executionTierHeadings } from "../ops.ts";
import { formatAttemptPrompt } from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const HOST_SRC = join(repoRoot, "dsh-graph-host", "index.js");
const TIERS = executionTierHeadings("zh");

/** 第三层各条目的**正文锚点**（取自 `prompts/execution-conditional.zh.md` 的首行标记，
 *  而不是「是否存在某个关键词」——我们要断言的是「该约束被注入了」，不是词表命中）。 */
const ANCHOR = { integration: "**集成任务**", contract: "**契约变更**", concurrency: "**并发逻辑**" } as const;

type Conds = Record<keyof typeof ANCHOR, boolean>;

/** 走**真实渲染路径**判定本次派发会注入哪些条件。
 *
 *  不直接 import 内部函数：`resolveExecutionConditions` 是 host 私有函数，而测试要守的是
 *  「执行者最终拿到的提示词里到底有没有这条约束」——那正是调用方观察到的产品行为。 */
function condsOf(brief: string, opts: { taskType?: string; goalTypeDesc?: string } = {}): Conds {
  const out = formatAttemptPrompt({
    goal: "g-709",
    attempt: "att-001",
    goalRel: ".dsh-graph/versions/v1.4.0/goals/g-709/goal.md",
    attemptBrief: brief,
    taskType: opts.taskType ?? "fix",
    baselineCommit: "4be700d5a200fda3cd3a88d602dbdd52fbc829e8",
    acceptanceItems: ["x"],
    cardsSection: "## 已收集上下文卡片成果\n\n（无）",
    targetContext: opts.goalTypeDesc ? `## 目标描述\n${opts.goalTypeDesc}` : "",
    worktreeBlock: "",
    executionProfile: "standard",
  });
  const start = out.indexOf(TIERS.tier3);
  const tier3 = start >= 0 ? out.slice(start) : "";
  return {
    integration: tier3.includes(ANCHOR.integration),
    contract: tier3.includes(ANCHOR.contract),
    concurrency: tier3.includes(ANCHOR.concurrency),
  };
}

const only = (c: Partial<Conds>): Conds => ({ integration: false, contract: false, concurrency: false, ...c });

/* ==========================================================================
 * 判据 1：词边界——负向样本不误判，真并发任务正确识别
 * ========================================================================== */

test("g-709 判据 1：case / trace 等子串不误判为并发（修饰语承重的负向样本）", () => {
  for (const brief of [
    "Fix letter case in README",
    "Update trace label",
    "Explain the class design in the guide",
    "Showcase gallery ordering",
    "Purchase a ticket for the release",
    "Lower case strings in the changelog",
    "Add a baseline trace to the log",
  ]) {
    assert.deepEqual(condsOf(brief), only({}), `${JSON.stringify(brief)} 不得触发任何工程风险`);
  }
});

test("g-709 判据 1：真并发任务正确识别（旧实现漏判的 concurrent / mutex / race condition）", () => {
  for (const brief of [
    "Fix concurrent requests using a mutex",
    "Protect the counter with a mutex",
    "Eliminate race condition windows",
    "Fix the deadlock in the scheduler",
    "Make the CAS update atomic",
  ]) {
    assert.deepEqual(condsOf(brief), only({ concurrency: true }), `${JSON.stringify(brief)} 必须触发并发约束`);
  }
});

/* ==========================================================================
 * 判据 2：中英对称——同一语义的中英文输入结论一致（逐对断言）
 * ========================================================================== */

test("g-709 判据 2：中英关键词逐对对称（同一语义两侧结论必须相等）", () => {
  // 每对是**同一语义**的中英表达；断言两侧产物结论**逐字段相等**，不是各自「至少命中一个」。
  const PAIRS: Array<[string, string, Conds]> = [
    ["修复并发状态机", "Fix the concurrency state machine", only({ concurrency: true })],
    ["消除竞态窗口", "Eliminate race condition windows", only({ concurrency: true })],
    ["用互斥锁保护共享计数器", "Protect the shared counter with a mutex", only({ concurrency: true })],
    ["修复死锁", "Fix the deadlock", only({ concurrency: true })],
    ["保证原子操作", "Ensure atomic operations", only({ concurrency: true })],
    ["改 schema 并保持兼容", "Change the schema and keep compatibility", only({ contract: true })],
    ["新增配置键", "Add a new config key", only({ contract: true })],
    ["改返回结构", "Change the return structure", only({ contract: true })],
    // 否定语义也要对称（否则「英文不误判、中文误判」就是新的不对称缺陷）。
    ["不涉及并发，只改文案", "No concurrency involved, text only", only({})],
    ["本次无需契约变更", "No schema change required", only({})],
  ];
  for (const [zh, en, expected] of PAIRS) {
    const zhGot = condsOf(zh);
    const enGot = condsOf(en);
    assert.deepEqual(zhGot, enGot, `中英输入结论必须一致：${JSON.stringify(zh)} vs ${JSON.stringify(en)}`);
    assert.deepEqual(zhGot, expected, `中英两侧都必须命中同一预期：${JSON.stringify(zh)}`);
  }
});

test("g-709 判据 2：中文旧正样本全部仍命中（零行为回归）", () => {
  for (const brief of ["并发", "竞态", "状态机", "锁", "死锁", "原子", "CAS"]) {
    assert.equal(condsOf(brief).concurrency, true, `${brief} 在旧实现里命中，改后不得漏判`);
  }
  for (const brief of ["契约", "兼容", "schema", "SCHEMA.md", "core/schema", "返回结构", "配置键", "提示词资产"]) {
    assert.equal(condsOf(brief).contract, true, `${brief} 在旧实现里命中，改后不得漏判`);
  }
});

/* ==========================================================================
 * 判据 3：否定语义不被误判
 * ========================================================================== */

test("g-709 判据 3：否定语义不触发对应风险（中英各一组）", () => {
  for (const brief of [
    "不涉及并发，只改文案",
    "本次无需契约变更",
    "该任务不涉及并发",
    "No concurrency involved",
    "no schema change required",
    "Without any lock contention",
  ]) {
    assert.deepEqual(condsOf(brief), only({}), `${JSON.stringify(brief)} 的否定语义不得触发风险`);
  }
});

test("g-709 判据 3：否定守卫不吞掉后文真正的风险描述（有界前瞻，不跨句）", () => {
  // 「不涉及并发」这句是否定，但**另起一句**的 schema 变化是真的风险 ⇒ contract 必须仍触发。
  // 若否定守卫用 `.*` 跨句匹配，这条就会变红——它不是恒真断言。
  assert.deepEqual(condsOf("不涉及并发。但需要改 schema。"), only({ contract: true }));
  // 反过来：先说不需要契约变更，但确实要动并发 ⇒ 并发必须仍触发。
  assert.deepEqual(condsOf("无需契约变更，但要修复竞态窗口。"), only({ concurrency: true }));
});

/* ==========================================================================
 * 判据 4：目标类型不再自动等价于风险类型
 * ========================================================================== */

test("g-709 判据 4：improvement 不再一律等价 contract（brief 明确无契约变化时不注入）", () => {
  // 旧实现 `goalType === "improvement" ⇒ 一律 contract`：纯文档改进也被塞进契约约束。
  const improvement = "类型：improvement（纯文档改进，不涉及契约）";
  assert.deepEqual(condsOf("更新 README 措辞", { goalTypeDesc: improvement }), only({}), "纯文档改进不得被注入契约约束");
  // 反向：improvement 目标**真的**动了契约时仍必须触发（兜底不能被砍成「improvement 永不算」）。
  assert.equal(condsOf("重构 schema 字段命名", { goalTypeDesc: improvement }).contract, true, "真契约变化必须仍触发");
});

/* ==========================================================================
 * 判据 5：多风险可同时生效（「合并变更，修改 schema 并确保兼容」）
 * ========================================================================== */

test("g-709 判据 5：合并变更 + schema 兼容 ⇒ 同时触发 integration 与 contract", () => {
  // 这是主管实测的**原样样本**：旧实现下 integration=true、contract=false。
  for (const [taskType, label] of [["merge", "merge"], ["fix", "非 merge"]] as const) {
    const got = condsOf("合并变更，修改 schema 并确保兼容", { taskType });
    assert.equal(got.contract, true, `${label}：合并任务的契约风险不得被吞掉`);
    assert.equal(got.integration, taskType === "merge", `${label}：integration 只由 task_type 决定`);
  }
});

/* ==========================================================================
 * 判据 6：两维度解耦——可独立组合，非互斥
 * ========================================================================== */

test("g-709 判据 6：任务性质 × 工程风险 可任意组合（非互斥矩阵）", () => {
  // 结构：(taskType, brief, 期望)。覆盖 merge×contract / merge×concurrency / fix×contract 等组合，
  // 每格都是**独立组合**，证明两个维度不再互相压制。
  const MATRIX: Array<[string, string, Conds]> = [
    ["merge", "合并候选分支", only({ integration: true })],
    ["fix", "修复 schema 兼容性", only({ contract: true })],
    ["merge", "合并变更，修改 schema 并确保兼容", only({ integration: true, contract: true })],
    ["merge", "合并并发重构", only({ integration: true, concurrency: true })],
    ["merge", "合并变更并修复竞态窗口", only({ integration: true, concurrency: true })],
    ["merge", "合并 schema 变更并修复竞态窗口", only({ integration: true, contract: true, concurrency: true })],
    ["fix", "不涉及并发", only({})],
  ];
  for (const [taskType, brief, expected] of MATRIX) {
    assert.deepEqual(condsOf(brief, { taskType }), expected, `组合 ${taskType} × ${JSON.stringify(brief)} 不成立`);
  }
});

/* ==========================================================================
 * 判据 7：构造性反证——把旧实现改回去，对应断言必须变红
 * ========================================================================== */

/** 从 `dist/` 里取**当前实现**的分类逻辑，用同一份求值路径重算（避免「另写一份假实现」）。 */
function currentHostSource(): string {
  return readFileSync(HOST_SRC, "utf8");
}

test("g-709 判据 7：旧无边界正则改回去 ⇒ case / trace 断言变红（不是恒真）", () => {
  // 用**旧实现的真实正则**对同一批样本求值，证明这些样本确实会踩中旧缺陷。
  // 这是「改坏就会红」的直接证据：只要有人把 `\b` 去掉，下面的样本立刻命中。
  const legacyConcurrency = /并发|竞态|race|状态机|CAS|锁|死锁|原子/i;
  assert.equal(legacyConcurrency.test("Fix letter case in README"), true, "前提：旧正则确实误判 case");
  assert.equal(legacyConcurrency.test("Update trace label"), true, "前提：旧正则确实误判 trace");
  assert.equal(legacyConcurrency.test("Fix concurrent requests using a mutex"), false, "前提：旧正则确实漏判 concurrent");
  // 现实现必须与旧实现**在这三点上相反**（否则下面「修好了」的断言没有意义）。
  assert.equal(condsOf("Fix letter case in README").concurrency, false);
  assert.equal(condsOf("Update trace label").concurrency, false);
  assert.equal(condsOf("Fix concurrent requests using a mutex").concurrency, true);
});

test("g-709 判据 7：旧互斥逻辑改回去 ⇒ merge×contract 断言变红（不是恒真）", () => {
  // 旧实现的判定流程原样复刻：`if (!active.includes("integration") && …)` 把 contract 压掉。
  const legacy = (hasIntegration: boolean) => {
    const active: string[] = [];
    if (hasIntegration) active.push("integration");
    const contractHit = /schema/i.test("合并变更，修改 schema 并确保兼容");
    if (!active.includes("integration") && contractHit) active.push("contract");
    return active;
  };
  // 前提：旧逻辑在这个样本上确实给出 integration=true / contract=false（= 主管实测形态）。
  assert.deepEqual(legacy(true), ["integration"], "前提：旧互斥逻辑确实吞掉了 contract");
  // 现实现必须相反。
  const now = condsOf("合并变更，修改 schema 并确保兼容", { taskType: "merge" });
  assert.equal(now.integration, true);
  assert.equal(now.contract, true, "修好后 merge×contract 必须同时成立");
});

test("g-709 判据 7：源码里不得残留旧实现的两个缺陷形态（结构守卫）", () => {
  // 只看**代码行**：注释里提到旧写法（本目标的解释性注释会引用它）不算残留，
  // 否则守卫会被自己的文档逼成假红。
  const code = currentHostSource()
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
  // ① 旧的互斥判定不得存在。
  assert.ok(
    !/if \(!active\.includes\("integration"\)/.test(code),
    "不得残留 `if (!active.includes(\"integration\") && …)` 式互斥（会把 merge 的契约风险吞掉）",
  );
  // ② 并发/契约定理不得再是无边界的裸词表（`race`、`CAS` 直接进正则）。
  assert.ok(
    !/const concurrencyRe = \/并发/.test(code),
    "不得残留无边界的旧并发正则",
  );
  // ③ 英文匹配必须走词边界：`\b` 必须真的出现在构造处。
  assert.ok(/boundedAlternation|\\b\(\?:/.test(code), "英文词表必须按词边界匹配");
  // 负向：把 `\b` 从源码里删掉，上面 ③ 必须不再命中（证明它不是恒真）。
  const broken = code.replace(/boundedAlternation|\\b\(\?:/g, "WORDLIST");
  assert.notEqual(broken, code, "负向对照的删改必须真的生效");
  assert.ok(!/boundedAlternation|\\b\(\?:/.test(broken), "删掉词边界构造后必须不再命中");
});

/* ==========================================================================
 * 判据 8：零行为回归——既有条件注入契约不变
 * ========================================================================== */

test("g-709 判据 8：未触发条件的派发第三层整段不出现（无空段、无误注入）", () => {
  const out = formatAttemptPrompt({
    goal: "g-709",
    attempt: "att-001",
    goalRel: "x/goal.md",
    attemptBrief: "把文档里的一处错别字改掉。",
    taskType: "fix",
    baselineCommit: "4be700d5a200fda3cd3a88d602dbdd52fbc829e8",
    acceptanceItems: ["错别字已修正"],
    cardsSection: "## 已收集上下文卡片成果\n\n（无）",
    targetContext: "",
    worktreeBlock: "",
    executionProfile: "standard",
    executionConditions: [],
  });
  assert.ok(!out.includes(TIERS.tier3), "无触发条件时第三层标题不得出现");
});

/* ==========================================================================
 * att-002 返工：修 rev-att-001-01 的五个阻断
 *
 * 上面 att-001 的用例有一条**共同的软肋**：正样本都带了第二个命中词
 * （「Fix concurrent requests using a mutex」靠 `mutex` 命中、「Fix the concurrency state
 * machine」靠 `state machine` 命中），于是「词干被尾部 `\b` 截断」这个真缺陷被掩盖了。
 * 下面这组用例的结构性纪律：**每条正样本只含一个目标语义**，不得借助其它关键词兜底。
 * ========================================================================== */

test("g-709 att-002 阻断 1：英文词干不被尾部词边界截断（每条样本**只含一个**目标语义）", () => {
  // 修前（att-001 的 `\bconcurren\b` / `\bcompatib\b`）这些**全部**为 false，实测已复现。
  // 这里刻意不复用 mutex / state machine 作为第二命中点——那样会把漏判重新掩盖掉。
  for (const brief of [
    "Fix concurrent requests",
    "Fix concurrency issues",
    "Improve the concurrency handling",
    "Run the requests concurrently",
  ]) {
    assert.deepEqual(condsOf(brief), only({ concurrency: true }), `${JSON.stringify(brief)} 只靠词干就必须命中并发`);
  }
  for (const brief of ["Must be compatible", "Check compatibility", "Keep it compatibly shimmed"]) {
    assert.deepEqual(condsOf(brief), only({ contract: true }), `${JSON.stringify(brief)} 只靠词干就必须命中契约`);
  }
  // 词尾通配不能把词首边界一起放开：`trace` / `case` 仍不得命中（else 就是回到旧缺陷）。
  for (const brief of ["Update trace label", "Fix letter case in README", "Add a baseline trace"]) {
    assert.deepEqual(condsOf(brief), only({}), `${JSON.stringify(brief)} 仍必须不触发`);
  }
});

test("g-709 att-002 阻断 1：lock / config keys 等词形按需覆盖（词干+词尾通配）", () => {
  for (const brief of ["Add locking around the writer", "It is locked during flush", "Acquire the locks in order"]) {
    assert.deepEqual(condsOf(brief), only({ concurrency: true }), `${JSON.stringify(brief)} 必须命中并发`);
  }
  assert.deepEqual(condsOf("Introduce several config keys"), only({ contract: true }), "config keys（复数）必须命中契约");
  // 中文侧同理：`schema` 与英文同口径（词首锚定，`schematic` 不得命中）。
  assert.deepEqual(condsOf("Change schemas"), only({ contract: true }));
  assert.deepEqual(condsOf("Draw the schematic"), only({}), "schematic 不得被当成 schema 命中");
});

test("g-709 att-002 阻断 2：mergeScan 三态——「没提」不等于「肯定」，也不等于「否定」", async () => {
  // 纯中文否定 + improvement：att-001 的 `a.negated && b.negated` 让英文表「没提」把结果压成 false
  //  ⇒ 「不涉及契约」压不住兜底 ⇒ 旧实现注入 contract（实测）。
  //  ⚠️ 必须走**真实 goalType** 才能观察这个缺陷：`formatAttemptPrompt` 内部把 goalType 传成
  //  `undefined`（:8158），只靠 targetContext 文本伪装的用例看不出差别（att-001 就是这么漏的）。
  for (const brief of ["不涉及契约", "无需契约变更", "本次不涉及契约变更"]) {
    const prompt = await dispatchRealPrompt("improvement", brief);
    assert.equal(tier3Has(prompt, ANCHOR.contract), false, `${JSON.stringify(brief)} + improvement 不得注入契约`);
  }
});

test("g-709 att-002 阻断 2：否定与肯定并存时，肯定不得被否定压制", () => {
  // 三态的第三态：同一风险既有否定出现、又有肯定出现 ⇒ 必须算有风险。
  assert.deepEqual(
    condsOf("无需契约变更，但确需调整 schema 字段"),
    only({ contract: true }),
    "有肯定出现时否定不得压制",
  );
  // 中英混排：中文否定 + 英文肯定（两张表的合并必须取「肯定」那一侧）。
  assert.deepEqual(condsOf("不改 schema，但要保持 backward compatibility"), only({ contract: true }));
});

test("g-709 att-002 阻断 3：NEGATION_GUARD 不把「非阻塞」「非常」的「非」当否定词（真回归）", () => {
  // 旧实现（无否定守卫）对这两条**本来就是 true**；att-001 把它们打成 false，是行为回退。
  assert.deepEqual(condsOf("必须非阻塞地向并发路径写入"), only({ concurrency: true }), "非阻塞 里的「非」不得否定「并发」");
  assert.deepEqual(condsOf("必须非常小心地处理并发"), only({ concurrency: true }), "非常 里的「非」不得否定「并发」");
  // 真正该保留的否定仍然成立（不能为了修回归把否定语义整体砍掉）。
  for (const brief of ["不需要并发保护", "不涉及并发", "本次不做并发改动"]) {
    assert.deepEqual(condsOf(brief), only({}), `${JSON.stringify(brief)} 的否定语义必须仍然生效`);
  }
});

test("g-709 att-002 阻断 4：improvement 兜底收紧——纯文档不注入契约（真实 goalType 路径）", async () => {
  // 判据 4 的实质要求：目标类型**不再**自动等价于风险类型（不是「弱兜底」也算）。
  // 修前这三条在真实派发下全部注入**契约变更**（实测：旧实现 resolveExecutionConditions
  // 对 improvement + 「更新 README 措辞」返回 ["contract"]）。
  for (const brief of ["更新 README 措辞", "理顺文档里的小节顺序", "补充一句注释"]) {
    const prompt = await dispatchRealPrompt("improvement", brief);
    assert.equal(tier3Has(prompt, ANCHOR.contract), false, `${JSON.stringify(brief)} + improvement 不得注入契约`);
  }
});

test("g-709 att-002 阻断 4：improvement + 真契约语义仍必须注入契约（真实 goalType 路径）", async () => {
  // 兜底删掉 ≠ improvement 永不触发：只要 brief 说得出结构化契约特征，就必须触发。
  for (const brief of ["修改 schema 字段", "调整返回结构", "新增配置键"]) {
    const prompt = await dispatchRealPrompt("improvement", brief);
    assert.equal(tier3Has(prompt, ANCHOR.contract), true, `${JSON.stringify(brief)} + improvement 必须触发契约`);
  }
});

/* ==========================================================================
 * 阻断 5：必须走**真实 goalType 路径**（`:10053` 的 `goalType: gType`）
 *
 * att-001 的用例把 `goalTypeDesc` 塞进 `targetContext` 文本 ⇒ 走的是 brief 文本判定，
 * 而真实派发在 `formatAttemptPrompt` 内部传 `goalType: undefined`（:7967/:8158），
 * 只有真正派发（`dispatchExecutionAttempt`）才在 :10053 传 `goalType: gType`。
 * 也就是说「判据 4」的用例此前**根本没有覆盖真实路径**。下面用真实 `graph_start_attempt`
 * 工具派发（捕获真实 prompt）来断言，不靠文本伪装。
 * ========================================================================== */

/** 真实派发夹具：建临时 git 仓库 + 真实插件注册，用真实 `graph_start_attempt` 工具派发并取回 prompt。 */
async function dispatchRealPrompt(goalType: string, brief: string): Promise<string> {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const ops = await import("../ops.ts");
  const { apply } = await import("../../dist/index.js");
  const { createRegisterStub, ownerConnectionStub } = await import("./_http-auth-harness.ts");

  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g709-dispatch-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: ws });
  writeFileSync(join(ws, "README"), "x");
  writeFileSync(join(ws, ".gitignore"), ".worktrees/\n.dsh-graph/\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: ws });
  execFileSync("git", ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: ws });
  // 版本目标以 `<version>-test` 集成分支为基线（与真实链路一致，不绕过校验）。
  execFileSync("git", ["branch", "v1.0-test"], { cwd: ws });

  const root = join(ws, ".dsh-graph");
  ops.init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");

  const captured: any[] = [];
  const tools: any[] = [];
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return createRegisterStub().webServer;
      if (name === "connection") return ownerConnectionStub();
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          listChildren: async () => [],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (opts: any) => {
            captured.push(opts);
            return { childId: "child-g709", parentSessionId: "sess-super" };
          },
        };
      }
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    tools: { register: (d: any) => { tools.push(d); return () => {}; }, get: () => ({}) },
  };
  apply(ctx, { root });
  const startAttempt = tools.find((t) => t.name === "graph_start_attempt");
  assert.ok(startAttempt, "真实插件必须注册 graph_start_attempt");

  const goal = ops.createGoal(root, { title: "g709 真实派发", version: "v1.0", actor: "human:gui", type: goalType });
  ops.setCriteria(root, goal, ["判据 A"], "human:gui");
  await startAttempt.execute(
    { goal, attempt_brief: brief, task_type: "fix" },
    { agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-super" } }, signal: new AbortController().signal },
  );
  assert.equal(captured.length, 1, "真实派发必须恰好产生一次 startActivation");
  return captured[0].prompt[0].text as string;
}

/** 真实产物里第三层是否注入了某条约束（按正文锚点判定）。 */
function tier3Has(prompt: string, anchor: string): boolean {
  const start = prompt.indexOf(TIERS.tier3);
  return start >= 0 && prompt.slice(start).includes(anchor);
}

test("g-709 att-002 阻断 5：真实 goalType=improvement 路径——纯文档不注入契约", async () => {
  // 目标 type 真实落盘为 improvement ⇒ 派发在 :10053 传 `goalType: "improvement"`。
  const prompt = await dispatchRealPrompt("improvement", "更新 README 措辞");
  assert.ok(prompt.includes("更新 README 措辞"), "前提：真实产物确实带上了 brief");
  assert.equal(
    tier3Has(prompt, ANCHOR.contract),
    false,
    "真实派发：improvement + 纯文档 brief 不得注入**契约变更**（旧实现会注入）",
  );
});

test("g-709 att-002 阻断 5：真实 goalType=improvement 路径——真契约语义仍注入", async () => {
  const prompt = await dispatchRealPrompt("improvement", "修改 schema 并保持兼容");
  assert.equal(
    tier3Has(prompt, ANCHOR.contract),
    true,
    "真实派发：improvement + 真契约语义必须仍注入**契约变更**（兜底删掉不等于永不触发）",
  );
});
