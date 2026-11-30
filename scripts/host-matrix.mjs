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
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const P = await import(pathToFileURL(join(repoRoot, "core", "tests", "_host-profiles.ts")).href);
const GATE = join(repoRoot, "scripts", "run-tests.mjs");
const TIER = join(repoRoot, "scripts", "test-tier.mjs");
const MANIFEST = join(repoRoot, "core", "tests", "tier-manifest.json");

const USAGE =
  "用法：node scripts/host-matrix.mjs [--profile <p>[,<p>…]] [--suite <file.test.ts>]… [--labels perf,variant]\n"
  + `       [--dry-run] [--tmpdir outside|inside]\n`
  + `       profile：${P.HOST_PROFILES.join(" / ")}（缺省 = 全部三个）；TMPDIR 缺省必须解析到仓库外（见 --help 注释）`;

/**
 * **TMPDIR 前置条件自检**（见主循环 ③「TMPDIR 双前置」）。
 *
 * 本仓库对 TMPDIR 的要求取决于**用例组**，必须在运行前显式判定，而不是让某组用例在最后阶段无缘无故变红：
 *   · `outside`（默认）：TMPDIR 必须解析到仓库之外。原因：「非工作区 / 非 git 目录」用例要求沙箱祖先链上
 *     没有 `.dsh-graph`，而仓库工作树里就有 —— TMPDIR 落在树内时这组必然失败（且失败原因与产品无关）。
 *   · `inside`：TMPDIR 必须在仓库 `tmp/` 内（隔离产物不出仓库）。
 * 解析用 `realpath`：`/tmp` 在某些机器上是到工作区的软链，只比字符串会被骗过。
 *
 * @returns {{ok: true, dir: string, mode: string} | {ok: false, reason: string}}
 */
function preflightTmpdir(mode) {
  const want = mode === "inside" ? "inside" : "outside";
  const base = resolve(process.env.TMPDIR ?? tmpdir());
  const root = resolve(repoRoot);
  const realBase = (() => { try { return realpathSync(base); } catch { return base; } })();
  const realRoot = (() => { try { return realpathSync(root); } catch { return root; } })();
  const inside = realBase === realRoot || realBase.startsWith(realRoot + sep);
  if (want === "outside" && inside) {
    return {
      ok: false,
      reason: `TMPDIR=${realBase} 落在仓库工作树内（${realRoot}）——「非工作区 / 非 git 目录」用例组要求沙箱祖先链`
        + `上没有 .dsh-graph，树内 TMPDIR 会让它们必然红。请把 TMPDIR 指到仓库外（如 TMPDIR=/tmp/g647-tmp），`
        + `或显式用 --tmpdir inside 接受该组用例如实失败。`,
    };
  }
  if (want === "inside" && !inside) {
    return {
      ok: false,
      reason: `TMPDIR=${realBase} 不在仓库 tmp/ 内（${realRoot}）——--tmpdir inside 要求隔离产物留在仓库内。`,
    };
  }
  mkdirSync(base, { recursive: true });
  return { ok: true, dir: base, mode: want };
}

function parseArgs(argv) {
  const out = { profiles: null, suites: [], labels: [], dryRun: false, tmpdir: "outside" };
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
    } else if (arg === "--tmpdir") {
      const mode = next();
      if (mode !== "outside" && mode !== "inside") throw new Error(`--tmpdir 只接受 outside|inside（收到 ${mode}）`);
      out.tmpdir = mode;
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

  // ③ 每个 profile 的私有 DSH_HOME / 栈目录都在仓库 tmp/ 内（判据 2）。
  //
  // **TMPDIR 双前置**（g-647 返工，判据 4 × 判据 5 的冲突）：仓库里有两组用例对 TMPDIR 的要求相反 ——
  //   · 「非工作区 / 非 git 目录」组（g314/g316/g317/g637）要求沙箱的**祖先链上没有 `.dsh-graph`**，
  //     TMPDIR 落在本工作树内时必然被向上查找命中 ⇒ 这组只能把 TMPDIR 指到仓库外；
  //   · 交付物落盘纪律要求隔离产物留在仓库 `tmp/` 内。
  // 二者写成一行环境变量互斥。本入口的做法：**分别自检两个前置**，再按用例组各自成立：
  //   · 默认：TMPDIR 必须解析到仓库**之外**（否则 `tmp/` 自身在工作树内，这组用例的语义不成立），
  //     自检不过就 fail-closed 并打印原因 —— 不静默换目录、不靠用例自己猜；
  //   · `--tmpdir inside`：给需要「TMPDIR 在仓库 tmp/ 内」的调用方显式选择（用例组不同则各自失败，如实报）。
  const homeDir = join(repoRoot, "tmp", "host-matrix", profile);
  mkdirSync(join(homeDir, "dsh-home"), { recursive: true });
  mkdirSync(join(homeDir, "npm-cache"), { recursive: true });
  const tmpdirSetting = preflightTmpdir(args.tmpdir);
  if (!tmpdirSetting.ok) {
    process.stderr.write(`[host-matrix] profile=${profile} TMPDIR-PRECONDITION-FAIL ${tmpdirSetting.reason}\n`);
    failures += 1;
    continue;
  }
  const env = {
    ...process.env,
    DSH_GRAPH_HOST_PROFILE: profile,
    DSH_GRAPH_HOST_STACK_DIR: binding.dir,
    DSH_HOME: join(homeDir, "dsh-home"),
    TMPDIR: tmpdirSetting.dir,
    npm_config_cache: join(homeDir, "npm-cache"),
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
