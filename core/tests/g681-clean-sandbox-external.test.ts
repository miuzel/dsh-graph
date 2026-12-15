/**
 * g-681（方案 B2）：`_clean-sandbox` 的**仓库外干净根**语义与如实报错文案。
 *
 * 背景：旧实现把干净沙箱建在仓库 `tmp/` 下，要求「祖先链无 `.dsh-graph`」——这在任何仓库内位置
 * 都结构性不成立（主树根必然有看板，attempt 工作树还在 `.worktrees/` 之下），于是 g637/g316/g317/g314
 * 的 6 个用例永远红、被当「已知红线」放行。负责人 2026-12-16 裁决方案 B2：沙箱根改到仓库外
 * `os.tmpdir()`，这是 `AGENTS.md`「临时产物放 `./tmp/`」的**显式例外**（理由见
 * `docs/test-redline-cleanup-plan.md` §10）。
 *
 * 本套件钉死三件事，防止改动「看起来绿了但语义早没了」：
 * - 判据 1：沙箱真的落在仓库外（`os.tmpdir()` 下的固定根），且祖先链**确实**无 `.dsh-graph`、不在 Git 工作树内；
 * - 判据 2：fail-closed —— 祖先链命中看板时抛错，且**文案如实点名命中的那个目录**，
 *   不再提示清理一个可能并不存在的 `tmp/.dsh-graph`（旧文案的原始事故）；
 * - 判据 3：清理纪律 —— 用完即删，不在 `/tmp` 留垃圾；多次创建互不干扰。
 *
 * 注：本套件自身的断言不依赖「仓库外」这条例外，只读 helper 的真实行为；
 * 唯一主动用 `os.tmpdir()` 的地方是**故意造一个脏祖先**做负向对照，用完立即删除。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import {
  CLEAN_SANDBOX_DIRNAME,
  assertCleanSandbox,
  boardRootInAncestors,
  cleanSandboxRoot,
  isCleanSandboxDir,
  makeCleanSandbox,
  requireCleanTmpdir,
  repoRoot,
  repoTmpRoot,
} from "./_clean-sandbox.ts";

const GRAPH_DIR = ".dsh-graph";

/** 本仓库（含 worktree）祖先链上是否真有一个看板 —— 负向对照的前提。 */
const REAL_BOARD_ROOT = boardRootInAncestors(repoRoot);

/** 捕获 `fn` 抛出的错误文案（不抛则返回空串）。 */
function captureThrow(fn: () => void): string {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

/** 列出干净根下现存的沙箱容器名（根不存在则为空）。 */
function listSandboxContainers(): string[] {
  const root = cleanSandboxRoot();
  return existsSync(root) ? readdirSync(root) : [];
}

test("g-681 判据1：干净沙箱落在仓库外 os.tmpdir() 固定根下，祖先链无 .dsh-graph 且不在 Git 工作树内", () => {
  const sandbox = makeCleanSandbox("g681-external");
  try {
    const expectedRoot = realpathSync(cleanSandboxRoot());
    const real = realpathSync(sandbox.dir);

    // 1) 在 os.tmpdir() 下的固定干净根之内（判据与清理都锚定在这里）
    assert.equal(expectedRoot, join(realpathSync(tmpdir()), CLEAN_SANDBOX_DIRNAME));
    assert.ok(real.startsWith(expectedRoot + sep), `沙箱应在 ${expectedRoot} 之下，实际 ${real}`);

    // 2) 在仓库外、也不在仓库 tmp/ 内 —— 这是 B2 的核心，也是「祖先链必含主树看板」的结构性解法
    const repoReal = realpathSync(repoRoot);
    assert.ok(!real.startsWith(repoReal + sep), `沙箱不得位于仓库内：${real}`);
    const tmpReal = realpathSync(repoTmpRoot);
    assert.ok(!real.startsWith(tmpReal + sep), `沙箱不得位于仓库 tmp/ 内：${real}`);

    // 3) 祖先链真的干净（不是靠「碰巧」），三条前提同时成立
    assert.equal(boardRootInAncestors(real), null, `祖先链不应有看板：${real}`);
    assert.equal(isCleanSandboxDir(real), true, `isCleanSandboxDir 应判干净：${real}`);
  } finally {
    sandbox.cleanup();
  }
});

test("g-681 判据2：祖先链命中看板时 fail-closed，且文案如实点名真实命中的目录", () => {
  assert.ok(
    REAL_BOARD_ROOT !== null,
    `期望仓库祖先链上存在 ${GRAPH_DIR}（本仓主树看板），实际找不到：${repoRoot}`,
  );
  const hitBoard = join(REAL_BOARD_ROOT as string, GRAPH_DIR);

  // 负向对照①：把仓库根当「干净沙箱」传入 → 必须抛，且点名真实命中的看板
  const repoMessage = captureThrow(() => assertCleanSandbox(repoRoot));
  assert.notEqual(repoMessage, "", "祖先有看板的目录不得被认作干净沙箱（fail-closed）");
  assert.ok(repoMessage.includes(hitBoard), `报错应点名真实命中的看板 ${hitBoard}；实际：${repoMessage}`);

  // 旧文案的误导：它让人去清理 <repoTmp>/.dsh-graph —— 被当目标的场景里这个目录往往根本不存在
  const bogus = join(repoTmpRoot, GRAPH_DIR);
  if (!existsSync(bogus)) {
    assert.ok(
      !repoMessage.includes(`请清理 ${bogus}`),
      `报错不得再提示清理不存在的 ${bogus}；实际：${repoMessage}`,
    );
  }

  // 负向对照②：系统临时目录下自建一个脏祖先 → 报错必须点名它（证明判定来自真实 fs，不是写死主树路径）
  const dirtyRoot = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "g681-dirty-")));
  try {
    mkdirSync(join(dirtyRoot, GRAPH_DIR), { recursive: true });
    const inner = join(dirtyRoot, "inner");
    mkdirSync(inner, { recursive: true });
    const dirtyMessage = captureThrow(() => assertCleanSandbox(inner));
    assert.ok(
      dirtyMessage.includes(join(dirtyRoot, GRAPH_DIR)),
      `报错应点名自建的脏看板 ${join(dirtyRoot, GRAPH_DIR)}；实际：${dirtyMessage}`,
    );
    assert.equal(isCleanSandboxDir(inner), false, "脏祖先目录不得被判干净");
  } finally {
    rmSync(dirtyRoot, { recursive: true, force: true });
  }
});

test("g-681 判据3：沙箱用完即删，不在 /tmp 堆垃圾；多次创建互不干扰", () => {
  const before = new Set(listSandboxContainers());
  const a = makeCleanSandbox("g681-a");
  const b = makeCleanSandbox("g681-b");
  // 根目录由 makeCleanSandbox 按需创建，此刻必然存在；再取 realpath 免得 TMPDIR 带软链时比较失真。
  const root = realpathSync(cleanSandboxRoot());
  const containers = [realpathSync(dirname(a.dir)), realpathSync(dirname(b.dir))];
  try {
    assert.notEqual(a.dir, b.dir, "两个沙箱必须互不相同");
    for (const container of containers) {
      assert.ok(container.startsWith(root + sep), `容器应在干净根之内：${container}`);
    }
    assert.ok(existsSync(a.dir) && existsSync(b.dir), "沙箱目录应真实存在");
  } finally {
    a.cleanup();
    b.cleanup();
  }
  for (const container of containers) {
    assert.equal(existsSync(container), false, `cleanup 后容器应被删除：${container}`);
  }
  const added = listSandboxContainers().filter((name) => !before.has(name));
  assert.deepEqual(added, [], `cleanup 后不应残留新增容器：${added.join(", ")}`);
});

test("g-681 判据3b：requireCleanTmpdir 对仓库 tmp/ 与脏祖先 fail-closed，对仓库外干净目录放行", () => {
  const insideRepo = requireCleanTmpdir(repoTmpRoot);
  assert.equal(insideRepo.ok, false, "仓库 tmp/ 不得通过干净前置（其祖先必含主树看板）");
  if (!insideRepo.ok) {
    assert.ok(
      insideRepo.reason.includes(GRAPH_DIR),
      `fail-closed 的原因应点名 ${GRAPH_DIR}；实际：${insideRepo.reason}`,
    );
  }

  const box = makeCleanSandbox("g681-pre");
  try {
    const verdict = requireCleanTmpdir(box.dir);
    assert.equal(verdict.ok, true, `仓库外干净目录应通过：${box.dir}`);
  } finally {
    box.cleanup();
  }
});
