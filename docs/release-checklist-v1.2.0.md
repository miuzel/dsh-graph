# dsh-graph / goal-graph v1.2.0 发布清单

## 1. 版本号与声明面一致性

- [x] 包清单真源：[dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.2.0"`、`name = "dsh-graph"`、`bin.goal-graph = "./bin/goal-graph.mjs"`
- [x] 客户端常量：[dsh-graph-host/lib/client/constants.js](../dsh-graph-host/lib/client/constants.js) `PLUGIN_VERSION = "1.2.0"`
- [x] 宿主兼容范围：`engines.dsh === peerDependencies["@deepseek-ai/dsh-settings"] === ">=0.2.2-rc.5 <0.2.4-0"`（本版未调整）
- [x] 根 [README.md](../README.md)、包内 [dsh-graph-host/README.md](../dsh-graph-host/README.md)（中英双语）、[CHANGELOG.md](../CHANGELOG.md) 全部对齐 `v1.2.0`
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.2.0`

## 2. 看板目标收口（`v1.2.0` 泳道）

全部 **11 / 11** 目标已交付（`delivered`），零结果真空（均有 `results.md`）：

| 目标 | 内容 |
| --- | --- |
| `g-643` | 完成证明小节（固定机读表格 + `@att/` 引用）、完成摘要折叠、版本一致性守卫 |
| `g-644` | 变异测试移出日常层（独立一次性套件，不进任何层与发布门禁） |
| `g-645` | 主管 timeline 提示词边界（`supervisor.timeline`） |
| `g-646` | 关照弹层 portal 修复 |
| `g-647` | 统一真实宿主测试矩阵（`_clean-sandbox`） |
| `g-648` | 版本集成分支约定 |
| `g-649` | 小改动批量验证豁免（`minor_batch_verification`） |
| `g-650` | 关照能力升级（六项能力实测 + `CARE_NEVER_AUTOMATIC_ACTIONS`） |
| `g-651` | 关照弹窗内开关与阈值编辑 |
| `g-652` | `init` 自动补 `.worktrees` / `tmp` 忽略规则 |
| `g-653` | 测试套件性能剖析（`docs/test-perf-profile.md`） |

## 3. core 产品源码改动（5 个文件，+1246 / −30）

| 文件 | 改动量 | 归属 |
| --- | --- | --- |
| `core/domain/proof.ts` | +396（新文件） | g-643 完成证明唯一解析/渲染真源 |
| `core/root.ts` | +404 | g-652 `ensureGitIgnores` 与三态判定 |
| `core/ops.ts` | +341 | g-643 `goalProof` / 附件预览、g-649 批量豁免、g-651 |
| `core/care.ts` | +127 | g-650 能力上报与永不自动动作常量 |
| `core/schema.ts` | +8 | g-645 / g-649 两个新配置键 |

> 说明：`dsh-graph` 包内 `core/` 目录共 18 个文件（含 `core/service/**`、`core/cli/**` 闭包子集），
> 那是**打包闭包的文件总数**，不是本版改动的文件数。本版真正改动的 core 源码是上表 5 个。

## 4. 自动化与实机门禁结论

- [x] `bash scripts/build.sh` exit 0
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` exit 0
- [x] `node --check dist/lib/client.js` exit 0
- [x] 版本一致性 / CHANGELOG 守卫 / README 工具表 / README 门禁范围 / 产物新鲜度：**22 / 22 通过**
- [ ] **无参全集门禁 `node scripts/run-tests.mjs`：`tests 3494 / pass 3488 / fail 6`**
      —— 6 条**全部**属 g-647 已裁定的结构性红线（见 §5），**负责人已确认按现状放行（2026-12-03）**。
      排除这 6 例所在的 4 个文件后重跑：**`tests 3422 / pass 3422 / fail 0`**，失败范围完整限定、无额外红。
- [x] **原生 Windows T1–T5：PASS 21/0/1**（2026-12-03，`win32/x64`，Node `v24.21.0`）
      tarball `sha256:67fa8c35b402cc47f2c7880af2dce923bac54e62c6a8d2b9dd7ea6922741b9d4`。
      T3 生命周期 32 步；台账告警已由仓库根 `--static-only .` 补跑 **PASS 8/0/0（台账 86 项 / 296 处 / 忽略 0）** 闭环。
      详见 [windows-gate-v1.2.0.md](windows-gate-v1.2.0.md)。
- [ ] 原生 macOS 实机验证：**v1.2.0 未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21；README 已如实标注）

### 4.1 本版收敛门禁时修掉的真实回归

全集门禁从 14 条红收敛到 6 条，其中 **8 条是本版引入的真实回归**，均已修复：

| 问题 | 根因 | 修复 |
| --- | --- | --- |
| `g-374` ×4：`ReferenceError: PROOF_COLLAPSE_LINES is not defined` | g-643 收口折叠实现到 `proof-view.js`，但 `build-client.sh` 中 `proof-view` 排在 `goal-modal` **之后**；该常量是 `const`（无提升），拼装后引用行（dist:10406）落在声明行（13784）之前，**运行时必崩** | `proof-view` 前移到 `goal-modal` 之前；`g374` 沙箱同步注入 proof-view 真源 |
| `g-352`：签名 fixture 与源码不同步 | 本版改了 `supervisor-bar.js` 与 `constants.js`，命中签名覆盖面 | 按维护者工具重冻：**正文与 `content-sha256` 逐字节未变**（只读导出 diff 为 0 行），仅 source hash 更新 |
| `g-359`：期望 dist 117 个文件 | 本版新增 `core/domain/proof.js` 与 `prompts/minor-batch-verification.{zh,en}.md` | 常量更新为 120 并逐条列出增量来源 |
| `g-362` / `g-428`：`--static-only .` 非零退出 | DSH 0.2.3-alpha.3 新增 4 个工具插件未登记进台账 | 逐项核实性质后登记为非目标（registry 根提供者 ×2、`document_*`、`session_send_message`） |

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

**裁定**：负责人 2026-12-03 确认**按现状放行（方案 A）**。理由：该问题已由 g-647 如实裁定并留档，
排除受影响文件后 3422/3422 全绿；其余候选方案（把沙箱挪到仓库外、改判定逻辑）都需要动测试基础设施
或削弱「非工作区」语义，不在发布收口范围内。

## 6. 发布产物与逐包判定（§4.0 多包按需发布）

判定命令见 [release-handbook.md](release-handbook.md) §4.0；比较时已剔除 `package.json` 的 `version` 字段。

| 包 | 判定 | 大小 (B) | sha256 | 文件数 |
| --- | --- | --- | --- | --- |
| `dsh-graph` | **发布** | 2257130 | `49a11a718870f1fcf50e094ac77df43eeea4acc3c781f90eb2145802d51a773d` | 95 |
| `goal-graph-cli` | **发布** | 551334 | `900980be65967ce873388f0c69c05d0e9b03c82140cba3ce7c1009e89a8c2d19` | 104 |
| `goal-graph-service` | **发布** | 495903 | `02666383c945e1ee1c2bc098c54a1e67ec5b8c099b58056152c31b05f300bdf2` | 95 |
| `goal-graph-skills` | **发布** | 92770 | `53d6fd17324c307ab1e68a1b3cb557f712e52d851f7f21d277668aaa15764374` | 14 |
| `goal-graph-mcp` | **跳过** | 8525 | `e8dc5cb2895478f6c5e6580c6ebfd7f59b1f4cc9589d7cc549e18017f7099282` | 7 |

**`goal-graph-mcp` 跳过依据**：剔除 `version` 后与 v1.1.0 的包**逐字节相同**（唯一差异是 `package.json`
的版本号字段）。按 §4.0「不变则不发」，它留在 **`1.1.0`**。
用户执行 `npm view goal-graph-mcp version` 会得到 `1.1.0`，这是**预期行为，不是漏发**。

**其余四包发布依据**：
- `dsh-graph` / `goal-graph-cli` / `goal-graph-service`：三者闭包均含 core，本版 core 有 5 个文件改动（§3）⇒ 必发
- `goal-graph-skills`：`SKILL.md` / `SKILL.zh.md` / `SKILL.en.md` 随主管指南更新，有实质差异 ⇒ 必发

## 7. 可复现性

- 发布源树：`v1.2.0` tag 所指提交
- 构建入口：`bash scripts/build.sh` → `node scripts/pack-packages.mjs --tarballs`
- 本清单所有 sha256 由 `out/SHA256SUMS.txt` 生成，`--check` 已校验五包版本统一
- registry 侧对账：**直发 tarball**（手册 §4 步骤 4'），registry 不重打，可做字节级（sha1 + sha512）对账

## 8. 未验证项（如实）

- 原生 macOS：本版未跑 `win-smoke-test.mjs` / `platform-smoke-test.mjs`
- H3 真实派发（Windows 门禁）：按门禁口径显式跳过，不计作通过
- 本机 DSH 0.2.2-rc.5 上完成大部分验证；0.2.3-alpha.3 的 compat 检查见 `docs/g642-compatibility-investigation.md`
