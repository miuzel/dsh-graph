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

## 追加：0.2.3-alpha.3 实测（发布前门禁）

发布基线 `5681e26e1a8358183d9e1f12d9dd7c3de8130cbc`，alpha.3 宿主栈安装于隔离目录 `tmp/g642-alpha3/host-stack/`（私有 Node 24.22.3，HOME/DSH_HOME/npm 缓存均在 `tmp/` 内），插件使用 v1.1.0-alpha 试用 tarball。alpha.3 相对 alpha.2 的关键静态差异：`dsh-tool-executor-native` 被移除，新增 `dsh-tool-registry-native`（`@deepseek-ai/dsh-tools/pipeline` 的 `NativeToolRegistry`，同形 `apply(ctx)`）；`dsh-client-connection/lib`、`dsh-session-query` 类型面、`dsh-subagent` 公开面逐字节一致；宿主 cordis 为 `4.2.0-alpha.2`。

| 验证项 | 结果 |
| --- | --- |
| 生命周期（缺/卸载连接 503、匿名 401、安装连接后 200、卸载后注册表归位） | PASS（`tmp/g642-alpha3/lifecycle.mjs`，exit=0） |
| `scripts/verify-g642-host.ts 0.2.3-alpha.3`（claim／派发／结果捕获） | PASS，exit=0 |
| `scripts/verify-g642-host.ts 0.2.3-alpha.2` 夹具适配后回归 | PASS，exit=0 |
| 夹具双栈形状测试 `core/tests/g642-tool-registry-stack-shape.test.ts` | 3/3 PASS |
| 真实 `dsh web` + 试用 tarball：Kanban 主区渲染「g642 泳道目标」/「g642 渲染验证」 | PASS（截图 `tmp/g642-run/alpha3-kanban.png`，`errorCount=0`） |
| REST：匿名 GET `/api/dsh-graph` | 401（fail-closed 生效） |
| REST：页面 token 一次性交换 cookie（303）后带 `?workspace=` GET | 200，看板数据正确 |
| 插件启动引导／纪律段、受保护入口注册（exact=64 prefix=2） | 正常 |

**夹具适配（仅测试基础设施，未改产品源码、engines/peer 或声明区间）**：`core/tests/_g610-real-host.ts` 的 `resolveToolExecutorPackage()` 先探测旧 `dsh-tool-executor-native`，缺失时加载 `dsh-tool-registry-native`，两者皆缺 fail-closed 报错。

**安装期发现（非运行时兼容问题）**：npm 严格 peer 解析不把预发布 `@deepseek-ai/cordis@4.2.0-alpha.2` 匹配进插件 peerOptional 范围 `^4.2`，`npm install` 报 ERESOLVE；DSH 官方安装路径经 `dsh-plugin-manager` 使用 pnpm（`dsh-plugin-manager/lib/index.js`），其预发布处理与 npm 不同。隔离环境用 `npm --legacy-peer-deps` 完成安装，运行时 cordis 4.2.0-alpha.2 生命周期实测通过。

除 alpha.3 外的其他 0.2.3 预发布／正式版本仍为 **UNVERIFIED**；声明区间 `>=0.2.2-rc.5 <0.2.4-0` 维持不变。
