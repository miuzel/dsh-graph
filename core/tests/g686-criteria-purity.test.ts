/** g-686：判据纯净性——定义可执行化 + 边界显式化 + 结果面并列展示。
 *
 * 判据 1：`checkCriteriaPurity` 是「会因实现错误而失败的产品行为断言」的可执行标准
 *         （五条判定原则 v1–v5 + 高置信形态 A/B/C/E），**误伤控制**有负向对照。
 * 判据 2：派发时门禁/边界/纪律**归位**——判据只收业务；执行者 prompt 里边界与判据并列。
 * 判据 3：`graph_set_goal_scope` 是边界的唯一落点（`## 执行边界`），不进 `## 质量判据`。
 * 判据 4：结果面并列展示「判据 n 条 / 边界 m 条」，且**不新增门禁**。
 * 判据 6：向后兼容——既有 goal 无 `## 执行边界` 时不报错、判据不被误判、`✅已验` 语义不变。
 *
 * 规则真源：core/domain/criteria-purity.ts（写入软检查与只读审计共用同一份实现）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  init,
  createGoal,
  moveGoal,
  setCriteria,
  setGoalScope,
  readGoalScope,
  transition,
  findGoalFile,
  loadGoal,
  formatTargetContext,
  allCriteriaVerified,
  checkCriteriaPurity,
  isMilestoneGoal,
  summarizeImpurities,
  stripCriterionOrdinal,
  stripQuoted,
  CRITERIA_VERIFIED_MARK,
  refreshGoalResults,
  setGoalDirective,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import { boundaryItems, criteriaAndBoundaryCounts } from "../model.ts";
// `✅已验` 标记常量真源在 domain/model（dist/index.js 未转出该常量；测试直接取真源避免复制字面量）。


// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------
function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), "g686-purity-"));
  init(root);
  return root;
}

/** 建一个 ready 目标（createGoal + 排期 + 判据），便于直接走 setGoalScope / transition。 */
function readyGoal(root, title, criteria = ["行为断言：接口返回 200"]) {
  const id = createGoal(root, { title });
  moveGoal(root, id, { to: "version", version: "v1.4.0" });
  setCriteria(root, id, criteria, "agent:test");
  // 排期（moveGoal）后状态已是 planning：从这里直接走 ready（planning→ready 合法边）。
  const cur = loadGoal(findGoalFile(root, id)).meta.status;
  if (cur === "draft") transition(root, id, "planning", { actor: "agent:test" });
  transition(root, id, "ready", { actor: "agent:test" });
  return id;
}

// ---------------------------------------------------------------------------
// 判据 1：定义可执行——五条判定原则
// ---------------------------------------------------------------------------
test("g-686 判据 1：纯门禁（形态 A）被识别——命令 + 结果断言、无产物主语", () => {
  const got = checkCriteriaPurity([
    "构建与门禁：bash scripts/build.sh、tsc --noEmit、dist-freshness-g312 通过",
    "`node --check dist/lib/client.js` 与 `tsc --noEmit` 均 exit 0",
  ]);
  assert.equal(got.length, 2, "两条纯门禁都必须命中");
  assert.ok(got.every((g) => g.kind === "gate"), "类别必须是 gate");
  assert.deepEqual(got.map((g) => g.index), [0, 1], "index 是输入原序（0-based）");
});

test("g-686 判据 1：纯边界（形态 B）被识别——含「未改 main」这类事后陈述", () => {
  const got = checkCriteriaPurity([
    "不越界：不动 core/requests.ts / core/board-notes.ts；不改 main",
    "不越界：未改 `main`、未 bump 版本号、未把 v1.4.0 目标搬进 v1.3.1",
    "不打 tag、不 push、不 npm publish",
  ]);
  assert.equal(got.length, 3);
  assert.ok(got.every((g) => g.kind === "boundary"));
  assert.ok(got.every((g) => g.rule === "pure_boundary"));
});

test("g-686 判据 1：纯纪律（形态 C）被识别——不伪绿 / 禁 pnpm / 隔离 / 主树 mtime", () => {
  const got = checkCriteriaPurity([
    "不伪绿：每条结论附命令与原始输出",
    "不伪绿/隔离：不修改 test_note、不动 video/；主树 dist/ mtime 与 git status 不变；全程禁止运行 pnpm",
    "隔离：构建在隔离 worktree 内，主树 dist mtime 与 git status 不变；全程禁 pnpm",
  ]);
  assert.equal(got.length, 3);
  assert.ok(got.every((g) => g.kind === "discipline"));
});

test("g-686 判据 1：层级词夹带（形态 E）被识别，但点名具体用例时不误伤", () => {
  const bad = checkCriteriaPurity(["不回归：纸条面板三态不受影响；shakedown 基线通过"]);
  assert.equal(bad.length, 1, "只写层级名、无具体用例名 ⇒ 命中");
  assert.equal(bad[0].rule, "tier_word");

  const good = checkCriteriaPurity([
    "不回归：g671/g669/g667-note-revoke/g667-*-revoke-http 通过；shakedown 基线（当前 2821/2817）",
  ]);
  assert.deepEqual(good, [], "点名了具体用例簇 ⇒ 视为真回归断言，不报（分析报告 G6 口径）");
});

test("g-686 判据 1 / 原则 v2+v3：纯产物断言与真业务断言不被误伤（负向对照）", () => {
  const got = checkCriteriaPurity([
    // v2：门禁**产出的东西**算业务
    "`out/` 产出 5 个 tgz 与 SHA256SUMS.txt，每个 tgz 内 `package/LICENSE` 存在",
    // 真业务断言
    "卡片泳道视图上不再渲染两枚快捷按钮：DOM 中无 `.dg-quick-polish`",
    // 产物/代码断言（提到脚本名但断言的是产物/代码，不是「通过与否」）
    "五包统一从 docs/packages/<pkg>/README.md 取包内 README，`pack-packages.mjs:540` 的 host README 特殊分支已删除",
    // 文件内容断言
    "`SECURITY.md` 含支持版本范围（与 `engines.dsh` 一致）与报告渠道",
  ]);
  assert.deepEqual(got, [], "产物/业务断言一条都不许误报");
});

test("g-686 判据 1 / 原则 v5：引号内引用不参与判定，元动作主语豁免", () => {
  const got = checkCriteriaPurity([
    // 引用被批判的原句（g-686·3 的真实形态）
    "灰区分析：找出难以归类的案例（如 g-684「everything 门禁全绿」为什么算判据）",
    // 讨论纪律本身
    "可消解项给可执行方案：说明各自如何满足 AGENTS.md「不得伪装成全绿」的约束",
    // 元动作主语 + 流程关键词
    "评估 shakedown 的失败清单完整性",
  ]);
  assert.deepEqual(got, [], "v5：引用/元语言一律豁免");
});

test("g-686 判据 1 / 原则 v1：里程碑目标豁免门禁类，但**不**豁免边界与纪律", () => {
  // v1 判定测试：若门禁永远绿，本目标是否就没有存在意义了？
  assert.equal(isMilestoneGoal("v1.3.1 发布准备：版本号、CHANGELOG/README、构建与 tarball"), true);
  assert.equal(isMilestoneGoal("GitHub 项目完整性：根 LICENSE、SECURITY.md、dependabot 配置"), false, "补齐文件与 build 绿不绿无关");
  assert.equal(isMilestoneGoal("产物 tarball 剥离与代码无关内容：README/INSTALL 移出包"), false, "交付物是包内容，不是门禁");
  assert.equal(isMilestoneGoal("dsh-graph插件UI上不需要为定义润色创建ui按钮"), false);

  const gate = ["构建与门禁：bash scripts/build.sh、tsc --noEmit 通过"];
  assert.equal(checkCriteriaPurity(gate, { milestone: true }).length, 0, "里程碑目标：门禁结果就是交付条件 ⇒ 豁免");
  assert.equal(checkCriteriaPurity(gate, { milestone: false }).length, 1, "普通目标：门禁不是判据");

  const boundary = ["不越界：不改 main、不打 tag"];
  assert.equal(checkCriteriaPurity(boundary, { milestone: true }).length, 1, "里程碑目标也不允许动 main ⇒ 边界照报");
  const discipline = ["不伪绿：每条结论附命令与原始输出"];
  assert.equal(checkCriteriaPurity(discipline, { milestone: true }).length, 1, "纪律照报");
});

test("g-686 判据 1：混条（形态 D）保守——只报**可定位**的层级词夹带，含具体用例名的不报", () => {
  // 分析报告 G3 定稿：`不回归：纸条面板三态…；shakedown 基线通过` 是「业务 + 层级词」混条，
  // 机器能定位到层级词（形态 E）⇒ 报 tier_word，并给出「写成具体用例名」的剪切建议。
  const mixed = checkCriteriaPurity(["不回归：纸条面板三态、作废/归档全链路不受影响；shakedown 基线通过"]);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].rule, "tier_word");
  assert.match(mixed[0].hint, /具体用例名/);

  // 而**已点名具体用例**的回归断言是业务（分析报告 G6 口径）⇒ 不报。
  const named = checkCriteriaPurity([
    "不改既有断言：`g671-revoked-collapse.test.ts` 与 `g669-revoke-ui.test.ts` 均通过且断言数不变",
  ]);
  assert.deepEqual(named, [], "含具体用例名 ⇒ 视为真回归断言，不报");
});

test("g-686 判据 1：辅助纯函数（去序号 / 剥引号 / 概要）", () => {
  assert.equal(stripCriterionOrdinal("3. 行为断言"), "行为断言");
  assert.equal(stripCriterionOrdinal("12) 行为断言"), "行为断言");
  assert.equal(stripCriterionOrdinal("- 行为断言"), "行为断言");
  // v5：引号/书名号内剥掉；反引号是命令强调，**保留**（否则最该检出的命令会被豁免）
  assert.equal(stripQuoted("引用「bash scripts/build.sh」原句"), "引用「」原句");
  assert.match(stripQuoted("运行 `bash scripts/build.sh`"), /bash scripts\/build\.sh/, "反引号内容必须保留");
  const imp = checkCriteriaPurity(["不改 main", "行为断言 X"]);
  assert.match(summarizeImpurities(2, imp), /流程性 1 条/);
  assert.match(summarizeImpurities(2, []), /未发现流程性污染/);
});

test("g-686 判据 1：负向对照——把规则改坏必须变红（判别力自证）", () => {
  // 若把「门禁结果断言」放宽成「含命令即命中」，g-685 的产物断言会被误伤 ⇒ 这里锁住该边界。
  const productWithScriptName = ["`pack-packages.mjs:540` 的 host README 特殊分支已删除"];
  assert.deepEqual(checkCriteriaPurity(productWithScriptName), [], "提脚本名但不断言其通过 ⇒ 不算门禁");

  // ---- v5 引用豁免的负向对照（g-686 att-003 返工）----
  // 原用例 `分析「不改 main」这类边界为什么不进判据` **锁的不是 v5**：它的主语「分析」命中 v5 的
  // 元动作豁免（`META_ACTION_RE`），去掉引号剥离后它**仍然**返回 `[]` ⇒ 空转对照。
  // 换成真正依赖引号剥离的用例：主语「文档提到」不是元动作，被引号包住的「禁止 pnpm」是**被引用的
  // 文字**（引用别人的话 / 引述规则原文），正是 v5 要豁免的对象。
  const quotedDiscipline = "文档提到『禁止 pnpm』";
  assert.deepEqual(checkCriteriaPurity([quotedDiscipline]), [], "引号内的纪律词被引用 ⇒ 不算该条自己的污染");
  // 反向对照：同样的词**脱掉引号**后必须被判成纪律（证明上一条的 `[]` 确实来自引号剥离本身，
  // 而不是别的豁免规则顺手把它捞走了）。
  const bareDiscipline = checkCriteriaPurity(["文档提到禁止 pnpm"]);
  assert.equal(bareDiscipline.length, 1, "脱掉引号后必须命中（否则说明用例仍与 v5 无关）");
  assert.equal(bareDiscipline[0].kind, "discipline");
  assert.equal(bareDiscipline[0].rule, "discipline_keyword");
  // 直接盯住剥离函数本身：v5 的落点就是它，弱化它 ⇒ 本用例与「辅助纯函数」用例同时变红（已实测）。
  assert.equal(stripQuoted(quotedDiscipline), "文档提到『』", "v5 必须真的把引号内文本剥掉");
  // 元动作豁免（原用例真正的归属）单独锁一条，避免把两条互不相干的规则混在同一个对照里。
  assert.deepEqual(checkCriteriaPurity(["分析「不改 main」这类边界为什么不进判据"]), [], "元动作主语下被分析对象不构成命中");
});

// ---------------------------------------------------------------------------
// 判据 2 + 3：边界显式化与归位
// ---------------------------------------------------------------------------
test("g-686 判据 3：graph_set_goal_scope 写 `## 执行边界`，不进 `## 质量判据`", () => {
  const root = makeRoot();
  try {
    const id = readyGoal(root, "边界落点", ["接口返回 200"]);
    setGoalScope(root, id, ["不动 core/requests.ts", "不改 main", "不打 tag"], "agent:test");

    const doc = loadGoal(findGoalFile(root, id));
    // 边界在自己的小节里
    assert.deepEqual(boundaryItems(doc.body), ["1. 不动 core/requests.ts", "2. 不改 main", "3. 不打 tag"]);
    // 判据小节**一字未变**（边界没有被塞进判据）
    assert.deepEqual(readGoalScope(root, id), ["1. 不动 core/requests.ts", "2. 不改 main", "3. 不打 tag"]);
    const critSection = doc.body.split("## 质量判据")[1].split("\n## ")[0];
    assert.doesNotMatch(critSection, /不改 main|不打 tag/, "边界不得出现在质量判据小节");

    // 事件先行 + 可审计
    const ev = readEvents(root).filter((e) => e.event === "goal.scope_set" && e.goal === id);
    assert.equal(ev.length, 1, "必须记 goal.scope_set");
    assert.equal(ev[0].details.boundary_count, 3);

    // 重复设置覆盖（幂等语义：第二次替换而非追加）
    setGoalScope(root, id, ["不改 main"], "agent:test");
    assert.deepEqual(readGoalScope(root, id), ["1. 不改 main"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-686 判据 6：向后兼容——无 `## 执行边界` 的存量目标不报错、计数为 0", () => {
  const root = makeRoot();
  try {
    const id = readyGoal(root, "存量目标");
    // 存量 goal.md 模板没有该小节 ⇒ 读取返回 []，不抛错
    assert.deepEqual(readGoalScope(root, id), []);
    const doc = loadGoal(findGoalFile(root, id));
    assert.deepEqual(criteriaAndBoundaryCounts(doc.body), { criteria: 1, boundaries: 0 });
    // 派发上下文：没有边界时不出现该小节（存量产物逐字节不变）
    const ctx = formatTargetContext(doc.body);
    assert.doesNotMatch(ctx, /## 执行边界/);
    assert.match(ctx, /## 质量判据/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-686 判据 2：派发内联——执行边界与质量判据并列出现", () => {
  const root = makeRoot();
  try {
    const id = readyGoal(root, "内联目标", ["接口返回 200"]);
    setGoalScope(root, id, ["不改 main"], "agent:test");
    const doc = loadGoal(findGoalFile(root, id));
    const ctx = formatTargetContext(doc.body);
    assert.match(ctx, /## 执行边界[\s\S]*不改 main[\s\S]*## 质量判据/, "边界必须内联在判据之前/并列");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 判据 4：结果面并列展示，不加门禁
// ---------------------------------------------------------------------------
test("g-686 判据 4：setCriteria 返回并列口径与**软警告**（永不拒绝）", () => {
  const root = makeRoot();
  try {
    const id = createGoal(root, { title: "普通目标" });
    const r = setCriteria(root, id, ["不改 main", "构建与门禁：bash scripts/build.sh 通过", "接口返回 200"], "agent:test");
    assert.equal(r.criteria_count, 3);
    assert.equal(r.warnings.length, 2, "边界 + 门禁两条软警告");
    assert.deepEqual(r.warnings.map((w) => w.kind).sort(), ["boundary", "gate"]);
    assert.match(r.summary, /判据 3 条/);
    assert.equal(r.milestone, false);
    // g-750（G-11）：成功软建议明确「已保存、无需重试去清空 warnings」
    assert.match(r.warnings_note, /已保存/, "warnings_note 必须明确判据已保存");
    assert.match(r.warnings_note, /无需重试/, "warnings_note 必须明确无需重试去清空 warnings");
    assert.match(r.warnings_note, /warnings/, "warnings_note 必须点名 warnings");

    // **永不拒绝**：判据照常写入
    const doc = loadGoal(findGoalFile(root, id));
    const critSection = doc.body.split("## 质量判据")[1].split("\n## ")[0];
    assert.match(critSection, /不改 main/, "软警告不阻断写入");

    // 事件 details 留痕（供只读审计与回收验收读取）
    const ev = readEvents(root).filter((e) => e.event === "criteria.confirmed" && e.goal === id).pop();
    assert.equal(ev.details.purity_warnings.length, 2);
    assert.equal(ev.details.milestone, false);
    assert.match(ev.details.purity_summary, /流程性 2 条/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-686 判据 4：里程碑目标写入时门禁不告警（v1 豁免贯通到写入路径）", () => {
  const root = makeRoot();
  try {
    const id = createGoal(root, { title: "v1.3.1 发布准备：版本号与 tarball" });
    const r = setCriteria(root, id, ["构建与门禁：bash scripts/build.sh 通过"], "agent:test");
    assert.equal(r.milestone, true);
    assert.deepEqual(r.warnings, [], "里程碑目标门禁结果就是交付条件");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-686 判据 4：**不加门禁**——边界为空 / 判据变少都不阻断迁移与 fast_track 判定", () => {
  const root = makeRoot();
  try {
    const id = createGoal(root, { title: "纯净判据目标" });
    moveGoal(root, id, { to: "version", version: "v1.4.0" });
    // 只有 1 条真业务判据、边界为空（从未 setGoalScope）——不得因此拒绝任何迁移
    setCriteria(root, id, [`接口返回 200 ${CRITERIA_VERIFIED_MARK}`], "agent:test");
    // 排期后状态已是 planning：直接走 ready → in_progress（均为合法边）。
    transition(root, id, "ready", { actor: "agent:test" });
    transition(root, id, "in_progress", { actor: "agent:test" });
    // 边界为空、判据只有 1 条：迁移照常成功（**没有新门禁**）
    transition(root, id, "review", { actor: "agent:test" });
    assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "review");

    const doc = loadGoal(findGoalFile(root, id));
    assert.equal(allCriteriaVerified(doc.body), true, "④ 判据已验语义一字未动（纯计数不参与）");
    // 结果面口径：纯计数
    assert.deepEqual(criteriaAndBoundaryCounts(doc.body), { criteria: 1, boundaries: 0 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-686 判据 6：判据编辑器 .md 结构不被 `## 执行边界` 破坏（读侧不回归）", () => {
  const root = makeRoot();
  try {
    const id = readyGoal(root, "结构", ["甲", "乙"]);
    setGoalScope(root, id, ["不改 main"], "agent:test");
    const body = loadGoal(findGoalFile(root, id)).body;
    // `## 执行边界` 插入不会把「质量判据」小节截断
    assert.deepEqual(criteriaAndBoundaryCounts(body), { criteria: 2, boundaries: 1 });
    const evCount = readEvents(root).filter((e) => e.event === "criteria.confirmed" && e.goal === id).length;
    assert.equal(evCount, 1, "边界写入不得伪造第二次 criteria.confirmed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-686 判据 3：写入 URL/路径类边界不得留半文件（空数组 = 清空）", () => {
  const root = makeRoot();
  try {
    const id = readyGoal(root, "清空边界");
    setGoalScope(root, id, ["不改 main", "  ", ""], "agent:test");
    assert.deepEqual(readGoalScope(root, id), ["1. 不改 main"], "空条目被丢弃");
    setGoalScope(root, id, [], "agent:test");
    assert.deepEqual(readGoalScope(root, id), [], "空数组清空边界");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 判据 4（att-003 返工）：`results.md` 也并列展示边界计数——让文档承诺与实现一致
// ---------------------------------------------------------------------------
test("g-686 判据 4：results.md 并列展示「判据 n 条 / 边界 m 条」（与派发返回同源同口径）", () => {
  const root = makeRoot();
  try {
    const id = readyGoal(root, "结果面计数", ["接口返回 200", "失败时返回 400"]);
    setGoalScope(root, id, ["不改 main", "不打 tag"], "agent:test");
    // 优雅空态（no-source）不写盘：给一条最近指令，使摘要真正生成。
    setGoalDirective(root, id, "按判据实现，边界另记", "agent:test");
    const r = refreshGoalResults(root, id, { actor: "agent:test" });
    assert.equal(r.written, true, `results.md 必须写入（实得 ${JSON.stringify(r).slice(0, 160)}）`);
    const doc = readFileSync(r.file, "utf8");
    // 与 `criteriaAndBoundaryCounts` 同源：判据 2 / 边界 2
    assert.match(doc, /判据 2 条 \/ 边界 2 条/, "results.md 必须并列展示判据与边界计数");
    // 只是展示：边界非空不得改变判据「已验」判定（fast_track ④ 语义未动）
    assert.equal(allCriteriaVerified(loadGoal(findGoalFile(root, id)).body), false, "无 ✅已验 标记 ⇒ 仍未验，计数不参与");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-686 判据 6：存量目标无 `## 执行边界` ⇒ results.md 计数为「边界 0 条」，不报错", () => {
  const root = makeRoot();
  try {
    const id = readyGoal(root, "存量结果面", ["接口返回 200"]);
    setGoalDirective(root, id, "按判据实现", "agent:test");
    const r = refreshGoalResults(root, id, { actor: "agent:test" });
    assert.equal(r.written, true);
    const doc = readFileSync(r.file, "utf8");
    assert.match(doc, /判据 1 条 \/ 边界 0 条/, "存量目标边界计数为 0，且不发生任何错误");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
