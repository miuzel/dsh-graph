# g-690 统一机器证据模型（Facts / Assessment / Decision）

**目标**：v1.5.0「自然交付」Goal 1.5-A。把交付信息切成三类证据，且**三者不能互相冒充**。
本页是该决策与格式的**唯一真源**；实现真源在 `core/domain/evidence.ts`（纯函数）+
`core/ops.ts`（从原子真源映射）。

---

## 1. 三类证据的边界

| 类 | 内容 | 谁产生 | 本实现的数据来源（原子真源） |
| --- | --- | --- | --- |
| **Facts** | Git 基线、候选提交、变更文件、执行命令、测试结果 | 机器采集 | `attempt.md` 的 `meta.baseline_commit` / `meta.commit`；执行树 `HEAD`；`attempt.started` 事件的工作树快照；结果写入器的落盘事实（bytes / placeholder / truncated / source） |
| **Assessment** | 实现说明、设计选择、判据解释、已知风险 | 智能体撰写 | 结果文件正文（**原样**，不解析语义） |
| **Decision** | Reviewer 结论、Supervisor 核验、Human Verdict | 裁决方记录 | 评审记录重放（`reviewRecordViews`）；`review.fast_track` / `review.passed` / `review.objected` 事件 |

**关键设计**：Facts 与 Decision **没有一条**是从自由文本解析出来的——它们只从结构化真源映射。
「解析摘要再猜它是不是事实」这条路径根本不存在，这正是本目标要禁的冒充路径。

## 2. 三条硬规则在实现里的落点

| 硬规则 | 实现落点 |
| --- | --- |
| 智能体声称「测试通过」≠ 存在机器证据 | Assessment 只收正文原文；Facts 只由 Git/写入器事实生成。`assessmentFactCollisions()` 在「同一 `test.*` 键同时出现在两类里」时判红 |
| 测试命令退出成功 ≠ 所有业务判据满足 | `exitCodeVsCriteria()` 把 `command.*.exit_code` 与 `criteria.<n>.verified` 作为**两组独立键**返回；`criteriaVerifiedByFacts()` 只认后者 |
| 评审通过 ≠ 负责人已授权交付 | 评审结论来源 `decision:review`，accept 来源 `decision:accept`；两者是不同来源、不同键，读取方无法只凭一方推出另一方（实测：评审 PASS 后目标仍非 delivered，须经 `resolveAccept`） |

## 3. 格式演进策略（决策一）

**新增小节，不改旧字段**：

- `results-att-*.md`：机器头（`<!-- dsh-graph:results:begin/end -->`）**逐字不变且仍在文件开头**
  （既有解析器 / 事件 / 客户端按此消费）；证据段 `<!-- dsh-graph:evidence:begin/end -->`
  插在**摘要标题之后、正文之前**。正文本身逐字不动。
- **旧文件零迁移**：没有证据段 ⇒ `parseEvidenceBlock()` 返回 `present:false`，调用方保持既有行为，
  不报错、不丢正文。真实历史样本（本项目看板里基线版本写入的两份）已入库做正向对照：
  `core/tests/fixtures/g690/legacy-results-att-001-{g378,g451}.md`（sha256 写进测试）。
- **`results.md` 默认不嵌证据段**（团队的「派生摘要」口径），只有显式 `evidence: true` 才嵌。
  理由：`results.md` 会被反复 refresh / 归档，每份都嵌一段会漂移的机器事实，等于给每个目标的历史
  摘要加噪；证据的**常驻位置**是 attempt 结果文件。

### 格式（机读）

```
<!-- dsh-graph:evidence:begin -->
## 证据分类（Facts / Assessment / Decision）

### Facts（机器事实）

- [facts] source_key=machine:git attempt=att-001 candidate=<baseline>..<candidate> collected_at=<iso> key=git.baseline_commit value=<sha>
### Assessment（智能体判断）

- [assessment] source_key=agent:assessment attempt=att-001 candidate=… collected_at=… text=<正文原文>
### Decision（裁决记录）

- [decision] source_key=decision:review attempt=att-001 candidate=… collected_at=… key=review.rev-att-001-01 value=PASS/completed
<!-- dsh-graph:evidence:end -->
```

- **空组显式写 `- （0 条）`**：「某类证据为 0」必须看得见，「没写」不能冒充「没有」。
- 值里出现 `k=v` 形态时由写侧转义（`\k=v`），读侧还原——读写往返无损；**禁止**读侧猜测
  「哪些像键」，那等于把数据提升成结构。
- 语法问题（未知字段前缀 / 四要素缺失 / 结束标记缺失）一律进 `problems`，**不抛错**。

## 4. 适用范围（决策二）

**三条来源共用同一 `EvidenceItem` 形状与四要素**（判据 6）：

| 来源 | 归属 attempt | 正文进 | 备注 |
| --- | --- | --- | --- |
| 执行 attempt | 自身 | Assessment（子代理输出） | 自动截获路径 |
| review attempt | 被评审的 source attempt | Decision（`decision:review`） | 评审结论 + 有效/失效状态 |
| supervisor 自做改动 | 该目标**最近一个** attempt | Assessment（主管正文，`source=manual`） | 负责人常自做 patch，同样需要证据 |

四要素：**来源**（`source_key`）/ **所属 attempt** / **对应候选**（`<baseline>..<candidate>`，
两端都是机器值）/ **采集时间**（`collected_at`，取自事件流或 attempt meta 的真实时间戳，不另造）。

取不到就写 `unknown`：`unknown..unknown` 是**可判定的「未采集」**，不是编造。

## 5. 数据结构落点（决策三）

- **新模块** `core/domain/evidence.ts`：类型 + 判词 + 解析/渲染，纯函数、零 fs、零抛错。
  与 `domain/proof.ts`、`domain/criteria-purity.ts` 同一依赖方向纪律（不 import 宿主服务 /
  Node 内置 / SDK / GUI / 提示词）。
- **映射留在 `core/ops.ts`**（`collectAttemptEvidence()`）：它必须读 attempt meta、事件流与评审记录，
  属于有 IO 的组装层。域模块只接受**值**，不读盘。
- 并入 `model.ts` / `proof.ts` 被否决：`proof.ts` 是「完成证明」小节（人写的展示证据），
  语义与「机器采集的事实」不同，混在一起会造成第二套判定口径；`model.ts` 已是文档/判据正文的
  大杂烩，再塞一个格式解析器会让依赖方向更糊。

## 6. 不改变的东西

- 不改判据完整性、交付证据要求、人工裁决边界（roadmap 原则 4）；
- `graph_validate` **不新增**任何必填校验，证据段不参与判据 ✅ 判定，也不阻断 accept；
- 新增证据段**不是门禁**：它只是让三类证据可被机器读出并可被审计。
