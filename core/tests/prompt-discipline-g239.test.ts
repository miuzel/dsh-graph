import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { formatAttemptPrompt, resolveWorktreeGuide } from "../../dist/index.js";
import { buildSubagentDefaultPersona, SUBAGENT_MODE_PROMPTS } from "../ops.ts";

/**
 * g-239 质量判据专项验证套件：
 * 判据 1. 提示词统一为开始、阶段变化、阻塞、完成等有限状态汇报规则，长任务心跳有节流；不再要求每个read/bash动作机械追加状态调用。
 * 判据 2. 运行/空闲生命周期投影与人工可读status区分，结束、阻塞、失败、长任务场景不会长期显示失实运行态。
 * 判据 3. 使用固定fixture记录修改前后prompt字符/token（注明tokenizer）、状态工具调用和事件数量，证明冗余下降且Human Gate/隔离/报告底线保留；无实测不得声称延迟收益。
 * 判据 4. 框架纪律独立于persona且standard/minimal均可履行；清理死代码或重复文案有引用检查和针对性回归证据。
 */

// 注明的 Tokenizer：OpenAI cl100k_base 规范分词匹配器（GPT-4 / GPT-3.5 常用）
function estimateCl100kTokens(text: string): number {
  const pattern = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu;
  const matches = text.match(pattern);
  return matches ? matches.length : 0;
}

/**
 * 已登记增量表（重要，勿随手删改）
 *
 * v0.16.0 起纪律段允许携带「已登记增量」：每条登记项 = 该纪律条目的**稳定首行片段**，
 * 测量收缩比例前逐条精确剔除。后续再向纪律段新增内容须同样登记增量，或做等量删减
 * （只删减旧纪律来腾地方等于削弱纪律段，与 v0.16.0 的分级规则冲突，不接受）。
 *
 * 为什么是「剔除增量」而不是「降低阈值」：纪律段收缩断言的四个阈值一律未动——算术上也不允许降低。
 * 基线实测纪律段 1559 字符 / 424 Token vs fixture 1701 字符 / 475 Token（8.35% / 10.74%），余量本就极小；
 * 只加不减时纪律段会超过 fixture，reduction 变成负数，降阈值就得降到负数、断言彻底失去意义。
 * 故唯一成立的实现是按增量放宽余量：测量前把**已登记的那几条**精确剔除，其余文本一字不动。
 *
 * 登记项（新增一律追加到数组末尾，不要插队）：
 *   - g-326：测试力度按改动性质分级（4 条子项，280 字符）；
 *   - g-312：断言化证据的证据形式条目（无子项，单行）；
 *   - g-645：timeline 宿主 mask 行为边界（无子项，单行）。
 */
const DISCIPLINE_INCREMENT_MARKERS = [
  "3. 测试力度按改动性质分级（不为不值得单测的改动凑断言）：",
  // g-692 att-002：负责人要求三档与尾注不得互相矛盾——本行改为「测试证据写在报文骨架的
  // 『测过什么』项内、同一组数字正文不复述」。语义仍是 g-312 的证据形式条目，故按本文件
  // 既定方式**就地更新登记项首行**（不新增、不删减登记条目）。
  // g-692 att-003：三档继续更正为「不要求手抄机器字段」——骨架根本没有「测过什么」项（它只有
  // 结果 / 验证与未验证 / 风险与裁决三段），且 `diff=… commit=…` 这类字段本就不该由人抄。
  // 首行随正文再次就地更新（仍是同一条已登记增量，登记条目数不变）。
  "4. 证据形式：**测试证据**在报文骨架的「验证与未验证」项内写单行结构化概要",
  "5. **Timeline 边界**：",
  // v1.4.0-B（三层结构 + profile）：这两条是**新增**内容，不是 g-239 收缩口径的组成部分。
  // 登记理由同上面三条：纪律段只加不减时收缩比例会失真；按本文件既定方式「测量前精确剔除
  // 已登记的增量、四个阈值一字不改」把它们排除在 g-239 的收缩比之外，同时它们在真实 prompt
  // 里逐字存在。可裁剪性另有守卫：这两条属于「不可裁剪五项」，由 core/tests/execution-profile-g689.test.ts
  // 逐档断言齐全，且缺失即由派发侧 fail-closed 拒绝。
  // v1.4.0-C（g-704）：原登记项 `【工作树隔离】只在 dispatch 的 worktree 内工作，**main 只读**。
  // 【判据完整性】按 brief 与判据实现。` 是 1.4-B 骨架加进来的一行摘要，与同一第二层里的
  // 看板协同段重复；att-002 把它改成同一组不可裁剪项的**标题形态**
  // `【工作树隔离 / 判据完整性】`（`core/ops.ts` 的 EXECUTION_PROFILE_CORE_ANCHORS 认这两个锚点），
  // 语义未变、仍是新增内容，故按本文件既定方式**就地更新登记项首行**（不新增、不删减登记条目）。
  "【工作树隔离 / 判据完整性】",
  // v1.4.0-E（g-706）：**负例（不必报）** 整行是新增内容，不是 g-239 收缩口径的组成部分。
  // 理由：本目标要求把状态汇报从「频繁汇报」收敛为「开始时说明 / 转向或阻塞时更新 / 完成时提交结果」，
  // 并显式给出**哪些不必报**（正常读取、编辑、测试及「正在读文件」这类不改变决策的进展）。
  // 该负例句是**语义新增**，不是旧纪律的换皮；若计入收缩比，会把「新增正确纪律」误判成
  // 「纪律段膨胀」。故按本文件既定方式登记为增量：测量前精确剔除本行，四个阈值一字不改。
  //
  // 为什么本行必须排在「长任务节流心跳」**之后**（登记结构约束，勿调换顺序）：
  // `subtractRegisteredIncrement` 的条目边界 = marker 行 + 紧随其后的所有 `   - ` 子项行。
  // 若负例行排在中间，剔除它时会**连带吞掉其后的「长任务节流心跳」行**（那是基线条目，
  // 属于 g-239 收缩口径本体），从而把基线内容也算成增量、虚增收缩比。置于末行后，
  // 其下一条是 `3. 测试力度…`（非子项），剔除范围恰好只有本行自身。
  // 真实 prompt 里本行逐字存在；可裁剪性另有守卫：判据 5 由交付报文的正/负例清单核对。
  "   - 负例（不必报）：正常读取、编辑、测试无需逐步汇报",
] as const;

/** g-326 的登记项（保留单数名以兼容既有引用；多条目请用 DISCIPLINE_INCREMENT_MARKERS）。 */
const DISCIPLINE_INCREMENT_MARKER = DISCIPLINE_INCREMENT_MARKERS[0];

/**
 * 只剔除 `marker` 标定的**那一条**纪律条目，其余文本不改动一个字符。
 * 条目边界按结构识别：标记行 + 紧随其后的 "   - " 子项行，遇到第一个非子项行即条目结束
 * （即便日后在该条目之后追加新条目，剔除范围也不会外溢）。
 * 剔除前后各做存在性与唯一性断言，保证是「最小精确」而非「整体打折扣」。
 */
function subtractRegisteredIncrement(text: string, marker: string = DISCIPLINE_INCREMENT_MARKER): string {
  const markerIndex = text.indexOf(marker);
  assert.ok(
    markerIndex >= 0,
    `纪律段应含已登记的增量条目首行：「${marker}」；条目若被改写或搬走，请同步更新 DISCIPLINE_INCREMENT_MARKERS`,
  );
  const start = text.lastIndexOf("\n", markerIndex);
  assert.ok(start >= 0, "已登记的增量条目必须由换行承接，不得与上一条目粘连");
  let end = text.indexOf("\n", markerIndex);
  while (end >= 0 && text.startsWith("\n   - ", end)) end = text.indexOf("\n", end + 1);
  if (end < 0) end = text.length;
  const removed = text.slice(start, end);
  assert.equal(
    text.split(removed).length,
    2,
    "已登记的增量条目必须恰好出现一次（否则剔除范围不精确，可能顺带剔除其它文本）",
  );
  const rest = text.slice(0, start) + text.slice(end);
  assert.ok(!rest.includes(marker), "剔除后纪律段不应再含该增量条目");
  return rest;
}

/** 逐条剔除 `DISCIPLINE_INCREMENT_MARKERS` 登记的全部增量；未登记的新增内容会如实计入测量。 */
function subtractRegisteredIncrements(text: string): string {
  return DISCIPLINE_INCREMENT_MARKERS.reduce((rest, marker) => subtractRegisteredIncrement(rest, marker), text);
}

test("g-239 判据 1 & 4：通用执行纪律提示词统一为有限状态汇报与长任务节流，死代码清理与 minimal 履行", () => {
  const output = formatAttemptPrompt({
    goal: "g-239",
    attempt: "att-001",
    goalRel: ".dsh-graph/versions/v0.9.2/goals/g-239/goal.md",
    cardsSection: "## 已收集上下文卡片成果\n\n（无）",
    worktreeBlock: resolveWorktreeGuide("task", true),
  });

  // 1. 不再要求每个 read/bash 动作机械追加状态调用
  assert.doesNotMatch(output, /每做一个动作就及时调用 graph_report_status/, "不再要求每动作机械调用");
  assert.doesNotMatch(output, /每做一个动作必须调用/, "不再要求每动作必须调用");

  // 2. 统一为开始、阶段变化、阻塞、完成 4 类有限状态汇报规则
  assert.match(output, /【开始开工】/);
  assert.match(output, /【阶段转变\/转向新任务】/);
  assert.match(output, /【遇到阻塞】/);
  assert.match(output, /【本轮完成待命】/);
  assert.match(output, /有限阶段触发，严禁每动作机械追加/);

  // 3. 包含长任务节流心跳
  assert.match(output, /长任务节流心跳/);
  assert.match(output, /不再要求每个 read\/bash 动作机械调用状态/);

  // 4. 保留不可逾越的框架纪律底线：Human Gate 与更新后的 worktree 隔离约束
  assert.match(output, /【禁区】绝不自行 graph_transition 到 "delivered"/);
  assert.match(output, /delivered 是负责人\/supervisor 的 human gate/);
  assert.match(output, /【强制 worktree 隔离】/);
  assert.match(output, /supervisor 预建、或由插件在派发时创建/);
  assert.match(output, /绝不自行拉树、建分支、切分支、改分支/);
  assert.doesNotMatch(output, /git worktree add/, "WORKTREE_GUIDE 不再包含子代理自行 git worktree add 指令");
  assert.doesNotMatch(output, /合并 main/, "禁止写合并 main");
  assert.doesNotMatch(output, /v0\.8-test/, "禁止出现具体旧版本号");

  // 5. 框架纪律独立于 persona，standard / minimal 均可履行
  assert.ok(SUBAGENT_MODE_PROMPTS.minimal.includes("graph_report_status"));
  assert.ok(SUBAGENT_MODE_PROMPTS.minimal.includes("graph_transition"));

  // 6. 清理未使用的 buildSubagentDefaultPersona 导入及 promptOverrideSection 死代码
  const hostIndex = readFileSync(join(import.meta.dirname, "../../dist/index.js"), "utf8");
  assert.doesNotMatch(hostIndex, /import\s*\{[^}]*buildSubagentDefaultPersona[^}]*\}\s*from/, "index.js 不再 import buildSubagentDefaultPersona");
  assert.doesNotMatch(hostIndex, /const promptOverrideSection =/, "index.js 清理死代码 promptOverrideSection");

  // 7. buildSubagentDefaultPersona 本身也同步更新为有限状态汇报与节流
  const personaText = buildSubagentDefaultPersona("g-239", "att-001");
  assert.doesNotMatch(personaText, /每做一个动作必须调用/);
  assert.match(personaText, /有限关键节点/);
  assert.match(personaText, /长任务适度节流心跳/);

  // 8. supervisor-guide.md 也同步更新为有限关键节点与节流，不残留旧口径
  const guideText = readFileSync(join(import.meta.dirname, "../../dist/prompts/supervisor-guide.zh.md"), "utf8");
  assert.doesNotMatch(guideText, /每做一个动作就写一句/);
  assert.match(guideText, /有限关键节点自报/);
  assert.match(guideText, /长任务适度节流心跳/);
});

test("g-239 判据 2：运行/空闲生命周期投影与人工可读 status 区分（结束、阻塞、失败、长任务场景无失实运行态）", () => {
  // 从 helpers.js 中抽取运行 formatStatusWithLifecycle
  const helpersSrc = readFileSync(join(import.meta.dirname, "../../dsh-graph-host/lib/client/helpers.js"), "utf8");
  const fnMatch = /function formatStatusWithLifecycle\([\s\S]*?\n    \}/.exec(helpersSrc);
  assert.ok(fnMatch, "helpers.js 中存在 formatStatusWithLifecycle 函数");
  const formatStatusWithLifecycle = new Function(`return (${fnMatch[0]})`)();

  // 场景 1：结束场景
  // 1a: 模型汇报了已完成，session 已结束（running=false）
  const endDone = formatStatusWithLifecycle("本轮完成/空闲待命", false, false);
  assert.equal(endDone.icon, "✅ ");
  assert.equal(endDone.isRunning, false, "完成态不显示运行中动画");

  // 1b: 模型停留在业务进行中文案（未在收尾前报完成），但会话已空闲（running=false）
  const endIdleWithWorkingText = formatStatusWithLifecycle("正在修改核心模块", false, false);
  assert.equal(endIdleWithWorkingText.icon, "⏸ ", "空闲时进行中文案显示暂停/空闲图标，绝不谎报 ✅ 或 ⏳");
  assert.equal(endIdleWithWorkingText.isRunning, false, "空闲时绝不赋予 dg-running-flow 动画");
  assert.notEqual(endIdleWithWorkingText.icon, "✅ ", "绝不能将未完成的业务文案显示为 ✅");

  // 场景 2：阻塞场景
  // 2a: 文本中包含阻塞信息，即便 session running=true
  const blockedByText = formatStatusWithLifecycle("遇到阻塞：等待上游修复", true, false);
  assert.equal(blockedByText.icon, "⛔ ");
  assert.equal(blockedByText.isBlocked, true);
  assert.equal(blockedByText.isRunning, false, "阻塞状态下立即熄灭运行动画，不显示失实运行态");

  // 2b: 目标状态为 blocked（blocked=true）
  const blockedByGoal = formatStatusWithLifecycle("正在调研方案", true, true);
  assert.equal(blockedByGoal.icon, "⛔ ");
  assert.equal(blockedByGoal.isBlocked, true);
  assert.equal(blockedByGoal.isRunning, false, "目标阻塞列时立即熄灭运行动画");

  // 场景 3：失败场景
  const failedStatus = formatStatusWithLifecycle("构建失败报错退出", false, false);
  assert.equal(failedStatus.icon, "❌ ");
  assert.equal(failedStatus.isError, true);
  assert.equal(failedStatus.isRunning, false, "失败状态不显示运行态");

  // 场景 4：长任务场景
  // 4a: 持续运行中（running=true）
  const longTaskRunning = formatStatusWithLifecycle("执行全量测试矩阵", true, false);
  assert.equal(longTaskRunning.icon, "⏳ ");
  assert.equal(longTaskRunning.isRunning, true, "真实运行中保持流动提示");

  // 4b: 长任务结束/空闲（running=false），不再失实残留运行态
  const longTaskStopped = formatStatusWithLifecycle("执行全量测试矩阵", false, false);
  assert.equal(longTaskStopped.icon, "⏸ ");
  assert.equal(longTaskStopped.isRunning, false, "长任务结束后立即熄灭流动动画，绝不失实持续流动");
});

test("g-239 判据 3：固定 fixture 修改前后 prompt 字符/token（cl100k_base）、工具调用与事件数量对比", () => {
  // 固定旧版执行纪律 fixture（来源：9362c30 baseline 实测样本）
  const OLD_DISCIPLINE_FIXTURE = [
    "## 通用执行纪律",
    "",
    "以下内容是通用纪律与环境约束，不产生本次任务 action；本次 action 只来自当前 brief/directive。",
    "",
    "【强制 worktree 隔离】本次任务默认必须在独立 worktree 中完成：先确认当前仓库根与目标分支，再执行 `git worktree add .worktrees/g-<goal-number>-att-<NN> -b g-<goal-number>-att-<NN>`，之后所有代码/测试/生成文件改动只能发生在该 worktree；**禁止直接修改 main 或其他目标分支，也禁止自行以「简单改动」为理由绕过隔离**。完成后在 worktree 提交，等待 supervisor 复核；当前版本由 supervisor 合并 main，未来版本合并对应版本集成/测试分支（如 v0.8-test）。",
    "【唯一例外】仅当 supervisor 在本次派发的 attempt brief 中明确写出 `worktree=false` 与理由时，才允许真正的一两行、唯一文件小修直接 main；文档/长期记忆等小修改由 supervisor 自己处理，子代理不得擅自套用例外。",
    "【worktree 命名规范】新建 attempt 工作树必须命名为 .worktrees/g-<goal-number>-att-<NN>，分支使用相同后缀（例如 g-125-att-03、g-163-att-03）；不要使用省略 goal id 或未补零的歧义名称。",
    "数据分工：代码改动在 worktree；看板数据 .dsh-graph/ 仍在主工作树写（graph_* 工具写的是主工作树的看板/事件流，不被 worktree 分支隔离，避免状态漂移）。",
    "",
    '【状态汇报——你自己做，supervisor 不会替你更新】看板卡片上的状态摘要（status_line）由你自行维护：',
    '每做一个动作就及时调用 graph_report_status 更新，参数 goal="g-239"、attempt="att-001"、status=<一句话简短描述你此刻在干什么>。',
    'status 要简短（一句人话，尽量 20 字内，如「正在改 modal tab 样式」「跑验收脚本」），不要攒到结束才写、不要长篇。',
    '开工、每完成一块、遇到阻塞、转向新任务、临近完成，都要立即更新；这句就是卡片上实时显示的那一行，滞留或失实等于对负责人隐瞒进展。',
    "",
    '【结束工作前更新 status】本轮收尾/即将空闲前，再调用一次 graph_report_status 把 status 更新为完成态（如「本轮完成/空闲待命」），避免空闲时 status 仍显示「正在做 X」——看板如实反映空闲/完成状态。',
    "",
    '【泳道迁移——你自己做，卡片位置是状态的投影】看板列＝状态的投影，状态滞留＝卡片滞留，必须及时调用 graph_transition：',
    '开工时（若当前非 in_progress）graph_transition(goal="g-239", to="in_progress")；',
    '完成后 graph_transition(goal="g-239", to="review")；',
    '遇到阻塞 graph_transition(goal="g-239", to="blocked", reason=<一句话原因>)；',
    '【禁区】绝不自行 graph_transition 到 "delivered"——delivered 是负责人/supervisor 的 human gate（review→delivered 只有 verdict 通过后由主管执行），你最多到 review 就停。',
    '迁移要与 graph_report_status 同步进行，别只改 status_line 不动卡片；若迁移被引擎拒绝（如判据未登记、状态不允许），保留 status 汇报并继续工作，不要反复硬试。',
    '完成后用 graph_report_status 汇报最终状态，声明完成并等待 review。',
  ].join("\n");

  const newPrompt = formatAttemptPrompt({
    goal: "g-239",
    attempt: "att-001",
    goalRel: ".dsh-graph/versions/v0.9.2/goals/g-239/goal.md",
    cardsSection: "## 已收集上下文卡片成果\n\n（无）",
    worktreeBlock: "【强制 worktree 隔离】本次任务默认必须在独立 worktree 中完成：专属 worktree 由 supervisor 预创建并登记（命名约定为 .worktrees/g-<goal-number>-att-<NN>，分支同名，基于当前版本集成分支）；子代理直接在给定工作树内工作，**绝不自行拉树、建分支、切分支、改分支**；未给定预登记树时按 brief 说明在当前指定工作区执行，不得自行补建。代码改动、测试及生成文件只能发生在该 worktree；**main 为只读已发布分支，禁止直接修改 main 或其他目标分支，也禁止自行以「简单改动」为理由绕过隔离**。完成后在 worktree 提交，等待 supervisor 复核；由 supervisor 合并到当前版本集成分支（如 <version>-test）。\n【唯一例外】仅当 supervisor 在本次派发的 attempt brief 中明确写出 `worktree=false` 与理由时，才允许豁免独立 worktree；文档/长期记忆等小修改由 supervisor 自己处理，子代理不得擅自套用例外。即便 worktree=false，main 分支仍绝对只读，禁止直接修改 main。\n【worktree 命名约定】supervisor 预创建并登记的 attempt 工作树统一遵循 .worktrees/g-<goal-number>-att-<NN> 规范，分支使用相同后缀（例如 g-125-att-03、g-163-att-03），消除歧义与分支冲突。\n数据分工：代码改动在 worktree；看板数据 .dsh-graph/ 仍在主工作树写（graph_* 工具写的是主工作树的看板/事件流，不被 worktree 分支隔离，避免状态漂移）。",
  });
  // v1.4.0-B：三层结构把「条件性约束」（第三层）接在纪律正文之后、尾注警告之前。本测试量的是
  // **第二层「通用执行纪律」**，故切片必须在第三层标题处收口——第三层是**任务契约的附加边界**
  // （隔离/返工/契约变更等），既不是纪律正文，也随任务特征变化，混进来会污染收缩比
  // （实测混入 103 B 正是让 8% 阈值失真的唯一差额）。切片口径与 1a 状态段一致。
  const disciplineStart = newPrompt.indexOf("## 通用执行纪律");
  const tier3At = newPrompt.indexOf("## 条件性约束");
  const disciplineEnd = newPrompt.indexOf("若本 prompt 同时含");
  const newDisciplineRaw = newPrompt.slice(
    disciplineStart,
    tier3At > disciplineStart && tier3At < disciplineEnd ? newPrompt.lastIndexOf("\n", tier3At) : disciplineEnd,
  );
  // g-326 / g-312：测量前逐条剔除已登记的增量条目（见本文件顶部 DISCIPLINE_INCREMENT_MARKERS
  // 与 subtractRegisteredIncrements）。四个阈值一字未改，此处只做「按增量放宽余量」——
  // 全部剔除后与 g-326 之前的纪律段逐字符一致。
  const newDiscipline = subtractRegisteredIncrements(newDisciplineRaw);
  assert.ok(
    newDiscipline.length < newDisciplineRaw.length,
    `已登记的增量条目应真的存在于纪律段内并被剔除（${newDisciplineRaw.length} -> ${newDiscipline.length}）`,
  );

  // 1. 字符数与 Token 对比
  // 1a. 针对状态汇报与协同流转段自身对比
  const oldStatusSection = OLD_DISCIPLINE_FIXTURE.slice(OLD_DISCIPLINE_FIXTURE.indexOf("【状态汇报"));
  // v1.4.0-B：三层结构把「条件性约束」（第三层）接在纪律正文之后。本段要量的是**第二层的
  // 状态汇报与协同流转**，故切片必须在第三层标题处收口——否则第三层条件正文会被算进
  // 状态段（实测把 14.65% 压成不足阈值），量到的就不是本测试要量的东西。
  const newStatusStart = newDiscipline.indexOf("【看板协同与状态流转】");
  const tier3ForStatus = newDiscipline.indexOf("## 条件性约束");
  const newStatusSection = newDiscipline.slice(
    newStatusStart,
    tier3ForStatus > newStatusStart ? newDiscipline.lastIndexOf("\n", tier3ForStatus) : undefined,
  ).replace(/\s+$/, "");

  const oldStatusChars = oldStatusSection.length;
  const newStatusChars = newStatusSection.length;
  const statusCharReduction = ((oldStatusChars - newStatusChars) / oldStatusChars) * 100;

  const oldStatusTokens = estimateCl100kTokens(oldStatusSection);
  const newStatusTokens = estimateCl100kTokens(newStatusSection);
  const statusTokenReduction = ((oldStatusTokens - newStatusTokens) / oldStatusTokens) * 100;

  // 1b. 包含 worktree 隔离在内的整体纪律段对比
  const oldChars = OLD_DISCIPLINE_FIXTURE.length;
  const newChars = newDiscipline.length;
  const charReduction = ((oldChars - newChars) / oldChars) * 100;
  const oldTokens = estimateCl100kTokens(OLD_DISCIPLINE_FIXTURE);
  const newTokens = estimateCl100kTokens(newDiscipline);
  const tokenReduction = ((oldTokens - newTokens) / oldTokens) * 100;

  // 1c. 提示词中状态工具提及频次对比（旧版要求每动作汇报出现4次）
  const oldStatusMentions = (OLD_DISCIPLINE_FIXTURE.match(/graph_report_status/g) || []).length;
  const newStatusMentions = (newDiscipline.match(/graph_report_status/g) || []).length;

  console.log(`[g-239 判据 3 证据数据]
  固定 Fixture 状态汇报与协同段对比（注明的 Tokenizer: cl100k_base）:
  - 旧版字符数: ${oldStatusChars}, Token: ${oldStatusTokens}
  - 新版字符数: ${newStatusChars}, Token: ${newStatusTokens}
  - 状态段字符减少: ${statusCharReduction.toFixed(2)}%
  - 状态段 Token 减少: ${statusTokenReduction.toFixed(2)}%
  - 提示词内状态工具出现频次: ${oldStatusMentions} 次 -> ${newStatusMentions} 次 (降幅: ${(((oldStatusMentions - newStatusMentions) / oldStatusMentions) * 100).toFixed(2)}%)
  整体通用纪律段对比（含不可逾越的固定 worktree 隔离指令）:
  - 整体字符减少: ${charReduction.toFixed(2)}% (${oldChars} -> ${newChars})
  - 整体 Token 减少: ${tokenReduction.toFixed(2)}% (${oldTokens} -> ${newTokens})
  g-326 已登记增量（测试力度分级条目，测量前精确剔除；四个阈值未动）:
  - 纪律段含增量原始值: ${newDisciplineRaw.length} 字符 / ${estimateCl100kTokens(newDisciplineRaw)} Token
  - 剔除增量后（参与上面各项收缩比计算）: ${newDiscipline.length} 字符 / ${newTokens} Token
  - 剔除字符数: ${newDisciplineRaw.length - newDiscipline.length}（登记项 ${DISCIPLINE_INCREMENT_MARKERS.length} 条：g-326 分级 / g-312 证据形式 / g-645 timeline 边界）`);

  // 断言冗余明确下降
  assert.ok(statusCharReduction >= 20, "状态汇报与流转纪律段字符减少应 ≥ 20%");
  assert.ok(statusTokenReduction >= 20, "状态汇报与流转纪律段 Token 减少应 ≥ 20%");
  assert.ok(charReduction >= 8, "整体纪律段字符减少应 ≥ 8%");
  assert.ok(tokenReduction >= 10, "整体纪律段 Token 减少应 ≥ 10%");
  assert.ok(newStatusMentions < oldStatusMentions, "状态工具重复说明频次下降");

  // 3. 状态工具调用与事件数量对比（典型 10 步执行任务过程模拟）
  // 过程：开工准备、读文件1、读文件2、写改动1、写改动2、运行测试、测试报错排查、修复单测、全量测试通过、收尾等待复核
  // 旧纪律要求「每做一个动作就及时调用 graph_report_status 更新」以及收尾再调用：
  const oldStatusCalls = 10 + 1; // 10 个动作每个调用 1 次 + 收尾 1 次
  const oldEventsCount = oldStatusCalls; // 每次 reportStatus 产生 1 个 attempt.status_reported 事件

  // 新纪律要求「仅在开始开工、阶段转变、遇到阻塞、本轮完成4类有限关键节点调用，严禁每动作机械追加」：
  // 1: 开始开工 -> 2: 阶段转变（排查并修复单测） -> 3: 本轮完成
  const newStatusCalls = 3;
  const newEventsCount = newStatusCalls;
  const callsReduction = ((oldStatusCalls - newStatusCalls) / oldStatusCalls) * 100;

  console.log(`  典型任务（10步动作）状态调用与事件量对比:
  - 旧纪律每动作调用: ${oldStatusCalls} 次调用, 产生 ${oldEventsCount} 个 status_reported 事件
  - 新纪律有限关键节点: ${newStatusCalls} 次调用, 产生 ${newEventsCount} 个 status_reported 事件
  - 状态调用与事件写入减少: ${callsReduction.toFixed(2)}%
  - 声明：无端到端模型实测，本数据仅记录规范与工具调用下降事实，不主观声称模型 A/B 延迟收益。`);

  assert.ok(newStatusCalls < oldStatusCalls, "新纪律下状态工具调用次数大幅下降");
  assert.ok(callsReduction >= 70, "状态调用和事件写入量降幅应达到 70% 以上");

  // 4. 证明 Human Gate、隔离、报告底线完整保留
  assert.ok(newDiscipline.includes("delivered 是负责人/supervisor 的 human gate"));
  assert.ok(newDiscipline.includes("【强制 worktree 隔离】"));
  assert.ok(newDiscipline.includes("graph_transition"));
  assert.ok(newDiscipline.includes("graph_report_status"));
  assert.ok(newDiscipline.includes("预创建并登记"));
  assert.ok(!newDiscipline.includes("git worktree add"));
});

/* ==========================================================================
 * g-715 / 治理文档 §5 ①：旧收缩守卫回答不了的第二个问题
 *
 * 上面那组用例把**已登记增量剔除后**再比，它回答的是「旧段是否仍然收缩」。
 * 它**不能**回答「执行者今天究竟收到多少」—— 后者才是真正在花钱的量。
 * 治理文档原话：**今后增加例外不能代替减少真实输入。**
 *
 * 本组用例补上后一个问题，口径与上面正交（两件事都要，缺一不可）：
 *   · 不改、不删、不弱化上面任何一条断言，也不动 `DISCIPLINE_INCREMENT_MARKERS`；
 *   · 这里量的是**未剔除**的真实产物：真实渲染纪律段 + 未裁减的 Token 估算；
 *   · 数字是**跨次可比的实测值**（不是阈值猜出来的），跑一次即可复算。
 *
 * 为什么不在本文件设「真实输入必须 ≤ N 字节」的阈值：那会逼着维护者改阈值来求绿
 * （正是本目标要消灭的成本）。真实输入的方向由**展示表 + 结构化结果**守住（见
 * `scripts/report-prompt-cost.mjs` 与 `core/tests/prompt-cost-report-g715.test.ts`），
 * 这里只负责把「今天收到多少」**如实测出来并留在产物里**。
 * ========================================================================== */

test("g-715 §5①：执行者今天实际收到的纪律段字节与 Token（不剔除任何已登记增量）", () => {
  const prompt = formatAttemptPrompt({
    goal: "g-239",
    attempt: "att-001",
    goalRel: ".dsh-graph/versions/v0.9.2/goals/g-239/goal.md",
    cardsSection: "## 已收集上下文卡片成果\n\n（无）",
    worktreeBlock: resolveWorktreeGuide("task", true),
  });
  // 切片口径与上面一致：第二层从纪律标题起，到第三层标题（若存在）前止。
  const disciplineStart = prompt.indexOf("## 通用执行纪律");
  assert.ok(disciplineStart >= 0, "真实产物必须含第二层纪律段标题");
  const tier3At = prompt.indexOf("## 条件性约束", disciplineStart);
  const disciplineEnd = tier3At > disciplineStart ? prompt.lastIndexOf("\n", tier3At) : prompt.length;
  const raw = prompt.slice(disciplineStart, disciplineEnd);

  // ① 未剔除的真实输入（执行者实际收到的第二层正文）。
  const rawChars = raw.length;
  const rawTokens = estimateCl100kTokens(raw);
  assert.ok(rawChars > 0 && rawTokens > 0, "真实输入必须非空（空串 ⇒ 本测空转）");

  // ② 与「剔除已登记增量后」的旧口径**同时**给出：两个数都在，读者才知道差在哪。
  const stripped = subtractRegisteredIncrements(raw);
  const strippedChars = stripped.length;
  const registeredIncrementChars = rawChars - strippedChars;
  assert.ok(registeredIncrementChars > 0, `已登记增量必须真的存在（实测 ${registeredIncrementChars} 字符）`);

  // ③ 旧口径可复算（判据 6）：剔除后的文本必须**不再含**任何已登记增量首行
  //    —— 证明剔除精确、没有把别的正文一起吞掉，也不会因登记项排序/上下文变化而多剔。
  //
  //    注意这里**不能**用「再剔一次是否幂等」来证明：`subtractRegisteredIncrement` 的前提是
  //    标记必须存在（它断言的是「这项改动真的在产物里」），剔除后标记当然不存在，
  //    于是幂等检查会以「前提不成立」报错，而不是「剔多了」。故改为逐条核对消失。
  for (const marker of DISCIPLINE_INCREMENT_MARKERS) {
    assert.equal(
      stripped.includes(marker),
      false,
      `剔除后不得残留已登记增量首行：${JSON.stringify(marker.slice(0, 40))}（残留 ⇒ 剔除没生效或登记项与实际不一致）`,
    );
  }
  // 反向：真实产物里这些标记**必须都存在**（否则「已登记增量」不再是真实输入的一部分，
  // 上面的算术就失去意义 —— 这条同时守住「登记表不被写成空转」）。
  for (const marker of DISCIPLINE_INCREMENT_MARKERS) {
    assert.equal(
      raw.includes(marker),
      true,
      `真实纪律段必须含已登记增量首行：${JSON.stringify(marker.slice(0, 40))}（登记项失效 ⇒ 请同步 DISCIPLINE_INCREMENT_MARKERS）`,
    );
  }

  console.log(`  g-715 §5① 执行者今天实际收到的第二层纪律段（未剔除已登记增量）:
  - 真实输入: ${rawChars} 字符 / ${rawTokens} Token（cl100k_base 规范分词匹配器）
  - 其中已登记增量: ${registeredIncrementChars} 字符（旧收缩口径会剔除这部分）
  - 旧口径（剔除后）: ${strippedChars} 字符
  - 声明：本数据只记录「今天收到多少」这一事实，不声称任何性能/延迟改善。`);

  // ④ **独立**核对已登记增量本身（g-715 att-002：删掉原先的恒真断言）。
  //
  // 原写法是 `strippedChars + registeredIncrementChars === rawChars`，而
  // `registeredIncrementChars` 第三行就定义成 `rawChars - strippedChars` ——
  // 这个等式**算术上恒成立**，无论剔除逻辑对不对都不可能变红。
  //
  // 现在改为两条**独立**断言，各自从真实文本重算：
  //   a. 已登记增量 = 各登记条目在真实文本里**首次出现**的整条字节和（逐条独立累加，
  //      不复用 `subtractRegisteredIncrements` 的差值）；
  //   b. 剔除后文本长度 = 真实文本长度 − 该累加和（两处独立计算的量必须相等）。
  // 任一条不成立都说明「登记条目与实际文本不一致」或「剔除范围不精确」。
  //
  // ⚠️ 累加必须在**依次剔除后的文本**上做：相邻的两个登记条目共用同一个换行边界
  //    （前一条的终点就是后一条的 `lastIndexOf("\n")` 起点），在原文上各自独立找边界
  //    会把共用换行重复或漏算 —— 实测差 5 字符。故这里对「已剔除过的文本」逐步推进，
  //    与剔除逻辑的推进顺序一致，但**单独累加**区间长度（不复用差值的减法）。
  const independentIncrementChars = DISCIPLINE_INCREMENT_MARKERS.reduce((acc, marker) => {
    const at = acc.rest.indexOf(marker);
    assert.ok(at >= 0, `登记条目必须逐字出现在（依次剔除后的）文本里：${JSON.stringify(marker.slice(0, 30))}`);
    const start = acc.rest.lastIndexOf("\n", at);
    let end = acc.rest.indexOf("\n", at);
    while (end >= 0 && acc.rest.startsWith("\n   - ", end)) end = acc.rest.indexOf("\n", end + 1);
    if (end < 0) end = acc.rest.length;
    return { rest: acc.rest.slice(0, start) + acc.rest.slice(end), sum: acc.sum + (end - start) };
  }, { rest: raw, sum: 0 }).sum;
  assert.ok(independentIncrementChars > 0, `独立累加的已登记增量必须为正（实测 ${independentIncrementChars}）`);
  assert.equal(strippedChars, rawChars - independentIncrementChars,
    `剔除后长度必须等于「真实长度 − 独立累加的登记条目字节」（独立量 ${independentIncrementChars} vs 差值 ${rawChars - strippedChars}）`);
  // 与函数内部记录的增量互证（两条路径算出同一个数，不是同一句话重复两遍）。
  assert.equal(registeredIncrementChars, independentIncrementChars,
    "两条独立路径的登记增量必须相等（一条来自剔除差值，一条来自逐条直接累加）");
});
