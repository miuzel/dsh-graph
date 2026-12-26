#!/usr/bin/env node
/**
 * scripts/test-gate-credential.mjs —— g-744 测试门禁凭证生产者的**源码树入口**（g-760：真实入口随发布包提供）。
 *
 * 已安装插件（`dsh-graph` 包）的版本无关入口 = 包内 `scripts/test-gate-credential.mjs`
 * （构建时由 `core/test-gate-credential.mjs` 原样复制而来；依赖全部随包提供：
 * `core/test-gate.js`、`core/cli/goal-files.js`、`core/domain/test-event-channel.js`、
 * `core/domain/test-gate-config.js`、`core/domain/test-reporter-events.mjs`）。
 *
 * 本文件在源码树（未构建）里运行同一份实现：把实现源码复制到仓库内 `tmp/` 下的临时目录（`core/`
 * 布局），Node 原生 type-stripping 直接执行 TS 库；唯一实现只有 `core/test-gate-credential.mjs`
 * 一份，源码树与发布包不各写一套。argv 与退出码原样透传。
 *
 * 用法：node scripts/test-gate-credential.mjs --root <graph root> --goal <goalId> --attempt <att-NNN>
 *        [--role executor|reviewer|supervisor] [--project <repo dir>] [--level <层级>]
 *        [--command "<gate command>"] [--files "a.test.ts b.test.ts"] [--id <cred-id>]
 * 普通项目在 `.dsh-graph/config.json` 的 `test_gate` 段声明自己的测试命令（如裸 `node --test`）。
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

/** 源码树直接运行实现（源码树有 TS 依赖、无 dist）；发布包内运行已构建的 jiti/编译产物（dist/core）。 */
function stageSourceLayout() {
  const stageRoot = join(repoRoot, "tmp");
  mkdirSync(stageRoot, { recursive: true });
  const dir = mkdtempSync(join(stageRoot, "gate-credential-src-"));
  const core = join(dir, "core");
  mkdirSync(join(core, "cli"), { recursive: true });
  mkdirSync(join(core, "domain"), { recursive: true });
  const copy = (rel) => {
    const from = join(repoRoot, rel);
    const to = join(core, rel.startsWith("core/") ? rel.slice(5) : rel);
    if (!existsSync(from)) throw new Error(`源码树入口缺少实现依赖：${rel}`);
    cpSync(from, to);
  };
  copy("core/test-gate-credential.mjs");
  copy("core/test-gate.ts");
  copy("core/events.ts");
  copy("core/cache-state.ts");
  copy("core/machine.ts");
  copy("core/platform.ts");
  copy("core/domain/test-gate.ts");
  copy("core/domain/test-event-channel.ts");
  copy("core/domain/test-gate-config.ts");
  copy("core/domain/model.ts");
  copy("core/cli/goal-files.ts");
  copy("scripts/test-reporter-events.mjs");
  writeFileSync(join(dir, "package.json"), '{"type":"module"}\n', "utf8");
  return { dir, entry: join(core, "test-gate-credential.mjs"), cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结果 */ } } };
}

// 发布包内（dist/scripts 或包内 scripts/）：与实现同源的构建副本直接运行（dist/core 已编译为 .js）。
const distImpl = join(repoRoot, "dist", "core", "test-gate-credential.mjs");
const builtImpl = join(repoRoot, "core", "test-gate-credential.mjs");
let entry = null;
let cleanup = () => {};
const isBuiltTree = existsSync(join(here, "..", "core", "test-gate-credential.mjs"))
  && existsSync(join(here, "..", "core", "test-gate.js"))
  && !existsSync(join(here, "..", "core", "ops.ts"));
if (existsSync(distImpl)) {
  entry = distImpl;
} else if (isBuiltTree) {
  entry = builtImpl;
} else {
  try {
    const staged = stageSourceLayout();
    entry = staged.entry;
    cleanup = staged.cleanup;
  } catch (e) {
    process.stderr.write(`[test-gate-credential] 源码树入口初始化失败：${e?.message ?? e}\n`);
    process.exit(2);
  }
}
const result = spawnSync(process.execPath, [entry, ...process.argv.slice(2)], { stdio: "inherit" });
cleanup();
process.exitCode = typeof result.status === "number" ? result.status : 1;
