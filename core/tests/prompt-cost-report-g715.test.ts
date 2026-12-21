/**
 * g-715 / 治理文档 §5：**提示成本测量简化**。
 *
 * ## 本文件守什么（对应判据编号见每条用例名）
 *
 * | 判据 | 断言位置 |
 * |---|---|
 * | 1 一次生成 + 真实 commit | 共享会话只起一次进程；`commit` 必须是真实 HEAD |
 * | 2 展示表由结构化结果生成，**并能写回文档** | `renderReportTable` / `compareWithDocument` / `writeBackDocument` |
 * | 4 复用既有字节归属模型、固定管理成本与总字节分列 | `readMeasurement().method` + `REPORT_COLUMNS` 双向相等 |
 * | 5 成本守恒 / 未归属项 / 无静默删除 三项检查**各有判别力** | `runCostChecks` |
 * | 6 字节与 Token 不混用 | `REPORT_COLUMNS` 只含字节 |
 * | 7 来源绑定十项缺一即拒绝，且**与当前环境相符** | `validateSourceBinding` + `verifySourceBindingAgainstCurrent` + CLI |
 * | 8 只读证据不跨正常/污染路径复用 | `createMeasurementSession` 的路径分桶 + `canReuseEvidence` |
 * | 9 G1 期望改为声明式期望表 | `loadG1ExpectationTable` / `resolveG1Expectation` |
 * | 10 无参 measure 的 brief 承载覆盖必须被恢复 | 真实 `--with-variant` 运行（**不再靠参数复用假装覆盖**） |
 *
 * ## 本次返工（att-002）修掉的四类「看着在测、其实没测」
 *
 * 1. **`--profiles --no-variant` 不是无参的超集**：它少 `briefCarried` / `briefVerbatim`，
 *    而当时的判定写的是 `a.briefVerbatim === undefined || a.briefVerbatim`（键缺失恒真）。
 *    现在 **无参本身就带着 brief 承载**（`--no-variant` 只是让它变成 `null` 并在 `variantMode` 里声明），
 *    另加 `--with-variant` 真实运行路径 —— **没有任何一份产物缺 brief 承载的覆盖**。
 * 2. **来源绑定是空壳**：measure 已真实产出十项；CLI 缺 `--binding` 即 `exit=2`，
 *    绑定错候选 / digest 不符即 `exit=1`（三条端到端负向）。
 * 3. **「3 次 → 2 次」是靠复用参数凑出来的**：本文件不再复用别的参数组合，
 *    而是先用**同一份落盘产物**（`measureShare`）覆盖全部读取需求 —— 进程数只由会话真实记录决定。
 * 4. **守恒与静默删除没有独立判别力**：见 `runCostChecks` 的 b/c/d 腿与 `frameworkVerbatim`。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";

import {
  REPORT_COLUMNS,
  REQUIRED_SOURCES,
  canReuseEvidence,
  compareWithDocument,
  dirDigest,
  parseTierRow,
  readMeasurement,
  renderReportTable,
  renderSectionBody,
  renderTotalsTable,
  recomputeSamplesDigest,
  recomputeScriptDigest,
  runCostChecks,
  sectionText,
  sha256OfDir,
  validateSourceBinding,
  verifySourceBindingAgainstCurrent,
  writeBackDocument,
} from "../../scripts/report-prompt-cost.mjs";
import {
  CONDITION_KEYS,
  checkG1FromExpectationTable,
  conditionalPhrases,
  loadG1ExpectationTable,
  resolveG1Expectation,
} from "../../scripts/g707-prompt-guards.mjs";
import { createMeasurementSession, normalizeArgsForBucket } from "../../scripts/measure-session.mjs";
import { formatAttemptPrompt } from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const G1_TABLE = join(repoRoot, "scripts", "g1-expectations.json");
const BASELINE_DOC = join(repoRoot, "docs", "execution-prompt-cost-baseline.md");
const MEASURE_SCRIPT = join(repoRoot, "scripts", "measure-execution-prompt.mjs");
/** 本文件专属的临时目录（不写仓库；`--timing` 探针与落盘盘查共用）。 */
const g715Tmp = mkdtempSync(join(tmpdir(), "g715-prompt-cost-"));

/** 当前 HEAD（真实值；`null` 说明 git 不可用 —— 那时本文件的绑定断言必须判红而不是放过）。 */
function headNow(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

const HEAD = headNow();

/**
 * 本候选的**真实**结构化测量结果（与 g-707 共用同一会话语义：同参同候选只起一次进程）。
 *
 * ⚠️ 本文件**只用自己的参数组合**（`--profiles --no-variant`），不复用 g-707 的桶：
 * 两个测试文件由测试运行器各自拉起，是**独立进程**，内存桶本来就无法跨文件共享 ——
 * att-001 把「跨文件复用」当成省进程的手段，才是「无参路径再没被跑过」的根源。
 * 现在同一份产物由本文件内部共享：`measure()['once']` 只起一次，后续读取全部命中缓存。
 */
const session = createMeasurementSession({ script: MEASURE_SCRIPT, cwd: repoRoot });
const ANSWER = ["--profiles", "--no-variant"];
/**
 * 本文件共享桶的 dump 目录（g-715 att-003 判据 12）。
 *
 * `--dump-dir` 是**输出开关**，不改变测量参数 ⇒ 把它挂在**首次**测量上就同时得到
 * 「一份结构化结果」与「渲染原文」，后续取 dump 不再起进程。
 */
const SHARED_DUMP_DIR = mkdtempSync(join(tmpdir(), "g715-shared-dump-"));
let payloadCache: any = null;
function payload(): any {
  if (payloadCache) return payloadCache;
  const r = session.run({
    path: "normal",
    args: [...ANSWER, "--dump-dir", SHARED_DUMP_DIR],
    binding: { commit: HEAD, buildDigest: sha256OfDir(join(repoRoot, "dist", "prompts"), readdirSync) },
  });
  assert.equal(r.status, 0, `measure 必须 exit=0（实测 ${r.status}）；stderr=${r.stderr}`);
  assert.ok(r.payload, "measure 必须产出 JSON");
  payloadCache = r.payload;
  return r.payload;
}

/* ==========================================================================
 * 判据 1：每次测量带完整来源绑定；**同参数跨进程不共享**如实登记并计量成本
 *
 * ⚠️ 本判据已被负责人裁决改写（g-715 att-003 返工）。旧文案是「同一候选同参数只生成一次」，
 * 那要求**跨进程持久缓存** —— 为一个省 10-15 秒的指标引入有状态缓存，反而增加维护成本与出错面，
 * 而本目标正是为减少治理成本。现在：**不新增跨进程缓存**，改为如实登记 + 计量。
 * ========================================================================== */

test("g-715 判据 1：同一候选同参数在**同一进程内**只起一次测量，且产物带真实 commit", () => {
  payload();
  // 再读几次：必须全部命中同一桶，不得再起进程。
  for (let i = 0; i < 3; i += 1) {
    payload();
    assert.equal(
      session.run({ path: "normal", args: ANSWER, binding: { commit: HEAD, buildDigest: sha256OfDir(join(repoRoot, "dist", "prompts"), readdirSync) } }).reused,
      true,
      "同路径同参同候选的第二次取用必须复用，不得再起进程",
    );
  }
  const launches = session.launches();
  assert.equal(launches.length, 1, `本文件只应起过 1 次测量进程（实测 ${launches.length}）`);
  assert.equal(launches[0].path, "normal", "起的那次必须是正常路径");
  // 唯一那次真实测量带上了输出开关（`--dump-dir`），**测量参数**仍是本文件声明的答案。
  assert.deepEqual(
    normalizeArgsForBucket(launches[0].args), ANSWER,
    `起的**测量参数**必须就是本文件声明的答案（实测 ${JSON.stringify(launches[0].args)}）`,
  );
  // 真实 commit：`null` / 与 HEAD 不符都意味着「这份产物不属于当前候选」。
  assert.ok(HEAD, "前置：git HEAD 必须可读");
  assert.equal(payload().binding?.commit, HEAD, "measure 产物必须绑定**当前** HEAD（不得 commit:null）");
  assert.equal(payload().sourceBinding?.candidate?.commit, HEAD, "十项来源绑定里的候选 commit 同样必须是真实 HEAD");
  assert.deepEqual(payload().variantMode, { profileMatrix: true, variants: "no-variant" }, "变体模式必须显式声明（不是靠字段缺失表达）");
});

test("g-715 判据 1：同参数**跨进程不共享**这一事实被如实登记，且单次测量成本可计量（无跨进程缓存）", () => {
  const p = payload();
  // ① 机器可读的**如实登记**：measure 自己写明没有跨进程缓存。
  assert.ok(p.measureProcess, "measure 必须产出 measureProcess（判据 1 的如实登记，不能只写在文档里）");
  assert.equal(p.measureProcess.crossProcessCache, false, "必须如实登记「没有跨进程缓存」");
  assert.match(p.measureProcess.note, /跨进程/, "登记文案必须点明「跨进程」这件事");
  // ② 成本必须**计量**：本次实测墙钟是正数毫秒（不是占位 0）。
  // att-004（阻断 2，主管选项 A）：成本仍被**计量**，但计量**不混进可复现的结构化结果**。
  //   修前 `elapsedMs` 写在本 JSON 里 ⇒ 连跑两次 `--json` 的 diff 只剩这一项，而文档承诺逐字节相等。
  //   现在：`--json` 主体**没有** `elapsedMs`；耗时改走 `--timing`（stderr 一行机器可读 JSON）。
  assert.equal("elapsedMs" in p.measureProcess, false,
    "measureProcess 不得再含 elapsedMs（耗时是诊断信息，必须移出参与深比较的 --json 主体）");
  const timed = spawnSync(process.execPath, [
    MEASURE_SCRIPT, "--no-variant", "--json", "--out", join(g715Tmp, "timing-probe.json"), "--timing",
  ], { cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 600_000 });
  assert.equal(timed.status, 0, `--timing 探针必须 exit=0（实测 ${timed.status}）；stderr=${(timed.stderr ?? "").slice(-300)}`);
  const mTiming = /"elapsedMs":(\d+)/.exec(timed.stderr ?? "");
  assert.ok(mTiming, "`--timing` 必须在 stderr 打出一行含 elapsedMs 的机器可读 JSON（成本仍被计量）");
  assert.ok(Number(mTiming![1]) > 0, `实测耗时必须为正（实测 ${mTiming![1]}）`);
  assert.equal((timed.stdout ?? "").includes("elapsedMs"), false, "`--json` 的 stdout 主体不得出现 elapsedMs（否则逐字节可复现性又被打破）");
  assert.equal(readFileSync(join(g715Tmp, "timing-probe.json"), "utf8").includes("elapsedMs"), false, "`--out` 落盘的 JSON 同样不得含 elapsedMs");
  // ③ 会话确实**每次新实例都重新起进程**（这就是「不跨进程共享」的运行态证据）：
  //    两个独立会话各起一次，各自 `reused === false`。
  const calls: string[][] = [];
  const fakeSpawn = (_cmd: string, argv: string[]) => {
    calls.push(argv);
    return { status: 0, stderr: "" };
  };
  const b = { commit: null, buildDigest: "x" };
  const a1 = createMeasurementSession({ script: MEASURE_SCRIPT, cwd: repoRoot, spawn: fakeSpawn as any });
  const a2 = createMeasurementSession({ script: MEASURE_SCRIPT, cwd: repoRoot, spawn: fakeSpawn as any });
  assert.equal(a1.run({ path: "normal", args: ["--no-variant"], binding: b }).reused, false, "会话 1 首次必须真实起进程");
  assert.equal(a2.run({ path: "normal", args: ["--no-variant"], binding: b }).reused, false,
    "另一会话（等价于另一进程）的同参数请求必须**再次**起进程 —— 没有跨进程缓存，这里不得复用");
  assert.equal(calls.length, 2, `两个独立会话各起一次（实测 ${calls.length}）`);
});

test("g-715 att-004 阻断 2：连跑两次 `--json` 逐字节相等（耗时已移出结构化结果的运行态证据）", () => {
  // 这是 docs §4「两次运行逐字段相等」的**自动化断言**（修前只能靠人手跑 diff）。
  // 同一 commit、同一参数连跑两次：因耗时不再进 `--json`，两次 stdout 必须逐字节相同。
  const runOnce = () => spawnSync(process.execPath, [MEASURE_SCRIPT, "--no-variant", "--json"], {
    cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 600_000,
  });
  const a = runOnce();
  const b = runOnce();
  assert.equal(a.status, 0, `第一次必须 exit=0（实测 ${a.status}）`);
  assert.equal(b.status, 0, `第二次必须 exit=0（实测 ${b.status}）`);
  assert.ok((a.stdout ?? "").length > 0, "stdout 不得为空（空输出不得伪装成逐字节相等）");
  assert.equal(a.stdout === b.stdout, true,
    "连跑两次 --json 的 stdout 必须逐字节相等（diff 无输出）—— 不得再因 elapsedMs 之类诊断字段漂移");
});

test("g-715 注记④：OUTPUT_ONLY_FLAGS 只有**一处定义**（measure 与 measure-session 不得各写一份）", () => {
  const measureSrc = readFileSync(MEASURE_SCRIPT, "utf8");
  const sessionSrc = readFileSync(join(repoRoot, "scripts", "measure-session.mjs"), "utf8");
  assert.match(measureSrc, /import\(\s*"\.\/measure-session\.mjs"\s*\)/, "measure 必须从 measure-session.mjs import 输出开关");
  assert.equal(/new Set\(\[\s*"--json"/.test(measureSrc), false,
    "measure 不得再自行定义 OUTPUT_ONLY_FLAGS（两份定义会漂移）");
  assert.match(sessionSrc, /export const OUTPUT_ONLY_FLAGS = new Set\(\[/, "measure-session.mjs 是唯一定义处");
  // 口径本身：`--timing` 属输出开关（不改变被测口径），且归一化时**不吃**后面的值。
  assert.deepEqual(normalizeArgsForBucket(["--profiles", "--timing", "--no-variant"]), ["--profiles", "--no-variant"]);
  assert.deepEqual(normalizeArgsForBucket(["--json", "--timing"]), []);
});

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
  assert.match(table.markdown, /一层（三档相等）/, "表头必须保留既有档位口径");
});

test("g-715 判据 4：展示表的列集合与 `REPORT_COLUMNS` **双向相等**（阻断 5）", () => {
  const table = renderReportTable(readMeasurement(payload()));
  const want = [...REPORT_COLUMNS].sort();
  for (const row of table.rows) {
    const got = Object.keys(row).filter((k) => k !== "key").sort();
    assert.deepEqual(got, want, `${row.key}: 行的列集合必须与 REPORT_COLUMNS 完全相等（多一列没人写、少一列没人比都是缺陷）`);
  }
  // 固定管理成本与总字节**分列**（判据 4 的「固定管理成本与总字节分列」）。
  for (const t of table.totals) {
    assert.equal(typeof t.executorBytes, "number", `${t.key}: 执行内容字节必须单独可读`);
    assert.equal(typeof t.frameworkFixed, "number", `${t.key}: 固定管理字节必须单独可读`);
    assert.equal(typeof t.totalStandardBytes, "number", `${t.key}: 总字节必须单独可读`);
    // 三者必须同时在表里，而不是「总字节由另两个相减得到才看得见」。
    assert.equal(t.executorBytes + t.frameworkFixed, t.totalStandardBytes, `${t.key}: 三列必须自洽`);
  }
});

/* ==========================================================================
 * 判据 5：三项成本检查（守恒 / 未归属 / 无静默删除）—— 每条都要有独立判别力
 * ========================================================================== */

test("g-715 判据 5：三项成本检查在真实结果上全绿，且检查项逐样本齐全", () => {
  const view = readMeasurement(payload());
  const r = runCostChecks(view);
  assert.equal(r.ok, true, `三项检查必须全绿（实测失败项 ${JSON.stringify(r.checks.filter((c) => !c.ok))}）`);
  const names = new Set(r.checks.map((c) => c.check));
  assert.deepEqual([...names].sort(), ["conservation", "silent-deletion", "unattributed"], "三项检查缺一不可");
  assert.equal(r.checks.length, view.samples.length * 3, `检查项数必须等于 样本数×3（实测 ${r.checks.length}）`);
  // 覆盖范围必须**如实登记**：既写明覆盖什么，也写明**不覆盖**什么。
  assert.deepEqual(r.silentDeletionScope.registeredInputs, true);
  assert.ok(r.silentDeletionScope.frameworkAssets.length >= 2, "静默删除必须覆盖框架正文资产（不只登记输入）");
  assert.ok(r.silentDeletionScope.notCovered.length >= 1, "必须如实写出**不覆盖**的范围（不得暗示全覆盖）");
});

test("g-715 判据 5 负向：守恒/未归属/静默删除各自判红并点名（阻断 6）", () => {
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
  // ①′ **独立判别力**：不动生产方等式（executor + framework），只改 coverage ⇒ 也必须红。
  //     这是 att-001 缺失的一腿：旧检查只复述 `framework = total - executor`，覆盖断裂它看不见。
  const cov = mutate((v) => { v.samples[1].coverage = { ...v.samples[1].coverage, coveredBytes: v.samples[1].coverage.totalBytes - 7 }; });
  assert.equal(cov.length, 1, `coverage 缺口必须被判红（实测 ${JSON.stringify(cov)}）`);
  assert.equal(cov[0].check, "conservation");
  assert.match(cov[0].detail, /coverage=/, "详情必须点名 coverage 这条腿");
  // ①″ bySource 多出一个**未登记来源** ⇒ 字节进了没定义的桶，必须红（且执行总额可以不变）。
  const extraSrc = mutate((v) => { v.samples[2].bySource = { ...v.samples[2].bySource, undeclared_source: 1 }; });
  assert.equal(extraSrc.length, 1, `未登记来源必须被判红（实测 ${JSON.stringify(extraSrc)}）`);
  assert.match(extraSrc[0].detail, /undeclared_source/, "必须点名未登记的来源");
  // ② 未归属：给 dropped 塞一条 ⇒ 有字节没进任何来源。
  const unattr = mutate((v) => { v.samples[1].attribution = { ...v.samples[1].attribution, dropped: [{ source: "cards.content", bytes: 340 }] }; });
  assert.equal(unattr.length, 1, `未归属项必须恰好点名一项（实测 ${JSON.stringify(unattr)}）`);
  assert.equal(unattr[0].check, "unattributed");
  assert.match(unattr[0].detail, /cards\.content/, "未归属项必须点名被丢的来源");
  // ③ 静默删除（登记输入腿）：认领数少于登记数 ⇒ 内容被无声吞掉。
  const silent = mutate((v) => {
    const a = v.samples[2].attribution;
    v.samples[2].attribution = { ...a, claimedCount: a.expectedCount - 1, everyInputAttributed: false };
  });
  assert.equal(silent.length, 1, `登记输入被吞必须恰好点名一项（实测 ${JSON.stringify(silent)}）`);
  assert.equal(silent[0].check, "silent-deletion");
  // ③′ 静默删除（**框架正文腿**）：登记输入全绿，但某段框架正文缺失 ⇒ 仍必须红。
  //     这正是 att-001 的盲区：删掉一段框架提示正文时，measure 按新文本重算，
  //     `expected === claimed` 依然成立，旧检查完全不看这一层。
  const fwGone = mutate((v) => {
    v.samples[3].frameworkVerbatim = {
      ...v.samples[3].frameworkVerbatim,
      ok: false,
      missing: ["execution-profile-discipline:standard"],
    };
  });
  assert.equal(fwGone.length, 1, `框架正文被删必须被判红（实测 ${JSON.stringify(fwGone)}）`);
  assert.equal(fwGone[0].check, "silent-deletion");
  assert.match(fwGone[0].detail, /frameworkVerbatim/, "详情必须点名 frameworkVerbatim 这条腿");
  assert.equal(fwGone[0].evidence.inputsOk, true, "前置：这一构型下登记输入的腿仍然全绿（证明两条腿互相独立）");
  // ④ 三者都不得靠「字段缺失」蒙混：丢掉整个 attribution ⇒ 未归属与静默删除都要红。
  const missing = mutate((v) => { v.samples[4].attribution = null; });
  assert.deepEqual(missing.map((c) => c.check).sort(), ["silent-deletion", "unattributed"], "attribution 缺失必须被判成红，而不是跳过");
  // ⑤ frameworkVerbatim 缺失 ⇒ 静默删除红（「没测到」不等于「没问题」）。
  const fwAbsent = mutate((v) => { v.samples[4].frameworkVerbatim = null; });
  assert.equal(fwAbsent.some((c) => c.check === "silent-deletion"), true, "frameworkVerbatim 缺失必须判红，不得放过");
  // 前置：未篡改的基线必须全绿（否则上面的「红」没有判别力）。
  assert.equal(runCostChecks(base).ok, true, "前置：未篡改结果必须全绿");
});

test("g-715 判据 5 构造性：从**真实产物**删掉一段框架正文 ⇒ frameworkVerbatim 判红并点名", () => {
  // 这是「独立判别力」的直接证据：不篡改读视图，而是拿 measure 对**真实渲染产物**的核查结果，
  // 把其中一段资产正文删掉后再跑同一套判定逻辑（`frameworkVerbatimCheck` 的输入就是产物文本）。
  const p = payload();
  const s = p.samples.find((x: any) => /S\d+/.exec(x.id)?.[0] === "S1")!;
  assert.equal(s.frameworkVerbatim?.ok, true, "前置：真实产物的框架正文核查必须全绿");
  assert.ok((s.frameworkVerbatim.assets ?? []).some((a: any) => a.checked > 0), "前置：必须真的核查过片段（checked>0）");
  // 真实产物**不在** payload 里（`samples` 里没有 prompt 字段），故用 measure 的 dump 机制现取一份。
  // ⚠️ g-715 att-003 判据 12：**不**为 dump 另起一次测量。共享桶在首次测量时就带了 `--dump-dir`，
  // 这里只是再请求一次**同参数**的产物：必须命中同一个桶（`reused === true`），并从该目录取文本。
  payload(); // 确保共享桶已建立（带 dump 目录的那一次真实测量）
  const dumpDir = SHARED_DUMP_DIR;
  const r = session.run({
    path: "normal",
    args: ["--profiles", "--no-variant", "--dump-dir", dumpDir],
    binding: { commit: HEAD, buildDigest: sha256OfDir(join(repoRoot, "dist", "prompts"), readdirSync) },
  });
  assert.equal(r.status, 0, `带 dump 的测量必须 exit=0（实测 ${r.status}）`);
  // ⚠️ g-715 att-003 判据 12：`--dump-dir` 是**输出开关**，不是测量参数 ⇒ 必须命中同一个桶。
  // 修前这里断言 `reused === false`，那是在**要求**「--dump-dir 必须是新桶」，即测试在保护错误行为。
  assert.equal(r.reused, true, "`--dump-dir` 只是输出开关，必须复用同一测量参数的桶（不得因此再起一次完整测量）");
  // dump 文本从**首次测量真实落盘**的目录里取（绝不为此再起进程）。
  const dumped = readdirSync(dumpDir).find((f) => /^S1_/.test(f)) ?? null;
  assert.ok(dumped, `dump 目录里必须有 S1 的渲染产物（实测 ${JSON.stringify(readdirSync(dumpDir))}）`);
  const text = readFileSync(join(dumpDir, dumped!), "utf8");
  // 删掉标准纪律那一整段（真实框架正文），产物的长度与「已登记输入」都不受影响。
  const anchor = "【看板协同与状态流转】";
  assert.ok(text.includes(anchor), "前置：真实产物必须含标准纪律段");
  const doctored = text.replace(/【看板协同与状态流转】[\s\S]*?(?=\n\n【|$)/, "");
  assert.notEqual(doctored, text, "前置：删段必须真的改动产物");
  // 同一段正文在 doctored 里**不再逐字存在** ⇒ 用 measure 同口径的「片段是否在场」判定即可复算。
  // （这里刻意不复刻 measure 的整个函数：测的是「删掉正文这件事能不能被发现」这一可观察性质。）
  const asset = readFileSync(join(repoRoot, "prompts", "execution-profile-discipline.zh.md"), "utf8");
  const standardBody = /<!--\s*dsh-graph:phrase:standard\s*-->\n([\s\S]*?)(?=<!--\s*dsh-graph:phrase:)/.exec(asset)![1].trim();
  assert.equal(text.includes(standardBody.replace(/\{goal\}/g, "g-001").replace(/\{attempt\}/g, "att-001")), true, "前置：真实产物逐字承载标准纪律");
  assert.equal(doctored.includes(standardBody.replace(/\{goal\}/g, "g-001").replace(/\{attempt\}/g, "att-001")), false, "删段后不得再逐字承载");
});

/* ==========================================================================
 * 判据 10：brief/directive 承载覆盖（阻断 1）
 * ========================================================================== */

test("g-715 判据 10：`--no-variant` 产物**仍有** brief 承载字段（不是「键消失」）", () => {
  const p = payload();
  assert.equal(p.variantMode.variants, "no-variant", "本文件的产物就是 no-variant 口径");
  // ① 每个样本都必须**有** briefCarried 这个键（值可以是 null，但键必须在）。
  for (const s of p.samples) {
    assert.equal("briefCarried" in s, true, `${s.id}: no-variant 下 briefCarried 键必须仍存在（值为 null 表示未求值）`);
    assert.equal(s.briefCarried, null, `${s.id}: no-variant 下 briefCarried 应为 null（未求值），而不是 undefined`);
  }
  // ② 断言键必须**永远存在**，且值只能是 null/true —— 旧形态是键缺失，而总账把缺失当通过。
  for (const a of p.assertions) {
    assert.equal("briefVerbatim" in a, true, `${a.sample}: assertions[*].briefVerbatim 键必须**永远存在**（缺键会让旧总账恒真）`);
    assert.equal(a.briefVerbatim, null, `${a.sample}: no-variant 下应为 null（显式未求值）`);
    assert.equal("frameworkVerbatim" in a, true, `${a.sample}: frameworkVerbatim 键必须存在`);
    assert.equal(a.frameworkVerbatim, true, `${a.sample}: 框架正文核查在不跑变体时同样必须全绿`);
  }
  // ③ 总账不得再写「布尔字段 === undefined 即通过」这种判定。
  //    ⚠️ 只匹配**代码形态**（`a.xxx === undefined ||`），不匹配注释里对旧写法的引用：
  //    那条注释本身是在解释「为什么不能这么写」，扫到它会把说明文字判成缺陷。
  const src = readFileSync(MEASURE_SCRIPT, "utf8");
  const truthyByAbsence = /a\.\w+ === undefined \|\|/.exec(src);
  assert.equal(truthyByAbsence, null, `measure 总账不得再用「键缺失即通过」的判定（实测命中 ${truthyByAbsence?.[0]}）`);
});

test("g-715 判据 10：`--with-variant` 真实运行 brief/directive 承载，且首末行/条目数逐项对账", () => {
  // 这是**真实运行证据**：本用例必须自己跑一次 `--with-variant`（不同参数 ⇒ 不同桶）。
  // 它是「无参路径的 brief 承载不再靠复用别的参数假装覆盖」的直接证据。
  const v = session.run({
    path: "normal",
    args: ["--with-variant"],
    binding: { commit: HEAD, buildDigest: sha256OfDir(join(repoRoot, "dist", "prompts"), readdirSync) },
  });
  assert.equal(v.reused, false, "`--with-variant` 必须是**新**的桶（不得命中 no-variant 的产物）");
  assert.equal(v.status, 0, `--with-variant 必须 exit=0（实测 ${v.status}）；stderr=${v.stderr}`);
  assert.equal(v.payload.variantMode.variants, "with-variant");
  const launched = session.launches().map((l: any) => l.args.join(" "));
  assert.ok(launched.includes("--with-variant"), `会话必须记录到 --with-variant 的真实启动（实测 ${JSON.stringify(launched)}）`);
  for (const a of v.payload.assertions) {
    assert.equal(a.briefVerbatim, true, `${a.sample}: brief 承载必须实测为真（实测 ${a.briefVerbatim}）`);
    assert.equal(a.frameworkVerbatim, true, `${a.sample}: 框架正文核查必须为真`);
  }
  // 逐字段：brief 必须真的被加长并逐行对账；directive 只在非空样本上求值（其余登记为不适用）。
  let applied = 0;
  for (const s of v.payload.samples) {
    assert.equal(s.briefCarried.verbatim, true, `${s.id}: briefCarried 整体必须为真`);
    const brief = s.briefCarried.fields.find((f: any) => f.field === "attempt_brief");
    assert.equal(brief.applicable, true, `${s.id}: brief 字段必须被求值`);
    assert.ok(brief.observedDeltaBytes > 2000, `${s.id}: brief 加长必须真实反映在总字节上（实测 ${brief.observedDeltaBytes}）`);
    assert.deepEqual(brief.lineDrift, [], `${s.id}: brief 逐行出现次数必须与原文一致`);
    assert.equal(brief.baseLinesPresent, true, `${s.id}: 原 brief 的每一行必须以引用形态在场`);
    assert.equal(brief.markerLinePresent, true, `${s.id}: 加长部分必须逐字在场（证明没有截断）`);
    const directive = s.briefCarried.fields.find((f: any) => f.field === "directive");
    if (directive.applicable) {
      applied += 1;
      assert.equal(directive.verbatim, true, `${s.id}: 非空 directive 必须逐字承载`);
    } else {
      assert.equal(directive.applicable, false, `${s.id}: 空 directive 必须显式登记为「不适用」`);
      assert.equal(directive.verbatim, true, `${s.id}: 空 directive 必须保持「未提供」形态且不泄漏内容`);
    }
  }
  assert.ok(applied >= 1, "至少有一个样本必须真的有 directive 并被求值（否则 directive 这条腿空转）");
});

test("g-715 判据 10：变体开关必须显式二选一，缺省即 exit=2（不得有隐式默认）", () => {
  const r = spawnSync(process.execPath, [MEASURE_SCRIPT, "--json", "--out", join(mkdtempSync(join(tmpdir(), "g715-nv-")), "x.json")], {
    cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 120_000,
  });
  assert.equal(r.status, 2, `不传变体开关必须 exit=2（实测 ${r.status}）`);
  assert.match(r.stderr, /--with-variant/, "必须提示两个可选项");
});

/* ==========================================================================
 * 判据 7：来源绑定（十项 + 与当前环境一致）
 * ========================================================================== */

test("g-715 判据 7：来源绑定覆盖十项必填来源，缺任一即拒绝", () => {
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
  const nulled = JSON.parse(JSON.stringify(complete));
  nulled.host.env = null;
  assert.deepEqual(validateSourceBinding(nulled).missing, ["host.env"], "null 必须被当作缺失");
  const inconsistent = JSON.parse(JSON.stringify(complete));
  inconsistent.candidate.dirty = true;
  assert.deepEqual(validateSourceBinding(inconsistent).missing, ["candidate.dirtyFiles"],
    "dirty=true 但清单为空 ⇒ 必须拒绝（本目标实测踩到：脏候选上写空清单会被误判为完整）");
});

test("g-715 判据 7：measure 实际产出的十项是**真实值**（不是占位 digest）", () => {
  const sb = payload().sourceBinding;
  assert.ok(sb, "measure 必须产出 sourceBinding（十项来源的唯一生产者）");
  assert.equal(validateSourceBinding(sb).ok, true, `measure 的十项必须齐全（实测缺 ${JSON.stringify(validateSourceBinding(sb).missing)}）`);
  assert.deepEqual(sb.integrity, { available: true, missing: [] }, "integrity 必须自报可用");
  // 占位 digest 的特征：同一字符重复 64 次。真实 digest 必须有足够的字符多样性。
  for (const [path, v] of [
    ["build.artifactsDigest", sb.build.artifactsDigest],
    ["build.promptsDigest", sb.build.promptsDigest],
    ["measure.scriptDigest", sb.measure.scriptDigest],
    ["measure.samplesDigest", sb.measure.samplesDigest],
  ]) {
    assert.equal(typeof v, "string", `${path} 必须是字符串`);
    assert.match(v, /^[0-9a-f]{64}$/, `${path} 必须是 sha256 十六进制`);
    assert.notEqual(v, v[0].repeat(64), `${path} 不得是占位 digest（同一字符重复）`);
    assert.ok(new Set(v).size >= 8, `${path} 的字符多样性过低，像占位值（实测 ${new Set(v).size} 种）`);
  }
  // 各摘要必须**互不相同**（同一份数据算出同一个值，说明取错了来源）。
  const digests = [sb.build.artifactsDigest, sb.build.promptsDigest, sb.measure.scriptDigest, sb.measure.samplesDigest];
  assert.equal(new Set(digests).size, digests.length, "四项摘要必须各不相同（取错来源会让它们相同）");
  // promptsDigest 必须等于**独立复算**的 dist/prompts 摘要（证明它来自真实文件，不是随手填的）。
  assert.equal(sb.build.promptsDigest, sha256OfDir(join(repoRoot, "dist", "prompts"), readdirSync), "promptsDigest 必须可独立复算");
  // artifactsDigest 必须等于独立复算的 dist/ 摘要。
  assert.equal(sb.build.artifactsDigest, dirDigest(join(repoRoot, "dist"), { readdirSync, readFileSync, join }), "artifactsDigest 必须可独立复算");
  // 参数必须是规格化后的真实 argv（含本次声明，不含输出开关）。
  assert.deepEqual(sb.params.argv, ANSWER, `params.argv 必须就是本次规格化参数（实测 ${JSON.stringify(sb.params.argv)}）`);
  assert.equal(sb.deps.node, process.version, "deps.node 必须是当前 Node");
  assert.match(sb.host.env, /linux|darwin|win32/, "host.env 必须含真实平台");
});

test("g-715 判据 7：绑定与**当前**候选/构建不符必须被判定为不一致", () => {
  const sb = payload().sourceBinding;
  const ctx = { repoRoot, nodeMajor: process.version.replace(/^v/, "").split(".")[0], hostPlatform: process.platform };
  // 前置：真实绑定必须与当前环境一致。
  const good = verifySourceBindingAgainstCurrent(sb, ctx);
  assert.equal(good.ok, true, `真实绑定必须与当前环境一致（实测不符项 ${JSON.stringify(good.mismatches)}）`);
  // ① 绑定错候选（另一份 commit）⇒ 不一致且点名。
  const wrongCommit = JSON.parse(JSON.stringify(sb));
  wrongCommit.candidate.commit = "0".repeat(40);
  const r1 = verifySourceBindingAgainstCurrent(wrongCommit, ctx);
  assert.equal(r1.ok, false);
  assert.ok(r1.mismatches.some((m: any) => m.field === "candidate.commit"), `必须点名 candidate.commit（实测 ${JSON.stringify(r1.mismatches)}）`);
  // ② 构建摘要不符（换了构建仍用旧 digest）⇒ 不一致。
  const wrongBuild = JSON.parse(JSON.stringify(sb));
  wrongBuild.build.artifactsDigest = "f".repeat(64);
  const r2 = verifySourceBindingAgainstCurrent(wrongBuild, ctx);
  assert.equal(r2.ok, false);
  assert.ok(r2.mismatches.some((m: any) => m.field === "build.artifactsDigest"), "必须点名 build.artifactsDigest");
  // ③ 提示资产摘要不符 ⇒ 不一致（资产改了却沿用旧测量）。
  const wrongPrompts = JSON.parse(JSON.stringify(sb));
  wrongPrompts.build.promptsDigest = "e".repeat(64);
  const r3 = verifySourceBindingAgainstCurrent(wrongPrompts, ctx);
  assert.equal(r3.ok, false);
  assert.ok(r3.mismatches.some((m: any) => m.field === "build.promptsDigest"), "必须点名 build.promptsDigest");
  // ④ 参数不符（用别的参数组合的结果冒充）⇒ 不一致。
  const r4 = verifySourceBindingAgainstCurrent(sb, { ...ctx, expectedArgs: ["--with-variant"] });
  assert.equal(r4.ok, false);
  assert.ok(r4.mismatches.some((m: any) => m.field === "params.argv"), "必须点名 params.argv");
});

test("g-715 判据 7：scriptDigest / samplesDigest 由**同一算法独立重算**后传入，改错即拒（阻断 2）", async () => {
  const sb = payload().sourceBinding;
  const ctx = { repoRoot, nodeMajor: process.version.replace(/^v/, "").split(".")[0], hostPlatform: process.platform };
  // ① 重算必须**真的算出值**（修前这两项从未传入，`ctx.*Digest` 恒 undefined ⇒ 从来没人对账）。
  const script = recomputeScriptDigest(repoRoot);
  assert.ok(script.digest, `脚本摘要必须可重算（缺文件：${JSON.stringify(script.missing)}）`);
  assert.equal(script.digest, sb.measure.scriptDigest, "按 measure 同算法重算的脚本摘要必须等于 measure 产出的那份");
  const samples = await recomputeSamplesDigest(repoRoot);
  assert.ok(samples, "样本摘要必须可重算（SAMPLES 来自 measure 模块本身，不抄第二份）");
  assert.equal(samples, sb.measure.samplesDigest, "按 measure 同算法重算的样本摘要必须等于 measure 产出的那份");
  // ② 传入正确重算值 ⇒ 一致（前置）。
  const okCtx = { ...ctx, scriptDigest: script.digest, samplesDigest: samples };
  assert.equal(verifySourceBindingAgainstCurrent(sb, okCtx).ok, true, "真实绑定 + 真实重算必须一致");
  // ③ 负向：scriptDigest 改错 ⇒ 必须点名（修前 exit=0）。
  const wrongScript = JSON.parse(JSON.stringify(sb));
  wrongScript.measure.scriptDigest = "a".repeat(64);
  const r1 = verifySourceBindingAgainstCurrent(wrongScript, okCtx);
  assert.equal(r1.ok, false, "scriptDigest 不符必须被拒");
  assert.ok(r1.mismatches.some((m: any) => m.field === "measure.scriptDigest"), `必须点名 measure.scriptDigest（实测 ${JSON.stringify(r1.mismatches)}）`);
  // ④ 负向：samplesDigest 改错 ⇒ 必须点名（修前 exit=0）。
  const wrongSamples = JSON.parse(JSON.stringify(sb));
  wrongSamples.measure.samplesDigest = "b".repeat(64);
  const r2 = verifySourceBindingAgainstCurrent(wrongSamples, okCtx);
  assert.equal(r2.ok, false, "samplesDigest 不符必须被拒");
  assert.ok(r2.mismatches.some((m: any) => m.field === "measure.samplesDigest"), `必须点名 measure.samplesDigest（实测 ${JSON.stringify(r2.mismatches)}）`);
});

/* ==========================================================================
 * 判据 8：只读证据复用不跨正常/污染路径；旧绿不覆盖新候选
 * ========================================================================== */

/* ==========================================================================
 * 判据 12：输出开关不构成新的测量参数（`--dump-dir` 归一化）
 *
 * ⚠️ 修前的测试**在保护错误行为**：它断言 `--dump-dir` 必须是另一个桶（`reused === false`），
 * 即「多要一份渲染原文 ⇒ 再起一次完整测量」。复核认定为错误 —— `--dump-dir` 只是输出开关。
 * ========================================================================== */

test("g-715 判据 12：`--dump-dir` / `--json` / `--out` 是输出开关，不进桶键，同参数只起一次", () => {
  // ① 归一化本身：输出开关连值剔除，测量参数逐项保留（含顺序）。
  assert.deepEqual(normalizeArgsForBucket(["--profiles", "--no-variant"]), ["--profiles", "--no-variant"], "无输出开关时原样保留");
  assert.deepEqual(
    normalizeArgsForBucket(["--profiles", "--no-variant", "--dump-dir", "/tmp/x"]), ["--profiles", "--no-variant"],
    "`--dump-dir <dir>` 必须被整对剔除",
  );
  assert.deepEqual(normalizeArgsForBucket(["--json", "--out", "/tmp/o.json", "--with-variant"]), ["--with-variant"], "`--json` 与 `--out <file>` 同样剔除");
  // ② 负向：`--with-variant` 是**测量参数**，绝不能一起被剔除。
  assert.notDeepEqual(normalizeArgsForBucket(["--profiles", "--with-variant"]), ["--profiles"], "变体开关是测量参数，不得被当成输出开关丢掉");
  // ③ 真实会话：带 dump 的请求必须命中不带 dump 的那个桶（同一测量参数 ⇒ 只起一次进程）。
  const calls: string[][] = [];
  const fakeSpawn = (_cmd: string, argv: string[]) => {
    calls.push(argv);
    return { status: 0, stderr: "" };
  };
  const s = createMeasurementSession({ script: MEASURE_SCRIPT, cwd: repoRoot, spawn: fakeSpawn as any });
  const b = { commit: null, buildDigest: "x" };
  const first = s.run({ path: "normal", args: ["--profiles", "--no-variant"], binding: b });
  assert.equal(first.reused, false, "首次必须真实起进程");
  const withDump = s.run({ path: "normal", args: ["--profiles", "--no-variant", "--dump-dir", "/tmp/whatever"], binding: b });
  assert.equal(withDump.reused, true, "`--dump-dir` 只是输出开关 ⇒ 必须命中同一桶（判据 12）");
  assert.equal(calls.length, 1, `同测量参数只应起 1 次进程（实测 ${calls.length}）`);
  // ④ 反向：测量参数真的变了（变体开关）⇒ 必须另起一次（不得把归一化做成「什么都归一化」）。
  const variant = s.run({ path: "normal", args: ["--profiles", "--with-variant"], binding: b });
  assert.equal(variant.reused, false, "变体开关是测量参数 ⇒ 必须单独起进程");
  assert.equal(calls.length, 2, `真实参数差异必须真实起进程（实测 ${calls.length}）`);
  // ⑤ 未签名路径在取 dump 时同样被拒绝（不变式不因新增入口而松动）。
  assert.throws(() => s.dumpText("whatever", ["--profiles", "--no-variant"], "S1"), /未知证据路径/, "未签名路径必须被拒绝");
});

test("g-715 判据 8：测量会话按证据路径分桶，正常/污染互不复用", () => {
  const calls: string[][] = [];
  const fakeSpawn = (_cmd: string, argv: string[]) => {
    calls.push(argv);
    return { status: 0, stderr: "" };
  };
  const s = createMeasurementSession({ script: MEASURE_SCRIPT, cwd: repoRoot, spawn: fakeSpawn as any });
  const normal = s.run({ path: "normal", args: ["--profiles", "--no-variant"], binding: { commit: null, buildDigest: "x" } });
  assert.equal(normal.reused, false, "首次必须真实起进程");
  const again = s.run({ path: "normal", args: ["--profiles", "--no-variant"], binding: { commit: null, buildDigest: "x" } });
  assert.equal(again.reused, true, "同路径同参同候选必须复用（不再起进程）");
  assert.equal(calls.length, 1, `只应起过 1 次进程（实测 ${calls.length}）`);
  assert.throws(() => s.run({ path: "whatever", args: [], binding: {} }), /未知证据路径/, "未签名路径必须被拒绝");
  const polluted = s.run({
    path: "polluted",
    args: ["--plant-normal-path"],
    binding: { commit: null, buildDigest: "x" },
    subsumes: [["--profiles", "--no-variant"]],
  });
  assert.equal(polluted.reused, false, "污染路径不得复用正常路径产物（判据 8）");
  assert.equal(calls.length, 2, `正常 + 污染各一次（实测 ${calls.length}）`);
  assert.deepEqual(s.bucketPaths().sort(), ["normal", "polluted"], "两条路径必须各成独立的桶");
  // 反向：**未**声明覆盖时，窄参数必须单独起进程（不得猜测两个参数组合等价）。
  const narrowUndeclared = s.run({ path: "normal", args: ["--with-variant"], binding: { commit: null, buildDigest: "x" } });
  assert.equal(narrowUndeclared.reused, false, "未声明的参数组合必须单独起进程");
  assert.equal(calls.length, 3, `未声明的组合必须真实起进程（实测 ${calls.length}）`);
});

test("g-715 判据 8：canReuseEvidence 拒绝跨路径/跨候选/跨构建/跨参数的旧证据", () => {
  const cur = { path: "normal", commit: "a".repeat(40), buildDigest: "b", paramsDigest: "c" };
  assert.equal(canReuseEvidence({ ...cur }, cur).ok, true, "同一路径同候选同构建同参数 ⇒ 可复用");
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
 * 判据 9：G1 期望改为声明式期望表
 * ========================================================================== */

test("g-715 判据 9：期望表是声明式数据，measure 只读表、不实现第二份分类逻辑", () => {
  const table = loadG1ExpectationTable(readFileSync(G1_TABLE, "utf8"));
  assert.equal(table.samples.length, 7, `七样本必须各有期望行（实测 ${table.samples.length}）`);
  for (const e of table.samples) {
    assert.ok(e.why.trim().length > 10, `${e.sample.id} 的 why 太短，读不懂为什么这样期望`);
    for (const key of e.expect) assert.ok(CONDITION_KEYS.includes(key), `${e.sample.id} 的 ${key} 必须是闭集内的条件键`);
  }
  const measureSrc = readFileSync(MEASURE_SCRIPT, "utf8");
  assert.equal(/并发\|竞态/.test(measureSrc), false, "measure 不得再含并发词表分类（第二份实现）");
  assert.equal(/契约\|兼容/.test(measureSrc), false, "measure 不得再含契约词表分类（第二份实现）");
  assert.equal(measureSrc.includes('goalType === "improvement"'), false, "measure 不得再按 goalType 兜底");
});

test("g-715 判据 9：期望表真的驱动判定——篡改期望 ⇒ G1 红；篡改派发事实 ⇒ 表过期红", () => {
  const phrases = conditionalPhrases(readFileSync(join(repoRoot, "prompts", "execution-conditional.zh.md"), "utf8"));
  const table = loadG1ExpectationTable(readFileSync(G1_TABLE, "utf8"));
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
  const okRun = checkG1FromExpectationTable(prompt, { phrases, table, facts });
  assert.equal(okRun.ok, true, `正向必须绿（实测 leaked=${JSON.stringify(okRun.leaked)} missing=${JSON.stringify(okRun.missing)}）`);
  assert.deepEqual(okRun.expectation.active, ["shared"], "查表得到的期望集合必须是 shared");
  const row = payload().guardsV14F.rows.find((r: any) => /S1/.test(r.sample))!;
  assert.deepEqual(resolveG1Expectation(table, row.dispatchFacts).active, row.activeConditions,
    "查表结果必须与 measure 记录的 activeConditions 一致（同一份表驱动两处）");
  const tampered = structuredClone(table);
  (tampered.samples.find((e: any) => e.sample.id === "S1") as any).expect = ["shared", "rework"];
  const bad = checkG1FromExpectationTable(prompt, { phrases, table: tampered, facts });
  assert.equal(bad.ok, false, "期望表被篡改后必须判红（证明期望表真的驱动判定）");
  assert.ok(bad.missing.includes("rework"), `必须点名 missing rework（实测 ${JSON.stringify(bad.missing)}）`);
  const stale = checkG1FromExpectationTable(prompt, { phrases, table, facts: { ...facts, worktree: true } });
  assert.equal(stale.ok, false, "派发事实与表不符必须判红");
  assert.equal(stale.reason, "expectation-table-stale");
  assert.deepEqual(stale.expectation.factsMismatch, [{ field: "worktree", expected: false, actual: true }], "必须点名不符的字段");
  const absent = checkG1FromExpectationTable(prompt, { phrases, table, facts: { ...facts, id: "S99" } });
  assert.equal(absent.ok, false);
  assert.equal(absent.reason, "expectation-table-missing-sample");
});

/* ==========================================================================
 * 判据 2：展示表生成 + 与文档比对 + **写回机制**
 * ========================================================================== */

test("g-715 判据 2：展示表由结构化结果生成，与文档 §7.9.9 逐格一致", () => {
  const view = readMeasurement(payload());
  const table = renderReportTable(view);
  assert.equal(table.rows.length, 7, `七样本必须各生成一行（实测 ${table.rows.length}）`);
  for (const row of table.rows) {
    const s = view.bySample.get(row.key)!;
    assert.equal(row.tier1Bytes, s.tier1Bytes, `${row.key} 的一层字节必须来自结构化结果`);
    assert.equal(row.tier2Standard, s.tier2Standard, `${row.key} 的 standard 二层字节必须来自结构化结果`);
  }
  const doc = readFileSync(BASELINE_DOC, "utf8");
  const cmp = compareWithDocument(doc, "### 7.9.9", table);
  assert.deepEqual(cmp.missingInDoc, [], `文档不得缺行（实测 ${JSON.stringify(cmp.missingInDoc)}）`);
  assert.deepEqual(cmp.mismatched, [], `生成结果与文档必须逐格一致（实测 ${JSON.stringify(cmp.mismatched.slice(0, 5))}）`);
  assert.equal(cmp.ok, true, "比对必须成立");
  // 文档版式里不存在的列必须**点名**（如实登记），而不是静默跳过。
  assert.ok(Array.isArray(cmp.columnsNotInDoc), "必须报告「文档里没有的生成列」");
});

test("g-715 判据 2 负向：数字漂移 / 少一行 / **总数列**漂移 ⇒ 各自判红并点名", () => {
  const view = readMeasurement(payload());
  const table = renderReportTable(view);
  const doc = readFileSync(BASELINE_DOC, "utf8");
  const s1 = table.rows.find((r: any) => r.key === "S1")!;
  const rowRe = new RegExp(`^\\| S1 \\|[^\\n]*$`, "m");
  const s1Line = rowRe.exec(sectionText(doc, "### 7.9.9")!)![0];
  // ① 改一个数字（S1 的 standard 二层）⇒ 点名 S1。
  const bumped = s1Line.replace(`${s1.totalStandardBytes} / ${s1.tier2Standard}`, `${s1.totalStandardBytes} / ${s1.tier2Standard + 1}`);
  assert.notEqual(bumped, s1Line, "前置：数字篡改必须命中单元格");
  const drifted = doc.replace(s1Line, bumped);
  const d1 = compareWithDocument(drifted, "### 7.9.9", table);
  assert.equal(d1.ok, false, "数字漂移必须判红");
  assert.ok(d1.mismatched.some((m: any) => m.key === "S1" && m.column === "tier2Standard"), `必须点名 S1 的 tier2Standard（实测 ${JSON.stringify(d1.mismatched)}）`);
  // ①′ **总数列**漂移：改 minimal 的「总」而不动二层 ⇒ 必须点名 totalMinimalBytes。
  //     att-001 的列清单漏掉了三个总数列，这一类漂移完全看不见（阻断 5）。
  const totBumped = s1Line.replace(`${s1.totalMinimalBytes} /`, `${s1.totalMinimalBytes + 9} /`);
  assert.notEqual(totBumped, s1Line, "前置：总数篡改必须命中单元格");
  const dTot = compareWithDocument(doc.replace(s1Line, totBumped), "### 7.9.9", table);
  assert.equal(dTot.ok, false, "总数列漂移必须判红");
  assert.ok(
    dTot.mismatched.some((m: any) => m.key === "S1" && m.column === "totalMinimalBytes"),
    `必须点名 totalMinimalBytes（实测 ${JSON.stringify(dTot.mismatched)}）`,
  );
  // ①″ standard 总数列（与 §7.6.2 闸门基准同一个数）漂移同样必须被发现。
  const stdBumped = s1Line.replace(`${s1.totalStandardBytes} /`, `${s1.totalStandardBytes + 11} /`);
  const dStd = compareWithDocument(doc.replace(s1Line, stdBumped), "### 7.9.9", table);
  assert.ok(dStd.mismatched.some((m: any) => m.column === "totalStandardBytes"), "standard 总数列漂移必须被发现");
  // ② 删掉一整行（S7）⇒ 报 missingInDoc 并点名 S7。
  const sec = sectionText(doc, "### 7.9.9")!;
  const s7RowRe = /^\| S7 \|.*\n/m;
  assert.match(sec, s7RowRe, "前置：§7.9.9 必须真的有 S7 行");
  const removedSec = sec.replace(s7RowRe, "");
  const removed = doc.replace(sec, removedSec);
  assert.notEqual(removed, doc, "前置：删行必须命中 §7.9.9 的 S7 行");
  const d2 = compareWithDocument(removed, "### 7.9.9", table);
  assert.equal(d2.ok, false, "少一行必须判红");
  assert.deepEqual(d2.missingInDoc, ["S7"], `必须点名缺失的 S7（实测 ${JSON.stringify(d2.missingInDoc)}）`);
  // ③ 小节不存在 ⇒ 红（不得静默通过）。
  const d3 = compareWithDocument(doc, "### 不存在的小节", table);
  assert.equal(d3.ok, false);
  assert.equal(d3.reason, "section-missing");
  // ④ 文档侧解析器读不到 ⇒ null（不得返回默认值蒙混）。
  assert.equal(parseTierRow("| 无关 |", "S1"), null);
});

test("g-715 判据 2：`writeBackDocument` 能把生成表**写回**文档（改一句措辞不再手改表）", () => {
  const table = renderReportTable(readMeasurement(payload()));
  const doc = readFileSync(BASELINE_DOC, "utf8");
  // ① 用**真实的当前文档**写回：内容应无变化或变化可解释，且写回后比对必须绿。
  const same = writeBackDocument(doc, {}, table);
  assert.equal(same.ok, true, `写回必须成功（实测 ${same.reason}）`);
  assert.equal(compareWithDocument(same.text, "### 7.9.9", table).ok, true, "写回后立即比对必须绿（写回与比对是同一份生成结果）");
  // ② 把 S1 那行改成「旧数字」，再写回 ⇒ 必须被**恢复**成生成值（这是机制本身）。
  const sec = sectionText(doc, "### 7.9.9")!;
  const s1Line = /^\| S1 \|[^\n]*$/m.exec(sec)![0];
  const tampered = doc.replace(s1Line, s1Line.replace(/\d+/g, (n, i) => (i === 0 ? n : String(Number(n) + 1))));
  assert.notEqual(tampered, doc, "前置：篡改必须命中表格");
  assert.equal(compareWithDocument(tampered, "### 7.9.9", table).ok, false, "前置：篡改后比对必须先红");
  const fixed = writeBackDocument(tampered, {}, table);
  assert.equal(fixed.ok, true);
  assert.equal(fixed.changed, true, "篡改过的文档写回后必须真的变化");
  assert.equal(compareWithDocument(fixed.text, "### 7.9.9", table).ok, true, "写回后必须与生成结果一致（表被真正替换）");
  // ③ 表格外的说明段必须**原样保留**（写回只动表格块，不改口径解释）。
  assert.ok(fixed.text.includes("不变式全部成立（`profileAssertions` 逐样本）"), "写回不得删掉表后说明");
  // ④ 小节 / 表格定位不到 ⇒ 必须报错（不得「找不到就追加到末尾」）。
  assert.equal(writeBackDocument(doc, { tierHeading: "### 不存在" }, table).reason, "section-missing");
  assert.equal(writeBackDocument("### 7.9.9\n\n没有表格\n", {}, table).reason, "table-missing");
  // ⑤ 写回的正文渲染器与写回函数用的是同一份生成结果。
  assert.ok(renderSectionBody(table).includes(table.markdown.split("\n")[0]), "小节正文渲染必须含生成表表头");
  // ⑥ **第二次写回（§10.6 总/固定表）**也由同一份生成结果驱动：
  //    把 totals 表的 S1 行改坏，再写回 ⇒ 必须恢复；且两张表必须同时被写回（一次调用覆盖两处）。
  const totals = renderTotalsTable(table);
  assert.equal(totals.markdown.split("\n").length, 9, `总表必须是表头 2 行 + 七个样本行（实测 ${totals.markdown.split("\n").length}）`);
  const sec106 = sectionText(doc, "### 10.6");
  assert.ok(sec106, "文档必须含 §10.6（总/固定表）");
  const t1 = /^\| S1 \|[^\n]*$/m.exec(sec106!)![0];
  const badTotals = doc.replace(t1, t1.replace(/\d+/g, (n, i) => (i === 0 ? n : String(Number(n) + 3))));
  assert.notEqual(badTotals, doc, "前置：篡改 §10.6 的 S1 行必须命中");
  const fixedBoth = writeBackDocument(badTotals, {}, table);
  assert.equal(fixedBoth.ok, true, `两处表格都必须能写回（实测 ${JSON.stringify(fixedBoth.reason)}）`);
  assert.equal(fixedBoth.changed, true);
  assert.equal(sectionText(fixedBoth.text, "### 10.6")!.includes(totals.markdown), true, "§10.6 的总表必须被写回成生成值");
  assert.equal(sectionText(fixedBoth.text, "### 7.9.9")!.includes(table.markdown), true, "§7.9.9 的三档表同样必须被写回（一次调用覆盖两处）");
  // ⑦ §10.6 的总表与 §7.9.9 的三档表必须**同源**：S 行的 standard 总字节必须相等。
  for (const row of table.rows as any[]) {
    const tot = table.totals.find((t: any) => t.key === row.key)!;
    assert.equal(tot.totalStandardBytes, row.totalStandardBytes, `${row.key}: 两张表的 standard 总字节必须同源`);
  }
});

/* ==========================================================================
 * 判据 2 + 7 + 1：**真实接线**（CLI 端到端），含三条负向
 * ========================================================================== */

test("g-715 真接线：CLI 正例 exit=0；错候选 / digest 不符 / 缺来源 三者均 exit≠0（g-719：无 --binding 不再报错）", () => {
  const p = payload();
  const tmpRoot = mkdtempSync(join(tmpdir(), "g715-report-"));
  const measurePath = join(tmpRoot, "measure.json");
  writeFileSync(measurePath, JSON.stringify(p), "utf8");
  // **真实绑定**：直接取 measure 自己产出的 sourceBinding（不是手写占位 digest）。
  const synthetic = readFileSync(join(repoRoot, "scripts", "report-prompt-cost.mjs"), "utf8");
  void synthetic;
  const bindingPath = join(tmpRoot, "binding.json");
  const binding = p.sourceBinding;
  assert.ok(binding, "前置：measure 产物必须含 sourceBinding");
  writeFileSync(bindingPath, JSON.stringify(binding, null, 2), "utf8");
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [join(repoRoot, "scripts", "report-prompt-cost.mjs"), ...args], {
      cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 120_000,
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  // ① 正例：完整来源 + 成本检查 ⇒ exit=0，且四项产物齐全。
  const ok = run(["--measure", measurePath, "--binding", bindingPath]);
  assert.equal(ok.status, 0, `完整证据必须 exit=0（实测 ${ok.status}）；stdout 尾=${ok.out.slice(-400)} stderr=${ok.err.slice(-300)}`);
  const rep = JSON.parse(ok.out);
  assert.equal(rep.method, "byte-exact-source-attribution", "必须复用既有字节归属模型");
  assert.equal(rep.costChecks.ok, true, "三项成本检查必须全绿");
  assert.equal(rep.sourceBinding.ok, true, "来源绑定必须完整");
  assert.equal(rep.sourceBindingConsistency.ok, true, "来源绑定必须与当前环境一致");
  assert.equal(rep.table.rows.length, 7, "展示表必须七行");
  // ①‴ 判据 1 的如实登记必须**透传进报告**（不是只躺在 measure 产物里）。
  assert.equal(rep.measureProcess?.crossProcessCache, false, "报告必须登记「没有跨进程测量缓存」");
  // att-004（阻断 2）：耗时已移出 `--json` 主体 ⇒ 报告也不再透传 `elapsedMs`（不得在此补造）。
  assert.equal("elapsedMs" in (rep.measureProcess ?? {}), false, "报告不得再带 elapsedMs（耗时改走 --timing）");
  // ①″ 参数对账的两条腿：调用方声明时必须真对账（判据 7 / 阻断 2）。
  const declared = run(["--measure", measurePath, "--binding", bindingPath, "--expect-args", ANSWER.join(" ")]);
  assert.equal(declared.status, 0, `调用方声明的参数与产物登记一致时必须 exit=0（实测 ${declared.status}）`);
  assert.equal(JSON.parse(declared.out).sourceBindingRecalculation.argvCheck, "caller-declared", "必须标记为调用方声明对账");
  const wrongArgs = run(["--measure", measurePath, "--binding", bindingPath, "--expect-args", "--with-variant"]);
  assert.equal(wrongArgs.status, 1, `拿别的参数组合冒充必须 exit=1（实测 ${wrongArgs.status}）`);
  assert.ok(
    JSON.parse(wrongArgs.out).sourceBindingConsistency.mismatches.some((m: any) => m.field === "params.argv"),
    "必须点名 params.argv",
  );
  // ①′ 文档比对也接进了 CLI。
  const withDoc = run(["--measure", measurePath, "--binding", bindingPath, "--doc", BASELINE_DOC]);
  assert.equal(typeof JSON.parse(withDoc.out).docComparison?.ok, "boolean", "带 --doc 时必须产出 docComparison");
  // ② g-719：**不传 `--binding` 也必须 exit=0** —— 来源绑定直接取自 measure 产物自采值。
  //
  // ⚠️ 修前这里是「缺 --binding ⇒ exit=2」。那正是本目标要消掉的调用方组装步骤：
  // 调用方得先把 `sourceBinding` 手工提取成文件再传进来（实测 3 条命令）。
  // 现在绑定的唯一真源就是 payload 自带的那份，缺一步都不需要人来做。
  const noBinding = run(["--measure", measurePath]);
  assert.equal(noBinding.status, 0, `不传 --binding 也必须 exit=0（实测 ${noBinding.status}）；stderr=${noBinding.err.slice(-300)}`);
  const nbRep = JSON.parse(noBinding.out);
  assert.equal(nbRep.sourceBindingSource, "self-collected", "来源必须登记为自采");
  assert.equal(nbRep.sourceBinding.ok, true, "自采的十项必须齐全");
  assert.equal(nbRep.sourceBindingConsistency.ok, true, "自采值必须与当前环境一致");
  assert.equal(nbRep.declaredBinding.provided, false, "未声明外部绑定时机读必须标 provided=false");
  // ③ **绑定错候选** ⇒ exit≠0 且点名 candidate.commit。
  const wrongCandidatePath = join(tmpRoot, "binding-wrong-candidate.json");
  const wrongCandidate = JSON.parse(JSON.stringify(binding));
  wrongCandidate.candidate.commit = "0".repeat(40);
  writeFileSync(wrongCandidatePath, JSON.stringify(wrongCandidate), "utf8");
  const wc = run(["--measure", measurePath, "--binding", wrongCandidatePath]);
  assert.equal(wc.status, 1, `绑定错候选必须 exit=1（实测 ${wc.status}）`);
  const wcRep = JSON.parse(wc.out);
  // g-719：错的是**调用方那份声明**，payload 自采值仍自洽 ⇒ 由 `declaredBinding` 点名。
  assert.equal(wcRep.declaredBinding.ok, false, "外部声明与自采值不符必须登记不通过");
  assert.ok(wcRep.declaredBinding.mismatches.some((m: any) => m.field === "candidate.commit"), "必须点名 candidate.commit");
  assert.equal(wcRep.sourceBindingConsistency.ok, true, "payload 自采值本身仍应自洽");
  // ④ **digest 不符** ⇒ exit≠0 且点名对应 digest。
  const wrongDigestPath = join(tmpRoot, "binding-wrong-digest.json");
  const wrongDigest = JSON.parse(JSON.stringify(binding));
  wrongDigest.build.promptsDigest = "b".repeat(64);
  writeFileSync(wrongDigestPath, JSON.stringify(wrongDigest), "utf8");
  const wd = run(["--measure", measurePath, "--binding", wrongDigestPath]);
  assert.equal(wd.status, 1, `digest 不符必须 exit=1（实测 ${wd.status}）`);
  // g-719：外部声明与**自采值**不符由 `declaredBinding` 点名（payload 本身是对的，
  // 所以 `sourceBindingConsistency` 仍为绿 —— 错的只是调用方那份声明）。
  const wdRep = JSON.parse(wd.out);
  assert.ok(wdRep.declaredBinding.mismatches.some((m: any) => m.field === "build.promptsDigest"), "必须点名 build.promptsDigest");
  assert.equal(wdRep.sourceBindingConsistency.ok, true, "payload 自采值本身仍应自洽");
  // ⑤ 缺一个来源字段（host.env）⇒ exit=1 且点名它（十项缺一的真实接线）。
  const brokenPath = join(tmpRoot, "binding-broken.json");
  const broken = JSON.parse(JSON.stringify(binding));
  delete broken.host;
  writeFileSync(brokenPath, JSON.stringify(broken), "utf8");
  const bad = run(["--measure", measurePath, "--binding", brokenPath]);
  assert.equal(bad.status, 1, `缺来源必须 exit=1（实测 ${bad.status}）`);
  assert.deepEqual(
    JSON.parse(bad.out).declaredBinding.mismatches.map((m: any) => m.field),
    ["host.env"],
    "必须点名 host.env（外部声明缺项 ⇒ 与自采值不符）",
  );
  // ⑥ 无 --measure ⇒ 用法错误 exit=2（不静默成功）。
  assert.equal(run([]).status, 2, "缺必需参数必须 exit=2");
  // ⑦ **写回**接进 CLI：把生成表写回一份文档副本，exit=0 且写回后比对绿。
  const docCopy = join(tmpRoot, "baseline.md");
  writeFileSync(docCopy, readFileSync(BASELINE_DOC, "utf8"), "utf8");
  const wb = run(["--measure", measurePath, "--binding", bindingPath, "--write-doc", docCopy]);
  assert.equal(wb.status, 0, `写回必须 exit=0（实测 ${wb.status}）；stderr=${wb.err.slice(-300)}`);
  const wbRep = JSON.parse(wb.out);
  assert.equal(wbRep.writeBack.ok, true);
  assert.equal(wbRep.writeBack.verify.ok, true, "写回后 CLI 自己复算的比对必须绿");
  assert.equal(readFileSync(docCopy, "utf8").includes("| S1 |"), true, "写回后文档必须仍有 S1 行");
});

/* ==========================================================================
 * g-719：来源绑定**由脚本自采**，调用方不提供任何 binding 字段
 *
 * ## 修前为什么是「自报」而不是「自证」
 *
 * 实测的手工流程是 3 条命令：
 *   ① `measure … --out m.json`
 *   ② `node -e '…writeFileSync("binding.json", …sourceBinding…)'`
 *   ③ `report --measure m.json --binding binding.json`
 *
 * 第 ② 步是**调用方组装**。漏填一项会被 `validateSourceBinding` 拒（好），但**填错**一项
 * 当时查不出来 —— 因为校验只说「binding ↔ **当前仓库**」，从不说「binding ↔ **这一次测量**」。
 * 构造性实证（本目标实测）：把 payload 里的 `sourceBinding.params.argv` 改成别的参数组合，
 * 而 binding 文件保持正确，修前 **exit=0 且 mismatches=[]** —— payload 自报的那一项根本没人对账。
 *
 * ## 现在的口径
 *
 * 绑定的**唯一真源**是 payload 自带的 `sourceBinding`；`--binding` 降为可选的外部声明，
 * 给了就必须与自采值逐项相等。本组用例逐条守住这两条腿。
 * ========================================================================== */

test("g-719 自采：不传 --binding 即 exit=0，且报告登记来源为 self-collected", () => {
  const p = payload();
  const tmpRoot = mkdtempSync(join(tmpdir(), "g719-self-"));
  const measurePath = join(tmpRoot, "measure.json");
  writeFileSync(measurePath, JSON.stringify(p), "utf8");
  const r = spawnSync(process.execPath, [join(repoRoot, "scripts", "report-prompt-cost.mjs"), "--measure", measurePath], {
    cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 120_000,
  });
  assert.equal(r.status, 0, `自采路径必须 exit=0（实测 ${r.status}）；stderr=${(r.stderr ?? "").slice(-300)}`);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.sourceBindingSource, "self-collected", "来源必须登记为自采");
  assert.equal(rep.sourceBinding.ok, true, "十项必须齐全（不需要调用方补任何字段）");
  assert.equal(rep.sourceBinding.present.length, REQUIRED_SOURCES.length, `十项必须全部到位（实测 ${rep.sourceBinding.present.length}）`);
  assert.equal(rep.sourceBindingConsistency.ok, true, "自采值必须与当前环境一致");
  assert.equal(rep.declaredBinding.provided, false, "未传 --binding 时必须登记 provided=false");
});

test("g-719 对账：外部 --binding 与自采值逐项对账，错一项即 exit=1 并点名", () => {
  const p = payload();
  const tmpRoot = mkdtempSync(join(tmpdir(), "g719-recon-"));
  const measurePath = join(tmpRoot, "measure.json");
  writeFileSync(measurePath, JSON.stringify(p), "utf8");
  const self = p.sourceBinding;
  assert.ok(self, "前置：payload 必须含 sourceBinding");
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [join(repoRoot, "scripts", "report-prompt-cost.mjs"), "--measure", measurePath, ...args], {
      cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 120_000,
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  // ① 声明与自采一致 ⇒ exit=0，且登记为「自采 + 已对账」。
  const goodPath = join(tmpRoot, "good.json");
  writeFileSync(goodPath, JSON.stringify(self, null, 2), "utf8");
  const good = run(["--binding", goodPath]);
  assert.equal(good.status, 0, `正确声明必须 exit=0（实测 ${good.status}）`);
  assert.equal(JSON.parse(good.out).sourceBindingSource, "self-collected+declared-reconciled");
  // ② 手工传入**错误 commit** ⇒ 与自采值不符而被拒（不是被采信）。
  const wrongCommitPath = join(tmpRoot, "wrong-commit.json");
  const wrongCommit = JSON.parse(JSON.stringify(self));
  wrongCommit.candidate.commit = "0".repeat(40);
  writeFileSync(wrongCommitPath, JSON.stringify(wrongCommit), "utf8");
  const wc = run(["--binding", wrongCommitPath]);
  assert.equal(wc.status, 1, `错 commit 必须 exit=1（实测 ${wc.status}）`);
  assert.deepEqual(
    JSON.parse(wc.out).declaredBinding.mismatches.map((m: any) => m.field),
    ["candidate.commit"],
    "必须点名 candidate.commit",
  );
  assert.match(wc.err, /candidate\.commit/, "stderr 必须点名，供调用方直接定位");
  // ③ 十项里任一项被改 ⇒ 都要被点名（逐项而非抽样）。
  for (const field of REQUIRED_SOURCES) {
    // ⚠️ `dirtyFiles` 不参与本循环：干净树下它与 `dirty` 的自洽性由 `validateSourceBinding` 兜住，
    //    单独篡改清单会让「dirty=false 但清单非空」先被自洽腿拦下，测不到本循环要测的对账腿。
    if (field === "candidate.dirtyFiles") continue;
    const tampered = JSON.parse(JSON.stringify(self));
    const segs = field.split(".");
    const leaf = segs.pop()!;
    const holder = segs.reduce((acc: any, k) => acc[k], tampered);
    holder[leaf] = typeof readPathOf(tampered, field) === "boolean" ? !readPathOf(tampered, field) : "tampered-g719";
    const p2 = join(tmpRoot, `t-${field.replace(/\./g, "-")}.json`);
    writeFileSync(p2, JSON.stringify(tampered), "utf8");
    const rr = run(["--binding", p2]);
    assert.equal(rr.status, 1, `${field} 被改必须 exit=1（实测 ${rr.status}）`);
    assert.ok(
      JSON.parse(rr.out).declaredBinding.mismatches.some((m: any) => m.field === field),
      `${field} 必须被逐项点名`,
    );
  }
});

test("g-719 缺来源：payload 无 sourceBinding 即 exit=1，且**不**回落到 --binding 文件", () => {
  const p = payload();
  const tmpRoot = mkdtempSync(join(tmpdir(), "g719-missing-"));
  const full = JSON.parse(JSON.stringify(p));
  const bindingPath = join(tmpRoot, "good.json");
  writeFileSync(bindingPath, JSON.stringify(p.sourceBinding, null, 2), "utf8");
  delete full.sourceBinding;
  const measurePath = join(tmpRoot, "measure-no-sb.json");
  writeFileSync(measurePath, JSON.stringify(full), "utf8");
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [join(repoRoot, "scripts", "report-prompt-cost.mjs"), "--measure", measurePath, ...args], {
      cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 120_000,
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  // ① 无 --binding：缺来源 ⇒ exit=1 并点名十项全缺。
  const r1 = run([]);
  assert.equal(r1.status, 1, `产物缺来源必须 exit=1（实测 ${r1.status}）`);
  assert.equal(JSON.parse(r1.out).sourceBinding.missing.length, REQUIRED_SOURCES.length, "十项都必须点名缺失");
  // ② **即便给了一份完全正确的 --binding**，也不得用它顶替自采值 —— 否则「自采」又退回「自报」。
  const r2 = run(["--binding", bindingPath]);
  assert.equal(r2.status, 1, `外部文件不得顶替自采值（实测 ${r2.status}）`);
  assert.equal(JSON.parse(r2.out).sourceBinding.ok, false, "缺少自采值时 sourceBinding 必须为不通过");
});

test("g-719 payload 内部自洽：binding.commit 与 sourceBinding.candidate.commit 不一致即拒绝", () => {
  const p = payload();
  const tmpRoot = mkdtempSync(join(tmpdir(), "g719-internal-"));
  const drifted = JSON.parse(JSON.stringify(p));
  // 把 payload 自己记的 `binding.commit` 换成另一版 —— 这不是「哪份更可信」，而是产物自相矛盾。
  drifted.binding.commit = "0".repeat(40);
  const measurePath = join(tmpRoot, "measure.json");
  writeFileSync(measurePath, JSON.stringify(drifted), "utf8");
  const r = spawnSync(process.execPath, [join(repoRoot, "scripts", "report-prompt-cost.mjs"), "--measure", measurePath], {
    cwd: repoRoot, encoding: "utf8", env: process.env, timeout: 120_000,
  });
  assert.equal(r.status, 1, `payload 内部矛盾必须 exit=1（实测 ${r.status}）`);
  assert.ok(
    JSON.parse(r.stdout).sourceBindingConsistency.mismatches.some((m: any) => m.field === "binding.commit↔sourceBinding.candidate.commit"),
    "必须点名内部矛盾",
  );
});

/** 读点分路径（测试侧小工具；报告侧的 `readPath` 未导出，故就地实现，避免为测试放宽导出面）。 */
function readPathOf(obj: any, dotted: string): any {
  return String(dotted).split(".").reduce((acc: any, k) => (acc == null ? acc : acc[k]), obj);
}
