/**
 * g-668：纸条「无接收方照写 + 提示」口径的**防复发**套件。
 *
 * 背景（负责人 2026-12-15 裁定）：纸条是**持久化投递载体**，不是需要实时握手的消息队列。
 * 没有接收方 ≠ 丢失，只是延迟送达（用户可到 TUI 提醒主管从 `.dsh-graph` 提取）。
 * 因此「无在线接收方」从**写入拒绝条件**降级为**UI 提示口径**。
 *
 * 本套件钉住四件事（改坏任何一条都必须变红）：
 *  ① 完全无接收方时 `POST /api/dsh-graph/requests` **不再 409 receiver_not_bound**，
 *    而是 200 + 真实落盘 `todo/` + `request.created`（判据 1）；
 *  ② 指纹校验**没有**被顺手放宽：缺指纹 400、错指纹 409 `root_fingerprint_mismatch`（判据 2）；
 *  ③ 接收方登记/租约/解绑语义保留，且只影响 `receiverBound`（判据 5/6）；
 *  ④ 安全底线未松动：`payload.intent: "deliver"` 只是数据，不进任何执行/裁决路径（判据 7）。
 *
 * 真实 stdio 子进程 + 内嵌 Web 的端到端证据在 `g668-att-002-stdio-embedded-web.test.ts`（判据 3）。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { init, writeProjectConfig } from "../ops.ts";
import { requestRootFingerprint } from "../requests.ts";
import { startService } from "../service/server.ts";
import { receiverAvailability } from "../service/requests.ts";
import { checkRequestWriteGate } from "../request-poller.ts";
import { makePrivateWorkspace, rawRequest } from "./fixtures/g623-service.ts";

function readEvents(graphRoot: string): any[] {
  const p = join(graphRoot, "events.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
function todoOf(graphRoot: string): string[] {
  const p = join(graphRoot, "requests", "todo");
  return existsSync(p) ? readdirSync(p) : [];
}

/** 起独立服务 + 真实人工 Web 会话；不登记任何接收方。 */
async function service<T>(fn: (m: {
  port: number; host: string; ws: ReturnType<typeof makePrivateWorkspace>; fp: string;
  api: (path: string, method: string, body?: unknown) => Promise<any>;
  mcp: (body: unknown, headers?: Record<string, string>) => Promise<any>;
}) => Promise<T>): Promise<T> {
  const ws = makePrivateWorkspace("g668");
  init(ws.graphRoot);
  // g-723 起纸条默认关闭；本套件验证无接收方照写口径，显式开启。
  writeProjectConfig(ws.graphRoot, { modules: { request_notes: true } }, "test");
  const svc = await startService({
    graphRoot: ws.graphRoot, executionWorkspace: ws.executionWorkspace,
    stateDir: ws.stateDir, port: 0, allowWrite: true,
  });
  const host = `127.0.0.1:${svc.port}`;
  try {
    const humanToken = readFileSync(join(ws.stateDir, "web-login", "token"), "utf8").trim();
    const login = await rawRequest({
      port: svc.port, path: "/api/session", method: "POST",
      headers: { host, origin: `http://${host}`, "content-type": "application/json" },
      body: JSON.stringify({ token: humanToken }),
    });
    assert.equal(login.status, 200, `人工登录必须成功：${login.body}`);
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    const fp = svc.requestChannel.shape === "shared" ? svc.requestChannel.rootFingerprint : "";
    return await fn({
      port: svc.port, host, ws, fp,
      api: (path, method, body) => rawRequest({
        port: svc.port, path, method,
        headers: { host, origin: `http://${host}`, "content-type": "application/json", cookie },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      mcp: (body, headers = {}) => rawRequest({
        port: svc.port, path: "/mcp", method: "POST",
        headers: { host, authorization: `Bearer ${svc.credentials.read()}`, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    });
  } finally {
    await svc.close();
    ws.cleanup();
  }
}

// ── 判据 1：无接收方照写不拒 ────────────────────────────────────────────────────────────
test("g-668 ① 完全无接收方 ⇒ POST 200 + 落盘 todo/ + request.created（绝不 409 receiver_not_bound）", async () => {
  await service(async (m) => {
    assert.equal(todoOf(m.ws.graphRoot).length, 0, "前置：todo/ 为空");
    // 只读诊断必须先如实报「无接收方」，同时仍给出根指纹（页面靠它写纸条）。
    const diag = await m.api("/api/dsh-graph/requests", "GET");
    assert.equal(diag.status, 200, diag.body);
    assert.equal(diag.json.receiverBound, false, diag.body);
    assert.equal(diag.json.rootFingerprint, m.fp);

    const r = await m.api("/api/dsh-graph/requests", "POST", { action: "note", reason: "无接收方照写", expected_root_fingerprint: m.fp });
    assert.equal(r.status, 200, `无接收方必须照写（不得 409）：${r.body}`);
    assert.equal(r.json.ok, true, r.body);
    assert.notEqual(r.json.reason, "receiver_not_bound", "receiver_not_bound 口径必须已移除");
    assert.equal(r.json.receiverBound, false, "响应须如实标注无接收方，不得假装已送达");
    // 真实落盘 + 审计事件（判据 8）。
    assert.equal(todoOf(m.ws.graphRoot).length, 1);
    assert.ok(existsSync(join(m.ws.graphRoot, "requests", "todo", `${r.json.request.id}.md`)));
    assert.equal(readEvents(m.ws.graphRoot).filter((e) => e.event === "request.created").length, 1);
  });
});

// ── 判据 2：指纹校验保留（真错误不得随放宽一并移除） ───────────────────────────────────
test("g-668 ② 指纹负向保留：缺指纹 400、错指纹 409 root_fingerprint_mismatch，零落盘", async () => {
  await service(async (m) => {
    const missing = await m.api("/api/dsh-graph/requests", "POST", { action: "note", reason: "x" });
    assert.equal(missing.status, 400, missing.body);
    assert.equal(missing.json.reason, "missing_root_fingerprint");

    const wrong = m.fp === "0".repeat(16) ? "1".repeat(16) : "0".repeat(16);
    const mismatch = await m.api("/api/dsh-graph/requests", "POST", { action: "note", reason: "x", expected_root_fingerprint: wrong });
    assert.equal(mismatch.status, 409, `错指纹必须仍 409：${mismatch.body}`);
    assert.equal(mismatch.json.reason, "root_fingerprint_mismatch");

    assert.equal(todoOf(m.ws.graphRoot).length, 0, "真错误拒绝不得落盘");
    assert.equal(readEvents(m.ws.graphRoot).filter((e) => e.event === "request.created").length, 0);
  });
});

// ── 判据 5/6：接收方登记保留，但只影响提示口径 ─────────────────────────────────────────
test("g-668 ⑥ 接收方登记保留但不作门禁：无接收方与有接收方**都**写入成功，仅 receiverBound 不同", async () => {
  await service(async (m) => {
    // 无接收方
    const a = await m.api("/api/dsh-graph/requests", "POST", { action: "note", reason: "无接收方", expected_root_fingerprint: m.fp });
    assert.equal(a.status, 200, a.body);
    assert.equal(a.json.receiverBound, false, a.body);

    // 登记一条真实 http-mcp 同源租约（生产里由 MCP initialize/心跳完成）。
    const bind = await m.mcp(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { "x-goal-graph-root-fp": m.fp },
    );
    assert.equal(bind.status, 200, bind.body);
    const diag = await m.api("/api/dsh-graph/requests", "GET");
    assert.equal(diag.json.receiverBound, true, diag.body);
    assert.deepEqual(diag.json.receiverChannels, ["http-mcp"]);

    // 有接收方
    const b = await m.api("/api/dsh-graph/requests", "POST", { action: "note", reason: "有接收方", expected_root_fingerprint: m.fp });
    assert.equal(b.status, 200, b.body);
    assert.equal(b.json.receiverBound, true, b.body);

    // 两态都真实落盘。
    assert.equal(todoOf(m.ws.graphRoot).length, 2);
    assert.equal(readEvents(m.ws.graphRoot).filter((e) => e.event === "request.created").length, 2);
  });
});

test("g-668 ⑥ receiverAvailability 只读纯判定：无接收方 ⇒ bound=false 且零副作用", async () => {
  const ws = makePrivateWorkspace("g668-avail");
  init(ws.graphRoot);
  const { openServiceRequestChannel } = await import("../service/requests.ts");
  const channel = openServiceRequestChannel({ graphRoot: ws.graphRoot, executionWorkspace: ws.executionWorkspace });
  try {
    const before = readEvents(ws.graphRoot).length;
    assert.deepEqual(receiverAvailability(channel), { shared: true, bound: false, channels: [] });
    assert.equal(receiverAvailability(channel).shared, true);
    assert.equal(readEvents(ws.graphRoot).length, before, "可用性查询不得写事件");
    // 不可用形态如实报 shared=false（UI 走「通道不可用」分支，而不是「已存下」分支）。
    const un = receiverAvailability({ shape: "unavailable", reason: "E_NOT_INITIALIZED", message: "x" });
    assert.deepEqual(un, { shared: false, bound: false, channels: [] });
  } finally {
    channel.authority.close();
    ws.cleanup();
  }
});

test("g-668 ⑥ 插件侧门禁保留真错误、去掉 supervisor_not_bound", () => {
  const base = { authorityFingerprint: "0123456789abcdef", expectedRootFingerprint: "0123456789abcdef" };
  // 无主管 ⇒ 放行但如实回报。
  const none = checkRequestWriteGate({ ...base, supervisorSession: null });
  assert.equal(none.ok, true, "无主管不得再拒写");
  assert.equal((none as any).supervisorBound, false);
  // 有主管 ⇒ 放行且 bound=true。
  const live = checkRequestWriteGate({ ...base, supervisorSession: "sess-1" });
  assert.equal(live.ok, true);
  assert.equal((live as any).supervisorBound, true);
  // 真错误仍拒。
  const badFp = checkRequestWriteGate({ ...base, expectedRootFingerprint: "ffffffffffffffff", supervisorSession: "sess-1" });
  assert.equal(badFp.ok, false);
  assert.equal((badFp as any).reason, "root_fingerprint_mismatch");
  const noAuth = checkRequestWriteGate({ authorityFingerprint: null, expectedRootFingerprint: "0123456789abcdef", supervisorSession: "sess-1" });
  assert.equal(noAuth.ok, false);
  assert.equal((noAuth as any).code, "E_NOT_INITIALIZED");
});

// ── 判据 7：安全底线不松动 ─────────────────────────────────────────────────────────────
test("g-668 ⑦ 纸条永不自动执行：intent=deliver 只是数据，目标状态与 Human Gate 均不受影响", async () => {
  await service(async (m) => {
    const beforeEvents = readEvents(m.ws.graphRoot);
    const beforeTodo = todoOf(m.ws.graphRoot).length;
    const r = await m.api("/api/dsh-graph/requests", "POST", {
      action: "dispatch", goal: null, reason: "试图越过人工 gate",
      payload: { intent: "deliver" }, expected_root_fingerprint: m.fp,
    });
    // 纸条只是被「收下」：200 且 payload 原样保存为**不可执行数据**。
    assert.equal(r.status, 200, r.body);
    assert.equal(r.json.request.target.payload.intent, "deliver");
    // 没有任何执行/裁决类事件被触发。
    const afterEvents = readEvents(m.ws.graphRoot);
    const newEvents = afterEvents.slice(beforeEvents.length);
    const allowed = new Set(["request.created"]);
    for (const e of newEvents) {
      assert.ok(allowed.has(e.event), `intent=deliver 不得触发任何非 request.created 事件，实际 ${e.event}`);
    }
    const forbidden = afterEvents.filter((e) =>
      ["goal.delivered", "goal.accepted", "goal.archived", "attempt.started", "request.claimed", "request.acked"].includes(e.event));
    assert.equal(forbidden.length, 0, `intent 绝不可触达执行/裁决：${JSON.stringify(forbidden.map((e) => e.event))}`);
    // 纸条仍留在 todo/ 等主管**自主**决定。
    assert.equal(todoOf(m.ws.graphRoot).length, beforeTodo + 1);
  });
});
