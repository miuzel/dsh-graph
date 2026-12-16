# g-692 执行结果报文换代（roadmap v1.5.0 Goal 1.5-C）

**目标**：让执行子代理**只回答它真正知道的东西**——结果 / 验证与未验证 / 风险与裁决；
Git 事实与机器证据由引擎自动组装。这是 v1.5.0 最重要的用户体验变化。

本页是该换代的**三项裁决**与格式的**唯一真源**；实现真源在 `core/domain/report.ts`（纯函数）
+ `core/ops.ts`（`collectAttemptReport()` / `renderAttemptReportSection()`）。

---

## 1. 报文换代（裁决一：新模板怎样落地、旧模板怎样兼容）

### 新格式：三段

| 段 | 是否必填 | 内容 |
|---|---|---|
| **结果** | 必填 | 做了什么、为什么这样做 |
| **验证与未验证** | 可缺 | 跑过什么、结论；**明确写出没验证的部分** + 判据对应 |
| **风险与裁决** | 可缺 | 新增配置/API、已知残余风险、需主管裁决事项 |

- **`结果` 是唯一必填段**（缺了等于没交付）；另两段缺失只标 `NOT_PROVIDED`，**不阻断落盘**——
  报文格式不是门禁，`graph_validate` 不新增任何必填校验。
- **一句话报文合法**（judge 4）：`已修复目标标题换行问题，相关回归通过，无已知残余风险。`
  解析为 `format:"freeform"`，**不报错**，机器事实照常完整生成。
- 判据对应（「哪条判据由哪个证据满足」）**仍由子代理写**——roadmap 明确这个判断不能自动化。

### 模板落地位置

正文真源仍是 `prompts/attempt-report-skeleton.{zh,en}.md`（g-496 单一真源约束不变），
由 `core/ops.ts` 装配为派发注入文本的尾注。本次只**换正文**，begin/end 标记与装配逻辑未动，
故「除骨架块外与基线逐字节相同」的断言仍成立（`g374-report-skeleton` 逐条钉住）。

### 旧模板兼容（判据 6）

- **旧报文不报错**：`parseExecutorReport()` 对任何输入都返回 `problems: []`（格式不是门禁）。
- **旧报文的机器事实自述照旧对账**：`format:"legacy"` 时由 `extractLegacyMachineClaims()`
  抽出 `基线 / 候选 commit / worktree / 改动文件数 / 变更规模`，与采集结果逐项比对——
  否则「旧报文说改了 3 个文件」这类偏差会随格式升级永久消失。
- **真实历史样本入库**：`core/tests/fixtures/g692/legacy-results-att-001-{g314,g316}.md`，
  逐字取自本项目看板里基线版本写入的旧 6 项报文（sha256 钉死），**不自造假样本**。
  抽取器在这两份真实文件上都抽对了（含 `commit **\`a3bca3f\`**` 这种加粗写法与
  `18 文件 +1998/-8` 这种自然写法）。
- **旧结果文件零迁移**：没有报文段 ⇒ `parseExecutorReportBlock()` 返回 `present:false`，
  读取方保持既有行为。

## 2. 冲突呈现（裁决二：自述与采集不一致时怎么显示）

**规则：两个值都留，各标来源；不给「以谁为准」的结论。**

- `reconcileReportFacts()` 把自述与采集逐项比对，四种**互斥**状态：
  | state | 含义 |
  |---|---|
  | `agree` | 一致（sha 允许短/全长互指；规模按数字序列比对） |
  | `conflict` | 两方都有值且不一致 ⇒ 判据 3 的落点 |
  | `claimed_only` | 只有自述（采集未采集）——**不是**冲突 |
  | `collected_only` | 只有采集（自述没写）——**不**回填成「自述值」 |

- `conflict` 行在机读段里形如
  `- [conflict] key=git.changed_paths claimed=3 collected=5 excerpt=<原文>`：
  **`claimed` 与 `collected` 同时在场**，行内**没有**任何 `resolved` / `winner` / `preferred` 字段。
  自动选出一个「胜者」正是判据 3 禁止的「择优保留」。
- **读取方可见**：结果弹窗在 attempt 标题旁显示 `⚠️ 自述与采集冲突 N 项` 徽标
  （`results.conflictBadge`，zh/en 双语），不必翻完整篇 markdown 才发现。
- 未采集**不得**被当成冲突：`NOT_COLLECTED: <原因>` 不进比对值，该行记为 `claimed_only`，
  未采集原因单列（与判据 2/5 一致：「没采到」和「不一致」是两回事）。

## 3. 缺失标记（裁决三：缺段时留空、写「未提供」还是推断）

**规则：写 `NOT_PROVIDED`。不留空、不推断。**

- **`NOT_PROVIDED`（子代理没写）与 `NOT_COLLECTED`（机器没采到）是两个不同的串**，
  一个标记承担两种含义，读取方就再也分不清「没人问」和「问了没答」。
- 缺段渲染为 `NOT_PROVIDED: 报文未提供该段（风险与裁决）`；正文里**不含**任何补全内容。
- **禁止推断的实现保证**：`collectAttemptReport()` 的签名里没有任何「上下文 / 历史正文」参数，
  缺失段填充在结构上**无路可走**；负向对照用例先放入一份完整历史报文，再写入缺段报文，
  断言上一版的风险段**没有被拿来补**。
- 空段（有标题无正文）按缺失处理，并留下 `段标题存在但正文为空` 的可见问题记录。

## 4. 机器事实从哪来（判据 2）

只来自 `collectAttemptFacts()`（g-691），**不是**从正文抠、不是推断：

| 采集项 | 来源 |
|---|---|
| 基线 / 工作树 | attempt.md 的派发记录 |
| 候选提交 | 执行树 `HEAD`（回落 meta.commit） |
| 改动文件 / 变更规模 | `git diff --numstat -z`（两者同一次，必然自洽） |
| 执行开始 / 结束 | 事件流 `attempt.started` / 收尾事件 |
| 测试命令与退出码 | **当前宿主不可采集** ⇒ 一律 `NOT_COLLECTED: <原因>`（见 `docs/g691-auto-collect.md` §1.2） |

`collectAttemptReport()` 的签名里没有「让调用方告知文件数」的参数 ⇒ 自述改不了事实
（负向对照：把「改了 99 个文件，commit deadbeef」塞进三段报文，采集结果逐项不变）。

## 5. 落盘形态（格式演进策略沿用 g-690）

```
<!-- dsh-graph:results:begin -->        ← 机器头（逐字不变，仍在文件开头）
...
<!-- dsh-graph:results:end -->

> 覆盖说明/截断标注
## att-001 完成摘要

<!-- dsh-graph:evidence:begin -->      ← g-690 证据段（位置与内容逐字不变）
...
<!-- dsh-graph:evidence:end -->

<!-- dsh-graph:executor-report:begin -->  ← g-692 执行报文段（**追加在其后**）
## 执行报文（三段）/ 机器事实（自动采集）
format: structured|legacy|freeform
### 结果 / ### 验证与未验证 / ### 风险与裁决
### 机器事实（自动采集）
### 自述与采集对账
<!-- dsh-graph:executor-report:end -->

<子代理正文，逐字不动>
```

- **只追加新段落，不改旧段落**（g-690 决策一的同一条规则）：证据段位置、内容、机器头全部不动。
- **`results.md` 不带机读段**：`stripMachineBlocks()` 在 digest 输入与「交付快照首句」两处
  一并剥掉证据段与报文段——机读事实会随采集时刻漂移，放进摘要输入既挤占 8 KiB 预算，
  又诱导摘要子代理复述机器事实（旧 6 项报文的老毛病）。两处**共用一份剥离实现**，
  新增第三类机器段落时不会再漏掉一处。

## 6. 不改变的东西（roadmap 原则 4）

- 不改判据完整性：`graph_set_criteria` / `graph_validate` 的必填校验**一条未增**；
- 不削弱交付证据要求：`g-690` 三类证据与 `g-691` 采集契约原样保留，新段是**追加**；
- 不改人工裁决边界：报文段不参与判据 ✅ 判定、不阻断 accept、不影响 `delivered` 人工 gate；
- 不改 `main`、不打 tag、不发布。

## 7. 测试

- `core/tests/g692-executor-report.test.ts`（shakedown 层，15 例）逐条对应判据 1–6，
  含**两条真实构造的负向对照**（冲突必须点红：变异「conflict → agree」与「缺失段用上下文填」
  各使 2 条用例变红，还原后全绿）。
- 真实历史样本：`core/tests/fixtures/g692/`（sha256 钉死，样本不得被改写）。
