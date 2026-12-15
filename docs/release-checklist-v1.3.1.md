# dsh-graph / goal-graph v1.3.1 发布清单

> v1.3.1 是精简补丁版：撤掉已由 DSH 原生界面承担的重复入口，并修复隔离开发脚本在受限运行时目录下起不来的问题。全部实测数字以 `g-684` 候选树（worktree `.worktrees/g-684-att-03`）为准，命令与退出码逐条登记在本清单。

## 1. 版本号与声明面一致性

- [x] 包清单真源：[dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.3.1"`、`name = "dsh-graph"`
- [x] 客户端常量：[dsh-graph-host/lib/client/constants.js](../dsh-graph-host/lib/client/constants.js) `PLUGIN_VERSION = "1.3.1"`
- [x] 构建产物 `dist/package.json` 随构建跟随为 `1.3.1`
- [x] `node scripts/pack-packages.mjs --check` 通过：5 个包版本统一 `1.3.1`，assets↔files 覆盖与 tarball 资产（`dsh-graph` / `goal-graph-cli` / `goal-graph-service`）全部就位
- [x] 根 [README.md](../README.md)、包内 [dsh-graph-host/README.md](../dsh-graph-host/README.md)（中英双语）、[CHANGELOG.md](../CHANGELOG.md) 全部对齐 `v1.3.1`
- [x] README 中英亮点区逐条对齐（包内 README 各 5 条），英文 `What's new (v1.3.1)` 首条与中文 v1.3.1 改动一致

## 2. 本版改动

| 目标 | 内容 |
| --- | --- |
| `g-678` | UI 精简：目标卡片泳道移除「📝 定义/润色」「🚀 执行/派发」快捷按钮（入口保留在卡片弹窗/抽屉）；纸条面板移除「手动新建纸条」表单，纸条核心能力全部保留 |
| `g-681` | 测试失效红线清理：干净沙箱改到仓库外 `os.tmpdir()`，消除祖先链结构性红 |
| `g-684` | 版本号 1.3.1、CHANGELOG、README 对齐与本发布清单 |

## 3. 平台状态（**本版实测口径**）

| 平台 | 本版状态 | 证据 |
| --- | --- | --- |
| Linux / WSL2 | ✅ 已实测通过 | §4 构建/打包/类型检查与 §5 门禁，均在 v1.3.1 候选树实跑 |
| macOS | ⚠️ **本版未验证** | 上一次 macOS 实测为 v1.0.0（2026-11-21），见 [platform-gate §7.14](platform-gate.md) |
| 原生 Windows | ⚠️ **本版未验证（待负责人真机跑）** | [windows-gate-v1.3.0.md](windows-gate-v1.3.0.md) 的 PASS 记录**归属 v1.3.0**，不代表 v1.3.1 |

> Windows 真机 T1–T5 由负责人在 v1.3.1 最终包上执行；在负责人回报结果前，README 保持「本版未验证」。这是仓库发布门禁第 2 条的硬性要求。

## 4. 构建与打包

在候选树 `.worktrees/g-684-att-03` 实跑，全部 exit 0：

- [x] `bash scripts/build.sh` → exit 0（原子发布 `dist/`）
- [x] `node scripts/pack-packages.mjs` → exit 0（组装 5 个包，版本 1.3.1）
- [x] `node scripts/pack-packages.mjs --tarballs` → exit 0（产出 `out/*.tgz` 与 `out/SHA256SUMS.txt`）
- [x] `node scripts/pack-packages.mjs --check` → exit 0
- [x] `node --check dist/lib/client.js` → exit 0
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` → exit 0

产物（`out/SHA256SUMS.txt` 真源）：

| 包 | 文件 | sha256（前 16 位） | bytes | files |
| --- | --- | --- | --- | --- |
| `dsh-graph` | `dsh-graph-1.3.1.tgz` | `6a161675d50a3ca2` | 2344124 | 99 |
| `goal-graph-cli` | `goal-graph-cli-1.3.1.tgz` | `396a1763cee9144b` | 2249416 | 121 |
| `goal-graph-service` | `goal-graph-service-1.3.1.tgz` | `6fc3bc67825cc9e7` | 2188060 | 111 |
| `goal-graph-skills` | `goal-graph-skills-1.3.1.tgz` | `5fb152b898489094` | 95089 | 14 |
| `goal-graph-mcp` | `goal-graph-mcp-1.3.1.tgz` | `ca655a355dfbc72d` | 8608 | 7 |

完整 sha256 以 `out/SHA256SUMS.txt` 为准，跨机器传输只传 tarball 并按该清单对账。

## 5. 门禁

- [x] **无参全集门禁 `node scripts/run-tests.mjs`（everything）**：退出码与计数见 §5.1，逐条登记
- [x] `node --test core/tests/g352-narrow-width.test.ts` → **63/63 pass**，exit 0（README 不在 `SIG_SOURCE_FILES`，本版 README 改动不改签名；note 行补记 v1.3.1 重冻说明不参与两个 hash）
- [x] `node --test core/tests/g371-changelog-guard.test.ts` → **3/3 pass**，exit 0

### 5.1 全集门禁实测

无参 `node scripts/run-tests.mjs` 在 v1.3.1 候选树的实测退出码与计数，逐条登记于本节：

- 退出码：**0**
- `tests 3707 / pass 3707 / fail 0 / skipped 0 / cancelled 0 / todo 0`，`ms=95656`
- 闸门自证：`[run-tests] ✔ 自证通过：tests=3707 (>0) skipped=0 fail=0 cancelled=0 todo=0 pass=3707 exit=0`
- 运行前提：宿主 profile 已安装（§6），否则大量宿主相关套件会因缺栈变红

**缺 profile 的负向对照（同一候选树，仅环境不同）**：在 `0.2.2-rc.5` 已装、`0.2.3-alpha.3` 未装时实跑，结果 `tests 3707 / pass 3699 / fail 8`、退出码 **1**，8 条失败**全部**来自 `core/tests/g650-care-capabilities.test.ts`，错误原文均为
`g-650 需要宿主 profile "0.2.3-alpha.3"：…/tmp/host-profiles/0.2.3-alpha.3/node_modules/@deepseek-ai 不存在`。
装齐两个 profile 后同一命令转绿（上行）。这说明「全绿」是环境齐备的结果，不是放宽判据；也说明下一环境必须先按 §6 装栈，否则会复现这 8 条红。

## 6. 复跑本门禁所需环境

全集门禁依赖两个宿主 profile，缺其一都会导致大面积红。装法（在仓库 `tmp/` 内，不污染主依赖）：

```bash
node scripts/host-profile.mjs install 0.2.2-rc.5     # 参考栈
node scripts/host-profile.mjs install 0.2.3-alpha.3  # g-650 依赖
node scripts/host-profile.mjs build-deps             # 构建链依赖（esbuild/react/react-dom/yaml）

export NODE_PATH="$PWD/tmp/build-deps/node_modules"
export DSH_GRAPH_BUILD_DEPS="$PWD/tmp/build-deps"
export npm_config_cache="$PWD/tmp/npmcache"
```

**全程禁止运行 pnpm**（`node_modules` 可能是指向主树的软链，pnpm 会隐式安装并写入主树）。

## 7. 人工 gate（负责人执行，本清单不代为确认）

- [ ] 原生 Windows T1–T5 实机跑（`scripts/win-smoke-test.mjs`），结果回填 §3
- [ ] review verdict / `delivered`
- [ ] git tag 与 npm 发布
