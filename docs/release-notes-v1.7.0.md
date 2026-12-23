# dsh-graph / goal-graph v1.7.0 发布说明

## v1.7.0 — 2026-12-23

这一版让工具面按会话身份分层、执行提示词与上下文减负，并带来隔离环境预置、测试门禁整理与隔离实例启动器。

- **工具面与维护通道**：工具列表按会话身份分层；主管可按需临时开启低频维护工具，维护结束即恢复隐藏；普通会话与子代理始终不可见维护工具；force 仅限人工授权通道（human:*），会话与子代理调用 force 被拒绝且零副作用；backlog 目标不可直接开发，需先用 graph_move_goal 排期。
- **执行提示词与上下文减负**：执行提示词去重去解释、保留全部规则；按任务特征条件裁剪执行纪律；历史与返工上下文分层呈现；主管指南补齐 backlog / version / standalone 语义与排期建议。
- **隔离环境与测试门禁**：隔离 worktree 环境预置（共享只读宿主栈 + 每 worktree 私有运行态）；测试门禁统一去重、绿证据复用与最小最终验收层；依赖与 CI 工具升级。
- **看板使用说明 About 浮层**：标题栏版本与使用说明页签顶部共用同一版本/About 组件，显示仓库、Star 与 Issue 入口，支持 Esc 与点击外部关闭。

### 安装 / 升级

DSH 插件本体（默认安装路径）：

```bash
dsh plugin --profile <profile-name> add dsh-graph
```

可选外围包按需安装：`goal-graph-cli`、`goal-graph-service`、`goal-graph-skills`、`goal-graph-mcp`。

**本版需要留意的手工动作**：无。直接升级即可。

**本版逐包发布判定**（按 `docs/release-handbook.md` §4.0，下载上一发布版本 1.6.0 tarball，解包后剔除 `package.json` 的 `version` 字段做 `diff -rq`）：

- `dsh-graph`：11 个文件差异 ⇒ **发布 1.7.0**
- `goal-graph-cli`：10 个文件差异 ⇒ **发布 1.7.0**
- `goal-graph-service`：10 个文件差异 ⇒ **发布 1.7.0**
- `goal-graph-skills`：3 个文件差异 ⇒ **发布 1.7.0**
- `goal-graph-mcp`：仅 `package.json` 的 version 不同，其余内容与 1.6.0 逐字节相同 ⇒ **本次跳过**，留在 1.6.0（`npm view goal-graph-mcp version` 仍为 1.6.0 属预期行为）

### 验证与产物

- **平台真机门禁**：
  - **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/v1.7.0-rel`，代码候选提交 `a9137be`）：构建、类型检查、打包与无参全集门禁通过；`node scripts/run-tests.mjs` 为 `tests=4421 pass=4421 fail=0 skipped=0 cancelled=0 todo=0 exit=0`；隔离安装 smoke 通过。
  - **原生 Windows**：✅ 已实测通过（最终发布包 `dsh-graph-1.7.0.tgz`，`sha256:65d27bca4cb3396a87baa26e4306b580d907ea51848b50821b39a390a1026dcf`，2617779 B，120 文件；`win32/x64`，Node `v24.21.0`）：**PASS 通过 21 / 失败 0 / 告警 1**；T3 生命周期 32 步；H 组合 5/6（H3 显式跳过）；唯一 T1 台账告警已由仓库根 `win-smoke-test.mjs --static-only .` 补跑 **8/0/0 PASS**（台账 95 项 / 315 处 / 忽略 0 行）闭环；详见 [windows-gate-v1.7.0.md](windows-gate-v1.7.0.md)。
  - **原生 macOS**：⚠️ **本版未验证**。
  - 逐项明细见 [docs/platform-gate.md](platform-gate.md)。
- **发布产物**（`out/SHA256SUMS.txt`）：

| 包 | 文件 | sha256 | sha1 | bytes | files | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.7.0.tgz` | `65d27bca4cb3396a87baa26e4306b580d907ea51848b50821b39a390a1026dcf` | `8140118e7b0d4fe939260e648385baa4d04b9f7b` | 2617779 | 120 | 发布 |
| `goal-graph-cli` | `goal-graph-cli-1.7.0.tgz` | `098d7865e3c057d0b9ab91065b73fd90715b4b8a087bc306459c7eee37e3471d` | `403e81ad092f773e7e536298a3cf3ce8db496100` | 2497083 | 139 | 发布 |
| `goal-graph-service` | `goal-graph-service-1.7.0.tgz` | `8b5246e4cb6c73ad8d7314ef3ba1d773af79b9b2296fd235f0fcbaceddab47ac` | `475918836435931963023d07c42f37bfe4d7f491` | 2434619 | 129 | 发布 |
| `goal-graph-skills` | `goal-graph-skills-1.7.0.tgz` | `d131528a585c14b1f91724c9e3ce3820fcc148172846ebf686da143d09ede453` | `79708085da87db78d669fe16947621b72350f6d3` | 120324 | 14 | 发布 |
| `goal-graph-mcp` | `goal-graph-mcp-1.7.0.tgz` | `4b45810fac298be94e3ade4ce31f17e2aa49cb738cd9bb263657fce447535ed1` | — | 8692 | 7 | 跳过（留在 1.6.0） |

  本版 **4 个包发布（`dsh-graph`、`goal-graph-cli`、`goal-graph-service`、`goal-graph-skills`），1 个包跳过（`goal-graph-mcp`，当前线上版本 1.6.0）**。registry 侧发布后以 `npm view <pkg>@1.7.0` 的版本号与 dist 内容/文件清单对账（直发 tarball 时应与本地 sha1/sha256 逐字一致；若出现重打则按内容级 diff 兜底）。
- **发布记录**：[docs/release-checklist-v1.7.0.md](release-checklist-v1.7.0.md)
- **可复现性**：`bash scripts/build.sh` → `node scripts/pack-packages.mjs --tarballs`；`node scripts/pack-packages.mjs --check` 已校验五包版本统一 `1.7.0`、assets↔files 覆盖与 tarball 资产全部就位。当前候选未打 tag、未发布；发布源树为负责人完成人工 gate 后选定并打 tag 的提交。

### 本版在收敛门禁时修掉的真实缺陷（透明记录）

- About 浮层「仓库 / Star / Issue 链接点了没反应」：点外关闭判定只豁免 `.dg-about-root`，而浮层经 portal 挂在弹窗根/body 下；按在链接上的 `mousedown` 先把浮层关掉，后续 `click` 落在已卸载节点上。已把浮层本身（`#dg-about-popover`）也算作内部。
- About 触发器文字统一为 `v<PLUGIN_VERSION>`（`v1.7.0`）；若需要旧式 `version: v<版本>` 文案可再提。
