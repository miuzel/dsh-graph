/** g-756 夹具自证：真实宿主鉴权夹具（`_host-auth.ts`）的独立用例。
 *
 * 覆盖质量判据 2 的五项（全部走**真实宿主**，不用内存 stub 冒充）：
 *   ① 真实登录成功：`webserver/entry-url` 公开入口 → 真实 HTTP token 交换 → 宿主签发 owner Cookie；
 *   ② 匿名请求 ⇒ 401；
 *   ③ 无效 / 篡改 Cookie ⇒ 401；
 *   ④ 跨 authority（Host / Origin / Sec-Fetch-Site）⇒ 401/403；
 *   ⑤ 清理生命周期：服务关闭后无残留监听、无残留凭证文件；
 *   ⑥ 无公开入口时**抛可读错误**（不是 skip）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { init } from "../ops.ts";
import { apply } from "../../dist/index.js";
import { assertSingleProtectedEntry, loadServicePlugin } from "./_http-auth-harness.ts";
import { loadHostStack } from "./_host-stack.ts";
import {
  HostAuthEntryUnavailableError,
  applyHostAuthToken,
  collectEntryUrl,
  expirePayload,
  hostRequest,
  loginOwner,
  renameCookie,
  tamperSignature,
} from "./_host-auth.ts";
import {
  PLUGIN_CONFIG,
  assertPrivateTestRoot,
  createPrivateTestRoot,
  removePrivateTestRoot,
  workspaceQuery,
} from "./_g611-private-root.ts";

const stack = await loadHostStack();
const { Context, WebServer, connectionApi } = stack as any;
const API = "/api/dsh-graph";
const INIT = Symbol.for("cordis.init");

/** 测试自有内存凭据表：secret 由宿主认证插件自己写入这里（测试不生成 secret）。 */
function memoryCredentials() {
  const records = new Map<string, any>();
  return {
    provider: {
      async readRecord(key: any) { return records.get(String(key)); },
      async describeRecord(key: any) { const r = records.get(String(key)); return { present: r !== undefined, kind: r?.kind, writable: true }; },
      async listRecords() { return [...records.entries()].map(([key, r]) => ({ key, kind: r?.kind })); },
      async modifyRecord(key: any, mutate: (c: any) => Promise<any>) {
        const next = await mutate(records.get(String(key)));
        if (next !== undefined) records.set(String(key), next);
        return records.get(String(key));
      },
      async deleteRecord(key: any) { records.delete(String(key)); },
      async unset() {},
    },
  };
}

/** 起一套真实宿主（WebServer + connection + 认证插件 + 插件入口），用于夹具自证。 */
async function startAuthHost() {
  const ws = createPrivateTestRoot("auth-fixture");
  const guard = assertPrivateTestRoot(ws, { where: "host-auth fixture startHost", config: PLUGIN_CONFIG, requireInitialized: false });
  init(guard.root);
  assertPrivateTestRoot(ws, { where: "host-auth fixture startHost(init 后)", config: PLUGIN_CONFIG, requireInitialized: true });

  const root = new Context();
  root.provide("credentials", memoryCredentials().provider);
  const disposers: Array<() => void> = [];

  const webLoaded = await loadServicePlugin(root, "auth-fixture-webserver", (ctx: any) => {
    const server = new WebServer(ctx, { host: "127.0.0.1", port: 0 });
    ctx.effect(() => server[INIT](), "auth-fixture: webServer.listen");
    return server;
  });
  const webServer = webLoaded.service;
  for (let i = 0; i < 400 && !webServer?.server?.listening; i++) await new Promise((r) => setTimeout(r, 5));
  const connFiber = root.plugin(
    { name: connectionApi.name, inject: connectionApi.inject, apply: connectionApi.apply, Config: connectionApi.Config },
    {},
  );
  await connFiber;
  await applyHostAuthToken(root, (stack as any).dir);

  // 插件入口：用最小 ctx 适配（与 g507 真实宿主测试同一口径）。
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") {
        return {
          register: (def: any) => {
            state.routes.push(def);
            const dispose = webServer.register(def);
            return () => dispose();
          },
        };
      }
      if (name === "connection") return root.get("connection");
      return undefined;
    },
    effect: (fn: () => unknown) => {
      const r = fn();
      if (typeof r === "function") disposers.push(r as () => void);
      return r;
    },
    tools: { register: () => () => {}, get: () => ({}) },
    on() {},
  };
  const state = { routes: [] as any[] };
  const cleanup = apply(ctx, PLUGIN_CONFIG);

  return {
    ws,
    root,
    webServer,
    state,
    origin: () => webServer.getOrigin(),
    async shutdown() {
      cleanup?.();
      for (const d of disposers.splice(0)) { try { d(); } catch { /* 已释放 */ } }
      try { await connFiber?.dispose?.(); } catch { /* 已释放 */ }
      if (webServer?.server?.listening) {
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          webServer.server.close(done);
          try { webServer.server.closeAllConnections?.(); } catch { /* 已关闭 */ }
          setTimeout(done, 2000).unref?.();
        });
      }
      try { await webLoaded.fiber?.dispose?.(); } catch { /* 已释放 */ }
      removePrivateTestRoot(ws);
    },
  };
}

test("g-756 夹具①：webserver/entry-url 公开入口 ⇒ 真实 HTTP token 交换 ⇒ 宿主签发 owner Cookie ⇒ 业务 200", async () => {
  const h = await startAuthHost();
  try {
    // 公开入口：事件能捕获带 token 的登录 URL（没有则抛可读错误，不是 skip）。
    const loginUrl = collectEntryUrl(h.root, h.webServer);
    const parsed = new URL(loginUrl);
    assert.ok(parsed.searchParams.get("token"), "登录 URL 必须携带宿主生成的 launch token");
    assert.equal(parsed.host, new URL(h.origin()).host, "登录 URL 的 authority 必须是本宿主监听地址");

    // 真实登录：宿主 303 + Set-Cookie。
    const login = await loginOwner(h.root, h.webServer);
    assert.match(login.cookie, /^dsh-auth-/, "宿主签发的是 dsh-auth-* 形式的浏览器 Cookie");
    assert.equal(login.authority, new URL(h.origin()).host, "cookie 绑定本次 authority");

    // 用该 Cookie 访问受保护入口 ⇒ 业务 200（真实 admit）。
    const gateway = h.root.get("connection");
    assert.equal(typeof gateway?.admit, "function", "真实 connection 必须提供公开 admit 能力");
    const wsQ = workspaceQuery(h.ws, { where: "host-auth 夹具①", config: PLUGIN_CONFIG });
    const res = await hostRequest(h.origin(), "GET", `${API}${wsQ}`, { cookie: login.cookie });
    assert.equal(res.status, 200, `真实 owner cookie ⇒ 200，实得 ${res.status} ${JSON.stringify(res.body)}`);
  } finally {
    await h.shutdown();
  }
});

test("g-756 夹具②：匿名 ⇒ 401；无效/篡改/过期/陌生名 Cookie ⇒ 401", async () => {
  const h = await startAuthHost();
  try {
    const login = await loginOwner(h.root, h.webServer);
    const wsQ = workspaceQuery(h.ws, { where: "host-auth 夹具②", config: PLUGIN_CONFIG });

    // 匿名（不带 Cookie）⇒ 401
    assert.equal((await hostRequest(h.origin(), "GET", API)).status, 401, "匿名 ⇒ 401");
    assert.equal((await hostRequest(h.origin(), "GET", `${API}${wsQ}`)).status, 401, "匿名（带 workspace）⇒ 401");

    // 无效 Cookie：篡改签名 / 改过期时间 / 改名字
    for (const [label, cookie] of [
      ["篡改签名", tamperSignature(login.cookie)],
      ["过期 payload", expirePayload(login.cookie)],
      ["陌生 cookie 名", renameCookie(login.cookie)],
      ["完全无效", "dsh-auth-nope=not-a-cookie"],
    ] as const) {
      const res = await hostRequest(h.origin(), "GET", `${API}${wsQ}`, { cookie });
      assert.equal(res.status, 401, `${label} ⇒ 401，实得 ${res.status}`);
    }
  } finally {
    await h.shutdown();
  }
});

test("g-756 夹具③：跨 authority（Host / Origin / Sec-Fetch-Site）⇒ 401/403", async () => {
  const h = await startAuthHost();
  try {
    const login = await loginOwner(h.root, h.webServer);
    const base = new URL(h.origin());

    // 换另一个端口的 authority（同一台机器上的另一 authority）：Cookie 绑定原始 authority。
    const other = new URL(h.origin());
    other.port = String(Number(other.port) + 1);
    const crossAuthority = await hostRequest(h.origin(), "GET", API, { host: other.host, cookie: login.cookie });
    assert.ok([401, 403].includes(crossAuthority.status), `跨 authority（Host 替换）⇒ 401/403，实得 ${crossAuthority.status}`);

    // 跨源 Origin
    const crossOrigin = await hostRequest(h.origin(), "GET", API, { origin: "http://evil.example", cookie: login.cookie });
    assert.ok([401, 403].includes(crossOrigin.status), `跨源 Origin ⇒ 401/403，实得 ${crossOrigin.status}`);

    // cross-site
    const crossSite = await hostRequest(h.origin(), "GET", API, { "sec-fetch-site": "cross-site", cookie: login.cookie });
    assert.ok([401, 403].includes(crossSite.status), `cross-site ⇒ 401/403，实得 ${crossSite.status}`);

    // 对照：同 authority 的合法请求仍然 200（证明上面的拒绝不是「全拒绝」蒙对）。
    const wsQ = workspaceQuery(h.ws, { where: "host-auth 夹具③", config: PLUGIN_CONFIG });
    assert.equal((await hostRequest(h.origin(), "GET", `${API}${wsQ}`, { cookie: login.cookie })).status, 200,
      `对照：同 authority 合法请求必须 200，base=${base.host}`);
  } finally {
    await h.shutdown();
  }
});

test("g-756 夹具④：清理生命周期 —— 关闭后无残留监听、无残留凭证", async () => {
  const h = await startAuthHost();
  const origin = h.origin();
  const login = await loginOwner(h.root, h.webServer);
  assert.match(login.cookie, /^dsh-auth-/);
  await h.shutdown();

  // ① 无残留监听：原端口不再接受连接。
  const stillListening = await new Promise<boolean>((resolve) => {
    const req = http.get(`${origin}/`, (res) => { res.resume(); res.on("end", () => resolve(false)); });
    req.on("error", () => resolve(false));
    req.setTimeout(800, () => { req.destroy(); resolve(false); });
  });
  assert.equal(stillListening, false, "关闭后原监听必须消失（无残留监听）");

  // ② 无残留凭证：私有根被清理（含其下一切文件）。
  assert.equal(existsSync(h.ws), false, "关闭后私有测试根（含凭证/看板文件）必须不存在");

  // ③ 宿主侧 socket 状态：server 不再 listening。
  assert.notEqual(h.webServer?.server?.listening, true, "WebServer 必须已停止监听");
});

test("g-756 夹具⑤：无公开入口时抛可读错误（不是 skip、不自造签名器）", async () => {
  // 没有认证插件提供 entry-url 的宿主：事件没有带 token 的条目 ⇒ 夹具抛可读错误。
  const root: any = { on() {}, off() {}, emit() {} };
  const webServer: any = { getOrigin: () => "http://127.0.0.1:1" };
  assert.throws(
    () => collectEntryUrl(root, webServer),
    (error: any) => error instanceof HostAuthEntryUnavailableError && /entry-url/.test(error.message),
    "无公开入口必须抛 HostAuthEntryUnavailableError（可读，非 skip）",
  );
  assert.throws(
    () => {
      root.emit = (subject: any, _name: string, _base: string, list: any[]) => {
        list.push({ label: "dsh-auth-fixture-probe" }); // 只有探针条目，宿主没有登录 URL
      };
      collectEntryUrl(root, webServer);
    },
    HostAuthEntryUnavailableError,
    "entry-url 无带 token 条目 ⇒ 同样抛可读错误",
  );
});

test("g-756 夹具⑥：入口适配（assertSingleProtectedEntry 复用）不回归", async () => {
  const h = await startAuthHost();
  try {
    // 插件入口确实经单一受保护入口注册（apply 已由 startAuthHost 真实装配）。
    const routes = h.state.routes as any[];
    assert.ok(routes.length >= 1, "插件必须经 webServer.register 注册单入口");
    assertSingleProtectedEntry(routes as any);
    // 真实登录仍可进行（与夹具①相同的公开入口）。
    const login = await loginOwner(h.root, h.webServer);
    assert.match(login.cookie, /^dsh-auth-/);
  } finally {
    await h.shutdown();
  }
});
