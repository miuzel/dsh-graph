import assert from "node:assert/strict";
import crypto, { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { appendEvent, readEvents } from "../events.ts";
import { RequestAuthority, canonicalizeRequestPayload, type RequestIdentity, type RequestInput } from "../requests.ts";

const bearer: RequestIdentity = { session_id: "unknown", actor: "mcp:local-service", verified: false, auth_basis: "trusted-local-bearer" };
const input: RequestInput = { source: { ...bearer, harness: "codex" }, target: { goal: "g-659", action: "note", payload: {} }, reason: "review intent only" };
const receipt = { verdict: "accepted" as const, note: "reviewed in full" };
const hour = 3_600_000;
const dsh = (id: string): RequestIdentity => ({ session_id: id, actor: `agent:${id}`, verified: true, auth_basis: "dsh-session-bound" });
function fixture(t: TestContext, kind: "serve" | "dsh-plugin" = "serve") {
  const tmp = resolve("tmp");
  fs.mkdirSync(tmp, { recursive: true });
  const root = fs.mkdtempSync(join(tmp, "g659-"));
  fs.writeFileSync(join(root, "events.jsonl"), "");
  const authorities: RequestAuthority[] = [];
  t.after(() => {
    try { authorities.reverse().forEach(a => a.close()); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  const spawn = () => { const a = new RequestAuthority(root, kind); authorities.push(a); return a; };
  const a = spawn();
  const fp = a.rootFingerprint;
  const path = (dir: string, id?: string) => join(root, "requests", dir, id ? `${id}.md` : "");
  const event = (event: string, id: string, details: Record<string, unknown> = {}, ts?: string) => appendEvent(root, { event: `request.${event}`, actor: "test", ts, details: { request_id: id, ...details } });
  const create = (data = input) => a.createRequest(data, fp).id;
  const claim = (id: string, by = bearer) => a.claimRequest(id, by, fp);
  const ack = (id: string, by = bearer) => a.ackRequest(id, by, receipt, fp);
  const get = (dir: string, id: string) => fs.readFileSync(path(dir, id), "utf8");
  const decode = (dir: string, id: string) => JSON.parse(get(dir, id).split("\n---\n")[0].slice(4));
  const replace = (dir: string, id: string, fields: object) => fs.writeFileSync(path(dir, id), `---\n${JSON.stringify({ ...decode(dir, id), ...fields })}\n---\n`);
  const events = (type: string, id: string) => readEvents(root).filter(e => e.event === `request.${type}` && e.details.request_id === id);
  return { root, a, spawn, fp, path, event, create, claim, ack, get, decode, replace, events };
}

test("canonical example is single structured serialization and reproduces design hash", () => {
  const p = { schema_version: 1 as const, created_at: "2026-12-09T20:04:15.382+08:00", nonce: "8f31c0b9a47e2d10", root_fingerprint: "a1b2c3d4e5f60718",
    authority: { kind: "serve" as const, id: "auth-9c4f1e2a0b7d" }, source: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" as const },
    target: { goal: "g-657", action: "dispatch" as const, payload: { task_type: "fix", card: null } }, reason: "用户在看板点击派发，希望主管评估并启动执行。" };
  const canonical = canonicalizeRequestPayload(p);
  assert.deepEqual(JSON.parse(canonical)[13], { card: null, task_type: "fix" });
  assert.equal(createHash("sha1").update(canonical).digest("hex").slice(0, 16), "7d831290a9e5d06e");
  assert.equal(canonicalizeRequestPayload({ ...p, target: { ...p.target, payload: { z: [{ y: 1, a: 2 }], a: 0 } } }), canonicalizeRequestPayload({ ...p, target: { ...p.target, payload: { a: 0, z: [{ a: 2, y: 1 }] } } }));
});

test("millisecond/short-hash order, UTC names, nonce uniqueness and untrusted display isolation", t => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T20:04:15.382+08:00") });
  const ids = Array.from({ length: 16 }, () => f.create());
  t.mock.timers.tick(1);
  const later = f.create();
  assert.deepEqual(fs.readdirSync(f.path("")).sort(), [".authorities", "doing", "done", "todo"]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(ids.map(id => f.decode("todo", id).nonce)).size, ids.length);
  assert.ok(ids.every(id => /^202612091204\.[a-f0-9]{16}$/.test(id)));
  fs.appendFileSync(f.path("todo", ids[0]), "\nUntrusted display manipulation\n");
  const pending = f.a.listVerifiedRequests(f.fp).pending;
  assert.deepEqual(pending.map(p => p.id), [...ids.sort(), later]);
  assert.ok(pending.every(p => p.reason === input.reason && !Object.hasOwn(p, "token")));
});

test("unknown verified, non-JSON and control payloads fail closed before creation", t => {
  const f = fixture(t);
  assert.throws(() => f.create({ ...input, source: { ...input.source, verified: true } }), /invalid_format/);
  for (const payload of [{ x: [Infinity] }, { x: undefined }, { x: [{ actor: "caller" }] }]) {
    assert.throws(() => f.create({ ...input, target: { ...input.target, payload } }), /invalid_payload|reserved_payload_key/);
  }
  assert.equal(readEvents(f.root).length, 0);
  const id = f.create();
  f.replace("todo", id, { source: { ...input.source, verified: true } });
  assert.deepEqual(f.claim(id), { claimed: false, reason: "invalid_format" });
  assert.equal(f.events("claimed", id).length, 0);
});

test("tamper reasons are observable, redacted and deduplicated; roots do not mix", t => {
  const f = fixture(t), other = fixture(t);
  const token = f.create(), hash = f.create(), time = f.create(), copied = f.create();
  const originalToken = f.decode("todo", token).token;
  f.replace("todo", token, { token: `hmac-sha256:${"0".repeat(32)}` });
  f.replace("todo", hash, { content_hash: "0".repeat(16) });
  f.replace("todo", time, { created_at: "2020-01-01T00:00:00.000Z" });
  fs.copyFileSync(f.path("todo", copied), other.path("todo", copied));
  assert.throws(() => f.a.listVerifiedRequests(other.fp), /root_fingerprint_mismatch/);
  assert.equal(other.a.listVerifiedRequests(other.fp).diagnostics.root_fingerprint_mismatch, 1);
  for (let i = 0; i < 2; i++) {
    const { pending, diagnostics } = f.a.listVerifiedRequests(f.fp);
    assert.deepEqual(pending.map(p => p.id), [copied]);
    assert.equal(diagnostics.rejected_invalid_token, 1);
    assert.equal(diagnostics.rejected_tampered_hash, 1);
    assert.equal(diagnostics.timestamp_prefix_mismatch, 1);
  }
  for (const id of [token, hash, time]) assert.equal(f.events("rejected", id).length, 1);
  const audit = fs.readFileSync(join(f.root, "events.jsonl"), "utf8");
  assert.doesNotMatch(audit, /hmac-sha256:|memorySecret/);
  assert.ok(!audit.includes(originalToken));
});

test("claim preconditions do not write ghost events and repeat claiming loses normally", t => {
  const f = fixture(t);
  const id = f.create();
  const missing = `202612091204.${"0".repeat(16)}`;
  assert.deepEqual(f.claim(missing), { claimed: false, reason: "file_missing" });
  assert.equal(f.events("claimed", missing).length, 0);
  fs.rmdirSync(f.path("doing"));
  assert.throws(() => f.claim(id), { code: "E_STORAGE", reason: "directory_missing" });
  fs.mkdirSync(f.path("doing"));
  assert.throws(() => f.claim(id, { ...bearer, actor: "human:web" }), { code: "E_FORBIDDEN" });
  assert.equal(f.events("claimed", id).length, 0);
  const claim = f.claim(id);
  assert.ok(claim.claimed);
  assert.match(claim.claim_tx_id, /^[a-f0-9]{16}$/);
  assert.deepEqual(f.claim(id), { claimed: false, reason: "already_claimed" });
  assert.equal(f.events("claimed", id).length, 1);
});

for (const scenario of ["directory_missing", "already_acked", "already_reclaimed_or_cleaned", "already_claimed", "file_missing"] as const) {
  test(`claim rename ENOENT: ${scenario}`, t => {
    const f = fixture(t), id = f.create();
    const original = fs.renameSync;
    const stub = t.mock.method(fs, "renameSync", (from: string, to: string) => {
      assert.equal(f.events("claimed", id).length, 1, "event must precede rename");
      fs.unlinkSync(from);
      if (scenario === "directory_missing") {
        fs.rmdirSync(f.path("doing"));
        f.event("acked", id);
      } else if (scenario === "already_acked") f.event("acked", id);
      else if (scenario === "already_reclaimed_or_cleaned") f.event("gc_reclaimed", id);
      else if (scenario === "already_claimed") f.event("claimed", id, { claim_tx_id: "other" });
      original(from, to);
    });
    syncBuiltinESMExports();
    try {
      if (scenario === "directory_missing") assert.throws(() => f.claim(id), { code: "E_STORAGE", reason: scenario });
      else assert.deepEqual(f.claim(id), { claimed: false, reason: scenario });
    } finally { stub.mock.restore(); syncBuiltinESMExports(); }
    if (scenario === "file_missing" || scenario === "directory_missing") {
      const rejected = f.events("rejected", id)[0];
      assert.equal(rejected?.details.reason, `claim_rename_${scenario}`);
      assert.equal(rejected?.details.claim_tx_id, f.events("claimed", id)[0].details.claim_tx_id);
    }
  });
}

test("recovery moves only claimed todo, rebuilds exact ack receipt, never resurrects cleaned or GC records", t => {
  const f = fixture(t);
  const id = f.create(), token = f.decode("todo", id).token;
  f.event("claimed", id, { claim_tx_id: "original", claimed_by_session: "unknown" });
  assert.deepEqual(f.a.listVerifiedRequests(f.fp).pending, []);
  assert.equal(f.a.recoverRequests().moved, 1);
  assert.equal(f.a.recoverRequests().moved, 0);
  assert.deepEqual(f.claim(id), { claimed: false, reason: "already_claimed" });
  assert.equal(f.ack(id).acked, true);
  const original = f.get("done", id);
  // The original signed receipt carries no recovery marker.
  assert.match(original, /主管回执[\s\S]*reviewed in full/);
  assert.doesNotMatch(original, /崩溃恢复重建/);
  // Intact original still present: recovery must not rewrite it (owner ruling #3 only governs the
  // rebuild path, not an already-signed credential).
  assert.equal(f.a.recoverRequests().rebuilt, 0);
  assert.equal(f.get("done", id), original, "an intact original receipt must never be overwritten");
  assert.doesNotMatch(f.get("done", id), /崩溃恢复重建/);
  // ⑤ double state: ack wrote done/ then died before unlink(doing). Residue must still be cleared
  // even though done/ is left untouched -- rewriting and cleanup are independent concerns.
  fs.copyFileSync(f.path("done", id), f.path("doing", id));
  assert.equal(f.a.recoverRequests().rebuilt, 0);
  assert.equal(f.get("done", id), original, "done/ untouched while clearing residue");
  assert.ok(!fs.existsSync(f.path("doing", id)), "residual doing/<id>.md must be removed");
  assert.ok(!fs.existsSync(f.path("todo", id)));
  fs.unlinkSync(f.path("done", id));
  assert.equal(f.a.recoverRequests().rebuilt, 1);
  const rebuilt = f.get("done", id);
  // Owner ruling #3: a rebuilt receipt must be visibly NOT the originally signed credential.
  assert.notEqual(rebuilt, original, "rebuilt receipt must not be byte-identical to the original");
  assert.match(rebuilt, /主管回执（崩溃恢复重建，非原签署凭证）/);
  assert.match(rebuilt, /由事件流崩溃恢复重建，不是原签署凭证/);
  // ...while still carrying the complete receipt content.
  assert.match(rebuilt, /reviewed in full/);
  assert.match(rebuilt, /主管回执[\s\S]*- 裁决结论：accepted/);
  // Idempotent: a second pass must not rewrite the surviving credential.
  const stable = f.get("done", id);
  assert.equal(f.a.recoverRequests().rebuilt, 0);
  assert.equal(f.get("done", id), stable);
  const done = f.decode("done", id);
  assert.equal(done.token, token);
  assert.equal(done.content_hash, createHash("sha1").update(canonicalizeRequestPayload(done)).digest("hex").slice(0, 16));
  assert.equal(f.a.cleanDoneRequest(id, bearer, f.fp).cleaned, true);
  fs.writeFileSync(f.path("todo", id), original);
  assert.equal(f.a.recoverRequests().rebuilt, 0);
  assert.ok(!fs.existsSync(f.path("todo", id)) && !fs.existsSync(f.path("done", id)));
  const g = f.create();
  f.claim(g); f.ack(g); f.event("gc_reclaimed", g, { dir: "done" });
  assert.equal(f.a.recoverRequests().rebuilt, 0);
  assert.ok(!fs.existsSync(f.path("done", g)));
});

test("supervisor switch: only new supervisor may explicitly take over ack", t => {
  const f = fixture(t, "dsh-plugin");
  const project = join(f.root, "project.yaml");
  fs.writeFileSync(project, "supervisor:\n  session: old\n");
  const id = f.create();
  assert.equal(f.claim(id, dsh("old")).claimed, true);
  fs.writeFileSync(project, "supervisor:\n  session: new\n");
  assert.throws(() => f.ack(id, dsh("old")), { code: "E_FORBIDDEN" });
  assert.deepEqual(f.ack(id, dsh("new")), { acked: false, reason: "claimed_by_previous_supervisor" });
  assert.equal(f.a.ackRequest(id, dsh("new"), { ...receipt, takeover_from: "old" }, f.fp).acked, true);
  assert.equal(f.events("acked", id)[0].details.takeover_from, "old");
});

test("isolated GC protects live foreign ownership including files unreadable by either authority", t => {
  const f = fixture(t), foreign = f.spawn();
  const ids = [f.create(), f.create(), f.create()];
  f.claim(ids[1]); f.claim(ids[2]); f.ack(ids[2]);
  fs.writeFileSync(f.path("doing", ids[1]), "broken frontmatter");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 96 * hour });
  const leaseFile = join(f.path(".authorities"), `${f.a.id}.json`);
  f.a.heartbeat();
  const lease = JSON.parse(fs.readFileSync(leaseFile, "utf8"));
  assert.deepEqual(Object.keys(lease).sort(), ["authority_id", "kind", "pid", "root_fingerprint", "started_at", "heartbeat_at", "lease_ttl_ms", "stopped_at"].sort());
  assert.equal(lease.lease_ttl_ms, 300_000);
  assert.deepEqual(foreign.gcRequests(), { reclaimed: 0, skipped_live_foreign_authority: 3 });
  for (const [i, dir] of ["todo", "doing", "done"].entries()) {
    assert.ok(fs.existsSync(f.path(dir, ids[i])));
    assert.equal(f.events("gc_reclaimed", ids[i]).length, 0);
  }
  f.a.close();
  assert.equal(foreign.listVerifiedRequests(f.fp).diagnostics.invalidated_by_restart, 1);
  assert.equal(foreign.gcRequests().reclaimed, 1); // expired done only
  t.mock.timers.tick(hour + 1);
  assert.equal(foreign.gcRequests().reclaimed, 2);
  assert.equal(f.events("gc_reclaimed", ids[0])[0].details.reason, "dead_authority_invalidated");
  assert.equal(f.events("gc_reclaimed", ids[1])[0].details.reason, "malformed_or_tampered");
  assert.equal(f.events("gc_reclaimed", ids[2])[0].details.reason, "done_ttl");
});

test("forced short-hash collision cannot overwrite and secret bytes never reach disk", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const random = crypto.randomBytes;
  const stub = t.mock.method(crypto, "randomBytes", (size: number) => size === 32 ? Buffer.alloc(32, 0xa7) : size === 8 ? Buffer.alloc(8, 0xe8) : random(size));
  syncBuiltinESMExports();
  try {
    const f = fixture(t), id = f.create();
    const before = f.get("todo", id);
    assert.throws(() => f.create(), { code: "E_STORAGE", reason: "request_id_collision" });
    assert.equal(f.get("todo", id), before);
    assert.equal(f.events("created", id).length, 1);
    for (const file of [join(f.root, "events.jsonl"), f.path("todo", id), join(f.path(".authorities"), `${f.a.id}.json`)]) {
      const data = fs.readFileSync(file);
      assert.ok(!data.includes(Buffer.alloc(32, 0xa7)) && !data.includes("a7".repeat(32)));
    }
  } finally { stub.mock.restore(); syncBuiltinESMExports(); }
});

test("distinct OS process cannot GC live owner; dead PID permits recovery and collection", t => {
  const f = fixture(t), id = f.create();
  f.claim(id);
  const moduleUrl = new URL("../requests.ts", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { RequestAuthority } from ${JSON.stringify(moduleUrl)};
    const a = new RequestAuthority(process.argv[1], 'serve');
    Date.now = () => new Date().getTime() + 96 * 3600000;
    console.log(JSON.stringify({ pid: process.pid, id: a.id, ...a.gcRequests() }));
  `, f.root], { encoding: "utf8", timeout: 15_000 });
  assert.equal(child.status, 0, child.stderr);
  const report = JSON.parse(child.stdout);
  assert.notEqual(report.pid, process.pid);
  assert.deepEqual([report.reclaimed, report.skipped_live_foreign_authority], [0, 1]);
  assert.ok(fs.existsSync(f.path("doing", id)));
  // Use the reaped child's real lease to establish ESRCH without a fake PID or real waiting.
  const childLease = join(f.path(".authorities"), `${report.id}.json`);
  const ownerLease = join(f.path(".authorities"), `${f.a.id}.json`);
  const original = JSON.parse(fs.readFileSync(ownerLease, "utf8"));
  assert.equal(JSON.parse(fs.readFileSync(childLease, "utf8")).pid, report.pid);
  fs.writeFileSync(ownerLease, JSON.stringify({ ...original, pid: report.pid }));
  const current = f.spawn();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 26 * hour });
  assert.equal(current.gcRequests().reclaimed, 1);
  assert.equal(f.events("gc_reclaimed", id)[0].details.reason, "dead_authority_doing_stale");
});

test("heartbeat renews at one minute; an unconfirmable PID stays protected until the 15 minute grace ends", t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_800_000_000_000 });
  const f = fixture(t), id = f.create();
  const lease = join(f.path(".authorities"), `${f.a.id}.json`);
  const initial = JSON.parse(fs.readFileSync(lease, "utf8")).heartbeat_at;
  t.mock.timers.tick(59_999);
  assert.equal(JSON.parse(fs.readFileSync(lease, "utf8")).heartbeat_at, initial);
  t.mock.timers.tick(1);
  assert.equal(Date.parse(JSON.parse(fs.readFileSync(lease, "utf8")).heartbeat_at) - Date.parse(initial), 60_000);
  const foreign = f.spawn();
  t.mock.method(process, "kill", () => { throw Object.assign(new Error("unknown"), { code: "EIO" }); });
  t.mock.timers.setTime(Date.now() + 900_000);
  assert.equal(foreign.listVerifiedRequests(f.fp).diagnostics.skipped_live_foreign_authority, 1);
  t.mock.timers.setTime(Date.now() + 1);
  assert.equal(foreign.listVerifiedRequests(f.fp).diagnostics.invalidated_by_restart, 1);
  assert.ok(fs.existsSync(f.path("todo", id)));
});

test("double fault: old authority committed claimed then died before rename leaves a traced, never-consumed todo file", t => {
  const f = fixture(t);
  const id = f.create();
  // The old authority wrote request.claimed, then crashed before renameSync(todo -> doing).
  f.event("claimed", id, { claim_tx_id: "dead", claimed_by_session: "unknown" });
  assert.ok(fs.existsSync(f.path("todo", id)));
  f.a.close();
  const current = f.spawn(); // new authority: new key, old note unverifiable
  const first = current.recoverRequests();
  assert.equal(first.moved, 0, "must not move a note it cannot verify as its own");
  assert.equal(first.orphaned_claimed, 1);
  const rejected = f.events("rejected", id);
  assert.equal(rejected.length, 1, "the residue must be traced, not silently left");
  assert.equal(rejected[0].details.reason, "claimed_todo_orphaned_foreign_authority");
  assert.ok(fs.existsSync(f.path("todo", id)), "file is not deleted: it is not ours to consume");
  // Idempotent: a second pass neither re-rejects nor duplicates the trace.
  assert.equal(current.recoverRequests().orphaned_claimed, 0);
  assert.equal(f.events("rejected", id).length, 1);
  // It stays out of every machine listing and is never resurrected as pending work.
  assert.deepEqual(current.listVerifiedRequests(f.fp).pending, []);
});

test("lost old signing key never re-signs a receipt after all files disappear", t => {
  const f = fixture(t), id = f.create();
  f.claim(id); f.ack(id);
  const original = f.get("done", id);
  f.a.close();
  const current = f.spawn();
  // Old authority is gone but its intact original receipt is still in done/: a new authority must
  // leave it exactly as signed even though it can no longer re-derive that token itself.
  assert.equal(current.recoverRequests().rebuilt, 0);
  assert.equal(f.get("done", id), original, "foreign intact original must never be overwritten");
  assert.doesNotMatch(f.get("done", id), /崩溃恢复重建/);
  assert.ok(!fs.existsSync(f.path("doing", id)) && !fs.existsSync(f.path("todo", id)));
  fs.renameSync(f.path("done", id), f.path("doing", id));
  // The surviving file still carries the OLD authority's opaque token; the new authority may show it
  // but must never mint a receipt of its own. Rebuilt output is marked and differs from the original.
  assert.equal(current.recoverRequests().rebuilt, 1);
  const recovered = f.get("done", id);
  assert.notEqual(recovered, original);
  assert.match(recovered, /崩溃恢复重建，非原签署凭证/);
  assert.match(recovered, /reviewed in full/);
  const settle = f.get("done", id);
  assert.equal(current.recoverRequests().rebuilt, 0);
  assert.equal(f.get("done", id), settle, "surviving recovered receipt must not be rewritten");
  // All three copies gone: the old key is unrecoverable, so no receipt is fabricated at all.
  for (const dir of ["done", "doing", "todo"]) if (fs.existsSync(f.path(dir, id))) fs.unlinkSync(f.path(dir, id));
  assert.equal(current.recoverRequests().unavailable_signing_authority, 1);
  assert.ok(!fs.existsSync(f.path("done", id)));
  assert.equal(f.events("acked", id)[0].details.note, receipt.note);
});

test("own stale doing is reclaimed once and never returned to pending", t => {
  const f = fixture(t), id = f.create();
  f.claim(id);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 25 * hour });
  assert.equal(f.a.gcRequests().reclaimed, 1);
  assert.equal(f.a.gcRequests().reclaimed, 0);
  assert.equal(f.events("gc_reclaimed", id)[0].details.reason, "doing_stale");
  assert.deepEqual(f.a.listVerifiedRequests(f.fp).pending, []);
  assert.deepEqual(f.claim(id), { claimed: false, reason: "already_reclaimed_or_cleaned" });
});


// ---------------------------------------------------------------------------
// g-659 hardening: negative controls for invariants the original suite did not lock.
// Every test below was written after a mutation probe proved the invariant was unguarded:
// relaxing it left the suite green. Each test fails if that specific guard is removed.
// ---------------------------------------------------------------------------

test("hard invariant: session_id 'unknown' with verified:true is rejected on read, not just on create", t => {
  const f = fixture(t);
  const id = f.create();
  // A forger flips verified:true while keeping session_id:"unknown" (the exact shape the design forbids).
  f.replace("todo", id, { source: { ...input.source, session_id: "unknown", verified: true, auth_basis: "dsh-session-bound" } });
  const { pending, diagnostics } = f.a.listVerifiedRequests(f.fp);
  assert.deepEqual(pending, [], "unknown+verified:true must never be listed");
  assert.equal(diagnostics.invalid_format, 1);
  const rejected = f.events("rejected", id);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].details.reason, "invalid_format");
  // A later claim sees the terminal state recorded above; it must never produce a ghost request.claimed.
  assert.deepEqual(f.claim(id), { claimed: false, reason: "already_reclaimed_or_cleaned" });
  assert.equal(f.events("claimed", id).length, 0);
});

/** t.mock.method does not reach the node:fs binding used inside ESM modules; patching the
 *  CommonJS export + syncBuiltinESMExports() does. Used to observe event-before-disk ordering. */
function spyFs(name: "writeFileSync" | "unlinkSync", hook: (file: string) => void): () => void {
  const original = fs[name] as unknown as (...a: unknown[]) => unknown;
  (fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => { hook(String(args[0])); return original(...args); };
  syncBuiltinESMExports();
  return () => { (fs as unknown as Record<string, unknown>)[name] = original; syncBuiltinESMExports(); };
}

// The `dsh-plugin` + harness:"dsh" path is the ONLY shape that can ever be verified:true, so the
// unknown=>verified:false invariant must be locked there specifically. With a `serve` authority the
// `harness:"dsh"` rule (line ~110) already refuses the forgery, which is why `serve`-only cases leave
// the identity check on line ~81 unguarded. Removing just `x.session_id !== "unknown" &&` from that
// line must turn this test red.
test("hard invariant on the dsh-plugin path: harness dsh + session_id 'unknown' + verified:true is refused", t => {
  const f = fixture(t, "dsh-plugin");
  fs.writeFileSync(join(f.root, "project.yaml"), "supervisor:\n  session: sup-1\n");
  const forged = {
    source: { harness: "dsh", session_id: "unknown", actor: "agent:unknown", verified: true, auth_basis: "dsh-session-bound" as const },
    target: input.target, reason: "forged verified dsh",
  };
  // create: rejected, and zero events written (no ghost request.created).
  assert.throws(() => f.a.createRequest(forged, f.fp), { code: "E_INPUT", reason: "invalid_format" });
  assert.equal(readEvents(f.root).length, 0);
  // Forge onto disk: mint a valid note via a legitimate identity, then tamper session_id only.
  const id = f.create();
  f.replace("todo", id, { source: forged.source });
  const listed = f.a.listVerifiedRequests(f.fp);
  assert.deepEqual(listed.pending, [], "unknown+verified:true must never be listed on the dsh-plugin path");
  assert.equal(listed.diagnostics.invalid_format, 1);
  const rejected = f.events("rejected", id);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].details.reason, "invalid_format");
  // claim by the legitimate supervisor identity must still refuse it, without a ghost request.claimed.
  assert.deepEqual(f.a.claimRequest(id, dsh("sup-1"), f.fp), { claimed: false, reason: "already_reclaimed_or_cleaned" });
  assert.equal(f.events("claimed", id).length, 0);
});

test("event-before-disk ordering: request.created is appended before the note lands in todo/", t => {
  const f = fixture(t);
  let sawEventAtWrite: boolean | undefined;
  const restore = spyFs("writeFileSync", file => {
    if (file.includes(join("requests", "todo")) && file.includes(".tmp.")) {
      sawEventAtWrite = readEvents(f.root).some(e => e.event === "request.created");
    }
  });
  try { f.create(); } finally { restore(); }
  assert.equal(sawEventAtWrite, true, "request.created must be appended before the note lands in todo/");
});

test("event-before-disk ordering: request.acked leads done/ write and doing/ unlink", t => {
  const f = fixture(t);
  const id = f.create();
  f.claim(id);
  const seen: boolean[] = [];
  const isAcked = () => readEvents(f.root).some(e => e.event === "request.acked" && e.details.request_id === id);
  const restoreW = spyFs("writeFileSync", file => {
    if (file.includes(join("requests", "done")) && file.includes(".tmp.")) seen.push(isAcked());
  });
  const restoreU = spyFs("unlinkSync", file => { if (file === f.path("doing", id)) seen.push(isAcked()); });
  try { f.ack(id); } finally { restoreW(); restoreU(); }
  assert.equal(seen.length, 2, "expected one done/ write and one doing/ unlink observation");
  assert.ok(seen.every(Boolean), "request.acked must precede done/ write and doing/ unlink");
  assert.equal(f.events("acked", id).length, 1);
});

test("clean writes request.cleaned before removing the done/ receipt", t => {
  const f = fixture(t);
  const id = f.create();
  f.claim(id); f.ack(id);
  let sawEventAtUnlink: boolean | undefined;
  const restore = spyFs("unlinkSync", file => {
    if (file === f.path("done", id)) {
      sawEventAtUnlink = readEvents(f.root).some(e => e.event === "request.cleaned" && e.details.request_id === id);
    }
  });
  try { assert.equal(f.a.cleanDoneRequest(id, bearer, f.fp).cleaned, true); } finally { restore(); }
  assert.equal(sawEventAtUnlink, true, "request.cleaned must be appended before done/ is unlinked");
});

test("token field format is enforced: malformed token is rejected as token_mismatch", t => {
  const f = fixture(t);
  const id = f.create();
  f.replace("todo", id, { token: "plain-text-not-a-token" });
  const { pending, diagnostics } = f.a.listVerifiedRequests(f.fp);
  assert.deepEqual(pending, []);
  assert.equal(diagnostics.rejected_invalid_token, 1);
  assert.equal(f.events("rejected", id)[0].details.reason, "token_mismatch");
});

test("done/ TTL honours the 72h default and the configurable floor", t => {
  const f = fixture(t);
  // Floor guard: a TTL below 1h is refused outright (otherwise done/ could be reclaimed mid-read).
  for (const bad of [hour - 1, 0, -1, Number.NaN]) {
    assert.throws(() => new RequestAuthority(f.root, "serve", { doneTtlMs: bad }), { code: "E_INPUT", reason: "invalid_done_ttl" });
  }
  const id = f.create();
  f.claim(id); f.ack(id);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 71 * hour });
  assert.equal(f.a.gcRequests().reclaimed, 0, "71h is inside the 72h receipt window");
  assert.ok(fs.existsSync(f.path("done", id)));
  t.mock.timers.setTime(Date.now() + 2 * hour);
  assert.equal(f.a.gcRequests().reclaimed, 1, "73h exceeds the 72h receipt window");
  assert.ok(!fs.existsSync(f.path("done", id)));
  assert.equal(f.events("gc_reclaimed", id)[0].details.reason, "done_ttl");
});

test("every rejection/denial event is redacted: no secret, no token, no raw note body", t => {
  const f = fixture(t);
  const id = f.create();
  const realToken = f.decode("todo", id).token;
  f.replace("todo", id, { token: `hmac-sha256:${"1".repeat(32)}` });
  f.a.listVerifiedRequests(f.fp);
  assert.throws(() => f.claim(id, { ...bearer, actor: "human:web" }), { code: "E_FORBIDDEN" });
  const audit = fs.readFileSync(join(f.root, "events.jsonl"), "utf8");
  assert.doesNotMatch(audit, /hmac-sha256:/);
  assert.ok(!audit.includes(realToken));
  assert.doesNotMatch(audit, /memorySecret|secret|keyFingerprint/);
  // The denied consumer is recorded observably, not silently swallowed.
  const denied = readEvents(f.root).filter(e => e.event === "request.consume_denied");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].details.request_id, id);
  assert.equal(denied[0].details.endpoint, "claim");
});
