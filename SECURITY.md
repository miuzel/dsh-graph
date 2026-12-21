# Security Policy

dsh-graph 是一个**单机单用户**的目标看板工具：它把工作组织成「目标/判据/卡片/attempt」，并可选地暴露一个只监听回环地址的本地 Web 界面与 MCP 端点。本文件说明受支持的版本、如何报告问题，以及本项目实际执行的安全边界。

## 支持的版本

仅最新 minor 受支持，安全修复只落在最新 minor 上。

| 版本 | 是否受支持 |
| --- | --- |
| 最新稳定 minor | ✅ 受支持 |
| 预发布版（`-alpha` / `-beta` / `-rc` 等，如当前的 `1.4.0-alpha`） | ⚠️ 不在安全支持范围内，仅供试用与早期反馈 |
| 更早的 minor | ❌ 不受支持，请先升级 |

宿主兼容范围与 `engines.dsh` 一致，为 `>=0.2.2-rc.5 <0.3.1-0`（见 `dsh-graph-host/package.json` 的 `engines.dsh`）。落在该区间之外的 DSH 宿主不属于受支持组合；Node 侧要求 `>=22`。

## 报告漏洞

请**优先**使用 GitHub 的私密渠道，不要开公开 issue：

- **Private Vulnerability Reporting**：仓库 **Security** 标签页 → *Report a vulnerability*
- 或 **Security Advisories** 草稿（Security → Advisories → New draft security advisory）

本文件**不提供**邮件地址，请只用上述 GitHub 渠道。报告中请写清：受影响的版本、复现步骤、影响范围，以及你实际观察到的是「拒绝」还是「越权成功」。

## 本项目特有的安全边界

下面每一条都是当前代码实际执行的约束，并标注了对应位置。若你发现某条与实际行为不符，那就是一个值得报告的缺陷。

### 1. `/api/dsh-graph/**` 是单一受保护入口

插件的全部 HTTP 面都挂在一个前缀之下，由一处准入逻辑统一判权，业务 handler 只在鉴权通过后才被触达：

- 命名空间常量与「唯一 prefix 路由」的注册口径：`dsh-graph-host/index.js:380-383`（`API_NAMESPACE = "/api/dsh-graph"`）
- 每请求调用宿主公开 `connection.admit(req)` 并复核 owner：`dsh-graph-host/index.js:11590-11622`；owner 判定见 `dsh-graph-host/index.js:11559-11562`
- 拒绝语义**fail-closed**（`dsh-graph-host/index.js:11592-11621`）：
  - 宿主明确拒绝（`rejection ∈ {401,403}`）⇒ 沿用宿主的 **401 / 403**
  - 无 connection 服务、缺 `admit` 能力、`admit` 抛错、admission 结构不可判定 ⇒ **503**，绝不放行业务
  - `admit` 通过但 Peer 不是 owner ⇒ **403**
- `admit` 必须保留 `this` 绑定（解构后裸调会丢 `this` ⇒ 抛错 ⇒ 503）：`dsh-graph-host/index.js:11600-11601`

独立本地服务（`goal-graph serve`）另有一套同源语义的入口守卫：`/api/dsh-graph` 的非 GET 请求必须来自数值回环地址，且 `Origin` 与 `Host` 完全同源，否则 **403**（`core/service/server.ts:553-560`）。

**MCP token 不能兑换 Web 会话**：Web API 只认 HttpOnly 会话 Cookie，收到 `Authorization: Bearer` 一律 **401**（`core/service/server.ts:543-552`）；URL 里带凭据同样 **401**（`core/service/server.ts:538-542`）。

### 2. 纸条永不自动执行；交付审批不可由纸条意图触达

「纸条」是投递给主管的**持久化意图提示**，不是可执行指令：

- 投递内容本身即声明「仅为待办意图提示，永不自动执行」：`core/request-poller.ts:164`
- 写入门禁明示边界：纸条永不被自动执行，`graph_resolve_accept` / `transition → delivered` 仍由消费侧 Human Gate 拦截（`core/request-poller.ts:239-240`、`core/service/requests.ts:306-307`）
- 工具面只有两个名字（`core/service/request-tools.ts:55`，`REQUEST_ACTIONS = ["claim","ack"]`）——认领与结单，**没有**执行动作
- 领用/结单**不经 HTTP**：HTTP 面一律 403 `tool_only_consumption`（`dsh-graph-host/index.js:14116-14127`，常量声明见 `dsh-graph-host/index.js:388`），身份只能来自宿主注入的真实会话
- 该不变式有测试锁定：`core/tests/g668-no-receiver-write.test.ts:188`（`intent=deliver` 只是数据，目标状态与 Human Gate 均不受影响）

### 3. Web 写入与交付审批走独立本地凭据

- Web 人工凭据是**独立**的凭据库（`stateDir/web-login`），与 MCP token 分离：`core/service/server.ts:271-274`
- 非 GET 的 `/api/dsh-graph*` 必须持有 `humanSessions` 中的 Cookie，否则 **403**：`core/service/server.ts:756-762`
- 因此**外部 MCP 客户端即使开启写模式，也不能审批交付**：它拿不到 Web 人工 Cookie

### 4. `goal-graph serve`：数值回环 + 0600 凭据 + 默认只读

启动序列 fail-closed，任一失败即不监听（`core/service/server.ts:259-267`）：

- **绑定地址只能是 `127.0.0.1`**，拒绝 `0.0.0.0` / `::` / LAN / 主机名：`core/service/server.ts:263`
- **凭据由 OS CSPRNG 生成、≥256 bit**：`core/service/credentials.ts:5`、`core/service/credentials.ts:58-64`（`randomBytes`）
- **目录 0700 / 文件 0600，权限过宽即拒绝启动**（不「先启动再修」）：`core/service/credentials.ts:7-8`（目录 `core/service/credentials.ts:86-107`，文件 `core/service/credentials.ts:183-193`）
- **默认只读**：MCP 只注册只读查询工具，写工具需显式 `serve --allow-write`：`core/service/serve.ts:263`、`core/service/serve.ts:334`
- **写模式开关留审计**：追加 `write-mode-audit.jsonl`，只记开关动作本身，不含请求内容或秘密：`core/service/serve.ts:360-369`

### 5. 作废/归档通道只做「人工作废 + 如实审计」，不放宽机器消费验签

- 无法由当前权威验签的纸条（外部/已停权威、token 或哈希不符）**仍可人工作废**，但事件必须如实记录 `verified: false` / `verify_reason` / 原 `authority_id`，**绝不伪造成已验签**：`core/requests.ts:563-566`
- 文件缺失等真错误路径同样标注 `verified: false`、`verify_reason: "file_missing"`：`core/requests.ts:606-607`
- 作废**绝不自动**：只有显式调用才作废，没有定时器；只作用于 `todo/`、`doing/`，`done/` 审计原件原样保留：`core/requests.ts:556-560`
- **机器消费验签语义不变**：`claimRequest` / `ackRequest` / `listVerifiedRequests` / `inspectVerifiedRequests` 仍 fail-closed：`core/requests.ts:567`、`core/requests.ts:619`

### 6. `.dsh-graph/` 数据纪律：只追加、保留原件、不落盘秘密

- 事件流 `events.jsonl` 由 `appendFileSync`（O_APPEND）**只追加不改写**：`core/events.ts:3`、`core/events.ts:52`；作废路径同一口径见 `core/requests.ts:560-561`
- token **不进入** Git / `.dsh-graph` / 项目配置 / 日志 / URL query / prompt / tool args：`core/service/credentials.ts:9-10`
- Web 会话 bearer 存于内存、不落盘，重启即失效：`core/service/credentials.ts:12-13`

## 部署提示

本项目的安全模型假设**单机单用户**且宿主行为可控。请不要把 `goal-graph serve` 反向代理到公网，也不要把 `.dsh-graph/` 或本地凭据目录发布出去——这些都不在本设计防护的能力范围内。

## 响应期望

这是个人维护的开源项目，没有专职安全响应时间承诺。我们会尽力确认报告并回信说明是否打算修复；修复会落在最新 minor 上，并在 CHANGELOG 注明。请不要在修复发布前公开细节。
