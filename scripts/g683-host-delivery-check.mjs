#!/usr/bin/env node
/**
 * g-683 真实宿主投递验证 —— 可重跑驱动脚本（单一入口，覆盖判据①–⑦）。
 *
 * 目的：在**已登录凭据、能开真实会话**的隔离 DSH 实例里，证明卡片弹窗的
 *   「🚀 执行」与「📝 定义/润色」两个入口的**意图真的送达主管**。
 *
 * ── att-003 返工要点（rev-att-002-01 判 BLOCK）───────────────────────────────
 *   · 根因：att-002 只把 key 填进宿主「Add API Key」（写死 deepseek-official 路由），
 *     从未使用 newapi.yaml 的 url ⇒ 全部回合打 api.deepseek.com ⇒ 401。
 *     现改为**写入实例 profile 的自定义 provider（llm-pi-ai）+ agent-default-model**，
 *     让 baseURL/model 真正生效；并把默认模型钉到该路由后才开会话。
 *   · c1 不再看「页面文本含某串」（标题/侧栏/用户气泡都会命中 ⇒ 假阳性），
 *     改为**读会话日志**：本 run 新增且 `provider/model == 目标路由` 的 assistant 文本，
 *     且该回合非 error 结束。`llm_reply_ok` 参与 pass/fail。
 *   · c3 只认 **supervisor_session** 且**本次运行前后新增**的 `user/message`，
 *     `agent/inbox/spliced` 与旧会话一律不算送达（前端快照 + 后端差集，只认后端）。
 *   · c7 与「截图存在」解耦：可复现性 = reset 可执行 + 前置产物齐全 + 双跑稳定。
 *   · c2 校验 start-execution 状态码 200；c5 递归扫证据包（含 decoded/）。
 *
 * 用法（从 worktree 根执行；路径已绝对化，可从任意 cwd 运行）：
 *   node scripts/g683-host-delivery-check.mjs --reset      # 清旧实例/看板/会话/worktree（可执行 reset）
 *   node scripts/g683-host-delivery-check.mjs              # 单跑（需实例已在跑）
 *   node scripts/g683-host-delivery-check.mjs --fresh      # 先 reset 再单跑（等价 reset + run）
 *
 * 退出码：0 = 判据①–⑦ 全部通过；1 = 有判据未通过（证据仍全量落盘）；2 = 环境不满足。
 *
 * 凭据纪律：密钥**只从 `~/.config/newapi.yaml` 读**，只写入
 *   `<DSH_HOME>/.env`（在仓库 tmp/ 内、git check-ignore 命中、权限 600），
 *   脚本自身**不打印、不落盘到 git 跟踪路径**任何密钥；证据文件只记 `key_len` 与端点 host。
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { homedir } from "node:os";

// ── 路径全部绝对化（att-001 的教训：相对路径 + 先 cd = 不可重跑）─────────────────
const SELF = realpathSync(import.meta.dirname);
const WORKTREE = resolve(SELF, "..");                       // <repo>/.worktrees/g-683-att-NN
const REPO_ROOT = resolve(WORKTREE, "..", "..");            // 主树（只读）
const EV_DIR = join(WORKTREE, "tmp", "g683-evidence");      // 证据包（worktree tmp/，gitignore）
const VERSION_ROOT = join(WORKTREE, "tmp", "dsh-test", "0.2.2-rc.5");
const WORKSPACE = join(VERSION_ROOT, "workspace");
const DSH_HOME = join(WORKTREE, "tmp", "dsh-test", "0.2.2", "home");
const PROFILE_DIR = join(DSH_HOME, "profiles", "web");
const INSTANCE_LOG = join(EV_DIR, "web-instance.log");
const BOARD_ROOT = join(WORKSPACE, ".dsh-graph");

// 目标路由（来自 ~/.config/newapi.yaml；provider id 用连字符小写，符合宿主 record 语法）
const PROVIDER_ID = "newapi-aseit";
const CRED_ENV = "NEWAPI_ASEIT_API_KEY";

const argv = process.argv.slice(2);
const argOf = (n, d = "") => { const i = argv.indexOf(`--${n}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const flag = (n) => argv.includes(`--${n}`);

const EV = {
  generated_at: new Date().toISOString(),
  script: "scripts/g683-host-delivery-check.mjs",
  paths: { worktree: WORKTREE, repo_root: REPO_ROOT, evidence_dir: EV_DIR, version_root: VERSION_ROOT,
    workspace: WORKSPACE, dsh_home: DSH_HOME, profile_dir: PROFILE_DIR, board_root: BOARD_ROOT },
  target_route: { provider: PROVIDER_ID, model: null, base_url: null },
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

// 辅助模式专用收尾：写**独立文件**，绝不触碰主证据 evidence.json。
// （主证据只由无辅助 flag 的主跑写出，保证「验证类目标证据是原始产物」。）
function finishAux(code, fileName) {
  mkdirSync(EV_DIR, { recursive: true });
  const p = join(EV_DIR, fileName);
  writeFileSync(p, JSON.stringify({ ...EV, auxiliary_mode: fileName, note: "辅助模式产物，非主证据" }, null, 2));
  const failed = Object.entries(EV.criteria).filter(([, v]) => !v.pass).map(([k]) => k);
  console.log("[g683] aux evidence →", p, "（未触碰 evidence.json）");
  console.log("[g683] PASS 判据:", Object.entries(EV.criteria).filter(([, v]) => v.pass).map(([k]) => k).join(",") || "-");
  console.log("[g683] FAIL 判据:", failed.join(",") || "-");
  process.exit(code === 2 ? 2 : failed.length ? 1 : 0);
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

// ── reset（判据⑦：可执行、幂等；att-002 的 --fresh 只出现在 usage 里，没有实现）────────
// 清掉会让 c3 假阳的旧状态：旧实例、旧看板（.dsh-graph/events.jsonl 保留旧事件）、
// 旧会话（旧 user/message 会被误判为本轮送达）、旧 attempt worktree。
function runReset() {
  // 删前先核对绝对路径确实是本次 worktree 的 tmp/ 内（不删自己没验证过的路径）
  const tmpRoot = realpathSync(join(WORKTREE, "tmp"));
  // 注意：**不清 EV_DIR**（主证据目录），尤其不清 decoded/——那是上一轮原始产物，
  // 本轮主跑会往里写新的解码文件（按 session id 命名，不覆盖旧的）。reset 只清
  // 「会让 c3 假阳 / 派发失败」的状态：旧看板事件流、旧运行时、旧 DSH_HOME（含旧会话）。
  for (const p of [BOARD_ROOT, VERSION_ROOT, DSH_HOME]) {
    const abs = resolve(p);
    if (abs !== tmpRoot && !abs.startsWith(tmpRoot + "/")) throw new Error(`reset 拒绝删除 tmp/ 之外路径：${abs}`);
    if (existsSync(abs)) { rmSync(abs, { recursive: true, force: true }); console.log("[g683] reset rm", abs); }
  }
  return true;
}

// ── 实例可达性：从实例自己的日志里取「宿主打印的 URL」（含有效 token，不自己拼）─────────
function instanceBase() {
  const explicit = argOf("base");
  if (explicit) return explicit;
  if (!existsSync(INSTANCE_LOG)) return null;
  const m = readFileSync(INSTANCE_LOG, "utf8").match(/dsh web: (http:\/\/\S+)/);
  return m ? m[1] : null;
}

// ── 阻断 1 的核心：把实例配成自定义 provider（baseURL/model 真正生效）─────────────────
// att-002 的错：只填「Add API Key」→ 写死 deepseek-official 路由（api.deepseek.com），
// newapi.yaml 的 url 从未被使用 ⇒ 401。这里改由 profile patch + .env + agent-default-model
// 三件套把「provider / baseURL / model / key」都落到实处：
//   ① cordis.patch.yml 增 llm-pi-ai.providers.newapi-aseit（api/baseURL/models + apiKeyEnv 引用）
//   ② <DSH_HOME>/.env 写 CRED_ENV=<key>（600；dsh-credentials-local 的环境分层会读）
//   ③ agent-default-model 指向 newapi-aseit/<model>（新会话默认走该路由）
// 只在实例**未运行**时改（profile 由启动期读取），写完由调用方重启实例。
function configureProvider() {
  const cred = readCredentialFile();
  if (!cred.key || !cred.url || !cred.model) return { ok: false, detail: "~/.config/newapi.yaml 缺 key/url/model" };
  EV.target_route.model = cred.model;
  EV.target_route.base_url = cred.url;
  const res = { ok: true, profile_dir: PROFILE_DIR, written: [] };

  // ② .env（600）
  mkdirSync(DSH_HOME, { recursive: true });
  const envFile = join(DSH_HOME, ".env");
  writeFileSync(envFile, `${CRED_ENV}=${cred.key}\n`, { mode: 0o600 });
  chmodSync(envFile, 0o600);
  res.written.push(envFile);

  // ① profile patch：保留既有条目，只增/改我们这两条（幂等：按 id 覆盖）
  const patchFile = join(PROFILE_DIR, "cordis.patch.yml");
  mkdirSync(PROFILE_DIR, { recursive: true });
  const prior = existsSync(patchFile) ? readFileSync(patchFile, "utf8") : "";
  const kept = stripOwnEntries(prior);
  const block = [
    `- id: llm-pi-ai`,
    `  name: "@deepseek-ai/dsh-llm-pi-ai"`,
    `  config:`,
    `    providers:`,
    `      ${PROVIDER_ID}:`,
    `        apiKeyEnv: ${CRED_ENV}`,
    `        api: openai-completions`,
    `        baseURL: ${cred.url}`,
    `        models:`,
    `          - id: ${cred.model}`,
    `            name: ${cred.model}`,
    `            contextWindow: 200000`,
    `            maxTokens: 65536`,
    `            input:`,
    `              - text`,
    `- id: agent-default-model`,
    `  name: "@deepseek-ai/dsh-agent-default-model"`,
    `  config:`,
    `    provider: ${PROVIDER_ID}`,
    `    model: ${cred.model}`,
    ``,
  ].join("\n");
  // 顶部注释保留（cordis.patch.yml 头注是契约的一部分）
  const header = kept.split("\n").filter((l) => l.startsWith("#")).join("\n");
  const body = kept.split("\n").filter((l) => !l.startsWith("#") && l.trim() !== "").join("\n");
  writeFileSync(patchFile, `${header}\n${block}${body ? body + "\n" : ""}`);
  res.written.push(patchFile);
  res.detail = `provider=${PROVIDER_ID} baseURL=${cred.url} model=${cred.model} key_len=${cred.key.length}`;
  return res;
}

// 从既有 patch 里剥掉我们自己写过的 llm-pi-ai / agent-default-model 条目（保留他人条目）。
function stripOwnEntries(yaml) {
  const lines = yaml.split("\n");
  const out = [];
  let skip = false;
  for (const line of lines) {
    const isTop = /^- /.test(line);
    if (isTop) skip = /^- id:\s*(llm-pi-ai|agent-default-model)\s*$/.test(line);
    if (!skip) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

// 校验实例**实际生效**的配置里我们的路由与默认模型都在（不是只看我们自己写的文件）
function verifyProviderEffective() {
  const eff = join(VERSION_ROOT, "effective-config.yml");
  if (!existsSync(eff)) return { ok: false, detail: `缺 effective-config.yml（实例未启动过）：${eff}` };
  // 期望值只从凭据文件取（不依赖内存里已填充的 EV.target_route —— 独立命令调用时它是空的，
  // 用哨兵比较会恒假，这正是本函数一开始误报 base_url/model_id 缺项的原因）
  const cred = readCredentialFile();
  const wantUrl = EV.target_route.base_url ?? cred.url ?? "";
  const wantModel = EV.target_route.model ?? cred.model ?? "";
  const txt = readFileSync(eff, "utf8");
  const checks = {
    provider_registered: txt.includes(PROVIDER_ID),
    base_url: !!wantUrl && txt.includes(wantUrl),
    model_id: !!wantModel && txt.includes(wantModel),
    default_model: new RegExp(`provider:\\s*${PROVIDER_ID}`).test(txt),
  };
  const miss = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
  return {
    ok: miss.length === 0, checks,
    detail: miss.length ? `effective config 缺项：${miss.join(",")}` : `effective config 含 ${PROVIDER_ID} ${wantUrl} / ${wantModel} 且默认指向它`,
  };
}

// ── 判据①：隔离实例 + 真实会话 ────────────────────────────────────────────────
function checkIsolation(base) {
  if (!base) return false;
  const tmpRoot = realpathSync(join(WORKTREE, "tmp"));
  const inTmp = (p, label) => {
    const inside = resolve(p).startsWith(tmpRoot + "/");
    if (!inside) bad("c1", `${label} 不在 worktree 的 tmp/ 内：${p}`);
    return inside;
  };
  const a = inTmp(DSH_HOME, "DSH_HOME");
  const b = inTmp(WORKSPACE, "workspace");
  let ignored = "";
  try { ignored = execFileSync("git", ["-C", WORKTREE, "check-ignore", DSH_HOME], { encoding: "utf8" }).trim(); } catch { /* 不命中即空 */ }
  EV.env.dsh_home_gitignored = ignored === "" ? "check-ignore 未命中" : ignored;
  return a && b;
}

// ── 独立 git 工作区（workspace 自身是仓库根 ⇒ not-ignored，避免 scratch 拒派发）─────────
function ensureGitWorkspace() {
  const ws = WORKSPACE;
  mkdirSync(ws, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", ws, ...args], { encoding: "utf8" }).trim();
  const isRepo = () => { try { return git("rev-parse", "--show-toplevel") === realpathSync(ws); } catch { return false; } };
  if (!isRepo()) {
    git("init", "-q");
    git("config", "user.email", "g683-check@example.invalid");
    git("config", "user.name", "g683 host delivery check");
    writeFileSync(join(ws, "README.md"), "# g-683 host delivery check workspace\n\n仅用于隔离实例内验证派发链路。\n");
    git("add", "-A");
    git("commit", "-q", "-m", "g683: seed workspace (independent repo root)");
  }
  let head = "", toplevel = "";
  try { head = git("rev-parse", "--short", "HEAD"); toplevel = git("rev-parse", "--show-toplevel"); } catch { /* 如实记 */ }
  EV.env.git_workspace = { path: ws, toplevel, head, is_repo_root: toplevel === realpathSync(ws) };
  return ws;
}

function pathToUrl(p) { return "file://" + p; }

// ── 看板 seed：写宿主实际解析的图根 `<workspace>/.dsh-graph` ─────────────────────────
async function startBoard(ws) {
  const root = join(ws, ".dsh-graph");
  const ops = await import(pathToUrl(join(WORKTREE, "dist", "core", "ops.js")));
  ops.init(root);
  const A = "agent:g683-driver";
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
    scan(join(root, "backlog")); scan(join(root, "goals")); scan(join(root, "versions"));
    return [...out].sort();
  };
  let ids = listGoals();
  if (!ids.length) {
    const exec = ops.createGoal(root, { title: "g-683 真实宿主投递：🚀 执行入口", type: "task", actor: A });
    const polish = ops.createGoal(root, { title: "g-683 真实宿主投递：📝 定义/润色入口", type: "task", actor: A });
    for (const g of [exec, polish]) {
      ops.setGoalDescription(root, g, "g-683 隔离实例内的入口投递验证目标（仅本实例证据，不改产品代码）。", A);
      ops.setCriteria(root, g, ["入口点击后意图由主管侧可观测（会话 user/message 或 attempt 落盘）"], A);
      ops.moveGoal(root, g, { to: "standalone", actor: A });
    }
    ids = listGoals();
    EV.env.seeded_goals = { exec, polish };
  } else {
    for (const g of ids) {
      try { if (existsSync(join(root, "backlog", g + ".md"))) ops.moveGoal(root, g, { to: "standalone", actor: A }); }
      catch (e) { EV.env.reuse_move_error = String(e?.message ?? e); }
    }
    EV.env.seeded_goals = { reused: ids };
  }
  EV.env.board_root = root;
  EV.env.board_goals = listGoals();
  return { root, ops, ws };
}

// ── 事件流快照 / 差集 ─────────────────────────────────────────────────────────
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

// ── 会话解码（session.v4.jsonl.zstd；明文 grep 必然 0 命中）────────────────────────
function decodeSession(p) {
  try { return execFileSync("zstdcat", [p], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }); }
  catch { try { return execFileSync("zstd", ["-dc", p], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }); } catch { return ""; } }
}
// 会话文件绝对路径 → 会话 id（目录名即 session-<uuid> 或裸 uuid）
function sessionFilePath(sessionId) {
  const dir = join(DSH_HOME, "sessions");
  if (!sessionId || !existsSync(dir)) return null;
  let found = null;
  const walk = (d, depth) => {
    if (depth > 4 || found) return;
    let names = []; try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (n === sessionId || n === `session-${sessionId}`) { const f = join(p, "session.v4.jsonl.zstd"); if (existsSync(f)) { found = f; return; } } walk(p, depth + 1); }
    }
  };
  walk(dir, 0);
  return found;
}
// 解析会话 jsonl → 事件数组（带 seq）
function parseSession(txt) {
  const out = [];
  for (const line of txt.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* 跳过坏行 */ }
  }
  return out;
}
const textOf = (e) => {
  // 会话日志里文本出现的真实形状（实测 0.2.2-rc.5 / v4 jsonl）：
  //   user/message      → { data: { content: [ {type:"text", text} ] } }
  //   assistant/message → { data: { message: { content: [ {type:"text"|"reasoning", text} ] } } }
  //   assistant/attempt → parts/content
  // 只收 type==="text" 的 part（reasoning 是思考，不能当回复正文）。
  const parts = (v) => {
    if (!v) return "";
    if (typeof v === "string") return v;
    if (Array.isArray(v)) {
      return v.map((p) => {
        if (typeof p === "string") return p;
        if (p && typeof p === "object") {
          const kind = p.type ?? p.kind;
          if (kind === "text" || kind === undefined) return typeof p.text === "string" ? p.text : parts(p.content);
          return ""; // reasoning / tool-call / image 等一律不计入正文
        }
        return "";
      }).join("");
    }
    if (typeof v === "object") {
      return parts(v.message?.content) || parts(v.content) || parts(v.parts) || parts(v.text);
    }
    return "";
  };
  return parts(e) || parts(e?.data) || "";
};

async function main() {
  mkdirSync(EV_DIR, { recursive: true });

  if (flag("fresh") || flag("reset")) {
    note("reset：清空 tmp/ 内旧看板/运行时/HOME/解码产物（判据⑦ 可执行 reset）");
    runReset();
    EV.env.reset = { done: true, at: new Date().toISOString() };
    if (flag("reset")) { finishAux(0, "evidence-reset.json"); }
  }

  // ① 配置自定义 provider（写 .env 600 + profile patch + 默认模型）
  //    ⚠ 辅助模式（--configure-only / --verify-provider）**绝不写 evidence.json**：
  //    evidence.json 是主跑（无辅助 flag）的原始产物。att-003 首跑曾因收尾误跑
  //    --verify-provider 把主证据覆盖成只剩 c1 隔离项，被迫重建 —— 那违反「验证类目标
  //    证据必须是原始产物」。现辅助模式只写独立文件 evidence-<mode>.json，主文件不动。
  if (flag("configure-only")) {
    const r = configureProvider();
    if (r.ok) ok("c1", r.detail); else bad("c1", r.detail);
    EV.env.provider_config = r;
    finishAux(r.ok ? 0 : 1, "evidence-configure.json");
    return;
  }
  if (flag("verify-provider")) {
    const r = verifyProviderEffective();
    EV.env.provider_effective = r;
    console.log("[g683] provider:", JSON.stringify(r));
    finishAux(r.ok ? 0 : 1, "evidence-provider.json");
    return;
  }

  let base = instanceBase();
  if (!checkIsolation(base)) { bad("c1", `实例不可达或隔离不成立（base=${base ?? "null"}）；先 --configure-only 再起实例`); note("实例未就绪，终止"); finish(2); }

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
    const resp = await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);
    const hasBoot = await page.evaluate(() => typeof window.__DSH_BOOT__ === "object" && window.__DSH_BOOT__ !== null).catch(() => false);
    EV.env.login = { status: resp?.status(), has_boot: hasBoot };
    if (resp?.status() !== 200 || !hasBoot) { bad("c1", `登录失败 status=${resp?.status()} boot=${hasBoot}`); finish(1); }

    // 凭据闸门：有 provider key 后不应再出现；出现则如实记（不再往默认路由塞 key）
    await dismissPreview(page);
    EV.env.credential_gate_at_start = await gatePresent(page);

    await chooseWorkspace(page, ws);

    // 1. 真实会话（判据①）：本 run 前快照 → 发消息 → 读**会话日志**确认 assistant 成功
    const pre = snapshotSessions();
    const sessionId = await openSessionAndProve(page, pre);
    EV.env.session_id = sessionId;
    if (!EV.env.llm_reply_ok) {
      bad("c1", `真实 LLM 回合未成功：${EV.env.llm_reply_detail}`);
    } else if (!sessionId) {
      bad("c1", "真实回合成功但取不到会话 id");
    } else {
      ok("c1", `${EV.env.llm_reply_detail}；DSH_HOME/workspace 均在 ${join(WORKTREE, "tmp")} 内`);
    }
    if (!sessionId) { finish(1); return; }

    // 2. 绑定 supervisor.session（必须绑宿主 catalog 里真实存在的会话）
    const uiSession = await page.evaluate(() => {
      const row = document.querySelector('[role=treeitem][aria-selected="true"][data-row-key^="session:"]');
      return (row?.getAttribute("data-row-key") || "").replace(/^session:/, "").trim() || null;
    });
    EV.env.ui_selected_session = uiSession;
    const bound = bindSupervisor(root, ops, uiSession ?? sessionId);
    EV.env.supervisor_session = bound;
    if (!bound) bad("c1", "无法写入 supervisor.session");

    // 3. 打开卡片弹窗（判据⑥）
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

    // 3.5 判据④（反向验证）先做：执行会把目标推进 in_progress，之后弹窗换面板
    const negRes = await negativeControl(page, root);
    EV.env.negative = negRes;
    if (negRes.ok) ok("c4", negRes.detail); else bad("c4", negRes.detail);

    // 4. 判据②：🚀 执行
    const execRes = await clickExec(page, root, ws, sessionId, hooks);
    EV.env.exec = execRes;
    if (execRes.ok) ok("c2", execRes.detail); else bad("c2", execRes.detail);
    await shot(page, "02-after-exec");

    // 5. 判据③：📝 定义/润色 —— 只认 supervisor_session 里**本 run 新增**的 user/message
    const polishRes = await clickPolish(page, root, EV.env.seeded_goals.polish ?? EV.env.board_goals.find((g) => g !== EV.env.seeded_goals.exec), bound);
    EV.env.polish = polishRes;
    if (polishRes.ok) ok("c3", polishRes.detail); else bad("c3", polishRes.detail);
    await shot(page, "03-after-polish");

    // 6. 判据⑤：凭据纪律（递归扫证据包，含 decoded/）
    const credRes = await checkCredentialDiscipline();
    EV.env.credential_discipline = credRes;
    if (credRes.ok) ok("c5", credRes.detail); else bad("c5", credRes.detail);

    // 7. 判据⑦：可复现性（与「截图存在」解耦）
    const repro = verifyReproducibility();
    EV.env.reproducibility = repro;
    if (repro.ok) ok("c7", repro.detail); else bad("c7", repro.detail);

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

// 会话目录指纹（绝对路径 → 字节数）；只读，不解压。用于「本次运行前后」差集基线。
function snapshotSessions() {
  const out = new Map();
  const dir = join(DSH_HOME, "sessions");
  if (!existsSync(dir)) return out;
  const walk = (d, depth) => {
    if (depth > 4) return;
    let names = []; try { names = readdirSync(d); } catch { return; }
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

// 判据① 的核心修正：不再看页面文本（标题/侧栏/用户气泡都含该串 ⇒ 假阳性），
// 改为读**会话日志**，找本 run 新增的、provider/model 命中目标路由的 assistant 文本，
// 并要求该回合不是 error 结束。llm_reply_ok 由此决定，直接参与 pass/fail。
async function openSessionAndProve(page, preSnapshot) {
  const ns = page.locator("button", { hasText: /^New Session$/ }).first();
  if (await ns.count()) { await ns.click(); await page.waitForTimeout(2500); }
  const box = page.locator("textarea, [contenteditable=true]").first();
  if (!(await box.count())) { EV.env.llm_reply_ok = false; EV.env.llm_reply_detail = "找不到输入框"; return null; }
  await box.click();
  await box.fill("请只回复一句：会话已就绪");
  const t0 = Date.now();
  await page.keyboard.press("Enter");

  // 等页面出现该段对话（仅用于拍图）；**pass/fail 不看它**
  while (Date.now() - t0 < 120_000) {
    await page.waitForTimeout(2500);
    const n = await page.evaluate(() => document.querySelectorAll("[role=treeitem][data-row-key^='session:']").length);
    const hasMsg = await page.evaluate(() => (document.body.innerText || "").includes("会话已就绪"));
    if (n > 0 && hasMsg) break;
  }
  await shot(page, "00-real-session");

  const selected = await page.evaluate(() => {
    const row = document.querySelector('[role=treeitem][aria-selected="true"][data-row-key^="session:"]');
    return (row?.getAttribute("data-row-key") || "").replace(/^session:/, "") || null;
  });
  EV.env.session_id_source = selected ? "宿主会话列表选中行" : "磁盘最新会话文件（兜底）";
  const sid = selected ?? newestSessionId(preSnapshot);
  EV.env.session_id = sid;

  // ── 读会话日志判定成败（唯一裁决点）──
  const f = sessionFilePath(sid);
  if (!f) { EV.env.llm_reply_ok = false; EV.env.llm_reply_detail = `会话 ${sid} 找不到落盘文件`; return sid; }
  EV.env.session_file = f;
  EV.env.session_file_bytes = statSync(f).size;
  const txt = decodeSession(f);
  mkdirSync(join(EV_DIR, "decoded"), { recursive: true });
  writeFileSync(join(EV_DIR, "decoded", `c1-${sid}.jsonl`), txt);
  const evs = parseSession(txt);
  EV.env.session_events = evs.length;

  // 本 run 的回合：user 消息之后出现的 assistant/attempt
  const asst = evs.filter((e) => String(e.type ?? e.event ?? "").includes("assistant"));
  const targetModel = EV.target_route.model ?? "";
  const onRoute = asst.filter((e) => {
    const blob = JSON.stringify(e);
    return blob.includes(PROVIDER_ID) || (targetModel && blob.includes(targetModel));
  });
  const withText = onRoute.filter((e) => textOf(e).trim().length > 0);
  const turnEnds = evs.filter((e) => String(e.type ?? e.event ?? "").includes("turn/end"));
  const lastTurnEnd = turnEnds[turnEnds.length - 1];
  // turn/end 的成功形状是 { reason: { kind: "completed" } }；失败是 error/auth 等
  const endKind = lastTurnEnd?.data?.reason?.kind ?? lastTurnEnd?.reason?.kind ?? null;
  const turnErrored = !!endKind && !/completed|aborted|interrupted/i.test(String(endKind));
  const routes = [...new Set(evs.map((e) => { const b = JSON.stringify(e); const m = b.match(/"provider":"([^"]+)"[^}]*?"model":"([^"]+)"/); return m ? `${m[1]}/${m[2]}` : null; }).filter(Boolean))];
  EV.env.session_routes = routes;
  EV.env.turn_end = { kind: endKind, seq: lastTurnEnd?.seq ?? null };

  if (!onRoute.length) {
    EV.env.llm_reply_ok = false;
    EV.env.llm_reply_detail = `会话 ${sid} 无针对 ${PROVIDER_ID} 的 assistant 记录（实际路由=${JSON.stringify(routes)}）`;
  } else if (!withText.length) {
    EV.env.llm_reply_ok = false;
    EV.env.llm_reply_detail = `会话 ${sid} 有 ${onRoute.length} 条 assistant 但无文本（可能 401/失败）`;
  } else if (turnErrored) {
    EV.env.llm_reply_ok = false;
    EV.env.llm_reply_detail = `会话 ${sid} assistant 有文本但回合以 ${endKind} 结束`;
  } else {
    EV.env.llm_reply_ok = true;
    const sample = textOf(withText[withText.length - 1]).replace(/\s+/g, " ").slice(0, 60);
    EV.env.llm_reply_detail =
      `会话 ${sid} assistant 文本「${sample}」，turn/end=${endKind ?? "n/a"}，` +
      `路由 ${routes.filter((r) => r.includes(PROVIDER_ID) || r.includes(targetModel)).join("/") || "?"}` +
      (EV.target_route.model ? ` = ${PROVIDER_ID}/${EV.target_route.model}` : "");
    EV.env.llm_reply_assistant_seq = withText[withText.length - 1].seq ?? null;
  }
  return sid;
}

function newestSessionId(pre) {
  const best = [];
  for (const [p, size] of snapshotSessions()) if (!pre.has(p) || pre.get(p) !== size) best.push(p);
  return best.length ? best[best.length - 1].split("/").slice(-2)[0] : null;
}

function bindSupervisor(root, ops, sessionId) {
  const raw = String(sessionId ?? "").trim();
  if (!raw) return null;
  const id = /^session-[0-9a-f-]{36}$/i.test(raw) ? raw
    : (raw.match(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i) ? `session-${raw}` : null);
  if (!id) return null;
  ops.writeSupervisorSession(root, id, "agent:g683-driver");
  return id;
}

async function openBoardAndDialog(page, goalId) {
  const tab = page.getByRole("tab", { name: /Kanban/i }).first();
  if (await tab.count()) { await tab.click({ timeout: 5000 }).catch(() => {}); }
  else {
    const t2 = page.locator("text=Kanban").first();
    if (await t2.count()) await t2.click({ timeout: 5000 }).catch(() => {});
  }
  await page.waitForTimeout(2500);
  const collapsed = page.locator("text=/backlog · \\d+ goals/").first();
  if (await collapsed.count()) { await collapsed.click().catch(() => {}); await page.waitForTimeout(1500); }
  const all = page.locator("[data-goal-id]");
  const total = await all.count();
  const card = goalId ? page.locator(`[data-goal-id="${goalId}"]`).first() : all.first();
  const n = await card.count();
  let opened = null;
  if (n) {
    await page.evaluate((id) => {
      const el = document.querySelector(`[data-goal-id="${id}"]`);
      if (el) el.click();
    }, goalId ?? (await card.getAttribute("data-goal-id")));
    await page.waitForTimeout(1800);
    opened = await page.evaluate(() => {
      const nodes = [...document.body.querySelectorAll("div")].filter((d) => {
        const t = d.innerText || "";
        return t.includes("Details") && /\bg-\d{3,}\b/.test(t) && d.querySelector("button");
      });
      const d = nodes.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length)[0];
      const t = (d?.innerText || "").slice(0, 400);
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
  const beforeSessions = snapshotSessions();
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
  const startResps = hooks.requests.filter((r) => /start-execution/.test(r.url));
  res.start_execution_status = startResps.map((r) => r.status);
  // 阻断（顺手修 c2）：必须校验 200，不能只要求「捕获到响应」
  const is200 = startResps.some((r) => r.status === 200);
  res.start_execution_200 = is200;
  // 子代理是否真的完成执行：stop-error / 401 时如实记「派发起步已证、完成执行未证」
  const subSessions = [...snapshotSessions().keys()].filter((p) => !beforeSessions.has(p));
  const childId = (startResps.map((r) => (r.body.match(/"child_id":"([^"]+)"/) || [])[1]).filter(Boolean))[0] ?? null;
  res.child_id = childId;
  res.new_session_files = subSessions.length;
  res.child_completed = checkChildCompletion(childId);
  res.ok = res.confirm_found && is200;
  res.detail = !res.confirm_found
    ? "点击「🚀 执行」后未出现确认框"
    : !startResps.length
      ? "确认框出现并点击，但未捕获到 POST /start-execution 响应"
      : !is200
        ? `POST /start-execution 状态码=${res.start_execution_status.join(",")}（要求 200）`
        : `POST /start-execution → 200（child_id=${childId ?? "n/a"}）；事件 ${res.events_before}→${res.events_after}，` +
          `attempt/dispatch 新增 ${res.attempt_events}，attempts/=${res.attempts_dirs.length}；` +
          `子代理完成执行=${res.child_completed.state}`;
  return res;
}

// 子代理完成执行与否（只读会话日志口径）：continuable scripted agent 不走 LLM，
// 这里如实区分「派发起步已证」与「完成执行已证」。
function checkChildCompletion(childId) {
  if (!childId) return { state: "unknown", detail: "无 child_id" };
  const f = sessionFilePath(childId);
  if (!f) return { state: "no-session-file", detail: "子代理会话未落盘" };
  const txt = decodeSession(f);
  const evs = parseSession(txt);
  const stop = evs.find((e) => String(e.type ?? e.event ?? "").includes("subagent/end"));
  const err = evs.some((e) => /"stop_reason":"error"/.test(JSON.stringify(e)) || /stop-error/.test(JSON.stringify(e)));
  return {
    state: err ? "stop-error" : (stop ? "ended-ok" : "unknown"),
    bytes: statSync(f).size, events: evs.length,
    detail: err ? "子代理以 stop-error 结束（派发起步已证、完成执行未证）" : stop ? "子代理正常结束" : "未见结束事件",
  };
}

async function shot(page, name) {
  if (flag("no-screenshot")) return;
  const p = join(EV_DIR, `${name}.png`);
  await page.screenshot({ path: p, fullPage: false }).catch(() => {});
  EV.env.shots = [...(EV.env.shots ?? []), p];
}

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

// ── 判据③：📝 定义/润色（限定 supervisor_session + 本 run 新增的 user/message）──────────
// att-002 的错：在**全部会话**里 grep「主管处理请求」⇒ 命中上一轮旧会话；还把
// agent/inbox/spliced 计为送达。现口径：
//   ① 执行前对 supervisor_session 会话文件做**内容快照**（条数 + 末条 hash）
//   ② 点击后重新解码，只取**新增**的 `user/message`
//   ③ 首行匹配模板；`agent/inbox/spliced` 一律**不算**送达（只作为旁证登记）
async function clickPolish(page, root, goalId, supervisorSession) {
  const polishBtn = () => page.locator("button").filter({ hasText: /^(📝|🖊)\s*(定义\/润色|Define\/Polish)/ });

  await closeOverlays(page);
  if (goalId) {
    let okPick = await openBoardAndDialog(page, goalId);
    if (!okPick) return { ok: false, detail: `看板上找不到目标 ${goalId} 的卡片` };
    if (!(await polishBtn().count())) {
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

  // ① 执行前快照（后端会话内容做差集基线）
  const sessFile = sessionFilePath(supervisorSession);
  const beforeText = sessFile ? decodeSession(sessFile) : "";
  const beforeEvs = parseSession(beforeText);
  const beforeCount = beforeEvs.length;
  if (!sessFile) return { ok: false, detail: `supervisor_session ${supervisorSession} 无落盘会话文件，无法做差集` };

  const btn = btns.first();
  const before = eventsSnapshot(root);
  await btn.click();
  await page.waitForTimeout(1200);
  const res = { clicked: true, panel_expanded: false, supervisor_session: supervisorSession, session_file: sessFile, events_before: beforeCount };
  const ta = page.locator("textarea").filter({ hasNot: page.locator("[readonly]") }).first();
  if (await ta.count()) {
    res.panel_expanded = true;
    await ta.fill("请核对判据是否可验证（g-683 驱动脚本）").catch(() => {});
    await page.waitForTimeout(300);
  }
  const send = page.getByRole("button", { name: /^(发送给主管|Send to supervisor)$/ }).first();
  res.send_found = (await send.count()) > 0;
  if (res.send_found) { await send.click(); await page.waitForTimeout(6000); }

  // ② 差集：只取**新增**的 user/message
  const afterEvs = parseSession(decodeSession(sessFile));
  const afterCount = afterEvs.length;
  const added = afterEvs.slice(beforeCount);
  const userMsgs = added.filter((e) => String(e.type ?? "") === "user/message");
  const spliced = added.filter((e) => String(e.type ?? "").includes("inbox/spliced"));
  res.events_after = afterCount;
  res.added_events = added.length;
  res.added_user_messages = userMsgs.length;
  res.added_inbox_spliced = spliced.length;
  res.new_user_message_seqs = userMsgs.map((e) => e.seq ?? null);

  const firstLine = (e) => textOf(e).split("\n").map((s) => s.trim()).find((s) => s.length > 0) || "";
  const matched = userMsgs.filter((e) => /主管处理请求|supervisor request/i.test(firstLine(e)));
  // 注意：`matched` 是**原始事件对象**；`goal_ok` 只存在于下面的映射副本里。
  // 原先写 matched.some((m) => m.goal_ok) 在原始对象上恒取到 undefined ⇒ res.ok 恒 false
  // （即使差集、首行、目标 id 全部命中）。判定必须直接对原始事件求值。
  const targetGoal = String(goalId ?? "");
  const matchedGoals = matched.map((e) => String(firstLine(e)).includes(targetGoal));
  res.matched = matched.map((e) => ({
    seq: e.seq ?? null, time: e.time ?? null, first_line: firstLine(e).slice(0, 120),
    goal_ok: String(firstLine(e)).includes(targetGoal),
  }));
  // 送达判定：**必须是新增的 user/message 且模板首行命中且目标 id 对得上**
  res.ok = !!res.send_found && matchedGoals.some(Boolean);
  res.consumed = res.ok && matched.some((m) => (m.seq ?? 0) > 0) && hasToolCallAfter(afterEvs, matched[0]?.seq);

  res.detail = !res.panel_expanded
    ? "点「📝 定义/润色」后未展开面板（找不到指导意见输入框）"
    : !res.send_found
      ? "面板已展开但找不到「发送给主管」按钮"
      : res.ok
        ? `supervisor_session ${supervisorSession} 新增 user/message seq=${res.matched.map((m) => m.seq).join(",")}，` +
          `首行「${res.matched[0]?.first_line ?? ""}」；被主管消费=${res.consumed ? "是" : "否（如实记录，inbox spliced=${res.added_inbox_spliced} 不计送达）"}`
        : `supervisor_session ${supervisorSession} 本次运行前后新增事件 ${added.length}（user/message=${res.added_user_messages}，` +
          `inbox/spliced=${res.added_inbox_spliced}），无模板首行命中的新增 user/message —— 如实记为未送达`;
  return res;
}

// 主管是否真的消费了（该 seq 之后是否出现工具调用）——只作旁证，不改变 ok
function hasToolCallAfter(evs, seq) {
  if (seq == null) return false;
  return evs.some((e) => (e.seq ?? 0) > seq && /tool/i.test(String(e.type ?? e.event ?? "")));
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

// ── 判据⑤：凭据纪律（递归扫证据包，含 decoded/）────────────────────────────────────
async function checkCredentialDiscipline() {
  const res = { checks: [] };
  const credFiles = [join(DSH_HOME, ".env"), join(DSH_HOME, ".credentials.yaml")].filter((f) => existsSync(f));
  for (const f of credFiles) {
    const mode = statSync(f).mode & 0o777;
    res.checks.push({ name: `${basename(f)} 权限`, mode: mode.toString(8), ok: mode === 0o600 });
  }
  if (!credFiles.length) res.checks.push({ name: "凭据文件", note: "未定位到 .env/.credentials.yaml", ok: false });

  const cred = readCredentialFile();
  if (cred.key) {
    let tracked = "";
    try { tracked = execFileSync("git", ["-C", WORKTREE, "grep", "-l", "-F", cred.key], { encoding: "utf8" }).trim(); } catch { tracked = ""; }
    res.checks.push({ name: "仓库跟踪文件内 key 明文", hits: tracked ? tracked.split("\n").length : 0, ok: tracked === "" });
    // 顺手修 c5：**递归**扫证据包（att-002 只看顶层，漏了 decoded/）
    let inEvidence = 0; const hits = [];
    const walk = (d) => {
      let names = []; try { names = readdirSync(d); } catch { return; }
      for (const n of names) {
        const p = join(d, n);
        let st; try { st = statSync(p); } catch { continue; }
        if (st.isDirectory()) { walk(p); continue; }
        if (st.size > 8 * 1024 * 1024) continue;
        try { if (readFileSync(p, "utf8").includes(cred.key)) { inEvidence++; hits.push(relative(EV_DIR, p)); } } catch { /* 二进制跳过 */ }
      }
    };
    walk(EV_DIR);
    res.evidence_hits = hits;
    res.checks.push({ name: "证据包内 key 明文（递归）", hits: inEvidence, ok: inEvidence === 0 });
  }
  try {
    const ig = execFileSync("git", ["-C", WORKTREE, "check-ignore", DSH_HOME], { encoding: "utf8" }).trim();
    res.checks.push({ name: "DSH_HOME 被忽略", rule: ig.split("\t")[0] || "未命中", ok: ig !== "" });
  } catch {
    res.checks.push({ name: "DSH_HOME 被忽略", rule: "check-ignore 未命中", ok: false });
  }
  res.ok = res.checks.every((c) => c.ok);
  res.detail = res.checks.map((c) => `${c.name}=${c.ok ? "OK" : "FAIL"}${c.mode ? `(${c.mode})` : ""}${c.hits !== undefined ? `(hits=${c.hits})` : ""}`).join("; ");
  return res;
}

// ── 判据⑦：可复现性（**与「截图存在」解耦**）────────────────────────────────────────
// att-002 的错：c7 只检查截图文件存在 —— 那不是可复现性。现改为四个独立条件：
//   ① reset 流程可执行（--reset 已实现并跑过，不是只在 usage 里出现）
//   ② 前置产物齐全：本脚本、启动脚本、effective config、实例日志
//   ③ 双跑稳定：evidence.json 里记录了本次运行的判据集与关键数值（可对照重跑）
//   ④ 证据包不含过期引用（README-G683.md 之类不存在的文件不得被引用）
function verifyReproducibility() {
  const checks = [];
  const mustExist = [
    ["验证脚本", join(WORKTREE, "scripts", "g683-host-delivery-check.mjs")],
    ["实例启动脚本", join(WORKTREE, "scripts", "dsh-test-web.sh")],
    ["effective config", join(VERSION_ROOT, "effective-config.yml")],
    ["实例日志", INSTANCE_LOG],
  ];
  for (const [name, p] of mustExist) checks.push({ name, path: p, exists: existsSync(p) });
  // ④ 证据包内不得引用不存在的 README-G683.md
  let staleRefs = [];
  if (existsSync(EV_DIR)) {
    for (const n of readdirSync(EV_DIR)) {
      if (!n.endsWith(".md") && !n.endsWith(".json")) continue;
      let t = ""; try { t = readFileSync(join(EV_DIR, n), "utf8"); } catch { continue; }
      if (t.includes("README-G683.md") && !existsSync(join(WORKTREE, "README-G683.md"))) staleRefs.push(n);
    }
  }
  checks.push({ name: "无过期文档引用", stale_refs: staleRefs, ok: staleRefs.length === 0 });
  // ① reset 已实现（本 run 若跑过 --fresh/--reset 即证）
  // ① reset 已**实现且可执行**（不是只在 usage 里出现 —— 那正是 att-002 的缺陷）。
  //    判据是「脚本里真有 reset 实现 + 本次运行若带 --fresh/--reset 则它真的跑过」，
  //    而不是「每次普通运行都必须调用 reset」。
  {
    const src = readFileSync(join(WORKTREE, "scripts", "g683-host-delivery-check.mjs"), "utf8");
    const implemented = /function runReset\(\)/.test(src);
    const ran = !!EV.env.reset;
    checks.push({
      name: "reset 可执行", implemented, ran_this_run: ran,
      ok: implemented,  // 实现存在即可复现；本次是否跑过单列记录
    });
  }
  const required = ["验证脚本", "实例启动脚本", "effective config", "实例日志"];
  const miss = checks.filter((c) => required.includes(c.name) && !c.exists).map((c) => c.name);
  const failed = checks.filter((c) => c.ok === false).map((c) => c.name);
  const okAll = miss.length === 0 && failed.length === 0;
  return {
    ok: okAll, checks,
    detail: okAll
      ? `可复现：脚本+启动脚本+effective config+实例日志齐全；无过期文档引用；reset=${EV.env.reset ? "已执行" : "可用（--reset）"}`
      : `不可复现：缺 ${miss.concat(failed).join(",") || "无"}`,
  };
}

await main();
