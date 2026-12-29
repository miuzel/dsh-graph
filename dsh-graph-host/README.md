# dsh-graph

[中文](#中文) | [English](#english)

<p align="center">
  <img src="https://raw.githubusercontent.com/miuzel/dsh-graph/main/docs/banner.webp" alt="dsh-graph —— Agent 工作的目标化管理" width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-graph"><img src="https://img.shields.io/npm/v/dsh-graph?style=flat-square&label=npm&color=cb3837" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/dsh-graph"><img src="https://img.shields.io/npm/dm/dsh-graph?style=flat-square&label=downloads&color=cb3837" alt="npm downloads"></a>
  <a href="https://raw.githubusercontent.com/miuzel/dsh-graph/main/dsh-graph-host/package.json"><img src="https://img.shields.io/node/v/dsh-graph?style=flat-square" alt="node engine"></a>
  <a href="https://awesome-dsh-plugin.com"><img src="https://img.shields.io/badge/awesome--dsh--plugin-listed-2f6feb?style=flat-square" alt="awesome-dsh-plugin listed"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="license MIT"></a>
  <a href="https://raw.githubusercontent.com/miuzel/dsh-graph/main/dsh-graph-host/package.json"><img src="https://img.shields.io/badge/DSH-%3E%3D0.3.0--0%20%3C0.5.0--0-2f6feb?style=flat-square" alt="DSH host range"></a>
</p>

---

## 中文

### 概述

**dsh-graph** 是面向 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 的目标看板插件。它将大模型智能体（Agent）的工作流组织为基于图的目标管理（Graph-based Goal Management）。

本包是 DSH 插件本体（npm 包名 `dsh-graph`），单独安装即可获得完整的 DSH 看板能力；v1.0.0 起 CLI / 本地服务 / 技能包 / MCP 亦可按需单独安装（详见 [多包分发设计](https://github.com/miuzel/dsh-graph/blob/main/docs/multi-package-design.md)）。本包同时集成两大核心能力：

- **Host 端**：向 DSH Agent 提供覆盖目标全生命周期的 64 个 `graph_*` 工具，并暴露 `/api/dsh-graph*` REST API（支持看板投影、目标详情查询与写操作）；
- **Client 端**：无缝内嵌于 DSH Web 控制台（`conversation.view` 槽位）的浏览器二维泳道看板，提供直观的可视化交互与实时追踪。

数据以本地纯文本与事件流形式存储于工作区的 `.dsh-graph/` 目录，Git 友好、天然支持协同对账与审计追踪。

---

### 安装方式

在 DSH 环境中运行以下命令即可安装：

```sh
dsh plugin --profile <profile-name> add dsh-graph
```

**当前版本**：v1.8.3。**环境要求**：Node.js ≥ 22（包内预编译 core 运行时）。宿主提供的核心包（`@deepseek-ai/cordis`、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-settings`）以 `peerDependencies` + `peerDependenciesMeta.optional`（DSH 生态惯例）声明，由 DSH 宿主环境提供，安装不产生 peer 告警；`yaml` 为插件自带运行依赖（声明在 `dependencies` 中），避免产生重复的核心包实例。

**宿主兼容范围**：以 `engines.dsh` 为真源，peer 同步声明同一范围（见 `package.json`；精确区间只在该真源维护），覆盖 0.3.x 与 0.4.x 线（含预发布）；声明不等于逐版验证。`0.4.0-alpha.1`、`0.4.0-rc.1` 与参考栈 `0.3.0-rc.4` 已实测；当前 DSH `0.3.0-rc.4` / `0.3.0-rc.5` 与 `0.4.0-alpha.*` / `0.4.0-rc.*` 直接满足声明、无需 `allow-version`；`0.2.x` 线（含 `0.2.2-rc.5`、`0.2.3-alpha.2`、`0.2.3-alpha.3`）已随声明收口放弃、不再支持；`0.5.0` 整线（含 `0.5.0-alpha.1` 等预发布）被 `engines.dsh` 上界排除。`0.1.x`、`0.2.0`、`0.2.1` 及 `0.2.2-rc.3` / `rc.4`、`0.2.3` 各版均不再声明支持。未逐版实测的版本均 **UNVERIFIED**。Node 下限不变（宿主 alpha.2 / alpha.3 曾要求 Node `^24.22.3 || >=26.13.1`）。逐项矩阵及实测状态见 [兼容调查](../docs/g642-compatibility-investigation.md) 与 [0.3.0-rc.2 实测](../docs/host-compat-0.3.0-rc.2.md)，历史移除清单见 [host-compat-v0.25.0.md](../docs/host-compat-v0.25.0.md)。**门禁证据范围**：实测宿主在 engines 存在时独立据此准入（含预发布解析）；当前验证的 `0.3.0-rc.4` 直接满足声明（无需豁免）。**安装提示**：推荐经 DSH 官方插件安装器（`dsh plugin add`，plugin-manager 路径）安装，该路径已验证；宿主携带预发布 cordis（如 `4.2.0-alpha.2`）时直接用 `npm install` 可能因 npm 严格 peer 解析报 `ERESOLVE`，请改用官方安装器（勿以 `--legacy-peer-deps` 作为常规用法）。另保留历史调查：已核实的 `0.2.1-rc.5`、`0.2.2-alpha.3` 和 `0.2.2-rc.1` 实现优先 engines，在上述已核实的新实现中 peer 分支不会执行；`0.2.0-rc.2` 及更早则只读 peer。这些旧版记录均属历史且已不在支持范围，不推断门禁切换的首次引入版本。

**平台状态**：逐项实测明细与留痕以 [docs/platform-gate.md](../docs/platform-gate.md) 为准（每个版本各自的原生门禁报告见 `docs/windows-gate-v<ver>.md`）。本文不再维护平台状态副本，以免出现「把上一版的实测记到本版名下」这类漂移。

三平台使用同一安装包。**已知限制**：① macOS 默认文件系统 APFS 大小写不敏感 —— 仅大小写不同的目标编号 / 版本泳道会落到**同一实体**，请勿只用大小写区分；② macOS 上若工作区路径**经显式传入且含符号链接**（如位于 `/tmp`、`/var` 之下），会被拒绝并报 `graph root symlink is not allowed`；由 `process.cwd()` 推导的路径不受影响。

每个版本改了什么见 [CHANGELOG](https://github.com/miuzel/dsh-graph/blob/main/CHANGELOG.md)（唯一真源）。已发布版本支持通过 npm 与 dsh-market 生态分发。

---

### 升级残留自检与清理

**现象**（外部报告）：升级宿主后 Web GUI 冷启动报
`web boot: N entry did not activate` / `<插件名>: failed` —— 插件的 host 半边（`graph_*` 工具）正常、热加载也正常，只有浏览器半边不激活。

**成因**：`dsh.client.inject` **不是「名录」，而是加载顺序边**。浏览器端 loader
（`@deepseek-ai/dsh-client-modules/lib/client.js`）只对 inject 中**已存在于客户端清单**的包名做前置加载，
名字不在清单里就**静默跳过**。而 `@deepseek-ai/dsh-client-runtime` 自 dsh 0.2.x 起**不再随宿主分发**
（在 dsh 0.1.5-rc.2 / 0.1.7-rc.2 / 0.2.0-rc.2 / 0.2.1-alpha.2 的安装树里均无此包），但它的包清单**仍声明 `dsh.client`**：
升级过程中若这个旧条目/旧副本残留在 profile 里，它会**重新变成一条客户端清单行**；该行的加载失败会被级联成
`client-modules: "<插件>" not loaded because dependency "…" failed`，把**任何仍声明它的插件**一起拖死。
干净安装没有这一行，所以不复现。**dsh-graph 已删除该声明**（即使残留仍在，本插件也不再是它的消费者）。

**首选动作：把 dsh-graph 升级到含本修复的版本即可，残留无需处理。** 含本修复的版本已不再声明该死引用 ⇒ 无论 profile 里是否还残留旧副本，本插件都不再是它的消费者，也不会被它拖死。下面的自检只是「想确认现状」时的只读排查；清理残留是**可选**的进阶动作。

**自检（全部只读；下述命令已在隔离实例 dsh 0.2.0-rc.2 / 0.1.7-rc.2 上实测）**：

把 `<DSH_HOME>` 换成你的 DSH home：web 版默认是 `~/.dsh`（也可由 `DSH_HOME` 环境变量指定）；**桌面版是另一套路径**，请以该壳的配置/日志里显示的 profile 目录为准。

```sh
# ① 本插件的声明 —— 期望 3 项，且不含 dsh-client-runtime
node -e 'console.log(JSON.stringify(require(process.argv[1]).dsh.client.inject))' \
  "<DSH_HOME>/profiles/web/node_modules/dsh-graph/package.json"

# ② profile 清单里是否还列着它 —— 期望输出 0
#    （注意：grep -c 在计数为 0 时退出码是 1，看打印出的数字即可，不要看退出码）
grep -c dsh-client-runtime "<DSH_HOME>/profiles/web/package.json"

# ③ 整个 DSH home 内是否还有名为 dsh-client-runtime 的目录 —— 期望无输出
find "<DSH_HOME>" -type d -name dsh-client-runtime 2>/dev/null

# ④（可选，仅在 Web 版且实例正在运行时）客户端清单里是否还有该行 —— 期望无输出
#    「dsh web」启动行会打印带 token 的 URL，把它原样填进 <URL>
curl -sL -b "" "<URL>" | grep -o '"@deepseek-ai/dsh-client-runtime"' | head -1
```

隔离实例实测结果（dsh 0.2.0-rc.2）：

- ① → `["@deepseek-ai/dsh-client-ui-settings","@deepseek-ai/dsh-client-ui-primitives","@deepseek-ai/dsh-client-ui-sidebar-right"]`
- ② → `0`
- ③ → 无输出
- ④ → 无输出；`curl` 返回 200、35125 字节（同一命令对清单里**确实存在**的行名如 `@deepseek-ai/dsh-client-ui-settings` 能打印出来）
- 命令有效性反证（都不是恒真空跑）：在一份确实含该名字的清单文件上 ② 打印 `1`；在 profile 里放入名为 `dsh-client-runtime` 的目录后 ③ **确实打印出该路径**（随即移除）

**清理（可选，先备份）**：仅当你确实想清干净、且 ②非 0 或 ③有输出时：先**备份** profile，再删除 ③ 打印出的残留目录（并在 ② 命中的清单里去掉对应条目），然后**重启宿主** —— 客户端包元数据在激活期缓存，增删客户端插件必须重启才生效。**风险提示**：在 live profile 上直接删目录/改清单有改坏环境的风险；**更稳妥的替代**是重装同版本 dsh-graph 或新建一个干净 profile。自行清理前务必留备份，异常时用备份复原。

**未验证**：无桌面壳环境可用（`@deepseek-ai/dsh-desktop` 在 npm 为 E404）。上述现象与成因链引用外部报告与宿主源码，
**不声称已复现桌面壳症状**。

---

### 核心特性

- **四阶段生命周期状态机**：
  引擎严格约束状态迁移：`draft → planning → collecting → ready → in_progress → review → delivered`（任何阶段均可标记进入 `blocked` 阻塞状态）。
- **判据先于执行（Criteria Before Execution）**：
  在目标派发执行前必须登记明确的质量验收判据，最终评审严格依照逐条判据核验交付物，杜绝模糊交付。
- **结构化上下文卡片**：
  支持文本（Text）、文件（File）、图片（Image）、数据（Data）等多种上下文类型。经历 `empty → collecting → filled → reviewed` 闭环生命周期，为执行子代理提供精确的上下文种子。
- **二维泳道看板**：
  横向按生命周期阶段划分列，纵向按排期划分版本（Version）、暂存池（Backlog）与独立目标（Standalone）泳道；支持拖拽排期。
  `version` 只是**分组标签**（不是产品版本号语义）：带该标签的目标归入 `versions/<version>/` 分组；未指定时默认归属 `backlog`（无版本分组）。
- **目标间关系标记**：
  目标之间可标记「取代 / 调整 / 补充 / 相关」四类关系（也可解除），关系只记在目标文件（frontmatter）这一处真源；看板卡片显示关系徽标，目标弹窗在「目标描述」下方直接列出关系清单（含跨版本与已归档标注）。
- **流畅跨会话交接（Handoff & Supervisor Claim）**：
  支持生成包含看板投影、长期记忆与关键环境事实的 `HANDOFF.md`，换会话后新 Supervisor 可幂等认领上下文并快速接管。同 session 重复 claim 只返回简短幂等状态（不重写/归档 HANDOFF）；真正换主管或显式 `graph_handoff` 才刷新交接。
- **现代交互与双主题适配**：
  完整适配深色与浅色双套主题（自动跟随 DSH 全局主题变量）；外部数据更新时支持微光动画提醒（支持系统的 `prefers-reduced-motion` 无障碍降级）；弹窗拖拽防误关。

### 外部 MCP 与独立看板工具面

`goal-graph mcp` 零配置 stdio 运行：同进程自启内嵌 Web 共享权威时写模式 45 项（只读 12 项）；复用他人进程 Web 或 `--no-web` 时为 43 / 11；显式 `goal-graph serve` 默认只读 12 项、`--allow-write` 为 45 项（11 只读 + 32 写 + 2 纸条）。DSH 插件宿主面为 64 个 `graph_*` 工具。

---

### 设计哲学（面向首次接触本插件的用户）

想先弄懂「dsh-graph 为什么这样组织开发」——目标生命周期与状态机、判据门禁与人工 gate、派发与隔离三件套、
attempt 与结果面、独立复核与留痕真源、版本泳道与发布红线、记忆分级、事件先行——请读
[设计哲学（中文）](https://github.com/miuzel/dsh-graph/blob/main/docs/design-philosophy.zh.md)：
它逐条给出代码真源引用，并附 archify 交互式图（内联静态预览 + 可交互 HTML）；图只画今天已实现的
状态流转与角色分工，图内不含文件、函数或内部产物名，1.0 路线见文档 §13。

---

### 看板纸条通道（request notes）

其他会话/外部宿主可以给当前主管留一张「待办意图纸条」，主管**在每回合结束后**才收到一份紧凑摘要——
回合进行中绝不打断，纸条**永不自动执行**（是否处理、如何处理完全由主管自主决定）。

- **存储单一真源**：纸条格式、签名（HMAC-SHA256）、三态目录与状态机全部在 `core/requests.ts`，
  与独立服务（`goal-graph serve`）共用同一模块；插件侧不自拼 frontmatter、不读写纸条文件。
- **轮询节奏**：主管 `running` 期间零扫描；`running → idle` 后 2s 防抖扫一次；相邻两次扫描
  ≥ 15s 硬冷却；持续空闲按 30s → 60s → 120s → 300s 退避；同进程写纸条后置 `dirty` 可零延迟唤醒，
  但仍受防抖与冷却约束。
- **投递**：复用 `agent.send(message, "next-turn", true)` 注入摘要，单次 ≤ 5 条、总长 ≤ 1,400 字符；
  同一纸条未变动时 ≥ 10 分钟才重复提醒。
- **鉴权**：只有 `sessionId === readSupervisorSession(root)` 的主管会话能领用/结单；其他会话被拒并留
  `request.consume_denied` 事件。`session_id: "unknown"`（未做会话级校验）的纸条在插件侧**默认不自动消费**，
  摘要中如实标注「未验证」，绝不当作已认证主管指令。
- **写入 / 只读诊断入口**（与轮询器共用同一进程权威，签名密钥不离开进程）：

  | 方法 | 路径 | 说明 |
  | --- | --- | --- |
  | `POST` | `/api/dsh-graph/requests` | 写纸条。先过 §9.2 写入前门禁，成功后同进程 `dirty` 唤醒（仍受防抖/冷却约束） |
  | `GET` | `/api/dsh-graph/requests` | 只读待办状态（诊断；**绝不**返回未签名正文） |

  两条均走既有 `/api/dsh-graph/*` 的 Cookie/Origin 鉴权边界。**HTTP 面只负责「写」与「只读诊断」，
  不参与消费**——GitHub 前端没有宿主注入的真实会话身份，认得你的 Cookie，认不出你是哪个 DSH 会话，
  所以领用/结单不从 HTTP 走。
  通道未启用 ⇒ 503；门禁不通过（无活跃主管 / 根指纹不符 / 未初始化）⇒ 409 + 可读原因。
- **写入前门禁**：没有与本 `root_fingerprint` 绑定的活跃主管时拒绝写入并提示先认领主管，
  绝不落一个无人查收的孤儿纸条。
- **生命周期**：插件级 `RequestAuthority` 的签名密钥只驻堆内存、从不落盘；`close()` 时 `fill(0)`；
  插件重启后旧纸条一律作废（`diagnostics` 与事件流可观察）。
- **工具面（g-661 方案 1）**：纸条**消费**由两个新增工具承载 —— `graph_claim_request`（领用 todo→doing）
  与 `graph_ack_request`（结单 doing→done）。身份一律取自宿主注入的 `ex.agent.session.id`，核心层再强制
  `sessionId === readSupervisorSession(root)`；HTTP 面**不参与消费**（请求体里的 `session_id` 是调用方自报，
  拿它标 `verified` 就是伪验）。两者对**子代理无条件 deny**（`agent/created` + `at.restrict`），
  子代理既拿不到消费入口，也无法反向指挥主管。`GUIDE_HINT` 仍零增量（不写纸条路径与格式细节）。
- **能力缺失 fail-closed**：宿主缺少 `agent/status` 事件或 `tools.restrict` 时整块不启用，写一行可读诊断，
  看板、其余工具、关照与保活均不受影响。
- **模块开关（`modules.request_notes`）**：纸条是一个可关闭的工作区模块切片（见下方「模块开关」）。
  关闭后看板不显示纸条 chip/面板（含「无在线接收方」提示）、`graph_claim_request` / `graph_ack_request`
  对该会话不可见、轮询/投递/注入与纸条 HTTP/待办端点均停下；**已有 `requests/` 数据不删除**，重新开启即恢复。
  未配置/缺省 = 按模块默认值（`request_notes` 默认关闭，其余五个模块默认开启；显式 `true` 才开启纸条）。
- **宿主面依赖清单**（升级 DSH 时逐项核对）：

  | 依赖 | 用途 | 缺失/改名后果 |
  |---|---|---|
  | `ctx.on("agent/status")` | 回合起止信号（`running` 期间零扫描、`running→idle` 后 2s 防抖） | 整块 fail-closed（不崩、不影响其他功能），纸条不再自动投递 |
  | `ctx.on("agent/created")` | 新会话创建时补布防轮询；子代理裁剪挂点 | 晚 claim / HMR 后不自动布防；子代理裁剪失效（判据 6 的依赖） |
  | `ctx.get("agents")` 的 `get(sid)` / `list()` | 把「已登记主管」解析成 live Agent（投递前双重校验真实活跃） | 不投递（保守方向），写入前门禁按「无主管」拒绝 |
  | `agent.send(message, "next-turn", true)` | 投递紧凑摘要（唯一注入通道） | 退避重试；绝不伪造替代通道 |
  | `ctx.tools.restrict({ deny })` | 子代理真裁剪（`graph_claim_request`/`graph_ack_request`） | 整块 fail-closed，不启用纸条通道 |

  `ex.agent.session.id`（工具执行上下文）是消费侧**唯一**身份来源，属宿主公开契约。

---

### 模块开关（`project.yaml` 的 `modules`）

工作区级单层开关（`project.yaml` 的 `modules` 段，只允许真布尔或 `null`；未配置 / `null` / 畸形值按**各模块默认值**：
`request_notes` 默认关闭，其余五个模块默认开启；显式 `true` 才开启纸条）。设置弹窗「模块」页签可切换；也可用 `graph_update_settings` / `POST /api/dsh-graph/settings`。

| 模块 id | 关闭后的影响面 | 受管工具 |
| --- | --- | --- |
| `tags` | 看板标签筛选入口与目标标签编辑器隐藏；工具面裁剪 | `graph_set_goal_tags` |
| `memory` | 记忆入口隐藏；常驻记忆段整段不注入；工具面裁剪 | `graph_memory_add` / `replace` / `remove` / `recall` |
| `shared_cards` | 知识库入口隐藏；共享池工具裁剪；动态记忆里的工具名提及按行剔除 | 共享池五个工具 |
| `automation_prompts` | 主管纪律提示词中的六键自动化指导段不追加（纯提示词面） | 无 |
| `attachments` | 附件工具裁剪；collector 档案与派发提示词自适应 | `graph_store_attachment` / `graph_delete_attachment` |
| `request_notes`（g-723） | 看板纸条 chip/面板隐藏（含「🗒 纸条 N」与「无在线接收方」提示）；两个消费工具对该会话不可见；纸条轮询/投递/唤醒/注入停止；纸条 HTTP 写/诊断/归档/作废路由与独立服务待办端点、MCP 纸条工具一并停下 | `graph_claim_request` / `graph_ack_request` |

共同语义：关闭 = 隐藏/停用能力与入口，**从不删除任何数据**（记忆、卡片、附件、`requests/` 纸条等原样保留），
重新开启即恢复可见与功能。`graph_get_settings` / `graph_help` 的模块元信息与帮助表都列出当前六个模块。
apply 期一次性注册的静态文档（skill 正文、help 资产）按既有边界保留文字说明（无法按 workspace 裁剪），
但受管工具面、运行时轮询/投递/注入与看板入口都按本开关停下。

---

### Agent 工具速查表

dsh-graph 为 Agent 提供了完善的工具链（共 64 个 `graph_*` 工具），按功能划分为以下分类：

| 分类 | 工具名称 | 核心说明 |
|------|----------|----------|
| **目标生命周期** | `graph_create_goal` | 创建目标（默认放入 Backlog，可指定版本；version 只是分组标签，不是产品版本号语义：指定则归入对应版本分组 `versions/<标签>/`，未指定默认归属 Backlog） |
| | `graph_rename_goal` | 重命名目标标题 |
| | `graph_set_description` | 设置/更新目标描述正文（Markdown） |
| | `graph_set_directive` | 为下一次 Attempt 注入补充指令与边界要求 |
| | `graph_set_goal_type` | 设置目标类型（feature / bug / task / improvement / patch / chore） |
| | `graph_set_goal_tags` | 设置目标标签列表（最多 20 个，乐观并发） |
| | `graph_set_goal_budget` | 设置/清空目标预计任务预算（整数秒 30–86400；空=继承项目/全局关照阈值） |
| | `graph_amend_goal` | 记录对目标的修订补充，可自动同步至描述 |
| | `graph_transition` | 推进目标状态机迁移（进入 blocked 需附原因） |
| | `graph_postpone_goal` | 暂缓目标，移回 Backlog 并置为 draft |
| | `graph_archive_goal` | 归档已完成或已废弃的目标 |
| | `graph_unarchive_goal` | 从归档中恢复目标 |
| | `graph_delete_goal` | 安全删除已归档的目标 |
| | `graph_clean_worktree` | 清理已验证的 worktree（用户确认后执行） |
| | `graph_list_worktrees` | 查询 Git worktree 清理候选（只读，不自动删除） |
| **目标关系** | `graph_set_relation` | 标记/解除目标间关系（取代/调整/补充/相关，可增可删；幂等，拒绝替代环） |
| **质量判据** | `graph_set_criteria` | 登记目标验收判据（严格在执行前设定；只收产品行为断言；成功即已保存，warnings 为软建议、无需重试去清空） |
| | `graph_set_goal_scope` | 设置目标执行边界（不许动的文件/分支/操作/范围；派发时与判据并列内联） |
| **上下文卡片** | `graph_add_card` | 创建上下文卡片占位（text / file / image / data） |
| | `graph_bind_collect_card` | 绑定收集子代理，卡片状态转为 collecting |
| | `graph_fill_card` | 填充卡片内容并生成看板简要摘要 |
| | `graph_review_card` | 复核卡片内容（filled → reviewed） |
| | `graph_delete_card` | 删除未在收集中的卡片 |
| | `graph_convert_card_to_shared` | 将自有卡转换为共享卡（放入共享池） |
| | `graph_convert_card_to_owned` | 将共享卡收回为自有卡（独占） |
| | `graph_attach_shared_card` | 把共享池既有共享卡挂载到目标（复用已收集上下文，仅 owner/主管） |
| | `graph_detach_shared_card` | 解除目标对共享卡的引用（卡仍留池；collecting 拒绝） |
| | `graph_list_shared_cards` | 只读列出共享池共享卡（id/title/status/refs） |
| **附件管理** | `graph_store_attachment` | 存储文件附件到目标 |
| | `graph_delete_attachment` | 删除目标附件 |
| **排期管理** | `graph_move_goal` | 在 Backlog、独立目标与版本之间移动排期 |
| **执行与返工** | `graph_start_attempt` | 派发执行 Attempt，启动并绑定可续轮子代理 |
| | `graph_record_attempt_handoff`| 记录前序 Attempt 的返工约束与排查基线 |
| | `graph_unbind_goal_child` | 安全解绑目标执行子代理 |
| | `graph_abandon_attempt` | 放弃陈旧或失联的 Attempt |
| | `graph_start_review` | 为既有执行 Attempt 派发独立评审子代理（只读；不新建 attempt、不覆盖作者结果；结论独立落盘） |
| | `graph_list_subagents` | 列出直接子代理的完整 ID、短名、运行态与看板归属 |
| | `graph_message_subagent` | 向可继续的直接子代理发消息（可唤醒空闲子代理） |
| **配置管理** | `graph_get_settings` | 查询当前 workspace 项目配置及合法枚举元信息 |
| | `graph_update_settings` | 结构化更新当前 workspace 项目配置（支持 patch） |
| | `graph_maintenance_mode` | 维护通道开关（仅当前主管会话；默认关闭；enable 临时暴露 7 个维护工具，disable 恢复隐藏；纯内存态） |
| **记忆管理** | `graph_memory_add` | 写入按需/常驻记忆条目 |
| | `graph_memory_recall` | 按关键词检索记忆 |
| | `graph_memory_remove` | 删除指定记忆条目 |
| | `graph_memory_replace` | 替换已有记忆条目内容 |
| **状态汇报** | `graph_report_status` | 汇报当前 Attempt 进度（看板卡片实时显示；仅更新看板，不投递、不唤醒） |
| | `graph_report_supervisor_status` | Supervisor 汇报全局工作状态（顶部状态栏动画；仅更新看板，不投递、不唤醒） |
| | `graph_care_outcome` | 子代理关照巡检回传（仅绑定主管；一次性、事件先行、有证据才计数） |
| **评审裁决** | `graph_resolve_accept` | 裁决交付验收（verdict: accept / object） |
| | `graph_batch_manage` | 批量管理操作（candidates 只读汇总同版本可批量集合 / accept 批量验收且逐目标经同一单目标门禁、逐目标独立授权记录 / record 按批次回看；失败不影响合格目标） |
| **协作与交接** | `graph_add_comment` | 向目标追加可追溯的讨论与反馈历史 |
| | `graph_write_results` | 人工写入 attempt 完成摘要（source=manual + 写入者标注；无子代理的轻量改动兜底） |
| | `graph_refresh_results` | 重写 `results.md`：零 LLM 兜底拼装，或采用专用摘要子代理/人工产出的 `content`（旧版自动归档；支持批量 goals[]） |
| | `graph_board` | 只读读取当前 workspace 的看板投影（版本/独立/backlog 目标状态、主管状态、共享卡摘要等；不写盘、不跨 workspace） |
| | `graph_query_goal` | 只读读取单个目标的详情投影（描述/判据/状态/裁决与执行摘要/卡片/attempt 摘要/结果摘要等；脱敏内部字段与绝对路径） |
| | `graph_delta` | 按游标只读读取自上次处理以来的增量变化（新完成/新阻塞/需要决策/可派发/正常执行计数；未变化目标不逐条出现；游标失效给恢复路径，不写盘） |
| | `graph_decision_center` | 只读读取统一用户决策队列（目标验收/评审异议/执行阻塞/关照升级；每项带类型/依据/事件证据/排序编号与指向既有正式工具的可选项；普通活动不进入；不自动裁决、不写盘） |
| | `graph_handoff` | 生成跨会话交接文档 `HANDOFF.md` |
| | `graph_claim_supervisor` | 新会话接管 Supervisor 并更新会话元数据（同 session 重复 claim 只返回简短幂等状态；真正换主管才完整交接） |
| | `graph_claim_request` | 领用看板纸条（todo → doing）。身份取宿主注入的当前会话，核心强制等于本工作区已登记主管；子代理不可用。纸条**永不自动执行**，是否处理由主管自主决定 |
| | `graph_ack_request` | 纸条结单（doing → done）。身份口径同上；`verdict`=accepted/deferred/rejected + `note`，`done/` 留人读回执 |
| | `graph_help` | 输出插件功能说明与 64 个工具速查清单 |
| **数据与校验** | `graph_validate` | 执行全量不变式检查（状态、依赖环、卡片引用） |
| | `graph_rebuild` | 从事件流完全重建目标状态并与元数据对账 |

---

### 浏览器看板说明

内嵌于 DSH Web 界面：

- **二维泳道布局**：清晰展现多个版本的推进节奏，支持灵活查看不同泳道和阶段；
- **分级评审策略支持**：通过 `graph_get_settings` / `graph_update_settings` 配置项目实际的 `review.regions` / `review.contract_paths` / `review.non_product_prefixes`，未登记区域安全升级 strict，空契约默认 M1 不触发；
- **实时流式更新**：卡片与顶部状态栏直观反映 Agent 汇报的最新执行状态；外部文件变更触发动画闪烁；
- **丰富弹窗与抽屉交互**：点击卡片可展开目标详情弹窗，查看质量判据、上下文卡片与 Attempt 历史。

---

### 侧边栏用法

右侧栏的「**看板**」与会话页的「**看板**」页签是**同一份实现**——同一个看板组件、同一套头部与窄档逻辑，**两侧完全一致**（零 host 门控），任选其一即可。

- **入口**：在会话里打开右侧栏 → 点「看板」磁贴；打开的看板面板会成为右侧栏顶部的一个页签常驻，随时切回。
- **`⋯ 工具`**：刷新 / 标签筛选 / 记忆 / 项目知识库（共享条目）/ 看板设置 / 已归档。工具条按**头部实测宽度装不下**自动折叠为这一项（不是写死的窗口断点）。
- **`[🏷️]` 版本管理**：角落的方形图标按钮（可访问名称为「🏷️ 版本管理」），点开版本管理抽屉；紧邻其右是**同一行等高**的 `创建版本`。
- **版本选择器**：位于泳道行 `[+]`（新建目标）**左侧**，切换当前显示的泳道（具体版本 / Backlog / 独立目标）。
- **窄档行为**（分档依据是**看板根容器实测宽度**——即看板组件自身元素的 `clientWidth`，**不是窗口宽度、也不是浏览器视口宽度**）：
  - **`≥ 480px`（宽档）**：多泳道横向并排，各版本 / Backlog / 独立目标可同时查看；
  - **`< 480px`（单泳道档）**：阶段列由横向并排改为**纵向堆叠**，泳道内容由版本选择器决定（**具体版本 / Backlog / 独立目标三选一**；**工作区一个版本都没有时，默认落点就是「独立目标」**，选择器当前项显示「独立目标」）；该档**没有版本折叠开关**（收起来等于空板），并同时**把工具条强制折叠为「⋯ 工具」**、**隐藏 DEBUG 行**。
  - **怎么把看板放进 `< 480px`**：宿主页签的宽度由**页签布局模式**决定，不是拖出来的——实测（1600px 视口）单页签 **719px**、页签上的 `分栏` 之后每页签 **359px**（该档随窗口宽度变化）、`全屏` **799px**。所以**默认单页签宽度（719px）落在宽档**，此时不会出现单泳道；需要单泳道档时用页签上的 **`分栏`**，或把窗口收窄到看板面板实测宽度 <480px。进入后一眼可验：六个阶段块**纵向堆叠**，且泳道标题右侧出现版本选择器（当前项为具体版本 / Backlog / 独立目标）。
  - **宽档残留（实测）**：宽档网格的最小宽度实测约 **956px**，所以看板面板实测宽度在这之下时（例如默认单页签 **719px**），宽档网格**仍会横向滚动**、把「确认 / 批量接受」列推到可视区外；真正消除横向滚动的是单泳道档（<480px）。
  - **版本选择器只在单泳道档渲染**：宽档下整个看板**没有**版本选择器（该元素不渲染）。因此宽档里能看到的「全部版本」只可能来自**打开的下拉选项列表**，而不是当前选中项；单泳道档未显式选择任何视图时，当前项是「独立目标」而**不是**「全部版本」。

效果截图见仓库 [screenshot/sidebar-kanban.png](https://github.com/miuzel/dsh-graph/blob/main/screenshot/sidebar-kanban.png)（虚构演示数据 nebula-notes，右侧栏宽度落在 `< 480px` 单泳道档）；本 npm 包不包含仓库的 `screenshot/` 目录，故此处只给出仓库路径。

---

### HTTP 鉴权（Web 看板的 REST 入口）

本插件在 Web 宿主里提供一组 `/api/dsh-graph/**` REST 入口（浏览器看板与脚本都用它）。从 g-507 起，这些入口的安全模型是**单一受保护入口**：

- **一个入口，不是 63 个**：插件只向宿主 `webServer` 注册**一条** `kind:"prefix"`、`path:"/api/dsh-graph"` 的路由；原有的 63 条业务路由不再是宿主的独立路由，只在插件内部按 `exact` / 两条资产 `prefix`（`/diagram`、`/help/asset`）分发。
- **先鉴权，后业务**：入口每请求先调用宿主的**公开** `connection.admit(req)`（保留 `this` 绑定），再判定调用方是否为 owner。认证之前**不读请求体、不解析目标路径、不初始化工作区、不触碰任何文件与派发**。
- **拒绝面（固定口径）**：
  | 情形 | 状态码 |
  |---|---|
  | 匿名 / 凭证无效（宿主 401） | `401` |
  | 信任边界拒绝（宿主 403：Host / Origin / cross-site） | `403` |
  | 凭证有效但**不是 owner** | `403`（`not-owner`） |
  | 宿主未提供 `connection` 服务、未提供 `admit`、`admit` 抛错、或返回不可判定的结构 | `503`（**fail-closed**，不带任何内部细节） |
  | 认证通过但路径不存在 / 方法不符 | `404` / `405`（认证之后才返回） |
- **能力依赖**：判定完全依赖宿主公开能力 `connection.admit`。宿主没提供它时，HTTP 入口**一律 503 fail-closed**（不会退化成匿名放行）；该情形**不影响** Agent 工具面（`graph_*` 工具不经过 HTTP 入口）。
- **尾斜杠与 query**：`/api/dsh-graph` 与 `/api/dsh-graph/` 不是同一路径（后者认证后 404）；两条资产 `prefix` 的 `prefix/` 会进入业务并由业务给 400（非法文件名）；query 不参与匹配。
- **实测范围（如实）**：本节的鉴权行为已在声明范围内的 **DSH `0.3.0-rc.4`、`0.4.0-alpha.1` 与 `0.4.0-rc.1`** 上实测（真实宿主鉴权 + 真实 Token 交换 + 真实 HTTP：匿名 `401`、owner 经一次性令牌换取会话后 `200`、宿主缺少公开 `admit` 时按上表 HTTP 入口 `503` fail-closed）；更早的 `0.2.x` 线（`0.2.2-rc.5` / `0.2.3-alpha.2` / `0.2.3-alpha.3`）与 `0.2.1-rc.2` 实测轮次属历史记录，已随声明收口放弃、不再声明支持（见上「宿主兼容范围」一节）；未实测的其他版本的鉴权行为 **UNVERIFIED**。


### Profile 全局设置（子代理默认值）

子代理默认 provider / model、推理档位、执行模式、提示词语言与补充提示词是 **profile 级全局默认** —— 写入当前 DSH profile、**跨 workspace 生效**，且 workspace 的 `project.yaml` 明确配置与单次派发参数都更优先。

同一个设置页在**两个入口**都能打开，两处是**同一份实现**、读写同一份 profile 配置：

- **设置 → 看板设置**：左侧设置导航里的独立设置页；
- **右侧栏 → 插件 → dsh-graph**：组合包详情页里的配置区（按包名 `dsh-graph` 绑定）。

宿主未提供某个位面时（精简 profile / 旧宿主），对应席位自动不出现，看板与工具不受影响；两处都取不到设置服务时，页面**如实提示**当前 profile 未暴露设置服务，而不是假装已启用。配置文件落在 profile 的设置文档里（0.2.0 系宿主为 profile 的 `cordis.patch.yml` 中 `dsh-graph-host` 条目，0.1.6 系宿主为 `$DSH_HOME/settings.yaml` 的 `dsh-graph` 命名空间）。

---

### 关照唤醒正文：首次全量、后续精简（`supervisor.care_wake_compact`）

长任务关照的每次唤醒都会带上「检查清单 + 纪律 + 三值结论定义 + 回传要求」。项目级开关
`supervisor.care_wake_compact` 控制**纪律与检查清单的投递方式**（默认 `null` = **开启**）：

- **开启（默认）**：同一主管会话的**第一份**唤醒内联完整检查清单与纪律（正文与旧行为逐字一致）；
  **第二份及以后**只保留兜底纪律（「计时到期不是卡死证据」「证据不足 ⇒ unknown」）+ 指向
  `prompts/care-discipline.{zh,en}.md` 的资产路径，用来节省多目标巡检时的重复注入。
- **关闭（`false`）**：每份唤醒都内联完整纪律 —— 逐字回退到旧行为，可一键退回。

不变的部分（两态都一样）：`inspection=<id>`、每个目标的 goal/attempt/child、
`outcome=progress|no-progress|unknown`、三值定义、evidence 与「必须用 `graph_care_outcome` 回传」的
要求**永远内联**（回传校验是 fail-closed 的）；计数/锁/升级规则一律不变。纪律资产缺失或不可读时
**fail-open 回退内联全文**（`care.inspection` 事件里以 `wake_discipline_degraded=true` 如实标注），
绝不因少一个 `.md` 中断巡检。「已发过全量纪律」按**主管会话**判定并持久化到关照状态快照——
换主管会话或宿主重启后的新会话都重新按首次处理。界面入口：设置 → **高级** → 子代理长任务关照。

---

### 数据存储说明

插件数据保存在当前工作区下的 `.dsh-graph/` 目录：

- **自动初始化**：首次在工作区运行工具时自动生成数据骨架，不包含多余 Demo 数据；
- **Git 友好**：所有数据由纯文本 YAML/Markdown 与只追加（append-only）的 `events.jsonl` 组成；
- **事件流对账**：`events.jsonl` 记录每一次状态流转与操作，是唯一事实来源，可通过 `graph_rebuild` 随时对账；
- **多 Worktree 适配**：Git Linked Worktrees 自动解析归一到主工作树的同一 `.dsh-graph/` 根目录。

### 许可

本项目以 [MIT 许可](LICENSE)（MIT License，Copyright © 2026 miuzel）开源：见本包 [LICENSE](LICENSE)（与仓库根 [LICENSE](../LICENSE) 内容一致）。

---

## English

### Overview

**dsh-graph** is a goal-oriented kanban plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness), bringing Graph-based Goal Management into Agent workflows.

This package is the standalone DSH plugin (`dsh-graph`) providing complete kanban capabilities out-of-the-box; since v1.0.0, companion packages for CLI / local service / skills / MCP are also available separately (see [multi-package design](https://github.com/miuzel/dsh-graph/blob/main/docs/multi-package-design.md)). It provides both halves:

- **Host Side**: Exposes 64 `graph_*` tools to DSH Agents covering the entire goal lifecycle, along with `/api/dsh-graph*` REST endpoints for board projections, goal details, and mutations;
- **Client Side**: A browser 2D swimlane kanban board integrated into DSH Web (the `conversation.view` slot) for intuitive visualization and real-time tracking.

All data is stored locally as human-readable files and an append-only event log under `.dsh-graph/`, making it Git-friendly, easily auditable, and collaborative.

---

### Installation

Install the plugin using the DSH CLI:

```sh
dsh plugin --profile <profile-name> add dsh-graph
```

**Current version**: v1.8.3. **Requirements**: Node.js ≥ 22 (includes the precompiled core runtime). Core packages provided by the DSH host (`@deepseek-ai/cordis`, `@deepseek-ai/schemastery`, `@deepseek-ai/dsh-settings`) are declared under `peerDependencies` with `peerDependenciesMeta.optional` (standard DSH ecosystem convention) and provided by the host runtime without peer warnings; `yaml` is retained in `dependencies` as a plugin-specific runtime dependency, preventing duplicate core package instances.

**Host compatibility range**: `engines.dsh` is the source of truth; the settings peer declares the same range (see `package.json`; the exact range is maintained only there), covering the 0.3.x and 0.4.x lines including prereleases. Declaration is not verification. `0.4.0-alpha.1`, `0.4.0-rc.1` and the reference stack `0.3.0-rc.4` are verified on-device; current DSH `0.3.0-rc.4` / `0.3.0-rc.5` and `0.4.0-alpha.*` / `0.4.0-rc.*` satisfy the declaration directly without `allow-version`; the whole `0.2.x` line (including `0.2.2-rc.5`, `0.2.3-alpha.2`, `0.2.3-alpha.3`) was dropped with the range narrowing and is no longer supported; the whole `0.5.0` line (including prereleases such as `0.5.0-alpha.1`) is excluded by the `engines.dsh` upper bound. `0.1.x`, `0.2.0`, `0.2.1`, `0.2.2-rc.3` / `rc.4` and the `0.2.3` builds are no longer supported. Versions not verified version by version remain **UNVERIFIED**. Node floor unchanged (alpha.2 / alpha.3 previously required Node `^24.22.3 || >=26.13.1`). See the [compatibility investigation](../docs/g642-compatibility-investigation.md) and the [0.3.0-rc.2 report](../docs/host-compat-0.3.0-rc.2.md), plus the historical [removal list](../docs/host-compat-v0.25.0.md). **Gate evidence scope**: the inspected implementations use engines alone when present, with prerelease-aware parsing; `0.3.0-rc.4` satisfies the declaration directly (no exemption). **Install note**: install via the official DSH plugin manager (`dsh plugin add`) — that path is verified. On hosts carrying a **prerelease** cordis (e.g. `4.2.0-alpha.2`), a direct `npm install` may fail with `ERESOLVE` because npm's strict peer resolution does not match prereleases into caret ranges; use the official installer instead (do not treat `--legacy-peer-deps` as the recommended path). Historical evidence is retained: verified `0.2.1-rc.5`, `0.2.2-alpha.3` and `0.2.2-rc.1` implementations prefer engines; in those verified newer implementations the peer branch is never reached; `0.2.0-rc.2` and earlier read only peers. These older builds are historical and no longer supported; this does not guess the first version introducing that gate behavior.

**Platform status**: per-run evidence and detail live in [docs/platform-gate.md](../docs/platform-gate.md) (each release's raw on-device report is `docs/windows-gate-v<ver>.md`). This document no longer keeps a copy of the platform table, so a previous release's run cannot drift onto the current release's name.

All three platforms share the same package. **Known limitations**: (1) APFS, the macOS default, is case-insensitive — entries that differ only by case resolve to the **same entity**, so do not rely on case alone to distinguish goal ids or version lanes; (2) on macOS a workspace path that is **explicitly supplied and contains a symlink** (e.g. under `/tmp` or `/var`) is rejected with `graph root symlink is not allowed`; paths derived from `process.cwd()` are unaffected.

What changed in each release is recorded in the [CHANGELOG](https://github.com/miuzel/dsh-graph/blob/main/CHANGELOG.md) (single source of truth). Official releases are distributed via npm and the dsh-market ecosystem.

---

### Upgrade-residue self-check and cleanup

**Symptom** (externally reported):
after upgrading the host, a Web GUI cold start reports `web boot: N entry did not activate` / `<plugin>: failed` — the plugin's
host half (`graph_*` tools) works and hot reload works, but its browser half never activates.

**Cause**: `dsh.client.inject` is **not a directory listing, it is a load-order edge**. The browser-side loader
(`@deepseek-ai/dsh-client-modules/lib/client.js`) preloads only those inject names that **already exist in the client
manifest**, and silently skips the rest. `@deepseek-ai/dsh-client-runtime` is **no longer shipped with the host** since dsh 0.2.x
(absent from the install trees of dsh 0.1.5-rc.2 / 0.1.7-rc.2 / 0.2.0-rc.2 / 0.2.1-alpha.2), yet its package manifest **still declares `dsh.client`**.
If an old entry/copy of it survives an upgrade in your profile, it **becomes a client manifest row again**; that row's load failure
cascades into `client-modules: "<plugin>" not loaded because dependency "…" failed`, dragging down **every plugin that still declares it**.
A clean install has no such row, which is why it does not reproduce. **dsh-graph has dropped that declaration** — even if the
residue is still present, this plugin is no longer one of its consumers.

**Preferred action: just upgrade dsh-graph to a build that contains this fix — the residue needs no handling.** A fixed build no longer
declares the dead name, so whether or not an old copy survives in your profile, this plugin is no longer one of its consumers and can no
longer be dragged down by it. The self-check below is only a read-only way to inspect the current state; cleaning up the residue is an
**optional** advanced step.

**Self-check (read-only; every command below was measured on isolated instances of dsh 0.2.0-rc.2 / 0.1.7-rc.2)**:

Replace `<DSH_HOME>` with your DSH home: for the Web build it defaults to `~/.dsh` (or wherever `DSH_HOME` points); the **desktop build
uses a different path** — take the profile directory shown in that shell's configuration or logs.

```sh
# (1) This plugin's declaration — expect three names, without dsh-client-runtime
node -e 'console.log(JSON.stringify(require(process.argv[1]).dsh.client.inject))' \
  "<DSH_HOME>/profiles/web/node_modules/dsh-graph/package.json"

# (2) Does the profile manifest still list it? — expect the number 0
#     (note: `grep -c` exits 1 when the count is 0 — read the printed number, not the exit code)
grep -c dsh-client-runtime "<DSH_HOME>/profiles/web/package.json"

# (3) Is there still a directory named dsh-client-runtime anywhere under the DSH home? — expect no output
find "<DSH_HOME>" -type d -name dsh-client-runtime 2>/dev/null

# (4) Optional, Web build with a running instance only: is it still a row in the client manifest? — expect no output
#     `dsh web` prints a tokenized URL on startup; paste it verbatim as <URL>
curl -sL -b "" "<URL>" | grep -o '"@deepseek-ai/dsh-client-runtime"' | head -1
```

Measured on an isolated instance (dsh 0.2.0-rc.2):

- (1) → `["@deepseek-ai/dsh-client-ui-settings","@deepseek-ai/dsh-client-ui-primitives","@deepseek-ai/dsh-client-ui-sidebar-right"]`
- (2) → `0`
- (3) → no output
- (4) → no output, while `curl` returned 200 with 35125 bytes (the same command does print a row name that **is** present in the manifest,
  e.g. `@deepseek-ai/dsh-client-ui-settings`)
- Command-sanity counter-checks (neither command is vacuously silent): (2) prints `1` on a manifest file that really contains the name, and
  (3) **did print the path** after a directory named `dsh-client-runtime` was deliberately placed into the profile (removed again immediately).

**Cleanup (optional, back up first)**: only if you really want a clean slate and (2) is non-zero or (3) has output: **back up** the profile first,
then remove the residue directory printed by (3) (and drop the matching entry from the manifest that (2) flagged), then **restart the host** —
client package metadata is cached at activation time, so adding/removing client plugins only takes effect after a restart. **Risk note**: deleting
directories or editing the manifest of a live profile can break your environment; the **safer alternatives** are reinstalling the same dsh-graph
version or creating a fresh, clean profile. Always keep a backup before doing this yourself, and restore from it if anything misbehaves.

**Not verified**: no desktop-shell environment is available (`@deepseek-ai/dsh-desktop` is E404 on npm). The symptom and cause chain above cite the
external report and host source code; this README does **not** claim the desktop-shell symptom was reproduced.

---

### Key Features

- **Four-Phase Lifecycle State Machine**:
  Enforced by the core engine: `draft → planning → collecting → ready → in_progress → review → delivered` (with a `blocked` escape hatch available at any stage).
- **Criteria Before Execution**:
  Acceptance criteria must be explicitly defined prior to execution. Deliverables in the review phase are verified strictly against individual criteria, preventing ambiguous delivery.
- **Context Cards**:
  Supports Text, File, Image, and Data cards. Follows a structured lifecycle (`empty → collecting → filled → reviewed`) to seed precise task context for execution subagents.
- **2D Swimlane Board**:
  Columns represent lifecycle stages, while horizontal swimlanes organize goals by Version, Backlog, and Standalone categories, complete with drag-and-drop scheduling.
- **Graded Review & Policy Calibration**:
  Configure project review parameters (`review.regions`, `review.contract_paths`, `review.non_product_prefixes`) via `graph_get_settings` and `graph_update_settings`. Product changes in unregistered regions safely escalate to strict; empty contract paths default to not triggering M1.
- **Relations Between Goals**:
  Goals can be linked with four relation kinds — supersedes / amends / extends / related — and unlinked again; relations live in exactly one source of truth (the goal's frontmatter). Cards show relation badges, and the goal dialog lists the full inventory under "Goal description" (cross-version and archived peers flagged).
- **Seamless Session Handoff**:
  Generate `HANDOFF.md` summarizing board projections, long-term memory, and environment facts. A new session can claim the Supervisor role idempotently via `graph_claim_supervisor`.
- **Modern UI & Dual-Theme Support**:
  Full Dark and Light theme adaptation following DSH variables. Subtle pulse animations highlight external updates (with `prefers-reduced-motion` accessibility support); drag-safe modal text selection.

### External MCP and standalone board tool surface

`goal-graph mcp` runs zero-config over stdio: when it starts an in-process embedded Web board with shared authority, write mode exposes 45 MCP tools (12 read-only); reusing another process's Web board or `--no-web` gives 43 / 11; explicit `goal-graph serve` exposes 12 read-only by default and 45 with `--allow-write` (11 read-only + 32 write + 2 request-note tools). The DSH plugin host surface has 64 `graph_*` tools.

---

### Design Philosophy (for readers new to this plugin)

To understand *why* dsh-graph organises development the way it does — goal lifecycle and state machine, criteria
gate and human gate, dispatch and the isolation triad, attempts and the results surface, independent review and
its source of truth, version lanes and release red lines, memory grading, event-first writes — read
[Design Philosophy (English)](https://github.com/miuzel/dsh-graph/blob/main/docs/design-philosophy.en.md):
every behavioural claim carries a code citation, and the document ships archify interactive diagrams — an inline
static preview plus an explorable HTML page — that draw only what is implemented today (state flow and role
split, with no file, function or internal artifact names inside the figures; the 1.0 roadmap lives in §13).

---

### Agent Tools Reference

dsh-graph equips Agents with a comprehensive set of `graph_*` tools (64 in total):

| Category | Tool | Description |
|----------|------|-------------|
| **Goal Lifecycle** | `graph_create_goal` | Create a goal (defaults to Backlog, optional Version; version is only a grouping label, not a product-version semantic: when given, the goal is grouped under `versions/<label>/`; omitted, it defaults to Backlog) |
| | `graph_rename_goal` | Rename goal title |
| | `graph_set_description` | Set/update goal description body (Markdown) |
| | `graph_set_directive` | Inject instructions and boundaries for the upcoming attempt |
| | `graph_set_goal_type` | Set goal type (feature / bug / task / improvement / patch / chore) |
| | `graph_set_goal_tags` | Set goal tags (max 20, optimistic concurrency) |
| | `graph_set_goal_budget` | Set/clear the goal budget (integer seconds 30–86400; empty inherits the project/global care threshold) |
| | `graph_amend_goal` | Record amendments, optionally appending to description |
| | `graph_transition` | Advance goal through lifecycle states (reason required for blocked) |
| | `graph_postpone_goal` | Postpone goal back to Backlog as draft |
| | `graph_archive_goal` | Archive completed or obsolete goals |
| | `graph_unarchive_goal` | Restore goals from archive |
| | `graph_delete_goal` | Safely delete an archived goal |
| | `graph_clean_worktree` | Clean up a verified worktree (requires user confirmation) |
| | `graph_list_worktrees` | Query Git worktree cleanup candidates (read-only, no auto-delete) |
| **Goal Relations** | `graph_set_relation` | Mark or unmark a relation between goals (supersedes / amends / extends / related; idempotent, rejects supersede cycles) |
| **Quality Criteria** | `graph_set_criteria` | Define quality criteria (required prior to execution; product behavior only; on success the criteria are saved, warnings are soft suggestions and need no retry to clear) |
| | `graph_set_goal_scope` | Set execution boundaries (files/branches/operations that must not be touched; inlined next to criteria at dispatch) |
| **Context Cards** | `graph_add_card` | Create a context card placeholder (text / file / image / data) |
| | `graph_bind_collect_card` | Bind collection subagent; marks card status as collecting |
| | `graph_fill_card` | Populate card content with a concise board summary |
| | `graph_review_card` | Review card content (filled → reviewed) |
| | `graph_delete_card` | Delete cards not currently collecting |
| | `graph_convert_card_to_shared` | Convert owned card to shared card |
| | `graph_convert_card_to_owned` | Convert shared card back to owned card |
| | `graph_attach_shared_card` | Attach an existing shared card to a goal (reuse collected context; owner/supervisor only) |
| | `graph_detach_shared_card` | Remove a goal's reference to a shared card (card stays in the pool; rejected while collecting) |
| | `graph_list_shared_cards` | List shared pool cards read-only (id/title/status/refs) |
| **Attachments** | `graph_store_attachment` | Store file attachments to a goal |
| | `graph_delete_attachment` | Delete a goal attachment |
| **Scheduling** | `graph_move_goal` | Move goals between Backlog, Standalone, and Versions |
| **Execution & Rework** | `graph_start_attempt` | Dispatch an execution attempt and spawn a continuable subagent |
| | `graph_record_attempt_handoff`| Record rework constraints, failure notes, and baseline |
| | `graph_unbind_goal_child` | Safely detach an execution subagent from a goal |
| | `graph_abandon_attempt` | Abandon a stale or lost attempt |
| | `graph_start_review` | Dispatch an independent read-only review subagent for an existing attempt (no new attempt, never overwrites author results; conclusion stored separately) |
| | `graph_list_subagents` | List direct children with full IDs, names, state and board assignment |
| | `graph_message_subagent` | Message a continuable direct child; wakes an idle child |
| **Configuration** | `graph_get_settings` | Query workspace project configuration and enum metadata |
| | `graph_update_settings` | Update workspace project configuration (supports partial patch) |
| | `graph_maintenance_mode` | Maintenance channel switch (current supervisor session only; off by default; enable temporarily exposes the 7 maintenance tools, disable restores hiding; in-memory only) |
| **Memory** | `graph_memory_add` | Write on-demand / standing memory entries |
| | `graph_memory_recall` | Recall memory entries by keyword search |
| | `graph_memory_remove` | Remove a specific memory entry |
| | `graph_memory_replace` | Replace an existing memory entry's content |
| **Status Reporting** | `graph_report_status` | Report progress of current attempt (live card display; board only, delivers no messages and wakes no session) |
| | `graph_report_supervisor_status` | Report supervisor status (top status bar animation; board only, delivers no messages and wakes no session) |
| | `graph_care_outcome` | Report a subagent-care inspection outcome (bound supervisor only; one-shot, event-first, evidence required for counting) |
| **Review & Verdict** | `graph_resolve_accept` | Accept or object to delivered attempts |
| | `graph_batch_manage` | Batch management (candidates: read-only summary of batch-suitable sets in a version / accept: batch acceptance through the same per-goal gate with independent per-goal authorization records / record: look up a batch; failures never affect eligible goals) |
| **Collaboration** | `graph_add_comment` | Append historical discussion or human feedback |
| | `graph_write_results` | Manually write an attempt completion summary (source=manual + writer annotation; fallback for subagent-less changes) |
| | `graph_refresh_results` | Regenerate `results.md`: zero-LLM fallback assembly, or a caller-supplied `content` body from the dedicated summarizer subagent / a human (previous version archived; supports a goals[] batch) |
| | `graph_board` | Read the current workspace board projection only (version/standalone/backlog goal statuses, supervisor status, shared card summaries; read-only, never writes, never crosses workspaces) |
| | `graph_query_goal` | Read one goal's detail projection (description, criteria, status, verdict/execution summaries, cards, attempts, results; internal fields and absolute paths redacted) |
| | `graph_delta` | Read incremental changes since the last processed position by cursor (newly completed / newly blocked / needs decision / dispatchable / normal count; unchanged goals are not listed individually; invalid cursors get a recovery path; read-only) |
| | `graph_decision_center` | Read the unified user decision queue (goal acceptance / review objection / execution blocked / care escalation; each item carries kind, basis, event evidence, sequence number and options pointing to existing formal tools; normal activity never enters; never decides automatically, read-only) |
| | `graph_handoff` | Export cross-session handover document (`HANDOFF.md`) |
| | `graph_claim_supervisor` | Claim supervisor role in new session & update metadata (a repeated claim from the same session returns only a short idempotent status) |
| | `graph_claim_request` | Claim a board request note (todo → doing). Identity is the host-injected session; the core layer enforces it equals this workspace's registered supervisor. Not available to subagents. Notes **never auto-execute** |
| | `graph_ack_request` | Close out a claimed note (doing → done). Same identity rules; `verdict`=accepted/deferred/rejected + `note`, with a human-readable receipt in `done/` |
| | `graph_help` | Display usage instructions and the 64-tool checklist |
| **Validation** | `graph_validate` | Validate full invariants (states, cycles, card refs) |
| | `graph_rebuild` | Rebuild goal state from `events.jsonl` and reconcile |

---

### Browser Kanban UI

Embedded directly within the DSH Web console:

- **2D Swimlane Layout**: View the progress of multiple versions and categories simultaneously;
- **Live Streaming Updates**: Cards and the top status bar stream real-time execution updates; external file edits trigger visual highlights;
- **Interactive Modals & Drawers**: Click cards to inspect quality criteria, context cards, attempt histories, and detailed instructions.

---

### Sidebar Usage

The sidebar's "**Kanban**" tile and the conversation page's "**Kanban**" tab are **the same implementation** — the same board component and the same header / narrow-width logic, **fully identical on both sides** (zero host gating). Either entry point works.

- **Entry**: open the right sidebar in a session → click the "Kanban" tile; the opened board then stays as a persistent tab at the top of the sidebar, one click away.
- **`⋯ Tools`**: Refresh / Tag filter / Memory / Project Knowledge Base (shared entries) / Board settings / Archived. The toolbar collapses into this single item automatically when it **does not fit the measured header width** (not a hard-coded viewport breakpoint).
- **`[🏷️]` Version Management**: the square icon button in the corner (accessible name "🏷️ Version Management") opens the version-management drawer; immediately to its right sits `Create Version`, **same row and equal height**.
- **Version selector**: sits **to the left of** the lane-row `[+]` (new goal) and switches the lane currently shown (a specific version / Backlog / Standalone).
- **Narrow-width behaviour** (tiered by the **measured width of the board's root container** — the board element's own `clientWidth`, **not the window width and not the browser viewport width**):
  - **`≥ 480px` (wide tier)**: multiple swimlanes side by side, so versions / Backlog / Standalone are all visible at once;
  - **`< 480px` (single-lane tier)**: stage columns switch from side-by-side to **vertically stacked**, and the lane shown is chosen by the version selector (**exactly one of a specific version / Backlog / Standalone**; **when the workspace has no versions at all, the default landing lane is "Standalone"**, and the selector's current item reads "Standalone"); this tier has **no per-lane collapse toggle** (collapsing would leave an empty board), and it also **forces the toolbar into `⋯ Tools`** and **hides the DEBUG line**.
  - **How to get the board into `< 480px`**: the host tab's width comes from the **tab layout mode**, not from dragging — measured at a 1600px viewport: single tab **719px**, **359px** per tab after the tab's `Split` mode (this mode scales with the window width), **799px** in `Fullscreen`. So the **default single-tab width (719px) lands in the wide tier** and no single lane appears; use the tab's **`Split`** mode, or narrow the window until the board panel measures <480px. Once there, it is obvious: the six stage blocks are **stacked vertically** and the version selector appears next to the lane title (current item: a specific version / Backlog / Standalone).
  - **Residual in the wide tier (measured)**: the wide-tier grid's minimum width is about **956px**, so whenever the board panel measures less than that (e.g. the default single tab at **719px**) the wide grid **still scrolls horizontally** and pushes the confirm / bulk-accept column out of view; the tier that actually removes horizontal scrolling is the single-lane one (<480px).
  - **The version selector is rendered only in the single-lane tier**: in the wide tier the board has **no** version selector at all. So an "All versions" string seen in the wide tier can only come from an **opened dropdown option list**, never from the current selection; and in the single-lane tier, before any explicit view choice, the current item is "Standalone" — **not** "All versions".

See [screenshot/sidebar-kanban.png](https://github.com/miuzel/dsh-graph/blob/main/screenshot/sidebar-kanban.png) in the repository for a screenshot (fictional demo data nebula-notes, sidebar width in the `< 480px` single-lane tier); this npm package does not ship the repository's `screenshot/` directory, so only the repository path is given here.

---

---

### HTTP authentication (REST entry points behind the Web kanban)

The plugin serves a set of `/api/dsh-graph/**` REST endpoints in the Web host (used by both the kanban UI and scripts). Since g-507 the security model is a **single protected entry point**:

- **One entry, not 63**: the plugin registers exactly **one** `kind:"prefix"` route with `path:"/api/dsh-graph"`. The 63 business routes are no longer host routes; they are dispatched inside the plugin as `exact` routes plus two asset prefixes (`/diagram`, `/help/asset`).
- **Authenticate first, business second**: every request first calls the host's **public** `connection.admit(req)` (with `this` preserved), then checks whether the caller is the owner. Before admission it never reads the body, resolves the target path, initializes a workspace, touches files, or dispatches anything.
- **Rejection matrix (fixed)**:
  | Situation | Status |
  |---|---|
  | Anonymous / invalid credential (host 401) | `401` |
  | Trust-boundary rejection (host 403: Host / Origin / cross-site) | `403` |
  | Valid credential but **not the owner** | `403` (`not-owner`) |
  | Host has no `connection` service, no `admit`, `admit` throws, or returns an undecidable shape | `503` (**fail-closed**, no internal detail) |
  | Admitted but unknown path / wrong method | `404` / `405` (only after admission) |
- **Capability dependency**: everything hinges on the host's public `connection.admit`. When the host does not provide it, the HTTP entry points answer **503 fail-closed** (never a silent anonymous pass-through); the **tool surface is unaffected** (`graph_*` tools do not go through the HTTP entry).
- **Trailing slash and query**: `/api/dsh-graph` and `/api/dsh-graph/` are different paths (the latter is 404 after admission); `prefix/` on the two asset prefixes enters business handling and yields a 400 (illegal file name); query does not participate in matching.
- **Verified scope, stated plainly**: the behaviour in this section has been measured on the in-range hosts **DSH `0.3.0-rc.4`, `0.4.0-alpha.1` and `0.4.0-rc.1`** (real host authentication, real token exchange, real HTTP: anonymous `401`; owner `200` after exchanging a one-time token for a session; `503` fail-closed when the host lacks the public `admit`); the earlier `0.2.x` line (`0.2.2-rc.5` / `0.2.3-alpha.2` / `0.2.3-alpha.3`) and `0.2.1-rc.2` measurement rounds are historical and no longer supported (see "host compatibility range" above); authentication behaviour on other untested builds is **UNVERIFIED**.


### Profile-wide settings (subagent defaults)

The subagent default provider / model, reasoning effort, execution mode, prompt language and supplementary prompt are **profile-wide defaults**: they are written to the current DSH profile, apply **across workspaces**, and an explicit `project.yaml` value or a per-dispatch argument still takes precedence.

The same settings page opens from **two places**, both backed by one implementation reading and writing the same profile configuration:

- **Settings → Kanban Settings**: the standalone page in the settings navigation;
- **Right sidebar → Plugins → dsh-graph**: the configuration block on the bundle page (bound by the package name `dsh-graph`).

When the host does not expose a given seat (slim profile / older host) that seat simply does not appear and the board and tools are unaffected; when no settings service is reachable from either of them the page **says so** instead of pretending the settings are live. Values live in the profile's settings document (on 0.2.0-line hosts the `dsh-graph-host` entry in the profile's `cordis.patch.yml`; on 0.1.6-line hosts the `dsh-graph` namespace in `$DSH_HOME/settings.yaml`).

---

### Data Storage

All data resides in `.dsh-graph/` within your workspace:

- **Zero-Config Auto-Init**: Generates directory structure automatically upon first tool call without dummy demo data;
- **Git Friendly**: Managed as plain YAML/Markdown files and an append-only `events.jsonl` event log;
- **Auditability**: `events.jsonl` serves as the authoritative single source of truth, reconcilable at any time via `graph_rebuild`;
- **Multi-Worktree Support**: Git Linked Worktrees automatically resolve to the canonical graph root in the primary worktree.

---

## License

MIT —— this project is licensed under the [MIT License](LICENSE) (Copyright © 2026 miuzel); see the package [LICENSE](LICENSE) (identical to the repository-root [LICENSE](../LICENSE)).

本项目以 MIT 许可开源 —— 见 [LICENSE](LICENSE)（MIT License，Copyright © 2026 miuzel）。
