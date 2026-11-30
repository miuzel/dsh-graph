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
 *
 * 判定口径**不复制**：全部来自 `core/tests/_host-profiles.ts`（与真实宿主套件同一份实现）。
 * 本脚本只负责 CLI 与安装动作；它从不改产品代码、不碰共享 `node_modules`、不跑 pnpm。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const helperUrl = pathToFileURL(join(repoRoot, "core", "tests", "_host-profiles.ts")).href;
const P = await import(helperUrl);

const USAGE =
  "用法：node scripts/host-profile.mjs <list|preflight|report|install|build-deps> [profile|--all]\n"
  + `  已知 profile：${P.HOST_PROFILES.join(" / ")}（参考栈 = ${P.REFERENCE_HOST_PROFILE}）`;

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
const BUILD_DEPS = ["esbuild@0.27.0", "react@19.2.0", "react-dom@19.2.0", "yaml@^2.9.0"];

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
        process.stdout.write(`ready    ${profile}${tag}\t${state.report.dsh}\t${state.binding.dir}\n`);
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
        + `修复：node scripts/host-profile.mjs install ${report.profile}\n`);
      process.exit(1);
    }
    process.stdout.write("preflight=PASS\n");
    process.exit(0);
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
