/**
 * g-667 追加（负责人 2026-12-15，范围 B）：**插件侧真实 HTTP** 作废路由。
 *
 * ── 为什么必须单列（g-667 第二轮的教训）──────────────────────────────────────────
 * `g667-revoke-service-http.test.ts` 驱动的是**独立服务**（`core/service/server.ts`）。插件侧的
 * `/api/dsh-graph/requests/revoke` 是**另一条注册链**（`apply()` 的 `httpRoutes()` + 宿主
 * `WebServer.register`）。上一轮 `archive` 就是因为「未声明 `kind: "prefix"` ⇒ 恒 404」而两侧证据
 * 互相冒充未被发现。本文件保证作废同样有一条**只属于插件侧**的证据。
 *
 * ── 判定口径（不使用任何冒名替代）──────────────────────────────────────────────
 * ① `makeRealHost({ http: true })` 让真实宿主 `WebServer` 监听 127.0.0.1:0，`apply()` 真实注册
 *    `/api/dsh-graph` 单一 prefix 入口；请求经 **node:http 真实 socket** 发出，走
 *    `dispatchRequest` → `admitRequest`（真实 HostConnectionService 验签 cookie）→ 路由表 → handler。
 * ② **不**调用 `getRequestGateway()` 的 revoke 完成动作，**不**直调 `revokeBoardNotes` ——
 *    作废只能由 HTTP 响应触发（是否真作废以**磁盘与事件流**为判据）。
 * ③ 网关仅用于「准备一张在途纸条」的前置（写纸条 / 领用），那是既有 g-660/g-661 的工具侧语义。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";

import { makeRealHost } from "./_g610-real-host.ts";
import { readEvents } from "../events.ts";
import { boardPayload } from "../ops.ts";
import { RequestAuthority } from "../requests.ts";
import { getRequestGateway, REQUESTS_REVOKE_ROUTE, REQUESTS_ROUTE } from "../../dist/index.js";

const ROUTE = "/api/dsh-graph/requests/revoke";
const ownerHeaders = (cookie: string) => ({ "content-type": "application/json", cookie, "sec-fetch-site": "same-origin" });

const lanes = (root: string, lane: string) => {
  const dir = join(root, "requests", lane);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
};
const revokedEvents = (root: string) => readEvents(root).filter((e: any) => e.event === "request.revoked");
const chain = (root: string, id: string) => readEvents(root)
  .filter((e: any) => e.details?.request_id === id).map((e: any) => e.event);

/** 前置：写一张纸条并（可选）领用。返回 id；领用/结单走既有工具侧语义，作废一律走 HTTP。 */
function seedNote(h: any, label: string, claim = false): string {
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;
  const written = gw.write(h.ws, { goal: "g-667", action: "note", reason: label, expected_root_fingerprint: fp });
  assert.equal(written.ok, true, `前置写入必须成功（实得 ${JSON.stringify(written).slice(0, 160)}）`);
  const id: string = written.request.id;
  if (claim) {
    const claimed = gw.consume("claim", h.ws, "sess-super", { id });
    assert.equal(claimed.ok, true, `前置领用必须成功（实得 ${JSON.stringify(claimed).slice(0, 160)}）`);
  }
  return id;
}

test("g-667 追加 插件侧 HTTP（真实分发）：路由已注册为 prefix，REQUESTS_ROUTE 仍是 exact", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  assert.equal(REQUESTS_REVOKE_ROUTE, `${REQUESTS_ROUTE}/revoke`, "作废路由必须挂在集合端点之下（同一鉴权边界）");

  const plugin: any = await import("../../dist/index.js");
  // 用真实注册的**同一条**建表口径（buildRouteTable）验证 kind：
  // 反向保护 —— 若把 REQUESTS_ROUTE 改成 prefix，`/requests/<任意子路径>` 会落进 gateway.write/snapshot。
  const table = plugin.buildRouteTable([
    { path: plugin.REQUESTS_ROUTE, handler() {} },
    { kind: "prefix", path: plugin.REQUESTS_REVOKE_ROUTE, handler() {} },
  ]);
  assert.ok(table.exact.has(plugin.REQUESTS_ROUTE), "REQUESTS_ROUTE 必须仍在 exact 表");
  assert.ok(!table.prefixes.has(plugin.REQUESTS_ROUTE), "REQUESTS_ROUTE 绝不能被登记为 prefix");
  assert.ok(table.prefixes.has(plugin.REQUESTS_REVOKE_ROUTE), "作废路由必须是 prefix（否则单条 /revoke/<id> 永远到不了 handler）");
});

test("g-667 追加 插件侧 HTTP（真实分发）：未认证两条作废路径一律 401，业务零触达", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const id = seedNote(h, "未认证不得作废");
  const before = revokedEvents(h.root).length;
  for (const [label, path] of [
    ["批量", `${ROUTE}?workspace=${encodeURIComponent(h.ws)}`],
    ["单条", `${ROUTE}/${id}?workspace=${encodeURIComponent(h.ws)}`],
  ] as const) {
    const anon = await h.http.request("POST", path, { "content-type": "application/json", "sec-fetch-site": "same-origin" }, JSON.stringify({ ids: [id] }));
    assert.equal(anon.status, 401, `${label}：无凭证必须 401（实得 ${anon.status}: ${JSON.stringify(anon.body).slice(0, 120)}）`);
    const forged = await h.http.request("POST", path, { "content-type": "application/json", cookie: "dsh_auth=forged", "sec-fetch-site": "same-origin" }, JSON.stringify({ ids: [id] }));
    assert.equal(forged.status, 401, `${label}：伪造凭证必须 401（实得 ${forged.status}）`);
  }
  assert.equal(revokedEvents(h.root).length, before, "拒绝路径不得写 request.revoked");
  assert.ok(lanes(h.root, "todo").includes(`${id}.md`), "拒绝路径绝不移出 todo/");
  assert.equal(lanes(h.root, "revoked").length, 0, "拒绝路径绝不产生 revoked/ 文件");
});

test("g-667 追加 插件侧 HTTP（真实分发）：错指纹 409、缺指纹 400，均零作废", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const id = seedNote(h, "指纹门禁");
  const cookie = await h.http.mintOwnerCookie();
  const before = revokedEvents(h.root).length;
  const ws = encodeURIComponent(h.ws);

  const wrong = await h.http.request("POST", ROUTE, ownerHeaders(cookie), JSON.stringify({ workspace: h.ws, ids: [id], expected_root_fingerprint: "deadbeefdeadbeef" }));
  assert.equal(wrong.status, 409, `错指纹必须 409（实得 ${wrong.status}: ${JSON.stringify(wrong.body).slice(0, 160)}）`);
  assert.equal(wrong.body?.reason, "root_fingerprint_mismatch");

  const wrongSingle = await h.http.request("POST", `${ROUTE}/${id}?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({ expected_root_fingerprint: "deadbeefdeadbeef" }));
  assert.equal(wrongSingle.status, 409, `单条错指纹必须 409（实得 ${wrongSingle.status}）`);

  const missing = await h.http.request("POST", ROUTE, ownerHeaders(cookie), JSON.stringify({ workspace: h.ws, ids: [id] }));
  assert.equal(missing.status, 400, `缺指纹必须 400 fail-closed（实得 ${missing.status}）`);
  assert.equal(missing.body?.reason, "missing_root_fingerprint");

  assert.equal(revokedEvents(h.root).length, before, "门禁拒绝零事件");
  assert.ok(lanes(h.root, "todo").includes(`${id}.md`), "门禁拒绝绝不移出 todo/");
});

test("g-667 追加 插件侧 HTTP（真实分发）：todo 单条与 doing 批量作废 200，原件进 revoked/ 且事件链完整", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;
  const ws = encodeURIComponent(h.ws);

  const fromTodo = seedNote(h, "插件侧：todo 作废");
  const fromDoing = seedNote(h, "插件侧：doing 作废", true);
  assert.ok(lanes(h.root, "doing").includes(`${fromDoing}.md`), "前置：doing 纸条在 doing/");

  // ① 单条：id 只来自路径段（与归档同形）。
  const single = await h.http.request("POST", `${ROUTE}/${fromTodo}?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({ expected_root_fingerprint: fp, reason: "写错了" }));
  assert.equal(single.status, 200, `单条作废必须 200（实得 ${single.status}: ${JSON.stringify(single.body).slice(0, 200)}）`);
  assert.deepEqual(single.body?.revoked, [fromTodo], `响应必须如实回报（实得 ${JSON.stringify(single.body).slice(0, 200)}）`);

  // ② 批量：ids 取自体。
  const batch = await h.http.request("POST", `${ROUTE}?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({ ids: [fromDoing], expected_root_fingerprint: fp, reason: "卡死" }));
  assert.equal(batch.status, 200, `批量作废必须 200（实得 ${batch.status}: ${JSON.stringify(batch.body).slice(0, 200)}）`);
  assert.deepEqual(batch.body?.revoked, [fromDoing]);

  // ③ 判据落在磁盘与事件流（不信响应体）。
  assert.ok(!lanes(h.root, "todo").includes(`${fromTodo}.md`), "todo 纸条必须离开 todo/");
  assert.ok(!lanes(h.root, "doing").includes(`${fromDoing}.md`), "doing 纸条必须离开 doing/");
  assert.ok(lanes(h.root, "revoked").includes(`${fromTodo}.md`), "todo 原件必须进 requests/revoked/");
  assert.ok(lanes(h.root, "revoked").includes(`${fromDoing}.md`), "doing 原件必须进 requests/revoked/");
  assert.deepEqual(chain(h.root, fromTodo), ["request.created", "request.revoked"], "todo 链必须 created→revoked");
  assert.deepEqual(chain(h.root, fromDoing), ["request.created", "request.claimed", "request.revoked"], "doing 链必须 created→claimed→revoked");
  const ev: any = revokedEvents(h.root).find((e: any) => e.details.request_id === fromDoing);
  assert.equal(ev.details.from, "doing", "事件必须记原泳道 from=doing");
  assert.equal(ev.details.revoked_by, "human:web", "插件侧作废者必须是 human:web（与归档同口径）");
  assert.ok(String(ev.details.claimed_by_actor ?? "").length > 0, "doing 作废事件必须带领用人（UI「已被 <actor> 领用」的真源）");

  // ④ 看板载荷的投影：作废不得回到 todo/doing，必须出现在 revoked 桶（不得静默消失）。
  // 注：`gw.snapshot()` 是**纸条通道诊断**（根指纹/接收方），不含 notes；看板投影的真源是
  // `boardPayload`（插件 `/api/dsh-graph` 端点消费的同一函数，g-667 既有测试亦如此取）。
  const notes = (boardPayload(h.root) as any)?.notes;
  assert.ok(notes, "看板载荷必须带 notes（core/board-notes 的只读投影）");
  assert.deepEqual(notes.todo.map((n: any) => n.id), [], "看板 todo 泳道必须为空");
  assert.deepEqual(notes.doing.map((n: any) => n.id), [], "看板 doing 泳道必须为空");
  assert.deepEqual(notes.revoked.map((n: any) => n.id).sort(), [fromDoing, fromTodo].sort(), "作废纸条必须在看板「已作废」桶");
});

test("g-667 追加 插件侧 HTTP（真实分发）：已完成的纸条作废被拒（not_in_flight），done/ 原件零改动", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;
  const id = seedNote(h, "插件侧：已完成不得作废", true);
  const acked = gw.consume("ack", h.ws, "sess-super", { id, verdict: "accepted", note: "done" });
  assert.equal(acked.ok, true, `前置结单必须成功（实得 ${JSON.stringify(acked).slice(0, 160)}）`);
  const donePath = join(h.root, "requests", "done", `${id}.md`);
  const before = fs.readFileSync(donePath, "utf8");

  const r = await h.http.request("POST", `${ROUTE}?workspace=${encodeURIComponent(h.ws)}`, ownerHeaders(cookie), JSON.stringify({ ids: [id], expected_root_fingerprint: fp }));
  assert.equal(r.status, 200, `拒绝也是 200 + 原因码（与归档同形，实得 ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}）`);
  assert.deepEqual(r.body?.revoked, [], "已完成的纸条绝不能被作废");
  assert.equal(r.body?.skipped?.[0]?.reason, "not_in_flight", `必须给出稳定原因码（实得 ${JSON.stringify(r.body?.skipped)}）`);
  assert.equal(fs.readFileSync(donePath, "utf8"), before, "done/ 原件必须逐字节不变（审计底线：delivered 回执不可被作废删除）");
  assert.ok(!chain(h.root, id).includes("request.revoked"), "被拒不得写 request.revoked");
});

test("g-667 追加 插件侧 HTTP（真实分发）：路径形态裁决 —— 更深子路径 404、非法百分号 400、非 POST 405", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const ws = encodeURIComponent(h.ws);
  const deep = await h.http.request("POST", `${ROUTE}/a/b?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({}));
  assert.equal(deep.status, 404, `更深子路径必须 404（实得 ${deep.status}）`);
  const trailing = await h.http.request("POST", `${ROUTE}/?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({}));
  assert.equal(trailing.status, 404, `尾斜杠必须 404（实得 ${trailing.status}）`);
  const badEnc = await h.http.request("POST", `${ROUTE}/%E0%A4%A?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({}));
  assert.equal(badEnc.status, 400, `非法百分号必须 400（实得 ${badEnc.status}）`);
  const get = await h.http.request("GET", `${ROUTE}?workspace=${ws}`, ownerHeaders(cookie));
  assert.equal(get.status, 405, `非 POST 必须 405（实得 ${get.status}）`);
});

test("g-669 插件侧 HTTP（真实分发）：外部存活 / 已停止权威签署的在途 todo/doing 作废成功，事件如实标注 verified:false", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;
  const ws = encodeURIComponent(h.ws);

  const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
  const serviceCaller = { session_id: "unknown", actor: "mcp:local-service", verified: false, auth_basis: "trusted-local-bearer" };
  const makeSignerNotes = (label: string, stop: boolean) => {
    const signer = new RequestAuthority(h.root, "serve");
    const mk = (suffix: string) => signer.createRequest(
      { source: src, target: { goal: "g-669", action: "note", payload: {} }, reason: `${label} ${suffix}` }, fp);
    const todo = mk("todo");
    const doing = mk("doing");
    const claimed = signer.claimRequest(doing.id, serviceCaller, fp);
    assert.equal(claimed.claimed, true, `前置：${label} doing 必须能由外部签发权威领用（实得 ${JSON.stringify(claimed)}）`);
    if (stop) signer.close();
    return { signer, todo, doing };
  };
  const live = makeSignerNotes("插件侧存活外部权威", false);
  const stopped = makeSignerNotes("插件侧已停权威", true);
  try {
    // 真实 HTTP：单条作废外部存活 doing；批量作废其余三张（含已停权威 doing）。
    const single = await h.http.request("POST", `${ROUTE}/${live.doing.id}?workspace=${ws}`, ownerHeaders(cookie),
      JSON.stringify({ expected_root_fingerprint: fp, reason: "外部 doing 卡死" }));
    assert.equal(single.status, 200, `单条作废必须 200（实得 ${single.status}: ${JSON.stringify(single.body).slice(0, 200)}）`);
    assert.deepEqual(single.body?.revoked, [live.doing.id],
      `外部权威 doing 必须作废成功（实得 ${JSON.stringify(single.body).slice(0, 240)}）`);

    const rest = [live.todo.id, stopped.todo.id, stopped.doing.id];
    const batch = await h.http.request("POST", `${ROUTE}?workspace=${ws}`, ownerHeaders(cookie),
      JSON.stringify({ ids: rest, expected_root_fingerprint: fp, reason: "清理卡死纸条" }));
    assert.equal(batch.status, 200, `批量作废必须 200（实得 ${batch.status}: ${JSON.stringify(batch.body).slice(0, 200)}）`);
    assert.deepEqual((batch.body?.revoked ?? []).slice().sort(), rest.slice().sort(),
      `外部/已停权威纸条必须全部作废成功（实得 ${JSON.stringify(batch.body).slice(0, 240)}）`);
    assert.deepEqual(batch.body?.skipped ?? [], [],
      "不得再以 skipped_live_foreign_authority / invalidated_by_restart 跳过");

    // 判据落在磁盘 + 事件流（不信响应体）。
    for (const [note, signer, from, reason] of [
      [live.todo, live.signer, "todo", "skipped_live_foreign_authority"],
      [live.doing, live.signer, "doing", "skipped_live_foreign_authority"],
      [stopped.todo, stopped.signer, "todo", "invalidated_by_restart"],
      [stopped.doing, stopped.signer, "doing", "invalidated_by_restart"],
    ] as const) {
      assert.ok(!lanes(h.root, "todo").includes(`${note.id}.md`), "todo/ 不得残留已作废纸条");
      assert.ok(!lanes(h.root, "doing").includes(`${note.id}.md`), "doing/ 不得残留已作废纸条");
      assert.ok(lanes(h.root, "revoked").includes(`${note.id}.md`), "原件必须保留在 requests/revoked/");
      const eventsChain = chain(h.root, note.id);
      assert.deepEqual(eventsChain, from === "doing"
        ? ["request.created", "request.claimed", "request.revoked"]
        : ["request.created", "request.revoked"], "事件链必须完整");
      const ev: any = revokedEvents(h.root).find((e: any) => e.details.request_id === note.id);
      assert.equal(ev.details.from, from);
      assert.equal(ev.details.revoked_by, "human:web", "插件侧作废者必须是 human:web");
      assert.equal(ev.details.verified, false, "无法验签的作废事件绝不得写成 verified:true");
      assert.equal(ev.details.verify_reason, reason, `verify_reason 必须如实为 ${reason}`);
      assert.equal(ev.details.authority_id, signer.id, "必须记录原 authority id");
      assert.equal(ev.details.revoked_to, `requests/revoked/${note.id}.md`);
    }

    // 看板投影：进入只读 revoked 桶，计数更新，原泳道不再显示。
    const notes = (boardPayload(h.root) as any)?.notes;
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

test("g-671 插件侧 HTTP（真实分发）：已判拒（invalidated_by_restart）但仍留在 todo/doing 的纸条可作废，事件如实标注 verified:false", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;
  const ws = encodeURIComponent(h.ws);
  const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
  const serviceCaller = { session_id: "unknown", actor: "mcp:local-service", verified: false, auth_basis: "trusted-local-bearer" };
  const signer = new RequestAuthority(h.root, "serve");
  try {
    const mk = (suffix: string) => signer.createRequest(
      { source: src, target: { goal: "g-671", action: "note", payload: {} }, reason: `插件侧判拒 ${suffix}` }, fp);
    const todo = mk("todo");
    const doing = mk("doing");
    assert.equal(signer.claimRequest(doing.id, serviceCaller, fp).claimed, true, "前置：旧权威必须能领用 doing 纸条");
    signer.close();

    // 前置：新权威经机器消费通道判拒（写 request.rejected），文件仍留在原泳道。
    const claim = gw.consume("claim", h.ws, "sess-super", { id: todo.id });
    assert.equal(claim.ok, false, "已停权威的 todo 仍不可被机器认领");
    assert.equal(claim.reason, "invalidated_by_restart");
    assert.deepEqual(chain(h.root, todo.id), ["request.created", "request.rejected"],
      "前置：todo 必须已判拒（文件仍在 todo/）");
    const ack = gw.consume("ack", h.ws, "sess-super", { id: doing.id, verdict: "accepted", note: "试图回执" });
    assert.equal(ack.ok, false, "已停权威的 doing 仍不可被机器回执");
    assert.equal(ack.reason, "invalidated_by_restart");
    assert.deepEqual(chain(h.root, doing.id), ["request.created", "request.claimed", "request.rejected"],
      "前置：doing 必须已判拒（文件仍在 doing/）");
    assert.ok(lanes(h.root, "todo").includes(`${todo.id}.md`), "前置：判拒后 todo 文件仍物理留在 todo/");
    assert.ok(lanes(h.root, "doing").includes(`${doing.id}.md`), "前置：判拒后 doing 文件仍物理留在 doing/");

    // HTTP：单条作废 todo 判拒件。
    const single = await h.http.request("POST", `${ROUTE}/${todo.id}?workspace=${ws}`, ownerHeaders(cookie),
      JSON.stringify({ expected_root_fingerprint: fp, reason: "清理重启判拒" }));
    assert.equal(single.status, 200, `单条作废必须 200（实得 ${single.status}: ${JSON.stringify(single.body).slice(0, 240)}）`);
    assert.deepEqual(single.body?.revoked, [todo.id],
      `已判拒但仍在 todo/ 的纸条必须作废成功（实得 ${JSON.stringify(single.body).slice(0, 240)}）`);

    // HTTP：批量作废 doing 判拒件。
    const batch = await h.http.request("POST", `${ROUTE}?workspace=${ws}`, ownerHeaders(cookie),
      JSON.stringify({ ids: [doing.id], expected_root_fingerprint: fp, reason: "清理 doing 判拒" }));
    assert.equal(batch.status, 200, `批量作废必须 200（实得 ${batch.status}: ${JSON.stringify(batch.body).slice(0, 240)}）`);
    assert.deepEqual(batch.body?.revoked, [doing.id],
      `已判拒但仍在 doing/ 的纸条必须作废成功（实得 ${JSON.stringify(batch.body).slice(0, 240)}）`);

    // 判据落在磁盘 + 事件流（不信响应体）。
    assert.ok(!lanes(h.root, "todo").includes(`${todo.id}.md`), "todo/ 不得残留已作废判拒纸条");
    assert.ok(!lanes(h.root, "doing").includes(`${doing.id}.md`), "doing/ 不得残留已作废判拒纸条");
    assert.ok(lanes(h.root, "revoked").includes(`${todo.id}.md`), "todo 判拒原件必须进 revoked/");
    assert.ok(lanes(h.root, "revoked").includes(`${doing.id}.md`), "doing 判拒原件必须进 revoked/");
    assert.deepEqual(chain(h.root, todo.id), ["request.created", "request.rejected", "request.revoked"], "todo 链必须保留 rejected 并追加 revoked");
    assert.deepEqual(chain(h.root, doing.id), ["request.created", "request.claimed", "request.rejected", "request.revoked"], "doing 链必须保留 rejected 并追加 revoked");
    for (const [id, from, reason] of [[todo.id, "todo", "清理重启判拒"], [doing.id, "doing", "清理 doing 判拒"]] as const) {
      const ev: any = revokedEvents(h.root).find((e: any) => e.details.request_id === id);
      assert.ok(ev, `必须写入 request.revoked（${id}）`);
      assert.equal(ev.details.from, from);
      assert.equal(ev.details.revoked_by, "human:web");
      assert.equal(ev.details.reason, reason);
      assert.equal(ev.details.verified, false, "已判拒纸条作废绝不得被标成 verified:true");
      assert.equal(ev.details.verify_reason, "invalidated_by_restart", "必须如实记录 verify_reason");
      assert.equal(ev.details.authority_id, signer.id, "必须记录原 authority id");
      assert.equal(ev.details.authority_kind, "serve", "必须记录原 authority kind");
      assert.equal(ev.details.revoked_to, `requests/revoked/${id}.md`);
    }
    if (doing.id) {
      const ev: any = revokedEvents(h.root).find((e: any) => e.details.request_id === doing.id);
      assert.equal(ev.details.claimed_by_actor, serviceCaller.actor, "doing 判拒作废仍必须带领用人");
      assert.equal(ev.details.claimed_by_session, serviceCaller.session_id);
    }

    // 幂等：重复作废返 already_revoked，且不追加事件。
    const eventsCount = revokedEvents(h.root).length;
    const again = await h.http.request("POST", `${ROUTE}?workspace=${ws}`, ownerHeaders(cookie),
      JSON.stringify({ ids: [todo.id], expected_root_fingerprint: fp }));
    assert.equal(again.status, 200);
    assert.deepEqual(again.body?.revoked, []);
    assert.equal(again.body?.skipped?.[0]?.reason, "already_revoked",
      `重复作废必须返 already_revoked（实得 ${JSON.stringify(again.body?.skipped)}）`);
    assert.equal(revokedEvents(h.root).length, eventsCount, "重复作废不得追加 request.revoked");

    // 看板投影：离开 todo/doing，进入只读 revoked 桶，计数更新。
    const notes = (boardPayload(h.root) as any)?.notes;
    assert.ok(notes, "看板载荷必须带 notes");
    assert.deepEqual(notes.todo, [], "todo 泳道必须为空");
    assert.deepEqual(notes.doing, [], "doing 泳道必须为空");
    assert.deepEqual(notes.revoked.map((n: any) => n.id).sort(), [todo.id, doing.id].sort(), "两条判拒作废纸条必须在 revoked 泳道");
    assert.equal(notes.counts.revoked, 2, "作废计数必须为 2");
  } finally {
    try { signer.close(); } catch { /* 已关闭则忽略 */ }
  }
});

test("g674 插件侧 HTTP（真实分发）：rejected→gc_reclaimed 无文件与纯 rejected 无文件均可作废，事件诚实、投影迁移", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;
  const ws = encodeURIComponent(h.ws);
  const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
  const signer = new RequestAuthority(h.root, "serve");
  let gcNote: any, pureNote: any;
  try {
    const mk = (suffix: string) => signer.createRequest(
      { source: src, target: { goal: "g-674", action: "note", payload: {} }, reason: `插件侧 g674 ${suffix}` }, fp);
    gcNote = mk("gc");
    pureNote = mk("pure");
    signer.close();
    for (const n of [gcNote, pureNote]) {
      const claim = gw.consume("claim", h.ws, "sess-super", { id: n.id });
      assert.equal(claim.ok, false, "前置：已停权威 todo 仍不可被机器认领");
      assert.equal(claim.reason, "invalidated_by_restart");
      assert.deepEqual(chain(h.root, n.id), ["request.created", "request.rejected"]);
    }
    // 纯 rejected 无文件：先删原件（无 gc_reclaimed 事件）。
    fs.rmSync(join(h.root, "requests", "todo", `${pureNote.id}.md`), { force: true });
    // rejected→gc_reclaimed：真实 gcRequests（外部已停权威 → dead_authority_invalidated），无文件。
    const gcAuth = new RequestAuthority(h.root, "serve");
    const OriginalNow = Date.now;
    try {
      (Date as any).now = () => OriginalNow() + 2 * 3600_000;
      const gc = gcAuth.gcRequests();
      assert.ok(gc.reclaimed >= 1, "前置：真实 GC 必须回收");
    } finally {
      (Date as any).now = OriginalNow;
      gcAuth.close();
    }
    assert.deepEqual(chain(h.root, gcNote.id), ["request.created", "request.rejected", "request.gc_reclaimed"]);
    assert.ok(!lanes(h.root, "todo").includes(`${gcNote.id}.md`), "前置：GC 后无文件");
    assert.ok(!lanes(h.root, "todo").includes(`${pureNote.id}.md`), "前置：纯 rejected 已无文件");

    // HTTP 批量作废（插件侧真实 socket 分发）。
    const r = await h.http.request("POST", `${ROUTE}?workspace=${ws}`, ownerHeaders(cookie),
      JSON.stringify({ ids: [gcNote.id, pureNote.id], expected_root_fingerprint: fp, reason: "清理被拒/已回收" }));
    assert.equal(r.status, 200, `g-674 作废必须 200（实得 ${r.status}: ${JSON.stringify(r.body).slice(0, 240)}）`);
    assert.deepEqual((r.body?.revoked ?? []).slice().sort(), [gcNote.id, pureNote.id].sort(),
      `两条必须作废成功（实得 ${JSON.stringify(r.body).slice(0, 240)}）`);
    assert.deepEqual(r.body?.skipped ?? [], []);

    // 磁盘 + 事件流（不移动无文件条目、不凭空产生 revoked/ 原件）。
    assert.deepEqual(lanes(h.root, "revoked"), [], "无文件作废不得产生 revoked/ 文件");
    assert.deepEqual(chain(h.root, gcNote.id), ["request.created", "request.rejected", "request.gc_reclaimed", "request.revoked"]);
    assert.deepEqual(chain(h.root, pureNote.id), ["request.created", "request.rejected", "request.revoked"]);
    const evGc: any = revokedEvents(h.root).find((e: any) => e.details.request_id === gcNote.id);
    assert.equal(evGc.details.from, "gc_reclaimed");
    assert.equal(evGc.details.revoked_by, "human:web");
    assert.equal(evGc.details.reason, "清理被拒/已回收");
    assert.equal(evGc.details.verified, false);
    assert.equal(evGc.details.verify_reason, "file_missing");
    assert.equal(evGc.details.authority_id, signer.id);
    assert.equal(evGc.details.authority_kind, "serve");
    assert.equal(evGc.details.revoked_to, undefined);
    const evPure: any = revokedEvents(h.root).find((e: any) => e.details.request_id === pureNote.id);
    assert.equal(evPure.details.from, "rejected");
    assert.equal(evPure.details.verified, false);
    assert.equal(evPure.details.verify_reason, "file_missing");
    assert.equal(evPure.details.revoked_to, undefined);

    // 看板投影：rejected 桶清空，revoked 桶计入，counts.rejected 减、counts.revoked 增。
    const notes = (boardPayload(h.root) as any)?.notes;
    assert.ok(notes, "看板载荷必须带 notes");
    assert.deepEqual(notes.rejected, [], "被拒桶必须清空");
    assert.deepEqual(notes.revoked.map((n: any) => n.id).sort(), [gcNote.id, pureNote.id].sort(), "进入已作废泳道");
    assert.equal(notes.counts.rejected, 0);
    assert.equal(notes.counts.revoked, 2);
    assert.ok(notes.revoked.every((n: any) => n.lane === "revoked"));

    // 幂等：再次 HTTP 作废 already_revoked，不追加事件。
    const countBefore = revokedEvents(h.root).length;
    const again = await h.http.request("POST", `${ROUTE}?workspace=${ws}`, ownerHeaders(cookie),
      JSON.stringify({ ids: [gcNote.id], expected_root_fingerprint: fp }));
    assert.equal(again.status, 200);
    assert.deepEqual(again.body?.revoked, []);
    assert.equal(again.body?.skipped?.[0]?.reason, "already_revoked");
    assert.equal(revokedEvents(h.root).length, countBefore);
  } finally {
    try { signer.close(); } catch { /* 已关闭 */ }
  }
});
