# dsh-graph / goal-graph v1.1.0 发布清单

## 1. 版本号与声明面一致性

- [x] 包清单真源：[dsh-graph-host/package.json](../dsh-graph-host/package.json) `version = "1.1.0"`、`name = "dsh-graph"`、`bin.goal-graph = "./bin/goal-graph.mjs"`
- [x] 客户端常量：[dsh-graph-host/lib/client/constants.js](../dsh-graph-host/lib/client/constants.js) `PLUGIN_VERSION = "1.1.0"`
- [x] 宿主兼容范围：`engines.dsh === peerDependencies["@deepseek-ai/dsh-settings"] === ">=0.2.2-rc.5 <0.2.4-0"`
- [x] 根 [README.md](../README.md)、包内 [dsh-graph-host/README.md](../dsh-graph-host/README.md)（中英）与 [CHANGELOG.md](../CHANGELOG.md) 全部对齐 `v1.1.0`
- [x] 5 个打包产物版本统一 `1.1.0`（`node scripts/pack-packages.mjs --check` 通过）

## 2. 看板目标收口（`v1.1.0` 泳道）

- [x] 全部 **4 / 4** 目标已交付（`delivered`），零结果真空（均有 `results.md`）：
  - `g-635`：独立 Web 看板复用插件前端 + 隔离的人工交付审批（Web 凭据独立，MCP 客户端永远不可审批交付）
  - `g-636`：一次性令牌打开看板（302 一次性交换为会话 Cookie，打开前核验看板实体）
  - `g-638`：外部宿主主管 Skill（Claude Code / Codex / OpenCode）+ 安全 MCP 结果结构
  - `g-642`：DSH `0.2.2-rc.5` / `0.2.3-alpha` 宿主兼容适配 + `503` fail-closed 与 standalone 修复

## 3. 自动化与实机门禁结论

- [x] `bash scripts/build.sh` exit 0
- [x] `./node_modules/.bin/tsc --noEmit -p tsconfig.json` exit 0
- [x] `node scripts/run-tests.mjs` 无参全集自证通过（计数见 §6 原始日志；`tests>0`、`fail=0 skipped=0 cancelled=0 todo=0 exit=0`）
- [x] 宿主兼容实测（矩阵与逐项证据见 [g642-compatibility-investigation.md](g642-compatibility-investigation.md)）：
  - `0.2.2-rc.5`：安装、生命周期（503/401 矩阵）、REST 鉴权、浏览器看板渲染全通（旧证据保留，候选同源）
  - `0.2.3-alpha.2`：静态扫描 + verify 脚本 + 生命周期（硬链接私有栈重跑）全通（旧证据保留）
  - `0.2.3-alpha.3`：静态扫描、verify 脚本、栈形状守卫、生命周期 503/401 矩阵、profile 安装、web boot、匿名 401（API + 页面）、令牌页 303、owner 200（Cookie + `?workspace=`）、看板渲染零错误 —— 全通
- [ ] 原生 macOS 实机验证：v1.1.0 未验证（上一次 macOS 实测记录为 v1.0.0，2026-11-21；README 已如实标注）
- [x] 原生 Windows T1–T5：**PASS 21/0/1**（2026-11-30，`win32/x64`，Node `v24.21.0`，真机包 `sha256:9b14348…`；T3 生命周期 32 步）。tarball 模式下 T1 台账层告警已由仓库根 `--static-only .` 补跑 **PASS 8/0/0（台账 86 项/296 处）** 闭环；H3 真实派发按门禁口径显式跳过，不计作通过。最终包 `sha256:1d87e6…` 仅 README 文案差异，按 [windows-gate-v1.1.0.md](windows-gate-v1.1.0.md) 的说明处理。

## 4. 安装提示（npm ERESOLVE 限制）

- 推荐经 DSH 官方插件安装器（`dsh plugin --profile <name> add dsh-graph`，plugin-manager 路径）安装，该路径已在实测宿主上验证。
- 宿主携带**预发布** cordis（如 `4.2.0-alpha.2`）时，直接用 `npm install` 安装本插件可能因 npm 严格 peer 解析报 `ERESOLVE`（npm 不把预发布版匹配进 caret 范围）。请改用宿主官方安装器；**不把 `--legacy-peer-deps` 写成普通用户推荐**。engines/peer 声明未因此放宽（cordis peer 仍为 `^4.0.2`）。

## 5. 5 包交付产物（由 `release-v1.1.0` 分支候选提交构建产出）

产物位于 `out/`，校验和清单以 `out/SHA256SUMS.txt` 为准：

| npm 包名 | 文件名 | 说明 |
|---|---|---|
| `dsh-graph` | `dsh-graph-1.1.0.tgz` | DSH 插件本体（含 53 工具、二维看板 UI、prompts 与 diagram 资产） |
| `goal-graph-cli` | `goal-graph-cli-1.1.0.tgz` | 跨宿主独立 CLI（`goal-graph`，含 `mcp` stdio 与 `serve`） |
| `goal-graph-service` | `goal-graph-service-1.1.0.tgz` | 独立本地服务与 stdio MCP 运行时（含独立 Web 看板） |
| `goal-graph-skills` | `goal-graph-skills-1.1.0.tgz` | 技能正文与安装器（`goal-graph-skills`，含外部宿主主管 Skill） |
| `goal-graph-mcp` | `goal-graph-mcp-1.1.0.tgz` | 三宿主 MCP 配置生成器（`goal-graph-mcp`） |

## 6. 原始日志与指纹

本候选最终门禁在 `release-v1.1.0` 工作树执行，原始日志保留在 `tmp/`：

- 构建：`bash scripts/build.sh` exit 0（`tmp/release-build.log`）；`node --check dist/lib/client.js` exit 0；`tsc --noEmit` exit 0。
- 全集：`tests=3350 pass=3350 fail=0 skipped=0 cancelled=0 todo=0 exit=0 ms=91565`（`tmp/release-gate-final2.log`）。
- 全集环境：私有 Node `v24.22.3`，私有 rc.3 宿主栈（`G505_HOST_STACK_DIR`/`G507_HOST_STACK_DIR` 指向 `tmp/host-stack-rc3-shim/.../@deepseek-ai`），私有 esbuild 依赖（`DSH_GRAPH_BUILD_DEPS`），真实宿主 renderer（`DSH_SYSTEM_PROMPT_PATH`）；无 skip。
- 打包：`node scripts/pack-packages.mjs --tarballs` exit 0（`tmp/pack-final.log` / 最终复跑 `tmp/pack-windows.log`）；五个 `out/*.tgz` 的 sha256 见 `out/SHA256SUMS.txt`。
- 说明：`tmp/` 为本地证据目录，不提交；发布前由负责人按上列路径对账。

## 7. 发布操作命令（须由负责人人工核对后执行）

```bash
# ① 合入 main 并打 v1.1.0 tag 后推送远端
git push origin main
git push origin v1.1.0

# ② 按序发布 5 个 npm 包（全部使用本候选树构建出的 out/*.tgz）
npm publish out/dsh-graph-1.1.0.tgz --access public
npm publish out/goal-graph-cli-1.1.0.tgz --access public
npm publish out/goal-graph-service-1.1.0.tgz --access public
npm publish out/goal-graph-skills-1.1.0.tgz --access public
npm publish out/goal-graph-mcp-1.1.0.tgz --access public

# ③ （可选）创建 GitHub Release
gh release create v1.1.0 out/*.tgz out/SHA256SUMS.txt \
  --title "v1.1.0" \
  --notes-file docs/release-notes-v1.1.0.md
```
