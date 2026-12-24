#!/usr/bin/env node
/**
 * scripts/isolated-dsh-instance.mjs —— g-742：隔离 DSH Web profile 实例启动器
 *
 * 定位（负责人 2026-12-23 15:00 明确）：只用来启动一个独立的 Web profile——从现有宿主复制一份
 * credential 到隔离的独立 profile（受支持方式，不打印值）、把待测试插件（tgz 或 npm 版本）安装到
 * 这个独立 profile、启动私有端口的 `dsh web` 并报告就绪 URL；会话由人在浏览器里直接操作这个 profile。
 * 脚本内不自动驱动会话/smoke，不要求任何 API key。
 *
 *   preflight   只读预检：隔离准入、端口、credential 是否可复制（不读值）、工具
 *   start       预检通过后：建私有运行态（全部在 expRoot 内）→ 复制 credential（0600）→ 装宿主/插件 → 后台启动 `dsh web`
 *   verify      核对实际加载的插件版本、tgz sha256、graph root 私有与 credential 已复制（只读元数据，不读值）
 *   status      列出本实验登记的实例状态（只读）
 *   stop        只终止本实验状态文件登记的 PID 及其进程组，等待端口释放；不删除日志
 *   credential  可选：从现有宿主 profile 复制 credential 到本实验独立 profile（start 自动执行；可单独重跑）
 *   record      把 A/B 指标结果写成统一格式（JSONL）并校验维度齐全
 *   config-schema 输出配置字段说明
 *
 * 正式交付脚本不提供任何绕过隔离准入的环境开关：默认拒绝口径始终成立（路径位于正式仓库/worktree 内、
 * linked worktree、端口 3080/44860/46101、前导零/非法端口、空路径一律拒绝且零写入）。
 * 验证用的一次性 harness（仓库外独立 git repo，或测试中临时构造）不得进入交付脚本。
 *
 * 约束（与 scripts/dsh-test-web.sh 的契约一致，不复制第二套口径）：
 *   - 模拟项目位于任何真实仓库及其 worktrees 之外，必须是独立 git 仓库（非 linked worktree：.git 不能是文件，
 *     git common-dir 不能等于正式仓库）；
 *   - 实验根（私有 DSH_HOME / TMPDIR / XDG / 日志 / workspace）全部落在配置给出的 expRoot 内，不回落仓库 tmp/；
 *     canonical 化后落在正式仓库、其 worktree 或生产 HOME 的 .dsh 内一律拒绝；/tmp 等仓库外目录允许（跨开机不持久，日志不自动删除由用户负责）；
 *   - 端口拒绝 3080 / 44860 / 46101、非法端口与前导零；空路径拒绝；
 *   - credential：从现有宿主 profile 的受支持凭据文件（$DSH_HOME/.credentials.yaml，宿主 0.3.0-rc.4 的
 *     dsh-credentials-local 约定）原样字节复制到本实验私有 DSH_HOME 的 .credentials.yaml（目录 0700、文件 0600），
 *     只复制该文件；脚本从不打印/记录其内容、不把值写进日志/状态/summary；宿主文件缺失或权限不安全时明确提示并继续（可在 Web 配置页配置）；
 *   - 实例一次性访问 token 只在内存中（__serve 写入 expRoot 内 0600 的 instance-access.json，仅供本机 API 访问，不进日志/状态），写入 web.log / start.log 前一律遮罩；
 *   - 只停本实验登记的 PID；不删除实验日志。
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF_DIR = dirname(fileURLToPath(import.meta.url));
const SELF_FILE = fileURLToPath(import.meta.url);
/** 脚本自身所在仓库树（脚本目录的父目录，canonical）；仓库外独立拷贝运行时为 null。 */
const SELF_TREE_REAL = (() => { try { return realpathSync(resolve(SELF_DIR, "..")); } catch { return resolve(SELF_DIR, ".."); } })();

const EXIT_USAGE = 2;
const EXIT_BLOCKED = 1;
function gitCommonDir(path) {
  const r = spawnSync("git", ["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const out = (r.stdout || "").trim().split("\n")[0];
  if (!out) return null;
  try { return realpathSync(out); } catch { return resolve(out); }
}
function gitToplevelRaw(path) {
  const r = spawnSync("git", ["-C", path, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const top = (r.stdout || "").trim();
  if (!top) return null;
  return realpathOrResolve(top);
}
/**
 * 定位正式主仓库（脚本所在目录即正式仓库树内时才启用）：
 *   - 脚本所在目录的 git 顶层 + common-dir 都必须能解析；common-dir 解析失败则 fail-closed（exit 2），
 *     绝不静默回落为「脚本父目录」（否则仓库外运行会把整片父目录误当正式仓库，合法实验全被拒）；
 *   - 脚本不在任何 git 仓库内运行（例如仓库外拷贝/独立部署）时，拒绝集合为空：只保留
 *     HOME/.dsh、.dsh-graph、端口、expRoot 越界等其它准入，不再臆造「正式仓库」。
 * 正式主仓库根 = common-dir 的父目录（worktree 运行时 common-dir 恒指向主仓库 `.git`）。
 */
export function repoInfo(dir = SELF_DIR) {
  const top = gitToplevelRaw(dir);
  if (top === null) return { rejectRoots: [], commonDir: null };
  const common = gitCommonDir(top);
  if (common === null) {
    process.stderr.write(`错误：无法解析脚本所在仓库的 git common-dir（git -C ${top} rev-parse --git-common-dir 失败），拒绝静默回落\n`);
    process.exit(EXIT_USAGE);
  }
  const mainRoot = realpathOrResolve(dirname(common));
  return { rejectRoots: [...new Set([mainRoot, top])], commonDir: common };
}
const REPO_INFO = repoInfo();
/** 正式仓库拒绝集合（正式主仓库根 + 脚本所在工作树；非仓库内运行为空）。无任何放宽开关。 */
const REPO_REJECT_ROOTS = REPO_INFO.rejectRoots;
const REPO_COMMON_DIR = REPO_INFO.commonDir;
/** 保留端口：生产实例与 g-731/g-734 遗留实例（固定拒绝）。 */
export const FORBIDDEN_PORTS = new Set([3080, 44860, 46101]);
export const FORBIDDEN_PORTS_TEXT = [...FORBIDDEN_PORTS].join(" / ");
/** A/B 指标记录必须包含的维度。 */
export const RECORD_DIMENSIONS = [
  "suite", "arm", "task", "runId", "startedAt",
  "model", "mode", "profile", "baseline",
  "prepMs", "execMs", "reviewMs", "wallMs",
  "tokens.input", "tokens.output", "tokens.cacheRead",
  "tests.set", "tests.count", "tests.ms", "tests.exit",
  "candidateQuality.verdict", "candidateQuality.summary",
];

export { REPO_REJECT_ROOTS, REPO_COMMON_DIR };

function fail(msg, code = EXIT_USAGE) {
  process.stderr.write(`错误：${msg}\n`);
  process.exit(code);
}
function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
function isInside(child, parent) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
function realpathOrResolve(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

/** 端口判定与 dsh-test-web.sh 同口径；返回 null 表示合法。 */
export function validatePort(raw) {
  const s = raw === undefined || raw === null ? "" : String(raw);
  if (s === "") return "端口为空";
  if (!/^[0-9]+$/.test(s)) return `非法端口：${s}`;
  if (s.length > 1 && s.startsWith("0")) return `非法端口：${s}（禁止前导零）`;
  const n = Number(s);
  if (!(n >= 1 && n <= 65535)) return `非法端口：${s}（必须为 1-65535）`;
  if (FORBIDDEN_PORTS.has(n)) return `拒绝端口 ${n}（保留端口：${FORBIDDEN_PORTS_TEXT}）`;
  return null;
}

function portInUse(port) {
  const ss = spawnSync("ss", ["-H", "-ltn"], { encoding: "utf8" });
  if (ss.status === 0) {
    const hit = (ss.stdout || "").split("\n").some((line) => line.trim().split(/\s+/)[3]?.endsWith(`:${port}`));
    if (hit) return true;
  }
  const r = spawnSync(process.execPath, ["-e",
    'const net=require("net");const s=net.createServer();s.once("error",()=>process.exit(1));s.listen(Number(process.argv[1]),"127.0.0.1",()=>s.close(()=>process.exit(0)));',
    String(port)], { encoding: "utf8" });
  return r.status !== 0;
}

// ── 配置 ────────────────────────────────────────────────────────────────────
const CONFIG_FIELDS = {
  expRoot: "实验根（隔离区，绝对路径）；私有 DSH_HOME/TMPDIR/XDG/日志/运行态/状态全部落在其内",
  workspace: "模拟项目仓库路径（绝对路径，独立 git repo，位于任何真实仓库及 worktrees 之外）",
  hostVersion: "DSH 宿主版本（如 0.3.0-rc.4）",
  port: "实例端口（拒绝 3080 / 44860 / 46101、非法值、前导零）",
  plugin: "{ \"kind\": \"tgz\", \"path\": \"/abs/x.tgz\" } 或 { \"kind\": \"version\", \"version\": \"1.7.0-alpha\" } 二选一（version = 经 `dsh plugin add dsh-graph@<version>` 装到私有 profile）",
  hostStack: "可选：已安装宿主栈目录（含 node_modules/.bin/dsh），给出时跳过宿主安装",
  host: "可选：--host 值",
  logDir: "可选：日志目录（默认 <expRoot>/logs；规范化后必须在 expRoot 内）",
  pluginVersion: "可选：期望的插件版本（校验 tgz / 已装版本；kind=version 时可代作 version）",
};
export function configSchema() {
  return {
    fields: CONFIG_FIELDS, forbiddenPorts: [...FORBIDDEN_PORTS],
    credentials: { hostFile: "$DSH_HOME/.credentials.yaml（宿主 0.3.0-rc.4 受支持存储；DSH_HOME 默认 ~/.dsh）", note: "start 时原样字节复制到私有 DSH_HOME/.credentials.yaml（目录 0700/文件 0600），只复制该文件；值从不打印/记录/写入日志与 summary；宿主文件缺失或权限不安全时明确提示，可在私有实例 Web 配置页填写" },
    abRecordDimensions: RECORD_DIMENSIONS,
  };
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) { out._.push(a); continue; }
    const key = a.slice(2);
    if (key === "help") { out.help = true; continue; }
    if (key === "no-wait" || key === "json") { continue; }
    if (i + 1 >= argv.length) fail(`${a} 需要一个值`);
    out[key] = argv[++i];
  }
  return out;
}

function parseConfigFile(path) {
  let text;
  try { text = readFileSync(path, "utf8"); } catch (e) { fail(`无法读取配置 ${path}：${e.message}`); }
  try { return JSON.parse(text); } catch {
    // 极简 KEY=VALUE 行（# 注释），不引入 YAML 依赖
    const cfg = {};
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 0) fail(`配置行非法：${line}`);
      cfg[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    return cfg;
  }
}

function loadConfig(args) {
  const configPath = args.config ?? args._[1];
  if (!configPath) fail("需要 --config <file>（config-schema 查看字段）");
  const cfg = parseConfigFile(configPath);
  if (!cfg || typeof cfg !== "object") fail("配置必须是对象");
  for (const k of ["expRoot", "workspace", "hostVersion", "port", "hostStack", "tgz", "pluginVersion", "host", "logDir"]) {
    if (args[k] !== undefined) cfg[k] = args[k];
  }
  // 兼容简单写法：tgz=path 等价于 plugin.kind=tgz
  if (args.tgz !== undefined && cfg.plugin === undefined) cfg.plugin = { kind: "tgz", path: args.tgz };
  return { configPath, cfg };
}

// ── 隔离准入（全部在任何 mkdir/install 之前）──────────────────────────────
export function resolvePaths(cfg) {
  const expRootRaw = cfg.expRoot;
  if (!expRootRaw || !String(expRootRaw).trim()) fail("expRoot 为空", EXIT_BLOCKED);
  if (!isAbsolute(String(expRootRaw))) fail(`expRoot 必须是绝对路径：${expRootRaw}`, EXIT_BLOCKED);
  const expRoot = realpathOrResolve(String(expRootRaw));
  const wsRaw = cfg.workspace;
  if (!wsRaw || !String(wsRaw).trim()) fail("workspace 为空", EXIT_BLOCKED);
  if (!isAbsolute(String(wsRaw))) fail(`workspace 必须是绝对路径：${wsRaw}`, EXIT_BLOCKED);
  const workspace = realpathOrResolve(String(wsRaw));
  // logDir 不得静默改写：绝对路径原样取 canonical 再判 isInside；相对路径相对 expRoot（可含 ../ 越界，随后由 checkIsolation 拒绝）。
  let logDir;
  if (cfg.logDir === undefined || cfg.logDir === null || String(cfg.logDir).trim() === "") logDir = realpathOrResolve(join(expRoot, "logs"));
  else if (isAbsolute(String(cfg.logDir))) logDir = realpathOrResolve(String(cfg.logDir));
  else logDir = realpathOrResolve(resolve(expRoot, String(cfg.logDir)));
  const dshHome = realpathOrResolve(join(expRoot, "dsh-home"));
  return {
    expRoot, workspace, logDir, dshHome,
    tmpDir: join(expRoot, "tmp"), xdgRuntime: join(expRoot, "xdg-runtime"), xdgCache: join(expRoot, "xdg-cache"),
    npmCache: join(expRoot, "npm-cache"), pnpmStore: join(expRoot, "pnpm-store"),
    pnpmHome: join(expRoot, "pnpm-home"), runtimeDir: join(expRoot, "runtime"),
    stateFile: join(expRoot, "instance.json"), secretFile: join(expRoot, "instance-access.json"),
    summaryDir: join(expRoot, "summaries"), credentialFile: join(expRoot, "dsh-home", ".credentials.yaml"),
  };
}

function gitToplevel(path) {
  const r = spawnSync("git", ["-C", path, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const top = (r.stdout || "").trim();
  if (!top) return null;
  try { return realpathSync(top); } catch { return top; }
}
/** 目录祖先链上所有 git 顶层（用于发现 workspace 落在某个仓库树内；包含 worktree）。 */
function allGitTops(path) {
  const tops = [];
  let cur = realpathOrResolve(path);
  for (let i = 0; i < 64; i += 1) {
    const top = gitToplevel(cur);
    if (top && !tops.includes(top)) tops.push(top);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return tops;
}

export const ZERO_WRITE_NOTE = "（零写入：未建任何目录/未安装）";
/**
 * 隔离准入：返回拒绝原因数组（空 = 通过）。不做任何写入。
 * 没有任何环境开关可放宽：默认拒绝口径始终成立。
 */
export function checkIsolation(cfg, paths, deps = { repoRejectRoots: REPO_REJECT_ROOTS, repoCommonDir: REPO_COMMON_DIR, prodHome: process.env.HOME || "" }) {
  const reasons = [];
  const { expRoot, workspace } = paths;
  const homeReal = deps.prodHome ? realpathOrResolve(deps.prodHome) : "";
  const rejectRoots = deps.repoRejectRoots ?? [];
  // 被拒路径：正式仓库（主仓库 + 脚本所在 worktree）及其任何子目录/worktree 内；生产 HOME/.dsh；任何 .dsh-graph 数据目录。
  // /tmp 等仓库外目录不拒绝（实验根可选仓库外任意目录，包括 /tmp 下的独立目录）。
  const checkRuntimePath = (label, p) => {
    for (const root of rejectRoots) if (isInside(p, root)) reasons.push(`${label} 位于正式仓库（或其 worktree）内：${p}`);
    if (homeReal && (p === join(homeReal, ".dsh") || isInside(p, join(homeReal, ".dsh")))) reasons.push(`${label} 位于生产 HOME 的 .dsh 内：${p}`);
    if (/(^|\/)\.dsh-graph(\/|$)/.test(p)) reasons.push(`${label} 指向看板数据 .dsh-graph：${p}`);
  };
  checkRuntimePath("expRoot", expRoot);
  // workspace：独立模拟项目只能在任何真实仓库及其 worktrees 之外。
  for (const root of rejectRoots) if (isInside(workspace, root)) reasons.push(`workspace 位于正式仓库（或其 worktree）内：${workspace}`);
  if (homeReal && (workspace === join(homeReal, ".dsh") || isInside(workspace, join(homeReal, ".dsh")))) reasons.push(`workspace 位于生产 HOME 的 .dsh 内：${workspace}`);
  if (/(^|\/)\.dsh-graph(\/|$)/.test(workspace)) reasons.push(`workspace 指向看板数据 .dsh-graph：${workspace}`);
  // 真实仓库可能位于任意位置（脚本外部署时 rejectRoots 为空）：用 workspace 自身的 git 拓扑判定
  // 它是否为某个真实仓库的工作树/子目录。合法模拟项目必须是自己的独立 git repo 根：
  //   git toplevel === workspace 且 .git 是目录（不是 linked worktree 的 .git 文件）且 git common-dir 的父目录 === workspace。
  if (existsSync(workspace)) {
    const wsTop = gitToplevel(workspace);
    if (wsTop) {
      if (wsTop !== workspace) reasons.push(`workspace 不是 git 仓库根（仓库根是 ${wsTop}）：${workspace}`);
      if (rejectRoots.some((r) => isInside(wsTop, r))) reasons.push(`workspace 的 git 仓库根位于正式仓库（或其 worktree）内：${wsTop}`);
    }
    const wsCommon = gitCommonDir(workspace);
    if (wsCommon) {
      if (rejectRoots.some((r) => isInside(wsCommon, r))) reasons.push(`workspace 的 git common-dir 位于正式仓库（或其 worktree）内：${wsCommon}`);
      if (deps.repoCommonDir && wsCommon === deps.repoCommonDir) reasons.push(`workspace 的 git common-dir 等于正式仓库（linked worktree 或正式仓库副本）：${wsCommon}`);
      const wsRepoRoot = realpathOrResolve(dirname(wsCommon));
      if (!isInside(workspace, wsRepoRoot) || wsRepoRoot !== workspace) reasons.push(`workspace 所在 git 仓库根不是 workspace 自身（仓库根 ${wsRepoRoot}）：${workspace}`);
      if (rejectRoots.some((r) => isInside(wsRepoRoot, r))) reasons.push(`workspace 所在 git 仓库根位于正式仓库（或其 worktree）内：${wsRepoRoot}`);
    }
    try {
      if (lstatSync(join(workspace, ".git")).isFile()) reasons.push(`workspace 的 .git 是文件（linked worktree/submodule），必须独立 git repo：${workspace}`);
    } catch { /* 未初始化：preflight 报缺项，start 前要求独立 git init */ }
  }
  // 「任何真实仓库及其 worktrees 之外」：workspace 的祖先链若落在任何 git 仓库树内，则它不是独立模拟项目 → 拒绝。
  if (existsSync(workspace)) {
    const wsReal = realpathOrResolve(workspace);
    for (const top of allGitTops(workspace)) {
      if (isInside(wsReal, top) && realpathOrResolve(top) !== wsReal) {
        reasons.push(`workspace 位于 git 仓库树内（非独立模拟项目，模拟项目须在任何真实仓库及其 worktrees 之外）：${top}`);
      }
    }
  }
  if (isInside(workspace, expRoot) || isInside(expRoot, workspace)) {
    reasons.push(`workspace 与 expRoot 不得互相包含：workspace=${workspace} expRoot=${expRoot}`);
  }
  for (const [label, p] of [
    ["DSH_HOME", paths.dshHome], ["日志目录", paths.logDir],
    ["TMPDIR", paths.tmpDir], ["XDG_RUNTIME_DIR", paths.xdgRuntime], ["XDG_CACHE_HOME", paths.xdgCache],
    ["npm cache", paths.npmCache], ["pnpm store", paths.pnpmStore],
  ]) {
    if (!isInside(p, expRoot)) reasons.push(`${label} 规范化后落在实验根之外（软链越界？）：${p}`);
    checkRuntimePath(label, p);
  }
  const portErr = validatePort(cfg.port);
  if (portErr) reasons.push(portErr);
  const kind = pluginKind(cfg);
  if (kind !== "tgz" && kind !== "version") reasons.push("plugin 必须二选一：tgz 或 version");
  if (kind === "tgz") {
    const tgzPath = pluginTgzPath(cfg);
    if (!tgzPath || !String(tgzPath).trim()) reasons.push("plugin.kind=tgz 需要非空 path");
    else if (!isAbsolute(String(tgzPath))) reasons.push(`plugin.path 必须是绝对路径：${tgzPath}`);
    else if (!existsSync(tgzPath)) reasons.push(`plugin tgz 不存在：${tgzPath}`);
    else if (!/\.tgz$|\.tar\.gz$/.test(String(tgzPath))) reasons.push(`plugin.path 不是 tgz：${tgzPath}`);
  }
  if (kind === "version") {
    const v = cfg.plugin?.version ?? cfg.pluginVersion;
    if (!v || !String(v).trim()) reasons.push("plugin.kind=version 需要非空 version（plugin.version 或 pluginVersion）");
    else if (!/^[A-Za-z0-9][A-Za-z0-9._+~-]*$/.test(String(v))) reasons.push(`plugin.version 非法：${v}`);
  }
  if (!cfg.hostVersion || !/^[A-Za-z0-9][A-Za-z0-9._+~-]*$/.test(String(cfg.hostVersion))) {
    reasons.push(`hostVersion 非法或为空：${cfg.hostVersion ?? ""}`);
  }
  if (cfg.hostStack) {
    const hs = realpathOrResolve(String(cfg.hostStack));
    if (!existsSync(join(hs, "node_modules", ".bin", "dsh"))) reasons.push(`hostStack 不是已安装的宿主栈：${hs}`);
    // hostStack 是只读复用目录，同样不得位于正式仓库/worktree（否则等于在正式仓库里跑宿主）。
    if (rejectRoots.some((r) => isInside(hs, r))) reasons.push(`hostStack 位于正式仓库（或其 worktree）内：${hs}`);
    if (isInside(hs, expRoot)) reasons.push(`hostStack 不得位于 expRoot 内（共享只读栈应在隔离区外）：${hs}`);
  }
  return [...new Set(reasons)];
}
function pluginKind(cfg) { return cfg.plugin?.kind ?? (cfg.tgz ? "tgz" : undefined); }
function pluginTgzPath(cfg) { return cfg.plugin?.path ?? cfg.tgz; }

function printList(title, items) {
  process.stdout.write(`${title}（${items.length}）：\n`);
  for (const item of items) process.stdout.write(`  x ${item}\n`);
}

// ── credential（从现有宿主 profile 复制到本实验独立 profile）────────────────
/**
 * 宿主 0.3.0-rc.4 的受支持凭据存储（dsh-credentials-local）：
 *   - 路径：$DSH_HOME/.credentials.yaml（DSH_HOME 默认 ~/.dsh，可用环境变量 DSH_HOME 覆盖）；
 *   - 文件权限必须仅属主可读（POSIX 0600；group/other 任何可读位都会被宿主拒绝加载，README「Who can read the file」）。
 * 本脚本只把该文件原样字节复制到本实验私有 DSH_HOME/.credentials.yaml：
 *   - 源目录 0700、目标 DSH_HOME 0700、目标文件 0600；
 *   - 不解析、不打印、不记录值，不复制其它任何文件；不检查/不触碰全局凭据之外的宿主文件；
 *   - 宿主文件缺失或权限不安全时给出明确提示并继续（用户可在私有实例 Web 配置页填写）。
 */
export function hostCredentialFile() {
  const home = process.env.DSH_HOME && String(process.env.DSH_HOME).trim() !== "" ? String(process.env.DSH_HOME) : join(process.env.HOME || "", ".dsh");
  return join(realpathOrResolve(home), ".credentials.yaml");
}
export function credentialStatus(paths, deps = {}) {
  const src = deps.src ?? hostCredentialFile();
  const dst = paths.credentialFile;
  const dstExists = existsSync(dst);
  let srcExists = false;
  let srcMode = null;
  if (existsSync(src)) {
    try { srcExists = true; srcMode = statSync(src).mode & 0o777; } catch { srcExists = false; }
  }
  let dstMode = null;
  if (dstExists) { try { dstMode = statSync(dst).mode & 0o777; } catch { /* ignore */ } }
  const srcSafe = srcExists && srcMode !== null && (srcMode & 0o077) === 0;
  return { src, dst, srcExists, srcMode, srcSafe, dstExists, dstMode, copied: dstExists && dstMode !== null && (dstMode & 0o077) === 0 };
}
/** 复制宿主 credential 到本实验私有 profile（start 自动执行；只复制该单文件，内容不进任何输出）。 */
export function copyCredential(paths, deps = {}) {
  const st = credentialStatus(paths, deps);
  if (!st.srcExists) {
    return { ok: true, copied: false, reason: "宿主 credential 文件不存在", src: st.src, dst: st.dst };
  }
  if (!st.srcSafe) {
    return { ok: true, copied: false, reason: `宿主 credential 文件权限过宽（mode ${(st.srcMode ?? 0).toString(8)}，需 600）`, src: st.src, dst: st.dst };
  }
  mkdirSync(paths.dshHome, { recursive: true, mode: 0o700 });
  chmodSync(paths.dshHome, 0o700);
  if (realpathSync(paths.dshHome) !== paths.dshHome || !isInside(paths.dshHome, paths.expRoot)) {
    fail(`私有 DSH_HOME 经 realpath 解析后不在实验根内：${paths.dshHome}`, EXIT_BLOCKED);
  }
  // 已复制且校验和一致则跳过（幂等）；不一致时覆盖为宿主当前值
  const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
  if (existsSync(paths.credentialFile)) {
    let same = false;
    try { same = sha(paths.credentialFile) === sha(st.src); } catch { same = false; }
    if (same) {
      const mode = statSync(paths.credentialFile).mode & 0o777;
      if ((mode & 0o077) !== 0) chmodSync(paths.credentialFile, 0o600);
      return { ok: true, copied: true, unchanged: true, src: st.src, dst: paths.credentialFile, mode: statSync(paths.credentialFile).mode & 0o777 };
    }
  }
  copyFileSync(st.src, paths.credentialFile);
  chmodSync(paths.credentialFile, 0o600);
  const mode = statSync(paths.credentialFile).mode & 0o777;
  return { ok: true, copied: true, src: st.src, dst: paths.credentialFile, mode };
}

// ── 预检 ────────────────────────────────────────────────────────────────────
export function cmdPreflight(cfg) {
  const paths = resolvePaths(cfg);
  const reasons = checkIsolation(cfg, paths);
  const missing = [];
  const warnings = [];
  if (reasons.length > 0) {
    printList("隔离准入拒绝项（零写入：未建任何目录/未安装）", reasons);
    process.stdout.write("==> 预检结论：拒绝（exit 1）\n");
    return EXIT_BLOCKED;
  }
  const port = Number(cfg.port);
  if (portInUse(port)) missing.push(`端口已占用：${port}`);
  const cs = credentialStatus(paths);
  if (!cs.srcExists) warnings.push(`宿主 credential 文件不存在（${cs.src}）；启动后可在私有实例 Web 配置页填写（脚本不读取/打印/落盘值）`);
  else if (!cs.srcSafe) warnings.push(`宿主 credential 文件权限过宽（mode ${(cs.srcMode ?? 0).toString(8)}，需 600），不会复制；请在私有实例 Web 配置页填写`);
  if (!existsSync(paths.workspace)) missing.push(`workspace 不存在（start 前需独立 git init）：${paths.workspace}`);
  else if (!existsSync(join(paths.workspace, ".git"))) missing.push(`workspace 不是 git 仓库（请独立 git init）：${paths.workspace}`);
  for (const t of ["node", "git"]) if (spawnSync(t, ["--version"]).status !== 0) missing.push(`缺少工具 ${t}`);
  const reus = reuseDoctor(cfg, port);
  if (reus) process.stdout.write(`--- 复用 scripts/dsh-test-web.sh --dry-run（同口径辅助信号，退出码 ${reus.status}）---\n${reus.output}\n`);
  const kind = pluginKind(cfg);
  process.stdout.write("--- 预检（只读）---\n");
  process.stdout.write(`hostVersion=${cfg.hostVersion} port=${port} plugin=${kind}${kind === "tgz" ? `:${pluginTgzPath(cfg)}` : ""}\n`);
  process.stdout.write(`expRoot=${paths.expRoot}\nworkspace=${paths.workspace}\nDSH_HOME=${paths.dshHome}\nlogDir=${paths.logDir}\n`);
  process.stdout.write(`credential：${cs.srcExists ? (cs.srcSafe ? `可从宿主复制（${cs.src} → ${cs.dst}，0600，不打印值）` : "宿主文件权限不安全，不复制（Web 配置页填写）") : "宿主无 credential 文件（可在 Web 配置页填写）"}\n`);
  for (const w of warnings) process.stdout.write(`  ! ${w}\n`);
  process.stdout.write(`  ! 会话由人在浏览器直接操作该私有 profile 实例；脚本不自动驱动会话、不要求 API key\n`);
  printList("阻塞/缺项", missing);
  if (missing.length > 0) { process.stdout.write("==> 预检结论：不可启动（exit 1）\n"); return EXIT_BLOCKED; }
  process.stdout.write("隔离准入：通过（零拒绝项）\n==> 预检结论：可按当前配置启动（exit 0）\n");
  return 0;
}

function reuseDoctor(cfg, port) {
  // 复用脚本同树的 dsh-test-web.sh --dry-run 作为只读辅助信号；脚本在仓库外独立部署时该文件不存在 → 跳过。
  const repoWorktree = SELF_TREE_REAL;
  if (!repoWorktree) return null;
  const script = join(SELF_DIR, "dsh-test-web.sh");
  const hostDir = join(repoWorktree, "dsh-graph-host");
  if (!existsSync(script) || !existsSync(join(hostDir, "package.json"))) return null;
  // --dry-run 零副作用：复用其端口/工具/link/隔离判定；测试根只是其内部只读命名（不创建目录）。
  const testRoot = join(repoWorktree, "tmp", ".g742-doctor-probe");
  const r = spawnSync("bash", [script, String(cfg.hostVersion), "--port", String(port), "--host-dir", hostDir, "--dry-run"], {
    encoding: "utf8", env: { ...process.env, DSH_TEST_MODE: "1", DSH_TEST_ROOT: testRoot },
  });
  return { status: r.status, output: ((r.stdout || "") + (r.stderr || "")).trim() };
}

// ── 启动 ────────────────────────────────────────────────────────────────────
function expEnvPaths(paths) {
  return {
    DSH_HOME: paths.dshHome, TMPDIR: paths.tmpDir, XDG_RUNTIME_DIR: paths.xdgRuntime, XDG_CACHE_HOME: paths.xdgCache,
    npm_config_cache: paths.npmCache, pnpm_config_store_dir: paths.pnpmStore, PNPM_HOME: paths.pnpmHome,
  };
}
function expEnv(paths, extra = {}) {
  return {
    ...process.env,
    DSH_HOME: paths.dshHome,
    TMPDIR: paths.tmpDir,
    XDG_RUNTIME_DIR: paths.xdgRuntime,
    XDG_CACHE_HOME: paths.xdgCache,
    npm_config_cache: paths.npmCache,
    pnpm_config_store_dir: paths.pnpmStore,
    PNPM_HOME: paths.pnpmHome,
    ...extra,
  };
}
function mkdirs(paths) {
  for (const d of [paths.expRoot, paths.logDir, paths.dshHome, paths.tmpDir, paths.xdgRuntime, paths.xdgCache, paths.npmCache, paths.pnpmStore, paths.pnpmHome, paths.summaryDir]) mkdirSync(d, { recursive: true });
  for (const d of [paths.logDir, paths.dshHome, paths.tmpDir, paths.xdgRuntime, paths.xdgCache, paths.npmCache, paths.pnpmStore, paths.pnpmHome]) {
    const real = realpathSync(d);
    if (!isInside(real, paths.expRoot)) fail(`目录 ${d} 经 realpath 解析为 ${real}，不在实验根内（软链越界）`, EXIT_BLOCKED);
  }
}
function runLogged(cmd, argv, opts) {
  const r = spawnSync(cmd, argv, { encoding: "utf8", ...opts });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  if (opts.log) appendFileSync(opts.log, out);
  return { status: r.status ?? 1, output: out };
}

/** 解析 pnpm 报告的 ignored build scripts（与 dsh-test-web.sh 的 ignored_build_pkgs 同口径）。 */
function ignoredBuildPkgs(output) {
  const m = /Ignored build scripts:([\s\S]*?)(?:\n\s*\n|\n\s*help:|$)/.exec(String(output));
  if (!m) return [];
  const names = m[1].split(/[\s,]+/).filter(Boolean)
    .map((t) => /^(@[^@\s/]+\/[^@\s/]+|[^@\s/][^@\s/]*)@\d/.exec(t)?.[1])
    .filter(Boolean);
  return [...new Set(names)];
}
function writePnpmRoot(dir, allowBuilds = []) {
  let text = "packages:\n  - .\nautoInstallPeers: true\n";
  if (allowBuilds.length > 0) text += "allowBuilds:\n" + allowBuilds.map((p) => `  '${p}': true\n`).join("");
  writeFileSync(join(dir, "pnpm-workspace.yaml"), text);
}
/**
 * 运行一次安装；若 pnpm 12 报 ERR_PNPM_IGNORED_BUILDS，按它自己报告放行这些包并重试一次
 * （与 dsh-test-web.sh 的 install_step 同做法：allowBuilds 从 pnpm 报告喂入，不硬编码包名）。
 */
function runInstallStep(dir, argv, opts) {
  writePnpmRoot(dir);
  let r = runLogged(argv[0], argv.slice(1), opts);
  if (r.status === 0) return r;
  const names = ignoredBuildPkgs(r.output);
  if (names.length === 0) return r;
  if (opts.log) appendFileSync(opts.log, `==> 放行依赖构建脚本：${names.join(" ")}（写入隔离根配置后重试一次）\n`);
  writePnpmRoot(dir, names);
  r = runLogged(argv[0], argv.slice(1), opts);
  return r;
}

function pluginSource(cfg) {
  const kind = pluginKind(cfg);
  if (kind === "tgz") return `file:${realpathSync(String(pluginTgzPath(cfg)))}`;
  if (kind === "version") {
    const v = cfg.plugin?.version ?? cfg.pluginVersion;
    if (!v || !String(v).trim()) fail("plugin.kind=version 需要非空 version（cfg.plugin.version 或 --pluginVersion）", EXIT_BLOCKED);
    const ver = String(v).trim();
    return /^@/.test(ver) ? ver : `dsh-graph@${ver}`;
  }
  return null;
}

/**
 * 安装私有 profile 插件。tgz 与 version 二选一，均经宿主 CLI 真实安装到私有 DSH_HOME（不改全局/生产 profile）：
 *   tgz     → `dsh plugin --profile web add file:<abs.tgz>`（校验 sha256/版本）
 *   version → `dsh plugin --profile web add dsh-graph@<version>`（按 npm 版本安装）
 * 已装且版本/来源与期望一致时跳过（幂等）。
 */
function installProfile(paths, cfg, dshBin, logFile) {
  // 与 dsh-test-web.sh 同约定：私有 profile 根写 pnpm-workspace.yaml，再用宿主 CLI 安装
  const profileDir = join(paths.dshHome, "profiles", "web");
  mkdirSync(profileDir, { recursive: true });
  writePnpmRoot(profileDir);
  const kind = pluginKind(cfg);
  const spec = pluginSource(cfg);
  const existing = profilePlugin(paths);
  if (existing && existing.spec === spec && (!cfg.pluginVersion || existing.version === String(cfg.pluginVersion))) {
    return profileDir;
  }
  if (kind === "tgz" || kind === "version") {
    const r = runInstallStep(profileDir, [dshBin, "plugin", "--profile", "web", "add", spec], { cwd: profileDir, env: expEnv(paths), log: logFile });
    if (r.status !== 0) fail(`插件安装失败（${kind}:${spec}，详见 ${logFile}）`, EXIT_BLOCKED);
  }
  return profileDir;
}

export function profilePlugin(paths) {
  const manifest = join(paths.dshHome, "profiles", "web", "package.json");
  if (!existsSync(manifest)) return null;
  try {
    const resolved = join(paths.dshHome, "profiles", "web", "node_modules", "dsh-graph", "package.json");
    const pkg = JSON.parse(readFileSync(resolved, "utf8"));
    const m = JSON.parse(readFileSync(manifest, "utf8"));
    return { name: pkg.name, version: pkg.version, resolved: realpathSync(resolved), spec: m.dependencies?.["dsh-graph"] ?? null };
  } catch { return null; }
}

export function maskSecrets(text) {
  // 凭据形态统一遮罩：query/JSON/头/环境变量赋值 + sk-/Bearer 前缀。
  // 实现保持简单（不含字符类范围/模板转义陷阱）：
  //  0) Bearer 短语先整体遮罩（避免 Authorization: 键值规则只吃掉 Bearer 一词）；
  //  1) JSON 对象形态 "key":"value" / "key": value，数组形态 "key":["a","b"] / "key":[{"token":"…"}]：
  //     先用占位符吞掉整个值（含引号/数组/嵌套），再替换为 <redacted> 或 [<redacted>]（数组形态）；
  //  2) 键值形态 key=value / key: value / key: "value"；
  //  3) sk-…。
  // 覆盖边界：仅键名匹配 api key / token(s) / secret(s) / password(s) / authorization 的字段（含数组形态）；
  // 其它键名（如 credentialList）下的值不在覆盖内。
  const key = "(?:api[_-]?key|access[_-]?tokens?|refresh[_-]?tokens?|auth[_-]?tokens?|id[_-]?tokens?|tokens?|secrets?|passwords?|passwd|authorization)";
  const arrayVal = "\\[[^\\]]*\\]";
  const quotedVal = "\"[^\"]*\"";
  // 裸值：不含空白/引号/逗号/分号/右花括号/右方括号，且不得以 [ 开头（数组形态必须被 array 规则先吃掉）。
  const barePattern = '^\\s"\'\\[\\],;}]';
  const marked = "\u0000G742MASK\u0000";
  // 数组形态先替换为不透明占位符（不含 [ ]），后续规则不会再把它拆开；结尾统一还原为 [<redacted>]。
  const arrayTag = "\u0000G742ARR\u0000";
  let s = String(text)
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/g, "$1<redacted>")
    .replace(/([?&]token=)[^\s&"']+/g, "$1<redacted>")
    .replace(new RegExp(`(${key})("\\s*:\\s*)(${arrayVal})`, "gi"), `$1$2${arrayTag}`)
    .replace(new RegExp(`(${key})("\\s*:\\s*)(${quotedVal})`, "gi"), `$1$2${marked}S`)
    .replace(new RegExp(`(${key})("\\s*:\\s*)([${barePattern}]+)`, "gi"), `$1$2${marked}S`)
    .replace(new RegExp(`(${key})(\\s*[=:]\\s*)(?![\\x00])"[^"]*"`, "gi"), '$1$2"<redacted>"')
    .replace(new RegExp(`(${key})(\\s*[=:]\\s*)(?![\\x00])'[^']*'`, "gi"), "$1$2'<redacted>'")
    .replace(new RegExp(`(${key})(\\s*[=:]\\s*)(?:\\[[^\\]]*\\]|[^\\s"',;}&]+)`, "gi"), "$1$2<redacted>")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "<redacted>");
  s = s.replaceAll(`${marked}S`, '"<redacted>"').replaceAll(`${arrayTag}`, "[<redacted>]");
  // 兜底：任何裸露的未命名 sk- 前缀 token（含引号包裹场景上一步已覆盖）。
  return s;
}

export async function cmdStart(cfg) {
  const paths = resolvePaths(cfg);
  const reasons = checkIsolation(cfg, paths);
  if (reasons.length > 0) {
    printList("隔离准入拒绝项（零写入：未建任何目录/未安装）", reasons);
    return EXIT_BLOCKED;
  }
  const port = Number(cfg.port);
  if (portInUse(port)) fail(`端口已占用：${port}`, EXIT_BLOCKED);
  mkdirs(paths);
  { try { chmodSync(paths.dshHome, 0o700); } catch { /* ignore */ } }
  const logFile = join(paths.logDir, "web.log");
  const startLog = join(paths.logDir, "start.log");
  const lines = [];
  const note = (s) => { lines.push(maskSecrets(s)); };
  const emit = () => { process.stdout.write(lines.join("\n") + "\n"); writeFileSync(startLog, lines.join("\n") + "\n"); };

  // 从现有宿主 profile 复制 credential 到本实验私有 profile（受支持方式；值不打印/不落盘到日志/summary）
  const cred = copyCredential(paths);
  if (cred.copied) note(`==> credential：已从宿主受支持存储复制到私有 profile（${cred.src} → ${cred.dst}，mode ${cred.mode.toString(8)}；值不打印）`);
  else note(`==> credential：未复制（${cred.reason}）；可在私有实例 Web 配置页填写`);

  const kind = pluginKind(cfg);
  let dshBin;
  if (cfg.hostStack) {
    const hostRuntime = realpathSync(String(cfg.hostStack));
    dshBin = join(hostRuntime, "node_modules", ".bin", "dsh");
    note(`==> 宿主运行时：复用 hostStack ${hostRuntime}`);
  } else {
    const runtimeDir = join(paths.runtimeDir, String(cfg.hostVersion));
    const localPnpm = join(SELF_DIR, "..", "node_modules", ".bin", "pnpm");
    const pnpmBin = existsSync(localPnpm) ? localPnpm : "pnpm";
    mkdirSync(runtimeDir, { recursive: true });
    const inst = runInstallStep(runtimeDir, [pnpmBin, "add", `@deepseek-ai/dsh@${cfg.hostVersion}`], { cwd: runtimeDir, env: expEnv(paths), log: join(paths.logDir, "runtime-install.log") });
    if (inst.status !== 0) fail(`DSH 宿主安装失败（详见 ${join(paths.logDir, "runtime-install.log")}）；可改用 hostStack 指向已装栈`, EXIT_BLOCKED);
    dshBin = join(runtimeDir, "node_modules", ".bin", "dsh");
    note(`==> 宿主运行时：安装到 ${runtimeDir}`);
  }
  const v = spawnSync(dshBin, ["--version"], { encoding: "utf8", env: expEnv(paths) });
  note(`==> 宿主 dsh --version：${(v.stdout || "").trim() || "未知"}`);
  installProfile(paths, cfg, dshBin, join(paths.logDir, "profile-install.log"));
  const loaded = profilePlugin(paths);
  if (!loaded) fail("profile 中未找到 dsh-graph 插件", EXIT_BLOCKED);
  if (cfg.pluginVersion && String(cfg.pluginVersion) !== loaded.version) fail(`插件版本不符：期望 ${cfg.pluginVersion} 实际 ${loaded.version}`, EXIT_BLOCKED);
  const tgzPath = kind === "tgz" ? realpathSync(String(pluginTgzPath(cfg))) : null;
  const tgzSha = tgzPath ? sha256File(tgzPath) : null;
  note(`==> 插件安装来源：${kind === "tgz" ? `${tgzPath}（sha256 ${tgzSha}）` : `${pluginSource(cfg)}（version 安装；加载 version ${loaded.version}）`}`);
  note(`==> 实际加载插件（启动前 profile 解析）：name=${loaded.name} version=${loaded.version} resolved=${loaded.resolved} spec=${loaded.spec}`);

  const args = ["web", "--no-open", "--port", String(port)];
  if (cfg.host) args.push("--host", String(cfg.host));
  const spec = {
    dshBin, args, workspace: paths.workspace, envOverrides: expEnvPaths(paths), logFile,
    secretFile: paths.secretFile, stateFile: paths.stateFile,
    plugin: { kind, version: loaded.version, resolved: loaded.resolved, tgz: tgzPath, tgzSha256: tgzSha, spec: loaded.spec },
  };
  // 独立进程组：父进程（start）退出后继续运行；stop 只终止登记的 PID 及其进程组内的实例进程。
  const specFile = join(paths.expRoot, "serve-spec.json");
  writeFileSync(specFile, JSON.stringify(spec), { mode: 0o600 });
  try { unlinkSync(paths.secretFile); } catch { /* ignore */ }
  const serve = spawn(process.execPath, [SELF_FILE, "__serve", specFile], {
    cwd: paths.workspace, env: expEnv(paths), detached: true, stdio: "ignore",
  });
  serve.unref();
  const deadline = Date.now() + Number(cfg.readyTimeoutMs ?? 180_000);
  let ready = false;
  // 自建 proc：__serve 读走 spec 后会删除 specFile，用退出码事件判存活而非 kill(pid,0)（避免 PID 复用误判）。
  let serveExit = null;
  serve.on("exit", (code, signal) => { serveExit = { code, signal }; });
  while (Date.now() < deadline) {
    if (serveExit) break;
    const cur = readSecret(paths);
    if (cur && cur.tokens.length > 0 && (await httpReachable(port))) { ready = true; break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  try { unlinkSync(specFile); } catch { /* ignore */ }
  // 启动日志只写遮罩后的内容（web.log 由 __serve 写遮罩后的 dsh 输出；token 行在其中被遮罩）
  note(`==> 已启动本实验实例：pid=${serve.pid} port=${port} workspace=${paths.workspace} ready=${ready}`);
  note(`==> 状态文件：${paths.stateFile}；日志：${paths.logDir}（不自动删除）`);
  const state = {
    pid: serve.pid, port, workspace: paths.workspace, expRoot: paths.expRoot, dshHome: paths.dshHome,
    dshBin, hostVersion: cfg.hostVersion,
    plugin: { kind, version: loaded.version, resolved: loaded.resolved, tgz: tgzPath, tgzSha256: tgzSha },
    credential: { copied: cred.copied, src: cred.src, dst: cred.dst, mode: cred.mode ?? null, reason: cred.copied ? null : cred.reason },
    startedAt: new Date().toISOString(), logDir: paths.logDir, webLog: logFile, stateFile: paths.stateFile, ready,
  };
  writeFileSync(paths.stateFile, JSON.stringify(state, null, 2) + "\n");
  emit();
  return ready ? 0 : EXIT_BLOCKED;
}

function alivePid(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function readSecret(paths) {
  try {
    const j = JSON.parse(readFileSync(paths.secretFile, "utf8"));
    return j && j.url ? { tokens: [j.url] } : null;
  } catch { return null; }
}
function httpReachable(port) {
  return new Promise((resolveP) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolveP(v); } };
    const req = fetch(`http://127.0.0.1:${port}/`, { redirect: "manual" }).then((r) => finish(r.status > 0)).catch(() => finish(false));
    void req;
    setTimeout(() => finish(false), 1500);
  });
}

/** 隐藏子命令 __serve：运行 dsh web，把输出遮罩后落盘，并把含 token 的原始行交给 0600 的 instance-access.json。 */
async function cmdServe(specFile) {
  const spec = JSON.parse(readFileSync(specFile, "utf8"));
  // 等待就绪期间等 spec 已读出；随后读它的 start 可删除 specFile（避免状态文件长期暴露 DSH_HOME 等路径）。
  try { unlinkSync(specFile); } catch { /* ignore */ }
  // 原始输出经管道进入本进程（不落盘）；本进程只把遮罩后文本写 web.log，一次性 token 只进 0600 的 instance-access.json
  let child;
  try {
    child = spawn(spec.dshBin, spec.args, { cwd: spec.workspace, env: { ...process.env, ...spec.envOverrides }, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    appendFileSync(spec.logFile, maskSecrets(`无法启动 dsh web：${e?.message ?? e}\n`));
    process.exit(1);
  }
  let wroteToken = false;
  const onData = (chunk) => {
    const text = String(chunk);
    if (!wroteToken) {
      const m = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/.exec(text);
      if (m) { writeFileSync(spec.secretFile, JSON.stringify({ url: m[1] }), { mode: 0o600 }); wroteToken = true; }
    }
    appendFileSync(spec.logFile, maskSecrets(text));
  };
  // 400：先于宿主子进程结束写状态；落盘内容不含任何凭据（token 只在 instance-access.json）。
  const writeState = (exitCode, exitSignal) => {
    if (!spec.stateFile || !spec.plugin) return;
    try {
      const st = {
        ...spec.plugin, pid: process.pid, port: Number(spec.args?.at(-1) ?? 0),
        workspace: spec.workspace, dshBin: spec.dshBin, logDir: dirname(spec.logFile),
        webLog: spec.logFile, stateFile: spec.stateFile, secretFile: spec.secretFile,
      };
      writeFileSync(spec.stateFile, JSON.stringify(st, null, 2) + "\n");
    } catch { /* 状态落盘失败不影响退出码 */ }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", (err) => { appendFileSync(spec.logFile, maskSecrets(`宿主子进程错误：${err?.message ?? err}\n`)); });
  const forward = (sig) => { try { child.kill(sig); } catch { /* ignore */ } };
  process.on("SIGTERM", () => { forward("SIGTERM"); setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } process.exit(0); }, 800).unref(); });
  process.on("SIGINT", () => forward("SIGINT"));
  child.on("exit", (code, signal) => { process.exit(code ?? (signal ? 0 : 1)); });
  void writeState;
}
// ── 验证 / 状态 / 停止 ──────────────────────────────────────────────────────
function readState(paths) {
  if (!existsSync(paths.stateFile)) return null;
  try { return JSON.parse(readFileSync(paths.stateFile, "utf8")); } catch { return null; }
}

async function probeGraphApi(paths, state) {
  if (!alivePid(state.pid)) return { ok: false, error: "实例进程不存活" };
  const sec = readSecret(paths);
  const url = sec?.tokens?.[0];
  if (!url) return { ok: false, error: "无实例访问 token（先 start）" };
  try {
    const r0 = await fetch(url, { redirect: "manual" });
    const cookie = (r0.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).filter((c) => c.includes("=")).join("; ");
    const r = await fetch(`http://127.0.0.1:${state.port}/api/dsh-graph?lazy=1&workspace=${encodeURIComponent(state.workspace)}`, { headers: { cookie } });
    if (!r.ok) return { ok: false, error: `API 状态码 ${r.status}` };
    const j = await r.json();
    const d = j._diagnostics ?? {};
    const root = d.graphRoot ?? j.graphRoot ?? j.root ?? null;
    const canonicalWorkspace = d.canonicalWorkspace ?? d.workspace ?? null;
    return { ok: true, graphRoot: root, canonicalWorkspace };
  } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
}

export async function cmdVerify(cfg) {
  const paths = resolvePaths(cfg);
  const state = readState(paths);
  if (!state) fail("未找到实例状态文件（先 start）", EXIT_BLOCKED);
  const current = profilePlugin(paths);
  const kind = pluginKind(cfg);
  const expectedSha = kind === "tgz" ? sha256File(String(pluginTgzPath(cfg))) : null;
  const problems = [];
  if (cfg.workspace && realpathOrResolve(String(cfg.workspace)) !== state.workspace) problems.push(`配置 workspace=${cfg.workspace} 与启动登记 ${state.workspace} 不一致`);
  if (!current) problems.push("profile 中未找到 dsh-graph 插件");
  else {
    if (kind === "tgz" && state.plugin.tgzSha256 !== expectedSha) problems.push("状态文件记录的 tgz sha256 与传入 tgz 不一致");
    if (state.plugin.version !== current.version) problems.push(`加载版本 ${current.version} ≠ 启动记录版本 ${state.plugin.version}`);
  }
  if (cfg.pluginVersion && current && String(cfg.pluginVersion) !== current.version) problems.push(`加载版本 ${current.version} ≠ 期望版本 ${cfg.pluginVersion}`);
  const api = await probeGraphApi(paths, state);
  if (!api.ok) problems.push(`私有实例 graph API 不可用：${api.error}`);
  else {
    const expectedRoot = join(realpathOrResolve(state.workspace), ".dsh-graph");
    if (!api.graphRoot) problems.push("graph API 未返回 graphRoot");
    else if (api.graphRoot !== expectedRoot) problems.push(`graph root 隔离不符：期望 ${expectedRoot} 实际 ${api.graphRoot}`);
    if (REPO_REJECT_ROOTS.some((root) => isInside(api.graphRoot ?? "", root))) problems.push(`graph root 落在正式仓库内：${api.graphRoot}`);
  }
  const cs = credentialStatus(paths);
  if (state.credential?.copied && !cs.dstExists) problems.push("启动时复制的 credential 文件已不存在");
  if (cs.dstExists && (cs.dstMode & 0o077) !== 0) problems.push(`credential 文件权限过宽：mode ${cs.dstMode.toString(8)}（需 600）`);
  const out = {
    ok: problems.length === 0, pid: state.pid, alive: alivePid(state.pid), port: state.port,
    plugin: current && { name: current.name, version: current.version, resolved: current.resolved, spec: current.spec },
    tgzSha256: expectedSha ?? state.plugin.tgzSha256, graphRoot: api.graphRoot ?? null,
    canonicalWorkspace: api.canonicalWorkspace ?? null,
    credential: { src: cs.src, dst: cs.dst, srcExists: cs.srcExists, copied: cs.copied, dstMode: cs.dstMode === null ? null : cs.dstMode.toString(8), value: "（不读取/不打印）" },
    problems,
  };
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  return problems.length === 0 ? 0 : EXIT_BLOCKED;
}

export function cmdStatus(cfg) {
  const paths = resolvePaths(cfg);
  const state = readState(paths);
  if (!state) { process.stdout.write(`本实验没有登记的实例：${paths.stateFile}\n`); return 0; }
  process.stdout.write(JSON.stringify({ ...state, alive: alivePid(state.pid), portInUse: portInUse(state.port) }, null, 2) + "\n");
  return 0;
}

export async function cmdStop(cfg) {
  const paths = resolvePaths(cfg);
  const state = readState(paths);
  if (!state) { process.stdout.write("没有登记的实例，无需停止\n"); return 0; }
  const pid = state.pid;
  if (alivePid(pid)) {
    // 只终止登记 PID 且核验命令行确为本脚本的 __serve（防 PID 复用误杀无关进程）；
    // 并核验其环境 DSH_HOME 仍是本实验私有 home（避免轨迹/复制内页误杀他实验实例）。
    let cmd = "";
    try { cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " "); } catch { /* 无 /proc */ }
    let envHome = "";
    try { envHome = (readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").find((e) => e.startsWith("DSH_HOME=")) ?? "").slice("DSH_HOME=".length); } catch { /* 无 /proc */ }
    if (cmd && !(cmd.includes("isolated-dsh-instance") && cmd.includes("__serve"))) fail(`PID ${pid} 不是本脚本登记的实例（可能是 PID 复用），拒绝终止`, EXIT_BLOCKED);
    if (envHome && envHome !== state.dshHome) fail(`PID ${pid} 的 DSH_HOME=${envHome} 与本实验登记 ${state.dshHome} 不符，拒绝终止`, EXIT_BLOCKED);
    // 终止整个进程组（__serve 与它的 dsh web 子进程）；setpgid 由 start 的 detached:true 建立
    try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch { /* ignore */ } }
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && alivePid(pid)) await new Promise((r) => setTimeout(r, 200));
    if (alivePid(pid)) { try { process.kill(-pid, "SIGKILL"); } catch { /* ignore */ } }
  }
  const deadline = Date.now() + 10_000;
  let busy = true;
  while (Date.now() < deadline) { busy = portInUse(state.port); if (!busy) break; await new Promise((r) => setTimeout(r, 200)); }
  process.stdout.write(`已停止本实验实例 pid=${pid}；端口 ${state.port} ${busy ? "仍被占用" : "已释放"}（日志保留：${state.logDir}）\n`);
  return busy ? EXIT_BLOCKED : 0;
}

// ── credential 子命令（可选：单独重跑复制；start 自动执行）───────────────────
export function cmdCredential(args) {
  if (!args.config) fail("credential 需要 --config <file>");
  const cfg = parseConfigFile(args.config);
  const paths = resolvePaths(cfg);
  const reasons = checkIsolation(cfg, paths);
  if (reasons.length > 0) {
    printList("隔离准入拒绝项（零写入）", reasons);
    return EXIT_BLOCKED;
  }
  if (!existsSync(paths.expRoot)) fail(`expRoot 不存在（先 start）：${paths.expRoot}`, EXIT_BLOCKED);
  const cred = copyCredential(paths);
  if (cred.copied) process.stdout.write(`已复制 credential 到私有 profile：${cred.src} → ${cred.dst}（mode ${cred.mode.toString(8)}；值不打印）\n`);
  else process.stdout.write(`未复制 credential：${cred.reason}\n`);
  return 0;
}

// ── A/B 指标记录 ────────────────────────────────────────────────────────────
function getPath(obj, dotted) {
  return dotted.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
/** 维度 -> 期望类型（唯一真源：RECORD_DIMENSIONS 的每项在此都有显式类型，不做名字启发式）。 */
export const RECORD_DIMENSION_TYPES = {
  suite: "string", arm: "string", task: "string", runId: "string", startedAt: "string",
  model: "string", mode: "string", profile: "string", baseline: "string",
  prepMs: "number", execMs: "number", reviewMs: "number", wallMs: "number",
  "tokens.input": "number", "tokens.output": "number", "tokens.cacheRead": "number",
  "tests.set": "string", "tests.count": "number", "tests.ms": "number", "tests.exit": "number",
  "candidateQuality.verdict": "string", "candidateQuality.summary": "string",
};
export function validateRecord(rec) {
  const problems = [];
  if (!rec || typeof rec !== "object") return ["记录必须是对象"];
  for (const dim of RECORD_DIMENSIONS) {
    const v = getPath(rec, dim);
    const want = RECORD_DIMENSION_TYPES[dim];
    if (v === undefined || v === null || v === "") { problems.push(`缺少维度 ${dim}`); continue; }
    if (want === "number" && typeof v !== "number") problems.push(`维度 ${dim} 必须是数字`);
    if (want === "string" && typeof v !== "string") problems.push(`维度 ${dim} 必须是字符串`);
    if (want === "number" && typeof v === "number" && !Number.isFinite(v)) problems.push(`维度 ${dim} 必须是有限数字`);
  }
  return problems;
}

export function cmdRecord(args) {
  const input = args.input;
  if (!input) fail("record 需要 --input <json>");
  let rec;
  try { rec = JSON.parse(readFileSync(input, "utf8")); } catch (e) { fail(`无法读取记录输入：${e.message}`); }
  const problems = validateRecord(rec);
  if (problems.length > 0) { printList("记录维度不完整（未写入）", problems); return EXIT_BLOCKED; }
  for (const k of Object.keys(rec)) if (/api_?key|secret|password|credential|auth/i.test(k)) fail(`记录含凭据类字段 ${k}，拒绝写入`);
  const normalized = { schema: "dsh-graph.ab-metrics.v1", ...rec };
  const line = maskSecrets(JSON.stringify(normalized)) + "\n";
  if (args.out) {
    const out = resolve(args.out);
    mkdirSync(dirname(out), { recursive: true });
    appendFileSync(out, line);
    process.stdout.write(`已追加 1 条 A/B 指标记录：${out}\n`);
  } else process.stdout.write(line);
  return 0;
}

// ── CLI ─────────────────────────────────────────────────────────────────────
const USAGE = `用法：node scripts/isolated-dsh-instance.mjs <preflight|start|verify|status|stop|credential|record|config-schema> [--config FILE] [选项]
  preflight|start|verify|status|stop   以 --config FILE 给出唯一配置（expRoot/workspace/hostVersion/port/plugin）
  credential --config FILE              从现有宿主 profile 复制 credential 到本实验独立 profile（start 自动执行；不打印值）
  record --input <json> [--out <jsonl>]  写入一条 A/B 指标记录（校验固定维度；可选，非启动必需）
  config-schema                          输出字段说明与环境约束
测试可内联覆盖：--expRoot --workspace --hostVersion --port --hostStack --tgz --pluginVersion
运行态与日志全部在 expRoot 内，不写仓库 tmp/；只停本实例登记的 PID；不删除日志。
脚本是独立 Web profile 实例启动器：会话由人在浏览器直接操作该 profile；不自动驱动会话、不要求 API key。`;
export async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") { process.stdout.write(USAGE + "\n"); process.exit(cmd ? 0 : EXIT_USAGE); }
  if (cmd === "__serve") { await cmdServe(rest[0]); return 0; }
  if (cmd === "config-schema") { process.stdout.write(JSON.stringify(configSchema(), null, 2) + "\n"); return 0; }
  const args = parseArgs(rest);
  if (args.help) { process.stdout.write(USAGE + "\n"); return 0; }
  if (cmd === "record") return cmdRecord(args);
  if (cmd === "credential") return cmdCredential(args);
  const { cfg } = loadConfig(args);
  if (cmd === "preflight") return cmdPreflight(cfg);
  if (cmd === "start") return cmdStart(cfg);
  if (cmd === "verify") return cmdVerify(cfg);
  if (cmd === "status") return cmdStatus(cfg);
  if (cmd === "stop") return cmdStop(cfg);
  fail(`未知子命令：${cmd}\n${USAGE}`);
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(SELF_FILE);
if (isMain) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((e) => {
    process.stderr.write(`错误：${e?.stack ?? e}\n`);
    process.exitCode = EXIT_BLOCKED;
  });
}
