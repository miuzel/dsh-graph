/**
 * g-699（v1.6.0-C）：主管增量视图（按游标只读投影事件流 + 看板）。
 *
 * 断言面走正式入口 `goalDelta(root, {cursor?, rebase?})`（host 工具 `graph_delta` 的同一实现）
 * 与真实事件写入 API（createGoal / setCriteria / transition / addRelation / resolveAccept /
 * reportStatus）；负向对照在 dist 私有副本上真实变异后实跑（不碰真 dist）。
 *
 * 覆盖：
 *  1. 游标基线/连续读取：不重不漏、同秒多事件不撞、游标可恢复继续读、无变化时游标不回退；
 *  2. 分类：新完成（delivered 证据齐全 / review 等待评审）、新阻塞（含原因）、需要决策
 *     （未决评审异议）、可派发（判据已确认 / 前置目标刚交付且目标本身无窗口事件）、正常执行计数；
 *     未变化目标不逐条出现；
 *  3. 游标失效/丢失/事件流被重写或截断的显式恢复路径（cursor_invalid + rebase / 不传 cursor）；
 *  4. 确定性：同一游标 + 同一事件流重复读取逐字段相同；证据可回到事件流核对；
 *  5. 真实只读：调用不写盘（events.jsonl / goal.md / HANDOFF.md 不变、无新文件）；
 *  6. g-697 观测衔接：条目带 Activity/Progress/Health 三概念观测；
 *  7. 负向对照：把「未变化也列出」或「游标不前移」改坏 ⇒ 对应断言判红。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  init,
  createGoal,
  setCriteria,
  transition,
  addRelation,
  resolveAccept,
  reportStatus,
  findGoalFile,
  loadGoal,
  saveGoal,
  listGoalFiles,
} from "../ops.ts";
import { appendEvent, readEvents } from "../events.ts";
import { apply } from "../../dist/index.js";
import {
  goalDelta,
  deltaEventsDigest,
  encodeDeltaCursor,
  parseDeltaCursor,
  type DeltaItem,
  type DeltaOk,
} from "../delta.ts";

const repoRoot = join(import.meta.dirname, "../..");
const DIST = join(repoRoot, "dist");
const TMP_ROOT = join(repoRoot, "tmp");
const ACTOR = "human:test";

function makeRoot(): string {
  mkdirSync(tmpdir(), { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-g699-"));
  init(dir);
  return dir;
}

function withRoot(fn: (root: string) => void | Promise<void>): Promise<void> | void {
  const root = makeRoot();
  try {
    const out = fn(root);
    if (out && typeof (out as Promise<void>).then === "function") {
      return (out as Promise<void>).finally(() => rmSync(root, { recursive: true, force: true }));
    }
  } catch (e) {
    rmSync(root, { recursive: true, force: true });
    throw e;
  }
  rmSync(root, { recursive: true, force: true });
}

function ok(r: any): DeltaOk {
  assert.equal(r?.ok, true, `期望 ok:true，实得：${JSON.stringify(r)}`);
  return r as DeltaOk;
}

function newVersionGoal(root: string, title: string): string {
  return createGoal(root, { title, version: "v-delta", actor: ACTOR });
}

function completeFlow(root: string, id: string): void {
  setCriteria(root, id, ["判据一"], ACTOR);
  transition(root, id, "in_progress", { actor: ACTOR });
  transition(root, id, "review", { actor: ACTOR });
}

function listFilesRecursive(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...listFilesRecursive(p, base));
    else out.push(p.slice(base.length + 1));
  }
  return out.sort();
}

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of listFilesRecursive(root)) out[rel] = readFileSync(join(root, rel), "utf8");
  return out;
}

/* ============================================================================
 * ① 基线 + 游标连续读取：不重不漏、未变化不逐条列出
 * ========================================================================== */

test("g-699 ① 基线/游标：首次不传 cursor 给基线；连续读取不重不漏；未变化目标不逐条出现", () => {
  withRoot((root) => {
    const g1 = newVersionGoal(root, "判据就绪目标");
    setCriteria(root, g1, ["判据一"], ACTOR);
    const g2 = newVersionGoal(root, "未变化目标");

    const base = ok(goalDelta(root));
    assert.equal(base.mode, "baseline");
    assert.equal(base.baseline_reason, "no_cursor");
    assert.match(base.cursor, /^dg1:\d+:[0-9a-f]{16}$/);
    assert.equal(base.previous_cursor, null);
    // 基线把当前全部目标分类：g1 判据已确认且无前置 ⇒ 可派发；g2 无判据 ⇒ 正常计数
    assert.deepEqual(base.dispatchable.map((i) => i.goal), [g1]);
    assert.equal(base.normal.count, 1);
    assert.equal(base.total_goals, 2);

    // 同游标、无新事件重复读取：结果逐字段一致，游标不前移也不回退
    const empty1 = ok(goalDelta(root, { cursor: base.cursor }));
    const empty2 = ok(goalDelta(root, { cursor: base.cursor }));
    assert.equal(empty1.mode, "delta");
    assert.equal(empty1.cursor, base.cursor, "无新事件时新游标与旧游标一致");
    assert.deepEqual(empty1, empty2, "同一游标 + 同一事件流重算结果必须逐字段一致");
    assert.deepEqual(empty1.completed, []);
    assert.deepEqual(empty1.blocked, []);
    assert.deepEqual(empty1.decision, []);
    assert.deepEqual(empty1.dispatchable, [], "未变化目标不得重新出现在可派发列表");
    assert.equal(empty1.events.pending, 0);
    assert.equal(empty1.normal.count, 2, "未变化目标只计入正常执行计数");
    // 未变化目标 id 不出现在增量条目里（仅计数）
    const itemIds = [
      ...empty1.completed, ...empty1.blocked, ...empty1.decision,
      ...empty1.dispatchable, ...empty1.removed,
    ].map((i) => i.goal);
    assert.ok(!itemIds.includes(g1) && !itemIds.includes(g2), "未变化目标不逐条出现");
    assert.ok(!JSON.stringify(empty1).includes(g1), "正常执行计数不携带目标 id");
  });
});

test("g-699 ① 游标按事件位置（非秒级 ts）：同秒多条事件也不重不漏", () => {
  withRoot((root) => {
    const g1 = newVersionGoal(root, "同秒目标");
    const base = ok(goalDelta(root));
    const beforePos = parseDeltaCursor(base.cursor);
    assert.equal(beforePos.ok, true);

    // 两条事件使用完全相同的秒级 ts（真实事件流 ts 只到秒）——游标靠位置，不该撞丢
    const ts = "2030-01-01T00:00:00+08:00";
    appendEvent(root, { ts, actor: ACTOR, event: "goal.comment_added", goal: g1, details: { comment: "一" } });
    appendEvent(root, { ts, actor: ACTOR, event: "goal.comment_added", goal: g1, details: { comment: "二" } });

    const r1 = ok(goalDelta(root, { cursor: base.cursor }));
    const after1 = parseDeltaCursor(r1.cursor);
    assert.equal(after1.ok, true);
    if (beforePos.ok && after1.ok) {
      assert.equal(after1.value.position, beforePos.value.position + 2, "两条同秒事件都应被消费");
    }
    assert.equal(r1.events.pending, 2);

    // 用返回的游标继续读：已消费的两条不会重复出现
    const r2 = ok(goalDelta(root, { cursor: r1.cursor }));
    assert.equal(r2.events.pending, 0);
    assert.equal(r2.cursor, r1.cursor);
    assert.deepEqual(r2, ok(goalDelta(root, { cursor: r1.cursor })));

    // 再追加一条：只出现新的一条
    appendEvent(root, { ts, actor: ACTOR, event: "goal.comment_added", goal: g1, details: { comment: "三" } });
    const r3 = ok(goalDelta(root, { cursor: r1.cursor }));
    assert.equal(r3.events.pending, 1);
    const r4 = ok(goalDelta(root, { cursor: r3.cursor }));
    assert.equal(r4.events.pending, 0);
  });
});

test("g-699 ① 游标可恢复继续读：连续两次读取覆盖全部变化、无重复", () => {
  withRoot((root) => {
    const g1 = newVersionGoal(root, "目标一");
    setCriteria(root, g1, ["判据一"], ACTOR);
    const g2 = newVersionGoal(root, "目标二");
    setCriteria(root, g2, ["判据二"], ACTOR);
    const c0 = ok(goalDelta(root)).cursor;

    completeFlow(root, g1);
    const r1 = ok(goalDelta(root, { cursor: c0 }));
    assert.deepEqual(r1.completed.map((i) => i.goal), [g1]);
    assert.equal(r1.completed[0].kind, "review");
    assert.match(r1.completed[0].reason, /等待评审/);

    transition(root, g2, "in_progress", { actor: ACTOR });
    transition(root, g2, "blocked", { actor: ACTOR, reason: "等待上游契约确认" });
    const r2 = ok(goalDelta(root, { cursor: r1.cursor }));
    assert.deepEqual(r2.blocked.map((i) => i.goal), [g2]);
    assert.equal(r2.blocked[0].reason, "等待上游契约确认");
    assert.ok(r2.blocked[0].blocked_reason);
    // 第一次已报告过的 g1 不出现在第二次增量（不重复）
    assert.deepEqual(r2.completed, []);
    assert.ok(!JSON.stringify(r2).includes(g1), "第二次增量不重复已报告的 g1");

    const r3 = ok(goalDelta(root, { cursor: r2.cursor }));
    assert.deepEqual(r3.completed, []);
    assert.deepEqual(r3.blocked, []);
    assert.equal(r3.normal.count, 2);
  });
});

/* ============================================================================
 * ② 分类覆盖：新完成 / 新阻塞 / 需要决策 / 可派发 / 正常执行计数
 * ========================================================================== */

test("g-699 ② 分类：新完成（证据齐全/等待评审）、新阻塞（含原因）、需要决策、可派发（判据确认/前置交付）", () => {
  withRoot((root) => {
    // 前置目标 G 与依赖它的目标 F（F 判据在基线前已确认，基线后只有 G 交付事件）
    const gDep = newVersionGoal(root, "前置目标");
    setCriteria(root, gDep, ["判据"], ACTOR);
    const gF = newVersionGoal(root, "依赖目标");
    setCriteria(root, gF, ["判据"], ACTOR);
    addRelation(root, { from: gF, type: "depends_on", goal: gDep, actor: ACTOR });
    // 另一个判据未确认的普通目标 H（保持不变，只计数）
    const gH = newVersionGoal(root, "普通目标");

    const c0 = ok(goalDelta(root)).cursor;

    // G: delivered（证据齐全）
    completeFlow(root, gDep);
    transition(root, gDep, "delivered", { actor: ACTOR });
    // D: review + 未决异议（需要决策）
    const gD = newVersionGoal(root, "需裁决目标");
    completeFlow(root, gD);
    resolveAccept(root, gD, { actor: ACTOR, verdict: "object", objection: "候选存在兼容性分歧" });
    // B: review 等待评审（新完成）
    const gB = newVersionGoal(root, "待评审目标");
    completeFlow(root, gB);
    // C: blocked 含原因
    const gC = newVersionGoal(root, "阻塞目标");
    setCriteria(root, gC, ["判据"], ACTOR);
    transition(root, gC, "in_progress", { actor: ACTOR });
    transition(root, gC, "blocked", { actor: ACTOR, reason: "依赖上游契约确认" });
    // E: 判据刚确认（可派发）
    const gE = newVersionGoal(root, "判据刚确认目标");
    setCriteria(root, gE, ["判据"], ACTOR);

    const r = ok(goalDelta(root, { cursor: c0 }));

    // 新完成：G delivered（证据齐全）与 B review（等待评审）
    const completedIds = r.completed.map((i) => i.goal).sort();
    assert.deepEqual(completedIds, [gDep, gB].sort());
    const gDepItem = r.completed.find((i) => i.goal === gDep)!;
    const gBItem = r.completed.find((i) => i.goal === gB)!;
    assert.equal(gDepItem.kind, "delivered");
    assert.match(gDepItem.reason, /证据齐全/);
    assert.equal(gBItem.kind, "review");
    assert.match(gBItem.reason, /等待评审/);

    // 新阻塞：含原因
    assert.deepEqual(r.blocked.map((i) => i.goal), [gC]);
    assert.equal(r.blocked[0].reason, "依赖上游契约确认");

    // 需要决策：未决异议，且不应同时出现在新完成里
    assert.deepEqual(r.decision.map((i) => i.goal), [gD]);
    assert.match(r.decision[0].reason, /候选存在兼容性分歧/);
    assert.ok(!r.completed.some((i) => i.goal === gD), "有异议的 review 目标归需要决策，不重复列入新完成");

    // 可派发：E（判据刚确认）+ F（依赖 G 刚交付，F 自身在窗口内无事件）
    const dispatchIds = r.dispatchable.map((i) => i.goal).sort();
    assert.deepEqual(dispatchIds, [gE, gF].sort());
    const gEItem = r.dispatchable.find((i) => i.goal === gE)!;
    const gFItem = r.dispatchable.find((i) => i.goal === gF)!;
    assert.ok(gEItem.reasons!.some((x) => x.code === "criteria_confirmed"));
    assert.match(gEItem.reason, /判据已确认/);
    assert.ok(gFItem.reasons!.some((x) => x.code === "prerequisites_delivered"));
    assert.match(gFItem.reason, /前置目标已交付/);
    assert.match(gFItem.reason, new RegExp(gDep));
    // F 的证据包含前置目标 G 的交付事件（可核对）
    assert.ok(gFItem.evidence.some((e) => e.goal === gDep && e.event === "goal.transition" && e.details.to === "delivered"));

    // 正常执行只计数：H 未变化、也未进入任何条目
    const allItemIds = [
      ...r.completed, ...r.blocked, ...r.decision, ...r.dispatchable, ...r.removed,
    ].map((i) => i.goal);
    assert.ok(!allItemIds.includes(gH), "未变化目标不逐条出现");
    assert.equal(r.normal.count, 1);
    assert.equal(r.total_goals, 7);

    // 每一项都有目标、状态、依据与证据
    for (const item of [...r.completed, ...r.blocked, ...r.decision, ...r.dispatchable]) {
      assert.ok(item.goal && item.title && item.status);
      assert.ok(item.reason && item.reason.length > 0);
      assert.ok(item.basis && typeof item.basis === "object");
      assert.ok(Array.isArray(item.evidence) && item.evidence.length > 0, `${item.goal} 必须有可追溯证据`);
    }
  });
});

/* ============================================================================
 * ③ 确定性 / 重放核对 / 证据可追溯 / 真实只读
 * ========================================================================== */

test("g-699 ③ 确定性 + 重放核对 + 证据可追溯 + 调用不写盘", () => {
  withRoot((root) => {
    const g = newVersionGoal(root, "可核对目标");
    const c0 = ok(goalDelta(root)).cursor;

    setCriteria(root, g, ["判据一"], ACTOR);
    transition(root, g, "in_progress", { actor: ACTOR });
    transition(root, g, "review", { actor: ACTOR });

    const before = snapshot(root);
    const r1 = ok(goalDelta(root, { cursor: c0 }));
    const r2 = ok(goalDelta(root, { cursor: c0 }));
    const after = snapshot(root);

    // 同一游标 + 同一事件流：重复 / 重放结果逐字段一致
    assert.deepEqual(r1, r2, "确定性：同一 cursor + 同一事件流必须给出同一结果");
    assert.equal(r1.cursor, r2.cursor);

    // 调用不写盘：没有新增/修改文件（HANDOFF.md、events.jsonl、goal.md 原样）
    assert.deepEqual(after, before, "增量读取必须只读：不改写任何文件");
    assert.ok(!existsSync(join(root, "HANDOFF.md")), "不得落盘摘要为第二真源");

    // 游标语义与事件流前缀可核对
    const events = readEvents(root);
    const parsed = parseDeltaCursor(r1.cursor);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.value.position, events.length);
      assert.equal(parsed.value.digest, deltaEventsDigest(events));
    }
    assert.equal(r1.events.total, events.length);
    assert.equal(r1.events.pending, r1.events.total - (parseDeltaCursor(c0) as any).value.position);

    // 每一条证据的 index 可回到 readEvents(root) 对应事件核对
    for (const item of [...r1.completed, ...r1.blocked, ...r1.decision, ...r1.dispatchable]) {
      for (const ev of item.evidence) {
        const real = events[ev.index];
        assert.ok(real, `证据 index=${ev.index} 必须在事件流内`);
        assert.equal(ev.event, real.event);
        assert.equal(ev.ts, real.ts);
        assert.equal(ev.actor, real.actor);
        assert.equal(ev.goal, real.goal ?? null);
      }
    }
    const gItem = r1.completed.find((i) => i.goal === g)!;
    assert.ok(gItem.evidence.some((e) => e.event === "goal.transition" && e.details.to === "review"));
  });
});

/* ============================================================================
 * ④ 游标失效 / 丢失 / 事件流重写或截断：显式恢复路径，不静默漏变化
 * ========================================================================== */

test("g-699 ④ 游标失效/丢失/事件流被重写或截断 ⇒ 显式报错与重新基线", () => {
  withRoot((root) => {
    const g = newVersionGoal(root, "目标");
    const base = ok(goalDelta(root));
    const cursor = base.cursor;

    // 丢失游标：不传 cursor 即基线恢复（明确 baseline_reason）
    const recovered = ok(goalDelta(root));
    assert.equal(recovered.mode, "baseline");
    assert.equal(recovered.baseline_reason, "no_cursor");

    // 格式非法
    const malformed = goalDelta(root, { cursor: "bogus" }) as any;
    assert.equal(malformed.ok, false);
    assert.equal(malformed.error, "cursor_invalid");
    assert.equal(malformed.code, "cursor_malformed");
    assert.ok(malformed.recovery?.instruction);
    assert.ok(malformed.recovery?.options?.length >= 1);

    // 位置越界（事件流被截断）
    const beyond = goalDelta(root, { cursor: encodeDeltaCursor(9999, "0".repeat(16)) }) as any;
    assert.equal(beyond.ok, false);
    assert.equal(beyond.code, "cursor_position_beyond_stream");

    // 前缀被改写（hash 不一致），即使事件条数不变
    const eventsFile = join(root, "events.jsonl");
    const lines = readFileSync(eventsFile, "utf8").trimEnd().split("\n");
    const first = JSON.parse(lines[0]);
    first.actor = "human:tampered";
    const rewritten = [JSON.stringify(first), ...lines.slice(1)].join("\n") + "\n";
    writeFileSync(eventsFile, rewritten);
    const mismatch = goalDelta(root, { cursor }) as any;
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.code, "cursor_prefix_mismatch");
    // 不静默返回增量/不漏报
    assert.equal(mismatch.completed, undefined);

    // 显式 rebase=true 可恢复：给出基线 + 警告（不静默当作正常增量）
    const rebased = ok(goalDelta(root, { cursor, rebase: true }));
    assert.equal(rebased.mode, "baseline");
    assert.equal(rebased.baseline_reason, "invalid_cursor_rebased");
    assert.ok(rebased.warnings.some((w) => w.code === "cursor_invalid_rebased"));
    // 新游标可用：继续增量读取
    const next = ok(goalDelta(root, { cursor: rebased.cursor }));
    assert.equal(next.mode, "delta");
    assert.equal(next.events.pending, 0);

    // 真正截断事件流：位置越界
    const cur2 = next.cursor;
    const again = readFileSync(eventsFile, "utf8").trimEnd().split("\n");
    writeFileSync(eventsFile, again.slice(0, Math.max(0, again.length - 1)).join("\n") + "\n");
    const truncated = goalDelta(root, { cursor: cur2 }) as any;
    assert.equal(truncated.ok, false);
    assert.equal(truncated.code, "cursor_position_beyond_stream");

    // 事件流含坏行：明确警告（不静默跳过）
    const root2 = makeRoot();
    try {
      const g2 = newVersionGoal(root2, "坏行目标");
      const c = ok(goalDelta(root2)).cursor;
      const evFile = join(root2, "events.jsonl");
      writeFileSync(evFile, readFileSync(evFile, "utf8") + "{not-json}\n");
      const warned = ok(goalDelta(root2, { cursor: c }));
      assert.ok(warned.warnings.some((w) => w.code === "event_stream_corrupted"));
      assert.equal(warned.events.total, readEvents(root2).length, "坏行不计入事件位置");
      assert.ok(g2);
    } finally {
      rmSync(root2, { recursive: true, force: true });
    }
  });
});

/* ============================================================================
 * ⑤ 与 g-697 观测衔接
 * ========================================================================== */

test("g-699 ⑤ 增量条目带 g-697 三概念观测，且参考时刻确定（重复读取一致）", () => {
  withRoot((root) => {
    const g = newVersionGoal(root, "带执行观测的目标");
    setCriteria(root, g, ["判据一"], ACTOR);
    transition(root, g, "in_progress", { actor: ACTOR });

    // 造真实 attempt 元数据 + attempt.started 事件
    const goalDir = dirname(findGoalFile(root, g));
    mkdirSync(join(goalDir, "attempts", "att-001"), { recursive: true });
    const attFile = join(goalDir, "attempts", "att-001", "attempt.md");
    saveGoal(attFile, {
      meta: {
        id: "att-001",
        goal: g,
        status: "in_progress",
        result: "pending",
        child_id: "child-1",
        started_at: "2026-12-18T00:00:00+08:00",
        baseline_commit: "abc123",
        status_line: "执行中",
        status_state: "working",
      },
      body: "",
    } as any);
    appendEvent(root, { actor: "agent:child", event: "attempt.started", goal: g, details: { attempt: "att-001" } });

    const c0 = ok(goalDelta(root)).cursor;
    // 窗口内先汇报状态再阻塞（blocked 条目应带观测）
    reportStatus(root, g, "att-001", "等待上游输入", ACTOR, "blocked");
    transition(root, g, "blocked", { actor: ACTOR, reason: "等待输入" });

    const r1 = ok(goalDelta(root, { cursor: c0 }));
    const item = r1.blocked.find((i) => i.goal === g) as DeltaItem | undefined;
    assert.ok(item, "阻塞目标应列入新阻塞");
    assert.ok(item!.observation, "条目必须带三概念观测");
    const obs = item!.observation!;
    assert.equal(obs.attempt, "att-001");
    assert.ok(obs.activity && obs.progress && obs.health, "活动/进展/健康三概念独立呈现");
    assert.ok(obs.activity.evidence.length > 0 && obs.progress.evidence.length > 0 && obs.health.evidence.length > 0);
    assert.equal(obs.health.kind, "needs_attention", "结构化阻塞汇报 ⇒ 需要干预");

    // 参考时刻来自事件流最后一条事件（非 wall clock）⇒ 重复读取一致
    const r2 = ok(goalDelta(root, { cursor: c0 }));
    assert.deepEqual(r1, r2);
  });
});

/* ============================================================================
 * ⑤b 真实入口：正式工具 graph_delta（apply + 注册工具 execute）
 * ========================================================================== */

test("g-699 ⑤b 真实工具入口 graph_delta：注册可见、schema 参数、基线→增量→失效恢复", async () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g699-ws-"));
  const root = join(ws, ".dsh-graph");
  mkdirSync(root, { recursive: true });
  init(root);
  const defs = new Map<string, any>();
  const ctx: any = {
    get: () => undefined,
    effect: (fn: any) => { if (typeof fn === "function") fn(); return () => {}; },
    on: () => () => {},
    tools: {
      register: (def: any) => { defs.set(def.name, def); return () => {}; },
      get: () => ({}),
    },
  };
  try {
    apply(ctx, {});
    const def = defs.get("graph_delta");
    assert.ok(def, "graph_delta 必须通过 apply 注册为正式工具");
    assert.ok(def.execute, "注册工具必须可执行");
    assert.ok(def.description && def.description.length > 0, "工具描述非空");
    assert.equal(def.parameters?.additionalProperties, false, "参数严格白名单");
    assert.deepEqual(Object.keys(def.parameters.properties).sort(), ["cursor", "rebase"]);
    assert.deepEqual(def.parameters.required, []);

    const agent = { id: "agent-g699", session: { id: "agent-g699", header: { cwd: ws } } };
    const sig = new AbortController().signal;
    const exec = (args: any) => Promise.resolve(def.execute(args, { agent, signal: sig }));

    const base: any = await exec({});
    assert.equal(base.ok, true);
    assert.equal(base.mode, "baseline");
    assert.match(base.cursor, /^dg1:\d+:[0-9a-f]{16}$/);

    // 通过稳定的门面 API 造变化，再经正式工具读取增量
    const g = createGoal(root, { title: "工具入口目标", version: "v-tool", actor: ACTOR });
    setCriteria(root, g, ["判据一"], ACTOR);
    const inc: any = await exec({ cursor: base.cursor });
    assert.equal(inc.ok, true);
    assert.equal(inc.mode, "delta");
    assert.deepEqual(inc.dispatchable.map((i: any) => i.goal), [g]);

    const bad: any = await exec({ cursor: "bad-cursor" });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "cursor_invalid");
    assert.equal(bad.code, "cursor_malformed");
    assert.ok(bad.recovery?.instruction);

    const rebased: any = await exec({ cursor: "bad-cursor", rebase: true });
    assert.equal(rebased.ok, true);
    assert.equal(rebased.mode, "baseline");
    assert.equal(rebased.baseline_reason, "invalid_cursor_rebased");
    assert.ok(rebased.warnings.some((w: any) => w.code === "cursor_invalid_rebased"));
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * ⑥ 负向对照：把「未变化也列出」或「游标不前移」改坏 ⇒ 对应断言判红
 * ========================================================================== */

/** 正向不变量：增量结果中不得出现未变化目标 id（只在 normal.count 汇总）。 */
function unchangedLeakProblems(result: DeltaOk, unchangedIds: string[]): string[] {
  const listed = [
    ...result.completed, ...result.blocked, ...result.decision,
    ...result.dispatchable, ...result.removed,
  ].map((i) => i.goal);
  return unchangedIds.filter((id) => listed.includes(id)).map((id) => `未变化目标 ${id} 出现在增量条目中`);
}

/** 正向不变量：游标前移后下一轮不应重复上一轮事件。 */
function repeatProblems(first: DeltaOk, second: DeltaOk): string[] {
  const problems: string[] = [];
  if (second.events.pending !== 0) problems.push(`无新事件时仍报告 pending=${second.events.pending}（游标未前移/重复消费）`);
  if (second.cursor !== first.cursor) problems.push("无新事件时游标发生变化");
  return problems;
}

test("g-699 ⑥ 负向对照：dist 私有副本真实变异（未变化也列出 / 游标不前移）⇒ 断言判红", async () => {
  // —— 真实实现：同一场景下两条不变量必须为空 ——
  const root = makeRoot();
  try {
    const gChanged = newVersionGoal(root, "变化目标");
    setCriteria(root, gChanged, ["判据"], ACTOR);
    const gUnchanged = newVersionGoal(root, "未变化目标");
    setCriteria(root, gUnchanged, ["判据"], ACTOR);
    const c0 = ok(goalDelta(root)).cursor;

    transition(root, gChanged, "in_progress", { actor: ACTOR });
    const good = ok(goalDelta(root, { cursor: c0 }));
    assert.deepEqual(unchangedLeakProblems(good, [gUnchanged]), [], "真实实现不得列出未变化目标");
    const next = ok(goalDelta(root, { cursor: good.cursor }));
    assert.deepEqual(repeatProblems(good, next), [], "真实实现游标前移后不得重复");

    // —— 变异体：在 dist 私有副本上真实改坏后实跑 ——
    mkdirSync(TMP_ROOT, { recursive: true });
    const copy = mkdtempSync(join(TMP_ROOT, "g699-mut-"));
    try {
      cpSync(DIST, copy, { recursive: true });
      const deltaPath = join(copy, "core", "delta.js");
      const src = readFileSync(deltaPath, "utf8");

      // 变异 A：「未变化也列出」——去掉 readinessChanged 守卫
      const leakAnchor = "if (readinessChanged) {";
      assert.equal(src.split(leakAnchor).length - 1, 1, "变异锚点 A（readinessChanged 守卫）必须恰好出现一次");
      writeFileSync(deltaPath, src.replace(leakAnchor, "if (true) {"));
      const mutatedLeak: any = await import(pathToFileURL(deltaPath).href + `?mut=leak`);
      const leakRes = ok(mutatedLeak.goalDelta(root, { cursor: c0 }));
      assert.ok(
        unchangedLeakProblems(leakRes, [gUnchanged]).length > 0,
        "变异 A 必须让「未变化不列出」断言判红（实得未变化目标被列出）",
      );
    } finally {
      const resolved = resolve(copy);
      assert.ok(resolved.startsWith(resolve(TMP_ROOT) + sep), `拒绝删除 TMP_ROOT 之外的路径：${resolved}`);
      rmSync(resolved, { recursive: true, force: true });
    }

    // 变异 B：「游标不前移」——delta 模式返回旧游标 ⇒ 下一轮重复消费
    const copy2 = mkdtempSync(join(TMP_ROOT, "g699-mut2-"));
    try {
      cpSync(DIST, copy2, { recursive: true });
      const deltaPath = join(copy2, "core", "delta.js");
      const src = readFileSync(deltaPath, "utf8");
      const cursorAnchor = "const newCursor = encodeDeltaCursor(total, fullDigest);";
      assert.equal(src.split(cursorAnchor).length - 1, 1, "变异锚点 B（newCursor 计算）必须恰好出现一次");
      writeFileSync(
        deltaPath,
        src.replace(cursorAnchor, 'const newCursor = givenCursor !== null && mode === "delta" ? givenCursor : encodeDeltaCursor(total, fullDigest);'),
      );
      const mutatedStall: any = await import(pathToFileURL(deltaPath).href + `?mut=stall`);
      const stalled = ok(mutatedStall.goalDelta(root, { cursor: c0 }));
      const stalledNext = ok(mutatedStall.goalDelta(root, { cursor: stalled.cursor }));
      // 场景此时又多了事件（gChanged 的 transition 等也在窗口里），无新事件时仍应 pending 0
      const after = ok(mutatedStall.goalDelta(root, { cursor: stalledNext.cursor }));
      assert.ok(
        repeatProblems(stalledNext, after).length > 0 || stalledNext.events.pending > 0,
        "变异 B 必须让「游标前移不重复」断言判红（游标停滞后重复消费同一批事件）",
      );
    } finally {
      const resolved = resolve(copy2);
      assert.ok(resolved.startsWith(resolve(TMP_ROOT) + sep), `拒绝删除 TMP_ROOT 之外的路径：${resolved}`);
      rmSync(resolved, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
