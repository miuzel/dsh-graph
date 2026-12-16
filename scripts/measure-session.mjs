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
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

/** 证据路径的闭集。只读证据复用**不得**跨这两者。 */
export const EVIDENCE_PATHS = ["normal", "polluted"];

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
    return [path, digestOf(args), binding?.commit ?? "none", binding?.buildDigest ?? "none"].join("|");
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

    const out = join(mkdtempSync(join(tmpdir(), "g715-measure-")), "measure.json");
    const argv = [script, ...args, "--json", "--out", out];
    const started = Date.now();
    const res = spawn(process.execPath, argv, { cwd, encoding: "utf8", env, timeout: timeoutMs });
    const elapsedMs = Date.now() - started;
    const payload = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null;
    const entry = { status: res.status, payload, stderr: (res.stderr ?? "").slice(-1500) };
    buckets.set(key, entry);
    launches.push({ path, args, status: res.status, elapsedMs, commit: payload?.binding?.commit ?? null });
    return { ...entry, reused: false, path };
  }

  return {
    run,
    /** 本会话真实的进程启动记录（用来证明「同一路径只生成一次」）。 */
    launches: () => launches.slice(),
    /** 已建立的桶（path 维度），供测试断言正常/污染各自独立。 */
    bucketPaths: () => [...new Set([...buckets.keys()].map((k) => k.split("|")[0]))],
  };
}
