/**
 * g-715 / 治理文档 §5：**提示成本测量简化**。
 *
 * ## 本文件守什么（对应判据编号见每条用例名）
 *
 * | 判据 | 断言位置 |
 * |---|---|
 * | 2 展示表由结构化结果生成并比对，不再手抄 | `renderReportTable` / `compareWithDocument` |
 * | 4 复用既有字节归属模型、固定管理成本与总字节分列 | `readMeasurement().method` + 守恒检查 |
 * | 5 成本守恒 / 未归属项 / 无静默删除 三项检查 | `runCostChecks` |
 * | 6 字节与 Token 不混用 | `REPORT_COLUMNS` 只含字节；Token 走独立字段 |
 * | 7 来源绑定缺一即拒绝 | `validateSourceBinding` + `REQUIRED_SOURCES` |
 * | 8 只读证据不跨正常/污染路径复用 | `createMeasurementSession` 的路径分桶 + `canReuseEvidence` |
 * | 9 G1 期望改为声明式期望表（不是第二份分类逻辑） | `loadG1ExpectationTable` / `resolveG1Expectation` |
 *
 * ## 为什么这些断言能真的变红
 *
 * 每条都遵循「先证明正例绿、再定向篡改被测输入、断言同一函数判红并点名证据」，
 * 且篡改对象是**函数的真实输入**（结构化结果、文档文本、来源绑定对象），不是另造一个平行对象。
 *
 * 本文件**不**重跑 measure：报告层是纯函数，输入直接取自本候选真实的 `measure --json` 产物
 * （经共享测量会话，与 g-707 同一份），故不引入新的进程启动。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import {
  REPORT_COLUMNS,
  REQUIRED_SOURCES,
  canReuseEvidence,
  compareWithDocument,
  readMeasurement,
  renderReportTable,
  runCostChecks,
  sha256OfDir,
  validateSourceBinding,
} from "../../scripts/report-prompt-cost.mjs";
import {
  CONDITION_KEYS,
  checkG1FromExpectationTable,
  conditionalPhrases,
  loadG1ExpectationTable,
  resolveG1Expectation,
} from "../../scripts/g707-prompt-guards.mjs";
import { createMeasurementSession } from "../../scripts/measure-session.mjs";
import { formatAttemptPrompt } from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const G1_TABLE = join(repoRoot, "scripts", "g1-expectations.json");
const BASELINE_DOC = join(repoRoot, "docs", "execution-prompt-cost-baseline.md");

/** 本候选的**真实**结构化测量结果（与 g-707 共用同一会话语义：同参同候选只起一次进程）。 */
const session = createMeasurementSession({
  script: join(repoRoot, "scripts", "measure-execution-prompt.mjs"),
  cwd: repoRoot,
});
let payloadCache: any = null;
function payload(): any {
  if (payloadCache) return payloadCache;
  const buildDigest = sha256OfDir(join(repoRoot, "dist", "prompts"), readdirSync);
  const r = session.run({ path: "normal", args: ["--profiles", "--no-variant"], binding: { commit: null, buildDigest } });
  assert.equal(r.status, 0, `measure 必须 exit=0（实测 ${r.status}）；stderr=${r.stderr}`);
  assert.ok(r.payload, "measure 必须产出 JSON");
  payloadCache = r.payload;
  return r.payload;
}

/* ==========================================================================
 * 判据 4 + 6：复用既有字节归属模型；字节与 Token 分列
 * ========================================================================== */

test("g-715 判据 4：报告层复用既有字节归属模型（不新写第二个计数器）", () => {
  const p = payload();
  const view = readMeasurement(p);
  // ① 方法名原样透传自 measure 的 `fixedVsVariable.method`，不是本层自造。
  assert.equal(view.method, "byte-exact-source-attribution", `必须复用既有归属模型（实测 method=${view.method}）`);
  assert.equal(view.method, p.samples[0].fixedVsVariable.method, "报告层不得改写方法名");
  // ② 框架固定字节/执行字节逐样本与 measure **按引用相等**（不是重算出来的近似值）。
  for (const s of view.samples) {
    const raw = p.samples.find((x: any) => /S\d+/.exec(x.id)![0] === s.key)!;
    assert.equal(s.frameworkFixedBytes, raw.fixedVsVariable.frameworkBytes, `${s.key}: 框架固定字节必须原样取自 measure`);
    assert.equal(s.executorBytes, raw.fixedVsVariable.executorBytes, `${s.key}: 执行内容字节必须原样取自 measure`);
  }
  // ③ 源码级证据：报告层**不得**自行做字节统计（无 Buffer.byteLength / 无按 span 累加）。
  const src = readFileSync(join(repoRoot, "scripts", "report-prompt-cost.mjs"), "utf8");
  assert.equal(/Buffer\.byteLength/.test(src), false, "报告层不得自行统计字节（那会是第二个计数器）");
});

test("g-715 判据 6：字节与 Token 不混用——展示表只出字节", () => {
  for (const col of REPORT_COLUMNS) {
    assert.equal(/token/i.test(col), false, `展示表列 ${col} 不得是 Token 口径（字节与 Token 必须分列）`);
  }
  const view = readMeasurement(payload());
  const table = renderReportTable(view);
  assert.equal(/token/i.test(table.markdown), false, "生成的展示表里不得混入 Token 列");
  // 表头显式标注字节口径。
  assert.match(table.markdown, /一层（三档相等）/, "表头必须保留既有档位口径");
});

/* ==========================================================================
 * 判据 5：三项成本检查（守恒 / 未归属 / 无静默删除）
 * ========================================================================== */

test("g-715 判据 5：三项成本检查在真实结果上全绿，且检查项逐样本齐全", () => {
  const view = readMeasurement(payload());
  const r = runCostChecks(view);
  assert.equal(r.ok, true, `三项检查必须全绿（实测失败项 ${JSON.stringify(r.checks.filter((c) => !c.ok))}）`);
  const names = new Set(r.checks.map((c) => c.check));
  assert.deepEqual([...names].sort(), ["conservation", "silent-deletion", "unattributed"], "三项检查缺一不可");
  // 覆盖性：每个样本 × 每项检查都必须被求值（防「只算了一个样本就说全绿」）。
  assert.equal(r.checks.length, view.samples.length * 3, `检查项数必须等于 样本数×3（实测 ${r.checks.length}）`);
});

test("g-715 判据 5 负向：守恒被破坏 / 有未归属项 / 输入被静默删除 ⇒ 各自判红并点名", () => {
  const base = readMeasurement(payload());
  const mutate = (fn: (v: any) => void) => {
    const v = readMeasurement(payload());
    v.samples = JSON.parse(JSON.stringify(v.samples));
    fn(v);
    return runCostChecks(v).checks.filter((c) => !c.ok);
  };
  // ① 守恒：把某样本的框架字节 +1 ⇒ 执行 + 框架 ≠ 总字节。
  const cons = mutate((v) => { v.samples[0].frameworkFixedBytes += 1; });
  assert.equal(cons.length, 1, `守恒破坏必须恰好点名一项（实测 ${JSON.stringify(cons)}）`);
  assert.equal(cons[0].check, "conservation");
  assert.equal(cons[0].sample, "S1");
  // ② 未归属：给 dropped 塞一条 ⇒ 有字节没进任何来源。
  const unattr = mutate((v) => { v.samples[1].attribution = { ...v.samples[1].attribution, dropped: [{ source: "cards.content", bytes: 340 }] }; });
  assert.equal(unattr.length, 1, `未归属项必须恰好点名一项（实测 ${JSON.stringify(unattr)}）`);
  assert.equal(unattr[0].check, "unattributed");
  assert.match(unattr[0].detail, /cards\.content/, "未归属项必须点名被丢的来源");
  // ③ 静默删除：认领数少于登记数 ⇒ 内容被无声吞掉。
  const silent = mutate((v) => {
    const a = v.samples[2].attribution;
    v.samples[2].attribution = { ...a, claimedCount: a.expectedCount - 1, everyInputAttributed: false };
  });
  assert.equal(silent.length, 1, `静默删除必须恰好点名一项（实测 ${JSON.stringify(silent)}）`);
  assert.equal(silent[0].check, "silent-deletion");
  // ④ 三者都不得靠「字段缺失」蒙混：丢掉整个 attribution ⇒ 未归属与静默删除都要红。
  const missing = mutate((v) => { v.samples[3].attribution = null; });
  assert.deepEqual(missing.map((c) => c.check).sort(), ["silent-deletion", "unattributed"], "attribution 缺失必须被判成红，而不是跳过");
  // 前置：未篡改的基线必须全绿（否则上面的「红」没有判别力）。
  assert.equal(runCostChecks(base).ok, true, "前置：未篡改结果必须全绿");
});

/* ==========================================================================
 * 判据 2：展示表由结构化结果生成 + 与交付文档比对
 * ========================================================================== */

test("g-715 判据 2：展示表由结构化结果一次生成，与文档 §7.9.9 逐格一致", () => {
  const view = readMeasurement(payload());
  const table = renderReportTable(view);
  assert.equal(table.rows.length, 7, `七样本必须各生成一行（实测 ${table.rows.length}）`);
  // 生成表的每行都必须能在结构化结果里找到出处（不是手抄）。
  for (const row of table.rows) {
    const s = view.bySample.get(row.key)!;
    assert.equal(row.tier1Bytes, s.tier1Bytes, `${row.key} 的一层字节必须来自结构化结果`);
    assert.equal(row.tier2Standard, s.tier2Standard, `${row.key} 的 standard 二层字节必须来自结构化结果`);
  }
  const doc = readFileSync(BASELINE_DOC, "utf8");
  // 复用文档侧既有解析器口径：解析「| S<n> | 一层 | min总 / min二层 | std总 / std二层 | g总 / g二层 | 三层 |」。
  const cmp = compareWithDocument(doc, "### 7.9.9", table, parseTierRowForReport);
  assert.deepEqual(cmp.missingInDoc, [], `文档不得缺行（实测 ${JSON.stringify(cmp.missingInDoc)}）`);
  assert.deepEqual(cmp.mismatched, [], `生成结果与文档必须逐格一致（实测 ${JSON.stringify(cmp.mismatched)}）`);
  assert.equal(cmp.ok, true, "比对必须成立");
});

test("g-715 判据 2 负向：文档数字漂移 / 少一行 ⇒ 比对判红并点名行列", () => {
  const view = readMeasurement(payload());
  const table = renderReportTable(view);
  const doc = readFileSync(BASELINE_DOC, "utf8");
  // ① 改一个数字（S1 的 standard 二层）⇒ 必须点名 S1 的对应列。
  const realRow = table.rows.find((r: any) => r.key === "S1")!;
  const drifted = doc.replace(`| 2856 | ${realRow.totalMinimalBytes} / ${realRow.tier2Minimal} | ${realRow.totalStandardBytes} / ${realRow.tier2Standard} |`,
    `| 2856 | ${realRow.totalMinimalBytes} / ${realRow.tier2Minimal} | ${realRow.totalStandardBytes} / ${realRow.tier2Standard + 1} |`);
  assert.notEqual(drifted, doc, "前置：数字篡改必须命中文档");
  const d1 = compareWithDocument(drifted, "### 7.9.9", table, parseTierRowForReport);
  assert.equal(d1.ok, false, "数字漂移必须判红");
  assert.ok(d1.mismatched.some((m: any) => m.key === "S1"), `必须点名 S1（实测 ${JSON.stringify(d1.mismatched)}）`);
  // ② 删掉一整行（S7）⇒ 必须报 missingInDoc 并点名 S7（少一行必须能被发现）。
  //    ⚠️ 文档里有**三处** `| S7 |`（§7.6.2 锚点 / §7.9.8 降幅 / §7.9.9 三档），
  //    必须在 §7.9.9 **小节内**删，否则删掉的是别处的行、本用例就变成恒真。
  const secStart = doc.indexOf("### 7.9.9");
  const secEnd = doc.indexOf("### ", secStart + "### 7.9.9".length);
  const sectionText7099 = doc.slice(secStart, secEnd);
  const s7RowRe = /^\| S7 \|.*\n/m;
  assert.match(sectionText7099, s7RowRe, "前置：§7.9.9 必须真的有 S7 行");
  const removed = doc.slice(0, secStart) + sectionText7099.replace(s7RowRe, "") + doc.slice(secEnd);
  assert.notEqual(removed, doc, "前置：删行必须命中 §7.9.9 的 S7 行");
  assert.equal(removed.match(/^\| S7 \|/gm)!.length, doc.match(/^\| S7 \|/gm)!.length - 1, "前置：全文只少了 §7.9.9 那一处 S7");
  const d2 = compareWithDocument(removed, "### 7.9.9", table, parseTierRowForReport);
  assert.equal(d2.ok, false, "少一行必须判红");
  assert.deepEqual(d2.missingInDoc, ["S7"], `必须点名缺失的 S7（实测 ${JSON.stringify(d2.missingInDoc)}）`);
  // ③ 小节不存在 ⇒ 红（不得静默通过）。
  const d3 = compareWithDocument(doc, "### 不存在的小节", table, parseTierRowForReport);
  assert.equal(d3.ok, false);
  assert.equal(d3.reason, "section-missing");
});

/**
 * 文档侧解析器（测试本地，刻意**不复用**被测报告的生成逻辑）：只按文档真实版式读格子。
 * 读不到即 `null`（不得返回默认值蒙混）。
 */
function parseTierRowForReport(section: string, _heading: string, key: string) {
  const re = new RegExp(`^\\| ${key} \\| (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) / (\\d+) \\| (\\d+) \\|`, "m");
  const m = re.exec(section);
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

/* ==========================================================================
 * 判据 7：来源绑定缺一即拒绝
 * ========================================================================== */

test("g-715 判据 7：来源绑定覆盖九个必填来源，缺任一即拒绝", () => {
  assert.deepEqual(
    REQUIRED_SOURCES,
    [
      "candidate.commit", "candidate.dirty", "candidate.dirtyFiles",
      "build.artifactsDigest", "build.promptsDigest",
      "measure.scriptDigest", "measure.samplesDigest",
      "params.argv", "deps.node", "host.env",
    ],
    "必填来源清单就是判据 7 的字面要求（候选/未提交差异/构建产物/提示资产/脚本/样本/参数/依赖/宿主）",
  );
  const complete = {
    candidate: { commit: "0".repeat(40), dirty: false, dirtyFiles: [] },
    build: { artifactsDigest: "a".repeat(64), promptsDigest: "b".repeat(64) },
    measure: { scriptDigest: "c".repeat(64), samplesDigest: "d".repeat(64) },
    params: { argv: ["--profiles", "--no-variant"] },
    deps: { node: process.version },
    host: { env: "wsl2/linux" },
  };
  const ok = validateSourceBinding(complete);
  assert.equal(ok.ok, true, `完整绑定必须通过（实测缺 ${JSON.stringify(ok.missing)}）`);
  assert.deepEqual(ok.missing, []);
  // 逐项删除：每一项都必须是**必备**的（删了任一条都必须拒绝，并点名它）。
  for (const field of REQUIRED_SOURCES) {
    const broken = JSON.parse(JSON.stringify(complete));
    const parts = field.split(".");
    let node = broken;
    for (const k of parts.slice(0, -1)) node = node[k];
    delete node[parts[parts.length - 1]];
    const r = validateSourceBinding(broken);
    assert.equal(r.ok, false, `缺 ${field} 时必须拒绝（不得放行）`);
    assert.ok(r.missing.includes(field), `必须点名缺失的 ${field}（实测 ${JSON.stringify(r.missing)}）`);
  }
  // null 与缺键同等对待：「我没测到」不等于「没问题」。
  const nulled = JSON.parse(JSON.stringify(complete));
  nulled.host.env = null;
  assert.deepEqual(validateSourceBinding(nulled).missing, ["host.env"], "null 必须被当作缺失");
  // `dirtyFiles` 与 `dirty` 必须自洽：说脏了却说不出脏在哪 ⇒ 拒绝（不是「空清单就是干净」的猜测）。
  const inconsistent = JSON.parse(JSON.stringify(complete));
  inconsistent.candidate.dirty = true;
  assert.deepEqual(validateSourceBinding(inconsistent).missing, ["candidate.dirtyFiles"],
    "dirty=true 但清单为空 ⇒ 必须拒绝（本目标实测踩到：脏候选上写空清单会被误判为完整）");
  const consistent = JSON.parse(JSON.stringify(complete));
  consistent.candidate.dirty = true;
  consistent.candidate.dirtyFiles = ["scripts/report-prompt-cost.mjs"];
  assert.equal(validateSourceBinding(consistent).ok, true, "脏候选 + 非空清单必须通过");
});

/* ==========================================================================
 * 判据 8：只读证据复用不跨正常/污染路径；旧绿不覆盖新候选
 * ========================================================================== */

test("g-715 判据 8：测量会话按证据路径分桶，正常/污染互不复用", () => {
  // 注入假 spawn：这条用例要验证的是**分桶语义**，不是 measure 本身（那已由 g-707 真实覆盖）。
  // 用假 spawn 就**不再起任何真实进程**——不能为了测「少起进程」反而多起进程。
  const calls: string[][] = [];
  const fakeSpawn = (_cmd: string, argv: string[]) => {
    calls.push(argv);
    // 让会话里的 `existsSync(out)` 不成立即可：payload 为 null，但 status/reused 语义照样可测。
    return { status: 0, stderr: "" };
  };
  const s = createMeasurementSession({ script: join(repoRoot, "scripts", "measure-execution-prompt.mjs"), cwd: repoRoot, spawn: fakeSpawn as any });
  const normal = s.run({ path: "normal", args: ["--profiles", "--no-variant"], binding: { commit: null, buildDigest: "x" } });
  assert.equal(normal.reused, false, "首次必须真实起进程");
  const again = s.run({ path: "normal", args: ["--profiles", "--no-variant"], binding: { commit: null, buildDigest: "x" } });
  assert.equal(again.reused, true, "同路径同参同候选必须复用（不再起进程）");
  assert.equal(calls.length, 1, `只应起过 1 次进程（实测 ${calls.length}）`);
  // 未知路径必须被拒绝（不得让未签名的路径混进缓存）。
  assert.throws(() => s.run({ path: "whatever", args: [], binding: {} }), /未知证据路径/, "未签名路径必须被拒绝");
  // 污染路径**不会**命中正常桶的 `subsumes`：即便正常桶存在、即便声明了覆盖组合，污染也必须单独起进程。
  const polluted = s.run({
    path: "polluted",
    args: ["--plant-normal-path"],
    binding: { commit: null, buildDigest: "x" },
    subsumes: [["--profiles", "--no-variant"]],
  });
  assert.equal(polluted.reused, false, "污染路径不得复用正常路径产物（判据 8）");
  assert.equal(calls.length, 2, `正常 + 污染各一次（实测 ${calls.length}）`);
  assert.deepEqual(s.bucketPaths().sort(), ["normal", "polluted"], "两条路径必须各成独立的桶");
  // 正向：同一路径下，声明的超集（`--profiles`）确实被窄参数复用 —— 这是「少起一次进程」的机制本身。
  const narrow = s.run({
    path: "normal",
    args: [],
    binding: { commit: null, buildDigest: "x" },
    subsumes: [["--profiles", "--no-variant"]],
  });
  assert.equal(narrow.reused, true, "被声明覆盖的窄参数必须复用超集产物，而不是再起一次进程");
  assert.equal(calls.length, 2, `复用后进程数不得增加（实测 ${calls.length}）`);
  // 反向：**未**声明覆盖时，窄参数必须单独起进程（不得猜测两个参数组合等价）。
  const narrowUndeclared = s.run({ path: "normal", args: ["--no-variant"], binding: { commit: null, buildDigest: "x" } });
  assert.equal(narrowUndeclared.reused, false, "未声明覆盖的参数组合必须单独起进程");
  assert.equal(calls.length, 3, `未声明的组合必须真实起进程（实测 ${calls.length}）`);
});

test("g-715 判据 8：canReuseEvidence 拒绝跨路径/跨候选/跨构建/跨参数的旧证据", () => {
  const cur = { path: "normal", commit: "a".repeat(40), buildDigest: "b", paramsDigest: "c" };
  const good = { ...cur };
  assert.equal(canReuseEvidence(good, cur).ok, true, "同一路径同候选同构建同参数 ⇒ 可复用");
  // 每一条都要能单独触发拒绝（并给出可读原因）。
  const cases: Array<[string, any]> = [
    ["跨路径", { ...cur, path: "polluted" }],
    ["旧候选", { ...cur, commit: "0".repeat(40) }],
    ["旧构建", { ...cur, buildDigest: "z" }],
    ["旧参数", { ...cur, paramsDigest: "z" }],
  ];
  for (const [label, ev] of cases) {
    const r = canReuseEvidence(ev, cur);
    assert.equal(r.ok, false, `${label} 的证据必须被拒绝`);
    assert.ok(r.reason, `${label} 必须给出拒绝原因`);
  }
  assert.equal(canReuseEvidence(null, cur).ok, false, "无证据必须拒绝");
});

/* ==========================================================================
 * 判据 9：G1 期望改为声明式期望表（不是第二份分类逻辑）
 * ========================================================================== */

test("g-715 判据 9：期望表是声明式数据，measure 只读表、不实现第二份分类逻辑", () => {
  const table = loadG1ExpectationTable(readFileSync(G1_TABLE, "utf8"));
  assert.equal(table.samples.length, 7, `七样本必须各有期望行（实测 ${table.samples.length}）`);
  // 每行都自带人类可读的 why（声明必须能被读懂，而不只是能被执行）。
  for (const e of table.samples) {
    assert.ok(e.why.trim().length > 10, `${e.sample.id} 的 why 太短，读不懂为什么这样期望`);
    for (const key of e.expect) assert.ok(CONDITION_KEYS.includes(key), `${e.sample.id} 的 ${key} 必须是闭集内的条件键`);
  }
  // 源码级：measure **不得**再含第二份分类正则（这是 g-709 踩到的假红根因）。
  const measureSrc = readFileSync(join(repoRoot, "scripts", "measure-execution-prompt.mjs"), "utf8");
  assert.equal(/并发\|竞态/.test(measureSrc), false, "measure 不得再含并发词表分类（第二份实现）");
  assert.equal(/契约\|兼容/.test(measureSrc), false, "measure 不得再含契约词表分类（第二份实现）");
  assert.equal(measureSrc.includes('goalType === "improvement"'), false, "measure 不得再按 goalType 兜底");
});

test("g-715 判据 9：期望表真的驱动判定——篡改期望 ⇒ G1 红；篡改派发事实 ⇒ 表过期红", () => {
  const phrases = conditionalPhrases(readFileSync(join(repoRoot, "prompts", "execution-conditional.zh.md"), "utf8"));
  const table = loadG1ExpectationTable(readFileSync(G1_TABLE, "utf8"));
  // 用**真实渲染产物**做判定面（不是手工拼串）：共享工作区派发（`isWorktree:false` + 无隔离说明块，
  // 与 measure 的 S1 同形）⇒ 第三层只应含 `shared`，不应含 isolated / rework。
  const prompt = formatAttemptPrompt({
    goal: "g-715",
    attempt: "att-001",
    goalRel: ".dsh-graph/versions/v1.4.0/goals/g-715/goal.md",
    attemptBrief: "把文档里的一处错别字改掉。",
    taskType: "chore",
    baselineCommit: "0".repeat(40),
    acceptanceItems: ["错别字已修正"],
    cardsSection: "## 已收集上下文卡片成果\n\n（无）",
    targetContext: "",
    worktreeBlock: readFileSync(join(repoRoot, "prompts", "no-isolation.zh.md"), "utf8"),
    isWorktree: false,
    executionProfile: "standard",
  });
  const facts = { id: "S1", worktree: false, taskType: null, rounds: 0 };
  // ① 正向：真实产物 + 真实事实 + 真实期望表 ⇒ 绿。
  const okRun = checkG1FromExpectationTable(prompt, { phrases, table, facts });
  assert.equal(okRun.ok, true, `正向必须绿（实测 leaked=${JSON.stringify(okRun.leaked)} missing=${JSON.stringify(okRun.missing)}）`);
  assert.deepEqual(okRun.expectation.active, ["shared"], "查表得到的期望集合必须是 shared");
  // ② 与 measure 侧一致：同一份表在该样本上的结论必须与 measure 记录的 activeConditions 相同。
  const row = payload().guardsV14F.rows.find((r: any) => /S1/.test(r.sample))!;
  assert.deepEqual(resolveG1Expectation(table, row.dispatchFacts).active, row.activeConditions,
    "查表结果必须与 measure 记录的 activeConditions 一致（同一份表驱动两处）");
  // ③ 负向 A：期望表里多要一个真实产物没有的条件 ⇒ 判定必须红并点名它。
  const tampered = structuredClone(table);
  (tampered.samples.find((e: any) => e.sample.id === "S1") as any).expect = ["shared", "rework"];
  const bad = checkG1FromExpectationTable(prompt, { phrases, table: tampered, facts });
  assert.equal(bad.ok, false, "期望表被篡改后必须判红（证明期望表真的驱动判定）");
  assert.ok(bad.missing.includes("rework"), `必须点名 missing rework（实测 ${JSON.stringify(bad.missing)}）`);
  // ④ 负向 B：派发事实与表不符 ⇒ 表过期红（而不是悄悄用旧期望）。
  const stale = checkG1FromExpectationTable(prompt, { phrases, table, facts: { ...facts, worktree: true } });
  assert.equal(stale.ok, false, "派发事实与表不符必须判红");
  assert.equal(stale.reason, "expectation-table-stale");
  assert.deepEqual(stale.expectation.factsMismatch, [{ field: "worktree", expected: false, actual: true }], "必须点名不符的字段");
  // ⑤ 负向 C：表里没有该样本 ⇒ 红（不得退化成「什么都期望」）。
  const absent = checkG1FromExpectationTable(prompt, { phrases, table, facts: { ...facts, id: "S99" } });
  assert.equal(absent.ok, false);
  assert.equal(absent.reason, "expectation-table-missing-sample");
});

test("g-715 判据 9 结构自检：期望表坏了必须抛错，不得静默退化成空期望集", () => {
  const good = JSON.parse(readFileSync(G1_TABLE, "utf8"));
  assert.doesNotThrow(() => loadG1ExpectationTable(JSON.stringify(good)), "前置：真实期望表必须合法");
  const cases: Array<[string, any, RegExp]> = [
    ["非 JSON", "{oops", /不是合法 JSON/],
    ["空表", JSON.stringify({ samples: [] }), /非空 samples/],
    ["缺 id", JSON.stringify({ samples: [{ sample: {}, expect: [], why: "x" }] }), /缺少 sample\.id/],
    ["重复 id", JSON.stringify({ samples: [good.samples[0], good.samples[0]] }), /重复/],
    ["闭集外条件键", JSON.stringify({ samples: [{ sample: good.samples[0].sample, expect: ["nope"], why: "x" }] }), /闭集外/],
    ["缺 why", JSON.stringify({ samples: [{ sample: good.samples[0].sample, expect: [], why: "" }] }), /缺少 why/],
    ["缺派发事实", JSON.stringify({ samples: [{ sample: { id: "S1", worktree: true }, expect: [], why: "x" }] }), /缺少派发事实字段/],
  ];
  for (const [label, text, re] of cases) {
    assert.throws(() => loadG1ExpectationTable(text), re, `${label}：必须抛错（不得静默通过）`);
  }
});

/* ==========================================================================
 * 判据 1 + 7 + 2：**真实接线**（CLI 端到端），不是只有纯函数被测试
 * ========================================================================== */

test("g-715 真接线：report CLI 读一次测量产物即产出表/三项检查/文档比对/来源校验，缺来源 exit=1", () => {
  const p = payload();
  const tmpRoot = mkdtempSync(join(tmpdir(), "g715-report-"));
  const measurePath = join(tmpRoot, "measure.json");
  // 直接用本候选真实产物（已由共享会话生成，这里只是落盘给 CLI 读，不再起测量进程）。
  writeFileSync(measurePath, JSON.stringify(p), "utf8");
  const bindingPath = join(tmpRoot, "binding.json");
  // ⚠️ `dirtyFiles` 必须与 `dirty` **自洽**（这正是 `validateSourceBinding` 守的规则）：
  // 本用例在未提交候选上跑，measure 的 `binding.dirty` 为 true ⇒ 清单必须非空，
  // 否则「说脏了却说不出脏在哪」应当被拒绝。这里按真实情况给一条占位条目。
  const isDirty = Boolean(p.binding?.dirty);
  const binding = {
    candidate: {
      commit: p.binding?.commit ?? "0".repeat(40),
      dirty: isDirty,
      dirtyFiles: isDirty ? ["scripts/report-prompt-cost.mjs"] : [],
    },
    build: { artifactsDigest: "a".repeat(64), promptsDigest: p.binding?.promptsDigest ?? "b".repeat(64) },
    measure: { scriptDigest: "c".repeat(64), samplesDigest: "d".repeat(64) },
    params: { argv: ["--profiles", "--no-variant"] },
    deps: { node: process.version },
    host: { env: "wsl2/linux" },
  };
  writeFileSync(bindingPath, JSON.stringify(binding), "utf8");
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [join(repoRoot, "scripts", "report-prompt-cost.mjs"), ...args], {
      cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 120_000,
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  // ① 完整来源 + 文档比对 ⇒ exit=0，且四项产物齐全。
  const ok = run(["--measure", measurePath, "--doc", BASELINE_DOC, "--binding", bindingPath]);
  assert.equal(ok.status, 0, `完整证据必须 exit=0（实测 ${ok.status}）；stderr=${ok.err.slice(-500)}`);
  const rep = JSON.parse(ok.out);
  assert.equal(rep.method, "byte-exact-source-attribution", "必须复用既有字节归属模型");
  assert.equal(rep.costChecks.ok, true, "三项成本检查必须全绿");
  assert.equal(rep.docComparison.ok, true, "展示表必须与文档一致");
  assert.equal(rep.sourceBinding.ok, true, "来源绑定必须完整");
  assert.equal(rep.table.rows.length, 7, "展示表必须七行");
  // ② 缺一个来源（host.env）⇒ exit=1 且点名它（判据 7 的真实接线）。
  const brokenPath = join(tmpRoot, "binding-broken.json");
  const broken = JSON.parse(JSON.stringify(binding));
  delete broken.host;
  writeFileSync(brokenPath, JSON.stringify(broken), "utf8");
  const bad = run(["--measure", measurePath, "--doc", BASELINE_DOC, "--binding", brokenPath]);
  assert.equal(bad.status, 1, `缺来源必须 exit=1（实测 ${bad.status}）`);
  const badRep = JSON.parse(bad.out);
  assert.equal(badRep.sourceBinding.ok, false);
  assert.deepEqual(badRep.sourceBinding.missing, ["host.env"], `必须点名 host.env（实测 ${JSON.stringify(badRep.sourceBinding.missing)}）`);
  // ③ 无 --measure ⇒ 用法错误 exit=2（不静默成功）。
  const noArg = run([]);
  assert.equal(noArg.status, 2, `缺必需参数必须 exit=2（实测 ${noArg.status}）`);
});
