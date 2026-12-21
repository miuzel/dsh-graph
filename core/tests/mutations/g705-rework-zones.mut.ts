/**
 * core/tests/mutations/g705-rework-zones.mut.ts —— g-705 / v1.4.0-D **测试有效性变异**（一次性按需）。
 *
 * 分类依据（g-644 口径）：它证明的是「`execution-rework-zones-g705.test.ts` 的断言**有判别力**」——
 * 定点把真实产品代码改坏后同一套断言必红。属**测试有效性变异**，故不进任何日常层与发布门禁，
 * 只由一次性入口按需运行：
 *
 *     node scripts/test-mutation.mjs g705-rework-zones
 *
 * 它跑的就是 `scripts/g705-rework-mutation-check.mjs`（逐条变异 `dist/` 产物 → 跑真实套件 →
 * 断言必红且点名预期用例 → 从内存快照还原并核对 sha256）。
 *
 * 本轮实测价值：`no-dedup` 变异**首轮存活** —— 当时的去重用例只直接调纯函数
 * `splitReworkReference`，而真实渲染路径里的去重调用被改坏时套件仍全绿。据此补了
 * 「参考区去重走真实渲染路径」用例（并修正了缩进归一化缺陷），该变异之后才被判红。
 *
 * ⚠️ 前置：必须先 `bash scripts/build.sh`（套件加载 `dist/`；未构建 ⇒ 前置失败，不静默跳过）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(repoRoot, "scripts", "g705-rework-mutation-check.mjs");

test("g-705 mutation 前置：必须先构建 dist（否则本套件无意义）", () => {
  assert.ok(
    existsSync(join(repoRoot, "dist", "core", "ops.js")) && existsSync(join(repoRoot, "dist", "index.js")),
    "缺少 dist/core/ops.js 或 dist/index.js ⇒ 请先在隔离 worktree 里跑 `bash scripts/build.sh`（前置，不得静默跳过）",
  );
});

test("g705-rework-zones 判据：8 个定点变异全部被 execution-rework-zones-g705.test.ts 抓到", () => {
  const r = spawnSync(process.execPath, [SCRIPT, "--json"], { cwd: repoRoot, encoding: "utf8", timeout: 900_000 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 0, `变异对照必须 exit 0（每个变异都要被测试抓到）\n${out.slice(-3000)}`);
  const line = out.split("\n").find((l) => l.startsWith("[evidence] "));
  assert.ok(line, `必须输出 [evidence] 行（实得 ${out.slice(-400)}）`);
  const ev = JSON.parse(line.slice("[evidence] ".length));
  assert.equal(ev.pass, true, `不得有关把变异存活：${JSON.stringify(ev.survivors)}`);
  // 防「悄悄删条」：条数必须与脚本清单一致（静默移除一条变异等于削弱本套件）。
  assert.equal(ev.mutations, 8, "变异条数必须与脚本清单一致");
  assert.equal(ev.killed, ev.mutations, "全部变异都必须被判红");
  assert.deepEqual(ev.survivors, [], "不得有存活变异");
});
