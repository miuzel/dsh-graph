/**
 * g-660：纸条通道的**服务侧接入层**（设计 `docs/g657-board-request-notes-design.md` §6 / §9 / §11）。
 *
 * 职责边界（**不造第二真源**）：
 * - 格式、规范化串、HMAC、状态机、事件先行、租约与 GC **全部**由 `core/requests.ts` 承担；
 *   本模块只做「进程级权威接入 + 接收方心跳表 + 传输层门禁」三件事。
 * - 权威（`RequestAuthority`）是**进程级单例**：同一 `serve` 进程内 Web 看板（Cookie）与
 *   `/mcp`（Bearer）共用同一份内存 secret ⇒ 设计 §5.2 形态 ① 成立。
 * - 纯 `stdio` 形态（`goal-graph mcp`）在**未**自启内嵌 Web 时没有共享权威：本模块用
 *   `unavailableChannel()` 显式表达「纸条通道不可用」，读写入口一律 fail-closed 并给出可读引导。
 * - **g-668 口径变更**（负责人 2026-12-15 裁定）：纸条是**持久化投递载体**，不是需要实时握手的
 *   消息队列。没有接收方 ≠ 丢失，只是延迟送达（用户可到 TUI 提醒主管从 `.dsh-graph` 提取）。
 *   因此「无在线接收方」**不再**是写入拒绝条件，只作为 UI 提示口径（`receiverAvailability()`）。
 *
 * 关键不变式：
 * ① **真错误先拦后写**：写入前依次完成「权威形态 → 页面标签指纹」两项校验，任一不满足即拒绝
 *    （`events.jsonl` 与 `todo/` 都不动）。**「无在线接收方」不在其列** —— 照写并提示（g-668）。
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
import { isAbsolute, join, resolve } from "node:path";

import { appendEvent, nowIsoMs } from "../events.ts";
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
  // 跨平台绝对路径判定：绝不能用 `startsWith("/")` —— 它在 POSIX 下拦不住相对路径、
  // 在 Windows 下又会把 `C:\\` 开头的路径判成相对而恒抛错（口径与 `config.ts` 的 assertSeparatedRoots 一致）。
  if (!isAbsolute(graphRoot)) throw new RequestError("E_INPUT", "root_relative");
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
 * 前两项门禁（权威形态 + 页面指纹）—— 写入与归档**共用**。
 *
 * 归档也必须有权威（它要签发 `request.archived` 并移出 `done/`），也必须核对页面指纹
 * （防旧标签页在切项目后误清别人的 `done/`），故这两项两边都要。**本函数零副作用。**
 */
type SharedRequestChannel = Extract<RequestChannel, { shape: "shared" }>;
function assertChannelAndFingerprint(channel: RequestChannel, pageRootFp: unknown, action: string): SharedRequestChannel {
  if (channel.shape !== "shared") {
    // 未初始化看板给 `E_NOT_INITIALIZED`（g-623 既有语义），其余不可用形态给纸条专属原因码。
    const unavailable = channel.reason === "E_NOT_INITIALIZED";
    throw new ServiceError(
      unavailable ? "E_NOT_INITIALIZED" : "E_FORBIDDEN",
      channel.message,
      409,
      unavailable ? "E_NOT_INITIALIZED" : "request_authority_unavailable",
    );
  }
  if (typeof pageRootFp !== "string" || !ROOT_FP_PATTERN.test(pageRootFp)) {
    throw new ServiceError(
      "E_INPUT",
      `缺少必填参数 expected_root_fingerprint：页面必须携带由只读接口 pin 到的 16 位 graphRoot 指纹（${action}）`,
      400,
      "missing_root_fingerprint",
    );
  }
  if (pageRootFp !== channel.rootFingerprint) {
    throw new ServiceError(
      "E_INPUT",
      `graphRoot 不一致：调用方指纹 ${pageRootFp}，当前权威指纹 ${channel.rootFingerprint}（${channel.canonicalGraphRoot}），拒绝${action}`,
      409,
      "root_fingerprint_mismatch",
    );
  }
  // 返回已收窄的 shared 形态，供调用方继续使用 `receivers` / `rootFingerprint` 等字段。
  return channel;
}

/**
 * 写入前门禁（设计 §9.2；**g-668 起口径变更**）—— **两项按序校验，全部在任何写盘之前**。
 *
 * ① 权威形态：`unavailable` ⇒ `E_FORBIDDEN` / `request_authority_unavailable`（409）；
 * ② 页面标签指纹：缺失/非法 ⇒ `E_INPUT` / `missing_root_fingerprint`（400）；
 *    与 `authority.rootFingerprint` 不符 ⇒ `E_INPUT` / `root_fingerprint_mismatch`（409）
 *    （防后台重启切项目后旧标签页误投）。
 *
 * **g-668 移除的第三项**：原先「同源活跃接收方不存在 ⇒ 409 `receiver_not_bound`」。
 * 负责人裁定（2026-12-15）：**纸条是持久化投递载体，不是需要实时握手的消息队列**。
 * 没有接收方 ≠ 丢失，只是延迟送达 —— 而延迟送达是用户可感知、可补救的（去 TUI 提醒主管
 * 从 `.dsh-graph` 目录提取纸条）。因此「无接收方」不再是**拒绝**条件，改为**如实提示**：
 * 写入照常落盘 `todo/` 并补 `request.created`，接收方可用性经 `receiverAvailability()`
 * 传给 UI 决定显示哪种提示。
 *
 * 安全底线未松动：纸条永不被自动执行，`graph_resolve_accept` / `transition → delivered`
 * 不可由纸条意图触达（`core/requests.ts` 的消费侧门禁，与本函数无关）。
 *
 * 抛 `ServiceError`（带 HTTP 状态码）；正常返回即放行。**本函数零副作用。**
 */
export function assertWriteAdmissible(channel: RequestChannel, pageRootFp: unknown): void {
  assertChannelAndFingerprint(channel, pageRootFp, "写入纸条");
}

/**
 * g-668：接收方可用性（**只读**，供 UI 区分「已实时送达」与「已存下、需人工提醒主管提取」）。
 *
 * `bound` 只表示「租约内对同一 root 说过话的 hook / http-mcp 接收方存在」；
 * 它是**提示口径**，不再是写入门禁（见 `assertWriteAdmissible`）。`channels` 去重后升序，
 * 供 UI 显示「谁在收」。`shared: false` ⇒ 无共享权威（未初始化等），UI 显示不可用。
 */
export function receiverAvailability(channel: RequestChannel): {
  shared: boolean;
  bound: boolean;
  channels: ReceiverChannel[];
} {
  if (channel.shape !== "shared") return { shared: false, bound: false, channels: [] };
  const active = channel.receivers.active(channel.rootFingerprint);
  const channels = [...new Set(active.map((b) => b.channel))].sort();
  return { shared: true, bound: active.length > 0, channels };
}

/**
 * 归档前门禁（g-667 返工 BLOCKER#5）—— **只验通道可用与页面指纹**，不要求在线接收方。
 *
 * 为什么必须与 `assertWriteAdmissible` 分开：归档是**本地维护操作**（把已完成纸条移出 `done/`、
 * 减轻看板扫描开销），不是「给主管写信」。复用在线的 `receiver_not_bound` 会导致
 * **无主管在线时无法清理 `done/` 历史纸条** —— 而这恰恰是最需要清理的时机。
 *
 * 保留的安全边界不变：① 必须有登记过的共享权威（否则无人签发 `request.archived`，审计链断裂）；
 * ② 页面指纹必须一致（防错根误清）。`core/requests.ts` 内仍强制「只作用 done/」。
 * **本函数零副作用。**
 */
export function assertArchiveAdmissible(channel: RequestChannel, pageRootFp: unknown): void {
  assertChannelAndFingerprint(channel, pageRootFp, "归档纸条");
}

/**
 * g-667 追加（范围 B）：作废前门禁 —— 与归档**同一张门禁表**（通道可用 + 页面指纹），
 * 额外**不**要求在线接收方。
 *
 * 为什么与归档完全同口径：作废是把在途纸条移出 `todo/`/`doing/` 的**本地维护操作**，
 * 不是「给主管写信」。若沿用 `assertWriteAdmissible` 的接收方语义，就会在「主管不在线」
 * 这个恰恰最需要清理 `doing/` 卡死纸条的时刻把入口关掉。
 *
 * 保留的安全边界不变：① 必须有共享权威（否则无人签发 `request.revoked`，审计链断裂）；
 * ② 页面指纹必须一致（防错根误废）；③ `core/requests.ts` 内仍强制「只作用 todo/doing」，
 * 已结单 / 已归档 / 未验签过的一律拒绝。**本函数零副作用。**
 */
export function assertRevokeAdmissible(channel: RequestChannel, pageRootFp: unknown): void {
  assertChannelAndFingerprint(channel, pageRootFp, "作废纸条");
}

/** `RequestError` ⇒ `ServiceError`（保持稳定 `ServiceErrorCode` 与 HTTP 语义）。 */
export function toServiceError(error: unknown): unknown {
  if (error instanceof ServiceError) return error;
  if (!(error instanceof RequestError)) return error;
  // `reason` 是稳定机器码：原样带出，供客户端按类别分流（设计 §6.3 / §9.2）。
  if (error.reason === "root_fingerprint_mismatch") return new ServiceError("E_INPUT", error.reason, 409, error.reason);
  const status = error.code === "E_NOT_INITIALIZED" ? 409
    : error.code === "E_FORBIDDEN" ? 403
      : error.code === "E_STORAGE" ? 500
        : 400;
  return new ServiceError(error.code, error.reason, status, error.reason);
}

/** `consume_denied` 的稳定原因码（**不含任何 token**）。 */
export type ConsumeDeniedReason = "mcp_unauthorized" | "mcp_query_token_forbidden";

/**
 * 进程内存的 `consume_denied` 滑动窗口（**磁盘只追加，绝不原地改写历史行**）。
 *
 * 键 = `reason` + `endpoint`；值 = 当前窗口起点与该窗口内被抑制的次数。
 * 只在首次落事件与窗口滚动时碰磁盘，其余全部是内存计数。
 */
interface DeniedWindow {
  windowStart: number;
  suppressed: number;
}
const deniedWindows = new Map<string, DeniedWindow>();
/**
 * 窗口键必须包含 `canonicalGraphRoot`：窗口表是**模块级**的，同一进程内可能存在多个
 * 服务实例（测试夹具、多板并存）。若键只含 reason/endpoint，不同 graphRoot 的实例会
 * 互相吞掉对方的首条事件（A 板被抑制的计数记到 B 板头上）。
 */
const DENIED_KEY = (root: string, reason: string, endpoint: string) => `${root}\u0000${reason}\u0000${endpoint}`;

/**
 * 记录一次纸条消费/查询被拒（设计 §6.3 / §10.1）。
 *
 * 设计要点（BLOCK-1 返工后的口径）：
 * - **零 token 脱敏**：只记 `reason` / `endpoint` / `token_present`，绝不记录 token 原文、前缀或长度；
 * - **只追加**：所有落盘都经 `appendEvent`（与事件流其它写者共用同一路径与锁序），
 *   **绝不**读整档 / 按下标改写 / 裸 `renameSync` 整档替换 —— 那会抹掉并发追加的他人事件，
 *   且让限频器自己变成刷爆事件流的最快路径；
 * - **10s 滑动窗口在进程内存里**：
 *   · 窗口起点首次事件落盘（`suppressed_count: 0`）；
 *   · 窗口内后续命中**纯内存计数**，不碰磁盘；
 *   · 窗口滚过后的下一次命中落一条**新**事件，其 `suppressed_count` 携带上一窗口内的累计值
 *     （把「被抑制了多少」如实带出，且不丢账）。
 *
 * 因此高频攻击的事件流增长是「每窗口最多 1 条」，与攻击频次无关。
 */
export function noteConsumeDenied(
  channel: RequestChannel,
  input: { reason: ConsumeDeniedReason; endpoint: string; tokenPresent: boolean },
  now = Date.now(),
): { written: boolean; suppressed: number } {
  // 纯 stdio 形态没有权威进程，也就没有纸条事件流：拒绝仍由响应表达（不静默）。
  if (channel.shape !== "shared") return { written: false, suppressed: 0 };
  const root = channel.canonicalGraphRoot;
  if (!existsFile(join(root, "events.jsonl"))) return { written: false, suppressed: 0 };
  const key = DENIED_KEY(root, input.reason, input.endpoint);
  const window = deniedWindows.get(key);
  if (window && now - window.windowStart < CONSUME_DENIED_WINDOW_MS) {
    // 窗口内：纯内存累加，**不读盘、不写盘**。
    window.suppressed += 1;
    return { written: false, suppressed: window.suppressed };
  }
  // 新窗口的第一条：落一条事件（仅追加）。上一窗口的累计值如实带出。
  const carried = window ? window.suppressed : 0;
  appendEvent(root, {
    event: "request.consume_denied",
    actor: "system:requests",
    ts: nowIsoMs(),
    details: {
      reason: input.reason,
      endpoint: input.endpoint,
      token_present: input.tokenPresent === true,
      suppressed_count: carried,
    },
  });
  deniedWindows.set(key, { windowStart: now, suppressed: 0 });
  return { written: true, suppressed: carried };
}

/** 重置内存窗口表（**仅测试**用：避免跨用例串味）。 */
export function resetConsumeDeniedWindows(): void {
  deniedWindows.clear();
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
  "request.archived",
  "request.revoked",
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
