# dsh-graph 核心层 Schema（草案 v0.1）

> 存储格式决策：叙事内容用 **Markdown + JSON frontmatter**，运行履历用 **JSONL**，
> 派生索引用 JSON。所有文件存于 workspace 的 `.dsh-graph/`，git 友好。
>
> 实现决定（dogfood 发现#3）：frontmatter 与 `*.yaml` 一律使用 **JSON（YAML 的子集）**，
> 引擎用标准库 `JSON.parse` 解析（R-01 零依赖约束下无 YAML 解析器）。
> 状态重建规则：`goal.created`→draft；`goal.planned` 在 draft 时→planning；
> `goal.transition`→details.to（details.to 非法状态值时忽略，发现#4/#6）。
> `goal.moved` 记录排期/位置移动（backlog ↔ goals ↔ versions），**不影响状态**。

## 1. 目录布局

```
.dsh-graph/
├── project.yaml              # 项目配置与自动化边界默认值
├── rules.md                  # 整体工作规则约束（§2.4）
├── backlog/                  # 暂存目标（未定形态），每目标一个 .md
│   └── <goal-slug>.md
├── goals/                    # 独立目标（不设版本直接执行，R-05）
│   └── <goal-slug>/
│       ├── goal.md
│       └── attempts/...
├── versions/
│   └── <version-slug>/
│       ├── version.md        # 版本定义、范围决策、集成测试决策、发布记录
│       └── goals/            # 本版本的目标文件（从 backlog/ 移入即排期）
│           └── <goal-slug>/
│               ├── goal.md
│               └── attempts/ # PK 或重做的各次尝试（§2.3）
│                   └── <attempt-id>/
│                       ├── attempt.md    # 执行者、沙盒、履历摘要
│                       └── delivery/     # 该 attempt 的独立交付目录
├── memory/
│   ├── memory.jsonl          # 结构化长期记忆唯一真源（§6，事件流 memory.added/replaced/removed）
│   └── long-term/            # 可选项目文档（**非记忆真源**，引擎不读取/不索引），每条目一个 .md
│       └── <slug>.md
├── skills-index.yaml         # 已沉淀技能索引（§7）
├── events.jsonl              # 运行履历，append-only，全系统唯一真相源
└── index.json                # 派生缓存（看板查询加速），可从源文件重建，勿手改
```

约定：

- 目标的归属由**文件位置**决定（`backlog/` 暂存 vs `goals/` 独立 vs `versions/<v>/goals/`
  版本内），frontmatter 中的 `version` 字段为冗余便利字段，引擎负责保持二者一致；
  移动文件即改变归属，git 历史天然记录全部排期变迁；
- 所有 ID 全局唯一、稳定、不可复用；slug 人类可读，改名时 ID 不变；
- 引擎只写 frontmatter 的受管字段与受管小节（见各实体定义），其余区域人和 LLM 自由编辑。

## 2. 目标（goal.md）

```markdown
---
id: g-108                 # 连号制：创建时取现有最大数字编号 +1（g-001…g-9999），永不复用、永不改写
                          # （历史随机 8 位 id 如 g-a92e1406 合法存在，不参与连号序列）
title: 实现登录接口限流
status: collecting          # 状态机见 §7
blocked_reason: null        # status=blocked 时必填
created_at: 2025-08-20T10:00:00+08:00
created_by: human           # human | agent | supervisor
version: v0.3               # null 表示未入版本（backlog/ 或 goals/，由文件位置区分）；须与文件位置一致
scope:                      # 目标工作范围（脚本信任模型依据；验收脚本必须在此之外）
  - core/
depends_on:                 # 数据流依赖（§2.2），建边时引擎做环检测
  - goal: g-01J4W0AB3C
    consumes:               # 消费上游的哪些产出
      - delivery/api-spec.md
relations:                  # g-379：目标间「覆盖/调整/补充」关系（类型闭集，建边时校验）
  - type: supersedes        # supersedes | amends | extends | related
    goal: g-107             # 关系对端目标 id；自关联/不存在/已删除一律拒绝（已归档放行并标注）
                            # depends_on 不得写进 relations（写入拒绝 + validate 报错）：见上方 depends_on 字段
superseded_by: g-108        # g-379 派生镜像：入向 supersedes 的源目标 id；引擎维护，请勿手工编辑
review:
  reviewer: ai              # human | ai
  prompt: null              # 自定义审核提示词（可覆盖项目默认）
pk:
  lanes: 1                  # >1 即并行 PK；默认 1
  sandbox: worktree         # worktree | directory | container
rules_snapshot: r-2025-08   # planning 时规则库版本快照，规则变更据此标记复核
skill_refs: []              # planning 引用的技能
---

## 目标描述
（创建时填写：做什么、范围、约束。自由文本。）

## 收集计划
<!-- planning 阶段 LLM 生成：要收集哪些信息、是否需要人工补充 -->
- [ ] 现有登录接口的认证链路代码位置
- [ ] 网关层是否已有全局限流可复用
- [x] ~~QPS 预期量级~~（人工补充：峰值约 200 QPS）

## 质量判据
<!-- 判据先于执行：in_progress 之前本节必须非空且已确认 -->
1. 超出限流阈值返回 429 与 Retry-After 头
2. 限流阈值可配置，不硬编码
3. [script] scripts/check_rate_limit.sh

## 证据台账
<!-- 受管小节：引擎维护；每条证据带来源、时间、freshness -->
| id | 内容 | 来源 | 时间 | freshness |
|----|------|------|------|-----------|
| ev-01 | 网关无现成限流组件 | code search | 2025-08-20T10:12 | fresh |

## 处置分支
<!-- 可覆盖项目默认的四条标准路由；留空即用默认 -->

## 依赖我的下游
<!-- 受管小节：引擎维护的反向索引，便于看板连线与交付通知 -->

## 目标关系
<!-- 受管小节（g-379）：由 frontmatter 的 relations/depends_on 派生；无关系时引擎会移除本小节 -->
```

**受管字段不变式（引擎校验）**：

- `status` 只能是 §7 状态机中的合法值，迁移只能沿有向边；
- 进入 `in_progress` 前：`质量判据` 小节非空、`rules_snapshot` 已记录、判据确认事件存在；
- 验收脚本（判据中的 `[script]` 项）路径必须落在 `scope` 之外，且在 planning 时由规划方
  编写冻结；执行期间脚本变更视同判据变更；
- `status: blocked` 时 `blocked_reason` 非空；
- `depends_on` 不得构成环（建边时检测）；
- `relations[].type` 只能承载 `supersedes/amends/extends/related`；自关联、
  不存在的目标 id、已删除 id 一律拒绝（已归档对端放行并标注「已归档」）；
- `supersedes`/`amends` 替代链不得构成环（与 `depends_on` 环检测复用同一 DFS 实现）；
  报错含完整环路径；`extends`/`related` 允许互引；
- **`depends_on` 不得写进 `relations`**（写入路径拒绝、`validate` 报错、读取侧不采信）：
  每种类型只有一个权威存储——`depends_on` ⇒ `depends_on` 字段，其余 ⇒ `relations` 字段；
- `meta.superseded_by` 必须与关系条目派生值**全等**（缺失/多余/被删除同样报错）——禁止双真相；
- `review.reviewer: human` 的目标，完成声明者与审核者不得为同一人（多人场景）。

### 2.4 目标关系（relations，g-379）

**单一真源**：关系只写在各 `goal.md` 的 frontmatter。`index` / 看板卡片 / `goal.md` 的
`目标关系`、`依赖我的下游` 小节**全部为派生视图**，引擎在关系写入时重算，不手工双写。
每个类型**只有一个权威存储**：`depends_on` ⇒ `depends_on` 字段（本目标的既有语义，不搬家）；
`supersedes/amends/extends/related` ⇒ `relations` 字段。

- **`relations` 不承载 `depends_on`**：`normalizeRelation` / `addRelation` 拒绝写入，
  `validate` 对存量手写条目报错（文案指向 `depends_on` 字段），读取侧 `goalRelations` 不采信；
  关系写入/解除会顺手清理该非法承载（收敛，不留 validate 红残留）；

- **写入入口**：`addRelation` / `removeRelation`（core/ops.ts）、CLI
  `add-relation|remove-relation`、REST `POST /api/dsh-graph/relations`（查询用 `GET ...?goal=<id>`）；
- **幂等**：重复新增/解除同一关系为 no-op（不写文件、不记事件）；
- **留痕**：新增记 `goal.relation.added`、解除记 `goal.relation.removed`，
  `details={type,target,conflicted}`；
- **并发**：`base_relations`（`type:goal` 列表）与当前不一致 → `GraphConflictError`（REST 409）；
  `force=true` 时以本地内容覆盖并把 `conflicted=true` 记入事件；
- **落法 A（不新增状态）**：被整体覆盖不引入 `deprecated` 状态；`meta.superseded_by` 是
  入向 `supersedes` 的**派生镜像**（引擎维护），目标 `status` 原样不动 ⇒ 对版本发布
  `delivered` guard 零影响：**被覆盖目标仍计入** `validateVersionRelease`，不为其开旁路；
- **处置是人工的**：本目标不实现任何自动归档/自动改状态/发布路径处置提示；被覆盖目标的
  收尾由负责人或主管手动完成（必要时先 `postpone` 再 `archive`）；
- **跨版本引用**：放行，并在视图中标注 `cross_version`；
- **悬空引用**：对端归档显示「已归档」、对端删除显示「未知 id」且不崩 UI（`validate` 报告）；
- **展示**：列表/徽标式，**不引入任何图可视化库**（mermaid/cytoscape/d3-dag 等）。

## 2.5 上下文卡片（cards）

目标 Runner 的种子上下文，独立实体、看板可见。存放于目标目录下 `cards/<card-id>.md`：

```markdown
---
{
  "id": "card-01",
  "goal": "g-001",
  "title": "现有认证链路代码结构",
  "kind": "text",
  "status": "empty",
  "filled_by": null,
  "filled_at": null,
  "content_ref": null
}
---

（正文即卡片内容。卡片统一为「正文 + 可选附件引用」模型：正文里用 `@att/<相对路径>` 引用附件，
不再限制 text/file/image/data 类型，也不驱动任何业务分支；kind/content_ref 仅为兼容读取字段。）
```

- `status`：`empty | collecting | filled | reviewed`；
- `summary`：一句摘要；`child_id` / `parent_session_id`：收集子代理身份（看板抽屉可打开对应会话）；
- **收集计划的项即上下文卡片**（负责人 2026-08-20 决策）：goal.md 的"收集计划"小节不再单独
  维护待办清单，收集项直接建模为卡片；看板上卡片可打开抽屉查看摘要、全文与子代理链接；
- `filled_by` 记录填充来源：`human:<name>` / `agent:<childId>` / `goal:<id>`（子目标交付回填）；
- 卡片创建只要求 `title`（默认共享卡，`scope=goal` 显式建自有卡）；`kind` 为兼容字段、不限制、不参与业务分支；
- 目标 frontmatter 以 `context_cards: ["card-01", ...]` 有序引用，顺序即注入顺序；
- **附件**：合法相对路径可含安全子目录（如 `docs/report.md`），引用格式 `@att/<相对路径>`；附件实体
  存放于项目根 `.dsh-graph/attachments/`；拒绝绝对路径、`. / ..` 穿越、NUL、反斜杠、越界
  （realpath/lstat 包含校验）、对称链接的目录/目标与不安全覆盖；写入用 temp+fsync+rename（原子，不留半文件）。
  goal.md 正文同样可用 `@att/<相对路径>` 引用附件，引用保留/解析并有可审计校验（引用计数/摘要）。
- attempt 启动时把 `filled/reviewed` 卡片按序注入 runner 上下文（含正文引用的附件 refs + 审计摘要），注入清单记入
  `attempt.started` 事件的 `details.injected_cards`；
- 相关命令：`add-card` / `fill-card` / `review-card`；相关事件：
  `card.created / card.collecting / card.filled / card.reviewed`；
- 收集运行（`collecting` 状态）是目标之外的独立工作：可以是人工、subagent 运行
  （允许人工多次干预/回答/review），或升级为子目标（交付物回填卡片）。

## 3. 尝试（attempts/<id>/attempt.md）

```markdown
---
id: att-01J4XA77Q1
goal: g-01J4X9K2M8
executor: agent:k3          # agent:<model> | human:<name> | external:<desc>
sandbox_path: .dsh-graph/.../attempts/att-01J4XA77Q1   # worktree 或目录
started_at: 2025-08-20T11:00:00+08:00
claimed_at: null            # 完成声明时间；声明即触发 review
status_line: null           # 执行中 agent 汇报的一句最新状态（卡片显示用；每次汇报追加 attempt.status_reported 事件，卡面只取最新）
result: pending             # pending | selected | merged | rejected | superseded
---

## 执行笔记
（执行者自由记录；短期记忆的载体之一）

## Review 记录
<!-- 受管小节：判据逐条核验结果；PK 时另附横向对比结论 -->
```

约定：

- 交付物写入该 attempt 的 `delivery/`，完成声明 = `claimed_at` 非空 + 交付物存在；
- `delivery/` 只进不出：打回重开产生**新 attempt**，旧 attempt 完整归档（PK 落选者与失败
  尝试都是长期记忆素材）；
- 单 lane 目标也使用同一结构（`lanes: 1` 即只有一个 attempt 目录），模型不特判。

## 4. 版本（version.md）

```markdown
---
id: v-01J4VZ88KX
name: v0.3
status: active              # planning | active | integrating | released（可经负责人确认恢复 active）
created_at: 2025-08-18T09:00:00+08:00
---

## 范围
<!-- supervisor 与负责人商定：本版本包含哪些目标、为何纳入/排除 -->
（目标清单为受管小节，引擎按 goals/ 目录维护）

## 集成测试决策
<!-- 安排或显式跳过；跳过必须给出理由（"没做"不是合法结论） -->

## 人工测试与测试数据
（人工测试入口说明、测试数据编制记录）

## 发布记录
<!-- 受管小节 -->
```

版本级复合结论不单独存储——由引擎按 `goals/` 内各目标 status 实时求值
（`depends_on_conclusions` 语义），结果写入 `index.json` 缓存。

## 5. 规则库（rules.md）

```markdown
---
version: r-2025-08          # 任何规则变更递增此版本号
---

## R-01 代码规范
- 层级：project
- 所有新代码必须通过 `pnpm lint`；禁止向 `legacy/` 新增代码。

## R-02 预算
- 层级：global
- 单目标 PK 不得超过 3 lanes。
```

- 每条规则有稳定 ID（`R-xx`）、层级（global / project / version）与正文；
- 目标 planning 时快照 `rules_snapshot`；规则版本前进后，引擎将在途且受影响的
  目标标记"判据需复核"，并写入履历。

## 6. 长期记忆（`memory/memory.jsonl` 为唯一真源）

结构化条目经 `graph_memory_add` / `graph_memory_recall` / `graph_memory_replace` / `graph_memory_remove`
管理，事件流追加到 `memory.jsonl`（`memory.added` / `memory.replaced` / `memory.removed`）：

```json
{"ts":"…","actor":"agent:…","event":"memory.added","details":{"id":"mem-1a2b3c4d","kind":"project","scope":"on_demand","created_by":"agent:…","text":"…","importance":3,"source_goal":"g-…","source_ref":"memory/long-term/<slug>.md#单元","created_at":"…","updated_at":"…"}}
```

- `kind`：`project`（全局共享）/ `user`（按 owner 隔离，仅创建身份可见）；
- `scope`：`standing`（≤200 字，作为系统 Prompt 常驻注入；仅限人类明确要求或安全禁令）
  / `on_demand`（默认，按需 `graph_memory_recall` 检索）；
- `source_goal`：真实来源目标（目标不存在即拒绝，**不得为过校验而伪造**）；无来源目标的
  旧文档迁移留空，来源写进 `source_ref`；
- `source_ref`（可选）：迁移来源键（如旧文档路径 + 单元标识）。提供它时同来源重复 add
  **幂等**——同输入返回原 ID 且不重复追加事件、已被 `replace` 保留后续修订、已被 `remove`
  明确跳过不复活、同来源不同输入判冲突；`replace` 原样保留该字段。**user 类条目的幂等键按
  owner 隔离**（与 recall/replace/remove 的 `owner === actor` 同口径）：他人 `source_ref` 命中
  一律按**无命中**处理（该 actor 写入自己的新条目），**绝不回传他人条目 ID 或正文**；
  project 类为 workspace 全局键，任何 actor 都命中同一条目。

`memory/long-term/*.md` 保留为**可选项目文档**（架构自述等）：引擎不读取其内容、不索引、
不自动同步，修改/删除这些文件不影响 recall 与自动注入，也不要求维护任何索引文件。
提炼（promotion）由 supervisor 在目标交付时发起并**显式确认摘要**后逐条 add，
自动化边界按 §5 配置；**不自动读取旧文档、不调用 LLM、不把长文静默截断为条目**。

## 7. 状态机与事件

### 7.1 目标状态机

```
draft → planning → collecting → ready → in_progress → review → delivered
  │        │           │          │          │          │
  └────────┴───────────┴──────────┴──────────┴──────────┴→ blocked（任意阶段可入，解除后回原态）
                                                     review → in_progress（打回，新 attempt）
                                                     review → delivered 同时派生新目标（部分实现/遗留问题）
```

补充：无收集需求时允许 `planning → ready` 直达（跳过 collecting；收集不是形式主义，负责人 2026-08 指示）。

### 7.2 版本状态机

```
planning → active → integrating → released
                         released ──(负责人确认，version.status_changed)──→ active
```

`released` 是发布后的默认终态；仅 `human:*` / `supervisor:*` 通过受控接口并明确确认，才可撤销发布恢复为 `active`。恢复不会绕过再次发布时的全部非归档目标 `delivered` guard；拒绝或取消确认不写状态事件。

### 7.3 事件（events.jsonl，每行一个事件）

```jsonl
{"ts":"2025-08-20T10:00:00+08:00","actor":"human:miuzel","event":"goal.created","goal":"g-01J4X9K2M8","details":{"title":"实现登录接口限流"}}
{"ts":"2025-08-20T10:05:11+08:00","actor":"agent:k3","event":"goal.planned","goal":"g-01J4X9K2M8","details":{"criteria_count":3,"rules_snapshot":"r-2025-08"}}
{"ts":"2025-08-20T10:12:40+08:00","actor":"agent:k3","event":"evidence.added","goal":"g-01J4X9K2M8","details":{"evidence_id":"ev-01"}}
{"ts":"2025-08-20T11:00:00+08:00","actor":"agent:k3","event":"attempt.started","goal":"g-01J4X9K2M8","details":{"attempt":"att-01J4XA77Q1"}}
{"ts":"2025-08-20T12:30:00+08:00","actor":"human:miuzel","event":"completion.claimed","goal":"g-01J4X9K2M8","details":{"attempt":"att-01J4XA77Q1"}}
{"ts":"2025-08-20T12:45:00+08:00","actor":"reviewer:ai","event":"review.failed","goal":"g-01J4X9K2M8","details":{"attempt":"att-01J4XA77Q1","failed_criteria":[3]}}
```

事件类型全集（草案）：`project.initialized / rules.changed / version.created /
goal.created / goal.planned / criteria.confirmed / criteria.updated / goal.transition /
dependency.added / evidence.added / goal.ready / attempt.started /
completion.claimed / review.passed / review.failed / pk.compared /
goal.delivered / goal.reworked / goal.blocked / goal.unblocked /
goal.spawned / goal.moved / card.created / card.collecting / card.filled / card.reviewed /
attempt.status_reported / version.scope_changed / version.integration_decided /
version.released / version.status_changed / memory.promoted / skill.proposed /
skill.created`

> g-170：`criteria.updated` 由 GUI 判据编辑保存（POST /api/dsh-graph/set-criteria）记录，
> details 含 `criteria_count` / `base_items` / `conflicted`；编辑绝不自动记录 `criteria.confirmed`
> （执行确认仍走既有 setCriteria/accept 路径）。
>
> g-752（G-01）：判据正式修订（`criteria.confirmed` / `criteria.updated`）details 另含
> `criteria_revision` / `criteria_digest` / `previous_digest` / `criteria_items`（修订后快照），
> goal.md frontmatter 记录 `criteria_revision` / `criteria_digest`；判据正文仍是可读 Markdown。
> 测试门禁凭证 `<goalDir>/credentials/<id>.json` 含可选 `criteria` 绑定
> `{ digest, revision, items }`；复用判定与判据快照/版本绑定（不一致即拒绝，旧版未绑定凭证仅在
> 凭证之后判据未修订时兼容）。验收结果/凭证与判据分文件保存，不写回判据文本。

原则：**任何状态迁移必须伴随事件**；events.jsonl 是唯一真相源，goal.md 的
frontmatter 状态可视为事件流的物化投影，允许从事件流重建。

## 8. 项目配置（project.yaml）

```yaml
name: my-project
defaults:
  review:
    reviewer: ai            # human | ai；单目标可覆盖
    prompt: null
  pk:
    lanes: 1
    sandbox: worktree
  disposition: {}           # 覆盖四条标准处置分支（§4）
supervisor:
  automation:               # 每个决策点独立配置（§5）
    scope_planning: human
    integration_decision: human
    rework: ai
    memory_promotion: ai
    skill_proposal: human
    release: human
modules:                    # 工作区级模块开关（只收真布尔或 null；未配置/畸形 = 开启；关闭不删除数据）
  tags: true
  memory: true
  shared_cards: true
  automation_prompts: true
  attachments: true
  request_notes: true       # 纸条整块切片：关闭后看板 chip/面板、两个消费工具、轮询/投递/注入与纸条服务端点均停；requests/ 原样保留
review:                     # 分级评审与快速放行策略配置（g-311/g-435）
  policy: auto              # auto | strict | none；null 为按目标类型派生
  regions:                  # 模块评估区域列表；普适默认 src/lib/app/packages/server/client/scripts/tests；显式 [] fail-closed
    - src
    - lib
  contract_paths:           # 冻结契约路径；默认 []（不猜契约，未登记时不触发 M1）
    - core/schema.ts
  non_product_prefixes:     # 产品代码行数统计排除前缀；默认 dist/ / node_modules/ / .worktrees/
    - dist/
```

## 9. 待决问题

1. 证据台账放 goal.md 表格 vs 独立 `evidence.jsonl` per goal——表格人读友好但引擎并发
   写要小心；倾向保留表格 + 事件流兜底。
2. `index.json` 的重建策略（每次事件后增量 vs 懒重建）。
3. PK 合并（merged）产物的存放位置：胜者 attempt 的 delivery 内新建 `merged/` 还是
   独立 attempt？倾向后者（合并也是一次执行）。
