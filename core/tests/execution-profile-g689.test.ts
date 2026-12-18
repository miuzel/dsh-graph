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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { apply, formatAttemptPrompt } from "../../dist/index.js";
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
  init,
  createGoal,
  setCriteria,
  moveGoal,
  readExecutorModel,
  writeProjectConfig,
} from "../ops.ts";
import { handlerFor, ownerConnectionStub, createRegisterStub, OWNER_HEADER } from "./_http-auth-harness.ts";

/**
 * 真实宿主装配夹具：`apply(ctx)` 注册全部工具与 REST 路由，`callTool` 走真实工具入口。
 * 与 g435 / g342 同款（读 `dist/index.js`，运行前需 `bash scripts/build.sh`）。
 */
function hostHarness(root: string) {
  const registered: any[] = [];
  const stub = createRegisterStub();
  const ctx: any = {
    get: (name: string) =>
      name === "webServer" ? stub.webServer
        : name === "connection" ? ownerConnectionStub()
        : name === "sandboxPolicy" ? { workspaceRoot: root }
        : undefined,
    effect: (fn: () => unknown) => fn(),
    webServer: stub.webServer,
    tools: { register: (d: any) => { registered.push(d); return () => {}; }, get: () => ({}) },
  };
  apply(ctx, { root });
  const byName = new Map(registered.map((d: any) => [d.name, d]));
  // g-702 返工：写工具要求当前主管会话；夹具登记并注入真实主管会话身份。
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: g689-sup\n", "utf8");
  const exec = {
    agent: { id: "g689-sup", session: { id: "g689-sup", header: { cwd: root } } },
    signal: new AbortController().signal,
  };
  const callTool = (name: string, args: Record<string, unknown> = {}) => byName.get(name)!.execute(args, exec);
  return { byName, routeDefs: stub.routes, callTool };
}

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

/* ==========================================================================
 * 返工 A 组：**配置切换通道**的端到端存在性
 *
 * 复核阻断的共性不是「某个函数写错了」，而是「接口存在、实现没接上」——
 * `graph_update_settings` 返回 ok 却不落盘、settings schema 不声明字段、
 * REST 接收了却不透传。这类缺陷**不会**让任何渲染层单测变红（渲染层始终收到
 * 一个合法档位），只有「写入 → 读回」的端到端往返能抓到。
 *
 * 故本组每条都用**真实入口**取证：
 *   · ①  真正调用 `graph_update_settings` 工具 → 读回 project.yaml + readExecutorModel；
 *   · ②  真正调用宿主 apply() → 读回 `Config` 的字段声明（新宿主设置表单来源）；
 *   · ③  真正走 REST handler（含鉴权门禁）→ 请求带 profile → 响应与生效一致；
 *   · ④  `resolveExecutionProfile` 纯函数：坏配置必须**可见**而非被吞。
 * ========================================================================== */

/** 在仓库外干净根下建一个最小看板（与其它套件同款：避开仓库祖先链里的真实看板）。 */
function cleanRoot() {
  const base = join(realpathSync(tmpdir()), "dsh-graph-clean-sandbox");
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, "g689-channels-"));
  init(root);
  return root;
}

test("g-689 通道①：graph_update_settings 真正落盘 executor.execution_profile 并读回一致", async () => {
  const root = cleanRoot();
  try {
    const { callTool } = hostHarness(root);
    const res = await callTool("graph_update_settings", {
      patch: { executor: { execution_profile: "guided" } },
    });
    assert.notEqual(res?.ok, false, `graph_update_settings 不得返回失败：${JSON.stringify(res)}`);
    // 读回 1：project.yaml 原文里必须真有该键（历史缺陷就在这里被静默丢弃）
    const yaml = readFileSync(join(root, "project.yaml"), "utf8");
    assert.match(yaml, /execution_profile:\s*guided/, "project.yaml 必须真的写入 execution_profile: guided");
    // 读回 2：解析链读到的项目级值必须一致
    assert.equal(readExecutorModel(root).execution_profile, "guided", "读回必须与写入一致");
    // 读回 3：解析器据此给出 source=project
    assert.deepEqual(
      resolveExecutionProfile({ project: readExecutorModel(root).execution_profile }),
      { profile: "guided", source: "project" },
      "落盘的值必须被解析链真正采用",
    );

    // 再改一档（覆盖写），确保不是「只写一次就对」
    await callTool("graph_update_settings", { patch: { executor: { execution_profile: "minimal" } } });
    assert.equal(readExecutorModel(root).execution_profile, "minimal", "覆盖写后读回必须同步");

    // 清空 ⇒ 回到未配置（不写坏值）
    await callTool("graph_update_settings", { patch: { executor: { execution_profile: null } } });
    assert.ok(
      !readExecutorModel(root).execution_profile,
      "清空后读回不得再是某一档（未配置 = 回落默认）",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-689 通道①：非法 profile 经工具入口被拒绝且零副作用（不落坏值）", async () => {
  const root = cleanRoot();
  try {
    const { callTool } = hostHarness(root);
    const before = existsSync(join(root, "project.yaml")) ? readFileSync(join(root, "project.yaml"), "utf8") : "";
    await assert.rejects(
      () => callTool("graph_update_settings", { patch: { executor: { execution_profile: "strict" } } }),
      /execution_profile|校验失败/,
      "第四档 strict 必须被拒绝",
    );
    const after = existsSync(join(root, "project.yaml")) ? readFileSync(join(root, "project.yaml"), "utf8") : "";
    assert.equal(after, before, "拒绝必须零副作用（不落坏值）");
    // 直接调用底层写入口同样拒绝（不依赖工具层的 schema 先挡）
    assert.throws(
      () => writeProjectConfig(root, { executor: { execution_profile: "strict" } }, "human:test"),
      /execution_profile|校验失败/,
      "writeProjectConfig 自身也必须拒绝非法档位",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-689 通道②：全局 executionProfile 在两个设置 schema 中都声明（新宿主表单可见）", () => {
  const src = readFileSync(join(repoRoot, "dsh-graph-host/index.js"), "utf8");
  for (const fn of ["buildGraphSettingsSchema", "buildGraphSettingsConfigSchema"]) {
    const start = src.indexOf(`function ${fn}(z)`);
    assert.ok(start >= 0, `宿主必须导出 ${fn}`);
    const end = src.indexOf("\n}", start);
    const body = src.slice(start, end);
    assert.ok(
      /executionProfile:\s*(live\()?z\.union\(\["", "minimal", "standard", "guided"\]\)\.default\(""\)/.test(body),
      `${fn} 必须声明 executionProfile 三档枚举（缺声明 ⇒ 设置表单里没有该字段）`,
    );
  }
  // 反向对照：两份 schema 的字段集必须一致（只声明一个 = 一半宿主不可用）
  const keysOf = (fn) => {
    const start = src.indexOf(`function ${fn}(z)`);
    const body = src.slice(start, src.indexOf("\n}", start));
    return [...body.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]).sort();
  };
  assert.deepEqual(keysOf("buildGraphSettingsSchema"), keysOf("buildGraphSettingsConfigSchema"),
    "两个 schema 的全局字段集必须一致");
});

test("g-689 通道③：REST start-execution 接收并透传 execution_profile（响应与生效一致）", async () => {
  const root = cleanRoot();
  try {
    // 临时看板自带的假宿主不提供真实子代理服务 ⇒ 派发会在「找不到子代理」处失败；
    // 但 profile 解析发生在**子代理探测之前**（早于任何副作用），故只要请求体被接收，
    // 失败信息与响应体就能反证「档位是否真进了解析链」。这里用**真实目标**把前置条件补全。
    const goal = createGoal(root, { title: "rest profile fixture", actor: "t" });
    setCriteria(root, goal, ["profile 透传生效 ✅已验"], "t");
    moveGoal(root, goal, { to: "standalone", actor: "t" });
    const { routeDefs } = hostHarness(root);
    const handler = handlerFor(routeDefs);
    assert.ok(handler, "start-execution 必须经唯一门禁入口可见");
    const req: any = {
      headers: { [OWNER_HEADER]: "1" },
      method: "POST",
      url: "/api/dsh-graph/start-execution",
      _l: {} as Record<string, (v?: any) => void>,
      on(ev: string, cb: (v?: any) => void) { req._l[ev] = cb; },
    };
    const res: any = { _code: 0, _body: null };
    res.writeHead = (code: number) => { res._code = code; };
    res.end = (s: string) => { res._body = s ? JSON.parse(s) : null; };
    const p = handler(req, res);
    req._l.data?.(JSON.stringify({
      goal,
      execution_profile: "guided",
      worktree: false,
      attempt_brief: "REST profile 透传用例",
    }));
    req._l.end?.();
    await p;
    const body = res._body ?? {};
    // 这条路径的「实际生效」只可能来自请求体（project/global 都没配）：若 REST 未接收，
    // 生效档必然是 default/standard —— 断言 guided 即可区分「透传了」与「只是回显」。
    assert.equal(body.execution_profile, "guided",
      `响应必须回传请求指定的档位（实际生效 guided），收到 ${JSON.stringify(body.execution_profile)} / source=${body.execution_profile_source} / err=${body.error}`);
    assert.equal(body.execution_profile_source, "override",
      "来源必须是 override（证明请求值真的进了解析链，而不是被默认档顶掉)");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // 结构性反向对照：请求侧必须显式解构并传参（只回传不接收 = 本轮阻断的原始形态）
  const src = readFileSync(join(repoRoot, "dsh-graph-host/index.js"), "utf8");
  const ep = src.slice(src.indexOf('path: "/api/dsh-graph/start-execution"'));
  const handlerBody = ep.slice(0, ep.indexOf("g-436"));
  assert.match(handlerBody, /acceptance_items,\s*execution_profile\s*\}\s*=\s*body/,
    "REST 必须从请求体解构 execution_profile");
  assert.match(handlerBody, /mode,\s*(?:\/\/[^\n]*\n\s*)*execution_profile,/,
    "REST 必须把 execution_profile 传给 dispatchExecutionAttempt");
});

test("g-689 通道④：project 非法 + global 合法时必须如实上报 malformed（不吞）", () => {
  const r = resolveExecutionProfile({ project: "strict", global: "minimal" });
  assert.equal(r.source, "malformed", "有任一级被拒 ⇒ source 必须为 malformed（不得报成 global）");
  assert.deepEqual(r.malformed, ["project"], "必须点名被拒的来源");
  assert.equal(r.effective, "global", "必须同时如实说明实际生效档从哪来");
  assert.equal(r.profile, "minimal", "解析行为不变：仍然采用可用的最低级值");
  // 两级都坏
  const both = resolveExecutionProfile({ project: "strict", global: "nope" });
  assert.equal(both.source, "malformed");
  assert.deepEqual(both.malformed, ["project", "global"]);
  assert.equal(both.effective, "default");
  // 阳性对照：全合法时不得误报 malformed
  assert.equal(resolveExecutionProfile({ project: "guided", global: "minimal" }).source, "project");
  assert.equal(resolveExecutionProfile({ global: "minimal" }).source, "global");
  assert.deepEqual(resolveExecutionProfile({}), { profile: DEFAULT_EXECUTION_PROFILE, source: "default" });
});
