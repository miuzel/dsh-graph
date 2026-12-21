/**
 * g-697（v1.6.0-A）：运行时活动观测模型 —— Activity / Progress / Health 三概念分离。
 *
 * 断言面全部走**正式读取入口**（`attemptObservation` / `goalDetail` / `boardPayload` /
 * `formatCareWakeMessage` / `careStatusProjection`），不构造假事实直接调纯函数；纯函数
 * （`deriveAttemptObservation`）只在负向对照里用于说明「改坏派生逻辑会得到什么不同结论」。
 *
 * 覆盖的目标行为格子：
 *  1. 有活动无成果：Activity 有值，Progress 不冒充进展；
 *  2. 长时间无活动（正常构建/测试/网络等待）：Health 是正常等待，不是异常/无进展；
 *  3. 有成果无最近活动（真实提交出候选）：Progress 仍如实呈现该成果；
 *  4. 异常退出 / 明确阻塞：Health 需要干预，Progress 不冒充完成；
 *  5. 三项各带事实来源（来源/时间可回到事件流与字段核对），重复读取同一结论且不写盘；
 *  6. 三项在看板/goalDetail/关照唤醒/巡检投影里实际呈现。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  init,
  createGoal,
  moveGoal,
  setCriteria,
  startAttempt,
  findGoalFile,
  loadGoal,
  saveGoal,
  writeAttemptResults,
  reportStatus,
  freezeAttemptCandidate,
  attemptObservation,
  attemptActivityFacts,
  deriveAttemptObservation,
  goalDetail,
  boardPayload,
  OBSERVATION_ACTIVITY_KINDS,
  OBSERVATION_PROGRESS_KINDS,
  OBSERVATION_HEALTH_KINDS,
} from "../ops.ts";
import {
  formatCareWakeMessage,
  careStatusProjection,
  careEffectiveProjection,
  decideCare,
  newCareGroupState,
} from "../care.ts";

/* ============================================================================
 * 夹具：真实看板 + 真实 git 仓库 + 真实 attempt（与 g693 生命周期夹具同构）
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function realRepo(ws: string, withCandidate: boolean) {
  const repo = join(ws, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "g697-test"]);
  writeFileSync(join(repo, "a.txt"), "l1\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "base"]);
  const base = git(repo, ["rev-parse", "HEAD"]).trim();
  let cand = base;
  if (withCandidate) {
    writeFileSync(join(repo, "a.txt"), "l1\nl2\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "cand"]);
    cand = git(repo, ["rev-parse", "HEAD"]).trim();
  }
  return { repo, base, cand };
}

function setup(prefix: string, opts: { withCandidate?: boolean } = {}) {
  const ws = mkdtempSync(join(tmpdir(), `dsh-graph-${prefix}-`));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: `${prefix} 观测`, actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：三概念分开呈现且带来源 ✅已验"], "human:gui");
  const repo = realRepo(ws, opts.withCandidate !== false);
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  const goalDir = dirname(findGoalFile(root, goal));
  const attFile = join(goalDir, "attempts", attempt, "attempt.md");
  const doc = loadGoal(attFile);
  doc.meta.baseline_commit = repo.base;
  doc.meta.worktree = { path: repo.repo, branch: `${goal}-${attempt}`, head: repo.base };
  saveGoal(attFile, doc);
  return { ws, root, goal, attempt, attFile, repo, base: repo.base, cand: repo.cand };
}

function futureOf(ts: string, ms = 10 * 60_000): string {
  return new Date(Date.parse(ts) + ms).toISOString();
}

function cleanup(s: { ws: string }): void {
  rmSync(s.ws, { recursive: true, force: true });
}

/* ============================================================================
 * 1. 有活动无成果（正式读取入口：attemptObservation / goalDetail / boardPayload）
 * ========================================================================== */

test("g697 判据 2：有活动无成果 ⇒ Activity 有值、Progress 不冒充进展、Health 正常", () => {
  const s = setup("g697-active", { withCandidate: false });
  try {
    reportStatus(s.root, s.goal, s.attempt, "正在运行测试", "agent:exec", "working");
    const obs = attemptObservation(s.root, s.goal, s.attempt);

    assert.equal(obs.activity.kind, "active", "有近期活动与状态汇报 ⇒ 正在执行");
    assert.equal(obs.progress.kind, "none", "只有活动/状态文本不算实质成果");
    assert.equal(obs.health.kind, "normal", "正常执行无需干预");
    assert.ok(obs.activity.summary.includes("正在运行测试"), "Activity 文本反映正在做什么");

    // 各带事实来源：哪条事件/哪个字段/什么时间
    const statusEv = obs.activity.evidence.find((e) => e.source === "field:attempt.md#status_line");
    assert.ok(statusEv, "Activity 证据必须点名 status_line 字段");
    assert.ok(statusEv!.value.includes("正在运行测试"));
    assert.ok(typeof statusEv!.at === "string" && statusEv!.at.length > 0, "必须带事实时间");
    assert.ok(
      obs.activity.evidence.some((e) => e.source.startsWith("event:attempt.")),
      "Activity 证据必须包含事件流来源",
    );
    assert.ok(obs.progress.evidence.length > 0, "Progress 必须有事实证据");
    assert.ok(obs.health.evidence.length > 0, "Health 必须有事实证据");
    // 取值闭集（无综合结论字段）
    assert.ok((OBSERVATION_ACTIVITY_KINDS as readonly string[]).includes(obs.activity.kind));
    assert.ok((OBSERVATION_PROGRESS_KINDS as readonly string[]).includes(obs.progress.kind));
    assert.ok((OBSERVATION_HEALTH_KINDS as readonly string[]).includes(obs.health.kind));
    assert.equal((obs as any).combined, undefined, "不得把三者合成一个综合结论字段");
    assert.equal((obs as any).status, undefined, "不得输出统一状态字段");

    // 正式读取面 ①：goalDetail（attempt 状态读取）
    const detail = goalDetail(s.root, s.goal);
    const att = detail.attempts.find((a: any) => a.id === s.attempt);
    assert.ok(att?.observation, "goalDetail.attempts 必须带 observation");
    assert.equal(att.observation.activity.kind, "active");
    assert.equal(att.observation.progress.kind, "none");
    assert.equal(att.observation.health.kind, "normal");
    assert.ok(att.observation.activity.evidence.length > 0, "goalDetail 读到的事实来源不丢");

    // 正式读取面 ②：看板投影
    const board = boardPayload(s.root);
    const all = [
      ...(board.versions ?? []).flatMap((v: any) => v.goals ?? []),
      ...(board.standalone ?? []),
      ...(board.backlog ?? []),
    ];
    const goalItem = all.find((g: any) => g.id === s.goal);
    assert.ok(goalItem?.observation, "boardPayload 的目标项必须带 observation");
    assert.equal(goalItem.observation.activity.kind, "active");
    assert.equal(goalItem.observation.progress.kind, "none");
    assert.equal(goalItem.observation.health.kind, "normal");
  } finally {
    cleanup(s);
  }
});

/* ============================================================================
 * 2. 长时间无最近活动（正常构建/测试/网络等待）
 * ========================================================================== */

test("g697 判据 3：长时间无活动 ⇒ Health=正常等待（不是异常/无进展），Activity 可显示等待中", () => {
  const s = setup("g697-wait", { withCandidate: false });
  try {
    reportStatus(s.root, s.goal, s.attempt, "正在运行测试", "agent:exec", "working");
    const last = attemptActivityFacts(s.root, s.goal, s.attempt).last_activity_at;
    assert.ok(last, "前置：必须有最近活动时间");
    const later = futureOf(last!, 10 * 60_000);
    const obs = attemptObservation(s.root, s.goal, s.attempt, { now: later });

    assert.equal(obs.activity.kind, "waiting", "静默只让 Activity 显示等待中");
    assert.equal(obs.activity.label, "等待中");
    assert.equal(obs.progress.kind, "none", "没有成果事实就不冒充进展");
    assert.equal(obs.health.kind, "waiting", "Health=正常等待（不是 needs_attention）");
    assert.ok(obs.health.label.includes("无需干预"), "正常等待必须明示无需干预");
    assert.ok(obs.health.summary.includes("正常等待"));
    assert.notEqual(obs.health.kind, "needs_attention", "长时间无活动不得判成需要干预");

    // 同一事实 + 同一观测时刻重复读取 ⇒ 同一结论
    const again = attemptObservation(s.root, s.goal, s.attempt, { now: later });
    assert.deepEqual(again, obs, "同一事实重复读取必须给出同一结论");
  } finally {
    cleanup(s);
  }
});

/* ============================================================================
 * 3. 收获实质成果（真实提交出候选）但无最近活动
 * ========================================================================== */

test("g697 判据 4：真实提交出候选（即使已无最近活动）⇒ Progress 仍如实呈现该成果", () => {
  const s = setup("g697-progress", { withCandidate: true });
  try {
    // 真实路径：执行树 HEAD 已有真实提交，走正式固化入口把候选写到 attempt 记录。
    const frozen = freezeAttemptCandidate(s.root, s.goal, s.attempt, { actor: "system:test" });
    assert.equal(frozen.commit, s.cand, "前置：真实候选已固化");
    assert.match(s.cand, /^[0-9a-f]{40}$/);

    const last = attemptActivityFacts(s.root, s.goal, s.attempt).last_activity_at;
    const later = futureOf(last!, 30 * 60_000);
    const obs = attemptObservation(s.root, s.goal, s.attempt, { now: later });

    assert.equal(obs.activity.kind, "waiting", "没有最近活动 ⇒ 活动等待中（不冒充异常）");
    assert.equal(obs.progress.kind, "substantive", "真实候选提交是实质成果，即使没有最近活动");
    assert.ok(obs.progress.summary.includes(s.cand.slice(0, 12)), "Progress 文本带上真实候选");
    assert.ok(
      obs.progress.evidence.some((e) => e.source === "field:attempt.md#candidate_commit" && e.value.includes(s.cand)),
      "Progress 证据必须指向 candidate_commit 字段与真实提交",
    );
    assert.ok(
      obs.progress.evidence.some((e) => e.source === "field:attempt.md#baseline_commit" && e.value === s.base),
      "Progress 证据必须带上基线字段",
    );
    assert.equal(obs.health.kind, "waiting", "未收尾且无异常 ⇒ 正常等待");
    assert.ok(!obs.progress.summary.includes("不计为完成"), "未收尾时不得把候选说成完成");

    // 正式读取面同样呈现成果（不是只在内部函数里）
    const detail = goalDetail(s.root, s.goal);
    const att = detail.attempts.find((a: any) => a.id === s.attempt);
    assert.equal(att?.observation?.progress.kind, "substantive");
    assert.ok(
      att?.observation?.progress?.evidence?.some((e: any) => e.value.includes(s.cand)),
      "goalDetail 读取面必须带候选证据",
    );
  } finally {
    cleanup(s);
  }
});

test("g697 判据 4/1：正常收尾且结果完整（无最近活动）⇒ Activity 本轮结束、Progress 有成果、Health 正常", () => {
  const s = setup("g697-done", { withCandidate: true });
  try {
    const res = writeAttemptResults(s.root, {
      goal: s.goal,
      attempt: s.attempt,
      source: "subagent/end",
      childId: "c1",
      stopReason: "completed",
      text: "## 结果\n\n已完成改动并跑过 focused 测试。\n\n## 验证与未验证\n\n已运行 focused。\n\n## 风险与裁决\n\n无。",
    });
    assert.equal(res.written, true, "前置：真实结果已落盘");

    const obs = attemptObservation(s.root, s.goal, s.attempt, { now: futureOf(new Date().toISOString(), 60 * 60_000) });
    assert.equal(obs.activity.kind, "ended");
    assert.equal(obs.progress.kind, "substantive", "候选提交 + 完整交付结果都是实质成果");
    assert.equal(obs.health.kind, "normal", "正常结束无需干预");
    assert.ok(obs.activity.evidence.some((e) => e.source === "event:attempt.results_written"), "结束证据来自事件流");
  } finally {
    cleanup(s);
  }
});

/* ============================================================================
 * 4. 异常退出 / 明确阻塞
 * ========================================================================== */

test("g697 判据 5：异常退出 ⇒ Health 需要干预，Progress 不冒充完成", () => {
  const s = setup("g697-abnormal", { withCandidate: false });
  try {
    // 真实异常收尾（宿主闭集）：部分输出仍然落盘，但它是证据不是完成。
    const res = writeAttemptResults(s.root, {
      goal: s.goal,
      attempt: s.attempt,
      source: "subagent/end",
      childId: "c1",
      stopReason: "error",
      text: "## 结果\n\n改到一半被中断。\n\n## 验证与未验证\n\n未跑完。\n\n## 风险与裁决\n\n需要重跑。",
    });
    assert.equal(res.written, true, "前置：异常的部分输出落盘");

    const obs = attemptObservation(s.root, s.goal, s.attempt);
    assert.equal(obs.health.kind, "needs_attention", "异常退出 ⇒ 需要干预");
    assert.ok(obs.health.summary.includes("error"), "Health 归因带 stop_reason");
    assert.ok(
      obs.health.evidence.some((e) => e.source === "event:attempt.results_written" && e.value.includes("stop_reason=error")),
      "Health 证据指向 results_written 事件的 stop_reason",
    );
    assert.equal(obs.progress.kind, "none", "异常收尾的部分输出不得冒充实质成果/完成");
    assert.equal(obs.activity.kind, "ended");

    const detail = goalDetail(s.root, s.goal);
    const att = detail.attempts.find((a: any) => a.id === s.attempt);
    assert.equal(att?.observation?.health?.kind, "needs_attention");
    assert.equal(att?.observation?.progress?.kind, "none");
  } finally {
    cleanup(s);
  }
});

test("g697 判据 3/5：明确阻塞 ⇒ Health 需要干预；解除阻塞后回到正常", () => {
  const s = setup("g697-blocked", { withCandidate: false });
  try {
    reportStatus(s.root, s.goal, s.attempt, "等负责人确认口径", "agent:exec", "blocked");
    let obs = attemptObservation(s.root, s.goal, s.attempt);
    assert.equal(obs.health.kind, "needs_attention", "结构化阻塞 ⇒ 需要干预");
    assert.ok(
      obs.health.evidence.some((e) => e.source === "event:attempt.status_reported" && e.value === "status_state=blocked"),
      "Health 证据指向结构化阻塞事件",
    );
    assert.equal(obs.progress.kind, "none", "阻塞不等于取得成果");

    reportStatus(s.root, s.goal, s.attempt, "继续实现", "agent:exec", "working");
    obs = attemptObservation(s.root, s.goal, s.attempt);
    assert.equal(obs.health.kind, "normal", "后续 working 汇报解除阻塞 ⇒ 正常");
    assert.equal(obs.activity.kind, "active");
  } finally {
    cleanup(s);
  }
});

test("g697 结束原因不可判定 ⇒ Health=unknown（不冒充正常或异常），Progress 不冒充完成", () => {
  const s = setup("g697-indet", { withCandidate: false });
  try {
    // 真实路径：subagent/end 到达但没有 stopReason（宿主未提供）。
    const res = writeAttemptResults(s.root, {
      goal: s.goal,
      attempt: s.attempt,
      source: "subagent/end",
      childId: "c1",
      stopReason: null,
      text: "## 结果\n\n部分输出。\n\n## 验证与未验证\n\n未跑。\n\n## 风险与裁决\n\n未知。",
    });
    assert.equal(res.written, true);
    const obs = attemptObservation(s.root, s.goal, s.attempt);
    assert.equal(obs.activity.kind, "ended");
    assert.equal(obs.health.kind, "unknown", "结束原因缺失 ⇒ 无法判断（不放行也不冒充异常）");
    assert.notEqual(obs.health.kind, "needs_attention", "对照：不得把 unknown 判成需要干预");
    assert.equal(obs.progress.kind, "none", "结束原因不可判定 ⇒ 结果不冒充完成");
  } finally {
    cleanup(s);
  }
});

/* ============================================================================
 * 5. 事实来源可回到事件流；读取不新增落盘状态
 * ========================================================================== */

test("g697 判据 6：证据来自既有事件/字段且可重算核对；读取不写盘、不新增综合状态字段", () => {
  const s = setup("g697-recompute", { withCandidate: false });
  try {
    reportStatus(s.root, s.goal, s.attempt, "正在构建", "agent:exec", "working");
    const beforeFile = readFileSync(s.attFile, "utf8");
    const beforeMeta = loadGoal(s.attFile).meta;

    const facts = attemptActivityFacts(s.root, s.goal, s.attempt);
    const obs = attemptObservation(s.root, s.goal, s.attempt);
    assert.equal(facts.last_activity_at, obs.activity.evidence.find((e) => e.at)?.at ?? facts.last_activity_at);
    const statusEv = obs.activity.evidence.find((e) => e.source === "field:attempt.md#status_line");
    assert.equal(statusEv?.at, facts.status_reported_at, "证据时间与事件流重算结果一致");

    // 读取不落盘、不新增需要人工同步的综合状态
    const afterFile = readFileSync(s.attFile, "utf8");
    assert.equal(afterFile, beforeFile, "读取观测不得改写 attempt 记录");
    const afterMeta = loadGoal(s.attFile).meta;
    assert.deepEqual(afterMeta, beforeMeta, "读取观测不得写入新的 meta 状态字段");
    for (const forbidden of ["observation", "activity", "progress", "health", "combined_status"]) {
      assert.equal(Object.hasOwn(afterMeta, forbidden), false, `attempt.md 不得新增字段 ${forbidden}`);
    }
  } finally {
    cleanup(s);
  }
});

/* ============================================================================
 * 6. 关照唤醒/巡检信息实际呈现三项（且三值计数契约不变）
 * ========================================================================== */

test("g697 判据 7：关照唤醒正文与巡检投影实际呈现 Activity/Progress/Health（各带来源）", () => {
  const s = setup("g697-care", { withCandidate: false });
  try {
    reportStatus(s.root, s.goal, s.attempt, "正在运行测试", "agent:exec", "working");
    const last = attemptActivityFacts(s.root, s.goal, s.attempt).last_activity_at;
    const later = futureOf(last!, 10 * 60_000);
    const obs = attemptObservation(s.root, s.goal, s.attempt, { now: later });
    assert.equal(obs.health.kind, "waiting");

    const target = {
      goal: s.goal,
      attempt: s.attempt,
      child: "child-a",
      elapsedMs: 400_000,
      lastCareAgoMs: null,
      stagnantRounds: 0,
      maxStagnantRounds: 3,
      humanLocked: false,
      observation: obs,
    };
    const zh = formatCareWakeMessage({ inspectionId: "insp-1", targets: [target], maxStagnantRounds: 3 });
    assert.ok(zh.includes("观测：活动="), "zh 唤醒正文必须呈现 Activity");
    assert.ok(zh.includes("进展="), "zh 唤醒正文必须呈现 Progress");
    assert.ok(zh.includes("健康="), "zh 唤醒正文必须呈现 Health");
    assert.ok(zh.includes("来源：活动 "), "唤醒正文必须带事实来源");
    assert.ok(zh.includes(obs.activity.label) && zh.includes(obs.progress.label) && zh.includes(obs.health.label));
    assert.ok(zh.length < 4000, "唤醒正文保持有界");
    // 三值契约与回传要求未被改动
    assert.ok(zh.includes("outcome=progress|no-progress|unknown"));

    const en = formatCareWakeMessage({ inspectionId: "insp-1", targets: [target], maxStagnantRounds: 3, lang: "en" });
    assert.ok(en.includes("observation: activity="), "en 唤醒正文必须呈现 activity");
    assert.ok(en.includes("progress=") && en.includes("health="), "en 唤醒正文必须呈现 progress/health");
    assert.ok(en.includes("sources: activity "), "en 唤醒正文必须带事实来源");
    assert.ok(en.length < 4000, "en 唤醒正文保持有界");

    // 不提供 observation 的既有调用方正文不出现观测行（零迁移兼容）
    const legacy = formatCareWakeMessage({
      inspectionId: "insp-legacy",
      targets: [{ ...target, observation: undefined }],
      maxStagnantRounds: 3,
    });
    assert.ok(!legacy.includes("观测：活动="), "未提供 observation 时不得凭空出现观测行");

    // 巡检状态投影（careStatusProjection）把观测透出到 task 与 pending inspection
    const now = 1_000_000;
    const careTask = {
      child: "child-a",
      attempt: s.attempt,
      goal: s.goal,
      bindingVersion: 1,
      startedAt: now - 400_000,
      lastProgressAt: null,
      lastProgressFingerprint: null,
      stagnantRounds: 0,
      humanLocked: false,
      lastCareAt: null,
      frozenRemainingMs: null,
    };
    const group = newCareGroupState();
    const decision = decideCare({
      now,
      enabled: true,
      thresholdSeconds: 300,
      recheckSeconds: 300,
      maxStagnantRounds: 3,
      idle: true,
      group,
      tasks: [careTask],
    }, true);
    const inspection = {
      id: "insp-1",
      root: s.root,
      supervisor: "sup-1",
      createdAt: now - 1000,
      expiresAt: now + 299_000,
      status: "open" as const,
      messageId: null,
      deliveredAt: null,
      claimedAt: null,
      revision: 0,
      targets: [{ goal: s.goal, attempt: s.attempt, child: "child-a", bindingVersion: 1, outcome: null }],
      lastError: null,
    };
    const key = `${s.goal}\u0000${s.attempt}`;
    const proj = careStatusProjection({
      now,
      root: s.root,
      supervisor: "sup-1",
      supervisorLive: true,
      supervisorIdle: true,
      configured: careEffectiveProjection(null, null),
      capable: { available: {}, missing: [], minimal: true } as any,
      decision,
      group,
      tasks: [careTask],
      pendingInspections: [inspection as any],
      lastOutcome: null,
      observations: { [key]: obs },
    });
    assert.equal((proj.tasks[0] as any).observation?.activity.kind, "waiting", "巡检任务投影带活动观测");
    assert.equal((proj.tasks[0] as any).observation?.progress.kind, "none");
    assert.equal((proj.tasks[0] as any).observation?.health.kind, "waiting");
    assert.equal((proj.pending_inspections[0].targets[0] as any).observation?.health.kind, "waiting", "在途巡检目标投影带健康观测");
  } finally {
    cleanup(s);
  }
});

/* ============================================================================
 * 7. 负向对照：改坏派生逻辑（活动=成果 / 静默=异常 / 结果=完成）必须与真实结论不同
 * ========================================================================== */

test("g697 负向对照：偷懒实现（活动⇒成果、静默⇒异常、结果⇒完成）与本模型结论不同", () => {
  // 偷懒实现 A：只要 Activity=active/waiting 就认为有实质进展。
  const naiveActivityMeansProgress = (o: any) =>
    o.activity.kind === "active" || o.activity.kind === "waiting" ? "substantive" : "none";
  // 偷懒实现 B：静默 = 异常需要干预。
  const naiveSilenceIsAbnormal = (o: any) =>
    o.activity.kind === "waiting" ? "needs_attention" : o.health.kind;
  // 偷懒实现 C：有结果文件就算成果（不看异常收尾）。
  const naiveResultsMeanProgress = (o: any) =>
    o.progress.evidence.some((e: any) => e.source.startsWith("results:") && e.value.includes("present=true"))
      ? "substantive"
      : o.progress.kind;

  const active = setup("g697-mut-active", { withCandidate: false });
  try {
    reportStatus(active.root, active.goal, active.attempt, "正在运行测试", "agent:exec", "working");
    const o = attemptObservation(active.root, active.goal, active.attempt);
    assert.equal(o.activity.kind, "active");
    assert.equal(o.progress.kind, "none", "有活动无成果：Progress 必须为 none");
    assert.notEqual(o.progress.kind, naiveActivityMeansProgress(o), "不得把活动当成果");
  } finally {
    cleanup(active);
  }

  const waiting = setup("g697-mut-wait", { withCandidate: false });
  try {
    reportStatus(waiting.root, waiting.goal, waiting.attempt, "正在运行测试", "agent:exec", "working");
    const last = attemptActivityFacts(waiting.root, waiting.goal, waiting.attempt).last_activity_at!;
    const o = attemptObservation(waiting.root, waiting.goal, waiting.attempt, { now: futureOf(last) });
    assert.equal(o.activity.kind, "waiting");
    assert.notEqual(o.health.kind, "needs_attention", "静默不得判成异常");
    assert.notEqual(o.health.kind, naiveSilenceIsAbnormal(o), "不得走「静默=异常」的偷懒实现");
  } finally {
    cleanup(waiting);
  }

  const abnormal = setup("g697-mut-abnormal", { withCandidate: false });
  try {
    writeAttemptResults(abnormal.root, {
      goal: abnormal.goal,
      attempt: abnormal.attempt,
      source: "subagent/end",
      childId: "c1",
      stopReason: "aborted",
      text: "## 结果\n\n半成品。\n\n## 验证与未验证\n\n未跑。\n\n## 风险与裁决\n\n需重做。",
    });
    const o = attemptObservation(abnormal.root, abnormal.goal, abnormal.attempt);
    assert.equal(o.health.kind, "needs_attention");
    assert.equal(o.progress.kind, "none", "异常收尾的结果不得冒充成果");
    assert.notEqual(o.progress.kind, naiveResultsMeanProgress(o), "不得走「结果文件=完成」的偷懒实现");
  } finally {
    cleanup(abnormal);
  }
});

test("g697 纯派生函数对脏输入零抛错（缺字段/未知值不猜成乐观结论）", () => {
  const obs = deriveAttemptObservation({
    attempt: "att-001",
    dispatched_at: null,
    started: false,
    last_activity_at: null,
    blocked: false,
    stop_reason: null,
    turn_ended_seen: false,
    status_line: null,
    status_state: null,
    baseline_commit: null,
    candidate_commit: null,
    results: { present: false, placeholder: false, truncated: false, source: null },
    turn_end: "indeterminate",
    turn_ended: false,
    now: 0,
  });
  assert.equal(obs.activity.kind, "none");
  assert.equal(obs.progress.kind, "none");
  assert.equal(obs.health.kind, "unknown");
  assert.ok(obs.activity.evidence.length > 0 && obs.progress.evidence.length > 0 && obs.health.evidence.length > 0);
  // 脏入参（undefined）也不抛错
  assert.doesNotThrow(() => deriveAttemptObservation(undefined as any));
});
