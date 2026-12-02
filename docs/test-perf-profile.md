# 测试套件性能剖析（g-653）

> 采集环境：Node v26.13.1 / Linux WSL2 / `os.availableParallelism()` = 20（采集期间 3 次全量并发
> 曾令 loadavg 升至 ~20）。采集树 `.worktrees/g-653-att-01`，HEAD = **`b2ad283`**。
> （`b2ad283` 是 `b2b1c7b` 的**直接子提交**，二者 diff 只含本文档本身 `docs/test-perf-profile.md`，
> 故采集数据对两棵树等价；本文统一以 `b2ad283` 为采集基线。核对命令见 §8。）
> **本文标注「实测」的耗时全部来自真实运行**（原始数据与采集脚本见文末「可复现」）。
> 全文**不含**给估算值套「实测」口径的表述；凡属推算或跨环境外推，均已就地标注口径。

## 0. 一句话结论

`node --test` **本来就是并行的**（默认 `--test-concurrency` = availableParallelism−1 = **19**），
`run-tests.mjs` 不传该参数**不是缺陷**：默认已把 307.5s 的串行工作量压到 52.0s（5.92×）。
真正的耗时不在并行度，而在 **4 个用例吃掉约 42% 的用例工时**（112.64s / 268.5s，c1 真串行事件口径），
其中 3 个是等真实 30s 预算定时器、1 个是故意等满 20s 超时。

> **本结论在 shakedown 口径下成立**：「4 个用例 / 3 个等 30s + 1 个等 20s」是对 **shakedown 层**
> （220 文件 / 2660 用例）的刻画。integration / full 的文件集合更大（277 / 284），其中同样含这几例，
> 但本文**未**对 integration / full 做逐用例工时排名，故不把这组占比外推到其它层。

> **§0 这组占比只走一条口径**：分子分母**都**取自 `shake-c1.events.ndjson`（真串行、无重叠）里
> 逐用例 `duration_ms` 的加总 268.5s。本文**不再**把它与「逐文件隔离计时」的 290.4s 相除
> （那会把分子换成一种口径、分母换成另一种，历史草稿里的「113.5/290.4=39.0%」即犯此病，**已废弃**）。
> 两条口径各自的占比见 §3，二者不互相引用。复算命令见 §8。

> **分母口径**：本文「串行工时」统一取**逐文件隔离计时**的用例总和 **290.4s**（每个文件单独起
> `node --test`，见 §2/§8）。**不要把它与另外两个不同口径的数混用**：
> - **c8 档 `caseSum` = 312.6s**：`caseSum` 指「并发档里把每个用例的 `duration_ms` 逐条相加」，
>   **不是墙钟**。并发档 `shake-c8` 的真实墙钟是 **55.2s**（`wallMs` 55 165ms；runner 汇总 `duration_ms` 55 096.6ms，
>   即常引的「55.1s」）。
>   同一档里用例总和 312.6s 远大于墙钟 55.2s，正是因为多个文件在同时跑、各用例的 `duration_ms` 相互重叠；
>   且并发负载会挤占单用例而使其变慢，所以并发档 `caseSum` **既不是墙钟、也不是干净的串行工时**，不可当分母。
> - **c1 串行原始事件复算用例总和 268.5s**：真串行，但采样档位与隔离计时不同，差 21.9s 属噪声量级。

## 1. 各层实测总耗时

每层用 `run-tests` 同口径（`--test` + spec + 事件通道）实跑，`duration_ms` 取 runner 汇总。

| 层 | 文件数 | tests | pass | fail | duration_ms | 备注 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| shakedown | 220 | 2660 | 2656 | 4 | 51 903 | 默认并发（=19） |
| integration | 277 | 3386 | 3367 | 19 | 62 740 | 默认并发 |
| full | 284 | 3455 | 3434 | 21 | 95 889 | 默认并发 |
| everything | **287** | — | — | — | **未实测** | `everything ⊃ full`，**多 3 个 microTests**（见下注）。**本机未单独跑 everything**，故无任何整层耗时读数；左侧「284/3455/21/95 889」属 full 层，**不得**当作 everything |

> **everything 与 full 不是同一文件集合**（此前「与 full 同文件集合」的表述**是事实错误，已删**）：
> `node scripts/test-tier.mjs everything --list | grep -c 'test\.ts$'` = **287**，
> `node scripts/test-tier.mjs full --list | grep -c 'test\.ts$'` = **284**；两者差集恰为 3 个文件：
> `g434-script-var-multibyte-guard.test.ts`、`g614-readme-gate-scope.test.ts`、`guide-format-g340.test.ts`。
> 真源是 `core/tests/tier-manifest.json` 的 `microTests` 段（`description` 原文：「…**仅挂 everything**…
> full **排除**它们（守卫逐项核验）」），`full-default.json` 的 `byFile`（284 个键）也不含这 3 个。
>
> ⇒ **本表 4 行中只有前 3 行来自实测**；everything 一行的耗时是「未实测」。若需要该读数，采集方法与其余层同口径：
> `node tmp/perf/collect.mjs --tier everything --tag everything-default`（会产出 `tmp/perf/results/everything-default.json`）。
> 任何「everything 总耗时 ≈ full」的说法都属**外推**，本文不作该结论。

> fail 数非零是**本机既有环境红**，与并行无关（见 §5）：`g316/g317/g637`（沙箱祖先链）、
> `g314/g359/g362/g374/g428/g650` 等。本文只记录耗时，不修这些红。

## 2. 单文件耗时排名（隔离计时 top 20）

方法：每个文件**单独起一个 `node --test` 进程**（并发 6 跑采集，不影响单文件读数）。
产物：`tmp/perf/results/file-times-shakedown.json`；「wall (s)」= 字段 `wallMs/1000`，
「最慢单例 (s)」= 字段 `maxCaseMs/1000`，「用例数」= 字段 `cases`。复算见 §8 第 1 段。

| # | 文件 | wall (s) | 用例数 | 最慢单例 (s) |
| ---: | --- | ---: | ---: | ---: |
| 1 | g612-att009-budget-fields | 35.19 | 6 | 30.36 |
| 2 | g612-d2-old-outcome-multitarget | 32.08 | 1 | 31.79 |
| 3 | g612-d1-budget-edit-after-care | 31.12 | 1 | 30.82 |
| 4 | g507-evidence-collect | 20.16 | 7 | 20.02 |
| 5 | g612-att011-start-budget-race | 10.76 | 8 | 3.40 |
| 6 | g316-claim | 8.25 | 22 | 2.32 |
| 7 | g315-sync-projection | 7.28 | 26 | 1.18 |
| 8 | g317-submit | 6.72 | 24 | 0.99 |
| 9 | inject-handoffs | 6.44 | 42 | 0.31 |
| 10 | g612-pause-resume-budget-field | 5.77 | 13 | 0.79 |
| 11 | g612-idle-cold-resume | 5.18 | 8 | 1.03 |
| 12 | g436-review-wiring | 4.30 | 20 | 0.83 |
| 13 | worktree | 4.02 | 27 | 0.28 |
| 14 | g474-baseline | 3.90 | 14 | 0.34 |
| 15 | inject-cards | 3.73 | 13 | 0.56 |
| 16 | g505-keepalive | 3.69 | 33 | 0.64 |
| 17 | g311-review-policy | 3.16 | 23 | 1.26 |
| 18 | g406-dispatch-isolation-verdict | 3.13 | 10 | 0.86 |
| 19 | g612-budget-cooldown-fake-clock | 3.08 | 6 | 0.80 |
| 20 | g374-attempt-results-host | 3.03 | 13 | 0.26 |

- shakedown 220 个文件**隔离串行总和 = 341.9s**；top 20 = 201.0s（**58.8%**），top 4 = 118.6s（**34.7%**）。
  **口径：隔离计时**——上述 341.9s / 201.0s / 118.6s 全部是「每个文件单独起进程、`wallMs` 直接相加」
  的**串行总时长**，**不是墙钟**，也**不是**顶层跑一遍 shakedown 的耗时（后者见 §1 的 51.9s）。
  201.0s 占 341.9s 的 58.8%，是「串行工时内部的集中度」，不可读作「占实际等待时间的 58.8%」。
- 其余 216 个文件（220 − top 4）平均仅 **1.03s/文件**；若只看 top 20 之外的 200 个文件，平均 **0.70s/文件**。
- **207 个文件（94%）没有任何单例 >1s** —— 尾部长得离谱但极窄。

> 本节 top 20 是**按文件 `wallMs`** 排序，与 §3「按单用例 `duration_ms`」是两张不同口径的表，不可互相代入。

## 3. 单用例耗时排名（top 10 明细 + 11–30 区间；**单次真串行读数**）

**口径（先读）**：本节是**单次运行**读数，**不是中位数、不是多轮统计**。数据源为
`tmp/perf/results/shake-c1.events.ndjson`（`--test-concurrency=1`，文件与用例均真串行、彼此无重叠），
取 `entity === "test"` 的 **2660** 条事件，按 `duration_ms` 降序。
早期草稿写「取 5 次运行中位数」**无产物支撑**（`tmp/perf/per-file.mjs` 每次只覆盖写一份
`file-times-${tier}.json`，`results/` 下始终只有 1 份 `file-times-shakedown.json`），**该表述已删除**；
若确需中位数，须补采 5 轮并各留一份产物（命令见 §8 第 3 段）。

下表只列 **top 10 明细**，数字 = 该事件 `duration_ms / 1000`（保留 2 位）：

| # | 单次 (s) | 文件::用例 |
| ---: | ---: | --- |
| 1 | 31.68 | g612-d2-old-outcome-multitarget::D2 旧 open inspection 的晚 unknown 不覆盖新消息预算 |
| 2 | 30.68 | g612-d1-budget-edit-after-care::D1 首次关照后 unknown → 预算 30→120 |
| 3 | 30.26 | g612-att009-budget-fields::att009-FIELD1 **real public timer** |
| 4 | 20.02 | g507-evidence-collect::S6 token 只经 stdin 给探针 |
| 5 | 4.14 | g612-att011-start-budget-race::att011-C 33 次真实 owner 修改 |
| 6 | 2.47 | g612-att009-budget-fields::att009-FIELD2 边界 31/32 |
| 7 | 2.32 | g316-claim::判据7 反向变异·真源码副本 |
| 8 | 2.15 | g612-att011-start-budget-race::att011-A2 |
| 9 | 1.60 | g316-claim::判据5 锁被外部持有 |
| 10 | 1.16 | g315-sync-projection::判据5 无变更时 mtime/inode 不变 |

第 11–30 名（同为逐**用例**口径）落在 **1.07s → 0.74s** 区间：首名 `att009-FIELD2` 的 33 次真实预算修改
（1.07s），第 30 名 `g316-claim` 判据7 的 in_progress 幂等变体（0.74s）；已属「单个真实 IO 进程 + 一次调度」
的正常量级。

> **别把上一版「0.94–1.27s」当成同一口径**：那组数来自**按文件 `maxCaseMs`** 的排名
> （第 11 名 `g612-idle-cold-resume` 1.03s … 第 30 名 `g505-keepalive` 0.64s），
> 与本节逐**用例**排名不是一张表。两套口径本节都给出，但**不得互相代入**。

> **计数口径（务必区分「条目」与「用例」）**：上表是**单用例**排名，前 4 名分属 4 个文件，这 4 个文件的
> 用例总数为 **15**（`g612-d2` 1 + `g612-d1` 1 + `g612-att009` 6 + `g507` 7），而不是 4。
> 因此「前 4 名」与「前 4 个文件」不是同一件事。全部用例数 **2660** = 这 4 个文件 15 例 + 其余 216 个文件 **2645** 例。
> （早期草稿写「4 + 26 + 2627 = 2657」是把「前 4 名单例」与「按文件整算」混用：`g612-att009` 只有 1 个用例
> 进了 top 4，另 5 个仍留在中段，于是被少算了 3 例 —— 2657 + 3 = 2660 即为此。**已按文件整算更正**。）

**top 30 合计 144.6s = 全部用例总和 268.5s（同源 c1 事件口径）的 53.8%；其中前 4 名占 112.64s（41.9%）。**

> **上一版的「top 30 = 149.1s」「前 4 名 = 113.3s（39.0%）」已删除**：149.1s 按任何现有口径都复现不出
> （c1 事件 top30 = 144.6；隔离计时 `caseSum` 全量 = 290.4；按文件 `maxCaseMs` top30 = 140.2；
> 268.5 × 51.3% ≈ 137.6），且 113.0 / 113.3 / 113.5 三处互相矛盾。现在**全篇只有一组值**：
> **144.6s / 112.64s**，均由 §8 第 2 段命令从同一份 ndjson 直接算出。
>
> 分母说明：本节分子分母**同源**，统一取 c1 事件口径 **268.5s**；**不**与 §2/§4 的隔离计时
> `caseSum` **290.4s** 相除（口径混用）。c8 档 `caseSum` 312.6s 是**并发重叠读数**
> （该档真实墙钟 55.2s），不进任何分母。

## 4. 耗时性质归类

归属方法（可复算）：分母统一取 `file-times-shakedown.json` 的 `caseSumMs` 合计 **290.4s**，按桶直接求和，
不做口径混用 —— 三桶相加**恰好等于** 290.4s，无残差。

| 类别 | 代表项 | 合计 (s) | 占 290.4s |
| --- | --- | ---: | ---: |
| **sleep / 轮询（真实 30s 预算）** | g612-d2 / g612-d1 / g612-att009-FIELD1 三例的 `maxCaseMs` 之和 | 93.0 | 32.0% |
| **串行等待（故意等超时）** | g507 S6：`spawnSync(..., {timeout: 20_000})` 打 `127.0.0.1:1` 必死端口（取该文件 `caseSumMs`） | 20.0 | 6.9% |
| 真实 IO（文件/进程，**绝大多数单例 <1.3s**） | **余额** = 290.4 − 93.0 − 20.0 = **177.4s**；含其余 2645 个用例 | 177.4 | 61.1% |
| CPU 密集 | 无显著项（全仓测试以文件/进程 IO 为主，无大循环/加密基准） | ~0 | ~0% |
| 构建 / 编译 | 未落在计时用例内（`bash scripts/build.sh` 前置完成，不属层内用例） | ~0 | ~0% |
| **合计** | | **290.4** | **100.0%** |

> **三桶口径一致且精确可拆**：`93.0 + 20.0 + 177.4 = 290.4s`，与分母严格相等（无「略超 100%」，无残差）。
> 「真实 IO」是**余额法**定义的桶（除非睡眠/超时之外的其余一切），故按构造不可能与分母冲突；
> 其内部细分（第 5–30 名 vs 第 31 名以后）属同口径内的再切分，见 §3 的计数口径说明。

> **「绝大多数 <1.3s」是实测界，不是期望值**：该说法只针对「真实 IO」桶（即剔除 sleep 三例与 g507
> 之后的 **216** 个文件）。按 `file-times-shakedown.json` 的 `maxCaseMs` 排序，其中仍有 **2 个 File
> 的最慢单例 >1.3s**：`g612-att011-start-budget-race`（3.40s）与 `g316-claim`（2.32s）。
> 故桶内 **214 / 216 个文件**的最慢单例 ≤1.3s，另有上述 2 个 >1.3s。早期表述「单例 <1.3s」把这两处
> 排除在外，属**过度泛化，已改为「绝大多数」**。复算见 §8 第 1 段末条。

依据（源码证据）：
- `g612-d2:71,77` —— `dueAt = min(aPre,bPre) + 30_000`，随后 `await sleep(dueAt - Date.now() + 300)`，真等 30s。
- `g612-d1:87` —— 同上，按真实 `dueInMs` 等满 30s。
- `g612-att009:180` —— 用例名即 `real public timer`，`waitFor(..., 45000)` 等真实 t30 关照（**故意不注入时钟**，
  与同文件 FIELD2 用 `fakeClock` 形成「生产路径 / 加速路径」对照）。
- `g507-evidence-collect:209-212` —— `spawnSync(process.execPath,[PROBE,"http://127.0.0.1:1",dir],{timeout:20_000})`：
  探针连无监听端口，**只能烧满 20s 超时才返回**。机理：本机对无监听端口的 TCP 连接**不返回
  `ECONNREFUSED`，而是静默挂起直到超时**（端口 1 / 9 / 59999 实测全部挂起），探针自身**没有 socket
  超时保护**，于是整段调用挂死，最终由外层 `spawnSync` 的 `timeout: 20_000` 杀掉子进程才收场。
  **该行为可能因环境而异**：CI / Linux 原生环境（无中间层拦截、内核直接 RST）更可能表现为**快速失败**
  的 `ECONNREFUSED`，那里这条用例并不慢。所以「20s 纯浪费」是本机实测结论，不是跨环境保证。
  该机理已在本次复验中**再次直接验证**（脚本 `tmp/perf/tcp-probe.mjs`，日志 `tmp/perf/results/tcp-probe.log`）：
  连 `127.0.0.1:1` / `:9` / `:59999` 各 3 次**全部 HUNG**（3 000ms 观察窗内既无 `error` 也无 `connect`），
  而「先 `listen(0)` 再 `close()` 拿到的端口」3 次**全部 CONNECTED（0–1ms）** ——
  即**本机不发 RST 但有别的中间层接受连接**，两种地址行为相反，故 B1 不得采用 bind-then-close 方案。
  复跑：`node tmp/perf/tcp-probe.mjs | tee tmp/perf/results/tcp-probe.log`（约 36s，三个死端口各烧满 3s 窗口）。
- **30s 是硬下限**：`core/care.ts:114` `CARE_THRESHOLD_MIN_SECONDS = 30`，`normalizeCareSeconds` 低于 30 直接返回 `null`，
  故这三例**无法**把预算调小来加速。

## 5. 并行度分析

### 5.1 `node --test` 默认真的是并行

以下三项均为**本轮实跑并已归档**的读数，脚本与日志全部落 `tmp/perf/`（不再落 `/tmp`），复跑命令见 §8 第 4 段。

| 实验 | 实测读数 | 产物 |
| --- | --- | --- |
| 8 个文件，各 busy-wait 300ms | runner `duration_ms` = **359.3ms**（而非串行 2400ms）；8 个 worker 启动时间戳极差仅 **13ms** | `tmp/perf/results/busywait-8.out.log`、`busywait-8.log` |
| 40 个文件，各 busy-wait 500ms | runner `duration_ms` = **1663.6ms**（而非串行 20 000ms）；由 `busywait-40.log` 的 S/E 时间戳推出的**最大同时存活 worker = 19** | `tmp/perf/results/busywait-40.out.log`、`busywait-40.log` |
| 同文件 4 个各 `setTimeout(200)` 的用例 | 起止 **S1@0 → E1@199 → S2@200 → E2@401 → S3@401 → E3@602 → S4@602 → E4@802**（ms，相对），即严格串行 | `tmp/perf/results/intrafile.log` |

⇒ 默认 `--test-concurrency` = `availableParallelism() − 1` = **20 − 1 = 19**（本机 `os.availableParallelism()` = 20）。
「最大同时存活 worker = 19」是由 `busywait-40.log` 里每行的 `S/E <pid> <ms>` 做扫描线求峰值所得，不是目测。

**单文件内用例是严格串行**（上表第 3 行），即「文件级并行、文件内串行」——这是 `node --test` 的固有语义，
不是本仓配置。

> 上一版这里写「357ms / 1692ms」但**无任何存档产物**（旧脚本落 `/tmp/nc`）。本轮已按原样重跑并留档，
> 上表即重跑读数（359.3ms / 1663.6ms），与旧数字同量级、差异属正常抖动；旧数字**不再引用**。

### 5.2 当前 `run-tests.mjs` 的实际并发度

它把 220/284 个文件一次性交给**一个** `node --test` 子进程，未传 `--test-concurrency` ⇒ **隐式使用默认 19**。
所以「单进程 spawn」≠「串行」：**没有整层级别的串联，并发度已经接近核数**。
（`--test-concurrency=1` 才退化为串行。）

### 5.3 `--test-concurrency` 实测曲线（shakedown，220 文件 / 2660 用例）

数据源：`tmp/perf/results/shake-c{1,4,8,16}.json` 与 `shake-default.json` 的 `summary.duration_ms`；
「相对 N=1」= `shake-c1.summary.duration_ms ÷ 本行 duration_ms`。复算命令见 §8 第 6 段。

| N | `summary.duration_ms` | 相对 N=1 | `wallMs`（参考） |
| ---: | ---: | ---: | ---: |
| 1 | 307 213 | 1.00× | 307 542 |
| 4 | 85 790 | 3.58× | 85 836 |
| 8 | 55 097 | 5.58× | 55 165 |
| **16** | **51 325** | **5.99×** | 51 391 |
| 默认(19) | 51 903 | 5.92× | 51 975 |

full 层（284 文件 / 3455 用例，源 `full-c*.json`，同取 `summary.duration_ms`）：`N=1` 552 354ms（552.4s）→
默认 95 889ms（96.0s，**5.76×**）→ `N=16` 106 404ms（106.5s，5.19×）→ `N=32` 105 023ms（105.2s，5.26×）。

**结论：本机最优 N = 16，收益 ≈ 0.5s（相对默认 19 仅 1%）—— 完全不值得改。**
判据是「按核数饱和」：N=4→8 每翻倍仍有 +56%，8→16 只剩 +7%，说明 **N≈8–16 已撞到 CPU 上限**，
提速只能来自减少实际工作量，不能来自提高并发度。重负载下（loadavg≈20）**默认 19 甚至略快于 16**。

### 5.4 并行安全性 —— 实测无新增 flake

把「串行基线」与「各并发档」的失败集合做**逐用例身份比对**（各自 `<tag>.events.ndjson` 里
`type === "test:fail"` 的 `file::name` 集合，比对命令见 §8 第 6 段）：

| 集合 | 失败数 | 与 N=1 失败集合完全相同 |
| --- | ---: | :--- |
| shakedown N=1 | 4 | （基线） |
| shakedown N=4 / N=8 / N=16 / 默认 | 4 / 4 / 4 / 4 | ✅ 全部 identical |
| full N=1 | 21 | （基线） |
| full N=16 / N=32 / 默认 | 21 / 21 / 21 | ✅ 全部 identical |

**并行相对串行「只在并行才出现」的失败 = 0 条。**

> **该比对的方法学边界（先读，否则会把「失败集合 identical」读过头）**：本比对以 **N=1 为基线、只比
> 失败集合**（`file::name` 的身份集合，不比耗时、不比执行顺序）。因此它对「**无论何档都执行、且不改变
> 失败集合**」的断言**无判别力**——这类断言在 N=1 就已经执行并通过，后面各档再怎么一致也不会新增信息。
> 文件内并发用例（如下述 `g637` ⑤）正属此类：它们**不受 `--test-concurrency` 影响**，该比对既不能证伪
> 也不能证实它们。换言之，「各档失败集合 identical」只支持「提高文件级并发度没有引入新失败」，
> **不支持**「任意并发配置下都安全」这一更强的命题。

隔离性有结构性支撑：181 个测试文件用 `mkdtempSync` 建私有临时目录；固定端口仅 3 处且均为配置字符串构造（不真 bind）。

> **`g637` 不计入本节「跨并发度安全」的证据（曾误用，已更正）**：此前把「`g637` 用 `port: 0` 随机端口」
> 列为默认并发安全的结构性支撑，这是**证据引用越界**。更正如下：
> - `core/tests/tier-manifest.json` 的 `families.security.files` 共 **13** 项，**包含**
>   `g637-stdio-mcp-autostart.test.ts`（它同时登记在 `tiers.shakedown`，**未**带 `perf` 标签）。
> - 该文件 `:407` 起的 **⑤**「多工作区并发分配不同随机端口 + 同工作区复用…」断言「两工作区均必须成功
>   分配随机端口」+「多工作区并发启动必须分配不同端口、互不冲突」（断言见 `:422-423`）。这里的「并发」是
>   **测试自己在一个用例内部**用 `Promise.all` 同时拉起两个 MCP 子进程（`spawnMcp` 见 `:412-413`，
>   `Promise.all` 见 `:416`），**独立于 `--test-concurrency`**。
> - 机理：`node --test` 是「文件级并行、文件内严格串行」（§5.1 第 3 行自证）。⑤ 位于**文件内**，
>   文件被调度即执行，**与并发度取值无关**。实测亦如此：**N=1 与默认两档都执行 ⑤ 且均 `test:pass`**
>   （`shake-c1.events.ndjson` 744ms / `shake-default.events.ndjson` 1398ms）。
> - ⇒ ⑤ 证明的是「服务端 `port: 0` 下**两个实例不撞端口**」（源头 `core/service/stdio-mcp.ts:322` 的 `port: 0`），
>   **不证明**「不同文件级并发度下整层安全」。故本节 `identical` 结论**不**用于为 `g637` 的跨并发度安全性背书；
>   `g637` 的安全性应由其自身在 shakedown 内每次执行来保证，而不是由本节的并发比对来保证。

现有 4/21 条红是**本机既有环境红**，与并发无关：`core/tests/_clean-sandbox.ts:54` 的
`cleanSandboxContainer` 要求沙箱祖先链无 `.dsh-graph`，而 `findGraphWorkspace` 会一直上溯到
主仓根 `/home/miuzel/workspace/personal/dsh-graph` 并命中其 `.dsh-graph` —— **任何 worktree 都必然命中**，
N=1 时同样红。

## 6. 优化建议（按收益/风险排序）

### A. 只调运行方式（不改测试代码）

> **A1 的文件集合与标签现状**（`node scripts/test-tier.mjs shakedown --labels perf --list` =
> 7 个文件：g505-keepalive / g507-evidence-collect / g612-att009 / g612-att011 / g612-d1 / g612-d2 / g628-resumed-care-effects）。
> A1 拟移出的 6 个**不等于**「shakedown 里全部带 perf 标签的文件」：其中 4 个在 `labels.perf.files` 内，
> 另 2 个（`g612-pause-resume-budget-field`、`g612-idle-cold-resume`）**不**在 `labels.perf.files`，
> 只登记在 `focused.topics.care-budget.files`；二者进 A1 的依据是「隔离计时 `wallMs` 分别为 5.77s / 5.18s，
> 且其中含真实 sleep 型等待”，不是「已带 perf 标签」。

| # | 建议 | 预估收益 | 风险 |
| ---: | --- | ---: | --- |
| A1 | **把 6 个真实等待型慢文件移出 shakedown 日常层**：g612-att009 / g612-d2 / g612-d1 / g612-att011（**这 4 个已带 `perf` 标签**）+ g612-pause-resume-budget-field / g612-idle-cold-resume（**这 2 个目前只挂 `focused/topics/care-budget`、没有 `perf` 标签**）；**隔离计时 `wallMs` 合计 120.1s 串行**。**g507-evidence-collect 移出豁免**（见下方注） | 串行工时 341.9→221.8s；**实跑 wall 52.0s→32.1s（−19.9s，−38.2%）** | 低。与「性能敏感测试独立打标、不进日常层」一致；`perf` 标签机制已存在，需**先给后 2 个补打 `perf` 标签**再移层（或其慢因属「真实 sleeping 等待」直接按全局规范移出） |
| A2 | 显式钉 `--test-concurrency=8`（给 CI/低核机一个下界） | 本机 ~0s（默认 19 已饱和）；在 2–4 核 CI 上有意义 | 低。`nested-runner` 的 `VALUE_TAKING_TEST_OPTIONS` **已含** `--test-concurrency`，无需改 helper；但本机无收益，属「防御性」而非提速 |
| A3 | 保持默认并发不变 | — | — |

> **不建议**改默认 N=16：收益 0.5s（1%），却要在重负载机上引入过订阅风险。

> **A1 的 wall 收益是实测值，不是推算**（产物 `tmp/perf/results/exclude-a1.json`，
> 采集脚本 `tmp/perf/exclude-a1.mjs`）：取 `scripts/test-tier.mjs shakedown --list` 的 220 个文件、
> **剔除上述 6 个**，剩 214 个文件，用与 `collect.mjs` 同样的默认并发（不传 `--test-concurrency`）**实跑**。
> 为如实反映本机噪声，共跑 2 次：
>
> | 口径 | 基线 `shake-default` | 剔除后第 1 次 | 剔除后第 2 次（产物） |
> | --- | ---: | ---: | ---: |
> | 文件数 | 220 | 214 | 214 |
> | `wallMs` | 51 975 | 30 954 | **32 106** |
> | `duration_ms` | 51 903.0 | 30 954 | **32 042.0** |
> | tests | 2660 | — | **2623** |
> | fail | 4 | — | **4** |
>
> - ⇒ **实测 wall 收益 = 51 975 − 32 106 = 19 869ms ≈ −19.9s（−38.2%）**；第 1 次读数为 −21.0s，
>   两次差 1.2s，故结论写作「**约 −20s**」。
> - 一致性自证：tests 2660−2623 = **37**，恰等于这 6 个文件的用例数（6+1+1+8+13+8 = 37）；
>   fail 仍是 **4**（全是 §5.4 那批既有环境红，无新增 red）—— 说明剔除确实只去掉了目标文件。
> - 不建议把「341.9−120.1=221.8s 串行 ÷ 并发」折算成 wall：关键路径会随移除重排，
>   所以这里**只报实测**，不做折算。

> **A1 注（务必先读，否则会违反分层红线）**：`g507-evidence-collect` 虽然带 `perf` 标签，但它属
> **安全家族**（校验 token 只经 stdin 传递、不回显、不落盘），**必须留在日常层**：
> - `docs/test-tiers.md:321` 原文：「但**不允许**因此把安全/隔离/门禁家族移出日常层
>   （g614/g507-http-auth-real-host 等单价较高，仍留在 `shakedown`）」；同文件 `:209` 把
>   `g507-auth-negative-controls` / `g507-http-auth-surface` 等归入 `families.security`「留日常层」。
> - `core/tests/tier-manifest.json` 的 `uncertain` 条目对 `g507-evidence-collect.test.ts` 自述：
>   「token 起点/脱敏含真实等待；**按安全家族硬约束留日常层（shakedown）**，成本中。」
>
> 它的 20s 应通过 **B1（改测试去等超时）** 消除，而不是靠移层「眼不见为净」。
> 另：A1 的原始版本曾写「合计 133.9s / -14s」，后又写「-13s」——**后者无实测依据，已废弃**；
> 现在的 120.1s 是 6 个文件隔离计时 `wallMs` 的精确加总（35.19+32.08+31.12+10.76+5.77+5.18=120.10），
> 实跑 wall 收益见上方表格（**约 −20s**）。注意 `g612-pause-resume` 有**两个**文件（`-budget-field` 与 `-cooldown`），
> A1 只含前者（`-budget-field`，5.77s），后者 2.2s 仍在 shakedown。

> **A1 的规范出处（原文定位）**：「性能/时序敏感测试（包括 sleep、超时等待、计时断言、真实轮询）独立打标、
> 按需单跑，**不进日常层**」这句在**全局** `~/.dsh/AGENTS.md:35`（「测试分层：写测试或运行测试前阅读」小节）；
> **仓库** `AGENTS.md:40` 只有「`perf` 是正交标签，按需与层组合，不是新层级」，未复述「不进日常层」。
> 两处都要看：全局给方向，仓库给标签机制。

### B. 需改测试本身

| # | 建议 | 预估收益 | 风险 |
| ---: | --- | ---: | --- |
| B1 | **g507 S6**：去掉「打 `127.0.0.1:1` 等满 20s 超时」，改为二者之一：**(a) 注入失败 fixture** —— 把探针目标换成测试自己构造的、必然失败的 URL（如把探针指向一个立即返回非 2xx 的本机 stub server），断言（token 不进 argv/env、不回显、不留文件）全部保留；**(b) 给探针加显式 socket 超时** —— 探针连 `127.0.0.1:1` 时设 `socket.setTimeout(2000)` 并映射为「连接失败」结果，使本机静默挂起也**最多 2s** 收场 | **−18s**（20s → 约 2s；本机口径，见 §4 环境差异性） | 低。断言全部保留。**不要**改用「bind-then-close 端口」：本机实测该做法 3/3 **立刻 CONNECTED（0–1ms）而不是 `ECONNREFUSED`**（`tmp/perf/results/tcp-probe.log`），与 §4「本机对无监听端口静默挂起、不发 RST」的机理自相矛盾，方案不成立 |
| B2 | **g612-d1 / g612-d2**：把「真等 30s 预算到期」改成注入假时钟（同文件/同族 `g612-budget-cooldown-fake-clock` 与 `att009-FIELD2` 已有 `fakeClock`+`fakeScheduler` 范式可复用） | **-62s** | **中**。这两例目前刻意走真实 timer 语义；改后需保留至少**一条**真实 timer 的端到端证据，建议二选一保留 d2 的真实路径、只加速 d1 |
| B3 | **g612-att009-FIELD1**：同上，但它**自述是 production public-path 用例** | **-30s** | **中高**。若改成假时钟，会与 FIELD2（已是假时钟）语义重复、丢失「真实 production 定时器」覆盖。**建议保留**，只把它标记为「性能敏感、按需单跑」（即 A1 已覆盖） |

**若 A1 落实，则 B1–B3 的收益只在「特意跑 perf 专题」时体现**；日常层不再受其拖累。
因此 B 类里**唯一值得优先做的是 B1**（约 -18s，风险低，且是纯浪费）。

## 7. 如果只能做三件事

1. **A1 —— 把 6 个 perf 文件移出 shakedown 日常层**（**实测 −19.9s wall**：51.975s→32.106s，−38.2%；
   −120.1s 串行工时；风险低，且纠正了与 `~/.dsh/AGENTS.md:35`「性能敏感测试独立打标…不进日常层」的现有偏差）。
   **g507-evidence-collect 不在其中**：按 `docs/test-tiers.md:321` 的安全家族硬约束留在 shakedown。
2. **B1 —— 修 g507 S6 的 20s 纯超时等待**（约 −18s，断言零损失，是唯一「纯浪费」）。
3. **什么都不做于并发度**：默认 19 已到 CPU 上限，`--test-concurrency` 各种取值实测收益 ≤1%，
   **不要**为它改 `run-tests.mjs`。

> 剩余大头（§4 那 3 个真实 30s 定时器用例，`maxCaseMs` 合计 **93.0s**，即 g612-d2 / g612-d1 / g612-att009-FIELD1）属**有意的生产语义覆盖**，且受
> `CARE_THRESHOLD_MIN_SECONDS = 30` 硬约束无法缩短墙钟；把它留给按需 `perf` 专题即可，不建议为提速削弱。

## 8. 可复现

> **产物纪律**：所有采集脚本、fixture 与日志**一律落 `tmp/perf/`**（`tmp/` 已在 `.gitignore`，
> 不进版本控制）。早期版本的 busy-wait 自证脚本落在 `/tmp/nc`、无任何存档，**已废弃**，现改为落树内。

采集脚本（只读，不写仓库源码）：

```bash
cd .worktrees/g-653-att-01
export NODE_PATH=$PWD/tmp/build-deps/node_modules
node scripts/host-profile.mjs install 0.2.2-rc.5     # 装到本树 tmp/
bash scripts/build.sh                                 # 前置构建（部分测试依赖 dist/）

# 分层总耗时（默认并发）
node tmp/perf/collect.mjs --tier shakedown   --tag shake-default
node tmp/perf/collect.mjs --tier integration --tag integration-default
node tmp/perf/collect.mjs --tier full        --tag full-default
# ☆ everything 层本机未跑；需该读数时用同口径补采（§1 表 everything 行即依赖此命令）：
# node tmp/perf/collect.mjs --tier everything --tag everything-default

# 并发曲线
node tmp/perf/collect.mjs --tier shakedown --concurrency 1  --tag shake-c1
node tmp/perf/collect.mjs --tier shakedown --concurrency 4  --tag shake-c4
node tmp/perf/collect.mjs --tier shakedown --concurrency 8  --tag shake-c8
node tmp/perf/collect.mjs --tier shakedown --concurrency 16 --tag shake-c16

# 逐文件隔离计时（220 文件，约 6 分钟；**每次覆盖写同一份 file-times-shakedown.json**）
node tmp/perf/per-file.mjs --tier shakedown --concurrency 6

# A1 的实测收益：shakedown 剔除那 6 个 perf 文件后实跑（默认并发，与 shake-default 同口径）
node tmp/perf/exclude-a1.mjs            # 产物 tmp/perf/results/exclude-a1.json
```

产物：`tmp/perf/results/*.json`（逐用例 `duration_ms`）、`*.events.ndjson`（逐用例事件，§3 的真源）、
`*.spec.log`、`file-times-shakedown.json`、`exclude-a1.json`、`busywait-*.out.log` / `busywait-*.log` /
`intrafile.log`（§5.1）。

以下复算**只用已有产物、不重跑**。所有片段默认 `cd .worktrees/g-653-att-01/tmp/perf/results` 后执行。

**① §1 各层总耗时、§2 单文件排名、§4 三桶（`file-times-shakedown.json` / `<tag>.json`）**

```bash
cd .worktrees/g-653-att-01/tmp/perf/results
# §1：wallMs 与 runner 汇总 duration_ms
node -e 'for (const t of ["shake-default","integration-default","full-default"])
  { const d=require("./"+t+".json");
    console.log(t,"files",d.filesCompleted,"wallMs",d.wallMs,"duration_ms",d.summary.duration_ms,"tests",d.summary.tests,"fail",d.summary.fail); }'
# §1 everything vs full 文件集合（在仓库根跑，不是 results 目录）
#   node scripts/test-tier.mjs everything --list | grep -c 'test\.ts$'   -> 287
#   node scripts/test-tier.mjs full       --list | grep -c 'test\.ts$'   -> 284
# §2：按 wallMs 排 top 20，并复算 341.9 / 201.0 / 118.6 / 1.03 / 0.70 / 207
node -e 'const f=require("./file-times-shakedown.json").files;
 const s=[...f].sort((a,b)=>b.wallMs-a.wallMs);
 console.log("serialWallSum",(f.reduce((a,x)=>a+x.wallMs,0)/1000).toFixed(1));
 console.log("top20",(s.slice(0,20).reduce((a,x)=>a+x.wallMs,0)/1000).toFixed(1),
   "top4",(s.slice(0,4).reduce((a,x)=>a+x.wallMs,0)/1000).toFixed(1),
   "rest216avg",(s.slice(4).reduce((a,x)=>a+x.wallMs,0)/s.slice(4).length/1000).toFixed(2),
   "rest200avg",(s.slice(20).reduce((a,x)=>a+x.wallMs,0)/s.slice(20).length/1000).toFixed(2),
   "noCaseGt1s",f.filter(x=>x.maxCaseMs<=1000).length);'
# §2 按 maxCaseMs 排名（即 §3 注中「按文件」口径的 11–30 名 1.03→0.64）
node -e 'const f=require("./file-times-shakedown.json").files;
 const s=[...f].sort((a,b)=>b.maxCaseMs-a.maxCaseMs);
 console.log("fileMaxTop4",(s.slice(0,4).reduce((a,x)=>a+x.maxCaseMs,0)/1000).toFixed(2),
   "fileMaxTop30",(s.slice(0,30).reduce((a,x)=>a+x.maxCaseMs,0)/1000).toFixed(2));
 s.slice(10,30).forEach((x,i)=>console.log(i+11,x.file.split("/").pop(),(x.maxCaseMs/1000).toFixed(2)));'
# §4 三桶：93.0 + 20.0 + 177.4 = 290.4（real-IO 为余额）
node -e 'const f=require("./file-times-shakedown.json").files;
 const tot=f.reduce((a,x)=>a+x.caseSumMs,0)/1000;
 const sl=["g612-d2-old-outcome-multitarget","g612-d1-budget-edit-after-care","g612-att009-budget-fields"]
   .reduce((a,s)=>a+f.find(y=>y.file.endsWith("/"+s+".test.ts")).maxCaseMs,0)/1000;
 const sw=f.find(y=>y.file.endsWith("/g507-evidence-collect.test.ts")).caseSumMs/1000;
 console.log({tot,sleep:sl,serialWait:sw,realIO:+(tot-sl-sw).toFixed(1)});'
# §4「真实 IO 桶内绝大多数 <1.3s」：剔除 sleep 三例与 g507 后，仍有哪 2 个 File 的 maxCaseMs >1300
node -e 'const f=require("./file-times-shakedown.json").files;
 const skip=["g612-d2-old-outcome-multitarget","g612-d1-budget-edit-after-care",
             "g612-att009-budget-fields","g507-evidence-collect"];
 const o=f.filter(x=>!skip.some(n=>x.file.endsWith("/"+n+".test.ts")));
 const over=o.filter(x=>x.maxCaseMs>1300).sort((a,b)=>b.maxCaseMs-a.maxCaseMs);
 console.log("bucketFiles",o.length,"over1300",over.length,"within1300",o.length-over.length);
 over.forEach(x=>console.log("  ",x.file.split("/").pop(),x.maxCaseMs));'
# 期望：bucketFiles 216 / over1300 2 / within1300 214；两个 File 为 g612-att011-start-budget-race 3404、g316-claim 2322
```

**② §3 单用例排名与 top 30 / 前 4 名（`shake-c1.events.ndjson`，真串行）**

```bash
cd .worktrees/g-653-att-01/tmp/perf/results
node -e 'const fs=require("fs");
 const c=fs.readFileSync("shake-c1.events.ndjson","utf8").trim().split("\n").map(JSON.parse)
   .filter(e=>e.entity==="test");
 const s=[...c].sort((a,b)=>b.duration_ms-a.duration_ms);
 const sum=a=>a.reduce((x,y)=>x+y.duration_ms,0)/1000;
 const tot=sum(c), t30=sum(s.slice(0,30)), t4=sum(s.slice(0,4));
 console.log({cases:c.length,caseSum:+tot.toFixed(1),top30:+t30.toFixed(1),top4:+t4.toFixed(2),
   top30pct:+(t30/tot*100).toFixed(1),top4pct:+(t4/tot*100).toFixed(1)});
 s.slice(0,10).forEach((e,i)=>console.log(i+1,(e.duration_ms/1000).toFixed(2),e.file.split("/").pop(),"::",e.name.slice(0,40)));
 s.slice(10,30).forEach((e,i)=>console.log(i+11,(e.duration_ms/1000).toFixed(2),e.file.split("/").pop()));'
# 期望：cases 2660 / caseSum 268.5 / top30 144.6 / top4 112.64 / 53.8% / 41.9%
```

**③ 如果确实需要「中位数」（本文未采用）**：`per-file.mjs` 每轮会覆盖写 `file-times-shakedown.json`，
所以必须**先改名归档**再跑下一轮，否则永远只剩一份产物：

```bash
cd .worktrees/g-653-att-01
for i in 1 2 3 4 5; do
  node tmp/perf/per-file.mjs --tier shakedown --concurrency 6
  mv tmp/perf/results/file-times-shakedown.json tmp/perf/results/file-times-shakedown.run$i.json
done   # 之后按 maxCaseMs 对 5 份取中位数；本文未做此采集，§3 因此只用单次读数
```

**④ §5.1 默认并发度自证（fixture 与日志全部落 `tmp/`）**

```bash
cd .worktrees/g-653-att-01
mkdir -p tmp/perf/busywait-8 tmp/perf/busywait-40 tmp/perf/intrafile tmp/perf/results
for i in $(seq 1 8);  do printf 'import {test} from "node:test";import {appendFileSync} from "node:fs";\ntest("w%s",()=>{appendFileSync(process.env.PLOG,"S "+process.pid+" "+Date.now()+"\\n");const s=Date.now();while(Date.now()-s<300){}appendFileSync(process.env.PLOG,"E "+process.pid+" "+Date.now()+"\\n");});\n' $i > tmp/perf/busywait-8/t$i.test.mjs; done
for i in $(seq 1 40); do printf 'import {test} from "node:test";import {appendFileSync} from "node:fs";\ntest("w%s",()=>{appendFileSync(process.env.PLOG,"S "+process.pid+" "+Date.now()+"\\n");const s=Date.now();while(Date.now()-s<500){}appendFileSync(process.env.PLOG,"E "+process.pid+" "+Date.now()+"\\n");});\n' $i > tmp/perf/busywait-40/t$i.test.mjs; done

R=$PWD/tmp/perf/results
(cd tmp/perf/busywait-8  && PLOG=$R/busywait-8.log  node --test > $R/busywait-8.out.log  2>&1)
(cd tmp/perf/busywait-40 && PLOG=$R/busywait-40.log node --test > $R/busywait-40.out.log 2>&1)

# 最大同时存活 worker（扫描线求峰值）
node -e 'const fs=require("fs");
 const ev=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").map(l=>l.split(" "));
 const pts=ev.map(([k,pid,ts])=>[+ts,k==="S"?1:-1]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 let cur=0,max=0; for(const [,d] of pts){cur+=d; if(cur>max)max=cur;}
 console.log("files",ev.length/2,"maxConcurrent",max);' $R/busywait-40.log
# 期望：files 40 / maxConcurrent 19

# 文件内串行（4 个各 200ms，断言 S/E 时间戳严格交替）
printf 'import {test} from "node:test";import {appendFileSync} from "node:fs";\nfor(const n of [1,2,3,4]) test("c"+n,()=>{appendFileSync(process.env.PLOG,"S "+n+" "+Date.now()+"\\n");return new Promise(r=>setTimeout(()=>{appendFileSync(process.env.PLOG,"E "+n+" "+Date.now()+"\\n");r();},200));});\n' > tmp/perf/intrafile/one.test.mjs
(cd tmp/perf/intrafile && PLOG=$R/intrafile.log node --test > $R/intrafile.out.log 2>&1)
```

**⑤ §0/§1 的基线 commit 等价性核对**（为什么可以用 `b2ad283` 当采集基线。本段在**仓库根**执行）

```bash
# 在仓库根（不是 tmp/perf/results，也不是 worktree 内部）执行：
git -C .worktrees/g-653-att-01 log --oneline -1 b2ad283   # -> b2ad283 docs(g-653): 测试套件性能剖析…
git -C .worktrees/g-653-att-01 diff --name-only b2b1c7b b2ad283   # -> 只输出 docs/test-perf-profile.md
```

**⑥ §5.3 并发曲线 / §5.4 并行安全性（`shake-c*.json`、`full-c*.json`）**

```bash
cd .worktrees/g-653-att-01/tmp/perf/results
node -e 'const b=require("./shake-c1.json").summary.duration_ms;
 for (const t of ["shake-c1","shake-c4","shake-c8","shake-c16","shake-default"]) {
   const d=require("./"+t+".json"); console.log(t, Math.round(d.summary.duration_ms), (b/d.summary.duration_ms).toFixed(2)+"x"); }
 const fb=require("./full-c1.json").summary.duration_ms;
 for (const t of ["full-c1","full-default","full-c16","full-c32"]) {
   const d=require("./"+t+".json"); console.log(t, Math.round(d.summary.duration_ms), (fb/d.summary.duration_ms).toFixed(2)+"x"); }'
# §5.4：逐用例身份比对失败集合（「只在并行才出现」的失败 = 0）
node -e 'const fs=require("fs");
 const fails=t=>new Set(fs.readFileSync(t+".events.ndjson","utf8").trim().split("\n").map(JSON.parse)
   .filter(e=>e.entity==="test"&&e.type==="test:fail").map(e=>e.file+"::"+e.name));
 const eq=(a,b)=>a.size===b.size&&[...a].every(x=>b.has(x));
 const b1=fails("shake-c1"), b2=fails("full-c1");
 for (const t of ["shake-c4","shake-c8","shake-c16","shake-default"]) console.log(t,fails(t).size,eq(b1,fails(t)));
 for (const t of ["full-c16","full-c32","full-default"]) console.log(t,fails(t).size,eq(b2,fails(t)));'
# 期望：shakedown 各档 4 / true；full 各档 21 / true
```

## 附：本次未改动任何测试

本目标为**度量任务**，worktree 内只新增本文档与 `tmp/perf/` 采集脚本，
**未修改任何测试文件、未改 `run-tests.mjs`、未删除测试、未削弱断言、未跳过任何层**。
