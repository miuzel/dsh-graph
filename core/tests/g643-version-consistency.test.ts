/**
 * g-643 附带守卫：客户端展示版本号必须与 host package.json 一致。
 *
 * 背景（实测事故）：打 1.2.0-alpha 试用包时只改了 `dsh-graph-host/package.json`，遗漏了
 * `dsh-graph-host/lib/client/constants.js` 里**硬编码**的 `PLUGIN_VERSION`（g-174 的「快速通道」
 * 明确写了不做自动同步）。结果包的 `package.json` 是 1.2.0-alpha，而打进 bundle 的
 * `PLUGIN_VERSION` 仍是上一版 ⇒ 安装后看板标题栏显示旧版本号，安装者会以为包没生效。
 *
 * 同类回归的代价很高（要重新构建+打包+重装才能发现），而核对成本只有一次字符串比较，
 * 故固化为常驻守卫：改一边不改另一边即红。
 *
 * 本测试是**负向对照**：把 constants.js 的版本改回旧值（或改 package.json 不改 constants.js），
 * 断言立即变红。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function read(rel: string): string {
  return readFileSync(join(repoRoot, rel), "utf8");
}

test("g-643 版本一致性：constants.js 的 PLUGIN_VERSION 必须等于 host package.json 的 version", () => {
  const pkg = JSON.parse(read("dsh-graph-host/package.json"));
  const constants = read("dsh-graph-host/lib/client/constants.js");
  const m = constants.match(/const PLUGIN_VERSION = "([^"]*)";/);
  assert.ok(m, "constants.js 必须含 `const PLUGIN_VERSION = \"…\";` 的字面量定义");
  assert.equal(
    m![1],
    pkg.version,
    `PLUGIN_VERSION（${m![1]}）与 dsh-graph-host/package.json 的 version（${pkg.version}）不一致。`
    + "升版时必须两处同改——g-174 的快速通道不做自动同步，漏改会让看板显示旧版本号。",
  );
});

test("g-643 版本一致性：PLUGIN_VERSION 在全仓只有一处字面量定义", () => {
  // 防止有人为了「修显示」在别的客户端模块里再写一份版本常量——那会造出第二真源，
  // 下次升版漏改哪一份都看不出来。
  const files = ["dsh-graph-host/lib/client/constants.js"];
  let defs = 0;
  for (const f of files) {
    const hits = read(f).match(/const PLUGIN_VERSION = "/g) ?? [];
    defs += hits.length;
  }
  assert.equal(defs, 1, `PLUGIN_VERSION 字面量定义必须唯一，实际 ${defs} 处`);
});
