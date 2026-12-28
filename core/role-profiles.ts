// extracted from core/ops.ts (g-746)

import { SHELL_TOOL_SLOT, SHELL_TOOL_TOKEN, SUBAGENT_MODES, expandRoleToolList, normalizeExecutionProfile, readCorePromptAsset, renderShellToolText, resolveShellTool } from "./execution-profile.ts";
import type { ExecutionProfile, SubagentMode, ToolCapabilityContext } from "./execution-profile.ts";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
/** g-191：graph-minimal 极简模式下的严格工具白名单过滤器（shell 走槽位，构造时解析）。 */
export const GRAPH_MINIMAL_ALLOWED_TOOLS = [
  SHELL_TOOL_SLOT,
  "edit",
  "read",
  "write",
  "graph_report_status",
  "graph_transition",
] as const;

export function toolFilterForMode(mode: SubagentMode): { allow?: readonly string[] } | undefined {
  if (mode === "minimal") {
    return { allow: expandRoleToolList(GRAPH_MINIMAL_ALLOWED_TOOLS) };
  }
  return undefined;
}

// ===== g-242：子代理角色枚举与能力 Profile 契约 =====
export const SUBAGENT_ROLES = ["supervisor", "executor", "collector", "reviewer", "pm", "summarizer"] as const;
export type SubagentRole = (typeof SUBAGENT_ROLES)[number];

export function normalizeSubagentRole(role: unknown): SubagentRole | null {
  if (typeof role !== "string") return null;
  const r = role.trim().toLowerCase();
  if ((SUBAGENT_ROLES as readonly string[]).includes(r)) {
    return r as SubagentRole;
  }
  return null;
}

export interface RoleProfile {
  id: SubagentRole;
  name: string;
  description: string;
  readOnly: boolean;
  disciplineTitle: string;
  disciplineLines: readonly string[];
  requiredTools: readonly string[]; // 提示词要求该角色必须使用的工具
  allowedTools: {
    standard?: readonly string[]; // undefined 表示无裁剪（所有可用工具）
    minimal: readonly string[];
  };
  // g-473：字段名沿用历史契约（不改名以免破坏既有角色契约断言）；**值**里的 shell 名一律走
  // {{shell}} 占位符，渲染时用 renderShellToolText 解析，不再硬编码某一个平台的工具名。
  bashPermissionNote?: string;
}

/** 所有子代理共有的 timeline 行为边界：不读 supervisor.timeline，也不依赖工具报错兜底。 */
export const TIMELINE_SUBAGENT_MASK_BOUNDARY =
  "始终禁止调用 timeline_*；这是宿主 mask 的行为边界，不依赖调用报错兜底";

export const ROLE_PROFILES: Record<SubagentRole, RoleProfile> = {
  supervisor: {
    id: "supervisor",
    name: "主管 (Supervisor)",
    description: "全局规划、排期、派发、复核、记忆沉淀与生命周期裁决的主管角色。",
    readOnly: false,
    disciplineTitle: "主管工作纪律与底线契约",
    disciplineLines: [
      "1. 只做规划、派发、把关、复核——常规实现一律派发子代理；",
      "2. 轻量改动特权：低风险一句话决策或微小修改可直接在当前会话执行；",
      "3. 阶段变化与关键节点自报进展：调用 graph_report_supervisor_status 自报状态（常规细微动作无需机械汇报）；",
      "4. 人工裁决关口：review→delivered 必须经负责人 verdict 裁决，绝不自行 delivered。",
    ],
    requiredTools: ["graph_report_supervisor_status", "graph_start_attempt", "graph_resolve_accept"],
    allowedTools: {
      standard: undefined,
      minimal: ["read", "graph_report_supervisor_status", "graph_start_attempt", "graph_transition", "graph_resolve_accept"],
    },
  },
  executor: {
    id: "executor",
    name: "执行者 (Executor)",
    description: "专注目标实现、代码编写、验证测试、自报状态与泳道流转的执行子代理。",
    readOnly: false,
    disciplineTitle: "dsh-graph 执行子代理通用执行纪律",
    disciplineLines: [
      "1. 状态汇报：仅在开始开工、阶段转变、遇到阻塞、本轮完成4类有限关键节点调用 graph_report_status 自行更新 status_line（尽量 20 字内），长任务适度节流心跳，严禁每个动作机械追加汇报；",
      "2. 结束收尾更新：在即将空闲或收尾前，务必调用 graph_report_status 将状态更新为完成态（如「本轮完成/空闲待命」）；",
      "3. 泳道流转：开工时若非 in_progress 则调用 graph_transition(to='in_progress')；完成后必须 graph_transition(to='review') 停轮等待复核；遇到阻塞 graph_transition(to='blocked', reason=...)；",
      "4. 绝不自行 delivered：禁止直接 graph_transition 到 delivered——delivered 属于负责人与主管的 human gate 裁决关口；",
      "5. 严格遵守环境隔离要求与质量判据核验，未通过判据不可声明完成。",
      // ⚠️ 只允许在数组**末尾追加**：core/tests/role-contract-g253.test.ts 逐字锚定本数组的 [0] 与
      // supervisor 的 [2]，另有「绝不自行 delivered」「严格遵守环境隔离要求」的存在性断言——插到前面必红。
      // g-326（测试力度分级）此前误判 disciplineLines 为「未被渲染的死文本」而漏写；实际
      // buildSubagentDefaultPersona（见下）会逐行展开进子代理 Persona，故此处补齐，避免 persona 与
      // attempt prompt 长期两套口径。
      "6. 测试力度按改动性质分级（不为不值得单测的改动凑断言）：一档｜零行为逻辑改动（文案/标签/i18n 字符串、注释、文档、纯样式）不要求新增单测，但必须给出既有测试全绿 + 构建/语法检查通过（或真机目视）的实际证据；二档｜小幅逻辑改动（分支/数据变换/边界错误处理）要有针对性单测覆盖被改分支且原行为不回归；三档｜新增功能/契约变更/核心层重写/并发与状态机要完整单测 + 边界与负向用例，必要时做「改坏就会红」的负向对照；绝不因「轻量/文案」跳过、删改或削弱既有测试，也不降低判据门禁与人工 gate。",
      // g-312（断言化证据）：与 formatAttemptDiscipline 的 zh 纪律条目 4 同口径——persona 与 attempt
      // prompt 必须是同一套证据规范（真源在此，prompt 侧是投递副本）。
      "7. 证据形式：交付证据只写单行结构化概要（一套件一行、单条 ≤160 字符），格式为 `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`，并给出断言命令与结论；禁止向证据台账、评论区或回复倾倒多行 JSON、DOM dump、切片数据、原始日志与围栏代码块；运行态不变式一律沉淀为自动化断言，仅 UI 视觉层不可代码化的部分保留轻量截图核验。",
      `8. ${TIMELINE_SUBAGENT_MASK_BOUNDARY}；执行 attempt 的进度/阻塞只经 graph_report_status 回报主管。`,
    ],
    requiredTools: ["graph_report_status", "graph_transition", "read", "write", "edit", SHELL_TOOL_SLOT],
    allowedTools: {
      standard: undefined,
      minimal: GRAPH_MINIMAL_ALLOWED_TOOLS,
    },
    bashPermissionNote: `${SHELL_TOOL_TOKEN} 具备当前环境真实执行权限，受当前工作区与沙盒策略约束。`,
  },
  collector: {
    id: "collector",
    name: "收集者 (Collector)",
    description: "专注上下文信息收集、附件安全存储与卡片回填的子代理；依托卡片生命周期协作，不创建虚假 attempt 报状态。",
    readOnly: false,
    disciplineTitle: "dsh-graph 收集子代理通用协作纪律",
    disciplineLines: [
      "1. 卡片生命周期状态契约：收集进度依托卡片生命周期（empty → collecting → filled → reviewed）与平台生命周期，不创建虚假 attempt，绝不调用 graph_report_status；",
      "2. 规范回填：收集完成后调用 graph_fill_card 回填内容（text 写全文，summary ≤100 字摘要），卡片自动置为 filled 状态；",
      "3. 附件安全：若有附件统一调用 graph_store_attachment 安全落盘，正文使用 @att/<name> 引用，禁止越界路径；",
      "4. 绝不自行复核：禁止调用 graph_review_card，卡片回填后等待主管/负责人复核；",
      "5. 严格限定范围：只收集并回填指定绑定的卡片，不得修改其他 goal 或 card，不进行目标状态流转或派发执行。",
      `6. ${TIMELINE_SUBAGENT_MASK_BOUNDARY}；收集进度仍只走卡片生命周期，不创建 attempt。`,
    ],
    requiredTools: ["graph_fill_card", "graph_store_attachment", "read"],
    allowedTools: {
      standard: ["read", "glob", "grep", SHELL_TOOL_SLOT, "web_search", "web_fetch", "graph_fill_card", "graph_store_attachment", "graph_memory_recall"],
      minimal: ["read", SHELL_TOOL_SLOT, "web_search", "web_fetch", "graph_fill_card", "graph_store_attachment"],
    },
    bashPermissionNote: `${SHELL_TOOL_TOKEN} 具备当前环境执行权限（供信息收集、代码检索与本地命令调研）；白名单裁剪非强安全沙箱，安全边界遵循单用户 owner-trusted 模型。`,
  },
  reviewer: {
    id: "reviewer",
    name: "复核者 (Reviewer)",
    description: "只读审查代码变更、运行只读测试与验证判据、输出 review 意见的审查子代理；不默认暴露无关管理写工具与代码修改工具。",
    readOnly: true,
    disciplineTitle: "dsh-graph 复核子代理只读审查纪律",
    disciplineLines: [
      "1. 只读审查职责：专注代码审阅、测试验证与质量判据核对，仅输出客观评审报告与建议；",
      "2. 不篡改代码与管理状态：不暴露且不调用 edit/write 修改代码，不调用任何 graph_* 管理写工具（如 graph_create_goal, graph_start_attempt, graph_transition, graph_resolve_accept 等）；",
      "3. 裁决归属 Human Gate：评审通过与否由主管/负责人根据审查报告进行 verdict 裁决，reviewer 绝不越权自行通过或关闭目标；",
      `4. ${SHELL_TOOL_TOKEN} 权限说明：如保留 ${SHELL_TOOL_TOKEN}，仅用于运行只读测试（如单元测试、静态检查、git diff 等），其实际拥有当前工作区的本地执行权限；工具过滤非强安全沙箱，遵循单用户 owner-trusted 安全基线。`,
      `5. ${TIMELINE_SUBAGENT_MASK_BOUNDARY}；评审结论只写入既定 review 回报。`,
    ],
    requiredTools: ["read", SHELL_TOOL_SLOT],
    allowedTools: {
      standard: ["read", "glob", "grep", SHELL_TOOL_SLOT, "graph_memory_recall", "web_search", "web_fetch"],
      minimal: ["read", SHELL_TOOL_SLOT],
    },
    bashPermissionNote: `${SHELL_TOOL_TOKEN} 具备当前环境真实执行权限（用于运行单元测试、类型检查与 git diff 等只读验证）；工具白名单裁剪非强安全沙箱，安全边界遵循单用户 owner-trusted 模型。`,
  },
  pm: {
    id: "pm",
    name: "产品经理 (PM)",
    description: "只读分析目标定义、背景价值与质量判据并提供润色建议的 Agent；不暴露任何管理写工具与代码修改工具。",
    readOnly: true,
    disciplineTitle: "dsh-graph 产品经理只读定义与润色纪律",
    disciplineLines: [
      "1. 只读建议职责：只向主管 Agent 返回“目标定义/润色建议”，不直接修改目标文件；",
      "2. 管理写工具由角色工具白名单物理拦截（不暴露）；只读与记忆检索类工具按白名单可用，不改变状态、版本、判据或执行语义；",
      "3. 不暴露代码修改与执行工具：不暴露 edit、write 与 shell 执行工具（bash、pwsh 均不暴露），物理防止篡改源码或产生非预期执行副作用；",
      "4. 保留原意：围绕价值、背景、范围、可验证判据与风险给出简洁润色，供人工或主管决策采纳。",
      `5. ${TIMELINE_SUBAGENT_MASK_BOUNDARY}；建议只经既定 PM 回报返回主管。`,
    ],
    requiredTools: ["read"],
    allowedTools: {
      standard: ["read", "glob", "grep", "graph_memory_recall", "web_search", "web_fetch"],
      minimal: ["read"],
    },
  },
  // g-374 F2（负责人反馈：重新摘要用户主动触发，流程类似产品经理润色 goal ⇒ 发专用子代理来创建文件）：
  // 专用「完成摘要撰写员」。它**是** LLM（产出正文），但写入器仍零 LLM：正文经 graph_refresh_results
  // 的 content 通道落盘，归档/机器头/路径全部由写入器统一负责 ⇒ 摘要质量与归档纪律解耦。
  summarizer: {
    id: "summarizer",
    name: "完成摘要撰写员 (Summarizer)",
    description: "只读分析目标详情与交付证据、产出规范化完成摘要（改动 / 影响 / 注意）并经结果写入工具落盘的专用子代理；不改代码、不改目标状态。",
    readOnly: false,
    disciplineTitle: "dsh-graph 完成摘要撰写纪律",
    disciplineLines: [
      "1. 单一产出：只为指定目标写完成摘要，不修改任何源码、判据、状态或版本，不调用 graph_transition / graph_create_goal 等管理写工具；",
      "2. 内容要求：结合目标详情（目标描述与硬约束、各 attempt 的 brief 与提交、结果文件、评论与返工 handoff）提炼「这个目标具体涉及哪些改动、有什么影响、什么值得注意」；严禁复述卡片上已能看到的字段（标题 / 状态 / 版本 / attempt 计数）；",
      "3. 落盘方式：正文写好后必须调用 graph_refresh_results(goal=…, content=…) 落盘——旧版归档、机器头、路径与截断由写入器统一负责，不得用 write/edit 直接写 results.md；",
      "4. 如实与克制：只写有据可查的事实（判据原文、文件路径、commit、命令），不编造未发生的改动与验证结论；不确定的写成「未验证 / 待确认」；",
      "5. 语言与篇幅：与目标 locale 一致，主干精炼（建议 ≤ 4000 字），不做跨目标汇总、不画图表。",
      `6. ${TIMELINE_SUBAGENT_MASK_BOUNDARY}；摘要只经 graph_refresh_results 落盘。`,
    ],
    requiredTools: ["graph_refresh_results", "read"],
    allowedTools: {
      // 归因红线（F5 第 6 条）：**不得**给 summarizer 结果写入工具（graph_write_results）——
      // 它只能经 graph_refresh_results 写目标级 results.md；attempt 级 results-att-*.md 由 F1 截获路径独占，
      // 否则 summarizer 作为子代理会被 childId→attempt 归因路径误当成执行者、污染 attempt 结果面。
      standard: ["read", "glob", "grep", "graph_memory_recall", "graph_refresh_results"],
      minimal: ["read", "graph_refresh_results"],
    },
  },
};

export function getRoleProfile(role: SubagentRole): RoleProfile {
  return ROLE_PROFILES[role] ?? ROLE_PROFILES.executor;
}

/** g-480（负责人裁决）：**模块关闭 ⇒ 角色档案自适应**（唯一真源；宿主只消费，不另抄一份映射）。
 *
 *  背景：关闭 `attachments` 时，collector 的 `requiredTools` 里仍有 `graph_store_attachment`，
 *  于是「工具面已裁、能力自检却点名缺工具」⇒ 旧语义只能**拒绝派发** collector（fail-closed）。
 *  裁决改为：角色**随模块自适应** —— 模块关 ⇒ 该模块的受管工具名从该角色档案里同步消去，
 *  档案面（persona 文本）也不再提及它 ⇒ 角色照常可派发、且不会去调用不存在的工具。
 *
 *  收口（**必须**在任何「能力自检 / 工具过滤 / persona 渲染」处统一走本函数）：
 *   · 工具面：`requiredTools` 与 `allowedTools.{standard,minimal}` 去掉受管工具名；
 *   · 文本面：`description` / `disciplineTitle` / `disciplineLines` / `bashPermissionNote` 复用
 *     `stripModuleToolMentions` **按行**剔除 —— 无可剔时该方法返回**同一字符串** ⇒ 未配置/全开
 *     路径逐字节不变（且此时直接返回原对象，连拷贝都不发生）。
 *
 *  与「宿主真缺工具」严格区分：后者（g-473 的 `probeAvailable(cap, name) === false`）是**宿主能力**
 *  缺失 ⇒ 仍然 fail-closed 拒绝派发；本函数只改变「该模块的工具是否算必需/可用」，不吞任何探针结论。
 */
export function moduleAwareRoleProfile(
  role: SubagentRole,
  switches?: ModuleSwitches | null,
): RoleProfile {
  const base = getRoleProfile(role);
  const disabled = switches?.disabledTools ?? [];
  if (!disabled.length) return base; // 全开 ⇒ 原对象
  const keep = (list?: readonly string[]): readonly string[] | undefined =>
    (list === undefined ? undefined : list.filter((n) => !disabled.includes(n)));
  const adapted = {
    ...base,
    description: stripModuleToolMentions(base.description, disabled),
    disciplineTitle: stripModuleToolMentions(base.disciplineTitle, disabled),
    disciplineLines: base.disciplineLines.map((line) => stripModuleToolMentions(line, disabled)),
    bashPermissionNote:
      base.bashPermissionNote === undefined ? undefined : stripModuleToolMentions(base.bashPermissionNote, disabled),
    requiredTools: keep(base.requiredTools) ?? [],
    allowedTools: { standard: keep(base.allowedTools.standard), minimal: keep(base.allowedTools.minimal) ?? [] },
  };
  // 关闭的模块与本角色档案无关（例如只关纸条，任何角色档案都不提纸条工具）⇒ 仍返回原对象（零拷贝）。
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return adapted.description === base.description
    && adapted.disciplineTitle === base.disciplineTitle
    && adapted.bashPermissionNote === base.bashPermissionNote
    && same(adapted.requiredTools, base.requiredTools)
    && same(adapted.allowedTools.standard, base.allowedTools.standard)
    && same(adapted.allowedTools.minimal, base.allowedTools.minimal)
    ? base : adapted;
}

/** g-480：某模块关闭时**档案会随之自适应**的角色清单（按 `SUBAGENT_ROLES` 顺序）。
 *
 *  由**真实档案 diff** 推出（不是第二份映射副本）⇒ 谁往某角色档案里加了受管工具名，本清单自动跟随；
 *  `schema_hints.modules.per_module[*].roles` 据此如实登记「谁的档案面会被裁」（空 = 只影响工具面）。
 */
export function rolesAdaptedByModule(module: HarnessModuleId): SubagentRole[] {
  if (!(HARNESS_MODULE_IDS as readonly string[]).includes(module)) return [];
  if ((MODULE_TOOL_NAMES[module] ?? []).length === 0) return []; // 空工具集（automation_prompts）⇒ 无档案受影响
  const switches = resolveModuleSwitches({ modules: { [module]: false } });
  const shape = (p: RoleProfile) => JSON.stringify([
    p.requiredTools,
    p.allowedTools.standard ?? null,
    p.allowedTools.minimal,
    p.description,
    p.disciplineTitle,
    p.disciplineLines,
    p.bashPermissionNote ?? null,
  ]);
  return SUBAGENT_ROLES.filter((role) => shape(ROLE_PROFILES[role]) !== shape(moduleAwareRoleProfile(role, switches)));
}

export function toolFilterForRole(
  role: SubagentRole,
  mode?: SubagentMode | null,
  cap?: ToolCapabilityContext,
  switches?: ModuleSwitches | null,
): { allow?: readonly string[] } | undefined {
  const profile = moduleAwareRoleProfile(role, switches);
  const normalizedMode = mode ? normalizeSubagentMode(mode) : "standard";
  if (normalizedMode === "minimal") {
    return { allow: expandRoleToolList(profile.allowedTools.minimal, cap) };
  }
  // g-473：`standard: undefined` 语义**必须保持不裁剪**（executor 标准模式 = 所有可用工具）。
  if (profile.allowedTools.standard === undefined) {
    return undefined;
  }
  return { allow: expandRoleToolList(profile.allowedTools.standard, cap) };
}

/** g-191：构建 dsh-graph 默认子代理专属 Persona，将通用执行纪律沉淀为系统级 Persona（单一真源来自 ROLE_PROFILES.executor.disciplineLines） */
export function buildSubagentDefaultPersona(goalId?: string, attemptId?: string): string {
  const lines = [
    "You are a professional software engineering subagent executing tasks within the dsh-graph goal framework.",
    "",
    "## dsh-graph 子代理通用执行纪律",
    "",
    ...ROLE_PROFILES.executor.disciplineLines,
  ];
  if (goalId && attemptId) {
    lines.push(`\n当前派发目标：${goalId}，执行 attempt：${attemptId}`);
  }
  return lines.join("\n");
}

/** 校验并规范化子代理模式：仅接受受控枚举；无效值/空安全回退 null（由上层决定默认）。 */
export function normalizeSubagentMode(mode: unknown): SubagentMode | null {
  if (typeof mode !== "string") return null;
  const m = mode.trim().toLowerCase();
  if (m === "") return null;
  if ((SUBAGENT_MODES as readonly string[]).includes(m)) {
    return m as SubagentMode;
  }
  return null;
}

/** 模式策略提示词片段（仅影响执行策略/提示参数，不越过凭据/provider边界，不接受命令注入）
 *
 *  g-496：正文真源 = 公共层 `prompts/subagent-mode.{zh,en}.md`（**唯一事实源**，
 *  代码不再持有第二副本）。本常量仍是**导出的可变表**、键集合仍恰为 SUBAGENT_MODES、
 *  `standard` 仍为空串（standard 不注入模式段）—— 既有 API 与断言口径不变。
 *
 *  `minimal` 是**普通数据属性**（可写、可枚举、可配置），初值在**模块加载时**从资产读入
 *  （`readCorePromptAsset`，缺资产 fail-closed 抛错）。刻意**不用 getter**：getter 是访问器
 *  属性，无 setter 时严格模式（ESM/`tsc` 产物）下写入即抛
 *  `TypeError: Cannot set property minimal of #<Object> which has only a getter`，
 *  会破坏「测试可写入该表做变异对照 / 调用方可覆盖」的既有可变 API。
 *  模式表原本就是**加载期常量正文**，故此处也不需要额外的运行期现读；亦不引入 setter
 *  或 override 状态。 */
export const SUBAGENT_MODE_PROMPTS: Record<SubagentMode, string> = {
  standard: "",
  minimal: readCorePromptAsset("subagent-mode", "zh").replace(/\n+$/, ""),
};

/** g-390：SUBAGENT_MODE_PROMPTS 的英文对照（与 zh 版**同义**，逐 mode 一一对应）。
 *
 *  约束：en 值必须零汉字——英文派发正文出现内置汉字即本次修复的目标缺陷。
 *  与 zh 版一致，standard 为空串（standard 不注入模式段）；同样用普通数据属性。 */
export const SUBAGENT_MODE_PROMPTS_EN: Record<SubagentMode, string> = {
  standard: "",
  minimal: readCorePromptAsset("subagent-mode", "en").replace(/\n+$/, ""),
};

/** g-390：按提示词语言取模式策略片段。
 *
 *  language 只认字面量 "en"；其余（含 undefined/null/"follow"/未知值）一律回落 zh——
 *  与 host 侧 normalizePromptLanguage / resolvePromptLanguage 的默认一致，保证向后兼容：
 *  未显式声明语言的既有调用方得到与修复前**逐字相同**的中文片段。
 *
 *  g-473：片段里的 shell 名走 `{{shell}}` 占位符，渲染时按 `cap` 解析（无 cap ⇒ 平台回落默认，
 *  在非 win32 上与修复前逐字相同）。 */
export function subagentModePrompt(
  mode: SubagentMode,
  language?: string | null,
  cap?: ToolCapabilityContext,
): string {
  const table = language === "en" ? SUBAGENT_MODE_PROMPTS_EN : SUBAGENT_MODE_PROMPTS;
  return renderShellToolText(table[mode] ?? "", resolveShellTool(cap));
}

/** 读取 project.yaml 的 executor.provider/model/mode。
 * 使用 YAML 解析器处理注释、空行和合法标量；配置缺失或解析失败时安全降级。 */
export function readExecutorModel(root: string): { provider: string | null; model: string | null; mode: SubagentMode | null; reasoning_effort?: string | null; execution_profile?: ExecutionProfile | null } {
  const file = join(root, "project.yaml");
  try {
    if (!existsSync(file)) return { provider: null, model: null, mode: null };
    const document = parseYaml(readFileSync(file, "utf8"));
    const executor = document && typeof document === "object" && !Array.isArray(document)
      ? (document as Record<string, unknown>).executor
      : null;
    if (!executor || typeof executor !== "object" || Array.isArray(executor)) {
      return { provider: null, model: null, mode: null };
    }
    const value = (key: string): string | null => {
      const raw = (executor as Record<string, unknown>)[key];
      return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
    };
    const effort = value("reasoning_effort");
    const result: { provider: string | null; model: string | null; mode: SubagentMode | null; reasoning_effort?: string | null; execution_profile?: ExecutionProfile | null } = {
      provider: value("provider"),
      model: value("model"),
      mode: normalizeSubagentMode(value("mode")),
    };
    if (effort) result.reasoning_effort = effort;
    // v1.4.0-B：只在**配置过**该键时才回传 execution_profile（键缺失 ⇒ 不带该属性），
    // 使既有调用方的 deepEqual 形状对「未配置」保持不变；配置了非法值时原样带上字符串，
    // 由 resolveExecutionProfile 判为 malformed 并如实上报——不在这里悄悄吞掉。
    const rawProfile = (executor as Record<string, unknown>).execution_profile;
    if (typeof rawProfile === "string" && rawProfile.trim() !== "") {
      result.execution_profile = normalizeExecutionProfile(rawProfile) ?? (rawProfile.trim() as ExecutionProfile);
    }
    return result;
  } catch {
    return { provider: null, model: null, mode: null };
  }
}

// ===== g-132：workspace 配置管理（project.yaml 安全配置字段读写） =====
// 零依赖行级编辑（保留注释 / 未知键 / 顺序）；写入为「读入全部 lines → 校验 → 逐字段行编辑 →
// 原子写（tmp + rename）」，任一校验失败直接抛 GraphError，不落盘半写入。
// 字段范围（本期）：executor.provider/model、defaults.review、defaults.pk、supervisor.automation、
// prompt_overrides.subagent（子代理补充提示词 workspace 覆盖，三态）。

export interface PromptOverride {
  state: "default" | "override" | "disable";
  value: string | null;
}

/**
 * review 列表字段的**读侧原始值**（g-435 第三轮独立复核 F2）：
 * - `string[]`：合法显式列表（含 `[]`）；
 * - `null`：字段不存在或显式 `null` ⇒ **合法「未配置」**；
 * - 其它（number/boolean/映射/含非字符串元素的数组）：字段**存在但无法判定** ⇒ **畸形**，
 *   原样透出文件中写入的取值供机读判定，**绝不**使用 `invalid:*` 内部哨兵字符串。
 *
 * 不变量：「字段不存在 ⇒ 合法未配置」与「字段存在但不可解析/无法判定 ⇒ 畸形」严格区分；
 * 后者一律 fail-closed（读侧经 `config_malformed`/`invalid_fields` 标注，策略侧安全升级 strict）。
 */
export type ReviewListRawValue =
  | string[]
  | null
  | string
  | number
  | boolean
  | Record<string, unknown>
  | unknown[];

// ===== g-480：harness 模块可选开关（workspace 级单层；未配置 = 各模块默认值）=====
// 范围（负责人钦定，本期固定）：`project.yaml` 的 `modules` 段，**不**做 profile 默认 + workspace 覆盖两层。
// 六个模块中 `request_notes`（纸条，阶段高级功能）默认关闭，其余默认开启；
// 显式 true 才开启纸条，显式 false 才关闭其余模块。
export const HARNESS_MODULE_IDS = ["tags", "memory", "shared_cards", "automation_prompts", "attachments", "request_notes"] as const;
export type HarnessModuleId = (typeof HARNESS_MODULE_IDS)[number];

/** 模块未配置（或配置畸形）时的默认生效值：纸条默认关闭，其余五个模块默认开启。 */
export const HARNESS_MODULE_DEFAULT_ON: Record<HarnessModuleId, boolean> = {
  tags: true,
  memory: true,
  shared_cards: true,
  automation_prompts: true,
  attachments: true,
  request_notes: false,
};

/**
 * 模块 → 受管 `graph_*` 工具名（**唯一映射表**，全仓只此一份；宿主不得另抄一份字面量）。
 *
 * - `automation_prompts` 是**纯提示词面**模块（六键自动化指导段），没有受管工具 ⇒ 空数组。
 * - `shared_cards` 只受管**共享池专属**的五个工具；**不含** `graph_add_card` —— 目标自有卡片是组装
 *   目标的部件（`scope:"goal"`），与共享池是两个不同能力，本期开关不越界禁用后者。
 * - 映射表的**正确性由测试从注册真源校验**（`dsh-graph-host/index.js` 里真实的 `graph_*` 注册清单）：
 *   表里出现未注册的名字、或某个受管工具同时归两个模块，都判红。
 */
export const MODULE_TOOL_NAMES: Record<HarnessModuleId, readonly string[]> = {
  tags: ["graph_set_goal_tags"],
  memory: ["graph_memory_add", "graph_memory_replace", "graph_memory_remove", "graph_memory_recall"],
  shared_cards: [
    "graph_list_shared_cards",
    "graph_attach_shared_card",
    "graph_detach_shared_card",
    "graph_convert_card_to_shared",
    "graph_convert_card_to_owned",
  ],
  automation_prompts: [],
  attachments: ["graph_store_attachment", "graph_delete_attachment"],
  // 纸条（request notes）整块功能切片：工具面 = 两个消费工具；看板 chip/面板、宿主轮询/投递/注入、
  // 独立服务纸条端点与 MCP 纸条工具都按本开关跳过（关闭不删除 `requests/` 数据）。
  request_notes: ["graph_claim_request", "graph_ack_request"],
};

/** 模块开关的判定原因（闭集，供机读）。未配置/畸形都**不抛错**。 */
export type ModuleSwitchReason = "explicit_on" | "explicit_off" | "default_on" | "default_off" | "invalid_value";

export interface ModuleSwitchDecision {
  module: HarnessModuleId;
  /** 生效值：`true` = 该模块可用。 */
  on: boolean;
  /** 是否有**显式**合法布尔配置（含从旧键迁移来的值）。 */
  configured: boolean;
  reason: ModuleSwitchReason;
}

export interface ModuleSwitches {
  switches: Record<HarnessModuleId, ModuleSwitchDecision>;
  /** 被关闭的模块 id（按 HARNESS_MODULE_IDS 顺序）。 */
  disabled: HarnessModuleId[];
  /** 被关闭模块名下的工具名（按 HARNESS_MODULE_IDS 顺序，已去重）。 */
  disabledTools: string[];
}

/** 受管工具名：不传模块 ⇒ 全部受管工具名（按模块顺序、去重）。 */
export function moduleToolNames(module?: HarnessModuleId): string[] {
  if (module !== undefined) {
    if (!(HARNESS_MODULE_IDS as readonly string[]).includes(module)) return [];
    return [...MODULE_TOOL_NAMES[module]];
  }
  const out: string[] = [];
  for (const id of HARNESS_MODULE_IDS) for (const n of MODULE_TOOL_NAMES[id]) if (!out.includes(n)) out.push(n);
  return out;
}

/**
 * 纯函数：由项目配置计算五个模块的生效开关。
 *
 * 不变量（fail-safe、绝不抛错）：
 * - 只有**真布尔** `true`/`false` 算显式配置；`null`/缺失 ⇒ 未配置 ⇒ 按模块默认值
 *   （纸条默认关闭，其余五个默认开启）；
 * - 其它任何取值（字符串 `"true"`、数字、映射……）⇒ `invalid_value`，且**按该模块默认值**处理 ——
 *   绝不从畸形值里猜出与默认相反的取值；
 * - 关闭值只用于**隐藏能力**，从不删除任何数据（判据 5）。
 */
export function resolveModuleSwitches(config: unknown): ModuleSwitches {
  const modules = (config && typeof config === "object" ? (config as any).modules : null) ?? null;
  const switches = {} as Record<HarnessModuleId, ModuleSwitchDecision>;
  const disabled: HarnessModuleId[] = [];
  const disabledTools: string[] = [];
  for (const id of HARNESS_MODULE_IDS) {
    const raw = modules && typeof modules === "object" ? (modules as any)[id] : undefined;
    const defaultOn = HARNESS_MODULE_DEFAULT_ON[id];
    let on = defaultOn;
    let configured = false;
    let reason: ModuleSwitchReason = defaultOn ? "default_on" : "default_off";
    if (raw === true) { on = true; configured = true; reason = "explicit_on"; }
    else if (raw === false) { on = false; configured = true; reason = "explicit_off"; }
    else if (raw !== undefined && raw !== null) { on = defaultOn; configured = false; reason = "invalid_value"; }
    switches[id] = { module: id, on, configured, reason };
    if (!on) {
      disabled.push(id);
      for (const n of MODULE_TOOL_NAMES[id]) if (!disabledTools.includes(n)) disabledTools.push(n);
    }
  }
  return { switches, disabled, disabledTools };
}

/** 便捷入口：直接取「被关闭模块名下的工具名」（关闭名单即 restrict 的 deny 名单来源）。 */
export function disabledModuleTools(config: unknown): string[] {
  return resolveModuleSwitches(config).disabledTools;
}

/** 便捷入口：单模块是否生效（按模块默认值）。 */
export function isModuleEnabled(config: unknown, module: HarnessModuleId): boolean {
  return resolveModuleSwitches(config).switches[module]?.on !== false;
}


/**
 * 纯函数：把**被关闭模块**的工具名从一段提示词文本里抹掉（按行删除），用于保证
 * 「模块关闭后，我们注册的 systemPrompt section 不再引用该模块的工具名」（判据 3）。
 *
 * - 关闭名单为空 / 文本为空 ⇒ **原样返回同一字符串**（未配置全开路径 diff=0 的结构性保证）；
 * - 删除整行而不是替换词：避免把句子削成残句（「用 记录」）；
 * - 只作用于**提示词投影**，绝不改动任何落盘数据（判据 5：关闭 = 隐藏，不删数据）。
 */
export function stripModuleToolMentions(text: string, disabledTools: readonly string[]): string {
  if (!text || !disabledTools || disabledTools.length === 0) return text;
  const lines = text.split("\n");
  let dropped = 0;
  const kept = lines.filter((line) => {
    const hit = disabledTools.some((n) => n && line.includes(n));
    if (hit) dropped += 1;
    return !hit;
  });
  return dropped === 0 ? text : kept.join("\n");
}
