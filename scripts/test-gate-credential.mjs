#!/usr/bin/env node
/**
 * scripts/test-gate-credential.mjs —— g-744 测试门禁凭证的**真实运行生产者**。
 *
 * 用途：实际执行一次门禁命令，把退出码与 pass/fail/skip/cancel/todo 计数（来自测试运行器的
 * 干净事件通道）连同候选身份、影响测试输入哈希、环境指纹、日志引用写入凭证文件
 * `<goalDir>/credentials/<id>.json`，并追加 `gate.credential.created` 事件。模型自述、日期文件
 * 或口头宣称**不能**产生凭证 —— 只有本脚本/既有门禁入口在真实运行后写出。
 *
 * 用法：
 *   node scripts/test-gate-credential.mjs \
 *     --root <graph root> --goal <goalId> --attempt <att-NNN> \
 *     [--role executor|reviewer|supervisor] [--project <repo dir>] \
 *     --level <shakedown|integration|full|everything|focused/<topic>|files> \
 *     [--command "<gate command>"] [--files "a.test.ts b.test.ts"] [--id <cred-id>]
 *
 * 计数来源（真实运行，非自述）：
 *   ① 命令经既有门禁入口（`scripts/run-tests.mjs` / `scripts/test-tier.mjs`）运行 ⇒ 读取其
 *      `TEST_GATE_EVIDENCE_OUT` 摘要（数值来自 run-tests 的干净事件通道）；
 *   ② `--command "node --test <targets>"` ⇒ 本脚本按干净事件通道 spawn（同一 reporter），
 *      从事件通道读取计数；
 *   ③ 其它命令仅在自行写出 `TEST_GATE_EVIDENCE_OUT` 摘要时有效，否则凭证计数缺失（不可复用）。
 * 退出码 = 门禁命令的真实退出码（凭证照常落盘，失败计数会被复用判定拒绝）。
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));

/** 与 run-tests.mjs 同一份事件 reporter（干净计数通道，唯一实现）。 */
const EVENTS_REPORTER = pathToFileURL(join(scriptDir, "test-reporter-events.mjs")).href;
const nestedRunnerUrl = pathToFileURL(join(scriptDir, "..", "core", "tests", "fixtures", "nested-runner.ts")).href;

function usage(msg) {
  process.stderr.write(`[test-gate-credential] ✖ ${msg}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const out = { role: "executor" };
  const keys = ["root", "goal", "attempt", "role", "project", "level", "command", "files", "id"];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) usage(`未知参数：${a}`);
    const k = a.slice(2);
    if (!keys.includes(k)) usage(`未知开关：${a}`);
    const v = argv[++i];
    if (v === undefined) usage(`${a} 需要值`);
    out[k] = v;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.root || !args.goal || !args.attempt || !args.level) {
  usage("必填：--root <graph root> --goal <goalId> --attempt <att-NNN> --level <层级>");
}
if (!["executor", "reviewer", "supervisor"].includes(args.role)) usage(`非法 --role：${args.role}`);
// --level 枚举校验（gate-credential 返工①）：只接受四个日常层级、`focused/<topic>` 与 `files`。
// 任意字符串不得被当成门禁层级写进凭证（否则 `--level bogus` 也能自我声明）。
const SHARED_LEVELS = ["shakedown", "integration", "full", "everything"];
if (!SHARED_LEVELS.includes(args.level) && args.level !== "files" && !/^focused\/[A-Za-z0-9_-]+$/.test(args.level)) {
  usage(`非法 --level：${args.level}（只接受 shakedown/integration/full/everything/focused/<topic>/files）`);
}

const root = resolve(args.root);
const project = resolve(args.project ?? process.cwd());
const goal = String(args.goal);
const attempt = String(args.attempt);
const level = String(args.level);
const role = String(args.role);
const createdDom = new Date();
const stamp = createdDom.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
const id = String(args.id ?? `cred-${attempt}-${role}-${level.replace(/[^A-Za-z0-9]+/g, "-")}-${stamp}`);

const { findGoalFile } = await import(pathToFileURL(join(scriptDir, "..", "core", "cli", "goal-files.ts")).href);
const coreGate = await import(pathToFileURL(join(scriptDir, "..", "core", "test-gate.ts")).href);
const { parseEventChannel } = await import(nestedRunnerUrl);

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
const logRef = join(logDir, `${id}.log`);

/** 解析门禁命令：返回 { argv, kind: "node-test" | "gate-script" | "shell" }。 */
function resolveGateCommand() {
  if (args.command) {
    const parts = String(args.command).trim().split(/\s+/);
    if (parts[0] === "node" && parts[1] === "--test") {
      return { argv: parts, kind: "node-test" };
    }
    // 既有门禁入口脚本（test-tier / run-tests）是 gate-script 形态：覆盖面校验按「命令层级 / 目标文件集」核验，
    // 不把它退化成无法解析目标的 shell（否则 `node scripts/test-tier.mjs full` 永远无法通过校验）。
    if (parts[0] === "node" && (parts[1] === "scripts/test-tier.mjs" || parts[1] === "scripts/run-tests.mjs")) {
      return { argv: parts, kind: "gate-script", display: String(args.command).trim() };
    }
    return { argv: ["bash", "-lc", String(args.command)], kind: "shell", display: String(args.command).trim() };
  }
  if (args.files) {
    const files = String(args.files).trim().split(/\s+/).filter(Boolean);
    return { argv: ["node", "scripts/run-tests.mjs", ...files], kind: "gate-script", display: `node scripts/run-tests.mjs ${files.join(" ")}` };
  }
  return { argv: ["node", "scripts/test-tier.mjs", level], kind: "gate-script", display: `node scripts/test-tier.mjs ${level}` };
}

const gate = resolveGateCommand();

/* ────────────────────────────────────────────────────────────────────────────
 * 返工②：`--level` 与 `--command` 的**覆盖面机器交叉校验**（fail-closed，先于运行）。
 *  `--level` 声明的是「这次运行覆盖哪一层测试」：必须能由命令**实际执行的测试文件集合**证明
 *  （读项目自己的 `core/tests/tier-manifest.json` 展开层级文件集）。
 *   - 命令是 `node scripts/test-tier.mjs <tier>`：命令层级须 ≥ 声明层级（高层覆盖低层）；
 *   - 命令是 `node --test <files>` / `node scripts/run-tests.mjs <files>`：目标文件集须 ⊇ 层级文件集；
 *   - 其它 shell 命令（无法解析目标集合）或无分层清单的项目：不得自报日常层级（只能用 `files` 或
 *     `focused/<topic>`）；声称层级却不被证明 ⇒ 拒绝（exit 2，不运行、不落凭证）。
 * ──────────────────────────────────────────────────────────────────────────── */
function loadProjectManifest() {
  try {
    return JSON.parse(readFileSync(join(project, "core", "tests", "tier-manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

function expandTierFiles(manifest, tier, chain = []) {
  // 清单存在但缺该层级（含 `everything`：dsh-graph 的 `everything` 按契约不登记进 tiers，磁盘全集只属于
  // test-tier 入口）⇒ **不静默回落**磁盘通配列表（否则 1 个 .test.ts 的项目可自报 everything targets=1），
  // 一律判为「清单中不存在或为空集」由调用方 fail-closed。空集由上层校验（L.length===0）拒绝。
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
    if (/[*?[\]{}]/.test(token)) return null; // 通配无法静态证明覆盖面 ⇒ fail-closed
    out.add(resolve(project, token));
  }
  return out.size > 0 ? out : null;
}

function validateLevelCoverage() {
  // `--level files` = 指定文件集补测（非层级）：不要求覆盖任何清单文件，但**必须给出可解析且存在的测试文件
  // 目标**（`node --test <files…>` / `node scripts/run-tests.mjs <files…>`）。不得因默认命令缺失就放行
  // （否则不带 `--command` 会跑 0 个测试仍落盘一张 targets=0 的凭证）。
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
      // 有清单：专题必须真实登记且命令目标覆盖专题文件集（缺专题不得静默放行）。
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
    // 无清单：专题不是日常层级（不会被更高层覆盖），但仍要求可解析且存在的测试目标。
    if (!T) return { ok: false, reason: `--level ${level} 需要可解析的测试文件目标（node --test <files> / run-tests <files>）` };
    const missingFiles = [...T].filter((f) => !existsSync(f));
    if (missingFiles.length > 0) return { ok: false, reason: `--level ${level} 命令声明的测试文件在项目下不存在（缺 ${missingFiles.length} 个）` };
    return { ok: true };
  }
  if (!SHARED_LEVELS.includes(level)) {
    return { ok: false, reason: `非法 --level：${level}` };
  }
  // 日常层级：只能由「命令层级 ≥ 声明层级」或「目标文件集 ⊇ 层级文件集」证明。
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
    return { ok: false, reason: `无法证明命令覆盖声明层级 ${level}（项目无 core/tests/tier-manifest.json）：非 test-tier 命令不得自报日常层级，请改用 --level files 或 node scripts/test-tier.mjs <level>` };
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

if (gate.kind === "node-test") {
  // `node --test <targets>`：本脚本按干净事件通道 spawn（与 run-tests 同一 reporter），计数取自事件通道。
  const targets = gate.argv.slice(2);
  spawnArgv = [
    process.execPath,
    "--test",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    `--test-reporter=${EVENTS_REPORTER}`,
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
}, null, 2) + "\n");
process.exitCode = typeof run.code === "number" ? run.code : 1;
