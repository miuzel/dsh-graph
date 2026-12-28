/**
 * g-692：**执行结果报文**——让子代理只回答它真正知道的东西（roadmap v1.5.0 Goal 1.5-C）。
 *
 * ## 为什么需要这一层
 *
 * v1.5.0 之前，执行子代理的报文骨架有 6 项「逐项必填」，其中前三项（交付位置与改动 / 影响面 /
 * 测过什么）要求子代理**手抄** worktree、分支、commit、基线、改动文件、变更规模——这些东西
 * g-691 已经能从 Git 与派发记录**自动采集**。让智能体复述机器已经知道的事实有三个后果：
 *
 *  1. 抄错就是错的证据（自述数字与 git 不符时，旧流程没有任何地方能发现）；
 *  2. 每份报文都要维护一套固定标题格式，模板一改所有子代理跟着改；
 *  3. 大量 token 花在复述上，而不是解释「为什么这么改、哪条判据由哪个证据满足」。
 *
 * 所以本模块定义**新报文格式**（结果 / 验证与未验证 / 风险与裁决）与它的**解析规则**：
 * 子代理只写它知道的三段，机器事实由引擎采集并单独成段渲染。
 *
 * ## 三条硬规则（对应目标判据 3 / 5 / 6）
 *
 * | 规则 | 落点 |
 * |---|---|
 * | **冲突可见**（判据 3） | {@link reconcileReportFacts}：自述值 ≠ 采集值时**两值都进记录**，各带 `authority`，冲突条目单列；既不静默覆盖，也不「择优保留」 |
 * | **缺失不推断**（判据 5） | 三段缺哪段就记哪里：`NOT_PROVIDED`（没写）与 `NOT_COLLECTED`（没采到）是**两个不同标记**；本模块里没有任何一条代码会在缺段时回填上下文 |
 * | **旧格式可解析**（判据 6） | {@link isLegacyExecutorReport} / {@link extractLegacyMachineClaims}：含机器事实自述的旧报文被识别为 `legacy`，其自述照旧进 `claims` 与采集结果对账，**不报错** |
 * | **一句话不丢**（判据 4） | {@link unheadedBody}：无标题正文（骨架写明的「最小合法报文」就是一整句）归入**必填段 `result`**，格式仍记 `freeform`，`problems` 记一条可见来源说明 |
 * | **缺项只判必填**（判据 5） | {@link reportMissingSections}：缺项口径一律取 {@link REPORT_REQUIRED_SECTIONS}，可选段没写是 `NOT_PROVIDED`（可见）但**不是缺项** |
 *
 * ## 为什么「冲突」不合并成一个值
 *
 * 「自述说 3 个文件、git 说 5 个」有两种错误处理：(a) 采信 git（自述被静默抹掉）；(b) 两个都留。
 * 本实现选 (b)，并且**不给冲突下结论**——报文本体里没有任何「以机器为准」的自动裁决：
 * 哪一个是真相由读取方（复核者 / 负责人）判断，本模块只保证「两个值都在、都标了来源与权威」。
 *
 * ## 依赖纪律
 *
 * 与 `domain/evidence.ts`、`domain/collection.ts` 同一条：**零 fs、零抛错、零宿主标识**（纯函数，
 * 由 `g393-domain` 的 AST 守卫自动覆盖）。采集（有 IO）在 `core/ops.ts`，本模块只接受**值**。
 */

import { isNotCollectedMarker, notCollectedReason, NOT_COLLECTED_MARKER, type Collected } from "./collection.ts";

/* ============================================================================
 * 一、报文三段（子代理**只需要**写这三段）
 * ========================================================================== */

/** 三段（闭集；`result` 必填，另两段缺失时标 {@link REPORT_NOT_PROVIDED}，不推断）。 */
export const REPORT_SECTIONS = ["result", "verification", "risk"] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

/** 必填段：写工单的目标里，「结果」是唯一不可省的段（缺了等于没交付）。 */
export const REPORT_REQUIRED_SECTIONS: readonly ReportSection[] = ["result"];

/** 段的中文标题（**唯一文案源**：骨架资产用占位符引用，不在资产里再抄一份）。 */
export const REPORT_SECTION_TITLES_ZH: Readonly<Record<ReportSection, string>> = Object.freeze({
  result: "结果",
  verification: "验证与未验证",
  risk: "风险与裁决",
});

/** 段的英文标题（en 骨架零 CJK，标题同样双语由本模块供）。 */
export const REPORT_SECTION_TITLES_EN: Readonly<Record<ReportSection, string>> = Object.freeze({
  result: "Result",
  verification: "Verified and not verified",
  risk: "Risks and decisions",
});

/**
 * 机器可识别的小节标题（zh + en，大小写不敏感）。
 *
 * 为什么要把别名钉在这里：子代理会写 `## 结果` 也会写 `### Result`；解析器必须**认识**它们，
 * 但不能把「差不多的中文标题」也当成同一段（那等于猜）。别名是**闭集**，没登记的就是不认识。
 */
export const REPORT_SECTION_ALIASES: Readonly<Record<ReportSection, readonly string[]>> = Object.freeze({
  result: ["结果", "Result"],
  verification: ["验证与未验证", "已验证与未验证", "Verified and not verified", "Verification"],
  risk: ["风险与裁决", "风险与待裁决", "Risks and decisions", "Risks and decisions needed"],
});

/**
 * 「没写」的机器标记（判据 5）。
 *
 * 与 `NOT_COLLECTED` **必须是两个不同的串**：前者是「子代理没提供」，后者是「机器没采到」。
 * 一个标记同时承担两种含义，读取方就再也分不清「没人问」和「问了没答」——那正是判据 5 要禁的。
 */
export const REPORT_NOT_PROVIDED = "NOT_PROVIDED";

/** 「没写」的原因文案（写入渲染与读取判定共用一份，避免两处漂移）。 */
export const REPORT_NOT_PROVIDED_REASON = "报文未提供该段";

/** 判断一个渲染值是否是「子代理未提供」。 */
export function isNotProvided(text: unknown): boolean {
  return String(text ?? "").trim().startsWith(REPORT_NOT_PROVIDED);
}

/* ============================================================================
 * 二、解析：三段 + 旧格式识别
 * ========================================================================== */

/** 一段的解析结果：`provided:false` ⇒ 原文缺失，**不得**由上下文补。 */
export interface ParsedSection {
  key: ReportSection;
  /** 段标题原文（用于审计「他是怎么称呼这一段的」；缺失段为 null）。 */
  heading: string | null;
  /** 段正文（已去首尾空白；缺失段为 `""`）。 */
  text: string;
  /** 段正文里的行（去空行；缺失段为 `[]`）。 */
  lines: string[];
}

export interface ReportParseResult {
  /**
   * 报文格式判定：
   *  - `structured`：认识三段式（至少一段被识别）；
   *  - `legacy`：不认识三段式，但**含机器事实自述**（旧 6 项报文）⇒ 按旧格式对账，不报错；
   *  - `freeform`：既不认识三段式、也不含机器事实（例如一句话报文，或完全自由的正文）。
   *    一句话报文的无标题正文归入 `result`（见 {@link unheadedBody}，判据 4）。
   */
  format: "structured" | "legacy" | "freeform";
  sections: Record<ReportSection, ParsedSection>;
  /**
   * 缺失段（`NOT_PROVIDED` 的来源，判据 5）。**含可选段**——渲染与「可见性」用它；
   * 判定「缺项」请用 {@link reportMissingSections}（只有必填段缺失才算缺项）。
   */
  missing: ReportSection[];
  /** 解析期问题（未知小节、重复段）。**永不因此抛错**。 */
  problems: string[];
  /**
   * 解析期的**可见说明**（g-692 att-003）：不是错误，但读取方必须看得见。
   *
   * 目前唯一来源是「行内出现了未登记的机器字段」——按整改要求，这类写法要么对账、要么
   * **显式忽略并说明**，不能像过去那样静默丢弃（「按指令写了、引擎看不见」）。
   * 与 `problems` 分开：`problems` 是结构疑点（可能意味着报文写坏了），`notices` 是
   * 关于**内容里夹带的机器字段如何被处理**的事实说明，不影响格式判定、不进缺项口径。
   */
  notices: string[];
}

/** `## 标题` / `### 标题`（1–6 个 `#`；标题后可带尾部 `#`）。 */
const headingRe = () => /^#{1,6}\s+(.*?)\s*#*\s*$/;

/** 任意一级 markdown 标题（是否需要 `#` 后空格不那么严格——只用来判断「这行是不是标题」）。 */
const anyHeadingRe = () => /^#{1,6}(\s|$)/;

/** 围栏代码块的开/闭标记（``` 或 ~~~，允许缩进）。 */
const fenceRe = () => /^\s{0,3}(?:```|~~~)/;

/** 标题归一：去空白、去末尾冒号、折叠内部空白、小写（`结果：` ≡ `结果`）。 */
function normalizeHeading(raw: string): string {
  return String(raw ?? "")
    .replace(/[:：]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * 抽出「无标题正文」（{@link parseExecutorReport} 用来承载一句话报文，判据 4）。
 *
 * ## 为什么需要它
 *
 * 骨架（`prompts/attempt-report-skeleton.zh.md`「最小的合法报文」）明写一句话就是合法报文，
 * 而旧解析器只认三段标题：一句话既不落在任何段里、又不算旧报文 ⇒ `format:"freeform"` +
 * 三段全空 ⇒ 下游把它数成「三段都缺」判 `incomplete`。**模板宣称合法、引擎静默丢弃**是自相矛盾。
 *
 * ## 为什么不是「凡是切不进三段的正文都收下」
 *
 * 那会把**旧 6 项报文**也收进 `result`（它的 `## 交付位置与改动` 等无别名标题同样是「非段正文」），
 * 于是「旧格式报文自称结果」——判据 6 要求旧报文仍按旧格式对账，不能被新格式套走。
 * 所以这里只收**没有自己标题**的正文：正文里出现任何一级 markdown 标题，就说明作者在**组织**
 * 这份报文（只是标题不在别名闭集里），此时按「不认识」处理，不替它认领。
 *
 * 围栏代码块内的 `#` 行按代码处理，不算标题。
 */
function unheadedBody(raw: string): string {
  const out: string[] = [];
  let inFence = false;
  for (const line of raw.split("\n")) {
    if (fenceRe().test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (!inFence && anyHeadingRe().test(line.trim())) return "";
    out.push(line);
  }
  return out.join("\n").trim();
}

const aliasIndex: ReadonlyMap<string, ReportSection> = new Map(
  REPORT_SECTIONS.flatMap((k) => REPORT_SECTION_ALIASES[k].map((a) => [normalizeHeading(a), k] as const)),
);

/** 已知段标题 ⇒ 段键；不认识 ⇒ null（**不猜**）。 */
export function reportSectionOfHeading(heading: string): ReportSection | null {
  return aliasIndex.get(normalizeHeading(heading)) ?? null;
}

/**
 * 旧报文（6 项逐项必填）里**承载机器事实**的固定标题，以及每项对应的采集键。
 *
 * 判据 6 要求旧格式仍可被解析：旧报文的「交付位置与改动」写了基线/候选/工作树/改动文件，
 * 「测过什么」写了测试统计。这些文字在旧流程里**是**子代理的自述事实，今天要拿来与采集结果对账
 * —— 否则「旧报文自述 3 个文件」这种偏差会随着格式换代永久消失，那等于用格式升级抹掉一段历史。
 */
export const LEGACY_CLAIM_TITLES: readonly string[] = [
  "交付位置与改动",
  "测过什么 / 没测什么",
  "残余风险与判据对应",
];

/**
 * 识别旧报文：出现登记过的旧固定标题，**或**能从正文抽出至少一条自述机器事实。
 *
 * 为什么用「抽得出事实」而不是「含某个词」：一句话报文里也可能出现「commit」这种词，
 * 但抽不出一条带 sha 的自述时它就不是旧报文，不该被误标成 `legacy`。
 */
export function isLegacyExecutorReport(text: unknown): boolean {
  const s = String(text ?? "");
  if (!s.trim()) return false;
  for (const line of s.split("\n")) {
    const m = headingRe().exec(line.trim());
    if (m && LEGACY_CLAIM_TITLES.some((t) => normalizeHeading(t) === normalizeHeading(m[1]))) return true;
  }
  return extractLegacyMachineClaims(s).length > 0;
}

/**
 * 解析一份执行报文（**纯函数、永不抛错**）。
 *
 * 顺序：先按三段标题切段；切不到任何一段且是旧报文 ⇒ `format:"legacy"`；
 * 既没有三段也没有旧报文特征 ⇒ `format:"freeform"`（一句话报文落在这一类，判据 4）。
 * 三种格式都**不判错**——格式不是门禁，缺段只标 `NOT_PROVIDED`。
 */
export function parseExecutorReport(text: unknown): ReportParseResult {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  const sections = {} as Record<ReportSection, ParsedSection>;
  for (const key of REPORT_SECTIONS) sections[key] = { key, heading: null, text: "", lines: [] };
  const problems: string[] = [];
  const seen = new Set<ReportSection>();

  let current: ReportSection | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (!current) return;
    const body = buf.join("\n").trim();
    sections[current] = {
      key: current,
      heading: sections[current].heading,
      text: body,
      lines: body.split("\n").map((l) => l.trim()).filter(Boolean),
    };
    buf = [];
  };

  for (const line of raw.split("\n")) {
    const h = headingRe().exec(line.trim());
    const key = h ? reportSectionOfHeading(h[1]) : null;
    if (key) {
      flush();
      if (seen.has(key)) problems.push(`段重复出现（以最后一次为准）：${h![1]}`);
      seen.add(key);
      current = key;
      sections[key] = { key, heading: h![1], text: "", lines: [] };
      continue;
    }
    if (current) buf.push(line);
  }
  flush();

  const anySection = REPORT_SECTIONS.some((k) => seen.has(k));
  // 一句话报文（判据 4）：没有任何段标题、也不含旧报文特征 ⇒ 这整段**无标题正文**就是 `result`。
  // 归入必填段而不是另造一个「自由文本」槽位：`result` 本来就问「做了什么」，一句话回答的正是这件事；
  // 格式仍记 `freeform`（作者的写法确实不是三段式），读取方既能见到原文，又能见到它来自哪种写法。
  const legacy = !anySection && isLegacyExecutorReport(raw);
  const freeText = anySection || legacy ? "" : unheadedBody(raw);
  if (freeText) {
    seen.add("result");
    sections.result = {
      key: "result",
      heading: null,
      text: freeText,
      lines: freeText.split("\n").map((l) => l.trim()).filter(Boolean),
    };
    // 不是问题：模板明写「不写段标题也可以」，这是**被识别**的写法而非缺陷。正文照常进
    // `result`，`format` 仍记 `freeform`，读取方看得到它来自哪种写法；可读性建议留在骨架里。
  }

  const missing = REPORT_SECTIONS.filter((k) => !seen.has(k) || !sections[k].text.trim());
  // 空段按缺失处理（`## 结果` 下面什么都不写，等于没提供）
  for (const k of missing) {
    if (seen.has(k)) problems.push(`段标题存在但正文为空（按未提供处理）：${sections[k].heading ?? k}`);
    sections[k] = { key: k, heading: sections[k].heading, text: "", lines: [] };
  }

  const format: ReportParseResult["format"] = anySection
    ? "structured"
    : legacy
      ? "legacy"
      : "freeform";
  return { format, sections, missing, problems, notices: [] };
}

/**
 * **缺项**口径（判据 5 的唯一落点）：只有 {@link REPORT_REQUIRED_SECTIONS} 里没写的才是缺项。
 *
 * 可选段没写（`verification` / `risk`）只以 `NOT_PROVIDED` 留在记录里让读取方看见，
 * **不是**缺项、不进归档 `report_sections`、也**绝不**被读成「已验证」或「无风险」——
 * 读者要能分清「没写」与「写了没有问题」，这个区分只能靠「不写就不算」，不能靠推断。
 *
 * 写入时（`core/ops.ts` 的 `writeAttemptResults`）与重读时（`archiveResultsFacts`）**都**调
 * 这一个函数，否则会出现「落盘说 reviewable、重读说 incomplete」两套口径。
 *
 * ## 一句话报文的目标结论（负责人 g-692 att-002 裁决③确认）
 *
 * 单句报文 ⇒ 归档 `reviewable`，且 `verification` / `risk` 记为 `NOT_PROVIDED`。
 * 这是**设计要求**，不是缺陷：判据 5 禁止用上下文或历史猜测填充没写的段，
 * 所以「一句话就能交付」与「验证段为空」必须同时成立，不得为了好看而补出一段验证。
 */
export function reportMissingSections(
  missing: readonly ReportSection[],
  required: readonly ReportSection[] = REPORT_REQUIRED_SECTIONS,
): ReportSection[] {
  const need = new Set<ReportSection>(required);
  return (missing ?? []).filter((k) => need.has(k));
}

/* ============================================================================
 * 三、自述事实抽取（只从**旧报文**里抽；三段式报文没有机器事实可抽）
 * ========================================================================== */

/** 自述里可以被对账的事实键（与 g-691 采集键同名，便于一一比对）。 */
export const REPORT_CLAIM_KEYS = [
  "git.baseline_commit",
  "git.candidate_commit",
  "git.worktree",
  "git.changed_paths",
  "git.change_scale",
] as const;
export type ReportClaimKey = (typeof REPORT_CLAIM_KEYS)[number];

/** 一条自述事实：`key` 是采集键，`value` 是**原文里出现的那个值**（已归一，不改写语义）。 */
export interface ReportClaim {
  key: ReportClaimKey;
  /** 自述值（例如 `"3"`、`"3f/+120/-4"`、`"1a2b3c4"`）。 */
  value: string;
  /** 出处原文片段（≤120 字，供读取方核对「他到底怎么写的」）。 */
  excerpt: string;
}

const shaLike = "[0-9a-f]{7,40}";

/**
 * `sha` 的自述形态：反引号可选、**加粗标记可选**（真实历史报文里两种写法都出现过：
 * `` `88bc746` `` 与 `` **`a3bca3f`** ``）。两个夹具都取自真实看板，这里必须都认。
 * 用 `[*\u0060]*` 吸收两侧任意组合的 `` ` `` 与 `*`，而不是猜「他加了什么格式」。
 */
const shaTok = `[*\u0060]*(${shaLike})[*\u0060]*`;

/**
 * 从旧报文正文里抽取**自述的机器事实**。
 *
 * 只认**明确形态**的写法（`基线 … \`sha\`` / `baseline: sha` / `3f/+12/-1` / `3 个文件`），
 * 认不出的**不抽**——少抽一条只会让对账「无从比较」，多抽一条（误判）却会凭空造出一个冲突。
 * 这个方向的选择与判据 3「冲突不得被抹平」一致：宁可漏报，不可误报。
 */
export function extractLegacyMachineClaims(text: unknown): ReportClaim[] {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  const out: ReportClaim[] = [];
  const push = (key: ReportClaimKey, value: string, line: string) => {
    const v = value.trim();
    if (!v) return;
    out.push({ key, value: v, excerpt: line.trim().slice(0, 120) });
  };
  for (const line of raw.split("\n")) {
    const l = line.trim();
    if (!l) continue;
    // 基线：`基线 \`sha\`` / `baseline: sha` / `基线 **\`sha\`**`
    const base = new RegExp(`(?:基线|baseline)\\s*[:：]?\\s*${shaTok}`, "i").exec(l);
    if (base) push("git.baseline_commit", base[1], l);
    // 候选：`候选 \`sha\`` / `commit: sha` / `commit **\`sha\`**` / `candidate: sha`
    const cand = new RegExp(`(?:候选|candidate|commit)\\s*[:：=]?\\s*${shaTok}`, "i").exec(l);
    if (cand) push("git.candidate_commit", cand[1], l);
    // 变更规模：本项目的 g-691 机读形态 `3f/+120/-4`；以及真实历史报文里的自然写法 `18 文件 +1998/-8`。
    // 后者没有 `f/` 前缀，但它与相邻的「N 文件」同义、同源（同一个 git diff），故一并认作**规模声明**。
    const scale = /(\d+)f\/\+\d+\/-\d+/.exec(l) ?? /(\d+)\s*(?:个)?文件\s*\+\d+\/-\d+/.exec(l);
    if (scale) push("git.change_scale", scale[0], l);
    // 改动文件数：`改动了 3 个文件` / `3 个文件` / `3 files changed`。
    // ⚠️ 真实历史报文里 `files=96`（构建产物文件数）与「改动文件」毫无关系，必须排除——
    //    这也是「宁可少抽不可误抽」的具体落点：`=` 紧贴在数字前的一律不认。
    const files = /(?<![=\w])(\d+)\s*(?:个文件|files?\s+changed)/i.exec(l);
    if (files) push("git.changed_paths", files[1], l);
    // 工作树：`worktree \`.worktrees/x\`` / `.worktrees/g-1-att-01`
    const wt = /(?:worktree|工作树)\s*[:：]?\s*[*\u0060]*([.\w/-]*\.worktrees\/[\w.-]+)[*\u0060]*/i.exec(l);
    if (wt) push("git.worktree", wt[1], l);
  }
  return out;
}

/**
 * 从**三段式报文**里抽取**显式键值声明**的机器事实（g-692 判据 3 的真实缺口）。
 *
 * ## 为什么要有它（且与判据 1 不冲突）
 *
 * 判据 3 原文：「子代理**显式写出的**机器事实与自动采集结果不一致时，该冲突在读取方可见」。
 * 实现此前只对 `legacy` 抽自述 ⇒ v1.5.0 主推的三段格式恰恰是对账覆盖最弱的一种，
 * **显式写出的** `candidate_commit: abc123` 根本不被核 —— 这是判据未达成，不是新需求。
 *
 * 判据 1 同时要求：三段报文**无需**自撰机器事实，且散文不得被提升成结构化声明。
 *
 * ## 两条要求如何同时满足：**只认显式槽位，绝不从散文里抠**
 *
 * | 形态 | 例子 | 处理 |
 * |---|---|---|
 * | 显式键值槽位 | `- candidate_commit: abc123` / `git.changed_paths: 3` | **对账**（执行者的明确声明） |
 * | 散文里的数字/哈希 | 「改了 99 个文件，commit `deadbeef`」 | **忽略**（抽它就是 g-690 禁的冒充路径） |
 *
 * 判定规则（刻意严格，宁可漏报不可误报）：
 *  - 要么整行是一条声明（可选 `- ` / `* ` 列表符后直接是键），要么行内出现 `key=value` 形态；
 *  - 键必须能解析成 {@link REPORT_CLAIM_KEYS} 里**已知**的机器事实键；
 *  - 键值分隔只认 `:` `：` `=` 三种，且键名后**紧跟**分隔符（`candidate_commit 是 abc` 不算）；
 *  - 散文里的裸数字/哈希（没有自己的键）**不抽**。
 *
 * ## g-692 att-003：为什么还要认「行内多个 key=value」
 *
 * 缺陷（负责人实测）：三段验证行写 `diff=77f/+10/-12 commit=deadbee` ⇒ **完全不报冲突**。
 * 根因是旧实现要求**整行就是一条声明**：正则把它解析成键 `diff`，而 `diff` 未登记 ⇒ 整行 `continue`。
 * 而那行的 `commit=deadbee` 恰恰是**已登记**的自述事实。于是「按指令写了、引擎看不见」——
 * 指令与解析不匹配（生产指令曾经就要求写这串格式，见 v1.5.0 前 `execution-profile-discipline`）。
 *
 * 现在分两步：① 整行形态优先（保持旧口径不变）；② 整行不是声明时，按 `key=value` 逐段重切，
 * 把**已知键**纳入对账。`key=value` 的键在写法上已自带分隔符，不构成「散文被提升成声明」——
 * 分离出来的值必须有边界（空白/标点/行尾且其后不再紧跟 `=`），故 URL、相对路径等整段值仍按原样保留。
 *
 * ## 为什么不认识的键不能静默丢弃
 *
 * 三项整改要求里写得很明白：「要么对账、要么**显式忽略并说明**」。所以未登记的键一律进
 * {@link ReportParseResult.notices}（读取方可见），而不是像过去那样整行 `continue` 了事。
 */
export function extractExplicitStructuredClaims(
  parsed: ReportParseResult | null | undefined,
): ReportClaim[] {
  if (!parsed || parsed.format !== "structured") return [];
  const out: ReportClaim[] = [];
  for (const key of REPORT_SECTIONS) {
    const sec = parsed.sections[key];
    const text = typeof sec?.text === "string" ? sec.text : "";
    if (!text.trim() || isNotProvided(text)) continue;
    for (const rawLine of text.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      // ① 整行是一条声明：可选列表符 `- ` / `* `，然后直接是键（旧口径，逐字不变）。
      //
      // 但「整行形态」只在**值里不含另一段 `key=`** 时成立：`diff=77f/+10/-12 commit=deadbee`
      // 与 `commit=deadbee, baseline=abc1234` 都会被整行正则匹配（正则会把后随的已知键一并吞进
      // 第一个键的值里），而它们其实是**多段行内声明**。此时必须交给 ② 逐段重切，否则
      // 「按指令写了、引擎看不见」（负责人实测缺陷）只是换了个键名继续发生。
      const whole = /^(?:[-*]\s+)?([A-Za-z][\w.]*)\s*[:：=]\s*(.+)$/.exec(line);
      const multiSegment = /(?:^|[\s,;，；、])[A-Za-z][\w.]*=\S/.test(whole?.[2]?.trim() ?? "");
      let consumed = false;
      if (whole && !multiSegment) {
        const rawKey = whole[1].trim();
        const claimKey = resolveClaimKey(rawKey);
        if (claimKey) {
          const value = claimValue(whole[2]);
          if (value) {
            out.push({ key: claimKey, value, excerpt: line.slice(0, 120) });
            consumed = true;
          }
        }
        // 未登记的键**不在这里收口**：整行正则会把后随的已知键一起吞进它的值里，
        // 例如负责人实测的 `diff=77f/+10/-12 commit=deadbee` —— 交给 ② 逐段重切。
      }
      if (consumed) continue;
      // ② 行内多个 `key=value`：只有**带已知键**的段纳入对账；值必须有自己的右边界。
      const inner = parseInlineAssignments(line);
      let matchedAny = false;
      for (const a of inner.pairs) {
        const claimKey = resolveClaimKey(a.key);
        if (!claimKey) continue;
        matchedAny = true;
        out.push({ key: claimKey, value: a.value, excerpt: line.slice(0, 120) });
      }
      // g-749（G-02）：中文括号包裹的显式声明槽位。
      //
      // 窄形：列表符 + **已登记键** + 紧贴的全角/半角括号包裹单值；括号闭合后只允许行尾/标点/空白
      // （复合句不拆第二份声明）。括号值必须是 sha 形态（7–40 位十六进制）才入账 —— 对账只认
      // 显式槽位，不把散文变成声明。未登记的键照旧走上面的未登记说明（可见、不静默丢）。
      if (!consumed && !matchedAny) {
        const zh = /^(?:[-*]\s+)?([A-Za-z][\w.]*)\s*[（(]\s*([^（）()]+?)\s*[）)]\s*(?:[\s,;，；。、.]+)?$/.exec(line);
        if (zh) {
          const claimKey = resolveClaimKey(zh[1].trim());
          const rawVal = claimValue(zh[2]);
          const looksSha = /^[0-9a-f]{7,40}$/i.test(rawVal);
          if (claimKey && looksSha) {
            out.push({ key: claimKey, value: rawVal, excerpt: line.slice(0, 120) });
            consumed = true;
          }
        }
      }
      if (!matchedAny && inner.sawUnknownKey) pushUnregisteredNotice(parsed, inner.firstUnknownKey, line);
    }
  }
  return out;
}

/**
 * 键名别名 ⇒ 已登记的采集键（同一事实的不同写法，不是两个键）。
 *
 * 两类：
 *  - **去掉域前缀的短名**（`candidate_commit` ≡ `git.candidate_commit`）；
 *  - **裸键名**（`commit` ≡ `git.candidate_commit`、`baseline` ≡ `git.baseline_commit`）——
 *    后者正是生产指令曾经要求的手抄形态 `evidence: … diff=… commit=…`，也是旧散文识别器
 *    （{@link extractLegacyMachineClaims}）一直在认的写法；这里不认就等于「按老写法写了、引擎看不见」。
 *    只登记无歧义的裸名：`diff` / `scale` 这类有别的常见含义（`diff` 也指 git diff 命令/补丁）**不登记**。
 */
const CLAIM_KEY_ALIASES: ReadonlyMap<string, ReportClaimKey> = new Map<string, ReportClaimKey>([
  ...REPORT_CLAIM_KEYS.flatMap((k) => {
    const dot = k.lastIndexOf(".");
    return dot === -1 ? [] : ([[k.slice(dot + 1), k]] as Array<[string, ReportClaimKey]>);
  }),
  ["commit", "git.candidate_commit"],
  ["baseline", "git.baseline_commit"],
]);

/** 键名 ⇒ 已登记的采集键（全名、短名或裸名）；不认识 ⇒ `null`（**不猜**）。 */
function resolveClaimKey(rawKey: string): ReportClaimKey | null {
  if ((REPORT_CLAIM_KEYS as readonly string[]).includes(rawKey)) return rawKey as ReportClaimKey;
  return CLAIM_KEY_ALIASES.get(rawKey) ?? null;
}

/** 自述值的归一：去行尾注释、去两侧反引号/加粗标记；空值或未提供标记 ⇒ `""`。 */
function claimValue(raw: string): string {
  const v = raw.trim().replace(/\s+#.*$/, "").replace(/^[*`]+|[*`]+$/g, "").trim();
  return !v || isNotProvided(v) ? "" : v;
}

/**
 * 值在行内的**右边界**（`key=value` 形态专用）。
 *
 * 先按空白切；再按「其后还跟着另一个 `=`」切——`a=1 b=2` ⇒ `1`、`a=1，b=2` ⇒ `1，`（标点留给下一个键）。
 * 一旦出现第二个 `=` 就继续往后剥，直到值里不再含 `=`：这样 URL 查询串、`--flag=a=b` 这类
 * **整段就是一个值**的写法仍按原样保留（它们的 `=` 之后没有「键 + `=`」形态）。
 */
function inlineValueOf(raw: string): string {
  // 值在空白或分隔符处结束（`a=1, b=2` ⇒ `1`；`a=1 b=2` ⇒ `1`）。
  let v = claimValue(String(raw ?? "").split(/[\s,;，；、]+/)[0] ?? "");
  // 剩下的 `=` 一律是「上一个键 + `=`」的痕迹（`77f/+10/-12` 之类具有外部形状）；
  // 一路剥到不含 `=` 为止，URL 查询串等整段值因此仍被完整保留在最后一段里。
  while (v.includes("=")) v = claimValue(v.slice(v.indexOf("=") + 1));
  return v;
}

/** 行内 `key=value` 的切分结果（只认 `=`：`:` 出现在散文里太常见，认它会误抽）。 */
export interface InlineAssignments {
  pairs: Array<{ key: string; value: string }>;
  /** 行内是否出现过「像键但未登记」的 `key=`。 */
  sawUnknownKey: boolean;
  /** 第一个未登记键（用于可见说明）。 */
  firstUnknownKey: string;
}

/**
 * 把一行按 `key=value` 切分（键必须是 `[A-Za-z][\w.]*` 且**紧贴** `=`）。
 *
 * 为什么键名要求紧贴 `=`：`diff = 3`（等号两侧有空格）是「散文里提到 diff」，不是键值声明；
 * 而 `diff=3` 是明确赋值。只有后者才可能是「有人按指令抄了机器字段」的形态。
 */
export function parseInlineAssignments(line: string): InlineAssignments {
  const out: InlineAssignments = { pairs: [], sawUnknownKey: false, firstUnknownKey: "" };
  const re = /(?:^|[\s,;，；、])([A-Za-z][\w.]*)=(?=\S)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const key = m[1];
    // 值从**键名 + `=` 之后**开始（不能用 `m[0].length`：那会把前导分隔符一起算进去，
    // 于是 `a=1, b=2` 的 `b` 值会连同逗号被整段粘上）。
    const value = inlineValueOf(line.slice(m.index + m[0].length - 1));
    if (!value) continue;
    out.pairs.push({ key, value });
    if (!resolveClaimKey(key) && !out.sawUnknownKey) {
      out.sawUnknownKey = true;
      out.firstUnknownKey = key;
    }
  }
  return out;
}

/** 把一条「未登记的机器字段已忽略」说明记进解析结果的可见通道（幂等：同一行只记一次）。 */
function pushUnregisteredNotice(parsed: ReportParseResult, key: string, line: string): void {
  const notice = REPORT_UNREGISTERED_MACHINE_FIELD_NOTICE(key, line);
  if (!parsed.notices.includes(notice)) parsed.notices.push(notice);
}

/**
 * 未登记机器字段的**可见说明**文案（唯一文案源：写在报文里的那一句就是这里渲染的）。
 *
 * 语义分两种，文案必须分开，否则读取方分不清「他写错了键」与「他写了一个本来就不该手抄的字段」：
 *  - 已知键：已被纳入对账（`claim` 分支不会走到这里，保留本函数只为文档完整）；
 *  - 未登记键：**已忽略**——他写的不是可对账的事实，引擎不认它，也就不能装作没看见。
 */
export function REPORT_UNREGISTERED_MACHINE_FIELD_NOTICE(key: string, line: string): string {
  const excerpt = String(line ?? "").trim().slice(0, 80);
  return `本行含未登记的机器字段「${key}」：已忽略，不纳入对账（原文：${excerpt}）`;
}

/** 从任意格式的报文里抽自述事实：legacy 走散文识别器，structured 只走**显式槽位**。 */
export function extractReportClaims(
  parsed: ReportParseResult | null | undefined,
  rawText: unknown,
): ReportClaim[] {
  if (!parsed) return [];
  if (parsed.format === "legacy") return extractLegacyMachineClaims(rawText);
  return extractExplicitStructuredClaims(parsed);
}

/* ============================================================================
 * 四、对账：自述 vs 采集（判据 3 的核心）
 * ========================================================================== */
/** 值来自哪一方。**没有优先级**——本模块不做「以谁为准」的裁决。 */
export const REPORT_FACT_AUTHORITIES = ["claimed", "collected"] as const;
export type ReportFactAuthority = (typeof REPORT_FACT_AUTHORITIES)[number];

/**
 * 一条对账事实。
 *
 * `state` 是**三个互斥的判定**，不是「努力/成功」：
 *  - `agree`：自述与采集一致（值相同，或只有 sha 前缀/全长的差异）；
 *  - `conflict`：**两方都给出了值且不一致** ⇒ 两个值都在 `claimed` / `collected` 里（判据 3）；
 *  - `claimed_only` / `collected_only`：只有一方有值（不构成冲突，但也**不补成一致**）。
 *
 * 冲突时**不提供** `resolved` 之类的字段：一个自动选出来的「胜者」就是判据 3 禁止的择优保留。
 */
export interface ReconciledFact {
  key: ReportClaimKey;
  state: "agree" | "conflict" | "claimed_only" | "collected_only";
  /** 自述值（没有自述 ⇒ null）。 */
  claimed: string | null;
  /** 采集值（未采集 ⇒ null；未采集的原因在 `collected_reason`）。 */
  collected: string | null;
  /** 采集未采集时的原因（`NOT_COLLECTED: …` 的原因段）；采集到时不填。 */
  collected_reason: string | null;
  /** 自述出处片段（读取方核对原文用；无自述 ⇒ null）。 */
  excerpt: string | null;
}

/** 冲突必须**同时**带上两个值（判据 3 的机读形态）。 */
export function isConflict(f: ReconciledFact): boolean {
  return f.state === "conflict";
}

/** sha 比对：允许前缀/全长互指（`4644ad6` 与 `4644ad6…` 是**同一个提交**，不是冲突）。 */
function sameCommit(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  if (!new RegExp(`^${shaLike}$`).test(x) || !new RegExp(`^${shaLike}$`).test(y)) return false;
  return x.startsWith(y) || y.startsWith(x);
}

/** 数值比对（文件数/规模）：两侧提取出的数字全都相等才算一致。 */
function numbersOf(s: string): number[] {
  return (s.match(/-?\d+/g) ?? []).map(Number);
}

/**
 * 工作树路径的归一（g-768）：去首尾空白、两侧反引号/加粗标记与尾部 `/`，统一为正斜杠。
 */
function normWorktreePath(raw: string): string {
  return raw.trim()
    .replace(/^[*`]+|[*`]+$/g, "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
}

/**
 * 工作树一致判定（g-768）：同一工作树的不同书写不算冲突，不同工作树仍 conflict。
 *
 * 自述常见写成仓库相对形态 `.worktrees/g-1-att-01`（旧报文抽取器给的就是这个），
 * 而采集值是绝对路径 `/x/.worktrees/g-1-att-01` —— 逐字比较会把同一工作树误报成冲突。
 * 判定按**带斜杠边界的路径后缀**（不是裸 basename）：不同 `<name>` 仍不相等。
 */
function sameWorktree(claim: string, collected: string): boolean {
  const a = normWorktreePath(claim);
  const b = normWorktreePath(collected);
  if (!a || !b) return false;
  if (a === b) return true;
  return b.endsWith("/" + a) || a.endsWith("/" + b);
}

/**
 * 把自述值与被采集结果**逐项对账**（纯函数）。
 *
 * 设计取舍（判据 3）：
 *  - 采集未采集时**不**把 `NOT_COLLECTED: …` 当成「采集值」去比对 —— 那会造出一个假冲突；
 *    该行是 `claimed_only`，未采集原因单列（判据 2/5：两者都是「未知」，但不是同一种未知）；
 *  - 自述缺失时该行是 `collected_only`，**绝不用采集值去填自述**（判据 5：缺失就是缺失）；
 *  - 冲突行保留两个值，并且**不设** `resolved` 字段。
 */
export function reconcileReportFacts(
  claims: readonly ReportClaim[],
  collected: Readonly<Partial<Record<ReportClaimKey, Collected<unknown>>>>,
): ReconciledFact[] {
  const byKey = new Map<ReportClaimKey, ReportClaim>();
  for (const c of claims) if (!byKey.has(c.key)) byKey.set(c.key, c); // 首次出现为准（后出现的不静默覆盖）
  const rows: ReconciledFact[] = [];
  for (const key of REPORT_CLAIM_KEYS) {
    const claim = byKey.get(key) ?? null;
    const col = collected[key] ?? null;
    // 采集侧三种情形必须分开：①未采集（status=not_collected）；②采集值本身是 NOT_COLLECTED 标记；
    // ③采到了值（可能是空串/0 —— 那是真实观测）。把 ① ② 混成「值为空」会造出假冲突（判据 3 的反向失效）。
    const colRendered = col && col.status === "collected" && col.value !== null ? String(col.value) : null;
    const colValue = colRendered !== null && !isNotCollectedMarker(colRendered) ? colRendered : null;
    const reason = !col
      ? null
      : col.status === "not_collected"
        ? (col.reason ?? "")
        : colRendered === null
          ? "采集到空值"
          : isNotCollectedMarker(colRendered)
            ? (notCollectedReason(colRendered) ?? "")
            : null;
    if (!claim) {
      rows.push({ key, state: "collected_only", claimed: null, collected: colValue, collected_reason: reason, excerpt: null });
      continue;
    }
    if (colValue === null) {
      rows.push({ key, state: "claimed_only", claimed: claim.value, collected: null, collected_reason: reason, excerpt: claim.excerpt });
      continue;
    }
    const agree = key === "git.baseline_commit" || key === "git.candidate_commit"
      ? sameCommit(claim.value, colValue)
      : key === "git.changed_paths"
        ? numbersOf(claim.value).join(",") === numbersOf(colValue).join(",")
        : key === "git.worktree"
          ? sameWorktree(claim.value, colValue)
          : claim.value.trim() === colValue.trim();
    rows.push({
      key,
      state: agree ? "agree" : "conflict",
      claimed: claim.value,
      collected: colValue,
      collected_reason: null,
      excerpt: claim.excerpt,
    });
  }
  return rows;
}

/** 冲突行（判据 3 的读取方入口：`length > 0` ⇒ 交付记录里必须显示冲突）。 */
export function reportConflicts(facts: readonly ReconciledFact[]): ReconciledFact[] {
  return facts.filter(isConflict);
}

/* ============================================================================
 * 五、渲染：完整交付记录的机读段（引擎组装，子代理不写这一段）
 * ========================================================================== */

/** 机读段落的起止标记（写入、读取、UI、测试共用同一常量）。 */
export const REPORT_BLOCK_BEGIN = "<!-- dsh-graph:executor-report:begin -->";
export const REPORT_BLOCK_END = "<!-- dsh-graph:executor-report:end -->";
/** 段落标题。 */
export const REPORT_BLOCK_TITLE = "## 执行报文（三段）/ 机器事实（自动采集）";

/** 渲染紧凑的采集值：`NOT_COLLECTED: <原因>` 或原值。 */
function renderCollectedValue(c: Collected<unknown> | null): string {
  if (!c) return `${NOT_COLLECTED_MARKER}: 该项未纳入本次采集`;
  if (c.status === "not_collected") return `${NOT_COLLECTED_MARKER}: ${c.reason ?? ""}`.trim();
  return c.value === null ? `${NOT_COLLECTED_MARKER}: 采集到空值` : String(c.value);
}

/**
 * 渲染完整交付记录的机读段。
 *
 * 结构（三段各一节 + 机器事实各一节 + 对账各一节）：
 *
 * ```text
 * <!-- dsh-graph:executor-report:begin -->
 * ## 执行报文（三段）/ 机器事实（自动采集）
 * format: structured|legacy|freeform
 * ### 结果
 * <正文>
 * ### 验证与未验证
 * <正文 或 NOT_PROVIDED: 报文未提供该段>
 * ...
 * ### 机器事实（自动采集）
 * - [collected] key=git.baseline_commit source=machine:git value=<sha>
 * - [not_collected] key=git.changed_paths source=machine:git value=NOT_COLLECTED: <原因>
 * ### 自述与采集对账
 * - [agree] key=git.baseline_commit claimed=<v> collected=<v>
 * - [conflict] key=git.changed_paths claimed=3 collected=5 excerpt=<原文>
 * - [claimed_only] key=git.change_scale claimed=3f/+1/-0 collected=NOT_COLLECTED
 * ### 未登记的机器字段（已忽略）
 * - [ignored] <本行含未登记的机器字段「diff」：已忽略，不纳入对账（原文：…）>
 * <!-- dsh-graph:executor-report:end -->
 * ```
 *
 * **空组显式写 `- （0 条）`**：不写「0 条」会让「没有冲突」与「没做对账」长得一样。
 * 同理，「未登记的机器字段」这一组也总是渲染——不写就等于**静默丢弃**，
 * 而「按指令写了、引擎看不见」正是 g-692 att-003 要消灭的缺陷形态。
 */
export function renderExecutorReportBlock(input: {
  parsed: ReportParseResult;
  facts: ReadonlyArray<{ key: string; collected: Collected<unknown> }>;
  reconciliation: readonly ReconciledFact[];
}): string {
  const lines: string[] = [REPORT_BLOCK_BEGIN, REPORT_BLOCK_TITLE, ""];
  lines.push(`format: ${input.parsed.format}`, "");
  for (const key of REPORT_SECTIONS) {
    const title = REPORT_SECTION_TITLES_ZH[key];
    const sec = input.parsed.sections[key];
    const body = String(sec.text ?? "").trim();
    // 没写的段回显 `NOT_PROVIDED`（判据 5：不推断、不留空白）。
    const filled = body !== "" && !isNotProvided(body);
    const alreadyMarked = !filled && isNotProvided(body);
    /**
     * 该段是不是「本来就标着未提供」（`NOT_PROVIDED` 开头）。
     *
     * 为什么要多这一层：结果文件重读（`parseExecutorReportBlock` → `archiveResultsFacts`）会把每段
     * 正文**原样**带回，缺失段因此以 `NOT_PROVIDED: …` 的字符串形态重新出现。重渲染时若把它当成
     * 「一段恰好这样写的正文」再套一层前缀，标记会逐次叠加成 `NOT_PROVIDED: … NOT_PROVIDED: …`。
     * 原样回显即可：该段仍然读作「未提供」，信息一个字没丢。
     */
    lines.push(`### ${title}`, "");
    if (filled) {
      // 正文逐行原样（不折行、不改写）；标记文本中和，防止正文伪造段落边界。
      for (const l of body.split("\n")) lines.push(neutralMarkers(l));
    } else if (alreadyMarked) {
      for (const l of body.split("\n")) lines.push(neutralMarkers(l));
    } else {
      lines.push(`${REPORT_NOT_PROVIDED}: ${REPORT_NOT_PROVIDED_REASON}（${title}）`);
    }
    lines.push("");
  }
  lines.push("### 机器事实（自动采集）", "");
  if (input.facts.length === 0) lines.push("- （0 条）");
  else {
    for (const f of input.facts) {
      const c = f.collected;
      const tag = c.status === "collected" ? "collected" : "not_collected";
      lines.push(`- [${tag}] key=${f.key} source=machine:git value=${neutralMarkers(renderCollectedValue(c))}`);
    }
  }
  lines.push("");
  lines.push("### 自述与采集对账", "");
  if (input.reconciliation.length === 0) lines.push("- （0 条）");
  else {
    for (const r of input.reconciliation) {
      const parts = [`- [${r.state}] key=${r.key}`];
      parts.push(`claimed=${r.claimed === null ? REPORT_NOT_PROVIDED : neutralMarkers(r.claimed)}`);
      parts.push(`collected=${r.collected === null
        ? (r.collected_reason ? `${NOT_COLLECTED_MARKER}: ${neutralMarkers(r.collected_reason)}` : NOT_COLLECTED_MARKER)
        : neutralMarkers(r.collected)}`);
      if (r.excerpt) parts.push(`excerpt=${neutralMarkers(r.excerpt)}`);
      lines.push(parts.join(" "));
    }
  }
  lines.push("");
  lines.push("> 冲突行同时保留自述与采集两个值，**不以任何一方为准**；哪一个是真相由复核者判断。");
  // g-692 att-003：未登记的机器字段**不能被静默丢弃**（「按指令写了、引擎看不见」是本缺陷形态）。
  // 这一组总是渲染：读取方必须能一眼看出「他写的某个字段引擎不认」，而不是以为「他什么都没写」。
  lines.push("");
  lines.push(`### ${REPORT_IGNORED_FIELDS_TITLE}`, "");
  const notices = Array.isArray(input.parsed?.notices) ? input.parsed.notices : [];
  if (notices.length === 0) lines.push("- （0 条）");
  else for (const n of notices) lines.push(`- [ignored] ${neutralMarkers(n)}`);
  lines.push(REPORT_BLOCK_END);
  return lines.join("\n");
}

/** 「未登记的机器字段」一节的标题（读取方与测试共用同一常量）。 */
export const REPORT_IGNORED_FIELDS_TITLE = "未登记的机器字段（已忽略）";

/** 正文里的标记文本中和为占位（与 g-690 的 `[evidence-marker]` 同一手法）。 */
function neutralMarkers(value: unknown): string {
  return String(value ?? "")
    .replace(/\r\n?/g, " ")
    .split(REPORT_BLOCK_BEGIN).join("[executor-report-marker]")
    .split(REPORT_BLOCK_END).join("[executor-report-marker]")
    .trim();
}

/** 对账行的解析形态（读取方使用；与渲染逐字段对应）。 */
export interface ParsedReconRow {
  state: ReconciledFact["state"] | null;
  key: string;
  claimed: string | null;
  collected: string | null;
  excerpt: string | null;
}

export interface ReportBlockParseResult {
  present: boolean;
  format: string | null;
  sections: Partial<Record<ReportSection, string>>;
  facts: Array<{ state: string; key: string; value: string }>;
  reconciliation: ParsedReconRow[];
  /**
   * g-692 att-003：被显式忽略的**未登记机器字段**说明（`### 未登记的机器字段（已忽略）` 一节）。
   *
   * 读取方靠它区分「他什么都没写机器字段」与「他写了但引擎不认」——后者必须可见，
   * 否则就是「按指令写了、引擎看不见」的静默丢弃。旧文件没有这一节 ⇒ 空数组（兼容）。
   */
  ignored_fields: string[];
  problems: string[];
}

const reconRowRe = () => /^-\s*\[(agree|conflict|claimed_only|collected_only)\]\s+key=(\S+)\s+claimed=(.*?)\s+collected=(.*?)(?:\s+excerpt=(.*))?$/;
const factRowRe = () => /^-\s*\[(collected|not_collected)\]\s+key=(\S+)\s+source=\S+\s+value=(.*)$/;
const ignoredRowRe = () => /^-\s*\[ignored\]\s+(.*)$/;

/**
 * 读取一份结果文件里的执行报文段（**永不抛错**）。
 *
 * `present:false` ⇒ 旧文件（写于本功能之前），调用方保持既有行为——与 g-690 的证据段同一兼容铁律。
 */
export function parseExecutorReportBlock(text: unknown): ReportBlockParseResult {
  const raw = String(text ?? "");
  const out: ReportBlockParseResult = {
    present: false, format: null, sections: {}, facts: [], reconciliation: [], ignored_fields: [], problems: [],
  };
  const begin = raw.indexOf(REPORT_BLOCK_BEGIN);
  if (begin === -1) return out;
  const end = raw.indexOf(REPORT_BLOCK_END, begin + REPORT_BLOCK_BEGIN.length);
  if (end === -1) {
    out.problems.push("执行报文段缺少结束标记（按旧格式处理，不解析）");
    return out;
  }
  out.present = true;
  let section: ReportSection | null = null;
  const buf: Record<ReportSection, string[]> = { result: [], verification: [], risk: [] };
  for (const rawLine of raw.slice(begin + REPORT_BLOCK_BEGIN.length, end).split("\n")) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    const h = headingRe().exec(trimmed);
    if (h) {
      const key = reportSectionOfHeading(h[1]);
      if (key) {
        section = key;
        continue;
      }
      if (trimmed.startsWith("### ")) {
        // 「机器事实」/「自述与采集对账」/「未登记的机器字段」各节：结束三段模式，但不报错。
        section = null;
        continue;
      }
    }
    if (!section) {
      const f = /^format:\s*(\S+)$/.exec(trimmed);
      if (f) {
        out.format = f[1];
        continue;
      }
      const fc = factRowRe().exec(trimmed);
      if (fc) {
        out.facts.push({ state: fc[1], key: fc[2], value: fc[3] });
        continue;
      }
      const ig = ignoredRowRe().exec(trimmed);
      if (ig) {
        out.ignored_fields.push(ig[1]);
        continue;
      }
      const rc = reconRowRe().exec(trimmed);
      if (rc) {
        out.reconciliation.push({
          state: rc[1] as ReconciledFact["state"],
          key: rc[2],
          claimed: rc[3] === REPORT_NOT_PROVIDED ? null : rc[3],
          collected: rc[4],
          excerpt: rc[5] ?? null,
        });
      }
      continue;
    }
    buf[section].push(line);
  }
  for (const key of REPORT_SECTIONS) {
    const body = buf[key].join("\n").trim();
    if (body) out.sections[key] = body;
  }
  return out;
}

/** 一句话摘要（供 GUI 徽标/日志；不参与任何判定）。 */
export function summarizeExecutorReport(p: ReportParseResult): string {
  const filled = REPORT_SECTIONS.filter((k) => !p.missing.includes(k));
  return `format=${p.format} sections=${filled.join("+") || "none"} missing=${p.missing.join("+") || "none"}`;
}
