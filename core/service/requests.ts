/**
 * g-660：纸条通道的**服务侧接入层**（设计 `docs/g657-board-request-notes-design.md` §6 / §9 / §11）。
 *
 * 职责边界（**不造第二真源**）：
 * - 格式、规范化串、HMAC、状态机、事件先行、租约与 GC **全部**由 `core/requests.ts` 承担；
 *   本模块只做「进程级权威接入 + 接收方心跳表 + 传输层门禁」三件事。
 * - 权威（`RequestAuthority`）是**进程级单例**：同一 `serve` 进程内 Web 看板（Cookie）与
 *   `/mcp`（Bearer）共用同一份内存 secret ⇒ 设计 §5.2 形态 ① 成立。
 * - 纯 `stdio` 形态（`goal-graph mcp`）**没有**共享权威：本模块用 `unavailableChannel()`
 *   显式表达「纸条通道不可用」，读写入口一律 fail-closed 并给出可读引导（§5.2 形态 ③）。
 *
 * 关键不变式：
 * ① **先拦后写**：写入前依次完成「权威形态 → 页面标签指纹 → 同源活跃接收方」三项校验，
 *    任一不满足即拒绝，**绝不**落盘无人消费的纸条（`events.jsonl` 与 `todo/` 都不动）。
 * ② **分类租约**：`channel: "hook"` 短 TTL 120s（高频心跳）；`channel: "http-mcp"` 长空闲 TTL
 *    30 分钟（可配置，§9.2 第 2 点）。租约**只存在内存**，会话断开/服务重启立即失效。
 * ③ **诚实标注**：HTTP MCP 侧无法识别宿主内部会话 ID ⇒ 响应、事件与回执一律
 *    `session_id: "unknown"` / `verified: false` / `auth_basis: "trusted-local-bearer"`，
 *    **绝不**把 `unknown` 标成 `verified: true`。
 * ④ **脱敏限频**：无合法 Bearer / URL query token 的拒绝事件写 `request.consume_denied`，
 *    零 token 原文，10s 滑动窗口限频并附 `suppressed_count`，高频攻击无法刷爆事件流。
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join, resolve } from "node:path";

import { appendEvent, nowIsoMs, readEvents } from "../events.ts";
import { RequestAuthority, RequestError, requestRootFingerprint } from "../requests.ts";
import { assertSeparatedRoots } from "./config.ts";
import { ServiceError } from "./queries.ts";

/** 16 位小写十六进制 root 指纹形态（与 `core/requests.ts` 的 `HEX` 同口径）。 */
export const ROOT_FP_PATTERN = /^[a-f0-9]{16}$/;

/** `channel: "hook"` 的短心跳租约（默认 120s，设计 §9.2）。 */
export const HOOK_LEASE_TTL_MS = 120_000;
/** `channel: "http-mcp"` 的长空闲会话租约（默认 30 分钟，可配置，设计 §9.2）。 */
export const HTTP_MCP_LEASE_TTL_MS = 30 * 60_000;
/** `consume_denied` 的 10s 滑动窗口（设计 §6.3；防高频攻击刷爆事件流）。 */
export const CONSUME_DENIED_WINDOW_MS = 10_000;

/** 接收方通道分类（决定租约时长与续租触发点）。 */
export type ReceiverChannel = "hook" | "http-mcp";

/** 接收方通道分类 ⇒ 默认租约。未知通道返回 `undefined`（调用方 fail-closed）。 */
export function channelLeaseMs(channel: string): number | undefined {
  if (channel === "hook") return HOOK_LEASE_TTL_MS;
  if (channel === "http-mcp") return HTTP_MCP_LEASE_TTL_MS;
  return;
}

/** 一个内存接收方绑定（**绝不落盘**：重启即失效是设计要求的语义，不是缺陷）。 */
export interface ReceiverBinding {
  channel: ReceiverChannel;
  /** 客户端**本地独立计算**的 16 位 root 指纹（严禁服务端指纹回传充当 client_fp）。 */
  client_root_fp: string;
  /** 绑定的会话标识（`Mcp-Session-Id` 或连接句柄的稳定摘要；不含凭据原文）。 */
  session_key: string;
  registered_at: number;
  /** 租约到期时刻（毫秒 epoch）。 */
  expires_at: number;
}

/**
 * 内存接收方登记表（**进程级**；随 `RequestAuthority` 同生命周期）。
 *
 * 仅用于「同源活跃接收方存在性」判定：条目只说明「某通道在租约内对同一 root 说过话」，
 * **不是**授权凭据 —— 每次请求仍独立校验 Bearer / Cookie（本表不能替代认证）。
 */
export class ReceiverRegistry {
  readonly #entries = new Map<string, ReceiverBinding>();
  readonly #hookTtl: number;
  readonly #httpMcpTtl: number;

  constructor(opts: { hookTtlMs?: number; httpMcpTtlMs?: number } = {}) {
    this.#hookTtl = pickTtl(opts.hookTtlMs, HOOK_LEASE_TTL_MS, "hook");
    this.#httpMcpTtl = pickTtl(opts.httpMcpTtlMs, HTTP_MCP_LEASE_TTL_MS, "http_mcp");
  }

  /** 通道 ⇒ 本次注册实际使用的租约（可配置覆盖）。 */
  leaseMs(channel: ReceiverChannel): number {
    return channel === "hook" ? this.#hookTtl : this.#httpMcpTtl;
  }

  /**
   * 登记/续租一条接收方绑定。
   *
   * `client_root_fp` 必须是合法 16 位 hex：非法值直接拒绝，**不**登记「野」指纹
   * （否则写入前门禁会被一个格式错误的心跳误判为「有同源接收方」）。
   */
  touch(channel: ReceiverChannel, clientRootFp: string, sessionKey: string, now = Date.now()): ReceiverBinding {
    if (!ROOT_FP_PATTERN.test(clientRootFp)) throw new RequestError("E_INPUT", "invalid_root_fingerprint");
    const key = `${channel}\u0000${clientRootFp}\u0000${sessionKey}`;
    const existing = this.#entries.get(key);
    const binding: ReceiverBinding = {
      channel,
      client_root_fp: clientRootFp,
      session_key: sessionKey,
      registered_at: existing?.registered_at ?? now,
      expires_at: now + this.leaseMs(channel),
    };
    this.#entries.set(key, binding);
    return binding;
  }

  /** 显式解绑（会话关闭 / keep-alive 断开）；幂等，不存在的绑定静默忽略。 */
  release(channel: ReceiverChannel, clientRootFp: string, sessionKey: string): boolean {
    return this.#entries.delete(`${channel}\u0000${clientRootFp}\u0000${sessionKey}`);
  }

  /** 当前（未过期）绑定；可用 `rootFp` 过滤同源条目。 */
  active(rootFp?: string, now = Date.now()): ReceiverBinding[] {
    const out: ReceiverBinding[] = [];
    for (const [key, binding] of this.#entries) {
      if (binding.expires_at <= now) {
        // 惰性清理：过期即摘除，杜绝「已断开但仍在门禁里算活跃」。
        this.#entries.delete(key);
        continue;
      }
      if (rootFp === undefined || binding.client_root_fp === rootFp) out.push(binding);
    }
    return out.sort((a, b) => a.registered_at - b.registered_at);
  }

  /** 是否存在至少一条未过期且与 `rootFp` 同源的活跃接收方（写入前门禁第 3 步）。 */
  hasSameRootActive(rootFp: string, now = Date.now()): boolean {
    return this.active(rootFp, now).length > 0;
  }

  /** 移除全部绑定（服务关闭时调用：重启即失效的显式实现）。 */
  clear(): void {
    this.#entries.clear();
  }

  /** 只读自省计数（诊断/测试；不含任何凭据）。 */
  size(): number {
    return this.active().length;
  }
}

function pickTtl(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) throw new RequestError("E_INPUT", `invalid_${label}_ttl`);
  return value;
}

/** 权威形态：`shared` 有共享内存权威；`unavailable` 为纯 stdio 等无共享权威形态。 */
export type AuthorityShape = "shared" | "unavailable";

/**
 * 纸条通道能力持有者（服务层内部类型）。
 *
 * **`unavailable` 形态不是「功能降级」，而是设计明确要求的 fail-closed 拒绝态**：
 * 所有读写入口都抛 `request_authority_unavailable`，绝不静默落盘、绝不降级为无校验读取。
 */
export type RequestChannel =
  | {
      shape: "shared";
      authority: RequestAuthority;
      receivers: ReceiverRegistry;
      /** 固化于启动期的规范化 graphRoot（绝对路径，realpath 后）。 */
      canonicalGraphRoot: string;
      /** 固化于启动期的 16 位 root 指纹（与 hook 侧 `root-fingerprint` 子命令同算法）。 */
      rootFingerprint: string;
      authorityId: string;
    }
  | { shape: "unavailable"; reason: string; message: string };

/** 纯 stdio 形态的可读引导（§5.2 原文口径，读写两侧共用同一文案避免漂移）。 */
export const REQUEST_AUTHORITY_UNAVAILABLE_MESSAGE =
  "纸条通道在纯 stdio MCP 形态下不可用：签发密钥驻留权威进程内存且不落盘，" +
  "当前 stdio 进程与独立看板进程无共享权威。请改用 `goal-graph serve --allow-write` 启动共享权威，" +
  "并将外部 MCP 客户端配置切至 `--transport http` 连接同一服务后重试。";

/** 构造「纸条通道不可用」形态（纯 stdio / 无共享权威）。 */
export function unavailableChannel(reason: string, message = REQUEST_AUTHORITY_UNAVAILABLE_MESSAGE): RequestChannel {
  return { shape: "unavailable", reason, message };
}

/** 16 位 root 指纹（**唯一算法**：与 `core/requests.ts` 的 `requestRootFingerprint` 同源）。 */
export function rootFingerprintOf(root: string): string {
  const fp = requestRootFingerprint(root);
  if (!ROOT_FP_PATTERN.test(fp)) throw new RequestError("E_INPUT", "invalid_root_fingerprint");
  return fp;
}

/**
 * 在服务启动期建立**共享**纸条通道（设计 §9.2 校验点 1）。
 *
 * 按序 fail-closed（任一失败 ⇒ 抛错，调用方**不监听端口**）：
 * ① `graphRoot` 必须是绝对路径（服务侧绝不按 cwd 猜）；
 * ② `assertSeparatedRoots(graphRoot, executionWorkspace)`（与 `serve.ts` 同一校验）；
 * ③ `<graphRoot>/events.jsonl` 必须已存在（未初始化 ⇒ `E_NOT_INITIALIZED`）；
 * ④ `core/requests.ts` 的 `RequestAuthority` 构造（其内部再核验 events.jsonl 并写存活租约）。
 *
 * 返回的 `canonicalGraphRoot` / `rootFingerprint` 在进程生命周期内**固化不变**（不做动态求值）。
 */
export function openServiceRequestChannel(opts: {
  graphRoot: string;
  executionWorkspace: string;
  /** `authority.kind`：`serve`（独立服务）/ `dsh-plugin`（插件内）。 */
  kind?: "serve" | "dsh-plugin";
  receivers?: ReceiverRegistry;
  doneTtlMs?: number;
}): Extract<RequestChannel, { shape: "shared" }> {
  const graphRoot = String(opts.graphRoot ?? "").trim();
  if (graphRoot === "") throw new RequestError("E_INPUT", "root_missing");
  if (!resolve(graphRoot).startsWith("/")) throw new RequestError("E_INPUT", "root_relative");
  assertSeparatedRoots(graphRoot, opts.executionWorkspace);
  if (!existsFile(join(graphRoot, "events.jsonl"))) {
    throw new RequestError("E_NOT_INITIALIZED", "graph_not_initialized");
  }
  const authority = new RequestAuthority(graphRoot, opts.kind ?? "serve", { doneTtlMs: opts.doneTtlMs });
  const rootFingerprint = authority.rootFingerprint;
  if (!ROOT_FP_PATTERN.test(rootFingerprint) || rootFingerprint !== rootFingerprintOf(graphRoot)) {
    // 指纹算法漂移会静默破坏同源保护：宁可启动失败也不带着不一致的指纹上线。
    authority.close();
    throw new RequestError("E_STORAGE", "root_fingerprint_drift");
  }
  return {
    shape: "shared",
    authority,
    receivers: opts.receivers ?? new ReceiverRegistry(),
    canonicalGraphRoot: canonicalRootOf(graphRoot),
    rootFingerprint,
    authorityId: authority.id,
  };
}

/** 与 `core/requests.ts` 指纹同口径的规范化 root（realpath 优先，缺失回退 `resolve`）。 */
function canonicalRootOf(root: string): string {
  const absolute = resolve(root);
  try {
    return fs.realpathSync(absolute);
  } catch {
    return absolute;
  }
}

function existsFile(path: string): boolean {
  try {
    return fs.statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * 写入前门禁（设计 §9.2 第 3 点）—— **三项按序校验，全部在任何写盘之前**。
 *
 * ① 权威形态：`unavailable` ⇒ `E_FORBIDDEN` / `request_authority_unavailable`（409）；
 * ② 页面标签指纹：`pageRootFp !== authority.rootFingerprint`（含缺失/非法）⇒
 *    `E_INPUT` / `root_fingerprint_mismatch`（防后台重启切项目后旧标签页误投）；
 * ③ 同源活跃接收方：`receivers` 中无 `client_root_fp === rootFingerprint` 的未过期条目 ⇒
 *    `E_FORBIDDEN` / `receiver_not_bound`（409，**绝不落盘无人消费的纸条**）。
 *
 * 抛 `ServiceError`（带 HTTP 状态码）；正常返回即放行。**本函数零副作用。**
 */
export function assertWriteAdmissible(channel: RequestChannel, pageRootFp: unknown): void {
  if (channel.shape !== "shared") {
    throw new ServiceError("E_FORBIDDEN", channel.message, 409);
  }
  if (typeof pageRootFp !== "string" || !ROOT_FP_PATTERN.test(pageRootFp)) {
    throw new ServiceError(
      "E_INPUT",
      "缺少必填参数 expected_root_fingerprint：页面必须携带基于当前工作区独立计算的 16 位 graphRoot 指纹",
      400,
    );
  }
  if (pageRootFp !== channel.rootFingerprint) {
    throw new ServiceError(
      "E_INPUT",
      `graphRoot 不一致：调用方指纹 ${pageRootFp}，当前权威指纹 ${channel.rootFingerprint}（${channel.canonicalGraphRoot}），拒绝写入纸条`,
      409,
    );
  }
  if (!channel.receivers.hasSameRootActive(channel.rootFingerprint)) {
    throw new ServiceError(
      "E_FORBIDDEN",
      `写入被拒：未检测到接入当前 serve 权威且同 graphRoot（指纹 ${channel.rootFingerprint}）的 HTTP MCP / hook 接收方；` +
        "纯 stdio 形态下纸条不可达，请将外部宿主切换至 --transport http 连接本服务后重试",
      409,
    );
  }
}

/** `RequestError` ⇒ `ServiceError`（保持稳定 `ServiceErrorCode` 与 HTTP 语义）。 */
export function toServiceError(error: unknown): unknown {
  if (error instanceof ServiceError) return error;
  if (!(error instanceof RequestError)) return error;
  if (error.reason === "root_fingerprint_mismatch") return new ServiceError("E_INPUT", error.reason, 409);
  const status = error.code === "E_NOT_INITIALIZED" ? 409
    : error.code === "E_FORBIDDEN" ? 403
      : error.code === "E_STORAGE" ? 500
        : 400;
  return new ServiceError(error.code, error.reason, status);
}

/** `consume_denied` 的稳定原因码（**不含任何 token**）。 */
export type ConsumeDeniedReason = "mcp_unauthorized" | "mcp_query_token_forbidden";

/**
 * 记录一次纸条消费/查询被拒（设计 §6.3 / §10.1）。
 *
 * - **零 token 脱敏**：只记 `reason` / `endpoint` / `token_present`，绝不记录 token 原文、前缀或长度；
 * - **10s 滑动窗口限频**：同一 `reason` + `endpoint` 组合在窗口内只落 1 条事件，
 *   后续计数累加进该条的 `suppressed_count`（就地更新事件流对应行，不追加新行）；
 * - 事件流缺失/损坏时静默返回：未初始化看板的拒绝不该制造半初始化文件，也不该掩盖原拒绝响应。
 */
export function noteConsumeDenied(
  channel: RequestChannel,
  input: { reason: ConsumeDeniedReason; endpoint: string; tokenPresent: boolean },
  now = Date.now(),
): { written: boolean; suppressed: number } {
  // 纯 stdio 形态没有权威进程，也就没有纸条事件流：拒绝仍由响应表达（不静默）。
  if (channel.shape !== "shared") return { written: false, suppressed: 0 };
  const root = channel.canonicalGraphRoot;
  const file = join(root, "events.jsonl");
  if (!existsFile(file)) return { written: false, suppressed: 0 };
  let events;
  try {
    events = readEvents(root);
  } catch {
    return { written: false, suppressed: 0 };
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev.event !== "request.consume_denied") continue;
    if (ev.details?.reason !== input.reason || ev.details?.endpoint !== input.endpoint) continue;
    const age = now - Date.parse(ev.ts);
    // 只有「最近一条同类事件仍在窗口内」才抑制；否则按新事件落盘（窗口是滑动的，不是永久的）。
    if (!Number.isFinite(age) || age < 0 || age >= CONSUME_DENIED_WINDOW_MS) break;
    const suppressed = (Number(ev.details?.suppressed_count) || 0) + 1;
    try {
      rewriteEventLine(file, i, (line) => {
        const record = JSON.parse(line) as Record<string, unknown>;
        const details = (record.details ?? {}) as Record<string, unknown>;
        return JSON.stringify({ ...record, details: { ...details, suppressed_count: suppressed } });
      });
    } catch {
      // 事件流被并发追加/截断：本次计数放弃更新，但**不**退化为追加新事件（那才是刷屏）。
      return { written: false, suppressed };
    }
    return { written: false, suppressed };
  }
  appendEvent(root, {
    event: "request.consume_denied",
    actor: "system:requests",
    ts: nowIsoMs(),
    details: {
      reason: input.reason,
      endpoint: input.endpoint,
      token_present: input.tokenPresent === true,
      suppressed_count: 0,
    },
  });
  return { written: true, suppressed: 0 };
}

/**
 * 就地改写事件流的某一行（只在 `noteConsumeDenied` 内部使用）。
 *
 * 为什么需要「就地更新」而非追加：`suppressed_count` 是**同一条事件的累积计数**，
 * 追加会变成 N 条事件 ⇒ 高频攻击仍能把事件流刷爆。写盘走临时文件 + rename 原子替换；
 * 改写前后都复核目标行仍是 `request.consume_denied`（防并发追加导致的行号错位）。
 */
function rewriteEventLine(file: string, index: number, transform: (line: string) => string): void {
  const raw = fs.readFileSync(file, "utf8");
  const lines = raw.split("\n");
  const current = lines[index];
  if (!current || !current.trim()) throw new Error("event_line_missing");
  const parsed = JSON.parse(current) as { event?: string };
  if (parsed.event !== "request.consume_denied") throw new Error("event_line_mismatch");
  lines[index] = transform(current);
  const temp = `${file}.requests.tmp`;
  fs.writeFileSync(temp, lines.join("\n"), "utf8");
  fs.renameSync(temp, file);
}

/** 纸条生命周期事件名（供测试断言「无 token 泄漏」与诊断清单）。 */
export const REQUEST_EVENT_NAMES = Object.freeze([
  "request.created",
  "request.claimed",
  "request.acked",
  "request.rejected",
  "request.consume_denied",
  "request.cleaned",
  "request.gc_reclaimed",
] as const);

/** 脱敏诊断（可安全写入响应/审计行；**不含**任何密钥）。 */
export function channelDiagnostics(channel: RequestChannel): Record<string, unknown> {
  if (channel.shape !== "shared") return { shape: "unavailable", reason: channel.reason };
  return {
    shape: "shared",
    authority_id: channel.authorityId,
    root_fingerprint: channel.rootFingerprint,
    root: channel.canonicalGraphRoot,
    receivers: channel.receivers.active().map((r) => ({
      channel: r.channel,
      client_root_fp: r.client_root_fp,
      expires_in_ms: Math.max(0, r.expires_at - Date.now()),
    })),
  };
}

/** 会话标识摘要（`Mcp-Session-Id` 可能缺失；缺失时用连接签名，绝不含凭据原文）。 */
export function sessionKeyFor(sessionId: string | null | undefined, peer: string | null | undefined): string {
  const base = `s:${String(sessionId ?? "")}|p:${String(peer ?? "")}`;
  return `k${createHash("sha256").update(base, "utf8").digest("hex").slice(0, 16)}`;
}
