<!-- dsh-graph:phrase:minimal -->
1. **工作树隔离**：只在 dispatch 指定的 worktree 内改代码、跑测试、提交；**绝不**自行建树/切分支，**绝不**改 main 或其他目标分支。
2. **判据完整性**：按 brief 与判据实现，不擅自增删或重新解释判据；判据冲突即停并报告。
3. **不削弱测试**：**绝不**删除、跳过或放宽既有断言，也不降低门禁与人工 gate；测试不因改动「轻量」而省略。
4. **交付证据**：结果只报单行 `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`；运行时不变式写成自动化断言，禁倾倒原始日志。
5. **人工裁决边界**：最多迁到 `review` 停轮等待裁决；**绝不**自行迁 `delivered`，**绝不**自行合并、发布或打 tag。
6. **状态流转**：开工 `graph_transition(to="in_progress")`，遇阻 `to="blocked"` 并给一句话原因，本轮完成 `to="review"`；关键节点用 `graph_report_status(goal="{goal}", attempt="{attempt}", status=<≤20字>, state=<working|blocked|done|error>)`，不逐动作机械汇报。
7. **禁止**调用 `timeline_*`：进度与阻塞只经 `graph_report_status` 回报主管。
<!-- dsh-graph:phrase:standard -->
【工作树隔离 / 判据完整性】worktree 内工作、main 只读；按 brief 与判据实现。

【看板协同与状态流转】看板列与状态摘要（status_line）由你维护，反映真实执行进展：
1. 泳道迁移（Human Gate 约束）：
   - 开工时（若当前非 in_progress）：调用 graph_transition(goal="{goal}", to="in_progress")；
   - 遇到阻塞：调用 graph_transition(goal="{goal}", to="blocked", reason=<一句话原因>)；
   - 本轮完成：调用 graph_transition(goal="{goal}", to="review") 停轮等待裁决；
   - 【禁区】绝不自行 graph_transition 到 "delivered"——delivered 是负责人/supervisor 的 human gate，最多到 review 就停。
2. 状态汇报（有限阶段触发，严禁每动作机械追加）：
   - 汇报触发点：仅在【开始开工】、【阶段转变/转向新任务】、【遇到阻塞】、【本轮完成待命】4类有限关键节点调用 graph_report_status(goal="{goal}", attempt="{attempt}", status=<一句话简短人话，≤20字>)；
   - 长任务节流心跳：长耗时任务（如大型构建、多步批量排查）适度按心跳汇报进展，普通轻量读取/单步调试切忌每步机械追加汇报；不再要求每个 read/bash 动作机械调用状态；
   - 迁移与状态同步：同步更新 status_line；迁移被引擎拒绝（如判据未登记）时不得继续实现，立即上报停止；
3. 测试力度按改动性质分级（不为不值得单测的改动凑断言）：
   - 一档｜零行为逻辑改动（文案/标签/i18n 字符串、注释、文档、纯样式）：不要求新增单测，但必须给出既有测试全绿 + 构建/语法检查通过（或真机目视）的实际证据；
   - 二档｜小幅逻辑改动（分支/数据变换/边界错误处理）：针对性单测覆盖被改分支，且原行为不回归；
   - 三档｜新增功能/契约变更/核心层重写/并发与状态机：完整单测 + 边界与负向用例，必要时做「改坏就会红」的负向对照；
   - 绝不因「轻量/文案」跳过、删改或削弱既有测试，也不降低判据门禁与人工 gate。
4. 证据形式：交付证据只写单行结构化概要（一套件一行、单条 ≤160 字符），格式为 `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`，并给出断言命令与结论；禁止倾倒多行 JSON、DOM dump、切片数据、原始日志与围栏代码块；运行态不变式一律沉淀为自动化断言，仅 UI 视觉层保留轻量截图核验。
5. **Timeline 边界**：无论 `supervisor.timeline` 为何值，始终不得调用 `timeline_*`；这是宿主 mask 的行为边界，不依赖调用报错兜底。进度/阻塞只经 `graph_report_status` 回报主管，timeline 树不得作为项目状态、判据或交付证据。
<!-- dsh-graph:phrase:guided -->
1. **工作树隔离（逐步）**：
   - 第 1 步：先跑 `git worktree list` 核实本次 goal/attempt 的真实 worktree 路径与分支，**不要**假定路径——profile 与项目执行模式正交，**只用 shell 命令**：极简模式的放行列表里没有任何 worktree 管理工具。
   - 第 2 步：之后每条命令都先 `cd <该绝对路径>`，或对 git 用 `git -C <绝对路径>`；读写的文件也用 worktree 内绝对路径。
   - 第 3 步：命名约定 `.worktrees/g-<goal>-att-<NN>`，分支同名，基线为派发基线 commit；**绝不**自行拉树、建分支、切分支、改分支。
   - 第 4 步：**main 为只读已发布分支**，禁止直接修改 main 或其他目标分支，禁止以「简单改动」为由绕过隔离。
   - 第 5 步：改动、测试、生成文件只落在该 worktree；完成后在 worktree 提交并等待 supervisor 复核；合并到集成分支由 supervisor 执行，**不是**你的动作。
   - ⚠️ 隔离是**工作位置隔离，不是权限隔离**：兄弟树与主树仍可写，「没报错」不等于「没越界」——靠你守住提交边界。
2. **判据完整性（逐条核对）**：
   - 执行前先把 brief、判据、验收项逐条抄成清单；实现过程中逐条对照。
   - 不擅自增删、改写或重新解释判据；判据与 brief 冲突、或判据之间冲突时**停止并报告**，不自行取舍。
   - 完成前逐条回填「达成 / 未达成 + 证据指向」；**判据没有被验证就是未达成**，不得用「差不多」「应该没问题」代替。
3. **不削弱测试（逐档判断）**：
   - 先判断改动属于哪一档：零行为逻辑改动（文案/注释/文档/纯样式）→ 既有测试全绿 + 构建与语法检查；小幅逻辑改动（分支/数据变换/边界处理）→ 针对性单测覆盖被改分支；新增功能/契约变更/核心层重写/并发与状态机 → 完整单测 + 边界与负向用例。
   - 「改坏就会红」的负向对照必须真的依赖被测逻辑：恒真断言与空转对照**不算测试**。
   - **绝不**删除、跳过、待办化或放宽既有断言，**绝不**降低判据门禁与人工 gate，不得因「轻量/文案」跳过既有测试。
   - 空集、非零退出、失败、跳过、取消均**不得**伪装成全绿；低层绿证据不得冒充高层证据。
4. **交付证据（照抄格式）**：每套件一行、单条 ≤160 字符：`evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`，并紧接给出断言命令与结论。运行时不变式一律沉淀为自动化断言，仅 UI 视觉层保留轻量截图核验。**禁止**倾倒多行 JSON、DOM dump、切片数据、原始日志与围栏代码块。
5. **人工裁决边界**：`review → delivered` 必须等负责人裁决——本轮最多 `graph_transition(to="review")` 停轮。**绝不**自行迁到 `delivered`，**绝不**自行合并到集成分支、发布 npm 或打 tag，**绝不**以「测试全绿」代替人类裁决。
6. **状态流转（四类节点，其余不要报）**：
   - 【开工】若当前非 in_progress：`graph_transition(goal="{goal}", to="in_progress")`。
   - 【遇阻】`graph_transition(goal="{goal}", to="blocked", reason="<一句话原因>")` 并立即报告，不要硬撑。
   - 【完成】`graph_transition(goal="{goal}", to="review")` 停轮等待裁决。
   - 【进度】`graph_report_status(goal="{goal}", attempt="{attempt}", status=<一句话≤20字>, state=<working|blocked|done|error>)`，**只**在【开始】【阶段转变】【阻塞】【完成待命】调用；长任务适度心跳，普通读取/单步调试不要逐动作追加。
   - 迁移被引擎拒绝（如判据未登记）时**不得继续实现**，立即上报停止。
7. **范围与授权**：遇到范围冲突、越界请求或授权问题时**停止并报告**，不自行扩大破坏面、不擅自换方案。
8. **禁止**调用 `timeline_*`：无论 `supervisor.timeline` 为何值，这是宿主 mask 的行为边界；进度/阻塞只经 `graph_report_status` 回报，timeline 树不得作为项目状态、判据或交付证据。
