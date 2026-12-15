#!/usr/bin/env node
/**
 * g-678 **宿主形态（DSH 插件）真实渲染证据**：卡片泳道快捷按钮删除后，卡片弹窗里的
 * 「DSH 直接发起」入口仍存在且可交互。
 *
 * 为什么必须单独一个脚本（不能只靠 `g667-notes-render-check.mjs`）：
 *   `goal-graph serve` 的独立看板加载 `standalone-runtime.mjs`，它注入 `ctx.standalone = true`，
 *   而两个「直接发起」入口都被 `isStandalone()` 判定**有意隐藏**：
 *     · `AcceptFeedback` 的「▶ 执行」（`exec.execute`，打开 `InProgressPrompt` 派发确认）
 *     · `DefinitionPolish` 的「📝 定义/润色」（`exec.polish`，走 `POST /api/dsh-graph/define-polish`）
 *   负责人裁决①「按钮在卡片打开的弹窗中有了，dsh 中为 dsh 直接发起」指的就是这两个入口 ——
 *   它们**只存在于宿主形态**。故本脚本在真实浏览器里：
 *     ① 先走真实一次性票据登录（拿到同源 cookie）；
 *     ② 载入**真实的** `dist/lib/client.js` bundle，但用 `standalone: false` 的**宿主形状 ctx**
 *        （与 `core/service/standalone-runtime.mjs` 同形的最小 shim，仅去掉 `standalone` 自有属性）；
 *     ③ 连到真实 `startService()` 的同源 API，页面数据全部来自真实看板投影。
 *
 * 证明什么：真实 DOM 里卡片弹窗两个入口**仍在**，且点击后**真的进入下一步 UI**（可交互）。
 * 不证明什么（如实登记）：真实 DSH 宿主会话投递（`sessionsRt` 直发主管会话、`promptSessionQueue`）
 * 在浏览器里不可用，故只做到「入口存在 + 可交互（展开下一步 UI）」，不声称消息已投递到真实主管会话。
 *
 * 用法：node scripts/g678-host-card-entry-ui-check.mjs [--json]
 * 环境：DSH_GRAPH_RENDER_OUT=<截图目录>（默认仓库 tmp/g678-host-entry）
 * 退出码：0 = 全部断言通过；1 = 断言失败；2 = 环境不满足（缺 dist/lib、缺 playwright）。
 */
import { existsSync, mkdirSync, mkdtempSync, chmodSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { createServer, request as httpRequest } from "node:http";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g678-host-entry"));
const jsonOnly = process.argv.includes("--json");
const evidence = { script: "g678-host-card-entry-ui-check", checks: [], unverified: null };
const ok = (name, detail) => evidence.checks.push({ name, pass: true, detail });
const fail = (name, detail) => evidence.checks.push({ name, pass: false, detail });
function done(code) {
  const pass = code === 0 && evidence.checks.every((c) => c.pass);
  console.log("[evidence] " + JSON.stringify({ ...evidence, pass, failed: evidence.checks.filter((c) => !c.pass).map((c) => c.name) }));
  process.exit(code === 0 && !pass ? 1 : code);
}

for (const f of ["dist/lib/client.js", "dist/lib/client.css", "dist/core/service/server.js"]) {
  if (!existsSync(join(repoRoot, f))) {
    evidence.unverified = `UI_UNVERIFIED: 缺 ${f}（先 bash scripts/build.sh）`;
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
const base = mkdtempSync(join(repoRoot, "tmp", "g678-host-"));
const graphRoot = join(base, "board", ".dsh-graph");
const stateDir = join(base, "state");
const executionWorkspace = join(base, "ws");
mkdirSync(join(base, "board"), { recursive: true });
mkdirSync(stateDir, { recursive: true });
mkdirSync(executionWorkspace, { recursive: true });
for (const d of [base, stateDir]) { try { chmodSync(d, 0o700); } catch { /* 已足够严格 */ } }

const core = (name) => import(pathToFileURL(join(repoRoot, "dist", "core", name)).href);
const { init, createGoal, setCriteria, setGoalDescription, transition, reportSupervisorStatus, writeSupervisorSession } = await core("ops.js");
const { startService } = await core("service/server.js");

init(graphRoot);
// 三个目标：PLANNING 走「▶ 执行」入口；PLANNING2 走「📝 定义/润色」入口；REVIEW 作**负向对照**。
// ⚠️ 实测口径（不是猜测，代码在 `goal-actions.js`）：
//   · `DefinitionPolish` 的允许状态是 ["draft","planning","collecting","ready"] ⇒ **review 态有意隐藏**；
//   · `AcceptFeedback` 的执行入口在 review 态有意隐藏（改为「✅ 接受」）。
//   故 review 目标在这里只用于坐实「隐藏是有意的、不是回归」，不把它当证据正面。
const GOAL_PLANNING = createGoal(graphRoot, { title: "g-678 宿主入口：执行", version: "v-host", actor: "g678-host-check" });
const GOAL_REVIEW = createGoal(graphRoot, { title: "g-678 宿主入口：负向对照（review）", version: "v-host", actor: "g678-host-check" });
for (const g of [GOAL_PLANNING, GOAL_REVIEW]) {
  setGoalDescription(graphRoot, g, "g-678 宿主形态入口证据", "g678-host-check");
  setCriteria(graphRoot, g, ["入口仍在且可交互"], "g678-host-check");
}
// 带 version 创建即 planning ⇒ 从 collecting 开始推进（planning 再迁会报「状态未变化」）。
for (const to of ["collecting", "ready", "in_progress", "review"]) {
  transition(graphRoot, GOAL_REVIEW, to, { actor: "g678-host-check" });
}
reportSupervisorStatus(graphRoot, "渲染验证：宿主入口", "agent:g678-host-supervisor");
writeSupervisorSession(graphRoot, "session-g678-host-supervisor", "g678-host-check");

const svc = await startService({
  graphRoot: resolve(graphRoot), executionWorkspace: resolve(executionWorkspace), stateDir: resolve(stateDir), port: 0, allowWrite: true,
});
const { issueBrowserLink } = await core("service/bootstrap.js");
const loginUrl = issueBrowserLink(stateDir, Date.now()).replace("127.0.0.1", "localhost");

const require = createRequire(join(repoRoot, "package.json"));
const buildDepsModules = join(repoRoot, "tmp", "build-deps", "node_modules");

/**
 * React/ReactDOM 必须**同源**进页面：看板页 CSP 为 `default-src 'self'`，
 * 跨源脚本（实测 `Script at http://127.0.0.1:<port>/... was blocked`）与 `file://` 动态 import
 * （`Failed to fetch dynamically imported module`）都会被拦。服务只放行自己的 `lib/` 资产，
 * `standaloneAsset("/lib/x")` 也是从 `dist/` 取的，故此处的做法是：
 *   ① 用 esbuild 把 react / react-dom / react-dom/client 打成 IIFE 全局（`window.React` 等）；
 *   ② 由**服务 HTTP 层之外**的一个只读包装服务在**同一 origin** 提供：
 *      `/__host/react-shim.js`（上面的包）与 `/`（宿主启用页 —— 与
 *      `core/service/standalone-runtime.mjs` 同形 shim，只是没有 `standalone` 自有属性），
 *      其余路径全部原样反代到真实 `startService()` 进程（同 origin ⇒ cookie 与 CSP 都自然成立）。
 * 只读、不触网、不落 dist/。
 */
for (const dep of ["react", "react-dom"]) {
  if (!existsSync(join(buildDepsModules, dep, "index.js"))) {
    evidence.unverified = `UI_UNVERIFIED: 缺 ${dep}（需 node scripts/host-profile.mjs build-deps，或从已有 worktree 的 tmp/build-deps 复制）`;
    if (!jsonOnly) console.error(evidence.unverified);
    done(2);
  }
}
const esbuild = require(join(buildDepsModules, "esbuild"));
const hostShimDir = join(base, "host-shim");
mkdirSync(hostShimDir, { recursive: true });
const shimEntry = join(hostShimDir, "entry.jsx");
writeFileSync(shimEntry, [
  'import * as React from "react";',
  'import * as ReactDOM from "react-dom";',
  'import { createRoot } from "react-dom/client";',
  'window.React = React; window.ReactDOM = ReactDOM; window.ReactDOMClient = { createRoot };',
].join("\n"), "utf8");
const shimOut = join(hostShimDir, "react-shim.js");
await esbuild.build({
  entryPoints: [shimEntry], bundle: true, format: "iife", platform: "browser", outfile: shimOut,
  define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent", nodePaths: [buildDepsModules],
});
const shimBody = readFileSync(shimOut, "utf8");

/** 宿主启用页：真实 `lib/client.js` + 宿主形状 shim（无 `standalone` 自有属性）。 */
const hostWorkspacePath = resolve(executionWorkspace);
const HOST_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>g-678 host-shape harness</title><link rel="stylesheet" href="/lib/client.css"></head>
<body><main id="dg-host-root"></main>
<script src="/__host/react-shim.js"></script>
<script>
(() => {
  let renderBoard = null;
  // 宿主形状的 sessions/workspaces 运行时快照：不是空表，而是一条**保留在 mainView 的会话**，
  // 且它属于一个真实存在的 workspace 根 ⇒ 客户端走与 DSH 宿主同一条 workspace 解析路径
  // （会话在 mainView 里被保留 > 0 次，且 workspaces.list 有一条 path 含该 sessionId 的工作区）。
  const HOST_WORKSPACE = __HOST_WORKSPACE_LITERAL__;
  const HOST_SESSION = "session-g678-host-harness";
  const sessionSnapshot = Object.freeze({
    items: [{ id: HOST_SESSION, retainedBy: { mainView: 1 } }],
    byId: { [HOST_SESSION]: { id: HOST_SESSION, retainedBy: { mainView: 1 } } },
  });
  const workspaceSnapshot = Object.freeze({ items: [{ path: HOST_WORKSPACE, sessionIds: [HOST_SESSION] }] });
  const face = (snap) => ({ getSnapshot: () => snap, subscribe: () => () => {} });
  // 注意：插件硬 inject 只有 slots/sessions（g-425 不变量），workspaces 服务**只能**
  // 经 ctx.get("workspaces") 取 —— 与 DSH 宿主里同一条解析路径（见 g352 harness 的注入形状）。
  const workspacesRt = { list: face(workspaceSnapshot) };
  const ctx = {
    sessions: { list: face(sessionSnapshot) },
    get: (name) => (name === "workspaces" ? workspacesRt : undefined),
    inject: () => {},
    effect: (fn) => fn(),
    slots: {
      inject: (name, fn) => (name === "conversation.view" ? fn() : undefined),
      register: (spec, render) => { if (spec.name === "conversation.view") renderBoard = render; },
    },
  };
  window.__ModuleLoader__ = { load({ factory }) {
    const plugin = factory((name) => {
      if (name === "react") return window.React;
      if (name === "react-dom") return window.ReactDOM;
      throw new Error("optional DSH module unavailable in host shim: " + name);
    });
    plugin.apply(ctx);
  }};
  window.__dgHostRender = () => renderBoard;
  window.__dgIsStandaloneProbe = Object.getOwnPropertyDescriptor(ctx, "standalone") ?? null;
})();
</script>
<script src="/lib/client.js"></script>
</body></html>`;

const serviceOrigin = `http://127.0.0.1:${svc.port}`;
const hostServer = createServer((req, res) => {
  const path = (() => { try { return decodeURIComponent(new URL(req.url ?? "/", serviceOrigin).pathname); } catch { return ""; } })();
  if (path === "/__host/react-shim.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
    res.end(shimBody); return;
  }
  if (path === "/__host/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(HOST_HTML.replace("__HOST_WORKSPACE_LITERAL__", JSON.stringify(hostWorkspacePath))); return;
  }
  // 其余全部反代到真实服务（同 origin ⇒ cookie/CSP 天然成立）。
  const up = httpRequest(`${serviceOrigin}${req.url}`, { method: req.method, headers: { ...req.headers, host: `127.0.0.1:${svc.port}` } }, (ur) => {
    res.writeHead(ur.statusCode ?? 502, ur.headers);
    ur.pipe(res);
  });
  up.on("error", () => { try { res.writeHead(502); res.end("bad gateway"); } catch { /* ignore */ } });
  req.pipe(up);
});
await new Promise((r) => hostServer.listen(0, "127.0.0.1", r));
const hostOrigin = `http://127.0.0.1:${hostServer.address().port}`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
// 控制台错误里，只过滤掉**明确属于宿主专属路由**的那条 400（Chrome 只给通用文案，
// 不带 URL）——判定依据是：此刻确实抓到过 `/api/dsh-graph/care/*` 的 4xx，且该文案是它的回显。
const isHostOnlyEcho = (text) => hostOnlyRoutes.length > 0 && /Failed to load resource.*40[0-9]/.test(text);
page.on("console", (m) => { if (m.type() === "error" && !isHostOnlyEcho(m.text())) errors.push("console: " + m.text()); });
page.on("requestfailed", (r) => errors.push("reqfailed: " + r.url() + " " + (r.failure()?.errorText ?? "")));
const hostOnlyRoutes = [];
// g-678：`/api/dsh-graph/care/status` 是**插件宿主**（dsh-graph-host/index.js）注册的路由，
// `goal-graph serve` 进程里本就不存在 ⇒ 在本证据页上它必然 404/400。这是环境差异、与本改动无关，
// 单列到 `hostOnlyRoutes`，不混进 `page.noErrors`（否则会用一个已知环境事实把真回归淹掉）。
page.on("response", (r) => {
  if (!r.url().includes("/api/")) return;
  if (r.url().includes("/api/dsh-graph/care/") && r.status() >= 400) { hostOnlyRoutes.push(`${r.status()} ${r.url()}`); return; }
  if (r.status() >= 400) errors.push(`http ${r.status()} ${r.url()}`);
});
page.on("dialog", (d) => d.dismiss().catch(() => {}));

/** 弹窗关闭：点弹窗右上角的 ✕（`S.close` 的 span）。 */
const closeGoalModal = async () => {
  await page.evaluate(() => {
    const x = [...document.querySelectorAll("span")].find((s) => s.textContent === "✕" && s.isConnected);
    x?.click();
  }).catch(() => {});
  await page.waitForTimeout(200);
};
/** 在 `.dg-goal-actions` 里按文案找按钮并点击（返回按钮文本或 null）。 */
const clickActionsButton = (re) => page.evaluate((src) => {
  const rx = new RegExp(src);
  const b = [...document.querySelectorAll(".dg-goal-actions button")].find((x) => rx.test(x.textContent ?? ""));
  if (!b) return null;
  b.click();
  return (b.textContent ?? "").trim();
}, re);

try {
  // ── ① 登录：真实一次性票据（票据只换一次会话；同 origin 的 cookie 由代理原样透传）───────
  await page.goto(`${hostOrigin}${loginUrl.slice(loginUrl.indexOf("/", "http://".length))}`);
  await page.waitForSelector("#app:not([hidden])", { timeout: 20000 });
  ok("session.login", "真实一次性票据登录成功（同 origin cookie 就绪）");

  // ── ② 宿主启用页：真实 bundle + 宿主形状 shim（无 standalone 自有属性）────────────────
  await page.goto(`${hostOrigin}/__host/`);
  const mounted = await page.evaluate(() => {
    const render = window.__dgHostRender?.();
    if (typeof render !== "function") return { ok: false, why: "client bundle 未注册 conversation.view 渲染器" };
    const root = window.ReactDOMClient.createRoot(document.getElementById("dg-host-root"));
    root.render(render({}));
    return { ok: true, standaloneProbe: window.__dgIsStandaloneProbe };
  });
  if (!mounted.ok) fail("host.mount", mounted.why);
  else ok("host.mount", `宿主形状挂载（ctx 无 standalone 自有属性 ⇒ isStandalone=false：${JSON.stringify(mounted.standaloneProbe)}）`);
  if (!mounted.ok || process.env.G678_HOST_DEBUG) {
    await page.waitForTimeout(1500).catch(() => {});
    await page.screenshot({ path: join(outDir, "00-debug.png") }).catch(() => {});
    evidence.debug = { errors: errors.slice(0, 8), dom: await page.evaluate(() => document.body.innerHTML.slice(0, 400)).catch(() => null),
      probe: await page.evaluate(() => ({ hasRender: typeof window.__dgHostRender, standaloneProbe: window.__dgIsStandaloneProbe })).catch((e) => String(e)) };
  }
  await page.waitForSelector(".dg-kanban-root", { timeout: 20000 });
  await page.waitForFunction(() => document.querySelectorAll(".dg-card").length >= 2, null, { timeout: 20000 });

  // ── 判据①（宿主形态）：卡片泳道视图上同样没有两枚快捷按钮 ─────────────────────────
  const cardQuick = await page.evaluate(() => ({
    cards: document.querySelectorAll(".dg-card").length,
    actions: document.querySelectorAll(".dg-quick-actions").length,
    polish: document.querySelectorAll(".dg-quick-polish").length,
    dispatch: document.querySelectorAll(".dg-quick-dispatch").length,
  }));
  cardQuick.cards >= 2 && cardQuick.actions === 0 && cardQuick.polish === 0 && cardQuick.dispatch === 0
    ? ok("card.quick.removed", JSON.stringify(cardQuick))
    : fail("card.quick.removed", JSON.stringify(cardQuick));
  await page.screenshot({ path: join(outDir, "01-host-board.png") });

  // ── 判据②（DSH 直接发起 · 执行）：打开卡片 → ▶ 执行 → 派发确认弹窗 ──────────────────
  await page.click(`#goal-${GOAL_PLANNING}`);
  await page.waitForSelector(".dg-goal-actions", { timeout: 10000 });
  const actions1 = await page.evaluate((goalId) => ({
    goalId,
    present: !!document.querySelector(".dg-goal-actions"),
    buttons: [...document.querySelectorAll(".dg-goal-actions button")].map((b) => (b.textContent ?? "").trim()).filter(Boolean),
  }), GOAL_PLANNING);
  const hasExecute = actions1.buttons.some((t) => /执行|Execute/i.test(t));
  const hasPolish = actions1.buttons.some((t) => /定义\/润色|Define ?\/ ?Polish/i.test(t));
  hasExecute && hasPolish
    ? ok("dialog.entries.present", JSON.stringify(actions1))
    : fail("dialog.entries.present", JSON.stringify(actions1));

  const execClicked = await clickActionsButton("执行|Execute");
  const promptShown = execClicked
    ? await page.waitForFunction(() => /派发|dispatch|子代理|subagent/i.test(document.body.innerText || ""), null, { timeout: 8000 })
      .then(() => true).catch(() => false)
    : false;
  promptShown ? ok("dialog.execute.interactive", `点击「${execClicked}」后进入派发确认 UI（InProgressPrompt）`)
    : fail("dialog.execute.interactive", `clicked=${execClicked}；未出现派发确认 UI`);
  await page.screenshot({ path: join(outDir, "02-execute-prompt.png") });
  await closeGoalModal();

  // ── 判据②（DSH 直接发起 · 定义/润色）：planning 目标 → 📝 定义/润色 → 补充意见输入区 ────
  await page.click(`#goal-${GOAL_PLANNING}`);
  await page.waitForSelector(".dg-goal-actions", { timeout: 10000 });
  const polishBtn = await page.evaluate(() => {
    const b = [...document.querySelectorAll(".dg-goal-actions button")].find((x) => /定义\/润色|Define ?\/ ?Polish/i.test(x.textContent ?? ""));
    return b ? { text: (b.textContent ?? "").trim(), disabled: b.disabled } : null;
  });
  if (process.env.G678_HOST_DEBUG) {
    evidence.debug = {
      ...(evidence.debug ?? {}),
      reviewProbe: await page.evaluate(() => ({
        cards: [...document.querySelectorAll(".dg-card")].map((c) => ({ id: c.id ?? c.getAttribute("id"), text: (c.textContent ?? "").replace(/\s+/g, " ").slice(0, 70) })),
        actionsHtml: (document.querySelector(".dg-goal-actions")?.outerHTML ?? "").slice(0, 600),
      })),
      boardApi: await page.evaluate(async () => {
        const r = await fetch("/api/dsh-graph/board");
        const j = await r.json().catch(() => null);
        const v = j?.board?.versions ?? [];
        return { status: r.status, goals: v.flatMap((x) => (x.goals ?? []).map((g) => ({ id: g.id, status: g.status }))) };
      }),
    };
  }
  polishBtn && !polishBtn.disabled
    ? ok("dialog.polish.present", JSON.stringify(polishBtn))
    : fail("dialog.polish.present", JSON.stringify(polishBtn));
  const beforeTextareas = await page.evaluate(() => document.querySelectorAll(".dg-goal-actions textarea").length);
  const polishClicked = polishBtn ? await clickActionsButton("定义/润色|Define ?/ ?Polish") : null;
  const opened = polishClicked
    ? await page.waitForFunction((n) => document.querySelectorAll(".dg-goal-actions textarea").length > n, beforeTextareas, { timeout: 8000 })
      .then(() => true).catch(() => false)
    : false;
  const polishDetail = await page.evaluate(() => ({
    textareas: document.querySelectorAll(".dg-goal-actions textarea").length,
    buttons: [...document.querySelectorAll(".dg-goal-actions button")].map((b) => (b.textContent ?? "").trim()).filter(Boolean),
  }));
  opened ? ok("dialog.polish.interactive", JSON.stringify(polishDetail)) : fail("dialog.polish.interactive", JSON.stringify(polishDetail));
  await page.screenshot({ path: join(outDir, "03-polish-open.png") });

  errors.length === 0
    ? ok("page.noErrors", `no pageerror；宿主专属路由（serve 无此路由，环境差异）=${hostOnlyRoutes.length} 次`)
    : fail("page.noErrors", errors.join(" | ").slice(0, 300));
  // ── 负向对照（有意隐藏，不是回归）──────────────────────────────────────────────────
  await closeGoalModal();
  await page.click(`#goal-${GOAL_REVIEW}`);
  await page.waitForSelector(".dg-goal-actions", { timeout: 10000 });
  const reviewState = await page.evaluate(() => ({
    buttons: [...document.querySelectorAll(".dg-goal-actions button")].map((b) => (b.textContent ?? "").trim()).filter(Boolean),
  }));
  const reviewHasAccept = reviewState.buttons.some((t) => /接受|Accept/i.test(t));
  const reviewHasLoose = reviewState.buttons.some((t) => /执行|Execute|定义\/润色|Define ?\/ ?Polish/i.test(t));
  reviewHasAccept && !reviewHasLoose
    ? ok("dialog.review.byDesign", `review 态只给「接受」、执行/定义入口按设计隐藏：${JSON.stringify(reviewState.buttons)}`)
    : fail("dialog.review.byDesign", JSON.stringify(reviewState));
} catch (e) {
  fail("script.exception", String(e?.message ?? e).slice(0, 400));
} finally {
  await browser.close().catch(() => {});
  await svc.close().catch(() => {});
  await new Promise((r) => hostServer.close(() => r()));
  try { rmSync(base, { recursive: true, force: true }); } catch { /* 清理失败不影响证据 */ }
}
done(0);
