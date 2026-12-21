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
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { init, writeProjectConfig } from "../ops.ts";
import { RequestAuthority } from "../requests.ts";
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
  // g-723 起纸条默认关闭；本套件验证服务侧纸条作废路由，显式开启。
  writeProjectConfig(ws.graphRoot, { modules: { request_notes: true } }, "test");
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

test("g-669 独立服务侧：外部存活 / 已停止权威签署的在途 todo/doing 经真实 HTTP 作废成功，事件如实标注 verified:false", async () => {
  await service("g669revoke-foreign", async (m) => {
    const cookie = await m.login();
    const root = m.ws.graphRoot;
    const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
    const serviceCaller = { session_id: "unknown", actor: "mcp:local-service", verified: false, auth_basis: "trusted-local-bearer" };
    const makeSignerNotes = (label: string, stop: boolean) => {
      const signer = new RequestAuthority(root, "serve");
      const mk = (suffix: string) => signer.createRequest({ source: src, target: { goal: null, action: "note", payload: {} }, reason: `${label} ${suffix}` }, m.fp);
      const todo = mk("todo");
      const doing = mk("doing");
      const claimed = signer.claimRequest(doing.id, serviceCaller, m.fp);
      assert.equal(claimed.claimed, true, `前置：${label} doing 必须能由外部签发权威领用（实得 ${JSON.stringify(claimed)}）`);
      if (stop) signer.close();
      return { signer, todo, doing };
    };
    const live = makeSignerNotes("服务侧存活外部权威", false);
    const stopped = makeSignerNotes("服务侧已停权威", true);
    try {
      // 机器侧只读投影仍 fail-closed（真实服务 HTTP 看板 GET 的 diagnostics 可见）。
      const boardBefore = await m.api("/api/dsh-graph", "GET", undefined, { cookie });
      assert.equal(boardBefore.status, 200);

      // 真实 HTTP：单条作废外部存活 doing；批量作废其余三张（含已停权威 doing）。
      const single = await m.api(`/api/dsh-graph/requests/revoke/${live.doing.id}`, "POST",
        { workspace: "standalone", expected_root_fingerprint: m.fp, reason: "外部 doing 卡死" }, { cookie });
      assert.equal(single.status, 200, `单条作废必须 200（实得 ${single.status}: ${single.body.slice(0, 200)}）`);
      assert.deepEqual(JSON.parse(single.body).revoked, [live.doing.id],
        `外部权威 doing 必须作废成功（实得 ${single.body.slice(0, 200)}）`);

      const rest = [live.todo.id, stopped.todo.id, stopped.doing.id];
      const batch = await m.api("/api/dsh-graph/requests/revoke", "POST",
        { workspace: "standalone", ids: rest, expected_root_fingerprint: m.fp, reason: "清理卡死纸条" }, { cookie });
      assert.equal(batch.status, 200, `批量作废必须 200（实得 ${batch.status}: ${batch.body.slice(0, 200)}）`);
      assert.deepEqual(JSON.parse(batch.body).revoked.sort(), rest.slice().sort(),
        `外部/已停权威纸条必须全部作废成功（实得 ${batch.body.slice(0, 240)}）`);
      assert.deepEqual(JSON.parse(batch.body).skipped, [], "不得再以 skipped_live_foreign_authority / invalidated_by_restart 跳过");

      // 判据落在磁盘 + 事件流（不信响应体）。
      for (const [note, signer, from, reason] of [
        [live.todo, live.signer, "todo", "skipped_live_foreign_authority"],
        [live.doing, live.signer, "doing", "skipped_live_foreign_authority"],
        [stopped.todo, stopped.signer, "todo", "invalidated_by_restart"],
        [stopped.doing, stopped.signer, "doing", "invalidated_by_restart"],
      ] as const) {
        assert.ok(!laneFiles(root, "todo").includes(`${note.id}.md`), "todo/ 不得残留已作废纸条");
        assert.ok(!laneFiles(root, "doing").includes(`${note.id}.md`), "doing/ 不得残留已作废纸条");
        assert.ok(laneFiles(root, "revoked").includes(`${note.id}.md`), "原件必须保留在 requests/revoked/");
        const chain = eventsFor(root, note.id);
        assert.deepEqual(chain, from === "doing"
          ? ["request.created", "request.claimed", "request.revoked"]
          : ["request.created", "request.revoked"], "事件链必须完整");
        const ev: any = events(root).find((e: any) => e.event === "request.revoked" && e.details?.request_id === note.id);
        assert.equal(ev.details.from, from);
        assert.equal(ev.details.revoked_by, "human:web", "独立服务侧作废者必须是 human:web");
        assert.equal(ev.details.verified, false, "无法验签的作废事件绝不得写成 verified:true");
        assert.equal(ev.details.verify_reason, reason, `verify_reason 必须如实为 ${reason}`);
        assert.equal(ev.details.authority_id, signer.id, "必须记录原 authority id");
        assert.equal(ev.details.revoked_to, `requests/revoked/${note.id}.md`);
      }

      // 看板投影：进入只读 revoked 桶，计数更新，原泳道不再显示。
      const board = await m.api("/api/dsh-graph", "GET", undefined, { cookie });
      const notes = JSON.parse(board.body)?.notes;
      assert.ok(notes, "看板载荷必须带 notes");
      assert.deepEqual(notes.todo, [], "todo 泳道必须为空");
      assert.deepEqual(notes.doing, [], "doing 泳道必须为空");
      assert.deepEqual(notes.revoked.map((n: any) => n.id).sort(),
        [live.todo.id, live.doing.id, stopped.todo.id, stopped.doing.id].sort(), "四条必须在 revoked 泳道");
      assert.equal(notes.counts.revoked, 4, "作废计数必须为 4");
    } finally {
      try { live.signer.close(); } catch { /* 已关闭则忽略 */ }
    }
  });
});

test("g-671 独立服务侧：旧权威签发 → 新权威 listVerifiedRequests 判拒 → HTTP 作废成功（todo/doing 判拒均可）", async () => {
  await service("g671revoke-rejected", async (m) => {
    const cookie = await m.login();
    const root = m.ws.graphRoot;
    const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
    const serviceCaller = { session_id: "unknown", actor: "mcp:local-service", verified: false, auth_basis: "trusted-local-bearer" };
    const signer = new RequestAuthority(root, "serve");
    try {
      const mk = (suffix: string) => signer.createRequest(
        { source: src, target: { goal: null, action: "note", payload: {} }, reason: `服务侧判拒 ${suffix}` }, m.fp);
      const todo = mk("todo");
      const doing = mk("doing");
      assert.equal(signer.claimRequest(doing.id, serviceCaller, m.fp).claimed, true, "前置：旧权威必须能领用 doing 纸条");
      signer.close();

      // 真实 MCP list 路径：新权威 listVerifiedRequests 扫描 todo/ 判拒（写 request.rejected），文件仍留在 todo/。
      const listed = await callTool(m, "graph_pending_requests", {});
      assert.equal(listed.ok, true);
      assert.deepEqual(listed.pending, [], "判拒纸条不得进入机器可消费 pending");
      assert.equal(listed.diagnostics.invalidated_by_restart, 1,
        `listVerifiedRequests 必须报告 invalidated_by_restart=1（实得 ${JSON.stringify(listed.diagnostics)}）`);
      assert.deepEqual(eventsFor(root, todo.id), ["request.created", "request.rejected"], "前置：必须已判拒");
      assert.ok(laneFiles(root, "todo").includes(`${todo.id}.md`), "前置：todo 判拒后文件仍在 todo/");

      // doing 经机器 ack 路径判拒。
      const ack = await callTool(m, "graph_request_action", { op: "ack", id: doing.id, verdict: "accepted", note: "试图回执" });
      assert.equal(ack.acked, false, "已停权威的 doing 仍不可被机器回执");
      assert.equal(ack.reason, "invalidated_by_restart");
      assert.deepEqual(eventsFor(root, doing.id), ["request.created", "request.claimed", "request.rejected"],
        "前置：doing 必须已判拒");
      assert.ok(laneFiles(root, "doing").includes(`${doing.id}.md`), "前置：doing 判拒后文件仍在 doing/");

      // HTTP：todo 判拒件单条件作废。
      const single = await m.api(`/api/dsh-graph/requests/revoke/${todo.id}`, "POST",
        { workspace: "standalone", expected_root_fingerprint: m.fp, reason: "清理重启判拒" }, { cookie });
      assert.equal(single.status, 200, `单条作废必须 200（实得 ${single.status}: ${single.body.slice(0, 240)}）`);
      const singleBody = JSON.parse(single.body);
      assert.deepEqual(singleBody.revoked, [todo.id],
        `已判拒但仍在 todo/ 的纸条必须作废成功（实得 ${single.body.slice(0, 240)}）`);

      // HTTP：doing 判拒件批量作废。
      const batch = await m.api("/api/dsh-graph/requests/revoke", "POST",
        { workspace: "standalone", ids: [doing.id], expected_root_fingerprint: m.fp, reason: "清理 doing 判拒" }, { cookie });
      assert.equal(batch.status, 200, `批量作废必须 200（实得 ${batch.status}: ${batch.body.slice(0, 240)}）`);
      const batchBody = JSON.parse(batch.body);
      assert.deepEqual(batchBody.revoked, [doing.id],
        `已判拒但仍在 doing/ 的纸条必须作废成功（实得 ${batch.body.slice(0, 240)}）`);

      // 判据落在磁盘 + 事件流（不信响应体）。
      assert.ok(!laneFiles(root, "todo").includes(`${todo.id}.md`), "todo/ 不得残留已作废判拒纸条");
      assert.ok(!laneFiles(root, "doing").includes(`${doing.id}.md`), "doing/ 不得残留已作废判拒纸条");
      assert.ok(laneFiles(root, "revoked").includes(`${todo.id}.md`), "todo 判拒原件必须进 revoked/");
      assert.ok(laneFiles(root, "revoked").includes(`${doing.id}.md`), "doing 判拒原件必须进 revoked/");
      assert.deepEqual(eventsFor(root, todo.id), ["request.created", "request.rejected", "request.revoked"]);
      assert.deepEqual(eventsFor(root, doing.id), ["request.created", "request.claimed", "request.rejected", "request.revoked"]);
      for (const [id, from, reason] of [[todo.id, "todo", "清理重启判拒"], [doing.id, "doing", "清理 doing 判拒"]] as const) {
        const ev: any = events(root).find((e: any) => e.event === "request.revoked" && e.details?.request_id === id);
        assert.ok(ev, `必须写入 request.revoked（${id}）`);
        assert.equal(ev.details.from, from);
        assert.equal(ev.details.revoked_by, "human:web");
        assert.equal(ev.details.reason, reason);
        assert.equal(ev.details.verified, false, "已判拒纸条作废绝不得被标成 verified:true");
        assert.equal(ev.details.verify_reason, "invalidated_by_restart", "必须如实记录 verify_reason");
        assert.equal(ev.details.authority_id, signer.id, "必须记录原 authority id");
        assert.equal(ev.details.authority_kind, "serve");
        assert.equal(ev.details.revoked_to, `requests/revoked/${id}.md`);
      }
      const doingEv: any = events(root).find((e: any) => e.event === "request.revoked" && e.details?.request_id === doing.id);
      assert.equal(doingEv.details.claimed_by_actor, serviceCaller.actor, "doing 判拒作废仍必须带领用人");

      // 作废后机器消费仍不复活：pending 列表为空、诊断归零。
      const pendingAfter = await callTool(m, "graph_pending_requests", {});
      assert.deepEqual(pendingAfter.pending, [], "作废后 listVerifiedRequests 不得复活");
      assert.equal(pendingAfter.diagnostics.invalidated_by_restart ?? 0, 0,
        `作废后已离开 todo/，不得再被扫描判拒（实得 ${JSON.stringify(pendingAfter.diagnostics)}）`);

      // 幂等：重复 HTTP 作废返 already_revoked，不追加事件。
      const revokeEventsBefore = events(root).filter((e: any) => e.event === "request.revoked").length;
      const again = await m.api(`/api/dsh-graph/requests/revoke/${todo.id}`, "POST",
        { workspace: "standalone", expected_root_fingerprint: m.fp }, { cookie });
      assert.equal(again.status, 200);
      const againBody = JSON.parse(again.body);
      assert.deepEqual(againBody.revoked, []);
      assert.equal(againBody.skipped?.[0]?.reason, "already_revoked",
        `重复作废必须返 already_revoked（实得 ${again.body.slice(0, 200)}）`);
      assert.equal(events(root).filter((e: any) => e.event === "request.revoked").length, revokeEventsBefore,
        "重复作废不得追加 request.revoked");

      // 看板投影：进入只读 revoked 桶，计数更新，原泳道不再显示。
      const board = await m.api("/api/dsh-graph", "GET", undefined, { cookie });
      assert.equal(board.status, 200);
      const notes = JSON.parse(board.body)?.notes;
      assert.ok(notes, "看板载荷必须带 notes");
      assert.deepEqual(notes.todo, [], "todo 泳道必须为空");
      assert.deepEqual(notes.doing, [], "doing 泳道必须为空");
      assert.deepEqual(notes.revoked.map((n: any) => n.id).sort(), [todo.id, doing.id].sort(), "两条判拒作废纸条必须在 revoked 泳道");
      assert.equal(notes.counts.revoked, 2, "作废计数必须为 2");
    } finally {
      try { signer.close(); } catch { /* 已关闭则忽略 */ }
    }
  });
});

test("g674 独立服务侧：rejected→gc_reclaimed 无文件与纯 rejected 无文件均可经真实 HTTP 作废", async () => {
  await service("g674revoke-gc", async (m) => {
    const cookie = await m.login();
    const root = m.ws.graphRoot;
    const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
    const signer = new RequestAuthority(root, "serve");
    let gcNote: any, pureNote: any;
    try {
      const mk = (suffix: string) => signer.createRequest(
        { source: src, target: { goal: null, action: "note", payload: {} }, reason: `服务侧 g674 ${suffix}` }, m.fp);
      gcNote = mk("gc");
      pureNote = mk("pure");
      signer.close();

      // 真实 MCP list 路径判拒两张（写 request.rejected），文件仍在 todo/。
      const listed = await callTool(m, "graph_pending_requests", {});
      assert.deepEqual(listed.pending, [], "判拒纸条不得进入机器可消费 pending");
      assert.equal(listed.diagnostics.invalidated_by_restart, 2,
        `listVerifiedRequests 必须报告 invalidated_by_restart=2（实得 ${JSON.stringify(listed.diagnostics)}）`);
      for (const n of [gcNote, pureNote]) {
        assert.deepEqual(eventsFor(root, n.id), ["request.created", "request.rejected"]);
        assert.ok(laneFiles(root, "todo").includes(`${n.id}.md`), "前置：判拒后文件仍在 todo/");
      }
      // 纯 rejected 无文件：删除原件（无 gc_reclaimed 事件）。
      rmSync(join(root, "requests", "todo", `${pureNote.id}.md`), { force: true });
      // rejected→gc_reclaimed：真实 gcRequests 回收 gcNote（无文件）。
      const OriginalNow = Date.now;
      try {
        (Date as any).now = () => OriginalNow() + 2 * 3600_000;
        const gc = (m.channel as any).authority.gcRequests();
        assert.ok(gc.reclaimed >= 1, "前置：真实 GC 必须回收");
      } finally {
        (Date as any).now = OriginalNow;
      }
      assert.deepEqual(eventsFor(root, gcNote.id), ["request.created", "request.rejected", "request.gc_reclaimed"]);
      assert.ok(!laneFiles(root, "todo").includes(`${gcNote.id}.md`), "前置：GC 后无文件");
      assert.ok(!laneFiles(root, "todo").includes(`${pureNote.id}.md`), "前置：纯 rejected 已无文件");

      // 真实 HTTP：批量作废两条。
      const r = await m.api("/api/dsh-graph/requests/revoke", "POST",
        { workspace: "standalone", ids: [gcNote.id, pureNote.id], expected_root_fingerprint: m.fp, reason: "清理被拒/已回收" }, { cookie });
      assert.equal(r.status, 200, `g-674 作废必须 200（实得 ${r.status}: ${r.body.slice(0, 240)}）`);
      const body = JSON.parse(r.body);
      assert.deepEqual((body.revoked ?? []).slice().sort(), [gcNote.id, pureNote.id].sort(),
        `两条必须作废成功（实得 ${r.body.slice(0, 240)}）`);
      assert.deepEqual(body.skipped ?? [], []);

      // 磁盘 + 事件流（无文件不移动、不凭空产生 revoked/ 原件）。
      assert.deepEqual(laneFiles(root, "revoked"), [], "无文件作废不得产生 revoked/ 文件");
      assert.deepEqual(eventsFor(root, gcNote.id), ["request.created", "request.rejected", "request.gc_reclaimed", "request.revoked"]);
      assert.deepEqual(eventsFor(root, pureNote.id), ["request.created", "request.rejected", "request.revoked"]);
      const evGc: any = events(root).find((e: any) => e.event === "request.revoked" && e.details?.request_id === gcNote.id);
      assert.equal(evGc.details.from, "gc_reclaimed");
      assert.equal(evGc.details.revoked_by, "human:web");
      assert.equal(evGc.details.reason, "清理被拒/已回收");
      assert.equal(evGc.details.verified, false);
      assert.equal(evGc.details.verify_reason, "file_missing");
      assert.equal(evGc.details.authority_id, signer.id);
      assert.equal(evGc.details.authority_kind, "serve");
      assert.equal(evGc.details.revoked_to, undefined);
      const evPure: any = events(root).find((e: any) => e.event === "request.revoked" && e.details?.request_id === pureNote.id);
      assert.equal(evPure.details.from, "rejected");
      assert.equal(evPure.details.verified, false);
      assert.equal(evPure.details.verify_reason, "file_missing");
      assert.equal(evPure.details.revoked_to, undefined);

      // 看板投影：rejected 桶清空，revoked 桶计入，counts.rejected 减、counts.revoked 增。
      const board = await m.api("/api/dsh-graph", "GET", undefined, { cookie });
      assert.equal(board.status, 200);
      const notes = JSON.parse(board.body)?.notes;
      assert.ok(notes, "看板载荷必须带 notes");
      assert.deepEqual(notes.rejected, [], "被拒桶必须清空");
      assert.deepEqual(notes.revoked.map((n: any) => n.id).sort(), [gcNote.id, pureNote.id].sort(), "进入已作废泳道");
      assert.equal(notes.counts.rejected, 0);
      assert.equal(notes.counts.revoked, 2);
      assert.ok(notes.revoked.every((n: any) => n.lane === "revoked"));

      // 幂等：重复作废 already_revoked，不追加事件。
      const countBefore = events(root).filter((e: any) => e.event === "request.revoked").length;
      const again = await m.api(`/api/dsh-graph/requests/revoke/${gcNote.id}`, "POST",
        { workspace: "standalone", expected_root_fingerprint: m.fp }, { cookie });
      assert.equal(again.status, 200);
      const againBody = JSON.parse(again.body);
      assert.deepEqual(againBody.revoked, []);
      assert.equal(againBody.skipped?.[0]?.reason, "already_revoked");
      assert.equal(events(root).filter((e: any) => e.event === "request.revoked").length, countBefore);
    } finally {
      try { signer.close(); } catch { /* 已关闭 */ }
    }
  });
});
