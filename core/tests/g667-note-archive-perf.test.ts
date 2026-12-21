/**
 * g-713（拆自 `g667-note-archive.test.ts` ③）**归档的性能证据**：纯计时部分，只打 `perf` 标签。
 *
 * 为什么单独一个文件（治理文档 §3 P0-A）：原 `g667-note-archive.test.ts` 同时内嵌
 *  「旧权威纸条不得被误删」等**安全语义**与「真实耗时比值 / 缓存阈值」**计时断言**。
 * 安全语义必须留在日常层（安全/鉴权家族），计时断言必须留在 `perf` 并按需单跑。
 * 按文件升层会把计时断言带进日常层；原地不动又让日常安全覆盖不完整 ⇒ 只能**拆文件**。
 *
 * 本文件**逐字承接**原 ③ 用例与它的两个计时辅助函数（断言、阈值、日志格式一字未改），
 * 其夹具（`trackAuthority` / `makeRoot` / `seedCompleted`）从日常层的
 * `_g667-archive-fixtures.ts` 导入（单一实现，不复制第二份，也不导入测试文件本身）。
 *
 * 计时是性能敏感断言：本文件在 manifest 里打 `perf` 标签并按需运行，**不进任何日常层**。
 */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { adoptChannelAuthority, archiveBoardNotes, closeBoardNotes, readBoardNotes } from "../board-notes.ts";
import { RequestAuthority } from "../requests.ts";
import { createGoal, writeSupervisorSession } from "../ops.ts";
import { createG667ArchiveFixtures } from "./_g667-archive-fixtures.ts";

// 与日常层文件同一套夹具，但用自己的**独立根命名空间**（`tmp/g667-archive-perf/`）：
// 两文件同进程并行时互不删场；断言与阈值一字未改（逐字承接原 ③ 用例）。
const fx = createG667ArchiveFixtures("perf");
const ROOT_TAG = fx.rootTag;
const { makeRoot, seedCompleted, trackAuthority } = fx;

test.after(() => {
  fx.close();
});

/** 强制全量重算，返回耗时（ms）—— 这就是「不归档时每次刷新真实要付的验签成本」。 */
function measureFreshList(root: string): number {
  const t0 = performance.now();
  const out = readBoardNotes(root, { fresh: true });
  const ms = performance.now() - t0;
  assert.equal(out.unavailable, null, "投影不得不可用");
  return ms;
}

function measureCachedList(root: string): number {
  const t0 = performance.now();
  readBoardNotes(root);
  return performance.now() - t0;
}

test("g667-archive ③ 量化性能：200+ 已完成纸条，归档后列表续读耗时必须实际下降", () => {
  const N = 220;
  const root = makeRoot("perf");
  const goal = createGoal(root, { title: "归档性能", version: "v1", actor: ROOT_TAG });
  const ids = seedCompleted(root, N, goal);
  assert.equal(ids.length, N);

  // 全量（每次真验签）耗时：这是「不归档」时面板刷新的真实成本。
  const fullBefore = [measureFreshList(root), measureFreshList(root)];
  const doneBefore = readdirSync(join(root, "requests", "done")).length;
  assert.equal(doneBefore, N, "前置：done/ 里应有 N 条");

  // 归档全部已完成
  const out = archiveBoardNotes(root, ids, "human:web");
  assert.equal(out.archived.length, N, `应全部归档：skipped=${JSON.stringify(out.skipped.slice(0, 3))}`);
  const doneAfter = readdirSync(join(root, "requests", "done")).length;
  assert.equal(doneAfter, 0, "归档后 done/ 必须清空");
  const archiveCount = readdirSync(join(root, "requests", "archive")).length;
  assert.equal(archiveCount, 1, "全部归档到同一个年月桶");

  const fullAfter = [measureFreshList(root), measureFreshList(root)];
  const cached = measureCachedList(root);

  // 必须证明**跑的是有权威的真实路径**（返工要求：不得用 foldOnly 或缓存冒充归档收益）。
  // 有权威 ⇒ `readBoardNotes` 走 `inspectVerifiedRequests`，diagnostics 是非空对象；
  // foldOnly 的 diagnostics 恒为 `{}`。这里直接断言它非空，避免「哪条路径变快了都不知道」。
  const probe = readBoardNotes(root, { fresh: true });
  assert.deepEqual(probe.unavailable, null);
  assert.ok(probe.diagnostics && Object.keys(probe.diagnostics).length > 0,
    `性能测量必须在**有权威**的路径上（diagnostics 非空）；当前 diagnostics=${JSON.stringify(probe.diagnostics)}`);

  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const before = avg(fullBefore);
  const after = avg(fullAfter);
  // 证据行（机读）：主管可直接引用。
  console.log(`[g667-perf] n=${N} done_before=${doneBefore} done_after=${doneAfter} path=authority ` +
    `full_list_before_ms=${before.toFixed(2)} full_list_after_ms=${after.toFixed(2)} cached_ms=${cached.toFixed(3)}`);

  assert.ok(before > 0 && after > 0);
  // 「真的更快」：归档后 done/ 不再参与验签扫描 ⇒ 全量列表耗时必须**实际下降**。
  // 阈值取 1.5×（实测 authority 路径约 1.8–1.9×：220 条时 ~6.5ms → ~3.5ms）。
  // 不复用旧文档里的「22.49ms → 5.88ms」——那是另一套测量口径，本轮已按 authority 路径重测。
  // 同时给绝对增量下限（≥1ms），避免小基数下比例抖动导致的偶发红。
  assert.ok(after * 1.5 < before || before - after >= 1.0,
    `归档后全量列表必须实际更快：before=${before.toFixed(2)}ms after=${after.toFixed(2)}ms`);
  // 缓存命中路径必须明显低于全量（说明重复轮询不吃验签成本）。
  assert.ok(cached < before / 2, `缓存命中应远低于全量：cached=${cached.toFixed(3)}ms before=${before.toFixed(2)}ms`);
  // 缓存不得冒充新状态：新增一张未完成纸条后，列表必须立刻反映出来。
  const auth = trackAuthority(root, new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  adoptChannelAuthority(root, auth);
  auth.createRequest({ source: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" }, target: { goal, action: "note", payload: {} }, reason: "缓存新鲜度" }, auth.rootFingerprint);
  const bump = readBoardNotes(root);
  assert.equal(bump.counts.todo, 1, "新增纸条必须立刻出现在列表里（缓存不得吞掉变化）");
  assert.equal(bump.counts.archived, N, "归档计数保持");
  closeBoardNotes(root);
});
