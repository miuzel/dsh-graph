// extracted from core/ops.ts (g-746): goal file IO + atomic write shared helpers

import { closeSync, fsyncSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { parseDoc, serializeDoc, type GoalDoc } from "./model.ts";
import {
  listGoalFiles as listGoalFilesImpl,
  findGoalFile as findGoalFileImpl,
  assertNoSymlinkPath as assertNoSymlinkPathImpl,
} from "./cli/goal-files.ts";
import { replaceFileAtomic, syncDirectorySafely } from "./platform.ts";
import { invalidateBoardCache } from "./cache.ts";
import { GraphError } from "./machine.ts";

/** 防止用户输入内容中包含 `## ` 或 `### ` 开头的行，破坏 goal.md section 边界。
 *  将行首 `## ` / `### ` 转义为 `\## ` / `\### `（Markdown 不渲染为标题）。
 *  用于 setGoalDirective 和 appendGoalComment 的输入保护（g-150 返工阻断项 #5）。 */
function assertNoSymlinkPath(file: string, forWrite = false): void {
  assertNoSymlinkPathImpl(file, forWrite);
}

/**
 * 扫描图根下全部目标文件（g-630：**实现已下沉**到 `core/cli/goal-files.ts` 的唯一一份，
 * 本函数只做 re-export 转调 —— 避免 `status` 冷启动为这个只读枚举付整张 ops 依赖图的加载成本，
 * 同时保证「目标文件枚举」始终只有一套语义）。
 */
export function listGoalFiles(root: string, opts?: { includeArchived?: boolean }): string[] {
  return listGoalFilesImpl(root, opts);
}

export function loadGoal(file: string): GoalDoc {
  assertNoSymlinkPath(file);
  return parseDoc(readFileSync(file, "utf8"));
}

export function saveGoal(file: string, doc: GoalDoc): void {
  assertNoSymlinkPath(file, true);
  // g-183：原子写（temp + fsync + rename），避免批量/转换过程中半写文件
  atomicWrite(file, Buffer.from(serializeDoc(doc), "utf8"));
  invalidateBoardCache();
}

export function findGoalFile(root: string, id: string): string {
  // g-630：实现下沉到 `core/cli/goal-files.ts`（唯一一份），本处转调。
  return findGoalFileImpl(root, id);
}

export function goalDirOf(file: string): string {
  if (basename(file) !== "goal.md") {
    throw new GraphError("暂存目标（backlog）没有目录，需先排期移入 goals/ 或版本后才能建卡");
  }
  return file.slice(0, file.length - "goal.md".length);
}


/**
 * 原子写入：temp 文件 + fsync + rename；失败删除 temp（不留半文件），并 fsync 目录。
 * 临时文件取 `join(dirname(target), ".tmp-<uuid>")` ⇒ 与目标**同目录**（同文件系统），
 * rename 才是真正的原子替换；`fsync` 在 rename 之前 ⇒ 断电也不会留下空文件/半文件。
 *
 * g-451：导出供 `core/worktree.ts` 的看板归属标记写入复用（同一份语义，不在别处再造第二套
 * 原子写；临时名与残留清理口径也与既有 g-374 断言一致）。
 */
export function atomicWrite(target: string, data: Buffer | string): void {
  const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const dir = dirname(target);
  const tmp = join(dir, `.tmp-${randomUUID()}`);
  let fd: number | null = null;
  try {
    fd = openSync(tmp, "w");
    writeSync(fd, buf);
    fsyncSync(fd);
    closeSync(fd); fd = null;
  } catch (e) {
    if (fd !== null) { try { closeSync(fd); } catch { /* 忽略 */ } }
    try { rmSync(tmp, { force: true }); } catch { /* 忽略 */ }
    throw e;
  }
  try {
    replaceFileAtomic(tmp, target);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* 忽略 */ }
    throw e;
  }
  syncDirectorySafely(dir);
}


/** 判断目标文件是否在 archived 目录下。 */
export function isArchivedFile(file: string): boolean {
  return file.includes("/archived/") || file.includes("\\archived\\");
}
