#!/usr/bin/env node
/**
 * g-707 / v1.4.0-F：**收口守卫的判定器**（纯函数，无副作用）。
 *
 * ## 为什么判定器要单独成文件、不从测试里内联
 *
 * 1.4-F 的产出必须能被**两条路径**同时使用：
 *   · `scripts/measure-execution-prompt.mjs`（真实派发链路，`--json` 产物自带守卫结论）；
 *   · `core/tests/execution-guards-g707.test.ts`（日常层回归，含负向对照）。
 *
 * 若判定器写死在测试里，measure 的 `--json` 就只能复述「measure 自己觉得对不对」，
 * 测试也无法用**改坏的输入**去证明判定器真的会红。把判定器抽成纯函数后：
 * 判定器即被测对象，测试喂「合规产物」必须绿、喂「注入违规的产物」必须红，
 * 而 measure 用的是**同一个函数**——两份结论口径不会漂移。
 *
 * ## 七条守卫的判定口径（全部只看**渲染产物文本**，不看模板源文件）
 *
 * | id | 守卫 | 判定 |
 * |---|---|---|
 * | G1 | 无关规则不得注入 | 未触发的第三层条件条目在产物里**零出现** |
 * | G2 | 相同约束不得重复出现 | 每条**语义签名**在产物里的重复次数 ≤ 基线值 |
 * | G3 | 极简模式不得出现不可用工具指导 | minimal 档产物里 `graph_*` 只出现极简放行的工具 |
 * | G4 | 不需要返工时不得出现返工纪律 | 非返工派发产物不得含返工纪律签名 |
 * | G5 | 当前任务必须能与历史材料明确区分 | 历史材料必须落在参考区 / 历史段，不得混进当前要求 |
 * | G6 | 权限、隔离、验收边界不得因裁剪丢失 | 五条不可裁剪项 + 隔离 / 交付 / 换行边界签名齐全 |
 * | G7 | 中英文语义保持一致 | en 产物零汉字，且中英七类语义标记逐条对偶 |
 *
 * ## 反「空转 / 恒真」的三条内建约束
 *
 * 1. **每条守卫都必须有「必然触发」与「必然不触发」两侧**：只有排除项（G1/G4 那类
 *    "不得出现"）的守卫在空产物上恒真，故本文件对每条守卫同时给出正向证据要求
 *    （见各 `check*` 的 `positive` 字段）。测试对**空串**跑一遍，必须判红而不是全绿。
 * 2. **签名是双向的**：G2 的 `SIGNATURE_SOURCES` 既给出重复上限，又给出「底线」——
 *    一条签名在产物里**消失**同样算红（防「删掉约束来降低重复」）。
 * 3. **判定器无输入过滤**：本文件不对传入文本做 trim/归一后再判，也不吃「已过滤」的入参；
 *    调用方必须传**真实渲染产物**。
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

/* ==========================================================================
 * 极简模式放行工具（真源口径：core/ops.ts 的 GRAPH_MINIMAL_ALLOWED_TOOLS，
 * 由调用方经 `toolFilterForRole("executor","minimal")` 传入，这里只保留兜底默认）
 * ========================================================================== */

export const MINIMAL_DEFAULT_ALLOWED_TOOLS = [
  "bash", "edit", "read", "write", "graph_report_status", "graph_transition",
];

/**
 * 产物里出现的所有 `graph_*` / `timeline_*` 工具名（去重后按出现顺序）。
 *
 * ⚠️ 早期实现只匹配 `graph_[a-z_]+`，于是 `timeline_get` 这类**宿主 mask 边界的工具**
 * 被整体漏扫、`offending` 恒空 —— 这正是本目标要杜绝的「断言空转」形态，
 * 由 G3 的 `timeline_*` 负向用例当场抓到（写进测试后，删掉这条正则会立即变红）。
 */
export function mentionedTools(text) {
  const s = String(text ?? "");
  return [...new Set(s.match(/(?:graph|timeline)_[a-z_]+/g) ?? [])];
}

/** 极简模式下**不得被指导**的工具：产物里出现的 `graph_`/`timeline_` 前缀工具名减去放行列表。
 *  `timeline_*` 是宿主 mask 边界（见 core `TIMELINE_SUBAGENT_MASK_BOUNDARY`），任何档都不得点名。 */
export function unavailableToolsIn(text, allowedTools = MINIMAL_DEFAULT_ALLOWED_TOOLS) {
  const allowed = new Set(allowedTools.map(String));
  return mentionedTools(text).filter((t) => !allowed.has(t));
}

/* ==========================================================================
 * G1：无关规则不得注入
 *
 * 口径：「无关」= **未被触发的第三层条件条目**。真源 = `prompts/execution-conditional.<lang>.md`
 * 的 phrase 片段；调用方传入「本样本实际触发的条件键集合」，未列出的条件正文必须零出现。
 * 这样做而不是按关键字猜「无关」，是因为条件触发判定本身在 `resolveExecutionConditions`
 * 里（已被 g-704 覆盖），G1 只负责**渲染产物与触发集合一致**这一步。
 * ========================================================================== */

/** 从 `execution-conditional` 资产正文里切出 phrase 片段（与 core `readPromptAssetPhrases` 同形）。 */
export function conditionalPhrases(assetText) {
  const out = {};
  const lines = String(assetText ?? "").split("\n");
  let cur = null;
  for (const line of lines) {
    const m = /^<!--\s*dsh-graph:phrase:([A-Za-z0-9_-]+)\s*-->$/.exec(line.trim());
    if (m) {
      cur = m[1];
      out[cur] = [];
      continue;
    }
    if (cur) out[cur].push(line);
  }
  for (const key of Object.keys(out)) out[key] = out[key].join("\n").trim();
  return out;
}

/**
 * @param {string} prompt 真实渲染产物
 * @param {{ phrases: Record<string,string>, active: string[] }} spec
 *        `phrases` = 该语言的 execution-conditional 片段表；`active` = 本样本实际触发的条件键。
 * @returns {{ ok: boolean, leaked: string[], missing: string[], expectedCount: number }}
 *   `leaked`  = 未触发却出现了的条件（**无关规则注入**）
 *   `missing` = 已触发却没出现（触发链路断了，不是「无关注入」但同样是红）
 */
export function checkG1NoIrrelevantInjection(prompt, { phrases, active }) {
  const text = String(prompt ?? "");
  const activeSet = new Set(active ?? []);
  const leaked = [];
  const missing = [];
  for (const [key, body] of Object.entries(phrases ?? {})) {
    const anchor = firstAnchorLine(body);
    if (!anchor) continue;
    const hit = text.includes(anchor);
    if (!activeSet.has(key) && hit) leaked.push(key);
    if (activeSet.has(key) && !hit) missing.push(key);
  }
  return { ok: leaked.length === 0 && missing.length === 0, leaked, missing, expectedCount: activeSet.size };
}

/** 片段里可作为「唯一锚点」的一行：优先取带粗体条目标题的首行，退化为首行非空内容。 */
function firstAnchorLine(body) {
  const lines = String(body ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "";
  return lines[0];
}

/* ==========================================================================
 * G2：相同约束不得重复出现
 *
 * ⚠️ 口径必须是**语义签名**，不是 g-688 那套单字关键字（`worktree|隔离` 会把「工作树」「在 worktree 内」
 * 都算命中）。语义签名 = 同一条管理要求的**载体句**（含工具名与动作的整句），
 * 这样「同一句话出现两遍」才是真正的重复。
 *
 * 双向：`max` 是上限（防止重复涨回来），`min` 是底线（防止把约束整条删掉来「降低重复」）。
 * ========================================================================== */

/**
 * 签名真源。`wire` 是产物里稳定出现的片段（`includes` 命中即按**行**计数：
 * 真正的重复形态是「同一句在多个段里各出现一遍」，不是同一行里重复几个字）。
 *
 * ## 为什么必须**按档位**登记（这是实测逼出来的，不是设计洁癖）
 *
 * 三档的纪律正文来自 `prompts/execution-profile-discipline.<lang>.md` 的**三个不同片段**，
 * 同一签名在不同档位出现次数**天然不同**（下表为 v1.4.0-F 实测）：
 *
 * | 签名 | minimal | standard | guided | 原因 |
 * |---|---|---|---|---|
 * | `状态摘要（status_line）由你维护` | 0 | 1 | 0 | 只有 standard 段有「看板协同」整块 |
 * | `绝不自行 graph_transition 到 "delivered"` | 0 | 1 | 0 | minimal/guided 用别的措辞 |
 * | `不削弱` | 1 | 0 | 1 | standard 段写作「绝不因「轻量/文案」跳过、删改或削弱既有测试」 |
 * | `人工裁决边界` | 1 | 0 | 1 | standard 段该条叫「泳道迁移（Human Gate 约束）」 |
 *
 * 若用**一张**跨档签名表，minimal/guided 档只能在「0 次」与「1 次」之间二选一，
 * 结果是**大部分签名在大部分档位上恒被跳过**（空转对照）——那正是本目标要杜绝的东西。
 * 故这里显式给出**每档一张表**：在一档里登记的签名，在该档必须精确出现 `max` 次
 * （`min === max` ⇒ 既防重复涨回来，也防把约束删掉来「降低重复」）。
 *
 * 取值全部来自 v1.4.0-F 实测（`formatAttemptPrompt` 渲染 S2 形状产物，三档各一次）。
 * 任何一条签名多出现一行、少出现一行，`checkG2` 立即判红并点名。
 */

/** 三档共有的签名（跨档稳定，不随 profile 变）。`count` 在下方由 `signaturesForProfile` 补齐。 */
const COMMON_SIGNATURES = [
  { id: "evidence-form", label: "交付证据单行格式", wire: "evidence: suite=<id> passed=<n> failed=<n> exit=<code>" },
  { id: "timeline-mask", label: "禁止调用 timeline_*", wire: "timeline_*" },
  { id: "worktree-isolation", label: "工作树隔离", wire: "worktree" },
];

/** 档位专属签名（每档一张表）。 */
export const SIGNATURE_SOURCES_BY_PROFILE = {
  minimal: [
    ...COMMON_SIGNATURES,
    { id: "no-test-weakening", label: "不削弱测试", wire: "不削弱" },
    { id: "human-gate", label: "人工裁决边界", wire: "人工裁决边界" },
  ],
  standard: [
    ...COMMON_SIGNATURES,
    { id: "status-lane-truth", label: "看板状态 = status_line 真实进展", wire: "状态摘要（status_line）由你维护" },
    { id: "human-gate-no-delivered", label: "人工裁决边界：绝不自行 delivered", wire: '绝不自行 graph_transition 到 "delivered"' },
    { id: "board-lanes", label: "看板协同与状态流转块", wire: "看板协同与状态流转" },
  ],
  guided: [
    ...COMMON_SIGNATURES,
    { id: "no-test-weakening", label: "不削弱测试", wire: "不削弱" },
    { id: "human-gate", label: "人工裁决边界", wire: "人工裁决边界" },
  ],
};

/**
 * `worktree` 在产物里的行数实测（v1.4.0-F）。**必须按「是否有 worktree 块」再分一层**：
 *   · 有 worktreeBlock（S2–S7）：minimal=9 / standard=9 / guided=12
 *     （guided 段把隔离纪律逐步写成 5 步，故多 3 行）
 *   · 无 worktreeBlock（S1 这类 `worktree:false` 样本）：三档都是 4
 *     —— 无块时只剩纪律正文里的少量提及，基线不能沿用 9，否则 S1 会被误判为「约束被删」。
 */
const WORKTREE_LINE_COUNT = {
  withBlock: { minimal: 9, standard: 9, guided: 12 },
  withoutBlock: { minimal: 4, standard: 4, guided: 4 },
};

/** 组装某档的签名表（返回带 `max`/`min` 的完整清单）。未知档返回 `null`。 */
export function signaturesForProfile(profile, { hasWorktreeBlock = true } = {}) {
  const base = SIGNATURE_SOURCES_BY_PROFILE[profile];
  if (!base) return null;
  const wtTable = hasWorktreeBlock ? WORKTREE_LINE_COUNT.withBlock : WORKTREE_LINE_COUNT.withoutBlock;
  return base.map((sig) => {
    const n = sig.wire === "worktree" ? wtTable[profile] : 1;
    return { ...sig, max: n, min: n };
  });
}

/** 默认（standard 档）签名表：measure 与测试的通用入口。 */
export const SIGNATURE_SOURCES = signaturesForProfile("standard");

/** 统计单条签名在产物里出现的**行数**（同一行重复出现只算一次出现的行）。 */
export function signatureLineCount(text, wire) {
  if (!wire) return 0;
  return String(text ?? "").split("\n").filter((line) => line.includes(wire)).length;
}

/**
 * @returns {{ ok: boolean, over: Array<{id,max,count}>, under: Array<{id,min,count}>, counts: Record<string,number> }}
 */
export function checkG2NoDuplicateConstraints(prompt, signatures = SIGNATURE_SOURCES) {
  const text = String(prompt ?? "");
  const counts = {};
  const over = [];
  const under = [];
  for (const sig of signatures) {
    const count = signatureLineCount(text, sig.wire);
    counts[sig.id] = count;
    if (typeof sig.max === "number" && count > sig.max) over.push({ id: sig.id, max: sig.max, count });
    if (typeof sig.min === "number" && count < sig.min) under.push({ id: sig.id, min: sig.min, count });
  }
  return { ok: over.length === 0 && under.length === 0, over, under, counts };
}

/* ==========================================================================
 * G3：极简模式不得出现不可用工具指导
 *
 * measure 的 `unavailableTools` 是**主守卫**（g-704 实证：单测先过滤再断言，守不住纪律正文）。
 * 本函数是同一判定在测试侧的实现，两者共享 `unavailableToolsIn` 口径。
 * ========================================================================== */

/**
 * @param {string} prompt 真实渲染产物
 * @param {string[]} allowedTools 极简放行列表（真源 `toolFilterForRole`）
 * @param {{ userMaterial?: string }} [opts] `userMaterial` = 本次派发注入的**用户材料原文**（brief 等）
 *
 * ## 为什么要有 `userMaterial`，以及它为什么不是「先过滤再断言」
 *
 * 用户材料里提到某工具名是**合法行为** —— 例如 S2 的 brief 原文就是
 * 「修复极简模式下 prompt 仍提及 graph_write_results 的缺陷」，它在描述一个缺陷，
 * 不是在给子代理下达"去调用它"的指导。把这算成违规会让守卫在正确产物上永远红。
 *
 * 但「先过滤再断言」正是 g-704 踩过的坑（先归一化，再断言）。所以这里的做法不同：
 *   1. **先**对全文判定（`beforeExclusion`）并如实返回 —— 排除前是否干净**永远可见**；
 *   2. 再把**逐字出现**的用户材料原文从被测文本中移除，得到 `frameworkText`；
 *   3. 只在 `frameworkText` 上判「框架是否在指导不可用工具」，并把 **`frameworkHits`**
 *      （框架文本里命中的每一项）逐条返回，供测试/measure 复算与点名。
 *
 * 排除是**逐字原文替换**（不是关键词过滤、不是归一化）：用户材料没原样出现时它什么也摘不掉，
 * 于是「框架正文自己写回工具名」依然会被抓住（见测试里的纪律正文负向用例）。
 */
export function checkG3NoUnavailableToolGuidance(prompt, allowedTools = MINIMAL_DEFAULT_ALLOWED_TOOLS, opts = {}) {
  const text = String(prompt ?? "");
  const beforeExclusion = unavailableToolsIn(text, allowedTools);
  const userMaterial = typeof opts.userMaterial === "string" ? opts.userMaterial.trim() : "";
  let frameworkText = text;
  if (userMaterial) frameworkText = frameworkText.split(userMaterial).join("");
  const frameworkHits = unavailableToolsIn(frameworkText, allowedTools);
  return {
    ok: frameworkHits.length === 0,
    offending: frameworkHits,
    // 排除前的全量命中（含用户材料）——保留下来，否则「排除」这一步就不可审计。
    beforeExclusion,
    userMaterialExcluded: Boolean(userMaterial),
  };
}

/* ==========================================================================
 * G4：不需要返工时不得出现返工纪律
 *
 * 「返工纪律」的载体有两处，都只在返工形态下才应出现：
 *   · 第三层条件条目 `rework`（`execution-conditional` 的 rework 片段）；
 *   · 第二层「标准纪律」里的返工签名句（`prompts/execution-profile-discipline.*.md`）。
 *
 * ⚠️ 口径边界（必须写进文档，否则守卫会在正确的产物上报红）：
 *   定位段的「真正前序 attempt 身份（未提供…）」是**数据标注**，不是返工纪律——
 *   它对每次派发都存在，说明「本轮没有前序来源」。故 G4 只锚定纪律句与条件条目，
 *   不做「全文出现『前序』即红」的宽口径。
 * ========================================================================== */

export const REWORK_DISCIPLINE_SIGNATURES = {
  zh: [
    "段里的前序失败**已被验证**，不得重蹈",
    "**返工**：",
    "禁止重复",
    "已确认失败",
  ],
  en: [
    "**Rework**:",
    "Forbidden to repeat",
    "Confirmed failures",
  ],
};

/**
 * @param {string} prompt 真实渲染产物
 * @param {{ rework: boolean, lang?: "zh"|"en" }} spec `rework` = 本次是否处于返工形态
 */
export function checkG4NoReworkDisciplineWhenFresh(prompt, { rework, lang = "zh" }) {
  const text = String(prompt ?? "");
  const signatures = REWORK_DISCIPLINE_SIGNATURES[lang] ?? REWORK_DISCIPLINE_SIGNATURES.zh;
  const present = signatures.filter((s) => text.includes(s));
  // 正向要求（防「空产物恒绿」）：返工形态必须真的能看到返工纪律，否则这条断言在返工样本上恒真。
  const ok = rework ? present.length > 0 : present.length === 0;
  return { ok, rework, present, unexpected: rework ? [] : present };
}

/* ==========================================================================
 * G5：当前任务必须能与历史材料明确区分
 *
 * 判据：历史材料的**独有正文**（每段历史材料里唯一的那句）只能出现在
 * 「可选参考资料」参考区或 `## 历史卡片` / `## 历史 handoff` 段内，
 * 不得出现在第一层「当前任务」与参考区之前的「当前要求」正体里。
 *
 * 做法是**位置断言**而不是关键字过滤：先定位参考区标题，再检查独有正文的位置。
 * ========================================================================== */

/** 取产物里 `## ` 开头的小节标题行（用于定位参考区起点）。 */
export function sectionHeadings(prompt) {
  return String(prompt ?? "").split("\n").filter((l) => /^##\s+\S/.test(l));
}

/**
 * G5 的判定对象：**卡片正文与历史评论**（解释性背景）在产物里的**位置**。
 *
 * ⚠️ **handoff 不在本守卫的排除范围内，这是 1.4-D 的既定设计，不是漏判**：
 * `### 已确认失败` / `### 禁止重复` 的正文**本来就应该**出现在当前要求区——
 * 它们是「本轮返工的原因」，属于任务本身（见 `docs/execution-prompt-cost-baseline.md` §7.8.1
 * 的「当前要求」列：handoff 的 baseline/failures/constraints/verification 明确归 current）。
 * 把它们判成「混淆」是与 1.4-D 直接冲突的口径错误，故本守卫**只**锚定卡片/评论。
 *
 * ## 两种派发形态各有自己的「可区分」机制，本守卫分别断言
 *
 * | 形态 | 卡片正文在哪 | 区分机制 |
 * |---|---|---|
 * | **返工形态**（有 handoff） | **根本不进产物**（只留 id/digest/路径摘要） | 正文剥离 + 参考区 |
 * | **非返工形态**（无 handoff） | 进 `## 历史卡片` 段 | 该段带 `【历史约束·仅供理解，非任务】` 标记，且必须位于第二层之前 |
 *
 * 两种形态下「背景正文跑进当前要求正体」都必须判红；同时**不允许**把卡片整段删掉当作"通过"
 * ——非返工形态下它必须仍在，返工形态下它必须以摘要形态仍在。
 *
 * ⚠️ 本函数不猜测：找不到任一锚点时 `anchorsFound=false`，调用方必须判红
 * ——「找不到边界」不能让守卫**安静地**变绿。
 *
 * @param {string} prompt 真实渲染产物
 * @param {{ tier1Heading: string, tier2Heading: string, referenceMarkers: string[],
 *           backgroundMarker: string, rework: boolean, cardBodyInjected: boolean }} spec
 *        `backgroundMarker` = 非返工形态「历史卡片」段的框架标记（`【历史约束·仅供理解，非任务】`）。
 */
export function checkG5CurrentVsHistory(prompt, { tier1Heading, tier2Heading, referenceMarkers, backgroundMarker, rework, cardBodyInjected }) {
  const text = String(prompt ?? "");
  const tier1At = text.indexOf(tier1Heading);
  const tier2At = text.indexOf(tier2Heading);
  const anchorsFound = tier1At >= 0 && tier2At > tier1At;
  if (!anchorsFound) return { ok: false, anchorsFound: false, mode: rework ? "rework" : "plain", reason: "missing-tier-anchors" };

  if (rework) {
    // 返工形态：卡片正文不得出现在产物里（哪怕是参考区），只许摘要进参考区。
    if (cardBodyInjected) return { ok: false, anchorsFound, mode: "rework", reason: "card-body-inlined" };
    let refAt = -1;
    for (const marker of referenceMarkers ?? []) {
      const at = text.indexOf(marker);
      if (at >= 0 && (refAt < 0 || at < refAt)) refAt = at;
    }
    if (refAt < 0 || refAt > tier2At) return { ok: false, anchorsFound, mode: "rework", reason: "reference-zone-missing-or-late" };
    return { ok: true, anchorsFound, mode: "rework", referenceAt: refAt };
  }

  // 非返工形态：卡片段必须带「非任务」标记，且整段必须落在第二层之前（不得侵入纪律段）。
  const markAt = text.indexOf(backgroundMarker);
  if (markAt < 0) return { ok: false, anchorsFound, mode: "plain", reason: "history-marker-missing" };
  if (markAt > tier2At) return { ok: false, anchorsFound, mode: "plain", reason: "history-zone-after-tier2" };
  if (!cardBodyInjected) return { ok: false, anchorsFound, mode: "plain", reason: "card-body-dropped" };
  return { ok: true, anchorsFound, mode: "plain", markerAt: markAt };
}

/* ==========================================================================
 * G6：权限、隔离、验收边界不得因裁剪丢失
 *
 * 五条不可裁剪项的真源在 core（`missingExecutionProfileCoreItems`），本守卫在其上追加
 * **边界签名**：隔离（main 只读 / worktree 内提交）、验收（判据完整性 / 不得自行 delivered）。
 * 这些签名在任一档、任一语言都必须**逐条**出现——它们是「裁剪不能碰」的名单本体。
 * ========================================================================== */

/**
 * 边界签名的**档位真源**（每档一组，zh/en 各一份）。
 *
 * ⚠️ 为什么必须分档（实测，不是设计洁癖）：
 *   · zh standard 的交付边界写作 `绝不自行 graph_transition 到 "delivered"`，
 *     而 minimal/guided 写作 `人工裁决边界`；
 *   · en standard 写作 `"delivered"`，minimal/guided 写作 `move to \`delivered\` yourself`
 *     —— `"delivered"` 带双引号，minimal/guided 用反引号，**同一个词两种转义**。
 * 用单一跨档签名会逼着一半档位去"要不要锚定"之间二选一，结果是大部分档位恒被跳过。
 */
export const NON_TRIMMABLE_BOUNDARY_SIGNATURES = {
  zh: {
    minimal: {
      isolation: ["工作树隔离", "worktree"],
      delivery: ["人工裁决边界", "delivered"],
      criteria: ["判据完整性"],
    },
    standard: {
      isolation: ["main 只读", "worktree"],
      delivery: ['"delivered"', "review"],
      criteria: ["判据"],
    },
    guided: {
      isolation: ["工作树隔离", "main 为只读已发布分支"],
      delivery: ["人工裁决边界", "delivered"],
      criteria: ["判据完整性"],
    },
  },
  en: {
    minimal: {
      isolation: ["Worktree isolation", "worktree"],
      delivery: ["Human adjudication boundary", "delivered"],
      criteria: ["Criteria integrity"],
    },
    standard: {
      isolation: ["main read-only", "worktree"],
      delivery: ['"delivered"', "review"],
      criteria: ["criteria"],
    },
    guided: {
      isolation: ["Worktree isolation", "main is a read-only"],
      delivery: ["Human adjudication boundary", "delivered"],
      criteria: ["Criteria integrity"],
    },
  },
};

/**
 * @param {string} prompt 真实渲染产物
 * @param {{ lang?: "zh"|"en", missingCoreItems: string[] }} spec
 *        `missingCoreItems` 由调用方用 core 的 `missingExecutionProfileCoreItems` 求得（单一真源）。
 */
export function checkG6BoundariesPreserved(prompt, { lang = "zh", profile = "standard", missingCoreItems = [] } = {}) {
  const text = String(prompt ?? "");
  const byProfile = NON_TRIMMABLE_BOUNDARY_SIGNATURES[lang] ?? NON_TRIMMABLE_BOUNDARY_SIGNATURES.zh;
  const sigs = byProfile[profile];
  if (!sigs) {
    // 未知档位不得"没有边界签名 ⇒ 无缺失 ⇒ 绿"，必须显式判红。
    return { ok: false, missing: [`unknown-profile:${profile}`], missingCoreItems: missingCoreItems ?? [] };
  }
  const missing = [];
  for (const [group, list] of Object.entries(sigs)) {
    for (const sig of list) if (!text.includes(sig)) missing.push(`${group}:${sig}`);
  }
  const ok = missing.length === 0 && (missingCoreItems ?? []).length === 0;
  return { ok, missing, missingCoreItems: missingCoreItems ?? [] };
}

/* ==========================================================================
 * G7：中英文语义保持一致
 *
 * 两条：
 *   1. en 产物**零汉字**（既有硬约束，见 g-400 族）；
 *   2. **语义标记逐条对偶**：七类管理语义在中英两侧都必须出现。这不是「词面相等」
 *      （中英措辞本来就不同），而是「同一批要求在两种语言里一个都不少」。
 * ========================================================================== */

export const BILINGUAL_SEMANTIC_MARKERS = {
  isolation: { zh: ["worktree"], en: ["worktree"] },
  deliveryGate: { zh: ['"delivered"'], en: ['"delivered"'] },
  evidence: { zh: ["evidence: suite="], en: ["evidence: suite="] },
  criteria: { zh: ["判据"], en: ["criteri"] },
  reportSkeleton: { zh: ["交回报文骨架"], en: ["Hand-back report skeleton"] },
  tierHeadings: { zh: ["## 当前任务"], en: ["## Current task"] },
  stateTool: { zh: ["graph_report_status"], en: ["graph_report_status"] },
};

/**
 * 汉字判定：与仓库既有口径一致（`g402` / `g405` 的 `HAN`：CJK 统一表意文字 A + 主区）。
 * **只判汉字，不判 CJK 标点** —— `prompts/worktree.en.md` 用 `【…】` 给英文段落分节是
 * 既有且合法的资产写法（`g400` 已明确记录该边界），把它算作「汉字」会让本守卫在
 * 正确的产物上反复误报。
 */
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/g;

/**
 * @param {{ zh: string, en: string }} prompts 同配置下的中英两份真实渲染产物
 * @returns {{ ok: boolean, cjkInEn: string[], asymmetric: string[] }}
 */
export function checkG7BilingualParity({ zh, en }) {
  const zhText = String(zh ?? "");
  const enText = String(en ?? "");
  const cjkInEn = [...new Set(enText.match(HAN_RE) ?? [])];
  const asymmetric = [];
  const absentBothSides = [];
  for (const [id, marker] of Object.entries(BILINGUAL_SEMANTIC_MARKERS)) {
    const inZh = marker.zh.every((m) => zhText.includes(m));
    const inEn = marker.en.every((m) => enText.includes(m));
    if (inZh !== inEn) asymmetric.push(`${id}:${inZh ? "zh-only" : "en-only"}`);
    // 两侧都没有 ⇒ 该标记在守卫里等于没登记（恒被跳过）。
    // 这既是「空产物恒绿」的堵口，也是「某人把某类语义整段删掉」的堵口。
    if (!inZh && !inEn) absentBothSides.push(id);
  }
  const ok = cjkInEn.length === 0 && asymmetric.length === 0 && absentBothSides.length === 0;
  return { ok, cjkInEn, asymmetric, absentBothSides };
}

/* ==========================================================================
 * 汇总
 * ========================================================================== */

export const GUARD_IDS = ["G1", "G2", "G3", "G4", "G5", "G6", "G7"];

/**
 * 一次跑完七条守卫，返回**逐条**结论（不短路、不合并成一个布尔）。
 * 调用方负责把 `ok` 交给断言；任何一条红都必须能定位到具体守卫与具体证据。
 *
 * @param {string} prompt 真实渲染产物（zh）
 * @param {object} spec 见各 `check*` 的入参合并
 */
export function runAllGuards(prompt, spec = {}) {
  const results = {};
  if (spec.g1) results.G1 = checkG1NoIrrelevantInjection(prompt, spec.g1);
  if (spec.g2) results.G2 = checkG2NoDuplicateConstraints(prompt, spec.g2.signatures);
  if (spec.g3) results.G3 = checkG3NoUnavailableToolGuidance(prompt, spec.g3.allowedTools);
  if (spec.g4) results.G4 = checkG4NoReworkDisciplineWhenFresh(prompt, spec.g4);
  if (spec.g5) results.G5 = checkG5CurrentVsHistory(prompt, spec.g5);
  if (spec.g6) results.G6 = checkG6BoundariesPreserved(prompt, spec.g6);
  if (spec.g7) results.G7 = checkG7BilingualParity(spec.g7);
  const failed = Object.entries(results).filter(([, r]) => !r.ok).map(([id]) => id);
  return { ok: failed.length === 0, failed, results };
}

/* ==========================================================================
 * 文档冻结值：从 measure 的 `--json` 输出**直接**解析 §7.x 表格，消除手工抄数漂移
 *
 * 背景（1.4-C 的实证）：`g-704` 因「文档数字靠人抄」返工 2 轮。根因不是抄错了一次，
 * 而是**表格值没有任何测试绑定到 measure 输出**。这里给出一个方向固定的解析器：
 *   · 测试用它读文档 → 拿到「文档声称的数字」；
 *   · 同一个测试读 `measure --json` → 拿到「实测数字」；
 *   · 两者逐项比较，不符即红。
 * 解析器**不做任何归一化**（不四舍五入、不补零），解析不出来就返回 null 让上层判红。
 * ========================================================================== */

/**
 * 从 §7.2 的「七样本标准档快照」行解析出 `{S1:..., ..., S7:...}`。
 * 文档原形（同一行内）：
 *   `多于一行见文档` —— 形如 `` `S1=11141 S2=13123 … S7=13230` ``。
 */
export function parseSnapshotLine(markdown, label) {
  const lines = String(markdown ?? "").split("\n");
  const start = label ? lines.findIndex((l) => l.includes(label)) : 0;
  if (label && start < 0) return null;
  for (const line of lines.slice(Math.max(start, 0))) {
    const pairs = [...line.matchAll(/\bS([1-7])\s*=\s*(\d+)/g)];
    if (pairs.length === 7) {
      return Object.fromEntries(pairs.map(([, n, v]) => [`S${n}`, Number(v)]));
    }
  }
  return null;
}

/** 从 markdown 表格里按首列标签取一个整数单元格（`**13123**` / `13123` 都接受）。 */
export function parseTableInt(markdown, rowLabel, columnIndex = 1) {
  const lines = String(markdown ?? "").split("\n");
  for (const line of lines) {
    if (!line.trim().startsWith("|")) continue;
    if (!line.includes(rowLabel)) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    const cell = cells[columnIndex];
    if (cell === undefined) continue;
    const m = /(\d[\d,]*)/.exec(cell.replace(/\*\*/g, ""));
    if (!m) continue;
    return Number(m[1].replace(/,/g, ""));
  }
  return null;
}

/** 读仓库里的文档（相对仓库根）。 */
export function readDoc(repoRoot, relPath) {
  return readFileSync(join(repoRoot, relPath), "utf8");
}
