// extracted from core/ops.ts (g-746)

// ===== g-105：记忆管理操作（add / replace / remove / recall） =====

import { GraphError } from "./machine.ts";
import { appendMemoryEvent, nowIso, readMemoryEvents, replayMemory, withMemoryLock } from "./events.ts";
import type { MemoryEntry, MemoryKind, MemoryScope } from "./events.ts";
import { findGoalFile } from "./goal-store.ts";
import { randomUUID } from "node:crypto";
/** g-339：记忆单条硬上限的**真源常量**（码点计数，非 UTF-16 长度）。
 *
 *  存储侧校验（`validateMemoryInput`）与注入侧渲染（`generateHandoff` 里的 `safeMemory`）
 *  必须共用同一个值：只放宽存储、不放宽注入，会让「新上限之内的长条目」从「诚实拒绝」
 *  退化成「写进去了但注入被静默截断」——比拒绝更危险。两边都从这里取值即可锁死一致性。
 *
 *  注意：`dsh-graph-host/lib/client/*.js` 是**独立打包的客户端 bundle**，无法 import 本文件；
 *  客户端副本（client/constants.js）与 host 文案（index.js、lib/server-i18n.js）的一致性
 *  由 `core/tests/memory-limits-g339.test.ts` 的断言核对——断言是现有构建下唯一可达手段，
 *  这里不声称「字面共享常量」。 */
export const MEMORY_LIMITS = {
  /** 常驻记忆（standing）单条硬上限：200 字铁律，本目标不动 */
  standing: 200,
  /** 按需记忆（on_demand）单条硬上限：g-339 放宽到 1000（硬上限，超限报错；旧值见 g-339 事件流） */
  on_demand: 1000,
} as const;

/** g-339：注入/交接时结构化记忆段的总字符预算。单条上限放宽**不**改变它。 */
export const MEMORY_INJECT_TOTAL_BUDGET = 4000;

const SECRET = /(authorization\s*:\s*bearer|bearer\s+[a-z0-9._-]{12,}|(?:api[_ -]?key|token|password|secret)\s*[:=]\s*\S+)/i;

function validateMemoryText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new GraphError(`${field} 必须是非空字符串`);
  if (/\p{Cc}/u.test(value)) throw new GraphError(`${field} 不得包含控制字符`);
  if (SECRET.test(value)) throw new GraphError(`${field} 疑似包含凭据或 token，已拒绝`);
  return value.trim();
}

function validateMemoryInput(opts: any, replace = false): void {
  if (opts.kind !== "project" && opts.kind !== "user" && (!replace || opts.kind !== undefined)) throw new GraphError("kind 必须为 project 或 user");
  if (opts.scope !== undefined && opts.scope !== "standing" && opts.scope !== "on_demand") throw new GraphError("scope 必须为 standing 或 on_demand");
  if (opts.actor !== undefined && (typeof opts.actor !== "string" || !opts.actor.trim())) throw new GraphError("actor 必须是可信非空身份");
  if (opts.importance !== undefined && (typeof opts.importance !== "number" || !Number.isFinite(opts.importance) || opts.importance < 1 || opts.importance > 5)) throw new GraphError("importance 必须为 1-5 数字");
  if (opts.source_goal !== undefined) { validateMemoryText(opts.source_goal, "source_goal"); }
  // g-445：source_ref 是迁移来源键（可选）。校验与 text 同规（非空、无控制字符、无凭据），
  // 但不设长度上限、不作为第二条记忆通道。
  if (opts.source_ref !== undefined) { validateMemoryText(opts.source_ref, "source_ref"); }
  const text = validateMemoryText(opts.text, "text");
  // 铁律：常驻记忆单条硬上限 200 字（不动）；按需记忆单条硬上限见 MEMORY_LIMITS.on_demand
  if (opts.scope === "standing" && [...text].length > MEMORY_LIMITS.standing) {
    throw new GraphError(`常驻记忆 (standing) 每条文字硬上限为 ${MEMORY_LIMITS.standing} 字符（当前 ${[...text].length} 字），请精炼后写入`);
  } else if ([...text].length > MEMORY_LIMITS.on_demand) {
    throw new GraphError(`记忆内容每条上限 ${MEMORY_LIMITS.on_demand} 字符（当前 ${[...text].length} 字）`);
  }
}

export interface AddMemoryOptions {
  kind: "project" | "user";
  scope?: "standing" | "on_demand";
  text: string;
  importance?: number;
  source_goal?: string;
  /** g-445：迁移来源键（可选）。同一 source_ref 的重复 add 幂等（返回原条目、不追加事件）。 */
  source_ref?: string;
  actor?: string;
}

/** g-445：addMemory 的返回值。`deduped`/`skipped` 表示**未追加事件**的幂等命中。 */
export interface AddMemoryResult {
  id: string;
  entry: MemoryEntry;
  /** 同 source_ref 的历史 added 命中：未追加事件（同输入重试 / 已修订 / 已撤回）。 */
  deduped?: boolean;
  /** 该来源条目已被 remove：明确跳过、不复活（`entry` 为该条目被撤回前的最后状态）。 */
  skipped?: boolean;
  source_ref?: string;
  reason?: string;
}

export interface ReplaceMemoryOptions {
  old: string;
  text: string;
  kind?: "project" | "user";
  scope?: "standing" | "on_demand";
  importance?: number;
  source_goal?: string;
  actor?: string;
}

export interface RemoveMemoryOptions {
  old: string;
  reason?: string;
  actor?: string;
}

export interface RecallMemoryOptions {
  query?: string;
  kind?: "project" | "user";
  scope?: "standing" | "on_demand";
  limit?: number;
  actor?: string;
}

/** 查找匹配 target 片段的唯一条目。匹配多条或 0 条时抛 GraphError。 */
function findUniqueMemoryEntry(entries: MemoryEntry[], target: string): MemoryEntry {
  const needle = target.trim().toLowerCase();
  if (!needle) throw new GraphError("定位片段不能为空");

  // 1. 精确 ID 匹配
  const byId = entries.find((e) => e.id === target.trim());
  if (byId) return byId;

  // 2. 包含匹配
  const matches = entries.filter((e) => e.text.toLowerCase().includes(needle));
  if (matches.length === 0) {
    throw new GraphError(`未找到匹配片段的记忆条目: "${target}"`);
  }
  if (matches.length > 1) {
    throw new GraphError(
      `定位片段不唯一，匹配到 ${matches.length} 条记忆: ${matches.map((m) => `[${m.id}] ${m.text.slice(0, 30)}...`).join(", ")}，请提供更长或更精确的唯一片段`,
    );
  }
  return matches[0];
}

/** g-445：source_ref 迁移幂等判定（必须在 memory 锁内调用）。
 *
 *  判定依据是**历史 `memory.added` 事件**（而非活跃投影）：旧 md 文档迁移是「一次性、明确触发」的
 *  动作，重跑同一份迁移不得重复导入。四种结局：
 *   - 已有同来源 added，且该条目仍在活跃投影中、输入与原始 added 一致（或与当前内容一致）
 *     ⇒ 返回原 ID，**不追加事件**；若期间发生过 `replace`，保留后续修订（`entry` 为当前状态）；
 *   - 已有同来源 added，但该条目已被 `memory.removed` ⇒ 明确跳过、**不复活**；
 *   - 已有同来源 added，但输入既不同于原始 added 也不同于当前内容 ⇒ **明确冲突**（抛错，不自动替换）；
 *   - 无历史 added ⇒ 返回 null，调用方照常追加。
 *
 *  **owner 隔离（review F1）**：`kind:"user"` 的条目按 owner 隔离（与 recall/replace/remove 同口径
 *  `owner === actor`）。因此幂等键对 user 类历史条目**只对其 owner 可见**——
 *  他人 source_ref 命中一律按**无命中**处理（该 actor 写入自己的新条目），
 *  既不回传他人 ID/正文，也不因冲突报错回显他人条目 ID。project 类（workspace 全局）语义不变：
 *  仍以 source_ref 为全局面幂等键（任何 actor 都命中同一条目）。
 *
 *  引擎**不读旧 md、不调 LLM、不截断/拆条**：摘要由主管显式确认后作为 `text` 传入。 */
function idempotentSourceRefHit(
  root: string,
  sourceRef: string,
  actor: string,
  input: { kind: MemoryKind; scope: MemoryScope; text: string },
): AddMemoryResult | null {
  const events = readMemoryEvents(root);
  const priorAdd = events.find((e) => {
    if (e.event !== "memory.added" || e.details?.source_ref !== sourceRef || typeof e.details?.id !== "string") return false;
    // user 类：仅 owner（= added 事件的 actor）可见；不匹配 ⇒ 本条不可用，继续找下一条同来源 added
    if (e.details?.kind === "user") return e.actor === actor;
    return true; // project 类：既有语义逐字不变
  });
  if (!priorAdd) return null;
  const id = priorAdd.details.id as string;

  const current = replayMemory(events).find((e) => e.id === id);
  if (!current) {
    // 历史 added 的条目已不在活跃投影中 ⇒ 已被 remove（撤回不得复活）。
    const lastKnown = replayMemory(events.filter((e) => !(e.event === "memory.removed" && e.details?.id === id)))
      .find((e) => e.id === id);
    if (!lastKnown) throw new GraphError(`来源 ${sourceRef} 的历史 memory.added 事件缺少可重放内容（memory.jsonl 可能损坏）`);
    return {
      id,
      entry: lastKnown,
      deduped: true,
      skipped: true,
      source_ref: sourceRef,
      reason: "该来源的条目已被撤回（memory.removed），同来源迁移重试明确跳过、不复活",
    };
  }

  const originalKind: MemoryKind = priorAdd.details?.kind === "user" ? "user" : "project";
  const originalScope: MemoryScope = priorAdd.details?.scope === "standing" ? "standing" : "on_demand";
  const sameAsOriginal = priorAdd.details?.text === input.text && originalKind === input.kind && originalScope === input.scope;
  const sameAsActive = current.text === input.text && current.kind === input.kind;
  if (sameAsOriginal || sameAsActive) {
    const wasReplaced = events.some((e) => e.event === "memory.replaced" && e.details?.id === id);
    return {
      id,
      entry: current,
      deduped: true,
      source_ref: sourceRef,
      reason: wasReplaced ? "同来源条目已存在且后续修订保留（未追加事件）" : "同来源条目已存在（未追加事件）",
    };
  }
  throw new GraphError(
    `来源 ${sourceRef} 已登记不同内容的记忆条目 [${id}]：同来源不同输入属冲突，不自动替换（如需修订请显式 graph_memory_replace）`,
  );
}

/** 1. 新增记忆（graph_memory_add）：事件先行，落 .dsh-graph/memory/memory.jsonl。
 *  g-445：带 `source_ref` 时为幂等迁移入口（同来源重试不重复追加，见 `idempotentSourceRefHit`）。 */
function addMemoryUnlocked(root: string, opts: AddMemoryOptions): AddMemoryResult {
  const text = validateMemoryText(opts.text, "text");
  const kind: MemoryKind = opts.kind;
  if (opts.source_goal !== undefined) findGoalFile(root, validateMemoryText(opts.source_goal, "source_goal"));
  const actor = opts.actor ?? (kind === "project" ? "core" : "");
  if (!actor) throw new GraphError("user memory 必须由可信 actor 创建");
  const scope: MemoryScope = opts.scope === "standing" ? "standing" : "on_demand";
  const sourceRef = opts.source_ref !== undefined ? validateMemoryText(opts.source_ref, "source_ref") : undefined;

  if (sourceRef !== undefined) {
    // actor 参与幂等判定：user 类条目按 owner 隔离，他人同 source_ref 一律按无命中处理（review F1）
    const hit = idempotentSourceRefHit(root, sourceRef, actor, { kind, scope, text });
    if (hit) return hit;
  }

  const id = `mem-${randomUUID().slice(0, 8)}`;
  const ts = nowIso();

  const entry: MemoryEntry = {
    id,
    kind,
    scope,
    created_by: actor,
    text,
    importance: typeof opts.importance === "number" ? opts.importance : undefined,
    source_goal: typeof opts.source_goal === "string" && opts.source_goal.trim() ? opts.source_goal.trim() : undefined,
    source_ref: sourceRef,
    created_at: ts,
    updated_at: ts,
  };
  if (kind === "user") Object.defineProperty(entry, "owner", { value: actor, enumerable: false, writable: true });

  appendMemoryEvent(root, {
    actor,
    event: "memory.added",
    details: {
      id: entry.id,
      kind: entry.kind,
      scope: entry.scope,
      created_by: actor,
      text: entry.text,
      importance: entry.importance,
      source_goal: entry.source_goal,
      source_ref: entry.source_ref,
      created_at: entry.created_at,
      updated_at: entry.updated_at,
    },
  });

  return { id, entry, source_ref: sourceRef };
}

export function addMemory(root: string, opts: AddMemoryOptions): AddMemoryResult {
  validateMemoryInput(opts);
  // 幂等判定必须与追加处于**同一 memory 锁**内（历史 added 的读取不能被并发写入穿插）。
  return withMemoryLock(root, () => addMemoryUnlocked(root, opts));
}

/** 2. 修正/合并已有条目（graph_memory_replace）：用短唯一 old 片段定位 */
function replaceMemoryUnlocked(
  root: string,
  opts: ReplaceMemoryOptions,
): { id: string; entry: MemoryEntry } {
  validateMemoryInput({ ...opts, kind: opts.kind ?? "project" }, true);
  const text = validateMemoryText(opts.text, "text");
  const oldSnippet = validateMemoryText(opts.old, "old");
  if (!oldSnippet) throw new GraphError("用于定位旧记忆的 old 片段不能为空");

  const events = readMemoryEvents(root);
  const entries = replayMemory(events);
  const target = findUniqueMemoryEntry(entries, oldSnippet);

  const actor = opts.actor ?? "";
  if (!actor) throw new GraphError("replace 必须由可信 actor 执行");
  if (target.kind === "user" && target.owner !== actor) throw new GraphError("无权修改该 user memory");
  const ts = nowIso();
  if (opts.kind !== undefined && opts.kind !== target.kind) throw new GraphError("不允许跨 kind/owner 修改 memory");
  const kind = target.kind;
  const importance = typeof opts.importance === "number" ? opts.importance : target.importance;
  const source_goal =
    opts.source_goal !== undefined
      ? validateMemoryText(opts.source_goal, "source_goal")
      : target.source_goal;
  if (source_goal !== undefined) findGoalFile(root, source_goal);

  const scope = opts.scope !== undefined ? opts.scope : (target.scope ?? "on_demand");
  const updatedEntry: MemoryEntry = {
    id: target.id,
    kind,
    scope,
    created_by: target.created_by ?? actor,
    text,
    importance,
    source_goal,
    // g-445：修订不丢来源——replace 原样保留 source_ref（迁移可追溯）
    source_ref: target.source_ref,
    created_at: target.created_at,
    updated_at: ts,
  };
  if (target.kind === "user" && target.owner) Object.defineProperty(updatedEntry, "owner", { value: target.owner, enumerable: false, writable: true });

  appendMemoryEvent(root, {
    actor,
    event: "memory.replaced",
    details: {
      id: target.id,
      old_snippet: oldSnippet,
      kind: updatedEntry.kind,
      scope: updatedEntry.scope,
      created_by: updatedEntry.created_by,
      text: updatedEntry.text,
      importance: updatedEntry.importance,
      source_goal: updatedEntry.source_goal,
      source_ref: updatedEntry.source_ref,
      owner: updatedEntry.owner,
      updated_at: updatedEntry.updated_at,
    },
  });

  return { id: target.id, entry: updatedEntry };
}

export function replaceMemory(root: string, opts: ReplaceMemoryOptions): { id: string; entry: MemoryEntry } {
  return withMemoryLock(root, () => replaceMemoryUnlocked(root, opts));
}

/** 3. 删除记忆（graph_memory_remove）：仅明确撤回/证实过时后才删 */
function removeMemoryUnlocked(
  root: string,
  opts: RemoveMemoryOptions,
): { id: string; removed: MemoryEntry } {
  const oldSnippet = validateMemoryText(opts.old, "old");
  const reason = validateMemoryText(opts.reason, "reason");

  const events = readMemoryEvents(root);
  const entries = replayMemory(events);
  const target = findUniqueMemoryEntry(entries, oldSnippet);

  const actor = opts.actor ?? "";
  if (!actor) throw new GraphError("remove 必须由可信 actor 执行");
  if (target.kind === "user" && target.owner !== actor) throw new GraphError("无权删除该 user memory");

  appendMemoryEvent(root, {
    actor,
    event: "memory.removed",
    details: {
      id: target.id,
      old_snippet: oldSnippet,
      reason,
    },
  });

  return { id: target.id, removed: target };
}

export function removeMemory(root: string, opts: RemoveMemoryOptions): { id: string; removed: MemoryEntry } {
  return withMemoryLock(root, () => removeMemoryUnlocked(root, opts));
}

/** 4. 读取全部存活记忆 */
export function readMemory(root: string): MemoryEntry[] {
  const events = readMemoryEvents(root);
  return replayMemory(events);
}

/** 5. 按关键词检索返回匹配条目（graph_memory_recall） */
export function recallMemory(
  root: string,
  opts?: RecallMemoryOptions,
): { total: number; matches: MemoryEntry[] } {
  const entries = readMemory(root);
  // Project facts are shared; user facts are private to their creating actor.
  // g-252：`kind:"user"` 需 opts.actor 非空**且** owner 精确匹配才放行 ⇒ 无 actor 的调用
  // （如 host 固定植入章节）看不到任何 user 条目。这是 owner 隔离的**有意**行为，不是缺陷：
  // user 常驻记忆在无身份路径上等价「仅按需 recall」。要按 actor 注入必须提供可信身份，
  // 且缓存/渲染键必须含该身份，否则会跨 actor 泄漏。
  let filtered = entries.filter((e) => e.kind === "project" || (e.kind === "user" && !!opts?.actor && e.owner === opts.actor));

  if (opts?.kind) {
    filtered = filtered.filter((e) => e.kind === opts.kind);
  }
  if (opts?.scope) {
    filtered = filtered.filter((e) => (e.scope ?? "on_demand") === opts.scope);
  }

  const query = (opts?.query ?? "").trim().toLowerCase();
  if (query) {
    const tokens = query.split(/\s+/).filter(Boolean);
    filtered = filtered.filter((e) => {
      const haystack = `${e.text} ${e.kind} ${e.source_goal ?? ""} ${e.source_ref ?? ""}`.toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }

  // 排序：按 importance（高到低）优先，再按 updated_at 倒序
  filtered.sort((a, b) => {
    const impA = a.importance ?? 0;
    const impB = b.importance ?? 0;
    if (impA !== impB) return impB - impA;
    return b.updated_at.localeCompare(a.updated_at);
  });

  const limit = opts?.limit && opts.limit > 0 ? opts.limit : filtered.length;
  const result = filtered.slice(0, limit);

  return {
    total: filtered.length,
    matches: result,
  };
}

