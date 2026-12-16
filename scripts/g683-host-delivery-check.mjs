#!/usr/bin/env node
/**
 * g-683 真实宿主投递验证 —— 可重跑驱动脚本（单一入口，覆盖判据①–⑦）。
 *
 * 目的：在**已登录凭据、能开真实会话**的隔离 DSH 实例里，证明卡片弹窗的
 *   「🚀 执行」与「📝 定义/润色」两个入口的**意图真的送达主管**（不再只验「入口存在」）。
 *
 * 本脚本取代 att-001 证据包里**不可重跑**的手工命令块：
 *   · att-001 用 `cd .worktrees/g-683-att-01/...` 后跟相对路径 ⇒ 相对 workspace 解析，不存在；
 *   · 本脚本的每一条路径都由 `REPO_ROOT` / `WORKTREE` 推导成**绝对路径**并落到 evidence.json。
 *
 * 运行前提（见 README-G683.md 的「从零重跑」）：
 *   1. 实例已在跑：`bash scripts/dsh-test-web.sh 0.2.2-rc.5 --port 3082 [--skip-install]`
 *   2. 脚本自己负责：建独立 git 工作区 → 起看板 → 写宿主会话绑定 → 打开真实会话 → 点击两入口 → 抓证据。
 *
 * 用法（**从 worktree 根执行**，路径已绝对化，可从任意 cwd 运行）：
 *   node scripts/g683-host-delivery-check.mjs [--base URL] [--fresh] [--no-screenshot]
 *
 * 退出码：0 = 判据①–⑦ 全部通过；1 = 有判据未通过（证据仍全量落盘）；2 = 环境不满足。
 *
 * 凭据纪律：密钥**只从 `~/.config/newapi.yaml` 读**，经宿主自己的「Add API Key」UI 表单写入
 *   实例 DSH_HOME（在仓库 tmp/ 内、git check-ignore 命中）；脚本自身**不打印、不落盘**任何密钥，
 *   证据文件里只记 `key_len` 与端点 host。
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  statSync, writeFileSync, writeSync, openSync, closeSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { homedir } from "node:os";

// ── 路径全部绝对化（att-001 的教训：相对路径 + 先 cd = 不可重跑）─────────────────
const SELF = realpathSync(import.meta.dirname);
const WORKTREE = resolve(SELF, "..");                       // <repo>/.worktrees/g-683-att-02
const REPO_ROOT = resolve(WORKTREE, "..", "..");            // 主树（只读；不往这里写任何东西）
const EV_DIR = join(WORKTREE, "tmp", "g683-evidence");      // 证据包（worktree tmp/，gitignore:41）
const RUNTIME_DIR = join(WORKTREE, "tmp", "dsh-test", "0.2.2-rc.5");
const DSH_HOME = join(WORKTREE, "tmp", "dsh-test", "0.2.2", "home");
const INSTANCE_LOG = join(EV_DIR, "web-instance.log");

const argv = process.argv.slice(2);
const argOf = (n, d = "") => { const i = argv.indexOf(`--${n}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const flag = (n) => argv.includes(`--${n}`);

const EV = {
  generated_at: new Date().toISOString(),
  script: "scripts/g683-host-delivery-check.mjs",
  paths: { worktree: WORKTREE, repo_root: REPO_ROOT, evidence_dir: EV_DIR, runtime_dir: RUNTIME_DIR, dsh_home: DSH_HOME },
  criteria: {}, checks: [], failures: [], env: {},
};
const ok = (id, detail) => { EV.criteria[id] = { pass: true, detail }; };
const bad = (id, detail) => { EV.criteria[id] = { pass: false, detail }; EV.failures.push(id); };
const note = (m) => { EV.checks.push(m); console.log("[g683]", m); };

function finish(code) {
  mkdirSync(EV_DIR, { recursive: true });
  writeFileSync(join(EV_DIR, "evidence.json"), JSON.stringify(EV, null, 2));
  const failed = Object.entries(EV.criteria).filter(([, v]) => !v.pass).map(([k]) => k);
  console.log("[g683] evidence →", join(EV_DIR, "evidence.json"));
  console.log("[g683] PASS 判据:", Object.entries(EV.criteria).filter(([, v]) => v.pass).map(([k]) => k).join(",") || "-");
  console.log("[g683] FAIL 判据:", failed.join(",") || "-");
  process.exit(code === 2 ? 2 : failed.length ? 1 : 0);
}

// ── 实例可达性：从实例自己的日志里取「宿主打印的 URL」（含有效 token，不自己拼）─────────
function instanceBase() {
  const explicit = argOf("base");
  if (explicit) return explicit;
  if (!existsSync(INSTANCE_LOG)) return null;
  const m = readFileSync(INSTANCE_LOG, "utf8").match(/dsh web: (http:\/\/\S+)/);
  return m ? m[1] : null;
}

// ── 判据①：隔离实例 + 真实会话 ────────────────────────────────────────────────
function checkIsolation(base) {
  if (!base) { bad("c1", "实例不可达：找不到 dsh web URL（先运行 scripts/dsh-test-web.sh 0.2.2-rc.5 --port 3082 并等待日志出现 `dsh web: http://…`）"); return false; }
  const inTmp = (p, label) => {
    const inside = realpathSync(p).startsWith(realpathSync(join(WORKTREE, "tmp")) + "/");
    if (!inside) bad("c1", `${label} 不在 worktree 的 tmp/ 内：${p}`);
    return inside;
  };
  const a = inTmp(DSH_HOME, "DSH_HOME");
  const b = inTmp(RUNTIME_DIR, "runtime/workspace 根");
  let ignored = "";
  try {
    ignored = execFileSync("git", ["-C", WORKTREE, "check-ignore", DSH_HOME], { encoding: "utf8" }).trim();
  } catch { /* 不命中即空 */ }
  EV.env.dsh_home_gitignored = ignored === "" ? "check-ignore 未命中（将如实记为未命中）" : ignored;
  if (a && b) ok("c1", `DSH_HOME 与 workspace 均在 ${join(WORKTREE, "tmp")} 内；check-ignore=${EV.env.dsh_home_gitignored || "未命中"}`);
  return a && b;
}

// ── 独立 git 工作区（阻断 1 的核心：workspace 自身是仓库根 ⇒ not-ignored）────────────
// 依据 core/root.ts:369-373 —— `worktreeRoot === resolvedWorkspace` ⇒ scratchVerdict="not-ignored"
// ⇒ discoverGitWorktree 返回 info ⇒ resolveCodeWorkspace 非 null ⇒ prepareAttemptWorktree 不再在
// worktree.ts:1076 抛「当前工作区不是 Git 仓库…」。而 tmp/ 被 .gitignore:41 忽略时，
// workspace 作为外层仓库的**子目录**必被判 scratch。故这里在 tmp/ 内 git init 一个**仓库根**。
function ensureGitWorkspace() {
  const ws = join(RUNTIME_DIR, "workspace");
  mkdirSync(ws, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", ws, ...args], { encoding: "utf8" }).trim();
  const isRepo = () => { try { return git("rev-parse", "--show-toplevel") === realpathSync(ws); } catch { return false; } };
  if (!isRepo()) {
    git("init", "-q");
    // 仓库级身份（不依赖用户全局 git config，保证他人可重跑）
    git("config", "user.email", "g683-check@example.invalid");
    git("config", "user.name", "g683 host delivery check");
    writeFileSync(join(ws, "README.md"), "# g-683 host delivery check workspace\n\n仅用于隔离实例内验证派发链路。\n");
    git("add", "-A");
    git("commit", "-q", "-m", "g683: seed workspace (independent repo root)");
  }
  let head = "", toplevel = "";
  try { head = git("rev-parse", "--short", "HEAD"); toplevel = git("rev-parse", "--show-toplevel"); } catch { /* 下面如实记 */ }
  EV.env.git_workspace = { path: ws, toplevel, head, is_repo_root: toplevel === realpathSync(ws) };
  return ws;
}

// ── 看板 seed：**必须写宿主实际解析的图根** `<workspace>/.dsh-graph` ────────────────────
// att-001 把看板 seed 到独立形态的 serve-board 目录，而宿主 resolveCanonicalRoot 解到
// `<workspace>/.dsh-graph`（截图里 Kanban 的 `DEBUG sessionId=…` 就指向它）⇒ 宿主看板 0 goals。
// 本脚本直接写宿主图根，避免两个根漂移。
async function startBoard(ws) {
  const root = join(ws, ".dsh-graph");
  const distRoot = join(WORKTREE, "dist");
  const ops = await import(pathToUrl(join(distRoot, "core", "ops.js")));
  ops.init(root);
  const A = "agent:g683-driver";
  // goal 可能落在 backlog/g-00N.md、versions/<v>/goals/g-00N.md 或 goals/g-00N/（独立目标）
  const listGoals = () => {
    const out = new Set();
    const scan = (d, depth = 0) => {
      if (depth > 3 || !existsSync(d)) return;
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        let st; try { st = statSync(p); } catch { continue; }
        const m = n.match(/^(g-\d+)(\.md)?$/);
        if (m) { out.add(m[1]); continue; }
        if (st.isDirectory() && (n === "versions" || n === "goals" || /^v\d/.test(n))) scan(p, depth + 1);
      }
    };
    scan(join(root, "backlog"));
    scan(join(root, "goals"));
    scan(join(root, "versions"));
    return [...out].sort();
  };
  let ids = listGoals();
  if (!ids.length) {
    const exec = ops.createGoal(root, { title: "g-683 真实宿主投递：🚀 执行入口", type: "task", actor: A });
    const polish = ops.createGoal(root, { title: "g-683 真实宿主投递：📝 定义/润色入口", type: "task", actor: A });
    for (const g of [exec, polish]) {
      ops.setGoalDescription(root, g, "g-683 隔离实例内的入口投递验证目标（仅本实例证据，不改产品代码）。", A);
      ops.setCriteria(root, g, ["入口点击后意图由主管侧可观测（会话 user/message 或 attempt 落盘）"], A);
      // 必须移出 backlog：宿主 /transition 对 backlog 草稿直接 400
      // （实测原文：「目标 g-001 位于 backlog（草稿），不允许阶段迁移；请先排期进入版本或独立目标」）
      ops.moveGoal(root, g, { to: "standalone", actor: A });
    }
    ids = listGoals();
    EV.env.seeded_goals = { exec, polish };
  } else {
    // 复用既有目标时也要保证它们不在 backlog（否则宿主 /transition 必然 400）
    for (const g of ids) {
      try {
        const f = join(root, "backlog", g + ".md");
        if (existsSync(f)) ops.moveGoal(root, g, { to: "standalone", actor: A });
      } catch (e) { EV.env.reuse_move_error = String(e?.message ?? e); }
    }
    EV.env.seeded_goals = { reused: ids };
  }
  EV.env.board_root = root;
  EV.env.board_goals = listGoals();
  return { root, ops, ws };
}

function pathToUrl(p) { return "file://" + p; }

// ── 事件流快照 / 差集（阻断 1 要求：事件流前后差集）────────────────────────────────
const eventsPath = (root) => join(root, "events.jsonl");
function eventsSnapshot(root) {
  if (!existsSync(eventsPath(root))) return [];
  return readFileSync(eventsPath(root), "utf8").split("\n").filter(Boolean).map((l, i) => {
    try { return { i, raw: l, obj: JSON.parse(l) }; } catch { return { i, raw: l, obj: null }; }
  });
}
const eventsDiff = (before, after) => {
  const seen = new Set(before.map((e) => e.raw));
  return after.filter((e) => !seen.has(e.raw));
};

async function main() {
  mkdirSync(EV_DIR, { recursive: true });
  let base = instanceBase();
  if (!checkIsolation(base)) { note("实例未就绪，终止（先起实例）"); finish(2); }
  const ws = ensureGitWorkspace();
  note(`独立 git 工作区：${ws}（HEAD=${EV.env.git_workspace.head}, is_repo_root=${EV.env.git_workspace.is_repo_root}）`);

  const { root, ops } = await startBoard(ws);
  let chromium;
  try { ({ chromium } = await import("playwright")); } catch { note("未安装 playwright"); finish(2); }

  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await ctx.newPage();
  const hooks = { requests: [], console: [] };
  page.on("response", async (r) => {
    const u = r.url();
    if (!/\/api\/dsh-graph\/(start-execution|transition|define-polish)/.test(u)) return;
    let body = "";
    try { body = (await r.text()).slice(0, 4000); } catch { body = "<unreadable>"; }
    hooks.requests.push({ url: u.replace(/token=[^&]+/, "token=<redacted>"), status: r.status(), method: r.request().method(), body });
  });
  page.on("console", (m) => { if (/dsh-graph|error/i.test(m.text())) hooks.console.push(m.text().slice(0, 300)); });

  try {
    // 0. 登录（真实宿主 URL，token 由宿主打印）
    const resp = await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    const hasBoot = await page.evaluate(() => typeof window.__DSH_BOOT__ === "object" && window.__DSH_BOOT__ !== null).catch(() => false);
    EV.env.login = { status: resp?.status(), has_boot: hasBoot };
    if (resp?.status() !== 200 || !hasBoot) { bad("c1", `登录失败 status=${resp?.status()} boot=${hasBoot}`); finish(1); }

    // 0.1 凭据闸门：「Add API Key」表单只在该闸门出现；凭据只从文件读，不打印
    await dismissPreview(page);
    const gate = await gatePresent(page);
    EV.env.credential_gate_at_start = gate;
    if (gate) {
      const cred = readCredentialFile();
      if (!cred.key) { bad("c1", "实例停在凭据闸门，且 ~/.config/newapi.yaml 读取不到 key"); finish(1); }
      EV.env.credential = { source: "~/.config/newapi.yaml", key_len: cred.key.length, endpoint_host: hostOf(cred.url), model: cred.model };
      await page.locator("button", { hasText: "Add API Key" }).first().click();
      await page.waitForTimeout(800);
      await page.locator("input[type=password]").first().fill(cred.key);
      await page.locator("button", { hasText: "Save and continue" }).first().click();
      await page.waitForTimeout(3500);
      EV.env.credential_gate_after_save = await gatePresent(page);
      if (EV.env.credential_gate_after_save) { bad("c1", "保存 API key 后闸门仍在"); finish(1); }
    }

    // 0.2 选 workspace（Edit path 直接填绝对路径，避免逐级双击）
    await chooseWorkspace(page, ws);

    // 1. 真实会话：New Session + 真实 LLM 回合（判据①）
    const sessionId = await openSessionAndProve(page);
    if (!sessionId) { bad("c1", "未能创建真实会话"); finish(1); }
    EV.env.session_id = sessionId;

    // 2. 把会话绑定为 supervisor.session。**必须绑宿主 catalog 里真实存在的会话**：
    //    dsh-api-session-controller 的 resolveTarget 只认 live `sessions` / `summaries`，
    //    绑一个只在磁盘上的旧会话 ⇒ 投递时抛 `sessions.retain: unknown session <id>`（实测）。
    const uiSession = await page.evaluate(() => {
      const row = document.querySelector('[role=treeitem][aria-selected="true"][data-row-key^="session:"]');
      const key = row?.getAttribute("data-row-key") || "";
      // key 形如 `session:session-<uuid>`：只剥掉**第一段**前缀，保留 `session-`（宿主真实会话 id 即 session-<uuid>）
      return key.replace(/^session:/, "").trim() || null;
    });
    EV.env.ui_selected_session = uiSession;
    const bound = bindSupervisor(root, ops, uiSession ?? sessionId);
    EV.env.supervisor_session = bound;
    if (!bound) { bad("c1", "无法写入 supervisor.session"); }

    // 3. 打开卡片弹窗（判据⑥：两入口仍在且可交互）
    await openBoardAndDialog(page, EV.env.seeded_goals.exec ?? EV.env.board_goals[0]);
    const entries = await page.evaluate(() => {
      const btns = [...document.querySelectorAll("button")].map((b) => (b.innerText || "").replace(/\s+/g, " ").trim())
        .filter((t) => /Execute|Define|执行|定义/.test(t));
      return { found: btns, quick: document.querySelectorAll(".dg-quick-actions, .dg-quick-polish, .dg-quick-dispatch").length };
    });
    EV.env.dialog_entries = entries;
    const hasExec = entries.found.some((t) => /^(🚀)\s*(执行|Execute)$/.test(t));
    const hasPolish = entries.found.some((t) => /^(📝)\s*(定义\/润色|Define\/Polish)$/.test(t));
    if (hasExec && hasPolish && entries.quick === 0) ok("c6", `弹窗含 ${JSON.stringify(entries.found)}；泳道快捷按钮数=${entries.quick}（g-678 保持）`);
    else bad("c6", `弹窗入口缺失或泳道快捷按钮回归：${JSON.stringify(entries)}`);
    await shot(page, "01-dialog-entries");

    // 3.5 判据④（反向验证）放在 ② **之前**：执行入口会把目标推进 in_progress，
    //     之后弹窗换成「重新派发」面板，就没有可点的「🚀 执行」确认框了（这不是缺陷，是状态驱动渲染）。
    const negRes = await negativeControl(page, root);
    EV.env.negative = negRes;
    if (negRes.ok) ok("c4", negRes.detail); else bad("c4", negRes.detail);

    // 4. 判据②：🚀 执行 —— 点击 → 响应对照 + 事件差集 + attempts/ 痕迹
    const execRes = await clickExec(page, root, ws, sessionId, hooks);
    EV.env.exec = execRes;
    if (execRes.ok) ok("c2", execRes.detail); else bad("c2", execRes.detail);
    await shot(page, "02-after-exec");

    // 5. 判据③：📝 定义/润色 —— 点击 → 发送给主管 → 会话侧可观测
    const polishRes = await clickPolish(page, root, EV.env.seeded_goals.polish ?? EV.env.board_goals.find((g) => g !== EV.env.seeded_goals.exec));
    EV.env.polish = polishRes;
    if (polishRes.ok) ok("c3", polishRes.detail); else bad("c3", polishRes.detail);
    await shot(page, "03-after-polish");

    // 7. 判据⑤：凭据纪律（实例 .env 600 / 仓库 grep 0 命中 / check-ignore）
    const credRes = await checkCredentialDiscipline();
    EV.env.credential_discipline = credRes;
    if (credRes.ok) ok("c5", credRes.detail); else bad("c5", credRes.detail);

    // 8. 判据⑦：截图落地（每个自报截图都须 ls 可见，阻断 2）
    const shots = await verifyShots();
    EV.env.shots_verified = shots;
    if (shots.ok) ok("c7", shots.detail); else bad("c7", shots.detail);

    EV.env.network_calls = hooks.requests;
    console.log("[g683] ②:", JSON.stringify(EV.env.exec).slice(0, 500));
    console.log("[g683] ③:", JSON.stringify(EV.env.polish).slice(0, 500));
  } catch (e) {
    EV.env.error = String(e?.stack ?? e).slice(0, 2000);
    if (!EV.criteria.c1) bad("c1", `脚本异常：${String(e?.message ?? e)}`);
  } finally {
    EV.env.network_calls = hooks.requests;
    EV.env.console = hooks.console.slice(-20);
    await browser.close().catch(() => {});
    finish(EV.env.error ? 1 : 0);
  }
}

// ── UI 小工具 ──────────────────────────────────────────────────────────────────
async function dismissPreview(page) {
  const c = page.locator("button", { hasText: /^Continue$/ }).first();
  if (await c.count()) { await c.click().catch(() => {}); await page.waitForTimeout(500); }
}
async function gatePresent(page) {
  return page.evaluate(() => [...document.querySelectorAll("button")].some((b) => /Add API Key|Sign in/i.test(b.innerText || "")));
}
async function chooseWorkspace(page, ws) {
  const open = page.locator('[role=dialog]').first();
  if (await open.count()) { await page.keyboard.press("Escape").catch(() => {}); await page.waitForTimeout(400); }
  const cw = page.locator("button", { hasText: /Choose workspace/ }).first();
  if (!(await cw.count())) { EV.env.workspace_already = true; return; }
  await cw.click();
  await page.waitForTimeout(900);
  await page.locator('[aria-label="Edit path"]').first().click();
  await page.waitForTimeout(300);
  const inp = page.locator('[role=dialog] input[aria-label="Edit path"]').first();
  await inp.fill(ws);
  await inp.press("Enter");
  await page.waitForTimeout(1000);
  await page.locator('[role=dialog] button', { hasText: /^Open$/ }).first().click();
  await page.waitForTimeout(2200);
  EV.env.workspace_chosen = ws;
}
async function openSessionAndProve(page) {
  const ns = page.locator("button", { hasText: /^New Session$/ }).first();
  if (await ns.count()) { await ns.click(); await page.waitForTimeout(2500); }
  const box = page.locator("textarea, [contenteditable=true]").first();
  if (!(await box.count())) return null;
  await box.click();
  await box.fill("请只回复一句：会话已就绪");
  await page.keyboard.press("Enter");
  const t0 = Date.now();
  let replied = false;
  while (Date.now() - t0 < 90_000) {
    await page.waitForTimeout(2000);
    const txt = await page.evaluate(() => document.body.innerText || "");
    if (/会话已就绪/.test(txt.replace("请只回复一句：会话已就绪", ""))) { replied = true; break; }
  }
  EV.env.llm_reply_ok = replied;
  await shot(page, "00-real-session");
  const selected = await page.evaluate(() => {
    const row = document.querySelector('[role=treeitem][aria-selected="true"][data-row-key^="session:"]');
    return (row?.getAttribute("data-row-key") || "").replace(/^session:/, "") || null;
  });
  EV.env.session_id_source = selected ? "宿主会话列表选中行" : "磁盘最新会话文件（兜底）";
  return selected ?? readNewestSessionId();
}
function readNewestSessionId() {
  const dir = join(DSH_HOME, "sessions");
  if (!existsSync(dir)) return null;
  const best = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (/\.(jsonl|zst|zstd)$/.test(n)) best.push({ p, m: st.mtimeMs });
    }
  };
  walk(dir, 0);
  best.sort((a, b) => b.m - a.m);
  return best[0] ? best[0].p : null;
}
function bindSupervisor(root, ops, sessionId) {
  const raw = String(sessionId ?? "").trim();
  if (!raw) return null;
  // 宿主真实会话 id 是 `session-<uuid>`（磁盘目录同名）；只补前缀，**不剥**前缀
  const id = /^session-[0-9a-f-]{36}$/i.test(raw) ? raw : (raw.match(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i) ? `session-${raw}` : null);
  if (!id) return null;
  ops.writeSupervisorSession(root, id, "agent:g683-driver");
  return id;
}
async function openBoardAndDialog(page, goalId) {
  // 看板在会话的 tab 条里（截图实测：Chat / Trajectory / Kanban）。
  const tab = page.getByRole("tab", { name: /Kanban/i }).first();
  if (await tab.count()) { await tab.click({ timeout: 5000 }).catch(() => {}); }
  else {
    const t2 = page.locator("text=Kanban").first();
    if (await t2.count()) await t2.click({ timeout: 5000 }).catch(() => {});
  }
  await page.waitForTimeout(2500);
  // backlog 泳道是折叠的（截图：「▶ backlog · N goals」）——要点卡片：先展开 backlog
  const collapsed = page.locator("text=/backlog · \\d+ goals/").first();
  if (await collapsed.count()) { await collapsed.click().catch(() => {}); await page.waitForTimeout(1500); }
  const all = page.locator("[data-goal-id]");
  const total = await all.count();
  const card = goalId ? page.locator(`[data-goal-id="${goalId}"]`).first() : all.first();
  const n = await card.count();
  // 点卡片**左上角标题区**：卡片中部/右侧可能挂着子卡片或粘贴面板，会吃掉点击
  let opened = null;
  if (n) {
    // 卡片是 draggable：mouse.click 可能被拖拽判定吃掉 ⇒ 用 DOM .click()（与拖拽互不干扰）
    await page.evaluate((id) => {
      const el = document.querySelector(`[data-goal-id="${id}"]`);
      if (el) el.click();
    }, goalId ?? (await card.getAttribute("data-goal-id")));
    await page.waitForTimeout(1800);
    // 校验：当前打开的详情弹窗标题是否就是目标 id（防止点到别的卡片而误判）
    opened = await page.evaluate(() => {
      // dgOverlay 用 ReactDOM.createPortal 挂到 document.body（无固定 class）⇒ 找含「Details」页签的层
      const nodes = [...document.body.querySelectorAll("div")].filter((d) => {
        const t = d.innerText || "";
        return t.includes("Details") && /\bg-\d{3,}\b/.test(t) && d.querySelector("button");
      });
      const d = nodes.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length)[0];
      const t = (d?.innerText || "").slice(0, 400);
      // 弹窗第二行形如「g-002 | Status: Planning | Lane: Describe ...」——只在这一行里取 id，
      // 否则标题里的「g-683」会被误当成目标 id（这正是首轮误判的原因）
      const line = t.split("\n").map((x) => x.trim()).find((x) => /^g-\d{3,}\b/.test(x)) || "";
      const m = line.match(/^(g-\d{3,})\b/);
      return { goal: m ? m[1] : null, head: line || t.split("\n").slice(0, 2).join(" | ") };
    });
  }
  EV.env.kanban = { tab_found: (await tab.count()) > 0, cards_on_board: total, picked: goalId, picked_found: n > 0, dialog_for: opened?.goal ?? null };
  return n > 0 && (!goalId || opened?.goal === goalId);
}
async function clickExec(page, root, ws, sessionId, hooks) {
  const before = eventsSnapshot(root);
  const btn = page.locator("button").filter({ hasText: /^🚀 (执行|Execute)$/ }).first();
  if (!(await btn.count())) return { ok: false, detail: "弹窗内找不到「🚀 执行」按钮（判据⑥ 已单独记录）" };
  await btn.click();
  await page.waitForTimeout(1200);
  const confirm = page.getByRole("button", { name: /^🚀 (确认执行|Confirm Execute)$/ }).first();
  const res = { clicked: true, confirm_found: await confirm.count() > 0, requests: [] };
  if (res.confirm_found) { await confirm.click(); await page.waitForTimeout(6000); }
  const after = eventsSnapshot(root);
  const diff = eventsDiff(before, after);
  res.events_before = before.length;
  res.events_after = after.length;
  res.events_added = diff.map((e) => e.raw).slice(0, 20);
  res.attempt_events = diff.filter((e) => /"event":"(attempt|dispatch)\./.test(e.raw)).length;
  const attDir = join(root, "goals");
  res.attempts_dirs = [];
  if (existsSync(attDir)) for (const g of readdirSync(attDir)) {
    const a = join(attDir, g, "attempts");
    if (existsSync(a)) res.attempts_dirs.push(...readdirSync(a).map((x) => `${g}/attempts/${x}`));
  }
  res.responses = hooks.requests;
  res.start_execution_status = hooks.requests.filter((r) => /start-execution/.test(r.url)).map((r) => r.status);
  res.ok = res.confirm_found && res.start_execution_status.length > 0;
  res.detail = !res.confirm_found
    ? "点击「🚀 执行」后未出现确认框"
    : res.start_execution_status.length === 0
      ? "确认框出现并点击，但未捕获到 POST /start-execution 响应（调用可能在确认框之前就被 400 拦下）"
      : `确认执行已点击；POST /start-execution → ${res.start_execution_status.join(",")}；` +
        `事件 ${res.events_before}→${res.events_after}，attempt/dispatch 新增 ${res.attempt_events}，attempts/=${res.attempts_dirs.length}`;
  return res;
}
async function shot(page, name) {
  if (flag("no-screenshot")) return;
  const p = join(EV_DIR, `${name}.png`);
  await page.screenshot({ path: p, fullPage: false }).catch(() => {});
  EV.env.shots = [...(EV.env.shots ?? []), p];
}


// 关掉所有 dsh-graph 覆盖层（目标详情弹窗 / 确认框），直到看板卡片可再次命中。
async function closeOverlays(page) {
  for (let i = 0; i < 4; i++) {
    const hasClose = await page.locator(".dg-close").count();
    if (hasClose) {
      const closers = page.locator(".dg-close");
      for (let k = await closers.count() - 1; k >= 0; k--) {
        await closers.nth(k).click({ force: true }).catch(() => {});
        await page.waitForTimeout(300);
      }
    }
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(500);
    const blocked = await page.evaluate(() => {
      const el = document.querySelector('[data-goal-id]');
      if (!el) return true;
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(20, r.height / 2));
      return !el.contains(top);
    });
    if (!blocked && !(await page.locator(".dg-close").count())) return true;
  }
  return false;
}

// ── 判据③：📝 定义/润色 ────────────────────────────────────────────────────────
// 弹窗内「📝 定义/润色」→ 填指导意见 →「发送给主管」。送达判据与会话侧一致：
//   直发成功 ⇒ 主管会话出现 user/message（宿主侧 promptSessionQueue）；退回复制 ⇒ 也不算送达。
async function clickPolish(page, root, goalId) {
  // 「📝 定义/润色」只在 draft/planning/collecting/ready 渲染，执行态**按设计隐藏**（不是删除）。
  // 执行入口那步会把 g-001 推进到 in_progress ⇒ 润色必须切到仍在 planning 的目标验证。
  const polishBtn = () => page.locator("button").filter({ hasText: /^(📝|🖊)\s*(定义\/润色|Define\/Polish)/ });

  // 先关掉上一层残留的弹窗（它会拦截卡片点击）；关掉后再重新打开目标卡片
  await closeOverlays(page);
  if (goalId) {
    let okPick = await openBoardAndDialog(page, goalId);
    if (!okPick) return { ok: false, detail: `看板上找不到目标 ${goalId} 的卡片` };
    if (!(await polishBtn().count())) {
      // 卡片未打开或弹窗未就绪：再关一次重开
      await closeOverlays(page);
      okPick = await openBoardAndDialog(page, goalId);
      await page.waitForTimeout(1500);
    }
  }
  const btns = polishBtn();
  if (!(await btns.count())) {
    const seen = await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => (b.innerText || "").trim()).filter((t) => /Execute|Define|执行|定义/.test(t)));
    return { ok: false, detail: `弹窗内找不到「📝 定义/润色」按钮；当前可见入口=${JSON.stringify(seen)}` };
  }
  const btn = btns.first();
  const before = eventsSnapshot(root);
  const sessionBefore = sessionFingerprint();
  // ① 点「📝 定义/润色」只是**展开面板**（mode idle → supervisor），② 面板里再点「发送给主管」才真投递。
  // 源码依据 goal-actions.js:305-308：按钮 onClick 仅切换 mode，真正投递在 openSupervisor()。
  await btn.click();
  await page.waitForTimeout(1200);
  const res = { clicked: true, panel_expanded: false };
  const ta = page.locator("textarea").filter({ hasNot: page.locator("[readonly]") }).first();
  if (await ta.count()) {
    res.panel_expanded = true;
    await ta.fill("请核对判据是否可验证（g-683 驱动脚本）").catch(() => {});
    await page.waitForTimeout(300);
  }
  const send = page.getByRole("button", { name: /^(发送给主管|Send to supervisor)$/ }).first();
  res.send_found = (await send.count()) > 0;
  if (res.send_found) { await send.click(); await page.waitForTimeout(6000); }
  const after = eventsSnapshot(root);
  const diff = eventsDiff(before, after);
  res.events_added = diff.map((e) => e.raw).slice(0, 10);
  res.session_before_files = sessionBefore.size;
  res.session_after_files = sessionFingerprint().size;
  res.session_size_changed = [...sessionBefore.entries()].filter(([k, v]) => sessionFingerprint().get(k) !== v).length;
  // 解码 zstd 后在全部会话里找模板首行（中/英模板都含「主管处理请求」/「supervisor request」）
  res.materialized = grepSessions("主管处理请求", "polish-materialized");
  res.materialized_en = grepSessions("处理请求", "polish-materialized-en");
  res.inbox_spliced = grepSessions("agent/inbox/spliced", "polish-inbox");
  res.ok = res.send_found && (res.materialized.length > 0 || res.materialized_en.length > 0);
  res.detail = !res.panel_expanded
    ? "点「📝 定义/润色」后未展开面板（找不到指导意见输入框）"
    : !res.send_found
      ? "面板已展开但找不到「发送给主管」按钮"
      : res.ok
        ? `「发送给主管」已点击；解码 zstd 后在 ${res.materialized.length + res.materialized_en.length} 个会话里找到主管处理请求正文` +
          `（首个命中 seq=${(res.materialized[0] ?? res.materialized_en[0])?.seqs?.[0]?.seq ?? "n/a"}）`
        : `「发送给主管」已点击，但解码后所有会话均无主管处理请求正文（materialized=0, inbox_spliced=${res.inbox_spliced.length}）——如实记为未送达`;
  return res;
}

// 会话目录指纹（绝对路径 → 字节数）；只读，不解压。
function sessionFingerprint() {
  const out = new Map();
  const dir = join(DSH_HOME, "sessions");
  if (!existsSync(dir)) return out;
  const walk = (d, depth) => {
    if (depth > 4) return;
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (/\.(jsonl|zst|zstd)$/.test(n)) out.set(p, st.size);
    }
  };
  walk(dir, 0);
  return out;
}
// 会话是 session.v4.jsonl.zstd（zstd 压缩）——必须解码后再找，明文 grep 必然 0 命中。
// 解码走系统 `zstdcat`（脚本不引第三方依赖）；解码产物落到证据包 decoded/ 供人工复核。
function decodeSession(p) {
  try { return execFileSync("zstdcat", [p], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }); }
  catch { try { return execFileSync("zstd", ["-dc", p], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }); } catch { return ""; } }
}
function grepSessions(needle, saveAs) {
  const hits = [];
  const decodedDir = join(EV_DIR, "decoded");
  mkdirSync(decodedDir, { recursive: true });
  for (const [p] of sessionFingerprint()) {
    const txt = decodeSession(p);
    if (!txt) continue;
    if (saveAs) {
      writeFileSync(join(decodedDir, `${saveAs}-${p.split("/").slice(-2, -1)[0]}.jsonl`), txt);
    }
    if (txt.includes(needle)) hits.push({ file: p, session: p.split("/").slice(-2, -1)[0], seqs: extractSeqs(txt, needle) });
  }
  return hits;
}
// 从解码后的 jsonl 里取命中行的 seq / time / 首行正文片段
function extractSeqs(txt, needle) {
  const out = [];
  const lines = txt.split("\n");
  for (const line of lines) {
    if (!line.includes(needle)) continue;
    try {
      const o = JSON.parse(line);
      const seq = o.seq ?? o.index ?? o.n ?? null;
      const time = o.time ?? o.ts ?? o.timestamp ?? null;
      const text = JSON.stringify(o).slice(0, 240);
      out.push({ seq, time, kind: o.type ?? null, text });
    } catch { out.push({ raw: line.slice(0, 200) }); }
  }
  return out.slice(0, 6);
}

// ── 判据④：反向验证 ────────────────────────────────────────────────────────────
async function negativeControl(page, root) {
  const before = eventsSnapshot(root);
  const btn = page.locator("button").filter({ hasText: /^🚀 (执行|Execute)$/ }).first();
  if (!(await btn.count())) return { ok: false, detail: "无法进行反向对照：弹窗内无「🚀 执行」" };
  await btn.click();
  await page.waitForTimeout(1000);
  const cancel = page.getByRole("button", { name: /^(取消|Cancel)$/ }).first();
  const hasCancel = (await cancel.count()) > 0;
  if (hasCancel) { await cancel.click(); await page.waitForTimeout(1500); }
  const after = eventsSnapshot(root);
  const diff = eventsDiff(before, after);
  const dispatched = diff.filter((e) => /"event":"(attempt|dispatch)\./.test(e.raw));
  const res = { has_cancel: hasCancel, events_before: before.length, events_after: after.length, added: diff.length, attempt_events: dispatched.length };
  res.ok = hasCancel && dispatched.length === 0;
  res.detail = hasCancel
    ? `点「取消」后事件 ${before.length}→${after.length}（新增 ${diff.length}，attempt/dispatch=${dispatched.length}）——未产生派发`
    : "确认框中未找到「取消」按钮";
  return res;
}

// ── 判据⑤：凭据纪律 ────────────────────────────────────────────────────────────
async function checkCredentialDiscipline() {
  const res = { checks: [] };
  // 凭据落点按宿主实际行为判定：可能写 .env，也可能写 .credentials.yaml（凭据库）。
  // 两者存在哪个就查哪个的权限；都没命中时如实记「未定位到凭据文件」并判 FAIL（不默许）。
  const credFiles = [join(DSH_HOME, ".env"), join(DSH_HOME, ".credentials.yaml")].filter((f) => existsSync(f));
  for (const f of credFiles) {
    const mode = statSync(f).mode & 0o777;
    res.checks.push({ name: `${basename(f)} 权限`, mode: mode.toString(8), ok: mode === 0o600 });
  }
  if (!credFiles.length) {
    res.checks.push({ name: "凭据文件", note: "未定位到 .env/.credentials.yaml", ok: false });
  }
  const cred = readCredentialFile();
  if (cred.key) {
    let tracked = "";
    try {
      tracked = execFileSync("git", ["-C", WORKTREE, "grep", "-l", "-F", cred.key], { encoding: "utf8" }).trim();
    } catch { tracked = ""; }
    res.checks.push({ name: "仓库跟踪文件内 key 明文", hits: tracked ? tracked.split("\n").length : 0, ok: tracked === "" });
    let inEvidence = 0;
    for (const f of readdirSync(EV_DIR)) {
      try { if (readFileSync(join(EV_DIR, f), "utf8").includes(cred.key)) inEvidence++; } catch { /* 二进制跳过 */ }
    }
    res.checks.push({ name: "证据包内 key 明文", hits: inEvidence, ok: inEvidence === 0 });
  }
  try {
    const ig = execFileSync("git", ["-C", WORKTREE, "check-ignore", DSH_HOME], { encoding: "utf8" }).trim();
    res.checks.push({ name: ".worktrees 被忽略", rule: ig.split("\t")[0] || "未命中", ok: ig !== "" });
  } catch {
    res.checks.push({ name: ".worktrees 被忽略", rule: "check-ignore 未命中", ok: false });
  }
  res.ok = res.checks.every((c) => c.ok);
  res.detail = res.checks.map((c) => `${c.name}=${c.ok ? "OK" : "FAIL"}${c.mode ? `(${c.mode})` : ""}${c.hits !== undefined ? `(hits=${c.hits})` : ""}`).join("; ");
  return res;
}

// ── 判据⑦：截图存在性（阻断 2：不许报告不存在的文件）──────────────────────────────
async function verifyShots() {
  const shots = EV.env.shots ?? [];
  if (!shots.length) return { ok: false, detail: "--no-screenshot 生效或无截图产出" };
  const rows = shots.map((p) => {
    const st = existsSync(p) ? statSync(p) : null;
    return { path: p, exists: !!st, bytes: st?.size ?? 0 };
  });
  const okAll = rows.every((r) => r.exists && r.bytes > 0);
  return { ok: okAll, rows, detail: rows.map((r) => `${relative(EV_DIR, r.path)} ${r.exists ? r.bytes + "B" : "缺失"}`).join("; ") };
}

function readCredentialFile() {
  const f = join(homedir(), ".config", "newapi.yaml");
  if (!existsSync(f)) return {};
  const y = readFileSync(f, "utf8");
  return {
    key: (y.match(/^key:\s*(\S+)/m) || [])[1],
    url: (y.match(/^url:\s*(\S+)/m) || [])[1],
    model: (y.match(/^model:\s*(\S+)/m) || [])[1],
  };
}
function hostOf(u) { try { return new URL(u).host; } catch { return "n/a"; } }

await main();
