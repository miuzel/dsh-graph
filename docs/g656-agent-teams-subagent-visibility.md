# g-656 前置调查报告：Agent Teams 开启时子代理可见性与可消息性因果验证

- **目标**：`g-656`（`v1.3.0` 前置只读调查，零产品代码与测试改动）
- **基线提交**：`d97fc539f92c436bcb998ce714196956583072a3`（`main` / `v1.3.0-test`；工作树 `.worktrees/g-656-att-01`）
- **被测宿主**：本机已安装 `@deepseek-ai/dsh@0.2.3-alpha.3`（Node `v26.13.1`，路径 `/home/miuzel/.local/share/fnm/node-versions/v26.13.1/installation/lib/node_modules/@deepseek-ai/dsh/`）
- **实验隔离目录**：主仓库 `tmp/g-656-exp/`（独立 `DSH_HOME`、独立 git/session workspace 与全部原始输出 `tmp/g-656-exp/logs/`；未触碰主 GUI `127.0.0.1:3080` 与主树 `dist/`）
- **调查日期**：2026-12-09

---

## 0. 执行结论摘要（Executive Summary）

1. **关于「开启 Agent Teams 后传统 subagent 不可见 / `send_message` 被 team 版占据」的因果假设**：
   - 在 **DSH `0.2.3-alpha.3`（Agent Teams v2 架构）** 上，**「开启 Agent Teams 导致工具未注册、只认 teammate 名册或无法向传统 subagent 投递」均不成立**（证据等级：**真机 Cordis 宿主栈实测 + 静态分析**）。
   - DSH `0.2.3-alpha.3` 已完成 v1 → v2 架构重构：源码明确声明 *"teammates are subagents, so subagent limits and inbox delivery apply"*（`dsh-agent-team/lib/index.js:755`）与 *"create teammates with a subagent tool"*（`dsh-tool-agent-team/lib/index.js:137`）。开启宿主 Agent Teams 后，会话工具面**仅新增 4 个共享任务板工具**（`team_task_create`、`team_task_list`、`team_task_get`、`team_task_update`），**移除工具数为 `0`**，既有 6 个 subagent 派发/控制工具与 53 个 `graph_*` 工具的**参数 schema 差异为 `0`**，全局 `send_message({ agent, message })` 仍由 `@deepseek-ai/dsh-tool-subagent-control` 独占，且对原生 `subagent` 与 `graph_start_attempt` 派发的子代理均可按显示名或真实 UUID 投递并唤醒新一轮 turn。
   - **唯一成立的「不可见」成因（成因 ③）**：原生 `subagent` 工具与 `list_agents` 工具**始终只返回短显示名（如 `agent-1`），刻意不暴露真实子会话 UUID（`child_id`）**——且这**与 Agent Teams 开关无关**（开/关两态均如此）。当模型用原生 `subagent` 派发采集任务后再手动把显示名 `agent-1`/`agent-3` 传给 `graph_bind_collect_card` 时，由于 `graph_bind_collect_card` 缺少真实归属核验与名称解析，会直接复现 `g-641` 的「子代理回填被拒、主管代填也被拒、共享卡卡死在 `collecting`」故障。
   - **历史版本差说明**：`g-486`（2026-10-12）记录的「team 版 `send_message({target})` 只查 teammate 名册、无回退」属于 DSH 旧版 v1 Agent Teams 实现（该实现已在 `0.2.3-alpha.3` 被移除）。因本机未安装旧版 `<=0.2.2` 宿主包且远端 LLM 缺 API Key，旧版宿主实机运行与远端真实模型端到端均如实标注 **UNVERIFIED**。
2. **关于 `dsh-graph` 自身路径与 2×2 组合矩阵**：
   - 在宿主 Agent Teams 开启时，`dsh-graph` 自有派发路径 `graph_start_attempt(goal, card)` 与 `graph_start_attempt(goal)` **均直接调用 Cordis 服务 `ctx.subagents.startActivation(...)` 获取真实 UUID，全部正常工作**（采集卡 `filled`、`mismatch=0`；执行 `att-001` `graph_report_status` 返回 `{ ok: true }`）。
   - 2×2 组合矩阵实测与静态代码（`dsh-graph-host/index.js:8921`）严格正交证明：**板级 `supervisor.agent_teams` 只决定是否向派发子代理提示词追加扇出契约，完全不触碰任何工具注册面**。
3. **对 `g-641` 与 `g-486` 的可执行裁决**：
   - **`g-641` 需要修，且不应再绑定「开启 Agent Teams」作为前置假设**：精准修复点为 `dsh-graph-host/index.js:10067-10087`（`graph_bind_collect_card` 真实身份/归属核验，评估按 `ctx.subagents.resolveName` 解析或 fail-closed 拒收显示名）、`core/ops.ts:6716-6765`（`bindCardChild` 并发锁/跨目标隔离/防状态降级）及 `dsh-graph-host/index.js:9692-9697` + `core/ops.ts:6540-6608`（可选的受控主管恢复通道）。
   - **`g-486` 无需为 0.2.3-alpha.3 解决「`send_message` 被遮蔽」，但仍具独立价值**：建议将动机重定位于「跨宿主版本隔离（防旧版 v1 或未来变动）」+「补齐原生 `list_agents` 隐藏真实 UUID 与 `goal/attempt/card` 映射的观测缺口」，不需要在 `g-486` 之外为 Agent Teams 工具遮蔽再追加独立修复。

---

## 1. 实验环境、方法与证据等级说明

本调查严格区分四级证据，**绝不将静态分析或本地适配器实测冒充远端真实 LLM 端到端**：

| 证据等级 | 含义与运行方式 | 本次覆盖范围 |
|---|---|---|
| **真机实测（CLI 配置）** | 在独立 `DSH_HOME=tmp/g-656-exp/dsh-home` 直接运行已安装的 `dsh` 0.2.3-alpha.3 二进制 | `dsh --version`、`dsh --profile web --dump-default-config`、`dsh --profile headless --dump-default-config`、Web/Headless 插件装配核验 |
| **真机 Cordis 宿主栈实测（本地确定性 LLM 适配器）** | 通过 `tmp/g-656-exp/run-exp.mjs` 在独立 workspace `tmp/g-656-exp/ws-runtime` 直接加载本机 DSH `0.2.3-alpha.3` 真实服务（`Context`、`SessionStore`、`SessionQueryEngine`、`SessionProjections`、`SystemPrompt`、`ToolRuntime`、`dsh-tool-registry-native`、`LocalFileSystem`、`WorkingDirectoryService`、`AgentRegistry`、`LlmRuntime`、`AgentLoop`、`SubagentRuntime`、`dsh-subagent-spawn-in-process`、`dsh-subagent-fork-in-process`、`TeamService`、`dsh-tool-agent-team`、`dsh-tool-subagent-control`、`dsh-tool-subagent`）与当前主干构建产物 `dist/index.js`；仅 LLM stream 替换为进程内确定性适配器（不联网、不耗额度） | EXP 1（工具面开/关对照）、EXP 2（四种不可见成因）、EXP 3（`graph_start_attempt` / `graph_bind_collect_card` / `graph_fill_card` / `graph_report_status` 四路径）、EXP 4（2×2 组合矩阵） |
| **静态分析** | 直接读取 DSH `0.2.3-alpha.3` 已安装 JS/TSX 源码、当前 worktree（`d97fc53`）源码及 `.worktrees/g-641-att-01` 未提交草案（只读） | 插件注册逻辑、移除配置键、Web UI 渲染组件、板级 `supervisor.agent_teams` 消费点、`bindCardChild`/`fillCard` 校验链 |
| **UNVERIFIED（真实阻塞）** | 如实记录因凭据或环境缺失无法在真机闭环的项目 | ① 独立 `DSH_HOME` 远端 LLM `dsh --profile headless`（阻塞点：`MISSING_CREDENTIAL`，见下）；② 旧版 DSH `<=0.2.2`（v1 Agent Teams 形态）实机复现（本机无旧版安装）；③ `reflex_delegate` 外部插件实机形态（本机与仓库均无该插件） |

### 1.1 远端真实 LLM 端到端探针（UNVERIFIED 留痕）

- **复算命令**：
  ```bash
  EXP="/home/miuzel/workspace/personal/dsh-graph/tmp/g-656-exp"
  (cd "$EXP/ws" && DSH_HOME="$EXP/dsh-home" timeout 30 dsh --profile headless "Reply OK") \
    > "$EXP/logs/dsh-headless-real-llm-probe.txt" 2>&1; echo "exit=$?"
  ```
- **原始输出**（`tmp/g-656-exp/logs/dsh-headless-real-llm-probe.txt`，`exit=1`）：
  ```text
  dsh: MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it), or export DEEPSEEK_API_KEY in the launching environment
  ```
- **结论标注**：隔离 `DSH_HOME` 下的远端真实 LLM 端到端流标为 **UNVERIFIED（阻塞点：隔离环境无 `DEEPSEEK_API_KEY` 凭据）**；后续全部运行时实验通过「真实 DSH `0.2.3-alpha.3` Cordis 服务与官方插件栈 + 进程内确定性 LLM 适配器」完成，该路径完整运行真实的 `ToolRuntime`、`SubagentRuntime`、`TeamService`、`SystemPrompt` 与 `dsh-graph` 插件代码，无 mock 替代宿主插件。

---

## 2. 判据 1：Agent Teams 宿主插件开/关工具面归一化对照表

### 2.1 默认 Profile 装配核验（证据等级：真机实测 CLI 配置）

- **复算命令**：
  ```bash
  EXP="/home/miuzel/workspace/personal/dsh-graph/tmp/g-656-exp"
  DSH_HOME="$EXP/dsh-home" dsh --profile web --dump-default-config > "$EXP/logs/dsh-web-default-config.yml"
  DSH_HOME="$EXP/dsh-home" dsh --profile headless --dump-default-config > "$EXP/logs/dsh-headless-default-config.yml"
  grep -n -C 2 "agent-team\|subagent" "$EXP/logs/dsh-headless-default-config.yml"
  ```
- **实测结果**（`tmp/g-656-exp/logs/dsh-web-default-config.yml:288-321, 839-853` 与 `dsh-headless-default-config.yml:280-309`）：
  - `dsh-base` 同时装配 `@deepseek-ai/dsh-subagent`、`@deepseek-ai/dsh-agent-team`（`maxTasks: 256`）、`@deepseek-ai/dsh-tool-agent-team`、`@deepseek-ai/dsh-subagent-spawn-in-process`（`providerName: spawn`）、`@deepseek-ai/dsh-subagent-fork-in-process`（`providerName: fork`）、`@deepseek-ai/dsh-tool-subagent-control`（`interrupt: false`）、`@deepseek-ai/dsh-tool-subagent`（`subagent` + `subagent_fork`）。
  - `dsh-web-app` 将全局根级 `tool-subagent*` 置为 `disabled: true`，转而在各个 `agent-preset` 内重新启用相同三插件（且 `tool-subagent` 启用 `modelSelection: true, modelDiscovery: true`，`tool-subagent-control` 保持 `interrupt: false`）。

### 2.2 会话可见派发/控制类工具归一化对照表（OFF vs ON）

- **复算命令**：
  ```bash
  node /home/miuzel/workspace/personal/dsh-graph/tmp/g-656-exp/run-exp.mjs \
    2>&1 | tee /home/miuzel/workspace/personal/dsh-graph/tmp/g-656-exp/logs/runtime-exp-stdout.txt
  ```
- **原始输出**：`tmp/g-656-exp/logs/runtime-exp-results.json`（`exp1_toolSurface` 节）、`tmp/g-656-exp/logs/static-verify-lines.txt`（第 6 节）
- **证据等级**：真机 Cordis 宿主栈实测 + 静态分析

| 工具名 | 来源插件（DSH `0.2.3-alpha.3` 源码位置） | Agent Teams OFF | Agent Teams ON | 参数 Schema（属性 / 必填） | OFF→ON Schema 差异 | 同名占据情况 |
|---|---|---|---|---|---|---|
| `subagent` | `@deepseek-ai/dsh-tool-subagent`（`lib/index.js:344-455`） | 可见 | 可见 | `description*`, `prompt*`, `name`, `provider`, `model`, `reasoning_effort` | **无差异** | **无占据** |
| `subagent_fork` | `@deepseek-ai/dsh-tool-subagent`（`lib/index.js:344-455`） | 可见 | 可见 | `description*`, `prompt*`, `name` | **无差异** | **无占据** |
| `list_subagent_models` | `@deepseek-ai/dsh-tool-subagent`（`lib/index.js:167`） | 可见 | 可见 | `provider`, `model`（均可选） | **无差异** | **无占据** |
| `list_agents` | `@deepseek-ai/dsh-tool-subagent-control`（`lib/index.js:32-104`） | 可见 | 可见 | `{}`（无参数） | **无差异** | **无占据** |
| `send_message` | `@deepseek-ai/dsh-tool-subagent-control`（`lib/index.js:240-277`） | 可见 | 可见 | `agent*`, `message*` | **无差异** | **无占据（未被 team 版 `{target}` 覆盖）** |
| `wait_agent` | `@deepseek-ai/dsh-tool-subagent-control`（`lib/index.js:182`） | 可见 | 可见 | `timeout_ms`（可选） | **无差异** | **无占据** |
| `interrupt_agent` | `@deepseek-ai/dsh-tool-subagent-control`（`lib/index.js:303`） | 未注册（默认 `interrupt: false`） | 未注册（默认 `interrupt: false`） | （仅当配置 `interrupt: true` 时注册） | **无差异** | **无占据** |
| `team_task_create` | `@deepseek-ai/dsh-tool-agent-team`（`lib/index.js:176-210`） | **不可见** | **新增可见** | `subject*`, `description*`, `blocked_by`, `write_scopes` | OFF→ON 新增 | 新增独立 `team_*` 命名空间 |
| `team_task_list` | `@deepseek-ai/dsh-tool-agent-team`（`lib/index.js:212-261`） | **不可见** | **新增可见** | `cursor`, `limit`, `owner`, `ready`, `status`, `unowned` | OFF→ON 新增 | 新增独立 `team_*` 命名空间 |
| `team_task_get` | `@deepseek-ai/dsh-tool-agent-team`（`lib/index.js:263-277`） | **不可见** | **新增可见** | `task_id*` | OFF→ON 新增 | 新增独立 `team_*` 命名空间 |
| `team_task_update` | `@deepseek-ai/dsh-tool-agent-team`（`lib/index.js:279-345`） | **不可见** | **新增可见** | `task_id*`, `expected_revision*`, `action*`, `subject`, `description`, `blocked_by`, `write_scopes`, `owner` | OFF→ON 新增 | 新增独立 `team_*` 命名空间 |
| `graph_*`（53 个） | `dsh-graph`（`dsh-graph-host/index.js`） | 全部 53 个可见 | 全部 53 个可见 | 维持 53 个工具定义不变 | **无差异** | **无占据** |

> 注：表中带 `*` 为必填参数。实验总工具数：`OFF = 64`（53 `graph_*` + 6 subagent/control + 5 基础文件/命令桩工具），`ON = 68`（`+4` 个 `team_task_*`），`removedOnTeamEnable = []`，`sharedFocusSchemaDiffs = {}`。

### 2.3 重点核查：`send_message`、提示词与浏览器 UI 变化

1. **`send_message` 是否被同名占据**：**否**（DSH `0.2.3-alpha.3`）。全包检索（`tmp/g-656-exp/logs/dsh-023-alpha3-team-grep.txt`，共 54 行命中）证明：`dsh-tool-agent-team/lib/index.js` 只定义了 4 个 `team_task_*` 工具（第 `116-121` 行 `TEAM_TOOL_NAMES`），不再定义任何 `send_message` 或 teammate 派发工具；唯一注册 `send_message` 的插件是 `dsh-tool-subagent-control/lib/index.js:240`。旧版 v1 的配置键已在 `dsh-agent-team/lib/index.js:700-704`（`maxMembers`、`maxMessageBytes`、`disposalTimeoutMs`）与 `dsh-tool-agent-team/lib/index.js:19-24`（`interrupt`、`freshProvider`、`forkProvider`）中硬拒绝并注释迁移原因（*"removed when Team reused subagent creation and messaging"*）。
2. **Agent Teams 开启时确实发生的提示词变化**（静态分析 + 实测确认）：
   - `dsh-tool-agent-team/lib/index.js:170-174`：向根代理及全部活跃后代注入 `systemPrompt` section `team:policy`（`"Agent Teams is available in this session..."`）。
   - `dsh-tool-subagent-control/lib/index.js:291`：子代理的 `subagent:identity` 上下文中，条件 `if (names.parent !== void 0 && ctx.get("agentTeams")?.isEnabled(agent) !== true)` 在 Agent Teams 开启时变为 `false`，从而**不再追加** `"When you finish, use send_message to send a self-contained result to the agent that delegated you..."` 这一句结束回报提示。
3. **浏览器 UI 是否隐藏传统 subagent**（静态分析，证据路径 `tmp/g-656-exp/logs/dsh-023-alpha3-ui-team-grep.txt`）：
   - `dsh-client-ui-subagent/src/client/` 下 `grep -n "team|Team|agentTeams"` 命中 **0 条**；
   - `dsh-client-ui-agent-team/src/client/mount.ts:77` 明确将任务板挂载在 subagents 区块之后（`// After subagents (200), before background jobs (300).`），不隐藏传统 subagent 列表。

---

## 3. 判据 2：「传统 subagent 不可见」四种成因逐一判定

- **复算命令**：`node /home/miuzel/workspace/personal/dsh-graph/tmp/g-656-exp/run-exp.mjs`
- **原始输出**：`tmp/g-656-exp/logs/runtime-exp-results.json`（`exp2_fourCauses` 节）与 `tmp/g-656-exp/logs/runtime-exp-stdout.txt`

| 成因编号与定义 | DSH `0.2.3-alpha.3` 判定 | 证据等级 | 直接实测与源码依据 |
|---|---|---|---|
| **① 工具未注册** | **不成立** | 真机 Cordis 宿主栈实测 + 静态分析 | `exp2_fourCauses.cause1_toolsRegistered` 全为 `true`：`subagentVisible=true`、`subagentForkVisible=true`、`listAgentsVisible=true`、`sendMessageVisible=true`、`waitAgentVisible=true`；`removedOnTeamEnable=[]`。 |
| **② 工具在但只认 teammate 名册** | **在 `0.2.3-alpha.3` 不成立**（旧版 v1 宿主历史形态属跨版本差异，旧版未在本机实测标 **UNVERIFIED**） | 真机 Cordis 宿主栈实测 + 静态分析 | 在 Agent Teams 开启态下，原生 `subagent` 派发的 `agent-1` 与 `graph_start_attempt` 派发的 `agent-2`（`description="graph:collect/g-001/..."`）**同时出现在 `list_agents` 返回列表中**（`nativeChildListed=true`）；`team_task_update(action="reassign", owner="agent-1")` 成功返回 `{ id: "task-1", revision: 2, status: "in_progress", owner: "agent-1" }`；`send_message({ agent: "agent-1", ... })` 投递成功（`sendByNameDelivered=true`）。说明 0.2.3-alpha.3 已无独立 teammate 名册。 |
| **③ 能派发但拿不到真实 `child_id`（Session UUID）** | **成立（且与 Agent Teams 开关无关）** | 真机 Cordis 宿主栈实测 + 静态分析 | 1) `dsh-tool-subagent/lib/index.js:443-455` 调用 `ctx.subagents.startActivation(...)` 后只返回 `{ kind: "activation", name: "agent-1" }`，渲染文本仅 `"started subagent agent-1"`，**丢弃真实 Session UUID**（实测 `nativeSubagentHasUuidField=false`）；<br>2) `dsh-tool-subagent-control/lib/index.js:37-76` `list_agents` 输出 schema 为 `additionalProperties: false`，仅含 `{ name, status, description? }`，同样**不返回 UUID**（实测 `listHasUuid=false`）；<br>3) 同一子代理在宿主内部的真实 UUID 为 `ctx.subagents.resolveName(...)` 解析出的 UUID（如 `602de622-e4ae-4c41-849f-d54743247080`），但模型侧无工具可读取。 |
| **④ 能派发且拿得到 id 但无法再投递** | **不成立** | 真机 Cordis 宿主栈实测 + 静态分析 | Agent Teams 开启态下，先等 `agent-1` 落为 `inactive`，再分别调用：<br>• `send_message({ agent: "agent-1", message: "MARKER_MSG_BY_NAME ..." })` → 返回 `messageId`，子代理实际被唤醒并执行新一轮 LLM turn（`observedInChildLlmTurn=true`）；<br>• `send_message({ agent: "<真实UUID>", message: "MARKER_MSG_BY_UUID ..." })` → `dsh-subagent/lib/index.js:3395-3402` `resolveName` 对不含 `/` 的 UUID 直接走 `brandString(name)` 透传至 `sendMessage`，同样返回 `messageId` 并触发新一轮 turn（`observedInChildLlmTurn=true`）；<br>• 对 `graph_start_attempt` 派发的子代理按 UUID 调用 `send_message` 同样投递成功。 |

---

## 4. 判据 3：Agent Teams 开启时 `dsh-graph` 自身派发与收集路径实测

- **运行条件**：宿主 `ctx.agentTeams.isEnabled(rootAgent) === true`（`exp3_dshGraphPaths.teamEnabled=true`）
- **证据等级**：真机 Cordis 宿主栈实测（真实 `dist/index.js` + 真实 DSH `0.2.3-alpha.3` 服务）
- **原始输出**：`tmp/g-656-exp/logs/runtime-exp-results.json`（`exp3_dshGraphPaths` 节）、`tmp/g-656-exp/logs/runtime-exp-stdout.txt`

| 路径 | 操作序列 | 实际结果 | 原样输出 / 错误原文与事件统计 |
|---|---|---|---|
| **3A：官方 `graph_start_attempt(goal, card)` 采集派发** | `graph_start_attempt({ goal: "g-001", card: cardAuto })`（内部直调 `ctx.subagents.startActivation` 并 `bindCardChild` 写入真实 UUID）→ 真实子代理调 `graph_fill_card` | **成功** | `fillResult`: `{"ok":true}`；卡片终态 `status="filled"`；事件：`card.shared_created=1, card.shared_referenced=1, card.collecting=1, card.filled=1, card.fill_mismatch=0`；同时 `list_agents` 可见该子代理（`agent-2`, `graph:collect/g-001/...`），且 `send_message` 按 UUID 投递成功。 |
| **3B：原生 `subagent` + 手动 `graph_bind_collect_card(child_id="agent-3")`（复现 `g-641`）** | 原生 `subagent` 返回 `{ kind: "activation", name: "agent-3" }` → 主管调 `graph_bind_collect_card({ goal: "g-001", card, child_id: "agent-3" })` → 真实子代理（`actor="agent:<UUID>"`）调 `graph_fill_card` → 主管（`actor="agent:sess-g656-lead"`）尝试代填 `graph_fill_card` | **绑定静默成功，随后子代理与主管回填均硬拒绝，卡片卡死 `collecting`** | • 绑定原样返回：`{"ok":true,"card":"shared-6e99a1d1","child_id":"agent-3","parent_session_id":"sess-g656-lead"}`；<br>• 子代理回填原样报错：`Error: 共享卡 shared-6e99a1d1 正在由 agent-3 收集，只有绑定的收集者（或 human override）可写入——请等待收集完成`；<br>• 主管代填原样报错：`Error: 共享卡 shared-6e99a1d1 正在由 agent-3 收集，只有绑定的收集者（或 human override）可写入——请等待收集完成`；<br>• 事件：`card.collecting=1, card.fill_mismatch=2, card.filled=0`，卡片滞留 `collecting`。 |
| **3C：原生 `subagent` + 手动 `graph_bind_collect_card(child_id=<真实UUID>)`** | 对同一真实子代理 `agent-3`，经宿主 `resolveName` 拿到真实 UUID 后调用 `graph_bind_collect_card` → 子代理调 `graph_fill_card` | **成功** | `fillResult`: `{"ok":true}`；卡片终态 `status="filled"`；事件：`card.collecting=1, card.filled=1, card.fill_mismatch=0`。 |
| **3D：官方 `graph_start_attempt(goal)` 执行 attempt 派发** | `graph_start_attempt({ goal: "g-002", worktree: false })` → 真实子代理调 `graph_report_status` | **成功** | `attempt="att-001"` 派发成功并持有真实 UUID `child_id`；子代理 `graph_report_status` 返回 `{"ok":true}`。 |

**核心机制因果链（与 `g-641` 实证 100% 吻合）**：
- `dsh-graph-host/index.js:8060`：`const actorOf = (exec) => \`agent:${exec?.agent?.id ?? "dsh"}\`;` —— `fillCard` 收到的 `by`/`actor` 永远是真实 Session UUID。
- `dsh-graph-host/index.js:10071-10086`：`graph_bind_collect_card` 直接把入参 `a.child_id` 原样写入 `bindCardChild`（`core/ops.ts:6716-6765`），**不做 live agent 存在性检查、不做直接父子归属核验、不做显示名到 UUID 的解析**。
- `core/ops.ts:6547-6572`：`fillCard` 对 `scope === "shared"` 且 `status === "collecting"` 的卡片严格比对 `opts.by === doc.meta.child_id || opts.by === \`agent:${doc.meta.child_id}\``，不匹配且非 `human:` 即写 `card.fill_mismatch` 并抛 `GraphError` 硬拒绝。
- 因此，一旦模型经原生 `subagent`（只返回 `"agent-N"`）派发并调用 `graph_bind_collect_card`，无论 Agent Teams 开还是关，都必然在 `bindCardChild` 埋下显示名错配，并在 `fillCard` 触发双拒死锁。

---

## 5. 判据 4：板级 `supervisor.agent_teams` × 宿主插件层开关 2×2 组合矩阵

### 5.1 静态代码核查（证据等级：静态分析）

- **复算命令**：
  ```bash
  WT="/home/miuzel/workspace/personal/dsh-graph/.worktrees/g-656-att-01"
  grep -n "agent_teams" "$WT/dsh-graph-host/index.js" "$WT/core/ops.ts" "$WT/core/schema.ts"
  ```
- **原始输出**：`tmp/g-656-exp/logs/static-dsh-graph-refs.txt`（第 1–24 行）
- **核实结果**（精确到当前 HEAD `d97fc53`）：
  1. `dsh-graph-host/index.js:8921`：`enabled = readProjectConfig(root)?.supervisor?.agent_teams === true;` —— 全仓库中 `supervisor.agent_teams` 的**唯一运行时消费点**，仅传给 `resolveAgentTeamsInjection(...)` → `resolveSubagentPrompt(...)`（`core/ops.ts:14628-14661`），用于决定是否在 `graph_start_attempt` 派发子代理的提示词中追加 `prompts/agent-teams-contract.<lang>.md`（`<!-- dsh-graph:agent-teams-contract:begin -->`）。
  2. 其余 2 处出现于 `dsh-graph-host/index.js:10826, 10921`，均为 `graph_get_settings` / `graph_update_settings` 的配置元信息与参数描述。
  3. 没有任何代码路径将 `supervisor.agent_teams` 传给 `ctx.tools`、`ctx.agentTeams` 或任何工具注册/过滤逻辑。

### 5.2 运行态 2×2 实测矩阵（证据等级：真机 Cordis 宿主栈实测）

- **原始输出**：`tmp/g-656-exp/logs/runtime-exp-results.json`（`exp4_matrix2x2` 节）、`tmp/g-656-exp/logs/runtime-exp-stdout.txt`

| 组合格（板级 `supervisor.agent_teams` × 宿主 `agentTeams`） | 根会话工具总数 | `graph_*` 数量 | 根会话 `team_task_*` 数量 | `send_message` 参数 | 宿主 `team:policy`（根 / 子） | 子代理非 team 结束提示（`dsh-tool-subagent-control:291`） | 子代理提示词含板级契约（`Agent Teams 最小契约`） | 子代理 LLM 可见 `team_task_*` 数 |
|---|---:|---:|---:|---|---|---|---|---:|
| **`board=false × host=false`** | 64 | 53 | 0 | `agent, message` | `false / false` | `true` | **`false`** | 0 |
| **`board=true × host=false`** | 64 | 53 | 0 | `agent, message` | `false / false` | `true` | **`true`** | 0 |
| **`board=false × host=true`** | 68 | 53 | 4 | `agent, message` | `true / true` | `false` | **`false`** | 4 |
| **`board=true × host=true`** | 68 | 53 | 4 | `agent, message` | `true / true` | `false` | **`true`** | 4 |

**可证伪结论**：
- 对比 `(board=false, host=false)` vs `(board=true, host=false)` 以及 `(board=false, host=true)` vs `(board=true, host=true)`：板级 `supervisor.agent_teams` 翻转时，**仅「子代理提示词是否包含板级扇出契约」发生 `false → true` 变化**，根/子会话的工具总数（64/64 与 68/68）、`graph_*` 数量（53）、`team_task_*` 数量（0/0 与 4/4）、`send_message` schema（`agent, message`）、宿主 `team:policy` 全部**逐项不变**。
- 由此在静态与运行态双重证伪了「板级 `supervisor.agent_teams` 遮蔽工具注册面」的可能，严格确认**板级开关不触碰工具注册面**。

---

## 6. 判据 5：隔离与零污染前后对照

- **复算命令**：
  - 实验前快照：`tmp/g-656-exp/logs/baseline-pre.txt`（2026-12-09T19:59:11+08:00）
  - 实验后快照：`tmp/g-656-exp/logs/baseline-post.txt`（2026-12-09T20:18:30+08:00）

| 检查项 | 实验前（`baseline-pre.txt`） | 实验后（`baseline-post.txt`） | 对照结果 |
|---|---|---|---|
| 主树 `git status --short` | `?? docs/training/` | `?? docs/training/` | **完全一致（无新增污染）** |
| 主树 `dist/index.js` | `2026-12-03 18:19:35.413332265 +0800` / `744630` B | `2026-12-03 18:19:35.413332265 +0800` / `744630` B | **纳秒级一致** |
| 主树 `dist/lib/client.js` | `2026-12-03 18:19:35.338088479 +0800` / `1281515` B | `2026-12-03 18:19:35.338088479 +0800` / `1281515` B | **纳秒级一致** |
| 主树 `dist/package.json` | `2026-12-03 18:19:35.742885026 +0800` / `1572` B | `2026-12-03 18:19:35.742885026 +0800` / `1572` B | **纳秒级一致** |
| 主 GUI `http://127.0.0.1:3080/` | `HTTP/1.1 401 Unauthorized`（在线） | `HTTP/1.1 401 Unauthorized`（在线） | **未受影响** |
| 工作树 HEAD & 产品/测试文件 | `d97fc539f92c436bcb998ce714196956583072a3` / clean | 提交前仅新增本报告 `docs/g656-agent-teams-subagent-visibility.md`，零源码/测试改动 | **完全符合边界** |

---

## 7. 判据 8：对 `g-641` 与 `g-486` 的可执行裁决建议

### 7.1 对 `g-641` 的裁决：**必须修（与 Agent Teams 开关解耦）**

即使彻底关闭宿主 Agent Teams，只要 `graph_bind_collect_card` 仍接受未经核验的显示名（如 `agent-1`）并静默写入卡片 `meta.child_id`，原生 `subagent` + 手动绑定路径就必然触发「真实子代理回填被拒 + 主管代填被拒 + 共享卡滞留 `collecting`」（见第 4 节路径 3B 实测）。此外，`.worktrees/g-641-att-01` 中的历史未提交草案（只读核查见 `tmp/g-656-exp/logs/g641-wt-diff.patch`）停留在过时的 `v1.0.0` 基线（`bfa19c9`），不能直接合入 `v1.3.0-test`，应在当前主干（`d97fc53` / `v1.3.0-test`）上精准修复以下 4 处：

1. **`dsh-graph-host/index.js:10067-10087`（`graph_bind_collect_card` 工具 handler）——核心必改点**：
   - **现状缺陷**：直接把 `a.child_id` 原样传入 `bindCardChild`（第 `10076` 行），既不核验 `child_id` 是否为调用者的真实直接子会话，也不解析显示名。
   - **建议修法**：
     - 从 `ctx.get("agents")` + `ctx.get("subagents")` 核验真实身份与直接父子归属（对齐 `ownershipProbeOf(agents, subagents, { requireLiveTree: true }).ownsAgent(child, caller) === "yes"`、`child.session.header.parentSession === caller.session.id`、以及 `resolve(child.cwd) === resolve(caller.cwd)`）；
     - 对传入 `agent-N` 显示名的处置二选一（建议负责人立项时拍板，推荐方案 A 兜底或方案 B 严格 fail-closed）：
       - **方案 A（推荐，更贴合 0.2.3-alpha.3 现实）**：若 `a.child_id` 不是已存在 UUID，先尝试通过 `await ctx.subagents.resolveName(caller, a.child_id)` 解析出候选真实 UUID，再对解析出的真实 `child` 走完整的直接子会话 + 同 workspace + `ownsAgent` 归属核验，最终将**真实 UUID** 写入 `bindCardChild`；解析失败或归属不成立则 fail-closed 抛 `GraphError` 且零副作用。
       - **方案 B（严格 fail-closed，与 `g-641-att-01` 历史草案一致）**：一律拒收任何非真实直接子会话 UUID（显式提示模型使用 `graph_start_attempt(goal, card)` 代替原生 `subagent` + `graph_bind_collect_card`）。
     - 同时补齐 `authorizeSharedCardLink(root, actorOf(ex), goalCreatedBy(root, a.goal))`（参考 `g641-wt-diff.patch:181`），防止跨目标越权绑定。
2. **`core/ops.ts:6716-6765`（`bindCardChild`）——必改点**：
   - 加卡片级局部锁 `withLocalLock(root, \`collect-${assertSafeId(cardId, "卡片 id")}\`, ...)`，与 `fillCard` 共享同一把锁，消除「快速子代理在 `startActivation` 返回前已填完卡、随后 `bindCardChild` 将 `filled` 降级回 `collecting`」的竞态；
   - 写入 `doc.meta.collection_goal = goalId`，阻止跨目标覆盖同一共享卡的采集绑定；
   - 已由同一 `childId` 完成填充（`filled`/`reviewed`）时不再降级 `status`；
   - 严格保持事件先行（`commitPrepared`）与错误绑定零副作用。
3. **`dsh-graph-host/index.js:9692-9697`（`graph_fill_card`）+ `core/ops.ts:6540-6608`（`fillCard`）——按 `g-641` 判据 3 补齐受控接管**：
   - 现状下已授权主管无法对已空闲/退出但未填卡的直接子代理所占 `collecting` 共享卡进行无冒充恢复（路径 3B 实测被硬拒绝）；
   - 建议沿用 `g641-wt-diff.patch:133-155` 的设计思路：仅在显式 `recover: true` 且同时满足「调用者是已登记 live supervisor + 同 goal + 同 workspace + 原绑定直接子代理存在且处于 `idle`/非 running + `ownsAgent === "yes"`」时放行恢复，并在 `card.filled` 事件中记录 `recovered_child`，绝不冒充 `human:`、绝不覆盖仍在运行的采集者。
4. **`dsh-graph-host/index.js:11085-11096`（`bindCollectWithConvergence`）——协同验证点**：
   - 该路径来自 `graph_start_attempt(goal, card)`，已直接持有真实 UUID（路径 3A 实测通过），无需改动获取 ID 方式，但须在 `bindCardChild` 加上防降级与 `collection_goal` 后回归验证并发收口。

### 7.2 对 `g-486` 的裁决与是否需追加修复

1. **是否需要在 `g-486` 之外为 Agent Teams 工具遮蔽追加修复**：**不需要**。在 DSH `0.2.3-alpha.3` 上，宿主已经通过 Agent Teams v2 架构根治了同名 `send_message` 遮蔽问题（工具注册面移除数为 `0`、schema 差异为 `0`、投递实测全部打通）。
2. **对 `g-486` 本身的处置建议（继续推进，但修订动机与重点）**：
   - `g-486` 描述中「Agent Teams 开启时全局 `send_message` 被 team 版 `{target}` 占据」这一前提在 DSH `0.2.3-alpha.3` **已过时**；建议在 `g-486` 开工前用 `graph_amend_goal` 修订判据 1 与判据 7 中「team 版 `send_message` 仍被占位」的硬验收前置（否则在 `0.2.3-alpha.3` 上永远无法观测到“被占位”现象而卡验收）。
   - `g-486` 依然具有两项高价值独立收益，建议保留并聚焦：
     1. **补齐 UUID 与看板归属的可观测断层（本次调查发现的新真需求）**：原生 `list_agents` 只给短名 `agent-N`、不给真实 Session UUID，也不知晓 `goal / attempt / card` 归属；`dsh-graph` 自有列举工具可直接返回「真实 UUID + 短名 + `goal/attempt/card` 绑定态 + live/inactive」，直接解决成因 ③ 带来的定位黑盒。
     2. **跨宿主版本防火墙**：声明兼容区间 `>=0.2.2-rc.5 <0.2.4-0` 内的旧版宿主（如尚未升级到 v2 Agent Teams 的 `0.2.2-rc.5`，本机未测 UNVERIFIED）若仍存在 v1 同名遮蔽，`graph_*` 前缀工具可保证双态可用。
3. **关于负责人体感「关掉 Agent Teams 才能正常工作」的合理解释与复查建议**：
   - 若此前遇到的故障发生在 **DSH `<=0.2.2` 旧版宿主**（v1 Agent Teams），当时确可能存在 `send_message({target})` 遮蔽；升级到 `0.2.3-alpha.3` 后该遮蔽已消失。
   - 若在 **`0.2.3-alpha.3`** 上仍感觉开启 Agent Teams 后子代理「不主动汇报」，请注意本报告 2.3 节发现的提示词差异：`dsh-tool-subagent-control/lib/index.js:291` 在 Agent Teams 开启时会**省略**子代理完成时主动调 `send_message` 汇报结果的指引句子（改由共享任务板协作语义主导）；这对走 `graph_report_status` / `graph_fill_card` 的 `dsh-graph` 子代理无阻断影响，但会影响依赖原生 `subagent` 主动发消息汇报的工作流。

---

## 8. 证据索引与可溯源产物清单

所有原始输出均保留在主仓库 `tmp/g-656-exp/logs/`，每项结论均可按对应命令原地复算：

| 证据 ID | 文件路径（相对主仓库） | 证据等级 | 覆盖判据 / 支撑结论 |
|---|---|---|---|
| **E-01** | `tmp/g-656-exp/logs/baseline-pre.txt` / `baseline-post.txt` | 真机实测 | 判据 5：主树 `git status`、`dist/` 纳秒 mtime/size、主 GUI `3080`、worktree HEAD 前后零变化 |
| **E-02** | `tmp/g-656-exp/logs/dsh-web-default-config.yml` / `dsh-headless-default-config.yml` | 真机实测（CLI 配置） | 判据 1：DSH `0.2.3-alpha.3` 官方 `web` / `headless` profile 实际装配的 team/subagent 插件栈 |
| **E-03** | `tmp/g-656-exp/logs/dsh-headless-real-llm-probe.txt` | UNVERIFIED 实测留痕 | 判据 6：独立 `DSH_HOME` 远端 LLM `MISSING_CREDENTIAL` 阻塞原样输出（`exit=1`） |
| **E-04** | `tmp/g-656-exp/logs/dsh-023-alpha3-team-grep.txt` | 静态分析 | 判据 1、2：全宿主 54 处引用，证实 v2 移除旧 team 配置键、`dsh-tool-agent-team` 仅注册 4 个 `team_task_*`、`send_message` 唯一归属 `dsh-tool-subagent-control:240` |
| **E-05** | `tmp/g-656-exp/logs/dsh-023-alpha3-ui-team-grep.txt` | 静态分析 | 判据 1、2：确认 Web UI `dsh-client-ui-subagent` 无 team 隐藏逻辑，`dsh-client-ui-agent-team` 仅追加任务板区块 |
| **E-06** | `tmp/g-656-exp/run-exp.mjs` + `logs/runtime-exp-stdout.txt` + `logs/runtime-exp-results.json` | 真机 Cordis 宿主栈实测（本地确定性适配器） | 判据 1、2、3、4：EXP 1 工具面 OFF(64)→ON(68) 对比、EXP 2 四成因判定与 `team_task_update` 复验、EXP 3 四路径（3A/3B/3C/3D）原样输出与事件统计、EXP 4 2×2 组合矩阵正交验证 |
| **E-07** | `tmp/g-656-exp/logs/static-dsh-graph-refs.txt` + `logs/static-verify-lines.txt` | 静态分析 | 判据 3、4、8：`dsh-graph-host/index.js:8060, 8921, 9692, 10067, 11085`、`core/ops.ts:6540, 6716, 14628` 精确行号与 schema 复核 |
| **E-08** | `tmp/g-656-exp/logs/g641-wt-diff.patch` | 静态分析（只读） | 判据 8：`.worktrees/g-641-att-01` 基于 `v1.0.0 bfa19c9` 的未提交草案对照，界定 `g-641` 在 `v1.3.0-test` 应吸收与重构的具体位置 |
