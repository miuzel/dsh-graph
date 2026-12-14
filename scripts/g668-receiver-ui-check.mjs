#!/usr/bin/env node
/**
 * g-668 渲染证据脚本：**同一块看板、同一个页面**上验证「接收方两态」的 UI 提示。
 *
 * 判据对应：
 *  · ④ UI 必须如实区分两态：无接收方 ⇒「纸条会存下来，但当前没有在线接收方——请到 TUI 里提醒主管提取」；
 *       有接收方 ⇒ 正常「有在线接收方」提示。**不得**让用户误以为已实时送达。
 *  · ⑥ 接收方登记保留但不作门禁：两态下写纸条都必须成功落盘。
 *
 * 为什么同页面两次观察而不是两个实例：这样「只因租约变化而文案切换」才是真证据，
 * 排除了「两个不同服务各自的行为」。切换方式是在**真实服务进程**里登记/释放一条同源
 * `http-mcp` 租约（生产里由 MCP 心跳完成），随后刷新页面重取只读诊断。
 *
 * 用法：node scripts/g668-receiver-ui-check.mjs [--json]
 * 退出码：0 通过；1 断言失败；2 环境不满足（缺 dist/lib、缺 playwright）。
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g668-render"));
const jsonOnly = process.argv.includes("--json");

const evidence = { script: "g668-receiver-ui-check", checks: [], unverified: null };
const ok = (name, detail) => evidence.checks.push({ name, pass: true, detail });
const fail = (name, detail) => evidence.checks.push({ name, pass: false, detail });
function done(code) {
  const pass = code === 0 && evidence.checks.every((c) => c.pass);
  console.log("[evidence] " + JSON.stringify({ ...evidence, pass, failed: evidence.checks.filter((c) => !c.pass).map((c) => c.name) }));
  process.exit(code === 0 && !pass ? 1 : code);
}

for (const f of ["dist/lib/client.js", "dist/lib/client.css", "dist/lib/standalone.js"]) {
  if (!existsSync(join(repoRoot, f))) {
    evidence.unverified = `UI_UNVERIFIED: 缺 ${f}（先跑 bash scripts/build.sh）`;
    if (!jsonOnly) console.error(evidence.unverified);
    done(2);
  }
}
let chromium;
try { ({ chromium } = await import("playwright")); } catch {
  evidence.unverified = "UI_UNVERIFIED: 未安装 playwright";
  done(2);
}

mkdirSync(outDir, { recursive: true });
mkdirSync(join(repoRoot, "tmp"), { recursive: true });
const base = mkdtempSync(join(repoRoot, "tmp", "g668-render-"));
const standaloneWorkspace = join(base, "standalone");
const graphRoot = join(base, "board", ".dsh-graph");
const stateDir = join(base, "state");
mkdirSync(standaloneWorkspace, { recursive: true });
mkdirSync(join(base, "board"), { recursive: true });
mkdirSync(stateDir, { recursive: true });
for (const d of [base, stateDir]) { try { chmodSync(d, 0o700); } catch { /* 已足够严格 */ } }

// 与 g667 render check 同口径：服务在 base 下解析 "standalone"，隔离产物全在仓库 tmp/ 内。
process.chdir(base);
const executionWorkspace = join(base, "standalone");

const core = (name) => import(pathToFileURL(join(repoRoot, "dist", "core", name)).href);
const { init, createGoal, setCriteria, reportSupervisorStatus, writeSupervisorSession } = await core("ops.js");
const { requestRootFingerprint } = await core("requests.js");
const { startService } = await core("service/server.js");

init(graphRoot);
const GOAL = createGoal(graphRoot, { title: "g-668 接收方两态渲染目标", version: "v-render", actor: "render-check" });
setCriteria(graphRoot, GOAL, ["渲染证据"], "render-check");
reportSupervisorStatus(graphRoot, "渲染验证：接收方两态", "agent:render-supervisor");
writeSupervisorSession(graphRoot, "session-render-supervisor", "render-check");

const svc = await startService({
  graphRoot: resolve(graphRoot), executionWorkspace: resolve(executionWorkspace), stateDir: resolve(stateDir), port: 0, allowWrite: true,
});
const fp = svc.requestChannel.shape === "shared" ? svc.requestChannel.rootFingerprint : "";
if (fp !== requestRootFingerprint(resolve(graphRoot))) {
  fail("fingerprint.parity", `service=${fp} core=${requestRootFingerprint(resolve(graphRoot))}`);
}

const { issueBrowserLink } = await core("service/bootstrap.js");
const loginUrl = issueBrowserLink(stateDir, Date.now()).replace("127.0.0.1", "localhost");

const todoDir = join(graphRoot, "requests", "todo");
const countTodo = () => (existsSync(todoDir) ? readdirSync(todoDir).length : 0);
const countCreated = () => (readFileSync(join(graphRoot, "events.jsonl"), "utf8").match(/"event":"request\.created"/g) ?? []).length;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

try {
  await page.goto(loginUrl);
  await page.waitForSelector("#app:not([hidden])", { timeout: 20000 });
  await page.waitForFunction(() => !!document.querySelector(".dg-supervisor"), null, { timeout: 20000 });

  // ── 状态①：零在线接收方 ────────────────────────────────────────────────────────────
  // 只读诊断先坐实服务端口径（UI 读的是同一个响应）。
  const diag1 = await page.evaluate(async () => {
    const r = await fetch(`/api/dsh-graph/requests?workspace=${encodeURIComponent("standalone")}`, { credentials: "same-origin" });
    return await r.json();
  });
  diag1.receiverBound === false ? ok("server.diag.unbound", JSON.stringify(diag1)) : fail("server.diag.unbound", JSON.stringify(diag1));
  await page.waitForFunction(() => window.__dgReceiverBound === false, null, { timeout: 10000 }).catch(() => {});
  const bound1 = await page.evaluate(() => window.__dgReceiverBound ?? null);
  bound1 === false ? ok("ui.pinned.unbound", String(bound1)) : fail("ui.pinned.unbound", String(bound1));

  // chip 在**不打开面板**时就带离线后缀
  const chip1 = await page.evaluate(() => document.querySelector(".dg-notes-chip")?.textContent ?? null);
  /无在线接收方|no online receiver/.test(chip1 ?? "") ? ok("ui.chip.unbound", chip1) : fail("ui.chip.unbound", String(chip1));

  await page.click(".dg-notes-chip");
  await page.waitForSelector(".dg-notes-panel", { timeout: 5000 });
  const banner1 = await page.evaluate(() => {
    const el = document.querySelector(".dg-notes-receiver");
    return el ? { cls: el.className, bound: el.getAttribute("data-receiver-bound"), text: el.textContent } : null;
  });
  banner1 && banner1.bound === "false" && /没有在线接收方/.test(banner1.text) && /提醒主管/.test(banner1.text)
    ? ok("ui.panel.unbound", banner1.text)
    : fail("ui.panel.unbound", JSON.stringify(banner1));
  // 必须明确说「会存下来」，不得让用户以为没送达就等于丢失。
  banner1 && /存下来/.test(banner1.text) ? ok("ui.panel.unbound.saved", banner1.text) : fail("ui.panel.unbound.saved", JSON.stringify(banner1));
  await page.screenshot({ path: join(outDir, "01-receiver-unbound.png") });

  // ── 无接收方时**照样写成功**（判据 ⑥ 的「无接收方也正常写入」UI 侧证据） ─────────────
  const todo0 = countTodo(); const created0 = countCreated();
  await page.selectOption(".dg-note-goal-select", GOAL);
  await page.selectOption(".dg-note-action-select", "note");
  await page.fill(".dg-note-reason-input", "渲染证据：无接收方时照写");
  await page.click(".dg-note-submit");
  await page.waitForFunction(() => (document.querySelector(".dg-note-form-note")?.textContent ?? "").length > 0, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  const formNote1 = await page.textContent(".dg-note-form-note");
  await page.waitForTimeout(600);
  const todo1 = countTodo(); const created1 = countCreated();
  todo1 === todo0 + 1 && created1 === created0 + 1
    ? ok("write.unbound.landed", `todo ${todo0}->${todo1}; created ${created0}->${created1}`)
    : fail("write.unbound.landed", `todo ${todo0}->${todo1}; created ${created0}->${created1}`);
  // 文案不得说「已送达」，必须提示需人工提醒。
  /无在线接收方/.test(formNote1 ?? "") && !/已送达/.test(formNote1 ?? "")
    ? ok("write.unbound.honest", formNote1)
    : fail("write.unbound.honest", String(formNote1));
  await page.screenshot({ path: join(outDir, "02-written-unbound.png") });

  // ── 状态②：登记一条**真实**同源 http-mcp 租约（生产里由 MCP 心跳完成） ───────────────
  if (svc.requestChannel.shape !== "shared") throw new Error("requestChannel 非 shared，无法登记接收方");
  svc.requestChannel.receivers.touch("http-mcp", fp, "g668-render-check", Date.now());
  const diag2raw = await page.evaluate(async () => {
    const r = await fetch(`/api/dsh-graph/requests?workspace=${encodeURIComponent("standalone")}`, { credentials: "same-origin" });
    return await r.json();
  });
  diag2raw.receiverBound === true ? ok("server.diag.bound", JSON.stringify(diag2raw)) : fail("server.diag.bound", JSON.stringify(diag2raw));

  // 刷新页面让 pin 重取（与真实页面刷新一致）
  await page.reload();
  await page.waitForSelector("#app:not([hidden])", { timeout: 20000 });
  await page.waitForFunction(() => window.__dgReceiverBound === true, null, { timeout: 15000 }).catch(() => {});
  const bound2 = await page.evaluate(() => window.__dgReceiverBound ?? null);
  bound2 === true ? ok("ui.pinned.bound", String(bound2)) : fail("ui.pinned.bound", String(bound2));

  const chip2 = await page.evaluate(() => document.querySelector(".dg-notes-chip")?.textContent ?? null);
  !/无在线接收方/.test(chip2 ?? "") ? ok("ui.chip.bound", chip2) : fail("ui.chip.bound", String(chip2));

  await page.click(".dg-notes-chip");
  await page.waitForSelector(".dg-notes-panel", { timeout: 5000 });
  const banner2 = await page.evaluate(() => {
    const el = document.querySelector(".dg-notes-receiver");
    return el ? { bound: el.getAttribute("data-receiver-bound"), text: el.textContent } : null;
  });
  banner2 && banner2.bound === "true" && /有在线接收方/.test(banner2.text)
    ? ok("ui.panel.bound", banner2.text)
    : fail("ui.panel.bound", JSON.stringify(banner2));
  await page.screenshot({ path: join(outDir, "03-receiver-bound.png") });

  // ── 有接收方时同样正常写入（判据 ⑥ 的「有接收方仍正常写入」） ───────────────────────
  const todoA = countTodo(); const createdA = countCreated();
  // 记下写前的文案：同一组件实例里 `note` 不会被清空，必须等**文案变化**再读，
  // 否则会读到上一轮（无接收方）留下的旧提示，误判成「有接收方也说没送达」。
  const prevNote = await page.textContent(".dg-note-form-note").catch(() => null);
  await page.selectOption(".dg-note-goal-select", GOAL);
  await page.selectOption(".dg-note-action-select", "note");
  await page.fill(".dg-note-reason-input", "渲染证据：有接收方时正常写");
  await page.click(".dg-note-submit");
  await page.waitForFunction((prev) => {
    const t = document.querySelector(".dg-note-form-note")?.textContent ?? "";
    return t.length > 0 && t !== (prev ?? "");
  }, prevNote, { timeout: 10000 });
  const formNote2 = await page.textContent(".dg-note-form-note");
  await page.waitForTimeout(600);
  const todoB = countTodo(); const createdB = countCreated();
  todoB === todoA + 1 && createdB === createdA + 1
    ? ok("write.bound.landed", `todo ${todoA}->${todoB}; created ${createdA}->${createdB}`)
    : fail("write.bound.landed", `todo ${todoA}->${todoB}; created ${createdA}->${createdB}`);
  !/无在线接收方/.test(formNote2 ?? "") ? ok("write.bound.honest", formNote2) : fail("write.bound.honest", String(formNote2));
  await page.screenshot({ path: join(outDir, "04-written-bound.png") });

  errors.length === 0 ? ok("page.noErrors", "no pageerror") : fail("page.noErrors", errors.join(" | ").slice(0, 300));
} catch (e) {
  fail("script.exception", String(e?.message ?? e).slice(0, 400));
} finally {
  await browser.close().catch(() => {});
  await svc.close().catch(() => {});
}

done(0);
