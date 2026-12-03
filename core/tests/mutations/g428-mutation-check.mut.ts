/**
 * core/tests/mutations/g428-mutation-check.mut.ts —— g-428 判据 4'：**测试有效性变异**（一次性按需）。
 *
 * 【g-644 搬迁】本用例原名 `core/tests/g428-win-os-ledger.test.ts` 里的
 * 「g-428 判据 4：--mutation-check 负向对照必红（已构建包）／未构建时 fail-closed」。
 * 分类依据：它证明的是「对应检查**有判别力**」（定向突变后必红），属**测试有效性变异**，
 * 因此自 g-644 起移出日常层，改由一次性入口按需运行：
 *
 *     node scripts/test-mutation.mjs g428-mutation-check
 *
 * 留在日常层的另一半：`g428-win-os-ledger.test.ts` 的「未构建 ⇒ fail-closed」——那是门禁诚信
 * （防伪绿）语义，不是变异对照，**不**搬迁、**不**削弱。
 *
 * 断言与原用例**逐字一致**（只把「未构建时 fail-closed」那一支让给日常层，这里要求必须先构建）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// 用例数 < 1 时 node --test 的退出码不保证可辨识，这里放一条显式前置（也让「未构建」红因可读）。
const repoRoot = join(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(repoRoot, "scripts", "win-smoke-test.mjs");

test("g-428 mutation 前置：必须先构建 dist/core/ops.js（否则本条无意义）", () => {
  assert.ok(
    existsSync(join(repoRoot, "dist", "core", "ops.js")),
    "缺少 dist/core/ops.js ⇒ 请先在隔离 worktree 里跑 `bash scripts/build.sh`（variant 前置，不得静默跳过）",
  );
});

test("g-428 判据 4'：--mutation-check 负向对照必红（已构建包）", () => {
  const r = spawnSync(process.execPath, [SCRIPT, "--mutation-check"], { cwd: repoRoot, encoding: "utf8", timeout: 600_000 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 0, `--mutation-check 必须 exit 0（两种突变都要被捕获）\n${out.slice(-3000)}`);
  assert.match(out, /基线对照（未突变，同一夹具）[^\n]*必|基线对照/);
  assert.match(out, /还原 g-427 旧顺序[^\n]*必红已实拍/);
  assert.match(out, /文案泄漏=EPERM/, "旧顺序突变必须同时证明「不泄漏错误码」这条断言有鉴别力");
  assert.match(out, /搬迁退化为复制[^\n]*必红已实拍/);
  assert.match(out, /双份检出=true/);
  assert.doesNotMatch(out, /FAIL ❌/);
});
