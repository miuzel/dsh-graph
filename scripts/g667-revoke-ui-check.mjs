#!/usr/bin/env node
/**
 * g-667 追加（负责人 2026-12-15，范围 B）**作废 UI 真实渲染证据**脚本。
 *
 * 用**真实浏览器**（Playwright headless Chromium）+ **真实 `goal-graph serve`** 证明：
 *
 *   ① 三类入口齐备：`done/` 归档、`todo/` 作废、`doing/` 作废（DOM 断言）；
 *   ② `doing/` **多重确认**「首次点击不生效、完成全部确认后才执行」——这是本需求的核心，
 *      判据不是「代码里有按钮」，而是：点第 1 次后**磁盘/事件流零变化且未发请求**、
 *      界面出现风险文案；点第 2 次后**真的**落 `request.revoked` 且原件进 `requests/revoked/`；
 *   ③ 风险文案点名**谁领用的**（`该纸条已被 <actor> 领用，作废将强行中断`）；
 *   ④ 作废后不静默消失：看板出现「已作废 N 条」计数与「已作废」泳道，含作废者/理由/原泳道；
 *   ⑤ 作废是**只追加**：`events.jsonl` 作废前的字节仍是作废后的前缀。
 *
 * ── 前置数据（为什么这样造）──────────────────────────────────────────────────────
 * 独立看板的真实形态：纸条由 `human:web` 写入，签署者是**服务启动期登记的共享权威**（kind=serve）。
 * 作废的 `#verify` 会拒绝「非本权威签署」的纸条（`skipped_live_foreign_authority`，多权威隔离语义）；
 * 而 `serve` 形态的 `#consume` 只认 `trusted-local-bearer` + `mcp:local-service`（HTTP 看板不得冒充
 * 主管身份）。因此「已领用（doing）/ 已完成（done）」两张前置纸条**由同一权威签署**，并按事件契约
 * （`request.claimed` / `request.acked` + 文件移动）如实造出 —— 这就是生产里主管工具做的那两步。
 * 本脚本**不注入任何 workspace**（服务不接受浏览器传来的 root，页面默认 `"standalone"` 即真实形态）。
 *
 * 用法：node scripts/g667-revoke-ui-check.mjs [--json]
 *   环境：DSH_GRAPH_RENDER_OUT=<截图落点目录>（默认仓库 tmp/g667-revoke-ui）
 * 退出码：0 = 全部断言通过；1 = 断言失败；2 = 环境不满足（缺 dist/lib、缺 playwright）。
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g667-revoke-ui"));
const jsonOnly = process.argv.includes("--json");
const evidence = { script: "g667-revoke-ui-check", checks: [], unverified: null };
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

// ── 隔离实例：全部产物在仓库 tmp/ 内（判据 13）────────────────────────────────────────────────
mkdirSync(outDir, { recursive: true });
mkdirSync(join(repoRoot, "tmp"), { recursive: true });
const base = mkdtempSync(join(repoRoot, "tmp", "g667-revoke-ui-"));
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
const { appendEvent } = await core("events.js");
const { startService } = await core("service/server.js");

init(graphRoot);
const GOAL = createGoal(graphRoot, { title: "g-667 作废 UI 验证目标", version: "v-revoke", actor: "ui-check" });
setCriteria(graphRoot, GOAL, ["作废 UI 证据"], "ui-check");
reportSupervisorStatus(graphRoot, "作废 UI 验证：主管在线状态汇报", "agent:ui-supervisor");

const lanes = (lane) => {
  const dir = join(graphRoot, "requests", lane);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
};
const eventsText = () => readFileSync(join(graphRoot, "events.jsonl"), "utf8");
const revokedCount = (text) => (text.match(/"event":"request\.revoked"/g) ?? []).length;
const eventsFor = (text, id) => text.split("\n").filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((e) => e && e.details?.request_id === id);

const svc = await startService({ graphRoot: resolve(graphRoot), executionWorkspace: resolve(standaloneWorkspace), stateDir: resolve(stateDir), port: 0, allowWrite: true });
const { issueBrowserLink } = await core("service/bootstrap.js");
const loginUrl = issueBrowserLink(stateDir, Date.now()).replace("127.0.0.1", "localhost");

const channel = svc.requestChannel;
if (channel.shape !== "shared") throw new Error("作废要求共享权威：服务必须以 allowWrite 启动");
// 服务权威 = 这一 root 的主管会话（`#consume` 与 UI 的「谁领用」都从这里取身份）。
writeSupervisorSession(graphRoot, channel.authorityId, "ui-check");

/** 造三张真实纸条：todo（排队）、doing（已领用）、done（已完成）。见文件头「前置数据」。 */
function seed() {
  const auth = channel.authority;
  const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
  const fp = auth.rootFingerprint;
  const mk = (reason) => auth.createRequest({ source: src, target: { goal: GOAL, action: "note", payload: {} }, reason }, fp);
  const todo = mk("UI 证据：排队中的写错纸条");
  const doing = mk("UI 证据：已领用但卡死的纸条");
  const doneNote = mk("UI 证据：已完成的纸条");
  const supSession = readFileSync(join(graphRoot, "project.yaml"), "utf8").match(/^\s*session:\s*(\S+)/m)?.[1] ?? auth.id;
  const now = () => new Date().toISOString();
  const claim = (id) => {
    appendEvent(graphRoot, { event: "request.claimed", actor: `agent:${supSession}`, ts: now(), details: {
      request_id: id, claim_tx_id: randomBytes(8).toString("hex"), claimed_by_actor: `agent:${supSession}`,
      claimed_by_session: supSession, verified: true, auth_basis: "dsh-session-bound" } });
    renameSync(join(graphRoot, "requests", "todo", `${id}.md`), join(graphRoot, "requests", "doing", `${id}.md`));
  };
  claim(doing.id);
  claim(doneNote.id);
  appendEvent(graphRoot, { event: "request.acked", actor: `agent:${supSession}`, ts: now(), details: {
    request_id: doneNote.id, verdict: "accepted", note: "已完成", acked_by_actor: `agent:${supSession}`,
    acked_by_session: supSession, verified: true, auth_basis: "dsh-session-bound" } });
  renameSync(join(graphRoot, "requests", "doing", `${doneNote.id}.md`), join(graphRoot, "requests", "done", `${doneNote.id}.md`));
  return { todo: todo.id, doing: doing.id, done: doneNote.id, claimedBy: { actor: `agent:${supSession}`, session_id: supSession } };
}
const seeded = seed();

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

  // ── ① 三类入口齐备 ────────────────────────────────────────────────────────────────
  //   g-678：归档/作废入口**只剩**本面板这一条通道（卡片快捷按钮与手动新建表单已删），
  //   故这里同时坐实「删得干净」：面板内没有新建表单、卡片上没有两枚快捷按钮。
  const entries = await page.evaluate(() => ({
    archiveSingle: [...document.querySelectorAll("[data-note-archive-kind='single']")].length,
    archiveAll: !!document.querySelector(".dg-notes-archive-all"),
    revokeTodo: [...document.querySelectorAll('[data-note-lane="todo"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
    revokeDoing: [...document.querySelectorAll('[data-note-lane="doing"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
    revokeDone: [...document.querySelectorAll('[data-note-lane="done"] [data-note-revoke-start]')].length,
    revokeRevokedLane: [...document.querySelectorAll('[data-note-lane="revoked"] [data-note-revoke-start]')].length,
    // g-678：已删除的控件必须一个都不在
    removedForms: document.querySelectorAll(".dg-notes-panel [data-note-form], .dg-notes-panel .dg-note-create, .dg-notes-panel .dg-note-submit, .dg-notes-panel select, .dg-notes-panel textarea").length,
    removedQuick: document.querySelectorAll(".dg-quick-actions, .dg-quick-polish, .dg-quick-dispatch").length,
  }));
  entries.archiveSingle >= 1 && entries.archiveAll && entries.revokeTodo.includes(seeded.todo) && entries.revokeDoing.includes(seeded.doing)
    && entries.revokeDone === 0 && entries.revokeRevokedLane === 0
    ? ok("ui.entries.threeKinds", JSON.stringify(entries))
    : fail("ui.entries.threeKinds", JSON.stringify(entries));
  entries.removedForms === 0 && entries.removedQuick === 0
    ? ok("ui.g678.removedControls", `forms=${entries.removedForms}; quick=${entries.removedQuick}`)
    : fail("ui.g678.removedControls", JSON.stringify(entries));
  await page.screenshot({ path: join(outDir, "01-entries.png") });

  // ── ② doing/ 多重确认：第一次点击**不得**生效 ─────────────────────────────────────
  const before = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  await page.click(`[data-note-revoke-start="${seeded.doing}"]`);
  await page.waitForTimeout(600);
  const afterFirst = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  const firstNoEffect = afterFirst.events === before.events && revokedCount(afterFirst.events) === 0
    && afterFirst.doing.includes(`${seeded.doing}.md`) && afterFirst.reqs === before.reqs;
  firstNoEffect
    ? ok("ui.doing.firstClickNoEffect", `doing 仍在 doing/；request.revoked=0；未发出 /revoke 请求（事件流 ${before.events.length}→${afterFirst.events.length} 字节，逐字节相同）`)
    : fail("ui.doing.firstClickNoEffect", `doing=${afterFirst.doing.join(",")} revoked=${revokedCount(afterFirst.events)} reqs=${afterFirst.reqs}`);

  const confirmState = await page.evaluate((id) => {
    const box = document.querySelector(`[data-note-revoke="${id}"]`);
    const risk = box?.querySelector("[data-revoke-risk]");
    return {
      text: box?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      risk: risk?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      stepping: box?.getAttribute("data-revoke-stepping") ?? null,
      hasConfirm: !!box?.querySelector("[data-note-revoke-confirm]"),
      hasStart: !!box?.querySelector("[data-note-revoke-start]"),
    };
  }, seeded.doing);
  confirmState.hasConfirm && !confirmState.hasStart
    ? ok("ui.doing.confirmShown", `stepping=${confirmState.stepping}；确认按钮出现、起始按钮消失`)
    : fail("ui.doing.confirmShown", JSON.stringify(confirmState));
  confirmState.risk && confirmState.risk.includes(seeded.claimedBy.actor) && /领用/.test(confirmState.risk) && /强行中断/.test(confirmState.risk)
    ? ok("ui.doing.riskText", confirmState.risk.slice(0, 200))
    : fail("ui.doing.riskText", `risk=${confirmState.risk}; 期望包含 ${seeded.claimedBy.actor}`);
  /第 1 步，共 2 步/.test(confirmState.text)
    ? ok("ui.doing.stepShown", "显示「第 1 步，共 2 步」")
    : fail("ui.doing.stepShown", confirmState.text.slice(0, 200));
  await page.screenshot({ path: join(outDir, "02-doing-confirm-step1.png") });

  // ── ③ 完成全部确认后才执行 ────────────────────────────────────────────────────────
  await page.click(`[data-note-revoke-confirm="${seeded.doing}"]`);
  await page.waitForTimeout(1800);
  const afterSecond = { doing: lanes("doing"), revoked: lanes("revoked"), events: eventsText(), reqs: revokeRequests.length };
  const secondWorked = !afterSecond.doing.includes(`${seeded.doing}.md`)
    && afterSecond.revoked.includes(`${seeded.doing}.md`) && revokedCount(afterSecond.events) === 1
    && afterSecond.reqs > before.reqs && afterSecond.events.startsWith(before.events);
  secondWorked
    ? ok("ui.doing.secondClickExecutes", "doing 离开 doing/；原件进 requests/revoked/；request.revoked=1；POST /requests/revoke 已发出；事件流前缀未变（只追加）")
    : fail("ui.doing.secondClickExecutes", `doing=${afterSecond.doing.join(",")} revoked=${afterSecond.revoked.join(",")} n=${revokedCount(afterSecond.events)} reqs=${afterSecond.reqs} prefix=${afterSecond.events.startsWith(before.events)} resp=${JSON.stringify(revokeResponses).slice(0, 300)}`);

  const chain = eventsFor(afterSecond.events, seeded.doing).map((e) => e.event);
  JSON.stringify(chain) === JSON.stringify(["request.created", "request.claimed", "request.revoked"])
    ? ok("ui.doing.auditChain", chain.join(" → "))
    : fail("ui.doing.auditChain", chain.join(" → "));
  const revEvent = eventsFor(afterSecond.events, seeded.doing).find((e) => e.event === "request.revoked");
  revEvent && revEvent.details.from === "doing" && revEvent.details.reason && revEvent.details.revoked_by
    ? ok("ui.doing.eventFields", JSON.stringify({ from: revEvent.details.from, by: revEvent.details.revoked_by, reason: revEvent.details.reason, to: revEvent.details.revoked_to }))
    : fail("ui.doing.eventFields", JSON.stringify(revEvent?.details ?? null));

  // ── ④ 作废态可见：计数 + 「已作废」泳道（不静默消失）──────────────────────────────
  await page.waitForTimeout(900);
  await expandRevokedLane(page); // g-673：已作废泳道默认折叠，先展开再断言行内容
  const visible = await page.evaluate((id) => {
    const countEl = document.querySelector("[data-notes-revoked-count]");
    const lane = document.querySelector('[data-note-lane="revoked"]');
    const row = lane?.querySelector(`[data-note-id="${id}"]`);
    return {
      count: countEl?.getAttribute("data-notes-revoked-count") ?? null,
      countText: countEl?.textContent ?? null,
      laneRows: lane?.querySelectorAll(".dg-note-row").length ?? 0,
      rowText: row?.textContent?.replace(/\s+/g, " ").trim().slice(0, 220) ?? null,
      // 逐项断言（不要在截断字符串上匹配：作废者/理由/原泳道排在行尾，截断会假红）。
      hasRevocation: !!row?.querySelector("[data-note-revocation]"),
      revocationText: row?.querySelector("[data-note-revocation]")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 220) ?? null,
      doingRows: document.querySelectorAll('[data-note-lane="doing"] .dg-note-row').length,
      revokedLaneRevokeButtons: [...document.querySelectorAll('[data-note-lane="revoked"] [data-note-revoke-start]')].map((b) => b.getAttribute("data-note-revoke-start")),
      revokedLaneBtnCount: document.querySelectorAll('[data-note-lane="revoked"] button').length,
      /** 该按钮所在行的 data-note-id / data-note-step（判定它是否真属于 revoked 泳道的那一行）。 */
      rowHtml: (document.querySelector('[data-note-lane="revoked"] .dg-note-row')?.innerHTML ?? "").slice(-700),
      /** 页面上「作废」按钮的全部归属（行 id / 该行 step / 所在泳道）。 */
      allRevokeButtons: [...document.querySelectorAll('[data-note-revoke-start]')].map((b) => {
        const row = b.closest('.dg-note-row');
        return { btn: b.getAttribute('data-note-revoke-start'), rowId: row?.getAttribute('data-note-id') ?? null,
          rowStep: row?.getAttribute('data-note-step') ?? null, lane: b.closest('[data-note-lane]')?.getAttribute('data-note-lane') ?? null };
      }),
      targetId: id,
      rowAttrs: [...(document.querySelector('[data-note-lane="revoked"] .dg-note-row')?.attributes ?? [])].map((a) => `${a.name}=${a.value}`),
      offender: (() => {
        const b = document.querySelector('[data-note-lane="revoked"] [data-note-revoke-start]');
        const row = b?.closest(".dg-note-row");
        const laneEl = b?.closest("[data-note-lane]");
        return b ? { rowId: row?.getAttribute("data-note-id") ?? null, rowStep: row?.getAttribute("data-note-step") ?? null,
          laneAttr: laneEl?.getAttribute("data-note-lane") ?? null, laneClass: laneEl?.className ?? null,
          sameRowAsTarget: row?.getAttribute("data-note-id") === id } : null;
      })(),
    };
  }, seeded.doing);
  Number(visible.count) === 1 && visible.laneRows === 1 && visible.doingRows === 0
    ? ok("ui.revoked.visible", `计数=${visible.countText}；revoked 泳道 ${visible.laneRows} 条；doing 泳道为空`)
    : fail("ui.revoked.visible", JSON.stringify(visible));
  visible.revokedLaneRevokeButtons.length === 0
    ? ok("ui.revoked.noRevokeOnRevoked", `已作废泳道不提供作废入口（按钮数=${visible.revokedLaneBtnCount}）`)
    : fail("ui.revoked.noRevokeOnRevoked", JSON.stringify({ buttons: visible.revokedLaneRevokeButtons, all: visible.allRevokeButtons, target: visible.targetId }));
  const detailOk = !!visible.revocationText
    && /作废者: human:web/.test(visible.revocationText)
    && /作废理由: manual_revoke_doing/.test(visible.revocationText)
    && /原泳道: doing/.test(visible.revocationText);
  detailOk
    ? ok("ui.revoked.rowDetail", visible.revocationText)
    : fail("ui.revoked.rowDetail", JSON.stringify({ hasRevocation: visible.hasRevocation, text: visible.revocationText }));
  if (process.env.G667_UI_DEBUG === "1") {
    const dump = await page.evaluate(() => [...document.querySelectorAll('[data-note-lane="revoked"], [data-note-lane="doing"]')].map((l) => ({
      lane: l.getAttribute("data-note-lane"),
      rows: [...l.querySelectorAll(".dg-note-row")].map((r) => ({ id: r.getAttribute("data-note-id"), step: r.getAttribute("data-note-step"),
        revokeLanes: [...r.querySelectorAll("[data-revoke-lane]")].map((x) => x.getAttribute("data-revoke-lane")),
        parentIsLane: r.parentElement?.getAttribute?.("data-note-lane") ?? r.parentElement?.className })) })));
    console.error("[dbg] lanes:", JSON.stringify(dump));
    const payload = await page.evaluate(async () => (await fetch("/api/dsh-graph", { credentials: "same-origin" })).json());
    console.error("[dbg] notes:", JSON.stringify({ todo: (payload.notes?.todo ?? []).map((n) => [n.id, n.lane, n.step]),
      doing: (payload.notes?.doing ?? []).map((n) => [n.id, n.lane, n.step]), revoked: (payload.notes?.revoked ?? []).map((n) => [n.id, n.lane, n.step]) }));
  }
  await page.screenshot({ path: join(outDir, "03-revoked-visible.png") });

  // ── ⑤ todo/ 单次确认即作废 ────────────────────────────────────────────────────────
  await page.click(`[data-note-revoke-start="${seeded.todo}"]`);
  await page.waitForTimeout(1500);
  const afterTodo = { todo: lanes("todo"), revoked: lanes("revoked"), n: revokedCount(eventsText()) };
  !afterTodo.todo.includes(`${seeded.todo}.md`) && afterTodo.revoked.includes(`${seeded.todo}.md`) && afterTodo.n === 2
    ? ok("ui.todo.singleConfirm", `todo/ 单次点击即作废（request.revoked=${afterTodo.n}；原件进 requests/revoked/）`)
    : fail("ui.todo.singleConfirm", JSON.stringify(afterTodo));
  await page.screenshot({ path: join(outDir, "04-todo-revoked.png") });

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
