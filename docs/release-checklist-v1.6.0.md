# dsh-graph / goal-graph v1.6.0 发布清单

> v1.6.0 是 v1.3.1 之后的累积正式版：包含 v1.4.0 / v1.5.0 / v1.6.0 的协作、提示词减负、证据链、工具面与平台修复。Linux/WSL2 的构建、类型检查、打包与无参全集门禁以 `v1.6.0-test` 候选树（worktree `.worktrees/v1.6.0-test`，HEAD `b2eb5aa` + 文档提交）为准；命令与退出码逐条登记在本清单。

## 1. 版本号与声明面一致性

- [x] 包清单真源：[dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.6.0"`、`name = "dsh-graph"`
- [x] 客户端常量：[dsh-graph-host/lib/client/constants.js](../dsh-graph-host/lib/client/constants.js) `PLUGIN_VERSION = "1.6.0"`
- [x] 构建产物 `dist/package.json` 随构建跟随为 `1.6.0`
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.6.0`，assets↔files 覆盖与 tarball 资产（`dsh-graph` / `goal-graph-cli` / `goal-graph-service`）全部就位
- [x] 根 [README.md](../README.md)、包内 [dsh-graph-host/README.md](../dsh-graph-host/README.md)（中英双语）、[CHANGELOG.md](../CHANGELOG.md) 全部对齐 `v1.6.0`
- [x] g352 会话内看板签名 fixture 已重冻：`source-commit = 6f9d1b8`（含 `PLUGIN_VERSION = "1.6.0"` 的版本对齐提交），正文与 `content-sha256` 逐字节未变

## 2. 本版改动（v1.3.1 之后合入）

| 目标 / 改动 | 内容 |
| --- | --- |
| `g-692`–`g-696`、`g-721` | 结果报文三段化、执行生命周期自动维护、结果归档状态机、评审消费统一证据、证据来源与历史绑定修正 |
| `g-697`–`g-703` | Activity / Progress / Health 三概念观测；长任务关照改异常驱动；主管增量视图；统一用户决策中心；版本级批量协作；会话身份分层工具面；30 目标认知成本验证 |
| `g-704`–`g-720`、`g-724` | 执行提示词去重/去解释与按任务裁剪；历史与返工上下文分层；状态汇报与 Handoff 收敛；治理守卫与验证改进 |
| `g-723` | 纸条功能作为工作区配置模块可关闭；后续默认关闭（`modules.request_notes: true` 启用，已有数据保留） |
| `g-725` | 看板 backlog 泳道接入标签筛选 |
| `g-726`–`g-728` | 执行提示词减负 P1；alpha.2 返工与边界补丁（跨游标、过期绑定、runtimeState、持续未知） |
| `g-729` | 主管维护通道：按需临时开启/撤去 7 个维护工具，子代理始终不可见 |
| `g-730` | 读取路径性能：事件流解析复用、目标文件透传、去重扫描、git HEAD 缓存、care 单读 |
| `g-732` | 元数据文件与版本详情的「打开」改用 DSH 内置右侧栏预览 |
| `g-733` | 补齐只读缓存指纹的 OS 台账登记，恢复 full 与平台自检全绿（无测试移出） |

> 另有集成分支上的主题修复与治理提交（`g-677`、`g-683`、`g-686`、`g-693`、`g-695`、`g-696` 等）随本版发布。

## 3. 平台状态（本版实测口径）

| 平台 | 本版状态 | 证据 |
| --- | --- | --- |
| Linux / WSL2 | ✅ 已实测通过 | 候选树构建、类型检查、打包与无参全集门禁全绿；见 §4、§5 |
| 原生 Windows | ✅ 已实测通过（最终发布包） | 负责人 2026-12-21 真机回传：`dsh-graph-1.6.0.tgz`（`sha256:b6a44e71…`）T1–T5 **PASS 通过 21 / 失败 0 / 告警 1**，T3 生命周期 32 步，H 组合 5/6（H3 显式跳过）；T1 台账告警由仓库根 `--static-only .` 补跑 **8/0/0**（台账 95 项 / 315 处）闭环。预发布包 `1.6.0-alpha.5` 先验同结果；详见 [windows-gate-v1.6.0.md](windows-gate-v1.6.0.md) |
| 原生 macOS | ⚠️ **本版未验证** | 上一次 macOS 实测为 v1.0.0（2026-11-21），见 [platform-gate §7.14](platform-gate.md) |

> 发布红线（根 `AGENTS.md` §5）要求「每个版本在原生 Windows 完成 T1–T5」。本清单如实登记：最终发布包 `dsh-graph-1.6.0.tgz` 已由负责人完成原生 Windows T1–T5（PASS 21/0/1）并由仓库根台账补跑 8/0/0 闭环；预发布包 `1.6.0-alpha.5` 先验实测同结果，最终包与它仅版本标识两处差异（`package.json` version 与 `lib/client.js` 的 `PLUGIN_VERSION`），留存于 [windows-gate-v1.6.0.md](windows-gate-v1.6.0.md)。

## 4. 构建与打包

在候选树 `.worktrees/v1.6.0-test` 实跑，全部 exit 0：

- [x] `bash scripts/build.sh` → exit 0
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` → exit 0
- [x] `node --check dist/lib/client.js` → exit 0
- [x] `node scripts/pack-packages.mjs` → exit 0（组装 5 个包，版本 1.6.0）
- [x] `node scripts/pack-packages.mjs --tarballs` → exit 0（产出 `out/*.tgz` 与 `out/SHA256SUMS.txt`）
- [x] `node scripts/pack-packages.mjs --check` → exit 0

产物（`out/SHA256SUMS.txt` 真源）：

| 包 | 文件 | sha256 | bytes | files |
| --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.6.0.tgz` | `b6a44e71e94dd28eaae7e2bc1a03f308e033f1d15dbaffd3fd9bf735b1493317` | 2606720 | 120 |
| `goal-graph-cli` | `goal-graph-cli-1.6.0.tgz` | `d4eb743179dc1ec7f0e387a57e74b1a4ae34c9ef75690c915e6d8d834f45db58` | 2478585 | 139 |
| `goal-graph-service` | `goal-graph-service-1.6.0.tgz` | `38f750a0ed48d00aec0bb2e6ab98f33fda59735f259476c6ab5f4cbbcb596514` | 2416016 | 129 |
| `goal-graph-skills` | `goal-graph-skills-1.6.0.tgz` | `ce066b9c565c5fc63077af56e3274b4a84a7c216bb30b4d80869a37289a99d1b` | 113969 | 14 |
| `goal-graph-mcp` | `goal-graph-mcp-1.6.0.tgz` | `535b9e5e6b5b4b1d80f33e8f42e0210610625c79d906d547b88dd3908fbfd69c` | 8692 | 7 |

## 5. 门禁

- [x] 无参 `node scripts/run-tests.mjs`（everything 全集）：`tests=4409 pass=4409 fail=0 skipped=0 cancelled=0 todo=0 exit=0`（候选提交 `b2eb5aa`）
- [x] `node scripts/run-tests.mjs core/tests/g352-narrow-width.test.ts core/tests/g371-changelog-guard.test.ts core/tests/g428-win-os-ledger.test.ts`：78 / 78 pass，exit 0
- [x] `node scripts/win-smoke-test.mjs --static-only .`（仓库根台账核对）：PASS 通过 8 / 失败 0 / 告警 0；台账 95 项 / 315 处 / 忽略 0 行
- [x] 完整契约：计数自洽、事件/汇总交叉校验、退出码 0，无跳过/取消/todo

## 6. 逐包发布判定（对比上一发布版本）

命令：`npm view <pkg> dist-tags` + 下载上一发布版本 tarball，解包后剔除 `package.json` 的 `version` 字段比较 `diff -rq`（依据 `docs/release-handbook.md` §4.0 步骤 ④）。

| 包 | 上一发布版本 | 剔除 version 后差异 | 判定 |
| --- | --- | --- | --- |
| `dsh-graph` | 1.3.1 | 61 处 | **发布** |
| `goal-graph-cli` | 1.3.1 | 62 处 | **发布** |
| `goal-graph-service` | 1.3.1 | 60 处 | **发布** |
| `goal-graph-skills` | 1.3.0 | 8 处 | **发布** |
| `goal-graph-mcp` | 1.3.0 | 2 处 | **发布** |

本版 **5 个包全部发布**，没有按需跳过的包。

## 7. 人工 gate 与发布步骤（待负责人执行）

- [x] **最终包 Windows 真机门禁**：`dsh-graph-1.6.0.tgz`（`sha256:b6a44e71e94dd28eaae7e2bc1a03f308e033f1d15dbaffd3fd9bf735b1493317`）原生 Windows PASS 通过 21 / 失败 0 / 告警 1（2026-12-21 负责人回传）；T3 32 步、H 5/6；T1 告警由仓库根 `--static-only .` 补跑 8/0/0（台账 95 项 / 315 处）闭环，详见 [windows-gate-v1.6.0.md](windows-gate-v1.6.0.md)
- [ ] review verdict / `delivered`（g-733 仍为 `review`，未自行置 delivered）
- [ ] git 合并 `main` 并打 tag `v1.6.0`（按手册由负责人执行）
- [ ] `npm login --registry=https://registry.npmjs.org` 并确认 `npm whoami`
- [ ] 依次 `npm publish` 五个包（见交付给负责人的命令）
- [ ] 发布后 `npm view` 核对版本/内容；`gh release create v1.6.0` 使用 [release-notes-v1.6.0.md](release-notes-v1.6.0.md)

## 8. 复跑环境

- 候选树：`.worktrees/v1.6.0-test`（`node_modules -> ../../node_modules`，禁止运行 pnpm；只用 `bash scripts/build.sh` 与 `./node_modules/.bin/*`）
- `NODE_PATH` 含主树 `node_modules` 与私有 `build-deps`；`DSH_GRAPH_HOST_STACK_DIR` 指向现有私有宿主栈；npm 缓存/日志落候选树 `tmp/npm-cache`、`tmp/npm-logs`（避免 `~/.npm` 只读）
- 全部日志位于候选树 `tmp/release-*.log`（不提交）
