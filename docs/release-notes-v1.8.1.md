# dsh-graph / goal-graph v1.8.1 发布说明

## v1.8.1 — 2026-12-26

- **DSH 预发布宿主可直接安装**：宿主兼容下限调整为 `>=0.3.0-0 <0.5.0-0`，当前 DSH `0.3.0-rc.4` / `0.3.0-rc.5` 与 `0.4.0-alpha.*` 安装时不再触发兼容警告、无需 `allow-version` 豁免；`0.5.0` 整线仍被排除。

本版是 v1.8.0 的安装兼容补丁，同时包含 v1.8.0 的全部功能变更（测试门禁开箱可用、测试门禁凭证跨角色复用、已测记录双侧同源、目标描述支持图片、MIT 许可证等）；完整列表见 [CHANGELOG](../CHANGELOG.md) 与 [v1.8.0 发布说明](release-notes-v1.8.0.md)。

### 安装 / 升级

DSH 插件本体（默认安装路径）：

```bash
dsh plugin --profile <profile-name> add dsh-graph
```

可选外围包按需安装：`goal-graph-cli`、`goal-graph-service`、`goal-graph-skills`、`goal-graph-mcp`。

**本版需要留意的手工动作**：无。已装 1.8.0 的用户直接升级到 1.8.1 即可；若此前为 1.8.0 使用过 `allow-version` 豁免，升级后不再需要。

**本版逐包发布判定**（取上一发布版本 1.8.0 的 tarball，解包并剔除 `package.json` 的 `version` 字段后做 `diff -rq`）：

- `dsh-graph`：6 个文件差异（`diagrams/design-philosophy.architecture.{html,json}`、`index.js`、`INSTALL.md`、`lib/client.js`、`package.json` 的宿主兼容声明）⇒ **发布 1.8.1（已发布）**
- `goal-graph-cli`：3 个文件差异（图示与 `lib/client.js`）⇒ **本版未发布**，线上仍为 1.8.0
- `goal-graph-service`：5 个文件差异（图示、`INSTALL.md`、`lib/client.js`、`package.json` 的宿主兼容声明）⇒ **本版未发布**，线上仍为 1.8.0
- `goal-graph-skills`：仅 `package.json` 的 `version` 不同，剔除后与 1.8.0 逐字节相同 ⇒ **本版跳过**，线上仍为 1.8.0
- `goal-graph-mcp`：仅 `package.json` 的 `version` 不同，剔除后与 1.8.0 逐字节相同 ⇒ **本版跳过**，线上仍为 1.8.0

本次 GitHub release 对应已发布的 `dsh-graph@1.8.1`；外围四包当前线上版本均为 1.8.0。

### 验证与产物

- **平台真机门禁**：
  - **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/g-762-att-01`，代码候选提交 `292e568`）：构建、打包与无参全集门禁通过，`node scripts/run-tests.mjs` 为 `tests=4508 pass=4508 fail=0 skipped=0 cancelled=0 todo=0 exit=0`；隔离 DSH `0.3.0-rc.4` 与 `0.3.0-rc.5` 执行 `plugin add out/dsh-graph-1.8.1.tgz` 成功、安装后版本为 `1.8.1`，无需 `allow-version`，日志无兼容告警。
  - **原生 Windows**：⚠️ **本版未重跑 T1–T5**（本版只调整宿主兼容声明与版本号；v1.8.0 最终包的原生 Windows 证据见 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md)）。本版不宣称 Windows 已验证。
  - **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测为 v1.0.0，2026-11-21，见 [platform-gate.md](platform-gate.md) §7.14）。
  - 逐项明细见 [platform-gate.md](platform-gate.md) §7.20。
- **发布产物**（`out/SHA256SUMS.txt`；本次 release 附件仅含实际发布的 `dsh-graph` 与 `SHA256SUMS.txt`）：

| 包 | 文件 | sha256 | sha1 | bytes | files | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.8.1.tgz` | `6e70ff159332be90a34a4f058da247727ebb30a9fe0e39de9c9e643e94c0fae4` | `d3f5f454fc3a264dfb031d51c4138efe168a0380` | 2691009 | 128 | 发布 |
| `goal-graph-cli` | `goal-graph-cli-1.8.1.tgz` | `e24c650add1f57ea4b60871089cb245c84e4d8deb5a1a9cb11ab8475da788720` | `c3503f13d5426169319e98a194b0b7d9d28b49a5` | 2550451 | 146 | 本版未发布（线上 1.8.0） |
| `goal-graph-service` | `goal-graph-service-1.8.1.tgz` | `f3c4f73cf7717a955e54608190f785b654024d7f874edca35ea6b22941b0e8a0` | `5e1e5b8eafcfc2a7ed1d5d5b142b66eb5d48310a` | 2485797 | 136 | 本版未发布（线上 1.8.0） |
| `goal-graph-skills` | `goal-graph-skills-1.8.1.tgz` | `40b13da9347d3138d8d4dd747dbce217272c4662d28f9c9bca0b4c3d7c8b0c4a` | `7c6bf9b99d8660adb159109fdaeb1e0cac5483e7` | 129180 | 14 | 本版跳过（线上 1.8.0） |
| `goal-graph-mcp` | `goal-graph-mcp-1.8.1.tgz` | `b7f6e390a7ab1c2023221374d29d39df2c1dfca56ce4dc459b9675bf1f08428e` | `611367ffd6c12cbc74ad41712adcf872d3d8187a` | 8756 | 7 | 本版跳过（线上 1.8.0） |

  `dsh-graph@1.8.1` 的 registry `dist.shasum` 为 `d3f5f454fc3a264dfb031d51c4138efe168a0380`，`fileCount` 为 128；下载 registry tarball 解包后与本地 `out/dsh-graph-1.8.1.tgz` 逐文件 `diff -rq` **无差异**。
- **发布记录**：[docs/release-checklist-v1.8.1.md](release-checklist-v1.8.1.md)
- **可复现性**：`bash scripts/build.sh` → `node scripts/pack-packages.mjs` → `node scripts/pack-packages.mjs --tarballs` → `node scripts/pack-packages.mjs --check` 通过；`--check` 校验五包版本统一 `1.8.1`、assets↔files 覆盖与 tarball 资产全部就位。候选树连续两次构建 / 打包得到同一 `dsh-graph-1.8.1.tgz` sha256；本次未在第二独立工作树做逐字节比对。
