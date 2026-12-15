/**
 * core/tests/mutations/g667-revoke.mut.ts —— g-667 追加（范围 B）**测试有效性变异**（一次性按需）。
 *
 * 分类依据（g-644 口径）：它证明的是「`g667-note-revoke.test.ts` 的断言**有判别力**」——
 * 定点把产品代码改坏后同一套断言必红。属**测试有效性变异**，故不进任何日常层与发布门禁，
 * 只由一次性入口按需运行：
 *
 *     node scripts/test-mutation.mjs g667-revoke
 *
 * 它跑的就是 `scripts/g667-revoke-mutation-check.mjs`（逐条变异 → 跑真实套件 → 断言必红 →
 * 字节级还原并核对 sha256）。把入口脚本独立出来，是为了让「怎么变异」可被人工审阅，
 * 本文件只承担红绿判定与前置检查。
 *
 * ⚠️ 前置：必须先 `bash scripts/build.sh`（`run-tests.mjs` 的套件加载 dist；未构建 ⇒ 前置失败，不静默跳过）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(repoRoot, "scripts", "g667-revoke-mutation-check.mjs");

test("g-667 追加 mutation 前置：必须先构建 dist（否则本套件无意义）", () => {
  assert.ok(
    existsSync(join(repoRoot, "dist", "core", "board-notes.js")),
    "缺少 dist/core/board-notes.js ⇒ 请先在隔离 worktree 里跑 `bash scripts/build.sh`（前置，不得静默跳过）",
  );
});

test("g667-revoke 判据：7 个定点变异全部被 g667-note-revoke.test.ts 抓到（无存活变异）", () => {
  const r = spawnSync(process.execPath, [SCRIPT, "--json"], { cwd: repoRoot, encoding: "utf8", timeout: 900_000 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 0, `变异对照必须 exit 0（每个变异都要被测试抓到）\n${out.slice(-3000)}`);
  const line = out.split("\n").find((l) => l.startsWith("[evidence] "));
  assert.ok(line, `必须输出 [evidence] 行（实得 ${out.slice(-400)}）`);
  const ev = JSON.parse(line.slice("[evidence] ".length));
  assert.equal(ev.pass, true, `不得有关把变异存活：${JSON.stringify(ev.survivors)}`);
  // 防「悄悄删条」：总数与把关数都必须与脚本清单一致。非把关项（无对应黑盒断言，如实登记存活）
  // 单列，不参与判红 —— 但**必须**出现在 evidence 里，不允许被静默移除。
  assert.equal(ev.mutations, 7, "变异条数必须与脚本清单一致（防被静默删条）");
  assert.equal(ev.gating, 7, "把关变异条数必须与脚本清单一致");
  assert.equal(ev.killed, ev.gating, "全部把关变异都必须被判红");
  assert.deepEqual(ev.survivors, [], "把关变异不得存活");
});
