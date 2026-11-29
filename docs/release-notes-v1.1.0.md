# dsh-graph / goal-graph v1.1.0 发布记录

## v1.1.0 — 2026-11-29

在 v1.0.0 之上把独立 Web 看板做成完整的人机协同入口：浏览器里即可完成全部人工操作与交付审批；外部 Agent 宿主（Claude Code / Codex / OpenCode）可接管主管职责；宿主支持面正式覆盖 DSH `0.2.2-rc.5` 与 `0.2.3-alpha`。

### 核心亮点

- **独立 Web 看板与人工交付审批**：`goal-graph serve` 直接复用插件看板前端（离线打包，不需要 CDN、DSH profile 或活跃会话）。浏览器内可完成版本/目标创建、判据、排期、归档与交付接受等全部人工操作；Web 写入与交付审批走独立的本地凭据（登录表单 + HttpOnly 会话 Cookie），外部 MCP 客户端即使开启写模式也**永远**不能审批交付。详见 [docs/standalone-web.md](standalone-web.md)。
- **一次性令牌打开看板**：本地服务打印的打开链接携带一次性令牌，浏览器经 302 一次性交换为会话 Cookie 后令牌立即失效，地址栏与浏览器历史不再留存凭据；打开前先核验看板实体仍是当前服务。
- **外部宿主主管 Skill**：面向 Claude Code / Codex / OpenCode 的主管 Skill 与配套安全 MCP 结果结构，外部 Agent 宿主可按同一套目标生命周期（判据、派发、复核、交付）接管主管职责；人工裁决仍 fail-closed，须人工完成。
- **支持 DSH 0.2.2-rc.5 与 0.2.3-alpha 宿主**：`engines.dsh` 与 peer 声明为 `>=0.2.2-rc.5 <0.2.4-0`；修复宿主缺少鉴权判定能力时的 `503` fail-closed 行为与独立模式问题。低于 rc.5 的宿主无法安装，本版不提供版本豁免。

### 安装方式

- **DSH 插件（DSH Web / Desktop）**：
  ```sh
  dsh plugin --profile <profile-name> add dsh-graph
  ```
  推荐经上述 DSH 官方插件安装器安装（已验证路径）。已知限制：宿主携带**预发布** cordis（如 `4.2.0-alpha.2`）时，直接 `npm install` 本插件可能报 `ERESOLVE`（npm 严格 peer 解析不把预发布版匹配进 caret 范围）——请改用官方安装器，勿以 `--legacy-peer-deps` 作为常规用法。
- **跨宿主 CLI + Claude Code / Codex / OpenCode 插件**：
  ```sh
  npm install -g goal-graph-cli
  ```
  各包完整安装指南见 `docs/packages/<package-name>/INSTALL.md` 与 `plugins/<host>/INSTALL.md`。

### 平台实测状态（v1.1.0）

- **Linux / WSL2**：✅ 本版全量自证门禁全绿（`fail=0 skipped=0 cancelled=0 todo=0`，计数见 [release-checklist-v1.1.0.md](release-checklist-v1.1.0.md)）；DSH `0.2.2-rc.5` / `0.2.3-alpha.2` / `0.2.3-alpha.3` 三宿主安装、生命周期（503/401 矩阵）与浏览器看板端到端全通，逐项矩阵见 [g642-compatibility-investigation.md](g642-compatibility-investigation.md)。
- **原生 macOS**：⚠️ 本版未验证（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 [platform-gate](platform-gate.md) §7.14）。
- **原生 Windows**：✅ **已实测通过（2026-11-30）**：Node `v24.21.0` 下 `win-smoke-test.mjs` T1–T5 **PASS 21/0/1**；T3 生命周期 32 步。tarball 模式 T1 台账告警已由仓库根 `--static-only .` 补跑 **PASS 8/0/0（台账 86 项/296 处）** 闭环；H3 真实派发按门禁口径显式跳过，不计作通过。详见 [Windows 门禁记录](windows-gate-v1.1.0.md)。

### 发布产物与清单

产物位于 `out/`（5 个 tarball），校验和清单以 `out/SHA256SUMS.txt` 为准；完整发布清单见 [release-checklist-v1.1.0.md](release-checklist-v1.1.0.md)。

| npm 包名 | 说明 |
|---|---|
| `dsh-graph` | DSH 插件本体（含 53 工具、二维看板 UI） |
| `goal-graph-cli` | 跨宿主独立 CLI（`goal-graph`，含 `mcp` stdio 与 `serve`） |
| `goal-graph-service` | 独立本地服务与 stdio MCP 运行时（含独立 Web 看板） |
| `goal-graph-skills` | 技能正文与安装器（含外部宿主主管 Skill） |
| `goal-graph-mcp` | 三宿主 MCP 配置生成器 |
