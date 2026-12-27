/** 目标状态机与迁移不变式（schema/SCHEMA.md §7）。 */

import { criteriaPresent } from "./model.ts";

export class GraphError extends Error {}

/** g-170：并发冲突（乐观 base_items 不一致）专用错误——REST 层映射为 409。 */
export class GraphConflictError extends GraphError {}

export const STATUSES = [
  "draft",
  "planning",
  "collecting",
  "ready",
  "in_progress",
  "review",
  "delivered",
  "blocked",
] as const;

export type Status = (typeof STATUSES)[number];

/** 有向边；blocked 的解除目标由 meta.blocked_from 决定（见 ops.transition）。 */
const EDGES: Record<Status, ReadonlySet<Status>> = {
  draft: new Set(["planning", "blocked"]),
  planning: new Set(["collecting", "ready", "blocked", "in_progress"]), // planning→ready：无收集需求时直达；planning→in_progress：派发开发直接进执行（负责人 2026-08 指示）
  collecting: new Set(["ready", "planning", "blocked", "in_progress"]), // collecting→in_progress：跳过 ready 直接执行（人工拖动视为授权）
  ready: new Set(["in_progress", "collecting", "blocked"]),
  in_progress: new Set(["review", "blocked", "collecting"]), // in_progress→collecting = 中断回退重新收集（负责人 2026-08-22）
  review: new Set(["delivered", "in_progress", "blocked"]), // review→in_progress = 打回
  delivered: new Set(["review"]), // delivered→review：负责人备注后回 review 补充/修 bug（负责人 2026-08-22）
  blocked: new Set(), // 特殊处理：只能回 blocked_from
};

export interface TransitionContext {
  /** 目标正文（用于判据非空检查）。 */
  body: string;
  /** 该目标是否已有 criteria.confirmed 事件。 */
  criteriaConfirmed: boolean;
  /** 进入 blocked 时的原因（无则视为未提供）。 */
  reason?: string;
  /** 强制迁移：跳过**判据**门槛（GUI 拖放/执行按钮视为人工授权）。
   *  g-682：force **不豁免**状态迁移合法性（from === to、blocked_from、EDGES）。 */
  force?: boolean;
}

/**
 * g-682：进入 in_progress 的准入缺项（单一真源，`assertTransition` 与
 * `ops.assertExecutionAdmission`（含 GUI 幂等放行）、`cli/claim.ts` 共用）。
 *
 * 三项中「质量判据」是用户唯一能直接动手的，「criteria.confirmed」与
 * 「rules_snapshot」都由 `ops.setCriteria` 一次登记自动写入 —— 因此文案必须让用户
 * 看到「一次 graph_set_criteria 补齐三项」，而不是逐个内部字段报错。
 */
export type InProgressGateMissing =
  | "criteria"
  | "criteria-confirmed"
  | "rules-snapshot";

/** 逐项文案：每项形如「现象（怎么补）」，不以裸字段名打头。 */
const GATE_ITEM_LABEL: Record<InProgressGateMissing, string> = {
  criteria: "质量判据小节为空（用 graph_set_criteria 登记）",
  "criteria-confirmed": "缺少 criteria.confirmed 事件（登记判据时自动写入）",
  "rules-snapshot": "未记录 rules_snapshot（登记判据时自动写入）",
};

/** 旧版单项文案的兼容子串 —— 既有调用方/测试按这些片段匹配，聚合报错必须仍然包含。 */
const GATE_ITEM_LEGACY: Record<InProgressGateMissing, string> = {
  criteria: "质量判据小节必须非空",
  "criteria-confirmed": "必须存在 criteria.confirmed 事件",
  "rules-snapshot": "必须记录 rules_snapshot",
};

/** 判定一次进入 in_progress 还缺哪些项（纯函数、无副作用、**不短路**）。 */
export function inProgressGateMissing(
  meta: Record<string, any>,
  body: string,
  criteriaConfirmed: boolean,
): InProgressGateMissing[] {
  const missing: InProgressGateMissing[] = [];
  if (!criteriaPresent(body)) missing.push("criteria");
  if (!criteriaConfirmed) missing.push("criteria-confirmed");
  if (!meta.rules_snapshot) missing.push("rules-snapshot");
  return missing;
}

/**
 * g-682 判据 3：把缺项聚合成一条用户可读报错 —— 一次列出**全部**未满足项。
 *
 * 总提示按「缺判据」与否分流：
 * - 缺判据（或某项连带缺失）⇒ 登记判据即可补齐，提示「一次 graph_set_criteria」；
 * - 判据已在、只缺 `rules_snapshot`（存量脏数据）⇒ 提示重新登记一次判据，
 *   不暗示「再补一遍判据」这种无谓操作。
 */
export function formatInProgressGateError(
  missing: readonly InProgressGateMissing[],
): string {
  const lines = missing.map((m) => `- ${GATE_ITEM_LABEL[m]}（${GATE_ITEM_LEGACY[m]}）`);
  const onlySnapshot = missing.length === 1 && missing[0] === "rules-snapshot";
  const hint = onlySnapshot
    ? "提示：判据已在，仅缺 rules_snapshot —— 请再执行一次 graph_set_criteria（会快照规则库版本）。"
    : "提示：以上各项一次 graph_set_criteria 即可全部补齐。";
  return ["进入 in_progress 前需满足：", ...lines, "", hint].join("\n");
}

/**
 * 校验一次迁移；合法则沉默，非法则抛 GraphError。
 * meta 为当前 frontmatter。
 */
export function assertTransition(
  meta: Record<string, any>,
  to: string,
  ctx: TransitionContext,
): void {
  const from = meta.status as string;
  if (!STATUSES.includes(from as Status)) {
    throw new GraphError(`当前状态非法：${from}`);
  }
  if (!STATUSES.includes(to as Status)) {
    throw new GraphError(`目标状态非法：${to}`);
  }
  if (from === to) throw new GraphError(`状态未变化：${from}`);

  if (from === "blocked") {
    const back = meta.blocked_from as string | undefined;
    if (!back) throw new GraphError("blocked 状态缺少 blocked_from，无法解除");
    if (to !== back) {
      throw new GraphError(`blocked 只能解除回原状态 ${back}，不允许到 ${to}`);
    }
  } else if (!EDGES[from as Status].has(to as Status)) {
    // g-753（G-12）：review 是负责人裁决队列的入口，但部分状态不能直达。
    // 保留「非法迁移：from → to」前缀（既有测试与调用方按此匹配），追加合法下一步，
    // 避免「已完工补登 review」被一句裸拒绝卡在 planning。
    let next = "";
    if (to === "review") {
      if (from === "planning" || from === "collecting" || from === "ready") {
        next = "；目标尚在准备态，不能直接进入 review：请先 graph_transition(to=\"in_progress\")（进入执行需判据已登记确认），再 graph_transition(to=\"review\")";
      } else if (from === "draft") {
        next = "；目标尚在 draft，不能直接进入 review：请先迁到 planning，再 in_progress，最后 to=\"review\"";
      }
    }
    throw new GraphError(`非法迁移：${from} → ${to}${next}`);
  }

  if (to === "blocked") {
    if (!ctx.reason || ctx.reason.trim() === "") {
      throw new GraphError("进入 blocked 必须提供 reason");
    }
  }

  // g-682 门禁语义（四条路径统一，见 docs/dsh-graph-guide.md「进入执行中」）：
  //
  // 1. **首进执行**（planning/collecting/ready/review → in_progress）：查全部三项。
  //    上面的 from === "blocked" 分支已强制 to === blocked_from，因此「新入边」不受影响。
  // 2. **还原**（blocked → blocked_from === in_progress）：目标当初进入 in_progress 时
  //    已过门禁，还原不重复检查 —— 与「进入容易回来难」的不对称说再见。
  //    防绕过：该分支成立的前提是 blocked_from === "in_progress"，而 blocked_from 由
  //    ops.transition 在进入 blocked 那一刻从真实状态写入（不可由调用方指定）；
  //    planning → blocked 写的是 blocked_from="planning"，此后只能回 planning，
  //    根本到不了 in_progress 门禁，无法借道。
  // 3. **已在执行**（in_progress → in_progress 幂等放行，见 ops.assertExecutionAdmission）：
  //    此处 from === to 已抛「状态未变化」，幂等路径在 ops 层用 inProgressGateMissing 判。
  // 4. **force**：只跳过判据三项；状态迁移合法性（from === to、blocked_from、EDGES）永不豁免。
  if (to === "in_progress") {
    const restoring = from === "blocked" && to === (meta.blocked_from as string | undefined);
    if (!restoring && !ctx.force) {
      const missing = inProgressGateMissing(meta, ctx.body, ctx.criteriaConfirmed);
      if (missing.length > 0) throw new GraphError(formatInProgressGateError(missing));
    }
  }
}
