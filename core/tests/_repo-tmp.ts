/**
 * g-757：仓库 `tmp/` 共享产物目录（普通隔离产物 / 无需祖先链干净的沙箱）的解析。
 *
 * 背景：`repoRoot = join(import.meta.dirname, "..", "..")` 是 Node 解析软链后的 realpath。当同一份
 * 代码经软链路径运行（把 `node_modules` 链到主树的 attempt worktree、或用软链复制出的夹具），
 * `repoRoot` 会指向另一棵树，`tmp/` 便落到别的 worktree（甚至主树）——违反「不在其他 worktree 读写
 * 临时数据」。本模块给出当前测试进程真正归属的仓库根：
 *
 *   1. `DSH_GRAPH_TEST_REPO_ROOT`（宿主 prep 显式导出当前 worktree 根）；
 *   2. `process.cwd()`：prep / run-tests 以 cwd=仓库根 启动；仅当 cwd 就是本文件所在树、或是其子目录、
 *      或 cwd 自身是一棵 dsh-graph 仓库（含 `.git` + `package.json`）时采用；
 *   3. 回落本文件所在树 `repoRoot/tmp`（裸 `node --test`、直接 import 等）。
 *
 * 所有路径均取 realpath；本模块不清理任何东西。
 */
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";

/** 本文件所在树（`core/tests` 的上两级）。 */
const repoRootByFile = join(import.meta.dirname, "..", "..");

function realOrNull(p: string): string | null {
  try { return realpathSync(p); } catch { return null; }
}

function isSameOrInside(child: string, parent: string): boolean {
  if (child === parent) return true;
  const p = parent.endsWith("/") ? parent : parent + "/";
  return child.startsWith(p);
}

/** `dir` 是否位于一棵 dsh-graph 仓库内（最近的含 `.git` 的祖先同时含 `package.json`）。 */
function isRepoTree(dir: string): boolean {
  let cur: string | null = realOrNull(dir);
  while (cur !== null) {
    if (existsSync(join(cur, ".git")) && existsSync(join(cur, "package.json"))) return true;
    const parent = realOrNull(join(cur, ".."));
    if (parent === cur) return false;
    cur = parent;
  }
  return false;
}

/** 当前测试进程应归属的仓库根（realpath；见文件头解析顺序）。 */
export function resolveRepoRoot(): string {
  const fromFile = realOrNull(repoRootByFile) ?? repoRootByFile;
  const fromEnv = process.env.DSH_GRAPH_TEST_REPO_ROOT;
  const envReal = fromEnv ? realOrNull(fromEnv) : null;
  // prep 导出的根必须真的是仓库树；不是则忽略（防被外部环境变量把 tmp/ 引到非仓库目录）。
  if (envReal !== null && isRepoTree(envReal)) return envReal;
  const cwdReal = realOrNull(process.cwd());
  if (cwdReal !== null && (isSameOrInside(cwdReal, fromFile) || isRepoTree(cwdReal))) return cwdReal;
  return fromFile;
}

export const repoRoot = resolveRepoRoot();

/** 仓库 `tmp/`（规范路径，可能尚不存在；创建由调用方按需 `mkdirSync`）。 */
export const repoTmpRoot = join(repoRoot, "tmp");
