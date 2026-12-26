# dsh-graph / goal-graph v1.8.0 发布说明

## v1.8.0 — 2026-12-26

这一版让普通项目也能复用测试门禁凭证、目标描述支持图片，并收口新版 DSH 兼容声明与 MIT 许可证。

- **普通项目的测试门禁开箱可用**：安装后的 `dsh-graph` / `goal-graph` 包自带门禁凭证生产入口；首次初始化或派发前自动发现并配置实际可执行的门禁命令，派发上下文给出可复制命令；只接受真实计数，跳过、待办、取消、失败、空集或计数异常一律不算通过。
- **测试门禁凭证跨角色复用**：同一候选、同一输入、同一环境、同一层级已有可信通过记录时，评审者与主管直接复用，不再重复全量实跑；候选/输入/环境/层级变化即拒绝复用并重跑；普通项目误传层级时保留原要求并显式提示冲突。
- **已测记录双侧同源**：评审提示词与主管侧直接看到同一份按 commit/tree 归并的已测记录（各层级与凭证有效性）；同树同层已测且凭证有效不重复实跑，新树或层级不足才需跑。
- **目标描述支持图片**：目标描述编辑窗口支持拖入、粘贴或选择图片附件并内联预览，上传自动保存并保持编辑态。
- **宿主兼容与 MIT 许可证**：声明支持 DSH `>=0.3.0 <0.5.0-0`（`0.4.0-alpha.1` 已实测，`0.3.0-rc.4` 参考栈需显式豁免）；项目与发布包补充 MIT License。

### 安装 / 升级

DSH 插件本体（默认安装路径）：

```bash
dsh plugin --profile <profile-name> add dsh-graph
```

可选外围包按需安装：`goal-graph-cli`、`goal-graph-service`、`goal-graph-skills`、`goal-graph-mcp`。

**本版需要留意的手工动作**：无。直接升级即可。

**本版逐包发布判定**（按 `docs/release-handbook.md` §4.0，取各包当前线上版本 tarball，解包后剔除 `package.json` 的 `version` 字段做 `diff -rq`；线上版本：四个包为 1.7.0，`goal-graph-mcp` 为 1.6.0）：

- `dsh-graph`：新增 8 个文件、24 个文件差异 ⇒ **发布 1.8.0**
- `goal-graph-cli`：新增 7 个文件、25 个文件差异 ⇒ **发布 1.8.0**
- `goal-graph-service`：新增 7 个文件、24 个文件差异 ⇒ **发布 1.8.0**
- `goal-graph-skills`：9 个文件差异 ⇒ **发布 1.8.0**
- `goal-graph-mcp`：与线上 1.6.0 相比 1 个文件差异（`README.md` 补充 MIT License 段）⇒ **发布 1.8.0**。该包在 v1.7.0 被跳过；本版按 §4.0 ④ 需随版本发布，不再留在 1.6.0。

本版 **5 个包全部发布 1.8.0，无跳过包**。

### 验证与产物

- **平台真机门禁**：
  - **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/g-761-att-01`，代码候选提交 `e6ad87b`）：构建、类型检查、打包与无参全集门禁通过；`node scripts/run-tests.mjs` 为 `tests=4508 pass=4508 fail=0 skipped=0 cancelled=0 todo=0 exit=0`；g-613 真实宿主 E2E 修复后在 `0.3.0-rc.4` 与 `0.4.0-alpha.1` 均 6/6 通过。
  - **原生 Windows**：✅ 已实测通过（最终发布包 `dsh-graph-1.8.0.tgz`，`sha256:c23f79ffd5912487e5ac11cd7b832d25e9fac6e98d032ce17aff9540e864a921`，2691052 B，128 文件；`win32/x64`，Node `v24.21.0`；DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两次隔离运行）：T1–T5 **PASS 通过 21 / 失败 0 / 告警 1**（T3 生命周期 32 步；H 5/6，H3 显式跳过；T4/T5 通过）；唯一 T1 台账告警由仓库根 `--static-only .` 补跑 **8/0/0**（98 项 / 329 处）闭环；详见 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md)。
  - **原生 macOS**：⚠️ **本版未验证**。
  - 逐项明细见 [docs/platform-gate.md](platform-gate.md)。
- **发布产物**（`out/SHA256SUMS.txt`）：

| 包 | 文件 | sha256 | sha1 | bytes | files | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.8.0.tgz` | `c23f79ffd5912487e5ac11cd7b832d25e9fac6e98d032ce17aff9540e864a921` | `79face1f5bee4bb84770e5fee2de3915e72f8fbe` | 2691052 | 128 | 发布 |
| `goal-graph-cli` | `goal-graph-cli-1.8.0.tgz` | `a0c98244f043e2f544eafa245e013ef1a7f454faa661fee3ff2ba679412c08cf` | `8b275870883339a065e91c06443eca3e8747b286` | 2550448 | 146 | 发布 |
| `goal-graph-service` | `goal-graph-service-1.8.0.tgz` | `19bdf97efd9af5ad4bcf3593416eea45a12fff93d991e9f07e1352c100fd881d` | `c278c415c2eb6de541c20b0bc037787c22309055` | 2485779 | 136 | 发布 |
| `goal-graph-skills` | `goal-graph-skills-1.8.0.tgz` | `8afcdf9758cbde6a6a0b833f8eb0795f453c9da0a4ec12b7e3b1f729b81c8358` | `12d0e9ca701dd76b1279668772888b134b034735` | 129180 | 14 | 发布 |
| `goal-graph-mcp` | `goal-graph-mcp-1.8.0.tgz` | `e590a7a827471ae80afb6062c528fd32e22910d90e21e8d80ea81239067d2585` | `da8a9a6089da46e4641173d002d4c93f7335cfed` | 8756 | 7 | 发布 |

  本版五个包均需发布。registry 侧发布后以 `npm view <pkg>@1.8.0` 的版本号与 dist 内容/文件清单对账（直发 tarball 时应与本地 sha1/sha256 逐字一致；若出现重打则按内容级 diff 兜底）。
- **发布记录**：[docs/release-checklist-v1.8.0.md](release-checklist-v1.8.0.md)
- **可复现性**：`bash scripts/build.sh` → `node scripts/pack-packages.mjs` → `node scripts/pack-packages.mjs --tarballs` → `node scripts/pack-packages.mjs --check` 在候选树复跑通过，`--check` 已校验五包版本统一 `1.8.0`、assets↔files 覆盖与 tarball 资产全部就位。同一候选树连续两次 `build` + `--tarballs` 后 `out/SHA256SUMS.txt` 逐字一致（五包 sha256 未变）；当前候选未打 tag、未发布，本版未单独做第二独立工作树/构建路径的逐字节比对，发布源树为负责人完成人工 gate 后选定并打 tag 的提交。

### 本版在收敛门禁时修掉的问题（透明记录）

- **g-613 真实宿主 E2E ①⑥ 的夹具时序假设**：参考宿主 `0.3.0-rc.4` 下，复用派发成功（`reused=true` / `delivery=accepted`、attempt 绑定与 brief 投递均正确），但瞬时 fake LLM 会先在断言前把复用回合跑完，导致「child 仍为 running」断言看到 `idle`。这是测试夹具的时序假设，不是产品缺陷；已用夹具既有 brief-marker hold 只阻塞复用回合，并在断言前等待 child 进入 running，未删除、跳过或削弱任何断言。
- **g-340 指南格式红线**：主管指南「版本发布规范与自动验证」小节带有目标编号过程痕迹，触发指南格式守卫；已去掉这些编号引用（不改语义）并由后续守卫验证。
- **g-738 清单证据隔离**：新增本版发布清单后，合成看板用例曾把仓库真实清单当作门禁证据；验证器增加可选 `--docs-root`（缺省不变），用例用临时空 docs 根隔离，断言不变。
