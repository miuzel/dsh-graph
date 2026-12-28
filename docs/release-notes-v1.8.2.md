# dsh-graph / goal-graph v1.8.2 发布说明

## v1.8.2 — 2026-12-28

- **共享工作目录并发安全**：同一物理工作目录已有活跃执行者时，再派发一个会写入的 attempt 会被拒绝，并给出已有目标/执行标识与等待或隔离建议；独立 worktree 仍可并行，检查失败零副作用。
- **看板显示真实执行状态**：看板与裁决中心把执行者已退出、宿主报错、无运行执行者等情况单独呈现，不再一律显示「进行中」；陈旧 review 不混入当前版本队列，也不自动改动目标状态。
- **判据修订可追溯**：执行开始后的正式判据修订会留痕，仅适用于旧判据的验收凭证与复用判定随之失效；已宣布提交但目标未进入 review 时给出只读的下一步提示。
- **关照记录独立存储**：关照状态从事件日志中分离并提供迁移工具，旧事件保持可读、迁移前自动备份，已结束的关照历史可安全清理。
- **多会话协作与 DSH 0.4.0-rc.1**：同一 workspace 的其他会话可读取看板并把新需求记入 backlog（版本排期与其他写操作仍限于主管）；新增 DSH `0.4.0-rc.1` 宿主验证与适配。

本版是 v1.8.1 之后的正式版本，包含 v1.8.1 与 v1.8.0 的全部变更（宿主预发布兼容、测试门禁凭证跨角色复用、已测记录双侧同源、目标描述支持图片、MIT 许可证等）；完整列表见 [CHANGELOG](../CHANGELOG.md) 与 [v1.8.1 发布说明](release-notes-v1.8.1.md)、[v1.8.0 发布说明](release-notes-v1.8.0.md)。

### 安装 / 升级

DSH 插件本体（默认安装路径）：

```bash
dsh plugin --profile <profile-name> add dsh-graph
```

可选外围包按需安装：`goal-graph-cli`、`goal-graph-service`、`goal-graph-skills`、`goal-graph-mcp`。

**本版需要留意的手工动作**：从旧版升级后首次启动会按 workspace 对关照记录做一次性安全迁移（先备份原 `events.jsonl`，失败保持原数据可读）；迁移工具支持 dry-run、实际执行与回滚，细则见仓库文档。

**本版逐包发布判定**（按上一已发布产物解包、剔除 `package.json` 的 `version` 字段后 `diff -rq`；`dsh-graph` 对比 1.8.1，其余四包对比 1.8.0）：

- `dsh-graph`：32 项差异 ⇒ **发布 1.8.2（待负责人发布）**
- `goal-graph-cli`：29 项差异 ⇒ **发布 1.8.2（待负责人发布）**
- `goal-graph-service`：28 项差异 ⇒ **发布 1.8.2（待负责人发布）**
- `goal-graph-skills`：3 个 skill 文档差异 ⇒ **发布 1.8.2（待负责人发布）**
- `goal-graph-mcp`：仅 `package.json` 的 `version` 不同，剔除后逐字节相同 ⇒ **本版跳过**，线上仍为 1.8.0

本次跳过包：`goal-graph-mcp`。

### 验证与产物

- **平台真机门禁**：
  - **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/g-764-att-01`，代码候选提交 `01d35e9`）：构建、类型检查、打包与无参全集门禁通过，`node scripts/run-tests.mjs` 为 `tests=4551 pass=4551 fail=0 skipped=0 cancelled=0 todo=0 exit=0`。
  - **原生 Windows**：✅ **已实测通过**（最终发布候选 `dsh-graph-1.8.2.tgz`，sha256 `72ddd1bc46ba9a319796d25e80e7aff2ce1bdbcfa8dedd12d47cb3448bfe3bf0`，2735285 B；原生 `win32/x64`，Node `v24.21.0`）：DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两轮均 **PASS 通过 21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**，harness 组合 **5/6**（H3 显式 SKIP）；唯一 T1 台账层告警由候选树 `--static-only .` 补跑 **8/0/0**（台账 120 项 / 371 处）闭环；详见 [windows-gate-v1.8.2.md](windows-gate-v1.8.2.md)。
  - **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测为 v1.0.0，2026-11-21，见 [platform-gate.md](platform-gate.md) §7.14）。
  - 逐项明细见 [platform-gate.md](platform-gate.md) §7.21。
- **发布产物**（`out/SHA256SUMS.txt`；本次尚未发布，以下为本地候选产物）：

| 包 | 文件 | sha256 | sha1 | bytes | files | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.8.2.tgz` | `72ddd1bc46ba9a319796d25e80e7aff2ce1bdbcfa8dedd12d47cb3448bfe3bf0` | `4e3ad74be9d263399050dcdfbe58038e0ec84bb5` | 2735285 | 142 | 发布候选 |
| `goal-graph-cli` | `goal-graph-cli-1.8.2.tgz` | `e51e582fdfcade0c2c130080f328f337154cb18205e55a35f8935c8c719f5ca3` | `c01675afce3a30266b93b460092218bbba84360a` | 2587828 | 159 | 发布候选 |
| `goal-graph-service` | `goal-graph-service-1.8.2.tgz` | `554b3e352087c939364e4f60319a05360d501ea1d4286b3e23d2c3f88da3f4cd` | `c2950835348181f2543806809a83f354b052a4d3` | 2520063 | 148 | 发布候选 |
| `goal-graph-skills` | `goal-graph-skills-1.8.2.tgz` | `7523f63d33822e2cc26a1821ef834681326d46a46d8fb02fab762d0b7028054d` | `a294e311fb0d3d5abd2c8c1211326d09f921fdc1` | 130489 | 14 | 发布候选 |
| `goal-graph-mcp` | `goal-graph-mcp-1.8.2.tgz` | `9ff60dd1f0d28cb5ea7ea671cabd62b82f054b1f740ef841c0834b8d63d3458e` | `e0da9bdd87a09a5809c16c616a5537cdd56a1d56` | 8756 | 7 | 跳过 |

- **发布记录**：[docs/release-checklist-v1.8.2.md](release-checklist-v1.8.2.md)
- **可复现性**：`bash scripts/build.sh` → `node scripts/pack-packages.mjs` → `node scripts/pack-packages.mjs --tarballs` → `node scripts/pack-packages.mjs --check` 通过；`--check` 校验五包版本统一 `1.8.2`、assets↔files 覆盖与 tarball 资产全部就位。候选树连续两次构建 / 打包得到同一组 tarball sha256；另在第二独立工作树（detached `fc76094`）重新构建 / 打包，五个 tarball sha256 与上表逐字一致 ⇒ 本次已完成跨工作树逐字节比对。
