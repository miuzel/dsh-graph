# 执行提示词成本基线（v1.4.0-A / g-688）

> **本目标是纯测量**：不改 `prompts/`、不改 `core/` 注入逻辑、不改任何行为。
> 本文所有数字都来自**真实渲染产物**（经 `dispatchExecutionAttempt` 派发链路捕获的最终 prompt），
> 不是模板源文件字节数。复跑：`node scripts/measure-execution-prompt.mjs`。

| 项 | 值 |
|---|---|
| 测量基线 commit | `ddb2d5e`（分支 `g-688-att-02`，基线 `main@1339612`） |
| 测量脚本 | `scripts/measure-execution-prompt.mjs` |
| 脚本退出码 | `0`（7 类样本全部渲染成功且不变式成立） |
| 可复现性 | 连续两次独立运行，`samples` / `minimalMode` / `assertions` 逐字段相等 |
| token 口径 | CJK 字符 1 token/字，其余 4 字节/token（固定口径，跨版本可直接对账） |

---

## 1. 渲染路径溯源（file:line）

执行子代理读到的 prompt **不是**任何单一模板文件，而是下面这条链在派发时刻装配出来的字符串。
所有行号以 `ddb2d5e` 的 `dsh-graph-host/index.js` / `core/ops.ts` 为准。

### 1.1 调用链（工具入口 → 宿主激活）

| # | 位置 | 作用 |
|---|---|---|
| 1 | `dsh-graph-host/index.js:13582` | `ctx.tools.register({ ...t.def, execute: (args, exec) => t.run(args, exec) })` — 工具注册 |
| 2 | `dsh-graph-host/index.js:10776` | `graph_start_attempt.run` → `await dispatchExecutionAttempt({...})` |
| 3 | `dsh-graph-host/index.js:8896` | `const dispatchExecutionAttempt = async ({...})` — 派发核心（唯一收口） |
| 4 | `dsh-graph-host/index.js:9194` | `const prompt = formatAttemptPrompt({...})` — **最终渲染点** |
| 5 | `dsh-graph-host/index.js:7390` | `export function formatAttemptPrompt({...})` — zh 渲染器（`:7310` 为 en 对偶） |
| 6 | `dsh-graph-host/index.js:7473` | 渲染器**唯一的拼装返回语句**（顺序见 §1.3） |
| 7 | `dsh-graph-host/index.js:9332` | `startSubagentCompat(subagents, { prompt: text(prompt), ... })` |
| 8 | `dsh-graph-host/index.js:6159` | `const text = (s) => [{ type: "text", text: s }]` — prompt 包成 `ContentBlock[]` |
| 9 | `dsh-graph-host/index.js:863` | `buildSubagentActivationSpec(payload)` — 扁平化为宿主 spec |
| 10 | `dsh-graph-host/index.js:875` | `subagents.startActivation(spec)` — **子代理真正收到的文本** |

> 测量脚本正是在第 10 步捕获 `spec.prompt`（`ContentBlock[]`，按 `.text` 拼接），
> 因此测得的是「子代理真正读到的字节」，而非模板字节。

### 1.2 各片段的来源与读取点

| 片段 | 构造位置 | 资产真源 | 注入条件 |
|---|---|---|---|
| 定位段 | `index.js:7429` `positioning` | `prompts/attempt-instructions.zh.md`（`positioningLine1/2`、`goalRelPlain/Inlined` 短语） | 恒定 |
| 本次 brief 段 | `index.js:7444` `current` | 同上（`briefHeading`/`briefOnlySource`/`briefPriority`）+ 运行时 `attempt_brief`/`directive` | 恒定 |
| 目标描述 + 质量判据 | `index.js:8982` `targetContext` | 运行时读 `goal.md` 的「目标描述」「质量判据」小节 | goal.md 存在时 |
| 覆盖声明 | `index.js:7454` `override` | `attempt-instructions.zh.md` 短语 + `task_type`/`baseline_commit`/`source_attempt`/`acceptance_items` | 恒定 |
| 模式策略段 | `index.js:9110` `modeStrategySection` | `prompts/subagent-mode.zh.md`（经 `core/ops.ts:1756` `SUBAGENT_MODE_PROMPTS`） | **仅 `mode=minimal`**；standard 为 `""` 不注入 |
| 历史 handoff | `index.js:7467` | `core/ops.ts:7356` `formatReviewedAttemptHandoffsSection` | **仅当存在 `status: confirmed` 的 `handoff.md`** |
| 历史卡片 | `index.js:7469` | `core/ops.ts:6952` `formatHarvestedCardsSection` | 恒定（无卡时注入「未提供」占位段） |
| 状态字段纪律 | `index.js:7471` `structuredStateInstruction` | `attempt-instructions.zh.md` 的 `structuredState` 短语 | 恒定 |
| 通用执行纪律 | `index.js:7277` `formatAttemptDiscipline` | `prompts/executor-discipline.zh.md`（`index.js:6586` 读取） | 恒定 |
| └ 隔离说明（worktree） | `index.js:7291` | `resolveWorktreeGuide`（`index.js:6947`）三选一 | 按 `goal.type`×`isWorktree` |
| └ worktree 文案 | 同上 | `prompts/worktree.zh.md`（3653 B） | `isWorktree === true` |
| └ 微改快速通道 | 同上 | `prompts/minor-task.zh.md`（872 B） | `goal.type ∈ {patch, chore}` 且未隔离 |
| └ 无隔离说明 | 同上 | `prompts/no-isolation.zh.md`（628 B） | 其它（非微改类型且未隔离） |
| └ 子代理补充提示词 | `index.js:7286` | profile 全局 / workspace 覆盖（`resolveSubagentPrompt`） | 仅当配置了补充提示词 |
| └ 小改动批量豁免 | `index.js:9093` | `prompts/minor-batch-verification.zh.md`（1983 B） | **默认开启**；仅显式 `false` 关闭 |
| └ Agent Teams 契约 | `index.js:9074` | `prompts/agent-teams-contract.zh.md`（2388 B） | 仅 `supervisor.agent_teams: true` |
| 尾注警告 | `index.js:6956` | 代码内常量 `ATTEMPT_PROMPT_WARNING` | 恒定 |
| 交回报文骨架 | `index.js:7473` 末尾 | `core/ops.ts:7681` `formatAttemptReportSkeleton` → `prompts/attempt-report-skeleton.zh.md`（1906 B） | 恒定 |

### 1.3 拼装顺序（`index.js:7473`）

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
| `task_type` | `merge` / `rewrite` / `fix` / 未提供 | 只改**定位行**与覆盖声明的一行标签；不改段落构成 |
| 返工 | 存在 confirmed `handoff.md` | 多出 `## 历史 handoff` 段；定位行提示词换成『前序 attempt 已确认 handoff』 |
| `mode` | `minimal` | 多出 231 B 模式段；同时 `toolFilter` 收窄为 6 项工具 |
| `minor_batch_verification` | 默认 true | 注入 1983 B 豁免段；仅显式 false 时消失 |
| `agent_teams` | 默认 false | 为 true 时追加 2388 B 契约段 |

### 1.4 重复注入检查

未发现「同一正文从两条通道进入」的情况：每个片段只有唯一读取点。
但**语义重复**广泛存在（见 §5）：同一约束在「工程约束」段内被多次以不同措辞表达。

---

## 2. 八段分解表

**分段口径**：按渲染产物上真实出现的框架小节边界切分，区间互不重叠、并集 = 全文。
覆盖等式由脚本逐样本断言（`coveredExact`），破坏任一标记即判红（已做负向对照，见 §7）。

| 样本 | type | task_type | mode | worktree | 总字节 | 估 token | 固定 | 任务特定 | 可变占比 |
|---|---|---|---|---|---|---|---|---|---|
| S1 简单文案修改 | chore | — | standard | — | 10671 | 3359 | 8044 | 2627 | 24.62% |
| S2 普通 Bug 修复 | bug | fix | standard | ✓ | 13519 | 4250 | 10824 | 2695 | 19.93% |
| S3 小型功能开发 | feature | — | standard | ✓ | 13517 | 4250 | 10824 | 2693 | 19.92% |
| S4 核心模块修改 | improvement | rewrite | standard | ✓ | 13671 | 4286 | 10824 | 2847 | 20.83% |
| S5 首次返工 | bug | fix | standard | ✓ | 14167 | 4446 | 10824 | 3343 | 23.60% |
| S6 多轮返工 | bug | fix | standard | ✓ | 14567 | 4564 | 10824 | 3743 | 25.70% |
| S7 极简模式对照 | bug | fix | minimal | ✓ | 13627 | 4283 | 11055 | 2572 | 18.87% |

### 2.1 字节分解

| 段 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| 业务任务（含定位段） | 1231 | 1219 | 1243 | 1208 | 1199 | 1243 | 1188 |
| 验收判据（含覆盖声明） | 924 | 944 | 962 | 927 | 847 | 866 | 889 |
| 上下文材料（目标描述/判据） | 190 | 250 | 206 | 225 | 193 | 248 | 213 |
| 历史与返工 | 282 | 282 | 282 | 487 | 1104 | 1386 | 282 |
| 工程约束 | 5903 | 8683 | 8683 | 8683 | 8683 | 8683 | 8683 |
| 状态汇报纪律 | 212 | 212 | 212 | 212 | 212 | 212 | 212 |
| 工具使用说明 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 交付报文要求 | 1929 | 1929 | 1929 | 1929 | 1929 | 1929 | 1929 |
| 模式策略段（minimal 专有） | — | — | — | — | — | — | 231 |

### 2.2 估算 token

| 段 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| 业务任务 | 384 | 380 | 388 | 377 | 374 | 389 | 372 |
| 验收判据 | 280 | 288 | 293 | 280 | 257 | 262 | 270 |
| 上下文材料 | 61 | 80 | 66 | 71 | 60 | 78 | 67 |
| 历史与返工 | 90 | 90 | 90 | 145 | 343 | 423 | 90 |
| 工程约束 | 1867 | 2735 | 2735 | 2735 | 2735 | 2735 | 2735 |
| 状态汇报纪律 | 65 | 65 | 65 | 65 | 65 | 65 | 65 |
| 工具使用说明 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 交付报文要求 | 613 | 613 | 613 | 613 | 613 | 613 | 613 |

### 2.3 强制行为要求条数

口径：含 `必须/禁止/绝不/不得/务必/只允许/严禁` 的**非空行**数（可复现的字面口径）。

| 段 | S1 | S2 | S3 | S4 | S5 | S6 | S7 |
|---|---|---|---|---|---|---|---|
| 业务任务 | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| 验收判据 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 上下文材料 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| 历史与返工 | 0 | 0 | 0 | 0 | 4 | 6 | 0 |
| 工程约束 | 12 | 17 | 17 | 17 | 17 | 17 | 17 |
| 状态汇报纪律 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| 交付报文要求 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |

> **工程约束单段承载 17 条强制要求**，而业务任务段平均 0–1 条。
> 即：子代理读到的「必须/禁止」几乎全部来自框架，几乎不来自任务本身。

### 2.4 必须主动调用的管理工具数

| 样本 | 个数 | 工具名 |
|---|---|---|
| S1 | 2 | `graph_report_status`, `graph_transition` |
| S2 | 4 | `graph_list_worktrees`, `graph_report_status`, `graph_transition`, `graph_write_results` |
| S3 / S4 / S5 / S6 | 3 | `graph_list_worktrees`, `graph_report_status`, `graph_transition` |
| S7（minimal） | 3 | `graph_list_worktrees`, `graph_report_status`, `graph_transition` |

> **注**：「工具使用说明」段字节计 0，是因为渲染产物里**没有独立小节**承载工具说明——
> 工具名分散嵌在「工程约束」正文中。这本身是一个结构性发现（见 §6）。

---

## 3. 固定内容 vs 任务特定内容（v1.4.0 核心指标）

**口径定义（唯一，跨版本对账以此为准）**：

- **任务特定** = 业务任务 + 验收判据 + 上下文材料 + 历史与返工
- **固定** = 工程约束 + 状态汇报纪律 + 工具使用说明 + 交付报文要求 +（注入时的）模式策略段

| 样本 | 总字节 | 固定字节 | 固定占比 | 任务特定字节 | 可变占比 |
|---|---|---|---|---|---|
| S1 简单文案修改 | 10671 | 8044 | **75.38%** | 2627 | 24.62% |
| S2 普通 Bug 修复 | 13519 | 10824 | **80.06%** | 2695 | 19.93% |
| S3 小型功能开发 | 13517 | 10824 | **80.07%** | 2693 | 19.92% |
| S4 核心模块修改 | 13671 | 10824 | **79.17%** | 2847 | 20.83% |
| S5 首次返工 | 14167 | 10824 | **76.40%** | 3343 | 23.60% |
| S6 多轮返工 | 14567 | 10824 | **74.30%** | 3743 | 25.70% |
| S7 极简模式对照 | 13627 | 11055 | **81.13%** | 2572 | 18.87% |

### 冻结结论

> **固定内容占 executive prompt 的 74%–81%（中位数 76.40%）。**
> 即子代理每读 4 字节，只有约 1 字节与「这次要做什么」有关，其余 3 字节是框架固定注入。
>
> 固定部分中，**「工程约束」段独占 8683 B（占全文 64%，占固定部分的 80%）**，
> 是唯一值得优先裁剪的单段——1.4-C 的裁剪目标应当锁定它。

**边际分析**：从 S0（无任务特定内容的理论下限）到 S6（多轮返工），
任务特定内容增长 1116 B（2627→3743），仅使总量从 10671 增至 14567；
**每增加 1 字节任务特定内容，实际多付约 1 字节的固定开销**——固定开销不是一次性成本，
而是**随每次派发重复支付**的乘数。

---

## 4. 六类样本数据可复现性

| 校验 | 命令 | 结果 |
|---|---|---|
| 脚本可执行且全绿 | `node scripts/measure-execution-prompt.mjs` | `exit=0`，7/7 样本 4 项断言全真 |
| 两次运行一致 | 连跑两次 `--json` 后逐字段比对 | `samples / minimalMode / assertions` 全相等 |
| 八段覆盖精确 | 脚本内建 `coveredExact` | 7/7 `true`（各段字节和 = 全文） |
| brief 原样承载 | 脚本内建 `briefVerbatim`（追加 N 字节 ⇒ 总量 +N+δ，δ≤16） | 7/7 `true` |
| 负向对照 | 把 `## 交回报文骨架` 标记改成不存在标题 | `marksPresent=false`，**exit=1**（会变红） |

---

## 5. 重复约束清单

统计口径：在**渲染产物全文**中按正则命中次数。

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

### 关键发现

1. **「隔离/worktree 纪律」在一个 prompt 里被提到 31 次**（最严重）。
   归属精确到来源资产：`prompts/worktree.zh.md`（3653 B）命中 **29 次**，
   `minor-batch-verification.zh.md` 1 次，报文骨架 1 次；而 `executor-discipline.zh.md` 0 次。
   即：**单一个 3653 字节的资产贡献了全部重复的 94%**，它在 8 个 `【…】` 子段落里
   反复重述同一条纪律（「worktree 是工作位置隔离不是权限隔离」「禁止在主工作树改代码」
   「不得绕过隔离」）。这是 1.4-C 的第一裁剪目标。

2. **「禁 pnpm」在渲染产物中出现 0 次**。
   该约束只存在于 `prompts/usage.zh.md`（主管用的 skill，**不注入子代理**）与本仓库 `AGENTS.md`。
   因此：**它并不是执行 prompt 的重复问题**——子代理的「禁 pnpm」来自 brief/directive 的运行时文本，
   而非框架固定注入。这一点修正了一个常见的误判（roadmap 里把它列为待查重复项）。

3. **「不伪绿/如实登记」仅出现 0–1 次**，而它是质量红线。
   框架固定注入中对「不得声称未验证」的直接表述偏少（主要在报文骨架与证据格式要求中间接表达）。

---

## 6. 极简模式是否仍注入不可用工具的指导

**结论：是，仍注入了 1 个不可用工具。**

| 项 | 值 |
|---|---|
| 极简模式实际放行工具（`toolFilterForRole("executor","minimal")`） | `bash, edit, read, write, graph_report_status, graph_transition` |
| 极简模式 prompt 中提及的 `graph_*` 工具 | `graph_list_worktrees`, `graph_report_status`, `graph_transition` |
| **不可用却仍被指导使用** | **`graph_list_worktrees`** |
| 来源 | `prompts/worktree.zh.md:3`（`worktreeBlock` 无条件注入，不感知 mode） |

原文（`prompts/worktree.zh.md` 第 3 行，`【你的工作树在哪 / 如何核实】` 段）：

> 运行 `git worktree list`（**或 graph_list_worktrees**）确认本次 goal/attempt 对应的工作树路径与分支

### 影响与边界

- 该指导并非纯粹错误：同句提供了 `git worktree list` 作为可用替代（极简模式放行了 `bash`）。
- 但子代理在极简模式下**看不到也调不到** `graph_list_worktrees`，读到「或 graph_list_worktrees」会产生
  一次无效的工具选择尝试。
- 修法（留给 1.4-C，不在本目标范围内）：让 `resolveWorktreeGuide` / 渲染层按 mode 过滤该点名，
  或把该句改为仅提 `git worktree list`。
- 回归守卫已就位：`S7` 样本 + `minimalMode.unavailableToolsMentioned` 断言，任何后续版本若新增
  同类问题会直接判红。

---

## 7. 冻结的基线数字（后续版本对账用）

以下数值是本 commit（`scripts/measure-execution-prompt.mjs` 于 `g-688-att-02`）的**冻结基线**。
1.4-F 回归守卫应逐项断言；1.4-B/C/D/E 完成后应重跑并给出相对变化。

### 7.1 总量基线

| 指标 | 冻结值 |
|---|---|
| S1 简单文案（最小固定成本） | **10671 B / 3359 tok** |
| S2 普通 Bug 修复 | **13519 B / 4250 tok** |
| S3 小型功能开发 | **13517 B / 4250 tok** |
| S4 核心模块修改 | **13671 B / 4286 tok** |
| S5 首次返工 | **14167 B / 4446 tok** |
| S6 多轮返工 | **14567 B / 4564 tok** |
| S7 极简模式对照 | **13627 B / 4283 tok** |

### 7.2 固定/可变基线

| 指标 | 冻结值 |
|---|---|
| 固定内容占比区间 | **74.30% – 81.13%** |
| 固定内容占比中位数 | **76.40%** |
| 标准模式固定字节（隔离任务） | **10824 B** |
| 标准模式固定字节（微改未隔离） | **8044 B** |
| 极简模式固定字节（隔离任务） | **11055 B** |
| 「工程约束」段字节（隔离任务） | **8683 B** |
| 「工程约束」段字节（微改未隔离） | **5903 B** |

### 7.3 八段基线（隔离任务，S2）

| 段 | 字节 | token | 强制要求 | 管理工具数 |
|---|---|---|---|---|
| 业务任务 | 1219 | 380 | 0 | — |
| 验收判据 | 944 | 288 | 0 | — |
| 上下文材料 | 250 | 80 | 0 | — |
| 历史与返工 | 282 | 90 | 0 | — |
| 工程约束 | 8683 | 2735 | 17 | 3 |
| 状态汇报纪律 | 212 | 65 | 1 | 1 |
| 工具使用说明 | 0 | 0 | 0 | 0 |
| 交付报文要求 | 1929 | 613 | 1 | — |

### 7.4 重复约束基线

| 约束 | 冻结值（标准隔离任务，S2） |
|---|---|
| 隔离/worktree 纪律 | 31 次 |
| `graph_report_status` | 3 次 |
| 证据形式 | 2 次 |
| 禁自行 delivered | 2 次 |
| 交回报文骨架 | 2 次 |
| 测试分层 | 1 次 |
| 不伪绿/如实登记 | 0 次 |
| 禁 pnpm | 0 次 |
| 极简模式不可用工具 | 1 个（`graph_list_worktrees`） |

---

## 8. 测量脚本

`scripts/measure-execution-prompt.mjs`

```bash
# 前置：需先构建 dist/
bash scripts/build.sh
# 人类可读摘要（exit 0 = 全绿）
node scripts/measure-execution-prompt.mjs
# 机器可读（1.4-F 断言用）
node scripts/measure-execution-prompt.mjs --json --out tmp/baseline.json
# 落盘原始渲染产物（人工核验分段边界用）
node scripts/measure-execution-prompt.mjs --dump-dir tmp/dump
```

脚本设计要点（供 1.4-F 复用与维护）：

1. **走真实链路**：调 `graph_start_attempt.execute()`，而不是直接调 `formatAttemptPrompt`。
   因此工作区前置（版本基线分支）与准入不变式都是真的——脚本曾因此**真实失败两次**
   （缺 `v-measure-N-test` 基线分支、active child 未结算），这两处都已按真实语义处理，而非绕过。
2. **捕获最末一跳**：拦 `subagents.startActivation(spec)`，按 `ContentBlock[]` 取 `.text`。
   缺失/空串直接抛错，**绝不产出 0 字节的伪绿数据**（该缺陷在本目标开发中实际发生过并被修复）。
3. **断言而非沉默**：`coveredExact` / `marksPresent` / `fixedPlusVariable` / `briefVerbatim`
   四项任一失败即 `exit=1`。
4. **不读宿主全局配置**：探针不提供 `profileContext` / 全局 settings 作用域，
   样本一律在自己的临时工作区（`<repo>/tmp/measure-execution-prompt-*`）内建、跑完即删。

---

## 9. 判据对应

| 判据 | 达成 | 证据指向 |
|---|---|---|
| 1 渲染路径溯源完整（file:line、顺序、条件注入） | ✅ | §1.1–§1.4 |
| 2 基于真实渲染产物 | ✅ | §1.1 链第 10 步捕获；§8 设计要点 1 |
| 3 八段分解表完整（字节/token/强制条数/管理工具数） | ✅ | §2.1–§2.4 |
| 4 六类样本齐全、数据可复现 | ✅ | §2、§4（含两次运行逐字段比对） |
| 5 固定 vs 任务特定比例 | ✅ | §3（74.30%–81.13%） |
| 6 重复约束清单 | ✅ | §5 |
| 7 可复跑脚本供 1.4-F 复用 | ✅ | §8 + §4 负向对照 |
| 8 零行为改动 | ✅ | 仅新增 `scripts/` 与 `docs/`；`prompts/`、`core/`、`dsh-graph-host/` 零 diff |
| 9 不伪绿（结论挂命令与输出） | ✅ | 本文件每个数字来自 `--json` 实测输出；负向对照见 §4 |
