/**
 * g-649：小改动批量验证豁免（默认开启）——机器断言。
 *
 * 负责人口径：足够小的改动（**主管自行判定**）可豁免子代理自行跑 full/全集，改为主管把多个小改动
 * 累积成一批后**一次性**全量验证。本目标的引擎侧只做「把这段提示**自动**放进派发提示词」，默认开启。
 * 非目标（逐条钉死）：不新增引擎强制门禁、不自动判定改动大小、不改测试分层定义、改坏/取消全量验证。
 *
 * 覆盖 10 条验收项，按判据分组：
 *  1/3/4/5/6/7/8 → 资产正文（zh/en 逐字对偶 + 承重关键句 + 删改必红的负向对照）；
 *  2            → 派发链路的**双态注入**（默认开启注入 / 显式 false 逐字节回到改动前），走真实
 *                 `graph_start_attempt`（apply(ctx) + 捕获 `subagents.startContinuable` 的 request.prompt）；
 *  1（指南侧）   → `supervisor-guide.{zh,en}.md` 各有一节且承重句齐备；
 *  9            → 设置面板真实渲染（vm 求值）+ 双语文案 + schema 读写往返；
 *  10           → 分层定义未变（manifest 只增一条登记，不删改既有分层语义）。
 *
 * 断言方式与 g-440 同口径：核心走**真实实现**（core 导出），派发走**真实工具**，GUI 走 **vm 里
 * 求值的真实 `settings-modal.js` 源码**（不用源码字符串匹配替代行为断言）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

import {
  MINOR_BATCH_BEGIN,
  MINOR_BATCH_END,
  composeSubagentPrompt,
  createGoal,
  extractMinorBatchExemption,
  init,
  normalizeMinorBatchVerification,
  readProjectConfig,
  resolveMinorBatchInjection,
  setCriteria,
  writeProjectConfig,
} from "../ops.ts";
import { apply } from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const clientDir = join(repoRoot, "dsh-graph-host/lib/client");
const sourceAsset = (lang: "zh" | "en") => readFileSync(join(repoRoot, "prompts", `minor-batch-verification.${lang}.md`), "utf8");
const distAsset = (lang: "zh" | "en") => readFileSync(join(repoRoot, "dist/prompts", `minor-batch-verification.${lang}.md`), "utf8");
const sourceGuide = (lang: "zh" | "en") => readFileSync(join(repoRoot, "prompts", `supervisor-guide.${lang}.md`), "utf8");
const sourceModal = () => readFileSync(join(clientDir, "settings-modal.js"), "utf8");
const sourceI18n = () => readFileSync(join(clientDir, "i18n.js"), "utf8");

const CJK = /[\u3400-\u9fff]/;

/**
 * 承重关键句（zh）——逐条对应验收项 1/3/4/5/6/7/8，缺任一条即视为豁免不成立。
 *
 * g-724 F1 契约迁移：原本锁在这份**执行者**资产的「主管批次执行/证据口径」长文本已交还给
 * 主管流程真源 `prompts/supervisor-guide.zh.md`（同源规则早已在那里）；执行者侧只保留一行
 * 口径。故把「批次执行 / 失败归因 / 不得冒充独立证据」几条键**迁到指南侧断言**
 * （见 `GUIDE_BATCH_KEYS_ZH`），执行者侧改为断言那一行执行者口径本身在场。承重语义一条不减，
 * 不是删断言。
 */
const KEYS_ZH = [
  "豁免范围只有一件事",
  "自行跑 full 分层 / 全集",
  "仍然必须做",
  "受影响的单测与 focused 专题、构建与语法检查、类型检查",
  "不得删除或削弱断言",
  "不得放宽判据门禁与人工 gate",
  "判定权在主管",
  "子代理不得自我豁免",
  "不可豁免",
  "安全 / 鉴权 / 隔离 / 门禁自证",
  "core/schema.ts",
  "schema/SCHEMA.md",
  "核心层重写",
  "并发与状态机",
  "数据库迁移",
  "依赖变更",
  "构建链改动",
  "负责人明确要求逐目标全量",
  // —— 执行者侧一行口径（F1 后形态）：批次归主管、只报自跑证据、不得冒充独立证据。
  "批次执行与证据口径",
  "主管成批执行",
  "prompts/supervisor-guide.zh.md",
  "你的 attempt 只报自跑证据",
  "full 已按小改动批量验证机制交由主管成批验证",
  "不得以批次全量冒充本目标的独立证据",
];

/**
 * 批次流程（主管动作）承重句（zh）——F1 后断言落点是**主管指南**真源，不是执行者资产。
 * 原 KEYS_ZH 里锁在执行者资产上的批次键逐条迁到这里，等价覆盖、不删守卫。
 */
const GUIDE_BATCH_KEYS_ZH = [
  "版本集成分支",
  "一次性",
  "批次成员（目标 id 列表）与验证时间点",
  "批次全量失败必须定位到具体改动并回退或返工",
  "不得以「批次混测」为由含糊收口",
  "不得冒充每个目标的独立证据",
];

/** 承重关键句（en）：与 zh 语义一一对应（不要求逐字互译，但每条都必须真实存在）。 */
const KEYS_EN = [
  "Exactly one step is exempt",
  "the subagent's own run of the full tier / the whole suite",
  "Still mandatory",
  "affected tests and focused topics, build and syntax checks, and type checking",
  "no tier may delete or weaken assertions",
  "no tier may lower criteria gates or human gates",
  "The judge is the supervisor",
  "a subagent must never self-exempt",
  "Never exempt",
  "security / auth / isolation / gate self-proof",
  "contract files",
  "core-layer rewrites",
  "concurrency and state machines",
  "database migrations",
  "dependency changes",
  "build-chain changes",
  "per-goal full runs",
  // —— 执行者侧一行口径（F1 后形态）。
  "Batch execution and evidence semantics",
  "the supervisor runs the batch full suite",
  "prompts/supervisor-guide.en.md",
  "reports only the evidence you ran yourself",
  "full has been handed to the supervisor for batch verification under the small-change batch mechanism",
  "must not masquerade as this goal's independent evidence",
];

/** 批次流程（主管动作）承重句（en）——落点同 zh 侧：主管指南真源。 */
const GUIDE_BATCH_KEYS_EN = [
  "version integration branch",
  "once",
  "batch members (goal id list) and verification timestamp",
  "traced to the specific change and rolled back or reworked",
  'never settle vaguely as "mixed batch testing"',
  "must not masquerade as each goal's independent evidence",
];

/** 豁免成立谓词（负向对照直接改坏这一谓词的输入即红）。 */
function exemptionPasses(assetText: string, keys: string[]): boolean {
  const block = extractMinorBatchExemption(assetText);
  if (!block) return false;
  return keys.every((k) => block.includes(k));
}

// =====================================================================================
// 判据 1/3/4/5/6/7/8：资产正文（逐字对偶 + 承重句 + 负向对照）
// =====================================================================================

test("g-649 判据 1/3-8：zh/en 豁免资产逐字对偶（行数相等且承重句齐备）", () => {
  const zh = sourceAsset("zh");
  const en = sourceAsset("en");
  const lines = (t: string) => t.replace(/\n$/, "").split("\n");
  assert.equal(lines(zh).length, lines(en).length, "zh/en 豁免资产必须行数相等（逐行对偶）");
  assert.ok(lines(zh).length >= 4, `豁免资产过短（${lines(zh).length} 行），对偶断言形同虚设`);
  for (const [i, l] of lines(en).entries()) {
    assert.ok(!CJK.test(l), `en 第 ${i + 1} 行含 CJK：${l}`);
  }
  assert.ok(lines(zh).some((l) => CJK.test(l)), "zh 资产必须真的是中文");
  // 定界标记两侧各恰好一次（抽取靠它，重复会让块边界漂移）。
  for (const [lang, t] of [["zh", zh], ["en", en]] as const) {
    assert.equal(t.split(MINOR_BATCH_BEGIN).length - 1, 1, `${lang} 必须恰有一个开始标记`);
    assert.equal(t.split(MINOR_BATCH_END).length - 1, 1, `${lang} 必须恰有一个结束标记`);
  }
  assert.ok(exemptionPasses(zh, KEYS_ZH), "zh 豁免资产必须含全部承重句");
  assert.ok(exemptionPasses(en, KEYS_EN), "en 豁免资产必须含全部承重句");
});

test("g-649 判据 1/3-8（F1 迁移）：批次流程真源落在主管指南 zh/en，且执行者侧只留一行口径", () => {
  // g-724 F1：主管批次执行/证据口径的执行者长文本已交还 supervisor-guide（同源规则早已在那里）。
  // 等价覆盖：原 KEYS_ZH/KEYS_EN 里的批次键逐条改在指南侧断言，执行者资产断言那一行指针口径。
  for (const [lang, guideKeys] of [["zh", GUIDE_BATCH_KEYS_ZH], ["en", GUIDE_BATCH_KEYS_EN]] as const) {
    const guide = sourceGuide(lang);
    for (const k of guideKeys) {
      assert.ok(guide.includes(k), `主管指南（${lang}）必须承载批次流程承重句：${k}`);
    }
  }
  // 负向对照：在批次小节内删掉任一批次承重句 ⇒ 述谓必红（用唯一出现的句子，证明确实是新断言在承重）。
  const zhGuide = sourceGuide("zh");
  const secStart = zhGuide.indexOf("#### 小改动批量验证豁免");
  const secEnd = zhGuide.indexOf("## 技术选型与架构评估", secStart);
  assert.ok(secStart >= 0 && secEnd > secStart, "zh 指南必须含批次小节");
  const section = zhGuide.slice(secStart, secEnd);
  for (const k of GUIDE_BATCH_KEYS_ZH) {
    assert.ok(section.includes(k), `批次小节必须含指南承重句：${k}`);
  }
  // 只对唯一出现的承重句做「删掉必红」对照（多次出现的短语无法用单次替换证伪）。
  for (const k of ["批次全量失败必须定位到具体改动并回退或返工", "不得以「批次混测」为由含糊收口", "不得冒充每个目标的独立证据"]) {
    assert.equal(section.replace(k, "（已删）").includes(k), false, `批次小节删掉承重句必须判红：${k}`);
  }
  // 执行者侧只剩一行口径：原来承载长文本的「批次执行」「证据口径」两条标题不得再出现。
  const zh = sourceAsset("zh");
  const en = sourceAsset("en");
  assert.ok(!zh.includes("**批次执行**"), "执行者资产不得再承载主管批次流程长文本");
  assert.ok(!zh.includes("**证据口径**"), "执行者资产不得再承载主管证据口径长文本");
  assert.ok(!en.includes("**Batch execution**"), "en 执行者资产不得再承载主管批次流程长文本");
  assert.ok(!en.includes("**Evidence semantics**"), "en 执行者资产不得再承载主管证据口径长文本");
});

test("g-649 判据 1/3-8 负向对照：删掉任一承重句 / 破坏定界标记 ⇒ 述谓必红", () => {
  const zh = sourceAsset("zh");
  // 正向前提：原资产通过（否则下面的「必红」可能只是永远报红）。
  assert.equal(exemptionPasses(zh, KEYS_ZH), true);
  for (const k of KEYS_ZH) {
    const broken = zh.replace(k, "（已删）");
    assert.equal(exemptionPasses(broken, KEYS_ZH), false, `删掉承重句必须判红：${k}`);
  }
  // 定界标记缺失 / 顺序颠倒 / 空块 ⇒ 抽取 null（fail-safe，不注入也不报错）。
  assert.equal(extractMinorBatchExemption(zh.replace(MINOR_BATCH_BEGIN, "")), null);
  assert.equal(extractMinorBatchExemption(zh.replace(MINOR_BATCH_END, "")), null);
  assert.equal(extractMinorBatchExemption(`${MINOR_BATCH_END}\n${MINOR_BATCH_BEGIN}`), null);
  assert.equal(extractMinorBatchExemption(`${MINOR_BATCH_BEGIN}\n\n${MINOR_BATCH_END}`), null);
  // 抽取结果是**块内正文**（不含标记本身）。
  const block = extractMinorBatchExemption(zh)!;
  assert.ok(!block.includes(MINOR_BATCH_BEGIN) && !block.includes(MINOR_BATCH_END));
  assert.equal(distAsset("zh"), zh, "dist 与源逐字节一致（投递读的是产物）");
});

test("g-649 判据：纯函数闭集（三态归一 / 决策矩阵逐行钉死）", () => {
  // 归一：只有显式 false 关闭；未配置 null / undefined / 畸形一律默认开启。
  for (const v of [true, null, undefined, "false", 0, {}, []]) {
    assert.equal(normalizeMinorBatchVerification(v), true, `必须默认开启：${String(v)}`);
  }
  assert.equal(normalizeMinorBatchVerification(false), false, "显式 false 才关闭");
  // 决策矩阵。
  assert.deepEqual(resolveMinorBatchInjection({ enabled: false, exemption: "X" }), { inject: false, reason: "disabled", exemption: null });
  assert.deepEqual(resolveMinorBatchInjection({ enabled: true, exemption: "X" }), { inject: true, reason: "enabled", exemption: "X" });
  for (const empty of [null, undefined, "", "   "]) {
    const d = resolveMinorBatchInjection({ enabled: true, exemption: empty as any });
    assert.equal(d.inject, false, `缺块必须 fail-safe 不注入：${String(empty)}`);
    assert.equal(d.reason, "exemption_unavailable", "缺块原因必须如实");
  }
  // 合成通道：默认缺省 ⇒ 逐字节等于改动前；纯追加。
  const base = composeSubagentPrompt("GLOBAL", { state: "default", value: null }, "default");
  assert.equal(base, "GLOBAL", "不传豁免段 ⇒ 与改动前逐字一致");
  assert.equal(composeSubagentPrompt("GLOBAL", { state: "default", value: null }, "default", null, "EXEMPT"), "GLOBAL\n\nEXEMPT");
  assert.equal(
    composeSubagentPrompt("GLOBAL", { state: "default", value: null }, "default", "TEAMS", "EXEMPT"),
    "GLOBAL\n\nTEAMS\n\nEXEMPT",
    "两段共存时顺序固定：用户材料 → 扇出契约 → 批量豁免",
  );
});

/** g-444 口径的「本仓库特有假设」禁用 token（只在本文件复用于**新增的两份派发资产**；
 *  完整守卫仍是 `g444-prompt-de-assumption.test.ts`，此处不另造第二套口径，只把同一组词表
 *  作用在 g-649 新增资产上——两份资产是**跨宿主派发提示**，不得假设本仓库的脚本/分支/路径）。 */
const REPO_SPECIFIC_TOKENS: [string, RegExp][] = [
  ["repo-package-path", /dsh-graph-host\//],
  ["repo-test-cmd", /node --test core\/tests/],
  ["repo-typecheck-cmd", /tsc --noEmit -p tsconfig\.json/],
  ["repo-integration-branch", /<version>-test/],
  ["internal-fn-name", /prepareAttemptWorktree/],
  ["real-attempt-id", /g-\d+-att-\d{2}/],
];

test("g-649 判据 10（g-444 去假设）：新增派发资产不含本仓库特有路径/命令/分支", () => {
  for (const lang of ["zh", "en"] as const) {
    for (const [id, pattern] of REPO_SPECIFIC_TOKENS) {
      for (const [i, line] of sourceAsset(lang).split("\n").entries()) {
        assert.ok(!pattern.test(line), `prompts/minor-batch-verification.${lang}.md:${i + 1} 命中 ${id}：${line}`);
      }
    }
  }
  // 反向护栏：同一组词表对**确有**这些记号的夹具必须命中（证明上面的 0 命中不是「永远不命中」）。
  const probe = "类型检查 ./node_modules/.bin/tsc --noEmit -p tsconfig.json；合并到 <version>-test；node --test core/tests/x.test.ts";
  for (const [id, pattern] of REPO_SPECIFIC_TOKENS) {
    if (id === "repo-package-path" || id === "internal-fn-name" || id === "real-attempt-id") continue;
    assert.ok(pattern.test(probe), `词表必须对夹具命中：${id}`);
  }
});

// =====================================================================================
// 判据 1（指南侧）：主管指南各补一节
// =====================================================================================

test("g-649 判据 1：主管指南 zh/en 各含一节（默认开启 + 唯一判定者 + 「足够小」要点）", () => {
  const zhGuide = sourceGuide("zh");
  const enGuide = sourceGuide("en");
  assert.ok(zhGuide.includes("#### 小改动批量验证豁免（默认开启，主管是唯一判定者）"), "zh 指南必须有该小节");
  assert.ok(enGuide.includes("#### Small-Change Batch Verification Exemption (on by default; the supervisor is the sole judge)"), "en 指南必须有该小节");
  // 两侧小节正文行数相等（逐行对偶；g340 已守格式红线）。
  const section = (text: string, start: string, end: string) => {
    const b = text.indexOf(start);
    const e = text.indexOf(end, b);
    assert.ok(b >= 0 && e > b, `找不到小节 ${start}`);
    return text.slice(b, e).trim().split("\n");
  };
  const zhSec = section(zhGuide, "#### 小改动批量验证豁免", "## 技术选型与架构评估");
  const enSec = section(enGuide, "#### Small-Change Batch Verification Exemption", "## Technology Selection and Architecture Evaluation");
  assert.equal(zhSec.length, enSec.length, "zh/en 小节必须行数相等（逐行对偶）");
  // 承重语义逐条在两侧真实指南里核。
  const zhMust = ["默认开启", "判定权只在主管", "引擎不判定改动大小", "不新增任何强制门禁", "改动文件数 ≤ 3", "≤ 60 行", "不可豁免清单", "批次纪律", "单行", "失败处置", "复核侧对齐", "发布门禁必须 everything"];
  for (const k of zhMust) assert.ok(zhSec.join("\n").includes(k), `zh 指南小节必须含：${k}`);
  const enMust = ["on by default", "Only the supervisor judges", "never judges change size", "adds no mandatory gate", "at most 3 changed files", "60 net added/removed", "Never exempt", "Batch discipline", "one-line", "Failure handling", "Review-side alignment", "release gate requiring everything"];
  for (const k of enMust) assert.ok(enSec.join("\n").includes(k), `en 指南小节必须含：${k}`);
  // 与既有条款合并去重：三档与「不得以轻量为由跳过」原句仍在（未被本机制改写或删除）。
  assert.ok(zhGuide.includes("**铁律**：一档只是「不强制为不值得单测的改动新增单测」"), "既有档位铁律必须保留");
  assert.ok(enGuide.includes("**Iron rule**: Tier 1 only means"), "既有 en 铁律必须保留");
});

// =====================================================================================
// 判据 2：真实派发路径的双态注入（默认开启 / 显式 false 逐字节回到改动前）
// =====================================================================================

interface HostHarness {
  ws: string;
  root: string;
  toolsByName: Map<string, any>;
  capturedRequests: any[];
  execContext: any;
}

function createHarness(projectYaml: string): HostHarness {
  const ws = mkdtempSync(join(tmpdir(), "g649-host-"));
  execFileSync("git", ["init", "-q"], { cwd: ws });
  // 固定 author/committer 时间 ⇒ 空提交 SHA 跨夹具**确定**（派发正文含「权威基线 commit」一行，
  // 任其取当前时间会让同一秒内才相等、跨秒即假红 —— 那是夹具抖动，不是配置差异）。
  const gitDate = { ...process.env, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
  execFileSync("git", ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: ws, env: gitDate });
  execFileSync("git", ["branch", "v-test-test"], { cwd: ws });
  const root = join(ws, ".dsh-graph");
  init(root);
  writeFileSync(join(root, "project.yaml"), projectYaml, "utf8");
  const capturedRequests: any[] = [];
  const registeredTools: any[] = [];
  const events: Record<string, Function[]> = {};
  const webServer = { register: () => () => {} };
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return webServer;
      if (name === "systemPrompt") return { section: () => () => {} };
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (o: any) => {
            capturedRequests.push(o);
            return { childId: `child-${capturedRequests.length}`, parentSessionId: "sess-super" };
          },
          interruptByParent: () => {},
        };
      }
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    webServer,
    tools: { register: (def: any) => { registeredTools.push(def); return () => {}; }, get: () => ({}) },
    on: (name: string, fn: Function) => { (events[name] = events[name] ?? []).push(fn); return () => {}; },
  };
  apply(ctx, { root });
  return {
    ws,
    root,
    toolsByName: new Map(registeredTools.map((t: any) => [t.name, t])),
    capturedRequests,
    execContext: { agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-super" } }, signal: new AbortController().signal },
  };
}

/** 真实派发一次，返回最终派发提示词。 */
async function dispatchPrompt(projectYaml: string, opts: { subagentPrompt?: string; reuse?: HostHarness } = {}): Promise<string> {
  const hh = opts.reuse ?? createHarness(projectYaml);
  const goal = createGoal(hh.root, { title: "g-649 派发夹具", version: "v-test", type: "chore", actor: "human:gui" });
  setCriteria(hh.root, goal, ["判据一 ✅已验"], "human:gui");
  const t0 = hh.toolsByName.get("graph_set_description");
  assert.ok(t0, "graph_set_description 必须注册");
  await t0.execute({ goal, description: "## 目标描述\n- g-649 双态注入夹具。" }, hh.execContext);
  if (opts.subagentPrompt) writeProjectConfig(hh.root, { prompt_overrides: { subagent: { state: "override", value: opts.subagentPrompt } } }, "human:gui");
  const t1 = hh.toolsByName.get("graph_start_attempt");
  assert.ok(t1, "graph_start_attempt 必须注册");
  await t1.execute({ goal, worktree: false, attempt_brief: "g-649 双态注入夹具 brief" }, hh.execContext);
  const req = hh.capturedRequests.at(-1);
  assert.ok(req, "必须真实派发一个执行子代理");
  const parts = req.prompt;
  return Array.isArray(parts) ? parts.map((p: any) => String(p?.text ?? "")).join("") : String(parts);
}

// 未配置 = 默认开启；显式 true 也是开启；null 等同未配置。
const DEFAULT_YAML = "supervisor:\n  session: sess-super\n";
const NULL_YAML = "supervisor:\n  session: sess-super\n  minor_batch_verification:\n";
const ON_YAML = "supervisor:\n  session: sess-super\n  minor_batch_verification: true\n";
const OFF_YAML = "supervisor:\n  session: sess-super\n  minor_batch_verification: false\n";
const USER_SENTINEL = "USER-SUBAGENT-PROMPT-SENTINEL-649";

test("g-649 判据 2：默认开启 ⇒ 真实派发提示词自动含豁免段（不依赖主管手工补写）", async () => {
  const exemption = extractMinorBatchExemption(distAsset("zh"));
  assert.ok(exemption, "dist 豁免资产必须能抽出块");
  const def = await dispatchPrompt(DEFAULT_YAML);
  assert.ok(def.includes("小改动批量验证豁免"), "未配置 ⇒ 必须注入（默认开启）");
  assert.ok(def.includes(exemption!), "注入正文必须与交付资产逐字一致（不是第二份手抄副本）");
  // 判据 10：不新增 `## ` 框架小节标题（只在既有槽位内追加）。
  const headings = (t: string) => t.split("\n").filter((l) => l.startsWith("## ")).sort();
  const off = await dispatchPrompt(OFF_YAML);
  assert.deepEqual(headings(def), headings(off), "默认开启不得新增任何 `## ` 框架小节标题");
  // 三态都按默认开启处理：未配置 / null / true ——**逐字节相等**（无配置差异）。
  const nul = await dispatchPrompt(NULL_YAML);
  const on = await dispatchPrompt(ON_YAML);
  assert.equal(nul, def, "minor_batch_verification: null 必须与未配置逐字节相等");
  assert.equal(on, def, "minor_batch_verification: true 必须与未配置逐字节相等");
});

test("g-649 判据 2（负向对照）：显式 false ⇒ 派发提示词逐字回到改动前（diff=0）", async () => {
  const off = await dispatchPrompt(OFF_YAML, { subagentPrompt: USER_SENTINEL });
  const on = await dispatchPrompt(DEFAULT_YAML, { subagentPrompt: USER_SENTINEL });
  const exemption = extractMinorBatchExemption(distAsset("zh"))!;
  assert.ok(off.includes(USER_SENTINEL), "夹具前提：off 提示词确实含用户补充提示词（否则比较无意义）");
  assert.ok(!off.includes(exemption), "显式 false ⇒ 绝不注入豁免段");
  assert.ok(!off.includes("小改动批量验证豁免"), "显式 false ⇒ 连锚点短语都不出现");
  assert.ok(on.includes(exemption), "默认开启 ⇒ 含豁免段");
  // 槽位确实存在且只承载用户材料：豁免段只在**默认开启**时追加进同一槽位（不新造拼装路径）。
  const SLOT = "【dsh-graph 子代理补充提示词·仅作背景，非任务】";
  assert.ok(on.includes(SLOT), "豁免段必须落在既有「子代理补充提示词」槽位");
  // 同一拼接路径：槽位 → 用户材料 → 豁免段（`composeSubagentPrompt` 的顺序：base → 扇出 → 豁免）。
  assert.ok(on.indexOf(SLOT) < on.indexOf(USER_SENTINEL) && on.indexOf(USER_SENTINEL) < on.indexOf(exemption), "豁免段必须是该槽位内、用户材料之后的纯追加");
  // 纯追加：on 去掉「\n\n+豁免段」后与 off **逐字节相等**（即 off 就是改动前的产物）。
  assert.equal(on.replace("\n\n" + exemption, ""), off, "开启只是纯追加；关闭时逐字回到改动前");
  // 反向：off 与「不传豁免段的合成结果」逐字节一致（第二个独立锚点，防止 replace 恰好命中）。
  assert.ok(!off.includes("dsh-graph:minor-batch-verification"), "off 提示词不得含定界标记");
});

test("g-649 判据 2：与扇出契约共存时顺序固定、互不覆盖（基线对照）", async () => {
  const both = "supervisor:\n  session: sess-super\n  agent_teams: true\n";
  const prompt = await dispatchPrompt(both, { subagentPrompt: USER_SENTINEL });
  const exemption = extractMinorBatchExemption(distAsset("zh"))!;
  const contract = readFileSync(join(repoRoot, "dist/prompts/agent-teams-contract.zh.md"), "utf8");
  assert.ok(prompt.includes(USER_SENTINEL), "用户材料必须保留");
  assert.ok(prompt.includes(contract.match(/<!-- dsh-graph:agent-teams-contract:begin -->([\s\S]*?)<!-- dsh-graph:agent-teams-contract:end -->/)![1].trim()), "扇出契约必须在");
  assert.ok(prompt.includes(exemption), "豁免段必须在");
  assert.ok(prompt.indexOf(USER_SENTINEL) < prompt.indexOf(exemption), "豁免段位于用户材料之后（同一槽位内追加）");
  // 关闭豁免不影响契约注入（两开关正交）。
  const teamsOnly = await dispatchPrompt("supervisor:\n  session: sess-super\n  agent_teams: true\n  minor_batch_verification: false\n", { subagentPrompt: USER_SENTINEL });
  assert.ok(teamsOnly.includes("扇出成员不是 attempt"), "关闭豁免不得连带关闭契约");
  assert.ok(!teamsOnly.includes(exemption), "关闭豁免仍须真的关闭");
});

// =====================================================================================
// 判据 9：设置面板真实渲染 + 双语文案 + schema 读写往返
// =====================================================================================

const NORM_START = "function normalizeSettingsDraft(";
const MODAL_START = "function SettingsModal(";
const HELPER_NAMES = ["normalizeSettingsDraft", "settingsDraftIsDirty", "buildSettingsPatch", "settingsPatchIsEmpty"];

const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter((c: any) => c !== null && c !== undefined && c !== false) });
const walk = (n: any, fn: (n: any) => void) => {
  if (!n || typeof n !== "object") return;
  fn(n);
  for (const c of n.children ?? []) walk(c, fn);
};
const nodesOfType = (tree: any, type: string): any[] => {
  const out: any[] = [];
  walk(tree, (n) => { if (n.type === type) out.push(n); });
  return out;
};

function loadClientHelpers(modalSrc: string): any {
  const start = modalSrc.indexOf(NORM_START);
  const end = modalSrc.indexOf(MODAL_START, start);
  assert.ok(start > 0 && end > start, "settings-modal.js 必须含「归一化段…SettingsModal」");
  const sandbox: any = {};
  vm.runInNewContext(
    `(function () {\n${modalSrc.slice(start, end)}\n` +
      `globalThis.__h = { ${HELPER_NAMES.map((n) => `${n}: ${n}`).join(", ")} };\n})()`,
    sandbox,
  );
  return sandbox.__h;
}

function loadClientI18n(src = sourceI18n()): { zh: Record<string, string>; en: Record<string, string> } {
  const sandbox: any = { React: {} };
  vm.runInNewContext(`${src}\n;this.zh = zh; this.en = en;`, sandbox);
  return { zh: sandbox.zh, en: sandbox.en };
}

function snapshot(o: { minor_batch_verification: boolean | null }): any {
  return {
    executor: { provider: null, model: null, reasoning_effort: null, mode: null },
    defaults: { review: { reviewer: null, prompt: null }, pk: { lanes: null, sandbox: null } },
    supervisor: {
      automation: Object.fromEntries(["scope_planning", "integration_decision", "rework", "memory_promotion", "skill_proposal", "release"].map((k) => [k, null])),
      agent_teams: null,
      minor_batch_verification: o.minor_batch_verification,
    },
    prompt_overrides: { subagent: { state: "default", value: null } },
    review: { policy: null, regions: null, contract_paths: null, non_product_prefixes: null, effective: {} },
  };
}

function renderSettingsModal(modalSrc: string, snap: any, zh: Record<string, string>): any {
  const overrides: any[] = [false, snap];
  overrides[10] = null;
  let idx = 0;
  const sandbox: any = {
    console,
    h,
    dgOverlay: (props: any, ...children: any[]) => h("div", props, ...children),
    settingsModalModeInstanceSeq: 0,
    dgT: (k: string) => zh[k] ?? k,
    S: new Proxy({}, { get: () => ({}) }),
    graphUrl: (u: string) => u,
    gConnectionApi: null,
    loadHostCatalog: async () => ({ status: "unavailable" }),
    openHostPath: async () => ({ opened: false }),
    copyText: async () => true,
    showToast: () => {},
    openErrorText: (e: any) => String(e),
    getRefreshInterval: () => 15,
    setRefreshInterval: () => 15,
    MIN_REFRESH_INTERVAL: 5,
    useLocaleRevision: () => {},
    useBackdropClose: () => ({}),
    useLiveDisplayEnabled: () => false,
    window: { confirm: () => true },
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    React: {
      createElement: h,
      useRef: (init: any) => ({ current: init }),
      useState: (init: any) => {
        const i = idx++;
        const v = i < overrides.length && overrides[i] !== undefined ? overrides[i] : (typeof init === "function" ? init() : init);
        return [v, () => {}];
      },
      useEffect: () => {},
    },
  };
  const start = modalSrc.indexOf(MODAL_START);
  assert.ok(start > 0, "settings-modal.js 缺少 SettingsModal");
  const normStart = modalSrc.indexOf(NORM_START);
  assert.ok(normStart > 0 && normStart < start, "settings-modal.js 缺少 normalizeSettingsDraft");
  vm.runInNewContext(
    `${modalSrc.slice(normStart, start)}\n${modalSrc.slice(start)}\n;this.__SettingsModal = SettingsModal;`,
    sandbox,
  );
  return sandbox.__SettingsModal({ onClose: () => {}, onSaved: () => {} });
}

test("g-649 判据 9：schema 白名单 + 读写往返 + 畸形 fail-safe（默认开启）", () => {
  const root = mkdtempSync(join(tmpdir(), "g649-cfg-"));
  init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
  assert.equal(readProjectConfig(root).supervisor.minor_batch_verification, null, "未配置必须是 null（= 默认开启）");
  assert.equal(normalizeMinorBatchVerification(readProjectConfig(root).supervisor.minor_batch_verification), true, "未配置 ⇒ 归一为开启");
  for (const v of [true, false, null] as const) {
    writeProjectConfig(root, { supervisor: { minor_batch_verification: v } }, "agent:test");
    assert.equal(readProjectConfig(root).supervisor.minor_batch_verification, v, `往返必须保真：${String(v)}`);
  }
  // 非布尔被 schema 拒绝（拒绝隐式 coercion），且零副作用（原值不变）。
  writeProjectConfig(root, { supervisor: { minor_batch_verification: true } }, "agent:test");
  assert.throws(() => writeProjectConfig(root, { supervisor: { minor_batch_verification: "false" } } as any, "agent:test"), /minor_batch_verification|校验失败/);
  assert.throws(() => writeProjectConfig(root, { supervisor: { minor_batch_verification: 0 } } as any, "agent:test"), /minor_batch_verification|校验失败/);
  assert.equal(readProjectConfig(root).supervisor.minor_batch_verification, true, "被拒的写入不得改变已落盘值");
  // 手写畸形值一律按「未配置」读，且归一后**仍默认开启**（漏注入更保守，绝不更宽松）。
  for (const bad of ["yes", "on", "\"false\"", "0", "maybe"]) {
    writeFileSync(join(root, "project.yaml"), `supervisor:\n  session: sess-super\n  minor_batch_verification: ${bad}\n`, "utf8");
    const v = readProjectConfig(root).supervisor.minor_batch_verification;
    assert.equal(v, null, `畸形值必须 fail-safe 为 null：${bad}`);
    assert.equal(normalizeMinorBatchVerification(v), true, `畸形值必须归为开启：${bad}`);
  }
});

test("g-649 判据 9：GUI 复选框真实渲染 + 双语文案（未配置显示为勾选、取消勾选写显式 false）", () => {
  const modalSrc = sourceModal();
  const helpers = loadClientHelpers(modalSrc);
  const plain = (x: any): any => JSON.parse(JSON.stringify(x));
  const base = { supervisor: { automation: {}, agent_teams: null, minor_batch_verification: null } };
  assert.equal(helpers.normalizeSettingsDraft({ supervisor: {} }).supervisor.minor_batch_verification, null, "缺失 ⇒ null");
  assert.equal(helpers.normalizeSettingsDraft({ supervisor: { minor_batch_verification: true } }).supervisor.minor_batch_verification, true);
  assert.equal(helpers.normalizeSettingsDraft({ supervisor: { minor_batch_verification: false } }).supervisor.minor_batch_verification, false);
  assert.equal(helpers.normalizeSettingsDraft({ supervisor: { minor_batch_verification: "false" } }).supervisor.minor_batch_verification, null, "畸形 ⇒ null（而非误判为关闭）");
  const normBase = helpers.normalizeSettingsDraft(base, "");
  assert.equal(helpers.settingsDraftIsDirty(normBase, base), false, "同态不假脏");
  assert.equal(helpers.settingsDraftIsDirty(normBase, { supervisor: { minor_batch_verification: false } }), true, "关闭必须被判为脏");
  assert.deepEqual(plain(helpers.buildSettingsPatch(base, base)), {}, "无变化 ⇒ 空 patch");
  assert.deepEqual(plain(helpers.buildSettingsPatch({ supervisor: { minor_batch_verification: false } }, base)), { supervisor: { minor_batch_verification: false } }, "稀疏 patch：只有真变化的叶子");
  assert.deepEqual(plain(helpers.buildSettingsPatch({ supervisor: { minor_batch_verification: null } }, { supervisor: { minor_batch_verification: false } })), { supervisor: { minor_batch_verification: null } }, "恢复默认（回未配置）也要能提交");
  // 渲染树：复选框在场、checked 跟随配置（默认开启 ⇒ 未配置也勾选）。
  const zh = loadClientI18n().zh;
  for (const [value, expected] of [[true, true], [null, true], [false, false]] as const) {
    const tree = renderSettingsModal(modalSrc, snapshot({ minor_batch_verification: value }), zh);
    const box = nodesOfType(tree, "input").find((n: any) => n.props?.id === "dg-minor-batch");
    assert.ok(box, "渲染树里必须有批量验证豁免复选框");
    assert.equal(box.props.type, "checkbox");
    assert.equal(box.props.checked, expected, `checked 必须跟随 supervisor.minor_batch_verification=${String(value)}（null=默认开启）`);
    const label = nodesOfType(tree, "label").find((n: any) => n.props?.htmlFor === "dg-minor-batch");
    assert.ok(label, "复选框必须有 label");
    assert.equal((label.children ?? []).join(""), zh["settings.minorBatchVerification"]);
  }
  // 双语文案齐备且 en 零 CJK；语义必须写明「默认开启」与「仍要做 focused/build/type checks」。
  const dicts = loadClientI18n();
  for (const k of ["settings.minorBatchVerification", "settings.minorBatchVerificationHint"]) {
    assert.ok(dicts.zh[k] && dicts.en[k], `i18n 键必须双语齐备：${k}`);
    assert.ok(!CJK.test(dicts.en[k]), `en 文案零 CJK：${k}`);
  }
  assert.match(dicts.zh["settings.minorBatchVerificationHint"], /默认开启/, "zh 文案必须写明默认开启");
  assert.match(dicts.en["settings.minorBatchVerificationHint"], /On by default/, "en 文案必须写明 on by default");
  assert.match(dicts.zh["settings.minorBatchVerificationHint"], /focused/, "zh 文案必须写明仍需 focused 等验证");
  assert.match(dicts.en["settings.minorBatchVerificationHint"], /focused/, "en 文案必须写明仍需 focused 等验证");
  // 结构性锚点：稳定 id + 绑定路径。
  assert.ok(modalSrc.includes('id: "dg-minor-batch"'), "必须有稳定的复选框 id");
  assert.ok(modalSrc.includes('set(["supervisor", "minor_batch_verification"]'), "复选框必须绑定 supervisor.minor_batch_verification");
});
