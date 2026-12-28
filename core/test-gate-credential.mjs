#!/usr/bin/env node
/**
 * core/test-gate-credential.mjs —— g-744 测试门禁凭证的**真实运行生产者**（g-760 改为随发布包提供的
 * 真实入口：`scripts/test-gate-credential.mjs` 是已安装 `dsh-graph` 插件可调用的版本无关入口）。
 *
 * 用途：实际执行一次门禁命令，把退出码与 pass/fail/skip/cancel/todo 计数（来自测试运行器的
 * 干净事件通道）连同候选身份、影响测试输入哈希、环境指纹、日志引用写入凭证文件
 * `<goalDir>/credentials/<id>.json`，并追加 `gate.credential.created` 事件。模型自述、日期文件
 * 或口头宣称**不能**产生凭证 —— 只有本入口在真实运行后写出。
 *
 * 用法（普通项目用 `.dsh-graph/config.json` 的 `test_gate` 段配置自己的测试命令；
 * 已安装插件入口 `node <插件安装目录>/scripts/test-gate-credential.mjs`；也可用已安装 CLI 的 `goal-graph test-gate-credential`，不隐式联网）：
 *   node scripts/test-gate-credential.mjs \
 *     --root <graph root> --goal <goalId> --attempt <att-NNN> \
 *     [--role executor|reviewer|supervisor] [--project <repo dir>] \
 *     [--level <层级>] \
 *     [--command "<gate command>" | --use-configured-command] [--files "a.test.ts b.test.ts"] [--id <cred-id>]
 *
 * 计数来源（真实运行，非自述）：
 *   ① 命令经既有门禁入口（`node scripts/run-tests.mjs` / `node scripts/test-tier.mjs`）运行 ⇒ 读取其
 *      `TEST_GATE_EVIDENCE_OUT` 摘要（数值来自 run-tests 的干净事件通道）；
 *   ② `node --test <targets>` ⇒ 本入口按干净事件通道 spawn（同一 reporter），从事件通道读取计数；
 *   ③ 其它命令一律**拒绝**（错误信息点名只支持 node --test 与既有 gate-script runner）；
 *      不会以「计数缺失/自述」形式放行，也不接受自行写出 `TEST_GATE_EVIDENCE_OUT` 摘要的任意命令。
 * 退出码 = 门禁命令的真实退出码（凭证照常落盘，失败计数会被复用判定拒绝）。
 *
 * g-760 修复（真实安装发布阻断）：
 *   - 全部依赖随包提供（同目录 `./test-gate.js`、`./cli/goal-files.js`、`./domain/test-event-channel.js`
 *     与 `./test-reporter-events.mjs`）；源码树不在 PATH、普通项目没有 `scripts/` 也能运行。
 *   - 普通用户项目没有 `core/tests/tier-manifest.json` 时，用自己的 `test_gate` 配置（`.dsh-graph/config.json`）
 *     声明测试命令（尤其裸 `node --test`）；层级判定走 `core/domain/test-gate-config.ts` 的纯判定。
 *   - `--files` 可映射到配置的测试命令目标（`test_gate.test_commands.files` 缺省回落 `test` 命令 + 文件）。
 *   - 不写死 booklist、不向普通项目植入 Graph 自己的 tier-manifest。
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));

/** 事件通道解析的纯域模块（与 nested-runner / test-gate 共用同一实现；随包提供）。 */
const EVENT_CHANNEL_URL = pathToFileURL(join(scriptDir, "domain", "test-event-channel.js")).href;

/**
 * g-760：clean 事件通道 reporter 定位。开发/源码树（`scripts/` 存在）用仓库内既有脚本；
 * 已安装的 `dsh-graph` 包（目录名 `dsh-graph` 或包根存在 `package.json` 且无 `scripts/test-reporter-events.mjs`）
 * 用随包提供的 `core/domain/test-reporter-events.mjs`。两者语义同一实现（构建时同源复制）。
 */
function resolveEventsReporter() {
  const repoReporter = join(scriptDir, "..", "scripts", "test-reporter-events.mjs");
  if (existsSync(repoReporter)) return { url: pathToFileURL(repoReporter).href, cleanup: null };
  const pkgReporter = join(scriptDir, "domain", "test-reporter-events.mjs");
  if (existsSync(pkgReporter)) return { url: pathToFileURL(pkgReporter).href, cleanup: null };
  return null;
}

function usage(msg) {
  process.stderr.write(`[test-gate-credential] ✖ ${msg}\n`);
  process.exit(2);
}

const BOOLEAN_FLAGS = ["use-configured-command"];
const VALUE_FLAGS = ["root", "goal", "attempt", "role", "project", "level", "command", "files", "id"];
function parseArgs(argv) {
  const out = { role: "executor" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) usage(`未知参数：${a}`);
    const k = a.slice(2);
    if (BOOLEAN_FLAGS.includes(k)) {
      out[k] = true;
      continue;
    }
    if (!VALUE_FLAGS.includes(k)) usage(`未知开关：${a}`);
    const v = argv[++i];
    if (v === undefined) usage(`${a} 需要值`);
    out[k] = v;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

const {
  findGoalFile,
} = await import(pathToFileURL(join(scriptDir, "cli", "goal-files.js")).href);
const coreGate = await import(pathToFileURL(join(scriptDir, "test-gate.js")).href);
const { parseEventChannel } = await import(EVENT_CHANNEL_URL);
const gateConfig = await import(pathToFileURL(join(scriptDir, "domain", "test-gate-config.js")).href);

if (!args.root || !args.goal || !args.attempt) {
  usage("必填：--root <graph root> --goal <goalId> --attempt <att-NNN> [--level <层级>] [--command <命令>]");
}
if (!["executor", "reviewer", "supervisor"].includes(args.role)) usage(`非法 --role：${args.role}`);

const root = resolve(args.root);
const project = resolve(args.project ?? process.cwd());
const goal = String(args.goal);
const attempt = String(args.attempt);
const role = String(args.role);
const createdDom = new Date();
const stamp = createdDom.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);

// ── g-760 att-003：项目测试命令配置（普通用户项目无 tier-manifest 时用自己的 `test_gate` 配置）──
// 共享看板配置（`.dsh-graph/config.json`，`--root` 所在）优先；候选 worktree 自身的 `.dsh-graph/config.json`
// 在共享未配置时兜底（自动配置可能写在候选目录；不覆写共享配置）。
const candidateConfig = coreGate.readTestGateConfigInDir ? coreGate.readTestGateConfigInDir(project) : null;
const rootConfig = coreGate.readProjectTestGateConfig(root);
const projectConfig = (rootConfig && (rootConfig.level || (rootConfig.test_commands && Object.keys(rootConfig.test_commands).length > 0)))
  ? rootConfig
  : (candidateConfig && (candidateConfig.level || (candidateConfig.test_commands && Object.keys(candidateConfig.test_commands).length > 0)) ? candidateConfig : rootConfig ?? candidateConfig);

/** 与裸 `node --test` 实际加载集合等价的完整发现（Node 默认规则；无法证明完整时返回错误）。 */
function readProjectTestFiles() {
  if (typeof coreGate.discoverNodeDefaultTestFiles === "function") {
    const r = coreGate.discoverNodeDefaultTestFiles(project);
    if (!r.ok) return { ok: false, reason: r.reason };
    return { ok: true, files: r.files };
  }
  return { ok: false, reason: "缺少 Node 默认发现实现（安装包不完整）" };
}

/** 发现集合转为 normalizeGateCommand 可用的结果（不抛错；失败转 error 文案）。 */
function expandBareNodeTest() {
  const disc = readProjectTestFiles();
  if (!disc.ok) return { error: disc.reason };
  return { files: disc.files };
}

let goalFile;
try {
  goalFile = findGoalFile(root, goal);
} catch (e) {
  usage(`找不到目标 ${goal}（root=${root}）：${e?.message ?? e}`);
}
const goalDir = dirname(goalFile);
const credDir = join(goalDir, "credentials");
const logDir = join(credDir, "logs");
mkdirSync(logDir, { recursive: true });
const SHARED_LEVELS = ["shakedown", "integration", "full", "everything"];

/**
 * 解析 `--level`（g-760）：
 *  - 显式值：只接受四个日常层级 / `focused/<topic>` / `files` / 由项目 `test_gate` 配置证明的自定义层级
 *    （`isConfigLevelName`）；其余一律 `非法 --level` 拒绝（exit 2，不运行、不落凭证）。
 *  - 缺省：项目 `test_gate.level`（自定义层级名）优先；否则 dsh-graph 清单项目缺省 `full`；
 *    普通项目无配置 ⇒ `full`（无 tier-manifest 时后续覆盖面校验 fail-closed）。
 */
let level = typeof args.level === "string" && args.level.trim() ? args.level.trim() : "";
if (level) {
  const known = SHARED_LEVELS.includes(level) || level === "files" || /^focused\/[A-Za-z0-9_-]+$/.test(level);
  if (!known) {
    const declaredCustom = projectConfig && gateConfig.isConfigLevelName(level) && gateConfig.resolveConfiguredCommand(projectConfig, level) !== null;
    if (!declaredCustom) {
      usage(`非法 --level：${level}（只接受 shakedown/integration/full/everything/focused/<topic>/files 或项目 test_gate 配置声明的自定义层级名）`);
    }
  }
} else {
  level = gateConfig.configDeclaredLevel(projectConfig) ?? "full";
  if (!SHARED_LEVELS.includes(level) && !gateConfig.isConfigLevelName(level)) {
    usage(`非法 --level：${level}（项目 test_gate.level 不是合法层级名）`);
  }
}
const id = String(args.id ?? `cred-${attempt}-${role}-${level.replace(/[^A-Za-z0-9]+/g, "-")}-${stamp}`);
const logRef = join(logDir, `${id}.log`);

/**
 * 解析门禁命令：返回 `{ argv, kind: "node-test" | "gate-script" | "shell" | "config", display }`。
 *
 * g-760：`--command` 显式给出优先；否则用项目 `test_gate.test_commands`（普通项目）；
 * 都无 ⇒ dsh-graph 清单项目的默认 `node scripts/test-tier.mjs <level>`。
 * `--files`（或 `--level files`）映射到配置命令（`test_commands.files` → `test`）+ 文件目标；
 * 无配置时走源码树的 `node scripts/run-tests.mjs <files>`。
 */
function resolveGateCommand() {
  if (args.files) {
    const files = String(args.files).trim().split(/\s+/).filter(Boolean);
    const configured = projectConfig ? gateConfig.resolveConfiguredCommand(projectConfig, "files") : null;
    if (configured) {
      // `files` 目标追加到配置命令（node --test 形态）；命令须显式带文件（不得靠默认发现）。
      const baseTokens = gateConfig.splitCommandTokens(configured.command);
      if (!gateConfig.isNodeTestCommand(baseTokens)) return { error: `test_gate.files/test 命令不是 node --test 形态：${configured.command}` };
      const hasFileTargets = gateConfig.nodeTestFileTargets(baseTokens) !== null;
      const argv = hasFileTargets ? baseTokens : [...baseTokens, ...files];
      const expanded4 = gateConfig.nodeTestFileTargets(baseTokens) !== null ? { files: [] } : expandBareNodeTest();
      if (expanded4.error) return { error: expanded4.error };
      const normalized = gateConfig.normalizeGateCommand(argv.join(" "), {
        readTestFiles: () => expanded4.files ?? [],
        fileExists: (rel) => existsSync(resolve(project, rel)),
      });
      if (!normalized.ok) return { error: normalized.reason };
      return { argv: normalized.argv, kind: "node-test", display: normalized.display };
    }
    return { argv: ["node", "scripts/run-tests.mjs", ...files], kind: "gate-script", display: `node scripts/run-tests.mjs ${files.join(" ")}` };
  }
  if (typeof args.command === "string" && args.command.trim()) {
    const command = args.command.trim();
    const tokens = gateConfig.splitCommandTokens(command);
    if (gateConfig.isNodeTestCommand(tokens)) {
      // `--level files` 配裸 `node --test`（无目标）必须拒绝：files 需要可解析的测试文件目标。
      if (level === "files" && gateConfig.nodeTestFileTargets(tokens) === null) {
        return { error: "--level files 需要可解析的测试文件目标（node --test <files…>），裸 node --test 无目标被拒绝" };
      }
      // --command 裸 node --test 必须完整发现（与配置口径一致）；带目标的原样保留。
      const expanded = gateConfig.nodeTestFileTargets(tokens) !== null ? { files: [] } : expandBareNodeTest();
      if (expanded.error) return { error: expanded.error };
      const normalized = gateConfig.normalizeGateCommand(command, {
        readTestFiles: () => expanded.files ?? [],
        fileExists: (rel) => existsSync(resolve(project, rel)),
      });
      if (!normalized.ok) return { error: normalized.reason };
      return { argv: normalized.argv, kind: "node-test", display: command };
    }
    if (tokens[0] === "node" && (tokens[1] === "scripts/test-tier.mjs" || tokens[1] === "scripts/run-tests.mjs")) {
      return { argv: tokens, kind: "gate-script", display: command };
    }
    // g-760 返工：只有 `node --test` 与既有 gate-script runner 有真实计数；其它命令**拒绝**（不得伪绿/不得编造计数）。
    return { error: `不支持的测试命令（当前版本只支持 node --test 与既有 gate-script runner：node scripts/test-tier.mjs / node scripts/run-tests.mjs）：${command}` };
  }
  if (args["use-configured-command"] || projectConfig) {
    const configured = projectConfig ? gateConfig.resolveConfiguredCommand(projectConfig, level) : null;
    if (configured) {
      const tokens0 = gateConfig.splitCommandTokens(configured.command);
      const hasTargets = gateConfig.nodeTestFileTargets(tokens0) !== null;
      let expanded = { files: [] };
      if (!hasTargets) {
        expanded = expandBareNodeTest();
        if (expanded.error) return { error: expanded.error };
      }
      const normalized = gateConfig.normalizeGateCommand(configured.command, {
        readTestFiles: () => expanded.files ?? [],
        fileExists: (rel) => existsSync(resolve(project, rel)),
      });
      if (!normalized.ok) return { error: normalized.reason };
      return { argv: normalized.argv, kind: "node-test", display: normalized.display };
    }
    if (args["use-configured-command"]) {
      return { error: `项目未配置 test_gate.test_commands（.dsh-graph/config.json），无法自动确定测试命令` };
    }
  }
  // dsh-graph 清单项目的默认命令（普通项目必须配置 test_gate.test_commands；缺省 --level 已在上方拒绝）
  return { argv: ["node", "scripts/test-tier.mjs", level], kind: "gate-script", display: `node scripts/test-tier.mjs ${level}` };
}

const gate = resolveGateCommand();
if (gate.error) usage(gate.error);

/* ────────────────────────────────────────────────────────────────────────────
 * `--level` 与命令**覆盖面机器交叉校验**（fail-closed，先于运行）。
 *  dsh-graph 清单项目：覆盖层级须由 test-tier 命令层级或 tier-manifest 展开文件集证明（g-744 原口径）。
 *  g-760 普通项目（无 tier-manifest）：`test_gate` 配置声明层级名（如 `test`），命令须为 node --test
 *  形态且带可解析目标（可展开为实际测试文件）；不得用配置自报日常层级（shakedown/…）。
 * ──────────────────────────────────────────────────────────────────────────── */
function loadProjectManifest() {
  try {
    return JSON.parse(readFileSync(join(project, "core", "tests", "tier-manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

function expandTierFiles(manifest, tier, chain = []) {
  const def = manifest?.tiers?.[tier];
  if (!def || chain.includes(tier)) return null;
  const next = [...chain, tier];
  const out = new Set();
  for (const parent of def.include ?? []) {
    const sub = expandTierFiles(manifest, parent, next);
    if (sub === null) return null;
    for (const f of sub) out.add(f);
  }
  for (const name of def.files ?? []) out.add(`core/tests/${String(name)}`);
  return [...out].sort();
}

function normalizeTargets(argv, kind) {
  const raw = kind === "shell" ? null : argv.slice(2);
  if (!raw || raw.length === 0) return null;
  const out = new Set();
  for (const token of raw) {
    if (token.startsWith("-")) continue;
    if (/[*?[\]{}]/.test(token)) return null;
    out.add(resolve(project, token));
  }
  return out.size > 0 ? out : null;
}

function validateLevelCoverage() {
  if (level === "files") {
    const T = normalizeTargets(gate.argv, gate.kind);
    if (!T) {
      return { ok: false, reason: `--level files 需要可解析的测试文件目标（node --test <files…> / node scripts/run-tests.mjs <files…>）` };
    }
    const missing = [...T].filter((f) => !existsSync(f));
    if (missing.length > 0) {
      return { ok: false, reason: `--level files 声明的测试文件在项目下不存在（缺 ${missing.length} 个）` };
    }
    return { ok: true };
  }
  if (level.startsWith("focused/")) {
    const manifest = loadProjectManifest();
    const topic = level.slice("focused/".length);
    const T = normalizeTargets(gate.argv, gate.kind);
    if (manifest) {
      const def = manifest?.focused?.topics?.[topic];
      if (!def) return { ok: false, reason: `专题 focused/${topic} 在清单中不存在` };
      if (!T) return { ok: false, reason: `--level ${level} 需要可解析的测试文件目标（node --test <files> / run-tests <files>）` };
      const missingFiles = [...T].filter((f) => !existsSync(f));
      if (missingFiles.length > 0) return { ok: false, reason: `--level ${level} 命令声明的测试文件在项目下不存在（缺 ${missingFiles.length} 个）` };
      const L = (def.files ?? []).map((n) => resolve(project, `core/tests/${String(n)}`));
      const missing = L.filter((f) => !T.has(f));
      if (missing.length > 0) return { ok: false, reason: `--level ${level} 声明专题未被命令覆盖（缺 ${missing.length} 个文件）` };
      return { ok: true };
    }
    if (!T) return { ok: false, reason: `--level ${level} 需要可解析的测试文件目标（node --test <files> / run-tests <files>）` };
    const missingFiles = [...T].filter((f) => !existsSync(f));
    if (missingFiles.length > 0) return { ok: false, reason: `--level ${level} 命令声明的测试文件在项目下不存在（缺 ${missingFiles.length} 个）` };
    return { ok: true };
  }
  if (!SHARED_LEVELS.includes(level) && !gateConfig.isConfigLevelName(level)) {
    return { ok: false, reason: `非法 --level：${level}` };
  }
  // dsh-graph 清单语义的四个日常层级：只能由「命令层级 ≥ 声明层级」或「目标文件集 ⊇ 层级文件集」证明。
  if (SHARED_LEVELS.includes(level)) {
    if (gate.kind === "gate-script" && gate.argv[1] === "scripts/test-tier.mjs") {
      const tiers = gate.argv.slice(2).filter((t) => !t.startsWith("-") && !t.includes("="));
      const want = SHARED_LEVELS.indexOf(level);
      const ok = tiers.some((t) => {
        const base = t.split("+")[0];
        return SHARED_LEVELS.indexOf(base) >= want;
      });
      if (!ok) return { ok: false, reason: `--level ${level} 与命令实际层级（${tiers.join("、") || "未给出"}）不符：低层命令不得自报更高层级` };
      return { ok: true };
    }
    const manifest = loadProjectManifest();
    if (!manifest) {
      return { ok: false, reason: `无法证明命令覆盖声明层级 ${level}（项目无 core/tests/tier-manifest.json）：非 test-tier 命令不得自报日常层级，请改用 --level files、项目 test_gate 自定义层级或 node scripts/test-tier.mjs <level>` };
    }
    const L = expandTierFiles(manifest, level);
    if (!L || L.length === 0) return { ok: false, reason: `层级 ${level} 在清单中不存在或为空集` };
    const T = normalizeTargets(gate.argv, gate.kind);
    if (!T) return { ok: false, reason: `--level ${level} 需要可解析的测试文件目标（node --test <files> / run-tests <files>）；该命令无法证明覆盖面` };
    const missingFiles = [...T].filter((f) => !existsSync(f));
    if (missingFiles.length > 0) return { ok: false, reason: `--level ${level} 命令声明的测试文件在项目下不存在（缺 ${missingFiles.length} 个）` };
    const missing = L.map((f) => resolve(project, f)).filter((f) => !T.has(f));
    if (missing.length > 0) {
      return { ok: false, reason: `--level ${level} 声明覆盖面未被命令覆盖（层级 ${L.length} 个文件，缺 ${missing.length} 个）` };
    }
    return { ok: true };
  }
  // g-760：普通项目自定义层级名（如 `test`）——必须由 `test_gate` 配置证明（level 或 levels 映射），
  // 且命令必须是 node --test 形态并带可解析目标（裸 `node --test` 已规范化为显式文件列表）。
  if (!projectConfig) {
    return { ok: false, reason: `层级 ${level} 未被项目 test_gate 配置证明（无 .dsh-graph/config.json 的 test_gate 段）` };
  }
  const cov = gateConfig.configLevelCovers(projectConfig, level, SHARED_LEVELS);
  if (!cov.ok) return { ok: false, reason: cov.reason };
  if (gate.kind !== "node-test") {
    return { ok: false, reason: `层级 ${level} 需要 node --test 形态的命令证明覆盖面（实际：${gate.display}）` };
  }
  const T = normalizeTargets(gate.argv, gate.kind);
  if (!T) return { ok: false, reason: `层级 ${level} 需要可解析的测试文件目标（node --test <files…>）` };
  const missingFiles = [...T].filter((f) => !existsSync(f));
  if (missingFiles.length > 0) return { ok: false, reason: `层级 ${level} 命令声明的测试文件在项目下不存在（缺 ${missingFiles.length} 个）` };
  return { ok: true };
}

{
  const cov = validateLevelCoverage();
  if (!cov.ok) usage(cov.reason);
}

/** 临时摘要路径（由 run-tests / node --test 通道写入真实计数）。 */
const tmpDir = mkdtempSync(join(tmpdir(), "dsh-graph-gate-cred-"));
const evidenceOut = join(tmpDir, "evidence.json");
const eventsOut = join(tmpDir, "events.ndjson");

let spawnArgv = gate.argv;
let displayCommand = gate.display ?? gate.argv.join(" ");
const env = { ...process.env, TEST_GATE_EVIDENCE_OUT: evidenceOut };
// 嵌套 node --test 的既有前提（与 run-tests.mjs 的 cleanTestEnv 同口径）：外层测试运行器的注入变量
// 会让内层 `node --test` 打印 "skipping running files" 且不加载任何文件（假绿）。逐出后再 spawn。
for (const k of ["NODE_TEST_CONTEXT", "NODE_TEST_WORKER_ID"]) delete env[k];
delete env.NODE_OPTIONS;

let eventsReporterCleanup = null;
if (gate.kind === "node-test") {
  const reporter = resolveEventsReporter();
  if (!reporter) usage("找不到 clean 事件通道 reporter（scripts/test-reporter-events.mjs 或 core/domain/test-reporter-events.mjs）；安装包不完整");
  eventsReporterCleanup = reporter.cleanup;
  const targets = gate.argv.slice(2);
  spawnArgv = [
    process.execPath,
    "--test",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    `--test-reporter=${reporter.url}`,
    `--test-reporter-destination=${eventsOut}`,
    ...targets,
  ];
} else if (gate.argv[0] === "node") {
  spawnArgv = [process.execPath, ...gate.argv.slice(1)];
}

/** 运行门禁并把输出写入日志文件（stdout/stderr 合流）。 */
function runGate() {
  return new Promise((resolveRun) => {
    const started = Date.now();
    const child = spawn(spawnArgv[0], spawnArgv.slice(1), {
      cwd: project,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    child.on("error", (e) => {
      err += `\n无法启动门禁命令：${e?.message ?? e}\n`;
      resolveRun({ code: 127, signal: null, out, err, ms: Date.now() - started });
    });
    child.on("close", (code, signal) => {
      resolveRun({ code, signal, out, err, ms: Date.now() - started });
    });
  });
}

const run = await runGate();
writeFileSync(logRef, `${run.out}${run.err ? "\n[stderr]\n" + run.err : ""}`, "utf8");

/** 读取真实计数：优先命令写出的摘要（run-tests 干净通道），否则 node --test 事件通道。 */
let counts = null;
let targets = 0;
let summarySource = "";
try {
  if (existsSync(evidenceOut)) {
    const payload = JSON.parse(readFileSync(evidenceOut, "utf8"));
    const c = payload?.counts ?? null;
    if (c && typeof c === "object") {
      counts = {
        pass: Number(c.pass ?? c.passed ?? 0),
        fail: Number(c.fail ?? c.failed ?? 0),
        skip: Number(c.skip ?? c.skipped ?? 0),
        cancel: Number(c.cancelled ?? c.cancel ?? 0),
        todo: Number(c.todo ?? 0),
      };
      targets = Number(payload?.targets ?? 0);
      summarySource = String(payload?.source ?? "gate-evidence");
    }
  } else if (existsSync(eventsOut)) {
    const channel = parseEventChannel(readFileSync(eventsOut, "utf8"));
    const t = channel.tally ?? channel.summary;
    if (t) {
      counts = { pass: t.pass, fail: t.fail, skip: t.skipped, cancel: t.cancelled, todo: t.todo };
      targets = channel.files?.length ?? 0;
      summarySource = "node-test-event-channel";
    }
  }
} catch {
  counts = null;
}
try {
  rmSync(tmpDir, { recursive: true, force: true });
} catch {
  /* 清理失败不影响凭证 */
}
if (typeof eventsReporterCleanup === "function") eventsReporterCleanup();

// g-760：skip/todo/cancel 不算有效通过 —— 即使测试运行器退出码为 0（skip/todo 不计失败），
// 凭证生产者也不得伪绿：非零退出（不编造计数），凭证照实落盘并被 resultIsCleanPass 判为不合格。
const cleanPass = counts
  ? (run.code === 0 && counts.pass > 0 && counts.fail === 0 && counts.skip === 0 && counts.cancel === 0 && counts.todo === 0)
  : false;

// 计数缺失 ⇒ 不编造数字（全 null 会让凭证结构不完整/被判定拒绝，但仍留痕真实退出码与日志）。
const result = {
  exit_code: typeof run.code === "number" ? run.code : null,
  pass: counts ? counts.pass : -1,
  fail: counts ? counts.fail : -1,
  skip: counts ? counts.skip : -1,
  cancel: counts ? counts.cancel : -1,
  todo: counts ? counts.todo : -1,
  at: new Date().toISOString(),
  log_ref: logRef,
};

// g-752：凭证绑定产生时的判据快照/版本（判据正文仍在 goal.md 的 Markdown；凭证与判据分离保存）。
const criteriaState = coreGate.readGoalCriteriaState
  ? coreGate.readGoalCriteriaState(root, goal, goalFile)
  : null;
const criteriaBinding = criteriaState && coreGate.criteriaBindingFromState
  ? coreGate.criteriaBindingFromState(criteriaState)
  : undefined;

const credential = coreGate.buildTestGateCredential({
  id,
  goal,
  attempt,
  role,
  repoDir: project,
  level,
  command: displayCommand,
  targets: targets > 0 ? targets : (counts ? Math.max(counts.pass + counts.fail + counts.skip + counts.cancel + counts.todo, 0) : 0),
  result,
  created_at: createdDom.toISOString(),
  env: process.env,
  criteria: criteriaBinding,
});
coreGate.writeTestGateCredential(root, goalDir, credential, { actor: `agent:${role}` });

process.stdout.write(JSON.stringify({
  credential_id: id,
  path: join(credDir, `${id}.json`),
  log_ref: logRef,
  exit_code: result.exit_code,
  counts: counts ?? null,
  summary_source: summarySource || "none",
  level,
  command: displayCommand,
  candidate: credential.candidate,
  environment_fingerprint: credential.environment.fingerprint,
  criteria_digest: credential.criteria?.digest ?? null,
  criteria_revision: credential.criteria?.revision ?? null,
}, null, 2) + "\n");
process.exitCode = cleanPass ? 0 : (typeof run.code === "number" && run.code !== 0 ? run.code : 1);
