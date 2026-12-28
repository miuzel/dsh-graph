# dsh-graph / goal-graph v1.8.2 发布清单

> v1.8.2 是 v1.8.1 之后的正式发布候选，包含并发准入、看板真实执行状态、判据修订追溯、关照独立存储、多会话协作与 DSH `0.4.0-rc.1` 适配。候选树 `.worktrees/g-764-att-01`，代码候选提交 `01d35e9`；本清单只记录本地候选与发布前核对状态，**尚未执行任何发布动作**（不 merge、不 push/tag、不 npm publish）。

## 1. 版本号与声明面一致性

- [x] [dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.8.2"`；`engines.dsh` 与 peer 声明保持 `>=0.3.0-0 <0.5.0-0`（本版未改支持范围）
- [x] `dsh-graph-host/lib/client/constants.js` 的 `PLUGIN_VERSION = "1.8.2"`
- [x] 构建生成物 `dist/package.json` 的 `version = "1.8.2"`
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.8.2`，assets↔files 覆盖与 tarball 资产全部就位
- [x] 根 README、`dsh-graph-host/README.md`（中英文）、CHANGELOG 对齐 `v1.8.2`；CHANGELOG 新增 `## v1.8.2 — 2026-12-28`（5 条要点），`g371-changelog-guard` 快照同步登记
- [x] g352 会话内看板签名 fixture 重冻：`source-commit = 2d40d73`（含 `PLUGIN_VERSION = "1.8.2"` 的版本对齐提交），`source-sha256` 随 constants 更新，正文与 `content-sha256 = 53988f0053f23c7601f8e5c099f8f0439b0989a5908e91343b0d839cc43a034f` 逐字节未变
- [x] 既有版本守卫（g-643 / g-371 / g-352）通过；本版未新增或削弱测试

## 2. 本版改动

- 共享工作目录并发准入（g-748）：同一物理目录存在活跃写入 attempt 时拒绝冲突派发并回传已有标识，独立 worktree 仍可并行。
- 看板/裁决中心区分工作流状态与宿主执行事实，陈旧 review 不混入当前版本队列（g-751）；未进入 review 时给出只读下一步提示（g-753）。
- 判据正式修订可追溯，仅适用于旧判据的凭证/复用失效（g-752）。
- 关照状态独立存储并提供迁移工具，旧事件保持可读（g-759）。
- 同 workspace 其他会话可读取看板并创建 backlog 目标（g-762）；DSH `0.4.0-rc.1` 纳入宿主验证并适配（g-766）；宿主兼容声明收敛为单一真源（g-763）；`core/ops.ts` 按域拆分为模块（g-746，公开导出与行为不变）。

## 3. 平台状态

| 平台 | 本版状态 | 证据 |
| --- | --- | --- |
| Linux / WSL2 | ✅ 已实测 | 构建、类型检查、打包、无参全集 `everything` 通过；见 §4、§5 |
| 原生 Windows | ✅ 已实测 | 最终 `dsh-graph-1.8.2.tgz` 在 `win32/x64`、Node `v24.21.0` 上分别对 DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 跑 T1–T5：均 `PASS 通过 21 / 失败 0 / 告警 1`（T3 生命周期 32 步、H 组合 5/6、H3 显式 SKIP）；唯一告警为 tarball 模式 T1 台账层，已由候选树 `--static-only .` 补跑 `8/0/0` 闭环（台账 120 项 / 371 处）。详见 [windows-gate-v1.8.2.md](windows-gate-v1.8.2.md) |
| 原生 macOS | ⚠️ 本版未验证 | 上一次 macOS 实测为 v1.0.0，2026-11-21 |

> Windows T1–T5 已由主管在原生 Windows 对最终候选 tarball 补跑并留档；macOS 仍未验证，发布/合并/打 tag/push 与 npm 发布仍是人工 gate（见 §8）。

## 4. 构建与打包

- [x] `bash scripts/build.sh` 通过（`dist/` 原子发布）
- [x] `node --check dist/lib/client.js` 通过
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` 通过
- [x] `node scripts/pack-packages.mjs` 通过（5 个包组装为 `1.8.2`）
- [x] `node scripts/pack-packages.mjs --tarballs` 通过，生成 `out/*.tgz` 与 `out/SHA256SUMS.txt`
- [x] `node scripts/pack-packages.mjs --check` 通过
- [x] 连续两次构建 / 打包后五个 tarball sha256 完全一致（确定性复现）
- [x] 旧包与既有证据未覆盖：1.8.0 / 1.8.1 产物保留在各自发布 worktree 的 `out/`，本候选只写入自身 `out/`

## 5. 测试与门禁记录

- [x] 无参 `node scripts/run-tests.mjs`（everything 全集，`TMPDIR=/var/tmp/dsh-g764-full`）：`tests=4551 pass=4551 fail=0 skipped=0 cancelled=0 todo=0 exit=0`
- [x] 受影响定向守卫：`g352-narrow-width` 64 通过；`g371-changelog-guard` + `g643-version-consistency` 5 通过
- [x] 上述命令均在隔离候选树执行；未运行 `pnpm`

## 6. 逐包发布判定（对比上一发布产物）

方法：取上一已发布版本的 tarball 与本候选 `out/*.tgz` 解包，剔除 `package.json` 的 `version` 字段后做 `diff -rq`。`dsh-graph` 的上一已发布产物为 1.8.1；其余四包上一已发布产物为 1.8.0（v1.8.1 只发布了 `dsh-graph`）。

| 包 | 上一下载基线 → 1.8.2 产物差异 | 结论 | 当前线上版本 |
| --- | --- | --- | --- |
| `dsh-graph` | 32 项差异（新增 `cards` / `care-store` / `host-execution` 等模块，`decisions` / `delta` / `ops` / `index.js` / `lib/client.js` / prompts / INSTALL 等改动） | **本版发布** | 1.8.1 |
| `goal-graph-cli` | 29 项差异（新增 `cli/care-migrate.js` 等，`args` / `main` / 核心模块 / prompts 改动） | **本版发布** | 1.8.0 |
| `goal-graph-service` | 28 项差异（新增核心模块，`write-commands` / `lib/client.js` / prompts / INSTALL 改动） | **本版发布** | 1.8.0 |
| `goal-graph-skills` | 3 个文件差异（`skills/dsh-graph-supervisor/SKILL.md`、`SKILL.zh.md`、`SKILL.en.md`） | **本版发布** | 1.8.0 |
| `goal-graph-mcp` | 无实质差异（剔除 `version` 后逐字节相同） | **跳过** | 1.8.0 |

本次跳过包：`goal-graph-mcp`（线上 1.8.0；内容与上一发布产物相同，按产物判定规则不发）。

## 7. 发布产物

| 包 | 文件 | sha256 | sha1 | bytes | files | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.8.2.tgz` | `72ddd1bc46ba9a319796d25e80e7aff2ce1bdbcfa8dedd12d47cb3448bfe3bf0` | `4e3ad74be9d263399050dcdfbe58038e0ec84bb5` | 2735285 | 142 | 发布候选 |
| `goal-graph-cli` | `goal-graph-cli-1.8.2.tgz` | `e51e582fdfcade0c2c130080f328f337154cb18205e55a35f8935c8c719f5ca3` | `c01675afce3a30266b93b460092218bbba84360a` | 2587828 | 159 | 发布候选 |
| `goal-graph-service` | `goal-graph-service-1.8.2.tgz` | `554b3e352087c939364e4f60319a05360d501ea1d4286b3e23d2c3f88da3f4cd` | `c2950835348181f2543806809a83f354b052a4d3` | 2520063 | 148 | 发布候选 |
| `goal-graph-skills` | `goal-graph-skills-1.8.2.tgz` | `7523f63d33822e2cc26a1821ef834681326d46a46d8fb02fab762d0b7028054d` | `a294e311fb0d3d5abd2c8c1211326d09f921fdc1` | 130489 | 14 | 发布候选 |
| `goal-graph-mcp` | `goal-graph-mcp-1.8.2.tgz` | `9ff60dd1f0d28cb5ea7ea671cabd62b82f054b1f740ef841c0834b8d63d3458e` | `e0da9bdd87a09a5809c16c616a5537cdd56a1d56` | 8756 | 7 | 跳过（不发布） |

本候选 `out/` 保留了五个 tarball 与 `out/SHA256SUMS.txt`（含跳过包的本地候选产物，仅为可复现核对；发布范围见上表）。

跨工作树复现核对（2026-12-28）：在第二独立工作树（detached `fc76094`，`.worktrees/release-v1.8.2-verify`）重新 `bash scripts/build.sh` → `pack-packages.mjs` → `--tarballs`，五个 tarball sha256 与上表逐字一致（核对后已移除该临时工作树）。

## 8. 未验证项与人工 gate（待负责人）

- [x] 原生 Windows 真机 T1–T5（最终 1.8.2 候选 tarball）已执行：DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两轮均 `21/0/1 PASS`，T3 生命周期 32 步，H 组合 5/6（H3 SKIP）；T1 台账告警由候选树 `--static-only .` 补跑 `8/0/0`（120 项 / 371 处）闭环；证据见 [windows-gate-v1.8.2.md](windows-gate-v1.8.2.md)
- [ ] 原生 macOS 未验证
- [ ] 发布提交合并到 `main`、打 annotated tag `v1.8.2` 并 push（由负责人执行）
- [ ] `npm publish` 四个变更包（由负责人执行；跳过 `goal-graph-mcp`）
- [ ] GitHub release `v1.8.2` 正文取自 [release-notes-v1.8.2.md](release-notes-v1.8.2.md)
