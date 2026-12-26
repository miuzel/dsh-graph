#!/usr/bin/env node
/**
 * g-738：版本发布前 **只读** 共同目标验证器（fail-closed）。
 *
 * 目标：把「版本所有目标交付后/发布前的共同目标核对」从依赖第三方 reviewer 人工发现，
 * 变成可自动执行、逐项列出未达成项、不能以空集/缺文件冒充通过的检查。
 *
 * 单一真源（不复制第二套判定口径）：
 *   - 标准 `version.md` 模板与必需小节：`docs/version-md-template.md`（同源）；
 *   - 版本号一致：`AGENTS.md` §5 第 3 条（host package.json / PLUGIN_VERSION / README 版本表述）；
 *   - 打包校验：直接调用 `node scripts/pack-packages.mjs --check`（其判定不在此复写）；
 *   - 门禁证据：`docs/release-checklist-v<版本>.md`（发布清单）里的门禁证据节；
 *     `--gate-evidence <json>` 可直接给结构化证据（如 run-tests/win-smoke 的结论）。
 *
 * 只读纪律：本脚本**不写盘、不构建、不发布**；不修改任何看板/体积数据。
 *
 * 用法：
 *   node scripts/verify-version-release.mjs [--version <slug>] [--board-root <dir>]
 *                                           [--gate-evidence <file>] [--docs-root <dir>] [--json] [--skip-pack-check]
 *   - 缺省 `--version`：自动选**最新**版本（board 根 `versions/` 中版本号最高者）；
 *   - 缺省 `--board-root`：`<repo>/.dsh-graph`；
 *   - `--skip-pack-check`：跳过 `pack-packages.mjs --check`（例如没有 dist/ 的纯文档检查）。
 *
 * 退出码：
 *   0  全部检查项通过（PASS）
 *   1  至少一项未达成（FAIL，逐项列出）
 *   2  参数/环境错误（看板根不存在、找不到版本等）
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);

/** 必需小节标题（与本仓库 `docs/version-md-template.md`「必需小节」表逐字一致）。 */
const REQUIRED_SECTIONS = [
  "范围",
  "版本共同目标（单一真源）",
  "发布流程规范",
  "发布前检查项",
];

/** 发布流程规范中必须出现的子结构（命令序列 / 共同目标清单 / 检查项）。 */
const FLOW_MUST_CONTAIN = [
  { label: "发布命令序列", re: /发布命令序列|bash scripts\/build\.sh/ },
  { label: "版本共同目标清单", re: /版本共同目标清单|共同目标清单/ },
  { label: "发布前检查项", re: /发布前检查项/ },
];

function parseArgs(argv) {
  const out = {
    version: null,
    boardRoot: join(repoRoot, ".dsh-graph"),
    gateEvidence: null,
    docsRoot: join(repoRoot, "docs"),
    json: false,
    skipPackCheck: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--version") out.version = argv[++i];
    else if (a === "--board-root") out.boardRoot = argv[++i];
    else if (a === "--gate-evidence") out.gateEvidence = argv[++i];
    else if (a === "--docs-root") out.docsRoot = argv[++i];
    else if (a === "--json") out.json = true;
    else if (a === "--skip-pack-check") out.skipPackCheck = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else {
      console.error(`未知参数：${a}`);
      process.exit(2);
    }
  }
  return out;
}

/** 版本号比较：v1.8.0-alpha.1 vs v1.8.0 / v1.10.0 等。返回正= a>b。 */
function compareVersion(a, b) {
  const parse = (s) => {
    const m = String(s).match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
    if (!m) return null;
    return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return String(a).localeCompare(String(b));
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1; // 正式版 > 预发布
  if (pb.pre === null) return -1;
  return pa.pre.localeCompare(pb.pre);
}

/** 列出看板根下的版本 slug（只读）。 */
function listVersions(boardRoot) {
  const vdir = join(boardRoot, "versions");
  if (!existsSync(vdir)) return [];
  return readdirSync(vdir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => existsSync(join(vdir, name, "version.md")));
}

function pickLatestVersion(boardRoot) {
  const all = listVersions(boardRoot);
  if (all.length === 0) return null;
  return all.sort((a, b) => compareVersion(a, b))[all.length - 1];
}

/** 提取 `## <name>` 小节正文（不依赖 core 的 .ts 加载；保持本脚本独立可跑）。 */
function sectionBody(text, name) {
  const lines = text.split("\n");
  const want = `## ${name}`;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === want) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

function hasSubstantiveContent(body) {
  if (body === null) return false;
  const stripped = body.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (!stripped) return false;
  // 「（待填写）」等占位行视为空
  const placeholders = /^（待填写）$|^（待登记）$/;
  return stripped.split("\n").some((l) => l.trim() && !placeholders.test(l.trim()));
}

/** 读取 host package.json 的 version（版本号真源）。 */
function readHostVersion() {
  const p = join(repoRoot, "dsh-graph-host", "package.json");
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")).version ?? null;
  } catch {
    return null;
  }
}

/** 读取 PLUGIN_VERSION（客户端常量，g-643 同真源）。 */
function readPluginVersion() {
  const p = join(repoRoot, "dsh-graph-host", "lib", "client", "constants.js");
  if (!existsSync(p)) return null;
  const m = readFileSync(p, "utf8").match(/const PLUGIN_VERSION = "([^"]*)";/);
  return m ? m[1] : null;
}

/** README 版本表述：根 README「**当前版本 v…**」、host README「**当前版本**：v…」。 */
function readReadmeVersions() {
  const out = [];
  const targets = [
    { rel: "README.md", label: "根 README.md", re: /\*\*当前版本\s*(v[0-9][0-9A-Za-z.+-]*)\*\*/ },
    { rel: "dsh-graph-host/README.md", label: "dsh-graph-host/README.md", re: /\*\*当前版本\*\*：\s*(v[0-9][0-9A-Za-z.+-]*)/ },
  ];
  for (const t of targets) {
    const p = join(repoRoot, t.rel);
    const text = existsSync(p) ? readFileSync(p, "utf8") : "";
    const m = text.match(t.re);
    out.push({ label: t.label, found: m ? m[1] : null });
  }
  return out;
}

/** 收集版本内目标（非归档）及其状态。 */
function readVersionGoals(vdir) {
  const goalsDir = join(vdir, "goals");
  const goals = [];
  if (!existsSync(goalsDir)) return goals;
  for (const entry of readdirSync(goalsDir)) {
    const gf = join(goalsDir, entry, "goal.md");
    if (!existsSync(gf)) continue;
    try {
      const raw = readFileSync(gf, "utf8");
      const m = raw.match(/^---\n([\s\S]*?)\n---/);
      const meta = m ? JSON.parse(m[1]) : {};
      if (meta.archived === true) continue;
      goals.push({ id: String(meta.id ?? entry), title: String(meta.title ?? entry), status: String(meta.status ?? "unknown") });
    } catch {
      // 坏目标文件：fail-closed —— 记为无法读取
      goals.push({ id: entry, title: entry, status: "unreadable" });
    }
  }
  return goals;
}

/** 解析发布清单里的门禁证据（只做存在性/内容核对，不重复 run-tests 判定）。
 *
 *  fail-closed：清单存在还不够——必须有**已勾选**的门禁项（`- [x] …` 提到
 *  run-tests / everything 全集 / Windows 真机 / pack-packages --check），
 *  未勾选的模板行（`- [ ]`）不算证据。 */
function checkChecklistEvidence(slug, docsRoot) {
  const candidates = [`release-checklist-${slug}.md`, `release-checklist-v${slug.replace(/^v/, "")}.md`];
  for (const name of candidates) {
    const p = join(docsRoot, name);
    if (!existsSync(p)) continue;
    const lines = readFileSync(p, "utf8").split("\n");
    const checked = lines.filter((l) => /^\s*-\s*\[[xX]\]/.test(l));
    const gateLine = checked.find((l) =>
      /run-tests|everything\s*全集|Windows\s*真机|win-smoke|pack-packages\.mjs --check/.test(l),
    );
    return { path: `docs/${name}`, exists: true, hasGate: Boolean(gateLine), gateLine: gateLine?.trim() ?? null };
  }
  return { path: candidates[0], exists: false, hasGate: false, gateLine: null };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "用法：node scripts/verify-version-release.mjs [--version <slug>] [--board-root <dir>] [--gate-evidence <file>] [--docs-root <dir>] [--json] [--skip-pack-check]",
    );
    return 0;
  }
  if (!existsSync(args.boardRoot) || !statSync(args.boardRoot).isDirectory()) {
    console.error(`看板根不存在：${args.boardRoot}`);
    return 2;
  }
  const slug = args.version || pickLatestVersion(args.boardRoot);
  if (!slug) {
    console.error(`看板根下没有版本（versions/*/version.md）：${args.boardRoot}`);
    return 2;
  }
  const vdir = join(args.boardRoot, "versions", slug);
  const vfile = join(vdir, "version.md");
  if (!existsSync(vfile)) {
    console.error(`版本 ${slug} 的 version.md 不存在：${vfile}`);
    return 2;
  }

  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok, detail });

  // ---- 1. version.md 必需小节 ----
  const vtext = readFileSync(vfile, "utf8");
  const missingSections = [];
  for (const name of REQUIRED_SECTIONS) {
    if (!hasSubstantiveContent(sectionBody(vtext, name))) missingSections.push(name);
  }
  add("sections", missingSections.length === 0,
    missingSections.length === 0
      ? `必需小节齐全：${REQUIRED_SECTIONS.join(" / ")}`
      : `version.md 缺少或为空：${missingSections.map((n) => `## ${n}`).join("、")}`);

  // ---- 2. 发布流程规范子结构 ----
  const flow = sectionBody(vtext, "发布流程规范") ?? "";
  const missingFlow = FLOW_MUST_CONTAIN.filter((f) => !f.re.test(flow)).map((f) => f.label);
  add("release-flow", missingFlow.length === 0,
    missingFlow.length === 0
      ? "发布流程规范含：发布命令序列 / 版本共同目标清单 / 发布前检查项"
      : `发布流程规范缺少：${missingFlow.join("、")}`);

  // ---- 3. 版本号一致 ----
  const hostVersion = readHostVersion();
  const pluginVersion = readPluginVersion();
  const readmes = readReadmeVersions();
  const versionProblems = [];
  if (!hostVersion) versionProblems.push("读不到 dsh-graph-host/package.json 的 version");
  if (!pluginVersion) versionProblems.push("读不到 PLUGIN_VERSION");
  if (hostVersion && pluginVersion && pluginVersion !== hostVersion) {
    versionProblems.push(`PLUGIN_VERSION(${pluginVersion}) != host package.json(${hostVersion})`);
  }
  for (const r of readmes) {
    if (!r.found) versionProblems.push(`${r.label} 找不到「当前版本」表述`);
    else if (hostVersion && r.found.replace(/^v/, "") !== hostVersion) {
      versionProblems.push(`${r.label} 版本(${r.found}) != host package.json(${hostVersion})`);
    }
  }
  const normalizedSlug = slug.replace(/^v/, "");
  if (hostVersion && !hostVersion.startsWith(normalizedSlug)) {
    versionProblems.push(`host package.json version(${hostVersion}) 与版本 slug(${slug}) 不一致`);
  }
  add("version-consistency", versionProblems.length === 0,
    versionProblems.length === 0
      ? `版本号一致：host=${hostVersion} / PLUGIN_VERSION=${pluginVersion} / README 对齐`
      : versionProblems.join("；"));

  // ---- 4. 版本共同目标 ----
  const common = sectionBody(vtext, "版本共同目标（单一真源）");
  const commonOk = hasSubstantiveContent(common);
  add("common-goal", commonOk,
    commonOk ? "含 ## 版本共同目标（单一真源）且非空"
      : "缺 ## 版本共同目标（单一真源）或为空");

  // ---- 5. 未交付目标清单 ----
  const goals = readVersionGoals(vdir);
  const undelivered = goals.filter((g) => g.status !== "delivered");
  if (goals.length === 0) {
    add("undelivered-goals", false, "版本 goals/ 下没有目标（空集不得冒充通过）");
  } else {
    add("undelivered-goals", undelivered.length === 0,
      undelivered.length === 0
        ? `全部 ${goals.length} 个非归档目标为 delivered`
        : `未交付目标（${undelivered.length}）：` +
          undelivered.map((g) => `${g.id}[${g.status}]`).join("、"));
  }

  // ---- 6. 门禁证据 ----
  let gateOk = false;
  let gateDetail = "";
  if (args.gateEvidence) {
    const gp = resolve(args.gateEvidence);
    if (!existsSync(gp)) {
      gateDetail = `门禁证据文件不存在：${gp}`;
    } else {
      try {
        const ev = JSON.parse(readFileSync(gp, "utf8"));
        gateOk = ev && ev.passed === true;
        gateDetail = gateOk ? `门禁证据通过：${gp}` : `门禁证据未通过（passed!=true）：${gp}`;
      } catch (e) {
        gateDetail = `门禁证据 JSON 解析失败：${e.message}`;
      }
    }
  } else {
    const ev = checkChecklistEvidence(slug, args.docsRoot);
    if (!ev.exists) gateDetail = `缺发布清单 docs/${ev.path}（门禁证据无真源）`;
    else if (!ev.hasGate) gateDetail = `发布清单 docs/${ev.path} 没有已勾选（[x]）的门禁证据项`;
    else {
      gateOk = true;
      gateDetail = `发布清单 docs/${ev.path} 已勾选门禁证据：${ev.gateLine}`;
    }
  }
  add("gate-evidence", gateOk, gateDetail);

  // ---- 7. 发布包校验（复用 pack-packages --check，不复制判定） ----
  if (!args.skipPackCheck) {
    const r = spawnSync("node", [join(repoRoot, "scripts", "pack-packages.mjs"), "--check"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const ok = r.status === 0;
    add("pack-check", ok,
      ok ? "node scripts/pack-packages.mjs --check 通过"
        : `pack-packages --check 未通过（exit=${r.status}）：${(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ")}`);
  }

  const failed = checks.filter((c) => !c.ok);
  if (args.json) {
    console.log(JSON.stringify({ version: slug, auto_picked: !args.version, ok: failed.length === 0, checks }, null, 2));
  } else {
    console.log(`== 版本发布共同目标验证：${slug}${args.version ? "" : "（自动选取最新版本，可用 --version <slug> 指定）"} ==`);
    for (const c of checks) {
      console.log(`${c.ok ? "✅ PASS" : "❌ FAIL"} [${c.id}] ${c.detail}`);
    }
    console.log(`\n结论：${failed.length === 0 ? "全部通过" : `${failed.length} 项未达成`}`);
  }
  return failed.length === 0 ? 0 : 1;
}

process.exitCode = main();
