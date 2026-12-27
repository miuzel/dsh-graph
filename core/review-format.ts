// extracted from core/ops.ts (g-746)

import { attachmentsCanonicalPath } from "./cards.ts";
import { GOAL_RESULTS_DIGEST_COMMENT_MAX, GOAL_RESULTS_NOTABLE_MAX_CHARS, RESULTS_NOTABLE_PATTERN, truncateChars } from "./results-digest.ts";
import { BOUNDARY_SECTION, sectionText } from "./model.ts";
import type { GoalDoc } from "./model.ts";
import { findGoalFile, loadGoal } from "./goal-store.ts";
import { basename, resolve } from "node:path";
import { GraphError } from "./machine.ts";
import { resolveCard } from "./cards.ts";
import { fillPromptTemplate, readCorePromptAsset, resolveShellTool } from "./execution-profile.ts";
import type { GoalResultsDigest } from "./results-digest.ts";
import { COLLECTION_KEYS, NOT_COLLECTED_MARKER, collectionSummary, isNotCollectedMarker, notCollected } from "./domain/collection.ts";
import type { Collected, CollectionKey } from "./domain/collection.ts";
import type { TestGateTestedTree } from "./test-gate.ts";
import type { AttemptFactsCollection, DiffBasis } from "./ops.ts";
export interface TargetContextBudgetOptions {
  maxDescChars?: number;     // 目标描述预算（默认 1500）
  goalRel?: string;
}

/** 格式化目标背景（描述 + 执行边界 + 质量判据）：严格保证质量判据（验收核心）完整不被丢弃，
 *  对超长目标描述按预算裁剪为摘要+截断提示。
 *
 *  g-686：`## 执行边界` 与判据**并列**内联（有边界时才出现，存量 goal 产物逐字节不变），
 *  让执行者一眼看到「该做什么」与「不许动什么」的分界——边界不再挤进判据里表达。 */
export function formatTargetContext(
  docOrBody: GoalDoc | string,
  opts?: TargetContextBudgetOptions,
): string {
  const body = typeof docOrBody === "string" ? docOrBody : docOrBody.body;
  const descRaw = sectionText(body, "目标描述");
  const critRaw = sectionText(body, "质量判据");
  const boundaryRaw = sectionText(body, BOUNDARY_SECTION);
  let desc = descRaw !== null && descRaw.trim() !== "" ? descRaw.trim() : "（无描述）";
  const crit = critRaw !== null && critRaw.trim() !== "" ? critRaw.trim() : "（无判据）";
  const boundaries = boundaryRaw !== null && boundaryRaw.trim() !== "" ? boundaryRaw.trim() : null;

  const maxDescChars = typeof opts?.maxDescChars === "number" && opts.maxDescChars > 0 ? opts.maxDescChars : 1500;
  if (desc.length > maxDescChars) {
    const goalPath = opts?.goalRel || "goal.md";
    desc = desc.slice(0, maxDescChars) +
      `\n...（⚠️ 目标描述超出预算已截断，完整背景位于 ${goalPath}，请按需查阅）`;
  }

  const out = ["## 目标描述", desc, ""];
  if (boundaries !== null) out.push(`## ${BOUNDARY_SECTION}`, boundaries, "");
  out.push("## 质量判据", crit);
  return out.join("\n");
}

/** 生成收集子代理的完整提示词（g-145）：注入仓库根、goal/card 元数据、收集范围、
 *  精确回填模板和禁区。用户提供的 prompt 作为附加要求追加在末尾。 */
export function formatCollectPrompt(
  root: string,
  goalId: string,
  cardId: string,
  userPrompt?: string,
  language: "zh" | "en" = "zh",
): string {
  // 加载 goal 和 card 元数据
  const goalFile = findGoalFile(root, goalId);
  // backlog 目标没有目录结构，无法格式化收集提示词
  if (basename(goalFile) !== "goal.md") {
    throw new GraphError(`暂存目标（backlog）不能有收集提示词，请先排期移入 goals/ 或版本`);
  }
  const goalDoc = loadGoal(goalFile);
  const goalTitle = goalDoc.meta.title ?? goalId;

  // g-183：共享卡经 resolveCard 解析到共享池权威内容
  const card = resolveCard(root, goalId, cardId);
  const cardDoc = card.doc;
  const cardTitle = cardDoc.meta.title ?? cardId;
  // g-183 返工 #6/#8：canonical attachments 根必须经 symlink 拒绝、且只读不创建目录（避免泄漏外部路径/改变树）
  const attRoot = attachmentsCanonicalPath(root);

  // g-496：固定正文（收集范围 / 回填要求 / 附件安全 / 禁区、及英文对偶）唯一真源 =
  // `prompts/collect-task.{zh,en}.md`。代码只负责**变量与装配**：目标/卡片元数据、canonical
  // 附件根与数据根、以及用户附加要求；采集范围按被收集卡片的**标题**插值。
  // 语言选择沿用既有口径（只认字面量 "en"），不另立第二套语言状态。
  const template = readCorePromptAsset("collect-task", language);
  const body = fillPromptTemplate(template, {
    attRoot,
    dataRoot: resolve(root),
    goalId,
    goalTitle,
    cardId,
    cardTitle,
  }).replace(/\n+$/, "");

  // 用户提供的附加要求仍由代码追加（变量面，不进资产）。
  const addendum = userPrompt && userPrompt.trim()
    ? (language === "en" ? "\n\n**User addendum**:\n" : "\n\n**用户附加要求**：\n") + userPrompt.trim()
    : "";
  return body + addendum;
}

/** 获取卡片元数据（供 GUI 收集 prompt 使用） */
export function getCardMeta(
  root: string,
  goalId: string,
  cardId: string,
): { title: string; kind: string; goalTitle: string } {
  const goalFile = findGoalFile(root, goalId);
  // backlog 目标没有目录结构，无法获取卡片元数据
  if (basename(goalFile) !== "goal.md") {
    throw new GraphError(`暂存目标（backlog）不能有上下文卡片，请先排期移入 goals/ 或版本`);
  }
  const goalDoc = loadGoal(goalFile);
  const goalTitle = goalDoc.meta.title ?? goalId;

  // g-183：共享卡经 resolveCard 解析到共享池权威内容
  const cardDoc = resolveCard(root, goalId, cardId).doc;
  const cardTitle = cardDoc.meta.title ?? cardId;
  const cardKind = cardDoc.meta.kind ?? "text";

  return { title: cardTitle, kind: cardKind, goalTitle };
}

/**
 * 把材料包渲染成**紧凑 markdown**（供专用摘要子代理（LLM）作为事实底稿；零 LLM 生成，只是排版）。
 * 与 `results.md` 的兜底正文同源：同一事实、两种表达（LLM 负责提炼措辞，材料本身不经过模型）。
 */
// ============================================================================
// g-374 F6：子代理**交回报文骨架**（注入 brief 的尾注单一真源）
// ============================================================================
//
// 为什么：摘要默认取自 F1 截获的 `lastAssistantMessage`（子代理交回报文）⇒ **报文规范决定摘要质量**。
// 负责人复核真实回报后确认稳定缺口：「怎么改的」偏薄、影响面几乎不写、测过/没测过口径不统一、
// 小标题命名不一（可机读性差）、与判据的逐条对应不明确。
//
// 落地纪律（F6 硬要求）：
// - **单一真源**：骨架文本只此一处（executor 与 reviewer 两套），不得在其它文档/提示面复制多份；
//   由 {@link formatAttemptReportSkeleton} 以固定标记包住整块，作为 attempt 注入文本的**尾注**追加；
// - **可框定性**：块由 begin/end 标记包住 ⇒ 「除骨架块外与基线逐字节相同」可被精确断言（{@link stripAttemptReportSkeleton}）；
// - **不改语义**：骨架只增加回报格式要求，不改变任务内容、不产生新任务、不调任何模型（零 token）。

// ---- g-374 F7：三类上限分离（历史留档完整 / 只省「喂给 LLM 的那一份」）----
//
// 分层（负责人 2026-09-29 追加）：
// ① 报文本体**软上限 4 KiB**：写进骨架规范并分预算，超限**不算交付失败**，但报文须自报「已超预算」；
// ② 送 LLM 摘要的输入**硬上限**：每 attempt 8 KiB（头 4 KiB + 尾 2 KiB + 中段省略标记，标记含省略字节数），
//    单次摘要总输入预算 256 KiB（超出 ⇒ 只送机器头 + 骨架要点，并标注「预算受限模式」）；
// ③ 落盘 64 KiB（{@link ATTEMPT_RESULTS_MAX_BYTES}）、读取 1 MiB **不变**——历史留档必须完整。

/** 报文本体软上限（骨架规范里的自报口径；不参与截断，只为提醒）。 */
export const ATTEMPT_REPORT_SOFT_MAX_BYTES = 4 * 1024;
/**
 * 报文本体分预算（字节）；"其余一行" 项不单列。
 *
 * 分预算合计 3584 B（3.5 KiB）**小于** `ATTEMPT_REPORT_SOFT_MAX_BYTES`（4 KiB）：软上限约束的是
 * 「典型的完整报文」，各节之间允许此消彼长；真实超限时执行者按骨架要求**自报**即可，超限本身
 * 不算交付失败。
 *
 * g-692 换代：键集由旧 6 项（交付位置与改动 / 怎么改的 / 影响面 / 测过什么 / 残余风险 / 判据对应）
 * 改为执行报文三段 —— 旧 6 项里的「交付位置与改动」「影响面」「测过什么」正是本目标要求子代理
 * **不再写**的机器事实项，留着它们的分预算等于给已退役的格式留一份「仍被要求」的暗示。
 * 三段里「结果」可以放宽到 2 KiB（它现在是唯一承载实现说明的段），另两段各 0.75 KiB。
 */
export const ATTEMPT_REPORT_SECTION_BUDGETS: Record<string, number> = {
  result: 2048,       // 结果 ≤2 KiB
  verification: 768,  // 验证与未验证 ≤0.75 KiB
  risk: 768,          // 风险与裁决 ≤0.75 KiB
};
/** 单个 attempt 送去 LLM 的报文本体硬上限。 */
export const SUMMARY_INPUT_ATTEMPT_MAX_BYTES = 8 * 1024;
export const SUMMARY_INPUT_ATTEMPT_HEAD_BYTES = 4 * 1024;
export const SUMMARY_INPUT_ATTEMPT_TAIL_BYTES = 2 * 1024;
/** 单次摘要（送 LLM）总输入预算。 */
export const SUMMARY_INPUT_TOTAL_MAX_BYTES = 256 * 1024;

/** UTF-8 安全按字节截取（绝不切坏多字节字符）。`fromEnd` ⇒ 取尾部。 */
function byteSliceUtf8(text: string, maxBytes: number, fromEnd = false): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  if (!fromEnd) {
    let end = maxBytes;
    while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1; // 回退到字符首字节
    return buf.subarray(0, end).toString("utf8");
  }
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1; // 前进到字符首字节
  return buf.subarray(start).toString("utf8");
}

/** 省略标记（机器可读注释 + 人可读提示，均含省略字节数）。 */
export function summaryInputOmittedMarker(omittedBytes: number): string {
  return `\n\n<!-- dsh-graph:summary-input-omitted bytes=${omittedBytes} -->\n\n…[摘要输入省略 ${omittedBytes} 字节]…\n\n`;
}

/**
 * 把一段报文本体裁到 `maxBytes`：**头 {@link SUMMARY_INPUT_ATTEMPT_HEAD_BYTES} + 尾
 * {@link SUMMARY_INPUT_ATTEMPT_TAIL_BYTES} + 中段省略标记**。
 * 输出总字节数 ≤ maxBytes（标记本身也占预算 ⇒ 收缩头/尾直到放得下）；省略字节数为**真实**差额。
 */
export function truncateSummaryInput(
  text: unknown,
  maxBytes: number = SUMMARY_INPUT_ATTEMPT_MAX_BYTES,
): { text: string; omitted_bytes: number; truncated: boolean } {
  const raw = typeof text === "string" ? text : "";
  const total = Buffer.byteLength(raw, "utf8");
  if (total <= maxBytes) return { text: raw, omitted_bytes: 0, truncated: false };
  let headBytes = Math.min(SUMMARY_INPUT_ATTEMPT_HEAD_BYTES, maxBytes);
  let tailBytes = Math.min(SUMMARY_INPUT_ATTEMPT_TAIL_BYTES, Math.max(0, maxBytes - headBytes));
  for (let guard = 0; guard < 8; guard += 1) {
    const head = headBytes > 0 ? byteSliceUtf8(raw, headBytes) : "";
    const tail = tailBytes > 0 ? byteSliceUtf8(raw, tailBytes, true) : "";
    const omitted = Math.max(0, total - Buffer.byteLength(head, "utf8") - Buffer.byteLength(tail, "utf8"));
    const out = head + summaryInputOmittedMarker(omitted) + tail;
    if (Buffer.byteLength(out, "utf8") <= maxBytes) return { text: out, omitted_bytes: omitted, truncated: true };
    // 标记占预算 ⇒ 从尾（再从头）收缩；多字节安全由 byteSliceUtf8 保证。
    const over = Buffer.byteLength(out, "utf8") - maxBytes;
    if (tailBytes >= over) tailBytes -= over;
    else if (headBytes >= over) headBytes -= over;
    else { tailBytes = 0; headBytes = Math.max(0, headBytes - over); }
  }
  const fallback = byteSliceUtf8(raw, Math.max(0, maxBytes));
  return { text: fallback, omitted_bytes: Math.max(0, total - Buffer.byteLength(fallback, "utf8")), truncated: true };
}

/** 摘要输入预算状态（写进 results.md 机器头 + 正文尾注，界面上可见）。 */
export interface SummaryInputBudget {
  /** 被省略的总字节数（0 ⇒ 未省略）。 */
  omitted_bytes: number;
  /** true ⇒ 总预算耗尽：只送了机器头 + 骨架要点。 */
  limited: boolean;
  /** 各 attempt 的省略字节数（仅记有省略的）。 */
  per_attempt: Array<{ attempt: string; omitted_bytes: number }>;
}

/** 零 LLM：算出「这一份 digest 会被截掉多少」——写入器据此在摘要里标注，不依赖 LLM 自觉。 */
export function summaryInputBudget(digest: GoalResultsDigest, maxAttempts = 6): SummaryInputBudget {
  const rendered = renderGoalResultsDigestWithBudget(digest, maxAttempts);
  return {
    omitted_bytes: rendered.omitted_bytes,
    limited: rendered.limited,
    per_attempt: rendered.per_attempt.filter((x) => x.omitted_bytes > 0),
  };
}

/** 报文骨架块标记（剥离/框定用；块内文本可演进，标记不变）。 */
export const ATTEMPT_REPORT_SKELETON_BEGIN = "<!-- dsh-graph:report-skeleton:begin -->";
export const ATTEMPT_REPORT_SKELETON_END = "<!-- dsh-graph:report-skeleton:end -->";

const promptLangIsEn = (language: unknown): boolean =>
  typeof language === "string" && language.trim().toLowerCase().startsWith("en");

/* ---- 评审结论行契约（g-487）：骨架 / 提示词与解析实现共用的**单一真源** ------------
 * 事故：报文骨架曾把结论行登记为 `1. **总判**：PASS / BLOCK / UNVERIFIED（附一句话理由）`
 * （有序列表前缀 + 三值**枚举**），而 `parseReviewConclusion` 只认同行、行首 `-`/`*`/`**` 的
 * **单值**形态 ⇒ 评审者照抄骨架，结论被记成 UNVERIFIED（本批 5 处历史误记的直接触发面）。
 * 因此：可接受形态只在此处登记，示例由解析实现的守卫测试直接喂给 `parseReviewConclusion`
 * 断言可解析 —— 骨架再也不可能给出解析器拒绝的形式。
 * （定义位置在骨架之前：模块加载期即以模板字面量插值，`const` 存在 TDZ，不能后置。）
 * ---------------------------------------------------------------------------------- */

/** 结论行**标签**（同义，大小写不敏感）：中文「总判」/「结论」、英文 `Verdict`。 */
export const REVIEW_CONCLUSION_LABELS = ["总判", "结论", "Verdict"] as const;

/** 登记进骨架 / 提示词的标准结论行（zh / en）；守卫断言二者都能被解析为 PASS。 */
export const REVIEW_CONCLUSION_EXAMPLE_ZH = "- **总判**：PASS";
export const REVIEW_CONCLUSION_EXAMPLE_EN = "- **Verdict**: PASS";

/** 执行者报文骨架（6 项逐项必填；缺失即视为交付不完整）。**不再含 reviewer 段** —— 评审子代理
 *  自有 `prompts/review-task.{zh,en}.md` 管辖，执行者在旧被要求填写「本 attempt 为执行者，未做
 *  独立评审」这类无意义条目（g-504 解耦）。
 *
 *  g-496：**正文真源 = 公共层 `prompts/attempt-report-skeleton.{zh,en}.md`**（唯一事实源，
 *  代码不再持有第二副本）。逻辑侧只保留「预算常量 / 结论示例 / begin-end 机器标记 / 占位符插值」——
 *  资产里以 `{{soft_max_kib}}` 引用预算（可选地以 `{{conclusion_example}}` 引用结论示例，当前骨架
 *  已无 reviewer 段故不再使用该占位符，插值仍保留以免资产复用时报错），读取时由本模块替换。
 *
 *  占位符替换是**纯字符串**替换（非模板求值）：资产文本不可执行，也不引入新依赖。
 *  缺资产 ⇒ `readCorePromptAsset` fail-closed 抛错（绝不回落内置正文掩盖漏包）。 */
const fillSkeletonPlaceholders = (body: string, conclusionExample: string): string =>
  body
    .split("{{conclusion_example}}").join(conclusionExample)
    .split("{{soft_max_kib}}").join(String(ATTEMPT_REPORT_SOFT_MAX_BYTES / 1024));

export const ATTEMPT_REPORT_SKELETON = fillSkeletonPlaceholders(
  readCorePromptAsset("attempt-report-skeleton", "zh").replace(/\n+$/, ""),
  REVIEW_CONCLUSION_EXAMPLE_ZH,
);

/** 英文同源骨架（en 文案零 CJK；条目与中文一一对应）。 */
export const ATTEMPT_REPORT_SKELETON_EN = fillSkeletonPlaceholders(
  readCorePromptAsset("attempt-report-skeleton", "en").replace(/\n+$/, ""),
  REVIEW_CONCLUSION_EXAMPLE_EN,
);

/**
 * 尾注块（含 begin/end 标记）。
 *
 * 追加位置：attempt 注入文本的**最后一段**（尾注）⇒ 剥离本块后其余部分必须与基线逐字节相同。
 */
export function formatAttemptReportSkeleton(language?: "zh" | "en" | string): string {
  const body = promptLangIsEn(language) ? ATTEMPT_REPORT_SKELETON_EN : ATTEMPT_REPORT_SKELETON;
  return [ATTEMPT_REPORT_SKELETON_BEGIN, body, ATTEMPT_REPORT_SKELETON_END].join("\n");
}

/**
 * 剥离骨架尾注块：供「除骨架块外逐字节不变」的 diff 范围断言精确框定新增范围。
 * 同时吃掉块前用于分隔的空行 ⇒ 剥离结果与「从未追加骨架」的文本逐字节相同。
 */
export function stripAttemptReportSkeleton(text: unknown): { text: string; stripped: boolean } {
  const raw = typeof text === "string" ? text : "";
  const begin = raw.indexOf(ATTEMPT_REPORT_SKELETON_BEGIN);
  if (begin === -1) return { text: raw, stripped: false };
  const endIdx = raw.indexOf(ATTEMPT_REPORT_SKELETON_END, begin);
  if (endIdx === -1) return { text: raw, stripped: false };
  const after = endIdx + ATTEMPT_REPORT_SKELETON_END.length;
  let cut = begin;
  while (cut >= 1 && raw[cut - 1] === "\n") cut -= 1;
  return { text: raw.slice(0, cut) + raw.slice(after), stripped: true };
}

/**
 * 渲染材料包（**带 F7 预算**）：每 attempt 的报文本体先按 8 KiB 截取（头 4 KiB + 尾 2 KiB + 省略标记），
 * 再把整份文本按 256 KiB 总预算收敛；总预算耗尽 ⇒ **只送机器头 + 骨架要点**并标记 `limited`。
 *
 * 返回值里的 `omitted_bytes` / `per_attempt` / `limited` 会被写入器写进 `results.md`（机器头 + 正文尾注），
 * 使「被省略了多少」对人是可见的、对测试是可断言的，**不依赖 LLM 自觉**。
 */
export function renderGoalResultsDigestWithBudget(digest: GoalResultsDigest, maxAttempts = 6): {
  text: string; omitted_bytes: number; limited: boolean; per_attempt: Array<{ attempt: string; omitted_bytes: number }>;
} {
  const perAttempt: Array<{ attempt: string; omitted_bytes: number }> = [];
  const attempts = digest.attempts.slice(0, maxAttempts).map((a) => {
    const cut = truncateSummaryInput(a.result_full ?? a.result_head ?? "", SUMMARY_INPUT_ATTEMPT_MAX_BYTES);
    perAttempt.push({ attempt: a.id, omitted_bytes: cut.omitted_bytes });
    return { ...a, result_capped: cut };
  });
  const withAttempts: GoalResultsDigest = { ...digest, attempts: attempts.map(({ result_capped, ...rest }) => rest) };
  let text = renderGoalResultsDigestText(withAttempts, attempts);
  const omitted = perAttempt.reduce((n, x) => n + x.omitted_bytes, 0);
  if (Buffer.byteLength(text, "utf8") <= SUMMARY_INPUT_TOTAL_MAX_BYTES) {
    return { text, omitted_bytes: omitted, limited: false, per_attempt: perAttempt };
  }
  // 总预算耗尽（F7 ②）：只送**机器头 + 骨架要点**——正文材料（描述要点/判据原文/评论/报文本体/字面量）
  // 全部省略，只报数量与身份；省略字节数如实累计。落盘与读取上限不变（历史留档完整）。
  const fullBytes = Buffer.byteLength(text, "utf8");
  let skeleton = renderGoalResultsDigestSkeleton(digest);
  // 极端情况下（判据/评论条数本身极大）机器头也可能超预算 ⇒ 再按预算硬切，仍留省略标记。
  if (Buffer.byteLength(skeleton, "utf8") > SUMMARY_INPUT_TOTAL_MAX_BYTES) {
    const cut = truncateSummaryInput(skeleton, SUMMARY_INPUT_TOTAL_MAX_BYTES);
    skeleton = cut.text;
  }
  const omittedTotal = omitted + Math.max(0, fullBytes - Buffer.byteLength(skeleton, "utf8"));
  const withMarker = skeleton.replace("<!-- dsh-graph:summary-input-omitted bytes=0 -->", `<!-- dsh-graph:summary-input-omitted bytes=${omittedTotal} -->`);
  return {
    text: withMarker, omitted_bytes: omittedTotal, limited: true,
    per_attempt: [...perAttempt, { attempt: "*", omitted_bytes: omittedTotal }],
  };
}

/** 预算受限模式下的骨架要点（只有身份与计数，没有正文本体）。 */
function renderGoalResultsDigestSkeleton(digest: GoalResultsDigest): string {
  const lines: string[] = [];
  lines.push(`> ⚠️ **预算受限模式**：本次摘要输入超过总预算 ${Math.round(SUMMARY_INPUT_TOTAL_MAX_BYTES / 1024)} KiB，只提供机器头与要点；正文本体与判据原文已省略（字节数见下方标记）。`);
  lines.push("<!-- dsh-graph:summary-input-omitted bytes=0 -->");
  lines.push(`- 卡片字段（仅供定位，非摘要主体）：title=${digest.goal.title}；id=${digest.goal.id}；type=${digest.goal.type}；status=${digest.goal.status}${digest.goal.version ? `；version=${digest.goal.version}` : ""}`);
  if (digest.goal.blocked_reason) lines.push(`- 阻塞原因：${digest.goal.blocked_reason}`);
  lines.push(`- 目标描述小节：${digest.description_sections.length} 节（正文省略；小节标题：${digest.description_sections.map((s) => s.title).join(" / ") || "无"}）`);
  lines.push(`- 影响/约束命中行：${digest.impact_lines.length} 条（正文省略）`);
  lines.push(`- attempts（共 ${digest.attempts.length} 个；报文本体全部省略）：`);
  if (digest.attempts.length === 0) lines.push("  - （无 attempt；本目标的改动可能由主管自做）");
  for (const a of digest.attempts) {
    const bits = [`${a.id}`, `task_type=${a.task_type ?? "?"}`, `result=${a.result ?? "?"}/${a.state ?? "-"}`];
    if (a.commit) bits.push(`commit=${a.commit.slice(0, 12)}`);
    if (a.results_file) bits.push(`results=${a.results_file}（报文本体省略）`);
    lines.push(`  - ${bits.join("；")}`);
  }
  lines.push(`- 质量判据：共 ${digest.criteria.length} 条（**原文省略** ⇒ 摘要的「判据达成」一节必须写明「因预算受限未提供判据原文」，不得编造）。`);
  lines.push(`- 评论与反馈：共 ${digest.comments.length} 条（正文省略）。`);
  lines.push(`- 返工 handoff：${digest.handoff ? "有（正文省略）" : "无"}。`);
  lines.push(`- 历史字面量：${digest.literals.length} 个（省略）。`);
  return lines.join("\n");
}

export function renderGoalResultsDigest(digest: GoalResultsDigest, maxAttempts = 6): string {
  return renderGoalResultsDigestWithBudget(digest, maxAttempts).text;
}

/** 内部：真正排版（`capped` 非空时使用截取后的报文本体）。 */
function renderGoalResultsDigestText(
  digest: GoalResultsDigest,
  capped: Array<{ id: string; result_capped?: { text: string; omitted_bytes: number; truncated: boolean } }>,
  opts: { limited?: boolean; omittedBytes?: number } = {},
): string {
  const lines: string[] = [];
  // F7 ②：总预算耗尽 ⇒ 只送机器头 + 骨架要点，并显式标注「预算受限模式」（摘要须照抄这条标注）。
  if (opts.limited) {
    lines.push("> ⚠️ **预算受限模式**：本次摘要输入超过总预算 256 KiB，只提供机器头与要点（未送 attempt 报文本体）。");
  }
  lines.push(`- 卡片字段（仅供定位，非摘要主体）：title=${digest.goal.title}；id=${digest.goal.id}；type=${digest.goal.type}；status=${digest.goal.status}${digest.goal.version ? `；version=${digest.goal.version}` : ""}`);
  if (digest.goal.blocked_reason) lines.push(`- 阻塞原因：${digest.goal.blocked_reason}`);
  lines.push("- 目标描述小节（标题 + 该节要点）：");
  if (digest.description_sections.length === 0) lines.push("  - （目标描述为空）");
  for (const s of digest.description_sections) {
    lines.push(`  - ${s.title}${s.points.length ? `：${s.points.join("；")}` : ""}`);
  }
  lines.push("- 影响/约束命中行（逐字）：");
  if (digest.impact_lines.length === 0) lines.push("  - （无）");
  for (const l of digest.impact_lines) lines.push(`  - ${l}`);
  lines.push(`- attempts（共 ${digest.attempts.length} 个）：`);
  if (digest.attempts.length === 0) lines.push("  - （无 attempt；本目标的改动可能由主管自做）");
  // 内部排版：attempt 列表已由调用方按 maxAttempts 截好（此处不再二次切片，避免「传空 capped = 全丢」歧义）。
  for (const a of digest.attempts) {
    const bits = [`${a.id}`, `task_type=${a.task_type ?? "?"}`, `result=${a.result ?? "?"}/${a.state ?? "-"}`];
    if (a.commit) bits.push(`commit=${a.commit.slice(0, 12)}`);
    if (a.baseline_commit) bits.push(`baseline=${a.baseline_commit.slice(0, 12)}`);
    if (a.results_file) bits.push(`results=${a.results_file}`);
    lines.push(`  - ${bits.join("；")}`);
    if (a.brief) lines.push(`    - brief：${a.brief}`);
    const cap = capped.find((c) => c.id === a.id)?.result_capped;
    if (cap && cap.truncated) {
      lines.push(`    - 交付报文（**已按预算截取**：省略 ${cap.omitted_bytes} 字节；头 4 KiB + 尾 2 KiB，中段标记）：`);
      for (const l of cap.text.split("\n")) lines.push(`      ${l}`);
    } else if (cap && cap.text) {
      lines.push("    - 交付报文（全文）：");
      for (const l of cap.text.split("\n")) lines.push(`      ${l}`);
    } else if (a.result_full) {
      lines.push("    - 交付报文（全文）：");
      for (const l of a.result_full.split("\n")) lines.push(`      ${l}`);
    } else if (a.result_head) {
      lines.push(`    - 交付首句：${a.result_head}`);
    }
    if (a.acceptance_items && a.acceptance_items.length > 0) lines.push(`    - 本次验收项：${a.acceptance_items.join("；")}`);
  }
  lines.push(`- 质量判据（${digest.criteria.length} 条，逐字；✅/⬜ 为原文标记，不得自行判定）：`);
  if (digest.criteria.length === 0) lines.push("  - （未登记判据）");
  for (const c of digest.criteria) lines.push(`  - ${c}`);
  // g-504：评论区只送**命中「值得注意」关键词**的少量条目（旧版送最近 8 条全文 ⇒ 诱导摘要复述评论拉扯）。
  const notableComments = digest.comments.filter((c) => RESULTS_NOTABLE_PATTERN.test(c.text));
  lines.push(`- 评论与反馈（共 ${digest.comments.length} 条；只列命中「值得注意」关键词的 ${notableComments.length} 条，其余见目标弹窗「详情」Tab）：`);
  if (notableComments.length === 0) lines.push("  - （无值得注意的评论）");
  for (const c of notableComments.slice(0, GOAL_RESULTS_DIGEST_COMMENT_MAX)) lines.push(`  - ${c.ts}｜${c.author}：${truncateChars(c.text, GOAL_RESULTS_NOTABLE_MAX_CHARS)}`);
  if (digest.handoff) {
    lines.push("- 返工 handoff（前序 attempt 的已核实失败与约束）：");
    if (digest.handoff.failures) lines.push(`  - 失败：${digest.handoff.failures}`);
    if (digest.handoff.constraints) lines.push(`  - 禁止项/约束：${digest.handoff.constraints}`);
    if (digest.handoff.baseline) lines.push(`  - 推荐基线：${digest.handoff.baseline}`);
    if (digest.handoff.verification) lines.push(`  - 验收命令：${digest.handoff.verification}`);
  }
  lines.push("- 历史文本里出现的路径/命令字面量（供核对改动面，不做语义判断）：");
  if (digest.literals.length === 0) lines.push("  - （无）");
  for (const x of digest.literals) lines.push(`  - \`${x}\``);
  return lines.join("\n");
}

/** g-496：`results.md` 规范章节标题的**机器契约常量**（跨 deterministic / llm / manual 三来源
 *  一致，与界面语言无关）。摘要子代理的正文结构取自此处，**两语言资产共用一个真源** ——
 *  这样英文资产里不需要出现中文契约字面量（en 零 CJK），而标题本身仍只有一份定义。
 *
 *  g-504 去冗余瘦身：旧六节（结论 / 改动与影响 / 判据达成 / 证据引用 / 关键决策 / 时间线）里，
 *  「关键决策」（评论与指令沿革）与「时间线」是**评论区拉扯与历史返工沿革**的整体搬运 —— 正是
 *  负责人反馈的阅读负担来源，且本就在弹窗「详情」「活动」Tab 可见 ⇒ 两节整体移除，
 *  LLM 正文改为**终态交付简报**（见 `GOAL_RESULTS_SUMMARY_BRIEF_MAX_CHARS`）。 */
const SUMMARY_STRUCTURE_CONTRACT: Array<{ heading: string; zh: string; en: string }> = [
  { heading: "## 交付快照", zh: "一段话说清终态交付成果（改了什么、交付定位与状态）；", en: "one paragraph on the final delivered outcome (what changed, where it landed, delivery state)." },
  { heading: "## 影响与残余风险", zh: "影响面、硬约束、值得注意的点与残余风险（含未验证项）；", en: "impact surface, hard constraints, noteworthy items and residual risks (including unverified items)." },
  { heading: "## 判据达成", zh: "逐条逐字引用判据原文与其已有标记，绝不自行判定是否达成；", en: "quote each criterion verbatim with its existing mark; never decide verification yourself." },
  { heading: "## 证据引用", zh: "attempt、commit/baseline、结果文件、验证命令；", en: "attempts, commits/baselines, result files, verification commands." },
];

/** g-504：LLM 摘要正文的建议字数上限（终态交付简报，替代旧版「主干 ≤4000 字」）。 */
export const GOAL_RESULTS_SUMMARY_BRIEF_MAX_CHARS = 1200;

/** 把结构契约渲染成资产里的 `{{structureLines}}` 片段（按语言取描述，标题恒为中文契约字面量）。 */
function summaryStructureLines(language: "zh" | "en"): string {
  return SUMMARY_STRUCTURE_CONTRACT
    .map((s) => (language === "en" ? `- \`${s.heading}\` - ${s.en}` : `- \`${s.heading}\`：${s.zh}`))
    .join("\n");
}

/** 生成专用「完成摘要撰写员」子代理的提示词（g-374 F2：负责人确认重新摘要可由 LLM 产出）。
 *
 *  g-496：全部固定正文（事实摘要纪律、正文结构、落盘/写入规则、输入预算、不可编造/不可自行
 *  判定等约束）唯一真源 = `prompts/summary-task.{zh,en}.md`；代码只负责**变量与装配**
 *  —— `{{goalId}}` / `{{goalRel}}` / `{{digest}}`（材料包由历史确定性生成）与
 *  `{{structureLines}}`（机器契约章节标题，见 `SUMMARY_STRUCTURE_CONTRACT`）。 */
export function formatSummaryPrompt(opts: {
  goalId: string;
  goalRel: string;
  digest?: string | null;
  language?: "zh" | "en";
}): string {
  const lang: "zh" | "en" = opts.language === "en" ? "en" : "zh";
  const template = readCorePromptAsset("summary-task", lang).replace(/\n+$/, "");
  return fillPromptTemplate(template, {
    goalId: opts.goalId,
    goalRel: opts.goalRel,
    digest: String(opts.digest ?? "").trim() || (lang === "en" ? "(no digest provided)" : "（未提供材料包）"),
    structureLines: summaryStructureLines(lang),
  });
}

/** 生成只读产品经理 (PM) 润色与定义提示词（g-242、g-309）。
 *
 *  g-496：固定的只读润色正文（架构选型阈值、回报格式规则、只读约束）唯一真源 =
 *  `prompts/pm-task.{zh,en}.md`；代码只装配 `{{goalId}}` / `{{goalRel}}` / `{{guidance}}`
 *  与 `{{reportTitle}}` —— 回报标题是**机器契约**（由 {@link parsePmReportGoalId} 解析），
 *  故其字面量由 {@link pmReportTitle} 单点生成，不写死在任一语言资产里。 */
export function formatPmPrompt(opts: {
  goalId: string;
  goalRel: string;
  guidance?: string | null;
  language?: "zh" | "en";
}): string {
  const lang: "zh" | "en" = opts.language === "en" ? "en" : "zh";
  const template = readCorePromptAsset("pm-task", lang).replace(/\n+$/, "");
  return fillPromptTemplate(template, {
    goalId: opts.goalId,
    goalRel: opts.goalRel,
    guidance: String(opts.guidance ?? "").trim() || (lang === "en" ? "(none)" : "（无）"),
    reportTitle: pmReportTitle(opts.goalId),
  });
}

/** g-309：PM 回报的**机器契约标题**（唯一生成点，解析侧 {@link parsePmReportGoalId} 与之配对）。
 *  g-496：标题是格式契约而非可翻译正文，故由代码生成 —— 两语言资产都不持有它（en 资产零 CJK）。 */
export function pmReportTitle(goalId: string): string {
  return `【${goalId} 润色建议】`;
}

/**
 * 从 PM 回报标题中解析 goal id（g-309）。
 * 支持格式：【g-XXX 润色建议】或【g-XXX 定义建议】等变体。
 * 返回解析到的 goal id（如 "g-308"），未匹配返回 null。
 */
export function parsePmReportGoalId(report: string): string | null {
  // 匹配格式：【g-数字 润色建议】或【g-数字 定义建议】等
  const match = report.match(/【(g-\d+)\s+(?:润色|定义)建议】/);
  return match?.[1] ?? null;
}

/* ============================================================================
 * g-695：紧凑评审输入 —— 已采集证据 × 执行者自述 × 候选一致性
 *
 * roadmap v1.5.0 Goal 1.5-F 的双重约束：评审代理**不应该花大量精力重新发现执行者已经确认的
 * 基本信息**（⇒ 机器采集事实原样进输入，评审者不必重跑一遍 git/测试），**也不能直接相信执行者的
 * 结论**（⇒ 执行者文本一律呈现为「执行者声称 X」，且与采集值**逐项对账**，冲突两值并列）。
 *
 * 三条结构保证（不是运行期检查，而是函数签名决定的）：
 *  1. 本区块**只渲染**，不采集：所有机器事实都来自调用方实测传入的 {@link AttemptFactsCollection}
 *     与候选绑定值；函数签名里没有「让评审者/作者告知某个值」的入口 ⇒ 自述永远进不了事实行。
 *  2. 事实行**逐条标注来源与采集方式**（`source=machine:git` / `machine:runtime` /
 *     `machine:host-adapter` / `machine:attempt-record`）⇒ 读取方能分辨机器事实与自述。
 *  3. 执行者文本**只**出现在 {@link renderReviewExecutorClaims} 的「执行者声称」行里，
 *     并由 {@link reviewCandidateConsistency} 与候选逐字比对 —— 绝不以结论句形式出现。
 *
 * 诚实地讲清楚边界：本区块**不判断**「声称的测试是否真的跑过」（那需要宿主结构化观测），
 * 也不替评审者回答「实现是否正确」。它只做两件事：把机器事实摆整齐，把自述标成自述并给出对账。
 * ========================================================================== */

/**
 * 评审输入里**单值**的呈现上限（字符）。超出即截断并标记 `…[截断]`。
 *
 * 为什么要有上限：评审输入是**紧凑**输入，一个超长值（整段日志、整段正文）会挤占判据与候选
 * 绑定的预算。截断**不丢事实的语义**——被截断的值仍标明来自哪里、完整值可在哪个文件/命令复查。
 */
export const REVIEW_EVIDENCE_VALUE_MAX_CHARS = 240;

/**
 * 采集项 → 机器来源标签（**闭集**；判据 2 的「标注来源与采集方式」的唯一真源）。
 *
 * 标签回答的是「这个值是谁、用什么方式得到的」，不是「它可不可信」：
 * 全部分支都是机器采集，区别只在采集器与通道不同。
 */
export const REVIEW_EVIDENCE_SOURCES: Readonly<Record<CollectionKey, string>> = Object.freeze({
  "git.baseline_commit": "machine:attempt-record",
  "git.worktree": "machine:attempt-record",
  "git.candidate_commit": "machine:git",
  "git.changed_paths": "machine:git",
  "git.change_scale": "machine:git",
  "run.started_at": "machine:runtime",
  "run.ended_at": "machine:runtime",
  "host.exit_code_capability": "machine:host-probe",
  "host.test_command": "machine:host-adapter",
  "host.test_stats": "machine:host-adapter",
});

/** 采集方式的短说明（「怎么采到的」，与 {@link REVIEW_EVIDENCE_SOURCES} 一一对应）。 */
export const REVIEW_EVIDENCE_METHODS: Readonly<Record<CollectionKey, string>> = Object.freeze({
  "git.baseline_commit": "attempt.md 的 baseline_commit 字段",
  "git.worktree": "attempt.md 的 worktree 字段",
  "git.candidate_commit": "执行树 git rev-parse HEAD（回落 attempt.md 的 commit）",
  "git.changed_paths": "git diff --numstat -z <baseline> <candidate>（修改文件数）",
  "git.change_scale": "git diff --numstat -z <baseline> <candidate>（增删行数）",
  "run.started_at": "attempt.started 事件时间戳",
  "run.ended_at": "attempt 收尾事件时间戳",
  "host.exit_code_capability": "宿主结构化退出码能力探测",
  "host.test_command": "宿主适配器记录的命令与退出码",
  "host.test_stats": "宿主适配器记录的统计",
});

/** 测试类采集键（判据 3 的负向对照关注点：这些键的**缺席**必须显式说明）。 */
export const REVIEW_TEST_FACT_KEYS: readonly CollectionKey[] = ["host.test_command", "host.test_stats"];

/**
 * 「本次没有采集结果」的显式空集合：每个键都是 `not_collected(<reason>)`。
 *
 * 为什么要它：评审输入在调用方没提供采集结果时**不能省略证据段**，也不能渲染成
 * 「一切正常」；用同一套「逐键 `NOT_COLLECTED: <原因>`」形态表达，读取方看到的就是
 * 「这十项都没采到」，而不是「这十项不存在」。
 */
function emptyFactsCollection(reason: string): AttemptFactsCollection {
  const items = {} as Record<CollectionKey, Collected<unknown>>;
  for (const key of COLLECTION_KEYS) items[key] = notCollected(reason);
  return {
    items,
    capability: hostCapabilityNotProbed(),
    summary: collectionSummary(items),
    tree: null,
    // 未采集就没有区间：`diff_basis` 缺省 ⇒ diff 规模来源行渲染为「未标注」，不留白也不冒充存证。
    diff_basis: { baseline: null, candidate: null, candidate_source: "none" },
  };
}

/** 单值渲染：未采集写成 `NOT_COLLECTED: <原因>`（与结果文件同一标记），超长截断并标记。 */
function renderReviewEvidenceValue(c: Collected<unknown> | null | undefined): string {
  if (!c) return `${NOT_COLLECTED_MARKER}: 该项未纳入本次采集`;
  if (c.status === "not_collected") return `${NOT_COLLECTED_MARKER}: ${c.reason ?? ""}`.trim();
  const raw = c.value === null || c.value === undefined ? "" : String(c.value);
  const flat = raw.replace(/\s+/g, " ").trim();
  if (flat === "") return "";
  return flat.length > REVIEW_EVIDENCE_VALUE_MAX_CHARS
    ? `${flat.slice(0, REVIEW_EVIDENCE_VALUE_MAX_CHARS)}…[截断]`
    : flat;
}

/** 已采集证据的一段渲染（`# 已采集证据` 的正文；不含标题）。 */
export interface ReviewCollectedFactsInput {
  /** g-691 采集结果（**实测**；调用方从原子真源采得，本函数不采）。 */
  facts: AttemptFactsCollection;
  /** 采集时间（四要素之一；渲染进「采集方式」行，便于判断证据新鲜度）。 */
  collected_at: string;
}

/**
 * 渲染评审输入里的「已采集证据」段（判据 1/2）。
 *
 * 结构：
 *
 * ```text
 * - 采集方式：机器采集（引擎），采集时间 <ISO>；本段每条都写明来源与采集方式。
 * - [collected] key=git.candidate_commit source=machine:git method=git rev-parse（执行树 HEAD） value=<sha>
 * - [not_collected] key=host.test_stats source=machine:host-adapter method=... value=NOT_COLLECTED: <原因>
 * - 汇总：采到 N 项 / 未采集 M 项（共 10 项）
 * ```
 *
 * 每个键**都出现**（采不到也写一行 `NOT_COLLECTED`）：让「没有测试事实」是**显式的**，
 * 而不是「没写所以看不见」——后者正是自述冒充事实的温床。
 */
export function renderReviewCollectedFacts(input: ReviewCollectedFactsInput): string {
  const lines: string[] = [];
  const at = String(input.collected_at ?? "").trim();
  lines.push(
    `- 采集方式：引擎机器采集（读 attempt 记录 / Git / Runtime 事件流 / 宿主适配器）；采集时间 ${at || "未知"}。`,
  );
  for (const key of COLLECTION_KEYS) {
    const item = input.facts.items[key];
    const state = item && item.status === "collected" ? "collected" : "not_collected";
    // g-695 P1④②：**本次实际**来源/方式优先（`facts.sources` / `facts.methods`），
    // 缺项才回落声明表。声明表回答「这个键通常怎么采」，本行必须回答「这一次怎么采的」——
    // 两者不同源时（例如 diff 量的是现场 HEAD）必须以本次为准，否则等于替现场值签存证。
    const source = input.facts.sources?.[key] ?? REVIEW_EVIDENCE_SOURCES[key];
    const method = input.facts.methods?.[key] ?? REVIEW_EVIDENCE_METHODS[key];
    lines.push(
      `- [${state}] key=${key} source=${source} method=${method} value=${renderReviewEvidenceValue(item)}`,
    );
  }
  const s = input.facts.summary;
  lines.push(`- 汇总：采到 ${s.collected.length} 项 / 未采集 ${s.not_collected.length} 项（共 ${s.total} 项）。`);
  const missingTests = REVIEW_TEST_FACT_KEYS.filter((k) => {
    const it = input.facts.items[k];
    return !it || it.status !== "collected";
  });
  if (missingTests.length > 0) {
    lines.push(
      `- 测试类事实未采集（${missingTests.join(" / ")}）：本次**没有任何机器测试事实**。执行者关于测试的陈述只能算「执行者声称」，不是本文档确认的事实。`,
    );
  }
  return lines.join("\n");
}

/**
 * 执行者自述 → 评审输入的「执行者声称」行（判据 3 的呈现层）。
 *
 * 唯一允许执行者文本进入评审输入的位置。三条规则：
 *  - 每行**必须**以「执行者声称」开头 ⇒ 文本无论怎么写，在输入里都不会以结论句形貌出现；
 *  - 文本里的 `#` 行首、指向评审输入的伪造标题等一律走 {@link neutralizeReviewClaimText}
 *    （逐行加引用前缀），防止自述伪造小节边界；
 *  - 本函数**不做语义判断**（不解析、不提炼、不重排），只加前缀——把提炼权留给评审者。
 */
export function renderReviewExecutorClaims(opts: {
  /** 执行者自述原文（旧报文全文 / 三段报文 / 主管给的自述）；空 ⇒ 返回「未提供」一行。 */
  text?: string | null;
  /** 自述出处说明（例如 `results-att-001.md 报文段`）；缺省写「执行者本人提供」。 */
  origin?: string | null;
  /** 每行最多显示多少字符（超过截断，并提示去原文件看全文）。 */
  maxLineChars?: number;
}): string {
  const raw = String(opts.text ?? "").replace(/\r\n?/g, "\n").trim();
  const origin = String(opts.origin ?? "").trim() || "执行者本人提供";
  if (!raw) {
    return "- 执行者声称（本项执行者未提供任何自述）：（无执行者文本）\n- 说明：全文未提供**不等于**「没有风险」或「没有改动」。";
  }
  const max = Number.isFinite(Number(opts.maxLineChars)) && Number(opts.maxLineChars) > 0
    ? Math.floor(Number(opts.maxLineChars))
    : 400;
  const lines: string[] = [`- 自述出处：${origin}（这是执行者写的文本，不是机器采集结果）。`];
  for (const line of raw.split("\n")) {
    const t = neutralizeReviewClaimText(line);
    if (!t) continue;
    const shown = t.length > max ? `${t.slice(0, max)}…[截断]` : t;
    lines.push(`  - 执行者声称「${shown}」`);
  }
  lines.push("- 以上均为执行者声称——**不是事实**；是否成立由评审者独立核对代码与关键证据后自行判断。");
  return lines.join("\n");
}

/**
 * 中和自述里的结构伪装：行首 `#`（伪标题）、行首列表符、以及评审输入标记名。
 *
 * 评审输入的每个小节都是**机器渲染**的；执行者文本若能写出 `# 已采集证据` 或伪造一条
 * `- [collected] key=… value=不认识` 的事实行，就等于给自己造了一个「机器事实槽位」。
 * 所以这里把它们降级成普通文字（前缀 `\`），而不是删除——删掉就看不见执行者到底写了什么。
 */
function neutralizeReviewClaimText(line: string): string {
  let s = String(line ?? "").replace(/\r\n?/g, " ").replace(/[\u2028\u2029]/g, " ").trim();
  if (!s) return "";
  s = s.split("<!--").join("[marker]");
  // 伪造事实行：`- [collected] key=…` / `- [facts] …` ⇒ 方括号降级为普通文字（不再是机器事实槽位）
  s = s.replace(/^([-*+])\s*\[([A-Za-z_]+)\]/, "$1 [tag:$2]");
  // 伪标题：`## 已采集证据` ⇒ `\## 已采集证据`
  s = s.replace(/^(#{1,6})\s/, "\\$1 ");
  return s;
}

/** 一致性判定（闭集；`mismatch` 才是「不一致」，其余三种各有独立含义，不得合并）。 */
export const REVIEW_CANDIDATE_VERDICTS = ["match", "mismatch", "not_collected", "unknown"] as const;
export type ReviewCandidateVerdict = (typeof REVIEW_CANDIDATE_VERDICTS)[number];

/** 一次「候选 ↔ 证据」比对的结论（判据 5 的机读形态）。 */
export interface ReviewCandidateConsistency {
  /** 评审指向的候选 commit（调用方从 Git 解析；可能是完整 SHA）。 */
  review_candidate: string | null;
  /** 证据记录里记下的候选（来自采集/证据段，**原样**）。 */
  evidence_candidate: string | null;
  /** 逐字段判定：两个值是否逐字相同（未做任何归一化）。 */
  commit_identity: "same" | "different" | "unknown";
  /** 综合判定（含前后缀兼容：`abc1234` 与全长同源 commit 视为 `match`）。 */
  verdict: ReviewCandidateVerdict;
  /** 供评审者阅读的一句话说明（不含任何「已确认」类措辞）。 */
  note: string;
}

/**
 * 候选一致性判定（纯函数；判据 5）。
 *
 * 为什么既要 `commit_identity` 又要 `verdict`：前者是**逐字**比对（评审者可以自己再核一遍），
 * 后者容忍 `abc1234` 与全长 SHA 指同一提交这种**正常差异**。两者分列，读取方不会把
 * 「逐字不同但同源」误读成「证据与候选不一致」，也不会把真正的 `mismatch` 静默合进 `match`。
 */
export function reviewCandidateConsistency(opts: {
  /** 评审指向的候选（`graph_start_review` 解析出的 commit）。 */
  reviewCandidate?: string | null;
  /**
   * **存证**里记下的候选：只接受随存证落盘的值（证据段的 `candidate=<base>..<cand>`）。
   *
   * ⚠️ 不得传现采的 `git.candidate_commit`（P1④）：那是「此刻执行树 HEAD」，不是「写存证那一刻的候选」。
   * 无存证 ⇒ 传 `null` ⇒ `verdict=unknown`。
   */
  evidenceCandidate?: string | null;
}): ReviewCandidateConsistency {
  const rev = String(opts.reviewCandidate ?? "").trim();
  const evRaw = String(opts.evidenceCandidate ?? "").trim();
  const review_candidate = rev || null;
  const evidence_candidate = evRaw || null;
  if (!rev || !evRaw) {
    return {
      review_candidate,
      evidence_candidate,
      commit_identity: "unknown",
      verdict: "unknown",
      note: "候选或证据记录的候选缺失，无法比对（缺失是「未知」，不等于「一致」）。",
    };
  }
  if (isNotCollectedMarker(evRaw) || /^unknown$/i.test(evRaw)) {
    return {
      review_candidate,
      evidence_candidate,
      commit_identity: "unknown",
      verdict: "not_collected",
      note: "证据记录没有采集到候选 commit，无法比对（未采集不等于一致）。",
    };
  }
  // 证据段的候选标签形如 `<baseline>..<candidate>`：取右半才能与评审候选逐字比对。
  const evCand = evRaw.includes("..") ? evRaw.split("..").pop()!.trim() : evRaw;
  const a = rev.toLowerCase();
  const b = evCand.toLowerCase();
  const shaLike = /^[0-9a-f]{7,40}$/;
  const sameSource = shaLike.test(a) && shaLike.test(b) && (a.startsWith(b) || b.startsWith(a));
  if (a === b) {
    return {
      review_candidate, evidence_candidate, commit_identity: "same", verdict: "match",
      note: "证据记录的候选与本次评审的候选逐字相同。",
    };
  }
  if (sameSource) {
    return {
      review_candidate, evidence_candidate, commit_identity: "different", verdict: "match",
      note: `证据记录的候选（${b}）与评审候选（${a}）逐字不同，但互为同一提交的前缀/全长形态（同一提交）；请评审者自行确认这一点。`,
    };
  }
  return {
    review_candidate, evidence_candidate, commit_identity: "different", verdict: "mismatch",
    note: `⚠️ 证据记录的候选（${b}）与本次评审的候选（${a}）不是同一个提交：随附证据可能来自另一个候选，不得直接用于本候选的结论。`,
  };
}

/** 一对 commit 是否「指向同一提交」（`abc1234` 与全长 SHA 是正常差异，不算不同源）。 */
function sameOrPrefixCommit(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  const shaLike = /^[0-9a-f]{7,40}$/;
  if (!shaLike.test(x) || !shaLike.test(y)) return false;
  return x === y || x.startsWith(y) || y.startsWith(x);
}

/** 存证候选出处的人话（缺省/未知来源 ⇒ 返回 null，不渲染）。 */
export function renderReviewEvidenceCandidateOrigin(origin: string | null): string | null {
  const o = String(origin ?? "").trim();
  if (!o) return null;
  const label = o === "evidence-block"
    ? "证据段（随存证落盘的 `candidate=` 标签）"
    : o === "results-header"
      ? "结果文件机器头的 `candidate_sha`"
      : o === "none"
        ? "无（结果文件里没有任何候选存证）"
        : o === "no-results-file"
          ? "无（本次 attempt 没有结果文件）"
          : o === "collect-failed"
            ? "无（机器采集失败）"
            : `未知来源（${o}）`;
  return `- 存证候选的出处：${label}。`;
}

/**
 * 「现场值」标注行（P1④ 的呈现层）。
 *
 * 现采的 `git rev-parse HEAD` 回答的是「**现在**执行树的 HEAD 是什么」，与「写那份存证那一刻的
 * 候选」是两个不同的东西。两者混为一谈，就会出现「显示 B 的改动却判 match」。
 * 因此这里只在**两者不同源**（或存证缺失）时把现场值单独写出，并明说它**不参与**判定。
 */
export function renderReviewLiveCandidateLine(
  c: ReviewCandidateConsistency,
  liveCandidate: string | null,
): string {
  const live = String(liveCandidate ?? "").trim();
  if (!live || isNotCollectedMarker(live)) return "- 现场值：未采集（本次未能读到执行树当前的 HEAD）。";
  const head = `- 现场值（现采当前执行树 HEAD，**不是存证**，不参与本段一致性判定）：${live}`;
  const rec = c.evidence_candidate;
  const recCand = rec && rec.includes("..") ? rec.split("..").pop()!.trim() : rec;
  if (!recCand || isNotCollectedMarker(recCand) || /^unknown$/i.test(recCand)) {
    return `${head}；存证缺失 ⇒ 二者无法比对（verdict=${c.verdict}），现场值不得当作存证使用。`;
  }
  if (sameOrPrefixCommit(live, recCand)) {
    return `${head}；与存证候选指向同一提交，但仍是两个来源，以存证为准进行复核。`;
  }
  return `${head}；⚠️ 与存证候选（${recCand}）**不同源**：存证之后工作区 HEAD 已变化，存证与本次评审候选的一致性仍以存证那一列为准。`;
}

/** 渲染候选一致性行（评审输入「已采集证据」段的末三条）。 */
export function renderReviewCandidateConsistency(c: ReviewCandidateConsistency): string {
  return [
    `- 候选逐字比对：review_candidate=${c.review_candidate ?? "(缺失)"} evidence_candidate=${c.evidence_candidate ?? "(缺失)"} commit_identity=${c.commit_identity} verdict=${c.verdict}`,
    `- 说明：${c.note}`,
  ].join("\n");
}

/**
 * 「diff 规模量的是谁」标注行（g-695 P1④②；负责人原话：「建议显式区分」）。
 *
 * 这是 P1④「判定不能混用现场值」的**展示面**同一条原则：`git.changed_paths` / `git.change_scale`
 * 是两个裸数字，评审者看到的「这次改了 12 个文件」究竟量的是**被测候选**，还是跑评审那一刻的
 * **工作区 HEAD**，此前无从判断。现在把区间端点与候选档次直接写出来，三档明说：
 *
 *  - `frozen` / `legacy-frozen`：diff 基于**请求评审的候选**（存证值）⇒ 可以据此下结论；
 *  - `live`：diff 基于**现场 HEAD**（现场值，非被测候选）⇒ 显式标注，要求评审者以候选为准；
 *  - `none` / 未知：diff 未采集。
 *
 * 与 `renderReviewLiveCandidateLine` 的分工：那条讲**判定**用的候选从哪来，这条讲**展示**的
 * 规模量的是谁。两条都写，评审者才能同时知道「比对是存证对存证」和「我这个数字量的是谁」。
 */
export function renderReviewDiffBasisLine(
  basis: DiffBasis | null | undefined,
  reviewCandidate: string | null,
): string {
  const cand = String(reviewCandidate ?? "").trim() || null;
  if (!basis) {
    return "- diff 规模来源：未标注（本次采集没有记录 diff 区间，无法判断量的是哪个候选）——不得据此判断改动规模。";
  }
  const src = String(basis.candidate_source ?? "unknown");
  const range = `${basis.baseline || "unknown"}..${basis.candidate || "unknown"}`;
  const headline = `- diff 规模来源（git.changed_paths / git.change_scale 量的是谁）：区间 ${range}，候选来源=${src}`;
  // 档次 ①：diff 基于存证候选。
  if (src === "frozen" || src === "legacy-frozen") {
    const sameAsReview = cand && basis.candidate ? sameOrPrefixCommit(cand, basis.candidate) : false;
    const how = src === "frozen" ? "收尾时固化的 candidate_commit" : "存量记录字段（commit/candidate_sha）";
    return sameAsReview
      ? `${headline}；取自 ${how} ⇒ 量的是**请求评审的候选**（${basis.candidate}），与 review_candidate 同一提交，可作为本次改动的规模。`
      : `${headline}；取自 ${how} ⇒ 量的是**存证候选**（${basis.candidate}），⚠️ 与本次 review_candidate（${cand ?? "(缺失)"}）不是同一提交：该规模描述的是另一份候选，不得当作本次改动的规模。`;
  }
  // 档次 ②：diff 基于现场 HEAD —— 必须显式标注「现场值，非被测候选」（与 liveCandidate 同款）。
  if (src === "live") {
    const rangeIsReview = cand && basis.candidate ? sameOrPrefixCommit(cand, basis.candidate) : false;
    return rangeIsReview
      ? `${headline}；⚠️ **现场值，非被测候选**：该区间用的是采集那一刻执行树的 \`git rev-parse HEAD\`（恰好与 review_candidate 指向同一提交，但仍不是随存证落盘的值）；复核改动的规模请以 review_candidate 与基线自行 \`git diff\` 为准。`
      : `${headline}；⚠️ **现场值，非被测候选**：该区间用的是采集那一刻执行树的 \`git rev-parse HEAD\`（${basis.candidate ?? "unknown"}），而本次评审的是 ${cand ?? "(缺失)"}——存证之后工作区 HEAD 已变化，**这个规模不是本次改动的规模**，请以 review_candidate 与基线 \`git diff\` 自行核对。`;
  }
  // 档次 ③：候选没采到 ⇒ diff 未采集（不得留白也不得显示 0）。
  return `${headline}；候选未采集 ⇒ diff 未采集，本次**没有**任何可比对的改动规模（不是「没有改动」）。`;
}

/**
 * 「需要独立判断」段的**固定四项**（roadmap 原文；唯一文案源）。
 *
 * 为什么钉死在这里而不写进资产：这四项是**产品行为**（判据 4/5 的落点），且必须逐字稳定，
 * 评审输入由代码渲染 ⇒ 资产改写不会让它们悄悄消失。最后一条「不得视为无需复核」是同一条
 * 纪律的正向表述：本段是**待核实的材料**，不是已确认的结论。
 */
export const REVIEW_INDEPENDENT_JUDGMENT_ITEMS: readonly string[] = [
  "实现是否满足判据（逐条给出结论与证据）；",
  "是否存在遗漏的边界条件（未覆盖的输入、错误分支、兼容路径）；",
  "证据是否与候选一致（上段的对账与候选逐字比对是否成立，自行复核）；",
  "是否存在回归风险（既有行为、其他目标、发布面）。",
];

/** 「需要独立判断」段的固定尾句：本段材料**不是**结论，评审仍须自己查。 */
export const REVIEW_INDEPENDENT_JUDGMENT_NOTE =
  "本节材料是**待核实的输入**，不是评审结论：请自行检查代码与关键证据（git 差异、测试、判据对应），不要仅凭本节下判。";

/** g-744：评审输入里的「测试门禁凭证」决策（可复用 / 拒绝复用 + 原因与来源）。 */
export interface ReviewTestGateCredentialInput {
  reusable: boolean;
  credential_id: string | null;
  level: string | null;
  command: string | null;
  candidate_commit: string | null;
  environment_fingerprint: string | null;
  log_ref: string | null;
  summary: string;
  reasons: Array<{ code: string; detail: string }>;
  /** 该目标当前的门禁执行/复用计数（三角色可核对，判据 4）。 */
  counts?: { executions_total: number; reuses_total: number; rejections_total: number; by_role: Record<string, { executions: number; reuses: number; rejections: number }> } | null;
  /** g-760 att-005：当前所需层级（未提供时不渲染）。 */
  required_level?: string | null;
  /** g-760 att-005：本目标全部凭证按树身份（commit/tree）归并的已测层级记录（reviewer/supervisor 同源）。 */
  tested_trees?: TestGateTestedTree[] | null;
}

/** g-760 att-005：渲染「树 × 层级已测记录」段（reviewer 提示词与主管侧同源事实）。 */
export function renderTestGateTestedTrees(trees: TestGateTestedTree[] | null | undefined): string {
  if (!trees) return "";
  const lines: string[] = ["### 树 × 层级已测记录（凭证真源；reviewer 与 supervisor 同源）", ""];
  if (trees.length === 0) {
    lines.push("- 尚无本目标的已落盘凭证：没有已测记录（未产凭证的裸测试无机器记录，不算「已测」）。");
    lines.push("");
    return lines.join("\n");
  }
  const kindLabel = (t: TestGateTestedTree): string => {
    if (t.kind === "candidate") return `候选树（attempt ${t.attempts.join(",") || "?"}）`;
    if (t.kind === "workspace-head") return "共享工作区 HEAD（合并后/最终树）";
    return "其他树（合并后/最终/未登记为候选的树）";
  };
  lines.push("- 判定口径：同树同层已测且凭证有效 ⇒ 不重复实跑（核对凭证与记录即可）；新树（不同 commit/tree，如合并后/最终树）或层级不足才需跑；仅在发现遗漏、具体风险或证据不可核验时针对性补测，并在报告写明缺口、原因与命令。未产凭证的裸测试无机器记录，不算「已测」。");
  for (const t of trees) {
    lines.push(`- 树 commit=${t.commit} tree=${t.tree} [${kindLabel(t)}]`);
    for (const r of t.records) {
      lines.push(`  - 层级=${r.level} 结果=${r.clean_pass ? "有效通过(clean-pass)" : "无效/未通过"} pass/fail/skip/cancel/todo=${r.pass}/${r.fail}/${r.skip}/${r.cancel}/${r.todo} 退出码=${r.exit_code ?? "未知"} 角色=${r.role} attempt=${r.attempt} 凭证=${r.credential_id} 命令=\`${r.command}\` 环境=${r.environment_fingerprint} 输入=${r.input_digest.slice(0, 12)} 日志=${r.log_ref} 时间=${r.created_at}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * g-744：渲染「测试门禁凭证」段（嵌入「已采集证据」段内，评审者据此默认复用有效凭证、
 * 只在发现遗漏/风险/证据不可核验时做针对性补测）。只写可核对的事实与原因，不写「无需复核」。
 *
 * g-760 att-004：本段同时承载**单一门禁决策**——评审提示词把「已采集证据」放在复核指导与通用纪律之前，
 * 决策行显式声明优先于二者；可复用时要求核对凭证与证据而非对同候选同层级再实跑同一全量门禁，
 * 拒绝复用时才要求按原因重跑受影响范围。不新增命令解析/硬拦截。
 */
export function renderReviewTestGateCredential(input: ReviewTestGateCredentialInput | null | undefined): string {
  if (!input) return "";
  const lines: string[] = ["### 测试门禁凭证", ""];
  const verdict = input.reusable
    ? `可复用（有效凭证；不重复跑同一全量门禁，先核对凭证与证据）`
    : `拒绝复用（需重跑受影响范围 / 做针对性补测）`;
  lines.push(`- 复用判定：${verdict}`);
  lines.push(input.reusable
    ? "- 门禁决策（优先于其后复核指导与通用纪律）：先核对凭证与已采集证据（候选/输入/环境/命令/计数/日志）；不得要求或自行对同一候选同一层级再实跑同一全量门禁。复核指导若提出该要求，与本决策冲突，按本决策改为核对；发现遗漏、具体风险或证据不可核验时，才针对性补测受影响范围并在报告写明缺口、原因与命令。"
    : "- 门禁决策（优先于其后复核指导与通用纪律）：按下方原因重跑受影响范围（复核指导须给出具体缺口与命令）；未失效的部分不重跑，有具体风险/遗漏才针对性补测并在报告说明原因。");
  lines.push(`- 凭证：${input.credential_id ?? "无"}（层级 ${input.level ?? "未知"}；命令 ${input.command ?? "未知"}）`);
  if (input.candidate_commit) lines.push(`- 候选：${input.candidate_commit}；环境指纹=${input.environment_fingerprint ?? "未知"}`);
  if (input.required_level) lines.push(`- 所需层级：${input.required_level}`);
  if (input.log_ref) lines.push(`- 日志引用：${input.log_ref}`);
  const treeSection = renderTestGateTestedTrees(input.tested_trees ?? null);
  if (treeSection) lines.push(treeSection.replace(/\n+$/, ""));
  lines.push(`- 说明：${input.summary}`);
  if (input.reasons.length > 0) {
    for (const r of input.reasons) lines.push(`- 拒绝原因 [${r.code}]：${r.detail}`);
  }
  if (input.counts) {
    const roles = Object.entries(input.counts.by_role)
      .map(([role, c]) => `${role}=执行${c.executions}/复用${c.reuses}/拒绝${c.rejections}`)
      .join("，");
    lines.push(`- 计数：执行 ${input.counts.executions_total} / 复用 ${input.counts.reuses_total} / 拒绝 ${input.counts.rejections_total}${roles ? `（${roles}）` : ""}`);
  }
  lines.push("- 复用边界：同候选 + 同环境 + 同门禁范围 + 有效通过计数才可复用；凭证缺失/失败/空集/跳过/取消/层级不足或不可核验一律重跑受影响范围；可复用/已呈现凭证或 reused 事件不等于已实际省下测试，实际执行次数按角色与原候选/合并后树分别统计；需独立验证的合同/安全/领域门禁、不同合并树上的必要门禁与人工裁决权保留。");
  lines.push("");
  return lines.join("\n");
}

/** 渲染完整的「已采集证据」+「需要独立判断」两段（评审输入的可复用单元）。 */
export function renderReviewEvidenceInput(opts: {
  facts: AttemptFactsCollection;
  collected_at: string;
  reviewCandidate?: string | null;
  /**
   * **存证**里记下的候选（判据 5 的比对对象）。只接受「随存证一起落盘的」值：
   * 证据段的 `candidate=` 标签，或结果文件机器头的 `candidate_sha`。
   * **不得**传现采的 `git rev-parse HEAD` —— 那是现场值，不是当时提交的证据（P1④）。
   */
  evidenceCandidate?: string | null;
  /** 存证候选的出处（`evidence-block` / `results-header` / `none` / `no-results-file`）；缺省不渲染出处行。 */
  evidenceCandidateOrigin?: string | null;
  /** 现采候选（现场值，**不参与判定**）；只用于显式标注「来源不同」。 */
  liveCandidate?: string | null;
  claimsText?: string | null;
  claimsOrigin?: string | null;
  /** 采集失败/无采集结果时的显式说明（此时 facts 仍须给出「未采集」形态，绝不用空代替）。 */
  unavailableReason?: string | null;
  /** g-744：测试门禁凭证的复用决策（缺省不渲染该段，旧调用方输出不变）。 */
  testGateCredential?: ReviewTestGateCredentialInput | null;
}): string {
  const lines: string[] = [];
  const why = String(opts.unavailableReason ?? "").trim();
  lines.push("## 已采集证据", "");
  if (why) lines.push(`- ${NOT_COLLECTED_MARKER}: ${why}`, "");
  lines.push(renderReviewCollectedFacts({ facts: opts.facts, collected_at: opts.collected_at }), "");
  lines.push("### 执行者自述（不是事实）", "");
  lines.push(renderReviewExecutorClaims({ text: opts.claimsText ?? null, origin: opts.claimsOrigin ?? null }), "");
  lines.push("### 候选一致性", "");
  const consistency = reviewCandidateConsistency({
    reviewCandidate: opts.reviewCandidate ?? null,
    evidenceCandidate: opts.evidenceCandidate ?? null,
  });
  lines.push(renderReviewCandidateConsistency(consistency), "");
  const originLine = renderReviewEvidenceCandidateOrigin(opts.evidenceCandidateOrigin ?? null);
  if (originLine) lines.push(originLine);
  lines.push(renderReviewLiveCandidateLine(consistency, opts.liveCandidate ?? null), "");
  // g-695 P1④②：diff 规模的来源（展示面同一条原则：现场值必须自报家门）。
  lines.push(renderReviewDiffBasisLine(opts.facts.diff_basis ?? null, opts.reviewCandidate ?? null), "");
  const gateSection = renderReviewTestGateCredential(opts.testGateCredential ?? null);
  if (gateSection) lines.push(gateSection.replace(/\n+$/, ""), "");
  lines.push("## 需要独立判断", "");
  for (const item of REVIEW_INDEPENDENT_JUDGMENT_ITEMS) lines.push(`- ${item}`);
  lines.push("");
  lines.push(REVIEW_INDEPENDENT_JUDGMENT_NOTE);
  return lines.join("\n");
}

/**
 * 生成只读复核子代理 (Reviewer) 提示词（g-242；g-436 扩展为「无作者偏见」的独立评审材料包）。
 *
 * g-436 的两条硬约束（负责人裁决：只接线与可见化，不做硬阻断）：
 * 1. **绑定到明确候选**：`candidateSha` / `baselineSha` / `reviewWorkspace` / `changedPaths` 由调用方
 *    （真实入口）从 Git 解析后注入——评审对象是**某个 commit**，不是「最新代码」这种无锚点描述。
 * 2. **不 fork 作者上下文**：只主动注入目标定义与负责人约束原文、判据原文、候选/基线 SHA、审查范围
 *    与报告骨架，外加（g-695）**已采集证据**与**执行者自称**两段。**不注入**作者的 attempt prompt、
 *    目标评论与返工叙事；因此旧版「请读整个 goal.md」的隐含做法被替换为把定义正文内联进来
 *    （`goal.md` 的评论小节含作者/主管讨论，读取即等于注入作者上下文）。
 *    g-695 对「作者结果」的注入是**受限的**：结果文件只以两种形貌进入输入——机器采集的 Facts
 *    （带 `source=` / `method=`）与明确标注「执行者声称」的自述（见 {@link renderReviewExecutorClaims}），
 *    作者自报的 PASS 绝不以结论句出现。
 *
 * 诚实边界：工具白名单（role=reviewer）与本文的纪律文字都是**正常工具通道**的约束，
 * 不是 shell 沙箱，也不能阻止有本地权限的进程绕行；安全边界遵循单用户 owner-trusted 模型。
 */
export function formatReviewPrompt(opts: {
  goalId: string;
  attemptId: string;
  goalRel: string;
  criteria?: string[];
  guidance?: string | null;
  language?: "zh" | "en";
  /** g-473：解析出的 shell 工具名（reviewer 的只读 shell 权限与纪律文案点名它）；
   *  缺省按平台回落解析（win32→pwsh，否则 bash）——绝不硬编码某一个平台的名字。 */
  shellTool?: string | null;
  /** g-436：被审查的候选 commit（完整 SHA 或可解析引用）。 */
  candidateSha?: string | null;
  /** g-436：候选的基线 commit（用于 `git diff <baseline> <candidate>`）。 */
  baselineSha?: string | null;
  /** g-436：目标标题（目标定义的一部分）。 */
  goalTitle?: string | null;
  /** g-436：目标描述原文（本项目约定：负责人约束与裁决写在目标描述里）。 */
  goalDescription?: string | null;
  /** g-436：评审工作区绝对路径（复用作者 attempt 的既有工作树，不新建评审树）。 */
  reviewWorkspace?: string | null;
  /** g-436：审查范围（`git diff --name-only <baseline> <candidate>` 的文件清单）。 */
  changedPaths?: string[] | null;
  /**
   * g-695：**已采集证据**（紧凑评审输入的第一半）。
   *
   * 由调用方从原子真源实测采得（`collectAttemptFacts`）；本函数**只渲染**，不采集、不推断。
   * 缺省（旧调用方）⇒ 渲染一行显式 `NOT_COLLECTED: 本次派发未提供已采集证据`，
   * **绝不用空白或「无问题」代替**——「没提供」与「没有证据」必须长得不一样。
   */
  evidence?: {
    facts: AttemptFactsCollection;
    collected_at: string;
    /** 采集失败时的显式原因（非空 ⇒ 首行写 `NOT_COLLECTED: <原因>`）。 */
    unavailable_reason?: string | null;
  } | null;
  /**
   * g-695：证据记录里记下的候选（判据 5 的比对对象）。
   *
   * 只接受**随存证落盘**的值（证据段的 `candidate=<baseline>..<candidate>` 标签）；与
   * `candidateSha` 逐字比对，不一致即 `verdict=mismatch`。
   *
   * ⚠️ 无证据段时**不得**用现采的 `git.candidate_commit` 顶替（P1④：拿现场冒充存证会让
   * 「证据缺失 + HEAD 已变」仍判 `match`）。没有存证 ⇒ 传 `null` ⇒ `verdict=unknown`。
   */
  evidenceCandidate?: string | null;
  /** 存证候选的出处（`evidence-block` / `results-header` / `none` / `no-results-file`）。 */
  evidenceCandidateOrigin?: string | null;
  /** 现采候选（现场值；只标注来源不同，**不参与**一致性判定）。 */
  liveCandidate?: string | null;
  /** g-744：测试门禁凭证复用决策（缺省不渲染该段）。 */
  testGateCredential?: ReviewTestGateCredentialInput | null;
  /**
   * g-695：执行者自述原文（判据 3：**只**以「执行者声称 X」形貌出现）。
   *
   * 传 `null`/省略 ⇒ 渲染「本项执行者未提供任何自述」；绝不把缺失当「无风险」。
   */
  executorClaims?: string | null;
  /** 自述出处说明（例如 `results-att-001.md 的执行报文段`）。 */
  executorClaimsOrigin?: string | null;
}): string {
  const candidate = opts.candidateSha?.trim() || null;
  const baseline = opts.baselineSha?.trim() || null;
  const workspace = opts.reviewWorkspace?.trim() || null;
  const description = opts.goalDescription?.trim() || null;
  const paths = (opts.changedPaths ?? []).filter((p) => typeof p === "string" && p.trim() !== "");
  // g-473：文案里的 shell 名一律走解析结果（无显式值时按平台回落），不再硬编码 bash。
  const shellTool = opts.shellTool?.trim() || resolveShellTool().name || "shell";
  // 判据原文（criteriaItems）通常已带 `1. ` 序号：注入时剥掉，避免出现「1. 1. 判据…」这种失真编号。
  const stripOrdinal = (s: string) => String(s).replace(/^\s*\d+\s*[.、)]\s*/, "");
  const lang: "zh" | "en" = opts.language === "en" ? "en" : "zh";
  const isEn = lang === "en";

  // ---- 变量与装配（留在代码）：目标/attempt 身份、候选与基线 SHA、评审工作区、目标定义原文、
  //      判据原文（剥序号）、审查范围、复核指导。**材料隔离不受影响**：注入的仍是同一批字段，
  //      作者的 attempt prompt / 结果文件 / 自报 PASS / 评论 / 返工叙事一律不注入。
  // 每个可选块自带**前导空行**（`\n\n` 前缀），使资产里的占位符独占一行时：有值时等价于原
  // 「空行 + 块」，无值时被替换为空串、不残留空行 —— 与搬迁前逐字节同形。
  /** 组装「标签行 + 正文」块：有值时前置换行分隔；无值返回空串。 */
  const block = (text: string | null): string => (text ? "\n\n" + text : "");
  const titleLine = opts.goalTitle?.trim() ? (isEn ? `Goal title: ${opts.goalTitle.trim()}` : `目标标题：${opts.goalTitle.trim()}`) : null;
  const candidateLine = candidate ? (isEn ? `Candidate commit under review: ${candidate}` : `被审查的候选 commit：${candidate}`) : null;
  const baselineLine = baseline ? (isEn ? `Baseline commit: ${baseline}` : `基线 commit：${baseline}`) : null;
  const workspaceLine = workspace
    ? (isEn
      ? `Review workspace (existing attempt worktree, do not create a new one): ${workspace}`
      : `评审工作区（复用既有 attempt 工作树，不要新建评审树）：${workspace}`)
    : null;
  const descriptionBlock = description
    ? block(isEn ? `**Goal definition (verbatim; includes the owner's constraints)**:\n${description}` : `**目标定义（原文，含负责人约束）**：\n${description}`)
    : "";
  const criteriaBlock = opts.criteria && opts.criteria.length > 0
    ? block(
      (isEn ? "**Acceptance criteria (verbatim)**:\n" : "**验收判据（原文）**：\n") +
      opts.criteria.map((item, i) => `${i + 1}. ${stripOrdinal(item)}`).join("\n"),
    )
    : "";
  const scopeBlock = paths.length > 0
    ? block(
      (isEn
        ? `**Review scope (${paths.length} changed path(s) between baseline and candidate)**:\n`
        : `**审查范围（基线→候选共 ${paths.length} 个变更路径）**：\n`) +
      paths.map((p) => `- ${p}`).join("\n"),
    )
    : "";
  // g-760 att-004：有测试门禁凭证段时，复核指导显式从属于那段单一门禁决策（决策段在模板中先于本段）。
  const gateDecisionPresent = opts.testGateCredential != null;
  const guidanceLabel = isEn
    ? `**Review guidance${gateDecisionPresent ? " (subordinate to the test gate decision above)" : ""}**`
    : `**复核指导${gateDecisionPresent ? "（从属：以上方「测试门禁凭证」决策为准）" : ""}**`;
  const guidanceBlock = opts.guidance?.trim()
    ? block(`${guidanceLabel}${isEn ? ": " : "："}${opts.guidance.trim()}`)
    : "";
  // ---- g-695：紧凑评审输入（已采集证据 + 需要独立判断）----
  // 放在判据/范围之后、复核指导之前（g-760 att-004）：候选绑定与判据在前，单一门禁决策与证据紧随，
  // 评审者先看到「评什么」与「门禁怎么办」再看到专项指导。采集缺失时不省略整块。
  // 采集缺失（旧调用方 / 采集失败）不省略整块：渲染为显式 `NOT_COLLECTED: <原因>` 行。
  const evidenceInput = opts.evidence?.facts
    ? renderReviewEvidenceInput({
      facts: opts.evidence.facts,
      collected_at: opts.evidence.collected_at,
      reviewCandidate: candidate,
      evidenceCandidate: opts.evidenceCandidate?.trim() || null,
      evidenceCandidateOrigin: opts.evidenceCandidateOrigin ?? null,
      liveCandidate: opts.liveCandidate ?? null,
      claimsText: opts.executorClaims ?? null,
      claimsOrigin: opts.executorClaimsOrigin ?? null,
      unavailableReason: opts.evidence.unavailable_reason ?? null,
      testGateCredential: opts.testGateCredential ?? null,
    })
    : renderReviewEvidenceInput({
      facts: emptyFactsCollection("本次派发未提供已采集证据"),
      collected_at: "",
      reviewCandidate: candidate,
      evidenceCandidate: opts.evidenceCandidate?.trim() || null,
      evidenceCandidateOrigin: opts.evidenceCandidateOrigin ?? null,
      liveCandidate: opts.liveCandidate ?? null,
      claimsText: opts.executorClaims ?? null,
      claimsOrigin: opts.executorClaimsOrigin ?? null,
      unavailableReason: "本次派发未提供已采集证据（调用方未注入采集结果）——凡未在此列出的事项均为未知。",
      testGateCredential: opts.testGateCredential ?? null,
    });
  const evidenceBlock = block(evidenceInput);

  // ---- 固定正文（材料边界 / 报告骨架 / 只读审查纪律与工具权限）= 资产唯一真源。
  //  `{{conclusionExamples}}` 取自 REVIEW_CONCLUSION_EXAMPLE_*（与 parseReviewConclusion 同源，
  //  机器契约常量由代码注入，不写死在资产里）；`{{shellTool}}` 为平台解析结果。
  const template = readCorePromptAsset("review-task", lang).replace(/\n+$/, "");
  return fillPromptTemplate(template, {
    goalId: opts.goalId,
    attemptId: opts.attemptId,
    goalRel: opts.goalRel,
    goalTitleLine: titleLine ? "\n" + titleLine : "",
    candidateLine: candidateLine ? "\n" + candidateLine : "",
    baselineLine: baselineLine ? "\n" + baselineLine : "",
    workspaceLine: workspaceLine ? "\n" + workspaceLine : "",
    descriptionBlock,
    criteriaBlock,
    scopeBlock,
    guidanceBlock,
    evidenceBlock,
    conclusionExamples: isEn ? REVIEW_CONCLUSION_EXAMPLE_EN : REVIEW_CONCLUSION_EXAMPLE_ZH,
    shellTool,
  });
}


/** 宿主能力探测结论的来源闭集（判据 3：能力必须**实测**，不得假设）。 */
export const HOST_CAPABILITY_PROBE_SOURCES = [
  "runtime:executed",
  "runtime:not_executed",
] as const;
export type HostCapabilityProbeSource = (typeof HOST_CAPABILITY_PROBE_SOURCES)[number];

/**
 * 宿主**测试命令采集能力**的探测结论。
 *
 * 为什么宿主事实不在 core 里直接采：core（`domain/*` 与 `ops.ts`）运行在**插件进程**里，
 * 它看不到子代理在 `bash` 工具里敲了什么 —— `bash` 是宿主的内建工具，其执行不经过
 * dsh-graph。插件能观察到的只有两类间接面：
 *   ① `ctx.subprocess.spawn()` 的 `done: Promise<SubprocessOutcome>`（**结构化** `exitCode`）；
 *   ② durable 会话日志里的 `tool/call` / `tool/result` 事件（`data.message.content[].text`
 *      + `isError`）—— **没有** `exitCode` 字段。
 * 因此「测试命令及退出码」能不能进 Facts，取决于宿主是否把①的实际执行结果交给本插件，
 * 这必须**实测**：探针跑一条真实命令并读回 `exitCode`，成功才置 `structured: true`。
 *
 * `structured: false` ⇒ 下游一律 {@link notCollected}（判据 3：标未采集，留空/猜测都算违规）。
 * 注意 ② 那条路即使能读到 `[exit code: 7]` 这样的**文本**也**不得**提升为事实：
 * 从自然语言里正则抠退出码正是本目标禁止的冒充路径（判据 5）。
 */
export interface HostTestCapabilityProbe {
  /** 是否真的跑过探针（`runtime:not_executed` 时下面的字段恒为 false/null）。 */
  source: HostCapabilityProbeSource;
  /** 宿主是否提供了**结构化**退出码通道（实测通过才 true）。 */
  structured: boolean;
  /** 探针命令（实测原文；未执行时 null）。 */
  probe_command: string | null;
  /** 探针观测到的退出码（未执行或失败时 null）。 */
  probe_exit_code: number | null;
  /** 探测时间（ISO 8601；未执行时 null）。 */
  probed_at: string | null;
  /** 探测结论的一句话说明（`structured:false` 时即读取方看到的未采集原因）。 */
  detail: string;
}

/** 未执行探测时的缺省结论（= 未采集，原因可见）。 */
export function hostCapabilityNotProbed(detail = "宿主能力未探测：调用方没有执行探针"): HostTestCapabilityProbe {
  return {
    source: "runtime:not_executed",
    structured: false,
    probe_command: null,
    probe_exit_code: null,
    probed_at: null,
    detail,
  };
}
