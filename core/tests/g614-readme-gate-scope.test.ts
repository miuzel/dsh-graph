import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const readme = readFileSync(join(import.meta.dirname, "../../dsh-graph-host/README.md"), "utf8");

/**
 * g-614：README 宿主兼容性说明的**语义**守卫（g-763 起不再锁整句措辞）。
 *
 * 产品行为（用户据它判断旧宿主是否会走 peer 分支）：
 *   A. 明确列出已核实实现所覆盖的版本，并把「peer 分支不会执行」**限定**在这些已核实版本；
 *   B. 说明更早的 `0.2.0-rc.2` 实现只读 peer；
 *   C. 不得猜测门禁/分支切换的首次引入版本。
 *
 * 断言按「概念」判定（版本集合、peer 行为限定、旧实现只读 peer、无猜测引入版本），
 * 而不是逐字钉住整句散文：同义改写应保持通过，删除概念才会判红。
 */
const VERIFIED_OLD = ["0.2.1-rc.5", "0.2.2-alpha.3", "0.2.2-rc.1"];

const hasAll = (text: string, needles: readonly string[]) => needles.every((needle) => text.includes(needle));

/** 中文兼容行：已核实版本 + peer 行为限定 + 旧实现只读 peer。 */
function zhProblems(zh: string): string[] {
  const out: string[] = [];
  if (!hasAll(zh, VERIFIED_OLD)) out.push("zh-verified-versions");
  if (!(/已核实|已实测/.test(zh) && /peer/i.test(zh) && /(?:不会执行|不执行|不会命中|不会触发|不走|从不命中|不命中|never|not reached)/i.test(zh))) {
    out.push("zh-peer-scoped-to-verified");
  }
  if (!(/0\.2\.0-rc\.2/.test(zh) && /(?:及更早|更早|以前|之前)/.test(zh) && /(?:只读|仅读)\s*peer/i.test(zh))) {
    out.push("zh-legacy-read-only-peer");
  }
  return out;
}

/** 英文兼容行：与中文同口径。 */
function enProblems(en: string): string[] {
  const out: string[] = [];
  if (!hasAll(en, VERIFIED_OLD)) out.push("en-verified-versions");
  if (!(/verified/i.test(en) && /peer/i.test(en) && /(?:never reached|never used|never runs|not reached|not used|does not run|is never)/i.test(en))) {
    out.push("en-peer-scoped-to-verified");
  }
  if (!(/0\.2\.0-rc\.2/.test(en) && /(?:and earlier|earlier|older|and before)/i.test(en) && /read only peers?/i.test(en))) {
    out.push("en-legacy-read-only-peer");
  }
  return out;
}

function problems(text: string): string[] {
  const zh = text.split("\n").find((line) => line.startsWith("**宿主兼容范围**")) ?? "";
  const en = text.split("\n").find((line) => line.startsWith("**Host compatibility range**")) ?? "";
  const out = [...zhProblems(zh).map((p) => `zh:${p}`), ...enProblems(en).map((p) => `en:${p}`)];
  // C. 不得猜测切换的首次引入版本（两个语言面一起检查）。
  if (/(?:自|从)\s*`?0\.2\.1-rc\.5`?\s*(?:起|开始)|since\s*`?0\.2\.1-rc\.5`?/i.test(text)) {
    out.push("no-guessed-introduction");
  }
  return out;
}

test("g-614 bilingual gate description scopes both behaviors to verified versions", () => {
  assert.deepEqual(problems(readme), []);

  // 语义等价改写必须保持通过（不再要求逐字散文）。
  const reworded = readme
    .replace("在上述已核实的新实现中 peer 分支不会执行", "在这些已核实的较新版本里，peer 分支从不命中")
    .replace(
      "in those verified newer implementations the peer branch is never reached",
      "in those verified newer builds the peer branch is never used",
    );
  assert.notEqual(reworded, readme, "等价改写必须真的改到兼容说明");
  assert.deepEqual(problems(reworded), []);

  // 删除任一产品概念必须判红并点名对应概念。
  assert.ok(problems(readme.replace("在上述已核实的新实现中 peer 分支不会执行", "")).includes("zh:zh-peer-scoped-to-verified"));
  assert.ok(
    problems(readme.replace("in those verified newer implementations the peer branch is never reached", "peer behavior varies"))
      .includes("en:en-peer-scoped-to-verified"),
  );
  assert.ok(problems(readme.replace("`0.2.0-rc.2` and earlier read only peers", "older versions ignore peers"))
    .includes("en:en-legacy-read-only-peer"));
  assert.ok(problems(readme.replace("0.2.1-rc.5", "0.2.1")).includes("zh:zh-verified-versions"));
  assert.ok(problems(readme + "\n自 `0.2.1-rc.5` 起 peer 分支行为固定").includes("no-guessed-introduction"));
});
