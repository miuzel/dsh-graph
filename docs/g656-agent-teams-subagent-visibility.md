# g-656 前置调查报告：Agent Teams 开启时子代理可见性与可消息性因果验证

- **目标**：`g-656`（`v1.3.0` 前置只读调查，零产品代码与测试改动）
- **基线提交**：`d97fc539f92c436bcb998ce714196956583072a3`（`main` / `v1.3.0-test`；工作树 `.worktrees/g-656-att-01`）
- **被测宿主**：本机已安装 `@deepseek-ai/dsh@0.2.3-alpha.3`（Node `v26.13.1`，路径 `/home/miuzel/.local/share/fnm/node-versions/v26.13.1/installation/lib/node_modules/@deepseek-ai/dsh/`）
- **实验隔离目录**：主仓库 `tmp/g-656-exp/`（独立 `DSH_HOME`、独立 git/session workspace 与全部只读留痕 `tmp/g-656-exp/logs/`；未触碰主 GUI `127.0.0.1:3080` 与主树 `dist/`）
- **调查日期**：2026-12-09（2026-12-10 按评审 `rev-att-001-01` 修订边界口径、JSON 行号索引与裁决分层）

---

## 0. 执行结论摘要（Executive Summary）

1. **关于「开启 Agent Teams 后传统 subagent 不可见 / `send_message` 被 team 版占据」的因果假设**：
   - 在本机 **DSH `0.2.3-alpha.3`（Agent Teams v2 架构）** 上，在已挂载全部官方插件的前提下切换会话级 Team 模式（`OFF → ON`），**「开启 Agent Teams 导致工具未注册、只认 teammate 名册或无法向传统 subagent 投递」均不成立**（证据等级：**真实宿主组件手工装配 Cordis 实测 + 静态分析**）。
   - DSH `0.2.3-alpha.3` 已完成 v1 → v2 架构重构：源码明确声明 *"teammates are subagents, so subagent limits and inbox delivery apply"*（`dsh-agent-team/lib/index.js:755`）与 *"create teammates with a subagent tool"*（`dsh-tool-agent-team/lib/index.js:137`）。会话级 Team 模式开启后，模型可见工具数由 `64 → 68`，**仅新增 4 个共享任务板工具**（`team_task_create`、`team_task_list`、`team_task_get`、`team_task_update`），**移除工具数为 `0`**；经完整参数 schema diff 的 **6 个重点共享工具**（`list_agents`、`list_subagent_models`、`send_message`、`subagent`、`subagent_fork`、`wait_agent`）**schema 差异为 `0`**，**53 个 `graph_*` 工具已核对注册数（53）与名称集合未增减（未逐一做完整 schema diff）**。全局 `send_message({ agent, message })` 仍由 `@deepseek-ai/dsh-tool-subagent-control` 独占；在会话 Team 模式开启态实测中，对原生 `subagent` 与 `graph_start_attempt` 派发的子代理均可按显示名或真实 UUID 投递并唤醒新一轮 turn。
   - **唯一成立的「不可见」成因（成因 ③）**：原生 `subagent` 工具与 `list_agents` 工具**只返回短显示名（如 `agent-1`），不暴露真实子会话 UUID（`child_id`）**——开启态已由手工装配 Cordis 实测与静态分析双重确认；关闭态不暴露 UUID 由静态代码确认（`dsh-tool-subagent/lib/index.js:443-455` 与 `dsh-tool-subagent-control/lib/index.js:37-76` 均无 `agentTeams` 条件分支，本次未在关闭态单独运行原生派发实验）。当调用方把短显示名（如 `agent-3`）传给 `graph_bind_collect_card` 时，由于绑定入口未核验真实会话身份与归属，会稳定触发「子代理回填被拒、主管代填被拒、共享卡滞留 `collecting`（`card.fill_mismatch=2`）」的机制故障（见第 4 节路径 3B）。
   - **历史版本差说明**：`g-486`（2026-10-12）记录的「team 版 `send_message({target})` 只查 teammate 名册、无回退」属于 DSH 旧版 v1 Agent Teams 实现（该实现已在 `0.2.3-alpha.3` 被移除）。因本机未安装旧版 `<=0.2.2` 宿主包且隔离环境缺远端 LLM API Key，旧版宿主实机运行与远端真实模型端到端均如实标注 **UNVERIFIED**。
2. **关于 `dsh-graph` 自身路径与 2×2 组合矩阵**：
   - 在会话 Team 模式开启态的手工装配 Cordis 实测中，`dsh-graph` 自有派发路径 `graph_start_attempt(goal, card)`（路径 3A）与 `graph_start_attempt(goal)`（路径 3D）**均直接经 `ctx.subagents.startActivation(...)` 获取真实 UUID 并完成回写/状态汇报**（3A 采集卡 `status="filled"`、`mismatches=[]`；3D `att-001` 的 `graph_report_status` 返回 `{"ok":true}`）。
   - 2×2 组合矩阵（板级 `supervisor.agent_teams` × 宿主会话级 `agentTeams`）实测与静态代码（`dsh-graph-host/index.js:8921`）严格正交证明：**板级 `supervisor.agent_teams` 只决定是否向派发子代理提示词追加扇出契约，完全不触碰任何工具注册面**。
3. **对 `g-641` 与 `g-486` 的可执行裁决**：
   - **`g-641` 核心裁决（已证实，且与 Agent Teams 开关解耦）**：必须优先修复 `graph_bind_collect_card`（`dsh-graph-host/index.js:10067-10087`）原样写入 `child_id`、缺乏真实身份与直接父子归属校验的根因（与 `core/ops.ts:6554-6575` 按真实调用者 UUID 比对冲突）。至于空闲采集者受控恢复、存量短名错绑卡迁移/恢复、以及 `bindCardChild` 并发锁/跨目标防降级，本次调查均未实测，明确单列为**待验证的后续修复建议**（见第 7.1.2 节）。
   - **`g-486` 裁决**：在本次已测的 DSH `0.2.3-alpha.3` 上，**无证据要求在 `g-486` 之外另立工具遮蔽修复**；`g-486` 仍具备「跨宿主版本兼容防火墙」与「补齐原生 `list_agents` 隐藏真实 UUID 及 `goal/attempt/card` 映射的可观测性」两项独立动机，但开工前应修订判据 1/7 中过时的「team 版 `send_message` 占位」硬前置。

---

## 1. 实验环境、方法边界与证据等级说明

本调查严格区分四级证据，**绝不将手工装配实测、静态分析或设计推导冒充远端真实 LLM 端到端或已实测结论**：

| 证据等级 | 含义与运行方式 | 本次覆盖范围 |
|---|---|---|
| **CLI 默认配置实测** | 在独立 `DSH_HOME=tmp/g-656-exp/dsh-home` 直接运行已安装的 `dsh` `0.2.3-alpha.3` 二进制 | `dsh --version`、`dsh --profile web --dump-default-config`、`dsh --profile headless --dump-default-config` |
| **手工装配 Cordis 实测** | 准确定义：**真实宿主组件（`dsh@0.2.3-alpha.3`）、手工装配 Cordis、切换会话 Team 模式**。脚本 `tmp/g-656-exp/run-exp.mjs` 在独立 workspace `tmp/g-656-exp/ws-runtime` 中加载本机真实 DSH `0.2.3-alpha.3` 服务与插件（`Context`、`SessionStore`、`SessionQueryEngine`、`SessionProjections`、`SystemPrompt`、`ToolRuntime`、`dsh-tool-registry-native`、`LocalFileSystem`、`WorkingDirectoryService`、`AgentRegistry`、`LlmRuntime`、`AgentLoop`、`SubagentRuntime`、`dsh-subagent-spawn-in-process`、`dsh-subagent-fork-in-process`、`TeamService`、`dsh-tool-agent-team`、`dsh-tool-subagent-control`、`dsh-tool-subagent`）及主树构建产物 `dist/index.js`，但包含下文 1.1 节列出的全部替代件与边界限制 | EXP 1（会话 Team 模式 OFF/ON 工具面与 6 个重点工具 schema 对照）、EXP 2（开启态四种不可见成因）、EXP 3（开启态 3A–3D 四路径）、EXP 4（2×2 组合矩阵） |
| **静态分析** | 直接读取本机 DSH `0.2.3-alpha.3` 已安装 JS/TSX 源码、当前工作树 `.worktrees/g-656-att-01`（`d97fc53`）源码及 `.worktrees/g-641-att-01` 未提交草案（只读） | 插件注册与移除键、Web UI 组件、关闭态原生工具返回格式、板级 `supervisor.agent_teams` 消费点、`fillCard`/`bindCardChild` 校验链 |
| **UNVERIFIED（真实阻塞）** | 如实记录因凭据、旧版宿主或外部插件缺失无法实机闭环的项目 | ① 独立 `DSH_HOME` 远端 LLM `dsh --profile headless`（阻塞点：`MISSING_CREDENTIAL`，见 1.3 节）；② 旧版 DSH `<=0.2.2`（v1 Agent Teams 形态，本机无安装）；③ `reflex_delegate` 外部插件（本机与仓库均无该插件）；④ 插件热装卸对比与关闭态原生派发运行实测（本次未运行） |

### 1.1 手工装配 Cordis 实验的全部替代件与明确边界（`tmp/g-656-exp/run-exp.mjs`）

为保证结论不超范围外推，以下完整列出 `tmp/g-656-exp/run-exp.mjs` 相对真实完整 CLI/Web 会话的替代件与测量边界：

1. **凭据服务替换**（`run-exp.mjs:34-44, 77`）：以进程内内存对象 `memoryCredentials()` 替代宿主真实凭据存储服务（`ctx.provide("credentials", memoryCredentials())`）。
2. **LLM 适配器替换**（`run-exp.mjs:91-135`）：向真实 `LlmRuntime` 注册进程内确定性 `LlmAdapter`（`provider="fake"`, `model="fake-model"`），捕获 `systemPrompt`、`messages` 与模型可见 `tools` 列表并返回固定文本 `"ack-from-in-process-adapter"`；**不联网、不耗额度，也不包含真实模型的自主工具选择行为**。
3. **5 个基础占位工具**（`run-exp.mjs:147-156`）：手工注册 `read`、`write`、`edit`、`bash`、`pwsh` 五个空桩工具以满足 `dsh-graph` 启动时的能力探测前置。
4. **直接调用工具 handler（非模型自主发起）**（`run-exp.mjs:213-225`）：测试步骤通过 `execTool(name, args, agent)` 直接调用 `def.execute(args, execCtx)` 与 `def.output.render`，验证的是宿主工具注册表、服务执行链与状态机语义，而非真实 LLM 的自主规划决策。
5. **切换会话级 Team 模式（非插件装卸对照）**（`run-exp.mjs:159-162, 285`）：实验在启动时已挂载 `tool-agent-team`、`tool-subagent-control`、`tool-subagent` 全部官方插件，随后调用 `ctx.agentTeams.setEnabled(rootAgent, false → true)` 对比**已挂载插件下的会话 Team 模式开/关**，**未测插件卸载/重新加载场景**。
6. **工具 Schema 对比范围**（`run-exp.mjs:184-203, 292-297`）：仅对 `focusNames` 中的 **6 个共享重点工具**（`list_agents`、`list_subagent_models`、`send_message`、`subagent`、`subagent_fork`、`wait_agent`）执行了完整参数 schema diff（`sharedFocusSchemaDiffs`）；对 **53 个 `graph_*` 工具仅核对了注册数量（53）与名称集合未增减，未逐一执行完整 schema diff**。
7. **关闭态原生派发未单独实测**（`run-exp.mjs:285, 309-340`）：EXP 2 与 EXP 3 均在会话 Team 模式开启态（`teamEnabled=true`）下运行；关于关闭态原生工具同样不返回 UUID 的结论仅来自静态代码证据，未在关闭态重复运行派发与消息用例。

### 1.2 运行时加载产物与报告引用源码的区分口径

- **实验运行时加载的主树构建产物**：`run-exp.mjs:69` 加载的是主仓库既有构建产物 `/home/miuzel/workspace/personal/dsh-graph/dist/index.js`（文件 mtime `2026-12-03 18:19:35 +0800`，体积 `744630` B，对应 `c3865fe` `release(v1.2.0): merge v1.2.0-test into main`）。经只读 `git -C /home/miuzel/workspace/personal/dsh-graph diff --name-status c3865fe..d97fc53` 核实，`c3865fe..d97fc53` 之间仅有 2 个文档文件变更（`A docs/handoff-2026-12-04-v1.2.0.md`、`M docs/release-notes-v1.2.0.md`），无源码变更。
- **报告中静态分析引用的候选/工作树源码**：本文引用的 `dsh-graph-host/index.js` 与 `core/ops.ts` 行号均来自当前只读调查工作树 `/home/miuzel/workspace/personal/dsh-graph/.worktrees/g-656-att-01`（基线 `d97fc53`）；此外 `run-exp.mjs:70-71` 使用该工作树的 `core/ops.ts` 与 `core/events.ts` 做隔离 workspace 初始化与事件读回断言。

### 1.3 远端真实 LLM 端到端探针（UNVERIFIED 留痕）

- **原始留痕路径**：`tmp/g-656-exp/logs/dsh-headless-real-llm-probe.txt`（由隔离探针 `(cd tmp/g-656-exp/ws && DSH_HOME=tmp/g-656-exp/dsh-home timeout 30 dsh --profile headless "Reply OK")` 产生，`exit=1`）
- **只读复核命令**（仓库根执行）：
  ```bash
  cat tmp/g-656-exp/logs/dsh-headless-real-llm-probe.txt
  ```
- **原样输出**：
  ```text
  dsh: MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it), or export DEEPSEEK_API_KEY in the launching environment
  ```
- **结论标注**：隔离 `DSH_HOME` 下的远端真实 LLM 端到端流标为 **UNVERIFIED（阻塞点：隔离环境无 `DEEPSEEK_API_KEY` 凭据）**。

---

## 2. 判据 1：会话级 Agent Teams 开/关工具面归一化对照表

### 2.1 默认 Profile 装配核验（证据等级：CLI 默认配置实测）

- **原始留痕路径**：`tmp/g-656-exp/logs/dsh-web-default-config.yml`、`tmp/g-656-exp/logs/dsh-headless-default-config.yml`
- **只读复核命令**（仓库根执行）：
  ```bash
  grep -n "agent-team\|tool-subagent" tmp/g-656-exp/logs/dsh-headless-default-config.yml
  grep -n "agent-team\|tool-subagent" tmp/g-656-exp/logs/dsh-web-default-config.yml | head -n 25
  ```
- **实测结果**（`dsh-headless-default-config.yml:282-306`、`dsh-web-default-config.yml:290-317, 669-670, 839-851`）：
  - `dsh-base` / `headless` profile 同时装配 `@deepseek-ai/dsh-agent-team`（`maxTasks: 256`）、`@deepseek-ai/dsh-tool-agent-team`、`@deepseek-ai/dsh-tool-subagent-control`（`interrupt: false`）与 `@deepseek-ai/dsh-tool-subagent`（`subagent` + `subagent_fork`）。
  - `web` profile 将全局根级 `tool-subagent*` 置为 `disabled: true`（`dsh-web-default-config.yml:305-317`），在各 `agent-preset` 内重新启用相同三插件（如 `L839-851`、`L1012-1024`），且 `tool-subagent-control` 保持 `interrupt: false`。

### 2.2 已挂载插件下会话级 Team 模式 OFF vs ON 工具面归一化对照表

- **证据等级**：手工装配 Cordis 实测（`runtime-exp-results.json:L9-671`）+ 静态分析（DSH `0.2.3-alpha.3` 插件源码）
- **明确前提**：本表对比的是**已挂载全部官方插件下，会话级 Team 模式 `OFF`（`teamEnabled=false`）与 `ON`（`teamEnabled=true`）**的可见工具集合，**并非插件装卸对照**。
- **原始留痕路径与 JSON 索引**：`tmp/g-656-exp/logs/runtime-exp-results.json`
  - `exp1_toolSurface.off`（`L10-239`：`totalCount=64` `L11`、`graphCount=53` `L12`、`teamEnabled=false` `L13`、`focusNames` `L14-21`）
  - `exp1_toolSurface.on`（`L240-660`：`totalCount=68` `L241`、`graphCount=53` `L242`、`teamEnabled=true` `L243`、`focusNames` `L244-255`）
  - `addedOnTeamEnable`（`L661-666`）、`removedOnTeamEnable`（`L667`）、`sharedFocusSchemaDiffs`（`L668`）、`hasTeamPolicyOff/On`（`L669-670`）
- **只读复核命令**（仓库根执行，不改写任何日志）：
  ```bash
  node -e 'const r=JSON.parse(require("fs").readFileSync("tmp/g-656-exp/logs/runtime-exp-results.json","utf8")).exp1_toolSurface;
  console.log(JSON.stringify({offTotal:r.off.totalCount,onTotal:r.on.totalCount,offGraph:r.off.graphCount,onGraph:r.on.graphCount,added:r.addedOnTeamEnable,removed:r.removedOnTeamEnable,comparedFocusTools:r.off.focusNames,sharedFocusSchemaDiffs:r.sharedFocusSchemaDiffs,hasTeamPolicyOff:r.hasTeamPolicyOff,hasTeamPolicyOn:r.hasTeamPolicyOn},null,2));'
  ```

| 工具名 | 来源插件（DSH `0.2.3-alpha.3` 源码位置） | 会话 Team 模式 OFF（插件已挂载） | 会话 Team 模式 ON（插件已挂载） | 参数 Schema（属性 / `*` 必填） | OFF→ON Schema 核对口径 | 同名占据情况 |
|---|---|---|---|---|---|---|
| `subagent` | `@deepseek-ai/dsh-tool-subagent`（`lib/index.js:344-455`） | 可见 | 可见 | `description*`, `prompt*`, `name`, `provider`, `model`, `reasoning_effort` | **已做完整 schema diff：无差异** | **无占据** |
| `subagent_fork` | `@deepseek-ai/dsh-tool-subagent`（`lib/index.js:344-455`） | 可见 | 可见 | `description*`, `prompt*`, `name` | **已做完整 schema diff：无差异** | **无占据** |
| `list_subagent_models` | `@deepseek-ai/dsh-tool-subagent`（`lib/index.js:167-172`） | 可见 | 可见 | `provider`, `model`（均可选） | **已做完整 schema diff：无差异** | **无占据** |
| `list_agents` | `@deepseek-ai/dsh-tool-subagent-control`（`lib/index.js:32-99`） | 可见 | 可见 | `{}`（无参数） | **已做完整 schema diff：无差异** | **无占据** |
| `send_message` | `@deepseek-ai/dsh-tool-subagent-control`（`lib/index.js:240-278`） | 可见 | 可见 | `agent*`, `message*` | **已做完整 schema diff：无差异** | **无占据（未被 team 版 `{target}` 覆盖）** |
| `wait_agent` | `@deepseek-ai/dsh-tool-subagent-control`（`lib/index.js:182-186`） | 可见 | 可见 | `timeout_ms`（可选） | **已做完整 schema diff：无差异** | **无占据** |
| `interrupt_agent` | `@deepseek-ai/dsh-tool-subagent-control`（`lib/index.js:303-308`） | 未注册（默认 `interrupt: false`） | 未注册（默认 `interrupt: false`） | （仅当配置 `interrupt: true` 时注册） | 两态均未注册 | **无占据** |
| `team_task_create` | `@deepseek-ai/dsh-tool-agent-team`（`lib/index.js:176-210`） | **不可见** | **新增可见** | `subject*`, `description*`, `blocked_by`, `write_scopes` | OFF→ON 新增 | 独立 `team_*` 命名空间 |
| `team_task_list` | `@deepseek-ai/dsh-tool-agent-team`（`lib/index.js:212-261`） | **不可见** | **新增可见** | `cursor`, `limit`, `owner`, `ready`, `status`, `unowned` | OFF→ON 新增 | 独立 `team_*` 命名空间 |
| `team_task_get` | `@deepseek-ai/dsh-tool-agent-team`（`lib/index.js:263-277`） | **不可见** | **新增可见** | `task_id*` | OFF→ON 新增 | 独立 `team_*` 命名空间 |
| `team_task_update` | `@deepseek-ai/dsh-tool-agent-team`（`lib/index.js:279-345`） | **不可见** | **新增可见** | `task_id*`, `expected_revision*`, `action*`, `subject`, `description`, `blocked_by`, `write_scopes`, `owner` | OFF→ON 新增 | 独立 `team_*` 命名空间 |
| `graph_*`（53 个） | `dsh-graph`（运行时加载主树 `dist/index.js`） | 全部 53 个可见 | 全部 53 个可见 | — | **仅核对注册数（53）与名称集合无增减；未逐一做完整 schema diff** | **无占据** |

> 注：实验总工具数 `OFF = 64`（53 个 `graph_*` + 6 个 subagent/control + 5 个基础占位工具 `read/write/edit/bash/pwsh`），`ON = 68`（`+4` 个 `team_task_*`），`removedOnTeamEnable = []`。

### 2.3 重点核查：`send_message`、系统提示词与浏览器 UI 变化

1. **`send_message` 是否被同名占据（证据等级：静态分析 + 手工装配 Cordis 实测）**：**否**（DSH `0.2.3-alpha.3`）。全包静态检索（`tmp/g-656-exp/logs/dsh-023-alpha3-team-grep.txt`）显示：`dsh-tool-agent-team/lib/index.js:116-121` 的 `TEAM_TOOL_NAMES` 仅含 4 个 `team_task_*` 工具，不再定义 `send_message` 或独立 teammate 派发工具；唯一注册 `send_message` 的插件是 `dsh-tool-subagent-control/lib/index.js:240-278`。旧版 v1 配置键已在 `dsh-agent-team/lib/index.js:700-704, 755`（`maxMembers`、`maxMessageBytes`、`disposalTimeoutMs`）与 `dsh-tool-agent-team/lib/index.js:21-25, 137`（`interrupt`、`freshProvider`、`forkProvider`）中硬拒绝并注释迁移原因（*"removed when Team reused subagent creation and messaging"*）。
2. **会话 Team 模式开启时确实发生的提示词变化（证据等级：手工装配 Cordis 实测 + 静态分析）**：
   - `dsh-tool-agent-team/lib/index.js:170-174`：向根代理及活跃后代注入 `systemPrompt` section `team:policy`（`"Agent Teams is available in this session..."`）；EXP 1 实测 `hasTeamPolicyOff=false → hasTeamPolicyOn=true`。
   - `dsh-tool-subagent-control/lib/index.js:291`：子代理 `subagent:identity` 条件 `if (names.parent !== void 0 && ctx.get("agentTeams")?.isEnabled(agent) !== true)` 在 Team 开启时变为 `false`，从而**省略** `"When you finish, use send_message to send a self-contained result to the agent that delegated you..."` 这句完成汇报指引（EXP 4 实测 `childSystemHasNonTeamFinishHint` 由 `true → false`）。
3. **浏览器 UI 是否隐藏传统 subagent（证据等级：静态分析）**：
   - 留痕路径：`tmp/g-656-exp/logs/dsh-023-alpha3-ui-team-grep.txt`；
   - `dsh-client-ui-subagent/src/client/` 下 `grep -n "team\|Team\|agentTeams"` 命中 **0 条**；`dsh-client-ui-agent-team/src/client/mount.ts:77` 仅将任务板挂载于 subagents 之后（`// After subagents (200), before background jobs (300).`），不隐藏传统 subagent 列表。

---

## 3. 判据 2：「传统 subagent 不可见」四种成因逐一判定

- **原始留痕路径与 JSON 索引**：`tmp/g-656-exp/logs/runtime-exp-results.json`
  - `exp2_fourCauses`（`L672-849`，`teamEnabled=true` `L673`）
  - `cause1_toolsRegistered`（`L674-680`）、`cause2_teammateRosterOnly`（`L681-726`）、`cause3_cannotGetRealChildId`（`L727-741`）、`cause4_cannotDeliverAfterGettingId`（`L742-774`）、`childPromptObservations`（`L775-848`）
- **只读复核命令**（仓库根执行）：
  ```bash
  node -e 'const r=JSON.parse(require("fs").readFileSync("tmp/g-656-exp/logs/runtime-exp-results.json","utf8")).exp2_fourCauses;
  console.log(JSON.stringify({teamEnabled:r.teamEnabled,cause1:r.cause1_toolsRegistered,cause2:{nativeChildListed:r.cause2_teammateRosterOnly.nativeChildListed,ownerAssigned:r.cause2_teammateRosterOnly.teamTaskOwnerAssignedToNative.owner,sendByNameDelivered:r.cause2_teammateRosterOnly.sendByNameDelivered},cause3:{ret:r.cause3_cannotGetRealChildId.nativeSubagentReturnValue,hasUuid:r.cause3_cannotGetRealChildId.nativeSubagentHasUuidField,listHasUuid:r.cause3_cannotGetRealChildId.listAgentsHasUuidField},cause4:{byNameTurn:r.cause4_cannotDeliverAfterGettingId.sendByName.observedInChildLlmTurn,byUuidTurn:r.cause4_cannotDeliverAfterGettingId.sendByUuid.observedInChildLlmTurn}},null,2));'
  ```

| 成因编号与定义 | DSH `0.2.3-alpha.3` 判定 | 证据等级（严格区分开启态实测 vs 关闭态静态） | 直接实测与源码依据 |
|---|---|---|---|
| **① 工具未注册** | **不成立** | 开启态：**手工装配 Cordis 实测 + 静态分析**；<br>关闭态：**手工装配 Cordis 实测（EXP 1 工具表）+ 静态分析** | `exp2_fourCauses.cause1_toolsRegistered`（`L674-680`）全部为 `true`（`subagent`、`subagent_fork`、`list_agents`、`send_message`、`wait_agent`）；EXP 1 实测 `removedOnTeamEnable: []`（`L667`）。 |
| **② 工具在但只认 teammate 名册** | **在 `0.2.3-alpha.3` 不成立**（旧版 `<=0.2.2` v1 宿主形态属跨版本差异，未在本机实测标 **UNVERIFIED**） | 开启态：**手工装配 Cordis 实测 + 静态分析**；<br>关闭态：**静态分析**（无独立 teammate 名册） | 开启态下，原生 `subagent` 派发的 `agent-1` 出现在 `list_agents` 返回列表中（`nativeChildListed=true`，`L706`），且 `graph_start_attempt` 派发的 `agent-2` 也出现在 `list_agents`（`L907-911`）；`team_task_update(action="reassign", owner="agent-1")` 成功分配给 `agent-1`（`L707-718`）；`send_message({ agent: "agent-1", ... })` 投递成功（`L719`）。 |
| **③ 能派发但拿不到真实 `child_id`（Session UUID）** | **成立（且与会话 Team 开关无关）** | 开启态：**手工装配 Cordis 实测 + 静态分析**；<br>关闭态：**静态分析**（本次未在关闭态单独运行原生派发实验） | 1) 静态 + 开启态实测：`dsh-tool-subagent/lib/index.js:443-455` 调 `ctx.subagents.startActivation(...)` 后仅返回 `{ kind: "activation", name: "agent-1" }`（`L728-731`），渲染仅 `"started subagent agent-1"`（`L732-737`），丢弃真实 UUID（`nativeSubagentHasUuidField=false` `L738`）；<br>2) 静态 + 开启态实测：`dsh-tool-subagent-control/lib/index.js:37-76` 的 `list_agents` schema 为 `additionalProperties: false`，仅含 `{ name, status, description? }`（`listAgentsHasUuidField=false` `L739`）；<br>3) 关闭态判断依据为静态分析：上述两处返回值构造均无 `agentTeams` 分支，故开/关两态均不向模型暴露真实 UUID（如实测中经内部 `resolveName` 取出的 `602de622-e4ae-4c41-849f-d54743247080`，`L740`）。 |
| **④ 能派发且拿得到 id 但无法再投递** | **不成立** | 开启态：**手工装配 Cordis 实测 + 静态分析**；<br>关闭态：**静态分析**（本次未在关闭态单独运行投递实验） | 开启态下等待 `agent-1` 落为 `idle`（`childStateBeforeMessages="idle"`，`L743`）后实测：<br>• `send_message({ agent: "agent-1", ... })` 返回 `messageId` 且在确定性适配器中观察到新 turn（`observedInChildLlmTurn=true`，`L744-758`）；<br>• `send_message({ agent: "<真实UUID>", ... })` 经 `dsh-subagent/lib/index.js:3395-3402` 的 `resolveName` 直接 `brandString(name)` 透传，同样返回 `messageId` 并触发新 turn（`observedInChildLlmTurn=true`，`L759-773`）；<br>• 对 `graph_start_attempt` 派发的子代理按 UUID 调用 `send_message` 亦成功返回 `messageId`（`L913-915`）。 |

---

## 4. 判据 3：会话 Team 模式开启时 `dsh-graph` 自身路径实测（3A–3D）

- **运行条件**：会话 Team 模式开启（`exp3_dshGraphPaths.teamEnabled=true`，`L851`）；运行时加载主树 `dist/index.js`（见 1.2 节）。
- **证据等级**：手工装配 Cordis 实测（直接调用 `execTool` handler，非真实模型自主发起）+ 静态分析（工作树 `.worktrees/g-656-att-01` 源码）。
- **原始留痕路径**：`tmp/g-656-exp/logs/runtime-exp-results.json`（`exp3_dshGraphPaths`：`L850-1050`）
- **只读复核命令**（仓库根执行）：
  ```bash
  node -e 'const e=JSON.parse(require("fs").readFileSync("tmp/g-656-exp/logs/runtime-exp-results.json","utf8")).exp3_dshGraphPaths;
  console.log(JSON.stringify({
    teamEnabled: e.teamEnabled,
    "3A": { cardId: e.path3A_graphStartAttemptCard.cardId, fill: e.path3A_graphStartAttemptCard.fillResult, status: e.path3A_graphStartAttemptCard.cardAfterFill.status, mismatches: e.path3A_graphStartAttemptCard.events.mismatches.length, hasSendMsgId: Boolean(e.path3A_graphStartAttemptCard.sendMessageByUuidResult.messageId) },
    "3B": { cardId: e.path3B_nativeSubagentBindDisplayName.cardId, bindOk: e.path3B_nativeSubagentBindDisplayName.bindResult.ok, boundChildId: e.path3B_nativeSubagentBindDisplayName.bindResult.child_id, childFillErr: e.path3B_nativeSubagentBindDisplayName.childFillError.message, supFillErr: e.path3B_nativeSubagentBindDisplayName.supervisorFillError.message, finalStatus: e.path3B_nativeSubagentBindDisplayName.cardFinal.status, mismatches: e.path3B_nativeSubagentBindDisplayName.events.mismatches.length },
    "3C": { cardId: e.path3C_nativeSubagentBindRealUuid.cardId, fill: e.path3C_nativeSubagentBindRealUuid.fillResult, status: e.path3C_nativeSubagentBindRealUuid.cardFinal.status, mismatches: e.path3C_nativeSubagentBindRealUuid.events.mismatches.length },
    "3D": { attempt: e.path3D_graphStartAttemptGoal.dispatchResult.attempt, reportStatus: e.path3D_graphStartAttemptGoal.reportStatusResult }
  }, null, 2));'
  ```

| 路径 | 操作序列 | 实际结果 | 原样输出 / 错误原文与事件统计 | `runtime-exp-results.json` 精确行号与字段索引 |
|---|---|---|---|---|
| **3A：官方 `graph_start_attempt(goal, card)` 采集派发** | `graph_start_attempt({ goal: "g-001", card })`（内部直调 `ctx.subagents.startActivation` 并 `bindCardChild` 写真实 UUID）→ 真实子代理调 `graph_fill_card` | **成功** | `fillResult`: `{"ok":true}`；`cardAfterFill.status="filled"`；`events`: `card.shared_created=1, card.shared_referenced=1, card.collecting=1, card.filled=1, mismatches=[]`；`list_agents` 可见 `agent-2`（`graph:collect/g-001/shared-9bab8d07`）；按 UUID 调 `send_message` 返回 `messageId`。 | `path3A_graphStartAttemptCard`（`L852-916`）：<br>`dispatchResult` `L854-858`、`cardBeforeFill` `L859-870`、`fillResult` `L871-873`、`cardAfterFill` `L874-885`、`events` `L886-895`、`listAgentsSeesGraphChild` `L896-912`、`sendMessageByUuidResult` `L913-915` |
| **3B：原生 `subagent` + 手动 `graph_bind_collect_card(child_id="agent-3")`（短名错绑导致回填拒绝的机制复现）** | 原生 `subagent` 返回 `name="agent-3"` → 主管调 `graph_bind_collect_card({ goal: "g-001", card, child_id: "agent-3" })` → 真实子代理（`actor="agent:<UUID>"`）调 `graph_fill_card` → 主管（`actor="agent:sess-g656-lead"`）调 `graph_fill_card` | **绑定静默成功，随后子代理与主管回填均硬拒绝，卡片滞留 `collecting`（`mismatch=2`）** | • `bindResult`: `{"ok":true,"card":"shared-6e99a1d1","child_id":"agent-3","parent_session_id":"sess-g656-lead"}`；<br>• `childFillError.message`: `共享卡 shared-6e99a1d1 正在由 agent-3 收集，只有绑定的收集者（或 human override）可写入——请等待收集完成`；<br>• `supervisorFillError.message`: 同上；<br>• `events`: `total=5, card.collecting=1, card.fill_mismatch=2, card.filled=0`，`cardFinal.status="collecting"`。 | `path3B_nativeSubagentBindDisplayName`（`L917-989`）：<br>`spawnedName` `L919`、`actualChildUuid` `L920`、`bindResult` `L922-927`、`cardAfterBind` `L928-939`、`childFillError` `L940-943`、`supervisorFillError` `L944-947`、`cardFinal` `L948-959`、`events` `L960-988`（两条 `mismatches` 位于 `L968-987`） |
| **3C：原生 `subagent` + 手动 `graph_bind_collect_card(child_id=<真实UUID>)`** | 对同一子代理 `agent-3`，经内部 `resolveName` 取得真实 UUID 后调 `graph_bind_collect_card` → 子代理调 `graph_fill_card` | **成功** | `fillResult`: `{"ok":true}`；`cardFinal.status="filled"`；`events`: `total=4, card.collecting=1, card.filled=1, mismatches=[]`。 | `path3C_nativeSubagentBindRealUuid`（`L990-1024`）：<br>`boundUuid` `L992`、`bindResult` `L993-998`、`fillResult` `L999-1001`、`cardFinal` `L1002-1013`、`events` `L1014-1023` |
| **3D：官方 `graph_start_attempt(goal)` 执行 attempt 派发** | `graph_start_attempt({ goal: "g-002", worktree: false })` → 真实子代理调 `graph_report_status` | **成功** | `attempt="att-001"` 派发成功并记录真实 UUID `child_id`；子代理调 `graph_report_status` 返回 `{"ok":true}`。 | `path3D_graphStartAttemptGoal`（`L1025-1049`）：<br>`dispatchResult` `L1026-1045`、`reportStatusResult` `L1046-1048` |

**机制因果链（静态源码 + 路径 3B 机制复现）**：
- `dsh-graph-host/index.js:8060`：`const actorOf = (exec) => \`agent:${exec?.agent?.id ?? "dsh"}\`;` —— `fillCard` 收到的 `by`/`actor` 恒为真实 Session UUID。
- `dsh-graph-host/index.js:10067-10087`：`graph_bind_collect_card` 直接把入参 `a.child_id` 原样传入 `bindCardChild`（`core/ops.ts:6716-6762`），**不做真实会话存在性检查、不做直接父子归属核验、不做短名到 UUID 解析**。
- `core/ops.ts:6554-6575`：`fillCard` 对 `scope === "shared"` 且 `status === "collecting"` 的卡片严格比对 `opts.by === doc.meta.child_id || opts.by === \`agent:${doc.meta.child_id}\``，不匹配且非 `human:` 即追加 `card.fill_mismatch` 并抛 `GraphError` 硬拒绝。
- **口径界定**：路径 3B 是在手工装配 Cordis 环境中直接调用 `execTool` 完成的**「短名错绑导致回填拒绝（`mismatch=2`）的机制复现」**，精准复现了错绑到双拒的内部状态机链条，但不等同于真实远程模型触发历史故障现场的全链路复现。

---

## 5. 判据 4：板级 `supervisor.agent_teams` × 宿主会话级开关 2×2 组合矩阵

### 5.1 静态代码核查（证据等级：静态分析）

- **原始留痕路径**：`tmp/g-656-exp/logs/static-dsh-graph-refs.txt`（`L1-24`）
- **只读复核命令**（仓库根执行）：
  ```bash
  grep -n "agent_teams" .worktrees/g-656-att-01/dsh-graph-host/index.js .worktrees/g-656-att-01/core/ops.ts .worktrees/g-656-att-01/core/schema.ts
  ```
- **核实结果**（工作树 `.worktrees/g-656-att-01`）：
  1. `dsh-graph-host/index.js:8921`：`enabled = readProjectConfig(root)?.supervisor?.agent_teams === true;` —— 全仓库中 `supervisor.agent_teams` 的**唯一运行时消费点**，仅送入 `resolveAgentTeamsInjection(...)` → `resolveSubagentPrompt(...)`（`core/ops.ts:14631-14662`），决定是否在 `graph_start_attempt` 派发子代理提示词中追加 `prompts/agent-teams-contract.<lang>.md`。
  2. 其余 2 处位于 `dsh-graph-host/index.js:10826, 10921`，均为 `graph_get_settings` / `graph_update_settings` 的配置元信息与参数说明。
  3. 没有任何路径将 `supervisor.agent_teams` 传给 `ctx.tools`、`ctx.agentTeams` 或工具注册/过滤逻辑。

### 5.2 运行态 2×2 实测矩阵（证据等级：手工装配 Cordis 实测）

- **原始留痕路径与 JSON 索引**：`tmp/g-656-exp/logs/runtime-exp-results.json`（`exp4_matrix2x2`：`L1051-1217`，四格分别位于 `L1052-1088`、`L1089-1125`、`L1126-1171`、`L1172-1216`）
- **只读复核命令**（仓库根执行）：
  ```bash
  node -e 'const m=JSON.parse(require("fs").readFileSync("tmp/g-656-exp/logs/runtime-exp-results.json","utf8")).exp4_matrix2x2;
  for (const [k,v] of Object.entries(m)) console.log(k, JSON.stringify({rootTotal:v.rootTotalTools,graph:v.rootGraphToolsCount,rootTeam:v.rootFocusTools.filter(x=>x.startsWith("team_")).length,sendMsg:v.rootSendMessageProps,hostPolicy:[v.rootHasHostTeamPolicy,v.childSystemHasHostTeamPolicy],finishHint:v.childSystemHasNonTeamFinishHint,boardContract:v.childPromptHasBoardTeamsContract,childTeam:v.childLlmTeamTools.length}));'
  ```

| 组合格（板级 `supervisor.agent_teams` × 宿主会话级 `agentTeams`） | 根会话工具总数 | `graph_*` 数量 | 根会话 `team_task_*` 数量 | `send_message` 参数 | 宿主 `team:policy`（根 / 子） | 子代理非 team 结束提示（`dsh-tool-subagent-control:291`） | 子代理提示词含板级契约（`Agent Teams 最小契约`） | 子代理 LLM 可见 `team_task_*` 数 |
|---|---:|---:|---:|---|---|---|---|---:|
| **`board=false × host=false`**（`L1052-1088`） | 64 | 53 | 0 | `agent, message` | `false / false` | `true` | **`false`** | 0 |
| **`board=true × host=false`**（`L1089-1125`） | 64 | 53 | 0 | `agent, message` | `false / false` | `true` | **`true`** | 0 |
| **`board=false × host=true`**（`L1126-1171`） | 68 | 53 | 4 | `agent, message` | `true / true` | `false` | **`false`** | 4 |
| **`board=true × host=true`**（`L1172-1216`） | 68 | 53 | 4 | `agent, message` | `true / true` | `false` | **`true`** | 4 |

**可证伪结论**：
- 对比 `(board=false, host=false)` vs `(board=true, host=false)` 以及 `(board=false, host=true)` vs `(board=true, host=true)`：板级 `supervisor.agent_teams` 翻转时，**仅「子代理提示词是否包含板级扇出契约」发生 `false → true` 变化**，根/子会话的工具总数（64/64 与 68/68）、`graph_*` 数量（53）、`team_task_*` 数量（0/0 与 4/4）、`send_message` 参数（`agent, message`）、宿主 `team:policy` 全部**逐项不变**。
- 静态与运行态双重证实：**板级 `supervisor.agent_teams` 不触碰任何工具注册面**。

---

## 6. 判据 5：隔离与零污染前后对照

- **原始留痕路径**（只读快照，不重跑覆盖）：
  - 实验前快照：`tmp/g-656-exp/logs/baseline-pre.txt`（2026-12-09T19:59:11+08:00）
  - 实验后快照：`tmp/g-656-exp/logs/baseline-post.txt`（2026-12-09T20:18:30+08:00）
- **可执行只读复算命令**（仓库根执行）：
  ```bash
  diff -u tmp/g-656-exp/logs/baseline-pre.txt tmp/g-656-exp/logs/baseline-post.txt || true
  ```
  > 复核说明：该 `diff -u` 输出仅含 2 处非状态差异——`TIMESTAMP` 时间戳行（`19:59:11` → `20:18:30`）与 `curl -I` 截取行数差异多出的第 6 行响应头 `x-content-type-options: nosniff`；其余 `MAIN TREE GIT STATUS`、`MAIN TREE DIST MTIME`、`WORKTREE GIT STATUS`、`WORKTREE HEAD`、`HTTP/1.1 401 Unauthorized`、`DSH VERSION` 逐字节一致。

| 检查项 | 实验前（`baseline-pre.txt`） | 实验后（`baseline-post.txt`） | 对照结果 |
|---|---|---|---|
| 主树 `git status --short` | `?? docs/training/` | `?? docs/training/` | **逐字节一致（无新增污染）** |
| 主树 `dist/index.js` | `2026-12-03 18:19:35.413332265 +0800` / `744630` B | `2026-12-03 18:19:35.413332265 +0800` / `744630` B | **纳秒级一致** |
| 主树 `dist/lib/client.js` | `2026-12-03 18:19:35.338088479 +0800` / `1281515` B | `2026-12-03 18:19:35.338088479 +0800` / `1281515` B | **纳秒级一致** |
| 主树 `dist/package.json` | `2026-12-03 18:19:35.742885026 +0800` / `1572` B | `2026-12-03 18:19:35.742885026 +0800` / `1572` B | **纳秒级一致** |
| 主 GUI `http://127.0.0.1:3080/` | `HTTP/1.1 401 Unauthorized`（在线） | `HTTP/1.1 401 Unauthorized`（在线） | **未受影响** |
| 工作树 HEAD & 产物边界 | `d97fc539f92c436bcb998ce714196956583072a3` / clean | 仅新增/修订 `docs/g656-agent-teams-subagent-visibility.md`，零源码/测试改动 | **完全符合只读调查边界** |

---

## 7. 判据 8：对 `g-641` 与 `g-486` 的可执行裁决建议

### 7.1 对 `g-641` 的裁决：**优先修复绑定身份与归属校验（与 Agent Teams 开关解耦）**

#### 7.1.1 已证实的核心裁决（本次实测 + 静态分析直接支撑）

- **已证实根因**：
  1. `dsh-graph-host/index.js:10067-10087`（`graph_bind_collect_card`）直接把入参 `a.child_id` 原样传入 `bindCardChild`，无真实会话存在性校验、无直接父子归属校验，也不解析短名；
  2. `dsh-graph-host/index.js:8060` 的 `actorOf` 与 `core/ops.ts:6554-6575` 的 `fillCard` 按真实调用者身份（`agent:<UUID>`）比对；
  3. 原生 `subagent` / `list_agents` 不暴露真实 UUID（成因 ③），一旦将短名（如 `agent-3`）绑定至共享卡，路径 3B 已机制复现：真实子代理与主管调用 `graph_fill_card` 均被硬拒绝（`card.fill_mismatch=2`），共享卡滞留 `collecting`。
- **核心必改方向（落于当前主干 `d97fc53` / `v1.3.0-test`，不直接合入基于旧版 `v1.0.0 bfa19c9` 的 `.worktrees/g-641-att-01` 未提交草案）**：
  - 优先修改 **`dsh-graph-host/index.js:10067-10087`（`graph_bind_collect_card`）**：接入宿主 `agents` / `subagents` 服务核验真实会话存在性、直接父子归属与工作区一致，禁止未经核验的任意字符串落盘；
  - 对传入 `agent-N` 短名的处置策略由立项时二选一拍板：
    - **方案 A**：若入参非真实 UUID，先尝试经 `ctx.subagents.resolveName(caller, a.child_id)` 解析候选真实 UUID，再对解析出的真实会话走完整直接父子与工作区归属核验，最终将**真实 UUID**写入 `bindCardChild`；失败则 fail-closed 抛错且零副作用；
    - **方案 B**：严格 fail-closed 拒收一切非真实直接子会话 UUID，显式引导调用方使用 `graph_start_attempt(goal, card)`（路径 3A 已证实可直接写真实 UUID）。

#### 7.1.2 待验证的后续修复建议（本次实验未实测，源自代码审查与历史草案只读比对）

> 以下三项属于基于源码阅读和 `.worktrees/g-641-att-01` 草案（`tmp/g-656-exp/logs/g641-wt-diff.patch`）的延伸设计建议，**均未在本次 `g-656` 实验中构造运行用例实测**，不应视作本次已验证结论，须在 `g-641` 实现阶段单独设计与验证：

1. **空闲/退出采集者的受控主管恢复（未实测）**：
   - 位置：`dsh-graph-host/index.js:9692-9697`（`graph_fill_card`）+ `core/ops.ts:6540-6590`（`fillCard`）。
   - 说明：本次 3B 仅验证了不带恢复开关的默认主管代填被硬拒绝，**未实测** `recover` 显式开关或空闲态检查门禁（例如核验原绑定直接子代理已退出/空闲且 `ownsAgent === "yes"`、不冒充 `human:`、在 `card.filled` 记 `recovered_child`）。
2. **存量短名错绑卡的迁移/恢复边界（未实测，含关键门禁限制提醒）**：
   - **重要提醒**：对于历史已经写入短名（如 `child_id: "agent-3"`）的存量错绑共享卡，若恢复逻辑要求「卡片记录的 `child_id` 对应真实直接子会话 UUID 且满足 `ownsAgent === "yes"`」，**存量短名错绑卡不会自然满足该恢复门禁**。因此，若 `g-641` 需要兼容清理存量错绑卡，必须在设计阶段单独明确存量卡的显式处置/解绑策略并单测覆盖，不能假定自动被空闲恢复通道吸收。
3. **`bindCardChild` 并发锁、跨目标隔离与防状态降级（未实测）**：
   - 位置：`core/ops.ts:6716-6762`（`bindCardChild`）及 `dsh-graph-host/index.js:11085-11096`（`bindCollectWithConvergence`）。
   - 说明：参考 `g641-wt-diff.patch` 提出的卡片级 `withLocalLock`、`doc.meta.collection_goal` 跨目标隔离、以及「子代理在绑定前已完成填卡时防止把 `filled` 降级回 `collecting`」均属静态代码推理，**本次实验未构造并发竞态或跨目标覆盖用例**，列为 `g-641` 实现时的待验证加固项。

### 7.2 对 `g-486` 的裁决与是否需追加工具遮蔽修复

1. **是否需要另立 Agent Teams 工具遮蔽修复**：**在本次已测的 DSH `0.2.3-alpha.3` 上，无证据要求在 `g-486` 之外另立工具遮蔽修复**。在 `0.2.3-alpha.3` 的 Agent Teams v2 架构下，开启会话 Team 模式移除工具数为 `0`，6 个重点共享工具 schema 差异为 `0`，全局 `send_message({ agent, message })` 未被 team 版 `{target}` 占据且实测投递畅通。
2. **对 `g-486` 本身的处置建议（保留并重校准动机与判据）**：
   - **判据修订**：`g-486` 描述与判据 1/7 中「Agent Teams 开启时全局 `send_message` 被 team 版 `{target}` 占据」的前提在 DSH `0.2.3-alpha.3` 已不复现，建议开工前通过 `graph_amend_goal` 修订该硬验收前置，避免在 `0.2.3-alpha.3` 上因无法复现“被占位”而卡验收。
   - **保留两项独立价值**：
     1. **补齐 UUID 与看板归属的可观测性缺口**：原生 `list_agents` 只暴露短名 `agent-N`（不暴露真实 Session UUID，也无 `goal / attempt / card` 映射）；`dsh-graph` 自有列举工具可直接提供「真实 UUID + 短名 + 看板归属 + 运行态」，直接解决成因 ③ 带来的定位黑盒。
     2. **跨宿主版本兼容防火墙**：在声明兼容区间 `>=0.2.2-rc.5 <0.2.4-0` 内的旧版宿主（如尚未升级至 v2 Agent Teams 的 `0.2.2-rc.5`，本机未测 UNVERIFIED）若仍存在 v1 同名遮蔽，`graph_*` 前缀工具可确保跨版本安全。
3. **关于负责人体感「关闭 Agent Teams 才能正常汇报」的线索提示**：
   - 若历史现象发生在旧版 DSH `<=0.2.2`（v1），可能源自当时 `send_message({target})` 遮蔽（旧版未在本机复测，标 UNVERIFIED）；
   - 若发生在 `0.2.3-alpha.3`，需留意第 2.3 节静态+实测确认的提示词变化：`dsh-tool-subagent-control/lib/index.js:291` 在会话 Team 模式开启时会省略子代理「完成时调 `send_message` 汇报」的指引句，虽不阻断 `graph_report_status` / `graph_fill_card`，但可能影响依赖原生 `subagent` 主动回报的工作流。

---

## 8. 证据索引与可溯源产物清单

所有原始留痕均保留于主仓库 `tmp/g-656-exp/logs/`（本次修订未重跑、未覆写任何历史日志）：

| 证据 ID | 文件路径（相对主仓库） | 证据等级 | 覆盖判据 / 精确索引 |
|---|---|---|---|
| **E-01** | `tmp/g-656-exp/logs/baseline-pre.txt`、`tmp/g-656-exp/logs/baseline-post.txt` | CLI / 文件系统快照 | 判据 5：主树 `git status`、`dist/` 纳秒 mtime/size、主 GUI `3080`、worktree HEAD 前后对照 |
| **E-02** | `tmp/g-656-exp/logs/dsh-web-default-config.yml`、`tmp/g-656-exp/logs/dsh-headless-default-config.yml` | CLI 默认配置实测 | 判据 1：DSH `0.2.3-alpha.3` `web`（`L290-317, 669-670, 839-851`）与 `headless`（`L282-306`）默认装配 |
| **E-03** | `tmp/g-656-exp/logs/dsh-headless-real-llm-probe.txt` | UNVERIFIED 留痕 | 判据 6：独立 `DSH_HOME` 远端 LLM `MISSING_CREDENTIAL` 原样输出（`exit=1`） |
| **E-04** | `tmp/g-656-exp/logs/dsh-023-alpha3-team-grep.txt` | 静态分析 | 判据 1、2：全宿主引用检索，证实 v2 移除旧配置键、`dsh-tool-agent-team:116-121` 仅注册 4 个 `team_task_*`、`send_message` 唯一归属 `dsh-tool-subagent-control:240-278` |
| **E-05** | `tmp/g-656-exp/logs/dsh-023-alpha3-ui-team-grep.txt` | 静态分析 | 判据 1、2：Web UI `dsh-client-ui-subagent` 无 team 隐藏逻辑，`dsh-client-ui-agent-team/src/client/mount.ts:77` 仅追加任务板区块 |
| **E-06** | `tmp/g-656-exp/run-exp.mjs`、`tmp/g-656-exp/logs/runtime-exp-stdout.txt`、`tmp/g-656-exp/logs/runtime-exp-results.json` | 手工装配 Cordis 实测（含 1.1 节全部替代件与边界） | 判据 1–4：EXP 1（`L9-671`）、EXP 2（`L672-849`）、EXP 3 3A–3D（`L850-1050`：`3A L852-916`、`3B L917-989`、`3C L990-1024`、`3D L1025-1049`）、EXP 4 2×2 矩阵（`L1051-1217`）；运行时加载主树 `dist/index.js` |
| **E-07** | `tmp/g-656-exp/logs/static-dsh-graph-refs.txt`、`tmp/g-656-exp/logs/static-verify-lines.txt` | 静态分析 | 判据 3、4、8：工作树 `.worktrees/g-656-att-01` 源码精确行号（`dsh-graph-host/index.js:8060, 8921, 9692-9697, 10067-10087, 10826, 10921, 11085-11096`；`core/ops.ts:6540-6590, 6554-6575, 6716-6762, 14631-14662`） |
| **E-08** | `tmp/g-656-exp/logs/g641-wt-diff.patch` | 静态分析（只读） | 判据 8：`.worktrees/g-641-att-01` 基于旧版 `v1.0.0 bfa19c9` 的未提交草案对照（仅作 7.1.2 节待验证建议参考） |
