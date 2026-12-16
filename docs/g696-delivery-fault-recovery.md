# g-696 交付链路故障恢复与回归验证（roadmap v1.5.0 Goal 1.5-G）

**目标**：v1.5.0 改的是**交付链路本身** —— 链路坏了，工程记录就是错的。前置六个目标
（g690–g695）各测自己的判据；本目标回答它们单独都回答不了的问题：**组合起来是否真的防住了
那四种交付故障**。

本页是「整合验证」的唯一真源；实现真源在
`core/tests/g696-delivery-fault-recovery.test.ts`（新套件）+ `core/domain/archive.ts`（两处修正）。

---

## 1. 五项验收指标 → 判据 → 断言位置

| 指标 | 判据 | 断言位置 |
|---|---|---|
| 候选与证据错误绑定 = 0 | 判据 2 | 证据段记录的真实候选 vs 另一真实 `commit-tree` 提交 ⇒ `mismatch` |
| 异常退出误判完成 = 0 | 判据 3 | 宿主闭集四种异常 stop（**故意给足正文**）⇒ `aborted` / 不可评审 |
| 验收门禁弱化 = 0 | 判据 5 | `checkDeliveryCompleteness` 七个失败面逐项仍拒绝 |
| 旧版结果记录可继续读取 | 判据 4 | 四份真实 v1.3.x 样本（g-314/316/378/451）可读且指纹稳定 |
| 断链可恢复 | 判据 1 / 6 | 断链 → 检测 → 补 → 回到 `reviewable`；补差额不改写既有段 |

## 2. 为什么必须「整合验证」而不是重测：本套件抓到的两个真缺陷

两个缺陷都**不违反任何单个前置目标的判据**，只有把模块串起来跑真实链路才会暴露。

### 2.1 补写槽位标记与写入器漂移（判据 6）

`ARCHIVE_SLOTS.report` 手写了 `dsh-graph:report:*`，而 `renderAttemptResultsFile` 实际落盘的是
`dsh-graph:executor-report:*`。后果：一次「补差额」会把**已存在**的报文段当成缺失并**重复追加**
—— 正是判据 6 明令禁止的「改写已有证据」。

g-694 的单测没抓到它，因为该用例用的是**手写夹具**，而夹具里的标记也写错了（用错的样本验证错的
常量，两边一起绿）。修正：槽位改为直接引用 `report.ts` 的 `REPORT_BLOCK_BEGIN/END` 单一真源，
同时在 g-694 的夹具里改用真实标记，并新增「在真实写入器产出的文件上」的断言。

### 2.2 归档把异常结束的回合判成 `reviewable`（判据 3 / 指标②）

`attemptArchive` 的 `turn_ended` 取自 `activity.turn_ended_seen`，而 aborted/error/max-tokens/refusal
**同样会结束回合**，于是崩溃结果被判成 `reviewable`，与同一份事实下 g-693 的
`phase=aborted` / `canEnterReview=false` **自相矛盾**（同一个 attempt 两套结论）。

修正：`ArchiveInput` 新增可选 `turn_end`（复用 g-693 的 `classifyTurnEnd`，**不另造口径**），
只有 `completed` 才允许 `reviewable`；异常/未知结束计入新缺项 `abnormal_turn_end`。
`attemptArchive` 与写入器都按同一规则传入，保证「落盘时判定」与「事后重读」同源。

> 这两处都是**收紧**而非放宽：新增缺项只会让更多结果停在 `incomplete`，不会让任何东西更容易通过。

## 3. 真实构造 vs 假故障

五种故障都按真实链路形态构造，没有 mock：

1. **证据断链**：`subagent/end` 到达但 text 为空 ⇒ 写入器真实落**占位**文件（g-678 的形态）。
2. **候选错绑**：证据段由真实采集产生；对照候选用 `git commit-tree` 造出**真实存在但不同**的提交。
3. **异常退出**：`stopReason` 取宿主闭集，**故意给足正文**（模型崩溃前写了大半段 —— 最危险形态，
   文件看起来齐全却是半成品）。
4. **旧记录兼容**：四份**真实历史样本**（content hash 固定），断言不含任何新版段落。
5. **恢复路径**：断链 → 检测 → 真实写入器 `source=manual` 补写 → 重新判读回到 `reviewable`。

## 4. 负向对照（两个缺陷各自可证伪）

| 缺陷 | 撤掉修复后的现象 |
|---|---|
| 2.1 槽位漂移 | 判据 6 用例红（报文段被追加第二份）；g-694 多例连带红 |
| 2.2 异常结束 | 判据 3 用例红（`attemptArchive` 又给出 `reviewable`） |

两条均在提交前实测为红，修复后转绿 —— 故 2.1 / 2.2 不是「看起来对」，而是「改坏就会红」。

## 5. 回归与分层

| 层次 | 命令 | 结果 |
|---|---|---|
| focused | `node scripts/run-tests.mjs core/tests/g69[0-6]-*.test.ts` | 108 例全绿 |
| 域/构建守卫 | 同上 + `g393-domain.test.ts` + `g359-two-rename-fallback.test.ts` | 118 例全绿（含 `DIST_FILE_COUNT=140`） |
| shakedown | `node scripts/test-tier.mjs shakedown` | 3301 例 / 257 文件，0 失败 |
| integration | `node scripts/test-tier.mjs integration` | 4099 例 / 319 文件，0 失败 |

新测试登记在 `core/tests/tier-manifest.json` 的 shakedown 层。本次**未新增** `core/*.ts` 文件，
`dist/` 产物数仍为 140，`g359` 的 `DIST_FILE_COUNT` 无需调整。

环境前置（本 worktree 内 `tmp/`）：`node scripts/host-profile.mjs install 0.2.2-rc.5`（shakedown）
与 `0.2.3-alpha.3`（g-650 集成用例）各一次；缺失时对应用例整体报「宿主 profile 未安装」，与被测代码无关。

## 6. 边界

不改判据完整性、交付证据要求、人工裁决边界；不改 `main`、不打 tag、不发布。
恢复路径补完后状态回到 `reviewable` 只是**具备评审条件**，进入 review 仍由既有门禁与人工裁决决定。
