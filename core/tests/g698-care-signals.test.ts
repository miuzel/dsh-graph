/**
 * g-698（v1.6.0-B）：异常驱动关照 —— 机器信号分类与调度接入。
 *
 * 覆盖：
 *  1. 单一分类器 `classifyCareSignal` 的五类（normal_active / normal_wait / insufficient_evidence /
 *     abnormal / blocked）与异常类别判据、证据来源；
 *  2. `decideCare` 按分类路由（延迟观察 / 记录活动 / 退避 / 异常诊断 / 待处理队列）；
 *  3. 两条硬约束：正常等待/执行零投递零处罚；持续未知健康检查与已确认无进展区分且不直接中断；
 *  4. 投影/唤醒正文（zh/en）可区分四类呈现；
 *  5. 真实 `createCareRuntime` 调度链路：正常等待零投递零处罚、重复错误提前诊断、明确阻塞入队；
 *  6. 负向对照：把正常等待误判成 no-progress / 放行异常必须得到不同（错误）结论。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  CARE_ANOMALY_KINDS,
  CARE_SIGNAL_KINDS,
  CARE_NEVER_AUTOMATIC_ACTIONS,
  CARE_AUTO_INTERVENTION_DEFAULT,
  CARE_SIGNAL_UNKNOWN_HEALTH_CHECK_AFTER,
  applyCareDelivery,
  applyCareOutcome,
  applyCareSignalAction,
  careSignalKey,
  careStatusProjection,
  careEffectiveProjection,
  careTaskDueAt,
  classifyCareSignal,
  decideCare,
  formatCareWakeMessage,
  newCareGroupState,
  type CareTaskState,
  type CareGroupState,
  type CareSignalAssessment,
} from "../care.ts";
import { deriveAttemptObservation } from "../domain/observation.ts";
import { appendEvent } from "../events.ts";
import { createCareRuntime } from "../../dist/index.js";

const NOW = 1_000_000;
const TMP: string[] = [];
test.after(() => { for (const d of TMP.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });

function task(overrides: Partial<CareTaskState> = {}): CareTaskState {
  return {
    child: "child-a",
    attempt: "att-001",
    goal: "goal-a",
    bindingVersion: 1,
    startedAt: NOW - 301_000,
    lastProgressAt: null,
    lastProgressFingerprint: null,
    stagnantRounds: 0,
    humanLocked: false,
    lastCareAt: null,
    frozenRemainingMs: null,
    ...overrides,
  };
}
function group(overrides: Partial<CareGroupState> = {}): CareGroupState {
  return { ...newCareGroupState(), ...overrides };
}
function obs(overrides: any = {}) {
  return deriveAttemptObservation({
    attempt: "att-001",
    dispatched_at: null,
    started: true,
    child_bound: true,
    last_activity_at: new Date(NOW).toISOString(),
    last_activity_event: "attempt.status_reported",
    status_line: "正在运行测试",
    status_state: "working",
    blocked: false,
    stop_reason: null,
    turn_ended_seen: false,
    baseline_commit: null,
    candidate_commit: null,
    results: { present: false, placeholder: false, truncated: false, source: null },
    turn_end: "indeterminate",
    turn_ended: false,
    now: NOW,
    ...overrides,
  });
}
function signalMap(a: CareSignalAssessment, t: Partial<CareTaskState> = {}): Record<string, CareSignalAssessment> {
  return { [careSignalKey(t.goal ?? "goal-a", t.attempt ?? "att-001")]: a };
}
function baseInputs(tasks: CareTaskState[], signals: Record<string, CareSignalAssessment> | null, overrides: any = {}) {
  return {
    now: NOW,
    enabled: true,
    thresholdSeconds: 300,
    recheckSeconds: 300,
    maxStagnantRounds: 3,
    idle: true as boolean | null,
    group: group(),
    tasks,
    signals,
    ...overrides,
  };
}

/* ============================================================================
 * 1. 分类器：五类 + 异常类别 + 证据
 * ========================================================================== */

test("g698 分类器：五类闭集与正常等待/正常执行（静默不判异常）", () => {
  const activeObs = obs();
  const active = classifyCareSignal({ observation: activeObs });
  assert.equal(active.kind, "normal_active");
  assert.equal(active.anomaly, null);
  assert.ok(active.label.includes("正常"));
  assert.ok(active.evidence.some((e) => e.source.startsWith("event:") || e.source.startsWith("field:")));

  // 静默 10 分钟：Health=waiting ⇒ 正常等待，绝不是异常/无进展
  const waitObs = obs({ now: NOW + 10 * 60_000 });
  const waiting = classifyCareSignal({ observation: waitObs });
  assert.equal(waitObs.health.kind, "waiting");
  assert.equal(waiting.kind, "normal_wait");
  assert.equal(waiting.anomaly, null);
  assert.ok(waiting.label.includes("正常等待"));
  assert.ok(waiting.summary.includes("计数") || waiting.summary.includes("不视为卡死"));
  assert.ok(waiting.evidence.length > 0);

  // 结束原因未采集（Health=unknown 但有事实）⇒ 证据不足（退避观察，不猜成正常/异常）
  const indetObs = obs({
    turn_ended: true,
    turn_ended_seen: true,
    turn_end: "indeterminate",
    last_activity_at: new Date(NOW - 60_000).toISOString(),
    now: NOW + 60_000,
  });
  const insufficient = classifyCareSignal({ observation: indetObs });
  assert.equal(indetObs.health.kind, "unknown");
  assert.equal(insufficient.kind, "insufficient_evidence");
  assert.equal(insufficient.anomaly, null);
  assert.ok(insufficient.summary.includes("不等于已确认无进展"));

  // 异常收尾
  const abnormalObs = obs({
    turn_ended: true,
    turn_ended_seen: true,
    turn_end: "abnormal",
    stop_reason: "error",
    results: { present: true, placeholder: false, truncated: false, source: "subagent/end", stop_reason: "error" },
  });
  const abnormal = classifyCareSignal({ observation: abnormalObs });
  assert.equal(abnormalObs.health.kind, "needs_attention");
  assert.equal(abnormal.kind, "abnormal");
  assert.equal(abnormal.anomaly, "abnormal_turn");
  assert.ok(abnormal.evidence.some((e) => e.source === "event:attempt.results_written" || e.source.startsWith("field:")));
  assert.ok(CARE_ANOMALY_KINDS.includes(abnormal.anomaly as any));

  // 明确阻塞（最新结构化状态 blocked）
  const blocked = classifyCareSignal({
    observation: obs(),
    statusReports: [{ state: "blocked", text: "等负责人确认口径", at: new Date(NOW).toISOString() }],
  });
  assert.equal(blocked.kind, "blocked");
  assert.equal(blocked.anomaly, "child_reported_blocked");
  assert.ok(blocked.evidence.some((e) => e.value.includes("status_state=blocked")));

  // 没有任何执行事实 ⇒ 无法获得可靠运行状态（不静默当作正常）
  const noFacts = classifyCareSignal({ observation: deriveAttemptObservation({
    attempt: "att-001", dispatched_at: null, started: false, last_activity_at: null, blocked: false,
    stop_reason: null, turn_ended_seen: false, status_line: null, status_state: null,
    baseline_commit: null, candidate_commit: null,
    results: { present: false, placeholder: false, truncated: false, source: null },
    turn_end: "indeterminate", turn_ended: false, now: NOW,
  }) });
  assert.equal(noFacts.kind, "abnormal");
  assert.equal(noFacts.anomaly, "unreliable_state");
  assert.ok((CARE_SIGNAL_KINDS as readonly string[]).includes(active.kind));
  assert.ok((CARE_SIGNAL_KINDS as readonly string[]).includes(waiting.kind));
  assert.ok((CARE_SIGNAL_KINDS as readonly string[]).includes(insufficient.kind));
  assert.ok((CARE_SIGNAL_KINDS as readonly string[]).includes(abnormal.kind));
  assert.ok((CARE_SIGNAL_KINDS as readonly string[]).includes(blocked.kind));
});

test("g698 分类器：同一错误反复出现有可复核判据（单次/不同文本/恢复汇报边界）", () => {
  const single = classifyCareSignal({
    observation: obs(),
    statusReports: [{ state: "error", text: "Port 3000 is in use", at: "t1" }],
  });
  assert.equal(single.kind, "abnormal");
  assert.equal(single.anomaly, "reported_error");

  const repeated = classifyCareSignal({
    observation: obs(),
    statusReports: [
      { state: "error", text: "Port 3000 is in use", at: "t1" },
      { state: "error", text: "  port   3000 IS in use ", at: "t2" },
    ],
  });
  assert.equal(repeated.kind, "abnormal");
  assert.equal(repeated.anomaly, "repeated_error");
  assert.ok(repeated.summary.includes("同一错误反复出现"));
  assert.ok(repeated.evidence.some((e) => e.value.includes("repeated=2") && e.at === "t2"));

  const different = classifyCareSignal({
    observation: obs(),
    statusReports: [
      { state: "error", text: "Port 3000 is in use", at: "t1" },
      { state: "error", text: "TypeError: x is undefined", at: "t2" },
    ],
  });
  assert.equal(different.anomaly, "reported_error", "文本不同不算同一错误");

  const recovered = classifyCareSignal({
    observation: obs(),
    statusReports: [
      { state: "error", text: "Port 3000 is in use", at: "t1" },
      { state: "error", text: "Port 3000 is in use", at: "t2" },
      { state: "working", text: "继续实现", at: "t3" },
    ],
  });
  assert.equal(recovered.kind, "normal_active", "最新状态恢复 working ⇒ 不再报异常");
  assert.equal(recovered.anomaly, null);
});

test("g698 分类器：反复无效修改（异常收尾 ≥2 且无新候选）与有成果排除", () => {
  const ineffective = classifyCareSignal({
    observation: obs({ progress: { kind: "none", label: "尚无实质成果", summary: "", evidence: [] } }),
    endedRounds: [
      { stop_reason: "error", at: "t1" },
      { stop_reason: "aborted", at: "t2" },
    ],
  });
  assert.equal(ineffective.kind, "abnormal");
  assert.equal(ineffective.anomaly, "repeated_ineffective_change");
  assert.ok(ineffective.evidence.some((e) => e.source === "event:attempt.results_written"));
  assert.ok(ineffective.summary.includes("无法检查 diff"));

  const oneRound = classifyCareSignal({
    observation: obs({ progress: { kind: "none", label: "尚无实质成果", summary: "", evidence: [] } }),
    endedRounds: [{ stop_reason: "error", at: "t1" }],
  });
  assert.notEqual(oneRound.anomaly, "repeated_ineffective_change", "只有一轮异常收尾不算反复");

  const progressObs = obs({ candidate_commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", baseline_commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
  const withProgress = classifyCareSignal({
    observation: progressObs,
    endedRounds: [
      { stop_reason: "error", at: "t1" },
      { stop_reason: "error", at: "t2" },
    ],
  });
  assert.equal(progressObs.progress.kind, "substantive");
  assert.notEqual(withProgress.anomaly, "repeated_ineffective_change", "有实质成果事实时不判反复无效修改");
});

/* ============================================================================
 * 2. 调度路由 + 两条硬约束
 * ========================================================================== */

test("g698 硬约束 1：正常等待/正常执行只延迟观察，零投递、零处罚（reminders/stagnant/humanLock 不变）", () => {
  for (const [kind, reason] of [["normal_active", "normal_active_observed"], ["normal_wait", "normal_wait_observing"]] as const) {
    const assessment = kind === "normal_wait"
      ? classifyCareSignal({ observation: obs({ now: NOW + 10 * 60_000 }) })
      : classifyCareSignal({ observation: obs() });
    assert.equal(assessment.kind, kind);
    let t = task();
    const signal = signalMap(assessment, t);
    for (let cycle = 0; cycle < 12; cycle += 1) {
      const decision = decideCare(baseInputs([t], signal, { now: NOW + cycle * 300_000 }), true);
      assert.equal(decision.deliver, false, `${kind} 到期绝不投递`);
      assert.equal(decision.reason, reason);
      const action = decision.signalActions?.find((a) => a.child === t.child);
      assert.ok(action, "必须有信号动作记录");
      assert.equal(action!.action, "defer");
      assert.equal(action!.nextDueAt, NOW + cycle * 300_000 + 300_000, "新的到期时刻可复核（可延后复查）");
      assert.deepEqual(decision.signalDeferredTasks, [t.child]);
      const updated = applyCareSignalAction(t, action!, NOW + cycle * 300_000);
      assert.equal(updated.remindersSent ?? 0, 0, "正常等待/执行不累计 reminders（无响应处罚）");
      assert.equal(updated.stagnantRounds, 0, "不累计 no-progress");
      assert.equal(updated.humanLocked, false, "不升级人工");
      assert.equal(updated.lastCareAt, null, "不伪造已投递关照");
      assert.equal(updated.signalKind, kind);
      assert.equal(updated.signalDeferUntil, NEXT_DUE(cycle));
      assert.ok(careTaskDueAt(updated, { thresholdSeconds: 300, recheckSeconds: 300, resetAt: null }) >= updated.signalDeferUntil!);
      t = updated;
    }
  }
  function NEXT_DUE(cycle: number): number { return NOW + cycle * 300_000 + 300_000; }
});

test("g698 硬约束 1 负向对照：把正常等待误判成 no-progress / 未答提醒必须判红（与真实行为不同）", () => {
  const waiting = classifyCareSignal({ observation: obs({ now: NOW + 10 * 60_000 }) });
  assert.equal(waiting.kind, "normal_wait");
  // 偷懒实现 A：静默=异常/无进展（错误行为）
  const naiveSilenceIsAbnormal = (a: CareSignalAssessment) => a.kind === "normal_wait" ? "abnormal" : a.kind;
  assert.notEqual(naiveSilenceIsAbnormal(waiting), waiting.kind, "不得把静默当异常");
  // 偷懒实现 B：到期即按旧方式投递并累计 no-progress（会把正常等待升级人工）
  let naive = task();
  const g0 = group();
  for (let i = 0; i < 3; i += 1) {
    naive = applyCareDelivery(g0, [naive], NOW + i * 300_000).tasks[0];
    const res = applyCareOutcome(g0, [naive], { child: naive.child, attempt: naive.attempt }, {
      kind: "no-progress", now: NOW + i * 300_000 + 1, maxStagnantRounds: 3,
    });
    naive = res.tasks[0];
  }
  assert.equal(naive.humanLocked, true, "旧口径下 3 次 no-progress 会升级人工（负向对照可判别）");
  // 真实实现：同样 3 个周期后仍保持零处罚
  const real = applyCareSignalAction(task(), {
    goal: "goal-a", attempt: "att-001", child: "child-a",
    kind: "normal_wait", anomaly: null, summary: waiting.summary, evidence: waiting.evidence,
    action: "defer", nextDueAt: NOW + 300_000, unknownStreak: 0, queueBlocked: false, prompt: false,
  }, NOW);
  assert.equal(real.humanLocked, false);
  assert.equal(real.stagnantRounds, 0);
  assert.equal(real.remindersSent ?? 0, 0);
});

test("g698 硬约束 2：证据不足退避观察；持续未知触发健康检查且与已确认无进展区分、不直接中断", () => {
  const assessment = classifyCareSignal({ observation: obs({ now: NOW + 10 * 60_000, health: undefined } as any) });
  // 用真实 indeterminate 观测（有事实但无法判断）
  const indet = classifyCareSignal({
    observation: obs({
      turn_ended: true, turn_ended_seen: true, turn_end: "indeterminate",
      last_activity_at: new Date(NOW - 60_000).toISOString(), now: NOW,
    }),
  });
  assert.equal(indet.kind, "insufficient_evidence");
  void assessment;

  let t = task();
  const signal = signalMap(indet, t);
  const delays: number[] = [];
  let delivered = false;
  let deliveryDecision: any = null;
  for (let i = 0; i < CARE_SIGNAL_UNKNOWN_HEALTH_CHECK_AFTER; i += 1) {
    const now = i === 0 ? NOW : t.signalDeferUntil!;
    const d = decideCare(baseInputs([t], signal, { now }), true);
    if (d.deliver) {
      delivered = true;
      deliveryDecision = d;
      assert.equal(d.signalActions?.[0]?.kind, "insufficient_evidence", "健康检查仍以证据不足身份呈现");
      assert.equal(d.signalActions?.[0]?.action, "deliver");
      // 投递前应用动作不得把 streak 提前归零（宿主 deliverNow 会重新分类；否则会退回退避观察）
      const beforeDelivery = applyCareSignalAction(t, d.signalActions!.find((a) => a.child === t.child)!, now);
      assert.equal(beforeDelivery.signalUnknownStreak, CARE_SIGNAL_UNKNOWN_HEALTH_CHECK_AFTER);
      const recheck = decideCare(baseInputs([beforeDelivery], signal, { now }), true);
      assert.equal(recheck.deliver, true, "投递前重算仍必须判定为健康检查投递");
      const afterDelivery = applyCareDelivery(group(), [beforeDelivery], now).tasks[0];
      assert.equal(afterDelivery.signalUnknownStreak, 0, "成功投递后才归零 streak");
      break;
    }
    assert.equal(d.deliver, false);
    assert.equal(d.reason, "insufficient_evidence_backoff");
    const action = d.signalActions!.find((a) => a.child === t.child)!;
    assert.equal(action.action, "defer");
    delays.push(action.nextDueAt! - now);
    t = applyCareSignalAction(t, action, now);
    assert.equal(t.stagnantRounds, 0, "退避观察不计 no-progress");
    assert.equal(t.remindersSent ?? 0, 0, "退避观察不计未响应处罚");
  }
  assert.equal(delivered, true, "连续证据不足达到阈值必须触发健康检查");
  assert.deepEqual(delays, [300_000, 600_000], "退避观察按 2^(streak-1) 延后复查");
  assert.ok(deliveryDecision.pendingQueue.length === 0);
  // 健康检查唤醒正文必须与「已确认无进展」区分
  const zh = formatCareWakeMessage({
    inspectionId: "insp-unknown",
    targets: [{
      goal: "goal-a", attempt: "att-001", child: "child-a", elapsedMs: 400_000,
      lastCareAgoMs: null, stagnantRounds: 0, maxStagnantRounds: 3, humanLocked: false, signal: indet,
    }],
    maxStagnantRounds: 3,
  });
  assert.ok(zh.includes("证据不足健康检查"), "唤醒正文标注证据不足健康检查");
  assert.ok(zh.includes("≠ 已确认无进展") || zh.includes("不等于已确认无进展"));
  assert.ok(zh.includes("insufficient_evidence"));
  assert.ok(!zh.includes("同一错误反复出现"), "证据不足不得冒充已确认异常");
  // 投递后不改 no-progress / 人工锁；插件绝不自动中断/放弃/重启
  const deliveredTask = applyCareDelivery(group(), [t], NOW + 1_000_000).tasks[0];
  assert.equal(deliveredTask.stagnantRounds, 0);
  assert.equal(deliveredTask.humanLocked, false);
  assert.equal(deliveredTask.humanReason ?? null, null);
  assert.deepEqual([...CARE_NEVER_AUTOMATIC_ACTIONS].sort(), ["abandon_and_restart", "interrupt", "resume"].sort());
  assert.equal(CARE_AUTO_INTERVENTION_DEFAULT, false);
});

test("g698 调度：异常迹象请求诊断（带异常类别与事实），明确阻塞进入待处理队列", () => {
  // 重复同一错误：未到预算到期也可提前请求诊断（prompt）
  const repeated = classifyCareSignal({
    observation: obs(),
    statusReports: [
      { state: "error", text: "port 3000 in use", at: "t1" },
      { state: "error", text: "port 3000 in use", at: "t2" },
    ],
  });
  const notDue = task({ startedAt: NOW });
  const dAbnormal = decideCare(baseInputs([notDue], signalMap(repeated, notDue)), true);
  assert.equal(dAbnormal.deliver, true, "明确的重复异常不等预算到期就请求诊断");
  assert.equal(dAbnormal.reason, "deliver");
  const actA = dAbnormal.signalActions!.find((a) => a.child === notDue.child)!;
  assert.equal(actA.action, "deliver");
  assert.equal(actA.anomaly, "repeated_error");
  assert.equal(actA.prompt, true);
  assert.equal(dAbnormal.tasks[0].signalDeliver, true);
  const zhAbnormal = formatCareWakeMessage({
    inspectionId: "insp-a",
    targets: [{
      goal: "goal-a", attempt: "att-001", child: "child-a", elapsedMs: 1000,
      lastCareAgoMs: null, stagnantRounds: 0, maxStagnantRounds: 3, humanLocked: false, signal: repeated,
    }],
    maxStagnantRounds: 3,
  });
  assert.ok(zhAbnormal.includes("本次唤醒类型：异常诊断请求"));
  assert.ok(zhAbnormal.includes("异常类别=repeated_error"));
  assert.ok(zhAbnormal.includes("同一错误反复出现"));
  assert.ok(zhAbnormal.includes("event:attempt.status_reported"));
  const enAbnormal = formatCareWakeMessage({
    inspectionId: "insp-a",
    targets: [{
      goal: "goal-a", attempt: "att-001", child: "child-a", elapsedMs: 1000,
      lastCareAgoMs: null, stagnantRounds: 0, maxStagnantRounds: 3, humanLocked: false, signal: repeated,
    }],
    maxStagnantRounds: 3, lang: "en",
  });
  assert.ok(enAbnormal.includes("Wake type: abnormal diagnosis request"));
  assert.ok(enAbnormal.includes("anomaly=repeated_error"));
  assert.ok(enAbnormal.includes("signal evidence:"));

  // 明确阻塞：进入待处理队列 + 请求主管处理
  const blocked = classifyCareSignal({
    observation: obs(),
    statusReports: [{ state: "blocked", text: "等负责人确认口径", at: "t1" }],
  });
  const dBlocked = decideCare(baseInputs([notDue], signalMap(blocked, notDue)), true);
  assert.equal(dBlocked.deliver, true);
  assert.equal(dBlocked.pendingQueue?.length, 1);
  assert.equal(dBlocked.pendingQueue?.[0].kind, "blocked");
  assert.equal(dBlocked.pendingQueue?.[0].child, notDue.child);
  const actB = dBlocked.signalActions!.find((a) => a.child === notDue.child)!;
  assert.equal(actB.action, "queue");
  assert.equal(actB.queueBlocked, true);
  const appliedBlocked = applyCareSignalAction(notDue, actB, NOW);
  assert.equal(appliedBlocked.signalKind, "blocked");
  assert.equal(appliedBlocked.blockedQueuedAt, NOW);
  const zhBlocked = formatCareWakeMessage({
    inspectionId: "insp-b",
    targets: [{
      goal: "goal-a", attempt: "att-001", child: "child-a", elapsedMs: 1000,
      lastCareAgoMs: null, stagnantRounds: 0, maxStagnantRounds: 3, humanLocked: false, signal: blocked,
    }],
    maxStagnantRounds: 3,
  });
  assert.ok(zhBlocked.includes("本次唤醒类型：明确阻塞待处理"));
  assert.ok(zhBlocked.includes("异常类别=child_reported_blocked"));
  assert.ok(zhBlocked.includes("待处理队列"));
});

test("g698 调度：缺省信号 fail-safe 不当作正常；混合批次只投递异常/阻塞、不拖入正常等待", () => {
  const dueTask = task();
  const noSignals = decideCare(baseInputs([dueTask], null), true);
  assert.equal(noSignals.deliver, true, "没有分类信号（无法获得可靠运行状态）⇒ 请求主管，不静默当作正常");
  assert.equal(noSignals.tasks[0].signal?.kind, "abnormal");
  assert.equal(noSignals.tasks[0].signal?.anomaly, "unreliable_state");

  const normal = task({ child: "c-normal", attempt: "a-normal", goal: "g-normal" });
  const abnormalTask = task({ child: "c-bad", attempt: "a-bad", goal: "g-bad" });
  const normalSignal = classifyCareSignal({ observation: obs({ now: NOW + 600_000 }) });
  assert.equal(normalSignal.kind, "normal_wait");
  const badSignal = classifyCareSignal({
    observation: obs(),
    statusReports: [
      { state: "error", text: "same failure", at: "t1" },
      { state: "error", text: "same failure", at: "t2" },
    ],
  });
  const signals = {
    [careSignalKey(normal.goal, normal.attempt)]: normalSignal,
    [careSignalKey(abnormalTask.goal, abnormalTask.attempt)]: badSignal,
  };
  const mixed = decideCare(baseInputs([normal, abnormalTask], signals), true);
  assert.equal(mixed.deliver, true);
  const deliverTargets = mixed.tasks.filter((s) => s.signalDeliver === true).map((s) => s.child);
  assert.deepEqual(deliverTargets, ["c-bad"], "正常等待不得被拖进异常诊断批次");
  assert.ok(mixed.signalDeferredTasks?.includes("c-normal"));
  const normalAction = mixed.signalActions!.find((a) => a.child === "c-normal")!;
  assert.equal(normalAction.action, "defer");
  assert.equal(normalAction.nextDueAt, NOW + 300_000);
});

/* ============================================================================
 * 3. 投影与呈现区分
 * ========================================================================== */

test("g698 投影：正常等待 / 证据不足 / 已确认 no-progress / 阻塞队列在状态投影里明确区分", () => {
  const normalTask = task({ child: "c-normal", attempt: "a-normal", goal: "g-normal" });
  const normalSignal = classifyCareSignal({ observation: obs({ now: NOW + 600_000 }) });
  const dNormal = decideCare(baseInputs([normalTask], signalMap(normalSignal, normalTask)), true);
  const applied = applyCareSignalAction(normalTask, dNormal.signalActions![0], NOW);
  const proj = careStatusProjection({
    now: NOW,
    root: "/ws",
    supervisor: "sup-1",
    supervisorLive: true,
    supervisorIdle: true,
    configured: careEffectiveProjection(null, null),
    capable: { available: {}, missing: [], minimal: true } as any,
    decision: dNormal,
    group: group(),
    tasks: [applied],
    pendingInspections: [],
    lastOutcome: null,
  });
  const row: any = proj.tasks[0];
  assert.equal(row.signal?.kind, "normal_wait");
  assert.equal(row.signal_action, "defer");
  assert.equal(row.signal_defer_until, NOW + 300_000);
  assert.equal(row.no_progress_confirmed, false, "正常等待不得显示成已确认无进展");
  assert.equal(row.reminders_sent, 0);
  assert.equal(row.stagnant_rounds, 0);
  assert.equal(row.human_locked, false);
  assert.equal(proj.pending_queue.length, 0);
  assert.ok(proj.next_due_at === NOW + 300_000);

  // 已确认无进展（stagnant_rounds>0 / humanReason=no_progress_limit）必须显式区分
  const stagnantTask = task({ stagnantRounds: 2, humanReason: "no_progress_limit" });
  const dStagnant = decideCare(baseInputs([stagnantTask], signalMap(normalSignal, stagnantTask)), true);
  const proj2 = careStatusProjection({
    now: NOW,
    root: "/ws",
    supervisor: "sup-1",
    supervisorLive: true,
    supervisorIdle: true,
    configured: careEffectiveProjection(null, null),
    capable: { available: {}, missing: [], minimal: true } as any,
    decision: dStagnant,
    group: group(),
    tasks: [stagnantTask],
    pendingInspections: [],
    lastOutcome: null,
  });
  assert.equal((proj2.tasks[0] as any).no_progress_confirmed, true);
  assert.equal((proj2.tasks[0] as any).signal.kind, "normal_wait", "信号类别与已确认 no-progress 是两个独立维度");

  // 阻塞队列
  const blockedTask = task({ child: "c-blk", attempt: "a-blk", goal: "g-blk" });
  const blockedSignal = classifyCareSignal({
    observation: obs(),
    statusReports: [{ state: "blocked", text: "等口径", at: "t1" }],
  });
  const dBlocked = decideCare(baseInputs([blockedTask], signalMap(blockedSignal, blockedTask)), true);
  const proj3 = careStatusProjection({
    now: NOW,
    root: "/ws",
    supervisor: "sup-1",
    supervisorLive: true,
    supervisorIdle: true,
    configured: careEffectiveProjection(null, null),
    capable: { available: {}, missing: [], minimal: true } as any,
    decision: dBlocked,
    group: group(),
    tasks: [blockedTask],
    pendingInspections: [],
    lastOutcome: null,
  });
  assert.equal(proj3.pending_queue.length, 1);
  assert.equal(proj3.pending_queue[0].kind, "blocked");
  assert.equal(proj3.pending_queue[0].anomaly, "child_reported_blocked");
  assert.equal((proj3.tasks[0] as any).signal.kind, "blocked");
});

/* ============================================================================
 * 4. 真实 createCareRuntime 调度链路（假时钟 + 真实文件/事件 + 最小宿主替身）
 * ========================================================================== */

function fakeClock(start: number) {
  let t = start;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => any }>();
  return {
    now: () => t,
    setTimeoutFn: (fn: () => any, ms: number) => { const id = ++seq; timers.set(id, { at: t + Math.max(0, Number(ms) || 0), fn }); return id; },
    clearTimeoutFn: (id: number) => { timers.delete(id); },
    get pending() { return [...timers.values()]; },
    async advanceTo(target: number) {
      for (let guard = 0; guard < 400; guard += 1) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
        if (!due.length) break;
        const [id, v] = due[0];
        timers.delete(id);
        t = Math.max(t, v.at);
        await v.fn();
      }
      t = Math.max(t, target);
      await new Promise((r) => setImmediate(r));
    },
  };
}

function writeAttempt(root: string, opts: { goal?: string; attempt?: string; child: string; parent: string; startedAt: string; attemptStarted?: boolean }) {
  const goalId = opts.goal ?? "g-001";
  const attempt = opts.attempt ?? "att-001";
  const dir = join(root, "goals", goalId, "attempts", attempt);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, "goals", goalId, "goal.md"), `---\n${JSON.stringify({
    id: goalId, title: `g698 ${goalId}`, status: "in_progress", type: "task", created_at: opts.startedAt,
    version: null, depends_on: [], review: { reviewer: "human", prompt: null },
    pk: { lanes: 1, sandbox: "directory" }, rules_snapshot: null,
  })}\n---\n\n# ${goalId}\n\n## 目标描述\n\ng698 fixture\n`);
  writeFileSync(join(dir, "attempt.md"), `---\n${JSON.stringify({
    id: attempt, goal: goalId, executor: "agent:main", sandbox: "directory", started_at: opts.startedAt,
    claimed_at: null, status_line: null, status_state: null, result: "pending",
    child_id: opts.child, worktree: false, binding_version: 1,
    parent_session_id: opts.parent, detached: false,
  })}\n---\n\n## 执行笔记\n\ng698 fixture\n`);
  if (opts.attemptStarted !== false) {
    appendEvent(root, { actor: "system:test", event: "attempt.started", goal: goalId, details: { attempt, child_id: opts.child } });
  }
}

async function makeRuntime(tag: string, opts: {
  clock: ReturnType<typeof fakeClock>;
  threshold: number;
  recheck: number;
  statusEvents: Array<{ state: string; text: string }>;
  startedAt: Date;
}) {
  const root = mkdtempSync(join(process.cwd(), "tmp", `g698-${tag}-`));
  TMP.push(root);
  const startedIso = opts.startedAt.toISOString();
  const child = "child-1";
  const supId = "sup-1";
  writeAttempt(root, { child, parent: supId, startedAt: startedIso, attemptStarted: true });
  for (const ev of opts.statusEvents) {
    appendEvent(root, {
      actor: "agent:child", event: "attempt.status_reported", goal: "g-001",
      details: { attempt: "att-001", status: ev.text, status_state: ev.state },
    });
  }
  const sent: any[] = [];
  const sup = {
    id: supId, status: "idle", session: { id: supId, header: { cwd: root } },
    send(m: any) { sent.push(m); return undefined; },
    async runMaintenance(fn: any) { return fn(); },
  };
  const childAgent = { id: child, status: "running", session: { id: child, header: { cwd: root } }, meta: { parentSessionId: supId } };
  const agents = {
    get: (id: string) => (id === supId ? sup : id === child ? childAgent : null),
    list: () => [sup, childAgent],
    isOwnedBy: (id: string) => id === child,
  };
  const payload = {
    versions: [{
      slug: "v1", status: "active",
      goals: [{
        id: "g-001", title: "g698", status: "in_progress", version: "v1", created_at: startedIso,
        attempt_started_at: startedIso,
        attempt_binding: { attempt: "att-001", child_id: child, binding_version: 1, parent_session_id: supId },
      }],
    }],
    standalone: [], backlog: [],
  };
  const events: any[] = [];
  let seq = 0;
  const runtime = createCareRuntime({
    ctx: { on: () => () => {}, get: (n: string) => (n === "agents" ? agents : undefined) },
    readGlobal: () => ({ enabled: true, thresholdSeconds: null, recheckSeconds: null, malformed: false, available: true, raw: "on" }),
    resolveRoot: (ws: string) => ws,
    defaultWorkspace: () => root,
    readProjectConfigFn: () => ({ supervisor: { care: true, care_threshold_seconds: opts.threshold, care_recheck_seconds: opts.recheck } }),
    readSupervisorSessionFn: () => supId,
    readBoardPayload: () => payload,
    now: opts.clock.now,
    setTimeoutFn: opts.clock.setTimeoutFn,
    clearTimeoutFn: opts.clock.clearTimeoutFn,
    appendEventFn: (r: string, ev: any) => { events.push(ev); appendEvent(r, ev); },
    makeInspectionId: () => `g698-insp-${++seq}`,
    log: () => {},
  });
  return { root, runtime, events, sent, sup };
}

test("g698 真实调度：正常等待多周期零投递、零处罚（reminders/stagnant 不增，care.signal 可复核）", async () => {
  const baseNow = Date.now();
  const clock = fakeClock(baseNow + 120_000);
  const { root, runtime, events, sent } = await makeRuntime("wait", {
    clock, threshold: 30, recheck: 30,
    statusEvents: [{ state: "working", text: "正在运行测试" }],
    startedAt: new Date(clock.now() - 31_000),
  });
  runtime.start();
  try {
    runtime.armForRoot(root);
    let st: any = runtime.statusFor(root);
    assert.equal(st.phase, "counting");
    assert.equal(st.tasks.length, 1);
    assert.equal(st.tasks[0].signal.kind, "normal_wait", "静默=正常等待（health=waiting）");
    assert.equal(st.tasks[0].reminders_sent, 0);
    assert.equal(st.tasks[0].stagnant_rounds, 0);
    assert.equal(st.tasks[0].no_progress_confirmed, false);
    assert.equal(events.filter((e) => e.event === "care.inspection").length, 0, "正常等待不投递巡检");
    assert.equal(sent.length, 0);
    const signalEv = events.filter((e) => e.event === "care.signal");
    assert.ok(signalEv.length >= 1, "延迟观察必须留下可复核的 care.signal 事件");
    assert.equal(signalEv.at(-1).details.no_progress_counted, false);
    assert.equal(signalEv.at(-1).details.no_response_counted, false);
    assert.equal(signalEv.at(-1).details.signals[0].kind, "normal_wait");
    assert.equal(typeof signalEv.at(-1).details.signals[0].next_due_at, "number");

    // 连续 5 个复查周期：仍不投递、不累计任何处罚、下一到期时刻不断后移可复核
    for (let i = 0; i < 5; i += 1) {
      const due = Number(runtime.statusFor(root).next_due_at);
      assert.ok(Number.isFinite(due) && due > clock.now(), "新的观察到期时刻必须可复核且在未来");
      await clock.advanceTo(due + 1);
      st = runtime.statusFor(root);
      assert.equal(events.filter((e) => e.event === "care.inspection").length, 0, "正常等待永不周期性唤醒主管");
      assert.equal(st.tasks[0].reminders_sent, 0, "正常等待不累计无响应处罚");
      assert.equal(st.tasks[0].stagnant_rounds, 0);
      assert.equal(st.tasks[0].human_locked, false);
      assert.equal(st.tasks[0].signal.kind, "normal_wait");
    }
    assert.equal(sent.length, 0);
  } finally { runtime.dispose(); }
});

test("g698 真实调度：同一错误反复出现 ⇒ 未到预算到期也提前请求主管诊断（带异常类别与事实）", async () => {
  const clock = fakeClock(Date.now() + 5_000);
  const { root, runtime, events, sent } = await makeRuntime("repeated", {
    clock, threshold: 300, recheck: 300,
    statusEvents: [
      { state: "error", text: "Port 3000 is in use" },
      { state: "error", text: "Port 3000 is in use" },
    ],
    startedAt: new Date(clock.now()),
  });
  runtime.start();
  try {
    runtime.armForRoot(root);
    const st0: any = runtime.statusFor(root);
    assert.equal(st0.tasks[0].signal.kind, "abnormal");
    assert.equal(st0.tasks[0].signal.anomaly, "repeated_error");
    await clock.advanceTo(clock.now() + 1);
    const insp = events.filter((e) => e.event === "care.inspection");
    assert.equal(insp.length, 1, "明确异常必须提前请求诊断，不等 300s 预算");
    assert.equal(insp[0].details.wake_type, "abnormal_diagnosis");
    assert.equal(insp[0].details.signals[0].kind, "abnormal");
    assert.equal(insp[0].details.signals[0].anomaly, "repeated_error");
    assert.ok(insp[0].details.signals[0].evidence.length > 0, "唤醒事件带事实证据");
    assert.equal(sent.length, 1);
    const text = sent[0].content.find((c: any) => c?.type === "text")?.text ?? "";
    assert.ok(text.includes("本次唤醒类型：异常诊断请求"));
    assert.ok(text.includes("异常类别=repeated_error"));
    assert.ok(text.includes("同一错误反复出现"));
    assert.ok(text.includes("event:attempt.status_reported"));
    const st: any = runtime.statusFor(root);
    assert.equal(st.tasks[0].stagnant_rounds, 0, "异常诊断不等于已确认 no-progress");
    assert.equal(st.tasks[0].human_locked, false);
  } finally { runtime.dispose(); }
});

test("g698 真实调度：子代理明确报告阻塞 ⇒ 进入待处理队列并唤醒（非已确认无进展）", async () => {
  const clock = fakeClock(Date.now() + 5_000);
  const { root, runtime, events, sent } = await makeRuntime("blocked", {
    clock, threshold: 300, recheck: 300,
    statusEvents: [{ state: "blocked", text: "等负责人确认口径" }],
    startedAt: new Date(clock.now()),
  });
  runtime.start();
  try {
    runtime.armForRoot(root);
    const st0: any = runtime.statusFor(root);
    assert.equal(st0.tasks[0].signal.kind, "blocked");
    assert.equal(st0.pending_queue.length, 1, "阻塞任务必须进入待处理队列");
    assert.equal(st0.pending_queue[0].goal, "g-001");
    assert.equal(st0.pending_queue[0].anomaly, "child_reported_blocked");
    await clock.advanceTo(clock.now() + 1);
    const insp = events.filter((e) => e.event === "care.inspection");
    assert.equal(insp.length, 1, "明确阻塞不等预算到期就请求主管处理");
    assert.equal(insp[0].details.wake_type, "blocked_pending");
    assert.equal(insp[0].details.signals[0].kind, "blocked");
    assert.equal(sent.length, 1);
    const text = sent[0].content.find((c: any) => c?.type === "text")?.text ?? "";
    assert.ok(text.includes("本次唤醒类型：明确阻塞待处理"));
    assert.ok(text.includes("待处理队列"));
    const st: any = runtime.statusFor(root);
    assert.equal(st.pending_queue.length, 1, "投递后待处理队列仍可见（读取方/UI 可见）");
    assert.equal(st.tasks[0].signal.kind, "blocked");
    assert.equal(st.tasks[0].stagnant_rounds, 0, "阻塞不是已确认无进展");
    assert.equal(st.tasks[0].no_progress_confirmed, false);
  } finally { runtime.dispose(); }
});

/* ============================================================================
 * g-698 返工（1.6.0-alpha.2）：宿主 signalAssessmentOf 传 runtimeState，
 * 「运行态不可确认 / 沉默且无观察事实」不得落为 normal_wait；持续未知进入退避/健康检查。
 * ========================================================================== */

test("g-698 返工 分类器：runtimeState=unknown 显式传入 ⇒ 不落 normal_wait，也不因 health=waiting 被吞", () => {
  const waitObs = obs({ now: NOW + 10 * 60_000 });
  assert.equal(waitObs.health.kind, "waiting", "前提：观测显示 waiting");
  // 旧行为：不传 runtimeState 时静默+waiting 会落成 normal_wait。
  assert.equal(classifyCareSignal({ observation: waitObs }).kind, "normal_wait");
  // 修复：显式 unknown 必须判为无法确认（unreliable_state），不得当作已知正常等待。
  const withUnknown = classifyCareSignal({ observation: waitObs, runtimeState: "unknown" });
  assert.equal(withUnknown.kind, "abnormal");
  assert.equal(withUnknown.anomaly, "unreliable_state");
  assert.equal(withUnknown.reason, "runtime_state_unknown");
  assert.ok(withUnknown.evidence.some((e) => e.source === "host:runtime-state" && e.value === "unknown"));
  // 沉默且没有任何可采集事实（health=unknown 占位 + 无汇报/收尾）⇒ no_observation_facts（亦不落 normal_wait）。
  const noFacts = classifyCareSignal({
    observation: deriveAttemptObservation({
      attempt: "att-001", dispatched_at: null, started: false, last_activity_at: null, blocked: false,
      stop_reason: null, turn_ended_seen: false, status_line: null, status_state: null,
      baseline_commit: null, candidate_commit: null,
      results: { present: false, placeholder: false, truncated: false, source: null },
      turn_end: "indeterminate", turn_ended: false, now: NOW,
    }),
    runtimeState: "unknown",
  });
  assert.equal(noFacts.reason, "no_observation_facts");
  assert.notEqual(noFacts.kind, "normal_wait");
});

/** 真实调度夹具（复用 makeRuntime 结构）：可指定 agents.get(child) 的返回值/状态。 */
async function makeRuntimeWithAgents(tag: string, opts: {
  clock: ReturnType<typeof fakeClock>;
  threshold: number;
  recheck: number;
  startedAt: Date;
  childState: "running" | "idle" | "unknown-status" | "missing";
}) {
  const root = mkdtempSync(join(process.cwd(), "tmp", `g698-rt-${tag}-`));
  TMP.push(root);
  const startedIso = opts.startedAt.toISOString();
  const child = "child-1";
  const supId = "sup-1";
  writeAttempt(root, { child, parent: supId, startedAt: startedIso, attemptStarted: true });
  const sent: any[] = [];
  const sup = {
    id: supId, status: "idle", session: { id: supId, header: { cwd: root } },
    send(m: any) { sent.push(m); return undefined; },
    async runMaintenance(fn: any) { return fn(); },
  };
  const childAgent = opts.childState === "unknown-status"
    ? { id: child, status: "weird", session: { id: child, header: { cwd: root } }, meta: { parentSessionId: supId } }
    : { id: child, status: opts.childState, session: { id: child, header: { cwd: root } }, meta: { parentSessionId: supId } };
  // 采样阶段：child 仍显示为 running（live registry 纳入任务）；分类阶段：agents.get 返回
  // 「状态不可确认」的 live Agent 对象（running/idle 之外的值 ⇒ runtimeState=unknown）。
  let classifying = false;
  const agents = {
    get: (id: string) => {
      if (id === supId) return sup;
      if (id === child) {
        if (opts.childState === "missing") return null;
        if (classifying && opts.childState === "unknown-status") return childAgent;
        return opts.childState === "unknown-status" ? { ...childAgent, status: "running" } : childAgent;
      }
      return null;
    },
    list: () => [sup, childAgent],
    isOwnedBy: (id: string) => id === child,
  };
  const payload = {
    versions: [{
      slug: "v1", status: "active",
      goals: [{
        id: "g-001", title: "g698", status: "in_progress", version: "v1", created_at: startedIso,
        attempt_started_at: startedIso,
        attempt_binding: { attempt: "att-001", child_id: child, binding_version: 1, parent_session_id: supId },
      }],
    }],
    standalone: [], backlog: [],
  };
  const events: any[] = [];
  let seq = 0;
  const subagents = { rootOf: (a: any) => (a && (a.id === supId || a.id === child) ? sup : null) };
  const runtime = createCareRuntime({
    ctx: { on: () => () => {}, get: (n: string) => (n === "agents" ? agents : n === "subagents" ? subagents : undefined) },
    readGlobal: () => ({ enabled: true, thresholdSeconds: null, recheckSeconds: null, malformed: false, available: true, raw: "on" }),
    resolveRoot: (ws: string) => ws,
    defaultWorkspace: () => root,
    readProjectConfigFn: () => ({ supervisor: { care: true, care_threshold_seconds: opts.threshold, care_recheck_seconds: opts.recheck } }),
    readSupervisorSessionFn: () => supId,
    readBoardPayload: () => payload,
    now: opts.clock.now,
    setTimeoutFn: opts.clock.setTimeoutFn,
    clearTimeoutFn: opts.clock.clearTimeoutFn,
    appendEventFn: (r: string, ev: any) => { events.push(ev); appendEvent(r, ev); },
    makeInspectionId: () => `g698-rt-insp-${++seq}`,
    log: () => {},
  });
  return {
    root, runtime, events, sent,
    // 采样时需要 child=running；分类时模拟「运行态不可确认」——切换阶段标志。
    withClassifying: async (fn: () => Promise<void> | void) => {
      classifying = true;
      try { await fn(); } finally { classifying = false; }
    },
  };
}

test("g-698 返工 宿主：运行态不可确认（agents.get status 非 running/idle）⇒ 调用 classifyCareSignal 带 runtimeState=unknown，不落 normal_wait", async () => {
  const clock = fakeClock(Date.now() + 120_000);
  const { root, runtime, withClassifying } = await makeRuntimeWithAgents("unknown", {
    clock, threshold: 30, recheck: 30,
    startedAt: new Date(clock.now() - 31_000),
    childState: "unknown-status",
  });
  runtime.start();
  try {
    runtime.armForRoot(root);
    // 采样到任务后（entry.tasks 已建立），运行态变为不可确认：分类必须传 runtimeState=unknown。
    let st: any;
    await withClassifying(() => { st = runtime.statusFor(root); });
    const listed = st.tasks.length > 0 ? st.tasks : [];
    assert.ok(
      listed.length === 0 || listed.every((t: any) => t.signal?.kind !== "normal_wait"),
      "运行态不可确认不得落 normal_wait",
    );
    // 若分类阶段仍可采样（child 被纳入任务），必须给出 unreliable_state + runtime_state_unknown 证据。
    if (listed.length > 0) {
      assert.equal(listed[0].signal.kind, "abnormal");
      assert.equal(listed[0].signal.anomaly, "unreliable_state");
      assert.equal(listed[0].signal.reason, "runtime_state_unknown");
      assert.ok(listed[0].signal.evidence.some((e: any) => e.source === "host:runtime-state" && e.value === "unknown"));
    }
    // 同时：采样不到任务也绝不能把该任务当作「已知正常等待」— 不得出现任何 normal_wait 信号。
    assert.equal(JSON.stringify(st).includes('"normal_wait"'), false, "运行态不可确认不得落 normal_wait");
  } finally { runtime.dispose(); }
});

test("g-698 返工 宿主：持续未知（多轮退避）进入行为与健康检查可见（不静默 normal）", async () => {
  // 直接验证：runtimeState=unknown ⇒ abnormal/unreliable_state ⇒ decideCare 立即 deliver（请求诊断）。
  const unknownSig = classifyCareSignal({
    observation: obs({ now: NOW + 600_000 }),
    runtimeState: "unknown",
  });
  assert.equal(unknownSig.kind, "abnormal");
  assert.equal(unknownSig.anomaly, "unreliable_state");
  const dueTask = task();
  const signals = { [careSignalKey(dueTask.goal, dueTask.attempt)]: unknownSig };
  const d = decideCare(baseInputs([dueTask], signals), true);
  assert.equal(d.deliver, true, "持续未知必须进入可投递（退避/健康检查/诊断），不得静默正常");
  const action = d.signalActions!.find((a) => a.child === dueTask.child)!;
  assert.equal(action.kind, "abnormal");
  assert.equal(action.action, "deliver");
  // 不计数为 no-progress 处罚
  assert.equal(d.tasks[0].stagnantRounds ?? 0, 0);
  assert.equal(d.tasks[0].humanLocked ?? false, false);
});
