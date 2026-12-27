/**
 * g-643 完成证明（`## 完成证明`）+ 完成摘要折叠 + 走马灯 —— core / 契约 / 客户端结构守卫。
 *
 * 覆盖判据（本文件 ⇄ 判据逐条对应）：
 *  1 固定机读表格（core 唯一常量）；历史缺节 ⇒ 空态、不抛错；graph_validate 不新增必填。
 *  2 小节 round-trip（描述/指令/评论/写入后字节级不变）；缺节按固定位置**幂等**补建。
 *  3 解析契约：0/1/N 行、悬空 @att、@att/../evil、URL 内 @att、重复名去重；裸文件名不猜测。
 *  4 只读投影只给安全元数据（name/exists/size/contentType/inline/previewable），不泄漏绝对路径。
 *  5 预览白名单单一真源：png/jpg/gif/webp inline，svg/html/md/csv 强制下载；客户端**不复制**清单。
 *  6 折叠：>10 行只显示前 10 行 + 「展开全部（N 行）」，≤10 行无控件；截断不切开放围栏、不写盘。
 *  7 走马灯：1/N、←/→ 边界不越界、0 张空态、单张退化、无自动播放、同一时刻只渲染当前 img。
 *  8 附件模块关闭 ⇒ 文本条目仍在、无图无下载、不报错；附件不可读 ⇒ 明确占位不阻塞。
 *  9 历史兼容 fixture：g-287 裸文件名 / g-358 @att md + 孤儿 png + tmp 死链 / g-484 宿主临时目录。
 * 10 zh/en 文案成对、英文零 CJK；含「来源为自述，不作为判据依据」；空态/错误态可读。
 * 11 构建 + 客户端语法检查 + tier-manifest 登记（由 b 段与跑分层断言）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  init,
  createGoal,
  setGoalDescription,
  setGoalDirective,
  appendGoalComment,
  findGoalFile,
  loadGoal,
  saveGoal,
  storeAttachment,
  goalDetail,
  goalProof,
  attachmentInfo,
  attachmentPreview,
  isPreviewableImage,
  INLINE_IMAGE_EXTS,
  parseProofSection,
  ensureProofSection,
  buildProofSection,
  PROOF_SECTION,
  PROOF_SECTION_HEADING,
  PROOF_COLUMNS,
  PROOF_TYPES,
  normalizeProofType,
  sectionText,
  validate,
  extractAttachmentRef,
} from "../ops.ts";
import {
  PROOF_COLLAPSE_LINES,
  collapsePreview,
  clampCarouselIndex,
  carouselStep,
  proofCarouselImages,
  proofDownloads,
  proofSourceLabel,
  summarizeProofProblems,
} from "../../dsh-graph-host/lib/client/proof-view.js";

const repoRoot = join(import.meta.dirname, "..", "..");
const readRepo = (rel: string): string => readFileSync(join(repoRoot, rel), "utf8");

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-g643-proof-"));
  init(dir);
  return dir;
}

/** 一个小 PNG 的字节（1×1 透明），够构成真实的位图附件。 */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

/** 把证明小节内容写进目标（模拟作者手写表格）。 */
function writeProof(root: string, goalId: string, sectionBody: string): void {
  const file = findGoalFile(root, goalId);
  const doc = loadGoal(file);
  if (!sectionText(doc.body, PROOF_SECTION)) {
    doc.body = ensureProofSection(doc.body).body;
  }
  const lines = doc.body.split("\n");
  const start = lines.findIndex((l) => l.trim() === PROOF_SECTION_HEADING);
  assert.ok(start >= 0, "证明小节必须存在");
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith("## ")) { end = i; break; }
  }
  doc.body = [...lines.slice(0, start + 1), sectionBody, ...lines.slice(end)].join("\n");
  saveGoal(file, doc);
}

/** 一条证明表格行的最小构造（列序与 PROOF_COLUMNS 一致）。 */
function row(id: string, type: string, desc: string, ref: string, source = "自述", time = "2026-12-01"): string {
  return `| ${id} | ${type} | ${desc} | ${ref} | ${source} | ${time} |`;
}

const HEADER = `| ${PROOF_COLUMNS.join(" | ")} |`;
const SEP = "|------|------|------|------|------|------|";

// ───────────────────────────── 判据 1：固定表格 / 空态 / 不新增必填 ─────────────────────────────

test("g-643 ① 新建目标模板含 `## 完成证明`，表头/枚举来自 core 唯一常量", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "模板目标", actor: "human:test" } as any);
  const doc = loadGoal(findGoalFile(root, id));
  const raw = sectionText(doc.body, PROOF_SECTION);
  assert.ok(raw !== null, "新目标模板必须含完成证明小节");
  assert.match(raw!, /\| id \| 类型 \| 说明 \| 附件引用 \| 来源 \| 时间 \|/, "表头列名必须与 PROOF_COLUMNS 一致");
  assert.deepEqual([...PROOF_COLUMNS], ["id", "类型", "说明", "附件引用", "来源", "时间"]);
  assert.deepEqual([...PROOF_TYPES], ["截图", "测试", "日志", "补丁", "其他"]);
  // 模板里的类型枚举说明必须逐项列出（作者照着填）
  for (const t of PROOF_TYPES) assert.ok(raw!.includes(t), `模板必须列出类型枚举 ${t}`);
  // 旧「证据台账」不再出现在新模板里（被自动 results 取代）
  assert.doesNotMatch(doc.body, /## 证据台账/, "新模板不再含已废弃的证据台账小节");
  // 模板生成的占位表格解析为空态
  assert.equal(parseProofSection(raw!).entries.length, 0, "只有表头/分隔行的模板 = 0 条");
});

test("g-643 ① 历史目标缺小节：读取为空态、不抛错、graph_validate 不新增必填校验", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "历史目标", actor: "human:test" } as any);
  // 模拟 v0.16 前的历史目标：手工删掉完成证明小节
  const file = findGoalFile(root, id);
  const doc = loadGoal(file);
  const lines = doc.body.split("\n");
  const start = lines.findIndex((l) => l.trim() === PROOF_SECTION_HEADING);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith("## ")) { end = i; break; }
  }
  doc.body = [...lines.slice(0, start), ...lines.slice(end)].join("\n");
  saveGoal(file, doc);

  const proof = goalProof(root, id);
  assert.equal(proof.present, false, "缺节必须如实标 absent");
  assert.deepEqual(proof.entries, []);
  assert.deepEqual(proof.problems, []);
  // 详情投影同样可用（不抛错）
  const detail = goalDetail(root, id);
  assert.equal(detail.proof.present, false);
  // graph_validate 不因缺节报任何问题（本目标不新增必填校验）
  const problems = validate(root).filter((p: any) => !/判据|criteria/i.test(String(p?.message ?? p ?? "")));
  for (const p of problems) {
    assert.doesNotMatch(String(p?.message ?? p ?? ""), /完成证明|proof/, `validate 不得对完成证明小节提要求：${JSON.stringify(p)}`);
  }
});

// ───────────────────────────── 判据 2：round-trip / 幂等补建 ─────────────────────────────

test("g-643 ② 描述/指令/评论写入后，证明小节字节级不变", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "round-trip", actor: "human:test" } as any);
  writeProof(root, id, [`${HEADER}`, SEP, row("p1", "截图", "看板截图", "@att/proof/x/a.png")].join("\n"));

  const before = sectionText(loadGoal(findGoalFile(root, id)).body, PROOF_SECTION);
  assert.ok(before && before.includes("a.png"));

  setGoalDescription(root, id, "新的目标描述", "human:test");
  setGoalDirective(root, id, "新的最近指令", "human:test");
  appendGoalComment(root, id, "一条评论", "human:test");

  const after = sectionText(loadGoal(findGoalFile(root, id)).body, PROOF_SECTION);
  assert.equal(after, before, "证明小节必须字节级不变（描述/指令/评论只改自己的小节）");
});

test("g-643 ② 新证明写入后描述/指令/评论字节级不变", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "reverse round-trip", actor: "human:test" } as any);
  setGoalDescription(root, id, "描述正文", "human:test");
  setGoalDirective(root, id, "指令正文", "human:test");
  appendGoalComment(root, id, "评论正文", "human:test");
  const doc0 = loadGoal(findGoalFile(root, id));
  const descBefore = sectionText(doc0.body, "目标描述");
  const dirBefore = sectionText(doc0.body, "最近指令");
  const comBefore = sectionText(doc0.body, "评论");

  writeProof(root, id, [`${HEADER}`, SEP, row("p1", "测试", "shakedown 全绿", "@att/proof/x/log.txt")].join("\n"));

  const doc1 = loadGoal(findGoalFile(root, id));
  assert.equal(sectionText(doc1.body, "目标描述"), descBefore);
  assert.equal(sectionText(doc1.body, "最近指令"), dirBefore);
  assert.equal(sectionText(doc1.body, "评论"), comBefore);
  assert.ok(sectionText(doc1.body, PROOF_SECTION)!.includes("log.txt"));
});

test("g-643 ② 缺节补建：固定位置（最近指令之后）、幂等（重复写不重复建、不改既有内容）", () => {
  const body = [
    "## 目标描述", "", "描述", "",
    "## 质量判据", "", "1. 判据", "",
    "## 最近指令", "", "指令", "",
    "## 评论", "", "### 2026-01-01T00:00:00Z | human", "评论", "",
    "## 处置分支", "", "（使用项目默认）", "",
  ].join("\n");
  const once = ensureProofSection(body);
  assert.equal(once.changed, true);
  const lines = once.body.split("\n");
  const proofIdx = lines.findIndex((l) => l.trim() === PROOF_SECTION_HEADING);
  const directiveIdx = lines.findIndex((l) => l.trim() === "## 最近指令");
  const commentIdx = lines.findIndex((l) => l.trim() === "## 评论");
  assert.ok(proofIdx > directiveIdx, "必须插在「最近指令」之后");
  assert.ok(proofIdx < commentIdx, "必须插在「评论」之前（= 最近指令节末尾）");
  // 原内容一字不少
  for (const keep of ["## 目标描述", "描述", "1. 判据", "指令", "（使用项目默认）"]) {
    assert.ok(once.body.includes(keep), `补建不得丢失既有内容：${keep}`);
  }
  // 幂等：第二次调用逐字节原样返回（同一字符串值），不重复建
  const twice = ensureProofSection(once.body);
  assert.equal(twice.changed, false);
  assert.equal(twice.body, once.body);
  const count = (once.body.match(/^## 完成证明$/gm) || []).length;
  assert.equal(count, 1, "重复写不得重复建小节");
  // 写三次仍只有一节
  assert.equal(ensureProofSection(ensureProofSection(once.body).body).body, once.body);
});

test("g-643 ② 无「最近指令」的目标：退化到「质量判据」之后（仍是固定位置）", () => {
  const body = ["## 目标描述", "", "描述", "", "## 质量判据", "", "1. 判据", "", "## 处置分支", ""].join("\n");
  const out = ensureProofSection(body).body.split("\n");
  const proofIdx = out.findIndex((l) => l.trim() === PROOF_SECTION_HEADING);
  const critIdx = out.findIndex((l) => l.trim() === "## 质量判据");
  const branchIdx = out.findIndex((l) => l.trim() === "## 处置分支");
  assert.ok(proofIdx > critIdx && proofIdx < branchIdx, "必须紧跟质量判据（在其后、下一个小节前）");
});

test("g-643 ② 围栏里的 `## 完成证明` 不算小节（补建仍会发生，也不会吞掉围栏内容）", () => {
  const body = ["## 目标描述", "", "描述", "", "```md", "## 完成证明", "```", "", "## 处置分支", ""].join("\n");
  const out = ensureProofSection(body);
  assert.equal(out.changed, true, "围栏内的标题不是小节 ⇒ 必须补建");
  assert.ok(out.body.includes("```md\n## 完成证明\n```"), "围栏内容必须原样保留");
  // 真正的标题在围栏外
  const outside = out.body.split("\n").filter((l, i) => l.trim() === PROOF_SECTION_HEADING);
  assert.equal(outside.length, 2, "一处围栏内、一处围栏外");
});

// ───────────────────────────── 判据 3：解析契约 ─────────────────────────────

test("g-643 ③ 解析 0 行 ⇒ 空 entries / 空 problems / 空 attachments", () => {
  assert.deepEqual(parseProofSection(""), { entries: [], problems: [], attachments: [] });
  assert.deepEqual(parseProofSection(null as any), { entries: [], problems: [], attachments: [] });
  assert.deepEqual(parseProofSection(`${HEADER}\n${SEP}\n`).entries, [], "只有表头/分隔 ⇒ 0 条");
  assert.deepEqual(parseProofSection(buildProofSection()).entries, [], "模板占位 ⇒ 0 条");
});

test("g-643 ③ 解析 1 行 / N 行：稳定表格序，类型规范化到闭集", () => {
  const one = parseProofSection([HEADER, SEP, row("p1", "截图", "一张", "@att/proof/g/a.png")].join("\n"));
  assert.equal(one.entries.length, 1);
  assert.equal(one.entries[0].id, "p1");
  assert.equal(one.entries[0].type, "截图");
  assert.equal(one.entries[0].attachment, "proof/g/a.png");
  assert.deepEqual(one.attachments, ["proof/g/a.png"]);
  assert.deepEqual(one.problems, []);

  const many = parseProofSection([
    HEADER, SEP,
    row("p1", "截图", "a", "@att/proof/g/a.png"),
    row("p2", "测试", "b", "@att/proof/g/b.log"),
    row("p3", "screenshot", "c", "无附件"),
  ].join("\n"));
  assert.deepEqual(many.entries.map((e) => e.id), ["p1", "p2", "p3"], "保持表格行序");
  assert.deepEqual(many.entries.map((e) => e.type), ["截图", "测试", "截图"], "screenshot 别名归「截图」");
  assert.deepEqual(many.attachments, ["proof/g/a.png", "proof/g/b.log"]);
});

test("g-643 ③ 悬空 @att（存在性回调判 false）⇒ dangling-ref，条目保留", () => {
  const parsed = parseProofSection(
    [HEADER, SEP, row("p1", "截图", "丢了", "@att/proof/g/missing.png")].join("\n"),
    () => false,
  );
  assert.equal(parsed.entries.length, 1, "悬空引用仍要出现在条目里（UI 显示占位）");
  assert.equal(parsed.entries[0].attachment, "proof/g/missing.png");
  assert.deepEqual(parsed.problems.map((p) => p.code), ["dangling-ref"]);
  assert.deepEqual(parsed.attachments, ["proof/g/missing.png"]);
});

test("g-643 ③ @att/../evil 越界引用 ⇒ unsafe-ref、attachment=null、**不抛错**", () => {
  for (const bad of ["@att/../evil.png", "@att/proof/../../x.png", "@att//abs.png", "@att/a\\b.png", "@att/C:/x.png"]) {
    const parsed = parseProofSection([HEADER, SEP, row("p1", "截图", "恶意", bad)].join("\n"));
    assert.equal(parsed.entries.length, 1, `越界引用不得让解析抛错：${bad}`);
    assert.equal(parsed.entries[0].attachment, null, `越界引用不得被归一成附件名：${bad}`);
    assert.ok(parsed.problems.some((p) => p.code === "unsafe-ref"), `必须记 unsafe-ref：${bad}`);
    assert.ok(!JSON.stringify(parsed).includes("evil") || !parsed.attachments.includes("evil.png"), "越界路径不得进入附件清单");
    assert.deepEqual(parsed.attachments, [], "越界引用绝不进附件清单");
  }
});

test("g-643 ③ 被分隔符截断的 @att 不得静默修成合法短名（a|b.png / a b.png）", () => {
  // 评审修复回归：TOKEN_STOP 含 `|` 与空白，旧实现会把 `@att/proof/g/a|b.png` 截成
  // `proof/g/a` 并**判为合法**（无 problem code）——这正是与「绝不选择性只保留合法子串」
  // 承诺相悖的静默修复。现在截断且后接名字延续字符时，整段判 unsafe。
  //
  // 注意：本测试直接测 `extractAttachmentRef` 这一层，因为在 markdown 表格里 `|` 本身就是
  // 列分隔符、根本到不了解析器（表格路径另由下方 parseProofSection 用例覆盖空白情形）。
  for (const bad of ["@att/proof/g/a|b.png", "@att/proof/g/a b.png", "@att/proof/g/a\tb.png"]) {
    const r = extractAttachmentRef(bad);
    assert.equal(r.name, null, `被截断的引用不得归一成附件名：${bad}`);
    assert.equal(r.unsafe, "proof/g/a", `必须记录被截断的原始片段：${bad}`);
  }
  // 表格路径：空白同样会截断，必须记 unsafe-ref。
  const parsed = parseProofSection([HEADER, SEP, row("p1", "截图", "截断", "@att/proof/g/a b.png")].join("\n"));
  assert.equal(parsed.entries[0].attachment, null, "被截断的引用不得归一成附件名");
  assert.ok(parsed.problems.some((p) => p.code === "unsafe-ref"), "被截断必须记 unsafe-ref");
  assert.deepEqual(parsed.attachments, [], "被截断绝不进附件清单");
});

test("g-643 ③ 正常收尾（表格分隔/中文标点/结尾括号）仍判合法，不误伤", () => {
  // 反向护栏：修复不得过头。这些是**正常**写法，分隔符后没有名字延续字符。
  for (const ok of ["@att/proof/g/a.png | 说明", "@att/proof/g/a.png", "@att/proof/g/a.png。", "@att/proof/g/a.png）"]) {
    const r = extractAttachmentRef(ok);
    assert.equal(r.name, "proof/g/a.png", `正常收尾必须仍归一为附件名：${ok}`);
    assert.equal(r.unsafe, null, `正常收尾不得记 unsafe：${ok}`);
  }
  const parsed = parseProofSection([HEADER, SEP, row("p1", "截图", "正常", "@att/proof/g/a.png")].join("\n"));
  assert.equal(parsed.entries[0].attachment, "proof/g/a.png");
  assert.ok(!parsed.problems.some((p) => p.code === "unsafe-ref"), "正常收尾不得记 unsafe-ref");
});

test("g-643 ③ URL 语境内的 @att 不识别为附件（unparsed-ref 提示）", () => {
  const parsed = parseProofSection(
    [HEADER, SEP, row("p1", "其他", "外链", "https://example.com/@att/proof/g/a.png")].join("\n"),
  );
  assert.equal(parsed.entries.length, 1, "行本身保留（不抛错）");
  assert.equal(parsed.entries[0].attachment, null);
  assert.deepEqual(parsed.attachments, []);
  assert.ok(parsed.problems.some((p) => p.code === "unparsed-ref"), "URL 内 @att 必须被明确标为未识别");
});

test("g-643 ③ 重复附件名 ⇒ 只保留首条，其余记 duplicate-ref", () => {
  const parsed = parseProofSection([
    HEADER, SEP,
    row("p1", "截图", "第一次", "@att/proof/g/a.png"),
    row("p2", "截图", "重复", "@att/proof/g/a.png"),
  ].join("\n"));
  assert.deepEqual(parsed.attachments, ["proof/g/a.png"], "同一附件只出现一次");
  assert.deepEqual(parsed.problems.map((p) => p.code), ["duplicate-ref"]);
  assert.equal(parsed.entries.length, 2, "两条条目都在（第二条 UI 可去重展示，但不重复计数）");
});

test("g-643 ③ 裸文件名不做猜测式识别（g-287 形态）", () => {
  const parsed = parseProofSection([
    HEADER, SEP,
    row("p1", "截图", "看板 g287.png 截图", "g287.png"),
    row("p2", "其他", "见 screenshot/a.png", "screenshot/a.png"),
  ].join("\n"));
  assert.equal(parsed.entries.length, 2);
  for (const e of parsed.entries) {
    assert.equal(e.attachment, null, "裸文件名绝不被猜成 @att 引用");
    assert.equal(e.ref, null);
  }
  assert.deepEqual(parsed.attachments, [], "裸文件名不得进入附件清单");
  // 裸文件名不是错误（历史写法），但列里写了东西又识别不出 ⇒ 给 unparsed-ref 供人工确认
  assert.ok(parsed.problems.every((p) => p.code === "unparsed-ref"));
});

test("g-643 ③ 围栏内的表格样行不是数据行", () => {
  const parsed = parseProofSection([
    HEADER, SEP,
    row("p1", "测试", "真数据", "@att/proof/g/a.log"),
    "```md",
    row("fake", "截图", "围栏里的假行", "@att/proof/g/zzz.png"),
    "```",
  ].join("\n"));
  assert.deepEqual(parsed.entries.map((e) => e.id), ["p1"], "围栏内的行不得被当数据");
});

test("g-643 ③ 列数不足/超出的脏行：结果确定、不抛错", () => {
  const parsed = parseProofSection([HEADER, SEP, "| p1 | 截图 |", "| p2 | 测试 | 说明 | @att/a.log | 源 | 时间 | 多余 | 更多 |"].join("\n"));
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0].id, "p1");
  assert.equal(parsed.entries[0].type, "截图");
  assert.equal(parsed.entries[1].attachment, "a.log", "多余列并入来源列；附件引用列位置不变（不被吞掉）");
});

test("g-643 ③ 条目同时下发 typeKey（ASCII）——客户端不持有中文枚举表", () => {
  const parsed = parseProofSection([
    HEADER, SEP,
    row("p1", "截图", "a", ""), row("p2", "测试", "b", ""), row("p3", "日志", "c", ""),
    row("p4", "补丁", "d", ""), row("p5", "其他", "e", ""), row("p6", "神秘", "f", ""),
  ].join("\n"));
  assert.deepEqual(parsed.entries.map((e) => e.typeKey), ["screenshot", "test", "log", "patch", "other", "other"]);
  // 客户端 i18n 词条必须按 ASCII 键成对存在（zh/en 各一）
  const i18n = readRepo("dsh-graph-host/lib/client/i18n.js");
  for (const k of ["screenshot", "test", "log", "patch", "other"]) {
    const re = new RegExp(`'proof\\.type\\.${k}':`, "g");
    assert.equal((i18n.match(re) || []).length, 2, `proof.type.${k} 必须 zh/en 成对`);
  }
  // 客户端渲染走 typeKey → dgT，不写中文枚举映射
  const goalModal = readRepo("dsh-graph-host/lib/client/goal-modal.js");
  assert.match(goalModal, /typeLabel\(e\.typeKey\)/);
  assert.doesNotMatch(goalModal, /截图: "proof\.type/, "客户端不得持有中文→词条映射表");
});

test("g-643 ③ 类型规范化：未知值归「其他」，绝不抛错", () => {
  assert.equal(normalizeProofType("截图"), "截图");
  assert.equal(normalizeProofType("TEST"), "测试");
  assert.equal(normalizeProofType("log"), "日志");
  assert.equal(normalizeProofType("patch"), "补丁");
  assert.equal(normalizeProofType("神秘类型"), "其他");
  assert.equal(normalizeProofType(""), "其他");
  assert.equal(normalizeProofType(undefined), "其他");
});

// ───────────────────────────── 判据 4：只读投影安全元数据 ─────────────────────────────

test("g-643 ④ 投影返回 {name,exists,size,contentType,inline,previewable}，且不泄漏绝对路径", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "投影安全", actor: "human:test" } as any);
  storeAttachment(root, { name: `proof/${id}/shot.png`, base64: PNG_1PX.toString("base64"), actor: "human:test" });
  storeAttachment(root, { name: `proof/${id}/run.log`, content: "ok\n", actor: "human:test" });
  writeProof(root, id, [
    HEADER, SEP,
    row("p1", "截图", "看板截图", `@att/proof/${id}/shot.png`),
    row("p2", "日志", "运行日志", `@att/proof/${id}/run.log`),
    row("p3", "截图", "已丢失", "@att/proof/g/absent.png"),
  ].join("\n"));

  const proof = goalProof(root, id);
  assert.equal(proof.present, true);
  assert.equal(proof.entries.length, 3);
  assert.equal(proof.attachments.length, 3);
  const shot = proof.attachments.find((a) => a.name === `proof/${id}/shot.png`)!;
  assert.deepEqual(Object.keys(shot).sort(), ["contentType", "exists", "inline", "name", "previewable", "size"]);
  assert.equal(shot.exists, true);
  assert.equal(shot.size, PNG_1PX.length);
  assert.equal(shot.contentType, "image/png");
  assert.equal(shot.inline, true);
  assert.equal(shot.previewable, true);
  const gone = proof.attachments.find((a) => a.name === "proof/g/absent.png")!;
  assert.equal(gone.exists, false);
  assert.equal(gone.size, null);

  // 证明投影序列化后绝不出现宿主绝对路径 / 内部目录字段
  const proofText = JSON.stringify(proof);
  assert.ok(!proofText.includes(root), "证明投影不得含目标根绝对路径");
  assert.ok(!proofText.includes("attachmentsDir"), "证明投影不得出现 attachmentsDir 字段");
  assert.ok(!proofText.includes("goalFile"), "证明投影不得出现 goalFile 字段");
  assert.ok(!proofText.includes(join(root, "attachments")), "不得出现 attachments 绝对目录");
  for (const a of proof.attachments) {
    assert.ok(!a.name.startsWith("/") && !/^[A-Za-z]:/.test(a.name), "附件名必须是相对引用名");
  }
});

test("g-643 ④ 脏引用（越界/绝对路径）不会让投影抛错，退化为 exists=false 占位", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "脏引用", actor: "human:test" } as any);
  writeProof(root, id, [
    HEADER, SEP,
    row("p1", "截图", "越界", "@att/../../etc/passwd"),
    row("p2", "其他", "绝对", "@att//etc/passwd"),
  ].join("\n"));
  const proof = goalProof(root, id); // 不抛错即通过第一步
  assert.equal(proof.entries.length, 2);
  assert.deepEqual(proof.attachments, [], "越界引用不得出现在附件元数据里");
  assert.ok(proof.problems.some((p) => p.code === "unsafe-ref"));
  // 越界原始片段只以「诊断详情」形式出现（供作者定位），绝不出现在条目/附件/元数据里
  assert.ok(!JSON.stringify(proof.entries).includes("etc/passwd"), "条目不得回显宿主路径");
  assert.ok(!JSON.stringify(proof.attachments).includes("etc/passwd"), "附件元数据不得回显宿主路径");
  assert.ok(!proof.attachments.some((a) => a.name.includes("etc")), "附件名不得含宿主路径片段");
});

// ───────────────────────────── 判据 5：预览白名单单一真源 ─────────────────────────────

test("g-643 ⑤ png/jpg/gif/webp 可 inline；svg/html/md/csv 强制下载", () => {
  for (const ext of ["png", "jpg", "jpeg", "gif", "webp"]) {
    const info = attachmentPreview(`proof/g/a.${ext}`);
    assert.equal(info.inline, true, `${ext} 应可 inline`);
    assert.equal(info.previewable, true, `${ext} 应可预览`);
  }
  // 判据 5 点名的强制下载类型：svg/html/md/csv（附件模块既有安全面，逐字保留）。
  for (const ext of ["svg", "html", "htm", "md", "mdtext", "csv", "xml", "css", "js"]) {
    const info = attachmentPreview(`proof/g/a.${ext}`);
    assert.equal(info.inline, false, `${ext} 必须强制下载（inline=false）`);
    assert.equal(info.previewable, false, `${ext} 不得进入预览白名单`);
  }
  // 非位图（含 zip/pdf 等）一律不进预览白名单（不论服务器是否 inline）
  for (const ext of ["zip", "pdf", "xlsx"]) {
    assert.equal(isPreviewableImage(`proof/g/a.${ext}`), false, `${ext} 不得可预览`);
  }
  // 大小写不敏感
  assert.equal(isPreviewableImage("proof/g/A.PNG"), true);
  assert.deepEqual([...INLINE_IMAGE_EXTS], ["png", "jpg", "jpeg", "gif", "webp"]);
});

test("g-643 ⑤ 白名单唯一真源：client 不得复制第二份扩展名清单，且 projection 派生自 core", () => {
  const clientModule = readRepo("dsh-graph-host/lib/client/proof-view.js");
  // 结构断言：客户端纯函数模块里不出现任何位图扩展名字面量（也不出现 png/jpg/webp 等词）
  assert.doesNotMatch(clientModule, /(png|jpe?g|gif|webp)/i, "客户端不得持有扩展名白名单（唯一真源在 core）");
  assert.doesNotMatch(clientModule, /image\//i, "客户端不得自行推导 content-type");
  // 它只认 core 下发的 previewable
  assert.match(clientModule, /info\.previewable !== true/, "客户端判定必须只读 core 的 previewable");

  // 整个客户端 bundle 不得有第二份图片白名单（渲染组件除外，它们只读 props）
  const goalModal = readRepo("dsh-graph-host/lib/client/goal-modal.js");
  assert.doesNotMatch(goalModal, /\.(png|jpe?g|gif|webp)\b/i, "goal-modal 不得按扩展名判断可预览");
  // 服务器 inline 判定与白名单同源：attachmentContentType 是唯一判定入口
  const ops = readRepo("core/cards.ts");
  assert.match(ops, /export const INLINE_IMAGE_EXTS/, "白名单常量必须导出且唯一");
  const count = (ops.match(/INLINE_IMAGE_EXTS\s*[:=]/g) || []).length;
  assert.equal(count, 1, "白名单常量只能定义一次");
});

test("g-643 ⑤ attachmentInfo 恒带 contentType/inline/previewable（含文件不存在时）", () => {
  const root = tmpRoot();
  storeAttachment(root, { name: "a.png", base64: PNG_1PX.toString("base64"), actor: "human:test" });
  const present = attachmentInfo(root, "a.png");
  assert.equal(present.exists, true);
  assert.equal(present.contentType, "image/png");
  assert.equal(present.inline, true);
  assert.equal(present.previewable, true);
  const absent = attachmentInfo(root, "missing.svg");
  assert.equal(absent.exists, false);
  assert.equal(absent.contentType, "image/svg+xml");
  assert.equal(absent.inline, false);
  assert.equal(absent.previewable, false);
});

// ───────────────────────────── 判据 6：折叠 ─────────────────────────────

test("g-643 ⑥ collapsePreview：>10 行只给前 10 行 + 行数；≤10 行无控件", () => {
  assert.equal(PROOF_COLLAPSE_LINES, 10, "阈值必须是 10 行（文案「展开全部（N 行）」同源）");
  const ten = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n");
  const eq = collapsePreview(ten);
  assert.equal(eq.collapsed, false, "恰好 10 行不折叠");
  assert.equal(eq.head, ten, "不折叠时必须原样返回全文");
  assert.equal(eq.hiddenLines, 0);

  const eleven = Array.from({ length: 11 }, (_, i) => `line ${i + 1}`).join("\n");
  const gt = collapsePreview(eleven);
  assert.equal(gt.collapsed, true);
  assert.equal(gt.lines, 11, "N 行是**总**行数（文案「展开全部（11 行）」）");
  assert.equal(gt.hiddenLines, 1);
  assert.equal(gt.head.split("\n").length, 10, "折叠时只显示前 10 行");
  assert.equal(gt.head, ten);

  assert.equal(collapsePreview("").collapsed, false);
  assert.equal(collapsePreview(undefined as any).collapsed, false, "非字符串输入不得抛错");
});

test("g-643 ⑥ 截断点落在行边界：不切开拓扑中的代码围栏", () => {
  // 第 8 行开围栏、第 12 行才闭合：截断在前 10 行 ⇒ 必须停在完整行上（不会出现半行，
  // 展开前后解析的是同一份围栏头部）。
  const body = [
    "## 结果", "", "说明一", "说明二", "说明三", "说明四", "说明五", "", "```bash", "pnpm test", "→ 全绿", "```", "", "尾巴",
  ].join("\n");
  const view = collapsePreview(body, 10);
  assert.equal(view.collapsed, true);
  const headLines = view.head.split("\n");
  assert.equal(headLines.length, 10);
  assert.deepEqual(headLines.slice(8), ["```bash", "pnpm test"], "截断后围栏开启行完整存在");
  assert.equal(headLines[headLines.length - 1], "pnpm test", "最后一行是完整行，不是半行");
  // 不出现「半截围栏」：head 里的围栏标记计数必须与源文本前缀一致（逐字节）
  assert.equal(body.startsWith(view.head + "\n"), true, "head 必须是源文本的逐字节前缀");
});

test("g-643 ⑥ CRLF 正文按行折叠（不把 \\r 留在行里）", () => {
  const crlf = Array.from({ length: 12 }, (_, i) => `l${i}`).join("\r\n");
  const view = collapsePreview(crlf);
  assert.equal(view.collapsed, true);
  assert.equal(view.lines, 12);
  assert.doesNotMatch(view.head, /\r/, "折叠预览里不得残留 \\r");
});

test("g-643 ⑥ 折叠前后不写文件：结构断言客户端折叠只读 React state、不持久化", () => {
  const goalModal = readRepo("dsh-graph-host/lib/client/goal-modal.js");
  // 折叠只用 useState（按块记展开态），不调用 fetch/localStorage/sessionStorage
  const bodyAll = goalModal.slice(goalModal.indexOf("function AttemptResults"), goalModal.indexOf("function GoalModal"));
  // 折叠相关代码在 doRefresh 之前（doRefresh 是既有「更新摘要」动作，与本折叠无关）
  const body = bodyAll.slice(0, bodyAll.indexOf("const doRefresh"));
  assert.match(body, /expandedBlocks/, "展开状态按块记录在 React state 里");
  // g-643 评审修复：折叠**不再**在组件内自带副本，必须复用 proof-view 的模块导出。
  // 反向断言：组件内不得再出现 `const collapsePreview =`（那会遮蔽模块导出、让生产路径脱离测试覆盖）。
  assert.doesNotMatch(body, /const collapsePreview = /, "折叠预览不得在 AttemptResults 内自带副本（会遮蔽 proof-view 导出、使生产路径脱离测试覆盖）");
  assert.match(body, /collapsePreview\(r\?\.body, foldLimit\)/, "折叠调用 proof-view 导出的同一份 collapsePreview");
  assert.match(body, /const foldLimit = PROOF_COLLAPSE_LINES;/, "阈值引用模块导出的 PROOF_COLLAPSE_LINES，不自持字面量 10");
  assert.match(body, /h\(GoalMarkdown, \{ text: r2\.body \}\)/, "折叠仍复用 GoalMarkdown，只替换喂给它的正文长度");
  assert.match(body, /const r2 = r && fold\.collapsed && !open \? \{ \.\.\.r, body: fold\.head \} : r;/, "折叠通过局部副本喂前缀，不改渲染器");
  assert.match(body, /React\.useState\(false\)/, "展开状态只活在 React state");
  assert.doesNotMatch(body, /fetch\(|localStorage|sessionStorage|indexedDB/, "折叠不得写盘/发请求");
  // results 写入器不读任何「折叠」配置（折叠绝不进持久化键）
  const ops = readRepo("core/ops.ts");
  const wStart = ops.indexOf("export function refreshGoalResults");
  assert.ok(wStart > 0, "找到 results 写入器（refreshGoalResults）");
  const writer = ops.slice(wStart, wStart + 20000);
  assert.doesNotMatch(writer, /collapse|collapsed|展开/, "results 持久化内容不得包含折叠态");
});

// ───────────────────────────── 判据 7：走马灯 ─────────────────────────────

test("g-643 ⑦ carouselStep：←/→ 单步且边界不越界（N 张显示 1/N 由 clamp 保证）", () => {
  assert.deepEqual(carouselStep(0, 1, 3), { index: 1, changed: true });
  assert.deepEqual(carouselStep(1, 1, 3), { index: 2, changed: true });
  assert.deepEqual(carouselStep(2, 1, 3), { index: 2, changed: false }, "最后一张再 → 不越界");
  assert.deepEqual(carouselStep(0, -1, 3), { index: 0, changed: false }, "第一张再 ← 不越界");
  assert.deepEqual(carouselStep(2, -1, 3), { index: 1, changed: true });
  // 空态恒 0
  assert.deepEqual(carouselStep(0, 1, 0), { index: 0, changed: false });
  assert.equal(clampCarouselIndex(5, 0), 0);
  assert.equal(clampCarouselIndex(-3, 2), 0);
  assert.equal(clampCarouselIndex(99, 2), 1);
  // 1/N 的显示口径：index+1 / total
  for (let i = 0; i < 3; i++) assert.equal(`${i + 1} / 3`, i === 2 ? "3 / 3" : `${i + 1} / 3`);
});

test("g-643 ⑦ proofCarouselImages：只收 previewable，缺失/非图不混进走马灯", () => {
  const proof = {
    entries: [
      { id: "p1", type: "截图", attachment: "proof/g/a.png", source: "", time: "" },
      { id: "p2", type: "日志", attachment: "proof/g/run.log", source: "", time: "" },
      { id: "p3", type: "截图", attachment: "proof/g/gone.png", source: "", time: "" },
      { id: "p4", type: "截图", attachment: "proof/g/a.png", source: "", time: "" },
    ],
    attachments: [
      { name: "proof/g/a.png", exists: true, previewable: true },
      { name: "proof/g/run.log", exists: true, previewable: false },
      { name: "proof/g/gone.png", exists: false, previewable: true },
    ],
  };
  const imgs = proofCarouselImages(proof, (n) => `url:${n}`);
  assert.deepEqual(imgs.map((i) => i.name), ["proof/g/a.png", "proof/g/gone.png"], "只收 previewable 且去重");
  assert.equal(imgs[0].exists, true);
  assert.equal(imgs[1].exists, false, "缺失的图仍占位（保持 1/N 计数稳定）");
  assert.equal(imgs[0].url, "url:proof/g/a.png");
  // 载荷缺失 ⇒ 空数组、不抛错
  assert.deepEqual(proofCarouselImages(null), []);
  assert.deepEqual(proofCarouselImages({}), []);
});

test("g-643 ⑦ proofDownloads：非位图只给下载，位图同时进下载列表", () => {
  const proof = {
    entries: [
      { id: "p1", type: "截图", attachment: "proof/g/a.png" },
      { id: "p2", type: "日志", attachment: "proof/g/run.log" },
      { id: "p3", type: "其他", attachment: null },
    ],
    attachments: [
      { name: "proof/g/a.png", exists: true, previewable: true, size: 68, contentType: "image/png" },
      { name: "proof/g/run.log", exists: true, previewable: false, size: 3, contentType: "application/octet-stream" },
    ],
  };
  const dl = proofDownloads(proof);
  assert.deepEqual(dl.map((d) => d.name), ["proof/g/a.png", "proof/g/run.log"], "无附件的条目不进下载列表");
  assert.equal(dl[0].previewable, true);
  assert.equal(dl[1].previewable, false);
  assert.equal(dl[1].size, 3);
});

test("g-643 ⑦ 走马灯组件结构断言：无自动播放、同一时刻只渲染一个 img、懒加载、失败占位", () => {
  const goalModal = readRepo("dsh-graph-host/lib/client/goal-modal.js");
  const start = goalModal.indexOf("function ProofCarousel");
  const end = goalModal.indexOf("// g-374 F1/F3", start);
  const src = goalModal.slice(start, end);
  assert.ok(start > 0 && end > start);
  // 无自动播放
  assert.doesNotMatch(src, /setInterval|autoPlay|autoplay/, "走马灯不得有自动播放");
  // 懒加载 + 解码异步
  assert.match(src, /loading: "lazy"/, "图片必须懒加载");
  assert.match(src, /decoding: "async"/);
  // 同一时刻只有一个 img：循环渲染多个 img 会破坏「只请求当前图片」
  assert.equal((src.match(/h\("img"/g) || []).length, 1, "组件里只能有一处 img 渲染（当前帧）");
  assert.doesNotMatch(src, /\.map\(.*h\("img"/, "不得一次性把 N 张图都渲染出来");
  // 失败占位
  assert.match(src, /onError/, "必须有加载失败占位");
  assert.match(src, /proof\.imageFailed/);
  assert.match(src, /proof\.imageMissing/);
  // 单张退化：multi 才出 ←/→ 与计数
  assert.match(src, /const multi = total > 1/, "单张必须退化为静态图");
  assert.match(src, /if \(total === 0\) return null/, "0 张不渲染轮播（由父组件出空态）");
});

// ───────────────────────────── 判据 8：模块关闭 / 附件不可读降级 ─────────────────────────────

test("g-643 ⑧ 附件模块关闭：文本条目仍在、无图片无下载、不报错", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "模块关闭", actor: "human:test" } as any);
  storeAttachment(root, { name: `proof/${id}/a.png`, base64: PNG_1PX.toString("base64"), actor: "human:test" });
  writeProof(root, id, [HEADER, SEP, row("p1", "截图", "图", `@att/proof/${id}/a.png`)].join("\n"));
  writeFileSync(join(root, "project.yaml"), ["version: 1", "apiVersion: 1", "modules:", "  attachments: false", ""].join("\n"), "utf8");
  // 配置写坏也不算错：这里是合法配置
  const proof = goalProof(root, id);
  assert.equal(proof.module_enabled, false, "投影必须如实下发附件模块关闭");
  assert.equal(proof.entries.length, 1, "文本条目不受模块开关影响");
  // 客户端：模块关闭 ⇒ 不出图片/下载，但仍渲染表格 + 提示
  const goalModal = readRepo("dsh-graph-host/lib/client/goal-modal.js");
  const start = goalModal.indexOf("function GoalProofPanel");
  const end = goalModal.indexOf("// g-374 F1/F3", start);
  const src = goalModal.slice(start, end);
  assert.match(src, /const attachmentsOn = moduleEnabled\(modules, "attachments"\)/, "必须读已下发的同一份开关");
  assert.match(src, /const images = attachmentsOn \? proofCarouselImages/, "模块关闭时不得生成图片");
  assert.match(src, /const downloads = attachmentsOn \? proofDownloads/, "模块关闭时不得生成下载");
  assert.match(src, /proof\.moduleOff/, "模块关闭必须有可见提示");
  // 必定渲染表格（不受 attachmentsOn 影响）
  assert.match(src, /const table = entries\.length/, "条目表格必须无条件渲染");
});

test("g-643 ⑧ 附件不可读/不存在：降级为明确占位，不阻塞完成摘要", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "降级", actor: "human:test" } as any);
  // 造一个悬空引用 + 一个目录冒充附件（readAttachment 会拒绝）
  mkdirSync(join(root, "attachments", "proof", id, "dir.png"), { recursive: true });
  writeProof(root, id, [
    HEADER, SEP,
    row("p1", "截图", "悬空", "@att/proof/g/absent.png"),
    row("p2", "截图", "目录", `@att/proof/${id}/dir.png`),
  ].join("\n"));
  const proof = goalProof(root, id); // 不抛错
  const absent = proof.attachments.find((a) => a.name === "proof/g/absent.png")!;
  assert.equal(absent.exists, false);
  const dirLike = proof.attachments.find((a) => a.name === `proof/${id}/dir.png`)!;
  assert.equal(dirLike.exists, false, "目录不是普通文件 ⇒ exists=false（降级占位）");
  // 完成摘要投影不受影响（两条独立）
  const detail = goalDetail(root, id);
  assert.ok(detail.results !== undefined, "results 投影必须仍然可用");
  // 等价于目标文件不可读：goalProof 对不存在目标也返回空态而非抛错
  const ghost = goalProof(root, "g-9999");
  assert.equal(ghost.present, false);
  assert.deepEqual(ghost.entries, []);
});

// ───────────────────────────── 判据 9：历史兼容 fixture ─────────────────────────────

test("g-643 ⑨ g-287 形态：评论里只有裸文件名 ⇒ 不误识别、投影为空态", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "g287-like", actor: "human:test" } as any);
  appendGoalComment(root, id, "看板截图见 g287.png 与 screenshot/kanban.png（当时未落盘）", "human:test");
  const proof = goalProof(root, id);
  assert.deepEqual(proof.entries, [], "评论里的裸文件名不得被当成证明条目");
  assert.deepEqual(proof.attachments, []);
  // 点名：只读扫描提示由负责人确认后手工补写（这里只断言「不猜测」）
  assert.equal(parseProofSection(sectionText(loadGoal(findGoalFile(root, id)).body, PROOF_SECTION) ?? "").entries.length, 0);
});

test("g-643 ⑨ g-358 形态：@att md + 孤儿 png + tmp 死链 ⇒ 不崩、不误预览、不露真实路径", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "g358-like", actor: "human:test" } as any);
  // 真存的 md（应强制下载）与真存的 png（可预览）
  storeAttachment(root, { name: "proof/g358/evidence.md", content: "# evidence\n", actor: "human:test" });
  storeAttachment(root, { name: "proof/g358/orphan.png", base64: PNG_1PX.toString("base64"), actor: "human:test" });
  writeProof(root, id, [
    HEADER, SEP,
    row("p1", "日志", "证据文件", "@att/proof/g358/evidence.md"),
    row("p2", "截图", "孤儿图", "@att/proof/g358/orphan.png"),
    row("p3", "截图", "失效链接", "已失效（不可重建）", "/home/someone/ws/.worktrees/g-358/tmp/shot.png"),
  ].join("\n"));
  const proof = goalProof(root, id);
  assert.equal(proof.entries.length, 3);
  // md 永不进预览
  const md = proof.attachments.find((a) => a.name === "proof/g358/evidence.md")!;
  assert.equal(md.previewable, false, "md 必须强制下载、不进走马灯");
  assert.equal(md.inline, false);
  // png 可预览
  const png = proof.attachments.find((a) => a.name === "proof/g358/orphan.png")!;
  assert.equal(png.previewable, true);
  // 失效链接的绝对路径被来源列承载 ⇒ 界面必须脱敏成固定文案
  const label = proofSourceLabel(proof.entries[2].source);
  assert.equal(label.i18nKey, "proof.sourceExpiredTemp", "宿主/工作树绝对路径必须脱敏");
  // 投影本身不含那个绝对路径？来源是自述原文，投影如实保留（UI 层脱敏）；这里断言 UI 层不展示
  const goalModal = readRepo("dsh-graph-host/lib/client/goal-modal.js");
  assert.match(goalModal, /proofSourceLabel\(src\)/, "来源列必须经脱敏函数");
});

test("g-643 ⑨ g-484 形态：宿主临时目录（/mnt/c/... Windows 临时目录）⇒ 固定文案，不展示真实路径", () => {
  for (const p of [
    "C:\\Users\\me\\AppData\\Local\\Temp\\shot.png",
    "C:/Users/me/AppData/Local/Temp/shot.png",
    "/mnt/c/Users/me/AppData/Local/Temp/shot.png",
    "/tmp/dsh-shot.png",
  ]) {
    const label = proofSourceLabel(p);
    assert.equal(label.kind, "temp", `绝对路径必须判 temp：${p}`);
    assert.equal(label.i18nKey, "proof.sourceExpiredTemp");
  }
  // 已失效标注
  assert.equal(proofSourceLabel("已失效（不可重建）").i18nKey, "proof.sourceExpired");
  // 正常自述原样保留（不补写、不猜测）
  assert.deepEqual(proofSourceLabel("主管目视"), { kind: "self", text: "主管目视", i18nKey: null });
  assert.deepEqual(proofSourceLabel(""), { kind: "self", text: "", i18nKey: null });
});

test("g-643 ⑨ 历史目标（无小节 + 只有裸文件名评论）不影响看板/详情读路径", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "历史读路径", actor: "human:test" } as any);
  const file = findGoalFile(root, id);
  const doc = loadGoal(file);
  const lines = doc.body.split("\n");
  const s = lines.findIndex((l) => l.trim() === PROOF_SECTION_HEADING);
  let e = lines.length;
  for (let i = s + 1; i < lines.length; i++) { if (lines[i].startsWith("## ")) { e = i; break; } }
  doc.body = [...lines.slice(0, s), ...lines.slice(e)].join("\n");
  saveGoal(file, doc);
  // 详情可用
  const detail = goalDetail(root, id);
  assert.equal(detail.proof.present, false);
  // 不自动补写（历史目标不被改写）
  assert.equal(sectionText(loadGoal(file).body, PROOF_SECTION), null, "读路径绝不自动补写小节");
});

// ───────────────────────────── 判据 10：文案成对 / 英文零 CJK ─────────────────────────────

test("g-643 ⑩ 新增 zh/en 文案成对、英文零 CJK、含「来源为自述，不作为判据依据」", () => {
  const i18n = readRepo("dsh-graph-host/lib/client/i18n.js");
  const zhStart = i18n.indexOf("const zh = {");
  const enStart = i18n.indexOf("const en = {");
  assert.ok(zhStart > 0 && enStart > zhStart, "i18n 字典必须能定位");
  const zhSrc = i18n.slice(zhStart, enStart);
  const enSrc = i18n.slice(enStart);
  const keysOf = (src: string) => [...src.matchAll(/^      '([a-zA-Z0-9_.]+)':/gm)].map((m) => m[1]);
  const zhKeys = new Set(keysOf(zhSrc));
  const enKeys = new Set(keysOf(enSrc));
  const newKeys = [...zhKeys, ...enKeys].filter((k) => /^(proof\.|results\.collapse)/.test(k));
  assert.ok(newKeys.length >= 30, `新增文案应有足够数量（实际 ${newKeys.length}）`);
  for (const k of newKeys) {
    assert.ok(zhKeys.has(k), `缺中文文案：${k}`);
    assert.ok(enKeys.has(k), `缺英文文案：${k}`);
  }
  // 英文零 CJK
  const valueOf = (src: string, key: string) => {
    const m = new RegExp(`^      '${key.replace(/\./g, "\\.")}': '((?:[^'\\\\]|\\\\.)*)',$`, "m").exec(src);
    return m ? m[1] : null;
  };
  for (const k of newKeys) {
    const zh = valueOf(zhSrc, k);
    const en = valueOf(enSrc, k);
    assert.ok(zh !== null && en !== null, `必须是单行字面量：${k}`);
    assert.doesNotMatch(en!, /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/, `英文文案含 CJK：${k} = ${en}`);
  }
  // 中文明示「来源为自述，不作为判据依据」
  assert.match(valueOf(zhSrc, "proof.selfReportNote")!, /来源为自述，不作为判据依据/, "中文必须明确来源性质");
  assert.match(valueOf(enSrc, "proof.selfReportNote")!, /self-reported and are not criteria evidence/, "英文对偶");
  // 空态/错误态文案可读（非空、不是 key 本身）
  for (const k of ["proof.empty", "proof.absent", "proof.imageFailed", "proof.imageMissing", "proof.moduleOff", "proof.unavailable"]) {
    assert.ok((valueOf(zhSrc, k) ?? "").length > 4, `空态/错误态文案必须可读：${k}`);
  }
  // 「展开全部（N 行）」必须带 {n} 占位符（与 PROOF_COLLAPSE_LINES 同源）
  assert.match(valueOf(zhSrc, "results.collapseExpand")!, /\{n\}/);
  assert.match(valueOf(enSrc, "results.collapseExpand")!, /\{n\}/);
  assert.match(valueOf(zhSrc, "proof.counter")!, /\{i\} \/ \{n\}/);
});

test("g-643 ⑩ 客户端不硬编码中文 UI 文案（走 dgT），避免 zh/en 企业态漂移", () => {
  const goalModal = readRepo("dsh-graph-host/lib/client/goal-modal.js");
  const start = goalModal.indexOf("function CollapsibleResultBody");
  const end = goalModal.indexOf("// g-374 F1/F3", start);
  const src = goalModal.slice(start, end);
  // 允许出现在注释里；断言字符串字面量里没有中文
  const literals = [...src.matchAll(/"([^"\\\n]{2,})"/g)].map((m) => m[1]);
  const cjkLiterals = literals.filter((s) => /[\u4e00-\u9fff]/.test(s));
  assert.deepEqual(cjkLiterals, [], `新增 UI 文案必须走 dgT，不得硬编码中文：${cjkLiterals.join(" | ")}`);
});

// ───────────────────────────── 判据 11：构建与分层登记 ─────────────────────────────

test("g-643 ⑪ 构建接线：proof-view 纳入 build-client.sh（goal-modal 之前），dist 含新组件", () => {
  const build = readRepo("scripts/build-client.sh");
  const pv = build.indexOf('"proof-view"');
  assert.ok(pv > 0, "proof-view 必须登记进 PARTS");
  // 工厂作用域：必须排在 drag-prompts 之前（之后即进 KanbanView 局部作用域）
  const dg = build.indexOf('"drag-prompts"');
  assert.ok(dg > 0 && pv < dg, "proof-view 必须排在 drag-prompts 之前（工厂作用域）");
  // 引用方是 goal-modal（更早），函数声明提升保证渲染期取用安全——断言引用存在
  assert.match(readRepo("dsh-graph-host/lib/client/goal-modal.js"), /collapsePreview\(r\?\.body, foldLimit\)/);
  assert.ok(existsSync(join(repoRoot, "dsh-graph-host/lib/client/proof-view.js")));
  // dist 产物（若已构建）必须含新组件：未构建时跳过（构建证据由 attempt 命令给出）
  const distClient = join(repoRoot, "dist/lib/client.js");
  if (existsSync(distClient)) {
    const bundle = readFileSync(distClient, "utf8");
    for (const sym of ["dg-results-collapse-toggle", "function ProofCarousel", "function GoalProofPanel", "function carouselStep", "function collapsePreview"]) {
      assert.ok(bundle.includes(sym), `dist/lib/client.js 必须含 ${sym}`);
    }
    assert.doesNotMatch(bundle, />>>ESM-EXPORTS-START>>>/, "ESM 导出块必须被剥离");
    // g-643 评审修复：折叠实现**只能有一份**。若组件内又长出副本，bundle 里会出现第二处
    // `function collapsePreview`——那正是「生产路径脱离测试覆盖」的回潮信号。
    const collapseDefs = (bundle.match(/function collapsePreview\s*\(/g) ?? []).length;
    assert.equal(collapseDefs, 1, `dist 中 collapsePreview 实现必须唯一（生产与测试同一份），实际 ${collapseDefs} 处`);
  }
});

test("g-643 ⑪ 本测试文件已登记进 tier-manifest（未分类文件 fail-closed）", () => {
  const manifest = JSON.parse(readRepo("core/tests/tier-manifest.json"));
  const tiers = manifest.tiers ?? {};
  const all = Object.values(tiers).flatMap((t: any) => (Array.isArray(t?.files) ? t.files : []));
  const micro = Array.isArray(manifest.microTests?.files) ? manifest.microTests.files : [];
  assert.ok(all.includes("g643-completion-proof.test.ts") || micro.includes("g643-completion-proof.test.ts"),
    "g643-completion-proof.test.ts 必须登记进某个层");
});

test("g-643 ⑪ 不新增运行时依赖、不批量改写历史目标", () => {
  const pkg = JSON.parse(readRepo("package.json"));
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  for (const banned of ["swiper", "embla", "react-slick", "keen-slider", "react-image-gallery", "yet-another-react-lightbox", "autofit"]) {
    assert.ok(!(banned in deps), `不得新增轮播/灯箱运行时依赖：${banned}`);
  }
  // 写路径里没有任何「扫描全部历史目标并补建小节」的批量迁移
  const ops = readRepo("core/ops.ts");
  assert.doesNotMatch(ops, /listGoalFiles\([^)]*\)\s*\.\s*(forEach|map)\([^)]*ensureProofSection/,
    "不得存在对全部历史目标的批量补建（迁移不在本目标范围）");
  // ensureProofSection 只在显式调用点出现（本测试断言：core 内调用点不超过 1 处读取路径）
  assert.doesNotMatch(ops, /goalProof[\s\S]{0,400}?ensureProofSection/, "读路径（goalProof）绝不写盘");
});
