/**
 * g-672：`#history` 的 `request.archived` 分支缺 `terminal(h)` 守卫 —— **防御性加固**。
 *
 * 问题（g-671 复核时发现的**既有**设计缺口，非 g-671 引入）：折叠循环里 `revoked` 分支早已有
 * `terminal(h)` 守卫，`archived` 分支却只有 `if (!h.acked && !h.rejected) continue;`。合成的乱序
 * 事件序列 `rejected → revoked → archived` 因此会把 `last` 改成 `archived`，而看板投影
 * （`foldEvents`）里 `f.archived` 分流**先于** `f.revoked` 且直接 `continue` ⇒ **已作废纸条被隐藏**。
 *
 * 当前公开 API 不可达（`archiveDoneRequest` 对 `last.event === "request.revoked"` 返回
 * `already_revoked`），所以本套件**故意从事件流层注入**该序列：可达性论证本身就是判据 4 的断言，
 * 不是测试的豁免理由。
 *
 * 覆盖：
 *   ① 症状（负向对照靶心）：合成 `rejected → revoked → archived` 后，已作废纸条必须仍在 `revoked` 桶，
 *      不得被 `archived` 吞掉；权威路径与 foldOnly 两条投影同口径；对照纸条（合法已归档）不受影响。
 *   ② 同口径：`cleaned` / `gc_reclaimed` 终态同样不得被 `archived` 覆盖（与 `revoked` 分支对齐）。
 *   ③ 公开 API 不变：已作废纸条归档仍 `already_revoked`；合法 `acked → archived` 仍成功。
 *   ④ 合法终态优先级不回归：acked/rejected 后的归档仍归入 archived，revoked 覆盖 rejected 仍有效。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { adoptChannelAuthority, closeBoardNotes, readBoardNotes, revokeBoardNotes } from "../board-notes.ts";
import { appendEvent } from "../events.ts";
import { RequestAuthority } from "../requests.ts";
import { createGoal, init, writeSupervisorSession } from "../ops.ts";

const ROOT_TAG = "g672-archived-terminal-guard";
const createdRoots = new Set<string>();
const openedAuthorities = new Set<RequestAuthority>();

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

type Ctx = {
  root: string;
  auth: RequestAuthority;
  fp: string;
  goal: string;
  src: { harness: string; session_id: string; actor: string; verified: false; auth_basis: "web-session-cookie" };
  caller: { session_id: string; actor: string; verified: true; auth_basis: "dsh-session-bound" };
};
const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false as const, auth_basis: "web-session-cookie" as const };

function makeRoot(name: string): string {
  const base = join(process.cwd(), "tmp", ROOT_TAG, `${name}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(base, "tmp"), { recursive: true });
  const root = join(base, ".dsh-graph");
  mkdirSync(root, { recursive: true });
  init(root);
  createdRoots.add(root);
  return root;
}

function setup(name: string): Ctx {
  const root = makeRoot(name);
  const goal = createGoal(root, { title: `g672 目标 ${name}`, version: "v1", actor: ROOT_TAG });
  const auth = new RequestAuthority(root, "dsh-plugin");
  openedAuthorities.add(auth);
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  adoptChannelAuthority(root, auth);
  const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };
  return { root, auth, fp: auth.rootFingerprint, goal, src, caller };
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

/** 只追加事件（**不经**公开 API 的状态机，故能构造公开 API 到不了的乱序序列）。 */
function push(c: Ctx, id: string, event: string, details: Record<string, unknown> = {}) {
  return appendEvent(c.root, { event: `request.${event}`, actor: "test:g672", details: { request_id: id, ...details } });
}

function note(c: Ctx, reason: string) {
  return c.auth.createRequest({ source: src, target: { goal: c.goal, action: "note", payload: {} }, reason }, c.fp).id;
}

/** 在同一个根上依次取「权威路径」与「foldOnly」两条投影（foldOnly = 取消登记权威）。 */
function bothPaths(root: string) {
  const authority = readBoardNotes(root, { fresh: true });
  closeBoardNotes(root);
  const foldOnly = readBoardNotes(root, { fresh: true });
  return { authority, foldOnly };
}

test("g672 ① 合成 rejected→revoked→archived：已作废纸条不得被 archived 隐藏（两条投影同口径）", () => {
  const c = setup("hidden-revoked");
  // 靶心纸条：合成的乱序序列（公开 API 到不了，故直接注入事件流）。
  const id = note(c, "rejected→revoked→archived");
  // 对照纸条：真实合法的 `acked → 归档`，必须保持既有行为（加严不得误伤）。
  const kept = note(c, "acked→archived 对照");
  c.auth.claimRequest(kept, c.caller, c.fp);
  c.auth.ackRequest(kept, c.caller, { verdict: "accepted", note: "对照" }, c.fp);
  const legal = c.auth.archiveDoneRequest(kept, "human:web", c.fp);
  assert.deepEqual(legal, { archived: true, archived_to: legal.archived_to }, "对照：合法归档必须成功");

  // 前置自证：绿灯不是因为序列没造出来 —— 事件必须逐条落盘且顺序精确。
  push(c, id, "rejected", { reason: "g672_rejected" });
  push(c, id, "revoked", { reason: "g672_revoked", from: "todo", revoked_by: "human:web" });
  push(c, id, "archived", { reason: "g672_archived", from: "done" });
  assert.deepEqual(eventNames(c.root, id),
    ["request.created", "request.rejected", "request.revoked", "request.archived"],
    "前置：靶心事件流必须是 created→rejected→revoked→archived（否则断言空转）");
  assert.deepEqual(eventNames(c.root, kept), ["request.created", "request.claimed", "request.acked", "request.archived"],
    "对照：合法序列必须真实跑通");

  const { authority, foldOnly } = bothPaths(c.root);
  for (const [name, view] of [["权威路径", authority], ["foldOnly", foldOnly]] as const) {
    assert.equal(Object.keys(view.diagnostics).length > 0, name === "权威路径",
      `${name}：必须是预期的那条路径（权威路径有诊断、foldOnly 为空）`);
    // ⚠️ 症状靶心：去掉守卫后 `archived` 会覆盖 `last`，`f.archived` 先于 `f.revoked` 分流 ⇒ 此处为空。
    assert.deepEqual(view.revoked.map((n) => n.id), [id], `${name}：已作废纸条必须仍在 revoked 桶（被 archived 隐藏即为缺陷）`);
    assert.equal(view.counts.revoked, 1, `${name}：revoked 计数必须为 1（实得 ${JSON.stringify(view.counts)}）`);
    assert.equal(view.counts.archived, 1, `${name}：archived 计数只应含对照纸条（实得 ${JSON.stringify(view.counts)}）`);
    assert.deepEqual(view.archived_ids, [kept], `${name}：archived_ids 不得把已作废纸条算作已归档`);
    const projected = view.revoked[0]!;
    assert.equal(projected.lane, "revoked", `${name}：归入 revoked 泳道`);
    assert.equal(projected.step, "revoked", `${name}：step 必须反映终态`);
    assert.equal(projected.revocation?.reason, "g672_revoked", `${name}：作废审计字段不得丢失`);
    // 已作废纸条不得重新出现在三态里（两端都不得「先隐没后归回」）。
    for (const lane of ["todo", "doing", "done", "rejected"] as const) {
      assert.equal(view[lane].map((n) => n.id).includes(id), false, `${name}：已作废纸条不得出现在 ${lane}`);
    }
    // 对照纸条不受影响。
    assert.deepEqual(view.archived_ids, [kept], `${name}：对照纸条归档语义不变`);
    assert.equal(view.done.map((n) => n.id).includes(kept), false, `${name}：对照纸条已移出 done`);
  }
  assert.deepEqual(foldOnly.counts, authority.counts, "两条投影计数必须逐字段一致");
  closeBoardNotes(c.root);
});

test("g672 ② 同口径：cleaned / gc_reclaimed 终态同样不得被 archived 覆盖", () => {
  const c = setup("other-terminals");
  // 两张都**未 acked**：`foldEvents` 只在未 acked 时把 cleaned/gc_reclaimed 记进终态字段（既有口径），
  // 故这里构造的才是「真终态被 archived 覆盖」的那一类，断言才有判别力。
  const cleaned = note(c, "rejected→cleaned→archived");
  const gc = note(c, "rejected→gc_reclaimed→archived");
  push(c, cleaned, "rejected", { reason: "g672_rejected" });
  push(c, cleaned, "cleaned", { reason: "g672_cleaned" });
  push(c, cleaned, "archived", { reason: "g672_archived_after_cleaned", from: "done" });
  push(c, gc, "rejected", { reason: "g672_rejected" });
  push(c, gc, "gc_reclaimed", { reason: "dead_authority_invalidated", dir: "todo" });
  push(c, gc, "archived", { reason: "g672_archived_after_gc", from: "done" });
  assert.deepEqual(eventNames(c.root, cleaned), ["request.created", "request.rejected", "request.cleaned", "request.archived"],
    "前置：cleaned 后归档的事件必须真实落盘");
  assert.deepEqual(eventNames(c.root, gc), ["request.created", "request.rejected", "request.gc_reclaimed", "request.archived"],
    "前置：gc_reclaimed 后归档的事件必须真实落盘");

  const { authority, foldOnly } = bothPaths(c.root);
  for (const [name, view] of [["权威路径", authority], ["foldOnly", foldOnly]] as const) {
    assert.equal(view.counts.archived, 0, `${name}：真终态之后的 archived 不得计入已归档（实得 ${JSON.stringify(view.counts)}）`);
    assert.deepEqual(view.archived_ids, [], `${name}：archived_ids 必须为空`);
    assert.equal(view.counts.revoked, 0, `${name}：cleaned/gc 不是作废，不得混入 revoked（实得 ${JSON.stringify(view.counts)}）`);
    // 原件仍物理留在 todo/ ⇒ 既有口径把它们按「用户最需要看见」归回 todo（**不是**归档隐藏）。
    // 这里断言的是「没有被 archived 吞掉」：它们必须在三态里可见，且归因是 todo 而非 archived。
    assert.deepEqual(view.todo.map((n) => n.id).sort(), [cleaned, gc].sort(),
      `${name}：两张终态纸条必须仍在三态里可见（不得被归档隐藏，实得 ${JSON.stringify(view.counts)}）`);
    const stepOf = (id: string) => view.todo.find((n) => n.id === id)?.step;
    // `step` 的闭集里 cleaned 与 gc_reclaimed 共用 `gc_reclaimed`（既有定义，本目标不改）。
    assert.equal(stepOf(cleaned), "gc_reclaimed", `${name}：cleaned 纸条必须仍被认作终态（step=gc_reclaimed）`);
    assert.equal(stepOf(gc), "gc_reclaimed", `${name}：gc_reclaimed 纸条的 step 必须如实反映终态`);
  }
  closeBoardNotes(c.root);
});

test("g672 ③ 公开 API 行为不变：已作废纸条归档仍 already_revoked，合法 acked→archived 仍成功", () => {
  const c = setup("public-api");
  // 真实公开路径造「已作废」纸条：g-671 允许被判拒后作废（原件仍在 todo/，移动后进 revoked/）。
  const doomed = note(c, "rejected→revoked（公开 API）");
  push(c, doomed, "rejected", { reason: "invalidated_by_restart" });
  const out = revokeBoardNotes(c.root, [doomed], "human:web", "g672 公开 API 作废");
  assert.deepEqual(out.revoked, [doomed], `前置：公开 API 作废必须成功（实得 ${JSON.stringify(out)}）`);
  assert.deepEqual(eventNames(c.root, doomed), ["request.created", "request.rejected", "request.revoked"]);

  const bytesBefore = eventsText(c.root);
  const rejectedArchive = c.auth.archiveDoneRequest(doomed, "human:web", c.fp);
  assert.deepEqual(rejectedArchive, { archived: false, reason: "already_revoked" },
    "判据 4：已作废纸条的归档必须仍返回 already_revoked（公开 API 行为不变）");
  assert.equal(eventsText(c.root), bytesBefore, "被拒的归档调用不得追加任何事件");

  // 合法终态：acked → archived 仍成功（既有行为不被加严误伤）。
  const ok = note(c, "acked→archived（合法）");
  c.auth.claimRequest(ok, c.caller, c.fp);
  c.auth.ackRequest(ok, c.caller, { verdict: "accepted", note: "ok" }, c.fp);
  const archived = c.auth.archiveDoneRequest(ok, "human:web", c.fp);
  assert.equal(archived.archived, true, `判据 5：合法归档必须成功（实得 ${JSON.stringify(archived)}）`);
  assert.deepEqual(eventNames(c.root, ok), ["request.created", "request.claimed", "request.acked", "request.archived"]);
  assert.ok(files(c.root, "archive").length >= 0);

  const view = readBoardNotes(c.root, { fresh: true });
  assert.deepEqual(view.revoked.map((n) => n.id), [doomed], "作废纸条仍归 revoked 桶");
  assert.deepEqual(view.archived_ids, [ok], "合法归档纸条仍归 archived_ids");
  closeBoardNotes(c.root);
});

/**
 * ⑤ 专测 `#history` 的守卫（与 ① 的投影守卫分别判别）。
 *
 * ① 证明「看板不再隐藏已作废纸条」，但**只靠投影守卫也能绿** —— 若只测 ①，核心 `#history` 的
 * `terminal(h)` 守卫被删掉也照样全绿（实测过：仅投影守卫时 ①②③④ 全绿）。而 `#history` 是
 * `archiveDoneRequest` / `revokeRequest` 的唯一判定来源，它的缺口会以**用户可见的行为丢失**出现：
 *
 *   · `gc_reclaimed → archived` 后作废：缺守卫 ⇒ `last` 被改成 `archived` ⇒ 落不到任何分配分支，
 *     返回 `not_in_flight`，用户点作废**无声失败**；有守卫 ⇒ 仍按 gc 终态正常作废（`revoked: true`）。
 *   · `cleaned → archived` 后归档：缺守卫 ⇒ 原因码从 `already_reclaimed_or_cleaned` 漂成
 *     `already_archived`（把「已清理」错报成「已归档」）。
 */
test("g672 ⑤ 核心 #history 守卫独立判别：终态之后的 archived 不得改写 last（公开原因码 / 作废成功性）", () => {
  const c = setup("history-guard");

  // 情形 A：gc_reclaimed → archived 后仍可作废（缺守卫 ⇒ not_in_flight，作废无声失败）。
  const gcThenArchived = note(c, "gc_reclaimed→archived");
  push(c, gcThenArchived, "rejected", { reason: "invalidated_by_restart" });
  push(c, gcThenArchived, "gc_reclaimed", { reason: "dead_authority_invalidated", dir: "todo" });
  push(c, gcThenArchived, "archived", { reason: "g672_archived_after_gc", from: "done" });
  assert.deepEqual(eventNames(c.root, gcThenArchived),
    ["request.created", "request.rejected", "request.gc_reclaimed", "request.archived"],
    "前置：gc 后 archived 的事件必须真实落盘");
  const revoked = c.auth.revokeRequest(gcThenArchived, "human:web", c.fp);
  assert.equal(revoked.revoked, true,
    `#history 守卫：gc 终态之后的 archived 不得改写 last（缺守卫时此处为 not_in_flight，实得 ${JSON.stringify(revoked)}）`);
  assert.equal((revoked as { from?: string }).from, "todo", "按真实物理位置作废");
  assert.deepEqual(eventNames(c.root, gcThenArchived),
    ["request.created", "request.rejected", "request.gc_reclaimed", "request.archived", "request.revoked"]);

  // 情形 B：cleaned → archived 后归档，原因码必须如实是「已清理/已回收」，不得漂成「已归档」。
  const cleanedThenArchived = note(c, "cleaned→archived");
  push(c, cleanedThenArchived, "rejected", { reason: "g672_rejected" });
  push(c, cleanedThenArchived, "cleaned", { reason: "g672_cleaned" });
  push(c, cleanedThenArchived, "archived", { reason: "g672_archived_after_cleaned", from: "done" });
  const bytesBefore = eventsText(c.root);
  const out = c.auth.archiveDoneRequest(cleanedThenArchived, "human:web", c.fp);
  assert.deepEqual(out, { archived: false, reason: "already_reclaimed_or_cleaned" },
    `#history 守卫：cleaned 终态之后的 archived 不得让原因码漂成 already_archived（实得 ${JSON.stringify(out)}）`);
  assert.equal(eventsText(c.root), bytesBefore, "被拒的归档调用不得追加任何事件");

  // 情形 C：revoked → archived 后归档仍 already_revoked（缺守卫时会漂成 already_archived）。
  const revokedThenArchived = note(c, "revoked→archived");
  push(c, revokedThenArchived, "rejected", { reason: "g672_rejected" });
  push(c, revokedThenArchived, "revoked", { reason: "g672_revoked", from: "todo", revoked_by: "human:web" });
  push(c, revokedThenArchived, "archived", { reason: "g672_archived_after_revoked", from: "done" });
  const bytesBefore2 = eventsText(c.root);
  const out2 = c.auth.archiveDoneRequest(revokedThenArchived, "human:web", c.fp);
  assert.deepEqual(out2, { archived: false, reason: "already_revoked" },
    `#history 守卫：revoked 终态之后的 archived 不得让原因码漂成 already_archived（实得 ${JSON.stringify(out2)}）`);
  assert.equal(eventsText(c.root), bytesBefore2, "被拒的归档调用不得追加任何事件");
  closeBoardNotes(c.root);
});

test("g672 ④ 合法终态优先级不回归：acked/rejected 后的归档仍归 archived，revoked 覆盖 rejected 仍有效", () => {
  const c = setup("priority");
  const acked = note(c, "acked→archived");
  c.auth.claimRequest(acked, c.caller, c.fp);
  c.auth.ackRequest(acked, c.caller, { verdict: "accepted", note: "ok" }, c.fp);
  const archivedAcked = c.auth.archiveDoneRequest(acked, "human:web", c.fp);
  assert.equal(archivedAcked.archived, true, "前置：acked→archived 必须成功");

  // 纯事件形态：rejected 后 archived（公开路径到不了，但守卫不得因此改动既有判定）。
  const rejectedArchived = note(c, "rejected→archived");
  push(c, rejectedArchived, "rejected", { reason: "g672_rejected" });
  push(c, rejectedArchived, "archived", { reason: "g672_archived", from: "done" });

  // 正常顺序：rejected → revoked（g-671 合法）仍必须让 revoked 成为终态。
  const rejectedRevoked = note(c, "rejected→revoked（正序）");
  push(c, rejectedRevoked, "rejected", { reason: "invalidated_by_restart" });
  push(c, rejectedRevoked, "revoked", { reason: "g672_revoked", from: "todo", revoked_by: "human:web" });

  const { authority, foldOnly } = bothPaths(c.root);
  for (const [name, view] of [["权威路径", authority], ["foldOnly", foldOnly]] as const) {
    assert.deepEqual(view.archived_ids.sort(), [acked, rejectedArchived].sort(),
      `${name}：合法终态（acked / rejected）之后的归档仍须归 archived（实得 ${JSON.stringify(view.archived_ids)}）`);
    assert.deepEqual(view.revoked.map((n) => n.id), [rejectedRevoked],
      `${name}：revoked 覆盖 rejected 仍有效（实得 ${JSON.stringify(view.revoked.map((n) => n.id))}）`);
    assert.equal(view.counts.archived, 2, `${name}：archived 计数必须为 2（实得 ${JSON.stringify(view.counts)}）`);
    assert.equal(view.counts.revoked, 1, `${name}：revoked 计数必须为 1（实得 ${JSON.stringify(view.counts)}）`);
    assert.equal(view.counts.todo + view.counts.doing + view.counts.done + view.counts.rejected, 0,
      `${name}：三态与 rejected 桶都不得有残留（实得 ${JSON.stringify(view.counts)}）`);
  }
  assert.deepEqual(foldOnly.counts, authority.counts, "两条投影计数必须一致");
  closeBoardNotes(c.root);
});
