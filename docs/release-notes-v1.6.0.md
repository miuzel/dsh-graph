# dsh-graph / goal-graph v1.6.0 发布说明

## v1.6.0 — 2026-12-21

这一版让多目标协作更安静、读路径更快，并把元数据文件的打开收进 DSH 内置侧边栏。

- **更安静的多目标协作**：运行时观测拆分为 Activity / Progress / Health 三个概念；长任务关照改为异常驱动，正常等待不再触发上报或处罚；主管可用增量视图只读「自上次以来变了什么」，并通过统一用户决策中心集中处理需要裁决的事项；版本级批量协作让同版本目标可批量验收与回看，逐目标仍独立授权。
- **执行提示词与上下文减负**：执行提示词去重、去解释而不删规则，并按任务特征、返工与工作树条件裁剪管理规则；历史与返工上下文分层呈现，状态汇报收敛到明确节点。
- **工具面按会话身份分层与维护通道**：工具列表按会话角色收敛；主管可按需临时开启维护工具，维护结束即恢复隐藏；纸条成为可配置的工作区模块，默认关闭，在 `project.yaml` 中显式设置 `modules.request_notes: true` 后启用，关闭时已有数据保留。
- **读取与文件打开体验**：看板与主管读取路径复用事件流解析、目标定位与 git HEAD 缓存，减少重复全量扫描；目标详情、卡片与设置弹窗中的元数据文件及版本详情改为在 DSH 内置右侧栏打开。
- **稳定性与平台门禁**：修复看板 backlog 泳道标签筛选；补齐只读缓存指纹的 OS 平台台账登记，恢复完整回归与平台自检全绿。

### 安装 / 升级

DSH 插件本体（默认安装路径）：

```bash
dsh plugin --profile <profile-name> add dsh-graph
```

可选外围包按需安装：`goal-graph-cli`、`goal-graph-service`、`goal-graph-skills`、`goal-graph-mcp`。

**本版需要留意的手工动作**：纸条现在是默认关闭的高级模块；需要在某个工作区使用时，请在 `project.yaml` 中显式设置 `modules.request_notes: true`。关闭状态下已有 `requests/` 数据保留，重新开启后仍可读取。其余升级无需手工动作。

**本版五个发布包均有实质变更**（逐一与上一发布版本做过去掉 version 的 tarball 内容对账）：`dsh-graph`、`goal-graph-cli`、`goal-graph-service`（上一版 1.3.1）与 `goal-graph-skills`、`goal-graph-mcp`（上一版 1.3.0）；无跳过包。

### 验证与产物

- **平台真机门禁**：
  - **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/v1.6.0-test`）：构建、类型检查、打包与无参全集门禁通过；`node scripts/run-tests.mjs` 为 `tests=4409 pass=4409 fail=0 skipped=0 cancelled=0 todo=0 exit=0`。
  - **原生 Windows**：预发布包 `dsh-graph-1.6.0-alpha.5.tgz`（`sha256:4fe723175b374ebafb3848252f022611e0f4e0fa65e8d4c781482be29d599624`，2606749 B，120 文件）已由负责人在 `win32/x64`、Node `v24.21.0` 实测：**PASS 通过 21 / 失败 0 / 告警 1**；T3 生命周期 32 步；H 组合 5/6（H3 显式跳过）；唯一 T1 台账告警已由仓库根 `win-smoke-test.mjs --static-only .` 补跑 **8/0/0 PASS**（台账 95 项 / 315 处 / 忽略 0 行）闭环。**最终 `dsh-graph-1.6.0.tgz` 与实测包逐文件对账仅 `package.json` 的 version 与 `lib/client.js` 的 `PLUGIN_VERSION` 两处版本标识差异；最终包本身尚未在原生 Windows 单独复跑**，差异对账与复跑命令见 [windows-gate-v1.6.0.md](windows-gate-v1.6.0.md)。
  - **原生 macOS**：⚠️ **本版未验证**。
  - 逐项明细见 [docs/platform-gate.md](platform-gate.md)。
- **发布产物**（`out/SHA256SUMS.txt`）：

| 包 | 文件 | sha256 | bytes | files | 判定 |
| --- | --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.6.0.tgz` | `b6a44e71e94dd28eaae7e2bc1a03f308e033f1d15dbaffd3fd9bf735b1493317` | 2606720 | 120 | 发布 |
| `goal-graph-cli` | `goal-graph-cli-1.6.0.tgz` | `d4eb743179dc1ec7f0e387a57e74b1a4ae34c9ef75690c915e6d8d834f45db58` | 2478585 | 139 | 发布 |
| `goal-graph-service` | `goal-graph-service-1.6.0.tgz` | `38f750a0ed48d00aec0bb2e6ab98f33fda59735f259476c6ab5f4cbbcb596514` | 2416016 | 129 | 发布 |
| `goal-graph-skills` | `goal-graph-skills-1.6.0.tgz` | `ce066b9c565c5fc63077af56e3274b4a84a7c216bb30b4d80869a37289a99d1b` | 113969 | 14 | 发布 |
| `goal-graph-mcp` | `goal-graph-mcp-1.6.0.tgz` | `535b9e5e6b5b4b1d80f33e8f42e0210610625c79d906d547b88dd3908fbfd69c` | 8692 | 7 | 发布 |

  本版 **5 个包全部发布，无跳过包**。registry 侧发布后以 `npm view <pkg>@1.6.0` 的版本号与 dist 内容/文件清单对账（不要用 registry 重写后的 tarball sha256 比对）。
- **发布记录**：[docs/release-checklist-v1.6.0.md](release-checklist-v1.6.0.md)
- **可复现性**：`bash scripts/build.sh` → `node scripts/pack-packages.mjs --tarballs`；`node scripts/pack-packages.mjs --check` 已校验五包版本统一 `1.6.0`、assets↔files 覆盖与 tarball 资产全部就位。当前候选未打 tag、未发布；发布源树为负责人完成人工 gate 后选定并打 tag 的提交。

### 本版在收敛门禁时修掉的真实缺陷（透明记录）

- `g-733`：`core/events.ts` 与 `core/worktree.ts` 中 g-730 新增的两个只读 `statSync` 缓存指纹站点未登记进 Windows OS 台账，导致 `g-428` 台账守卫失败并级联 `g-359`/`g-362` 的 win-smoke 自检转发失败。已按现有格式补登真实站点（`exempt:` 只读探测、无平台分叉，附 `g730-read-path-perf.test.ts` 依据），无测试移出。
- `g-725`：看板 backlog 泳道标签筛选失效修复（与 `lane()` 同口径）。
- `g-730`：消除看板读路径对 `events.jsonl` 的重复全量解析、`findGoalFile` 重扫与同步 git。
- `g-732`：元数据文件「打开」改用 DSH 内置右侧栏预览，并补齐版本详情 `version.md` 入口。
- 纸条模块关闭时不再重新露出写工具；`modules.request_notes` 默认关闭，显式开启才恢复看板入口、消费工具、轮询投递与服务路由。
