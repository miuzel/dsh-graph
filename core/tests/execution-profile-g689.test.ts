/**
 * g-689 / v1.4.0-B：执行上下文**三层结构**与 **profile 插槽**的专项验证套件。
 *
 * ## 这个套件为什么必须打在「渲染产物」上
 *
 * 目标要求「三层骨架在**真实渲染路径**上生效」，而 `dispatchExecutionAttempt` 是唯一派发收口。
 * 故本套件分两层取证：
 *   · 单元层：`formatAttemptPrompt(...)` 的返回串（它是 dispatch 调用的同一条渲染函数）；
 *   · 结构层：读取 `dist/index.js` 源码，断言 `dispatchExecutionAttempt` 内部**真的**把
 *     `executionProfile` / `executionConditions` 传进了渲染器、并把 profile 回传进派发结果
 *     ——防「渲染器写了但没接线」这类空转实现（g-688 反复栽过的坑）。
 *
 * ## 负向对照（每条都真的依赖被测逻辑）
 *
 * 「五条不可裁剪项」的检查器用**逐条删除**做负向对照：删掉任一条，校验器必须报出对应的那一项。
 * 这不是恒真断言 —— 早期版本用全文关键词做 `includes`，删掉「人工裁决边界」后 `review`
 * 仍能在其它条目里命中，校验器**静默放行**；本套件把那次的漏报固化成回归用例（见下第 4 组）。
 *
 * ## 语言对偶
 *
 * 中英两路都必须有相同的三层边界与同一组档位 —— 英文产物零汉字是既有硬约束。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatAttemptPrompt } from "../../dist/index.js";
import {
  EXECUTION_PROFILES,
  DEFAULT_EXECUTION_PROFILE,
  EXECUTION_PROFILE_CORE_ITEMS,
  normalizeExecutionProfile,
  resolveExecutionProfile,
  renderExecutionDiscipline,
  renderExecutionConditions,
  executionTierHeadings,
  missingExecutionProfileCoreItems,
} from "../ops.ts";

const repoRoot = join(import.meta.dirname, "../..");

/** 一份与真实派发形状一致的渲染入参（用户材料逐字，框架段由渲染器生成）。 */
const RENDER_ARGS = {
  goal: "g-002",
  attempt: "att-001",
  goalRel: ".dsh-graph/versions/v1.4.0/goals/g-002/goal.md",
  attemptBrief: "修复极简模式下 prompt 仍提及已禁用工具的缺陷。",
  taskType: "fix",
  baselineCommit: "2b5670a1b6ef91504d58ac600279860c8803eee6",
  acceptanceItems: ["禁用工具名在极简模式 prompt 中归零"],
  cardsSection: "## 已收集上下文卡片成果\n\n（无）",
  targetContext: "## 目标描述\n派发提示词在极简模式下仍然提到禁用工具。\n\n## 质量判据\n1. 极简模式 prompt 不再出现禁用工具名",
  worktreeBlock: "【强制 worktree 隔离】本次任务必须在独立 worktree 中完成。",
};

const vars = { goal: "g-002", attempt: "att-001" };

/* ==========================================================================
 * 判据 1：三层骨架在真实渲染路径生效，产物中可定位三段边界
 * ========================================================================== */

test("g-689 判据 1：渲染产物含三层边界标题，且顺序为 任务 → 要求 → 条件约束", () => {
  const out = formatAttemptPrompt({ ...RENDER_ARGS, executionProfile: "standard", isWorktree: true });
  const tiers = executionTierHeadings("zh");
  const i1 = out.indexOf(tiers.tier1);
  const i2 = out.indexOf(tiers.tier2);
  const i3 = out.indexOf(tiers.tier3);
  assert.ok(i1 >= 0, `第一层标题应存在：${tiers.tier1}`);
  assert.ok(i2 > i1, `第二层标题应存在且在第一层之后：${tiers.tier2}`);
  assert.ok(i3 > i2, `第三层标题应存在且在第二层之后：${tiers.tier3}`);
  // 第一层必须真的承载 brief（不是空壳标题）
  assert.ok(out.slice(i1, i2).includes("修复极简模式下 prompt 仍提及已禁用工具"), "第一层段内应含 brief 正文");
  // 第二层必须真的承载纪律正文
  assert.ok(out.slice(i2, i3).includes("工作树隔离"), "第二层段内应含纪律正文");
  // 第三层必须有本场景真实触发的条目（独立工作树）
  assert.ok(out.slice(i3).includes("独立工作树"), "第三层段内应含隔离边界条件条目");
});

test("g-689 判据 1：dispatchExecutionAttempt 真的把 profile/条件接进渲染器（结构性守卫，防只写不接）", () => {
  const src = readFileSync(join(repoRoot, "dist/index.js"), "utf8");
  const start = src.indexOf("const dispatchExecutionAttempt = async (");
  assert.ok(start >= 0, "未找到 dispatchExecutionAttempt（结构已变，请同步更新本守卫）");
  const end = src.indexOf("\n  };", start);
  assert.ok(end > start, "未找到 dispatchExecutionAttempt 的结束边界");
  const body = src.slice(start, end);

  // ① 解析 profile 并接给渲染器
  assert.ok(/resolveExecutionProfile\(\{/.test(body), "派发核心必须解析 execution_profile");
  assert.ok(/executionProfile:\s*effProfileRes\.profile/.test(body), "派发核心必须把解析结果传给 formatAttemptPrompt");
  assert.ok(/resolveExecutionConditions\(\{/.test(body), "派发核心必须按真实派发事实计算第三层条件");
  // ② 可观测：派发返回带档位与来源（判据 7 的机读面）
  assert.ok(/execution_profile:\s*effProfileRes\.profile/.test(body), "派发结果必须回传生效档位");
  assert.ok(/execution_profile_source:\s*effProfileRes\.source/.test(body), "派发结果必须回传档位来源");
});

/* ==========================================================================
 * 判据 2：第三层按任务特征触发，非该特征时不出现
 * ========================================================================== */

test("g-689 判据 2：四类场景各自注入对应条件条目，且互不串味", () => {
  const caseOf = (name, extra) => {
    const out = formatAttemptPrompt({ ...RENDER_ARGS, executionProfile: "standard", ...extra });
    return { name, out };
  };
  const cases = [
    caseOf("返工", { isWorktree: true, handoffSection: "## 前序 attempt 已确认 handoff\n\n失败：上一轮 X 未通过。" }),
    caseOf("独立工作树", { isWorktree: true }),
    caseOf("非隔离", { isWorktree: false, worktreeBlock: "【本次未启用 worktree 隔离】…" }),
    caseOf("契约变更", { isWorktree: true, attemptBrief: "修改 core/schema.ts 的对外契约，需保证兼容性。" }),
  ];
  const markers = {
    返工: "**返工**",
    集成: "**集成任务**",
    契约: "**契约变更**",
    并发: "**并发逻辑**",
    隔离: "**独立工作树**",
    共享: "**共享工作区保护**",
  };

  const got = Object.fromEntries(cases.map((c) => [c.name, Object.fromEntries(
    Object.entries(markers).map(([k, m]) => [k, c.out.includes(m)]),
  )]));

  assert.equal(got["返工"].返工, true, "返工场景必须注入返工约束");
  assert.equal(got["返工"].隔离, true, "返工场景同时是独立工作树 ⇒ 隔离边界也在");
  assert.equal(got["独立工作树"].隔离, true, "独立工作树必须注入隔离边界");
  assert.equal(got["独立工作树"].返工, false, "非返工时**不得**出现返工约束");
  assert.equal(got["非隔离"].共享, true, "非隔离执行必须注入共享工作区保护");
  assert.equal(got["非隔离"].隔离, false, "非隔离时**不得**出现隔离边界条目");
  assert.equal(got["契约变更"].契约, true, "契约变更场景必须注入兼容性要求");
  assert.equal(got["契约变更"].集成, false, "非集成任务时**不得**出现集成约束");
});

test("g-689 判据 2：无任何触发特征时第三层整段不出现（不是留个空标题）", () => {
  const empty = renderExecutionConditions([]);
  assert.equal(empty, "", "零触发必须返回空串，调用方据此整段省略");
  const out = formatAttemptPrompt({
    ...RENDER_ARGS, executionProfile: "standard", isWorktree: false,
    worktreeBlock: "", executionConditions: [],
  });
  assert.ok(!out.includes(executionTierHeadings("zh").tier3), "零触发时不得输出第三层标题");
});

test("g-689 判据 2：profile 不得改变第三层——同条件三档的第三层正文逐字相等", () => {
  const conds = ["isolated", "rework"];
  const slices = EXECUTION_PROFILES.map((p) => {
    const out = formatAttemptPrompt({
      ...RENDER_ARGS, executionProfile: p, isWorktree: true, executionConditions: conds,
      handoffSection: "## 前序 attempt 已确认 handoff\n\n失败：X",
    });
    const t3 = executionTierHeadings("zh").tier3;
    return out.slice(out.indexOf(t3));
  });
  for (const s of slices) assert.equal(s, slices[0], "第三层正文必须与 profile 无关（逐字相等）");
  assert.ok(slices[0].includes("**返工**") && slices[0].includes("**独立工作树**"), "第三层确实含两条触发条目");
});

/* ==========================================================================
 * 判据 3：profile 三档在同一 goal 上产出第二层密度不同的 prompt
 * ========================================================================== */

test("g-689 判据 3：三档在同一 goal 上第二层字节严格递增（minimal < standard < guided）", () => {
  const sizes = {};
  for (const p of EXECUTION_PROFILES) {
    const out = formatAttemptPrompt({ ...RENDER_ARGS, executionProfile: p, isWorktree: true });
    const t2 = executionTierHeadings("zh").tier2;
    const t3 = executionTierHeadings("zh").tier3;
    const start = out.indexOf(t2);
    const end = out.indexOf(t3);
    assert.ok(start >= 0 && end > start, `第二层段必须可定位（${p}）`);
    sizes[p] = Buffer.byteLength(out.slice(start, end), "utf8");
  }
  assert.ok(sizes.minimal < sizes.standard, `minimal(${sizes.minimal}) 必须小于 standard(${sizes.standard})`);
  assert.ok(sizes.standard < sizes.guided, `standard(${sizes.standard}) 必须小于 guided(${sizes.guided})`);
  // 差值必须**实质性**（不是几个字的占位差异）：minimal 相对 standard 至少省 20%。
  const saved = (sizes.standard - sizes.minimal) / sizes.standard;
  assert.ok(saved >= 0.2, `minimal 相对 standard 应至少省 20% 第二层字节，实测 ${(saved * 100).toFixed(1)}%`);
});

test("g-689 判据 3：三档在真实渲染路径均生效（不是只有一条路径认 en/zh）", () => {
  for (const p of EXECUTION_PROFILES) {
    for (const lang of ["zh", "en"]) {
      const out = formatAttemptPrompt({ ...RENDER_ARGS, executionProfile: p, isWorktree: true, promptLanguage: lang });
      const tiers = executionTierHeadings(lang);
      assert.ok(out.includes(tiers.tier2), `${p}/${lang} 必须含第二层标题`);
      assert.ok(out.includes(tiers.tier1), `${p}/${lang} 必须含第一层标题`);
    }
  }
});

/* ==========================================================================
 * 判据 4：五条不可裁剪项在 minimal 档下仍完整存在（含负向对照）
 * ========================================================================== */

test("g-689 判据 4：minimal 档的五条不可裁剪项逐条齐全（中英两路）", () => {
  for (const lang of ["zh", "en"]) {
    const body = renderExecutionDiscipline("minimal", vars, lang);
    assert.deepEqual(missingExecutionProfileCoreItems(body), [], `minimal/${lang} 必须五条齐全`);
    // 逐条给一个正例：确实写出了那条的含义，而不是借别处的词。
    for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
      assert.ok(!missingExecutionProfileCoreItems(body).includes(item), `${item} 应在 minimal/${lang} 存在`);
    }
  }
});

test("g-689 判据 4 负向对照：删掉任一条 ⇒ 校验器必须报出对应项（逐条独立）", () => {
  const body = renderExecutionDiscipline("minimal", vars, "zh");
  const patterns = {
    worktree_isolation: /工作树隔离/,
    criteria_integrity: /判据完整性/,
    no_test_weakening: /不削弱测试/,
    delivery_evidence: /交付证据/,
    human_gate: /人工裁决边界/,
  };
  for (const [item, re] of Object.entries(patterns)) {
    const broken = body.split("\n").filter((line) => !re.test(line)).join("\n");
    assert.notEqual(broken, body, `${item} 的删除必须真的改变正文（否则对照空转）`);
    const missing = missingExecutionProfileCoreItems(broken);
    assert.ok(missing.includes(item), `删掉 ${item} 后必须报出该项，实际：${JSON.stringify(missing)}`);
  }
  // 全删 ⇒ 五项全报
  const allBroken = body.split("\n").filter((line) => !/工作树隔离|判据完整性|不削弱测试|交付证据|人工裁决边界/.test(line)).join("\n");
  assert.deepEqual([...missingExecutionProfileCoreItems(allBroken)].sort(), [...EXECUTION_PROFILE_CORE_ITEMS].sort());
});

test("g-689 判据 4 回归：裸关键词口径的漏报不得复现（历史缺陷固化）", () => {
  // 早期实现用 ["review","delivered"] 判 human gate：删掉「人工裁决边界」整条后，
  // `review` 仍能在「状态流转」条目里命中 ⇒ 校验器放行。现在按条目标题判定，必须判红。
  const body = renderExecutionDiscipline("minimal", vars, "zh");
  const withoutGate = body.split("\n").filter((line) => !/人工裁决边界/.test(line)).join("\n");
  assert.ok(withoutGate.includes("review"), "对照前提：删掉 gate 条目后正文里仍有 review 字样");
  assert.ok(
    missingExecutionProfileCoreItems(withoutGate).includes("human_gate"),
    "仅凭 review 字样不得判 human gate 存在（裸关键词口径必须已被替换）",
  );
});

/* ==========================================================================
 * 判据 5：不引入新的不安全默认
 * ========================================================================== */

test("g-689 判据 5：minimal 档不得跳过隔离，profile 也不得改变隔离判定", () => {
  // ① 渲染层：任何档位都在第二层正文里写明隔离与 main 只读
  for (const p of EXECUTION_PROFILES) {
    const body = renderExecutionDiscipline(p, vars, "zh");
    assert.ok(/工作树隔离/.test(body), `${p} 必须保留工作树隔离条目`);
    assert.ok(/main/.test(body), `${p} 必须保留 main 只读约束`);
  }
  // ② 派发层：profile 解析不读 worktree / 隔离开关 —— 它只决定密度
  const src = readFileSync(join(repoRoot, "dist/index.js"), "utf8");
  const call = src.match(/const effProfileRes = resolveExecutionProfile\(\{([\s\S]{0,400}?)\}\);/);
  assert.ok(call, "未找到 resolveExecutionProfile 调用点");
  for (const forbidden of ["worktree", "isolate", "cleanliness", "baseline"]) {
    assert.ok(!call[1].includes(forbidden), `profile 解析不得读取 ${forbidden}（否则会改变隔离/写盘边界）`);
  }
  // ③ 隔离判定仍由原函数独立决定（结构守卫：调用点仍在 profileres 之外）
  assert.ok(/const isolationDecision = resolveWorktreeIsolationDecision\(gType, worktree, cleanliness\)/.test(src),
    "隔离判定必须仍由 resolveWorktreeIsolationDecision 决定，不随 profile 变化");
});

test("g-689 判据 5：非法档位一律拒绝，不静默降级成某个不安全默认", () => {
  assert.equal(normalizeExecutionProfile("strict"), null, "第四档 strict 必须被拒绝（负责人明确不加）");
  assert.equal(normalizeExecutionProfile(""), null);
  assert.equal(normalizeExecutionProfile(true), null);
  assert.throws(() => resolveExecutionProfile({ override: "strict" }), /execution_profile 只允许/,
    "委派级非法值必须抛错（零副作用、不兜底）");
  // 项目级/全局非法：如实标 malformed，并回落到默认档（不假装成用户想要的那一档）
  const r = resolveExecutionProfile({ project: "strict" });
  assert.equal(r.source, "malformed");
  assert.equal(r.profile, DEFAULT_EXECUTION_PROFILE);
});

/* ==========================================================================
 * 判据 7：运维可观测
 * ========================================================================== */

test("g-689 判据 7：派发返回与工具白名单都回传生效档位与来源", () => {
  const src = readFileSync(join(repoRoot, "dist/index.js"), "utf8");
  // 工具层是白名单构造：不显式登记，主管就看不到
  const toolBlock = src.slice(src.indexOf("const result = {\n          attempt: execRes.attempt"), 
    src.indexOf("const result = {\n          attempt: execRes.attempt") + 3000);
  assert.ok(toolBlock.includes("execution_profile: execRes.execution_profile"), "工具层白名单必须登记 execution_profile");
  assert.ok(toolBlock.includes("execution_profile_source: execRes.execution_profile_source"), "工具层白名单必须登记来源");
  // 解析结果的 source 闭集
  for (const source of ["override", "project", "global", "default", "malformed"]) {
    const override = source === "override" ? "minimal" : undefined;
    const project = source === "project" ? "guided" : undefined;
    const global = source === "global" ? "minimal" : undefined;
    const malformed = source === "malformed" ? "strict" : undefined;
    const got = resolveExecutionProfile({
      override, project, global, ...(malformed ? { project: malformed } : {}),
    });
    assert.equal(got.source, source, `优先级解析的 source 应为 ${source}`);
  }
});

/* ==========================================================================
 * 判据 8：文档同步且不含目标编号
 * ========================================================================== */

test("g-689 判据 8：AGENTS.md 与 supervisor-guide 说明三层结构与 profile 切换", () => {
  const agents = readFileSync(join(repoRoot, "AGENTS.md"), "utf8");
  for (const phrase of ["三层结构", "execution_profile", "## 当前任务", "EXECUTION_PROFILES"]) {
    assert.ok(agents.includes(phrase), `AGENTS.md 应说明：${phrase}`);
  }
  for (const lang of ["zh", "en"]) {
    const guide = readFileSync(join(repoRoot, "prompts", `supervisor-guide.${lang}.md`), "utf8");
    assert.ok(/execution_profile=/.test(guide), `supervisor-guide.${lang} 应说明切换方式`);
    assert.ok(/minimal/.test(guide) && /guided/.test(guide), `supervisor-guide.${lang} 应说明三档`);
  }
});

test("g-689 判据 8：新增提示词资产不含目标编号，中英结构对偶", () => {
  const assets = ["execution-profile-discipline", "execution-conditional", "execution-tier-headings"];
  for (const name of assets) {
    const zh = readFileSync(join(repoRoot, "prompts", `${name}.zh.md`), "utf8");
    const en = readFileSync(join(repoRoot, "prompts", `${name}.en.md`), "utf8");
    assert.doesNotMatch(zh, /\bg-\d+\b/, `${name}.zh.md 不得含目标编号`);
    assert.doesNotMatch(en, /\bg-\d+\b/, `${name}.en.md 不得含目标编号`);
    assert.equal(zh.split("\n").length, en.split("\n").length, `${name} 中英行数必须相等`);
    assert.equal(
      (zh.match(/^#{1,6} /gm) ?? []).length,
      (en.match(/^#{1,6} /gm) ?? []).length,
      `${name} 中英标题数必须相等`,
    );
    // 英文资产零汉字（英文派发路径既有硬约束）
    assert.doesNotMatch(en, /[\u3400-\u9fff]/, `${name}.en.md 不得含汉字`);
  }
});
