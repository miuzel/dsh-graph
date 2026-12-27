# DSH 0.4.0 宿主兼容适配记录（g-747 / g-766）

> 面向维护者与升级用户。本文记录 **0.4.0-alpha.1 与 0.4.0-rc.1** 上的适配点与实测边界；当前声明区间
> 真源是 `dsh-graph-host/package.json` 的 `engines.dsh`（`>=0.3.0-0 <0.5.0-0`），
> 历史移除清单见 [host-compat-v0.25.0.md](host-compat-v0.25.0.md)。

## 1. 结论先说

| 项 | 0.3.x 参考栈 | 0.4.x alpha | 0.4.x RC（g-766） |
| --- | --- | --- | --- |
| 实测版本 | `0.3.0-rc.4`（1.8.1 起直接满足声明） | `0.4.0-alpha.1` | `0.4.0-rc.1` |
| 区间判定（宿主真实 semver） | 满足 `>=0.3.0-0 <0.5.0-0`（1.8.1 起包含预发布，无需 `allow-version`） | 同 | 同 |
| 可续轮 provider 能力 | `continuable === true` 布尔位（0.3.0 线起） | 同形 | 同形 |
| `startActivation` spec | 扁平 spec + `delivery: "parent"` | 同形 | 同形（`dsh-subagent` 契约夹具已冻结 `0.4.0-rc.1` tarball 指纹） |
| `SessionStore` | `dsh-session-store` 独立包（0.4 起拆出） | 同 | 同 |
| `sessionData` | `dsh-session-data-persisted` 的 `PersistedSessionDataService`（0.4 投影需要） | 同 | 同 |
| `SystemPrompt` 构造 | `SystemPrompt.Config({})`（0.4 需要 resolved config） | 同 | 同 |
| 建 Agent 的公开入口 | `ctx.agents.create` / `ctx.agents.createFromData`（同时保留 `AgentLoop.create` 便利方法） | `AgentLoop.create` 仍在，但 `AgentRegistry.create` 已拒绝带 `seed` 的初始历史 | **`AgentLoop.create` 已移除**；`AgentRegistry.create` 只建空会话，历史/分叉必须走 `createFromData` |

## 2. 适配点（只走能力探测，无版本硬分支）

- 可续轮 provider：`probeContinuableProvider` 用二条件并集
  `continuable === true || typeof provider?.prepareContinuable === "function"`，
  0.3.x / 0.4.x 共用同一条判定。
- 派发：`startSubagentCompat` 透传扁平 spec `{ provider, label, parent, prompt, signal, delivery: "parent" }`。
- 测试夹具：按包存在探测 `dsh-session-store` / `dsh-session-data-persisted`，两线共用同一夹具。
- 真实宿主夹具建 Agent（g-766，`core/tests/_g610-real-host.ts`、`g505-keepalive.test.ts`、
  `g628-real-ownership-matrix.test.ts`）：统一改用 `AgentRegistry.create({ sessionId, agentOptions, meta })`
  返回的 `.agent`；`0.3.0-rc.4`、`0.4.0-alpha.1`、`0.4.0-rc.1` 三线同形。
- 普通 fork 创建（g-766，`g628-real-ownership-matrix.test.ts`）：能力探测
  `session.readonlyView().fork(...)` + `ctx.agents.createFromData(data, { mode: "create", agentOptions })`；
  旧线保留 seeded `create` 形态。该路径与宿主 fork controller / `dsh-subagent` 的公开创建面一致，
  不读私有字段、不伪造宿主对象。
- 宿主矩阵：`core/tests/_host-profiles.ts` 的 `HOST_PROFILES` 纳入 `0.4.0-rc.1`；其共享只读栈固定为
  `tmp/host-stack/0.4.0-rc.1/`。

## 3. 实测覆盖（0.4.0-rc.1）

所有命令均在隔离 worktree、共享只读栈与私有 `DSH_HOME` 下执行；`node scripts/host-profile.mjs prep --profile 0.4.0-rc.1 -- <command>` 负责导出私有运行态。

- 真实插件安装/启动（判据 1）：在全新 `DSH_HOME` 下用 0.4.0-rc.1 的 `dsh plugin --profile web add link:<候选 dist>`
  安装（未用 `allow-version`），`dsh web --dump-config` 无 skipped bundle、命中 `dsh-graph` 真实 bundle 条目；
  启动后 `webserver/entry-url` 签发的登录 URL 完成真实 token 交换（303）→ 看板首页 200（含 `dsh-graph/client.js`）
  → `/api/dsh-graph?workspace=…`、`/api/dsh-graph/care/status`、`/api/dsh-graph/decisions` 均 200；匿名访问 401。
- 真实宿主专题（`focused/hostProfiles`，5 文件 113 例）：全绿。
- 宿主相关真实集成文件（g507 HTTP 鉴权/owner-mint、g610 单活与 owner-mint、g756 鉴权夹具、g613、
  g628-reuse-cwd、g696、g702 工具面、g723、g739 等，78 例）：全绿。
- `integration` 层（353 文件）：修复测试夹具对 `AgentLoop.create` / seeded `create` 的旧用法后全绿
  （唯一失败为 `g628-real-ownership-matrix.test.ts`，见 §2 适配；修复后三 profile 单跑均通过）。
- 声明区间与 `engines.dsh` / peer 未改动；未使用 `allow-version`。

## 4. 实测边界与未验证点

- `0.3.0-rc.4` 是预发布：1.8.1 起声明下限为 `0.3.0-0`，宿主 `semver.satisfies(v, ">=0.3.0-0 <0.5.0-0", { includePrerelease: true })`
  对 `0.3.0-rc.4` / `0.3.0-rc.5` 返回 `true`，安装不再被拒、无需 `allow-version`。旧版 1.8.0 的 `>=0.3.0` 下限会拒绝 0.3.0 预发布（1.8.1 已修复）。
- 真实 owner cookie HTTP 用例已用宿主公开登录入口（`webserver/entry-url`）实测；更早 profile 上
  `ownerAuthSurface()` 的 fail-closed 说明保留在环境文档。
- 声明区间不等于逐版验证：`0.4.0-alpha.2`、`0.4.0` 正式版、`0.4.x` 其它补丁等未逐版实测，均为 **UNVERIFIED**。
- Windows 原生宿主未在本次验证范围内；Linux/WSL2 全绿不替代 Windows 真机。
- 本次未修改任何插件产品代码或宿主声明区间；修复集中在宿主测试夹具与矩阵/文档。
