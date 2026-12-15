#!/usr/bin/env node
/**
 * g-673 **「已作废」泳道默认折叠 UI 真实渲染证据**（Playwright headless Chromium + 真实 `goal-graph serve`）。
 *
 * 验证负责人 2026-12-16 决定：只改前端，已作废泳道默认折叠、不直接显示条目行。
 *   ① 默认打开纸条面板：DOM 无 revoked 条目行，只保留带计数的可展开标识（「已作废 (2) · 展开」），
 *      顶部 `已作废: N` 计数行（`.dg-notes-revoked-count`）保持可见；
 *   ② 点击标识展开：出现原有只读条目（`data-note-lane="revoked"`、`data-note-revocation`、
 *      作废者/作废理由/原泳道/只读说明），展开后没有任何作废/归档按钮；
 *   ③ 再次点击收起：条目行从 DOM 消失，计数标识仍在；
 *   ④ 展开/收起是纯 UI 本地状态：切换前后 `events.jsonl` 与 `requests/` 文件树逐字节不变（不写事件/不改数据）；
 *   ⑤ 作废一张 todo 纸条后：计数与展开内容正确更新（2 → 3，新条目带原泳道 todo）。
 *
 * 用法：node scripts/g673-revoked-collapse-ui-check.mjs [--json]
 * 环境：DSH_GRAPH_RENDER_OUT=<截图目录>（默认仓库 tmp/g673-revoked-collapse-ui）
 * 退出码：0 = 全部断言通过；1 = 断言失败；2 = 环境不满足（缺 dist/lib、缺 playwright）。
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g673-revoked-collapse-ui"));
const jsonOnly = process.argv.includes("--json");
const evidence = { script: "g673-revoked-collapse-ui-check", checks: [], unverified: null };
const ok = (name, detail) => evidence.checks.push({ name, pass: true, detail });
const fail = (name, detail) => evidence.checks.push({ name, pass: false, detail });
function done(code) {
  const pass = code === 0 && evidence.checks.every((c) => c.pass);
  console.log("[evidence] " + JSON.stringify({ ...evidence, pass, failed: evidence.checks.filter((c) => !c.pass).map((c) => c.name) }));
  process.exit(code === 0 && !pass ? 1 : code);
}

for (const f of ["dist/lib/client.js", "dist/lib/client.css", "dist/lib/standalone.js", "dist/core/service/server.js"]) {
  if (!existsSync(join(repoRoot, f))) {
    evidence.unverified = `UI_UNVERIFIED: 缺 ${f}（独立看板静态资源/服务产物；先 bash scripts/build.sh）`;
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
const base = mkdtempSync(join(repoRoot, "tmp", "g673-revoked-collapse-ui-"));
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
const { issueBrowserLink } = await core("service/bootstrap.js");

init(graphRoot);
const GOAL = createGoal(graphRoot, { title: "g-673 已作废泳道折叠 UI 验证目标", version: "v-g673", actor: "ui-check" });
setCriteria(graphRoot, GOAL, ["g-673 已作废泳道默认折叠 UI 证据"], "ui-check");
reportSupervisorStatus(graphRoot, "g-673 折叠 UI 验证：主管在线状态汇报", "agent:ui-supervisor");

const svc = await startService({
  graphRoot: resolve(graphRoot), executionWorkspace: resolve(standaloneWorkspace), stateDir: resolve(stateDir),
  port: 0, allowWrite: true,
});
const loginUrl = issueBrowserLink(stateDir, Date.now()).replace("127.0.0.1", "localhost");
const channel = svc.requestChannel;
if (channel.shape !== "shared") throw new Error("作废要求共享权威：服务必须以 allowWrite 启动");
const FP = channel.rootFingerprint;
writeSupervisorSession(graphRoot, channel.authorityId, "ui-check");

const eventsText = () => readFileSync(join(graphRoot, "events.jsonl"), "utf8");
const revokedCount = (text) => (text.match(/"event":"request\.revoked"/g) ?? []).length;
/** `requests/` 文件树快照（相对路径 + 大小 + mtime）：用于证明展开/收起不改任何数据。 */
function requestsTreeSnapshot() {
  const out = [];
  const walk = (dir, rel) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p, `${rel}${name}/`);
      else out.push(`${rel}${name}:${st.size}:${st.mtimeMs}`);
    }
  };
  walk(join(graphRoot, "requests"), "requests/");
  return out;
}

// ── 前置数据：两张已作废纸条（已进 requests/revoked/）+ 一张待作废 todo 纸条 ──────────────
const auth = channel.authority;
const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
const mk = (reason) => auth.createRequest({ source: src, target: { goal: GOAL, action: "note", payload: {} }, reason }, FP);
const revokedA = mk("g-673 已作废纸条 A");
const revokedB = mk("g-673 已作废纸条 B");
const inFlight = mk("g-673 待作废排队纸条");
for (const [note, reason] of [[revokedA, "g673 seed A"], [revokedB, "g673 seed B"]]) {
  const r = auth.revokeRequest(note.id, "human:web", FP, reason);
  if (!r?.revoked) throw new Error(`前置作废失败：${JSON.stringify(r)}`);
}
const seededIds = [revokedA.id, revokedB.id].sort();

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

try {
  await page.goto(loginUrl);
  await page.waitForSelector("#app:not([hidden])", { timeout: 20000 });
  await page.waitForFunction(() => !!document.querySelector(".dg-notes-chip"), null, { timeout: 20000 });
  await page.click(".dg-notes-chip");
  await page.waitForSelector(".dg-notes-panel", { timeout: 8000 });

  // ── ① 默认打开：已作废泳道折叠（DOM 无 revoked 条目行），标识带计数；顶部计数行保留 ──
  const collapsed = await page.evaluate(() => {
    const countEl = document.querySelector("[data-notes-revoked-count]");
    const lane = document.querySelector('[data-note-lane="revoked"]');
    const toggle = document.querySelector("[data-notes-revoked-toggle]");
    const rect = (el) => { const r = el?.getBoundingClientRect?.(); return r ? { w: r.width, h: r.height } : null; };
    return {
      count: Number(countEl?.getAttribute("data-notes-revoked-count") ?? -1),
      countText: countEl?.textContent?.trim() ?? null,
      countRect: rect(countEl),
      laneExists: !!lane,
      laneExpandedAttr: lane?.getAttribute("data-notes-lane-expanded") ?? null,
      revokedRows: lane?.querySelectorAll(".dg-note-row").length ?? -1,
      revokedNoteEls: lane?.querySelectorAll("[data-note-id]").length ?? -1,
      revokedRowHtml: (lane?.querySelector(".dg-note-row")?.outerHTML ?? "").slice(0, 200),
      toggleExists: !!toggle,
      toggleText: toggle?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      toggleExpanded: toggle?.getAttribute("aria-expanded") ?? null,
      toggleRect: rect(toggle),
    };
  });
  collapsed.count === 2 && collapsed.laneExists && collapsed.laneExpandedAttr === "false"
    && collapsed.revokedRows === 0 && collapsed.revokedNoteEls === 0
    && collapsed.toggleExists && collapsed.toggleExpanded === "false"
    && /已作废 \(2\)/.test(collapsed.toggleText ?? "") && /展开/.test(collapsed.toggleText ?? "")
    && collapsed.countRect?.h > 0 && collapsed.toggleRect?.h > 0
    ? ok("ui.defaultCollapsed", JSON.stringify({ count: collapsed.count, countText: collapsed.countText, rows: collapsed.revokedRows, toggleText: collapsed.toggleText }))
    : fail("ui.defaultCollapsed", JSON.stringify(collapsed));
  await page.screenshot({ path: join(outDir, "01-default-collapsed.png") });

  // ── ④ 切换前快照：展开/收起不得写事件或改数据 ──────────────────────────────────────
  const dataBefore = { events: eventsText(), tree: requestsTreeSnapshot() };

  // ── ② 点击标识展开：原有条目与只读语义保留 ──────────────────────────────────────────
  await page.click("[data-notes-revoked-toggle]");
  await page.waitForFunction(() => document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length === 2, null, { timeout: 5000 }).catch(() => {});
  const expanded = await page.evaluate(() => {
    const lane = document.querySelector('[data-note-lane="revoked"]');
    const toggle = document.querySelector("[data-notes-revoked-toggle]");
    const rows = [...(lane?.querySelectorAll(".dg-note-row") ?? [])];
    return {
      laneExpandedAttr: lane?.getAttribute("data-notes-lane-expanded") ?? null,
      rowCount: rows.length,
      rowIds: rows.map((r) => r.getAttribute("data-note-id")).sort(),
      allHaveRevocation: rows.every((r) => !!r.querySelector("[data-note-revocation]")),
      revocationTexts: rows.map((r) => r.querySelector("[data-note-revocation]")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 260) ?? null),
      auditHints: rows.map((r) => r.querySelector("[data-note-revocation] div")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 160) ?? null),
      rowButtonCount: rows.reduce((n, r) => n + r.querySelectorAll("button").length, 0),
      revokeButtons: document.querySelectorAll('[data-note-lane="revoked"] [data-note-revoke-start]').length,
      archiveButtons: document.querySelectorAll('[data-note-lane="revoked"] [data-note-archive]').length,
      toggleExpanded: toggle?.getAttribute("aria-expanded") ?? null,
      toggleText: toggle?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      count: Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1),
    };
  });
  JSON.stringify(expanded.rowIds) === JSON.stringify(seededIds) && expanded.rowCount === 2
    && expanded.laneExpandedAttr === "true" && expanded.toggleExpanded === "true"
    && expanded.allHaveRevocation
    && expanded.revocationTexts.every((t) => /作废者: human:web/.test(t ?? "") && /作废理由: g673 seed [AB]/.test(t ?? "") && /原泳道: todo/.test(t ?? ""))
    && expanded.auditHints.every((t) => /作废不是删除/.test(t ?? ""))
    && expanded.rowButtonCount === 0 && expanded.revokeButtons === 0 && expanded.archiveButtons === 0
    && /收起/.test(expanded.toggleText ?? "") && expanded.count === 2
    ? ok("ui.expandedContent", JSON.stringify({ rows: expanded.rowIds, revocationTexts: expanded.revocationTexts, buttons: expanded.rowButtonCount, toggleText: expanded.toggleText }))
    : fail("ui.expandedContent", JSON.stringify(expanded));
  await page.screenshot({ path: join(outDir, "02-expanded.png") });

  // ── ③ 再次点击收起：条目行从 DOM 消失，标识与顶部计数仍在 ────────────────────────────
  await page.click("[data-notes-revoked-toggle]");
  await page.waitForFunction(() => document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length === 0, null, { timeout: 5000 }).catch(() => {});
  const recollapsed = await page.evaluate(() => {
    const lane = document.querySelector('[data-note-lane="revoked"]');
    const toggle = document.querySelector("[data-notes-revoked-toggle]");
    return {
      laneExpandedAttr: lane?.getAttribute("data-notes-lane-expanded") ?? null,
      revokedRows: lane?.querySelectorAll(".dg-note-row").length ?? -1,
      toggleExpanded: toggle?.getAttribute("aria-expanded") ?? null,
      toggleText: toggle?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      count: Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1),
    };
  });
  recollapsed.laneExpandedAttr === "false" && recollapsed.revokedRows === 0
    && recollapsed.toggleExpanded === "false" && /展开/.test(recollapsed.toggleText ?? "")
    && /已作废 \(2\)/.test(recollapsed.toggleText ?? "") && recollapsed.count === 2
    ? ok("ui.clickToCollapse", JSON.stringify(recollapsed))
    : fail("ui.clickToCollapse", JSON.stringify(recollapsed));
  await page.screenshot({ path: join(outDir, "03-collapsed-again.png") });

  const dataAfter = { events: eventsText(), tree: requestsTreeSnapshot() };
  dataAfter.events === dataBefore.events && JSON.stringify(dataAfter.tree) === JSON.stringify(dataBefore.tree)
    && revokedCount(dataAfter.events) === 2
    ? ok("ui.toggleNoSideEffects", `展开/收起前后 events.jsonl（${dataBefore.events.length} 字节）与 requests/ 文件树（${dataAfter.tree.length} 项）逐字节不变；request.revoked=2`)
    : fail("ui.toggleNoSideEffects", JSON.stringify({ eventsEqual: dataAfter.events === dataBefore.events, treeEqual: JSON.stringify(dataAfter.tree) === JSON.stringify(dataBefore.tree), revoked: revokedCount(dataAfter.events) }));

  // ── ⑤ 展开后作废一张 todo 纸条：计数与展开内容正确更新（2 → 3）────────────────────────
  await page.click("[data-notes-revoked-toggle]");
  await page.waitForFunction(() => document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length === 2, null, { timeout: 5000 }).catch(() => {});
  await page.click(`[data-note-revoke-start="${inFlight.id}"]`);
  await page.waitForFunction((id) => !!document.querySelector(`[data-note-lane="revoked"] [data-note-id="${id}"]`),
    inFlight.id, { timeout: 8000 }).catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length === 3, null, { timeout: 5000 }).catch(() => {});
  const afterRevoke = await page.evaluate((id) => {
    const lane = document.querySelector('[data-note-lane="revoked"]');
    const rows = [...(lane?.querySelectorAll(".dg-note-row") ?? [])];
    const row = lane?.querySelector(`[data-note-id="${id}"]`);
    const toggle = document.querySelector("[data-notes-revoked-toggle]");
    return {
      count: Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1),
      countText: document.querySelector("[data-notes-revoked-count]")?.textContent?.trim() ?? null,
      rowCount: rows.length,
      rowIds: rows.map((r) => r.getAttribute("data-note-id")).sort(),
      newRowExists: !!row,
      newRowText: row?.querySelector("[data-note-revocation]")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 260) ?? null,
      toggleText: toggle?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      toggleExpanded: toggle?.getAttribute("aria-expanded") ?? null,
      todoRows: document.querySelectorAll('[data-note-lane="todo"] .dg-note-row').length,
      revokedButtons: document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row button, [data-note-lane="revoked"] [data-note-revoke-start], [data-note-lane="revoked"] [data-note-archive]').length,
      revokeErr: document.querySelector(".dg-notes-revoke-err")?.textContent ?? null,
    };
  }, inFlight.id);
  afterRevoke.count === 3 && afterRevoke.rowCount === 3 && afterRevoke.newRowExists
    && afterRevoke.rowIds.includes(inFlight.id) && afterRevoke.todoRows === 0
    && /原泳道: todo/.test(afterRevoke.newRowText ?? "") && /已作废 \(3\)/.test(afterRevoke.toggleText ?? "")
    && afterRevoke.toggleExpanded === "true" && afterRevoke.revokedButtons === 0 && !afterRevoke.revokeErr
    && revokedCount(eventsText()) === 3
    ? ok("ui.revokeUpdatesExpanded", JSON.stringify({ count: afterRevoke.count, countText: afterRevoke.countText, rowCount: afterRevoke.rowCount, newRowText: afterRevoke.newRowText, toggleText: afterRevoke.toggleText }))
    : fail("ui.revokeUpdatesExpanded", JSON.stringify({ afterRevoke, revokedEvents: revokedCount(eventsText()) }));
  await page.screenshot({ path: join(outDir, "04-after-revoke-expanded.png") });

  // 作废后收起仍只隐藏条目行、保留新计数（防止刷新把展开态/计数弄乱）。
  await page.click("[data-notes-revoked-toggle]");
  await page.waitForFunction(() => document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length === 0, null, { timeout: 5000 }).catch(() => {});
  const finalCollapsed = await page.evaluate(() => ({
    count: Number(document.querySelector("[data-notes-revoked-count]")?.getAttribute("data-notes-revoked-count") ?? -1),
    revokedRows: document.querySelectorAll('[data-note-lane="revoked"] .dg-note-row').length,
    toggleText: document.querySelector("[data-notes-revoked-toggle]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
  }));
  finalCollapsed.count === 3 && finalCollapsed.revokedRows === 0 && /已作废 \(3\)/.test(finalCollapsed.toggleText ?? "")
    ? ok("ui.finalCollapsedState", JSON.stringify(finalCollapsed))
    : fail("ui.finalCollapsedState", JSON.stringify(finalCollapsed));
  await page.screenshot({ path: join(outDir, "05-final-collapsed.png") });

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
