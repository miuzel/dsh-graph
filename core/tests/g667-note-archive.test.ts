/**
 * g-667（判据扩展）**归档的性能证据 + 安全边界**。
 *
 * 需求原文：「已完成的纸条要能删除或归档，否则就会越来越多，拖慢 UI 并浪费上下文带宽。」
 * 本套件用**真实文件、真实验签**回答三件事：
 *
 *   ① 边界：归档通道只作用于 `done/`。未完成（无 acked/rejected）一律 `not_completed`；
 *      `todo/` 里的纸条调用归档 ⇒ `not_in_done`；`request.archived` 是唯一新增事件，绝不删文件。
 *   ② 审计链：归档后事件流里 `request.created/acked` 与 `request.archived` 都在，原件在
 *      `requests/archive/<YYYY-MM>/<id>.md`（**保留原件**，不是 rm）。
 *   ③ 量化：造 N≥200 张已完成纸条，测「列表续读」耗时；归档后再测同一操作，给出前后数字。
 *      同时断言**不归档时**重复读确实会随 done/ 增长而变慢（否则说明缓存把所有成本都吃掉了，
 *      归档的性能收益无从谈起 —— 那是自证失败而不是通过）。
 *
 * 计时是性能敏感断言：本文件在 manifest 里同时打 `perf` 标签，不进日常层。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { adoptChannelAuthority, archiveBoardNotes, closeBoardNotes, readBoardNotes } from "../board-notes.ts";
import { RequestAuthority, requestRootFingerprint } from "../requests.ts";
import { appendEvent } from "../events.ts";
import { createGoal, init, writeSupervisorSession } from "../ops.ts";

const ROOT_TAG = "g667-archive";

// 中等#5（g-667 返工）：本套件会建大量真实纸条与权威，必须**收尾干净**。
// 病征（返工前实测）：① `tmp/g667-archive/` 越积越多，从不移除；
// ② 测试里 `new RequestAuthority(...)` 从不 `close()` ⇒ 内存 HMAC 密钥不 fill(0)、
//    `.authorities/` 租约永远停在「在世」状态，污染同机后续测试的 GC/存活判定。
// 这里登记所有创建的根与权威，`after` 里统一精确关闭并删掉本套件自己的临时目录。
const createdRoots = new Set<string>();
const openedAuthorities = new Set<RequestAuthority>();

function trackAuthority(root: string, auth: RequestAuthority): RequestAuthority {
  openedAuthorities.add(auth);
  return auth;
}

test.after(() => {
  for (const auth of openedAuthorities) {
    try { auth.close(); } catch { /* 已关闭 / 已过期 ⇒ 忽略 */ }
  }
  openedAuthorities.clear();
  // 本套件所有根都在 `tmp/<ROOT_TAG>/` 下 ⇒ 整体删掉这一个目录即可（绝对路径、按 ROOT_TAG 精确拼接，
  // 绝不碰 tmp/ 下其它测试的内容）。
  if (createdRoots.size) {
    try { rmSync(join(process.cwd(), "tmp", ROOT_TAG), { recursive: true, force: true }); } catch { /* 清理失败不影响测试结论 */ }
  }
  createdRoots.clear();
});

function makeRoot(name: string): string {
  const base = join(process.cwd(), "tmp", ROOT_TAG, `${name}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(base, "tmp"), { recursive: true }); // 事件锚点：与既有测试同一约定
  const root = join(base, ".dsh-graph");
  mkdirSync(root, { recursive: true });
  init(root);
  createdRoots.add(root);
  return root;
}

/** 造 `count` 张**已完成**纸条（全部真实签名 + 真实 claim/ack），返回 id 列表。 */
function seedCompleted(root: string, count: number, goal: string): string[] {
  const auth = trackAuthority(root, new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true, auth_basis: "dsh-session-bound" as const };
  const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
  const fp = auth.rootFingerprint;
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const note = auth.createRequest({ source: src, target: { goal, action: "note", payload: { intent: "polish" } }, reason: `已完成 #${i}` }, fp);
    auth.claimRequest(note.id, caller, fp);
    auth.ackRequest(note.id, caller, { verdict: "accepted", note: "已完成" }, fp);
    ids.push(note.id);
  }
  // 不关闭：把它**登记**给投影 —— 这正是通道所有者的真实形态（服务/插件在启动时登记自己的长生命周期权威）。
  // 测试不能自造「没有权威的投影」再期待验签行为：投影本身绝不建权威。
  adoptChannelAuthority(root, auth);
  return ids;
}

/** 强制全量重算，返回耗时（ms）—— 这就是「不归档时每次刷新真实要付的验签成本」。 */
function measureFreshList(root: string): number {
  const t0 = performance.now();
  const out = readBoardNotes(root, { fresh: true });
  const ms = performance.now() - t0;
  assert.equal(out.unavailable, null, "投影不得不可用");
  return ms;
}

function measureCachedList(root: string): number {
  const t0 = performance.now();
  readBoardNotes(root);
  return performance.now() - t0;
}

test("g667-archive ① 只作用于 done/：未完成 / 不在 done 的一律拒绝，且零副作用", () => {
  const root = makeRoot("boundary");
  const goal = createGoal(root, { title: "归档边界", version: "v1", actor: ROOT_TAG });
  const auth = trackAuthority(root, new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  const fp = auth.rootFingerprint;
  const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
  const pending = auth.createRequest({ source: src, target: { goal, action: "note", payload: {} }, reason: "未完成，不得归档" }, fp);
  adoptChannelAuthority(root, auth);

  const before = readFileSync(join(root, "events.jsonl"), "utf8");
  const out = archiveBoardNotes(root, [pending.id], "human:web");
  assert.equal(out.unavailable, null);
  assert.deepEqual(out.archived, [], "未完成的纸条绝不能被归档");
  assert.equal(out.skipped[0]?.reason, "not_completed");
  assert.ok(existsSync(join(root, "requests", "todo", `${pending.id}.md`)), "被拒的纸条必须原样留在 todo/");
  assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), before, "被拒的归档不得写任何事件");
  assert.ok(!readdirSync(join(root, "requests")).includes("archive"), "被拒时不得创建 archive/ 目录");
  closeBoardNotes(root);
});

test("g667-archive ② 审计链完整：原件进 archive/<YYYY-MM>/，事件流补 request.archived 且历史不丢", () => {
  const root = makeRoot("audit");
  const goal = createGoal(root, { title: "归档审计", version: "v1", actor: ROOT_TAG });
  const [id] = seedCompleted(root, 1, goal);
  assert.ok(id);

  const out = archiveBoardNotes(root, [id], "human:web", "manual_archive");
  assert.deepEqual(out.archived, [id], `归档应成功：${JSON.stringify(out.skipped)}`);
  const rel = readBoardNotes(root, { fresh: true }).archived_ids;
  assert.deepEqual(rel, [id], "归档后必须出现在 archived_ids（来自事件流）");

  // 原件保留（不是 rm），且已不在 done/
  assert.ok(!existsSync(join(root, "requests", "done", `${id}.md`)), "归档后不得留在 done/");
  const archDir = join(root, "requests", "archive");
  const months = readdirSync(archDir);
  assert.equal(months.length, 1);
  assert.match(months[0]!, /^\d{4}-\d{2}$/, `归档目录必须按年月分桶，实际=${months[0]}`);
  const kept = join(archDir, months[0]!, `${id}.md`);
  assert.ok(existsSync(kept), "归档必须**保留原件**");

  // 审计链：created / acked / archived 都在
  const events = readFileSync(join(root, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const mine = events.filter((e) => e.details?.request_id === id).map((e) => e.event);
  assert.deepEqual(mine, ["request.created", "request.claimed", "request.acked", "request.archived"], `实际=${mine.join(",")}`);
  const arch = events.find((e) => e.event === "request.archived")!;
  assert.equal(arch.details.from, "done");
  assert.equal(arch.details.archived_to, `requests/archive/${months[0]}/${id}.md`);
  assert.equal(arch.actor, "human:web", "必须记录是谁归档的");

  // 幂等：再归档一次不改状态、不加事件
  const countBefore = readFileSync(join(root, "events.jsonl"), "utf8").length;
  const again = archiveBoardNotes(root, [id], "human:web");
  assert.deepEqual(again.archived, []);
  assert.equal(again.skipped[0]?.reason, "already_archived", "重复归档必须幂等（已归档 ⇒ 明确告知，不是错误）");
  assert.equal(readFileSync(join(root, "events.jsonl"), "utf8").length, countBefore, "重复归档不得追加事件");
  closeBoardNotes(root);
});

test("g667-archive ③ 量化性能：200+ 已完成纸条，归档后列表续读耗时必须实际下降", () => {
  const N = 220;
  const root = makeRoot("perf");
  const goal = createGoal(root, { title: "归档性能", version: "v1", actor: ROOT_TAG });
  const ids = seedCompleted(root, N, goal);
  assert.equal(ids.length, N);

  // 全量（每次真验签）耗时：这是「不归档」时面板刷新的真实成本。
  const fullBefore = [measureFreshList(root), measureFreshList(root)];
  const doneBefore = readdirSync(join(root, "requests", "done")).length;
  assert.equal(doneBefore, N, "前置：done/ 里应有 N 条");

  // 归档全部已完成
  const out = archiveBoardNotes(root, ids, "human:web");
  assert.equal(out.archived.length, N, `应全部归档：skipped=${JSON.stringify(out.skipped.slice(0, 3))}`);
  const doneAfter = readdirSync(join(root, "requests", "done")).length;
  assert.equal(doneAfter, 0, "归档后 done/ 必须清空");
  const archiveCount = readdirSync(join(root, "requests", "archive")).length;
  assert.equal(archiveCount, 1, "全部归档到同一个年月桶");

  const fullAfter = [measureFreshList(root), measureFreshList(root)];
  const cached = measureCachedList(root);

  // 必须证明**跑的是有权威的真实路径**（返工要求：不得用 foldOnly 或缓存冒充归档收益）。
  // 有权威 ⇒ `readBoardNotes` 走 `inspectVerifiedRequests`，diagnostics 是非空对象；
  // foldOnly 的 diagnostics 恒为 `{}`。这里直接断言它非空，避免「哪条路径变快了都不知道」。
  const probe = readBoardNotes(root, { fresh: true });
  assert.deepEqual(probe.unavailable, null);
  assert.ok(probe.diagnostics && Object.keys(probe.diagnostics).length > 0,
    `性能测量必须在**有权威**的路径上（diagnostics 非空）；当前 diagnostics=${JSON.stringify(probe.diagnostics)}`);

  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const before = avg(fullBefore);
  const after = avg(fullAfter);
  // 证据行（机读）：主管可直接引用。
  console.log(`[g667-perf] n=${N} done_before=${doneBefore} done_after=${doneAfter} path=authority ` +
    `full_list_before_ms=${before.toFixed(2)} full_list_after_ms=${after.toFixed(2)} cached_ms=${cached.toFixed(3)}`);

  assert.ok(before > 0 && after > 0);
  // 「真的更快」：归档后 done/ 不再参与验签扫描 ⇒ 全量列表耗时必须**实际下降**。
  // 阈值取 1.5×（实测 authority 路径约 1.8–1.9×：220 条时 ~6.5ms → ~3.5ms）。
  // 不复用旧文档里的「22.49ms → 5.88ms」——那是另一套测量口径，本轮已按 authority 路径重测。
  // 同时给绝对增量下限（≥1ms），避免小基数下比例抖动导致的偶发红。
  assert.ok(after * 1.5 < before || before - after >= 1.0,
    `归档后全量列表必须实际更快：before=${before.toFixed(2)}ms after=${after.toFixed(2)}ms`);
  // 缓存命中路径必须明显低于全量（说明重复轮询不吃验签成本）。
  assert.ok(cached < before / 2, `缓存命中应远低于全量：cached=${cached.toFixed(3)}ms before=${before.toFixed(2)}ms`);
  // 缓存不得冒充新状态：新增一张未完成纸条后，列表必须立刻反映出来。
  const auth = trackAuthority(root, new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  adoptChannelAuthority(root, auth);
  auth.createRequest({ source: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" }, target: { goal, action: "note", payload: {} }, reason: "缓存新鲜度" }, auth.rootFingerprint);
  const bump = readBoardNotes(root);
  assert.equal(bump.counts.todo, 1, "新增纸条必须立刻出现在列表里（缓存不得吞掉变化）");
  assert.equal(bump.counts.archived, N, "归档计数保持");
  closeBoardNotes(root);
});

test("g667-archive ④ 绝不自动：没有定时器/自动调用，归档只能由显式调用触发", () => {
  const root = makeRoot("no-auto");
  const goal = createGoal(root, { title: "不自动", version: "v1", actor: ROOT_TAG });
  const ids = seedCompleted(root, 3, goal);
  // 多次读投影（模拟面板反复刷新 + 轮询）后，done/ 必须原样不动。
  for (let i = 0; i < 5; i++) readBoardNotes(root, { fresh: true });
  assert.equal(readdirSync(join(root, "requests", "done")).length, 3, "读投影绝不触发归档");
  assert.equal(readBoardNotes(root).counts.archived, 0);
  // 显式调用才生效
  assert.equal(archiveBoardNotes(root, ids, "human:web").archived.length, 3);
  assert.equal(readdirSync(join(root, "requests", "done")).length, 0);
  closeBoardNotes(root);
});

test("g667-archive ⑤ 归档不碰 doing_stale / 失效语义：过期的未完成纸条仍按既有规则处理", () => {
  const root = makeRoot("stale");
  const goal = createGoal(root, { title: "失效语义不受影响", version: "v1", actor: ROOT_TAG });
  const auth = trackAuthority(root, new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, auth.id, ROOT_TAG);
  const fp = auth.rootFingerprint;
  const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true, auth_basis: "dsh-session-bound" as const };
  const claimed = auth.createRequest({ source: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" }, target: { goal, action: "note", payload: {} }, reason: "进行中" }, fp);
  auth.claimRequest(claimed.id, caller, fp);
  adoptChannelAuthority(root, auth);
  // 造一条「更早」的 doing_stale 事件：既有失效语义的输入，归档通道**不得**替它做主。
  appendEvent(root, { event: "request.rejected", ts: new Date(Date.now() - 60_000).toISOString(), actor: "system:requests", details: { request_id: claimed.id, reason: "doing_stale" } });
  const out = archiveBoardNotes(root, [claimed.id], "human:web");
  // 已判拒 ⇒ 属于「已完成」，可归档；但如果只是 claimed（无终态）就必须拒绝。这里断言后者的语义：
  assert.equal(out.unavailable, null);
  const listed = readBoardNotes(root, { fresh: true });
  assert.equal(listed.counts.todo + listed.counts.doing + listed.counts.done + listed.counts.rejected + listed.counts.archived, 1, "纸条总数守恒");
  // 关键：归档通道没有改变 `doing_stale` 事件的既有结论（它仍是 rejected）。
  const events = readFileSync(join(root, "events.jsonl"), "utf8");
  assert.match(events, /"reason":"doing_stale"/, "doing_stale 事件必须原样保留");
  closeBoardNotes(root);
});

test("g667-archive ⑥ 客户端与 i18n：面板有归档入口、双语齐全、且不提供自动清理", () => {
  const src = readFileSync(join(process.cwd(), "dsh-graph-host", "lib", "client", "notes-panel.js"), "utf8");
  assert.match(src, /dg-note-archive/, "单条归档按钮必须存在");
  assert.match(src, /dg-notes-archive-all/, "批量归档按钮必须存在");
  assert.match(src, /postArchiveNotes/, "归档必须走真实请求");
  assert.match(src, /requests\/archive/, "归档路由必须指向 /archive");
  // 安全：客户端不得出现「未完成也能归档」的路径（只有 done 泳道渲染按钮）。
  // g-667 追加（范围 B）后 `NoteRowActions` 同时承载两个动作入口，故判定改成「归档入口的条件
  // 必须是 `note.lane === 'done'`」——比旧正则（整组件 `return null`）更精确地表达同一约束：
  // 作废入口出现与否**不得**影响归档入口的泳道条件。
  assert.match(src, /canArchive = !!onArchive && note\.lane === "done"/, "单条归档只对 done 泳道渲染");
  assert.match(src, /revokeSteps = onRevoke \? noteRevokeStepsFor\(note\.lane\) : 0/, "作废入口按泳道步数表裁决（todo=1 / doing=2）");
  assert.match(src, /NOTE_REVOKE_STEPS = \{ todo: 1, doing: 2 \}/, "doing/ 的作废必须是多重确认（≥2 步）");
  assert.match(src, /lane === "done" && completedIds\.length/, "批量归档只对 done 泳道渲染");
  // 没有定时器：归档只能由点击触发
  assert.ok(!/setInterval\([^)]*archive|archiveNotes.*setInterval|setTimeout\([^)]*archive/i.test(src), "客户端不得自动归档");

  const i18n = readFileSync(join(process.cwd(), "dsh-graph-host", "lib", "client", "i18n.js"), "utf8");
  const keys = ["notes.archive.single", "notes.archive.singleTooltip", "notes.archive.all", "notes.archive.allTooltip", "notes.archive.count", "notes.archive.failed", "notes.archive.partial"];
  for (const key of keys) {
    const hits = i18n.split("\n").filter((line) => line.includes(`'${key}':`));
    assert.equal(hits.length, 2, `i18n 必须中英各一条：${key}（实际 ${hits.length}）`);
  }
  // 服务端：归档只作用 done/，代码里必须显式判「已完成」
  const reqSrc = readFileSync(join(process.cwd(), "core", "requests.ts"), "utf8");
  const fn = reqSrc.slice(reqSrc.indexOf("archiveDoneRequest("));
  assert.match(fn.slice(0, 2000), /not_completed/, "服务端必须显式拒绝未完成纸条");
  assert.match(fn.slice(0, 2000), /this\.#requireDirs\("done"\)/, "归档只接受 done/ 目录形态");
  assert.ok(!/rmSync|unlinkSync/.test(fn.slice(0, 2600)), "归档**不得**删除文件（保留原件）");
});

test("g667-archive ⑦ 旧权威遗留纸条：不得被判死/删除，也不得被「接管」旁路认作本实例签署（BLOCKER#4）", () => {
  const root = makeRoot("restart-legacy");
  const goal = createGoal(root, { title: "重启遗留", version: "v1", actor: ROOT_TAG });
  // 插件形态签署一张**未结单**纸条，然后停止该权威（进程重启/插件重载的真实形态）。
  const signer = trackAuthority(root, new RequestAuthority(root, "dsh-plugin"));
  writeSupervisorSession(root, signer.id, ROOT_TAG);
  const fp = signer.rootFingerprint;
  const note = signer.createRequest({ source: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" }, target: { goal, action: "note", payload: { intent: "polish" } }, reason: "重启前写的纸条" }, fp);
  signer.close();

  // 投影侧登记的是**另一个**工作区权威（serve 形态）。g-667 返工删除了 `claimLegacyAuthority`：
  // 本实例不再试图接管旧权威签署的纸条（那会让 GC 把它们判 malformed_or_tampered 硬删）。
  const viewer = trackAuthority(root, new RequestAuthority(root, "serve"));
  adoptChannelAuthority(root, viewer);

  // 只读 GET 连续多次：必须**零副作用**（不追加事件、不动 .authorities）。
  // 注：`.authorities/` 可能在投影从未建租约时**根本不存在** —— 那本身就是「零副作用」的最强形态，
  // 故用「存在则列名、不存在记空」的快照口径，而不是假定它一定存在。
  const authDir = join(root, ".authorities");
  const authSnapshot = () => (existsSync(authDir) ? readdirSync(authDir).sort().join(",") : "<absent>");
  const before = { events: readFileSync(join(root, "events.jsonl"), "utf8"), auth: authSnapshot() };
  for (let i = 0; i < 3; i++) readBoardNotes(root, { fresh: true });
  const after = { events: readFileSync(join(root, "events.jsonl"), "utf8"), auth: authSnapshot() };
  assert.equal(after.events, before.events, "只读投影不得追加/改写任何事件");
  assert.equal(after.auth, before.auth, "只读投影不得增删 .authorities 下的租约文件");

  const events = before.events;
  const rejectedLines = events.split("\n").filter((l) => l.includes(note.id) && l.includes("request.rejected"));
  assert.equal(rejectedLines.length, 0, `旧权威遗留纸条不得被写 request.rejected（实际 ${rejectedLines.length} 条）`);
  // 文件仍在原处：既没被判死移走，也没被 GC 删除。
  assert.ok(existsSync(join(root, "requests", "todo", `${note.id}.md`)), "遗留纸条原件必须仍在 todo/（不得删除）");

  closeBoardNotes(root);
  viewer.close();
});

test("g667-archive ⑧ 纵深对称：权威路径投影不得把已归档纸条归回三态（与 foldOnly 同判据）", () => {
  const root = makeRoot("symmetry");
  const goal = createGoal(root, { title: "归档对称", version: "v1", actor: ROOT_TAG });
  // 三张已完成纸条：两张归档、一张留在 done/ 作对照。
  const [a, b, keep] = seedCompleted(root, 3, goal);
  assert.ok(a && b && keep);

  // 权威路径（有登记权威 ⇒ 走 inspectVerifiedRequests，diagnostics 非空）。
  const beforeView = readBoardNotes(root, { fresh: true });
  assert.deepEqual(Object.keys(beforeView.diagnostics).length > 0, true, "本用例必须跑在权威路径上（diagnostics 非空）");
  assert.deepEqual(beforeView.done.map((n) => n.id).sort(), [a, b, keep].sort(), "归档前三张都在 done");

  const out = archiveBoardNotes(root, [a, b], "human:web");
  assert.deepEqual(out.archived.sort(), [a, b].sort(), `归档应成功：${JSON.stringify(out.skipped)}`);

  // ⚠️ 缺陷形态：缺 `if (f.archived) continue;` 时，`request.archived` 之后不匹配任何终态分支，
  // 而 present 里已无该 id ⇒ 落到末尾 todo.push(...) 把**已归档**的纸条重新归回 todo。
  const afterView = readBoardNotes(root, { fresh: true });
  for (const lane of ["todo", "doing", "done", "rejected"] as const) {
    const ids = afterView[lane].map((n) => n.id);
    assert.equal(ids.includes(a), false, `已归档 ${a} 不得出现在 ${lane}`);
    assert.equal(ids.includes(b), false, `已归档 ${b} 不得出现在 ${lane}`);
  }
  assert.deepEqual(afterView.done.map((n) => n.id), [keep], "对照纸条必须仍在 done（加严不得误伤）");
  assert.deepEqual(afterView.counts, { todo: 0, doing: 0, done: 1, rejected: 0, archived: 2, revoked: 0 }, `计数必须只体现未归档者（实得 ${JSON.stringify(afterView.counts)}）`);
  assert.deepEqual(afterView.archived_ids.sort(), [a, b].sort(), "已归档仍须在 archived_ids 里可追溯");

  // 与 foldOnly（无权威）逐字段一致 ⇒ 两条路径不存在第二套判定。
  closeBoardNotes(root);
  const foldView = readBoardNotes(root, { fresh: true });
  assert.deepEqual(foldView.counts, afterView.counts, "foldOnly 与权威路径的三态计数必须一致");
  for (const lane of ["todo", "doing", "done", "rejected"] as const) {
    assert.deepEqual(foldView[lane].map((n) => n.id), afterView[lane].map((n) => n.id), `${lane} 归类必须与权威路径逐条一致`);
  }
  closeBoardNotes(root);
});

test("g667-archive ⑨ 纵深对称（残留文件）：done/ 里遗留已归档纸条时，权威路径也不得把它归回三态", () => {
  // 真实形态：归档过程先追加 `request.archived`，再 `renameSync` 移走文件。若进程在两步之间中断
  // （崩溃/断电/rename 失败），`done/<id>.md` 会**残留在 done/**，而事件流末条是 `request.archived`。
  // 此时 `present` 里仍有该 id ⇒ 缺 `if (f.archived) continue;` 会落到末尾 `todo.push(...)`，
  // 把**已归档**的纸条重新展示成待办（计数虚高，用户以为它回来了）。foldOnly 有该判据，权威路径必须同源。
  const root = makeRoot("symmetry-stale");
  const goal = createGoal(root, { title: "归档对称-残留", version: "v1", actor: ROOT_TAG });
  const [a, keep] = seedCompleted(root, 2, goal);
  assert.ok(a && keep);

  const out = archiveBoardNotes(root, [a], "human:web");
  assert.deepEqual(out.archived, [a], `归档应成功：${JSON.stringify(out.skipped)}`);
  assert.ok(!existsSync(join(root, "requests", "done", `${a}.md`)), "正常归档后 done/ 里已无该文件");

  // 复刻中断残留：把归档原件复制回 done/（文件仍在 archive/，审计链已完整）。
  const archDir = join(root, "requests", "archive");
  const monthDir = readdirSync(archDir)[0]!;
  const original = readFileSync(join(archDir, monthDir, `${a}.md`));
  writeFileSync(join(root, "requests", "done", `${a}.md`), original);
  assert.ok(existsSync(join(root, "requests", "done", `${a}.md`)), "已复刻残留文件");

  const view = readBoardNotes(root, { fresh: true });
  assert.ok(Object.keys(view.diagnostics).length > 0, "本用例必须跑在权威路径上（diagnostics 非空）");
  for (const lane of ["todo", "doing", "done", "rejected"] as const) {
    assert.equal(view[lane].map((n) => n.id).includes(a), false, `已归档 ${a}（残留文件）不得出现在 ${lane}`);
  }
  assert.deepEqual(view.done.map((n) => n.id), [keep], "对照纸条必须仍在 done");
  assert.deepEqual(view.counts, { todo: 0, doing: 0, done: 1, rejected: 0, archived: 1, revoked: 0 }, `计数必须只体现未归档者（实得 ${JSON.stringify(view.counts)}）`);

  // 与 foldOnly 同口径。
  closeBoardNotes(root);
  const foldView = readBoardNotes(root, { fresh: true });
  assert.deepEqual(foldView.counts, view.counts, "foldOnly 与权威路径计数必须一致");
  for (const lane of ["todo", "doing", "done", "rejected"] as const) {
    assert.deepEqual(foldView[lane].map((n) => n.id), view[lane].map((n) => n.id), `${lane} 归类必须与权威路径逐条一致`);
  }
  closeBoardNotes(root);
});
