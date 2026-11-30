/**
 * g-647：**仓库内、祖先链干净**的隔离沙箱。
 *
 * 冲突背景（判据 2 × 判据 5）：仓库规范要求临时/中间文件统一放仓库根 `./tmp/`；而「非工作区 / 非 git 目录」
 * 这组用例要求沙箱的**祖先链上没有任何 `.dsh-graph`**（否则 `locateGraphRoot` 向上查找命中本树看板、
 * `collectGitChanges` 把本树当成「非 git 目录」判反）。直接 `mkdtemp(tmp/)` 只是半个答案：祖先链干净
 * 必须**显式判定**，不能靠「碰巧没人往 tmp/ 里放看板」。
 *
 * 本文件提供三件东西：
 *   ① {@link cleanSandboxContainer} / {@link makeCleanSandbox}：在仓库 `tmp/` 下建沙箱，创建后立刻自证
 *      「在 tmp/ 内 + 祖先链无 `.dsh-graph` + 不是 Git 工作树」，不满足就 fail-closed（绝不退回系统临时目录）；
 *   ② {@link requireCleanTmpdir}：**整层入口的前置检查** —— `TMPDIR` 必须指向一个同样干净、且仍在仓库内的目录，
 *      于是「用例沙箱落在哪」与「TMPDIR 落在哪」由**同一条判据**决定，不再需要「仓库外」这个与规范冲突的例外；
 *   ③ **红线（如实）**：「非 git 目录」这一条断言在「全部产物都在仓库 tmp/ 内」的前提下达不成 ——
 *      `git rev-parse --is-inside-work-tree` 对工作树内任何路径恒为 true（git 的定义），
 *      且 `tmp/` 的祖先链上就可能有看板（本 attempt 工作树位于主工作树 `.worktrees/` 之下）。
 *      见 `docs/host-test-environment.md` §7.2 的证据链与替代验证方式。
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join, sep } from "node:path";
import { findGraphWorkspace } from "../cli/locate.ts";

/** 仓库根（本文件位于 `<repo>/core/tests/`）。 */
export const repoRoot = join(import.meta.dirname, "..", "..");

/** 仓库 `tmp/` —— 所有隔离产物的唯一允许落点。 */
export const repoTmpRoot = join(repoRoot, "tmp");

const GRAPH_DIR = ".dsh-graph";

/** 判据 2 的前置：`TMPDIR` 必须解析到仓库 `tmp/` 内。 */
export function isInsideRepoTmp(dir: string): boolean {
  const real = (() => { try { return realpathSync(dir); } catch { return join(dir); } })();
  const root = (() => { try { return realpathSync(repoTmpRoot); } catch { return repoTmpRoot; } })();
  return real === root || real.startsWith(root + sep);
}

/** 目录自身及其全部祖先都没有 `.dsh-graph`（`locateGraphRoot` 向上查找会返回 null）。 */
function noBoardInAncestors(dir: string): boolean {
  return findGraphWorkspace(dir, GRAPH_DIR) === null;
}

/** 一条沙箱是否同时满足「在仓库 tmp/ 内、祖先无看板」。 */
export function isCleanSandboxDir(dir: string): boolean {
  return isInsideRepoTmp(dir) && noBoardInAncestors(dir);
}

/**
 * 取（必要时创建）仓库 `tmp/` 内一个**祖先链干净**的容器目录。
 *
 * 注意：仓库本身就在 Git 工作树里，所以「不在 git 工作树内」这一条对 `tmp/` 下的任何目录**天然不成立**；
 * 真正能做到干净的是前两条。第三条由 {@link hostBoundaryHookFor} 处理（见文件头 ③）。
 */
export function cleanSandboxContainer(tag = "g647-clean-sandbox"): string {
  mkdirSync(repoTmpRoot, { recursive: true });
  const base = realpathSync(repoTmpRoot);
  const candidate = join(base, tag);
  mkdirSync(candidate, { recursive: true });
  const real = realpathSync(candidate);
  if (!real.startsWith(base + sep)) {
    throw new Error(`沙箱容器被软链指到仓库 tmp/ 之外：${real}（判据 2 要求全部隔离产物在 tmp/ 内）`);
  }
  if (!noBoardInAncestors(real)) {
    throw new Error(
      `沙箱容器 ${real} 的祖先链上有 ${GRAPH_DIR} ⇒「非工作区」语义不成立。`
      + ` 请清理 ${join(repoTmpRoot, GRAPH_DIR)}（**不要**改用系统临时目录）。`,
    );
  }
  return real;
}

/** 在仓库 `tmp/` 内建一个祖先链干净的沙箱；创建后立刻自证，不满足直接抛（fail-closed）。 */
export function makeCleanSandbox(prefix: string, tag = "g647-clean-sandbox"): { dir: string; cleanup: () => void } {
  const container = cleanSandboxContainer(tag);
  const dir = realpathSync(mkdtempSync(join(container, `${prefix}-`)));
  assertCleanSandbox(dir);
  return {
    dir,
    cleanup: () => {
      const real = (() => { try { return realpathSync(dir); } catch { return null; } })();
      if (!real || !isInsideRepoTmp(real)) return; // 绝不清理 tmp/ 外的路径
      try { rmSync(real, { recursive: true, force: true }); } catch { /* 清理失败不掩盖测试结论 */ }
    },
  };
}

/**
 * 「只是要一个在仓库 tmp/ 内的隔离沙箱」（**不**要求祖先链干净）。
 *
 * 绝大多数用例属于这一类：它们在自己的沙箱里建看板、跑 CLI/MCP，祖先链上有没有别的看板无关紧要。
 * 只有「非工作区 / 非 git 目录」那组才需要 {@link makeCleanSandbox} 的额外前提。
 */
export function makeRepoTmpSandbox(prefix: string): { dir: string; cleanup: () => void } {
  mkdirSync(repoTmpRoot, { recursive: true });
  const base = realpathSync(repoTmpRoot);
  const dir = realpathSync(mkdtempSync(join(base, `${prefix}-`)));
  if (!isInsideRepoTmp(dir)) throw new Error(`隔离沙箱必须在仓库 tmp/ 内：${dir}`);
  return {
    dir,
    cleanup: () => {
      const real = (() => { try { return realpathSync(dir); } catch { return null; } })();
      if (!real || !isInsideRepoTmp(real)) return;
      try { rmSync(real, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

/** 断言：在仓库 tmp/ 内、祖先链无看板。 */
export function assertCleanSandbox(dir: string): void {
  const real = realpathSync(dir);
  if (!isInsideRepoTmp(real)) throw new Error(`干净沙箱必须位于仓库 tmp/ 内（判据 2）：${real}`);
  if (!noBoardInAncestors(real)) throw new Error(`干净沙箱的祖先链上有 ${GRAPH_DIR} ⇒「非工作区」语义不成立：${real}`);
}

/**
 * **整层入口前置**：`TMPDIR`（及 `DSH_HOME`）必须解析到仓库 `tmp/` 内 —— 这是判据 2 的要求，
 * 也是与旧实现的分歧点：旧实现让 `TMPDIR` 跑到仓库外，与规范冲突。
 *
 * @returns 规范化（realpath）后的目录；不满足则返回 `{ ok: false, reason }`（由入口 fail-closed）
 */
