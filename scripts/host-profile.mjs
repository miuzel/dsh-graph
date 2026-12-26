#!/usr/bin/env node
/**
 * scripts/host-profile.mjs —— g-647 **真实宿主 profile 矩阵**入口（预检 / 安装 / 报告）。
 *
 * 为什么需要它：g-645 回归曾在「三个栈环境变量全空」的情况下被 helper 静默回落到本机全局 DSH，
 * 跑到几十分钟后才暴露跨版本差异；又一次整层无输出被反复取消/重启。本脚本把三件事前移：
 *   ① 运行**前**核对包齐备 / 版本 = profile / 不混栈 / 工具执行器能力形状，失配立即报出精确修复方式；
 *   ② 打印**实际** DSH/关键包版本、Node 版本、栈目录（矩阵证据的机读格式）；
 *   ③ 私有安装只落在仓库 `tmp/host-profiles/<profile>/`（npm 缓存也在 `tmp/npm-cache`），不写主 profile。
 *
 * 用法：
 *   node scripts/host-profile.mjs list                 # 列出三个 profile 与是否就绪（只读）
 *   node scripts/host-profile.mjs preflight [profile]  # 运行前预检（缺省 = 参考栈）
 *   node scripts/host-profile.mjs report [profile]     # 一行 JSON 报告（evidence 用）
 *   node scripts/host-profile.mjs install <profile>    # 在 tmp/host-profiles/<profile>/ 私有安装
 *   node scripts/host-profile.mjs install --all        # 三个 profile 全装（串行）
 *   node scripts/host-profile.mjs build-deps [--check] # 构建链依赖（esbuild/react/react-dom/yaml）装到 tmp/build-deps
 *   node scripts/host-profile.mjs install-shared <profile|--all>  # g-740：一次性安装到共享只读栈（tmp/host-stack/<profile>/，chmod a-w）
 *   node scripts/host-profile.mjs prep [--profile <p>] [--] <cmd>…  # g-740：唯一运行入口（共享只读栈一次导出 + 私有运行态 + 日志摘要 + 退出码透传）
 *
 * g-740（方案 B）：共享只读栈按版本固定在主树根 `tmp/host-stack/<profile>/`（或
 * `DSH_GRAPH_SHARED_HOST_STACK_DIR` 指向的只读根），执行者只读核对、不写入；每个 worktree 的
 * 私有运行态（DSH_HOME/TMPDIR/XDG_RUNTIME_DIR/npm/pnpm 缓存/日志）在**本 worktree** `tmp/env/` 下。
 *
 * 判定口径**不复制**：全部来自 `core/tests/_host-profiles.ts`（与真实宿主套件同一份实现）。
 * 本脚本只负责 CLI 与安装动作；它从不改产品代码、不碰共享 `node_modules`、不跑 pnpm。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const helperUrl = pathToFileURL(join(repoRoot, "core", "tests", "_host-profiles.ts")).href;
const P = await import(helperUrl);

const OS_SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15 };
const USAGE =
  "用法：node scripts/host-profile.mjs <list|preflight|report|install|install-shared|prep|build-deps> [profile|--all]\n"
  + "      node scripts/host-profile.mjs prep [--profile <p>] [--] <command…>   # 唯一运行入口（g-740）\n"
  + `  已知 profile：${P.HOST_PROFILES.join(" / ")}（参考栈 = ${P.REFERENCE_HOST_PROFILE}）\n`
  + `  共享只读栈根：${P.sharedHostStackRoot()}（DSH_GRAPH_SHARED_HOST_STACK_DIR 可覆盖）`;

const [cmd, ...rest] = process.argv.slice(2);

/** 三个 profile 的私有 npm 缓存/日志也都固定在仓库 tmp/（判据 2：不污染全局 npm cache）。 */
function npmEnv() {
  const cache = join(repoRoot, "tmp", "npm-cache");
  const logs = join(repoRoot, "tmp", "npm-logs");
  mkdirSync(cache, { recursive: true });
  mkdirSync(logs, { recursive: true });
  return { ...process.env, npm_config_cache: cache, NPM_CONFIG_LOGS_DIR: logs };
}

/**
 * 在 `tmp/host-profiles/<profile>/` 私有安装整栈。
 * `--force` 只用于绕开「严格 peer 把预发布 cordis 判出区间」的 npm ERESOLVE（g-642 已记录该安装期现象）；
 * `--ignore-scripts` 保证安装只解包、不执行任何宿主构建脚本。
 */
function install(profile) {
  const dir = P.profileDir(profile);
  mkdirSync(dir, { recursive: true });
  const spec = `@deepseek-ai/dsh@${profile}`;
  process.stderr.write(`[host-profile] install ${spec} → ${dir}（缓存/日志在仓库 tmp/）\n`);
  execFileSync(
    "npm",
    ["install", "--no-save", "--no-audit", "--no-fund", "--force", "--ignore-scripts", "--silent", "--prefix", dir, spec],
    { stdio: "inherit", env: npmEnv() },
  );
  const binding = P.resolveHostProfile(profile, process.env);
  const report = P.preflightHostProfile(binding);
  if (report.problems.length > 0) {
    throw new Error(`安装后预检仍未通过（${profile}）：\n  - ${report.problems.join("\n  - ")}`);
  }
  return report;
}

/**
 * **构建链依赖**（g-647 返工，评审 F1）：构建链测试（`g348`/`g353`/`g359` 等）会在沙箱里跑真实的
 * `bash scripts/build.sh`，它依赖 `esbuild`/`react`/`react-dom`/`yaml`（`scripts/build-standalone.mjs` 直接
 * `require('esbuild')`）。这些是**根 package.json 的 devDependency**；attempt 工作树的 `node_modules`
 * 是指向主树的软链，主树没装它们时这 6 例会以 `Cannot find module 'esbuild'` 判红 —— 那是**环境缺口**，
 * 不是产品缺陷，但会让「照文档跑全集」的人得到与文档不符的假红。
 *
 * 本命令把它们私有安装到仓库 `tmp/build-deps/`（缓存也在 `tmp/npm-cache`），并提示用 `NODE_PATH` 指过去：
 *   `NODE_PATH="$PWD/tmp/build-deps/node_modules" node scripts/run-tests.mjs`
 * **从不**写共享 `node_modules`、不跑 pnpm、不碰主树。
 */
const BUILD_DEPS = ["esbuild@0.28.2", "react@19.3.1", "react-dom@19.3.1", "yaml@^2.9.1"];

function buildDepsDir() {
  return join(repoRoot, "tmp", "build-deps");
}

function buildDepsStatus() {
  const dir = buildDepsDir();
  const missing = ["esbuild", "react", "react-dom", "yaml"].filter((name) => !existsSync(join(dir, "node_modules", name)));
  return { dir, missing };
}

function installBuildDeps() {
  const { dir, missing } = buildDepsStatus();
  if (missing.length === 0) {
    process.stdout.write(`[host-profile] build-deps 已就绪：${join(dir, "node_modules")}\n`);
    return;
  }
  mkdirSync(dir, { recursive: true });
  process.stderr.write(`[host-profile] install build-deps（缺 ${missing.join(", ")}）→ ${dir}\n`);
  execFileSync(
    "npm",
    ["install", "--no-save", "--no-audit", "--no-fund", "--force", "--ignore-scripts", "--silent",
      "--prefix", dir, ...BUILD_DEPS],
    { stdio: "inherit", env: npmEnv() },
  );
  const after = buildDepsStatus();
  if (after.missing.length > 0) throw new Error(`build-deps 安装后仍缺：${after.missing.join(", ")}`);
  process.stdout.write(
    `[host-profile] build-deps 就绪：${join(dir, "node_modules")}\n`
    + `  用法：NODE_PATH="${join(dir, "node_modules")}" node scripts/run-tests.mjs\n`,
  );
}

/** g-740：本 worktree 私有运行态根（realpath 复核，软链越界即拒绝）。 */
function privateEnvRoot() {
  const root = join(repoRoot, "tmp", "env");
  mkdirSync(root, { recursive: true });
  const real = realpathSync(root);
  const repoReal = realpathSync(repoRoot);
  const allowed = real === join(repoReal, "tmp") || real.startsWith(join(repoReal, "tmp") + sep);
  if (!allowed) throw new Error(`私有运行态根 ${root} 经 realpath 解析为 ${real}，不在本 worktree ${repoReal}/tmp 内（软链越界）`);
  return real;
}

function symlinkHint() {
  const link = join(repoRoot, "node_modules");
  try {
    if (lstatSync(link).isSymbolicLink()) {
      return `node_modules 是软链（→ ${resolve(dirname(link), readlinkOrEmpty(link))}）：禁止在该 worktree 运行 pnpm；只用 bash scripts/build.sh 与 ./node_modules/.bin/*`;
    }
  } catch { /* absent */ }
  return "";
}
function readlinkOrEmpty(p) {
  try { return readlinkSync(p); } catch { return ""; }
}

/** 一次性导出本 worktree 私有运行态（判据 4）：写在 tmp/env/<profile>/env.sh，供 `source`。 */
function privateEnvVars(profile) {
  const root = privateEnvRoot();
  const base = join(root, profile);
  const dirs = {
    DSH_HOME: join(base, "dsh-home"),
    TMPDIR: join(base, "tmp"),
    XDG_RUNTIME_DIR: join(base, "xdg-runtime"),
    npm_config_cache: join(base, "npm-cache"),
    PNPM_HOME: join(base, "pnpm-home"),
    pnpm_config_store_dir: join(base, "pnpm-store"),
    DSH_GRAPH_BUILD_DEPS: join(base, "build-deps"),
    logs: join(base, "logs"),
  };
  return { root, base, dirs };
}

/**
 * g-757：宿主 prep 的**干净沙箱根**（供 `core/tests/_clean-sandbox.ts` 的 g-681 用例组使用）。
 *
 * g-740 prep 把进程 `TMPDIR` 设为 worktree 私有运行态 `<worktree>/tmp/env/<profile>/tmp`，其祖先链必经
 * worktree 与主树 `.dsh-graph` —— 而 g-681 要求干净沙箱「仓库外、祖先链无 `.dsh-graph`、非 Git 工作树」。
 * 因此 prep 在**宿主 `os.tmpdir()`** 下为本次调用独占建一个干净根（`mkdtemp` 随机名，祖先链现场自证：
 * 无 `.dsh-graph`、无 `.git`），通过 `DSH_GRAPH_HOST_PREP_ROOT` 导出；`_clean-sandbox` 在此会话内把
 * 沙箱根解析到 `<prepRoot>/clean-sandbox/`，prep 结束时（成功/失败，先于日志清理/保留）整体删除。
 * 不改 g-740 的私有运行态 TMPDIR/DSH_HOME，也不改全局 TMPDIR；其他 worktree 读不到不属于自己的根。
 *
 * 在宿主的临时根本身不干净（祖先链有 `.dsh-graph` 或位于 Git 工作树内，如有人把 TMPDIR 指进仓库）时
 * 拒绝分配（返回 null）并提示，不悄悄回落。
 */
function allocateHostPrepTmp() {
  // g-757：嵌套 prep（测试里的 prep 在另一个 prep 会话内运行）继承的 TMPDIR 已是 worktree 私有运行态，
  // 不能当宿主临时根；此时在外层 prep 的干净根（宿主 os.tmpdir() 下、已自证干净）里再分一个本次独占的子根。
  // 单层 prep（常规情形）走宿主 os.tmpdir()。
  const parent = (process.env.DSH_GRAPH_HOST_PREP_ROOT ?? "").trim();
  let base;
  if (parent) {
    try { base = realpathSync(parent); } catch { return { root: null, problem: `外层 prep 干净根不可用：${parent}` }; }
  } else {
    try { base = realpathSync(tmpdir()); } catch { return { root: null, problem: `宿主临时目录不可用：${tmpdir()}` }; }
  }
  const hit = ancestorHit(base);
  if (hit) return { root: null, problem: `宿主临时目录 ${base} 不安全（${hit}），无法分配干净沙箱根；请检查 TMPDIR/系统临时目录` };
  let root;
  try {
    const dir = realpathSync(mkdtempSync(join(base, "dsh-graph-host-prep-")));
    root = dir;
    // 独占（0700）：本次调用专属，其他用户不可读写；该根内只承载本次测试的干净沙箱。
    chmodSync(dir, 0o700);
  } catch (error) {
    return { root: null, problem: `无法在 ${base} 下创建 prep 干净沙箱根：${error?.message ?? error}` };
  }
  const real = realpathSync(root);
  const after = ancestorHit(real);
  if (after) {
    try { rmSync(real, { recursive: true, force: true }); } catch { /* ignore */ }
    return { root: null, problem: `新建的 prep 干净根 ${real} 祖先链不安全（${after}）` };
  }
  return { root: real, problem: null };
}

/** child 是否等于 parent 或位于其下（realpath 后比较）。 */
function isSameOrUnder(child, parent) {
  const c = (() => { try { return realpathSync(child); } catch { return child; } })();
  const p = (() => { try { return realpathSync(parent); } catch { return parent; } })();
  return c === p || c.startsWith(p + sep);
}

/** 祖先链上是否含 `.dsh-graph` 或 `.git`（自根向上，含自身；命中返回 `dir/name`）。 */
function ancestorHit(dir) {
  let cur = dir;
  for (;;) {
    for (const name of [".dsh-graph", ".git"]) {
      if (existsSync(join(cur, name))) return join(cur, name);
    }
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function writePrivateEnv(base, vars) {
  const lines = ["# g-740：本 worktree 私有运行态（由 node scripts/host-profile.mjs prep 生成/校验，勿手改）"];
  for (const [key, value] of Object.entries(vars)) lines.push(`export ${key}=${shellQuote(value)}`);
  lines.push("umask 077");
  const envSh = join(base, "env.sh");
  writeFileSync(envSh, lines.join("\n") + "\n");
  return envSh;
}

/** 共享只读栈安装（判据 1/2/3）：只装一次，装完 chmod a-w（目录与文件去写位）。 */
function installShared(profile) {
  const dir = P.sharedProfileDir(profile);
  const root = P.sharedHostStackRoot();
  const scope = P.sharedProfileScopeDir(profile);
  const existing = existsSync(scope)
    ? P.preflightHostProfile({ profile, dir: scope, source: "shared-stack" })
    : null;
  if (existing && existing.problems.length === 0) {
    makeReadOnly(dir);
    return existing;
  }
  if (existsSync(dir)) {
    // 不完整/版本不匹配：显式重建（只动本 profile 目录）
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(dir, { recursive: true });
  const spec = `@deepseek-ai/dsh@${profile}`;
  process.stderr.write(`[host-profile] install-shared ${spec} → ${dir}（共享只读栈根 ${root}；缓存/日志在当前 worktree tmp/）\n`);
  execFileSync(
    "npm",
    ["install", "--no-save", "--no-audit", "--no-fund", "--force", "--ignore-scripts", "--silent", "--prefix", dir, spec],
    { stdio: "inherit", env: npmEnv() },
  );
  const report = P.preflightHostProfile({ profile, dir: scope, source: "shared-stack" });
  if (report.problems.length > 0) {
    throw new Error(`共享栈安装后预检仍未通过（${profile}）：\n  - ${report.problems.join("\n  - ")}`);
  }
  makeReadOnly(dir);
  return report;
}

function makeReadOnly(dir) {
  const walk = (p) => {
    let st;
    try { st = lstatSync(p); } catch { return; }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) walk(join(p, name));
      try { chmodSync(p, st.mode & ~0o222); } catch { /* ignore */ }
    } else if (st.isFile()) {
      try { chmodSync(p, st.mode & ~0o222); } catch { /* ignore */ }
    }
  };
  walk(dir);
}

/**
 * 共享栈只读核对（判据 2/3）：版本匹配 + 文件齐备 + 不可写（或用户是 root 时只记录提示）。
 * 返回 { ok, problems, writable }。
 */
function checkSharedReadOnly(profile, scope) {
  const report = P.preflightHostProfile({ profile, dir: scope, source: "shared-stack" });
  const problems = [...report.problems];
  let writable = false;
  try {
    const st = statSync(scope);
    if ((st.mode & 0o222) !== 0) writable = true;
  } catch { /* missing handled above */ }
  if (writable) {
    problems.push(`共享栈 ${scope} 仍有写位（应为只读）：请用 node scripts/host-profile.mjs install-shared ${profile} 重新固化，或 chmod -R a-w ${P.sharedProfileDir(profile)}`);
  }
  return { ok: problems.length === 0, problems, report };
}

/** g-740 唯一运行入口：共享只读栈一次导出 + 私有运行态 + 日志摘要 + 真实退出码透传。 */
async function prep(argv) {
  let profileArg = null;
  let i = 0;
  for (; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") { i += 1; break; }
    if (a === "--profile" || a === "--profiles") { profileArg = argv[i + 1]; i += 1; continue; }
    if (a === "--help" || a === "-h") { process.stdout.write(`${USAGE}\n`); return 0; }
    break;
  }
  const command = argv.slice(i);
  if (command.length === 0) {
    process.stderr.write(`prep 需要一个命令（例：prep --profile 0.3.0 -- node scripts/run-tests.mjs …）\n${USAGE}\n`);
    return 2;
  }
  let profile;
  let binding;
  try {
    profile = P.selectHostProfile(profileArg ?? process.env.DSH_GRAPH_HOST_PROFILE ?? undefined, process.env);
    binding = P.resolveSharedHostProfile(profile, process.env);
  } catch (error) {
    process.stderr.write(`[host-prep] PREFLIGHT-FAIL ${error?.message ?? error}\n`);
    return 1;
  }
  const isSharedDefault = binding.source === "shared-stack";
  if (isSharedDefault || binding.source === "explicit-env") {
    const chk = checkSharedReadOnly(profile, binding.dir);
    if (!chk.ok) {
      process.stderr.write(
        `[host-prep] SHARED-STACK-FAIL profile=${profile} dir=${binding.dir}\n`
        + chk.problems.map((p) => `  - ${p}\n`).join("")
        + `  共享栈为只读，执行者不得写入；需要重建/补齐时由主管一次性执行：node scripts/host-profile.mjs install-shared ${profile}\n`,
      );
      return 1;
    }
  }
  const { base, dirs } = privateEnvVars(profile);
  for (const d of [dirs.DSH_HOME, dirs.TMPDIR, dirs.XDG_RUNTIME_DIR, dirs.npm_config_cache, dirs.PNPM_HOME, dirs.pnpm_config_store_dir, dirs.DSH_GRAPH_BUILD_DEPS, dirs.logs]) {
    mkdirSync(d, { recursive: true });
    const real = realpathSync(d);
    if (!real.startsWith(base + sep)) {
      process.stderr.write(`[host-prep] PRIVATE-ENV-FAIL ${d} 经 realpath 解析为 ${real}，不在本 worktree 私有根 ${base} 内（软链越界）\n`);
      return 1;
    }
  }
  // g-757：本次调用的干净沙箱根（宿主临时根下，祖先链自证干净）；与 g-740 私有运行态并列导出，互不替代。
  const cleanPrep = allocateHostPrepTmp();
  if (cleanPrep.root === null) {
    process.stderr.write(`[host-prep] CLEAN-ROOT-FAIL ${cleanPrep.problem}\n`);
    return 1;
  }
  const prepBase = realpathSync((process.env.DSH_GRAPH_HOST_PREP_ROOT ?? "").trim() || tmpdir());
  // g-757：清理只删**本次调用独占创建**的 prep 根（其祖先链上不得有别的 prep 根）。
  // 嵌套 prep 继承的 TMPDIR 是 worktree 私有运行态，而 run-tests 的干净事件通道目录等也在该 TMPDIR 下，
  // 不能把外层 prep 的根当成自己的删除对象。
  const disposePrepTmp = () => {
    try {
      const real = realpathSync(cleanPrep.root);
      if (!isSameOrUnder(real, prepBase) || real === prepBase) return;
      let cur = real;
      let owned = false;
      while (cur !== prepBase) {
        if (cur && cur !== real && basename(cur).startsWith("dsh-graph-host-prep-")) return; // 位于另一个 prep 根之下：不删
        const parentDir = dirname(cur);
        if (parentDir === cur) break;
        cur = parentDir;
        if (cur === prepBase) { owned = true; break; }
      }
      if (owned && basename(real).startsWith("dsh-graph-host-prep-")) {
        rmSync(real, { recursive: true, force: true });
      }
    } catch { /* ignore */ }
  };
  const envVars = {
    DSH_GRAPH_HOST_PROFILE: profile,
    DSH_GRAPH_HOST_STACK_DIR: binding.dir,
    DSH_HOME: dirs.DSH_HOME,
    TMPDIR: dirs.TMPDIR,
    XDG_RUNTIME_DIR: dirs.XDG_RUNTIME_DIR,
    XDG_CACHE_HOME: join(base, "xdg-cache"),
    npm_config_cache: dirs.npm_config_cache,
    npm_config_logs_dir: join(dirs.logs, "npm"),
    PNPM_HOME: dirs.PNPM_HOME,
    pnpm_config_store_dir: dirs.pnpm_config_store_dir,
    // 与 privateEnvVars 的 DSH_GRAPH_BUILD_DEPS 口径一致：prep 壳内构建（bash scripts/build.sh / build-standalone.mjs）
    // 需要该变量指向 build-deps 根（否则 standalone 步骤找不到 esbuild）；这里只导出，不自动安装。
    DSH_GRAPH_BUILD_DEPS: dirs.DSH_GRAPH_BUILD_DEPS,
    // g-757：本 worktree 根 + 本次调用的干净沙箱根（宿主临时根下、祖先链自证无 .dsh-graph/.git）。
    DSH_GRAPH_TEST_REPO_ROOT: realpathSync(repoRoot),
    DSH_GRAPH_HOST_PREP_ROOT: cleanPrep.root,
  };
  const envSh = writePrivateEnv(base, envVars);
  const env = { ...process.env, ...envVars, DSH_GATE_DISCOVERY: "explicit", DSH_GATE_DSH_ROOT: binding.dir };
  delete env.G505_HOST_STACK_DIR;
  delete env.G507_HOST_STACK_DIR;
  const hint = symlinkHint();
  if (hint) process.stderr.write(`[host-prep] 提示：${hint}\n`);
  // 每个 run 一份临时日志目录；成功清理，失败保留诊断（判据 5）。
  const runId = `${Date.now()}-${process.pid}`;
  const runDir = join(dirs.logs, "runs", runId);
  mkdirSync(runDir, { recursive: true });
  const logPath = join(runDir, "run.log");
  const started = Date.now();
  process.stderr.write(`[host-prep] profile=${profile} source=${binding.source} stack=${binding.dir} DSH_HOME=${dirs.DSH_HOME} TMPDIR=${dirs.TMPDIR} XDG_RUNTIME_DIR=${dirs.XDG_RUNTIME_DIR} env=${envSh} run=${runDir} START\n`);
  // 日志经 tee 式落盘：输出仍直通终端，同时保留完整日志供失败诊断。
  const commandLine = `${shellQuote(command[0])} ${command.slice(1).map(shellQuote).join(" ")}`;
  let result;
  try {
    result = spawnSync("bash", ["-o", "pipefail", "-c", `${commandLine} 2>&1 | tee ${shellQuote(logPath)}`, ], { cwd: repoRoot, env, stdio: ["ignore", "inherit", "inherit"] });
  } finally {
    disposePrepTmp();
  }
  const exit = result.signal ? 128 + (OS_SIGNALS[result.signal] ?? 0) : (result.status ?? 1);
  const ms = Date.now() - started;
  // 汇总（判据 5）：收敛信号；完整输出在日志文件（失败保留、成功清理）。
  const summary = `[host-prep] profile=${profile} exit=${exit} ms=${ms} log=${exit === 0 ? "(cleaned)" : logPath}`;
  process.stderr.write(`\n${summary}\n`);
  if (exit === 0 && result.signal === null) {
    try { rmSync(runDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return exit;
}

function statusOf(profile) {
  try {
    const binding = P.resolveHostProfile(profile, process.env);
    const report = P.preflightHostProfile(binding);
    return { ok: report.problems.length === 0, binding, report };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

try {
  if (!cmd || cmd === "--help" || cmd === "-h") {
    process.stdout.write(`${USAGE}\n`);
    process.exit(cmd ? 0 : 2);
  }
  if (cmd === "list") {
    for (const profile of P.HOST_PROFILES) {
      const state = statusOf(profile);
      const tag = profile === P.REFERENCE_HOST_PROFILE ? " (reference)" : "";
      if (state.ok) {
        process.stdout.write(`ready    ${profile}${tag}\t${state.report.dsh}\t${state.binding.dir}\t${state.binding.source}\n`);
      } else {
        const why = state.error ? state.error.split("\n")[0] : state.report.problems[0];
        process.stdout.write(`missing  ${profile}${tag}\t${why}\n`);
      }
    }
    process.exit(0);
  }
  if (cmd === "preflight" || cmd === "report") {
    const profile = rest[0];
    const binding = P.resolveHostProfile(profile, process.env);
    const report = P.preflightHostProfile(binding);
    if (cmd === "report") {
      process.stdout.write(`${P.describeHostProfile(report)}\n`);
    } else {
      process.stdout.write(`profile=${report.profile} source=${report.source} node=${report.node} dir=${report.dir}\n`);
      process.stdout.write(`dsh=${report.dsh ?? "missing"} toolExecutor=${report.toolExecutor ?? "missing"}\n`);
      for (const name of [...P.HOST_FIXTURE_PACKAGES, ...P.TOOL_EXECUTOR_PACKAGES]) {
        process.stdout.write(`  ${name}=${report.packages[name] ?? "missing"}\n`);
      }
    }
    if (report.problems.length > 0) {
      process.stderr.write(`预检失败：\n  - ${report.problems.join("\n  - ")}\n`
        + `修复：node scripts/host-profile.mjs install-shared ${report.profile}（共享只读栈）或 install ${report.profile}（本 worktree 私有）\n`);
      process.exit(1);
    }
    process.stdout.write("preflight=PASS\n");
    process.exit(0);
  }
  if (cmd === "install-shared") {
    const target = rest[0];
    if (!target) { process.stderr.write(USAGE + "\n"); process.exit(2); }
    const profiles = target === "--all" ? [...P.HOST_PROFILES] : [P.selectHostProfile(target)];
    for (const profile of profiles) {
      const report = installShared(profile);
      process.stdout.write(`installed-shared ${P.describeHostProfile(report)}\n`);
    }
    process.exit(0);
  }
  if (cmd === "prep") {
    process.exit(await prep(rest));
  }
  if (cmd === "build-deps") {
    if (rest[0] === "--check") {
      const st = buildDepsStatus();
      process.stdout.write(
        st.missing.length === 0
          ? `[host-profile] build-deps 就绪：${join(st.dir, "node_modules")}\n`
          : `[host-profile] build-deps 缺失：${st.missing.join(", ")}（修复：node scripts/host-profile.mjs build-deps）\n`,
      );
      process.exit(st.missing.length === 0 ? 0 : 1);
    }
    installBuildDeps();
    process.exit(0);
  }
  if (cmd === "install") {
    const target = rest[0];
    if (!target) { process.stderr.write(USAGE + "\n"); process.exit(2); }
    const profiles = target === "--all" ? [...P.HOST_PROFILES] : [P.selectHostProfile(target)];
    for (const profile of profiles) {
      const report = install(profile);
      process.stdout.write(`installed ${P.describeHostProfile(report)}\n`);
    }
    process.exit(0);
  }
  process.stderr.write(`未知子命令：${cmd}\n${USAGE}\n`);
  process.exit(2);
} catch (error) {
  process.stderr.write(`${error?.name ?? "Error"}: ${error?.message ?? error}\n`);
  process.exit(1);
}
