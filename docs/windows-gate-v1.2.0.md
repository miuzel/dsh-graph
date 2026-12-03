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

> **补跑时的环境差异说明（如实记录，不冒充通过）**：该次 Linux 补跑整体判 FAIL（6 通过 / 2 失败），失败项为 H1/H2，原因是扫描到了本机 DSH 安装目录下的**未登记工具插件** `@deepseek-ai/dsh-tool-registry-native` 与 `@deepseek-ai/dsh-tool-registry-ptc`（DSH 0.2.3-alpha.3 新增），并非 Windows 平台问题。证据：
> - Windows 真机上同一脚本的 H1/H2 **均 PASS**（组合来源 105 个声明文件，扫描面为 `C:\Users\mingxuan\.dsh\profiles`）
> - Linux 补跑扫描到 68 个声明文件，来源为 npx 全局安装目录
> - 台账层判定（86/296/0）与 H1/H2 无关，两个平台一致
>
> 该差异属宿主工具插件登记表的覆盖缺口，不是本版引入的回归；若后续要让跨平台补跑也全绿，需把上述两个插件登记进 `DSH_TOOL_PLUGIN_REGISTRY`。

## 结论

原生 Windows T1–T5 **通过**（PASS 21/0/1）。台账核心指标（86 项 / 296 处 / 忽略 0）已在 Linux 侧补跑闭环；补跑中的 H1/H2 判红已查明为宿主工具插件登记缺口（Windows 真机同项 PASS），与本版改动无关，如实留痕不冒充通过。H3 真实派发仍按门禁口径显式跳过，不计作 Windows 通过项。
