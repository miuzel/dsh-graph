# v1.7.0 原生 Windows 冒烟门禁记录

> ⚠️ 本记录针对上一构建 `dsh-graph-1.7.0.tgz`（sha256 `6781a8e3…969d`）。其后纳入 g-735 返工修复（`252ac45`）并重新构建/打包，**最终包 sha256 `65d27bca…6dcf` 尚未在原生 Windows 实测，需重跑 T1–T5**。

## 被测安装包（最终发布版，通过）

- 安装来源：`dsh-graph-1.7.0.tgz`（实际版本 `1.7.0`）
- 产物指纹：`sha256:6781a8e3176aaa64fb34b3578d9d38ff4ddf4244f83715ffe6c7df392eff969d`（2617722 B，120 文件；与 `out/SHA256SUMS.txt` 一致）
- 平台：原生 Windows `win32/x64`，Node `v24.21.0`
- 运行时间：2026-12-23（Asia/Shanghai）
- 结果：**PASS 通过 21 / 失败 0 / 告警 1**

| 项 | 结果 |
| --- | --- |
| T1 静态门禁 | 通过（tarball 内只有编译产物，台账层未对账 ⇒ 唯一告警） |
| T2 安装 | 通过 |
| T3 核心运行时 | 通过（T3 生命周期=32 步，g-427 形态 8 步、每步盘面断言） |
| T4 实例启动 | 通过 |
| T5 REST 冒烟 | 通过 |
| 总判定（通过 / 失败 / 告警） | 通过 21 / 失败 0 / 告警 1，PASS |
| tarball 模式 T1 台账告警 | `T1 · OS 调用点覆盖清单（台账层）— 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）` |
| 仓库根 `--static-only .` 台账补跑 | **通过 8 / 失败 0 / 告警 0 PASS**；台账=95 项 / 315 处命中（忽略 0 行，未登记即判红） |

- 派发可用：零硬编码 shell 名（接线齐备）
- harness 组合矩阵：`H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS`（**5/6 通过，1 项显式跳过**）
- 启动日志：`C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1798030392923\_smoke\dsh-web.log`

## T1 台账告警的闭环

在原生 Windows 上安装的是**发布 tarball**，包内只有编译产物（`core/*.js`），没有 `core/*.ts` 源码，所以台账层（OS 调用点覆盖清单）无法在 tarball 模式下对账——这就是那次唯一的告警，**不是失败**。

主管随后在**仓库根**（`v1.7.0-rel` worktree `.worktrees/v1.7.0-rel`，文档提交 `f7fbad0`）补跑了台账核对：

```
$ node scripts/win-smoke-test.mjs --static-only .
通过 8 项，失败 0 项，告警 0 项。
台账=95项/315处命中（忽略0行，未登记即判红）
```

⇒ 台账层结论 **8/0/0 PASS**，T1 告警已闭环。故本版 Windows 的完整口径是 **21 PASS + 台账 8/0/0**。

## H 组合矩阵

| 项 | 结果 | 说明 |
| --- | --- | --- |
| H1 | PASS | — |
| H2 | PASS | — |
| H3 | **SKIP** | 显式跳过：该项需要真机/实例（具体宿主实例条件），冒烟环境不具备，故不判通过也不判失败 |
| H4 | PASS | — |
| H5 | PASS | — |
| H6 | PASS | — |
| 合计 | **5/6 通过** | 1 项显式跳过 |

> H3 是**显式跳过**（SKIP），不是静默漏跑；合计数按「通过 / 总项」记为 5/6，跳过的 1 项不计入通过。

## 原始回传报告（负责人原文照抄）

```
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-1.7.0.tgz (实际版本 1.7.0)
产物指纹=sha256:6781a8e3176aaa64fb34b3578d9d38ff4ddf4244f83715ffe6c7df392eff969d  2617722 B
结果=PASS 通过21/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）  派发可用=零硬编码 shell 名（接线齐备）  H组合=5/6 通过，1 项显式跳过（需真机/实例）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1798030392923\_smoke\dsh-web.log
```
