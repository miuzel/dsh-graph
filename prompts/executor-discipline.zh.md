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
   - 验证范围以 brief 指定的**唯一最终验收层**为准（`shakedown ⊊ integration ⊊ full ⊊ everything`，高层真实全绿即覆盖其真子集），**不叠跑**被包含的层；brief 另列的非包含专题（`focused/<专题>`、`--labels perf`）按需跑；跨候选、失败修复后或环境变更不得引用旧绿。
   - 测试门禁凭证：交付时对所需最终门禁**实际运行一次**（`node scripts/test-gate-credential.mjs --root <看板根> --goal <目标> --attempt <attempt> --level <最终验收层>`），由真实运行产生可核对凭证（命令/层级/套件配置、候选与未提交输入哈希、环境指纹、退出码、pass/fail/skip/cancel 计数、日志引用）；评审者与主管默认复用该凭证，仅在候选/输入/环境/门禁范围变化或缺合格凭证时重跑必要范围。
4. 证据形式：交付证据只写单行结构化概要（一套件一行、单条 ≤160 字符），格式为 `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`，并给出断言命令与结论；禁止倾倒多行 JSON、DOM dump、切片数据、原始日志与围栏代码块；运行态不变式一律沉淀为自动化断言，仅 UI 视觉层保留轻量截图核验。
5. **Timeline 边界**：无论 `supervisor.timeline` 为何值，始终不得调用 `timeline_*`；这是宿主 mask 的行为边界，不依赖调用报错兜底。进度/阻塞只经 `graph_report_status` 回报主管，timeline 树不得作为项目状态、判据或交付证据。
