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
 * 注：本套件自身的断言不依赖「仓库外」这条例外，只读 helper 的真实行为。
 *
 * **`os.tmpdir()` 的用例级使用（负向对照临时目录，已登记）**：判据 2 与判据 3b 各自 `mkdtempSync` 一个
 * `g681-dirty-*` / `g681-pre-dirty-*`，在里面**故意**放一个 `.dsh-graph/` 当脏祖先，验证 fail-closed 与
 * 「报错点名真实命中目录」。这两个目录**不受** `AGENTS.md`「产物放仓库 `tmp/`」的管辖，也不在
 * `dsh-graph-clean-sandbox/` 干净根之内 —— 它们本身就是「脏东西」，放进干净根等于自己污染被测前提。
 * 生命周期：`try` 内创建、`finally` 立即 `rmSync`，不跨用例存活。
 *
 * 不用 `repoTmpRoot` 做这两处的前提：`tmp/` 是**未跟踪**目录，全新 worktree / `git archive` 里不存在
 * （att-004 返工项 ①②）。本套件必须在任何环境都绿。
 *
 * **`repoTmpRoot` 的并发纪律（att-005）**：判据 3b 会受控 `mkdirSync` 一次仓库 `tmp/`，收尾时**只在
 * 「开始时不存在且现在为空」**才 `rmdirSync`（非递归），绝不对 `tmp/` 做 `rmSync(recursive)` ——
 * 那是仓库级共享目录，g637/g670/g668/g652 也在里面建沙箱，递归删会误删他人窗口内新建的内容。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync } from "node:fs";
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
  HOST_PREP_ROOT_ENV,
} from "./_clean-sandbox.ts";

const GRAPH_DIR = ".dsh-graph";

/**
 * 本仓库（含 worktree）祖先链上是否真有一个看板 —— **可选的附加前提**，不是硬依赖。
 *
 * 主树 `.dsh-graph/` 在 `.gitignore` 里**不跟踪**，全新 `git archive` / 全新 clone 里根本不存在。
 * 守卫套件必须在**任何**环境都绿（att-004 返工项 ②），所以这里只作为「有就多验一条」的附加分支；
 * 真正必需的负向对照由测试内**自建**的脏看板目录承担（不依赖仓库祖先有什么）。
 */
const REAL_BOARD_ROOT = boardRootInAncestors(repoRoot);

/**
 * 把一个可能**尚不存在**的目录归一化成可与沙箱路径直接比较的形式。
 *
 * `realpathSync` 对不存在的路径抛 `ENOENT`。仓库 `tmp/` 也是**未跟踪**目录：全新 worktree / 全新
 * `git archive` 里不存在（att-004 返工项 ①，旧代码正是在这里红）。存在就走 `realpath`（消除软链），
 * 不存在就退到规范化的 `join(...)` —— 比较「是否落在该目录内」这件事，对一个不存在的目录照样成立。
 */
function normalizePathMaybeMissing(dir: string): string {
  return existsSync(dir) ? realpathSync(dir) : join(dir);
}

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

    // 1) 干净根按会话来源解析（g-757）：
    //    - 通用 shell：g-681 方案 B2 的权威根 `<realpath(os.tmpdir())>/dsh-graph-clean-sandbox`；
    //    - 宿主 prep 会话（`DSH_GRAPH_HOST_PREP_ROOT` 已导出）：`<prepRoot>/clean-sandbox`，prepRoot 在宿主
    //      os.tmpdir() 下（祖先链无 .dsh-graph、非 Git 工作树），不是仓库内路径。
    const prepRoot = process.env[HOST_PREP_ROOT_ENV];
    if (prepRoot) {
      assert.equal(expectedRoot, join(realpathSync(prepRoot), "clean-sandbox"), "prep 会话下干净根必须在 prep 导出的根之下");
      assert.ok(!realpathSync(prepRoot).startsWith(realpathSync(repoRoot) + sep), `prep 干净根必须在仓库外：${prepRoot}`);
    } else {
      assert.equal(expectedRoot, join(realpathSync(tmpdir()), CLEAN_SANDBOX_DIRNAME), "通用 shell 下干净根必须等于 os.tmpdir() 权威根");
    }
    assert.ok(real.startsWith(expectedRoot + sep), `沙箱应在 ${expectedRoot} 之下，实际 ${real}`);

    // 2) 在仓库外、也不在仓库 tmp/ 内 —— 这是 B2 的核心，也是「祖先链必含主树看板」的结构性解法
    const repoReal = realpathSync(repoRoot);
    assert.ok(!real.startsWith(repoReal + sep), `沙箱不得位于仓库内：${real}`);
    // 仓库 tmp/ 可能根本不存在（未跟踪目录）——归一化函数保证这种环境下照样能断言「不在它之内」。
    const tmpReal = normalizePathMaybeMissing(repoTmpRoot);
    assert.ok(!real.startsWith(tmpReal + sep), `沙箱不得位于仓库 tmp/ 内：${real}`);

    // 3) 祖先链真的干净（不是靠「碰巧」），三条前提同时成立
    assert.equal(boardRootInAncestors(real), null, `祖先链不应有看板：${real}`);
    assert.equal(isCleanSandboxDir(real), true, `isCleanSandboxDir 应判干净：${real}`);
  } finally {
    sandbox.cleanup();
  }
});

test("g-681 判据2：祖先链命中看板时 fail-closed，且文案如实点名真实命中的目录", () => {
  // 前提：fail-closed 只认「判定来自真实 fs」。故负向对照一律用**测试内自建**的脏看板目录，
  // 不假设仓库祖先链上一定有看板（主树 .dsh-graph/ 未跟踪，全新 clone / git archive 里不存在）。
  // 负向对照临时目录（见文件头「用例级使用 os.tmpdir()」）：故意的脏祖先，不在干净根内，finally 立即删。
  const dirtyRoot = normalizePathMaybeMissing(mkdtempSync(join(realpathSync(tmpdir()), "g681-dirty-")));
  try {
    mkdirSync(join(dirtyRoot, GRAPH_DIR), { recursive: true });
    const inner = join(dirtyRoot, "inner");
    mkdirSync(inner, { recursive: true });
    const hitBoard = join(dirtyRoot, GRAPH_DIR);

    // 负向对照①（必需）：脏祖先 → 必须抛，且点名真实命中的看板
    const dirtyMessage = captureThrow(() => assertCleanSandbox(inner));
    assert.notEqual(dirtyMessage, "", "祖先有看板的目录不得被认作干净沙箱（fail-closed）");
    assert.ok(dirtyMessage.includes(hitBoard), `报错应点名自建的脏看板 ${hitBoard}；实际：${dirtyMessage}`);
    assert.equal(isCleanSandboxDir(inner), false, "脏祖先目录不得被判干净");

    // 旧文案的误导：它让人去清理 <repoTmp>/.dsh-graph —— 被当目标的场景里这个目录往往根本不存在
    const bogus = join(repoTmpRoot, GRAPH_DIR);
    if (!existsSync(bogus)) {
      assert.ok(!dirtyMessage.includes(`请清理 ${bogus}`), `报错不得提示清理不存在的 ${bogus}；实际：${dirtyMessage}`);
    }
  } finally {
    rmSync(dirtyRoot, { recursive: true, force: true });
  }

  // 负向对照②（可选附加）：仓库祖先链上**恰好**有看板时，再验一次「真实仓库看板」这条路径。
  // 全新 clone / git archive 里没有主树看板 ⇒ 整段跳过，不计为失败也不影响本用例的守卫力（①已覆盖）。
  if (REAL_BOARD_ROOT !== null) {
    const repoMessage = captureThrow(() => assertCleanSandbox(repoRoot));
    assert.notEqual(repoMessage, "", "祖先有看板的目录不得被认作干净沙箱（fail-closed）");
    const realHit = join(REAL_BOARD_ROOT, GRAPH_DIR);
    assert.ok(repoMessage.includes(realHit), `报错应点名真实命中的看板 ${realHit}；实际：${repoMessage}`);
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
  // 仓库 tmp/ 是**未跟踪**目录：全新 worktree / git archive 里不存在。两种状态都必须 fail-closed，
  // 但原因**如实不同** —— 不存在就说「不存在」，存在才要求原因点名 .dsh-graph。
  // 旧代码假设它必然存在，把「不存在」与「在仓库内」混成一条，导致洁净环境里红（att-004 返工项 ①）。
  const tmpExists = existsSync(repoTmpRoot);
  const insideRepo = requireCleanTmpdir(repoTmpRoot);
  assert.equal(insideRepo.ok, false, `仓库 tmp/ 不得通过干净前置（exists=${tmpExists}）`);
  if (!insideRepo.ok) {
    if (tmpExists) {
      assert.ok(
        insideRepo.reason.includes(GRAPH_DIR),
        `tmp/ 存在时 fail-closed 的原因应点名 ${GRAPH_DIR}；实际：${insideRepo.reason}`,
      );
    } else {
      assert.ok(
        insideRepo.reason.includes(repoTmpRoot),
        `tmp/ 不存在时原因应如实点名该路径；实际：${insideRepo.reason}`,
      );
    }
  }

  // 「在仓库内且存在」这条分支需要真实存在的仓库内目录：受控建一个再用完删掉，不依赖 tmp/ 原本是否已存在。
  const before = existsSync(repoTmpRoot);
  mkdirSync(repoTmpRoot, { recursive: true });
  try {
    const existingInside = requireCleanTmpdir(repoTmpRoot);
    assert.equal(existingInside.ok, false, "仓库 tmp/ 存在时同样不得通过干净前置");
    if (!existingInside.ok) {
      assert.ok(
        existingInside.reason.includes(GRAPH_DIR),
        `fail-closed 的原因应点名 ${GRAPH_DIR}；实际：${existingInside.reason}`,
      );
    }

    // 自建脏祖先：报错必须点名它（证明判定来自真实 fs，不是写死主树路径）
    // 负向对照临时目录（脏祖先），不在干净根内，finally 立即删。
    // g-757：放在**宿主**临时根或 prep 干净根的父目录下——不能放 worktree 私有 TMPDIR（prep 会话里它在仓库内，
    // 会在「仓库 tmp/ 内」分支先被判红，走不到祖先链判定），也不是 g-681 典型用户场景（仓库外 os.tmpdir()）。
    const dirtyBase = (() => {
      const prepRoot = process.env[HOST_PREP_ROOT_ENV];
      if (prepRoot) return dirname(realpathSync(prepRoot));
      return realpathSync(tmpdir());
    })();
    const dirtyRoot = normalizePathMaybeMissing(mkdtempSync(join(dirtyBase, "g681-pre-dirty-")));
    try {
      mkdirSync(join(dirtyRoot, GRAPH_DIR), { recursive: true });
      const dirtyVerdict = requireCleanTmpdir(dirtyRoot);
      assert.equal(dirtyVerdict.ok, false, "祖先有看板的仓库外目录不得通过干净前置");
      if (!dirtyVerdict.ok) {
        assert.ok(
          dirtyVerdict.reason.includes(join(dirtyRoot, GRAPH_DIR)),
          `报错应点名自建的脏看板；实际：${dirtyVerdict.reason}`,
        );
      }
    } finally {
      rmSync(dirtyRoot, { recursive: true, force: true });
    }

    const box = makeCleanSandbox("g681-pre");
    try {
      const verdict = requireCleanTmpdir(box.dir);
      assert.equal(verdict.ok, true, `仓库外干净目录应通过：${box.dir}`);
    } finally {
      box.cleanup();
    }
  } finally {
    // 只收掉本次受控建出来的目录；本就用存在的 tmp/ 则原样保留（可能有别人的产物）。
    //
    // 并行安全（att-005）：这里**绝不** `rmSync(recursive)`。`tmp/` 是仓库级共享目录，同一仓库里的
    // 其它测试（g637/g670/g668/g652）也在其中建自己的沙箱。本用例从 `mkdirSync` 到这里的窗口里，
    // 别人可能刚往 `tmp/` 里放了东西；递归删除会把它们一起抹掉（全新 clone 跑全量并行 `node --test`
    // 时这正是真实竞态）。因此只在「开始时不存在（本次自建）**且现在仍为空**」时用非递归 `rmdirSync`：
    // - 非空 ⇒ `ENOTEMPTY` 抛出，被 catch 吞掉，目录与他人内容原样保留（失败也只留在 `tmp/`，不误删）；
    // - 本就用着现成的 `tmp/`（`before === true`）⇒ 完全不碰。
    if (!before) {
      try {
        rmdirSync(repoTmpRoot);
      } catch {
        // 他人刚建了东西 / 目录已不存在：都不动它。
      }
    }
  }
});
