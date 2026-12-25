/** g-756 真实宿主鉴权夹具：经**宿主公开入口** `webserver/entry-url` 完成真实登录，取得宿主签发的 owner Cookie。
 *
 * 为什么需要它（g-747 / g-755 之后）：
 *   · `0.2.2-rc.5` 的 `connection` 句柄自带 `authenticatedUrl()` / `authorizeIndex()`，测试可让宿主
 *     直接签发 owner cookie；
 *   · `0.3.0-rc.4` 与 `0.4.0-alpha.1` 把认证拆到独立插件 `@deepseek-ai/dsh-host-authentication-token`，
 *     `BrowserAuth` **不导出**、只由插件闭包持有，公开面只剩 `authenticate`；
 *     ⇒ 旧 `ownerAuthSurface()` 在这两个 profile 上 fail-closed（`HostProfileError`）。
 *
 * 新版宿主的**公开登录入口**（两个 profile 同形，不读任何私有字段、不自造签名器）：
 *   1. 在同一个 root ctx 上真实 `apply` 认证插件（公开 `apply/inject/Config`），它会挂到真实
 *      `webServer` 上，并注册 `webserver/entry-url` 监听器：同步 push
 *      `{ label, url: 带进程 launch token 的登录 URL, open: true }`（见 `dsh-host-authentication-token` README）；
 *   2. WebApp 在就绪后 `emit(webServer, 'webserver/entry-url', baseUrl, entries)`；测试用**同一个**
 *      Cordis 信号亲自 emit 一次，即拿到宿主签发的登录 URL（token 由宿主生成，测试不生成、不拼接）；
 *   3. 对该 URL 发**真实 HTTP GET** ⇒ 宿主回 `303` + `Set-Cookie: <owner cookie>`（仍是宿主自己的
 *      token 交换与签名实现）；
 *   4. 用该 Cookie 访问受保护入口 ⇒ 真实 admit。
 *
 * 负向（匿名 / 无效 / 跨 authority）同样只走真实宿主：匿名请求不带 Cookie；无效 Cookie 由**真实 cookie
 * 串改写法**（改签名 / 改 payload 过期时间）构造；跨 authority 用危险请求头（`host` / `origin` /
 * `sec-fetch-site`）触发宿主的真实 source 校验。这里**不**用任何内存 stub 冒充宿主行为。
 *
 * 无公开入口时（例如某 profile 不挂认证插件 / 不产出 entry-url）本夹具**抛可读错误**：
 * `HostAuthEntryUnavailableError`，由调用方判红——绝不 skip、绝不回落旧栈、绝不伪造 Cookie。
 */
import http from "node:http";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

/** 宿主的认证插件包名（公开的 `apply/inject/Config` 入口）。 */
export const HOST_AUTH_TOKEN_PACKAGE = "dsh-host-authentication-token";

/** 没有可用的公开登录入口时抛出（可读、非 skip、非自造签名器）。 */
export class HostAuthEntryUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostAuthEntryUnavailableError";
  }
}

/** 真实 HTTP 响应（体已读出，JSON 可解析时给出解析结果）。 */
export interface HostAuthResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: any;
}

/** 一次真实登录的产物：宿主签发的 Cookie 与登录 URL（只用于断言/诊断，不写入日志）。 */
export interface HostAuthLogin {
  cookie: string;
  loginUrl: string;
  authority: string;
  origin: string;
}

/** Cookie 头里取 `name=value`（只为构造「篡改 / 过期」负向样本，不参与验签）。 */
export function cookiePair(cookieHeader: string): { name: string; value: string } {
  const first = cookieHeader.split(";")[0];
  const at = first.indexOf("=");
  return { name: first.slice(0, at).trim(), value: first.slice(at + 1).trim() };
}

/** 负向夹具：把合法 cookie 的签名改成另一段等长随机串（真实宿主必须拒绝）。 */
export function tamperSignature(cookieHeader: string): string {
  const { name, value } = cookiePair(cookieHeader);
  const parts = value.split(".");
  parts[parts.length - 1] = randomBytes(32).toString("base64url");
  return `${name}=${parts.join(".")}`;
}

/** 负向夹具：把 payload 的过期时间改成过去（签名未改 ⇒ 真实宿主必须判为无效）。 */
export function expirePayload(cookieHeader: string): string {
  const { name, value } = cookiePair(cookieHeader);
  const [version, body, sig] = value.split(".");
  let payload: any;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return cookieHeader;
  }
  payload.expiresAt = Date.now() - 60_000;
  const forged = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${name}=${version}.${forged}.${sig}`;
}

/** 陌生 cookie 名：改名后的宿主 cookie（真实宿主必须拒绝）。 */
export function renameCookie(cookieHeader: string): string {
  return cookieHeader.replace(/^(dsh-auth-[^=]+)=/, "$1=x");
}

/**
 * 在 root ctx 上真实 `apply` 宿主认证插件（公开 `apply/inject/Config`）。
 * 认证插件由宿主包自己的实现创建与持有签名密钥（写入 credentials）；本函数只做「按插件方式装载」。
 *
 * @throws {HostAuthEntryUnavailableError} 包缺失 / 未导出公开 `apply`
 */
export async function applyHostAuthToken(root: any, stackDir: string): Promise<{ applied: boolean }> {
  let tokenPkg: any;
  try {
    tokenPkg = await import(new URL(`file://${join(stackDir, HOST_AUTH_TOKEN_PACKAGE, "lib", "index.js")}`).href);
  } catch (error: any) {
    throw new HostAuthEntryUnavailableError(
      `宿主认证插件 ${HOST_AUTH_TOKEN_PACKAGE} 不可加载（${stackDir}）：${error?.message ?? error} ⇒ 无公开登录入口`,
    );
  }
  if (typeof tokenPkg?.apply !== "function") {
    throw new HostAuthEntryUnavailableError(
      `宿主认证插件 ${HOST_AUTH_TOKEN_PACKAGE} 未导出公开 apply() ⇒ 无法按宿主插件方式登录`,
    );
  }
  root.plugin({ name: tokenPkg.name, inject: tokenPkg.inject, apply: tokenPkg.apply, Config: tokenPkg.Config }, {});
  // 给插件一次事件循环机会完成注册（与 WebApp 就绪后的同一时序）。
  for (let i = 0; i < 100; i++) await new Promise((r) => setTimeout(r, 5));
  return { applied: true };
}

/**
 * 从 `webserver/entry-url` 事件里取宿主的登录 URL（**只接受宿主自己 push 的条目**）。
 *
 * 事件签名：`ctx.emit(webServer, 'webserver/entry-url', baseUrl, entries)`（Cordis 以 webServer 为事件主体，
 * 与 `dsh-web-app` / `dsh-host-webserver` README 一致）。测试挂一个同步监听器收集 entries。
 *
 * @throws {HostAuthEntryUnavailableError} 事件没有产出带 token 的登录 URL（无公开入口）
 */
export function collectEntryUrl(root: any, webServer: any): string {
  const entries: Array<{ label?: string; url?: string; open?: boolean }> = [];
  const listener = (_baseUrl: string, list: any[]) => {
    if (!Array.isArray(list)) return;
    list.push({ label: "dsh-auth-fixture-probe", url: "", open: false }); // 探针：证明监听器真的被调用
  };
  root.on("webserver/entry-url", listener);
  try {
    root.emit(webServer, "webserver/entry-url", webServer.getOrigin(), entries);
  } finally {
    // 移除探针监听（只清自己挂的那一个，不触碰宿主已注册的监听器）。
    try {
      root.off?.("webserver/entry-url", listener);
    } catch {
      /* 监听器随 ctx 释放 */
    }
  }
  const probed = entries.some((e) => e.label === "dsh-auth-fixture-probe");
  if (!probed) {
    throw new HostAuthEntryUnavailableError(
      "webserver/entry-url 事件未被测试 harness 观察到（Cordis 事件主体可能已改变）⇒ 无公开登录入口",
    );
  }
  const mine = entries.filter((e) => e.label !== "dsh-auth-fixture-probe");
  const signIn = mine.find((e) => typeof e.url === "string" && new URL(e.url).searchParams.has("token"));
  if (!signIn?.url) {
    throw new HostAuthEntryUnavailableError(
      `webserver/entry-url 未产出带 launch token 的登录 URL（entries=${JSON.stringify(mine)}）⇒ 无公开登录入口`,
    );
  }
  return signIn.url;
}

/** 真实 HTTP 请求（走真实 socket，带真实 Host 头；可选附加 Cookie 等头）。 */
export function hostRequest(
  origin: string,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<HostAuthResponse> {
  return new Promise((resolve) => {
    const url = new URL(origin);
    const payload = body === undefined ? undefined : Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
    const req = http.request(
      {
        host: url.hostname,
        port: Number(url.port),
        path,
        method,
        headers: {
          host: url.host,
          ...(payload ? { "content-type": "application/json", "content-length": String(payload.length) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: any = text;
          try {
            parsed = text.length ? JSON.parse(text) : null;
          } catch {
            /* 保持原文 */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed });
        });
      },
    );
    req.on("error", (e) => resolve({ status: 0, headers: {}, body: String(e) }));
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * 真实登录：`entry-url` 拿到宿主登录 URL → 真实 HTTP GET → 宿主 303 + Set-Cookie → 返回 Cookie。
 * 不改写、不拼接、不伪造 Cookie（那部分只在负向样本里对**已签发**的 Cookie 做篡改，用于证明宿主拒绝）。
 *
 * @throws {HostAuthEntryUnavailableError} 无登录 URL / 宿主未签发 cookie（明确报错，不是 skip）
 */
export async function loginOwner(
  root: any,
  webServer: any,
): Promise<HostAuthLogin> {
  const loginUrl = collectEntryUrl(root, webServer);
  const origin = webServer.getOrigin();
  const u = new URL(loginUrl);
  const res = await hostRequest(u.origin, "GET", u.pathname + u.search, { host: u.host });
  const setCookie = res.headers["set-cookie"];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (![302, 303].includes(res.status) || !raw) {
    throw new HostAuthEntryUnavailableError(
      `真实 token 登录未取得宿主签发的 cookie（status=${res.status}, set-cookie=${raw ? "present" : "absent"}）`,
    );
  }
  return {
    cookie: raw.split(";")[0],
    loginUrl,
    authority: new URL(origin).host,
    origin,
  };
}

/** 磁盘残留检查：确认某目录不存在（用于「关闭后无残留监听与凭证」类断言）。 */
export function hasResidualDir(dir: string): boolean {
  return existsSync(dir);
}
