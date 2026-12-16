# g-695 评审消费统一证据（roadmap v1.5.0 Goal 1.5-F）

**目标**：让评审代理**不重复劳动**（执行者已确认的基础事实由机器直接送达），同时**不轻信**
（执行者结论一律以「执行者声称」呈现，并与候选逐字对账）。本页是该双重约束的**三项裁决**与
评审输入格式的唯一真源；实现真源在 `core/ops.ts`（渲染层）+ `dsh-graph-host/index.js` 的
`dispatchReview`（材料装配）+ `prompts/review-task.{zh,en}.md`（评审纪律正文）。

---

## 1. 评审输入怎么组装（裁决一：三段如何插入而不挤占预算）

`graph_start_review` / `POST /api/dsh-graph/start-review` 共用 `dispatchReview`，派发前现场装配：

```text
<身份：goal / attempt / 目标定义文件>            ← 既有
被审查的候选 commit / 基线 commit / 评审工作区    ← 既有（候选/基线是判据 6 的三要素之二）
**目标定义（原文）** / **验收判据（原文）**        ← 既有（判据是三要素之三）
**审查范围**（基线→候选的变更路径）              ← 既有
**复核指导**（主管可选）                          ← 既有
## 已采集证据                                    ← g-695 新增（机器渲染）
  - 采集方式 + 采集时间
  - 10 条采集事实（采不到也逐条 NOT_COLLECTED），每条带 source= / method=
  - 测试类事实未采集时的显式提示
  ### 执行者自述（不是事实）  ← 每行「执行者声称「X」」
  ### 候选一致性            ← review_candidate / evidence_candidate / verdict
## 需要独立判断              ← g-695 新增（固定四项 + 「本节不是结论」尾句）
## 评审材料边界 / 报告骨架 / 审查纪律   ← 既有资产正文
```

**为什么放这个位置**：候选绑定、判据、范围在前（先知道「评什么」），证据与对账紧随（再知道
「凭什么」），纪律正文在后。新增两段夹在既有可变块之后、固定纪律之前，不会把纪律挤到中段。

**为什么不塞进 `guidance`**：主管手写背景说明正是被替代的固定成本；机器渲染的部分必须由代码保证
（判据 2/3/5 是产品行为，不能靠主管记得写）。

**预算**：单值上限 `REVIEW_EVIDENCE_VALUE_MAX_CHARS = 240`（超长截断并标 `…[截断]`），自述每行
上限 400 字。实测（6 条判据 + 10 条事实 + 短自述）约 7.2 KiB；事实越多、未采集原因越长则越大，测试断言 `< 20 KiB` 兜底。

## 2. 「不能轻信」如何在输入层体现（裁决二）

`Assessment` 类证据（g-690）已经保证「自述不冒充事实」，但那是在**结果文件**层面；评审输入的
层面还缺三件东西，所以本目标补的是**呈现与对账**，不是再造一套证据模型：

| 机制 | 落点 | 保证 |
|---|---|---|
| 事实行逐条带 `source=` / `method=` | `REVIEW_EVIDENCE_SOURCES` / `REVIEW_EVIDENCE_METHODS`（闭集，与 `COLLECTION_KEYS` 一一对应） | 判据 2：读得出「谁、用什么方式」采到的 |
| 自述只出现在「执行者声称「X」」行里 | `renderReviewExecutorClaims()` | 判据 3：文本无论怎么写都不会成为结论句 |
| 自述里的 `#` 标题 / `- [collected]` 伪事实行被降级 | `neutralizeReviewClaimText()` | 判据 3：执行者无法伪造机器事实槽位（降级而非删除，保留「他到底写了什么」） |
| 测试类事实缺席时显式说明 | `renderReviewCollectedFacts()` 的「测试类事实未采集」行 | 判据 3 负向对照：声称全绿而 Facts 无测试条目时，输入明说「只能算声称」 |

**被否方案**：从自述里解析「测试通过」并做语义判定 → 否决。自由文本解析会把数据提升成结构，
正是 g-690 明令禁止的冒充路径；而且判据说的是「让评审者看见自述的真实身份」，不是「让机器判断
自述真假」。

## 3. 证据与候选不一致怎么暴露（裁决三）

`reviewCandidateConsistency()` 纯函数，输入两个值、输出两个字段：

- `commit_identity`：**逐字**比对（`same` / `different` / `unknown`）；
- `verdict`：`match` / `mismatch` / `not_collected` / `unknown` —— 四值互不合并。

为什么两个都要：`abc1234` 与全长 SHA 指同一提交是**正常差异**，逐字比对会说 `different`；
若只给逐字结果，评审者会把正常差异误读成不一致。反过来若只给 `verdict=match`，
「候选究竟是不是逐字同一个」就看不见了。两者并列，读取方自行判断。

**证据记录的候选**取自本次 attempt 结果文件的证据段（`git.candidate_commit` 事实的 `candidate=`
标签，形如 `<baseline>..<candidate>`）；无证据段时回落采集事实的 `git.candidate_commit`。
不一致时输入写 `verdict=mismatch` + 一句「不是同一个提交，不得直接用于本候选的结论」。

## 4. 评审仍要独立（判据 4 的边界）

`REVIEW_INDEPENDENT_JUDGMENT_ITEMS` 固定四项（实现是否满足判据 / 遗漏的边界条件 / 证据是否与候选
一致 / 回归风险）+ 尾句「本节材料是**待核实的输入**，不是评审结论」。纪律正文（`review-task.*.md`）
三处收紧：

- 「已采集证据只省去资料整理，不省去判断」；
- `verdict=mismatch` 时不得用该证据下结论；
- 测试类事实未采集时，「测试通过」的结论必须出自评审者自己的只读运行并写明命令。

**不回退的旧行为**（`g436-review-wiring` 判据 3 守卫仍全绿）：作者 brief、评论、返工 handoff、
自报 PASS 哨兵串一律不进输入；结果文件**文件名**也不进输入（出处只写「本次 attempt 的结果文件」）。

---

## 5. 验证

| 层 | 命令 | 结果 |
|---|---|---|
| focused | `node scripts/run-tests.mjs core/tests/g695-review-evidence-input.test.ts` | 13 例全绿 |
| 负向对照（变异留痕） | 去掉「执行者声称」前缀 / 候选永远判 match / 去掉 source+method | 分别 3 / 2 / 3 例转红 |
| shakedown | `node scripts/test-tier.mjs shakedown` | 254 文件 3250 例全绿 |
| integration | `node scripts/test-tier.mjs integration` | 316 文件 4048 例全绿 |

新测试登记在 `core/tests/tier-manifest.json` 的 shakedown 层（`g695-review-evidence-input.test.ts`）。
