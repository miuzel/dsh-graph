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
import fs from "node:fs";
import { join } from "node:path";
import { makeRealHost } from "./_g610-real-host.ts";
import { getRequestRuntime, getRequestGateway } from "../../dist/index.js";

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
  const written = gateway!.write(h.ws, {
    goal: "g-661", action: "note", reason: "真实接线：请主管评估这条纸条",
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

  const written = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "running 期间不得打断" });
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

test("criterion 5/6（真实接线）：写入前门禁——无已登记主管时拒绝写入并提示先认领", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const gateway = getRequestGateway()!;

  // 抹掉主管登记 ⇒ 写入前门禁必须 fail-closed（不落无人查收的孤儿纸条）。
  fs.writeFileSync(join(h.root, "project.yaml"), "supervisor:\n  session: null\n");
  const denied = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "无主管时不应落盘" });
  assert.equal(denied.ok, false, "无主管 ⇒ 拒绝写入");
  assert.equal(denied.status, 409);
  assert.equal(denied.reason, "supervisor_not_bound");
  assert.match(String(denied.message), /认领主管/, "必须给「先认领主管」的可读指引");
  // 绝不落盘：todo/ 里没有新文件。
  const todo = join(h.root, "requests", "todo");
  const files = fs.existsSync(todo) ? fs.readdirSync(todo) : [];
  assert.equal(files.length, 0, "门禁拒绝时绝不留孤儿纸条");
});

test("criterion 2/6（真实接线）：非主管会话领用/结单被拒；主管可行", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const gateway = getRequestGateway()!;

  const written = gateway.write(h.ws, { goal: "g-661", action: "note", reason: "领用/结单鉴权" });
  assert.equal(written.ok, true);
  const requestId: string = written.request.id;

  // 非主管会话（真实 sessionId 但不是 project.yaml 登记的主管）⇒ 403，并有事件留痕。
  const foreign = gateway.claim(h.ws, { id: requestId, session_id: "sess-not-supervisor" });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.status, 403);
  assert.equal(foreign.code, "E_FORBIDDEN");

  // 缺 session_id / 传 unknown ⇒ 403（本层绝不替调用方编一个 verified 身份）。
  assert.equal(gateway.claim(h.ws, { id: requestId }).status, 403);
  assert.equal(gateway.claim(h.ws, { id: requestId, session_id: "unknown" }).status, 403);
  assert.equal(gateway.claim(h.ws, { id: requestId, session_id: "unknown" }).reason, "session_id_required");

  // 真主管 ⇒ 领用成功。
  const claimed = gateway.claim(h.ws, { id: requestId, session_id: h.parent.id });
  assert.equal(claimed.ok, true, `主管领用必须成功（实得 ${JSON.stringify(claimed).slice(0, 160)}）`);

  // 真主管结单 ⇒ 成功，done/ 出现人读回执。
  const acked = gateway.ack(h.ws, { id: requestId, session_id: h.parent.id, verdict: "accepted", note: "已评估" });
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

test("criterion 1（真实接线）：注册面仍为 55（不新增 MCP 工具，读写走看板路由）", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  assert.equal(h.registered.length, 55, "真实宿主上 graph_* 工具数不变");
  // 路由入口存在且是看板命名空间下的三条。
  const { getRegisteredRoutes } = await import("../../dist/index.js") as any;
  const routes = getRegisteredRoutes();
  if (routes) {
    const all = [...(routes.exact ?? []), ...(routes.prefixes ?? [])].map((r: any) => r.path);
    for (const p of ["/api/dsh-graph/requests", "/api/dsh-graph/requests/claim", "/api/dsh-graph/requests/ack"]) {
      assert.ok(all.includes(p), `看板纸条路由必须注册：${p}`);
    }
  }
});
