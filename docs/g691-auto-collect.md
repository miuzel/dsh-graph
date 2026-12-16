# g-691 自动采集 Git 与执行事实（roadmap v1.5.0 Goal 1.5-B）

**目标**：在 g-690 的统一证据模型之上，把「能稳定采集的事实」自动化，并让**采不到的东西显式标为未采集**。
本页是**宿主能力探测结论**与**采集契约**的唯一真源；实现真源在 `core/domain/collection.ts`（状态语义，纯函数）+
`core/ops.ts`（`collectAttemptFacts()` / `probeHostTestCapability()` / `attemptRunEvidence`）。

---

## 1. 宿主能力探测（硬约束 ①：必须实测，不得假设）

用 `cordis_inspect` 枚举宿主 Service / Event 目录，并对关键面做了**实际调用**验证。

### 1.1 探测结论表

| 运行时事实 | 宿主是否提供 | 本插件能否采到 | 结构化 | 结论来源 |
|---|---|---|---|---|
| 执行开始时间 | 是 | 是 | ✅ | `attempt.started` 事件的 `ts`（`readEvents`） |
| 执行结束时间 | **部分** | 是 | ✅ | `attempt.results_written` / `attempt.settled` / `attempt.abandoned` 的 `ts`；**未收尾 ⇒ 未采集** |
| 基线提交 | 是 | 是 | ✅ | `attempt.md` 的 `meta.baseline_commit`（派发记录） |
| 工作树 | 是 | 是 | ✅ | `attempt.md` 的 `meta.worktree`（派发记录） |
| 候选提交 | 是 | 是 | ✅ | 执行树 `HEAD`（`git rev-parse HEAD`），回落 `meta.commit` |
| 修改文件 / 变更规模 | 是 | 是 | ✅ | `git diff --numstat -z`（与门禁③**同一个** `gitRaw`） |
| **子代理 `bash` 的退出码** | **否** | **否** | ❌ | 见 1.2 |
| 构建/测试统计 | 仅当适配器给出 | 否（当前无适配器） | ❌ | 见 1.2 |

### 1.2 「测试命令及退出码」——为什么判定为**不可采集**（当前宿主）

这是本目标唯一需要实测判定的能力，实测了三条候选路径：

**路径 A：`tools/result` / `tools/post-execute` 事件（宿主工具观测面）**

`cordis_inspect` 确认这两个事件存在，签名把结果交给监听者：

```
'tools/result'(this: Scoped<ToolsService>, exec: Readonly<ToolExecution>,
                result: Readonly<ToolExecutionResult>): undefined
```

但 `ToolExecutionSuccess` 的形状是 `{ isError:false; value: JsonValue; content: ContentBlock[] }` ——
**没有 `exitCode` 字段**。`TerminalResultView.exitCode` 只是**展示视图**（`presentResult` 渲染用），
不是被持久化/可审计的执行事实；把它当事实等于从 UI 视图反推机器事实。

**路径 B：durable 会话日志的 `tool/call` + `tool/result`**

实际解压一个真实会话日志（`~/.dsh/sessions/<workspace>/<sid>/session.v4.jsonl.zstd`）核对：

```jsonc
{"type":"tool/call","data":{"callId":"…","name":"bash","arguments":"{…}"}}
{"type":"tool/result","data":{"message":{"toolCallId":"…","content":[{"type":"text","text":"…"}],
                                         "isError":false}}}
```

**没有** `exitCode`。退出码只以**文本**出现在 `content[].text` 里，而且是**单向**的：实测确认

- `bash` 正常结束（exit 0）⇒ 文本里**完全没有任何退出码标记**；
- `bash` 非零结束 ⇒ 文本末尾追加一行 `[exit code: 7]`。

也就是说：**exit 0 与「根本没有退出码信息」在文本层不可区分**。任何从这段文本正则抠
`[exit code: N]` 的做法，都正是本目标明令禁止的「根据自然语言伪造机器验证」——而且它还会把
「0」重建成一个**猜**出来的事实。

**路径 C：`ctx.subprocess.spawn()`（结构化退出码）**

抽象 `subprocess` 服务确实给出结构化事实：

```ts
interface SubprocessOutcome { exitCode: number | null; signal: NodeJS.Signals | null }
```

但它是**本插件自己 spawn 的进程**的结果。子代理在 `bash` 工具里跑的命令**不经过**本插件，
dsh-graph 无法拦截 —— 要能拦截就得注册一个同名 `bash` 工具抢占内建工具，那是**改变宿主工具语义**
（越界，且会与宿主内建实现冲突）。

### 1.3 结论与后续

**当前宿主下，「测试命令及退出码」判为不可采集 ⇒ 一律标「未采集」。**

`probeHostTestCapability()` 是这一判定的**可执行化**：真的 spawn 一条命令并读结构化退出码。
- 拿到整数退出码 ⇒ `structured:true`，能力成立，适配器给出的 `HostTestObservation` 才允许进 Facts；
- ENOENT / 被信号杀死 ⇒ `structured:false`，测试两项**标未采集**（这是**真实**失败路径，测试直接跑它，不 mock）。

将来若宿主提供「子代理工具执行的结构化退出码」适配器（例如 `tools/result` 增加 `exit_code`，
或子代理把测试命令交给 dsh-graph 代跑），只需产出 `HostTestObservation` 并让能力探测返回
`structured:true` —— Facts 侧无需改动。

---

## 2. 采集契约

### 2.1 采集项闭集（`COLLECTION_KEYS`）

| key | roadmap 行 | 来源 | 采集时机 |
|---|---|---|---|
| `git.baseline_commit` | 基线提交 | 派发记录 | attempt 结果落盘时 |
| `git.worktree` | 工作树 | Attempt | 同上 |
| `git.candidate_commit` | 候选提交 | Git HEAD | 同上 |
| `git.changed_paths` | 修改文件 | Git diff | 同上 |
| `git.change_scale` | 变更规模 | Git diff | 同上 |
| `run.started_at` | 执行开始 | Runtime | 同上 |
| `run.ended_at` | 执行结束 | Runtime | 同上（未收尾 ⇒ 未采集） |
| `host.exit_code_capability` | 宿主退出码能力 | **实测探测** | 调用方传入探测结论 |
| `host.test_command` | 测试命令及退出码 | 宿主能力存在时 | 同上 |
| `host.test_stats` | 构建与测试统计 | 适配器 | 同上 |

**采集时机＝attempt 结果落盘时一次性采集**（不是持续采集）。理由：结果文件是证据的常驻位置
（g-690 决策一），持续采集会产生一份与落盘时刻不一致的浮动事实，且要在每个工具调用上挂监听、
引入性能与一致性成本；roadmap 要求的是「交付时的事实快照」，一次性采集正好。

### 2.2 「未采集」与「采集到空值」必须可区分（判据 2 / 判据 4）

类型上做成判别联合，**无法混淆**：

```ts
type Collected<T> =
  | { status: "collected";     value: T | null;  reason: null }      // 允许是空值（[] / 0）
  | { status: "not_collected"; value: null;      reason: string }    // value 恒为 null，reason 必须非空
```

- 渲染：未采集 ⇒ `NOT_COLLECTED: <原因>`；采到空值 ⇒ `""`（那是**真实观测**）。
- `isNotCollectedMarker()` 让读取方一个 `===` 判断即可区分，**不必猜测**。
- `notCollected("")` 直接抛错：「未采集」不得留空（硬约束 ②）。
- `collectionSummary()` 输出 `collected[] / not_collected[]`，是「哪些没采到」的读取方可视面。

### 2.3 未采集为什么**不进** Facts 条目（判据 5 的结构性落点）

测试类条目（`host.test_*`）**只在真采到结构化观测时**才生成 Facts 条目。于是：

- 正文声称「测试已通过」时，Facts 里**根本没有**测试条目的槽位可以冒充 —— 这是**结构**保证，
  不是运行期检查（`collectAttemptEvidence` 的签名里压根没有正文参数）；
- 「未采集」不因此隐身：它由 `collection.items[*]` 的 `NOT_COLLECTED: <原因>` 与
  `collectionSummary()` 承载，读取方（GUI/审计）照常可见（判据 4）。

> 权衡说明：g-690 的负向对照用例断言「Facts 里任何测试相关条目为空」。若把
> `host.test_command = NOT_COLLECTED: …` 也写进 Facts，该断言会因**字面匹配**变红，
> 而那恰好说明「一个带 test 字样的条目进了 Facts」。故选择「未采集的测试项不进条目、
> 走 collection 投影」，两套判据因此同时成立且互不削弱。

### 2.4 与 g-690 证据模型的对接（判据 6）

- Facts 条目仍由 `evidenceItem("facts", prov, {key, value})` 生成，四要素（`source_key` / `attempt` /
  `candidate` / `collected_at`）**逐字段沿用 g-690**，`source_key = machine:git`；
- `attemptFactsToEvidence()` 把采集结果逐项映射成 `EvidenceItem[]`，未采集项也生成条目
  （值是可判定标记），保证「不留空」；
- 候选四要素统一写成 `<baseline>..<candidate>`，两端都是机器值。

---

## 3. 不改变的东西

- 不改判据完整性、交付证据要求、人工裁决边界（roadmap 原则 4）；
- 采集**不是门禁**：`graph_validate` 不新增必填校验，采集失败不阻断落盘/accept；
- 不抢占宿主内建 `bash`，不改宿主工具语义；不改 `main`、不打 tag、不发布。
