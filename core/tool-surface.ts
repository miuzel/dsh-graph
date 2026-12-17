/**
 * g-702：会话身份分层的工具可见面（唯一分类真源）。
 *
 * 三层口径（roadmap v1.6.0-F）：
 *  · 普通会话（非主管、非子代理）：帮助 / 只读查询 / 显式接管（`graph_claim_supervisor`）；
 *  · 项目主管（project.yaml 的 `supervisor.session` 等于本会话 id）：在普通层之上增加
 *    日常项目管理、派发、评审、验收工具；
 *  · 维护场景（本模块的 `MAINTENANCE_TOOLS`）：修复、特殊解绑、配置、历史管理 —— **不对
 *    任何会话默认暴露**（普通会话与主管会话都看不到；维护时由操作者自行走配置/CLI）。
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

/** 普通会话可见：帮助、只读查询、显式接管入口。 */
export const NORMAL_SESSION_TOOLS: readonly string[] = Object.freeze([
  "graph_help",
  "graph_get_settings",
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
  "graph_create_goal",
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

/** 某层级**可见**的工具名（普通 = 普通层；主管 = 普通层 ∪ 日常管理层）。 */
export function sessionVisibleTools(tier: SessionToolTier): string[] {
  return tier === "supervisor"
    ? [...NORMAL_SESSION_TOOLS, ...SUPERVISOR_DAILY_TOOLS]
    : [...NORMAL_SESSION_TOOLS];
}

/** 某层级**需要隐藏**的工具名（restrict 的 deny 候选；运行时再按宿主可解析名过滤）。 */
export function sessionDeniedTools(tier: SessionToolTier): string[] {
  const visible = new Set(sessionVisibleTools(tier));
  return ALL_SESSION_SURFACE_TOOLS.filter((name) => !visible.has(name));
}

/** 分层归属（诊断/测试用）：任一工具名所属层级；未分类返回 null。 */
export function toolSurfaceTierOf(name: string): "normal" | "daily" | "maintenance" | null {
  if (NORMAL_SESSION_TOOLS.includes(name)) return "normal";
  if (SUPERVISOR_DAILY_TOOLS.includes(name)) return "daily";
  if (MAINTENANCE_TOOLS.includes(name)) return "maintenance";
  return null;
}
