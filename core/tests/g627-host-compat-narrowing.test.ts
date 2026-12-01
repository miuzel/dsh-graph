/**
 * g-627：**宿主兼容面收窄**的日常守卫（正向判据 + hermetic）。
 *
 * 【g-644 搬迁】原文件的「负向对照（变异必红）」一支已迁到一次性 mutation 套件
 * `core/tests/mutations/g627-host-compat.mut.ts`（按需 `node scripts/test-mutation.mjs g627-host-compat`）：
 * 它证明的是「判据本身有判别力」，属**测试有效性变异** —— 只在断言变更时一次性验证，不进日常层/发布门禁。
 *
 * **日常层保留且不削弱**的两支（本文件）：
 *   ① 正向判据：真实仓库状态必须 `narrowingProblems(realInput()) === []`（真源唯一 / 旧分支不回潮 /
 *      迁移说明在册 / g624 口径一致）；
 *   ② hermetic：判定过程只读文件、不写任何真源（末尾逐项断言真实文件未被污染）。
 *
 * 判定与夹具的单一真源：`core/tests/fixtures/g627-host-compat-rules.ts`（变异套件共用同一套规则，
 * 因此“日常层守的规则”与“变异对照验证的规则”不可能漂移成两份）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { narrowingProblems, realInput } from "./fixtures/g627-host-compat-rules.ts";

test("g-627 判据：宿主下限真源唯一、范围合法，旧宿主分支不得回潮，迁移说明在册", () => {
  assert.deepEqual(narrowingProblems(realInput()), []);
});

test("g-627 hermetic：判定与负向对照只读真源，未污染 realInput() 的任一文件", () => {
  const before = realInput();
  narrowingProblems(before);
  structuredClone(before);
  const after = realInput();
  assert.deepEqual(after.manifest, before.manifest, "真实 manifest 被污染");
  assert.deepEqual(after.sources, before.sources, "真实源文件被污染");
  assert.equal(after.hostReadme, before.hostReadme, "真实 README 被污染");
  assert.equal(after.compatDoc, before.compatDoc, "真实迁移说明被污染");
  assert.equal(after.g624Doc, before.g624Doc, "真实 g624 形态守卫被污染");
});
