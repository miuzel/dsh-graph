/**
 * 关照（care）状态独立存储 + 旧 events 迁移（g-759）。
 *
 * 背景：宿主此前把每次 `care.*` 事件都带上整份 `details.care_state`（dormant/runs/inspections
 * 全量），实测占 events.jsonl 约 86%。本模块只做**关怀载荷治理**，不做通用事件分片：
 *   - 新格式：`events.jsonl` 的 `care.*` 事件不再内联整份快照，只留轻量变化事实 +
 *     有界摘要（`care_snapshot` 引用 `care/snapshots/<sha256>.json`，以及只读投影所需的
 *     `care_state` 摘要：version/root/supervisor/tasks 的锁字段/dormant 的锁字段）。
 *   - 完整状态保存为**内容寻址**快照文件（相同状态只存一份，写入有界），`care/` 小索引
 *     （`state.json`）记录最新引用、迁移标记与已结束历史清理标记。
 *   - 兼容：旧事件（含内联 `care_state`）照常读；读侧「最后一条快照」取**事件流顺序中
 *     最后一个**可用来源（内联旧快照或 `care_snapshot` 引用），新旧格式混合时自然以事件顺序为准。
 *   - 迁移：dry-run / 执行 / 回滚；先完整备份并核对 SHA-256，再原子提交；幂等；
 *     失败保持原 events.jsonl 可读（临时文件不覆盖原文件）。
 *   - 只读、无语义变化：非 care 事件行逐字节原样保留（顺序/ID/下标不变），不拆评论。
 */
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isProcessAlive, replaceFileAtomic, syncDirectorySafely } from "./platform.ts";

/** 每 workspace 的 care 存储子目录。 */
export const CARE_STORE_DIR = "care";
export const CARE_SNAPSHOT_DIR = "snapshots";
export const CARE_STATE_FILE = "state.json";
export const CARE_LOCK_FILE = ".migrate.lock";
export const CARE_BACKUP_DIR = "backups";
export const CARE_STATE_VERSION_INDEX = 1;
export const CARE_STATE_VERSION_SNAPSHOT = 1;
/** 兼容旧 `core/decisions.ts` 用 `state.version === 1` 判合法。 */
export const CARE_SNAPSHOT_REF = "care_snapshot";
export const CARE_STATE_SUMMARY_VERSION = 1;
export const CARE_OLDEST_KEEP_LIMIT = 200; // 未清理时仍只受有界快照约束（见 pruneCareSnapshots）

export interface CareStoreState {
  version: number;
  updated_at: string;
  /** 当前被事件流引用的最新快照内容哈希（null = 尚未引用）。 */
  latest_snapshot: string | null;
  /** 当前最新快照对应的 care 事件在 events.jsonl 中的 0 基位置（信息性，可重建）。 */
  latest_event_index: number | null;
  /** 最近一次迁移的审计记录（不含敏感内容）。 */
  migration: {
    id: string;
    at: string;
    events_event_count: number;
    care_events: number;
    rewritten: number;
    already_new: number;
    stray_care_state: number;
    snapshots_added: number;
    bytes_before: number;
    bytes_after: number;
    /** 迁移提交后 events.jsonl 的 sha256（rollback 用它判断迁移后是否追加/改动了事件）。 */
    events_sha256?: string;
  } | null;
  /** 旧内联载荷备份记录（restore 时用）。 */
  backup: { file: string; sha256: string; events_bytes: number } | null;
  /** 已结束关照历史清理记录（moved 快照目录 + 计数；读侧据此忽略这些快照）。 */
  pruned: { at: string; moved: number; kept: number; dir: string | null } | null;
  /** 被清理移入 archive 的快照哈希（rollback 不得恢复这些已清理快照，避免读侧旧内联引用复活）。 */
  pruned_hashes?: string[] | null;
  /**
   * 已存快照的首次取证时间（sha256 → ISO）。用于 `--prune` 判断「已结束历史」的年龄：
   * 旧内联 care_state 从快照内容不好可靠推断结束时间（各字段含义不同），用首次见到的
   * 时间作保守下界——快照只是历史引用、无活跃任务时才可能进入清理候选。
   */
  snapshot_first_seen?: Record<string, string> | null;
}

const CARE_LOCK_TIMEOUT_MS = 5000;
const CARE_LOCK_STALE_MS = 120_000;

export class CareStoreError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "CareStoreError";
  }
}

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function careStoreDir(root: string): string {
  return join(root, CARE_STORE_DIR);
}
export function careSnapshotsDir(root: string): string {
  return join(root, CARE_STORE_DIR, CARE_SNAPSHOT_DIR);
}
export function careStatePath(root: string): string {
  return join(root, CARE_STORE_DIR, CARE_STATE_FILE);
}
export function careSnapshotPath(root: string, hash: string): string {
  return join(root, CARE_STORE_DIR, CARE_SNAPSHOT_DIR, `${hash}.json`);
}
export function careBackupPath(root: string, file: string): string {
  return join(root, CARE_STORE_DIR, CARE_BACKUP_DIR, file);
}

function isObj(v: unknown): v is Record<string, any> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** 读 care 索引（缺失/损坏 ⇒ null；只读，不写盘）。 */
export function readCareStoreState(root: string): CareStoreState | null {
  const file = careStatePath(root);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!isObj(raw) || raw.version !== CARE_STATE_VERSION_INDEX) return null;
    return raw as CareStoreState;
  } catch {
    return null;
  }
}

/** 原子写 care 索引（临时文件 + fsync + 替换 + 目录 fsync）。 */
export function writeCareStoreState(root: string, state: CareStoreState): void {
  const dir = careStoreDir(root);
  mkdirSync(dir, { recursive: true });
  const file = careStatePath(root);
  const tmp = join(dir, `.state-${process.pid}-${Date.now()}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(tmp, "w");
    writeFileSync(fd, JSON.stringify(state, null, 2) + "\n", "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    replaceFileAtomic(tmp, file);
    syncDirectorySafely(dir);
  } catch (e) {
    if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

/** 按内容哈希写快照（同内容幂等，不覆盖；目标路径永不存在半文件）。 */
export function storeCareSnapshot(root: string, state: unknown): { hash: string; path: string } {
  const text = JSON.stringify(state);
  const hash = sha256Hex(text);
  const dir = careSnapshotsDir(root);
  const file = careSnapshotPath(root, hash);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.snap-${process.pid}-${Date.now()}.tmp`);
    let fd: number | null = null;
    try {
      fd = openSync(tmp, "w");
      writeFileSync(fd, text, "utf8");
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      replaceFileAtomic(tmp, file);
      syncDirectorySafely(dir);
    } catch (e) {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
      try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw e;
    }
  }
  return { hash, path: file };
}

/** 读一个 care 快照（不存在/损坏/哈希不符 ⇒ null；只读）。 */
export function loadCareSnapshot(root: string, hash: string): Record<string, any> | null {
  if (!/^[0-9a-f]{64}$/.test(String(hash ?? ""))) return null;
  const file = careSnapshotPath(root, hash);
  try {
    const text = readFileSync(file, "utf8");
    if (sha256Hex(text) !== hash) return null;
    const raw = JSON.parse(text);
    return isObj(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** 列出 `care/snapshots/` 下的快照哈希（目录不存在 ⇒ 空）。 */
export function listCareSnapshots(root: string): string[] {
  const dir = careSnapshotsDir(root);
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir).filter((f) => /^[0-9a-f]{64}\.json$/.test(f)).map((f) => f.slice(0, 64)).sort();
  } catch {
    return [];
  }
}

/**
 * 从完整 care_state 生成有界轻量摘要（只读消费者所需字段）：
 *  - 调度/决策用：version/root/supervisor + tasks/dormant 的锁与计数 + group + 有界运行摘要；
 *  - 不放 runs/inspections 全文（完整内容在快照文件里，或旧内联 care_state 里）。
 * `tasks`/`dormant` 只取有界头（<= CARE_SUMMARY_TASK_LIMIT 条），防止摘要自身无界膨胀。
 */
export const CARE_SUMMARY_TASK_LIMIT = 200;
export function careStateSummary(state: unknown): Record<string, any> | null {
  if (!isObj(state)) return null;
  const briefTask = (t: unknown): Record<string, any> | null => {
    if (!isObj(t)) return null;
    // 恢复 loadCareState 同步读摘要所需的行为字段（!= 完整任务，完整对象仍只在快照文件）。
    const out: Record<string, any> = {
      child: typeof t.child === "string" ? t.child : null,
      attempt: typeof t.attempt === "string" ? t.attempt : null,
      goal: typeof t.goal === "string" ? t.goal : null,
      humanLocked: t.humanLocked === true,
    };
    if (t.humanReason === "no_response_limit" || t.humanReason === "no_progress_limit") out.humanReason = t.humanReason;
    for (const k of ["bindingVersion", "startedAt", "lastProgressAt", "stagnantRounds", "lastCareAt", "frozenRemainingMs", "scheduleDueAt", "remindersSent", "budgetBaseAt", "cooldownDueAt", "frozenCooldownRemainingMs", "signalCheckedAt", "signalDeferUntil", "signalUnknownStreak", "blockedQueuedAt", "runStartedAt", "lastObservedAt"]) {
      if (t[k] !== undefined && t[k] !== null) out[k] = t[k];
    }
    for (const k of ["humanLocked", "awaitingReply", "budgetCountdown", "runStartExact", "budgetHistoryTruncated", "budgetUnknownChangesTruncated", "budgetHistoryIncomplete"]) {
      if (t[k] === true) out[k] = true;
    }
    for (const k of ["lastProgressFingerprint", "budgetEffectiveSource", "runStartSource", "signalKind", "signalAnomaly", "signalSummary"]) {
      if (typeof t[k] === "string") out[k] = t[k];
    }
    if (Array.isArray(t.budgetHistory)) out.budgetHistory = t.budgetHistory;
    if (Array.isArray(t.budgetUnknownChanges)) out.budgetUnknownChanges = t.budgetUnknownChanges;
    return out;
  };
  const tasks = (Array.isArray(state.tasks) ? state.tasks : [])
    .map(briefTask).filter(Boolean).slice(0, CARE_SUMMARY_TASK_LIMIT);
  // dormant 全量保留：它只在空闲(无任务)时引用，是重启找回历史计数的唯一来源；有界裁剪会导致
  // 尾部冷却/预算丢失（g-759 实测）。仍受快照自身有界（trimDormant）约束。
  const dormantAll = Array.isArray(state.dormant) ? state.dormant : [];
  const dormant = dormantAll.map(briefTask).filter(Boolean);
  const summary: Record<string, any> = {
    version: CARE_STATE_SUMMARY_VERSION,
    root: typeof state.root === "string" ? state.root : null,
    supervisor: typeof state.supervisor === "string" ? state.supervisor : null,
    tasks,
    dormant,
    dormant_total: dormantAll.length,
    dormant_truncated: dormantAll.length > dormant.length,
  };
  if (isObj(state.group)) {
    const g = state.group;
    summary.group = {
      paused: g.paused === true,
      revision: Number.isFinite(Number(g.revision)) ? Number(g.revision) : 0,
      escalated: g.escalated === true,
    };
  }
  // 不携带 root 绝对路径以外的东西；root 由旧格式本就含（decisions.ts 用其一致性校验）。
  return summary;
}

/** 底部在跑（care 运行时）的「最新快照」来源类型。 */
export interface CareSnapshotSource {
  kind: "inline" | "stored";
  event: Record<string, any>;
  index: number;
  /** 仅 stored：引用的哈希与摘要。 */
  hash?: string;
  summary?: Record<string, any>;
}

/**
 * 从事件数组中取最后一条 care 快照来源（按事件流顺序；跳过没有快照的 care 事件）：
 *  - 旧格式：`details.care_state` 是 dict；
 *  - 新格式：`details.care_snapshot` 是 `{version, hash, summary}` 引用。
 * 二者混合时以**事件流位置**为准（迁移后位置靠后的新事件自然覆盖旧内联快照）。
 * 不考虑 care/state.json 的 pruned 目录（那是清理标记，调用方若需可自行过滤）。
 */
export function latestCareSnapshotSource(events: readonly unknown[]): CareSnapshotSource | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i] as Record<string, any> | null;
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) continue;
    if (!String(ev.event ?? "").startsWith("care.")) continue;
    const d = ev.details && typeof ev.details === "object" && !Array.isArray(ev.details) ? ev.details : null;
    if (!d) continue;
    const snap = d[CARE_SNAPSHOT_REF];
    if (isObj(snap) && typeof snap.hash === "string" && /^[0-9a-f]{64}$/.test(snap.hash)) {
      return { kind: "stored", event: ev, index: i, hash: snap.hash, summary: isObj(snap.summary) ? snap.summary : undefined };
    }
    const inline = d.care_state;
    if (isObj(inline)) return { kind: "inline", event: ev, index: i };
  }
  return null;
}

/** 读出某事件的完整 care_state（内联优先；stored 引用去快照目录读取；不可用 ⇒ null）。 */
export function eventCareState(root: string, ev: Record<string, any> | null | undefined): Record<string, any> | null {
  if (!ev || typeof ev !== "object") return null;
  const d = ev.details && typeof ev.details === "object" && !Array.isArray(ev.details) ? ev.details : null;
  if (!d) return null;
  if (isObj(d.care_state)) return d.care_state;
  const snap = d[CARE_SNAPSHOT_REF];
  if (isObj(snap) && typeof snap.hash === "string") return loadCareSnapshot(root, snap.hash);
  return null;
}

/**
 * 读侧：最新 care 快照的只读摘要（决策中心/增量视图共用口径，不读完整快照文件）。
 * 返回 `{ state, index, event, kind }`，其中 `state` 为完整形状的摘要（新格式）或
 * 原内联 `care_state`（旧格式，仍可为全量）；无快照 ⇒ null。
 * 这是 `decisions.ts` / `delta.ts` 的唯一入口，保证两处语义一致。
 */
export function latestCareStateView(events: readonly unknown[]): {
  state: Record<string, any> | null;
  index: number;
  event: Record<string, any>;
  kind: "inline" | "stored";
  malformed?: boolean;
  error?: string;
} | null {
  const src = latestCareSnapshotSource(events);
  if (!src) return null;
  if (src.kind === "inline") {
    return { state: src.event.details?.care_state ?? null, index: src.index, event: src.event, kind: "inline" };
  }
  // 新格式：摘要必须带 version/root（与旧 faded 快照同形）；缺字段按 malformed 暴露。
  const snap = src.event.details?.[CARE_SNAPSHOT_REF];
  if (!isObj(snap) || !isObj(snap.summary)) {
    return { state: null, index: src.index, event: src.event, kind: "stored", malformed: true, error: "care_snapshot_malformed" };
  }
  return { state: snap.summary, index: src.index, event: src.event, kind: "stored" };
}

// ===== 迁移与回滚 =====

export interface CareMigrateOptions {
  /** 内存/测试注入：迁移时的 now 与锁存活判断。 */
  now?: () => string;
  /** 自定义备份目录（默认 `care/backups`）。 */
  backupDir?: string;
  /** 测试注入：在提交 events.jsonl 前抛错（模拟提交失败）。 */
  failBeforeCommit?: (step: string) => void;
  /**
   * 测试注入：在读取 events.jsonl **之后、提交之前**调用一次；真实场景不需要（用于模拟
   * 另一个写者在迁移窗口内追加事件）。抛错即中止提交（commit_failed）。
   */
  simulateConcurrentAppend?: (root: string) => void;
}

export interface CareMigrateReport {
  ok: boolean;
  mode: "dry-run" | "apply" | "rollback";
  root: string;
  code?: string;
  error?: string;
  events_file_bytes_before: number;
  events_file_bytes_after: number;
  events_before: number;
  events_after: number;
  care_events: number;
  rewritten: number;
  already_new: number;
  stray_care_state: number;
  snapshots_added: number;
  snapshots_total: number;
  bytes_saved: number;
  backup: { file: string; sha256: string; bytes: number } | null;
  /** 迁移后最新快照引用（可用 for consumers 核对）。 */
  latest_snapshot: string | null;
  warnings: string[];
}

function lockFile(root: string): string {
  return join(careStoreDir(root), CARE_LOCK_FILE);
}

/** 安全获取迁移锁（O_EXCL；残留锁按 PID 存活 + 过期判断回收）。同一进程内重入直接拒绝。 */
export function acquireCareMigrationLock(root: string): () => void {
  const dir = careStoreDir(root);
  mkdirSync(dir, { recursive: true });
  const file = lockFile(root);
  const lease = JSON.stringify({ pid: process.pid, at: Date.now(), nonce: `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}` });
  const deadline = Date.now() + CARE_LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const fd = openSync(file, "wx");
      try { writeFileSync(fd, lease, "utf8"); fsyncSync(fd); } finally { closeSync(fd); }
      return () => { try { rmSync(file, { force: true }); } catch { /* ignore */ } };
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      // 陈旧锁回收：持有者不存活且超过 stale 阈值（或者锁文件不可解析且已超 stale）。
      let holderPid: number | null = null;
      let holderAt: number | null = null;
      try {
        const raw = JSON.parse(readFileSync(file, "utf8"));
        if (isObj(raw)) { holderPid = Number(raw.pid) || null; holderAt = Number(raw.at) || null; }
      } catch { /* 不可解析则只按时间判断 */ }
      let alive = true;
      if (holderPid !== null) {
        try { alive = isProcessAlive(holderPid); } catch { alive = true; }
      }
      const age = holderAt !== null ? Date.now() - holderAt : Number.POSITIVE_INFINITY;
      if (!alive && age >= CARE_LOCK_STALE_MS) {
        try { rmSync(file, { force: true }); } catch { /* ignore */ }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new CareStoreError("migration_locked", `care 迁移锁被占用（${file}）：请先确认没有其它迁移/写入在运行，稍后重试`);
      }
      // 短暂等待（同步阻塞轮询，与 core/events.ts 的 memory 锁一致）。
      const wait = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(wait, 0, 0, 25);
    }
  }
}

export function readCareHolderInfo(root: string): { pid: number | null; at: number | null } | null {
  const file = lockFile(root);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!isObj(raw)) return null;
    return { pid: Number(raw.pid) || null, at: Number(raw.at) || null };
  } catch {
    return null;
  }
}

/**
 * 轻量迁移前检查：是否存在活跃的其它进程（非本进程）的 care 迁移/写入锁。
 * 返回可读问题（null = 可迁移）。仅针对本迁移锁 + 旧写者尚未支持的场景做明确提示；
 * 正常运行的多进程并发依赖 `care/.migrate.lock`（迁移期间其它迁移/清理被互斥）。
 */
export function careMigrationBlockedReason(root: string): string | null {
  const holder = readCareHolderInfo(root);
  if (!holder) return null;
  if (holder.pid === process.pid) return null;
  let alive = true;
  try { alive = holder.pid !== null ? isProcessAlive(holder.pid) : true; } catch { alive = true; }
  if (alive) return `care 迁移锁正被进程 pid=${holder.pid} 持有（${lockFile(root)}），拒绝并发迁移`;
  return null;
}

/** 事件行解析（与 core/events.ts 同口径：坏行/空行标记为 malformed，原样保留不参与迁移）。 */
function parseEventLineStrict(line: string): { ok: true; rec: Record<string, any> } | { ok: false } {
  const t = line.trim();
  if (!t) return { ok: false };
  try {
    const rec = JSON.parse(t);
    if (!rec || typeof rec !== "object" || Array.isArray(rec) || !rec.event || !rec.actor) return { ok: false };
    return { ok: true, rec };
  } catch {
    return { ok: false };
  }
}

/** 旧格式事件是否可迁移：care.* 事件带内联 dict care_state 且无 care_snapshot 引用。 */
function shouldMigrateInline(rec: Record<string, any>): boolean {
  if (!String(rec.event ?? "").startsWith("care.")) return false;
  const d = rec.details && typeof rec.details === "object" && !Array.isArray(rec.details) ? rec.details : null;
  if (!d) return false;
  return isObj(d.care_state) && !isObj(d[CARE_SNAPSHOT_REF]);
}

function validateStateShape(state: Record<string, any>): string | null {
  if (!isObj(state)) return "care_state 不是对象";
  if (state.version !== 1) return `care_state version=${String(state.version)} 不在支持范围（1）`;
  if (typeof state.root !== "string" || !state.root) return "care_state 缺少 root";
  if (!Array.isArray(state.tasks)) return "care_state.tasks 不是数组";
  return null;
}

/** 读 events.jsonl 原始行（保留行尾信息，便于逐字节重写非 care 行）。 */
function readRawLines(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return text.split("\n");
}

/** events.jsonl 的源快照指纹（内容 hash + 大小 + mtime），用于拒绝「读取后源已变化」。 */
export interface EventsSourceFingerprint {
  sha256: string;
  size: number;
  mtimeMs: number;
}

/** 读 events.jsonl 的源指纹（文件缺失/不是文件 ⇒ null）。 */
export function eventsFileFingerprint(root: string): EventsSourceFingerprint | null {
  const eventsFile = join(root, "events.jsonl");
  if (!existsSync(eventsFile)) return null;
  const st = statSync(eventsFile);
  if (!st.isFile()) return null;
  const bytes = readFileSync(eventsFile);
  return { sha256: sha256Hex(bytes), size: bytes.length, mtimeMs: st.mtimeMs };
}

/** 比较两个源指纹（内容 hash 为权威；大小/mtime 先做便宜比较）。 */
export function sameEventsFingerprint(a: EventsSourceFingerprint | null, b: EventsSourceFingerprint | null): boolean {
  if (!a || !b) return a === b;
  return a.sha256 === b.sha256 && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/**
 * 幂等检查：迁移后 events.jsonl 是否仍等价于「已在本次迁移窗口生成的新文本」
 * （无 newline 的末行等边界只需一份宽口径判断：文件大小/内容 hash 与迁移产物一致）。
 * 用于重复 --apply 时在「已迁移过、检测到源变化」时**不**仍报源变化（那只会让幂等重跑失败）。
 */
function isSourceUnchangedSinceMigration(root: string, state: CareStoreState | null): boolean {
  const mig = state?.migration;
  if (!mig || typeof mig.events_sha256 !== "string") return false;
  const cur = eventsFileFingerprint(root);
  return !!cur && cur.sha256 === mig.events_sha256;
}

/** 原子写任意文本文件（临时文件 + fsync + 替换，保留原文件直到替换成功）。 */
function atomicWriteText(file: string, text: string): void {
  const dir = dirname(file);
  const base = file.split(/[\\/]/).pop() || "file";
  const tmp = join(dir, `.${base}.${process.pid}.${Date.now()}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(tmp, "w");
    writeFileSync(fd, text, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    replaceFileAtomic(tmp, file);
    syncDirectorySafely(dir);
  } catch (e) {
    if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

function nowIsoLocal(): string {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const mm = String(Math.abs(off) % 60).padStart(2, "0");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${hh}:${mm}`;
}

/** 备份文件核对（sha256 一致且大小一致）。 */
/** 读取备份文件原文（.gz 解压；未压缩字节则原样读）并核对大小与 SHA-256。 */
function backupRawText(file: string): string {
  const raw = readFileSync(file);
  const text = file.endsWith(".gz") ? gunzipSync(raw) : raw;
  return text.toString("utf8");
}
function verifyBackup(file: string, sha: string, bytes: number): void {
  const raw = readFileSync(file);
  let content: Buffer;
  try { content = file.endsWith(".gz") ? gunzipSync(raw) : raw; } catch (e: any) {
    throw new CareStoreError("backup_mismatch", `备份文件解压失败：${String(e?.message ?? e)}`);
  }
  if (content.length !== bytes) throw new CareStoreError("backup_mismatch", `备份文件大小不符：期望 ${bytes}，实际 ${content.length}`);
  const got = sha256Hex(content);
  if (got !== sha) throw new CareStoreError("backup_mismatch", `备份文件 SHA-256 不符：期望 ${sha}，实际 ${got}`);
}

/**
 * 迁移主入口。
 * - `dry-run`：只读分析 + 报告（零写盘）；
 * - `apply`：获取迁移锁 → 重读事件分析 → 无旧格式即幂等返回 → 清点并校验 → 写快照 →
 *   完整备份 + SHA-256 核对 → 生成新 events 文本 → 复验非 care 行逐字节一致、care 行除
 *   `care_state→care_snapshot` 外一致 → 原子替换 → 写 care/state.json（含迁移审计）→ 释放锁；
 * - `rollback`：校验备份 SHA-256 后原子恢复 events.jsonl 与 care/state.json（清除 migration 标记）；
 *   care/snapshots 保留（无害，供参考），不删除用户数据。
 */
export function migrateCareStore(
  root: string,
  opts: CareMigrateOptions & { mode: "dry-run" | "apply" | "rollback" },
): CareMigrateReport {
  const now = opts.now ?? nowIsoLocal;
  const eventsFile = join(root, "events.jsonl");
  const emptyBase = (): CareMigrateReport => ({
    ok: false,
    mode: opts.mode,
    root,
    events_file_bytes_before: 0,
    events_file_bytes_after: 0,
    events_before: 0,
    events_after: 0,
    care_events: 0,
    rewritten: 0,
    already_new: 0,
    stray_care_state: 0,
    snapshots_added: 0,
    snapshots_total: 0,
    bytes_saved: 0,
    backup: null,
    latest_snapshot: null,
    warnings: [],
  });

  if (opts.mode === "rollback") return rollbackCareStore(root, opts as CareMigrateOptions & { mode: "rollback" }, emptyBase);

  if (!existsSync(eventsFile)) {
    return { ...emptyBase(), code: "events_missing", error: `events.jsonl 不存在：${eventsFile}` };
  }
  const st = statSync(eventsFile);
  if (!st.isFile()) return { ...emptyBase(), code: "events_not_file", error: `events.jsonl 不是文件：${eventsFile}` };

  const report = emptyBase();
  report.events_file_bytes_before = st.size;
  report.events_file_bytes_after = st.size;

  let releaseLock: (() => void) | null = null;
  try {
    if (opts.mode === "apply") {
      const blocked = careMigrationBlockedReason(root);
      if (blocked) throw new CareStoreError("migration_locked", blocked);
      releaseLock = acquireCareMigrationLock(root);
      // 锁内重读（另一个进程可能刚完成迁移或追加了事件）。
    }
    return performApplyOrDryRun(root, opts, report, releaseLock);
  } catch (e: any) {
    return {
      ...report,
      ok: false,
      code: e instanceof CareStoreError ? e.code : "migration_failed",
      error: String(e?.message ?? e),
    };
  } finally {
    try { releaseLock?.(); } catch { /* ignore */ }
  }
}

function performApplyOrDryRun(
  root: string,
  opts: CareMigrateOptions & { mode: "dry-run" | "apply" | "rollback" },
  report: CareMigrateReport,
  _lock: (() => void) | null,
): CareMigrateReport {
  const eventsFile = join(root, "events.jsonl");
  // 读取源事件时的指纹（内容 hash/size/mtime）；apply 期间任何变化（另一个写者追加了事件）
  // 都会在提交前被拒（source_changed），绝不覆盖新事件。
  const readFingerprint: EventsSourceFingerprint = (() => {
    const bytes = readFileSync(eventsFile);
    const st = statSync(eventsFile);
    return { sha256: sha256Hex(bytes), size: bytes.length, mtimeMs: st.mtimeMs };
  })();
  const rawLines = readRawLines(eventsFile);
  const beforeBytes = readFingerprint.size;
  report.events_file_bytes_before = beforeBytes;
  let eventCount = 0;
  let careEvents = 0;
  let rewritten = 0;
  let alreadyNew = 0;
  let stray = 0;
  let malformedLines = 0;
  const outLines = new Array<string>(rawLines.length);
  const newSnapshots = new Map<string, Record<string, any>>();
  let latestHash: string | null = null;
  let latestIndex: number | null = null;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (!line.trim()) { outLines[i] = line; continue; }
    const parsed = parseEventLineStrict(line);
    if (!parsed.ok) {
      // 坏行不参与迁移、原样保留（包括它的行尾位置），并计数告警。
      malformedLines += 1;
      outLines[i] = line;
      continue;
    }
    eventCount += 1;
    const rec = parsed.rec;
    const evName = String(rec.event ?? "");
    if (!evName.startsWith("care.")) { outLines[i] = line; continue; }
    careEvents += 1;
    const d = rec.details && typeof rec.details === "object" && !Array.isArray(rec.details) ? rec.details : {};
    const hasRef = isObj(d[CARE_SNAPSHOT_REF]);
    if (isObj(d.care_state)) {
      if (hasRef) {
        // 混合形（同时带旧内联与新引用）：保留引用，删内联，计数为 stray（有可观察结果）。
        stray += 1;
      } else {
        const shapeErr = validateStateShape(d.care_state);
        if (shapeErr) {
          // 不能安全归一的新旧未知格式：保持原样，告警（可观察），不假装已迁移。
          report.warnings.push(`care 事件 #${i}（${evName}）快照形状不可迁移，保持原样：${shapeErr}`);
          outLines[i] = line;
          continue;
        }
        rewritten += 1;
      }
    } else if (hasRef) {
      alreadyNew += 1;
    } else {
      // care.* 事件无快照（例如用户自定义/中间版本）：原样保留，计入 care_events 但不改写。
      outLines[i] = line;
      continue;
    }

    // 需要改写：以 dict 深拷贝 details，避免污染原对象。
    const details: Record<string, any> = { ...d };
    const state = details.care_state;
    delete details.care_state;
    if (isObj(state)) {
      const hash = sha256Hex(JSON.stringify(state));
      newSnapshots.set(hash, state);
      const summary = careStateSummary(state);
      details[CARE_SNAPSHOT_REF] = {
        version: CARE_STATE_VERSION_SNAPSHOT,
        hash,
        summary,
      };
      latestHash = hash;
      latestIndex = eventCount - 1;
    } else if (isObj(d[CARE_SNAPSHOT_REF])) {
      latestHash = String(d[CARE_SNAPSHOT_REF].hash);
      latestIndex = eventCount - 1;
    }
    const nextRec = { ...rec, details };
    outLines[i] = JSON.stringify(nextRec);
  }

  report.events_before = eventCount;
  report.events_after = eventCount;
  report.care_events = careEvents;
  report.rewritten = rewritten;
  report.already_new = alreadyNew;
  report.stray_care_state = stray;
  report.snapshots_total = listCareSnapshots(root).length;
  report.latest_snapshot = latestHash ?? readCareStoreState(root)?.latest_snapshot ?? null;
  if (malformedLines > 0) report.warnings.push(`events.jsonl 有 ${malformedLines} 行非法/坏行，已原样保留（未参与迁移）`);

  const nextText = outLines.join("\n");
  const nextBytes = Buffer.byteLength(nextText, "utf8");
  report.events_file_bytes_after = nextBytes;
  report.bytes_saved = Math.max(0, beforeBytes - nextBytes);

  if (opts.mode === "dry-run") {
    report.ok = true;
    return report;
  }

  // ---- apply 路径 ----
  // 1) 无可改写内容（已迁移或本来就没有旧内联）：幂等返回，**不写盘**（也不该因窗口内有
  //    写者追加而误报 source_changed——本来就没有要提交的东西）。
  if (rewritten === 0 && alreadyNew === 0 && stray === 0) {
    report.ok = true;
    const prior = readCareStoreState(root)?.backup ?? null;
    report.backup = prior ? { file: prior.file, sha256: prior.sha256, bytes: prior.events_bytes } : null;
    return report;
  }

  // 2) 提交前源变化检测：读取后已有另一个写者追加/改写了 events.jsonl ⇒ 拒绝（不覆盖、不丢事件）。
  //    幂等场景（此前已迁移过、且当前 events 就是迁移产物）不视为源变化。
  const currentFp = eventsFileFingerprint(root);
  const alreadyMigratedHere = isSourceUnchangedSinceMigration(root, readCareStoreState(root));
  if (!sameEventsFingerprint(currentFp, readFingerprint) && !alreadyMigratedHere) {
    throw new CareStoreError(
      "source_changed",
      "events.jsonl 在本次迁移读取后发生了变化（可能有其它写者追加了事件）；已拒绝提交，原数据未修改。请先停止所有写者后重跑",
    );
  }
  // 3) 可选测试注入：模拟另一个写者在读取后、提交前追加事件（真实写者无共用锁时会命中上面的检查）。
  if (opts.simulateConcurrentAppend) {
    try {
      opts.simulateConcurrentAppend(root);
    } catch {
      /* 注入函数自身抛错不影响后续检测；下面重新取指纹 */
    }
    const afterInjection = eventsFileFingerprint(root);
    if (!sameEventsFingerprint(afterInjection, readFingerprint)) {
      throw new CareStoreError(
        "source_changed",
        "检测到迁移期间有写者追加/修改了 events.jsonl；已拒绝提交，新增事件保留。请先停止所有写者后重跑",
      );
    }
  }

  // 需要写新快照（去重）；先全部落盘并验证。
  let added = 0;
  const existing = new Set(listCareSnapshots(root));
  for (const [hash, state] of newSnapshots) {
    if (!existing.has(hash)) {
      storeCareSnapshot(root, state);
      added += 1;
    }
  }
  report.snapshots_added = added;
  report.snapshots_total = listCareSnapshots(root).length;
  for (const hash of newSnapshots.keys()) {
    if (!loadCareSnapshot(root, hash)) throw new CareStoreError("snapshot_corrupt", `快照写入后校验失败：${hash}`);
  }

  // 重复跑（已有新引用，无改写/无内联残留）：幂等返回且**不得覆盖**已记录的旧载荷备份。
  // （若此前已迁移过，备份指向迁移前的旧 events；覆盖会让回滚变成"回滚到已迁移状态"，破坏可回滚性。）
  if (rewritten === 0 && alreadyNew > 0) {
    report.ok = true;
    const prior = readCareStoreState(root)?.backup ?? null;
    report.backup = prior ? { file: prior.file, sha256: prior.sha256, bytes: prior.events_bytes } : null;
    return report;
  }
  if (rewritten === 0 && alreadyNew === 0 && stray === 0) {
    report.ok = true;
    return report;
  }

  // 完整备份 + 核对（仅在有实际改写时写备份；已有同内容备份时复用并核对）。
  const backupDir = opts.backupDir ?? join(careStoreDir(root), CARE_BACKUP_DIR);
  mkdirSync(backupDir, { recursive: true });
  const id = `${process.pid}-${Date.now()}`;
  const backupFile = join(backupDir, `events-${id}.jsonl.gz`);
  const backupBytes = readFileSync(eventsFile);
  const backupSha = sha256Hex(backupBytes);
  try {
    // 完整备份按原始字节 gzip（g-759 实测 100MB events 压缩到 ~1MB；比对仍按解压后原文 SHA-256）。
    writeFileSync(backupFile, gzipSync(backupBytes, { level: 6 }));
    fsyncFile(backupFile);
    syncDirectorySafely(backupDir);
    verifyBackup(backupFile, backupSha, backupBytes.length);
  } catch (e: any) {
    try { rmSync(backupFile, { force: true }); } catch { /* ignore */ }
    throw new CareStoreError("backup_failed", `完整备份失败或核对不一致，未修改 events.jsonl：${String(e?.message ?? e)}`);
  }
  report.backup = { file: backupFile, sha256: backupSha, bytes: backupBytes.length };

  // 复验：非 care 行逐字节一致；care 行只允许 care_state→care_snapshot 的变化。
  const verify = verifyRewrite(rawLines, outLines);
  if (verify) {
    throw new CareStoreError("verify_failed", `迁移结果自检失败（未提交）：${verify}`);
  }

  // 可选测试注入：提交前失败。
  try { opts.failBeforeCommit?.("before_commit_events"); } catch (e: any) {
    throw new CareStoreError("commit_failed", `模拟提交失败（未修改 events.jsonl）：${String(e?.message ?? e)}`);
  }

  // 提交前最后一次源变化校验（备份与自检期间可能又有写入；校验失败则不覆盖）。
  const preCommitFp = eventsFileFingerprint(root);
  if (!sameEventsFingerprint(preCommitFp, readFingerprint)) {
    throw new CareStoreError(
      "source_changed",
      "events.jsonl 在提交前发生了变化（写者在迁移窗口内追加了事件）；已拒绝提交，新增事件保留。请先停止所有写者后重跑",
    );
  }

  // 原子提交 events.jsonl（临时文件 + fsync + 替换；成功前旧文件完好）。
  atomicWriteText(eventsFile, nextText);

  // 写 care/state.json（含迁移审计：latest 快照、数量、体积；不含任何事件内容）。
  const prevState = readCareStoreState(root);
  const nowAt = (opts.now ?? nowIsoLocal)();
  const prevSeen: Record<string, string> = isObj(prevState?.snapshot_first_seen) ? prevState!.snapshot_first_seen as Record<string, string> : {};
  const nextSeen: Record<string, string> = { ...prevSeen };
  for (const hash of newSnapshots.keys()) {
    if (!nextSeen[hash]) nextSeen[hash] = nowAt;
  }
  const state: CareStoreState = {
    version: CARE_STATE_VERSION_INDEX,
    updated_at: nowAt,
    latest_snapshot: latestHash,
    latest_event_index: latestIndex,
    migration: {
      id,
      at: nowAt,
      events_event_count: eventCount,
      care_events: careEvents,
      rewritten,
      already_new: alreadyNew,
      stray_care_state: stray,
      snapshots_added: added,
      bytes_before: beforeBytes,
      bytes_after: nextBytes,
      events_sha256: sha256Hex(Buffer.from(nextText, "utf8")),
    },
    backup: { file: backupFile, sha256: backupSha, events_bytes: backupBytes.length },
    pruned: prevState?.pruned ?? null,
    pruned_hashes: prevState?.pruned_hashes ?? null,
    snapshot_first_seen: nextSeen,
  };
  writeCareStoreState(root, state);

  report.ok = true;
  return report;
}

function fsyncFile(file: string): void {
  const fd = openSync(file, "r+");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** 回滚：校验备份（存在且 sha/size 一致）后原子恢复 events.jsonl；清除迁移标记。 */
function rollbackCareStore(
  root: string,
  opts: CareMigrateOptions & { mode: "rollback" },
  base: () => CareMigrateReport,
): CareMigrateReport {
  const eventsFile = join(root, "events.jsonl");
  const state = readCareStoreState(root);
  const backup = state?.backup ?? null;
  if (!backup) {
    return { ...base(), ok: false, code: "no_backup", error: "没有可回滚的旧事件备份（care/state.json 无 backup 记录）" };
  }
  const backupFile = backup.file;
  if (!existsSync(backupFile)) {
    return { ...base(), ok: false, code: "backup_missing", error: `备份文件不存在：${backupFile}` };
  }
  try {
    verifyBackup(backupFile, backup.sha256, backup.events_bytes);
  } catch (e: any) {
    return { ...base(), ok: false, code: "backup_mismatch", error: String(e?.message ?? e) };
  }
  let releaseLock: (() => void) | null = null;
  try {
    const blocked = careMigrationBlockedReason(root);
    if (blocked) throw new CareStoreError("migration_locked", blocked);
    releaseLock = acquireCareMigrationLock(root);
    // 源变化保护：迁移之后若宿主又追加了事件（events.jsonl 不再等于迁移产物），直接回滚会丢掉
    // 这些新事件。此时安全拒绝（不覆盖、不丢事件）；确需回到旧格式须先停止写者并人工核对。
    const currentFp = eventsFileFingerprint(root);
    const migratedSha = state?.migration?.events_sha256;
    if (typeof migratedSha === "string" && currentFp && currentFp.sha256 !== migratedSha) {
      throw new CareStoreError(
        "rollback_source_changed",
        "迁移之后 events.jsonl 有新增/改动的事件（可能已追加新事件）；直接回滚会丢失这些事件，已拒绝。请先停止写者，核对后再处理",
      );
    }
    const backupText = backupRawText(backupFile);
    const before = existsSync(eventsFile) ? statSync(eventsFile).size : 0;
    // 锁内再次确认源未在读取后变化（读取备份期间另一个写者可能追加）。
    const preWriteFp = eventsFileFingerprint(root);
    if (typeof migratedSha === "string" && preWriteFp && preWriteFp.sha256 !== migratedSha) {
      throw new CareStoreError("rollback_source_changed", "回滚前检测到 events.jsonl 在读取后发生了变化；已拒绝，未修改任何数据");
    }
    // 被清理（移入 archive）的快照不因回滚复活：旧内联引用会指向已清理的历史，读侧仍按「已清理」
    // 视为不存在（不清掉 archive 里的文件，可人工恢复）。
    const prunedSet = new Set(Array.isArray(state?.pruned_hashes) ? state!.pruned_hashes : []);
    atomicWriteText(eventsFile, backupText);
    const restored = statSync(eventsFile).size;
    // 清除 migration 标记，保留 pruned 记录（清理是独立动作，回滚只回滚 events）。
    const nextState: CareStoreState = {
      ...(state as CareStoreState),
      updated_at: opts.now ? opts.now() : nowIsoLocal(),
      migration: null,
      backup: null,
      latest_snapshot: null,
      latest_event_index: null,
      pruned_hashes: prunedSet.size > 0 ? [...prunedSet].sort() : (state!.pruned_hashes ?? null),
    };
    writeCareStoreState(root, nextState);
    return {
      ...base(),
      ok: true,
      events_file_bytes_before: before,
      events_file_bytes_after: restored,
      backup: { file: backupFile, sha256: backup.sha256, bytes: backup.events_bytes },
    };
  } catch (e: any) {
    return { ...base(), ok: false, code: e instanceof CareStoreError ? e.code : "rollback_failed", error: String(e?.message ?? e) };
  } finally {
    try { releaseLock?.(); } catch { /* ignore */ }
  }
}

/** 复验：非 care 行逐字节一致；care 行只允许 details.care_state 变成 care_snapshot（其余字段同）。 */
function verifyRewrite(rawLines: string[], outLines: string[]): string | null {
  if (rawLines.length !== outLines.length) return "行数变化";
  for (let i = 0; i < rawLines.length; i += 1) {
    const a = rawLines[i];
    const b = outLines[i];
    if (a === b) continue;
    const pa = parseEventLineStrict(a);
    const pb = parseEventLineStrict(b);
    if (!pa.ok || !pb.ok) return `第 ${i + 1} 行不是合法事件`;
    if (!String(pa.rec.event ?? "").startsWith("care.")) return `第 ${i + 1} 行非 care 事件被改写`;
    // 去掉两边的 details 后其余字段必须逐字段相等。
    const strip = (r: Record<string, any>) => { const { details: _d, ...rest } = r; return rest; };
    if (JSON.stringify(strip(pa.rec)) !== JSON.stringify(strip(pb.rec))) return `第 ${i + 1} 行 care 事件除 details 外有变化`;
    const da = pa.rec.details && typeof pa.rec.details === "object" && !Array.isArray(pa.rec.details) ? { ...pa.rec.details } : {};
    const db = pb.rec.details && typeof pb.rec.details === "object" && !Array.isArray(pb.rec.details) ? { ...pb.rec.details } : {};
    delete da.care_state;
    delete db[CARE_SNAPSHOT_REF];
    // 旧事件可能本来就有 care_snapshot 引用（stray 混合形）：去掉后应与新 details 相等。
    delete da[CARE_SNAPSHOT_REF];
    if (JSON.stringify(da) !== JSON.stringify(db)) return `第 ${i + 1} 行 care 事件 details 除 care_state 外有变化`;
  }
  return null;
}

/** 只读诊断：当前 care 存储与迁移状态。 */
export function careStoreDiagnostics(root: string): {
  state: CareStoreState | null;
  snapshots: number;
  migrated: boolean;
  pending_inline_events: number | null;
} {
  const state = readCareStoreState(root);
  let pending: number | null = null;
  const eventsFile = join(root, "events.jsonl");
  if (existsSync(eventsFile)) {
    let n = 0;
    for (const line of readRawLines(eventsFile)) {
      const p = parseEventLineStrict(line);
      if (p.ok && shouldMigrateInline(p.rec)) n += 1;
    }
    pending = n;
  }
  return { state, snapshots: listCareSnapshots(root).length, migrated: !!state?.migration, pending_inline_events: pending };
}

// ===== 已结束关照历史的清理（保守、有界、不删仍被事件流引用的活跃状态） =====

/** 非活跃状态快照保留窗口（默认 7 天；之后可被清理，仍移入 care/archive 可人工恢复）。 */
export const CARE_ACTIVE_GOAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface CarePruneEntry {
  /** 快照哈希（care/snapshots/<hash>.json）。 */
  hash: string;
  /** 该状态被引用的最近时间（ms 或 ISO 字符串）。 */
  last_at: number | string;
  /** 该状态里仍在进行的 goal id 列表（有任意活跃 goal 则保留）。 */
  active_goals?: string[];
  /** 是否仍有人工锁（true ⇒ 绝不清理）。 */
  locked?: boolean;
}

export interface CarePrunePlan {
  total: number;
  keep: string[];
  drop: string[];
  /** 原因索引（hash → 保留/清理理由，可读）。 */
  reasons: Record<string, string>;
}

function toMs(v: number | string): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : 0;
}

/**
 * 纯函数清理计划（只读）：确定性选择可清理的旧快照。
 * 保守规则（任何一条命中即保留）：
 *  - 人工锁（locked=true）或当前最新引用（由调用方保证在 active_goals/活跃集合里）；
 *  - 含有仍在进行的 goal（active_goals 非空）且最近引用在 activeGoalRetentionMs 之内；
 *  - 最近引用在 retentionMs 之内；
 *  - 索引中不存在的快照文件（不由清理负责）。
 */
export function planCarePrune(
  root: string,
  index: readonly CarePruneEntry[],
  opts: { nowMs: number; retentionMs?: number; activeGoalRetentionMs?: number },
): CarePrunePlan {
  const retentionMs = Math.max(0, opts.retentionMs ?? CARE_ACTIVE_GOAL_RETENTION_MS);
  const activeMs = Math.max(0, opts.activeGoalRetentionMs ?? retentionMs);
  const present = new Set(listCareSnapshots(root));
  const keep: string[] = [];
  const drop: string[] = [];
  const reasons: Record<string, string> = {};
  for (const e of index) {
    const hash = String(e?.hash ?? "");
    if (!/^[0-9a-f]{64}$/.test(hash)) continue;
    const age = Math.max(0, opts.nowMs - toMs(e.last_at));
    const activeGoals = Array.isArray(e.active_goals) ? e.active_goals.filter((g) => typeof g === "string" && g) : [];
    let reason: string | null = null;
    if (e.locked === true) reason = "locked";
    else if (activeGoals.length > 0 && age <= activeMs) reason = "active_goal_retention";
    else if (age <= retentionMs) reason = "retention";
    if (reason) { keep.push(hash); reasons[hash] = reason; continue; }
    if (!present.has(hash)) { keep.push(hash); reasons[hash] = "missing_file"; continue; }
    drop.push(hash);
    reasons[hash] = "finished_history_older_than_retention";
  }
  return { total: index.length, keep, drop, reasons };
}

/**
 * 自动清理计划（CLI `care-migrate --prune` 用；只读）：直接从 care/snapshots 与当前 events 推导
 * 清理保守规则，无需调用方手填索引。规则（任何一条命中即保留）：
 *  - 当前最新 care 快照（事件流最后一条 care 快照引用）⇒ 永远保留；
 *  - 仍含 humanLocked=true 任务（人工锁）⇒ 永远保留；
 *  - 仍含非零预算状态（budgetCountdown/budgetHistory/budgetUnknownChanges/budgetBaseAt 等）或暂停恢复状态
 *    （group.paused、pausedRemainingMs、pausedAt、cooldownDueAt 等）⇒ 保留（活跃锁/预算/暂停恢复不清理）；
 *  - 仍含未结束的 tasks/inspections（非 terminated 任务、queued/delivered/claimed 巡检）⇒ 保留；
 *  - 其余按「首次见到该快照的时间」（state.snapshot_first_seen，缺失用文件 mtime）判断，
 *    超出 retentionMs（默认 7 天）才可清理；仍移入 care/archive 可人工恢复，不删除 events。
 */
export const CARE_SNAPSHOT_TERMINAL_STATUSES = ["resolved", "expired", "failed"] as const;

/** 快照是否仍属于「活跃/必要」状态（任何一条命中即不可清理）。 */
export function snapshotIsLive(state: unknown): boolean {
  if (!isObj(state)) return true; // 不可解析 ⇒ 保守保留
  const tlist = (arr: unknown) => (Array.isArray(arr) ? arr.filter((t) => isObj(t)) : []) as Record<string, any>[];
  const group = isObj(state.group) ? state.group : {};
  if (group.paused === true || group.pausedAt != null || group.pausedRemainingMs != null) return true;
  // 活跃任务表（未结束的 tasks）：锁/预算倒计时/预算历史/暂停恢复字段 ⇒ 保留。
  // （dormant 是结束后的计数存档：host 的 dormantOf 会清空倒计时/预算历史，只保留锁/冷却剩余等，
  // 所以 dormant 仍按下面同样规则判断，避免误清人工锁或待恢复冷却剩余。）
  for (const t of [...tlist(state.tasks), ...tlist(state.dormant)]) {
    if (t.humanLocked === true || t.humanReason === "no_response_limit" || t.humanReason === "no_progress_limit") return true;
    if (t.budgetCountdown === true) return true;
    if (Array.isArray(t.budgetHistory) && t.budgetHistory.length > 0) return true;
    if (Array.isArray(t.budgetUnknownChanges) && t.budgetUnknownChanges.length > 0) return true;
    if (t.frozenRemainingMs != null || t.scheduleDueAt != null || t.cooldownDueAt != null || t.frozenCooldownRemainingMs != null) return true;
    if (t.awaitingReply === true) return true;
  }
  for (const i of tlist(state.inspections)) {
    if (!(CARE_SNAPSHOT_TERMINAL_STATUSES as readonly string[]).includes(String(i.status))) return true;
  }
  // 开放运行：stoppedAt 与 stopSource 都为空才算仍开放（host 观察不可及时设 stopSource=unknown
  // 且 stoppedAt=null 收尾，已结束、不阻塞清理）。
  for (const r of tlist(state.runs)) {
    if ((r.stoppedAt == null && r.stopSource == null) && r.startedAt != null) return true;
  }
  return false;
}

/** 读快照文件体积（字节；不可读 ⇒ 0）。 */
function snapshotFileBytes(root: string, hash: string): number {
  try { return statSync(careSnapshotPath(root, hash)).size; } catch { return 0; }
}

/** 读快照 json（损坏/不存在 ⇒ null）。 */
function readSnapshotFile(root: string, hash: string): Record<string, any> | null {
  try {
    const raw = JSON.parse(readFileSync(careSnapshotPath(root, hash), "utf8"));
    return isObj(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * 自动清理计划（只读）。返回可读计划 + 体积统计：
 *  - drop：可清理的已结束历史快照；dropBytes：移走后 care/snapshots 可省字节；
 *  - keep：保留的活跃/最新/未过保留窗口快照。
 * 不写盘（dry-run 默认）；真正移动由 `pruneFinishedCareSnapshots` 执行（移入 archive，可恢复）。
 */
export function planCarePruneAuto(
  root: string,
  opts: { nowMs?: number; retentionMs?: number } = {},
): CarePrunePlan & { drop_bytes: number; total_bytes: number } {
  const nowMs = opts.nowMs ?? Date.now();
  const retentionMs = Math.max(0, opts.retentionMs ?? CARE_ACTIVE_GOAL_RETENTION_MS);
  const state = readCareStoreState(root);
  const seen = isObj(state?.snapshot_first_seen) ? state!.snapshot_first_seen as Record<string, string> : {};
  const all = listCareSnapshots(root);
  const latest = latestCareSnapshotSource(safeReadEvents(root))?.hash ?? null;
  const keep: string[] = [];
  const drop: string[] = [];
  const reasons: Record<string, string> = {};
  let dropBytes = 0;
  let totalBytes = 0;
  for (const hash of all) {
    const bytes = snapshotFileBytes(root, hash);
    totalBytes += bytes;
    const snapshot = readSnapshotFile(root, hash);
    let reason: string | null = null;
    if (hash === latest) reason = "latest_snapshot";
    else if (snapshotIsLive(snapshot)) reason = "active_or_required_state";
    else {
      const firstAt = toMs(seen[hash] ?? 0);
      const fileMtime = (() => { try { return statSync(careSnapshotPath(root, hash)).mtimeMs; } catch { return 0; } })();
      const at = Math.max(firstAt, fileMtime);
      const age = Math.max(0, nowMs - at);
      reason = age <= retentionMs ? "retention" : null;
    }
    if (reason) { keep.push(hash); reasons[hash] = reason; continue; }
    drop.push(hash);
    reasons[hash] = "finished_history_older_than_retention";
    dropBytes += bytes;
  }
  return { total: all.length, keep, drop, reasons, drop_bytes: dropBytes, total_bytes: totalBytes };
}

/** 安全读事件（坏文件 ⇒ 空数组；只读）。 */
function safeReadEvents(root: string): unknown[] {
  try {
    const text = readFileSync(join(root, "events.jsonl"), "utf8");
    const out: unknown[] = [];
    for (const line of text.split("\n")) {
      const p = parseEventLineStrict(line);
      if (p.ok) out.push(p.rec);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 记录快照首次取证时间（apply/写入新快照后调用；只在缺失时补，不覆盖已有；不写敏感内容）。
 */
export function recordSnapshotFirstSeen(root: string, hashes: Iterable<string>, at: string): void {
  const state = readCareStoreState(root);
  if (!state) return;
  const seen: Record<string, string> = { ...(isObj(state.snapshot_first_seen) ? state.snapshot_first_seen as Record<string, string> : {}) };
  let changed = false;
  for (const h of hashes) {
    if (!/^[0-9a-f]{64}$/.test(h)) continue;
    if (!seen[h]) { seen[h] = at; changed = true; }
  }
  if (!changed) return;
  writeCareStoreState(root, { ...state, updated_at: at, snapshot_first_seen: seen });
}

/**
 * 执行清理：把 drop 列表里的快照文件原子移到 `care/archive/<timestamp>/`（可人工恢复），
 * 不删除、不触碰 events.jsonl；把清理记录写入 care/state.json 的 `pruned`。
 * 幂等（重复执行时已移走的文件跳过，moved 计数只算实际移动）。
 */
export function pruneFinishedCareSnapshots(
  root: string,
  plan: CarePrunePlan,
  opts: { now?: () => string } = {},
): { ok: boolean; moved: number; archiveDir: string | null; code?: string; error?: string } {
  try {
    const now = (opts.now ?? nowIsoLocal)();
    const src = careSnapshotsDir(root);
    let archiveDir: string | null = null;
    let moved = 0;
    for (const hash of plan.drop) {
      const from = join(src, `${hash}.json`);
      if (!existsSync(from)) continue;
      if (!archiveDir) {
        const stamp = now.replace(/[^0-9A-Za-z]/g, "").slice(0, 20);
        archiveDir = join(careStoreDir(root), "archive", stamp || String(Date.now()));
        mkdirSync(archiveDir, { recursive: true });
      }
      const to = join(archiveDir, `${hash}.json`);
      // 仅移动本函数路径（已验证哈希格式），不跟随非法路径。
      try {
        renameSync(from, to);
      } catch {
        copyFileSync(from, to);
        rmSync(from, { force: true });
      }
      syncDirectorySafely(src);
      moved += 1;
    }
    const state = readCareStoreState(root);
    if (state) {
      const existingPruned = Array.isArray(state.pruned_hashes) ? state.pruned_hashes.filter((h): h is string => typeof h === "string") : [];
      const newlyPruned = [...plan.drop].filter((h) => /^[0-9a-f]{64}$/.test(h));
      const merged = [...new Set([...existingPruned, ...newlyPruned])].sort();
      writeCareStoreState(root, {
        ...state,
        updated_at: now,
        pruned: { at: now, moved, kept: plan.keep.length, dir: archiveDir },
        pruned_hashes: merged,
      });
    }
    return { ok: true, moved, archiveDir };
  } catch (e: any) {
    return { ok: false, moved: 0, archiveDir: null, code: "prune_failed", error: String(e?.message ?? e) };
  }
}
