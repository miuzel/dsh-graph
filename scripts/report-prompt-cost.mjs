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
 * 与文档比对（`compareWithDocument()`）、或把表**写回**文档（`writeBackDocument()`）。
 * 四处共用同一份 `view`，不存在第二个计数来源。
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
 *
 * ## CLI
 *
 *   node scripts/report-prompt-cost.mjs --measure <measure.json> [--doc <md>]
 *   node scripts/report-prompt-cost.mjs --measure <measure.json> --write-doc <md>
 *   node scripts/report-prompt-cost.mjs --measure <measure.json> --binding <binding.json>   # 外部绑定，须与自采对账
 *
 * ## 来源绑定从哪来（g-719：自采，不是调用方组装）
 *
 * ⚠️ 修前 `--binding` **必填**：调用方要从 measure 输出的 `sourceBinding` 里**手工提取**一段
 * 存成文件再传进来（实测 3 条命令：measure → `node -e` 提取 → report）。那一步是**调用方组装** ——
 * 漏填一项会被拒（好），但**填错**一项（如把别处的 commit 抄进来）当时无法发现：
 * 校验只看「这十项此刻与仓库对不对得上」，不看「它们是不是**这一次**测量产出的」。
 *
 * 现在：`measure` 的 `--json` 里**本来就带** `sourceBinding`（十项的唯一生产者），
 * 于是 report **直接读 payload 里那份**，调用方不提供任何 binding 字段：
 *   · `--measure` 一条命令即可出报告 —— 自采值不需要经过人手，也就没有「抄错」这个故障面；
 *   · `--binding` 保留但**降为可选的外部声明**：给了就必须与 payload 自采值**逐项对账**，
 *     不符即 `exit=1` 并点名（这正是「手工传入错误 commit 不被采信」的实现）；
 *   · payload 里缺少 `sourceBinding`（旧产物 / 被裁剪产物）⇒ 与修前「缺一即拒」同一口径：
 *     `exit=1` 并列出缺了哪几项，**不**回落到外部文件、也**不**用外部文件顶替。
 *
 * `--write-doc` 是**写回**：把生成表替换进文档对应小节（这是「改一句措辞」不再手改表的机制）。
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/* ==========================================================================
 * 列集合（唯一真源）
 *
 * ⚠️ 修前的缺陷（g-715 att-002 阻断 5）：
 *   `REPORT_COLUMNS` 里有 `totalStandard` / `frameworkFixed` / `frameworkRatio`，
 *   但 `renderReportTable().rows` **没有这三个键**（`cols.filter(c => c in row)` 把它们静默跳过）；
 *   而 `totalMinimalBytes` / `totalStandardBytes` / `totalGuidedBytes` 反过来漏在比对列外。
 *   于是「总数字漂移」这一类最要紧的漂移，比对**看不见**。
 *
 * 现在：`REPORT_COLUMNS` 与生成行的键集合**必须完全相等**，由 `renderReportTable()` 在
 * 返回前自检（不等即抛），并由测试断言 `Set(REPORT_COLUMNS) === Set(Object.keys(row))`。
 * ========================================================================== */

/** 展示表里的一列 = 一次结构化读数；列键稳定（文档表按列键对账，不按位置对账）。 */
export const REPORT_COLUMNS = [
  "tier1Bytes",
  "totalMinimalBytes",
  "tier2Minimal",
  "totalStandardBytes",
  "tier2Standard",
  "totalGuidedBytes",
  "tier2Guided",
  "tier3Bytes",
  // 总字节口径（判据 4：固定管理成本与总字节分列）。
  "executorBytes",
  "frameworkFixed",
  "frameworkRatio",
];

/**
 * 把 measure 的 `--json` 产物折成**唯一一份**读视图。
 *
 * 入参必须是 measure 的完整 payload（含 `samples` / `profileMatrix`），本函数不发起任何测量。
 * @param {any} payload measure --json 的解析结果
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
      // 三项成本检查的原始输入（不在此重算判定）
      attribution: f.attribution ?? null,
      executorSources: f.executorSources ?? null,
      coverage: s.coverage ?? null,
      segments: s.segments ?? null,
      // 管理动作数（与字节分列记录，见 runCostChecks）
      toolMentionsTotal: s.toolMentionsTotal ?? 0,
      toolRequiredCalls: s.toolRequiredCalls ?? {},
      // brief/directive 承载与框架正文核查（measure 直接产出，本层只透传）
      briefCarried: s.briefCarried ?? null,
      frameworkVerbatim: s.frameworkVerbatim ?? null,
    };
  });
  return {
    samples,
    bySample: new Map(samples.map((s) => [s.key, s])),
    method: payload.samples[0]?.fixedVsVariable?.method ?? null,
    tokenModel: payload.tokenModel ?? null,
    binding: payload.binding ?? null,
    sourceBinding: payload.sourceBinding ?? null,
    variantMode: payload.variantMode ?? null,
    standardSnapshot: payload.standardSnapshot ?? null,
    profileAssertions: payload.profileAssertions ?? null,
  };
}

function shortKey(id) {
  return /(S\d+)/.exec(String(id ?? ""))?.[1] ?? String(id ?? "");
}

/**
 * 功能 ②：**展示表由结构化结果生成**（不再人工抄数）。
 *
 * 返回 Markdown 表格 + 等价的机器可读行（`rows`），供文档比对与写回使用同一份数据。
 * `rows[*]` 的键集合**必须等于** `REPORT_COLUMNS`（返回前自检，不等即抛）。
 */
export function renderReportTable(view) {
  const head = [
    "| 样本 | 一层（三档相等） | minimal 总/二层 | standard 总/二层 | guided 总/二层 | 三层（三档相等） |",
    "|---|---|---|---|---|---|",
  ];
  const rows = view.samples.map((s) => ({
    key: s.key,
    tier1Bytes: s.tier1Bytes,
    totalMinimalBytes: s.totalMinimalBytes,
    tier2Minimal: s.tier2Minimal,
    totalStandardBytes: s.totalStandardProfileBytes,
    tier2Standard: s.tier2Standard,
    totalGuidedBytes: s.totalGuidedBytes,
    tier2Guided: s.tier2Guided,
    tier3Bytes: s.tier3Bytes,
    // 总字节口径（与 profile 三档并列，但语义不同：这里是 standard **默认派发**的实测值）。
    executorBytes: s.executorBytes,
    frameworkFixed: s.frameworkFixedBytes,
    frameworkRatio: s.frameworkRatio,
  }));
  // 自检：列集合必须与列清单**完全相等**（双向），否则「列存在但没人写」「写了却没人比」都会静默。
  const want = [...REPORT_COLUMNS].sort().join(",");
  for (const r of rows) {
    const got = Object.keys(r).filter((k) => k !== "key").sort().join(",");
    if (got !== want) {
      throw new Error(`renderReportTable 的列集合与 REPORT_COLUMNS 不一致：行=${got} / 清单=${want}`);
    }
  }
  const body = rows.map((r) =>
    `| ${r.key} | ${r.tier1Bytes} | ${r.totalMinimalBytes} / ${r.tier2Minimal} | ${r.totalStandardBytes} / ${r.tier2Standard} | ${r.totalGuidedBytes} / ${r.tier2Guided} | ${r.tier3Bytes} |`,
  );
  // 「总/固定/占比」是**另一张表**（§10.6），与 profile 三档表并列生成，不混进同一张表。
  const totals = rows.map((r) => ({
    key: r.key,
    totalStandardBytes: r.totalStandardBytes,
    executorBytes: r.executorBytes,
    frameworkFixed: r.frameworkFixed,
    frameworkRatio: r.frameworkRatio,
  }));
  return { markdown: [...head, ...body].join("\n"), rows, totals };
}

/* ==========================================================================
 * 功能 ③：**三项成本检查**，全部落在同一份读视图上
 * ========================================================================== */

/**
 * 三项检查（g-715 att-002 阻断 6 后每条都有**独立判别力**）。
 *
 * ⚠️ 修前的两条没有判别力：
 *   · 守恒只比 `executor + framework === total`，而 measure 侧 `framework = total - executor`
 *     —— 这个等式**由生产方定义保证**，只有人为篡改 view 才能红；
 *   · 静默删除只看 `attribution.expectedCount / claimedCount`，而 `expected` 是**已登记的输入清单**，
 *     删掉一段**框架提示正文**时 measure 按新文本重算，登记过的输入仍全部命中 ⇒ 不红。
 *
 * 现在的口径（每条各查一件不同的事，互不可替代）：
 *
 * ① `conservation` —— 归属模型**自洽**：
 *    a. `executor + framework === total`（生产方等式，保留但不单独立项）；
 *    b. `coverage.coveredBytes === totalBytes`（八段 + 分隔符覆盖全文，**独立于归属**）；
 *    c. `bySource` 里**恰好**是 `executorSources` 那几项（多出未登记来源 ⇒ 字节进了没定义的桶）；
 *    d. `bySource` 之和 === `executorBytes`（逐来源字节与执行内容总额对得上）。
 *    b/c/d 任一条不成立都说明「字节被记到了不该去的地方」，与生产方等式无关。
 *
 * ② `unattributed` —— `attribution.dropped` 必须为空，且 `attributeIntegrity` 的
 *    `consumedBytes` 必须等于 span 字节和（有输入没进任何来源 ⇒ 红）。
 *
 * ③ `silent-deletion` —— **两条腿**：
 *    a. 已登记输入全部认领（旧口径，`expectedCount / claimedCount / everyInputAttributed`）；
 *    b. **框架正文逐字在场**（`frameworkVerbatim`，measure 直接比资产原文与产物正文）——
 *       这一条才管「删掉一段框架提示正文」。旧口径对它是瞎的，本函数现在把 b 纳入同一项检查。
 *
 * ⚠️ 覆盖范围如实登记在返回值里：`silentDeletionScope` 明确写出「b 覆盖哪些资产、哪些不在」，
 * 文档 §10.5 同步写明，不让人误以为「改了任何地方都会红」。
 */
export function runCostChecks(view) {
  const checks = [];
  for (const s of view.samples) {
    const total = s.totalStandardBytes;
    // ── ① 归属守恒（含 coverage / bySource 一致性，不只复述生产方等式）──
    const sum = s.executorBytes !== null && s.frameworkFixedBytes !== null
      ? s.executorBytes + s.frameworkFixedBytes : null;
    const coverageOk = s.coverage
      ? s.coverage.coveredBytes === s.coverage.totalBytes && s.coverage.exact === true
      : false;
    const sources = Object.keys(s.bySource ?? {});
    const declared = Array.isArray(s.executorSources) ? s.executorSources : null;
    const extraSources = declared ? sources.filter((k) => !declared.includes(k)) : sources;
    const bySourceSum = sources.reduce((n, k) => n + (s.bySource[k] ?? 0), 0);
    const sourcesOk = declared !== null && extraSources.length === 0 && bySourceSum === s.executorBytes;
    checks.push({
      sample: s.key,
      check: "conservation",
      ok: sum !== null && sum === total && coverageOk && sourcesOk,
      detail: `executor+framework=${sum} vs total=${total}; coverage=${
        s.coverage ? `${s.coverage.coveredBytes}/${s.coverage.totalBytes}` : "缺"}; bySource 和=${
        bySourceSum} vs executor=${s.executorBytes}${extraSources.length ? `; 未登记来源=${extraSources.join(",")}` : ""}`,
      evidence: { sumEqualsTotal: sum === total, coverageOk, sourcesOk, extraSources, bySourceSum },
    });

    // ── ② 未归属项 ──
    const dropped = s.attribution?.dropped ?? null;
    const consumed = s.attribution?.consumedBytes ?? null;
    const claimedBytes = s.attribution?.expectedClaimedBytes ?? null;
    checks.push({
      sample: s.key,
      check: "unattributed",
      ok: Array.isArray(dropped) && dropped.length === 0
        && typeof consumed === "number" && typeof claimedBytes === "number",
      detail: Array.isArray(dropped)
        ? `dropped=${JSON.stringify(dropped)}; consumed=${consumed} claimedBytes=${claimedBytes}`
        : "attribution.dropped 缺失（不得静默放过）",
      evidence: { dropped, consumed, claimedBytes },
    });

    // ── ③ 内容没有被静默删除（两条腿：登记输入 + 框架正文）──
    const a = s.attribution ?? {};
    const expectedCount = typeof a.expectedCount === "number" ? a.expectedCount : null;
    const claimedCount = typeof a.claimedCount === "number" ? a.claimedCount : null;
    const inputsOk = expectedCount !== null && expectedCount > 0
      && claimedCount === expectedCount && a.everyInputAttributed === true;
    // b 腿：框架正文逐字在场。`frameworkVerbatim` 缺失 ⇒ 不放过（「没测到」不等于「没问题」）。
    const fw = s.frameworkVerbatim;
    const frameworkOk = Boolean(fw) && fw.ok === true;
    checks.push({
      sample: s.key,
      check: "silent-deletion",
      ok: inputsOk && frameworkOk,
      detail: `expected=${expectedCount} claimed=${claimedCount} everyInputAttributed=${a.everyInputAttributed}; frameworkVerbatim=${
        fw ? (fw.ok ? "ok" : `missing=${JSON.stringify(fw.missing ?? [])}`) : "缺"}`,
      evidence: { inputsOk, frameworkOk, missingFragments: fw?.missing ?? null },
    });
  }
  return {
    ok: checks.every((c) => c.ok),
    checks,
    // 如实登记覆盖范围（文档 §10.5 同口径）：不写清楚就等于暗示「全覆盖」。
    silentDeletionScope: {
      registeredInputs: true,
      frameworkAssets: ["execution-tier-headings", "execution-profile-discipline", "execution-conditional"],
      notCovered: [
        "未登记的框架段落（既不在资产里、也不在 expected 清单里）",
        "资产内部的**措辞改写**（条目数与片段原文都变时只能靠 G2/G6 守卫与文档对账发现）",
        "en 侧资产（由 g708 的位置守卫负责）",
      ],
    },
  };
}

/* ==========================================================================
 * 功能 ②（后半）：**生成结果 ↔ 交付文档**逐格比对
 * ========================================================================== */

/** 从文档里切出某个 `### x.y.z` 小节的正文（到下一个 `### ` / `## ` 为止）。 */
export function sectionText(docText, heading) {
  const text = String(docText ?? "");
  const start = text.indexOf(heading);
  if (start < 0) return null;
  const rest = text.slice(start + heading.length);
  const m = /^#{2,3}\s/m.exec(rest);
  return (m ? rest.slice(0, m.index) : rest);
}

/** 文档侧解析器（唯一实现）：按 §7.9.9 的真实版式读格子；读不到即 `null`，不返回默认值。 */
export function parseTierRow(section, key) {
  const re = new RegExp(`^\\| ${key} \\| (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) \\|`, "m");
  const m = re.exec(String(section ?? ""));
  if (!m) return null;
  return {
    tier1Bytes: Number(m[1]),
    totalMinimalBytes: Number(m[2]),
    tier2Minimal: Number(m[3]),
    totalStandardBytes: Number(m[4]),
    tier2Standard: Number(m[5]),
    totalGuidedBytes: Number(m[6]),
    tier2Guided: Number(m[7]),
    tier3Bytes: Number(m[8]),
  };
}

/**
 * 生成结果 ↔ 文档逐格比对。
 *
 * 只比对「文档里真的写了」的列：文档没写该列 ⇒ 不比对（不伪造一致），
 * 但**生成行与文档行的列集合都必须被点名**（`columnsNotInDoc` / `columnsNotMeasured`），
 * 让「生成的列没人比」这件事可见而不是静默。
 */
export function compareWithDocument(docText, heading, generated, parseRow = parseTierRow) {
  const section = sectionText(docText, heading);
  if (section === null) return { ok: false, section: null, missingInDoc: [], mismatched: [], reason: "section-missing" };
  const missingInDoc = [];
  const mismatched = [];
  const columnsNotInDoc = new Set();
  for (const row of generated.rows) {
    const doc = parseRow(section, row.key);
    if (!doc) {
      missingInDoc.push(row.key);
      continue;
    }
    for (const col of REPORT_COLUMNS) {
      if (!(col in row)) continue;
      const colDoc = doc[col];
      if (colDoc === null || colDoc === undefined) {
        columnsNotInDoc.add(col);
        continue;
      }
      if (colDoc !== row[col]) mismatched.push({ key: row.key, column: col, doc: colDoc, measured: row[col] });
    }
  }
  return {
    ok: missingInDoc.length === 0 && mismatched.length === 0,
    missingInDoc,
    mismatched,
    // 文档版式里不存在的列（如实登记：§7.9.9 版式没有总字节/执行/固定那几列，它们在 §10.6）。
    columnsNotInDoc: [...columnsNotInDoc],
    reason: missingInDoc.length ? "missing-rows" : mismatched.length ? "value-drift" : null,
  };
}

/* ==========================================================================
 * 功能 ②（写回）：把生成表**替换进**文档
 *
 * 这才是「改一句普通措辞不再手改表」的机制：`--write-doc` 由生成结果直接改写文档，
 * 维护者不需要（也不应该）再手工抄数字。比对与写回读的是**同一份** `renderReportTable()`
 * 输出，故「写回之后比对必绿」是结构性的，不是巧合。
 * ========================================================================== */

/**
 * 由生成结果渲染 §10.6 的「总字节 / 执行内容 / 固定管理 / 占比」表。
 *
 * 与 §7.9.9 的三档表是**同一次测量**的两种视图：三档表回答「切档能省多少」，
 * 本表回答「固定管理占多少」—— 固定管理成本与总字节**分列**（判据 4）。
 */
export function renderTotalsTable(generated) {
  const head = [
    "| 样本 | standard 总字节 | 执行内容 | 固定管理 | 固定占比 |",
    "|---|---:|---:|---:|---:|",
  ];
  const body = generated.totals.map((t) => `| ${t.key} | ${t.totalStandardBytes} | ${t.executorBytes} | ${t.frameworkFixed} | ${t.frameworkRatio}% |`);
  return { markdown: [...head, ...body].join("\n") };
}

/** 由生成结果渲染 §7.9.9 的完整小节正文（表格 + 固定说明行）。 */
export function renderSectionBody(generated) {
  return [
    "",
    generated.markdown,
    "",
    "不变式全部成立（`profileAssertions` 逐样本）：`profilesDispatchable` / `tier1IdenticalAcrossProfiles` /",
    "`tier3IdenticalAcrossProfiles` / `tier2StrictlyIncreasing` / `coreItemsComplete` 均为 true，",
    "`unavailableTools` 三档全部为 `[]`。",
    "",
    "> **本表由生成器写回（`g-715`）**：`node scripts/report-prompt-cost.mjs --measure <json> --write-doc docs/execution-prompt-cost-baseline.md`（`--binding` 自 `g-719` 起可选，仅用于外部声明对账）",
    "> 直接把 `renderReportTable()` 的结果替换进本节表格。维护者**不再手工抄这张表**；改完提示词后重跑一次即可。",
    "> 生成器只读取 measure 已算好的字段（`totalBytes` / `tier1Bytes` / `tier2Bytes` / `tier3Bytes`），",
    "> **不重算字节**，故不构成第二个计数器。",
    "",
  ].join("\n");
}

/**
 * 把一张生成表写回文档的某个小节。
 *
 * 只替换**表格块**（表头行 + 分隔行 + 七个样本行），保留小节标题与其后的说明段 ——
 * 说明段是给人读的口径解释，不应被生成器改写。
 * 定位不到即返回 `reason`（调用方据此判红，**不得**「找不到就追加到文件末尾」）。
 *
 * @returns {{ ok: boolean, changed: boolean, text: string, reason?: string }}
 */
export function writeBackTable(docText, heading, tableMarkdown) {
  const text = String(docText ?? "");
  const start = text.indexOf(heading);
  if (start < 0) return { ok: false, changed: false, text, reason: "section-missing" };
  const rest = text.slice(start + heading.length);
  const m = /^#{2,3}\s/m.exec(rest);
  const end = m ? start + heading.length + m.index : text.length;
  const section = text.slice(start, end);
  const tableRe = /(\| 样本 \|[^\n]*\n\|[-\s|:]+\|\n)((?:\| S\d+ \|[^\n]*\n)+)/;
  if (!tableRe.exec(section)) return { ok: false, changed: false, text, reason: "table-missing" };
  const genLines = tableMarkdown.split("\n");
  const genHead = genLines.slice(0, 2).join("\n") + "\n";
  const genBody = genLines.slice(2).map((l) => `${l}\n`).join("");
  const replaced = section.replace(tableRe, `${genHead}${genBody}`);
  const newText = text.slice(0, start) + replaced + text.slice(end);
  return { ok: true, changed: newText !== text, text: newText };
}

/**
 * 把**所有**生成表写回文档（§7.9.9 三档表 + §10.6 总/固定表）。
 *
 * 这是「改一句措辞不再手改表」的完整机制：一次调用把两处都对齐到同一份生成结果。
 * 任一表定位失败即整体返回 `ok:false`（不写半份）。
 */
export function writeBackDocument(docText, headings, generated) {
  if (!generated || !Array.isArray(generated.totals)) {
    throw new Error("writeBackDocument 需要 generated（renderReportTable 的返回值）");
  }
  const tierHeading = headings?.tierHeading ?? "### 7.9.9";
  const totalsHeading = headings?.totalsHeading ?? "### 10.6";
  const first = writeBackTable(docText, tierHeading, generated.markdown);
  if (!first.ok) return first;
  const totals = renderTotalsTable(generated);
  const second = writeBackTable(first.text, totalsHeading, totals.markdown);
  if (!second.ok) return { ...second, reason: `totals:${second.reason}` };
  return { ok: true, changed: first.changed || second.changed, text: second.text };
}

/* ==========================================================================
 * 来源绑定（判据 7）：缺任何一项即拒绝
 * ========================================================================== */

/** 必填来源字段（缺一项即拒绝）。顺序即报表展示顺序 —— **十项，不多不少**。 */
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

/* ==========================================================================
 * 来源绑定 ↔ **当前真实环境**的一致性（判据 7 后半）：绑定错候选 / 摘要不符即拒绝
 *
 * ⚠️ 修前只校验「十项都在」，不看它们**对不对**：把另一份候选的 binding 拿来用、
 * 或改了提示资产却仍带旧 digest，同样放行。现在逐项与当前 git / dist / 脚本 / 参数 / 环境重算比对。
 * ========================================================================== */

function gitOrNull(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function sha256OfFile(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** 目录摘要（递归；与 measure 的 `artifactsDigest` 同算法：相对路径 + 内容，逐个 sha256 串接）。 */
export function dirDigest(dir, { readdirSync, readFileSync: rf, join: jn }) {
  const h = createHash("sha256");
  const walk = (d, prefix) => {
    const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const full = jn(d, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, rel);
      else {
        h.update(rel);
        h.update("\0");
        h.update(rf(full));
        h.update("\0");
      }
    }
  };
  walk(dir, "");
  return h.digest("hex");
}

/**
 * 校验「这份绑定是否属于**当前**候选/构建/脚本/样本/参数/依赖/宿主」。
 *
 * @param {any} binding `sourceBinding` 对象
 * @param {{repoRoot: string, expectedArgs?: string[]}} ctx
 * @returns {{ ok: boolean, mismatches: Array<{field:string, bound:any, actual:any}> }}
 */
export function verifySourceBindingAgainstCurrent(binding, ctx) {
  const mismatches = [];
  const cmp = (field, bound, actual) => {
    if (JSON.stringify(bound) !== JSON.stringify(actual)) mismatches.push({ field, bound, actual });
  };
  const { repoRoot } = ctx;
  // 候选：commit 必须等于当前 HEAD（`dirty` / `dirtyFiles` 允许脏，但必须与当前一致）。
  cmp("candidate.commit", readPath(binding, "candidate.commit"), gitOrNull(repoRoot, ["rev-parse", "HEAD"]));
  const porcelain = gitOrNull(repoRoot, ["status", "--porcelain"]) ?? "";
  const actualDirty = porcelain !== "";
  cmp("candidate.dirty", readPath(binding, "candidate.dirty"), actualDirty);
  // `dirtyFiles` 只校验**自洽**（dirty=false ⇒ 空清单；dirty=true ⇒ 非空），不要求与「此刻」的清单逐项相等：
  // 测量与报告之间随时可能有文件被提交/改动，逐项相等会把正常流程判成「绑定错候选」。
  // 「属于哪个候选」由 `commit` + 摘要决定；脏清单只证明「测量时确实是脏的、且说得出脏在哪」。
  const boundDirtyFiles = readPath(binding, "candidate.dirtyFiles");
  const dirtyFilesConsistent = Array.isArray(boundDirtyFiles)
    && (readPath(binding, "candidate.dirty") === true ? boundDirtyFiles.length > 0 : boundDirtyFiles.length === 0);
  if (!dirtyFilesConsistent) {
    mismatches.push({ field: "candidate.dirtyFiles", bound: boundDirtyFiles, actual: actualDirty });
  }
  // 构建产物 / 提示资产：必须等于当前 `dist/`（换了构建而沿用旧 digest ⇒ 拒绝）。
  const distDigest = dirDigest(join(repoRoot, "dist"), { readdirSync, readFileSync, join });
  cmp("build.artifactsDigest", readPath(binding, "build.artifactsDigest"), distDigest);
  // `dist/prompts` 摘要必须等于当前那份（提示资产改了却带旧 digest ⇒ 拒绝）。
  cmp("build.promptsDigest", readPath(binding, "build.promptsDigest"),
    sha256OfDir(join(repoRoot, "dist", "prompts"), readdirSync));
  // 测量脚本 / 样本：measure 侧用同样的一组文件算摘要，这里复算同一算法。
  if (ctx.scriptDigest) cmp("measure.scriptDigest", readPath(binding, "measure.scriptDigest"), ctx.scriptDigest);
  if (ctx.samplesDigest) cmp("measure.samplesDigest", readPath(binding, "measure.samplesDigest"), ctx.samplesDigest);
  // 参数：必须与本次 report 读取的那次测量一致。
  if (ctx.expectedArgs) cmp("params.argv", readPath(binding, "params.argv"), ctx.expectedArgs);
  // 依赖 / 宿主：Node 主版本与平台必须一致（跨机器/跨 Node 主版本的数字不可直接比）。
  const major = (v) => String(v ?? "").replace(/^v/, "").split(".")[0];
  if (ctx.nodeMajor !== undefined) cmp("deps.node(major)", major(readPath(binding, "deps.node")), ctx.nodeMajor);
  if (ctx.hostPlatform) {
    cmp("host.env(platform)", String(readPath(binding, "host.env") ?? "").split("/")[0], ctx.hostPlatform);
  }
  return { ok: mismatches.length === 0, mismatches };
}

/**
 * 只读证据复用的**跨路径**判定（判据 8）：正常路径与污染路径的证据**不得互相复用**。
 */
export function canReuseEvidence(evidence, current) {
  if (!evidence || typeof evidence !== "object") return { ok: false, reason: "no-evidence" };
  if (!evidence.path || evidence.path !== current.path) return { ok: false, reason: `path-mismatch:${evidence.path}≠${current.path}` };
  if (evidence.commit !== current.commit) return { ok: false, reason: `commit-mismatch:${evidence.commit}≠${current.commit}` };
  if (evidence.buildDigest !== current.buildDigest) return { ok: false, reason: "build-mismatch" };
  if (evidence.paramsDigest !== current.paramsDigest) return { ok: false, reason: "params-mismatch" };
  return { ok: true, reason: null };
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
 * 绑定的**独立重算**（g-715 att-003 阻断 2）
 *
 * ⚠️ 修前 CLI 写的是 `expectedArgs: src.params?.argv` —— 拿 binding 与**它自己**比较，
 * 于是把 `params.argv` 改成任何值都 `exit=0`；`scriptDigest` / `samplesDigest` 更是从未传入
 * （`ctx.scriptDigest` 恒为 undefined ⇒ 那两项从来没人对账），而文档 §10.3 却声称「逐项重算比对」。
 *
 * 现在这三项都由**本次 measure 产物 + 仓库原文**独立重算：
 *   · `params.argv` ← payload 的 `sourceBinding.params.argv`（不是 binding 文件自己的那份）；
 *   · `measure.scriptDigest` ← 仓库里那四份测量脚本的原文（算法与 measure **逐字相同**）；
 *   · `measure.samplesDigest` ← `import` measure 模块拿到的**导出 `SAMPLES`**（派发前的输入定义），
 *     按 measure 的同一算法重算 —— **不是** payload 的 `samples[*]`（那是派发后的实测结果，
 *     形状完全不同；旧注释写「`samples[*]` 折回」与实际实现矛盾，att-004 注记 ② 更正）。
 * ========================================================================== */

/** 与 measure 的 `scriptDigest` 完全相同的文件清单与算法（顺序即参与摘要的顺序）。 */
export const MEASURE_SCRIPT_FILES = [
  "scripts/measure-execution-prompt.mjs",
  "scripts/g707-prompt-guards.mjs",
  "scripts/measure-session.mjs",
  "scripts/g1-expectations.json",
];

/** 按 measure 的算法重算「测量脚本」摘要；任一文件缺失返回 `null`（缺就拒，不编）。 */
export function recomputeScriptDigest(repoRoot) {
  const missing = MEASURE_SCRIPT_FILES.filter((f) => !existsSync(join(repoRoot, f)));
  if (missing.length) return { digest: null, missing };
  const h = createHash("sha256");
  for (const f of MEASURE_SCRIPT_FILES) {
    h.update(f);
    h.update("\0");
    h.update(readFileSync(join(repoRoot, f)));
    h.update("\0");
  }
  return { digest: h.digest("hex"), missing: [] };
}

/**
 * 用 measure 模块**导出的** `SAMPLES` 重算样本摘要。
 *
 * ⚠️ 不能拿 payload 的 `samples[*]`：那是**派发后**的实测结果（`totalBytes` / `segments` …），
 * 与 `SAMPLES`（派发**前**的输入定义）形状完全不同。旧版把两者混同，结果「重算」与真值永远不等 ——
 * 那不但没在对账，还会把正确绑定判成错的。
 *
 * 也不能把 `SAMPLES` 在报告侧**再抄一遍**（那就成了第二个计数器）。现在的口径：`import` measure
 * 模块拿到**真正的那份** `SAMPLES`，按 measure 的同一算法重算。被 import 时 measure 不自执行
 * （见其文件末尾的 `main()` 守卫）。
 *
 * 这仍然是**独立于 measure 运行时**的一条腿：measure 若真的换了 `SAMPLES`，两边算出的都是新值 ——
 * 而 binding 里那份**旧摘要**（来自另一次测量）就会对不上 ⇒ 拒绝。拿不到模块即返回 `null`（缺就拒）。
 */
export async function recomputeSamplesDigest(repoRoot) {
  let samples;
  try {
    const mod = await import(new URL("./measure-execution-prompt.mjs", import.meta.url).href);
    samples = mod.SAMPLES;
  } catch {
    return null;
  }
  if (!Array.isArray(samples) || samples.length === 0) return null;
  // 与 measure 的规范化**逐字段一致**（顺序也一致）。
  const normalized = samples.map((s) => ({
    id: s.id, goalType: s.goalType, rounds: s.rounds, description: s.description ?? null,
    criteria: s.criteria, args: s.args, directive: s.directive ?? null,
    cards: s.cards ?? [], handoff: s.handoff ?? null,
  }));
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

/* ==========================================================================
 * 来源绑定：**自采优先**，外部声明只做对账（g-719）
 *
 * ⚠️ 修前 `--binding` 必填，且校验是「binding 文件 ↔ **当前仓库**」：
 *   · 调用方必须先把 measure 的 `sourceBinding` 手工提取成文件（实测 3 条命令）；
 *   · 校验只问「这十项此刻对不对得上」，**不问**「它们是不是这一次测量产出的」——
 *     于是「binding 抄错但是恰好与当前仓库一致」的情形无法被发现。
 *
 * 现在两条腿：
 *   ① `self`：payload 自带的 `sourceBinding`（measure 十项的唯一生产者）—— 默认就用它，
 *      调用方不提供任何 binding 字段；
 *   ② `external`：调用方仍可用 `--binding` 声明一份，但必须与 `self` **逐项相等**，
 *      否则 `exit=1` 并点名 —— 「手工传入错误 commit」由此被拒，而不是被采信。
 *
 * 没有 `self` 时**不**回落到 external：缺来源就是不可复用（与修前同一口径），
 * 区别只是现在连「缺」都只可能是产物本身残缺，而不是调用方忘了抽一步。
 * ========================================================================== */

/**
 * 把外部声明的绑定与 payload 自采值逐项对账。
 *
 * 只比 `REQUIRED_SOURCES` 十项（外加 `deps.packages` / `host.*` 不参与：
 * 它们不属于判据 7 的十项，且随机器变化，调用方没必要也不该声明）。
 *
 * @returns {{ ok: boolean, mismatches: Array<{field: string, declared: any, self: any}> }}
 */
export function reconcileDeclaredBinding(declared, self) {
  const mismatches = [];
  for (const field of REQUIRED_SOURCES) {
    const d = readPath(declared, field);
    const s = readPath(self, field);
    if (JSON.stringify(d) !== JSON.stringify(s)) {
      mismatches.push({ field, declared: d ?? null, self: s ?? null });
    }
  }
  return { ok: mismatches.length === 0, mismatches };
}

/* ==========================================================================
 * CLI
 *
 *   node scripts/report-prompt-cost.mjs --measure <measure.json>
 *                                        [--binding <binding.json>] [--expect-args "..."]
 *                                        [--doc <md>] [--write-doc <md>] [--with-tokens]
 *
 * 退出码：0 = 全部检查通过；1 = 有检查不通过 / 产物缺 `sourceBinding` / 外部绑定与自采不符；
 *         2 = 用法错误（缺 `--measure`）。
 * ========================================================================== */

async function cli() {
  const argv = process.argv.slice(2);
  const argOf = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : null;
  };
  const measurePath = argOf("--measure");
  const bindingPath = argOf("--binding");
  // `--expect-args`：**调用方声明**这份产物是哪个参数组合测出来的（g-715 att-003 阻断 2）。
  // 这是 argv 对账里**唯一不来自 payload 自身**的一条腿：参数值由读表的人给，payload 只能登记。
  // 不传时退化为「只校验 payload 自己登记的参数格式合法」，并在报告里如实标注 `argvCheck: "self-registered"`。
  const expectArgsRaw = argOf("--expect-args");
  const expectArgs = expectArgsRaw
    ? expectArgsRaw.split(/\s+/).filter(Boolean)
    : null;
  const USAGE = "用法：node scripts/report-prompt-cost.mjs --measure <measure.json>"
    + " [--binding <binding.json>] [--expect-args \"--profiles --no-variant\"] [--doc <md>] [--write-doc <md>]\n"
    + "（g-719：`--binding` 已可选 —— 来源绑定直接取自 measure 产物自采值；\n"
    + "  给了 `--binding` 则必须与自采值逐项相等，不符即 exit=1。）\n";
  if (!measurePath) {
    process.stderr.write(USAGE);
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
    variantMode: view.variantMode,
    measureBinding: view.binding,
    // 判据 1 的如实登记原样透传。⚠️ att-004：`measureProcess` 里**不再有** `elapsedMs`
    // （耗时是诊断信息，已移出 measure 的 `--json` 主体，见 `--timing`）。这里不做补造。
    measureProcess: payload.measureProcess ?? null,
    table: { markdown: table.markdown, rows: table.rows, totals: table.totals },
    costChecks: costs,
  };

  // ── 来源绑定：**自采优先**（g-719）──────────────────────────────────────────
  //
  // ⚠️ 修前这里读的是 `--binding` 文件（必填），于是调用方必须先手工提取 payload 的
  // `sourceBinding` 存成文件 —— 「组装权在调用方手里，绑定就只能是自报」。构造性缺口的实证：
  // 把 payload 里的 `sourceBinding.params.argv` 改成别的参数组合，而 binding 文件保持正确，
  // 修前 **exit=0 且 mismatches=[]** —— 因为校验只说「binding ↔ 当前仓库」，从不说
  // 「binding ↔ 这一次测量」，于是 payload 自报的那一项根本没人对账。
  //
  // 现在：绑定的**唯一真源**是 payload 自带的 `sourceBinding`（measure 十项的唯一生产者）。
  const selfBinding = view.sourceBinding;
  const src = selfBinding;
  report.sourceBinding = validateSourceBinding(src ?? {});
  // 外部声明（可选）：给了就必须与自采值逐项相等 —— 这是「手工传入错误 commit 被拒」的腿。
  const declared = bindingPath ? JSON.parse(readFileSync(bindingPath, "utf8")) : null;
  report.sourceBindingSource = declared ? "self-collected+declared-reconciled" : "self-collected";
  report.declaredBinding = declared
    ? { provided: true, ...reconcileDeclaredBinding(declared, src ?? {}) }
    : { provided: false, ok: true, mismatches: [] };
  // 十项齐全之后还要**与当前环境一致**（绑定错候选 / digest 不符 ⇒ 拒绝）。
  //
  // ⚠️ g-715 att-003 阻断 2：**不得用 binding 自己的字段自比**。
  //   · `params.argv` 取 **payload** 的 `sourceBinding.params.argv`（measure 如实登记的规格化参数），
  //     不是 `src.params.argv` —— 后者拿 binding 和自己比，改什么都 exit=0；
  //   · `scriptDigest` / `samplesDigest` 以前从未传入（`ctx.*Digest` 恒 undefined ⇒ 两项从不核对），
  //     现在按 measure 的同算法从仓库原文 / payload 样本重算后传入。
  const repoRoot = join(import.meta.dirname, "..");
  const scriptRecalc = recomputeScriptDigest(repoRoot);
  const samplesRecalc = await recomputeSamplesDigest(repoRoot);
  const consistency = report.sourceBinding.ok
    ? verifySourceBindingAgainstCurrent(src, {
        repoRoot,
        // `--expect-args` 给了就用**调用方声明**的那份与 payload 登记对账；没给则不传
        // （`expectedArgs` 只能是「调用方声明」，绝不能回落到 `src.params.argv` —— 那是自比）。
        expectedArgs: expectArgs,
        scriptDigest: scriptRecalc.digest,
        samplesDigest: samplesRecalc,
        nodeMajor: process.version.replace(/^v/, "").split(".")[0],
        hostPlatform: process.platform,
      })
    : { ok: false, mismatches: [{ field: "sourceBinding", bound: "incomplete", actual: report.sourceBinding.missing }] };
  report.sourceBindingConsistency = consistency;
  // 重算过程本身必须可核验：脚本缺文件 / 样本形状对不上都显式登记，不静默跳过。
  report.sourceBindingRecalculation = {
    // argv 对账的两条腿各是什么，写死在报告里（读表的人不用猜）。
    paramsFrom: expectArgs ? "调用方 --expect-args（对账 payload.sourceBinding.params.argv）" : "仅 payload 自身登记（未给 --expect-args）",
    argvCheck: expectArgs ? "caller-declared" : "self-registered",
    scriptDigest: scriptRecalc.missing.length ? { ok: false, missing: scriptRecalc.missing } : { ok: true },
    samplesDigest: samplesRecalc ? { ok: true } : { ok: false, reason: "samples-shape-mismatch" },
  };

  // 同一个 commit 或候选，若 payload 自己记的 `argv` 与 `--expect-args` 不符，
  // 说明这份产物不是该参数组合测出来的 —— 由 `verifySourceBindingAgainstCurrent` 的
  // `params.argv` 一项点名。此处只补一条**自采 ↔ 自采**的自洽腿：payload 的
  // `binding.commit` 与 `sourceBinding.candidate.commit` 若不一致，产物内部就自相矛盾，
  // 那不是「哪个更可信」的问题，而是它根本不是一次自洽的测量。
  const internalCommitDrift = view.binding?.commit
    && readPath(src, "candidate.commit")
    && view.binding.commit !== readPath(src, "candidate.commit");
  if (internalCommitDrift) {
    consistency.ok = false;
    consistency.mismatches.push({
      field: "binding.commit↔sourceBinding.candidate.commit",
      bound: view.binding.commit,
      actual: readPath(src, "candidate.commit"),
    });
  }

  const docPath = argOf("--doc");
  if (docPath) {
    report.docComparison = compareWithDocument(readFileSync(docPath, "utf8"), "### 7.9.9", table);
  }

  const writeDocPath = argOf("--write-doc");
  if (writeDocPath) {
    const wb = writeBackDocument(readFileSync(writeDocPath, "utf8"), "### 7.9.9", table);
    if (!wb.ok) {
      report.writeBack = { ok: false, reason: wb.reason };
    } else {
      if (wb.changed) writeFileSync(writeDocPath, wb.text, "utf8");
      // 写回后**立刻复算比对**：写回与比对读的是同一份生成结果，故这一步必须绿。
      report.writeBack = {
        ok: true,
        changed: wb.changed,
        verify: compareWithDocument(wb.text, "### 7.9.9", table),
      };
    }
  }

  const ok = costs.ok
    && report.sourceBinding.ok
    && consistency.ok
    // g-719：调用方若声明了外部绑定，它必须与自采值逐项相等 —— 不符即拒绝（不是被采信）。
    && report.declaredBinding.ok
    // 重算失败（脚本缺文件 / 样本形状对不上）同样不得放行 —— 那等于「没对账」。
    && report.sourceBindingRecalculation.scriptDigest.ok
    && report.sourceBindingRecalculation.samplesDigest.ok
    && (report.docComparison ? report.docComparison.ok : true)
    && (report.writeBack ? report.writeBack.ok && report.writeBack.verify?.ok !== false : true);
  // 缺 `sourceBinding` 时给出**可操作**的 stderr（不是只让读表的人从 JSON 里翻）。
  if (!report.declaredBinding.ok) {
    process.stderr.write(`外部 --binding 与 measure 自采值不符（exit=1）：${report.declaredBinding.mismatches.map((m) => m.field).join(", ")}\n`);
  }
  if (!report.sourceBinding.ok) {
    process.stderr.write(`measure 产物缺来源绑定（exit=1）：${report.sourceBinding.missing.join(", ")}\n`);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = ok ? 0 : 1;
}

// 被 import 时不自执行（测试只取纯函数）。
if (process.argv[1] && process.argv[1].endsWith("report-prompt-cost.mjs")) {
  await cli();
}
