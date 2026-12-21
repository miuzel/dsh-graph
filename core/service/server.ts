/**
 * g-623：独立本地服务**传输层**（同一进程同时提供 Web 静态入口 / Web API / MCP endpoint）。
 *
 * 判据 1 / 5 的落地：
 * - 三个入口共用**一个** HTTP 服务器、一个端口、一个 application 层（`queries.ts` 白名单）：
 *   `GET /` `/app.js` `/app.css`（静态）、`/api/*`（Web API）、`POST /mcp`（MCP）。
 * - **CLI adapter 不承担 UI**：本模块只在独立服务进程里被 `serve.ts` 启动，`core/cli/*` 不 import 它。
 * - Web 会话与 MCP token **分离**：
 *     · Web API 只认 HttpOnly 会话 Cookie（由 `POST /api/session` 用 token 换取）；
 *     · MCP 只认 `Authorization: Bearer <token>`；
 *     · **MCP token 不能调用人工审批路由**：本服务根本没有审批/写路由，且 `/api/*` 一律
 *       拒绝 Bearer（即使带了正确 MCP token 也不升格为 Web 会话或审批权）。
 * - CORS：**从不**下发 `Access-Control-Allow-Origin`（同 origin 页面无需 CORS）；带 Origin 但
 *   非同一 allowlist 的请求在边界层即被拒绝（见 `policy.checkRequestBoundary`）。
 * - 一切副作用在**请求处理之前**被排除：边界校验 → 认证 → 业务；未认证/越界请求不触碰 store。
 */
import { createHash, randomBytes } from "node:crypto";
import { join, basename } from "node:path";
import { webGraphRoute } from "./web-routes.ts";
import { GraphError, GraphConflictError, readAttachment, isModuleEnabledForRoot } from "../ops.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ALLOWED_BIND_HOST, checkRequestBoundary, headerValue, isAllowedOrigin, validateBindHost } from "./policy.ts";
import { consumeBrowserToken, registerBrowserEndpoint, browserWorkspaceId } from './bootstrap.ts';
import { CredentialStore, WebSessionStore } from "./credentials.ts";
import {
  READ_ONLY_COMMANDS,
  ServiceError,
  toClientView,
  executeReadOnlyCommand,
  queryBoard,
  queryGoal,
  queryGoalCriteria,
  queryGoalCards,
  queryGoalResults,
  querySettings,
  listGoals,
  listVersions,
  listSafeAttachments,
  readSafeAttachment,
  queryEvents,
  type ServiceContext,
} from "./queries.ts";
import { handleMcpRequest, hasTokenLikeParam, listToolDescriptors, parseBearer } from "./mcp.ts";
import { MCP_WRITE_ACTOR } from "./write-commands.ts";
import { STATIC_ROUTES, standaloneAsset, standaloneCsp } from "./web-app.ts";
import { assertSeparatedRoots } from "./config.ts";
import {
  ReceiverRegistry,
  assertArchiveAdmissible,
  assertRevokeAdmissible,
  assertWriteAdmissible,
  noteConsumeDenied,
  openServiceRequestChannel,
  receiverAvailability,
  sessionKeyFor,
  toServiceError,
  type RequestChannel,
} from "./requests.ts";
import { HTTP_MCP_CONSUMER, REQUEST_TOOL_NAMES, isRequestToolRegistered } from "./request-tools.ts";
import { RequestError } from "../requests.ts";
import { adoptChannelAuthority, archiveBoardNotes, releaseChannelAuthority, revokeBoardNotes } from "../board-notes.ts";

/** Web 会话 Cookie 名（HttpOnly + SameSite=Strict；本地 HTTP 下不设 Secure，避免 http:// 被拒收）。 */
export const WEB_SESSION_COOKIE = "dsh_graph_web";
/** 请求体上限（只读服务：小 JSON；附件读走 GET）。 */
export const MAX_REQUEST_BYTES = 64 * 1024;

export interface ServiceOptions {
  /** graphRoot（只读看板）。必须已由调用方校验与 executionWorkspace 分离。 */
  graphRoot: string;
  executionWorkspace: string;
  /** 服务私有状态目录（凭据 + 运行配置；0700）。 */
  stateDir: string;
  /** 监听端口（0 = 由系统分配空闲高位端口）。 */
  port?: number;
  /** 绑定地址（只接受 127.0.0.1）。 */
  host?: string;
  /**
   * g-632 A：MCP 写模式（默认关闭）。**只能**由服务端启动入口（`serve --allow-write` / 运行配置）传入，
   * 不存在任何「请求参数 / Header / session」能把它翻成 true 的通道。
   */
  allowWrite?: boolean;
  /** 注入的随机源（测试）。 */
  secretFactory?: (bytes: number) => string;
  /** 审计日志接收器（**只**允许脱敏后的事件文本；默认丢弃）。 */
  audit?: (line: string) => void;
  /**
   * g-660：是否接入**进程级纸条权威**（`RequestAuthority` + `ReceiverRegistry`）。
   *
   * 默认 `true`：`serve` 进程是共享权威形态（设计 §5.2 形态 ①）。置 `false` 仅用于
   * 「无共享权威」的负向对照（例如模拟纯 stdio 形态），此时读写入口一律 fail-closed。
   */
  requestAuthority?: boolean;
  /** g-660：`channel: "hook"` 租约（默认 120s；仅测试/运维需要时可覆盖）。 */
  hookLeaseMs?: number;
  /** g-660：`channel: "http-mcp"` 长空闲租约（默认 30 分钟，可配置）。 */
  httpMcpLeaseMs?: number;
  /** g-660：`done/` 凭证保留期（透传 `RequestAuthority`，下限 1 小时）。 */
  doneTtlMs?: number;
}

export interface RunningService {
  server: Server;
  /** 实际监听端口（来自 `server.address()`）。 */
  port: number;
  /** 实际绑定地址（恒为 127.0.0.1）。 */
  host: string;
  origin: string;
  /** 凭据指纹（可安全展示）。 */
  tokenFingerprint: string;
  /** 轮换：旧 token/旧会话立即失效。 */
  rotateToken(): { fingerprint: string; generation: number };
  /** 撤销：删除凭据文件并使一切校验失败。 */
  revokeToken(): void;
  /** 停止监听（幂等）。 */
  close(): Promise<void>;
  credentials: CredentialStore;
  sessions: WebSessionStore;
  /** g-632 A：本次进程实际生效的写模式（只读自省，与启动配置一致）。 */
  writeMode: { enabled: boolean; actor: string };
  /** g-660：进程级纸条通道（只读自省；`shared` 才具备纸条能力）。 */
  requestChannel: RequestChannel;
  /** 只读自省（测试/诊断）：请求计数与拒绝原因分布。 */
  stats(): { total: number; rejected: Record<string, number> };
}

/** 绑定地址校验的**唯一入口**：任何非法主机在创建服务器之前即被拒绝（不留监听）。 */
export function resolveBindHost(host: string | null | undefined): string {
  const verdict = validateBindHost(host ?? ALLOWED_BIND_HOST);
  if (!verdict.ok) {
    const err: any = new Error(verdict.message);
    err.code = `E_BIND_${verdict.reason.toUpperCase().replace(/-/g, "_")}`;
    err.reason = verdict.reason;
    throw err;
  }
  return verdict.host;
}

function jsonResponse(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(text);
}

/**
 * 解码路径段里的纸条 id（g-667 返工非阻塞项 2）。
 *
 * 非法百分号序列（如 `%E0%A4%A`）会让 `decodeURIComponent` 抛 `URIError`；未捕获时会被
 * 外层兜底成 **500**，把「调用方输入非法」误报成「服务端故障」。此处一律收敛为
 * `E_INPUT`（HTTP 400），并要求解码结果非空（空 id 交给各调用点的既有校验处理）。
 * @returns 解码后的 id；非法编码返回 `{ error }`（调用方据此直接回 400，零业务触达）。
 */
function decodeIdSegment(raw: string): { id: string } | { error: string } {
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return { error: "invalid_percent_encoding" };
  }
  if (!id) return { error: "empty_id" };
  return { id };
}

function errorResponse(res: ServerResponse, err: unknown): void {  if (err instanceof ServiceError) {
    // g-660：`reason` 是稳定机器码（客户端据此分流）；缺省时**不输出该键**，
    // 既有错误响应体逐字节不变。
    jsonResponse(res, err.status, {
      ok: false,
      code: err.code,
      ...(err.reason === undefined ? {} : { reason: err.reason }),
      message: err.message,
    });
    return;
  }
  jsonResponse(res, 500, { ok: false, code: "E_STORAGE", message: "内部错误" });
}

function readBodyCapped(req: IncomingMessage, cap = MAX_REQUEST_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk: Buffer) => {
      if (done) {
        // 超限后继续消费但不缓存：让客户端能把 413 响应读完（否则对端会看到连接被提前关闭）。
        return;
      }
      size += chunk.length;
      if (size > cap) {
        done = true;
        reject(new ServiceError("E_INPUT" as any, "请求体过大", 413));
        return;
      }
      chunks.push(chunk);
    });
    // 超限后不缓存任何字节，但保持读取（drain）到 end。

    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (e) => {
      if (done) return;
      done = true;
      reject(e);
    });
  });
}

/** 从 Cookie 头取出会话 bearer（只认本服务 cookie 名）。 */
export function readSessionCookie(cookieHeader: string | null | undefined): string | null {
  const raw = String(cookieHeader ?? "");
  if (raw === "") return null;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (name !== WEB_SESSION_COOKIE) continue;
    const value = part.slice(idx + 1).trim();
    return value === "" ? null : value;
  }
  return null;
}

/**
 * g-660：构造纸条通道，**只有「看板未初始化」降级**，其余错误继续 fail-closed 上抛。
 *
 * 为什么这样分流：`E_NOT_INITIALIZED` 是 g-623 既有的**可恢复**状态（服务照常监听、查询逐次报错），
 * 而「root 未分离 / 未初始化以外的 I/O 失败」属于启动配置错误，必须拒绝启动（不带着坏状态上线）。
 */
function openChannelOrUnavailable(opts: {
  graphRoot: string;
  executionWorkspace: string;
  kind: "serve" | "dsh-plugin";
  receivers: ReceiverRegistry;
  doneTtlMs?: number;
  onAuthority?: (authority: import("../requests.ts").RequestAuthority) => void;
}): RequestChannel {
  try {
    const channel = openServiceRequestChannel(opts);
    // g-667：把通道的**长生命周期**权威登记给看板投影（投影不自建权威，见 core/board-notes.ts）。
    if (channel.shape === "shared") opts.onAuthority?.(channel.authority);
    return channel;
  } catch (error) {
    if (error instanceof RequestError && error.code === "E_NOT_INITIALIZED") {
      return { shape: "unavailable", reason: "E_NOT_INITIALIZED", message: "看板未初始化（缺少 events.jsonl）：纸条通道不可用，请先 `goal-graph init` 后重启 serve。" };
    }
    throw error;
  }
}

/**
 * 启动独立本地服务。
 *
 * 启动序列（全部 fail-closed，任一失败 ⇒ 不监听）：
 *   ① 绑定地址必须是 127.0.0.1（拒绝 0.0.0.0 / :: / LAN / 主机名）；
 *   ② 凭据：初始化/读取 + 目录与文件权限自检（0700/0600）；
 *   ③ 监听（端口占用 ⇒ 明确报错，不抢占、不回退其他端口）；
 *   ④ 以**实际**监听端口构造 Host/Origin allowlist。
 */
export async function startService(opts: ServiceOptions): Promise<RunningService> {
  const host = resolveBindHost(opts.host ?? ALLOWED_BIND_HOST);
  const credentials = new CredentialStore({ stateDir: opts.stateDir, secretFactory: opts.secretFactory });
  const opened = credentials.open();
  // Independent local-human credential. The MCP credential can only create read-only sessions.
  const webCredentials = new CredentialStore({ stateDir: join(opts.stateDir, "web-login") });
  webCredentials.open();
  const humanSessions = new Set<string>();
  let browserInstance = '';
  let browserWorkspace = '';
  const sessions = new WebSessionStore({ secretFactory: opts.secretFactory });
  const ctx: ServiceContext = { graphRoot: opts.graphRoot, executionWorkspace: opts.executionWorkspace };
  // g-632 A：写模式取自**启动配置**（缺省=false）。此处之后没有任何代码路径会修改它。
  const writeMode = Object.freeze({ enabled: opts.allowWrite === true });
  const audit = opts.audit ?? (() => {});
  const stats = { total: 0, rejected: {} as Record<string, number> };
  const noteReject = (code: string) => {
    stats.rejected[code] = (stats.rejected[code] ?? 0) + 1;
    // 审计行只含稳定错误码与脱敏指纹，绝不含 token/会话原文。
    audit(`reject code=${code} token=${credentials.fingerprint()}`);
  };

  // ── g-660：进程级纸条权威（**启动期**接入，任一校验失败 ⇒ 不监听端口）───────────
  // ① `openServiceRequestChannel` 内部按序校验：绝对 graphRoot → assertSeparatedRoots →
  //    events.jsonl 存在性（未初始化 ⇒ E_NOT_INITIALIZED）→ 构造 RequestAuthority（写存活租约）；
  // ② `ReceiverRegistry` 是**内存**表：进程重启即空，「serve 重启立即失效」由此天然成立；
  // ③ 指纹一旦固化，本进程生命周期内不再变化（不做动态求值）。
  // ④ 未初始化看板（缺 events.jsonl）**不阻断服务启动**：g-623 既有契约要求服务照常监听、
  //    由各查询路由逐次返回 `E_NOT_INITIALIZED`（零目录/事件副作用）。纸条通道因此退化为
  //    `unavailable`（reason=`E_NOT_INITIALIZED`），所有纸条入口一律返回该码，**绝不**因此 init 看板。
  const requestReceivers = new ReceiverRegistry({ hookTtlMs: opts.hookLeaseMs, httpMcpTtlMs: opts.httpMcpLeaseMs });
  const requestChannelRef: { current: RequestChannel } = { current: { shape: "unavailable", reason: "startup_pending", message: "纸条通道尚未就绪。" } };
  // **listen 之前的同步零副作用校验**：root 未分离属于启动配置错误，必须在开监听前就拒绝
  // （否则会「先占用端口再报错」，且给异步窗口留出可被请求命中的空档）。
  if (opts.requestAuthority !== false) assertSeparatedRoots(opts.graphRoot, opts.executionWorkspace);

  /** 每次请求都取**实际**端口（listen(0) 时端口只有 listen 后才知道）。 */
  let boundPort = Number(opts.port) || 0;

  const server = createServer(async (req, res) => {
    stats.total += 1;
    // 迟到绑定：纸条权威在 listen 成功后才会就绪，因此每个请求现取当前形态。
    const requestChannel = requestChannelRef.current;
    const url = new URL(req.url ?? "/", `http://${ALLOWED_BIND_HOST}:${boundPort}`);

    // ── ① 传输边界（peer / Host / Origin）：任何业务解析之前 ─────────────────
    const boundary = checkRequestBoundary(
      { headers: req.headers as any, socket: { remoteAddress: req.socket.remoteAddress ?? null } },
      { port: boundPort },
    );
    if (!boundary.ok) {
      noteReject(boundary.code);
      jsonResponse(res, 403, { ok: false, code: boundary.code, message: boundary.message });
      return;
    }

    try {
      if (url.pathname === '/auth/bootstrap/status') {
        res.setHeader('cache-control', 'no-store');
        res.setHeader('referrer-policy', 'no-referrer');
        if (req.method !== 'GET' || url.searchParams.size !== 0 || !browserInstance || !browserWorkspace ||
            headerValue(req.headers as any, 'x-goal-graph-instance') !== browserInstance ||
            headerValue(req.headers as any, 'x-goal-graph-workspace') !== browserWorkspace) {
          jsonResponse(res, 401, { ok: false, code: 'E_FORBIDDEN' });
          return;
        }
        res.writeHead(204, { 'x-goal-graph-instance': browserInstance, 'x-goal-graph-workspace': browserWorkspace });
        res.end();
        return;
      }
      if (url.pathname === '/auth/bootstrap') {
        const token = url.searchParams.get('token') ?? '';
        res.setHeader('cache-control', 'no-store');
        res.setHeader('referrer-policy', 'no-referrer');
        if (req.method !== 'GET' || url.searchParams.size !== 1 ||
            !consumeBrowserToken(opts.stateDir, browserInstance, token)) {
          jsonResponse(res, 401, { ok: false, code: 'E_FORBIDDEN' });
          return;
        }
        const session = sessions.create(credentials.generation);
        humanSessions.add(session.secret);
        res.writeHead(302, {
          location: '/',
          'set-cookie': `${WEB_SESSION_COOKIE}=${session.secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`,
        });
        res.end();
        return;
      }

      // ── ②a g-660：hook 索取已验待办（Bearer 鉴权 + 必填 expected_root_fp）─────────
      // **必须挂在 `/mcp/` 命名空间下**（绝不在 `/api/*`）：复用 `/mcp` 同一 Bearer 认证边界，
      // MCP token 因而永远不会被升格为 `human:web` 审批权（设计 §6.2）。
      if (url.pathname === "/mcp/requests/pending") {
        if (req.method !== "GET") {
          jsonResponse(res, 405, { ok: false, code: "E_INPUT", message: "纸条端点只接受 GET" }, { allow: "GET" });
          return;
        }
        // ① token 伪参数（URL query 里出现 token/authorization/api_key …）⇒ 认证拒绝 + 留痕。
        if (hasTokenLikeParam(url.searchParams, null)) {
          noteReject("mcp_query_token_forbidden");
          noteConsumeDenied(requestChannel, { reason: "mcp_query_token_forbidden", endpoint: "GET /mcp/requests/pending", tokenPresent: true });
          jsonResponse(res, 401, { ok: false, code: "E_FORBIDDEN", reason: "mcp_query_token_forbidden", message: "MCP 端点不接受 URL query 凭据参数" }, { "www-authenticate": "Bearer" });
          return;
        }
        // ② Bearer 校验（每请求独立校验；不经 session 延续权限）。
        const bearer = parseBearer(headerValue(req.headers as any, "authorization"));
        if (!credentials.verify(bearer)) {
          noteReject("mcp_unauthorized");
          noteConsumeDenied(requestChannel, { reason: "mcp_unauthorized", endpoint: "GET /mcp/requests/pending", tokenPresent: bearer !== null });
          jsonResponse(res, 401, { ok: false, code: "E_FORBIDDEN", reason: "mcp_unauthorized", message: "未认证：请提供合法的 Authorization: Bearer <GOAL_GRAPH_MCP_TOKEN>" }, { "www-authenticate": "Bearer" });
          return;
        }
        // g-723：纸条模块关闭 ⇒ 待办拉取端点整体停下（数据保留；重新开启即恢复）。
        if (!isModuleEnabledForRoot(ctx.graphRoot, "request_notes")) {
          jsonResponse(res, 503, { ok: false, code: "E_FORBIDDEN", reason: "request_notes_disabled", message: "纸条功能已在工作区配置中关闭（modules.request_notes=false）；已有纸条数据保留" });
          return;
        }
        // ③ 必填 expected_root_fp（缺失/非法 ⇒ 400；不符 ⇒ 409；绝不返回空待办列表掩盖错根）。
        const expected = url.searchParams.get("expected_root_fp") ?? "";
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw === null ? 20 : Number(limitRaw);
        if (!/^[a-f0-9]{16}$/.test(expected)) {
          jsonResponse(res, 400, {
            ok: false, code: "E_INPUT", reason: "missing_root_fingerprint",
            message: "缺少必填参数 expected_root_fp：调用方必须基于当前工作区独立计算 16 位规范化 graphRoot 指纹",
          });
          return;
        }
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
          jsonResponse(res, 400, { ok: false, code: "E_INPUT", reason: "invalid_limit", message: "limit 必须是 1..20 的整数" });
          return;
        }
        if (requestChannel.shape !== "shared") {
          const uninit = requestChannel.reason === "E_NOT_INITIALIZED";
          jsonResponse(res, 409, {
            ok: false,
            code: uninit ? "E_NOT_INITIALIZED" : "E_FORBIDDEN",
            reason: uninit ? "E_NOT_INITIALIZED" : "request_authority_unavailable",
            message: requestChannel.message,
          });
          return;
        }
        if (expected !== requestChannel.rootFingerprint) {
          jsonResponse(res, 409, {
            ok: false, code: "E_INPUT", reason: "root_fingerprint_mismatch",
            message: `graphRoot 不一致：调用方指纹 ${expected}，当前权威指纹 ${requestChannel.rootFingerprint}（${requestChannel.canonicalGraphRoot}），拒绝读/写纸条`,
          });
          return;
        }
        // ④ 登记/续租 `channel: "hook"` 短 TTL 坐席（同源校验**之后**才登记，错根绝不入表）。
        try {
          requestChannel.receivers.touch(
            "hook", expected,
            sessionKeyFor(headerValue(req.headers as any, "mcp-session-id"), req.socket.remoteAddress ?? null),
          );
          const listed = requestChannel.authority.listVerifiedRequests(expected);
          jsonResponse(res, 200, {
            ok: true,
            root_fingerprint: requestChannel.rootFingerprint,
            authority_id: requestChannel.authorityId,
            // 诚实标注：本通道无法确认宿主会话 ID（§7.1 轨道 B / §6.3）。
            consumer_auth_basis: HTTP_MCP_CONSUMER.auth_basis,
            consumer_session_verified: false,
            session_id: "unknown",
            verified: false,
            pending: listed.pending.slice(0, limit),
            total: listed.pending.length,
            diagnostics: listed.diagnostics,
          });
        } catch (e) {
          throw toServiceError(e);
        }
        return;
      }

      // ── ② MCP endpoint（认证先行，见 mcp.handleMcpRequest）─────────────────
      if (url.pathname === "/mcp") {
        // g-660：`DELETE /mcp` 是 MCP 会话显式关闭的标准形态 —— 经 Bearer 校验后
        // **释放该会话的 http-mcp 接收方绑定**（设计 §9.2「会话显式关闭/连接断开立即失效」）。
        // 不依赖它兜底过期：TTL 仍然负责失联场景；这里只是让主动关闭即时生效。
        if (req.method === "DELETE") {
          // URL query 凭据一律拒绝 —— 与 `POST /mcp`、`GET /mcp/requests/pending` 同一边界。
          // 缺这一道的旧实现会在带合法 Bearer 时放行 `?token=`，等于给凭据旁路开了个口子。
          if (hasTokenLikeParam(url.searchParams, null)) {
            noteReject("mcp_query_token_forbidden");
            jsonResponse(res, 401, { ok: false, code: "E_FORBIDDEN", reason: "mcp_query_token_forbidden", message: "MCP 端点不接受 URL query 凭据参数" }, { "www-authenticate": "Bearer" });
            return;
          }
          const bearer = parseBearer(headerValue(req.headers as any, "authorization"));
          if (!credentials.verify(bearer)) {
            // 同 POST /mcp：无差别认证失败不留纸条事件（保持 g-623「MCP 认证失败零副作用」契约）。
            noteReject("mcp_unauthorized");
            jsonResponse(res, 401, { ok: false, code: "E_FORBIDDEN", reason: "mcp_unauthorized", message: "未认证：请提供合法的 Authorization: Bearer <GOAL_GRAPH_MCP_TOKEN>" }, { "www-authenticate": "Bearer" });
            return;
          }
          let released = 0;
          if (requestChannel.shape === "shared") {
            const sessionKey = sessionKeyFor(headerValue(req.headers as any, "mcp-session-id"), req.socket.remoteAddress ?? null);
            // 客户端指纹可能未带头：此时按该会话在该 root 下的两个通道分别尝试释放。
            const fpHeader = headerValue(req.headers as any, "x-goal-graph-root-fp");
            const fps = fpHeader !== null && /^[a-f0-9]{16}$/.test(fpHeader) ? [fpHeader] : [requestChannel.rootFingerprint];
            for (const fp of fps) {
              if (requestChannel.receivers.release("http-mcp", fp, sessionKey)) released += 1;
              if (requestChannel.receivers.release("hook", fp, sessionKey)) released += 1;
            }
          }
          jsonResponse(res, 200, { ok: true, released });
          return;
        }
        if (req.method !== "POST") {
          jsonResponse(res, 405, { ok: false, code: "E_INPUT", message: "MCP endpoint 只接受 POST / DELETE" }, { allow: "POST, DELETE" });
          return;
        }
        const bodyText = await readBodyCapped(req);
        const out = handleMcpRequest(
          {
            ...ctx,
            authenticate: (t) => credentials.verify(t),
            writeMode,
            requestChannel,
            callerRootFp: headerValue(req.headers as any, "x-goal-graph-root-fp"),
          },
          {
            authorization: headerValue(req.headers as any, "authorization"),
            query: url.searchParams,
            bodyText,
            sessionId: headerValue(req.headers as any, "mcp-session-id"),
          },
        );
        if (!out.authenticated) {
          noteReject("mcp_unauthorized");
          // 关于 `/mcp` 上的纸条留痕：**故意不在无差别认证失败时写 consume_denied**。
          // 理由（与 g-623 C token 矩阵的既有契约冲突，取既有契约）：
          // · 通用 `/mcp` 在认证**之前**无法区分「纸条工具消费」与普通工具调用；
          // · 若把每个 401 都记成纸条消费被拒，会破坏 g-623「MCP 认证失败零 graph 副作用」的
          //   安全负向矩阵（该断言逐字节比对 graph 树，含 events.jsonl）；限频只是延迟暴露、不是消除。
          // · 设计 §6.3 的留痕要求由**纸条专用端点** `GET /mcp/requests/pending` 精确满足
          //   （它只服务于纸条读取，那里 401/query-token 一律留痕且脱敏限频）；
          //   纸条工具在纯 stdio 形态下根本不注册，HTTP 形态下其消费路径同样先过 pending 或
          //   经认证后的 `executeRequestTool`，未认证请求在认证层即被拒、不会进入纸条状态机。
        }
        // g-660：已认证 + 携带**合法且同源**的本地指纹 ⇒ 登记/续租 `channel: "http-mcp"` 长空闲坐席。
        // 这是「无 hooks 宿主仍被视为可达接收方」的唯一来源（§9.2 第 2 点路径①）；
        // 指纹缺失/非法/不同源一律**不**登记（错根不得让写入前门禁误判为可达）。
        if (out.authenticated && requestChannel.shape === "shared") {
          const clientFp = headerValue(req.headers as any, "x-goal-graph-root-fp");
          if (clientFp !== null && /^[a-f0-9]{16}$/.test(clientFp) && clientFp === requestChannel.rootFingerprint) {
            requestChannel.receivers.touch(
              "http-mcp", clientFp,
              sessionKeyFor(headerValue(req.headers as any, "mcp-session-id"), req.socket.remoteAddress ?? null),
            );
          }
        }
        res.writeHead(out.status, out.headers);
        res.end(out.body);
        return;
      }

      // ── ③ Web 静态入口（无认证要求：页面本身不含秘密/数据）───────────────────
      const staticRes = STATIC_ROUTES[url.pathname] ?? (req.method === "GET" ? standaloneAsset(url.pathname) : null);
      if (staticRes && req.method === "GET") {
        res.writeHead(200, {
          "content-type": staticRes.contentType,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          // 静态页只允许从自身加载资源：更严格的 CSP 兜底同 origin 语义。
          "content-security-policy": standaloneCsp(staticRes.body, url.pathname.includes("/diagram/") || url.pathname.startsWith("/diagrams/"), "nonce" in staticRes && typeof staticRes.nonce === "string" ? staticRes.nonce : undefined),
          "referrer-policy": "no-referrer",
        });
        res.end(staticRes.body);
        return;
      }

      // ── ④ Web API（只认 HttpOnly 会话 Cookie；**拒绝** Bearer）─────────────
      if (url.pathname.startsWith("/api/")) {
        if (hasTokenLikeParam(url.searchParams, null)) {
          noteReject('api_query_token_forbidden');
          jsonResponse(res, 401, { ok: false, code: 'E_FORBIDDEN', message: 'Web API 不接受 URL 凭据' });
          return;
        }
        const bearer = parseBearer(headerValue(req.headers as any, "authorization"));
        if (bearer !== null) {
          // MCP token **不能**换取 Web 会话/审批权：必须由人在本地 UI 用 token 走 POST /api/session。
          noteReject("api_bearer_forbidden");
          jsonResponse(res, 401, {
            ok: false,
            code: "E_FORBIDDEN",
            message: "Web API 不接受 Bearer 凭据：MCP token 不是 Web 会话，也不能调用任何人工审批路由",
          });
          return;
        }
        if (url.pathname.startsWith("/api/dsh-graph") && req.method !== "GET" &&
          ((!['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) ||
          headerValue(req.headers as any, "origin") !== `http://${headerValue(req.headers as any, "host")}`)) {
          noteReject("web_origin_required");
          jsonResponse(res, 403, { ok: false, code: "E_FORBIDDEN", error: "Web 写操作必须携带与 Host 完全同源的 Origin" });
          return;
        }
        await handleApi(req, res, url, ctx, credentials, sessions, noteReject, webCredentials, humanSessions, requestChannel);
        return;
      }

      // ── ⑤ 兜底 404（未注册路由 ⇒ 不存在，不是「禁用开关」）────────────────
      jsonResponse(res, 404, { ok: false, code: "E_UNKNOWN_COMMAND", message: `未注册的路由：${url.pathname}` });
    } catch (e) {
      errorResponse(res, e);
    }
  });

  // g-660：纸条权威在 listen **成功之后**才构造（见下方），因此端口占用/绑定失败等
  // 「服务根本没起来」的路径天然不会在 graphRoot 留下 requests/ 目录或存活租约 ——
  // 无需也不应在这里做回滚（回滚只能删目录，反而可能误删既有权威的合法状态）。
  await new Promise<void>((resolve, reject) => {
    const onError = (err: any) => {
      server.removeListener("error", onError);
      if (err && (err.code === "EADDRINUSE" || err.code === "EACCES")) {
        const e: any = new Error(`端口不可用（${opts.port}）：${err.code} —— 不抢占已占用端口，也不回退到其他端口`);
        e.code = "E_PORT_UNAVAILABLE";
        reject(e);
        return;
      }
      reject(err);
    };
    server.once("error", onError);
    server.listen({ host, port: Number(opts.port) || 0 }, () => {
      server.removeListener("error", onError);
      // ── g-660：纸条权威在 listen 回调里**同步**建立，先于下面任何 `await` ──────────
      // 这样「监听已建立」与「纸条通道已就绪」之间不存在可用请求的异步空档：
      // 一旦端口开始接受连接，任何到达的请求看到的都是最终形态（shared / unavailable），
      // 绝不会看到 `startup_pending`。同时构造仍在 listen 成功之后 ⇒ 端口占用不留疤。
      if (opts.requestAuthority !== false) {
        try {
          requestChannelRef.current = openChannelOrUnavailable({
            onAuthority: (auth) => { try { adoptChannelAuthority(opts.graphRoot, auth); } catch { /* 登记失败不阻断启动 */ } },
            graphRoot: opts.graphRoot,
            executionWorkspace: opts.executionWorkspace,
            kind: "serve",
            receivers: requestReceivers,
            doneTtlMs: opts.doneTtlMs,
          });
        } catch (error) {
          // 同步失败：关掉刚建立的监听并 reject（不留半启动）。
          server.close();
          (server as any).closeAllConnections?.();
          reject(error);
          return;
        }
      }
      resolve();
    });
  });

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr === "string") {
    await new Promise<void>((r) => server.close(() => r()));
    throw new Error("无法确定实际监听端口");
  }
  boundPort = addr.port;
  const origin = `http://${ALLOWED_BIND_HOST}:${boundPort}`;
  try {
    const { canonicalizeForStateHash } = await import('./stdio-mcp.ts');
    const graphRoot = canonicalizeForStateHash(opts.graphRoot);
    browserWorkspace = browserWorkspaceId(graphRoot);
    browserInstance = registerBrowserEndpoint(opts.stateDir, origin, graphRoot);
  }
  catch (error) {
    // g-660：权威已在 listen 回调里同步建立（会写 .authorities/ 存活租约与 requests/ 目录）。
    // 此后的启动步骤失败同样必须**归还权威**，否则服务根本没起来、磁盘上却留着一条
    // 「活的权威」租约，会污染其它权威的 GC 隔离判断（误判为仍存活的 foreign authority）。
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const channel = requestChannelRef.current;
    if (channel.shape === "shared") {
      channel.receivers.clear();
      try { channel.authority.close(); } catch { /* 清理失败不得掩盖原始启动错误 */ }
    }
    throw error;
  }

  return {
    server,
    port: boundPort,
    host,
    origin,
    tokenFingerprint: opened.fingerprint,
    credentials,
    sessions,
    writeMode: { enabled: writeMode.enabled, actor: writeMode.enabled ? MCP_WRITE_ACTOR : "" },
    requestChannel: requestChannelRef.current,
    rotateToken() {
      const r = credentials.rotate();
      sessions.revokeAll(); // 轮换 ⇒ 旧 Web 会话立即撤销
      return r;
    },
    revokeToken() {
      credentials.revoke();
      sessions.revokeAll();
    },
    stats: () => ({ total: stats.total, rejected: { ...stats.rejected } }),
    async close() {
      sessions.revokeAll();
      // g-660：接收方租约随进程结束立即失效；权威写 stopped_at 租约并擦除内存 secret。
      const channel = requestChannelRef.current;
      if (channel.shape === "shared") {
        channel.receivers.clear();
        // 先解登记（投影不再引用），再关权威 —— 顺序反了会让投影短暂持有已关闭的权威。
        try { releaseChannelAuthority(opts.graphRoot); } catch { /* 解登记失败不阻断停机 */ }
        try { channel.authority.close(); } catch { /* 关闭失败不得阻断服务停机 */ }
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        // 关闭 keep-alive 连接，确保 close 真正完成（否则测试/卸载会挂住）。
        (server as any).closeAllConnections?.();
      });
    },
  };
}

/** Web API 分派（全部只读；每个路由都复用 `queries.ts` 的白名单实现）。 */
async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: ServiceContext,
  credentials: CredentialStore,
  sessions: WebSessionStore,
  noteReject: (code: string) => void,
  webCredentials: CredentialStore,
  humanSessions: Set<string>,
  requestChannel: RequestChannel,
): Promise<void> {
  const method = req.method ?? "GET";

  // ── 会话路由：唯一的「用 token 换会话」入口（仅本机 UI 人工操作）──────────────
  if (url.pathname === "/api/session") {
    if (method === "POST") {
      const bodyText = await readBodyCapped(req);
      let parsed: any = {};
      try {
        parsed = JSON.parse(bodyText || "{}");
      } catch {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", message: "请求体不是合法 JSON" });
        return;
      }
      // token 只在这里出现一次，且**只**从请求体取（不接受 URL query）。
      if (url.searchParams.has("token")) {
        noteReject("session_token_in_query");
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", message: "token 不得放在 URL query 中（只接受同 origin 请求体）" });
        return;
      }
      const token = typeof parsed?.token === "string" ? parsed.token : null;
      const human = webCredentials.verify(token);
      if (human && (!['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
        headerValue(req.headers as any, "origin") !== `http://${headerValue(req.headers as any, "host")}`)) {
        jsonResponse(res, 403, { ok: false, error: "人工登录必须同源" });
        return;
      }
      if (!human && !credentials.verify(token)) {
        noteReject("session_bad_token");
        jsonResponse(res, 401, { ok: false, code: "E_FORBIDDEN", message: "token 不正确" });
        return;
      }
      const session = sessions.create(credentials.generation);
      if (human) humanSessions.add(session.secret);
      const maxAge = Math.floor((8 * 60 * 60));
      jsonResponse(res, 200, { ok: true, authenticated: true }, {
        // HttpOnly：页面 JS 读不到；SameSite=Strict：跨站请求不携带；不带 Secure 以适配本地 HTTP。
        "set-cookie": `${WEB_SESSION_COOKIE}=${session.secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`,
      });
      return;
    }
    if (method === "DELETE") {
      sessions.revokeAll();
      jsonResponse(res, 200, { ok: true }, {
        "set-cookie": `${WEB_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
      });
      return;
    }
    if (method === "GET") {
      const session = sessions.verify(readSessionCookie(headerValue(req.headers as any, "cookie")), credentials.generation);
      jsonResponse(res, 200, { ok: true, authenticated: session !== null });
      return;
    }
    jsonResponse(res, 405, { ok: false, code: "E_INPUT", message: "不支持的方法" }, { allow: "GET, POST, DELETE" });
    return;
  }

  // ── 其余 API 一律要求有效 Web 会话（**不**接受 Bearer；已在调用方拦过）──────────
  const session = sessions.verify(readSessionCookie(headerValue(req.headers as any, "cookie")), credentials.generation);
  if (!session) {
    noteReject("api_unauthenticated");
    jsonResponse(res, 401, { ok: false, code: "E_FORBIDDEN", message: "需要本地 Web 会话（请先在本地 UI 登录）" });
    return;
  }
  if (url.pathname === "/api/dsh-graph" || url.pathname.startsWith("/api/dsh-graph/")) {
    const cookie = readSessionCookie(headerValue(req.headers as any, "cookie"));
    if (method !== "GET" && (!cookie || !humanSessions.has(cookie))) {
      noteReject("web_human_session_required");
      jsonResponse(res, 403, { ok: false, error: "写操作需要独立 Web 人工凭据；MCP token 只提供只读会话" });
      return;
    }
    // ── g-660：Web 看板发起/清理纸条（仅 `human:web` Cookie；Bearer 已在更早处拒绝）───
    if (url.pathname === "/api/dsh-graph/requests" || url.pathname.startsWith("/api/dsh-graph/requests/")) {
      // g-723：纸条模块关闭 ⇒ 整块纸条路由停下（不读不写；`requests/` 数据原样保留）。
      if (!isModuleEnabledForRoot(ctx.graphRoot, "request_notes")) {
        jsonResponse(res, 503, { ok: false, code: "E_FORBIDDEN", reason: "request_notes_disabled", message: "纸条功能已在工作区配置中关闭（modules.request_notes=false）；已有纸条数据保留" });
        return;
      }
      await handleWebRequestRoute(req, res, url, method, requestChannel);
      return;
    }
    try {
      const body = method === "GET" ? undefined : JSON.parse(await readBodyCapped(req) || "{}");
      if (method === "GET" && url.pathname === "/api/dsh-graph/attachment") {
        const name = url.searchParams.get("name") ?? "";
        const info = readAttachment(ctx.graphRoot, name);
        res.writeHead(200, { "content-type": info.contentType, "x-content-type-options": "nosniff", "cache-control": "no-store",
          "content-disposition": `${info.inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(basename(name))}` });
        res.end(info.buffer); return;
      }
      const result = webGraphRoute(ctx.graphRoot, method, url, body);
      jsonResponse(res, 200, cookie && humanSessions.has(cookie) ? result : toClientView(result, ctx));
    } catch (e) {
      jsonResponse(res, e instanceof GraphConflictError ? 409 : e instanceof GraphError || e instanceof SyntaxError ? 400 : 500,
        { ok: false, error: String((e as Error).message ?? e) });
    }
    return;
  }
  if (method !== "GET") {
    // 只读服务：没有任何写路由（不是「开关关闭」，而是不存在）。
    noteReject("api_write_attempt");
    jsonResponse(res, 405, { ok: false, code: "E_UNKNOWN_COMMAND", message: "MVP 只读：本服务没有写/执行/审批路由" }, { allow: "GET" });
    return;
  }

  const q = url.searchParams;
  switch (url.pathname) {
    case "/api/board":
      jsonResponse(res, 200, queryBoard(ctx, { includeArchived: q.get("includeArchived") === "true", lazy: q.get("lazy") === "true" }));
      return;
    case "/api/goals":
      jsonResponse(res, 200, listGoals(ctx, { includeArchived: q.get("includeArchived") === "true" }));
      return;
    case "/api/versions":
      jsonResponse(res, 200, listVersions(ctx));
      return;
    case "/api/goal":
      jsonResponse(res, 200, queryGoal(ctx, q.get("goal")));
      return;
    case "/api/criteria":
      jsonResponse(res, 200, queryGoalCriteria(ctx, q.get("goal")));
      return;
    case "/api/cards":
      jsonResponse(res, 200, queryGoalCards(ctx, q.get("goal")));
      return;
    case "/api/results":
      jsonResponse(res, 200, queryGoalResults(ctx, q.get("goal")));
      return;
    case "/api/settings":
      jsonResponse(res, 200, querySettings(ctx));
      return;
    case "/api/attachments":
      if (q.has("name")) {
        jsonResponse(res, 200, readSafeAttachment(ctx, q.get("name")));
        return;
      }
      jsonResponse(res, 200, listSafeAttachments(ctx));
      return;
    case "/api/events":
      jsonResponse(res, 200, queryEvents(ctx, { goal: q.get("goal") ?? undefined, limit: q.get("limit") ? Number(q.get("limit")) : undefined }));
      return;
    default: {
      // 未注册路由：即使名字看起来像写命令（accept/deliver/claim/start…）也不存在。
      noteReject("api_unknown_route");
      jsonResponse(res, 404, { ok: false, code: "E_UNKNOWN_COMMAND", message: `未注册的 API 路由：${url.pathname}` });
      return;
    }
  }
}

/**
 * g-660：Web 看板的纸条路由（`POST /api/dsh-graph/requests`、`DELETE /api/dsh-graph/requests/<id>`）。
 *
 * 鉴权边界（判据 5）：调用方（`handleApi`）已保证
 *   ① 命中有效 `human:web` Cookie 会话；
 *   ② `/api/*` 更早处**拒绝任何 Bearer**（MCP token 不会被升格为人类审批权）；
 *   ③ 非 GET 已过 peer/Origin 同源校验。
 *
 * 门禁顺序（**g-668：只拦真错误**，全部在写 `events.jsonl` 与落盘 `todo/` 之前）：
 *   ① 权威形态（不可用 ⇒ 409 `request_authority_unavailable`）；
 *   ② 页面标签指纹（缺失/非法 ⇒ 400；不符 ⇒ 409 `root_fingerprint_mismatch`）；
 *   ③ 通过即调用 `core/requests.ts` 签发（其内部事件先行 + 原子落盘）。
 *
 * **「无在线接收方」不再是拒绝条件**（g-668，负责人 2026-12-15 裁定）：纸条是持久化投递载体，
 * 没有接收方只是**延迟送达**，用户可到 TUI 提醒主管从 `.dsh-graph` 提取。接收方可用性改由
 * `GET /api/dsh-graph/requests` 的 `receiverBound` 字段如实下发，UI 据此提示「已存下、需人工提醒」。
 *
 * `DELETE` 只允许发起方清理自己的 `done/` 凭证（`core/requests.ts` 内校验
 * `caller === request.source`），不接受任意删除。
 */
async function handleWebRequestRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  channel: RequestChannel,
): Promise<void> {
  const isCollection = url.pathname === "/api/dsh-graph/requests";
  try {
    // ── g-667：只读诊断 —— 页面根指纹（看板快捷按钮/新建表单写入时必须带上）──
    // 只回授权/指纹、不返回任何纸条内容、不写盘；通道不可用 ⇒ 409（与写入口同一套 code）。
    // 副本口径与插件侧 `gateway.fingerprint` 一致：调用方（`handleApi`）已保证 human:web 会话。
    if (method === "GET") {
      if (!isCollection) {
        jsonResponse(res, 405, { ok: false, code: "E_INPUT", message: "纸条集合 GET 只接受 /api/dsh-graph/requests" }, { allow: "GET" });
        return;
      }
      if (channel.shape !== "shared") {
        const uninit = channel.reason === "E_NOT_INITIALIZED";
        jsonResponse(res, 409, {
          ok: false,
          code: uninit ? "E_NOT_INITIALIZED" : "E_FORBIDDEN",
          reason: uninit ? "E_NOT_INITIALIZED" : "request_authority_unavailable",
          message: channel.message,
        });
        return;
      }
      // g-668：`receiverBound` 供 UI 区分「已实时送达」与「已存下、需到 TUI 提醒主管提取」。
      // 它是**提示口径**（`receivers` 租约内是否对同一 root 说过话），**不是**写入门禁。
      const receivers = receiverAvailability(channel);
      jsonResponse(res, 200, {
        ok: true,
        rootFingerprint: channel.rootFingerprint,
        authorityId: channel.authorityId,
        receiverBound: receivers.bound,
        receiverChannels: receivers.channels,
      });
      return;
    }
    // ── g-667：归档已完成的纸条（done/ → requests/archive/<YYYY-MM>/，保留原件 + request.archived 审计事件）──
    // 只认 human:web 会话（调用方 handleApi 已强制）；**只作用 done/**；绝不自动、绝无定时器。
    if (method === "POST" && (url.pathname === "/api/dsh-graph/requests/archive" || url.pathname.startsWith("/api/dsh-graph/requests/archive/"))) {
      if (channel.shape !== "shared") {
        const uninit = channel.reason === "E_NOT_INITIALIZED";
        jsonResponse(res, 409, { ok: false, code: uninit ? "E_NOT_INITIALIZED" : "E_FORBIDDEN", reason: uninit ? "E_NOT_INITIALIZED" : "request_authority_unavailable", message: channel.message });
        return;
      }
      let body: any;
      try { body = JSON.parse((await readBodyCapped(req)) || "{}"); } catch {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", message: "请求体不是合法 JSON" });
        return;
      }
      // 归档是**本地维护操作**，只验通道可用 + 页面指纹（g-668 起写纸条与此同口径）。
      const pageFp = body?.expected_root_fingerprint ?? headerValue(req.headers as any, "x-goal-graph-root-fp");
      assertArchiveAdmissible(channel, pageFp);
      const archivedSeg = url.pathname.startsWith("/api/dsh-graph/requests/archive/")
        ? decodeIdSegment(url.pathname.slice("/api/dsh-graph/requests/archive/".length))
        : { id: "" };
      if ("error" in archivedSeg) {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", reason: archivedSeg.error, message: "归档路径中的纸条 id 不是合法的百分号编码" });
        return;
      }
      const single = archivedSeg.id;
      const ids = single ? [single] : (Array.isArray(body?.ids) ? body.ids.map((x: unknown) => String(x)) : []);
      if (!ids.length) {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", reason: "ids_required", message: "归档需要 ids 数组（或 /api/dsh-graph/requests/archive/<id>）" });
        return;
      }
      const out = archiveBoardNotes(
        (channel as any).canonicalGraphRoot,
        ids,
        "human:web",
        typeof body?.reason === "string" ? body.reason : "manual_archive",
      );
      jsonResponse(res, out.unavailable ? 409 : 200, { ok: !out.unavailable, code: out.unavailable ?? undefined, ...out });
      return;
    }
    // ── g-667 追加（范围 B）：作废在途纸条（todo/ doing/ → requests/revoked/，原件保留 + request.revoked）──
    // 与归档**同一形状**：路径段 `/revoke`（批量 ids 取自体）或 `/revoke/<id>`（单条），
    // 门禁 `assertRevokeAdmissible`（通道可用 + 页面指纹，不要求在线接收方）。
    // 只认 human:web 会话（调用方 handleApi 已强制）；**只作用 todo/doing**；绝不自动、绝无定时器。
    if (method === "POST" && (url.pathname === "/api/dsh-graph/requests/revoke" || url.pathname.startsWith("/api/dsh-graph/requests/revoke/"))) {
      if (channel.shape !== "shared") {
        const uninit = channel.reason === "E_NOT_INITIALIZED";
        jsonResponse(res, 409, { ok: false, code: uninit ? "E_NOT_INITIALIZED" : "E_FORBIDDEN", reason: uninit ? "E_NOT_INITIALIZED" : "request_authority_unavailable", message: channel.message });
        return;
      }
      let body: any;
      try { body = JSON.parse((await readBodyCapped(req)) || "{}"); } catch {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", message: "请求体不是合法 JSON" });
        return;
      }
      const pageFp = body?.expected_root_fingerprint ?? headerValue(req.headers as any, "x-goal-graph-root-fp");
      assertRevokeAdmissible(channel, pageFp);
      const revokedSeg = url.pathname.startsWith("/api/dsh-graph/requests/revoke/")
        ? decodeIdSegment(url.pathname.slice("/api/dsh-graph/requests/revoke/".length))
        : { id: "" };
      if ("error" in revokedSeg) {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", reason: revokedSeg.error, message: "作废路径中的纸条 id 不是合法的百分号编码" });
        return;
      }
      const single = revokedSeg.id;
      const ids = single ? [single] : (Array.isArray(body?.ids) ? body.ids.map((x: unknown) => String(x)) : []);
      if (!ids.length) {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", reason: "ids_required", message: "作废需要 ids 数组（或 /api/dsh-graph/requests/revoke/<id>）" });
        return;
      }
      const out = revokeBoardNotes(
        (channel as any).canonicalGraphRoot,
        ids,
        "human:web",
        typeof body?.reason === "string" ? body.reason : "manual_revoke",
      );
      jsonResponse(res, out.unavailable ? 409 : 200, { ok: !out.unavailable, code: out.unavailable ?? undefined, ...out });
      return;
    }
    if (method === "POST") {
      if (!isCollection) {
        jsonResponse(res, 405, { ok: false, code: "E_INPUT", message: "纸条集合只接受 POST /api/dsh-graph/requests" }, { allow: "POST" });
        return;
      }
      const bodyText = await readBodyCapped(req);
      let body: any;
      try {
        body = JSON.parse(bodyText || "{}");
      } catch {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", message: "请求体不是合法 JSON" });
        return;
      }
      const action = String(body?.action ?? "note");
      if (!["dispatch", "review", "nudge", "note"].includes(action)) {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", message: `action 必须是 dispatch|review|nudge|note：${action}` });
        return;
      }
      const reason = typeof body?.reason === "string" ? body.reason : "";
      const goal = body?.goal === undefined || body?.goal === null ? null : String(body.goal);
      const payload = body?.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload : {};
      // ── 写入前门禁（零副作用；任一不满足即拒绝，绝不落盘）──
      // 页面标签指纹：优先 body 显式值，其次 `X-Goal-Graph-Root-Fp` 头（看板可任选其一）。
      const pageFp = body?.expected_root_fingerprint ?? headerValue(req.headers as any, "x-goal-graph-root-fp");
      assertWriteAdmissible(channel, pageFp);
      if (channel.shape !== "shared") return; // 不可达：assertWriteAdmissible 已抛错
      const summary = channel.authority.createRequest(
        { source: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" }, target: { goal, action: action as any, payload }, reason },
        channel.rootFingerprint,
      );
      jsonResponse(res, 200, {
        ok: true,
        request: summary,
        // 诚实标注：Web 看板无法确认宿主会话 ID（Cookie 是通道认证，不是会话绑定）。
        session_id: "unknown",
        verified: false,
        auth_basis: "web-session-cookie",
        // g-668：如实回报接收方可用性 —— 无接收方时前端据此提示「已存下、需人工提醒主管提取」，
        // 绝不让用户误以为已实时送达。写入本身**不**受此字段影响。
        receiverBound: receiverAvailability(channel).bound,
      });
      return;
    }
    if (method === "DELETE") {
      const decoded = decodeIdSegment(url.pathname.slice("/api/dsh-graph/requests/".length));
      if ("error" in decoded) {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", reason: decoded.error, message: "纸条路径中的 id 不是合法的百分号编码" });
        return;
      }
      const id = decoded.id;
      if (isCollection || id === "") {
        jsonResponse(res, 400, { ok: false, code: "E_INPUT", message: "DELETE 需要纸条 id：/api/dsh-graph/requests/<id>" });
        return;
      }
      if (channel.shape !== "shared") {
        const uninit = channel.reason === "E_NOT_INITIALIZED";
        jsonResponse(res, 409, {
          ok: false,
          code: uninit ? "E_NOT_INITIALIZED" : "E_FORBIDDEN",
          reason: uninit ? "E_NOT_INITIALIZED" : "request_authority_unavailable",
          message: channel.message,
        });
        return;
      }
      const result = channel.authority.cleanDoneRequest(
        id,
        { session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" },
        channel.rootFingerprint,
      );
      jsonResponse(res, 200, { ok: true, ...result });
      return;
    }
    jsonResponse(res, 405, { ok: false, code: "E_INPUT", message: "纸条路由只接受 POST（集合）与 DELETE（单条）" }, { allow: "POST, DELETE" });
  } catch (e) {
    const mapped = toServiceError(e);
    if (mapped instanceof ServiceError) {
      jsonResponse(res, mapped.status, {
        ok: false,
        code: mapped.code,
        ...(mapped.reason === undefined ? {} : { reason: mapped.reason }),
        message: mapped.message,
      });
      return;
    }
    throw mapped;
  }
}

/** Web API 路由清单（供 self-check / 文档 / 测试断言「没有写路由」）。 */
export const WEB_API_ROUTES: readonly string[] = Object.freeze([
  "/api/session",
  "/api/board",
  "/api/goals",
  "/api/versions",
  "/api/goal",
  "/api/criteria",
  "/api/cards",
  "/api/results",
  "/api/settings",
  "/api/attachments",
  "/api/events",
]);

/**
 * 白名单命令名（供 self-check 断言 MCP 与 Web 同源）。
 *
 * g-632 A：这是**只读**名单（Web API 与「未开启写模式」时的 MCP 都只认它）。
 * 写模式开启后 MCP 另有 `WRITE_MODE_COMMANDS`；两者边界见 `write-commands.ts`。
 */
export const SERVICE_TOOL_NAMES: readonly string[] = READ_ONLY_COMMANDS.map((c) => c.name);

/** 当前写模式下实际已注册的 MCP 工具名（关闭时恰为只读名单，与 g-623 逐项一致）。 */
export function serviceToolNamesFor(writeMode?: { enabled?: boolean } | null): readonly string[] {
  return listToolDescriptors(writeMode ? { writeMode } : null).map((t) => t.name);
}

/** 稳定指纹辅助（诊断用；不暴露原文）。 */
export function fingerprintOf(secret: string): string {
  return createHash("sha256").update(String(secret)).digest("hex").slice(0, 12);
}

/** 生成一个随机端口探测用的非令牌（仅供测试/诊断，**不**用作凭据）。 */
export function ephemeralId(): string {
  return randomBytes(8).toString("hex");
}

export { isAllowedOrigin };
