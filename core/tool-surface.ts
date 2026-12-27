/**
 * g-702：会话身份分层的工具可见面（唯一分类真源）。
 *
 * 三层口径（roadmap v1.6.0-F）：
 *  · 普通会话（非主管、非子代理）：帮助 / 只读查询 / 显式接管（`graph_claim_supervisor`）/
 *    只读看板（`graph_board`、`graph_query_goal`）/ 创建 backlog 目标（`graph_create_goal`，
 *    仅不指定 version；带 version 的排期创建仍属主管写边界）；
 *  · 项目主管（project.yaml 的 `supervisor.session` 等于本会话 id）：在普通层之上增加
 *    日常项目管理、派发、评审、验收工具；
 *  · 维护场景（本模块的 `MAINTENANCE_TOOLS`）：修复、特殊解绑、配置、历史管理 —— **不对
 *    任何会话默认暴露**（普通会话与主管会话都看不到）；主管可按需经 `graph_maintenance_mode`
 *    临时开启维护通道（内存态、结束撤去），子代理始终不可见维护工具。
 *
 * 边界（本模块只做**分类**，不碰注册面与授权）：
 *  · 所有 `graph_*` 工具在 apply 期照常全部注册；分层只决定宿主 `tools.restrict({ deny })`
 *    的 deny 候选（会话可见面），不改变任何工具的授权校验；
 *  · 分类表必须与 `dsh-graph-host/index.js` 的真实注册工具名集合**精确相等**（不漏、不多、
 *    不重叠）—— 由 `core/tests/g702-tool-surface-tiers.test.ts` 从注册真源校验；
 *  · 纯数据 + 纯函数，不依赖宿主、不读写文件。
 */

/** 会话可见面层级：`normal` = 普通会话；`supervisor` = 已登记主管会话。 */
export type SessionToolTier = "normal" | "supervisor";

/**
 * g-729：维护通道（仅当前主管会话可显式临时开启）。
 *
 * 维护状态是**内存态**（每会话），不是持久化真源：默认关闭；主管调用
 * `graph_maintenance_mode { action: "enable" }` 后该会话的可见面临时包含 7 个维护工具，
 * `action: "disable"` 后恢复隐藏。普通会话/子代理一律不能开启，且子代理默认不可见维护工具。
 */
export type SessionSurfaceOptions = { maintenance?: boolean };

/** 维护通道开关工具名（仅当前主管会话可调用；子代理不可见）。 */
export const MAINTENANCE_MODE_TOOL = "graph_maintenance_mode";

/**
 * 普通会话可见：帮助、只读查询、只读看板、显式接管入口、backlog 创建。
 * `graph_create_goal` 的写边界由 `needsSupervisorWriteAuth` 收紧：普通会话只允许不指定
 * version 的 backlog 创建；带 version（排期/独立目标）仍须当前主管会话。
 */
export const NORMAL_SESSION_TOOLS: readonly string[] = Object.freeze([
  "graph_help",
  "graph_get_settings",
  "graph_board",
  "graph_query_goal",
  "graph_create_goal",
  "graph_decision_center",
  "graph_list_shared_cards",
  "graph_list_subagents",
  "graph_list_worktrees",
  "graph_memory_recall",
  "graph_validate",
  "graph_claim_supervisor",
]);

/** 主管会话额外可见：日常项目管理、派发、评审、验收（不含低频维护类）。 */
export const SUPERVISOR_DAILY_TOOLS: readonly string[] = Object.freeze([
  // 目标与判据
  "graph_set_criteria",
  "graph_set_goal_scope",
  "graph_transition",
  "graph_move_goal",
  "graph_rename_goal",
  "graph_set_goal_type",
  "graph_set_goal_tags",
  "graph_set_goal_budget",
  "graph_set_relation",
  "graph_amend_goal",
  "graph_set_description",
  "graph_set_directive",
  "graph_add_comment",
  "graph_archive_goal",
  "graph_postpone_goal",
  // 卡片与附件
  "graph_add_card",
  "graph_fill_card",
  "graph_review_card",
  "graph_delete_card",
  "graph_convert_card_to_shared",
  "graph_convert_card_to_owned",
  "graph_attach_shared_card",
  "graph_detach_shared_card",
  "graph_store_attachment",
  "graph_delete_attachment",
  "graph_bind_collect_card",
  // 派发 / 执行 / 评审 / 验收
  "graph_start_attempt",
  "graph_message_subagent",
  "graph_start_review",
  "graph_resolve_accept",
  "graph_batch_manage",
  "graph_record_attempt_handoff",
  "graph_write_results",
  "graph_refresh_results",
  "graph_care_outcome",
  // 记忆
  "graph_memory_add",
  "graph_memory_replace",
  "graph_memory_remove",
  // 协同交接
  "graph_delta",
  "graph_handoff",
  "graph_claim_request",
  "graph_ack_request",
  // 执行/主管状态
  "graph_report_status",
  "graph_report_supervisor_status",
  // 维护通道开关（g-729；仅当前主管会话可调用，维护工具动态显隐）
  MAINTENANCE_MODE_TOOL,
]);

/** 低频维护类：修复、特殊解绑、配置、历史管理（普通会话与主管会话都隐藏）。 */
export const MAINTENANCE_TOOLS: readonly string[] = Object.freeze([
  "graph_rebuild",
  "graph_clean_worktree",
  "graph_unbind_goal_child",
  "graph_abandon_attempt",
  "graph_update_settings",
  "graph_delete_goal",
  "graph_unarchive_goal",
]);

/** 全部分层工具名（三层并集；应与真实注册的工具名集合精确相等）。 */
export const ALL_SESSION_SURFACE_TOOLS: readonly string[] = Object.freeze([
  ...NORMAL_SESSION_TOOLS,
  ...SUPERVISOR_DAILY_TOOLS,
  ...MAINTENANCE_TOOLS,
]);

/**
 * g-702 返工：隐藏写工具的主管授权边界（唯一分类真源，供 host 执行层守卫消费）。
 *
 * 背景：身份分层只裁可见面，不改授权。此前只有 `graph_claim_request` 等少数工具自带
 * `supervisor.session` 校验，其余隐藏写工具（如 `graph_batch_manage(accept)` /
 * `graph_resolve_accept`）在直接调用时可被旧主管或普通会话执行。本模块把「需要当前主管
 * 会话授权的隐藏写工具」收成一份显式清单，host 在统一 execute 入口按此拦截（零副作用）。
 *
 * 分类口径（daily + maintenance = 52 个隐藏工具）：
 *  · 只读工具（`graph_delta`）：不改看板状态，不进入写授权守卫；
 *  · 既有显式授权写工具（下 `EXISTING_AUTH_WRITE_TOOLS`）：handler/core 已按
 *    `supervisor.session` / 目标 owner 做授权并返回既有错误形状/语义，守卫不重复拦截，
 *    以免改变既有行为（例如 `unauthorized_consumer` / `wrong_identity` / owner 放行）；
 *  · 其余隐藏写工具 = `SUPERVISOR_WRITE_TOOLS`：调用者 `agent.session.id` 必须等于
 *    `readSupervisorSession(root)`，否则拒绝且零副作用；
 *  · 其中 `CHILD_ACCESSIBLE_WRITE_TOOLS` 是子代理角色契约内需要的写工具：有
 *    `parentSession` 的子代理免主管守卫（仍走各自 handler/core 校验），普通会话仍须主管。
 */

/** 只读的隐藏工具：不进入主管写授权守卫。 */
export const HIDDEN_READ_ONLY_TOOLS: readonly string[] = Object.freeze([
  "graph_delta",
]);

/**
 * 已有自身授权校验、须保持既有错误形状/语义的隐藏写工具：
 *  · `graph_claim_request` / `graph_ack_request`：gateway/core 按 supervisor.session 强校验，
 *    拒绝形态为 `{ ok:false, code:"unauthorized_consumer" }`；
 *  · `graph_care_outcome`：handler 按 supervisor.session 强校验，拒绝形态为
 *    `{ ok:false, code:"wrong_identity" }`；
 *  · `graph_attach_shared_card` / `graph_detach_shared_card` / `graph_unbind_goal_child` /
 *    `graph_abandon_attempt`：既有 owner 或主管授权（authorizeSharedCardLink / authorizeUnbind），
 *    非 owner 普通会话本就拒绝且零副作用（有意保留 owner 语义）。
 */
export const EXISTING_AUTH_WRITE_TOOLS: readonly string[] = Object.freeze([
  "graph_claim_request",
  "graph_ack_request",
  "graph_care_outcome",
  "graph_attach_shared_card",
  "graph_detach_shared_card",
  "graph_unbind_goal_child",
  "graph_abandon_attempt",
]);

/**
 * 子代理角色契约内需要的写工具（有 parentSession 的子代理免主管写守卫，但仍有各自校验）：
 *  · executor（极简 6 工具）：`graph_report_status` / `graph_transition`；
 *  · collector：`graph_fill_card` / `graph_store_attachment`；
 *  · summarizer：`graph_refresh_results`。
 */
export const CHILD_ACCESSIBLE_WRITE_TOOLS: readonly string[] = Object.freeze([
  "graph_transition",
  "graph_report_status",
  "graph_fill_card",
  "graph_store_attachment",
  "graph_refresh_results",
]);

/** 需要「当前主管会话」授权的隐藏写工具（单一真源；daily+maintenance 中扣除只读与既有授权项）。 */
export const SUPERVISOR_WRITE_TOOLS: readonly string[] = Object.freeze(
  ALL_SESSION_SURFACE_TOOLS.filter((name) =>
    !NORMAL_SESSION_TOOLS.includes(name)
    && !HIDDEN_READ_ONLY_TOOLS.includes(name)
    && !EXISTING_AUTH_WRITE_TOOLS.includes(name)
  ),
);

/**
 * 某工具是否需要「当前主管会话」写授权（单一判定；含 detach_only 的既有 owner 授权分支）。
 *
 * g-762：`graph_create_goal` 属普通层可见，但**仅在指定 version 时**需要当前主管授权
 * （普通会话只可创建 backlog 目标；排期/独立目标仍属主管写边界）。省略 version 时返回
 * false；子代理仍由 host 守卫按既有语义拒绝（见 `dsh-graph-host/index.js`）。
 */
export function needsSupervisorWriteAuth(name: string, args?: Record<string, unknown> | null): boolean {
  if (name === "graph_create_goal") return args?.version !== undefined;
  if (!SUPERVISOR_WRITE_TOOLS.includes(name)) return false;
  // graph_delete_card 的 detach_only 分支走既有 owner/主管授权（authorizeSharedCardLink）；
  // 普通删除分支没有其他授权，必须由主管写守卫拦截。
  if (name === "graph_delete_card" && args?.detach_only === true) return false;
  return true;
}

/** 某写工具是否允许有 parentSession 的子代理在其角色契约内调用。 */
export function isChildAccessibleWriteTool(name: string): boolean {
  return CHILD_ACCESSIBLE_WRITE_TOOLS.includes(name);
}

/** 某层级**可见**的工具名（普通 = 普通层；主管 = 普通层 ∪ 日常管理层；维护通道开启时再加维护层）。 */
export function sessionVisibleTools(tier: SessionToolTier, opts: SessionSurfaceOptions = {}): string[] {
  if (tier !== "supervisor") return [...NORMAL_SESSION_TOOLS];
  return opts.maintenance === true
    ? [...NORMAL_SESSION_TOOLS, ...SUPERVISOR_DAILY_TOOLS, ...MAINTENANCE_TOOLS]
    : [...NORMAL_SESSION_TOOLS, ...SUPERVISOR_DAILY_TOOLS];
}

/** 某层级**需要隐藏**的工具名（restrict 的 deny 候选；运行时再按宿主可解析名过滤）。 */
export function sessionDeniedTools(tier: SessionToolTier, opts: SessionSurfaceOptions = {}): string[] {
  const visible = new Set(sessionVisibleTools(tier, opts));
  return ALL_SESSION_SURFACE_TOOLS.filter((name) => !visible.has(name));
}

/** 分层归属（诊断/测试用）：任一工具名所属层级；未分类返回 null。 */
export function toolSurfaceTierOf(name: string): "normal" | "daily" | "maintenance" | null {
  if (NORMAL_SESSION_TOOLS.includes(name)) return "normal";
  if (SUPERVISOR_DAILY_TOOLS.includes(name)) return "daily";
  if (MAINTENANCE_TOOLS.includes(name)) return "maintenance";
  return null;
}
