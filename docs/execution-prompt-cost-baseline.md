# 执行提示词成本基线（v1.4.0-A / g-688）

> **本目标是纯测量**：不改 `prompts/`、`core/`、`dsh-graph-host/`、`dist/`，不改任何行为。
> 本文所有数字都来自**真实渲染产物**（经 `dispatchExecutionAttempt` 派发链路捕获的最终 prompt），
> 不是模板源文件字节数。复跑：`node scripts/measure-execution-prompt.mjs`。
>
> **核心修正（att-003 引入，att-004/att-005 沿用）**：核心指标由「八段整段归桶」改为**按字节真实来源归属**。
> 旧数字「固定占 74%–81%」是错的，真实值是**框架固定占 94%–99%**。差异原因见 §3.1。
>
> **本版（att-005）只修断言与文档，不改任何数字**：① handoff 纳入 `everyInputAttributed`
> 的 `expected` 清单（此前只 claim 不 record，禁用认领会静默丢 340 B）；② 删除构造恒真的
> `spansDisjoint`；③ 勘误文档与脚本头中与实际实现不符的声明。冻结数字逐项未变。

| 项 | 值 |
|---|---|
| 基线 commit | `6646323`（att-004 收口；本版候选 commit `2b99cdc`，分支 `g-688-att-05`→`g-688-att-06`） |
| 冻结数字来源 | §2–§3 的冻结值（S4=479、S5=529、S6=14566、中位数 97.04%、区间 94.26%–98.34%）**出自 `6646323`（att-004 收口）**；`3f531fd`（att-003 收口）保留的是旧值（S4=435、S5=503、S6=14567、中位数 97.20%），**不是**当前冻结数字的基线 |
| 测量脚本 | `scripts/measure-execution-prompt.mjs` |
| 脚本退出码 | `0`（7 类样本全部渲染成功且不变式成立） |
| token 口径 | CJK 字符 1 token/字，其余 4 字节/token（固定口径，跨版本可直接对账） |
| 可复现性 | 连续两次 `--json` **逐字节相等**（`diff` 无输出）；见 §4 |

---

## 1. 渲染路径溯源（file:line）

执行子代理读到的 prompt **不是**任何单一模板文件，而是下面这条链在派发时刻装配出来的字符串。
所有行号以本 commit 的 `dsh-graph-host/index.js` / `core/ops.ts` 为准（已逐行核对，见 §4 校验项）。

### 1.1 调用链（工具入口 → 宿主激活）

| # | 位置 | 作用 |
|---|---|---|
| 1 | `dsh-graph-host/index.js:13579` | `ctx.tools.register({ ...t.def, execute: (args, exec) => t.run(args, exec) })` — 工具注册 |
| 2 | `dsh-graph-host/index.js:10777` | `graph_start_attempt.run` → `await dispatchExecutionAttempt({...})` |
| 3 | `dsh-graph-host/index.js:8896` | `const dispatchExecutionAttempt = async ({...})` — 派发核心（唯一收口） |
| 4 | `dsh-graph-host/index.js:9194` | `const prompt = formatAttemptPrompt({...})` — **最终渲染点** |
| 5 | `dsh-graph-host/index.js:7390` | `export function formatAttemptPrompt({...})` — zh 渲染器（`:7310` 为 en 对偶） |
| 6 | `dsh-graph-host/index.js:7473` | 渲染器**唯一的拼装返回语句**（顺序见 §1.3） |
| 7 | `dsh-graph-host/index.js:9332` | `startSubagentCompat(subagents, { prompt: text(prompt), ... })` |
| 8 | `dsh-graph-host/index.js:6159` | `const text = (s) => [{ type: "text", text: s }]` — prompt 包成 `ContentBlock[]` |
| 9 | `dsh-graph-host/index.js:863` | `buildSubagentActivationSpec(payload)` — 扁平化为宿主 spec |
| 10 | `dsh-graph-host/index.js:875` | `subagents.startActivation(spec)` — **子代理真正收到的文本** |

> 测量脚本正是在第 10 步捕获 `spec.prompt`（`ContentBlock[]`，按 `.text` 拼接）。

### 1.2 关于「二次校验」的诚实说明（旧版此处不实）

旧版脚本头声称「断言 `activation_prompt === res.prompt`」。**该断言此前根本不存在，而且做不到**：

- `graph_start_attempt` 的工具返回是**白名单构造**（`index.js:10826-10840`，g-406/g-437/g-613 的既定设计），
  登记字段里**没有 `prompt`**；
- `dispatchExecutionAttempt` 内部虽然 `return { ..., prompt }`（`index.js:9397`），
  但它在工具层就被白名单丢弃。

⇒ 真实链路里**只有** `startActivation` 这一跳能拿到最终文本，无法与工具返回值互比。
该不实声明已删除，改为脚本内**能真正成立**的不变式（`coveredExact` / `marksPresent` /
`everyInputAttributed` / `xiaosan` / `briefVerbatim`，见 §4）。

> **归属证据只有一条：`everyInputAttributed`。**
> 早期的 `attributedWithinTotal` 用 `framework = total - executor` 自证为真，
> `spansDisjoint` 则在三处 `spans.push` **之前**都已检查重叠的前提下、再遍历最终集合找重叠 ——
> 同样是**构造恒真**，永远不会因真实 bug 变假。两者均已删除，**不得**再把它们并列为「归属证据」
> （g-688 rev-att-003-01 / rev-att-004-01 阻断 2）。

### 1.3 各片段的来源与读取点

| 片段 | 构造位置 | 资产真源 | 注入条件 |
|---|---|---|---|
| 定位段 | `index.js:7429` `positioning` | `prompts/attempt-instructions.zh.md`（`positioningLine1/2`、`goalRelPlain/Inlined`） | 恒定 |
| 本次 brief 段 | `index.js:7444` `current` | 同上（`briefHeading`/`briefOnlySource`/`briefPriority`）+ 运行时 `attempt_brief`/`directive` | 恒定 |
| 目标描述 + 质量判据 | `index.js:7452` `if (context) current.push(..., briefContextLabel, context)` | 运行时读 `goal.md` 的「目标描述」「质量判据」，**内联在 brief 段尾部** | goal.md 存在时 |
| 覆盖声明 | `index.js:7454` `override` | `attempt-instructions.zh.md` + `task_type`/`baseline_commit`/`source_attempt`/`acceptance_items` | 恒定 |
| 模式策略段 | `index.js:9110` `modeStrategySection` | `prompts/subagent-mode.zh.md`（经 `core/ops.ts` `SUBAGENT_MODE_PROMPTS`） | **仅 `mode=minimal`** |
| 历史 handoff | `index.js:7467` | `core/ops.ts` `formatReviewedAttemptHandoffsSection` | 仅当存在 `status: confirmed` 的 `handoff.md` |
| 历史卡片 | `index.js:7469` | `core/ops.ts` `formatHarvestedCardsSection` | 恒定（无卡时注入「未提供」占位段） |
| 状态字段纪律 | `index.js:7471` | `attempt-instructions.zh.md` 的 `structuredState` | 恒定 |
| 通用执行纪律 | `index.js:7470` 调用 / `:7277` 定义 | `prompts/executor-discipline.zh.md`（`:6586` 读取） | 恒定 |
| └ 隔离说明（worktree） | `index.js:9063` 调用 / `:6947` 定义 | `resolveWorktreeGuide` 三选一 | 按 `goal.type`×`isWorktree` |
| └ worktree 文案 | 同上 | `prompts/worktree.zh.md`（3653 B） | `isWorktree === true` |
| └ 微改快速通道 | 同上 | `prompts/minor-task.zh.md`（872 B） | `goal.type ∈ {patch, chore}` 且未隔离 |
| └ 无隔离说明 | 同上 | `prompts/no-isolation.zh.md`（628 B） | 其它（非微改类型且未隔离） |
| └ 子代理补充提示词 | `index.js:9106` | profile 全局 / workspace 覆盖（`resolveSubagentPrompt`） | 仅当配置了补充提示词 |
| └ 小改动批量豁免 | `index.js:9093` | `prompts/minor-batch-verification.zh.md`（1983 B） | **默认开启**；仅显式 `false` 关闭 |
| └ Agent Teams 契约 | `index.js:9074` | `prompts/agent-teams-contract.zh.md`（2388 B） | 仅 `supervisor.agent_teams: true` |
| 尾注警告 | `index.js:6956` | 代码内常量 `ATTEMPT_PROMPT_WARNING`（109 B） | 恒定 |
| 交回报文骨架 | `index.js:7473` 末尾 | `core/ops.ts:7681` `formatAttemptReportSkeleton` → `prompts/attempt-report-skeleton.zh.md` | 恒定 |

### 1.4 拼装顺序（`index.js:7473`）

```
[positioning, current.join("\n"), modeStrategySection, override, ...history,
 structuredStateInstruction, discipline, ATTEMPT_PROMPT_WARNING, formatAttemptReportSkeleton("zh")]
  .filter(s => s && s.trim()).join("\n\n")
```

**条件注入规则汇总：**

| 维度 | 取值 | 影响 |
|---|---|---|
| `goal.type` | `patch` / `chore` | 未隔离时注入 `minor-task`（872 B），并跳过 `worktree.zh.md` |
| | `task` / `feature` / `bug` / `improvement` | 未隔离时注入 `no-isolation`（628 B） |
| 是否建 worktree | `isWorktree=true` | 注入 `worktree.zh.md`（3653 B），覆盖上面的类型判定 |
| `task_type` | `merge` / `rewrite` / `fix` / 未提供 | 只改**定位行**与覆盖声明的一行标签（+1 行）；不改段落构成 |
| 返工 | 存在 confirmed `handoff.md` | 多出 `## 历史 handoff` 段；定位行换成『前序 attempt 已确认 handoff』 |
| `mode` | `minimal` | 多出 231 B 模式段；同时 `toolFilter` 收窄为 6 项工具 |
| `minor_batch_verification` | 默认 true | 注入 1983 B 豁免段；仅显式 false 时消失 |
| `agent_teams` | 默认 false | 为 true 时追加 2388 B 契约段 |

**关于 mode 段的位置**：`modeStrategySection` 是 `join` 数组的**第 3 个独立元素**
（`current` 之后、`override` 之前），渲染产物里也**独立成段**（以空行与前后段分隔），
不是 brief 段内部的片段。本基线把它切成独立的「模式策略段」（S7 实测 231 B），
与 `join` 顺序一致。

### 1.5 重复注入检查

未发现「同一正文从两条通道进入」：每个片段只有唯一读取点。
但**语义重复**广泛存在（见 §5），同一约束在「工程约束」段内被多次以不同措辞表达。

---

## 2. 八段分解表

**分段口径**：按渲染产物上真实出现的框架小节边界切分，区间互不重叠；
八段字节和 **+ 段间 `\n\n` 分隔符（实测恒为 2 B）= 全文**。该等式由脚本逐样本断言（`coveredExact`）。
分隔符**单列计量、不被任何段吞掉**，避免用「剩余字节」抹平差额。

| 样本 | type | task_type | mode | worktree | 总字节 | 估 token |
|---|---|---|---|---|---|---|
| S1 简单文案修改 | chore | — | standard | — | 10671 | 3359 |
| S2 普通 Bug 修复 | bug | fix | standard | ✓ | 13519 | 4250 |
| S3 小型功能开发 | feature | — | standard | ✓ | 13517 | 4250 |
| S4 核心模块修改 | improvement | rewrite | standard | ✓ | 13671 | 4286 |
| S5 首次返工 | bug | fix | standard | ✓ | 14167 | 4446 |
| S6 多轮返工 | bug | fix | standard | ✓ | 14566 | 4564 |
| S7 极简模式对照 | bug | fix | minimal | ✓ | 13626 | 4283 |

> 六类样本（S1–S6）齐全；S7 是 roadmap 之外的**极简模式对照**（见 §6），不计入总览比例。

### 2.1 字节分解

| 段 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| 业务任务（定位段 + brief 段） | 1231 | 1219 | 1243 | 1208 | 1199 | 1242 | 1187 |
| 上下文材料（内联目标描述/判据） | 190 | 250 | 206 | 225 | 193 | 248 | 213 |
| 验收判据（覆盖声明） | 924 | 944 | 962 | 927 | 847 | 866 | 889 |
| 历史与返工 | 282 | 282 | 282 | 487 | 1104 | 1386 | 282 |
| 工程约束 | 5751 | 8531 | 8531 | 8531 | 8531 | 8531 | 8531 |
| 状态汇报纪律 | 212 | 212 | 212 | 212 | 212 | 212 | 212 |
| 尾注警告 | 109 | 109 | 109 | 109 | 109 | 109 | 109 |
| 交付报文要求 | 1970 | 1970 | 1970 | 1970 | 1970 | 1970 | 1970 |
| 模式策略段（minimal 专有） | 0 | 0 | 0 | 0 | 0 | 0 | 231 |
| 段间分隔符 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| **合计** | **10671** | **13519** | **13517** | **13671** | **14167** | **14566** | **13626** |

### 2.2 估算 token

| 段 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| 业务任务 | 384 | 380 | 388 | 377 | 374 | 389 | 372 |
| 上下文材料 | 61 | 80 | 66 | 71 | 60 | 78 | 67 |
| 验收判据 | 280 | 288 | 293 | 280 | 257 | 262 | 270 |
| 历史与返工 | 90 | 90 | 90 | 145 | 343 | 423 | 90 |
| 工程约束 | 1823 | 2691 | 2691 | 2691 | 2691 | 2691 | 2691 |
| 状态汇报纪律 | 65 | 65 | 65 | 65 | 65 | 65 | 65 |
| 尾注警告 | 33 | 33 | 33 | 33 | 33 | 33 | 33 |
| 交付报文要求 | 623 | 623 | 623 | 623 | 623 | 623 | 623 |
| 模式策略段 | 0 | 0 | 0 | 0 | 0 | 0 | 71 |

### 2.3 强制行为要求条数

口径：含 `必须/禁止/绝不/不得/务必/只允许/严禁` 的**非空行**数（可复现的字面口径）。

| 段 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| 业务任务 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| 上下文材料 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 验收判据 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 历史与返工 | 0 | 0 | 0 | 0 | 4 | 6 | 0 |
| 工程约束 | 12 | 17 | 17 | 17 | 17 | 17 | 17 |
| 状态汇报纪律 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| 尾注警告 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 交付报文要求 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |

> **工程约束单段承载 17 条强制要求**，业务任务段 0–1 条。
> 即：子代理读到的「必须/禁止」几乎全部来自框架。

### 2.4 管理工具：**实际调用** vs **文中提及**（口径已修正）

**旧版口径错误**：拿全文 `graph_*` **正则提及数**当「必须主动调用」，导致三类混为一谈。
本版逐次提及分类（规则见脚本 `classifyToolMentions`，可复现）：

- `required`：命令形态（行首列表/编号项 + 名字后紧跟 `(`）⇒ **计入「必须主动调用」**；
- `optional`：同行含「或 / 可选 / 替代」⇒ 可选替代，**不计**；
- `quoted`：被反引号包裹的裸名词 ⇒ 技术名词，**不计**；
- `desc`：其余叙述/缺陷描述 ⇒ **不计**。

**S2（标准隔离任务）逐次明细：**

| 工具 | 提及 | required | optional | quoted | desc |
|---|---|---|---|---|---|
| `graph_transition` | 4 | **3** | 0 | 0 | 1 |
| `graph_report_status` | 3 | **1** | 0 | 1 | 1 |
| `graph_list_worktrees` | 1 | 0 | **1** | 0 | 0 |
| `graph_write_results` | 1 | 0 | 0 | 0 | **1** |

> - `graph_write_results` 的唯一出现，是 **brief 里的缺陷描述**（产物第 11 行），不是调用要求；
> - `graph_list_worktrees` 是「运行 `git worktree list`（**或** graph_list_worktrees）」式**可选替代**（第 64 行）；
> - `graph_report_status` 第 47 行的 `【结构化状态字段】` 是**规则描述**（`desc`，无命令形态），
>   第 77 行才是命令（`required`）；反引号包裹的纯名词出现在第 **86** 行（`quoted`）。

**按八段给出「必须主动调用」：**

| 段 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| 业务任务 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 上下文材料 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 验收判据 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 历史与返工 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 工程约束 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| 状态汇报纪律 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 交付报文要求 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

> **全部「必须主动调用」都落在「工程约束」段**（`graph_transition` ×3 + `graph_report_status` ×1），
> 其余七段为 0。这与旧版「S2 = 4 个工具 / §7.3 工具使用说明=0」的自相矛盾（同一份产物给出两个
> 互斥答案）不同：本版**只有一个口径**，且逐次可核。

**工具使用说明段本身字节为 0** —— 渲染产物里**没有独立小节**承载工具说明，
工具名分散嵌在各段正文中。这本身是一个结构性发现（见 §6）。

---

## 3. 固定内容 vs 任务特定内容（v1.4.0 核心指标）

**口径定义（唯一，跨版本对账以此为准）：逐字节按真实来源归属。**

- **执行内容（executor）** = 只在本次任务里出现、由 supervisor/负责人提供的字节：
  `brief` + `acceptance_items` + `goal.description` + `goal.criteria` + `cards.content` + `handoff.content`；
- **框架固定（framework）** = 全文 − 执行内容：所有小节标题、说明、模板措辞、占位文本、编号前缀等。

归属通过在**渲染产物上定位真实动态 span** 完成（不按模板文件、不按整段归桶）。

### 3.1 为什么旧数字错了（阻断 1）

旧口径「**按八段整段归桶**」把「业务任务 / 验收判据 / 上下文材料 / 历史与返工」四段**整段算作任务特定**。
但那些段里绝大部分是框架模板：

> **S2 的「业务任务」段共 1219 B**，真正的任务输入只有：
> - brief **98 B**
> - 目标描述 63 B
> - 质量判据 **77 B**（含编号前缀，verifier 口径 78 B）
> - 验收项 **90 B**（含编号前缀，verifier 口径 91 B）
>
> ⇒ 真实任务输入约 **328 B**，其余约 **891 B（73%）是框架模板/占位**
> （定位三行、「唯一 action 来源」、「brief 优先于 directive」两句、`**attempt brief（当前数据）**`、
> `来源：显式 attempt_brief…`、`**directive（当前数据）**`、`（未提供）` 与其原因行、`目标背景（…）` 引导行等）。

同类失真还出现在「验收判据」段（覆盖声明 944 B 里真正的 acceptance 只有 90 B）
与「历史与返工」段（282 B 占位段里 0 B 任务内容）。

**旧值 74.30%–81.13%（中位数 76.40%）⇒ 新值 94.26%–98.34%（六样本中位数 97.04%）。**

> **本版补充（rev-att-003-01 阻断 1）**：`claimWithPrefix` 早期按「全文首个未占用出现」取 span，
> 短条目一旦是另一条长串的子串就会先占掉长串所在行，随后长串因重叠被**静默丢弃**，
> 使 S4 少算 44 B（435 → 真值 479）、S5 少算 26 B（503 → 真值 529）。
> 现改为「条目只在自己的小节内认领」（`sectionRange`），并加**真断言** `everyInputAttributed`
> （逐条核对 expected 清单，任意一条未命中即 `exit=1`），已用负向对照证明可发现字节丢失。
>
> **本版补充（rev-att-004-01 阻断 1）**：`everyInputAttributed` 当时**并不覆盖 handoff** ——
> `attribute()` 对 handoff 只 `claim` 不 `record`，`expected` 里没有条目，禁用认领会静默丢 340 B
> 而测试仍 `exit=0`。现 handoff 的四个字段已纳入 `expected`（S5 `expected` 6→10、S6 13→17，
> 执行字节不变），并新增负向对照 `--break-handoff-claim`：**必须 `exit=1` 且报出 340 B**（见 §4）。

### 3.2 修正后的核心指标

| 样本 | 总字节 | 执行内容 | 执行占比 | 框架固定 | **框架占比** |
|---|---|---|---|---|---|
| S1 简单文案修改 | 10671 | 177 | 1.66% | 10494 | **98.34%** |
| S2 普通 Bug 修复 | 13519 | 328 | 2.43% | 13191 | **97.57%** |
| S3 小型功能开发 | 13517 | 241 | 1.78% | 13276 | **98.22%** |
| S4 核心模块修改 | 13671 | **479** | 3.50% | 13192 | **96.50%** |
| S5 首次返工 | 14167 | **529** | 3.73% | 13638 | **96.27%** |
| S6 多轮返工 | 14566 | 836 | 5.74% | 13730 | **94.26%** |
| S7 极简模式对照 | 13626 | 206 | 1.51% | 13420 | **98.49%** |

**执行内容逐来源（字节）：**

| 来源 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| brief | 63 | 98 | 75 | 87 | 60 | 103 | 66 |
| acceptance_items | 33 | 90 | 70 | 69 | 46 | 65 | 36 |
| goal.description | 39 | 63 | 48 | 55 | 38 | 62 | 45 |
| goal.criteria | 42 | 77 | 48 | 60 | 45 | 75 | 59 |
| cards.content | 0 | 0 | 0 | 208 | 0 | 191 | 0 |
| handoff.content | 0 | 0 | 0 | 0 | 340 | 340 | 0 |
| **合计** | **177** | **328** | **241** | **479** | **529** | **836** | **206** |

> 与复核方独立实测对照：复核方给出 S2「约 97.56% 框架 / 约 330 B 执行」；
> 本脚本给出 **97.57% / 328 B**。差值 2 B 全部来自编号块末尾换行的归属约定
> （verifier 把每个编号块的尾部 `\n` 计入，本脚本不计），**结论一致**。

### 冻结结论

> **框架固定内容占执行 prompt 的 94.26%–98.34%（六类样本 S1–S6），中位数 97.04%。**
> 即子代理每读 50 字节，只有约 1 字节与「这次要做什么」有关，其余约 49 字节是框架固定注入。
>
> 固定部分中，**「工程约束」段独占 8531 B（占全文 63.1%，占框架固定部分的 64.7%）**，
> 是唯一值得优先裁剪的单段——1.4-C 的裁剪目标应当锁定它。

### 3.3 边际分析：必须用**同配置**样本（阻断 6）

旧版用 `S0 → S6`，其中 S1→S6 同时改变了 worktree 配置（Δfixed 里混入 2780 B 的 worktree 段切换），
**不是边际**。本版改用同配置对照：

| 项 | 值 |
|---|---|
| 对照对 | **S2 → S6** |
| 同配置 | `goalType=bug, task_type=fix, mode=standard, worktree=true` |
| Δtotal | **1047 B** |
| Δ执行内容 | **508 B** |
| Δ框架固定 | **539 B** |

> 从「首次派发」到「多轮返工」，执行内容只涨了 508 B，但**框架固定部分同时涨了 539 B**
> （多出的 handoff/卡片段的小节标题与占位说明也在涨）。这两项之和 = 1047。
> 旧版「每增加 1 字节任务特定内容，实际多付约 1 字节固定开销」在这对同配置样本上依然成立，
> 但旧版的分母（S0/S1 混比）不成立。

> **为什么是 1047 而不是旧文档写的 1048**：旧 `Δtotal` 混入了 `--no-variant` 与默认模式的
> 版本号宽度差（`v-measure-6` 11 字符 vs `v-measure-11` 12 字符，S6/S7 各差 1 B）。
> 现版本号**定宽 11 字符**（`versionSlug()`），两种模式都得到
> `S6=14566 / S7=13626 / Δtotal=1047 / Δframework=539`；
> 已用「旧脚本 + 定宽版本号」独立复算确认 1047 是真值（rev-att-003-01 阻断 2）。

> **S0 是幽灵样本**：旧版 §3 引用「S0（无任务特定内容的理论下限）」，脚本里**从未渲染过 S0**
> （`grep S0 scripts/…` 无命中）。本版已删除该引用，改用真实存在的 S2/S6。

---

## 4. 六类样本数据可复现性

| 校验 | 命令 | 结果 |
|---|---|---|
| 脚本可执行且全绿 | `node scripts/measure-execution-prompt.mjs` | `exit=0`，7/7 样本 5 项断言全真 |
| **两次运行逐字段相等** | 连跑两次 `--json`，`diff -q` | **IDENTICAL**（0 处差异） |
| **`--no-variant` 与默认模式逐字段相等** | 两种开关各跑一次 `--json`，去掉变体专属字段后深比较 | **0 处差异**（S6=14566、S7=13626、Δtotal=1047 两模式一致） |
| 八段覆盖精确 | 脚本内建 `coveredExact` | 7/7 `true`（段字节和 + 2 B 分隔符 = 全文） |
| 归属不越界 | 脚本内建 `everyInputAttributed`（**唯一归属断言**） | 7/7 `true`（brief/验收项/描述/判据/卡片行/handoff 字段逐条命中，任意一条未命中即 `exit=1`） |
| brief 原样承载 | 脚本内建 `briefVerbatim`（追加 N 字节 ⇒ 总量 +N±16） | 7/7 `true` |
| 负向对照 A | 改坏 `report-skeleton:begin` 标记 | `marksPresent=false`，**exit=1** |
| 负向对照 B | 强制 `activationPrompt` 返回 `""` | **抛错 exit=1**（绝不产出 0 字节伪绿） |
| 负向对照 C | 让 `claimWithPrefix` 退回全文匹配（复原重叠吞噬） | S4/S5 `everyInputAttributed=false / droppedInputs=1`，**exit=1** |
| **负向对照 D** | `--break-handoff-claim`（handoff 进 `expected` 但不认领） | S5/S6 `everyInputAttributed=false / droppedInputs=4 / droppedBytes=340`，**exit=1** |
| 临时目录清理 | 上述三个路径后检查 | 正常/断言失败/抛错**三种路径都清空** |

**可复现性是如何修好的（阻断 3）**：两次运行的 7 处差异全部来自
`samples[*].goal` 里的随机 tmp 路径（`measure-execution-prompt-6QDWwt` vs `-FDOa5X`）。
现：

1. `goal` 字段改为**确定性合成路径**（`.dsh-graph/versions/<v-slug>/goals/<sN>/goal.md`），
   不再带 tmp 后缀。实际取值以 `--json` 为准：`v-m1…v-m7`（每个基础样本一个定宽 11 字符短码），
   `s1…s7` 为稳定样本键 —— 早期文档写的 `v-measure-<N>` 已过期；
2. 去掉 `sourceTree: <绝对路径>`（随机器变化 ⇒ 改为稳定标识 `"dsh-graph"`）；
3. `versionSlug()` 定宽 11 字符，版本号在渲染产物里不随派发序号/开关漂移。

⇒ 同一 commit 连跑两次 `--json` 逐字节相等，1.4-F 若做深比较**不会再随机红**。

> ⚠️ **勘误（rev-att-004-01 阻断 3）**：早期文档与脚本头声称「所有字段经 `normalizeTmp()` 归一，
> 另加 `reproducible` 断言」。**两者都不曾存在** —— `normalizeTmp` 定义后从未被调用，
> `reproducible` 断言从未实现。可复现性实际靠上面三条「不把随机路径写进产物」，
> **不是**事后归一化。该不实声明与未使用的 `normalizeTmp` 已一并删除。

**清理（阻断 5）**：`finally` 语义由 `process.on("exit")` + `SIGINT/SIGTERM/SIGHUP` 处理器覆盖，
`rmSync` 幂等（`cleaned` 标志），异常路径不再留 `tmp/measure-execution-prompt-*` 垃圾。

---

## 5. 重复约束清单

> ⚠️ **口径澄清（阻断 6）**：`count` 是**关键字命中数**（正则匹配个数），
> **不是**「同一条规则被表达了几遍」，也不是「有几个规则实例」。
>
> - 旧文档把「隔离/worktree 纪律 = 31」写成「同一约束被提到 31 次」，并当作重复度指标 —— **误读**；
> - 拆解：`worktree.zh.md` 命中 **29** + `minor-batch-verification.zh.md` **1** + 报文骨架 **1**。
>   所以「一条 3653 B 的资产贡献 94% 的重复」这个说法**不成立**：那 29 次是
>   `worktree|隔离` 两个关键字在 8 个 `【…】` 子段落里的出现次数，不是同一句话重复 29 遍。

**关键字命中（全文）：**

| 约束 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| 禁 pnpm | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 不伪绿/如实登记 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| 测试分层 | 1 | 1 | 1 | 3 | 1 | 1 | 1 |
| 隔离/worktree 纪律 | 9 | 31 | 31 | 31 | 31 | 31 | 31 |
| 证据形式 | 2 | 2 | 2 | 2 | 2 | 3 | 2 |
| 禁自行 delivered | 2 | 2 | 2 | 2 | 2 | 2 | 2 |
| `graph_report_status` 调用 | 4 | 3 | 3 | 3 | 3 | 3 | 4 |
| 交回报文骨架 | 2 | 2 | 2 | 2 | 2 | 2 | 2 |

**按八段分摊（S2 样本，段不重叠 ⇒ 分摊和 = 全文命中数，脚本 `xiaosan` 逐项断言）：**

| 约束 | 命中 | 工程约束 | 状态纪律 | 报文要求 |
|---|---|---|---|---|
| 隔离/worktree 纪律 | 31 | **30** | 0 | 1 |
| `graph_report_status` | 3 | 2 | 1 | 0 |
| 证据形式 | 2 | 2 | 0 | 0 |
| 禁自行 delivered | 2 | 2 | 0 | 0 |
| 交回报文骨架 | 2 | 0 | 0 | 2 |
| 测试分层 | 1 | 1 | 0 | 0 |
| 不伪绿/如实登记 | 0 | 0 | 0 | 0 |
| 禁 pnpm | 0 | 0 | 0 | 0 |

> 上表仅列非零段（业务任务 / 上下文 / 验收判据 / 历史返工 四段对所有约束均为 0）。

### 关键发现

1. **「隔离/worktree 纪律」关键字命中 31 次**，其中 **工程约束段独占 30 次**（其余 1 次在报文骨架）
   （`worktree.zh.md` 的 8 个子段落反复重述「worktree 是工作位置隔离不是权限隔离」「禁止在主工作树改代码」
   「不得绕过隔离」）。这是 1.4-C 的第一裁剪目标 —— 但**裁剪依据应是「30 次关键字命中」**，
   而不是「同一规则重复 31 遍」。

2. **「禁 pnpm」在渲染产物中出现 0 次。**
   该约束只存在于 `prompts/usage.zh.md`（主管用 skill，**不注入子代理**）与本仓库 `AGENTS.md`。
   子代理看到的「禁 pnpm」来自 brief/directive 的**运行时文本**，不是框架固定注入。
   这修正了 roadmap 把它列为待查重复项的误判。

   > **待查项订正（v1.4.0-C 加注，不改原 roadmap 消息）**：g-688 已核实：「禁 pnpm」在执行 prompt
   > 中出现 **0 次**，无需裁剪；仓库级软链保护仍有效。修正的是**待查项的前提**，不是版本方向。

3. **「不伪绿/如实登记」仅 0–1 次**，而它是质量红线。
   框架固定注入中对「不得声称未验证」的直接表述偏少。

---

## 6. 极简模式是否仍注入不可用工具的指导

**结论：是，仍注入了 1 个不可用工具。**

| 项 | 值 |
|---|---|
| 极简模式实际放行工具（`toolFilterForRole("executor","minimal")`） | `bash, edit, read, write, graph_report_status, graph_transition` |
| 极简模式 prompt 中**提及**的 `graph_*` 工具 | `graph_list_worktrees`(1，可选), `graph_report_status`(4), `graph_transition`(5) |
| **不可用却仍被指导** | **`graph_list_worktrees`** |
| 来源 | `prompts/worktree.zh.md:3`（`worktreeBlock` 无条件注入，不感知 mode） |

原文（`prompts/worktree.zh.md` 第 3 行）：

> 运行 `git worktree list`（**或 graph_list_worktrees**）确认本次 goal/attempt 对应的工作树路径与分支

### 影响与边界

- 该指导并非纯粹错误：同句提供了 `git worktree list` 作为可用替代（极简模式放行了 `bash`）。
- 但子代理在极简模式下**看不到也调不到** `graph_list_worktrees`，读到「或 graph_list_worktrees」会产生一次无效尝试。
- 修法（留给 1.4-C，不在本目标范围内）：让 `resolveWorktreeGuide` / 渲染层按 mode 过滤该点名。
- 回归守卫已就位：S7 样本 + `minimalMode.unavailableToolsMentioned` 断言。

---

## 7. 冻结的基线数字（后续版本对账用）

以下数值是本 commit 的**冻结基线**。1.4-F 回归守卫应逐项断言；
1.4-B/C/D/E 完成后应重跑并给出相对变化。

### 7.1 总量基线

| 指标 | 冻结值 |
|---|---|
| S1 简单文案（最小固定成本） | **10671 B / 3359 tok** |
| S2 普通 Bug 修复 | **13519 B / 4250 tok** |
| S3 小型功能开发 | **13517 B / 4250 tok** |
| S4 核心模块修改 | **13671 B / 4286 tok** |
| S5 首次返工 | **14167 B / 4446 tok** |
| S6 多轮返工 | **14566 B / 4564 tok** |
| S7 极简模式对照 | **13626 B / 4283 tok** |

> 版本号**定宽 11 字符**后，默认模式与 `--no-variant` 逐字段相等，S6/S7 不再随开关漂移
> （rev-att-003-01 阻断 2 已修）。

### 7.2 固定/可变基线（按字节真实来源）

| 指标 | 冻结值 |
|---|---|
| **框架固定占比区间（S1–S6）** | **94.26% – 98.34%** |
| **框架固定占比中位数（S1–S6）** | **97.04%**（6 样本中位；中间对为 S4 96.50% 与 S2 97.57%，均值 97.035% → 97.04%） |
| 执行内容绝对量区间（S1–S6） | **177 B – 836 B** |
| S2 执行内容 | **328 B**（brief 98 + 验收 90 + 描述 63 + 判据 77） |
| S4 执行内容 | **479 B**（brief 87 + 验收 69 + 描述 55 + 判据 60 + 卡片 208） |
| S5 执行内容 | **529 B**（brief 60 + 验收 46 + 描述 38 + 判据 45 + handoff 340） |
| 同配置边际（S2→S6） | Δtotal **1047**，Δ执行 **508**，Δ框架 **539** |
| 「工程约束」段字节（隔离任务） | **8531 B** |
| 「工程约束」段字节（微改未隔离） | **5751 B** |

> **中位数口径**：中位数是**六个样本**框架占比的中位数（94.26、96.27、96.50、97.57、98.22、98.34），
> 中间两项 96.50（S4）与 97.57（S2）取均值 = 97.035 → **97.04%**。
> 它**不是** S2 的单点值（S2 单点 = **97.57%**，见下方口径说明），两者**不可混用**。

### 对外口径（主管已定，三者关系不得混淆）

| 表述 | 数值 | 可信度与用法 |
|---|---|---|
| **主打单点（S2）** | **328 B / 97.57%** | 唯一被**两条独立路径**验证过的数字（本脚本 + 复核方独立复算），对外引用首选 |
| **六样本中位数** | **97.04%** | 代表六类任务的典型值；引用时**必须标注「六样本中位数」**，不得当作 S2 |
| **区间** | **94.26% – 98.34%** | 稳健性表述；对应 S6（多轮返工，最坏）到 S1（微改，最好） |

> ⚠️ 读者不得把 97.04% 读作「S2 是 97.04%」：S2 实测是 97.57%，中位数偏低是因为
> S4/S5/S6 这三个返工/高风险样本的执行内容更大。

### 7.3 八段基线（隔离任务，S2）

| 段 | 字节 | token | 强制要求 | 必须调用 |
|---|---|---|---|---|
| 业务任务 | 1219 | 380 | 0 | 0 |
| 上下文材料 | 250 | 80 | 0 | 0 |
| 验收判据 | 944 | 288 | 0 | 0 |
| 历史与返工 | 282 | 90 | 0 | 0 |
| 工程约束 | 8531 | 2691 | 17 | 4 |
| 状态汇报纪律 | 212 | 65 | 1 | 0 |
| 尾注警告 | 109 | 33 | 0 | 0 |
| 交付报文要求 | 1970 | 623 | 1 | 0 |
| 段间分隔符 | 2 | — | — | — |

### 7.4 重复约束基线（S2）

| 约束 | 冻结值（关键字命中数） | 其中「工程约束」段 |
|---|---|---|
| 隔离/worktree 纪律 | 31 | 30 |
| `graph_report_status` | 3 | 2 |
| 证据形式 | 2 | 2 |
| 禁自行 delivered | 2 | 2 |
| 交回报文骨架 | 2 | 0 |
| 测试分层 | 1 | 1 |
| 不伪绿/如实登记 | 0 | 0 |
| 禁 pnpm | 0 | 0 |
| 极简模式不可用工具 | 1 个（`graph_list_worktrees`） | — |

### 7.5 已知局限与待办（不阻塞本目标）

| # | 事项 | 现状与影响 | 待办 |
|---|---|---|---|
| 1 | **探针 workspace 实际 dirty** | `ops.init` 会向 `.gitignore` 追加 `.worktrees/`，导致 `cleanliness=dirty` 告警。当前 7 个样本均**显式传 `worktree`**，数值不受影响；但若将来新增依赖「自动解析隔离」的样本，会被 dirty 状态带偏。 | 未来样本需修 fixture：推进位前先提交 `.gitignore`，或显式传 `worktree`。 |
| 2 | **attempt / goal ID 定宽** | `att-`/`g-` 前缀 ID **定宽 3 位**（`padStart(3,"0")`，attempt ID 见 `core/ops.ts:9431`，goal ID 见 `core/ops.ts:3655`），`att-001 … att-999` 都是 7 字符；只有到 **`att-1000`/`g-1000` 才开始变宽**（8 字符）。`att-010` 与 `att-009` 等宽，均不产生额外字节。 | 无需修；记住变宽阈值是 1000 而非 10。 |
| 3 | **goal 字段归一化只改报告，不改 prompt** | 报告里的 `samples[*].goal` 用**稳定合成键** `s1…s7`；渲染产物内真实为 `g-007` 这类**同宽不同内容**的 ID。故两次运行之间**原始 prompt 字符串可能不同（ID 数字不同）但字节数相等**，冻结指标按字节对齐即可。 | 1.4-F 做**深比较**时应只比对归一化后的报告字段，不要拿原始 prompt 字符串逐字节比；比字节数安全。 |

---

## 7.6 profile 口径与 1.4-F 基线锚点（v1.4.0-B / g-689 追加）

> 本节由 1.4-B 追加，**不改动 §2–§7 的 g-688 冻结数字**：那些数字仍然是「未经任何配置」
> 的默认档实测值，只是现在被明确定义为「`standard` 档」。

### 7.6.1 为什么必须有 profile 维度

三层骨架落地后，第二层（执行纪律）的密度由 `execution_profile` 三档决定：
`minimal` / `standard` / `guided`。只测默认档会得出一个**片面结论**——
骨架让默认档涨了 563 B（+17 一层标题 +17 二层标题 +131 标准纪律前缀 +398 三层 isolated），
却看不到 `minimal` 档实际**省了 1677 B**（纯净口径，见 §7.6.3）。只报涨不报降，等于把
「可切换」这个核心卖点测丢。

> 这 563 B 与 1677 B 是**两个不同轴**的量，不要相减或对冲：563 B 是骨架在**同一档（standard）**
> 内造出的增量，1677 B 是**同一时刻跨档**切换的收益。锚点口径见 §7.6.2。

### 7.6.2 基线锚点 = 骨架落地后的 `standard` 快照（定死）

**两套数字都记，不要混用**：

| 口径 | 用途 | 数字 |
|---|---|---|
| **1.4-F 闸门基准** = 骨架落地后的 `standard` 快照 | 1.4-F 的相等断言拿它做基准 | `S1=11103 S2=14082 S3=14080 S4=14448 S5=14896 S6=15295 S7=14189` |
| **骨架前参照** = g-688 冻结值（§7.1） | 只用来量化骨架成本，**不是**闸门基准 | `S1=10671 … S2=13519 … S6=14566` |
| **已知骨架成本** | 1.4-C（条件裁剪）的**回收目标** | `S2` 上 **+563 B**（三处标题/前缀/三层 isolated 段累计） |

**为什么必须两条都记**：

- 若 1.4-F 直接以 §7.1 冻结值做相等断言，**一落地就红** —— 那会把 1.4-B 的**合法增量**
  （三层骨架自己造出来的 17+17+131+398 B）错当回归，等于逼后来者删功能或放宽断言。
- 但只记新快照、不记「+563 B 待回收」，这 563 B 就会**永久沉淀**成新的既成事实，
  1.4-C 也就没有可核对的回收目标。
- 所以：**闸门对齐新快照，回收目标对齐旧参照**，两个方向都有明确落点。

| 项 | 值 | 理由 |
|---|---|---|
| 锚点档位 | **`standard`** | ① 它是未配置 `execution_profile` 时的**实际默认**（`DEFAULT_EXECUTION_PROFILE`），任何用户不配置也能复现；② 与 g-688 测量时**同口径**（g-688 还没有 profile 开关，产出的就是现在的 standard）；③ 以 `minimal` 作锚会把「用户主动切换后才有的更省」混进基线，以 `guided` 作锚会把主动加码算成回归。 |
| 锚点来源 | `dispatch` 返回的 `execution_profile === "standard"` 且 `execution_profile_source === "default"` | 脚本对每个样本**断言**这一点（`standardAnchor`）。 |
| **该断言能防什么** | 只防「**配置来源**漂移」（例如被误配置成 minimal/guided，或来源不再是 default） | 见下行边界。 |
| **该断言不能防什么** | **字节/内容漂移**。骨架带来的 `S2: 13519 → 14082`（+563 B）是内容漂移，**这条断言照过**。 | 字面对账用 §7.6.2 的锚点表 + `--json` 的 `standardSnapshot`；不要把 `baselineAnchor` 说成「数值没变」的守卫。 |


### 7.6.3 三档实测（`--profiles`，7 样本 × zh，单位 B）

> 本节数字为 **g-689 att-003 修复夹具泄漏后**的实测（`--no-variant`）。
> **修复前**的数字（S1–S6 minimal 省 1446、S7 省 1677）**是错的**，原因见本节末尾「修复前的失真」。

| 样本 | 一层（三档逐字相同） | minimal 总/二层 | standard 总/二层 | guided 总/二层 | 三层（三档逐字相同） | minimal 省 |
|---|---|---|---|---|---|---|
| S1 简单文案 | 2856 | 9426 / 4222 | 11103 / 5899 | 12350 / 7146 | 2348 | **1677** |
| S2 普通 Bug | 2924 | 12405 / 7002 | 14082 / 8679 | 15329 / 9926 | 2479 | **1677** |
| S3 小型功能 | 2922 | 12403 / 7002 | 14080 / 8679 | 15327 / 9926 | 2479 | **1677** |
| S4 核心模块 | 3076 | 12771 / 7002 | 14448 / 8679 | 15695 / 9926 | 2693 | **1677** |
| S5 首次返工 | 3572 | 13219 / 7002 | 14896 / 8679 | 16143 / 9926 | 2645 | **1677** |
| S6 多轮返工 | 3971 | 13618 / 7002 | 15295 / 8679 | 16542 / 9926 | 2645 | **1677** |
| S7 极简对照 | 3031 | 12512 / 7002 | 14189 / 8679 | 15436 / 9926 | 2479 | **1677** |

读法：
- **一层（`## 当前任务` 段）七样本三档逐字相同**（脚本断言 `tier1IdenticalAcrossProfiles`，
  实测字节如上）。profile 只决定第二层密度 —— 第一层有任何档间差就是测量夹具或产品漏了配置隔离。
- 第二层字节 = 三段切分中的 `## 执行要求` 段，三档**严格递增**
  （7002 → 8679 → 9926，S1 因无 worktree 块略低），证明密度真的不同而不是同名不同文。
- 「三层」列是 `## 条件性约束` 起至末尾的字节，**三档逐字相同**（`tier3IdenticalAcrossProfiles`）：
  profile 不得干预第三层。
- **`minimal` 稳定省 1677 B，七个样本完全一致**，且差分**全部**落在第二层
  （`minimalSavesTier2Bytes` 也是 1677）。省的量不随样本、第三层内容或 mode 变化。
- 三档 × zh/en 的五条不可裁剪项均由 `missingExecutionProfileCoreItems` 断言齐全。

#### 修复前的失真（为什么旧表是错的）

旧表写 `S1–S6 minimal 省 1446`、`S7 省 1677`，并解释成
「S7 省得多是因为它额外挂 minimal 工具面策略段」—— **归因方向正好相反**。

真实机制（已用负向对照复现）：`dispatchSample` 早期**只写 `project.yaml` 不清**。
S7 是唯一声明 `projectMode:"minimal"` 的样本且排在主循环最后，于是主循环结束后
`profileMatrix()` 给 S1–S6 派发 minimal/guided 时，`executor.mode` 还是 S7 落下的 `minimal`，
S1–S6 的两档 prompt 各**多带 231 B**「## 子代理执行模式（minimal）」策略段（standard 那次没有）。
结果：

- S1–S6 的 minimal 被虚增 231 B ⇒ 报出的「省 1446」= 真实 1677 − 231；
- S7 本来就是 minimal mode，三档都带这段，反而**没受影响**，于是显出「1677」这个真值。

⇒ **不是「S7 多省了」，是「S1–S6 被泄漏多算了 231 B」。** 修复后七样本一视同仁为 1677。


### 7.6.4 1.4-F 回归守卫应断言什么

1. **锚点对齐「骨架后快照」**：不带 `--profiles` 的默认口径逐项等于 §7.6.2 的
   1.4-F 闸门基准（`S1=11103 S2=14082 S3=14080 S4=14448 S5=14896 S6=15295 S7=14189`），
   且每样本 `execution_profile === "standard"` / `source === "default"`。
   **不要**拿 §7.1 的骨架前冻结值做相等断言 —— 一落地就红（见 §7.6.2）。
2. **三档可切且不等**：`--profiles` 下每样本 `profilesDispatchable`、
   **`tier1IdenticalAcrossProfiles`**、`tier2StrictlyIncreasing`、
   `tier3IdenticalAcrossProfiles`、`coreItemsComplete` 全为真。
   `tier1IdenticalAcrossProfiles` 是**夹具配置泄漏的守卫**：跨档第一层必须逐字相等，
   仅第二层应变化；样本间粘配置会让它直接判红（旧版缺此断言，泄漏静默通过）。
3. **只比 `tier2Bytes` 的档间差**，不要用 `totalBytes` 差跨版本对账（第一/三层变动会混进来）。
   纯净口径下 `minimal` 省 **1677 B**，且与 `tier2Bytes` 的档间差完全相同。

> `--profiles` 专属产物：顶层 `profileMatrix` / `profileAssertions` 两个字段。
> 默认模式（不带 `--profiles`）**不产生**这两个字段。
>
> ⚠️ 但**默认模式的 `--json` 输出并非与引入 profile 之前逐字节相同**（旧文案如此声称，
> 实测不符）。默认模式确实新增了：顶层 **`baselineAnchor`** 与 **`standardSnapshot`**，
> 以及 `samples[*]` 内的 **`executionProfile`** / **`executionProfileSource`** / **`tiers`**。
> 除这些新增字段外，既有字段名称与数值不变，§2–§7 的冻结**数值**仍可逐项对账；
> **同一 commit 连跑两次默认 `--json` 仍逐字节相等**（可复现性不变量成立）。


## 7.7 v1.4.0-C 条件裁剪的实测对账（g-704 att-002；att-003 数字订正）

> **att-003 订正记录（必读）**：本节初版（att-002）写的 S2 / 七样本快照**S2–S7 各偏大 66 B，S1 未变**，
> §7.7.1 的「1.4-B 锚点」列与「合并摘要行 3 次→2 次」的归因也各有错误，att-003 已按独立复算真值重填。
> 订正范围与逐项对照见 §7.7.4。**1.4-F 会引用本节当锚点，66 B 的系统误差一旦固化进闸门，
> 之后所有「是否增长」的判断都会带这个偏差**，故这不是排版问题。

> 本节是 1.4-C 落地的**实测留档**，不是新的冻结基线：真正要对账的参照仍是 §7.1 / §7.4
> 的 **g-688 冻结值**（单 prompt `worktree|隔离` **31** 次、工程约束段 **30** 次、
> `worktree.zh.md` 合并口径 **29** 次 / 3653 B、S2 = 13519 B）。
> 历史教训：att-001 把「基线」写成 1.4-B 骨架之后的实测值 36 并用 `< 36` 通过，
> 等于把判据改写成自己能过的样子（`rev-att-001-01` 阻断 1）。**基线只取 g-688。**

### 7.7.1 命中数（合并口径 = `worktree|隔离` 两关键字总数，同 `measure` 的 `isolation` 约束）

「工程约束段」口径 = 第二层里的工程约束正文（`## 通用执行纪律` → `## 条件性约束` 之前）；
第三层条件性约束（`- **独立工作树**…`，固定 **3** 次）单列、不计入该档。

| 口径 | g-688 基线 | 1.4-B 锚点（51da684） | 1.4-C 落地（本版） |
|---|---:|---:|---:|
| 单 prompt（S2 形状） | **31** | **36** | **28** |
| ├ 工程约束段 | **30** | **32** | **24** |
| ├ 条件性约束（第三层） | — | **3** | **3** |
| └ 报文骨架段（固定 1） | 1 | 1 | 1 |
| `worktree.zh.md` 资产 | **29** | **29** | **21** |
| `worktree.en.md` 资产 | — | **35** | **23** |

「1.4-B 锚点」列的来源与局限（att-003 补记，必读）：

- 该列**不是**从 paper 推算的，而是把 `49d7f8a` 的 6 个资产
  （`execution-profile-discipline.{zh,en}.md`、`minor-task.{zh,en}.md`、`worktree.{zh,en}.md`）
  逐字替换成 `51da684` 版本后，**跑同一条 `measure` 链路实得**。
- **可复算性自证**：这样测出的 S1–S6 = `11103 / 14082 / 14080 / 14448 / 14896 / 15295`，
  与 §7.6.2 独立记录的 1.4-B 标准档快照**逐项相等** —— 说明这确实复现了 `51da684` 的渲染，不是另一次测量。
  （S7 = 14160，见下条局限。）
- **局限**：资产替换只覆盖 `prompts/*.md`，因此若 `51da684` 之后另有**代码侧**改动影响 S7 的极简工具面，
  本列对该样本不完整。S7 实测 14160 而 §7.6.2 记 14189（差 29 B），其成因**未经定位**，
  故 **S7 锚点不列入本节命中数表；S1–S6 不受影响**（S7 实数 14160，§7.6.2 记 14189，差 29 B）。
- `worktree.zh.md` 单元的 **3653 B / 29 次**可直接由 `git show 51da684:prompts/worktree.zh.md` 复算
  （`wc -c` 与 `grep -o -E 'worktree|隔离' | wc -l`）；旧版此处写的 `32 / 28 / 34` 无法由该文件复算，是错误的。

支出来源（att-003 重新归因）：

- **合并摘要行：新旧都是 2 次，不是「3 → 2」。** `execution-profile-discipline.zh.md` 的摘要行
  1.4-B 写作 `【工作树隔离】只在 dispatch 的 worktree 内工作，**main 只读**。【判据完整性】…`，
  1.4-C 改为 `【工作树隔离 / 判据完整性】worktree 内工作、main 只读；…`，
  两行按本口径各命中 **2** 次（`工作树隔离` + `worktree`）。改成标题形态是**为对齐
  `core/ops.ts` 的 `EXECUTION_PROFILE_CORE_ANCHORS` 两个锚点**，**不贡献任何命中数下降**。
  （旧版「3 次→2 次」的说法不成立。）
- **相对 1.4-B 单 prompt 共降 8 次（36 → 28），全部来自 `worktree.zh.md` 的 29 → 21。** 删掉的是与第一行 / 第三行重复的
  `.worktrees/g-<goal-number>-att-<NN>` 三处列举（命名约定改由第一行承载）。
  另：att-001 → att-002 的**中间增量**是 4 次（`worktree.zh.md` 25 → 21，其中 25 来自 `8a515ab` 版资产），
  那是两轮之间的过程量，**不是** 1.4-B → 1.4-C 的降幅。
- 交叉核对：工作树资产 29 → 21（**−8**）＋ 纪律资产 16 → 16（**0**）＋ minor-task 7 → 7（**0**）
  = **−8**，与 §7.7.2 的字节下降同向，也与单 prompt 36 → 28 的落差一致（渲染侧同一批删改）。


### 7.7.2 字节（S2，zh，`--profiles` 关闭的默认口径）

| 参照 | 值 |
|---|---:|
| 1.4-B 锚点（51da684） | 14082 |
| g-688 冻结基线 | 13519 |
| **1.4-C 落地（本版）** | **13123**（回收 959 B，比 g-688 低 396 B） |

七样本标准档快照（本版实测，`--no-variant` 默认口径，`standardSnapshot`）：
`S1=11141 S2=13123 S3=13121 S4=13489 S5=13937 S6=14336 S7=13230`。

> att-003 订正：初版写 `S2=13189`、回收 `893 B`、低 `330 B`，七样本 `S1=11141 S2=13189 S3=13187
> S4=13555 S5=14003 S6=14402 S7=13296` —— **S2–S7 各项整体偏大 66 B**（S1 恰好无误，
> 所以按比例看不出来）。真值以本表为准，两次数值差异逐项见 §7.7.4。

### 7.7.3 极简模式工具面：两条路径都必须扫

`measure` 的 `minimalMode.unavailableToolsMentioned` 原先**只扫主循环**（S7 的 standard 档），
`--profiles` 矩阵里 S7 的 minimal / guided 两行从未被扫过，于是
`execution-profile-discipline.*.md` 的 guided 片段仍写 `graph_list_worktrees` 却自报 `[]`
（与 g-689「S7 projectMode 污染 S1–S6」同类：测量只覆盖主路径）。
现在矩阵路径的 `unavailableToolsByProfile` 并入总账，`--profiles` 的通过条件包含
`unavailableTools === []`；同一处也用了「只用 shell 命令」的表述，**不再点名任何具体工具**，
故 minimal × guided 组合下 `graph_list_worktrees` 实测为 **0**。

### 7.7.4 att-003 订正对照表（旧值 → 真值）

真值来源：`node scripts/measure-execution-prompt.mjs --no-variant --json`（同 commit 连跑两次 `standardSnapshot` 逐项相等）。

| 项 | att-002 旧值 | att-003 真值 | 差值 | 判定依据 |
|---|---:|---:|---:|---|
| S1 | 11141 | **11141** | 0 | `standardSnapshot.S1` |
| S2 | 13189 | **13123** | −66 | `standardSnapshot.S2` |
| S3 | 13187 | **13121** | −66 | `standardSnapshot.S3` |
| S4 | 13555 | **13489** | −66 | `standardSnapshot.S4` |
| S5 | 14003 | **13937** | −66 | `standardSnapshot.S5` |
| S6 | 14402 | **14336** | −66 | `standardSnapshot.S6` |
| S7 | 13296 | **13230** | −66 | `standardSnapshot.S7` |
| 相对 1.4-B 回收 | 893 B | **959 B** | +66 | `14082 − 13123` |
| 相对 g-688 低 | 330 B | **396 B** | +66 | `13519 − 13123` |
| `worktree.zh.md`（1.4-B） | 34 次 | **29 次 / 3653 B** | −5 | `git show 51da684:prompts/worktree.zh.md` 直接复算 |
| `worktree.en.md`（1.4-B） | 42 次 | **35 次 / 4414 B** | −7 | 同上（en） |
| 合并摘要行 | 3 次 → 2 次 | **2 次 → 2 次** | 0 | 两版该行各命中 2 次 |

订正**不改变任何冻结数字**（§2–§7.6 未动），也**不改变「基线只取 g-688」这条纪律**：
变的只是 1.4-C 落地值本身，而它本来就该等于可复算的实测值。

### 7.7.5 这条判据的自动回归守在哪里、不在哪里（att-003 记录）

**必须知道的一件事**：判据 3（极简模式工具面）的**单测并不是「真实派发」的等价守卫**。

- `core/tests/execution-conditional-g704.test.ts` 的「minimal × guided」用例，形状是
  `dropUnavailableWorktreeTools(\`${body}\n${guide}\`, "minimal")` —— **先过滤，再断言**。
- 而真实派发（`dsh-graph-host/index.js:9304`）只对 `worktreeBlock` 调用了该过滤：
  `dropUnavailableWorktreeTools(resolveWorktreeGuide(...), effModeRes.mode)`，
  **纪律正文（`renderExecutionDiscipline` 产物）不经过这个过滤**。
- ⇒ **若未来 guided 资产正文重新写入 `graph_list_worktrees`，该单测仍可能保持绿色**，
  而真实极简派发会把不可用工具名送回子代理。

**真正的兜底在 `measure --profiles`**：`profileMatrix` 的 `unavailableToolsByProfile`
扫的是**真实渲染出的 prompt 全文**（过滤后、无二次过滤，见 `scripts/measure-execution-prompt.mjs`
的 `unavailableToolsByProfile` 构造与并账），故资产正文写回工具名时它会红。

| 守卫 | 覆盖什么 | 覆盖不到什么 |
|---|---|---|
| 单测 `execution-conditional-g704` | 过滤函数本身的效果；资产当前**措辞**不含工具名 | **纪律正文**在真实派发中未经过滤这一事实 |
| `measure --profiles`（`unavailableToolsByProfile`） | 真实渲染全文的工具面（含纪律正文） | 不是单测，跑得慢，不进日常层 |

结论：**不要把该单测当「已覆盖」**。1.4-F 引入回归闸门时，应把
`unavailableTools === []`（`--profiles` 口径）列为判据 3 的主守卫，单测只作为快速内环。

---

## 7.8 v1.4.0-D 返工上下文优化的实测对账（g-705 att-001）

> 本节是 1.4-D 落地的**实测留档，不是新的冻结基线**：真正要对账的参照仍是 §7.1 / §7.4 的
> **g-688 冻结值**，以及 §7.6.2 的 1.4-B 标准档锚点。数字全部由
> `node scripts/measure-execution-prompt.mjs --no-variant --json --out <file>` 直接产出，
> **不手抄**（§7.7 的 66 B 漂移就是手抄造成的）。

### 7.8.1 返工派发的四类分区（结构）

| 类 | 产物位置 | 内容来源 |
|---|---|---|
| **当前要求** | 第一层：brief → `### 已经确定的事实（保留内容）` → `### 已确认失败` → `### 禁止重复` → `### 验证要求` | brief；handoff 的 baseline / failures / constraints / verification |
| **可选参考资料** | `## 可选参考资料（有需要再看，不产生 action）` 及其后的历史段 | 历史卡片（`## 历史卡片`）、历史 handoff 残留 |

构图要点（都被负向对照验证过）：

- **返工形态的触发**要求真实派发**带结构化 handoff 字段**（`handoffFields`）。只有一段手写
  handoff 文本时不切分区 —— 否则三栏内容无处可取，产物会出现一个只剩「没有登记保留项」的空区，
  并把原始历史段藏起来（g-228 的聚合契约因此变红）。
- 历史段**不删除**，但已由分区承载的行（失败项 / 禁止项 / 保留项 / 验收命令）在历史段里**摘掉**，
  避免同一句话进两个分区；`## 历史 handoff` 标题、`## 历史卡片` 与「仅供理解，非任务」声明逐字保留
  （g-150 出处契约 + g-401 反伪装枚举的锚点）。
- 参考区在**第二层之前**（属第一层收尾），因此不侵入第三层 —— 早期把它放在纪律段之后，
  `--profiles` 的 `tier3IdenticalAcrossProfiles` 对唯一的返工+卡片样本 S6 变红（负向对照抓到）。
- 分区标题与来源行是**框架自己渲染的**，逐字保留；只有用户材料过反伪装
  （否则框架标题会被自己改写成 `### in-text: …`，用户材料里的伪造标题则会漏网 —— 两个方向都实测踩过）。

### 7.8.2 字节（zh，`standard` 档，`--no-variant` 默认口径）

| 样本 | 1.4-C 落地（§7.7.2） | **1.4-D 落地（本版）** | 差值 |
|---|---:|---:|---:|
| S1 简单文案修改 | 11141 | **11141** | 0 |
| S2 普通 Bug 修复 | 13123 | **13123** | 0 |
| S3 小型功能开发 | 13121 | **13121** | 0 |
| S4 核心模块修改 | 13489 | **13489** | 0 |
| S5 首次返工 | 13937 | **14840** | **+903** |
| S6 多轮返工 | 14336 | **15248** | **+912** |
| S7 极简模式对照 | 13230 | **13230** | 0 |

**非返工样本（S1–S4、S7）逐字节不变** —— 这就是判据 5「结构不膨胀」的机器证据：分区只在
返工形态出现。**返工样本 S5/S6 各增约 0.9 KB**，增量全部来自四类分区的标题、引导句与出处行
（内容本身原本就在产物里，只是散落在历史段中）。这是**有意换取**的：把「已确认失败 / 禁止重复」
从一段历史散文里提出来单独成区，正是 1.4-D 的目的；历史段里被摘掉的重复行只回收其中的一部分。

### 7.8.3 三档不变式（`--profiles`）

7 个样本全部满足：`tier1IdenticalAcrossProfiles` / `tier3IdenticalAcrossProfiles` /
`tier2StrictlyIncreasing` / `coreItemsComplete` 均 true，`measure` 退出码 0。
第三层字节**不随档变化、也不随返工分区变化**（S5 三档 tier3 = 2645）。

### 7.8.4 这条判据的自动回归守在哪

| 守卫 | 覆盖 | 覆盖不到 |
|---|---|---|
| `core/tests/execution-rework-zones-g705.test.ts`（shakedown） | 分区边界/归属/去重/不侵入第三层/首次派发无分区/三档五条齐全 | 真实宿主下的端到端形态 |
| `core/tests/mutations/g705-rework-zones.mut.ts` + `scripts/g705-rework-mutation-check.mjs` | **8 条**定点变异全部被判红（一次性，不进日常层） | 不是日常回归 |
| `measure --profiles` | 真实渲染全文的三档不变式与字节 | 不是单测，跑得慢，不进日常层 |

变异套件首轮实测抓到**两个真实缺陷**，已修并从回归里守住：`no-dedup`（历史段去重失效，原用例只
测纯函数）与 `reference-into-tier3`（参考区位置导致第三层随档漂移）。

## 8. 测量脚本

`scripts/measure-execution-prompt.mjs`

```bash
# 前置：需先构建 dist/
bash scripts/build.sh
# 人类可读摘要（exit 0 = 全绿）
node scripts/measure-execution-prompt.mjs
# 机器可读（1.4-F 断言用）；两次运行应逐字节相等
node scripts/measure-execution-prompt.mjs --json --out tmp/baseline.json
# 落盘原始渲染产物（人工核验分段边界用）
node scripts/measure-execution-prompt.mjs --dump-dir tmp/dump
# 跳过 brief 加长变体（更快的回归用）
node scripts/measure-execution-prompt.mjs --no-variant
# 负向对照 D：禁用 handoff 认领（**期望 exit=1**，S5/S6 各报 droppedBytes=340）
node scripts/measure-execution-prompt.mjs --no-variant --break-handoff-claim
# 三档 profile 对照矩阵（v1.4.0-B；见 §7.6）
node scripts/measure-execution-prompt.mjs --no-variant --profiles
```

脚本设计要点（供 1.4-F 复用与维护）：

1. **走真实链路**：调 `graph_start_attempt.execute()`，而不是直接调 `formatAttemptPrompt`。
   工作区前置（版本基线分支）与准入不变式都是真的。
2. **捕获最末一跳**：拦 `subagents.startActivation(spec)`，按 `ContentBlock[]` 取 `.text`。
   缺失/空串直接抛错，**绝不产出 0 字节的伪绿数据**。
3. **断言而非沉默**：`coveredExact` / `marksPresent` / `everyInputAttributed` / `xiaosan` / `briefVerbatim`
   任一失败即 `exit=1`。**`everyInputAttributed` 是唯一归属断言**；`spansDisjoint` 因构造恒真已删除。
4. **不读宿主全局配置**：探针不提供 `profileContext` / 全局 settings 作用域。
5. **清理在异常路径同样生效**：`process.on("exit")` + 信号处理器 + 幂等 `rmSync`。
6. **字节口径陷阱（本版实测踩中并修复）**：span 区间用**字符**索引定位，
   但字节指标必须取 `Buffer.byteLength(切片)` —— 不能拿 `end - start`。
   CJK 每字 3 字节，混用会把执行内容系统性低估至 1/3（实测 52 vs 98）。脚本已修正并留注释。

---

## 9. 判据对应

| 判据 | 达成 | 证据指向 |
|---|---|---|
| 1 渲染路径溯源完整（file:line、顺序、条件注入） | ✅ | §1.1–§1.5（行号逐条 `sed -n` 核对） |
| 2 基于真实渲染产物 | ✅ | §1.1 链第 10 步捕获；§8 设计要点 1–2 |
| 3 八段分解表完整（字节/token/强制条数/管理工具数） | ✅ | §2.1–§2.4（管理工具按 required/optional/quoted/desc 分类） |
| 4 六类样本齐全、数据可复现 | ✅ | §2、§4（两次 `--json` 逐字节相等） |
| 5 固定 vs 任务特定比例 | ✅ | §3.2（**94.26%–98.34% 框架 / 六样本中位数 97.04%**，按字节真实来源；S2 单点 97.57%） |
| 6 重复约束清单 | ✅ | §5（含关键字命中的八段分摊与口径澄清） |
| 7 可复跑脚本供 1.4-F 复用 | ✅ | §8 + §4 四组负向对照（A/B/C/D，含重叠吞噬 C 与 handoff 认领 D） |
| 8 零行为改动 | ✅ | `git diff --stat 6646323 2b99cdc -- prompts/ core/ dsh-graph-host/ dist/` 为空（diff 仅 `docs/`、`scripts/` 两路径） |
| 9 不伪绿（结论挂命令与输出） | ✅ | 每个数字来自 `--json` 实测；§4 负向对照四条；恒真断言（`attributedWithinTotal`/`spansDisjoint`）已删除 |
