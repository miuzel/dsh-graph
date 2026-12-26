# dsh-graph / goal-graph v1.8.0 发布清单

> v1.8.0 是 v1.7.0 之后的累积正式版。Linux/WSL2 的构建、类型检查、打包与无参全集门禁以候选树 `.worktrees/g-761-att-01`（代码候选提交 `e6ad87b`，本清单为后续文档提交）为准；命令与退出码逐条登记在本清单。**本清单只记录本地候选准备状态，尚未发布、未打 tag。**

## 1. 版本号与声明面一致性

- [x] 包清单真源：[dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.8.0"`、`name = "dsh-graph"`
- [x] 客户端常量：[dsh-graph-host/lib/client/constants.js](../dsh-graph-host/lib/client/constants.js) `PLUGIN_VERSION = "1.8.0"`
- [x] 构建产物 `dist/package.json` 随构建跟随为 `1.8.0`
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.8.0`，assets↔files 覆盖与 tarball 资产（`dsh-graph` / `goal-graph-cli` / `goal-graph-service`）全部就位
- [x] 根 [README.md](../README.md)、包内 [dsh-graph-host/README.md](../dsh-graph-host/README.md)（中英双语）、[CHANGELOG.md](../CHANGELOG.md) 全部对齐 `v1.8.0`；CHANGELOG 新增 `## v1.8.0 — 2026-12-26` 正式节（5 条要点）
- [x] g352 会话内看板签名 fixture 已重冻：`source-commit = 18b9100`（含 `PLUGIN_VERSION = "1.8.0"` 的版本对齐提交），正文与 `content-sha256` 逐字节未变

## 2. 本版改动（v1.7.0 之后合入）

| 目标 / 改动 | 内容 |
| --- | --- |
| `g-724` | 执行提示词 F1/F2 纪律减负与契约迁移 |
| `g-736` | 目标描述编辑窗口支持拖入/粘贴/选择图片附件并内联预览 |
| `g-738` | `version.md` 标准发布规范模板 + 发布前共同目标只读验证器 |
| `g-743` | 隔离实例子代理 TMPDIR 会话级可写根授权（生产接线 fail-closed） |
| `g-744` | 测试门禁凭证跨角色复用（候选/输入/环境/范围变化拒绝复用） |
| `g-745` | MIT License：项目与发布包补充许可证 |
| `g-747` | DSH 0.4.0 适配与兼容声明收口 `>=0.3.0 <0.5.0-0` |
| `g-749` | 冻结候选事实经所属仓库 Git 对象重建 |
| `g-750` | 同 session 重复 claim 幂等简短返回 |
| `g-755` | owner-mint 用例按用例粒度归位 `focused/owner-mint` |
| `g-756` | 新版 DSH 真实鉴权公共测试夹具（`webserver/entry-url`） |
| `g-757` | 区分 prep 私有运行态与仓库外干净沙箱根 |
| `g-758` | Windows 文件操作台账补齐新增 OS 调用点 |
| `g-760` | 测试门禁开箱可用：凭证入口随包、首次派发前自动发现并配置、凭证跨角色复用、已测记录双侧同源（alpha.3–alpha.6） |
| 版本对齐与门禁收口 | 1.8.0 升版 `18b9100`、g352 fixture 重冻 `e088c09`、g613 真实宿主 E2E ①⑥ 夹具时序修复 `82c61f4`、主管指南去过程痕迹 `96ca98b`、验证器清单证据隔离 `e6ad87b`（见 §9） |

## 3. 平台状态（本版实测口径）

| 平台 | 本版状态 | 证据 |
| --- | --- | --- |
| Linux / WSL2 | ✅ 已实测通过 | 候选树构建、类型检查、打包与无参全集门禁全绿；见 §4、§5 |
| 原生 Windows | ✅ 已实测通过（最终发布包） | 最终 `dsh-graph-1.8.0.tgz`（sha256 `c23f79ff…`，2691052 B）在原生 Windows `win32/x64`、Node `v24.21.0` 上，DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两个隔离 profile 各自 T1–T5 **PASS 通过 21 / 失败 0 / 告警 1**（T3 生命周期 32 步；H 5/6，H3 显式跳过；T4/T5 通过）；仓库根 `--static-only .` 台账补跑 **8/0/0**（98 项 / 329 处）；详见 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md) |
| 原生 macOS | ⚠️ **本版未验证** | 上一次 macOS 实测为 v1.0.0（2026-11-21），见 [platform-gate §7.14](platform-gate.md) |

> 发布红线（根 `AGENTS.md` §5）要求「每个版本在原生 Windows 完成 T1–T5」。本版最终发布包已由主管在原生 Windows 完成两个 DSH 剖面（`0.3.0-rc.4` / `0.4.0-alpha.1`）的 T1–T5，并以仓库根台账补跑闭环，见 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md)。

## 4. 构建与打包

在候选树 `.worktrees/g-761-att-01` 实跑，全部 exit 0：

- [x] `bash scripts/build.sh` → exit 0
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` → exit 0
- [x] `node --check dist/lib/client.js` → exit 0
- [x] `node scripts/pack-packages.mjs` → exit 0（组装 5 个包，版本 1.8.0）
- [x] `node scripts/pack-packages.mjs --tarballs` → exit 0（产出 `out/*.tgz` 与 `out/SHA256SUMS.txt`）
- [x] `node scripts/pack-packages.mjs --check` → exit 0
- [x] 同一候选树二次 `bash scripts/build.sh` + `--tarballs` 后 `out/SHA256SUMS.txt` 与首次逐字一致（五包 sha256 未变）

产物（`out/SHA256SUMS.txt` 真源，候选树 `.worktrees/g-761-att-01/out/`）：

| 包 | 文件 | sha256 | bytes | files |
| --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.8.0.tgz` | `c23f79ffd5912487e5ac11cd7b832d25e9fac6e98d032ce17aff9540e864a921` | 2691052 | 128 |
| `goal-graph-cli` | `goal-graph-cli-1.8.0.tgz` | `a0c98244f043e2f544eafa245e013ef1a7f454faa661fee3ff2ba679412c08cf` | 2550448 | 146 |
| `goal-graph-service` | `goal-graph-service-1.8.0.tgz` | `19bdf97efd9af5ad4bcf3593416eea45a12fff93d991e9f07e1352c100fd881d` | 2485779 | 136 |
| `goal-graph-skills` | `goal-graph-skills-1.8.0.tgz` | `8afcdf9758cbde6a6a0b833f8eb0795f453c9da0a4ec12b7e3b1f729b81c8358` | 129180 | 14 |
| `goal-graph-mcp` | `goal-graph-mcp-1.8.0.tgz` | `e590a7a827471ae80afb6062c528fd32e22910d90e21e8d80ea81239067d2585` | 8756 | 7 |

内容核对（`dsh-graph-1.8.0.tgz`）：`package/package.json` `version = 1.8.0`；`package/lib/client.js` `PLUGIN_VERSION = "1.8.0"`；128 个文件；含 `core/test-gate-credential.mjs`、`scripts/test-gate-credential.mjs` 与 `prompts/review-task.*` / `prompts/supervisor-guide.*` 等 1.8.0 候选内容。五个包的 `package/package.json` 版本均为 1.8.0。

既有 `1.8.0-alpha.2`–`1.8.0-alpha.6` 旧包仍在各自原工作树 `out/`（如 `.worktrees/v1.8.0-test/out/`、`.worktrees/g-760-att-0{3,4,5}/out/`），本次未覆盖、未改写。

## 5. 门禁

- [x] 无参 `node scripts/run-tests.mjs`（everything 全集；经 g-740 唯一入口 prep 传入参考宿主 `0.3.0-rc.4`）：`tests=4508 pass=4508 fail=0 skipped=0 cancelled=0 todo=0 exit=0`（日志 `tmp/everything-gate-final2.log`）
- [x] g-613 真实宿主 E2E 套件（修复后）：参考宿主 `0.3.0-rc.4` 与 `0.4.0-alpha.1` 均 `tests=6 pass=6 fail=0 skipped=0 cancelled=0 todo=0 exit=0`
- [x] `core/tests/g352-narrow-width.test.ts` + `core/tests/g371-changelog-guard.test.ts`：`tests=67 pass=67 fail=0 exit=0`
- [x] 原生 Windows T1–T5：最终 `dsh-graph-1.8.0.tgz` 在 DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 均 **PASS 通过 21 / 失败 0 / 告警 1**（T3 32 步，H 5/6，H3 显式跳过；T4/T5 通过）；仓库根 `--static-only .` 台账补跑 **8/0/0**（98 项 / 329 处）；见 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md)

## 6. 逐包发布判定（对比上一发布版本）

按 `docs/release-handbook.md` §4.0 步骤 ④（取各包**当前线上版本** tarball，解包后剔除 `package.json` 的 `version` 字段 `diff -rq`）实跑判定。2026-12-26 `npm view <pkg> version`：`dsh-graph` / `goal-graph-cli` / `goal-graph-service` / `goal-graph-skills` 均为 1.7.0，`goal-graph-mcp` 为 1.6.0（v1.7.0 曾跳过该包）。

| 包 | 对比线上版本 | 与线上版本内容 diff（剔除 version） | 判定 |
| --- | --- | --- | --- |
| `dsh-graph` | 1.7.0 | 新增 8 个文件 / 24 个文件差异（含新增门禁模块、`instance-tmpdir.js` 与 prompts 更新） | **发布 1.8.0** |
| `goal-graph-cli` | 1.7.0 | 新增 7 个文件 / 25 个文件差异 | **发布 1.8.0** |
| `goal-graph-service` | 1.7.0 | 新增 7 个文件 / 24 个文件差异 | **发布 1.8.0** |
| `goal-graph-skills` | 1.7.0 | 9 个文件差异（skills / README 文案） | **发布 1.8.0** |
| `goal-graph-mcp` | 1.6.0 | 1 个文件差异（`README.md` 补充 MIT License 段） | **发布 1.8.0** |

本次 **5 个包全部发布 1.8.0，无跳过包**。`goal-graph-mcp` 在 v1.7.0 被跳过（当时与 1.6.0 仅 version 不同），本版其包内 README 因 MIT License 补充发生变化，按 §4.0 ④ 需发布 1.8.0。

## 7. 人工 gate 与发布步骤（待负责人执行）

- [ ] review verdict / `delivered`（v1.8.0 相关目标仍为 review，未自行置 delivered）
- [ ] git 合并 `main` 并打 tag `v1.8.0`（按手册由负责人执行）
- [ ] `git push origin main` 与 `git push origin v1.8.0`（评审非阻塞注记：发布步骤须显式包含这两条 push；按手册由负责人执行）
- [ ] `npm login --registry=https://registry.npmjs.org` 并确认 `npm whoami`
- [ ] 依次 `npm publish` 五个包（`dsh-graph` / `goal-graph-cli` / `goal-graph-service` / `goal-graph-skills` / `goal-graph-mcp`）
- [ ] 发布后 `npm view` 核对版本/内容；`gh release create v1.8.0` 使用 release notes
- [x] 原生 Windows T1–T5（最终 `dsh-graph-1.8.0.tgz`）已由主管执行并回填 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md)

## 8. 复跑环境

- 候选树：`.worktrees/g-761-att-01`；`node_modules` 为指向仓库共享构建依赖的软链（`tmp/build-deps/node_modules`），禁止在该 worktree 运行 pnpm；只用 `bash scripts/build.sh` 与 `./node_modules/.bin/*`
- 共享只读宿主栈：主树 `tmp/host-stack/<profile>`；测试经 `node scripts/host-profile.mjs prep --profile 0.3.0-rc.4 -- …` 运行
- 全部日志位于候选树 `tmp/`（不提交）

## 9. 门禁收口的四处最小修复

- **g-613 真实宿主 E2E ①⑥**：基线 `55316d8` 在参考宿主 `0.3.0-rc.4` 下失败于「复用后 child 仍为 running」断言（实得 idle）。逐项核对：派发返回 `reused=true` / `delivery=accepted`、attempt 绑定与 brief 投递均成功；失败仅因瞬时 fake LLM 在断言前已把复用回合跑完。结论是**夹具时序假设**，不是产品缺陷。最小修复：用夹具既有 brief-marker hold 只阻塞复用回合（首轮照常结束进入 idle），并等待 child 真正进入 running 后再断言；未删除、未跳过、未削弱任何断言。`0.3.0-rc.4` 与 `0.4.0-alpha.1` 均 6/6 通过。
- **g-371 CHANGELOG 守卫**：`newerFirst` 对「同版本正式版 vs 预发布」的排序方向此前与「版本倒序（最新在前）」相反（此前没有同版本正式节与 alpha 节并存，未暴露）；新增 v1.8.0 正式节时修正为正式版排在同版本 alpha 之前，并同步快照 `v1.8.0`（5 条要点），负向对照仍通过。
- **g-340 指南格式守卫**：基线 `55316d8` 下 `prompts/supervisor-guide.zh.md` / `.en.md` 的「版本发布规范与自动验证」小节含目标编号过程痕迹，触发 `guide-format-g340` 红线（与本次版本对齐无关的基线失败）。最小修复：去掉标题与正文中的目标编号引用（不改语义），中英同步；`guide-format-g340`、`prompt-i18n-parity`、`g692-profile-instruction-parity` 定向 17/17 通过。prompt 属于发布包内容，修复后已重新构建并重封最终五个包。
- **g-738 验证器清单证据隔离**：按本目标要求新增 `docs/release-checklist-v1.8.0.md` 后，`g-738 C5`（缺门禁证据 → 非零）的合成看板用例会错误拾取仓库真实 1.8.0 发布清单作为门禁证据，从而退出 0。最小修复：`verify-version-release.mjs` 增加 `--docs-root <dir>`（缺省仍为仓库 `docs/`），C5 用例指向其临时空 docs 根以隔离仓库产物；断言未删除、未跳过、未削弱，定向 9/9 通过。
- **计时敏感用例的一次波动（未改代码）**：中间一次 everything 运行在较高系统负载下 `g667-note-archive-perf` 的缓存路径耗时 `3.965ms` 未低于 `before/2≈3.885ms`（其余 4507 项通过）；该用例单独重跑 3/3 通过，最终 everything 全集 4508/4508 全绿。属已有 `perf` 计时用例在并发负载下的抖动，非本次候选引入；作为残余风险登记。
