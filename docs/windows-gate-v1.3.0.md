# v1.3.0 原生 Windows 冒烟门禁记录

- 时间：**待负责人复跑**（最终 1.3.0 发布包）
- 平台：原生 Windows `win32/x64`（待复跑）
- 安装来源：`dsh-graph-1.3.0.tgz`
- 产物指纹：`sha256:954f7e1189958cc9eb6381d981950eb183a31e7ea0ce4524a49e488016be4802`（2347579 B，99 文件；来自 `out/SHA256SUMS.txt`）
- 结果：**⚠️ 待负责人在原生 Windows 复跑 —— 最终 1.3.0 tarball 的 Windows 结果尚未取得，本页不填写任何数字**

## 占位：待负责人复跑后回填

| 项 | 结果 |
| --- | --- |
| T1 静态门禁 | 待复跑 |
| T2 安装 | 待复跑 |
| T3 核心运行时 | 待复跑 |
| T4 实例启动 | 待复跑 |
| T5 REST 冒烟 | 待复跑 |
| 总判定（通过 / 失败 / 告警） | 待复跑 |
| tarball 模式 T1 台账告警 | 待复跑 |
| 仓库根 `--static-only .` 台账补跑 | 待复跑 |

## 上一次记录（1.3.0-alpha 试用包，不是最终 1.3.0 包）

- 安装来源：`dsh-graph-1.3.0-alpha.tgz`（sha256 `7a3eca16…`，含关照弹窗浅色主题修复）
- 结果：**静态 8/0/0 + 完整冒烟 21/0/1 PASS**
- 说明：bump 到 `1.3.0` 后 tarball 已重新生成（见上指纹），上述结果**不能**冒充最终 1.3.0 发布包的 Windows 门禁结论。

## 复跑命令（建议）

在原生 Windows 上使用最终 `out/dsh-graph-1.3.0.tgz`（绝对路径）：

```bash
node scripts/win-smoke-test.mjs --tarball <绝对路径>/dsh-graph-1.3.0.tgz
node scripts/win-smoke-test.mjs --static-only .
```

期望（以负责人实跑输出为准）：平台 `win32/x64`；T1–T5 覆盖；H3 真实派发按门禁口径显式跳过，不计作通过。

## Linux / WSL2 全集门禁（参考，不能替代 Windows 真机）

`node scripts/run-tests.mjs`（无参）：`tests 3703 / pass 3697 / fail 6 / skipped 0 / cancelled 0 / todo 0`。

6 条失败**全部**属于已裁定的结构性红线：`_clean-sandbox.ts` 要求沙箱祖先链上无 `.dsh-graph`，而在 `.worktrees/` 下的工作树里，`tmp/` 的祖先链必然包含主工作树根（其上有看板）。受影响文件（`g314`×2、`g316`×1、`g317`×2、`g637`×1）即 [docs/host-test-environment.md](host-test-environment.md) §7.2 表格所列的同一批用例。其余用例全绿；基线（v1.3.0-test @ f2a6334）失败集合与本版一致，无新增回归。

## 结论

最终 `dsh-graph-1.3.0.tgz` 的原生 Windows 门禁结果：**待负责人在原生 Windows 复跑（UNVERIFIED）**。
上一次 `1.3.0-alpha` 试用包结果仅作历史参考（静态 8/0/0 + 完整冒烟 21/0/1 PASS），不作为最终 1.3.0 包的通过证据。
