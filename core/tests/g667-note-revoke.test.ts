/**
 * g-667 追加（负责人 2026-12-15，范围 B）：**在途纸条作废**。
 *
 * 需求原文：
 *   > B，删除 doing 的条需要多重确认，让用户自己决定，这样可以处理卡死问题。
 *
 * 本套件用**真实文件、真实验签、真实事件流**回答六件事（对应验收项 1/3/4/5/6/7）：
 *
 *   ① `todo/` 可作废：离开 todo/、补写 `request.revoked`（含 actor/reason/from），
 *      `events.jsonl` 里 `created → revoked` 链完整，**零孤儿事件**；
 *   ② `doing/` 可作废：`created → claimed → revoked` 链完整，事件里带 `claimed_by_actor`
 *      （UI 的「该纸条已被 <actor> 领用」文案由此而来，不是前端自己编的）；
 *   ③ 作废**不是物理删除**：原件在 `requests/revoked/`，且 `events.jsonl` **逐字节只追加**
 *      （作废前的前缀在作废后必须仍是前缀）；
 *   ④ 既有自动回收保留：`doing_stale`(24h) / `dead_authority_*` **一行未改**，与手工作废**并存**
 *      （同一张 24h 前的 doing 纸条：不作废 ⇒ gc 回收；作废 ⇒ gc 找不到它）；
 *   ⑤ 审计底线：`done/`（含已归档）**不由此通道处理** ⇒ `not_in_flight` / `already_revoked`，
 *      已 delivered 目标的回执绝不能被作废删除；
 *   ⑥ 投影纵深对称：`foldOnly` 与权威路径**都必须**把作废纸条归入 `revoked` 桶，不得归回三态
 *      （g-667 上一轮在 `archived` 上漏过一次 `if (f.archived) continue;`，这是同一类缺陷）。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";

import { adoptChannelAuthority, closeBoardNotes, readBoardNotes, revokeBoardNotes } from "../board-notes.ts";
import { RequestAuthority, requestRootFingerprint } from "../requests.ts";
import { createGoal, init, writeSupervisorSession } from "../ops.ts";

const ROOT_TAG = "g667-revoke";

const createdRoots = new Set<string>();
const openedAuthorities = new Set<RequestAuthority>();
function trackAuthority(auth: RequestAuthority): RequestAuthority {
  openedAuthorities.add(auth);
  return auth;
}

test.after(() => {
  for (const auth of openedAuthorities) {
    try { auth.close(); } catch { /* 已关闭 ⇒ 忽略 */ }
  }
  openedAuthorities.clear();
  if (createdRoots.size) {
    try { rmSync(join(process.cwd(), "tmp", ROOT_TAG), { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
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

type Ctx = { root: string; auth: RequestAuthority; fp: string; goal: string;
  caller: { session_id: string; actor: string; verified: true; auth_basis: "dsh-session-bound" };
  src: { harness: string; session_id: string; actor: string; verified: false; auth_basis: "web-session-cookie" } };

/** 建根 + 一个**已登记给投影**的长生命周期权威（通道所有者的真实形态，投影自己绝不建权威）。 */
function setup(name: string): Ctx {
  const root = makeRoot(name);
  const auth = trackAuthority(new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  adoptChannelAuthority(root, auth);
  const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true as const, auth_basis: "dsh-session-bound" as const };
  return {
    root, auth, fp: auth.rootFingerprint,
    goal: createGoal(root, { title: `作废目标 ${name}`, version: "v1", actor: ROOT_TAG }), caller,
    src: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" },
  };
}

const makeNote = (c: Ctx, reason: string) => c.auth.createRequest({ source: c.src, target: { goal: c.goal, action: "note", payload: {} }, reason }, c.fp);
const files = (root: string, lane: string) => {
  const dir = join(root, "requests", lane);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
};
const eventsOf = (root: string, id: string) => readFileSync(join(root, "events.jsonl"), "utf8")
  .split("\n").filter(Boolean)
  .map((line) => { try { return JSON.parse(line); } catch { return null; } })
  .filter((e) => e && e.details?.request_id === id);

test("g667-revoke ① todo/ 作废：离开 todo/ 且原件进 revoked/，created→revoked 链完整、无孤儿", () => {
  const c = setup("todo");
  const note = makeNote(c, "写错的纸条，撤回");
  assert.deepEqual(files(c.root, "todo"), [`${note.id}.md`], "前置：纸条在 todo/");

  const out = revokeBoardNotes(c.root, [note.id], "human:web", "写错了");
  assert.deepEqual(out, { revoked: [note.id], skipped: [], unavailable: null }, `作废必须成功（实得 ${JSON.stringify(out)}）`);

  assert.deepEqual(files(c.root, "todo"), [], "作废后必须离开 todo/");
  assert.deepEqual(files(c.root, "revoked"), [`${note.id}.md`], "原件必须在 requests/revoked/（不是 rm）");

  const chain = eventsOf(c.root, note.id).map((e: any) => e.event);
  assert.deepEqual(chain, ["request.created", "request.revoked"], `事件链必须完整：created → revoked（实得 ${chain.join(",")}）`);
  const revoked: any = eventsOf(c.root, note.id).find((e: any) => e.event === "request.revoked");
  assert.equal(revoked.details.from, "todo", "事件必须记 from=todo");
  assert.equal(revoked.details.revoked_by, "human:web", "事件必须记谁作废的");
  assert.equal(revoked.details.reason, "写错了", "事件必须记理由");
  assert.equal(revoked.details.revoked_to, `requests/revoked/${note.id}.md`, "事件必须记落点（可追溯）");
  assert.equal(revoked.actor, "human:web", "事件 actor 必须是作废者本身");
  closeBoardNotes(c.root);
});

test("g667-revoke ② doing/ 作废：created→claimed→revoked 链完整，事件带领用人（UI 文案的真源）", () => {
  const c = setup("doing");
  const note = makeNote(c, "已被领用但卡死");
  assert.equal(c.auth.claimRequest(note.id, c.caller, c.fp).claimed, true, "前置：必须能被领用");
  assert.deepEqual(files(c.root, "doing"), [`${note.id}.md`], "前置：纸条在 doing/");

  const out = revokeBoardNotes(c.root, [note.id], "human:web", "卡死，强行中断");
  assert.deepEqual(out.revoked, [note.id], `doing/ 作废必须成功（实得 ${JSON.stringify(out)}）`);
  assert.deepEqual(files(c.root, "doing"), [], "作废后必须离开 doing/");
  assert.ok(files(c.root, "revoked").includes(`${note.id}.md`), "原件必须在 revoked/");

  const chain = eventsOf(c.root, note.id).map((e: any) => e.event);
  assert.deepEqual(chain, ["request.created", "request.claimed", "request.revoked"], `链必须 created→claimed→revoked（实得 ${chain.join(",")}）`);
  const revoked: any = eventsOf(c.root, note.id).find((e: any) => e.event === "request.revoked");
  assert.equal(revoked.details.from, "doing");
  // 「该纸条已被 <actor> 领用」这句话必须能由事件流**推导**出来，而不是前端猜。
  assert.equal(revoked.details.claimed_by_actor, c.caller.actor, "作废事件必须带领用人 actor");
  assert.equal(revoked.details.claimed_by_session, c.caller.session_id, "作废事件必须带领用会话");
  closeBoardNotes(c.root);
});

test("g667-revoke ③ 不是物理删除：events.jsonl 逐字节只追加（旧前缀仍是前缀），文件内容不变", () => {
  const c = setup("append-only");
  const a = makeNote(c, "第一批");
  const b = makeNote(c, "第二批");
  c.auth.claimRequest(b.id, c.caller, c.fp);
  const before = readFileSync(join(c.root, "events.jsonl"), "utf8");
  const bytesBefore = readFileSync(join(c.root, "requests", "todo", `${a.id}.md`), "utf8");

  revokeBoardNotes(c.root, [a.id, b.id], "human:web", "只追加验证");

  const after = readFileSync(join(c.root, "events.jsonl"), "utf8");
  assert.ok(after.startsWith(before), "作废必须**只追加**：作废前的整段内容必须仍是作废后的前缀（不得改写历史行）");
  assert.ok(after.length > before.length, "作废必须真的追加了事件");
  // 原件逐字节不变（作废只移动，不改写）。
  assert.equal(readFileSync(join(c.root, "requests", "revoked", `${a.id}.md`), "utf8"), bytesBefore, "作废不得改写原件内容");
  // 没有任何孤儿事件：每条 request.revoked 都有同 id 的 request.created。
  const all = after.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const created = new Set(all.filter((e: any) => e.event === "request.created").map((e: any) => e.details.request_id));
  const orphans = all.filter((e: any) => e.event === "request.revoked" && !created.has(e.details.request_id));
  assert.deepEqual(orphans, [], `不得产生孤儿 revoked 事件（实得 ${JSON.stringify(orphans)}）`);
  closeBoardNotes(c.root);
});

test("g667-revoke ④ 既有过期机制保留且与手工作废并存：doing_stale / dead_authority_* 一行未改", () => {
  const c = setup("coexist");
  const now = Date.now();
  const stale = makeNote(c, "24h 前的 doing：交给自动回收");
  c.auth.claimRequest(stale.id, c.caller, c.fp);
  // 把 claimed 事件与文件时间都推回 25h 前（与 g667-note-archive ⑤ 同一手法：改事件时间，不改产品代码）。
  const file = join(c.root, "events.jsonl");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => {
    const e = JSON.parse(l);
    if (e.details?.request_id === stale.id && e.event === "request.claimed") e.ts = new Date(now - 25 * 3600_000).toISOString();
    return JSON.stringify(e);
  });
  writeFileSync(file, lines.join("\n") + "\n", "utf8");

  const manual = makeNote(c, "24h 前的 doing：人工作废");
  c.auth.claimRequest(manual.id, c.caller, c.fp);
  const lines2 = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => {
    const e = JSON.parse(l);
    if (e.details?.request_id === manual.id && e.event === "request.claimed") e.ts = new Date(now - 25 * 3600_000).toISOString();
    return JSON.stringify(e);
  });
  writeFileSync(file, lines2.join("\n") + "\n", "utf8");

  // 手工作废其中一张 —— 这是**新增通道**，自动回收对另一张仍然生效。
  assert.deepEqual(revokeBoardNotes(c.root, [manual.id], "human:web", "人工处理卡死").revoked, [manual.id]);

  const gc = c.auth.gcRequests();
  assert.ok(gc.reclaimed >= 1, `doing_stale 必须仍然生效（实得 reclaimed=${gc.reclaimed}）`);
  const all = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const staleGc = all.find((e: any) => e.event === "request.gc_reclaimed" && e.details?.request_id === stale.id);
  assert.ok(staleGc, "另一张 25h 前的 doing 必须被自动回收（doing_stale 未被手工作废替代）");
  assert.equal(staleGc.details.reason, "doing_stale", `自动回收原因必须仍是 doing_stale（实得 ${staleGc.details.reason}）`);
  assert.equal(staleGc.details.dir, "doing");
  // 手工作废那张：终态是 revoked，gc **不得**再判它（并存而不冲突）。
  const manualGc = all.find((e: any) => e.event === "request.gc_reclaimed" && e.details?.request_id === manual.id);
  assert.equal(manualGc, undefined, "已作废的纸条不得再被 gc 回收（终态幂等）");
  assert.ok(files(c.root, "revoked").includes(`${manual.id}.md`), "作废原件仍在 revoked/（gc 不碰它）");
  closeBoardNotes(c.root);
});

test("g667-revoke ⑤ 审计底线：done/ 与已归档一律不由此通道处理（delivered 回执不可被作废删除）", () => {
  const c = setup("done-guard");
  const note = makeNote(c, "已完成、将归档");
  c.auth.claimRequest(note.id, c.caller, c.fp);
  c.auth.ackRequest(note.id, c.caller, { verdict: "accepted", note: "完成" }, c.fp);
  assert.deepEqual(files(c.root, "done"), [`${note.id}.md`], "前置：已完成纸条在 done/");

  const onDone = revokeBoardNotes(c.root, [note.id], "human:web", "试图作废已完成");
  assert.deepEqual(onDone.revoked, [], "已完成的纸条绝不能被作废");
  assert.equal(onDone.skipped[0]?.reason, "not_in_flight", `必须给出稳定原因码（实得 ${JSON.stringify(onDone.skipped)}）`);
  assert.ok(files(c.root, "done").includes(`${note.id}.md`), "被拒后 done/ 原件必须原样保留");

  // 归档之后仍不可作废（这是「作废不得删除已 delivered 目标的相关记录」的审计底线）。
  const archived = c.auth.archiveDoneRequest(note.id, "human:web", c.fp, "manual_archive");
  assert.equal(archived.archived, true, `前置：归档必须成功（实得 ${JSON.stringify(archived)}）`);
  const afterArchive = revokeBoardNotes(c.root, [note.id], "human:web", "试图作废已归档");
  assert.deepEqual(afterArchive.revoked, [], "已归档的纸条绝不能被作废");
  assert.ok(["not_in_flight", "already_reclaimed_or_cleaned"].includes(afterArchive.skipped[0]?.reason),
    `必须给出稳定原因码（实得 ${JSON.stringify(afterArchive.skipped)}）`);

  // 反向也不成立：已作废的纸条无法再走归档通道（作废已是终态，审计链已完整）。
  const inflight = makeNote(c, "将被作废");
  assert.deepEqual(revokeBoardNotes(c.root, [inflight.id], "human:web", "作废").revoked, [inflight.id]);
  const arch = c.auth.archiveDoneRequest(inflight.id, "human:web", c.fp, "manual_archive");
  assert.deepEqual(arch, { archived: false, reason: "already_revoked" }, `作废后不得再被归档接管（实得 ${JSON.stringify(arch)}）`);

  // 幂等：重复作废同一条 ⇒ already_revoked，且不追加第二条事件。
  const again = revokeBoardNotes(c.root, [inflight.id], "human:web", "再来一次");
  assert.deepEqual(again.revoked, []);
  assert.equal(again.skipped[0]?.reason, "already_revoked");
  const revokeEvents = eventsOf(c.root, inflight.id).filter((e: any) => e.event === "request.revoked");
  assert.equal(revokeEvents.length, 1, `重复作废不得追加第二条 request.revoked（实得 ${revokeEvents.length}）`);

  // 负向对照（变异 M3）：作废**必须是终态** —— 走**残留文件**这条真实可达路径证明：
  // 若「作废之后仍有文件留在 todo/doing」（崩溃在 rename 与 cleanup 之间的窗口），
  // `recoverRequests` 最多按终态清掉残留（removed=1），**绝不**再为它补 rejected/gc 事件。
  {
    const residueId = makeNote(c, "作废后残留文件").id;
    assert.deepEqual(revokeBoardNotes(c.root, [residueId], "human:web", "残留验证").revoked, [residueId]);
    const copy = readFileSync(join(c.root, "requests", "revoked", `${residueId}.md`), "utf8");
    writeFileSync(join(c.root, "requests", "todo", `${residueId}.md`), copy, "utf8");
    const r2 = c.auth.recoverRequests();
    assert.equal(r2.removed, 1, `残留的已作废文件必须被按终态清理（实得 ${JSON.stringify(r2)}）`);
    assert.ok(!files(c.root, "todo").includes(`${residueId}.md`), "残留文件必须被清走");
    assert.ok(files(c.root, "revoked").includes(`${residueId}.md`), "原件仍必须留在 revoked/（审计可查，不得连带删除）");
    const chain2 = eventsOf(c.root, residueId).map((e: any) => e.event);
    assert.deepEqual(chain2, ["request.created", "request.revoked"], `作废后 recover 不得再追加事件（实得 ${chain2.join(",")}）`);
  }
  // 负向对照（变异 M3 抓到的缺口）：作废**必须是终态** —— 否则「跨实例重启后的收尾/recover」
  // 会把已作废的纸条当在途再处理（recoverRequests 对 `revoked` 未登记时会调用 `#verify` 并可能
  // 再补一条 rejected/gc，让审计链出现两条互相矛盾的终态）。
  // 这里直接断言核心的终态投影：`recoverRequests` 对已作废纸条**零动作**。
  const recovered = c.auth.recoverRequests();
  assert.equal(recovered.removed, 0, `已作废纸条不得被 recover 判定为可清理的在途纸条（实得 ${JSON.stringify(recovered)}）`);
  assert.equal(recovered.missing, 0, `已作废纸条不得被 recover 判成 missing（实得 ${JSON.stringify(recovered)}）`);
  const afterRecover = eventsOf(c.root, inflight.id).map((e: any) => e.event);
  assert.deepEqual(afterRecover, ["request.created", "request.revoked"],
    `作废后 recover 不得再追加任何事件（终态不可被再次判定，实得 ${afterRecover.join(",")}）`);
  assert.ok(files(c.root, "revoked").includes(`${inflight.id}.md`), "recover 不得删掉已作废的原件（审计可查）");
  // 「作废必须是终态」的可观测面：recover 的诊断里它**既不是** removed 也**不是** missing
  // —— 前者意味着原件被清掉，后者意味着它被当成了「created 之后什么都没发生」的在途纸条。
  assert.ok(recovered.removed + recovered.missing === 0,
    `作废纸条不得被 recover 归入 removed/missing（实得 removed=${recovered.removed} missing=${recovered.missing}）`);
  closeBoardNotes(c.root);
});

test("g667-revoke ⑥ 投影纵深对称：foldOnly 与权威路径都归入 revoked 桶，不得归回 todo/doing", () => {
  const c = setup("projection");
  const fromTodo = makeNote(c, "从 todo 作废");
  const fromDoing = makeNote(c, "从 doing 作废");
  c.auth.claimRequest(fromDoing.id, c.caller, c.fp);
  const keep = makeNote(c, "仍留在 todo");
  const accepted = makeNote(c, "仍留在 doing");
  c.auth.claimRequest(accepted.id, c.caller, c.fp);

  assert.deepEqual(revokeBoardNotes(c.root, [fromTodo.id, fromDoing.id], "human:web", "投影验证").revoked.sort(), [fromDoing.id, fromTodo.id].sort());

  // 权威路径（已登记权威 ⇒ diagnostics 非空，自证走的不是 foldOnly）。
  const view = readBoardNotes(c.root, { fresh: true });
  assert.equal(view.unavailable, null);
  assert.ok(Object.keys(view.diagnostics).length > 0, "权威路径的 diagnostics 必须非空（自证并非 foldOnly）");
  const ids = (list: any[]) => list.map((n) => n.id).sort();
  assert.deepEqual(ids(view.todo), [keep.id], `已作废的纸条不得留在 todo（实得 ${JSON.stringify(ids(view.todo))}）`);
  assert.deepEqual(ids(view.doing), [accepted.id], `已作废的纸条不得留在 doing（实得 ${JSON.stringify(ids(view.doing))}）`);
  assert.deepEqual(ids(view.revoked), [fromDoing.id, fromTodo.id].sort(), "两条作废纸条必须出现在 revoked 桶");
  assert.equal(view.counts.revoked, 2, "作废计数必须如实");
  // 作废的 by/reason/from 是给 UI 的（不得只有步进徽标）。
  const revokedTodo = view.revoked.find((n) => n.id === fromTodo.id)!;
  assert.equal(revokedTodo.step, "revoked");
  // 回归（真实浏览器实测到的缺陷）：`note.lane` 必须是 `"revoked"`，**不能**报原泳道。
  // 客户端按 `note.lane` 决定是否给作废入口；若已作废卡片仍报 `doing`，UI 就会在作废件上继续给按钮。
  assert.equal(revokedTodo.lane, "revoked", `已作废纸条的 lane 必须是 revoked（实得 ${revokedTodo.lane}）`);
  assert.equal(view.revoked.find((n) => n.id === fromDoing.id)?.lane, "revoked", "原 doing 的作废纸条 lane 也必须是 revoked");
  assert.equal(revokedTodo.revocation?.from, "todo");
  assert.equal(revokedTodo.revocation?.by, "human:web");
  assert.equal(revokedTodo.revocation?.reason, "投影验证");
  assert.equal(view.revoked.find((n) => n.id === fromDoing.id)?.revocation?.from, "doing", "必须保留原泳道（todo/doing）");

  // 反证：把作废纸条放回 todo/ ⇒ 仍不得归回 todo 桶（终态优先于磁盘目录，与 archived 同一判据）。
  const copy = readFileSync(join(c.root, "requests", "revoked", `${fromTodo.id}.md`), "utf8");
  writeFileSync(join(c.root, "requests", "todo", `${fromTodo.id}.md`), copy, "utf8");
  const residue = readBoardNotes(c.root, { fresh: true });
  assert.ok(!residue.todo.some((n) => n.id === fromTodo.id), "残留文件不得把已作废纸条归回 todo");
  assert.ok(residue.revoked.some((n) => n.id === fromTodo.id), "残留文件下仍须归入 revoked");
  rmSync(join(c.root, "requests", "todo", `${fromTodo.id}.md`), { force: true });

  // foldOnly（取消登记权威 ⇒ 纯只读折叠）：必须与权威路径**同判据**。
  closeBoardNotes(c.root);
  const folded = readBoardNotes(c.root, { fresh: true });
  assert.deepEqual(folded.diagnostics, {}, "foldOnly 的 diagnostics 必须为空（自证确实走的是折叠路径）");
  assert.deepEqual(ids(folded.todo), [keep.id], `foldOnly：已作废不得回到 todo（实得 ${JSON.stringify(ids(folded.todo))}）`);
  assert.deepEqual(ids(folded.doing), [accepted.id], `foldOnly：已作废不得回到 doing（实得 ${JSON.stringify(ids(folded.doing))}）`);
  assert.deepEqual(ids(folded.revoked), [fromDoing.id, fromTodo.id].sort(), "foldOnly：必须归入 revoked 桶");
  assert.ok(folded.revoked.every((n) => n.lane === "revoked"), "foldOnly：已作废纸条的 lane 必须一律为 revoked");
  assert.equal(folded.counts.revoked, view.counts.revoked, "两条投影路径的作废计数必须一致");
});

test("g667-revoke ⑦ 验签门禁：篡改过的 todo 纸条不得被作废通道「绕过验签」直接丢弃", () => {
  const c = setup("tamper");
  const note = makeNote(c, "将被篡改");
  const file = join(c.root, "requests", "todo", `${note.id}.md`);
  writeFileSync(file, readFileSync(file, "utf8").replace("将被篡改", "内容已被改写"), "utf8");

  const out = revokeBoardNotes(c.root, [note.id], "human:web", "篡改件");
  assert.deepEqual(out.revoked, [], "验签失败的纸条不得被作废（否则作废成了绕过验签的后门）");
  assert.equal(out.skipped[0]?.reason, "hash_mismatch", `必须给出 hash_mismatch（实得 ${JSON.stringify(out.skipped)}）`);
  assert.ok(files(c.root, "todo").includes(`${note.id}.md`), "被拒后原件必须仍在 todo/");
  assert.ok(!eventsOf(c.root, note.id).some((e: any) => e.event === "request.revoked"), "被拒不写 request.revoked");
  closeBoardNotes(c.root);
});

test("g667-revoke ⑧ 指纹与通道门禁：错指纹 / 未登记权威一律拒绝且零副作用", () => {
  const c = setup("fingerprint");
  const note = makeNote(c, "指纹门禁");
  const before = readFileSync(join(c.root, "events.jsonl"), "utf8");

  assert.throws(() => c.auth.revokeRequest(note.id, "human:web", "deadbeefdeadbeef", "错指纹"), /root_fingerprint_mismatch/,
    "错指纹必须拒绝");
  assert.equal(readFileSync(join(c.root, "events.jsonl"), "utf8"), before, "错指纹零副作用（不得写事件）");
  assert.ok(files(c.root, "todo").includes(`${note.id}.md`), "错指纹不得移走文件");

  // 未登记权威 ⇒ 作废不可用（投影绝不自己造权威，写通道必须有通道所有者登记的权威）。
  closeBoardNotes(c.root);
  const out = revokeBoardNotes(c.root, [note.id], "human:web", "无权威");
  assert.deepEqual(out, { revoked: [], skipped: [], unavailable: "request_authority_unavailable" }, `无权威必须 fail-closed（实得 ${JSON.stringify(out)}）`);
  assert.ok(files(c.root, "todo").includes(`${note.id}.md`), "无权威不得移走文件");
  assert.equal(requestRootFingerprint(c.root).length, 16, "指纹算法不变（16 位 hex）");
});

// ─────────────────────────────────────────────────────────────────────────────
// 判据 2/8：多重确认 —— **行为级**验证，不是「代码里有这个字符串」
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 从客户端真源里取出 `NoteRevokeControl` 与其依赖（步数表 + 泳道判定），放进一个**最小 React 替身**
 * 里执行，然后用「点几次才发请求」来判定确认步数。
 *
 * 为什么必须行为级：静态断言（源码里写着 `doing: 2`）证明不了「第一次点击不生效」——
 * 真正的判据是**副作用发生次数**。这里的 React 替身只支持函数组件 + `useState`（本组件只用到它），
 * 足以逐次点击并观察 `onSubmit`（= 真正 POST /revoke 的唯一出口）被调用了几次。
 * 构建产物 `dist/lib/client.js` 的 UI 级证据由 `scripts/g667-revoke-ui-check.mjs`（真实浏览器）另出。
 */
/**
 * 取 `i18n.js` 的 zh 字典（与 `g667-note-intents.test.ts` 同一口径：截取对象字面量后求值）。
 * 本文件只读 `zh`（默认语言 / 降级语言），用作文案插值的真源 —— 不在测试里另抄一份中文。
 */
function loadClientDictionaries() {
  const src = readFileSync(join(process.cwd(), "dsh-graph-host", "lib", "client", "i18n.js"), "utf8");
  const zhStart = src.indexOf("const zh = {");
  const enStart = src.indexOf("const en = {");
  assert.ok(zhStart > 0 && enStart > zhStart, "i18n.js 必须含 zh/en 两个字面量字典");
  const pick = (from: number, until: number) => {
    const literalStart = src.indexOf("{", from);
    const literalEnd = src.lastIndexOf("\n    };", until);
    assert.ok(literalEnd > literalStart && literalEnd < until, "字典必须以 4 空格缩进的 `};` 结束");
    return vm.runInNewContext(`(${src.slice(literalStart, literalEnd + "\n    }".length)})`);
  };
  return { zh: pick(zhStart, enStart), en: pick(enStart, src.indexOf("// --- locale 集成辅助函数 ---")) };
}

function loadRevokeControl() {
  const src = readFileSync(join(process.cwd(), "dsh-graph-host", "lib", "client", "notes-panel.js"), "utf8");
  const grab = (signature: string) => {
    const start = src.indexOf(signature);
    assert.ok(start > 0, `notes-panel.js 必须含 ${signature.trim()}`);
    // 由签名处向下按大括号配平截取整个函数体（字符串里的花括号不影响：本文件这些函数里没有裸 `}`）。
    let depth = 0, i = src.indexOf("{", start), started = false;
    for (; i < src.length; i++) {
      if (src[i] === "{") { depth++; started = true; }
      else if (src[i] === "}") { depth--; if (started && depth === 0) break; }
    }
    return src.slice(start, i + 1);
  };
  const code = [
    `let dgT = (k, p) => (p ? k + "|" + JSON.stringify(p) : k);`,
    grab("const NOTE_REVOKE_STEPS = {"),
    grab("function noteRevokeStepsFor(lane)"),
    grab("function NoteRevokeControl(props)"),
    "this.__control = NoteRevokeControl; this.__stepsFor = noteRevokeStepsFor; this.__setT = (f) => { dgT = f; };",
  ].join("\n");
  // React 替身：组件函数化 + useState（每实例一份）。h() 产出可遍历的虚拟节点。
  const hooks: any[] = [];
  let cursor = 0;
  const React = {
    useState(init: any) {
      const idx = cursor++;
      if (!(idx in hooks)) hooks[idx] = init;
      return [hooks[idx], (v: any) => { hooks[idx] = typeof v === "function" ? v(hooks[idx]) : v; }];
    },
  };
  const S = { btn: {} };
  const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children: [children].flat(Infinity).filter((c: any) => c !== null && c !== undefined && c !== false) });
  // dgT 替身用**真字典插值**：否则「文案里写着强行中断」这件事在这里无从断言。
  const dict = loadClientDictionaries();
  const applyParams = (tpl: string, params: any) => String(tpl).replace(/\{(\w+)\}/g, (_m, k) => (params?.[k] ?? `{${k}}`));
  const sandbox: any = { React, S, h, console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  // `__setT` 由沙箱内代码定义（它要改写沙箱里的 `dgT` 绑定）⇒ 必须在 runInContext **之后**调用。
  sandbox.__setT((k: string, p: any) => (dict.zh[k] !== undefined ? applyParams(dict.zh[k], p) : k + (p ? "|" + JSON.stringify(p) : "")));
  const mount = () => {
    // 每次渲染都是一次「点击前状态」快照：替身 React 没有重渲染循环，测试自己驱动。
    hooks.length = 0; cursor = 0;
    return (props: any) => { cursor = 0; return sandbox.__control(props); };
  };
  const find = (node: any, pred: (n: any) => boolean): any => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const c of node.children ?? []) { const hit = find(c, pred); if (hit) return hit; }
    return null;
  };
  const texts = (node: any): string => (!node ? "" : node.type === undefined || node.type === null ? String(node) : `${(node.children ?? []).map(texts).join(" ")}`);
  return { mount, find, texts, stepsFor: sandbox.__stepsFor as (lane: string) => number, setT: sandbox.__setT };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("g667-revoke ⑨ 多重确认（行为级）：doing/ 首次点击只推进确认、**不发请求**；完成全部步骤后才作废", async () => {
  const { mount, find, texts, stepsFor } = loadRevokeControl();
  // 步数表：todo 单次确认，doing 至少二次（负责人裁定）。
  assert.equal(stepsFor("todo"), 1, "todo/ 必须是单次确认");
  assert.ok(stepsFor("doing") >= 2, `doing/ 必须至少二次确认（实得 ${stepsFor("doing")}）`);
  assert.equal(stepsFor("done"), 0, "done/ 不提供作废入口（归档通道负责）");
  assert.equal(stepsFor("revoked"), 0, "已作废桶不再提供入口");

  const note = {
    id: "202601010000.0123456789abcdef", lane: "doing", step: "claimed",
    claimed_by: { actor: "agent:session-s7", session_id: "session-s7", verified: true, at: "2026-01-01T00:00:00.000Z" },
  };
  const calls: any[] = [];
  const render = mount();
  const tree = render({ note, stepCount: stepsFor("doing"), onSubmit: async (n: any) => { calls.push(n.id); } });

  // ① 初始只渲染「作废」起始按钮，没有确认按钮。
  const startBtn = find(tree, (n) => n.props?.["data-note-revoke-start"] !== undefined);
  assert.ok(startBtn, "初始必须渲染「作废」按钮");
  assert.equal(find(tree, (n) => n.props?.["data-note-revoke-confirm"] !== undefined), null, "初始不得出现确认按钮");
  assert.equal(calls.length, 0, "渲染本身绝不作废");

  // ② 第一次点击：只推进确认步（0 → 1），**不**调用 onSubmit。
  await startBtn.props.onClick();
  await flush();
  assert.equal(calls.length, 0, "❌ 首次点击不得生效：doing/ 的第一次点击只推进确认步骤（必须发出 0 次请求）");

  // ③ 重渲染后：确认按钮出现，风险文案必须点名**谁**领用的，并说明「强行中断」。
  const tree2 = render({ note, stepCount: stepsFor("doing"), onSubmit: async (n: any) => { calls.push(n.id); } });
  const confirmBtn = find(tree2, (n) => n.props?.["data-note-revoke-confirm"] !== undefined);
  assert.ok(confirmBtn, "推进后必须出现确认按钮");
  const shown = texts(tree2);
  assert.match(shown, /agent:session-s7/, "风险文案必须点名领用人（该纸条已被 <actor> 领用）");
  assert.match(shown, /session-s7/, "风险文案必须带领用会话（与事件流 claimed_by_session 对应）");
  assert.match(shown, /强行中断/, "doing/ 的风险文案必须明确说明「作废将强行中断」");
  assert.match(shown, /领用/, "风险文案必须说明「已被 <actor> 领用」这一事实");
  assert.match(shown, /第 1 步，共 2 步/, "必须如实显示确认进度（第 1 步，共 2 步）");
  assert.equal(calls.length, 0, "显示确认态本身也不得作废");

  // ④ 走完最后一步：这时才真正调用 onSubmit（= POST /revoke），且只调用一次。
  await confirmBtn.props.onClick();
  await flush();
  assert.equal(calls.length, 1, `完成全部确认后必须恰好作废一次（实得 ${calls.length}）`);
  assert.equal(calls[0], note.id, "作废目标必须是这张纸条");
});

test("g667-revoke ⑩ 多重确认（行为级）：todo/ 单次确认即作废；取消后不残留待确认态", async () => {
  const { mount, find, stepsFor } = loadRevokeControl();
  const calls: string[] = [];
  const todoNote = { id: "202601010001.0123456789abcdef", lane: "todo", claimed_by: null };
  const render = mount();
  const tree = render({ note: todoNote, stepCount: stepsFor("todo"), onSubmit: async (n: any) => { calls.push(n.id); } });
  const btn = find(tree, (n) => n.props?.["data-note-revoke-start"] !== undefined);
  assert.ok(btn, "todo/ 必须渲染「作废」按钮");
  await btn.props.onClick();
  await flush();
  assert.deepEqual(calls, [todoNote.id], "todo/ 单次确认即可作废（负责人裁定：写错/发不出去的纸条撤回风险低）");

  // 取消路径：doing/ 推进到确认态后点「取消」⇒ 不发请求，且确认态归零。
  const doingNote = { id: "202601010002.0123456789abcdef", lane: "doing", claimed_by: { actor: "agent:x", session_id: "sx", verified: true, at: "" } };
  const calls2: string[] = [];
  const r2 = mount();
  const t1 = r2({ note: doingNote, stepCount: stepsFor("doing"), onSubmit: async (n: any) => { calls2.push(n.id); } });
  await find(t1, (n) => n.props?.["data-note-revoke-start"] !== undefined).props.onClick();
  await flush();
  const t2 = r2({ note: doingNote, stepCount: stepsFor("doing"), onSubmit: async (n: any) => { calls2.push(n.id); } });
  const cancel = find(t2, (n) => n.props?.["data-note-revoke-cancel"] !== undefined);
  assert.ok(cancel, "确认态必须提供「取消」");
  await cancel.props.onClick();
  await flush();
  assert.deepEqual(calls2, [], "取消后绝不发请求");
  const t3 = r2({ note: doingNote, stepCount: stepsFor("doing"), onSubmit: async (n: any) => { calls2.push(n.id); } });
  assert.ok(find(t3, (n) => n.props?.["data-note-revoke-start"] !== undefined), "取消后必须回到初始「作废」按钮（确认态归零）");
  assert.equal(find(t3, (n) => n.props?.["data-note-revoke-confirm"] !== undefined), null, "取消后不得残留确认按钮");
});
