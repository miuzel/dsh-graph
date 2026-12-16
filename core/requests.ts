import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { appendEvent, nowIsoMs, readEvents, type GraphEvent } from "./events.ts";
import { readSupervisorSession, writeSupervisorSession } from "./ops.ts";
import { generateSecret } from "./service/credentials.ts";
import { atomicWrite, withLocalLock } from "./transaction.ts";

const ID = /^\d{12}\.[a-f0-9]{16}$/;
const HEX = /^[a-f0-9]{16}$/;
const AUTH_ID = /^auth-[a-f0-9]{12}$/;
const TOKEN = /^hmac-sha256:[a-f0-9]{32}$/;
const MAX_BYTES = 32768;
/**
 * g-669：人工作废允许「无法由当前权威验签」的在途纸条（签发权威已停止 / 仍存活但非本实例 /
 * token 或内容哈希被改）。这些失败都只影响**机器消费**的验签结论，不影响人手动作废：
 * 作废只把原件保留移动到 `requests/revoked/` 并追加审计事件，不产生任何生效/执行副作用。
 * 其余 `#verify` 失败（文件缺失、格式非法、无 created 等）仍是真错误，必须拒绝。
 */
const REVOCABLE_UNVERIFIED_REASONS = new Set([
  "skipped_live_foreign_authority",
  "invalidated_by_restart",
  "token_mismatch",
  "hash_mismatch",
  "timestamp_prefix_mismatch",
  "root_fingerprint_mismatch",
]);
const HOUR = 3_600_000;
const LEASE = 300_000;
const DIRS = ["todo", "doing", "done"] as const;
type Dir = typeof DIRS[number];
type Kind = "serve" | "dsh-plugin";
type Basis = "dsh-session-bound" | "web-session-cookie" | "trusted-local-bearer";
export type RequestIdentity = { session_id: string; actor: string; verified: boolean; auth_basis: Basis };
export type RequestInput = {
  source: RequestIdentity & { harness: string };
  target: { goal: string | null; action: "dispatch" | "review" | "nudge" | "note"; payload: Record<string, unknown> };
  reason: string;
};
type Authority = { kind: Kind; id: string };
type Unsigned = RequestInput & { schema_version: 1; created_at: string; nonce: string; root_fingerprint: string; authority: Authority };
type Note = Unsigned & { id: string; content_hash: string; token: string };
type Lease = {
  authority_id: string; kind: Kind; pid: number; root_fingerprint: string;
  started_at: string; heartbeat_at: string; lease_ttl_ms: number; stopped_at: string | null;
};
type History = { created?: GraphEvent; claimed?: GraphEvent; acked?: GraphEvent; rejected?: GraphEvent; revoked?: GraphEvent;
  /** g-667 追加（范围 B）：最近一条 `request.archived`（归档后的再次归档要能判 `already_archived`）。 */
  archived?: GraphEvent;
  last: GraphEvent };
type Receipt = { verdict: "accepted" | "deferred" | "rejected"; note: string; takeover_from?: string };
export type RequestSummary = Pick<Note, "id" | "created_at" | "source" | "target" | "reason">;

export class RequestError extends Error {
  readonly code: "E_INPUT" | "E_STORAGE" | "E_FORBIDDEN" | "E_NOT_INITIALIZED";
  readonly reason: string;
  constructor(code: RequestError["code"], reason: string) {
    super(reason);
    this.code = code;
    this.reason = reason;
  }
}
const input = (reason: string): never => { throw new RequestError("E_INPUT", reason); };
const errno = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const absent = (error: unknown) => errno(error) === "ENOENT";
function stat(path: string) {
  try { return fs.lstatSync(path); } catch (error) { if (!absent(error)) throw error; }
}
function unlink(path: string) {
  try { fs.unlinkSync(path); } catch (error) { if (!absent(error)) throw error; }
}
function boundedText(path: string) {
  const info = stat(path);
  if (!info) return undefined;
  if (!info.isFile() || info.size > MAX_BYTES) return "";
  const fd = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    if (!fs.fstatSync(fd).isFile()) return "";
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset > MAX_BYTES) return "";
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, offset)); }
    catch { return ""; }
  } finally { fs.closeSync(fd); }
}
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(x));
const shape = (x: unknown, keys: string[]): x is Record<string, unknown> => object(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
const matches = (x: unknown, re: RegExp): x is string => typeof x === "string" && re.test(x);
const timestamp = (x: unknown): x is string => matches(x, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}(?:Z|[+-]\d\d:\d\d)$/) && Number.isFinite(Date.parse(x));
const kind = (x: unknown): x is Kind => x === "serve" || x === "dsh-plugin";
const text = (x: unknown): x is string => typeof x === "string" && !!x.trim();
const verified = (x: Record<string, unknown>) => text(x.session_id) && text(x.actor) && typeof x.verified === "boolean"
  && (x.verified ? x.session_id !== "unknown" && x.auth_basis === "dsh-session-bound" : x.session_id === "unknown" && (x.auth_basis === "web-session-cookie" || x.auth_basis === "trusted-local-bearer"));
const reserved = new Set(["actor", "approval", "human", "token", "secret", "root", "__proto__", "constructor", "prototype"]);
function sortKeysDeep(x: unknown, depth = 0): unknown {
  if (depth > 64) return input("invalid_payload");
  if (x === null || typeof x === "boolean" || typeof x === "string" || (typeof x === "number" && Number.isFinite(x))) return x;
  if (Array.isArray(x)) return Array.from(x, item => sortKeysDeep(item, depth + 1));
  if (!object(x) || Object.getOwnPropertySymbols(x).length) return input("invalid_payload");
  return Object.fromEntries(Object.keys(x).sort().map(key => {
    if (reserved.has(key.toLowerCase())) return input("reserved_payload_key");
    return [key, sortKeysDeep(x[key], depth + 1)];
  }));
}
export function canonicalizeRequestPayload(p: Unsigned): string {
  return JSON.stringify([1, p.created_at, p.nonce, p.root_fingerprint, p.authority.kind, p.authority.id,
    p.source.harness, p.source.session_id, p.source.actor, p.source.verified, p.source.auth_basis,
    p.target.goal, p.target.action, sortKeysDeep(p.target.payload), p.reason]);
}
const sha = (algorithm: string, data: string, length: number) => createHash(algorithm).update(data, "utf8").digest("hex").slice(0, length);
export function requestRootFingerprint(root: string): string {
  const absolute = resolve(root);
  try { return sha("sha256", fs.realpathSync(absolute), 16); }
  catch (error) { if (!absent(error)) throw error; return sha("sha256", absolute, 16); }
}
const prefix = (date: string) => new Date(date).toISOString().slice(0, 16).replace(/[-T:]/g, "");
const unsignedKeys = ["schema_version", "created_at", "nonce", "root_fingerprint", "authority", "source", "target", "reason"];
function validUnsigned(x: Record<string, unknown>) {
  return x.schema_version === 1 && timestamp(x.created_at) && matches(x.nonce, HEX) && matches(x.root_fingerprint, HEX)
    && shape(x.authority, ["kind", "id"]) && kind(x.authority.kind) && matches(x.authority.id, AUTH_ID)
    && shape(x.source, ["harness", "session_id", "actor", "verified", "auth_basis"]) && text(x.source.harness) && verified(x.source)
    && (!x.source.verified || (x.authority.kind === "dsh-plugin" && x.source.harness === "dsh"))
    && shape(x.target, ["goal", "action", "payload"]) && (x.target.goal === null || text(x.target.goal))
    && ["dispatch", "review", "nudge", "note"].includes(x.target.action as string)
    && object(x.target.payload) && text(x.reason) && x.reason.length <= 2000;
}
function unsigned(x: Note): Omit<Note, "token"> {
  const { token: _token, ...data } = x;
  return data;
}
function integrity(p: Omit<Note, "token">, id: string, rootFp: string): string | undefined {
  if (prefix(p.created_at) !== id.slice(0, 12)) return "timestamp_prefix_mismatch";
  if (p.id !== id || p.content_hash !== id.slice(13) || sha("sha1", canonicalizeRequestPayload(p), 16) !== p.content_hash) return "hash_mismatch";
  if (p.root_fingerprint !== rootFp) return "root_fingerprint_mismatch";
}
/** `recovered` marks a receipt re-derived from the event log after a crash: it is NOT the
 *  originally signed credential, and readers must be able to tell the two apart (owner ruling #3). */
function render(p: Note, ack?: GraphEvent, recovered = false) {
  const d = ack?.details;
  const marker = recovered
    ? "\n> **注意：本回执由事件流崩溃恢复重建，不是原签署凭证。**\n> 原 `done/` 凭证未落盘或已丢失；以下回执内容从 `events.jsonl` 的 `request.created` + `request.acked` 重新派生，\n> 重建标记同样出现在回执段标题中，请勿将其当作原签署原件引用。\n"
    : "";
  const receipt = ack && d ? `\n## ${recovered ? "主管回执（崩溃恢复重建，非原签署凭证）" : "主管回执"}\n${marker}\n- 结单时间：${ack.ts}\n- 处理者：${d.acked_by_actor} (session_id=${d.acked_by_session}, verified=${d.verified}, auth_basis=${d.auth_basis})\n- 裁决结论：${d.verdict}\n- 说明：${d.note}\n` : "";
  // Escape literal CR in display as well as JSON frontmatter; file framing is LF-only.
  return `---\n${JSON.stringify(p, null, 2)}\n---\n\n## 请求说明\n\n${p.reason}\n${receipt}`.replace(/\r\n?/g, "\n");
}
const summary = ({ id, created_at, source, target, reason }: Note): RequestSummary => ({ id, created_at, source, target, reason });
const terminal = (h?: History) => h?.last.event === "request.cleaned" || h?.last.event === "request.gc_reclaimed"
  || h?.last.event === "request.revoked";
function conflict(h?: History) {
  if (terminal(h) || h?.last.event === "request.rejected") return "already_reclaimed_or_cleaned";
  if (h?.last.event === "request.acked") return "already_acked";
  if (h?.last.event === "request.claimed") return "already_claimed";
}

/** Local, trusted integration only. Adapters authenticate channels before invoking core. */
export class RequestAuthority {
  readonly #secret = Buffer.from(generateSecret(32), "hex");
  readonly #lease: Lease;
  readonly #root: string;
  readonly #timers: NodeJS.Timeout[] = [];
  readonly #doneTtl: number;
  readonly #unavailableReceipts = new Set<string>();
  #closed = false;
  get id() { return this.#lease.authority_id; }
  get rootFingerprint() { return this.#lease.root_fingerprint; }
  constructor(root: string, authorityKind: Kind, options: { doneTtlMs?: number } = {}) {
    if (!kind(authorityKind)) input("invalid_authority");
    this.#root = fs.realpathSync(resolve(root));
    if (!stat(join(this.#root, "events.jsonl"))?.isFile()) throw new RequestError("E_NOT_INITIALIZED", "graph_not_initialized");
    this.#doneTtl = options.doneTtlMs ?? 72 * HOUR;
    if (!Number.isFinite(this.#doneTtl) || this.#doneTtl < HOUR) input("invalid_done_ttl");
    const started_at = nowIsoMs();
    this.#lease = { authority_id: `auth-${randomBytes(6).toString("hex")}`, kind: authorityKind, pid: process.pid,
      root_fingerprint: requestRootFingerprint(this.#root), started_at, heartbeat_at: started_at, lease_ttl_ms: LEASE, stopped_at: null };
    this.#locked(() => {
      for (const dir of ["", ".authorities", ...DIRS]) {
        const path = this.#path(dir);
        if (!stat(path)) fs.mkdirSync(path);
        if (!stat(path)?.isDirectory()) this.#storage("directory_missing");
      }
      if (stat(this.#leasePath(this.id))) this.#storage("authority_id_collision");
      this.#writeLease();
    });
    const safe = (fn: () => void) => { try { fn(); } catch { console.error("[requests] maintenance_failed"); } };
    this.#timers.push(setInterval(() => safe(() => this.heartbeat()), 60_000).unref());
    const maintain = () => {
      safe(() => this.recoverRequests());
      safe(() => this.gcRequests());
    };
    this.#timers.push(setTimeout(() => {
      maintain();
      this.#timers.push(setInterval(maintain, 15 * 60_000).unref());
    }, 60_000).unref());
  }
  #path(dir: string, id?: string) { return join(this.#root, "requests", dir, id ? `${id}.md` : ""); }
  #leasePath(id: string) { return join(this.#path(".authorities"), `${id}.json`); }
  #writeLease() { atomicWrite(this.#leasePath(this.id), JSON.stringify(this.#lease) + "\n"); }
  #locked<T>(fn: () => T): T {
    if (this.#closed) throw new RequestError("E_FORBIDDEN", "authority_stopped");
    return withLocalLock(this.#root, "requests", () => {
      if (stat(this.#path(""))?.isSymbolicLink()) this.#storage("directory_missing");
      return fn();
    });
  }
  #directory(dir: string) { return !!stat(this.#path(dir))?.isDirectory(); }
  #storage(reason: string): never {
    console.error(`[requests] ${reason}`);
    throw new RequestError("E_STORAGE", reason);
  }
  #requireDirs(...dirs: string[]) { if (!dirs.every(dir => this.#directory(dir))) this.#storage("directory_missing"); }
  #checkId(id: string) { if (!matches(id, ID)) input("invalid_request_id"); }
  #sameRoot(fp: string) { if (!matches(fp, HEX) || fp !== this.rootFingerprint) input("root_fingerprint_mismatch"); }
  heartbeat() {
    this.#locked(() => { this.#requireDirs(".authorities"); this.#lease.heartbeat_at = nowIsoMs(); this.#writeLease(); });
  }
  close() {
    if (this.#closed) return;
    try { this.#locked(() => { this.#requireDirs(".authorities"); this.#lease.stopped_at = nowIsoMs(); this.#writeLease(); }); }
    finally { this.#closed = true; this.#secret.fill(0); this.#timers.forEach(clearTimeout); }
  }
  #token(canonical: string) {
    return `hmac-sha256:${createHmac("sha256", this.#secret).update(canonical, "utf8").digest("hex").slice(0, 32)}`;
  }
  #read(dir: Dir, id: string): { note: Note } | { reason: string } {
    let raw: string | undefined;
    try { raw = boundedText(this.#path(dir, id)); }
    catch (error) { if (absent(error)) return { reason: "file_missing" }; throw error; }
    if (raw === undefined) return { reason: "file_missing" };
    if (!raw.startsWith("---\n") || raw.includes("\r")) return { reason: "invalid_format" };
    const end = raw.indexOf("\n---\n", 4);
    if (end < 0) return { reason: "invalid_format" };
    try {
      const parsed: unknown = JSON.parse(raw.slice(4, end));
      if (!shape(parsed, [...unsignedKeys, "id", "content_hash", "token"]) || !validUnsigned(parsed)) return { reason: "invalid_format" };
      if (!matches(parsed.token, TOKEN)) return { reason: "token_mismatch" };
      const note = parsed as unknown as Note;
      const reason = integrity(note, id, this.rootFingerprint);
      return reason ? { reason } : { note };
    } catch { return { reason: "invalid_format" }; }
  }
  #history() {
    const byId = new Map<string, History>();
    for (const event of readEvents(this.#root)) {
      const id = event.details?.request_id;
      if (!matches(id, ID)) continue;
      const h = byId.get(id) ?? { last: event };
      switch (event.event) {
        case "request.created": if (byId.has(id)) continue; h.created = event; break;
        case "request.claimed": if (terminal(h) || h.acked || h.rejected) continue; h.claimed = event; break;
        case "request.acked": if (terminal(h) || h.acked || h.rejected) continue; h.acked = event; break;
        case "request.rejected": if (terminal(h) || h.acked || h.rejected) continue; h.rejected = event; break;
        case "request.cleaned": case "request.gc_reclaimed": if (terminal(h) && byId.has(id)) continue; break;
        // g-667（范围 B）：作废 = **终态**（同 cleaned/gc_reclaimed 的语义层级）。与它们的不同只在于
        // 原件**保留**在 `requests/revoked/`（审计可查），而不是删除。
        case "request.revoked":
          // g-671：已判拒但文件仍物理留在 todo/doing 的纸条允许人工作废 ⇒ 拒后作废是合法终态，
          // 必须让 revoked 成为最后事件（否则重复作废会回落到 not_in_flight，且终态投影失灵）。
          // g-674：被拒 / 已被回收（gc_reclaimed）的纸条同样允许作废（含无文件的纯事件终态），
          // 故 revoked 可覆盖 rejected / gc_reclaimed；但 acked、已归档、cleaned、已 revoked
          // 仍不允许被覆盖（与 revokeRequest 的拒绝面保持一致）。
          if (h.acked || h.revoked || h.archived || h.last.event === "request.cleaned") continue;
          h.revoked = event; break;
        // g-667：归档是**终态之后**的显式清理，记进 last 以便幂等判定；不改变 created/acked 的语义。
        // 归档之后可能再作废（「作废可删除已 delivered 目标的相关记录」的审计底线正是靠这里的先后次序守住）。
        // g-672：与 `request.revoked` 分支同口径补上 `terminal(h)` 守卫 —— 归档**不得**覆盖 cleaned /
        // gc_reclaimed / revoked 这些真终态。缺这一条时，合成的乱序序列 `rejected → revoked → archived`
        // 会把 `last` 改成 archived，看板投影（`foldEvents` 的 `f.archived` 先于 `f.revoked` 分流）
        // 随即把**已作废**的纸条从 `revoked` 桶里隐藏掉。公开 API 侧 `archiveDoneRequest` 对
        // `last.event === "request.revoked"` 早已返回 `already_revoked`，故这是纵深对称加固，
        // 不改任何可达的行为；archived 仍是「终态之后」的记录（acked/rejected 的前提不变）。
        case "request.archived": if (terminal(h) || (!h.acked && !h.rejected)) continue; h.archived = event; break;
        default: continue;
      }
      h.last = event;
      byId.set(id, h);
    }
    return byId;
  }
  #event(event: string, id: string, details: Record<string, unknown>, actor = "system:requests", ts = nowIsoMs()) {
    return appendEvent(this.#root, { event: `request.${event}`, ts, actor, details: { ...details, request_id: id } });
  }
  #reject(id: string, reason: string, h?: History, extra?: Record<string, unknown>) {
    if (h?.rejected || terminal(h) || h?.acked) return;
    this.#event("rejected", id, { reason, ...extra });
    console.error(`[requests] rejected id=${id} reason=${reason} current=${this.id}`);
  }
  #stopped(id: string): number | undefined {
    if (!matches(id, AUTH_ID)) return undefined;
    this.#requireDirs(".authorities");
    const raw = boundedText(this.#leasePath(id));
    if (raw === undefined) return 0;
    let l: Lease;
    try { l = JSON.parse(raw); } catch { return undefined; }
    if (!l || l.authority_id !== id || l.root_fingerprint !== this.rootFingerprint || !timestamp(l.heartbeat_at)
      || !Number.isSafeInteger(l.pid) || l.pid <= 0 || l.lease_ttl_ms !== LEASE) return undefined;
    if (timestamp(l.stopped_at)) return Date.parse(l.stopped_at);
    try { process.kill(l.pid, 0); return undefined; }
    catch (error) {
      const beat = Date.parse(l.heartbeat_at);
      if (errno(error) === "ESRCH") return beat;
      if (errno(error) !== "EPERM" && Date.now() - beat > 3 * LEASE) return beat + 3 * LEASE;
    }
  }
  #owner(h: History | undefined, note?: Note): string | undefined {
    const id = h?.created?.details.authority?.id ?? note?.authority.id;
    return matches(id, AUTH_ID) ? id : undefined;
  }
  #verify(dir: Dir, id: string, h?: History): { note: Note } | { reason: string } {
    // Event ownership takes precedence even if a foreign file has been damaged.
    // g-667 返工 BLOCKER#4：不再有「接管」旁路 —— 非本实例签署的纸条一律按外部权威处理
    // （仍在世 ⇒ skipped_live_foreign_authority；已停止 ⇒ invalidated_by_restart）。
    const owner = this.#owner(h);
    if (owner && owner !== this.id) return { reason: this.#stopped(owner) === undefined ? "skipped_live_foreign_authority" : "invalidated_by_restart" };
    const read = this.#read(dir, id);
    if ("reason" in read) return read;
    const p = read.note;
    if (p.authority.id !== this.id) {
      return { reason: this.#stopped(p.authority.id) === undefined ? "skipped_live_foreign_authority" : "invalidated_by_restart" };
    }
    // 走到这里必是本实例自己签署的纸条 ⇒ 形态与 HMAC 都必须复算通过。
    if (p.authority.kind !== this.#lease.kind) return { reason: "token_mismatch" };
    if (!timingSafeEqual(Buffer.from(p.token), Buffer.from(this.#token(canonicalizeRequestPayload(p))))) return { reason: "token_mismatch" };
    if (!h?.created) return { reason: "unlogged_file" };
    return read;
  }
  #ids(dir: Dir) {
    return fs.readdirSync(this.#path(dir)).filter(name => name.endsWith(".md") && ID.test(name.slice(0, -3))).map(name => name.slice(0, -3));
  }
  createRequest(data: RequestInput, expectedRootFp: string): RequestSummary {
    this.#sameRoot(expectedRootFp);
    return this.#locked(() => {
      this.#requireDirs(...DIRS);
      if (!shape(data, ["source", "target", "reason"])) return input("invalid_format");
      const history = this.#history();
      const created_at = nowIsoMs();
      for (let attempt = 0; attempt < 3; attempt++) {
        const p = { ...data, schema_version: 1 as const, created_at, nonce: randomBytes(8).toString("hex"),
          root_fingerprint: this.rootFingerprint, authority: { kind: this.#lease.kind, id: this.id } };
        if (!validUnsigned(p)) return input("invalid_format");
        const canonical = canonicalizeRequestPayload(p);
        const content_hash = sha("sha1", canonical, 16);
        const id = `${prefix(created_at)}.${content_hash}`;
        if (history.has(id) || DIRS.some(dir => stat(this.#path(dir, id)))) continue;
        const note: Note = { ...p, target: { ...p.target, payload: sortKeysDeep(p.target.payload) as Record<string, unknown> }, id, content_hash, token: this.#token(canonical) };
        const display = render(note);
        if (Buffer.byteLength(display) > MAX_BYTES) return input("request_too_large");
        this.#event("created", id, unsigned(note), note.source.actor);
        atomicWrite(this.#path("todo", id), display);
        return summary(note);
      }
      return this.#storage("request_id_collision");
    });
  }
  listVerifiedRequests(expectedRootFp: string) {
    this.#sameRoot(expectedRootFp);
    return this.#locked(() => {
      this.#requireDirs("todo");
      const history = this.#history();
      const diagnostics: Record<string, number> = { rejected_invalid_token: 0, rejected_tampered_hash: 0, skipped_live_foreign_authority: 0 };
      const pending: RequestSummary[] = [];
      for (const id of this.#ids("todo")) {
        const h = history.get(id);
        if (conflict(h) && h?.last.event !== "request.rejected") continue;
        const result = this.#verify("todo", id, h);
        if ("note" in result) { if (!h?.rejected) pending.push(summary(result.note)); continue; }
        const reason = result.reason;
        const key = reason === "token_mismatch" ? "rejected_invalid_token" : reason === "hash_mismatch" ? "rejected_tampered_hash" : reason;
        diagnostics[key] = (diagnostics[key] ?? 0) + 1;
        if (reason !== "skipped_live_foreign_authority" && reason !== "file_missing") this.#reject(id, reason, h);
      }
      pending.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.slice(13).localeCompare(b.id.slice(13)));
      return { pending, diagnostics };
    });
  }
  /**
   * g-667 返工 BLOCKER#4：**纯只读**验签扫描（看板 GET 投影专用）。
   *
   * 与 `listVerifiedRequests` 的判定口径逐字相同（同一 `#verify`、同一 `conflict`、同一 diagnostics 键），
   * 唯一差别：**绝不写盘** —— 不 `#event`、不 `#reject`、不建目录、不移动文件。
   *
   * 为什么必须分开：旧实现让只读 GET（`readBoardNotes`）调用 `listVerifiedRequests`，而后者在验签失败时
   * 会 `#reject` 写 `request.rejected` 到 `events.jsonl`，并先调 `recoverRequests()` 移动文件 ——
   * **一次页面刷新就能改写审计链**。只读入口不得有任何副作用，故单列本方法；
   * 真正的「判死 + 落事件」仍只发生在写通道（消费/认领/GC）里。
   */
  inspectVerifiedRequests(expectedRootFp: string) {
    this.#sameRoot(expectedRootFp);
    return this.#locked(() => {
      // 与 `listVerifiedRequests` 同口径：目录不在 ⇒ 视为「无可消费纸条」的存储缺失，由调用方兜底。
      this.#requireDirs("todo");
      const history = this.#history();
      const diagnostics: Record<string, number> = { rejected_invalid_token: 0, rejected_tampered_hash: 0, skipped_live_foreign_authority: 0 };
      const pending: RequestSummary[] = [];
      for (const id of this.#ids("todo")) {
        const h = history.get(id);
        if (conflict(h) && h?.last.event !== "request.rejected") continue;
        const result = this.#verify("todo", id, h);
        if ("note" in result) { if (!h?.rejected) pending.push(summary(result.note)); continue; }
        const reason = result.reason;
        const key = reason === "token_mismatch" ? "rejected_invalid_token" : reason === "hash_mismatch" ? "rejected_tampered_hash" : reason;
        diagnostics[key] = (diagnostics[key] ?? 0) + 1;
      }
      pending.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.slice(13).localeCompare(b.id.slice(13)));
      return { pending, diagnostics };
    });
  }
  #consume<T>(id: string, caller: RequestIdentity, op: "claim" | "ack", fn: () => T): T {
    const run = () => {
      const allowed = object(caller) && verified(caller) && (this.#lease.kind === "serve"
        ? caller.auth_basis === "trusted-local-bearer" && caller.actor === "mcp:local-service"
        : caller.verified && caller.session_id === readSupervisorSession(this.#root) && caller.actor === `agent:${caller.session_id}`);
      if (!allowed) {
        const now = Date.now();
        if (!readEvents(this.#root).some(ev => ev.event === "request.consume_denied" && ev.details.endpoint === op && now - Date.parse(ev.ts) < 10_000)) {
          this.#event("consume_denied", id, { reason: "unauthorized_consumer", endpoint: op });
        }
        throw new RequestError("E_FORBIDDEN", "unauthorized_consumer");
      }
      return fn();
    };
    return this.#lease.kind === "dsh-plugin" ? withLocalLock(this.#root, "project.yaml", run) : run();
  }
  claimRequest(id: string, caller: RequestIdentity, expectedRootFp: string) {
    this.#checkId(id); this.#sameRoot(expectedRootFp);
    const denied = (reason: string) => ({ claimed: false as const, reason });
    return this.#locked(() => {
      this.#requireDirs("todo", "doing");
      return this.#consume(id, caller, "claim", () => {
        const h = this.#history().get(id);
        const prior = conflict(h);
        if (prior) return denied(prior);
        const path = this.#path("todo", id), doing = this.#path("doing", id), done = this.#path("done", id);
        if (this.#directory("done") && stat(done)) return denied("already_acked");
        if (stat(doing)) return denied("already_claimed");
        const result = this.#verify("todo", id, h);
        if ("reason" in result) {
          if (!["file_missing", "skipped_live_foreign_authority"].includes(result.reason)) this.#reject(id, result.reason, h);
          return denied(result.reason);
        }
        const claim_tx_id = randomBytes(8).toString("hex");
        this.#event("claimed", id, { claim_tx_id, claimed_by_actor: caller.actor, claimed_by_session: caller.session_id,
          verified: caller.verified, auth_basis: caller.auth_basis }, caller.actor);
        try { fs.renameSync(path, doing); }
        catch (error) {
          if (!absent(error)) throw error;
          const recent = this.#history().get(id);
          if (!this.#directory("todo") || !this.#directory("doing")) {
            this.#event("rejected", id, { reason: "claim_rename_directory_missing", claim_tx_id });
            return this.#storage("directory_missing");
          }
          const state = conflict(recent);
          if (state === "already_reclaimed_or_cleaned") return denied(state);
          if (state === "already_acked" || (this.#directory("done") && stat(done))) return denied("already_acked");
          if (stat(doing) || (recent?.claimed && recent.claimed.details.claim_tx_id !== claim_tx_id)) return denied("already_claimed");
          this.#reject(id, "claim_rename_file_missing", recent, { claim_tx_id });
          return denied("file_missing");
        }
        return { claimed: true as const, request: summary(result.note), claim_tx_id };
      });
    });
  }
  ackRequest(id: string, caller: RequestIdentity, receipt: Receipt, expectedRootFp: string) {
    this.#checkId(id); this.#sameRoot(expectedRootFp);
    if (!receipt || !["accepted", "deferred", "rejected"].includes(receipt.verdict) || typeof receipt.note !== "string" || receipt.note.length > 2000) input("invalid_receipt");
    const denied = (reason: string) => ({ acked: false as const, reason });
    return this.#locked(() => {
      this.#requireDirs("doing", "done");
      return this.#consume(id, caller, "ack", () => {
        const h = this.#history().get(id);
        if (!h?.claimed || h.last.event !== "request.claimed") return denied(conflict(h) ?? "not_claimed");
        const result = this.#verify("doing", id, h);
        if ("reason" in result) {
          if (!["file_missing", "skipped_live_foreign_authority"].includes(result.reason)) this.#reject(id, result.reason, h);
          return denied(result.reason);
        }
        const previous = h.claimed.details.claimed_by_session;
        const changed = this.#lease.kind === "dsh-plugin" && previous !== caller.session_id;
        if (changed && receipt.takeover_from !== previous) return denied("claimed_by_previous_supervisor");
        if (!changed && receipt.takeover_from !== undefined) return denied("invalid_takeover");
        const fields = { verdict: receipt.verdict, note: receipt.note, acked_by_actor: caller.actor,
          acked_by_session: caller.session_id, verified: caller.verified, auth_basis: caller.auth_basis,
          ...(changed ? { takeover_from: previous } : {}) };
        const ts = nowIsoMs();
        const display = render(result.note, { event: "request.acked", ts, actor: caller.actor, details: fields });
        if (Buffer.byteLength(display) > MAX_BYTES) return input("request_too_large");
        this.#event("acked", id, fields, caller.actor, ts);
        atomicWrite(this.#path("done", id), display);
        unlink(this.#path("doing", id));
        return { acked: true as const };
      });
    });
  }
  // g-667 返工 BLOCKER#4：`claimLegacyAuthority` 与 `#adopted` 已**整体删除**（数据丢失级缺陷）。
  //
  // 旧实现把旧权威加进 `#adopted` ⇒ `#verify`/`gcRequests` 里 `foreign` 变 false；但 "本实例签署"的
  // 判据 `validOwn` 用的是**本实例**的新密钥复算 HMAC，对旧权威签的 token 必败 ⇒ `malformed=true`
  // ⇒ 纸条当场写 `request.rejected`，并在 1 小时后由 `gcRequests()` 判 `malformed_or_tampered` 硬删。
  // 同时它在**共享消费权威**上跳过 HMAC 校验，违背 g-659「不接收无法验签旧权威纸条供机器消费」的契约，
  // 且不检查旧权威是否已停止就接管，破坏多权威隔离。
  //
  // 现行语义：旧权威留下的纸条保持 `invalidated_by_restart`（**不判死、不改写、不删除**），
  // 只读投影（`core/board-notes.ts#readBoardNotes`）按事件流如实展示它们；由人类决定如何处置。

  /**
   * g-667：**归档**已完成的纸条（`done/` → `requests/archive/<YYYY-MM>/<id>.md`）。
   *
   * 为什么是归档而不是删除：`events.jsonl` 是只追加的审计日志，纸条文件删了事件还在会形成孤儿事件。
   * 归档**保留原件**（人读回执不丢），只把它移出三态目录 ⇒ 下一次列表/验签不再扫描它，UI 与上下文
   * 带宽都随之下降；同时在事件流补一条 `request.archived`，审计链完整（谁、何时、为什么）。
   *
   * 硬边界（g-667 判据扩展）：
   *  · **只作用于 done/**：未完成的纸条（无 `request.acked` 且无 `request.rejected`）一律拒绝；
   *    `todo/`（含 doing）不由此通道清理 —— 那是既有 `doing_stale` / `dead_authority_*` 语义，不动；
   *  · **绝不自动**：只有显式调用（人类在面板点、主管显式动作）才归档，没有定时器；
   *  · 幂等：已归档过（历史末条是 `request.archived`）⇒ `archived: false, reason: "already_archived"`；
   *  · `reason` 只做审计留痕，不让调用方借此影响状态机。
   *
   * 事件：`request.archived`（details：`reason` / `from` = "done" / `archived_to` = 相对路径）。
   */
  archiveDoneRequest(id: string, actor: string, expectedRootFp: string, reason = "manual_archive") {
    this.#checkId(id); this.#sameRoot(expectedRootFp);
    return this.#locked(() => {
      this.#requireDirs("done");
      const h = this.#history().get(id);
      if (!h?.created) return { archived: false as const, reason: "not_found" };
      if (h.last.event === "request.archived") return { archived: false as const, reason: "already_archived" };
      // g-667（范围 B）：已作废的纸条原件在 `requests/revoked/`，归档不接管它（作废已是终态、审计链已完整）。
      if (h.last.event === "request.revoked") return { archived: false as const, reason: "already_revoked" };
      if (h.last.event === "request.cleaned" || h.last.event === "request.gc_reclaimed") return { archived: false as const, reason: conflict(h) ?? "terminal" };
      if (!h.acked && !h.rejected) return { archived: false as const, reason: "not_completed" };
      const src = this.#path("done", id);
      if (!stat(src)) return { archived: false as const, reason: "not_in_done" };
      // 归档目录按年月分桶（`done` 事件的月份）；保留原件，绝不删。
      const month = String(h.acked?.ts ?? h.rejected?.ts ?? h.created.ts ?? "").slice(0, 7).replace(/[^0-9-]/g, "") || "unknown";
      const destDir = this.#path(`archive/${month}`);
      if (!stat(destDir)) fs.mkdirSync(destDir, { recursive: true });
      const dest = join(destDir, `${id}.md`);
      const rel = `requests/archive/${month}/${id}.md`;
      this.#event("archived", id, { reason: String(reason).slice(0, 200), from: "done", archived_to: rel }, actor);
      fs.renameSync(src, dest);
      return { archived: true as const, archived_to: rel };
    });
  }

  /**
   * g-667 追加（负责人 2026-12-15，范围 B）：**作废**在途纸条（`todo/` 或 `doing/` → `requests/revoked/`）。
   *
   * 为什么需要：`todo/` 里写错/发不出去的纸条此前没有任何撤回通道；`doing/` 被领用后卡死只能等 24h
   * `doing_stale` 自动回收。负责人要的是「让用户自己决定」——**手动作废是新增通道，不是替代**：
   * `doing_stale` / `dead_authority_*` 的回收判定一行未改（见 `gcRequests`）。
   *
   * 为什么是「移入 `revoked/`」而不是物理删除：`events.jsonl` 是只追加的审计日志，删掉原件会让
   * 事件流变成孤儿链。「作废」= 离开原泳道 + 原件保留 + 补写 `request.revoked`，三者缺一不可。
   *
   * 硬边界：
   *  · **只作用于 todo/ 与 doing/**：`done/`（含已归档）不由此通道处理 —— 已 delivered 目标的回执
   *    必须原样保留（审计底线）；`archiveDoneRequest` 也拒绝接管已作废的纸条；
   *  · **绝不自动**：只有显式调用（人类在面板点完确认、或主管显式动作）才作废，没有定时器；
   *  · **先移动、后落事件**（同一把锁内）：移动失败 ⇒ 零副作用（无事件、不改状态）；
   *    事件落盘时原件必然已在 `revoked/`，故不存在「已作废但仍留在 todo/」的中间态被读到。
   *    `appendEvent` 是 `appendFileSync` 追加（O_APPEND），`events.jsonl` 只追加不改写；
   *  · **幂等**：已作废 ⇒ `revoked: false, reason: "already_revoked"`；
   *  · **g-669 验签边界分两类**：本实例签署且验签通过 ⇒ 照常作废（事件 `verified: true`）；
   *    无法由当前权威验签（外部/已停权威、token/哈希不符）⇒ 仍允许人工作废，但事件**必须**
   *    如实记录 `verified: false` / `verify_reason` / 原 `authority_id`，绝不伪造成已验签。
   *    文件缺失、格式非法、无 created 事件等真错误仍拒绝；`claimRequest`/`ackRequest`/
   *    `listVerifiedRequests`/`inspectVerifiedRequests` 的机器消费验签 fail-closed 语义**不变**。
   *  · `reason` 只做审计留痕（截断 200 字符），不让调用方借此影响状态机。
   *
   * 事件：`request.revoked`（details：`reason` / `from` = "todo"|"doing" / `revoked_by` / `revoked_to`
   * 相对路径 / `verified` /（验签未过时）`verify_reason` / 原 `authority_id`（及 `authority_kind`）
   * / `claimed_by_actor`（仅 doing：用户需要知道「谁被强行中断」））。
   */
  revokeRequest(id: string, actor: string, expectedRootFp: string, reason = "manual_revoke") {
    this.#checkId(id); this.#sameRoot(expectedRootFp);
    return this.#locked(() => {
      const h = this.#history().get(id);
      if (!h?.created) return { revoked: false as const, reason: "not_found" };
      if (h.revoked) return { revoked: false as const, reason: "already_revoked" };
      // 已归档（含已判拒后归档）不由作废通道接管；cleaned 仍是终态拒绝（先于 acked 判定，
      // 保持既有原因码 already_reclaimed_or_cleaned；非 acked 的 cleaned 也不得误放行）。
      if (h.archived || h.last.event === "request.archived") return { revoked: false as const, reason: "not_in_flight" };
      if (h.last.event === "request.cleaned") return { revoked: false as const, reason: conflict(h) ?? "terminal" };
      // 已结单 ⇒ 不在在途泳道，不由此通道处理（done/ 的清理归归档通道）。
      // g-671：已判拒（request.rejected）不再直接拒绝 —— 重启判拒遗留的文件仍物理留在 todo/doing，
      // 人工作废必须能清理它；是否真在泳道由下面的物理位置判定。
      if (h.acked) return { revoked: false as const, reason: "not_in_flight" };
      // 目录只当**物理位置**用：状态归事件流，文件在哪个泳道决定「从哪移走」。
      const inTodo = !!stat(this.#path("todo", id));
      const inDoing = !!stat(this.#path("doing", id));
      const from: "todo" | "doing" | null = inDoing ? "doing" : inTodo ? "todo" : null;
      // g-674：被拒 / 已被回收（gc_reclaimed，且未 acked）是纯事件终态来源 —— 原件可能已被 GC 移除。
      const eventSource: "rejected" | "gc_reclaimed" | null =
        h.last.event === "request.rejected" ? "rejected"
        : h.last.event === "request.gc_reclaimed" ? "gc_reclaimed" : null;
      if (!from) {
        // 同类目录里若仍有原件（异常残留）⇒ 仍按「不在在途泳道」拒绝，避免事件与原件状态撕裂。
        if (stat(this.#path("done", id))) return { revoked: false as const, reason: "not_in_flight" };
        if (!eventSource) return { revoked: false as const, reason: "not_in_flight" };
        // 无文件可移：只追加审计事件（不移动任何文件、不写 revoked_to），如实标注未验签原因。
        const createdAuthority = h.created.details.authority;
        const originalAuthorityId = matches(createdAuthority?.id, AUTH_ID) ? createdAuthority.id : "unknown";
        const originalAuthorityKind = kind(createdAuthority?.kind) ? createdAuthority.kind : undefined;
        this.#event("revoked", id, {
          reason: String(reason).slice(0, 200), from: eventSource, revoked_by: String(actor).slice(0, 200),
          verified: false, verify_reason: "file_missing",
          authority_id: originalAuthorityId,
          ...(originalAuthorityKind ? { authority_kind: originalAuthorityKind } : {}),
          ...(h.claimed ? {
            claimed_by_actor: String(h.claimed.details.claimed_by_actor ?? ""),
            claimed_by_session: String(h.claimed.details.claimed_by_session ?? ""),
          } : {}),
        }, actor);
        return { revoked: true as const, from: eventSource };
      }
      // g-669：验签不通过分两类 ——
      //  · 外部/已停权威或篡改（REVOCABLE_UNVERIFIED_REASONS）⇒ 人工作废仍可执行，但如实标注；
      //  · 文件缺失/格式非法/根目录异常等真错误 ⇒ 仍然拒绝（零副作用）。
      // 机器消费入口（claim/ack/listVerified/inspectVerified）不经过这里，仍严格 fail-closed。
      const verification = this.#verify(from, id, h);
      let verifiedOwn = false;
      let verifyReason: string | undefined;
      if ("reason" in verification) {
        if (!REVOCABLE_UNVERIFIED_REASONS.has(verification.reason)) {
          return { revoked: false as const, reason: verification.reason };
        }
        verifyReason = verification.reason;
      } else {
        verifiedOwn = true;
      }
      const createdAuthority = h.created.details.authority;
      const originalAuthorityId = matches(createdAuthority?.id, AUTH_ID) ? createdAuthority.id : "unknown";
      const originalAuthorityKind = kind(createdAuthority?.kind) ? createdAuthority.kind : undefined;
      const destDir = this.#path("revoked");
      if (!stat(destDir)) fs.mkdirSync(destDir, { recursive: true });
      const dest = join(destDir, `${id}.md`);
      // 先移动再落事件：移动失败 ⇒ 零副作用（不写事件、不改状态）；事件落盘后文件必然已在 revoked/。
      try { fs.renameSync(this.#path(from, id), dest); }
      catch (error) {
        if (!absent(error)) throw error;
        return this.#storage("revoke_rename_failed");
      }
      const rel = `requests/revoked/${id}.md`;
      const claimedBy = from === "doing" ? String(h.claimed?.details?.claimed_by_actor ?? "") : "";
      this.#event("revoked", id, {
        reason: String(reason).slice(0, 200), from, revoked_by: String(actor).slice(0, 200), revoked_to: rel,
        verified: verifiedOwn,
        ...(verifiedOwn ? {} : { verify_reason: verifyReason }),
        authority_id: originalAuthorityId,
        ...(originalAuthorityKind ? { authority_kind: originalAuthorityKind } : {}),
        ...(from === "doing" ? { claimed_by_actor: claimedBy, claimed_by_session: String(h.claimed?.details?.claimed_by_session ?? "") } : {}),
      }, actor);
      return { revoked: true as const, from, revoked_to: rel };
    });
  }

  cleanDoneRequest(id: string, caller: RequestIdentity, expectedRootFp: string) {
    this.#checkId(id); this.#sameRoot(expectedRootFp);
    return this.#locked(() => {
      this.#requireDirs("done");
      const h = this.#history().get(id);
      const src = h?.created?.details.source;
      if (!src || !object(caller) || !verified(caller) || !(["actor", "session_id", "verified", "auth_basis"] as const).every(key => caller[key] === src[key])) {
        throw new RequestError("E_FORBIDDEN", "not_request_source");
      }
      const owner = this.#owner(h);
      if (owner !== this.id && (!owner || this.#stopped(owner) === undefined)) throw new RequestError("E_FORBIDDEN", "foreign_authority");
      if (h?.last.event !== "request.acked") return { cleaned: false, reason: conflict(h) ?? "not_acked" };
      this.#event("cleaned", id, {}, caller.actor);
      unlink(this.#path("done", id));
      return { cleaned: true };
    });
  }
  #removeAll(id: string) { for (const dir of DIRS) unlink(this.#path(dir, id)); }
  recoverRequests() {
    return this.#locked(() => {
      this.#requireDirs(...DIRS);
      const byId = this.#history();
      const diagnostics = { moved: 0, rebuilt: 0, removed: 0, missing: 0, skipped_live_foreign_authority: 0, unavailable_signing_authority: 0, orphaned_claimed: 0 };
      for (const [id, h] of byId) {
        const owner = this.#owner(h);
        if (owner && owner !== this.id && this.#stopped(owner) === undefined) { diagnostics.skipped_live_foreign_authority++; continue; }
        if (terminal(h)) {
          if (DIRS.some(dir => stat(this.#path(dir, id)))) { this.#removeAll(id); diagnostics.removed++; }
        } else if (h.last.event === "request.created") {
          if (!DIRS.some(dir => stat(this.#path(dir, id)))) diagnostics.missing++;
        } else if (h.last.event === "request.claimed" && stat(this.#path("todo", id))) {
          if (stat(this.#path("doing", id))) continue;
          if (owner !== this.id) {
            // Double fault: the old authority committed request.claimed but died before renameSync, and
            // its signing key is gone. We cannot re-verify, cannot claim it ourselves and GC skips it
            // (liveness/`!h.claimed` guards). Record an explicit diagnostic once instead of leaving the
            // file to linger in todo/ with no trace. No move, no delete: the note is not ours to consume.
            if (terminal(h) || h.acked || h.rejected) continue;
            this.#reject(id, "claimed_todo_orphaned_foreign_authority", h);
            diagnostics.orphaned_claimed++;
            continue;
          }
          const verified = this.#verify("todo", id, h);
          if ("note" in verified) { fs.renameSync(this.#path("todo", id), this.#path("doing", id)); diagnostics.moved++; }
          else this.#reject(id, verified.reason, h);
        } else if (h.last.event === "request.acked" && h.created) {
          const done = this.#path("done", id);
          const current = boundedText(done);
          if (owner !== this.id) {
            // Old signing key is irretrievable. A surviving file may supply its opaque token
            // only for display; no foreign token is ever accepted for machine consumption.
            const surviving = DIRS.map(dir => this.#read(dir, id)).find(r => "note" in r && r.note.authority.id === owner);
            if (!surviving || !("note" in surviving)) {
              diagnostics.unavailable_signing_authority++;
              if (!this.#unavailableReceipts.has(id)) {
                this.#unavailableReceipts.add(id);
                console.error(`[requests] done recovery unavailable id=${id} reason=signing_authority_unavailable`);
              }
              continue;
            }
            const p = this.#fromCreated(h.created);
            if (!p || canonicalizeRequestPayload(p) !== canonicalizeRequestPayload(surviving.note)) continue;
            const token = surviving.note.token;
            // "Whether done/ must be rewritten" and "whether todo/doing residue must be cleared" are
            // separate concerns: never let the rewrite decision skip the cleanup below (§10.2 ⑤).
            const original = render({ ...p, token }, h.acked);
            const rebuilt = render({ ...p, token }, h.acked, true);
            if (current !== original && current !== rebuilt) { atomicWrite(done, rebuilt); diagnostics.rebuilt++; }
          } else {
            const p = this.#fromCreated(h.created);
            if (!p) continue;
            const token = this.#token(canonicalizeRequestPayload(p));
            // A re-derived receipt is explicitly marked (owner ruling #3) and is never the
            // byte-identical original, so a reader can always tell the two apart. Existing content
            // that already matches the original (intact) or the rebuilt form is left untouched.
            const original = render({ ...p, token }, h.acked);
            const rebuilt = render({ ...p, token }, h.acked, true);
            if (current !== original && current !== rebuilt) { atomicWrite(done, rebuilt); diagnostics.rebuilt++; }
          }
          unlink(this.#path("todo", id)); unlink(this.#path("doing", id));
        }
      }
      for (const dir of ["todo", "doing"] as const) {
        for (const id of this.#ids(dir)) {
          const h = byId.get(id);
          if (h?.claimed || h?.rejected || terminal(h) || h?.acked || (dir === "todo" && h?.created)) continue;
          const result = this.#verify(dir, id, h);
          const reason = "reason" in result ? result.reason : "state_mismatch";
          if (reason !== "skipped_live_foreign_authority") this.#reject(id, reason, this.#history().get(id));
        }
      }
      if (diagnostics.moved || diagnostics.rebuilt || diagnostics.removed) console.error("[requests] recovered committed request state");
      return diagnostics;
    });
  }
  #fromCreated(ev: GraphEvent): Omit<Note, "token"> | undefined {
    const { request_id: id, ...d } = ev.details;
    if (!matches(id, ID) || !shape(d, [...unsignedKeys, "id", "content_hash"]) || !validUnsigned(d)) return;
    const p = d as unknown as Omit<Note, "token">;
    if (!integrity(p, id, this.rootFingerprint)) return p;
  }
  gcRequests() {
    return this.#locked(() => {
      this.#requireDirs(...DIRS, ".authorities");
      const byId = this.#history();
      const now = Date.now();
      const out = { reclaimed: 0, skipped_live_foreign_authority: 0 };
      const reclaimed = new Set<string>();
      for (const dir of DIRS) for (const id of this.#ids(dir)) {
        if (reclaimed.has(id)) continue;
        const h = byId.get(id);
        const read = this.#read(dir, id);
        const p = "note" in read ? read.note : undefined;
        const owner = this.#owner(h, p);
        const foreign = owner !== undefined && owner !== this.id;
        const stopped = foreign ? this.#stopped(owner) : undefined;
        if (foreign && stopped === undefined) { out.skipped_live_foreign_authority++; continue; }
        if (terminal(h)) { this.#removeAll(id); reclaimed.add(id); continue; }
        const mtime = stat(this.#path(dir, id))?.mtimeMs;
        if (mtime === undefined) continue;
        let reason: string | undefined;
        const validOwn = p && !foreign && p.authority.kind === this.#lease.kind && timingSafeEqual(Buffer.from(p.token), Buffer.from(this.#token(canonicalizeRequestPayload(p))));
        const malformed = !p || !h?.created || (!foreign && !validOwn) || (dir === "doing" && !h?.claimed);
        if (malformed) {
          if (!h?.rejected && !h?.acked) this.#reject(id, "malformed_or_tampered", h);
          const first = h?.rejected ? Date.parse(h.rejected.ts) : h?.acked ? Math.max(mtime, Date.parse(h.acked.ts)) : now;
          if (now - first >= HOUR) reason = "malformed_or_tampered";
        } else if (dir === "done" && now - (h.acked ? Date.parse(h.acked.ts) : mtime) >= this.#doneTtl) reason = "done_ttl";
        else if (dir === "doing" && !h.acked && now - Date.parse(h.claimed!.ts) >= 24 * HOUR) reason = foreign ? "dead_authority_doing_stale" : "doing_stale";
        else if (dir === "todo" && !h.acked && !h.claimed && foreign && now - Math.max(stopped!, Date.parse(p.created_at)) >= HOUR) reason = "dead_authority_invalidated";
        if (!reason) continue;
        this.#event("gc_reclaimed", id, { dir, reason });
        this.#removeAll(id);
        reclaimed.add(id);
        out.reclaimed++;
      }
      return out;
    });
  }
}
