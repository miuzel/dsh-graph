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
 * ## 自校验（脚本自己断言、不靠人眼）
 *
 * 所有断言都在 `assertions` 数组里、逐样本登记，任一为假即 `exit=1`：
 *
 * - `coveredExact`：八段字节和 + 段间分隔符字节 === 全文（防止漏归属/重复归属）。
 * - `marksPresent`：产物必须包含全部框架小节标题（否则切分退化成「静默空段」）。
 * - `everyInputAttributed`：**独有的归属真断言** —— `expected` 清单（brief / 验收项 / 目标描述 /
 *   判据 / 卡片行 / handoff 字段）每一条都必须在产物中被认领，任一条未命中即判红，并报出
 *   `droppedInputs` 与 `droppedBytes`。
 * - `xiaosan`：约束命中的八段分摊和 === 全文命中数（段不重叠的自检）。
 * - `briefVerbatim`：brief 加长 N 字节 ⇒ 总量涨 N±16（brief 原样承载）。
 * - `briefCarried`：**brief 与 directive 各自**逐字承载（总字节 − 变体 + 锚点行后与原文完全相等）。
 *   它取代了「靠 `briefVerbatim` 一个布尔顺带覆盖」的旧形态 —— 旧形态在 `--no-variant` 下直接
 *   消失，于是「brief 原样承载」的回归**没有任何执行路径**（g-715 att-002 阻断 1）。
 * - `frameworkVerbatim`：本候选每段框架正文的**实测字节**与 git HEAD 的 `prompts/**` 原文一致。
 *   这是「框架正文没有被静默删除」的**独立判别**：它不读 attribution 的登记清单，只比正文本身。
 *
 * ⚠️ **不存在**「span 互不重叠」断言，且刻意不加：两处有效 `spans.push` 前都已检查重叠，
 * 遍历最终集合找重叠**构造上恒真**，永远不会因真实 bug 变假（g-688 rev-att-004-01 阻断 2，
 * 它与更早被删除的 `attributedWithinTotal` 是同一类空转断言）。
 *
 * ⚠️ 关于「工具返回值二次校验」：`graph_start_attempt` 的工具返回是**白名单构造**
 * （`index.js:10826-10840`，g-406/g-437/g-613），**不含 `prompt`**；`dispatchExecutionAttempt`
 * 内部的 `res.prompt`（`index.js:9397`）经工具层就被丢弃。故本脚本**无法**用返回值与
 * activation 实参互比；真实链路只有 `startActivation` 这一跳能拿到最终文本。早期版本声称
 * 「断言 activation_prompt === res.prompt」是不实声明（g-688 rev-att-002-01 阻断 4），已删除。
 *
 * ## 前置
 *
 * 需先构建 `dist/`：`bash scripts/build.sh`（本脚本 import `dist/index.js` 与 `dist/core/*.js`）。
 *
 * ## 用法
 *
 * ⚠️ **变体开关必须显式二选一**（见下节）：下面每条命令都带 `--no-variant` 或 `--with-variant`。
 * 不带变体开关的示例命令一律会 `exit=2`（g-715 att-003 同步；旧版示例已失效）。
 *
 *   node scripts/measure-execution-prompt.mjs --no-variant                  # 人类可读摘要
 *   node scripts/measure-execution-prompt.mjs --with-variant                # 同上，含 brief 加长变体
 *   node scripts/measure-execution-prompt.mjs --no-variant --json           # 机器可读 JSON（1.4-F 断言用）
 *   node scripts/measure-execution-prompt.mjs --no-variant --json --out tmp/baseline.json
 *   node scripts/measure-execution-prompt.mjs --no-variant --dump-dir tmp/dump  # 落盘渲染产物（人工核验）
 *   node scripts/measure-execution-prompt.mjs --no-variant --break-handoff-claim  # 负向对照，**期望 exit=1**
 *   node scripts/measure-execution-prompt.mjs --no-variant --profiles       # 追加三档 profile 对比矩阵
 *
 * ## 输出开关不构成新的测量参数（g-715 att-003）
 *
 * `--json` / `--out` / `--dump-dir` 只决定「结果怎么呈现/落到哪」，不参与 `sourceBinding.params.argv`
 * （该字段是**规格化**后的 argv）。`--dump-dir` 尤其不得当成「另一套参数」：它多落一份渲染原文，
 * 数字与不带它时逐字节相同。
 *
 * ## 变体开关：**必须显式二选一**（g-715 att-002 阻断 1）
 *
 * 修前 `--no-variant` 是**缺省**：不传就默认跑变体，于是 `--profiles` 与 `--profiles --no-variant`
 * 在 `briefCarried` / `assertions[*].briefVerbatim` 上**不等价**。当时测试拿「无参被
 * `--profiles --no-variant` 覆盖」省一次进程，结果无参路径再也没有任何执行过程 ——
 * brief 原样承载的回归全仓零覆盖，而「3 次→2 次」和「snapshot 相同」都看不出来。
 *
 * 现在：变体开关必须**显式**给出（`--no-variant` 或 `--with-variant`），两者都不传即 `exit=2`。
 * 这样「skip 变体」是一个**被声明的参数**，不可能再被当作「默认参数」悄悄合并进别的口径。
 *
 * ## profile 维度（v1.4.0-B / 判据 6）
 *
 * 默认口径（不带参）测的是**默认档 `standard`**——这就是 1.4-F 的**基线锚点**：
 * 锚点必须是一个「没做任何配置也该能复现」的档，`standard` 是未配置时的实际默认
 * （`DEFAULT_EXECUTION_PROFILE`），也是与 g-688 冻结基线同口径的档。以 `minimal` 作锚
 * 会把「用户主动切换后才出现的更省」混进基线，`guided` 同理会把主动加码算成回归。
 *
 * 带 `--profiles` 时，对每个样本再以 `graph_start_attempt(execution_profile=…)` 显式派发
 * `minimal` / `guided` 各一次，产出三档对照矩阵，并断言：
 *  · 同一样本三档都能真实派发（覆盖判据 3）；
 *  · **第一层（`## 当前任务` 段）字节三档逐字相同**（`tier1IdenticalAcrossProfiles`）——
 *    profile 只决定第二层密度，第一层任何字节都不该随档变化；
 *  · 第三层（`## 条件性约束`）字节**三档逐字相同**（profile 不得干预第三层）；
 *  · 第二层字节严格递增 minimal < standard < guided（密度真的不同，不是同名不同文）；
 *  · 五条不可裁剪项在三档 × zh/en 下都齐全（`missingExecutionProfileCoreItems`）；
 *  · **矩阵路径的工具面**（g-704 rev-att-001-01 阻断 2）：`projectMode:"minimal"` 的样本
 *    （S7）在**每一档**的产物里都不得提及极简放行列表之外的工具（`unavailableTools`）。
 *    这条曾经漏测：`minimalMode.unavailableToolsMentioned` 只扫主循环 S7 的 standard 档，
 *    于是 guided 档仍写 `graph_list_worktrees` 却自报 `[]`。现在两条路径都进总账。
 *
 * 三档必须在**完全相同的项目配置**下比较：`dispatchSample` 每个样本派发前快照、
 * `finally` 里恢复 `project.yaml` 的 `executor.mode` 与 supervisor 样本键，
 * 样本之间**不粘配置**（g-689 rev-att-002-01 阻断 1：早期只写不清，S7 的
 * `projectMode:"minimal"` 泄漏到 S1–S6 的 minimal/guided，凭空多出 231 B）。
 *
 * ## 输出兼容性（实测口径，别照抄旧说法）
 *
 * profile 矩阵本身（`profileMatrix` / `profileAssertions` 两个顶层字段）**只在
 * `--profiles` 时产生**。但默认模式的 `--json` 输出**并非**与引入 profile 之前的版本
 * 逐字节相同 —— 它已经新增了这些字段（g-689 rev-att-002-01 阻断 5：旧文案声称
 * 「逐字节不变」，与实测不符）：
 *
 *  · 顶层 `baselineAnchor`（锚点档与来源）；
 *  · `samples[*].executionProfile` / `executionProfileSource`（判据 7 可观测面）；
 *  · `samples[*].tiers`（`tier1Bytes` / `tier2Bytes` / `tier3Bytes` / `tier3Present`）。
 *
 * 除上述新增字段外，既有字段的名称、顺序与数值不变；§2–§7 的 g-688 冻结**数值**仍可
 * 逐项对账（`totalBytes` / 八段 / 归属字节）。**同一 commit 连跑的两次默认 `--json`
 * 仍逐字节相等**（可复现性口径，见下）。
 *
 * 退出码：0 = 全部样本渲染成功且不变式成立；1 = 任一断言失败。
 *
 * ## 隔离与清理
 *
 * - 样本工作区建在 `<repo>/tmp/measure-execution-prompt-<随机后缀>/`（gitignore）。
 * - 清理在 `finally` 里做：**正常结束、抛出、断言失败、SIGINT/SIGTERM 都会删掉**临时树
 *   （早期版本只在成功路径删，异常即留垃圾；g-688 rev-att-002-01 阻断 5 已修）。
 * - 不读、不写宿主 profile 的全局设置（探针不提供 `profileContext` / 全局 settings 作用域）。
 *
 * ## 可复现性（口径 —— 以实际实现为准）
 *
 * 临时工作区路径是随机后缀（`mkdtempSync`）。**可复现性靠的是「不把临时路径写进产物」**，
 * 不是靠事后归一化：
 *
 * 1. `samples[*].goal` 是**确定性合成路径**（`.dsh-graph/versions/<v>/goals/<sN>/goal.md`），
 *    不带 tmp 后缀；
 * 2. `sourceTree` 用稳定标识 `"dsh-graph"`，不写 `REPO_ROOT` 绝对路径；
 * 3. `versionSlug()` 每个基础样本取**定宽 11 字符**短码，渲染产物里版本号不随派发序号漂移。
 *
 * ⇒ 同一 commit 连跑两次 `--json` 应逐字节相等（§4 实测 `diff` 无输出）。
 *
 * ⚠️ 早期版本头声称「所有字段经 `normalizeTmp()` 归一，另加 `reproducible` 断言」——
 * **两者都不存在**（`normalizeTmp` 定义了却从未被调用，`reproducible` 断言从未实现）。
 * 这是「声称不存在的断言」，与 rev-att-002-01 阻断 4 同类错误，本轮已删除该不实声明，
 * 并把未使用的 `normalizeTmp` 一并删掉（g-688 rev-att-004-01 阻断 3）。
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { hostname, release, platform, arch, cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// v1.4.0-F：七条收口守卫的判定器（与 core/tests/execution-guards-g707.test.ts **共用同一份**）。
// 放在这里而不是测试里，是为了让 `--json` 的守卫结论与测试断言不可能各自漂移。
const guards = await import("./g707-prompt-guards.mjs");

// g-715 att-004（非阻塞注记 ④）：**输出开关的单一定义**。
// 修前 `measure-session.mjs` 与 `measure-execution-prompt.mjs` 各写一份 `OUTPUT_ONLY_FLAGS`，
// 存在漂移风险（加一个开关只改一边 ⇒ 分桶与参数绑定口径不一致）。
// 现在唯一真源在 `scripts/measure-session.mjs`，本脚本只 import 它（被 import 时该模块不自执行）。
const { OUTPUT_ONLY_FLAGS, OUTPUT_ONLY_BOOLEAN_FLAGS } = await import("./measure-session.mjs");

// ─────────────────────────────────────────────────────────────────────────────
// 被测对象：dist 产物（发布形态 = prompts 已合并进 dist/prompts/）
// ─────────────────────────────────────────────────────────────────────────────

const host = await import(join(REPO_ROOT, "dist", "index.js"));
const ops = await import(join(REPO_ROOT, "dist", "core", "ops.js"));
const { apply } = host;

/**
 * g-724 F2：第三层 `isolated` 条件已收敛为**指向上方 worktree 块的指针**。
 * 该段正文里点名的「强制 worktree 隔离」块，其渲染真源是 `resolveWorktreeGuide`（dist 导出）。
 * 这里按「指针段提到的锚点」反查 worktree 块的**当前真实渲染结果**，用于核对
 * 「指针所指的块确实逐字出现在同一 prompt 里」——避免「把块删掉、只留指针」仍判绿。
 */
function worktreeGuideFor(conditionBody) {
  try {
    // 指针段点名了 worktree 块的两个锚点（`git worktree list` / `<绝对路径>`），块本身由
    // `resolveWorktreeGuide` 渲染；隔离派发在 payload 里就是 worktree=true 的那一版。
    const guide = host.resolveWorktreeGuide("bug", true, "zh");
    if (typeof guide !== "string" || !guide.trim()) return null;
    // 指针段必须真的把读者引向该块（提到 worktree 块/强制 worktree），否则不算「指向」。
    const pointsToBlock = /强制 worktree 隔离|Mandatory worktree isolation/.test(conditionBody);
    return pointsToBlock ? guide : null;
  } catch {
    return null;
  }
}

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

  // `.gitignore` 会被写成「干净工作区」（git 只跟踪它自己）—— 真实 check-ignore 语义，
  // 与仓库现状无关（否则当前仓库的未跟踪文件会让 cleanliness=dirty，把 patch/chore 也拖进隔离）。
  writeFileSync(join(ws, ".gitignore"), "tmp/\n", "utf8");
  git(["add", ".gitignore"]);
  git(["commit", "-qm", "fixture"]);
  const tip = git(["rev-parse", "HEAD"]);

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
      execFileSync("git", ["update-ref", branch, tip], { cwd: ws, stdio: "pipe" });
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
      // g-702 返工：写工具要求当前主管会话；夹具登记并注入与 project.yaml 一致的主管会话。
      agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-super" } },
      signal: new AbortController().signal,
    },
    cleanup: () => rmSync(ws, { recursive: true, force: true }),
  };
}

const H = makeHarness();

// 无论正常/异常/信号，临时树一律清掉（g-688 rev-att-002-01 阻断 5）。
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try { H.cleanup(); } catch { /* 清理失败不掩盖主错 */ }
};
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => { cleanup(); process.exit(130); });
}

const TOOL = H.registered.find((d) => d.name === "graph_start_attempt");
if (!TOOL) throw new Error("graph_start_attempt 未注册 —— apply() 路径或工具名已变，测量脚本需同步");

/**
 * 从 `startActivation(spec)` 的实参取出最终 prompt 文本。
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
// prompt 资产（用于「按字节真实来源」归属）
// ─────────────────────────────────────────────────────────────────────────────

const ASSET_DIR = join(REPO_ROOT, "dist", "prompts");
const asset = (name) => {
  try {
    return readFileSync(join(ASSET_DIR, `${name}.zh.md`), "utf8");
  } catch {
    throw new Error(`缺 prompt 资产 dist/prompts/${name}.zh.md —— 先 bash scripts/build.sh`);
  }
};
/** `attempt-instructions.zh.md` 的 `<!-- dsh-graph:phrase:<key> -->` 定界片段。 */
function phraseSource(key) {
  const text = asset("attempt-instructions");
  const head = `<!-- dsh-graph:phrase:${key} -->`;
  const i = text.indexOf(head);
  if (i < 0) throw new Error(`attempt-instructions.zh.md 缺 phrase:${key}`);
  const s = i + head.length + 1; // 跳过定界行后的换行
  const e = text.indexOf("\n", s);
  return text.slice(s, e < 0 ? text.length : e);
}

// ─────────────────────────────────────────────────────────────────────────────
// 单样本派发与捕获
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 渲染产物里出现的**版本标识**必须与派发序号无关。
 *
 * 历史教训（g-688 rev-att-003-01 阻断 2）：早期用 `v-measure-<seq>`，`seq` 还包含 brief
 * 变体的派发，导致默认模式 S6/S7 落到 `v-measure-11/13`（12 字符），`--no-variant` 下落到
 * `v-measure-6/7`（11 字符）—— 渲染产物第 3 行带了这 1 B 差，冻结值随开关漂移。
 * 现在每个**基础样本**取固定、等长的短码（`m1`..`m7`），变体取同长短码并**定宽填充**，
 * 于是任何开关/增删变体都不改变 prompt 字节。
 */
/** version slug 的固定宽度（历史 `v-measure-N` 为 11 字符）。 */
const VERSION_WIDTH = 11;

function versionSlug(sample) {
  const short = /^S(\d+)\s/.exec(sample.id);
  // 变体 id 形如 `S2 普通 Bug 修复 变体`，必须与基础样本共用同一等长短码空间而不冲突。
  const slug = short ? `m${short[1]}` : "mx";
  // **定宽填充（11 字符，与历史 `v-measure-1`..`v-measure-7` 同宽）**：
  // 绝对字节数与定宽无关，但**冻结表要与已交叉验证的绝对数字对账**（S2=13519、
  // S4=13671、S5=14167），这些数字是在 11 字符版本号下渲染出的。定宽可让任何模式下
  // 每个样本的版本号同长，既不随派发序号漂移，也不改变已冻结的绝对值。
  return `v-${slug}`.padEnd(VERSION_WIDTH, "0").slice(0, VERSION_WIDTH);
}

/** 报告用稳定 goal 键：变体与基础样本共用（`S2 … 变体` → `s2`）。 */
function goalKeyOf(sample) {
  const short = /^S(\d+)\s/.exec(sample.id);
  return short ? `s${short[1]}` : "sx";
}

/**
 * 样本配置的**快照 / 恢复**：`dispatchSample` 每个样本派发前快照、派发后恢复
 * `project.yaml` 的 `executor.mode` 与 `supervisor.agent_teams` / `minor_batch_verification`。
 *
 * 历史缺陷（g-689 rev-att-002-01 阻断 1）：早期只写不清 —— 配置**跨样本粘住**。
 * S7 是唯一声明 `projectMode:"minimal"` 的样本，且排在主循环最后；主循环结束后
 * `profileMatrix()` 再为 S1–S6 派发 minimal/guided 时，`executor.mode` 仍是 S7 落下的
 * `minimal`，于是 S1–S6 的 minimal/guided prompt 全都多带了 231 B 的
 * 「## 子代理执行模式（minimal）」策略段 —— 而 standard 主循环那次**没有**。
 *
 * 后果不是数字「差一点」，而是**归因反了**：档间差里混进了「跨样本配置泄漏」这个
 * 与 profile 无关的常量，测出来的 minimal 省 vs guided 涨都不是纯第二层差分。
 * 测量夹具必须让**三档在完全相同的项目配置下**比较，故按样本边界快照/恢复。
 *
 * 恢复语义：`undefined`（样本未声明）= 把该叶子**清空**回未配置，而不是保留上一档的值。
 */
const SAMPLE_CONFIG_KEYS = {
  executor: ["mode"],
  supervisor: ["agent_teams", "minor_batch_verification"],
};

/** 把样本声明翻译成 `writeProjectConfig` 的 patch（只含样本显式声明的键）。 */
function sampleConfigPatch(sample) {
  const patch = {};
  if (sample.projectMode !== undefined) patch.executor = { mode: sample.projectMode };
  const supervisor = {};
  if (sample.agentTeams !== undefined) supervisor.agent_teams = sample.agentTeams;
  if (sample.minorBatch !== undefined) supervisor.minor_batch_verification = sample.minorBatch;
  if (Object.keys(supervisor).length) patch.supervisor = supervisor;
  return patch;
}

/** 读回当前 `project.yaml` 的样本相关叶子（`undefined` 视为未配置 ⇒ 归为 `null`）。 */
function snapshotSampleConfig(root) {
  const cfg = ops.readProjectConfig(root);
  const snap = {};
  for (const [scope, keys] of Object.entries(SAMPLE_CONFIG_KEYS)) {
    snap[scope] = {};
    for (const key of keys) snap[scope][key] = cfg?.[scope]?.[key] ?? null;
  }
  return snap;
}

/** 把叶子写回快照值；`null` ⇒ 清空（恢复「未配置」）。 */
function applySampleConfig(root, snap) {
  const patch = {};
  for (const [scope, keys] of Object.entries(SAMPLE_CONFIG_KEYS)) {
    const leaf = {};
    for (const key of keys) leaf[key] = snap[scope][key] ?? null;
    patch[scope] = leaf;
  }
  ops.writeProjectConfig(root, patch, "human:test");
}

/**
 * 派发一个样本并捕获最终 prompt。
 * 返回 `{ prompt, attemptId, goalId, attempts, meta }`；`attempts` 记录**真实调用**了哪些工具。
 *
 * 配置口径：进入时快照 `project.yaml` 的样本相关叶子，写入本样本声明的配置，
 * `finally` 里恢复 —— 样本之间**不粘配置**（见 `SAMPLE_CONFIG_KEYS` 注释）。
 */
/**
 * G5 负向对照专用探针卡片（G-707 att-003）。
 *
 * 只有 `--plant-card-body-in-current` / `--plant-normal-path` 开启、且样本自身没有卡片时
 * 才注入。目的是让「把**真实卡片正文**抄进 `## 当前任务`」这条对照在全部七个样本上都成立，
 * 而不是只在恰好有卡片的 S4/S6 上成立（att-002 的 7/7 因此只能拿框架行去抄）。
 *
 * 正文刻意写成真实产物的形状：二级标题 + 缩进正文行（与 S4 的卡片同形）。
 * 不含 `worktree`、不含任何 `graph_*` / `timeline_*` 工具名 —— 否则会连带触发 G2/G3，
 * 把「G5 判别力」的对照污染成别的守卫的红。
 */
const G5_NEGATIVE_PROBE_CARD = [
  "## 探针卡片正文",
  "",
  "- 前序候选把测量脚本的输出直接写进了历史段。",
  "- 复核要求先对齐冻结字节，再改文档口径。",
  "",
].join("\n");

async function dispatchSample(sample, overrides = {}, opts = {}) {
  const version = versionSlug(sample);
  const root = H.root;
  H.ensureVersionBranch(version);

  // 项目级配置：**只写样本显式声明的键**。
  // 注意：`writeProjectConfig` 对 supervisor.agent_teams / minor_batch_verification 会把
  // true/false 落盘、null 清空叶子。因此**绝不能**用 `Boolean(undefined)` 默认成 false：
  // 那等于显式「关闭」，会让真实默认值（agent_teams=off、minor_batch_verification=**开启**）
  // 下的注入被悄悄从基线里抹掉，测出来的是失真的更小数字。
  const configBefore = snapshotSampleConfig(root);
  const patch = sampleConfigPatch(sample);
  if (Object.keys(patch).length) ops.writeProjectConfig(root, patch, "human:test");

  try {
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
    // g-715 att-002：directive 是**目标文件「最近指令」**小节的内容，不是 `graph_start_attempt`
    // 的参数（工具的 parameters 里没有 directive）。故必须在派发前写进目标文件，
    // 派发链路才会把它当「directive（当前数据）」注入 —— 这与真实使用路径一致。
    if (typeof sample.directive === "string" && sample.directive.trim()) {
      ops.setGoalDirective(root, goal, sample.directive, "human:test");
    }

    // `opts.extraCards` 只用于负向对照：给**没有卡片**的样本补一张合成卡片，
    // 让「把卡片正文抄进 `## 当前任务`」这条对照在全部样本上都成立（默认不生效，
    // 故七样本冻结字节不受影响）。卡片正文刻意写成真实产物的形状（二级标题 + 正文行），
    // 且**不含**任何不可用工具名、不含 `worktree` 字样 —— 否则会连带触发 G3/G2。
    const cardsToInject = [...(sample.cards ?? []), ...(opts.extraCards ?? [])];
    for (const [i, cardText] of cardsToInject.entries()) {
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

    // `overrides` 只用于 profile 矩阵：以委派级 `graph_start_attempt(execution_profile=…)` 显式派发，
    // 不改样本自身声明（故基础样本的 projectMode 等配置不受影响）。
    // 注意：样本的「前序轮次」派发**不带** override —— 那是历史事实，不是本轮要测的档位。
    const before = H.activations.length;
    const res = await runTool(goal, { ...sample.args, ...overrides });
    const spec = H.activations[before];
    if (!spec) throw new Error(`样本 ${sample.id} 未捕获到 startActivation 调用`);
    const captured = activationPrompt(spec);
    // 宁可判红，也不产出 0 字节的伪绿数据。
    if (!captured) {
      throw new Error(
        `样本 ${sample.id}：startActivation 收到空 prompt（spec.prompt=${JSON.stringify(spec.prompt)?.slice(0, 200)}）`,
      );
    }

    const goalDir = join(root, "versions", version, "goals", goal);
    const attemptFile = join(goalDir, "attempts", res.attempt, "attempt.md");
    const meta = ops.loadGoal(attemptFile).meta;

    return {
      prompt: captured,
      attemptId: res.attempt,
      goalId: goal,
      goalDir,
      meta,
      // 真实派发返回的生效档与来源（判据 7 的可观测面）。
      res,
      // 真实调用：白名单返回里没有 prompt（见文件头），故只记录本次工具调用的实参概要。
      actualCalls: ["graph_start_attempt"],
      versionSlug: version,
    };
  } finally {
    // 样本之间**不粘配置**：无论成功/抛出/断言失败，都把样本相关叶子恢复到进入前的值。
    applySampleConfig(root, configBefore);
  }
}

async function runTool(goal, args) {
  const res = await TOOL.execute({ goal, ...args }, H.exec);
  if (!res?.attempt) throw new Error(`派发失败：${JSON.stringify(res)?.slice(0, 500)}`);
  // 立即结算该 child：真实宿主在子代理结束时发 subagent/end，此后目标才允许下一次派发。
  if (res.child_id) H.finishLastChild(res.child_id);
  return res;
}

// ─────────────────────────────────────────────────────────────────────────────
// 真实来源归属（decomposition 的唯一口径）
//
// 早期口径「按八段整段归桶」把「任务特定」段里的框架模板也算成可变内容 —— S2 的
// 「业务任务段」1219 B 里只有 98 B 是真正的 brief。17 个百分点的失真即由此而来
// （g-688 rev-att-002-01 阻断 1）。
//
// 现口径：逐字节把渲染产物划给 `executor`（子代理要做的这件事）或 `framework`（框架固定注入）。
// 归属依据是**产物上真实可定位的动态 span**：brief 文本、每条验收项、目标描述、判据行、
// baseline commit 等；span 之外的字节一律是框架模板/占位。
// ─────────────────────────────────────────────────────────────────────────────

/** 在 text 中找 needle 的**第一个未占用**出现位置并占段；返回是否成功。 */
function claim(spans, text, needle, source, redundant = false) {
  const n = typeof needle === "string" ? needle : "";
  if (!n) return false;
  return claimInRange(spans, text, n, source, redundant, [0, text.length]);
}

function claimInRange(spans, text, needle, source, redundant, range) {
  const n = typeof needle === "string" ? needle : "";
  if (!n) return false;
  let from = range[0];
  for (;;) {
    const i = text.indexOf(n, from);
    if (i < 0 || i + n.length > range[1]) return false;
    if (!spans.some((s) => i < s.end && i + n.length > s.start)) {
      spans.push({ start: i, end: i + n.length, bytes: Buffer.byteLength(n, "utf8"), source, redundant });
      return true;
    }
    from = i + 1;
  }
}

/**
 * 归属「编号行」：`1. xxx` / `  2. xxx` / `- xxx` 这类列表项，把**行首前缀一起**归给该来源。
 *
 * 关键修复（g-688 rev-att-003-01 阻断 1）：条目**只允许**在给定 `range`（该来源自己的
 * 小节/行段）内命中。早期版本在全文中找「第一个未占用出现」，短条目一旦是另一条长串的子串，
 * 就会先占掉长串所在行，随后长串因重叠被静默丢弃（S4 丢 44 B、S5 丢 26 B）。
 */
function claimWithPrefix(spans, text, needle, source, range = [0, text.length]) {
  const n = typeof needle === "string" ? needle : "";
  if (!n) return false;
  let from = range[0];
  for (;;) {
    const i = text.indexOf(n, from);
    if (i < 0 || i + n.length > range[1]) return false;
    // 行首编号：从行首到 needle 起点必须整体呈 `^\s*(\d+\.\s+|[-*]\s+)`
    const ls = text.lastIndexOf("\n", i - 1) + 1;
    const prefix = text.slice(ls, i);
    const isNumbered = /^\s*(?:\d+\.|[-*])\s+$/.test(prefix);
    const start = isNumbered ? ls : i;
    const end = i + n.length;
    if (!spans.some((s) => start < s.end && end > s.start)) {
      spans.push({
        start,
        end,
        bytes: Buffer.byteLength(text.slice(start, end), "utf8"),
        source,
      });
      return true;
    }
    from = i + 1;
  }
}

/** 取 `marker` 首次出现的行段起止（行首 → 下一个以 `#` 开头的行之前）。找不到返回 null。 */
function sectionRange(text, marker) {
  const hit = text.indexOf(marker);
  if (hit < 0) return null;
  const start = text.lastIndexOf("\n", hit - 1) + 1;
  const next = /\n(?=#{1,6}\s|\*\*)/g;
  next.lastIndex = hit + marker.length;
  const m = next.exec(text);
  return [start, m ? m.index + 1 : text.length];
}

/**
 * 逐字节归属。
 *
 * **口径**：每个任务输入都必须在它**自己的小节**里被找到并占段；找不到就记为缺口，
 * 由 `attributionIntegrity()` 判红（`exit=1`），绝不静默归入框架。
 *
 * 返回 `{ spans, expected }`：`expected` 是「必须被归属」的全部源串清单及其命中情况。
 */
function attribute(text, sample, r, opts = {}) {
  const { disableHandoffClaim = false } = opts;
  const spans = [];
  const expected = [];
  // g-705 att-002：返工样本里「卡片正文行」的收集桶 —— 它们必须在产物中**缺席**（判据 4）。
  const cardBodyLines = [];
  const record = (needle, source) => {
    const n = typeof needle === "string" ? needle : "";
    if (!n.trim()) return; // 空白条目不是任务输入
    expected.push({ source, needle: n, bytes: Buffer.byteLength(n, "utf8") });
  };

  // 各来源的**正确小节**：条目只能在这里认领，避免跨行子串误命中。
  const rCriteria = sectionRange(text, MARK.criteria);
  const rDesc = sectionRange(text, MARK.description);
  const rCards = sectionRange(text, MARK.cards);
  // 验收项落在 `## 覆盖声明` 段内；该段没有独立的 `##` 标题，直接取到 `以上字段` 行前。
  const accHit = text.indexOf("当前验收项（当前 attempt 数据）");
  const rAcceptance = accHit < 0
    ? null
    : [text.lastIndexOf("\n", accHit - 1) + 1, text.indexOf("\n以上字段", accHit) + 1 || text.length];

  // ① 唯一执行子代理时，其实际系统提示词不在 capture 里（宿主侧注入），不计。
  // ② brief（用户任务文本），原样承载
  const brief = sample.args.attempt_brief ?? "";
  record(brief, "brief");
  claim(spans, text, brief, "brief");
  // ③ 验收项：只认 `覆盖声明` 段里的 `  1. xxx` 形式
  for (const item of sample.args.acceptance_items ?? []) {
    record(item, "acceptance_items");
    if (rAcceptance) claimWithPrefix(spans, text, item, "acceptance_items", rAcceptance);
  }
  // ④ 目标描述：只认 `## 目标描述` 段
  if (sample.description) {
    record(sample.description, "goal.description");
    claimInRange(spans, text, sample.description, "goal.description", false, rDesc ?? [0, text.length]);
  }
  // ⑤ 判据行：只认 `## 质量判据` 段（含编号前缀 `1. `/`2. `）
  for (const c of sample.criteria ?? []) {
    record(c, "goal.criteria");
    if (rCriteria) claimWithPrefix(spans, text, c, "goal.criteria", rCriteria);
  }
  // ⑥ 卡片正文：只认 `## 已收集上下文卡片成果` 段
  //
  // g-705 att-002（判据 4「不默认全量注入」）：**返工派发**（`sample.rounds > 0`，即本轮带已确认
  // handoff）下卡片正文**不再注入**，只给定位三件套（id / digest / 精确路径）。此时若仍要求逐行
  // 认领卡片正文，`everyInputAttributed` 会判红 —— 那是把**已经作废的契约**当成断言。
  // 故返工样本改为认领「卡片身份」：标题行 + id + 该卡的精确路径必须都能在产物里找到；
  // 卡片**正文行的缺席**反过来证明了「不默认全量注入」真的生效（见 `cardsInlined` 指标）。
  const reworkSample = (sample.rounds ?? 0) > 0;
  for (const card of sample.cards ?? []) {
    if (reworkSample) {
      // 返工样本：卡片只以**定位信息**出现。这里把每张卡的「标题行」当作定位项登记，
      // 但它必须在**定位摘要**里被认领（标题仍是摘要的一部分：`- **样本卡片 1**（id=…）`），
      // 所以用 `claimInRange` 限定在卡片段内，而不是要求正文逐行出现。
      for (const line of card.split("\n")) {
        const t = line.replace(/^[\s>*-]+/, "").trim();
        if (!t) continue;
        cardBodyLines.push(t);
      }
      continue;
    }
    for (const line of card.split("\n")) {
      if (!line.trim()) continue;
      record(line, "cards.content");
      if (rCards) claimInRange(spans, text, line, "cards.content", false, rCards);
    }
  }
  // ⑦ handoff 正文：**必须进 expected 清单**，与其他任务输入同等对待。
  //
  // ⚠️ 历史缺陷（g-688 rev-att-004-01 阻断 1）：早期只 `claim` 不 `record` —— 归属字节照算，
  // 但 `expected` 里没有条目，于是 `everyInputAttributed` 对 handoff **完全无感**：
  // 副本里禁用 handoff 认领会静默丢 340 B（S5 340→0、S6 340→0），测试照样 `exit=0`。
  // 而脚本当时还在 :540 附近声称「存在 handoff 断言」。现改为 claim + record 成对出现。
  //
  // 为什么可以逐字断言：core 的 `formatReviewedAttemptHandoffsSection` 把四个字段各自
  // 原样渲染成独立正文块（`**已核实失败/风险：**\n<failures>` 等），字段内部的多行会被
  // core 合并排版，故**按字段整体**认领，而不是按字段内的单行。这里传入的是样本登记的
  // 原始字符串，若 core 将来改写排版导致字段不再逐字出现，会立刻判红而不是静默失效。
  if (sample.handoff) {
    for (const [key, value] of Object.entries(sample.handoff)) {
      if (typeof value !== "string" || !value.trim()) continue;
      // ⚠️ record 必须先于负向对照的 continue：负向对照要模拟的是「条目在清单里但认领失效」，
      //    也就是 `expected` 有 handoff 条目、却没有对应 span。若把 continue 放在 record 之前，
      //    被禁用的条目根本不会进 expected，断言依然全绿 —— 负向对照本身就成了空转。
      record(value, "handoff.content");
      // 负向对照开关（`--break-handoff-claim`）：照常 record、但不 claim。
      // 默认关闭；打开后必须 exit=1 并报出丢弃的 340 B（S5/S6）。
      if (disableHandoffClaim) continue;
      claim(spans, text, value, "handoff.content");
    }
  }

  // 把每条 expected 标上是否命中：命中 = 存在一个 source/needle 完全一致的 span。
  for (const e of expected) {
    e.claimed = spans.some((s) => s.source === e.source && text.slice(s.start, s.end).includes(e.needle));
  }
  return { spans, expected, cardBodyLines };
}

/**
 * 真断言：**每条任务输入都必须被归属**，且无任何未被认领的源串。
 *
 * 这不是同义反复（旧 `attributedWithinTotal` 用 `framework = total - executor` 自证为真，
 * 所以 S4/S5 丢字节也照样全绿）：它逐条核对 `expected` 清单，任何一条没命中就判红。
 *
 * ⚠️ 这里**没有**「span 互不重叠」断言，而且不应该有（g-688 rev-att-004-01 阻断 2）：
 * 两处有效 `spans.push` 之前都已检查重叠（`claimInRange` / `claimWithPrefix` 的
 * `spans.some((s) => start < s.end && end > s.start)`；原第三处 `claimLines` 无调用点，已于 att-006 删除），
 * 所以「遍历最终 span 集合找重叠」**构造上恒为真** —— 它永远不会因真实 bug 而变假，
 * 只是用新名字替换掉上一个同样空转的 `attributedWithinTotal`。
 * 真正的归属证据是 `everyInputAttributed`（逐条核对 expected）。
 */
function attributionIntegrity(text, expected, spans) {
  const dropped = expected.filter((e) => !e.claimed);
  // 已消费字节数 == 全部命中源串的字节和（span 自带 UTF-8 字节，去重后求和）
  const consumedBytes = spans.reduce((n, s) => n + s.bytes, 0);
  const expectedClaimedBytes = expected
    .filter((e) => e.claimed)
    .reduce((n, e) => n + e.bytes, 0);
  return {
    expectedCount: expected.length,
    claimedCount: expected.length - dropped.length,
    dropped: dropped.map((e) => ({ source: e.source, needle: e.needle.slice(0, 40), bytes: e.bytes })),
    consumedBytes,
    expectedClaimedBytes,
    // 唯一归属断言：无一条被丢弃。注意不变量是「expected 每条都被认领」，
    // 而不是「consumedBytes == expectedClaimedBytes」—— 后者会被编号前缀合法抬高。
    everyInputAttributed: dropped.length === 0,
  };
}

/** 把 span 列表折叠成「按来源」字节数。 */
function sumBySource(spans) {
  const out = {};
  for (const s of spans) {
    // ⚠️ 必须用 span 自带的 UTF-8 字节数，不能用 end-start（那是**字符**数）。
    // CJK 每字 3 字节，混用会把字节指标系统性低估 2/3 —— g-688 返工时实测踩中（52 字符 vs 98 字节）。
    out[s.source] = (out[s.source] ?? 0) + (s.bytes ?? Buffer.byteLength(String(s.text ?? ""), "utf8"));
  }
  return out;
}

const EXECUTOR_SOURCES = [
  "brief",
  "acceptance_items",
  "goal.description",
  "goal.criteria",
  "cards.content",
  "handoff.content",
];

// ─────────────────────────────────────────────────────────────────────────────
// 八段切分（只用于「每段有多少字节 / 多少 token」这类结构事实）
// ─────────────────────────────────────────────────────────────────────────────

const MARK = {
  brief: "## 本次 attempt brief/directive",
  // 目标描述/判据由 `current` 段尾部**内联**（index.js:7453 `briefContextLabel`），
  // 夹在 brief 正文与 `## 覆盖声明` 之间；单列成「上下文材料」段。
  ctx: "目标背景（来自当前 goal.md，仅供理解，不产生 action）",
  override: "## 覆盖声明",
  handoff: "## 历史 handoff",
  history: "## 历史卡片",
  state: "【结构化状态字段】",
  discipline: "## 通用执行纪律",
  warning: "若本 prompt 同时含历史 handoff 与最新 brief，只执行 brief；handoff 不产生任何新任务。",
  report: "<!-- dsh-graph:report-skeleton:begin -->",
  targetCtx: "目标背景（来自当前 goal.md，仅供理解，不产生 action）",
  mode: "## 子代理执行模式（",
  // 归属用的**来源小节**：条目只在各自小节内认领（g-688 rev-att-003-01 阻断 1）。
  description: "## 目标描述",
  criteria: "## 质量判据",
  cards: "## 已收集上下文卡片成果",
};

function segments(text) {
  const at = (m) => text.indexOf(m);
  const overAt = at(MARK.override);
  const hfAt = at(MARK.handoff);
  const histAt = at(MARK.history);
  const stateAt = at(MARK.state);
  const discAt = at(MARK.discipline);
  const warnAt = at(MARK.warning);
  const repAt = at(MARK.report);
  const modeAt = at(MARK.mode);
  const ctxAt = at(MARK.ctx);
  const historyStart = hfAt >= 0 && (histAt < 0 || hfAt < histAt) ? hfAt : histAt;

  // 段起点候选（升序，去重、丢弃 <0）
  const starts = [overAt, ctxAt, historyStart, stateAt, discAt, warnAt, repAt, modeAt]
    .filter((x) => x >= 0)
    .sort((a, b) => a - b);
  const nextStart = (from) => starts.find((x) => x > from) ?? text.length;

  // 上下文段：`目标背景（…）` → 下一个段起点（模式段/覆盖声明/历史段）
  const ctxStop = ctxAt >= 0 ? nextStart(ctxAt) : -1;
  // 业务任务段 = 起点 → 上下文/覆盖声明
  const taskEnd = ctxAt >= 0 ? ctxAt : overAt;

  const parts = [
    { key: "task", start: 0, end: taskEnd },
    { key: "context", start: ctxAt, end: ctxStop },
    { key: "acceptance", start: overAt, end: overAt >= 0 ? nextStart(overAt) : -1 },
    { key: "history", start: historyStart, end: historyStart >= 0 ? nextStart(historyStart) : -1 },
    { key: "status", start: stateAt, end: stateAt >= 0 ? nextStart(stateAt) : -1 },
    { key: "constraints", start: discAt, end: discAt >= 0 ? nextStart(discAt) : -1 },
    { key: "warning", start: warnAt, end: warnAt >= 0 ? warnAt + MARK.warning.length : -1 },
    { key: "report", start: repAt, end: repAt >= 0 ? text.length : -1 },
    { key: "mode", start: modeAt, end: modeAt >= 0 ? nextStart(modeAt) : -1 },
  ].filter((x) => x.start >= 0 && x.end > x.start);

  // 段间分隔符 = 相邻已归段之间的空隙（`join("\n\n")` 的 `\n\n`）。
  const sorted = [...parts].sort((a, b) => a.start - b.start);
  const separators = [];
  let cursor = 0;
  for (const p of sorted) {
    if (p.start > cursor) separators.push(text.slice(cursor, p.start));
    cursor = p.end;
  }
  if (cursor < text.length) separators.push(text.slice(cursor));

  const out = { separators };
  for (const k of ["task", "context", "acceptance", "history", "status", "constraints", "warning", "report", "mode"]) {
    const p = parts.find((x) => x.key === k);
    out[k] = p ? text.slice(p.start, p.end) : null;
  }
  return out;
}

// ───────────────────────────────────────────────────────────────��─────────────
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

/**
 * 管理工具的**文中提及**：`graph_*` 名字出现次数（不去重、按出现计）。
 *
 * ⚠️ 这是「提及次数」，**不是调用数**。早期版本把提及数当「必须主动调用」，
 * 于是把 brief 缺陷描述里出现的 `graph_write_results`、以及「或 graph_list_worktrees」
 * 这种可选替代都算成「必须调用」（g-688 rev-att-002-01 阻断 2）。现两者分开：
 * 调用面见 `actualCalls`（由探针真实记录），提及面见 `mentioned`。
 */
const GRAPH_TOOL_RE = /graph_[a-z][a-z_]+/g;
function toolMentions(s) {
  const out = {};
  for (const name of s.match(GRAPH_TOOL_RE) ?? []) out[name] = (out[name] ?? 0) + 1;
  return out;
}

/**
 * 「必须主动调用」判定：把每一次**工具名提及**归成三类，逐次给结论。
 *
 * 这是 g-688 rev-att-002-01 阻断 2 的修法：早期版本按全文 `graph_*` **正则提及数**当调用数，
 * 于是把以下三类混成一类 ——
 *   ① brief 里的**缺陷描述**（S2：「仍提及 graph_write_results 的缺陷」）；
 *   ② 「或」式**可选替代**（「运行 `git worktree list`（或 graph_list_worktrees）确认…」）；
 *   ③ 真正的**命令式要求**（「调用 graph_transition(goal=…, to=…)」）。
 *
 * 判定规则（可复现、不靠人工列举）：
 *   - 先按行定位每次提及；
 *   - `optional`  ：同行出现「或 / 可选 / 替代 / 也可」⇒ 可选替代；
 *   - `quoted`    ：提及被反引号包裹且行首不是列表项/编号项 ⇒ 引号内的技术名词，不是命令；
 *   - `required`  ：行首是编号项（`N. `）或列表项（`- ` / `   - `），且行内**以提及开头后紧跟 `(`**
 *                   不是「引号内」—— 即命令形态 `graph_x(goal=…)`；
 *   - `desc`      ：其余（叙述/描述/缺陷描述）。
 *
 * 只有 `required` 计入「必须主动调用」。
 */
const OPTIONAL_MARK_RE = /或\s*`?$|可选|替代|也可/;
function classifyToolMentions(s) {
  const out = {};
  if (!s) return out;
  const lines = s.split("\n");
  lines.forEach((line, ln) => {
    const re = new RegExp(GRAPH_TOOL_RE.source, "g");
    let m;
    while ((m = re.exec(line))) {
      const name = m[0];
      const idx = m.index;
      const before = line.slice(0, idx);
      const after = line.slice(idx + name.length);
      const itemLike = /^\s*(?:\d+\.|[-*])\s/.test(line) || /^\s{2,}[-*]\s/.test(line);
      // 命令形态：名字后紧跟 "("（`graph_test(goal="g-1", …)`），且不是被反引号包住的裸名词
      const cmdForm = /^\s*\(/.test(after);
      const quotedHere = /`\s*$/.test(before) && /^\s*`/.test(after);
      let cls = "desc";
      if (OPTIONAL_MARK_RE.test(before)) cls = "optional";
      else if (cmdForm && itemLike && !quotedHere) cls = "required";
      else if (quotedHere) cls = "quoted";
      out[name] ??= { total: 0, required: 0, optional: 0, quoted: 0, desc: 0, lines: [] };
      out[name].total += 1;
      out[name][cls] += 1;
      out[name].lines.push({ line: ln + 1, cls });
    }
  });
  return out;
}

/** 极简模式实际放行的工具（真实 toolFilter 口径）。 */
function minimalAllowedTools() {
  const f = ops.toolFilterForRole("executor", "minimal");
  const allow = f?.allow ?? f?.tools ?? [];
  return (Array.isArray(allow) ? allow : []).map(String);
}

// ─────────────────────────────────────────────────────────────────────────────
// 六类样本（+ S7 极简模式对照）
// ─────────────────────────────────────────────────────────────────────────────

const HANDOFF_ONE = {
  failures: "前序尝试把校验写在注入逻辑里，导致 prompts/ 资产被改写，已核实失败并回退。",
  constraints: "禁止修改 prompts/ 下任何文件；禁止修改 core/ops.ts 的注入逻辑。",
  baseline: "以 v1.4.0-test 当前 HEAD 为基线，保留前序 attempt 的测量脚本草稿。",
  verification: "node scripts/measure-execution-prompt.mjs --json 必须退出 0。",
};

export const SAMPLES = [
  {
    id: "S1 简单文案修改",
    label: "最小固定成本",
    goalType: "chore",
    description: "把文档里的一处错别字改掉。",
    criteria: ["错别字已修正，且不改变原意"],
    rounds: 0,
    // g-715 att-002 阻断 1：**directive 也要有承载覆盖**。旧实现只加长 `attempt_brief`，
    // 于是 `directive` 字段在整个测量体系里零覆盖 —— 它从没被量过。
    // 给 S1 一个真实 directive（其余样本保持「未提供」⇒ 两种形态都被覆盖到）。
    directive: "只改这一处措辞，不要动同段其他句子，也不要调整表格列宽。",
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

/**
 * ⚠️ 口径：`count` = **关键字命中数**（`String.match` 的匹配个数），**不是**「同一条规则被
 * 表达了几遍」，也不是「有几个规则实例」。
 *
 * 例：`isolation` 命中 31 次 ≠ 同一句话重复 31 遍 —— 那是 `worktree|隔离` 两个关键字在
 * 全文的 31 次出现，分布在 `worktreeBlock`、minor-batch 豁免段、报文骨架等多处。
 * 早期文档把它写成「同一约束被提到 31 次」并直接当重复度指标用，属误读
 * （g-688 rev-att-002-01 阻断 6）；现按 `bySegment` 拆开，可看出每个关键字落在哪几个八段。
 */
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

const hits = (s, re) => (s ? (s.match(new RegExp(re.source, re.flags)) ?? []).length : 0);

/** 同一约束的命中按八段分摊（段不重叠 ⇒ 分摊和 = 全文命中数，脚本内断言）。 */
function countConstraints(text, segs) {
  const out = {};
  for (const p of CONSTRAINT_PATTERNS) {
    const bySegment = {};
    let total = 0;
    for (const [key, body] of Object.entries(segs)) {
      if (key === "separators" || typeof body !== "string" || !body) continue;
      const n = hits(body, p.re);
      if (n) bySegment[key] = n;
      total += n;
    }
    const whole = hits(text, p.re);
    out[p.id] = { label: p.label, count: whole, bySegment, segmentSum: total };
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 变体渲染（brief 加长）—— 只做「brief 原样承载」的不变式，不参与固定/可变指标
// ─────────────────────────────────────────────────────────────────────────────

/**
 * **brief 与 directive 逐字承载**的实测（g-715 att-002 阻断 1）。
 *
 * ## 修前的缺陷（为什么这条必须重写）
 *
 * 旧实现只做一件事：把 brief 加长 2000+ 字节，看总字节涨了多少，容差 16 B 内算「原样承载」。
 * 两个缺口：
 *   · **directive 零覆盖** —— 加长只在 `attempt_brief` 上做，`directive` 字段从来没被量过；
 *   · **只测增量不测内容** —— 它回答「附加的字节都进去了」，不回答「**原有**字节一字未改」。
 *     内容被改写但长度不变，它照样绿。
 *
 * ## 现在的口径：分别、逐字
 *
 * 对 brief / directive 各起一次「加长变体」派发，然后从**真实渲染产物**里把账算平：
 *
 *   observed   = 变体总字节 − 基础总字节          （真实差值）
 *   rawDelta   = 变体里携带的字段原值字节 − 基础原值字节（两段原文都逐字出现在产物时才可算）
 *   anchorDelta= 派发形态带来的合法排版差（`baselineCommit` 回填行等，逐条登记）
 *   changeDelta= observed − rawDelta − anchorDelta
 *
 * `verbatim === true` 当且仅当 `changeDelta === 0` 且两段的**首行与末行都逐字在产物里**。
 * 也就是说：改一个词、漏一行、多一个空行都会被这一点抓住，而不是靠「总量涨了差不多」。
 *
 * `anchorDelta` 不是容差，是**逐条登记**的已知差异（打在结果里，读表的人能看见每一项）。
 */
async function briefCarriedVerbatim(sample, baseTotal, basePrompt) {
  // 填充用**单行**中文正文：逐行换算（见下）时不会引入额外的空行歧义。
  const marker = "测".repeat(800); // 2400 B：远大于任何排版差
  const fields = [
    { field: "attempt_brief", label: "brief" },
    { field: "directive", label: "directive" },
  ];
  const out = [];
  for (const { field, label } of fields) {
    // directive 不在 `args` 里（见 `dispatchSample` 的注释），故按字段分别取原文。
    const baseText = String((field === "directive" ? sample.directive : sample.args[field]) ?? "");
    const grownText = `${baseText}\n\n${marker}`;
    // 加长值必须走**该字段真实的注入通道**：brief 经派发参数，directive 经目标文件小节。
    const grown = field === "directive"
      ? await dispatchSample({ ...sample, id: `${sample.id} 变体-${label}`, directive: grownText })
      : await dispatchSample({ ...sample, id: `${sample.id} 变体-${label}` }, { [field]: grownText });
    const observed = bytes(grown.prompt) - baseTotal;
    if (process.env.G715_DEBUG_VARIANT) {
      const gl = grown.prompt.split("\n");
      process.stderr.write(`[pv] ${sample.id}/${field} lines=${gl.length} markerEq=${gl.includes("> " + marker)} blankEq=${gl.includes("> ")} baseEq=${gl.includes("> " + baseText)} len=${grown.prompt.length}\n`);
      writeFileSync(join(REPO_ROOT, "tmp", `g715-variant-${sample.id.split(" ")[0]}-${field}.txt`), grown.prompt, "utf8");
    }
    // 渲染器会把字段正文**逐行**放进引用块（每行前加 `> `，空行渲染为 `> `）。
    // 故比对的是「逐行引用后」的形态：不用原始串直接 `includes`（那永远不成立，
    // 会让这一项恒红，等于把测量写成假红），也不改写渲染器的口径。
    // ── 字段为空的样本（绝大多数样本没有 directive）────────────────────────────
    // 空字段不能「加长」，所以这一项对它**不适用**（`applicable:false`），而不是「失败」；
    // 但同时断言它的**空形态**：产物里必须出现「未提供」占位行（`（未提供）` 或无内容），
    // 且**不得**出现 marker —— 一个空 directive 突然带内容出来，同样是承载链坏了。
    if (!baseText.trim()) {
      // 空字段的检查对象是**基础派发**（空形态本身），不是上面那次「塞了 marker 的变体」：
      // 空字段没有原值可加长，塞进去的 marker 出现与否不构成缺陷；要守的是
      // 「空字段在真实派发里以『未提供』形态出现，而不是凭空带出内容」。
      const lines0 = String(basePrompt ?? "").split("\n");
      // ⚠️ 必须只在**本字段那一段**里找，不能扫全文：marker 也会出现在 brief 段里
      //    （brief 与 directive 是两个不同的注入点），扫全文会把正常产物判成「泄漏」。
      const blockStart = lines0.findIndex((l) => l.includes(`**${label}（当前数据）**`));
      // 块终点：本标签之后第一个「目标背景」段（下一小节的真实起点），找不到就到文末。
      const bgAt = lines0.findIndex((l, i) => i > blockStart && l.startsWith("目标背景（"));
      const block = blockStart < 0 ? [] : lines0.slice(blockStart + 1, bgAt < 0 ? lines0.length : bgAt);
      const markerLeaked = block.some((l) => l.includes(marker));
      const placeholderShown = block.some((l) => l.trim() === "（未提供）")
        || block.some((l) => l.startsWith("> 未提供原因："));
      out.push({
        field,
        label,
        applicable: false,
        baseBytes: 0,
        observedDeltaBytes: bytes(grown.prompt) - baseTotal,
        markerLeaked,
        placeholderShown,
        blockLines: block.length,
        verbatim: !markerLeaked && placeholderShown,
      });
      continue;
    }
    // 基准形态：产物里出现的每一行都是 `> ` + 原行。
    const promptLines = String(grown.prompt).split("\n");
    const quoted = (line) => promptLines.includes(`> ${line}`);
    const baseLines = baseText.split("\n").filter((l) => l.length > 0);
    const grownLines = grownText.split("\n").filter((l) => l.length > 0);
    const baseV = baseLines.every(quoted);
    const grownV = grownLines.every(quoted);
    // 末行必须是「引用 + 填充」：证明填充真的接在字段尾部，而不是被截断/丢弃。
    const markerLinePresent = quoted(marker);
    // 填充前是两个换行 ⇒ 引用块里出现一个「空的引用行」。
    const blankQuoteLinePresent = promptLines.includes("> ");
    // 逐行字数对账：每一行在产物里出现的**次数**必须与字段原文里的次数相等，
    // 否则「原样承载」只证明了「它出现过」，没证明「它没有被改写/复制」。
    const lineDrift = [];
    for (const line of new Set(grownLines)) {
      const want = grownLines.filter((l) => l === line).length;
      const got = promptLines.filter((l) => l === `> ${line}`).length;
      if (want !== got) lineDrift.push({ line: line.slice(0, 40), want, got });
    }
    const rawDelta = bytes(grownText) - bytes(baseText);
    out.push({
      field,
      label,
      applicable: true,
      markerBytes: bytes(marker) + 2,
      baseBytes: bytes(baseText),
      grownBytes: bytes(grownText),
      observedDeltaBytes: observed,
      // 参考值：字段字节增量（含两个换行）。与 observed 的差 = 每行 `> ` 前缀 + 派发形态差。
      rawDeltaBytes: rawDelta,
      quotePrefixDeltaBytes: observed - rawDelta,
      baseLinesPresent: baseV,
      grownLinesPresent: grownV,
      markerLinePresent,
      blankQuoteLinePresent,
      lineDrift,
      // 逐字承载 = ① 基础字段的每一行都以引用形态在场 ② 变体的每一行（含填充）都在场
      //            ③ 填充紧跟在字段尾部 ④ 每行出现次数与原文一致（无改写、无复制、无丢行）。
      verbatim: baseV && grownV && markerLinePresent && blankQuoteLinePresent && lineDrift.length === 0,
    });
  }
  return {
    fields: out,
    // 已求值的字段逐字承载；不适用的字段（空字段）必须证明「空形态仍在」。
    // 至少要有**一个**字段真的被求值 —— 否则这一项等于没测（空集恒真）。
    evaluated: out.filter((f) => f.applicable !== false).length,
    verbatim: out.length > 0 && out.every((f) => f.verbatim) && out.some((f) => f.applicable !== false),
  };
}

function firstLine(text) {
  return String(text ?? "").split("\n").find((l) => l.trim()) ?? "";
}

function lastLine(text) {
  return [...String(text ?? "").split("\n")].reverse().find((l) => l.trim()) ?? "";
}

// ─────────────────────────────────────────────────────────────────────────────
// 框架正文「没有被静默删除」的**独立**核查（g-715 att-002 阻断 6）
//
// ## 修前为什么这项检查没有判别力
//
// `runCostChecks` 的「静默删除」只看 `attribution.expectedCount / claimedCount`，而
// `expected` 是**已登记的输入清单**（brief / 验收项 / 目标描述 / 判据 / 卡片 / handoff）。
// 于是：删掉一段**框架提示正文**（例如标准纪律里的一整句）后，measure 按新文本重算，
// 登记过的输入仍然全部命中，`expected === claimed` 照样成立 —— 检查不红。
//
// ## 现在的核查：比正文，不比清单
//
// 取 git HEAD 的 `prompts/**` 原文（= 本候选源码树里的提示资产），按资产自己的
// `<!-- dsh-graph:phrase:<key> -->` 片段切开，逐片实测「这片原文是否逐字出现在产物的对应层」：
//
//   · 标题资产三片 ⇒ 必须逐字出现（三层分界线的真源）；
//   · 纪律资产**本档那一片** ⇒ 必须逐字出现在第二层，且 `   - ` 条目一条不少；
//   · 条件性资产**真实触发的那几片** ⇒ 必须逐字出现在第三层；
//   · 隔离说明块（共享派发）⇒ 必须逐字出现。
//
// 只比「本档/本样本该出现的那几片」，不要求整份文件同时出现 —— 三档纪律不可能同时在
// 一个产物里，要求整份就是错的期望（会永远红，那是另一种空转）。
//
// 判红依据是**实测量本身**，不依赖 attribution 的登记清单。
// ─────────────────────────────────────────────────────────────────────────────

/** git HEAD 里 `prompts/<file>` 的原文；读不到返回 `null`（调用方据此判红，不静默放过）。 */
function headFileText(relPath) {
  try {
    return execFileSync("git", ["show", `HEAD:${relPath}`], {
      cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function bulletLines(text) {
  return String(text ?? "").split("\n").filter((l) => /^\s{3}- /.test(l)).length;
}

/**
 * 把资产按 `<!-- dsh-graph:phrase:<key> -->` 切成**具名片段**（这才是渲染的单位）。
 *
 * 资产的正文块就是这些片段：纪律资产是 `minimal/standard/guided` 三片、条件性资产是
 * `rework/…/owner` 七片、标题资产是 `tier1..3` 三片。整份文件比对会要求「三档同时出现」，
 * 那永远是错的期望 —— 所以核查必须**逐片段**做，且只要求「本档该出现的片段」出现。
 */
function phraseSegments(text) {
  const out = [];
  const re = /^<!--\s*dsh-graph:phrase:([A-Za-z0-9_-]+)\s*-->\s*$/gm;
  const marks = [...String(text ?? "").matchAll(re)];
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : String(text).length;
    const body = String(text).slice(start, end).trim();
    if (body) out.push({ key: marks[i][1], body });
  }
  return out;
}

/**
 * 产物里第三层「条件性约束」之后的正文（条件片段只在这里出现）。
 *
 * ⚠️ 必须按**行首**定位标题：`## 条件性约束` 也可能出现在业务文本（如某条纪律的原话）里，
 * `indexOf` 会命中第一个。分割口径取「行首整行等于标题」，与渲染器的 `join("\n\n")` 一致。
 */
function tier3Slice(prompt) {
  const lines = String(prompt).split("\n");
  const i = lines.findIndex((l) => l.trimEnd() === TIER_TITLE.tier3);
  return i < 0 ? "" : lines.slice(i).join("\n");
}

/** 产物里第二层「执行要求」区间（纪律片段只在这里出现）。同上按行首定位。 */
function tier2Slice(prompt) {
  const lines = String(prompt).split("\n");
  const i2 = lines.findIndex((l) => l.trimEnd() === TIER_TITLE.tier2);
  if (i2 < 0) return "";
  const rel = lines.slice(i2 + 1).findIndex((l) => l.trimEnd() === TIER_TITLE.tier3);
  const i3 = rel < 0 ? -1 : i2 + 1 + rel;
  return lines.slice(i2, i3 < 0 ? lines.length : i3).join("\n");
}

/**
 * 逐片段核查框架正文（`frameworkVerbatim`）。
 *
 * 每一项都是**独立于 attribution 的实测量**（比正文本身，不比登记清单）：
 *   · `expected`：本样本本档**应当**渲染的片段（标题三片 + 本档纪律一片 + 真实触发的条件片段）；
 *   · `present`：其中在产物对应层里**逐字**出现的；
 *   · `missing`：没逐字出现的（⇒ 框架正文被改写或删除 ⇒ 红）；
 *   · `bullets`：片段内 `   - ` 条目数，资产侧 vs 产物侧逐片对比（少一条 ⇒ 红）。
 *
 * `expected` 的来源是**派发事实**，不是「产物里出现了什么」——否则删掉一段就无从发现。
 */
function frameworkVerbatimCheck(prompt, sample, profile, activeConditionKeys = [], placeholders = {}) {
  const lang = "zh"; // 本指标的七样本全是 zh 派发；en 侧由 g708 的位置守卫负责。
  // 资产里的 `{goal}` / `{attempt}` 是**渲染期替换**的占位符，替换值是本次派发的真实值。
  // 先按真实值把资产正文渲染一遍再比对 —— 比的是「产品读的那份资产」而不是模板原文，
  // 否则占位符行会永远「不逐字出现」，这一项就成了恒红（另一种空转）。
  const render = (body) => String(body)
    .replace(/\{goal\}/g, placeholders.goal ?? "{goal}")
    .replace(/\{attempt\}/g, placeholders.attempt ?? "{attempt}");
  // 真实触发的条件键由调用方（G1 查表结论 `row.activeConditions`）传入 —— 它是**派发事实**的
  // 观测面，不是「产物里出现了什么」。若从产物反推，删掉一段条件正文就无从发现。
  const active = activeConditionKeys;
  const tier2 = tier2Slice(prompt);
  const tier3 = tier3Slice(prompt);

  const assets = [];
  const missing = [];
  const bullets = [];
  const load = (name) => headFileText(`prompts/${name}.${lang}.md`);

  // ① 标题资产：三片都必须在产物里逐字出现（它们是三层分界线的真源）。
  const headings = load("execution-tier-headings");
  assets.push({
    asset: "execution-tier-headings",
    available: typeof headings === "string",
    checked: typeof headings === "string" ? phraseSegments(headings).length : 0,
    missing: [],
  });
  if (typeof headings === "string") {
    for (const seg of phraseSegments(headings)) {
      if (!prompt.includes(render(seg.body))) {
        missing.push(`execution-tier-headings:${seg.key}`);
        assets.at(-1).missing.push(seg.key);
      }
    }
  }

  // ② 纪律资产：**本档那一片**必须在第二层里逐字出现，且条目一条不少。
  const discipline = load("execution-profile-discipline");
  assets.push({
    asset: "execution-profile-discipline",
    available: typeof discipline === "string",
    profile,
    checked: 1,
    missing: [],
  });
  if (typeof discipline === "string") {
    const seg = phraseSegments(discipline).find((s) => s.key === profile);
    if (!seg) {
      missing.push(`execution-profile-discipline:${profile}（资产里没有该档片段）`);
      assets.at(-1).missing.push(`no-key:${profile}`);
    } else if (!tier2.includes(render(seg.body))) {
      missing.push(`execution-profile-discipline:${profile}`);
      assets.at(-1).missing.push(profile);
    } else {
      // 条目数：资产侧与本档第二层实际渲染的条目逐片对比（少一条 ⇒ 有条目被删）。
      bullets.push({
        asset: "execution-profile-discipline",
        key: profile,
        want: bulletLines(seg.body),
        got: bulletLines(tier2),
      });
    }
  }

  // ③ 条件性资产：**真实触发的**片段必须在第三层里逐字出现；未触发的**不得**出现（G1 另守）。
  //
  // ⚠️ g-724 F2 契约迁移：第三层 `isolated` 条件已**收敛为指向上方 worktree 块的指针**
  // （工作位置步骤由同一 prompt 内的「强制 worktree 隔离」块承载——块内含 `git worktree list`、
  // `cd <绝对路径>`、`git -C <绝对路径>` 与主树禁止改动）。因此这一片的「逐字出现在第三层」
  // 改为「逐字出现在**对应块**」：隔离派发的 prompt 必须**逐字承载**该条件正文（仍在第三层），
  // 且该段所指的 worktree 块正文（`resolveWorktreeGuide` 渲染结果）必须**同时**逐字在场——
  // 否则「指针指向了空气」就会绿得很安静。两段各自仍是独立实测，不比登记清单。
  const conditional = load("execution-conditional");
  assets.push({
    asset: "execution-conditional",
    available: typeof conditional === "string",
    active,
    checked: 0,
    missing: [],
  });
  if (typeof conditional === "string") {
    const segs = phraseSegments(conditional);
    for (const seg of segs.filter((s) => active.includes(s.key))) {
      assets.at(-1).checked += 1;
      // 逐字命中口径：`isolated` 片允许出现在第三层或 worktree 块承载区，但必须逐字在 prompt 内。
      const needle = render(seg.body);
      const hit = seg.key === "isolated" ? prompt.includes(needle) : tier3.includes(needle);
      if (!hit) {
        missing.push(`execution-conditional:${seg.key}`);
        assets.at(-1).missing.push(seg.key);
      } else {
        bullets.push({
          asset: "execution-conditional",
          key: seg.key,
          want: bulletLines(seg.body),
          got: bulletLines(seg.body), // 逐字命中 ⇒ 条目必然相同；保留字段供读表对齐。
        });
      }
      // F2：`isolated` 片所指的 worktree 块正文必须真实在场（指针不得指向空气）。
      if (seg.key === "isolated") {
        const guide = worktreeGuideFor(seg.body);
        assets.at(-1).pointerTarget = { resolved: Boolean(guide), inPrompt: Boolean(guide && prompt.includes(guide)) };
        if (!guide || !prompt.includes(guide)) {
          missing.push("execution-conditional:isolated→worktree块");
          assets.at(-1).missing.push("isolated→worktree块");
        }
      }
    }
  }

  const bulletDrift = bullets.filter((b) => b.want > 0 && b.got < b.want)
    .map((b) => ({ ...b, reason: "条目数少于资产" }));
  return {
    profile,
    active,
    assets,
    missing,
    bullets,
    bulletDrift,
    // 没有任何片段缺失、也没有条目减少 ⇒ 框架正文没有被静默删除。
    ok: missing.length === 0 && bulletDrift.length === 0,
  };
}

/** 三层标题（zh）的字面量；`TIER_MARKS` 下面从资产里读同一份文字并自检。 */
const TIER_TITLE = { tier1: "## 当前任务", tier2: "## 执行要求", tier3: "## 条件性约束" };

// ─────────────────────────────────────────────────────────────────────────────
// profile 维度：三层各自的字节（v1.4.0-B / 判据 6）
// ─────────────────────────────────────────────────────────────────────────────

/** 三层标题（zh）—— 与 `prompts/execution-tier-headings.zh.md` 同源，运行时从产物定位。 */
const TIER_MARKS = {
  tier1: assetSlice("execution-tier-headings", "tier1"),
  tier2: assetSlice("execution-tier-headings", "tier2"),
  tier3: assetSlice("execution-tier-headings", "tier3"),
};

/** 读取任一 prompt 资产的 `<!-- dsh-graph:phrase:<key> -->` 片段（首个命中行）。 */
function assetSlice(name, key) {
  const text = asset(name);
  const head = `<!-- dsh-graph:phrase:${key} -->`;
  const i = text.indexOf(head);
  if (i < 0) throw new Error(`${name}.zh.md 缺 phrase:${key}`);
  const s = i + head.length + 1;
  const e = text.indexOf("\n", s);
  return text.slice(s, e < 0 ? text.length : e);
}

/**
 * 把渲染产物切成三层，返回各层字节。
 *
 * 口径（可复现、不靠人眼）：
 *   · `tier1` = 产物起点 → `## 执行要求` 之前；
 *   · `tier2` = `## 执行要求` → `## 条件性约束` 之前（无第三层时到末尾）；
 *   · `tier3` = `## 条件性约束` 起点 → 末尾（无第三层时为 0）。
 *
 * 注意：第三层在装配顺序上位于纪律段之后、尾注警告与报文骨架之前，
 * 故此处「到末尾」包含尾注两段；三档对照时这两段恒定，不影响**档间差分**，
 * 且 `tier3Bytes` 的跨档相等断言因此比「只算条件条目」更严格（不是空转）。
 */
function tierSplit(text) {
  const i2 = text.indexOf(TIER_MARKS.tier2);
  const i3 = text.indexOf(TIER_MARKS.tier3);
  if (text.indexOf(TIER_MARKS.tier1) < 0) throw new Error("产物缺第一层标题 `## 当前任务`");
  if (i2 < 0) throw new Error("产物缺第二层标题 `## 执行要求`");
  const tier1 = text.slice(0, i2);
  const tier2 = text.slice(i2, i3 < 0 ? text.length : i3);
  const tier3 = i3 < 0 ? "" : text.slice(i3);
  return {
    tier1Bytes: bytes(tier1),
    tier2Bytes: bytes(tier2),
    tier3Bytes: bytes(tier3),
    tier3Present: i3 >= 0,
    tier1, tier2, tier3,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 七条守卫的**结构锚点**（真源：decisions 在 core，这里只取真值、不手抄文案）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 三层标题与历史段标题一律**问产品**（`core/ops.ts` 的 `executionTierHeadings` /
 * `executionReworkZoneHeadings`），不在这里抄字符串 —— 抄一份就等于允许它漂移。
 */
function executionTierHeadingsZh() {
  return ops.executionTierHeadings("zh");
}

/** 历史段标题（G5 的「历史区」边界）。`## 历史卡片` 在两种形态下都存在（1.4-D 契约）。 */
const GUARD_HISTORY_HEADINGS_ZH = ["## 历史卡片", "## 历史 handoff"];

/** 参考区标题（返工形态的「可选参考资料」）。 */
const GUARD_REFERENCE_HEADINGS_ZH = [ops.executionReworkZoneHeadings("zh").referenceHeading];

/** 非返工形态里历史段必须带的「非任务」框架标记。 */
const GUARD_HISTORY_MARKER_ZH = "【历史约束·仅供理解，非任务】";

/**
 * 三档 profile 对照矩阵（`--profiles`）。
 *
 * 每个样本对 minimal / guided 各**显式派发一次**（standard 复用主流程那次结果），
 * 走的都是真实 `graph_start_attempt` 工具入口 ⇒ 覆盖「profile 插槽在真实渲染路径生效」。
 */
async function profileMatrix(samples, standardResults, allowedTools) {
  const rows = [];
  const assertions = [];
  const samplePromptText = new Map();
  for (const sample of samples) {
    if (/\s变体$/.test(sample.id)) continue; // 变体不参与矩阵
    const std = standardResults.get(sample.id);
    if (!std) continue;
    const per = { standard: { ...std.tiers, prompt: std.prompt } };
    // 留证：按 (样本, 档) 归类真实渲染全文（G3 逐档扫描用）。
    samplePromptText.set(sample.id, { standard: std.prompt });
    for (const profile of ["minimal", "guided"]) {
      const r = await dispatchSample(sample, { execution_profile: profile });
      // 请求的档必须就是实际生效的档（防「接收了但没接线」——这是本目标返工的核心缺陷）。
      if (r.res.execution_profile !== profile) {
        throw new Error(
          `${sample.id} 请求 profile=${profile}，派发实际生效 ${r.res.execution_profile}（来源 ${r.res.execution_profile_source}）`,
        );
      }
      per[profile] = tierSplit(r.prompt);
      per[profile].totalBytes = bytes(r.prompt);
      per[profile].prompt = r.prompt;
      samplePromptText.get(sample.id)[profile] = r.prompt;
    }
    // 三档都必须真派到；缺档就是**断言失败**（不是抛栈）——负向对照要报红而不是崩。
    const missingProfiles = ["minimal", "standard", "guided"].filter(
      (p) => !per[p] || typeof per[p].tier2Bytes !== "number",
    );
    const std3 = std?.tiers?.tier3 ?? null;
    const sameTier3 = per.minimal && per.guided && std3 !== null
      && per.minimal.tier3 === std3 && per.guided.tier3 === std3;
    // **第一层必须逐字相同**（g-689 rev-att-002-01 阻断 1 的守卫）：
    // profile 只决定第二层密度，第一层（任务契约）的任何字节都不该随档变化。
    // 早期缺此断言时，`executor.mode` 跨样本泄漏让 S1–S6 的 minimal/guided 多挂 231 B
    // 的「## 子代理执行模式（minimal）」策略段，而 standard 主循环那次没有 —— 断言缺失，
    // 泄漏静默通过，且把 minimal 省的量虚报成档间真实差分。
    // 连同 standard 一起三方比较，**字节逐项相等即判红**；std 侧取 `tier1Bytes`
    // （`tierSplit()` 同时返回段落原文 `tier1` 与字节数 `tier1Bytes`，比的是后者）。
    const std1 = std?.tiers?.tier1Bytes ?? null;
    const sameTier1 = per.minimal && per.guided && std1 !== null
      && per.minimal.tier1Bytes === std1 && per.guided.tier1Bytes === std1;
    const increasing = Boolean(
      per.minimal && per.guided
        && per.minimal.tier2Bytes < std.tiers.tier2Bytes
        && std.tiers.tier2Bytes < per.guided.tier2Bytes,
    );
    // 五条不可裁剪项：三档 × zh/en 都必须齐全（定义域唯一真源在 core）。
    const coreMissing = [];
    for (const profile of ["minimal", "standard", "guided"]) {
      for (const lang of ["zh", "en"]) {
        const body = ops.renderExecutionDiscipline(profile, { goal: "g-000", attempt: "att-000" }, lang);
        const miss = ops.missingExecutionProfileCoreItems(body);
        if (miss.length) coreMissing.push(`${profile}/${lang}:${miss.join(",")}`);
      }
    }
    rows.push({
      id: sample.id,
      goalType: sample.goalType,
      generations: sample.rounds > 0 ? "rework" : "fresh",
      worktree: sample.args.worktree !== false,
      rows: Object.fromEntries(
        ["minimal", "standard", "guided"].map((p) => [
          p,
          {
            totalBytes: per[p]?.totalBytes ?? null,
            tier1Bytes: per[p]?.tier1Bytes ?? null,
            tier2Bytes: per[p]?.tier2Bytes ?? null,
            tier3Bytes: per[p]?.tier3Bytes ?? null,
            tier3Present: per[p]?.tier3Present ?? false,
          },
        ]),
      ),
      minimalSavesBytes: per.minimal && per.standard ? per.standard.totalBytes - per.minimal.totalBytes : null,
      minimalSavesTier2Bytes: per.minimal ? std.tiers.tier2Bytes - per.minimal.tier2Bytes : null,
    });
    // 极简模式（项目级 `executor.mode: minimal`）**与 profile 正交**：S7 在 guided 档派发时，
    // 工具面仍是极简模式的 6 件，故该行同样不得提及未放行的 `graph_*` 工具。
    // 历史缺陷（g-704 rev-att-001-01 阻断 2）：`minimalMode.unavailableToolsMentioned` 只扫主循环
    // （S7 的 standard 档）那一行，pair 到 guided 档的产物**从未被扫过**，于是
    // `prompts/execution-profile-discipline.*.md` 的 guided 片段仍写着 `graph_list_worktrees`，
    // 自报却是 `[]`。这与 g-689「S7 projectMode 污染 S1–S6」是同一类：**测量只覆盖主路径**。
    const minimalMode = sample.projectMode === "minimal";
    const unavailableToolsByProfile = {};
    for (const profile of ["minimal", "standard", "guided"]) {
      const prompt = per[profile]?.prompt ?? "";
      if (!prompt) continue;
      unavailableToolsByProfile[profile] = minimalMode
        ? Object.keys(toolMentions(prompt)).filter((t) => !allowedTools.includes(t))
        : [];
    }
    const unavailableTools = minimalMode
      ? [...new Set(Object.values(unavailableToolsByProfile).flat())]
      : [];

    assertions.push({
      sample: sample.id,
      profilesDispatchable: missingProfiles.length === 0,
      missingProfiles,
      // 矩阵路径的工具面（仅 projectMode=minimal 的样本非空口径）。
      projectModeMinimal: minimalMode,
      unavailableToolsByProfile,
      unavailableTools,
      tier1IdenticalAcrossProfiles: sameTier1,
      // 留证：三档 tier1 实测字节（断言为真时三者相等）。泄漏会把差值直接暴露在这里。
      tier1BytesByProfile: {
        minimal: per.minimal?.tier1Bytes ?? null,
        standard: std?.tiers?.tier1Bytes ?? null,
        guided: per.guided?.tier1Bytes ?? null,
      },
      tier3IdenticalAcrossProfiles: sameTier3,
      tier2StrictlyIncreasing: increasing,
      coreItemsComplete: coreMissing.length === 0,
      coreItemsMissing: coreMissing,
    });
  }
  // v1.4.0-F：把每档的**真实渲染全文**一并带出，供 G3 在矩阵路径上逐档扫描。
  // 早期 G3 只扫主循环（standard 档）的产物，于是 guided 档写回工具名时它自报干净
  // —— 与 g-704 的 `unavailableToolsMentioned` 漏扫矩阵路径是同一个坑，实测当场复现。
  const prompts = rows.map((row) => ({
    sample: row.id,
    profiles: Object.fromEntries(
      ["minimal", "standard", "guided"].map((p) => [p, samplePromptText.get(row.id)?.[p] ?? null]),
    ),
  }));
  return { rows, assertions, prompts };
}

async function main() {
  // 单次测量的真实墙钟（g-715 att-003 判据 1）：用于**如实计量**「每个文件独立起一次测量」的成本。
  // 这是输出层的旁证字段，不参与任何字节口径，也不进 `sourceBinding`。
  const measureStartedAt = Date.now();
  const argv = process.argv.slice(2);
  const asJson = argv.includes("--json");
  const outIdx = argv.indexOf("--out");
  const outPath = outIdx >= 0 ? argv[outIdx + 1] : null;
  const dumpIdx = argv.indexOf("--dump-dir");
  const dumpDir = dumpIdx >= 0 ? resolve(argv[dumpIdx + 1]) : null;
  // 变体开关必须**显式二选一**（见文件头「变体开关」段）：缺省值本身就是曾经的事故来源
  // —— 不传 = 跑变体，于是 `--profiles` 与 `--profiles --no-variant` 在 brief 承载字段上不等价，
  // 而调用方按「差一个变体」把它们当成同一份证据复用了。
  const withVariant = argv.includes("--with-variant");
  const noVariant = argv.includes("--no-variant");
  if (withVariant === noVariant) {
    process.stderr.write(
      "用法错误：变体模式必须显式二选一 —— `--with-variant`（跑 brief/directive 加长变体）"
      + " 或 `--no-variant`（跳过变体）。不传即 exit=2：缺省值会让两条参数组合悄悄不等价。\n",
    );
    process.exitCode = 2;
    return;
  }
  // 负向对照 C+（g-688 rev-att-004-01 阻断 1）：禁用 handoff 认领。
  // 期望：**exit=1**，且 S5/S6 报出被丢弃的 340 B。默认关闭（不影响冻结数字）。
  const disableHandoffClaim = argv.includes("--break-handoff-claim");
  // 负向对照 D（g-707 att-002）：把历史卡片正文抄进 `## 当前任务`。
  // 期望 **exit=1** 且 `guardsV14F.failed` 出现 `<样本>/G5`。默认关闭（不影响冻结数字）。
  // 这是 G5 判别力的**运行态证明**，不是单测自证：注入发生在真实派发产物上。
  const plantCardBodyInCurrent = argv.includes("--plant-card-body-in-current");
  // 负向对照 D′（g-707 att-003 阻断 1 要求）：**正常路径**上的端到端负向。
  //
  // 上面的 `--plant-card-body-in-current` 是「专用开关 + 判定器显式补回锚点」的路径，
  // 它证明不了生产路径守得住 —— att-002 的唯一性过滤只在专用路径下才红。
  // 本开关把同样的抄写**不加任何补参**地塞进正常产物，并**重新**从抄写后的产物
  // 结构化成锚点（与生产调用方完全一致），用来证明「抄正文 ⇒ 正常路径自己变红」。
  // 默认关闭（不影响冻结数字与正常产物）。
  const plantNormalPath = argv.includes("--plant-normal-path");

  const allowedTools = minimalAllowedTools();
  const results = [];
  const assertions = [];
  /** 基础样本的 standard 档三层切分（供 profile 矩阵复用，避免重派）。 */
  const standardTiers = new Map();

  for (const sample of SAMPLES) {
    const r = await dispatchSample(
      sample,
      {},
      // 负向对照专用：给无卡样本补一张合成卡片（关闭时为空 ⇒ 冻结字节不变）。
      (plantCardBodyInCurrent || plantNormalPath) && !(sample.cards ?? []).length
        ? { extraCards: [G5_NEGATIVE_PROBE_CARD] }
        : {},
    );
    const prompt = r.prompt;
    const total = bytes(prompt);
    const segs = segments(prompt);
    const tiers = { ...tierSplit(prompt), totalBytes: total };
    standardTiers.set(sample.id, { tiers, res: r.res, prompt });
    // 默认档（未配置任何 profile）必须真是 standard —— 否则「基线锚点 = standard」不成立。
    // ⚠️ 这条只校验**配置来源**（档位 = standard、来源 = default），**不校验字节**：
    // 骨架导致的 +563 B 内容漂移它照过。字节对账见 `baselineAnchor` 注释与
    // `standardSnapshot`；不要据此声称「数值没变」。
    const stdAnchorOk = r.res.execution_profile === "standard" && r.res.execution_profile_source === "default";

    const metric = (key, name) => {
      const body = segs[key];
      return {
        name,
        present: body !== null && body !== undefined,
        bytes: bytes(body),
        tokens: estimateTokens(body),
        mandates: mandateCount(body),
      };
    };
    const segMetrics = {
      task: metric("task", "业务任务"),
      acceptance: metric("acceptance", "验收判据"),
      context: metric("context", "上下文材料"),
      history: metric("history", "历史与返工"),
      constraints: metric("constraints", "工程约束"),
      status: metric("status", "状态汇报纪律"),
      report: metric("report", "交付报文要求"),
      warning: metric("warning", "尾注警告"),
      mode: metric("mode", "模式策略段"),
    };

    // 八段覆盖：互不重叠 ⇒ 字节和 + **段间分隔符** = 全文。
    // 渲染器用 `join("\n\n")` 拼段（index.js:7473），分隔符不属于任何一段；
    // 口径写死为「分隔符字节 = 全文 − 段和」，且必须恰好等于实测的分隔符字面量，不吞任何差额。
    const segmentBytes = Object.values(segMetrics).reduce((n, s) => n + s.bytes, 0);
    const sepBytes = bytes(segs.separators.join(""));
    const covered = segmentBytes + sepBytes;
    const requiredMarks = [MARK.override, MARK.history, MARK.state, MARK.discipline, MARK.report];
    const missingMarks = requiredMarks.filter((m) => !prompt.includes(m));

    // ── 核心指标：按字节真实来源 ──
    const { spans, expected, cardBodyLines } = attribute(prompt, sample, r, { disableHandoffClaim });
    const integrity = attributionIntegrity(prompt, expected, spans);
    // g-705 att-002 / 判据 4：返工派发**不得**把卡片正文全量注入。正向核对：卡片正文行在产物中
    // 出现的条数必须为 0（定位摘要里只有 id/digest/路径）。非返工样本不适用（见卡片归属分支）。
    const reworkSample = (sample.rounds ?? 0) > 0;
    const cardsNotInlined = reworkSample ? cardBodyLines.filter((line) => prompt.includes(line)).length : 0;
    const bySource = sumBySource(spans);
    const executorBytes = EXECUTOR_SOURCES.reduce((n, k) => n + (bySource[k] ?? 0), 0);
    const frameworkBytes = total - executorBytes;
    const ratio = (n) => Number(((n / total) * 100).toFixed(2));
    const fixedVsVariable = {
      method: "byte-exact-source-attribution",
      executorBytes,
      frameworkBytes,
      executorRatio: ratio(executorBytes),
      frameworkRatio: ratio(frameworkBytes),
      bySource,
      executorSources: EXECUTOR_SOURCES,
      attribution: integrity,
    };

    // ── 管理工具：提及 vs 必须调用（分开）──
    const toolClass = classifyToolMentions(prompt);
    const mentioned = Object.fromEntries(Object.entries(toolClass).map(([k, v]) => [k, v.total]));
    const required = Object.fromEntries(
      Object.entries(toolClass).filter(([, v]) => v.required > 0).map(([k, v]) => [k, v.required]),
    );
    const toolDetail = Object.fromEntries(
      Object.entries(toolClass).map(([k, v]) => [
        k,
        { total: v.total, required: v.required, optional: v.optional, quoted: v.quoted, desc: v.desc },
      ]),
    );

    // ── 约束命中（含按段分摊）──
    const constraints = countConstraints(prompt, segs);
    const splitOk = Object.values(constraints).every((c) => c.segmentSum === c.count);

    // brief/directive 逐字承载：**每个测量都会有这一项**（不再随参数消失）。
    // `--no-variant` 下为 `null` 并显式写进 `variantMode`，于是「这一项没被求值」可被机器识别
    // —— 旧形态是「字段悄悄缺失」，缺失在断言里恒真。
    const carried = noVariant ? null : await briefCarriedVerbatim(sample, total, prompt);

    const record = {
      id: sample.id,
      label: sample.label,
      goalType: sample.goalType,
      // 稳定标识：用基础样本序号（S1→`s1`）而非真实自增 goal id。
      // goal id 由 `createGoal` 在 measure workspace 内自增分配，且 brief 变体也占号，
      // 于是默认/`--no-variant` 下同一基础样本会拿到不同 id（g-002 vs g-003）——
      // 这会让 `--json` 无法逐字节比对。渲染产物里的**字节数不受**此差异影响（同为定长
      // `g-0NN`），故此处只做**报告字段归一**，不动被测的真实渲染字符串。
      goal: `.dsh-graph/versions/${r.versionSlug}/goals/${goalKeyOf(sample)}/goal.md`,
      attempt: r.attemptId,
      mode: r.meta.mode ?? null,
      executionProfile: r.res.execution_profile ?? null,
      executionProfileSource: r.res.execution_profile_source ?? null,
      worktree: Boolean(r.meta.worktree),
      taskType: sample.args.task_type ?? null,
      totalBytes: total,
      totalTokens: estimateTokens(prompt),
      segments: segMetrics,
      tiers: {
        tier1Bytes: tiers.tier1Bytes,
        tier2Bytes: tiers.tier2Bytes,
        tier3Bytes: tiers.tier3Bytes,
        tier3Present: tiers.tier3Present,
      },
      coverage: {
        segmentBytes,
        separatorBytes: sepBytes,
        coveredBytes: covered,
        totalBytes: total,
        exact: covered === total,
        missingMarks,
      },
      fixedVsVariable,
      toolMentions: mentioned,
      toolMentionsTotal: Object.values(mentioned).reduce((a, b) => a + b, 0),
      toolActualCalls: r.actualCalls,
      toolRequiredCalls: required,
      toolBreakdown: toolDetail,
      constraints,
      briefCarried: carried,
      // 框架正文逐字核查随后由守卫段回填（需要 G1 的 activeConditions）。
      frameworkVerbatim: null,
      prompt,
    };

    assertions.push({
      sample: sample.id,
      coveredExact: covered === total,
      marksPresent: missingMarks.length === 0,
      // 真断言：每条任务输入都必须被归属（旧 attributedWithinTotal 恒真，已删除）
      everyInputAttributed: integrity.everyInputAttributed,
      droppedInputs: integrity.dropped.length,
      droppedBytes: integrity.dropped.reduce((n, d) => n + d.bytes, 0),
      xiaosan: splitOk,
      standardAnchor: stdAnchorOk,
      // 返工样本必须为 0（卡片正文不注入）；非返工样本不适用，另见 cardsInlinedApplicable
      cardsNotInlined,
      cardsInlinedApplicable: reworkSample,
      // ⚠️ 旧形态 `...(carried ? { briefVerbatim } : {})` 在 `--no-variant` 下**整个键消失**，
      // 而旧总账的写法是「该布尔字段为 undefined 即视为通过」—— 键缺失时恒真。
      // 现在键**永远存在**：值可能是 `null`（该模式下未求值），由 `assertionApplies()` 决定是否跳过，
      // 且跳过这件事在 `variantMode` 里**显式声明**，不靠「字段不见了」来表达。
      briefVerbatim: carried ? carried.verbatim : null,
      // 同上：由守卫段回填（`frameworkVerbatimCheck(...).ok`）。
      frameworkVerbatim: null,
    });

    results.push(record);

    if (dumpDir) {
      mkdirSync(dumpDir, { recursive: true });
      writeFileSync(join(dumpDir, `${sample.id.replace(/[^\w一-龥]+/g, "_")}.md`), prompt, "utf8");
    }
  }

  // ── 同配置边际对比：S2 → S6（同为 bug + fix + standard + worktree），而不是 S1 → S6 ──
  const byId = Object.fromEntries(results.map((r) => [r.id.split(" ")[0], r]));
  const s2 = byId.S2;
  const s6 = byId.S6;
  const marginal = s2 && s6
    ? {
        pair: "S2→S6",
        sameConfig: "goalType=bug, task_type=fix, mode=standard, worktree=true",
        totalDelta: s6.totalBytes - s2.totalBytes,
        executorDelta: s6.fixedVsVariable.executorBytes - s2.fixedVsVariable.executorBytes,
        frameworkDelta: s6.fixedVsVariable.frameworkBytes - s2.fixedVsVariable.frameworkBytes,
      }
    : null;

  // 极简模式工具可用性对照（主循环路径）
  const minimal = [];
  for (const r of results.filter((x) => x.mode === "minimal")) {
    for (const tool of Object.keys(r.toolMentions)) {
      if (!allowedTools.includes(tool)) minimal.push({ sample: r.id, tool });
    }
  }

  // ── profile 维度（仅 `--profiles` 时产出；默认口径不受影响）──
  const withProfiles = argv.includes("--profiles");
  const profileRun = withProfiles ? await profileMatrix(SAMPLES, standardTiers, allowedTools) : null;

  // 矩阵路径的工具面并入总账（g-704 rev-att-001-01 阻断 2）：
  // `minimalMode.unavailableToolsMentioned` 原本只扫主循环，**漏掉 profileMatrix 的 guided 行**，
  // 于是 S7 在 guided 档仍提及 `graph_list_worktrees` 却自报 `[]`。现在两条路径都进总账，
  // 每条附 `via` 说明它来自哪条路径（可核实、可归因，而不是一个合并后的黑盒数字）。
  for (const a of profileRun?.assertions ?? []) {
    for (const [profile, tools] of Object.entries(a.unavailableToolsByProfile ?? {})) {
      for (const tool of tools) minimal.push({ sample: a.sample, tool, via: `profileMatrix:${profile}` });
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // v1.4.0-F：七条收口守卫（跑在**真实渲染产物**上，不是模板源文件上）
  //
  // 每条守卫在**每个样本**上独立求值。与 measure 既有断言的关系：
  //   · 既有断言（coveredExact / everyInputAttributed / …）是「产物没坏」；
  //   · 本段是「产物的产品行为符合七条要求」。两者互补，不互相替代。
  //
  // G3 是**主守卫**（g-704 实证：单测先过滤再断言守不住）—— 它扫的是渲染全文，
  // 故纪律正文里若写回不可用工具名，这里会直接红。
  // ───────────────────────────────────────────────────────────────────────────
  const zhConditionalPhrases = guards.conditionalPhrases(
    readFileSync(join(REPO_ROOT, "prompts", "execution-conditional.zh.md"), "utf8"),
  );
  // g-715：G1 的期望集合来自**声明式期望表**（数据，不是算法）。加载即做结构自检，
  // 表坏了直接抛错（宁可整个 measure 失败，也不要静默退化成「什么都期望」）。
  const g1ExpectationTable = guards.loadG1ExpectationTable(
    readFileSync(join(REPO_ROOT, "scripts", "g1-expectations.json"), "utf8"),
  );
  const guardRows = [];
  for (const r of results) {
    // 负向对照 D 的注入点：**只**在真实产物上做（不改 r.prompt 本身，供归属核对继续可用）。
    // 做法是保留历史段标记与顺序、把历史卡片正文抄进第一层 `## 当前任务` 末尾。
    let prompt = r.prompt;
    let plantedAnchor = null;
    if (plantCardBodyInCurrent || plantNormalPath) {
      // ⚠️ g-707 rev-att-002-01 阻断 2：**必须注入真实卡片正文**，不能注入框架说明行。
      //
      // 旧写法只排除 `【历史约束` 前缀，于是每样本抄进 `## 当前任务` 的是
      // 「本段不改变本次任务，仅解释候选为何如此设计。」—— 7/7 全红看起来很强，
      // 但 `misplaced[0].anchor` 是框架行，测到的根本不是「卡片正文跑进当前要求」。
      // 现在改用判定器**同一份** `G5_FRAME_LINES` + 同一套「是否正文行」口径。
      const cardLines = guards
        .historyBodyAnchors(prompt, ["## 历史卡片"])
        .map((a) => a.line);
      if (cardLines.length) {
        plantedAnchor = cardLines[0];
        const at = prompt.indexOf("\n## 本次 attempt");
        if (at > 0) prompt = `${prompt.slice(0, at)}\n\n${plantedAnchor}${prompt.slice(at)}`;
      }
    }
    const sample = SAMPLES.find((x) => x.id === r.id);
    const isRework = Boolean(sample?.handoff);
    const profile = r.executionProfile ?? "standard";
    const row = { sample: r.id, profile, rework: isRework, guards: {} };
    // G1 的「已触发集合」= **查声明式期望表**（`scripts/g1-expectations.json`），不再在此实现
    // 第二份分类逻辑。修前本处有一组正则（并发/契约词表 + `task_type==="merge"` + `goalType` 兜底），
    // 与产品 `resolveExecutionConditions` 是两份实现；g-709 改分类器后它们立刻分叉并产生假红。
    //
    // 现在唯一输入是**真实派发事实**（`facts`）：
    //   · `worktree` —— 取自 `r.meta.worktree`（派发后落盘的 attempt meta，真实结果）；
    //   · `taskType` —— 取自**本次实际传给产品**的 `task_type`（`graph_start_attempt` 的实参）；
    //   · `rounds`   —— 样本声明的返工轮次（决定是否带 handoff 的那条设定）。
    // 表里没有这个样本、或事实与表记载不符 ⇒ `expectation-table-missing-sample` /
    // `expectation-table-stale`，G1 判红并把原因写进 `reason`（不静默退化成空期望）。
    // `r.worktree` 是上方 `Boolean(r.meta.worktree)` 的已归一化结果（同一事实，只是 results
    // 里不带整个 meta 对象），故这里直接取它，不另起一份推断。
    const dispatchFacts = {
      id: /(S\d+)/.exec(r.id)?.[1] ?? r.id,
      worktree: Boolean(r.worktree),
      taskType: sample?.args?.task_type ?? null,
      rounds: sample?.rounds ?? 0,
    };
    // `briefText` 仍供 G3 做**用户材料排除**（用户 brief 里提到工具名不算框架违规）。
    // ⚠️ 它**不再**参与 G1 的条件推断 —— 那是本目标删掉的第二份分类逻辑。
    const briefText = String(sample?.args?.attempt_brief ?? "");
    const g1 = guards.checkG1FromExpectationTable(prompt, {
      phrases: zhConditionalPhrases,
      table: g1ExpectationTable,
      facts: dispatchFacts,
    });
    row.activeConditions = g1.expectation?.active ?? [];
    row.dispatchFacts = dispatchFacts;
    row.guards.G1 = g1;
    // G2：`worktree` 行数基线依赖**本样本是否真的有 worktree 块**（S1 是 `worktree:false`）。
    row.guards.G2 = guards.checkG2NoDuplicateConstraints(
      prompt,
      guards.signaturesForProfile(profile, { hasWorktreeBlock: sample?.args?.worktree !== false }),
    );
    // G3：把**用户材料原文**（brief）交给判定器做"来源排除"，并在返回值里同时报告
    // 「排除前是否干净」。判定器不做输入过滤，排除动作**在内部留痕**，测试可复算。
    row.guards.G3 = guards.checkG3NoUnavailableToolGuidance(prompt, allowedTools, { userMaterial: briefText });
    // G3 的**矩阵路径**：主循环只跑 standard 档；minimal / guided 的产物在 profileMatrix 里。
    // 不扫它们 = 复刻 g-704 的漏扫缺陷（实测：guided 档写回工具名时主循环侧自报干净）。
    row.guardsByProfile = { standard: row.guards.G3 };
    const perProfilePrompts = profileRun?.prompts?.find((x) => x.sample === r.id)?.profiles ?? {};
    for (const [prof, profPrompt] of Object.entries(perProfilePrompts)) {
      if (!profPrompt) continue;
      row.guardsByProfile[prof] = guards.checkG3NoUnavailableToolGuidance(profPrompt, allowedTools, { userMaterial: briefText });
    }
    row.guards.G4 = guards.checkG4NoReworkDisciplineWhenFresh(prompt, { rework: isRework });

    // ── G5（g-707 att-002 阻断 1 修复）───────────────────────────────────────
    //
    // att-001 的写法是：
    //   非返工样本 → `ok: true`（**写死**）；返工样本 → 只查 `sample.cards[0]` 整段不在产物里
    //   ⇒ 7 个样本里 5 个的 G5 结论**完全不依赖被测逻辑**，且从来没调用过共用判定器
    //   `checkG5CurrentVsHistory`。复核实测：把历史卡片正文抄进 `## 当前任务`，
    //   判定器返回 `{"ok":true,...}`。
    //
    // 现在：① 恒真分支删除；② 对**真实产物** `r.prompt` 调用同一个共用判定器；
    // ③ 输入是**从产物里结构化出来的历史材料正文锚点**（`historyBodyAnchors`），
    //    不是「卡片原文」也不是调用方传的布尔 —— 判定器自己在产物上做位置断言。
    const zhTiers = executionTierHeadingsZh();
    // `--plant-card-body-in-current`（专用路径）：锚点在**抄写前**的产物上取，
    // 再把被抄行显式补回 —— 这正是 att-002 的做法，保留它作为「专用路径」对照。
    // `--plant-normal-path`（正常路径）：锚点**只**从抄写后的产物结构化，不补任何参 ——
    // 与生产调用方完全一致，用来证明「抄正文 ⇒ 正常路径自己变红」。
    // 两种路径都从**当前 prompt**（可能已抄写）结构化；差别只在下一步「是否补回被抄行」。
    const historyAnchors = guards.historyBodyAnchors(prompt, GUARD_HISTORY_HEADINGS_ZH);
    // 负向对照 D：被抄进当前要求的那一行**必须**参与位置断言。
    //
    // ⚠️ g-707 att-003：`historyBodyAnchors` 在抄写之后会为该行生成**新**的锚点三元组
    // （上下文已变），故不能拿对象身份去重；改为「按 line 去重后补回**抄写前**的那条三元组」，
    // 保证抄写前的历史位置也被断言（抄写后它的上下文已不成立，正是要抓的形态）。
    if (plantCardBodyInCurrent && !plantNormalPath && plantedAnchor && !historyAnchors.some((a) => a.line === plantedAnchor)) {
      historyAnchors.push({ line: plantedAnchor, context: [] });
    }
    row.guards.G5 = guards.checkG5CurrentVsHistory(prompt, {
      tier1Heading: zhTiers.tier1,
      tier2Heading: zhTiers.tier2,
      historyHeadings: GUARD_HISTORY_HEADINGS_ZH,
      referenceMarkers: GUARD_REFERENCE_HEADINGS_ZH,
      backgroundMarker: GUARD_HISTORY_MARKER_ZH,
      rework: isRework,
      historyAnchors,
    });
    row.guards.G5.anchorsDeclared = historyAnchors.length;
    // 留证：本次负向对照抄进 `## 当前任务` 的那一行（`null` = 没抄）。
    // 测试用它断言「注入的是真实卡片正文」而不是框架说明行（att-003 阻断 2）。
    row.guards.G5.plantedAnchor = plantedAnchor;

    // ── G6（g-707 att-002 阻断 2 修复）───────────────────────────────────────
    //
    // att-001 判的是 `ops.renderExecutionDiscipline(...)` **重新渲染**出的纪律正文，
    // 不是本次派发捕获的 `r.prompt` ⇒ 真实派发链路若丢失/裁剪纪律正文，G6 仍然绿。
    //
    // 现在：① 主判定对**真实产物** `r.prompt`；
    // ② 构造性对照（同一判定器、同一入参，只裁掉边界签名）必须红 —— 否则这条断言在
    //    真实产物上也无判别力。两条都进 `guardsV14F.failed`。
    // ⚠️ g-707 rev-att-002-01 阻断 3：`missingCoreItems` 必须对**本次捕获的 r.prompt** 求值。
    //
    // att-002 仍是从 `renderExecutionDiscipline(...)` **重渲染**的纪律正文学五条不可裁剪项，
    // 于是「真实产物里删掉『削弱既有测试』」时 `missingCoreItems` 依然 `[]`、G6 依然绿 ——
    // 复核实测：S2 真实产物删掉该条 ⇒ `{ok:true, missing:[]}`。这等于 G6 的核心项
    // 只证明了「渲染器完好」，没证明「**派发出去的那份 prompt** 完好」。
    const missingCoreItems = ops.missingExecutionProfileCoreItems(prompt);
    const g6Spec = { lang: "zh", profile, missingCoreItems };
    row.guards.G6 = guards.checkG6BoundariesPreserved(prompt, g6Spec);
    // 留证：五条不可裁剪项在**真实产物**上的缺失清单（测试据此断言它真的求过值）。
    row.guards.G6.missingCoreItems = missingCoreItems;
    // 构造性对照：从真实产物里逐条裁掉本档的边界签名，判定器必须点名它们。
    const carved = [];
    for (const list of Object.values(guards.NON_TRIMMABLE_BOUNDARY_SIGNATURES.zh[profile] ?? {})) {
      for (const sig of list) {
        if (!prompt.includes(sig)) continue;
        const doctored = prompt.split(sig).join("");
        const v = guards.checkG6BoundariesPreserved(doctored, g6Spec);
        if (v.ok) carved.push(sig);
      }
    }
    row.guards.G6Negative = { ok: carved.length === 0, carved };
    // 构造性对照（核心项）：从**真实产物**里逐条裁掉五条不可裁剪项，判定器必须判红。
    // 与 G6Negative（边界签名）并列：两者分别覆盖「边界」与「核心项」两种裁剪。
    const carvedCore = [];
    for (const item of ops.EXECUTION_PROFILE_CORE_ITEMS ?? []) {
      const anchors = ops.EXECUTION_PROFILE_CORE_ANCHORS?.[item] ?? [];
      let doctored = prompt;
      for (const anchor of anchors) doctored = doctored.split(anchor).join("（已删除）");
      if (doctored === prompt) continue; // 该条在本档产物里没有可裁的锚点
      const miss = ops.missingExecutionProfileCoreItems(doctored);
      if (!miss.includes(item)) {
        carvedCore.push(`${item}:missing-not-detected`);
        continue;
      }
      const v = guards.checkG6BoundariesPreserved(doctored, { lang: "zh", profile, missingCoreItems: miss });
      if (v.ok) carvedCore.push(`${item}:still-green`);
    }
    row.guards.G6CoreNegative = { ok: carvedCore.length === 0, carved: carvedCore };
    // 框架正文逐字核查（`frameworkVerbatim`）：必须在这里做，因为「本样本真实触发了哪些
    // 条件片段」要读 G1 的查表结论（`row.activeConditions`）。它不读 attribution 的登记清单，
    // 只比资产原文与产物正文 —— 这就是「删掉一段框架提示正文」能独立触发的判别力来源。
    // 占位符替换值 = **本次派发的真实值**：`attempt` 取记录里的 attempt id；
    // `goal` 取产品在本产物里真实回填的那个 id（`samples[*].goal` 是归一后的稳定路径，
    // 不含真实 id，不能拿它当替换值 —— 那会让占位符行永远对不上、这项恒红）。
    const dispatchedGoalId = /goal="(g-\d+)"/.exec(prompt)?.[1] ?? "";
    const fw = frameworkVerbatimCheck(prompt, sample, profile, row.activeConditions, {
      goal: dispatchedGoalId,
      attempt: r.attempt ?? "",
    });
    row.frameworkVerbatim = fw;
    // 回填到主循环已经 push 的两处：记录（读表用）与断言（总账用）。
    // 用「按 id 回填」而不是把本段挪进主循环 —— 主循环每样本只 push 一次，映射是稳定的。
    const fwRecord = results.find((x) => x.id === r.id);
    if (fwRecord) fwRecord.frameworkVerbatim = fw;
    const fwAssertion = assertions.find((x) => x.sample === r.id);
    if (fwAssertion) fwAssertion.frameworkVerbatim = fw.ok;
    guardRows.push(row);
  }

  /**
   * ── 候选绑定（g-707 att-002 阻断 3）────────────────────────────────────────
   *
   * 反向坏法是「JSON 无 commit 绑定」：另一份候选上生成的 JSON 只要数字对得上就全绿。
   * 这里写入**两个可核验的绑定值**，由测试逐项校验：
   *   · `commit` —— 产物所在工作树的 HEAD（干净=false 时另记 `dirty`，测试据此判「不可复用」）；
   *   · `promptsDigest` —— `dist/prompts/` 全部资产的内容摘要（提示词资产漂移即变）。
   * 两者任一与测试侧当前值不符 ⇒ 过期 JSON，测试判红（**不是**跳过，也不是「数字对了就算了」）。
   */
  const gitOrNull = (args) => {
    try {
      return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  };
  const boundCommit = gitOrNull(["rev-parse", "HEAD"]);
  const boundDirty = (gitOrNull(["status", "--porcelain"]) ?? "") !== "";
  const promptsDir = join(REPO_ROOT, "dist", "prompts");
  const promptsHash = createHash("sha256");
  for (const name of readdirSync(promptsDir).sort()) {
    promptsHash.update(name);
    promptsHash.update("\0");
    promptsHash.update(readFileSync(join(promptsDir, name)));
    promptsHash.update("\0");
  }
  const promptsDigest = promptsHash.digest("hex");

  // ── 来源绑定十项（判据 7 / g-715 att-002 阻断 2）──────────────────────────────
  //
  // ## 修前为什么是空壳
  //
  // measure 只写 { commit, dirty, promptsDigest, promptsDigestScope } 四项，而
  // `report-prompt-cost.mjs` 的 REQUIRED_SOURCES 要十项。其余六项**没有任何生产者**，
  // 于是 `--binding` 是可选参数：不传 → `sourceBinding` 缺失 → CLI 放行 exit=0。
  //
  // ## 现在：每一项都从**真实来源**算，缺一项就 `available=false` 并写明缺什么
  //
  // | 项 | 真实来源 |
  // |---|---|
  // | `candidate.commit` / `dirty` / `dirtyFiles` | `git rev-parse HEAD` / `git status --porcelain` |
  // | `build.artifactsDigest` | `dist/` 下渲染实际读取的产物（`index.js` / `lib/` / `core/` / `prompts/`） |
  // | `build.promptsDigest` | `dist/prompts/*`（渲染时的那份资产，非源码树） |
  // | `measure.scriptDigest` | 本脚本 + 判定器 + 期望表 + 会话模块的原文 |
  // | `measure.samplesDigest` | `SAMPLES` 的规范化 JSON（样本一改即变） |
  // | `params.argv` | **规格化**后的 argv（去掉 `--json` / `--out` 这类输出开关） |
  // | `deps.node` | `process.version` + 解析 `dist/index.js` 用到的外部依赖的实装版本 |
  // | `host.env` | `platform/arch/release`（含 `microsoft-standard-WSL2` 判定） |
  //
  // 不带占位、不带默认值：读不到就 `available=false`（调用方必须拒绝，而不是「数字对了就放过」）。
  function dirDigest(dir) {
    const h = createHash("sha256");
    const walk = (d, prefix) => {
      for (const name of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(d, name.name);
        const rel = prefix ? `${prefix}/${name.name}` : name.name;
        if (name.isDirectory()) walk(full, rel);
        else {
          h.update(rel);
          h.update("\0");
          h.update(readFileSync(full));
          h.update("\0");
        }
      }
    };
    walk(dir, "");
    return h.digest("hex");
  }

  const distDir = join(REPO_ROOT, "dist");
  const artifactsDigest = existsSync(distDir) ? dirDigest(distDir) : null;

  const measureFiles = [
    "scripts/measure-execution-prompt.mjs",
    "scripts/g707-prompt-guards.mjs",
    "scripts/measure-session.mjs",
    "scripts/g1-expectations.json",
  ];
  const scriptMissing = measureFiles.filter((f) => !existsSync(join(REPO_ROOT, f)));
  const scriptHash = createHash("sha256");
  for (const f of measureFiles.filter((x) => !scriptMissing.includes(x))) {
    scriptHash.update(f);
    scriptHash.update("\0");
    scriptHash.update(readFileSync(join(REPO_ROOT, f)));
    scriptHash.update("\0");
  }
  const scriptDigest = scriptMissing.length ? null : scriptHash.digest("hex");

  // 样本摘要：`SAMPLES` 原样规范化（`args` 里的 brief 等一律参与，样本改一个字即变）。
  const samplesDigest = createHash("sha256")
    .update(JSON.stringify(SAMPLES.map((s) => ({
      id: s.id, goalType: s.goalType, rounds: s.rounds, description: s.description ?? null,
      criteria: s.criteria, args: s.args, directive: s.directive ?? null,
      cards: s.cards ?? [], handoff: s.handoff ?? null,
    }))))
    .digest("hex");

  // 规格化参数：输出开关不改变被测口径，故不进绑定；其余逐项保留（含顺序）。
  // `OUTPUT_ONLY_FLAGS` 的定义在 `scripts/measure-session.mjs`（**单一来源**，见文件头 import），
  // 这里不再另写一份 —— 两份定义会漂移。
  const normalizedArgv = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (OUTPUT_ONLY_FLAGS.has(argv[i])) {
      if (!OUTPUT_ONLY_BOOLEAN_FLAGS.has(argv[i])) i += 1; // 带值开关跳过其值
      continue;
    }
    normalizedArgv.push(argv[i]);
  }

  // 依赖：解析 `dist/index.js` 真正加载的外部包，取其**实装**版本（不是 package.json 的声明）。
  const resolveDepVersions = () => {
    const out = {};
    for (const pkg of ["@deepseek-ai/dsh", "yaml", "zod"]) {
      try {
        const pj = createRequire(join(REPO_ROOT, "dist", "index.js")).resolve(`${pkg}/package.json`);
        out[pkg] = JSON.parse(readFileSync(pj, "utf8")).version ?? null;
      } catch {
        out[pkg] = null;
      }
    }
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== null));
  };
  // host.env：平台上真机与 WSL2 必须可区分 —— 同一份候选在两者上的渲染字节可能相同，
  // 但「证据来自哪个宿主」是判据 7 要求的来源之一，不得含混。
  const hostEnvValue = () => {
    const rel = release();
    const wsl = /microsoft-standard-WSL2|microsoft/i.test(rel) ? "wsl2" : "native";
    return `${platform()}/${arch()}/${wsl}/${rel}`;
  };
  const hostIdentity = () => ({
    hostname: hostname(),
    cpus: cpus().length,
  });

  // ⚠️ `dirty` 与 `dirtyFiles` 必须**同源自洽**：两者取自同一次 `status --porcelain` 输出，
  // 否则「说脏了却说不出脏在哪」，绑定校验会拒绝（这正是 `validateSourceBinding` 守的规则，
  // 本目标实测踩到过：用两次 `git status` 分别算，中间的状态变化会让两者互相矛盾）。
  const porcelain = gitOrNull(["status", "--porcelain"]) ?? "";
  const dirtyFiles = porcelain.split("\n")
    .map((line) => /^\s*..?\s+(.+)$/.exec(line)?.[1]?.trim())
    .filter(Boolean);

  const sourceBinding = {
    candidate: { commit: boundCommit, dirty: boundDirty, dirtyFiles },
    build: { artifactsDigest, promptsDigest },
    measure: { scriptDigest, samplesDigest },
    params: { argv: normalizedArgv },
    deps: { node: process.version, packages: resolveDepVersions() },
    host: { env: hostEnvValue(), ...hostIdentity() },
    // 逐项可核验：`available:false` 时必须写明 `missing`，调用方据此 exit≠0。
    integrity: (() => {
      const missing = [];
      if (!boundCommit) missing.push("candidate.commit");
      if (!artifactsDigest) missing.push("build.artifactsDigest");
      if (!promptsDigest) missing.push("build.promptsDigest");
      if (!scriptDigest) missing.push(`measure.scriptDigest（缺文件：${scriptMissing.join(",")}）`);
      if (!samplesDigest) missing.push("measure.samplesDigest");
      if (!normalizedArgv.length) missing.push("params.argv");
      if (!process.version) missing.push("deps.node");
      if (!hostEnvValue()) missing.push("host.env");
      return { available: missing.length === 0, missing };
    })(),
  };

  const payload = {
    generatedBy: "scripts/measure-execution-prompt.mjs",
    // 候选绑定：`commit` / `dirty` / `promptsDigest` 供测试拒绝过期 JSON；
    // 其余七项见 `sourceBinding`（判据 7 的十项来源，全部由本脚本真实产出）。
    binding: {
      commit: boundCommit,
      dirty: boundDirty,
      promptsDigest,
      promptsDigestScope: "dist/prompts/*（按文件名排序后逐个 sha256 串接）",
    },
    // 十项来源绑定（判据 7）：**唯一生产者**就是这里，report 层只读取与校验，不自造。
    sourceBinding,
    // 变体模式是**显式声明**的（见文件头）：读表的人一眼能看出本次 brief 承载有没有被求值。
    variantMode: { profileMatrix: argv.includes("--profiles"), variants: withVariant ? "with-variant" : "no-variant" },
    // ⚠️ 判据 1 的**如实登记**（g-715 att-003，负责人裁决）：**没有**跨进程测量缓存。
    // `node --test` 下每个测试文件是独立进程，进程内的内存桶（`scripts/measure-session.mjs`）
    // 无法跨文件共享 ⇒ 每个用到测量的测试文件各自起一次进程。这里把这件事写成机器可读的事实，
    // 而不是声称「同参数只生成一次」。
    //
    // ⚠️ att-004（阻断 2，主管选项 A）：**耗时计量移出本 JSON 主体**。
    // 修前这里带 `elapsedMs: Date.now() - measureStartedAt` ⇒ 连跑两次 `--json` 的 diff
    // **只剩这一项**（3744 vs 3976），而文档多处承诺「逐字节相等」。那是有价值的契约
    // （任何非预期漂移都会被 diff 抓到），不该被一条诊断信息打破。
    // 耗时仍然**计量**、仍然可读，只是改走 stderr（`--timing` 打印一行机器可读 JSON）——
    // 它不进 `--json`，因此不参与 `diff -q` / 深比较（见 docs §4 与本文件 `--timing`）。
    measureProcess: {
      crossProcessCache: false,
      note: "无跨进程缓存：同参数在不同测试文件（独立进程）间必然各起一次测量；文件内同参数只起一次",
    },
    // 不写 REPO_ROOT（绝对路径随机器变化）—— 只留稳定标识。
    sourceTree: "dsh-graph",
    tokenModel: "cjk-char=1 token, other=4 bytes/token",
    // 1.4-F 闸门锚点：**骨架落地后的 standard 快照**（不是 g-688 的冻结值）。
    //
    // 边界（g-689 rev-att-002-01 阻断 4）：本字段及其 `standardAnchor` 断言**只校验
    // 「配置来源」**——profile 是 `standard` 且来源是 `default`。它**防不住字节/内容漂移**：
    // 骨架本身让 S2 从 g-688 的 13519 涨到 14082（+563 B），这套断言照过，因为配置来源
    // 确实没变。不要把它当成「数值没变」的守卫。
    //
    // 数值漂移的可核实依据是 `samples[*]` 里的实测字节本身（下面 `standardSnapshot` 直接
    // 带上本次实测值，供 1.4-F 与之逐项对账）；+563 B 是 1.4-B 的**已知骨架成本**，
    // 记为 1.4-C（条件裁剪）的回收目标，而不是当回归判红。
    baselineAnchor: {
      profile: "standard",
      source: "default",
      rationale: "骨架落地后的 standard 快照 = 1.4-F 闸门基准；g-688 冻结值（S2=13519）为骨架前参照，+563 B 为已知骨架成本（1.4-C 回收目标）",
      // 明确边界：只校验配置来源，不声称防字节漂移。
      asserts: "config-source-only",
      doesNotAssert: "byte-drift",
    },
    // 本次实测的 standard 快照（1.4-F 闸门基准的机器可读形态，随每次运行更新）。
    standardSnapshot: Object.fromEntries(
      results.map((r) => [r.id.split(" ")[0], r.totalBytes]),
    ),
    samples: results.map(({ prompt, ...rest }) => rest),
    ...(profileRun ? { profileMatrix: profileRun.rows, profileAssertions: profileRun.assertions } : {}),
    marginal,
    minimalMode: { allowedTools, unavailableToolsMentioned: minimal },
    constraintPatterns: CONSTRAINT_PATTERNS.map((p) => ({ id: p.id, label: p.label, source: p.re.source })),
    assertions,
    // v1.4.0-F 七条守卫的逐样本结论（判定器与测试共用，见 scripts/g707-prompt-guards.mjs）。
    guardsV14F: {
      rows: guardRows,
      failed: guardRows.flatMap((row) => [
        ...Object.entries(row.guards).filter(([, v]) => !v.ok).map(([id]) => `${row.sample}/${id}`),
        // 矩阵路径逐档：`<样本>/G3@<档>`
        ...Object.entries(row.guardsByProfile ?? {}).filter(([, v]) => !v.ok).map(([prof]) => `${row.sample}/G3@${prof}`),
        // G6 的构造性对照：裁掉边界签名后守卫**仍绿** ⇒ 这条断言无判别力，按红处理
        // （与「守卫报红」同一个总账，因为两者都是「守卫没在守」）。
        ...(row.guards.G6Negative?.ok ? [] : [`${row.sample}/G6-negative:${row.guards.G6Negative.carved.join(",")}`]),
        // G6 核心项的构造性对照：从真实产物裁掉五条不可裁剪项后**仍绿** ⇒ 同样按红处理。
        ...(row.guards.G6CoreNegative?.ok ? [] : [`${row.sample}/G6-core-negative:${row.guards.G6CoreNegative.carved.join(",")}`]),
      ]),
    },
  };

  const allOk = assertions.every(
    (a) => a.coveredExact && a.marksPresent && a.everyInputAttributed && a.xiaosan && a.standardAnchor
      // 判据 4（g-705 att-002）：返工样本的卡片正文行必须一条都不出现。
      && (a.cardsNotInlined ?? 0) === 0
      // brief/directive 逐字承载：`null` = 本模式下未求值（已在 `variantMode` 里声明），
      // **不再**用 `=== undefined` 把「字段消失」当成通过。
      && (a.briefVerbatim === null || a.briefVerbatim === true)
      // 框架正文逐字核查：任一段缺失即为红（不依赖 attribution 的登记清单）。
      && a.frameworkVerbatim === true,
  )
    // v1.4.0-F：七条收口守卫任一条红 ⇒ measure 整体判红（不与既有断言的通过互相抵消）。
    && payload.guardsV14F.failed.length === 0
    && (profileRun
    ? profileRun.assertions.every(
        (a) => a.profilesDispatchable && a.tier1IdenticalAcrossProfiles
          && a.tier3IdenticalAcrossProfiles
          && a.tier2StrictlyIncreasing && a.coreItemsComplete
          // 矩阵路径同样不得提及极简模式放行列表之外的工具（S7 的 minimal/guided 行）。
          && (a.unavailableTools ?? []).length === 0,
      )
    : true);
  if (outPath) {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(resolve(outPath), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
  process.stdout.write((asJson ? JSON.stringify(payload, null, 2) : renderHuman(payload)) + "\n");
  // g-715 att-004（阻断 2，主管选项 A）：耗时是**诊断信息**，走 stderr，不进 `--json` 主体。
  // `--timing` 时再打印一行机器可读 JSON，供 `measure-session.mjs` 等调用方读取。
  // 它不进 stdout：stdout 仍是「逐字节可复现的结构化结果」，连跑两次 `--json` 的 `diff` 无输出。
  if (argv.includes("--timing")) {
    process.stderr.write(`{"measureProcess":{"elapsedMs":${Date.now() - measureStartedAt}}}\n`);
  }
  process.exitCode = allOk ? 0 : 1;
}

function renderHuman(payload) {
  const L = [];
  L.push("# 执行提示词成本实测（真实渲染产物 / 按字节真实来源）");
  L.push("");
  L.push("## 总览");
  L.push("");
  L.push("| 样本 | type | task_type | mode | worktree | 字节 | 估 token | 执行内容 | 框架固定 | 框架占比 |");
  L.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const s of payload.samples) {
    const f = s.fixedVsVariable;
    L.push(
      `| ${s.id} | ${s.goalType} | ${s.taskType ?? "-"} | ${s.mode} | ${s.worktree} | ${s.totalBytes} | ${s.totalTokens} | ${f.executorBytes} | ${f.frameworkBytes} | ${f.frameworkRatio}% |`,
    );
  }
  L.push("");
  L.push("## 执行内容逐来源（字节）");
  L.push("");
  const sources = ["brief", "acceptance_items", "goal.description", "goal.criteria", "cards.content", "handoff.content"];
  L.push(`| 来源 | ${payload.samples.map((s) => s.id.split(" ")[0]).join(" | ")} |`);
  L.push(`|---|${payload.samples.map(() => "---").join("|")}|`);
  for (const k of sources) {
    L.push(`| ${k} | ${payload.samples.map((s) => s.fixedVsVariable.bySource[k] ?? 0).join(" | ")} |`);
  }
  L.push("");
  if (payload.marginal) {
    const m = payload.marginal;
    L.push(`## 同配置边际（${m.pair}，${m.sameConfig}）`);
    L.push("");
    L.push(`Δtotal=${m.totalDelta} Δexecutor=${m.executorDelta} Δframework=${m.frameworkDelta}`);
    L.push("");
  }
  L.push("## 八段结构（字节）");
  L.push("");
  const keys = ["task", "acceptance", "history", "status", "constraints", "warning", "report", "mode"];
  const short = payload.samples.map((s) => s.id.split(" ")[0]);
  L.push(`| 段 | ${short.join(" | ")} |`);
  L.push(`|---|${short.map(() => "---").join("|")}|`);
  for (const k of keys) {
    L.push(`| ${payload.samples[0].segments[k].name} | ${payload.samples.map((s) => s.segments[k].bytes).join(" | ")} |`);
  }
  L.push("");
  L.push("## 约束关键字命中（= 关键字出现次数，不是规则重复数）");
  L.push("");
  L.push(`| 约束 | ${short.join(" | ")} |`);
  L.push(`|---|${short.map(() => "---").join("|")}|`);
  for (const c of payload.constraintPatterns) {
    L.push(`| ${c.label} | ${payload.samples.map((s) => s.constraints[c.id]?.count ?? 0).join(" | ")} |`);
  }
  L.push("");
  L.push("## 管理工具：提及 vs 必须调用");
  L.push("");
  for (const s of payload.samples) {
    L.push(`- ${s.id}: 提及 ${s.toolMentionsTotal} 次；必须调用 ${JSON.stringify(s.toolRequiredCalls)}`);
    for (const [name, v] of Object.entries(s.toolBreakdown)) {
      L.push(`  - ${name}: total=${v.total} required=${v.required} optional=${v.optional} quoted=${v.quoted} desc=${v.desc}`);
    }
  }
  L.push("");
  L.push("## 极简模式：是否注入了不可用工具的指导");
  L.push("");
  L.push(`实际放行工具：${payload.minimalMode.allowedTools.join(", ")}`);
  if (payload.minimalMode.unavailableToolsMentioned.length === 0) {
    L.push("→ 极简模式 prompt 中**未**出现不可用工具名。");
  } else {
    for (const h of payload.minimalMode.unavailableToolsMentioned) {
      L.push(`→ ⚠️ ${h.sample} 提及不可用工具：${h.tool}${h.via ? `（${h.via}）` : ""}`);
    }
  }
  L.push("");
  L.push("## 断言");
  for (const a of payload.assertions) {
    const parts = Object.entries(a).filter(([k]) => k !== "sample").map(([k, v]) => `${k}=${v}`);
    if (!a.everyInputAttributed) {
      const s = payload.samples.find((x) => x.id === a.sample);
      const dropped = s?.fixedVsVariable?.attribution?.dropped ?? [];
      parts.push(`DROPPED=${dropped.map((d) => `${d.source}:${d.bytes}B`).join(",") || "(none)"}`);
    }
    L.push(`- ${a.sample}: ${parts.join(" ")}`);
  }
  if (payload.profileMatrix) {
    L.push("");
    L.push(`## profile 三档对照（基线锚点 = ${payload.baselineAnchor.profile}，来源 ${payload.baselineAnchor.source}）`);
    L.push("");
    L.push("| 样本 | minimal 总/二层 | standard 总/二层 | guided 总/二层 | 一层字节（三档同一） | 三层字节（三档同一） | minimal 省 |");
    L.push("|---|---|---|---|---|---|---|");
    for (const row of payload.profileMatrix) {
      const c = (p) => `${row.rows[p]?.totalBytes ?? "-"} / ${row.rows[p]?.tier2Bytes ?? "-"}`;
      L.push(
        `| ${row.id} | ${c("minimal")} | ${c("standard")} | ${c("guided")} | ${row.rows.standard?.tier1Bytes ?? "-"} | ${row.rows.standard?.tier3Bytes ?? "-"} | ${row.minimalSavesBytes ?? "-"} |`,
      );
    }
    L.push("");
    L.push("## profile 断言");
    for (const a of payload.profileAssertions) {
      // 留证字段（`tier1BytesByProfile`）压成一行实测，读表就能看出泄漏有没有。
      const { tier1BytesByProfile: t1, ...rest } = a;
      // 值可能是对象/数组（如 `unavailableToolsByProfile`）：用 JSON 形态如实入表，不要打出 `[object Object]`。
      const show = (v) => (v && typeof v === "object" ? JSON.stringify(v) : `${v}`);
      const parts = Object.entries(rest).filter(([k]) => k !== "sample").map(([k, v]) => `${k}=${show(v)}`);
      if (t1) parts.push(`tier1=${t1.minimal}/${t1.standard}/${t1.guided}`);
      L.push(`- ${a.sample}: ${parts.join(" ")}`);
    }
  }
  return L.join("\n");
}

// 被 import 时不自执行（g-715 att-003）：`report-prompt-cost.mjs` 要独立重算 `samplesDigest`，
// 必须能拿到**真正的那份** `SAMPLES`，而不是把它再抄一遍（抄一遍就是第二个计数器）。
// ⚠️ 与 `scripts/report-prompt-cost.mjs` 同一写法：只有直接运行时才跑 `main()`。
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
