#!/usr/bin/env node
/**
 * g-669 **作废 UI 真实渲染证据**（Playwright headless Chromium + 真实 `goal-graph serve`）。
 *
 * 针对负责人反馈「作废按钮点了有告警、但作废不生效」：用**外部存活权威**与**已停止权威**
 * 签署的在途 todo/doing 纸条，证明：
 *   ① 看板显示这些无法由当前权威验签的纸条，且给出作废入口；
 *   ② doing 仍须二步确认：第一次点击零请求、事件与磁盘零变化；第二次点击才执行；
 *   ③ 作废成功后看板刷新：纸条离开原泳道、进入只读 revoked 泳道、计数更新、不再显示作废按钮，
 *      且不出现「告警但无变化」；
 *   ④ 事件流如实记录 verified:false / verify_reason / authority_id（外部存活 = skipped_live_foreign_authority，
 *      已停止 = invalidated_by_restart），原件保留在 requests/revoked/；
 *   ⑤ 失败时显示真实原因（用已作废的过期行触发 already_revoked 提示）。
 *
 * 用法：node scripts/g669-revoke-foreign-ui-check.mjs [--json]
 * 环境：DSH_GRAPH_RENDER_OUT=<截图目录>（默认仓库 tmp/g669-revoke-ui）
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g669-revoke-ui"));
const jsonOnly = process.argv.includes("--json");
const evidence = { script: "g669-revoke-foreign-ui-check", checks: [], unverified: null };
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
const base = mkdtempSync(join(repoRoot, "tmp", "g669-revoke-ui-"));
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
const GOAL = createGoal(graphRoot, { title: "g-669 外部/已停权威作废 UI 验证目标", version: "v-g669", actor: "ui-check" });
setCriteria(graphRoot, GOAL, ["g-669 作废 UI 证据"], "ui-check");
reportSupervisorStatus(graphRoot, "g-669 作废 UI 验证：主管在线状态汇报", "agent:ui-supervisor");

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
function seedSigner(label, stop) {
  const signer = new RequestAuthority(graphRoot, "serve");
  const mk = (suffix) => signer.createRequest(
    { source: src, target: { goal: GOAL, action: "note", payload: {} }, reason: `${label} ${suffix}` }, FP);
  const todo = mk("todo");
  const doing = mk("doing");
  const claimed = signer.claimRequest(doing.id, trusted, FP);
  if (!claimed.claimed) throw new Error(`前置外部权威领用失败：${JSON.stringify(claimed)}`);
  if (stop) signer.close();
  return { signer, todo: todo.id, doing: doing.id };
}
const stopped = seedSigner("g669 UI 已停权威", true);
const live = seedSigner("g669 UI 存活外部权威", false);

// 同权威完成纸条（负向：done 泳道不得出现作废入口）。
const ownDone = channel.authority.createRequest(
  { source: src, target: { goal: GOAL, action: "note", payload: {} }, reason: "g669 UI done 已完成" }, FP);
if (!channel.authority.claimRequest(ownDone.id, trusted, FP).claimed) throw new Error("前置 done 领用失败");
if (!channel.authority.ackRequest(ownDone.id, trusted, { verdict: "accepted", note: "已完成" }, FP).acked) throw new Error("前置 done 结单失败");

// 失败展示用的纸条：先加载进看板，稍后经 HTTP 预先作废，再从过期 UI 点击触发 already_revoked。
const stale = live.signer.createRequest(
  { source: src, target: { goal: GOAL, action: "note", payload: {} }, reason: "g669 UI 过期待作废" }, FP);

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

  // ── ① 外部/已停权威纸条可见，且有作废入口；done 无作废入口 ─────────────────────────
  const entries = await page.evaluate(({ stoppedDoing, liveDoing, stoppedTodo, liveTodo, ownDoneId }) => ({
    doingStart: [...document.querySelectorAll('[data-note-lane="doing"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
    todoStart: [...document.querySelectorAll('[data-note-lane="todo"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
    doneRevoke: [...document.querySelectorAll('[data-note-lane="done"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
    doneRow: !!document.querySelector(`[data-note-lane="done"] [data-note-id="${ownDoneId}"]`),
    revokedCount: Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1),
  }), { stoppedDoing: stopped.doing, liveDoing: live.doing, stoppedTodo: stopped.todo, liveTodo: live.todo, ownDoneId: ownDone.id });
  entries.doingStart.includes(stopped.doing) && entries.doingStart.includes(live.doing)
    && entries.todoStart.includes(stopped.todo) && entries.todoStart.includes(live.todo)
    && entries.doneRevoke.length === 0 && entries.doneRow && entries.revokedCount === 0
    ? ok("ui.entries", JSON.stringify(entries))
    : fail("ui.entries", JSON.stringify(entries));
  await page.screenshot({ path: join(outDir, "01-entries.png") });

  // ── ② 已停权威 doing：首次点击零请求，第二次才作废成功并刷新看板 ────────────────────
  const beforeStopped = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  await page.click(`[data-note-revoke-start="${stopped.doing}"]`);
  await page.waitForTimeout(700);
  const afterFirst = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  const firstNoEffect = afterFirst.events === beforeStopped.events && afterFirst.doing.includes(`${stopped.doing}.md`)
    && !afterFirst.revoked.includes(`${stopped.doing}.md`) && afterFirst.reqs === beforeStopped.reqs;
  firstNoEffect
    ? ok("ui.stoppedDoing.firstClickNoEffect", "首次点击零请求、事件流逐字节不变、纸条仍在 doing/")
    : fail("ui.stoppedDoing.firstClickNoEffect", `reqs=${afterFirst.reqs} doing=${afterFirst.doing.join(",")}`);

  const confirmState = await page.evaluate((id) => {
    const box = document.querySelector(`[data-note-revoke="${id}"]`);
    return {
      text: box?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      hasConfirm: !!box?.querySelector("[data-note-revoke-confirm]"),
      stepping: box?.getAttribute("data-revoke-stepping") ?? null,
    };
  }, stopped.doing);
  confirmState.hasConfirm && /第 1 步，共 2 步/.test(confirmState.text)
    ? ok("ui.stoppedDoing.confirmShown", `stepping=${confirmState.stepping}`)
    : fail("ui.stoppedDoing.confirmShown", JSON.stringify(confirmState));
  await page.screenshot({ path: join(outDir, "02-stopped-doing-confirm.png") });

  await page.click(`[data-note-revoke-confirm="${stopped.doing}"]`);
  await expandRevokedLane(page); // g-673：默认折叠，先展开再等待/断言 revoked 行
  await page.waitForFunction((id) => !!document.querySelector(`[data-note-lane="revoked"] [data-note-id="${id}"]`),
    stopped.doing, { timeout: 8000 }).catch(() => {});
  const afterStopped = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  const stoppedRevokedOk = !afterStopped.doing.includes(`${stopped.doing}.md`)
    && afterStopped.revoked.includes(`${stopped.doing}.md`)
    && revokedCount(afterStopped.events) === 1 && afterStopped.reqs > beforeStopped.reqs
    && afterStopped.events.startsWith(beforeStopped.events);
  stoppedRevokedOk
    ? ok("ui.stoppedDoing.revoked", "离开 doing/，原件进 revoked/，request.revoked=1，事件流只追加")
    : fail("ui.stoppedDoing.revoked", `doing=${afterStopped.doing.join(",")} revoked=${afterStopped.revoked.join(",")} n=${revokedCount(afterStopped.events)} reqs=${afterStopped.reqs} resp=${JSON.stringify(revokeResponses).slice(0, 300)}`);
  const stoppedEv = eventsFor(afterStopped.events, stopped.doing).find((e) => e.event === "request.revoked");
  stoppedEv && stoppedEv.details.verified === false && stoppedEv.details.verify_reason === "invalidated_by_restart"
    && stoppedEv.details.authority_id === stopped.signer.id && stoppedEv.details.from === "doing"
    && stoppedEv.details.revoked_by === "human:web"
    ? ok("ui.stoppedDoing.eventHonest", JSON.stringify({ verified: stoppedEv.details.verified, verify_reason: stoppedEv.details.verify_reason, authority_id: stoppedEv.details.authority_id }))
    : fail("ui.stoppedDoing.eventHonest", JSON.stringify(stoppedEv?.details ?? null));

  const visible1 = await page.evaluate((id) => {
    const countEl = document.querySelector("[data-notes-revoked-count]");
    const row = document.querySelector(`[data-note-lane="revoked"] [data-note-id="${id}"]`);
    return {
      count: countEl?.getAttribute("data-notes-revoked-count") ?? null,
      rowExists: !!row,
      rowText: row?.textContent?.replace(/\s+/g, " ").trim().slice(0, 240) ?? null,
      doingHasId: !!document.querySelector(`[data-note-lane="doing"] [data-note-id="${id}"]`),
      doingHasRevoke: !!document.querySelector(`[data-note-lane="doing"] [data-note-revoke-start="${id}"]`),
      revokedRevokeButtons: document.querySelectorAll('[data-note-lane="revoked"] [data-note-revoke-start]').length,
      revokeErr: document.querySelector(".dg-notes-revoke-err")?.textContent ?? null,
    };
  }, stopped.doing);
  Number(visible1.count) === 1 && visible1.rowExists && !visible1.doingHasId && !visible1.doingHasRevoke
    && visible1.revokedRevokeButtons === 0 && !visible1.revokeErr
    ? ok("ui.stoppedDoing.boardRefreshed", `计数=${visible1.count}；revoked 行可见；doing 无该行/无按钮；无告警`)
    : fail("ui.stoppedDoing.boardRefreshed", JSON.stringify(visible1));
  await page.screenshot({ path: join(outDir, "03-stopped-doing-revoked.png") });

  // ── ③ 外部存活 doing：同样二步确认后作废，verify_reason=skipped_live_foreign_authority ──
  const beforeLive = { events: eventsText(), reqs: revokeRequests.length };
  await page.click(`[data-note-revoke-start="${live.doing}"]`);
  await page.waitForTimeout(600);
  const liveFirst = { events: eventsText(), reqs: revokeRequests.length };
  if (liveFirst.events === beforeLive.events && liveFirst.reqs === beforeLive.reqs) ok("ui.liveDoing.firstClickNoEffect", "首次点击零请求");
  else fail("ui.liveDoing.firstClickNoEffect", `reqs=${liveFirst.reqs}`);
  await page.click(`[data-note-revoke-confirm="${live.doing}"]`);
  await expandRevokedLane(page); // g-673：默认折叠，先展开再等待/断言 revoked 行
  await page.waitForFunction((id) => !!document.querySelector(`[data-note-lane="revoked"] [data-note-id="${id}"]`),
    live.doing, { timeout: 8000 }).catch(() => {});
  const afterLive = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  const liveEv = eventsFor(afterLive.events, live.doing).find((e) => e.event === "request.revoked");
  !afterLive.doing.includes(`${live.doing}.md`) && afterLive.revoked.includes(`${live.doing}.md`)
    && liveEv && liveEv.details.verified === false && liveEv.details.verify_reason === "skipped_live_foreign_authority"
    && liveEv.details.authority_id === live.signer.id
    ? ok("ui.liveDoing.revoked", JSON.stringify({ verified: liveEv.details.verified, verify_reason: liveEv.details.verify_reason }))
    : fail("ui.liveDoing.revoked", JSON.stringify({ revoked: afterLive.revoked, ev: liveEv?.details ?? null }));

  // ── ④ todo 单次确认：外部/已停 todo 点击即作废并进入 revoked 泳道 ────────────────
  for (const [label, id, signerId] of [
    ["stoppedTodo", stopped.todo, stopped.signer.id],
    ["liveTodo", live.todo, live.signer.id],
  ]) {
    const before = { todo: lanes("todo"), revoked: lanes("revoked"), reqs: revokeRequests.length };
    await page.click(`[data-note-revoke-start="${id}"]`);
    await expandRevokedLane(page); // g-673：默认折叠，先展开再等待/断言 revoked 行
    await page.waitForFunction((nid) => !!document.querySelector(`[data-note-lane="revoked"] [data-note-id="${nid}"]`),
      id, { timeout: 8000 }).catch(() => {});
    const after = { todo: lanes("todo"), revoked: lanes("revoked"), events: eventsText() };
    const ev = eventsFor(after.events, id).find((e) => e.event === "request.revoked");
    !after.todo.includes(`${id}.md`) && after.revoked.includes(`${id}.md`) && ev
      && ev.details.verified === false && ev.details.authority_id === signerId
      ? ok(`ui.${label}.singleConfirmRevoked`, JSON.stringify({ verify_reason: ev.details.verify_reason, from: ev.details.from }))
      : fail(`ui.${label}.singleConfirmRevoked`, JSON.stringify({ todo: after.todo, revoked: after.revoked, ev: ev?.details ?? null }));
  }
  await expandRevokedLane(page); // g-673：确保 revoked 行处于展开态再计数
  const visible4 = await page.evaluate(() => ({
    count: Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1),
    revokedRows: document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length,
    doingRows: document.querySelectorAll('[data-note-lane="doing"] .dg-note-row').length,
    todoRevokeIds: [...document.querySelectorAll('[data-note-lane="todo"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
    revokedRevokeButtons: document.querySelectorAll('[data-note-lane="revoked"] [data-note-revoke-start]').length,
  }));
  visible4.count === 4 && visible4.revokedRows === 4 && visible4.doingRows === 0
    && visible4.todoRevokeIds.length === 1 && visible4.todoRevokeIds[0] === stale.id
    && visible4.revokedRevokeButtons === 0
    ? ok("ui.finalCounts", JSON.stringify(visible4))
    : fail("ui.finalCounts", JSON.stringify(visible4));
  await page.screenshot({ path: join(outDir, "04-all-revoked.png") });

  // ── ⑤ 失败时如实显示真实原因：过期 UI 点击已作废纸条 → already_revoked ─────────────
  // 先经真实 HTTP 把 stale 作废（与之前 UI 请求同一 URL 形态），UI 尚未刷新仍显示按钮。
  const revokeUrl = revokeRequests[0];
  const pre = await page.evaluate(async ({ url, id, fp }) => {
    const r = await fetch(url, {
      method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [id], reason: "pre_revoke", expected_root_fingerprint: fp }),
    });
    return { status: r.status, body: await r.text() };
  }, { url: revokeUrl, id: stale.id, fp: FP });
  const preOk = pre.status === 200 && JSON.parse(pre.body).revoked?.[0] === stale.id;
  if (!preOk) fail("ui.failDisplay.pre", JSON.stringify(pre).slice(0, 300));
  else {
    // UI 上仍有过期行按钮；点击后服务端应回 skipped already_revoked，UI 显示真实原因。
    const staleBtn = `[data-note-revoke-start="${stale.id}"]`;
    const existsStale = await page.$(staleBtn);
    if (!existsStale) fail("ui.failDisplay.staleRow", "过期行按钮不在 DOM 中");
    else {
      await page.click(staleBtn);
      await page.waitForSelector(".dg-notes-revoke-err", { timeout: 5000 }).catch(() => {});
      const errText = await page.evaluate(() => document.querySelector(".dg-notes-revoke-err")?.textContent ?? null);
      errText && /already_revoked/.test(errText)
        ? ok("ui.failDisplay.realReason", errText.slice(0, 200))
        : fail("ui.failDisplay.realReason", String(errText));
      await page.screenshot({ path: join(outDir, "05-failure-reason.png") });
      await page.click(".dg-notes-refresh");
      await page.waitForTimeout(500);
    }
  }

  errors.length ? fail("page.errors", errors.join(" | ").slice(0, 300)) : ok("page.errors", "无 pageerror");
} catch (e) {
  fail("render.exception", String(e?.message ?? e).slice(0, 400));
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
  try { live.signer.close(); } catch { /* 已关闭则忽略 */ }
  await svc.close().catch(() => {});
  try { rmSync(base, { recursive: true, force: true }); } catch { /* 清理失败不影响证据 */ }
}
done(0);
