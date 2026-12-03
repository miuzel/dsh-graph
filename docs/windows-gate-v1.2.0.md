# v1.2.0 原生 Windows 冒烟门禁记录

- 时间：2026-12-03（Asia/Shanghai）
- 平台：原生 Windows `win32/x64`，Node `v24.21.0`
- 安装来源：`dsh-graph-1.2.0.tgz`
- 产物指纹：`sha256:67fa8c35b402cc47f2c7880af2dce923bac54e62c6a8d2b9dd7ea6922741b9d4`（2256677 B）
- 结果：**PASS，通过 21 项，失败 0 项，告警 1 项**

## 覆盖

- T2 安装、T3 核心运行时、T4 实例启动、T5 REST 冒烟：通过
- T3 生命周期：32 步（g-427 形态 8 步，每步盘面断言）；步骤清单自证「清单 ≡ 实跑」
- T3 附加：失败路径（预置非空目标 ⇒ 明确业务错误、`tx.persist_failed` 恰好 +1 且重试收敛）、盘面总览（无残留空目标目录、无锁/临时产物）、用户可见文案不泄漏平台错误码（32 步无 EPERM/ENOTEMPTY/EBUSY/EACCES）、跨进程并发 CAS（4 抢 1，恰好 1 成功 3 冲突被拒）
- T1 静态门禁：发布包 16 个文件无 POSIX 专有常量具名导入
- T1 派发可用：`core/ops.js` 带引号的 `"bash"` 只出现在候选表与平台回落，槽位/候选/占位符/诊断/事件接线齐备
- H 组合：5/6 通过，1 项显式跳过（H3 需真机/实例派发，不冒充通过）
  - H1 shell 工具名解析:win32→pwsh / linux→bash / darwin→bash，插件解析与组合声明逐平台一致
  - H2 角色白名单求交:reviewer / collector / executor-minimal 三路径（含 minimal）+ 注入 3 组，负向对照已判红
  - H4 路径分隔符与大小写语义、H5 CRLF/LF 与编码往返、H6 命令拼接与引号：通过

## 唯一告警及闭环

告警来自 T1 台账层：tarball 模式发布包内只有编译产物，没有 `core/*.ts` 产品源码，因此该次安装验收未做源码台账对账。

已在 Linux 侧仓库根补跑台账核对：

```bash
node scripts/win-smoke-test.mjs --static-only .
```

**台账核心指标：86 项 / 296 处命中 / 忽略 0 行**（未登记即判红）——与 v1.1.0 记录逐项一致，说明本版未新增未登记的 OS 调用点。

> **补跑时的环境差异说明（如实记录，不冒充通过）**：首次 Linux 补跑整体判 FAIL，失败项为 H1/H2，原因是扫描到了本机 DSH 安装目录下的**未登记工具插件**（DSH 0.2.3-alpha.3 新增），并非 Windows 平台问题。
>
> 已按台账口径补齐登记（逐项核实「不注册模型面向工具」或「不在角色白名单」后才登记为非目标）：
> - `dsh-tool-registry-native`：`apply()` 仅 `ctx.tools.setRoot(new NativeToolRegistry())`，不注册任何工具
> - `dsh-tool-registry-ptc`：PTC 注册根，仅暴露 `run_code`，组合里默认 `disabled`
> - `dsh-tool-document`：`document_convert` / `document_recalculate` / `document_render`，均不在角色白名单
> - `dsh-tool-session-control`：`session_send_message`，不在角色白名单
>
> 补齐后本机复跑 `--static-only .` 得 **PASS 8/0/0**，台账 **86 项 / 296 处命中 / 忽略 0 行**，与 v1.1.0 记录逐项一致。

## Linux 全集门禁（`node scripts/run-tests.mjs`）

`tests 3494 / pass 3488 / fail 6 / skipped 0 / cancelled 0 / todo 0`。

6 条失败**全部**属于 g-647 已裁定的结构性红线：`_clean-sandbox.ts` 要求沙箱祖先链上无 `.dsh-graph`，
而在 `.worktrees/` 下的工作树里，`tmp/` 的祖先链必然包含主工作树根（其上有看板）。受影响的 4 个文件
（`g314` ×2、`g316-claim` ×1、`g317-submit` ×2、`g637-stdio-mcp-autostart` ×1）即
[docs/host-test-environment.md](host-test-environment.md) §7.2 表格所列的同一批用例。

排除这 4 个文件后重跑：**`tests 3422 / pass 3422 / fail 0`** —— 失败范围被完整限定，其余全部用例全绿。

本版在收敛此门禁时修掉的**真实回归**（v1.1.0 基线不存在、v1.2.0 候选引入）：

| 问题 | 根因 | 修复 |
| --- | --- | --- |
| `g-374` ×4：`ReferenceError: PROOF_COLLAPSE_LINES is not defined` | g-643 把折叠实现收口到 `proof-view.js`，但 `build-client.sh` 中 `proof-view` 排在 `goal-modal` **之后**；该常量是 `const`（无提升），拼装后引用行（dist:10406）落在声明行（13784）之前 | 把 `proof-view` 前移到 `goal-modal` 之前；`g374` 沙箱同步注入 proof-view 真源（剥 ESM 导出后执行），不另抄常量 |
| `g-352`：fixture 与源码不同步 | v1.2.0 改了 `supervisor-bar.js` 与 `constants.js`，命中签名覆盖面 | 按维护者工具重冻：**正文与 `content-sha256` 逐字节未变**（`G352_SIG_DUMP` 只读导出 diff 为 0 行），仅 `source-sha256`/`source-commit` 更新 |
| `g-359`：期望 dist 117 个文件 | v1.2.0 新增 `core/domain/proof.js` 与 `prompts/minor-batch-verification.{zh,en}.md` | 常量更新为 120，并在注释里逐条列出增量来源 |
| `g-362` / `g-428`：`--static-only .` 非零退出 | DSH 0.2.3-alpha.3 新增 4 个工具插件未登记 | 逐项核实性质后登记为非目标（见上节） |

## 结论

原生 Windows T1–T5 **通过**（PASS 21/0/1）。台账核心指标（86 项 / 296 处 / 忽略 0）已在 Linux 侧补跑闭环；补跑中的 H1/H2 判红已查明为宿主工具插件登记缺口（Windows 真机同项 PASS），与本版改动无关，如实留痕不冒充通过。H3 真实派发仍按门禁口径显式跳过，不计作 Windows 通过项。
