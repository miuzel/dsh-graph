#!/usr/bin/env node
/**
 * g-686：判据纯净性**只读**审计（回收验收 + 存量盘点）。
 *
 * 背景：主管写的质量判据里混入大量流程要求（门禁命令、越界禁令、通用纪律），实测最近 12 个目标
 * 96 条判据里流程性占 34.4%。本脚本给出**可核对的口径**与占比，用来验证「新登记的 5 个 goal
 * 流程性判据占比 ≤25%」这个回收目标是否达成。
 *
 * 只读纪律：**只读** `goal.md` 与事件流，不写盘、不改任何目标。存量 448 个目标一律不回头改，
 * 本脚本只负责把它们**摆出来给人看**。
 *
 * 判定口径唯一真源 = `core/domain/criteria-purity.ts`（与 `graph_set_criteria` 写入时的软检查
 * 同一份实现，不复制第二套规则）。流程性 = 命中以下四类中任一类：
 *   gate（门禁）/ boundary（边界）/ discipline（纪律）——以及分析报告记为「灰区」的不可单类归条。
 *
 * 用法：
 *   node scripts/criteria-purity-audit.mjs                    # 全量（所有版本线 + 独立 goals + backlog）
 *   node scripts/criteria-purity-audit.mjs --recent 5         # 只看最近登记的 5 个目标（回收验收口径）
 *   node scripts/criteria-purity-audit.mjs --json             # 机读 JSON（供自动化/留痕）
 *   node scripts/criteria-purity-audit.mjs --root <graphRoot> # 指定看板根（默认 .dsh-graph）
 *
 * 退出码：0 = 扫描完成（**占比不构成门禁**，超标也返回 0——这是审计，不是闸门）；
 *         2 = 参数/环境错误（看板根不存在等）。
 */

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, dirname, basename, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = { root: join(repoRoot, ".dsh-graph"), recent: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--recent") out.recent = Number(argv[++i]);
    else if (a === "--root") out.root = argv[++i];
    else if (a === "--help" || a === "-h") out.help = true;
    else {
      console.error(`未知参数：${a}`);
      process.exit(2);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`用法：node scripts/criteria-purity-audit.mjs [--recent N] [--json] [--root <graphRoot>]`);
  process.exit(0);
}
if (!existsSync(args.root) || !statSync(args.root).isDirectory()) {
  console.error(`看板根不存在：${args.root}`);
  process.exit(2);
}

// ---------------------------------------------------------------------------
// 规则真源（与写入时软检查同一份实现）
//
// `core/domain/criteria-purity.ts` 是 TypeScript；本脚本用 Node 的 TS 类型剥离直接 import
// （Node ≥ 22.6 `--experimental-strip-types`，Node ≥ 23 默认可用）。
// ---------------------------------------------------------------------------
let purity;
try {
  purity = await import(join(repoRoot, "core/domain/criteria-purity.ts"));
} catch (err) {
  console.error(`无法加载判据纯净性规则（${err?.message ?? err}）——请用 Node ≥ 22.6 运行。`);
  process.exit(2);
}
const { checkCriteriaPurity, isMilestoneGoal } = purity;

// ---------------------------------------------------------------------------
// goal.md 解析（最小实现：只取 frontmatter + 质量判据小节，不引 ops 的整张依赖图）
// ---------------------------------------------------------------------------
function readGoal(file) {
  const text = readFileSync(file, "utf8");
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  let meta = {};
  if (m) {
    try {
      meta = JSON.parse(m[1]);
    } catch {
      meta = {};
    }
  }
  return { meta, body: m ? text.slice(m[0].length) : text };
}

/** 提取 `## 质量判据` 小节（围栏感知的最小版：与 core/domain/model.ts 的 sectionText 同口径）。 */
function criteriaSectionText(body) {
  const lines = body.split("\n");
  let inFence = null;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      const mark = fence[1][0];
      if (inFence === null) inFence = mark;
      else if (inFence === mark) inFence = null;
      continue;
    }
    if (inFence !== null) continue;
    if (/^##\s+质量判据\s*$/.test(line)) {
      start = i;
      continue;
    }
    if (start >= 0 && /^##\s+/.test(line)) return lines.slice(start + 1, i).join("\n");
  }
  return start >= 0 ? lines.slice(start + 1).join("\n") : null;
}

const CRITERIA_PLACEHOLDERS = new Set([
  "（待登记）",
  "（待登记；进入 in_progress 前必须非空且已确认）",
  "（待填写）",
]);

function criteriaItems(body) {
  const raw = criteriaSectionText(body);
  if (raw === null) return [];
  return raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !CRITERIA_PLACEHOLDERS.has(l));
}

// ---------------------------------------------------------------------------
// 发现全部目标
// ---------------------------------------------------------------------------
function findGoalFiles(root) {
  const found = [];
  const push = (file) => {
    if (existsSync(file)) found.push(file);
  };
  // 版本线：versions/<v>/goals/<id>/goal.md
  const versionsDir = join(root, "versions");
  if (existsSync(versionsDir)) {
    for (const v of readdirSync(versionsDir)) {
      const goalsDir = join(versionsDir, v, "goals");
      if (!existsSync(goalsDir)) continue;
      for (const id of readdirSync(goalsDir)) push(join(goalsDir, id, "goal.md"));
    }
  }
  // 独立 goals/ 与 backlog/（backlog 可能是文件或目录，两种形态都认）
  for (const dirName of ["goals", "backlog"]) {
    const dir = join(root, dirName);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) push(join(p, "goal.md"));
      else if (entry.endsWith(".md")) found.push(p);
    }
  }
  return [...new Set(found)];
}

// ---------------------------------------------------------------------------
// 最近登记顺序：事件流 criteria.confirmed（登记时间真源）
// ---------------------------------------------------------------------------
function confirmedOrder(root) {
  const events = join(root, "events.jsonl");
  if (!existsSync(events)) return new Map();
  const last = new Map();
  for (const line of readFileSync(events, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e?.event === "criteria.confirmed" && e.goal) last.set(e.goal, e.ts ?? "");
  }
  return last;
}

// ---------------------------------------------------------------------------
// 扫描
// ---------------------------------------------------------------------------
const files = findGoalFiles(args.root);
const order = confirmedOrder(args.root);

let rows = files.map((file) => {
  const { meta, body } = readGoal(file);
  const items = criteriaItems(body);
  const milestone = isMilestoneGoal(meta.title);
  const warnings = checkCriteriaPurity(items, { milestone });
  return {
    id: meta.id ?? basename(dirname(file)),
    title: meta.title ?? "",
    status: meta.status ?? "",
    version: meta.version ?? null,
    file: relative(args.root, file),
    criteria: items.length,
    process: warnings.length,
    milestone,
    kinds: warnings.reduce((m, w) => ((m[w.kind] = (m[w.kind] ?? 0) + 1), m), {}),
    warnings: warnings.map((w) => ({ index: w.index + 1, kind: w.kind, rule: w.rule, text: w.text.slice(0, 120) })),
  };
});

// 排序：有判据的在前，按 criteria.confirmed 时间倒序（无事件者垫底），便于看「最近登记」
rows = rows
  .filter((r) => r.criteria > 0)
  .map((r) => ({ ...r, confirmed_at: order.get(r.id) ?? null }))
  .sort((a, b) => {
    const at = a.confirmed_at ?? "";
    const bt = b.confirmed_at ?? "";
    return at === bt ? a.id.localeCompare(b.id) : bt.localeCompare(at);
  });

const scanned = rows.length;
const totalCriteria = rows.reduce((n, r) => n + r.criteria, 0);
const totalProcess = rows.reduce((n, r) => n + r.process, 0);
const scopeRows = args.recent ? rows.slice(0, args.recent) : rows;
const scopeCriteria = scopeRows.reduce((n, r) => n + r.criteria, 0);
const scopeProcess = scopeRows.reduce((n, r) => n + r.process, 0);
const pct = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);

const summary = {
  graph_root: args.root,
  scanned_goals: scanned,
  total_criteria: totalCriteria,
  process_criteria: totalProcess,
  process_ratio_pct: pct(totalProcess, totalCriteria),
  scope: args.recent ? `recent ${args.recent}` : "all",
  scope_goals: scopeRows.length,
  scope_criteria: scopeCriteria,
  scope_process_criteria: scopeProcess,
  scope_process_ratio_pct: pct(scopeProcess, scopeCriteria),
  acceptance_threshold_pct: 25,
  acceptance_met: args.recent ? pct(scopeProcess, scopeCriteria) <= 25 : null,
  note: "只读审计：不写盘、不改目标；占比不构成门禁（超标也返回 exit 0）。判定规则唯一真源 = core/domain/criteria-purity.ts",
};

if (args.json) {
  console.log(JSON.stringify({ summary, goals: scopeRows }, null, 2));
} else {
  const head = args.recent ? `最近 ${args.recent} 个登记判据的目标` : "全部有判据的目标";
  console.log(`判据纯净性审计（只读）—— ${head}`);
  console.log(`看板根：${args.root}`);
  console.log("");
  for (const r of scopeRows) {
    const kinds = Object.entries(r.kinds).map(([k, v]) => `${k} ${v}`).join(" / ") || "—";
    const flag = r.milestone ? " [v1里程碑：门禁类已豁免]" : "";
    console.log(
      `  ${r.id.padEnd(8)} 判据 ${String(r.criteria).padStart(2)} 条  流程性 ${String(r.process).padStart(2)} 条` +
        ` (${kinds})${flag}  ${r.status}`,
    );
    for (const w of r.warnings) console.log(`      #${w.index} [${w.kind}/${w.rule}] ${w.text}`);
  }
  console.log("");
  if (args.recent) {
    console.log(`口径：${scopeRows.length} 个目标 / ${scopeCriteria} 条判据，其中流程性 ${scopeProcess} 条 = ${pct(scopeProcess, scopeCriteria)}%`);
    console.log(`回收验收线：≤25% ⇒ ${pct(scopeProcess, scopeCriteria) <= 25 ? "达标" : "未达标"}`);
  }
  console.log(`全量对照：${scanned} 个目标 / ${totalCriteria} 条判据，其中流程性 ${totalProcess} 条 = ${pct(totalProcess, totalCriteria)}%`);
  console.log(`口径说明：流程性 = 命中 ${["门禁 gate", "边界 boundary", "纪律 discipline"].join(" / ")} 任一（v1 里程碑目标的门禁类豁免）。`);
  console.log(`规则真源：core/domain/criteria-purity.ts（与 graph_set_criteria 写入软检查同一份实现）。`);
  console.log(`只读：本脚本不写盘、不改目标；占比不构成门禁。`);
}
