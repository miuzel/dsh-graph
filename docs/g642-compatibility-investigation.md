# g-642：DSH 0.2.2-rc.5 → 0.2.3-alpha.2

静态比较针对这两个精确 npm 发布物；以下 `dsh-*` 路径相对于对应的 `@deepseek-ai` 包目录。基线 `33fdc6b4928dd9b4275b432c81ffd179f4552f2b`。源码核对不等同于运行验证。

| 宿主变化 | 包内证据 | 插件影响／处置 |
| --- | --- | --- |
| alpha.2 提升 Node 最低要求 | `dsh/package.json` 的 `engines.node`：`^24.22.3 \|\| >=26.13.1` | 安装与启动验证须用隔离 Node 24.22.3；不改变插件自身 Node 声明。 |
| 插件最低/最高版本校验 | 两版 `dsh-app-boot/lib/index.js` 的 `unmetRequirements` 优先读 `engines.dsh`，以 `includePrerelease: true` 解析 | 仅同步声明、peer 与派生面；声明不代表逐版实测。 |
| 子代理并发容量可查询、list_agents 增加容量 | alpha.2 `dsh-subagent/lib/types/index.d.ts` 新增 `maxActiveSubagents`、`capacityOf`；`startActivation`、`getProvider`、`rootOf`、`interrupt` 签名保留 | `dsh-graph-host/index.js` 的派发、归属和中断不读取容量或 list_agents 返回对象；现有探测继续使用原入口，派发结果仍须双版实测。 |
| fork 新增持久化 `parentSource` | alpha.2 `dsh-agent/lib/types/index.d.ts` 的 agent seed options；`create/get/list` 仍存在 | 插件按宿主子代理入口派发，不组装宿主 fork seed；接管依然用真实 Agent 身份，链路须回归。 |
| session-query 删除 `inspectSession`，新增列表元数据 | `dsh-session-query/lib/types/index.d.ts` 删除 `inspectSession`，保留 `observeSession`，新增 `getListMetadata` 与初始化钩子 | 插件只从 `observeSession` 读取 subagentCatalog；未调用删除/新增方法，仍需确认结果捕获。 |
| settings 类型不变、schema 库升级 | 两版 `dsh-settings/lib/types/index.d.ts` 无差异；alpha.2 Schemastery 3.20.0-alpha.1 | 插件已有动态 schema/服务探测；逐字段编辑 UNVERIFIED。 |
| Web 连接鉴权分拆并注入 `connection.authentication` | alpha.2 `dsh-client-connection/lib/index.js:371,415,732`：保存注入服务、`admit` 读取它、服务注册使用 inject；rc.5 无该字段 | 插件 REST 中 `ctx.get("connection")` 取得的追踪代理会按调用方上下文解析字段，缺注入时 admit 无法完成。保留宿主 admit 和 owner 门禁，只允许在能力可用时扩展上下文，并对缺能力拒绝。 |
| 客户端严格上下文读属性 | 插件 `lib/client/plugin.js:isStandalone` 直接读非注入字段；`resolveWorkspaceOfSession` 被多个 slot 共用；历史 alpha.2 观察到拒读 | 只识别自有数据标记，不读取服务属性；本候选真机验证尚未完成。 |
| sandbox 依赖 working-directory、SystemPrompt 初始化投影 | alpha.2 `dsh-sandbox-policy/lib/types/index.d.ts` 和 `dsh-system-prompt/lib/index.js` 中的 `Service.init` | 插件不改变宿主 writable roots；真实 Cordis 管理生命周期，手工夹具须遵守 init。隔离破坏测试 UNVERIFIED。 |

其他 alpha.2 CLI/UI 功能不纳入本次验证；未核实接口不标记无影响。0.2.2-rc.3 / rc.4 与除 alpha.2 外的其他 0.2.3 预发布、正式版本均为 **UNVERIFIED**；rc.3 / rc.4 不在声明范围内。
