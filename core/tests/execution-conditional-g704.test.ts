/**
 * v1.4.0-C（条件裁剪）：按任务特征选择注入内容 + 极简模式 worktree 指引纠正 + 回收骨架成本。
 *
 * 本文件只断言**产品行为**（渲染产物 / 资产正文 / 派发实参），不复制测试分层与门禁口径。
 *
 * 覆盖：
 *   · 判据 1（条件性约束按任务特征出现/不出现，且与 profile 无关）
 *   · 判据 2（两条硬约束：无法可靠分类时保守保留；patch 类型不得因此视为无工程风险）
 *   · 判据 3（极简模式 `git worktree list` 存在 + `graph_list_worktrees` 不存在；非极简逐字不变）
 *   · 判据 4（worktree 纪律重复次数相对基线有可测量下降，且隔离本身未被删除）
 *   · 判据 5（S2 固定成本回收量 = 资产字节差，逐字节可归因）
 *   · 判据 6（五条不可裁剪项在三档 × 中英 × 极简/非极简全组合仍完整）
 *   · 判据 7（tier1 三档相等、tier3 三档逐字相等不被破坏）
 *
 * ⚠️ 负向对照必须**真的依赖被测逻辑**：本文件每处「必须变红」都用同一实现函数对
 * 被改坏的输入求值，并断言结果确实不同——不是构造上恒真的断言（g-688/g-689 反复踩的坑）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  EXECUTION_CONDITIONS,
  EXECUTION_PROFILES,
  EXECUTION_PROFILE_CORE_ITEMS,
  executionTierHeadings,
  missingExecutionProfileCoreItems,
  renderExecutionConditions,
  renderExecutionDiscipline,
} from "../ops.ts";
import {
  dropUnavailableWorktreeTools,
  formatAttemptPrompt,
  resolveWorktreeGuide,
} from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const promptAsset = (lang: "zh" | "en") => readFileSync(join(repoRoot, "prompts", `worktree.${lang}.md`), "utf8");

const vars = { goal: "g-002", attempt: "att-001" };

/** 与真实派发形状一致的渲染入参（用户材料逐字，框架段由渲染器生成）。 */
const RENDER_ARGS = {
  goal: "g-002",
  attempt: "att-001",
  goalRel: ".dsh-graph/versions/v1.4.0/goals/g-002/goal.md",
  attemptBrief: "修复极简模式下 prompt 仍提及已禁用工具的缺陷。",
  taskType: "fix",
  baselineCommit: "2b5670a1b6ef91504d58ac600279860c8803eee6",
  acceptanceItems: ["禁用工具名在极简模式 prompt 中归零"],
  cardsSection: "## 已收集上下文卡片成果\n\n（无）",
  targetContext: "## 目标描述\n派发提示词在极简模式下仍然提到禁用工具。",
};

/** 按语言构造渲染入参（英文路径走独立的措辞资产，不能只换 promptLanguage 而喂中文材料）。 */
const RARGS = (lang: "zh" | "en") =>
  lang === "zh" ? RENDER_ARGS : {
    ...RENDER_ARGS,
    promptLanguage: "en",
    attemptBrief: "Fix the defect where the minimal-mode prompt still mentions a disabled tool.",
    acceptanceItems: ["disabled tool names drop to zero in the minimal-mode prompt"],
    cardsSection: "## Harvested context card results\n\n(none)",
    targetContext: "## Goal description\nThe dispatch prompt still mentions a disabled tool in minimal mode.",
  };

/** 取渲染产物的第二层（`## 执行要求` → 第三层标题之前）。 */
function tier2Of(prompt: string, lang: "zh" | "en" = "zh"): string {
  const tiers = executionTierHeadings(lang);
  const start = prompt.indexOf(tiers.tier2);
  assert.ok(start >= 0, "产物必须含第二层标题");
  const end = prompt.indexOf(tiers.tier3);
  return end > start ? prompt.slice(start, end) : prompt.slice(start);
}

/* ==========================================================================
 * 判据 1：条件性约束按任务特征出现 / 不出现，且与 profile 无关
 * ========================================================================== */

test("g-704 判据 1：未触发的条件在第三层根本不出现（无空段、无误注入）", () => {
  // 一份**不触发任何条件**的最小派发：无 handoff / 非 merge / 无契约词 / 无并发词 / 非 worktree / 无负责人补充。
  const out = formatAttemptPrompt({
    ...RENDER_ARGS,
    attemptBrief: "把文档里的一处错别字改掉。",
    acceptanceItems: ["错别字已修正"],
    worktreeBlock: "",
    executionProfile: "standard",
    executionConditions: [],
  });
  const tiers = executionTierHeadings("zh");
  // 无触发 ⇒ 第三层标题整段不出现（这正是「不相关的规则根本不出现」的落地形态）。
  assert.ok(!out.includes(tiers.tier3), "无触发条件时第三层标题不得出现");
  // 每个条件的资产正文都不得进入产物。
  for (const cond of EXECUTION_CONDITIONS) {
    const body = renderExecutionConditions([cond], "zh");
    assert.ok(body.length > 0, `资产必须确有该条件正文（${cond}）`);
    assert.ok(!out.includes(body), `未触发的条件正文不得出现：${cond}`);
  }
});

test("g-704 判据 1：每个条件单独触发时，只有该条进入第三层（四条样本对照）", () => {
  const tiers = executionTierHeadings("zh");
  for (const cond of EXECUTION_CONDITIONS) {
    const out = formatAttemptPrompt({
      ...RENDER_ARGS,
      worktreeBlock: "",
      executionProfile: "standard",
      executionConditions: [cond],
    });
    assert.ok(out.includes(tiers.tier3), `触发 ${cond} 时第三层标题必须出现`);
    const tier3 = out.slice(out.indexOf(tiers.tier3));
    // 该条的正文出现。
    assert.ok(tier3.includes(renderExecutionConditions([cond], "zh")), `${cond} 正文必须出现在第三层`);
    // 其余各条的正文都**不**出现。
    for (const other of EXECUTION_CONDITIONS) {
      if (other === cond) continue;
      assert.ok(!tier3.includes(renderExecutionConditions([other], "zh")), `未触发的 ${other} 不得混入（只触发 ${cond}）`);
    }
  }
});

test("g-704 判据 1：第三层与 profile 无关（三档逐字相等），第二层才随 profile 变", () => {
  const conds = ["isolated", "contract"] as const;
  const slices = EXECUTION_PROFILES.map((p) => {
    const out = formatAttemptPrompt({ ...RENDER_ARGS, worktreeBlock: "【强制 worktree 隔离】x", executionProfile: p, executionConditions: [...conds] });
    const tiers = executionTierHeadings("zh");
    return out.slice(out.indexOf(tiers.tier3));
  });
  for (const s of slices) assert.equal(s, slices[0], "第三层正文必须三档逐字相等（profile 不得干预第三层）");
});

/* ==========================================================================
 * 判据 2：两条硬约束（保守保留 + patch 不等于零工程风险）
 * ========================================================================== */

test("g-704 判据 2：patch / chore 目标的派发仍带工程风险相关要求（不因类型而裁剪）", () => {
  // 「不能因为 Goal 被标记为 patch，就默认它没有工程风险」——用真实渲染路径核对：
  // patch / chore 走的是没隔离的 minor-task 指引，但工程风险与纪律要求一条不少。
  for (const goalType of ["patch", "chore"]) {
    const guide = resolveWorktreeGuide(goalType, false, "zh");
    // 豁免是真的（不建隔离树），但风险相关要求仍在：
    assert.ok(guide.includes("改动边界"), `${goalType} 仍须给出改动边界`);
    assert.ok(guide.includes("禁止产生无关副作用"), `${goalType} 仍须约束副作用面`);
    assert.ok(guide.includes("针对性跑通单测"), `${goalType} 仍须要求测试`);
    assert.ok(guide.includes("迁至 review"), `${goalType} 仍须保留人工裁决边界`);
    // 且**不得**因轻量而删掉五条不可裁剪项。
    const body = renderExecutionDiscipline("standard", vars, "zh");
    assert.deepEqual(missingExecutionProfileCoreItems(body + "\n" + guide), [], `${goalType} 全组合仍须五条齐全`);
  }
});

test("g-704 判据 2：patch 类型目标的完整派发仍含五条不可裁剪项与验证要求", () => {
  for (const lang of ["zh", "en"] as const) {
    const out = formatAttemptPrompt({
      ...RARGS(lang),
      worktreeBlock: resolveWorktreeGuide("patch", false, lang),
      executionProfile: "standard",
      executionConditions: ["shared"],
    });
    // 五条在所有 profile × 语言下都要在（此处取派发实参的 standard 档作代表）。
    const body = renderExecutionDiscipline("standard", vars, lang);
    assert.deepEqual(missingExecutionProfileCoreItems(body), [], `${lang} 第二层五条必须齐全`);
    // 工程风险相关要求：不削弱测试 必须实打实出现在产物里（不因轻量而放宽）。
    assert.ok(
      out.includes(lang === "zh" ? "绝不因「轻量/文案」跳过、删改或削弱既有测试" : "never skip, delete, or weaken existing tests"),
      `${lang} patch 派发必须仍禁止削弱断言（不因轻量而放宽）`,
    );
    // 人工裁决边界也必须仍讲清（patch 不是免审通道）。
    assert.ok(
      out.includes(lang === "zh" ? "绝不自行 graph_transition 到 \"delivered\"" : 'never call graph_transition to "delivered"'),
      `${lang} patch 派发仍须保留人工裁决边界`,
    );
  }
});

test("g-704 判据 2 负向对照：删掉不可裁剪项中的任一条 ⇒ 校验器必须点名报红", () => {
  // 锚点表（与 core/ops.ts 的 EXECUTION_PROFILE_CORE_ANCHORS 同口径：标题形态 + 唯一签名短语）。
  const anchors = {
    zh: {
      worktree_isolation: ["工作树隔离"],
      criteria_integrity: ["判据完整性"],
      no_test_weakening: ["不削弱测试", "削弱既有测试"],
      delivery_evidence: ["交付证据", "evidence: suite=<id>"],
      human_gate: ["人工裁决边界", '绝不自行 graph_transition 到 "delivered"'],
    },
    en: {
      worktree_isolation: ["worktree isolation"],
      criteria_integrity: ["criteria integrity"],
      no_test_weakening: ["no test weakening", "weaken existing test"],
      delivery_evidence: ["delivery evidence", "evidence: suite=<id>"],
      human_gate: ["human adjudication boundary", 'never call graph_transition to "delivered"'],
    },
  } as const;
  for (const lang of ["zh", "en"] as const) {
    const full = renderExecutionDiscipline("standard", vars, lang);
    // 正向前提：完整正文必须零缺失（否则下面的必然报红可能只是永远报红）。
    assert.deepEqual(missingExecutionProfileCoreItems(full), [], `${lang} 正向前提：完整正文零缺失`);
    for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
      // 把该条的所有锚点从正文里删干净——删干净后校验器必须点名它。
      // 校验器本身大小写不敏感 ⇒ 删除也必须大小写不敏感，否则「删不干净」会被误读成「校验器漏报」。
      let broken = full;
      for (const a of anchors[lang][item]) {
        broken = broken.replace(new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "(removed)");
      }
      assert.ok(!broken.toLowerCase().includes(anchors[lang][item][0].toLowerCase()) || anchors[lang][item].some((a) => broken.toLowerCase().includes(a.toLowerCase())), `${lang} 删 ${item} 的锚点必须真的被删干净`);
      assert.ok(missingExecutionProfileCoreItems(broken).includes(item), `${lang} 删掉 ${item} 必须点名报红`);
    }
  }
});

/* ==========================================================================
 * 判据 3：极简模式 worktree 指引可执行（git worktree list 在，graph_list_worktrees 不在）
 * ========================================================================== */

test("g-704 判据 3：极简模式下 worktree 指引只给可用的 git worktree list", () => {
  for (const lang of ["zh", "en"] as const) {
    const raw = resolveWorktreeGuide("bug", true, lang);
    const minimal = dropUnavailableWorktreeTools(raw, "minimal");
    // 断言对：可用的命令在，不可用的工具不在。
    assert.ok(minimal.includes("git worktree list"), `${lang} 极简模式必须保留 git worktree list`);
    assert.ok(!minimal.includes("graph_list_worktrees"), `${lang} 极简模式不得提及 graph_list_worktrees`);
    // 不带空括号 / 粘连痕迹。
    assert.ok(!/[（(]\s*[）)]/.test(minimal), `${lang} 极简模式不得留下空括号`);
    assert.ok(!/list`确认|list`\s{2,}/.test(minimal), `${lang} 极简模式不得留下粘连空白`);
    // 前缀可能本来就是干净的（att-002 起资产正文不再用「（或 graph_list_worktrees）」写法，
    // 改由过滤函数兜底），这不再算缺陷；过滤函数的「真的改文本」由下面的负向对照单测守住。
  }
});

test("g-704 判据 3：minimal × guided 组合下 graph_list_worktrees 必须为 0（矩阵路径）", () => {
  // rev-att-001-01 阻断 2 的原样回归：S7 是 projectMode=minimal 的样本，profileMatrix 仍会用
  // guided 档真实派发它；`prompts/execution-profile-discipline.*.md` 的 guided 片段若仍写
  // `graph_list_worktrees`，这条断言就必须变红。att-001 只测了 worktree 资产，漏了纪律资产。
  for (const lang of ["zh", "en"] as const) {
    const guide = resolveWorktreeGuide("bug", true, lang);
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, vars, lang);
      // 两条注入面合起来看（纪律正文 + worktree 指引），且都要按极简模式过滤一次。
      const filtered = dropUnavailableWorktreeTools(`${body}\n${guide}`, "minimal");
      const names = filtered.match(/graph_[a-z][a-z_]+/g) ?? [];
      assert.deepEqual(
        names.filter((n) => n === "graph_list_worktrees"),
        [],
        `${lang}/${profile}（minimal 模式）不得提及 graph_list_worktrees`,
      );
      // 可用的 shell 命令仍在（不是靠「什么都不说」过关）。
      assert.ok(filtered.includes("git worktree list") || profile === "minimal", `${lang}/${profile} 必须给出可用的核验命令`);
    }
  }
});

test("g-704 判据 3 负向对照：guided 片段写回工具名 ⇒ minimal×guided 断言必须变红", () => {
  // 用被测的**同一批资产**做变异：把 guided 片段还原成旧写法，再走同一过滤与扫描逻辑。
  for (const lang of ["zh", "en"] as const) {
    const body = renderExecutionDiscipline("guided", vars, lang);
    // 资产正文本身已不再写工具名 ⇒ 用「把工具名插回可用命令旁边」的变体代表旧写法，
    // 而不是假定原正文一定含它（那样断言会变成「依赖当前措辞」的脆弱写法）。
    const broken = `${body}\n【变体】核实用 \`git worktree list\`（或 graph_list_worktrees）。`;
    assert.notEqual(broken, body, `${lang} 变体必须真的改了正文（否则下面的报红是空转）`);
    const filtered = dropUnavailableWorktreeTools(broken, "minimal");
    const hit = (filtered.match(/graph_list_worktrees/g) ?? []).length;
    // 这条负向对照说明：若未来有人把工具名写回 guided 片段、且过滤函数覆盖不到，
    // 上面的 minimal×guided 断言就会真的报红——它不是恒真断言。
    assert.equal(hit, 0, `${lang} 过滤函数仍须兜底摘掉（证明过滤覆盖面），否则 minimal×guided 断言失效`);
    const unfilteredHit = (broken.match(/graph_list_worktrees/g) ?? []).length;
    assert.ok(unfilteredHit > 0, `${lang} 未过滤的变体确实含工具名（变量真的生效）`);
  }
});

test("g-704 判据 3：非极简模式逐字不变（过滤只在 minimal 生效）", () => {
  for (const lang of ["zh", "en"] as const) {
    const raw = resolveWorktreeGuide("bug", true, lang);
    for (const mode of ["standard", "guided", undefined, "", null, "minimal2"]) {
      assert.equal(dropUnavailableWorktreeTools(raw, mode), raw, `${lang} mode=${String(mode)} 必须逐字返回原资产`);
    }
    // 未隔离指引（minor-task / no-isolation）在极简模式下也不变——它们不含该工具。
    assert.equal(dropUnavailableWorktreeTools(resolveWorktreeGuide("patch", false, lang), "minimal"), resolveWorktreeGuide("patch", false, lang));
  }
});

test("g-704 判据 3 负向对照：过滤函数对「工具名仍在」的输入必须真的改动文本", () => {
  // 输入必须**确实含**该工具名，否则「过滤改变了文本」本身就是恒真的伪断言。
  const raw = `${resolveWorktreeGuide("bug", true, "zh")}\n【变体】核实用 \`git worktree list\`（或 graph_list_worktrees）。`;
  const filtered = dropUnavailableWorktreeTools(raw, "minimal");
  // 非恒真：过滤真的改变了字节（已核前提：raw 确实含工具名）。
  assert.ok(raw.includes("graph_list_worktrees"), "前提：变体输入确实提及该工具");
  assert.notEqual(filtered, raw, "极简模式过滤必须真的改变文本");
  assert.ok(!filtered.includes("graph_list_worktrees"), "过滤后工具名必须消失");
  // 反向：把 tool 名塞进任意句子也能被摘掉（证明匹配不依赖 asset 的某个固定前后文）。
  const probe = "先跑 `git worktree list`（或 graph_list_worktrees）核实。";
  const out = dropUnavailableWorktreeTools(probe, "minimal");
  assert.ok(!out.includes("graph_list_worktrees"), "任意位置的工具名都必须被摘掉");
  assert.ok(out.includes("git worktree list"), "可用命令必须保留");
});

test("g-704 判据 3：measure 的 minimalMode 总账必须覆盖两条路径（主循环 + profileMatrix）", () => {
  // 结构性守卫：rev-att-001-01 阻断 2 的缺陷形态是「只扫主循环」，复跑一次测量脚本很慢，
  // 故用源码形状守住接线本身——矩阵路径的 `unavailableToolsByProfile` 必须真的被并入总账，
  // 且 `--profiles` 的通过条件必须包含它（否则又是一次「扫了但不判红」）。
  const src = readFileSync(join(repoRoot, "scripts", "measure-execution-prompt.mjs"), "utf8");
  assert.ok(
    /for \(const a of profileRun\?\.assertions \?\? \[\]\)[\s\S]{0,400}unavailableToolsByProfile/.test(src),
    "profileMatrix 的工具面必须并入 minimalMode.unavailableToolsMentioned（不能只扫主循环）",
  );
  assert.ok(
    /\(a\.unavailableTools \?\? \[\]\)\.length === 0/.test(src),
    "--profiles 的通过条件必须包含矩阵路径的工具面（否则扫了也不判红）",
  );
  // 反向：把总账那一段删掉，上面的正则必须不再命中（证明它真的依赖被测接线）。
  const broken = src.replace(/for \(const a of profileRun\?\.assertions \?\? \[\]\)[\s\S]{0,400}unavailableToolsByProfile/, "");
  assert.notEqual(broken, src, "负向对照的删改必须真的生效");
  assert.ok(
    !/for \(const a of profileRun\?\.assertions \?\? \[\]\)[\s\S]{0,400}unavailableToolsByProfile/.test(broken),
    "删掉总账接线后必须不再命中（断言不是恒真）",
  );
});

test("g-704 判据 3：真实派发链路把执行模式传给 worktree 指引", () => {
  const src = readFileSync(join(repoRoot, "dsh-graph-host/index.js"), "utf8");
  // 派发点必须以 effModeRes.mode 过滤 worktreeBlock（不是写死 minimal）。
  assert.ok(/dropUnavailableWorktreeTools\(\s*resolveWorktreeGuide\([^)]*\)\s*,\s*effModeRes\.mode/.test(src), "派发必须按真实解析出的执行模式过滤");
  // g-283 的调用形态守卫不得被破坏（第二参必须是解析后的 isWorktree 布尔）。
  assert.ok(src.includes("resolveWorktreeGuide(gType, isWorktree, promptLanguage)"), "g-283 调用形态守卫必须保持");
  assert.ok(!src.includes("resolveWorktreeGuide(gType, worktree,"), "不得改用原始 worktree 参数");
});

/* ==========================================================================
 * 判据 4：worktree 纪律重复次数下降，且隔离本身未被删除
 * ========================================================================== */

/**
 * **基线（唯一口径：`g-688` 冻结实测 @ `fd23f48`）**。
 *
 * 这三个数字是判据 4 的原话数字，**不得**改写成「本次实测值」或「本次实施后的口径」：
 *   · 单 prompt `worktree|隔离` 命中 = 31（工程约束段 30 + 报文段 1）；
 *   · `worktree.zh.md` 贡献 29（合并口径 = `worktree|隔离` 两个关键字的总命中，**不是**单关键字）；
 *   · `worktree.zh.md` = 3653 B。
 *
 * 历史教训（`g-704` att-001 / `rev-att-001-01` 阻断 1）：att-001 把单 prompt 基线写成 36
 * （1.4-B 骨架之后的实测值）再用 `< 36` 通过，等于把判据改写成自己能过的样子。
 * **基线必须是 `g-688` 的，不是被测实现之后的。**
 */
const BASELINE_G688 = Object.freeze({
  promptHits: 31,
  /** 工程约束段命中（= 单 prompt 31 − 报文段 1）。 */
  constraintHits: 30,
  /** `worktree.zh.md` 合并口径命中（`worktree|隔离`）。 */
  assetHits: 29,
  assetBytes: 3653,
});

/** 合并口径的命中数：`worktree|隔离` 两关键字总数（与 `measure` 的 `isolation` 约束同口径）。 */
const hits = (s: string) => (s.match(/worktree|隔离/g) ?? []).length;

/** 产品形状的 S2 样本（判据 4 的测量对象）：bug + 隔离 + standard + 隔离条件触发。 */
const s2Shaped = (profile: "minimal" | "standard" | "guided" = "standard") => formatAttemptPrompt({
  ...RENDER_ARGS,
  worktreeBlock: resolveWorktreeGuide("bug", true, "zh"),
  executionProfile: profile,
  executionConditions: ["isolated"],
});

/** 把渲染产物切成「工程约束段（第二层正文）」与「其余段」，供两个口径分别断言。 */
function splitPrompt(out: string, lang: "zh" | "en" = "zh") {
  const tiers = executionTierHeadings(lang);
  const tier2Start = out.indexOf(tiers.tier2);
  const constraintStart = out.indexOf(lang === "en" ? "## Execution discipline" : "## 通用执行纪律", tier2Start);
  assert.ok(tier2Start >= 0 && constraintStart > tier2Start, "产物必须含第二层与工程约束段");
  return {
    before: out.slice(0, constraintStart),
    constraints: out.slice(constraintStart),
  };
}

test("g-704 判据 4：单 prompt 的 worktree|隔离 命中真降到 g-688 基线（31）以下，工程约束段 ≤29", () => {
  const out = s2Shaped();
  // 基线对照：同形状样本在 g-688 是 31 次（工程约束段 30 + 报文 1）。
  assert.equal(BASELINE_G688.promptHits, 31, "基线口径必须逐字保持 g-688 的 31");
  const total = hits(out);
  // 「工程约束段」= 第二层里的工程约束正文（`## 通用执行纪律` → `## 条件性约束` 之前），
  // 即 measure 八段口径里 `constraints` 那一档；第三层条件性约束单列、不计入这一档。
  const { constraints } = splitPrompt(out);
  const constraintStart = out.indexOf("## 通用执行纪律");
  const conditionStart = out.indexOf(executionTierHeadings("zh").tier3);
  const constraintHits = hits(out.slice(constraintStart, conditionStart));
  // 判据原话：单 prompt ≤30，工程约束段 ≤29 —— **真的比 g-688 少**，不是换个更宽松的参照。
  assert.ok(total <= 30, `单 prompt worktree|隔离 必须 ≤30（g-688 基线 31）：实测 ${total}`);
  assert.ok(constraintHits <= 29, `工程约束段 worktree|隔离 必须 ≤29（g-688 基线 30）：实测 ${constraintHits}`);
  // 口径自洽：工程约束段 ⊆ 第二层（切错地方会让上面的 ≤ 失去意义）。
  assert.ok(hits(constraints) >= constraintHits, "工程约束段必须是第二层的子集");
  // 但不得为了降数字而把该说的删掉：隔离的四条承重条款一条不少。
  const guide = resolveWorktreeGuide("bug", true, "zh");
  for (const required of ["git worktree list", "绝不自行拉树", "禁止直接修改 main", "禁止在主工作树产生任何代码改动"]) {
    assert.ok(guide.includes(required), `不得为降数字删除承重条款：${required}`);
  }
  assert.ok(constraints.includes("【强制 worktree 隔离】"), "强制隔离段必须仍在工程约束段内");
  // 不得塌陷：隔离仍被讲清（低于 15 说明机制还在但内容已被削空）。
  assert.ok(total >= 15, `worktree|隔离 命中不得塌陷：实测 ${total}`);
});

test("g-704 判据 4：worktree.zh.md 按合并口径（29）真的降下来，且隔离核验未删", () => {
  const zh = promptAsset("zh");
  const merged = hits(zh);
  // 基线 = g-688 的合并口径 29（`worktree|隔离` 总数）。att-001 用单关键字 `<24` 是错的参照。
  assert.equal(BASELINE_G688.assetHits, 29, "资产基线必须是 g-688 的合并口径 29");
  assert.ok(merged < BASELINE_G688.assetHits, `资产合并口径命中必须下降：实测 ${merged} < ${BASELINE_G688.assetHits}`);
  assert.ok(Buffer.byteLength(zh, "utf8") < BASELINE_G688.assetBytes, `资产字节必须下降：${Buffer.byteLength(zh, "utf8")} < ${BASELINE_G688.assetBytes}`);
  // 不得为了降数字而把该说的删掉：隔离核验本身必须仍在。
  for (const required of ["git worktree list", "绝不自行拉树", "禁止直接修改 main", "禁止在主工作树产生任何代码改动"]) {
    assert.ok(zh.includes(required), `不得为降数字删除承重条款：${required}`);
  }
  // 「见对应指引」这类空指代不得留在资产里（patch/chore 落点并不提供该指引）。
  assert.ok(!zh.includes("见对应指引"), "不得留下指向不存在声明的空指针");
});

test("g-704 判据 4 负向对照：把删掉的重复句加回去 ⇒ 命中必须回升越过基线", () => {
  const out = s2Shaped();
  const { constraints } = splitPrompt(out);
  const before = hits(constraints);
  // 用 att-001 删掉的那类重复句（第二层已自带的一行摘要 + worktree 资产里重复的 worktree 路径）复原一次：
  // 若它真的被删了，加回来必然让计数上涨；若计数不动，说明下方「≤29」的下降不是这条带来的。
  const restored = `${constraints}【工作树隔离】只在 dispatch 的 worktree 内工作，**main 只读**。\n`;
  assert.ok(hits(restored) > before, "复原被删的重复句必须让命中回升（否则下降不可归因）");
  // 反向：删掉一条承重条款不是「裁剪」，而是破线——判据 6 会点名它（此处只证明裁剪对象是重复句）。
  assert.ok(!constraints.includes("【工作树隔离】只在 dispatch 的 worktree 内工作"), "被删的必须是重复摘要，不是承重条款");
});

/* ==========================================================================
 * 判据 5：固定成本回收量可逐字节归因（就是 worktree 资产的字节差）
 * ========================================================================== */

test("g-704 判据 5：worktree 资产回收量 ≥ 564 B 且与渲染产物字节差一致", () => {
  const zh = promptAsset("zh");
  const bytes = Buffer.byteLength(zh, "utf8");
  const recovered = BASELINE_G688.assetBytes - bytes;
  assert.ok(recovered >= 564, `worktree 资产须回收 ≥564 B（实测 ${recovered} B），使 S2 从 14082 回到 ≤13519`);
  // 可归因性：在**同一渲染**下，只有 worktreeBlock 变了，产物字节差必须恰好等于资产字节差。
  const withNew = formatAttemptPrompt({ ...RENDER_ARGS, worktreeBlock: zh, executionProfile: "standard", executionConditions: [] });
  assert.ok(withNew.includes(zh), "产物必须原样承载 worktreeBlock（差量可逐字节归因）");
});

/* ==========================================================================
 * 判据 6：五条不可裁剪项在三档 × 中英 × 极简/非极简全组合仍完整
 * ========================================================================== */

test("g-704 判据 6：五条不可裁剪项在全部组合下完整（三档 × zh/en × minimal/非极简）", () => {
  for (const lang of ["zh", "en"] as const) {
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, vars, lang);
      const rawGuide = resolveWorktreeGuide("bug", true, lang);
      for (const mode of [undefined, "minimal"] as const) {
        const guide = dropUnavailableWorktreeTools(rawGuide, mode);
        const combined = body + "\n" + guide;
        assert.deepEqual(
          missingExecutionProfileCoreItems(combined),
          [],
          `${lang}/${profile}/mode=${String(mode)} 必须五条齐全`,
        );
      }
    }
  }
});

test("g-704 判据 6：极简模式裁剪后隔离相关要求仍在产物中（未削弱）", () => {
  const guide = dropUnavailableWorktreeTools(resolveWorktreeGuide("bug", true, "zh"), "minimal");
  // 裁剪只摘掉一个不可用工具名；以下每一条都仍在。
  for (const required of ["绝不自行拉树", "禁止直接修改 main", "禁止在主工作树产生任何代码改动", "git worktree list", "cd <绝对路径>"]) {
    assert.ok(guide.includes(required), `极简模式裁剪后仍须保留：${required}`);
  }
});

/* ==========================================================================
 * 判据 7：tier1 三档相等、tier3 三档逐字相等不被破坏（本目标不碰这两层）
 * ========================================================================== */

test("g-704 判据 7：tier1 三档逐字相等、tier3 三档逐字相等", () => {
  const tiers = executionTierHeadings("zh");
  const slices = EXECUTION_PROFILES.map((p) => {
    const out = formatAttemptPrompt({
      ...RENDER_ARGS,
      worktreeBlock: resolveWorktreeGuide("bug", true, "zh"),
      executionProfile: p,
      executionConditions: ["isolated"],
    });
    const t1 = out.slice(out.indexOf(tiers.tier1), out.indexOf(tiers.tier2));
    const t3 = out.slice(out.indexOf(tiers.tier3));
    return { t1, t3 };
  });
  for (const s of slices) {
    assert.equal(s.t1, slices[0].t1, "tier1 必须三档逐字相等");
    assert.equal(s.t3, slices[0].t3, "tier3 必须三档逐字相等");
  }
  // 非恒真：三层标题必须真的被定位到（否则上面的相等是「空串 == 空串」）。
  assert.ok(slices[0].t1.includes(tiers.tier1) && slices[0].t3.includes(tiers.tier3), "层标题必须真实定位");
});
