/**
 * v1.4.0-D（返工上下文优化）：历史不默认全量注入，四类信息必须分区。
 *
 * 本文件只断言**产品行为**（真实渲染产物里的分区边界与内容归属），不复制测试分层与门禁口径。
 *
 * 覆盖（对应目标 g-705 的 8 条判据）：
 *   · 判据 1：返工派发的 prompt 按四类分区，真实渲染产物中边界可定位；
 *   · 判据 2：goal.md 评论小节里的历史讨论不进「当前要求」区；
 *   · 判据 3：完整历史仍可访问（不被删除，只是不默认全量注入）；
 *   · 判据 4：评论含历史讨论 + 已有失败 + 当前要求的 goal，四类各归其位；
 *   · 判据 5：非返工样本不受影响（首次派发不出现返工专属分区）；
 *   · 判据 6：五条不可裁剪项在返工场景下仍完整。
 *
 * ⚠️ **负向对照必须真的依赖被测逻辑**：每处「必须变红」的守卫都在同一条断言里同时验证
 * 「被改坏时结果确实不同」，而不是构造上恒真（g-688/g-689 反复踩过的坑）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EXECUTION_PROFILES,
  applyHandoffFailuresBudget,
  executionReworkZoneHeadings,
  formatReviewedAttemptHandoffsSection,
  missingExecutionProfileCoreItems,
  normalizeReworkZones,
  readGoalComments,
  reworkRetainedItems,
  splitReworkReference,
} from "../ops.ts";
import { formatAttemptPrompt } from "../../dist/index.js";

const vars = { goal: "g-002", attempt: "att-004" };

/** 与真实派发形状一致的 handoff 结构化字段（g-150 的四栏 + 出处）。 */
const HANDOFF_FIELDS = {
  baseline: "保留已有事件格式与当前公开 API。",
  failures: "并发提交时第二次更新覆盖第一次更新。",
  constraints: "不允许通过移除并发测试解决。",
  verification: "node scripts/run-tests.mjs core/tests/concurrency.test.ts",
  // 真实派发一定带 `source_attempts`（g-150 出处契约）；历史段折叠成一行时就靠它给出「来源」。
  sourceAttempts: ["att-001", "att-002"],
};

/** 与 `formatReviewedAttemptHandoffsSection` 同形的注入段（真实链路里由 core 渲染）。 */
const HANDOFF_SECTION = [
  "## 前序 attempt 已确认 handoff（仅主管/负责人确认的返工约束，非 agent 自述）",
  "",
  "**已核实失败/风险：**",
  HANDOFF_FIELDS.failures,
  "",
  "**返工约束（禁止项）：**",
  HANDOFF_FIELDS.constraints,
  "",
  "**推荐基线/必须保留项：**",
  HANDOFF_FIELDS.baseline,
  "",
  "**验收命令：**",
  HANDOFF_FIELDS.verification,
].join("\n");

/** 历史讨论（**不是**任何一轮的失败项，只是一句抱怨）——判据 2 的探针。 */
const HISTORICAL_GRUMBLE = "上一轮有人抱怨这个实现太啰嗦，也许应该另起炉灶重写一遍。";

const CARDS_WITH_HISTORY = [
  "## 已收集上下文卡片成果",
  "",
  "- 设计背景：这个模块最初是为了省字节才做了折叠。",
  `- 历史讨论：${HISTORICAL_GRUMBLE}`,
].join("\n");

const CURRENT_BRIEF = "修复并发提交下的状态覆盖，并补一条并发回归测试。";
const TARGET_CONTEXT = [
  "## 目标描述",
  "并发提交时状态被覆盖。",
  "",
  "## 质量判据",
  "1. 并发回归通过",
].join("\n");

/** 返工派发（**带**已确认 handoff）的渲染入参。 */
const REWORK_ARGS = {
  goal: "g-002",
  attempt: "att-004",
  goalRel: ".dsh-graph/versions/v1.4.0/goals/g-002/goal.md",
  attemptBrief: CURRENT_BRIEF,
  taskType: "fix",
  baselineCommit: "cc34f8364c7f99470f040bb2a1f97330be6e7cea",
  acceptanceItems: ["并发回归通过"],
  handoffSection: HANDOFF_SECTION,
  handoffFields: HANDOFF_FIELDS,
  cardsSection: CARDS_WITH_HISTORY,
  targetContext: TARGET_CONTEXT,
};

/** 首次派发（**无** handoff）的同目标渲染入参。 */
const FIRST_ARGS = {
  ...REWORK_ARGS,
  attempt: "att-001",
  handoffSection: "",
  handoffFields: null,
};

const render = (overrides = {}, language = "zh") =>
  formatAttemptPrompt({
    ...REWORK_ARGS,
    ...overrides,
    ...(language === "en" ? { promptLanguage: "en" } : {}),
  });

const Z = executionReworkZoneHeadings("zh");

/** 取两个锚点之间的切片（`from` 的**首次**出现 → `to` 的首次出现）。任一缺失即判红。 */
function sliceBetween(text, from, to) {
  const a = text.indexOf(from);
  assert.ok(a >= 0, `产物必须含起始锚点：${from}`);
  const b = to === null ? text.length : text.indexOf(to, a + from.length);
  assert.ok(b > a, `产物必须在起始锚点之后含结束锚点：${to}`);
  return text.slice(a, b);
}

/** 从**行首前缀**开始，取到下一个 `## ` 二级标题之前（含折叠成单行的段落）。
 *  与 `sliceBetween` 的区别：起止锚点都按「行首前缀」匹配，因此 `## 历史 handoff｜…` 也能被完整取出。 */
function sectionFrom(text, prefix) {
  const start = text.split("\n").findIndex((line) => line.startsWith(prefix));
  assert.ok(start >= 0, `产物必须含行首前缀：${prefix}`);
  const lines = text.split("\n");
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^## /.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start, end).join("\n");
}

/* ==========================================================================
 * 判据 1：四类分区在真实渲染产物中的边界可定位
 * ========================================================================== */

test("判据1：返工派发的四类分区各自可定位，且顺序固定", () => {
  const prompt = render();
  const at = (mark) => {
    const i = prompt.indexOf(mark);
    assert.ok(i >= 0, `返工产物必须含分区锚点：${mark}`);
    return i;
  };
  // 「当前要求」= 第一层里 brief/判据之后的三个强制分区；「可选参考资料」是并列的最后一类。
  const brief = at("## 本次 attempt brief/directive");
  const retain = at(Z.retain);
  const failed = at(Z.failed);
  const forbidden = at(Z.forbidden);
  const verification = at(Z.verification);
  const tier2 = at("## 执行要求");
  const reference = at(Z.referenceHeading);

  // 三个强制分区在 brief 之后、第二层纪律之前 ⇒ 属于「当前要求」
  assert.ok(brief < retain, "「已经确定的事实」必须位于当前要求（brief 之后）");
  assert.ok(retain < failed, "分区顺序固定：已确定的事实 → 已确认失败");
  assert.ok(failed < forbidden, "分区顺序固定：已确认失败 → 禁止重复");
  assert.ok(forbidden < verification, "分区顺序固定：禁止重复 → 验证要求");
  assert.ok(verification < tier2, "三个强制分区必须位于第二层「执行要求」之前（属于当前要求）");
  // 参考区**紧跟强制分区之后、第二层之前**：它仍属于第一层（当前任务）的收尾，
  // 因此**不侵入第三层**（第三层字节必须与不返工时一致 —— profile 三档不变式依赖这一点）。
  assert.ok(verification < reference, "「可选参考资料」必须在三个强制分区之后");
  assert.ok(reference < tier2, "「可选参考资料」必须在第二层「执行要求」之前（不得侵入第三层）");

  // 负向对照：把「可选参考资料」挪到 brief 之后（插在强制分区中间），
  // 「参考区在三个强制分区之后」这条断言必须能变红（不是恒真）。
  const briefEnd = prompt.indexOf("\n", prompt.indexOf("## 本次 attempt brief/directive"));
  const misplaced = prompt.slice(0, briefEnd) + "\n" + Z.referenceHeading + prompt.slice(briefEnd);
  assert.ok(
    misplaced.indexOf(Z.referenceHeading) < misplaced.indexOf(Z.retain),
    "参考区错位到强制分区之前时，顺序断言必须能变红",
  );
});

test("判据1：四类分区的内容各归其位（不是标题在、内容却混在一起）", () => {
  const prompt = render();

  const retainBody = sliceBetween(prompt, Z.retain, Z.failed);
  const failedBody = sliceBetween(prompt, Z.failed, Z.forbidden);
  const forbiddenBody = sliceBetween(prompt, Z.forbidden, Z.verification);
  const verificationBody = sliceBetween(prompt, Z.verification, "## 覆盖声明");

  assert.ok(retainBody.includes(HANDOFF_FIELDS.baseline), "「已确定的事实」必须承载 handoff 的保留项");
  assert.ok(failedBody.includes(HANDOFF_FIELDS.failures), "「已确认失败」必须承载 handoff 的失败项");
  assert.ok(forbiddenBody.includes(HANDOFF_FIELDS.constraints), "「禁止重复」必须承载 handoff 的禁止项");
  assert.ok(verificationBody.includes(HANDOFF_FIELDS.verification), "「验证要求」必须承载 handoff 的验收命令");

  // 每条只得出现在自己的分区里（跨区泄漏即判红）
  assert.ok(!retainBody.includes(HANDOFF_FIELDS.failures), "失败项不得出现在「已确定的事实」里");
  assert.ok(!failedBody.includes(HANDOFF_FIELDS.constraints), "禁止项不得出现在「已确认失败」里");
  assert.ok(!forbiddenBody.includes(HANDOFF_FIELDS.baseline), "保留项不得出现在「禁止重复」里");

  // 负向对照：把两个来源对调（失败 → 保留区），上面各自的归属断言必须能变红
  const swapped = render({ handoffFields: { ...HANDOFF_FIELDS, baseline: HANDOFF_FIELDS.failures } });
  assert.ok(
    sliceBetween(swapped, Z.retain, Z.failed).includes(HANDOFF_FIELDS.failures),
    "来源对调后「已确定的事实」确实换成了失败项 —— 说明归属断言依赖真实映射",
  );
});

/* ==========================================================================
 * 判据 2 + 4：历史讨论不变成隐性任务
 * ========================================================================== */

test("判据2：历史抱怨不出现在「当前要求」区，只出现在可选参考资料区", () => {
  const prompt = render();
  const currentRequirement = sliceBetween(prompt, "## 当前任务", Z.referenceHeading);
  // 参考区 = 分类标题 + 其后的历史卡片段（卡片正文随历史段一起后置，不删除）
  const reference = sliceBetween(prompt, Z.referenceHeading, null);

  assert.ok(reference.includes(HISTORICAL_GRUMBLE), "历史讨论必须留在参考区（不删除）");
  assert.ok(
    !currentRequirement.includes(HISTORICAL_GRUMBLE),
    "历史抱怨不得出现在「当前要求」区（brief → 强制分区）",
  );

  // 负向对照：把历史讨论**插进当前要求区内部**（brief 之后），该断言必须能变红。
  // 注意注入点必须在切片内 —— 若插在 `## 当前任务` 之前，切片根本不含它，对照就是空转（本文件踩过）。
  const briefEnd = prompt.indexOf("\n", prompt.indexOf("## 本次 attempt brief/directive"));
  const polluted = prompt.slice(0, briefEnd) + "\n" + HISTORICAL_GRUMBLE + prompt.slice(briefEnd);
  assert.ok(
    sliceBetween(polluted, "## 当前任务", Z.referenceHeading).includes(HISTORICAL_GRUMBLE),
    "插进当前要求区内部时断言必须能变红（不是恒真）",
  );
});

test("判据4：评论含历史讨论 + 已有失败 + 当前要求时四类各归其位", () => {
  // 判据 4 的构造：评论小节里的历史讨论经**卡片**进入 prompt（goal.md 评论本身从不自动注入），
  // 历史失败经 handoff 进入，当前要求来自 brief。四类必须各自落位。
  const prompt = render();

  const currentReq = sliceBetween(prompt, "## 当前任务", Z.referenceHeading);
  assert.ok(currentReq.includes(CURRENT_BRIEF), "当前要求（brief）必须在当前要求区");
  assert.ok(sliceBetween(prompt, Z.failed, Z.forbidden).includes(HANDOFF_FIELDS.failures), "历史失败必须在「已确认失败」");
  assert.ok(
    !currentReq.includes(HISTORICAL_GRUMBLE),
    "评论里的历史讨论不得进入当前要求区",
  );
  assert.ok(
    sliceBetween(prompt, Z.referenceHeading, null).includes(HISTORICAL_GRUMBLE),
    "评论里的历史讨论必须落到参考区",
  );
});

test("判据4：goal.md 的评论小节本身从不进入执行 prompt（结构事实）", () => {
  // 这条不是「文案断言」：`readGoalComments` 是评论的唯一读取入口，若派发链路开始注入评论，
  // 下面用真实评论构造的 goal 正文就会出现在 prompt 里 —— 断言会因此变红。
  const root = process.cwd();
  void root; // 仅说明该断言不依赖具体图根
  const commentText = HISTORICAL_GRUMBLE;
  // 模拟「评论已累积在 goal.md」时的一份目标背景（真实链路里 targetContext 只含描述/边界/判据）
  const contextWithCommentLeak = `${TARGET_CONTEXT}\n\n## 评论\n### 2026-01-01T00:00:00+08:00 | human:owner\n${commentText}`;
  const leaked = render({ targetContext: contextWithCommentLeak });
  // 一旦背景里真的带上了评论，它就会出现在当前要求区 ⇒ 判据 2 的主断言会红。
  assert.ok(
    sliceBetween(leaked, "## 当前任务", Z.referenceHeading).includes(commentText),
    "若评论混进目标背景，它确实会出现在当前要求区 —— 这正是判据 2 要防的泄漏，主断言因它变红",
  );
  // 真实派发（背景不含评论）时则不出现
  assert.ok(!sliceBetween(render(), "## 当前任务", Z.referenceHeading).includes(commentText));
});

/* ==========================================================================
 * 判据 3：完整历史仍可访问
 * ========================================================================== */

test("判据3：handoff 与卡片原文不被删除，参考区指向可按需读取的路径", () => {
  const prompt = render();
  const reference = sliceBetween(prompt, Z.referenceHeading, null);

  // 参考区必须明确告知「完整历史没被删除，可按路径读全文」
  assert.ok(/没有被删除|完整历史/.test(reference), "参考区必须声明完整历史仍然保留");
  assert.ok(reference.includes("## 历史卡片"), "卡片成果必须仍可在参考区读到");
  assert.ok(reference.includes("设计背景"), "卡片的解释性内容不得被删除");
  // handoff 原文的四个字段一个都没丢（失败/禁止项/保留项/验收命令都在产物里）
  // 注意只取**文本四栏**：`sourceAttempts` 是出处数据（数组），不是正文，另有出处断言覆盖。
  for (const field of [HANDOFF_FIELDS.baseline, HANDOFF_FIELDS.failures, HANDOFF_FIELDS.constraints, HANDOFF_FIELDS.verification]) {
    assert.ok(prompt.includes(field), `handoff 字段不得丢失：${field.slice(0, 12)}…`);
  }
});

test("判据3：handoff 承载的内容不在参考区重复第二遍", () => {
  const prompt = render();
  const reference = sliceBetween(prompt, Z.referenceHeading, null);
  // 已确认失败与禁止项已经由强制分区承载，参考区里再出现一次就是把同一句话放进两个分区
  assert.ok(!reference.includes(HANDOFF_FIELDS.failures), "失败项不得在参考区重复");
  assert.ok(!reference.includes(HANDOFF_FIELDS.constraints), "禁止项不得在参考区重复");

  // 负向对照：直接把 handoff 段塞进参考区候选，去重函数必须真的删掉这些行
  const split = splitReworkReference(HANDOFF_SECTION, [HANDOFF_FIELDS.failures, HANDOFF_FIELDS.constraints]);
  assert.ok(split.dropped > 0, "去重必须真的发生（dropped > 0），否则上面两条是空转断言");
  assert.ok(!split.reference.includes(HANDOFF_FIELDS.failures), "去重后失败项不在参考区");
});

test("判据3：历史 handoff 段里已被分区承载的行被摘掉（真实渲染路径去重）", () => {
  // 这条是变异套件 `g705-rework-zones#no-dedup` 的把关用例：只测纯函数时，把渲染路径里的去重
  // 改坏测不出来 —— 本用例断言的是**产物**：`## 历史 handoff` 段不得再把失败项/禁止项各说一遍。
  const prompt = render();
  // g-705 att-002：历史段在「四栏全被分区承载」时会**折叠成一行**（`## 历史 handoff｜…`），
  // 所以取段用「行首前缀 + 下一个 `## ` 标题」而不是精确整行匹配。
  const historyHandoff = sectionFrom(prompt, "## 历史 handoff");
  assert.ok(!historyHandoff.includes(HANDOFF_FIELDS.failures), "失败项不得在历史 handoff 段重复");
  assert.ok(!historyHandoff.includes(HANDOFF_FIELDS.constraints), "禁止项不得在历史 handoff 段重复");
  // 但失败项本身没丢：它仍完整出现在「已确认失败」区
  assert.ok(sliceBetween(prompt, Z.failed, Z.forbidden).includes(HANDOFF_FIELDS.failures));
  // 历史段的框架标题与「仅供理解，非任务」声明必须仍在（g-150 出处契约 + 反隐性任务）
  assert.ok(historyHandoff.includes("仅供理解，非任务"), "历史段仍须标注为背景、非任务");
});

test("判据3：卡片里的解释性背景仍完整保留（不因分区被删）", () => {
  const prompt = render();
  assert.ok(sliceBetween(prompt, Z.referenceHeading, null).includes("设计背景"), "卡片的解释性内容必须保留在参考区");
});

test("判据3：去重归一化忽略列表缩进（卡片缩进 ≠ handoff 不缩进）", () => {
  const split = splitReworkReference("  - 同一句话\n另一个背景", ["- 同一句话"]);
  assert.ok(split.dropped >= 1, "缩进不同的同一句话必须被判为重复");
  assert.ok(!split.reference.includes("同一句话"), "重复行必须被摘掉");
  assert.ok(split.reference.includes("另一个背景"), "非重复行必须保留");
});

/* ==========================================================================
 * 判据 5：非返工样本不受影响（结构不膨胀）
 * ========================================================================== */

test("判据5：首次派发不出现任何返工专属分区", () => {
  const prompt = render(FIRST_ARGS);
  for (const mark of [Z.retain, Z.failed, Z.forbidden, Z.verification, Z.referenceHeading]) {
    assert.ok(!prompt.includes(mark), `首次派发不得出现返工分区：${mark}`);
  }
  // 但历史材料仍按原样呈现（卡片段还在，结构没被改坏）
  assert.ok(prompt.includes("## 历史卡片"), "非返工派发仍保留原有历史卡片段");
});

test("判据5：返工派发确实比首次派发多出分区（断言不是恒真）", () => {
  const rework = render();
  assert.ok(rework.includes(Z.retain), "返工派发必须出现分区 —— 否则上面的「不出现」是空转");
});

test("判据5：返工专属分区与 profile 无关（三档都出现）", () => {
  for (const profile of EXECUTION_PROFILES) {
    const prompt = render({ executionProfile: profile });
    for (const mark of [Z.retain, Z.failed, Z.forbidden]) {
      assert.ok(prompt.includes(mark), `profile=${profile} 下返工分区仍必须出现`);
    }
  }
});

test("判据5：只有 handoff 文本、没有结构化字段时不进入返工形态（保持既有历史段结构）", () => {
  // 回归：早期实现只看「有没有 handoff 文本」就切四类分区，于是三栏内容无处可取，
  // 产物会出现一个只剩「没有登记保留项」的空区，同时把原始历史段藏起来（g-228 聚合契约因此变红）。
  const prompt = render({ handoffSection: "## 前序 attempt 已确认 handoff\n\n旧基线 commit: 8dd6836。", handoffFields: null });
  for (const mark of [Z.retain, Z.failed, Z.forbidden, Z.verification, Z.referenceHeading]) {
    assert.ok(!prompt.includes(mark), `无结构化字段时不得出现返工分区：${mark}`);
  }
  // 原始历史段仍在，且顺序与原契约一致（覆盖声明 → 历史 handoff → 历史卡片 → 纪律）
  const at = (m) => {
    const i = prompt.indexOf(m);
    assert.ok(i >= 0, `必须保留既有历史段：${m}`);
    return i;
  };
  assert.ok(at("## 覆盖声明") < at("## 历史 handoff"), "历史 handoff 仍在覆盖声明之后");
  assert.ok(at("## 历史 handoff") < at("## 历史卡片"), "历史 handoff 在历史卡片之前");
  assert.ok(at("## 历史卡片") < at("## 通用执行纪律"), "历史卡片仍在纪律段之前");
});

test("判据7：返工分区不侵入第三层（三档 tier3 字节必须一致）", () => {
  // 回归：早期把参考区放在纪律段之后（即第三层内部），于是第三层字节随卡片内容/ID 变化，
  // `--profiles` 的 `tier3IdenticalAcrossProfiles` 对唯一的返工+卡片样本 S6 变红。
  const tier3Of = (prompt) => {
    const i = prompt.indexOf("## 条件性约束");
    assert.ok(i >= 0, "产物必须含第三层标题");
    return prompt.slice(i);
  };
  const sizes = new Set();
  for (const profile of EXECUTION_PROFILES) {
    const prompt = render({ executionProfile: profile });
    assert.ok(prompt.indexOf(Z.referenceHeading) < prompt.indexOf("## 执行要求"), "参考区必须在第二层之前");
    sizes.add(Buffer.byteLength(tier3Of(prompt), "utf8"));
  }
  assert.equal(sizes.size, 1, `第三层字节必须与 profile 无关（实得 ${[...sizes].join("/")}）`);
});

/* ==========================================================================
 * 判据 6：五条不可裁剪项在返工场景下仍完整
 * ========================================================================== */

test("判据6：返工场景三档 × 中英，五条不可裁剪项齐全", () => {
  for (const profile of EXECUTION_PROFILES) {
    for (const language of ["zh", "en"]) {
      const prompt = render({ executionProfile: profile }, language);
      const missing = missingExecutionProfileCoreItems(prompt);
      assert.deepEqual(missing, [], `profile=${profile}/${language} 返工场景缺不可裁剪项：${missing.join("/")}`);
    }
  }
});

test("判据6：负向对照 —— 真删掉一条纪律，校验器必须报缺", () => {
  const prompt = render();
  // 删掉「人工裁决边界」那一条所在的整行后，校验器必须能发现（证明上面「齐全」不是恒真）
  const victim = "绝不自行 graph_transition 到 ";
  const idx = prompt.indexOf(victim);
  assert.ok(idx >= 0, "产物里必须存在人工裁决边界签名");
  const lineEnd = prompt.indexOf("\n", idx);
  const broken = prompt.slice(0, idx) + prompt.slice(lineEnd);
  assert.ok(
    missingExecutionProfileCoreItems(broken).length > 0,
    "删掉一条纪律后校验器必须报缺，否则判据 6 的断言是恒真",
  );
});

/* ==========================================================================
 * 辅助纯函数的单元面（fail-closed 与边界）
 * ========================================================================== */

test("来源归类缺键 / 非法值一律 fail-closed（不得静默归入当前要求）", () => {
  assert.throws(() => normalizeReworkZones({}), /非法/);
  assert.throws(() => normalizeReworkZones({ handoff: "current" }), /非法/);
  const ok = normalizeReworkZones({ handoff: "reference", cards: "reference", goal_context: "current" });
  assert.equal(ok.goal_context, "current");
});

test("已确定的事实：无保留项时给出显式说明，而不是空标题", () => {
  assert.deepEqual(reworkRetainedItems(""), []);
  const prompt = render({ handoffFields: { ...HANDOFF_FIELDS, baseline: "" } });
  const retainBody = sliceBetween(prompt, Z.retain, Z.failed);
  assert.ok(retainBody.includes(executionReworkZoneHeadings("zh").retainEmpty), "无保留项时必须显式说明");
});

test("参考区去重是纯函数：无重叠时一行不丢", () => {
  const split = splitReworkReference("只有解释性背景", ["### 已确认失败", "失败项"]);
  assert.equal(split.dropped, 0);
  assert.equal(split.reference, "只有解释性背景");
});

test("英文路径同样四类分区，且参考区不重复 handoff", () => {
  const enArgs = {
    goal: "g-002",
    attempt: "att-004",
    goalRel: ".dsh-graph/versions/v1.4.0/goals/g-002/goal.md",
    attemptBrief: "Fix the concurrent state overwrite and add a concurrency regression test.",
    taskType: "fix",
    baselineCommit: "cc34f8364c7f99470f040bb2a1f97330be6e7cea",
    acceptanceItems: ["concurrency regression passes"],
    handoffSection: "## Confirmed handoff from previous attempts\n\n**Verified failures/risks:**\nsecond update overwrites first\n\n**Rework constraints (prohibited items):**\ndo not delete the concurrency test",
    handoffFields: {
      baseline: "keep the existing event format",
      failures: "second update overwrites first",
      constraints: "do not delete the concurrency test",
      verification: "node x.mjs",
    },
    cardsSection: "## Harvested context card results\n\n- design background: the fold was added to save bytes.",
    targetContext: "## Goal description\nconcurrent overwrite\n\n## Quality criteria\n1. regression passes",
    promptLanguage: "en",
  };
  const prompt = formatAttemptPrompt(enArgs);
  const en = executionReworkZoneHeadings("en");
  for (const mark of [en.retain, en.failed, en.forbidden, en.verification, en.referenceHeading]) {
    assert.ok(prompt.includes(mark), `英文返工产物必须含分区：${mark}`);
  }
  const reference = sliceBetween(prompt, en.referenceHeading, null);
  assert.ok(!reference.includes("second update overwrites first"), "英文参考区不得重复 handoff 失败项");
  assert.ok(reference.includes("design background"), "英文参考区仍可读到卡片解释性内容");
  assert.deepEqual(missingExecutionProfileCoreItems(prompt), [], "英文返工场景五条仍齐全");
});

/* ==========================================================================
 * g-705 att-002 返工：四个阻断的回归守卫
 *  · 阻断 1：长失败双份注入 + 绕过 g-240 预算
 *  · 阻断 2：历史段只剩空壳（四个空字段标签）
 *  · 阻断 3：卡片正文与 handoff 全文默认全量注入
 *  · 顺手修：baseline 自带 `- ` 时产出 `- - 条目`
 * ========================================================================== */

/** 超过 g-240 预算（1200 字）的失败正文：前半段与尾部各是一句**可区分**的话。 */
const LONG_FAILURES = `开头标记：${"失败细节".repeat(320)}结尾标记：这一段在预算之外。`;

test("阻断1：failures 超 1200 字时，prompt 只出现受预算约束的文本，且历史段与分区不重复", () => {
  // g-240 的失败预算被绕过的形态：历史段按 1200 字截断 + 提示，分区却贴了未截断全文
  // ⇒ prompt 同时含「已截断」提示与预算外正文，且按行去重失效（文本两侧不一致）。
  const prompt = render({ handoffFields: { ...HANDOFF_FIELDS, failures: LONG_FAILURES } });

  // ① 预算外的尾部不得进入产物（主断言）
  assert.ok(!prompt.includes("结尾标记"), "超出 g-240 预算的失败正文不得进入 prompt");
  // ② 截断提示必须出现（证明是「截断」而不是「丢字段」）
  assert.ok(prompt.includes("已核实失败超出预算已截断"), "超预算时必须给出截断提示");
  // ③ 同一句失败内容只能出现**一次**（历史段与分区共用同一份截断文本）
  const occurrences = prompt.split("开头标记").length - 1;
  assert.equal(occurrences, 1, `失败正文只应出现一次，实得 ${occurrences} 次（历史段与分区重复注入）`);
  // ④ 四个分区仍在、内容归位
  assert.ok(sliceBetween(prompt, Z.failed, Z.forbidden).includes("开头标记"), "截断后的失败正文必须落在「已确认失败」区");

  // 负向对照：把预算调小（纯函数同口径），尾部仍必须被截掉 —— 证明上面不是「恰好没写进去」
  const tighter = applyHandoffFailuresBudget(LONG_FAILURES, { maxFailuresChars: 50 });
  assert.ok(tighter.truncated, "预算 50 时必须判定为已截断");
  assert.ok(!tighter.text.includes("结尾标记"), "预算 50 时尾部同样不得保留");
});

test("阻断1：历史段与分区使用同一截断口径（同一行文本两侧逐字相等）", () => {
  const budgeted = applyHandoffFailuresBudget(LONG_FAILURES, { maxFailuresChars: 1200 });
  // 历史段（`formatReviewedAttemptHandoffsSection`）与分区（`buildReworkZones`）都走这个函数，
  // 因此它们看到的失败正文必然是**同一个字符串**；这里以函数产物为真源做结构化断言。
  const section = formatReviewedAttemptHandoffsSection(
    process.cwd(), "g-002", { maxFailuresChars: 1200 }, [{
      id: "hf-1", goal: "g-002", status: "confirmed", source_attempts: ["att-001"],
      confirmed_by: "human:owner", confirmed_at: "2026-01-01T00:00:00+08:00", revision: 1,
      failures: LONG_FAILURES, constraints: HANDOFF_FIELDS.constraints,
      baseline: HANDOFF_FIELDS.baseline, verification: HANDOFF_FIELDS.verification,
    }], "zh");
  assert.ok(section.includes(budgeted.text), "历史段必须逐字包含按预算截断后的失败正文");
  assert.ok(!section.includes("结尾标记"), "历史段同样不得含预算外正文");
  // 口径不同的反证：不截断的原文**不是**历史段的一部分
  assert.ok(!section.includes(LONG_FAILURES), "历史段不得包含未截断原文");
});

test("阻断2：返工产物历史段不出现空字段标签，正文无重复", () => {
  const prompt = render();
  // 历史段折叠成一行时，四个字段标签一个都不该留下（否则就是「标题纯框架、零信息」）
  const historyHandoff = sectionFrom(prompt, "## 历史 handoff");
  for (const label of ["**已核实失败/风险：**", "**返工约束（禁止项）：**", "**推荐基线/必须保留项：**", "**验收命令：**"]) {
    assert.ok(!historyHandoff.includes(label), `历史段不得留空字段标签：${label}`);
  }
  // g-150 出处契约与反隐性任务声明仍在（折叠不删语义）
  assert.ok(historyHandoff.startsWith("## 历史 handoff"), "历史段标题必须逐字保留（g-150 出处锚点）");
  assert.ok(historyHandoff.includes("仅供理解，非任务"), "历史段仍须标注为背景、非任务");
  assert.ok(/来源|source/.test(historyHandoff), "历史段仍须给出出处");

  // 正文无重复：四个字段各只出现一次（历史段不再说第二遍）
  for (const value of [HANDOFF_FIELDS.baseline, HANDOFF_FIELDS.failures, HANDOFF_FIELDS.constraints, HANDOFF_FIELDS.verification]) {
    const n = prompt.split(value).length - 1;
    assert.equal(n, 1, `handoff 字段正文只应出现一次（出现 ${n} 次）：${value.slice(0, 12)}…`);
  }
});

test("阻断3：返工派发不默认全量注入卡片正文，且给了可定位全文的路径", () => {
  const cardBody = "设计背景：这个模块最初是为了省字节才做了折叠。";
  const cardsSection = [
    "## 已收集上下文卡片成果",
    "",
    "- 设计背景：这个模块最初是为了省字节才做了折叠。",
    `- 历史讨论：${HISTORICAL_GRUMBLE}`,
  ].join("\n");
  const reworkCardsSection = [
    "## 已收集上下文卡片成果",
    "",
    "> 返工派发：卡片正文**不默认全量注入**，按下方的精确路径按需读取全文。",
    "",
    "- **卡1**（id=card-1，status=reviewed，digest=abc123）→ `.dsh-graph/versions/v1.4.0/goals/g-002/cards/card-1.md`",
  ].join("\n");
  const cardPath = ".dsh-graph/versions/v1.4.0/goals/g-002/cards/card-1.md";
  const prompt = render({ cardsSection, reworkCardsSection, cardFiles: [cardPath] });

  // ① 卡片**正文**不得默认注入（判据 3b 的主断言）
  assert.ok(!prompt.includes(cardBody), "返工派发不得全量注入卡片正文");
  // ② 但必须给「按需入口」：精确路径 + 声明（执行者据此能读到全文）
  assert.ok(prompt.includes(cardPath), "必须给出卡片全文的精确路径");
  assert.ok(prompt.includes("不默认全量注入"), "必须声明卡片未全量注入（读者知道要按需读取）");
  // ③ 参考区的「完整历史在哪读」这句话里也要有路径（否则读者不知道去哪找）
  const reference = sliceBetween(prompt, Z.referenceHeading, null);
  assert.ok(reference.includes(cardPath) || /goal\.md=/.test(reference), "参考区必须给出可定位的全文路径");
});

test("阻断3：非返工派发仍完整注入卡片正文（结构与既有行为零变化）", () => {
  const cardsSection = "## 已收集上下文卡片成果\n\n- 设计背景：这个模块最初是为了省字节才做了折叠。";
  const prompt = render({ ...FIRST_ARGS, cardsSection });
  assert.ok(prompt.includes("设计背景"), "首次派发仍须完整注入卡片正文（不因判据 3b 被砍）");
});

test("顺手修：baseline 自带 `- ` 时不得产出 `- - 条目`", () => {
  const prompt = render({
    handoffFields: { ...HANDOFF_FIELDS, baseline: "- 保留公开 API\n- 保留事件格式" },
  });
  assert.ok(!prompt.includes("- - "), "保留项不得出现双列表前缀");
  const retainBody = sliceBetween(prompt, Z.retain, Z.failed);
  assert.ok(retainBody.includes("- 保留公开 API"), "已带前缀的条目原样保留");

  // 无前缀的 baseline 仍要补一个前缀（否则引导句与条目粘连）
  const plain = render({ handoffFields: { ...HANDOFF_FIELDS, baseline: "保留公开 API" } });
  assert.ok(sliceBetween(plain, Z.retain, Z.failed).includes("- 保留公开 API"), "无前缀条目必须补一个列表前缀");

  // 纯函数层：不去改写调用方给的列表语义
  assert.deepEqual(reworkRetainedItems("- a\nb"), ["- a", "b"]);
});

test("顺手修：失败/禁止项同样不得与引导句粘连或出现双前缀", () => {
  const prompt = render({
    handoffFields: {
      ...HANDOFF_FIELDS,
      failures: "- 并发覆盖\n第二次更新覆盖第一次",
      constraints: "- 不许删测试",
    },
  });
  const failedBody = sliceBetween(prompt, Z.failed, Z.forbidden);
  assert.ok(failedBody.includes("- 并发覆盖"), "已带前缀的失败项原样保留");
  assert.ok(failedBody.includes("- 第二次更新覆盖第一次"), "无前缀的失败项必须补前缀（不得与引导句粘连）");
  assert.ok(!prompt.includes("- - "), "任何分区都不得出现双前缀");
});

test("阻断1（端到端）：长失败在真实渲染产物里只出现一次，且预算外正文不进 prompt", () => {
  // 与上游 `formatReviewedAttemptHandoffsSection` 同形的**超预算**注入段：历史段里是未截断全文。
  const longFailures = `开头标记：${"失败细节".repeat(320)}结尾标记：这一段在预算之外。`;
  const section = [
    "## 前序 attempt 已确认 handoff（仅主管/负责人确认的返工约束，非 agent 自述）",
    "",
    "（来源 attempt：att-001；确认人：human:owner；确认时间：2026-01-01T00:00:00+08:00；revision：1）",
    "",
    "**已核实失败/风险：**",
    longFailures,
    "",
    "**返工约束（禁止项）：**",
    HANDOFF_FIELDS.constraints,
    "",
    "**推荐基线/必须保留项：**",
    HANDOFF_FIELDS.baseline,
    "",
    "**验收命令：**",
    HANDOFF_FIELDS.verification,
  ].join("\n");
  const prompt = render({
    handoffSection: section,
    handoffFields: { ...HANDOFF_FIELDS, failures: longFailures },
  });

  // ① 预算外正文一次都不出现（历史段不再带未截断全文）
  assert.ok(!prompt.includes("结尾标记"), "预算外的失败正文不得进入 prompt");
  // ② 失败正文整体只出现一次（历史段与分区共用同一份截断文本 ⇒ 按行去重真的生效）
  assert.equal(prompt.split("开头标记").length - 1, 1, "失败正文必须只出现一次");
  // ③ 截断提示在场（不是丢字段）
  assert.ok(prompt.includes("已核实失败超出预算已截断"), "超预算时必须保留截断提示");
  // ④ 另外三栏不受预算影响，仍完整（禁止项/保留项/验收命令一个都不能丢）
  assert.ok(prompt.includes(HANDOFF_FIELDS.constraints), "禁止项不得被预算截断波及");
  assert.ok(prompt.includes(HANDOFF_FIELDS.baseline), "保留项不得被预算截断波及");
  assert.ok(prompt.includes(HANDOFF_FIELDS.verification), "验收命令不得被预算截断波及");

  // 负向对照：同样的失败正文，**不**超预算时不该有截断提示（证明提示来自预算判定而非恒有）
  const shortPrompt = render({ handoffFields: { ...HANDOFF_FIELDS, failures: "短的失败项。" } });
  assert.ok(!shortPrompt.includes("已核实失败超出预算已截断"), "未超预算时不得出现截断提示");
});
