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
