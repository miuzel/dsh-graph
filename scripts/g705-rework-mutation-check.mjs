#!/usr/bin/env node
/**
 * g-705 / v1.4.0-D：**测试有效性变异**脚本（一次性按需；由 `core/tests/mutations/g705-rework-zones.mut.ts` 调用）。
 *
 * 目的只有一个：证明 `core/tests/execution-rework-zones-g705.test.ts` 的断言**有判别力** ——
 * 定点把真实产品代码改坏后，同一套断言必须变红。
 *
 * 分类（g-644 口径）：属**测试有效性变异**，不进任何日常层与发布门禁。
 *
 * ## 变异方式
 *
 * 逐条对 `dist/core/ops.js` / `dist/index.js`（**已构建产物**）做整串替换 → 跑真实套件 →
 * 断言退出码非 0 且输出里点名预期用例 → **无条件还原**并核对 sha256 与替换前一致。
 *
 * ⚠️ 只动 `dist/`（生成物，构建可重建），且每次都从**内存快照**还原 —— 不改 `core/*.ts`
 * 与 `dsh-graph-host/` 源码，不改任何源文件字节。
 *
 * ## 用法
 *
 *   node scripts/g705-rework-mutation-check.mjs          # 人类可读
 *   node scripts/g705-rework-mutation-check.mjs --json   # 机器可读（[evidence] 单行）
 *
 * 退出码：0 = 全部变异被抓到；1 = 有存活变异或还原核对失败；2 = 前置/用法错误。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dirname, "..");
const TEST_FILE = "core/tests/execution-rework-zones-g705.test.ts";

const sha = (text) => createHash("sha256").update(text).digest("hex");

/**
 * 变异清单：每条都对应一个**真实缺陷形态**（不是随手删字符）。
 *
 * `file` + `from` → `to`：在构建产物里做整串替换（要求**恰好命中一次**，否则判为前置错误，
 * 避免「变异没打上却报绿」）。`expect` 是被期望变红的用例名片段。
 */
const MUTATIONS = [
  {
    id: "drop-zones-from-render",
    why: "返工分区根本没渲染进产物（历史又整体塞回来）",
    file: "dist/index.js",
    from: "return [tiers.tier1, positioning, current.join(\"\\n\"), formatReworkZones(reworkActive ? reworkZones : null),",
    to: "return [tiers.tier1, positioning, current.join(\"\\n\"), formatReworkZones(null),",
    expect: "判据1：返工派发的四类分区各自可定位",
  },
  {
    id: "rework-always-on",
    why: "首次派发也出现返工分区（结构膨胀）",
    file: "dist/index.js",
    from: "const reworkActive = conds.includes(\"rework\") && Boolean(handoffFields);",
    to: "const reworkActive = true;",
    expect: "判据5：首次派发不出现任何返工专属分区",
  },
  {
    id: "reference-keeps-handoff",
    why: "历史段把已由分区承载的失败/禁止项又重复一份（同一句话进两个分区）",
    file: "dist/index.js",
    // att-002：渲染路径改走 `historyOut`（含空壳行判定与出处参数），变异点随之对齐到当前代码。
    from: "      .map((block) => stripZoneCarriedLines(block, [reworkZones.retain, reworkZones.failed, reworkZones.forbidden, reworkZones.verification], reworkShell, \"zh\", reworkZones.sourceAttempts))",
    to: "      .map((block) => block)",
    expect: "判据3：历史 handoff 段里已被分区承载的行被摘掉",
  },  {
    id: "retain-uses-wrong-field",
    why: "「已确定的事实」错用了失败栏（四类混层）",
    file: "dist/index.js",
    from: "const retained = reworkRetainedItems(handoffFields?.baseline);",
    to: "const retained = reworkRetainedItems(handoffFields?.failures);",
    expect: "判据1：四类分区的内容各归其位",
  },
  {
    id: "drop-retain-zone",
    why: "「已经确定的事实」整区消失（四类只剩三类）",
    file: "dist/index.js",
    from: "  const parts = [zones.retain, zones.failed, zones.forbidden, zones.verification].map((z) => promptText(z)).filter(Boolean);",
    to: "  const parts = [zones.failed, zones.forbidden, zones.verification].map((z) => promptText(z)).filter(Boolean);",
    expect: "判据1：返工派发的四类分区各自可定位",
  },
  {
    id: "text-only-handoff-enters-rework",
    why: "只有 handoff 文本时也切四类分区（产物出现空保留区、原始历史段被藏起来）",
    file: "dist/index.js",
    from: "const reworkActive = conds.includes(\"rework\") && Boolean(handoffFields);",
    to: "const reworkActive = conds.includes(\"rework\");",
    expect: "判据5：只有 handoff 文本、没有结构化字段时不进入返工形态",
  },
  {
    id: "reference-into-tier3",
    why: "参考区落到纪律段之后（侵入第三层 ⇒ 第三层字节随卡片/档位变化）",
    file: "dist/index.js",
    from: "override, reworkReference ? reworkReference.text : \"\", ...historyWithCards, structuredStateInstruction, discipline,",
    to: "override, ...historyWithCards, structuredStateInstruction, discipline, reworkReference ? reworkReference.text : \"\",",
    expect: "判据7：返工分区不侵入第三层",
  },
  {
    id: "no-dedup",
    why: "历史段去重静默失效（已承载的行全部留在历史段里）",
    file: "dist/index.js",
    // att-002 的注释称「同时关掉两道防线」，**与实际不符**：本条只把 `shell.has(t)` 的返回值取反
    // （空壳行判定失效），`splitReworkReference` 的按行去重仍然生效。att-003 起如实描述：
    // 这是一个**真实的单点缺陷形态**（空壳行不再被摘掉），不是「两道防线同时失效」。
    // `expect` 同理改为**真正会变红的**用例（att-002 写的用例在实测中是绿的 —— 见
    // `failingTestNames` 注释里的复核结论）。
    from: "    if (shell.has(t)) return false;",
    to: "    if (shell.has(t)) return true;",
    expect: "阻断2：返工产物历史段不出现空字段标签，正文无重复",
  },
];

function runSuite() {
  const r = spawnSync(process.execPath, ["scripts/run-tests.mjs", TEST_FILE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 300_000,
    env: { ...process.env },
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const restoreAll = (snapshots) => {
  for (const [file, saved] of Object.entries(snapshots)) {
    writeFileSync(join(REPO_ROOT, file), saved.text, "utf8");
    if (sha(readFileSync(join(REPO_ROOT, file), "utf8")) !== saved.sha) {
      throw new Error(`还原核对失败：${file}`);
    }
  }
};

/**
 * 从测试 runner 输出里提取**失败用例名**（`✖ <name>`）。
 *
 * ⚠️ g-705 att-003 阻断 4：原实现用 `res.out.includes(m.expect)` 判定「点名了预期用例」，
 * 但**通过的用例名**也整行出现在输出里（`✔ <name>`），于是只要被期望的那个用例在本次运行中
 * 存在（无论绿红），`named` 就恒为 true ⇒ 判定退化为「只要有任意用例红就记 killed」。
 * 复核实测：`no-dedup` 声明要抓的用例实际是绿的，真正红的是别的用例，仍被判为「抓到」。
 *
 * 修法：**只从失败行取名字**。node:test 的失败摘要形如
 *   `failing tests:` 之后的 `✖ <name> (1.2ms)`，以及运行过程中的 `✖ <name> (…)`。
 * 这里同时兼容 TAP 形态 `not ok 3 - <name>`。返回失败名列表；空列表 ⇒ 该变异不可能被判 killed。
 */
function failingTestNames(out) {
  const names = [];
  for (const line of String(out).split("\n")) {
    const t = line.trim();
    let m = /^✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?$/.exec(t);
    if (m) { names.push(m[1].trim()); continue; }
    m = /^not ok\s+\d+\s+-\s+(.+)$/.exec(t);
    if (m) names.push(m[1].trim());
  }
  return [...new Set(names)];
}

const main = () => {
  const json = process.argv.includes("--json");
  // 前置：套件文件与 dist 必须都在（否则本脚本无意义，不得静默跳过）。
  for (const f of [TEST_FILE, "dist/index.js", "dist/core/ops.js"]) {
    try { readFileSync(join(REPO_ROOT, f)); } catch {
      console.error(`前置缺失：${f} —— 先 bash scripts/build.sh`);
      process.exit(2);
    }
  }

  const snapshots = {};
  for (const m of MUTATIONS) {
    if (!snapshots[m.file]) {
      const text = readFileSync(join(REPO_ROOT, m.file), "utf8");
      snapshots[m.file] = { text, sha: sha(text) };
    }
  }

  // 基线：未变异时必须全绿（否则「变红」没有意义）。
  const base = runSuite();
  if (base.status !== 0) {
    console.error(`基线未全绿（exit=${base.status}）：变异对照缺乏前提\n${base.out.slice(-2000)}`);
    process.exit(2);
  }

  const results = [];
  try {
    for (const m of MUTATIONS) {
      const original = snapshots[m.file].text;
      const hits = original.split(m.from).length - 1;
      if (hits !== 1) {
        results.push({ id: m.id, why: m.why, killed: false, note: `锚点命中 ${hits} 次（要求恰好 1 次）` });
        continue;
      }
      const mutated = original.replace(m.from, m.to);
      writeFileSync(join(REPO_ROOT, m.file), mutated, "utf8");
      const res = runSuite();
      writeFileSync(join(REPO_ROOT, m.file), original, "utf8");
      // 只认**失败用例名**（见 `failingTestNames` 的注释：扫通过行会让 named 恒真）。
      const failedNames = failingTestNames(res.out);
      const named = failedNames.some((name) => name.includes(m.expect));
      results.push({
        id: m.id,
        why: m.why,
        killed: res.status !== 0 && named,
        failed: failedNames,
        note: res.status === 0
          ? "套件仍全绿（存活变异）"
          : named
            ? "变红且点名预期用例"
            : `变红但未点名预期用例（红的是：${failedNames.join(" / ") || "（未解析到用例名）"}）`,
      });
    }
  } finally {
    restoreAll(snapshots);
  }

  const survivors = results.filter((r) => !r.killed).map((r) => r.id);
  const evidence = {
    pass: survivors.length === 0,
    mutations: MUTATIONS.length,
    killed: results.length - survivors.length,
    survivors,
  };
  if (json) {
    console.log(`[evidence] ${JSON.stringify(evidence)}`);
  } else {
    for (const r of results) console.log(`${r.killed ? "✔ 抓到" : "✖ 存活"} ${r.id} —— ${r.why}（${r.note}）`);
    console.log(`\n${evidence.killed}/${evidence.mutations} 变异被抓到；存活：${survivors.join(", ") || "（无）"}`);
    console.log(`[evidence] ${JSON.stringify(evidence)}`);
  }
  process.exit(survivors.length === 0 ? 0 : 1);
};

main();
