#!/usr/bin/env node
/**
 * g-674 **被拒 / 已被回收（rejected→gc_reclaimed 无文件、纯 rejected 无文件）纸条作废 UI 真实渲染证据**
 * （Playwright headless Chromium + 真实 `goal-graph serve`）。
 *
 * 复现负责人实测场景：旧权威签发 → 新权威判拒 invalidated_by_restart → 真实 `gcRequests()`
 * 以 `dead_authority_invalidated` 回收原件（无文件）。看板「被拒」桶卡片仍显示作废按钮，点击后必须：
 *   ① 作废成功（HTTP POST /requests/revoke），从「被拒」桶消失；
 *   ② 进入只读「已作废」桶，`counts.revoked` 增加；已作废泳道仍默认折叠（g-673 不回归），
 *      折叠态下顶部计数行与折叠标识都能直接看到新计数；
 *   ③ 事件链保留 created → rejected → gc_reclaimed 并追加 revoked（纯 rejected 为 created → rejected → revoked），
 *      如实标注 verified:false / verify_reason=file_missing / 原 authority；无文件时不移动/不产生任何文件；
 *   ④ 展开已作废泳道可看到两条只读条目（来自 gc_reclaimed / rejected），无任何作废/归档按钮。
 *
 * 用法：node scripts/g674-rejected-gc-revoke-ui-check.mjs [--json]
 * 环境：DSH_GRAPH_RENDER_OUT=<截图目录>（默认仓库 tmp/g674-rejected-gc-ui）
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g674-rejected-gc-ui"));
const jsonOnly = process.argv.includes("--json");
const evidence = { script: "g674-rejected-gc-revoke-ui-check", checks: [], unverified: null };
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
const base = mkdtempSync(join(repoRoot, "tmp", "g674-rejected-gc-ui-"));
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
const GOAL = createGoal(graphRoot, { title: "g-674 被拒/已回收纸条作废 UI 验证目标", version: "v-g674", actor: "ui-check" });
setCriteria(graphRoot, GOAL, ["g-674 被拒/已回收纸条作废 UI 证据"], "ui-check");
reportSupervisorStatus(graphRoot, "g-674 纸条作废 UI 验证：主管在线状态汇报", "agent:ui-supervisor");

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

// ── 前置：旧权威签发两张 todo 后停止；新权威判拒；一张真实 GC 回收（无文件）、一张删原件（纯 rejected 无文件）──
const old = new RequestAuthority(graphRoot, "serve");
const mk = (suffix) => old.createRequest(
  { source: src, target: { goal: GOAL, action: "note", payload: {} }, reason: `g674 UI ${suffix}` }, FP);
const gcNote = mk("重启判拒后被 GC 回收");
const pureNote = mk("纯 rejected 无文件");
const oldId = old.id;
old.close();

const listed = channel.authority.listVerifiedRequests(FP);
if (listed.diagnostics.invalidated_by_restart !== 2) throw new Error(`前置：判拒诊断异常 ${JSON.stringify(listed.diagnostics)}`);
if (!lanes("todo").includes(`${gcNote.id}.md`) || !lanes("todo").includes(`${pureNote.id}.md`)) {
  throw new Error("前置：判拒后文件必须仍留在 todo/");
}
// 纯 rejected 无文件：删原件，事件流只有 created → rejected。
rmSync(join(graphRoot, "requests", "todo", `${pureNote.id}.md`), { force: true });
// rejected→gc_reclaimed（无文件）：真实 gcRequests 在 2h 后回收（不修改任何产品时间逻辑）。
const OriginalNow = Date.now;
try {
  Date.now = () => OriginalNow() + 2 * 3600_000;
  const gc = channel.authority.gcRequests();
  if (!(gc.reclaimed >= 1)) throw new Error(`前置：真实 GC 必须回收（实得 ${JSON.stringify(gc)}）`);
} finally {
  Date.now = OriginalNow;
}
const preEvents = eventsText();
const gcChain = eventsFor(preEvents, gcNote.id).map((e) => e.event);
const pureChain = eventsFor(preEvents, pureNote.id).map((e) => e.event);
if (JSON.stringify(gcChain) !== JSON.stringify(["request.created", "request.rejected", "request.gc_reclaimed"])) {
  throw new Error(`前置：gc 纸条事件链异常：${gcChain.join(" → ")}`);
}
if (JSON.stringify(pureChain) !== JSON.stringify(["request.created", "request.rejected"])) {
  throw new Error(`前置：纯 rejected 纸条事件链异常：${pureChain.join(" → ")}`);
}
if (lanes("todo").length !== 0 || lanes("doing").length !== 0 || lanes("done").length !== 0) {
  throw new Error("前置：两张纸条都必须无文件");
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const revokeRequests = [];
page.on("request", (r) => { if (r.url().includes("/requests/revoke")) revokeRequests.push(r.url()); });

try {
  await page.goto(loginUrl);
  await page.waitForSelector("#app:not([hidden])", { timeout: 20000 });
  await page.waitForFunction(() => !!document.querySelector(".dg-notes-chip"), null, { timeout: 20000 });
  await page.click(".dg-notes-chip");
  await page.waitForSelector(".dg-notes-panel", { timeout: 8000 });

  // ── ① 作废前：两张都在「被拒」桶，带作废入口；已作废计数 0，已作废泳道默认折叠 ─────────
  const before = await page.evaluate(({ gcId, pureId }) => {
    const rejected = document.querySelector('[data-note-lane="rejected"]');
    const rowOf = (id) => rejected?.querySelector(`[data-note-id="${id}"]`);
    const revokedLane = document.querySelector('[data-note-lane="revoked"]');
    const countEl = document.querySelector("[data-notes-revoked-count]");
    return {
      rejectedRows: [...(rejected?.querySelectorAll(".dg-note-row") ?? [])].map((r) => r.getAttribute("data-note-id")).sort(),
      gcRevoke: !!rejected?.querySelector(`[data-note-revoke-start="${gcId}"]`),
      pureRevoke: !!rejected?.querySelector(`[data-note-revoke-start="${pureId}"]`),
      gcStep: rowOf(gcId)?.getAttribute("data-note-step") ?? null,
      gcRejection: rowOf(gcId)?.querySelector(".dg-note-rejection")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      pureRejection: rowOf(pureId)?.querySelector(".dg-note-rejection")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      revokedCount: Number(countEl?.getAttribute("data-notes-revoked-count") ?? -1),
      revokedLaneExpanded: revokedLane?.getAttribute("data-notes-lane-expanded") ?? null,
      revokedRows: revokedLane?.querySelectorAll(".dg-note-row").length ?? -1,
    };
  }, { gcId: gcNote.id, pureId: pureNote.id });
  JSON.stringify(before.rejectedRows) === JSON.stringify([gcNote.id, pureNote.id].sort())
    && before.gcRevoke && before.pureRevoke
    && before.gcStep === "gc_reclaimed"
    && /invalidated_by_restart/.test(before.gcRejection ?? "")
    && /invalidated_by_restart/.test(before.pureRejection ?? "")
    && before.revokedCount === 0 && before.revokedLaneExpanded === "false" && before.revokedRows === 0
    ? ok("ui.before.rejectedBucket", JSON.stringify({ rejectedRows: before.rejectedRows, gcStep: before.gcStep, gcRejection: before.gcRejection, revokedCount: before.revokedCount, revokedLaneExpanded: before.revokedLaneExpanded }))
    : fail("ui.before.rejectedBucket", JSON.stringify(before));
  await page.screenshot({ path: join(outDir, "01-before-rejected-bucket.png") });

  // ── ② 作废 gc_reclaimed 纸条：被拒桶消失、已作废计数增、泳道仍折叠（计数可见）──────────
  const reqsBefore = revokeRequests.length;
  await page.click(`[data-note-lane="rejected"] [data-note-revoke-start="${gcNote.id}"]`);
  await page.waitForFunction(() => Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1) === 1, null, { timeout: 8000 }).catch(() => {});
  const afterGc = await page.evaluate((id) => {
    const rejected = document.querySelector('[data-note-lane="rejected"]');
    const revokedLane = document.querySelector('[data-note-lane="revoked"]');
    const countEl = document.querySelector("[data-notes-revoked-count]");
    const toggle = document.querySelector("[data-notes-revoked-toggle]");
    const rect = countEl?.getBoundingClientRect?.();
    return {
      rejectedHasGc: !!rejected?.querySelector(`[data-note-id="${id}"]`),
      rejectedRows: [...(rejected?.querySelectorAll(".dg-note-row") ?? [])].map((r) => r.getAttribute("data-note-id")),
      countAttr: Number(countEl?.getAttribute("data-notes-revoked-count") ?? -1),
      countText: countEl?.textContent?.trim() ?? null,
      countVisible: !!rect && rect.width > 0 && rect.height > 0,
      revokedLaneExpanded: revokedLane?.getAttribute("data-notes-lane-expanded") ?? null,
      revokedRowsInDom: revokedLane?.querySelectorAll(".dg-note-row").length ?? -1,
      toggleText: toggle?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      revokeErr: document.querySelector(".dg-notes-revoke-err")?.textContent ?? null,
    };
  }, gcNote.id);
  afterGc.rejectedHasGc === false && afterGc.rejectedRows.length === 1
    && afterGc.countAttr === 1 && /已作废: 1/.test(afterGc.countText ?? "") && afterGc.countVisible
    && afterGc.revokedLaneExpanded === "false" && afterGc.revokedRowsInDom === 0
    && /已作废 \(1\)/.test(afterGc.toggleText ?? "") && !afterGc.revokeErr
    && revokeRequests.length > reqsBefore
    ? ok("ui.afterGc.rejectedGoneAndCountVisible", JSON.stringify({ countAttr: afterGc.countAttr, countText: afterGc.countText, rejectedRows: afterGc.rejectedRows, revokedLaneExpanded: afterGc.revokedLaneExpanded, toggleText: afterGc.toggleText }))
    : fail("ui.afterGc.rejectedGoneAndCountVisible", JSON.stringify({ ...afterGc, reqs: revokeRequests.length - reqsBefore }));
  const gcEv = eventsFor(eventsText(), gcNote.id).find((e) => e.event === "request.revoked");
  const gcAfterChain = eventsFor(eventsText(), gcNote.id).map((e) => e.event);
  JSON.stringify(gcAfterChain) === JSON.stringify(["request.created", "request.rejected", "request.gc_reclaimed", "request.revoked"])
    && gcEv?.details?.from === "gc_reclaimed" && gcEv?.details?.revoked_by === "human:web"
    && gcEv?.details?.verified === false && gcEv?.details?.verify_reason === "file_missing"
    && gcEv?.details?.authority_id === oldId && gcEv?.details?.authority_kind === "serve"
    && gcEv?.details?.revoked_to === undefined
    ? ok("ui.afterGc.auditHonest", JSON.stringify({ chain: gcAfterChain, from: gcEv?.details?.from, verified: gcEv?.details?.verified, verify_reason: gcEv?.details?.verify_reason, authority_id: gcEv?.details?.authority_id }))
    : fail("ui.afterGc.auditHonest", JSON.stringify({ chain: gcAfterChain, details: gcEv?.details ?? null }));
  await page.screenshot({ path: join(outDir, "02-after-gc-revoke-collapsed.png") });

  // ── ③ 作废纯 rejected 纸条：被拒桶清空、计数 2、折叠态仍可见计数 ─────────────────────
  await page.click(`[data-note-lane="rejected"] [data-note-revoke-start="${pureNote.id}"]`);
  await page.waitForFunction(() => Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1) === 2, null, { timeout: 8000 }).catch(() => {});
  const afterPure = await page.evaluate(() => {
    const rejected = document.querySelector('[data-note-lane="rejected"]');
    const revokedLane = document.querySelector('[data-note-lane="revoked"]');
    const countEl = document.querySelector("[data-notes-revoked-count]");
    const toggle = document.querySelector("[data-notes-revoked-toggle]");
    return {
      rejectedRows: rejected?.querySelectorAll(".dg-note-row").length ?? -1,
      rejectedRevokeButtons: rejected?.querySelectorAll("[data-note-revoke-start]").length ?? -1,
      countAttr: Number(countEl?.getAttribute("data-notes-revoked-count") ?? -1),
      countText: countEl?.textContent?.trim() ?? null,
      revokedLaneExpanded: revokedLane?.getAttribute("data-notes-lane-expanded") ?? null,
      revokedRowsInDom: revokedLane?.querySelectorAll(".dg-note-row").length ?? -1,
      toggleText: toggle?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      revokeErr: document.querySelector(".dg-notes-revoke-err")?.textContent ?? null,
    };
  });
  afterPure.rejectedRows === 0 && afterPure.rejectedRevokeButtons === 0
    && afterPure.countAttr === 2 && /已作废: 2/.test(afterPure.countText ?? "")
    && afterPure.revokedLaneExpanded === "false" && afterPure.revokedRowsInDom === 0
    && /已作废 \(2\)/.test(afterPure.toggleText ?? "") && !afterPure.revokeErr
    ? ok("ui.afterPure.rejectedEmptyAndCountVisibleCollapsed", JSON.stringify({ countAttr: afterPure.countAttr, countText: afterPure.countText, rejectedRows: afterPure.rejectedRows, revokedLaneExpanded: afterPure.revokedLaneExpanded, toggleText: afterPure.toggleText }))
    : fail("ui.afterPure.rejectedEmptyAndCountVisibleCollapsed", JSON.stringify(afterPure));
  const pureEv = eventsFor(eventsText(), pureNote.id).find((e) => e.event === "request.revoked");
  const pureAfterChain = eventsFor(eventsText(), pureNote.id).map((e) => e.event);
  JSON.stringify(pureAfterChain) === JSON.stringify(["request.created", "request.rejected", "request.revoked"])
    && pureEv?.details?.from === "rejected" && pureEv?.details?.verified === false
    && pureEv?.details?.verify_reason === "file_missing"
    && pureEv?.details?.revoked_to === undefined
    ? ok("ui.afterPure.auditHonest", JSON.stringify({ chain: pureAfterChain, from: pureEv?.details?.from, verified: pureEv?.details?.verified, verify_reason: pureEv?.details?.verify_reason }))
    : fail("ui.afterPure.auditHonest", JSON.stringify({ chain: pureAfterChain, details: pureEv?.details ?? null }));

  // 无文件 ⇒ 不移动/不产生任何文件；events.jsonl 只追加。
  const finalEvents = eventsText();
  lanes("todo").length === 0 && lanes("doing").length === 0 && lanes("done").length === 0 && lanes("revoked").length === 0
    && finalEvents.startsWith(preEvents) && revokedCount(finalEvents) === 2
    ? ok("ui.filesAndEvents", `无文件作废零文件移动（requests/revoked/ 仍为空）；events.jsonl 只追加（${preEvents.length} → ${finalEvents.length} 字节）；request.revoked=2`)
    : fail("ui.filesAndEvents", JSON.stringify({ todo: lanes("todo"), doing: lanes("doing"), done: lanes("done"), revoked: lanes("revoked"), prefix: finalEvents.startsWith(preEvents), n: revokedCount(finalEvents) }));
  await page.screenshot({ path: join(outDir, "03-after-both-revoked-collapsed.png") });

  // ── ④ 展开已作废泳道：两条只读条目可见（from=gc_reclaimed / rejected），无作废/归档按钮 ─
  await page.click("[data-notes-revoked-toggle]");
  await page.waitForFunction(() => document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length === 2, null, { timeout: 5000 }).catch(() => {});
  const expanded = await page.evaluate(() => {
    const lane = document.querySelector('[data-note-lane="revoked"]');
    const rows = [...(lane?.querySelectorAll(".dg-note-row") ?? [])];
    return {
      expanded: lane?.getAttribute("data-notes-lane-expanded") ?? null,
      rowIds: rows.map((r) => r.getAttribute("data-note-id")).sort(),
      revocations: rows.map((r) => r.querySelector("[data-note-revocation]")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 300) ?? null),
      buttons: rows.reduce((n, r) => n + r.querySelectorAll("button").length, 0),
      revokeButtons: lane?.querySelectorAll("[data-note-revoke-start]").length ?? -1,
      archiveButtons: lane?.querySelectorAll("[data-note-archive]").length ?? -1,
      count: Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1),
    };
  });
  JSON.stringify(expanded.rowIds) === JSON.stringify([gcNote.id, pureNote.id].sort())
    && expanded.expanded === "true"
    && expanded.revocations.some((t) => /原泳道: gc_reclaimed/.test(t ?? ""))
    && expanded.revocations.some((t) => /原泳道: rejected/.test(t ?? ""))
    && expanded.buttons === 0 && expanded.revokeButtons === 0 && expanded.archiveButtons === 0
    && expanded.count === 2
    ? ok("ui.expanded.revokedReadonly", JSON.stringify({ rowIds: expanded.rowIds, revocations: expanded.revocations, buttons: expanded.buttons, count: expanded.count }))
    : fail("ui.expanded.revokedReadonly", JSON.stringify(expanded));
  await page.screenshot({ path: join(outDir, "04-expanded-revoked-readonly.png") });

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
