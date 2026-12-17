/**
 * g-698（v1.6.0-B）：**长任务关照的机器信号分类**（异常驱动关照的单一判定源）。
 *
 * 本模块只做一件事：把「到期任务」的既有机器事实（g-697 的 Activity / Progress / Health
 * 观测、事件流里的结构化状态汇报、已结束轮次、运行态可得性）归到决策树的**五类之一**，
 * 并给出可复核的事实证据。判定是**纯函数**：零 fs、零副作用、零抛错，不新增落盘状态。
 *
 * 五类（ASCII 闭集，人类文案见 {@link CARE_SIGNAL_LABELS_ZH}/{@link CARE_SIGNAL_LABELS_EN}）：
 *
 * | 类别 | 含义 | 调度动作（由 care 调度层执行） |
 * |---|---|---|
 * | `normal_active` | 正常持续执行（近期活动，无异常事实） | 记录活动；不投递、不处罚 |
 * | `normal_wait` | 已知正常等待（长时间静默但无异常事实，如长构建/测试/网络） | 延迟观察；不投递、不处罚 |
 * | `insufficient_evidence` | 有事实但不足以判断（如结束原因未采集） | 退避观察；持续未知才触发健康检查（≠ 无进展） |
 * | `abnormal` | 存在可复核的异常迹象 | 请求主管诊断（带异常类别与事实） |
 * | `blocked` | 子代理明确报告阻塞（结构化 status_state=blocked） | 进入待处理队列，请求主管处理 |
 *
 * ## 只做有可靠依据的检测（诚实边界）
 *
 * 机器能可靠识别的异常（每条都有明确、可复核判据）：
 * - `repeated_error`：最新状态汇报为 `error`，且结尾连续 ≥2 条 `error` 汇报的归一化文本相同
 *   （归一化 = 去首尾空白、折叠连续空白、转小写）；证据给出事件时间与文本摘要。
 * - `reported_error`：最新结构化状态汇报为 `error`（单次；可复核但不是「反复」）。
 * - `repeated_ineffective_change`：当前 attempt 的异常收尾轮次（`subagent/end` 且
 *   stop_reason 非 `completed`）≥2 次，且**没有**实质成果（Progress=none/无新候选）。
 * - `abnormal_turn`：Health=needs_attention 且不是阻塞（异常 `stop_reason`）。
 * - `child_reported_blocked`：最新结构化状态汇报为 `blocked`（或观测阻塞证据且无更新状态覆盖）。
 * - `unreliable_state`：**完全没有**可采集的执行事实（观测只有 `none_collected` 占位、
 *   无状态汇报/无收尾记录），或显式运行态为 `unknown` —— 无法获得可靠运行状态。
 *
 * **无法可靠检测、不得猜的异常**（现有机器事实判不出）：
 * - 任务范围明显漂移（没有与范围/判据做机器比对的持久事实）；
 * - 已知等待条件失效（没有带截止时刻的结构化等待条件事实，status_line 是自由文本）；
 * - 工具级「反复无效修改」的内容判据（不解析 diff/工具入参；只认异常收尾轮次 + 无新候选）。
 * 它们如实落到「证据不足 / 交给主管判断」（主管仍可经既有 outcome/prompt 渠道人工判断），
 * 本模块**绝不**从自由文本里猜测或编造这些信号。
 *
 * 静默永远不构成异常或 no-progress：正常等待只来自 Health=waiting（长时间无新活动且无异常事实）。
 */
import type { AttemptObservation, ObservationEvidence } from "./observation.ts";

/** 五类机器信号（闭集）。 */
export const CARE_SIGNAL_KINDS = [
  "normal_active",
  "normal_wait",
  "insufficient_evidence",
  "abnormal",
  "blocked",
] as const;
export type CareSignalKind = (typeof CARE_SIGNAL_KINDS)[number];

/** 异常类别（闭集；仅 `abnormal`/`blocked` 携带）。 */
export const CARE_ANOMALY_KINDS = [
  "repeated_error",
  "reported_error",
  "repeated_ineffective_change",
  "abnormal_turn",
  "child_reported_blocked",
  "unreliable_state",
] as const;
export type CareAnomalyKind = (typeof CARE_ANOMALY_KINDS)[number];

export const CARE_SIGNAL_LABELS_ZH: Readonly<Record<CareSignalKind, string>> = Object.freeze({
  normal_active: "正常持续执行（记录活动，不打扰）",
  normal_wait: "正常等待（延迟观察，不处罚）",
  insufficient_evidence: "证据不足（退避观察，持续未知才健康检查）",
  abnormal: "存在异常迹象（请求主管诊断）",
  blocked: "明确阻塞（进入待处理队列）",
});

export const CARE_SIGNAL_LABELS_EN: Readonly<Record<CareSignalKind, string>> = Object.freeze({
  normal_active: "Normal execution (record activity; do not disturb)",
  normal_wait: "Normal wait (defer observation; no penalty)",
  insufficient_evidence: "Insufficient evidence (back off; health check only if sustained)",
  abnormal: "Abnormal signs (request supervisor diagnosis)",
  blocked: "Explicitly blocked (pending queue)",
});

export const CARE_ANOMALY_LABELS_ZH: Readonly<Record<CareAnomalyKind, string>> = Object.freeze({
  repeated_error: "同一错误反复出现",
  reported_error: "结构化错误汇报",
  repeated_ineffective_change: "反复异常收尾且无新候选",
  abnormal_turn: "异常收尾",
  child_reported_blocked: "子代理明确报告阻塞",
  unreliable_state: "无法获得可靠运行状态",
});

export const CARE_ANOMALY_LABELS_EN: Readonly<Record<CareAnomalyKind, string>> = Object.freeze({
  repeated_error: "The same error recurred",
  reported_error: "Structured error report",
  repeated_ineffective_change: "Repeated abnormal turns with no new candidate",
  abnormal_turn: "Abnormal turn end",
  child_reported_blocked: "Child explicitly reported blocked",
  unreliable_state: "No reliable runtime state available",
});

/** 一条结构化状态汇报事实（来自既有 `attempt.status_reported` 事件）。 */
export interface CareStatusReportFact {
  /** 结构化 `status_state`（原始值；本模块只认 working/blocked/done/error）。 */
  state?: string | null;
  /** `status_line` 文本（只用于「同一错误文本」的精确归一化比较，不做语义猜测）。 */
  text?: string | null;
  at?: string | null;
}

/** 一轮已结束的执行事实（来自既有 `attempt.results_written` 的 `subagent/end`）。 */
export interface CareEndedRoundFact {
  stop_reason?: string | null;
  /** 兼容 camelCase 输入。 */
  stopReason?: string | null;
  at?: string | null;
}

/** 分类输入：全部是既有事实的值（不猜自由文本、不读盘）。 */
export interface CareSignalFacts {
  /** g-697 观测（未提供/未采集 ⇒ 视为无可采集事实）。 */
  observation?: AttemptObservation | null;
  /** `attempt.status_reported` 事件序列（按时间顺序）。 */
  statusReports?: ReadonlyArray<CareStatusReportFact> | null;
  /** 已结束轮次（按时间顺序）。 */
  endedRounds?: ReadonlyArray<CareEndedRoundFact> | null;
  /** 显式运行态；`"unknown"` 表示无法确认（缺省 = 未提供，不据此降级）。 */
  runtimeState?: "running" | "idle" | "gone" | "unknown" | string | null;
}

/** 单任务机器信号分类结果（带证据；读取方/UI/唤醒正文共用同一结论）。 */
export interface CareSignalAssessment {
  kind: CareSignalKind;
  /** 人类可读标签（zh；en 由 {@link signalLabelEn} 取）。 */
  label: string;
  /** 异常类别（仅 abnormal/blocked 非空）。 */
  anomaly: CareAnomalyKind | null;
  /** 机器原因码（ASCII，稳定可审计）。 */
  reason: string;
  /** 一句话结论（含关键机器事实，不含猜测）。 */
  summary: string;
  /** 支撑结论的事实证据（永不为空）。 */
  evidence: ObservationEvidence[];
}

/** 稳定的信号映射键：`goal\0attempt`。 */
export function careSignalKey(goal: unknown, attempt: unknown): string {
  return `${String(goal ?? "")}\u0000${String(attempt ?? "")}`;
}

export function signalLabelEn(kind: CareSignalKind): string {
  return CARE_SIGNAL_LABELS_EN[kind] ?? kind;
}

function normState(v: unknown): "working" | "blocked" | "done" | "error" | null {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s === "working" || s === "blocked" || s === "done" || s === "error" ? s : null;
}

/** 错误文本的精确归一化：去首尾空白、折叠连续空白、转小写（不做语义猜测）。 */
function normText(v: unknown): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().toLowerCase() : "";
}

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one;
}

function hasCollectedObservation(obs: AttemptObservation | null | undefined): boolean {
  if (!obs || typeof obs !== "object") return false;
  // 三概念都停在默认值（none / none / unknown）说明观测模型没有采集到任何执行事实；
  // 进度证据里固定的 candidate_commit=none / results present=false 占位不算事实。
  return (obs.activity?.kind && obs.activity.kind !== "none")
    || (obs.progress?.kind && obs.progress.kind !== "none")
    || (obs.health?.kind && obs.health.kind !== "unknown");
}

function obsEvidence(obs: AttemptObservation | null | undefined, dimension: "activity" | "progress" | "health"): ObservationEvidence[] {
  const ev = obs?.[dimension]?.evidence;
  return Array.isArray(ev) ? ev.filter((e) => e && typeof e.source === "string").map((e) => ({ ...e })) : [];
}

function pushEvidence(list: ObservationEvidence[], item: ObservationEvidence): void {
  if (!list.some((e) => e.source === item.source && e.value === item.value)) list.push(item);
}

/**
 * 唯一分类入口（纯函数）：既有机器事实 ⇒ 五类之一 + 异常类别 + 证据。
 *
 * 判定顺序（fail-closed：先认已确认的阻塞/异常，再认正常等待/执行，最后才是证据不足）：
 * 1. 最新结构化状态 = blocked ⇒ `blocked`；
 * 2. 最新结构化状态 = error ⇒ `abnormal`（重复同一文本 ⇒ `repeated_error`；否则 `reported_error`）；
 * 3. 异常收尾轮次 ≥2 且无实质成果 ⇒ `abnormal`/`repeated_ineffective_change`；
 * 4. Health=needs_attention（非阻塞）⇒ `abnormal`/`abnormal_turn`；
 * 5. 无任何可采集执行事实（或显式运行态 unknown）⇒ `abnormal`/`unreliable_state`
 *    （「无法再获得可靠运行状态」是重点异常之一；不猜成正常）；
 * 6. Health=waiting ⇒ `normal_wait`（静默不是异常）；
 * 7. Health=normal 或活动可证 ⇒ `normal_active`；
 * 8. 其余（Health=unknown 且有部分事实，例如结束原因未采集）⇒ `insufficient_evidence`。
 */
export function classifyCareSignal(facts: CareSignalFacts | null | undefined): CareSignalAssessment {
  const obs = facts?.observation && typeof facts.observation === "object" ? facts.observation : null;
  const reports = (Array.isArray(facts?.statusReports) ? facts.statusReports : [])
    .filter((r) => r && typeof r === "object")
    .map((r) => ({
      state: normState(r.state),
      rawState: typeof r.state === "string" ? r.state : null,
      text: typeof r.text === "string" ? r.text : null,
      norm: normText(r.text),
      at: typeof r.at === "string" && r.at.trim() ? r.at.trim() : null,
    }));
  const ended = (Array.isArray(facts?.endedRounds) ? facts.endedRounds : [])
    .filter((r) => r && typeof r === "object")
    .map((r) => {
      const raw = r.stop_reason ?? r.stopReason;
      const sr = typeof raw === "string" && raw.trim() ? raw.trim() : null;
      return {
        stopReason: sr,
        abnormal: sr !== null && !/^completed$/i.test(sr),
        at: typeof r.at === "string" && r.at.trim() ? r.at.trim() : null,
      };
    });
  const runtimeState = typeof facts?.runtimeState === "string" ? facts.runtimeState.trim().toLowerCase() : "";
  const latestStructured = [...reports].reverse().find((r) => r.state !== null) ?? null;

  const result = (
    kind: CareSignalKind,
    anomaly: CareAnomalyKind | null,
    reason: string,
    summary: string,
    evidence: ObservationEvidence[],
    label?: string,
  ): CareSignalAssessment => {
    const ev = evidence.filter((e) => e && typeof e.source === "string" && typeof e.value === "string" && e.value.trim());
    if (ev.length === 0) ev.push({ source: "attempt.facts", value: "none_collected" });
    return {
      kind,
      label: label ?? CARE_SIGNAL_LABELS_ZH[kind],
      anomaly,
      reason,
      summary,
      evidence: ev,
    };
  };

  /* 1. 明确阻塞（最新结构化状态为 blocked；或观测携带阻塞证据且无更新状态覆盖） */
  const obsBlocked = obs?.health?.kind === "needs_attention"
    && obsEvidence(obs, "health").some((e) => e.value === "status_state=blocked");
  if (latestStructured?.state === "blocked" || (latestStructured === null && obsBlocked)) {
    const ev: ObservationEvidence[] = [];
    const rep = [...reports].reverse().find((r) => r.state === "blocked");
    if (rep) pushEvidence(ev, { source: "event:attempt.status_reported", value: `status_state=blocked${rep.text ? ` status=${clip(rep.text, 80)}` : ""}`, at: rep.at });
    for (const e of obsEvidence(obs, "health")) if (e.value === "status_state=blocked") pushEvidence(ev, e);
    return result("blocked", "child_reported_blocked", "child_reported_blocked", "子代理明确报告阻塞（进入待处理队列，不作为已确认无进展）", ev);
  }

  /* 2. 结构化错误汇报（最新状态 = error） */
  if (latestStructured?.state === "error") {
    const latest = latestStructured;
    let sameCount = 0;
    for (let i = reports.length - 1; i >= 0; i -= 1) {
      const r = reports[i];
      if (r.state !== "error") break;
      if (latest.norm && r.norm === latest.norm) sameCount += 1;
      else if (sameCount === 0 && r === latest) sameCount = 1;
    }
    const repeated = sameCount >= 2 && latest.norm.length > 0;
    const ev: ObservationEvidence[] = [{
      source: "event:attempt.status_reported",
      value: `status_state=error${latest.text ? ` status=${clip(latest.text, 100)}` : ""}${repeated ? ` repeated=${sameCount}` : ""}`,
      at: latest.at,
    }];
    return result(
      "abnormal",
      repeated ? "repeated_error" : "reported_error",
      repeated ? "repeated_error" : "reported_error",
      repeated
        ? `同一错误反复出现（连续 ${sameCount} 次相同 error 汇报，未看到恢复汇报）`
        : "子代理最近一次结构化状态汇报为 error（只在到期复核时请求诊断；重复出现才提前请求）",
      ev,
    );
  }

  /* 3. 反复异常收尾且无新候选 */
  const abnormalRounds = ended.filter((r) => r.abnormal);
  if (abnormalRounds.length >= 2 && obs?.progress?.kind !== "substantive") {
    const ev: ObservationEvidence[] = abnormalRounds.slice(-3).map((r, i) => ({
      source: "event:attempt.results_written",
      value: `stop_reason=${r.stopReason ?? "unknown"} abnormal_round=${abnormalRounds.length - Math.min(2, abnormalRounds.length - 1) + i}`,
      at: r.at,
    }));
    pushEvidence(ev, { source: "field:attempt.md#candidate_commit", value: `progress=${obs?.progress?.kind ?? "none"}` });
    return result(
      "abnormal",
      "repeated_ineffective_change",
      "repeated_ineffective_change",
      `已观察到 ${abnormalRounds.length} 次异常收尾且没有新候选/实质成果（无法检查 diff 内容，只按异常轮次与候选事实判定）`,
      ev,
    );
  }

  /* 4. Health=needs_attention 且非阻塞 ⇒ 异常收尾 */
  if (obs?.health?.kind === "needs_attention") {
    const ev = obsEvidence(obs, "health");
    if (ev.length === 0) pushEvidence(ev, { source: "field:attemptActivityFacts.stop_reason", value: "abnormal" });
    const evText = ev.map((e) => e.value).join("; ");
    return result("abnormal", "abnormal_turn", "abnormal_turn", `异常收尾或需要干预的健康判定（${clip(evText, 120)}）`, ev);
  }

  /* 5. 无法获得可靠运行状态：没有任何可采集的执行事实，或显式运行态 unknown */
  const anyReports = reports.length > 0;
  const anyEnded = ended.length > 0;
  // 「没有任何执行事实」：观测既无活动也无健康判定（Health=unknown）且没有状态/收尾事实。
  // 即使 Progress 由候选解析器给出（例如夹具里没有 attempt 事件），没有活动/健康事实仍
  // 无法获得可靠运行状态；不把它猜测成正常等待/执行。
  const noExecutionFacts = !hasCollectedObservation(obs)
    || (obs?.activity?.kind === "none" && obs?.health?.kind === "unknown");
  if (noExecutionFacts && !anyReports && !anyEnded) {
    return result(
      "abnormal",
      "unreliable_state",
      "no_observation_facts",
      "无法获得可靠运行状态：没有可采集的 attempt 活动/状态/收尾事实（不猜成正常）",
      [{ source: "attempt.facts", value: "none_collected" }],
    );
  }
  if (runtimeState === "unknown") {
    return result(
      "abnormal",
      "unreliable_state",
      "runtime_state_unknown",
      "无法获得可靠运行状态：运行态显式不可确认（不猜成正常）",
      [{ source: "host:runtime-state", value: "unknown" }],
    );
  }

  /* 6/7. 正常等待 / 正常执行（静默永不判成异常或无进展） */
  if (obs?.health?.kind === "waiting") {
    const ev = obsEvidence(obs, "health").length ? obsEvidence(obs, "health") : obsEvidence(obs, "activity");
    return result(
      "normal_wait",
      null,
      "expected_silence",
      "正常等待：长时间无新活动且未观察到异常事实（延迟观察，不计无响应处罚，不视为卡死）",
      ev,
    );
  }
  if (obs?.health?.kind === "normal") {
    const ev = obsEvidence(obs, "health").length ? obsEvidence(obs, "health") : obsEvidence(obs, "activity");
    if (ev.length === 0) pushEvidence(ev, { source: "attempt.facts", value: "health=normal" });
    return result("normal_active", null, "normal_execution", "正常持续执行：有近期活动且未观察到异常事实（记录活动，不打扰）", ev);
  }
  if (obs && !obs.health && (obs.activity?.kind === "active" || obs.progress?.kind === "substantive")) {
    const ev = obsEvidence(obs, "activity");
    if (ev.length === 0) pushEvidence(ev, { source: "attempt.facts", value: "activity=active" });
    return result("normal_active", null, "normal_execution", "正常持续执行：有活动事实且未观察到异常（记录活动，不打扰）", ev);
  }
  if (!hasCollectedObservation(obs) && latestStructured?.state === "working") {
    const ev: ObservationEvidence[] = [{ source: "event:attempt.status_reported", value: "status_state=working", at: latestStructured.at }];
    return result("normal_active", null, "normal_execution", "正常持续执行：最新结构化状态为 working（记录活动，不打扰）", ev);
  }

  /* 8. 有事实但不足以判定 */
  const ev: ObservationEvidence[] = [];
  for (const e of obsEvidence(obs, "health")) pushEvidence(ev, e);
  if (ev.length === 0) pushEvidence(ev, { source: "attempt.facts", value: "health=unknown" });
  const why = obs?.health?.kind === "unknown" && obs?.health?.summary
    ? clip(obs.health.summary, 120)
    : "health=unknown";
  return result(
    "insufficient_evidence",
    null,
    "insufficient_evidence",
    `证据不足：${why}（退避观察；持续未知才触发健康检查，不等于已确认无进展）`,
    ev,
  );
}
