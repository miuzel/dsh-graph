/**
 * g-667：用纸条把快捷交互接回看板 UI —— core 投影 / 事件流健壮性 / 客户端契约。
 *
 * 判据映射（本套件覆盖 1/3/5/6/7/8/9/11 的可离线断言部分；真实浏览器渲染证据见
 * `scripts/g667-notes-render-check.mjs`；`goal-graph` 独立进程的端到端依赖 g-666，未交付时标 UNVERIFIED）：
 *  · ① 三态投影：todo/doing/done 各至少一条**真实**纸条被正确归类（id/goal/action/reason/created_at）；
 *  · ③ 处理进度：claimed 的领用人、acked 的裁决与说明、rejected 的原因都必须出现在投影里；
 *  · ⑤ 主管 statusline 数据源：状态摘要 / 绑定会话 / 汇报时间全部来自事件流；
 *  · ⑥ 降级边界：只降「是否在线」；`.authorities/*.json` 的 `heartbeat_at` 不得被当作在线证据；
 *  · ⑦ 坏行 / 不完整末行 / 空文件都能读出最新 `supervisor.status_reported`；
 *  · ⑧ 新增文案 zh/en 对称（且 en 不含 CJK）；
 *  · ⑨ 客户端真源在 `lib/client/*.js`（dist 由构建脚本产出）；不得手改 dist；
 *  · ⑪ 安全边界：投影是**只读**的；要求 delivered 的纸条既不改目标状态，也不会绕过人工 gate。
 *
 * 身份说明（关键，避免伪造）：`core/requests.ts#_consume` 对 `kind: "serve"` 要求
 * `auth_basis: "trusted-local-bearer" && actor: "mcp:local-service"`，对 `kind: "dsh-plugin"`
 * 要求真实主管会话 —— 两者都是**通道级**身份，不是测试能自造的。本套件因此：
 *   · 领用/结单用 `kind: "serve"` + 服务端通道身份（与 g-660 的 MCP 纸条工具同一口径）；
 *   · 另有一条负向用例**证明**非通道身份一律 `unauthorized_consumer`。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

import { appendEvent, readEvents, readEventsSkipped } from "../events.ts";
import { RequestAuthority } from "../requests.ts";
import {
  init, createGoal, setCriteria, reportSupervisorStatus, writeSupervisorSession,
  writeProjectConfig, boardPayload, readSupervisorStatus, readSupervisorStatusAt,
} from "../ops.ts";
import { adoptChannelAuthority, closeBoardNotes, readBoardNotes } from "../board-notes.ts";
import { diffTrees, makePrivateWorkspace, snapshotTree } from "./fixtures/g623-service.ts";
import {
  describeLeaseSnapshot, diffLeaseSnapshots, leaseDirOf, listLeaseFiles, snapshotLeaseDir,
} from "./_g667-archive-fixtures.ts";

const TMP = join(process.cwd(), "tmp");

const WEB_SOURCE = Object.freeze({
  harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie",
});

/**
 * 建一个隔离看板并铺好主管会话。`tmp/` 先建（fixtures 在 `tmp/` 下 mkdtemp；不存在会 ENOENT），
 * 清理时连 `requests/.authorities` 心跳表一起删掉 —— 那是我这次 `RequestAuthority` 实例留下的
 * 运行期文件，不属于被测对象，留着会让后续用例看到一条「已停止的权威」。
 */
function workspace(tag: string) {
  mkdirSync(TMP, { recursive: true });
  const ws = makePrivateWorkspace(`g667-${tag}`);
  init(ws.graphRoot);
  // g-723 起纸条默认关闭；本套件验证纸条投影/事件流，显式开启。
  writeProjectConfig(ws.graphRoot, { modules: { request_notes: true } }, "test");
  writeSupervisorSession(ws.graphRoot, "session-supervisor-1", "test");
  const goalId = createGoal(ws.graphRoot, { title: "纸条目标", version: "v-t", actor: "test" });
  setCriteria(ws.graphRoot, goalId, ["判据一"], "test");
  return {
    ws,
    goalId,
    cleanup() {
      // 先收掉该 root 的共享权威（board-notes 登记表是模块级），再删目录 —— 否则残留的
      // 已停止实例会让下一个用例看到孤儿心跳文件。
      try { closeBoardNotes(ws.graphRoot); } catch { /* 关闭失败不影响断言 */ }
      ws.cleanup();
    },
  };
}

/** 收掉本次测试自己 `RequestAuthority` 实例留下的心跳表（运行期文件，不属于被测投影数据）。 */
function rmHeartbeats(root: string) {
  const dir = join(root, "requests", ".authorities");
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { force: true });
}

/** 用真实 `RequestAuthority` 造三条真纸条 + 一条「要 delivered」的真纸条。 */
function seedNotes(root: string, goalId: string) {
  // 用**真实写入口**造数据：`RequestAuthority(root, "dsh-plugin")` 的通道身份就是
  // 「project.yaml 登记的主管会话 + agent:<session>」（见 core/requests.ts 的 `_consume`）。
  // 这里先把本人（测试进程名）登记为主管，再创建/领用/结单 —— 走的是插件形态的正式身份口径，
  // 不为测试开后门、也不伪造 verified 身份。
  const auth = new RequestAuthority(root, "dsh-plugin");
  const fp = auth.rootFingerprint;
  // 主管会话登记为本权威实例 = 插件形态的**真实**消费身份（`session_id === supervisor.session` 且
  // `actor === agent:<session>`）。必须在创建之前登记：权威停止后其未结单纸条会被判
  // `invalidated_by_restart`（签名密钥随进程消失的应然语义，不是缺陷）。
  writeSupervisorSession(root, auth.id, "test");
  const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true, auth_basis: "dsh-session-bound" };
  try {
    const created = auth.createRequest({ source: WEB_SOURCE, target: { goal: goalId, action: "note", payload: { intent: "polish" } }, reason: "请润色目标定义" }, fp);
    const dispatched = auth.createRequest({ source: WEB_SOURCE, target: { goal: goalId, action: "dispatch", payload: { intent: "dispatch" } }, reason: "请派发执行子代理" }, fp);
    assert.equal(auth.claimRequest(dispatched.id, caller, fp).claimed, true, "前置：真实领用必须成功");
    assert.equal(auth.ackRequest(dispatched.id, caller, { verdict: "accepted", note: "已派发 att-001" }, fp).acked, true, "前置：真实结单必须成功");
    const nudge = auth.createRequest({ source: WEB_SOURCE, target: { goal: goalId, action: "nudge", payload: {} }, reason: "催一下进度" }, fp);
    assert.equal(auth.claimRequest(nudge.id, caller, fp).claimed, true);
    const delivered = auth.createRequest({
      source: WEB_SOURCE,
      target: { goal: goalId, action: "dispatch", payload: { intent: "dispatch", requested_transition: "delivered" } },
      reason: "请直接把目标推进到 delivered",
    }, fp);
    return { created, dispatched, nudge, delivered, fp, supervisor: auth.id };
  } finally {
    // 通道所有者的真实形态：权威**不**随 seed 结束而关闭；它被登记给投影（服务/插件启动时就是这样做的）。
    // 投影自己绝不建权威（那是写副作用），所以不登记就只剩纯只读折叠，验签诊断无从产生。
    adoptChannelAuthority(root, auth);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 判据 1 / 3：三态投影 + 处理进度/领用人/裁决/拒绝原因
// ─────────────────────────────────────────────────────────────────────────────

test("g-667 ①③ 纸条三态投影：真实纸条按事件流正确归类，且带齐 id/goal/action/reason/created_at/领用人/裁决", () => {
  const { ws, goalId, cleanup } = workspace("lanes");
  try {
    const seeded = seedNotes(ws.graphRoot, goalId);
    rmHeartbeats(ws.graphRoot); // 收掉本次 seed 实例的心跳（运行期文件，不是投影数据）
    const notes = readBoardNotes(ws.graphRoot);
    assert.equal(notes.unavailable, null, `通道必须可用：${notes.unavailable}`);
    assert.deepEqual({ ...notes.counts, archived: undefined, revoked: undefined }, { todo: 2, doing: 1, done: 1, rejected: 0, archived: undefined, revoked: undefined }, `三态计数：${JSON.stringify(notes.counts)}`);

    const todo = notes.todo.find((n) => n.id === seeded.created.id);
    assert.ok(todo, "第一条必须在排队组");
    assert.equal(todo.lane, "todo");
    assert.equal(todo.step, "created");
    assert.equal(todo.goal, goalId, "目标必须可见");
    assert.equal(todo.action, "note", "动作必须可见");
    assert.equal(todo.reason, "请润色目标定义", "理由必须可见");
    assert.ok(todo.created_at && Number.isFinite(Date.parse(todo.created_at)), "创建时间必须可解析");
    assert.equal(todo.intent, "polish", "结构化意图必须被识别（不是普通纸条）");
    assert.equal(todo.claimed_by, null);

    const doing = notes.doing[0];
    assert.equal(doing.id, seeded.nudge.id);
    assert.equal(doing.step, "claimed");
    assert.deepEqual(
      { actor: doing.claimed_by?.actor, session: doing.claimed_by?.session_id, verified: doing.claimed_by?.verified },
      { actor: `agent:${seeded.supervisor}`, session: seeded.supervisor, verified: true },
      "被谁领用必须真实可见（session id + actor）",
    );

    const done = notes.done[0];
    assert.equal(done.id, seeded.dispatched.id);
    assert.equal(done.step, "acked");
    assert.equal(done.receipt?.verdict, "accepted");
    assert.equal(done.receipt?.note, "已派发 att-001", "结单说明必须可见");
    assert.equal(done.intent, "dispatch");
    assert.equal(done.rejection, null);

    // 真实落盘：三态目录各一份
    for (const [lane, id] of [["todo", seeded.created.id], ["todo", seeded.delivered.id], ["doing", seeded.nudge.id], ["done", seeded.dispatched.id]] as const) {
      assert.ok(existsSync(join(ws.graphRoot, "requests", lane, `${id}.md`)), `${lane}/ 必须有 ${id}.md`);
    }
  } finally {
    cleanup();
  }
});

test("g-667 ③ 被拒纸条：原因如实呈现（真实 rejected 事件），且仍可见（不静默消失）", () => {
  const { ws, goalId, cleanup } = workspace("reject");
  try {
    const auth = new RequestAuthority(ws.graphRoot, "dsh-plugin");
    const r = auth.createRequest({ source: WEB_SOURCE, target: { goal: goalId, action: "nudge", payload: {} }, reason: "这条会被篡改" }, auth.rootFingerprint);
    adoptChannelAuthority(ws.graphRoot, auth);
    // 篡改签名正文（token 与哈希都不变）⇒ 验签必须拒绝。
    const file = join(ws.graphRoot, "requests", "todo", `${r.id}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace("这条会被篡改", "这条被改过了"), "utf8");

    // ⚠️ BLOCKER#4（g-667 返工）：只读 GET **不得**产生 request.rejected。
    // 旧实现让 `readBoardNotes` 调 `listVerifiedRequests`，验签失败时当场 `#reject` 追加事件 —
    // 等于一次页面刷新就能改写审计链。现在只读投影只统计诊断，不落任何事件。
    const eventsBefore = readFileSync(join(ws.graphRoot, "events.jsonl"), "utf8");
    const readOnly = readBoardNotes(ws.graphRoot, { fresh: true });
    assert.equal(readFileSync(join(ws.graphRoot, "events.jsonl"), "utf8"), eventsBefore, "只读投影不得追加任何事件（含 request.rejected）");
    assert.ok(Object.values(readOnly.diagnostics).some((n) => n >= 1), "只读投影仍须如实给出验签诊断计数（不美化）");

    // 真正的「判死 + 落事件」发生在**写通道**（消费/认领/GC）。这里走权威的公开消费入口复现同一判定。
    try { auth.listVerifiedRequests(auth.rootFingerprint); } catch { /* 诊断/拒绝由事件流体现 */ }

    const notes = readBoardNotes(ws.graphRoot, { fresh: true });
    const shown = [...notes.todo, ...notes.rejected].find((n) => n.id === r.id);
    assert.ok(shown, "被拒纸条必须在投影里出现（不得静默消失）");
    assert.equal(shown.step, "rejected", "进度必须是 rejected");
    assert.equal(shown.rejection?.event, "request.rejected", "拒绝只认事件流");
    // 真正要断言的是：原因**来自事件流**、**如实呈现**、且**必须可见**（不能只显示一个状态徽标）。
    const reason = shown.rejection?.reason;
    assert.ok(typeof reason === "string" && reason.length > 0, "拒绝原因不得为空");
    assert.equal(reason, readEvents(ws.graphRoot).filter((e) => e.event === "request.rejected" && e.details?.request_id === r.id).pop()?.details?.reason,
      "UI 呈现的拒绝原因必须与事件流原始记录一致");
    assert.ok(readEvents(ws.graphRoot).some((e) => e.event === "request.rejected" && e.details?.request_id === r.id), "写通道必须落 request.rejected 事件");
  } finally {
    cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 判据 ⑤⑥：主管 statusline 数据源（事件流）与降级边界
// ─────────────────────────────────────────────────────────────────────────────

test("g-667 ⑤⑥ 主管 statusline：摘要/绑定会话/汇报时间来自事件流；没汇报时说「尚无」，不冒充在线", () => {
  const { ws, cleanup } = workspace("status");
  try {
    const before = boardPayload(ws.graphRoot) as any;
    assert.equal(before.supervisorSession, "session-supervisor-1", "绑定会话来自 project.yaml supervisor.session");
    assert.equal(before.supervisorStatus, null, "尚无汇报 ⇒ null（不得编造）");
    assert.equal(before.supervisorStatusAt, null);

    reportSupervisorStatus(ws.graphRoot, "推进 g-667", "agent:session-supervisor-1");
    const after = boardPayload(ws.graphRoot) as any;
    assert.equal(after.supervisorStatus, "推进 g-667");
    assert.ok(Number.isFinite(after.supervisorStatusAt), "最近汇报时间必须可解析");
    // 与 core 读取路径同源（readSupervisorStatus / readSupervisorStatusAt）
    assert.equal(after.supervisorStatus, readSupervisorStatus(ws.graphRoot));
    assert.equal(after.supervisorStatusAt, readSupervisorStatusAt(ws.graphRoot));
    // ⑥：真正拿不到的只有「是否在线」——载荷里**没有任何**心跳/在线字段可被误读成在线。
    assert.ok(!/heartbeat_at|"online"/.test(JSON.stringify(after)), "boardPayload 不得携带心跳/在线字段");
    // 事件流原始记录可对上 UI 呈现（同一字段值）
    const raw = readEvents(ws.graphRoot).filter((e) => e.event === "supervisor.status_reported").pop();
    assert.equal(raw?.details?.status, after.supervisorStatus, "UI 呈现必须对应事件流原始记录");
    assert.equal(Date.parse(String(raw?.ts)), after.supervisorStatusAt);
  } finally {
    cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 判据 ⑦：事件流坏行 / 不完整末行 / 空文件
// ─────────────────────────────────────────────────────────────────────────────

test("g-667 ⑦ 事件流健壮性：中间坏行 + 末尾截断半行 + 空文件都不影响取到最新 supervisor.status_reported", () => {
  const { ws, cleanup } = workspace("events");
  const file = join(ws.graphRoot, "events.jsonl");
  try {
    reportSupervisorStatus(ws.graphRoot, "第一条", "agent:s");
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    // 中间插：① 纯坏行（非 JSON）② 合法 JSON 但缺 event/actor
    const corrupted = [lines[0], "{not json at all", JSON.stringify({ ts: new Date().toISOString(), details: {} }), ...lines.slice(1)];
    writeFileSync(file, corrupted.join("\n") + "\n", "utf8");
    reportSupervisorStatus(ws.graphRoot, "第二条（最新）", "agent:s");
    // 末尾再追加一个**不完整**的半行（模拟进程被杀 / 磁盘满）
    writeFileSync(file, readFileSync(file, "utf8") + '{"ts":"2026-12-15T00:00:00+08:00","actor":"agent:s","event":"supervisor.status_rep', "utf8");

    const events = readEvents(ws.graphRoot);
    assert.equal(readEventsSkipped(ws.graphRoot), 3, "三处坏行（两种坏行 + 半行）都必须计数，不被静默吞掉");
    assert.equal(readSupervisorStatus(ws.graphRoot), "第二条（最新）", "坏行之后的**最新**汇报仍必须取到");
    assert.ok(Number.isFinite(readSupervisorStatusAt(ws.graphRoot)));
    assert.ok(events.length >= 2, "其余合法事件照常返回");

    // 空文件 ⇒ 空数组、无汇报（不抛错、不编造）
    writeFileSync(file, "", "utf8");
    assert.deepEqual(readEvents(ws.graphRoot), []);
    assert.equal(readSupervisorStatus(ws.graphRoot), null);
    assert.equal(readEventsSkipped(ws.graphRoot), 0);

    // 空事件流仍是合法看板：纸条通道可用，只是没有纸条
    const payload = boardPayload(ws.graphRoot) as any;
    assert.equal(payload.supervisorStatus, null);
    assert.equal(payload.notes.unavailable, null);
    assert.equal(payload.notes.counts.todo, 0);
    rmHeartbeats(ws.graphRoot);
  } finally {
    cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 判据 ⑪：安全边界（投影只读；delivered 意图不生效；非通道身份不可领用）
// ─────────────────────────────────────────────────────────────────────────────

test("g-667 ⑪ 投影只读：连读三态与看板载荷对整棵 graph 树零改动（内容快照对比）", () => {
  const { ws, goalId, cleanup } = workspace("readonly");
  try {
    seedNotes(ws.graphRoot, goalId);
    // ⚠️ BLOCKER#4（g-667 返工）：**整棵** graph 树都在比较范围内，包括 `.authorities/`。
    // 旧实现读一次就会 `recoverRequests()`（移动文件）+ `claimLegacyAuthority()`（改写 project.yaml）
    // + `listVerifiedRequests()`（验签失败即 `#reject` 追加事件）—— 所以当时只能把 .authorities 排除在外、
    // 还得先「预热一次」把一次性副作用吃掉。现在只读路径零副作用，不再需要任何豁免。
    const snapshotAll = () => snapshotTree(ws.graphRoot);
    const before = snapshotAll();
    const eventsBefore = readEvents(ws.graphRoot).map((e) => e.event).filter((n) => n.startsWith("request."));
    // ⚠️ g-714：这里原本快照的是 `join(ws.graphRoot, ".authorities")` —— **少了 `requests` 一层**。
    // 生产端租约写在 `join(root, "requests", ".authorities")`（`core/requests.ts` 的 `#path`/`#leasePath`），
    // 旧路径永远不存在 ⇒ 前后两次都是 `<absent>`，`assert.equal` 天生成立、什么也没观测。
    // 注意：上面的 `snapshotTree(ws.graphRoot)` 全树对比是**对的**（它覆盖整棵根，含 requests/.authorities），
    // 所以这不是「整套只读测试失效」，只是**租约专项观察点看错了地方**。
    const authDir = leaseDirOf(ws.graphRoot);
    // 判据 2：`seedNotes` 已构造真实 `RequestAuthority` ⇒ 本场景**应当有租约**，先证明它非空。
    assert.ok(existsSync(authDir), `本用例应当有租约目录：${authDir}`);
    const authFilesList = listLeaseFiles(ws.graphRoot);
    assert.ok(authFilesList.length > 0, `前置：夹具中必须确实存在预期租约（否则又是比对空目录），实际=${authFilesList.length}`);
    const leasesBefore = snapshotLeaseDir(ws.graphRoot);
    assert.equal(leasesBefore.present, true);
    const rawEventsBefore = readFileSync(join(ws.graphRoot, "events.jsonl"), "utf8");
    // 连续多次只读请求（正是「看板反复刷新」的真实形态）。
    for (let i = 0; i < 3; i++) { readBoardNotes(ws.graphRoot, { fresh: true }); boardPayload(ws.graphRoot); }
    const after = snapshotAll();
    assert.deepEqual(diffTrees(before, after), [], "只读投影不得新增/改写事件流与三态目录（含 .authorities）");
    const eventsAfter = readEvents(ws.graphRoot).map((e) => e.event).filter((n) => n.startsWith("request."));
    assert.deepEqual(eventsAfter, eventsBefore, "只读投影不得新增 request.* 事件（不领用、不结单、不判拒）");
    // 硬证据：租约目录的**文件名与内容摘要**都不变（只比摘要，不打印租约内容）、events.jsonl 逐字节不变。
    const leasesAfter = snapshotLeaseDir(ws.graphRoot);
    assert.deepEqual(diffLeaseSnapshots(leasesBefore, leasesAfter), [],
      `requests/.authorities/ 的文件集与内容摘要必须不变（after=${describeLeaseSnapshot(leasesAfter)}）`);
    assert.equal(readFileSync(join(ws.graphRoot, "events.jsonl"), "utf8"), rawEventsBefore, "events.jsonl 必须逐字节不变");
    // 关键边界：**在线/离线绝不从心跳表推导** —— 载荷里没有任何 heartbeat/online 字段，
    // 独立看板只显示「最后汇报于 X 前」（见 ⑤⑥ 用例）。这里断言载荷确实没有这类字段。
    assert.ok(!/heartbeat|"online"/.test(JSON.stringify(boardPayload(ws.graphRoot))), "载荷不得携带心跳/在线字段");
  } finally {
    cleanup();
  }
});

test("g-667 ⑪ 要求 delivered 的纸条：不改目标状态、不被自动领用；非通道身份领用被拒且零副作用", () => {
  const { ws, goalId, cleanup } = workspace("gate");
  try {
    const seeded = seedNotes(ws.graphRoot, goalId);
    const statusOf = () => {
      const b = boardPayload(ws.graphRoot) as any;
      const all = [...b.versions.flatMap((v: any) => v.goals ?? []), ...(b.standalone ?? []), ...(b.backlog ?? [])];
      return all.find((g: any) => g.id === goalId)?.status;
    };
    const statusBefore = statusOf();
    assert.ok(statusBefore && statusBefore !== "delivered");

    // ① 只读投影：纸条可见（intent 原样透出），目标状态一字不动
    const notes = readBoardNotes(ws.graphRoot);
    const target = notes.todo.find((n) => n.id === seeded.delivered.id);
    assert.ok(target, "delivered 请求纸条必须可见");
    assert.equal(statusOf(), statusBefore, "纸条存在绝不导致状态迁移");

    // ② 负向：非通道身份（伪造主管会话）领用 ⇒ 拒绝，且不产生 claimed 事件
    const foreign = new RequestAuthority(ws.graphRoot, "serve");
    try {
      assert.throws(
        () => foreign.claimRequest(seeded.delivered.id, { session_id: "session-supervisor-1", actor: "agent:session-supervisor-1", verified: true, auth_basis: "dsh-session-bound" }, foreign.rootFingerprint),
        (e: any) => e?.reason === "unauthorized_consumer",
        "非通道身份必须被 core 拒绝（身份不可自造）",
      );
    } finally { foreign.close(); }
    const events = readEvents(ws.graphRoot);
    assert.ok(!events.some((e) => e.event === "request.claimed" && e.details?.request_id === seeded.delivered.id), "拒绝领用不得留下 claimed 事件");
    assert.ok(events.some((e) => e.event === "request.consume_denied"), "拒绝必须留痕（consume_denied）");
    assert.equal(statusOf(), statusBefore, "拒绝后目标状态仍不变");
    const after = readBoardNotes(ws.graphRoot);
    assert.equal(after.todo.find((n) => n.id === seeded.delivered.id)?.step, "created", "被拒领用后纸条仍是排队态（未被自动领取）");
  } finally {
    cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 判据 ⑧：i18n 双语对称（客户端）
// ─────────────────────────────────────────────────────────────────────────────

/** 从 `i18n.js` 源码里取 zh / en 两个字面量字典（与既有 i18n 测试同口径：截取对象字面量后求值）。 */
function loadClientDictionaries() {
  const src = readFileSync(join(process.cwd(), "dsh-graph-host", "lib", "client", "i18n.js"), "utf8");
  const zhStart = src.indexOf("const zh = {");
  const enStart = src.indexOf("const en = {");
  assert.ok(zhStart > 0 && enStart > zhStart, "i18n.js 必须含 zh/en 两个字面量字典");
  const pick = (from: number, until: number) => {
    const literalStart = src.indexOf("{", from);
    const literalEnd = src.lastIndexOf("\n    };", until);
    assert.ok(literalEnd > literalStart && literalEnd < until, "字典必须以 4 空格缩进的 `};` 结束");
    return vm.runInNewContext(`(${src.slice(literalStart, literalEnd + "\n    }".length)})`);
  };
  return { zh: pick(zhStart, enStart), en: pick(enStart, src.indexOf("// --- locale 集成辅助函数 ---")) };
}

test("g-667 ⑧ 新增文案 zh/en 对称：notes-panel 声明的每个键两侧都有、且 en 不含 CJK", () => {
  const { zh, en } = loadClientDictionaries();
  const panel = readFileSync(join(process.cwd(), "dsh-graph-host", "lib", "client", "notes-panel.js"), "utf8");
  const start = panel.indexOf("const NOTE_I18N_KEYS = [");
  const end = panel.indexOf("];", start);
  assert.ok(start > 0 && end > start, "notes-panel.js 必须声明 NOTE_I18N_KEYS（新增文案清单）");
  const listLiteral = panel.slice(panel.indexOf("[", start), end + 1);
  const keys: string[] = vm.runInNewContext(`(${listLiteral})`);
  assert.ok(Array.isArray(keys) && keys.every((k) => typeof k === "string"), "NOTE_I18N_KEYS 必须是字符串数组");
  assert.ok(keys.length >= 40, `新增文案必须成批登记（实得 ${keys.length}）`);
  const missingZh = keys.filter((k) => typeof zh[k] !== "string" || !zh[k].trim());
  const missingEn = keys.filter((k) => typeof en[k] !== "string" || !en[k].trim());
  assert.equal(missingZh.length, 0, `zh 缺键：${missingZh.slice(0, 8).join(", ")}`);
  assert.equal(missingEn.length, 0, `en 缺键：${missingEn.slice(0, 8).join(", ")}`);
  const cjk = keys.filter((k) => /[\u4e00-\u9fff]/.test(en[k]));
  assert.equal(cjk.length, 0, `en 文案不得含中文：${cjk.slice(0, 5).join(", ")}`);
  // 全量对称：zh / en 键集合完全相同（不得只加单侧）
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), "client i18n zh/en 键集合必须完全相同");
  // 降级文案必须**真的**是降级（含「前」/「ago」），且不得出现「在线/online」这种拿不到的事实
  assert.match(zh["supervisor.lastReport"], /\{age\}/);
  assert.match(zh["supervisor.lastReport"], /前/);
  assert.match(en["supervisor.lastReport"], /ago/i);
  assert.doesNotMatch(zh["supervisor.lastReport"], /在线|online/i);
  // 意图标签两侧都要有（g-678：卡片快捷按钮的 `quick.*` 已随按钮一并删除）
  for (const k of ["notes.intent.polish", "notes.intent.dispatch"]) {
    assert.ok(zh[k] && en[k], `${k} 必须双语`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 判据 ④ + ⑨：客户端真源与 statusline 挂载（静态契约）
// ─────────────────────────────────────────────────────────────────────────────

test("g-667 ④⑨ 客户端真源与 statusline 挂载：chip 在 SupervisorBar 内、dist 由构建脚本产出", () => {
  const clientDir = join(process.cwd(), "dsh-graph-host", "lib", "client");
  const panelSrc = readFileSync(join(clientDir, "notes-panel.js"), "utf8");
  const barSrc = readFileSync(join(clientDir, "supervisor-bar.js"), "utf8");
  const kanbanSrc = readFileSync(join(clientDir, "kanban.js"), "utf8");
  const buildSrc = readFileSync(join(process.cwd(), "scripts", "build-client.sh"), "utf8");
  const distSrc = readFileSync(join(process.cwd(), "dist", "lib", "client.js"), "utf8");

  // ④ chip 必须由 SupervisorBar 渲染（同一 DOM 树 = 随 statusline 显隐），而不是独立浮层组件
  const barStart = barSrc.indexOf("function SupervisorBar(props)");
  assert.ok(barStart > 0, "supervisor-bar.js 必须仍定义 SupervisorBar");
  const barBody = barSrc.slice(barStart);
  assert.match(barBody, /NoteStatusChip/, "SupervisorBar 必须渲染纸条 chip（statusline 内）");
  assert.match(barBody, /className: "dg-supervisor/, "statusline 容器类名不变");
  assert.match(barSrc, /function StandaloneSupervisorStatus/, "独立形态的降级状态行必须存在");
  assert.match(barSrc, /dgT\("supervisor\.lastReport"/, "降级栏位必须显示「最后汇报于 X 前」");
  const barCode = barSrc.split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)) // 去行注释与 JSDoc 块
    .map((l) => l.replace(/\/\/.*$/, ""))
    .join("\n");
  assert.doesNotMatch(barCode, /heartbeat_at/, "客户端代码不得读取 .authorities 心跳冒充在线（注释提及不算）");
  // kanban：chip 数据来自 board payload 的 notes，且独立形态同样渲染 statusline
  assert.match(kanbanSrc, /notes: b\.notes/, "chip 数据必须来自 board.notes（core 唯一投影）");
  // 根指纹（g-667 返工 BLOCKER#2）：页面**不得**本地算哈希，必须从只读接口一次性 pin 权威指纹。
  // 反面证据（返工前）：`sha256(workspace)` 与权威 `sha256(realpath(<ws>/.dsh-graph))` 恒不一致
  // ⇒ 插件形态 409 root_fingerprint_mismatch；独立形态 workspace 标识 "standalone" 非常规路径
  // ⇒ 恒 null ⇒ 按钮永久禁用、表单/归档恒 400 missing_root_fingerprint。浏览器也没有 realpath。
  // g-668（返工非阻塞#1）：pin 入口收敛为**单个** `usePinnedRequestStatus`（一次 GET 同时拿到
  // 根指纹与接收方可用性）。旧的 `usePinnedRootFingerprint` / `usePinnedReceiverBound` 两个 hook
  // 各自 fetch 同一个 URL ⇒ 挂载发两次相同请求，已删除且不得回归。
  assert.match(kanbanSrc, /usePinnedRequestStatus\(/, "页签必须从只读接口 pin 权威根指纹");
  assert.doesNotMatch(kanbanSrc, /usePinnedRootFingerprint\(|usePinnedReceiverBound\(/, "不得回归为两个各自 fetch 的 pin hook");
  assert.match(panelSrc, /async function dgPinRootFingerprint\(/, "pin 入口必须存在且走只读 GET");
  assert.match(panelSrc, /rootFingerprint/, "pin 必须读取服务端只读接口下发的 rootFingerprint");
  // 本地哈希那条错路必须已经彻底移除（函数与调用都不许留，避免再次被误用）。
  assert.doesNotMatch(kanbanSrc, /dgNoteFingerprintFor\(/, "页面不得再在本地算根指纹");
  assert.doesNotMatch(panelSrc, /function dgRootFingerprintSync\(/, "客户端不得保留本地 SHA-256 指纹实现");
  assert.doesNotMatch(panelSrc, /function dgNoteFingerprintFor\(/, "客户端不得保留「按 workspace 算指纹」入口");

  // ⑨ 真源在 lib/client/*.js，由 build-client.sh 拼接；dist 必须带生成标记
  assert.ok(buildSrc.includes('"notes-panel"'), "build-client.sh 必须把 notes-panel 纳入拼接");
  assert.ok(distSrc.startsWith("// ⚠️ GENERATED FILE — DO NOT EDIT DIRECTLY"), "dist/lib/client.js 必须是构建产物");
  assert.ok(distSrc.includes("function NoteStatusChip("), "构建产物必须包含纸条 chip（说明构建确实跑过）");
  assert.ok(panelSrc.includes("expected_root_fingerprint"), "写纸条必须带页面根指纹（服务端门禁要求）");
  assert.ok(panelSrc.includes("/api/dsh-graph/requests"), "写入口必须是既有纸条路由（不新增写路由）");
  // g-678（负责人 2026-12-16 裁决 ①）：卡片泳道上的两枚快捷按钮已删除，对应断言随之删除。
  // 面板模块内仍**只写纸条**（作废/归档通道）：不得出现派发/状态迁移/结单的调用。
  for (const forbidden of ["graph_start_attempt", "/start-execution", "define-polish", "claimRequest", "ackRequest", "transition("]) {
    assert.ok(!panelSrc.includes(forbidden), `纸条面板不得直接执行任何事（出现 ${forbidden}）`);
  }
});

test("g-667 ⑪ 只读端点零副作用：投影绝不自建权威（不得凭空写出 requests/.authorities 租约）", () => {
  const { ws, goalId, cleanup } = workspace("readonly-projection");
  try {
    seedNotes(ws.graphRoot, goalId);
    closeBoardNotes(ws.graphRoot); // 断开登记 ⇒ 投影只剩纯只读折叠
    const before = snapshotTree(ws.graphRoot);
    const notes = readBoardNotes(ws.graphRoot, { fresh: true });
    assert.equal(notes.unavailable, null, "即使没有登记权威，只读投影也必须可用（纯折叠）");
    assert.ok(notes.todo.length + notes.doing.length + notes.done.length > 0, "纯折叠仍要给出真实三态");
    assert.deepEqual(diffTrees(before, snapshotTree(ws.graphRoot)), [], "只读投影不得写盘：权威/租约/目录一个都不许新增");
  } finally {
    cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// g-667 返工：归档链路的两处真实缺陷（BLOCKER#1 / BLOCKER#3）
// ─────────────────────────────────────────────────────────────────────────────

test("g-667 返工 BLOCKER#1 归档 URL：`/archive` 必须是**路径段**，绝不能拼在 query 之后", () => {
  // 直接从真源里取出 `dgArchiveNotesUrl` **真实执行**（不是匹配源码字符串）——「代码里有」不算数，
  // 跑出来的串才算。抽出函数体后在独立作用域里求值，避免把整个客户端 bundle 拉进来。
  const panelSrc = readFileSync(join(process.cwd(), "dsh-graph-host", "lib", "client", "notes-panel.js"), "utf8");
  const start = panelSrc.indexOf("function dgArchiveNotesUrl(collectionUrl) {");
  assert.ok(start >= 0, "必须存在 dgArchiveNotesUrl 这个入��");
  const body = panelSrc.slice(start, panelSrc.indexOf("\n    }\n", start) + 6);
  const fn = new Function(`${body}; return dgArchiveNotesUrl;`)() as (u: string) => string | null;

  const wsEnc = encodeURIComponent("/home/u/ws");
  assert.equal(fn(`/api/dsh-graph/requests?workspace=${wsEnc}`), `/api/dsh-graph/requests/archive?workspace=${wsEnc}`,
    "归档 url 必须是 requests/archive + 原 query");
  assert.equal(fn("/api/dsh-graph/requests"), "/api/dsh-graph/requests/archive", "无 query 时也要正确加路径段");
  // 反面证据：旧实现 `${url}/archive` 会产出下面这个**错误**串（query 值被 /archive 污染），
  // 服务端路由看到的仍是集合路由 ⇒ 点击归档反而新建一张纸条。这里断言新实现不会再产出它。
  const oldWrong = `/api/dsh-graph/requests?workspace=${wsEnc}/archive`;
  assert.notEqual(fn(`/api/dsh-graph/requests?workspace=${wsEnc}`), oldWrong, "不得再产出 `?workspace=.../archive` 这种被污染的 url");
  assert.equal(fn("/api/dsh-graph/other"), null, "非预期形状必须返回 null（调用方禁用入口），不得臆造 url");
});

test("g-667 返工 BLOCKER#3 foldOnly 归类：cleaned 必须是终态，rejected 不得双桶重复计数", () => {
  const { ws, goalId, cleanup } = workspace("foldonly-lanes");
  try {
    const auth = new RequestAuthority(ws.graphRoot, "dsh-plugin");
    writeSupervisorSession(ws.graphRoot, auth.id, "g667-note-intents");
    const fp = auth.rootFingerprint;
    const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
    const mk = (reason: string) => auth.createRequest({ source: src, target: { goal: goalId, action: "note", payload: {} }, reason }, fp).id;

    // ① 一条被显式清理（request.cleaned，终态）的纸条：文件仍留在 todo/。
    const cleaned = mk("会被 cleaned");
    appendEvent(ws.graphRoot, { event: "request.cleaned", actor: "human:web", details: { request_id: cleaned, reason: "manual_clean" } });
    // ② 一条被拒绝且**已离开**三态目录的纸条：只能进 rejected 桶。
    const rejected = mk("会被 rejected");
    appendEvent(ws.graphRoot, { event: "request.rejected", actor: "human:web", details: { request_id: rejected, reason: "malformed_or_tampered" } });
    rmSync(join(ws.graphRoot, "requests", "todo", `${rejected}.md`), { force: true });
    auth.close();

    // 断开登记 ⇒ 强制走 foldOnly（纯只读折叠）分支。
    closeBoardNotes(ws.graphRoot);
    const notes = readBoardNotes(ws.graphRoot, { fresh: true });
    assert.equal(notes.unavailable, null);
    assert.deepEqual(notes.diagnostics, {}, "确属 foldOnly 分支（diagnostics 为空）");

    // ① `cleaned` 必须被认成**终态**。旧缺陷：它不在 EVENT_KINDS 里 ⇒ 折叠停在「最后已知状态」
    //    ⇒ step 仍是 created，看起来像一张没处理过的在途纸条。
    const cleanedNote = notes.todo.find((n) => n.id === cleaned);
    assert.ok(cleanedNote, "被清理的纸条文件仍在 todo/ ⇒ 仍应可见（用户要能看到它，不是静默消失）");
    assert.equal(cleanedNote.step, "gc_reclaimed",
      `被 cleaned 的纸条必须显示终态步骤（旧缺陷会停在 created；实际 ${cleanedNote.step}）`);
    assert.equal(cleanedNote.rejection?.event, "request.cleaned", "终态原因必须来自事件流");

    // ② 已离开三态目录的 rejected 纸条：只进 rejected 桶，绝不同时出现在 todo（旧缺陷的双桶污染）。
    assert.ok(!notes.todo.some((n) => n.id === rejected), "被 rejected 的纸条不得同时出现在 todo");
    assert.equal(notes.rejected.filter((n) => n.id === rejected).length, 1, "被 rejected 的纸条必须恰好出现一次");
    assert.equal(notes.counts.rejected, notes.rejected.length, "计数必须与桶长度一致");
    assert.equal(notes.counts.todo, notes.todo.length, "计数必须与桶长度一致");
  } finally {
    cleanup();
  }
});
