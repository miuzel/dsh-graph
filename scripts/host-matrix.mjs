#!/usr/bin/env node
/**
 * scripts/host-matrix.mjs —— g-647 **真实宿主专题 × 三 profile** 矩阵运行器。
 *
 * 它做两件、且**只做**两件事：
 *   ① 逐个 profile 先跑**运行前预检**（`core/tests/_host-profiles.ts`，与真实宿主套件同一实现）；
 *      预检不过 ⇒ 立即 fail-closed 报出「缺什么包 / 哪个版本不一致 / 修什么」，**不进入测试**；
 *   ② 预检通过后用该 profile 的私有栈目录作为 `DSH_GRAPH_HOST_STACK_DIR`，把**观测模板专题**
 *      （`core/tests/tier-manifest.json` 的 `focused.hostProfiles`）原样交给 `scripts/run-tests.mjs`；
 *      判定口径（计数三方交叉校验、exit code）全部**继承** run-tests.mjs，本脚本不复制。
 *
 * 运行中每个 profile / 每个套件都打印一行进度（`[host-matrix] profile=… dsh=… suite=… START/DONE`），
 * 于是「整层无输出」不再等于「不知道在等什么」——这正是 g-645 事故要根治的症状。
 *
 * 用法：
 *   node scripts/host-matrix.mjs                      # 三个 profile 跑观测模板专题
 *   node scripts/host-matrix.mjs --profile 0.2.3-alpha.2   # 只跑一个 profile
 *   node scripts/host-matrix.mjs --suite g505-keepalive.test.ts --suite g506-care.test.ts
 *   node scripts/host-matrix.mjs --labels perf         # 只挑带 perf 标签的文件（透传 test-tier）
 *   node scripts/host-matrix.mjs --dry-run             # 只打印计划与预检结果，不跑测试
 *
 * 边界：矩阵**只跑专题**，不跑三份 full（见 docs/host-test-environment.md）；单参考栈 full 仍是无参
 * `node scripts/run-tests.mjs`。本脚本不安装依赖（安装走 `node scripts/host-profile.mjs install`）。
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const P = await import(pathToFileURL(join(repoRoot, "core", "tests", "_host-profiles.ts")).href);
const GATE = join(repoRoot, "scripts", "run-tests.mjs");
const TIER = join(repoRoot, "scripts", "test-tier.mjs");
const MANIFEST = join(repoRoot, "core", "tests", "tier-manifest.json");

const USAGE =
  "用法：node scripts/host-matrix.mjs [--profile <p>[,<p>…]] [--suite <file.test.ts>]… [--labels perf,variant]\n"
  + `       [--dry-run]    profile：${P.HOST_PROFILES.join(" / ")}（缺省 = 全部三个）`;

function parseArgs(argv) {
  const out = { profiles: null, suites: [], labels: [], dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} 需要一个值`);
      i += 1;
      return value;
    };
    if (arg === "--profile" || arg === "--profiles") {
      out.profiles = next().split(",").map((s) => s.trim()).filter(Boolean).map((name) => P.selectHostProfile(name));
    } else if (arg === "--suite") {
      out.suites.push(next());
    } else if (arg === "--labels") {
      out.labels = next().split(",").map((s) => s.trim()).filter(Boolean);
    } else if (arg === "--dry-run") {
      out.dryRun = true;
    } else if (arg === "--help" || arg === "-h") {
      out.help = true;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return out;
}

/** 观测模板专题：必须**显式**声明在 manifest 里，缺了就判红（不隐式挑文件）。 */
function observationTemplates() {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const def = manifest?.focused?.topics?.hostProfiles;
  if (!def || !Array.isArray(def.files) || def.files.length === 0) {
    throw new Error("tier-manifest.json 缺少 focused.hostProfiles（真实宿主 profile 观测模板专题）或其为空 ⇒ fail-closed");
  }
  return def;
}

const args = (() => {
  try {
    return parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    process.exit(2);
  }
})();
if (args.help) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

const profiles = args.profiles ?? [...P.HOST_PROFILES];
const templates = observationTemplates();
let failures = 0;

for (const profile of profiles) {
  // ① 预检先行：任何 profile 的问题都在跑测试**之前**报出来。
  let binding;
  let report;
  try {
    binding = P.resolveHostProfile(profile, process.env);
    report = P.preflightHostProfile(binding);
  } catch (error) {
    process.stderr.write(`[host-matrix] profile=${profile} PREFLIGHT-FAIL ${error?.message ?? error}\n`);
    failures += 1;
    continue;
  }
  if (report.problems.length > 0) {
    process.stderr.write(
      `[host-matrix] profile=${profile} PREFLIGHT-FAIL dir=${report.dir} node=${report.node}\n`
      + report.problems.map((p) => `  - ${p}\n`).join("")
      + `  修复：node scripts/host-profile.mjs install ${profile}\n`,
    );
    failures += 1;
    continue;
  }
  process.stdout.write(`[host-matrix] profile=${profile} PREFLIGHT-PASS ${P.describeHostProfile(report)}\n`);

  // ② 用例集合：显式 --suite 优先，否则用观测模板专题（可再按标签取交）。
  let suites;
  if (args.suites.length > 0) {
    suites = args.suites.map((name) => (name.includes("/") ? name : join("core", "tests", name)));
  } else if (args.labels.length > 0) {
    const list = spawnSync(process.execPath, [TIER, "focused/hostProfiles", "--list", "--labels", args.labels.join(",")], {
      cwd: repoRoot, encoding: "utf8",
    });
    if (list.status !== 0) {
      process.stderr.write(`[host-matrix] profile=${profile} SUITE-LIST-FAIL ${String(list.stderr || list.stdout).slice(0, 400)}\n`);
      failures += 1;
      continue;
    }
    suites = String(list.stdout).split("\n").map((s) => s.trim()).filter((s) => s.endsWith(".test.ts"));
  } else {
    suites = templates.files.map((name) => join("core", "tests", name));
  }
  if (suites.length === 0) {
    process.stderr.write(`[host-matrix] profile=${profile} 用例集合为空 ⇒ fail-closed（不得冒充绿）\n`);
    failures += 1;
    continue;
  }

  // ③ 每个 profile 的私有 DSH_HOME / TMPDIR / npm 缓存都固定在仓库 tmp/ 内（判据 2）。
  const homeDir = join(repoRoot, "tmp", "host-matrix", profile);
  mkdirSync(join(homeDir, "dsh-home"), { recursive: true });
  mkdirSync(join(homeDir, "tmpdir"), { recursive: true });
  const env = {
    ...process.env,
    DSH_GRAPH_HOST_PROFILE: profile,
    DSH_GRAPH_HOST_STACK_DIR: binding.dir,
    DSH_HOME: join(homeDir, "dsh-home"),
    TMPDIR: join(homeDir, "tmpdir"),
  };
  // 旧变量名一律清掉：避免「显式栈」被更早的旧值抢占（栈解析只认一个来源）。
  for (const legacy of ["G505_HOST_STACK_DIR", "G507_HOST_STACK_DIR"]) delete env[legacy];

  if (args.dryRun) {
    process.stdout.write(`[host-matrix] profile=${profile} DRY-RUN suites=${suites.length}: ${suites.join(" ")}\n`);
    continue;
  }

  process.stdout.write(`[host-matrix] profile=${profile} START suites=${suites.length}\n`);
  const started = Date.now();
  const run = spawnSync(process.execPath, [GATE, ...suites], { cwd: repoRoot, stdio: "inherit", env });
  const ms = Date.now() - started;
  const ok = run.status === 0;
  process.stdout.write(`[host-matrix] profile=${profile} ${ok ? "PASS" : "FAIL"} exit=${run.status ?? "signal"} ms=${ms}\n`);
  if (!ok) failures += 1;
}

process.stdout.write(`[host-matrix] summary profiles=${profiles.length} failed=${failures}\n`);
process.exit(failures === 0 ? 0 : 1);
