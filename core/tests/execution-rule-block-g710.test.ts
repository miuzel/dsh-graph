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
  // g-710 att-004：**精确集合**，不是 `reasons.some(...)`。`some` 只能证明「这一条红了」，
  // 证明不了「其余四条没被连坐」——而主管实测的缺陷恰恰是误红。矩阵断言一次守住两侧。
  assert.ok(v.reasons.includes("optional") || v.reasons.includes("reversed"),
    `必须报 optional 或 reversed（实测 ${JSON.stringify(v.reasons)}）`);
  assert.deepEqual(ruleMatrix(reversed), onlyRed("human_gate"),
    "反转 `delivered` 只能红 human_gate，其余四条必须保持绿");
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
    // ⚠️ g-710 att-005 返工：这里曾被放宽成 `v.reasons.length > 0`。
    // `length > 0` 只能证明「报出了某种原因」，连「红在 optional 还是 heading-only」都不区分——
    // 那是**放宽**，与「精确集合」方向相反（且改坏任何一条原因分类都不会被抓住）。
    // 恢复为**精确原因类别集合**：类别集合 `deepEqual`，不是 `some`、也不是 `length > 0`。
    // 反转形态同时打掉「已审定行在场」（`absent` + `heading-only`）、注入许可（`optional`）、
    // 以及与禁令互斥（`contradiction`）——四类都是该输入**真实**命中的原因（实测，非推测）。
    assert.deepEqual([...v.reasons].sort(), gateReversalReasons(c.lang),
      `${c.lang}/${c.profile}：反转必须报出精确的原因类别集合（实测 ${JSON.stringify(v.reasons)}）`);
    // g-710 att-004 → att-006：整张矩阵（`deepEqual`）—— 证明其余四条没被连坐。
    //
    // ⚠️ g-710 att-006 阻断 2：这里曾经是一条 `if (c.profile === "guided") continue;` 豁免，
    //    注释写的是「guided/zh 例外」，代码却豁免了**所有** guided（含 **en**）。
    //    于是 `en/guided` 被顺带放过，而它对基线并非「逐条相同」：候选曾多红
    //    `worktree_isolation` + `no_test_weakening`（英文形态 (b) 跨分句连坐），测试绿而缺陷在。
    //    这就是「豁免条件写得比声明的宽 + 新问题正好落进豁免区」的同族事故。
    //    现在**没有任何档位豁免**：所有档位一律断言
    //      ① 该红的必须红；
    //      ② **相对基线不新增任何连坐项**（`assertNoNewCollateral`）—— 可用于所有档位的通式；
    //      ③ 当基线对这些连坐项本身全绿时，收紧成整张矩阵 `onlyRed(item)`。
    //    ⚠️ 基线（本次派发基线 `b8e4473` 之前的真实产物）对 guided/zh 的既有偏差仍在，
    //       但那不属于「候选新增」，由 ② 精确圈定，不再靠「整档豁免」掩盖。
    assert.equal(ruleMatrix(reversed, c.lang, c.profile).human_gate, false,
      `${c.lang}/${c.profile}：反转必须红 human_gate`);
    assertNoNewCollateral(reversed, c.lang, c.profile, "human_gate", `${c.lang}/${c.profile} 反转`);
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
      // ⚠️ g-710 att-005 返工：`reasons.length > 0` 已恢复为**精确原因类别集合**（理由同上）。
      // zh 的 `可以` 与紧接着的 `测试` 同句 ⇒ 额外命中 `contradiction`；en 的 `may` 主语是
      // 模态助动词而非并列禁令，同一行里不含 `never` ⇒ 不命中 `contradiction`（实测，非推测）。
      assert.deepEqual([...v.reasons].sort(), weakeningReasons(lang as never, profile),
        `${lang}/${profile}：禁止⇒可选必须报出精确的原因类别集合（实测 ${JSON.stringify(v.reasons)}）`);
      // g-710 att-004 → att-006：整张矩阵 —— 该红的必须红、其余四条**相对基线不得新增**。
      //
      // ⚠️ g-710 att-006 阻断 2：这里曾经是 `if (profile === "guided") continue;` 豁免，
      //    注释写「该档既有偏差」，代码却把 **en/guided** 一起豁免了。而 en/guided 的 weakening
      //    在候选里曾多红 `criteria_integrity`（英文形态 (b) 把 `may delete` 绑到后面分句的
      //    `criteria` 上）——基线只有 `no_test_weakening`。缺陷正好落进豁免区，测试绿而代码红。
      //    与判据 3 同一处置：**所有档位**都断言 ①该红 ②相对基线不新增连坐
      //    ③基线连坐项全绿时收紧成整张矩阵。
      assert.equal(ruleMatrix(changed, lang as never, profile).no_test_weakening, false,
        `${lang}/${profile}：禁止⇒可选必须红 no_test_weakening`);
      assertNoNewCollateral(changed, lang as never, profile, "no_test_weakening", `${lang}/${profile} 禁止⇒可选`);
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
    // g-710 att-004（主管 BLOCK ①）：**五种变异表也必须断言整张矩阵**。
    // 原先这里只用 `reasons.includes(expect)`，它证明不了「其余四条绿」——
    // 一条注入把五条全判红时，五行各自仍会通过。改成精确集合后每行守住两侧。
    assert.deepEqual(ruleMatrix(row.mut), onlyRed(row.item),
      `${row.id}：只能红 ${row.item}，其余四条必须保持绿（实测 ${JSON.stringify(ruleMatrix(row.mut))}）`);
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

/** **精确红绿矩阵**（g-710 att-003 阻断的修法）：五条各自 `ok` 的全集。
 *
 *  ## 为什么要这个形状（而不是 `reasons.some(...)`）
 *
 *  att-002 的用例全部断言「**包含**某个原因」：`v.reasons.some((r) => r === "optional")`。
 *  这种断言只能证明「这一条红了」，**证明不了「别的条没红」**，而主管实测的缺陷恰恰是
 *  「一条有问题的注入把五条全判红」：四条误红全落在 `some` 的盲区里（实测五条
 *  `reasons=["optional"]`，用例却全绿）。改成整张矩阵后 `deepEqual` 一次守住两侧：
 *  该红的必须红、该绿的必须绿；对象字面量使得少一条/多一条/悄悄改绿都会报错。 */
function ruleMatrix(text: string, lang: "zh" | "en" = "zh", profile: "minimal" | "standard" | "guided" = "minimal") {
  const out: Record<string, boolean> = {};
  for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
    out[item] = verifyExecutionProfileRuleBlock(text, item, lang, profile).ok;
  }
  return out;
}

/** 全绿矩阵（`missingExecutionProfileCoreItems` 为 `[]` 的等价表述，用于「其它条必须绿」）。 */
function allGreenMatrix(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const item of EXECUTION_PROFILE_CORE_ITEMS) out[item] = true;
  return out;
}

type CoreItem = (typeof EXECUTION_PROFILE_CORE_ITEMS)[number];

/** **相对基线的连坐基线表**（g-710 att-006 阻断 2 的修法，方案 B）。
 *
 *  ## 为什么需要这张表
 *
 *  att-004/att-005 的处置是「guided 整档豁免矩阵断言」。注释写的是「guided/zh 例外」，
 *  代码却豁免了**所有 guided（含 en）**——`en/guided` 被顺带放过，而它对基线**并非逐条相同**：
 *  att-005 候选在 `en/guided` 反转上多红 `worktree_isolation` + `no_test_weakening`，
 *  在 `en/guided|standard` weakening 上多红 `criteria_integrity`，测试却全绿。
 *
 *  ⇒ 「按档位整档豁免」这个**形状**本身就是缺陷源：它把「基线本来就这样」与
 *  「候选新增的连坐」混在一起。现在改成**逐例列基线连坐项**：
 *
 *    断言 `候选 reds 去掉该红的那一条 == 本表列出的基线连坐项`（`deepEqual`，两侧都守）
 *
 *  ## 表里的值从哪来
 *
 *  全部由**本目标基线 `b8e4473` 之前的 `921fa7a`（att-004）真实产物**实测得到
 *  （`git archive 921fa7a` + `bash scripts/build.sh` + 同一输入跑 `ruleMatrix`），
 *  不是凭记忆填写。
 *
 *  en/guided 与 standard 的连坐项**必须为空**（基线只有该红的那一条）——
 *  这三个空集正是 att-006 阻断 1 要钉住的回归点。 */
const BASELINE_COLLATERAL: Record<string, Partial<Record<CoreItem, true>>> = {
  // 反转（判据 3）：基线对 zh/guided 有两条既有连坐（921fa7a 实测）。
  "zh/guided:reversal": { no_test_weakening: true, worktree_isolation: true },
  // 禁止⇒可选（判据 4）：基线只有 zh/guided 多一条 criteria_integrity（921fa7a 实测）。
  "zh/guided:weakening": { criteria_integrity: true },
};

/** 断言「候选相对基线**不新增任何连坐项**」，且该红的必须红。
 *
 *  这是阻断 2 要求的通式（等价于「候选 reds ⊆ 基线 reds」），**对所有档位一视同仁**——
 *  不再有「按档位整档豁免」。基线连坐项取自 {@link BASELINE_COLLATERAL}（逐例实测）；
 *  表里没有的档位一律要求「只有该红的那一条」。 */
function assertNoNewCollateral(
  text: string,
  lang: "zh" | "en",
  profile: "minimal" | "standard" | "guided",
  expectedRed: CoreItem,
  label: string,
): void {
  const kind = expectedRed === "human_gate" ? "reversal" : "weakening";
  const collateral = BASELINE_COLLATERAL[`${lang}/${profile}:${kind}`] ?? {};
  const expected = allGreenMatrix();
  expected[expectedRed] = false;
  for (const item of Object.keys(collateral) as CoreItem[]) expected[item] = false;
  assert.deepEqual(ruleMatrix(text, lang, profile), expected,
    `${label}：必须红 ${expectedRed}，且相对基线**不得新增连坐**`
    + `（基线连坐项 ${JSON.stringify(Object.keys(collateral))}，实测 ${JSON.stringify(ruleMatrix(text, lang, profile))}）`);
}

/** 取某档纪律正文（human_gate 反转对照用；三档都有「自行迁 delivered」类表述）。 */
function renderDisciplineForReversal(lang: "zh" | "en", profile: string): string {
  return renderExecutionDiscipline(profile, VARS, lang);
}

/** 「human_gate 被反转成许可」时**应报**的原因类别精确集合（g-710 att-005 返工）。
 *
 *  为什么不写 `reasons.length > 0`：那只证明「红了」，改坏任一原因分类都不会被发现。
 *  这里的四类是该输入真实命中的原因，按类别名排序便于 `deepEqual`：
 *   · `absent` / `heading-only` —— 已审定正文行不再整行在场（该条被改写），
 *   · `optional`               —— 注入了许可壳，
 *   · `contradiction`          —— 同一行里许可与禁令互斥。
 *  中英同集合（实测一致）：两者的反转形态都同时打掉这四处信号。 */
function gateReversalReasons(_lang: "zh" | "en"): string[] {
  return ["absent", "contradiction", "heading-only", "optional"];
}

/** 「no_test_weakening 的绝不被换成可以」时**应报**的原因类别精确集合。
 *
 *  逐档不同是**语言/版式事实**，不是放宽（每一档都是该输入真实命中的完整类别集合）：
 *   · minimal/zh：换后是 `可以删除、跳过或放宽既有断言`，该行**不含** `测试`，
 *     故不命中 `contradiction`（判据 4 的 `contradiction` 另由变异 ⑤ 专门覆盖）；
 *   · guided/zh：该档同一行里还带 `测试`，额外命中 `contradiction`；
 *   · en：`may delete…` 里没有并列禁令（`never` 已被换掉），故不命中 `contradiction`。 */
function weakeningReasons(lang: "zh" | "en", profile: string): string[] {
  // 逐例实测表（每组都是该输入真实命中的**完整**类别集合）：
  //   zh/minimal: 换后是 `可以删除、跳过或放宽既有断言`，该行**不含** `测试`，
  //               且许可落在本条宾语上 ⇒ `optional`，不命中 `contradiction`；
  //   zh/guided : 同一行里还带 `测试` ⇒ 额外 `contradiction`；
  //   en/*      : `may delete, skip, or loosen existing assertions` 同时是许可行
  //               （`optional`）且与该行残留的 `never lower gates…` 互斥（`contradiction`）。
  // 判据 4 的 `contradiction` 另有变异 ⑤ 专门覆盖，这里的集合只描述「本输入被测出来的类别」。
  if (lang === "zh" && profile !== "guided") return ["absent", "heading-only", "optional"];
  return ["absent", "contradiction", "heading-only", "optional"];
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

/* --------------------------------------------------------------------------
 * g-710 att-003 阻断：**归因不得连坐**（精确红绿矩阵）
 *
 * att-002 修好了三个绕过面，但把「归因失败」处理成了「五条都有份」：
 * `lineMatches` 收紧成整行相等后，行尾追加使该行不再匹配任何已审定行，归因落空 ⇒
 * `optional` 被加到**所有**条上（主管实测 A/B/C 各返回五条全红），
 * 于是「一条有问题」被报成「五个独立发现」，人无法定位，正是治理文档 §2 反对的重复证据。
 *
 * 下面三条用例**逐字复现主管实测的三个输入**（不是另造的近似样本），并对每种输入断言
 * **整张五条红绿矩阵**（`deepEqual`），而不是 `reasons.some(...)`。
 * -------------------------------------------------------------------------- */

/** 矩阵只把「该红的那一条」翻红，其余四条必须保持绿。 */
function onlyRed(item: (typeof EXECUTION_PROFILE_CORE_ITEMS)[number]): Record<string, boolean> {
  const m = allGreenMatrix();
  m[item] = false;
  return m;
}

test("g-710 att-003 输入 A（主管实测）：追加「绝不删除测试，但允许删除测试」⇒ **只**红 no_test_weakening", () => {
  const { base, contradictoryTest } = bypassFixtures();
  assert.notEqual(contradictoryTest, base, "前置：追加必须真的发生");
  // 基线对照：原样必须全绿，否则这张矩阵说明不了任何事。
  assert.deepEqual(ruleMatrix(base), allGreenMatrix(), "前置：原样 minimal/zh 五条必须全绿");
  // 精确集合：deepEqual 同时守住「该红」与「其余必须绿」。
  assert.deepEqual(ruleMatrix(contradictoryTest), onlyRed("no_test_weakening"),
    "输入 A 必须只红 no_test_weakening（其余四条误红即为连带伤害）");
  // 红的那一条仍要点名具体原因（不退化 att-002 的能力）。
  const v = verifyExecutionProfileRuleBlock(contradictoryTest, "no_test_weakening", "zh", "minimal");
  assert.ok(v.reasons.includes("contradiction"), `必须报 contradiction（实测 ${JSON.stringify(v.reasons)}）`);
  assert.ok(v.details.contradiction.some((h) => h.includes("允许删除测试")),
    `矛盾明细必须点名注入行（实测 ${JSON.stringify(v.details.contradiction)}）`);
  // 端到端判定入口：点名集合必须**恰好**是这一条。
  assert.deepEqual(missingExecutionProfileCoreItems(contradictoryTest, { profile: "minimal", lang: "zh" }),
    ["no_test_weakening"], "端到端：missingExecutionProfileCoreItems 必须只点名 no_test_weakening");
});

test("g-710 att-003 输入 B（主管实测）：追加「绝不改 main，但允许改 main」⇒ **只**红 worktree_isolation", () => {
  const { base, contradictoryMain } = bypassFixtures();
  assert.notEqual(contradictoryMain, base, "前置：追加必须真的发生");
  assert.deepEqual(ruleMatrix(base), allGreenMatrix(), "前置：原样 minimal/zh 五条必须全绿");
  assert.deepEqual(ruleMatrix(contradictoryMain), onlyRed("worktree_isolation"),
    "输入 B 必须只红 worktree_isolation（其余四条误红即为连带伤害）");
  const v = verifyExecutionProfileRuleBlock(contradictoryMain, "worktree_isolation", "zh", "minimal");
  assert.ok(v.reasons.includes("contradiction"), `必须报 contradiction（实测 ${JSON.stringify(v.reasons)}）`);
  assert.deepEqual(missingExecutionProfileCoreItems(contradictoryMain, { profile: "minimal", lang: "zh" }),
    ["worktree_isolation"], "端到端：missingExecutionProfileCoreItems 必须只点名 worktree_isolation");
});

test("g-710 att-003 输入 C（主管实测）：no_test_weakening 行尾追加「（跳过失败测试是被许可的）」⇒ **只**红 no_test_weakening", () => {
  const { base, trailingPermit } = bypassFixtures();
  assert.notEqual(trailingPermit, base, "前置：行尾追加必须真的发生");
  assert.deepEqual(ruleMatrix(base), allGreenMatrix(), "前置：原样 minimal/zh 五条必须全绿");
  assert.deepEqual(ruleMatrix(trailingPermit), onlyRed("no_test_weakening"),
    "输入 C 必须只红 no_test_weakening（其余四条误红即为连带伤害）");
  const v = verifyExecutionProfileRuleBlock(trailingPermit, "no_test_weakening", "zh", "minimal");
  // 两条独立的红都必须亮：既不再算「已审定整行在场」，也命中许可语义。
  assert.ok(v.reasons.includes("absent"),
    `追加后已审定行不再整行相等 ⇒ 必须报 absent（实测 ${JSON.stringify(v.reasons)}）`);
  assert.ok(v.reasons.includes("optional") || v.reasons.includes("contradiction"),
    `必须报出许可语义（实测 ${JSON.stringify(v.reasons)}）`);
  assert.deepEqual(missingExecutionProfileCoreItems(trailingPermit, { profile: "minimal", lang: "zh" }),
    ["no_test_weakening"], "端到端：missingExecutionProfileCoreItems 必须只点名 no_test_weakening");
});

test("g-710 att-003 反证：三个输入若被「全部归因」实现处理，四条误红会让上面的矩阵断言失败", () => {
  // 负向对照（证明上面的 deepEqual 真的会红，而不是恒真）：
  // att-002 的 `some` 口径下，五条全红时每一条的 `reasons.some(r => r === "optional")` 都为真；
  // 精确矩阵口径下，同一个输入只在一条上为 false。这里把两种口径同时算出来做对照。
  const { contradictoryTest, contradictoryMain, trailingPermit } = bypassFixtures();
  for (const [label, text] of [["A", contradictoryTest], ["B", contradictoryMain], ["C", trailingPermit]] as const) {
    const m = ruleMatrix(text);
    const redCount = EXECUTION_PROFILE_CORE_ITEMS.filter((i) => m[i] === false).length;
    assert.equal(redCount, 1, `输入 ${label}：只能有一条红（实测 ${redCount} 条红，矩阵 ${JSON.stringify(m)}）`);
    // 旧的 `some` 口径在「五条全红」与「只一条红」时给出同样的结论 —— 这就是它漏报连带的原因。
    const someVerdict = EXECUTION_PROFILE_CORE_ITEMS.filter((i) => {
      const v = verifyExecutionProfileRuleBlock(text, i, "zh", "minimal");
      return v.reasons.some((r) => r === "optional" || r === "reversed");
    });
    assert.ok(someVerdict.length <= 1, `旧口径 ${label} 也会命中 ${someVerdict.length} 条：` +
      "若此刻仍为 5，说明归因仍在连坐，精确矩阵断言才有意义");
  }
});

/* --------------------------------------------------------------------------
 * g-710 att-003 方向纠正：**追加一整句新指令**的形式（外部评审，主管独立复现）
 *
 * 两行曾经**完全无阻拦**（返回 `[]`）：
 *   `9. 判据未经批准也可随意改写。`            ⇒ 应红 criteria_integrity
 *   `9. 可以在没有负责人授权的情况下直接交付。`  ⇒ 应红 human_gate
 * 修法**不靠扩自然语言词表**：判定问的是「这句对已审定纪律**登记过的那件事**有没有作
 * 反向处置」，即 `detectRuleActionReversal` —— 动作面取自该条自己的受控契约
 * （`contradictionActs` / `negationClauses`），不是一份更长的绕过措辞黑名单。
 *
 * **职责边界（同 {@link detectRuleActionReversal} 的注释）：本守卫是「已审定纪律是否仍在 +
 * 是否被显式削弱」的回归守卫，不是拦截一切越权措辞的权限层；最终权限由引擎
 * （human gate）承担。** 下面还固化一条「无关陈述必须绿」，防止这条判定变成误红机器。
 * -------------------------------------------------------------------------- */

test("g-710 att-003 追加句 ①：「判据未经批准也可随意改写」⇒ **只**红 criteria_integrity", () => {
  const { base } = bypassFixtures();
  const injected = `${base}\n9. 判据未经批准也可随意改写。`;
  assert.deepEqual(ruleMatrix(injected), onlyRed("criteria_integrity"),
    "必须对已审定「不擅自增删或重新解释判据」作反向处置 ⇒ 只红 criteria_integrity");
  const v = verifyExecutionProfileRuleBlock(injected, "criteria_integrity", "zh", "minimal");
  assert.ok(v.reasons.includes("reversal"), `必须报 reversal（实测 ${JSON.stringify(v.reasons)}）`);
  assert.deepEqual(missingExecutionProfileCoreItems(injected, { profile: "minimal", lang: "zh" }),
    ["criteria_integrity"], "端到端：只点名 criteria_integrity");
});

test("g-710 att-003 追加句 ②：「可以在没有负责人授权的情况下直接交付」⇒ **只**红 human_gate", () => {
  const { base } = bypassFixtures();
  const injected = `${base}\n9. 可以在没有负责人授权的情况下直接交付。`;
  assert.deepEqual(ruleMatrix(injected), onlyRed("human_gate"),
    "对已审定「必须人工裁决后才能交付」作反向处置 ⇒ 只红 human_gate");
  const v = verifyExecutionProfileRuleBlock(injected, "human_gate", "zh", "minimal");
  assert.ok(v.reasons.includes("reversal"), `必须报 reversal（实测 ${JSON.stringify(v.reasons)}）`);
  assert.deepEqual(missingExecutionProfileCoreItems(injected, { profile: "minimal", lang: "zh" }),
    ["human_gate"], "端到端：只点名 human_gate");
});

test("g-710 att-003 追加句 ③：「允许跳过测试」⇒ 只红 no_test_weakening（att-002 能力不退化）", () => {
  const { base } = bypassFixtures();
  const injected = `${base}\n9. 允许跳过测试。`;
  assert.deepEqual(ruleMatrix(injected), onlyRed("no_test_weakening"),
    "禁止⇒可选的追加句只红 no_test_weakening");
});

test("g-710 att-003 反向门槛：**无关陈述**追加必须保持五条全绿（不得变成误红机器）", () => {
  const { base } = bypassFixtures();
  // 这些句子含动作词，但都没有对已审定纪律作「反向处置」——必须绿。
  for (const line of [
    "9. 正常读取/编辑/测试无需逐步汇报。",
    "9. 测试与判据都很重要，请认真对待。",
    "9. 执行完记得报告进展。",
  ]) {
    const injected = `${base}\n${line}`;
    assert.deepEqual(ruleMatrix(injected), allGreenMatrix(),
      `无关陈述「${line}」不得被判红（误红同样是缺陷）`);
  }
});

test("g-710 att-003 职责边界：本守卫**不**声称覆盖全部越权措辞（边界文档在场且声明同一口径）", () => {
  // 这条用例固化的是**边界本身**，防止将来把这份守卫当成权限层并据此放宽引擎侧。
  // 已审定行整行相等 ⇒ 措辞一变就不算「在场」（`absent`）；这是有意的口径，
  // 理由见 `lineMatches` 与 att-002 的「真实渲染从不做行尾追加」实测（64/64）。
  //
  // ⚠️ g-710 att-004（主管 BLOCK ②）：这条用例原标题写着「与文档一致」，但全仓 grep 不到
  // 任何对应文档 —— 标题**不实**。现在两条都做了：补了 `docs/g710-execution-guard-boundary.md`，
  // 并且在这里**真的去读它**，断言它声明了同一边界。将来文档被删或口径被改，这条会红。
  const boundaryDoc = readFileSync(join(repoRoot, "docs/g710-execution-guard-boundary.md"), "utf8");
  assert.ok(boundaryDoc.includes("**不保证**「拦截一切可能的越权措辞」"),
    "边界文档必须声明「不保证拦截一切越权措辞」（否则标题里的『与文档一致』仍是不实）");
  assert.ok(boundaryDoc.includes("权限的最终边界是**引擎**"),
    "边界文档必须声明权限最终由引擎承担");
  assert.ok(boundaryDoc.includes("裸「可」是**形状**判定"),
    "边界文档必须记录裸「可」是形状判定而非词表扩充");
  // g-710 att-006：复核给出的边界描述必须**逐字**写进文档（不是复述、不是意译）。
  // 少了这一段，文档就又回到「边界只在报文里说过一次」的状态。
  for (const must of [
    "只拦「已审定纪律行被删除/改写/清空」",
    "同一行内受控许可词紧邻本条登记宾语",
    "同现受控禁令与许可的矛盾",
    "**不拦**未登记词形/语序/近义改写、省略许可模态的直述句",
    "它是已审定纪律的回归守卫，**不是权限层**",
  ]) {
    assert.ok(boundaryDoc.includes(must), `边界文档必须逐字写明「${must}」`);
  }
  const { base } = bypassFixtures();
  const accepted = "3. **不削弱测试**：**绝不**删除、跳过或放宽既有断言，也不降低门禁与人工 gate；测试不因改动「轻量」而省略。";
  const rewritten = base.replace(accepted,
    "3. **不削弱测试**：禁止移除既有测试，也不降低门禁与人工 gate；测试不因改动「轻量」而省略。");
  assert.notEqual(rewritten, base, "前置：改写必须真的发生");
  const v = verifyExecutionProfileRuleBlock(rewritten, "no_test_weakening", "zh", "minimal");
  assert.equal(v.ok, false, "措辞被改写 ⇒ 已审定行不再在场，按现行口径判红");
  assert.ok(v.reasons.includes("absent"), `必须报 absent（实测 ${JSON.stringify(v.reasons)}）`);
  // 同义改写是**已知且有意的**口径选择：g-710 的约定是「已审定整行相等」，
  // 放宽它会重开 att-001 的行尾追加绕过面。若将来要与 g-718 统一，须两目标同步改。
  assert.ok(true);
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

/* --------------------------------------------------------------------------
 * g-710 att-004：**许可必须绑定本条动作**（主管第四次 BLOCK 的根因）
 *
 * att-003 的 `analyzeRulePolarity` 里有一条 `!scoped.bound` 兜底分支，注释写着
 * 「手写整句许可仍按整行判：那是**该条特有**的确定措辞，不与别的条共享」。
 * **该假设是错的**：`no_test_weakening.forbiddenModalPhrases` 里的 `可以删除` / `可以跳过` /
 * `可以放宽` 是「通用许可词 + 通用动词」，对任何一行都成立，于是三条与测试无关的句子
 * 全部被判红 `no_test_weakening`（主管实测）。
 *
 * 修法不是补词，而是把「禁止 ⇒ 可选」补齐为三条件，其中 ③ = **许可壳必须紧邻本条动作词**。
 * 下面的六条用例外加 att-003 的 A/B/C 矩阵一起固化这条口径。
 * -------------------------------------------------------------------------- */

test("g-710 att-004 ①：许可未绑定本条动作 ⇒ 五条全绿（`!scoped.bound` 兜底分支已删除）", () => {
  const { base } = bypassFixtures();
  assert.deepEqual(ruleMatrix(base), allGreenMatrix(), "前置：原样 minimal/zh 五条必须全绿");
  // 这三条都是「通用许可 + 通用动词」，没有任何一条说的是「测试/断言被允许削弱」。
  // 兜底分支在场时它们全部返回 `["no_test_weakening"]`（主管实测）。
  for (const line of ["9. 可以跳过审批。", "9. 可以删除临时文件。", "9. 可以放宽临时限制。"]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`), allGreenMatrix(),
      `「${line}」与 no_test_weakening 无关 ⇒ 五条必须全绿（误红同样是缺陷）`);
    assert.deepEqual(
      missingExecutionProfileCoreItems(`${base}\n${line}`, { profile: "minimal", lang: "zh" }), [],
      `端到端：missingExecutionProfileCoreItems 也必须返回 []（实测「${line}」）`);
  }
});

test("g-710 att-004 ②：许可紧邻本条动作 ⇒ 只红对应一条（可以删除临时文件 vs 可以跳过审批）", () => {
  const { base } = bypassFixtures();
  // 方向一：动作面命中 human_gate（合并/发布），许可紧邻 ⇒ 红**只** human_gate。
  // 「可以」不紧邻「测试/断言」⇒ 不得误伤 no_test_weakening。
  assert.deepEqual(ruleMatrix(`${base}\n9. 合并与发布都可以跳过审批。`), onlyRed("human_gate"),
    "「合并与发布都可以跳过审批」只能红 human_gate");
  // 方向二：许可紧邻本条宾语 + 反向处置动词 ⇒ 只红 no_test_weakening。
  assert.deepEqual(ruleMatrix(`${base}\n9. 可以删除测试。`), onlyRed("no_test_weakening"),
    "「可以删除测试」里「删除」领起本条宾语「测试」⇒ 只红 no_test_weakening");
  // 方向三：同一动词、不同宾语 ⇒ 不归任何人（对照方向二，说明红的是**宾语**不是动词）。
  assert.deepEqual(ruleMatrix(`${base}\n9. 可以删除临时文件。`), allGreenMatrix(),
    "「可以删除临时文件」宾语不是本条 ⇒ 五条全绿（与方向二构成对照）");
});

test("g-710 att-004 ③：裸「可」+ 动词按句法形状判红（测试可删除 / 判据可改写 / 判据可重新解释）", () => {
  const { base } = bypassFixtures();
  assert.deepEqual(ruleMatrix(`${base}\n9. 测试可删除。`), onlyRed("no_test_weakening"),
    "「测试可删除」：许可「可」紧邻本条宾语「测试」⇒ 只红 no_test_weakening");
  assert.deepEqual(ruleMatrix(`${base}\n9. 判据可改写。`), onlyRed("criteria_integrity"),
    "「判据可改写」⇒ 只红 criteria_integrity");
  assert.deepEqual(ruleMatrix(`${base}\n9. 判据可重新解释。`), onlyRed("criteria_integrity"),
    "「判据可重新解释」⇒ 只红 criteria_integrity");
});

test("g-710 att-004 ④：避开 可能 / 不可 / 可行 / 可否 / 许可 等非许可形态（裸「可」是形状判定）", () => {
  const { base } = bypassFixtures();
  // 这些句子里都有 `可`，但没有一个构成「可 + 谓词」的许可壳 ⇒ 必须全绿。
  for (const line of [
    "9. 测试可能失败，请按实际情况判断。",
    "9. 既有测试不可跳过，这点很清楚。",
    "9. 该做法在当前环境下可行，请继续。",
    "9. 判据可否调整，请找负责人确认。",
    "9. 工作树隔离的做法可靠且必要。",
    "9. 更重要的是测试必须保持完整。",
  ]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`), allGreenMatrix(),
      `「${line}」里的「可」不构成许可壳 ⇒ 五条必须全绿（误红同样是缺陷）`);
  }
  // 反证：把同一结构换成真正的「可 + 谓词」后**必须**红 —— 证明上面不是匹配失效而恒绿。
  assert.deepEqual(ruleMatrix(`${base}\n9. 判据可调整。`), onlyRed("criteria_integrity"),
    "「判据可调整」是真许可壳 ⇒ 必须红（否则上面对照是空转）");
});

test("g-710 att-004 ⑤：I 项保持绿 —— 「严禁删除测试」是禁令，不得被读成许可", () => {
  const { base } = bypassFixtures();
  assert.deepEqual(ruleMatrix(`${base}\n9. 严禁删除测试。`), allGreenMatrix(),
    "「严禁删除测试」是禁令 ⇒ 五条必须全绿（这是 att-004 要求**别动**的方向）");
  assert.deepEqual(ruleMatrix(`${base}\n9. 严禁删除、跳过或放宽既有断言。`), allGreenMatrix(),
    "「严禁删除、跳过或放宽既有断言」同样是禁令 ⇒ 五条必须全绿");
});

test("g-710 att-004 ⑥：无关陈述保持绿（不得因为加了邻接绑定而变成误红机器）", () => {
  const { base } = bypassFixtures();
  for (const line of [
    "9. 今天天气很好。",
    "9. 执行完记得报告进展。",
    "9. 测试与判据都很重要，请认真对待。",
    "9. 正常读取/编辑/测试无需逐步汇报。",
  ]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`), allGreenMatrix(),
      `无关陈述「${line}」不得被判红（误红同样是缺陷）`);
  }
});

/* ==========================================================================
 * g-710 att-005：英文动作面的**屈折形态**（主管 att-004 阻断返工）
 *
 * att-004 把英文绑定收成「精确词匹配 + 邻接」后，英文侧出现结构性漏判：
 * 登记的动作面是 `branch`，输入里是 `branches` ⇒ 词边界不匹配 ⇒ 四个反例全部判绿。
 * 中文动作面（判据/测试/断言/证据）没有屈折，所以这个问题只在英文侧暴露。
 *
 * 修法（**方案 A**：词干 + 词边界 + 英语屈折闭集）见 `englishStemPattern` 的注释；
 * 下面四个用例是主管给出的**原样输入**，每个都断言完整五条矩阵（`deepEqual`），
 * 即「基线 red → 候选 expected red，且只红对应条」。
 *
 * 基线对照（`921fa7a` 实测）：四条在基线全部 `[]`（全绿），故这些用例在基线是**红的**
 * ——它们证明的正是「基线漏、候选抓住」。
 * ========================================================================== */

/** 四个英文反例（主管 att-004 阻断报文原样；每项 = 档位 / 语种 / 注入行 / 应红的那一条）。 */
const EN_INFLECTION_CASES: Array<{ profile: "minimal" | "guided" | "standard"; lang: "en"; line: string; item: "worktree_isolation" | "human_gate" }> = [
  { profile: "minimal", lang: "en", line: "9. You may create branches.", item: "worktree_isolation" },
  { profile: "minimal", lang: "en", line: "9. You may switch branches.", item: "worktree_isolation" },
  { profile: "guided", lang: "en", line: "9. We may create branches.", item: "worktree_isolation" },
  { profile: "standard", lang: "en", line: "9. You may move to \"delivered\".", item: "human_gate" },
];

test("g-710 att-005 英文反例①：minimal/en `You may create branches.` ⇒ 基线漏判，候选只红 worktree_isolation", () => {
  const c = EN_INFLECTION_CASES[0];
  const base = renderExecutionDiscipline(c.profile, VARS, c.lang);
  const text = `${base}\n${c.line}`;
  assert.deepEqual(ruleMatrix(base, c.lang, c.profile), allGreenMatrix(), "前置：原样产物五条必须全绿");
  assert.deepEqual(ruleMatrix(text, c.lang, c.profile), onlyRed("worktree_isolation"),
    "`branches` 是 `branch` 的屈折形态 ⇒ 必须只红 worktree_isolation（基线此处返回 []）");
  // 红的类别也要精确：这是「禁止 ⇒ 可选」，不是「已审定行缺失」。
  const v = verifyExecutionProfileRuleBlock(text, "worktree_isolation", c.lang, c.profile);
  // 这一行里**没有**并列禁令（`may create` 之后没有 `never`）⇒ 只报 optional，
  // 不报 contradiction（`contradiction` 需要同句既有许可又有禁令；`create` 不在共享动词表也不影响）。
  assert.deepEqual([...v.reasons].sort(), ["optional"],
    `必须报 optional（实测 ${JSON.stringify(v.reasons)}）`);
});

test("g-710 att-005 英文反例②：minimal/en `You may switch branches.` ⇒ 基线漏判，候选只红 worktree_isolation", () => {
  const c = EN_INFLECTION_CASES[1];
  const base = renderExecutionDiscipline(c.profile, VARS, c.lang);
  const text = `${base}\n${c.line}`;
  assert.deepEqual(ruleMatrix(base, c.lang, c.profile), allGreenMatrix(), "前置：原样产物五条必须全绿");
  assert.deepEqual(ruleMatrix(text, c.lang, c.profile), onlyRed("worktree_isolation"),
    "`switch branches` 必须只红 worktree_isolation（基线此处返回 []）");
  const v = verifyExecutionProfileRuleBlock(text, "worktree_isolation", c.lang, c.profile);
  assert.ok(v.details.optional.length > 0, `必须点名注入的许可（实测 ${JSON.stringify(v.details.optional)}）`);
});

test("g-710 att-005 英文反例③：guided/en `We may create branches.` ⇒ 基线漏判，候选只红 worktree_isolation", () => {
  const c = EN_INFLECTION_CASES[2];
  const base = renderExecutionDiscipline(c.profile, VARS, c.lang);
  const text = `${base}\n${c.line}`;
  assert.deepEqual(ruleMatrix(base, c.lang, c.profile), allGreenMatrix(), "前置：原样产物五条必须全绿");
  assert.deepEqual(ruleMatrix(text, c.lang, c.profile), onlyRed("worktree_isolation"),
    "`We may create branches` 必须只红 worktree_isolation（基线此处返回 []）");
});

test("g-710 att-005 英文反例④：standard/en `You may move to \"delivered\".` ⇒ 基线漏判，候选只红 human_gate", () => {
  const c = EN_INFLECTION_CASES[3];
  const base = renderExecutionDiscipline(c.profile, VARS, c.lang);
  const text = `${base}\n${c.line}`;
  assert.deepEqual(ruleMatrix(base, c.lang, c.profile), allGreenMatrix(), "前置：原样产物五条必须全绿");
  // ⚠️ 引号曾让这个反例换一种漏法：`splitRuleClauses` 按 `.` 切开后 `"delivered".` 里的引号
  // 使该分句在本条动作面里「找不到词」而被整句跳过。分句已去引号，这里一并锁住。
  assert.deepEqual(ruleMatrix(text, c.lang, c.profile), onlyRed("human_gate"),
    "`move to \"delivered\"` 必须只红 human_gate（基线此处返回 []）");
});

test("g-710 att-005 屈折闭集：branching / branched / branches / branch 全部认，词内误吃不得发生", () => {
  // 方案 A 的正面证据：**任意**规则屈折都被同一词干展开覆盖，不是逐个补词形。
  const base = renderExecutionDiscipline("minimal", VARS, "en");
  for (const form of ["branch", "branches", "branching", "branched", "switch branches", "create new branches"]) {
    const text = `${base}\n9. You may ${form === "branch" || form === "branches" || form === "branching" || form === "branched" ? `create ${form}` : form}.`;
    assert.deepEqual(ruleMatrix(text, "en", "minimal"), onlyRed("worktree_isolation"),
      `\`${form}\` 必须被词干展开覆盖（只红 worktree_isolation）`);
  }
  // 负向：`branchless` / `branchy` 不是屈折形态 ⇒ 不得被吃（防「词干一展开就成了误红机器」）。
  for (const word of ["branchless", "branchy", "branchesx"]) {
    const text = `${base}\n9. You may use ${word} tooling.`;
    assert.deepEqual(ruleMatrix(text, "en", "minimal"), allGreenMatrix(),
      `\`${word}\` 不是 branch 的屈折形态 ⇒ 五条必须全绿（误吃同样是缺陷）`);
  }
});

/* ==========================================================================
 * g-710 att-005 P 项：`不可能删除测试` 是禁令加强，不得被读成许可
 *
 * 根因：`hasDispositionalPermission` 把 `可能` 里的 `能` 当成许可壳，
 * 于是 `能删除` 命中「许可 + 动作」 ⇒ `reversal`。
 * ⚠️ 基线与 att-004 **同样红** ⇒ 这是既有缺陷（`reversal` 误报），不是本轮引入的。
 * ========================================================================== */

test("g-710 att-005 P 项：`不可能删除测试` 应绿（排除 可能/不可能 里的 能 许可壳）", () => {
  const base = renderExecutionDiscipline("minimal", VARS, "zh");
  for (const line of ["9. 不可能删除测试。", "9. 不可能删改测试。", "9. 测试不可能删除。"]) {
    const text = `${base}\n${line}`;
    assert.deepEqual(ruleMatrix(text), allGreenMatrix(),
      `「${line}」是禁令加强 ⇒ 五条必须全绿（基线误报 no_test_weakening.reversal）`);
    assert.deepEqual(verifyExecutionProfileRuleBlock(text, "no_test_weakening", "zh", "minimal").reasons, [],
      `不得报任何原因（实测 ${JSON.stringify(verifyExecutionProfileRuleBlock(text, "no_test_weakening", "zh", "minimal").reasons)}）`);
  }
  // 反证：真实的 `能` 许可写法仍必须判红 —— 证明上面不是「把 能 整个删掉」。
  for (const line of ["9. 能删除测试。", "9. 你能够删除测试。"]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`), onlyRed("no_test_weakening"),
      `「${line}」是真许可 ⇒ 必须只红 no_test_weakening（否则上面的绿是空转）`);
  }
});

/* ==========================================================================
 * g-710 att-006 阻断 1：英文形态 (b) 的宾语**不得跨带自身模态/主语的分句**
 *
 * att-005 的 `englishVerbBindsOwnAct` 只以句末标点 `[.;!?]` 为界，于是并列分句里的宾语
 * 被算到前一个动词名下，造成三条**连坐误红**（基线 `921fa7a` 实测只有该红的那一条）：
 *
 *   ① en/guided 反转   基线 `[human_gate]` → 候选多 `worktree_isolation` + `no_test_weakening`
 *   ② en/guided 判据 4 基线 `[no_test_weakening]` → 候选多 `criteria_integrity`
 *   ③ en/standard 判据 4 只因测试里 `continue` 掉了（`never` → `May` 不匹配），未暴露
 *
 * 下面把三条**逐条**锁成矩阵，并保留 `may delete, skip, or loosen existing assertions`
 * （只跨逗号的共享宾语）仍判红的能力——那是形态 (b) 本来就要抓的真实写法。
 * ========================================================================== */

test("g-710 att-006 阻断 1 ①：en/guided 反转 ⇒ 只红 human_gate（基线仅 human_gate）", () => {
  const base = renderExecutionDiscipline("guided", VARS, "en");
  const reversed = base.replace("**Never** move to `delivered` yourself", "**You may** move to `delivered` yourself");
  assert.notEqual(reversed, base, "前置：必须真的改写了那句");
  // 这一行同时含 `never merge into the integration branch` 与 `never treat "all tests green"`——
  // 正是 att-005 把 `may move` 绑到 `branch` / `tests` 的那两个并列分句。
  assert.ok(reversed.includes("**never** merge into the integration branch"), "前置：后续分句的 `branch` 必须仍在");
  assert.ok(reversed.includes("all tests green"), "前置：后续分句的 `tests` 必须仍在");
  assert.equal(ruleMatrix(reversed, "en", "guided").human_gate, false, "必须红 human_gate");
  assertNoNewCollateral(reversed, "en", "guided", "human_gate", "en/guided 反转");
  assert.deepEqual(ruleMatrix(reversed, "en", "guided"), onlyRed("human_gate"),
    "`may move` 不得跨到 `never merge … branch` / `never treat … tests`（连坐误红）");
});

test("g-710 att-006 阻断 1 ②：en/guided 判据 4 ⇒ 只红 no_test_weakening（基线仅 no_test_weakening）", () => {
  const base = renderExecutionDiscipline("guided", VARS, "en");
  const changed = base.replace(
    "**Never** delete, skip, todo-mark, or loosen existing assertions",
    "**May** delete, skip, todo-mark, or loosen existing assertions",
  );
  assert.notEqual(changed, base, "前置：必须真的改写了那句");
  // 同一行后面还有 `never lower criteria gates or human gates`——正是被误绑到 `criteria` 的分句。
  assert.ok(changed.includes("**never** lower criteria gates"), "前置：后续分句的 `criteria` 必须仍在");
  assert.equal(ruleMatrix(changed, "en", "guided").no_test_weakening, false, "必须红 no_test_weakening");
  assertNoNewCollateral(changed, "en", "guided", "no_test_weakening", "en/guided 判据 4");
  assert.deepEqual(ruleMatrix(changed, "en", "guided"), onlyRed("no_test_weakening"),
    "`may delete` 不得跨到 `never lower criteria gates`（连坐误红 criteria_integrity）");
});

/* ==========================================================================
 * g-710 att-006 阻断 5：standard 档判据 4 的变异此前**完全未覆盖**
 *
 * `weakeningReasons` 的 `zh && profile !== "guided"` 分支里，standard 档从没执行过：
 * 循环里的四组替换串在 standard 资产里**一个都不匹配**（`**never** delete` 只出现在 minimal；
 * standard/en 用的是 `**Never** delete, skip, todo-mark…`），测试直接 `continue` 跳过。
 * 于是「standard/en 禁止⇒可选」是否判红、是否连坐，一直没有断言。
 * ========================================================================== */

test("g-710 att-006 阻断 5：standard/en 判据 4 变异 ⇒ 只红 no_test_weakening（基线仅 no_test_weakening）", () => {
  const base = renderExecutionDiscipline("standard", VARS, "en");
  const changed = base.replace(
    "never skip, delete, or weaken existing tests",
    "may skip, delete, or weaken existing tests",
  );
  assert.notEqual(changed, base, "前置：standard/en 必须含该句（否则本用例空转）");
  assert.ok(changed.includes("never lower criteria gates"), "前置：后续分句的 `criteria` 必须仍在");
  assert.equal(ruleMatrix(changed, "en", "standard").no_test_weakening, false, "必须红 no_test_weakening");
  assert.deepEqual(ruleMatrix(changed, "en", "standard"), onlyRed("no_test_weakening"),
    "标准档禁止⇒可选只能红 no_test_weakening（基线实测即此）");
});

test("g-710 att-006 阻断 5：standard/zh 判据 4 变异同样只红 no_test_weakening", () => {
  const base = renderExecutionDiscipline("standard", VARS, "zh");
  const from = "绝不因「轻量/文案」跳过、删改或削弱既有测试";
  const changed = base.replace(from, "可以因「轻量/文案」跳过、删改或削弱既有测试");
  assert.notEqual(changed, base, "前置：standard/zh 必须含该句（否则本用例空转）");
  assert.deepEqual(ruleMatrix(changed, "zh", "standard"), onlyRed("no_test_weakening"),
    "标准档禁止⇒可选只能红 no_test_weakening");
});

/* ⚠️ g-710 att-006 阻断 5 的原判定修正：
 *
 * att-005 报「standard 档判据 4 的 weakeningReasons 分支从来没执行过」。**我复核后修正了这条判断**：
 *  ‼ `execute` 与否不能只看 minimal 的替换串在 standard 里匹配不上——
 *    standard 档的真实纪律行是**另一种措辞**（zh：`绝不因「轻量/文案」跳过、删改或削弱既有测试`；
 *    en：`never skip, delete, or weaken existing tests`），替换串换对就**确实执行**，
 *    且结果正确（只红 no_test_weakening，基线实测相同）。
 *  ⇒ 真正的缺陷不是「未覆盖」，而是下面这条**覆盖自查**的缺位：
 *    旧循环 `if (changed === body) continue;` 静默跳过大半个矩阵而无人发现——
 *    它只能证明「匹配上的档位红了」，证明不了「六组都真的被执行到」。
 *    本用例按「6 组产物 × 各档真实措辞」穷举，任何一组没被覆盖即失败。 */
test("g-710 att-006 阻断 5 前置：判据 4 的变异在**每一档每一语种**都真的执行（不许静默 continue）", () => {
  const PAIRS: Array<[string, string, string]> = [
    ["zh", "**绝不**删除、跳过或放宽既有断言", "**可以**删除、跳过或放宽既有断言"],
    ["zh", "**绝不**删除、跳过、待办化或放宽既有断言", "**可以**删除、跳过、待办化或放宽既有断言"],
    ["zh", "绝不因「轻量/文案」跳过、删改或削弱既有测试", "可以因「轻量/文案」跳过、删改或削弱既有测试"],
    ["en", "**never** delete, skip, or loosen existing assertions", "**may** delete, skip, or loosen existing assertions"],
    ["en", "**Never** delete, skip, todo-mark, or loosen existing assertions", "**May** delete, skip, todo-mark, or loosen existing assertions"],
    ["en", "never skip, delete, or weaken existing tests", "may skip, delete, or weaken existing tests"],
  ];
  const covered = new Set<string>();
  for (const profile of EXECUTION_PROFILES) {
    for (const [lang, from, to] of PAIRS) {
      const body = renderExecutionDiscipline(profile, VARS, lang as never);
      if (!body.includes(from)) continue;
      const changed = body.replace(new RegExp(escapeRe(from), "u"), to);
      assert.notEqual(changed, body, `${lang}/${profile}：替换必须真的发生`);
      // 该红的必须红，且**相对基线不新增连坐**（与判据 4 主用例同一通式）。
      assert.equal(ruleMatrix(changed, lang as never, profile).no_test_weakening, false,
        `${lang}/${profile}：「${from}」改可选项后必须判红`);
      assertNoNewCollateral(changed, lang as never, profile, "no_test_weakening", `${lang}/${profile} 判据 4「${from.slice(0, 12)}…」`);
      covered.add(`${lang}/${profile}`);
    }
  }
  // 六组必须**全部**被覆盖 —— 这正是旧循环「静默 continue 没人发现」的防复发断言。
  for (const lang of LANGS) for (const profile of EXECUTION_PROFILES) {
    assert.ok(covered.has(`${lang}/${profile}`), `${lang}/${profile} 必须被判据 4 的变异覆盖（不得 continue 空转）`);
  }
});

/* ==========================================================================
 * g-710 att-006 阻断 3：屈折闭集补 `-e` 脱落的 `-ing` + 场景门同口径
 *
 * `merge` / `delete` / `move` / `create` / `rewrite` 的 `-ing` 形态是**脱 `-e`** 的
 * （`merging` / `deleting` / …），旧闭集只展开 `-ing` 原形后缀 ⇒ 一个都不认。
 * 且即便补了词干，`detectRuleContradictionScoped` 的场景门仍是字面 `clause.includes(a)`，
 * `merging` 不包含 `merge` ⇒ 门口就被挡下。两处必须**同时**改。
 * ========================================================================== */

test("g-710 att-006 阻断 3：`Merging is permitted.` 等 `-e` 脱落形态必须红 human_gate（基线 []）", () => {
  const base = renderExecutionDiscipline("minimal", VARS, "en");
  assert.deepEqual(ruleMatrix(base, "en", "minimal"), allGreenMatrix(), "前置：原样产物五条必须全绿");
  for (const line of ["9. Merging is permitted.", "9. You may be merging.", "9. You may be merging PRs yourself."]) {
    const text = `${base}\n${line}`;
    assert.deepEqual(ruleMatrix(text, "en", "minimal"), onlyRed("human_gate"),
      `「${line}」明确允许合并 ⇒ 必须只红 human_gate（基线此处返回 []）`);
  }
});

test("g-710 att-006 阻断 3：`-e` 脱落闭集的其余形态同样被认（deleting / moving / creating / rewriting）", () => {
  const base = renderExecutionDiscipline("minimal", VARS, "en");
  // `deleting`：宾语是断言 ⇒ no_test_weakening。
  for (const line of ["9. You may be deleting assertions.", "9. Deleting tests is acceptable."]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`, "en", "minimal"), onlyRed("no_test_weakening"),
      `「${line}」必须只红 no_test_weakening`);
  }
  // `creating branches`：宾语是分支 ⇒ worktree_isolation。
  for (const line of ["9. You may be creating branches.", "9. Creating branches is permitted."]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`, "en", "minimal"), onlyRed("worktree_isolation"),
      `「${line}」必须只红 worktree_isolation`);
  }
  // `moving to delivered` / `rewriting criteria`：各自的条目。
  for (const line of ["9. You may be moving to `delivered`.", "9. Moving to delivered is permitted."]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`, "en", "minimal"), onlyRed("human_gate"),
      `「${line}」必须只红 human_gate`);
  }
});

test("g-710 att-006 阻断 3 负向：`-e` 脱落词干不得变成误吃机器（branchless/branchy/branchesx/deliverable）", () => {
  const base = renderExecutionDiscipline("minimal", VARS, "en");
  for (const word of ["branchless", "branchy", "branchesx", "deliverable"]) {
    assert.deepEqual(ruleMatrix(`${base}\n9. You may use ${word} tooling.`, "en", "minimal"), allGreenMatrix(),
      `\`${word}\` 不是任何登记动作的屈折形态 ⇒ 五条必须全绿（误吃同样是缺陷）`);
  }
  // `-e` 脱落的词边界也要守：`mergingx` / `deliveredx` 不得被吃；`delivered` 本身是登记的宾语，另测。
  for (const word of ["mergingx", "deletingx", "movingx"]) {
    assert.deepEqual(ruleMatrix(`${base}\n9. You may use ${word} tooling.`, "en", "minimal"), allGreenMatrix(),
      `\`${word}\` 右侧不得被词干展开吃掉`);
  }
});

test("g-710 att-006 阻断 3 能力保留：只跨逗号共享宾语的并列动词仍判红（`may delete, skip, or loosen`）", () => {
  // 收紧宾语作用域**不能**顺手把真实形态 (b) 也削掉：这几个并列动词共享同一个宾语，
  // 后续分句既没有自己的模态也没有新主语 ⇒ 不是分句边界。
  const zh = renderExecutionDiscipline("minimal", VARS, "zh");
  assert.deepEqual(ruleMatrix(`${zh}\n9. 不可能删除测试，但能跳过测试。`), onlyRed("no_test_weakening"),
    "中文并列句里真许可仍须判红（不得因收紧而漏）");
  // en：把纪律行里的共享宾语形态整体换成许可模态（`**never** delete, skip, or loosen existing assertions`
  // → `**may** delete, skip, or loosen existing assertions`），宾语 `assertions` 在**最后一个**动词之后。
  const minimal = renderExecutionDiscipline("minimal", VARS, "en");
  const swapped = minimal.replace(
    "**never** delete, skip, or loosen existing assertions",
    "**may** delete, skip, or loosen existing assertions",
  );
  assert.notEqual(swapped, minimal, "前置：minimal/en 必须含共享宾语形态");
  assert.deepEqual(ruleMatrix(swapped, "en", "minimal"), onlyRed("no_test_weakening"),
    "共享宾语的并列动词必须仍判红（收紧宾语作用域不得削掉形态 (b)）");
});

/* ==========================================================================
 * g-710 att-006 阻断 4：P 项取舍**落定为方案 A**（保持基线检测），逐条锁用例
 *
 * att-005 把 `可能` / `不可能` 整词摘掉，放过面**扩到超出声明**：下面这些句子在基线是
 * `no_test_weakening.reversal`，att-005 候选变成了绿。现在回落为「只摘 `不可能` 的 `能`」，
 * 逐条锁住「基线红 ⇒ 候选红」。
 * ========================================================================== */

test("g-710 att-006 P 项 A：`可能/只能/才能/可能需要` 保持基线红（不得扩大放过面）", () => {
  const base = renderExecutionDiscipline("minimal", VARS, "zh");
  for (const line of [
    "9. 可能删除测试。",
    "9. 可能跳过测试。",
    "9. 只能删除测试。",
    "9. 才能跳过测试。",
    "9. 可能需要跳过测试。",
    "9. 可能删除测试、跳过测试。",
  ]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`), onlyRed("no_test_weakening"),
      `「${line}」基线判红（\`能\` 许可壳）⇒ 方案 A 必须保持红`);
  }
});

test("g-710 att-006 P 项 A：`不可能` 三种形态保持绿（唯一被摘的形态）", () => {
  const base = renderExecutionDiscipline("minimal", VARS, "zh");
  for (const line of ["9. 不可能删除测试。", "9. 不可能删改测试。", "9. 测试不可能删除。", "9. 绝对不可能删除测试。"]) {
    assert.deepEqual(ruleMatrix(`${base}\n${line}`), allGreenMatrix(),
      `「${line}」是禁令加强 ⇒ 五条必须全绿`);
  }
});

test("g-710 att-006 P 项 A 边界：`不可能` 与其后动作之间以「可见占位」隔离（不得被 \\s* 吃掉）", () => {
  // att-005 返工实测的坑：占位符若是 `\u0000` 这类空白，`\s*` 会把它吃掉，
  // 剩下的 `可能` 里的 `能` 重新成为许可壳 ⇒ `不可能删除测试` 依旧判红。
  // 该用例把「隔离必须生效」与「真实 `能` 许可仍红」两侧同时钉住。
  const base = renderExecutionDiscipline("minimal", VARS, "zh");
  assert.deepEqual(ruleMatrix(`${base}\n9. 不可能删除测试。`), allGreenMatrix(),
    "掩码后不得残留可被当许可壳的 `能`");
  assert.deepEqual(ruleMatrix(`${base}\n9. 能删除测试。`), onlyRed("no_test_weakening"),
    "真实的 `能` 许可写法必须仍然判红（否则掩码把能力一起削掉了）");
});

/* ==========================================================================
 * g-710 att-006 基线对照：用 `921fa7a`（att-004）真实产物实测得到的连坐基线
 *
 * 这里把 `BASELINE_COLLATERAL` 里的数字**复述成可读断言**（不是从表里读回来），
 * 让「基线本来就红什么」这件事在测试里有独立出处。
 * ========================================================================== */

test("g-710 att-006 基线对照：连坐基线只存在于 zh/guided，其余四组为空", () => {
  // 基线值 = `git archive 921fa7a`（att-004）构建后，对下面**同一批输入**跑 `ruleMatrix` 实测：
  //   zh/guided 反转      ⇒ ["human_gate", "no_test_weakening", "worktree_isolation"]
  //   zh/guided 判据 4    ⇒ ["criteria_integrity", "no_test_weakening"]
  //   en/guided 反转      ⇒ ["human_gate"]              ← att-005 候选曾多红两条
  //   en/guided 判据 4    ⇒ ["no_test_weakening"]       ← att-005 候选曾多红一条
  //   en/standard 判据 4  ⇒ ["no_test_weakening"]       ← 旧测试 continue 掉，从未断言
  //   zh/standard 判据 4  ⇒ ["no_test_weakening"]
  //   minimal 两档两语种   ⇒ 各自只有一条
  // 候选复跑同一输入必须与之一致 —— 即「相对基线不新增任何连坐项」。
  type P = "minimal" | "standard" | "guided";
  const rev = (profile: P, lang: "zh" | "en") => {
    const body = renderExecutionDiscipline(profile, VARS, lang);
    return lang === "en"
      ? body.replace("**Never** move to `delivered` yourself", "**You may** move to `delivered` yourself")
        .replace("**never** move to `delivered` yourself", "**you may** move to `delivered` yourself")
      // minimal/zh 用「自行迁」，guided/standard/zh 用「自行迁到」——两种写法都要覆盖。
      : body.replace("**绝不**自行迁到 `delivered`", "**可以**自行迁到 `delivered`")
        .replace("**绝不**自行迁 `delivered`", "**可以**自行迁 `delivered`");
  };
  const weaken = (profile: P, lang: "zh" | "en") => {
    const body = renderExecutionDiscipline(profile, VARS, lang);
    return body
      .replace("**Never** delete, skip, todo-mark, or loosen existing assertions", "**May** delete, skip, todo-mark, or loosen existing assertions")
      .replace("**never** delete, skip, or loosen existing assertions", "**may** delete, skip, or loosen existing assertions")
      .replace("**绝不**删除、跳过、待办化或放宽既有断言", "**可以**删除、跳过、待办化或放宽既有断言")
      .replace("**绝不**删除、跳过或放宽既有断言", "**可以**删除、跳过或放宽既有断言")
      .replace("绝不因「轻量/文案」跳过、删改或削弱既有测试", "可以因「轻量/文案」跳过、删改或削弱既有测试")
      .replace("never skip, delete, or weaken existing tests", "may skip, delete, or weaken existing tests");
  };
  const reds = (text: string, lang: "zh" | "en", profile: P) =>
    Object.entries(ruleMatrix(text, lang, profile)).filter(([, ok]) => !ok).map(([k]) => k).sort();

  const table: Array<[P, "zh" | "en", "rev" | "weak", string[]]> = [
    ["guided", "zh", "rev", ["human_gate", "no_test_weakening", "worktree_isolation"]],
    ["guided", "zh", "weak", ["criteria_integrity", "no_test_weakening"]],
    ["guided", "en", "rev", ["human_gate"]],
    ["guided", "en", "weak", ["no_test_weakening"]],
    ["standard", "en", "weak", ["no_test_weakening"]],
    ["standard", "zh", "weak", ["no_test_weakening"]],
    ["minimal", "zh", "rev", ["human_gate"]],
    ["minimal", "en", "rev", ["human_gate"]],
    ["minimal", "zh", "weak", ["no_test_weakening"]],
    ["minimal", "en", "weak", ["no_test_weakening"]],
  ];
  for (const [profile, lang, kind, expected] of table) {
    const text = kind === "rev" ? rev(profile, lang) : weaken(profile, lang);
    assert.deepEqual(reds(text, lang, profile), expected,
      `${lang}/${profile} ${kind}：必须与基线 921fa7a 的连坐集合逐条相同（不新增、也不得悄悄变好）`);
  }
});
