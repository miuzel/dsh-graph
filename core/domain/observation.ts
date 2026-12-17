/**
 * g-697（v1.6.0-A）：**运行时活动观测模型**——Activity / Progress / Health 三概念分离。
 *
 * 本模块只做一件事：把**既有事实**（事件流里的活动事实、attempt 元数据、Git 基线/候选、
 * results 机器事实、status 汇报、既有 `deriveTurnEnd` 的结束性质）投影成三个**互相独立**的
 * 维度，且每个维度都带事实证据来源（哪条事件/哪个字段/什么时间）。
 *
 * ## 三条硬边界
 *
 * 1. **不新增落盘状态**：三个维度全部由既有事实派生，不改 attempt.md、不新增事件、不要求
 *    智能体手工维护新的综合状态字段（`graph_care_outcome` 的三值计数与人工锁也不在这里）。
 * 2. **三概念不合并**：Activity（正在做什么）、Progress（已取得什么实质成果）、Health（是否
 *    需要干预）各自独立输出，不输出「综合结论」字段让读取方去猜。
 * 3. **不靠时间推断异常**：静默只影响 Activity 是否显示「等待中」与 Health 是否显示「正常等待」；
 *    长构建/测试/网络等待**永远不被判成无进展或异常**（`shouldReclassifyOnSilence` 恒 false 的
 *    同一立场）。真正的异常只来自既有机器事实：异常 `stop_reason` 或结构化阻塞汇报。
 *
 * ## 两条关键判断（验收看产品行为）
 *
 * - **有工具/操作活动不代表取得实质进展**：`progress.substantive` 只认机器事实（真实候选提交
 *   或完整交付结果），`status_line` / 活动事件 / `status_state=done` 都不算进展证据。
 * - **没有最近活动也不代表死循环或异常**：静默只落到「正常等待」。
 *
 * 域层纪律：零 fs、零抛错、不 import 宿主/Node 内置/SDK/GUI/提示词资产；输入全是显式值。
 */
import type { TurnEndKind } from "./lifecycle.ts";

/** Activity 取值闭集（ASCII，供机读；人类文案见 {@link OBSERVATION_ACTIVITY_LABELS}）。 */
export const OBSERVATION_ACTIVITY_KINDS = ["none", "active", "waiting", "ended"] as const;
export type ObservationActivityKind = (typeof OBSERVATION_ACTIVITY_KINDS)[number];

/** Progress 取值闭集。`substantive` 只表示**已取得实质成果**，不等于「工作完成」。 */
export const OBSERVATION_PROGRESS_KINDS = ["none", "substantive"] as const;
export type ObservationProgressKind = (typeof OBSERVATION_PROGRESS_KINDS)[number];

/** Health 取值闭集。`waiting` 与 `normal` 都表示**无需干预**；`unknown` 不冒充正常或异常。 */
export const OBSERVATION_HEALTH_KINDS = ["normal", "waiting", "needs_attention", "unknown"] as const;
export type ObservationHealthKind = (typeof OBSERVATION_HEALTH_KINDS)[number];

export const OBSERVATION_ACTIVITY_LABELS: Readonly<Record<ObservationActivityKind, string>> = Object.freeze({
  none: "无活动",
  active: "正在执行",
  waiting: "等待中",
  ended: "本轮已结束",
});

export const OBSERVATION_PROGRESS_LABELS: Readonly<Record<ObservationProgressKind, string>> = Object.freeze({
  none: "尚无实质成果",
  substantive: "已有实质成果",
});

export const OBSERVATION_HEALTH_LABELS: Readonly<Record<ObservationHealthKind, string>> = Object.freeze({
  normal: "正常（无需干预）",
  waiting: "正常等待（无需干预）",
  needs_attention: "需要干预",
  unknown: "无法判断（不冒充正常）",
});

/**
 * 「最近活动」与「等待中」的展示分界（毫秒）。
 *
 * 这只是**展示分桶**：两侧都表示健康（`active`/`normal` 与 `waiting`/`waiting` 均无需干预），
 * 不参与任何异常/完成判定，也不触发关照升级。调用方可按目标性质显式覆盖。
 */
export const OBSERVATION_SILENCE_THRESHOLD_MS = 60_000;

/** 一条事实证据：`source` 指明哪条事件/哪个字段，`value` 是取值摘要，`at` 是时间戳（若有）。 */
export interface ObservationEvidence {
  /** 稳定 ASCII 来源引用：`event:<event>` / `field:<path>` / `results:<file>` / `attempt.facts`。 */
  source: string;
  /** 该来源上的机器值（单行、截断后有界）。 */
  value: string;
  /** 该来源携带的时间（ISO 8601）；字段/事件没有时间则为 null。 */
  at?: string | null;
}

/** 单个维度：独立取值 + 人读摘要 + 支撑它的事实证据（永不为空）。 */
export interface ObservationDimension<K extends string> {
  kind: K;
  label: string;
  summary: string;
  evidence: ObservationEvidence[];
}

/** 一次 attempt 的三概念观测（唯一输出形状；不合并成单一结论字段）。 */
export interface AttemptObservation {
  attempt: string;
  activity: ObservationDimension<ObservationActivityKind>;
  progress: ObservationDimension<ObservationProgressKind>;
  health: ObservationDimension<ObservationHealthKind>;
}

/** 结果文件的机器事实（来自既有 `archiveResultsFacts()`；未采集时各字段为 false/null）。 */
export interface ObservationResultsFacts {
  present: boolean;
  placeholder: boolean;
  truncated: boolean;
  source: string | null;
  stop_reason?: string | null;
  generated_at?: string | null;
}

/**
 * 派生输入：全部是既有读取面的**值**（不是自由文本、不是新状态）。
 *
 * `turn_end` / `turn_ended` 由既有唯一推导点 `deriveTurnEnd` 给出（本模块不另算一套结束口径）；
 * `now` 只用于 Activity/Health 的「等待」展示分桶。
 */
export interface ObservationFacts {
  attempt: string;
  /** 事件流里的可观察活动事实（`AttemptActivityFacts` 的子集/值）。 */
  dispatched_at: string | null;
  started: boolean;
  child_bound?: boolean;
  last_activity_at: string | null;
  last_activity_event?: string | null;
  status_reported_at?: string | null;
  stop_event_at?: string | null;
  blocked: boolean;
  stop_reason: string | null;
  turn_ended_seen: boolean;
  round_opened_at?: string | null;
  /** attempt 元数据：最新一条人工/子代理状态汇报。 */
  status_line: string | null;
  status_state: string | null;
  /** Git 基线与**实际采用**的候选（未采集/与基线相同/不可用时为 null）。 */
  baseline_commit: string | null;
  candidate_commit: string | null;
  candidate_source?: string | null;
  /** 结果文件的机器事实。 */
  results: ObservationResultsFacts;
  /** 既有 `deriveTurnEnd` 的结束性质（`completed`/`abnormal`/`indeterminate`）。 */
  turn_end: TurnEndKind;
  /** 本轮是否已观察到结束（`turn_end !== "indeterminate" || turn_ended_seen`）。 */
  turn_ended: boolean;
  /** 读取时刻（用于静默展示分桶；不写入任何状态）。 */
  now: string | number | Date;
  /** 覆盖「等待中」分界（毫秒；缺省 {@link OBSERVATION_SILENCE_THRESHOLD_MS}）。 */
  silence_threshold_ms?: number;
}

/**
 * 纯派生入口：既有事实 ⇒ Activity / Progress / Health（三概念分离，各带证据）。
 *
 * 纯函数、零抛错、零副作用；同一事实（同一 `now` 分桶）重复调用给出同一结论。
 */
export function deriveAttemptObservation(input: ObservationFacts): AttemptObservation {
  const attempt = String(input?.attempt ?? "");
  const baseline = normCommit(input?.baseline_commit);
  const candidate = normCommit(input?.candidate_commit);
  const results: ObservationResultsFacts = input?.results && typeof input.results === "object"
    ? input.results
    : { present: false, placeholder: false, truncated: false, source: null };
  const stopReason = textOrNull(input?.stop_reason);
  const statusLine = textOrNull(input?.status_line);
  const statusState = textOrNull(input?.status_state);
  const lastActivityAt = textOrNull(input?.last_activity_at);
  const lastActivityEvent = textOrNull(input?.last_activity_event);
  const statusReportedAt = textOrNull(input?.status_reported_at);
  const stopEventAt = textOrNull(input?.stop_event_at);
  const resultsAt = textOrNull(results.generated_at);
  const dispatchedAt = textOrNull(input?.dispatched_at);
  const roundOpenedAt = textOrNull(input?.round_opened_at);
  const blocked = input?.blocked === true;
  const started = input?.started === true || input?.child_bound === true;
  const turnEnd: TurnEndKind = input?.turn_end === "completed" || input?.turn_end === "abnormal"
    ? input.turn_end
    : "indeterminate";
  const turnEnded = input?.turn_ended === true || input?.turn_ended_seen === true || turnEnd !== "indeterminate";

  const threshold = (() => {
    const raw = Number(input?.silence_threshold_ms);
    return Number.isFinite(raw) && raw >= 0 ? raw : OBSERVATION_SILENCE_THRESHOLD_MS;
  })();
  const nowMs = parseTime(input?.now);
  const lastMs = parseTime(lastActivityAt);
  const silent = nowMs !== null && lastMs !== null && (nowMs - lastMs) > threshold;

  /* ------------------------------ Activity ------------------------------ */
  let activityKind: ObservationActivityKind;
  let activitySummary: string;
  if (turnEnded) {
    activityKind = "ended";
    activitySummary = stopReason
      ? `本轮已结束（stop_reason=${stopReason}）`
      : (turnEnd === "indeterminate" ? "本轮已结束（结束原因未采集）" : "本轮已结束");
  } else if (blocked) {
    activityKind = "waiting";
    activitySummary = statusLine ? `等待中：已报告阻塞（${clip(statusLine, 80)}）` : "等待中：已报告阻塞";
  } else if (lastActivityAt !== null) {
    if (silent) {
      activityKind = "waiting";
      activitySummary = statusLine
        ? `等待中（长时间无新活动；最近状态：${clip(statusLine, 80)}）`
        : "等待中（长时间无新活动，尚未观察到异常）";
    } else {
      activityKind = "active";
      activitySummary = statusLine ? `正在执行：${clip(statusLine, 120)}` : "正在执行（有近期活动）";
    }
  } else if (started || dispatchedAt !== null) {
    activityKind = "waiting";
    activitySummary = "已派发/启动，尚无活动时间戳";
  } else {
    activityKind = "none";
    activitySummary = "尚无执行活动事实";
  }

  const activityEvidence: ObservationEvidence[] = [];
  if (lastActivityAt !== null) {
    activityEvidence.push({
      source: lastActivityEvent ? `event:${lastActivityEvent}` : "field:attemptActivityFacts.last_activity_at",
      value: lastActivityEvent ?? "last_activity_at",
      at: lastActivityAt,
    });
  }
  if (statusLine !== null) {
    activityEvidence.push({
      source: "field:attempt.md#status_line",
      value: clip(statusLine, 160),
      at: statusReportedAt,
    });
  }
  if (statusState !== null) {
    activityEvidence.push({
      source: "event:attempt.status_reported",
      value: `status_state=${statusState}`,
      at: statusReportedAt,
    });
  }
  if (blocked) {
    activityEvidence.push({
      source: "event:attempt.status_reported",
      value: "status_state=blocked",
      at: statusReportedAt,
    });
  }
  if (dispatchedAt !== null) {
    activityEvidence.push({ source: "event:attempt.started", value: "dispatched", at: dispatchedAt });
  }
  if (roundOpenedAt !== null) {
    activityEvidence.push({ source: "event:attempt.execution_opened", value: "round_open", at: roundOpenedAt });
  }
  if (turnEnded) {
    if (stopEventAt !== null) {
      activityEvidence.push({
        source: "event:attempt.results_written",
        value: `source=${results.source ?? "unknown"} stop_reason=${stopReason ?? "-"}`,
        at: stopEventAt,
      });
    } else if (results.present) {
      activityEvidence.push({
        source: `results:results-${attempt}.md`,
        value: `source=${results.source ?? "unknown"}`,
        at: resultsAt,
      });
    }
  }
  if (activityEvidence.length === 0) {
    activityEvidence.push({ source: "attempt.facts", value: "none_collected" });
  }

  /* ------------------------------ Progress ------------------------------ */
  // 实质成果只认机器事实：
  //  ① 真实候选提交（候选与基线不同，或未采集基线但候选是既有解析器确认可用的提交）；
  //  ② 正常收尾（turn_end=completed）且结果文件非占位/未截断/来源不是管理占位。
  // 异常收尾（abnormal）与未收尾（indeterminate）的结果**不计**为成果，绝不冒充完成。
  const nonDeliverySources = new Set(["child_error", "abandon", "detach", "history"]);
  const candidateIsNew = candidate !== null && (baseline === null || !sameCommit(baseline, candidate));
  const resultsSource = textOrNull(results.source);
  const resultsDelivered = results.present === true
    && results.placeholder !== true
    && results.truncated !== true
    && turnEnd === "completed"
    && !(resultsSource !== null && nonDeliverySources.has(resultsSource));

  const progressEvidence: ObservationEvidence[] = [];
  if (candidateIsNew) {
    progressEvidence.push({
      source: "field:attempt.md#candidate_commit",
      value: baseline !== null ? `${candidate} (baseline ${baseline})` : String(candidate),
    });
    if (baseline !== null) {
      progressEvidence.push({ source: "field:attempt.md#baseline_commit", value: baseline });
    }
  } else {
    progressEvidence.push({
      source: "field:attempt.md#candidate_commit",
      value: candidate ?? "none",
    });
    if (baseline !== null) progressEvidence.push({ source: "field:attempt.md#baseline_commit", value: baseline });
  }
  if (results.present) {
    progressEvidence.push({
      source: `results:results-${attempt}.md`,
      value: `present=true placeholder=${results.placeholder === true} truncated=${results.truncated === true} source=${resultsSource ?? "unknown"}`,
      at: resultsAt,
    });
  } else {
    progressEvidence.push({ source: `results:results-${attempt}.md`, value: "present=false" });
  }
  progressEvidence.push({
    source: "event:attempt.results_written",
    value: turnEnd === "indeterminate" && !input?.turn_ended_seen
      ? "turn_ended=false"
      : `turn_end=${turnEnd}${stopReason !== null ? ` stop_reason=${stopReason}` : ""}`,
    at: stopEventAt,
  });

  let progressKind: ObservationProgressKind;
  let progressSummary: string;
  if (candidateIsNew || resultsDelivered) {
    progressKind = "substantive";
    const bits: string[] = [];
    if (candidateIsNew) {
      bits.push(
        `已提交候选 ${shortSha(candidate as string)}`
          + (baseline !== null ? `（基线 ${shortSha(baseline)}）` : ""),
      );
    }
    if (resultsDelivered) bits.push(`交付结果完整（source=${resultsSource ?? "unknown"}）`);
    const caveat = turnEnd === "abnormal"
      ? "；本轮异常收尾，成果不计为完成"
      : (blocked ? "；已报告阻塞，成果不计为完成" : "");
    progressSummary = `已取得实质成果：${bits.join("；")}${caveat}`;
  } else {
    progressKind = "none";
    progressSummary = turnEnd === "abnormal"
      ? "尚无实质成果证据（异常收尾的结果不计为成果）"
      : "尚无实质成果证据";
  }

  /* ------------------------------- Health ------------------------------- */
  let healthKind: ObservationHealthKind;
  let healthSummary: string;
  const healthEvidence: ObservationEvidence[] = [];
  if (turnEnded && turnEnd === "abnormal") {
    healthKind = "needs_attention";
    healthSummary = `执行异常结束（stop_reason=${stopReason ?? "unknown"}），需要干预`;
    if (stopEventAt !== null) {
      healthEvidence.push({
        source: "event:attempt.results_written",
        value: `source=${resultsSource ?? "unknown"} stop_reason=${stopReason ?? "unknown"}`,
        at: stopEventAt,
      });
    } else {
      healthEvidence.push({
        source: "field:attemptActivityFacts.stop_reason",
        value: stopReason ?? "unknown",
      });
    }
  } else if (blocked) {
    healthKind = "needs_attention";
    healthSummary = "子代理明确报告阻塞，需要干预";
    healthEvidence.push({
      source: "event:attempt.status_reported",
      value: "status_state=blocked",
      at: statusReportedAt,
    });
  } else if (turnEnded && turnEnd === "indeterminate") {
    healthKind = "unknown";
    healthSummary = "回合已结束但结束原因未采集，无法判定（不冒充正常或异常）";
    healthEvidence.push({
      source: stopEventAt !== null ? "event:attempt.results_written" : "field:attemptActivityFacts.turn_ended_seen",
      value: "turn_ended=true stop_reason=missing",
      at: stopEventAt ?? resultsAt,
    });
  } else if (turnEnded) {
    healthKind = "normal";
    healthSummary = "本轮正常结束，无需干预";
    if (stopEventAt !== null) {
      healthEvidence.push({
        source: "event:attempt.results_written",
        value: `source=${resultsSource ?? "unknown"} stop_reason=${stopReason ?? "completed"}`,
        at: stopEventAt,
      });
    } else if (results.present) {
      healthEvidence.push({
        source: `results:results-${attempt}.md`,
        value: `source=${resultsSource ?? "unknown"}`,
        at: resultsAt,
      });
    } else {
      healthEvidence.push({ source: "field:attemptActivityFacts.turn_ended_seen", value: "true" });
    }
  } else if (started || dispatchedAt !== null) {
    if (silent) {
      healthKind = "waiting";
      healthSummary = "正常等待（长时间无新活动且未观察到异常，无需干预）";
      healthEvidence.push({
        source: "field:attemptActivityFacts.last_activity_at",
        value: "no_recent_activity",
        at: lastActivityAt,
      });
      healthEvidence.push({ source: "field:attemptActivityFacts.turn_ended_seen", value: "false" });
    } else {
      healthKind = "normal";
      healthSummary = "正常执行中，无需干预";
      healthEvidence.push(
        lastActivityAt !== null
          ? {
              source: lastActivityEvent ? `event:${lastActivityEvent}` : "field:attemptActivityFacts.last_activity_at",
              value: "recent_activity",
              at: lastActivityAt,
            }
          : { source: "field:attemptActivityFacts.dispatched_at", value: "dispatched" },
      );
    }
  } else {
    healthKind = "unknown";
    healthSummary = "尚无执行事实，无法判断是否需要干预";
    healthEvidence.push({ source: "attempt.facts", value: "none_collected" });
  }
  if (!healthEvidence.some((e) => e.source && e.value)) {
    healthEvidence.push({ source: "attempt.facts", value: "none_collected" });
  }

  return {
    attempt,
    activity: {
      kind: activityKind,
      label: OBSERVATION_ACTIVITY_LABELS[activityKind],
      summary: activitySummary,
      evidence: activityEvidence,
    },
    progress: {
      kind: progressKind,
      label: OBSERVATION_PROGRESS_LABELS[progressKind],
      summary: progressSummary,
      evidence: progressEvidence,
    },
    health: {
      kind: healthKind,
      label: OBSERVATION_HEALTH_LABELS[healthKind],
      summary: healthSummary,
      evidence: healthEvidence,
    },
  };
}

/* ============================================================================
 * 内部工具（纯字符串/时间处理；不抛错）
 * ========================================================================== */

function normCommit(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}

function textOrNull(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}

function parseTime(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isFinite(t) ? t : null;
  }
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) return null;
  const at = Date.parse(s);
  return Number.isFinite(at) ? at : null;
}

/** 提交号等价比较（容忍短 SHA 前缀与大小写，与 lifecycle/ops 同口径）。 */
function sameCommit(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (x === y) return true;
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
}

function shortSha(s: string): string {
  const v = s.trim();
  return v.length > 12 ? v.slice(0, 12) : v;
}

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one;
}
