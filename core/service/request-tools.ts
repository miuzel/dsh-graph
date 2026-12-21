/**
 * g-660：纸条通道的 **MCP 工具面**（设计 §8.3 第 1 点 / §9.2 / §7.2）。
 *
 * 工具数量**硬控 ≤ 2**（§8.4 提示词体积预算）：
 *   ① `graph_pending_requests`（只读查询已校验待办）
 *   ② `graph_request_action`（合并 `claim` / `ack` 两个动作）
 *
 * **`graph_create_request` 已撤除**（负责人 2026-12-15 裁定）：它的初衷是给**别的项目**留纸条，
 * 而当前实现只能写入 serve 自身 graphRoot（同工作区）⇒ 等于给自己留纸条、容易死循环。
 * 纸条机制先留作 goal-graph 内部投递（看板 UI / `POST /api/dsh-graph/requests` 人工会话写）。
 *
 * **删除（clean）不是智能体可用的工具**：纸条的创建/管理/删除属于用户侧（看板 UI /
 * `DELETE /api/dsh-graph/requests/<id>` 人工会话），智能体只负责**认领**与**交付**。
 * 见 `REQUEST_ACTIONS`。
 *
 * 注册面受**写模式**约束（判据 6）：
 *   · `--allow-write` 关闭 ⇒ **只**注册只读的 `graph_pending_requests`；
 *   · 纯 `stdio` 形态 ⇒ 两个工具都**不注册**（写入口即使被直接调用也返回
 *     `E_FORBIDDEN` / `request_authority_unavailable`，绝不静默丢弃）。
 *
 * 每个工具都校验调用方的本地 root 指纹（`X-Goal-Graph-Root-Fp` 请求头优先，其次
 * `expected_root_fp` 入参）：缺失或不一致一律 fail-closed（设计 §9.2 第 2 点）。
 *
 * **不造第二真源**：本模块只做参数整形与调用 `core/requests.ts` 的受控 API，
 * 绝不自行拼 frontmatter、不算哈希/HMAC、不直接读写 `requests/` 目录。
 */
import { RequestError, type RequestIdentity } from "../requests.ts";
import { ServiceError } from "./queries.ts";
import { isModuleEnabledForRoot } from "../ops.ts";

/** g-723：纸条模块是否开启（按 workspace graphRoot 现读；供 MCP 层与工具描述/执行共用同一判定）。 */
export function requestNotesEnabledForRoot(root: string): boolean {
  return isModuleEnabledForRoot(root, "request_notes");
}
import {
  REQUEST_AUTHORITY_UNAVAILABLE_MESSAGE,
  ROOT_FP_PATTERN,
  type RequestChannel,
} from "./requests.ts";

export type { RequestChannel } from "./requests.ts";

/** 两个工具名（**硬上限 2**；新增名字会让判据 6 的计数断言变红）。 */
export const REQUEST_TOOL_NAMES = Object.freeze([
  "graph_pending_requests",
  "graph_request_action",
] as const);

/** 只读工具（写模式关闭时**唯一**可见的纸条工具）。 */
export const REQUEST_READONLY_TOOL_NAMES = Object.freeze(["graph_pending_requests"] as const);

/** 写工具（`--allow-write` 关闭时**根本不注册**）。 */
export const REQUEST_WRITE_TOOL_NAMES = Object.freeze(["graph_request_action"] as const);

/**
 * `graph_request_action` 的合法动作（claim/ack 合并为单工具）。
 *
 * **不含 `clean`**：删除已完成纸条是用户侧操作（看板 DELETE 路由，human:web Cookie），
 * 不属于智能体工具面——保持工具面最小（仅认领、交付）。
 */
export const REQUEST_ACTIONS = Object.freeze(["claim", "ack"] as const);
export type RequestAction = typeof REQUEST_ACTIONS[number];

/**
 * 「纸条通道不可用」的稳定错误（读入口给可读引导，写入口给可读拒绝）。
 *
 * 未初始化看板走 g-623 既有语义 `E_NOT_INITIALIZED`（不是 `E_FORBIDDEN`）：
 * 「没初始化」与「形态不支持」是两类不同的事，混成一个码会让客户端无法给出正确引导。
 */
export function requestChannelUnavailable(reason: string, message?: string): ServiceError {
  if (reason === "E_NOT_INITIALIZED") {
    return new ServiceError("E_NOT_INITIALIZED", message ?? reason, 409, "E_NOT_INITIALIZED");
  }
  return new ServiceError("E_FORBIDDEN", `${reason}: ${message ?? REQUEST_AUTHORITY_UNAVAILABLE_MESSAGE}`, 403, "request_authority_unavailable");
}

/**
 * 解析调用方本地指纹：**请求头优先**（`X-Goal-Graph-Root-Fp`），其次工具入参
 * `expected_root_fp`。两者都缺失 ⇒ `missing_root_fingerprint`；形态非法同样 fail-closed。
 *
 * 「请求头优先」的口径理由：原生 HTTP MCP 客户端（Codex `headers` / launcher wrapper）
 * 能在**每次请求**附带按 `$PWD` 计算的值，比工具入参更难被模型漏填；但入参形式必须
 * **同时**支持（无 hooks 宿主的模型只能填参数）。
 */
export function resolveCallerRootFp(input: {
  headerFp: string | null | undefined;
  args: Record<string, unknown>;
}): string {
  const header = typeof input.headerFp === "string" ? input.headerFp.trim() : "";
  const arg = typeof input.args.expected_root_fp === "string" ? input.args.expected_root_fp.trim() : "";
  const chosen = header !== "" ? header : arg;
  if (chosen === "") {
    throw new ServiceError(
      "E_INPUT",
      "缺少必填的调用方本地 graphRoot 指纹：请传请求头 X-Goal-Graph-Root-Fp 或入参 expected_root_fp" +
        "（16 位小写 hex，须由客户端在自身工作区本地独立计算，不得从服务端反查回传）",
      400,
    );
  }
  if (!ROOT_FP_PATTERN.test(chosen)) {
    throw new ServiceError("E_INPUT", `root 指纹形态非法（需 16 位小写 hex）：${chosen.slice(0, 32)}`, 400);
  }
  return chosen;
}

/** 一致地要求「共享权威」形态；纯 stdio 等形态直接 fail-closed。 */
export function requireSharedChannel(channel: RequestChannel): Extract<RequestChannel, { shape: "shared" }> {
  if (channel.shape === "shared") return channel;
  throw requestChannelUnavailable(channel.reason, channel.message);
}

/**
 * 工具描述表（`tools/list` 的唯一真源；按写模式裁剪）。
 *
 * 单工具 description ≤ 120 字符（§8.4 的体积预算）。
 */
export function requestToolDescriptors(opts: { allowWrite: boolean; channel: RequestChannel }): any[] {
  // 纯 stdio：纸条通道不可用 ⇒ 两个工具都不注册（能力裁剪优于运行时拦截）。
  if (opts.channel.shape !== "shared") return [];
  // g-723：纸条模块关闭 ⇒ 两个纸条工具从工具表隐藏（整块安静；数据保留、重新开启即恢复）。
  if (!requestNotesEnabledForRoot(opts.channel.canonicalGraphRoot)) return [];
  const readonly = {
    name: "graph_pending_requests",
    description: "列出已由权威进程校验的待办纸条（只读；需本地 X-Goal-Graph-Root-Fp）。",
    inputSchema: {
      type: "object",
      properties: {
        expected_root_fp: { type: "string", description: "本地计算的 16 位 graphRoot 指纹" },
        limit: { type: "number", description: "最多返回条数（1..20）" },
      },
      required: [],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  };
  if (!opts.allowWrite) return [readonly];
  return [
    readonly,
    {
      name: "graph_request_action",
      description: "对待办纸条执行 claim/ack（需本地 X-Goal-Graph-Root-Fp）。",
      inputSchema: {
        type: "object",
        properties: {
          expected_root_fp: { type: "string", description: "本地计算的 16 位 graphRoot 指纹" },
          op: { type: "string", description: "claim | ack" },
          id: { type: "string", description: "纸条 id（<YYYYMMDDHHmm>.<16hex>）" },
          verdict: { type: "string", description: "ack 裁决：accepted | deferred | rejected" },
          note: { type: "string", description: "ack 说明（≤2000 字符）" },
        },
        required: ["op", "id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
  ];
}

/** 工具 ⇒ 是否已注册（按写模式与通道形态）。 */
export function isRequestToolRegistered(name: string, opts: { allowWrite: boolean; channel: RequestChannel }): boolean {
  if (opts.channel.shape !== "shared") return false;
  if (name === "graph_pending_requests") return true;
  return opts.allowWrite && name === "graph_request_action";
}

/** 纸条工具是否为只读（`tools/list` 注解与写模式判断共用）。 */
export function isRequestReadonlyTool(name: string): boolean {
  return name === "graph_pending_requests";
}

/**
 * HTTP MCP 侧的**消费身份**（诚实标注铁律，§7.1 轨道 B）。
 *
 * 该通道的协议层无法识别宿主内部会话 ID ⇒ 一律 `session_id: "unknown"` / `verified: false` /
 * `auth_basis: "trusted-local-bearer"`。**绝不**把 `mcp:local-service` 冒充成已验证的主管会话。
 */
export const HTTP_MCP_CONSUMER: Readonly<RequestIdentity> = Object.freeze({
  session_id: "unknown",
  actor: "mcp:local-service",
  verified: false,
  auth_basis: "trusted-local-bearer",
});

/**
 * 执行一个纸条工具。
 *
 * 顺序（不可交换）：
 * ① 通道形态（纯 stdio ⇒ `E_FORBIDDEN` / `request_authority_unavailable`）；
 * ② 调用方本地指纹（缺/非法/不一致 ⇒ fail-closed）；
 * ③ `core/requests.ts` 的受控 API（内部还会逐项校验 root、HMAC、状态机）。
 */
export function executeRequestTool(
  name: string,
  channel: RequestChannel,
  args: Record<string, unknown> = {},
): unknown {
  if (!REQUEST_TOOL_NAMES.includes(name as any)) {
    throw new ServiceError("E_UNKNOWN_COMMAND", `未注册的纸条工具：${name}`);
  }
  const shared = requireSharedChannel(channel);
  if (!requestNotesEnabledForRoot(shared.canonicalGraphRoot)) {
    throw new ServiceError(
      "E_FORBIDDEN",
      "request_notes_disabled: 纸条功能已在工作区配置中关闭（modules.request_notes=false）；已有纸条数据保留",
      503,
      "request_notes_disabled",
    );
  }
  const callerFp = resolveCallerRootFp({ headerFp: null, args });
  try {
    return invoke(name, shared, callerFp, args);
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    if (error instanceof RequestError) {
      if (error.reason === "root_fingerprint_mismatch") {
        throw new ServiceError(
          "E_INPUT",
          `graphRoot 不一致：调用方指纹 ${callerFp}，当前权威指纹 ${shared.rootFingerprint}（${shared.canonicalGraphRoot}），拒绝读写纸条`,
          409,
        );
      }
      throw new ServiceError(error.code, error.reason, error.code === "E_FORBIDDEN" ? 403 : error.code === "E_STORAGE" ? 500 : 400);
    }
    throw error;
  }
}

function invoke(
  name: string,
  channel: Extract<RequestChannel, { shape: "shared" }>,
  callerFp: string,
  args: Record<string, unknown>,
): unknown {
  const authority = channel.authority;
  switch (name) {
    case "graph_pending_requests": {
      const rawLimit = args.limit;
      const limit = rawLimit === undefined ? 20 : Number(rawLimit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
        throw new ServiceError("E_INPUT", "limit 必须是 1..20 的整数", 400);
      }
      const listed = authority.listVerifiedRequests(callerFp);
      return {
        ok: true,
        root_fingerprint: channel.rootFingerprint,
        authority_id: channel.authorityId,
        // 诚实标注：本通道无法确认宿主会话 ID（§7.1 轨道 B）。
        consumer_auth_basis: HTTP_MCP_CONSUMER.auth_basis,
        consumer_session_verified: HTTP_MCP_CONSUMER.verified,
        session_id: HTTP_MCP_CONSUMER.session_id,
        verified: HTTP_MCP_CONSUMER.verified,
        pending: listed.pending.slice(0, limit),
        total: listed.pending.length,
        diagnostics: listed.diagnostics,
      };
    }
    case "graph_request_action": {
      const op = String(args.op ?? "");
      const id = String(args.id ?? "");
      if (op === "claim") {
        return { ok: true, ...authority.claimRequest(id, HTTP_MCP_CONSUMER, callerFp) };
      }
      if (op === "ack") {
        const verdict = String(args.verdict ?? "");
        if (!["accepted", "deferred", "rejected"].includes(verdict)) {
          throw new ServiceError("E_INPUT", `ack 需要 verdict ∈ accepted|deferred|rejected：${verdict}`, 400);
        }
        const note = typeof args.note === "string" ? args.note : "";
        return { ok: true, ...authority.ackRequest(id, HTTP_MCP_CONSUMER, { verdict: verdict as any, note }, callerFp) };
      }
      // `clean` 故意不在此处：删除已完成纸条是用户侧操作（看板 DELETE 路由），不在智能体工具面。
      throw new ServiceError("E_INPUT", `op 必须是 claim|ack（clean 属用户侧操作，不提供给智能体）：${op}`, 400);
    }
    default:
      throw new ServiceError("E_UNKNOWN_COMMAND", `未注册的纸条工具：${name}`);
  }
}
