/**
 * g-667 追加（负责人 2026-12-15，范围 B）：**独立服务侧**作废路由 —— 真实 HTTP。
 *
 * ⚠️ 本文件只证明 `core/service/server.ts`（`goal-graph serve` 独立进程）这一侧；
 * **插件侧**（`dsh-graph-host/index.js` 的真实 `webServer` 注册）由 `g667-plugin-revoke-http.test.ts`
 * 另行证明。两侧**不得互相冒充**（g-667 第二轮就是「独立服务全绿、插件侧 404」栽的）。
 *
 * 判定口径：
 *  ① 经**真实 socket** 访问 `startService({ port: 0 })` 起的真实服务（不发进程内函数调用）；
 *  ② 作废动作只由 HTTP 响应触发，判据一律落在**磁盘 + 事件流**上（不信响应体的自说自话）；
 *  ③ 未登录 ⇒ 401（不泄漏路由存在性）；错指纹 ⇒ 409；缺指纹 ⇒ 400 —— 与归档同口径。
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { init } from "../ops.ts";
import { startService } from "../service/server.ts";
import { makePrivateWorkspace, rawRequest } from "./fixtures/g623-service.ts";

type Svc = Awaited<ReturnType<typeof startService>>;

/** 起一个可写服务（作废要求共享权威 ⇒ 必须 allowWrite）。 */
async function service<T>(tag: string, fn: (m: {
  svc: Svc; ws: ReturnType<typeof makePrivateWorkspace>; host: string; fp: string; channel: any;
  login: () => Promise<string>;
  api: (path: string, method: string, body?: unknown, headers?: Record<string, string>) => Promise<any>;
}) => Promise<T>): Promise<T> {
  const ws = makePrivateWorkspace(tag);
  init(ws.graphRoot);
  const svc = await startService({
    graphRoot: ws.graphRoot, executionWorkspace: ws.executionWorkspace, stateDir: ws.stateDir,
    port: 0, allowWrite: true,
  });
  const host = `127.0.0.1:${svc.port}`;
  const channel: any = svc.requestChannel;
  try {
    return await fn({
      svc, ws, host, channel,
      fp: channel.shape === "shared" ? channel.rootFingerprint : "",
      login: async () => {
        const humanToken = readFileSync(join(ws.stateDir, "web-login", "token"), "utf8").trim();
        const r = await rawRequest({
          port: svc.port, path: "/api/session", method: "POST",
          headers: { host, origin: `http://${host}`, "content-type": "application/json" },
          body: JSON.stringify({ token: humanToken }),
        });
        assert.equal(r.status, 200, `人工登录必须成功：${r.body}`);
        return String(r.headers["set-cookie"]).split(";")[0];
      },
      api: (path, method, body, headers = {}) => rawRequest({
        port: svc.port, path, method,
        headers: { host, origin: `http://${host}`, "content-type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    });
  } finally {
    await svc.close();
    ws.cleanup();
  }
}

const laneFiles = (root: string, lane: string) => {
  const dir = join(root, "requests", lane);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
};
const events = (root: string) => readFileSync(join(root, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const eventsFor = (root: string, id: string) => events(root).filter((e: any) => e.details?.request_id === id).map((e: any) => e.event);

/** 经真实 MCP HTTP 面调用纸条工具（服务侧消费身份 = `trusted-local-bearer`）。 */
async function callTool(m: any, name: string, args: Record<string, unknown>): Promise<any> {
  const token = m.svc.credentials.read();
  const r = await rawRequest({
    port: m.svc.port, path: "/mcp", method: "POST",
    headers: { host: m.host, authorization: `Bearer ${token}`, "content-type": "application/json", "x-goal-graph-root-fp": m.fp },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  assert.equal(r.status, 200, `${name} HTTP 必须 200（实得 ${r.status}: ${r.body.slice(0, 200)}）`);
  const json = JSON.parse(r.body);
  assert.ok(json.result, `${name} 必须有 result（实得 ${r.body.slice(0, 240)}）`);
  assert.notEqual(json.result.isError, true, `${name} 不得报错（实得 ${r.body.slice(0, 240)}）`);
  return JSON.parse(json.result.content[0].text);
}

/** 经真实 HTTP 写一张纸条并（可选）领用，返回 id。领用走 MCP 工具面（服务侧唯一消费身份）。 */
async function seed(m: any, reason: string, claim = false): Promise<string> {
  const written = await m.api("/api/dsh-graph/requests", "POST", { workspace: "standalone", action: "note", reason, expected_root_fingerprint: m.fp }, { cookie: await m.login() });
  assert.equal(written.status, 200, `前置写纸条必须成功（实得 ${written.status}: ${written.body}）`);
  const id = JSON.parse(written.body).request.id;
  if (claim) {
    // 服务侧消费身份是 `trusted-local-bearer`，工具名与参数形状以 `g660-board-request-service.test.ts`
    // 的端到端用例为准（`graph_request_action` + `op`）。
    const claimed = await callTool(m, "graph_request_action", { op: "claim", id });
    assert.equal(claimed.claimed, true, `前置领用必须成功（实得 ${JSON.stringify(claimed).slice(0, 200)}）`);
  }
  return id;
}

test("g-667 追加 独立服务侧：未登录一律 401，作废业务零触达（含单条路径）", async () => {
  await service("g667revoke-401", async (m) => {
    const cookie = await m.login();
    const id = await seed(m, "未登录不得作废");
    const before = events(m.ws.graphRoot).filter((e: any) => e.event === "request.revoked").length;
    for (const path of ["/api/dsh-graph/requests/revoke", `/api/dsh-graph/requests/revoke/${id}`]) {
      const anon = await rawRequest({
        port: m.svc.port, path, method: "POST",
        headers: { host: m.host, origin: `http://${m.host}`, "content-type": "application/json" },
        body: JSON.stringify({ workspace: "standalone", ids: [id], expected_root_fingerprint: m.fp }),
      });
      assert.equal(anon.status, 401, `${path} 未登录必须 401（实得 ${anon.status}: ${anon.body.slice(0, 120)}）`);
    }
    assert.equal(events(m.ws.graphRoot).filter((e: any) => e.event === "request.revoked").length, before, "拒绝路径零事件");
    assert.ok(laneFiles(m.ws.graphRoot, "todo").includes(`${id}.md`), "拒绝路径不得移走文件");
    assert.ok(cookie, "前置登录有效");
  });
});

test("g-667 追加 独立服务侧：错指纹 409、缺指纹 400，均零作废", async () => {
  await service("g667revoke-fp", async (m) => {
    const cookie = await m.login();
    const id = await seed(m, "指纹门禁");
    const path = `/api/dsh-graph/requests/revoke/${id}`;
    const wrong = await m.api(path, "POST", { workspace: "standalone", expected_root_fingerprint: "deadbeefdeadbeef" }, { cookie });
    assert.equal(wrong.status, 409, `错指纹必须 409（实得 ${wrong.status}: ${wrong.body.slice(0, 160)}）`);
    assert.equal(JSON.parse(wrong.body).reason, "root_fingerprint_mismatch");
    const missing = await m.api(path, "POST", { workspace: "standalone" }, { cookie });
    assert.equal(missing.status, 400, `缺指纹必须 400（实得 ${missing.status}）`);
    assert.equal(JSON.parse(missing.body).reason, "missing_root_fingerprint");
    assert.ok(laneFiles(m.ws.graphRoot, "todo").includes(`${id}.md`), "门禁拒绝不得移走文件");
    assert.ok(!eventsFor(m.ws.graphRoot, id).includes("request.revoked"), "门禁拒绝零事件");
  });
});

test("g-667 追加 独立服务侧：todo 单条作废 200（原件进 revoked/ + created→revoked），doing 批量作废 200（含 claimed）", async () => {
  await service("g667revoke-ok", async (m) => {
    const cookie = await m.login();
    const fromTodo = await seed(m, "单条作废：todo");
    const fromDoing = await seed(m, "批量作废：doing", true);
    assert.ok(laneFiles(m.ws.graphRoot, "doing").includes(`${fromDoing}.md`), "前置：doing 纸条在 doing/");

    // 单条：路径段 id（与归档同形）。
    const single = await m.api(`/api/dsh-graph/requests/revoke/${fromTodo}`, "POST",
      { workspace: "standalone", expected_root_fingerprint: m.fp, reason: "写错了" }, { cookie });
    assert.equal(single.status, 200, `单条作废必须 200（实得 ${single.status}: ${single.body.slice(0, 200)}）`);
    const singleBody = JSON.parse(single.body);
    assert.deepEqual(singleBody.revoked, [fromTodo], `响应必须如实回报（实得 ${single.body.slice(0, 200)}）`);

    // 批量：ids 取自体。
    const batch = await m.api("/api/dsh-graph/requests/revoke", "POST",
      { workspace: "standalone", ids: [fromDoing], expected_root_fingerprint: m.fp, reason: "卡死" }, { cookie });
    assert.equal(batch.status, 200, `批量作废必须 200（实得 ${batch.status}: ${batch.body.slice(0, 200)}）`);
    assert.deepEqual(JSON.parse(batch.body).revoked, [fromDoing]);

    // 判据落在磁盘与事件流（不信响应体）。
    assert.ok(!laneFiles(m.ws.graphRoot, "todo").includes(`${fromTodo}.md`), "todo 纸条必须离开 todo/");
    assert.ok(!laneFiles(m.ws.graphRoot, "doing").includes(`${fromDoing}.md`), "doing 纸条必须离开 doing/");
    assert.ok(laneFiles(m.ws.graphRoot, "revoked").includes(`${fromTodo}.md`), "todo 原件必须进 revoked/");
    assert.ok(laneFiles(m.ws.graphRoot, "revoked").includes(`${fromDoing}.md`), "doing 原件必须进 revoked/");
    assert.deepEqual(eventsFor(m.ws.graphRoot, fromTodo), ["request.created", "request.revoked"], "todo 链必须 created→revoked");
    assert.deepEqual(eventsFor(m.ws.graphRoot, fromDoing), ["request.created", "request.claimed", "request.revoked"], "doing 链必须 created→claimed→revoked");
    const rev = events(m.ws.graphRoot).find((e: any) => e.event === "request.revoked" && e.details.request_id === fromDoing);
    assert.equal(rev.details.from, "doing");
    assert.equal(rev.details.revoked_by, "human:web", "独立服务侧作废者必须是 human:web（与归档同口径）");

    // 投影：作废纸条不得回到 todo/doing（看板 GET 的同一投影）。
    // 独立看板首屏端点是 `GET /api/dsh-graph`（`core/service/web-routes.ts` 的 `case ""` ⇒ `ops.boardPayload`）；
    // `/api/goals` 是目标列表，不含 notes。这里读的是看板真正消费的那份载荷。
    const board = await m.api("/api/dsh-graph", "GET", undefined, { cookie });
    assert.equal(board.status, 200);
    const notes = JSON.parse(board.body)?.notes;
    assert.ok(notes, `看板载荷必须带 notes（实得 ${board.body.slice(0, 200)}）`);
    assert.deepEqual(notes.todo.map((n: any) => n.id), [], "看板上 todo 泳道必须为空");
    assert.deepEqual(notes.doing.map((n: any) => n.id), [], "看板上 doing 泳道必须为空");
    assert.deepEqual(notes.revoked.map((n: any) => n.id).sort(), [fromDoing, fromTodo].sort(), "作废纸条必须在看板「已作废」桶（不得静默消失）");
    assert.equal(notes.counts.revoked, 2);
  });
});

test("g-667 追加 独立服务侧：已完成的纸条不可作废（not_in_flight），done/ 原件零改动", async () => {
  await service("g667revoke-done", async (m) => {
    const cookie = await m.login();
    const id = await seed(m, "已完成不得作废", true);
    const acked = await callTool(m, "graph_request_action", { op: "ack", id, verdict: "accepted", note: "完成" });
    assert.equal(acked.acked, true, `前置结单必须成功（实得 ${JSON.stringify(acked).slice(0, 200)}）`);
    const before = readFileSync(join(m.ws.graphRoot, "requests", "done", `${id}.md`), "utf8");

    const r = await m.api(`/api/dsh-graph/requests/revoke/${id}`, "POST", { workspace: "standalone", expected_root_fingerprint: m.fp }, { cookie });
    assert.equal(r.status, 200, `拒绝也是 200 + 原因码（与归档同形，实得 ${r.status}）`);
    const body = JSON.parse(r.body);
    assert.deepEqual(body.revoked, [], "已完成的纸条绝不能被作废");
    assert.equal(body.skipped?.[0]?.reason, "not_in_flight", `必须给出稳定原因码（实得 ${r.body.slice(0, 200)}）`);
    assert.equal(readFileSync(join(m.ws.graphRoot, "requests", "done", `${id}.md`), "utf8"), before, "done/ 原件必须逐字节不变（审计底线）");
  });
});
