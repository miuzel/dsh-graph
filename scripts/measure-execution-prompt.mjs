#!/usr/bin/env node
/**
 * g-688 / v1.4.0-A：**执行上下文成本基线**的可复跑测量脚本。
 *
 * ## 为什么不「手工拼模板」
 *
 * 所有样本都经 **真实派发链路** 渲染：`apply(ctx)` 注册 `graph_start_attempt` 工具 ⇒
 * `tool.execute(...)` ⇒ host 内部 `dispatchExecutionAttempt` ⇒ `formatAttemptPrompt(...)` ⇒
 * 宿主 `subagents.startActivation` 收到的最终 `prompt` 文本。脚本**只捕获**这份文本，
 * 不自己拼接任何片段 —— 因此测的是「子代理真正读到的字节」，不是模板源文件。
 *
 * 用于 1.4-F 回归测试：同一脚本同一输入必须给出同一组数字；v1.4.0-B/C/D/E 之后重跑，
 * 逐项对账 `docs/execution-prompt-cost-baseline.md` 里冻结的基线。
 *
 * ## 用法
 *
 *   node scripts/measure-execution-prompt.mjs                 # 人类可读摘要 + 冻结基线块
 *   node scripts/measure-execution-prompt.mjs --json          # 机器可读 JSON（给 1.4-F 断言用）
 *   node scripts/measure-execution-prompt.mjs --json --out tmp/baseline.json
 *
 * 前置：需先构建 `dist/`（本脚本 import `dist/index.js` 与 `dist/core/ops.js`）。
 *
 * ## 依赖与隔离
 *
 * - 全部产物写在 `<repo>/tmp/measure-execution-prompt-*/`（已 gitignore），结束即清理。
 * - 不写 `.dsh-graph/` 之外的任何路径；不碰 network、不碰 pnpm。
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// 被测对象：dist 产物（发布形态 = prompts 已合并进 dist/prompts/）
// ---------------------------------------------------------------------------

const host = await import(join(REPO_ROOT, "dist", "index.js"));
const ops = await import(join(REPO_ROOT, "dist", "core", "ops.js"));
const { apply, formatAttemptPrompt } = host;
const {
  addCard,
  createGoal,
  fillCard,
  init,
  loadGoal,
  reviewCard,
  setCriteria,
  writeProjectConfig,
} = ops;

// ---------------------------------------------------------------------------
// 探针宿主：apply() 在单进程内只完整生效一次，故全部样本共用一个 harness
// ---------------------------------------------------------------------------

function makeHarness() {
  const tmpRoot = join(REPO_ROOT, "tmp");
  mkdirSync(tmpRoot, { recursive: true });
  const ws = mkdtempSync(join(tmpRoot, "measure-execution-prompt-"));
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.test",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.test",
  };
  const git = (args, input) =>
    execFileSync("git", args, { cwd: ws, input, encoding: "utf8", env: gitEnv }).trim();
  git(["init", "-q"]);
  const tree = git(["mktree"], "");
  const commit = git(["commit-tree", tree, "-m", "fixture"]);
  git(["update-ref", "HEAD", commit]);

  const root = join(ws, ".dsh-graph");
  init(root);

  const captured = [];
  const registered = [];
  const webServer = { register: () => () => {} };
  const lang = { value: "zh" };

  const ctx = {
    get: (name) => {
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "webServer") return webServer;
      if (name === "settings") {
        return {
          get: (ns) => (ns === "locale" ? { preference: lang.value } : undefined),
        };
      }
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          getProvider: () => ({ prepareContinuable: () => {} }),
          // 真实链路的最后一跳：这里捕获到的 prompt 就是子代理收到的正文。
          startActivation: async (opts) => {
            captured.push(opts);
            return { childId: "child-" + captured.length, parentSessionId: "sess-super" };
          },
        };
      }
      return undefined;
    },
    effect: (fn) => fn(),
    webServer,
    tools: {
      register: (def) => {
        registered.push(def);
        return () => {};
      },
      get: () => ({}),
    },
  };

  apply(ctx, { root });
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");

  return {
    ws,
    root,
    captured,
    registered,
    lang,
    exec: {
      agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-exec" } },
      signal: new AbortController().signal,
    },
  };
}

const H = makeHarness();

/** 宿主实际送进 prompt 的文本（`startActivation` 的扁平 spec 上取首段 text）。 */
function promptOf(request) {
  const p = request?.prompt;
  if (typeof p === "string") return p;
  if (Array.isArray(p)) return String(p[0]?.text ?? "");
  return "";
}

// ---------------------------------------------------------------------------
// 单个样本：建目标 → 判据 → （可选）卡片 → 真实派发 → 捕获 prompt
// ---------------------------------------------------------------------------

let seq = 0;

async function dispatchSample(sample) {
  seq += 1;
  const version = `v-measure-${seq}`;
  const root = H.root;

  // 项目级配置：语言 / 模式 / 补充提示词 / 团队契约开关。
  writeProjectConfig(
    root,
    {
      executor: { mode: sample.projectMode ?? null },
      ...(sample.subagentPrompt
        ? { prompt_overrides: { subagent: { state: "override", value: sample.subagentPrompt } } }
        : {}),
      supervisor: {
        agent_teams: Boolean(sample.agentTeams),
        minor_batch_verification: sample.minorBatch === false ? false : null,
      },
    },
    "human:test",
  );

  const goal = createGoal(root, {
    title: `${sample.id} 样本目标`,
    version,
    actor: "human:test",
    ...(sample.goalType ? { type: sample.goalType } : {}),
    ...(sample.description ? { description: sample.description } : {}),
  });
  setCriteria(root, goal, sample.criteria ?? ["判据一"], "human:test");

  for (const [i, cardText] of (sample.cards ?? []).entries()) {
    const card = addCard(root, goal, { title: `样本卡片 ${i + 1}`, actor: "human:test" });
    fillCard(root, goal, card, { text: cardText, by: "human:test", actor: "human:test" });
    reviewCard(root, goal, card, { by: "human:test", actor: "human:test" });
  }

  // 返工样本：登记前序 attempt 的返工 handoff（真实 handoff 注入通道）。
  if (sample.attemptHandoff) {
    const res0 = await runTool(root, goal, {
      worktree: false,
      attempt_brief: `前序尝试（${sample.id}）的工作描述：按原方案实现并提交。`,
      task_type: "fix",
    });
    const hf = {
      source_attempts: [res0.attempt],
      failures: sample.attemptHandoff.failures,
      constraints: sample.attemptHandoff.constraints,
      baseline: sample.attemptHandoff.baseline,
      verification: sample.attemptHandoff.verification,
    };
    const tool = H.registered.find((d) => d.name === "graph_record_attempt_handoff");
    if (tool) await tool.execute({ goal, ...hf }, H.exec);
    // 第二个前序 attempt（多轮返工）：同一 goal 上累计历史。
    if (sample.rounds > 1) {
      await runTool(root, goal, {
        worktree: false,
        attempt_brief: "第二轮的返工工作描述：修掉复核提出的问题。",
        task_type: "fix",
      });
    }
  }

  const before = H.captured.length;
  const res = await runTool(root, goal, sample.args);
  const request = H.captured[before];
  if (!request) throw new Error(`样本 ${sample.id} 未捕获到派发请求`);
  const prompt = promptOf(request);

  const attemptMeta = loadGoal(
    join(root, "versions", version, "goals", goal, "attempts", res.attempt, "attempt.md"),
  ).meta;

  return {
    id: sample.id,
    label: sample.label,
    goal,
    attempt: res.attempt,
    mode: attemptMeta.mode ?? null,
    worktree: Boolean(attemptMeta.worktree),
    toolFilter: request.toolFilter ?? null,
    prompt,
  };
}

async function runTool(root, goal, args) {
  const tool = H.registered.find((d) => d.name === "graph_start_attempt");
  if (!tool) throw new Error("graph_start_attempt 未注册");
  const res = await tool.execute({ goal, ...args }, H.exec);
  if (!res?.attempt) throw new Error(`派发失败：${JSON.stringify(res)?.slice(0, 400)}`);
  return res;
}

// ---------------------------------------------------------------------------
// 八段切分：按**渲染产物**上的框架小节边界切，不按模板文件
// ---------------------------------------------------------------------------

/**
 * 每个样本的段边界标记。顺序 = `formatAttemptPrompt` 的拼装顺序
 * （host/index.js:7473 zh 分支）。`start` 是该段在小节里的起始标记。
 * 切分是「从某标记到下一标记」的区间 ⇒ 段与段不重叠、不遗漏。
 */
const SEGMENT_SPECS = [
  // 定位段（框架固定）：attempt 角色与定位
  { name: "定位段", kind: "fixed", start: "本 prompt 为一次 attempt（", end: "## 本次 attempt brief" },
  // 1. 业务任务 + 2. 验收判据（同一「当前任务」小节内）
  { name: "业务任务", kind: "variable", start: "## 本次 attempt brief", end: "## 本次 attempt 覆盖声明" },
  { name: "验收判据", kind: "variable", start: "## 本次 attempt 覆盖声明", end: "## 子代理执行模式" },
  // 3. 上下文材料（卡片 / 目标描述与判据）
  { name: "上下文材料", kind: "variable", start: "## 目标背景", end: "## 历史 handoff", optional: true },
  // 4. 历史与返工
  { name: "历史与返工", kind: "variable", start: "## 历史 cards", end: "## 结构化状态字段" },
  // 5. 工程约束（worktree / 测试分层 / 隔离纪律）
  { name: "工程约束", kind: "fixed", start: "## 通用执行纪律", end: "## 交回报文骨架" },
  // 6. 状态汇报纪律 —— 含在「通用执行纪律」内，单独量其小节
  { name: "状态汇报纪律", kind: "fixed", start: "【结构化状态字段】", end: "## 通用执行纪律" },
  // 8. 交付报文要求
  { name: "交付报文要求", kind: "fixed", start: "## 交回报文骨架", end: null },
];

/** 极简模式策略段（mode 标题那一段），单列统计。 */
const MODE_SECTION_MARK = "## 子代理执行模式（";

function sliceByBounds(text, startMark, endMark) {
  const s = text.indexOf(startMark);
  if (s < 0) return null;
  const e = endMark ? text.indexOf(endMark, s + startMark.length) : -1;
  return text.slice(s, e < 0 ? text.length : e);
}

function segments(text) {
  const out = {};
  for (const spec of SEGMENT_SPECS) {
    const body = sliceByBounds(text, spec.start, spec.end);
    out[spec.name] = body;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 指标
// ---------------------------------------------------------------------------

const bytes = (s) => Buffer.byteLength(s ?? "", "utf8");

/**
 * token 估算：CJK 字符按 1 token/字，其余按 4 字节/token 近似。
 * 这对中文 prompt 是最贴近 BPE 的可复现口径（不引入外部 tokenizer 依赖）。
 */
function estimateTokens(s) {
  if (!s) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of s) {
    if (/[\u3400-\u9fff\u3000-\u303f]/.test(ch)) cjk += 1;
    else other += Buffer.byteLength(ch, "utf8");
  }
  return Math.round(cjk + other / 4);
}

/** 「强制行为要求」条数：祈使/强制类标记行的计数（可复现的字面口径）。 */
const MANDATE_MARKS = ["必须", "禁止", "绝不", "不得", "务必", "只允许", "严禁"];
function mandateCount(s) {
  if (!s) return 0;
  return s
    .split("\n")
    .filter((line) => MANDATE_MARKS.some((m) => line.includes(m)))
    .length;
}

/** 「管理工具」提及：prompt 里出现的 dsh-graph 管理工具名集合。 */
const GRAPH_TOOL_RE = /graph_[a-z_]+/g;
function toolsMentioned(s) {
  if (!s) return [];
  return [...new Set(s.match(GRAPH_TOOL_RE) ?? [])].sort();
}

const ALL_GRAPH_TOOLS = toolsMentioned(
  ops.readCorePromptAsset("executor-discipline", "zh") +
    ops.readCorePromptAsset("worktree", "zh") +
    ops.readCorePromptAsset("attempt-instructions", "zh") +
    ops.readCorePromptAsset("attempt-report-skeleton", "zh") +
    ops.readCorePromptAsset("subagent-mode", "zh") +
    ops.readCorePromptAsset("usage", "zh"),
);

/** 极简模式实际放行的工具（真实 toolFilter 口径）。 */
function minimalAllowedTools() {
  const f = ops.toolFilterForRole("executor", "minimal");
  return (f?.allow ?? []).map(String);
}

// ---------------------------------------------------------------------------
// 六类样本
// ---------------------------------------------------------------------------

const ENGINEERING_DISCIPLINE = `工程约束（样本正文）：
- 测试分层 shakedown/integration/full/everything 按改动性质选范围，不得机械全量。
- 隔离纪律：代码改动与 git 提交只能发生在专属 worktree 内。
- 禁止运行 pnpm，禁止修改 main 分支。`;

const REWORK_HANDOFF_ONE = {
  failures: "前序尝试把校验写在注入逻辑里，导致 prompts/ 资产被改写，已核实失败并回退。",
  constraints: "禁止修改 prompts/ 下任何文件；禁止修改 core/ops.ts 的注入逻辑。",
  baseline: "以 v1.4.0-test 当前 HEAD 为基线，保留前序 attempt 的测量脚本草稿。",
  verification: "node scripts/measure-execution-prompt.mjs --json 必须退出 0。",
};

const SAMPLES = [
  {
    id: "S1 简单文案修改",
    label: "最小固定成本",
    goalType: "chore",
    description: "把文档里的一处错别字改掉。",
    criteria: ["错别字已修正，且不改变原意"],
    args: {
      worktree: false,
      attempt_brief: "把 README.md 第 12 行的「会话语」改成「会话」。",
      task_type: null,
      acceptance_items: ["README.md 目标行已修正"],
    },
  },
  {
    id: "S2 普通 Bug 修复",
    label: "高频任务",
    goalType: "bug",
    description: "派发提示词在极简模式下仍然提到已禁用工具。",
    criteria: ["极简模式 prompt 不再出现禁用工具名", "标准模式行为不变"],
    args: {
      worktree: true,
      attempt_brief: "修复极简模式下 prompt 仍提及 graph_write_results 的缺陷，并补一条回归测试。",
      task_type: "fix",
      baseline_commit: "133961298fb85caf95620eb020e170c4c1f87a99",
      acceptance_items: ["禁用工具名在极简模式 prompt 中归零", "新增回归测试并登记分层"],
    },
  },
  {
    id: "S3 小型功能开发",
    label: "常规开发",
    goalType: "feature",
    description: "给看板增加一个按标签过滤的能力。",
    criteria: ["标签过滤生效", "既有过滤不受影响"],
    args: {
      worktree: true,
      attempt_brief: "在目标列表上增加按 goal tags 过滤的功能，含 UI 与测试。",
      task_type: null,
      acceptance_items: ["按标签过滤可用", "新增单测覆盖空标签与多标签"],
    },
  },
  {
    id: "S4 核心模块修改",
    label: "高风险任务",
    goalType: "improvement",
    description: "重构 core/ops.ts 的提示词拼装为分层结构。",
    criteria: ["分层后渲染产物逐字节不变", "全量回归通过"],
    args: {
      worktree: true,
      attempt_brief: "把 formatAttemptPrompt 的固定段拆成可分层装配的结构，行为零改动。",
      task_type: "rewrite",
      baseline_commit: "133961298fb85caf95620eb020e170c4c1f87a99",
      source_attempt: "att-002",
      acceptance_items: ["渲染产物逐字节不变", "shakedown 与 integration 全绿"],
    },
    cards: [
      "## 渲染路径溯源\n\n- `formatAttemptPrompt` @ dsh-graph-host/index.js:7390\n- 片段来源见 `dist/core/ops.js` 的资产读取。\n" +
        "## 约束\n\n- 不改 prompts/ 任何文件。\n- 不改 core/ops.ts 注入顺序。\n".repeat(3),
    ],
    subagentPrompt: ENGINEERING_DISCIPLINE,
  },
  {
    id: "S5 首次返工",
    label: "历史上下文",
    goalType: "bug",
    description: "派发路径丢掉了 attempt_brief。",
    criteria: ["brief 必达子代理", "回归测试覆盖"],
    args: {
      worktree: true,
      attempt_brief: "修掉 attempt_brief 丢失的缺陷，并补回归测试。",
      task_type: "fix",
      acceptance_items: ["brief 必达", "回归测试登记分层"],
    },
    attemptHandoff: REWORK_HANDOFF_ONE,
    rounds: 1,
  },
  {
    id: "S6 多轮返工",
    label: "上下文累积",
    goalType: "bug",
    description: "派发路径丢掉了 attempt_brief（多轮返工样本）。",
    criteria: ["brief 必达子代理", "回归测试覆盖", "前序失败项全部关闭"],
    args: {
      worktree: true,
      attempt_brief: "第三轮返工：前两轮均因改写 prompts/ 被复核打回，本轮只允许新增测量脚本。",
      task_type: "fix",
      acceptance_items: ["prompts/ 与 core/ops.ts 零改动", "测量脚本可复跑"],
    },
    attemptHandoff: REWORK_HANDOFF_ONE,
    rounds: 2,
    cards: [
      "## 前序尝试要点\n\n- att-001：改写 prompts/ 被回退。\n- att-002：补脚本但未跑证明命令。\n",
      "## 复核意见\n\n- 必须挂命令与原始输出。\n- 不得声称未跑过的验证。\n",
    ],
  },
];

// ---------------------------------------------------------------------------
// 重复约束：同一约束在 prompt 中出现几次（按语义关键词计）
// ---------------------------------------------------------------------------

const CONSTRAINT_PATTERNS = [
  { id: "forbid-pnpm", label: "禁 pnpm", re: /pnpm/gi },
  { id: "no-fake-green", label: "不伪绿", re: /伪绿|不得伪装|如实登记|不要伪造/g },
  { id: "test-tiers", label: "测试分层", re: /shakedown|分级|测试分层/gi },
  { id: "order-isolation", label: "隔离/worktree 纪律", re: /worktree 隔离|隔离语义|禁止在主工作树|不得绕过隔离/g },
  { id: "evidence-form", label: "证据形式", re: /evidence:|单行结构化概要/g },
  { id: "no-delivered", label: "禁自行 delivered", re: /delivered/gi },
  { id: "status-cadence", label: "状态汇报节流", re: /graph_report_status/g },
  { id: "report-6-items", label: "六项报文骨架", re: /交回报文骨架|执行者报文/g },
];

function countConstraints(text) {
  const out = {};
  for (const p of CONSTRAINT_PATTERNS) {
    out[p.id] = { label: p.label, count: (text.match(p.re) ?? []).length };
  }
  return out;
}

// ---------------------------------------------------------------------------
// 固定 vs 可变：同一样本在不同 brief/判据下的字节差分，即「任务特定」部分
// ---------------------------------------------------------------------------

/**
 * 真实做法：对 (样本, 最小 brief) 与 (样本, 最小 brief + 填充负载) 各渲染一次，
 * 字节差 = 该样本的**任务特定内容**；余额 = 固定框架。
 * 这样「固定」只由真实渲染产物推出，不靠切分启发式。
 */
async function fixedVsVariable(base, variablePct) {
  const fillerLen = Math.round((bytes(base.prompt) * variablePct) / (100 - variablePct));
  const raw = await dispatchSample({
    ...base.sample,
    id: `${base.sample.id} [变量对照]`,
    args: {
      ...base.sample.args,
      attempt_brief: `${base.sample.args.attempt_brief}\n\n${"测".repeat(fillerLen)}`,
    },
  });
  return { fillerBytes: bytes(raw.prompt) - bytes(base.prompt), prompt: raw.prompt };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  const asJson = argv.includes("--json");
  const outIdx = argv.indexOf("--out");
  const outPath = outIdx >= 0 ? argv[outIdx + 1] : null;

  const results = [];
  for (const sample of SAMPLES) {
    const r = await dispatchSample(sample);
    const segs = segments(r.prompt);
    const segMetrics = {};
    for (const [name, body] of Object.entries(segs)) {
      segMetrics[name] = body === null
        ? { present: false, bytes: 0, tokens: 0, mandates: 0, tools: [] }
        : {
            present: true,
            bytes: bytes(body),
            tokens: estimateTokens(body),
            mandates: mandateCount(body),
            tools: toolsMentioned(body),
          };
    }
    const fixedVar = await fixedVsVariable({ sample, prompt: r.prompt }, 20);
    const totalBytes = bytes(r.prompt);
    results.push({
      id: sample.id,
      label: sample.label,
      goalType: sample.goalType,
      mode: r.mode,
      worktree: r.worktree,
      totalBytes,
      totalTokens: estimateTokens(r.prompt),
      segments: segMetrics,
      constraints: countConstraints(r.prompt),
      toolsMentioned: toolsMentioned(r.prompt),
      fixedBytes: totalBytes - fixedVar.fillerBytes,
      variableBytes: fixedVar.fillerBytes,
      variableRatio: Number(((fixedVar.fillerBytes / totalBytes) * 100).toFixed(2)),
      prompt: r.prompt,
    });
  }

  // 极简模式工具可用性对照
  const allowed = minimalAllowedTools();
  const minimal = [];
  for (const r of results.filter((x) => x.mode === "minimal")) {
    for (const tool of r.toolsMentioned) {
      if (!allowed.includes(tool)) minimal.push({ sample: r.id, tool });
    }
  }

  const payload = {
    generatedBy: "scripts/measure-execution-prompt.mjs",
    sourceTree: REPO_ROOT,
    samples: results.map(({ prompt, ...rest }) => rest),
    minimalMode: { allowedTools: allowed, unavailableToolsMentioned: minimal },
    constraintPatterns: CONSTRAINT_PATTERNS.map((p) => ({ id: p.id, label: p.label, source: p.re.source })),
    allGraphTools: ALL_GRAPH_TOOLS,
  };

  if (outPath) {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(resolve(outPath), JSON.stringify(payload, null, 2) + "\n", "utf8");
  }

  if (asJson) {
    process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  } else {
    process.stdout.write(renderHuman(payload) + "\n");
  }
  rmSync(H.ws, { recursive: true, force: true });
  process.exitCode = 0;
}

function renderHuman(payload) {
  const L = [];
  L.push("# 执行提示词成本实测（真实渲染产物）");
  L.push("");
  L.push("## 总览");
  L.push("");
  L.push("| 样本 | type | mode | worktree | 字节 | 估 token | 固定 | 任务特定 | 可变占比 |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  for (const s of payload.samples) {
    L.push(
      `| ${s.id} | ${s.goalType} | ${s.mode} | ${s.worktree} | ${s.totalBytes} | ${s.totalTokens} | ${s.fixedBytes} | ${s.variableBytes} | ${s.variableRatio}% |`,
    );
  }
  L.push("");
  L.push("## 八段分解（字节）");
  L.push("");
  const segNames = ["定位段", "业务任务", "验收判据", "上下文材料", "历史与返工", "状态汇报纪律", "工程约束", "交付报文要求"];
  L.push(`| 段 | ${payload.samples.map((s) => s.id.split(" ")[0]).join(" | ")} |`);
  L.push(`|---|${payload.samples.map(() => "---").join("|")}|`);
  for (const n of segNames) {
    L.push(`| ${n} | ${payload.samples.map((s) => s.segments[n]?.bytes ?? 0).join(" | ")} |`);
  }
  L.push("");
  L.push("## 重复约束（出现次数）");
  L.push("");
  L.push(`| 约束 | ${payload.samples.map((s) => s.id.split(" ")[0]).join(" | ")} |`);
  L.push(`|---|${payload.samples.map(() => "---").join("|")}|`);
  for (const c of payload.constraintPatterns) {
    L.push(`| ${c.label} | ${payload.samples.map((s) => s.constraints[c.id]?.count ?? 0).join(" | ")} |`);
  }
  L.push("");
  L.push("## 极简模式：注入了不可用工具指导吗");
  L.push("");
  L.push(`实际放行工具：${payload.minimalMode.allowedTools.join(", ")}`);
  if (payload.minimalMode.unavailableToolsMentioned.length === 0) {
    L.push("→ 极简模式 prompt 中**未**出现不可用工具名。");
  } else {
    for (const h of payload.minimalMode.unavailableToolsMentioned) {
      L.push(`→ ⚠️ ${h.sample} 提及不可用工具：${h.tool}`);
    }
  }
  return L.join("\n");
}

await main();
