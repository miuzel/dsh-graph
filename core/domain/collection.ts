/**
 * g-691：**自动采集的「未采集」语义**（roadmap v1.5.0 Goal 1.5-B）。
 *
 * ## 为什么单独一个模块
 *
 * 判据 2 要求「未采集」与「采集到空值」**必须可区分**；判据 4 要求「未采集」在读取方可见，
 * 且不会被下游当成「已知为空」。用 `null` 表达「未采集」做不到这两件事：`null` 在 JS 里
 * 既被当成「没有值」又被当成「值是空」，下游一句 `?? []` 就把「没采到」悄悄变成「确实是空」。
 *
 * 所以这里把**每一个采集项**都做成带状态的判别联合（{@link Collected}）：
 *
 * | `status` | 含义 | `value` |
 * |---|---|---|
 * | `collected` | 机器确实采到了值（**可以是空值**：`[]` / `0`，那是真实观测） | 非 null |
 * | `not_collected` | 该能力/该时刻取不到 ⇒ **未采集**，不是「空」 | **恒为 null** |
 *
 * 类型层面也保证两者不可混：`not_collected` 分支的 `value` 是 `null` 字面量，
 * 调用方若想读值必须先用 {@link collectedValue} / {@link isCollected} 收窄 —— 无法
 * 「顺手读一个 null 就当空集继续算」。
 *
 * ## 与 g-690 的关系
 *
 * 本模块**不含** Facts/Assessment/Decision 的归属判定（那是 `domain/evidence.ts` 的事），
 * 只回答「这一项采到什么状态」。映射进 `EvidenceItem` 由 `core/ops.ts` 负责 ——
 * 与 g-690 同一条依赖方向纪律：本模块**零 fs、零抛错、纯函数**。
 */

/** 采集状态闭集（ASCII；展示名由客户端 i18n 渲染）。 */
export const COLLECTION_STATUSES = ["collected", "not_collected"] as const;
export type CollectionStatus = (typeof COLLECTION_STATUSES)[number];

/**
 * 一个采集项。
 *
 * `reason` 只在不采集时有意义：它是**读取方可见的未采集原因**（判据 4），
 * 不能是空串 —— 空串等于「没说为什么」，读取方无法判断该不该重试或降级。
 */
export interface Collected<T> {
  status: CollectionStatus;
  /** `status==="collected"` 时的机器观测值（**允许是空值**：`[]`、`0` 都是真实观测）。 */
  value: T | null;
  /** `status==="not_collected"` 时的原因（非空；`collected` 时恒为 null）。 */
  reason: string | null;
}

/** 采到值（**包括采到空值**：`[]`/`0` 都是真实观测，与未采集不同）。 */
export function collected<T>(value: T): Collected<T> {
  return { status: "collected", value, reason: null };
}

/**
 * 未采集。
 *
 * `reason` 必须非空：调用方要给得出「为什么没采到」（能力不存在 / 探测失败 / 文件缺失…），
 * 给不出就不是「已知的未采集」而是「代码漏了一个分支」——那种情况由调用方自己 fail-closed
 * 处置，本函数只拒绝把空原因伪造成一个合法的未采集。
 */
export function notCollected<T = never>(reason: string): Collected<T> {
  const r = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (r === "") throw new Error("notCollected 必须给出非空原因（「未采集」不得留空）");
  return { status: "not_collected", value: null, reason: r };
}

export function isCollected<T>(c: Collected<T>): c is Collected<T> & { value: T } {
  return c.status === "collected" && c.value !== null;
}

export function isNotCollected<T>(c: Collected<T>): boolean {
  return c.status === "not_collected";
}

/**
 * 读值：未采集时返回 `fallback` **并让调用方显式承担**「把未采集当默认值」的后果。
 *
 * 提供它是为了让「降级」成为一个**看得见的动作**（`collectedValue(x, [])` 在 diff 里显眼），
 * 而不是 `x.value ?? []` 那样一眼看不出发生过降级。
 */
export function collectedValue<T>(c: Collected<T>, fallback: T): T {
  return isCollected(c) ? c.value : fallback;
}

/* ============================================================================
 * 采集项键（闭集）—— 「采什么」的唯一真源
 * ========================================================================== */

/**
 * 采集项键闭集（ASCII）。每一项对应 roadmap 1.5-B 表里的一行。
 *
 * | key | roadmap 行 | 来源 |
 * |---|---|---|
 * | `git.baseline_commit` | 基线提交 | 派发记录（attempt.md） |
 * | `git.worktree` | 工作树 | Attempt（attempt.md） |
 * | `git.candidate_commit` | 候选提交 | Git（执行树 HEAD）+ attempt meta |
 * | `git.changed_paths` | 修改文件 | Git diff |
 * | `git.change_scale` | 变更规模 | Git diff |
 * | `run.started_at` | 执行开始 | Runtime（attempt.started 事件） |
 * | `run.ended_at` | 执行结束 | Runtime（attempt 收尾事件） |
 * | `host.exit_code_capability` | 宿主结构化退出码能力 | **宿主实测探测** |
 * | `host.test_command` | 测试命令及退出码 | 宿主能力存在时 |
 * | `host.test_stats` | 构建与测试统计 | 可信执行结果/适配器 |
 */
export const COLLECTION_KEYS = [
  "git.baseline_commit",
  "git.worktree",
  "git.candidate_commit",
  "git.changed_paths",
  "git.change_scale",
  "run.started_at",
  "run.ended_at",
  "host.exit_code_capability",
  "host.test_command",
  "host.test_stats",
] as const;
export type CollectionKey = (typeof COLLECTION_KEYS)[number];

/** 采集项的人读说明（唯一定义点：文档、测试锚点、读取方提示共用）。 */
export const COLLECTION_KEY_LABELS: Readonly<Record<CollectionKey, string>> = Object.freeze({
  "git.baseline_commit": "基线提交（派发记录）",
  "git.worktree": "工作树（Attempt 记录）",
  "git.candidate_commit": "候选提交（Git HEAD）",
  "git.changed_paths": "修改文件（Git diff）",
  "git.change_scale": "变更规模（Git diff）",
  "run.started_at": "执行开始时间（Runtime）",
  "run.ended_at": "执行结束时间（Runtime）",
  "host.exit_code_capability": "宿主结构化退出码能力（实测探测）",
  "host.test_command": "测试命令及退出码（宿主能力存在时）",
  "host.test_stats": "构建与测试统计（可信执行结果或适配器）",
});

/* ============================================================================
 * 渲染：未采集必须「看得见」，且不能长得像空值
 * ========================================================================== */

/**
 * 「未采集」的机器可读标记（ASCII，**唯一真源**）。
 *
 * 为什么不用 `null` / 空串 / `-`：那三种都可能是「真实观测到的空值」。读取方必须能
 * 一眼（一个 `===` 比较）把「没采到」与「采到空」分开，故用一段**不可能是合法值**的
 * 哨兵文本，并在标记后带上原因。
 */
export const NOT_COLLECTED_MARKER = "NOT_COLLECTED";

/** 渲染一个采集项为单行值（供机读段落 / 报告 / 测试锚点共用）。 */
export function renderCollected<T>(c: Collected<T>): string {
  if (isNotCollected(c)) {
    return `${NOT_COLLECTED_MARKER}: ${String(c.reason ?? "").replace(/\s+/g, " ").trim()}`;
  }
  return String(c.value);
}

/** 判断一串渲染值是不是「未采集」标记（读取方用它防止把未采集当已知为空）。 */
export function isNotCollectedMarker(text: unknown): boolean {
  return String(text ?? "").trim().startsWith(NOT_COLLECTED_MARKER);
}

/** 从渲染值里取出未采集原因（不是未采集标记 ⇒ null）。 */
export function notCollectedReason(text: unknown): string | null {
  const s = String(text ?? "").trim();
  if (!s.startsWith(NOT_COLLECTED_MARKER)) return null;
  return s.slice(NOT_COLLECTED_MARKER.length).replace(/^:\s*/, "").trim();
}

/**
 * 汇总一次采集：`not_collected` 的键清单 + 总数。
 *
 * 供读取方（GUI/审计/报告）回答「这次 attempt 有哪些事实没采到」——判据 4 要求这些
 * 标记**在读取方可见**，本函数就是那个可见面。
 */
export function collectionSummary(
  items: Readonly<Record<string, Collected<unknown>>>,
): { collected: string[]; not_collected: string[]; total: number } {
  const ok: string[] = [];
  const missing: string[] = [];
  for (const [k, v] of Object.entries(items)) {
    if (isNotCollected(v)) missing.push(k);
    else ok.push(k);
  }
  ok.sort();
  missing.sort();
  return { collected: ok, not_collected: missing, total: ok.length + missing.length };
}
