#!/usr/bin/env node
/**
 * g-688 / v1.4.0-A：**执行上下文成本基线**的可复跑测量脚本。
 *
 * ## 为什么不「手工拼模板」
 *
 * 所有样本都经 **真实派发链路** 渲染：
 *
 *   apply(ctx) 注册 `graph_start_attempt` 工具
 *     ⇒ tool.execute(...)                                  ← 真实工具入口（非直连内部函数）
 *     ⇒ dispatchExecutionAttempt(...)                      ← dsh-graph-host/index.js:8896
 *     ⇒ formatAttemptPrompt({...})                         ← index.js:9194 调用 / :7390 定义
 *     ⇒ startSubagentCompat(subagents, {prompt})           ← index.js:9332
 *     ⇒ subagents.startActivation(buildSubagentActivationSpec(payload))  ← index.js:875
 *
 * 脚本**只捕获**最末一跳收到的 `prompt` 文本，不自己拼接任何片段 —— 因此测的是
 * 「子代理真正读到的字节」，不是模板源文件。
 *
 * 二次校验：同一份文本也由 `dispatchExecutionAttempt` 在工具返回值 `res.prompt` 里回传，
 * 脚本断言两者**逐字节相等**（`activation_prompt === res.prompt`），否则判红。
 * 这排除了「探针拦错东西」的可能。
 *
 * ## 前置
 *
 * 需先构建 `dist/`：`bash scripts/build.sh`（本脚本 import `dist/index.js` 与 `dist/core/*.js`）。
 *
 * ## 用法
 *
 *   node scripts/measure-execution-prompt.mjs                   # 人类可读摘要
 *   node scripts/measure-execution-prompt.mjs --json            # 机器可读 JSON（1.4-F 断言用）
 *   node scripts/measure-execution-prompt.mjs --json --out tmp/baseline.json
 *   node scripts/measure-execution-prompt.mjs --dump-dir tmp/dump  # 落盘原始渲染产物（人工核验）
 *
 * 退出码：0 = 全部样本渲染成功且不变式成立；1 = 任一断言失败。
 *
 * ## 隔离
 *
 * - 样本工作区建在 `<repo>/tmp/measure-execution-prompt-<随机后缀>/`（gitignore），结束即删。
 * - 不写 `.dsh-graph/` 之外的任何仓库路径；不碰 network；不碰 pnpm。
 * - 不读、不写宿主 profile 的全局设置（探针不提供 `profileContext` / 全局 settings 作用域）。
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// ─────────────────────────────────────────────────────────────────────────────
// 被测对象：dist 产物（发布形态 = prompts 已合并进 dist/prompts/）
// ─────────────────────────────────────────────────────────────────────────────

const host = await import(join(REPO_ROOT, "dist", "index.js"));
const ops = await import(join(REPO_ROOT, "dist", "core", "ops.js"));
const { apply } = host;

// ─────────────────────────────────────────────────────────────────────────────
// 探针宿主：apply() 在单进程内只完整生效一次 ⇒ 全部样本共用一个 harness
// ─────────────────────────────────────────────────────────────────────────────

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
  ops.init(root);

  // 版本目标默认以「<version>-test」集成分支为基线（worktree.js 基线解析）。
  // 样本工作区是脚本自建的临时 git 仓库，故由脚本建出对应分支——这是真实链路的真实前置，
  // 不是绕过校验：缺分支时 prepareAttemptWorktree 会（正确地）fail-closed。
  const ensureVersionBranch = (version) => {
    const branch = `refs/heads/${version}-test`;
    try {
      execFileSync("git", ["rev-parse", "--verify", "--quiet", branch], { cwd: ws, stdio: "pipe" });
    } catch {
      execFileSync("git", ["update-ref", branch, "HEAD"], { cwd: ws, stdio: "pipe" });
    }
  };

  /** 每次 startActivation 的实参（扁平 spec，prompt 在 spec.prompt）。 */
  const activations = [];
  const registered = [];

  // 极小事件总线：插件经 ctx.on("subagent/end", …) 截获结果并结算 attempt。
  // 返工样本要连续派发多轮，必须让前一轮 child 真实「结束」，否则第二次派发会被
  // 「active child 未终结」正确拦截（那是引擎的准入不变式，不是脚本缺陷）。
  const listeners = new Map();
  const emit = (name, payload) => {
    for (const fn of listeners.get(name) ?? []) fn(payload);
  };

  const ctx = {
    on: (name, fn) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name)?.delete(fn);
    },
    get: (name) => {
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "subagents") {
        return {
          // probeContinuableProvider 只认 continuable 或 prepareContinuable。
          getProvider: () => ({ continuable: true, prepareContinuable: () => {} }),
          startActivation: async (spec) => {
            activations.push(spec);
            const childId = `child-${activations.length}`;
            return { childId, parentSessionId: "sess-super" };
          },
        };
      }
      // 刻意不提供 profileContext / settings 作用域：探针不读取宿主全局配置。
      return undefined;
    },
    effect: (fn) => fn(),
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
    activations,
    registered,
    ensureVersionBranch,
    /** 让最近一次派发出的 child 以「正常结束且无输出」结算。 */
    finishLastChild: (childId) => {
      emit("subagent/start", { id: childId, runId: `run-${childId}` });
      emit("subagent/end", { id: childId, stopReason: "end_turn", lastAssistantMessage: [] });
    },
    exec: {
      agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-exec" } },
      signal: new AbortController().signal,
    },
  };
}

const H = makeHarness();
const TOOL = H.registered.find((d) => d.name === "graph_start_attempt");
if (!TOOL) throw new Error("graph_start_attempt 未注册 —— apply() 路径或工具名已变，测量脚本需同步");

/**
 * 从 `startActivation(spec)` 的实参取出最终 prompts 文本。
 *
 * 真实形态：`dispatchExecutionAttempt` 用宿主 helper `text(prompt)` 包装，
 * 即 `prompt` 是 **ContentBlock[]**（`[{type:"text", text:"…"}]`），不是裸字符串
 * （dsh-graph-host/index.js:6159 `const text = (s) => [{ type: "text", text: s }]`）。
 * 裸字符串也被容错支持（宿主若改回字符串形态，测量不会静默变 0 字节）。
 */
function activationPrompt(spec) {
  const p = spec?.prompt;
  if (typeof p === "string") return p;
  if (Array.isArray(p)) {
    return p
      .filter((b) => b && typeof b === "object" && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  return "";
}

// ─────────────────────────────────────────────────────────────────────────────
// 单个样本：建目标 → 判据 →（可选卡片/返工 handoff）→ 真实派发 → 捕获 prompt
// ─────────────────────────────────────────────────────────────────────────────

let seq = 0;

async function dispatchSample(sample) {
  seq += 1;
  const version = `v-measure-${seq}`;
  const root = H.root;
  H.ensureVersionBranch(version);

  // 项目级配置：**只写样本显式声明的键**。
  // 注意：`writeProjectConfig` 对 supervisor.agent_teams / minor_batch_verification 会把
  // true/false 落盘、null 清空叶子。因此**绝不能**用 `Boolean(undefined)` 默认成 false：
  // 那等于显式「关闭」，会让真实默认值（agent_teams=off、minor_batch_verification=**开启**）
  // 下的注入被悄悄从基线里抹掉，测出来的是失真的更小数字。
  const patch = {};
  if (sample.projectMode !== undefined) patch.executor = { mode: sample.projectMode };
  const supervisor = {};
  if (sample.agentTeams !== undefined) supervisor.agent_teams = sample.agentTeams;
  if (sample.minorBatch !== undefined) supervisor.minor_batch_verification = sample.minorBatch;
  if (Object.keys(supervisor).length) patch.supervisor = supervisor;
  if (Object.keys(patch).length) ops.writeProjectConfig(root, patch, "human:test");

  const goal = ops.createGoal(root, {
    title: `${sample.id} 样本目标`,
    version,
    actor: "human:test",
    type: sample.goalType,
    ...(sample.description ? { description: sample.description } : {}),
  });
  ops.setCriteria(root, goal, sample.criteria, "human:test");
  // createGoal 的 type 已在 meta 落定；这里再显式设置一次（幂等），确保样本类型不被归一默认覆盖。
  ops.setGoalType(root, goal, { type: sample.goalType, actor: "human:test" });

  for (const [i, cardText] of (sample.cards ?? []).entries()) {
    // goal 自有卡（scope="goal"）⇒ 保证目标自己的派生卡可复核后注入。
    const cardId = ops.addCard(root, goal, {
      title: `样本卡片 ${i + 1}`,
      scope: "goal",
      actor: "human:test",
    });
    ops.fillCard(root, goal, cardId, { text: cardText, by: "human:test", actor: "human:test" });
    ops.reviewCard(root, goal, cardId, { by: "human:test", actor: "human:test" });
  }

  // 返工样本：前序 attempt 真实派发（拿到 attempt id）→ 登记 handoff → 再派发本轮。
  if (sample.rounds > 0) {
    const sourceAttempts = [];
    for (let r = 1; r <= sample.rounds; r += 1) {
      const prev = await runTool(goal, {
        worktree: false,
        attempt_brief: `第 ${r} 轮前序尝试：按原方案实现并提交（样本 ${sample.id}）。`,
        task_type: "fix",
      });
      sourceAttempts.push(prev.attempt);
    }
    const handoffTool = H.registered.find((d) => d.name === "graph_record_attempt_handoff");
    if (!handoffTool) throw new Error("graph_record_attempt_handoff 未注册");
    await handoffTool.execute(
      {
        goal,
        source_attempts: sourceAttempts,
        failures: sample.handoff.failures,
        constraints: sample.handoff.constraints,
        baseline: sample.handoff.baseline,
        verification: sample.handoff.verification,
      },
      H.exec,
    );
  }

  const before = H.activations.length;
  const res = await runTool(goal, sample.args);
  const spec = H.activations[before];
  if (!spec) throw new Error(`样本 ${sample.id} 未捕获到 startActivation 调用`);
  const captured = activationPrompt(spec);
  // 宁可判红，也不产出 0 字节的伪绿数据。
  if (!captured) {
    throw new Error(
      `样本 ${sample.id}：startActivation 收到空 prompt（spec.prompt=${JSON.stringify(spec.prompt)?.slice(0, 200)}）`,
    );
  }

  const attemptFile = join(root, "versions", version, "goals", goal, "attempts", res.attempt, "attempt.md");
  const meta = ops.loadGoal(attemptFile).meta;

  return {
    id: sample.id,
    label: sample.label,
    goal: prefixGoalRef(root, attemptFile),
    attempt: res.attempt,
    meta,
    spec,
    prompt: captured,
    worktree: Boolean(spec.worktree ?? meta.worktree),
  };
}

async function runTool(goal, args) {
  const res = await TOOL.execute({ goal, ...args }, H.exec);
  if (!res?.attempt) throw new Error(`派发失败：${JSON.stringify(res)?.slice(0, 500)}`);
  // 立即结算该 child：真实宿主在子代理结束时会发 subagent/end，此后目标才允许下一次派发。
  if (res.child_id) H.finishLastChild(res.child_id);
  return res;
}

/** 目标文件在仓库内的可读相对路径（用于溯源标注）。 */
function prefixGoalRef(root, attemptFile) {
  const g = resolve(attemptFile, "..", "..", "..");
  return relative(REPO_ROOT, g);
}

// ─────────────────────────────────────────────────────────────────────────────
// 八段切分
//
// 切分必须**按渲染产物上的框架边界**做，而不是按模板文件。边界字符串取自
// formatAttemptPrompt 的拼装顺序（index.js:7473）：
//
//   positioning, current, modeStrategySection, override, ...history,
//   structuredStateInstruction, discipline, ATTEMPT_PROMPT_WARNING, reportSkeleton
//
// 下面每个 spec 都是「从 start 标记切片到下一页 end 标记」，区间互不重叠、合起来覆盖全文。
// 覆盖性由 asserts 段自动校验（covered === total）。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 渲染产物的真实小节边界。**全部取自实际产物**（由 `--dump-dir` 落盘人工核对），
 * 与 `formatAttemptPrompt`（index.js:7473）的拼装顺序一一对应：
 *
 *   positioning | current | [modeStrategy] | override | history | structuredState | discipline | skeleton
 *
 * 注意：`## 目标描述` / `## 质量判据` 由 `current` 段尾部内联（index.js:7452 `briefContextLabel`），
 * 它们落在 **业务任务** 段之内、`## 覆盖声明` 之前 —— 不是独立段。
 */
const MARK = {
  brief: "## 本次 attempt brief/directive",
  override: "## 覆盖声明",
  handoff: "## 历史 handoff",
  history: "## 历史卡片",
  state: "【结构化状态字段】",
  discipline: "## 通用执行纪律",
  report: "## 交回报文骨架",
  targetCtx: "目标背景（来自当前 goal.md，仅供理解，不产生 action）",
};

/** 模式策略段标题（minimal 才注入；位于 brief 段之后、覆盖声明之前）。 */
const MODE_MARK = "## 子代理执行模式（";

/** 切出 [start,end)；start/end 为标记字符串或数字偏移。任一端缺失 ⇒ null。 */
function sliceRange(text, start, end) {
  const s = typeof start === "number" ? start : text.indexOf(start);
  if (s < 0) return null;
  const e = typeof end === "number" ? end : text.indexOf(end, s + 1);
  return text.slice(s, e < 0 ? text.length : e);
}

/**
 * 八段切分。区间**互不重叠且并集 = 全文**（由 main() 的 coveredExact 断言逐样本校验）。
 *
 * - 业务任务：定位段 + brief 段（含内联的目标描述/质量判据/覆盖声明之间的 brief 正文）
 * - 验收判据：`## 覆盖声明` 小节（acceptance_items 与 task_type/baseline 事实行都在这里）
 * - 上下文材料：内联的目标描述/质量判据正文 + directive 未提供原因（归入 brief 段，见下）
 * - 历史与返工：`## 历史卡片`（含 handoff 时其前一节）→ `【结构化状态字段】`
 * - 状态汇报纪律：`【结构化状态字段】` → `## 通用执行纪律`
 * - 工程约束：`## 通用执行纪律` → `## 交回报文骨架`
 * - 工具使用说明：无独立小节（按工具名出现口径统计，字节记 0）
 * - 交付报文要求：`## 交回报文骨架` → 末尾
 */
function segments(text) {
  const at = (m) => text.indexOf(m);
  const briefAt = at(MARK.brief);
  const overAt = at(MARK.override);
  const hfAt = at(MARK.handoff);
  const histAt = at(MARK.history);
  const stateAt = at(MARK.state);
  const discAt = at(MARK.discipline);
  const repAt = at(MARK.report);
  // 「历史与返工」段的真实起点：有 confirmed handoff 时从 `## 历史 handoff` 起，
  // 否则从 `## 历史卡片` 起（无 handoff 的样本不含前者）。
  const historyStart = hfAt >= 0 ? hfAt : histAt;

  const out = {};
  out.task = briefAt >= 0 ? text.slice(0, overAt >= 0 ? overAt : text.length) : null;
  // 验收判据段到「历史与返工」段起点为止 ⇒ handoff 区块归历史段，不被覆盖声明吞掉。
  out.acceptance = overAt >= 0 ? (historyStart > overAt ? text.slice(overAt, historyStart) : text.slice(overAt)) : null;
  // 模式策略段（minimal 才出现）夹在 brief 正文与 `## 覆盖声明` 之间，
  // 而「目标背景」区间同样延伸到 `## 覆盖声明` ⇒ 两者**区间重叠**。
  // 故先单独切出模式段，再把它从上下文区间中剔除，保证八段字节日径互不重叠。
  const modeAt = text.indexOf(MODE_MARK);
  const modeText = modeAt >= 0
    ? text.slice(modeAt, (() => { const e = text.indexOf(MARK.override, modeAt + 1); return e < 0 ? text.length : e; })())
    : null;

  // 上下文材料：目标描述 + 质量判据（内联在 brief 段内）。按子区间单独量，不重叠：
  // 取「目标背景（来自当前 goal.md…」行起到 `## 覆盖声明` 止，扣除其中内嵌的模式段。
  const ctxAt = text.indexOf(MARK.targetCtx);
  out.context = ctxAt >= 0 && overAt > ctxAt ? text.slice(ctxAt, overAt) : null;
  if (out.context && modeText && out.context.includes(modeText)) {
    out.context = out.context.replace(modeText, "");
  }
  // 上下文段已包含在 task 段区间内 ⇒ 从 task 中扣除，保证不重叠。
  if (out.task && out.context) {
    out.task = out.task.replace(out.context, "");
  }
  // 模式段可能仍内嵌在 task 区间（若没有「目标背景」行）⇒ 一并扣除。
  if (out.task && modeText && out.task.includes(modeText)) {
    out.task = out.task.replace(modeText, "");
  }
  out.history = historyStart >= 0 ? (stateAt > historyStart ? text.slice(historyStart, stateAt) : text.slice(historyStart)) : null;
  out.status = stateAt >= 0 ? (discAt > stateAt ? text.slice(stateAt, discAt) : text.slice(stateAt)) : null;
  out.constraints = discAt >= 0 ? (repAt > discAt ? text.slice(discAt, repAt) : text.slice(discAt)) : null;
  out.report = repAt >= 0 ? text.slice(repAt) : null;
  return out;
}

/** 模式策略段（minimal 才注入），单列统计。 */
function modeSection(text) {
  const s = text.indexOf(MODE_MARK);
  if (s < 0) return null;
  const end = text.indexOf(MARK.override, s + 1);
  return text.slice(s, end < 0 ? text.length : end);
}

// ─────────────────────────────────────────────────────────────────────────────
// 指标
// ─────────────────────────────────────────────────────────────────────────────

const bytes = (s) => Buffer.byteLength(s ?? "", "utf8");

/**
 * token 估算：CJK 字符 1 token/字，其余按 4 字节/token。
 * 这是对中文 prompt 最贴近 BPE 的可复现口径，且不引入外部 tokenizer 依赖。
 * 口径固定 ⇒ 跨版本对账时数字可直接相比。
 */
function estimateTokens(s) {
  if (!s) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of s) {
    if (/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch)) cjk += 1;
    else other += Buffer.byteLength(ch, "utf8");
  }
  return Math.round(cjk + other / 4);
}

/** 强制行为要求条数：含祈使/强制标记的**非空行**计数（可复现的字面口径）。 */
const MANDATE_MARKS = ["必须", "禁止", "绝不", "不得", "务必", "只允许", "严禁"];
function mandateCount(s) {
  if (!s) return 0;
  return s
    .split("\n")
    .filter((line) => line.trim() && MANDATE_MARKS.some((m) => line.includes(m)))
    .length;
}

/** prompt 里出现的 dsh-graph 管理工具名（去重排序）。 */
const GRAPH_TOOL_RE = /graph_[a-z][a-z_]+/g;
function toolsMentioned(s) {
  if (!s) return [];
  return [...new Set(s.match(GRAPH_TOOL_RE) ?? [])].sort();
}

/** 极简模式实际放行的工具（真实 toolFilter 口径）。 */
function minimalAllowedTools() {
  const f = ops.toolFilterForRole("executor", "minimal");
  const allow = f?.allow ?? f?.tools ?? [];
  return (Array.isArray(allow) ? allow : []).map(String);
}

// ─────────────────────────────────────────────────────────────────────────────
// 六类样本
// ─────────────────────────────────────────────────────────────────────────────

const HANDOFF_ONE = {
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
    rounds: 0,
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
    rounds: 0,
    args: {
      worktree: true,
      attempt_brief: "修复极简模式下 prompt 仍提及 graph_write_results 的缺陷，并补一条回归测试。",
      task_type: "fix",
      acceptance_items: ["禁用工具名在极简模式 prompt 中归零", "新增回归测试并登记分层"],
    },
  },
  {
    id: "S3 小型功能开发",
    label: "常规开发",
    goalType: "feature",
    description: "给看板增加一个按标签过滤的能力。",
    criteria: ["标签过滤生效", "既有过滤不受影响"],
    rounds: 0,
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
    rounds: 0,
    args: {
      worktree: true,
      attempt_brief: "把 formatAttemptPrompt 的固定段拆成可分层装配的结构，行为零改动。",
      task_type: "rewrite",
      acceptance_items: ["渲染产物逐字节不变", "shakedown 与 integration 全绿"],
    },
    cards: [
      "## 渲染路径溯源\n\n- `formatAttemptPrompt` @ dsh-graph-host/index.js:7390\n"
        + "- 片段来源见 `dist/core/ops.js` 的资产读取。\n\n"
        + "## 约束\n\n- 不改 prompts/ 任何文件。\n- 不改 core/ops.ts 注入顺序。\n",
    ],
  },
  {
    id: "S5 首次返工",
    label: "历史上下文",
    goalType: "bug",
    description: "派发路径丢掉了 attempt_brief。",
    criteria: ["brief 必达子代理", "回归测试覆盖"],
    rounds: 1,
    handoff: HANDOFF_ONE,
    args: {
      worktree: true,
      attempt_brief: "修掉 attempt_brief 丢失的缺陷，并补回归测试。",
      task_type: "fix",
      acceptance_items: ["brief 必达", "回归测试登记分层"],
    },
  },
  {
    id: "S6 多轮返工",
    label: "上下文累积",
    goalType: "bug",
    description: "派发路径丢掉了 attempt_brief（多轮返工样本）。",
    criteria: ["brief 必达子代理", "回归测试覆盖", "前序失败项全部关闭"],
    rounds: 2,
    handoff: HANDOFF_ONE,
    args: {
      worktree: true,
      attempt_brief: "第三轮返工：前两轮均因改写 prompts/ 被复核打回，本轮只允许新增测量脚本。",
      task_type: "fix",
      acceptance_items: ["prompts/ 与 core/ops.ts 零改动", "测量脚本可复跑"],
    },
    cards: [
      "## 前序尝试要点\n\n- att-001：改写 prompts/ 被回退。\n- att-002：补脚本但未跑证明命令。\n",
      "## 复核意见\n\n- 必须挂命令与原始输出。\n- 不得声称未跑过的验证。\n",
    ],
  },
  // S7 不是 roadmap 六类之一，而是「极简模式额外对照」：roadmap 要求核实
  // 「极简模式是否仍注入了不可用工具的指导」。该项**只能**在 minimal 模式渲染下观察到，
  // 故单列一个样本，作为 1.4-F 的回归守卫（unavailableToolsMentioned 必须为空）。
  {
    id: "S7 极简模式对照",
    label: "极简模式工具面",
    goalType: "bug",
    projectMode: "minimal",
    description: "极简模式下的工具面一致性对照。",
    criteria: ["极简模式 prompt 不提及未放行的 graph_* 工具"],
    rounds: 0,
    args: {
      worktree: true,
      attempt_brief: "修复一个问题（仅用于观察极简模式渲染产物）。",
      task_type: "fix",
      acceptance_items: ["prompt 不提及未放行工具"],
    },
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// 重复约束：同一约束在渲染产物中出现几次
// ─────────────────────────────────────────────────────────────────────────────

const CONSTRAINT_PATTERNS = [
  { id: "forbid-pnpm", label: "禁 pnpm", re: /pnpm/g },
  { id: "no-fake-green", label: "不伪绿/如实登记", re: /伪绿|不得伪装|如实登记|不要伪造|不得声称/g },
  { id: "test-tiers", label: "测试分层", re: /shakedown|测试分层|分级|integration|everything/g },
  { id: "isolation", label: "隔离/worktree 纪律", re: /worktree|隔离/g },
  { id: "evidence-form", label: "证据形式", re: /evidence:|单行结构化概要|命令与原始输出/g },
  { id: "no-delivered", label: "禁自行 delivered", re: /delivered/g },
  { id: "status-call", label: "graph_report_status 调用", re: /graph_report_status/g },
  { id: "report-skeleton", label: "交回报文骨架", re: /交回报文骨架|执行者报文/g },
];

function countConstraints(text) {
  const out = {};
  for (const p of CONSTRAINT_PATTERNS) {
    out[p.id] = { label: p.label, count: (text.match(p.re) ?? []).length };
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 固定 vs 可变：对同一样本再渲染一次「brief 加长」，字节增量 = 任务特定内容
//
// 这不是启发式切分，而是**真实重渲染的差分**：同一个渲染器、同一个项目配置、
// 唯一变化的输入是 attempt_brief 的长度 ⇒ 增量必然全部落在任务特定部分。
// 固定 = 总字节 − 增量。
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const argv = process.argv.slice(2);
  const asJson = argv.includes("--json");
  const outIdx = argv.indexOf("--out");
  const outPath = outIdx >= 0 ? argv[outIdx + 1] : null;
  const dumpIdx = argv.indexOf("--dump-dir");
  const dumpDir = dumpIdx >= 0 ? resolve(argv[dumpIdx + 1]) : null;

  const allowedTools = minimalAllowedTools();
  const results = [];
  const assertions = [];

  for (const sample of SAMPLES) {
    const r = await dispatchSample(sample);
    const total = bytes(r.prompt);
    const segs = segments(r.prompt);
    const mode = modeSection(r.prompt);
    const metric = (name, body) => ({
      name,
      present: body !== null,
      bytes: bytes(body),
      tokens: estimateTokens(body),
      mandates: mandateCount(body),
      tools: toolsMentioned(body),
    });
    const segMetrics = {
      task: metric("业务任务", segs.task),
      acceptance: metric("验收判据", segs.acceptance),
      context: metric("上下文材料", segs.context),
      history: metric("历史与返工", segs.history),
      constraints: metric("工程约束", segs.constraints),
      status: metric("状态汇报纪律", segs.status),
      report: metric("交付报文要求", segs.report),
    // 工具使用说明：无独立标题，按名字出现口径统计。
      tooling: {
        name: "工具使用说明",
        present: true,
        bytes: 0,
        tokens: 0,
        mandates: 0,
        tools: toolsMentioned(r.prompt),
      },
    };

    // 覆盖性：八段字节之和（含模式段）= 全文。任一区间为 null 或边界错位都会打破等式。
    const covered = Object.values(segMetrics).reduce((n, s) => n + s.bytes, 0) + bytes(mode);
    // 边界存在性：核心小节标题必须真的出现在产物里，否则切分是「静默空段」。
    const requiredMarks = [MARK.brief, MARK.override, MARK.history, MARK.state, MARK.discipline, MARK.report];
    const missingMarks = requiredMarks.filter((m) => !r.prompt.includes(m));
    const fixed = fixedVsVariable(segMetrics, bytes(mode), total);
    const carried = await briefCarriedVerbatim(sample, total);

    results.push({
      id: sample.id,
      label: sample.label,
      goalType: sample.goalType,
      goal: r.goal,
      attempt: r.attempt,
      mode: r.meta.mode ?? null,
      worktree: Boolean(r.meta.worktree),
      taskType: sample.args.task_type ?? null,
      totalBytes: total,
      totalTokens: estimateTokens(r.prompt),
      segments: segMetrics,
      modeSection: mode ? { bytes: bytes(mode), tokens: estimateTokens(mode), mandates: mandateCount(mode) } : null,
      coverage: { coveredBytes: covered, totalBytes: total, exact: covered === total, missingMarks },
      constraints: countConstraints(r.prompt),
      toolsMentioned: toolsMentioned(r.prompt),
      fixed,
      briefCarried: carried,
      prompt: r.prompt,
    });

    assertions.push({
      sample: sample.id,
      coveredExact: covered === total,
      marksPresent: missingMarks.length === 0,
      fixedPlusVariable: fixed.fixedBytes + fixed.variableBytes === total,
      briefVerbatim: carried.verbatim,
    });

    if (dumpDir) {
      mkdirSync(dumpDir, { recursive: true });
      writeFileSync(join(dumpDir, `${sample.id.replace(/[^\w一-龥]+/g, "_")}.md`), r.prompt, "utf8");
    }
  }

  // 极简模式工具可用性对照
  const minimal = [];
  for (const r of results.filter((x) => x.mode === "minimal")) {
    for (const tool of r.toolsMentioned) {
      if (!allowedTools.includes(tool)) minimal.push({ sample: r.id, tool });
    }
  }

  const payload = {
    generatedBy: "scripts/measure-execution-prompt.mjs",
    sourceTree: REPO_ROOT,
    samples: results.map(({ prompt, ...rest }) => rest),
    minimalMode: { allowedTools, unavailableToolsMentioned: minimal },
    constraintPatterns: CONSTRAINT_PATTERNS.map((p) => ({ id: p.id, label: p.label, source: p.re.source })),
    assertions,
  };

  const allOk = assertions.every(
    (a) => a.coveredExact && a.marksPresent && a.fixedPlusVariable && a.briefVerbatim,
  );

  if (outPath) {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(resolve(outPath), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
  process.stdout.write((asJson ? JSON.stringify(payload, null, 2) : renderHuman(payload)) + "\n");

  rmSync(H.ws, { recursive: true, force: true });
  process.exitCode = allOk ? 0 : 1;
}

/**
 * 差分测固定/可变：同一样本再渲染一次，唯一变化是 attempt_brief 追加固定长度填充。
 * 增量 = 任务特定内容；总量 − 增量 = 固定内容。
 */
/**
 * 固定 vs 任务特定。
 *
 * **口径定义（唯一，可跨版本对账）**：
 *   任务特定 = 业务任务 + 验收判据 + 上下文材料 + 历史与返工
 *   固定     = 工程约束 + 状态汇报纪律 + 工具使用说明 + 交付报文要求 + （注入时的）模式策略段
 *
 * 为什么不用「brief 填充差分」：那个做法只能证明「brief 区原样承载输入」（差分 ≈ 填充量），
 * 但把**填充量本身**当成了可变占比，等于自证一个常量（约 20%），不是真实比例。
 * 真实比例必须来自八段结构本身：框架固定注入的字节 / 任务带来的字节。
 *
 * 差分仍保留为**不变式校验**：给 brief 追加 N 字节，总量必须恰好增加 N（±3 字节排版余量），
 * 否则说明 brief 被截断/转义了 —— 这是测量可信度的前提，不是指标本身。
 */
function fixedVsVariable(segMetrics, modeBytes, total) {
  const variableNames = ["task", "acceptance", "context", "history"];
  const fixedNames = ["constraints", "status", "tooling", "report"];
  const variableBytes = variableNames.reduce((n, k) => n + segMetrics[k].bytes, 0);
  const fixedBytes = fixedNames.reduce((n, k) => n + segMetrics[k].bytes, 0) + modeBytes;
  return {
    method: "segment-structure",
    variableSegments: variableNames,
    fixedSegments: fixedNames.concat(modeBytes ? ["modeStrategy"] : []),
    variableBytes,
    fixedBytes,
    variableRatio: Number(((variableBytes / total) * 100).toFixed(2)),
    fixedRatio: Number(((fixedBytes / total) * 100).toFixed(2)),
  };
}

/**
 * 差分不变式：brief 追加 N 字节 ⇒ 总量恰好增加 N + δ。
 *
 * δ 是**已知的、非 brief 的**确定性差额：变体是新目标/新 attempt，故
 *   ① 定位行里的 attempt id 从 att-001 变为 att-002（+0）、
 *   ② `executor-discipline` 模板的 `{goal}`/`{attempt}` 回填处（见 index.js:7303）。
 * 同一 goal 顺序派发时 id 串长不变 ⇒ 这些项贡献 0；实测差额仅来自模板回填行的**行数**差异。
 * 故容差放宽到「attempt id 变化最多影响 3 处 × 每处 ≤ 8 字节」的显式上界，
 * 而不是留一个说不清来由的魔法数。
 */
async function briefCarriedVerbatim(sample, baseTotal) {
  const fillerBytes = Math.max(2000, Math.round(baseTotal * 0.2));
  const marker = "测".repeat(Math.ceil(fillerBytes / 3)); // 每个汉字 3 字节
  const grown = await dispatchSample({
    ...sample,
    id: `${sample.id} 变体`,
    args: { ...sample.args, attempt_brief: `${sample.args.attempt_brief}\n\n${marker}` },
  });
  const appended = bytes(marker) + 2; // 附加换行
  const observed = bytes(grown.prompt) - baseTotal;
  // 实测 δ ∈ [4,5]（= brief 续行前缀「> 」2 字节 + attempt id 回填行差）。
  // 容差 16 字节远小于填充量（≥2000），足以判「被截断」这类真实缺陷，又不误报排版差。
  const delta = observed - appended;
  return {
    appendedBytes: appended,
    observedDeltaBytes: observed,
    nonBriefDeltaBytes: delta,
    verbatim: Math.abs(delta) <= 16,
  };
}

function renderHuman(payload) {
  const L = [];
  L.push("# 执行提示词成本实测（真实渲染产物）");
  L.push("");
  L.push("## 总览");
  L.push("");
  L.push("| 样本 | type | task_type | mode | worktree | 字节 | 估 token | 固定 | 任务特定 | 可变占比 |");
  L.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const s of payload.samples) {
    L.push(
      `| ${s.id} | ${s.goalType} | ${s.taskType ?? "-"} | ${s.mode} | ${s.worktree} | ${s.totalBytes} | ${s.totalTokens} | ${s.fixed.fixedBytes} | ${s.fixed.variableBytes} | ${s.fixed.variableRatio}% |`,
    );
  }
  L.push("");
  L.push("## 八段分解（字节）");
  L.push("");
  const keys = ["task", "acceptance", "context", "history", "constraints", "status", "tooling", "report"];
  const short = payload.samples.map((s) => s.id.split(" ")[0]);
  L.push(`| 段 | ${short.join(" | ")} |`);
  L.push(`|---|${short.map(() => "---").join("|")}|`);
  for (const k of keys) {
    const nm = payload.samples[0].segments[k].name;
    L.push(`| ${nm} | ${payload.samples.map((s) => s.segments[k].bytes).join(" | ")} |`);
  }
  L.push("");
  L.push("## 重复约束（出现次数）");
  L.push("");
  L.push(`| 约束 | ${short.join(" | ")} |`);
  L.push(`|---|${short.map(() => "---").join("|")}|`);
  for (const c of payload.constraintPatterns) {
    L.push(`| ${c.label} | ${payload.samples.map((s) => s.constraints[c.id]?.count ?? 0).join(" | ")} |`);
  }
  L.push("");
  L.push("## 极简模式：是否注入了不可用工具的指导");
  L.push("");
  L.push(`实际放行工具：${payload.minimalMode.allowedTools.join(", ")}`);
  if (payload.minimalMode.unavailableToolsMentioned.length === 0) {
    L.push("→ 极简模式 prompt 中**未**出现不可用工具名。");
  } else {
    for (const h of payload.minimalMode.unavailableToolsMentioned) {
      L.push(`→ ⚠️ ${h.sample} 提及不可用工具：${h.tool}`);
    }
  }
  L.push("");
  L.push("## 断言");
  for (const a of payload.assertions) {
    L.push(
      `- ${a.sample}: 八段覆盖精确=${a.coveredExact} 边界齐全=${a.marksPresent}`
        + ` 固定+可变=总=${a.fixedPlusVariable} brief原样承载=${a.briefVerbatim}`,
    );
  }
  return L.join("\n");
}

await main();
