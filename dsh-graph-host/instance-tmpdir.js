/**
 * g-743：隔离 DSH Web 实例子代理 TMPDIR 沙箱授权（dsh-graph 可控范围）。
 *
 * ## 根因（宿主 0.2.3-alpha.3，实测）
 *
 * 宿主 `dsh-sandbox-local` 的 bwrap `workspace-write` profile 是：
 *   `--ro-bind / / --tmpfs /tmp <bwrapProfileArgs(workspaceRoot)> --die-with-parent`
 * 其中 `/tmp` 被单次调用内的临时 tmpfs 覆盖 ⇒ 启动器（`scripts/isolated-dsh-instance.mjs`）
 * 设在 expRoot 上的 `TMPDIR=<expRoot>/tmp` 位于 `/tmp` 之下，在每个被沙箱包装的 bash 调用里
 * **被清空**：第一次 `mkdir -p` 成功，下一次独立调用再访问就 ENOENT；Node `mkdtemp` 同样失败。
 * 同一 profile 只把 `workspaceRoot` 及 `additionalWritableRoots` 以 `--bind` 真实挂回。
 *
 * ## 本模块（dsh-graph 回归，不改宿主、不改正式 profile、不新增沙箱能力）
 *
 * 通过宿主公开 API `ctx.sandboxPolicy.registerWritableRoot(session, directory)` 把「该会话工作区
 * 所属隔离实例的 TMPDIR」登记为**会话级**额外可写根：每个会话只拿到自己 workspace 所属实例的
 * tmp，跨会话（不同实例/工作区）不可互写；不符合隔离形态的 TMPDIR（建不成、指向仓库/其他
 * worktree、~/.dsh、任意 `/tmp`）一律拒绝（fail-closed），绝不回落。
 *
 * 约定形态（启动器已保证：私有 TMPDIR 位于 expRoot 内，workspace 在 expRoot 之外）：
 *   `TMPDIR === <expRoot>/tmp` 且 `workspace` 位于 `<expRoot>` 的兄弟运行根下（启动器布局
 *   `<runRoot>/exp/tmp` + `<runRoot>/mock`，workspace 不在 `<expRoot>` 内），
 *   且 `<expRoot>` 本身不在正式仓库/worktree、不在 `$HOME/.dsh`、不是 `.dsh-graph`。
 *
 * 本模块**不**创建目录、不写配置、不挂全局根（不是 `sandboxPolicy.additionalWritableRoots`
 * 的 profile 级配置）；只接受来自 `ctx.sandboxPolicy.registerWritableRoot` 的运行时登记。
 * 宿主不提供该 API（旧宿主）或未注入 `sandboxPolicy` 时静默跳过——沙箱本就不存在，无可影响。
 */
import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

/** 把路径规范化为绝对路径：`realpath` 成功用真实路径，失败退回词法 `resolve`。 */
function canonical(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

/** 是否为 `child` 的严格祖先（同一物理路径或子目录）。 */
function isUnder(child, parent) {
  if (child === parent) return true;
  return child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/**
 * 规范化生产面「仓库/worktree 根」集合：去空、去重、canonical 化。
 * 任一调用方传入的根若解析失败则原样保留（canonical 退回词法 resolve），不因探测失败而丢弃
 * 已有根（fail-closed 方向：多拒不少拒）。
 * @param {Iterable<string> | undefined | null} roots
 * @returns {string[]}
 */
export function sanitizeRepoRoots(roots) {
  const out = [];
  const seen = new Set();
  for (const r of roots ?? []) {
    if (typeof r !== "string" || !r.trim()) continue;
    const c = canonical(r);
    if (!c || seen.has(c)) continue;
    seen.add(c);
    out.push(c);
  }
  return out;
}

/**
 * 生产面从「workspace 本身 + 插件自身所在包」推导仓库/worktree 根（不依赖测试注入）。
 *
 * 判定是**目录归属**语义：只要 TMPDIR 落在某个 Git 仓库/worktree 或插件包根内即拒绝（不区分
 * TMPDIR 是否 gitignored —— 仓库 tmp/ 同样是仓库内路径）。来源：
 *   1. workspace 的 Git 归属：`git worktree list --porcelain` 的全部 worktree（含主树与每个 linked
 *      worktree）；`git rev-parse --show-toplevel` 所得工作树根；`--git-common-dir` 的父目录
 *      （main worktree 根；非 worktree 的 bare 仓库亦覆盖）。
 *   2. 插件自身所在包根（`packageRoot`，由调用方从 `import.meta.url` 计算）及其包外公共层父目录
 *      （source 布局 `../prompts` 的上一级）。
 * workspace 不是 Git 工作树、git 不可用时仍返回包根（不抛、不猜）；生产接线把这些根传给
 * `resolveInstanceTmpGrant` 的 `options.repoRoots`，使「TMPDIR 位于仓库/worktree 内」在生产面生效。
 *
 * @param {string} workspace 会话工作区
 * @param {{ packageRoot?: string | null }} [opts]
 * @returns {string[]} canonical 根列表（可能为空，但包根可用时不会空）
 */
export function probeWorkspaceGitRoots(workspace, opts = {}) {
  const out = new Set();
  const add = (p) => {
    if (typeof p !== "string" || !p.trim()) return;
    out.add(canonical(p));
  };
  // 插件包根（必然）与 source 布局的包外公共层父目录。
  if (typeof opts.packageRoot === "string" && opts.packageRoot) {
    add(opts.packageRoot);
    add(dirname(opts.packageRoot));
  }
  if (typeof workspace !== "string" || !workspace.trim()) return [...out];
  const run = (args) => {
    try {
      const text = execFileSync("git", args, {
        cwd: workspace, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"],
      });
      return typeof text === "string" ? text : String(text);
    } catch {
      return null;
    }
  };
  const list = run(["worktree", "list", "--porcelain"]);
  if (list) {
    for (const line of list.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) add(line.slice("worktree ".length).trim());
    }
  }
  const top = run(["rev-parse", "--show-toplevel"]);
  if (top) add(top.trim());
  const common = run(["rev-parse", "--git-common-dir"]);
  if (common) {
    const c = common.trim();
    if (c) {
      // worktree 内 `--git-common-dir` 可为相对路径；以 workspace 为基准解析后取其父目录。
      const dir = isAbsolute(c) ? c : resolve(workspace, c);
      add(dir);
      add(dirname(dir));
    }
  }
  return [...out];
}

/**
 * 判定「该 workspace 所属隔离实例」候选 TMPDIR——仅计算，不登记。
 *
 * @param {string} workspace 会话工作区（`session.header.cwd` 或 `workingDirectory.get`，绝对路径）。
 * @param {string} tmpdir 期望的 TMPDIR（来自启动器进程环境或显式覆盖）。
 * @param {{ homeDir?: string, repoRoots?: string[] }} [options] 注入项（测试用）。
 * @returns {{ ok: true, tmpDir: string, expRoot: string } | { ok: false, reason: string }}
 *   `tmpDir`/`expRoot` 为 canonical 绝对路径；失败时 `reason` 为人可读的拒绝原因（fail-closed）。
 */
export function resolveInstanceTmpGrant(workspace, tmpdir, options = {}) {
  const homeDir = options.homeDir ?? process.env.HOME ?? "";
  const ws = canonical(workspace);
  if (!ws || !isAbsolute(ws)) return { ok: false, reason: `workspace 非绝对路径：${String(workspace)}` };
  let stat;
  try { stat = statSync(ws); } catch (e) { return { ok: false, reason: `workspace 不可读：${e?.message ?? e}` }; }
  if (!stat.isDirectory()) return { ok: false, reason: `workspace 不是目录：${ws}` };
  const rawTmp = String(tmpdir ?? "").trim();
  if (!rawTmp) return { ok: false, reason: "TMPDIR 为空（未设置）" };
  if (!isAbsolute(rawTmp)) return { ok: false, reason: `TMPDIR 非绝对路径：${rawTmp}` };
  const tmpDir = canonical(rawTmp);
  let tmpStat;
  try { tmpStat = statSync(tmpDir); } catch (e) { return { ok: false, reason: `TMPDIR 不存在/不可创建：${tmpDir}（${e?.message ?? e}）` }; }
  if (!tmpStat.isDirectory()) return { ok: false, reason: `TMPDIR 不是目录：${tmpDir}` };
  // 约定形态（启动器准入保证）：`TMPDIR === <expRoot>/tmp`，workspace 与 expRoot 不得互相包含
  // （workspace 在其外；典型布局 `<runRoot>/exp/tmp` + `<runRoot>/mock` 为兄弟目录）。不同实例
  // 各有自己的 expRoot/TMPDIR；跨实例的 workspace 与 TMPDIR 不做配对（每会话只授权本实例）。
  const expRoot = dirname(tmpDir);
  if (basename(tmpDir) !== "tmp") return { ok: false, reason: `TMPDIR 不是隔离实例的 <expRoot>/tmp 形态：${tmpDir}` };
  if (expRoot === tmpDir || expRoot === dirname(expRoot) || expRoot === "/") {
    return { ok: false, reason: `TMPDIR 位于根目录或自身：${tmpDir}` };
  }
  // 实例配对（启动器布局 `<runRoot>/exp/tmp` + `<runRoot>/mock`）：workspace 位于 expRoot 的
  // 兄弟运行根下（`ws` 在 `<runRoot>` 之下但不在 `expRoot` 内）——不同运行根的工作区不得拿到
  // 本实例 TMPDIR（防跨实例）。`<runRoot>` 须是真实容器路径（非 `/`）。
  const runRoot = dirname(expRoot);
  if (runRoot === "/" || runRoot === dirname(runRoot)) {
    return { ok: false, reason: `TMPDIR 所属运行根为根目录（${runRoot}）——拒绝非隔离实例布局` };
  }
  if (isUnder(ws, expRoot)) {
    return { ok: false, reason: `workspace ${ws} 位于 TMPDIR 所属实验根 ${expRoot} 内——非隔离实例配对` };
  }
  if (ws !== runRoot && !isUnder(ws, runRoot)) {
    return { ok: false, reason: `workspace ${ws} 与 TMPDIR 不属于同一运行根（${runRoot}）——非隔离实例配对` };
  }
  // 拒绝面：正式仓库及其 worktree、生产 ~/.dsh、.dsh-graph 数据目录、系统 /tmp 根。
  const homeReal = homeDir ? canonical(homeDir) : "";
  for (const rr of sanitizeRepoRoots(options.repoRoots)) {
    if (isUnder(tmpDir, rr)) return { ok: false, reason: `TMPDIR 位于仓库/worktree 内：${tmpDir}（仓库 ${rr}）` };
  }
  if (homeReal) {
    const prodDsh = join(homeReal, ".dsh");
    if (isUnder(tmpDir, prodDsh)) return { ok: false, reason: `TMPDIR 位于生产 HOME/.dsh 内：${tmpDir}` };
  }
  if (/(^|\/)\.dsh-graph(\/|$)/.test(tmpDir)) return { ok: false, reason: `TMPDIR 指向看板数据 .dsh-graph：${tmpDir}` };
  const sysTmp = canonical("/tmp");
  if (tmpDir === sysTmp) return { ok: false, reason: "TMPDIR 不得为系统 /tmp 根" };
  return { ok: true, tmpDir, expRoot };
}

/**
 * 为「单个会话」登记其 workspace 所属隔离实例的 TMPDIR 可写根。
 * 由宿主 `sandboxPolicy.registerWritableRoot(session, directory)` 实现其生效；本函数只做
 * 「校验 + 登记 + 返回 disposer」，不创建目录、不全局挂载、不回落。
 *
 * 失败（无 sandboxPolicy 服务 / 无 registerWritableRoot / 判定拒绝 / 登记抛错）一律返回
 * `{ granted: false, reason }` 而不抛：子代理启动不因临时目录授权失败被阻断（fail-closed 只
 * 意味着「不授予」——sandbox 仍按既有 workspace 边界执行）。
 *
 * @param {object} args
 * @param {object | null | undefined} args.sandboxPolicy 宿主 `ctx.get("sandboxPolicy")`。
 * @param {object} args.session 目标会话（宿主 Session 对象）。
 * @param {string} args.workspace 该会话工作区（绝对路径）。
 * @param {string} args.tmpdir 期望的 TMPDIR（启动器进程环境）。
 * @param {(msg: string) => void} [args.warn] 告警输出。
 * @param {object} [args.options] 透传 resolveInstanceTmpGrant 的注入项（测试用）。
 * @returns {{ granted: true, tmpDir: string, expRoot: string, dispose: () => void } | { granted: false, reason: string }}
 */
export function ensureInstanceTmpGrant({ sandboxPolicy, session, workspace, tmpdir, warn, options }) {
  if (!sandboxPolicy || typeof sandboxPolicy.registerWritableRoot !== "function") {
    return { granted: false, reason: "宿主无 sandboxPolicy.registerWritableRoot（旧宿主或注入受限），未登记 TMPDIR 可写根" };
  }
  if (!session) return { granted: false, reason: "无会话身份，拒绝登记" };
  let resolved;
  try {
    resolved = resolveInstanceTmpGrant(workspace, tmpdir, options);
  } catch (e) {
    return { granted: false, reason: `TMPDIR 授权判定异常（fail-closed）：${e?.message ?? e}` };
  }
  if (!resolved.ok) {
    if (typeof warn === "function") warn(`[dsh-graph-host] TMPDIR 授权拒绝（fail-closed）：${resolved.reason}`);
    return { granted: false, reason: resolved.reason };
  }
  try {
    const dispose = sandboxPolicy.registerWritableRoot(session, resolved.tmpDir);
    return { granted: true, tmpDir: resolved.tmpDir, expRoot: resolved.expRoot, dispose: typeof dispose === "function" ? dispose : () => {} };
  } catch (e) {
    return { granted: false, reason: `registerWritableRoot 失败（fail-closed）：${e?.message ?? e}` };
  }
}

/**
 * 解释本插件的宿主/启动器契约：隔离实例的 TMPDIR 是否来自启动器进程环境。
 * 返回该进程的 `process.env.TMPDIR`（未设置时返回空串，交由 resolveInstanceTmpGrant 拒绝）。
 * @returns {string}
 */
export function instanceTmpDirFromEnv() {
  return String(process.env.TMPDIR ?? "").trim();
}
