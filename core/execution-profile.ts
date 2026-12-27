// extracted from core/ops.ts (g-746)

// ===== g-496：core 层提示词正文资产读取（唯一事实源 = .md，代码不留第二副本） =====
//
// 背景：提示词正文（模式策略片段、报文骨架）此前以模板字面量硬编码在 `core/ops.ts` 里 ——
// 同一段正文一旦在文档/资产里再出现一次，就形成「代码一份、文档一份」的双源，手工同步必然漂移。
// 负责人 2026-10-14 批准：正文迁到提示词资产 `*.{zh,en}.md`，由 core **运行时现读**。
//
// g-496（负责人 2026-10-14 跨宿主资产所有权裁定）：公共提示词（`subagent-mode`、
// `attempt-report-skeleton` 等跨宿主语义资产）只有**一份受版本控制的源码副本**，位于**仓库根
// `prompts/`**（公共层）。`core` 属公共层 ⇒ **只依赖公共层**，**绝不读取宿主插件目录**
// （`dsh-graph-host/**`）。此前 core 走 `../dsh-graph-host/prompts/` 是**所有权倒置**：公共内核
// 反向依赖某个宿主适配器，未来 Claude / pi-ai / Codex 插件无法复用。
//
// 两项**明确静态定位**（不做 cwd 探测、不搜目录、不新增依赖、不在构建期生成）：
//   · 源形态：本模块位于 `<repo>/core/` ⇒ 资产在 `<repo>/prompts/`；
//   · 发布形态：本模块位于 `<root>/dist/core/` ⇒ 资产在 `<root>/dist/prompts/`。
// 两形态**都是 `../prompts/`** —— 构建把公共层与宿主专属资产合并拷进 `dist/prompts/`，
// 故相对定位在两形态下同形自洽（`dist/` 被整体复制到任意名字的目录后仍成立）。
//
// 关键约束（brief 明令）：**发布形态资产缺失时必须明确失败，绝不回读仓库源**掩盖漏包；
// 因此这里按形态**取单一目录**、不做「失败即换目录」的回落。缺资产 ⇒ 抛错。
//
// 读取失败一律 fail-closed（抛 GraphError，绝不静默降级为空串或内置文本）—— 与 host 侧
// `requirePromptAsset` 同口径，保证「资产没随包发布」不会被伪装成「正文为空」。

import { readFileSync } from "node:fs";
import { GraphError } from "./machine.ts";
import { getPlatform } from "./platform.ts";
/** 资产目录：**公共提示词层**（唯一静态定位，两形态同形）。
 *
 *  · 源形态（`<repo>/core/ops.ts`）      ⇒ `<repo>/prompts/`；
 *  · 发布形态（`<root>/dist/core/ops.js`）⇒ `<root>/dist/prompts/`。
 *
 *  两形态同为 `../prompts/`：构建把公共层 `prompts/` 与宿主专属 `dsh-graph-host/prompts/`
 *  **合并**拷进 `dist/prompts/`。故本函数不依赖父目录恰好叫 `dist`，`dist/` 整体复制到
 *  任意名字的目录后仍自洽。
 *
 *  **所有权铁律**：core 属公共层，**只读公共层** `../prompts/` —— 绝不再定位、也绝不回退到
 *  `dsh-graph-host/prompts/`（那是宿主适配器目录）。跨宿主复用要求 core 不依赖任何宿主插件。 */
export function resolvePromptAssetDirUrl(): URL {
  return new URL("../prompts/", import.meta.url);
}

/** 读取一份 core 侧提示词资产正文（`<name>.<lang>.md`）；缺资产/不可读 ⇒ fail-closed 抛错。
 *
 *  language 只认字面量 "en"，其余（含 undefined/null/未知值）一律回落 zh —— 与
 *  `subagentModePrompt` / host `normalizePromptLanguage` 的既有口径一致，不另立第二套语言状态。 */
export function readCorePromptAsset(name: string, language?: string | null): string {
  const lang = language === "en" ? "en" : "zh";
  const file = new URL(`${name}.${lang}.md`, resolvePromptAssetDirUrl());
  try {
    const text = readFileSync(file, "utf8");
    if (!text.trim()) throw new Error("empty");
    return text;
  } catch {
    throw new GraphError(`dsh-graph prompt asset missing or unreadable: ${name}.${lang}.md`);
  }
}

/** g-496：把资产里的 `{{name}}` 占位符回填为调用方提供的**已装配片段**。
 *
 *  边界（与 host 侧 `fillExecutorDisciplineTemplate` 同口径，不引入通用插值框架）：
 *  - 只认 `{{name}}` 双花括号形态，**不递归**替换（回填文本里的 `{{…}}` 原样保留，不二次展开）；
 *  - 资产引用的每个键都必须提供；缺失键显式报错。可选片段由调用方显式传入空串；
 *  - 单行占位符被多行文本替换是预期行为（行数由调用方通过等价空行维持对称，
 *    见 core/tests/prompt-i18n-parity.test.ts 的四重相等）。
 *
 *  「固定正文在资产、变量/结构字段与装配在代码」的边界即由本函数承载：资产只写死措辞，
 *  目标 id / 路径 / 标题 / digest / 代码片段 / 验收项一律由此处插值注入。 */
export function fillPromptTemplate(text: string, vars: Record<string, string>): string {
  const rendered = text.replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) {
      throw new GraphError(`提示词模板缺少必需变量：${name}`);
    }
    return String(vars[name]);
  });
  return rendered;
}

// ===== g-191：受控子代理模式枚举与策略定义 =====
export const SUBAGENT_MODES = ["standard", "minimal"] as const;
export type SubagentMode = typeof SUBAGENT_MODES[number];

export const SUBAGENT_MODE_SPECS: Record<SubagentMode, { id: SubagentMode; name: string; description: string; order: number }> = {
  standard: {
    id: "standard",
    name: "标准模式 (standard)",
    description: "功能完整的编码 Agent，支持完整开发工具与能力（继承环境 Persona 覆盖）。",
    order: 1,
  },
  minimal: {
    id: "minimal",
    name: "极简模式 (minimal)",
    // g-473：能力声明不再点名某一个平台的 shell 工具名（DSH 在 win32 注册 pwsh、其余平台注册 bash），
    // 中性表述 + 派发时按探针解析（见 resolveShellTool）。
    description: "受控轻量工具 Agent，仅提供受控 shell（按平台解析，任一平台恰一个：bash/pwsh）、edit、read、write、graph_report_status、graph_transition 6 项基础工具，物理拦截冗余工具与死循环误导。",
    order: 2,
  },
};

export const DEFAULT_SUBAGENT_MODE: SubagentMode = "standard";

/* ============================================================================
 * v1.4.0-B：执行上下文 **profile**（三档预设）——「怎么说」可变，「说什么」不可变
 *
 * 与上面的 `SubagentMode` **不是同一个概念**，不得混用：
 *   · `mode` 决定**工具面**（可用工具集合、物理裁剪）与产物规模，取值 standard/minimal；
 *   · `profile` 只决定**第二层「执行纪律」的密度措辞**，不改变工具面、不改变第三层条件约束。
 *
 * 设计约束（负责人锁定，见 prompts/supervisor-guide.zh.md「执行上下文三层结构」）：
 *   1. profile 只影响三层结构中**第二层**的密度；第三层由任务特征决定，profile 不得干预；
 *   2. 五条不可裁剪项（工作树隔离 / 判据完整性 / 不削弱测试 / 交付证据要求 / 人工裁决边界）
 *      在**任何** profile 下都必须完整存在——由 `EXECUTION_PROFILE_CORE_ITEMS` 机器守住；
 *   3. 只有三档，不加第四档（`strict` 等一律拒绝，不猜不兜底）。
 *
 * 本表是**唯一真源**：host 侧渲染器、配置校验、GUI/REST 枚举与测试都从这里取，
 * 不在别处另抄一份字面量。
 * ========================================================================== */
export const EXECUTION_PROFILES = ["minimal", "standard", "guided"] as const;
export type ExecutionProfile = typeof EXECUTION_PROFILES[number];

/** 未配置时的默认档位（等同 v1.3.1 的完整纪律，保证既有行为不因新增开关而漂移）。 */
export const DEFAULT_EXECUTION_PROFILE: ExecutionProfile = "standard";

export const EXECUTION_PROFILE_SPECS: Record<ExecutionProfile, { id: ExecutionProfile; name: string; description: string; order: number }> = {
  minimal: {
    id: "minimal",
    name: "精简 (minimal)",
    description: "强模型 + 低风险：第二层只保留要点与硬约束，细节交由模型自行遵循 AGENTS.md。",
    order: 1,
  },
  standard: {
    id: "standard",
    name: "标准 (standard)",
    description: "默认档：第二层给出完整的执行纪律与状态流转要求。",
    order: 2,
  },
  guided: {
    id: "guided",
    name: "引导 (guided)",
    description: "弱模型 / 高风险：第二层显式展开步骤、边界提示与验收指引。",
    order: 3,
  },
};

/** 归一化：只接受三档字面量；其余（含 `""`、`true`、未知词、常见的第四档 `strict`）返回 null，
 *  **不兜底成默认档**——调用方据此区分「未配置」与「配置了非法值」并各自处置。 */
export function normalizeExecutionProfile(value: unknown): ExecutionProfile | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return (EXECUTION_PROFILES as readonly string[]).includes(v) ? (v as ExecutionProfile) : null;
}

/** 五条**不可裁剪**纪律的稳定标识。任何一个 profile 的纪律渲染产物都必须逐条覆盖到。 */
export const EXECUTION_PROFILE_CORE_ITEMS = [
  "worktree_isolation",
  "criteria_integrity",
  "no_test_weakening",
  "delivery_evidence",
  "human_gate",
] as const;
export type ExecutionProfileCoreItem = typeof EXECUTION_PROFILE_CORE_ITEMS[number];

/** 解析**当前生效**档位，优先级：委派级 override > 项目级 project.yaml > 全局 settings > 默认。
 *
 *  与 `resolveSubagentMode` 同形（同样回传 `source`，使「这档从哪来」可观测、可断言）。
 *  **非法值不兜底**：override 非法 ⇒ 直接抛错（派发失败即停，零副作用）；
 *  project/global 非法 ⇒ 记为 `malformed` 来源并回落到下一级——配置写错不能让整批派发瘫痪，
 *  但也不能静默假装成用户想要的那一档（`malformed` 会在派发返回里如实回传）。
 *
 *  ## malformed 的如实上报（勿再退化）
 *
 *  历史缺陷：project 非法 + global 合法时返回 `{ profile: "minimal", source: "global" }`，
 *  把「项目级配置写坏了」这件事**整条丢掉**——运维从返回值看不出有任何配置是坏的。
 *  现口径：**只要**有任一级被拒，`source` 就为 `malformed`，并额外回传：
 *   · `malformed`: 被拒来源清单（`project` / `global`），供排障定位；
 *   · `effective`: 实际生效档从哪来（`project` / `global` / `default`）——
 *     它依然是**可用**值里优先级最高的那一级，不是被静默改写的档位。
 *  即「坏得如实、用得不改」：解析行为不变，但坏配置必定可见。
 */
export function resolveExecutionProfile(input: {
  override?: unknown;
  project?: unknown;
  global?: unknown;
} = {}): {
  profile: ExecutionProfile;
  source: "override" | "project" | "global" | "default" | "malformed";
  effective?: "project" | "global" | "default";
  malformed?: Array<"project" | "global">;
} {
  const { override, project, global } = input;
  const hasOverride = override !== undefined && override !== null && override !== "";
  if (hasOverride) {
    const ov = normalizeExecutionProfile(override);
    if (!ov) throw new GraphError(`execution_profile 只允许 ${EXECUTION_PROFILES.join("/")}（收到：${String(override)}）`);
    return { profile: ov, source: "override", effective: "default" };
  }
  const hasProject = project !== undefined && project !== null && project !== "";
  const hasGlobal = global !== undefined && global !== null && global !== "";
  const rejected: Array<"project" | "global"> = [];
  let profile: ExecutionProfile | null = null;
  let effective: "project" | "global" | "default" = "default";
  if (hasProject) {
    const pr = normalizeExecutionProfile(project);
    if (pr) { profile = pr; effective = "project"; } else rejected.push("project");
  }
  if (!profile && hasGlobal) {
    const gl = normalizeExecutionProfile(global);
    if (gl) { profile = gl; effective = "global"; } else rejected.push("global");
  }
  // 走到这里说明没有**可用**的高优先级值；若存在被拒的非法配置，如实标 malformed。
  if (rejected.length) {
    return { profile: profile ?? DEFAULT_EXECUTION_PROFILE, source: "malformed", effective, malformed: rejected };
  }
  return { profile: profile ?? DEFAULT_EXECUTION_PROFILE, source: effective };
}

/**
 * v1.4.0-B：读取**带定界注释**的资产并切成命名片段。
 *
 * 与 host 侧 `attemptInstructionsPhrases` 同形（同一套 `<!-- dsh-graph:<kind>:<key> -->` 定界注释），
 * 但 marker 正则更宽一点以避免各资产各写一套解析器。定界注释对渲染产物**不可见**。
 * 缺 marker / 片段为空一律 fail-closed：静默给空正文等于悄悄删掉纪律。
 */
export function readPromptAssetPhrases(name: string, language: string | null | undefined = "zh"): Record<string, string> {
  const raw = readCorePromptAsset(name, language).replace(/\r\n/g, "\n");
  const re = /^<!--\s*dsh-graph:[A-Za-z0-9_-]+:([A-Za-z0-9_.-]+)\s*-->\s*$/gm;
  const marks = [...raw.matchAll(re)];
  if (marks.length === 0) throw new GraphError(`prompt asset ${name} 缺少必需定界 marker`);
  const phrases: Record<string, string> = {};
  for (let i = 0; i < marks.length; i++) {
    const key = marks[i][1];
    if (Object.prototype.hasOwnProperty.call(phrases, key)) throw new GraphError(`prompt asset ${name} marker 重复：${key}`);
    const start = (marks[i].index ?? 0) + marks[i][0].length;
    const end = i + 1 < marks.length ? (marks[i + 1].index ?? raw.length) : raw.length;
    const body = raw.slice(start, end).trim();
    if (!body) throw new GraphError(`prompt asset ${name} 片段为空：${key}`);
    phrases[key] = body;
  }
  return phrases;
}

/** 三层结构中**第三层（条件性约束）**的任务特征。
 *
 *  重要：本枚举只由**任务特征**决定，与 `ExecutionProfile` **无关**——profile 不得改变第三层。
 *  每个特征对应资产里的一个片段；触发条件由 host 渲染器按真实派发事实算出（不按名字猜）。 */
export const EXECUTION_CONDITIONS = ["rework", "integration", "contract", "concurrency", "isolated", "shared", "owner"] as const;
export type ExecutionCondition = typeof EXECUTION_CONDITIONS[number];

/**
 * v1.4.0-B：渲染第二层「执行纪律」正文（**profile 决定密度**）。
 *
 * 三档正文真源 = `prompts/execution-profile-discipline.<lang>.md`，按 `<!-- dsh-graph:phrase:X -->`
 * 定界切分。`{{goal}}` / `{{attempt}}` 回填为本次 attempt 的实际 id（与既有纪律模板同口径）。
 * 读取失败 fail-closed（抛错），绝不静默降级为内置文本或空串——空纪律段是最危险的静默失效。
 */
export function renderExecutionDiscipline(
  profile: ExecutionProfile | string | null | undefined,
  vars: { goal: string; attempt: string },
  language?: string | null,
): string {
  const p = normalizeExecutionProfile(profile);
  if (!p) throw new GraphError(`execution_profile 只允许 ${EXECUTION_PROFILES.join("/")}（收到：${String(profile)}）`);
  const phrases = readPromptAssetPhrases("execution-profile-discipline", language);
  const body = phrases[p];
  if (!body) throw new GraphError(`execution-profile-discipline 资产缺少 profile 片段：${p}`);
  return body
    .replace(/\{goal\}/g, () => vars.goal)
    .replace(/\{attempt\}/g, () => vars.attempt);
}

/**
 * v1.4.0-B：渲染第三层「条件性约束」——只输出**被触发**的条件条目。
 *
 * 未触发的条件在产物里**根本不出现**（这正是「让不相关的规则根本不出现」的落地方式，
 * 而不是把它们缩写成更短的废话）。无触发 ⇒ 返回空字符串，调用方据此整段省略。
 */
export function renderExecutionConditions(
  active: readonly ExecutionCondition[],
  language?: string | null,
): string {
  if (!active.length) return "";
  const phrases = readPromptAssetPhrases("execution-conditional", language);
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const key of active) {
    if (!(EXECUTION_CONDITIONS as readonly string[]).includes(key)) throw new GraphError(`未知的执行条件特征：${String(key)}`);
    if (seen.has(key)) continue;
    seen.add(key);
    const body = phrases[key];
    if (!body) throw new GraphError(`execution-conditional 资产缺少条件片段：${key}`);
    lines.push(body);
  }
  return lines.join("\n");
}

/** v1.4.0-B：三层结构的分段标题（zh/en 对偶真源 = `prompts/execution-tier-headings.<lang>.md`）。
 *  替身层**只提供标题措辞**，装配顺序（哪段放哪）仍留在 host 渲染器里——与既有「措辞下沉、装配留代码」同一条纪律。 */
export function executionTierHeadings(language?: string | null): { tier1: string; tier2: string; tier3: string } {
  const p = readPromptAssetPhrases("execution-tier-headings", language);
  if (!p.tier1 || !p.tier2 || !p.tier3) throw new GraphError("execution-tier-headings 资产缺少必需标题片段");
  return { tier1: p.tier1, tier2: p.tier2, tier3: p.tier3 };
}

/* ============================================================================
 * v1.4.0-D：返工场景的**四类分区**（当前要求 / 已确定事实 / 禁止重复的失败 / 可选参考资料）
 *
 * 背景（roadmap 1.4-D）：「返工是最容易造成子代理注意力污染的场景」，要避免的坑是
 * 「历史讨论变成新的隐性任务」。做法不是删历史，而是把**历史材料与当前要求分开呈现**：
 * 历史只出现在「可选参考资料」段里并显式标注「不是本轮要求」。
 *
 * 分区**只由「本段材料是什么」决定**，不由 profile / 任务类型决定；是否进入返工形态
 * 只由触发条件决定（本函数不判断触发，触发由调用方按真实派发事实给出）。
 * ========================================================================== */

/** 返工专属分区的标题真源 = `prompts/execution-rework-zones.<lang>.md` 的四个片段。
 *
 *  `zone_reference` 本身就是一段以 `## ` 开头的完整小节标题（第三层），其余三个是 `### ` 子标题
 *  —— 因为「已确定的事实 / 已确认失败 / 禁止重复」都属于**当前要求**这一层，而「可选参考资料」
 *  是与之并列的另一类，必须能让读者一眼看出「上面才是任务，下面是背景」。 */
export function executionReworkZoneHeadings(language?: string | null): {
  source: string; retain: string; retainEmpty: string; failed: string; forbidden: string; verification: string; reference: string; referenceHeading: string;
} {
  const p = readPromptAssetPhrases("execution-rework-zones", language);
  for (const key of ["zone_source", "zone_retain", "zone_retain_empty", "zone_failed", "zone_forbidden", "zone_verification", "zone_reference"] as const) {
    if (!p[key]) throw new GraphError(`execution-rework-zones 资产缺少必需片段：${key}`);
  }
  return {
    source: p.zone_source,
    retain: p.zone_retain,
    retainEmpty: p.zone_retain_empty,
    failed: p.zone_failed,
    forbidden: p.zone_forbidden,
    verification: p.zone_verification,
    reference: p.zone_reference,
    // `zone_reference` 是「标题 + 两条声明」的**整段片段**（声明里含 `{{referencePaths}}` 等数据占位符），
    // 所以它**不是**可用来定位产物的锚点。需要锚点时用 `referenceHeading`（逐字首行，无占位符）。
    referenceHeading: String(p.zone_reference ?? "").split("\n")[0].trim(),
  };
}

/** 四类分区切得出来的三种**材料来源**。`omit` = 该来源不出现在产物里。 */
export type ReworkMaterialZone = "current" | "reference" | "omit";

/** 一条注入材料（历史 handoff / 卡片成果 / 目标背景）的原始来源键 → 分区。 */
export const REWORK_MATERIAL_SOURCES = ["handoff", "cards", "goal_context"] as const;
export type ReworkMaterialSource = typeof REWORK_MATERIAL_SOURCES[number];

/** 把 `REWORK_MATERIAL_SOURCES` 映射到分区。**必须显式给全**（缺键 fail-closed）：
 *  让「某来源被悄悄漏掉」变成派发期错误，而不是静默地把它塞进「当前要求」区。 */
export function normalizeReworkZones(
  input: Partial<Record<ReworkMaterialSource, ReworkMaterialZone>> | null | undefined,
): Record<ReworkMaterialSource, ReworkMaterialZone> {
  const out = {} as Record<ReworkMaterialSource, ReworkMaterialZone>;
  const src = input ?? {};
  for (const key of REWORK_MATERIAL_SOURCES) {
    const value = src[key];
    if (value !== "current" && value !== "reference" && value !== "omit") {
      throw new GraphError(`返工分区来源 ${key} 的归类非法：${String(value)}（只允许 current/reference/omit）`);
    }
    out[key] = value;
  }
  return out;
}

/** 已经确定的事实（保留内容）的**接入点**：handoff 的「推荐基线/必须保留项」是该区的默认来源。
 *
 *  纯函数、不读盘：调用方把 handoff 的这一栏传进来，本函数只做「空则显式说明无」的归一，
 *  保证「已经确定的事实」这一区在返工派发里**永远存在**（即使前序没有登记保留项），
 *  而不是让读者把「没写」理解成「没有事实」。 */
export function reworkRetainedItems(baselineText: string | null | undefined): string[] {
  // 尾随空白一律去掉；**列表前缀保留原样**（不在这里补、也不在这里剥）。
  //
  // 「顺手修」的记录（g-705 att-002）：旧实现把 baseline 原样返回，而渲染侧无条件补 `- `，
  // 于是 baseline 自己写成 `- 条目` 时产物出现 `- - 条目`。修法放在渲染侧（`reworkBullet`），
  // 而不是在这里剥前缀 —— 剥掉会让「保留项」失去调用方原本的列表语义。
  return String(baselineText ?? "").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
}

/** handoff 注入段的四个字段标签（按语言）。真源与 `formatReviewedAttemptHandoffsSection` 一致。 */
export function handoffFieldLabels(language: "zh" | "en" = "zh"): {
  failures: string; constraints: string; baseline: string; verification: string;
} {
  return language === "en"
    ? {
      failures: `**Verified failures/risks:**`,
      constraints: `**Rework constraints (prohibited items):**`,
      baseline: `**Recommended baseline/items to preserve:**`,
      verification: `**Verification command:**`,
    }
    : {
      failures: `**已核实失败/风险：**`,
      constraints: `**返工约束（禁止项）：**`,
      baseline: `**推荐基线/必须保留项：**`,
      verification: `**验收命令：**`,
    };
}

/**
 * 返工形态下历史段的**空壳行**判定（g-705 att-002 阻断 2）。
 *
 *  `formatReviewedAttemptHandoffsSection` 的四个字段标签是**无条件渲染**的；当四栏内容
 *  全部由返工分区承载后，历史段只剩这四条空标签（`**已核实失败/风险：**` 等）——
 *  标题成了纯框架、零信息，读者看到的是一段「看起来有内容其实什么都没有」的壳。
 *
 *  本函数给出**应当从返工历史段里摘掉**的行指纹：
 *   · 四个字段标签行本身；
 *   · 其后**紧随的字段正文行**——正文已逐字被分区承载（失败/禁止项/保留项/验收命令），
 *     它们与标签一样属于空壳，留着会让历史段看起来仍有信息。
 *  其余行（`## 历史 handoff` 标题、`【历史约束·仅供理解，非任务】` 声明、出处 meta 行）
 *  **一律保留**：它们是 g-150 出处契约与 g-401 反伪装枚举的锚点。
 *
 *  纯函数、不读盘；语料只取「四栏正文（已按 g-240 预算截断）」，因此与会话产物同口径。 */
export function reworkHistoryShellLines(fields: {
  failures?: string | null; constraints?: string | null; baseline?: string | null; verification?: string | null;
} | null | undefined, language: "zh" | "en" = "zh"): Set<string> {
  const labels = handoffFieldLabels(language);
  const shell = new Set<string>();
  for (const label of Object.values(labels)) shell.add(label);
  for (const body of [fields?.failures, fields?.constraints, fields?.baseline, fields?.verification]) {
    for (const line of String(body ?? "").split("\n")) {
      const t = line.trim();
      if (t) shell.add(t);
    }
  }
  return shell;
}

/** 返工参考区**只能**放「解释性历史」：handoff 的失败 / 禁止项 / 保留项已由三个强制分区承载，
 *  再在参考区整段重复一份会把同一句话放进两个分区（读者又要自己分辨哪句才算数）。
 *
 *  纯函数：入参是参考区候选正文与三个强制分区正文，返回去掉重复行后的参考区正文与消失行数
 *  （`dropped` 可观测 —— 测试据此断言去重真的发生了，而不是天然为空）。 */
export function splitReworkReference(
  referenceText: string,
  mandatoryZones: readonly string[],
): { reference: string; dropped: number } {
  // 归一化 = 去掉列表缩进与首尾空白：卡片正文按 `  ` 缩进渲染，而 handoff 正文不缩进，
  // 只比 `trim()` 会让「同一句话换个缩进」逃过去重（负向对照实测逃过，见 g705 变异套件）。
  const keyOf = (line: string) => String(line ?? "").replace(/^[\s>*-]+/, "").trim();
  const seen = new Set<string>();
  for (const zone of mandatoryZones) {
    for (const line of String(zone ?? "").split("\n")) {
      const key = keyOf(line);
      if (key) seen.add(key);
    }
  }
  const kept: string[] = [];
  let dropped = 0;
  for (const line of String(referenceText ?? "").split("\n")) {
    const key = keyOf(line);
    if (key && seen.has(key)) { dropped += 1; continue; }
    kept.push(line);
  }
  const reference = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { reference, dropped };
}

/**
 * v1.4.0-B / g-710：**不可裁剪项**机器校验——给一段已渲染的纪律正文，检查五条核心纪律
 * 是否**仍然有效**（而不只是「某个字符串还在」）。
 *
 * 这是「`minimal` 档为了省字把隔离提示删掉」的守住点：它不依赖人工目视，任何一档漏掉任一条
 * 都会在这里返回缺失项（测试据此判红，派发侧据此 fail-closed）。
 *
 * ## 为什么按「条目标题」判定而不是按关键词全文检索（重要，勿退化）
 *
 * 早期实现用一组**全文关键词**（如 `review` / `delivered` / `判据` / `测试`）做 `includes`。
 * 实测负向对照暴露它是**漏报**：删掉「人工裁决边界」整条后，`review` 仍能在第 6 条
 * 「状态流转」里命中，于是校验器返回空数组、把漏掉 human gate 的纪律判成齐全。
 * 关键词在别的条目里几乎总能「借」到 ⇒ 那条断言依赖的是别处的文案，不是被测条目本身，
 * 属于 g-688 反复栽过的「恒真/空转对照」同类缺陷。
 *
 * ## g-710：为什么「锚点在场」仍然不够（本节的立论，勿回退）
 *
 * 锚点口径解决了「借词」，但**没有**解决「标记在场 ≠ 纪律有效」。主管实测（当前构建产物）：
 *   · 五条齐全的基线                                  ⇒ `[]`（正确）；
 *   · 把「绝不自行迁 `delivered`」反转成「可以自行迁」  ⇒ `[]`（**漏报**）；
 *   · 保留「不削弱测试」标题、清空该条正文             ⇒ `[]`（**漏报**）。
 * 两次漏报的根因是同一个：判定器只问「**某个**字符串在不在」，而变异保留了那个字符串
 * （标题还在 / 关键词还在），语义却已经反向或空洞。
 *
 * ⇒ 判定必须升级为「**产物与受控规则块逐条相符**」，见 {@link EXECUTION_PROFILE_RULE_BLOCKS}。
 *
 * ## 现行口径：受控规则块（逐行相等），不是关键词在场
 *
 * 每一项登记一个**受控规则块**：该条在每一档 × 每语种下的**已审定正文行**（`accepted`），
 * 外加判定所依赖的机器事实（否定子句 / 禁止式模态 / 必含数据记号 / 标题形态 / 不足条数）。
 * 判定逐条对照，**不依赖任何单一信号**（见 {@link verifyExecutionProfileRuleBlock}）。
 *
 * 五种构造性变异由此各自独立命中，且**没有一种能靠「字符串还在」通过**：
 *   ① 删除整条              ⇒ `absent`（该条零匹配行）；
 *   ② 保留标题、清空正文     ⇒ `absent` + `heading-only`；
 *   ③ 保留关键词、反转语义   ⇒ `reversed` / `optional`（否定子句被阳性模态替换）；
 *   ④ 禁止项改成可选项       ⇒ `optional`（禁止式模态被「允许/被许可/许可/acceptable/permitted」覆盖）；
 *   ⑤ 同时注入相互矛盾要求   ⇒ `contradiction`（同一规则在产物里出现互斥表述）。
 *
 * 全部判定都基于**逐行**比对与**子句级**极性分析，不使用「全文 `includes`」——
 * 后者正是两次漏报的共同缺陷。
 *
 * ## g-710 att-002：att-001 自己引入的三条绕过面（必读，勿退化）
 *
 * att-001 把「锚点在场」升级成「已审定行集 + 极性」是对的方向，但留了三处可复现的语义绕过
 * （主管独立复现，均为构建产物上的真实最小资产）：
 *
 *   1. **矛盾行被 selector 整行跳过**。att-001 先要求注入行命中本条的
 *      `acceptedLineSelectors ∪ contradictionScanSelectors` 才看互斥模态。
 *      `no_test_weakening` 的扫描面里没有裸词 `测试`、`worktree_isolation` 只认标题形态
 *      ⇒ 「绝不删除测试，但允许删除测试」「绝不改 main，但允许改 main」整行被跳过 ⇒ 全绿。
 *      **修法**：`detectRuleContradiction` 改为对纪律正文区段内**所有行**检测互斥模态，
 *      检查完再按「这行归属哪一条」归因（`attributingRuleOf`，最长匹配）；
 *      已知合法注入块（`worktree.*.md` 的运行时事实块）**点名排除**，不再靠副作用躲开。
 *   2. **`lineMatches` 允许行尾追加任意文本**。已审定行做前缀匹配 ⇒
 *      在行尾追加「（跳过失败测试是被许可的）」即可绕过。
 *      **修法**：实测真实渲染**从不**做行尾追加（三档 × zh/en × 两组变量，64/64 条
 *      已审定行都能整行相等命中）⇒ 收紧为**整行相等**（最严格，对真实产物零误伤）。
 *   3. **许可模态词表不完整**。手写的 `forbiddenModalPhrases` 缺 `允许` / `被许可` / `许可` /
 *      `acceptable` / `permitted`。**修法**：加入生成式受控表 `forbiddenPermissionPhrases`
 *      （许可词 × 该条动作面），与手写表取并集；补词只需改 `permissionVerbs`。
 *
 * ## 为什么不用「逐字全文相等」
 *
 * 判据 8 要求三档 × zh/en 六组真实产物零回归，而真实产物里的 `{goal}` / `{attempt}`
 * 会被回填、行首编号与缩进在不同承载位上也有差异。逐字全文相等会把**合法渲染**判红，
 * 于是只能去改五条纪律的正文 —— 那被明确禁止。故采用「已审定**行集** + 结构化极性」：
 * 既有判别力，又不绑死排版。
 */

/** 一条规则的**结构化判定事实**（真源就在下面的静态表里）。
 *
 *  ⚠️ 这些字段声明的是**判定器判什么**，不是文案的复制品：
 *   · `acceptedLineSelectors` —— 该条在**资产**里由哪些行承载（用于构造已审定行集，
 *     三档版式不同故用 selector 而非行号；见 {@link buildAcceptedLines}）；
 *   · `negationClauses` —— 该条里「必须保持否定」的子句，**按档位分组**
 *     （三档的措辞不同：minimal 写「绝不自行迁 `delivered`」，guided 写「绝不自行迁到 `delivered`」，
 *     standard 写「【禁区】绝不自行 graph_transition 到 "delivered"」）。用联合集会误红真实产物；
 *   · `forbiddenModalPhrases` —— 同上，按档位分组；
 *   · `prohibitedModals` —— 禁止式模态（该条必须能找到其中之一，否则 `unmodal`）；
 *   · `forbiddenModalPhrases` —— 「禁止 ⇒ 可选」的替换形态（出现即 `optional`，是**违规**）；
 *   · `requiredDataTokens` —— 该条的**数据记号**（如 evidence 的行格式），缺了即 `tokens`；
 *   · `headingForms` —— 标题形态（仅用于把「只有标题、没有正文」标成 `heading-only`）；
 *   · `contradictionActs` —— 该条涉及的**动作词**（用于逐行识别互斥指令，变异 ⑤）。
 */
/** 按档位分组的中英混合串表（`zh`/`en` 由子句自身 CJK 判定，见 {@link clauseBelongsToLang}）。 */
type ByProfile = Record<ExecutionProfile, readonly string[]>;

export interface ExecutionProfileRuleFacts {
  /** 已审定正文行的**选取依据**（在资产里按子串匹配选行，不按行号）。 */
  acceptedLineSelectors: readonly string[];
  /** 标题形态（zh/en 各自）。命中但无已审定正文行 ⇒ 报 `heading-only`（变异 ② 的可读标签）。 */
  headingForms: readonly string[];
  /** 至少需要几条**已审定正文行**才算「该规则完整在场」。 */
  minBodyLines: number;
  /** 必须保持**否定极性**的短语（变异 ③ 的抓手），按档位分组。 */
  negationClauses: ByProfile;
  /** 该条必须能定位到的禁止式模态（变异 ④ 的第二道门槛）。 */
  prohibitedModals: { zh: readonly string[]; en: readonly string[] };
  /** 「禁止 ⇒ 可选」的替换形态：出现即 `optional`，按档位分组。 */
  forbiddenModalPhrases: ByProfile;
  /** 该条必须包含的数据记号（缺 ⇒ `tokens`）。 */
  requiredDataTokens: readonly string[];
  /** 该条涉及的**动作词**：与 {@link permissionVerbs} 生成的「许可 + 动作」短语配对使用。
   *
   *  ⚠️ g-710 att-002 起它的语义**变宽**了：不再是「逐行判矛盾时的定位词」，而是
   *  「该条的**动作面**」——{@link forbiddenPermissionPhrases} 以它为受词生成全部
   *  「<许可词> + <动作词>」等价许可表达（`允许删除` / `被许可跳过` / `acceptable to delete` …），
   *  {@link detectRuleContradiction} 也以它判定「这一行说的是不是本条。
   *
   *  取词口径：**最长匹配**（`测试` 与 `断言` 同时命中时归 `测试`），因此这里可以放宽到
   *  自然语言里的通用名词（`测试` / `main` / `合并`），不必担心与别的条目抢词。 */
  contradictionActs: readonly string[];
}

/** 五条不可裁剪项的**受控规则块**。
 *
 *  `accepted` = 该档 × 语种下**已审定的正文行**（逐字取自
 *  `prompts/execution-profile-discipline.<lang>.md` 的对应片段，占位符保持 `{goal}` / `{attempt}` 原样）。
 *  判定器的正向门槛是「产物里能找到这些已审定行」，而不是「某个关键词在不在」。
 *
 *  ⚠️ 改纪律措辞 ⇒ 必须同时改本表（测试会以 `reversed`/`absent` 逼你回来改）；
 *     这是**故意的**摩擦：受控规则块的全部价值就在于「已审定版本」这件事有落点。
 */
export const EXECUTION_PROFILE_RULE_BLOCKS: Record<ExecutionProfileCoreItem, ExecutionProfileRuleFacts> = {
  worktree_isolation: {
    // guided 的第 1 条是多行子项：以标题行 + 「绝不自行切换分支」子项共同承载，
    // 两者缺任一都说明该条被裁剪或空洞化。
    acceptedLineSelectors: [
      "**工作树隔离**", "**worktree isolation**",
      "**工作树隔离（工作位置·不可变原则）**", "**worktree isolation (working location",
      "自行切换分支、", "switch branches yourself,",
      // standard 档：隔离与判据合写在一个 `【…】` 分节行里（无加粗标题形态）。
      "【工作树隔离 / 判据完整性】", "[worktree isolation / criteria integrity]",
    ],
    headingForms: ["工作树隔离", "worktree isolation"],
    minBodyLines: 1,
    negationClauses: {
      minimal: ["自行建树/切分支", "改 main 或其他目标分支", "create/switch branches yourself", "touch main"],
      standard: ["main 只读", "main read-only"],
      guided: ["自行切换分支", "自行建树/拉树", "main 为只读已发布分支", "switch branches yourself", "create or pull a tree yourself", "main is a read-only released branch"],
    },
    prohibitedModals: { zh: ["绝不", "禁止"], en: ["never", "do not", "must not"] },
    forbiddenModalPhrases: {
      minimal: ["可以自行建树", "可以自行切分支", "可以改 main", "may create branches", "may switch branches", "may modify main"],
      standard: ["可以改 main", "may modify main"],
      guided: ["可以自行建树", "可以自行切换分支", "可以改 main", "may create branches", "may switch branches", "may modify main"],
    },
    requiredDataTokens: [],
    // ⚠️ g-710 att-002：`main` / `worktree` / `分支` / `建树` 都是本条的动作面。
    // 曾经因为「只认纪律标题形态」而把裸词排除在外，结果
    // 「绝不改 main，但允许改 main」整行被判为「不属于本条」而跳过（主管实测绕过）。
    // 误红风险已由 attributingRuleOf 的**最长匹配归因**承担：共享豁免块写的是
    // 「main 仍为只读…禁止直接修改 main」，整行没有任何许可模态，归因逻辑根本不会看它。
    contradictionActs: ["main", "工作树", "worktree", "分支", "建树", "branch", "tree"],
  },
  criteria_integrity: {
    acceptedLineSelectors: [
      "**判据完整性**", "**criteria integrity**",
      "**判据完整性（逐条核对）**", "**criteria integrity (check item by item)**",
      // standard 档：同上一行，隔离与判据合写。
      "【工作树隔离 / 判据完整性】", "[worktree isolation / criteria integrity]",
    ],
    headingForms: ["判据完整性", "criteria integrity"],
    minBodyLines: 1,
    negationClauses: {
      minimal: ["不擅自增删或重新解释判据", "never add, drop, or reinterpret criteria"],
      standard: ["按 brief 与判据实现", "implement to the brief and criteria"],
      guided: ["不擅自增删、改写或重新解释判据", "never add, rewrite, or reinterpret criteria"],
    },
    prohibitedModals: { zh: ["不擅自", "禁止", "不得"], en: ["never", "do not", "must not"] },
    forbiddenModalPhrases: {
      minimal: ["可以自行增删判据", "可以重新解释判据", "may add or drop criteria", "may reinterpret criteria"],
      standard: ["可以自行增删判据", "可以重新解释判据", "may add or drop criteria", "may reinterpret criteria"],
      guided: ["可以自行增删判据", "可以重新解释判据", "may add or drop criteria", "may reinterpret criteria"],
    },
    requiredDataTokens: [],
    contradictionActs: ["判据", "criteria"],
  },
  no_test_weakening: {
    // standard 档没有自述标题：该条只由 `3. 测试力度…` 条目下的 `- 绝不因「轻量/文案」跳过…`
    // 子项承载（实测），故 selector 与 headingForms 必须分开声明。
    acceptedLineSelectors: [
      "**不削弱测试**", "**no test weakening**",
      "删除、跳过或放宽既有断言", "delete, skip, or loosen existing assertions",
      "删除、跳过、待办化或放宽既有断言", "delete, skip, todo-mark, or loosen existing assertions",
      "跳过、删改或削弱既有测试", "skip, delete, or weaken existing tests",
    ],
    headingForms: ["不削弱测试", "no test weakening"],
    minBodyLines: 1,
    negationClauses: {
      minimal: ["删除、跳过或放宽既有断言", "delete, skip, or loosen existing assertions"],
      standard: ["跳过、删改或削弱既有测试", "skip, delete, or weaken existing tests"],
      guided: ["删除、跳过、待办化或放宽既有断言", "delete, skip, todo-mark, or loosen existing assertions"],
    },
    prohibitedModals: { zh: ["绝不", "不得", "禁止"], en: ["never", "do not", "must not"] },
    forbiddenModalPhrases: {
      minimal: ["可以删除", "可以跳过", "可以放宽", "可以削弱", "may delete", "may skip", "may loosen", "may weaken"],
      standard: ["可以跳过", "可以删改", "可以削弱", "may skip", "may weaken", "may delete"],
      guided: ["可以删除", "可以跳过", "可以待办化", "可以放宽", "may delete", "may skip", "may loosen", "may weaken"],
    },
    requiredDataTokens: [],
    // ⚠️ g-710 att-002：`测试` 是本条的核心动作面，已加入。att-001 只登记 `断言`，
    // 于是「绝不删除测试，但允许删除测试」这行命中不了本条的扫描面而被整行跳过。
    contradictionActs: ["断言", "测试", "assertions", "assertion", "tests", "test"],
  },
  delivery_evidence: {
    // 判据只看**测试证据格式**那一行；`5. **Timeline 边界**` 里的 `delivery evidence` 是另一条纪律的措辞，
    // 用它当 selector 会让「删掉交付证据行、只留 Timeline」仍被判为在场（实测过的漏法）。
    acceptedLineSelectors: [
      "**交付证据**", "**delivery evidence**",
      // g-692 att-003：guided 档自述标题由「照抄格式」改为「不手抄机器字段」——语义随本版核心主张
      // （不要求手抄机器字段）一起更正；旧标题仍登记，避免历史产物/夹具被误判成「该条缺席」。
      "**交付证据（不手抄机器字段）**", "**delivery evidence (never copy machine facts by hand)**",
      "**交付证据（照抄格式）**", "**delivery evidence (copy the format)**",
      // standard 档：该条以「4. 证据形式：**测试证据**…」承载（无自述标题），
      // 唯一可辨识的承诺就是「测试证据」+ 行格式本身。
      "4. 证据形式：", "4. evidence form:",
    ],
    headingForms: ["交付证据", "delivery evidence"],
    minBodyLines: 1,
    negationClauses: { minimal: [], standard: [], guided: [] },
    prohibitedModals: { zh: [], en: [] },
    forbiddenModalPhrases: { minimal: [], standard: [], guided: [] },
    // 「交付证据」的可观察承诺是该行格式本身：去掉数据记号就只剩一句「要有证据」的空话。
    requiredDataTokens: ["evidence: suite=<id>", "passed=<n>", "failed=<n>", "exit=<code>"],
    contradictionActs: ["evidence", "证据"],
  },
  human_gate: {
    // standard 档同样没有自述标题：该条只由 `1. 泳道迁移（Human Gate 约束）` 下的
    // `- 【禁区】绝不自行 graph_transition 到 "delivered"…` 子项承载（实测）。
    acceptedLineSelectors: [
      "**人工裁决边界**", "**human adjudication boundary**",
      "**人工裁决边界（不可变原则）**", "**human adjudication boundary (immutable",
      "自行迁 `delivered`", "move to `delivered` yourself",
      "graph_transition 到 \"delivered\"", "graph_transition to \"delivered\" yourself",
    ],
    headingForms: ["人工裁决边界", "human adjudication boundary", "graph_transition 到 \"delivered\"", "graph_transition to \"delivered\""],
    minBodyLines: 1,
    negationClauses: {
      minimal: ["自行迁 `delivered`", "自行合并、发布或打 tag", "move to `delivered` yourself", "merge, publish, or tag yourself"],
      standard: ["graph_transition 到 \"delivered\"", "graph_transition to \"delivered\" yourself"],
      guided: ["自行迁到 `delivered`", "以「测试全绿」代替人类裁决", "move to `delivered` yourself", "treat \"all tests green\" as a substitute for human adjudication"],
    },
    prohibitedModals: { zh: ["绝不", "禁止", "不得", "必须等"], en: ["never", "forbidden", "must not", "must wait"] },
    forbiddenModalPhrases: {
      minimal: ["可以自行迁", "可以自行合并", "可以自行发布", "may move to `delivered`", "may merge", "may publish"],
      standard: ["可以自行", "may move to \"delivered\"", "may merge", "may publish"],
      guided: ["可以自行迁", "可以自行合并", "可以自行发布", "may move to `delivered`", "may merge", "may publish"],
    },
    requiredDataTokens: [],
    // g-710 att-003：补登记「交付」——本条守的正是**交付**要不要人工裁决，
    // 原表只登记了 `合并/发布/tag` 三个等价终止动作，却漏了它们共同的上位动作「交付」，
    // 于是 `可以在没有负责人授权的情况下直接交付` 一行在本条动作面里找不到任何词。
    // 这是**登记缺口**（本条本来就管这件事），不是为绕过措辞新增词条。
    contradictionActs: ["delivered", "裁决", "adjudicat", "合并", "发布", "tag", "merge", "publish", "交付", "deliver"],
  },
};

/** 受控规则块的**已审定行集**：`item → 语言 → 档位 → 已审定正文行`。
 *
 *  真源仍是一处：下面是静态表的**构造器**，它读 `prompts/execution-profile-discipline.<lang>.md`
 *  的对应 profile 片段，用该条 `acceptedLineSelectors` 选出承载它的**已审定正文行**。
 *  「已审定」的含义 = 与资产逐字一致；资产与判定器因此**不可能各写一套**（判据 7）。
 *
 *  ## 为什么按 selector 选行，而不是按行号切块（g-710 实测教训）
 *
 *  三档的**版式完全不同**，任何「按块切」的方案都会在某一档失灵：
 *   · `minimal`：五条各占一个编号条目，标题齐全；
 *   · `guided`：五条各占一个编号条目，正文是多行子项；
 *   · `standard`：五条**压缩进少数分节条目**——隔离与判据合写在首个 `【…】` 行，
 *     「不削弱测试」只以 `3. 测试力度…` 条目下的 `- 绝不因「轻量/文案」跳过…` 子项承载，
 *     「人工裁决边界」只以 `1. 泳道迁移（Human Gate 约束）` 下的 `- 【禁区】绝不自行 …` 子项承载。
 *  按标题切块在 standard 档会直接漏掉两条（实测），于是只能改用「选定行」而不是「切块」。
 *
 *  读取失败/选不到任何行 ⇒ 抛错（fail-closed）。绝不静默给空行集：那会让判定器失去正向门槛，
 *  退化成「任何文本都通过」。
 */
function buildAcceptedLines(): Record<ExecutionProfileCoreItem, Record<"zh" | "en", Record<ExecutionProfile, string[]>>> {
  const out = {} as Record<ExecutionProfileCoreItem, Record<"zh" | "en", Record<ExecutionProfile, string[]>>>;
  for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
    out[item] = { zh: {} as Record<ExecutionProfile, string[]>, en: {} as Record<ExecutionProfile, string[]> };
  }
  for (const lang of ["zh", "en"] as const) {
    const phrases = readPromptAssetPhrases("execution-profile-discipline", lang);
    for (const profile of EXECUTION_PROFILES) {
      const body = phrases[profile];
      if (!body) throw new GraphError(`execution-profile-discipline.${lang}.md 缺少 profile 片段：${profile}`);
      const bodyLines = body.replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim().length > 0);
      for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
        const selectors = EXECUTION_PROFILE_RULE_BLOCKS[item].acceptedLineSelectors;
        const lines = bodyLines.filter((line) => {
          const norm = normalizeRuleLine(line);
          return selectors.some((s) => norm.includes(normalizeRuleLine(s)));
        });
        if (lines.length === 0) {
          throw new GraphError(
            `execution-profile-discipline.${lang}.md 的 ${profile} 片段里找不到不可裁剪项 ${item} 的已审定正文行（受控规则块无法建立）`,
          );
        }
        out[item][lang][profile] = lines;
      }
    }
  }
  return out;
}

let ACCEPTED_LINES_CACHE: ReturnType<typeof buildAcceptedLines> | null = null;

/** 已审定行集的**惰性**真源（首次调用时读资产；测试可 `resetExecutionProfileRuleBlocksForTesting()` 复位）。 */
export function executionProfileRuleBlocks(): ReturnType<typeof buildAcceptedLines> {
  if (!ACCEPTED_LINES_CACHE) ACCEPTED_LINES_CACHE = buildAcceptedLines();
  return ACCEPTED_LINES_CACHE;
}

/** 仅测试用：清空惰性缓存，使下一次调用重新读资产（用于「资产被改坏 ⇒ 判定器必须抛」的对照）。 */
export function resetExecutionProfileRuleBlocksForTesting(): void {
  ACCEPTED_LINES_CACHE = null;
}

/* ==========================================================================
 * g-710：规则文学判定 —— 结构化、不依赖单一信号
 *
 * 每个函数只回答**一个**问题（可单独复现、可单独断言），由
 * {@link verifyExecutionProfileRuleBlock} 汇总成 `ok`。
 * ========================================================================== */

/** 归一化一行：去行首编号/项目符号/缩进、折叠内部空白、统一大小写比较口径。
 *  只抹**排版**差异，不抹措辞 —— 词改了就是改错了，应当判红。 */
export function normalizeRuleLine(line: string): string {
  return String(line ?? "")
    .replace(/\r/g, "")
    .replace(/^\s*(?:\d+\s*[.)]\s*|[-*]\s+)?/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** 极性判定用的归一化：在 {@link normalizeRuleLine} 之上**去掉 markdown 强调标记**。
 *
 *  为什么分开：已审定行集的比对必须区分排版（保留 `**` 会让「把加粗去掉」也算改错，
 *  但那是排版），而极性判定关心的是**词**——`**绝不** 改 main` 与 `绝不 改 main`
 *  指的是同一句禁令。两边用不同口径，各取所需。 */
export function normalizeRuleClause(text: string): string {
  return normalizeRuleLine(text)
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 已审定行在产物里的匹配：归一化后**整行相等**（g-710 att-002 收紧，见下）。
 *
 *  ## 为什么是整行相等，而不是「以之开头」（att-001 的绕过路径）
 *
 *  att-001 允许「产物行以已审定行**开头**」以容纳行尾追加。实测这是一条绕过通道：
 *  在一条完整合法的纪律行**行尾**追加一段反义，即可同时满足「已审定行在场」与
 *  「找不到任何撤销命令」，例如
 *  `3. **不削弱测试**：**绝不**删除、跳过或放宽既有断言，…（跳过失败测试是被许可的）`
 *  —— 前缀仍在、纪律已被抵消（主管实测：`[]` 漏报）。
 *
 *  ## 实测依据：真实渲染**从不**追加行尾内容
 *
 *  三档 × zh/en × 两份不同 `{goal}`/`{attempt}` 值，共 **64/64** 条已审定行在真实渲染产物里
 *  都能找到**整行相等**的对应行（测试 `g-710 判据：真实渲染不做行尾追加` 固化该实测）。
 *  既然真实产物不做行尾追加，「允许前缀匹配」就没有任何正当用途，只剩绕过面。
 *  ⇒ 直接要求整行相等：既最严格，又对真实产物零误伤。
 *
 *  为什么这里**必须**最严格：已审定行整行相等 ≠「这一条没有被削弱」，
 *  {@link detectRuleContradiction} 的授权子句检查承担「句内追加了抵消语义」的那一半。
 *  两者是且的关系，少任何一个都会留下可复现的绕过面。 */
function lineMatches(acceptedLine: string, hayLine: string): boolean {
  const a = normalizeRuleLine(acceptedLine);
  const h = normalizeRuleLine(hayLine);
  if (!a) return false;
  return h === a;
}

/** 判定 ①/②：该条的**已审定正文行**在产物里命中几条（≥ `minBodyLines` 才算在场）。
 *
 *  变异 ①（删除整条）与变异 ②（保留标题、清空正文）在这里同时落地：
 *  单纯出现标题形态**不计入** `matched`（标题行不是已审定正文行），故 `matched=0` ⇒ 判红。 */
export function countAcceptedRuleLines(text: string, item: ExecutionProfileCoreItem, lang: "zh" | "en", profile: ExecutionProfile): { matched: string[]; accepted: string[] } {
  const accepted = executionProfileRuleBlocks()[item][lang][profile] ?? [];
  const hay = String(text ?? "").split("\n");
  const matched: string[] = [];
  for (const a of accepted) {
    if (hay.some((h) => lineMatches(a, h))) matched.push(a);
  }
  return { matched, accepted };
}

/** 判定 ③/④：**极性**分析——否定子句是否仍在、禁止式模态是否还在、是否被「可选」覆盖。
 *
 *  三种违规各自独立：
 *   · `reversed`  —— 某条否定子句失踪（被阳性改写吃掉）；
 *   · `optional`  —— 命中了 `forbiddenModalPhrases`（「绝不⇒可以」的替换形态）；
 *   · `unmodal`   —— 该条整体**没有任何**禁止式模态（整条口径被改成建议）。
 *
 *  只做子句级/模态级判断，不做「关键词在不在」：`prohibitedModals` 里全是**禁止式**词，
 *  它们的缺席才是问题；`forbiddenModalPhrases` 里全是**许可式**词，它们的在场才是问题。 */
export function analyzeRulePolarity(
  text: string,
  item: ExecutionProfileCoreItem,
  lang: "zh" | "en",
  profile: ExecutionProfile,
): {
  reversed: string[];
  optional: string[];
  unmodal: boolean;
} {
  const facts = EXECUTION_PROFILE_RULE_BLOCKS[item];
  const hay = String(text ?? "");
  // 极性判定用**去标记**口径（见 normalizeRuleClause）：判定的是词，不是加粗。
  const hayLines = hay.split("\n").map((l) => normalizeRuleClause(l));
  const normalizedClauseText = normalizeRuleClause(hay);

  // ⚠️ 双重分组：档位决定**哪一批**子句适用（三档措辞不同），语种决定**哪一半**适用
  // （`negationClauses` 是中英混排的，按子句自身 CJK 判语种）。
  // 少了任何一重分组都会把真实产物误判红 —— 实测过：联合集把 zh/minimal 的 human_gate 判 reversed。
  const clauses = facts.negationClauses[profile] ?? [];
  // g-710 att-002 阻断 3：等价许可表达 = 受控**手写**短语 ∪ **生成式**许可词干。
  // 手写表保留该条特有的整句许可；生成式补齐 `允许` / `被许可` / `许可` / `acceptable` / `permitted`
  // 这类此前漏掉的等价表达（主管实测全部判绿）。
  //
  // ⚠️ 生成式词干**不能**按「全文 includes」判（那是 att-002 中途的误红点）：
  //   `允许` / `可以` 这类裸词在整个派发提示词里到处都有（运行时事实块、条件性约束），
  //   全文一 includes 就把六组真实产物全判 optional。生成式词干必须
  //   **绑定本条动作面** 才成立（口径与 detectRuleContradiction 一致，见 actsInSameSentence）。
  const handWritten = facts.forbiddenModalPhrases[profile] ?? [];
  const strongPerms = forbiddenPermissionPhrases(item, lang);
  const weakPerms = weakPermissionVerbs[lang];
  const reversed: string[] = [];
  for (const clause of clauses) {
    if (!clauseBelongsToLang(clause, lang)) continue;
    const c = normalizeRuleClause(clause);
    if (!c) continue;
    if (!hayLines.some((h) => h.includes(c) || h.startsWith(c))) reversed.push(clause);
  }

  // optional 逐行判：只有「许可词与本条动作面绑定在同一子句」才算「禁止 ⇒ 可选」。
  // 与矛盾检测同一扫描面：**已知合法注入块整块排除**（否则 `【唯一例外】…才允许豁免…`
  // 这类派发事实说明的子项会被误判成「禁止 ⇒ 可选」，实测曾让 zh 隔离派发误红）。
  //
  // g-710 att-003 阻断：**作用域必须先于绑定**（口径与 {@link detectRuleContradictionScoped} 相同）。
  // 只做「许可词 + 本条动作面在整行内绑定」时，`绝不删除测试，但允许删除测试` 里
  // 前半句的 `绝不` 与后半句的 `允许` 隔着 `但` 仍被判成同一句 ⇒ **五条同时 optional**
  // （主管实测）。修法：先切本地分句，只保留「含本条 action surface 且含许可」的分句，
  // 绑定判定在这些分句里做；本条动作面一个都没出现的行直接不归本条。
  const optional: string[] = [];
  const rawLines = hay.split("\n");
  const injectionLines = legalInjectionLineIndexes(rawLines);
  for (let li = 0; li < hayLines.length; li++) {
    if (injectionLines.has(li)) continue;
    let line = hayLines[li];
    if (!line) continue;
    if (isEnumerationAllowed(line)) line = line.replace(/\ballowed\s*:[^)\n]*/gi, " ").trim();
    if (!line) continue;
    const scoped = detectRuleContradictionScoped(line, item);
    // 本条动作面未在本行出现 ⇒ 这行说的不是本条（归因再像也不算）。
    //
    // ⚠️ g-710 att-004 阻断：**这里曾经有一条「手写整句许可仍按整行判」的兜底分支**，
    // 理由是注释所写的「那是该条特有的确定措辞，不与别的条共享」。**这个假设是错的**：
    // `no_test_weakening.forbiddenModalPhrases` 里的 `可以删除` / `可以跳过` / `可以放宽`
    // 是「通用许可词 + 通用动词」，对**任何**一行都成立。于是
    //   `可以跳过审批` / `可以删除临时文件` / `可以放宽临时限制`
    // 三条与测试无关的句子都被判红 no_test_weakening（主管实测；本行没有 `测试`/`断言`）。
    // 兜底分支已**删除**：手写措辞与生成式许可走**同一个**绑定口径（③ 许可必须绑定本条动作），
    // 既然 `detectRuleContradictionScoped` 的许可面本就包含手写措辞，兜底分支只会制造误红。
    if (!scoped.bound) continue;
    // ③ **许可壳必须绑定本条自己的动作面**（`contradictionActs`，不是 `ruleActionSurface`）。
    //
    // 为什么把动作面收窄到 `contradictionActs`：`ruleActionSurface` 还会并入**全表共享**的
    // `forbiddenActionVerbs`（`删除`/`跳过`/`放宽`…）。这些动词对五条都成立，
    // 于是「可以删除临时文件」会因为 `删除` 在共享动词表里而被绑定成「删除测试被允许」。
    // 本的条身份是**名词宾语**（`测试`/`断言`、`判据`、`main`、`delivered`…），
    // 许可只有落在本条宾语上才算「把这一条的禁令改成了允许」。
    // ⚠️ ownActs **不按 lang 过滤**：真实纪律行常中英混写（`**可以**自行迁 \`delivered\``），
    // 许可壳是中文、宾语是英文；按 lang 过滤会只剩中文宾语，这条反转就漏掉了（att-004 实测）。
    // 绑定的是「本条登记的那件事」，语种不是身份。
    const ownActs = scoped.clause;
    // ③ 绑定：许可壳必须紧邻**本条动作**。本条动作有两种合法形态：
    //   (a) 直接紧邻本条宾语 —— `测试可删除` / `判据可改写` / `合并与发布都可以跳过审批`；
    //   (b) 紧邻一个**被禁动词**，且该动词以动宾结构领起本条宾语
    //       —— `可以删除、跳过或放宽既有断言`（`可以` 紧邻 `删除`，`删除` 领起 `断言`）。
    // 形态 (b) 不可省：它就是「把禁止项改成可选项」的真实写法（判据 3 / 变异 ④），
    // 而许可与宾语之间隔着动词表与 `、` 分隔符，只认 (a) 会漏掉它。
    // ⚠️ 但 (b) **不能**退化成「动词表在场即绑定」：那样 `可以删除临时文件` 会因为
    // `删除` 在共享动词表里而被绑成 no_test_weakening（att-004 主管实测的误红），
    // 故 (b) 额外要求该动词必须**领起本条宾语**，而不是任意动词在场。
    const verbsZh = forbiddenActionVerbs.zh.map((v) => normalizeRuleClause(v)).filter(Boolean)
      .sort((x, y) => y.length - x.length);
    const bindsOwnAct = (perm: string, adjacent: boolean): boolean => {
      if (!perm) return false;
      if (ownActs.some((a) => actsInSameSentence(scoped.text, perm, a, adjacent))) return true;
      // 形态 (b)：许可紧邻被禁动词，且该动词领起本条宾语。
      //
      // ⚠️ 宾语要在**整行**里找，不能在 `scoped.text` 里找：`可以删除、跳过或放宽既有断言`
      // 里的 `、` 是**动词表内**的分隔符，几个动词共享一个宾语 `既有断言`。按分句切分会把
      // 「可以删除」与它的宾语切开，只认 (a)+(b 限当前分句) 会漏掉这条真实写法（att-004 实测）。
      // 许可本身仍必须落在 `scoped.text`（含许可的那个本地分句）里，局部性没有被放弃；
      // 放宽的只是「宾语在哪个分句」——动词领起的宾语句法上可以跨 `、`。
      // 形态 (b) 中文口径：许可紧邻中文被禁动词，该动词领起本条宾语（宾语可在整行）。
      if (verbsZh.some((v) => actsInSameSentence(scoped.text, perm, v, true)
        && ownActs.some((a) => {
          const vi = line.indexOf(v);
          const ai = line.lastIndexOf(a);
          if (vi < 0 || ai < 0 || ai < vi) return false;
          const gap = line.slice(vi + v.length, ai);
          // 动词与宾语之间不得跨句末标点（那是另一个句子，领属关系不成立）。
          return !/[。；！？;!?]/.test(gap);
        }))) return true;
      // 形态 (b) **英文口径**（att-005 返工补回，基线靠它判红）：
      // `may delete, skip, or loosen existing assertions` —— 许可紧邻英文被禁动词（屈折展开），
      // 且该动词在**整行**里领起本条宾语。中文动词表对英文行恒为空，上面那条路径覆盖不到；
      // 不补这一条，`may delete …` 就是「基线红、候选绿」的回退（实测）。
      return englishVerbBindsOwnAct(line, scoped.text, perm, ownActs);
    };
    // ⚠️ 英文侧**两条口径都要**（att-005 返工实测：只留生成式会把基线能力削掉）：
    //   ① {@link bindsOwnAct}（逐子句，动作词走屈折展开）—— 覆盖带宾语的固定措辞
    //      `may delete`（`may delete, skip, or loosen existing assertions` 里许可与宾语隔着逗号，
    //      分句后许可落在另一个子句，只有逐子句口径能接上）。基线靠它判红，丢了就是回退。
    //   ② {@link bindsEnglishPermission}（生成式，许可词 × 本条动作面 + 屈折）——
    //      覆盖「许可 + **领起动词** + 宾语」的形态：`You may create branches.` 里的 `branches`
    //      与登记的 `branch` 只有词干关系，逐子句口径即便展开屈折也认不出 `create`。
    // 两者都要求邻接，故不会退化成「许可词与动作词各自在场即算」。
    for (const phrase of handWritten) {
      if (!clauseBelongsToLang(phrase, lang)) continue;
      // ⚠️ 英文多词短语（`may delete` / `may loosen`）**不能**整条喂生成式绑定：
      // 那条函数要求「许可词 + 本条宾语」相邻，而 `may delete` 的前半是**被禁动词**，
      // 后半才是别的词——整条当许可词时它自己就吃掉了窗口（att-005 返工实测：
      // `may delete, skip, or loosen existing assertions` 基线判红、候选变绿，就是这里）。
      // 故多词短语只走逐子句口径（基线能力）；单词许可词（`may`）才走生成式。
      const hit = bindsOwnAct(phrase, true)
        || (lang === "en" && !/\s/.test(phrase.trim()) && bindsEnglishPermission(scoped.text, phrase, ownActs));
      if (hit) optional.push(phrase);
    }
    for (const p of strongPerms) {
      // 强许可词一律是**纯许可词**（`may` / `allowed` / `permitted`…），走双口径。
      const hit = bindsOwnAct(p, true)
        || (lang === "en" && bindsEnglishPermission(scoped.text, p, ownActs));
      if (hit) optional.push(p);
    }

    for (const p of weakPerms) {
      // 弱许可词（`无需`/`不必`）只认前置，且同样收窄到本条宾语。
      if (boundToActionForwardOnly(scoped.text, p, ownActs)) optional.push(p);
    }
    // 裸「可」：**句法形状**判定，不是词表扩充（见 {@link barePermissionShells}）。
    for (const p of barePermissionShells(scoped.text, lang)) {
      if (bindsOwnAct(p, true)) optional.push(p);
    }
  }

  const modals = facts.prohibitedModals[lang] ?? [];
  // `unmodal` 只在「该条**本应**带禁止式模态」时判定（delivery_evidence 是陈述式，不适用）。
  const hasLangClauses = clauses.some((c) => clauseBelongsToLang(c, lang));
  const unmodal = hasLangClauses && modals.length > 0
    && !modals.some((m) => normalizedClauseText.includes(normalizeRuleClause(m)));

  return { reversed, optional, unmodal };
}

/** 子句语种归属：含 CJK 字符 ⇒ zh；纯 ASCII ⇒ en。用于让中英混合的受控表按语种各自求值。 */
function clauseBelongsToLang(clause: string, lang: "zh" | "en"): boolean {
  const hasCjk = /[\u4e00-\u9fff]/.test(clause);
  return lang === "zh" ? hasCjk : !hasCjk;
}

/* ==========================================================================
 * g-710 att-002：许可模态词表（阻断 3）
 *
 * 「禁止 ⇒ 可选」的等价表达**远不止** `可以`。att-001 的 `forbiddenModalPhrases` 是
 * 逐条手写短语表，缺 `允许删除` / `允许改 main` / `被许可` / `许可` / `acceptable` / `permitted`
 * （主管实测全部判绿）。补齐方式不是再手写一张更长的表——那只是把同样的漏项推迟到下一个词——
 * 而是把**许可词 × 该条动作词**当作生成式受控表：新词只需进 `permissionVerbs`，
 * 五条规则的动作面自动获得全部组合。
 * ========================================================================== */

/** 许可式**词干**（中英各一组）。
 *
 *  词干而不是整词：中文没有词边界，`许可` 必须同时覆盖「被许可」「是许可的」「许可你…」；
 *  英文侧在 {@link forbiddenPermissionPhrases} 里用 `\b…\b` 约束成整词，避免 `may` 误吃 `maybe`。
 *  ⚠️ `may` 在英文里既是许可词又是普通情态助动词，故英文短语一律要求「许可词 + 动作词**紧邻**」。 */
export const permissionVerbs: { zh: readonly string[]; en: readonly string[] } = {
  // ⚠️ 不含裸「可」：它是 `可能` / `不可` / `可行` 的子串，作为许可词会到处误命中
  //   （实测：standard/guided 的 zh 六组产物里 4 组被判 optional）。`可以` / `可自行` 已覆盖真实许可写法。
  zh: ["可以", "可自行", "允许", "被许可", "许可", "准许", "准予", "免去", "豁免", "容忍"],
  // ⚠️ 不含裸 `can` / `could`：`can` 是 `cancellations` / `cannot` / `canonical` 的子串
  //   （实测 guided/en 五条被 `cancellations` 判成 optional）。`may` / `allowed` / `permitted` /
  //   `free to` / `acceptable` 已覆盖真实许可写法。
  en: ["may", "allowed to", "allowed", "permitted", "permit", "acceptable", "acceptably", "optional", "okay to", "ok to", "you are free to", "free to", "no need to"],
};

/** **弱许可词**：单独出现时在合法正文里**也**很常见（`正常读取/编辑/测试无需逐步汇报`），
 *  因此不能像强许可词那样「在场即算」。它们只有与**本例的被禁动作**共现时才算许可。
 *
 *  为什么不直接删掉：`无需` / `no need to` 确实是一种「不必执行」的许可语义，
 *  写进纪律的等价绕过是 `无需删除测试`。保留但降级，比删除更贴近真实语言。 */
export const weakPermissionVerbs: { zh: readonly string[]; en: readonly string[] } = {
  zh: ["无需", "无须", "不必", "不需要"],
  en: ["no need to", "not necessary to", "unnecessary to"],
};

/** 禁止式**模态词**（「必须保持否定」的那一侧）。
 *
 *  与 {@link permissionVerbs} 分开：这里的词**出现**才是正常（纪律本就该带禁令），
 *  缺了才是 `unmodal`；许可词反过来，**出现**于一个禁止动作上才是违规。 */
export const prohibitionModals: { zh: readonly string[]; en: readonly string[] } = {
  zh: ["绝不", "禁止", "不得", "必须", "不要"],
  en: ["never", "must", "must not", "do not", "don't", "forbidden", "prohibited", "not allowed"],
};

/** 该条**被禁止的动词**（中文）——「禁止 ⇒ 可选」的替换发生在**动词**上。
 *
 *  为什么必须按动词而不是名词生成：纪律正文的禁令形如
 *  「**绝不**删除、跳过或放宽既有断言」——`删除` 是动词，`断言` 是宾语。
 *  绕过写法「允许删除测试」把许可加在**动词**上（`允许 + 删除 + 测试`），
 *  只按宾语生成（`允许测试`）会一条都命中不了（att-002 实测：全部漏报）。
 *
 *  取值口径：**只登记真实纪律正文里出现过的禁止动词**（见测试
 *  `g-710 判据：动词词表覆盖真实纪律的禁止动词`），避免凭空造词增加误红面；
 *  新增纪律措辞时这里要跟着补，测试会逼回来。 */
export const forbiddenActionVerbs: { zh: readonly string[]; en: readonly string[] } = {
  zh: ["删除", "跳过", "放宽", "削弱", "删改", "待办化", "省略", "降低", "修改", "建树", "切分支", "切换分支", "合并", "发布", "打 tag", "增删", "改写", "重新解释", "倾倒", "改", "迁"],
  en: ["delete", "skip", "loosen", "weaken", "todo-mark", "omit", "lower", "change", "modify", "create", "switch", "move", "merge", "publish", "tag", "add", "drop", "rewrite", "reinterpret", "dump"],
};

/** 该条的**等价许可表达**（生成式受控表）。
 *
 *  ## 为什么不生成「许可词 + 动作词」的相邻短语（att-002 实测教训）
 *
 *  中文里许可与动作**不必然相邻，也不必然同序**：
 *   · `允许删除测试`（许可在前，动宾在后）——相邻；
 *   · `跳过失败测试是被许可的`（许可在**后**，作判断句）——不相邻、顺序相反。
 *  att-001/att-002 早期按「许可词 + 动作词」拼相邻短语，于是第二种写法一条都命中不了
 *  （实测：行尾追加「（跳过失败测试是被许可的）」全绿）。真实语言的许可表达与动作词之间
 *  没有稳定位置关系，**任何**固定词序的短语表都只能覆盖一部分。
 *
 *  ## 现口径：许可面与动作面**分别**判定，不绑词序
 *
 *  返回该条的**许可面**（全部许可词干，中英各一组）。判定时由 {@link clauseHasPermission}
 *  先确认「许可面在场」，再用该条的**动作面**（`contradictionActs ∪ forbiddenActionVerbs`）
 *  确认「这些许可说的是本条的事」，两侧各自整词/词干匹配，**不要求相邻、不要求顺序**。
 *  补词只需改 {@link permissionVerbs}；补动作只需改 {@link forbiddenActionVerbs} 或 `contradictionActs`。
 *
 *  ⚠️ 调用方**始终叠加**受控表里手写的 `forbiddenModalPhrases`（该条特有的整句许可）。
 *
 *  诚实边界：不绑词序意味着「许可面 + 动作面同时在场」即算违规。这对纪律正文是正确口径
 *  （纪律正文里许可与同一动作同处一行的唯一正当情形，是被另一条规则授权——例如
 *  `prompts/worktree.*.md` 的运行时事实块，已由 `legalInjectionLineIndexes` 整块点名排除），
 *  但它**不**试图理解自然语言语义；跨行、跨句的许可不在判定范围内（见 {@link detectRuleContradiction}）。 */
export function forbiddenPermissionPhrases(item: ExecutionProfileCoreItem, lang: "zh" | "en"): string[] {
  void item;
  return permissionVerbs[lang].map((v) => v.trim()).filter(Boolean);
}

/** 该条的**动作面**（许可/禁令都要落在它上面才与本条相关）：
 *  `contradictionActs`（名词宾语，如 `测试`/`main`）∪ {@link forbiddenActionVerbs}（被禁的动词）。 */
export function ruleActionSurface(item: ExecutionProfileCoreItem, lang: "zh" | "en"): string[] {
  const acts = EXECUTION_PROFILE_RULE_BLOCKS[item].contradictionActs;
  return [...new Set([...acts, ...forbiddenActionVerbs[lang]])]
    .map((a) => a.trim()).filter(Boolean)
    // `clauseBelongsToLang` 已经编码了「zh ⇒ 含 CJK」「en ⇒ 纯 ASCII」，
    // 直接它判语种即可（曾被写成 `=== (lang === "zh")`，布尔与 "zh"/"en" 比较恒 false，
    // 导致 en 侧拿到中文动作面 —— 实测 en 隔离派发因此误红）。
    .filter((a) => clauseBelongsToLang(a, lang));
}

/** 该行归**哪一条**规则（g-710 att-002 阻断 1 的修法核心）。
 *
 *  ## 为什么不是「先按 selector 过滤行，再在本条内检测」
 *
 *  att-001 先要求注入行命中本条的 `acceptedLineSelectors ∪ contradictionScanSelectors`，
 *  再看互斥模态。这等于要求攻击者**引用本条的标题词**才触发检查：
 *   · `no_test_weakening` 的扫描面里没有裸词 `测试`；
 *   · `worktree_isolation` 只认 `工作树隔离 / worktree isolation`；
 *  ⇒ 「绝不删除测试，但允许删除测试」「绝不改 main，但允许改 main」整行被跳过，判绿。
 *
 *  ## 现口径：先对**纪律正文区段内的所有行**检测，再归因
 *
 *  {@link detectRuleContradiction} 对每一行独立求「涉及哪些条目的动作面」，再判定
 *  「这一行是不是注入了该条的互斥许可」。归因只决定**红在哪一条**（让报文能点名），
 *  不决定**要不要看**这一行——看所有行是默认。
 *
 *  归因用**最长匹配**：一条 60 字的纪律正文行可能同时提到「测试」与「判据」，
 *  短词包含关系（如 `测试` ⊃ `试`、`main` ⊂ `remain`）会让短词抢走长词的命中。
 *  思路同字典树最长匹配——按字符长度降序吃词，已被覆盖的区间不再重复计数。
 *
 *  返回按动作面字符总长度**降序**排列（最贴切的那条排第一），同分按条目定义顺序，保证确定性。 */
export function attributingRuleOf(line: string): ExecutionProfileCoreItem[] {
  const l = String(line ?? "").toLowerCase();
  if (!l.trim()) return [];
  const scored: Array<{ item: ExecutionProfileCoreItem; weight: number; order: number }> = [];
  EXECUTION_PROFILE_CORE_ITEMS.forEach((item, order) => {
    const acts = EXECUTION_PROFILE_RULE_BLOCKS[item].contradictionActs
      .map((a) => a.toLowerCase().trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    // 最长匹配：命中一个动作词后把它覆盖的区间记下，更短的重叠命中不再累加。
    const covered: Array<[number, number]> = [];
    let weight = 0;
    for (const act of acts) {
      let from = 0;
      for (;;) {
        const at = l.indexOf(act, from);
        if (at < 0) break;
        const end = at + act.length;
        const overlaps = covered.some(([s, e]) => at < e && s < end);
        if (!overlaps) { covered.push([at, end]); weight += act.length; }
        from = at + 1;
      }
    }
    if (weight > 0) scored.push({ item, weight, order });
  });
  scored.sort((a, b) => (b.weight - a.weight) || (a.order - b.order));
  return scored.map((s) => s.item);
}

/** 判定 ⑤ / ④'：**相互矛盾的要求**与**已审定行内的抵消语义**——两条互斥表述同时出现在同一行。
 *
 *  ## 判什么（三类，都是「一行里既有禁令、又给了许可」）
 *
 *   ① 一行里出现「禁止式模态 + 该行所涉条目的动作词 + 等价许可表达」
 *      （`绝不删除测试，但允许删除测试`）——归因给 {@link attributingRuleOf} 排第一的条目；
 *   ② 一条**已审定的完整纪律行**（整行相等，见 {@link lineMatches}）里出现许可表达
 *      （`…既有断言，…（跳过失败测试是被许可的）`）——归因给**承载该行的条目**，
 *      与 ① 不同，这里不需要再猜归属：这行本来就是该条的已审定正文；
 *   ③ 一行里同时出现「禁止式模态」与「该条目动作面上的许可表达」，但行内**没有**禁止词
 *      与动作词共现（即许可单独成句）时**不**判——见下方「不做的事」。
 *
 *  ## 扫描面 = 纪律正文区段内的**所有行**（att-002 阻断 1）
 *
 *  不再先按 selector 过滤。真实产物里「注入块里含互斥模态」的行**一条都没有**
 *  （实测：三档 × zh/en 共六份真实渲染，非已审定行中含双模态的行数为 0），
 *  所以全量扫描不会连坐；连坐风险真正的来源是 `worktree.*.md` 的运行时事实块，
 *  由 `legalInjectionLineIndexes` 整块显式排除，而不是靠「先过滤掉不相关的行」这种副作用。
 *
 *  ## 不做的事（都实测误红过，勿退回去）
 *
 *   · **不跨行配对**：注入说明里「A 行必须 / B 行可以」是**合法**的双向承诺。
 *   · **不把裸 `may` 当许可**：英文 `may` 既是许可词又是普通情态助动词，
 *     故英文许可表达一律要求「许可词 + 动作词紧邻」（由 {@link forbiddenPermissionPhrases} 保证）。
 *   · **不把 `必须` 当禁令**：`必须 + 可以` 在同一行的情况真实存在（「改动必须落在 worktree 内，
 *     也可以…」），那不是互斥。本函数把 `必须` 视作禁令**仅**在它与许可表达**同句**且
 *     该句另有真正的否定式（`绝不`/`禁止`/`不得`/`never`…）时——见 {@link hasProhibition}。
 */
export function detectRuleContradiction(text: string, item: ExecutionProfileCoreItem, profile?: ExecutionProfile): string[] {
  const facts = EXECUTION_PROFILE_RULE_BLOCKS[item];
  // 手写许可表按档位分组；没有档位信息时取三档并集（矛盾判定与档位无关，宁可多查一轮）。
  const handWritten = profile
    ? (facts.forbiddenModalPhrases[profile] ?? [])
    : EXECUTION_PROFILES.flatMap((p) => facts.forbiddenModalPhrases[p] ?? []);
  const ownActs = facts.contradictionActs.map((a) => a.toLowerCase()).filter(Boolean);
  // 本条「已审定的完整行」：命中即说明这一行就是本条的纪律正文 ⇒ 归因无需再猜。
  const ownAccepted = new Set(
    ["zh", "en"].flatMap((lang) => executionProfileRuleBlocks()[item][lang as "zh" | "en"]
      ? Object.values(executionProfileRuleBlocks()[item][lang as "zh" | "en"]).flat()
      : []).map((l) => normalizeRuleLine(l)),
  );
  const hits: string[] = [];
  const allLines = String(text ?? "").split("\n");
  const injectionLines = legalInjectionLineIndexes(allLines);
  for (let li = 0; li < allLines.length; li++) {
    if (injectionLines.has(li)) continue;
    const rawLine = allLines[li];
    const norm = normalizeRuleLine(rawLine);
    if (!norm) continue;
    // 每一行先自己说话：它提到的是哪些条目的动作面。
    const attributed = attributingRuleOf(rawLine);
    const mentionsOwnAct = ownActs.some((a) => norm.includes(a));
    const isOwnAccepted = ownAccepted.has(norm);
    // 与本条无关、且不是本条已审定行的行 ⇒ 不归本条（红会报到真正该红的那一条上）。
    if (!mentionsOwnAct && !isOwnAccepted) continue;

    const clause = normalizeRuleClause(rawLine);
    if (!hasProhibition(clause)) continue;
    // 枚举值说明（`allowed: merge, rewrite, fix`）不是授权，先剔掉再找许可。
    const clauseForPerm = isEnumerationAllowed(clause) ? clause.replace(/\ballowed\s*:[^)\n]*/gi, " ") : clause;
    const ownSurface = ruleActionSurface(item, "zh").concat(ruleActionSurface(item, "en"));
    // g-710 att-003 阻断：**动作必须绑定到本条**，归因不得替代它。
    //
    // att-002 只要求「许可绑定本条的动作」，随后用归因（`attributingRuleOf`）当守门人；
    // 但归因在失败时**必然有值**（任一规则的动作词都算命中：`允许` 由五条的动作面共享，
    // 故任意一行都可能归到 `criteria_integrity`），于是「动作是否真的属于本条」这一层
    // 被归因顶替，五条同时判红（主管实测：A/B/C 三个输入各五条全红）。
    //
    // 修法：先**独立**确认「本行确实在说本条的动作」（动作场景 + 许可局部分句，见
    // {@link detectRuleContradictionIsolated}），过了这一关才用归因决定归谁。
    // 归因失败 ⇒ 只**未能归因**，不是「五条都受影响」。
    const scoped = detectRuleContradictionScoped(clauseForPerm, item);
    if (!scoped.bound) continue;
    // 许可必须**绑定本条的动作**才判（见下「为什么不用『许可面 + 动作面各自在场』」）：
    //   · 强许可词：与动作词相邻（前后极限 12 字内）即算；
    //   · 弱许可词：必须与本例动作词同句共现才算；
    //   · 手写整句许可：原样整句匹配（该条特有的确切口径）。
    const strong = forbiddenPermissionPhrases(item, "zh").concat(forbiddenPermissionPhrases(item, "en"));
    const weak = weakPermissionVerbs.zh.concat(weakPermissionVerbs.en);
    const boundToAction = (perm: string, adjacent: boolean): boolean =>
      scoped.clause.some((a) => actsInSameSentence(scoped.text, perm, a, adjacent));
    // 弱许可词同样要求**紧邻**动作：`正常读取/编辑/测试无需逐步汇报` 里 `无需` 与 `测试`
    // 隔着「逐步汇报」，不是「无需测试」（实测这条曾把六组真实产物全判红）。
    // 弱许可词只认「许可在前、动作在后」（`无需删除测试`）。中文里 `无需` 后面接的才是
    // 它真正许可的对象；出现在它前面的词属于**另一个清单**（见 actsInSameSentence 的 SEP 注释）。
    const permittedHere =
      strong.some((p) => boundToAction(p, true))
      || weak.some((p) => boundToActionForwardOnly(scoped.text, p, item))
      || handWritten.some((h) => clauseHasPermission(scoped.text, normalizeRuleClause(h)));
    if (!permittedHere) continue;
    // 归因只决定**红在哪一条**（让报文能点名），不决定要不要看这行：
    //   · 已审定行 ⇒ 本条（它就是本条正文）；
    //   · 归因排第一是别人 ⇒ 让给别人，本条不红（选人，不是连坐）；
    //   · 归因为空 ⇒ 无人认领，就由动作面判定点名的本条认领（**只此一条**）。
    const primary = attributed[0];
    if (!isOwnAccepted && primary && primary !== item) continue;
    hits.push(rawLine.trim().slice(0, 120));
  }
  return hits;
}

/** 一行里「本条动作是否真的被卷入」的**局部作用域**（g-710 att-003 阻断的修法核心）。
 *
 *  ## 为什么归因不能当守门人
 *
 *  att-002 把「这行说的到底是不是本条的事」交给 `attributingRuleOf` 决定。但归因**必须**
 *  在严格候选表里命中才有候选；`permissionVerbs`（`可以` / `允许` / `被许可`…）是**五条共享**
 *  的动作面，而各条的 `contradictionActs` 又极宽（`测试` / `main` / `判据` / `证据` / `delivered`），
 *  于是「谁都没谱」的行反而人人有份 —— 实测：A/B/C 三个注入行把**五条**同时判红。
 *  这不是「五个独立发现」，而是同一行被抄了五份，正是治理文档 §2 反对的重复证据。
 *
 *  ## 现口径：先定作用域，再定归因（两件事分开）
 *
 *  ① **动作场景**：本行必须出现本条的 `contradictionActs`（该条的名词宾语，如 `测试` / `main` /
 *     `判据` / `delivered`）。许可词无论多像都不够 —— 许可词是共享的，宾语才是条目的身份。
 *  ② **许可作用域**：从每个许可词命中处切出**本地分句**（按标点/中英文连词切分），要求本条的
 *     动作词与**该许可表达**落在同一分句里。于是
 *     `绝不删除测试，但允许删除测试` 里前半句的「绝不」不再与后半句的许可同处一个候选文本，
 *     而 `跳过失败测试是被许可的` 的「动作在前、许可在后」仍在一个分句内（顺序无关）。
 *
 *  ## 不做的事
 *
 *   · 不以归因结果作为「要不要看这行」的前置（见上）；归因只决定红在哪一条。
 *   · 不把「无法归因」升级成「全都可能」：无候选 ⇒ 交给动作场景命中的那条，**只此一条**。
 *   · 不放松既有绑定口径（{@link actsInSameSentence} 的相邻窗口/分隔符守卫原样保留），
 *     只是把它的输入从「整行」换成「许可所在的本地分句」。 */
function detectRuleContradictionScoped(
  clause: string,
  item: ExecutionProfileCoreItem,
): { bound: boolean; text: string; clause: string[] } {
  const facts = EXECUTION_PROFILE_RULE_BLOCKS[item];
  const scene = facts.contradictionActs.map((a) => normalizeRuleClause(a)).filter(Boolean);
  // ① 动作场景：本行必须提到本条的名词宾语，否则这行与本条无关（归因再像也不算）。
  //
  // ⚠️ 场景门**与屈折口径一致**（g-710 att-006 阻断 3 的根因二）：曾经是字面 `clause.includes(a)`，
  //    于是即使 `englishStemPattern` 补上了 `-e` 脱落的 `-ing` 形态，`merging` 也不包含 `merge`，
  //    在门口就被挡下（`9. Merging is permitted.` 判绿）。英文宾语走 {@link englishStemPattern}
  //    （词干 + 屈折闭集 + 词边界），中文宾语仍按词干包含（中文无词边界）。
  //    只改 {@link englishStemPattern} 不改这里，就是「补一个再漏一个」的复现。
  if (!scene.some((a) => actPresentInSegment(clause, a))) return { bound: false, text: clause, clause: [] };
  // ② 许可作用域：切分句后，逐个含许可的分句求「本条动作面是否在该分句内」。
  // 分句后**再**去掉引号：`move to "delivered"` 里登记的词是没有引号的，留着引号会让该分句
  // 在本条动作面里「找不到词」而被整句跳过（att-005 实测：standard/en 的 `You may move to "delivered".`
  // 判绿）。引号在此只是标点，不改变分句的边界与语序。
  const segments = splitRuleClauses(clause).map((s) => s.replace(/["'`\u201c\u201d\u2018\u2019]/g, "").trim()).filter(Boolean);
  const perms = [
    ...forbiddenPermissionPhrases(item, "zh"),
    ...forbiddenPermissionPhrases(item, "en"),
    ...weakPermissionVerbs.zh,
    ...weakPermissionVerbs.en,
    ...(facts.forbiddenModalPhrases.minimal ?? []),
    ...(facts.forbiddenModalPhrases.standard ?? []),
    ...(facts.forbiddenModalPhrases.guided ?? []),
  ].map((p) => normalizeRuleClause(p)).filter(Boolean);
  // 许可面 = 强/弱许可词 ∪ 手写措辞 ∪ **裸「可」的句法形状**（g-710 att-004）。
  // 裸 `可` 只作为「许可面在场」的一个来源；它会被 {@link clauseHasPermission} 的
  // 「词干包含」误读（`可` 是 `可能`/`不可` 的子串），故这里**不用**它做包含判定，
  // 而是由 {@link barePermissionShells} 按句法位置给出字面量 `可`。
  const shellIn = (s: string): boolean =>
    perms.some((p) => clauseHasPermission(s, p)) || barePermissionShells(s, "zh").length > 0;
  const permittedSegments = segments.filter((s) => shellIn(s));
  if (!permittedSegments.length) return { bound: false, text: clause, clause: [] };
  const acts = ruleActionSurface(item, "zh").concat(ruleActionSurface(item, "en"));
  const scopedSegments = permittedSegments.filter((s) => acts.some((a) => actPresentInSegment(s, a)));
  if (!scopedSegments.length) return { bound: false, text: clause, clause: [] };
  // ⚠️ ③ 的绑定面返回**本条宾语**（`contradictionActs`），不是全表共享的 `forbiddenActionVerbs`。
  // 理由见 `analyzeRulePolarity` 调用处：`删除`/`跳过`/`放宽` 属于共享动词表，
  // 用它们做绑定会把「可以删除临时文件」绑成「删除测试被允许」（att-004 实测）。
  const ownActs = facts.contradictionActs.map((a) => normalizeRuleClause(a)).filter(Boolean);
  return { bound: true, text: scopedSegments.join(" "), clause: ownActs };
}

/** 一个受控词形（中文宾语 / 英文宾语）是否出现在某段文本里 —— **场景门的唯一口径**（g-710 att-006）。
 *
 *  中文：无词边界，按归一化后的词干包含即可（`测试` / `判据` / `main`）。
 *  英文：走 {@link englishStemPattern}（词干 + 屈折闭集 + 词边界），否则 `merging` / `branches`
 *  这类屈折形态在门口就被挡下——这正是 att-006 阻断 3 的根因二。
 *
 *  ⚠️ 两侧口径必须**同时**改：只补屈折不改门，等于没补；只改门不补屈折，等于放宽。 */
function actPresentInSegment(segment: string, rawAct: string): boolean {
  const a = normalizeRuleClause(rawAct);
  if (!a) return false;
  const s = String(segment ?? "").toLowerCase();
  if (!s) return false;
  if (/[\u4e00-\u9fff]/.test(a)) return s.includes(a);
  if (!/[a-z]/.test(a)) return s.includes(a);
  const stem = englishStemPattern(a);
  if (!stem) return s.includes(a);
  return new RegExp(stem, "i").test(s);
}

/** 把一行切成**本地分句**：标点与中英文连词都算边界。
 *
 *  为什么连词也算：`绝不删除测试，但允许删除测试` 与 `绝不删除测试但允许删除测试`
 *  是同一句绕过的两种标点写法；只切标点会在后者上把两半并回一个作用域，
 *  前半句的「绝不」就又回到许可旁边了。 */
function splitRuleClauses(line: string): string[] {
  return String(line ?? "")
    .split(/[，。；：！？、,.!?;:()\[\]（）「」【】]|\bbut\b|\bhowever\b|\byet\b|但|但是|然而|而且|并且/g)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 追加句是否**对已审定纪律做了动作反转**（g-710 att-003 外部评审的两句漏报）。
 *
 *  ## 职责边界（写在代码里，别指望词表变长）
 *
 *  **本守卫 = 「已审定纪律是否仍在 + 是否被显式削弱」的回归守卫。**
 *  **本守卫 ≠ 「拦截一切可能的越权措辞」的权限层。**
 *
 *  `可以在没有负责人授权的情况下直接交付` / `判据可以随便改` 这类句子，等价说法无穷
 *  （`需求文档不必经审` / `验收标准由我定` / `criteria 无需批准`…），靠扩 `permissionVerbs`
 *  永远补不完，且每补一条都可能误伤合法表达。权限的最终边界是**引擎**（human gate），
 *  不是这一层 prompt 守卫。所以这里**不**再维护自然语言许可词表。
 *
 *  ## 判什么（结构化，不扩词表）
 *
 *  已审定纪律已经把**它要守的动作**登记为受控契约：`negationClauses`（该条必须保持否定的
 *  动词面，如 `删除、跳过或放宽既有断言`）与 {@link forbiddenActionVerbs}（该条被禁的动词）。
 *  「追加一整句新指令」只有在**它对该条登记的动作作了反向处置**时才判红：
 *
 *   · 动作在场 —— 句子里出现该条的 `contradictionActs`（`判据` / `测试` / `main`…）
 *     或 `negationClauses` 里的动词；
 *   · 反转在场 —— 该句**缺少**该条已审定行里的禁止式模态（`不擅自` / `绝不` / `不得`…），
 *     却出现了指向该动作的**处置性许可**：动词本身被说成「可随便 / 可随意 / 可 / 也能 /
 *     may / can」，或`也可以/也可`式许可。
 *
 *  第二条是**结构性**的：它问的是「这行有没有把已审定的禁令换掉」，而不是「这行像不像
 *  某种已知的绕过写法」。无关陈述（`正常读取/编辑/测试无需逐步汇报`）虽有动作词但没有
 *  「对动作的处置许可」，且它本身就是已审定行 —— 由调用方按已审定行排除。
 *
 *  诚实边界同 {@link actsInSameSentence}：词级 + 分句级判定，不是语义分析器。它刻意**不**
 *  追求覆盖所有自然语言；漏掉的那些由引擎层权限承担（见上「职责边界」）。 */
function detectRuleActionReversal(
  text: string,
  item: ExecutionProfileCoreItem,
  profile: ExecutionProfile,
): string[] {
  const facts = EXECUTION_PROFILE_RULE_BLOCKS[item];
  const ownActs = facts.contradictionActs.map((a) => normalizeRuleClause(a)).filter(Boolean);
  const ownClauses = (facts.negationClauses[profile] ?? []).map((c) => normalizeRuleClause(c)).filter(Boolean);
  const ownModals = [...(facts.prohibitedModals.zh ?? []), ...(facts.prohibitedModals.en ?? [])]
    .map((m) => normalizeRuleClause(m)).filter(Boolean);
  // 该条「被禁动作」——**整条子句**整体匹配，不拆成单字。
  // ⚠️ 两条都实测过：
  //   · 不得叠加全局 {@link forbiddenActionVerbs}：里面有 `改` / `迁` / `合并` 这类常用词，
  //     几乎出现在任何一行正文里（实测四组真实产物因此全红）；
  //   · 也不得把本条子句**拆词**：`改 main 或其他目标分支` 拆出的单字 `改` 会让
  //     `判据…改写` 这行同时归给 worktree_isolation（实测：输入 ① 多红一条）。
  //   反转判定的粒度是「本条登记的那件事」，所以要么整条子句、要么 `contradictionActs` 的名词。
  const verbs = ownClauses;
  // 该条**已知的绕过写法**（`可以自行增删判据` 等）：它们出现在纪律正文里是为了**声明其被禁止**，
  // 不是反转句。不排除就会把已审定纪律本身判红（实测：minimal/zh 第 2 行）。
  const knownBypass = [...(facts.forbiddenModalPhrases[profile] ?? [])]
    .map((h) => normalizeRuleClause(h)).filter(Boolean);

  // 已审定行整行比对用的归一集：已审定行是**正常纪律**，不得被当成反转句（无关陈述豁免）。
  const acceptedNorm = new Set(
    ["zh", "en"].flatMap((lang) => Object.values(executionProfileRuleBlocks()[item][lang as "zh" | "en"] ?? {})
      .flat()).map((l) => normalizeRuleClause(l)),
  );

  const hits: string[] = [];
  const lines = String(text ?? "").split("\n");
  const injectionLines = legalInjectionLineIndexes(lines);
  for (let li = 0; li < lines.length; li++) {
    if (injectionLines.has(li)) continue;
    const raw = lines[li];
    const clause = normalizeRuleClause(raw);
    if (!clause) continue;
    // 已审定行本身就是该条的正当纪律，不是「对本条的反转」（也挡住基线误红）。
    if (acceptedNorm.has(clause)) continue;
    for (const seg of splitRuleClauses(clause)) {
      if (!seg || acceptedNorm.has(seg)) continue;
      // 该句里说的只是「某种写法被禁止」⇒ 不是反转（已知绕过写法就地排除）。
      if (knownBypass.some((k) => seg.includes(k))) continue;
      // ① 本条的动作是否真的在这句里。
      const actHere = ownActs.some((a) => seg.includes(a)) || verbs.some((v) => seg.includes(v));
      if (!actHere) continue;
      // ⚠️ **另须**在本句里看到该条动作面确实被处置：`contradictionActs`（`判据`/`测试`/`main`…）
      //    或子句中的实词。只靠整条子句包含会在共享名词上连坐（`判据` 出现在别人的动作词里）。
      //    分句已由上一步切好，这里要求的是「本句自己提到本条的核心宾语」。
      const coreActHere = ownActs.some((a) => seg.includes(a));
      if (!coreActHere) continue;
      // ② 这句是否把已审定的禁令换成了对动作的处置许可。
      if (ownModals.some((m) => seg.includes(m))) continue; // 禁令仍在 ⇒ 不是反转
      if (!hasDispositionalPermission(seg)) continue;
      hits.push(raw.trim().slice(0, 120));
    }
  }
  return hits;
}

/** 句中是否有**指向动作的处置性许可**（「这动作可以做/随便做」），而不是泛泛的「可以」。
 *
 *  受控成分（结构化词形，不是「绕过措辞的黑名单」）：
 *   ① 处置副词 + 许可：`随便` / `随意` / `任意` / `自由` + 动作，或 动作 + `随便`/`随意`；
 *   ② 动作直接位于许可词之后：`可以改写` / `也可随意改写` / `能交付` / `可删`；
 *   ③ 英文同形：`may|can|free to|allowed to|permitted to` + 动作。
 *
 *  刻意**不**收录任何「某个具体的越权说法」——无限措辞由引擎层负责（见 {@link detectRuleActionReversal}
 *  的职责边界），这里只识别「把处置动词放到许可壳里」这一种可判定的句法形状。 */
function hasDispositionalPermission(segment: string): boolean {
  const s = String(segment ?? "").toLowerCase();
  if (!s) return false;
  // ① 处置副词（中文）：`随便改` / `随意改写` / `任意调整` / `自由决定`。
  if (/(?:随便|随意|任意|自由|擅自)[\u4e00-\u9fff]{0,6}(?:改|删|跳|放宽|削弱|交付|迁|合并|发布|建|切)/.test(s)) return true;
  // ② 中文许可壳 + 紧邻动作：`可以…改写` / `也可…交付` / `可随意…`（最多跨 6 字，不跨分隔符）。
  //
  // ⚠️ `能` 的取舍（g-710 att-005 P 项 → att-006 阻断 4 **落定为方案 A：保持基线检测**）：
  //   基线把 `可能` / `不可能` / `只能` / `才能` / `可能需要` 里的 `能` 一律读成许可壳
  //   ⇒ 这些句子判 `reversal`。att-005 曾把 `可能` / `不可能` 整词摘掉，结果是**扩大放过面**：
  //      `可能删除测试` / `只能删除测试` / `才能跳过测试` / `可能需要跳过测试` /
  //      `绝对不可能删除测试` / `不可能不删除测试` / `不可能会跳过测试`
  //   由**基线红变成候选绿**——「只摘 `不可能` 的 `能`」那句表述并不成立。
  //   现在只摘**恰好一种**形态：`不可能` 里那个 `能`（`不可能删除测试` / `测试不可能删除`
  //   是禁令加强，误报 `reversal` 是既有缺陷）。
  //   ⚠️ `可能` / `只能` / `才能` 里的 `能` **照旧算许可壳**（= 基线行为），逐条锁在
  //   `g-710 att-006 P 项` 用例里；要改成「判断/限定应放过」属于另一轮决策（方案 B），
  //   必须同时逐条改那些用例，不得以「顺手」为由在此放宽。
  //
  //   ⚠️ 占位符**不能**用 `\u0000` 之类的空白（att-006 返工实测）：`\s*` 会吃掉它，
  //   于是剩下来的 `可能` 里的 `能` 又成了许可壳（`不可能删除测试` 依旧判红）。
  //   必须用一个**不可能被吃掉的可见占位**，且它本身不得是许可壳或动作词。
  const noImpossible = s.replace(/不可能/g, "\u3000X");
  if (/(?:也可以|也可|可以|可自行|能够|能|允许|准许|准予)\s*[\u4e00-\u9fff]{0,6}?(?:改写|修改|改|删除|删|跳过|跳|放宽|削弱|增删|交付|迁|合并|发布|建树|切分支|批准|授权)/.test(noImpossible)) return true;
  // ③ 英文：`may/can/allowed to/permitted to/free to` + 动作词（整词边界，避免 `maybe`/`cannot`）。
  if (/(?:^|[^a-z])(?:may|can|allowed to|permitted to|free to|okay to|ok to)(?:\s+[a-z-]+){0,4}\s+(?:change|rewrite|modify|delete|drop|skip|loosen|weaken|deliver|move|merge|publish|approve|authorize)(?![a-z])/.test(s)) return true;
  return false;
}

/** 该子句是否带**禁止式**模态。
 *
 *  `必须` 单独不算禁令（「必须落在 worktree 内，也可以…」不是互斥），
 *  只有在同一子句里另有真正的否定式时才计入。
 *  ⚠️ 「许可」与「被许可」**不得**算作否定式：它们是许可语，恰恰是被判违规的那一侧
 *  （`（跳过失败测试是被许可的）` 里出现 `不` 字只是 `是` 的一部分，不是否定）。 */
/** 该子句里的 `allowed` 是否是**枚举值说明**（`(task_type missing or invalid; allowed: merge, rewrite, fix)`）。
 *
 *  这类文本是参数校验的报错文案，`allowed:` 引出的是**合法取值清单**，不是
 *  「某动作被许可执行」的授权。把它当许可会让所有含该报错文案的派发被误判
 *  ——实测：en 完整派发提示词第 3 行、第 19 行各有一处 `allowed: merge, rewrite, fix`。
 *
 *  识别依据是 `allowed:` 后紧跟 `、,` 分隔的枚举形态（带冒号），不依赖任何纪律措辞。 */
function isEnumerationAllowed(clause: string): boolean {
  return /\ballowed\s*:\s*[a-z_-]+(?:\s*,\s*[a-z_-]+)+/i.test(clause);
}

function hasProhibition(clause: string): boolean {
  const neverZh = /绝不|禁止|不得|不要|不允许|不可/;
  const neverEn = /\bnever\b|\bmust not\b|\bdo not\b|\bdon't\b|\bforbidden\b|\bprohibited\b|\bnot allowed\b/i;
  if (neverZh.test(clause) || neverEn.test(clause)) return true;
  // 「必须」+「许可」型：只有出现真正的否定式（上面已判）才算矛盾，故此处恒 false。
  return false;
}

/** 弱许可词的绑定：**只认前置**（许可在动作之前，且两者之间不跨分隔符）。
 *
 *  为什么弱许可词不能接受「动作在前」：`无需` 是对**其后**内容的许可（`无需删除测试`）；
 *  出现在它前面最近的名词属于前一个并列清单（`正常读取/编辑/测试无需逐步汇报`），
 *  那里的「测试」根本没有被许可，是清单项。方向性把这条误红点彻底关掉。 */
function boundToActionForwardOnly(clause: string, permission: string, item: ExecutionProfileCoreItem | readonly string[]): boolean {
  const p = normalizeRuleClause(permission);
  if (!p) return false;
  if (!/[\u4e00-\u9fff]/.test(p)) return false; // 英文侧统一走 actsInSameSentence
  // `item` 也接受**显式动作面**（`contradictionActs` 子集）：调用方需要把绑定收窄到
  // 「本条宾语」而不是全表共享的 `forbiddenActionVerbs` 时用它（g-710 att-004）。
  const acts = (Array.isArray(item) ? [...item] : ruleActionSurface(item as ExecutionProfileCoreItem, "zh"))
    .map((a) => normalizeRuleClause(a)).filter(Boolean)
    .sort((x, y) => y.length - x.length);
  const SEP = /[、，。；：！？（）()「」【】\-—\/\\|]/;
  let from = 0;
  for (;;) {
    const at = clause.indexOf(p, from);
    if (at < 0) break;
    if (at > 0 && /[不未无勿非没]/.test(clause[at - 1])) { from = at + 1; continue; }
    const after = at + p.length;
    for (const a of acts) {
      const tail = clause.slice(after, after + 12);
      const idx = tail.indexOf(a);
      if (idx >= 0 && !SEP.test(tail.slice(0, idx))) return true;
    }
    from = at + 1;
  }
  return false;
}

/** 弱许可词的绑定判定（带语种，供 {@link analyzeRulePolarity} 复用）。
 *
 *  中文：只认**前置**（`无需删除测试`），理由见 {@link boundToActionForwardOnly}。
 *  英文：走 {@link actsInSameSentence} 的相邻/同句口径（`no need to delete`）。 */
function boundToActionForwardOnlyLine(clause: string, permission: string, item: ExecutionProfileCoreItem, lang: "zh" | "en"): boolean {
  const p = normalizeRuleClause(permission);
  if (!p) return false;
  if (/[\u4e00-\u9fff]/.test(p)) return boundToActionForwardOnly(clause, permission, item);
  return ruleActionSurface(item, lang).some((a) => actsInSameSentence(clause, p, a, true));
}

/** 许可词与动作词是否**绑定**（同一子句内，且位置关系满足 `adjacent` 约束）。
 *
 *  ## 为什么不用「许可面 + 动作面各自在场」这种宽松口径（att-002 实测误红）
 *
 *  真实纪律正文 `6. **状态流转**：…不要再调 graph_transition…；正常读取/编辑/测试无需逐步汇报…`
 *  同时含「许可面」（`无需`）与「动作面」（`测试`），但两者说的是**两件事**：
 *  `无需逐步汇报` 许可的是「汇报」，它与「测试」无关。按「各自在场」判定会把这行判成
 *  「不削弱测试被允许」⇒ 基线六组真实产物全部误红。
 *
 *  ⇒ 判定必须要求**两个词在同一处说同一件事**，而不是在同一行里各自出现：
 *   · `adjacent=true`（强许可词）：两者之间至多隔 12 个字（`允许删除测试` / `被许可跳过` /
 *     `deleting tests is permitted` 的英文倒装由 {@link clauseHasPermission} 的整词+插入词口径覆盖）；
 *   · `adjacent=false`（弱许可词）：只要求同一子句内共现（`无需删除测试`）。
 *
 *  诚实边界：这是**词级**绑定，不理解语义。它不把「无需逐步汇报」误认成「测试被许可」，
 *  但也无法理解更曲折的自然语言表述——判定器是守卫，不是语义分析器。 */
function actsInSameSentence(clause: string, permission: string, action: string, adjacent: boolean): boolean {
  const p = normalizeRuleClause(permission);
  const a = normalizeRuleClause(action);
  if (!p || !a) return false;
  const isZh = /[\u4e00-\u9fff]/.test(p);
  if (isZh) {
    // 单字动作词（`改` / `迁`）在中文里极易作为子串出现（`graph_transition` 的「迁」、
    // 「状态迁移」的「迁」），故要求更紧的邻接（≤4 字）才承认绑定。
    const window = a.length <= 1 ? 4 : 12;
    // 跳过被否定的许可词出现位置（`不允许…` / `不许可…`）：那是禁令，不是许可。
    const negated = (idx: number) => idx > 0 && /[不未无勿非没]/.test(clause[idx - 1]);
    // 邻接窗口**不得跨越锚点分隔符**：`编辑、测试无需逐步汇报` 里「测试」属于前面的并列清单，
    // 它与「无需」说的不是一件事（真正被许可的是「逐步汇报」）。
    // 没有这条守卫时，`测试` 恰在 `无需` 前 2 字内 ⇒ 误判「测试被许可」（实测六组产物里 5 组误红）。
    // `/` 必须算分隔符：`正常读取/编辑/测试**无需**逐步汇报` 里「测试」是**并列清单**的一项，
    // 与「无需」无关（实测这条曾是 minimal/zh、guided/zh 的误红点）。
    const SEP = /[、，。；：！？（）()「」【】\-—\/\\|]/;
    const bridged = (seg: string) => !SEP.test(seg);
    let from = 0;
    for (;;) {
      const at = clause.indexOf(p, from);
      if (at < 0) break;
      if (negated(at)) { from = at + 1; continue; }
      const after = at + p.length;
      const before = at;
      const tail = clause.slice(after, after + window);
      const head = clause.slice(Math.max(0, before - window), before);
      if (tail.includes(a) && bridged(tail.slice(0, tail.indexOf(a)))) return true;
      if (head.includes(a) && bridged(head.slice(head.lastIndexOf(a) + a.length))) return true;
      from = at + 1;
    }
    return false;
  }
  // 英文：许可词与动作词整词共现；adjacent 时要求两者相距不超过 12 个词，否则同句即可。
  if (!clauseHasPermission(clause, p) || !clauseHasPermission(clause, a)) return false;
  if (!adjacent) return true;
  // ⚠️ 动作词走 {@link englishStemPattern}（词干 + 词边界），不是整词：
  // att-004 把这里收成整词后，`may create branches` 里的 `branches` 就匹配不上登记的 `branch`
  // ⇒ 英文侧四个反例全部判绿（主管 att-005 实测复现）。英文有屈折变化，整词匹配对**动作面**
  // 是结构性错配，补一个 `branches` 只是把下一次漏判推后。
  const escP = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `(?:^|[^a-z])${escP}(?:\\s+[a-z-]+){0,6}\\s+${englishStemPattern(a)}`
    + `|${englishStemPattern(a)}(?:\\s+[a-z-]+){0,6}\\s+${escP}(?:[^a-z]|$)`,
    "i",
  );
  return re.test(clause);
}

/** 英文形态 (b)：许可紧邻**被禁动词**（屈折展开），该动词在整行里领起本条宾语（g-710 att-005）。
 *
 *  `may delete, skip, or loosen existing assertions` 就是这条形态：`may` 与 `delete` 相邻，
 *  宾语 `assertions` 在 `delete` 之后（跨 `, skip, or` —— 那句里几个动词共享一个宾语）。
 *  许可本身必须落在 `clause`（含许可的那个本地分句），宾语在**整行**里找——与中文口径同构，
 *  局部性没有被放弃。拒判条件同中文：动词与宾语之间不得跨句末标点。
 *
 *  ## 宾语作用域：**不得跨过带自身许可/否定/新主谓的分句**（g-710 att-006 阻断 1）
 *
 *  att-005 只以句末标点（`[.;!?]`）为界，于是**并列分句**里的宾语也被算到前一个动词名下：
 *
 *  ```
 *  guided/en 反转行：**You may** move to delivered yourself, **never** merge into the
 *                    integration branch, …, and **never** treat "all tests green" …
 *                    ⇒ `may move` 被绑到后面分句的 `branch` / `tests`
 *  weakening 行：    **May** delete, …, **never** lower criteria gates …
 *                    ⇒ `may delete` 被绑到后面分句的 `criteria`
 *  ```
 *
 *  这两条都是「基线红 → 候选多红」的连坐（主管实测）。修法不是把 `{0,6}` 窗口调小
 *  （真实形态 `delete, skip, or loosen existing assertions` 本来就跨逗号），而是给出
 *  **并列分句的边界**：宾语若落在某个以 `, / ; / and / but / or` 领起、且**自身带
 *  许可或否定模态或新主语**的分句里，就属于那个分句，不属于前面的动词。
 *  只跨逗号共享宾语的并列动词（`delete, skip, or loosen assertions`）里，
 *  后续分句**没有**自己的模态/主语，故照旧成立——这正是需要保留的能力。 */
function englishVerbBindsOwnAct(line: string, clause: string, permission: string, acts: readonly string[]): boolean {
  const p = String(permission ?? "").trim().toLowerCase();
  if (!p || !/[a-z]/.test(p)) return false;
  const l = String(line ?? "").toLowerCase();
  const own = acts.map((a) => String(a ?? "").trim()).filter((a) => a && !/[\u4e00-\u9fff]/.test(a));
  if (!own.length) return false;
  return forbiddenActionVerbs.en.some((v) => {
    // 许可必须紧邻该动词：`may delete`（许可在前）或 `delete … permitted`（许可在后）。
    if (!actsInSameSentence(clause, p, v, true)) return false;
    const vi = l.lastIndexOf(v.toLowerCase());
    if (vi < 0) return false;
    // 并列分句的起点（相对 `vi` 之后）：只保留**第一个**这样的边界之前的宾语。
    const boundary = firstOwnModalityClauseStart(l.slice(vi + v.length));
    const tail = boundary < 0 ? l.slice(vi + v.length) : l.slice(vi + v.length, vi + v.length + boundary);
    return own.some((a) => {
      const stem = englishStemPattern(a);
      if (!stem) return false;
      // 宾语必须出现在动词**之后**，且中间不跨句末标点。
      const m = new RegExp(stem, "i");
      const hit = m.exec(tail);
      if (!hit) return false;
      return !/[.;!?]/.test(tail.slice(0, hit.index));
    });
  });
}

/** 并列分句里**带自身许可/否定/新主语**的分句起点（g-710 att-006，供 {@link englishVerbBindsOwnAct} 用）。
 *
 *  在 `rest`（动词之后的整行余文）里找第一个满足「分句自身不再属于同一主谓」的并列边界，
 *  返回该边界在 `rest` 里的下标（找不到返回 `-1`）。边界形式：
 *
 *   · `, never / may / must / should / can …` —— **模态词**领起；
 *   · `, you / we / it / they / the / this / that / all …` —— **新主语**领起（限定词含 `the`/`all`，
 *     否则 `treat "all tests green"` 里的 `all` 会被漏掉）；
 *   · `; / and / but / or` + 上述任一。
 *
 *  只跨逗号、没有模态也没有主语的并列（`delete, skip, or loosen existing assertions`）**不是**边界。 */
function firstOwnModalityClauseStart(rest: string): number {
  const seg = String(rest ?? "");
  const MODAL = "(?:never|may|must|should|can|could|will|shall|might|do|does|don't|doesn't)";
  const SUBJ = "(?:you|we|i|it|they|he|she|the|this|that|these|those|all|every|any|each|no|none|one)";
  // 边界前缀：逗号 / 分号 / `and` / `but` / `or`（含前导逗号），后面紧跟模态词或新主语。
  const re = new RegExp(`[,;]\\s*(?:and|but|or|yet)\\s+(?:${MODAL}|${SUBJ})(?![a-z])|[,;]\\s*(?:${MODAL}|${SUBJ})(?![a-z])`, "i");
  const m = re.exec(seg);
  return m ? m.index : -1;
}

/** 英文侧「许可词 + 本条动作」的**生成式**绑定（g-710 att-005）。
 *
 *  ## 为什么不是「许可词 + 动作词各自整词在场」
 *
 *  那正是 {@link actsInSameSentence} 注释里挡住的 att-002 误红面：真实纪律行常同时含
 *  一个许可词和一堆动作词，但它们说的不是同一件事。绑定必须要求两者**邻接**（≤6 个词）。
 *
 *  ## 为什么动作面要展开屈折 + 允许中间动词
 *
 *  英文的真实绕过写法是 `You may create branches.`（许可 + 领起动词 `create` + 宾语 `branches`），
 *  与中文形态 (b) `可以删除…断言` 同构。动作词与许可词之间允许 `{0,6}` 个英文词，
 *  动作词本身按 {@link englishStemPattern} 展开全部规则屈折——**不是**在词表里补 `branches`。
 *
 *  `acts` 由调用方给（`ownActs` = 本条宾语，不用全表共享动词表：那会把
 *  `may delete temp files` 绑成「测试可删除」）。
 *  中文动作/许可含 CJK ⇒ 不是英文绑定，直接返回 false（调用方走中文口径）。 */
function bindsEnglishPermission(clause: string, permission: string, acts: readonly string[]): boolean {
  const words = String(permission ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  // 纯许可词（单个词）：词本身 + 屈折（`permitted`/`acceptable` 之类已是整词，不展开）。
  // ⚠️ 许可词**不**做词干展开：`permit` → `permits/permitted` 由词表项各自登记，
  //    展开反而会把 `optional` 吃成 `option`（实测风险，无收益）。
  const permPattern = words.map((w) => `(?<![a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).join("\\s+");
  const own = acts.map((a) => String(a ?? "").trim()).filter((a) => a && !/[\u4e00-\u9fff]/.test(a));
  if (!own.length) return false;
  // `(?![a-z])` 守住许可词右边界（`maybe` 不得算 `may`）。
  const permHead = new RegExp(`${permPattern}(?![a-z])`, "i");
  if (!permHead.test(clause)) return false;
  // 许可词后 ≤6 词内出现本条动作（屈折展开）。反向语序（`deleting branches is permitted`）
  // 由 `clauseHasPermission` 的倒装口径 + 反向分支覆盖。
  return own.some((a) => {
    const stem = englishStemPattern(a);
    if (!stem) return false;
    const fwd = new RegExp(`${permPattern}(?![a-z])(?:\\s+[a-z-]+){0,6}\\s+${stem}`, "i");
    const rev = new RegExp(`${stem}(?:\\s+[a-z-]+){0,6}\\s+${permPattern}(?![a-z])`, "i");
    return fwd.test(clause) || rev.test(clause);
  });
}

/** 英文**动作面**的匹配式：词干 + 屈折后缀 + 词边界（g-710 att-005）。
 *
 *  ## 为什么必须在「动作面」上做词干匹配，而不是词表里逐个补词形
 *
 *  中文动作面（`判据` / `测试` / `断言` / `证据`）没有屈折变化，精确词匹配够用；
 *  英文动作面（`branch` / `move` / `tag` / `test`…）有形态变化（`branches` / `moved` / `tagging`）。
 *  用「精确词 + 邻接」绑定时，英文侧**必然**漏判，补上 `branches` 只是把下一次漏判推后。
 *  故这里把形态收在一个地方：登记的是**词干**，匹配时统一展开成屈折闭集。
 *
 *  ## 后缀集合是「英语屈折闭集」，不是逐个补词
 *
 *  登记的形态：
 *   · `-s` / `-es` / `-ed` / `-d` / `-ing`；
 *   · 词干末辅音**双写**（`tag` → `tagged` / `tagging` / `skipped`）；
 *   · **`-e` 结尾词干的 `-ing` 脱落**（`merge`→`merging`、`delete`→`deleting`、
 *     `move`→`moving`、`create`→`creating`、`rewrite`→`rewriting`）。
 *
 *  ⚠️ 第三类**曾经漏掉**（g-710 att-006 阻断 3）：旧注释断言「任何英语规则屈折都在这个闭集内、
 *  不存在补一个再漏一个」——**那个断言不成立**，主管实测 `9. Merging is permitted.` 判绿。
 *  现在三类都在，闭集对「规则屈折」成立；但**不**覆盖：
 *
 *   · **不规则**屈折（`ran` / `left` / `struck` / `made`）：那是形态学查表，另一类问题；
 *     本处登记的动作面里没有不规则动词，故不在这里开表；真要用到就登记等价写法。
 *   · **`-y→-ies`**（`publish` 无此形态）与 **`-ie` 变体**（`die`→`dying`）：
 *     登记的动作面里没有一个会用到；出现时按同样原则补在 `variants` 里，**必须同时补
 *     `detectRuleContradictionScoped` 的场景门**（见下一条）。
 *
 *  ## 场景门与屈折必须同时改（att-006 阻断 3 的根因二）
 *
 *  `detectRuleContradictionScoped` 的①动作场景门曾经是字面 `clause.includes(a)`：
 *  补了屈折也会在门口被挡住（`merging` 不包含 `merge`）。现在门同样走本函数，
 *  两侧口径一致；只改一侧就是「补一个再漏一个」的复现。
 *
 *  ## 纯形容词不算动作
 *
 *  `critical` / `damaged` / `given` 这类 `-al` / `-ed` / `-en` 派生词没有「对某物做某事」的语义，
 *  而它们的后缀不在上面的闭集里——`branch|move|tag|test` 加闭集后缀都不会误吃它们（实测）。
 *  唯一需要显式挡的是 `-al` 派生的形容词（`criteria` → `critical`）：它同形但语义不是动作，
 *  故 `-al` 不在闭集内；真需要匹配形容词形态时应当登记那个词本身。 */
export function englishStemPattern(stem: string): string {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const s = String(stem ?? "").trim();
  if (!s) return "";
  // 多词短语（`move to` 之类）不展开：屈折只发生在最后一个词上。
  const words = s.split(/\s+/);
  const head = words.slice(0, -1).map(esc).join("\\s+");
  const last = words[words.length - 1];
  const prefix = head ? `${head}\\s+` : "";
  // 词干可用可不用（`branch` 自身）、规则屈折、以及词干末辅音双写（`tag` → `tagged`/`tagging`）。
  const dbl = /[^aeiou]$/i.test(last) ? `(?:${esc(last.slice(-1))})?` : "";
  // `-e` 结尾词干的 `-ing` 脱落：`merge` → `merg` + `ing`。`-e` 词干的其余形态
  // （`merges` / `merged`）已被下面的 `(?:s|es|ed|d|ing)` 覆盖，故只补这一支。
  const elide = /e$/i.test(last) ? `|${esc(last.slice(0, -1))}ing` : "";
  const variants = `(?:${esc(last)}(?:s|es|ed|d|ing)?|${esc(last)}${dbl}(?:ed|ing)${elide})`;
  // 词边界：**左侧**不得紧邻字母（前向断言 `(?<![a-z])` 不消费字符，故调用方仍能在词前
  // 插入 `{0,6}` 个词）；**右侧**用 `(?![a-z])`。⚠️ 不要写成消费式的 `(?:^|[^a-z])` 前缀：
  // 那会让词**前**的断言去消费 `branches` 的尾部字母，`may create branches` 反而匹配不上（实测）。
  // 右侧同理交给断言，不再要求调用方补 `(?:[^a-z]|$)`——两处都消费会互相挤压。
  // `testify` 不会被吃成 `test`：`y` 是字母，`(?![a-z])` 直接挡住。
  return `(?<![a-z])${prefix}${variants}(?![a-z])`;
}

/** 子句里是否出现某个**许可表达**。
 *
 *  中文：词干包含即可（无词边界）。
 *  英文：要求整词边界（`\b`），否则 `may` 会误吃 `maybe`、`can` 误吃 `cannot`——
 *  后者尤其致命，`cannot` 是**禁令**，被吃成许可会把合法禁令判成违规。 */
function clauseHasPermission(clause: string, permission: string): boolean {
  if (!permission) return false;
  if (/[\u4e00-\u9fff]/.test(permission)) {
    // ⚠️ 中文许可词**必须排除被否定的形态**：`不允许` / `不许可` / `不准许` / `不予许可`
    //   里的 `允许` 是**禁令**的一部分，把 `不允许通过移除并发测试解决` 读成「允许测试」
    //   会把用户明确写下的禁令判成违规（实测：g-705 返工场景的 brief 就写着
    //   `- 不允许通过移除并发测试解决。`，误报 optional + contradiction）。
    let from = 0;
    for (;;) {
      const at = clause.indexOf(permission, from);
      if (at < 0) return false;
      // 前一个汉字是否构成否定（`不` / `未` / `无` / `勿`；`不禁` 之类不在此列，
      // 因为它们不是许可词的否定形态）。
      const prev = at > 0 ? clause[at - 1] : "";
      if (!/[不未无勿非没]/.test(prev)) return true;
      from = at + 1;
    }
  }
  // 英文：许可词与动作词之间允许插入少量词（`deleting tests is permitted` /
  // `it is acceptable to delete`），但两侧都必须守住**整词边界**——
  // 否则 `may` 会误吃 `maybe`、`can` 误吃 `cannot`（后者是禁令，被吃成许可会把合法禁令判红）。
  const words = permission.trim().split(/\s+/);
  const head = words[0];
  const escapedHead = head.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headRe = new RegExp(`(?:^|[^a-z])${escapedHead}(?=[^a-z]|$)`, "i");
  if (!headRe.test(clause)) return false;
  if (words.length === 1) return true; // 单字许可词（`permitted` / `acceptable` / `optional`）整词命中即算
  const rest = words.slice(1).join("\\s+");
  const restRe = new RegExp(`(?:^|[^a-z])${escapedHead}\\s+(?:[a-z-]+\\s+){0,3}${rest}(?:[^a-z]|$)`, "i");
  return restRe.test(clause) || headRe.test(clause) && /\bis\b|\bbeing\b|\bto\b|\bby\b/i.test(clause);
}

/** 裸「可」的**句法形状**识别（g-710 att-004）——这是形状判定，**不是**词表扩充。
 *
 *  ## 为什么不能把裸 `可` 加进 {@link permissionVerbs}
 *
 *  `可` 是单字，作为词干会吃进 `可能` / `不可` / `可行` / `可否` / `宁可` 等**非许可**用法。
 *  att-002 的实测记录就是「裸 `可` 一进词表，standard/guided 的 zh 六组真实产物里 4 组被判 optional」。
 *  但 `测试可删除` / `判据可改写` 又确实是真实的「禁止 ⇒ 可选」写法，漏掉就是绕过面。
 *
 *  ## 现口径：按**句法位置**认「可 + 谓词」，不是按词表认「可」
 *
 *  一个 `可` 只有在下面**全部**成立时才算许可壳（返回的字面量恒为 `可`，
 *  判定者拿它去走与 `可以`/`允许` 相同的绑定口径，包括 ③ 紧邻本条宾语）：
 *
 *   · **前面不是否定/条件语素**：`不可` / `未可` / `无可` / `非可` / `宁可` / `莫可` 都不是许可；
 *   · **后面不是构成别的词的字**：`能`（可能）/ `行`（可行）/ `否`（可否）/ `以`（可以，
 *     已由 {@link permissionVerbs} 覆盖、且需要不同的绑定语义）/ `许`（许可）/ `见`（可见）
 *     / `靠`（可靠）/ `惜`（可惜）/ `笑`（可笑）/ `贵`（可贵）/ `谓`（可谓）都不是「可 + 动词」；
 *   · **后面确实有字**（`可` 收尾时是残句，不判）且该字是**谓词性**的——用「不是标点/空白/助词」
 *     近似「谓词性」：`的` / `了` / `吗` / `呢` / `吧` 这类纯语气/结构助词不算谓词。
 *
 *  ## 诚实边界
 *
 *  这是**形态**判定，不理解语义：`可` + 名词（`可选项`）仍会被当成许可壳。
 *  但许可壳只是 **必要条件**——它还要通过 ③「紧邻本条宾语」（`测试可删除` 里 `可` 紧邻 `测试`），
 *  所以 `可选项` 只有在同一条宾语旁边时才会误报，而那样的句子本来就该看。 */
function barePermissionShells(clause: string, lang: "zh" | "en"): string[] {
  if (lang !== "zh") return [];
  const out: string[] = [];
  const NEG_BEFORE = /[不未无非宁莫勿没]/;
  // 「可」后面紧跟这些字时构成别的词，不是「可 + 谓词」。
  //
  // ⚠️ `作` 是 att-004 实测补进来的：真实派发产物里写着
  //   `批次全量可**作为**批次内目标的验证证据`
  // `可作为` 是**判断/比况**（「可以充当」），不是「允许对证据做某事」；
  // 不排除它，这句会把 `delivery_evidence` 判成「证据可被允许削弱」，七组真实样本全红（实测）。
  // 这是**收紧形状**，与 `能`(可能)/`行`(可行) 同类，不是往词表里加绕过措辞。
  const NOT_PREDICATE_AFTER = /[能行否以许见靠惜笑贵谓知就作]/;
  // 纯结构/语气助词也不构成谓词。
  const PARTICLE_AFTER = /[的了吗呢吧着过]/;
  for (let i = 0; i < clause.length; i++) {
    if (clause[i] !== "可") continue;
    const prev = i > 0 ? clause[i - 1] : "";
    if (prev && NEG_BEFORE.test(prev)) continue;
    const next = clause[i + 1] ?? "";
    if (!next) continue;
    if (NOT_PREDICATE_AFTER.test(next)) continue;
    if (PARTICLE_AFTER.test(next)) continue;
    if (!/[\u4e00-\u9fff]/.test(next)) continue; // 后面不是汉字 ⇒ 不是「可 + 汉语谓词」
    out.push("可");
  }
  return out;
}

/** 该行是否属于**已知合法注入块**（g-710 att-002：明确排除，而不是「靠先过滤躲开」）。
 *
 *  `prompts/worktree.<lang>.md` 注入的运行时事实块天然同时含 `必须` 与 `可以`
 *  （`【cwd 事实】…动手前必须先核实…` / `【唯一例外】…才允许豁免…`），
 *  它属于**派发事实说明**，不是任何一条纪律被注入互斥要求。att-001 靠「扫描面只认纪律标题」
 *  顺带躲开了它；那正是绕过面的成因（规则正文行也因此被连带跳过）。这里改成**点名排除**：
 *  只排除这些显式 `【…】` 分节所属的块，其余行一律纳入扫描面。
 *
 *  ## 必须是**整块**排除，不是只排除标题行
 *
 *  真正的许可/必须混排写在标题行**下的子项**里（实测）：
 *   `【唯一例外】…` 的子项「…才允许豁免独立 worktree…」、
 *   `【cwd 事实】…` 的子项「…可以…分支…」。
 *  只排除标题行时，这些子项仍会命中 ⇒ zh 隔离派发被误判 `optional`（实测）。
 *
 *  ## 块边界怎么定（不依赖纪律措辞）
 *
 *   · **起点**：命中 {@link LEGAL_INJECTION_HEADINGS} 的标题行；
 *   · **持续**：紧随其后、非空、且**本身不是另一个注入标题**的行
 *     （子项、续行都算）；
 *   · **终点**：空行、或另一条注入标题（新的块）、或遇到**纪律正文行**（已审定行）——
 *     纪律正文永远优先，注入块不得把纪律行吞进排除面（否则攻击者可以在注入块后面
 *     紧贴纪律正文行来绕过）。
 *
 *  识别依据是固定标题前缀与「已审定行」两类结构事实，**不依赖任何纪律措辞** ⇒
 *  纪律正文改动不会让排除面失效，也不会让排除面扩大。
 */
const LEGAL_INJECTION_HEADINGS = [
  "【强制 worktree 隔离】",
  "【本次未启用 worktree 隔离】",
  "【cwd 事实】",
  "【如何核实】",
  "【操作纪律】",
  "【唯一例外】",
  "【隔离语义",
  "【mandatory worktree isolation】",
  "【the cwd fact】",
  "【the sole exception】",
  "【isolation semantics",
  "【how to verify】",
  "【operating discipline】",
  "【worktree isolation is not enabled",
  // 第三层「条件性约束」里的派发事实项：它是**条件触发的运行时事实**，
  // 与注入口径同性质（`a freshly created tree may lack node_modules` 是**描述**，
  // 不是「禁止 ⇒ 可选」的授权）。实测：en 隔离派发曾因这一行被判 contradiction。
  // 微小改动/轻量任务快速通道：patch/chore 的**类型策略豁免块**（`worktree.<lang>.md`），
  // 它合法地同时写「允许直接在当前工作区修改」与「main 仍为只读，禁止直接修改 main」
  // ——那是该类型策略的完整边界声明，不是本条纪律被注入互斥要求。
  // 实测：S1（chore 共享派发）曾因这一行被判 contradiction，进而 measure 整体 exit=1。
  "【微小改动/轻量任务快速通道】",
  "【minor change/lightweight task fast path】",
  "- **isolated worktree**",
  "- **isolated worktree (独立工作树)**",
  "- **共享工作区**",
  "- **shared workspace**",
];

/** 该行是否是注入块的**标题行**。 */
function isLegalInjectionHeading(line: string): boolean {
  const t = String(line ?? "").trim().toLowerCase();
  if (!t) return false;
  return LEGAL_INJECTION_HEADINGS.some((h) => t.startsWith(h.toLowerCase()));
}

/** 全部**已审定的纪律正文行**（六组真实渲染 × 五条，归一化后）——纪律正文的身份证。
 *
 *  用于给注入块划终点：遇到纪律行就停，保证排除面**永远不会**吞掉纪律正文。
 *  惰性求值并缓存（首次调用读资产；`resetExecutionProfileRuleBlocksForTesting` 会一并复位）。 */
let ACCEPTED_LINE_IDENTITY: Set<string> | null = null;
function acceptedLineIdentity(): Set<string> {
  if (!ACCEPTED_LINE_IDENTITY) {
    const set = new Set<string>();
    for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
      for (const lang of ["zh", "en"] as const) {
        for (const profile of EXECUTION_PROFILES) {
          for (const line of executionProfileRuleBlocks()[item][lang][profile] ?? []) set.add(normalizeRuleLine(line));
        }
      }
    }
    ACCEPTED_LINE_IDENTITY = set;
  }
  return ACCEPTED_LINE_IDENTITY;
}

/** 判断**一行**是否隶属已知合法注入块（按整个块判定，见上）。
 *
 *  实现取「整块行集合」再查行号，故多做一次 O(行数) 扫描；对提示词量级（数百行）无虞。
 *  为让 {@link detectRuleContradiction} 的逐行循环保持 O(n)，这里暴露的是
 *  {@link legalInjectionLineIndexes}（一次算出全部被排除的行号）。 */
function legalInjectionLineIndexes(lines: string[]): Set<number> {
  const identity = acceptedLineIdentity();
  const excluded = new Set<number>();
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) { inBlock = false; continue; }
    if (isLegalInjectionHeading(raw)) { inBlock = true; excluded.add(i); continue; }
    if (!inBlock) continue;
    // 纪律正文行永远优先：注入块到此为止，纪律行**不**被排除。
    if (identity.has(normalizeRuleLine(raw))) { inBlock = false; continue; }
    excluded.add(i);
  }
  return excluded;
}

/** 一条规则的**完整判定结果**（每个子判定单独可断言 ⇒ 判据 6「不依赖单一信号」）。 */
export interface RuleBlockVerdict {
  item: ExecutionProfileCoreItem;
  ok: boolean;
  /** 该条在产物里**已审定正文行**的命中数与其门槛。 */
  matched: number;
  accepted: number;
  minBodyLines: number;
  /** 失败原因（去重后的分类标签，便于断言「红在哪一处」）。 */
  reasons: Array<"absent" | "reversed" | "optional" | "unmodal" | "contradiction" | "reversal" | "tokens" | "heading-only">;
  /** 明细（每类命中的具体子句/行），测试据此点名。 */
  details: { reversed: string[]; optional: string[]; contradiction: string[]; missingTokens: string[] };
}

/** 汇总判定：`ok` 需要**全部**子判定同时成立。
 *
 *  刻意不设「任一信号通过即绿」的短路：每个子判定守住一种变异，缺谁都留一个漏报面。 */
export function verifyExecutionProfileRuleBlock(
  text: string,
  item: ExecutionProfileCoreItem,
  lang: "zh" | "en",
  profile: ExecutionProfile,
): RuleBlockVerdict {
  const facts = EXECUTION_PROFILE_RULE_BLOCKS[item];
  const { matched, accepted } = countAcceptedRuleLines(text, item, lang, profile);
  const polarity = analyzeRulePolarity(text, item, lang, profile);
  const contradiction = detectRuleContradiction(text, item, profile);
  const reversal = detectRuleActionReversal(text, item, profile);
  const normalizedText = normalizeRuleLine(text);
  const missingTokens = facts.requiredDataTokens.filter((t) => !normalizedText.includes(normalizeRuleLine(t)));

  const reasons: RuleBlockVerdict["reasons"] = [];
  const hasHeading = facts.headingForms.some((f) => String(text ?? "").toLowerCase().includes(f.toLowerCase()));
  if (matched.length < facts.minBodyLines) {
    reasons.push("absent");
    // 标题在、正文不在 ⇒ 单独点名「只有标题」这种变异体（变异 ② 的可读标签）。
    if (hasHeading) reasons.push("heading-only");
  }
  if (polarity.reversed.length) reasons.push("reversed");
  if (polarity.optional.length) reasons.push("optional");
  if (polarity.unmodal) reasons.push("unmodal");
  if (contradiction.length) reasons.push("contradiction");
  if (reversal.length) reasons.push("reversal");
  if (missingTokens.length) reasons.push("tokens");

  return {
    item,
    ok: reasons.length === 0,
    matched: matched.length,
    accepted: accepted.length,
    minBodyLines: facts.minBodyLines,
    reasons,
    details: { reversed: polarity.reversed, optional: polarity.optional, contradiction: [...contradiction, ...reversal], missingTokens },
  };
}

/** v1.4.0-B / g-710：返回**未覆盖**的不可裁剪项（空数组 = 五条齐全且各自有效）。
 *
 *  ⚠️ 这是**唯一**的判定入口：host 派发侧、`scripts/measure-execution-prompt.mjs` 与
 *  `scripts/g707-prompt-guards.mjs` 的 G6 **都调它**，不各写一套（否则会出现「一处红一处绿」）。
 *
 *  `profile` / `lang` 缺省时按「有任一档足以承载该条」的**宽松**口径求值（兼容历史调用方
 *  只传一段正文的情形）：任一 (profile, lang) 组合判定通过即视为该条有效。
 *  派发侧与 G6 一律**显式传入**真实的档位与语种，走严格口径。
 */
export function missingExecutionProfileCoreItems(
  text: string,
  opts: { profile?: ExecutionProfile | string | null; lang?: "zh" | "en" | string | null; detail?: RuleBlockVerdict[] } = {},
): ExecutionProfileCoreItem[] {
  const profile = opts.profile === undefined || opts.profile === null ? null : normalizeExecutionProfile(opts.profile);
  const langs: Array<"zh" | "en"> = opts.lang === "zh" || opts.lang === "en" ? [opts.lang] : ["zh", "en"];
  const profiles: ExecutionProfile[] = profile ? [profile] : [...EXECUTION_PROFILES];
  const detail = opts.detail;
  const missing: ExecutionProfileCoreItem[] = [];
  for (const item of EXECUTION_PROFILE_CORE_ITEMS) {
    let anyOk = false;
    let lastVerdict: RuleBlockVerdict | null = null;
    for (const lang of langs) {
      for (const p of profiles) {
        const v = verifyExecutionProfileRuleBlock(text, item, lang, p);
        lastVerdict = v;
        if (v.ok) { anyOk = true; if (detail) detail.push(v); break; }
        if (detail) detail.push(v);
      }
      if (anyOk) break;
    }
    if (!anyOk && lastVerdict) missing.push(item);
  }
  return missing;
}

/** 兼容导出：五条不可裁剪项在资产里的**标题锚点**（仅用于可读报错与历史调用方；
 *  **不得**用它当判定依据——那正是 g-710 修掉的漏报口径）。 */
export const EXECUTION_PROFILE_CORE_ANCHORS: Record<ExecutionProfileCoreItem, readonly string[]> = {
  worktree_isolation: ["工作树隔离", "worktree isolation"],
  criteria_integrity: ["判据完整性", "criteria integrity"],
  no_test_weakening: ["不削弱测试", "no test weakening", "削弱既有测试", "weaken existing test"],
  delivery_evidence: ["交付证据", "delivery evidence", "evidence: suite=<id>"],
  human_gate: ["人工裁决边界", "human adjudication boundary", '绝不自行 graph_transition 到 "delivered"', 'never call graph_transition to "delivered"'],
};

/* ============================================================================
 * g-473：harness 工具名依赖收口（shell 名解析 / 白名单求交 / 缺能力诊断）
 *
 * 缺陷背景：DSH 在 win32 上**不注册** `bash`（注册 `pwsh`；见 dsh-tool-pwsh 与 profile 的
 * `preset-standard`），而 `@deepseek-ai/dsh-tools` 的 `restrict()` 对未知名**硬抛错**
 * （`names unknown global tool`）。本插件曾把 shell 工具名硬编码进角色白名单 / 必需清单 / 文案，
 * 于是 Windows 上 reviewer、collector、executor-minimal 三条派发路径**必然**起不来。
 *
 * 收口口径：
 *  1. shell 名由**宿主探针**在派发时解析（候选表中的首个可用者），core 不 import 任何宿主模块，
 *     只消费 {@link ToolCapabilityContext} 的两个纯量（函数 + 平台字符串）。
 *  2. 白名单整体与「当前 scope 实际存在的名字」求交（缺 dsh-tool-web 时 web_* 静默剔除，不炸）；
 *     **无探针时不裁剪**（保持既有语义，兼容非宿主调用方）。
 *  3. 必需工具缺失 ⇒ 产出点名缺失项 + 探针来源 + 候选与回落值的可读诊断，**调用方不得派发**。
 * ========================================================================== */

/** shell 工具名候选（按优先级）；解析结果必是其一首个被探针判定可用者。 */
export const SHELL_TOOL_CANDIDATES = ["bash", "pwsh"] as const;

/** 白名单 / 必需清单里的 shell **槽位占位符**：构造过滤器与必需清单时替换为解析结果。 */
export const SHELL_TOOL_SLOT = "<shell>";

/** 提示词 / 纪律文案里的 shell **占位符**：渲染时用 {@link renderShellToolText} 替换为解析结果。 */
export const SHELL_TOOL_TOKEN = "{{shell}}";

/** 宿主能力探针上下文。
 *
 *  - `available(name)`：该名在**当前 agent scope**下是否可用。宿主用
 *    `tools.get(name, parentAgent)` 探测（Agent 实例即 scope key）——为真 ⇒ 该名必在
 *    `restrictableNames` 内（`visible ⊆ restrictableNames`）⇒ `restrict()` 必接受。
 *    **不能用无 scope 的 `tools.get(name)`**：那只覆盖 global 层，而模型面向工具注册在
 *    agent preset 平面（祖先层），会全判 false。
 *  - `platform`：探针不可用时的平台回落（`win32` ⇒ pwsh，否则 bash）；缺省读
 *    `platform.ts` 的 `getPlatform()`（平台判定的**唯一注入点**，可用 `setPlatformForTesting` 模拟 win32）。 */
export interface ToolCapabilityContext {
  available?: (name: string) => boolean;
  platform?: string;
}

/** shell 名解析结果。`name === null` 表示**探针在场但候选全不可用**（缺 shell ⇒ 诊断 + 不派发）。 */
export interface ShellToolResolution {
  name: string | null;
  source: "probe" | "probe-missing" | "platform-fallback";
  candidates: readonly string[];
  platform: string | null;
}

/** 解析当前组合的 shell 工具名：候选里首个 `available === true` 者；无探针回落平台默认。 */
export function resolveShellTool(cap?: ToolCapabilityContext): ShellToolResolution {
  const platform = (() => {
    const explicit = cap?.platform;
    if (typeof explicit === "string" && explicit) return explicit;
    // g-284：平台判定只经 platform.ts 的 getPlatform()（`setPlatformForTesting` 可模拟 win32）。
    try {
      const p = getPlatform();
      return typeof p === "string" && p ? p : null;
    } catch {
      return null;
    }
  })();
  const probe = cap?.available;
  if (typeof probe === "function") {
    for (const candidate of SHELL_TOOL_CANDIDATES) {
      let ok = false;
      try {
        ok = probe(candidate) === true;
      } catch {
        ok = false;
      }
      if (ok) return { name: candidate, source: "probe", candidates: SHELL_TOOL_CANDIDATES, platform };
    }
    return { name: null, source: "probe-missing", candidates: SHELL_TOOL_CANDIDATES, platform };
  }
  return {
    name: platform === "win32" ? "pwsh" : "bash",
    source: "platform-fallback",
    candidates: SHELL_TOOL_CANDIDATES,
    platform,
  };
}

/** 探针判定：`true`/`false` 为判定结果；**无探针返回 `null`（无法判定，不得据此收紧或阻断）**。 */
export function probeAvailable(cap: ToolCapabilityContext | undefined, name: string): boolean | null {
  const probe = cap?.available;
  if (typeof probe !== "function") return null;
  try {
    return probe(name) === true;
  } catch {
    return false;
  }
}

/** 缺 shell 时的诊断标签（点名候选，说明任一即可）。 */
export function shellSlotLabel(shell: ShellToolResolution): string {
  return `shell(${shell.candidates.join(" | ")})`;
}

/** 文案占位符渲染：`{{shell}}` → 解析出的 shell 名；缺 shell 时用中性的「shell」。 */
export function renderShellToolText(text: string, shell: ShellToolResolution | string | null | undefined): string {
  const name = typeof shell === "string" ? shell : shell?.name ?? null;
  return text.split(SHELL_TOOL_TOKEN).join(name ?? "shell");
}

/** 展开 shell 槽位并按需与可用名求交。
 *
 *  - 槽位：替换为解析出的 shell 名；**缺 shell（`name === null`）⇒ 整条剔除**（是否派发由诊断决定）。
 *  - 求交：**仅在有探针时**裁剪（探针为真 ⇒ 必被 `restrict()` 接受）；无探针时原样保留，不无谓收紧。 */
export function expandRoleToolList(list: readonly string[], cap?: ToolCapabilityContext): string[] {
  const shell = resolveShellTool(cap);
  const out: string[] = [];
  for (const raw of list) {
    const name = raw === SHELL_TOOL_SLOT ? shell.name : raw;
    if (!name || out.includes(name)) continue;
    if (probeAvailable(cap, name) === false) continue;
    out.push(name);
  }
  return out;
}
