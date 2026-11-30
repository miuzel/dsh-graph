#!/usr/bin/env node
/**
 * scripts/host-verify.mjs —— g-647 **跨树复验**：用本候选树的 profile 预检 + 宿主栈，去跑**另一棵树**
 * （典型：g-645 的集成候选工作树）里的真实宿主测试。
 *
 * 为什么需要单独的入口（评审意见 7 的根因）：g-645 候选树是旧代码，**没有** `_host-profiles.ts`，
 * 在那棵树里 `export DSH_GRAPH_HOST_PROFILE=…` 只会得到「环境变量没人读」⇒ 预检根本没发生，
 * 裸跑出来的绿/红都无法归因到某个 profile。本脚本把「预检」与「执行」拆开：
 *   ① **预检**永远在**本树**做（`core/tests/_host-profiles.ts` 是唯一真源）；
 *   ② 预检通过后，用 `--cwd <目标树>` 把同一份显式栈/DSH_HOME/TMPDIR 环境交给目标树里的
 *      `scripts/run-tests.mjs` 跑指定文件（目标树必须**已经构建**过自己的 `dist/`，否则测的是别人的产物）。
 *
 * 用法：
 *   node scripts/host-verify.mjs --cwd ../g-645-att-01 \
 *     [--profile 0.2.2-rc.5] [--stack <node_modules/@deepseek-ai>] \
 *     [--suite g474-child-reuse.test.ts]… [--label <自由文本>] [--dry-run]
 *
 * 语义边界（如实，不得夸大）：
 *   · 本脚本**只证明「在该 profile 的固定栈上，目标树的这批用例跑出什么结果」**；
 *   · 它不构建目标树、不改目标树、不推断目标树的目标/判据；
 *   · 目标树的套件若本身是旧代码（不含 profile 支持），其行为来自目标树自己的实现 —— 这正是复验要看的。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir as osTmpdir } from "node:os";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const P = await import(pathToFileURL(join(repoRoot, "core", "tests", "_host-profiles.ts")).href);

const USAGE =
  "用法：node scripts/host-verify.mjs --cwd <目标树> [--profile <p>] [--stack <dir>]\n"
  + "       [--suite <file.test.ts>]… [--label <text>] [--dry-run]\n"
  + `  profile：${P.HOST_PROFILES.join(" / ")}（缺省 = 参考栈 ${P.REFERENCE_HOST_PROFILE}）\n`
  + "  目标树必须已经构建过（其 dist/ 是本次复验对象）；TMPDIR 缺省必须解析到两棵树之外。";

function parseArgs(argv) {
  const out = { cwd: null, profile: null, stack: null, suites: [], label: null, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} 需要一个值`);
      i += 1;
      return value;
    };
    if (arg === "--cwd") out.cwd = next();
    else if (arg === "--profile") out.profile = next();
    else if (arg === "--stack") out.stack = next();
    else if (arg === "--suite") out.suites.push(next());
    else if (arg === "--label") out.label = next();
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`未知参数：${arg}`);
  }
  return out;
}

/** TMPDIR 前置（与 `host-matrix.mjs` 同一条本仓库口径）：必须解析到**两棵树之外**。 */
function tmpdirPrecondition(targetRoot) {
  const base = resolve(process.env.TMPDIR ?? osTmpdir());
  const roots = [resolve(repoRoot), resolve(targetRoot)].flatMap((r) => {
    try { return [resolve(r), realpathSync(r)]; } catch { return [resolve(r)]; }
  });
  const real = (() => { try { return realpathSync(base); } catch { return base; } })();
  for (const root of roots) {
    if (real === root || real.startsWith(root + sep)) {
      return { ok: false, reason: `TMPDIR=${real} 落在 ${root} 内；「非工作区」类用例要求祖先链无 .dsh-graph，请指到两棵树之外` };
    }
  }
  mkdirSync(base, { recursive: true });
  return { ok: true, dir: base };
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
if (!args.cwd) {
  process.stderr.write(`必须给出 --cwd <目标树>\n${USAGE}\n`);
  process.exit(2);
}

const targetRoot = resolve(repoRoot, args.cwd);
if (!existsSync(targetRoot)) {
  process.stderr.write(`[host-verify] 目标树不存在：${targetRoot}\n`);
  process.exit(2);
}
const targetRunner = join(targetRoot, "scripts", "run-tests.mjs");
if (!existsSync(targetRunner)) {
  process.stderr.write(`[host-verify] 目标树缺 scripts/run-tests.mjs：${targetRoot}（不是 dsh-graph 树？）\n`);
  process.exit(2);
}
// 目标树必须已构建：否则「复验」测的是别人的 dist，结论不成立。
if (!existsSync(join(targetRoot, "dist", "index.js"))) {
  process.stderr.write(
    `[host-verify] 目标树未构建（缺 ${join(targetRoot, "dist", "index.js")}）：先用该树自己的 bash scripts/build.sh 构建，`
    + `不要在别的树里替它构建。\n`,
  );
  process.exit(2);
}

// ① 预检**在本树**做（唯一真源），并可显式指定栈覆盖默认 profile 目录。
let binding;
let report;
try {
  binding = P.resolveHostProfile(args.profile ?? undefined, args.stack
    ? { ...process.env, DSH_GRAPH_HOST_STACK_DIR: args.stack }
    : process.env);
  report = P.preflightHostProfile(binding);
} catch (error) {
  process.stderr.write(`[host-verify] PREFLIGHT-FAIL ${error?.message ?? error}\n`);
  process.exit(1);
}
if (report.problems.length > 0) {
  process.stderr.write(
    `[host-verify] PREFLIGHT-FAIL dir=${report.dir} node=${report.node}\n`
    + report.problems.map((p) => `  - ${p}\n`).join("")
    + `  修复：node scripts/host-profile.mjs install ${report.profile}\n`,
  );
  process.exit(1);
}
process.stdout.write(`[host-verify] PREFLIGHT-PASS ${P.describeHostProfile(report)}\n`);

const tmpPre = tmpdirPrecondition(targetRoot);
if (!tmpPre.ok) {
  process.stderr.write(`[host-verify] TMPDIR-PRECONDITION-FAIL ${tmpPre.reason}\n`);
  process.exit(1);
}

if (args.suites.length === 0) {
  process.stderr.write(`[host-verify] 至少给一个 --suite（不猜目标树要跑什么）\n`);
  process.exit(2);
}

const home = join(repoRoot, "tmp", "host-verify", `${report.profile}-${Date.now()}`);
mkdirSync(join(home, "dsh-home"), { recursive: true });
const env = {
  ...process.env,
  DSH_GRAPH_HOST_PROFILE: report.profile,
  DSH_GRAPH_HOST_STACK_DIR: binding.dir,
  DSH_HOME: join(home, "dsh-home"),
  TMPDIR: tmpPre.dir,
  DSH_GATE_DISCOVERY: "explicit",
  DSH_GATE_DSH_ROOT: binding.dir,
};
for (const legacy of ["G505_HOST_STACK_DIR", "G507_HOST_STACK_DIR"]) delete env[legacy];

const label = args.label ? ` label=${args.label}` : "";
process.stdout.write(
  `[host-verify] target=${targetRoot} profile=${report.profile} suites=${args.suites.length}${label} START\n`,
);
if (args.dryRun) {
  process.stdout.write(`[host-verify] DRY-RUN ${JSON.stringify({ targetRoot, stack: binding.dir, tmpdir: tmpPre.dir, suites: args.suites })}\n`);
  process.exit(0);
}

const started = Date.now();
const run = spawnSync(process.execPath, [targetRunner, ...args.suites.map((s) => (s.includes("/") ? s : `core/tests/${s}`))], { cwd: targetRoot, stdio: "inherit", env });
const ms = Date.now() - started;
process.stdout.write(
  `[host-verify] target=${targetRoot} profile=${report.profile} ${run.status === 0 ? "PASS" : "FAIL"} exit=${run.status ?? "signal"} ms=${ms}${label}\n`,
);
process.exit(run.status === 0 ? 0 : 1);
