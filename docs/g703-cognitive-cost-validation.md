# v1.6.0-G：大版本端到端认知成本验证（30 目标规模实测）

| 项 | 值 |
|---|---|
| 产品源基线 | `3bd1a9ab42a81cff4e76fd37f5069e8134e998c6`（v1.6.0-test 返工后最终集成 SHA，含 g-698/g-699/g-700 返工） |
| 本次候选基线 | `v1.6.0-test` HEAD `3bd1a9ab42a81cff4e76fd37f5069e8134e998c6`（本次复跑；产品源即最终集成 SHA） |
| 产品源绑定 | `git diff --name-only 3bd1a9a -- core dsh-graph-host prompts scripts/build.sh package.json` 为空（脚本首断言；本 Goal 只新增本报告与测量脚本，未改产品代码） |
| `dist/prompts` 摘要 | `98630757aec77db51c40ced9cfdbd6c10a6557f51b7e02a3958c3802a7b8215d`（与 `measure-execution-prompt` 的 promptsDigest 逐字一致） |
| 可复跑脚本 | `scripts/g703-cognitive-cost-validation.mjs`（本次实测 `1056/1056` 断言通过、`exit=0`） |
| 真实宿主 harness | `apply(ctx)` 真实插件 + 确定性 provider stub（`subagents.startActivation` 捕获请求，不调真实 LLM）+ 真实工具入口 + 真实宿主 `subagent/start|end` 回调 + 真实 Git 提交/隔离树 |
| 测量沙箱 | `<repo>/tmp/g703-validation-*`（每场景独立临时 git 仓库 + 独立看板根，`finally` 清理；不触碰真实 `.dsh-graph`） |

> 本报告的所有数字均由脚本当次实测产出；脚本 `--json` 输出中的候选 SHA 与临时路径为随机值，**不是**冻结证据——
> 冻结的是可复算的计数、字节统计与绑定断言。本报告不抄未实测的数字。

---

## 1. 30 目标版本怎么建、跑了哪条链路

### 1.1 场景

脚本顺序跑三个隔离场景（各自独立沙箱，互不干扰）：

| 场景 | 版本 | 目标数 | 用途 |
|---|---|---:|---|
| 小规模对照 | `v160-scale-5` | 5 | 与 30 目标做同口径规模对比 |
| 主验证 | `v160-scale-30` | 30 | 真实 30 目标版本端到端 |
| 授权负向探针 | `v160-auth-probe` | 2 | reviewer 越权 / 批量部分失败 / 决策队列只读 |

每个场景的真实环境：`git init` 后建基线提交、看板根 `ops.init`、写入主管会话（`supervisor.session = sess-supervisor-g703`）、
在沙箱里建立真实版本基线分支 `<version>-test`（`prepareAttemptWorktree` 的真实前置，不是绕过校验）。

### 1.2 每个目标走的正式链路

30 个目标（`g-001`…`g-030`）全部走完真实链路，没有预置/手改任何 attempt 元数据：

1. **建目标与判据**：`graph_create_goal{version}`（真实 `goal.md`）→ `graph_set_criteria`（判据写明可核对的产品事实并以 `✅已验` 结尾）。
2. **派发**：`graph_start_attempt{worktree:true, attempt_brief}` → 返回真实 `attempt` / `child_id` / `isolated:true` / `worktree_created:true`；
   引擎真实建出 `.worktrees/g-XXX-att-01` 与同名分支，锚点 = 基线 `base`。
3. **执行**：以执行子代理身份（`ex.agent.id = child_id`）触发宿主 `subagent/start`；在**执行树**里真实写入 `goal-NN.txt`（内容 `token-NN`）并真实 `git commit`；
   执行子代理用真实工具 `graph_report_status` 做 3 轮状态汇报；最后执行子代理自行 `graph_transition → review`（执行提示词的收尾动作）。
4. **收尾**：宿主真实 `subagent/end{stopReason:"completed", lastAssistantMessage}` → 宿主回调现场采集候选并写 `results-att-*.md`。
5. **增量**：主管用 `graph_delta`（带游标）读取变化；执行轮只有 `normal.count`、无行动项；收尾后一次增量列出 30 个 `completed(kind=review)`。
6. **评审**：主管逐目标调用 `graph_start_review{attempt,candidate_commit,baseline_commit}`；reviewer 子代理经宿主 `subagent/start|end` 收尾，
   给出显式结论行 `结论：PASS`；`reviews/rev-att-001-01.md` 落盘 `status=completed`、`conclusion=PASS`。
7. **决策队列**：主管调用只读 `graph_decision_center`，返回 30 条 `goal_acceptance`（每项选项均 `requires_human:true`）；
   调用前后对整个看板根做逐文件 sha256 快照，**完全一致**（只读、不自动裁决）。
8. **验收**：主管一次 `graph_batch_manage{action:"accept", goals:[30 个], version}`；逐目标走与 `graph_resolve_accept` 同一单目标门禁，
   每个成功目标各自写入一条独立 `batch.authorized`（同 `batch_id`、各自 `order`、各自事件下标）；30/30 交付 `delivered`。

**30 目标场景的真实事件流**（`readEvents` 实测 **604** 条）：

`goal.created=30 · criteria.confirmed=30 · attempt.started=30 · attempt.bound=30 · attempt.execution_opened=30 · attempt.execution_started=30 · attempt.candidate_frozen=30 · attempt.results_written=30 · attempt.status_reported=90 · goal.transition=90 · review.dispatched=30 · review.bound=30 · review.completed=30 · review.passed=30 · batch.started=1 · batch.authorized=30 · batch.completed=1 · worktree.candidate_registered=30 · version.created=1 · project.initialized=1`

**5 目标场景**：事件流 104 条，链路逐字相同；**授权探针**另见 §4.4。

### 1.3 正式入口与禁项

- 状态变更入口只有：`graph_create_goal`、`graph_set_criteria`、`graph_start_attempt`、`graph_transition`、`graph_start_review`、
  `graph_report_status`、`graph_batch_manage`，以及宿主 `subagent/start|end` 回调与真实 `git commit`。
- 只读测量用：`graph_delta`、`graph_decision_center`、`readEvents`、`loadGoal`、结果文件解析（这些是读侧核验，不替代动作入口）。
- **没有**调用 `createGoal`/`setCriteria`/`transition`/`resolveAccept`/`writeAttemptResults` 来替代动作入口；
  **没有**写 `attempt.md`；**没有**传 `transitionLegal`；**没有**预置任何门禁字段。

---

## 2. 四项指标实测与 g-688 基线对比

### 2.1 固定管理提示词字节

口径：`node scripts/measure-execution-prompt.mjs --no-variant --json`（既有脚本/口径；捕获真实派发链路最后一跳的 `spec.prompt` 字节）。
g-688 冻结值取自 `docs/execution-prompt-cost-baseline.md` §7.1（该基线是 v1.4.0-A 建立的；**v1.3.0 没有任何测量记录**，见该文档 §7.9.8）。

| 样本 | v1.6.0 总字节 | 框架固定 | 执行内容 | g-688 冻结总字节 | Δ 字节 | Δ% | 交付报文要求段 |
|---|---:|---:|---:|---:|---:|---:|---:|
| S1 简单文案修改 | 12133 | 11956 | 177 | 10671 | +1462 | +13.70% | 2021 |
| S2 普通 Bug 修复 | 14371 | 14043 | 328 | 13519 | +852 | +6.30% | 2021 |
| S3 小型功能开发 | 14369 | 14128 | 241 | 13517 | +852 | +6.30% | 2021 |
| S4 核心模块修改 | 14523 | 14044 | 479 | 13671 | +852 | +6.23% | 2021 |
| S5 首次返工 | 15532 | 15003 | 529 | 14167 | +1365 | +9.64% | 2021 |
| S6 多轮返工 | 15994 | 15349 | 645 | 14566 | +1428 | +9.80% | 2021 |
| S7 极简模式对照 | 14478 | 14272 | 206 | 13626 | +852 | +6.25% | 2021 |

- 框架固定占比：S1–S6 中位数 **97.21%**、区间 **95.97%–98.54%**（g-688 中位数 97.04%、区间 94.26%–98.34%）。
- 执行内容 S6 由 836 B → **645 B**（返工上下文分区优化的实际收益），但框架固定仍上涨，导致总量全样本上涨。
- **如实结论**：相对 g-688 冻结基线，七类样本固定管理提示词**全部上涨**（+6.23% ～ +13.70%），没有达成 roadmap 所述「降低 35%–50%」。
  这不是本 Goal 的回归（本 Goal 未改任何产品源），是 v1.4.0 骨架/分区/守卫与 v1.6.0 追加内容的既有成本（与基线文档 §7.9.8 的如实登记一致）。

### 2.2 主管工具调用次数（真实工具入口计数）

口径：脚本按调用者角色统计真实 `tool.execute` 次数（supervisor 用已登记主管会话身份 `sess-supervisor-g703`）。
「注意力调用」单列 = `graph_delta` + `graph_decision_center` + `graph_batch_manage`（为变化/决策/批量协调而存在的调用）；
建目标/判据/派发/评审作为每目标必需动作单列。

| 指标 | 5 目标 | 30 目标 |
|---|---:|---:|
| 主管调用总数 | 30 | **130** |
| └ 编写（create_goal + set_criteria） | 10 | 60 |
| └ 运行时（总 − 编写） | 20 | 70 |
| └ 每目标必需：start_attempt | 5 | 30 |
| └ 每目标必需：start_review | 5 | 30 |
| └ 注意力：graph_delta | 5 | 5 |
| └ 注意力：graph_decision_center | 4 | 4 |
| └ 注意力：graph_batch_manage | 1 | 1 |
| └ **注意力合计** | **10** | **10** |
| 每目标总调用 | 6 | 4.333 |
| 每目标运行时调用 | 4 | 2.333 |
| 每目标注意力调用 | 2 | 0.333 |
| 每执行活动注意力调用 | 0.6667 | 0.1111 |

- **30 目标全过程 = 130 次主管工具调用**（其中 60 次是逐目标派发+评审、60 次是目标编写；注意力/协调只占 10 次）。
- **g-688 基线对比**：g-688 只冻结了执行提示词字节，**没有主管工具调用次数的历史测量**；v1.3.0 也无该工具面测量记录。
  本报告不编造历史降幅，改用同版本 5 vs 30 目标的受控对照（§3）证明注意力不随活动线性增长。

### 2.3 用户呈报次数（协议口径，非真人打断实测）

**口径声明**：本项是「**协议定义下的用户呈报计数**」，**不是真人被打断次数实测**。协议规定：主管每把一次
**非空决策队列**呈报给用户计 1 次；空队列、普通执行活动、状态汇报、正常等待**不呈报、不计**。
「逐项呈报基线」= 同一时刻待用户裁决的队列项数（由 `graph_decision_center` 实测 `count`）——即按逐项零散呈报的协议次数。

**数据来源（非写死常量）**：脚本在真实工具入口自动记录每次主管 `graph_decision_center` 调用的返回 `count`
（`decisionCenterReads` 读取日志），并在 harness 的 `presentDecisionQueue` 呈报记录点记录每次对非空队列的呈报
（`userPresentationRecords`）。两者由 `accountPresentations` 核算：每条非空读取恰有一条呈报记录；空队列不得被呈报；
呈报记录 count 与读取 count 一致；记录数 === 非空读取数 === 上报总数。违反任一条件即断言判红。

| 指标 | 5 目标 | 30 目标 |
|---|---:|---:|
| 决策中心读取总次数 | 4 | 4 |
| └ 执行轮读取（3 轮，均 `count=0/empty=true`） | 3（非空 0） | 3（非空 0） |
| └ 决策波读取（非空队列） | 1 | 1 |
| 呈报记录数（对非空队列的呈报） | 1 | 1 |
| **协议口径用户呈报总数（由记录核算）** | **1** | **1** |
| 待用户裁决队列项数（`graph_decision_center.count`） | 5 | **30** |
| 逐项呈报基线（若逐项呈报的协议次数） | 5 | 30 |
| 每目标呈报（协议计数） | 0.2 | 0.033 |

- 3 轮执行中每轮 `graph_decision_center.count=0/empty=true`，不产生任何呈报记录（`rounds[].user_presentations=0` 由记录算得）；
  `graph_delta` 零行动项。
- 全部目标进入 review 后，30 个待裁决项被集中成一个队列，主管读取 1 次非空队列并产生 1 条呈报记录 → 实测 1 次（对比逐项 30 次）。
- **负向对照**（独立沙箱 `v160-presentation-probe` 实测）：全空队列时计数实测为 **0**；两波非空队列（count=1、count=2）
  连续呈报时实测累计为 **2**（非常量 1）；基于实际记录构造的篡改——漏掉一条呈报记录、把总数写回常量 1（实际为 2）、
  全空队列却上报 1、空队列被记为呈报——`accountPresentations` 均返回 `ok=false`，对应断言判红（脚本以 `ok===false` 断言自证防线有效）。
- **g-688 基线对比**：g-688 未测用户呈报/打断次数；本报告的对照基线是「一次集中决策队列 vs 逐项」的协议实测。

### 2.4 交付报文长度（`results-att-*.md` 机器事实）

口径：读取每个 attempt 的结果文件（宿主 `subagent/end` 回调写入）统计整文件字节/行数；并用 `parseExecutorReportBlock`
统计执行报文段字节与执行者自述正文（自然描述结果与风险）。

| 指标 | 5 目标 | 30 目标 |
|---|---:|---:|
| attempts | 5 | 30 |
| results 文件字节（中位数） | 7475 | **7478**（范围 7477–7478） |
| results 文件行数（中位数） | 132 | **132** |
| 执行报文档（中位数，含未写段占位） | 201 B / 3 行 | 201 B / 3 行 |
| 执行者自述正文（中位数） | 84 B | 84 B |
| 交付报文要求段（执行 prompt 内固定指令） | 2021 B | 2021 B |

- **g-688 基线对比**：g-688 冻结的「交付报文要求」段为 **1970 B**，当前 **2021 B（+51 B，+2.59%）**，没有缩短；
  当前 results 文件约 **7.48 KB / 132 行**，其中大部分是证据/归档/生命周期机器事实段（这是证据完整性的成本）。
- **未验证/无历史数据**：v1.3.0 没有实际 results 文件与报文长度的实测记录，本报告不声称相对 v1.3.0 实际报文缩短。
  执行者报文按现行骨架允许的最小合法形态（自然一句/三行）交付，未重复固定骨架。

---

## 3. 为什么这些数据证明「注意力不随所有执行活动线性增长」

### 3.1 口径与为什么它能回答 roadmap 的成功标准

Roadmap 的成功标准是：**随着版本中 Goal 数量增加，主管和用户需要投入的注意力不再与所有执行活动同步增长**。
因此本报告把成本拆成两个可实测的量：

- **执行活动量**：执行子代理真实产生的活动工具调用 = `graph_report_status`（3 轮 × N）+ `graph_transition→review`（N）= **4N**；
  同时事件流里还有对应的宿主执行事件。它是「所有执行活动」的代理量。
- **管理注意力量**：主管为**变化/决策/协调**而发生的工具调用 = `graph_delta`（游标增量）+ `graph_decision_center`（决策队列）+
  `graph_batch_manage(accept)`（批量验收）。逐目标的建目标/判据/派发/评审是**每目标必需的交付动作**，单列不混入注意力。
- **用户注意力量**：协议口径下主管把非空决策队列呈报给用户的次数（一次集中队列计 1 次；由实际读取/呈报记录核算，**不是**真人打断实测）。

若注意力与所有执行活动同步线性增长，上述「每活动/每目标注意力」应保持常数且注意力总量随 N 同比增长。
实测（5 → 30 目标，目标数放大 **6×**）：

| 指标 | 5 目标 | 30 目标 | 比例（30/5） |
|---|---:|---:|---:|
| 执行活动工具调用 | 20 | 120 | **6.0×** |
| 状态汇报事件（`attempt.status_reported`） | 15 | 90 | **6.0×** |
| 主管注意力调用（delta/decision_center/batch） | 10 | 10 | **1.0×（常数）** |
| 运行时主管调用总数（含每目标派发+评审） | 20 | 70 | **3.5×** |
| 主管总调用（含编写） | 30 | 130 | **4.33×** |
| 每执行活动注意力调用 | 0.6667 | 0.1111 | **0.167×（降 6×）** |
| 每目标注意力调用 | 2 | 0.333 | **0.167×（降 6×）** |
| 协议口径用户呈报次数（非真人打断实测） | 1 | 1 | **1.0×（常数）** |
| 待用户裁决队列项数（逐项基线） | 5 | 30 | **6.0×** |

**结论**：
1. 执行活动线性放大 6× 时，主管注意力工具调用保持 **10 次不变**——增量游标只读变化、决策队列只读待裁决项、批量验收一次提交。
2. 每活动/每目标的管理注意力成本随规模下降 6×；协议口径用户呈报次数保持 1 次，尽管待裁决项从 5 增至 30（决策队列把线性项数压缩成一次呈报）。
3. 主管**运行时总调用**从 20 增至 70（3.5× < 6×），因为每目标必需的派发 1 次 + 评审 1 次（共 2 次/目标）仍在，
   但固定协调开销（10 次）不随目标数增长。这部分每目标必要动作如实保留、不计入「注意力膨胀」。
4. 按 g-698 契约，正常执行/正常等待不依赖周期唤醒：本实测不假设任何预算到期唤醒；3 轮执行中每轮只有 1 次 `graph_delta`
   与 1 次 `graph_decision_center` 读取（队列项 0、无行动项、无用户呈现），等待本身不产生额外巡检或协调成本。

### 3.2 可复核

上述所有计数由 `scripts/g703-cognitive-cost-validation.mjs` 在真实工具入口处角色化累加并写入 JSON
（`scenarios.*.supervisor_calls` / `executor_activity` / `user_interruptions` / `scaling` / `presentation_probes`）；
用户呈报计数另由读取日志 + 呈报记录核算（`user_interruptions.presentation_accounting`），
每个计数的累计断言（`assertions` 1056/1056）在失败时 `exit=1`。

---

## 4. 质量约束不下降的证据

### 4.1 判据满足率

- 30 目标：**30/30（100%）** 目标完成 `graph_set_criteria` 的判据在交付后 `allCriteriaVerified=true`；
  且独立核对候选提交内容：`git show <candidate>:goal-NN.txt` 逐目标等于判据要求的 `token-NN`（不是只看标记）。
- 5 目标：5/5；评审记录 `conclusion=PASS` 30/30；最终状态 `delivered` 30/30。
- 未改变判据完整性门禁（产品源与 `3bd1a9a` 无 diff，全量测试覆盖既有判据门禁）。

### 4.2 测试可靠性

- 产品源未改（`core/`、`dsh-graph-host/`、`prompts/`、`scripts/build.sh`、`package.json` 与 `3bd1a9a` 逐字一致）；未删改/削弱任何既有测试。
- 全量测试（本工作树，`node scripts/run-tests.mjs`）：

```
evidence: suite=full passed=4374 failed=0 skipped=0 cancelled=0 todo=0 exit=0 ms=107770
```

- 命令：`node scripts/run-tests.mjs`；`[run-tests] ✔ 自证通过：tests=4374 (>0) skipped=0 fail=0 cancelled=0 todo=0 pass=4374 exit=0 ms=107770 glob=core/tests/*.test.ts`。
- 验证脚本自身断言：`1056/1056 passed`（`node scripts/g703-cognitive-cost-validation.mjs --json --out ...`，`exit=0`）。

### 4.3 交付证据完整性

- 30/30 attempts 的 `results-att-001.md`：归档段 `state=reviewable`、`gaps=[]`、`captured=true`、`assembled=true`；
  生命周期段 `canEnterReview=true`；候选与真实执行树 HEAD / attempt 元数据一致。
- 30/30 个评审记录落盘 `reviews/rev-att-001-01.md`，`status=completed`、`conclusion=PASS`，绑定各自候选 SHA。
- 事件流 604 条可核对（`goal.transition` 90、`attempt.status_reported` 90、`batch.authorized` 30 等），
  每个目标可回溯 goal.md → attempt → results → review → batch.authorized。

### 4.4 用户授权有效性

- **人工 gate 未被机器替代**：验收前 30/30 目标状态仍为 `review`（未自动交付）；
  `graph_decision_center` 对图根逐文件 sha256 快照前后完全一致（只读），队列项全部 `requires_human:true`，不自动裁决。
- **批量不合并授权**：30 个目标各自写一条独立 `batch.authorized`（同一 `batch_id`、各自 `order`/事件下标、`pre_status=review` / `post_status=delivered`）；
  `batch.started`/`batch.completed` 各 1 条记录批次；每成功目标仍走与单目标相同的 `resolveAccept` 门禁。
- **负向探针（真实工具入口）**：
  - reviewer 身份直接调用 `graph_resolve_accept` → 被拒（`复核子代理身份不得执行「graph_resolve_accept」…Human Gate`）；
  - reviewer 身份调用 `graph_batch_manage(accept)` → 被拒（同上）；目标状态保持 `review`（零副作用）；
  - 批量混入未完成目标（`planning`）：合格目标成功交付，未完成目标 `rejected / gate_rejected`，`goal.md` 字节不变、目标事件数 0（零目标级副作用）。

### 4.5 工作区隔离可靠性

- 30/30 派发返回 `isolated=true`、`worktree_created=true`、`worktree_reused=false`；
  真实建出 30 个独立 worktree（`git worktree list` 实测 31 棵树 = main + 30 棵执行树），路径与分支一一对应且互不重复。
- 30/30 attempt 元数据记录 `worktree.path` / `worktree.branch` / `worktree.head=base`（锚点保持基线）；
  主工作区 `HEAD` 在 30 次提交后仍等于基线，主工作区不含任何目标文件，候选提交均**不是** `main` 的祖先（未合入 main）。
- 5 目标场景同样 5/5 通过；真实 `.dsh-graph` 未被写入（全部在 `tmp/g703-validation-*` 沙箱内完成并清理）。

---

## 5. 发现的问题与归因（本 Goal 不打补丁、不加门禁）

| # | 发现 | 归因 | 处置 |
|---|---|---|---|
| 1 | 固定管理提示词字节相对 g-688 七样本全部上涨（+6.23%～+13.70%），roadmap 「降低 35%–50%」未达成；框架固定占比中位数仍 97.21% | v1.4.0 骨架/分区/守卫与 v1.6.0 追加内容的既有累计成本；`docs/execution-prompt-cost-baseline.md` §7.9.8 已登记 | 如实报告；**不在本收口 Goal 改提示词** |
| 2 | 交付报文要求段 1970→2021 B（+51 B）；实际 results 文件 7478 B/132 行（机器事实为主，执行者自述仅 84 B） | 交付证据采集/归档/生命周期段落成本（g-691 一带引入），及骨架措辞调整（g-718 等） | 如实报告；证据完整性收益与此成本并列呈现 |
| 3 | 主管每目标必需的派发（`graph_start_attempt`）+ 评审（`graph_start_review`）仍是逐目标 2 次，30 目标共 60 次；`graph_batch_manage` 只覆盖 candidates/accept/record | `g-701` 批量协作范围仅到验收；派发/评审无批量面板 | 如实登记为残余限制；**不是 P0**，注意力/活动口径已证明非同步增长 |
| 4 | g-688（及 v1.3.0）没有主管工具调用次数、用户呈报/打断次数、实际 results 文件长度基线；只有提示词字节与固定报文段 1970 B | `g-688` 范围仅执行提示词成本基线；v1.3.0 无测量记录（§7.9.8） | 不编造历史数字；用同版本 5 vs 30 受控对照 + 协议基线（逐项呈报）补证；若需历史对照，应另立 v1.3.0 测量工程 |

未发现 P0 级缺陷；验证方案成立（30 目标真实版本完整跑通正式链路）。

---

## 6. 复跑与未验证边界

### 6.1 复跑

```bash
bash scripts/build.sh
node scripts/g703-cognitive-cost-validation.mjs --json --out tmp/g703-validation.json
node scripts/run-tests.mjs
```

- 沙箱位于 `tmp/g703-validation-*`，默认 `finally` 清理；加 `--keep` 可保留人工检查。
- 30 目标场景会真实创建 30 棵 worktree、30 次提交、30 次评审与批量验收，耗时数分钟（单进程、无真实 LLM）。
- 脚本 `--skip-prompt-measure` 可跳过 §2.1 的既有测量脚本（其余指标独立复跑）。

### 6.2 未验证 / 覆盖边界

- 使用确定性 provider stub（`subagents.startActivation` 捕获），**未调用真实 LLM**；验证的是工具/事件/Git/门禁链路，不测模型延迟与 token 成本。
- 验收走正式工具入口（`graph_batch_manage` / `graph_resolve_accept` 拒绝路径）；GUI/HTTP 验收路径未在本脚本内重测（由既有 `g696`/`g700` 测试覆盖）。
- 未在原生 Windows 上运行（WSL2 Linux 环境实测）；未测超过 30 目标的大规模。
- g-698 的周期唤醒契约由全量测试覆盖；本脚本不依赖唤醒，未额外模拟真实 wall-clock 等待与 care 定时器。
- 链路中执行子代理按执行提示词自行 `graph_transition → review`；若执行者未迁 `review`，g-699 增量将其计入 `normal` 而未标 `completed` 的异常路径未在本脚本覆盖（已如实记录，不改产品）。

### 6.3 v1.6.0-alpha.2 返工复跑（g-698 / g-699 / g-700）

- 绑定基线更新为返工提交后的最终 SHA `3bd1a9ab42a81cff4e76fd37f5069e8134e998c6`；在该 SHA 的隔离 worktree 上重建 `dist/` 后运行 `node scripts/g703-cognitive-cost-validation.mjs --json`。
- 结果：`binding.product_source_unchanged = true`（对 `core/`、`dsh-graph-host/`、`prompts/`、`scripts/build.sh`、`package.json` 的 diff 为空），断言 **1056/1056 通过，exit=0**；既有断言与保护逻辑未删除、未弱化。
- 口径提醒：§2.3 的「用户呈报次数」始终是**协议定义下的用户呈报计数**（主管每把一次非空决策队列呈报给用户计 1 次；由真实 `graph_decision_center` 读取日志 + harness 呈报记录核核算，`is_human_interruption_measurement=false`），**不是实际人类注意力/打断的实测**。
