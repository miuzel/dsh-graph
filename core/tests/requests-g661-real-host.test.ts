/**
 * g-661 判据 1/9（BLOCK 3 返工）：**真实宿主 + 真实事件接线**端到端。
 *
 * 与上一版的关键差别：本版**不另建测试私有 poller**，而是直接使用
 * `apply()` 在 `dsh-graph-host/index.js` 里注册的**真实** `ctx.on("agent/status")` /
 * `ctx.on("agent/created")` → `onStatus` / `onCreated` / `armRootFor` → 真实 `RequestAuthority`
 * → 真实 `agent.send(message,"next-turn",true)`。测试只通过**公开入口**（看板路由的
 * write/claim/ack）与**真实宿主事件**（`h.fake.hold()` 让真实 `h.parent` 真的跑 running→idle）
 * 来驱动，绝手工调用 `arm`/`markDirty`/`noteStatus`。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs, { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeRealHost } from "./_g610-real-host.ts";
import { getRequestRuntime, getRequestGateway } from "../../dist/index.js";
import { readEvents } from "../events.ts";
import { requestRootFingerprint } from "../requests.ts";
import * as distBoardNotes from "../../dist/core/board-notes.js";

/**
 * g-686 att-003：宿主 `graph_*` 工具面的**真源** = `dsh-graph-host/index.js` 的 `const tools = [...]`
 * （`apply()` 里 `tools.map((t) => ctx.tools.register(t.def))` 是唯一注册路径，逐字来自该数组）。
 *
 * 为什么不从 `READ_ONLY_COMMAND_NAMES` / `WRITE_MODE_COMMAND_NAMES` 推导：那两份清单是 **MCP/Web
 * 服务面**（44 名），与宿主工具面（59 名）不是同一集合——`graph_start_attempt` / `graph_help` /
 * `graph_memory_recall` 等 31 个工具只在宿主注册，而 `graph_board` / `graph_events` 等 17 个只在
 * 服务面注册。用服务的清单去断言宿主计数会**静默放行**大批真实注册面变化。
 */
const HOST_TOOL_DEF_NAMES: readonly string[] = (() => {
  const src = readFileSync(join(import.meta.dirname, "../../dsh-graph-host/index.js"), "utf8");
  const start = src.indexOf("  const tools = [");
  assert.ok(start >= 0, "必须在 dsh-graph-host/index.js 里找到 `const tools = [` 定义表");
  // 从 `[` 起做**括号配平**扫描（工具定义内含嵌套对象/数组/字符串），取出整张表再取 name。
  let i = src.indexOf("[", start);
  let depth = 0;
  let end = -1;
  for (; i < src.length; i += 1) {
    if (src[i] === "[") depth += 1;
    else if (src[i] === "]") {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > start, "工具定义表的括号必须配平");
  const names = Array.from(src.slice(start, end).matchAll(/name:\s*"([a-z_]+)"/g), (m) => m[1]);
  assert.ok(names.length > 0, "工具定义表必须至少解析出一个工具名");
  return names;
})();

/** 按事件名读事件流（诊断用）。 */
const eventsOf = (root: string, name: string) => readEvents(root).filter((e) => e.event === name);

/** 等一个条件成立（真实宿主事件是异步的；有界轮询，不引入真实长等待）。 */
async function until(fn: () => boolean, label: string, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`超时未满足：${label}`);
}

/** 汇总主管会话日志（真实 transcript）。 */
const transcriptOf = (h: any) => JSON.stringify(h.parent.session.log ?? []);

test("criterion 9/1（真实接线）：看板写入 → 回合结束后轮询 → 真实 agent.send 唤醒 idle 主管", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());

  // apply 已在 makeRealHost 内执行 ⇒ 真实运行时与网关就位（能力齐备的真实栈）。
  const gateway = getRequestGateway();
  const runtime = getRequestRuntime();
  assert.ok(gateway, "真实 apply 后必须存在读写入口（路径 A 已接线）");
  assert.ok(runtime, "真实 apply 后必须存在轮询运行时");

  // ① 通过**看板入口**写一张纸条（走 checkRequestWriteGate + createRequest + markDirty）。
  const fp = gateway!.snapshot(h.ws).rootFingerprint;
  const written = gateway!.write(h.ws, {
    goal: "g-661", action: "note", reason: "真实接线：请主管评估这条纸条",
    expected_root_fingerprint: fp,
  });
  assert.equal(written.ok, true, `写入必须成功（实得 ${JSON.stringify(written).slice(0, 160)}）`);
  const requestId: string = written.request.id;

  // ② 主管真实处于 idle；等真实 onEvent 链路把纸条投递出去（防抖 2s）。
  assert.equal(h.parent.status, "idle");
  await until(() => transcriptOf(h).includes(requestId), "主管会话读到纸条摘要");

  // ③ 投递形态必须是复用 agent.send(next-turn, force) 的那条插件独有消息。
  const transcript = transcriptOf(h);
  assert.ok(transcript.includes("dsh-graph-request"), "投递消息必须带插件独有 source.kind（不冒充 user/human）");
  assert.ok(transcript.includes("永不自动执行"), "摘要必须明示纸条不自动执行");
  // 主管真的跑完了一轮（不只是排队）。
  await until(() => transcriptOf(h).includes("turn/end"), "主管唤醒后跑完一轮");

  // ④ 轮询审计面可观测：确有扫描与投递。
  const audit = (runtime as any).audit();
  assert.ok(audit.scans >= 1, "必须发生真实扫描");
  assert.ok(audit.deliveries >= 1, "必须发生真实投递");
});

test("criterion 9/1（真实接线）：主管 running 期间零投递，回合结束后才投递", async (t) => {
  const h = await makeRealHost();
  t.after(() => { h.fake.releaseAll(); return h.shutdown(); });
  const gateway = getRequestGateway()!;

  // 让真实主管**真的**进入 running：hold 住 LLM 适配器，再用真实 send 驱动一轮。
  // 这不是伪造 status 字段——`agent/status` 由宿主在真实回合起止时发出。
  h.fake.hold();
  h.parent.send(h.modules.llm.createUserMessage({
    content: [{ type: "text", text: "hold-turn" }], source: { kind: "user" },
  }), "next-turn", true);
  await until(() => h.parent.status === "running", "主管进入真实 running");

  const written = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "running 期间不得打断", expected_root_fingerprint: gateway.snapshot(h.ws).rootFingerprint });
  assert.equal(written.ok, true);
  const requestId: string = written.request.id;

  // running 期间：给足时间（> 防抖 2s + 冷却 15s 的观察窗口不是必须，但要确认不投递）。
  await new Promise((r) => setTimeout(r, 3_500));
  assert.equal(h.parent.status, "running", "主管仍在真实 running");
  assert.ok(!transcriptOf(h).includes(requestId), "running 期间绝不投递（不打断进行中的回合）");

  // 回合结束：释放 hold ⇒ 真实 running → idle 事件由宿主发出 ⇒ 才会投递。
  h.fake.releaseAll();
  await until(() => h.parent.status === "idle", "主管回到 idle");
  await until(() => transcriptOf(h).includes(requestId), "回合结束后投递");
});

// g-668（负责人裁定）：纸条是持久化投递载体，无主管在线 ≠ 丢失，只是延迟送达 ⇒ **照写**，
// 并以 `supervisorBound: false` 让 UI 提示「已存下、需到 TUI 提醒主管提取」。
test("g-668 criterion 5/6（真实接线·插件侧）：无已登记主管 ⇒ **照写落盘** 并回报 supervisorBound=false", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const gateway = getRequestGateway()!;

  // 抹掉主管登记 ⇒ 不再是拒绝条件，而是「无接收方」提示口径。
  fs.writeFileSync(join(h.root, "project.yaml"), "modules:\n  request_notes: true\nsupervisor:\n  session: null\n");
  const written = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "无主管时也要存下", expected_root_fingerprint: gateway.snapshot(h.ws).rootFingerprint });
  assert.equal(written.ok, true, `无主管不得再拒绝写入：${JSON.stringify(written)}`);
  assert.equal(written.status, 201);
  assert.equal(written.supervisorBound, false, "必须如实回报无在线主管（供 UI 提示人工提醒）");
  // 真实落盘 todo/ 且补 request.created。
  const todo = join(h.root, "requests", "todo");
  const files = fs.existsSync(todo) ? fs.readdirSync(todo) : [];
  assert.equal(files.length, 1, `纸条必须真实落盘 todo/：${JSON.stringify(files)}`);
  assert.ok(files[0].startsWith(String(written.request.id)));
  // 只读诊断（HTTP GET 的**唯一**数据来源）同样如实报 supervisorBound=false，且仍给根指纹。
  const diag = gateway.snapshot(h.ws);
  assert.equal(diag.ok, true);
  assert.equal(diag.supervisorBound, false);
});

test("criterion 2/6（真实接线）：非主管会话领用/结单被拒；主管可行", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const gateway = getRequestGateway()!;

  const written = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "领用/结单鉴权", expected_root_fingerprint: gateway.snapshot(h.ws).rootFingerprint });
  assert.equal(written.ok, true);
  const requestId: string = written.request.id;

  // BLOCK#2 / 方案 1：HTTP 消费面**已撤除** —— 自报 session_id 一律拒绝（宁可少一个入口也不伪验）。
  const viaHttp = gateway.claim(h.ws, { id: requestId, session_id: "sess-dead-ghost" });
  assert.equal(viaHttp.ok, false, "HTTP 不得再用 body.session_id 消费");
  assert.equal(viaHttp.status, 403);
  assert.equal(viaHttp.reason, "tool_only_consumption");
  assert.equal(gateway.ack(h.ws, { id: requestId, session_id: h.parent.id, verdict: "accepted", note: "x" }).status, 403);

  // 零活跃会话时伪造的 session_id 绝不能落 verified:true（复核的实证场景）。
  assert.equal(eventsOf(h.root, "request.claimed").some((e: any) => e.details?.claimed_by_session === "sess-dead-ghost"), false,
    "伪造会话绝不得写入 claimed 事件");

  // 真实工具路径：身份取 ex.agent.session.id（这里用真实 parent agent 执行工具）。
  const claimTool = h.tools.get("graph_claim_request");
  const ackTool = h.tools.get("graph_ack_request");
  assert.ok(claimTool && ackTool, "两个消费工具必须注册");
  const exec = { agent: h.parent, signal: new AbortController().signal };
  // 非主管会话调用（另一个真实 Agent，但不是本 root 登记主管）⇒ 拒绝。
  // 注意：它同时带着本 root 的 workspace，所以走到核心的授权判定（而不是更早的参数门禁）。
  const strangerExec = {
    agent: { session: { id: "sess-not-supervisor", header: { cwd: h.ws } } },
    signal: new AbortController().signal,
  };
  const foreign = await claimTool.execute({ id: requestId }, strangerExec);
  assert.equal(foreign.ok, false, "非主管调用必须被拒");
  assert.equal(foreign.code, "unauthorized_consumer", "必须由核心授权拒绝，而不是参数门禁");
  // 连 workspace 都没有的调用方更要拒绝（参数门禁，先于任何懒创建）。
  const noWs = await claimTool.execute({ id: requestId }, { agent: { session: { id: "sess-no-ws" } }, signal: new AbortController().signal });
  assert.equal(noWs.ok, false, "无 workspace 的调用方必须被拒");

  // 真主管 ⇒ 领用成功，事件带真实 session 且 verified:true。
  const claimed = await claimTool.execute({ id: requestId }, exec);
  assert.equal(claimed.ok, true, `主管领用必须成功（实得 ${JSON.stringify(claimed).slice(0, 160)}）`);
  const claimEvent = eventsOf(h.root, "request.claimed").at(-1);
  assert.equal(claimEvent?.details?.claimed_by_session, h.parent.id, "claimed 事件必须记录真实宿主会话");
  assert.equal(claimEvent?.details?.verified, true, "真实宿主身份才允许 verified:true");

  // 真主管结单 ⇒ 成功，done/ 出现人读回执。
  const acked = await ackTool.execute({ id: requestId, verdict: "accepted", note: "已评估" }, exec);
  assert.equal(acked.ok, true, `主管结单必须成功（实得 ${JSON.stringify(acked).slice(0, 160)}）`);
  assert.ok(fs.existsSync(join(h.root, "requests", "done", `${requestId}.md`)), "done/ 必须留下人读回执");
});

test("criterion 5/6（真实接线）：根指纹不符 ⇒ 拒绝写入（防跨工作区串写）", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const gateway = getRequestGateway()!;
  const denied = gateway.write(h.ws, {
    goal: "g-661", action: "note", reason: "错根写入应被拒",
    expected_root_fingerprint: "ffffffffffffffff",
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "root_fingerprint_mismatch");
});

test("BLOCK#3：缺 expected_root_fingerprint ⇒ 拒绝写入（不回退成恒等式）", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const gateway = getRequestGateway()!;
  const denied = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "未给指纹" });
  assert.equal(denied.ok, false, "缺指纹必须 fail-closed");
  assert.equal(denied.status, 400);
  assert.equal(denied.reason, "expected_root_fingerprint_required");
});

// g-668：陈旧主管不再是拒绝条件，但**仍不得**被当成「在线接收方」—— 否则 UI 会误报已送达。
test("BLOCK#3 / g-668：陈旧主管（登记在册但 Agent 不活跃）⇒ 照写但 supervisorBound=false", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const gateway = getRequestGateway()!;
  const fp = gateway.snapshot(h.ws).rootFingerprint;
  // 主管会话改成 registry 里不存在的 id ⇒ 静态 project.yaml 有值但无 live Agent。
  fs.writeFileSync(join(h.root, "project.yaml"), "modules:\n  request_notes: true\nsupervisor:\n  session: sess-stale-supervisor\n");
  const written = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "陈旧主管下也要存下", expected_root_fingerprint: fp });
  assert.equal(written.ok, true, `陈旧主管不得再拒绝写入：${JSON.stringify(written)}`);
  assert.equal(written.supervisorBound, false, "陈旧主管绝不能被当成在线接收方（不能只读 project.yaml 静态字符串）");
  assert.equal(gateway.snapshot(h.ws).supervisorBound, false, "诊断口径同样必须如实为 false");
  const todo = join(h.root, "requests", "todo");
  assert.equal(fs.existsSync(todo) ? fs.readdirSync(todo).length : 0, 1, "纸条照常落盘");
});

test("BLOCK#1：卸载后 gateway 为 null，残留引用一律 503 且不懒建权威", async (t) => {
  const h = await makeRealHost();
  const gateway = getRequestGateway()!;
  assert.ok(gateway, "启用时存在句柄");
  const fp = gateway.snapshot(h.ws).rootFingerprint;
  await h.shutdown();
  assert.equal(getRequestGateway(), null, "卸载后模块句柄必须置空（BLOCK#1 的核心回归）");
  // 残留引用（旧闭包）不得再写/懒建权威。
  const stale = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "卸载后不应写入", expected_root_fingerprint: fp });
  assert.equal(stale.ok, false, "卸载后写入必须失败");
  assert.equal(stale.status, 503);
  assert.equal(stale.reason, "request_channel_closed");
  assert.equal(gateway.claim(h.ws, { id: "x" }).status, 503);
  assert.equal(gateway.ack(h.ws, { id: "x" }).status, 503);
});

test("criterion 1/8（真实接线）：注册面与宿主工具定义表一致，纸条只保留一条 HTTP 写入/诊断路由", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  // g-686 att-003：原为魔法数 57，新增 `graph_set_goal_scope` 后变 58 ⇒ integration/full 全红。
  // 改为**从宿主真源推导**（`dsh-graph-host/index.js` 的 `const tools = [...]` 是 `apply()` 唯一注册来源），
  // 以后新增工具无需手改本断言；同时保留**下界守卫**，工具被静默删除仍会变红。
  const registeredNames = h.registered.map((d: any) => d.name);
  assert.equal(new Set(registeredNames).size, registeredNames.length, "注册名不得重复");
  assert.deepEqual(
    [...registeredNames].sort(),
    [...HOST_TOOL_DEF_NAMES].sort(),
    "真实宿主注册的工具面必须与 dsh-graph-host 工具定义表逐名一致（新增/删除工具都在这里显式对账）",
  );
  assert.ok(registeredNames.length >= 59, `工具面只增不减：下界 59，实得 ${registeredNames.length}`);
  const { getRegisteredRoutes } = await import("../../dist/index.js") as any;
  const routes = getRegisteredRoutes();
  if (routes) {
    const all = [...(routes.exact ?? []), ...(routes.prefixes ?? [])].map((r: any) => r.path);
    assert.ok(all.includes("/api/dsh-graph/requests"), "纸条写入/诊断路由必须注册");
    // 方案 1：HTTP 消费面**已撤除**，不得再出现 claim/ack 路由（免得留一条伪验入口）。
    assert.ok(!all.includes("/api/dsh-graph/requests/claim"), "HTTP claim 路由必须不存在");
    assert.ok(!all.includes("/api/dsh-graph/requests/ack"), "HTTP ack 路由必须不存在");
  }
});


// ── BLOCK#1（第 4 轮）：默认**相对根**配置下写→领用→结单必须全通 ──────────────────
// 复核实证：把 `rootFor(ex)`（已含 .dsh-graph）当 workspace 传给 consume()，二次拼根成
// `<ws>/.dsh-graph/.dsh-graph` ⇒ 领用 100% 失败。此前的 real-host 全部用绝对根夹具，旁路了该路径。
test("BLOCK#1：relativeRoot（生产默认配置）下 写入 → graph_claim_request → graph_ack_request 全通", async (t) => {
  const h = await makeRealHost({ relativeRoot: true });
  t.after(() => h.shutdown());
  const gateway = getRequestGateway()!;
  assert.ok(gateway, "相对根配置下纸条通道必须启用");

  const fp = gateway.snapshot(h.ws).rootFingerprint;
  const written = gateway.write(h.ws, {
    goal: "g-661", action: "note", reason: "相对根端到端", expected_root_fingerprint: fp,
  });
  assert.equal(written.ok, true, `相对根下写入必须成功（实得 ${JSON.stringify(written).slice(0, 160)}）`);
  const requestId: string = written.request.id;

  const exec = { agent: h.parent, signal: new AbortController().signal };
  const claimed = await h.tools.get("graph_claim_request").execute({ id: requestId }, exec);
  assert.equal(claimed.ok, true, `相对根下领用必须成功（实得 ${JSON.stringify(claimed).slice(0, 200)}）`);
  assert.notEqual(claimed.code, "E_NOT_INITIALIZED", "绝不得再出现双重拼根导致的 E_NOT_INITIALIZED");

  const acked = await h.tools.get("graph_ack_request").execute(
    { id: requestId, verdict: "accepted", note: "相对根结单" }, exec,
  );
  assert.equal(acked.ok, true, `相对根下结单必须成功（实得 ${JSON.stringify(acked).slice(0, 200)}）`);
  assert.ok(fs.existsSync(join(h.root, "requests", "done", `${requestId}.md`)), "done/ 必须留下回执");
});

test("BLOCK#1：未初始化/未配置工作区调用消费工具 ⇒ 纸条默认关闭拒绝且零目录副作用（todo/ 与 .authorities/ 都不创建）", async (t) => {
  const h = await makeRealHost({ relativeRoot: true });
  t.after(() => h.shutdown());
  // 构造一个**未初始化**的相对根 workspace（没有任何 events.jsonl / .dsh-graph）
  const fresh = mkdtempSync(join(tmpdir(), "g661-uninit-"));
  t.after(() => { try { fs.rmSync(fresh, { recursive: true, force: true }); } catch { /* ignore */ } });
  const graphDir = join(fresh, ".dsh-graph");
  const fakeAgent = { session: { id: h.parent.id, header: { cwd: fresh } } };
  const exec = { agent: fakeAgent, signal: new AbortController().signal };
  const out = await h.tools.get("graph_claim_request").execute({ id: "202612140400.0000000000000000" }, exec);
  assert.equal(out.ok, false, "未初始化必须如实拒绝");
  assert.equal(out.reason, "request_notes_disabled", "未配置工作区按默认关闭纸条（绝不自动 init 或静默放行）");
  assert.equal(fs.existsSync(graphDir), false, "读路径不得创建 .dsh-graph（零 init 副作用）");
  assert.equal(fs.existsSync(join(graphDir, "requests", "todo")), false, "不得创建 todo/");
  assert.equal(fs.existsSync(join(graphDir, "requests", ".authorities")), false, "不得创建 .authorities/");
});

test("g-667 返工 BLOCKER#3：插件必须登记共享权威 ⇒ 归档不再恒 409 request_authority_unavailable", async (t) => {
  const h = await makeRealHost({ relativeRoot: true });
  t.after(() => h.shutdown());

  // 造一张**已完成**的纸条（经公开入口：看板写入 → 主管领用 → 结单）。
  const gateway = getRequestGateway();
  assert.ok(gateway, "真实 apply 后必须有网关");
  const ws = gateway!.snapshot(h.ws);
  const fp = ws.rootFingerprint;
  const written = gateway!.write(h.ws, { goal: "g-667", action: "note", reason: "待归档的已完成纸条", expected_root_fingerprint: fp });
  assert.equal(written.ok, true, `写入必须成功（实得 ${JSON.stringify(written).slice(0, 160)}）`);
  const id: string = written.request.id;
  const exec = { agent: h.parent, signal: new AbortController().signal };
  assert.equal((await h.tools.get("graph_claim_request").execute({ id }, exec)).ok, true, "领用必须成功");
  assert.equal((await h.tools.get("graph_ack_request").execute({ id, verdict: "accepted", note: "完成" }, exec)).ok, true, "结单必须成功");
  assert.ok(fs.existsSync(join(h.root, "requests", "done", `${id}.md`)), "前置：done/ 里应有这张纸条");

  // ⚠️ 返工前：插件从不调用 adoptChannelAuthority ⇒ archiveBoardNotes 的 mgr.authority 恒为 null
  //    ⇒ 归档**恒**返回 request_authority_unavailable（409），看板永远清不掉 done/。
  const out = distBoardNotes.archiveBoardNotes(h.root, [id], "human:web");
  assert.equal(out.unavailable, null,
    `归档不得再报权威不可用（旧缺陷：request_authority_unavailable；实得 ${JSON.stringify(out)}）`);
  assert.deepEqual(out.archived, [id], `应成功归档（实得 ${JSON.stringify(out)}）`);
  assert.equal(fs.existsSync(join(h.root, "requests", "done", `${id}.md`)), false, "done/ 必须移出");
  assert.ok(eventsOf(h.root, "request.archived").some((e) => e.details?.request_id === id), "必须补写 request.archived 审计事件");
});

test("g-667 返工 BLOCKER#2：插件侧根指纹对 canonicalGraphRoot 取值，与 core 算法逐字一致（页面 pin 得到它）", async (t) => {
  const h = await makeRealHost({ relativeRoot: true });
  t.after(() => h.shutdown());
  const gateway = getRequestGateway();
  assert.ok(gateway, "真实 apply 后必须有网关");

  // 插件形态下 workspace 是**工作区目录**，而权威哈希对象是 `<ws>/.dsh-graph`（h.root）。
  // 旧客户端拿 workspace 字符串本地算哈希 ⇒ 与此值恒不匹配（409 root_fingerprint_mismatch）。
  const snap = gateway!.snapshot(h.ws);
  const coreFp = requestRootFingerprint(h.root);
  assert.match(String(snap.rootFingerprint), /^[a-f0-9]{16}$/, "插件必须给出 16 位十六进制指纹");
  assert.equal(snap.rootFingerprint, coreFp,
    `插件指纹必须等于 core 对 graphRoot 的指纹（ws=${h.ws} root=${h.root}）`);
  // 反证：对 workspace 本身取哈希**不等于**权威值 —— 这正是被删除的本地算法错在哪。
  assert.notEqual(requestRootFingerprint(h.ws), coreFp,
    "对 workspace 取哈希与权威指纹不同（旧实现本地复算必然 409）");
});

// ══════════════════════════════════════════════════════════════════════════════════
// g-668 返工 BLOCKER#1：**插件侧 HTTP GET** 的 `supervisorBound` 两态。
//
// 缺陷（上一轮实测）：`gateway.snapshot()` 只回 `rootFingerprint`，`supervisorBound` 被写进了
// 另一个**没有路由调用**的 `gateway.fingerprint()` ⇒ `GET /api/dsh-graph/requests` 恒回 false、
// `POST` 恒回 true，同一刻两个相反答案 ⇒ 主管明明在线，看板却常驻「无在线接收方，需提醒主管提取」。
//
// 为什么这些用例必须走**真实 HTTP**：旧测试只断言了 `gateway.fingerprint()`（非 HTTP 路径）的
// false 分支，缺陷正是从这条缝里溜过去的。这里一律经 `h.http.request()` 打到插件真实注册的
// `GET /api/dsh-graph/requests`（真实 WebServer + 真实人工 Cookie），并同时用 POST 做交叉对账。
// ══════════════════════════════════════════════════════════════════════════════════
const requestsUrl = (h: any) => `/api/dsh-graph/requests?workspace=${encodeURIComponent(h.ws)}`;

/** 经**真实插件 HTTP** 取只读诊断（等价的唯一入口，测试绝不自造响应）。 */
const getRequestStatus = async (h: any, cookie: string) => {
  const r = await h.http.request("GET", requestsUrl(h), { cookie });
  return { status: r.status, body: r.body };
};

test("g-668 BLOCKER#1（插件侧 HTTP GET）：活体主管在线 ⇒ GET 与 POST 都报 supervisorBound=true", async (t) => {
  const h = await makeRealHost({ http: true });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();

  // 真实主管在线：makeRealHost 把 parent 真实会话登记进 project.yaml，且该 Agent 真实存在。
  const get1 = await getRequestStatus(h, cookie);
  assert.equal(get1.status, 200, `GET 必须 200：${JSON.stringify(get1.body)}`);
  assert.equal(get1.body?.ok, true);
  assert.equal(get1.body?.supervisorBound, true,
    `活体主管在线时 GET 必须报 true（缺陷形态：恒 false）—— 实得 ${JSON.stringify(get1.body)}`);
  assert.match(String(get1.body?.rootFingerprint), /^[a-f0-9]{16}$/, "GET 必须同时给出页面根指纹");

  // 同一刻 POST 必须给出**相同**答案（缺陷形态：GET=false 而 POST=true，自相矛盾）。
  const post = await h.http.request("POST", requestsUrl(h), { cookie },
    { action: "note", reason: "两态交叉对账", expected_root_fingerprint: get1.body.rootFingerprint });
  assert.equal(post.status, 201, `无接收方/有接收方都要照写：${JSON.stringify(post.body)}`);
  assert.equal(post.body?.supervisorBound, get1.body?.supervisorBound,
    "GET 与 POST 对同一刻接收方状态的结论必须一致（BLOCKER#1 的直接回归）");
  assert.equal(post.body?.supervisorBound, true);
});

test("g-668 BLOCKER#1（插件侧 HTTP GET）：无主管登记 ⇒ GET 与 POST 都报 false，且纸条照写落盘", async (t) => {
  const h = await makeRealHost({ http: true });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  // 真实指纹先取到，再抹掉登记（GET 本身不依赖主管，仅用来拿指纹）。
  const fp = (await getRequestStatus(h, cookie)).body.rootFingerprint;
  fs.writeFileSync(join(h.root, "project.yaml"), "modules:\n  request_notes: true\nsupervisor:\n  session: null\n");

  const get2 = await getRequestStatus(h, cookie);
  assert.equal(get2.status, 200);
  assert.equal(get2.body?.supervisorBound, false, "无主管登记时 GET 必须如实报 false（UI 据此提示人工提醒）");
  const post = await h.http.request("POST", requestsUrl(h), { cookie },
    { action: "note", reason: "无主管也照写", expected_root_fingerprint: fp });
  assert.equal(post.status, 201, "无接收方不得再被拒写");
  assert.equal(post.body?.supervisorBound, false);
  assert.equal(post.body?.supervisorBound, get2.body?.supervisorBound, "GET 与 POST 必须一致");
  const todo = join(h.root, "requests", "todo");
  assert.equal(fs.existsSync(todo) ? fs.readdirSync(todo).length : 0, 1, "纸条必须真实落盘 todo/");
});

test("g-668 BLOCKER#1（插件侧 HTTP GET）：陈旧主管（登记在册但 Agent 不活跃）⇒ GET 报 false（不误报已送达）", async (t) => {
  const h = await makeRealHost({ http: true });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const fp = (await getRequestStatus(h, cookie)).body.rootFingerprint;
  fs.writeFileSync(join(h.root, "project.yaml"), "modules:\n  request_notes: true\nsupervisor:\n  session: sess-stale-supervisor\n");

  const get3 = await getRequestStatus(h, cookie);
  assert.equal(get3.status, 200);
  assert.equal(get3.body?.supervisorBound, false,
    "project.yaml 有静态字符串但无 live Agent ⇒ 绝不能被当成在线接收方");
  const post = await h.http.request("POST", requestsUrl(h), { cookie },
    { action: "note", reason: "陈旧主管也照写", expected_root_fingerprint: fp });
  assert.equal(post.status, 201, "陈旧主管同样不是拒写条件");
  assert.equal(post.body?.supervisorBound, false);
  assert.equal(post.body?.supervisorBound, get3.body?.supervisorBound, "GET 与 POST 必须一致");
});

test("g-668 BLOCKER#1：插件侧不再有第二份只读诊断副本（snapshot 是唯一来源，fingerprint() 死代码已删）", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const gateway: any = getRequestGateway();
  assert.ok(gateway, "真实 apply 后必须有网关");
  assert.equal(typeof gateway.snapshot, "function");
  assert.equal(gateway.fingerprint, undefined,
    "`fingerprint()` 必须已删除：它曾与 snapshot() 各算一遍 supervisorBound（HTTP GET 走 snapshot 却不带该字段）");
  // snapshot 必须自包含两个字段（GET handler 只透传，不再自己拼判定）。
  const snap = gateway.snapshot(h.ws);
  assert.equal(snap.ok, true);
  assert.match(String(snap.rootFingerprint), /^[a-f0-9]{16}$/);
  assert.equal(typeof snap.supervisorBound, "boolean", "snapshot 必须自带 supervisorBound（缺陷：缺字段 ⇒ GET 恒 false）");
});
