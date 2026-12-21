/**
 * g-693 att-006 P0① 守卫：`statePrep` **只能**出现在测试里，绝不能从生产入口传进 `resolveAccept`。
 *
 * ## 它守的是什么
 *
 * `resolveAccept` 的 `statePrep: true` 让调用方声明「本次是状态准备，不是交付裁决」，
 * 从而跳过「实际交付时必须过交付档」的重验。这是给**既有夹具**留的诚实出口
 *（它们把 accept 当状态清理工具用，attempt 从无交付事实），不是给生产的。
 *
 * 实验结果（负责人 2026-12-17 实测并裁决）：只要生产入口漏传一次，就又是一条绕过口 ——
 * 这正是本轮反复在修的形态「堵一个入口、漏另一个入口」。因此除了 `ops.ts` 里的
 * **运行时强门**（`NODE_TEST_CONTEXT` 未设置时直接抛错），再加这一道**静态**守卫：
 *
 *  - 生产入口源码（HTTP 路由 / 插件工具入口 / CLI / MCP）里出现 `statePrep` 即判红；
 *  - 判据是**源码文本**，不依赖 lint（本仓没有 lint 配置，见 AGENTS.md）。
 *
 * 与 `g347-asset-guard` / `g400-marker-guard` 同属「源码文本守卫」家族：
 * 一旦有人把出口带进生产路径，这里是第一道亮红灯的地方。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

import { cleanTestEnv } from "./fixtures/nested-runner.ts";
import { resolveAccept } from "../ops.ts";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * 生产入口清单（相对仓库根）。任何一条里出现 `statePrep` ⇒ 该入口有能力跳过交付档。
 *
 * 不写 glob：入口是**固定且少数**的，显式列举才能让「新增入口忘了登记」这件事
 * 由评审看见（而不是被 glob 静默吸进来或漏掉）。
 */
const PRODUCTION_ENTRY_FILES = [
  "core/service/web-routes.ts", // HTTP /accept 与 /resolve-accept
  "core/service/write-commands.ts", // 写模式工具（graph_transition 等）
  "dsh-graph-host/index.js", // 插件工具入口（graph_resolve_accept 等）
  "core/service/mcp.ts",
  "core/service/stdio-mcp.ts",
  "core/service/serve.ts",
];

/** 只读源码；文件不存在就跳过（不同发布形态下的入口集合可能略有差异）。 */
function readIfExists(rel: string): string | null {
  const abs = join(REPO, rel);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
}

test("g-693 att-006 守卫：生产入口不得传 statePrep（否则又多一条绕过交付档的口子）", () => {
  const offenders: string[] = [];
  let checked = 0;
  for (const rel of PRODUCTION_ENTRY_FILES) {
    const src = readIfExists(rel);
    if (src === null) continue;
    checked += 1;
    if (src.includes("statePrep")) offenders.push(rel);
  }
  assert.ok(checked > 0, "至少要检查到一个生产入口（否则本守卫是空转）");
  assert.deepEqual(
    offenders,
    [],
    `以下生产入口出现了 statePrep —— 它们会据此跳过交付档重验，`
    + `而那正是本轮要堵的绕过口：${offenders.join(", ")}`,
  );
});

test("g-693 att-006 守卫：插件工具入口确实存在，且它的 accept 调用不传 statePrep", () => {
  // 细则：负责人特别点名的 `graph_resolve_accept` 入口必须被真的读到（防止上面的清单
  // 因改名/搬迁而静默失效 —— 那会让守卫「看起来绿、实际没守」）。
  const host = readIfExists("dsh-graph-host/index.js");
  assert.ok(host !== null, "dsh-graph-host/index.js 必须存在（插件工具入口真源）");
  assert.ok(
    host!.includes("resolveAccept"),
    "插件入口必须调用 resolveAccept（否则本守卫的检查对象不存在）",
  );
  assert.ok(!host!.includes("statePrep"), "插件入口不得出现 statePrep");
});

test("g-693 att-006 守卫：statePrep 的运行时强门在测试进程内成立（NODE_TEST_CONTEXT）", () => {
  // 反向自证：本测试文件能跑，说明 `NODE_TEST_CONTEXT` 在测试进程里确实被设置 ——
  // 这正是 `resolveAccept` 里那道「仅测试进程允许 statePrep」强门的判据。
  assert.ok(
    process.env.NODE_TEST_CONTEXT,
    "测试进程必须带 NODE_TEST_CONTEXT（否则 statePrep 强门在生产语义下永远拒绝，夹具会全红）",
  );
});

test("g-693 att-006 守卫：statePrep 的运行时强门 —— 非测试进程内传它会直接抛错", () => {
  // 强门必须**真的生效**，不能只写在注释里：在**去掉了测试上下文的子进程**里跑一次
  // 带 `statePrep: true` 的 resolveAccept，断言它立刻被拒（而不是静默跳过交付档）。
  //
  // 为什么用子进程而不是在本进程里临时改 `process.env`：
  //  - `g-407 判据 2` 禁止套件自行摘除 `NODE_TEST_CONTEXT`（唯一实现是
  //    `core/tests/fixtures/nested-runner.ts` 的 `cleanTestEnv`），本用例遵守该契约；
  //  - 子进程本来就是「非测试上下文」的**真实形态**，比在本进程里伪造更接近生产。
  const helper = join(REPO, "core", "tests", "fixtures", "nested-runner.ts");
  assert.ok(existsSync(helper), "共用 helper 必须存在（cleanTestEnv 唯一实现）");
  // 写成临时 .mjs 而不是 `-e`：Node 26 会用 TS 预解析 `-e` 的源码，
  // 字符串里的中文/转义容易触发 ERR_INVALID_TYPESCRIPT_SYNTAX（实测）。
  const probeDir = mkdtempSync(join(tmpdir(), "g693-stateprep-"));
  const probe = join(probeDir, "probe.mjs");
  writeFileSync(probe, [
    `const { resolveAccept } = await import(${JSON.stringify(join(REPO, "core", "ops.ts"))});`,
    "try {",
    '  resolveAccept("/nonexistent-root", "g-000", { actor: "t", verdict: "accept", statePrep: true });',
    '  console.log("NO_ERROR");',
    "} catch (e) {",
    "  const msg = String(e && e.message);",
    '  console.log(msg.includes("statePrep") && msg.includes("NODE_TEST_CONTEXT") ? "GATED" : "OTHER:" + msg);',
    "}",
  ].join("\n"));
  try {
    const r = spawnSync(process.execPath, [probe], {
      // cleanTestEnv 是唯一实现：它摘掉 NODE_TEST_CONTEXT / NODE_TEST_WORKER_ID。
      env: cleanTestEnv(),
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `子进程应正常退出，实际 status=${r.status}: ${r.stderr}`);
    assert.match(
      String(r.stdout),
      /GATED/,
      `生产进程（无 NODE_TEST_CONTEXT）传 statePrep ⇒ 必须抛错并给出专属文案，实际输出：${r.stdout}`,
    );
  } finally {
    rmSync(probeDir, { recursive: true, force: true });
  }
});

test("g-693 att-006 守卫：statePrep 只接受严格 true（拒绝真值模糊语义）", () => {
  assert.throws(
    () => resolveAccept("/nonexistent-root", "g-000", {
      actor: "t", verdict: "accept", // @ts-expect-error 故意传非法值
      statePrep: "true",
    }),
    (e: unknown) => /statePrep 只接受严格的 true/.test(String((e as Error)?.message ?? "")),
    "字符串 \"true\" 不得被当成开关",
  );
});
