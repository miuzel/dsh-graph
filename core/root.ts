/**
 * 统一 root 解析（g-112）：host 与 client 两半共用同一函数，杜绝解析分叉。
 * g-113 修订：基准 = 会话 workspace（session.header.cwd），不再默认服务进程 process.cwd()——
 * dsh web 服务进程的 cwd 在 bwrap 沙箱里固定（≈ ~/.dsh/profiles/web），不是当前会话的 workspace，
 * 用它会读到 profile 本地空骨架而非项目自己的 .dsh-graph。
 *
 * 约定：resolveRoot(config, workspaceRoot) 的 workspaceRoot 必须由调用方显式注入——
 * host 工具侧传 ex.agent.session.header.cwd（或 sandboxPolicy.workspaceRoot），
 * client board 端点侧传请求携带的 workspace 参数；process.cwd() 仅作最后的兜底
 * （CLI/headless 等无会话上下文场景）。
 * 默认相对 `.dsh-graph`——git 友好、多项目各用各数据（第三方插件数据约定在工作区内，非 $DSH_HOME）。
 * config.root 仍可覆盖（用户层 patch / --patch overlay）：绝对路径原样返回，相对路径以 workspace 根为基准。
 *
 * g-149 扩展：Git linked-worktree canonicalization。
 * `resolveCanonicalRoot` 包装 `resolveRoot`，在 config.root 为相对路径时检测 workspace
 * 是否处于 Git linked worktree，若是则归一到主工作树的 canonical graph root。
 * 显式绝对 config.root 不做 Git 发现（管理员覆盖）；Git 发现失败时安全回退到普通 resolveRoot。
 *
 * g-363 修正（只加 **scratch 边界**；判定基准**有意保持旧语义**——主管裁决 (a)）：
 * 1) 「是否 linked worktree」仍是 `realpath(workspace) !== realpath(mainWorktree)`：仓库内
 *    **被跟踪**的子目录（`core/`、`docs/` 等）照旧归一到该项目所属主工作树的看板，g-149 语义逐字不变。
 * 2) 工作树内**被 git 忽略**的子目录（`git check-ignore`，索引感知）**且不是工作树根自身**，
 *    不算该仓库的项目内容，一律当作 **独立项目根**（`isScratchWorkspace`）：不做 canonicalization、
 *    不归属外层仓库的代码工作树、干净度探测不可判。
 *    这一条就消除了旧实现的三个污染出口（实测）：仓库内 `tmp/` 下的测试夹具写生产
 *    project.yaml/事件流、隔离实例 workspace（`tmp/dsh-test/<版本>/workspace`）写生产 memory.jsonl、
 *    linked worktree 内跑全量 47 条假红。理由：仓库内 `tmp/`（`.gitignore` 的 `/tmp/`）是 AGENTS.md
 *    指定的临时/隔离区，它必须是一个可写的**独立看板**，而不是真实看板的别名
 *    （与 mem-73f84ba7 的相容方式见 docs/dev-instance-guide.md）。
 */
import { resolve, relative, isAbsolute, sep } from "node:path";
import { execSync, execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, realpathSync, writeFileSync } from "node:fs";

/** Default TTL for canonical root / git worktree cache: 30 seconds. */
export const DEFAULT_CANONICAL_CACHE_TTL_MS = 30_000;

interface CacheEntry<T> {
  value: T;
  timestamp: number;
  gitMtimeMs: number | null;
}

const worktreeInfoCache = new Map<string, CacheEntry<GitWorktreeProbe | null>>();
const canonicalRootCache = new Map<string, CacheEntry<CanonicalRootResult>>();

/**
 * Inspect .git path (directory or worktree pointer file) mtime for cache invalidation.
 * Returns null if .git is not found or stat fails.
 */
function getGitMtime(workspaceRoot: string): number | null {
  try {
    const gitPath = resolve(workspaceRoot, ".git");
    if (existsSync(gitPath)) {
      return statSync(gitPath).mtimeMs;
    }
  } catch {
    // Ignore stat failures
  }
  return null;
}

/** Clear all in-memory git worktree and canonical root caches (testing/debugging). */
export function _clearCanonicalRootCache(): void {
  worktreeInfoCache.clear();
  canonicalRootCache.clear();
}

/** Check whether a cache entry is still valid (TTL not expired and .git mtime unchanged). */
function isCacheEntryValid<T>(workspaceKey: string, entry: CacheEntry<T>, ttlMs: number): boolean {
  if (Date.now() - entry.timestamp > ttlMs) {
    return false;
  }
  const currentMtime = getGitMtime(workspaceKey);
  if (currentMtime !== entry.gitMtimeMs) {
    return false;
  }
  return true;
}
function rejectSymlinkRoot(root: string): string {
  try {
    let probe = resolve(root);
    while (!existsSync(probe)) { const parent = resolve(probe, ".."); if (parent === probe) break; probe = parent; }
    if (realpathSync(probe) !== probe) throw new Error("graph root symlink is not allowed");
  } catch (e: any) { if (e?.message === "graph root symlink is not allowed") throw e; }
  return root;
}
/**
 * 核心资料目录**默认名**（g-632 B：唯一字面量真源）。
 *
 * g-632 裁决：不同 harness 中用户应能按项目修改核心资料目录名（如 `board-a`、`boards/main`）。
 * 约定（不新增配置通道）：
 * - **插件侧**沿用既有 `config.root`（profile 配置 / `--patch` overlay）：相对值即以 workspace 为基准的
 *   目录名（可含子目录），绝对值为管理员覆盖 —— 与 `resolveRoot` 旧语义逐字一致；
 * - **CLI 侧**沿用既有 `--root`；
 * - **服务侧**必须显式给出完整 graphRoot（`serve --root <abs>`）：服务不猜 cwd；
 * - 未给出时**一律**回落本常量 ⇒ 现有用户零迁移。
 */
export const DEFAULT_GRAPH_DIR_NAME = ".dsh-graph";

/**
 * 相对 root 形态的**目录名校验**（g-632 B）：只接受工作区内的普通相对路径段。
 * 拒绝绝对路径（那是管理员覆盖，需显式语义）、`..`、空段与 NUL —— 自定义名不得把看板
 * 根移出工作区（跨看板隔离与路径越界防线的**第一道**）。
 */
export function assertGraphDirName(name: string): string {
  const raw = String(name ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (raw === "") throw new Error("graph 目录名不能为空（默认 .dsh-graph）");
  if (raw.includes("\0")) throw new Error("graph 目录名不得包含 NUL");
  if (isAbsolute(raw) || /^[A-Za-z]:\//.test(raw)) {
    throw new Error(`graph 目录名必须是工作区内的相对路径（绝对路径请走显式 graphRoot 覆盖）：${name}`);
  }
  const segments = raw.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new Error(`graph 目录名不得包含空段 / . / ..（越界防线）：${name}`);
  }
  return segments.join("/");
}

/**
 * 相对 root 形态（配置给出则校验，未给出用默认名）。
 *
 * 「未给出」的口径：`undefined` / `null` / **空串**（与 config.root 既有的「空即未给」一致，
 * 保证零迁移）。**纯空白串不是未给出** —— 它是明显的配置错误，必须 fail-closed 而不是静默
 * 回落默认名（否则 `root: "  "` 会悄悄读默认看板）。
 */
export function relativeGraphDirName(config?: { root?: string } | null): string {
  const raw = config?.root;
  if (raw === undefined || raw === null) return DEFAULT_GRAPH_DIR_NAME;
  if (typeof raw !== "string") throw new Error(`graph 目录名必须是字符串：${String(raw)}`);
  if (raw === "") return DEFAULT_GRAPH_DIR_NAME;
  return assertGraphDirName(raw);
}

export function resolveRoot(
  config?: { root?: string } | null,
  workspaceRoot: string = process.cwd(),
): string {
  const raw = config?.root;
  // 管理员覆盖：**绝对** config.root 原样生效（g-112 既有语义，逐字保留）。
  if (typeof raw === "string" && raw !== "" && isAbsolute(raw)) return rejectSymlinkRoot(resolve(raw));
  return rejectSymlinkRoot(resolve(workspaceRoot, relativeGraphDirName(config)));
}

/** Git discovery metadata returned by `discoverGitWorktree`. */
export interface GitWorktreeInfo {
  /** Absolute path to the primary/main worktree. */
  mainWorktree: string;
  /** Absolute path to the current workspace (the one that was inspected). */
  workspace: string;
  /**
   * Absolute path to the worktree **root** containing `workspace`
   * (`git rev-parse --show-toplevel`). Equals `mainWorktree` for the main worktree
   * and for any of its subdirectories.
   */
  worktreeRoot: string;
  /**
   * Whether `workspace` belongs to a Git **linked worktree** (a real `git worktree add`
   * tree) or to any subdirectory of one.
   *
   * g-363（主管裁决 (a)）：判据**有意保持旧语义** `workspace !== mainWorktree` ——
   * 仓库内**被跟踪**的子目录因此仍归一到该项目主工作树的看板（g-149 逐字不变）。
   * 仓库内**被 git 忽略**的子目录不再走这里：它们是 scratch，`discoverGitWorktree`
   * 直接返回 null（见 {@link isScratchWorkspace}），污染出口由 scratch 边界消除。
   */
  isLinkedWorktree: boolean;
}

/** Internal discovery result: worktree metadata + the g-363 scratch verdict. */
interface GitWorktreeProbe {
  info: GitWorktreeInfo;
  /** workspace 是工作树内被 git 忽略的子目录（且不是工作树根自身）。 */
  isScratch: boolean;
  /**
   * g-652：scratch 的**三态**原始裁决。`"unknown"` = git 不可用/超时/致命错误，
   * `isScratch` 随后取 `false`（旧语义不变），但需要失败关闭的调用方必须看这个字段。
   */
  scratchVerdict: CheckIgnoreVerdict;
}

/**
 * g-652：`target` 相对它所在 git 工作树根的 scratch 三态裁决（失败关闭用）。
 *
 * 与 {@link isScratchWorkspace} 的区别只有一个：**探测失败不再冒充 `false`**。
 * - `"not-scratch"`：已确证 `target` 不是工作树里被忽略的子目录 ⇒ 可以安全地按仓库内容处理；
 * - `"scratch"`：已确证是被忽略的子目录 ⇒ 独立项目根，不得归到外层仓库；
 * - `"unknown"`：git 不可用 / 超时 / 工作树根未知 ⇒ 调用方必须按保守侧处理（不归到外层仓库）。
 *
 * 工作树根未知（`rev-parse --show-toplevel` 失败等）同样算 `"unknown"`：无从判定就是无从确证。
 */
export function classifyScratchWorkspace(
  target: string,
  options?: CanonicalRootOptions,
): { verdict: "scratch" | "not-scratch" | "unknown"; worktreeRoot: string | null; detail: string } {
  const probe = probeGitWorktree(resolve(target), options);
  if (!probe) {
    return {
      verdict: "unknown",
      worktreeRoot: null,
      detail: "git 不可用或超时，无法确定目录归属的仓库",
    };
  }
  const { info, scratchVerdict } = probe;
  if (scratchVerdict === "unknown") {
    return {
      verdict: "unknown",
      worktreeRoot: info.worktreeRoot,
      detail: "git check-ignore 探测失败（git 不可用或超时）",
    };
  }
  // 工作树根自身即使匹配忽略规则也仍是项目根（g-149 canonicalization 必须保留）。
  return {
    verdict: scratchVerdict === "ignored" && info.worktreeRoot !== info.workspace ? "scratch" : "not-scratch",
    worktreeRoot: info.worktreeRoot,
    detail: "",
  };
}

/** Options for discoverGitWorktree / resolveCanonicalRoot. */
export interface CanonicalRootOptions {
  /** Cache TTL in milliseconds (default: 30_000). Set to 0 to bypass/refresh cache. */
  ttlMs?: number;
}

/** Custom runner for git exec commands (overridable in tests/mocking).
 *  g-363：带路径参数的命令一律走 `execFileSync` 的**参数数组**签名 —— 不经 shell，
 *  Windows 上不会出现「单引号不被 cmd.exe 剥离」而把引号当路径字符的问题。 */
export const _gitRunner = {
  execSync: (cmd: string, options: any) => execSync(cmd, options),
  execFileSync: (file: string, args: string[], options: any) => execFileSync(file, args, options),
};

/** Safe realpath: falls back to the lexical path when the target does not exist. */
function safeRealpath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/**
 * g-363: 生成 `git check-ignore` 的**参数数组**（纯函数，便于平台无关的字符级守卫）。
 *
 * - 路径一律用 `/` 分隔：`relative()` 在 Windows 上产出 `\`，匹配不上 `.gitignore` 里按 `/`
 *   写的规则，故用 `sep` 归一（仅在 Windows 上做转换，避免把 POSIX 文件名里的 `\` 误当分隔符）。
 * - 带尾斜杠：调用方只传**目录**，而「目录专用」忽略规则（如 `.gitignore` 里的 `tmpdata/`）
 *   对尚不存在的路径不匹配 —— 带尾斜杠让 `tmp/…` 这类规则在目录尚未创建时也能命中。
 * - 参数里**不得出现引号字符**：调用方用数组签名（不经 shell）传参，引号只会变成路径的一部分。
 *
 * @returns 参数数组；路径越界（工作树外）时返回 null。
 */
export function checkIgnoreArgv(worktreeRoot: string, target: string): string[] | null {
  const rel = relative(worktreeRoot, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  const relPosix = sep === "\\" ? rel.split(sep).join("/") : rel;
  return ["check-ignore", "-q", "--", `${relPosix}/`];
}

/** `git check-ignore` 的**三态**裁决（g-652）。 */
type CheckIgnoreVerdict = "ignored" | "not-ignored" | "unknown";

/**
 * 由 `git check-ignore -q` 的失败对象判定三态（纯函数，可单测）。
 *
 * `check-ignore -q` 的退出码语义：0 = 被忽略，1 = **未**被忽略，其它（128 = 致命错误）
 * 与「超时 / 起不来」一样是**探测失败**。g-652 的关键就在这里：从前所有失败都被折叠成
 * 「未忽略」，于是 git 一坏，外层仓库里的 `tmp/x` 就被当成正常子目录 ⇒ 越界改写。
 */
export function classifyCheckIgnoreFailure(err: unknown): Exclude<CheckIgnoreVerdict, "ignored"> {
  const e = err as { status?: unknown; code?: unknown } | null | undefined;
  if (e && e.status === 1) return "not-ignored";
  return "unknown"; // 超时（ETIMEDOUT）、git 缺失（ENOENT）、致命错误（128）……
}

/**
 * g-363: 判断 `target` 是否是 `worktreeRoot` 内**被 git 忽略**的路径（三态，g-652）。
 *
 * 语义：git-ignored 的内容不属于该仓库的项目内容（scratch/本地数据）。判定走
 * `git check-ignore`（默认索引感知：已跟踪的路径即使匹配 ignore 规则也报告「未忽略」），
 * 故「已跟踪的子目录」仍视作项目内容。
 * 命令用 `_gitRunner.execFileSync` 的数组签名（不经 shell）—— 见 {@link checkIgnoreArgv}。
 *
 * **g-652 修正**：`false` 与「探测失败」必须区分开。旧实现把所有失败都当成「未忽略」，
 * 而调用方（{@link findGitWorktreeRoot}）用 `false` 放行 ⇒ git 不可用/超时时越界写外层仓库。
 * 「不知道」交给调用方按**保守侧**（当作 scratch、不写）处理。
 */
function probeIgnoredInsideWorktree(worktreeRoot: string, target: string): CheckIgnoreVerdict {
  const argv = checkIgnoreArgv(worktreeRoot, target);
  if (!argv) return "unknown"; // 越界路径：无从判定
  try {
    _gitRunner.execFileSync("git", argv, {
      cwd: worktreeRoot,
      timeout: 5000,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return "ignored"; // exit 0 == ignored
  } catch (err) {
    return classifyCheckIgnoreFailure(err);
  }
}

/**
 * Probe Git worktree metadata for a workspace directory.
 * Uses `git worktree list --porcelain` whose first entry is always the main worktree,
 * plus `git rev-parse --show-toplevel` for the containing worktree root (g-363), plus
 * `git check-ignore` for the scratch verdict (only for non-root subdirectories).
 * Results are cached in memory per workspace with TTL and .git mtime validation.
 * Returns null if the workspace is not inside a Git repo, git is unavailable,
 * or any command fails (safe fallback).
 */
function probeGitWorktree(
  workspaceRoot: string,
  options?: CanonicalRootOptions,
): GitWorktreeProbe | null {
  const workspaceKey = resolve(workspaceRoot);
  const ttlMs = options?.ttlMs ?? DEFAULT_CANONICAL_CACHE_TTL_MS;

  if (ttlMs > 0) {
    const cached = worktreeInfoCache.get(workspaceKey);
    if (cached && isCacheEntryValid(workspaceKey, cached, ttlMs)) {
      return cached.value;
    }
  }

  let probe: GitWorktreeProbe | null = null;
  const gitMtimeMs = getGitMtime(workspaceKey);

  try {
    // First, verify this is a Git repo (any kind — main or linked worktree)
    _gitRunner.execSync("git rev-parse --is-inside-work-tree", {
      cwd: workspaceKey,
      timeout: 5000,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const rawOutput = _gitRunner.execSync("git worktree list --porcelain", {
      cwd: workspaceKey,
      timeout: 5000,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });

    // g-363: containing worktree root. `--show-toplevel` fails outside a work tree /
    // for bare repos; the outer catch then yields null (workspace-local fallback),
    // i.e. we never canonicalize when the worktree root is unknown.
    const rawTop = _gitRunner.execSync("git rev-parse --show-toplevel", {
      cwd: workspaceKey,
      timeout: 5000,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });

    // Parse the first worktree entry (always the main worktree)
    const output = typeof rawOutput === "string" ? rawOutput : String(rawOutput);
    const lines = output.split("\n");
    let mainPath: string | null = null;
    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        mainPath = line.slice("worktree ".length).trim();
        break;
      }
    }
    if (mainPath) {
      const resolvedWorkspace = safeRealpath(workspaceKey);
      const resolvedMain = safeRealpath(resolve(mainPath));
      const topRaw = (typeof rawTop === "string" ? rawTop : String(rawTop)).trim();
      const worktreeRoot = topRaw ? safeRealpath(resolve(workspaceKey, topRaw)) : resolvedMain;
      // g-363: scratch = worktree 内被 git 忽略的子目录（不是工作树根自身）。
      // 工作树根即使匹配 ignore 规则（例如 `.worktrees/` 被忽略的 linked worktree 根）
      // 仍然是项目根：g-149 的 canonicalization 必须保留。
      // g-652：三态裁决——`not-ignored` 与「探测失败」不再合并（后者必须能被上游识别为未知）。
      const scratchVerdict: CheckIgnoreVerdict =
        worktreeRoot === resolvedWorkspace
          ? "not-ignored"
          : probeIgnoredInsideWorktree(worktreeRoot, resolvedWorkspace);

      probe = {
        info: {
          mainWorktree: resolvedMain,
          workspace: resolvedWorkspace,
          worktreeRoot,
          // 裁决 (a)：判据保持旧语义（workspace 自身 vs 主工作树）。仓库内**被跟踪**子目录
          // 照旧归一；污染出口只由上面的 scratch 边界消除。
          isLinkedWorktree: resolvedWorkspace !== resolvedMain,
        },
        isScratch: scratchVerdict === "ignored",
        scratchVerdict,
      };
    }
  } catch {
    probe = null; // not a git repo, git command failed, or git unavailable
  }

  if (ttlMs > 0) {
    worktreeInfoCache.set(workspaceKey, {
      value: probe,
      timestamp: Date.now(),
      gitMtimeMs,
    });
  }

  return probe;
}

/**
 * Discover Git worktree metadata for a workspace directory.
 *
 * Returns null when the workspace is **not a project of any git worktree** — either because it is
 * outside a Git repo / git is unavailable, or because it is a **git-ignored scratch subdirectory**
 * of a worktree (g-363: test fixtures under the repository's `tmp/`, isolated dev instance
 * workspace at `tmp/dsh-test/<version>/workspace`). Callers must resolve such a workspace locally:
 * it is its own project root and must never be attributed to the enclosing repository
 * (see {@link isScratchWorkspace} for the explicit verdict).
 */
export function discoverGitWorktree(
  workspaceRoot: string,
  options?: CanonicalRootOptions,
): GitWorktreeInfo | null {
  const probe = probeGitWorktree(workspaceRoot, options);
  return probe && !probe.isScratch ? probe.info : null;
}

/**
 * g-363: whether `workspaceRoot` is a **git-ignored subdirectory** of the worktree containing it
 * (and not the worktree root itself). Such a directory is scratch/local data, not part of the
 * repository's project content: it gets its own graph root, is not attributed to the enclosing
 * repo's code worktree, and its git cleanliness cannot be judged.
 * Returns false for non-repo paths and on any discovery failure.
 */
export function isScratchWorkspace(workspaceRoot: string): boolean {
  return probeGitWorktree(resolve(workspaceRoot))?.isScratch === true;
}

/** Result metadata from `resolveCanonicalRoot`. */
export interface CanonicalRootResult {
  /** The resolved canonical graph root (absolute path). */
  root: string;
  /** The original workspace that was passed in. */
  workspace: string;
  /** The workspace that was used for resolution (may differ from workspace if canonicalized). */
  canonicalWorkspace: string;
  /**
   * Resolution mode:
   * - "absolute-config": explicit absolute config.root, no Git discovery
   * - "main-tree": workspace is inside the main worktree, normal resolution
   * - "canonicalized": workspace is inside a Git linked worktree, resolved to main worktree
   * - "workspace-fallback": no worktree project owns the workspace — outside a Git repo, Git
   *   discovery failed, or (g-363) the workspace is a git-ignored scratch subdirectory —
   *   fell back to workspace-local resolution
   */
  mode: "absolute-config" | "main-tree" | "canonicalized" | "workspace-fallback";
  /** Warning message when legacy worktree-local graph data is detected. */
  rootWarning?: string;
}

/**
 * Canonical graph root resolver (g-149, g-210 cached).
 *
 * Wraps `resolveRoot` with Git linked-worktree detection:
 * - Explicit absolute `config.root`: returns as-is, no Git discovery.
 * - Relative config.root (default `.dsh-graph`): if workspace is **inside a Git linked worktree**
 *   (judged by its containing worktree root, g-363), canonicalizes to `<main-worktree>/<config.root>`.
 *   If discovery fails, falls back to normal `resolveRoot` with mode "workspace-fallback".
 * - g-363: a git-ignored subdirectory of a worktree (scratch: test fixture / isolated instance
 *   workspace under the repo's `tmp/`) is its own project root → workspace-local resolution with
 *   mode "workspace-fallback". This is what keeps fixtures and isolated instances off the real board.
 * - Detects legacy worktree-local `.dsh-graph` directories and attaches warnings.
 * - Caches results in memory per (workspace, config.root) key to eliminate per-request
 *   synchronous git subprocess calls.
 *
 * The `init` function is NOT called here — callers decide whether/where to init.
 */
export function resolveCanonicalRoot(
  config?: { root?: string } | null,
  workspaceRoot: string = process.cwd(),
  options?: CanonicalRootOptions,
): CanonicalRootResult {
  const rawRoot = config?.root;
  const workspace = resolve(workspaceRoot);

  // Case 1: explicit absolute config.root — bypass Git discovery entirely
  if (rawRoot && isAbsolute(rawRoot)) {
    return {
      root: rejectSymlinkRoot(resolve(rawRoot)),
      workspace,
      canonicalWorkspace: workspace,
      mode: "absolute-config",
    };
  }

  const relRoot = relativeGraphDirName(config);
  const ttlMs = options?.ttlMs ?? DEFAULT_CANONICAL_CACHE_TTL_MS;
  const cacheKey = `${workspace}::${relRoot}`;

  if (ttlMs > 0) {
    const cached = canonicalRootCache.get(cacheKey);
    if (cached && isCacheEntryValid(workspace, cached, ttlMs)) {
      return cached.value;
    }
  }

  const localRoot = rejectSymlinkRoot(resolve(workspace, relRoot));

  // Attempt Git discovery. g-363: `discoverGitWorktree` also yields null for a git-ignored
  // scratch subdirectory (test fixture / isolated instance workspace), so those resolve
  // workspace-local instead of being canonicalized onto the real board. The explicit verdict is
  // available via `isScratchWorkspace(workspace)`.
  const gitInfo = discoverGitWorktree(workspace, { ttlMs });

  let result: CanonicalRootResult;

  if (!gitInfo) {
    // No worktree project owns this workspace (non-repo, git unavailable, or g-363 scratch) —
    // workspace-local fallback
    result = {
      root: localRoot,
      workspace,
      canonicalWorkspace: workspace,
      mode: "workspace-fallback",
    };
  } else if (!gitInfo.isLinkedWorktree) {
    // Workspace is inside the main worktree — normal resolution
    result = {
      root: localRoot,
      workspace,
      canonicalWorkspace: workspace,
      mode: "main-tree",
    };
  } else {
    // Workspace is inside a linked worktree — canonicalize to main worktree
    const canonicalRoot = rejectSymlinkRoot(resolve(gitInfo.mainWorktree, relRoot));
    let rootWarning: string | undefined;

    // Detect legacy worktree-local graph data
    if (existsSync(localRoot) && existsSync(resolve(localRoot, "events.jsonl"))) {
      rootWarning = `发现 worktree 本地旧看板 ${localRoot}；canonical graph root 为 ${canonicalRoot}。旧数据不会自动合并或删除，请手动迁移。`;
    }

    result = {
      root: canonicalRoot,
      workspace,
      canonicalWorkspace: gitInfo.mainWorktree,
      mode: "canonicalized",
      rootWarning,
    };
  }

  if (ttlMs > 0) {
    canonicalRootCache.set(cacheKey, {
      value: result,
      timestamp: Date.now(),
      gitMtimeMs: getGitMtime(workspace),
    });
  }

  return result;
}

// ---------------------------------------------------------------------------
// g-652：确保自动生成的目录（`.worktrees/`、`tmp/`）被仓库根 `.gitignore` 覆盖
// ---------------------------------------------------------------------------

/** `.gitignore` 中必须覆盖的条目（规则名 → 追加时写入的字面量）。 */
export const REQUIRED_IGNORE_ENTRIES = [
  { name: ".worktrees", line: ".worktrees/" },
  { name: "tmp", line: "tmp/" },
] as const;

/** 追加区段的注释头（只在**确有追加**时才写入，幂等空操作不产生任何字节）。 */
const IGNORE_SECTION_HEADER = "# dsh-graph：自动生成目录（隔离 attempt 工作树 / 临时区），不可入库";

/** 结果：是否追加、追加了哪些规则、跳过原因（供 CLI 以可读方式降级报告）。 */
export interface EnsureIgnoresResult {
  /** 是否**实际**向 `.gitignore` 追加了条目（false = 已覆盖或跳过，文件一个字节都没动）。 */
  changed: boolean;
  /** 本次追加的规则字面量（如 `[".worktrees/", "tmp/"]`）。 */
  appended: string[];
  /**
   * g-652 返工：本应追加、但因「只报告不写」而**没有**追加的规则（`apply: false` 预演，
   * 或仓库根不在本次 workspace 内被收敛为只报告）。空/缺省 = 没有遗漏项。
   */
  wouldAppend?: string[];
  /** g-652 返工：本次是**预演**（`apply: false`），`changed` 恒为 false、一个字节都没写。 */
  planOnly?: boolean;
  /** 未执行的原因：非 git 工作树、无法确证归属、仓库根越出 workspace，或写盘失败。 */
  skipReason?: string;
  /** `.gitignore` 绝对路径（跳过时为仓库根下 `.gitignore` 的候选路径）。 */
  file: string;
}

/** `ensureGitIgnores` 的可选参数（g-652 返工：写盘面收敛）。 */
export interface EnsureIgnoresOptions {
  /**
   * 当前 workspace：**写盘**时仓库根必须与它重合（或在它之内）。缺省 = 不做边界检查
   * （`init` 的既有语义：初始化用户点名的看板，允许仓库根是其祖先）。
   */
  workspace?: string;
  /**
   * `false` = **只报告不写盘**（预演）。用于诊断/归一化工具：如实告诉用户缺什么，
   * 但不改任何人的 `.gitignore`。缺省 `true`。
   */
  apply?: boolean;
}

/**
 * 判定一条 `.gitignore` 规则行是否等价覆盖 `name`（`.worktrees` 或 `tmp`）。
 *
 * 覆盖的等价写法（g-652 判据 3）：`tmp/`、`/tmp/`、`tmp`、`/tmp`、`**\/tmp/`、`tmp/**`、
 * `tmp/*`、`tmp*`，以及 `/*`、`*`、`/**` 这类整体忽略全部未跟踪项的写法（含目录）。
 * **不**把注释行（`#`/`\#` 开头）与否定规则（`!tmp/`，忽略后又重新纳入）当作覆盖。
 *
 * 刻意**不**把 `sub/tmp/`（落在子目录下）算作覆盖：本函数要的是仓库根那一层。
 */
export function ignoreRuleCovers(line: string, name: string): boolean {
  const raw = line.trim();
  if (!raw || raw.startsWith("#") || raw.startsWith("\\#") || raw.startsWith("!")) return false;
  // 去掉行内注释（git 只在「空白 + #」处把后续当注释）与前后空白
  const rule = raw.replace(/\s+#.*$/, "").trim();
  if (!rule) return false;
  // 整体忽略：覆盖一切未跟踪项（含目录）
  if (rule === "*" || rule === "/*" || rule === "**" || rule === "/**") return true;
  // 归一：去掉前导 `/`（锚定到仓库根）、去掉尾部 `/`（只匹配目录）、去掉 `**/` 前缀。
  // 注意：这里的值**不是相对路径**，而是 `.gitignore` 的匹配模式文本（永远 POSIX `/`），
  // 因此不做 g-429 的 `\` 分隔符归一化——用正则一次性剥离，避免出现路径样式的 startsWith。
  let r = rule.replace(/^\/+/, "").replace(/\/+$/, "").replace(/^(\*\*\/)+/, "");
  // `tmp/**` / `tmp/*` 这类「目录下所有内容」等价于忽略目录本体
  r = r.replace(/\/\*\*?$/, "");
  // 落在子目录下的规则不覆盖仓库根的 name
  if (r.includes("/")) return false;
  // 无 glob 字符 ⇒ 字面比较；有 glob（`tmp*`）⇒ 按 gitignore 语义展开
  if (!/[*?[]/.test(r)) return r === name;
  try {
    return globToRegExp(r).test(name);
  } catch {
    return false;
  }
}

/** 极简 gitignore glob → RegExp（只处理 `*` / `?` / `[...]`，足够 `tmp*` 这类写法）。 */
function globToRegExp(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (c === "[" && pattern.indexOf("]", i + 2) > 0) {
      const close = pattern.indexOf("]", i + 2);
      let cls = pattern.slice(i + 1, close);
      if (cls.startsWith("!")) cls = "^" + cls.slice(1);
      out += `[${cls}]`;
      i = close;
    } else out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

/**
 * g-652：确保仓库根 `.gitignore` 覆盖 `.worktrees/` 与 `tmp/`（缺失则**追加**）。
 *
 * 语义（对应 g-652 判据 1/3/4/5）：
 * - **只追加、绝不改写**：`.gitignore` 既有行序、注释、其它规则逐字节保留；只在文件末尾
 *   追加区段。已有等价写法（`/tmp/`、`tmp`、`.worktrees`、`**\/.worktrees/` …）时不重复追加
 *   该条；全部已覆盖时**不写文件**（mtime 不变，真正幂等）。
 * - 文件不存在时创建；追加前保证与前文以换行分隔，不会把新规则粘到最后一行。
 * - `root` 可以是**仓库根**也可以是**看板根**（`.dsh-graph`）：一律向上解析到最近的 git 工作树根，
 *   在其 `.gitignore` 上操作。
 * - **不在 git 工作树内**（祖先链上没有 `.git`）时静默跳过——返回 `skipReason`，不写任何文件，
 *   **绝不抛错**（不能让 `init` 失败）。
 * - **g-652 返工**：`skipReason` 区分三种原因，文案各不相同——「不在 git 工作树内」、
 *   「是外层仓库中被忽略的 scratch 目录」、「无法确证归属（git 不可用/超时）」。后两种是
 *   **失败关闭**：git 异常的机器上 `init` 会退化为跳过，用户要能从文案看懂为什么没补。
 * - 写盘失败（权限、只读盘）同样降级为 `skipReason`，不抛错：忽略规则是**性能/卫生**优化，
 *   不是看板正确性的前提，不能因此阻断初始化。
 */
export function ensureGitIgnores(root: string, options?: EnsureIgnoresOptions): EnsureIgnoresResult {
  const dir = resolve(root);
  const empty = (skipReason: string): EnsureIgnoresResult => ({
    changed: false,
    appended: [],
    skipReason,
    file: resolve(dir, ".gitignore"),
  });

  // ① 定位仓库根。`root` 既可能是仓库根，也可能是**看板根**（`<repo>/.dsh-graph`——这是
  //    host 与 CLI 的真实调用形态：`init(canonical.root)` / `init(args.root)`），故向上查找
  //    最近一个含 `.git`（目录，或 linked worktree 的 gitdir 指针文件）的祖先。
  //    g-652 返工：定位是**失败关闭**的——scratch 目录、以及 git 探测失败（不可用/超时）
  //    都返回 null 并带出可读 skipReason，绝不落到外层仓库去写（见 findGitWorktreeRootReport）。
  const found = findGitWorktreeRootReport(dir);
  if (!found.root) return empty(found.skipReason ?? "不在 git 工作树内，跳过 .gitignore 检查");
  const repoRoot = found.root;

  // ①' g-652 返工（rev-att-001-01 G）：**写盘面收敛**。看板根可能在 workspace 的祖先链上
  //    （`<repo>/.dsh-graph`），而 `rebuild` 是 `"diag"` 诊断工具：在别人的仓库里跑一次诊断
  //    就改掉对方已提交的 `.gitignore` 是越权。给了 workspace 边界时，仓库根必须与它**重合**，
  //    否则只报告不写（`planOnly` + 可读 skipReason）。
  const ws = options?.workspace ? resolve(options.workspace) : null;
  if (ws && ws !== repoRoot && repoRoot !== dir) {
    // 例外：`root` 就是仓库根本身（显式指名），仍允许——真正的越界形态是「看板在别处、
    // 仓库根在祖先链上」。
    if (!isAncestorOrSelf(ws, repoRoot)) {
      const planned = requiredIgnorePlan(repoRoot);
      return {
        changed: false,
        appended: [],
        wouldAppend: planned.missing,
        skipReason:
          `仓库根 ${repoRoot} 不在当前 workspace ${ws} 内：对既有仓库只报告不写入（避免诊断操作改掉他人仓库的 .gitignore）`,
        file: resolve(repoRoot, ".gitignore"),
      };
    }
  }
  const file = resolve(repoRoot, ".gitignore");

  try {
    // ② 读既有内容（不存在 ⇒ 视作空文件，稍后创建）
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const lines = text.split("\n");

    // ③ 逐条判定覆盖；缺失的才追加（已有等价写法 ⇒ 不重复追加）
    const missing = REQUIRED_IGNORE_ENTRIES.filter((e) => !lines.some((l) => ignoreRuleCovers(l, e.name)));
    if (missing.length === 0) return { changed: false, appended: [], file };

    // ④ 拼追加区段：确保与前文以换行分隔（末行无换行时不粘连）
    let out = text;
    if (out.length > 0 && !out.endsWith("\n")) out += "\n";
    // 区段与上方内容之间留一个空行便于人读；文件为空/只有空白时不凭空多出空行
    if (out.trim().length > 0) out += "\n";
    out += IGNORE_SECTION_HEADER + "\n";
    for (const e of missing) out += e.line + "\n";

    // ④' 预演模式（`apply: false`）：只算不写，供诊断工具如实报告「本该补什么」
    if (options?.apply === false) {
      return { changed: false, appended: [], wouldAppend: missing.map((e) => e.line), planOnly: true, file };
    }

    writeFileSync(file, out, "utf8");
    return { changed: true, appended: missing.map((e) => e.line), file };
  } catch (e) {
    // ⑤ 读/写失败 ⇒ 可读降级，不抛错
    return empty(`.gitignore 补齐失败（已跳过，不影响初始化）：${(e as Error)?.message ?? String(e)}`);
  }
}

/** 仓库根 `.gitignore` 里**还缺**哪些规则（纯读，不写盘）。 */
function requiredIgnorePlan(repoRoot: string): { missing: string[] } {
  const file = resolve(repoRoot, ".gitignore");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  return {
    missing: REQUIRED_IGNORE_ENTRIES.filter((e) => !lines.some((l) => ignoreRuleCovers(l, e.name))).map((e) => e.line),
  };
}

/** `child` 是否在 `parent` 之内（含相等）。 */
function isAncestorOrSelf(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * g-652：`findGitWorktreeRoot` 的**失败关闭**裁决结果。
 *
 * 把「没找到仓库」与「找到了但不敢用」区分开：前者是常态（非 git 目录），后者必须能
 * 以可读原因回报给用户（例如 git 不可用/超时时 `init` 会退化为跳过，用户要看得懂为什么没补）。
 */
export type GitWorktreeRootVerdict =
  | { root: string; skipReason?: undefined }
  | { root: null; skipReason: string };

/**
 * g-652：从 `dir` 向上查找最近的 **git 工作树根**，并在无法**确证**该归入哪个仓库时**失败关闭**。
 *
 * 为什么要向上找：`init(root)` 的 `root` 是**看板根**（`.dsh-graph`），仓库根在它的父级；
 * 只判定 `root/.git` 会让 `init` 永远跳过（判据 1 形同虚设）。
 *
 * **安全边界（关键）**：仓库内 `tmp/` 下的测试沙箱、隔离实例 workspace 的祖先链上就有
 * **外层仓库自己的 `.git`**。若无边界，`ensureGitIgnores(<repo>/tmp/x)` 会去改写外层仓库的
 * `.gitignore` —— 跨项目串扰，正是本仓隔离红线禁止的形态。因此沿用 g-363 的 scratch 语义：
 * 若 `dir` 是外层工作树中**被 git 忽略**的子目录（scratch/隔离区，`tmp/` 正属此类），
 * 它就是一个**独立项目根**、不属于外层仓库 ⇒ 返回 null（静默跳过），绝不越界写外层仓库。
 *
 * **g-652 返工（rev-att-001-01 B）**：① 上面的边界必须**失败关闭**。命中仓库根后，只要
 * `dir` 不是该仓库根自身，就**必须确证**「它不是 scratch」才放行；`git check-ignore` 退出码
 * 1（确证未忽略）才放行，而 git 不可用 / 超时 / 致命错误一律视为「无法确证」⇒ 返回 null。
 * 旧实现在这里 `catch { return false }`，于是一次 `git` 超时（正是当初导致 `rev-parse` 超时的
 * 同型故障）就会把外层仓库的 `.gitignore` 改写掉。宁可不补，绝不越界。
 * ② 判定 scratch 前先要求 `dir` **真实存在**：git 只会忽略**存在的**路径，若拿一个不存在的
 * 路径去探测，`check-ignore` 返回 1（不是忽略），那是探测口径的假阴性而非真实裁决。
 *
 * 边界：停在文件系统根，不会越界；不跟随软链（只做词法 `resolve`）。
 *
 * @returns 工作树根绝对路径；不在任何工作树内、`dir` 是外层工作树里的 scratch 子目录、
 *   或**无法确证**归属时返回 null 并给出可读 `skipReason`（见 {@link GitWorktreeRootVerdict}）。
 */
export function findGitWorktreeRootReport(dir: string): GitWorktreeRootVerdict {
  const start = resolve(dir);
  const found = findGitWorktreeRootLexical(start);
  if (!found) {
    return { root: null, skipReason: "不在 git 工作树内（祖先链上无 .git），跳过 .gitignore 检查" };
  }
  if (found === start) return { root: found };

  // `start` 落在外层仓库内部：必须**确证**它不是该仓库忽略的 scratch 目录才放行。
  const { verdict, detail } = classifyScratchForProbe(start);
  if (verdict === "scratch") {
    return {
      root: null,
      skipReason: `不在 git 工作树内：${start} 是外层仓库 ${found} 中被 git 忽略的目录（scratch/临时区），按独立项目处理，跳过 .gitignore 检查`,
    };
  }
  if (verdict === "not-scratch") return { root: found };
  return {
    root: null,
    skipReason:
      `无法确证 ${start} 是否属于外层仓库 ${found}（${detail || "归属不明"}` +
      `），为安全起见跳过 .gitignore 检查（宁可不补，绝不越界改外层仓库）`,
  };
}

/** 纯词法向上找最近含 `.git` 的目录（不做任何 git 探测）。 */
function findGitWorktreeRootLexical(dir: string): string | null {
  let cur = resolve(dir);
  for (;;) {
    if (existsSync(resolve(cur, ".git"))) return cur;
    const parent = resolve(cur, "..");
    if (parent === cur) return null; // 已到文件系统根
    cur = parent;
  }
}

/**
 * g-652：scratch 判定的**真实探测**，路径不存在时不采信 `check-ignore` 的「未忽略」。
 *
 * `git check-ignore` 对**不存在**的路径返回 1（未忽略），这不是「它不被忽略」，而是探测口径的
 * 假阴性：`<repo>/.dsh-graph` 在首次 `init` 前根本不存在，若拿它去探测就会得到「已确证不是
 * scratch」⇒ 失败关闭形同虚设（判据 1 会整体哑火）。故：
 * - 路径存在 ⇒ 用真实 `check-ignore`（三态，见 {@link classifyScratchWorkspace}）；
 * - 路径不存在 ⇒ 只凭 `.gitignore` **规则文本**推断（纯读、不起 git 子进程）：祖先链上
 *   直接子目录名被规则覆盖，就按 scratch 处理；否则交给调用方失败关闭。
 */
function classifyScratchForProbe(
  start: string,
): { verdict: "scratch" | "not-scratch" | "unknown"; detail: string } {
  const real = classifyScratchWorkspace(start, { ttlMs: 0 });
  if (real.verdict !== "unknown") return { verdict: real.verdict, detail: "" };
  if (!existsSync(start)) {
    const lexRoot = findGitWorktreeRootLexical(start);
    if (lexRoot) {
      const parts = relative(lexRoot, start).split(/[\\/]+/).filter(Boolean);
      if (parts.length === 1) {
        const file = resolve(lexRoot, ".gitignore");
        try {
          const text = existsSync(file) ? readFileSync(file, "utf8") : "";
          if (text.split("\n").some((l) => ignoreRuleCovers(l, parts[0]!))) return { verdict: "scratch", detail: "" };
        } catch {
          /* 读不到规则文本 ⇒ 落到 unknown，由调用方失败关闭 */
        }
      }
    }
  }
  return { verdict: "unknown", detail: real.detail };
}

/**
 * g-652：{@link findGitWorktreeRootReport} 的兼容签名——只取根，null 表示「跳过」。
 *
 * 需要**可读跳过原因**的调用方（`ensureGitIgnores`、CLI 汇报）直接用 Report 版本；
 * 本函数保留给只关心「写不写」的既有调用点。
 */
export function findGitWorktreeRoot(dir: string): string | null {
  return findGitWorktreeRootReport(dir).root;
}
