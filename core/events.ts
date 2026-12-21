/** 事件流：events.jsonl 是全部状态的唯一真相源（R-02）。 */

import { appendFileSync, readFileSync, existsSync, mkdirSync, openSync, writeSync, fsyncSync, closeSync, unlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { invalidate as invalidateBoardCache } from "./cache-state.ts";
import { STATUSES } from "./machine.ts";
import { isProcessAlive, syncDirectorySafely } from "./platform.ts";

export interface GraphEvent {
  ts: string;
  actor: string;
  event: string;
  goal?: string;
  details: Record<string, any>;
}

export function nowIso(): string {
  // 本地时区 ISO（含偏移），与历史手写事件（+08:00）保持一致
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const mm = String(Math.abs(off) % 60).padStart(2, "0");
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${hh}:${mm}`
  );
}

/** 毫秒精度 nowIso：boardProjection 的 generated_at 使用它（g-171），
 *  与 updated_at（goal.md mtimeMs，毫秒级）同秒比较时不会被秒级截断产生负 age。 */
export function nowIsoMs(): string {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const mm = String(Math.abs(off) % 60).padStart(2, "0");
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `.${String(d.getMilliseconds()).padStart(3, "0")}${sign}${hh}:${mm}`
  );
}

export function appendEvent(
  root: string,
  ev: Omit<GraphEvent, "ts"> & { ts?: string },
): GraphEvent {
  const rec: GraphEvent = { ts: ev.ts ?? nowIso(), ...ev } as GraphEvent;
  appendFileSync(
    join(root, "events.jsonl"),
    JSON.stringify(rec) + "\n",
    "utf8",
  );
  readEventsCache.delete(root);
  try {
    invalidateBoardCache(root);
  } catch {
    /* 忽略缓存失效失败 */
  }
  return rec;
}

/**
 * 读取事件流（**坏行跳过**，不抛错）。g-667：此前任何一行非法 JSON 都直接 throw，调用方
 * （`boardPayload`、`readSupervisorStatus*`、纸条历史）只能整体降级为空 —— 一行坏数据就会让
 * 主管状态栏与纸条面板整块消失。现口径（与纸条设计 §10 的「坏行/截断末行」一致）：
 *
 *   · 非 JSON 行、缺 `event|actor` 的行 ⇒ **跳过**（附行号写 stderr 诊断，不落事件、不写盘）；
 *   · 末行是不完整 JSON（进程被杀/磁盘满时写了一半）⇒ 同样跳过，不当作致命错误；
 *   · 文件不存在 ⇒ 空数组；**空文件** ⇒ 空数组；文件为非法 UTF-8 ⇒ 按替换字符解码后逐行处理。
 *
 * 跳过计数只供诊断（`readEventsSkipped()`），绝不冒充事件或写入磁盘。
 */
const readEventsSkippedLines = new Map<string, number>();

/**
 * 进程内事件流缓存（g-730）：按 events.jsonl 的 stat 指纹失效（dev/ino/size/mtimeNs/ctimeNs）。
 * 看板/版本/backlog/goalDetail/care 一次读取会多次调用 readEvents；文件未变时复用解析结果，
 * 文件被追加/改写/删除/重建后指纹变化立即重新读取（不引入持久化缓存文件）。
 * 读出的是数组浅拷贝：调用方对数组的 reverse/sort 等操作不会污染缓存。
 */
const readEventsCache = new Map<string, { fingerprint: string; events: GraphEvent[]; skipped: number }>();

function eventsFileFingerprint(file: string): string | null {
  try {
    const st = statSync(file, { bigint: true });
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return null;
  }
}

/** 上次 `readEvents` 跳过（坏行 + 不完整末行）的行数；测试与诊断用，无副作用。 */
export function readEventsSkipped(root: string): number {
  return readEventsSkippedLines.get(root) ?? 0;
}

/**
 * 事件流是否**存在不可解析的行**（坏行 / 被截断的末行）。`readEvents` 不再为此抛错，调用方可以：
 *   · 普通读取路径（看板投影、状态栏、纸条历史）⇒ 继续用已解析的事件（一次脏数据不该让整块消失）；
 *   · **需要 fail-closed 的判定**（care 调度、状态机派生、执行派发）⇒ 发现脏数据就按「事件流不可信」
 *     处理（例如不投递巡检、不推进 revision）。
 * 判定与 `readEvents` 共用同一份解析（`readEventsSkipped`），不存在第二套口径。
 */
export function readEventsCorrupted(root: string): boolean {
  try {
    readEvents(root);
  } catch {
    return true;
  }
  return readEventsSkipped(root) > 0;
}

export function readEvents(root: string): GraphEvent[] {
  const file = join(root, "events.jsonl");
  const fingerprint = eventsFileFingerprint(file);
  if (fingerprint !== null) {
    const cached = readEventsCache.get(root);
    if (cached && cached.fingerprint === fingerprint) {
      if (cached.skipped) readEventsSkippedLines.set(root, cached.skipped);
      else readEventsSkippedLines.delete(root);
      return cached.events.slice();
    }
  }
  readEventsSkippedLines.delete(root);
  if (fingerprint === null) {
    readEventsCache.delete(root);
    return [];
  }
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // 读失败（权限/竞态）不得把调用方打成 500：按「暂无事件」处理，诊断留在 stderr。
    readEventsCache.delete(root);
    try { process.stderr.write(`[events] events.jsonl unreadable: ${file}\n`); } catch { /* 忽略 */ }
    return [];
  }
  const out: GraphEvent[] = [];
  let skipped = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec: GraphEvent;
    try {
      rec = JSON.parse(line);
    } catch {
      skipped += 1;
      try { process.stderr.write(`[events] skip malformed line ${i + 1}: ${file}\n`); } catch { /* 忽略 */ }
      continue;
    }
    if (!rec || typeof rec !== "object" || !rec.event || !rec.actor) {
      skipped += 1;
      try { process.stderr.write(`[events] skip line ${i + 1} without event/actor: ${file}\n`); } catch { /* 忽略 */ }
      continue;
    }
    // `details` 归一为对象（历史手写事件可能省略该键）：下游一律 `?.` 读，此处只为形态稳定。
    if (!rec.details || typeof rec.details !== "object" || Array.isArray(rec.details)) rec.details = {};
    out.push(rec);
  }
  if (skipped) readEventsSkippedLines.set(root, skipped);
  readEventsCache.set(root, { fingerprint, events: out, skipped });
  return out.slice();
}

/**
 * 从事件流重建各版本泳道最终状态：
 * version.created → 存活；version.renamed → slug 变更；version.deleted → 删除。
 * version.released → 状态 released；version.status_changed → 状态切换（g-135）。
 * 返回 Map<slug, { alive, meta }>，其中 alive=false 表示已删除。
 */
export function replayVersionLanes(events: GraphEvent[]): Map<string, { alive: boolean; meta: Record<string, any> }> {
  const lanes = new Map<string, { alive: boolean; meta: Record<string, any> }>();
  for (const ev of events) {
    if (ev.event === "version.created") {
      const slug = ev.details?.version;
      if (!slug) continue;
      lanes.set(slug, {
        alive: true,
        meta: {
          id: ev.details.version_id ?? null,
          name: ev.details.name ?? slug,
          status: ev.details.status ?? "planning",
          created_at: ev.details.created_at ?? ev.ts,
        },
      });
    } else if (ev.event === "version.renamed") {
      const oldSlug = ev.details?.old_slug;
      const newSlug = ev.details?.new_slug;
      if (!oldSlug || !newSlug) continue;
      const existing = lanes.get(oldSlug);
      if (existing && existing.alive) {
        lanes.delete(oldSlug);
        lanes.set(newSlug, {
          alive: true,
          meta: {
            ...existing.meta,
            name: ev.details.new_name ?? existing.meta.name,
          },
        });
      }
    } else if (ev.event === "version.deleted") {
      const slug = ev.details?.version;
      if (!slug) continue;
      const existing = lanes.get(slug);
      if (existing) {
        lanes.set(slug, { ...existing, alive: false });
      }
    } else if (ev.event === "version.released") {
      // g-135：版本发布事件 → 状态设为 released
      const slug = ev.details?.version;
      if (!slug) continue;
      const existing = lanes.get(slug);
      if (existing && existing.alive) {
        lanes.set(slug, {
          alive: true,
          meta: { ...existing.meta, status: "released" },
        });
      }
    } else if (ev.event === "version.status_changed") {
      // g-135：版本状态切换事件（如 working → active）
      const slug = ev.details?.version;
      if (!slug) continue;
      const existing = lanes.get(slug);
      if (existing && existing.alive) {
        lanes.set(slug, {
          alive: true,
          meta: { ...existing.meta, status: ev.details.new_status ?? existing.meta.status },
        });
      }
    }
  }
  return lanes;
}

/**
 * 从事件流重建各目标状态：
 * goal.created → draft（无 version）或 planning（有 version）；
 * goal.planned 在 draft 时 → planning；goal.transition → details.to。
 * （goal.planned 视为 planning 阶段的隐式进入，覆盖规划期未显式迁移的补记场景。）
 * g-140：goal.deleted 为终态——replay 时标记已删除目标，后续事件忽略。
 */
export function replayStatuses(events: GraphEvent[]): Map<string, string> {
  const statuses = new Map<string, string>();
  for (const ev of events) {
    if (!ev.goal) continue;
    // g-140：已删除目标不再响应任何事件
    if (statuses.get(ev.goal) === "deleted") continue;
    if (ev.event === "goal.created") {
      // g-137：带 version → 初始状态 planning；不带 version → draft
      const hasVersion = ev.details?.version != null;
      statuses.set(ev.goal, hasVersion ? "planning" : "draft");
    }
    if (ev.event === "goal.planned" && statuses.get(ev.goal) === "draft") {
      statuses.set(ev.goal, "planning");
    }
    if (
      ev.event === "goal.transition" &&
      typeof ev.details?.to === "string" &&
      (STATUSES as readonly string[]).includes(ev.details.to)
    ) {
      statuses.set(ev.goal, ev.details.to);
    }
    // g-138：goal.postponed 回到 backlog → draft
    if (ev.event === "goal.postponed") {
      statuses.set(ev.goal, "draft");
    }
    // g-140：goal.deleted 终态
    if (ev.event === "goal.deleted") {
      statuses.set(ev.goal, "deleted");
    }
  }
  return statuses;
}

export type MemoryKind = "project" | "user";
export type MemoryScope = "standing" | "on_demand";

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  scope?: MemoryScope; // default: "on_demand"
  /** Internal ACL owner; non-enumerable in returned JSON. */
  owner?: string;
  /** Actor who created this memory (distinguishes human authorization vs agent self-statement). */
  created_by?: string;
  text: string;
  importance?: number;
  source_goal?: string;
  /** g-445：迁移来源引用（如旧 `memory/long-term/*.md` 路径 + 单元标识）。
   *  仅作可追溯的**来源键**，不是第二条记忆通道；提供它时 `graph_memory_add` 以同一
   *  `source_ref` 为幂等键（同来源重试不重复追加，见 `core/ops.ts`）。 */
  source_ref?: string;
  created_at: string;
  updated_at: string;
}

/** Serialize writers per graph root. mkdir is an atomic lock/CAS; the append is fsync'd. */
export function withMemoryLock<T>(root: string, fn: () => T): T {
  const memDir = join(root, "memory");
  mkdirSync(memDir, { recursive: true });
  const lock = join(memDir, ".memory.lock");
  let fd = -1;
  for (let i = 0; i < 600; i++) {
    try {
      fd = openSync(lock, "wx");
      const lease = JSON.stringify({ pid: process.pid, owner: `${process.pid}:${Date.now()}`, expires: Date.now() + 30_000 });
      writeSync(fd, lease, undefined, "utf8"); fsyncSync(fd); break;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      try {
        const lease = JSON.parse(readFileSync(lock, "utf8"));
        let alive = true;
        try {
          alive = isProcessAlive(Number(lease.pid));
        } catch {
          alive = true; // 出错保守判存活，避免在 Windows 权限异常时误抢锁
        }
        if (!alive && Number(lease.expires) < Date.now()) { unlinkSync(lock); continue; }
      } catch {}
      const wait = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(wait, 0, 0, 5);
    }
  }
  if (fd < 0) throw new Error("memory lock timeout");
  try { return fn(); } finally { closeSync(fd); try { unlinkSync(lock); } catch {} }
}

export function appendMemoryEvent(
  root: string,
  ev: Omit<GraphEvent, "ts"> & { ts?: string },
): GraphEvent {
  const rec: GraphEvent = { ts: ev.ts ?? nowIso(), ...ev } as GraphEvent;
  const memDir = join(root, "memory");
  mkdirSync(memDir, { recursive: true });
  const fd = openSync(join(memDir, "memory.jsonl"), "a");
  try {
    writeSync(fd, JSON.stringify(rec) + "\n", undefined, "utf8"); fsyncSync(fd);
    syncDirectorySafely(memDir);
  } finally { closeSync(fd); }
  return rec;
}

export function readMemoryEvents(root: string): GraphEvent[] {
  const file = join(root, "memory", "memory.jsonl");
  if (!existsSync(file)) return [];
  const out: GraphEvent[] = [];
  const lines = readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec: GraphEvent;
    try {
      rec = JSON.parse(line);
    } catch {
      // 容错损坏行（损坏行不中断整体读取与重放）
      continue;
    }
    if (!rec || typeof rec !== "object" || Array.isArray(rec) || typeof rec.event !== "string" || typeof rec.actor !== "string") {
      continue;
    }
    out.push(rec);
  }
  return out;
}

export function memoryDiagnostics(root: string): string[] {
  const file = join(root, "memory", "memory.jsonl"); if (!existsSync(file)) return [];
  const out: string[] = [];
  for (const [i, raw] of readFileSync(file, "utf8").split("\n").entries()) {
    const line = raw.trim(); if (!line) continue;
    try {
      const rec = JSON.parse(line);
      if (!rec || typeof rec !== "object" || Array.isArray(rec) || typeof rec.event !== "string" || typeof rec.actor !== "string") out.push(`memory.jsonl 第 ${i + 1} 行 schema 非法`);
      else if (!["memory.added", "memory.replaced", "memory.removed"].includes(rec.event)) out.push(`memory.jsonl 第 ${i + 1} 行事件类型非法`);
    } catch { out.push(`memory.jsonl 第 ${i + 1} 行不是合法 JSON`); }
  }
  return out;
}

export function replayMemory(events: GraphEvent[]): MemoryEntry[] {
  const entries = new Map<string, MemoryEntry>();
  for (const ev of events) {
    if (ev.event === "memory.added") {
      const id = ev.details?.id;
      const text = ev.details?.text;
      const kind = ev.details?.kind === "user" ? "user" : "project";
      const scope: MemoryScope = ev.details?.scope === "standing" ? "standing" : "on_demand";
      const created_by = typeof ev.details?.created_by === "string" ? ev.details.created_by : (ev.actor || undefined);
      if (!id || typeof text !== "string") continue;
      const entry: MemoryEntry = {
        id,
        kind,
        scope,
        created_by,
        text,
        importance: typeof ev.details?.importance === "number" ? ev.details.importance : undefined,
        source_goal: typeof ev.details?.source_goal === "string" ? ev.details.source_goal : undefined,
        source_ref: typeof ev.details?.source_ref === "string" ? ev.details.source_ref : undefined,
        created_at: ev.details?.created_at ?? ev.ts,
        updated_at: ev.details?.updated_at ?? ev.ts,
      };
      if (kind === "user") Object.defineProperty(entry, "owner", { value: ev.actor, enumerable: false, writable: true });
      entries.set(id, entry);
    } else if (ev.event === "memory.replaced") {
      const id = ev.details?.id;
      const text = ev.details?.text;
      if (!id || typeof text !== "string") continue;
      const existing = entries.get(id);
      if (existing) {
        const kind = ev.details?.kind === "user" || ev.details?.kind === "project" ? ev.details.kind : existing.kind;
        const scope = ev.details?.scope === "standing" || ev.details?.scope === "on_demand" ? ev.details.scope : (existing.scope ?? "on_demand");
        const created_by = existing.created_by ?? (typeof ev.details?.created_by === "string" ? ev.details.created_by : ev.actor);
        const updated: MemoryEntry = {
          id: existing.id, kind, scope, created_by, text,
          importance: typeof ev.details?.importance === "number" ? ev.details.importance : existing.importance,
          source_goal: typeof ev.details?.source_goal === "string" ? ev.details.source_goal : existing.source_goal,
          // g-445：replace 保留 source_ref（迁移来源可追溯，不因修订而丢失）
          source_ref: typeof ev.details?.source_ref === "string" ? ev.details.source_ref : existing.source_ref,
          created_at: existing.created_at,
          updated_at: ev.details?.updated_at ?? ev.ts,
        };
        const owner = existing.owner ?? (typeof ev.details?.owner === "string" ? ev.details.owner : undefined);
        if (kind === "user" && owner) Object.defineProperty(updated, "owner", { value: owner, enumerable: false, writable: true });
        entries.set(id, updated);
      }
    } else if (ev.event === "memory.removed") {
      const id = ev.details?.id;
      if (!id) continue;
      entries.delete(id);
    }
  }
  return Array.from(entries.values());
}
