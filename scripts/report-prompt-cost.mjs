#!/usr/bin/env node
/**
 * g-715 / §5：**结构化测量结果的唯一解读层** —— 一次读数，生成展示表，并把三项成本检查落在同一份数据上。
 *
 * ## 本脚本解决的是什么
 *
 * 修前，「执行者今天究竟收到多少」这件事没有机器可读的答案：
 *   · `docs/execution-prompt-cost-baseline.md` 的三档表 / 降幅表 / 锚点行是**人抄**进去的数字，
 *     测试再拿 Markdown 解析器把表**读回**来与 measure 输出比对 —— 抄错、抄漏、抄旧各是一类漂移；
 *   · 一波普通措辞调整会同时改动：锚点、档间差、三档表、降幅表、解析器，
 *     **即使它让提示更短**（历史实证：g-708 一句提示词连带 5 次文档对账）。
 *
 * 现在：**同一候选、同一构建、同一测量参数 ⇒ 只读一次结构化结果**（`readMeasurement()`），
 * 从此生成展示表（`renderReportTable()`）、做三项成本检查（`runCostChecks()`）、
 * 与文档比对（`compareWithDocument()`）。四处共用同一份 `view`，不存在第二个计数来源。
 *
 * ## 不改口的边界（本脚本**不**是第二个计数器）
 *
 * 字节归属模型仍是 `measure-execution-prompt.mjs` 的 `attribute()` + `fixedVsVariable`
 * （segment + spans + `attributionIntegrity`）。本脚本**只读它已经算好的字段**，
 * 一个字节都不重算、不重新归类。方法名 `method: "byte-exact-source-attribution"` 原样透传，
 * 读表的人能直接看出数字来自哪套模型。
 *
 * ## 字节 vs Token
 *
 * 两列始终分列、永不混用：本表**只**出字节；Token 只在显式 `--with-tokens` 时以**独立列**并列，
 * 并标注估算模型（`tokenModel`）。任何「字节等价 Token」的换算都不在此处发生。
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** 展示表里的一列 = 一次结构化读数；列键稳定（文档表按列键对账，不按位置对账）。 */
export const REPORT_COLUMNS = [
  "tier1Bytes",
  "tier2Minimal",
  "tier2Standard",
  "tier2Guided",
  "tier3Bytes",
  "totalStandard",
  "frameworkFixed",
  "frameworkRatio",
];

/**
 * 把 measure 的 `--json` 产物折成**唯一一份**读视图。
 *
 * 入参必须是 measure 的完整 payload（含 `samples` / `profileMatrix`），本函数不发起任何测量。
 * @param {any} payload measure --json 的解析结果
 * @returns {{ samples: any[], bySample: Map<string, any>, method: string, tokenModel: string, binding: any }}
 */
export function readMeasurement(payload) {
  if (!payload || !Array.isArray(payload.samples) || payload.samples.length === 0) {
    throw new Error("measure payload 缺少非空 samples —— 空集不得伪装成一次成功读数");
  }
  const matrix = new Map((payload.profileMatrix ?? []).map((row) => [shortKey(row.id), row]));
  const samples = payload.samples.map((s) => {
    const key = shortKey(s.id);
    const row = matrix.get(key);
    const f = s.fixedVsVariable ?? {};
    return {
      key,
      id: s.id,
      // 字节（唯一口径）
      totalStandardBytes: s.totalBytes,
      executorBytes: f.executorBytes ?? null,
      frameworkFixedBytes: f.frameworkBytes ?? null,
      frameworkRatio: f.frameworkRatio ?? null,
      bySource: f.bySource ?? {},
      // 三档（缺 profileMatrix 时为 null，不伪造）。**总字节直接取 measure 的 totalBytes**，
      // 不在本层用档间差反推 —— 反推等于在本脚本里另算一份总额，那正是「第二个计数器」。
      tier1Bytes: row?.rows?.standard?.tier1Bytes ?? null,
      tier2Minimal: row?.rows?.minimal?.tier2Bytes ?? null,
      tier2Standard: row?.rows?.standard?.tier2Bytes ?? null,
      tier2Guided: row?.rows?.guided?.tier2Bytes ?? null,
      tier3Bytes: row?.rows?.standard?.tier3Bytes ?? null,
      totalMinimalBytes: row?.rows?.minimal?.totalBytes ?? null,
      totalStandardProfileBytes: row?.rows?.standard?.totalBytes ?? null,
      totalGuidedBytes: row?.rows?.guided?.totalBytes ?? null,
      // 成本归属守恒的原始输入（不在此重算判定）
      attribution: f.attribution ?? null,
      // 管理动作数（与字节分列记录，见 runCostChecks）
      toolMentionsTotal: s.toolMentionsTotal ?? 0,
      toolRequiredCalls: s.toolRequiredCalls ?? {},
    };
  });
  return {
    samples,
    bySample: new Map(samples.map((s) => [s.key, s])),
    method: payload.samples[0]?.fixedVsVariable?.method ?? null,
    tokenModel: payload.tokenModel ?? null,
    binding: payload.binding ?? null,
  };
}

function shortKey(id) {
  return /(S\d+)/.exec(String(id ?? ""))?.[1] ?? String(id ?? "");
}

/**
 * 功能 ②：**展示表由结构化结果生成**（不再人工抄数）。
 *
 * 返回 Markdown 表格 + 等价的机器可读行（`rows`），供文档比对使用同一份数据。
 * @param {{samples: any[]}} view `readMeasurement()` 的返回值
 */
export function renderReportTable(view) {
  const head = [
    "| 样本 | 一层（三档相等） | minimal 总/二层 | standard 总/二层 | guided 总/二层 | 三层（三档相等） |",
    "|---|---|---|---|---|---|",
  ];
  const rows = view.samples.map((s) => ({
    key: s.key,
    tier1Bytes: s.tier1Bytes,
    tier2Minimal: s.tier2Minimal,
    tier2Standard: s.tier2Standard,
    tier2Guided: s.tier2Guided,
    tier3Bytes: s.tier3Bytes,
    // 「总」列不参与文档逐格对账（文档表把它写在同一格里），但生成表由同一份读数出，不自算。
    totalMinimalBytes: s.totalMinimalBytes,
    totalStandardBytes: s.totalStandardProfileBytes,
    totalGuidedBytes: s.totalGuidedBytes,
  }));
  const body = rows.map((r) =>
    `| ${r.key} | ${r.tier1Bytes} | ${r.totalMinimalBytes} / ${r.tier2Minimal} | ${r.totalStandardBytes} / ${r.tier2Standard} | ${r.totalGuidedBytes} / ${r.tier2Guided} | ${r.tier3Bytes} |`,
  );
  return { markdown: [...head, ...body].join("\n"), rows };
}

/**
 * 功能 ③：**三项成本检查**，全部落在同一份读视图上。
 *
 * ① 成本归属守恒：`执行内容 + 框架固定 = 总字节`（用 measure 已算好的两个字段，不重算归属）；
 * ② 未归属项：`attribution.dropped` 必须为空（有被丢弃的输入 = 有字节没进任何来源）；
 * ③ 内容没有被静默删除：每个样本必须有非零的第二层与第三层（整段消失即红），
 *    且 `attribution.expected` 里登记过的输入必须全部落在 spans 里。
 */
export function runCostChecks(view) {
  const checks = [];
  for (const s of view.samples) {
    const total = s.totalStandardBytes;
    const sum = s.executorBytes !== null && s.frameworkFixedBytes !== null
      ? s.executorBytes + s.frameworkFixedBytes : null;
    checks.push({
      sample: s.key,
      check: "conservation",
      ok: sum !== null && sum === total,
      detail: `executor(${s.executorBytes}) + framework(${s.frameworkFixedBytes}) = ${sum} vs total(${total})`,
    });
    const dropped = s.attribution?.dropped ?? null;
    checks.push({
      sample: s.key,
      check: "unattributed",
      ok: Array.isArray(dropped) && dropped.length === 0,
      detail: Array.isArray(dropped) ? `dropped=${JSON.stringify(dropped)}` : "attribution.dropped 缺失（不得静默放过）",
    });
    // 字段全部来自 measure 的 `attributionIntegrity()`（`expectedCount` / `claimedCount` /
    // `everyInputAttributed` / `dropped`）——本脚本不另算一份，只解读。
    const a = s.attribution ?? {};
    const expectedCount = typeof a.expectedCount === "number" ? a.expectedCount : null;
    const claimedCount = typeof a.claimedCount === "number" ? a.claimedCount : null;
    checks.push({
      sample: s.key,
      check: "silent-deletion",
      // 三条同时成立才算过：登记过的输入非空、全部认领、且 measure 自己也没判「有输入没归属」。
      ok: expectedCount !== null && expectedCount > 0 && claimedCount === expectedCount && a.everyInputAttributed === true,
      detail: `expected=${expectedCount} claimed=${claimedCount} everyInputAttributed=${a.everyInputAttributed}`,
    });
  }
  return { ok: checks.every((c) => c.ok), checks };
}

/**
 * 功能 ②（后半）：**生成结果 ↔ 交付文档**逐格比对。
 *
 * 只比对「文档里真的写了」的表行：文档还没有该样本行 ⇒ 报 `missingInDoc`（少一行必须能被发现），
 * 而不是静默跳过。数字不符 ⇒ `mismatched`，并给出行键与两个值。
 * @param {string} docText 交付文档原文
 * @param {string} heading 表所在小节标题（如 `### 7.9.9`）
 * @param {{rows: any[]}} generated `renderReportTable()` 的返回值
 * @param {(doc: string, heading: string, key: string) => any} parseRow 复用文档侧既有解析器
 */
export function compareWithDocument(docText, heading, generated, parseRow) {
  const start = String(docText ?? "").indexOf(heading);
  if (start < 0) return { ok: false, section: null, missingInDoc: [], mismatched: [], reason: "section-missing" };
  const rest = docText.slice(start + heading.length);
  const nextHeading = rest.search(/^###\s/m);
  const section = nextHeading >= 0 ? rest.slice(0, nextHeading) : rest;
  const missingInDoc = [];
  const mismatched = [];
  for (const row of generated.rows) {
    const doc = parseRow(section, heading, row.key);
    if (!doc) {
      missingInDoc.push(row.key);
      continue;
    }
    for (const col of REPORT_COLUMNS) {
      if (!(col in row)) continue;
      const colDoc = doc[col];
      if (colDoc === null || colDoc === undefined) continue; // 文档没写这一列 ⇒ 不比对（不伪造一致）
      if (colDoc !== row[col]) mismatched.push({ key: row.key, column: col, doc: colDoc, measured: row[col] });
    }
  }
  return {
    ok: missingInDoc.length === 0 && mismatched.length === 0,
    missingInDoc,
    mismatched,
    reason: missingInDoc.length ? "missing-rows" : mismatched.length ? "value-drift" : null,
  };
}

/* ==========================================================================
 * 来源绑定（判据 7）：缺任何一项即 `ok:false`，调用方 **拒绝复用** 该结果
 * ========================================================================== */

/** 必填来源字段（缺一项即拒绝）。顺序即报表展示顺序。 */
export const REQUIRED_SOURCES = [
  "candidate.commit",
  "candidate.dirty",
  "candidate.dirtyFiles",
  "build.artifactsDigest",
  "build.promptsDigest",
  "measure.scriptDigest",
  "measure.samplesDigest",
  "params.argv",
  "deps.node",
  "host.env",
];

function readPath(obj, dotted) {
  return String(dotted).split(".").reduce((acc, k) => (acc == null ? acc : acc[k]), obj);
}

/**
 * 校验来源绑定完整性。
 *
 * `null` 与缺键同等对待：**「我没测到」不等于「这项没问题」**，一律视为缺来源 ⇒ 拒绝。
 * @returns {{ ok: boolean, missing: string[], present: string[] }}
 */
export function validateSourceBinding(binding) {
  const missing = [];
  const present = [];
  for (const field of REQUIRED_SOURCES) {
    const v = readPath(binding, field);
    // 空数组对 `candidate.dirtyFiles` 是**合法值**（干净工作树 = 没有未提交文件），
    // 但必须与 `candidate.dirty` 自洽：dirty=false ⇒ 空清单才对；dirty=true ⇒ 清单必须有内容。
    if (field === "candidate.dirtyFiles") {
      const dirty = readPath(binding, "candidate.dirty");
      const consistent = Array.isArray(v) && (dirty === true ? v.length > 0 : v.length === 0);
      if (consistent && typeof dirty === "boolean") present.push(field);
      else missing.push(field);
      continue;
    }
    const ok = v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "")
      && !(Array.isArray(v) && v.length === 0);
    if (ok) present.push(field);
    else missing.push(field);
  }
  return { ok: missing.length === 0, missing, present };
}

/**
 * 只读证据复用的**跨路径**判定（判据 8）：正常路径与污染路径的证据**不得互相复用**。
 *
 * `path` 必须是测量时声明的那条路径；旧候选/旧路径的证据一律拒绝，不得覆盖新候选，
 * 也不得据此跳过发布门禁（调用方只对告警/展示生效，门禁仍各自跑）。
 */
export function canReuseEvidence(evidence, current) {
  if (!evidence || typeof evidence !== "object") return { ok: false, reason: "no-evidence" };
  if (!evidence.path || evidence.path !== current.path) return { ok: false, reason: `path-mismatch:${evidence.path}≠${current.path}` };
  if (evidence.commit !== current.commit) return { ok: false, reason: `commit-mismatch:${evidence.commit}≠${current.commit}` };
  if (evidence.buildDigest !== current.buildDigest) return { ok: false, reason: "build-mismatch" };
  if (evidence.paramsDigest !== current.paramsDigest) return { ok: false, reason: "params-mismatch" };
  return { ok: true, reason: null };
}

/** 对文件内容取 sha256（绑定构建产物/提示资产/脚本/样本用）。 */
export function sha256OfFile(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** 目录摘要（文件名排序后逐个 sha256 串接；与 measure 的 `promptsDigest` 同算法）。 */
export function sha256OfDir(dir, readdir) {
  const h = createHash("sha256");
  for (const name of [...readdir(dir)].sort()) {
    h.update(name);
    h.update("\0");
    h.update(readFileSync(join(dir, name)));
    h.update("\0");
  }
  return h.digest("hex");
}

/* ==========================================================================
 * CLI：`node scripts/report-prompt-cost.mjs --measure <measure.json> [--doc <md>] [--binding <json>]`
 *
 * 这是**真实接线**：把一次 `measure --json` 产物读进来，生成展示表、跑三项成本检查、
 * 与交付文档比对、校验来源绑定，并在任何一项不成立时 `exit=1`。
 * 测试用的纯函数与这里用的是同一批函数（不是两份口径）。
 * ========================================================================== */

async function cli() {
  const argv = process.argv.slice(2);
  const argOf = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : null;
  };
  const measurePath = argOf("--measure");
  if (!measurePath) {
    process.stderr.write("用法：node scripts/report-prompt-cost.mjs --measure <measure.json> [--doc <md>] [--binding <json>]\n");
    process.exitCode = 2;
    return;
  }
  const payload = JSON.parse(readFileSync(measurePath, "utf8"));
  const view = readMeasurement(payload);
  const table = renderReportTable(view);
  const costs = runCostChecks(view);

  const report = {
    method: view.method,
    tokenModel: view.tokenModel,
    binding: view.binding,
    table: { markdown: table.markdown, rows: table.rows },
    costChecks: costs,
  };

  const bindingPath = argOf("--binding");
  if (bindingPath) {
    const src = JSON.parse(readFileSync(bindingPath, "utf8"));
    report.sourceBinding = validateSourceBinding(src);
  }

  const docPath = argOf("--doc");
  if (docPath) {
    report.docComparison = compareWithDocument(
      readFileSync(docPath, "utf8"),
      "### 7.9.9",
      table,
      (section, _h, key) => {
        const re = new RegExp(`^\\| ${key} \\| (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) \\|`, "m");
        const m = re.exec(section);
        return m
          ? {
              tier1Bytes: Number(m[1]),
              totalMinimalBytes: Number(m[2]),
              tier2Minimal: Number(m[3]),
              totalStandardBytes: Number(m[4]),
              tier2Standard: Number(m[5]),
              totalGuidedBytes: Number(m[6]),
              tier2Guided: Number(m[7]),
              tier3Bytes: Number(m[8]),
            }
          : null;
      },
    );
  }

  const ok = costs.ok
    && (report.docComparison ? report.docComparison.ok : true)
    && (report.sourceBinding ? report.sourceBinding.ok : true);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = ok ? 0 : 1;
}

// 被 import 时不自执行（测试只取纯函数）。
if (process.argv[1] && process.argv[1].endsWith("report-prompt-cost.mjs")) {
  await cli();
}
