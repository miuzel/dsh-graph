# g-486：直接子代理目录与消息

本候选新增 `graph_list_subagents` 和 `graph_message_subagent`，DSH 插件注册面从 53 增至 55。独立服务、MCP、REST 和宿主全局 `send_message` 不变。

## 设计决策

- **两个工具，不用 `action` 联合工具。** 消息有副作用，独立名称便于发现与工具掩码；`child_id`、`message` 直接在 schema 层列为必填，列表不接受这些字段。以实际 `name/description/parameters` 压缩 JSON 测量：英文双工具 645 字节、单工具扁平方案 421 字节；中文为 661／430 字节。粗估每会话约 160–220 token 对 105–145 token，多约 55–75 token（以 3–4 字节/token 折算，不含宿主封装，非模型 tokenizer 实测）。单工具若用条件 schema 完整表达参数互斥，差距还会缩小。
- **目录与授权分开。** `sessionQuery.observeSession` 的父会话 `subagentCatalog` 作为直系证明；用 UUID 关联看板绑定事件，执行者另核对当前 attempt 元数据。返回目录短名（旧记录可能缺失）、label、父会话、宿主 mode、运行态、创建时间和 goal/attempt/card。没有稳定的最后活动时间接口，不用创建时间冒充。含普通子代理和评审者；按目录逆序读最新创建项，默认 20 条，limit 最大 100，支持 offset；不列后代。`inactive` 指不在 live registry，不承诺可唤醒。
- **消息门禁。** 只接受本会话直接且 continuable 的完整 ID，不用全树按名解析。已交付、执行绑定已解绑／放弃／被替代、插件创建但不能确认绑定时拒绝。不设 reason，审计保留调用者、归属、发送前置记录与宿主回执，不记录正文。回执只表示消息被接受；宿主负责 steer 或发起新一轮。发送失败或回执缺失不宣称成功，已有 `requested` 记录可用于查证，不应盲目重试。沿用既有完成摘要链，无新状态机。
- **可见性。** 两工具均为常驻执行分类，不引入模块开关或主管专属裁剪；普通父会话也需要管理自己的子代理。既有角色工具掩码仍有效。无配置迁移。
- **兼容防火墙。** 声明区间 `>=0.2.2-rc.5 <0.2.4-0`。直接消费公开的会话目录和 `subagents.sendMessage`，不查找或调用名字为 `send_message` 的工具，不依赖 experimental；即使旧宿主 v1 有全局同名遮蔽也不会改写这两个 `graph_*` 注册项。目录/投递能力缺失时按调用 fail-closed，不影响派发。旧宿主（含 `0.2.2-rc.5` 的 v1 Agent Teams）本机未安装，旧版行为 **UNVERIFIED**；原生 Windows **UNVERIFIED**（本机为 WSL）。

## 验证边界

在本机 DSH `0.2.3-alpha.3` 用真实宿主包手工装配 Cordis，配置独立 DSH_HOME 和 workspace，使用确定性进程内模型适配器；未装 experimental，不改主 GUI 或主树构建物。分别验证 Teams OFF/ON：派发真实 attempt → 确认 idle → 按完整 UUID 投递 → 同一 `agent-1`、初轮目标标记及本次消息 marker 三重归因到下一轮；该轮响应被既有机制写入 attempt 摘要并汇入目标摘要。不是远端真实模型或完整 GUI 端到端；远端模型 **UNVERIFIED**（隔离环境无可用凭据，未发远程调用）。

执行树本地证据（`tmp/` 不随提交分发）：`tmp/g486-real/two-modes.log` 第 3 行 OFF、第 6 行 ON，探针 `tmp/g486-real/probe.mjs`；两态的 `run-1796851061699/{OFF,ON}/.dsh-graph/versions/v-test/goals/g-001/` 下，`results-att-001.md:20` 与 `results.md:26` 分别记有第二轮 `WAKE_OFF_RESULT`／`WAKE_ON_RESULT`。探针逐项断言再打印通过回执，任何一步失败都非零退出。
