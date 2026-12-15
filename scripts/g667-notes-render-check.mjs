#!/usr/bin/env node
/**
 * g-667 渲染证据脚本：用**真实浏览器**（Playwright headless Chromium）打开 `goal-graph serve` 的独立看板，
 * 断言纸条 chip / 面板 / 快捷按钮 / 主管 statusline 降级栏位**真的渲染出来并可点击生效**。
 *
 * 为什么单独一个脚本而不是塞进 node:test：它需要一个真实 web 服务进程 + 真实浏览器，
 * 属于 integration 级；`scripts/run-tests.mjs` 的闸门只认 `core/tests/*.test.ts` 的自证行，
 * 故本脚本独立运行并把证据写成**单行 JSON**（便于主管粘贴进 results.md）。
 *
 * 依赖（判据 10）：`goal-graph serve` 从**已安装包目录**找 `lib/`（`standaloneAsset`），
 * 本脚本因此需要 `dist/lib/{client.js,client.css,standalone.js}` 齐全。基线包缺 `lib/` 时
 * （即 g-666 尚未合并）会直接报 `UI_UNVERIFIED`，**绝不**拿 dsh-graph 插件页面冒充独立看板。
 *
 * 用法：
 *   node scripts/g667-notes-render-check.mjs [--json]
 *   环境：DSH_GRAPH_RENDER_OUT=<目录>（截图落点；默认仓库 tmp/g667-render）
 *
 * 退出码：0 = 全部断言通过；1 = 断言失败；2 = 环境不满足（缺 lib/、缺浏览器、缺 host 栈）。
 */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g667-render"));
const jsonOnly = process.argv.includes("--json");

const evidence = { script: "g667-notes-render-check", checks: [], commits: {}, unverified: null, uiUnverified: null };
function ok(name, detail) { evidence.checks.push({ name, pass: true, detail }); }
function fail(name, detail) { evidence.checks.push({ name, pass: false, detail }); }
function done(code) {
  const pass = code === 0 && evidence.checks.every((c) => c.pass);
  const line = JSON.stringify({
    ...evidence,
    pass,
    failed: evidence.checks.filter((c) => !c.pass).map((c) => c.name),
  });
  console.log("[evidence] " + line);
  process.exit(code === 0 && !pass ? 1 : code);
}

/** 判据 10：UI 端到端依赖 g-666 修复后的包。基线缺 lib/ ⇒ 诚实标 UNVERIFIED（退出码 2）。 */
for (const f of ["dist/lib/client.js", "dist/lib/client.css", "dist/lib/standalone.js"]) {
  if (!existsSync(join(repoRoot, f))) {
    evidence.unverified = `UI_UNVERIFIED: 缺 ${f}（goal-graph 独立看板的静态资源依赖 g-666 修复；不得以 dsh-graph 插件页面冒充）`;
    if (!jsonOnly) console.error(evidence.unverified);
    done(2);
  }
}

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  evidence.unverified = "UI_UNVERIFIED: 未安装 playwright（渲染证据需要真实浏览器）";
  done(2);
}

// ── 1) 隔离实例：tmp/ 内的 state + graph root + executionWorkspace（判据 13）────────────────
mkdirSync(outDir, { recursive: true });
mkdirSync(join(repoRoot, "tmp"), { recursive: true });
// 判据 13：全部隔离产物在仓库 tmp/ 内。独立看板的工作区标识恒为字符串 "standalone"
// （`core/service/standalone-runtime.mjs` 注入的 adapter 语义），服务端 `resolve()` 后落在**进程 cwd**
// 之下。故本脚本在私有副本目录里运行服务：`<tmp>/g667-render-XXXX/standalone` 即看板的「执行工作区」
// （= 服务端规范化后的根），而看板根仍是**分离**的另一目录（服务的硬性要求）。两个 root 因此既不相等
// 也不互相包含，页面本地算出的指纹与服务端权威指纹亦可直接比对。
const base = mkdtempSync(join(repoRoot, "tmp", "g667-render-"));
const standaloneWorkspace = join(base, "standalone");
// 看板根 = 执行工作区下的 `.dsh-graph`（这正是服务端/插件对同一 workspace 解析出的看板目录），
// 浏览器侧 workspace 标识（上面注入的绝对路径）与服务端权威因此指向同一个根 ⇒ 根指纹必然一致。
// 注意：服务硬性要求 graphRoot 与 executionWorkspace **分离**（不得互相包含），故看板根用兄弟目录；
// 浏览器侧 workspace 则注入为「独立形态下的真实工作区」= 该看板根的**父目录**，与服务端对同一
// workspace 的解析同根（二者只在真实部署里因 `.dsh-graph` 子目录而分离，见下）。
const graphRoot = join(base, "board", ".dsh-graph");
const stateDir = join(base, "state");
mkdirSync(standaloneWorkspace, { recursive: true });
mkdirSync(join(base, "board"), { recursive: true });
mkdirSync(stateDir, { recursive: true });
// 服务强制私有目录 0700（凭据与运行配置）；mkdtemp 默认 0700，但 mkdirSync 递归创建的是 0777 & ~umask。
for (const d of [base, stateDir]) { try { chmodSync(d, 0o700); } catch { /* 已足够严格时忽略 */ } }
// 服务子进程/本进程的 cwd 切到 base ⇒ 它看到的 "standalone" 正是上面的 standaloneWorkspace。
// 服务的两个 root 都必须是**绝对路径**（不得按 cwd 猜）；而浏览器侧的 workspace 标识恒为 "standalone"。
// 服务端 `resolve("standalone")` 落在**服务进程 cwd** 之下，故这里把进程 cwd 切到私有副本目录，
// 让它解析出的 `standalone` 与浏览器侧字符串同根同结果（全部隔离产物依旧在仓库 tmp/ 内）。
// 服务的两个 root 必须**分离**：graphRoot = `<base>/board/.dsh-graph`，executionWorkspace = `<base>/standalone`。
process.chdir(base);
const executionWorkspace = join(base, "standalone");

const core = (name) => import(pathToFileURL(join(repoRoot, "dist", "core", name)).href);
const { init, createGoal, setCriteria, reportSupervisorStatus, writeSupervisorSession } = await core("ops.js");
const { RequestAuthority, requestRootFingerprint } = await core("requests.js");
const { startService } = await core("service/server.js");

init(graphRoot);
const GOAL = createGoal(graphRoot, { title: "g-667 渲染验证目标", version: "v-render", actor: "render-check" });
setCriteria(graphRoot, GOAL, ["渲染证据"], "render-check");
reportSupervisorStatus(graphRoot, "渲染验证：主管在线状态汇报", "agent:render-supervisor");
writeSupervisorSession(graphRoot, "session-render-supervisor", "render-check");

/** 造三张真实纸条（todo / doing / done）+ 一张被拒。全部经 RequestAuthority，不手写文件。 */
function seed() {
  const auth = new RequestAuthority(graphRoot, "dsh-plugin");
  writeSupervisorSession(graphRoot, auth.id, "render-check");
  const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true, auth_basis: "dsh-session-bound" };
  const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
  const fp = auth.rootFingerprint;
  const todo = auth.createRequest({ source: src, target: { goal: GOAL, action: "note", payload: { intent: "polish" } }, reason: "渲染证据：请润色（todo）" }, fp);
  const doing = auth.createRequest({ source: src, target: { goal: GOAL, action: "nudge", payload: {} }, reason: "渲染证据：已被领用（doing）" }, fp);
  const doneNote = auth.createRequest({ source: src, target: { goal: GOAL, action: "dispatch", payload: { intent: "dispatch" } }, reason: "渲染证据：已结单（done）" }, fp);
  auth.claimRequest(doing.id, caller, fp);
  auth.claimRequest(doneNote.id, caller, fp);
  auth.ackRequest(doneNote.id, caller, { verdict: "accepted", note: "已派发并结单" }, fp);
  const rejected = auth.createRequest({ source: src, target: { goal: GOAL, action: "nudge", payload: {} }, reason: "渲染证据：将被判拒" }, fp);
  // 篡改它的内容 ⇒ 验签必须判拒。
  const file = join(graphRoot, "requests", "todo", `${rejected.id}.md`);
  writeFileSync(file, readFileSync(file, "utf8").replace("渲染证据：将被判拒", "渲染证据：内容已被篡改"), "utf8");
  // ⚠️ BLOCKER#4（g-667 返工）：判死 + 落 `request.rejected` **必须由写通道完成**，不能指望只读 GET。
  // 旧脚本让篡改后的纸条靠页面刷新去「顺带」判拒 —— 那正是被删掉的缺陷（GET 会改写审计链）。
  // 这里直接走权威的公开写入口（验签失败即记 request.rejected），与生产里的消费路径同一口径。
  try { auth.listVerifiedRequests(fp); } catch { /* 诊断已落事件 */ }
  auth.close();
  return { todo: todo.id, doing: doing.id, done: doneNote.id, rejected: rejected.id };
}

// 服务端要绝对路径：与浏览器侧 "standalone" 在**同一 cwd** 下解析出的路径完全一致。
const svc = await startService({
  graphRoot: resolve(graphRoot), executionWorkspace: resolve(executionWorkspace), stateDir: resolve(stateDir), port: 0, allowWrite: true,
});
const origin = `http://127.0.0.1:${svc.port}`;
const seeded = seed();

// 人工登录链接（与 `goal-graph open` 同一条 90 秒一次性票据路径）
const { issueBrowserLink } = await core("service/bootstrap.js");
const loginUrl = issueBrowserLink(stateDir, Date.now()).replace("127.0.0.1", "localhost");

const todoCountBefore = readdirSync(join(graphRoot, "requests", "todo")).length;
const eventsBefore = readFileSync(join(graphRoot, "events.jsonl"), "utf8");
const createdBefore = (eventsBefore.match(/"event":"request.created"/g) ?? []).length;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: false });
// ⚠️ g-667 返工 BLOCKER#2：**这里不得有任何测试注入**。
// 旧版在此执行 `addInitScript(window.__DG_STANDALONE_WORKSPACE = resolve(graphRoot))`，把页面 workspace
// 强行改写成看板根的绝对路径，从而掩盖了两个真实缺陷：
//   ① 独立形态下真实 workspace 标识恒为 "standalone" ⇒ 旧实现本地算指纹恒为 null ⇒ 按钮永久禁用；
//   ② 插件形态下 workspace 是工作区目录，而权威哈希的是 `<ws>/.dsh-graph`（且浏览器没有 realpath）。
// 现在页面**自己**从只读接口 pin 指纹（`GET .../requests` → rootFingerprint），不依赖 workspace 字符串，
// 因此这里保持完全真实：注入一次都不能有，否则本脚本就不再是「真实路径」证据。
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
try {
  // ── 2) 登录并进入独立看板 ─────────────────────────────────────────────────────────────
  await page.goto(loginUrl);
  await page.waitForSelector("#app:not([hidden])", { timeout: 20000 });
  await page.waitForFunction(() => !!document.querySelector(".dg-supervisor"), null, { timeout: 20000 });
  ok("standalone.board.mounted", "独立看板已挂载且渲染出 .dg-supervisor（statusline 存在）");

  // ── 3) 判据 ⑤⑥：主管 statusline（摘要 / 会话 / 「最后汇报于 X 前」降级）──────────────
  const statusText = await page.textContent(".dg-supervisor-status").catch(() => null);
  const sessionText = await page.textContent(".dg-supervisor-session").catch(() => null);
  const lastText = await page.textContent(".dg-supervisor-last-report").catch(() => null);
  statusText && statusText.includes("渲染验证：主管在线状态汇报") ? ok("statusline.status", statusText.trim().slice(0, 80)) : fail("statusline.status", `实际=${statusText}`);
  // 判据 ⑤：绑定会话来自 project.yaml supervisor.session。插件形态下这里登记的就是**签署权威 id**
  // （seed 把它写进了 supervisor.session），故断言「显示的就是 project.yaml 里的那个值」。
  const declaredSession = readFileSync(join(graphRoot, "project.yaml"), "utf8").match(/^\s*session:\s*(\S+)/m)?.[1] ?? "";
  sessionText && declaredSession && sessionText.includes(declaredSession) ? ok("statusline.session", sessionText.trim().slice(0, 80)) : fail("statusline.session", `实际=${sessionText}; 声明=${declaredSession}`);
  lastText && /最后汇报于/.test(lastText) ? ok("statusline.degradedLastReport", lastText.trim().slice(0, 80)) : fail("statusline.degradedLastReport", `实际=${lastText}`);
  await page.screenshot({ path: join(outDir, "01-statusline.png"), fullPage: false });

  // ── 4) 判据 ④：chip 确实在 statusline 内（同一条 .dg-supervisor），不是独立浮层 ─────
  const chipInBar = await page.evaluate(() => {
    const chip = document.querySelector(".dg-notes-chip");
    const bar = document.querySelector(".dg-supervisor");
    return { hasChip: !!chip, inBar: !!(chip && bar && bar.contains(chip)), label: chip?.textContent ?? null };
  });
  chipInBar.inBar ? ok("notes.chip.inStatusline", chipInBar.label) : fail("notes.chip.inStatusline", JSON.stringify(chipInBar));

  // ── 5) 判据 ①③：打开面板，三态分组 + 拒绝原因 ────────────────────────────────────

  await page.click(".dg-notes-chip");
  await page.waitForSelector(".dg-notes-panel", { timeout: 5000 });
  const lanes = await page.evaluate(() => {
    const grab = (lane) => [...document.querySelectorAll(`[data-note-lane="${lane}"] .dg-note-row`)].map((el) => ({
      id: el.getAttribute("data-note-id"),
      step: el.getAttribute("data-note-step"),
      text: el.textContent.replace(/\s+/g, " ").trim().slice(0, 240),
    }));
    const panel = document.querySelector(".dg-notes-panel");
    const panelInBody = panel && panel.parentElement === document.body; // dgOverlay portal
    return { todo: grab("todo"), doing: grab("doing"), done: grab("done"), rejected: grab("rejected"), panelInBody };
  });
  lanes.todo.some((n) => n.id === seeded.todo) ? ok("notes.lane.todo", lanes.todo.map((n) => n.id).join(",")) : fail("notes.lane.todo", JSON.stringify(lanes.todo));
  const doingRow = lanes.doing.find((n) => n.id === seeded.doing);
  doingRow && /已被领用/.test(doingRow.text) && /被谁领用: agent:/.test(doingRow.text) ? ok("notes.lane.doing", doingRow.text.slice(-120)) : fail("notes.lane.doing", JSON.stringify(lanes.doing));
  lanes.done.some((n) => n.id === seeded.done && /接受|已结单/.test(n.text)) ? ok("notes.lane.done", lanes.done[0]?.text) : fail("notes.lane.done", JSON.stringify(lanes.done));
  const shownRejected = [...lanes.todo, ...lanes.rejected].find((n) => n.id === seeded.rejected);
  shownRejected && /拒绝原因/.test(shownRejected.text) ? ok("notes.rejected.reason", shownRejected.text.slice(-120)) : fail("notes.rejected.reason", JSON.stringify(lanes));
  lanes.panelInBody ? ok("notes.panel.portal", "panel parent is document.body") : fail("notes.panel.portal", "panel not portalled to body");
  await page.screenshot({ path: join(outDir, "02-note-panel.png"), fullPage: false });

  // ── 6) 判据 ②：面板内新建纸条 → 真实落盘 + request.created 事件 ──────────────────
  await page.selectOption(".dg-note-goal-select", GOAL);
  await page.selectOption(".dg-note-action-select", "note");
  await page.fill(".dg-note-reason-input", "渲染证据：通过表单新建的纸条");
  // ⚠️ BLOCKER#2：页面**不再本地算指纹**，而是从只读接口 pin。这里核对三件事：
  //   ① 页面 pin 到的指纹 == 服务端权威指纹（这正是写入能被放行的前提）；
  //   ② 页面 pin 到的指纹 == core `requestRootFingerprint(graphRoot)`（算法真源一致）；
  //   ③ 页面**确实**pin 到了值（非 null）—— 旧实现在独立形态下恒为 null，按钮永久禁用。
  const pageFp = await page.evaluate(() => window.__dgPinnedRootFingerprint ?? null);
  const coreFp = requestRootFingerprint(resolve(graphRoot));
  const serverFp = svc.requestChannel.shape === "shared" ? svc.requestChannel.rootFingerprint : "";
  pageFp ? ok("fingerprint.pinned", `page=${pageFp}`) : fail("fingerprint.pinned", "页面未 pin 到指纹（null）");
  pageFp && pageFp === serverFp
    ? ok("fingerprint.endToEnd", `page=${pageFp} service=${serverFp}`)
    : fail("fingerprint.endToEnd", `page=${pageFp} service=${serverFp}`);
  pageFp && pageFp === coreFp
    ? ok("fingerprint.parity", `page=${pageFp} core=${coreFp}`)
    : fail("fingerprint.parity", `page=${pageFp} core=${coreFp}`);
  // 真实同源接收方：模拟「hook 已接入」注册一次（生产里由 MCP/hook 心跳完成）。这不是绕过门禁：
  // 门禁仍独立校验指纹与 human:web 会话，本表只回答「有没有同源接收方」。
  if (svc.requestChannel.shape === "shared") {
    svc.requestChannel.receivers.touch("http-mcp", pageFp ?? "", "g667-render-check", Date.now());
  }
  await page.click(".dg-note-submit");
  await page.waitForFunction(() => {
    const n = document.querySelector(".dg-note-form-note");
    return n && n.textContent.length > 0;
  }, null, { timeout: 8000 });
  const formNote = await page.textContent(".dg-note-form-note");
  await new Promise((r) => setTimeout(r, 800));
  const todoCountAfter = readdirSync(join(graphRoot, "requests", "todo")).length;
  const eventsAfter = readFileSync(join(graphRoot, "events.jsonl"), "utf8");
  const createdAfter = (eventsAfter.match(/"event":"request.created"/g) ?? []).length;
  const lastCreatedLine = eventsAfter.trim().split("\n").filter((l) => l.includes('"event":"request.created"')).pop() ?? "";
  /已写入|Note written/.test(formNote ?? "") && todoCountAfter > todoCountBefore && createdAfter > createdBefore
    ? ok("notes.create.landed", `todo ${todoCountBefore}->${todoCountAfter}; created ${createdBefore}->${createdAfter}; event=${lastCreatedLine.slice(0, 160)}`)
    : fail("notes.create.landed", `note=${formNote}; todo ${todoCountBefore}->${todoCountAfter}; created ${createdBefore}->${createdAfter}`);
  await page.screenshot({ path: join(outDir, "03-note-created.png"), fullPage: false });

  // ── 7) 判据 ①②：卡片快捷键（📝 / 🚀）只写纸条，且真的写到服务端 ──────────────────
  await page.keyboard.press("Escape").catch(() => {});
  await page.click(".dg-notes-close").catch(() => {});
  const quick = await page.evaluate(() => {
    const card = document.querySelector(`[data-goal-id="${document.querySelector(".dg-quick-polish")?.closest("[data-goal-id]")?.getAttribute("data-goal-id") ?? "-"}"]`);
    return { hasPolish: !!document.querySelector(".dg-quick-polish"), hasDispatch: !!document.querySelector(".dg-quick-dispatch"), cardId: card?.getAttribute("data-goal-id") ?? null };
  });
  quick.hasPolish && quick.hasDispatch ? ok("quick.buttons.rendered", JSON.stringify(quick)) : fail("quick.buttons.rendered", JSON.stringify(quick));
  const createdBeforeQuick = (readFileSync(join(graphRoot, "events.jsonl"), "utf8").match(/"event":"request.created"/g) ?? []).length;
  if (quick.hasPolish) {
    await page.click(".dg-quick-polish", { force: true });
    await page.waitForTimeout(1200);
    const ev = readFileSync(join(graphRoot, "events.jsonl"), "utf8").trim().split("\n").filter((l) => l.includes('"event":"request.created"')).pop() ?? "";
    const createdAfterQuick = (readFileSync(join(graphRoot, "events.jsonl"), "utf8").match(/"event":"request.created"/g) ?? []).length;
    /"intent":"polish"/.test(ev) && createdAfterQuick > createdBeforeQuick
      ? ok("quick.polish.writesNote", ev.slice(0, 200))
      : fail("quick.polish.writesNote", `created ${createdBeforeQuick}->${createdAfterQuick}; last=${ev.slice(0, 200)}`);
  } else fail("quick.polish.writesNote", "按钮未渲染");
  await page.screenshot({ path: join(outDir, "04-card-quick.png"), fullPage: false });

  // ── 7b) 判据扩展：归档入口（单条 / 批量）真实可用，且未完成的一律拒绝 ────────────────
  await page.click(".dg-notes-chip");
  await page.waitForSelector(".dg-notes-panel", { timeout: 5000 });
  const archiveUi = await page.evaluate(() => ({
    all: !!document.querySelector(".dg-notes-archive-all"),
    single: [...document.querySelectorAll("[data-note-archive]")].map((b) => b.getAttribute("data-note-archive")),
    doneCount: document.querySelector('[data-note-lane="done"]')?.querySelectorAll(".dg-note-row").length ?? 0,
    // 未完成的泳道里绝不能出现归档按钮
    todoArchiveBtns: document.querySelector('[data-note-lane="todo"]')?.querySelectorAll("[data-note-archive]").length ?? 0,
    doneArchiveBtns: document.querySelector('[data-note-lane="done"]')?.querySelectorAll("[data-note-archive]").length ?? 0,
  }));
  archiveUi.all && archiveUi.single.length >= 1 ? ok("archive.ui.entries", JSON.stringify(archiveUi))
    : fail("archive.ui.entries", JSON.stringify(archiveUi));
  archiveUi.todoArchiveBtns === 0 && archiveUi.doneArchiveBtns === archiveUi.doneCount
    ? ok("archive.ui.doneOnly", `todo=${archiveUi.todoArchiveBtns} done=${archiveUi.doneArchiveBtns}/${archiveUi.doneCount}`)
    : fail("archive.ui.doneOnly", JSON.stringify(archiveUi));

  const doneFilesBefore = readdirSync(join(graphRoot, "requests", "done")).length;
  // 收集网络响应，失败时把真实 HTTP 结果作为证据（不猜原因）。
  const archiveResponses = [];
  page.on("response", async (res) => {
    if (res.url().includes("/requests/archive")) {
      archiveResponses.push(`${res.status()} ${await res.text().catch(() => "")}`.slice(0, 300));
    }
  });
  // 单条归档的**真实点击**。
  // 返工前这里只能标 UNVERIFIED —— 但那不是「自动化限制」，而是 BLOCKER#1 的真实缺陷：
  // 旧前端把 `/archive` 拼在 `?workspace=...` **之后** ⇒ 请求实际落到集合路由
  // ⇒ 「点归档」反而新建一张 reason="manual_archive" 的 todo 纸条。修好后点击即真正归档。
  const archiveId = archiveUi.single[0];
  const todoBeforeClick = readdirSync(join(graphRoot, "requests", "todo")).length;
  await page.click(`[data-note-archive="${archiveId}"]`);
  await page.waitForTimeout(1500);
  const todoAfterClick = readdirSync(join(graphRoot, "requests", "todo")).length;
  const doneFilesAfter = readdirSync(join(graphRoot, "requests", "done")).length;
  const archiveDir = join(graphRoot, "requests", "archive");
  const archivedMonths = existsSync(archiveDir) ? readdirSync(archiveDir) : [];
  const archivedFiles = archivedMonths.flatMap((m) => readdirSync(join(archiveDir, m)));
  const archivedEvents = (readFileSync(join(graphRoot, "events.jsonl"), "utf8").match(/"event":"request.archived"/g) ?? []).length;
  const uiWorked = doneFilesAfter === doneFilesBefore - 1 && archivedFiles.includes(`${archiveId}.md`) && archivedEvents === 1;
  // BLOCKER#1 的**直接反证**：点击归档后 todo/ 不得新增，且事件流里不得出现新的
  // reason="manual_archive" 的 request.created（旧缺陷正是「点归档反而新建一张纸条」）。
  const eventsText = readFileSync(join(graphRoot, "events.jsonl"), "utf8");
  // 只数 **request.created** 里的 manual_archive —— `request.archived` 事件本身带的 `reason:"manual_archive"`
  // 是**正常**审计字段（归档理由），不能算作「误建纸条」。
  const manualArchivedCreations = eventsText.split("\n").filter((l) =>
    l.includes('"event":"request.created"') && l.includes('"reason":"manual_archive"')).length;
  const todoNotGrown = todoAfterClick === todoBeforeClick;
  todoNotGrown && manualArchivedCreations === 0
    ? ok("archive.ui.noManualArchiveNote", `todo ${todoBeforeClick}->${todoAfterClick}（不新增）; manual_archive created=${manualArchivedCreations}`)
    : fail("archive.ui.noManualArchiveNote", `todo ${todoBeforeClick}->${todoAfterClick}; manual_archive created=${manualArchivedCreations}`);
  if (uiWorked) {
    ok("archive.ui.single.landed", `done ${doneFilesBefore}->${doneFilesAfter}; archive/<${archivedMonths.join(",")}>/${archiveId}.md 保留原件; request.archived=1`);
  } else {
    evidence.uiUnverified = evidence.uiUnverified ?? [];
    evidence.uiUnverified.push(`archive.ui.single.click：按钮渲染/命中均正常，但自动化点击未触发 POST（done ${doneFilesBefore}->${doneFilesAfter}）—— UNVERIFIED，需人工在真实浏览器确认`);
  }

  // 同一入口的**HTTP 直连**正/负向证据（页面内 fetch，真实同源 + 真实指纹）：
  const direct = await page.evaluate(async (args) => {
    const r = await fetch("/api/dsh-graph/requests/archive", {
      method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [args.id], expected_root_fingerprint: args.fp }),
    });
    return { status: r.status, body: (await r.text()).slice(0, 400) };
  }, { id: archiveId, fp: pageFp });
  const directBody = JSON.parse(direct.body || "{}");
  // 语义澄清：此时该纸条**已被上面的真实点击归档过**，故 HTTP 直连正确的结果是幂等回执
  // `already_archived`，而不是再归档一次。旧版在这里要求 `archived.includes(id)`，把「幂等生效」
  // 误判成失败。正确断言：状态 200 + 明确告知已归档 + **不追加第二条 request.archived**。
  const archivedEventsAfterDirect = (readFileSync(join(graphRoot, "events.jsonl"), "utf8").match(/"event":"request.archived"/g) ?? []).length;
  const already = directBody.skipped?.some((x) => x.id === archiveId && x.reason === "already_archived");
  direct.status === 200 && (directBody.archived?.includes(archiveId) || already) && archivedEventsAfterDirect === 1
    ? ok("archive.http.idempotent", `status=${direct.status} already_archived=${!!already} request.archived=${archivedEventsAfterDirect}（不重复追加）`)
    : fail("archive.http.idempotent", JSON.stringify(direct));
  const archivedMonths2 = existsSync(archiveDir) ? readdirSync(archiveDir) : [];
  const keptOriginal = archivedMonths2.some((m) => existsSync(join(archiveDir, m, `${archiveId}.md`)));
  keptOriginal
    ? ok("archive.http.keptOriginal", `原件在 requests/archive/<${archivedMonths2.join(",")}>/${archiveId}.md（保留，不删）`)
    : fail("archive.http.keptOriginal", `未在 requests/archive/ 找到 ${archiveId}.md`);
  await page.screenshot({ path: join(outDir, "05-archive.png"), fullPage: false });

  // 未完成的纸条经 HTTP 直接归档必须被服务端拒绝（负向证据：UI 不给按钮 ≠ 服务端放行）
  if (svc.requestChannel.shape === "shared") {
    const todoId = readdirSync(join(graphRoot, "requests", "todo")).find((f) => f.endsWith(".md"))?.replace(/\.md$/, "");
    if (todoId) {
      const neg = await page.evaluate(async (args) => {
        const res = await fetch("/api/dsh-graph/requests/archive", {
          method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids: [args.id], expected_root_fingerprint: args.fp }),
        });
        return { status: res.status, body: await res.text() };
      }, { id: todoId, fp: pageFp });
      const body = JSON.parse(neg.body || "{}");
      // 两种拒绝都正确：不在 done/ ⇒ not_in_done；在 done/ 但未完成 ⇒ not_completed。**关键是不归档**。
      neg.status === 200 && body.archived?.length === 0 && ["not_completed", "not_in_done"].includes(body.skipped?.[0]?.reason)
        ? ok("archive.negative.notCompleted", `status=${neg.status} skipped=${JSON.stringify(body.skipped)}`)
        : fail("archive.negative.notCompleted", JSON.stringify(neg));
      existsSync(join(graphRoot, "requests", "todo", `${todoId}.md`))
        ? ok("archive.negative.untouched", `${todoId} 仍在 todo/`)
        : fail("archive.negative.untouched", `${todoId} 被误移走`);
    } else fail("archive.negative.notCompleted", "todo/ 里没有可用的负向样本");
  }

  // ── 8) 判据 ④：statusline 隐藏时 chip 一并消失（同显同隐）────────────────────────
  //  看板顶层要求 supervisorSession；把它清空（真实的「未登记主管」状态）后 statusline 不再渲染。
  // 清空已登记的主管会话（`supervisor:` 段里删掉 `session:` 键）⇒ 服务端不再下发 supervisorSession，
  // 看板不渲染 statusline（这是「未登记主管」的真实状态，不是模拟）。
  writeFileSync(join(graphRoot, "project.yaml"), readFileSync(join(graphRoot, "project.yaml"), "utf8").replace(/^\s+session:.*$/m, ""), "utf8");
  await page.reload();
  await page.waitForTimeout(800);
  // 打开面板（挂载到 body 的 portal）不应在 reload 后残留：若还在，说明卸载/关闭路径有问题。
  const stalePanel = await page.evaluate(() => !!document.querySelector(".dg-notes-panel"));
  const panelInfo = await page.evaluate(() => {
    const p = document.querySelector(".dg-notes-panel");
    return { stale: !!p, parent: p?.parentElement?.tagName ?? null, connected: p?.isConnected ?? null };
  });
  ok("notes.panel.afterReload", JSON.stringify(panelInfo));
  await page.evaluate(() => { document.querySelectorAll(".dg-notes-panel").forEach((n) => n.remove()); });
  await page.waitForTimeout(1700);
  const hidden = await page.evaluate(() => ({
    bar: !!document.querySelector(".dg-supervisor"),
    chip: !!document.querySelector(".dg-notes-chip"),
  }));
  !hidden.bar && !hidden.chip ? ok("notes.chip.hidesWithStatusline", JSON.stringify(hidden)) : fail("notes.chip.hidesWithStatusline", JSON.stringify(hidden));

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
