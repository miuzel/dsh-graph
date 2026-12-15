/**
 * g-671：**已被判拒（request.rejected）但文件仍物理留在 todo/doing 的纸条必须可人工作废**。
 *
 * 负责人实测：重启后旧权威签发的排队纸条被新权威在 `listVerifiedRequests` 判
 * `invalidated_by_restart` 并写 `request.rejected`，文件仍留在 `todo/`，看板把它显示在「排队中」，
 * 但点作废被 `revokeRequest` 的 `terminal(h)` 挡住（返回 conflict reason）。
 *
 * 本套件用真实文件、真实验签、真实事件流覆盖：
 *   ① 真实复现：旧权威签发 → 新权威 `listVerifiedRequests` 判拒 → 作废成功（todo）；
 *   ② doing 判拒（ack 通道）与其它 rejected reason（hash_mismatch）也可作废，审计如实；
 *   ③ 仍拒绝：done/acked、archived、cleaned、already_revoked、invalid_format（真错误）
 *      —— 逐类负向且零副作用；g-674 起 gc_reclaimed 与「已判拒但无文件」改为允许作废（下方正向断言）；
 *   ④ 机器消费不放宽：claim/ack/list/inspect 对 rejected/invalidated 仍 fail-closed，作废后不复活；
 *   ⑤ 幂等与正常在途纸条作废路径不回归；
 *   ⑥ 看板投影（权威路径与 foldOnly）把作废后的纸条从 todo 移入只读 revoked 桶。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { adoptChannelAuthority, closeBoardNotes, readBoardNotes, revokeBoardNotes } from "../board-notes.ts";
import { RequestAuthority } from "../requests.ts";
import { createGoal, init, writeSupervisorSession } from "../ops.ts";

const ROOT_TAG = "g671-rejected-revoke";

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
function setup(name: string): Ctx {
  const root = makeRoot(name);
  const goal = createGoal(root, { title: `g671 目标 ${name}`, version: "v1", actor: ROOT_TAG });
  const auth = track(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  adoptChannelAuthority(root, auth);
  const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };
  return {
    root, auth, fp: auth.rootFingerprint, goal, caller,
    src: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" },
  };
}

const files = (root: string, lane: string) => {
  const dir = join(root, "requests", lane);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
};
const eventsText = (root: string) => readFileSync(join(root, "events.jsonl"), "utf8");
const eventsOf = (root: string, id: string) => eventsText(root).split("\n").filter(Boolean)
  .map((line) => { try { return JSON.parse(line); } catch { return null; } })
  .filter((e) => e && e.details?.request_id === id);

const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };

/** 旧权威签发（可选领用）后停掉，返回签发出的纸条与旧权威 id。 */
function seedStopped(root: string, goal: string, label: string, claimDoing = false) {
  const old = track(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, old.id, ROOT_TAG);
  const oldCaller = { session_id: old.id, actor: `agent:${old.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };
  const mk = (suffix: string) => old.createRequest(
    { source: src, target: { goal, action: "note", payload: {} }, reason: `${label} ${suffix}` }, old.rootFingerprint);
  const todo = mk("todo");
  const doing = claimDoing ? mk("doing") : null;
  if (doing) {
    assert.equal(old.claimRequest(doing.id, oldCaller, old.rootFingerprint).claimed, true, "前置：旧权威必须能领用在做纸条");
  }
  old.close();
  return { oldId: old.id, todo, doing };
}

test("g671 ① 真实复现：旧权威签发 → 新权威 listVerifiedRequests 判拒 invalidated_by_restart → 作废成功（todo）", () => {
  const root = makeRoot("repro");
  const goal = createGoal(root, { title: "g671 复现目标", version: "v1", actor: ROOT_TAG });
  const seeded = seedStopped(root, goal, "重启遗留");
  const { todo } = seeded;

  const current = track(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, current.id, ROOT_TAG);
  adoptChannelAuthority(root, current);
  const fp = current.rootFingerprint;

  // 前置：新权威扫描 todo/ 判拒（写 request.rejected），文件仍留在 todo/。
  const listed = current.listVerifiedRequests(fp);
  assert.deepEqual(listed.pending, [], "判拒纸条不得进入机器可消费 pending");
  assert.equal(listed.diagnostics.invalidated_by_restart, 1,
    `listVerifiedRequests 必须报告 invalidated_by_restart=1（实得 ${JSON.stringify(listed.diagnostics)}）`);
  assert.deepEqual(eventsOf(root, todo.id).map((e: any) => e.event), ["request.created", "request.rejected"],
    "前置：必须已写入 request.rejected");
  const rejected: any = eventsOf(root, todo.id).find((e: any) => e.event === "request.rejected");
  assert.equal(rejected.details.reason, "invalidated_by_restart");
  assert.deepEqual(files(root, "todo"), [`${todo.id}.md`], "前置：判拒后文件仍物理留在 todo/");

  const bytesBefore = readFileSync(join(root, "requests", "todo", `${todo.id}.md`), "utf8");
  const eventsBefore = eventsText(root);

  const out = revokeBoardNotes(root, [todo.id], "human:web", "清理重启判拒遗留");
  assert.deepEqual(out, { revoked: [todo.id], skipped: [], unavailable: null },
    `g-671：已判拒但仍留在 todo/ 的纸条作废必须成功（实得 ${JSON.stringify(out)}）`);

  // 文件移动 + 原件逐字节不变 + 事件只追加且审计诚实。
  assert.deepEqual(files(root, "todo"), [], "作废后必须离开 todo/");
  assert.deepEqual(files(root, "revoked"), [`${todo.id}.md`], "原件必须移入 requests/revoked/");
  assert.equal(readFileSync(join(root, "requests", "revoked", `${todo.id}.md`), "utf8"), bytesBefore,
    "作废不得改写原件内容");
  const after = eventsText(root);
  assert.ok(after.startsWith(eventsBefore), "events.jsonl 只追加不改写（作废前内容仍是前缀）");
  assert.deepEqual(eventsOf(root, todo.id).map((e: any) => e.event),
    ["request.created", "request.rejected", "request.revoked"], "事件链必须保留 rejected 并追加 revoked");
  const ev: any = eventsOf(root, todo.id).find((e: any) => e.event === "request.revoked");
  assert.equal(ev.details.from, "todo");
  assert.equal(ev.details.revoked_by, "human:web");
  assert.equal(ev.details.reason, "清理重启判拒遗留");
  assert.equal(ev.details.revoked_to, `requests/revoked/${todo.id}.md`);
  assert.equal(ev.details.verified, false, "无法验签的已判拒纸条作废不得伪造成 verified:true");
  assert.equal(ev.details.verify_reason, "invalidated_by_restart", "必须如实记 verify_reason");
  assert.equal(ev.details.authority_id, seeded.oldId, "必须记录原 authority id");
  assert.equal(ev.details.authority_kind, "dsh-plugin", "必须记录原 authority kind");

  // 投影：离开排队中，进入只读 revoked 泳道，计数更新，且不提供作废入口（lane=revoked）。
  const view = readBoardNotes(root, { fresh: true });
  assert.deepEqual(view.todo.map((n) => n.id), [], "看板排队中不得再显示已作废纸条");
  assert.deepEqual(view.revoked.map((n) => n.id), [todo.id], "必须进入只读「已作废」泳道");
  assert.equal(view.counts.todo, 0);
  assert.equal(view.counts.revoked, 1);
  const projected = view.revoked[0];
  assert.equal(projected.lane, "revoked");
  assert.equal(projected.step, "revoked");
  assert.equal(projected.revocation?.by, "human:web");
  assert.equal(projected.revocation?.reason, "清理重启判拒遗留");
  assert.equal(projected.revocation?.from, "todo");

  // 幂等：重复作废返 already_revoked，不重复追加事件/移动。
  const eventsAfterRevoke = eventsText(root);
  const again = revokeBoardNotes(root, [todo.id], "human:web", "再来一次");
  assert.deepEqual(again.revoked, []);
  assert.equal(again.skipped[0]?.reason, "already_revoked",
    `重复作废必须返 already_revoked（实得 ${JSON.stringify(again.skipped)}）`);
  assert.equal(eventsText(root), eventsAfterRevoke, "重复作废不得追加事件");
  assert.deepEqual(files(root, "revoked"), [`${todo.id}.md`]);

  // 未判拒（正常在途）纸条作废路径不回归。
  const normal = current.createRequest({ source: src, target: { goal, action: "note", payload: {} }, reason: "正常在途" }, fp);
  const normalOut = revokeBoardNotes(root, [normal.id], "human:web", "正常作废");
  assert.deepEqual(normalOut.revoked, [normal.id]);
  const normalEv: any = eventsOf(root, normal.id).find((e: any) => e.event === "request.revoked");
  assert.equal(normalEv.details.verified, true, "可验签的正常纸条仍应如实标 verified:true");
  closeBoardNotes(root);
});

test("g671 ② doing 判拒（ack 路径）与其它 rejected reason（hash_mismatch）同样可作废，审计如实", () => {
  const root = makeRoot("reasons");
  const goal = createGoal(root, { title: "g671 多原因目标", version: "v1", actor: ROOT_TAG });
  const seeded = seedStopped(root, goal, "doing 判拒", true);
  assert.ok(seeded.doing, "前置：doing 纸条必须存在");
  const doing = seeded.doing!;

  const current = track(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, current.id, ROOT_TAG);
  adoptChannelAuthority(root, current);
  const fp = current.rootFingerprint;
  const caller = { session_id: current.id, actor: `agent:${current.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };

  // doing/ 判拒：新权威 ack 旧权威领用的纸条 ⇒ 如实拒绝并写 request.rejected(invalidated_by_restart)。
  const ack = current.ackRequest(doing.id, caller, { verdict: "accepted", note: "试图回执" }, fp);
  assert.equal(ack.acked, false);
  assert.equal(ack.reason, "invalidated_by_restart");
  assert.deepEqual(eventsOf(root, doing.id).map((e: any) => e.event),
    ["request.created", "request.claimed", "request.rejected"], "前置：ack 路径必须已写 request.rejected");
  assert.deepEqual(files(root, "doing"), [`${doing.id}.md`], "前置：判拒后文件仍在 doing/");

  const out = revokeBoardNotes(root, [doing.id], "human:web", "清理 doing 判拒");
  assert.deepEqual(out, { revoked: [doing.id], skipped: [], unavailable: null },
    `g-671：仍在 doing/ 的已判拒纸条必须可作废（实得 ${JSON.stringify(out)}）`);
  assert.deepEqual(files(root, "doing"), []);
  assert.deepEqual(files(root, "revoked"), [`${doing.id}.md`]);
  const ev: any = eventsOf(root, doing.id).find((e: any) => e.event === "request.revoked");
  assert.equal(ev.details.from, "doing");
  assert.equal(ev.details.verified, false);
  assert.equal(ev.details.verify_reason, "invalidated_by_restart");
  assert.equal(ev.details.authority_id, seeded.oldId);
  assert.equal(ev.details.claimed_by_actor, `agent:${seeded.oldId}`, "doing 作废仍必须带领用人");
  assert.equal(ev.details.claimed_by_session, seeded.oldId);

  // 其它 rejected reason：本权威签发但文件被篡改 ⇒ 机器判拒 hash_mismatch ⇒ 人工作废仍可清理并如实标注。
  const tampered = current.createRequest({ source: src, target: { goal, action: "note", payload: {} }, reason: "将被篡改" }, fp);
  const tamperedPath = join(root, "requests", "todo", `${tampered.id}.md`);
  writeFileSync(tamperedPath, readFileSync(tamperedPath, "utf8").replace("将被篡改", "内容被改写"), "utf8");
  current.listVerifiedRequests(fp);
  assert.deepEqual(eventsOf(root, tampered.id).map((e: any) => e.event), ["request.created", "request.rejected"]);
  const tamperedRejected: any = eventsOf(root, tampered.id).find((e: any) => e.event === "request.rejected");
  assert.equal(tamperedRejected.details.reason, "hash_mismatch");
  assert.deepEqual(eventsOf(root, seeded.todo.id).map((e: any) => e.event), ["request.created", "request.rejected"],
    "前置：旧权威 todo 也被同一轮 listVerifiedRequests 判拒");
  assert.deepEqual(files(root, "todo").slice().sort(),
    [`${seeded.todo.id}.md`, `${tampered.id}.md`].sort(), "判拒后文件仍在 todo/");

  const tamperedOut = revokeBoardNotes(root, [tampered.id], "human:web", "清理篡改判拒件");
  assert.deepEqual(tamperedOut.revoked, [tampered.id],
    `其它 rejected reason（hash_mismatch）且文件仍在 todo/ 也必须可作废（实得 ${JSON.stringify(tamperedOut)}）`);
  const tEv: any = eventsOf(root, tampered.id).find((e: any) => e.event === "request.revoked");
  assert.equal(tEv.details.verified, false);
  assert.equal(tEv.details.verify_reason, "hash_mismatch");
  assert.equal(tEv.details.authority_id, current.id);
  assert.ok(files(root, "revoked").includes(`${tampered.id}.md`));

  // 旧权威的 todo 同样已判拒（invalidated_by_restart）且仍在 todo/ ⇒ 也可作废。
  const seededOut = revokeBoardNotes(root, [seeded.todo.id], "human:web", "清理重启判拒 todo");
  assert.deepEqual(seededOut.revoked, [seeded.todo.id]);
  const seededEv: any = eventsOf(root, seeded.todo.id).find((e: any) => e.event === "request.revoked");
  assert.equal(seededEv.details.verified, false);
  assert.equal(seededEv.details.verify_reason, "invalidated_by_restart");

  // foldOnly 投影同样进入 revoked 桶（取消登记权威 ⇒ 只读折叠路径）。
  closeBoardNotes(root);
  const folded = readBoardNotes(root, { fresh: true });
  assert.deepEqual(folded.diagnostics, {}, "foldOnly 的 diagnostics 必须为空（自证走折叠路径）");
  assert.deepEqual(folded.todo.map((n) => n.id), []);
  assert.deepEqual(folded.doing.map((n) => n.id), []);
  assert.deepEqual(folded.revoked.map((n) => n.id).sort(), [doing.id, tampered.id, seeded.todo.id].sort());
  assert.ok(folded.revoked.every((n) => n.lane === "revoked"));
});

test("g671 ③ 负向：done/acked、archived、cleaned、already_revoked、invalid_format 仍拒绝且零副作用（g-674 起 gc_reclaimed/无文件改正向）", () => {
  const c = setup("negatives");
  const noRevokedEvent = (id: string) => !eventsOf(c.root, id).some((e: any) => e.event === "request.revoked");
  const mk = (reason: string) => c.auth.createRequest(
    { source: c.src, target: { goal: c.goal, action: "note", payload: {} }, reason }, c.fp);

  // ① done/（acked）⇒ not_in_flight，done/ 原件零改动。
  const doneNote = mk("done 负向");
  c.auth.claimRequest(doneNote.id, c.caller, c.fp);
  c.auth.ackRequest(doneNote.id, c.caller, { verdict: "accepted", note: "完成" }, c.fp);
  const doneBefore = readFileSync(join(c.root, "requests", "done", `${doneNote.id}.md`), "utf8");
  const doneOut = revokeBoardNotes(c.root, [doneNote.id], "human:web");
  assert.deepEqual(doneOut.revoked, []);
  assert.equal(doneOut.skipped[0]?.reason, "not_in_flight");
  assert.equal(readFileSync(join(c.root, "requests", "done", `${doneNote.id}.md`), "utf8"), doneBefore);
  assert.ok(noRevokedEvent(doneNote.id));
  assert.ok(!files(c.root, "revoked").includes(`${doneNote.id}.md`));

  // ② archived（done → archive）⇒ not_in_flight。
  const archivedNote = mk("archived 负向");
  c.auth.claimRequest(archivedNote.id, c.caller, c.fp);
  c.auth.ackRequest(archivedNote.id, c.caller, { verdict: "accepted", note: "完成" }, c.fp);
  assert.equal(c.auth.archiveDoneRequest(archivedNote.id, "human:web", c.fp, "归档").archived, true);
  const archivedOut = revokeBoardNotes(c.root, [archivedNote.id], "human:web");
  assert.deepEqual(archivedOut.revoked, []);
  assert.equal(archivedOut.skipped[0]?.reason, "not_in_flight");
  assert.ok(noRevokedEvent(archivedNote.id));

  // ②b archived（已判拒文件经归档通道归入 archive/）⇒ 不得作废（文件不在 todo/doing）。
  const rejectedArchived = mk("rejected 后归档");
  const raPath = join(c.root, "requests", "todo", `${rejectedArchived.id}.md`);
  writeFileSync(raPath, readFileSync(raPath, "utf8").replace("rejected 后归档", "被篡改"), "utf8");
  c.auth.listVerifiedRequests(c.fp);
  assert.deepEqual(eventsOf(c.root, rejectedArchived.id).map((e: any) => e.event), ["request.created", "request.rejected"]);
  renameSync(raPath, join(c.root, "requests", "done", `${rejectedArchived.id}.md`));
  assert.equal(c.auth.archiveDoneRequest(rejectedArchived.id, "human:web", c.fp, "归档判拒件").archived, true,
    "前置：已判拒文件可由归档通道收走（done/）");
  const raOut = revokeBoardNotes(c.root, [rejectedArchived.id], "human:web");
  assert.deepEqual(raOut.revoked, []);
  assert.equal(raOut.skipped[0]?.reason, "not_in_flight", `已归档的判拒件必须拒绝（实得 ${JSON.stringify(raOut.skipped)}）`);
  assert.ok(noRevokedEvent(rejectedArchived.id));
  assert.deepEqual(eventsOf(c.root, rejectedArchived.id).map((e: any) => e.event),
    ["request.created", "request.rejected", "request.archived"]);

  // ③ cleaned ⇒ already_reclaimed_or_cleaned。
  const ownSource = { harness: "dsh", session_id: c.caller.session_id, actor: c.caller.actor, verified: true, auth_basis: "dsh-session-bound" as const };
  const cleanedNote = c.auth.createRequest({ source: ownSource, target: { goal: c.goal, action: "note", payload: {} }, reason: "cleaned 负向" }, c.fp);
  c.auth.claimRequest(cleanedNote.id, c.caller, c.fp);
  c.auth.ackRequest(cleanedNote.id, c.caller, { verdict: "accepted", note: "完成" }, c.fp);
  assert.equal(c.auth.cleanDoneRequest(cleanedNote.id, c.caller, c.fp).cleaned, true);
  const cleanedOut = revokeBoardNotes(c.root, [cleanedNote.id], "human:web");
  assert.deepEqual(cleanedOut.revoked, []);
  assert.equal(cleanedOut.skipped[0]?.reason, "already_reclaimed_or_cleaned");
  assert.ok(noRevokedEvent(cleanedNote.id));

  // ④ gc_reclaimed（g-674 起允许作废）：原件已被 GC 移除 ⇒ 纯事件终态作废成功，零文件移动，
  //    事件如实标注 verified:false / verify_reason=file_missing / 原 authority。
  const gcNote = mk("gc 正向");
  c.auth.claimRequest(gcNote.id, c.caller, c.fp);
  const eventFile = join(c.root, "events.jsonl");
  const aged = readFileSync(eventFile, "utf8").split("\n").filter(Boolean).map((line) => {
    const e = JSON.parse(line);
    if (e.details?.request_id === gcNote.id && e.event === "request.claimed") e.ts = new Date(Date.now() - 25 * 3600_000).toISOString();
    return JSON.stringify(e);
  });
  writeFileSync(eventFile, aged.join("\n") + "\n", "utf8");
  assert.ok(c.auth.gcRequests().reclaimed >= 1, "前置：doing_stale 必须仍能回收 25h 的 doing");
  assert.ok(eventsOf(c.root, gcNote.id).some((e: any) => e.event === "request.gc_reclaimed"));
  assert.ok(!files(c.root, "todo").includes(`${gcNote.id}.md`) && !files(c.root, "doing").includes(`${gcNote.id}.md`),
    "前置：gc_reclaimed 后原件必须已被 GC 移除（无文件）");
  const gcEventsBefore = eventsText(c.root);
  const gcOut = revokeBoardNotes(c.root, [gcNote.id], "human:web", "清理 gc 回收纸条");
  assert.deepEqual(gcOut, { revoked: [gcNote.id], skipped: [], unavailable: null },
    `g-674：gc_reclaimed（无文件）纸条作废必须成功（实得 ${JSON.stringify(gcOut)}）`);
  assert.ok(eventsText(c.root).startsWith(gcEventsBefore), "events.jsonl 只追加不改写");
  assert.ok(!files(c.root, "revoked").includes(`${gcNote.id}.md`), "无文件时不移动任何文件（不得凭空产生 revoked/ 原件）");
  assert.deepEqual(eventsOf(c.root, gcNote.id).map((e: any) => e.event),
    ["request.created", "request.claimed", "request.gc_reclaimed", "request.revoked"]);
  const gcEv: any = eventsOf(c.root, gcNote.id).find((e: any) => e.event === "request.revoked");
  assert.equal(gcEv.details.from, "gc_reclaimed");
  assert.equal(gcEv.details.verified, false, "已回收纸条作废不得伪造成 verified:true");
  assert.equal(gcEv.details.verify_reason, "file_missing");
  assert.equal(gcEv.details.authority_id, c.auth.id);
  assert.equal(gcEv.details.revoked_to, undefined, "无文件时不得写 revoked_to");
  const gcView = readBoardNotes(c.root, { fresh: true });
  assert.ok(!gcView.rejected.some((n) => n.id === gcNote.id), "不得留在被拒桶");
  assert.ok(gcView.revoked.some((n) => n.id === gcNote.id), "必须进入只读已作废桶");

  // ⑤ already_revoked（幂等）。
  const revNote = mk("幂等负向");
  assert.deepEqual(revokeBoardNotes(c.root, [revNote.id], "human:web").revoked, [revNote.id]);
  const eventsAfter = eventsText(c.root);
  const again = revokeBoardNotes(c.root, [revNote.id], "human:web");
  assert.deepEqual(again.revoked, []);
  assert.equal(again.skipped[0]?.reason, "already_revoked");
  assert.equal(eventsText(c.root), eventsAfter, "重复作废不得追加事件");

  // ⑥ 已判拒且文件不在 todo/doing（纯 rejected，无 gc 事件）⇒ g-674 起允许作废（纯事件终态，零文件移动）。
  const goneRejected = mk("判拒后移走文件");
  const gonePath = join(c.root, "requests", "todo", `${goneRejected.id}.md`);
  writeFileSync(gonePath, readFileSync(gonePath, "utf8").replace("判拒后移走文件", "被篡改"), "utf8");
  c.auth.listVerifiedRequests(c.fp);
  assert.deepEqual(eventsOf(c.root, goneRejected.id).map((e: any) => e.event), ["request.created", "request.rejected"]);
  rmSync(gonePath, { force: true });
  const goneBefore = eventsText(c.root);
  const goneOut = revokeBoardNotes(c.root, [goneRejected.id], "human:web");
  assert.deepEqual(goneOut, { revoked: [goneRejected.id], skipped: [], unavailable: null },
    `g-674：纯 rejected（无文件、无 gc 事件）纸条作废必须成功（实得 ${JSON.stringify(goneOut)}）`);
  assert.ok(eventsText(c.root).startsWith(goneBefore), "events.jsonl 只追加不改写");
  assert.ok(!files(c.root, "revoked").includes(`${goneRejected.id}.md`), "无文件时不移动任何文件");
  assert.deepEqual(eventsOf(c.root, goneRejected.id).map((e: any) => e.event),
    ["request.created", "request.rejected", "request.revoked"]);
  const goneEv: any = eventsOf(c.root, goneRejected.id).find((e: any) => e.event === "request.revoked");
  assert.equal(goneEv.details.from, "rejected");
  assert.equal(goneEv.details.verified, false);
  assert.equal(goneEv.details.verify_reason, "file_missing");
  assert.equal(goneEv.details.revoked_to, undefined);
  assert.equal(goneEv.details.authority_id, c.auth.id);

  // ⑦ 已判拒但文件格式非法（invalid_format 属真错误，不放行）⇒ 拒绝且零副作用。
  const malformed = mk("判拒后格式非法");
  const malformedPath = join(c.root, "requests", "todo", `${malformed.id}.md`);
  writeFileSync(malformedPath, "not-a-valid-note\n", "utf8");
  c.auth.listVerifiedRequests(c.fp);
  assert.deepEqual(eventsOf(c.root, malformed.id).map((e: any) => e.event), ["request.created", "request.rejected"]);
  const malformedBefore = eventsText(c.root);
  const malformedOut = revokeBoardNotes(c.root, [malformed.id], "human:web");
  assert.deepEqual(malformedOut.revoked, []);
  assert.equal(malformedOut.skipped[0]?.reason, "invalid_format",
    `invalid_format 仍必须拒绝（实得 ${JSON.stringify(malformedOut.skipped)}）`);
  assert.equal(eventsText(c.root), malformedBefore, "invalid_format 拒绝必须零副作用");
  assert.ok(existsSync(malformedPath), "invalid_format 文件不得被移走");
  assert.ok(noRevokedEvent(malformed.id));

  // ⑧ 不存在 / 孤儿文件 ⇒ not_found，零落盘。
  const missingId = "209912312359.0123456789abcdef";
  const missingOut = revokeBoardNotes(c.root, [missingId], "human:web");
  assert.deepEqual(missingOut.revoked, []);
  assert.equal(missingOut.skipped[0]?.reason, "not_found");
  closeBoardNotes(c.root);
});

test("g671 ④ 机器消费不放宽：claim/ack/list/inspect 对 rejected/invalidated 仍拒绝，作废后不复活（对照）", () => {
  const root = makeRoot("machine");
  const goal = createGoal(root, { title: "g671 机器边界目标", version: "v1", actor: ROOT_TAG });

  // 旧权威签发两张 todo（一张走 claim 拒绝、一张走 listVerified 判拒）与一张 doing。
  const old = track(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, old.id, ROOT_TAG);
  const oldCaller = { session_id: old.id, actor: `agent:${old.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };
  const mk = (suffix: string) => old.createRequest(
    { source: src, target: { goal, action: "note", payload: {} }, reason: `机器边界 ${suffix}` }, old.rootFingerprint);
  const claimCase = mk("claim");
  const listCase = mk("list");
  const doingCase = mk("doing");
  assert.equal(old.claimRequest(doingCase.id, oldCaller, old.rootFingerprint).claimed, true);
  old.close();

  const current = track(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, current.id, ROOT_TAG);
  adoptChannelAuthority(root, current);
  const fp = current.rootFingerprint;
  const caller = { session_id: current.id, actor: `agent:${current.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };

  // 前置：claim 机器消费仍按原 reason 拒绝（invalidated_by_restart）并落 rejected。
  const claimed = current.claimRequest(claimCase.id, caller, fp);
  assert.equal(claimed.claimed, false, "已停权威的 todo 仍不可被机器认领");
  assert.equal(claimed.reason, "invalidated_by_restart", `claim 拒绝原因必须保持原语义（实得 ${claimed.reason}）`);
  assert.ok(!files(root, "doing").includes(`${claimCase.id}.md`));

  // listVerifiedRequests（写通道消费入口）：仍不列出 pending，并如实诊断；只读 inspect 零写盘。
  const beforeInspect = eventsText(root);
  const inspected = current.inspectVerifiedRequests(fp);
  assert.deepEqual(inspected.pending, [], "inspect 不得把无法验签纸条列为可消费");
  assert.equal(inspected.diagnostics.invalidated_by_restart, 2,
    `inspect 必须诊断两张无法验签 todo（claimCase 已被判拒 + listCase 待判拒）（实得 ${JSON.stringify(inspected.diagnostics)}）`);
  assert.equal(eventsText(root), beforeInspect, "inspect 必须零副作用");
  const listed = current.listVerifiedRequests(fp);
  assert.deepEqual(listed.pending, [], "listVerifiedRequests 的 pending 不得包含判拒/已停纸条");
  assert.equal(listed.diagnostics.invalidated_by_restart, 2);
  assert.deepEqual(eventsOf(root, listCase.id).map((e: any) => e.event), ["request.created", "request.rejected"],
    "前置：listVerifiedRequests 必须已写 request.rejected");
  const listedReject: any = eventsOf(root, listCase.id).find((e: any) => e.event === "request.rejected");
  assert.equal(listedReject.details.reason, "invalidated_by_restart");
  assert.deepEqual(files(root, "todo").slice().sort(), [`${claimCase.id}.md`, `${listCase.id}.md`].sort(), "两张判拒纸条仍在 todo/");

  // ack 机器消费仍拒绝（doing 的已停权威纸条）。
  const ack = current.ackRequest(doingCase.id, caller, { verdict: "accepted", note: "试图" }, fp);
  assert.equal(ack.acked, false, "已停权威的 doing 仍不可被机器回执");
  assert.equal(ack.reason, "invalidated_by_restart");

  // 对照：同样的已判拒纸条，人工作废可以清理（listCase 与 claimCase）。
  const rev = revokeBoardNotes(root, [claimCase.id, listCase.id], "human:web", "人工清理");
  assert.deepEqual(rev.revoked.slice().sort(), [claimCase.id, listCase.id].sort(),
    `人工作废必须能清理已判拒纸条（实得 ${JSON.stringify(rev)}）`);
  assert.deepEqual(files(root, "todo"), []);
  assert.deepEqual(files(root, "revoked").slice().sort(), [`${claimCase.id}.md`, `${listCase.id}.md`].sort());

  // 作废后机器消费仍拒绝且不复活：claim/ack 拒绝、list/inspect 不列出、事件零变化。
  const eventsBeforeMachine = eventsText(root);
  const claimAfter = current.claimRequest(listCase.id, caller, fp);
  assert.equal(claimAfter.claimed, false, "作废后纸条绝不得复活为可认领");
  assert.equal(claimAfter.reason, "already_reclaimed_or_cleaned", `作废后 claim 原因必须仍是终态拒绝（实得 ${claimAfter.reason}）`);
  const ackAfter = current.ackRequest(claimCase.id, caller, { verdict: "accepted", note: "试图" }, fp);
  assert.equal(ackAfter.acked, false);
  assert.equal(ackAfter.reason, "already_reclaimed_or_cleaned", `作废后 ack 原因必须仍是终态拒绝（实得 ${ackAfter.reason}）`);
  const listAfter = current.listVerifiedRequests(fp);
  assert.deepEqual(listAfter.pending, [], "作废后 listVerifiedRequests 不得复活");
  assert.equal(listAfter.diagnostics.invalidated_by_restart ?? 0, 0,
    `作废文件已离开 todo/，list 不得再扫描到（实得 ${JSON.stringify(listAfter.diagnostics)}）`);
  const inspectAfter = current.inspectVerifiedRequests(fp);
  assert.deepEqual(inspectAfter.pending, []);
  assert.equal(inspectAfter.diagnostics.invalidated_by_restart ?? 0, 0);
  assert.equal(eventsText(root), eventsBeforeMachine, "作废后的机器消费拒绝不得追加/改写事件");
  assert.deepEqual(files(root, "revoked").slice().sort(), [`${claimCase.id}.md`, `${listCase.id}.md`].sort());
  closeBoardNotes(root);
});
