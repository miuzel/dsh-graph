# dsh-graph / goal-graph v1.3.0 发布记录

## v1.3.0 — 2026-12-15

在 v1.2.0 之上新增看板纸条的人机协作通道、子代理自有工具，并跟上 DSH 0.3.0 宿主。

### 核心亮点

- **看板纸条：在 UI 里给主管留待办，主管回合结束才处理**：目标卡片新增「📝 定义/润色」「🚀 执行/派发」快捷交互；纸条写入不打断当前回合、永不自动执行，由主管认领（todo → doing）并回执结论（接受/暂缓/拒绝 + 说明）。纸条支持人工作废（含已被判拒与已回收的遗留条目）、完成后归档，「已作废」泳道默认折叠；没有绑定主管接收方时照常写入并提示到 TUI 提醒主管；stdio MCP 自启内嵌 Web 共享权威后即可认领/回执同一张纸条。
- **子代理管辖自有工具**：新增 `graph_list_subagents`（列出真实子会话 ID、短名、运行态与看板归属）与 `graph_message_subagent`（给可继续的直接子代理发消息，可唤醒空闲子代理）；同时修复 Agent Teams 开启时采集子代理定位与卡片回填的失败。
- **跟上 DSH 0.3.0 宿主**：宿主声明范围扩展为 `>=0.2.2-rc.5 <0.3.1-0`，修复 0.3.0 上可续轮子代理派发探针的失效（此前派发完全失败）；`0.3.0-rc.1` 与 `0.3.0-rc.2` 已实测通过，`0.3.0` 正式版尚未发布。
- **发布包补齐看板静态资源**：`goal-graph-cli` 与 `goal-graph-service` 的发布包此前漏掉 `lib/` 与 `diagrams/`，安装后本地 Web 看板资源 404；现已随包完整发布，并补上打包自检。
- **关照弹窗浅色主题修复**：关照弹窗背景回退链改用宿主浅/深两套主题都定义的变量，不再在浅色 DSH 主题下显示深色底。

### 安装 / 升级

- **DSH 插件（DSH Web / Desktop）**：
  ```sh
  dsh plugin --profile <profile-name> add dsh-graph
  ```
  推荐经 DSH 官方插件安装器安装（已验证路径）。已知限制：宿主携带**预发布** cordis（如 `4.2.0-alpha.2`）时，直接 `npm install` 本插件可能报 `ERESOLVE`（npm 严格 peer 解析不把预发布版匹配进 caret 范围）——请改用官方安装器，勿以 `--legacy-peer-deps` 作为常规用法。
- **跨宿主 CLI + Claude Code / Codex / OpenCode 插件**：
  ```sh
  npm install -g goal-graph-cli
  ```
  各包完整安装指南见 `docs/packages/<package-name>/INSTALL.md` 与 `plugins/<host>/INSTALL.md`。

**本版升级是否需要手工动作**：不需要。宿主声明只扩大了兼容上界，不要求手工改配置；本版不新增必须配置的键。

**本版五个发布包均有实质变更**（不再有按需跳过的包）：`dsh-graph` / `goal-graph-cli` / `goal-graph-service` 随 core 与客户端更新，`goal-graph-skills` 随主管指南更新，`goal-graph-mcp` 随默认工具面帮助文本更新。逐包判定与产物见 [release-checklist-v1.3.0.md](release-checklist-v1.3.0.md) §6。

**下个版本再做**：`g-672`（`request.archived` 的 `terminal(h)` 守卫加固）不在本版范围内。

### 验证与产物

- **平台真机门禁**：
  - **Linux / WSL2**：✅ 已实测。构建、类型检查、版本一致性、CHANGELOG/README/签名/产物新鲜度等受影响套件全绿（89/89）；全集 `tests 3703 / pass 3697 / fail 6`，6 条均为已裁定的 worktree 祖先链结构性红线（`g314`×2、`g316`、`g317`×2、`g637`），无新增回归；`shakedown` 基线 `tests 2827 / pass 2823 / fail 4`（同属已知红线）。详见 [release-checklist-v1.3.0.md](release-checklist-v1.3.0.md) §4–§5。
  - **原生 Windows**：⚠️ **最终 1.3.0 发布包待负责人复跑**。2026-12-16 负责人已在 `954f7e11…` 包（`win32/x64`，Node `v24.21.0`）上复跑 **PASS 21/0/1**（T1 台账告警已由仓库根 `--static-only .` 补跑 8/0/0 闭环）；随后 README 平台状态行按实更新使 `dsh-graph` 包指纹变为 `18ef9253…`（仅差 `package/README.md` 文本），最终包结果尚未取得。详见 [Windows 门禁记录](windows-gate-v1.3.0.md)。
  - **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 [platform-gate §7.14](platform-gate.md)）。
- **发布产物**：本版发布全部 **5 个包**（版本统一 `1.3.0`）。release 附件即下列 5 个 tarball + `SHA256SUMS.txt`：

  | 包 | 大小 (B) | 文件数 | sha256 |
  | --- | --- | --- | --- |
  | `dsh-graph-1.3.0.tgz` | 2347678 | 99 | `18ef92538044a76e498424310003748a47c45677131cac97e8cda2826189b53f` |
  | `goal-graph-cli-1.3.0.tgz` | 2253411 | 121 | `69b35ea376450fa8194ef628863bda7bb7a73946d8df799917ae940936595d50` |
  | `goal-graph-service-1.3.0.tgz` | 2191594 | 111 | `1112edf4aefea2ddbec372fb45b711143533723bb8f3c5323834f2dd93c2ceab` |
  | `goal-graph-skills-1.3.0.tgz` | 95089 | 14 | `126e3d7d70694817c6218ee9f37439a23c8e02e77bd6ef6636299843129f983f` |
  | `goal-graph-mcp-1.3.0.tgz` | 8608 | 7 | `519a22a2140d8137add0559d9ed0a4fab8ddeb60e01ef82611941836b4ae3ccd` |

  逐包判定依据见 [release-checklist-v1.3.0.md](release-checklist-v1.3.0.md) §6。
- **发布记录**：指向 [docs/release-checklist-v1.3.0.md](release-checklist-v1.3.0.md)。
- **可复现性**：`bash scripts/build.sh` → `node scripts/pack-packages.mjs --tarballs`；
  `--check` 已校验五包版本统一 `1.3.0`。当前为 g-675 候选交付（未打 tag、未发布，发布动作是人工 gate）；发布源树为负责人完成人工 gate 后选定并打 tag 的候选提交。

### 本版在收敛门禁时修掉的真实缺陷（透明记录）

- `g-666`：`goal-graph-cli` / `goal-graph-service` 的 tarball 漏带 `lib/` 与 `diagrams/`，本地 Web 看板资源全 404；改为从组装结果派生 `files` 白名单，并补端到端资产断言。
- `g-668`：写纸条时 `receiver_not_bound` 误拒（同进程 stdio MCP 自启内嵌 Web 的场景被当成无接收方）；改为照写并提示，同时修复插件侧 `supervisorBound` 断链。
- `g-664` / `g-665`：DSH 0.3.0 的宿主把 `prepareContinuable` 换成 `continuable`，导致派发完全失败；修复探针并扩展声明上界到 `<0.3.1-0`，`0.3.0-rc.1` / `0.3.0-rc.2` 复测通过，并补齐 Windows 冒烟台账中的 `dsh-tool-exec-host` 登记。
- `g-670`：纯 stdio MCP 不注册纸条 claim/ack 工具；同进程自启内嵌 Web 时接入共享权威，工具面 44 / 只读 12，复用他人 Web 或 `--no-web` 仍 fail-closed 为 42 / 11。
- `g-352`：v1.3.0 版本号改动命中签名覆盖源（`constants.js`）；按维护者工具重冻后**正文与 `content-sha256` 逐字节未变**（`G352_SIG_DUMP` 只读导出 diff 0 行），仅 source hash / provenance 更新。
- `g-359`：dist 文件数断言仍为 126（本版未新增或删除 dist 产物文件），未改常量。

逐项根因与修复见 [release-checklist-v1.3.0.md](release-checklist-v1.3.0.md) §3–§5。
