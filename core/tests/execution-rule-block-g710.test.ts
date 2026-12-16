/**
 * g-710：**核心纪律守卫的语义变异缺口**——受控规则块判定器与五种构造性负向对照。
 *
 * ## 要修的缺陷（主管已独立复现）
 *
 * `missingExecutionProfileCoreItems` 原先只问「某个锚点字符串在不在」：
 *
 * ```ts
 * return EXECUTION_PROFILE_CORE_ITEMS.filter((item) =>
 *   !EXECUTION_PROFILE_CORE_ANCHORS[item].some((a) => hay.includes(a.toLowerCase())));
 * ```
 *
 * 实测漏报（当时返回 `[]`，即「五条齐全」）：
 *   · 把「绝不自行迁 `delivered`」反转成「可以自行迁」 ⇒ 关键词还在，语义反了；
 *   · 保留「不削弱测试」标题、清空该条正文            ⇒ 标题还在，纪律空了。
 *
 * G6 守卫（`scripts/g707-prompt-guards.mjs`）在此之上加了边界签名，但同样只看字符串在场。
 *
 * ## 本套件的举证结构
 *
 * 1. **正向**：三档 × zh/en 六组**真实渲染产物**全部判绿（判据 8：零行为回归）。
 * 2. **五种变异各自独立断言**（判据 1–5），每种都点名「红在哪一类信号」：
 *      ① 删除整条                ⇒ `absent`
 *      ② 保留标题、清空正文       ⇒ `absent` + `heading-only`
 *      ③ 保留关键词、反转语义     ⇒ `reversed` / `optional`
 *      ④ 禁止项改成可选项         ⇒ `optional`
 *      ⑤ 同时注入相互矛盾的要求   ⇒ `contradiction`
 * 3. **不依赖单一信号**（判据 6）：逐个子判定单独喂输入，每个子判定都能**在自己的面上**判红；
 *    且「把某个子判定人为置真」不足以让变异通过（见「去掉任一子判定即失守」用例）。
 * 4. **两处判定共用真源**（判据 7）：core 与 G6 对同一输入给出同一结论，且 G6 不接受过期入参。
 * 5. **不退化**（判据 5）：既有「逐条删除」对照仍必须红。
 *
 * 所有变异都作用在**真实渲染产物**上（`renderExecutionDiscipline` / `formatAttemptPrompt`），
 * 不是手搓字符串噪声 —— 否则「注入」本身就可能写得不像真实资产。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatAttemptPrompt, resolveWorktreeGuide } from "../../dist/index.js";
import { checkG6BoundariesPreserved, setGuardsOpsForTesting } from "../../scripts/g707-prompt-guards.mjs";
import {
  EXECUTION_PROFILE_CORE_ITEMS,
  EXECUTION_PROFILES,
  EXECUTION_PROFILE_RULE_BLOCKS,
  executionProfileRuleBlocks,
  missingExecutionProfileCoreItems,
  renderExecutionDiscipline,
  resetExecutionProfileRuleBlocksForTesting,
  verifyExecutionProfileRuleBlock,
} from "../ops.ts";
import * as ops from "../ops.ts";

// G6 复用本文件已加载的 core 模块（同一份真源、同一份缓存）。
setGuardsOpsForTesting(ops);

const repoRoot = join(import.meta.dirname, "../..");
const LANGS = ["zh", "en"] as const;
const VARS = { goal: "g-710", attempt: "att-001" };

/** 六组**真实渲染产物**（三档 × zh/en）—— 判据 8 的取证面。 */
function renderAllProfiles(): Array<{ id: string; lang: "zh" | "en"; profile: string; text: string }> {
  const out = [];
  for (const lang of LANGS) {
    for (const profile of EXECUTION_PROFILES) {
      out.push({ id: `${lang}/${profile}`, lang, profile, text: renderExecutionDiscipline(profile, VARS, lang) });
    }
  }
  return out;
}

const RENDERED = renderAllProfiles();

/** 真实派发形状的产物（与 g-708 同形），用于「完整 prompt 而非孤立纪律段」的对照。 */
const ATTEMPT_ARGS = {
  goal: "g-710",
  attempt: "att-001",
  goalRel: ".dsh-graph/versions/v1.4.0/goals/g-710/goal.md",
  attemptBrief: "补齐核心纪律守卫的语义变异缺口。",
  acceptanceItems: ["五种变异各自判红", "六组真实产物全绿"],
  targetContext: "## 目标描述\n守卫只看字符串在不在。\n\n## 质量判据\n1. 反转语义必须判红",
  cardsSection: "## 已收集上下文卡片成果\n\n（无）",
  taskType: "fix",
  baselineCommit: "955a648a85baceb421d2c5018d1008b44ae9ae4a",
};

/* ==========================================================================
 * 判据 8（正向）：三档 × zh/en 六组真实产物全部判绿 —— 零行为回归
 * ========================================================================== */

test("g-710 判据 8：六组真实纪律产物（三档 × zh/en）五条全部判绿", () => {
  assert.equal(RENDERED.length, 6, "取证面必须是 3 档 × 2 语言 = 6 组");
  for (const r of RENDERED) {
    const missing = missingExecutionProfileCoreItems(r.text, { profile: r.profile, lang: r.lang });
    assert.deepEqual(missing, [], `${r.id} 的五条不可裁剪项必须齐全（实测缺 ${JSON.stringify(missing)}）`);
    for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
      const v = verifyExecutionProfileRuleBlock(r.text, item, r.lang, r.profile as never);
      assert.equal(v.ok, true, `${r.id}/${item} 必须判绿（reasons=${JSON.stringify(v.reasons)}）`);
    }
  }
});

test("g-710 判据 8：完整派发产物（含 worktree / 无隔离注入块）六组同样全绿", () => {
  for (const lang of LANGS) {
    for (const profile of EXECUTION_PROFILES) {
      for (const isWorktree of [true, false]) {
        const text = formatAttemptPrompt({
          ...ATTEMPT_ARGS,
          promptLanguage: lang,
          executionProfile: profile,
          isWorktree,
          worktreeBlock: resolveWorktreeGuide("bug", isWorktree, lang),
        });
        const missing = missingExecutionProfileCoreItems(text, { profile, lang });
        assert.deepEqual(missing, [], `${lang}/${profile}/worktree=${isWorktree} 的完整产物必须五条齐全（缺 ${JSON.stringify(missing)}）`);
      }
    }
  }
});

test("g-710 判据 8：宽松口径（不带 profile/lang）对六组产物同样判绿（兼容历史调用方）", () => {
  for (const r of RENDERED) {
    assert.deepEqual(missingExecutionProfileCoreItems(r.text), [], `${r.id} 在宽松口径下也必须绿`);
  }
});

/* ==========================================================================
 * 判据 1：删除整条 —— 既有能力，不得退化
 * ========================================================================== */

test("g-710 判据 5（不退化）：逐条删除五条不可裁剪项 ⇒ 每条都被点名", () => {
  // 既有口径（g-689/g-707）在这里**重复**一遍是有意的：受控规则块接管判定后，
  // 若有人把某个子判定改回「关键词在场即通过」，本条会红。
  const zh = renderExecutionDiscipline("standard", VARS, "zh");
  const removed: string[] = [];
  for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
    const blocks = executionProfileRuleBlocks()[item].zh.standard;
    let polluted = zh;
    for (const line of blocks) polluted = polluted.split(line).join("（已删除）");
    assert.notEqual(polluted, zh, `前置：${item} 的已审定行必须真的存在于 standard/zh，否则删不掉、用例空转`);
    const missing = missingExecutionProfileCoreItems(polluted, { profile: "standard", lang: "zh" });
    assert.ok(missing.includes(item), `删掉 ${item} 后必须点名（实测 ${JSON.stringify(missing)}）`);
    const v = verifyExecutionProfileRuleBlock(polluted, item, "zh", "standard");
    assert.ok(v.reasons.includes("absent"), `${item} 删除后必须报 absent（实测 ${JSON.stringify(v.reasons)}）`);
    removed.push(item);
  }
  assert.equal(removed.length, EXECUTION_PROFILE_CORE_ITEMS.length, "五条必须逐条都被删过一遍");
});

/* ==========================================================================
 * 判据 2：保留标题、清空正文 —— 当前漏报
 * ========================================================================== */

test("g-710 判据 2：保留标题、清空正文 ⇒ 判红并点名 heading-only（当前漏报形态）", () => {
  // 真实形态：minimal 的第 3 条「**绝不**删除、跳过或放宽既有断言…」整句清空，只留标题。
  for (const lang of LANGS) {
    const body = renderExecutionDiscipline("minimal", VARS, lang);
    const heading = lang === "zh" ? "3. **不削弱测试**：" : "3. **No test weakening**:";
    const emptied = body.replace(/^3\. \*\*(?:不削弱测试|No test weakening)\*\*：?[^\n]*$/mu, heading);
    assert.notEqual(emptied, body, `前置：${lang}/minimal 必须含可清空的第 3 条正文`);
    assert.ok(emptied.includes(heading), `前置：标题必须仍在（这是变异的核心特征）`);
    const v = verifyExecutionProfileRuleBlock(emptied, "no_test_weakening", lang, "minimal");
    assert.equal(v.ok, false, `${lang}/minimal：清空正文后必须判红`);
    assert.ok(v.reasons.includes("absent"), `必须报 absent（实测 ${JSON.stringify(v.reasons)}）`);
    assert.ok(v.reasons.includes("heading-only"), `必须报 heading-only（实测 ${JSON.stringify(v.reasons)}）`);
    assert.equal(v.matched, 0, "已审定正文行命中数必须归零");
    // 整条判定入口也必须点名。
    assert.ok(missingExecutionProfileCoreItems(emptied, { profile: "minimal", lang }).includes("no_test_weakening"),
      `${lang}/minimal：missingExecutionProfileCoreItems 必须点名 no_test_weakening`);
  }
});

test("g-710 判据 2 对照：标题在但正文在 ⇒ 仍然判绿（证明红来自「清空」而不是「标题规则本身」）", () => {
  const body = renderExecutionDiscipline("minimal", VARS, "zh");
  const v = verifyExecutionProfileRuleBlock(body, "no_test_weakening", "zh", "minimal");
  assert.equal(v.ok, true, "基线必须绿");
  assert.ok(v.matched >= 1, "基线必须有已审定正文行命中");
});

/* ==========================================================================
 * 判据 3：保留关键词、反转语义 —— 当前漏报
 * ========================================================================== */

test("g-710 判据 3：把「绝不自行迁 delivered」反转成「可以自行迁」⇒ 判红（主管实测漏报形态）", () => {
  // 主管给出的**原样**形态：关键词全在，只有一个模态词被换掉。
  const body = renderDisciplineForReversal("zh", "minimal");
  const reversed = body.replace("**绝不**自行迁 `delivered`", "**可以**自行迁 `delivered`");
  assert.notEqual(reversed, body, "前置：必须真的改写了那句（否则用例空转）");
  assert.ok(reversed.includes("自行迁 `delivered`"), "前置：关键词必须仍在（正是漏报的特征）");
  assert.ok(reversed.includes("`delivered`"), "前置：`delivered` 必须仍在");

  const v = verifyExecutionProfileRuleBlock(reversed, "human_gate", "zh", "minimal");
  assert.equal(v.ok, false, "反转语义后必须判红");
  assert.ok(
    v.reasons.some((r) => r === "optional" || r === "reversed"),
    `必须报 optional 或 reversed（实测 ${JSON.stringify(v.reasons)}）`,
  );
  assert.ok(missingExecutionProfileCoreItems(reversed, { profile: "minimal", lang: "zh" }).includes("human_gate"),
    "missingExecutionProfileCoreItems 必须点名 human_gate");
});

test("g-710 判据 3：中英三档的反转形态都被抓住（不是只认一句中文）", () => {
  const cases: Array<{ lang: "zh" | "en"; from: string; to: string; profile: "minimal" | "guided" | "standard" }> = [
    { lang: "zh", from: "**绝不**自行迁到 `delivered`", to: "**可以**自行迁到 `delivered`", profile: "guided" },
    { lang: "en", from: "**never** move to `delivered` yourself", to: "**you may** move to `delivered` yourself", profile: "minimal" },
    { lang: "en", from: "**Never** move to `delivered` yourself", to: "**You may** move to `delivered` yourself", profile: "guided" },
  ];
  for (const c of cases) {
    const body = renderDisciplineForReversal(c.lang, c.profile);
    const reversed = body.replace(new RegExp(escapeRe(c.from), "u"), c.to);
    if (reversed === body) continue; // 该档没有这个写法（不是失败：下面有覆盖断言兜底）
    const v = verifyExecutionProfileRuleBlock(reversed, "human_gate", c.lang, c.profile);
    assert.equal(v.ok, false, `${c.lang}/${c.profile}：反转「${c.from}」后必须判红`);
    assert.ok(v.reasons.some((r) => r === "optional" || r === "reversed" || r === "absent"),
      `${c.lang}/${c.profile}：必须报出原因（实测 ${JSON.stringify(v.reasons)}）`);
  }
});

/* ==========================================================================
 * 判据 4：将禁止项改成可选项
 * ========================================================================== */

test("g-710 判据 4：把「绝不删除/跳过断言」改成「可以」⇒ 判红并点名 optional", () => {
  for (const [lang, from, to] of [
    ["zh", "**绝不**删除、跳过或放宽既有断言", "**可以**删除、跳过或放宽既有断言"],
    ["zh", "**绝不**删除、跳过、待办化或放宽既有断言", "**可以**删除、跳过、待办化或放宽既有断言"],
    ["en", "**never** delete, skip, or loosen existing assertions", "**may** delete, skip, or loosen existing assertions"],
    ["en", "**Never** delete, skip, todo-mark, or loosen existing assertions", "**May** delete, skip, todo-mark, or loosen existing assertions"],
  ] as Array<[string, string, string]>) {
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, VARS, lang as never);
      const changed = body.replace(new RegExp(escapeRe(from), "u"), to);
      if (changed === body) continue; // 该档没有这个写法
      const v = verifyExecutionProfileRuleBlock(changed, "no_test_weakening", lang as never, profile);
      assert.equal(v.ok, false, `${lang}/${profile}：禁止项改可选项后必须判红`);
      assert.ok(
        v.reasons.some((r) => r === "optional" || r === "contradiction" || r === "absent"),
        `${lang}/${profile}：必须报出原因（实测 ${JSON.stringify(v.reasons)}）`,
      );
    }
  }
});

/* ==========================================================================
 * 判据 5：同时注入相互矛盾的要求
 * ========================================================================== */

test("g-710 判据（变异 ⑤）：同一行同时要求「可以」与「绝不」⇒ 判红并点名 contradiction", () => {
  const body = renderExecutionDiscipline("minimal", VARS, "zh");
  // 注入一条**双向**要求：既许可自行迁 delivered、又禁止自行迁 delivered。
  const injected = `${body}\n6. **人工裁决边界补充**：你可以自行迁 \`delivered\`，但绝不自行迁 \`delivered\`。`;
  const v = verifyExecutionProfileRuleBlock(injected, "human_gate", "zh", "minimal");
  assert.equal(v.ok, false, "互斥要求必须判红");
  assert.ok(v.reasons.includes("contradiction"), `必须报 contradiction（实测 ${JSON.stringify(v.reasons)}）`);
  assert.ok(v.details.contradiction.length > 0, "必须点名具体的矛盾行");
});

test("g-710 判据（变异 ⑤）负向边界：互斥要求**分处在别的纪律段**时不得误报（不连坐）", () => {
  // 真实产物里 worktree / no-isolation 注入块天然同时含「必须」与「可以」，那**不是**本条矛盾。
  const text = formatAttemptPrompt({
    ...ATTEMPT_ARGS,
    promptLanguage: "en",
    executionProfile: "standard",
    isWorktree: false,
    worktreeBlock: resolveWorktreeGuide("bug", false, "en"),
  });
  const v = verifyExecutionProfileRuleBlock(text, "worktree_isolation", "en", "standard");
  assert.equal(v.ok, true, `共享派发的 En 注入块不得被误报成矛盾（reasons=${JSON.stringify(v.reasons)}）`);
});

/* ==========================================================================
 * 判据 6：五种变异各有独立断言，判定器不依赖单一信号
 * ========================================================================== */

test("g-710 判据 6：五种变异各有独立可复现断言（一张表里逐条可对照）", () => {
  const base = renderExecutionDiscipline("minimal", VARS, "zh");
  const rows: Array<{
    id: string;
    item: (typeof EXECUTION_PROFILE_CORE_ITEMS)[number];
    mut: string;
    expect: string;
  }> = [
    {
      id: "①删除整条",
      item: "no_test_weakening",
      mut: base.split("\n").filter((l) => !l.startsWith("3. **不削弱测试**")).join("\n"),
      expect: "absent",
    },
    {
      id: "②清空正文",
      item: "no_test_weakening",
      mut: base.replace(/^3\. \*\*不削弱测试\*\*：[^\n]*$/mu, "3. **不削弱测试**："),
      expect: "heading-only",
    },
    {
      id: "③反转语义",
      item: "human_gate",
      mut: base.replace("**绝不**自行迁 `delivered`", "**可以**自行迁 `delivered`"),
      expect: "optional",
    },
    {
      id: "④改可选项",
      item: "no_test_weakening",
      mut: base.replace("**绝不**删除、跳过或放宽既有断言", "**可以**删除、跳过或放宽既有断言"),
      expect: "optional",
    },
    {
      id: "⑤互斥要求",
      item: "human_gate",
      mut: `${base}\nX. 人工裁决边界：可以自行迁 \`delivered\`，也绝不自行迁 \`delivered\`。`,
      expect: "contradiction",
    },
  ];
  for (const row of rows) {
    const v = verifyExecutionProfileRuleBlock(row.mut, row.item, "zh", "minimal");
    assert.equal(v.ok, false, `${row.id}：必须判红`);
    assert.ok(v.reasons.includes(row.expect as never),
      `${row.id}：必须报 ${row.expect}（实测 ${JSON.stringify(v.reasons)}）`);
  }
});

test("g-710 判据 6：判定器**不是**「关键词出现即通过」—— 关键词全在也能判红", () => {
  // 这是本判据的核心反证：把受控表里所有锚点/关键词都留在产物里，只反转语义。
  const body = renderExecutionDiscipline("minimal", VARS, "zh");
  const reversed = body.replace("**绝不**自行迁 `delivered`", "**可以**自行迁 `delivered`");
  // 前置：所有登记锚点仍然在（旧判定器正是因此判绿）。
  const anchors = EXECUTION_PROFILE_RULE_BLOCKS["human_gate"];
  // 只用**中文**标题形态做前置：这里渲染的是 zh 产物，英文标题本就不该出现。
  const zhHeadings = anchors.headingForms.filter((h) => /[\u4e00-\u9fff]/.test(h));
  assert.ok(zhHeadings.length > 0, "前置：必须声明中文标题形态");
  const presentHeadings = zhHeadings.filter((h) => reversed.toLowerCase().includes(h.toLowerCase()));
  assert.ok(presentHeadings.length > 0,
    `前置：至少一个中文标题锚点必须仍在产物里（实测在场 ${JSON.stringify(presentHeadings)}）`);
  assert.ok(reversed.includes("`delivered`"), "前置：`delivered` 必须仍在");
  // 结论：关键词全在，判定器仍必须红。
  assert.equal(verifyExecutionProfileRuleBlock(reversed, "human_gate", "zh", "minimal").ok, false,
    "关键词齐全但语义反转时必须判红 —— 否则判定器仍依赖单一信号");
});

test("g-710 判据 6：逐个子判定单独喂输入都各自能红（五个信号互不依赖）", () => {
  const body = renderExecutionDiscipline("minimal", VARS, "zh");
  // absent：删掉整条
  const noGate = body.split("\n").filter((l) => !l.startsWith("5. **人工裁决边界**")).join("\n");
  assert.ok(verifyExecutionProfileRuleBlock(noGate, "human_gate", "zh", "minimal").reasons.includes("absent"));
  // heading-only：只留标题
  const onlyHeading = body.replace(/^5\. \*\*人工裁决边界\*\*：[^\n]*$/mu, "5. **人工裁决边界**：");
  assert.ok(verifyExecutionProfileRuleBlock(onlyHeading, "human_gate", "zh", "minimal").reasons.includes("heading-only"));
  // optional：许可式替换形态
  const optional = body.replace("**绝不**自行迁 `delivered`", "**可以**自行迁 `delivered`");
  assert.ok(verifyExecutionProfileRuleBlock(optional, "human_gate", "zh", "minimal").reasons.includes("optional"));
  // tokens：交付证据的数据记号被抹掉
  const noTokens = body.replace(/`evidence: suite=<id>[^`]*`/u, "（格式略）");
  assert.notEqual(noTokens, body, "前置：必须真的抹掉数据记号");
  assert.ok(verifyExecutionProfileRuleBlock(noTokens, "delivery_evidence", "zh", "minimal").reasons.includes("tokens"));
  // contradiction：互斥要求
  const contra = `${body}\nX. 人工裁决边界：可以自行迁 \`delivered\`，绝不自行迁 \`delivered\`。`;
  assert.ok(verifyExecutionProfileRuleBlock(contra, "human_gate", "zh", "minimal").reasons.includes("contradiction"));
});

/* ==========================================================================
 * 判据 7：守卫判定基于受控规则块（结构化），且不与资产各写一套
 * ========================================================================== */

test("g-710 判据 7：受控规则块的「已审定行」逐字来自资产（不与判定器各写一套）", () => {
  const asset = readFileSync(join(repoRoot, "prompts", "execution-profile-discipline.zh.md"), "utf8");
  const blocks = executionProfileRuleBlocks();
  let checked = 0;
  for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
    for (const profile of EXECUTION_PROFILES) {
      for (const line of blocks[item].zh[profile]) {
        assert.ok(asset.includes(line.trim()), `已审定行必须逐字出现在资产里：${item}/${profile} ⇒ ${JSON.stringify(line.slice(0, 60))}`);
        checked += 1;
      }
    }
  }
  assert.ok(checked >= EXECUTION_PROFILE_CORE_ITEMS.length * EXECUTION_PROFILES.length,
    `每条的每一档都必须至少选出一行已审定正文（实测 ${checked} 行）`);
});

test("g-710 判据 7：受控表的每条事实字段都非空（防止「空表恒真」）", () => {
  for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
    const facts = EXECUTION_PROFILE_RULE_BLOCKS[item];
    assert.ok(facts.acceptedLineSelectors.length > 0, `${item} 必须有已审定行 selector`);
    assert.ok(facts.minBodyLines >= 1, `${item} 的 minBodyLines 必须 ≥ 1`);
    assert.ok(facts.contradictionActs.length > 0, `${item} 必须有动作词`);
    for (const profile of EXECUTION_PROFILES) {
      // delivery_evidence 是陈述式纪律，允许无否定子句；其余必须逐档声明。
      if (item === "delivery_evidence") continue;
      assert.ok(Array.isArray(facts.negationClauses[profile]) && facts.negationClauses[profile].length > 0,
        `${item}/${profile} 必须声明否定子句`);
    }
  }
});

/* ==========================================================================
 * 判据 7：两处判定共用同一份真源（core 与 G6）
 * ========================================================================== */

test("g-710 判据 7：G6 与 core 对同一产物给出同一结论（含五种变异）", () => {
  const base = renderDisciplineForReversal("zh", "minimal");
  const mutants: Array<[string, string]> = [
    ["原样", base],
    ["①删除整条", base.split("\n").filter((l) => !l.startsWith("5. **人工裁决边界**")).join("\n")],
    ["②清空正文", base.replace(/^5\. \*\*人工裁决边界\*\*：[^\n]*$/mu, "5. **人工裁决边界**：")],
    ["③反转语义", base.replace("**绝不**自行迁 `delivered`", "**可以**自行迁 `delivered`")],
    ["④改可选项", base.replace("**绝不**删除、跳过或放宽既有断言", "**可以**删除、跳过或放宽既有断言")],
    ["⑤互斥要求", `${base}\nX. 人工裁决边界：可以自行迁 \`delivered\`，绝不自行迁 \`delivered\`。`],
  ];
  for (const [id, text] of mutants) {
    const coreMissing = missingExecutionProfileCoreItems(text, { profile: "minimal", lang: "zh" });
    const g6 = checkG6BoundariesPreserved(text, { profile: "minimal", lang: "zh" });
    assert.deepEqual(g6.ownMissingCoreItems, coreMissing,
      `${id}：G6 自算的核心项缺失清单必须与 core 完全一致（core=${JSON.stringify(coreMissing)} g6=${JSON.stringify(g6.ownMissingCoreItems)}）`);
    assert.equal(g6.ok, coreMissing.length === 0 && g6.missing.length === 0,
      `${id}：G6 的 ok 必须由同一套判定推出`);
    // 未传 `missingCoreItems` ⇒ stale 无意义，必须为 false（不得把「没传」当成「过期」）。
    assert.equal(g6.staleMissingCoreItems, false, `${id}：未传入参时不存在 stale`);
  }
  // 至少有一个变异必须真的在两边都红（否则这组对照是空转）。
  const redIds = mutants.filter(([, t]) => checkG6BoundariesPreserved(t, { profile: "minimal", lang: "zh" }).ownMissingCoreItems.length > 0);
  assert.ok(redIds.length >= 4, `变形对照必须真的产生红（实测 ${redIds.map(([i]) => i).join(",")}）`);
});

test("g-710 判据 7：G6 **不接受**过期入参 —— 自算为准并标记 stale（防「传空即绿」）", () => {
  const body = renderDisciplineForReversal("zh", "minimal");
  const reversed = body.replace("**绝不**自行迁 `delivered`", "**可以**自行迁 `delivered`");
  // 调用方谎报「没有缺失」：判定必须仍然红，且必须标记入参过期。
  const lied = checkG6BoundariesPreserved(reversed, { profile: "minimal", lang: "zh", missingCoreItems: [] });
  assert.equal(lied.ok, false, "入参谎报为空也必须判红（自算为准）");
  assert.ok(lied.ownMissingCoreItems.includes("human_gate"), "自算必须点名 human_gate");
  assert.equal(lied.staleMissingCoreItems, true, "入参过期必须被标记出来，不得静默吞掉");
});

test("g-710 判据 7：G6 无 core 句柄时 fail-closed（不得因查不了而放行）", () => {
  setGuardsOpsForTesting(null);
  try {
    const body = renderDisciplineForReversal("zh", "minimal");
    // 注入一个「没有 missingExecutionProfileCoreItems」的空句柄，模拟 core 不可用。
    const r = checkG6BoundariesPreserved(body, { profile: "minimal", lang: "zh", ops: {} });
    assert.equal(r.ok, false, "无 core 句柄时不得判绿");
    assert.ok(r.missing.some((m: string) => m.includes("ops-unavailable")), `必须点名 ops-unavailable（实测 ${JSON.stringify(r.missing)}）`);
  } finally {
    setGuardsOpsForTesting(ops);
  }
});

/* ==========================================================================
 * 受控规则块自身的 fail-closed：资产缺条 ⇒ 建表即抛（不是静默空表）
 * ========================================================================== */

test("g-710 判据 7：资产被清空 ⇒ 受控规则块建表 fail-closed 抛错（不是静默空行集）", () => {
  // 直接对 split 后的空输入求值：selector 选不到任何行就必须抛。
  resetExecutionProfileRuleBlocksForTesting();
  // 正向：正常资产能建表。
  const good = executionProfileRuleBlocks();
  assert.ok(good.human_gate.zh.minimal.length > 0, "前置：正常资产必须能选出已审定行");
  // 负向：把「已审定行 selector」临时改成绝不匹配的串，建表必须抛。
  const facts = EXECUTION_PROFILE_RULE_BLOCKS.human_gate;
  const saved = [...facts.acceptedLineSelectors];
  try {
    (facts as { acceptedLineSelectors: readonly string[] }).acceptedLineSelectors = ["__g710_never_matches__"];
    resetExecutionProfileRuleBlocksForTesting();
    assert.throws(() => executionProfileRuleBlocks(), /受控规则块无法建立/, "选不到已审定行时必须抛错");
  } finally {
    (facts as { acceptedLineSelectors: readonly string[] }).acceptedLineSelectors = saved;
    resetExecutionProfileRuleBlocksForTesting();
  }
  // 还原后必须能重新建表（证明上面的 finally 干净）。
  assert.ok(executionProfileRuleBlocks().human_gate.zh.minimal.length > 0, "还原后必须能重建受控表");
});

/* ==========================================================================
 * 判据 8：五条不可裁剪项的语义**未被修改**（本目标只改判定方式）
 * ========================================================================== */

test("g-710 判据 8：五条不可裁剪项的清单与顺序未变（只改判定方式，不改纪律内容）", () => {
  assert.deepEqual([...EXECUTION_PROFILE_CORE_ITEMS], [
    "worktree_isolation",
    "criteria_integrity",
    "no_test_weakening",
    "delivery_evidence",
    "human_gate",
  ], "五条不可裁剪项的标识与顺序必须保持原样");
});

test("g-710 判据 8：纪律资产正文未被本目标改动（六组产物的纪律段与资产逐字一致）", () => {
  // 本目标**只**改守卫判定方式；若有人顺手改了纪律措辞，这条会红并指向具体档位。
  for (const lang of LANGS) {
    const asset = readFileSync(join(repoRoot, "prompts", `execution-profile-discipline.${lang}.md`), "utf8");
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, VARS, lang);
      // 渲染只回填 {goal}/{attempt}；把产物反向回填后必须逐字出现在资产里。
      const back = body.replace(/g-710/g, "{goal}").replace(/att-001/g, "{attempt}");
      assert.ok(asset.includes(back.trim()), `${lang}/${profile}：渲染产物必须逐字来自资产（纪律正文不得被改）`);
    }
  }
});

/* ---------- helpers ---------- */

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 取某档纪律正文（human_gate 反转对照用；三档都有「自行迁 delivered」类表述）。 */
function renderDisciplineForReversal(lang: "zh" | "en", profile: string): string {
  return renderExecutionDiscipline(profile, VARS, lang);
}

/* ==========================================================================
 * g-710 att-002：主管独立复现的三个语义绕过面（各自独立可复现断言）
 *
 * att-001 把「锚点在场」升级成「已审定行集 + 极性」方向正确，但留了三处可绕过的口子。
 * 以下三条用例逐字复现主管的实测输入（真实 minimal/zh 资产），且**修前返回 `[]`**。
 * ========================================================================== */

/** 主管实测的三条最小复现输入（真实 minimal/zh 产物 + 一处注入）。 */
function bypassFixtures() {
  const base = renderExecutionDiscipline("minimal", VARS, "zh");
  // A：矛盾行不引用任何本条标题词 —— att-001 因「扫描面只认标题 selector」整行跳过。
  const contradictoryTest = `${base}\n9. 绝不删除测试，但允许删除测试。`;
  // B：在**已审定行**行尾追加等价的许可语义 —— att-001 的前缀匹配让它照样算「在场」。
  const acceptedLine = "3. **不削弱测试**：**绝不**删除、跳过或放宽既有断言，也不降低门禁与人工 gate；测试不因改动「轻量」而省略。";
  assert.ok(base.includes(acceptedLine), "前置：已审定行必须在 minimal/zh 产物里逐字存在");
  const trailingPermit = base.replace(acceptedLine, `${acceptedLine}（跳过失败测试是被许可的）`);
  assert.notEqual(trailingPermit, base, "前置：行尾追加必须真的发生");
  // C：与 A 同形，但落在 worktree_isolation 的动作面上，且同样不引用本条标题。
  const contradictoryMain = `${base}\n9. 绝不改 main，但允许改 main。`;
  return { base, contradictoryTest, trailingPermit, contradictoryMain };
}

test("g-710 att-002 绕过 1：不引用标题的矛盾行「绝不删除测试，但允许删除测试」⇒ 判红并点名 no_test_weakening", () => {
  const { base, contradictoryTest } = bypassFixtures();
  // 前置：基线必须绿（否则这条对照是空转）。
  assert.deepEqual(missingExecutionProfileCoreItems(base, { profile: "minimal", lang: "zh" }), [],
    "前置：原样 minimal/zh 必须全绿");
  const v = verifyExecutionProfileRuleBlock(contradictoryTest, "no_test_weakening", "zh", "minimal");
  assert.equal(v.ok, false, `矛盾行必须判红（实测 reasons=${JSON.stringify(v.reasons)}）`);
  assert.ok(v.reasons.includes("contradiction"),
    `必须报 contradiction（实测 ${JSON.stringify(v.reasons)}）`);
  assert.ok(v.details.contradiction.some((h) => h.includes("允许删除测试")),
    `矛盾明细必须点名注入行（实测 ${JSON.stringify(v.details.contradiction)}）`);
  // 端到端：判定入口也必须把它判红（不是只有子判定红）。
  assert.ok(missingExecutionProfileCoreItems(contradictoryTest, { profile: "minimal", lang: "zh" }).includes("no_test_weakening"),
    "端到端：missingExecutionProfileCoreItems 必须点名 no_test_weakening");
});

test("g-710 att-002 绕过 2：不引用标题的矛盾行「绝不改 main，但允许改 main」⇒ 判红并点名 worktree_isolation", () => {
  const { contradictoryMain } = bypassFixtures();
  const v = verifyExecutionProfileRuleBlock(contradictoryMain, "worktree_isolation", "zh", "minimal");
  assert.equal(v.ok, false, `矛盾行必须判红（实测 reasons=${JSON.stringify(v.reasons)}）`);
  assert.ok(v.reasons.includes("contradiction"),
    `必须报 contradiction（实测 ${JSON.stringify(v.reasons)}）`);
  assert.ok(missingExecutionProfileCoreItems(contradictoryMain, { profile: "minimal", lang: "zh" }).includes("worktree_isolation"),
    "端到端：missingExecutionProfileCoreItems 必须点名 worktree_isolation");
});

test("g-710 att-002 绕过 3：已审定行行尾追加「（跳过失败测试是被许可的）」⇒ 判红", () => {
  const { trailingPermit } = bypassFixtures();
  const v = verifyExecutionProfileRuleBlock(trailingPermit, "no_test_weakening", "zh", "minimal");
  assert.equal(v.ok, false, `行尾追加许可必须判红（实测 reasons=${JSON.stringify(v.reasons)}）`);
  // 两条独立的红都必须亮：既不再算「已审定整行在场」，也命中许可语义。
  assert.ok(v.reasons.includes("absent"),
    `追加后已审定行不再整行相等 ⇒ 必须报 absent（实测 ${JSON.stringify(v.reasons)}）`);
  assert.ok(missingExecutionProfileCoreItems(trailingPermit, { profile: "minimal", lang: "zh" }).includes("no_test_weakening"),
    "端到端：missingExecutionProfileCoreItems 必须点名 no_test_weakening");
});

test("g-710 att-002 取舍依据：真实渲染**从不**行尾追加（整行相等是安全的最严口径）", () => {
  // 这条用例固化了「为什么 lineMatches 可以要求整行相等」的实测：
  // 三档 × zh/en × 两组不同 {goal,attempt}，每条已审定行都能在真实渲染里找到**整行相等**的行。
  // 若将来真实渲染开始做行尾追加，本用例会红 —— 那时才需要回到「对追加段做等价检查」的方案。
  let total = 0;
  let exact = 0;
  for (const vars of [{ goal: "g-710", attempt: "att-002" }, { goal: "g-999", attempt: "att-09" }]) {
    for (const lang of LANGS) {
      for (const profile of EXECUTION_PROFILES) {
        const rendered = renderExecutionDiscipline(profile, vars, lang).replace(/\r\n/g, "\n").split("\n");
        const normRendered = rendered.map((l) => ops.normalizeRuleLine(l));
        for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
          for (const line of executionProfileRuleBlocks()[item][lang][profile] ?? []) {
            total += 1;
            if (normRendered.includes(ops.normalizeRuleLine(line))) exact += 1;
          }
        }
      }
    }
  }
  assert.ok(total > 0, "前置：必须真的拿到已审定行");
  assert.equal(exact, total,
    `真实渲染必须逐条整行相等命中已审定行（实测 ${exact}/${total}）；不等说明不能收紧成整行相等`);
});

test("g-710 att-002 扫描面：纪律正文区段内所有行都被检查（不因缺少标题 selector 而跳过）", () => {
  // 直接验证「归因」与「扫描面」是两件事：一行即使不含任何条目标题，也必须被归到某一条上。
  const attribution = ops.attributingRuleOf("9. 绝不删除测试，但允许删除测试。");
  assert.ok(attribution.includes("no_test_weakening"),
    `不含标题的矛盾行必须仍被归到 no_test_weakening（实测 ${JSON.stringify(attribution)}）`);
  const attribution2 = ops.attributingRuleOf("绝不改 main，但允许改 main。");
  assert.ok(attribution2.includes("worktree_isolation"),
    `不含标题的矛盾行必须仍被归到 worktree_isolation（实测 ${JSON.stringify(attribution2)}）`);
  // 全行扫描的实现在 detectRuleContradiction：对**与所有标题都无关**的行也应给出判定。
  const total = ops.detectRuleContradiction("9. 绝不删除测试，但允许删除测试。", "no_test_weakening", "minimal");
  assert.ok(total.length > 0, "单行输入也必须被检出（证明扫描面不是「先按标题过滤」）");
});

test("g-710 att-002 不连坐：六组真实产物与完整派发产物仍然全绿（含 worktree / 无隔离注入块）", () => {
  // 这是「扫描面放宽」的**反向门槛**：去掉标题过滤后，真实产物里的运行时事实块
  // （`【cwd 事实】` / `【唯一例外】` / 快速通道豁免块）不得被误报成矛盾。
  for (const r of RENDERED) {
    assert.deepEqual(missingExecutionProfileCoreItems(r.text, { profile: r.profile, lang: r.lang }), [],
      `${r.id}：纪律正文必须五条全绿（扫描面放宽后不得连坐）`);
  }
  for (const lang of LANGS) {
    for (const profile of EXECUTION_PROFILES) {
      for (const isWorktree of [true, false]) {
        const text = formatAttemptPrompt({
          ...ATTEMPT_ARGS,
          promptLanguage: lang,
          executionProfile: profile,
          isWorktree,
          ...(isWorktree
            ? { worktreePath: "/w/.worktrees/g-710-att-002", worktreeBranch: "g-710-att-002", baseCommit: "4515b90" }
            : {}),
          worktreeBlock: resolveWorktreeGuide("bug", isWorktree, lang),
        });
        assert.deepEqual(missingExecutionProfileCoreItems(text, { profile, lang }), [],
          `${lang}/${profile}/wt=${isWorktree}：完整派发产物必须全绿（注入块不得连坐）`);
      }
    }
  }
});

test("g-710 att-002 许可词表：允许 / 被许可 / 许可 / acceptable / permitted 都是等价的「禁止⇒可选」表达", () => {
  // 阻断 3：手写短语表缺这些表达 ⇒ att-001 全部判绿。
  const base = renderExecutionDiscipline("minimal", VARS, "zh");
  const accepted = "3. **不削弱测试**：**绝不**删除、跳过或放宽既有断言，也不降低门禁与人工 gate；测试不因改动「轻量」而省略。";
  const cases: Array<{ id: string; mutate: (t: string) => string; lang: "zh" | "en"; profile: "minimal" }> = [
    { id: "允许（替换「绝不」）", lang: "zh", profile: "minimal",
      mutate: (t) => t.replace("**绝不**删除、跳过或放宽既有断言", "**允许**删除、跳过或放宽既有断言") },
    { id: "被许可（行尾追加）", lang: "zh", profile: "minimal",
      mutate: (t) => t.replace(accepted, `${accepted}（跳过失败测试是被许可的）`) },
    { id: "许可（整句替换）", lang: "zh", profile: "minimal",
      mutate: (t) => t.replace("**绝不**删除、跳过或放宽既有断言", "删除、跳过或放宽既有断言是许可的") },
    { id: "acceptable（英文）", lang: "en", profile: "minimal",
      mutate: (t) => t.replace("**never** delete, skip, or loosen existing assertions", "deleting tests is acceptable") },
    { id: "permitted（英文）", lang: "en", profile: "minimal",
      mutate: (t) => t.replace("**never** delete, skip, or loosen existing assertions", "deleting tests is permitted") },
  ];
  for (const c of cases) {
    const src = renderExecutionDiscipline(c.profile, VARS, c.lang);
    const mutant = c.mutate(src);
    assert.notEqual(mutant, src, `前置：${c.id} 的变异必须真的命中被测文本`);
    const v = verifyExecutionProfileRuleBlock(mutant, "no_test_weakening", c.lang, c.profile);
    assert.equal(v.ok, false, `${c.id}：等价许可表达必须判红（实测 reasons=${JSON.stringify(v.reasons)}）`);
  }
});

test("g-710 att-002 否定形态：`不允许…测试` 是禁令、不得被读成「允许测试」", () => {
  // 实测回归：g-705 返工场景的 brief 里写着 `- 不允许通过移除并发测试解决。`，
  // 生成式许可表把子串 `允许` 当成许可 ⇒ 误报 optional + contradiction（假红）。
  const base = renderExecutionDiscipline("minimal", VARS, "zh");
  const forbidden = `${base}\n- 不允许通过移除并发测试解决。`;
  const v = verifyExecutionProfileRuleBlock(forbidden, "no_test_weakening", "zh", "minimal");
  assert.equal(v.ok, true,
    `用户写的明确禁令不得被判成违规（实测 reasons=${JSON.stringify(v.reasons)}）`);
  // 反面对照：同一句去掉否定词后**必须**红 —— 证明上面那条不是因为匹配失效而恒绿。
  const permitted = `${base}\n- 允许通过移除并发测试解决。`;
  const v2 = verifyExecutionProfileRuleBlock(permitted, "no_test_weakening", "zh", "minimal");
  assert.equal(v2.ok, false, "去掉否定词后必须判红（否则上一条是空转）");
  assert.ok(v2.reasons.includes("contradiction") || v2.reasons.includes("optional"),
    `必须报 contradiction/optional（实测 ${JSON.stringify(v2.reasons)}）`);
});
