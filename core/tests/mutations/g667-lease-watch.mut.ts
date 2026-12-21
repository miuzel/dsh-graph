/**
 * core/tests/mutations/g667-lease-watch.mut.ts —— g-717 **测试有效性变异**（一次性按需）。
 *
 * 背景：g-714 为「同一条命令闭环四步负向对照」，在测试夹具 `_g667-archive-fixtures.ts` 里留了
 * 常驻 env 开关 `G714_LEASE_WATCH_BUG`，把租约观察点改回「少一层 `requests`」的错误形态。
 * g-717 判定那是**负向对照污染主线**：夹具里留着「如何制造 bug」的知识、是永不执行的死路径，
 * 还会被 shell 残留导出误触。持久守卫本就不依赖它 —— archive ⑩ / intents ⑪ 的
 * 「夹具中必须真的存在租约」非空前置仍在，任何人改错观察点都会在正常运行时判红。
 *
 * 故开关移除，判别力**改由此处承载**（AGENTS.md §3：变异测试只在一次性套件里）。
 * 分类依据（g-644 口径）：它证明的是「`g667-note-archive` / `g667-note-intents` 的租约观察
 * 断言**有判别力**」—— 定点把 `LEASE_DIR_LITERAL` 少一层后同一套断言必红。属
 * **测试有效性变异**，故不进任何日常层与发布门禁，只由一次性入口按需运行：
 *
 *     node scripts/test-mutation.mjs g667-lease-watch
 *
 * 它跑的就是 `scripts/g667-lease-watch-mutation-check.mjs`（变异 → 跑真实套件 → 断言必红 →
 * 字节级还原并核对 sha256 → 还原后复绿）。变异逻辑独立成脚本便于人工审阅，
 * 本文件只承担红绿判定与前置检查。
 *
 * ⚠️ 前置：必须先 `bash scripts/build.sh`（`run-tests.mjs` 的套件加载 dist；未构建 ⇒ 前置失败，不静默跳过）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(repoRoot, "scripts", "g667-lease-watch-mutation-check.mjs");

test("g667-lease-watch mutation 前置：必须先构建 dist（否则本套件无意义）", () => {
  assert.ok(
    existsSync(join(repoRoot, "dist", "core", "board-notes.js")),
    "缺少 dist/core/board-notes.js ⇒ 请先在隔离 worktree 里跑 `bash scripts/build.sh`（前置，不得静默跳过）",
  );
});

test("g-717 前置：夹具不再有常驻缺陷模拟开关（变异对象是那条独立真源字面量）", () => {
  const fixtures = join(repoRoot, "core", "tests", "_g667-archive-fixtures.ts");
  assert.ok(existsSync(fixtures), `夹具必须存在：${fixtures}`);
  const text = readFileSync(fixtures, "utf8");
  assert.ok(
    !/process\.env\.G714_LEASE_WATCH_BUG/.test(text),
    "夹具不得再读 G714_LEASE_WATCH_BUG（g-717 已移除；负向对照只属一次性变异套件）",
  );
  assert.ok(
    text.includes('export const LEASE_DIR_LITERAL = ["requests", ".authorities"] as const;'),
    "夹具必须保留独立真源字面量 LEASE_DIR_LITERAL 的正确形态（变异以它为对象）",
  );
});

test("g667-lease-watch 判据：观察点少一层 requests 必被两个 g667 套件抓到（改坏红 ⇒ 还原绿）", () => {
  const r = spawnSync(process.execPath, [SCRIPT, "--json"], { cwd: repoRoot, encoding: "utf8", timeout: 900_000 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 0, `变异对照必须 exit 0（变异要被抓到且还原后复绿）\n${out.slice(-3000)}`);
  const line = out.split("\n").find((l) => l.startsWith("[evidence] "));
  assert.ok(line, `必须输出 [evidence] 行（实得 ${out.slice(-400)}）`);
  const ev = JSON.parse(line.slice("[evidence] ".length));
  assert.equal(ev.pass, true, `不得有存活变异：${JSON.stringify(ev.survivors)}`);
  assert.equal(ev.mutations, 1, "变异条数必须与脚本清单一致（防被静默删条）");
  assert.equal(ev.killed, 1, "把关变异必须被判红");
  assert.deepEqual(ev.survivors, [], "变异不得存活");
  assert.equal(ev.restoredGreen, true, "还原后两个 g667 套件必须复绿");
});
