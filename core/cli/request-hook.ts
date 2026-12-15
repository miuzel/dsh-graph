/**
 * g-660：纸条通道的两个配套 CLI 子命令（设计 §6.1 / §8.1.1 / §13 第 2 步）。
 *
 * ## `goal-graph root-fingerprint [--cwd <dir>] [--graph-dir-name <name>]`
 *
 * 打印当前工作区规范化 `graphRoot` 的 16 位指纹（`sha256(canonicalGraphRoot)[0..16]`）。
 *
 * - 与 hook 侧、服务侧、MCP 工具侧**同一算法**（唯一实现 `core/requests.ts` 的
 *   `requestRootFingerprint`），因此三方指纹必然一致；
 * - 指纹由调用方**在本地独立计算**，绝不从服务端反查回传（否则错根时同源校验退化为同义反复）；
 * - 输出只有一行 16 位小写 hex（便于 `$(...)` 捕获）；`--json` 给结构化版本。
 *
 * ## `goal-graph request-hook-poll [选项]`
 *
 * 零密钥 hook 轮询：**从不**接触 `.dsh-graph/requests/`，**从不**持有签名 secret，
 * 只凭既有 MCP Bearer token 向同一 `serve` 权威索取**已通过校验**的待办摘要。
 *
 * 铁律（判据 8）：
 * ① stdout **只**在 HTTP 200 且响应结构合法时输出待办摘要；**任何错误都绝不注入 stdout**
 *    （错误正文/堆栈不进模型上下文）；
 * ② 诊断**只写 stderr**（可选再追加本地日志文件）；
 * ③ 异常**绝不**吞成 `exit 0`：按类别给出稳定非零退出码
 *    （10=本地无法计算指纹 / 11=401 / 12=409 根不匹配 / 13=连接失败 / 14=其他 HTTP / 15=响应不合法）；
 * ④ 「无待办」= 正常 `exit 0` 且 stdout 为空（与「出错」严格可区分）。
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { requestRootFingerprint } from "../requests.ts";
import { locateGraphRoot, LocateError } from "./locate.ts";
import { ROOT_FP_PATTERN } from "../service/requests.ts";

/** `root-fingerprint` 的稳定退出码。 */
export const FINGERPRINT_EXIT_OK = 0;
export const FINGERPRINT_EXIT_FAILURE = 1;
export const FINGERPRINT_EXIT_USAGE = 2;

/** `request-hook-poll` 的稳定退出码（每一类故障可区分，禁止一律 exit 0/1）。 */
export const HOOK_EXIT = Object.freeze({
  /** 无待办（正常空退出）或已输出待办摘要。 */
  OK: 0,
  /** 用法错误（未知选项、缺值）。 */
  USAGE: 2,
  /** 本地无法从当前工作区计算合法的 16 位 `expected_root_fp`。 */
  NO_FINGERPRINT: 10,
  /** HTTP 401：Bearer 无效或与当前 serve 不匹配。 */
  UNAUTHORIZED: 11,
  /** HTTP 409：本地指纹与服务端权威不一致（root 不同源）。 */
  ROOT_MISMATCH: 12,
  /** 连接失败 / 服务不可达 / 超时。 */
  UNREACHABLE: 13,
  /** 其他非 200 响应（5xx / 404 / 403 …）。 */
  HTTP_ERROR: 14,
  /** HTTP 200 但响应结构不合法（JSON 解析失败或字段缺失）。 */
  BAD_RESPONSE: 15,
  /** 缺少 Bearer token（环境变量未设置）。 */
  NO_TOKEN: 16,
});

/** hook 摘要渲染的硬限（设计 §8.4：单条 reason 100 字符、单条 240 字符、5 条、总计 1400 字符）。 */
export const HOOK_LIMITS = Object.freeze({
  MAX_ITEMS: 5,
  MAX_REASON_CHARS: 100,
  MAX_LINE_CHARS: 240,
  MAX_TOTAL_CHARS: 1400,
});

export interface CliIo {
  write: (text: string) => void;
  writeError: (text: string) => void;
}

const DEFAULT_OUT: CliIo = {
  write: (text) => void process.stdout.write(text),
  writeError: (text) => void process.stderr.write(text),
};

/** 解析 `--opt value` / `--opt=value` / `--flag` 三类最小选项集（未知选项即用法错误）。 */
function parseOptions(
  argv: readonly string[],
  spec: { value: readonly string[]; flag: readonly string[] },
): { values: Map<string, string>; flags: Set<string> } | { error: string } {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") return { error: `不接受位置参数或 -- 之后的内容：${argv.slice(i + 1).join(" ")}` };
    const eq = token.indexOf("=");
    const name = token.startsWith("--") && eq > 0 ? token.slice(0, eq) : token;
    const inline = token.startsWith("--") && eq > 0 ? token.slice(eq + 1) : undefined;
    if (spec.flag.includes(name)) {
      if (inline !== undefined) return { error: `选项 ${name} 不接受取值` };
      if (flags.has(name)) return { error: `选项 ${name} 只能给出一次` };
      flags.add(name);
      continue;
    }
    if (!spec.value.includes(name)) return { error: `未知选项：${name}` };
    if (values.has(name)) return { error: `选项 ${name} 只能给出一次` };
    const value = inline !== undefined ? inline : argv[i + 1];
    if (value === undefined || (inline === undefined && value.startsWith("-"))) {
      return { error: `选项 ${name} 需要一个值` };
    }
    if (inline === undefined) i++;
    if (value.trim() === "") return { error: `选项 ${name} 的值不能为空` };
    values.set(name, value);
  }
  return { values, flags };
}

/**
 * `goal-graph root-fingerprint`：本地独立计算规范化 graphRoot 的 16 位指纹。
 *
 * 定位口径与其它 CLI 子命令一致（`locateGraphRoot`：向上找 `.dsh-graph`、`--graph-dir-name`
 * 自定义目录名、`--root` 显式覆盖、linked worktree 归一），因此 hook 用的指纹就是
 * 服务侧/插件侧认定的同一 root。
 */
export function runRootFingerprintCommand(argv: readonly string[], io: Partial<CliIo> = {}): number {
  const out = { ...DEFAULT_OUT, ...io };
  const parsed = parseOptions(argv, { value: ["--cwd", "--root", "--graph-dir-name"], flag: ["--json"] });
  if ("error" in parsed) {
    out.writeError(`goal-graph root-fingerprint: 用法错误：${parsed.error}\n`);
    return FINGERPRINT_EXIT_USAGE;
  }
  const cwd = resolve(parsed.values.get("--cwd") ?? process.cwd());
  try {
    const located = locateGraphRoot({
      cwd,
      root: parsed.values.get("--root") ?? null,
      dirName: parsed.values.get("--graph-dir-name") ?? null,
    });
    const fingerprint = requestRootFingerprint(located.root);
    if (!ROOT_FP_PATTERN.test(fingerprint)) throw new Error(`指纹形态非法：${fingerprint}`);
    if (parsed.flags.has("--json")) {
      out.write(`${JSON.stringify({ ok: true, root_fingerprint: fingerprint, root: located.root, cwd })}\n`);
    } else {
      out.write(`${fingerprint}\n`);
    }
    return FINGERPRINT_EXIT_OK;
  } catch (error) {
    // 错误只写 stderr：调用方常用 `$(goal-graph root-fingerprint)` 捕获 stdout，
    // 错误正文混进 stdout 会被当成指纹使用（设计 §8.1.1 第 3 条）。
    const message = error instanceof LocateError ? error.message : String((error as Error)?.message ?? error);
    out.writeError(`goal-graph root-fingerprint: ${message}\n`);
    return FINGERPRINT_EXIT_FAILURE;
  }
}

/** `request-hook-poll` 的解析后配置。 */
export interface HookPollOptions {
  cwd: string;
  url: string;
  token: string | null;
  graphDirName: string | null;
  timeoutMs: number;
  limit: number;
  /** 渲染给模型的条目上限（<= 设计硬限 5）。 */
  maxItems: number;
  stderrLog: boolean;
}

const DEFAULT_HOOK_URL = "http://127.0.0.1:7788";

/**
 * 从环境变量解析 hook 配置（**不读任何凭据文件**：token 只来自既有环境变量）。
 *
 * `GOAL_GRAPH_SERVE_URL` / `GOAL_GRAPH_MCP_TOKEN` / `GOAL_GRAPH_REQUEST_HOOK_LOG`
 * 三项与设计 §8.1.1 的脚本变量同名，便于把 CLI 直接挂进宿主 hook 配置。
 */
export function resolveHookConfig(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): { options: HookPollOptions } | { error: string; usage: boolean } {
  const parsed = parseOptions(argv, {
    // `--graph-dir-name` 必须在此登记：下方读取了它，漏登记会让自定义目录名的调用直接 exit 2。
    value: ["--cwd", "--url", "--timeout-ms", "--limit", "--graph-dir-name"],
    // 只有 `--no-log` 是真开关；输出形态固定为「stdout 摘要 / stderr 诊断」，没有 --json 模式
    // （不登记未使用的 flag，避免出现「接受但无效果」的静默选项）。
    flag: ["--no-log"],
  });
  if ("error" in parsed) return { error: parsed.error, usage: true };
  const timeoutRaw = parsed.values.get("--timeout-ms") ?? "1500";
  const timeoutMs = Number(timeoutRaw);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000) {
    return { error: `--timeout-ms 必须是 (0, 30000] 的数值：${timeoutRaw}`, usage: true };
  }
  const limitRaw = parsed.values.get("--limit") ?? "5";
  const limit = Number(limitRaw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
    return { error: `--limit 必须是 1..20 的整数：${limitRaw}`, usage: true };
  }
  const url = String(parsed.values.get("--url") ?? env.GOAL_GRAPH_SERVE_URL ?? DEFAULT_HOOK_URL).replace(/\/+$/, "");
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(url)) {
    // 只允许本地回环：hook 绝不把 Bearer 发往任何远端主机。
    return { error: `--url 只能是本地回环地址（http://127.0.0.1:<port>）：${url}`, usage: true };
  }
  return {
    options: {
      cwd: resolve(parsed.values.get("--cwd") ?? cwd),
      url,
      token: (env.GOAL_GRAPH_MCP_TOKEN ?? "").trim() || null,
      graphDirName: parsed.values.get("--graph-dir-name") ?? null,
      timeoutMs,
      limit,
      maxItems: Math.min(limit, HOOK_LIMITS.MAX_ITEMS),
      stderrLog: !parsed.flags.has("--no-log"),
    },
  };
}

/** 诊断日志落点（`$XDG_RUNTIME_DIR` 优先；失败不致命——stderr 才是主通道）。 */
function hookLogPath(env: NodeJS.ProcessEnv): string | null {
  const explicit = (env.GOAL_GRAPH_REQUEST_HOOK_LOG ?? "").trim();
  if (explicit) return explicit;
  const base = (env.XDG_RUNTIME_DIR ?? "").trim() || join(homedir(), ".cache", "goal-graph");
  return join(base, "goal-graph-request-hook.log");
}

/**
 * `goal-graph request-hook-poll`：零密钥索取已验待办摘要。
 *
 * 返回稳定退出码；stdout 只在「200 + 结构合法 + 非空」时出现摘要。
 */
export async function runRequestHookPollCommand(
  argv: readonly string[],
  io: Partial<CliIo> & { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; nowMs?: () => number } = {},
): Promise<number> {
  const out = { ...DEFAULT_OUT, ...io };
  const env = io.env ?? process.env;
  const nowMs = io.nowMs ?? (() => Date.now());
  const resolved = resolveHookConfig(argv, env);
  if ("error" in resolved) {
    out.writeError(`goal-graph request-hook-poll: 用法错误：${resolved.error}\n`);
    return HOOK_EXIT.USAGE;
  }
  const opts = resolved.options;
  const logPath = opts.stderrLog ? hookLogPath(env) : null;
  const diagnose = (message: string) => {
    const line = `[goal-graph-hook ${new Date(nowMs()).toISOString()}] ${message}\n`;
    out.writeError(line);
    if (!logPath) return;
    try {
      mkdirSync(join(logPath, ".."), { recursive: true });
      appendLine(logPath, line);
    } catch {
      // 日志文件不可写不是致命：stderr 已完成诊断，绝不因此把错误改成退出 0。
    }
  };

  // ① token 缺失：明确报障（不静默当作「无待办」）。
  if (opts.token === null) {
    diagnose("缺少 GOAL_GRAPH_MCP_TOKEN（对应 serve 0600 凭据），中止轮询");
    return HOOK_EXIT.NO_TOKEN;
  }

  // ② 本地独立计算规范化 root 指纹（绝不从服务端反查回传）。
  let rootFp: string;
  try {
    const located = locateGraphRoot({ cwd: opts.cwd, dirName: opts.graphDirName });
    rootFp = requestRootFingerprint(located.root);
  } catch (error) {
    diagnose(`无法从当前工作区计算合法的 16 位 expected_root_fp（cwd=${opts.cwd}）：${String((error as Error)?.message ?? error)}`);
    return HOOK_EXIT.NO_FINGERPRINT;
  }
  if (!ROOT_FP_PATTERN.test(rootFp)) {
    diagnose(`本地计算的 root 指纹形态非法（cwd=${opts.cwd}），中止轮询`);
    return HOOK_EXIT.NO_FINGERPRINT;
  }

  // ③ 发起本地 loopback 请求（超时硬限；Bearer 只走请求头，绝不进 URL）。
  const target = `${opts.url}/mcp/requests/pending?expected_root_fp=${rootFp}&limit=${opts.limit}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let response: Response;
  try {
    const doFetch = io.fetchImpl ?? fetch;
    response = await doFetch(target, {
      method: "GET",
      headers: { authorization: `Bearer ${opts.token}`, accept: "application/json" },
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    const detail = String((error as Error)?.message ?? error).slice(0, 160);
    diagnose(`连接权威服务失败（url=${opts.url}, detail=${detail}）`);
    return HOOK_EXIT.UNREACHABLE;
  }
  clearTimeout(timer);

  // ④ 严格按状态码分流：错误一律只写 stderr，stdout 保持空白。
  if (response.status === 401) {
    diagnose("HTTP 401 未授权：GOAL_GRAPH_MCP_TOKEN 无效或与当前 serve 不匹配");
    return HOOK_EXIT.UNAUTHORIZED;
  }
  if (response.status === 409) {
    diagnose(`HTTP 409 root 同源校验失败：本地 expected_root_fp=${rootFp} 与 ${opts.url} 指向的 graphRoot 不一致`);
    return HOOK_EXIT.ROOT_MISMATCH;
  }
  if (response.status !== 200) {
    diagnose(`HTTP ${response.status} 异常响应：权威服务拒绝或内部错误（详情不注入模型上下文）`);
    return HOOK_EXIT.HTTP_ERROR;
  }

  // ⑤ 200 才解析：结构必须合法，否则按 BAD_RESPONSE 退出（不刷新任何冷却状态）。
  let payload: any;
  try {
    payload = JSON.parse(await response.text());
  } catch {
    diagnose("HTTP 200 响应 JSON 解析失败");
    return HOOK_EXIT.BAD_RESPONSE;
  }
  if (!payload || payload.ok !== true || !Array.isArray(payload.pending)) {
    diagnose("HTTP 200 响应结构异常");
    return HOOK_EXIT.BAD_RESPONSE;
  }

  const diagnostics = payload.diagnostics && typeof payload.diagnostics === "object" ? payload.diagnostics : {};
  const invalidated = Number(payload.invalidated_count ?? diagnostics.rejected_invalid_token ?? 0) || 0;
  const rejected = Number(payload.rejected_count ?? diagnostics.rejected_tampered_hash ?? 0) || 0;
  if (invalidated > 0 || rejected > 0) {
    // 重启作废/篡改诊断不吞：写 stderr，但不向 stdout 注入噪点。
    diagnose(`检测到 ${invalidated} 条因权威重启作废 / ${rejected} 条校验被拒的纸条，请由发起方重发`);
  }
  if (payload.pending.length === 0) {
    // 无待办：stdout 保持空白 + exit 0（与任何错误严格可区分）。
    return HOOK_EXIT.OK;
  }

  const shown = payload.pending.slice(0, opts.maxItems);
  const lines = shown.map((item: any) => {
    const reason = String(item?.reason ?? "").replace(/\s+/g, " ").slice(0, HOOK_LIMITS.MAX_REASON_CHARS);
    const goal = item?.target?.goal ?? "-";
    const action = item?.target?.action ?? "-";
    const from = `${item?.source?.harness ?? "?"}/${item?.source?.actor ?? "?"}`;
    return `- [${String(item?.id ?? "?")}] goal=${goal} action=${action} from=${from}: ${reason}`.slice(0, HOOK_LIMITS.MAX_LINE_CHARS);
  });
  const extra = payload.pending.length > shown.length
    ? `\n（其余 ${payload.pending.length - shown.length} 条请调用 graph_pending_requests 查看）`
    : "";
  const body = `[goal-graph 待办纸条 ${payload.pending.length} 条（已由权威进程校验）]\n${lines.join("\n")}${extra}\n请主管自主判断是否领用处理。`;
  out.write(`${body.slice(0, HOOK_LIMITS.MAX_TOTAL_CHARS)}\n`);
  return HOOK_EXIT.OK;
}

/** 同步追加一行（日志失败由调用方吞掉，绝不升级为致命）。 */
function appendLine(path: string, line: string): void {
  if (!existsSync(path)) {
    writeFileSync(path, line, "utf8");
    return;
  }
  appendFileSync(path, line, "utf8");
}
