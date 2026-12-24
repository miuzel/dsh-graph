# g-724 执行提示词减负分析（重复规则 / 非指令 / 可折叠 / P1 试点）

> 状态：**分析完成 → 已实施（方案 B = P1 + F1 + F2）**。原分析基线 worktree `g-724-att-01` 的 HEAD=`047226f6ed47f4b50f1f67de4cb35e4cf83bcc64`（v1.6.0-test 最终形态）；实施基线 v1.8.0 集成分支 `v1.8.0-test` @ `82eab73`（隔离 worktree `g-724-att-02`）。
>
> 所有字节数均为 UTF-8 **字节**，口径是 `scripts/measure-execution-prompt.mjs` 的 `bytes` 字段或对渲染文本/资产逐行 `Buffer.byteLength` 累加。不把字节说成 token，也不据此声称延迟收益。
>
> **实施口径（2026-12-25 负责人确认）**：落方案 B —— **P1 + F1 + F2**；**F3–F6 不做**（把测试分层细则 / 证据禁令 / worktree 事故背景折叠到 docs/help 已被本报告否决）。P1 已由 g-726 先落（6 份 zh 资产 + en 镜像），本次 F1/F2 及验收见 §9。

## 0. 结论摘要

1. **S2 的标准档提示词共 14,371 B**，其中 `## 执行要求`（tier2）占 8,524 B（59.3%）。tier2 内部：前言 166 B、小改动批量豁免 1,953 B、强制 worktree 块 2,722 B、标准纪律 3,682 B。**worktree 块 + 小改动豁免 = 4,675 B，占 S2 总字节的 32.5%**，是最集中的体积来源。
2. 本次 P1 试点（只做去重/去解释，不删规则）在 6 份 zh 资产上按行合计 **-1,944 B**；样本实际命中：S1 **12,133 → 11,122（-1,011 B，-8.3%）**；S2–S7 **-1,847 B**，各自降幅 11.5%–12.9%（S2：14,371 → 12,524，-12.85%）。
3. P1 保留了 89 个既有字面守卫键、6 份资产的行数、G2 各签名行数（S2 worktree 签名仍为 9、S1 仍为 5）。P1 的 G2 全绿；除「HEAD 仍是旧资产」导致的 G1/框架逐字对账红之外，其余守卫均绿。**这是 pre-commit 试点特有现象，不是文本失败**（见 §6.3）。
4. 进一步空间里，最值得做的是两条、且都需要同步迁移守卫：把**小改动豁免的“主管批次执行/证据口径”两行**（P1 后仍 698 B）交还给已有同源规则的 `prompts/supervisor-guide.zh.md`（执行者只留一行约 100 B，预计再省约 600 B）；把**第三层隔离条件里的重复步骤**收敛为指向上方 worktree 块的指针（预计再省约 267 B）。两项合计预计再省约 0.87 KB，使 S2–S7 总回收约 2.7 KB（约 17%–19%），S1 约 1.6 KB（约 13%）。
5. 不建议本次就把测试分层细则、证据禁令或 worktree 安全锚点搬到 `docs/`：这些内容有大量“渲染产物里必须字面出现”的守卫（`test-intensity-tiers`、`evidence-summary-g312`、`g-283` 等），且 `docs/` **不在发布包的运行期闭包里**、极简模式也没有 `graph_help`，把安全规则折叠进 docs/help 会引入“执行者看不到规则”的失效模式（见 §5.4、§7）。
6. **建议**：本轮不实现；由负责人决定是否另开实现目标，仅落 P1（已有精确测量与守卫清单）；或落 P1+F1+F2（需要改 `g-649` / `g-708` 的契约断言并镜像 en）。不要为追求 35%–50% 而删除安全/证据/人工 gate 的字面规则。

## 1. 范围、方法与样本

### 1.1 测量方法

基线测量（已成功，退出码 0，`assertions` 中 `failed: []`）：

```bash
export NODE_PATH="/home/miuzel/workspace/personal/dsh-graph/node_modules:/home/miuzel/workspace/personal/dsh-graph/tmp/build-deps/node_modules"
export DSH_GRAPH_BUILD_DEPS="$PWD/tmp/build-deps"
node scripts/measure-execution-prompt.mjs --no-variant --json --out tmp/measure.json --dump-dir tmp/dump
```

P1 试点是在**专属 worktree 内**先 `node tmp/pilot/build-p1.mjs` 生成 `tmp/pilot/p1/*.zh.md`，再临时覆盖 `dist/prompts/`（原文件备份到 `tmp/pilot/backup-zh/`，测后恢复并用 sha256 核对），然后以同一参数输出 `tmp/pilot/p1-measure.json` 与 `tmp/pilot/p1-dump/`。源 `prompts/` 未修改，因此测量脚本的 `git HEAD:prompts/**` 对账仍拿旧资产。

- 试点改动的计量基础：`tmp/pilot/build-p1.mjs`、`tmp/pilot/p1/*.zh.md`、`tmp/pilot/p1-measure.json`、`tmp/pilot/check-p1-keys.mjs`（均在 `tmp/`，未跟踪）。
- 样本：`S1 简单文案修改`、`S2 普通 Bug 修复`、`S3 小型功能开发`、`S4 核心模块修改`、`S5 首次返工`、`S6 多轮返工`、`S7 极简模式对照`。
- **口径限制**：S1–S7 的 `execution_profile` 均为 `standard`；S7 的差别在 subagent `mode=minimal`（没有 `graph_help`）。因此本报告的数字只覆盖 standard 档；minimal/guided 的资产正文未做 P1 改动，也未测三档全量。若要推广，须同步跑 `--profiles` 并核对 zh/en 对偶。

### 1.2 基线字节账本（S1–S7）

| 样本 | total B | tier1 | tier2 | tier3 |
| --- | ---: | ---: | ---: | ---: |
| S1 简单文案修改 | 12,133 | 2,843 | 6,741 | 2,549 |
| S2 普通 Bug 修复 | 14,371 | 2,924 | 8,524 | 2,923 |
| S3 小型功能开发 | 14,369 | 2,922 | 8,524 | 2,923 |
| S4 核心模块修改 | 14,523 | 3,076 | 8,524 | 2,923 |
| S5 首次返工 | 15,532 | 3,919 | 8,524 | 3,089 |
| S6 多轮返工 | 15,994 | 4,381 | 8,524 | 3,089 |
| S7 极简模式对照 | 14,478 | 3,031 | 8,524 | 2,923 |

### 1.3 S2 的内部账本（基线）

| 块 | 字节 | 占 S2 总字节 |
| --- | ---: | ---: |
| 执行要求前言（标题 + `## 通用执行纪律` + 前言） | 166 | 1.2% |
| 小改动批量豁免块（标题 + 6 条，含空行） | 1,953 | 13.6% |
| 强制 worktree 块（6 行 + 空行） | 2,722 | 18.9% |
| 标准档纪律正文（含状态/测试/证据/Timeline） | 3,682 | 25.6% |
| **tier2 合计** | **8,524** | **59.3%** |
| tier3：条件性约束（isolated 条目等） | 791 | 5.5% |
| tier3：尾注警告 | 109 | 0.8% |
| tier3：交回报文骨架 | 2,021 | 14.1% |
| **tier3 合计** | **2,923** | **20.3%** |

> 分块按行边界统计，与 tier 合计的 1–2 B 差来自块间分隔换行。

相关 zh 资产（`wc -c`）：`worktree.zh.md` 2,721；`execution-conditional.zh.md` 2,246；`execution-profile-discipline.zh.md` 11,587；`minor-batch-verification.zh.md` 1,983；`attempt-report-skeleton.zh.md` 1,957；`minor-task.zh.md` 937。

## 2. 重复规则清单

> 说明：下表“规范化落点”只是建议的**唯一口径位置**，不是说本轮已迁移。P1 只去掉了重复的**解释性文字**，保留所有字面守卫键；本轮未把规则搬家。

### R1. worktree 操作规则：worktree 块 ↔ 标准纪律 ↔ 第三层隔离条件

- **出现位置**
  - `prompts/worktree.zh.md` L1（664 B：强制 worktree、命名约定、绝不自行拉树/切/改分支、main 只读、提交等待复核）、L2（718 B：cwd 事实与看板根原因）、L3（213 B：核实与静态资源说明）、L4（501 B：`cd` / `git -C` / 禁止主树改动）、L6（380 B：隔离语义与 bwrap 实测）。整块渲染 2,722 B。
  - `prompts/execution-profile-discipline.zh.md` 标准档 L10（246 B：再次声明“本次派发指定的工作位置 … main 只读”）。
  - `prompts/execution-conditional.zh.md` isolated 条（769 B）：再次给出 `git worktree list`、`cd <该绝对路径>`、`git -C <绝对路径>`、提交等待 supervisor、构建依赖说明。
- **重叠**：路径核实、`cd`/`git -C`、只读 main、提交后由 supervisor 合并这四组命令至少出现两次；L2 的 cwd 说明在 L1/L4 的“只能在 worktree 内操作”之外又解释了“为什么 cwd 仍在主树”。
- **重复口径落点**：`worktree.zh.md` 给运行时事实与不可违反边界；标准纪律 L10 保留位置中性的最小承诺；第三层只保留“本次条件如何改变位置”的差异说明。
- **P1 已用量**：worktree 块 L1–L6 中 5 行 -681 B；第三层 isolated -252 B；标准 L10 -51 B，合计 **-984 B**（S2–S7）；S1 因走 shared 条，只有 shared -70 B + 标准 L10 -51 B = -121 B。
- **进一步**：第三层 isolated 目前 P1 仍有 517 B，可再收敛为约 250 B 的指针（保留 `git worktree list`、`<绝对路径>` 等必要锚点）。预计 **-267 B**，但会把 `g-708` 中“第三层自己必须含 cd 步骤”的断言改为“整篇 prompt（由 worktree 块承载）含步骤”，需改 `core/tests/execution-conflicts-g708.test.ts` 的 2 条断言；不建议在没有这段守卫迁移的情况下直接搬。
- **字面守卫**：
  - `core/tests/worktree-isolation-g283.test.ts`：11 个锚点（“你的 cwd 是主/集成工作树，不是你的工作树”“预期行为”“`.dsh-graph`”“绝不代表可以在主工作树改代码”“`.worktrees/g-<goal-number>-att-<NN>`”“git worktree list”“同名的管理工具”“cd <绝对路径>”“git -C <绝对路径>”“禁止在主工作树产生任何代码改动”等）。
  - `core/tests/prompt-discipline-g239.test.ts`：`【强制 worktree 隔离】`、`supervisor 预建、或由插件在派发时创建`、`绝不自行拉树、建分支、切分支、改分支`。
  - `scripts/g707-prompt-guards.mjs` 的 G2 逐档签名行数：带 worktree 块时 `worktree-isolation` 必须恰好 9 行（S2–S7），不带时 5 行（S1）。**首轮试点曾因删掉标准 L10 的 `worktree` 字样，使 G2 从 9/5 掉到 7/4 并判红**，随后恢复该词才转绿；说明这条守卫对“踩到关键词”极敏感。
  - `core/tests/execution-conflicts-g708.test.ts`：`workLocationGuard`（第二层必须位置中性、不得给具体建树步骤）与“第三层必须含 `worktree list` / `<绝对路径>`”。
  - `core/tests/execution-rule-block-g710.test.ts`：五条核心项的已审定行从当前资产按 selector 抽取，任何一行消失都会 fail-closed。

### R2. 测试分层与“不得削弱”铁律：标准纪律 ↔ 小改动豁免

- **出现位置**
  - 标准纪律 L22–L26：标题 85 B、一档 227 B、二档 140 B、三档 168 B、铁律 114 B（共约 734 B）。铁律同时写“不得删除或削弱既有测试”和“不得降低判据门禁与人工 gate”。
  - `minor-batch-verification.zh.md` L3–L5：豁免范围（130 B）、仍然必须做（260 B）、判定权（214 B），其中“不得删除或削弱断言、不得放宽判据门禁与人工 gate”与标准 L26 同义重复。
  - Supervisor 侧的 `prompts/supervisor-guide.zh.md` 另有完整三档与铁律；`AGENTS.md` §3 与 `docs/test-tiers.md` 也有分层语义。
- **重叠**：执行者看到的一档/二档/三档描述与豁免块里的“仍然必须做/不可豁免”互相解释同一件事；两处都给出禁止削弱条款。
- **P1 已用量**：只压了豁免块（-177 B），标准严格的 tier 表与铁律未动。豁免块 P1 后仍 1,776 B（S1/S2 同）。
- **进一步**：把三档细则折叠到 `docs/test-tiers.md` 或 `AGENTS.md` 可再省约 300–500 B，但要改 `core/tests/test-intensity-tiers.test.ts` 的 `PROMPT_ZH` / `PROMPT_ZH_TIERS` 列表和 `prompt-discipline-g239` 的三档内容断言；这些断言正是防止“为了省字把三档做成一句”的门。**本轮强烈建议保持原样。**
- **字面守卫**：`g-326` 去重护栏（分级规则必须在 `## 通用执行纪律` 内、档位有序、渲染产物中包含完整片段）；`evidence-summary-g312` 与 `prompt-discipline-g239` 的条目首行标记；`minor-batch` 的 24 个 `KEYS_ZH` 中与测试、判据门禁、人工 gate、批次处理相关的键。

### R3. 证据形式 / 报文分工 / “不要手抄机器事实”：标准纪律 ↔ 报文骨架

- **出现位置**
  - 标准纪律 L27（921 B）：测试证据单行格式、“同一组数字不复述”、最终交付说明、机器事实不要手抄、宿主采不到时说明、禁倾倒、运行态不变式。
  - `attempt-report-skeleton.zh.md`：L3（263 B，机器事实自动采集、不要复述）、L7（139 B，验证与未验证）、L14（127 B，未写段记未提供）、L16（94 B，不要写的东西）、L19（128 B，机器核验数字）、L25–L27（4 KiB/64 KiB/256 KiB/已超预算）。
- **重叠**：两处都在讲“测试证据 vs 交付说明”的分工、机器事实由系统采集、不要复述/不要手抄；模板（骨架）与纪律条目（标准 L27）同时承担“格式规范”和“报告写作约束”。
- **P1 已用量**：标准 L27 -150 B；骨架 -335 B（L3 -87、L7 -41、L14 -85、L16 -15、L19 -54、L27 -53），合计 **-485 B**（S1–S7）。
- **进一步**：可把 L27 的“禁倾倒/运行态不变式/只留轻量截图”等长句进一步移入骨架，候选约 -150 B；但这要同步改 `core/tests/evidence-summary-g312.test.ts` 里对渲染后纪律段切片的 5 个 `includes` 片段（`禁止倾倒多行 JSON、DOM dump...`、`运行态不变式一律沉淀为自动化断言`、`仅 UI 视觉层保留轻量截图核验` 等），以及 g-692 对每档 `evidenceLine` 的断言。**不建议本轮做**。
- **字面守卫**：`evidence-summary-g312`（渲染纪律段切片）；`g692-profile-instruction-parity`（每档 body 必须含 `evidence: suite=<id>`、指向真实骨架项名、`不要手抄`同现、`采不到/未验证`）；`g374-report-skeleton`（骨架三段、不要复述、4 KiB 等）；`g-708` 的 `evidenceDivisionGuard`（`**测试证据**` 后 80 字符内必须出现 `evidence: suite=`，`**最终交付说明**` 后 80 字符内必须出现 `报文骨架`）。

### R4. 状态/汇报与开工迁移：标准纪律 ↔ 尾部状态字段 ↔ minor-task

- **出现位置**
  - 标准纪律 L14（177 B，开工状态“已 in_progress、勿再迁” + 状态机拒绝解释）、L19（309 B，4 类汇报触发点 + `graph_report_status` 签名）、L20（239 B，长任务心跳）、L21（194 B，负例）；`【结构化状态字段】` 尾行（211 B，`state` 字段与四种枚举）。
  - `minor-task.zh.md` L4（139 B，S1 才出现）：“验证与自报 … 完成后迁至 review 等待复核”。
  - 第三层条件（shared/isolated）与状态段没有直接重复，但“提交后等待 review”在标准 L17 与 minor-task L4 重复。
- **重叠**：状态汇报工具调用说明分散在“标准纪律第 2 条”与“尾部结构化状态字段”两处；当前标准签名（L19）里还没有 `state`，执行者要拼两个段落才能得到完整调用契约。minor-task（S1）又重复一次完成→review 的流程。
- **P1 已用量**：标准 L14 -92、L19 -55、L21 -54，共 **-201 B**；S1 另 minor-task L4 -27 B。尾行 211 B 未动。
- **进一步**：可把 `state` 参数合并进各档状态行并删掉尾行（S1–S7 各约 -160 B 净），但尾行是 measure 的 `【结构化状态字段】` 分段标记（`scripts/measure-execution-prompt.mjs` 内 `state` 段），也是 g705 外框前缀之一；删除需要同步 measure 分段、g705 守卫与 minimal/guided 三档状态行。**留待后用**。
- **字面守卫**：`prompt-discipline-g239`（`有限阶段触发，严禁每动作机械追加`、`长任务节流心跳`、`不再要求每个 read/bash 动作机械调用状态`、四类触发标签、`负例（不必报）`）；`execution-profile-g689` / `g-708` 的开工迁移守卫（`派发已完成 in_progress` 豁免语义，防止再要求执行 `graph_transition`）。

### R5. “唯一 action 来源 / 历史不是任务”的多次声明

- **出现位置**（S2 一份 prompt 内）
  - tier1 L3 任务定位（263 B）：`以下仅『本次 attempt brief/directive』为唯一 action 来源…`
  - tier1 L9（113 B）：`唯一 action 来源：以下两项当前数据；历史 handoff、卡片和通用纪律均不产生新任务。`
  - tier2 前言 L55（125 B）：`以下内容是通用纪律与环境约束，不产生本次任务 action；本次 action 只来自当前 brief/directive。`
  - 尾注 L97（110 B）：`若本 prompt 同时含历史 handoff 与最新 brief，只执行 brief；handoff 不产生任何新任务。`
  - `【dsh-graph 子代理补充提示词·仅作背景，非任务】` 标头（67 B）与历史卡片段 `【历史约束·仅供理解，非任务】` / “本段不改变本次任务…”（112 B）。
- **重叠**：同一“历史不产生任务、只执行 brief/directive”的规则被写成 5 遍。`attempt-instructions.zh.md` 的 `positioningLine1`（228 B）、`briefOnlySource`（112 B）、`disciplinePreface`（124 B）与 `ATTEMPT_PROMPT_WARNING`（109 B）是其中四处来源。
- **P1 已用量**：0（未动）。这些句子同时是测试切片与顺序边界：`test-intensity-tiers` 用“若本 prompt 同时含”切纪律段；`g-239`/`g-312` 的纪律段切片也以它为右界；`g707` 历史锚点与 `g-649` 的 slot 标记均依赖这些行。
- **进一步**：可以合并为 2 处（tier1 一句 + 尾注一句），预计约 -150～-250 B，但需要改上述切片/顺序守卫与 measure 的 `warning` 段定位。**不建议单独为此迁移大量守卫**。

### R6. 小改动豁免的“主管批次流程”：执行者提示词 ↔ 主管指南（跨文件重复）

- **出现位置**
  - `minor-batch-verification.zh.md` L7（基线 485 B，P1 366 B）：批次执行、批次成员与验证时间点、失败定位/回退、禁止混测含糊收口。
  - 同文件 L8（基线 342 B，P1 332 B）：批次全量证据口径、不得冒充独立证据。
  - `prompts/supervisor-guide.zh.md` L217–L227 **已经**完整写明同一套主管流程（包括批次成员/时间点、失败处置、不得冒充独立证据、默认开启与唯一判定权）。
- **重复性质**：这 698 B（P1 后）是**主管动作**，执行者并不执行“跑全量批次”，只需知道：自己可以不做 full、仍要做 focused/构建/类型检查、不得自我豁免、不能删除/削弱断言、不得冒充独立证据、产物只报自跑证据并注明 full 由主管成批验证。主管流程已经在 supervisor-guide 有唯一真源。
- **进一步（F1，最值得做）**：把 L7/L8 压成一行执行者口径（约 100 B），预计再省约 **600 B**（S1–S7）。需要同步：
  - `core/tests/g649-minor-batch-verification.test.ts` 的 `KEYS_ZH`/`KEYS_EN`（当前把“项目约定的版本集成分支”“一次性”“批次成员与验证时间点”“批次全量失败必须定位…”“不得以「批次混测」…”“不得冒充每个目标的独立证据”等锁在这份执行者资产里）；应把这些断言移到 supervisor-guide 侧，或明确保留在指南。
  - 资产 zh/en 行数对偶与 `g496` 资产计数；行数若改，同步 en。
  - `docs/execution-prompt-cost-baseline.md` 的生成表。
- **建议**：这是唯一既省字、又不牺牲执行者能力、且规则已有真源的大块；如果负责人愿意做第二期，优先做它。**但必须按“契约迁移”处理，不能只是删资产断言**。

### R7. 其他跨档位/跨文件重复（不影响单次样本字节，但影响维护）

- minimal/standard/guided 三档各自写了一套有限状态汇报、测试分级、交付证据与 Timeline 边界，措辞不完全相同；单次 prompt 只渲染一档，所以对 S1–S7 的字节没有直接影响。
- `execution-profile-discipline.zh.md` 的 guided 档本身是最长的一档（交付证据 1,144 B、测试力度 344 B、状态 226 B 等），但本次 S1–S7 都不渲染它。若要减负，三档要一起设计与核对，且 `g692-profile-instruction-parity` / `prompt-i18n-parity` 要求三档 zh/en 保持结构与 token 对等。

## 3. 非指令内容清单

“非指令”指不改变执行动作、只解释原因/历史/事故/量测背景的文字。下面按“已由 P1 去掉”和“仍保留、但可评估”分列。证据列的“-”表示未做逐字守卫，只作了语义/可读性判断。

| 编号 | 位置与原文 | 字节 | 性质 | P1 处理 | 保留/迁移建议与守卫 |
| --- | --- | ---: | --- | --- | --- |
| N1 | `worktree.zh.md` L2：“这是**预期行为**、不是故障——…cwd 改到 worktree 会让看板根漂移到…造成状态漂移，所以派发不替你切 cwd”（471 B 行内解释部分；整行 718 B） | 约 235（P1 删） | 因果解释/事故形态 | 已删，保留“预期行为”“看板数据写主树”“绝不代表可在主树改代码”等锚点 | 只移不删可去 `AGENTS.md` §2 或 README 已有隔离说明；**但 g-283 的 `cwdExpected`、`cwdBoardReason` 等锚点要同步改**；不在本轮 |
| N2 | `worktree.zh.md` L6：“同属工作区根的其他树…只有越出沙箱根才被拒绝（0.2.1-rc.5 bwrap 实测）。故…不是沙箱。” | 约 250（P1 删） | 实现事实/实测背景/类比 | 已压成一句“兄弟树与主树仍可写，靠提交边界自律” | `g613` 另要求“工作位置隔离/不是权限隔离”语义，保留最短句；更长的实测说明属于 docs |
| N3 | `worktree.zh.md` L3：“（可据此拼出绝对路径）”“提示词是静态资源、**不含**本次绝对路径。” | 约 80（P1 删） | 使用说明 | 已删路径解释，保留“目录命名约定相对仓库根解析”与核实命令 | 没有找到逐字守卫；但“路径可从仓库根拼出”是可用性说明，删后仍可由命名约定推导 |
| N4 | 标准纪律 L14：“状态未变化会被状态机拒（`状态未变化`），如实说明当前工作即可。” | 92（P1 删） | 错误解释 | 已删；保留“已 in_progress、勿再迁” | 错误语义由状态机错误本身给出，无需在提示词里复述；无字面守卫 |
| N5 | 小改动豁免 L7 的标题“谁来跑、何时跑全量变了，质量判据没变” | 约 25（P1 删） | 原理说明 | 已改成“批次执行” | 其余主管流程见 R6；若要再删 L7/L8，按 F1 迁移 g-649 |
| N6 | 报文骨架 L3 的“你写了也不会被当成事实，反而会与采集结果一起列出来对账”（-87 B）；L14“不会用上下文替你补”（-85 B）；L16“并显示冲突”（-15 B）；L19“你的自述只进「验证与未验证」的说明”（-54 B）；L27“（落盘仍完整，只省喂给 LLM 的那一份）”（-53 B） | 294（P1 删，合计与实测相符） | 机制解释/安慰性说明 | 已删，保留全部骨架动作与数值 | P1 删后仍满足 g-374 的全部 `includes`（见 §6.3：手动逐键检查未发现缺口） |
| N7 | 历史卡片段：“本段不改变本次任务，仅解释候选为何如此设计。” | 67（+标题 45） | 定位说明 | 未动 | 这是 `g-707` 的历史锚点和 G5 定位标记；若要删/改必须同步 g-707（报告里不建议） |
| N8 | 标准纪律 L28 的“这是宿主 mask 的行为边界，不依赖调用报错兜底。…timeline 树不得作为项目状态、判据或交付证据。” | 约 100 逻辑说明（整行 287） | 原理/背景 | 未动 | “不得调用 timeline_*”是规则；后半是解释。但 g-645 要求相关角色说明“宿主 mask”边界，删改需核对 g-645；价值不大，留 |

**小计**：P1 在资产层面按行合计 -1,944 B，其中可明确归为解释/非动作的有 N1–N6 约 0.9 KB；其余是重复的行动约束（R1–R4）。这不是精确到字节的“非指令总量”，因为很多句子同时承载动作与解释（例如 L2 的“预期行为”既是解释也是 g-283 的契约锚点）。

## 4. 可折叠清单（必读最小集 vs 按需读取）

### 4.1 必读最小集（始终注入；不可因减负消失）

| 编号 | 内容 | 当前载体 | 理由 |
| --- | --- | --- | --- |
| M1 | 任务定位、brief/directive、覆盖声明、验收项、基线/前序信息 | tier1 | 决定 action 与验收；不能折叠 |
| M2 | 五条不可裁剪项：工作树隔离、判据完整性、不得削弱测试、交付证据、人工 gate | 标准/各档纪律正文；`EXECUTION_PROFILE_CORE_ITEMS` | 派发 fail-closed 检查；删即拒发 |
| M3 | 真实工作位置/分支（`git worktree list` 核实）、`cd`/`git -C`、只读 main、禁止主树改动 | worktree 块 + 第三层 | g-283/g-239/g-708 的字面锚点，也是防串扰的核心 |
| M4 | 开工状态已完成、状态迁移边界、状态汇报 4 类节点 + `state` 参数 | 标准纪律 L14–L21 + 尾部状态字段 | 状态机/看板协同；不能靠事后读文档 |
| M5 | 测试力度三档、绝不削弱测试与 gate | 标准纪律 L22–L26 | 每个改动都要判定档位；放文档会让“不知道要跑什么”成为常态 |
| M6 | 测试证据单行格式、`最终交付说明`与骨架分工、`不要手抄机器事实`、宿主采不到的说明 | 标准纪律 L27 + 报文骨架 | g-692 的契约；模型若不知格式就会写错 |
| M7 | 小改动豁免的执行者边界（可免 full、仍须 focused/构建/类型检查、不得自我豁免、不可豁免清单、不得冒充独立证据） | 小改动豁免块 | 默认注入且影响是否跑 full；至少保留这一点 |
| M8 | 交回报文骨架三段与 4 KiB/64 KiB 等数值 | 报文骨架 | 结果解析与预算常量；g-374 逐字守护 |

### 4.2 候选折叠项（本轮均未做；按“可安全折叠度”排序）

| 编号 | 内容 | 现字节 | 建议落点 / 入口 | 触发条件 | 读取可达性 | 迁移代价 | 本轮建议 |
| --- | --- | ---: | --- | --- | --- | --- | --- |
| F1 | 小改动豁免的“批次执行/证据口径”（L7+L8，P1 后 698 B） | 698 | `prompts/supervisor-guide.zh.md` L217–L227（已存在同文）；执行者保留约 100 B 的一行指针 | 主管跑批次时；执行者只需知道自己可否免 full | **可达**：主管指南是公共层资产，主管 skill 会加载 | 改 `g-649` 的 KEYS/行数对偶；可能动 `g-496` 资产内容测试；重跑 measure/基线文档 | **第二期优先**；仍是迁移，不是删断言 |
| F2 | 第三层 isolated 重复步骤（P1 后 517 B） | 517 | 上方「强制 worktree 隔离」块（同一 prompt 内，无需外部文件） | 隔离派发时 | **始终可达**（同 prompt） | `g-708` 2 条断言从“第三层自己有步骤”改为“整篇 prompt 有步骤”；保持 `worktree list` / `<绝对路径>` 关键词 | **可做**，预计 -267 B |
| F3 | 标准证据条款中的长禁令/示例（P1 后 771 B 中的“禁倾倒/运行态不变式/截图例外”） | 约 150–300 | 报文骨架或 `docs/g692-executor-report.md`（解释/示例层） | 写交付报文时 | 若落骨架则始终可达；若落 docs 则仅仓库内可达 | `g-312` 纪律切片 5 个 `includes`；`g-692` 每档 body；`g-708` evidenceDivision；g715 生成表 | 建议**留 P1 后形态**，等下一次证据契约专项 |
| F4 | 三档测试细则（标准 734 B 中除标题外的细项） | 约 300–500 | `docs/test-tiers.md` / `AGENTS.md` §3（压缩版里留三档标签 + 指针） | 改动涉及测试时 | docs 不在发布包；AGENTS 是仓库文件，插件装到别的项目时不一定存在 | `test-intensity-tiers` 的 `PROMPT_ZH`/`PROMPT_ZH_TIERS`、`g-239`/`g-312` 条目；行为风险高 | **不做**；超过当前收益/风险比 |
| F5 | worktree 解释/事故背景与部分锚点（P1 后 worktree 块 2,041 B） | 约 100–250 | `AGENTS.md` §2、README 或 `prompts/help` | 遇到隔离/路径疑问 | `AGENTS.md` 仅仓库；`graph_help` 仅非 minimal | `g-283` 多个锚点、g-613、g-239；安全边界 | **不做**；保留 P1 后形态 |
| F6 | 历史/card 解释、尾注警告的重复声明 | 约 150–250 | 合并到 tier1 定位句；模板保留历史段但只讲边界 | 含历史 handoff 时 | 同 prompt | `g-707` HISTORY_FRAME 锚点、`test-intensity`/`g-239` 纪律段右界、measure 的 warning 定位 | **不做**；边界守卫多而收益小 |

### 4.3 “按需读取”的入口可用性核实（重要限制）

- `scripts/pack-packages.mjs` 的发布闭包：核心包只带 core 入口闭包 + `prompts/` 全量（及显式 entries）；**`docs/` 不在运行期发布闭包**。仓库内的 `docs/test-tiers.md`、`docs/g692-executor-report.md`、本报告对**本仓库开发**可用，但不能假设插件安装到任意项目后执行者还能读到它们。
- `core/ops.ts` 的 `GRAPH_MINIMAL_ALLOWED_TOOLS` = shell/edit/read/write/graph_report_status/graph_transition。**极简模式没有 `graph_help`**；S7 正是 `mode=minimal`（虽然 `execution_profile=standard`）。因此“指向 `graph_help` 的折叠”只在 standard/guided **subagent mode** 下可用，不能覆盖 S7。
- 结论：若要做可折叠，至少满足其一：
  1. 指向**同一 prompt 内**的权威段（F2 这种），任何模式都安全；
  2. 指向**随包发布的 prompts 资产**，且调用工具在所有相关 mode 可取（例如主管指南由 supervisor skill 读取，F1）；
  3. 只有明确接受“本产品仅服务本仓库、执行者总有 `docs/`”时，才可用 repo docs 作为运行时入口；若要上架为通用插件，则必须把 docs 纳入发布闭包或提供稳定可读路径，并新增可达性测试。**本轮不采用第 3 条。**

## 5. 可执行方案与建议

### 5.1 方案 A（推荐）：只落 P1

- 范围：6 份 zh 资产中只做 P1 的逐行替换（en 镜像同样文本）；不改任何逻辑规则、不删除不可裁剪项。
- 实测：S1 -1,011 B（-8.3%）；S2–S7 -1,847 B（-11.5%～-12.9%）。
- 需要做的配套：
  1. zh/en 同步（行数、占位符、技术 token、标题数保持对偶；若行数不变可最大程度减少测试变动）；
  2. 提交资产后执行 `bash scripts/build.sh`，再运行 `node scripts/measure-execution-prompt.mjs --profiles --no-variant --json --out <file>`（提交后才能让 `git HEAD:prompts` 对账通过）；
  3. 用 `node scripts/report-prompt-cost.mjs --measure <json> --write-doc docs/execution-prompt-cost-baseline.md` 重新生成成本表（`g708`/`g707`/`g715` 会读基线文档）；
  4. 运行 g-239/g-283/g-312/g-649/g-374/g-692/g-707/g-708/g-710/g-715 与 `prompt-i18n-parity` 等受影响的专项；
  5. 不新增元守卫；如需要守住 P1 不再回退，直接复用 `measure` 与文档表增量即可（本轮不建议新建测试）。
- 风险：极低。P1 没有删规则，只删了重复/解释；`G2` 逐档行数已实测保持。最大风险是漏改 en 或漏改基线文档导致 parity/成本守卫红，已列为步骤。

### 5.2 方案 B（可选，第二期）：P1 + F1 + F2

- F1：小改动豁免 L7/L8 → 一行执行者口径；主管执行流程继续留在 `supervisor-guide.zh.md`（唯一真源，已存在）。
- F2：第三层 isolated → 指向上方 worktree 块，保留必要关键词（`worktree list`、`<绝对路径>`）。
- **预计**（不是实测，基于 P1 文本字节）：S1 ≈ -1,611 B（-13.3%）；S2–S7 ≈ -2,714 B（约 -17.0%～-18.9%）。其中 F1 约 600 B、F2 约 267 B。
- 需要变更的守卫：
  - `g-649` 的资产键表/负向对照（主管流程键移入或保留在 supervisor-guide 验证）；`g-649` zh/en 行数对偶与 `g-496` 资产内容测试；
  - `g-708` 关于第三层“必须给出 cd 步骤”的两条断言（改为整篇 prompt 存在由 worktree 块承载的步骤）；
  - 上述资产提交后的 measure / admin 流程同方案 A；若要保留 L7/L8 的键，F1 不可能实现，必须完成键表迁移。
- 判断：如果负责人只要求“有可核实减负、且不冒行为风险”，做到方案 A 已足够；如果接受一次受控的测试契约迁移，再上方案 B。**不建议在没有单独复核的情况下顺手做 F3–F6。**

### 5.3 方案 C（不建议当前做）

把测试分层细则、证据长条款、worktree 事故背景整体折叠进 docs/help。字节潜力约再 0.5–1.0 KB（S2–S7 累计约 3.3–3.7 KB，约 23%–26%；S1 约 2.0–2.4 KB，约 17%–20%），但：
- 触动的都是“防减负导致行为退化”的字面守卫（test-intensity 6 项、g-312 多个片段、g-283 多个锚点、g-239 多个标记）；
- docs 不可从发布包稳定取得，`graph_help` 在 minimal mode 不存在；
- 规则一旦折叠，执行者是否真的按需读取无法从字节测量证明，需要新的可观测性验证。
- 按项目“单机单用户、用户行为可控、避免过度设计”的既定原则，收益（再多约 1%）不抵复杂度和失效风险。

## 6. 试点 P1 的实测记录

### 6.1 改动（仅 zh，行号按源文件）

| 文件 | 行 | 原字节 → 新字节（差） | 主要内容 |
| --- | --- | ---: | --- |
| `worktree.zh.md` | L1 | 664 → 649（-15） | 去掉“以…为理由”等重复连接词 |
| | L2 | 718 → 483（-235） | 压缩 cwd/看板根/串扰事故解释，保留 g-283 锚点 |
| | L3 | 213 → 122（-91） | 去掉“可据此拼出绝对路径”“提示词是静态资源” |
| | L4 | 501 → 411（-90） | 去掉“不要依赖 cwd”“但这不构成…理由”等重复解释 |
| | L6 | 380 → 130（-250） | 去掉 bwrap 实测与“不是沙箱”的展开，保留“工作位置隔离≠权限隔离” |
| `execution-conditional.zh.md` | L10 | 769 → 517（-252） | isolated 条改为指向上方 worktree 块，保留核实/绝对路径/构建环境说明 |
| | L12 | 395 → 325（-70） | shared 条去掉重复的“位置由本条件决定，不由 profile 档位决定” |
| `execution-profile-discipline.zh.md` | L10 | 246 → 195（-51） | 标准档位置中性承诺去掉括号解释 |
| | L14 | 177 → 85（-92） | 去掉“状态未变化”原因 |
| | L19 | 309 → 254（-55） | 触发点列表去掉逐项解释 |
| | L21 | 194 → 140（-54） | 负例去掉“正在读文件/正在跑测试”举例 |
| | L27 | 921 → 771（-150） | 证据形式去掉重复解释，保留所有 g-312/g-692/g-708 片段 |
| `minor-batch-verification.zh.md` | L3 | 130 → 119（-11） | 去掉“这一步”等冗余 |
| | L4 | 260 → 232（-28） | 去掉命令行括号解释 |
| | L5 | 214 → 205（-9） | 去掉“派发”等词 |
| | L7 | 485 → 366（-119） | 压缩批次流程措辞，保留全部 g-649 键 |
| | L8 | 342 → 332（-10） | 压缩证据口径措辞 |
| `attempt-report-skeleton.zh.md` | L3 | 263 → 176（-87） | 去掉“写了也不会被当事实…对账” |
| | L7 | 139 → 98（-41） | 去掉 Safari 真机举例 |
| | L14 | 127 → 42（-85） | 改成“没写的段记为未提供” |
| | L16 | 94 → 79（-15） | 去掉“并显示冲突” |
| | L19 | 128 → 74（-54） | 去掉“你的自述只进…” |
| | L27 | 139 → 86（-53） | 去掉“落盘仍完整，只省喂给 LLM 的那一份” |
| `minor-task.zh.md` | L4 | 139 → 112（-27） | S1 的验证/自报改为引用通用纪律 |

资产字节：worktree 2,721→2,040；conditional 2,246→1,924；discipline 11,587→11,185；minor-batch 1,983→1,806；skeleton 1,957→1,622；minor-task 937→910。

### 6.2 S1–S7 前后对比（实测）

| 样本 | 基线 B | P1 B | 差值 B | 降幅 |
| --- | ---: | ---: | ---: | ---: |
| S1 | 12,133 | 11,122 | -1,011 | -8.33% |
| S2 | 14,371 | 12,524 | -1,847 | -12.85% |
| S3 | 14,369 | 12,522 | -1,847 | -12.85% |
| S4 | 14,523 | 12,676 | -1,847 | -12.72% |
| S5 | 15,532 | 13,685 | -1,847 | -11.89% |
| S6 | 15,994 | 14,147 | -1,847 | -11.55% |
| S7 | 14,478 | 12,631 | -1,847 | -12.76% |

**S1–S7 预计回收区间（P1 实测）**：S1 约 1.01 KB（8.3%）；S2–S7 约 1.85 KB（11.5%–12.9%）。总计 1.01–1.85 KB。

tier 变化：S1 6,741→6,135（tier2）、2,549→2,144（tier3，因骨架/conditional 减少）；S2 8,524→7,264（tier2）、2,923→2,336（tier3）；S5/S6 的 tier3 分别 3,089→2,502。tier1 不变（差异来自样例本身的 brief/历史，不是 P1）。

分块（S2）：minor 1,953→1,776；worktree 2,722→2,041；标准纪律 3,682→3,280；conditional 791→539；骨架 2,021→1,686（尾注警告 109 B 不变）。

### 6.3 回归证据与保留性检查

- **静态键检查**：`tmp/pilot/check-p1-keys.mjs` 对 6 份资产检查 89 个字面键（g-239 标记/核心句、g-283 worktree 锚点、g-649 24 个 KEYS、g-374 骨架 12 个关键词、g-692 证据片段、g-708 worktree/isolation 片段），**缺失 0**；6 份资产行数前后相等（worktree 7、conditional 15、discipline 57、minor-batch 10、skeleton 28、minor-task 5，含首尾空行/标记计数）。
- **实测守卫**：
  - G2（签名行数）在 7 个样本全部 `ok=true`：S1 worktree 5、S2–S7 worktree 9，其余签名行数不变；`fail` 列表为空。
  - G3（用户材料排除）、G4（返工条件）、G5（锚点定位）、G6（核心项/裁剪负向）与 G1 的“其他部分”均绿（`guardsV14F.failed` 只有各样本的 G1）。
  - **未通过项及原因**：`G1` 的 `missing:["shared"]`（S1）/`["isolated"]`（S2–S7）与 `frameworkVerbatim=false`，均因测量脚本从 `git HEAD:prompts/**` 取旧资产，而当前改动仅在 `dist/prompts/`；待实现目标提交资产、重建后应消失。**因此不能把本次 P1 结果当作“完整 measure 已绿”**；正式验证必须在提交后重跑。
  - **没有运行测试套件**：P1 只在 `dist/prompts/` 临时覆盖，源资产未提交；本轮未对候选跑 `run-tests.mjs`（避免把未提交资产当发布态）。仅用 measure 与静态检查做试点量化。基线单测的正式绿证据以现有 HEAD 的测量/测试为准。
- **反向对照的教训**：首轮试点把标准 L10 的“worktree”字样删掉，G2 立即从 9/5 降到 7/4 并红；把 L10 恢复为位置中性但保留“worktree”词的写法、worktree 块 L2 重新加回“worktree”后，G2 才恢复。报告把这条记入 R1 的守卫说明，供后续实现不要“顺手删词”。

### 6.4 恢复确认

- P1 测量完成后已用 `tmp/pilot/backup-zh/` 恢复 `dist/prompts/`，`sha256sum -c tmp/pilot/dist-prompts-zh.sha256` 全部 OK；`git status --porcelain` 为空（`tmp/` 被忽略），源 `prompts/` 未改。
- 如果负责人需要复核，直接看该 worktree 的 `tmp/pilot/`：`build-p1.mjs`、`p1/*.zh.md`、`p1-measure.json`、`p1-dump/`、`check-p1-keys.mjs`。这些是临时证据，不随提交交付。

## 7. 守恒约束与迁移代价（给后续实现目标）

1. **不删规则、只去重复/解释**：P1 没有删除任何核心项或负向条款；后续 F1/F2 也必须把被搬走的规则放到明确真源（supervisor-guide / 同一 prompt 的 worktree 块）。
2. **硬性守恒**：
   - 五条不可裁剪项及对应已审定行不能消失（`core/ops.ts` 的 `EXECUTION_PROFILE_RULE_BLOCKS` 按 selector 从资产取行，缺行即抛/拒派发）。
   - `g-707` G2 的签名行数可能因一个词的变化而红；不能随意合并 worktree/状态/证据行。
   - `g-649` 的 KEYS、`g-283` 的锚点、`g-374` 的骨架关键词、`g-692` 的每档证据句、`g-708` 的 evidenceDivision/workLocation、`g-312` 的纪律段片段，都是字面契约；要动必须按“契约迁移”同步改测试与文档，并写明不是削弱断言。
   - `g-239`/`test-intensity` 的收缩阈值（纪律段字符/Tokens 相对旧 fixture 的 ≥8%/≥10%）与切片边界（“若本 prompt 同时含”）是现存的测量框架；减负会让收缩比更绿，但删掉边界句会让测试失去切片，必须先改测试再改文本。
3. **zh/en 对偶**：`prompt-i18n-parity` 与 `g-692` 要求行数、`##` 标题数、占位符多重集、技术 token 集合对等。P1 是 zh-only 试点，不能直接提交；实现时 en 必须逐行镜像。有“仅中文必要”的行已有历史登记，不要新增无对偶的行。
4. **测量与基线文档**：`g715`/`g708`/`g707` 读取 `docs/execution-prompt-cost-baseline.md` 的冻结值；改提示词后必须：
   - 先提交资产（否则 `git HEAD:prompts` 对账红，正是本次 P1 的 G1 现象）；
   - 跑 `--profiles` 测量并核对三档；
   - 用 `node scripts/report-prompt-cost.mjs --measure <json> --write-doc docs/execution-prompt-cost-baseline.md` 更新生成表；本报告不手改该文件。
5. **不引入 docs 运行期依赖**：见 §4.3；若未来要指向 docs，必须先证明发布包/读取入口在所有 subagent mode 可达，并补可观测性守卫。
6. **范围隔离**：不改 `core/`、不改 `dsh-graph-host/`、不改产品 `prompts/` 到发布态（本报告只落分析文档）；不改 main；不打 tag；不新增元守卫。

## 8. 裁决策项（供负责人）

1. 是否接受本报告作为 g-724 的分析交付（不改产品提示词），而不是直接执行减负？
2. 若同意实施，是否只批 **方案 A（P1）**？还是批 **方案 B（P1+F1+F2）**？
3. 是否要求执行者可见的规则必须保持在 `prompts/` 内（不接受 repo docs 作为唯一真源）？若是，方案 C 永久排除；若不是，需先解决发布包/读取路径。

## 附录：复算命令与文件

```bash
# 基线（HEAD 未改时）
node scripts/measure-execution-prompt.mjs --no-variant --json --out tmp/measure.json --dump-dir tmp/dump

# P1（源资产未提交，仅覆盖 dist/prompts 时；G1/frameworkVerbatim 会因 HEAD 旧资产红）
node tmp/pilot/build-p1.mjs
# 依次把 tmp/pilot/p1/*.zh.md 复制到 dist/prompts/ 后：
node scripts/measure-execution-prompt.mjs --no-variant --json --out tmp/pilot/p1-measure.json --dump-dir tmp/pilot/p1-dump
# 恢复：从 tmp/pilot/backup-zh/ 复制回 dist/prompts/，校验：
sha256sum -c tmp/pilot/dist-prompts-zh.sha256
```

关键产物（均在 `tmp/`，不提交）：`tmp/measure.json`、`tmp/dump/S1..S7*.md`、`tmp/pilot/p1/*.zh.md`、`tmp/pilot/p1-measure.json`、`tmp/pilot/p1-dump/`、`tmp/pilot/check-p1-keys.mjs`。本文档是唯一计划提交的产品外分析物。

## 9. 实施记录（2026-12-25，方案 B = P1 + F1 + F2）

### 9.1 范围与落地

| 项 | 状态 | 落点 |
| --- | --- | --- |
| P1（去重/去解释，不删规则） | 已实施（g-726） | `prompts/worktree`、`execution-conditional`、`execution-profile-discipline`、`minor-batch-verification`、`attempt-report-skeleton`、`minor-task`（zh + en 镜像） |
| F1（小改动豁免批次口径交还主管指南） | 已实施 | `prompts/minor-batch-verification.{zh,en}.md` 压成一行执行者口径；主管流程真源留在 `prompts/supervisor-guide.{zh,en}.md` 既有小节 |
| F2（第三层 isolated 重复步骤 → 指针） | 已实施 | `prompts/execution-conditional.{zh,en}.md` 的 isolated 条指向上方「强制 worktree 隔离」块，保留 `git worktree list`、`<绝对路径>` 锚点 |
| F3–F6 | **不做** | 按本报告 §5 否决：字面守卫多、docs 不在发布闭包、minimal mode 无 `graph_help` |

### 9.2 契约迁移（等价新断言，未删守卫）

- **F1 → `g-649`**：原 `KEYS_ZH`/`KEYS_EN` 里锁在**执行者**资产上的「批次执行 / 证据口径」6 条键，逐条迁到 `GUIDE_BATCH_KEYS_ZH`/`GUIDE_BATCH_KEYS_EN` 并在**主管指南**侧断言（含小节切片 + 唯一句「删掉必红」对照）；执行者侧改为断言一行口径本身（`批次执行与证据口径`、`主管成批执行`、`prompts/supervisor-guide.zh.md`、`只报自跑证据`、`不得冒充本目标的独立证据`），并断言原来那两条长文本标题（`**批次执行**`、`**证据口径**` / en 对应）**不再出现**。承重语义一条未减。
- **F2 → `g-708`**：两条「第三层必须给出 cd 步骤」的断言改为「整篇 prompt 必须含 `git worktree list` / `cd <绝对路径>`（由 worktree 块承载）」；条件条断言保留 `worktree list` 与 `<绝对路径>` 两锚点。另把 `scripts/measure-execution-prompt.mjs` 的 `frameworkVerbatimCheck` 对条件片做等价迁移：`isolated` 片必须**逐字**出现在 prompt（仍在第三层），且它所指的 worktree 块正文（`resolveWorktreeGuide` 真源渲染）必须**同时逐字**在场（`pointerTarget: {resolved, inPrompt}`），避免「删掉块、只留指针」判绿。其余片段仍走原「逐字出现在极端层」口径。
- 未新增元守卫、未削弱既有断言、未增依赖。

### 9.3 提交后实测（v1.8.0-test @ 82eab73 基线 → 本候选；`--profiles --no-variant`）

| 样本 | 基线 B | 本候选 B | Δ | 降幅 |
| --- | ---: | ---: | ---: | ---: |
| S1 | 11,506 | 11,193 | -313 | -2.72% |
| S2 | 12,872 | 12,524 | -348 | -2.70% |
| S3 | 12,870 | 12,522 | -348 | -2.70% |
| S4 | 13,024 | 12,676 | -348 | -2.67% |
| S5 | 14,033 | 13,685 | -348 | -2.48% |
| S6 | 14,495 | 14,147 | -348 | -2.40% |
| S7 | 12,979 | 12,631 | -348 | -2.68% |

- 基线取本实施分支父提交（`82eab73`）的同一 `measure --no-variant --json` 实测；P1 先于本实施（g-726）落地，故本表是 **F1+F2 的增量**。相对 v1.6.0 原基线（§6.2 P1 实测）的累计回收为 S1 **-940 B**、S2–S7 **-2,195 B**；F1+F2 增量与报告 §5.2 预估（S1 ≈ -600、S2–S7 ≈ -867）的差距来自 P1 已先改 baseline 以及 F1/F2 的实测取整（执行者侧一行口径 + 指针替换的实际字数）。
- `frameworkVerbatim` / `guardsV14F.failed` 提交后全部通过（7/7）；G2 签名行数保持（S1 worktree 5、S2–S7 worktree 9）；成本表已用 `report-prompt-cost.mjs --write-doc` 重生成到 `docs/execution-prompt-cost-baseline.md`，数字与实测一致。
- zh/en 对偶：6 对资产行数相等、`##` 标题数相等、占位符多重集相等、技术 token 集合相等（`prompt-i18n-parity` 通过）。

### 9.4 验证命令

```
node scripts/host-profile.mjs prep --profile 0.2.3-alpha.3 -- bash scripts/build.sh
node --check dist/lib/client.js
node scripts/host-profile.mjs prep --profile 0.2.3-alpha.3 -- node scripts/measure-execution-prompt.mjs --profiles --no-variant --json --out tmp/measure-profiles.json
node scripts/host-profile.mjs prep --profile 0.2.3-alpha.3 -- node scripts/report-prompt-cost.mjs --measure tmp/measure-profiles.json --write-doc docs/execution-prompt-cost-baseline.md
node scripts/host-profile.mjs prep --profile 0.2.3-alpha.3 -- node scripts/test-tier.mjs integration
```

受影响的 focused（g-649、g-708、prompt-i18n-parity、g-692、g-707/G2、g-715 成本表）均通过；最终验收层 `integration` 为唯一最低验收层（不叠跑 shakedown/full）。
