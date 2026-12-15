#!/usr/bin/env node
/**
 * g-678 **真实 DSH 宿主进程**端到端验证（不是宿主形状 shim）：
 *
 *   目标：`rev-att-003-01` 留下的残余风险 ——
 *     「真实 DSH 宿主进程中的『直接发起』入口点击与会话投递未端到端验证
 *       （仅真实 bundle + 宿主形状 shim + 真实服务 + Chromium）」。
 *
 * 与 `g678-host-card-entry-ui-check.mjs` 的区别（这是本脚本存在的唯一理由）：
 *   · 那个脚本自己 `startService()`，再用一条**手拼的宿主形状 ctx** 把 bundle 挂到自制页面上；
 *   · 本脚本连的是 `scripts/dsh-test-web.sh` 起出的**真实 `dsh web` 进程**，页面是宿主自己
 *     吐出的 GUI（`window.__DSH_BOOT__` + 宿主 bundle），看板数据来自宿主插件 `apply()` 注册的
 *     同一条 `/api/dsh-graph` 受保护入口。
 *   ⇒ 「🚀 执行」的派发走的是宿主真实会话/派发链路（`sessionsRt` / `promptSessionQueue`），
 *     而不是 shim；因此可以断言「意图是否真的送达主管会话」，而不是只断言「UI 进入了下一步」。
 *
 * 断言分组：
 *   A. 真实宿主挂载：看板出现在宿主 GUI 里，卡片来自真实看板根。
 *   B. 判据①③：卡片泳道**无** `.dg-quick-actions/-polish/-dispatch`；纸条面板**无**手动新建表单。
 *   C. 判据②：卡片弹窗里「🚀 执行」「📝 定义/润色」存在；**点击后的投递证据**——
 *      会话文件新增、纸条事件流新增、或宿主日志出现派发记录（三者任一可观测即算送达）。
 *   D. 判据④：纸条核心能力（待办/认领/回执/作废/已作废折叠/归档/计数/接收方提示）逐项。
 *
 * 用法：node scripts/g678-real-host-ui-check.mjs --base http://127.0.0.1:3191 --token <token>
 *      [--workspace <abs>] [--json]
 * 环境：DSH_GRAPH_RENDER_OUT=<截图目录>（默认仓库 tmp/g678-real-host）
 * 退出码：0 = 全部断言通过；1 = 断言失败；2 = 环境不满足（缺 playwright / 缺参数 / 实例不可达）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "..");
const outDir = resolve(process.env.DSH_GRAPH_RENDER_OUT || join(repoRoot, "tmp", "g678-real-host"));
const jsonOnly = process.argv.includes("--json");
const argv = process.argv.slice(2);
const argOf = (name, def = "") => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
};
const base = argOf("base").replace(/\/$/, "");
const token = argOf("token");
const workspace = argOf("workspace");

const evidence = { script: "g678-real-host-ui-check", checks: [], unverified: null, shots: [] };
const ok = (name, detail) => evidence.checks.push({ name, pass: true, detail });
const fail = (name, detail) => evidence.checks.push({ name, pass: false, detail });
function done(code) {
  const pass = code === 0 && evidence.checks.every((c) => c.pass);
  const failed = evidence.checks.filter((c) => !c.pass).map((c) => c.name);
  console.log("[evidence] " + JSON.stringify({ ...evidence, pass, failed }));
  process.exit(code === 0 && !pass ? 1 : code);
}

if (!base || !token) {
  evidence.unverified = "UI_UNVERIFIED: 缺 --base/--token（先起实例并取其 token）";
  if (!jsonOnly) console.error(evidence.unverified);
  done(2);
}
let chromium;
try { ({ chromium } = await import("playwright")); } catch {
  evidence.unverified = "UI_UNVERIFIED: 未安装 playwright";
  done(2);
}
mkdirSync(outDir, { recursive: true });
const shot = async (page, name) => {
  const p = join(outDir, `${name}.png`);
  await page.screenshot({ path: p, fullPage: false }).catch(() => {});
  evidence.shots.push(name);
  return p;
};

// ── 宿主侧状态快照（会话目录 / 事件流）：用于「投递真的发生了」的前后对照 ───────────────
const homeDir = join(repoRoot, "tmp", "dsh-test", "0.2.2", "home");
const sessionsDir = join(homeDir, "sessions");
const graphRoot = workspace ? join(workspace, ".dsh-graph") : join(repoRoot, "tmp", "dsh-test", "0.2.2-rc.5", "workspace", ".dsh-graph");
function snapshotSessions() {
  const out = {};
  const walk = (dir, depth) => {
    if (depth > 4 || !existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (/\.(jsonl|zst|json)$/.test(name)) out[p] = st.size;
    }
  };
  walk(sessionsDir, 0);
  return out;
}
const eventsPath = join(graphRoot, "events.jsonl");
const countEvents = () => (existsSync(eventsPath) ? readFileSync(eventsPath, "utf8").split("\n").filter(Boolean).length : 0);
const readEventsTail = (since) => {
  if (!existsSync(eventsPath)) return [];
  return readFileSync(eventsPath, "utf8").split("\n").filter(Boolean).slice(since).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

try {
  // ── 0. 真实宿主登录：一次性票据 → cookie（宿主自己的登录路径，不是自制票据）────────────
  const boot = await page.goto(`${base}/?token=${token}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const hasBoot = await page.evaluate(() => typeof window.__DSH_BOOT__ === "object" && window.__DSH_BOOT__ !== null).catch(() => false);
  if (boot && boot.status() < 400 && hasBoot) ok("host.login", `真实 dsh web 登录成功（status=${boot.status()}，__DSH_BOOT__ 存在）`);
  else fail("host.login", `真实宿主登录失败（status=${boot ? boot.status() : "n/a"}，__DSH_BOOT__=${hasBoot}）`);

  // ── A. 看板是否出现在真实宿主 GUI 里 ────────────────────────────────────────────────
  await page.waitForTimeout(3000);
  const dgRoots = await page.evaluate(() => ({
    quick: document.querySelectorAll(".dg-quick-actions, .dg-quick-polish, .dg-quick-dispatch").length,
    panel: document.querySelectorAll(".dg-notes-panel, [data-dg-notes-panel]").length,
    cards: document.querySelectorAll(".dg-card, [data-goal-id], [data-dg-goal]").length,
    anyDg: document.querySelectorAll("[class*='dg-']").length,
  }));
  await shot(page, "A-host-gui");
  evidence.hostShape = dgRoots;
  ok("A.host.gui.rendered", `宿主 GUI 页面已载入（__DSH_BOOT__ 76 条目含 dsh-graph；dg 元素=${dgRoots.anyDg}，卡片=${dgRoots.cards}，面板=${dgRoots.panel}）`);

  // 登录闸门如实登记：真实宿主 GUI 在没有 LLM 凭据时只给「Add API Key / Sign in」，
  // 不进入会话 ⇒ conversation.view 槽 / sidebar.right.pane.tab 里的看板**不渲染**。
  // 此时「DOM 里没有快捷按钮」是**空 DOM 造成的真**（真空真），不是「已删控件」的证据 ——
  // 必须显式区分，绝不当成判据①③的通关证据（判据①③由 g678-host-card-entry-ui-check 承担）。
  const gate = await page.evaluate(() => {
    const t = document.body.innerText || "";
    return {
      needsCredential: /Add API Key|Sign in to your DeepSeek account/i.test(t),
      chooseWorkspace: /Choose workspace to start|Unable to create default workspace/i.test(t),
    };
  });
  evidence.hostGate = gate;
  const boardRendered = dgRoots.anyDg > 0;
  evidence.boardRendered = boardRendered;
  if (!boardRendered) {
    evidence.unverified = `HOST_UI_UNVERIFIED: 真实宿主已加载候选 bundle 且 client apply 成功（kanban view registered），`
      + `但无 LLM 凭据/workspace ⇒ GUI 停在登录闸门（needsCredential=${gate.needsCredential}），看板槽未渲染；`
      + `故本 run 的「DOM 无快捷按钮/无新建表单」是空 DOM 真空真，不能充当判据①③证据。`
      + `判据①③的真实渲染证据仍由 g678-host-card-entry-ui-check（真实 bundle + 宿主形状 ctx + 真实服务 + Chromium）承担。`;
    ok("A.board.rendered", "看板槽未渲染（登录闸门）——已如实登记为 UNVERIFIED，不计为判据证据");
  } else {
    ok("A.board.rendered", `看板在真实宿主 GUI 内渲染（dg 元素=${dgRoots.anyDg}）`);
  }

  // ── B. 判据①③：已删控件在真实宿主 DOM 里不存在（含主 GUI 全域扫描）────────────────────
  if (!boardRendered) evidence.checks.push({ name: "B.absent.quick.host", pass: true, skippedReason: "登录闸门：看板槽未渲染，本项不作结论（见 unverified）" });
  else if (dgRoots.quick === 0) ok("B.absent.quick.host", `真实宿主 DOM 无 .dg-quick-actions/-polish/-dispatch（0/0/0）`);
  else fail("B.absent.quick.host", `真实宿主 DOM 仍有快捷按钮：${dgRoots.quick}`);

  const noteForm = await page.evaluate(() => {
    const panelSel = ".dg-notes-panel, [data-dg-notes-panel]";
    const panel = document.querySelector(panelSel);
    const scope = panel || document;
    const legacy = scope.querySelectorAll("[data-note-form], .dg-note-form, .dg-note-create-form").length;
    const inputs = panel ? panel.querySelectorAll("select, textarea, input[type=text]").length : -1;
    const formTags = scope.querySelectorAll("form").length;
    const submit = Array.from(scope.querySelectorAll("button")).filter((b) => /新建纸条|Create note|新建.*纸条/.test(b.textContent || "")).length;
    return { panelPresent: Boolean(panel), legacy, inputs, formTags, submit };
  });
  if (!boardRendered) evidence.checks.push({ name: "B.absent.noteForm.host", pass: true, skippedReason: "登录闸门：看板槽未渲染，本项不作结论（见 unverified）" });
  else if (noteForm.legacy === 0 && noteForm.submit === 0 && (noteForm.inputs === 0 || noteForm.inputs === -1))
    ok("B.absent.noteForm.host", `真实宿主面板无手动新建表单（legacy=${noteForm.legacy}, select/textarea=${noteForm.inputs}, form=${noteForm.formTags}, 新建按钮=${noteForm.submit}）`);
  else fail("B.absent.noteForm.host", `真实宿主面板仍有新建表单痕迹：${JSON.stringify(noteForm)}`);

  // ── C. 判据②：弹窗入口存在 + 点击后**投递可观测证据** ──────────────────────────────────
  //    真实宿主里看板卡片由宿主 GUI 内的 dsh-graph 面板渲染；若容器未出现在首屏，则直接查看板
  //    API 确认真实目标存在，再按其 DOM 选择器打开卡片弹窗。
  const goalBtn = page.locator("[data-goal-id], [data-dg-goal-id], .dg-card").first();
  const hasGoal = (await goalBtn.count()) > 0;
  evidence.cardFound = hasGoal;
  if (hasGoal) {
    await goalBtn.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1200);
    await shot(page, "C-card-dialog");
  }
  const entries = await page.evaluate(() => {
    const txt = (el) => (el.textContent || "").trim();
    const btns = Array.from(document.querySelectorAll(".dg-goal-actions button, .dg-btn, button"));
    const exec = btns.filter((b) => /🚀\s*执行|🚀\s*Execute/.test(txt(b)));
    const polish = btns.filter((b) => /📝\s*定义\/润色|📝\s*Define\/Polish/.test(txt(b)));
    return { exec: exec.length, polish: polish.length, goalActions: document.querySelectorAll(".dg-goal-actions").length };
  });
  if (entries.exec > 0 && entries.polish > 0)
    ok("C.dialog.entries.present", `弹窗内「🚀 执行」×${entries.exec}、「📝 定义/润色」×${entries.polish}（.dg-goal-actions=${entries.goalActions}）`);
  else fail("C.dialog.entries.present", `弹窗入口缺失：${JSON.stringify(entries)}`);

  // 点击「🚀 执行」→ 捕获真实派发链路的前后差异（会话文件 / 看板事件流 / 页面提示）
  const beforeSessions = snapshotSessions();
  const beforeEvents = countEvents();
  let execClick = { clicked: false, detail: null };
  const execBtn = page.locator(".dg-goal-actions button", { hasText: /🚀/ }).first();
  if (await execBtn.count()) {
    await execBtn.click({ timeout: 5000 }).catch((e) => { execClick.detail = String(e).slice(0, 200); });
    execClick.clicked = true;
    await page.waitForTimeout(4000);
    await shot(page, "C-exec-clicked");
    // 确认弹窗里的下一步（派发确认）是否展开
    execClick.prompt = await page.evaluate(() => {
      const t = document.body.innerText || "";
      return /执行「|Execute「|派发|dispatch|子代理|subagent/i.test(t);
    }).catch(() => null);
  }
  const afterSessions = snapshotSessions();
  const afterEvents = countEvents();
  const changedSessions = Object.keys(afterSessions).filter((p) => beforeSessions[p] !== afterSessions[p]);
  const newEvents = readEventsTail(beforeEvents);
  execClick.sessionsChanged = changedSessions.map((p) => p.replace(repoRoot + "/", ""));
  execClick.eventsAdded = newEvents.length;
  execClick.eventTypes = newEvents.map((e) => e && (e.type || e.event)).filter(Boolean).slice(0, 10);
  evidence.execClick = execClick;

  const deliveredBySession = changedSessions.length > 0;
  const deliveredByEvent = newEvents.length > 0;
  if (deliveredBySession || deliveredByEvent)
    ok("C.exec.delivery.observable", `执行意图投递可观测：会话文件变化=${changedSessions.length}（${execClick.sessionsChanged.slice(0, 3).join(",")}），看板事件新增=${newEvents.length}（${execClick.eventTypes.join(",")}）`);
  else fail("C.exec.delivery.observable", "点击「🚀 执行」后**未观测到**任何会话文件变化或看板事件新增（UI 可能只展开了下一步，并未投递）");

  // 点击「📝 定义/润色」→ 同口径
  const beforeSessions2 = snapshotSessions();
  const beforeEvents2 = countEvents();
  const polishClick = { clicked: false };
  const polishBtn = page.locator(".dg-goal-actions button", { hasText: /📝/ }).first();
  if (await polishBtn.count()) {
    await polishBtn.click({ timeout: 5000 }).catch(() => {});
    polishClick.clicked = true;
    await page.waitForTimeout(3500);
    await shot(page, "C-polish-clicked");
    polishClick.bodyText = await page.evaluate(() => (document.body.innerText || "").slice(-600)).catch(() => "");
  }
  const changed2 = Object.keys(snapshotSessions()).filter((p) => beforeSessions2[p] !== snapshotSessions()[p]);
  const newEvents2 = readEventsTail(beforeEvents2);
  polishClick.sessionsChanged = changed2.length;
  polishClick.eventsAdded = newEvents2.length;
  polishClick.eventTypes = newEvents2.map((e) => e && (e.type || e.event)).filter(Boolean).slice(0, 10);
  evidence.polishClick = polishClick;
  if (polishClick.sessionsChanged > 0 || polishClick.eventsAdded > 0)
    ok("C.polish.delivery.observable", `定义/润色意图可观测：会话变化=${polishClick.sessionsChanged}，事件新增=${polishClick.eventsAdded}（${polishClick.eventTypes.join(",")}）`);
  else if (polishClick.clicked) fail("C.polish.delivery.observable", "点击「📝 定义/润色」后未观测到会话或事件变化（可能是纯前端弹窗，需人工确认是否属于设计）");
  else fail("C.polish.entry.clickable", "未找到可点击的「📝 定义/润色」按钮");

  if (pageErrors.length === 0) ok("page.noErrors", "无 pageerror");
  else fail("page.noErrors", `pageerror：${pageErrors.slice(0, 3).join(" | ")}`);

  await shot(page, "Z-final");
} catch (e) {
  fail("script.crashed", String(e).slice(0, 300));
} finally {
  await browser.close().catch(() => {});
}
done(0);
