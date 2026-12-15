# dsh-graph / goal-graph v1.3.0 发布清单

## 1. 版本号与声明面一致性

- [x] 包清单真源：[dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.3.0"`、`name = "dsh-graph"`、`bin.goal-graph = "./bin/goal-graph.mjs"`
- [x] 客户端常量：[dsh-graph-host/lib/client/constants.js](../dsh-graph-host/lib/client/constants.js) `PLUGIN_VERSION = "1.3.0"`（g643 版本一致性测试通过）
- [x] 宿主兼容范围：`engines.dsh === peerDependencies["@deepseek-ai/dsh-settings"] === ">=0.2.2-rc.5 <0.3.1-0"`（自 v1.2.0 起扩展上界，覆盖 `0.3.0` 全系；g466 徽标守卫通过）
- [x] 根 [README.md](../README.md)、包内 [dsh-graph-host/README.md](../dsh-graph-host/README.md)（中英双语）、[CHANGELOG.md](../CHANGELOG.md) 全部对齐 `v1.3.0`
- [x] README 工具数口径对齐：DSH 宿主面 57；stdio MCP 自启内嵌 Web 写模式 44（只读 12），复用他人 Web / `--no-web` 42 / 11；显式 `goal-graph serve` 默认只读 12、`--allow-write` 44
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.3.0`，assets↔files 覆盖与 tarball 资产（`dsh-graph` / `goal-graph-cli` / `goal-graph-service`）全部就位

## 2. 看板目标收口（`v1.3.0` 泳道）

泳道共 **21 / 21** 个目标已交付（`delivered`）；发布准备目标 `g-675` 为本次收口项：

| 目标 | 内容 |
| --- | --- |
| `g-486` | 自有子代理控制工具：`graph_list_subagents` + `graph_message_subagent` |
| `g-641` | 修复 Agent Teams 启用时采集子代理定位与卡片回填（真实 child/parent 归属校验 + 短名解析） |
| `g-655` | v1.3.0 版本集成分支建立与版本线开启 |
| `g-656` | 前置调查：Agent Teams 开启时子代理可见性与可消息性因果验证 |
| `g-657` | 设计：看板纸条机制——TUI 宿主经文件待办意图与主管通信 |
| `g-658` | 评估 dsh-graph 与 DSH 0.2.3-alpha.4 兼容性 |
| `g-659` | 看板纸条核心层 `core/requests.ts` 与单测 |
| `g-660` | 独立服务接入纸条通道与 MCP 纸条工具 |
| `g-661` | DSH 插件接入看板纸条（回合结束轮询 + 真实身份消费） |
| `g-662` | 外部三宿主验证与插件定义/文档更新（三面工具口径修正） |
| `g-663` | 评估 DSH 0.2.2-rc.5 ~ 0.3.0 兼容性（发现 0.3.0 派发探针失效 F1） |
| `g-664` | 扩展 0.3.0 兼容：修复 `prepareContinuable` 探针并调整 `engines.dsh` 上界到 `<0.3.1-0` |
| `g-665` | 验证 DSH 0.3.0-rc.2 兼容性并实测确认（含 Windows 冒烟台账补登记） |
| `g-666` | 修复 `goal-graph-cli` / `goal-graph-service` 发布包缺失 `lib/` 与 `diagrams/` 静态资源 |
| `g-667` | 看板纸条快捷交互 + 作废通道 + 已完成纸条归档 |
| `g-668` | stdio MCP 自启内嵌 Web 识别为同进程纸条接收方；无接收方照写 + 提示 |
| `g-669` | 作废对无法验签的在途纸条生效，审计如实标注 `verified:false` |
| `g-670` | stdio MCP 自启内嵌 Web 接入纸条消费工具（claim/ack；44 / 只读 12 口径） |
| `g-671` | 已判拒但仍在泳道的纸条可人工作废（如实标注 `verified:false`） |
| `g-673` | 纸条面板「已作废」泳道默认折叠 |
| `g-674` | 被拒/已回收（`rejected` / `gc_reclaimed`）纸条可作废（无文件纯事件路径） |
| `g-675` | v1.3.0 发布准备：版本号 1.3.0、CHANGELOG/README/发布清单与说明、Windows 门禁文档、构建与门禁 |

> 另有集成分支上的主题修复提交 `f2a6334`（关照弹窗在浅色 DSH 主题下不再落成深色），随本版发布。

## 3. core 产品源码改动（15 个文件，+3876 / −38）

| 文件 | 改动量 | 归属 |
| --- | --- | --- |
| `core/requests.ts` | +796（新文件） | g-659 看板纸条核心状态机（签名/三态目录/生命周期/作废） |
| `core/board-notes.ts` | +569（新文件） | g-659 / g-667 / g-669 / g-671 / g-673 / g-674 纸条投影与作废 |
| `core/service/server.ts` | +524 / −8 | g-660 / g-667 / g-668 独立服务 HTTP 纸条接口 |
| `core/request-poller.ts` | +520（新文件） | g-659 / g-661 插件侧回合结束轮询与投递 |
| `core/service/requests.ts` | +485（新文件） | g-660 独立服务纸条权威接入 |
| `core/cli/request-hook.ts` | +353（新文件） | g-660 hook 轮询入口 |
| `core/service/request-tools.ts` | +261（新文件） | g-660 纸条 MCP 工具（`graph_pending_requests` / `graph_request_action`） |
| `core/service/mcp.ts` | +85 / −6 | g-660 MCP 工具面与纸条工具注册 |
| `core/cli/args.ts` | +62 / −1 | g-660 CLI / MCP 参数（`--read-only` / `--no-web` 等） |
| `core/ops.ts` | +59 / −10 | g-667 纸条归档；g-641 采集子代理真实归属校验与恢复 |
| `core/events.ts` | +55 / −4 | g-667 纸条相关事件投影 |
| `core/cli/main.ts` | +40 / −2 | g-660 / g-666 / g-670 CLI 子命令与 hook 接线 |
| `core/cli/events-index.ts` | +29 / −3 | g-667 事件增量索引 |
| `core/service/stdio-mcp.ts` | +27 / −3 | g-660 / g-670 stdio 自启内嵌 Web 共享权威接入 |
| `core/service/queries.ts` | +11 / −1 | g-660 查询面 |

> 说明：`dsh-graph` / `goal-graph-cli` / `goal-graph-service` 包内的 `core/` 闭包是打包闭包文件总数，不是本版改动文件数；本版真正改动的 core 源文件为上表 15 个。另 `dsh-graph-host/index.js`（+1007/−28，自有子代理工具、纸条轮询/HTTP 入口等）、客户端 `notes-panel.js`（新，+813）、`kanban.js`、`supervisor-bar.js`、`i18n.js` 等亦随本版更新；`prompts/supervisor-guide.{zh,en}.md` 与 `usage.{zh,en}.md` 同步更新。

## 4. 自动化与实机门禁结论

以下均为 `v1.3.0` 候选树（worktree `.worktrees/g-675-att-01`）实测：

- [x] `bash scripts/build.sh` exit 0；`dist/` 文件数 **126**（与 `g359` 的 `DIST_FILE_COUNT = 126` 一致，未改常量）
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` exit 0
- [x] `node --check dist/lib/client.js` exit 0
- [x] `node scripts/pack-packages.mjs --tarballs` exit 0；`node scripts/pack-packages.mjs --check` exit 0（5 包版本统一 1.3.0）
- [x] 受影响守卫套件（g352 / g371-CHANGELOG / g371-README 工具表 / g643 版本一致性 / g466 README 徽标 / g614 README 门禁范围 / g359 dist 计数 / dist-freshness-g312）：**`tests 89 / pass 89 / fail 0`**
- [x] `node --test core/tests/dist-freshness-g312.test.ts`：`tests 9 / pass 9 / fail 0`
- [x] `node scripts/test-tier.mjs shakedown`：`tests 2827 / pass 2823 / fail 4`，4 条失败均为下文 §5 的已知 worktree 祖先链红线（`g316`、`g317`×2、`g637`），无新增红
- [x] **无参全集门禁 `node scripts/run-tests.mjs`（everything）**：`tests 3703 / pass 3697 / fail 6 / skipped 0 / cancelled 0 / todo 0`，6 条**全部**为 §5 已知结构性红线（`g314`×2、`g316`、`g317`×2、`g637`），与 `v1.3.0-test @ f2a6334` 基线失败集合一致，无新增回归
- [ ] **原生 Windows T1–T5：待负责人复跑最终包（指纹 `18ef9253…`）**
      2026-12-16 负责人已在 `954f7e11…` 包（`dsh-graph-1.3.0.tgz`，`win32/x64`，Node `v24.21.0`）上复跑 **PASS 21/0/1**；
      唯一告警为 tarball 模式 T1 台账层未对账，已由仓库根 `--static-only .` 补跑 **PASS 8/0/0（台账 93 项 / 307 处 / 忽略 0）** 闭环。
      随后 README 平台状态行按实由「待复跑」改为「已实测通过（2026-12-16）」，而 `README.md` 在 `dsh-graph` 包内 ⇒ 重新打包后 `dsh-graph-1.3.0.tgz` 指纹由 `954f7e11…` 变为 `18ef9253…`（**仅差 `package/README.md` 文本**，其余 4 包指纹不变）。
      按产物对账口径，最终包须独立复跑一次；详见 [windows-gate-v1.3.0.md](windows-gate-v1.3.0.md)。
- [ ] 原生 macOS 实机验证：**v1.3.0 未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21；README 已如实标注）

### 4.1 本版收敛门禁时修掉的真实缺陷与守卫处理

| 问题 | 根因 | 修复 / 处理 |
| --- | --- | --- |
| `g-666`：`goal-graph-cli` / `goal-graph-service` 发布包缺 `lib/` 与 `diagrams/` | `pack-packages.mjs` 组装资产与 manifest `files` 白名单脱节，`npm pack` 把已组装资产过滤掉 → 本地 Web 看板资源 404 | `files` 由组装结果派生，`--check` 增加端到端资产断言 |
| `g-668`：快捷请求报 `receiver_not_bound` | 接收方通道缺少同进程 stdio 内嵌 Web 识别，且插件侧 `supervisorBound` 断链 | 改为「照写 + 提示」；补 stdio 接收方识别与周期复取 |
| `g-664` / `g-665`：DSH 0.3.0 上派发失败 | 0.3.0 把 provider 的 `prepareContinuable` 换成 `continuable: true`，探针只认前者 | 探针改为二条件并集；`engines.dsh` 上界扩到 `<0.3.1-0`；`0.3.0-rc.1` / `rc.2` 实测通过；台账补登记 `dsh-tool-exec-host` |
| `g-670`：stdio MCP 无纸条 claim/ack 工具 | 同进程自启内嵌 Web 已有共享权威，但 stdio 形态被固定为不可用 | 自启内嵌 Web 时接入共享权威（写模式 44 / 只读 12）；复用他人 Web 或 `--no-web` 保持 fail-closed（42 / 11） |
| `g-352`：签名 fixture 与源码不同步 | `PLUGIN_VERSION` 由 `1.3.0-alpha` 转正为 `1.3.0`，命中 `SIG_SOURCE_FILES`（含 `constants`） | 按维护者工具重冻：只读导出 `G352_SIG_DUMP` 对比 **正文 diff 0 行**、`content-sha256` 逐字节未变（`367d05f1…`）；`source-sha256` 由 `e3e7b906…` 更新为 `121874e5…`，provenance `source-commit` 更新为 `c94d83c`（`G352_SIG_ACK=1` 落盘）；重冻后 g352 套件 63/63 通过 |
| `g-359`：dist 文件数断言 | 本版未新增/删除 dist 产物文件 | 实测 126，与 `DIST_FILE_COUNT = 126` 一致，无需改常量；g359 套件通过 |

## 5. 已知限制：6 条结构性红线（负责人已确认放行）

受影响用例（共 6 例，`docs/host-test-environment.md` §7.2 表格所列同一批）：

| 文件 | 用例 |
| --- | --- |
| `g314-dsh-graph-cli.test.ts` | 判据 5（负向）、判据 4 |
| `g316-claim.test.ts` | 判据6：非工作区 ⇒ 非零退出 |
| `g317-submit.test.ts` | 判据4：Git 统计口径、判据7：非工作区 / 未初始化 / 只读看板 |
| `g637-stdio-mcp-autostart.test.ts` | ④ 未初始化工作区照常启动 |

**根因**：`_clean-sandbox.ts` 要求沙箱祖先链上无 `.dsh-graph`，而在 `.worktrees/` 下的工作树里，
`tmp/` 的祖先链**必然**包含主工作树根（其上有本项目正在使用的看板）。
删除家目录残留 `/home/miuzel/.dsh-graph` 后仍红——真正拦路的是**仓库根看板**，删不得。

**裁定**：负责人 2026-12-03 确认**按现状放行（方案 A）**。本版两次全集/日常门禁的失败集合与该裁定一致（everything 6 例、shakedown 4 例），无新增回归。

## 6. 发布产物与逐包判定（§4.0 多包按需发布）

判定命令见 [release-handbook.md](release-handbook.md) §4.0；与 v1.2.0 的 `out/*-1.2.0.tgz` 解包逐文件比较（比较时剔除 `package.json` 的 `version` 字段）：

| 包 | 判定 | 大小 (B) | 文件数 | sha256 |
| --- | --- | --- | --- | --- |
| `dsh-graph` | **发布** | 2347678 | 99 | `18ef92538044a76e498424310003748a47c45677131cac97e8cda2826189b53f` |
| `goal-graph-cli` | **发布** | 2253411 | 121 | `69b35ea376450fa8194ef628863bda7bb7a73946d8df799917ae940936595d50` |
| `goal-graph-service` | **发布** | 2191594 | 111 | `1112edf4aefea2ddbec372fb45b711143533723bb8f3c5323834f2dd93c2ceab` |
| `goal-graph-skills` | **发布** | 95089 | 14 | `126e3d7d70694817c6218ee9f37439a23c8e02e77bd6ef6636299843129f983f` |
| `goal-graph-mcp` | **发布** | 8608 | 7 | `519a22a2140d8137add0559d9ed0a4fab8ddeb60e01ef82611941836b4ae3ccd` |

**逐包发布依据**：
- `dsh-graph` / `goal-graph-cli` / `goal-graph-service`：core 改动 15 个文件（§3），并含客户端/静态资源更新（`cli`/`service` 本版补入 `lib/` 与 `diagrams/`）⇒ 必发
- `goal-graph-skills`：`skills/dsh-graph` 与 `skills/dsh-graph-supervisor` 的 SKILL 文案随主管指南/工具面更新，逐文件比较有实质差异 ⇒ 必发
- `goal-graph-mcp`：`lib/cli.mjs` 与 `lib/index.mjs` 更新默认工具面帮助口径（44/12 与 42/11），解包比较与 v1.2.0 有字节差异 ⇒ 必发

本版 **5 个包全部发布**，没有按需跳过的包。

## 7. 可复现性

- 发布源树：`v1.3.0` 候选集成分支（`v1.3.0-test`）上的 g-675 交付树；负责人完成人工 gate（review/delivered/tag/publish）后以 tag 所指提交为最终发布源
- 构建入口：`bash scripts/build.sh` → `node scripts/pack-packages.mjs --tarballs`
- 本清单所有 sha256 由 `out/SHA256SUMS.txt` 生成，`--check` 已校验五包版本统一 `1.3.0`
- registry 侧对账：建议与 v1.2.0 相同采用**直发 tarball**（手册 §4 步骤 4'），registry 不重打，可做字节级（sha1 + sha512）对账

## 8. 未验证项（如实）

- 原生 Windows：`954f7e11…` 包已于 2026-12-16 由负责人复跑 **PASS 21/0/1**（`win32/x64`，Node `v24.21.0`），T1 台账告警经仓库根 `--static-only .` 补跑 **8/0/0 PASS** 闭环；随后 README 平台状态行更新使 `dsh-graph` 包指纹变为 `18ef9253…`（仅差 `package/README.md` 文本），最终包待负责人复跑，见 [windows-gate-v1.3.0.md](windows-gate-v1.3.0.md)
- 原生 macOS：本版未跑 `win-smoke-test.mjs` / `platform-smoke-test.mjs`
- H3 真实派发（Windows 门禁）：按门禁口径显式跳过，不计作通过
- `g-672`（`request.archived` 的 `terminal(h)` 守卫加固）：明确留到下个版本
