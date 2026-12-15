# v1.3.1 原生 Windows 冒烟门禁记录

## 被测安装包（通过）

- 安装来源：`dsh-graph-1.3.1.tgz`（实际版本 `1.3.1`）
- 产物指纹：`sha256:6a161675d50a3ca2a44a99421cec2765b41eba58fbf1bb83d7f04c97c6fdc466`（2344124 B，99 文件；与 `out/SHA256SUMS.txt` 一致）
- 平台：原生 Windows `win32/x64`，Node `v24.21.0`
- 运行时间：2026-12-16（Asia/Shanghai）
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
| 仓库根 `--static-only .` 台账补跑 | **通过 8 / 失败 0 / 告警 0 PASS**；台账=93 项 / 307 处命中（忽略 0 行，未登记即判红） |

- 派发可用：零硬编码 shell 名（接线齐备）
- harness 组合矩阵：`H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS`（**5/6 通过，1 项显式跳过**）
- 启动日志：`C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1797369350930\_smoke\dsh-web.log`

## T1 台账告警的闭环

在原生 Windows 上安装的是**发布 tarball**，包内只有编译产物（`core/*.js`），没有 `core/*.ts` 源码，所以台账层（OS 调用点覆盖清单）无法在 tarball 模式下对账——这就是那次唯一的告警，**不是失败**。

主管随后在**仓库根**（有源码的树）补跑了台账核对：

```
$ node scripts/win-smoke-test.mjs --static-only .
通过 8 项，失败 0 项，告警 0 项。
台账=93项/307处命中（忽略0行，未登记即判红）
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
安装来源=dsh-graph-1.3.1.tgz (实际版本 1.3.1)
产物指纹=sha256:6a161675d50a3ca2a44a99421cec2765b41eba58fbf1bb83d7f04c97c6fdc466  2344124 B
结果=PASS 通过21/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）  派发可用=零硬编码 shell 名（接线齐备）
     H组合=5/6 通过，1 项显式跳过（需真机/实例）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1797369350930\_smoke\dsh-web.log
```

## ⚠️ 被测包与最终发布版的差异（必须如实记）

Windows 真机验证的是 **`6a161675…`（2344124 B）**。该包由 `g-684-att-03` 候选树（`5265dde`）构建，是**回填 README 平台状态之前**的产物。

真机 PASS 之后，本目标（`g-687`）只回填了文档：

- 根 `README.md`、`dsh-graph-host/README.md`（中英双语）的 Windows 平台状态行
- 新增本文档并更新 README 指向
- `docs/release-checklist-v1.3.1.md` 回填 Windows 结果

README 是发布包内资产，所以**重打包后 tarball 的 sha256 必然变化**。差异范围仅限 README 与文档，**产品代码与客户端产物逐字节未变**。证明见下节。

## 差异证明：代码文件未变

在新旧两次打包产出的 tarball 内，逐个比对代码文件的 sha256（实测，非推断）：

| 文件 | 旧包 `6a161675…` | 新包 `286c18aa…` | 一致 |
| --- | --- | --- | --- |
| `package/lib/client.js` | `512051261f747fd0…` | `512051261f747fd0…` | ✅ 逐字节一致 |
| `package/core/**`（23 个文件） | 见下 | 见下 | ✅ 全 23 个文件 sha256 一致 |

实跑比对命令与结果（在同一棵工作树内、先旧后新各打一次包，再逐一比对）：

```bash
# ① 旧包：git stash 掉 README 改动 → 构建 → 打包（复现负责人真机所装的包）
git stash push -m g687-backfill-docs -- README.md dsh-graph-host/README.md
bash scripts/build.sh && node scripts/pack-packages.mjs && node scripts/pack-packages.mjs --tarballs
cp out/dsh-graph-1.3.1.tgz tmp/pre/dsh-graph-1.3.1.tgz
```

```bash
# ② 新包：git stash pop 恢复 README 回填与本文档 → 重新构建 → 打包
git stash pop
bash scripts/build.sh && node scripts/pack-packages.mjs && node scripts/pack-packages.mjs --tarballs
```

实跑输出：

- 旧包复现：`sha256=6a161675d50a3ca2a44a99421cec2765b41eba58fbf1bb83d7f04c97c6fdc466  bytes=2344124  files=99` —— 与负责人真机安装的那份**同字节**。
- 新包：`sha256=286c18aa8a281202769c339f0f80b57e2dfe110165efcec01927145e704296d7  bytes=2344569  files=99`。
- `sha256sum` 两包 `lib/client.js` ⇒ 两侧均为 `512051261f747fd065cf7aaba2b1f6b5762912c36d5efb964389a39ba4549b05`，**相同**。
- 两包 `core/**` 全量 sha256 清单 `diff` ⇒ **零差异**（23 个文件）。
- 两包全树 `diff -rq` ⇒ **只有 `README.md` 一处不同**；两包文件数均为 99（`docs/` 不进发布包，故新增的本文档不影响 tarball）。

结论：`dist/lib/client.js` 与 `dist/core/**` 在两次打包之间 **sha256 完全一致**，两包唯一差异是发布包内的 `README.md` 平台状态文字 ⇒ 真机结论可归于最终发布版的产品代码面。

## Linux / WSL2 全集门禁（参考，不能替代 Windows 真机）

无参 `node scripts/run-tests.mjs` 在本候选树（回填 README + 本文档后）的实测退出码与计数逐条登记于 `docs/release-checklist-v1.3.1.md` §5.1；Linux/WSL2 全绿不构成 Windows 真机证据。

## 结论

`dsh-graph-1.3.1.tgz`（指纹 `6a161675…`，2344124 B）的原生 Windows 门禁结果：**PASS 通过 21 / 失败 0 / 告警 1**（2026-12-16 负责人真机回传）；唯一告警为 tarball 模式 T1 台账层未对账，已由仓库根 `--static-only .` 补跑 **8/0/0 PASS（台账 93 项 / 307 处）** 闭环；H 组合 5/6（H3 显式跳过，需真机/实例）。最终发布版仅在此基础上回填了 README 平台状态文字与本文档，产品代码与客户端产物逐字节未变（上节实测比对）。
