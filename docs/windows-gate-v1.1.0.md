# v1.1.0 原生 Windows 冒烟门禁记录

- 时间：2026-11-30（Asia/Shanghai）
- 平台：原生 Windows `win32/x64`，Node `v24.21.0`
- 安装来源：`dsh-graph-1.1.0.tgz`
- 产物指纹：`sha256:9b143483e96f15379e1aaf4186bc6ced8b563e9acb47c3ee2edd6c7986e96dae`（2185814 B）
- 结果：**PASS，通过 21 项，失败 0 项，告警 1 项**

## 最终发布物重打包说明

Windows 真机跑的是上列 `9b1434…` 包。随后只更新了包内 README 的 Windows 状态文字并重新打包，最终 `dsh-graph-1.1.0.tgz` 为 `sha256:1d87e6ea26138806979de84134a81df9c93da0dee37d2d925e64f314e34fa212`（2186056 B）。两次包的产品/运行时文件相同，差异仅为 README 文案；若发布流程要求 Windows 报告与最终包哈希逐字绑定，应在最终包上再跑一次 `win-smoke-test.mjs --tarball`。

## 覆盖

- T2 安装、T3 核心运行时、T4 实例启动、T5 REST 冒烟：通过
- T3 生命周期：32 步（g-427 形态 8 步，每步盘面断言）
- 派发可用：零硬编码 shell 名（接线齐备）
- H 组合：5/6 通过，1 项显式跳过（H3 需真机/实例派发，不冒充通过）

## 唯一告警及闭环

告警来自 T1 台账层：tarball 模式发布包内只有编译产物，没有 `core/*.ts` 产品源码，因此该次安装验收未做源码台账对账。

已在 release worktree 仓库根用干净环境补跑：

```bash
node scripts/win-smoke-test.mjs --static-only .
```

结果：**PASS 通过 8/0/0**；台账 86 项、296 处命中、忽略 0 行（未登记即判红）。该检查本身跨平台，台账内容与 tarball 产品源码同源。

## 结论

原生 Windows T1–T5 **通过**；唯一告警已由仓库根 `--static-only` 台账检查闭环。H3 真实派发仍按门禁口径显式跳过，不计作 Windows 通过项。
