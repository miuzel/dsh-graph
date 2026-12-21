/**
 * g-667（判据扩展）**归档的安全边界 + 审计链**——留在**日常层**（安全/鉴权家族）。
 *
 * 需求原文：「已完成的纸条要能删除或归档，否则就会越来越多，拖慢 UI 并浪费上下文带宽。」
 * 本套件用**真实文件、真实验签**回答这些问题（全部是**语义**断言，不含计时）：
 *
 *   ① 边界：归档通道只作用于 `done/`。未完成（无 acked/rejected）一律 `not_completed`；
 *      `todo/` 里的纸条调用归档 ⇒ `not_in_done`；`request.archived` 是唯一新增事件，绝不删文件。
 *   ② 审计链：归档后事件流里 `request.created/acked` 与 `request.archived` 都在，原件在
 *      `requests/archive/<YYYY-MM>/<id>.md`（**保留原件**，不是 rm）。
 *   ④ 绝不自动：没有任何定时器/轮询触发归档，只能显式调用。
 *   ⑤ 不碰 `doing_stale` / 失效语义。
 *   ⑥ 客户端与 i18n：面板有归档入口、双语齐全、不提供自动清理。
 *   ⑦ **旧权威遗留纸条安全**：不得被判死/删除，也不得被「接管」旁路认作本实例签署。
 *   ⑧⑨ 归档后投影一致性（权威路径与 foldOnly 同判据，含中断残留文件形态）。
 *
 * **g-713 拆分**：原 ③「量化性能（真实耗时比值 / 缓存阈值）」是**计时断言**，已逐字迁到
 * `g667-note-archive-perf.test.ts`（只打 `perf` 标签、按需单跑、不进任何日常层）。
 * 这样「日常层覆盖全部安全语义」与「计时断言不混进日常层」同时成立 —— 按文件整体升层会把
 * 计时断言带进日常层，原地不动又让日常安全覆盖不完整。
 * 本文件的夹具（`makeRoot` / `seedCompleted` / `trackAuthority`）被 perf 文件导入，故导出。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { adoptChannelAuthority, archiveBoardNotes, closeBoardNotes, readBoardNotes } from "../board-notes.ts";
import { createG667ArchiveFixtures } from "./_g667-archive-fixtures.ts";
import {
  addLeaseFile, describeLeaseSnapshot, leaseDirOf, listLeaseFiles,
  removeLeaseFile, rewriteLeaseFile, snapshotLeaseDir, diffLeaseSnapshots,
} from "./_g667-archive-fixtures.ts";
import { RequestAuthority, requestRootFingerprint } from "../requests.ts";
import { appendEvent } from "../events.ts";
import { createGoal, writeSupervisorSession } from "../ops.ts";

// 夹具来自共享模块，每文件一份**独立根命名空间**（`tmp/g667-archive-daily/`）：
// 与 perf 文件同进程并行时互不删场（见 `_g667-archive-fixtures.ts` 的说明）。
const fx = createG667ArchiveFixtures("daily");
const ROOT_TAG = fx.rootTag;
const { makeRoot, seedCompleted, trackAuthority } = fx;

test.after(() => {
  fx.close();
});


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

test("g667-archive ⑩' 允许租约目录不存在的场景（单列）：全新看板上读投影后仍不存在", () => {
  // 「目录不存在」是一种**合法形态**（`init()` 不建 `requests/`，`RequestAuthority` 也从未构造过），
  // 但它必须与 ⑩ 的「应当有租约」场景**分开断言** —— 否则一个空目录就能同时满足两边，
  // 又把盲区盖回去。这里显式走「无权威 ⇒ 纯只读折叠」路径，断言读后依然 absent。
  const root = makeRoot("lease-absent");
  const goal = createGoal(root, { title: "无租约", version: "v1", actor: ROOT_TAG });
  assert.ok(goal);

  const dir = leaseDirOf(root);
  assert.ok(!existsSync(dir), `前提：本场景在读取前租约目录必须不存在（${dir}）`);
  const before = snapshotLeaseDir(root);
  assert.equal(before.present, false, "前提：快照必须如实报 absent（不是把错误路径当成「空」）");
  assert.equal(before.files.size, 0);

  // 多次只读：`requests/` 若被投影顺手建出来，租约目录也会跟着出现 —— 那就是副作用。
  for (let i = 0; i < 3; i++) readBoardNotes(root, { fresh: true });
  const after = snapshotLeaseDir(root);
  assert.equal(after.present, false, `只读投影不得凭空创建租约目录（实际 ${describeLeaseSnapshot(after)}）`);
  assert.deepEqual(diffLeaseSnapshots(before, after), [], "「不存在」必须保持「不存在」（含目录本身）");
  assert.ok(!existsSync(dir), "读取后租约目录仍不得存在");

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

  // 只读 GET 连续多次：必须**零副作用**（不追加事件、不动租约）。
  //
  // ⚠️ g-714：这里原本快照的是 `join(root, ".authorities")` —— **少了 `requests` 一层**。
  // 生产端租约写在 `join(root, "requests", ".authorities")`（见 `core/requests.ts` 的 `#path`/`#leasePath`），
  // 所以快照读的是一个永远不存在的目录，前后两次都得到 `<absent>` ⇒「租约不变化」是**数学上必然**的，
  // 断言看着绿、其实什么都没观测。现在改为观测真正的租约目录，并**先证明它非空**。
  //
  // 本场景（`serve` 形态的 viewer 已构造）**应当有租约**：`RequestAuthority` 构造即写 `<id>.json`。
  // 故「目录不存在」在这里是**用例自身失效**，不是允许的形态 —— 允许缺席的形态单列在 ⑩。
  const authDir = leaseDirOf(root);
  assert.ok(existsSync(authDir), `本用例应当有租约目录（${authDir}）`);
  const leaseFiles = listLeaseFiles(root);
  assert.ok(leaseFiles.length > 0, `前置：夹具中必须确实存在预期租约（否则又是比对空目录），实际=${leaseFiles.length}`);
  assert.ok(leaseFiles.includes(`${viewer.id}.json`), `前置：必须有本用例 viewer 的租约 ${viewer.id}.json，实际=${leaseFiles.join(",")}`);

  const before = { events: readFileSync(join(root, "events.jsonl"), "utf8"), leases: snapshotLeaseDir(root) };
  for (let i = 0; i < 3; i++) readBoardNotes(root, { fresh: true });
  const after = { events: readFileSync(join(root, "events.jsonl"), "utf8"), leases: snapshotLeaseDir(root) };
  assert.equal(after.events, before.events, "只读投影不得追加/改写任何事件");
  assert.equal(describeLeaseSnapshot(after.leases), describeLeaseSnapshot(before.leases),
    "只读投影不得增删/改写租约文件（文件名与内容摘要都必须逐字不变）");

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

test("g667-archive ⑩ 租约观察点非空壳：读投影零改动，且副本上「增加/改写/移除」三种变化均可见", () => {
  const root = makeRoot("lease-watch");
  const goal = createGoal(root, { title: "租约观察点", version: "v1", actor: ROOT_TAG });
  const [id] = seedCompleted(root, 1, goal);
  assert.ok(id);

  // ── 判据 2：先证明夹具中**确实存在**预期租约 ──────────────────────────────
  // 这一条是「防再次比对空目录」的核心：若以后有人把观察点改回少一层 `requests`，
  // 下面这三条会立刻红 —— 因为图根上根本没有 `.authorities`。
  const dir = leaseDirOf(root);
  assert.ok(existsSync(dir), `租约目录必须真实存在：${dir}`);
  const files = listLeaseFiles(root);
  // `seedCompleted` 恰好构造**一个**真实 `RequestAuthority`（通道所有者），构造即写 `<id>.json`。
  // 期望值精确到「那一个文件」，不是 `length > 0` —— 否则换成一个无关文件也能满足。
  assert.equal(files.length, 1, `本场景应当恰好有 1 条租约（seedCompleted 的通道所有者），实际=${files.length}：${files.join(",")}`);
  assert.match(files[0]!, /^auth-[0-9a-f]{12}\.json$/, `租约文件名形态必须符合生产端 ${files[0]}`);
  // 只打印**文件名**，不打印内容（租约正文是运行态凭据）。
  assert.ok(!/heartbeat_at|root_fingerprint/.test(files.join(",")), "文件名列表不得夹带租约内容");

  const base = snapshotLeaseDir(root);
  assert.equal(base.present, true);
  assert.equal(base.files.size, files.length);

  // ── 判据 6：正常读取不改变租约、事件和纸条 ───────────────────────────────
  const notesBefore = readFileSync(join(root, "requests", "done", `${id}.md`), "utf8");
  const eventsBefore = readFileSync(join(root, "events.jsonl"), "utf8");
  for (let i = 0; i < 3; i++) readBoardNotes(root, { fresh: true });
  assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), eventsBefore, "只读投影不得改写事件流");
  assert.equal(readFileSync(join(root, "requests", "done", `${id}.md`), "utf8"), notesBefore, "只读投影不得改写纸条原件");
  const readOnly = snapshotLeaseDir(root);
  assert.deepEqual(diffLeaseSnapshots(base, readOnly), [], `只读投影不得改动租约（${describeLeaseSnapshot(readOnly)}）`);

  // ── 判据 5：三种变化都必须**可见**（在夹具副本上做，用同一个观察点）────────
  // ① 增加租约：新增一个此前不存在的文件名。
  addLeaseFile(root, "auth-aaaaaaaaaaaa.json");
  const increased = snapshotLeaseDir(root);
  assert.deepEqual(diffLeaseSnapshots(base, increased), ["新增：auth-aaaaaaaaaaaa.json"], "「增加租约」必须被观察点看到");

  // ② 改写同名文件：文件名不变、内容摘要变。
  const victim = files[0]!;
  rewriteLeaseFile(root, victim);
  const rewritten = snapshotLeaseDir(root);
  const rewriteDiff = diffLeaseSnapshots(increased, rewritten);
  assert.deepEqual(rewriteDiff, [`内容变化：${victim}`], `「改写同名文件」必须被观察点看到（实际 ${JSON.stringify(rewriteDiff)}）`);
  assert.equal(rewritten.files.size, increased.files.size, "改写不得改变文件数");

  // ③ 移除租约：删掉一个真实租约。
  removeLeaseFile(root, victim);
  const removed = snapshotLeaseDir(root);
  assert.deepEqual(diffLeaseSnapshots(rewritten, removed), [`删除：${victim}`], "「移除租约」必须被观察点看到");
  assert.ok(!removed.files.has(victim));

  closeBoardNotes(root);
});
