/**
 * dsh-graph 参数解析（g-314）：手写最小解析器，零第三方 CLI 框架、零网络。
 *
 * 设计原则：
 * - **纯函数**：不读文件、不读环境（除了调用方显式注入的值），可在单测里穷举边界。
 * - **未知即错**：未知命令 / 未知选项 / 缺参一律返回结构化错误，由调用方转成非零退出码
 *   （判据 4：不产生副作用）。
 * - **不吞 `--`**：`--` 之后一律视为位置参数（便于未来子命令接文件路径），但当前命令集
 *   不接受多余位置参数 ⇒ 仍会报错；保留该记号使语义明确而非静默忽略。
 */
import { assertGraphDirName } from "../root.ts";

/** 解析失败：`message` 面向人类可读，`code` 供测试与调用方稳定断言。 */
export interface ArgError {
  code: "unknown-option" | "missing-value" | "unknown-command" | "missing-argument" | "unexpected-argument" | "missing-command" | "invalid-value";
  message: string;
}

export interface ParsedArgs {
  /** 命令名词（`info` / `status` / `version` / `goal` / `sync` / `claim` / `submit` / `help`）。 */
  command: string | null;
  /** 子命令（`goal` 的 `list` / `show`）。 */
  subcommand: string | null;
  /** 子命令位置参数（如 `goal show <id>` 的 id）。 */
  positionals: string[];
  /** `--root <path>` / `--root=<path>`；未给出为 null。 */
  root: string | null;
  /** `--json` 机器可读输出。 */
  json: boolean;
  /** `--help` / `-h`。 */
  help: boolean;
  /** `--version` / `-V`（与 `version` 命令等价）。 */
  version: boolean;
  /** `--all` / `-a`：`goal list` 是否包含归档目标。 */
  all: boolean;
  /** `--full`：`sync` 不折叠目标列表（g-315）。 */
  full: boolean;
  /** `--active-only`：`sync` 跳过终态目标（g-315）；布尔开关，终态集合由 CLI 固定（见 main.ts）。 */
  activeOnly: boolean;
  /** `--target <path>`：`sync` 只写其中一个输出文档（g-315）。 */
  target: string | null;
  /**
   * `--skip-tests`（g-317）：**默认关闭**。显式给出时跳过自检，工作摘要与事件里一律标注
   * 「未验证」并以非零退出（见 `submit.ts`：绝不伪装成全绿）。
   */
  skipTests: boolean;
  /**
   * g-632 B：`--graph-dir-name <name>` —— 核心资料目录名（项目级自定义；相对 workspace 的目录名，
   * 可含子目录）。默认 `.dsh-graph`；与 `--root` 互斥（`--root` 已直接给出看板目录）。
   */
  graphDirName: string | null;
  /** g-623 */
  serveArgv?: string[];
  /** g-637：`mcp` 子命令原始参数（交由 core/service/stdio-mcp.ts 解析）。 */
  mcpArgv?: string[];
  /** g-660：`root-fingerprint` / `request-hook-poll` 原始参数（交由 core/cli/request-hook.ts 解析）。 */
  hookArgv?: string[];
  /** g-759：`care-migrate` 原始参数（交由 core/cli/care-migrate.ts 解析）。 */
  careArgv?: string[];
}

export interface ParseResult {
  args: ParsedArgs | null;
  error: ArgError | null;
}

/** 已知顶层命令（`goal` 为多子命令容器）。 */
export const TOP_LEVEL_COMMANDS = [
  "info", "status", "version", "goal", "sync", "claim", "submit", "serve", "open", "mcp",
  // g-660：纸条通道配套子命令（hook 零密钥轮询 + 本地 root 指纹）
  "root-fingerprint", "request-hook-poll", "care-migrate",
  // g-760：测试门禁凭证真实入口（已安装插件可调用的版本无关命令；参数原样转交同源实现）
  "test-gate-credential",
  // g-760 att-003：普通项目自动发现并一次配置测试门禁（公开配置工作流）
  "test-gate-config",
  "help",
] as const;
/** `goal` 的已知子命令。 */
export const GOAL_SUBCOMMANDS = ["list", "show"] as const;
/** `serve` 的已知动作（g-623；其余 token 一律作为服务选项原样转交）。 */
export const SERVE_ACTIONS = ["serve", "init", "status", "uninstall", "stop", "open"] as const;

/** 各命令接受的位置参数个数上限（不含子命令名）。 */
const MAX_POSITIONALS: Record<string, number> = {
  info: 0,
  status: 0,
  version: 0,
  sync: 0,
  claim: 1,
  submit: 1,
  serve: Number.POSITIVE_INFINITY,
  mcp: Number.POSITIVE_INFINITY,
  "request-hook-poll": Number.POSITIVE_INFINITY,
  help: 0,
  "goal list": 0,
  "goal show": 1,
};

function err(code: ArgError["code"], message: string): ParseResult {
  return { args: null, error: { code, message } };
}

/**
 * 解析 argv（不含 `node` 与脚本路径）。
 *
 * 选项语法：`--flag`、`--opt value`、`--opt=value`；短选项 `-h` / `-V` / `-a`。
 * 选项可出现在命令前后（`dsh-graph --root x goal list` 与 `dsh-graph goal list --root x` 等价）。
 */
export function parseArgs(argv: readonly string[]): ParseResult {
  const rawArgv = [...argv];
  const positionals: string[] = [];
  let root: string | null = null;
  let graphDirName: string | null = null;
  let json = false;
  let help = false;
  let version = false;
  let all = false;
  let full = false;
  let activeOnly = false;
  let target: string | null = null;
  let skipTests = false;
  let afterDoubleDash = false;

  // ── g-623：`serve` 走**独立**解析路径（服务选项由 core/service/serve.ts 解析，本解析器不解释）──
  // 必须在通用选项扫描之前判定：`--workspace` / `--state-dir` / `--port` / `--host` 等是服务选项，
  // 若先过通用扫描会被当成「未知选项」直接报用法错误。
  {
    if (argv[0] === 'open') {
      const parsed = parseArgs(['serve', 'open', ...argv.slice(1)]);
      if (parsed.args) parsed.args.command = 'open';
      return parsed;
    }
    const serveIdx = argv.indexOf("serve");
    if (serveIdx >= 0 && !argv.slice(0, serveIdx).includes("goal")) {
      const serveTail = [...argv.slice(serveIdx + 1)];
      if (serveTail.some((t) => t === "--help" || t === "-h")) {
        return {
          args: {
            command: "help", subcommand: "serve", positionals: [], root: null, json: false, help: true,
            version: false, all: false, full: false, activeOnly: false, target: null, skipTests: false,
            graphDirName: null,
          },
          error: null,
        };
      }
      const action = serveTail.find((t) => (SERVE_ACTIONS as readonly string[]).includes(t)) ?? "serve";
      return {
        args: {
          command: "serve",
          subcommand: action === "serve" ? null : action,
          positionals: serveTail.filter((t) => t !== action),
          root: null,
          json: false,
          help: false,
          version: false,
          all: false,
          full: false,
          activeOnly: false,
          target: null,
          skipTests: false,
          graphDirName: null,
          // 动作词必须**显式**传给服务（`serve` 是默认动作，不能靠 argv 自身推断）
          serveArgv: action === "serve" ? serveTail.filter((t) => t !== action) : [action, ...serveTail.filter((t) => t !== action)],
        },
        error: null,
      };
    }
  }

  // ── g-637：`mcp` 走**独立**解析路径（选项由 core/service/stdio-mcp.ts 解析）──
  // 跳过带取值标志（--root / --graph-dir-name / --target / --state-dir），只认第一个位置 token 为 "mcp"，
  // 避免把 `goal-graph --root mcp info` 里的路径值误判成 mcp 命令。
  {
    const VALUE_FLAGS = new Set(["--root", "--graph-dir-name", "--target", "--state-dir"]);
    let mcpIdx = -1;
    for (let i = 0; i < argv.length; i++) {
      const t = argv[i];
      if (t === "--") break;
      if (VALUE_FLAGS.has(t)) {
        i += 1;
        continue;
      }
      if (t.startsWith("-")) continue;
      if (t === "mcp") mcpIdx = i;
      break;
    }
    if (mcpIdx >= 0) {
      const mcpArgv = [...argv.slice(0, mcpIdx), ...argv.slice(mcpIdx + 1)];
      if (mcpArgv.some((t) => t === "--help" || t === "-h")) {
        return {
          args: {
            command: "help", subcommand: "mcp", positionals: [], root: null, json: false, help: true,
            version: false, all: false, full: false, activeOnly: false, target: null, skipTests: false,
            graphDirName: null,
          },
          error: null,
        };
      }
      return {
        args: {
          command: "mcp",
          subcommand: null,
          positionals: mcpArgv,
          root: null,
          json: false,
          help: false,
          version: false,
          all: false,
          full: false,
          activeOnly: false,
          target: null,
          skipTests: false,
          graphDirName: null,
          mcpArgv,
        },
        error: null,
      };
    }
  }

  // ── g-660：纸条通道两个子命令走**独立**解析路径（选项由 core/cli/request-hook.ts 解析）──
  // 原因同 serve/mcp：`--cwd` / `--url` / `--timeout-ms` / `--limit` 不是通用选项，
  // 若先过通用扫描会被当成「未知选项」直接报用法错误。这里只认**第一个位置 token**
  // （跳过带取值标志），避免把 `--root request-hook-poll info` 里的路径值误判成子命令。
  {
    const HOOK_SUBCOMMANDS = ["root-fingerprint", "request-hook-poll", "test-gate-credential", "test-gate-config"] as const;
    const VALUE_FLAGS = new Set(["--root", "--graph-dir-name", "--target", "--state-dir", "--cwd", "--url", "--timeout-ms", "--limit"]);
    let hookIdx = -1;
    for (let i = 0; i < argv.length; i++) {
      const t = argv[i];
      if (t === "--") break;
      if (VALUE_FLAGS.has(t)) {
        i += 1;
        continue;
      }
      if (t.startsWith("-")) continue;
      if ((HOOK_SUBCOMMANDS as readonly string[]).includes(t)) hookIdx = i;
      break;
    }
    if (hookIdx >= 0) {
      const command = argv[hookIdx];
      const tail = [...argv.slice(0, hookIdx), ...argv.slice(hookIdx + 1)];
      if (tail.some((t) => t === "--help" || t === "-h")) {
        return {
          args: {
            command: "help", subcommand: command, positionals: [], root: null, json: false, help: true,
            version: false, all: false, full: false, activeOnly: false, target: null, skipTests: false,
            graphDirName: null,
          },
          error: null,
        };
      }
      return {
        args: {
          command,
          subcommand: null,
          positionals: [],
          root: null,
          json: tail.includes("--json"),
          help: false,
          version: false,
          all: false,
          full: false,
          activeOnly: false,
          target: null,
          skipTests: false,
          graphDirName: null,
          hookArgv: tail,
        },
        error: null,
      };
    }
  }

  // ── g-759：care-migrate 走独立解析路径（选项由 care-migrate.ts 解析）──
  {
    const VALUE_FLAGS = new Set(["--root"]);
    let careIdx = -1;
    for (let i = 0; i < argv.length; i++) {
      const t = argv[i];
      if (t === "--") break;
      if (VALUE_FLAGS.has(t)) { i += 1; continue; }
      if (t.startsWith("-")) continue;
      if (t === "care-migrate") careIdx = i;
      break;
    }
    if (careIdx >= 0) {
      const tail = [...argv.slice(0, careIdx), ...argv.slice(careIdx + 1)];
      return {
        args: {
          command: "care-migrate",
          subcommand: null,
          positionals: [],
          root: null,
          json: tail.includes("--json"),
          help: tail.some((t) => t === "--help" || t === "-h"),
          version: false,
          all: false,
          full: false,
          activeOnly: false,
          target: null,
          skipTests: false,
          graphDirName: null,
          careArgv: tail,
        },
        error: null,
      };
    }
  }

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (afterDoubleDash) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }
    // `--target=<path>` 形态（g-315 sync）
    if (token.startsWith("--target=")) {
      const value = token.slice("--target=".length);
      if (value === "") return err("missing-value", "选项 --target 需要一个路径值（--target=<path>）");
      if (target !== null) return err("unexpected-argument", "选项 --target 只能给出一次");
      target = value;
      continue;
    }
    if (token === "--target") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("-")) {
        return err("missing-value", "选项 --target 需要一个路径值（用法：--target <path>）");
      }
      if (target !== null) return err("unexpected-argument", "选项 --target 只能给出一次");
      target = value;
      i++;
      continue;
    }
    // `--opt=value` 形态
    if (token.startsWith("--root=")) {
      const value = token.slice("--root=".length);
      if (value === "") return err("missing-value", "选项 --root 需要一个路径值（--root=<path>）");
      if (root !== null) return err("unexpected-argument", "选项 --root 只能给出一次");
      root = value;
      continue;
    }
    if (token === "--root") {
      const value = argv[i + 1];
      // 下一个 token 若形如选项，视为缺值（不把 `--json` 误当成路径）。
      if (value === undefined || value.startsWith("-")) {
        return err("missing-value", "选项 --root 需要一个路径值（用法：--root <path>）");
      }
      if (root !== null) return err("unexpected-argument", "选项 --root 只能给出一次");
      root = value;
      i++;
      continue;
    }
    if (token.startsWith("--graph-dir-name=")) {
      const value = token.slice("--graph-dir-name=".length);
      if (value.trim() === "") return err("missing-value", "选项 --graph-dir-name 需要一个目录名（--graph-dir-name=<name>）");
      if (graphDirName !== null) return err("unexpected-argument", "选项 --graph-dir-name 只能给出一次");
      graphDirName = value;
      continue;
    }
    if (token === "--graph-dir-name") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("-")) {
        return err("missing-value", "选项 --graph-dir-name 需要一个目录名（用法：--graph-dir-name <name>）");
      }
      if (graphDirName !== null) return err("unexpected-argument", "选项 --graph-dir-name 只能给出一次");
      graphDirName = value;
      i++;
      continue;
    }
    if (token === "--json") { json = true; continue; }
    if (token === "--all" || token === "-a") { all = true; continue; }
    if (token === "--full") { full = true; continue; }
    if (token === "--active-only") { activeOnly = true; continue; }
    if (token === "--skip-tests") { skipTests = true; continue; }
    if (token === "--help" || token === "-h") { help = true; continue; }
    if (token === "--version" || token === "-V") { version = true; continue; }

    if (token.startsWith("-") && token !== "-") {
      return err(
        "unknown-option",
        `未知选项：${token}（可用：--root、--graph-dir-name、--json、--all、--full、--active-only、--target、--skip-tests、--help、--version）`,
      );
    }
    positionals.push(token);
  }

  const [commandRaw, ...rest] = positionals;

  // 仅 `--version` / `--help` 而无命令：仍合法（`dsh-graph --version`）。
  if (commandRaw === undefined) {
    if (version || help) {
      return {
        args: {
          command: version ? "version" : "help",
          subcommand: null,
          positionals: [],
          root,
          json,
          help,
          version,
          all,
          full,
          activeOnly,
          target,
          skipTests,
          graphDirName,
        },
        error: null,
      };
    }
    return err("missing-command", `缺少命令（可用：${TOP_LEVEL_COMMANDS.join(" / ")}；运行 goal-graph help 查看说明）`);
  }

  if (!(TOP_LEVEL_COMMANDS as readonly string[]).includes(commandRaw)) {
    return err("unknown-command", `未知命令：${commandRaw}（可用：${TOP_LEVEL_COMMANDS.join(" / ")}）`);
  }

  const command: string = commandRaw;
  let subcommand: string | null = null;
  let tail = rest;
  if (command === "goal") {
    const sub = rest[0];
    if (sub === undefined) {
      // `dsh-graph goal` 无子命令但有 --help 时展示该组帮助，否则报缺参。
      if (help) {
        subcommand = null;
        tail = [];
      } else {
        return err("missing-argument", `缺少子命令：goal <${GOAL_SUBCOMMANDS.join("|")}>`);
      }
    } else {
      if (!(GOAL_SUBCOMMANDS as readonly string[]).includes(sub)) {
        return err("unknown-command", `未知子命令：goal ${sub}（可用：${GOAL_SUBCOMMANDS.join(" / ")}）`);
      }
      subcommand = sub;
      tail = rest.slice(1);
    }
  }

  // 选项与命令的适配（g-317）：`--skip-tests` 只适用于 submit，出现在其它命令上属于用法错误。
  if (command !== "submit" && skipTests) {
    return err("unexpected-argument", "选项 --skip-tests 只适用于 submit 命令");
  }

  // g-632 B：`--graph-dir-name` 与 `--root` 互斥（两者都在指定看板位置，同时给出即歧义）。
  if (graphDirName !== null && root !== null) {
    return err("unexpected-argument", "选项 --graph-dir-name 与 --root 不能同时给出（--root 已直接指定看板目录）");
  }

  // g-632 B：目录名本身先过越界校验（`..` / 绝对路径 / 空段一律用法错误，绝不进入解析）。
  if (graphDirName !== null) {
    try {
      graphDirName = assertGraphDirName(graphDirName);
    } catch (e) {
      return err("invalid-value", `选项 --graph-dir-name 非法：${(e as Error).message}`);
    }
    if (command === "sync") {
      return err("unexpected-argument", "选项 --graph-dir-name 不适用于 sync（sync 只写 workspace 根的两个受控区段）");
    }
  }

  // 选项与命令的适配（g-315）：sync 专属选项出现在其它命令上属于用法错误，不得被静默忽略。
  if (command !== "sync" && (full || activeOnly || target !== null)) {
    const used = [full ? "--full" : null, activeOnly ? "--active-only" : null, target !== null ? "--target" : null]
      .filter(Boolean)
      .join("、");
    return err("unexpected-argument", `选项 ${used} 只适用于 sync 命令`);
  }

  const key = subcommand ? `${command} ${subcommand}` : command;
  const max = MAX_POSITIONALS[key];
  if (max !== undefined && tail.length > max) {
    const extra = tail.slice(max).join(" ");
    return err(
      "unexpected-argument",
      `命令 ${key} 不接受多余参数：${extra}`,
    );
  }
  if (command === "goal" && subcommand === "show" && tail.length === 0) {
    return err("missing-argument", "命令 goal show 需要一个目标 ID（用法：goal-graph goal show <id>）");
  }
  // claim（g-316）：唯一写命令之一，必须显式给出目标 ID（不做任何「自动挑目标」的猜测）。
  if (command === "claim" && tail.length === 0) {
    return err("missing-argument", "命令 claim 需要一个目标 ID（用法：goal-graph claim <goal-id>）");
  }
  // submit（g-317）：**允许省略** goal-id —— 省略时从「唯一在途目标」推断（多个/没有 ⇒ 在
  // submit.ts 里报错并列候选，不猜）。这里只拒绝「给多了」。
  if (command === "submit" && tail.length > 0 && tail[0].trim() === "") {
    return err("missing-argument", "命令 submit 的目标 ID 不能为空串（用法：goal-graph submit [goal-id]）");
  }

  return {
    args: {
      command,
      subcommand,
      positionals: tail,
      root,
      json,
      help,
      version,
      all,
      full,
      activeOnly,
      target,
      skipTests,
      graphDirName,
    },
    error: null,
  };
}
