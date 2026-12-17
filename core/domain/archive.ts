/**
 * g-694：**结果归档状态机**（roadmap v1.5.0 Goal 1.5-E）。
 *
 * > 目前主管自做轻量改动、截获结果失败等情况，**仍然需要主动补写结果**。
 *
 * ## 要解决的问题
 *
 * v1.5.0 之前，「不留结果真空」写在主管守则里作为一条**纪律**：人得记得去调
 * `graph_write_results` / `graph_refresh_results`。纪律会漏，漏了就没人知道
 * 某个 attempt 其实没有结果。本模块把这件事变成**引擎状态**：
 *
 * ```
 * pending       等待结果      —— 已派发，还没有任何可捕获的结果
 * captured      已捕获输出    —— 结果文件存在且**真的**抓到了输出（不是占位）
 * assembled     已组装证据    —— 捕获之上，证据段/报文段/生命周期段已由机器组装完毕
 * incomplete    证据不完整    —— 有内容但缺项（缺项**可枚举**，不是一句「不完整」）
 * reviewable    可以评审      —— 缺项为空 ⇒ 复核者可以开始审
 * ```
 *
 * ## 五态怎么从现有事件推导（问题 1）
 *
 * 每个状态都只从**原子真源**推导，没有任何一条来自自由文本：
 *
 * | 状态 | 进入条件（机器判据） | 主要事件/事实 |
 * |---|---|---|
 * | `pending` | 无结果文件；或结果文件是**占位**（`placeholder:true`）；或没有任何 attempt 记录 | `attempt.started` |
 * | `captured` | 结果文件存在、非占位、非截断 | `attempt.results_written`（`source=subagent/end`） |
 * | `assembled` | `captured` 且证据段 + 报文段 + 生命周期段**三段齐全** | 写入器组装产物 |
 * | `incomplete` | `assemble` 后仍有缺项（含 g-693 `checkDeliveryCompleteness` 的 gaps） | 缺项清单 |
 * | `reviewable` | `incomplete` 的缺项数为 0（此时两者同源判定，不允许「缺着也能评审」） | — |
 *
 * `attempt.abandoned` / `detach` / `child_error` 一律**不是** captured：它们是管理/异常
 * 留痕，写出的占位文件不是子代理输出（与 g-693 的 `nonDeliverySources` 同口径）。
 *
 * ## 只补差额（问题 2，判据 3）
 *
 * 「补写」= 把**缺项**填上，而不是重填整份。{@link mergeArchiveFill} 的做法是：
 * 把已存在的段落/小节**逐字**保留（按原顺序、原字节），只追加**新的**缺项小节。
 * 已采集项在补写后**逐字不变** —— 这是可以在测试里做逐字节断言的性质，不是一句承诺。
 *
 * ## 主管自做（问题 3，判据 4）
 *
 * 主管自做的轻量改动**没有子代理**，但它**有 attempt**：`graph_start_attempt` 之前也
 * 要求 attempt 记录存在，`graph_write_results` 的第一个参数就是 attempt。所以本模块
 * **不发明新的关联对象**：主管自做走同一个 attempt id，`actor` 字段（`source=manual` +
 * `actor=<写入者>`）把它和子代理交付区分开。没有 attempt 记录的裸改动 ⇒
 * {@link ARCHIVE_CODES.NO_ATTEMPT}（`pending`），引擎据此**提示**该建 attempt，而不是
 * 假装有结果；这样「靠人记着」的部分被压到「记得建 attempt」这一件本来就有工具的动作上。
 *
 * ## 与 g-693 的边界（问题 4）
 *
 * `g-693`（`domain/lifecycle.ts`）管**执行生命周期**（跑没跑完、停在哪里、能不能进待审），
 * 本模块管**结果归档**（结果文件到了哪一步、缺什么）。两者不重叠：
 *  - 本模块**不调用** `checkDeliveryCompleteness()`：它接收调用方（`ops.ts` 的
 *    `attemptArchive`）已经算好的 `DeliveryCheck` 结论并原样并入缺项，因此同样
 *    **不重新实现**交付完整性判定口径。真正的调用点在 `ops.ts`，不在本模块——
 *    此前文件头写成「本模块消费 `checkDeliveryCompleteness()`」会让维护者以为这里有调用点。
 *    （否则就会出现两套「什么算完整」的答案——那是 g-693 自己列的被否方案）；
 *  - 本模块**不**产 `canEnterReview` 的最终裁决，也不绕开 `attemptIsActive` / 人工 gate：
 *    `reviewable` 是**归档**层的读数（「材料齐了，可以开始看」），不是「已经批准」。
 *
 * ## 兼容（判据 6）
 *
 * 状态**不写进**结果文件正文：正文由 {@link renderArchiveBlock} 作为**独立机读段落**
 * （`<!-- dsh-graph:archive:begin/end -->`）追加，旧文件没有该段 ⇒
 * {@link parseArchiveBlock} 返回 `present:false`，读取方按既有行为消费。任何迁移都只
 * **追加/替换**该段落，正文（以及 g-690 证据段、g-692 报文段的**内容**）逐字不动。
 *
 * 依赖方向纪律（与 `domain/evidence.ts` / `collection.ts` / `lifecycle.ts` 一致）：
 * **零 fs、零抛错、纯函数**，不 import 宿主服务 / Node 内置 / SDK / GUI / 提示词资产。
 */

import type { DeliveryCheck, TurnEndKind } from "./lifecycle.ts";
import {
  isNotCollectedMarker,
  isNotCollected,
  type Collected,
} from "./collection.ts";
// g-696：补写槽位必须与**写入器真正落盘的标记**同源。此前 `report` 槽位在这里手写了一份
// `dsh-graph:report:*` 字面量，而 `renderAttemptResultsFile` 实际写的是
// `dsh-graph:executor-report:*` —— 于是「补差额」把**已存在**的报文段当成缺失并重复追加，
// 直接违反判据 6（只补缺失、不改写已有证据）。改为直接引用 {@link REPORT_BLOCK_BEGIN}
// 的单一真源，标记与写入器在结构上不可能再漂移。
// g-692 att-002：「缺项」只看**必填段**。此前这里按 `REPORT_SECTIONS`（三段全量）枚举缺段，
// 于是模板明写「最小合法报文」的一句话被解析成「三段都缺」⇒ 合法报文被判 incomplete，
// 而同内容写成三段就 reviewable —— 同一件事按写法不同得到不同结论。必填段的真源是
// `REPORT_REQUIRED_SECTIONS`，本模块不再自己写一份口径（写入侧与重读侧都走
// `reportMissingSections()`，见 `core/ops.ts`）。
import { REPORT_BLOCK_BEGIN, REPORT_BLOCK_END } from "./report.ts";

/* ============================================================================
 * 一、五态闭集 + 进入条件
 * ========================================================================== */

/** 归档状态闭集（ASCII；中文展示名由客户端 i18n 渲染，不在本模块硬编码映射表）。 */
export const ARCHIVE_STATES = ["pending", "captured", "assembled", "incomplete", "reviewable"] as const;
export type ArchiveState = (typeof ARCHIVE_STATES)[number];

/** 各态说明（唯一定义点：文档、GUI 提示、测试锚点共用；**不参与判定**）。 */
export const ARCHIVE_STATE_LABELS: Readonly<Record<ArchiveState, string>> = Object.freeze({
  pending: "等待结果（已派发，尚无可捕获的输出）",
  captured: "已捕获输出（结果文件存在且确实抓到了输出）",
  assembled: "已组装证据（证据段/报文段/生命周期段齐全）",
  incomplete: "证据不完整（缺项已枚举）",
  reviewable: "可以评审（缺项为空；不等于已批准）",
});

/** 进入条件（**唯一文案源**；测试直接断言它覆盖全部五态，不会有第六个没写条件的态）。 */
export const ARCHIVE_STATE_ENTRY_CONDITIONS: Readonly<Record<ArchiveState, string>> = Object.freeze({
  pending: "没有结果文件，或结果文件是占位（placeholder=true），或没有该 attempt 的记录",
  captured: "结果文件存在、placeholder=false 且 truncated=false（真的抓到了输出）",
  assembled: "captured 之上，证据段 + 执行报文段 + 生命周期段三段齐全",
  incomplete: "assembled/captured 之上仍存在至少一项缺项（g-693 交付 gaps 或归档缺项）",
  reviewable: "缺项清单为空（不进 incomplete 即 reviewable）",
});

/* ============================================================================
 * 二、缺项（可枚举 —— 判据 2 / 判据 5）
 * ========================================================================== */

/**
 * 归档缺项闭集（ASCII）。
 *
 * 为什么缺项要**分槽位**而不是一句「不完整」：判据 2 要求「缺失项可枚举」，读取方要能
 * 指着某一项说「这个要补」。槽位与「补什么」一一对应，补写也正是按槽位来的（判据 3）。
 */
export const ARCHIVE_GAPS = [
  /** 没有可捕获的输出（占位文件 / 无结果文件）。 */
  "no_output",
  /** 结果文件存在，但正文被截断。 */
  "truncated",
  /** 没有 attempt 记录（主管自做却忘了建 attempt）。 */
  "no_attempt",
  /** g-690 证据段缺失（旧文件或采集失败）。 */
  "evidence_block",
  /** g-692 执行报文段缺失。 */
  "report_block",
  /** g-693 生命周期段缺失。 */
  "lifecycle_block",
  /** 报文的三段里缺段（「没写」≠「没采到」）。 */
  "report_sections",
  /** 采集项未采到（`NOT_COLLECTED`）。 */
  "not_collected",
  /** g-693 交付完整性缺口（候选绑定 / 迁移合法 / 交付记录）。 */
  "delivery_gaps",
  /** 自述与采集值冲突（未裁决）。 */
  "reconciliation_conflict",
  /** g-696：本轮回合**异常结束**（aborted / error / max-tokens / refusal）或以未知原因结束。 */
  "abnormal_turn_end",
  /** g-693：子代理**主动报告阻塞**（不得判为可以评审）。 */
  "blocked_by_child",
] as const;
export type ArchiveGap = (typeof ARCHIVE_GAPS)[number];

/** 缺项文案（读取方可见；判据 2 要求「缺失项可枚举」且说明得清）。 */
export const ARCHIVE_GAP_LABELS: Readonly<Record<ArchiveGap, string>> = Object.freeze({
  no_output: "没有可捕获的输出（占位或无结果文件）",
  truncated: "结果正文被截断",
  no_attempt: "没有 attempt 记录（主管自做需先建 attempt）",
  evidence_block: "缺少证据段（Facts / Assessment / Decision）",
  report_block: "缺少执行报文段",
  lifecycle_block: "缺少执行生命周期段",
  report_sections: "报文缺少必填段（结果）；可选段未写只标 NOT_PROVIDED、不算缺项",
  not_collected: "有采集项未采到（NOT_COLLECTED）",
  delivery_gaps: "交付完整性检查未通过（g-693 三项）",
  reconciliation_conflict: "自述与机器采集值存在未裁决冲突",
  abnormal_turn_end: "本轮回合异常结束（aborted / error / max-tokens / refusal）或结束原因未知",
  blocked_by_child: "子代理主动报告阻塞（先解除阻塞，不得视为可以评审）",
});

/** 机器可读的缺项编码（与 {@link ARCHIVE_GAPS} 的槽位一一对应；闭集）。 */
export const ARCHIVE_CODES = Object.freeze({
  NO_OUTPUT: "no_output",
  TRUNCATED: "truncated",
  NO_ATTEMPT: "no_attempt",
  EVIDENCE_BLOCK: "evidence_block",
  REPORT_BLOCK: "report_block",
  LIFECYCLE_BLOCK: "lifecycle_block",
  REPORT_SECTIONS: "report_sections",
  NOT_COLLECTED: "not_collected",
  DELIVERY_GAPS: "delivery_gaps",
  RECONCILIATION_CONFLICT: "reconciliation_conflict",
  ABNORMAL_TURN_END: "abnormal_turn_end",
  BLOCKED_BY_CHILD: "blocked_by_child",
} as const);

/**
 * 一条缺项：槽位 + 人读说明 + **补什么**（供「只补差额」提示与读取方显示）。
 *
 * `detail` 里不放整段原文，只放键名/短归因 —— 缺项清单是给人和智能体看的**待办**，
 * 不是日志倾倒场。
 */
export interface ArchiveGapItem {
  code: ArchiveGap;
  label: string;
  detail: string;
}

/** 补差额的**待办**（「已获取 / 需要补充」两栏；roadmap 的表格形态）。 */
export interface ArchiveDelta {
  /** 已自动获取（机器采集到、且确实有值）的项。 */
  acquired: string[];
  /** 需要补充的项（= 缺项）。 */
  missing: ArchiveGapItem[];
}

/**
 * **能力缺失**的采集项（宿主根本不提供该通道）—— 不是缺项，是已知的采集边界。
 *
 * 为什么必须区分「未采集」的两种成因（判据 2 的精确性问题）：
 *
 * | 成因 | 含义 | 该不该算缺项 |
 * |---|---|---|
 * | 能力缺失 | 宿主环境没有这个通道（未探测退出码 / 未提供执行器能力） | **不**算 —— 环境就是这样，报出来但没人能补 |
 * | 取值失败 | 通道在，这次没拿到（git 读失败、树不存在…） | **算** —— 可以重试或补 |
 *
 * 不区分会出两种事故：全算缺项 ⇒ **每个**结果都永远 `incomplete`（等于永不 reviewable，
 * 状态机退化成噪音）；全不算 ⇒ 真正的「没采到」被静默吞掉（又回到结果真空）。
 *
 * 判据只依赖键名闭集（`core/ops.ts` 的采集能力探测），不看自由文本。
 */
export const COLLECTION_CAPABILITY_KEYS: readonly string[] = Object.freeze([
  "host.exit_code_capability",
  "host.test_command",
  "host.test_stats",
]);

/** 未采集项是否属于「能力缺失」（环境不提供通道，原则上无人可补）。 */
export function isCapabilityAbsent(key: unknown): boolean {
  return COLLECTION_CAPABILITY_KEYS.includes(String(key ?? "").trim());
}

/* ============================================================================
 * 三、归档观测输入 —— 全部来自原子真源
 * ========================================================================== */

/**
 * 一份结果文件的机器事实（来自 `core/ops.ts` 的结果文件解析，**不是**自由文本）。
 *
 * 每个字段都可能是 `null`（未采集）。判据 5 要求「截获失败 ⇒ 停在 pending/incomplete」，
 * 所以 `present=false` 与「present 但 placeholder」必须落到同一个结论上，且**都不**前进。
 */
export interface ArchiveResultsFacts {
  /** 结果文件是否存在。 */
  present: boolean;
  /** 是否占位（无子代理输出）。 */
  placeholder: boolean;
  /** 正文是否被截断。 */
  truncated: boolean;
  /** 结果来源（`subagent/end` / `manual` / `child_error` / `abandon` …）。 */
  source: string | null;
  /** 写入者（`actor`）。主管自做时非空且 source=manual。 */
  actor: string | null;
  /** g-690 证据段是否存在。 */
  evidence_present: boolean;
  /** g-692 执行报文段是否存在。 */
  report_present: boolean;
  /** g-693 生命周期段是否存在。 */
  lifecycle_present: boolean;
  /**
   * 报文里缺的**必填**段（键名；`NOT_PROVIDED` 的可选段不进这里）。
   *
   * 可选段没写只在记录里显示为 `NOT_PROVIDED`，不构成缺项（判据 5）：把它算成缺项会让
   * 一句话报文永远停在 incomplete，也会把「没写验证」误当成「验证有问题」。
   * 调用方必须用 `reportMissingSections()` 产生这个列表，不得自行按三段枚举。
   */
  report_missing_sections: readonly string[];
  /** 自述与采集值冲突的 key（g-692 对账的 conflict 行）。 */
  reconciliation_conflicts: readonly string[];
}

/** 归档观测输入：结果事实 + 采集事实 + 既有判定结论（g-693）。 */
export interface ArchiveInput {
  /** 该 attempt 是否真实存在（主管自做未建 attempt ⇒ false）。 */
  attempt_exists: boolean;
  /** 结果文件的机器事实（无文件时 `present:false`）。 */
  results: ArchiveResultsFacts;
  /**
   * 采集项（g-691 `Collected<T>`）。
   *
   * 只关心「未采集」的键清单（判据 2：未采集必须可枚举），值本身不参与归档判定 ——
   * 值的语义归 `domain/collection.ts`，本模块不重复解释。
   */
  collected: Readonly<Record<string, Collected<unknown>>>;
  /**
   * g-693 交付完整性检查结论。
   *
   * **消费**既有判定（不在本模块重算口径）。传 null ⇒ 视为「尚未检查」，
   * 归档结论最多到 `assembled`（不前进到 `incomplete`/`reviewable`，因为缺什么还不知道）。
   */
  delivery: DeliveryCheck | null;
  /** 是否已观察到本轮结束（`subagent/end` 来源的落盘 / 主管显式写入）；false ⇒ 不前进到 reviewable。 */
  turn_ended: boolean;
  /**
   * g-696：本轮回合的**结束性质**（复用 g-693 的 `classifyTurnEnd`，不在本模块重算）。
   *
   * 为什么必须有它：`turn_ended` 只回答「回合结束了没有」，而**异常退出也结束了回合**。
   * 只凭 `turn_ended=true` 就放行到 `reviewable`，会把 `aborted` / `error` / `max-tokens` /
   * `refusal` 的崩溃结果判成「可以评审」——与 g-693 的 `phase=aborted`、`canEnterReview=false`
   * 直接矛盾（同一份事实两套结论）。因此只有 `completed` 才允许 `reviewable`；
   * `abnormal` 停在 `incomplete` 并计入缺项；缺省（`indeterminate`，旧调用方）按「未证明正常结束」处理。
   */
  turn_end?: TurnEndKind;
  /**
   * g-693 P0②：子代理**主动报告阻塞**（复用 g-693 生命周期已判定的结论，本模块不重算）。
   *
   * 为什么归档也要看它：实测出现过 `phase=blocked` 而归档判 `reviewable` —— 同一份事实
   * 两个结论。阻塞是子代理的显式声明：「现在有东西挡住我，不要当成可以评审」。
   * 缺省 `false`（旧调用方行为不变）。
   */
  blocked?: boolean;
}

/** 由归档输入推导出的**归档读数**。 */
export interface ArchiveVerdict {
  state: ArchiveState;
  /** 是否真的抓到了输出（判据 5 的核心读数：false ⇒ 永不 assembled/reviewable）。 */
  captured: boolean;
  /** 三段是否齐全（= `assembled` 的判据）。 */
  assembled: boolean;
  /** 缺项（`incomplete` 时非空；按 {@link ARCHIVE_GAPS} 闭集排序去重）。 */
  gaps: ArchiveGapItem[];
  /**
   * **能力缺失**的采集项（宿主不提供该通道；不是缺项，但读取方必须看得见）。
   *
   * 与 {@link gaps} 严格分开：「需要补」与「这里补不了」是两件事，混在一起会让
   * 每个结果都永远 `incomplete`（见 {@link COLLECTION_CAPABILITY_KEYS}）。
   */
  capability_absent: string[];
  /** 只补差额的待办清单。 */
  delta: ArchiveDelta;
  /** 一句话归因（读取方可见；不含猜测）。 */
  summary: string;
}

/**
 * 交付门禁必须复核的归档缺项槽位（g-693 att-007 阻断②）。
 *
 * 这四项是「**交付材料本身**不成立」的槽位 —— 缺一项就说明这次交付拿不出完整材料：
 *
 * | 槽位 | 判据 |
 * |---|---|
 * | `report_sections` | 报文缺**必填**段（负责人实测例①：只有「## 风险与裁决」缺 `## 结果`） |
 * | `reconciliation_conflict` | 自述与机器采集**冲突**（实测例②：单列 `candidate_commit: deadbee`） |
 * | `delivery_gaps` | g-693 交付完整性三项（实测例③：候选 == 基线） |
 * | `no_output` / `truncated` | 没有可捕获输出 / 正文被截断 |
 *
 * 为什么**不**把整个归档判定（`state === "reviewable"`）直接当成交付否决：归档还看一些
 * 与「交付材料是否成立」无关的状态项 —— `not_collected`（某项采集值没取到，例如夹具里
 * 没有 git 采集通道）、`evidence_block` / `report_block` / `lifecycle_block`（三段尚未组装，
 * 是**写入进度**不是材料缺陷）。把这些也算成「不可交付」会把「材料齐全但某项采集通道不可用」
 * 与「材料本身缺了」混成一件事 —— 那正是「加严到误伤」。
 *
 * 边界（不变）：本清单**只增不减**，且判定仍由 `projectArchive` 产出，这里只做筛选。
 */
export const DELIVERY_BLOCKING_ARCHIVE_GAPS: readonly ArchiveGap[] = Object.freeze([
  "no_output",
  "truncated",
  "report_sections",
  "reconciliation_conflict",
  "delivery_gaps",
]);

/**
 * 归档缺项里**真正阻断交付**的那些（交付门禁的唯一读点）。
 *
 * 返回空数组 ⇒ 归档侧没有「交付材料不成立」的证据，交付可按生命周期侧结论走。
 */
export function blockingDeliveryGaps(verdict: ArchiveVerdict | null | undefined): ArchiveGapItem[] {
  if (!verdict) return [];
  return verdict.gaps.filter((g) => DELIVERY_BLOCKING_ARCHIVE_GAPS.includes(g.code));
}

/** 空的结果事实（无文件 / 读不到）——不猜「有」，也不猜「没有」。 */
export function emptyResultsFacts(): ArchiveResultsFacts {
  return {
    present: false, placeholder: false, truncated: false, source: null, actor: null,
    evidence_present: false, report_present: false, lifecycle_present: false,
    report_missing_sections: [], reconciliation_conflicts: [],
  };
}

/* ============================================================================
 * 四、判定（唯一判定点）
 * ========================================================================== */

/**
 * 是不是「真的抓到了输出」。
 *
 * 判据 5 的唯一落点：**占位/缺失/异常来源都不算捕获**。与 g-693 的
 * `nonDeliverySources` 同口径（`child_error` / `abandon` / `detach` / `history` 是管理留痕）。
 * `manual`（主管自做）**算**捕获 —— 判据 4 要求主管自做同样进状态机，把它的输出当空气
 * 就等于又回到「靠人记着」。
 */
export function isCapturedOutput(results: ArchiveResultsFacts | null | undefined): boolean {
  if (!results || results.present !== true) return false;
  if (results.placeholder === true) return false;
  const src = String(results.source ?? "").trim();
  if (src === "child_error" || src === "abandon" || src === "detach" || src === "history") return false;
  return true;
}

/**
 * **归档状态判定**（判据 1/2/5 的唯一判定点）。
 *
 * 优先级（从高到低），每一步都只在**能证明**时前进：
 *
 *  1. 没有 attempt 记录 ⇒ `pending`（`no_attempt`）—— 主管自做忘了建 attempt，
 *     这不是「有结果」，引擎要能指出来；
 *  2. 没抓到输出（无文件 / 占位 / 异常来源）⇒ `pending`（`no_output`）；
 *     **截断**也会被记成缺项，但截断本身不影响 captured 判定（部分输出也是证据）；
 *  3. 抓到输出但三段不齐 ⇒ `captured`（缺 `evidence_block` / `report_block` /
 *     `lifecycle_block`）—— 此时**不**说 incomplete：还没组装完，谈不上「证据不完整」；
 *  4. 三段齐 + 有真实缺项 ⇒ `incomplete`（缺项全部枚举）；
 *  5. 缺项为空 **且** 已观察到本轮结束 **且** g-693 交付检查通过 ⇒ `reviewable`；
 *  6. 缺项为空但还没结束 ⇒ 停在 `assembled`（仍在写入中，不乐观前进）。
 *
 * 纯函数、零抛错：脏输入一律落到**能证明的最弱态**，绝不乐观推断。
 */
export function projectArchive(input: ArchiveInput | null | undefined): ArchiveVerdict {
  const results = input?.results ?? emptyResultsFacts();
  const captured = isCapturedOutput(results);

  // ① 没有 attempt 记录：主管自做最常见的事故形态。
  //    即便有人写了 <goalDir>/results-<attempt>.md，没有 attempt 记录就不是一次执行，
  //    整个状态机无从谈起（也就无从「补齐」—— 先建 attempt 才谈得上补什么）。
  if (input?.attempt_exists !== true) {
    const item = gapItem(ARCHIVE_CODES.NO_ATTEMPT, "");
    return verdict("pending", { captured: false, assembled: false, gaps: [item], summary: "没有 attempt 记录（主管自做需先建 attempt 才有归档对象）" });
  }

  // ② 没抓到输出 ⇒ 停在 pending（判据 5：截获失败永不 assembled/reviewable）。
  if (!captured) {
    const gaps: ArchiveGapItem[] = [gapItem(ARCHIVE_CODES.NO_OUTPUT, resultsReason(results))];
    if (results.truncated === true) gaps.push(gapItem(ARCHIVE_CODES.TRUNCATED, ""));
    return verdict("pending", {
      captured: false, assembled: false, gaps,
      summary: results.present
        ? "结果文件是占位（无可捕获的子代理输出）⇒ 停在 pending"
        : "尚无结果文件 ⇒ 停在 pending",
    });
  }

  // ③ 抓到输出：先看三段是否组装完毕。
  const assemblyGaps: ArchiveGapItem[] = [];
  if (!results.evidence_present) assemblyGaps.push(gapItem(ARCHIVE_CODES.EVIDENCE_BLOCK, ""));
  if (!results.report_present) assemblyGaps.push(gapItem(ARCHIVE_CODES.REPORT_BLOCK, ""));
  if (!results.lifecycle_present) assemblyGaps.push(gapItem(ARCHIVE_CODES.LIFECYCLE_BLOCK, ""));

  if (assemblyGaps.length > 0) {
    return verdict("captured", {
      captured: true, assembled: false, gaps: assemblyGaps,
      summary: `已捕获输出，但证据尚未组装完（缺 ${assemblyGaps.map((g) => g.code).join(" / ")}）`,
    });
  }

  // ④ 组装完成：枚举全部实质缺项。
  const gaps: ArchiveGapItem[] = [];
  if (results.truncated === true) gaps.push(gapItem(ARCHIVE_CODES.TRUNCATED, ""));
  if (results.report_missing_sections.length > 0) {
    gaps.push(gapItem(ARCHIVE_CODES.REPORT_SECTIONS, [...results.report_missing_sections].sort().join(",")));
  }
  // 未采集分两种成因（见 COLLECTION_CAPABILITY_KEYS）：只有「通道在、这次没拿到」才算缺项；
  // 「宿主没这个通道」报出来但不计入缺项，否则每个结果都会永远 incomplete。
  const notCollectedAll = Object.entries(input?.collected ?? {})
    .filter(([, v]) => isNotCollected(v))
    .map(([k]) => k)
    .sort();
  const capabilityAbsent = notCollectedAll.filter((k) => isCapabilityAbsent(k));
  const notCollected = notCollectedAll.filter((k) => !isCapabilityAbsent(k));
  if (notCollected.length > 0) gaps.push(gapItem(ARCHIVE_CODES.NOT_COLLECTED, notCollected.join(",")));
  const conflicts = [...new Set((results.reconciliation_conflicts ?? []).map((s) => String(s ?? "").trim()).filter(Boolean))].sort();
  if (conflicts.length > 0) gaps.push(gapItem(ARCHIVE_CODES.RECONCILIATION_CONFLICT, conflicts.join(",")));
  // g-696：**异常结束的回合不得被当作可评审**。`turn_ended=true` 只说「回合结束了」，
  // 而 aborted/error/max-tokens/refusal 同样结束了回合 —— 只凭它放行会把崩溃结果判成
  // reviewable，与 g-693 的 `phase=aborted` / `canEnterReview=false` 自相矛盾。
  // 判定口径直接消费 g-693 的 `classifyTurnEnd` 结论（`input.turn_end`），不在此重算。
  const turnEnd: TurnEndKind = input?.turn_end ?? "indeterminate";
  const abnormalEnd = (input?.turn_ended === true && turnEnd !== "completed") || turnEnd === "abnormal";
  if (abnormalEnd) {
    gaps.push(gapItem(
      ARCHIVE_CODES.ABNORMAL_TURN_END,
      turnEnd === "abnormal" ? "stop_reason 非 completed" : "结束原因未采集（indeterminate）",
    ));
  }
  // g-693 P0②：子代理**主动报告阻塞** ⇒ 不得判 reviewable。
  // 此前归档完全不看 blocked，于是出现过「生命周期 blocked / 归档 reviewable」两套结论。
  // 判定值由调用方（ops）从 g-693 生命周期**已经算出的** blocked 传入，本模块不重算。
  if (input?.blocked === true) {
    gaps.push(gapItem(ARCHIVE_CODES.BLOCKED_BY_CHILD, ""));
  }
  // g-693 的 gaps **原样**进本模块的缺项清单（消费，不重算口径）。
  if (input?.delivery && input.delivery.ok !== true) {
    gaps.push(gapItem(ARCHIVE_CODES.DELIVERY_GAPS, [...input.delivery.gaps].sort().join(",")));
  }

  // 「尚未检查交付完整性」（delivery === null）只说明**这一项**未知，不说明别的缺项不存在。
  // 旧实现把它当成「一切正常」继续往下走：证据三段落齐、gaps 为空就直接判 reviewable ——
  // 于是「没人检查交付材料」被读成「交付材料完整」，正是本版三态语义禁止的「缺失压成 false」。
  // 现在停下来（assembled + 明确的未检查说明），缺项清单照旧枚举，不假装没有。
  if (!input?.delivery) {
    return verdict("assembled", {
      captured: true, assembled: true, gaps, capabilityAbsent,
      summary: `证据已组装，但交付完整性尚未检查（${gaps.length > 0 ? "另有缺项 " + gaps.length + " 项" : "无其它缺项"}）⇒ 停在 assembled`,
    });
  }
  if (gaps.length > 0) {
    return verdict("incomplete", {
      captured: true, assembled: true, gaps, capabilityAbsent,
      summary: `已组装证据，但证据不完整：${gaps.map((g) => g.code).join(" / ")}`,
    });
  }

  // ⑤ 缺项为空：仍要求「本轮已结束」才叫 reviewable（不给写入中的 attempt 提前发绿灯）。
  if (input?.turn_ended !== true) {
    return verdict("assembled", {
      captured: true, assembled: true, gaps: [], capabilityAbsent,
      summary: "证据已组装完整，但尚未观察到本轮结束 ⇒ 停在 assembled",
    });
  }

  return verdict("reviewable", {
    captured: true, assembled: true, gaps: [], capabilityAbsent,
    summary: "证据已组装完整、无缺项且本轮已结束 ⇒ 可以开始评审（不等于已批准）",
  });
}

/** 组装一个 verdict（`delta` 与 `gaps` 恒一致：`missing` 就是 `gaps`）。 */
function verdict(
  state: ArchiveState,
  o: { captured: boolean; assembled: boolean; gaps: ArchiveGapItem[]; summary: string; capabilityAbsent?: string[] },
): ArchiveVerdict {
  const gaps = sortGaps(o.gaps);
  return {
    state,
    captured: o.captured,
    assembled: o.assembled,
    gaps,
    capability_absent: [...new Set(o.capabilityAbsent ?? [])].sort(),
    delta: { acquired: [], missing: gaps },
    summary: o.summary,
  };
}

/** 按闭集顺序排序并去重（同一槽位只报一次；`detail` 取首个非空）。 */
function sortGaps(gaps: readonly ArchiveGapItem[]): ArchiveGapItem[] {
  const byCode = new Map<string, ArchiveGapItem>();
  for (const g of gaps) {
    if (!g) continue;
    const prev = byCode.get(g.code);
    if (!prev) byCode.set(g.code, g);
    else if (!prev.detail && g.detail) byCode.set(g.code, { ...prev, detail: g.detail });
  }
  return ARCHIVE_GAPS.filter((c) => byCode.has(c)).map((c) => byCode.get(c) as ArchiveGapItem);
}

function gapItem(code: ArchiveGap, detail: string): ArchiveGapItem {
  return { code, label: ARCHIVE_GAP_LABELS[code], detail: String(detail ?? "").trim() };
}

function resultsReason(r: ArchiveResultsFacts): string {
  if (!r.present) return "结果文件不存在";
  if (r.placeholder) return `结果是占位（source=${r.source ?? "null"}）`;
  const src = String(r.source ?? "").trim();
  return `结果来源 ${src || "null"} 不是子代理输出`;
}

/* ============================================================================
 * 五、只补差额（判据 3）—— 已采集项逐字不变
 * ========================================================================== */

/**
 * 一次「补差额」的输入：**原文** + 要补的小节。
 *
 * `fill` 的键是稳定的补写槽位；值是要追加的原文。已经存在的小节**不会**被覆盖 ——
 * 这正是判据 3「已采集项补写后逐字不变」的实现方式：不是比较后跳过，而是**结构上
 * 不可能**改写既有段落（它们根本不出现在写入路径上）。
 */
export interface ArchiveFillInput {
  /** 结果文件全文（含机器头；可能为空串 = 新文件）。 */
  text: string;
  /** 要补的小节：`slot` → 原文（不含起止标记）。 */
  fill: Readonly<Record<string, string>>;
}

/** 一次补差额的结果。 */
export interface ArchiveFillResult {
  /** 补写后的全文。 */
  text: string;
  /** 实际补上的槽位（按 `fill` 的键出现顺序）。 */
  filled: string[];
  /** 已存在而被**跳过**的槽位（逐字未动）。 */
  skipped: string[];
}

/**
 * 补写槽位 → 结果文件里的段落起止标记（闭集；**唯一真源**）。
 *
 * 任何未登记在这里的槽位名一律拒绝（返回在 `skipped` 里），不猜「该插到哪」——
 * 猜位置就会把新内容插进别人的正文里，那正是判据 6（不改正文）要禁的。
 */
export const ARCHIVE_SLOTS: Readonly<Record<string, { begin: string; end: string }>> = Object.freeze({
  evidence: { begin: "<!-- dsh-graph:evidence:begin -->", end: "<!-- dsh-graph:evidence:end -->" },
  // g-696：与写入器同源（见文件头 import 说明），不再手写字面量。
  report: { begin: REPORT_BLOCK_BEGIN, end: REPORT_BLOCK_END },
  lifecycle: { begin: "<!-- dsh-graph:lifecycle:begin -->", end: "<!-- dsh-graph:lifecycle:end -->" },
  archive: { begin: "<!-- dsh-graph:archive:begin -->", end: "<!-- dsh-graph:archive:end -->" },
});

/**
 * **只补差额**：把 `fill` 里尚不存在的小节追加到正文末尾，已存在的一律逐字保留。
 *
 * 三条不变量（判据 3 / 判据 6 的落点）：
 *  1. 既有原文（含机器头、既有段落、正文）作为**前缀逐字保留** —— 新内容只追加在其后，
 *     所以「迁移不改变已有正文」是结构性的，不是断言出来的巧合；
 *  2. 同一槽位已存在 ⇒ 跳过（记进 `skipped`），绝不重填；
 *  3. 未登记的槽位 ⇒ 跳过（不猜位置）。
 *
 * 纯函数、零抛错（脏输入 ⇒ 原样返回 text，`filled` 为空）。
 */
export function mergeArchiveFill(input: ArchiveFillInput | null | undefined): ArchiveFillResult {
  const base = typeof input?.text === "string" ? input.text : "";
  const fill = input?.fill && typeof input.fill === "object" ? input.fill : {};
  const filled: string[] = [];
  const skipped: string[] = [];
  const chunks: string[] = [];
  for (const [slot, body] of Object.entries(fill)) {
    const marks = ARCHIVE_SLOTS[slot];
    const content = typeof body === "string" ? body.trim() : "";
    if (!marks || !content) { skipped.push(slot); continue; }
    // 已存在 ⇒ 逐字保留既有段（跳过本次补写）。
    if (base.includes(marks.begin) || base.includes(marks.end)) { skipped.push(slot); continue; }
    chunks.push(content);
    filled.push(slot);
  }
  if (chunks.length === 0) return { text: base, filled, skipped };
  const sep = base.trim() === "" ? "" : (base.endsWith("\n") ? "\n" : "\n\n");
  return { text: base + sep + chunks.join("\n\n") + "\n", filled, skipped };
}

/**
 * 把「已获取 / 需要补充」两栏算出来（roadmap 的表格形态）。
 *
 * 与 {@link projectArchive} 同源：`missing` 恒等于归档缺项，所以读取方看到的
 * 「需要补充」与状态机判定**不可能不一致**（不会出现「状态说 reviewable，提示还说缺三项」）。
 */
export function archiveDelta(verdict: ArchiveVerdict, acquired: readonly string[] = []): ArchiveDelta {
  return {
    acquired: [...new Set(acquired.map((s) => String(s ?? "").trim()).filter(Boolean))].sort(),
    missing: [...verdict.gaps],
  };
}

/* ============================================================================
 * 六、机读段落（判据 6：正文不动，只追加独立段落）
 * ========================================================================== */

export const ARCHIVE_BLOCK_BEGIN = "<!-- dsh-graph:archive:begin -->";
export const ARCHIVE_BLOCK_END = "<!-- dsh-graph:archive:end -->";
export const ARCHIVE_BLOCK_TITLE = "## 结果归档状态";

/** 渲染归档段（含缺项清单——判据 2 要求「缺失项可枚举」，落盘也要看得见）。 */
export function renderArchiveBlock(verdict: ArchiveVerdict, delta: ArchiveDelta = verdict.delta): string {
  const lines: string[] = [ARCHIVE_BLOCK_BEGIN, ARCHIVE_BLOCK_TITLE, ""];
  lines.push(`- state: ${verdict.state}`);
  lines.push(`- captured: ${verdict.captured}`);
  lines.push(`- assembled: ${verdict.assembled}`);
  lines.push(`- gaps: ${verdict.gaps.length > 0 ? verdict.gaps.map((g) => g.code).join(",") : "-"}`);
  lines.push(`- capability_absent: ${verdict.capability_absent.length > 0 ? verdict.capability_absent.join(",") : "-"}`);
  lines.push(`- summary: ${oneLine(verdict.summary)}`);
  lines.push("");
  lines.push("### 需要补充", "");
  if (delta.missing.length === 0) lines.push("- （无：缺项为空）");
  else for (const g of delta.missing) lines.push(`- [${g.code}] ${oneLine(g.detail ? `${g.label}：${g.detail}` : g.label)}`);
  lines.push("");
  lines.push("### 已自动获取", "");
  if (delta.acquired.length === 0) lines.push("- （0 项）");
  else for (const a of delta.acquired) lines.push(`- ${oneLine(a)}`);
  lines.push(ARCHIVE_BLOCK_END);
  return lines.join("\n");
}

/** 归档段解析结果：`present:false` ⇒ 旧文件（无该段），调用方保持既有行为。 */
export interface ArchiveParseResult {
  present: boolean;
  state: ArchiveState | null;
  captured: boolean;
  assembled: boolean;
  gaps: ArchiveGap[];
  missing: string[];
  /** 能力缺失的采集项（不是缺项，读取方可见即可）。 */
  capability_absent: string[];
  summary: string;
  problems: string[];
}

const EMPTY_ARCHIVE_PARSE: ArchiveParseResult = Object.freeze({
  present: false, state: null, captured: false, assembled: false,
  gaps: [] as ArchiveGap[], missing: [] as string[], capability_absent: [] as string[],
  summary: "", problems: [] as string[],
});

/**
 * 解析归档段（**永不抛错**）。
 *
 * 兼容铁律（判据 6）：旧文件没有该段 ⇒ `present:false`，正文与既有段落一律不受影响。
 */
export function parseArchiveBlock(text: unknown): ArchiveParseResult {
  const raw = String(text ?? "");
  const begin = raw.indexOf(ARCHIVE_BLOCK_BEGIN);
  if (begin === -1) return { ...EMPTY_ARCHIVE_PARSE, gaps: [], missing: [], capability_absent: [], problems: [] };
  const end = raw.indexOf(ARCHIVE_BLOCK_END, begin + ARCHIVE_BLOCK_BEGIN.length);
  if (end === -1) {
    return { ...EMPTY_ARCHIVE_PARSE, gaps: [], missing: [], capability_absent: [], problems: ["归档段缺少结束标记（按旧格式处理，不解析）"] };
  }
  const body = raw.slice(begin + ARCHIVE_BLOCK_BEGIN.length, end);
  const problems: string[] = [];
  const fields = new Map<string, string>();
  const missing: string[] = [];
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    const f = /^-\s*([a-z_]+):\s*(.*)$/.exec(line);
    if (f && !line.startsWith("- [")) { fields.set(f[1], f[2].trim()); continue; }
    const g = /^-\s*\[([a-z_]+)\]\s*(.*)$/.exec(line);
    if (g && (ARCHIVE_GAPS as readonly string[]).includes(g[1])) missing.push(g[1]);
  }
  const stateRaw = fields.get("state") ?? "";
  const state = (ARCHIVE_STATES as readonly string[]).includes(stateRaw) ? stateRaw as ArchiveState : null;
  if (!state) problems.push(`state 取值非法：${stateRaw || "(空)"}`);
  const gapsRaw = fields.get("gaps") ?? "-";
  const gaps = (gapsRaw === "-" ? [] : gapsRaw.split(",").map((s) => s.trim()))
    .filter((s) => (ARCHIVE_GAPS as readonly string[]).includes(s)) as ArchiveGap[];
  for (const g of gaps) if (!missing.includes(g)) problems.push(`gaps 与「需要补充」清单不一致：${g}`);
  const capRaw = fields.get("capability_absent") ?? "-";
  const capabilityAbsent = capRaw === "-" ? [] : capRaw.split(",").map((s) => s.trim()).filter(Boolean).sort();
  return {
    present: true,
    state,
    captured: fields.get("captured") === "true",
    assembled: fields.get("assembled") === "true",
    gaps,
    missing,
    capability_absent: capabilityAbsent,
    summary: fields.get("summary") ?? "",
    problems,
  };
}

/**
 * 归档读数的**人读一行**（供看板/日志；不参与判定）。
 */
export function summarizeArchive(verdict: ArchiveVerdict | null): string {
  if (!verdict) return "无归档读数";
  return `${verdict.state} gaps=${verdict.gaps.length}`;
}

/* ============================================================================
 * 内部工具
 * ========================================================================== */

function oneLine(s: unknown): string {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}

/**
 * 采集项 → 排序后的**未采集**键清单（判据 2 的读取面）。
 *
 * 与 `domain/collection.ts` 的 `collectionSummary` 同口径（两边都只认 `status`），
 * 差别是本函数只回答「哪些没采到」，供归档缺项直接复用。
 */
export function notCollectedKeys(items: Readonly<Record<string, Collected<unknown>>> | null | undefined): string[] {
  return Object.entries(items ?? {})
    .filter(([, v]) => isNotCollected(v))
    .map(([k]) => k)
    .sort();
}

/** 渲染里的「未采集」标记是否可以安全显示（供读取方判断是否该展示 NOT_COLLECTED 前缀）。 */
export function looksNotCollected(text: unknown): boolean {
  return isNotCollectedMarker(text);
}
