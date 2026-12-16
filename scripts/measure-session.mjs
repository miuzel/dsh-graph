#!/usr/bin/env node
/**
 * g-715 / §5：**一次生成**的测量会话 —— 同一候选、同一构建、同一测量参数，只起一次测量进程。
 *
 * ## 修前为什么慢且易漂
 *
 * `execution-guards-g707.test.ts` 一共起 **3 次**测量进程（参数与目的各不相同）：
 *   · `925-950`   自证路径：`--profiles --no-variant`
 *   · `1290-1306` 正常路径端到端：无额外参数
 *   · `1290-1306` 污染路径端到端：`--plant-normal-path`
 *
 * 三次**不可直接合并**：正常/污染是两条**不同的证据路径**（判据 8：只读证据复用不跨正常/污染路径），
 * 把污染产物当正常产物用或反过来，等于用旧绿结果覆盖新候选。但同一路径内**同参数**没有必要重复起进程。
 *
 * ## 现在的口径
 *
 * 会话按 **(路径, 参数, 候选绑定)** 分桶，桶内的求值结果**缓存复用**；桶与桶之间不共享任何产物。
 *   · `path` = `"normal"` | `"polluted"` —— 显式签名，**不跨路径复用**（这是本模块的核心不变式）；
 *   · 键里包含 commit / prompts 摘要 / 参数摘要：候选或资产一变，旧桶作废（不拿旧绿覆盖新候选）。
 *
 * ## 为什么这不等于「性能改善」
 *
 * 减少的是**进程启动次数**，不是提示词字节数。本模块**不**声称任何 prompt 变短；
 * 字节口径与展示表仍全部来自那一次结构化结果（见 `report-prompt-cost.mjs`）。
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

/** 证据路径的闭集。只读证据复用**不得**跨这两者。 */
export const EVIDENCE_PATHS = ["normal", "polluted"];

/**
 * **输出开关**（g-715 att-003，判据 12）：只决定「结果落到哪 / 怎么呈现」，不改变被测口径。
 *
 * ⚠️ 修前 `--dump-dir` 会被当成「另一套测量参数」分到另一个桶，于是同一个口径要再起一次
 * 完整测量 —— 测试甚至断言 `reused === false`，**在保护错误行为**。`--json` / `--out` 同理
 * （会话自己本来就会追加这两个，但调用方若显式传了也不该另起一桶）。
 *
 * 现在的口径：分桶前先**归一化**掉输出开关，同一测量参数只有一个桶。
 * 需要 dump 的调用方第一次测量时就把 `--dump-dir` 带上（或从已生成的产物里取文本）。
 *
 * ⚠️ **单一来源**（g-715 att-004 非阻塞注记 ④）：本常量是 `OUTPUT_ONLY_FLAGS` 的**唯一定义**。
 * `scripts/measure-execution-prompt.mjs` 直接 `import` 它来做 `sourceBinding.params.argv` 规格化，
 * 不再各写一份 —— 两份定义会漂移（加一个开关只改一边 ⇒ 分桶与参数绑定口径不一致）。
 *
 * `--timing`（att-004 阻断 2）：只决定「耗时打到 stderr」，同样不改变被测口径 ⇒ 同属输出开关。
 */
export const OUTPUT_ONLY_FLAGS = new Set(["--json", "--out", "--dump-dir", "--timing"]);

/** 布尔输出开关（**不带值**）：其余输出开关都吃一个值，归一化时连值一起去掉。 */
export const OUTPUT_ONLY_BOOLEAN_FLAGS = new Set(["--json", "--timing"]);

/** 归一化参数：剔除输出开关（带值的连值一起去掉）。导出供测试单独立证。 */
export function normalizeArgsForBucket(args = []) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (OUTPUT_ONLY_FLAGS.has(a)) {
      // `--json` / `--timing` 是布尔开关；`--out` / `--dump-dir` 各带一个值。
      if (!OUTPUT_ONLY_BOOLEAN_FLAGS.has(a)) i += 1;
      continue;
    }
    out.push(a);
  }
  return out;
}

/**
 * @param {{script: string, cwd: string, env?: any, timeoutMs?: number, spawn?: Function}} opts
 *        `spawn` 仅用于测试注入（默认 `spawnSync`）；生产调用方不要传。
 */
export function createMeasurementSession({ script, cwd, env = process.env, timeoutMs = 900_000, spawn = spawnSync }) {
  /** key → { status, payload, stderr, reused } */
  const buckets = new Map();
  /** 每次真实起进程都记账，供测试断言「同一路径只起一次」。 */
  const launches = [];

  const digestOf = (args) => createHash("sha256").update(args.join("\0")).digest("hex").slice(0, 16);

  function bucketKey({ path, args, binding }) {
    if (!EVIDENCE_PATHS.includes(path)) {
      throw new Error(`未知证据路径 ${JSON.stringify(path)}（允许：${EVIDENCE_PATHS.join("/")}）——不得让未签名的路径进缓存`);
    }
    // 输出开关不进桶键（判据 12）：`--dump-dir` / `--json` / `--out` 不改变被测口径。
    return [path, digestOf(normalizeArgsForBucket(args)), binding?.commit ?? "none", binding?.buildDigest ?? "none"].join("|");
  }

  /**
   * 取一次测量结果（同路径同参同候选 ⇒ 复用）。
   *
   * @param {{path: "normal"|"polluted", args?: string[], binding?: {commit?: string|null, buildDigest?: string}, subsumes?: string[][]}} req
   *        `subsumes`：声明「本次请求的产物**覆盖**这些更窄的参数组合」。只有调用方**已实测**超集
   *        产物不弱于子集时才可以声明；会话据此复用超集的桶，而不是再起一次进程。
   *        未声明的请求一律按自身参数严格匹配——不猜测两个参数组合是否等价。
   * @returns {{status: number|null, payload: any, stderr: string, reused: boolean, path: string}}
   */
  function run({ path, args = [], binding = {}, subsumes = [] }) {
    const key = bucketKey({ path, args, binding });
    const hit = buckets.get(key);
    if (hit) return { ...hit, reused: true, path };

    // 精确命中不到时，看**同一路径**下有没有被声明为覆盖本次参数的超集桶。
    for (const [k, v] of buckets) {
      const [bucketPath] = k.split("|");
      if (bucketPath !== path) continue;
      const covered = subsumes.some((combo) => k === bucketKey({ path, args: combo, binding }));
      if (covered) return { ...v, reused: true, path };
    }

    const workDir = mkdtempSync(join(tmpdir(), "g715-measure-"));
    const out = join(workDir, "measure.json");
    // g-715 att-003 判据 12：`--dump-dir` 由调用方给时**随这一次测量**一起生效（首次就落盘），
    // 不再为了拿 dump 再起一次完整测量。落盘位置记进 `launches`，供 `dumpText()` 复用。
    const dumpDir = (() => {
      const i = args.indexOf("--dump-dir");
      return i >= 0 ? resolve(args[i + 1]) : null;
    })();
    // `--timing`（att-004 阻断 2）：耗时由**测量脚本**打到 stderr，不进 `--json` 主体 ——
    // 结构化结果因此连跑两次仍逐字节相等，耗时仍然是实测的（不是本进程另掐的表）。
    const argv = [script, ...args, "--json", "--timing", "--out", out];
    const started = Date.now();
    const res = spawn(process.execPath, argv, { cwd, encoding: "utf8", env, timeout: timeoutMs });
    // 优先用脚本自报的墙钟；它没吐（旧版脚本 / 异常退出）才退回本进程掐表。
    const reported = /"elapsedMs":(\d+)/.exec(res.stderr ?? "");
    const elapsedMs = reported ? Number(reported[1]) : Date.now() - started;
    const payload = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
    const entry = { status: res.status, payload, stderr: (res.stderr ?? "").slice(-1500), dumpDir };
    buckets.set(key, entry);
    launches.push({ path, args, status: res.status, elapsedMs, commit: payload?.binding?.commit ?? null, dumpDir });
    return { ...entry, reused: false, path };
  }

  return {
    run,
    /** 本会话真实的进程启动记录（用来证明「同一路径只生成一次」）。 */
    launches: () => launches.slice(),
    /** 已建立的桶（path 维度），供测试断言正常/污染各自独立。 */
    bucketPaths: () => [...new Set([...buckets.keys()].map((k) => k.split("|")[0]))],
    /**
     * 取某样本的渲染原文（g-715 att-003 判据 12）—— **只看已落盘的产物，绝不再起进程**。
     *
     * 从 `launches` 登记的真实 dump 目录里找 `<I>_*`。找不到就抛错并说明「该桶未带 --dump-dir」，
     * 而不是悄悄再起一次测量（那正是判据 12 要禁止的行为）。
     */
    dumpText(path, args, sampleKey) {
      // 路径签名必须合法（未签名路径一律拒绝，和 `run()` 同一条不变式）。
      if (!EVIDENCE_PATHS.includes(path)) {
        throw new Error(`未知证据路径 ${JSON.stringify(path)}（允许：${EVIDENCE_PATHS.join("/")}）`);
      }
      const launch = launches.find((l) => l.path === path && l.dumpDir && normalizeArgsForBucket(l.args).join("\0") === normalizeArgsForBucket(args).join("\0"));
      if (!launch) {
        throw new Error(`该测量桶未带 --dump-dir（path=${path}, args=${JSON.stringify(normalizeArgsForBucket(args))}）：` +
          "调用方应在第一次测量时就带上 dump 目录，或从已生成产物取文本；不得为拿 dump 再起一次测量");
      }
      const dir = launch.dumpDir;
      const file = existsSync(dir) ? readdirSync(dir).find((f) => f.startsWith(`${sampleKey}_`)) : null;
      if (!file) throw new Error(`dump 目录 ${dir} 里没有 ${sampleKey}_* 产物（实测 ${JSON.stringify(existsSync(dir) ? readdirSync(dir) : "目录不存在")}）`);
      return readFileSync(join(dir, file), "utf8");
    },
  };
}
