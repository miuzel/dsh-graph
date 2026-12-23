# dsh-graph / goal-graph v1.7.0 发布清单

> v1.7.0 是 v1.6.0 之后的累积正式版。Linux/WSL2 的构建、类型检查、打包与无参全集门禁以 `v1.7.0-rel` 候选树（worktree `.worktrees/v1.7.0-rel`，代码候选提交 `a9137be`，本清单为后续文档提交）为准；命令与退出码逐条登记在本清单。**本清单只记录本地候选准备状态，尚未发布、未打 tag。**

## 1. 版本号与声明面一致性

- [x] 包清单真源：[dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.7.0"`、`name = "dsh-graph"`
- [x] 客户端常量：[dsh-graph-host/lib/client/constants.js](../dsh-graph-host/lib/client/constants.js) `PLUGIN_VERSION = "1.7.0"`
- [x] 构建产物 `dist/package.json` 随构建跟随为 `1.7.0`
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.7.0`，assets↔files 覆盖与 tarball 资产（`dsh-graph` / `goal-graph-cli` / `goal-graph-service`）全部就位
- [x] 根 [README.md](../README.md)、包内 [dsh-graph-host/README.md](../dsh-graph-host/README.md)（中英双语）、[CHANGELOG.md](../CHANGELOG.md) 全部对齐 `v1.7.0`
- [x] g352 会话内看板签名 fixture 已重冻：`source-commit = 3184d36`（含 `PLUGIN_VERSION = "1.7.0"` 的版本对齐提交），正文与 `content-sha256` 逐字节未变

## 2. 本版改动（v1.6.0 之后合入）

| 目标 / 改动 | 内容 |
| --- | --- |
| `g-734` | 依赖与 CI 工具升级（yaml、node types、esbuild、playwright、react、scanner actions） |
| `g-735` | About 浮层：标题栏版本与使用说明页签顶部共用同一版本/About 组件；含返工修复 `252ac45`（点外关闭判定把 portal 浮层本身算作内部，浮层内链接可点） |
| `g-737` | 版本规划规范：supervisor 指南补齐 backlog / version / standalone 语义与排期建议（中英对偶） |
| `g-739` | 工具表面审计修复：force 仅限人工授权通道、子代理拒绝负路径、claim 自动开维护、backlog 禁开发 |
| `g-740` | 隔离 worktree 环境预置（方案 B）：共享只读宿主栈 + 每 worktree 私有运行态 prep |
| `g-741` | 测试门禁去重：明确最终验收层级、绿证据复用条件、最小最终验收层 |
| `g-742` | 固化隔离 DSH 测试实例启动器（att-005 候选 `1e639ca`，独立评审 PASS 后纳入本候选；**非 npm 包内容**，见 §9） |
| 版本对齐 | 1.7.0 升版提交 `3184d36`、g352 fixture 重冻 `fc2e40d`（本次发布准备新增） |

> `g-731` 明确延后、未合入本候选；`g-743`（独立 bug）与 `g-744`（v1.8.0）留在规划，不随本版发布。

## 3. 平台状态（本版实测口径）

| 平台 | 本版状态 | 证据 |
| --- | --- | --- |
| Linux / WSL2 | ✅ 已实测通过 | 候选树构建、类型检查、打包与无参全集门禁全绿；见 §4、§5 |
| 原生 Windows | ✅ 已实测通过（最终发布包） | 负责人 2026-12-23 真机回传：`dsh-graph-1.7.0.tgz`（`sha256:65d27bca…`）T1–T5 **PASS 通过 21 / 失败 0 / 告警 1**（T3 生命周期 32 步；H 组合 5/6，H3 显式跳过）；T1 台账告警由仓库根 `--static-only .` 补跑 **8/0/0**（台账 95 项 / 315 处）闭环，见 [windows-gate-v1.7.0.md](windows-gate-v1.7.0.md) |
| 原生 macOS | ⚠️ **本版未验证** | 上一次 macOS 实测为 v1.0.0（2026-11-21），见 [platform-gate §7.14](platform-gate.md) |

> 发布红线（根 `AGENTS.md` §5）要求「每个版本在原生 Windows 完成 T1–T5」。本版最终发布包 `dsh-graph-1.7.0.tgz`（`sha256:65d27bca…`，含 g-735 返工修复）已由负责人完成原生 Windows T1–T5（PASS 21/0/1）并由仓库根台账补跑 8/0/0 闭环，见 [windows-gate-v1.7.0.md](windows-gate-v1.7.0.md)。

## 4. 构建与打包

在候选树 `.worktrees/v1.7.0-rel` 实跑，全部 exit 0：

- [x] `bash scripts/build.sh` → exit 0
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` → exit 0
- [x] `node --check dist/lib/client.js` → exit 0
- [x] `node scripts/pack-packages.mjs` → exit 0（组装 5 个包，版本 1.7.0）
- [x] `node scripts/pack-packages.mjs --tarballs` → exit 0（产出 `out/*.tgz` 与 `out/SHA256SUMS.txt`）
- [x] `node scripts/pack-packages.mjs --check` → exit 0

产物（`out/SHA256SUMS.txt` 真源，候选树 `.worktrees/v1.7.0-rel/out/`）：

| 包 | 文件 | sha256 | bytes | files |
| --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.7.0.tgz` | `65d27bca4cb3396a87baa26e4306b580d907ea51848b50821b39a390a1026dcf` | 2617779 | 120 |
| `goal-graph-cli` | `goal-graph-cli-1.7.0.tgz` | `098d7865e3c057d0b9ab91065b73fd90715b4b8a087bc306459c7eee37e3471d` | 2497083 | 139 |
| `goal-graph-service` | `goal-graph-service-1.7.0.tgz` | `8b5246e4cb6c73ad8d7314ef3ba1d773af79b9b2296fd235f0fcbaceddab47ac` | 2434619 | 129 |
| `goal-graph-skills` | `goal-graph-skills-1.7.0.tgz` | `d131528a585c14b1f91724c9e3ce3820fcc148172846ebf686da143d09ede453` | 120324 | 14 |
| `goal-graph-mcp` | `goal-graph-mcp-1.7.0.tgz` | `4b45810fac298be94e3ade4ce31f17e2aa49cb738cd9bb263657fce447535ed1` | 8692 | 7 |

内容核对（`dsh-graph-1.7.0.tgz`）：`package/package.json` `version = 1.7.0`；`package/lib/client.js` `PLUGIN_VERSION = "1.7.0"`；120 个文件；不含 `scripts/`（g-742 启动器不在包内，见 §9）。现有 alpha 包 `.worktrees/v1.7.0-test/out/dsh-graph-1.7.0-alpha.tgz`（sha256 `beca3f19…`）未被覆盖。

## 5. 门禁

- [x] 无参 `node scripts/run-tests.mjs`（everything 全集）：`tests=4421 pass=4421 fail=0 skipped=0 cancelled=0 todo=0 exit=0`（候选提交 `a9137be`，日志 `tmp/everything-gate.log`）
- [x] `node scripts/run-tests.mjs core/tests/client.test.ts core/tests/g481-help-modal.test.ts core/tests/g352-narrow-width.test.ts`：235 / 235 pass，exit 0
- [x] 隔离安装 smoke（g-742 启动器，`out/dsh-graph-1.7.0.tgz`）：preflight 通过 → start（宿主 0.2.3-alpha.3，实际加载 `dsh-graph@1.7.0`）→ verify `problems=[]`、credential `dstMode=600` → stop 释放端口
- [x] 原生 Windows T1–T5：最终包 PASS 21/0/1，仓库根台账补跑 8/0/0 闭环（2026-12-23）

## 6. 逐包发布判定（对比上一发布版本）

按 `docs/release-handbook.md` §4.0 步骤 ④（下载上一发布版本 1.6.0 tarball，解包后剔除 `package.json` 的 `version` 字段 `diff -rq`）实跑判定（`npm view <pkg> dist-tags` 五包 latest 均为 1.6.0）：

| 包 | 与 1.6.0 内容 diff（剔除 version） | 判定 |
| --- | --- | --- |
| `dsh-graph` | 11 个文件差异（core/ops.js、core/decisions.js、index.js、lib/client.js、lib/server-i18n.js、prompts 6 份） | **发布 1.7.0** |
| `goal-graph-cli` | 10 个文件差异（core/ops.js、core/decisions.js、lib/client.js、lib/standalone.js、prompts 6 份） | **发布 1.7.0** |
| `goal-graph-service` | 10 个文件差异（core/ops.js、core/decisions.js、lib/client.js、lib/standalone.js、prompts 6 份） | **发布 1.7.0** |
| `goal-graph-skills` | 3 个文件差异（supervisor SKILL.md / .zh.md / .en.md） | **发布 1.7.0** |
| `goal-graph-mcp` | 仅 `package.json` 的 version 不同，其余内容逐字节相同 | **跳过（不发布，留在 1.6.0）** |

跳过的包：`goal-graph-mcp`（当前线上版本号 1.6.0）。其 tarball 在 `out/` 中为 1.7.0 版本号，但按手册 §4.0 规定**不发布**；发布后 `npm view goal-graph-mcp version` 仍为 1.6.0 属预期行为。

## 7. 人工 gate 与发布步骤（待负责人执行）

- [ ] review verdict / `delivered`（v1.7.0 相关目标仍为 `review`，未自行置 delivered）
- [ ] git 合并 `main` 并打 tag `v1.7.0`（按手册由负责人执行）
- [ ] `npm login --registry=https://registry.npmjs.org` 并确认 `npm whoami`
- [ ] 依次 `npm publish` 四个包（`dsh-graph` / `goal-graph-cli` / `goal-graph-service` / `goal-graph-skills`；`goal-graph-mcp` 跳过，见 §6）
- [ ] 发布后 `npm view` 核对版本/内容；`gh release create v1.7.0` 使用 release notes
- [x] 原生 Windows T1–T5 结果回填（见 §3，[windows-gate-v1.7.0.md](windows-gate-v1.7.0.md)）

## 8. 复跑环境

- 候选树：`.worktrees/v1.7.0-rel`（`node_modules` 为从 `.worktrees/v1.7.0-test` 拷贝的实体目录，禁止运行 pnpm；只用 `bash scripts/build.sh` 与 `./node_modules/.bin/*`）
- 共享只读宿主栈：主树 `tmp/host-stack/<profile>`（测试自动发现）
- 全部日志位于候选树 `tmp/`（不提交）

## 9. g-742 是否属于 npm 包内容

- **否**。g-742 交付物为 `scripts/isolated-dsh-instance.mjs` 与 `docs/isolated-ab-instance.md`，只在仓库侧存在（合入候选分支 `v1.7.0-rel`，提交 `c23be54` 合并 `1e639ca`）；`pack-packages.mjs` 的打包 entries 只取 `dist/` 的 `index.js` / `lib/client.js` / `lib/server-i18n.js` 与资产，不含 `scripts/`，`dsh-graph-1.7.0.tgz` 内无该文件。
- 评审状态：g-742 目标仍为 `review`（未 delivered），rev-att-005-01 结论 PASS、BLOCK 清单为空；纳入的是已评审通过的候选，未改动其代码。
