// g-374 F6：子代理**交回报文骨架**（注入 brief 尾注单一真源）+ F7 报文本体预算规范。
//
// 契约（负责人 2026-09-29 追加）：
//  ① 骨架只此一处定义（executor 8 项 + reviewer 6 项），由 `graph_start_attempt` 的注入文本尾注提供；
//  ② 任何 attempt 的注入文本都含该骨架，且**除骨架尾注块外与基线逐字节相同**（可精确框定新增块范围）；
//  ③ 截获路径零 LLM 调用不变；summarizer 角色提示面不得进入普通派发注入文本；
//  ④ 骨架 zh/en 对称、en 零 CJK；F7 的 4 KiB 软上限与分预算写进骨架规范。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  formatAttemptReportSkeleton, stripAttemptReportSkeleton,
  ATTEMPT_REPORT_SKELETON, ATTEMPT_REPORT_SKELETON_EN,
  ATTEMPT_REPORT_SKELETON_BEGIN, ATTEMPT_REPORT_SKELETON_END,
  ATTEMPT_REPORT_SOFT_MAX_BYTES, ATTEMPT_REPORT_SECTION_BUDGETS,
  SUMMARY_INPUT_ATTEMPT_MAX_BYTES, SUMMARY_INPUT_TOTAL_MAX_BYTES,
  REVIEW_CONCLUSION_EXAMPLE_ZH,
} from "../ops.ts";
import { formatAttemptPrompt } from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const promptPath = (name: string) => join(repoRoot, "prompts", name);

/** 与宿主一致的最小 prompt 参数（只在测试内构造，不落到产品代码）。 */
const promptArgs = (over = {}) => ({
  goal: "g-374", attempt: "att-001", goalRel: ".dsh-graph/versions/v0.17.0/goals/g-374/goal.md",
  attemptBrief: "实现 F6 报文骨架", cardsSection: "## 已收集上下文卡片成果\n\n（无）",
  worktreeBlock: "【强制 worktree 隔离】", ...over,
});

const strip = (text: string) => stripAttemptReportSkeleton(text);

// ============================================================================
// ① 单一真源 + 逐项必填
// ============================================================================

test("g-374 F6：骨架是单一真源——正文只在 prompts/attempt-report-skeleton.*.md，代码只做装配", () => {
  // g-496 口径变更（负责人 2026-10-14 批准）：正文真源从 `core/ops.ts` 的模板字面量
  // **迁到随包 md 资产**；core 只保留装配（读取 + 两处占位符插值 + begin/end 包裹）。
  // 故本用例断言的不变量从「真源在 ops.ts」改为「真源在 md、且代码侧不留第二副本」。
  const assetNames = ["attempt-report-skeleton.zh.md", "attempt-report-skeleton.en.md"];
  for (const name of assetNames) {
    const text = readFileSync(promptPath(name), "utf8");
    assert.ok(text.includes("## "), `${name} 必须含骨架正文`);
    // 资产里**不得**含 begin/end 机器标记（标记仍由逻辑提供）
    assert.ok(!text.includes(ATTEMPT_REPORT_SKELETON_BEGIN), `${name} 不得含骨架 begin 标记（标记由逻辑提供）`);
    assert.ok(!text.includes(ATTEMPT_REPORT_SKELETON_END), `${name} 不得含骨架 end 标记（标记由逻辑提供）`);
    // 资产里以**占位符**引用「预算」，仍由逻辑提供
    assert.ok(text.includes("{{soft_max_kib}}"), `${name} 必须用占位符引用预算（不得写死数字）`);
    // g-504：执行者骨架解耦后**不再含 reviewer 段** ⇒ 也就**不得**再引用「结论示例」（那是 reviewer 的契约，
    // 其占位符由 `review-task.*.md` 的 `{{conclusionExamples}}` 承载）。反向断言：不得残留 `{{conclusion_example}}`。
    assert.ok(!text.includes("{{conclusion_example}}"), `${name} 不得再引用 reviewer 的结论示例占位符（g-504 解耦）`);
  }
  // 结论示例契约并未丢失：其真源仍是 review-task 资产的独立占位符（信息搬家而非删除）。
  for (const name of ["review-task.zh.md", "review-task.en.md"]) {
    const text = readFileSync(promptPath(name), "utf8");
    assert.ok(text.includes("{{conclusionExamples}}"), `${name} 必须用占位符引用结论示例（reviewer 契约真源）`);
  }
  // 骨架独有句式（g-504：执行者 6 项的标题行）：必须**恰好**在真源资产里出现一次，
  // 且不得出现在**其它**任何提示面资产里（单一真源约束，方向与 g-496 之前相反）。
  const skeletonLines = ATTEMPT_REPORT_SKELETON.split("\n").filter((l) => /^\d+\. \*\*/.test(l));
  assert.equal(skeletonLines.length, 6, "g-504 解耦后执行者恰 6 条逐项必填（reviewer 段已移出）");
  const zhAsset = readFileSync(promptPath("attempt-report-skeleton.zh.md"), "utf8");
  for (const line of skeletonLines) {
    // 资产里用 `{{conclusion_example}}` 占位符引用结论示例 ⇒ 比对时把插值结果还原成占位符形态。
    const assetForm = line.split(REVIEW_CONCLUSION_EXAMPLE_ZH).join("{{conclusion_example}}");
    assert.ok(zhAsset.includes(assetForm), `真源资产必须逐条含骨架项：${assetForm.slice(0, 30)}`);
  }
  const assets = readdirSync(promptPath(".")).filter((n) => n.endsWith(".md") && !assetNames.includes(n));
  assert.ok(assets.length > 0, "提示面资产必须存在");
  for (const name of assets) {
    const text = readFileSync(promptPath(name), "utf8");
    for (const line of skeletonLines) {
      assert.ok(!text.includes(line), `${name} 不得复制骨架条目（单一真源约束）：${line.slice(0, 40)}`);
    }
    assert.ok(!text.includes(ATTEMPT_REPORT_SKELETON_BEGIN), `${name} 不得复制骨架标记`);
  }
  // 代码侧（core/ops.ts）**不得**再内联骨架条目正文 —— 只允许读取 + 装配。
  const ops = readFileSync(join(import.meta.dirname, "../ops.ts"), "utf8");
  assert.ok(ops.includes("readCorePromptAsset(\"attempt-report-skeleton\""), "core 必须从资产读取骨架正文");
  for (const line of skeletonLines) assert.ok(!ops.includes(line), `core/ops.ts 不得内联骨架条目：${line.slice(0, 30)}`);
  // begin/end 标记仍**由逻辑提供**（常量声明），但不是正文：除两个常量声明行外不得再出现标记字面量。
  const markerOccurrences = ops.split(ATTEMPT_REPORT_SKELETON_BEGIN).length - 1;
  assert.equal(markerOccurrences, 1, "core/ops.ts 只应在常量声明处出现一次 begin 标记（标记由逻辑提供）");
  assert.ok(ops.includes(`ATTEMPT_REPORT_SKELETON_BEGIN = "${ATTEMPT_REPORT_SKELETON_BEGIN}"`), "标记必须由常量声明提供");
  // 宿主侧只允许 import + 调用（不得内联骨架文本）
  const host = readFileSync(join(repoRoot, "dsh-graph-host/index.js"), "utf8");
  assert.match(host, /formatAttemptReportSkeleton\("zh"\)|formatAttemptReportSkeleton\("en"\)|formatAttemptReportSkeleton\(/,
    "宿主必须调用 core 的骨架函数");
  assert.ok(!host.includes(ATTEMPT_REPORT_SKELETON_BEGIN), "宿主不得内联骨架标记");
  for (const line of skeletonLines) assert.ok(!host.includes(line), `宿主不得内联骨架条目：${line.slice(0, 30)}`);
});

test("g-374 F6/g-504：执行者 6 项逐项在列 + reviewer 段已解耦（reviewer 6 项只归 review-task）", () => {
  const execTitles = [
    "交付位置与改动", "怎么改的", "影响面", "测过什么 / 没测什么", "残余风险与判据对应", "需主管裁决事项",
  ];
  const reviewerTitles = ["总判", "逐项结论与单行证据", "BLOCK 最小返工清单", "非阻塞注记", "残余风险", "未验证项"];
  const zh = ATTEMPT_REPORT_SKELETON;
  for (const t of execTitles) assert.ok(zh.includes(`**${t}**`), `执行者骨架缺项：${t}`);
  // g-504 解耦：执行者骨架**不得**再出现 reviewer 报文的标题行（旧版把 B 段混在同一骨架里 ⇒
  // 执行者被迫填写「本 attempt 为执行者，未做独立评审」这类无意义条目）。
  assert.ok(!zh.includes("reviewer 报文"), "执行者骨架不得含 reviewer 报文段（g-504 解耦）");
  for (const t of reviewerTitles) assert.ok(!zh.includes(`**${t}**`), `执行者骨架不得含 reviewer 项：${t}`);
  assert.ok(!zh.includes("PASS / BLOCK / UNVERIFIED"), "执行者骨架不得含 reviewer 总判取值");
  // 反向：reviewer 契约并未丢失，而是由其**专属**资产承载（信息不丢，只是搬家）。
  const reviewAsset = readFileSync(promptPath("review-task.zh.md"), "utf8");
  for (const t of reviewerTitles) assert.ok(reviewAsset.includes(t), `review-task.zh.md 必须承载 reviewer 项：${t}`);
  // g-718：第 4 项由「无条件要求负向对照 + 基线对照」改为「按任务风险等级适用」。
  // 判据二只对**关键**测试（安全/隔离/门禁/证据真实性）要求负向对照，普通文案/文档/结构守卫
  // 不承担证明义务；无条件要求会让普通执行者背上多余举证负担。断言改为钉「分级语义仍在」：
  //   · 能力未丢：两项仍在文本里出现（不是删掉了事）；
  //   · 分级仍明写：必须有「按…风险…适用」的适用条件，且点名关键面与「不强制」的普通面。
  assert.ok(zh.includes("负向对照") && zh.includes("基线对照"), "第 4 项必须仍提及负向对照与基线对照（按风险适用，而非删除）");
  // g-718 修正：原断言用整篇 `zh` 匹配 `/关键/`，而第 2 项「关键设计」（`zh:8`）本身就含「关键」，
  // 故它**没有独立判别力**——第 4 项哪怕删掉「关键」两字，整篇仍能匹配到。改为**限定第 4 项那一行**。
  const item4zh = zh.split("\n").find((l) => l.includes("**测过什么 / 没测什么**")) ?? "";
  assert.ok(item4zh, "骨架必须有第 4 项「测过什么 / 没测什么」");
  assert.match(item4zh, /关键/, "第 4 项必须点明「关键」改动才须给出对照");
  assert.match(item4zh, /按任务风险等级适用/, "第 4 项必须写明负向/基线对照按任务风险等级适用");
  assert.match(item4zh, /不强制/, "第 4 项必须写明普通改动不强制（不得退回无条件要求）");
  // 关键面枚举必须与其他四处（AGENTS.md / supervisor-guide / review-task / 骨架）**同为五类**：
  // 漏掉「鉴权」「发布门禁」会让 PII 级改动看起来不必给负向对照。
  // ⚠️ 已登记（g-718 att-004 注记 ④，本轮不改）：五类列表在 zh 断言 / en 断言 / zh 骨架 / en 骨架中
  // **重复三份以上**，本轮为修文档漏补的 en 那几类（`docs/g718-guard-practices.md` 的 en 行）
  // 正是这种多处列表只对齐一半造成的。真源化归周期性工程审查，本轮不新增运行时守卫。
  for (const face of ["安全", "鉴权", "隔离", "发布门禁", "证据真实性"]) {
    assert.ok(item4zh.includes(face), `第 4 项的关键面枚举漏「${face}」（应为安全/鉴权/隔离/发布门禁/证据真实性五类）`);
  }
  // en 对偶：同一分级语义必须逐项对应（否则英文执行者仍被无条件要求）。
  const en = ATTEMPT_REPORT_SKELETON_EN;
  const item4en = en.split("\n").find((l) => l.includes("**Tested / not tested**")) ?? "";
  assert.ok(item4en, "en 骨架必须有第 4 项 Tested / not tested");
  assert.match(item4en, /according to the task's risk level/, "en 第 4 项必须写明按风险等级适用");
  assert.match(item4en, /do not require them/, "en 第 4 项必须写明普通改动不强制");
  for (const face of ["security", "authentication", "isolation", "release gates", "evidence authenticity"]) {
    assert.ok(item4en.includes(face), `en 第 4 项的关键面枚举漏「${face}」`);
  }
  // 负向对照（内存变异）：先证明合规文本**全绿**，再删掉「鉴权/」这一个关键面词元 ——
  // 上面那条 for 循环的枚举断言（而非任何针对它的新断言）必须恰好撞出 1 条失败并点名「鉴权」。
  // ⚠️ 早先这里写的是 `assert.ok(!item4zh.replace("鉴权/", "").includes("鉴权"))`：
  // 同一字符串删掉某词后当然不再含该词，**恒真**，不证明任何东西；现改为真变异。
  for (const face of ["安全", "鉴权", "隔离", "发布门禁", "证据真实性"]) {
    assert.ok(item4zh.includes(face), `前提：合规文本必须含「${face}」`);
  }
  const mutated = item4zh.replace("鉴权/", "");
  assert.notEqual(mutated, item4zh, "前提：变异必须真的改动了文本（否则下面的负向对照会假阴性）");
  const failedFaces = ["安全", "鉴权", "隔离", "发布门禁", "证据真实性"].filter((f) => !mutated.includes(f));
  assert.deepEqual(failedFaces, ["鉴权"], `删掉「鉴权/」后枚举断言必须恰好点红「鉴权」，实际点红：${failedFaces.join("/") || "无（负向对照失效）"}`);
  assert.ok(zh.includes("含被否方案与否决理由"), "第 2 项必须要求被否方案与否决理由");
});

// ============================================================================
// ② 注入文本必含骨架；除骨架块外逐字节不变（可精确框定）
// ============================================================================

test("g-374 F6：任何 attempt 的注入文本都含骨架，且剥离骨架块后与其「无骨架」版本逐字节相同", () => {
  for (const over of [{}, { promptLanguage: "en" }, { attemptBrief: "另一个任务", taskType: "merge", worktreeBlock: "" }]) {
    const lang = (over as any).promptLanguage ?? "zh";
    const withSkeleton = formatAttemptPrompt(promptArgs(over));
    const parsed = strip(withSkeleton);
    assert.equal(parsed.stripped, true, `注入文本必须含骨架块（${lang}）`);
    // 精确框定新增块：必须是**尾注**（末尾），且 begin/end 各恰好一次。
    assert.ok(withSkeleton.trimEnd().endsWith(ATTEMPT_REPORT_SKELETON_END), "骨架必须是尾注（最后一块）");
    assert.equal(withSkeleton.split(ATTEMPT_REPORT_SKELETON_BEGIN).length - 1, 1);
    assert.equal(withSkeleton.split(ATTEMPT_REPORT_SKELETON_END).length - 1, 1);
    const block = withSkeleton.slice(withSkeleton.indexOf(ATTEMPT_REPORT_SKELETON_BEGIN));
    assert.equal(block.trimEnd(), formatAttemptReportSkeleton(lang).trimEnd(), "尾注块必须与单一真源逐字相同");
    // 「除骨架块外逐字节不变」：剥离后的文本 + 骨架块（含分隔空行）= 原文本。
    const rebuilt = parsed.text + "\n\n" + formatAttemptReportSkeleton(lang);
    assert.equal(rebuilt, withSkeleton.replace(/\n+$/, "") + "\n".repeat(withSkeleton.length - withSkeleton.replace(/\n+$/, "").length),
      "文本必须恰好等于「剥离结果 + 骨架块」（无其它差异）");
    // 骨架不得改变前面的任何字节：与基线（无骨架版本）比对由交付脚本用 cf7c66d 的真实 prompt cmp 给出；
    // 这里先钉住「剥离结果与去掉尾注的切片逐字相同」这一等价命题。
    assert.equal(parsed.text, withSkeleton.slice(0, withSkeleton.length - block.length).replace(/\n+$/, ""),
      "剥离结果必须等于「原文本去掉尾部骨架切片」");
  }
});

test("g-374 F6：骨架块字节数与基线 prompt 的差额一一对应（7 KiB 量级，可复算）", () => {
  const zh = formatAttemptPrompt(promptArgs());
  const block = formatAttemptReportSkeleton("zh");
  assert.equal(Buffer.byteLength(zh, "utf8"), Buffer.byteLength(strip(zh).text, "utf8") + Buffer.byteLength(block, "utf8") + 2,
    "总字节 = 剥离后字节 + 骨架块字节 + 两个分隔换行（精确框定新增范围）");
});

// ============================================================================
// ③ 零 token / 角色隔离不变
// ============================================================================

test("g-374 F6：骨架不得引入 summarizer 角色提示面，也不得引入新工具名（零 token 语义不变）", () => {
  for (const lang of ["zh", "en"] as const) {
    const block = formatAttemptReportSkeleton(lang);
    assert.ok(!block.includes("graph_refresh_results"), `${lang} 骨架不得提摘要工具（否则等于让执行者写总结）`);
    assert.ok(!block.includes("graph_write_results"), `${lang} 骨架不得提结果写入工具`);
    assert.ok(!block.includes("summarizer"), `${lang} 骨架不得混入 summarizer 角色面`);
    assert.ok(!/results-att|lastAssistantMessage/.test(block), `${lang} 骨架不得提截获实现细节`);
  }
  // 骨架提到 results.md 是**允许**的（它只描述回报格式，不指示调用工具）；但普通注入文本剥离骨架后不得含它。
  const zh = formatAttemptPrompt(promptArgs());
  assert.ok(!strip(zh).text.includes("results.md"), "剥离骨架后不得再提 results.md");
});

// ============================================================================
// ④ zh/en 对称 + en 零 CJK + F7 预算规范
// ============================================================================

test("g-374 F6/F7：骨架 zh/en 对称、en 零 CJK，且含 4 KiB 软上限与分预算", () => {
  assert.equal(ATTEMPT_REPORT_SOFT_MAX_BYTES, 4096, "报文本体软上限写死 4 KiB");
  assert.deepEqual(ATTEMPT_REPORT_SECTION_BUDGETS, {
    changes: 1536, how: 1024, impact: 512, tested: 512, noteworthy: 512, criteria: 512,
  }, "分预算：改了什么 1.5 KiB / 怎么改的 1 KiB / 其余四项各 0.5 KiB");
  const zhLines = ATTEMPT_REPORT_SKELETON.split("\n");
  const enLines = ATTEMPT_REPORT_SKELETON_EN.split("\n");
  assert.equal(zhLines.length, enLines.length, "zh/en 骨架行数必须一一对应（对称）");
  assert.doesNotMatch(ATTEMPT_REPORT_SKELETON_EN, /[\u3400-\u9fff]/, "en 骨架必须零 CJK");
  assert.match(ATTEMPT_REPORT_SKELETON_EN, /4 KiB/, "en 骨架必须写出 4 KiB 软上限");
  assert.match(ATTEMPT_REPORT_SKELETON_EN, /1\.5 KiB/);
  assert.match(ATTEMPT_REPORT_SKELETON_EN, /256 KiB/);
  assert.match(ATTEMPT_REPORT_SKELETON, /已超预算/, "zh 骨架必须要求超限自报");
  assert.match(ATTEMPT_REPORT_SKELETON_EN, /over budget/, "en 骨架必须要求超限自报");
  // 超限自报不算失败：文案里必须明确「不算交付失败」
  assert.match(ATTEMPT_REPORT_SKELETON, /超限不算交付失败|不算交付失败/);
  assert.match(ATTEMPT_REPORT_SKELETON_EN, /not a failed delivery/);
  // 与 F7 常数一致（骨架写的是 8 KiB / 256 KiB，产品常数必须同值）
  assert.equal(SUMMARY_INPUT_ATTEMPT_MAX_BYTES, 8 * 1024);
  assert.equal(SUMMARY_INPUT_TOTAL_MAX_BYTES, 256 * 1024);
});

test("g-374 F6：骨架中「落盘上限不变」必须写明（历史留档完整，只省喂给 LLM 的那一份）", () => {
  assert.match(ATTEMPT_REPORT_SKELETON, /64 KiB/, "zh 骨架必须写明落盘仍为 64 KiB");
  assert.match(ATTEMPT_REPORT_SKELETON, /1 MiB/, "zh 骨架必须写明读取仍为 1 MiB");
  assert.match(ATTEMPT_REPORT_SKELETON_EN, /64 KiB/);
  assert.match(ATTEMPT_REPORT_SKELETON_EN, /1 MiB/);
});
