/**
 * dsh-graph 命令分派（g-314 / g-315）：把已解析的参数映射到命令执行，并把结果写成人类可读或 JSON。
 *
 * 退出码约定（判据 4）：
 * - `0` 成功；
 * - `1` 运行期失败（非工作区 / 未初始化 / 目标不存在 / 损坏配置 / 非法路径）；
 * - `2` 用法错误（未知命令、未知选项、缺参、多余参数）。
 *
 * 零副作用（默认命令）：`info` / `status` / `goal list` / `goal show` / `version` 全部只读
 * （不 init、不记事件、不建目录）。
 *
 * 会写文件的命令只有两个：
 * - `sync`（g-315）只写 workspace 根的 `.claude/CLAUDE.md` 与 `AGENTS.md` 的受控区段，
 *   **从不**写 `.dsh-graph`（写入实现见 `sync.ts`：先全部规划、后原子落地）；
 * - `claim`（g-316）只经 core 的 `transition` 迁移目标状态
 *   （事件先行 + 锁 + 锁内重读），并把轻量任务单打到 stdout（实现见 `claim.ts`）；
 * - `submit`（g-317）同样只经 core 的 `transition` + `requestAcceptReview` 写看板：
 *   先跑全量自检门禁与 Git 统计，再把目标推进到 `review`（实现见 `submit.ts`）。
 */
import { parseArgs, type ParsedArgs } from "./args.ts";
import { locateGraphRoot, LocateError } from "./locate.ts";
// 冷启动纪律（判据 2）：`info` 只依赖轻量 health.ts（模块图 = node 内置 + core/root），
// `diagnostics.ts` 会连带 ops.ts + yaml（实测约 40~65ms）⇒ 对它用**动态 import**，
// 只在 status/goal 命令真正需要时才加载，避免 info/version 白付这份成本。
import { collectHealth } from "./health.ts";

/** CLI 版本：与仓库 host 包版本同源（由调用方注入，避免在 core 里硬编码第二份版本号）。 */
export interface CliContext {
  /** 版本号字符串（package.json 的 version）。 */
  version: string;
  /** 进程 cwd（默认 process.cwd()，单测可注入）。 */
  cwd?: string;
  /** stdout 写入器（单测注入以捕获输出）。 */
  write?: (text: string) => void;
  /** stderr 写入器。 */
  writeError?: (text: string) => void;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;

const HELP_TEXT = `goal-graph — 轻量目标看板命令行（默认只读；写命令只有 sync / claim / submit）

用法：
  goal-graph <命令> [选项]

命令：
  info             环境自检：Node 版本、graph root、初始化状态、关键文件可读性
  status           看板状态：目标数、事件数、最近事件、规则库版本、问题列表
  goal list        列出目标（默认不含归档；--all 含归档）
  goal show <id>   显示单个目标（含正文）
  sync             把常驻硬性事实与目标概览投影到 .claude/CLAUDE.md 与 AGENTS.md 的受控区段
  care-migrate [--dry-run|--apply|--rollback]  关照载荷迁移：旧 events 内联 care_state → 独立快照（--json 机器输出）
  claim <goal-id>  认领目标：把状态推进到 in_progress 并输出轻量任务单（目标 + 判据 + 边界）
  submit [goal-id] 提交：跑全量自检门禁 + Git 变更统计，把目标推进到 review 并写 review.requested
  open [...]       打开当前项目已登录看板（90秒一次性链接，自动302清理URL；可 --state-dir <实例目录>）
  serve [...]      独立本地只读服务（Web App + Web API + localhost MCP）：init / status / uninstall / serve
  mcp [...]        零配置 stdio MCP 服务（自启内嵌 Web 共享权威时默认 44 个工具 = 11 只读 + 31 写 + 2 纸条，复用他人 Web 或 --no-web 为 42；--read-only 只读面 12 / 11 + 按工作区自动起/复用本地 Web 看板）
  root-fingerprint 打印当前工作区规范化 graphRoot 的 16 位指纹（--cwd <dir> 指定目录）
  request-hook-poll 零密钥索取已验待办纸条摘要（hook 用；错误只写 stderr，非零退出）
  test-gate-credential 随包测试门禁凭证真实入口（透传同源实现：--root/--goal/--attempt/--role/--project）
  test-gate-config 自动发现并一次配置普通项目测试门禁（--root <看板根> [--project <候选/项目目录>] [--json]）
  version          显示 goal-graph 版本
  help             显示本帮助

选项：
  --root <path>    显式指定 graph root（绝对路径，或相对当前目录的路径）
  --graph-dir-name <name>
                   核心资料目录名（项目级自定义；默认 .dsh-graph，可含子目录如 boards/main）。
                   与 --root 互斥；只影响定位，不改变解析语义（worktree 归一/symlink 拒收不变）
  --json           机器可读 JSON 输出
  --all, -a        goal list 包含归档目标
  --full           sync 不折叠目标列表（默认单次最多列 40 个）
  --active-only    sync 跳过终态目标（delivered）
  --target <path>  sync 只写其一：.claude/CLAUDE.md 或 AGENTS.md
  --skip-tests     submit 跳过自检（**默认关闭**；显式使用即以非零退出并标注「未验证」）
  --help, -h       显示帮助
  --version, -V    显示版本

路径定位：
  默认从当前目录向上查找 .dsh-graph（可用 --graph-dir-name 改成项目自己的目录名）；
  找不到即报「非工作区」并非零退出，不会回落到用户全局配置（$DSH_HOME / ~/.dsh）。

退出码：
  0 成功 / 1 运行期失败（非工作区、未初始化、目标不存在、损坏配置、sync/claim/submit 的可判定失败） / 2 用法错误

sync（g-315）：
  把 .dsh-graph 的 standing 常驻记忆（稳定前缀）与未发布版本目标概览（动态段）投影到
  workspace 根的 .claude/CLAUDE.md 与 AGENTS.md 的受控区段（<!-- dsh-graph:sync:begin/end -->）。
  区段外字节级不动；无标记时追加到末尾；无变更不写；有变更原子写；失败不写任何文件。

serve（g-623 / g-632）：
  独立本地服务：**同一进程**同时提供 Web 静态入口（/）、Web API（/api/…）与 localhost MCP
  endpoint（POST /mcp）。**默认只读**：只注册只读查询与安全附件引用，没有任何写/执行/人工审批路由。
  写模式（g-632 A）：仅由服务端显式 serve --allow-write（或 serve init --allow-write）开启，
  写进服务私有运行配置，serve status 可查并写开关审计；**请求参数永远不能开启它**
  （allowWrite / writeMode / mode 等在认证层按保留参数拒绝）。开启后 MCP 增加执行类写工具
  （创建目标/登记判据/迁移非 delivered 状态/卡片/附件/记忆/设置等，actor 固定 mcp:local-service），
  但 graph_resolve_accept、transition → delivered、graph_claim_supervisor、graph_start_attempt
  **仍 fail-closed**（人工裁决与主管身份/执行派发保留给本地 GUI 与宿主会话）。
  核心资料目录名（g-632 B）：serve init --root <绝对 ws> --graph-dir-name board-a（默认 .dsh-graph）；
  服务侧始终使用显式绝对路径，绝不从 cwd 猜。
  只绑定数值回环 127.0.0.1（拒绝 0.0.0.0 / :: / LAN / 主机名），每个请求校验实际 peer、Host
  与 Origin；MCP 每请求先验 token 再解析业务，token 只经 Authorization: Bearer 传递。
  graphRoot（--root，只读看板）与 executionWorkspace（--workspace，执行目录）**显式分离**。
  未初始化看板只报 E_NOT_INITIALIZED，**不**自动 init/claim。
  动作：serve init（首次显式初始化：生成 ≥256bit token + 私有凭据 0600 + 运行配置）、
  serve（前台启动，Ctrl-C 停止）、serve status（只读状态）、serve uninstall
  （只删本服务自有凭据与运行配置，graph 数据不动）。CLI 不承载 Web UI，也不托管后台服务。
  serve --open：启动后自动签发90秒一次性链接并打开系统浏览器；仅 /auth/bootstrap 消费并302至 /。
  open：复用当前项目 MCP 启动的看板；open --state-dir <实例目录> 打开显式 serve 实例。
  不输出一次性链接或长期凭据；浏览器启动失败可重试 open，不得用 MCP Bearer 代替人工会话。

mcp（g-637）：
  面向 Claude Code / Codex / OpenCode 等外部宿主的零配置 JSON-RPC over stdio 入口：
  goal-graph mcp [--root <path>] [--graph-dir-name <name>] [--state-dir <abs>] [--read-only] [--no-web]
  · 基于当前工作区自动定位看板，与 serve 100% 复用同一 MCP 工具注册表与安全门禁；
  · 默认开启执行类写工具（默认 43 工具 = 11 只读 + 32 写，固定 actor=mcp:local-service）；传 --read-only 切回只读（11 工具）；工作区显式开启 modules.request_notes 后，自启内嵌 Web 共享权威时另加 2 个纸条工具（写 45 / 只读 12），复用他人 Web 或 --no-web 时仍为 43 / 11；
  · Human Gate（graph_resolve_accept / transition→delivered / graph_claim_supervisor / graph_start_attempt）
    与保留参数拒绝（actor/owner/human/approval/allowWrite/writeMode/mode）始终 fail-closed；
  · 未传 --no-web 时按工作区自动检查/复用或以 127.0.0.1:0 自动分配空闲端口启动本地 Web 看板（多工作区零端口冲突），
    stdio 关闭时自动释放自启服务、不留僵尸进程；stdout 严格仅输出 JSON-RPC 响应，诊断日志仅走 stderr。

root-fingerprint / request-hook-poll（g-660）：
  纸条通道（待办意图）配套子命令，与 core/requests.ts、服务侧、MCP 工具侧**同一指纹算法**。
  root-fingerprint [--cwd <dir>] [--root <path>] [--graph-dir-name <name>] [--json]
    · 输出一行 16 位小写 hex（sha256(canonicalGraphRoot)[0..16]）；错误只写 stderr 并非零退出。
  request-hook-poll [--cwd <dir>] [--url http://127.0.0.1:<port>] [--limit 1..20] [--timeout-ms <n>] [--no-log]
    · **零密钥**：只读环境变量 GOAL_GRAPH_MCP_TOKEN / GOAL_GRAPH_SERVE_URL，绝不触碰 requests/ 文件；
    · 本地独立计算 expected_root_fp 后向同一 serve 权威索取**已校验**待办摘要；
    · **错误绝不注入 stdout**（只写 stderr + 可选日志），stdout 仅在 200 且结构合法时输出摘要；
    · 退出码：0 正常（无待办时 stdout 为空）/ 2 用法错误 / 10 本地无法算指纹 / 11 未授权 /
      12 root 不同源 / 13 服务不可达 / 14 其他 HTTP 错误 / 15 响应结构非法 / 16 缺 token。

claim（g-316）：
  唯一会写看板的命令。读取目标元信息与「质量判据」小节，经 core 状态机把
  planning / collecting / ready 推进到 in_progress（事件先行：先写 events.jsonl 再写目标文件），
  然后把「目标 + 判据清单 + 边界提示」的轻量任务单打到 stdout（--json 给结构化版本）。
  （解析一律经 core 的公开入口，CLI 不自行解析目标文件格式。）
  已是 in_progress ⇒ 幂等成功（不写事件）。目标不存在 / 无判据 / 判据未确认 / 状态不允许 /
  损坏 goal.md / 非工作区 / 只读目录 / 并发认领 ⇒ 非零退出且零副作用。claim 不派发子代理、不建 attempt 目录。

submit（g-317）：
  写命令链最后一环。省略 goal-id 时从**唯一在途目标**（状态 in_progress）推断；多个或没有即报错
  并列出候选（不猜）。随后依次：跑 node scripts/run-tests.mjs 全量自检门禁（**只看它的退出码**，
  不是 node --test 的原始退出码 —— 后者无法区分 skip/todo/cancelled 伪绿）、收集 Git 变更统计
  （git diff --numstat HEAD 含暂存 + git ls-files --others 未跟踪；口径详见 docs/dsh-graph-guide.md），
  然后经 core 状态机把目标推进到 review：**review.requested（含机器证据摘要）先行、goal.transition 后行**。
  已在 review ⇒ 幂等命中（退出 0，不写任何事件）。任一步阻断 ⇒ 非零退出且看板状态与事件零改动。
`;

function emit(out: string[], text: string): void {
  out.push(text);
}

function usageError(message: string): RunResult {
  return {
    exitCode: EXIT_USAGE,
    stdout: "",
    stderr: `goal-graph: ${message}\n运行 goal-graph help 查看用法。\n`,
  };
}

function failure(message: string): RunResult {
  return { exitCode: EXIT_FAILURE, stdout: "", stderr: `goal-graph: ${message}\n` };
}/**
 * 与 {@link failure} 等价、但**不复制同一行字面量**的失败出口。
 *
 * 为什么需要它（g-317 实测）：g-314/g-316 的反向变异把 failure() 的那行
 * `return { exitCode: EXIT_FAILURE, … }` 当作「恰命中 1 处」的锚点；任何新命令再抄一遍
 * 同一行，都会让那两个既有变异对照因「锚点命中 2 处」而红。故新命令一律走本出口。
 */
function submitFailure(message: string): RunResult {
  return failure(message);
}

function jsonOut(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** 执行一次 CLI 调用：无副作用（除调用方给定的写入器）。命令需要看板汇总时才加载 diagnostics。 */
export async function runCli(argv: readonly string[], ctx: CliContext): Promise<RunResult> {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    // `--help` 出现在某命令之后但仍属用法错误时，帮助优先（避免 --help 被错误信息淹没）。
    if (argv.includes("--help") || argv.includes("-h")) {
      return { exitCode: EXIT_OK, stdout: HELP_TEXT, stderr: "" };
    }
    return usageError(parsed.error.message);
  }
  const args = parsed.args as ParsedArgs;

  if (args.help) return { exitCode: EXIT_OK, stdout: HELP_TEXT, stderr: "" };
  if (args.command === "help") return { exitCode: EXIT_OK, stdout: HELP_TEXT, stderr: "" };
  if (args.command === "version" || args.version) {
    if (args.json) {
      return { exitCode: EXIT_OK, stdout: jsonOut({ version: ctx.version, node: process.version }), stderr: "" };
    }
    return { exitCode: EXIT_OK, stdout: `goal-graph ${ctx.version} (node ${process.version})\n`, stderr: "" };
  }

  // g-623：`serve` **不**承担 UI、也**不**承担服务生命周期托管 —— 它只把 argv 交给独立服务模块
  // 执行一次显式动作（init/status/uninstall/serve 前台），因此不参与 graph root 定位，
  // 也不读 `--root` 的既有语义（服务用显式 `--graph-root`/`--workspace`，见 serve.ts）。
  if (args.command === "serve" || args.command === 'open') {
    const { runServeCommand } = await import("../service/serve.ts");
    const out: string[] = [];
    const err: string[] = [];
    const exitCode = await runServeCommand((args as any).serveArgv ?? [], {
      out: (s) => void out.push(s),
      err: (s) => void err.push(s),
    });
    return { exitCode, stdout: out.join(""), stderr: err.join("") };
  }

  // g-637：`mcp` 走独立 stdio MCP 传输模块（动态加载，保持 info/version 冷启动成本不变，
  // 且不让 core/cli/ 引入 server.ts / web-app.ts）。
  if (args.command === "mcp") {
    const { runMcpCommand } = await import("../service/stdio-mcp.ts");
    const exitCode = await runMcpCommand((args as any).mcpArgv ?? [], {
      cwd: ctx.cwd,
      writeOut: ctx.write,
      writeErr: ctx.writeError,
    });
    return { exitCode, stdout: "", stderr: "" };
  }

  // g-660：纸条通道配套子命令。两者都**不**参与通用 graph root 定位：
  // `root-fingerprint` 自己接受 `--cwd`（hook 用例必须能对任意目录求值），
  // `request-hook-poll` 由 request-hook.ts 解析 `--cwd/--url/--limit/--timeout-ms`。
  if (args.command === "root-fingerprint") {
    const { runRootFingerprintCommand } = await import("./request-hook.ts");
    const out: string[] = [];
    const err: string[] = [];
    const exitCode = runRootFingerprintCommand((args as any).hookArgv ?? [], {
      write: (s) => void out.push(s),
      writeError: (s) => void err.push(s),
    });
    return { exitCode, stdout: out.join(""), stderr: err.join("") };
  }

  if (args.command === "care-migrate") {
    const { runCareMigrateCommand } = await import("./care-migrate.ts");
    const exitCode = runCareMigrateCommand(args.careArgv ?? [], { write: ctx.write ?? ((t) => process.stdout.write(t)), writeError: ctx.writeError ?? ((t) => process.stderr.write(t)) });
    return { exitCode, stdout: "", stderr: "" };
  }

  if (args.command === "request-hook-poll") {
    const { runRequestHookPollCommand } = await import("./request-hook.ts");
    const out: string[] = [];
    const err: string[] = [];
    const exitCode = await runRequestHookPollCommand((args as any).hookArgv ?? [], {
      write: (s) => void out.push(s),
      writeError: (s) => void err.push(s),
    });
    return { exitCode, stdout: out.join(""), stderr: err.join("") };
  }

  // g-760：`test-gate-credential` 是随包测试门禁凭证真实入口的**版本无关命令形态**
  //（`goal-graph test-gate-credential --root <看板根> --goal <目标> --attempt <att> ...`）。
  // 参数原样转交同源实现（core/test-gate-credential.mjs），本 CLI 不解析门禁参数；
  // 找不到同包实现（如包不完整）时 fail-closed 非零退出，不编造凭证。
  if (args.command === "test-gate-credential") {
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { spawnSync } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const here = join(fileURLToPath(import.meta.url), "..");
    const impl = join(here, "..", "test-gate-credential.mjs");
    if (!existsSync(impl)) {
      return failure(`找不到随包测试门禁凭证实现：${impl}（安装包不完整，请重新安装 dsh-graph / goal-graph 包）`);
    }
    const r = spawnSync(process.execPath, [impl, ...((args as any).hookArgv ?? [])], { stdio: "inherit" });
    return { exitCode: typeof r.status === "number" ? r.status : 1, stdout: "", stderr: "" };
  }

  // g-760 att-003：`test-gate-config`（公开配置工作流）——普通项目自动发现并一次配置测试门禁：
  // 已有正确 test_gate / Graph tier-manifest 原样保留；优先项目已有测试入口（package.json scripts.test
  // 为 node --test）；普通 Node 且 node --test 可用且 Node 默认发现集非空 ⇒ 写入 test 层并记录
  // project.config_set；无法确定/不支持时明确提示所需配置、不伪造。`--project` 可指向候选/项目目录。
  if (args.command === "test-gate-config") {
    const { autoConfigureTestGate } = await import("../ops.ts");
    const tail = (args as any).hookArgv ?? [];
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    let rootArg = args.root ?? null;
    let projectArg: string | null = null;
    let actor = "human:cli";
    let asJson = args.json;
    for (let i = 0; i < tail.length; i++) {
      const t = tail[i];
      if (t === "--root") rootArg = tail[++i] ?? null;
      else if (t.startsWith("--root=")) rootArg = t.slice(7);
      else if (t === "--project") projectArg = tail[++i] ?? null;
      else if (t.startsWith("--project=")) projectArg = t.slice(10);
      else if (t === "--actor") actor = tail[++i] ?? actor;
      else if (t.startsWith("--actor=")) actor = t.slice(8);
      else if (t === "--json") asJson = true;
      else if (t === "--help" || t === "-h") {
        const usage = "用法：goal-graph test-gate-config --root <看板根 .dsh-graph> [--project <候选/项目目录>] [--actor <actor>] [--json]\n";
        return { exitCode: 0, stdout: usage, stderr: "" };
      }
    }
    if (!rootArg) return failure("缺少 --root <看板根 .dsh-graph>（或设置 DSH_GRAPH_ROOT）");
    const { resolve, dirname, basename } = await import("node:path");
    const root = resolve(rootArg);
    const projectDir = projectArg ? resolve(projectArg) : resolve(dirname(root));
    // `--root` 必须指向看板根：名为 `.dsh-graph` 的目录，或已含 `.dsh-graph/project.yaml` 的看板目录
    // （拒绝把任意路径/项目根当作看板根）。
    const looksLikeBoard = basename(root) === ".dsh-graph" || existsSync(join(root, "project.yaml"));
    if (!looksLikeBoard) {
      return failure(`找不到看板根（--root 必须是名为 .dsh-graph 的目录或含 project.yaml 的看板目录）：${root}`);
    }
    const res = autoConfigureTestGate(root, {
      actor: actor.startsWith("agent:") || actor.startsWith("human:") || actor.startsWith("system:") ? actor : `human:${actor}`,
      projectDir,
    });
    if (asJson) return { exitCode: res.configured ? 0 : 2, stdout: JSON.stringify(res, null, 2) + "\n", stderr: res.hint ? res.hint + "\n" : "" };
    const lines = [
      res.configured
        ? (res.written
          ? `已自动配置 test_gate（level=${res.level}，test_commands=${res.command ?? "?"}），已记录 project.config_set`
          : `已有可用门禁配置（level=${res.level ?? "?"}，command=${res.command ?? "?"}），原样保留`)
        : `未能自动配置测试门禁`,
      `原因：${res.reason}`,
    ];
    if (res.hint) lines.push(`提示：${res.hint}`);
    return { exitCode: res.configured ? 0 : 2, stdout: lines.join("\n") + "\n", stderr: "" };
  }

  // 其余命令都需要定位 graph root。
  let located;
  try {
    // g-632 B：`--graph-dir-name` 决定「向上查找哪个目录名」以及 `--root <ws>` 时的补齐名。
    located = locateGraphRoot({ cwd: ctx.cwd, root: args.root, dirName: args.graphDirName });
  } catch (e) {
    if (e instanceof LocateError) return failure(e.message);
    return failure((e as Error).message);
  }

  const common = { root: located.root, workspace: located.workspace, mode: located.mode };
  const warnLine = located.warning ? `警告：${located.warning}\n` : "";

  if (args.command === "info") {
    const health = collectHealth(common);
    if (args.json) {
      return {
        exitCode: EXIT_OK,
        stdout: jsonOut({ ...health, explicitRoot: located.explicit, warning: located.warning ?? null }),
        stderr: warnLine,
      };
    }
    const out: string[] = [];
    emit(out, `node:            ${health.nodeVersion}`);
    emit(out, `graph root:      ${health.root}${located.explicit ? "（--root 显式指定）" : ""}`);
    emit(out, `workspace:       ${health.workspace}（mode=${health.mode}）`);
    emit(out, `initialized:     ${health.initialized ? "yes" : "no（未初始化：缺少 events.jsonl）"}`);
    emit(out, "文件：");
    for (const f of health.files) {
      const state = !f.exists ? "缺失（缺省）" : f.readable ? "可读" : `不可读：${f.error ?? "未知原因"}`;
      emit(out, `  ${f.path.padEnd(16)}${state}`);
    }
    if (located.warning) emit(out, `警告：${located.warning}`);
    return { exitCode: EXIT_OK, stdout: `${out.join("\n")}\n`, stderr: "" };
  }

  if (args.command === "status") {
    const { collectStatus } = await import("./diagnostics.ts");
    const status = await collectStatus(common);
    if (args.json) {
      return {
        exitCode: EXIT_OK,
        stdout: jsonOut({ ...status, explicitRoot: located.explicit, warning: located.warning ?? null }),
        stderr: warnLine,
      };
    }
    const out: string[] = [];
    emit(out, `graph root:      ${status.root}${located.explicit ? "（--root 显式指定）" : ""}`);
    emit(out, `initialized:     ${status.initialized ? "yes" : "no（未初始化：缺少 events.jsonl）"}`);
    emit(out, `目标数:          ${status.goalCount}（含归档 ${status.goalCountWithArchived}）`);
    emit(out, `事件数:          ${status.eventCount}`);
    emit(out, `最近事件:        ${status.lastEvent ? `${status.lastEvent} @ ${status.lastEventTs}` : "（无）"}`);
    emit(out, `规则库版本:      ${status.rulesVersion ?? "（无）"}`);
    emit(out, `project.yaml:    ${status.projectConfigOk ? "可解析" : "不可解析（损坏）"}`);
    if (status.problems.length > 0) {
      emit(out, "问题：");
      for (const p of status.problems) emit(out, `  - ${p}`);
    }
    if (status.notices.length > 0) {
      // g-630：索引失效/退回全量校验等**告警**（不致命，但仍须如实显示）。
      emit(out, "告警：");
      for (const n of status.notices) emit(out, `  - ${n}`);
    }
    if (located.warning) emit(out, `警告：${located.warning}`);
    // 损坏配置不致命（仍能诊断），但必须以非零退出提示运维：判据 4 要求「损坏配置可读非零退出」。
    const damaged = status.problems.length > 0 || !status.initialized;
    return { exitCode: damaged ? EXIT_FAILURE : EXIT_OK, stdout: `${out.join("\n")}\n`, stderr: warnLine };
  }

  if (args.command === "sync") {
    return runSyncCommand(located, args, ctx.cwd ?? process.cwd());
  }

  if (args.command === "claim") {
    return runClaimCommand(located, args);
  }

  if (args.command === "submit") {
    return runSubmitCommand(located, args, ctx.cwd ?? process.cwd());
  }

  if (args.command === "goal" && args.subcommand === "list") {
    const { listGoals } = await import("./diagnostics.ts");
    const { goals, problems } = listGoals({ root: located.root, includeArchived: args.all });
    if (args.json) {
      const body = jsonOut({ root: located.root, goals, problems });
      return { exitCode: problems.length > 0 ? EXIT_FAILURE : EXIT_OK, stdout: body, stderr: warnLine };
    }
    if (goals.length === 0 && problems.length === 0) {
      return { exitCode: EXIT_OK, stdout: "（没有目标）\n", stderr: warnLine };
    }
    const out: string[] = [];
    for (const g of goals) {
      const ver = g.version ? ` @${g.version}` : "";
      emit(out, `${g.id}\t${g.status}\t${g.type}${ver}\t${g.title}`);
    }
    for (const p of problems) emit(out, `问题：${p}`);
    return {
      exitCode: problems.length > 0 ? EXIT_FAILURE : EXIT_OK,
      stdout: `${out.join("\n")}\n`,
      stderr: warnLine,
    };
  }

  if (args.command === "goal" && args.subcommand === "show") {
    const id = args.positionals[0];
    try {
      const { showGoal } = await import("./diagnostics.ts");
      const { goal } = showGoal({ root: located.root, id });
      if (args.json) {
        return { exitCode: EXIT_OK, stdout: jsonOut({ root: located.root, goal }), stderr: warnLine };
      }
      const out: string[] = [];
      emit(out, `id:       ${goal.id}`);
      emit(out, `title:    ${goal.title}`);
      emit(out, `status:   ${goal.status}`);
      emit(out, `type:     ${goal.type}`);
      emit(out, `version:  ${goal.version ?? "（无）"}`);
      emit(out, `file:     ${goal.file}`);
      emit(out, "");
      emit(out, goal.body.trimEnd());
      return { exitCode: EXIT_OK, stdout: `${out.join("\n")}\n`, stderr: warnLine };
    } catch (e) {
      // findGoalFile / loadGoal 的错误（目标不存在、frontmatter 损坏）都已是可读中文文案。
      return failure(`goal show ${id} 失败：${(e as Error).message}`);
    }
  }

  // 理论不可达（parseArgs 已穷举）；保底仍给非零用法错误，绝不静默成功。
  return usageError(`未实现的分派：${args.command ?? ""} ${args.subcommand ?? ""}`.trim());
}

/**
 * `dsh-graph sync`（g-315）：把 `.dsh-graph` 投影写入 workspace 根的两个受控区段。
 *
 * 输出口径：
 * - 每个目标一行状态：`written`（已更新）/ `unchanged`（无变更、未写，mtime 不变）/ `error`；
 * - `--json` 给机器可读版本（含 `prefix_sha256`，用于断言前缀跨次稳定）；
 * - 任一可判定失败（损坏记忆/事件流、目标目录只读、目标不可读、标记畸形）⇒ exit 1 且**不写任何文件**；
 * - 用法问题（`--target` 值非法）⇒ exit 2。
 */
async function runSyncCommand(
  located: { root: string; warning?: string; explicit: boolean },
  args: ParsedArgs,
  invokedWorkspace: string,
): Promise<RunResult> {
  // sync 是本 CLI 唯一会写文件的命令 ⇒ 动态加载，保持 info/version 的冷启动成本不变。
  const mod = await import("./sync.ts");
  const closedStates = args.activeOnly ? ["delivered"] : undefined;
  let plan;
  try {
    plan = mod.planSync(located.root, {
      targets: args.target,
      full: args.full,
      closedStates,
      invokedWorkspace,
    });
  } catch (e) {
    if (e instanceof mod.SyncError) {
      return usageError(e.message);
    }
    throw e;
  }
  const result = mod.applySync(plan);

  const isUsageProblem = (p: { code: string }) => p.code === "bad-option";
  if (result.problems.some(isUsageProblem)) {
    return usageError(result.problems.filter(isUsageProblem).map((p) => p.message).join("；"));
  }
  const failures = result.problems;
  const warnLine = located.warning ? `警告：${located.warning}\n` : "";

  if (args.json) {
    const body = {
      root: result.root,
      workspace: result.workspace,
      ok: failures.length === 0,
      changed: result.changedCount,
      written: result.written.map((t) => t.rel),
      unchanged: result.skipped.map((t) => t.rel),
      targets: result.targets.map((t) => ({ path: t.rel, found_block: t.rendered.found, changed: t.changed })),
      // 稳定前缀（A 段）的 sha256：两次运行相等即「前缀跨次字节稳定」的机器可读证据。
      prefix_sha256: mod.hashOf(mod.extractStablePrefix(result.block ?? "") ?? ""),
      problems: failures.map((p) => ({ code: p.code, message: p.message })),
    };
    return {
      exitCode: failures.length > 0 ? EXIT_FAILURE : EXIT_OK,
      stdout: jsonOut(body),
      stderr: warnLine,
    };
  }

  const out: string[] = [];
  for (const t of result.targets) {
    const state = failures.length > 0 ? "skipped（失败，未写）" : t.changed ? "written" : "unchanged（无变更，未写）";
    const mode = t.rendered.found ? "替换受控区段" : t.existing === null ? "新建文件" : "无标记 ⇒ 追加区段";
    emit(out, `${t.rel}\t${state}\t${mode}`);
  }
  if (failures.length > 0) {
    for (const p of failures) emit(out, `错误：${p.message}`);
    return { exitCode: EXIT_FAILURE, stdout: `${out.join("\n")}\n`, stderr: warnLine };
  }
  return { exitCode: EXIT_OK, stdout: `${out.join("\n")}\n`, stderr: warnLine };
}

/**
 * `dsh-graph claim <goal-id>`（g-316）：认领目标 + 输出轻量任务单。
 *
 * 输出口径：
 * - 成功（含 in_progress 幂等命中）⇒ exit 0；人类可读任务单写 stdout，`--json` 给结构化版本；
 * - 失败（目标不存在 / 无或空判据 / 判据未确认 / 状态不允许 / 损坏 goal.md / 非工作区 /
 *   只读目录 / 并发认领）⇒ exit 1 且**零副作用**（所有判定都早于任何写入）；
 * - 缺目标 ID ⇒ exit 2（由参数解析给出）。
 *
 * 写路径唯一：`claim.ts` 只调 core 的 `transition`（事件先行 + 锁 + 锁内重读），本层不写任何文件。
 */
async function runClaimCommand(
  located: { root: string; warning?: string; explicit: boolean },
  args: ParsedArgs,
): Promise<RunResult> {
  // claim 会连带 core 的 ops/状态机 ⇒ 动态加载，保持 info/version 冷启动成本不变。
  const mod = await import("./claim.ts");
  const id = args.positionals[0];
  const warnLine = located.warning ? `警告：${located.warning}\n` : "";
  let result: import("./claim.ts").ClaimResult;
  try {
    result = mod.claimGoal({ root: located.root, id, actor: CLAIM_ACTOR });
  } catch (e) {
    if (e instanceof mod.ClaimError) {
      // 事件先行语义：persist 阶段失败时事件已落盘 —— 必须如实说明，不能让用户以为零写入。
      const tail = e.eventsWritten ? "（注意：事件已先行落盘，重试同一命令即可收敛）" : "";
      return failure(`claim ${id} 失败：${e.message}${tail}`);
    }
    return failure(`claim ${id} 失败：${(e as Error).message}`);
  }

  if (args.json) {
    return {
      exitCode: EXIT_OK,
      stdout: jsonOut({ root: located.root, ...result }),
      stderr: warnLine,
    };
  }
  return { exitCode: EXIT_OK, stdout: mod.renderClaimSheet(result), stderr: warnLine };
}

/** claim 写入事件时的 actor 标识（与看板其它 CLI 动作一致：显式标明来源是可审计的前提）。 */
const CLAIM_ACTOR = "cli:goal-graph claim";

/**
 * `dsh-graph submit [goal-id]`（g-317）：自检 + Git 统计 → 推进到 review。
 *
 * 输出口径（退出码表见 `docs/dsh-graph-guide.md`）：
 * - 成功（含已在 review 的幂等命中）⇒ exit 0；`--json` 给稳定结构的机器可读结果；
 * - 自检阻断 / 目标不存在 / 状态不允许 / 重复推断歧义 / 损坏 goal.md / 非工作区 / 只读目录
 *   ⇒ exit 1 且**看板状态与事件零改动**；
 * - `--skip-tests` 显式降级 ⇒ 照常迁移但 exit 1、简报与 `--json` 标注「未验证」（绝不伪装成通过）；
 * - 用法问题（多余参数、`--skip-tests` 用在别的命令）⇒ exit 2（由参数解析给出）。
 *
 * 写路径唯一：`submit.ts` 只调 core 的 `requestAcceptReview` + `transition`，本层不写任何文件。
 */
async function runSubmitCommand(
  located: { root: string; workspace: string; warning?: string; explicit: boolean },
  args: ParsedArgs,
  invokedWorkspace: string,
): Promise<RunResult> {
  // submit 会连带 core 的 ops/状态机 + 子进程 ⇒ 动态加载，保持 info/version 冷启动成本不变。
  const mod = await import("./submit.ts");
  const warnLine = located.warning ? `警告：${located.warning}\n` : "";
  const id = args.positionals.length > 0 ? args.positionals[0] : null;
  try {
    const result = await mod.submitGoal({
      root: located.root,
      // 自检与 Git 统计都在**调用者真正所在的工作区**里跑（`cd sub && dsh-graph submit` 时
      // 往上找到的 workspace 可能不是仓库根；这里以调用 cwd 为准，保证跑的是同一份代码）。
      workspace: invokedWorkspace,
      id,
      actor: SUBMIT_ACTOR,
      skipTests: args.skipTests,
    });
    const exitCode = result.unverified ? EXIT_FAILURE : EXIT_OK;
    // 未验证告警：`--json` 与人类输出**都**要发（脚本消费 JSON 时同样必须被告知「未验证」，
    // 不能因为输出格式不同就让告警静默消失）。
    const unverifiedWarn = result.unverified
      ? `${warnLine}goal-graph: ⚠ 本次 submit 为**未验证**（--skip-tests 或自检降级）：` +
        `${result.changed ? "review.requested 已落盘" : "本次未写入看板（幂等命中）"}但无测试证据，请勿据此判为完成。\n`
      : warnLine;
    if (args.json) {
      return { exitCode, stdout: jsonOut({ ok: true, ...result }), stderr: unverifiedWarn };
    }
    return { exitCode, stdout: mod.renderSubmitBrief(result), stderr: unverifiedWarn };
  } catch (e) {
    if (e instanceof mod.SubmitError) {
      const tail = e.eventsWritten ? "（注意：事件已先行落盘，重试同一命令即可收敛）" : "";
      const message = `submit${id ? ` ${id}` : ""} 失败：${e.message}${tail}`;
      if (args.json) {
        return { exitCode: EXIT_FAILURE, stdout: jsonOut(mod.submitErrorPayload(e, located.root)), stderr: `goal-graph: ${message}\n` };
      }
      return submitFailure(message);
    }
    // 不在本分支复制 claim 的 `failure()` 写法：g-314/g-316 的反向变异把
    // `return { exitCode: EXIT_FAILURE, stdout: "", stderr: \`goal-graph: ${message}\\n\` };`
    // 当作**恰命中 1 处**的锚点，多一处会让那两个既有变异对照失去意义（实测已踩红）。
    return { exitCode: EXIT_FAILURE, stdout: "", stderr: `goal-graph: submit 失败：${(e as Error).message}\n` };
  }
}

/** submit 写入事件时的 actor 标识（与 claim 同口径：显式标明来源）。 */
const SUBMIT_ACTOR = "cli:goal-graph submit";

/** 写入结果并返回退出码（供可执行入口复用；单测直接用 runCli 的返回值）。 */
export async function runAndPrint(argv: readonly string[], ctx: CliContext): Promise<number> {
  const result = await runCli(argv, ctx);
  const write = ctx.write ?? ((t: string) => void process.stdout.write(t));
  const writeError = ctx.writeError ?? ((t: string) => void process.stderr.write(t));
  if (result.stdout) write(result.stdout);
  if (result.stderr) writeError(result.stderr);
  return result.exitCode;
}
