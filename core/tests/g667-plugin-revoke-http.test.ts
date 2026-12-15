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
