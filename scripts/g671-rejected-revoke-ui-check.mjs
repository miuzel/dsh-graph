#!/usr/bin/env node
/**
 * g-671 **已判拒但仍在泳道的纸条作废 UI 真实渲染证据**（Playwright headless Chromium + 真实 `goal-graph serve`）。
 *
 * 复现负责人实测场景：旧权威签发 → 新权威 listVerifiedRequests 判拒 invalidated_by_restart →
 * 文件仍留在 todo/，看板「排队中」显示「已被判拒」并有作废按钮。验证：
 *   ① 判拒纸条仍显示在排队中/doing，带回退入口；
 *   ② todo 判拒纸条点一次即作废；无告警；离开排队中、进入只读「已作废」泳道、计数更新；
 *   ③ doing 判拒纸条仍须二步确认（首次点击零请求/零变化，第二次才执行）；
 *   ④ 事件链保留 request.rejected 并追加 request.revoked，如实标注 verified:false / verify_reason /
 *      authority_id；原件保留在 requests/revoked/。
 *
 * 用法：node scripts/g671-rejected-revoke-ui-check.mjs [--json]
 * 环境：DSH_GRAPH_RENDER_OUT=<截图目录>（默认仓库 tmp/g671-rejected-ui）
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g671-rejected-ui"));
const jsonOnly = process.argv.includes("--json");
const evidence = { script: "g671-rejected-revoke-ui-check", checks: [], unverified: null };
const ok = (name, detail) => evidence.checks.push({ name, pass: true, detail });
const fail = (name, detail) => evidence.checks.push({ name, pass: false, detail });
function done(code) {
  const pass = code === 0 && evidence.checks.every((c) => c.pass);
  console.log("[evidence] " + JSON.stringify({ ...evidence, pass, failed: evidence.checks.filter((c) => !c.pass).map((c) => c.name) }));
  process.exit(code === 0 && !pass ? 1 : code);
}

for (const f of ["dist/lib/client.js", "dist/lib/client.css", "dist/lib/standalone.js", "dist/core/service/server.js"]) {
  if (!existsSync(join(repoRoot, f))) {
    evidence.unverified = `UI_UNVERIFIED: 缺 ${f}（先 bash scripts/build.sh）`;
    if (!jsonOnly) console.error(evidence.unverified);
    done(2);
  }
}
let chromium;
try { ({ chromium } = await import("playwright")); } catch {
  evidence.unverified = "UI_UNVERIFIED: 未安装 playwright（渲染证据需要真实浏览器）";
  done(2);
}

mkdirSync(outDir, { recursive: true });
mkdirSync(join(repoRoot, "tmp"), { recursive: true });
const base = mkdtempSync(join(repoRoot, "tmp", "g671-rejected-ui-"));
const standaloneWorkspace = join(base, "standalone");
const graphRoot = join(base, "board", ".dsh-graph");
const stateDir = join(base, "state");
mkdirSync(standaloneWorkspace, { recursive: true });
mkdirSync(join(base, "board"), { recursive: true });
mkdirSync(stateDir, { recursive: true });
for (const d of [base, stateDir]) { try { chmodSync(d, 0o700); } catch { /* 已足够严格 */ } }
process.chdir(base);

const core = (name) => import(pathToFileURL(join(repoRoot, "dist", "core", name)).href);
const { init, createGoal, setCriteria, reportSupervisorStatus, writeSupervisorSession } = await core("ops.js");
const { startService } = await core("service/server.js");
const { RequestAuthority } = await core("requests.js");
const { issueBrowserLink } = await core("service/bootstrap.js");

init(graphRoot);
const GOAL = createGoal(graphRoot, { title: "g-671 已判拒纸条作废 UI 验证目标", version: "v-g671", actor: "ui-check" });
setCriteria(graphRoot, GOAL, ["g-671 作废 UI 证据"], "ui-check");
reportSupervisorStatus(graphRoot, "g-671 作废 UI 验证：主管在线状态汇报", "agent:ui-supervisor");

const svc = await startService({
  graphRoot: resolve(graphRoot), executionWorkspace: resolve(standaloneWorkspace), stateDir: resolve(stateDir),
  port: 0, allowWrite: true,
});
const loginUrl = issueBrowserLink(stateDir, Date.now()).replace("127.0.0.1", "localhost");
const channel = svc.requestChannel;
if (channel.shape !== "shared") throw new Error("作废要求共享权威：服务必须以 allowWrite 启动");
const FP = channel.rootFingerprint;
writeSupervisorSession(graphRoot, channel.authorityId, "ui-check");

const lanes = (lane) => {
  const dir = join(graphRoot, "requests", lane);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
};
const eventsText = () => readFileSync(join(graphRoot, "events.jsonl"), "utf8");
const revokedCount = (text) => (text.match(/"event":"request\.revoked"/g) ?? []).length;
const eventsFor = (text, id) => text.split("\n").filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((e) => e && e.details?.request_id === id);

const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
const trusted = { session_id: "unknown", actor: "mcp:local-service", verified: false, auth_basis: "trusted-local-bearer" };

// ── 旧权威签发 todo/doing（模拟重启前遗留）后停止 ────────────────────────────────────────
const old = new RequestAuthority(graphRoot, "serve");
const mk = (suffix) => old.createRequest(
  { source: src, target: { goal: GOAL, action: "note", payload: {} }, reason: `g671 UI ${suffix}` }, FP);
const rejectedTodo = mk("重启判拒排队纸条");
const rejectedDoing = mk("重启判拒已领用纸条");
if (!old.claimRequest(rejectedDoing.id, trusted, FP).claimed) throw new Error("前置：旧权威领用 doing 失败");
const oldId = old.id;
old.close();

// ── 新权威：listVerifiedRequests 判拒 todo；ack 路径判拒 doing（文件都仍留在原泳道）──────────
const listed = channel.authority.listVerifiedRequests(FP);
if (listed.diagnostics.invalidated_by_restart !== 1) throw new Error(`前置：todo 判拒诊断异常 ${JSON.stringify(listed.diagnostics)}`);
const ackRejected = channel.authority.ackRequest(rejectedDoing.id, trusted, { verdict: "accepted", note: "试图回执" }, FP);
if (ackRejected.acked !== false || ackRejected.reason !== "invalidated_by_restart") {
  throw new Error(`前置：doing 判拒异常 ${JSON.stringify(ackRejected)}`);
}
if (!lanes("todo").includes(`${rejectedTodo.id}.md`) || !lanes("doing").includes(`${rejectedDoing.id}.md`)) {
  throw new Error("前置：判拒后文件必须仍留在 todo/doing");
}

// 同权威完成一张 done 纸条（负向：done 泳道不得出现作废入口）。
const ownDone = channel.authority.createRequest(
  { source: src, target: { goal: GOAL, action: "note", payload: {} }, reason: "g671 UI done 已完成" }, FP);
if (!channel.authority.claimRequest(ownDone.id, trusted, FP).claimed) throw new Error("前置 done 领用失败");
if (!channel.authority.ackRequest(ownDone.id, trusted, { verdict: "accepted", note: "已完成" }, FP).acked) throw new Error("前置 done 结单失败");

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const revokeRequests = [];
const revokeResponses = [];
page.on("request", (r) => { if (r.url().includes("/requests/revoke")) revokeRequests.push(r.url()); });
page.on("response", async (res) => {
  if (!res.url().includes("/requests/revoke")) return;
  revokeResponses.push(`${res.status()} ${(await res.text().catch(() => "")).slice(0, 200)}`);
});

/** g-673：已作废泳道默认折叠 —— 需要断言 revoked 条目行时先点击展开标识（不删除/不削弱既有断言）。 */
async function expandRevokedLane(page) {
  const toggle = await page.$("[data-notes-revoked-toggle]");
  if (!toggle) return false;
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await page.waitForFunction(() => document.querySelector("[data-notes-revoked-toggle]")?.getAttribute("aria-expanded") === "true", null, { timeout: 5000 }).catch(() => {});
  return true;
}

try {
  await page.goto(loginUrl);
  await page.waitForSelector("#app:not([hidden])", { timeout: 20000 });
  await page.waitForFunction(() => !!document.querySelector(".dg-notes-chip"), null, { timeout: 20000 });
  await page.click(".dg-notes-chip");
  await page.waitForSelector(".dg-notes-panel", { timeout: 8000 });

  // ── ① 已判拒纸条仍显示在排队中/doing，有作废入口；done 无入口 ─────────────────────────
  const entries = await page.evaluate(({ todoId, doingId, doneId }) => {
    // 既有投影口径保持不动：仍留在三态目录里的 rejected 纸条进 todo 桶（`note.lane` 保留物理泳道）。
    const rowOf = (id, lane) => document.querySelector(`[data-note-lane="${lane}"] [data-note-id="${id}"]`);
    const todoRow = rowOf(todoId, "todo");
    const doingRow = rowOf(doingId, "todo");
    const doingControl = document.querySelector(`[data-note-revoke="${doingId}"]`);
    return {
      todoStart: [...document.querySelectorAll('[data-note-lane="todo"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
      todoRejection: todoRow?.querySelector(".dg-note-rejection")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      doingRejection: doingRow?.querySelector(".dg-note-rejection")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      doingRevokeLane: doingControl?.getAttribute("data-revoke-lane") ?? null,
      doneRevoke: [...document.querySelectorAll('[data-note-lane="done"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
      doneRow: !!document.querySelector(`[data-note-lane="done"] [data-note-id="${doneId}"]`),
      revokedCount: Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1),
    };
  }, { todoId: rejectedTodo.id, doingId: rejectedDoing.id, doneId: ownDone.id });
  entries.todoStart.includes(rejectedTodo.id) && entries.todoStart.includes(rejectedDoing.id)
    && entries.doneRevoke.length === 0 && entries.doneRow && entries.revokedCount === 0
    && /invalidated_by_restart/.test(entries.todoRejection ?? "") && /request\.rejected/.test(entries.todoRejection ?? "")
    && /invalidated_by_restart/.test(entries.doingRejection ?? "") && entries.doingRevokeLane === "doing"
    ? ok("ui.entries.rejectedVisible", JSON.stringify({ todoRejection: entries.todoRejection, doingRejection: entries.doingRejection, doingRevokeLane: entries.doingRevokeLane }))
    : fail("ui.entries.rejectedVisible", JSON.stringify(entries));
  await page.screenshot({ path: join(outDir, "01-rejected-in-lanes.png") });

  // ── ② todo 判拒纸条：单次确认即作废 ───────────────────────────────────────────────────
  const beforeTodo = { todo: lanes("todo"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  await page.click(`[data-note-revoke-start="${rejectedTodo.id}"]`);
  await expandRevokedLane(page); // g-673：默认折叠，先展开再等待/断言 revoked 行
  await page.waitForFunction((id) => !!document.querySelector(`[data-note-lane="revoked"] [data-note-id="${id}"]`),
    rejectedTodo.id, { timeout: 8000 }).catch(() => {});
  const afterTodo = { todo: lanes("todo"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  const todoRevoked = !afterTodo.todo.includes(`${rejectedTodo.id}.md`)
    && afterTodo.revoked.includes(`${rejectedTodo.id}.md`)
    && revokedCount(afterTodo.events) === 1 && afterTodo.reqs > beforeTodo.reqs
    && afterTodo.events.startsWith(beforeTodo.events);
  todoRevoked
    ? ok("ui.rejectedTodo.revoked", "离开 todo/，原件进 revoked/，request.revoked=1，事件流只追加")
    : fail("ui.rejectedTodo.revoked", `todo=${afterTodo.todo.join(",")} revoked=${afterTodo.revoked.join(",")} n=${revokedCount(afterTodo.events)} reqs=${afterTodo.reqs} resp=${JSON.stringify(revokeResponses).slice(0, 300)}`);
  const todoEv = eventsFor(afterTodo.events, rejectedTodo.id).find((e) => e.event === "request.revoked");
  const todoChain = eventsFor(afterTodo.events, rejectedTodo.id).map((e) => e.event);
  JSON.stringify(todoChain) === JSON.stringify(["request.created", "request.rejected", "request.revoked"])
    ? ok("ui.rejectedTodo.auditChain", todoChain.join(" → "))
    : fail("ui.rejectedTodo.auditChain", todoChain.join(" → "));
  todoEv && todoEv.details.verified === false && todoEv.details.verify_reason === "invalidated_by_restart"
    && todoEv.details.authority_id === oldId && todoEv.details.from === "todo"
    && todoEv.details.revoked_by === "human:web"
    ? ok("ui.rejectedTodo.eventHonest", JSON.stringify({ verified: todoEv.details.verified, verify_reason: todoEv.details.verify_reason, authority_id: todoEv.details.authority_id }))
    : fail("ui.rejectedTodo.eventHonest", JSON.stringify(todoEv?.details ?? null));

  const visible1 = await page.evaluate((id) => {
    const countEl = document.querySelector("[data-notes-revoked-count]");
    const row = document.querySelector(`[data-note-lane="revoked"] [data-note-id="${id}"]`);
    return {
      count: countEl?.getAttribute("data-notes-revoked-count") ?? null,
      countText: countEl?.textContent ?? null,
      rowExists: !!row,
      todoHasId: !!document.querySelector(`[data-note-lane="todo"] [data-note-id="${id}"]`),
      todoHasRevoke: !!document.querySelector(`[data-note-lane="todo"] [data-note-revoke-start="${id}"]`),
      revokedRevokeButtons: document.querySelectorAll('[data-note-lane="revoked"] [data-note-revoke-start]').length,
      revocationText: row?.querySelector("[data-note-revocation]")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 260) ?? null,
      revokeErr: document.querySelector(".dg-notes-revoke-err")?.textContent ?? null,
    };
  }, rejectedTodo.id);
  Number(visible1.count) === 1 && visible1.rowExists && !visible1.todoHasId && !visible1.todoHasRevoke
    && visible1.revokedRevokeButtons === 0 && !visible1.revokeErr && /原泳道: todo/.test(visible1.revocationText ?? "")
    ? ok("ui.rejectedTodo.boardRefreshed", `计数=${visible1.countText}；已作废行可见；排队中无该行/无按钮；无告警`)
    : fail("ui.rejectedTodo.boardRefreshed", JSON.stringify(visible1));
  await page.screenshot({ path: join(outDir, "02-rejected-todo-revoked.png") });

  // ── ③ doing 判拒纸条：多重确认不回归（首次点击零请求，第二次才作废）────────────────────
  const beforeDoing = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  await page.click(`[data-note-revoke-start="${rejectedDoing.id}"]`);
  await page.waitForTimeout(700);
  const afterFirst = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  const firstNoEffect = afterFirst.events === beforeDoing.events
    && afterFirst.doing.includes(`${rejectedDoing.id}.md`)
    && !afterFirst.revoked.includes(`${rejectedDoing.id}.md`)
    && afterFirst.reqs === beforeDoing.reqs;
  firstNoEffect
    ? ok("ui.rejectedDoing.firstClickNoEffect", "首次点击零请求、事件流逐字节不变、纸条仍在 doing/")
    : fail("ui.rejectedDoing.firstClickNoEffect", `reqs=${afterFirst.reqs} doing=${afterFirst.doing.join(",")}`);
  const confirmState = await page.evaluate((id) => {
    const box = document.querySelector(`[data-note-revoke="${id}"]`);
    return {
      text: box?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      risk: box?.querySelector("[data-revoke-risk]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      hasConfirm: !!box?.querySelector("[data-note-revoke-confirm]"),
      stepping: box?.getAttribute("data-revoke-stepping") ?? null,
    };
  }, rejectedDoing.id);
  confirmState.hasConfirm && /第 1 步，共 2 步/.test(confirmState.text) && /强行中断/.test(confirmState.risk ?? "")
    ? ok("ui.rejectedDoing.confirmShown", `stepping=${confirmState.stepping}`)
    : fail("ui.rejectedDoing.confirmShown", JSON.stringify(confirmState));
  await page.screenshot({ path: join(outDir, "03-rejected-doing-confirm.png") });

  await page.click(`[data-note-revoke-confirm="${rejectedDoing.id}"]`);
  await expandRevokedLane(page); // g-673：默认折叠，先展开再等待/断言 revoked 行
  await page.waitForFunction((id) => !!document.querySelector(`[data-note-lane="revoked"] [data-note-id="${id}"]`),
    rejectedDoing.id, { timeout: 8000 }).catch(() => {});
  const afterDoing = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  const doingRevoked = !afterDoing.doing.includes(`${rejectedDoing.id}.md`)
    && afterDoing.revoked.includes(`${rejectedDoing.id}.md`)
    && revokedCount(afterDoing.events) === 2 && afterDoing.reqs > beforeDoing.reqs
    && afterDoing.events.startsWith(beforeDoing.events);
  doingRevoked
    ? ok("ui.rejectedDoing.secondClickExecutes", "离开 doing/，原件进 revoked/，request.revoked=2，事件流只追加")
    : fail("ui.rejectedDoing.secondClickExecutes", `doing=${afterDoing.doing.join(",")} revoked=${afterDoing.revoked.join(",")} n=${revokedCount(afterDoing.events)} reqs=${afterDoing.reqs} resp=${JSON.stringify(revokeResponses).slice(0, 300)}`);
  const doingEv = eventsFor(afterDoing.events, rejectedDoing.id).find((e) => e.event === "request.revoked");
  const doingChain = eventsFor(afterDoing.events, rejectedDoing.id).map((e) => e.event);
  JSON.stringify(doingChain) === JSON.stringify(["request.created", "request.claimed", "request.rejected", "request.revoked"])
    ? ok("ui.rejectedDoing.auditChain", doingChain.join(" → "))
    : fail("ui.rejectedDoing.auditChain", doingChain.join(" → "));
  doingEv && doingEv.details.verified === false && doingEv.details.verify_reason === "invalidated_by_restart"
    && doingEv.details.authority_id === oldId && doingEv.details.from === "doing"
    && doingEv.details.claimed_by_actor === trusted.actor
    ? ok("ui.rejectedDoing.eventHonest", JSON.stringify({ verified: doingEv.details.verified, verify_reason: doingEv.details.verify_reason, from: doingEv.details.from }))
    : fail("ui.rejectedDoing.eventHonest", JSON.stringify(doingEv?.details ?? null));

  await expandRevokedLane(page); // g-673：确保 revoked 行处于展开态再计数（ui.finalBoard revokedRows===2）
  const visible2 = await page.evaluate(() => {
    const countEl = document.querySelector("[data-notes-revoked-count]");
    return {
      count: Number(countEl?.getAttribute("data-notes-revoked-count") ?? -1),
      todoRows: document.querySelectorAll('[data-note-lane="todo"] .dg-note-row').length,
      doingRows: document.querySelectorAll('[data-note-lane="doing"] .dg-note-row').length,
      revokedRows: document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length,
      revokedLaneRevokeButtons: document.querySelectorAll('[data-note-lane="revoked"] [data-note-revoke-start]').length,
      revokeErr: document.querySelector(".dg-notes-revoke-err")?.textContent ?? null,
    };
  });
  visible2.count === 2 && visible2.todoRows === 0 && visible2.doingRows === 0 && visible2.revokedRows === 2
    && visible2.revokedLaneRevokeButtons === 0 && !visible2.revokeErr
    ? ok("ui.finalBoard", JSON.stringify(visible2))
    : fail("ui.finalBoard", JSON.stringify(visible2));
  await page.screenshot({ path: join(outDir, "04-both-rejected-revoked.png") });

  errors.length ? fail("page.errors", errors.join(" | ").slice(0, 300)) : ok("page.errors", "无 pageerror");
} catch (e) {
  fail("render.exception", String(e?.message ?? e).slice(0, 400));
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
  await svc.close().catch(() => {});
  try { rmSync(base, { recursive: true, force: true }); } catch { /* 清理失败不影响证据 */ }
}
done(0);
