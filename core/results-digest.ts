// extracted from core/ops.ts (g-746)

import { EVIDENCE_BLOCK_BEGIN, EVIDENCE_BLOCK_END } from "./domain/evidence.ts";
import { REPORT_BLOCK_BEGIN, REPORT_BLOCK_END } from "./domain/report.ts";
import { LIFECYCLE_BLOCK_BEGIN, LIFECYCLE_BLOCK_END } from "./domain/lifecycle.ts";
import { ARCHIVE_BLOCK_BEGIN, ARCHIVE_BLOCK_END } from "./domain/archive.ts";
import { basename } from "node:path";
import { criteriaAndBoundaryCounts, isCriterionVerified } from "./model.ts";
import { createHash } from "node:crypto";
export const GOAL_RESULTS_MAX_BYTES = 128 * 1024;
/** g-374 F2：单次目标详情投影（summary + attempts）的**总量**上限；超出部分不下发（omitted 计数）。 */
export const GOAL_RESULTS_READ_TOTAL_MAX_BYTES = 2 * 1024 * 1024;
/** g-374 F2：`results.md` 本体文件名（写死；路径唯一真源见 {@link goalResultsSummaryFile}）。 */
export const RESULTS_SUMMARY_NAME = "results.md";
/** g-374 F2：历史归档文件名前缀（写死）。归档名形如 `results-archive-YYYYMMDDTHHMMSS.md`
 *  （同一秒内多次归档追加 `-2`/`-3`…），必须被 attempt 结果投影正则 `results-(?!archive-)` 排除。 */
export const RESULTS_ARCHIVE_PREFIX = "results-archive-";
/** g-374 F2：归档文件名（含同秒冲突后缀）的可枚举正则。 */
export const RESULTS_ARCHIVE_PATTERN = /^results-archive-\d{8}T\d{6}(?:-\d+)?\.md$/;
/** g-374 F2：关键决策段里单条评论的字数上限（g-504 起只用于「值得注意」单行摘录）。 */
const GOAL_RESULTS_COMMENT_MAX_CHARS = 600;

/**
 * g-504 去冗余瘦身契约常量（确定性 `results.md` 的体积下限来源）。
 *
 * 负责人反馈：旧版把评论区（N×600 字）、最近指令原文（3000 字）、30 条事件时间线**整体搬运**进
 * 「完成摘要」Tab，而这三者本就在目标弹窗的「详情」「活动」Tab 展示 ⇒ 中长目标体积膨胀到 26–94 KB。
 * 故本文只保留终态交付快照，并给每类单行摘录一个**可断言的字数上限**（不再有 directive / 时间线节）。
 */
/** 「值得注意」单条评论的字数上限（旧版同一事实还被全量评论节重复一次）。 */
export const GOAL_RESULTS_NOTABLE_MAX_CHARS = 200;
/** 返工 handoff 的失败/约束单行字数上限。 */
const GOAL_RESULTS_HANDOFF_MAX_CHARS = 240;
/** g-504：材料包里最多列出多少条「值得注意」评论（旧版 8 条全文 ⇒ 摘要复述评论拉扯）。 */
export const GOAL_RESULTS_DIGEST_COMMENT_MAX = 4;

/**
 * 中长目标确定性正文的体积上限（判据 1：显著降低至 5 KB 以内）。
 *
 * 口径说明：判据的「≤5KB」以**正文**（`buildGoalResultsSummary` 产出的 body）计；`results.md`
 * 落盘时另加机器头 + 覆盖说明 + 标题前缀（固定约 1 KB，与目标长度无关），故 `bytes` 允许略高于 5 KB。
 * 本常量是**守卫上限**：正文超限即判红（防未来回归把评论/时间线重新倾倒回来）。
 */
export const GOAL_RESULTS_BODY_MAX_BYTES = 5 * 1024;

/** 单行化（段内文本统一压平，避免历史文本里的换行破坏摘要版面）。 */
export function oneLine(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

/** 按字数截断并显式标注（不静默丢信息）。 */
export function truncateChars(text: string, max: number): string {
  const s = String(text ?? "");
  return s.length <= max ? s : `${s.slice(0, max)}…（已截断 ${s.length - max} 字）`;
}

/** 结果摘要正文里的「首句」：跳过覆盖说明（`>`）与标题行后的第一行实质文本。 */
/**
 * 剥掉结果文件里**引擎写入的机读段落**（g-690 证据段 + g-692 执行报文段），只留子代理正文。
 *
 * 为什么必须共用一份实现：交付快照的「首句」与摘要 digest 的「交付报文」都必须只含人话正文；
 * 两处各写一份剥离逻辑，只要新增第三类机器段落就会漏掉一处 —— 那正是 g-692 落地时
 * 「交付快照首行变成 `## 执行报文（三段）…`」的直接原因。
 */
export function stripMachineBlocks(source: string): string {
  let out = String(source ?? "");
  for (const [beginMarker, endMarker] of [
    [EVIDENCE_BLOCK_BEGIN, EVIDENCE_BLOCK_END],
    [REPORT_BLOCK_BEGIN, REPORT_BLOCK_END],
    // g-693：生命周期段同样是机读段落（phase/turn_ended/delivery_ok 不是"成果摘要"）。
    [LIFECYCLE_BLOCK_BEGIN, LIFECYCLE_BLOCK_END],
    // g-694：归档状态段同理（state/gaps 是归档读数，不是成果摘要）；这里是**唯一**剥离点，
    // 新增段落只改这一处 —— 否则交付快照首行会变成 `- state: ...`。
    [ARCHIVE_BLOCK_BEGIN, ARCHIVE_BLOCK_END],
  ] as const) {
    let begin = out.indexOf(beginMarker);
    while (begin !== -1) {
      const end = out.indexOf(endMarker, begin);
      out = end === -1
        ? out.slice(0, begin)
        : out.slice(0, begin) + out.slice(end + endMarker.length);
      begin = out.indexOf(beginMarker);
    }
  }
  return out;
}

function goalResultsFirstLine(body: unknown): string | null {
  // g-690/g-692：机器段落不是"成果摘要"——摘要首行必须是正文里的第一句人话。
  // 因此跳过整个机读段落（起止标记之间的内容），否则交付快照会显示 `<!-- dsh-graph:evidence ...`。
  for (const raw of stripMachineBlocks(String(body ?? "")).split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith(">") || line.startsWith("#") || line.startsWith("<!--")) continue;
    return truncateChars(line, 160);
  }
  return null;
}

/**
 * g-374 F2（负责人反馈）：摘要主体必须**结合目标详情**回答「涉及哪些改动 / 有什么影响 / 什么值得注意」，
 * 而不是复述卡片上已能看到的字段。下面的抽取器全部是**纯确定性关键词/结构规则**（不猜语义、不调模型），
 * 既服务于零 LLM 的兜底正文，也作为专用摘要子代理（LLM）的输入材料（digest）。
 */

/** 影响面/硬约束/值得注意的命中关键词（逐字引用命中行，不做语义改写）。 */
const RESULTS_IMPACT_PATTERN = /影响|约束|红线|禁止|不得|必须|非目标|兼容|下界|风险|注意|留档|张力|未验证|不宜|降级/;
/** 值得注意的评论/输出命中关键词（评审结论与已知风险）。 */
export const RESULTS_NOTABLE_PATTERN = /⚠️|注意|风险|阻塞|失败|未做|留档|张力|裁决|驳回|object|BLOCK|PASS|需|未验证|教训/;

/** 目标描述的小节骨架：`##`/`###` 标题或 `**加粗标题**：` 行 → 该节最多 `maxPoints` 条要点（逐字截断）。 */
export function goalResultsDescriptionSections(
  description: unknown,
  maxSections = 8,
  maxPoints = 3,
): Array<{ title: string; points: string[] }> {
  const out: Array<{ title: string; points: string[] }> = [];
  let cur: { title: string; points: string[] } | null = null;
  const flush = () => { if (cur && (cur.points.length > 0 || cur.title)) out.push(cur); cur = null; };
  for (const raw of String(description ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const h = /^#{1,6}[ \t]+(.*)$/.exec(line);
    if (h) { flush(); cur = { title: oneLine(h[1]), points: [] }; continue; }
    const bold = /^\*\*(.+?)\*\*[：:]?[ \t]*(.*)$/.exec(line);
    if (bold && oneLine(bold[1]).length <= 48) {
      flush();
      cur = { title: oneLine(bold[1]), points: oneLine(bold[2]) ? [truncateChars(oneLine(bold[2]), 220)] : [] };
      continue;
    }
    if (!cur) cur = { title: "目标概述", points: [] };
    if (cur.points.length < maxPoints) cur.points.push(truncateChars(oneLine(line).replace(/^[-*+][ \t]+/, ""), 220));
  }
  flush();
  return out.slice(0, maxSections);
}

/** 命中关键词的行（逐字引用、去重、限量）：用于「影响面与硬约束」「值得注意」。 */
export function goalResultsKeyLines(text: unknown, pattern: RegExp, max = 8): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of String(text ?? "").split("\n")) {
    const line = oneLine(raw).replace(/^[-*+][ \t]+/, "").replace(/^\*\*|\*\*$/g, "");
    if (!line || line.length < 4) continue;
    // 跳过文件级说明/引用块（如结果文件头的「> ⚠️ 本文件由机器生成…」），它们不是内容要点。
    if (line.startsWith(">") || line.startsWith("<!--")) continue;
    // 跳过纯小节标题（如「关键约束」）：命中关键词但无标点的短行不是要点本身。
    if (line.length <= 14 && !/[；;。，,：:！!？?]/.test(line)) continue;
    if (!pattern.test(line)) continue;
    const key = line.slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(truncateChars(line, 220));
    if (out.length >= max) break;
  }
  return out;
}

/** 反引号里的字面量（路径 / 命令 / 脚本名）：去重限量，按首次出现顺序。 */
export function goalResultsLiteralTokens(texts: Array<unknown>, max = 20): string[] {
  const looksLikePathOrCommand = (s: string) =>
    /(^|[\s"'(])(node|pnpm|npx|bash|sh|tsc|git|npm)\s/.test(s) ||
    /^[\w./@-]*\/[\w./@-]+$/.test(s) ||
    /^[\w.-]+\.(ts|js|mjs|cjs|md|json|ya?ml|sh|css|html)$/.test(s);
  const seen = new Set<string>();
  const out: string[] = [];
  const take = (raw: string) => {
    const token = oneLine(raw).replace(/^[（("'`\[]+/, "").replace(/[）)"'`\]，,。；;：:]+$/, "");
    // 路径/命令一律 ASCII（含中日韩文字的一律不是路径/命令，避免中文句子误命中）。
    if (!token || /[\u3400-\u9fff]/.test(token)) return false;
    if (seen.has(token) || !looksLikePathOrCommand(token)) return false;
    seen.add(token);
    out.push(token);
    return out.length >= max;
  };
  for (const text of texts) {
    const s = String(text ?? "");
    for (const m of s.matchAll(/`([^`\n]{2,140})`/g)) if (take(m[1])) return out;
    // 裸路径（core/ops.ts、dsh-graph-host/index.js、scripts/build.sh…）
    for (const m of s.matchAll(/(?:^|[^A-Za-z0-9_./-])((?:[\w.-]+\/)+[\w.-]+\.(?:ts|js|mjs|cjs|md|json|ya?ml|sh|css|html))/g)) if (take(m[1])) return out;
    // 裸命令（node --test …、pnpm build、bash scripts/build.sh、tsc --noEmit …）：只取 ASCII 词元，
    // 避免把「误加 git 跟踪」这类中文句子当成命令。
    for (const m of s.matchAll(/(?:^|[^A-Za-z0-9_./-])((?:node|pnpm|npx|npm|bash|sh|tsc|git)\s+[A-Za-z0-9_./*:@=+~-]+(?:\s+[A-Za-z0-9_./*:@=+~-]+){0,6})/g)) if (take(m[1])) return out;
  }
  return out;
}

/** 目标详情的**只读材料包**（专用摘要子代理（LLM）的输入；零 LLM 抽取）。 */
export interface GoalResultsDigest {
  goal: { id: string; title: string; type: string; status: string; version: string | null; blocked_reason: string | null };
  description_sections: Array<{ title: string; points: string[] }>;
  impact_lines: string[];
  attempts: Array<{
    id: string; brief: string | null; task_type: string | null; executor: string | null; result: string | null;
    state: string | null; baseline_commit: string | null; commit: string | null;
    acceptance_items: string[] | null; results_file: string | null; result_head: string | null;
    /** g-374 F5/F7：该 attempt 的**交回报文全文**（摘要的主要素材）；渲染期按 8 KiB 预算截取。 */
    result_full: string | null;
  }>;
  criteria: string[];
  comments: Array<{ ts: string; author: string; text: string }>;
  handoff: { failures: string | null; constraints: string | null; baseline: string | null; verification: string | null } | null;
  literals: string[];
}

/** 由 `goalDetail` 投影拼装材料包（纯读取；供摘要正文与专用子代理共用同一份事实来源）。 */
export function goalResultsDigest(detail: Record<string, any>): GoalResultsDigest {
  const meta = (detail?.meta ?? {}) as Record<string, any>;
  const attempts = Array.isArray(detail?.attempts) ? detail.attempts : [];
  const resultsFiles = Array.isArray(detail?.results?.attempts) ? detail.results.attempts : [];
  const comments = Array.isArray(detail?.comments) ? detail.comments : [];
  const criteria = Array.isArray(detail?.criteria_items) ? detail.criteria_items : [];
  const description = detail?.description;
  const handoff = detail?.handoff && typeof detail.handoff === "object" ? detail.handoff : null;
  const attemptRows = attempts.map((a: any) => {
    const wt = a?.worktree && typeof a.worktree === "object" ? a.worktree : null;
    const rf = resultsFiles.find((r: any) => oneLine(r?.attempt) === oneLine(a?.id)) ?? null;
    return {
      id: oneLine(a?.id) || "?",
      brief: a?.brief ? truncateChars(oneLine(a.brief), 400) : null,
      task_type: oneLine(a?.task_type) || null,
      executor: oneLine(a?.executor) || null,
      result: oneLine(a?.result) || null,
      state: oneLine(a?.status_state) || null,
      baseline_commit: a?.baseline_commit ? oneLine(a.baseline_commit) : null,
      commit: wt?.head ? oneLine(wt.head) : null,
      acceptance_items: Array.isArray(a?.acceptance_items) ? a.acceptance_items.map((x: unknown) => truncateChars(oneLine(x), 200)) : null,
      results_file: rf ? basename(String(rf.file ?? "")) : null,
      result_head: rf ? goalResultsFirstLine(rf.body) : null,
      // 摘要取自交回报文（F6 骨架规范）⇒ digest 必须带上正文；截取在渲染期统一按预算做。
      // g-692：**只带人话正文**——证据段 / 执行报文段是引擎写的机读事实，会随采集时刻漂移；
      // 把它们塞进摘要输入既挤占 8 KiB 预算，又诱导摘要子代理复述机器事实（旧 6 项报文的老毛病）。
      result_full: rf && typeof rf.body === "string" && stripMachineBlocks(rf.body).trim()
        ? stripMachineBlocks(rf.body).trim()
        : null,
    };
  });
  return {
    goal: {
      id: oneLine(meta.id) || "?",
      title: oneLine(meta.title) || "(无标题)",
      type: oneLine(meta.type) || "task",
      status: oneLine(meta.status) || "?",
      version: meta.version ? oneLine(meta.version) : null,
      blocked_reason: meta.blocked_reason ? oneLine(meta.blocked_reason) : null,
    },
    description_sections: goalResultsDescriptionSections(description),
    impact_lines: goalResultsKeyLines(description, RESULTS_IMPACT_PATTERN, 10),
    attempts: attemptRows,
    criteria: criteria.map((c: unknown) => oneLine(c)),
    comments: comments.map((c: any) => ({
      ts: oneLine(c?.ts) || "?", author: oneLine(c?.author) || "?",
      text: truncateChars(oneLine(c?.text), GOAL_RESULTS_COMMENT_MAX_CHARS),
    })),
    handoff: handoff
      ? {
        failures: handoff.failures ? truncateChars(oneLine(handoff.failures), 400) : null,
        constraints: handoff.constraints ? truncateChars(oneLine(handoff.constraints), 400) : null,
        baseline: handoff.baseline ? truncateChars(oneLine(handoff.baseline), 200) : null,
        verification: handoff.verification ? truncateChars(oneLine(handoff.verification), 400) : null,
      }
      : null,
    literals: goalResultsLiteralTokens([
      ...resultsFiles.map((r: any) => r?.body),
      ...comments.map((c: any) => c?.text),
      ...attemptRows.map((a: any) => a.brief),
      description,
    ], 20),
  };
}

export interface GoalResultsSummarySources {
  comments: number;
  directive: boolean;
  attempts: number;
  results_files: number;
  events: number;
}

export interface GoalResultsSummaryBuild {
  body: string;
  sources: GoalResultsSummarySources;
  source_hash: string;
}

/**
 * 由目标历史**零 LLM** 拼装 `results.md` 正文（g-504 精简版：交付快照 / 判据达成 / 证据引用 / 来源）。
 *
 * 数据源全部来自 `goalDetail(root, goalId)` 的既有只读投影：评论、最近指令、attempt 记录、
 * attempt 结果文件（`results-att-*.md`）与事件流。**不做任何语义判断**（判据是否达成只如实转述
 * goal.md 里的 `✅已验` 标记），因此不受 LLM 参与、也不可能引入 token 成本。
 *
 * **g-504 去冗余契约（负责人反馈：完成摘要 Tab 阅读负担极重）**：目标描述、判据原文、评论区、
 * 事件流本已在弹窗的「详情」「活动」Tab 展示，故本文**只保留终态交付快照**：
 *  - 不再全量倾倒评论区（`GOAL_RESULTS_COMMENT_MAX_CHARS` × N）、不再照搬 3000 字 directive 原文、
 *    不再列 30 条事件时间线（这些节已整体删除，取代为单行计数）；
 *  - 前序历史 attempt 只保留**单行紧凑索引**（attempt / commit / 终态 / 结果文件名），
 *    不再逐个展开长 brief 与验收项；
 *  - 同一事实（评论、brief）**不得跨小节重复出现**（旧版最多重复 3 次）。
 *  各节合计体积上限见 `GOAL_RESULTS_SUMMARY_*_MAX_CHARS`。
 */
export function buildGoalResultsSummary(detail: Record<string, any>, generatedAt: string): GoalResultsSummaryBuild {
  const meta = (detail?.meta ?? {}) as Record<string, any>;
  const comments = Array.isArray(detail?.comments) ? detail.comments : [];
  const attempts = Array.isArray(detail?.attempts) ? detail.attempts : [];
  const resultsFiles = Array.isArray(detail?.results?.attempts) ? detail.results.attempts : [];
  const archives = Array.isArray(detail?.results?.archives) ? detail.results.archives : [];
  const events = Array.isArray(detail?.events) ? detail.events : [];
  // 自指噪声：摘要**自身**的生成事件（goal.results_summary_written/_skipped）不进时间线与计数，
  // 否则「每次刷新都会改变下一份摘要的正文」⇒ source_hash 永不稳定、且内容自我污染。
  const visibleEvents = events.filter((e: any) => !String(e?.event ?? "").startsWith("goal.results_summary_"));
  const criteria = Array.isArray(detail?.criteria_items) ? detail.criteria_items : [];
  const directive = typeof detail?.directive === "string" && detail.directive.trim() ? detail.directive.trim() : null;
  const goalId = oneLine(meta.id) || "?";
  const title = oneLine(meta.title) || "(无标题)";
  const digest = goalResultsDigest(detail);

  const lines: string[] = [];

  // ---- g-504 att-002 修复：attempt 定序**唯一真源** ----
  // 事故形态（前序 attempt 已核实）：两个投影的**定序方向相反**，而本函数此前对二者分别下标取首 ——
  //   - `goalDetail.attempts` 来自 `readdirSync(attDir).sort()` ⇒ **升序**（att-001 在前）；
  //   - `detail.results.attempts` 来自 `goalResults()` 的 `sort(倒序)` ⇒ **降序**（att-002 在前）。
  // 于是 `attempts[0]`（最老）+ `resultsFiles[0]`（最新）被粗暴拼装，终态交付快照里的
  // attempt ID / commit / baseline 来自 att-001，而「结果文件」指向 `results-att-002.md`
  // ⇒ 三要素张冠李戴、首末倒置。
  // 修复：**先按 attempt id 显式归一定序**（与 `goalResults` 同源的倒序 = 最新优先），
  // 之后终态快照与证据引用的每一个字段都从**同一个已定序序列**里取（不再各自下标）。
  const attemptsNewestFirst = [...attempts].sort((a: any, b: any) =>
    String(oneLine(b?.id) ?? "").localeCompare(String(oneLine(a?.id) ?? "")),
  );
  const resultsFilesNewestFirst = [...resultsFiles].sort((a: any, b: any) =>
    String(oneLine(b?.attempt) ?? "").localeCompare(String(oneLine(a?.attempt) ?? "")),
  );

  // 终态交付快照 = **最新有效 attempt**。前序历史 attempt 只做单行索引，不再展开长 brief / 验收项（g-504）。
  // 交付三要素（attempt ID / commit+baseline / 结果文件）**必须同源**：三者都锚定到同一条
  // `newestAttempt` 实体，结果文件按 attempt id **精确匹配**（不是取序列首项）。
  const newestAttempt = attemptsNewestFirst[0] ?? null;
  const newestAttemptIdRaw = newestAttempt ? oneLine(newestAttempt.id) || "?" : null;
  const newestRow = newestAttemptIdRaw ? digest.attempts.find((x) => x.id === newestAttemptIdRaw) ?? null : null;
  const newestResultFile = newestAttemptIdRaw
    ? resultsFilesNewestFirst.find((r: any) => oneLine(r?.attempt) === newestAttemptIdRaw) ?? null
    : null;
  const verified = criteria.filter((c) => isCriterionVerified(String(c))).length;
  const dist: Record<string, number> = {};
  for (const a of attempts) {
    const k = `${oneLine(a?.result) || "?"}/${oneLine(a?.status_state) || "-"}`;
    dist[k] = (dist[k] ?? 0) + 1;
  }

  // ---- 交付快照（唯一主体：终态交付成果；不复述卡片字段，不倾倒评论/指令/事件）----
  lines.push("## 交付快照", "");
  const overview = digest.description_sections.find((s) => s.points.length > 0)?.points[0] ?? null;
  lines.push(`- 改动概要：${overview ?? "（目标描述为空，无法从详情提炼改动概要）"}`);
  // 终态 attempt 的交付首句（来自其结果文件）优先于 brief —— 它是**终态交付成果**本身。
  // g-504 att-002：ID 直接取自已定序实体自身（不再回退到未定序的 `attempts[0]`），与下方
  // commit / baseline / 结果文件同源同实体。
  const newestAttemptId = newestAttemptIdRaw;
  const deliverLine = newestRow?.result_head ?? newestRow?.brief ?? null;
  lines.push(`- 终态交付（${newestAttemptId ? `attempt=\`${newestAttemptId}\`` : "无 attempt"}）：${deliverLine ?? "（无 attempt 记录；本目标的改动可能是主管自做或尚未派发）"}`);
  const wt0 = newestAttempt?.worktree && typeof newestAttempt.worktree === "object" ? newestAttempt.worktree : null;
  const deliverBits: string[] = [];
  if (wt0?.head) deliverBits.push(`commit=\`${oneLine(wt0.head).slice(0, 12)}\``);
  if (newestAttempt?.baseline_commit) deliverBits.push(`baseline=\`${oneLine(newestAttempt.baseline_commit)}\``);
  if (newestResultFile) deliverBits.push(`结果文件=\`${basename(String(newestResultFile.file ?? ""))}\``);
  if (deliverBits.length > 0) lines.push(`- 交付定位：${deliverBits.join("；")}`);
  if (digest.impact_lines.length > 0) {
    lines.push(`- 影响与约束：${digest.impact_lines.slice(0, 3).join("；")}`);
  }
  const noted = digest.comments.filter((c) => RESULTS_NOTABLE_PATTERN.test(c.text)).map((c) => c.text);
  if (noted.length > 0) lines.push(`- 值得注意：${noted.slice(0, 2).map((t) => truncateChars(t, GOAL_RESULTS_NOTABLE_MAX_CHARS)).join("；")}`);
  if (digest.handoff?.failures) lines.push(`- 已核实失败（返工 handoff）：${truncateChars(digest.handoff.failures, GOAL_RESULTS_HANDOFF_MAX_CHARS)}`);
  if (digest.handoff?.constraints) lines.push(`- 返工约束/禁止项：${truncateChars(digest.handoff.constraints, GOAL_RESULTS_HANDOFF_MAX_CHARS)}`);
  lines.push(`- 交付状态：判据带 \`✅已验\` 标记 ${verified}/${criteria.length} 条；attempt 共 ${attempts.length}${attempts.length ? `（${Object.entries(dist).map(([k, v]) => `${k}×${v}`).join("，")}）` : ""}`);

  // ---- 判据达成 ----
  lines.push("", "## 判据达成", "");
  // g-686（负责人裁决方案 B）：结果面**并列展示**「判据 n 条 / 边界 m 条」——判据一旦纯净数量会下降，
  // 这里让口径变化在 `results.md` 里同样可见（与派发返回的 `criteria_boundaries` 同源同口径，
  // 均取自 `criteriaAndBoundaryCounts`）。**只展示、不加门禁**：不因边界为空而拒绝、
  // 不因判据少而告警；fast_track ④ 的 `allCriteriaVerified` 语义一字未动。
  // 向后兼容：存量目标无 `## 执行边界` ⇒ 计数为 0，正文在该行的既有内容之外只多一句计数。
  // **必须传原始 body**（含换行）：`oneLine()` 会把正文压成一行、抹掉小节结构，边界计数将恒为 0。
  const boundaryCount = criteriaAndBoundaryCounts(String(detail?.body ?? "")).boundaries;
  if (criteria.length === 0) {
    lines.push("（目标未登记质量判据）");
  } else {
    lines.push(`共 ${criteria.length} 条，其中带 \`✅已验\` 标记的 ${verified} 条（标记如实转述 goal.md「质量判据」小节原文；本工具不做语义判定）。`, "");
    for (const c of criteria) lines.push(`- ${isCriterionVerified(String(c)) ? "✅" : "⬜"} ${oneLine(c)}`);
  }
  lines.push("", `判据 ${criteria.length} 条 / 边界 ${boundaryCount} 条（只展示、不加门禁）。`);

  // ---- 证据引用（前序历史 attempt 只保留**单行紧凑索引**；不展开 brief/验收项/结果全文）----
  // g-504 att-002：遍历**同一份已定序序列** `attemptsNewestFirst`（最新在前），使交付快照与
  // 证据引用的 attempt 顺序、及其逐 attempt 的结果文件匹配口径完全一致（不再一个升序一个降序）。
  lines.push("", "## 证据引用", "");
  if (attemptsNewestFirst.length === 0) {
    lines.push("（无 attempt 记录）");
  } else {
    for (const a of attemptsNewestFirst) {
      const wt = a?.worktree && typeof a.worktree === "object" ? a.worktree : null;
      const bits = [`attempt=\`${oneLine(a?.id) || "?"}\``];
      if (wt?.head) bits.push(`commit=${oneLine(wt.head).slice(0, 12)}`);
      bits.push(`终态=${oneLine(a?.result) || "?"}/${oneLine(a?.status_state) || "-"}`);
      const rf = resultsFilesNewestFirst.find((r: any) => oneLine(r?.attempt) === oneLine(a?.id));
      bits.push(`结果=${rf ? `\`${basename(String(rf.file ?? ""))}\`` : "（无）"}`);
      lines.push(`- ${bits.join("；")}`);
    }
  }
  const eventCounts: Record<string, number> = {};
  for (const e of visibleEvents) {
    const name = oneLine(e?.event);
    if (name.includes("results")) eventCounts[name] = (eventCounts[name] ?? 0) + 1;
  }
  lines.push(`- 事件留痕：${Object.entries(eventCounts).map(([k, v]) => `${k}×${v}`).join("，") || "（投影窗口内无 results 事件）"}；评论 ${comments.length} 条、最近指令${directive ? "有" : "无"}、事件 ${visibleEvents.length} 条（明细见目标弹窗「详情」「活动」Tab，本文不再全量搬运）`);

  // ---- 来源（判据 4 要求的「来源节」+ 生成时间）----
  // 注意：本节点在 `source_hash` 之外（含生成时间与归档清单，逐次必然变化），
  // 因此 source_hash 只代表**历史状态**（评论/指令/attempt/结果文件/事件），可用于「摘要是否已过时」判定。
  const sourceSectionIndex = lines.length;
  lines.push("", "## 来源", "");
  lines.push(`- 生成时间：${generatedAt}（零 LLM 拼装；不含任何会话或模型调用）`);
  lines.push(`- goal.md：\`${oneLine(detail?.goalFile)}\``);
  lines.push(`- 卡片字段（仅供定位，非摘要主体）：title=${title}；id=${goalId}；type=${oneLine(meta.type) || "task"}；status=${oneLine(meta.status) || "?"}${meta.version ? `；version=${oneLine(meta.version)}` : ""}${meta.blocked_reason ? `；blocked_reason=${oneLine(meta.blocked_reason)}` : ""}`);
  lines.push(`- 历史归档：${archives.length > 0 ? archives.map((n: unknown) => `\`${oneLine(n)}\``).join("、") : "（无）"}`);

  // source_hash 覆盖「历史状态」各节（不含来源节）⇒ 同一历史状态重复刷新得到同一指纹。
  const sourceHash = createHash("sha1").update(`${lines.slice(0, sourceSectionIndex).join("\n")}\n`, "utf8").digest("hex");
  const body = `${lines.join("\n")}\n`;
  const sources: GoalResultsSummarySources = {
    comments: comments.length,
    directive: directive !== null,
    attempts: attempts.length,
    results_files: resultsFiles.length,
    events: visibleEvents.length,
  };
  return { body, sources, source_hash: sourceHash };
}
