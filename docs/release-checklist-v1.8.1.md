# dsh-graph / goal-graph v1.8.1 发布清单

> v1.8.1 是 v1.8.0 的 DSH 预发布宿主安装兼容补丁。候选树 `.worktrees/g-762-att-01`，代码候选提交 `292e568`；本清单记录本地候选与发布前核对状态。

## 1. 版本号与声明面一致性

- [x] [dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.8.1"`；`engines.dsh` 与 peer 均为 `>=0.3.0-0 <0.5.0-0`
- [x] `dsh-graph-host/lib/client/constants.js` 的 `PLUGIN_VERSION = "1.8.1"`
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.8.1`，assets↔files 覆盖与 tarball 资产全部就位
- [x] 根 README、包内 README、CHANGELOG、兼容文档与发布说明对齐 `v1.8.1`；CHANGELOG 新增 `## v1.8.1 — 2026-12-26`（1 条要点）
- [x] 宿主兼容与发布守卫（g-466 / g-627 / g-647 / g-677 等）已随声明面同步，`g627` 宿主下限硬钉更新为 `0.3.0-0`，`docs/host-compat-v0.25.0.md` 的「最低 DSH」同步为 `0.3.0-0`
- [x] g352 会话内看板签名 fixture 已重冻：`source-commit = 7a80e69`（含 `PLUGIN_VERSION = "1.8.1"` 的版本对齐提交），正文与 `content-sha256` 逐字节未变

## 2. 本版改动

- `engines.dsh` / peer 宿主兼容范围由 `>=0.3.0 <0.5.0-0` 调整为 `>=0.3.0-0 <0.5.0-0`，使 DSH `0.3.0-rc.4` / `0.3.0-rc.5` 等 0.3.0 预发布直接满足声明，安装时不再触发不兼容拦截；`0.5.0` 整线仍被排除。
- 版本号与相关文案、图示、兼容守卫同步升至 1.8.1。

## 3. 平台状态

| 平台 | 本版状态 | 证据 |
| --- | --- | --- |
| Linux / WSL2 | ✅ 已实测 | 构建、打包、无参全集 `everything` 与隔离真实 DSH 安装；见 §4、§5 |
| 原生 Windows | ⚠️ 本版未重跑 T1–T5 | 本版只调整宿主兼容声明与版本号；v1.8.0 Windows 证据见 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md) |
| 原生 macOS | ⚠️ 本版未验证 | 上一次 macOS 实测为 v1.0.0，2026-11-21 |

## 4. 构建与打包

- [x] `bash scripts/build.sh` 通过（`dist/` 原子发布）
- [x] `node scripts/pack-packages.mjs` 通过（5 个包组装为 `1.8.1`）
- [x] `node scripts/pack-packages.mjs --tarballs` 通过，生成 `out/*.tgz` 与 `out/SHA256SUMS.txt`
- [x] `node scripts/pack-packages.mjs --check` 通过
- [x] 两次构建 / 打包后 `out/dsh-graph-1.8.1.tgz` sha256 一致：`6e70ff159332be90a34a4f058da247727ebb30a9fe0e39de9c9e643e94c0fae4`

## 5. 测试与安装验证

- [x] 无参 `node scripts/run-tests.mjs`：`tests=4508 pass=4508 fail=0 skipped=0 cancelled=0 todo=0 exit=0`
- [x] 受影响定向守卫（g-352 / g-371 / g-466 / g-624 / g-627 / g-647 / g-677 / g-738）通过
- [x] 隔离 DSH `0.3.0-rc.4` 执行 `plugin add out/dsh-graph-1.8.1.tgz`：exit 0，安装版本 `1.8.1`，未使用 `allow-version`，日志无兼容拦截
- [x] 隔离 DSH `0.3.0-rc.5` 执行 `plugin add out/dsh-graph-1.8.1.tgz`：exit 0，安装版本 `1.8.1`，未使用 `allow-version`
- [x] `npm view dsh-graph@1.8.1 dist.shasum` = `d3f5f454fc3a264dfb031d51c4138efe168a0380`，与本地 tarball sha1 一致；下载 registry tarball 解包后与本地 `out/dsh-graph-1.8.1.tgz` 的 128 个文件 `diff -rq` 无差异

## 6. 发布产物与逐包判定

上一发布版本为 1.8.0；按下表对 1.8.0 与 1.8.1 tarball 解包、剔除 `package.json` 的 `version` 字段后 `diff -rq`：

| 包 | 1.8.0 → 1.8.1 产物差异 | npm 状态 | 判定 |
| --- | --- | --- | --- |
| `dsh-graph` | 6 个文件差异（图示、`index.js`、`INSTALL.md`、`lib/client.js`、`package.json` 兼容声明） | 1.8.1 | **本版发布** |
| `goal-graph-cli` | 3 个文件差异（图示、`lib/client.js`） | 1.8.0 | 本版未发布 |
| `goal-graph-service` | 5 个文件差异（图示、`INSTALL.md`、`lib/client.js`、`package.json` 兼容声明） | 1.8.0 | 本版未发布 |
| `goal-graph-skills` | 无实质差异（仅 version 字段） | 1.8.0 | 跳过 |
| `goal-graph-mcp` | 无实质差异（仅 version 字段） | 1.8.0 | 跳过 |

本次 GitHub release 仅附实际发布的 `dsh-graph-1.8.1.tgz` 与 `out/SHA256SUMS.txt`；外围四包当前线上版本均为 1.8.0。

## 7. 人工发布 gate 留痕

- [x] `dsh-graph@1.8.1` 已由负责人发布到 npm registry（registry sha1 与本地 tarball 一致）
- [x] 发布提交合并到 `main`，打 annotated tag `v1.8.1` 并 push（由本次 release 操作完成）
- [x] GitHub release `v1.8.1` 正文来自 [release-notes-v1.8.1.md](release-notes-v1.8.1.md)
- [ ] 外围包 `goal-graph-cli` / `goal-graph-service` 的 1.8.1 尚未发布；`goal-graph-skills` / `goal-graph-mcp` 不在本次发布范围
