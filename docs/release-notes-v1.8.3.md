# dsh-graph / goal-graph v1.8.3 发布说明

## v1.8.3 — 2026-12-29

- **评估型交付不再被误挡**：只交评估结论、没有代码改动的目标，显式声明评估型交付后，候选与基线相同不再被当作归档缺项，结果材料齐全即可正常交付。
- **普通零改动交付仍然受控**：未声明评估模式的零改动交付依旧被拒绝并给出缺项原因，其他缺项检查一项不放宽；非法或未知的交付模式取值一律按未声明处理或直接拒绝。
- **工作树路径对账更稳**：工作树自述为相对路径、实际采集为绝对路径时不再被误判为对账冲突，真正指向不同工作树时仍然报冲突。

本版是 v1.8.2 之后的补丁版本，只包含上述修复；v1.8.2 的全部变更见 [release-notes-v1.8.2.md](release-notes-v1.8.2.md)、[CHANGELOG](../CHANGELOG.md)。

### 安装 / 升级

DSH 插件本体（默认安装路径）：

```bash
dsh plugin --profile <profile-name> add dsh-graph
```

可选外围包按需安装：`goal-graph-cli`、`goal-graph-service`、`goal-graph-skills`、`goal-graph-mcp`。

**本版无需手工迁移动作**。

**本版逐包发布判定**（按上一已发布产物解包、剔除 `package.json` 的 `version` 字段后 `diff -rq`；`dsh-graph` 对比 1.8.2，其余四包对比 1.8.2）：

- `dsh-graph`：6 项差异 ⇒ **发布 1.8.3（待负责人发布）**
- `goal-graph-cli`：4 项差异 ⇒ **发布 1.8.3（待负责人发布）**
- `goal-graph-service`：4 项差异 ⇒ **发布 1.8.3（待负责人发布）**
- `goal-graph-skills`：仅 `package.json` 的 `version` 不同，剔除后逐字节相同 ⇒ **本版跳过**，线上仍为 1.8.2
- `goal-graph-mcp`：仅 `package.json` 的 `version` 不同，剔除后逐字节相同 ⇒ **本版跳过**，线上仍为 1.8.0

### 验证与产物

- **平台真机门禁**：
  - **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/g-769-att-01`，基线 `6edb4fa`）：构建、类型检查、打包与无参全集门禁通过，`node scripts/run-tests.mjs` 为 `tests=4562 pass=4562 fail=0 skipped=0 cancelled=0 todo=0 exit=0`。
  - **原生 Windows**：✅ **已实测通过**（最终发布候选 `dsh-graph-1.8.3.tgz`，sha256 `1ca72b3bd783f7639b9d120ef1a52e8651d638187d0c876155e8c1e02915d808`，2737165 B；原生 `win32/x64`，Node `v24.21.0`）：DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两轮均 **PASS 通过 21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**，harness 组合 **5/6**（H3 显式 SKIP）；唯一 T1 台账层告警由候选树 `--static-only .` 补跑 **8/0/0**（台账 120 项 / 371 处）闭环；详见 [windows-gate-v1.8.3.md](windows-gate-v1.8.3.md)。
  - **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测为 v1.0.0，2026-11-21，见 [platform-gate.md](platform-gate.md) §7.14）。
- **发布产物**（`out/SHA256SUMS.txt`；本次尚未发布，以下为本地候选产物）：

| 包 | 文件 | sha256 | sha1 | bytes | files | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.8.3.tgz` | `1ca72b3bd783f7639b9d120ef1a52e8651d638187d0c876155e8c1e02915d808` | `855bc28b2e822067e31568334c95ad9871489b6e` | 2737165 | 142 | 发布候选 |
| `goal-graph-cli` | `goal-graph-cli-1.8.3.tgz` | `d8b9ac9c70e8acfb359660678b88e14bd1bb0803fdfd8f0817d49ee383b11f31` | `9b1a6e49045e8ef94be331e78429426e2ceedb91` | 2589018 | 159 | 发布候选 |
| `goal-graph-service` | `goal-graph-service-1.8.3.tgz` | `ce518523ab369c28fbc61a82fea2f146de2715c92964ab10c42213d12b75e56c` | `67b5e57c4aab10b36694f42d46af0c864f9ed526` | 2521249 | 148 | 发布候选 |
| `goal-graph-skills` | `goal-graph-skills-1.8.3.tgz` | `c6e08f2bc97f09ddae832655283d011a253decb3038c4a7802f311f40080dd50` | `7fab6ed0f2d027a33f9617c79300a27cae2002a3` | 130489 | 14 | 跳过 |
| `goal-graph-mcp` | `goal-graph-mcp-1.8.3.tgz` | `190ef0a9c7505a76f88b074769ccb86321695414af3b61e432738581271e9b15` | `2e70f8dca82df908cd0977001a46df935ff78883` | 8756 | 7 | 跳过 |

- **发布记录**：[docs/release-checklist-v1.8.3.md](release-checklist-v1.8.3.md)
- **可复现性**：`bash scripts/build.sh` → `node scripts/pack-packages.mjs` → `node scripts/pack-packages.mjs --tarballs` → `node scripts/pack-packages.mjs --check` 通过；`--check` 校验五包版本统一 `1.8.3`、assets↔files 覆盖与 tarball 资产全部就位；另在独立副本重新构建 / 打包，五个 tarball sha256 与上表逐字一致。
