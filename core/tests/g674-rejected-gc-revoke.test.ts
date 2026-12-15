/**
 * g-674：**被拒 / 已被 GC 回收（rejected / gc_reclaimed，未 acked）的纸条必须可人工作废**，
 * 包括原件已被 GC 移除、无文件可移的纯事件终态。
 *
 * 负责人实测：`created → rejected(invalidated_by_restart) → gc_reclaimed(dead_authority_invalidated)`
 * 的纸条在看板「被拒」桶仍显示作废按钮，但核心层 `revokeRequest` 被 `terminal(h)` 挡住，
 * 且 `#history` / `foldEvents` 的 revoked 折叠条件也不允许覆盖 gc ⇒ 点作废无效。
 *
 * 覆盖：
 *   ① rejected→gc_reclaimed（无文件，真实 gcRequests 产出）作废成功；审计诚实；权威/foldOnly 投影对称；
 *   ② rejected 有文件（todo，沿用 g-671 移动逻辑）与纯 rejected 无文件（无 gc 事件）两类证据；
 *   ③ 负向：acked/done、archived（含判拒后归档）、cleaned（含非 acked）、already_revoked、
 *      不存在 id、正常在途无文件、claimed 无文件 —— 逐类零副作用；
 *   ④ 机器消费边界一行不改：claim/ack/list/inspect 对 rejected/gc 的判定与作废前后均一致、不复活。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { adoptChannelAuthority, closeBoardNotes, readBoardNotes, revokeBoardNotes } from "../board-notes.ts";
import { appendEvent } from "../events.ts";
import { RequestAuthority } from "../requests.ts";
import { createGoal, init, writeSupervisorSession } from "../ops.ts";

const ROOT_TAG = "g674-rejected-gc-revoke";
const createdRoots = new Set<string>();
const openedAuthorities = new Set<RequestAuthority>();
function track(auth: RequestAuthority): RequestAuthority {
  openedAuthorities.add(auth);
  return auth;
}

test.after(() => {
  for (const auth of openedAuthorities) {
    try { auth.close(); } catch { /* 已关闭 ⇒ 忽略 */ }
  }
  openedAuthorities.clear();
  if (createdRoots.size) {
    try { rmSync(join(process.cwd(), "tmp", ROOT_TAG), { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
  createdRoots.clear();
});

function makeRoot(name: string): string {
  const base = join(process.cwd(), "tmp", ROOT_TAG, `${name}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(base, "tmp"), { recursive: true });
  const root = join(base, ".dsh-graph");
  mkdirSync(root, { recursive: true });
  init(root);
  createdRoots.add(root);
  return root;
}

type Ctx = {
  root: string;
  auth: RequestAuthority;
  fp: string;
  goal: string;
  caller: { session_id: string; actor: string; verified: true; auth_basis: "dsh-session-bound" };
  src: { harness: string; session_id: string; actor: string; verified: false; auth_basis: "web-session-cookie" };
};
const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };

function setup(name: string): Ctx {
  const root = makeRoot(name);
  const goal = createGoal(root, { title: `g674 目标 ${name}`, version: "v1", actor: ROOT_TAG });
  const auth = track(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  adoptChannelAuthority(root, auth);
  const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };
  return { root, auth, fp: auth.rootFingerprint, goal, caller, src };
}

const files = (root: string, lane: string) => {
  const dir = join(root, "requests", lane);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
};
const eventsText = (root: string) => readFileSync(join(root, "events.jsonl"), "utf8");
const eventsOf = (root: string, id: string) => eventsText(root).split("\n").filter(Boolean)
  .map((line) => { try { return JSON.parse(line); } catch { return null; } })
  .filter((e) => e && e.details?.request_id === id);
const eventNames = (root: string, id: string) => eventsOf(root, id).map((e: any) => e.event);

/** 在指定未来时刻调用 gcRequests（真实 GC 路径；不修改任何产品时间逻辑）。 */
function withFutureNow<T>(hours: number, fn: () => T): T {
  const OriginalNow = Date.now;
  try {
    (Date as any).now = () => OriginalNow() + hours * 3600_000;
    return fn();
  } finally {
    (Date as any).now = OriginalNow;
  }
}

/** 旧权威签发（可选领用）后停掉，返回签发出的纸条与旧权威 id。 */
function seedStopped(root: string, goal: string, label: string, claimDoing = false) {
  const old = track(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, old.id, ROOT_TAG);
  const oldCaller = { session_id: old.id, actor: `agent:${old.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };
  const mk = (suffix: string) => old.createRequest(
    { source: src, target: { goal, action: "note", payload: {} }, reason: `${label} ${suffix}` }, old.rootFingerprint);
  const todo = mk("todo");
  const doing = claimDoing ? mk("doing") : null;
  if (doing) assert.equal(old.claimRequest(doing.id, oldCaller, old.rootFingerprint).claimed, true, "前置：旧权威必须能领用 doing");
  old.close();
  return { oldId: old.id, todo, doing };
}

/** 真实复现：旧权威 todo → 新权威判拒 → 真实 gcRequests 回收（无文件）。 */
function seedRejectedThenGc(name: string) {
  const c = setup(name);
  const seeded = seedStopped(c.root, c.goal, "重启判拒后被回收");
  writeSupervisorSession(c.root, c.auth.id, ROOT_TAG);
  const listed = c.auth.listVerifiedRequests(c.fp);
  assert.deepEqual(listed.pending, [], "前置：判拒纸条不得进入 pending");
  assert.equal(listed.diagnostics.invalidated_by_restart, 1, `前置：必须判拒 invalidated_by_restart（实得 ${JSON.stringify(listed.diagnostics)}）`);
  assert.deepEqual(eventNames(c.root, seeded.todo.id), ["request.created", "request.rejected"]);
  assert.deepEqual(files(c.root, "todo"), [`${seeded.todo.id}.md`], "前置：判拒后原件仍在 todo/");
  const gc = withFutureNow(2, () => c.auth.gcRequests());
  assert.ok(gc.reclaimed >= 1, "前置：真实 GC 必须回收已停权威判拒纸条");
  assert.deepEqual(eventNames(c.root, seeded.todo.id),
    ["request.created", "request.rejected", "request.gc_reclaimed"], "前置：事件流必须 created → rejected → gc_reclaimed");
  const gcEv: any = eventsOf(c.root, seeded.todo.id).find((e: any) => e.event === "request.gc_reclaimed");
  assert.deepEqual(gcEv.details.dir, "todo");
  assert.equal(gcEv.details.reason, "dead_authority_invalidated");
  assert.deepEqual(files(c.root, "todo"), [], "前置：GC 后原件已被移除（无文件）");
  assert.deepEqual(files(c.root, "doing"), []);
  assert.deepEqual(files(c.root, "done"), []);
  return { c, oldId: seeded.oldId, id: seeded.todo.id };
}

test("g674 ① rejected→gc_reclaimed（无文件，真实 GC）：作废成功、审计诚实、两条投影对称迁移", () => {
  const { c, oldId, id } = seedRejectedThenGc("gc-repro");

  // 作废前投影：必须在「被拒」桶，已作废为 0（权威路径）。
  const before = readBoardNotes(c.root, { fresh: true });
  assert.deepEqual(before.rejected.map((n) => n.id), [id], "前置：被拒纸条必须在 rejected 桶");
  assert.equal(before.counts.rejected, 1);
  assert.equal(before.counts.revoked, 0);

  const bytesBefore = eventsText(c.root);
  const out = revokeBoardNotes(c.root, [id], "human:web", "清理重启回收纸条");
  assert.deepEqual(out, { revoked: [id], skipped: [], unavailable: null },
    `g-674：rejected→gc_reclaimed 无文件必须可作废（实得 ${JSON.stringify(out)}）`);

  // 无文件 ⇒ 不移动/不产生任何文件；事件流只追加；审计字段完整诚实。
  assert.deepEqual(files(c.root, "todo"), []);
  assert.deepEqual(files(c.root, "doing"), []);
  assert.deepEqual(files(c.root, "done"), []);
  assert.deepEqual(files(c.root, "revoked"), [], "无文件时绝不得凭空产生 revoked/ 原件");
  const afterEvents = eventsText(c.root);
  assert.ok(afterEvents.startsWith(bytesBefore), "events.jsonl 只追加不改写（作废前内容仍是前缀）");
  assert.deepEqual(eventNames(c.root, id),
    ["request.created", "request.rejected", "request.gc_reclaimed", "request.revoked"]);
  const ev: any = eventsOf(c.root, id).find((e: any) => e.event === "request.revoked");
  assert.equal(ev.details.from, "gc_reclaimed", "from 必须如实反映来源终态");
  assert.equal(ev.details.revoked_by, "human:web");
  assert.equal(ev.details.reason, "清理重启回收纸条");
  assert.equal(ev.details.verified, false, "不得写成 verified:true");
  assert.equal(ev.details.verify_reason, "file_missing");
  assert.equal(ev.details.authority_id, oldId, "必须保留原 authority_id");
  assert.equal(ev.details.authority_kind, "dsh-plugin", "必须保留原 authority_kind");
  assert.equal(ev.details.revoked_to, undefined, "无文件时不得写 revoked_to");

  // 权威路径投影：从 rejected 桶迁到 revoked 桶，计数 rejected 减、revoked 增。
  const view = readBoardNotes(c.root, { fresh: true });
  assert.deepEqual(view.rejected.map((n) => n.id), [], "作废后被拒桶必须为空");
  assert.deepEqual(view.revoked.map((n) => n.id), [id], "必须进入只读已作废桶");
  assert.equal(view.counts.rejected, 0);
  assert.equal(view.counts.revoked, 1);
  const projected = view.revoked[0];
  assert.equal(projected.lane, "revoked", "lane=revoked ⇒ UI 不提供作废入口");
  assert.equal(projected.step, "revoked");
  assert.equal(projected.revocation?.by, "human:web");
  assert.equal(projected.revocation?.reason, "清理重启回收纸条");
  assert.equal(projected.revocation?.from, "gc_reclaimed");
  assert.equal(projected.rejection?.event, "request.rejected", "原拒绝信息不得丢失");

  // 幂等：再次作废 already_revoked，不重复写事件/不移动。
  const eventsAfterRevoke = eventsText(c.root);
  const again = revokeBoardNotes(c.root, [id], "human:web", "再来一次");
  assert.deepEqual(again.revoked, []);
  assert.equal(again.skipped[0]?.reason, "already_revoked");
  assert.equal(eventsText(c.root), eventsAfterRevoke, "重复作废不得追加事件");

  // foldOnly 投影路径：取消登记权威后同一折叠结果（诊断为空自证路径）。
  closeBoardNotes(c.root);
  const folded = readBoardNotes(c.root, { fresh: true });
  assert.deepEqual(folded.diagnostics, {}, "foldOnly 的 diagnostics 必须为空");
  assert.deepEqual(folded.rejected.map((n) => n.id), [], "foldOnly：被拒桶必须为空");
  assert.deepEqual(folded.revoked.map((n) => n.id), [id], "foldOnly：必须进入已作废桶");
  assert.equal(folded.counts.rejected, 0);
  assert.equal(folded.counts.revoked, 1);
  assert.equal(folded.revoked[0].lane, "revoked");
  assert.equal(folded.revoked[0].revocation?.from, "gc_reclaimed");
});

test("g674 ② rejected 有文件（移动）与纯 rejected 无文件（纯事件）：两类均成功且投影对称", () => {
  const c = setup("two-kinds");
  const old = track(new RequestAuthority(c.root, "dsh-plugin"));
  writeSupervisorSession(c.root, old.id, ROOT_TAG);
  const mk = (suffix: string) => old.createRequest(
    { source: src, target: { goal: c.goal, action: "note", payload: {} }, reason: `g674 两类 ${suffix}` }, old.rootFingerprint);
  const withFile = mk("有文件");
  const pureRejected = mk("纯 rejected 无文件");
  const oldId = old.id;
  old.close();

  const listed = c.auth.listVerifiedRequests(c.fp);
  assert.equal(listed.diagnostics.invalidated_by_restart, 2, "前置：两张均被判拒");
  assert.deepEqual(eventNames(c.root, withFile.id), ["request.created", "request.rejected"]);
  assert.deepEqual(eventNames(c.root, pureRejected.id), ["request.created", "request.rejected"]);
  assert.ok(files(c.root, "todo").includes(`${withFile.id}.md`));
  assert.ok(files(c.root, "todo").includes(`${pureRejected.id}.md`));

  // 纯 rejected 无文件：删除原件，但事件流只有 created → rejected（无 gc_reclaimed）。
  rmSync(join(c.root, "requests", "todo", `${pureRejected.id}.md`), { force: true });
  assert.ok(!files(c.root, "todo").includes(`${pureRejected.id}.md`));

  // 作废前投影：有文件者仍在 todo（step=rejected），无文件者进 rejected 桶。
  const before = readBoardNotes(c.root, { fresh: true });
  assert.ok(before.todo.some((n) => n.id === withFile.id && n.step === "rejected"), "前置：有文件的判拒纸条仍在 todo 桶");
  assert.deepEqual(before.rejected.map((n) => n.id), [pureRejected.id], "前置：纯 rejected 无文件者在被拒桶");
  assert.equal(before.counts.rejected, 1);

  // ① 有文件：沿用 g-671 移动逻辑，原件完整保留进 requests/revoked/。
  const fileBytes = readFileSync(join(c.root, "requests", "todo", `${withFile.id}.md`), "utf8");
  const fileOut = revokeBoardNotes(c.root, [withFile.id], "human:web", "清理有文件判拒件");
  assert.deepEqual(fileOut, { revoked: [withFile.id], skipped: [], unavailable: null });
  assert.ok(!files(c.root, "todo").includes(`${withFile.id}.md`), "有文件：必须离开 todo/");
  assert.ok(files(c.root, "revoked").includes(`${withFile.id}.md`), "有文件：原件必须进 revoked/");
  assert.equal(readFileSync(join(c.root, "requests", "revoked", `${withFile.id}.md`), "utf8"), fileBytes,
    "作废不得改写原件");
  const fileEv: any = eventsOf(c.root, withFile.id).find((e: any) => e.event === "request.revoked");
  assert.equal(fileEv.details.from, "todo");
  assert.equal(fileEv.details.verified, false);
  assert.equal(fileEv.details.verify_reason, "invalidated_by_restart");
  assert.equal(fileEv.details.authority_id, oldId);
  assert.equal(fileEv.details.revoked_to, `requests/revoked/${withFile.id}.md`);

  // ② 纯 rejected 无文件：只追加事件，不产生/移动任何文件。
  const pureBytesBefore = eventsText(c.root);
  const pureOut = revokeBoardNotes(c.root, [pureRejected.id], "human:web", "清理纯 rejected");
  assert.deepEqual(pureOut, { revoked: [pureRejected.id], skipped: [], unavailable: null });
  assert.ok(eventsText(c.root).startsWith(pureBytesBefore), "纯 rejected：事件流只追加");
  assert.ok(!files(c.root, "revoked").includes(`${pureRejected.id}.md`), "纯 rejected 无文件：不得产生 revoked/ 原件");
  assert.deepEqual(eventNames(c.root, pureRejected.id), ["request.created", "request.rejected", "request.revoked"]);
  const pureEv: any = eventsOf(c.root, pureRejected.id).find((e: any) => e.event === "request.revoked");
  assert.equal(pureEv.details.from, "rejected");
  assert.equal(pureEv.details.verified, false);
  assert.equal(pureEv.details.verify_reason, "file_missing");
  assert.equal(pureEv.details.authority_id, oldId);
  assert.equal(pureEv.details.revoked_to, undefined);

  // 投影：两条都从原桶迁入 revoked，counts.rejected 减、counts.revoked 增；权威/foldOnly 对称。
  for (const path of ["authority", "foldOnly"] as const) {
    if (path === "foldOnly") closeBoardNotes(c.root);
    const view = readBoardNotes(c.root, { fresh: true });
    if (path === "foldOnly") assert.deepEqual(view.diagnostics, {}, "foldOnly 自证");
    assert.deepEqual(view.todo.map((n) => n.id), [], `${path}：todo 不应再有判拒纸条`);
    assert.deepEqual(view.rejected, [], `${path}：被拒桶必须清空`);
    assert.deepEqual(view.revoked.map((n) => n.id).sort(), [withFile.id, pureRejected.id].sort(), `${path}：两条进入已作废桶`);
    assert.equal(view.counts.rejected, 0, `${path}：counts.rejected 减`);
    assert.equal(view.counts.revoked, 2, `${path}：counts.revoked 增`);
    assert.ok(view.revoked.every((n) => n.lane === "revoked"), `${path}：只读泳道`);
  }
});

test("g674 ③ 仍拒绝：acked/done、archived、cleaned（含非 acked）、already_revoked、不存在 id、在途无文件 —— 逐类零副作用", () => {
  const c = setup("negatives");
  const noRevokedEvent = (id: string) => !eventsOf(c.root, id).some((e: any) => e.event === "request.revoked");
  const mk = (reason: string) => c.auth.createRequest(
    { source: c.src, target: { goal: c.goal, action: "note", payload: {} }, reason }, c.fp);
  const expectDenied = (label: string, id: string, reason: string) => {
    const before = eventsText(c.root);
    const out = revokeBoardNotes(c.root, [id], "human:web");
    assert.deepEqual(out.revoked, [], `${label}：不得作废`);
    assert.equal(out.skipped[0]?.reason, reason, `${label}：拒绝原因必须为 ${reason}（实得 ${JSON.stringify(out.skipped)}）`);
    assert.equal(eventsText(c.root), before, `${label}：拒绝必须零副作用（events 逐字节不变）`);
    assert.ok(noRevokedEvent(id), `${label}：不得追加 request.revoked`);
  };

  // ① done/acked
  const doneNote = mk("done 负向");
  assert.equal(c.auth.claimRequest(doneNote.id, c.caller, c.fp).claimed, true);
  assert.equal(c.auth.ackRequest(doneNote.id, c.caller, { verdict: "accepted", note: "完成" }, c.fp).acked, true);
  const doneBefore = readFileSync(join(c.root, "requests", "done", `${doneNote.id}.md`), "utf8");
  expectDenied("done/acked", doneNote.id, "not_in_flight");
  assert.equal(readFileSync(join(c.root, "requests", "done", `${doneNote.id}.md`), "utf8"), doneBefore);

  // ② archived（acked → archive）
  const archivedNote = mk("archived 负向");
  c.auth.claimRequest(archivedNote.id, c.caller, c.fp);
  c.auth.ackRequest(archivedNote.id, c.caller, { verdict: "accepted", note: "完成" }, c.fp);
  assert.equal(c.auth.archiveDoneRequest(archivedNote.id, "human:web", c.fp, "归档").archived, true);
  expectDenied("acked→archived", archivedNote.id, "not_in_flight");

  // ③ archived（rejected → archive）
  const rejectedArchived = mk("rejected 后归档");
  const raPath = join(c.root, "requests", "todo", `${rejectedArchived.id}.md`);
  writeFileSync(raPath, readFileSync(raPath, "utf8").replace("rejected 后归档", "被篡改"), "utf8");
  c.auth.listVerifiedRequests(c.fp);
  assert.deepEqual(eventNames(c.root, rejectedArchived.id), ["request.created", "request.rejected"]);
  renameSync(raPath, join(c.root, "requests", "done", `${rejectedArchived.id}.md`));
  assert.equal(c.auth.archiveDoneRequest(rejectedArchived.id, "human:web", c.fp, "归档判拒件").archived, true);
  expectDenied("rejected→archived", rejectedArchived.id, "not_in_flight");
  assert.deepEqual(eventNames(c.root, rejectedArchived.id), ["request.created", "request.rejected", "request.archived"]);

  // ④ cleaned（非 acked 的纯事件 cleaned 也不得误放行）
  const cleanNoAck = mk("cleaned 非 acked");
  appendEvent(c.root, { event: "request.cleaned", actor: "system:requests", details: { request_id: cleanNoAck.id } });
  assert.deepEqual(eventNames(c.root, cleanNoAck.id), ["request.created", "request.cleaned"]);
  expectDenied("cleaned(non-acked)", cleanNoAck.id, "already_reclaimed_or_cleaned");

  // ⑤ cleaned（acked 后清理，既有 g671 行为不回归）
  const ownSource = { harness: "dsh", session_id: c.caller.session_id, actor: c.caller.actor, verified: true, auth_basis: "dsh-session-bound" as const };
  const cleanedNote = c.auth.createRequest({ source: ownSource, target: { goal: c.goal, action: "note", payload: {} }, reason: "cleaned 负向" }, c.fp);
  c.auth.claimRequest(cleanedNote.id, c.caller, c.fp);
  c.auth.ackRequest(cleanedNote.id, c.caller, { verdict: "accepted", note: "完成" }, c.fp);
  assert.equal(c.auth.cleanDoneRequest(cleanedNote.id, c.caller, c.fp).cleaned, true);
  expectDenied("cleaned(acked)", cleanedNote.id, "already_reclaimed_or_cleaned");

  // ⑥ already_revoked 幂等
  const revNote = mk("幂等负向");
  assert.deepEqual(revokeBoardNotes(c.root, [revNote.id], "human:web").revoked, [revNote.id]);
  const eventsAfterRevoke = eventsText(c.root);
  const again = revokeBoardNotes(c.root, [revNote.id], "human:web");
  assert.deepEqual(again.revoked, []);
  assert.equal(again.skipped[0]?.reason, "already_revoked");
  assert.equal(eventsText(c.root), eventsAfterRevoke, "重复作废不得追加事件");

  // ⑦ 不存在 id
  const missingId = "209912312359.0123456789abcdef";
  const missingBefore = eventsText(c.root);
  const missingOut = revokeBoardNotes(c.root, [missingId], "human:web");
  assert.deepEqual(missingOut.revoked, []);
  assert.equal(missingOut.skipped[0]?.reason, "not_found");
  assert.equal(eventsText(c.root), missingBefore);

  // ⑧ 正常在途（created）无文件：仍必须拒绝（不得把无文件放行扩大到在途纸条）。
  const missingInFlight = mk("在途无文件");
  rmSync(join(c.root, "requests", "todo", `${missingInFlight.id}.md`), { force: true });
  expectDenied("created 无文件", missingInFlight.id, "not_in_flight");

  // ⑨ 正常 claimed（doing）无文件：仍必须拒绝。
  const claimedMissing = mk("claimed 无文件");
  assert.equal(c.auth.claimRequest(claimedMissing.id, c.caller, c.fp).claimed, true);
  rmSync(join(c.root, "requests", "doing", `${claimedMissing.id}.md`), { force: true });
  expectDenied("claimed 无文件", claimedMissing.id, "not_in_flight");
});

test("g674 ④ 机器消费边界不变：claim/ack/list/inspect 对 rejected/gc 判定与作废前后一致、不复活", () => {
  // A. rejected→gc_reclaimed 无文件场景
  const { c, id: gcId } = seedRejectedThenGc("machine-gc");
  const claimgc = c.auth.claimRequest(gcId, c.caller, c.fp);
  assert.equal(claimgc.claimed, false, "gc 纸条绝不可被机器认领");
  assert.equal(claimgc.reason, "already_reclaimed_or_cleaned", `claim 对 gc 仍按终态拒绝（实得 ${claimgc.reason}）`);
  const ackgc = c.auth.ackRequest(gcId, c.caller, { verdict: "accepted", note: "试图" }, c.fp);
  assert.equal(ackgc.acked, false);
  assert.equal(ackgc.reason, "already_reclaimed_or_cleaned", `ack 对 gc 仍按终态拒绝（实得 ${ackgc.reason}）`);
  const beforeList = eventsText(c.root);
  const listBefore = c.auth.listVerifiedRequests(c.fp);
  assert.deepEqual(listBefore.pending, [], "list 不得列出 gc 纸条");
  assert.equal(listBefore.diagnostics.invalidated_by_restart ?? 0, 0, "gc 原件已移除，list 不应再扫描到");
  const inspectBefore = c.auth.inspectVerifiedRequests(c.fp);
  assert.deepEqual(inspectBefore.pending, [], "inspect 不得列出 gc 纸条");
  assert.equal(inspectBefore.diagnostics.invalidated_by_restart ?? 0, 0);
  assert.equal(eventsText(c.root), beforeList, "list/inspect 只读/无副作用");

  // 对照：人工作废可做
  const gcRev = revokeBoardNotes(c.root, [gcId], "human:web", "人工清理");
  assert.deepEqual(gcRev.revoked, [gcId], `人工作废必须可清理 gc 纸条（实得 ${JSON.stringify(gcRev)}）`);

  // 作废后机器消费判定保持一致且不复活（机器调用不写事件）。
  const eventsAfterRevoke = eventsText(c.root);
  const claimAfter = c.auth.claimRequest(gcId, c.caller, c.fp);
  assert.equal(claimAfter.claimed, false);
  assert.equal(claimAfter.reason, "already_reclaimed_or_cleaned");
  const ackAfter = c.auth.ackRequest(gcId, c.caller, { verdict: "accepted", note: "试图" }, c.fp);
  assert.equal(ackAfter.acked, false);
  assert.equal(ackAfter.reason, "already_reclaimed_or_cleaned");
  const listAfter = c.auth.listVerifiedRequests(c.fp);
  assert.deepEqual(listAfter.pending, []);
  assert.equal(listAfter.diagnostics.invalidated_by_restart ?? 0, 0);
  const inspectAfter = c.auth.inspectVerifiedRequests(c.fp);
  assert.deepEqual(inspectAfter.pending, []);
  assert.equal(inspectAfter.diagnostics.invalidated_by_restart ?? 0, 0);
  assert.equal(eventsText(c.root), eventsAfterRevoke, "作废后的机器消费拒绝不得追加/改写事件");

  // B. rejected 有文件场景：作废前后 list/inspect 诊断与 claim/ack 原因不变。
  const c2 = setup("machine-rejected");
  const seeded = seedStopped(c2.root, c2.goal, "机器边界判拒");
  writeSupervisorSession(c2.root, c2.auth.id, ROOT_TAG);
  const rejectedId = seeded.todo.id;
  const listed = c2.auth.listVerifiedRequests(c2.fp);
  assert.equal(listed.diagnostics.invalidated_by_restart, 1);
  assert.deepEqual(eventNames(c2.root, rejectedId), ["request.created", "request.rejected"]);
  const claimRejected = c2.auth.claimRequest(rejectedId, c2.caller, c2.fp);
  assert.equal(claimRejected.claimed, false);
  assert.equal(claimRejected.reason, "already_reclaimed_or_cleaned", "已判拒纸条 claim 仍按原语义拒绝");
  const ackRejected = c2.auth.ackRequest(rejectedId, c2.caller, { verdict: "accepted", note: "试图" }, c2.fp);
  assert.equal(ackRejected.acked, false);
  assert.equal(ackRejected.reason, "already_reclaimed_or_cleaned");
  const listBefore2 = eventsText(c2.root);
  const lb = c2.auth.listVerifiedRequests(c2.fp);
  assert.deepEqual(lb.pending, [], "判拒纸条不得进入 pending");
  assert.equal(lb.diagnostics.invalidated_by_restart, 1, "判拒文件仍在 todo，list 诊断不变");
  const ib = c2.auth.inspectVerifiedRequests(c2.fp);
  assert.deepEqual(ib.pending, []);
  assert.equal(ib.diagnostics.invalidated_by_restart, 1);
  assert.equal(eventsText(c2.root), listBefore2, "inspect 必须零副作用");

  const rev = revokeBoardNotes(c2.root, [rejectedId], "human:web", "清理判拒");
  assert.deepEqual(rev.revoked, [rejectedId]);
  const eventsAfterRevoke2 = eventsText(c2.root);
  assert.ok(eventsAfterRevoke2.startsWith(listBefore2), "作废只追加事件");
  const claimAfter2 = c2.auth.claimRequest(rejectedId, c2.caller, c2.fp);
  assert.equal(claimAfter2.claimed, false);
  assert.equal(claimAfter2.reason, "already_reclaimed_or_cleaned");
  const listAfter2 = c2.auth.listVerifiedRequests(c2.fp);
  assert.deepEqual(listAfter2.pending, []);
  assert.equal(listAfter2.diagnostics.invalidated_by_restart ?? 0, 0, "文件已离开 todo，list 不再诊断到");
  const inspectAfter2 = c2.auth.inspectVerifiedRequests(c2.fp);
  assert.deepEqual(inspectAfter2.pending, []);
  assert.equal(inspectAfter2.diagnostics.invalidated_by_restart ?? 0, 0);
  assert.equal(eventsText(c2.root), eventsAfterRevoke2, "作废后机器消费不复活、零事件");
  closeBoardNotes(c2.root);
});
