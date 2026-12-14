/**
 * g-667（第三轮返工）：**插件侧真实 HTTP** 归档路由。
 *
 * ── 这个文件为什么存在（两轮都没抓到的核心教训）────────────────────────────────
 * 前两轮的验证都没打到插件侧 HTTP 分发：
 *   · `scripts/g667-notes-render-check.mjs` 驱动的是**独立服务**（`core/service/server.ts`）；
 *   · `requests-g661-real-host.test.ts` 的归档用例**进程内直调** `archiveBoardNotes(...)`。
 * ⇒ `dsh-graph-host/index.js` 的归档路由从未被任何测试触达，于是「路由未声明 prefix ⇒ 恒 404」
 * 和「handler 里 `requireRoot` 不在词法作用域 ⇒ 恒 500 ReferenceError」两类缺陷一路放行。
 *
 * ── 本文件的判定口径（不使用任何冒名替代）──────────────────────────────────────
 * ① 通过 `makeRealHost({ http: true })` 让真实宿主 `WebServer` 监听 127.0.0.1:0，`apply()` 真实注册
 *    `/api/dsh-graph` 单一 prefix 入口；请求经 **node:http 真实 socket** 发出，走
 *    `dispatchRequest` → `admitRequest`（真实 HostConnectionService 验签 cookie）→ 路由表 → handler。
 * ② **不**调用 `getRequestGateway()` 完成归档动作，**不**直调 `archiveBoardNotes` —— 归档只能由
 *    HTTP 响应触发（是否真的归档以**磁盘与事件流**为判据）。
 * ③ 网关仅用于「准备一张已完成纸条」的前置（写纸条 + 领用 + 结单），这些是既有 g-660/g-661 的
 *    工具侧语义，不属于本目标新增路径；归档本身 100% 走 HTTP。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";

import { makeRealHost } from "./_g610-real-host.ts";
import { readEvents } from "../events.ts";
import { getRequestGateway } from "../../dist/index.js";

const ROUTE = "/api/dsh-graph/requests/archive";
/** owner cookie + 同源标记（与其它 owner 端点用例同一形状）。 */
const ownerHeaders = (cookie: string) => ({ "content-type": "application/json", cookie, "sec-fetch-site": "same-origin" });

const archivedOf = (root: string) => readEvents(root).filter((e: any) => e.event === "request.archived");
const doneFiles = (root: string) => {
  const dir = join(root, "requests", "done");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
};
const archiveFiles = (root: string) => {
  const dir = join(root, "requests", "archive");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => fs.readdirSync(join(dir, d.name)).map((f) => `${d.name}/${f}`));
};

/**
 * 前置：准备一张**已完成**纸条（created → claimed → acked），返回 id。
 * 走既有工具侧语义（不是本目标新增的归档路径）；归档动作在用例里一律经 HTTP 触发。
 */
function seedCompletedNote(h: any, label: string): string {
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;
  const written = gw.write(h.ws, {
    goal: "g-667", action: "note", reason: label, expected_root_fingerprint: fp,
  });
  assert.equal(written.ok, true, `前置写入必须成功（实得 ${JSON.stringify(written).slice(0, 160)}）`);
  const id: string = written.request.id;
  const claimed = gw.consume("claim", h.ws, "sess-super", { id });
  assert.equal(claimed.ok, true, `前置领用必须成功（实得 ${JSON.stringify(claimed).slice(0, 160)}）`);
  const acked = gw.consume("ack", h.ws, "sess-super", { id, verdict: "accepted", note: "done" });
  assert.equal(acked.ok, true, `前置结单必须成功（实得 ${JSON.stringify(acked).slice(0, 160)}）`);
  assert.ok(doneFiles(h.root).includes(`${id}.md`), "前置完成后纸条必须落在 done/");
  return id;
}

test("g-667 插件侧 HTTP（真实分发）：未认证的两条归档路径一律 401，业务零触达", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const id = seedCompletedNote(h, "未认证不得归档");
  const before = archivedOf(h.root).length;

  for (const [label, path, body] of [
    ["批量", `${ROUTE}?workspace=${encodeURIComponent(h.ws)}`, JSON.stringify({ ids: [id] })],
    ["单条", `${ROUTE}/${id}?workspace=${encodeURIComponent(h.ws)}`, "{}"],
  ] as const) {
    const anon = await h.http.request("POST", path, { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body);
    // 认证在**分发之前**：未认证请求即便路径不存在也先拿到 401（不泄漏命名空间结构）。
    assert.equal(anon.status, 401, `${label}：无凭证必须 401（实得 ${anon.status}: ${JSON.stringify(anon.body).slice(0, 120)}）`);
    const forged = await h.http.request("POST", path, { "content-type": "application/json", cookie: "dsh_auth=forged", "sec-fetch-site": "same-origin" }, body);
    assert.equal(forged.status, 401, `${label}：伪造凭证必须 401（实得 ${forged.status}）`);
  }
  assert.equal(archivedOf(h.root).length, before, "拒绝路径不得写 request.archived");
  assert.ok(doneFiles(h.root).includes(`${id}.md`), "拒绝路径绝不移出 done/");
  assert.equal(archiveFiles(h.root).length, 0, "拒绝路径绝不产生归档文件");
});

test("g-667 插件侧 HTTP（真实分发）：错指纹 409，缺指纹 400，均零归档", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const id = seedCompletedNote(h, "指纹门禁");
  const cookie = await h.http.mintOwnerCookie();
  const before = archivedOf(h.root).length;
  const ws = encodeURIComponent(h.ws);

  const wrong = await h.http.request("POST", ROUTE, ownerHeaders(cookie), JSON.stringify({ workspace: h.ws, ids: [id], expected_root_fingerprint: "deadbeefdeadbeef" }));
  assert.equal(wrong.status, 409, `错指纹必须 409（实得 ${wrong.status}: ${JSON.stringify(wrong.body).slice(0, 160)}）`);
  assert.equal(wrong.body?.reason, "root_fingerprint_mismatch");

  const wrongSingle = await h.http.request("POST", `${ROUTE}/${id}?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({ expected_root_fingerprint: "deadbeefdeadbeef" }));
  assert.equal(wrongSingle.status, 409, `单条错指纹必须 409（实得 ${wrongSingle.status}）`);

  const missing = await h.http.request("POST", ROUTE, ownerHeaders(cookie), JSON.stringify({ workspace: h.ws, ids: [id] }));
  assert.equal(missing.status, 400, `缺指纹必须 400 fail-closed（实得 ${missing.status}）`);
  assert.equal(missing.body?.reason, "missing_root_fingerprint");

  assert.equal(archivedOf(h.root).length, before, "门禁拒绝零事件");
  assert.ok(doneFiles(h.root).includes(`${id}.md`), "门禁拒绝绝不移出 done/");
});

test("g-667 插件侧 HTTP（真实分发）：批量与单条归档 200，文件落入 requests/archive/<YYYY-MM>/", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;
  const ws = encodeURIComponent(h.ws);

  // ① 批量：三条已完成纸条一次归档。
  const batch = [seedCompletedNote(h, "批量A"), seedCompletedNote(h, "批量B"), seedCompletedNote(h, "批量C")];
  const resp = await h.http.request("POST", `${ROUTE}?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({ ids: batch, expected_root_fingerprint: fp }));
  assert.equal(resp.status, 200, `批量归档必须 200（实得 ${resp.status}: ${JSON.stringify(resp.body).slice(0, 200)}）`);
  assert.deepEqual([...(resp.body?.archived ?? [])].sort(), [...batch].sort(), "响应须如实回报已归档的 id");
  assert.deepEqual(resp.body?.skipped, [], "全部可归档时 skipped 必须为空");

  // ② 单条：路径段里的 id **只**来自路径（query 不参与）。
  const single = seedCompletedNote(h, "单条D");
  const singleResp = await h.http.request("POST", `${ROUTE}/${single}?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({ expected_root_fingerprint: fp }));
  assert.equal(singleResp.status, 200, `单条归档必须 200（实得 ${singleResp.status}: ${JSON.stringify(singleResp.body).slice(0, 200)}）`);
  assert.deepEqual(singleResp.body?.archived, [single], "单条响应须回报该 id（证明 query 没被当成 id）");

  // ③ 磁盘：全部落入 archive/<YYYY-MM>/，且 done/ 里已不再有它们。
  const files = archiveFiles(h.root);
  const month = new Date().toISOString().slice(0, 7);
  for (const id of [...batch, single]) {
    assert.ok(files.includes(`${month}/${id}.md`), `${id} 必须落入 requests/archive/${month}/（实得 ${JSON.stringify(files)}）`);
    assert.ok(!doneFiles(h.root).includes(`${id}.md`), `${id} 不得再留在 done/`);
  }
  // ④ 审计链：每条恰好一条 request.archived，且带 from=done 与归档目标路径。
  const archived = archivedOf(h.root);
  assert.equal(archived.length, 4, "四张纸条各一条 request.archived（不重复、不遗漏）");
  for (const id of [...batch, single]) {
    const mine = archived.filter((e: any) => String(e.id ?? e.details?.request_id ?? "").includes(id));
    assert.equal(mine.length, 1, `${id} 必须有且仅有一条 request.archived`);
    const details = mine[0].details ?? {};
    assert.equal(details.from, "done", "归档事件必须记录 from=done");
    assert.equal(details.archived_to, `requests/archive/${month}/${id}.md`, "归档事件必须记录目标相对路径");
  }

  // ⑤ 幂等：同一批再归档一次 ⇒ 200 且 skipped=already_archived，**不再追加**事件。
  const again = await h.http.request("POST", ROUTE, ownerHeaders(cookie), JSON.stringify({ workspace: h.ws, ids: batch, expected_root_fingerprint: fp }));
  assert.equal(again.status, 200, "重复归档仍 200（幂等，不是错误）");
  assert.deepEqual(again.body?.archived, [], "重复归档不得再归档任何一条");
  for (const item of again.body?.skipped ?? []) assert.equal(item.reason, "already_archived", `重复归档原因须为 already_archived（实得 ${JSON.stringify(item)}）`);
  assert.equal(archivedOf(h.root).length, 4, "幂等：request.archived 事件数不得增长");
});

test("g-667 插件侧 HTTP（真实分发）：只作用 done/ —— todo 与 doing 纸条一律拒绝归档", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const gw = getRequestGateway()!;
  const fp = gw.snapshot(h.ws).rootFingerprint;

  // todo：刚写入、未领用。
  const todoOne = gw.write(h.ws, { goal: "g-667", action: "note", reason: "todo 不得归档", expected_root_fingerprint: fp }).request.id;
  // doing：已领用、未结单。
  const doingOne = gw.write(h.ws, { goal: "g-667", action: "note", reason: "doing 不得归档", expected_root_fingerprint: fp }).request.id;
  assert.equal(gw.consume("claim", h.ws, "sess-super", { id: doingOne }).ok, true);

  const resp = await h.http.request("POST", ROUTE, ownerHeaders(cookie), JSON.stringify({ workspace: h.ws, ids: [todoOne, doingOne], expected_root_fingerprint: fp }));
  assert.equal(resp.status, 200, "未完成纸条不构成 5xx：以 skipped 原因如实回报");
  assert.deepEqual(resp.body?.archived, [], "todo/doing 一条都不许归档");
  const reasons = (resp.body?.skipped ?? []).map((s: any) => s.reason);
  assert.ok(reasons.includes("not_completed"), `必须给出 not_completed（实得 ${JSON.stringify(reasons)}）`);

  assert.equal(archivedOf(h.root).length, 0, "未完成纸条零 request.archived");
  assert.ok(fs.existsSync(join(h.root, "requests", "todo", `${todoOne}.md`)), "todo 文件原位不动");
  assert.ok(fs.existsSync(join(h.root, "requests", "doing", `${doingOne}.md`)), "doing 文件原位不动");
});

test("g-667 插件侧 HTTP（真实分发）：路径形态裁决 —— 更深子路径 404、非法百分号 400、非 POST 405", async (t) => {
  const h = await makeRealHost({ http: true, projectYaml: "supervisor:\n  session: sess-super\n  care: \"true\"\n" });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const ws = encodeURIComponent(h.ws);

  // 更深子路径 ⇒ 404（绝不让未知子路径穿透到别处或落到 gateway.write/snapshot）。
  for (const deeper of [`${ROUTE}/a/b`, `${ROUTE}/`]) {
    const r = await h.http.request("POST", `${deeper}?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({ ids: ["x"], expected_root_fingerprint: "deadbeefdeadbeef" }));
    assert.equal(r.status, 404, `${deeper} 必须 404（实得 ${r.status}: ${JSON.stringify(r.body).slice(0, 120)}）`);
  }
  // 非法百分号序列 ⇒ 400 E_INPUT（不是 500）。
  for (const bad of ["%E0%A4%A", "%ZZ"]) {
    const r = await h.http.request("POST", `${ROUTE}/${bad}?workspace=${ws}`, ownerHeaders(cookie), JSON.stringify({ expected_root_fingerprint: "deadbeefdeadbeef" }));
    assert.equal(r.status, 400, `${bad} 必须 400 而非 500（实得 ${r.status}: ${JSON.stringify(r.body).slice(0, 120)}）`);
    assert.equal(r.body?.code, "E_INPUT", "非法编码必须报 E_INPUT");
  }
  // 非 POST ⇒ 405。
  for (const method of ["GET", "PUT", "DELETE"]) {
    const r = await h.http.request(method, `${ROUTE}?workspace=${ws}`, { cookie, "sec-fetch-site": "same-origin" });
    assert.equal(r.status, 405, `${method} 必须 405（实得 ${r.status}）`);
  }
});

test("g-667 路由表形态：REQUESTS_ROUTE 保持 exact，归档单独为 prefix（不许倒过来）", async () => {
  const plugin: any = await import("../../dist/index.js");
  // 反向保护：若把 REQUESTS_ROUTE 改成 prefix，`/requests/<任意子路径>` 会落进 gateway.write/snapshot。
  const table = plugin.buildRouteTable([
    { path: plugin.REQUESTS_ROUTE, handler() {} },
    { kind: "prefix", path: plugin.REQUESTS_ARCHIVE_ROUTE, handler() {} },
  ]);
  assert.ok(table.exact.has(plugin.REQUESTS_ROUTE), "REQUESTS_ROUTE 必须仍在 exact 表");
  assert.ok(!table.prefixes.has(plugin.REQUESTS_ROUTE), "REQUESTS_ROUTE 绝不能被登记为 prefix");
  assert.ok(table.prefixes.has(plugin.REQUESTS_ARCHIVE_ROUTE), "归档路由必须是 prefix");

  // 路径裁决纯函数：id 只来自路径段，query 不参与。
  const R = plugin.resolveArchiveRequestPath;
  assert.deepEqual(R(plugin.REQUESTS_ARCHIVE_ROUTE), { status: 200, mode: "batch" });
  assert.deepEqual(R(`${plugin.REQUESTS_ARCHIVE_ROUTE}?workspace=/tmp/x`), { status: 200, mode: "batch" });
  assert.deepEqual(R(`${plugin.REQUESTS_ARCHIVE_ROUTE}/abc?workspace=/tmp/x`), { status: 200, mode: "single", id: "abc" });
  assert.deepEqual(R(`${plugin.REQUESTS_ARCHIVE_ROUTE}/a%20b`), { status: 200, mode: "single", id: "a b" });
  assert.equal(R(`${plugin.REQUESTS_ARCHIVE_ROUTE}/a/b`).status, 404);
  assert.equal(R(`${plugin.REQUESTS_ARCHIVE_ROUTE}/`).status, 404);
  assert.equal(R(`${plugin.REQUESTS_ARCHIVE_ROUTE}/%E0%A4%A`).status, 400);
  assert.equal(R("/api/dsh-graph/requests/nope").status, 404);
});
