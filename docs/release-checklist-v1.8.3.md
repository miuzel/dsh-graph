# dsh-graph / goal-graph v1.8.3 发布清单

> v1.8.3 是 v1.8.2 之后的补丁版本，只包含评估型零改动交付不被归档门禁误挡的修复（g-768）。候选树 `.worktrees/g-769-att-01`，基线为集成分支 `v1.8.3-test` 的 `6edb4fa`；本清单只记录本地候选与发布前核对状态，**尚未执行任何发布动作**（不 merge、不 push/tag、不 npm publish）。

## 1. 版本号与声明面一致性

- [x] [dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.8.3"`；`engines.dsh` 与 peer 声明保持 `>=0.3.0-0 <0.5.0-0`（本版未改支持范围）
- [x] `dsh-graph-host/lib/client/constants.js` 的 `PLUGIN_VERSION = "1.8.3"`
- [x] 构建生成物 `dist/package.json` 的 `version = "1.8.3"`
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.8.3`，assets↔files 覆盖与 tarball 资产全部就位
- [x] 根 README（`当前版本 v1.8.3`）、`dsh-graph-host/README.md`（中英文 `v1.8.3`）、`CHANGELOG.md` 新增 `## v1.8.3 — 2026-12-29`（3 条要点），`g371-changelog-guard` 快照同步登记
- [x] g352 会话内看板签名 fixture 重冻：`source-commit = 7921761`（含 `PLUGIN_VERSION = "1.8.3"` 的版本对齐提交），`source-sha256` 由 `06a38fa2…` 更新为 `84a714a721d6d8157d7a7a5c4400ef0a4b775dabfe4f01ec76cb4800882d076b`，`content-sha256 = 53988f0053f23c7601f8e5c099f8f0439b0989a5908e91343b0d839cc43a034f` 与正文逐字节未变（`G352_SIG_DUMP=1 G352_SIG_ACK=1` 重冻后 diff 仅 `source-commit` / `source-sha256` 两行）
- [x] 既有版本守卫（g-643 / g-371 / g-352）通过；本版未新增或削弱测试

## 2. 本版改动

- 评估型零改动交付不再被归档门禁误挡（g-768）：`delivery_mode: assessment` 显式声明时，候选与基线相同不记 `candidate_binding` 缺项；未声明评估模式的零改动交付仍被拒绝并给出缺项原因；非法/未知取值拒绝（fail-closed）；`git.worktree` 相对路径与绝对路径对账规范化。

## 3. 平台状态

| 平台 | 本版状态 | 证据 |
| --- | --- | --- |
| Linux / WSL2 | ✅ 已实测 | 构建、类型检查、打包、无参全集 `everything` 通过；见 §4、§5 |
| 原生 Windows | ✅ **已实测通过** | 最终发布候选 `dsh-graph-1.8.3.tgz`（sha256 `1ca72b3b…d808`，2737165 B）在原生 `win32/x64`、Node `v24.21.0` 上跑 `scripts/win-smoke-test.mjs`：DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两轮均 **PASS 通过 21 / 失败 0 / 告警 1**，T3 生命周期 32 步，H 组合 5/6（H3 显式 SKIP）；唯一 T1 台账告警由候选树 `--static-only .` 补跑 8/0/0（台账 120 项/371 处）闭环；详见 [windows-gate-v1.8.3.md](windows-gate-v1.8.3.md) |
| 原生 macOS | ⚠️ 本版未验证 | 上一次 macOS 实测为 v1.0.0，2026-11-21 |

> Windows 已用最终发布候选 tarball 在原生 Windows 实跑通过（见 [windows-gate-v1.8.3.md](windows-gate-v1.8.3.md)）；发布/合并/打 tag/push 与 npm 发布仍是人工 gate（见 §8）。

## 4. 构建与打包

- [x] `bash scripts/build.sh` 通过（`dist/` 原子发布）
- [x] `node --check dist/lib/client.js` 通过
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` 通过
- [x] `node scripts/pack-packages.mjs` 通过（5 个包组装为 `1.8.3`）
- [x] `node scripts/pack-packages.mjs --tarballs` 通过，生成 `out/*.tgz` 与 `out/SHA256SUMS.txt`
- [x] `node scripts/pack-packages.mjs --check` 通过
- [x] 第二份独立副本（`git archive HEAD` 解到 `tmp/repro/`）重新 `bash scripts/build.sh` → `pack-packages.mjs` → `--tarballs`，五个 tarball sha256 与 §7 逐字一致（确定性复现）
- [x] `out/dsh-graph-1.8.3.tgz` 解包核对：`dist/core/ops.js` 含 `delivery_mode` 12 处，包内 `package.json` 为 `1.8.3`，`lib/client.js` 为 `PLUGIN_VERSION = "1.8.3"`
- [x] 旧包与既有证据未覆盖：本候选只写入自身 `out/`；1.8.2 产物不入库，本次用 `git archive v1.8.2` 在 `tmp/v182/` 重建并确认 sha256 与 `release-checklist-v1.8.2.md` 记录逐字一致

## 5. 测试与门禁记录

- [x] 无参 `node scripts/run-tests.mjs`（everything 全集，`TMPDIR=/var/tmp/dsh-g769-full`）：`tests=4562 pass=4562 fail=0 skipped=0 cancelled=0 todo=0 exit=0`（`ms=128285`）
- [x] 受影响定向守卫：`g371-changelog-guard` + `g643-version-consistency` 5 通过；`g352-narrow-width` 64 通过
- [x] 上述命令均在隔离候选树执行；未运行 `pnpm`

> 注：`TMPDIR` 设在仓库 `tmp/` 内时 `g-681` / `g-740` / `g-757` 等干净沙箱用例会因祖先链命中 `.dsh-graph` / `.git` 按设计 fail-closed；全集用仓库外 `TMPDIR=/var/tmp/...` 运行，与 v1.8.2 同口径。

## 6. 逐包发布判定（对比上一发布产物）

方法：以 `git archive v1.8.2` 在 `tmp/v182/` 重建 1.8.2 产物（五个 tarball sha256 与 `release-checklist-v1.8.2.md` 记录逐字一致），与本候选 `out/*.tgz` 解包，剔除 `package.json` 的 `version` 字段后 `diff -rq`。`dsh-graph` 的上一已发布产物为 1.8.2；其余四包上一已发布产物为 1.8.2（`goal-graph-mcp` 在 1.8.2 被跳过，线上仍为 1.8.0）。

| 包 | 上一下载基线 → 1.8.3 产物差异 | 结论 | 当前线上版本 |
| --- | --- | --- | --- |
| `dsh-graph` | 6 项差异（`core/domain/lifecycle.js`、`core/domain/report.js`、`core/ops.js`、`index.js`、`lib/client.js`、`lib/server-i18n.js`） | **本版发布** | 1.8.2 |
| `goal-graph-cli` | 4 项差异（`core/domain/lifecycle.js`、`core/domain/report.js`、`core/ops.js`、`lib/client.js`） | **本版发布** | 1.8.2 |
| `goal-graph-service` | 4 项差异（`core/domain/lifecycle.js`、`core/domain/report.js`、`core/ops.js`、`lib/client.js`） | **本版发布** | 1.8.2 |
| `goal-graph-skills` | 无实质差异（剔除 `version` 后逐字节相同） | **跳过** | 1.8.2 |
| `goal-graph-mcp` | 无实质差异（剔除 `version` 后逐字节相同） | **跳过** | 1.8.0（1.8.2 已跳过） |

本次跳过包：`goal-graph-skills`、`goal-graph-mcp`（内容与上一发布产物相同，按产物判定规则不发）。

## 7. 发布产物

| 包 | 文件 | sha256 | sha1 | bytes | files | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.8.3.tgz` | `1ca72b3bd783f7639b9d120ef1a52e8651d638187d0c876155e8c1e02915d808` | `855bc28b2e822067e31568334c95ad9871489b6e` | 2737165 | 142 | 发布候选 |
| `goal-graph-cli` | `goal-graph-cli-1.8.3.tgz` | `d8b9ac9c70e8acfb359660678b88e14bd1bb0803fdfd8f0817d49ee383b11f31` | `9b1a6e49045e8ef94be331e78429426e2ceedb91` | 2589018 | 159 | 发布候选 |
| `goal-graph-service` | `goal-graph-service-1.8.3.tgz` | `ce518523ab369c28fbc61a82fea2f146de2715c92964ab10c42213d12b75e56c` | `67b5e57c4aab10b36694f42d46af0c864f9ed526` | 2521249 | 148 | 发布候选 |
| `goal-graph-skills` | `goal-graph-skills-1.8.3.tgz` | `c6e08f2bc97f09ddae832655283d011a253decb3038c4a7802f311f40080dd50` | `7fab6ed0f2d027a33f9617c79300a27cae2002a3` | 130489 | 14 | 跳过（不发布） |
| `goal-graph-mcp` | `goal-graph-mcp-1.8.3.tgz` | `190ef0a9c7505a76f88b074769ccb86321695414af3b61e432738581271e9b15` | `2e70f8dca82df908cd0977001a46df935ff78883` | 8756 | 7 | 跳过（不发布） |

本候选 `out/` 保留了五个 tarball 与 `out/SHA256SUMS.txt`（含跳过包的本地候选产物，仅为可复现核对；发布范围见上表）。

## 8. 未验证项与人工 gate（待负责人）

- [x] 原生 Windows 真机 T1–T5（DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两轮 21/0/1 PASS，台账补跑 8/0/0；见 [windows-gate-v1.8.3.md](windows-gate-v1.8.3.md)）
- [ ] 原生 macOS 未验证
- [ ] 发布提交合并到 `main`、打 annotated tag `v1.8.3` 并 push（由负责人执行）
- [ ] `npm publish` 三个变更包 `dsh-graph` / `goal-graph-cli` / `goal-graph-service`（由负责人执行；跳过 `goal-graph-skills`、`goal-graph-mcp`）
- [ ] GitHub release `v1.8.3` 正文取自 [release-notes-v1.8.3.md](release-notes-v1.8.3.md)
