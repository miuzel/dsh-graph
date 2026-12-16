#!/usr/bin/env node
/**
 * g-717 **负向对照**（原 g-714 第 ② 步的一次性形态）：把租约**观察点**改坏，确认用例必红。
 *
 * 为什么需要：`snapshotLeaseDir` / `listLeaseFiles` 若看错目录（少一层 `requests`），
 * 前后两次快照都是 `<absent>`，「租约不变化」就在数学上必然成立 —— 断言看着绿、其实什么也没观测。
 * 这正是 g-714 修掉的真实缺陷形态（治理文档 §3 P0-B）。
 *
 * g-717 之前这靠测试夹具里的常驻 env 开关 `G714_LEASE_WATCH_BUG` 模拟；那让负向对照变成
 * 「主线里可随时触发的东西」，且是永不执行的死路径，故移除。判别力改由此处承载体：
 * `AGENTS.md` §3「变异测试只在一次性套件里」（g-644）。
 *
 * 每条变异断言两件事（与 g667-revoke 同一口径）：
 *   ① 变异**确实生效**（命中数变化符合预期，否则对照无效）；
 *   ② 同一套件在该变异下**必红**（且不是「打崩套件」冒充判别力）；
 * 每次变异后**无条件还原**（字节级快照 + sha256 复核）。
 *
 * 用法：node scripts/g667-lease-watch-mutation-check.mjs [--json]
 * 退出码：0 = 全部变异都被测试抓到；1 = 有变异存活（断言判别力不足）。
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = resolve(import.meta.dirname, "..");
const jsonOnly = process.argv.includes("--json");

/**
 * 被测文件：**测试夹具**（不是生产端）。
 *
 * 观察点错在测试侧，生产端 `core/requests.ts` 自始至终是对的 —— g-717 边界明确要求不改生产端，
 * 故变异对象就是夹具里那条独立真源 `LEASE_DIR_LITERAL`。
 */
const fixtures = join(repoRoot, "core", "tests", "_g667-archive-fixtures.ts");
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16);

const CORRECT = 'export const LEASE_DIR_LITERAL = ["requests", ".authorities"] as const;';

const MUTATIONS = [
  {
    id: "M1.lease-dir-missing-requests",
    why:
      "观察点少一层 `requests`（`join(root, \".authorities\")`）⇒ 快照读一个从不存在的目录，" +
      "前后两次都是 <absent>，archive ⑩ / intents ⑪ 的「必须真的存在租约」前置当场判红",
    needle: CORRECT,
    // 少一层：只剩 `.authorities` —— 与 g-714 修掉的真实缺陷形态逐字同形。
    replace: 'export const LEASE_DIR_LITERAL = [".authorities"] as const;',
  },
];

/** 观察点相关用例（夹具的读取侧全部经 `leaseDirOf`；写入侧同源，故一并跑）。 */
const SUITE = [
  join(repoRoot, "core", "tests", "g667-note-archive.test.ts"),
  join(repoRoot, "core", "tests", "g667-note-intents.test.ts"),
];

const results = [];
for (const m of MUTATIONS) {
  const original = readFileSync(fixtures, "utf8");
  const before = sha(fixtures);
  const hits = original.split(m.needle).length - 1;
  if (hits !== 1) {
    results.push({ id: m.id, applied: false, red: false, note: `命中 ${hits} 次（应为 1），对照无效` });
    console.error(`[mutation] ${m.id} 未生效 —— needle 命中 ${hits} 次`);
    continue;
  }
  const mutated = original.replace(m.needle, m.replace);
  writeFileSync(fixtures, mutated, "utf8");
  let red = false;
  let summary = "";
  try {
    const run = spawnSync(process.execPath, [join(repoRoot, "scripts", "run-tests.mjs"), ...SUITE], {
      cwd: repoRoot,
      encoding: "utf8",
      env: process.env,
    });
    const out = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    const failLine = out.split("\n").find((l) => l.includes("fail=")) ?? "";
    summary = failLine.trim().slice(0, 160);
    // 区分「断言判红」与「套件根本没跑完」：后者不算抓到变异（否则打崩套件会冒充判别力）。
    const crashed = /未产出完成事件|证据不足以判定|ERR_MODULE|SyntaxError/.test(out);
    red = run.status !== 0 && /fail=[1-9]/.test(out) && !crashed;
  } finally {
    writeFileSync(fixtures, original, "utf8");
    const after = sha(fixtures);
    if (after !== before) throw new Error(`还原失败：${m.id}（${before} != ${after}）`);
  }
  results.push({ id: m.id, why: m.why, applied: true, red, note: summary });
  if (!jsonOnly) console.log(`${red ? "RED  " : "GREEN"} ${m.id} :: ${summary}`);
}

// 还原后必须**复绿**：证明「红」确实来自变异而不是环境残留（这正是原 env 开关闭环的第三步）。
let restoredGreen = false;
if (results.every((r) => r.applied)) {
  const run = spawnSync(process.execPath, [join(repoRoot, "scripts", "run-tests.mjs"), ...SUITE], {
    cwd: repoRoot,
    encoding: "utf8",
    env: process.env,
  });
  restoredGreen = run.status === 0;
  if (!jsonOnly) console.log(`${restoredGreen ? "GREEN" : "RED  "} restore :: 还原后 exit=${run.status}`);
}

const survivors = results.filter((r) => !r.applied || !r.red);
const pass = survivors.length === 0 && restoredGreen;
console.log(
  "[evidence] " +
    JSON.stringify({
      script: "g667-lease-watch-mutation-check",
      mutations: results.length,
      killed: results.filter((r) => r.red).length,
      survivors: survivors.map((s) => s.id),
      restoredGreen,
      pass,
    }),
);
process.exit(pass ? 0 : 1);
