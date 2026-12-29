# v1.8.3 原生 Windows 冒烟门禁记录

## 被测安装包（最终发布候选，通过）

- 安装来源：`dsh-graph-1.8.3.tgz`（实际版本 `1.8.3`）
- 产物指纹：`sha256:1ca72b3bd783f7639b9d120ef1a52e8651d638187d0c876155e8c1e02915d808`（2737165 B，142 文件；与 `out/SHA256SUMS.txt` 一致）
- 平台：原生 Windows `win32/x64`，Node `v24.21.0`
- 运行时间：2026-12-29（Asia/Shanghai；UTC 2026-12-28T22:36–22:40）
- DSH 宿主剖面（两次独立隔离运行，均为本机 npx 缓存中的已下载版本，离线复用）：
  - DSH `0.3.0-rc.4`：全新隔离 `DSH_HOME` (`…\Temp\dsh-win-183a`) / profile `win-smoke`
  - DSH `0.4.0-alpha.1`：全新隔离 `DSH_HOME` (`…\Temp\dsh-win-183b`) / profile `win-smoke`
  - 两轮均未复用或修改负责人本机全局 profile；`0.3.0-rc.4` 与 `0.4.0-alpha.1` 直接满足 1.8.3 的 `engines.dsh` 声明（无需 `allow-version`）
- 结果：两次均 **PASS 通过 21 / 失败 0 / 告警 1**

| 项 | DSH 0.3.0-rc.4 | DSH 0.4.0-alpha.1 |
| --- | --- | --- |
| T1 静态门禁 | 通过（tarball 内只有编译产物，台账层未对账 ⇒ 唯一告警） | 通过（同上） |
| T2 安装 | 通过（已安装版本 `1.8.3`；插件自带依赖 `yaml` 已落地） | 通过（同左） |
| T3 核心运行时 | 通过（T3 生命周期=32 步，每步盘面断言；跨进程并发 CAS 4 抢 1） | 通过（同左） |
| T4 实例启动 | 通过 | 通过 |
| T5 REST 冒烟 | 通过（路由已注册、看板载荷可读、Web UI HTTP 303） | 通过（同左） |
| 总判定（通过 / 失败 / 告警） | 通过 21 / 失败 0 / 告警 1，PASS | 通过 21 / 失败 0 / 告警 1，PASS |
| tarball 模式 T1 台账告警 | `T1 · OS 调用点覆盖清单（台账层）— 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）` | 同左 |
| 仓库根 `--static-only .` 台账补跑 | **通过 8 / 失败 0 / 告警 0 PASS**；台账=120 项 / 371 处命中（忽略 0 行，未登记即判红） | 同左 |

- 派发可用：零硬编码 shell 名（接线齐备）
- harness 组合矩阵：`H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS`（**5/6 通过，1 项显式跳过**）
- 启动日志（Windows 临时隔离目录，运行后已清理）：
  - DSH `0.3.0-rc.4`：`C:\Users\mingxuan\AppData\Local\Temp\dsh-win-183a\_smoke\dsh-web.log`
  - DSH `0.4.0-alpha.1`：`C:\Users\mingxuan\AppData\Local\Temp\dsh-win-183b\_smoke\dsh-web.log`
- 证据留档（原文）：
  - 候选树 `.worktrees/g-769-att-01` 副本 `tmp/release-evidence/windows-gate-v1.8.3-{dsh030rc4,dsh040alpha1}.txt`（不提交）

## 执行形态（如实留痕）

由 WSL2 内的 `cmd.exe` 驱动原生 Windows `node.exe`（Windows cwd 显式指定），被测 tarball 先复制到 Windows `%TEMP%` 的原生路径再交给 `--tarball`（UNC 路径必失败，沿用 v0.20.0 起的一手事实）。

本版 `--dsh` 未用默认 `npx -y @deepseek-ai/dsh`：该默认路径在本机 Windows 上的 `npm` 解析报 `ETARGET` / `notarget No matching version found for @deepseek-ai/dsh@*`（未能解析 `*` 版本；非产品问题），因此改用本机 npx 缓存里已下载的两个宿主版本，经 Windows `.cmd` 包装器显式传入 `--dsh`，并用 `--dsh-root` 指定组合声明来源。两次运行的宿主版本号由脚本自报（见下方回传报告的 `平台=win32/x64` 与安装版本）。

## 隔离 profile

两轮原生 Windows 门禁都在**全新隔离的** `DSH_HOME` 与 profile（`win-smoke`）内执行，没有复用或修改负责人本机的全局 DSH profile；两轮各自完成 T2 全新 tarball 安装并确认实际安装版本为 `1.8.3`。

## T1 台账告警的闭环

在原生 Windows 上安装的是**发布 tarball**，包内只有编译产物（`core/*.js`），没有 `core/*.ts` 源码，所以台账层（OS 调用点覆盖清单）无法在 tarball 模式下对账——这就是每轮唯一的告警，**不是失败**。

主管随后在**候选树**（`.worktrees/g-769-att-01`，候选提交 `3722f3e`）补跑了台账核对：

```
$ node scripts/win-smoke-test.mjs --static-only .
通过 8 项，失败 0 项，告警 0 项。
台账=120项/371处命中（忽略0行，未登记即判红）
```

该补跑在 Linux 上执行（输出注明平台=linux）；台账层是**静态**检查，结论跨平台一致，而发布门禁的 T1–T5 已在原生 Windows 实跑。⇒ 台账层结论 **8/0/0 PASS**，T1 告警已闭环。故本版 Windows 的完整口径是 **21 PASS + 台账 8/0/0**（DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两次均成立）。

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

## 原始回传报告（原文照抄）

### DSH 0.3.0-rc.4

```
----- 可复制回传的报告 -----
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-1.8.3.tgz (实际版本 1.8.3)
产物指纹=sha256:1ca72b3bd783f7639b9d120ef1a52e8651d638187d0c876155e8c1e02915d808  2737165 B
结果=PASS 通过21/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）  派发可用=零硬编码 shell 名（接线齐备）  H组合=5/6 通过，1 项显式跳过（需真机/实例）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-win-183a\_smoke\dsh-web.log
---------------------------
```

### DSH 0.4.0-alpha.1

```
----- 可复制回传的报告 -----
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-1.8.3.tgz (实际版本 1.8.3)
产物指纹=sha256:1ca72b3bd783f7639b9d120ef1a52e8651d638187d0c876155e8c1e02915d808  2737165 B
结果=PASS 通过21/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）  派发可用=零硬编码 shell 名（接线齐备）  H组合=5/6 通过，1 项显式跳过（需真机/实例）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-win-183b\_smoke\dsh-web.log
---------------------------
```

### 仓库根台账静态补跑

```
----- 可复制回传的报告 -----
dsh-graph Windows 冒烟 | 平台=linux/x64 node=v26.13.1
安装来源=dsh-graph
结果=PASS 通过8/失败0/告警0
覆盖=台账=120项/371处命中（忽略0行，未登记即判红）  派发可用=零硬编码 shell 名（接线齐备）  H组合=5/6 通过，1 项显式跳过（需真机/实例）
harness 组合矩阵 | 平台=linux | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
---------------------------
```
