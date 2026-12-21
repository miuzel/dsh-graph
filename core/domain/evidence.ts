/**
 * g-690：**统一机器证据模型**——把一次 attempt 的交付信息切成三类证据，
 * 且三类**不得互相冒充**（roadmap v1.5.0 Goal 1.5-A）：
 *
 * | 类 | 内容 | 谁产生 |
 * |---|---|---|
 * | **Facts** | Git 基线、候选提交、变更文件、执行命令、测试结果 | 机器采集 |
 * | **Assessment** | 实现说明、设计选择、判据解释、已知风险 | 智能体撰写 |
 * | **Decision** | Reviewer 结论、Supervisor 核验、Human Verdict | 裁决方记录 |
 *
 * ## 为什么不在本模块做判定，只做「分类 + 解析 + 渲染」
 *
 * 三类里**只有 Assessment 的来源是自由文本**；Facts 与 Decision 都有结构化真源
 * （attempt meta / 事件流 / 评审记录）。所以本模块只提供**类型 + 判词 + 机读段落的
 * 解析/渲染**；"某条自述不能算 Facts" 这类判定由原子真源（`core/ops.ts` 的
 * `attemptEvidence()`）在各来源映射时**按真源生成**，不存在「解析自由文本后猜它是不是事实」
 * 这条路径 —— 那正是本目标要禁的冒充路径。
 *
 * ## 兼容（判据 5）
 *
 * - **旧 `results-att-*.md` 零迁移**：没有证据段 ⇒ {@link parseEvidenceBlock} 返回 `present:false`，
 *   调用方保留既有解析结果与正文，绝不报错、绝不丢正文；
 * - **新增小节而不改机器头**：机器头字段保持逐字不变（既有解析器/事件/客户端仍按原字段消费），
 *   三类证据以**独立机读段落**（`<!-- dsh-graph:evidence:begin/end -->`）追加在机器头之后、
 *   正文之前；正文本身**逐字不动**（这是既有 `results-att-*.md` 的兼容底线）；
 * - 段落内每行以 `- [facts] key: value` / `- [assessment] text` / `- [decision] key: value`
 *   的固定形态出现，未知行进 `problems`（不抛错）。
 *
 * ## 适用范围（判据 6）
 *
 * 四要素（**来源 / 所属 attempt / 对应候选 / 采集时间**）挂在**单个来源映射**上，
 * 执行 attempt / review attempt / supervisor 自做改动三条来源共用同一 {@link EvidenceItem} 形状，
 * 区别只在 `source_key` 的取值（`machine:git` / `agent:assessment` / `reviewer:review-attempt` …）。
 *
 * 本模块**零 fs、零抛错、纯函数**：与 `domain/proof.ts`、`domain/criteria-purity.ts` 同一条
 * 依赖方向纪律（不 import 宿主服务、Node 内置、SDK、GUI、提示词资产）。
 */

/** 证据三类的稳定 ASCII 键（闭集；中文展示名由客户端 i18n 渲染，不在此硬编码映射表）。 */
export const EVIDENCE_KINDS = ["facts", "assessment", "decision"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** 三类的说明（唯一定义点：机读段落、提示、测试锚点共用）。 */
export const EVIDENCE_KIND_LABELS: Readonly<Record<EvidenceKind, string>> = Object.freeze({
  facts: "机器事实（机器采集）",
  assessment: "智能体判断（智能体撰写，不是事实）",
  decision: "裁决记录（裁决方记录，不是授权）",
});

/**
 * 四要素缺项（判据 6：每条证据都必须带来源 / 所属 attempt / 对应候选 / 采集时间）。
 * 空串/null 都算缺 —— 用「缺失键」而不是「值为空」表达，让渲染侧能写 `null` 而不是编造。
 */
export const EVIDENCE_REQUIRED_FIELDS = ["source_key", "attempt", "candidate", "collected_at"] as const;
export type EvidenceRequiredField = (typeof EVIDENCE_REQUIRED_FIELDS)[number];

/** 四要素（字段名与 fast_track 的调用方留痕同口径，便于审计者读同一套词）。 */
export interface EvidenceProvenance {
  /** 来源（谁产生的这一类证据）：`machine:git` / `agent:assessment` / `reviewer:<review_id>` … */
  source_key: string;
  /** 所属 attempt（`att-001`）。supervisor 自做改动落在该目标**最近一个** attempt 上。 */
  attempt: string;
  /** 对应候选：`<baseline_commit>..<candidate_commit>`（两个都是机器采集值，不是自报）。 */
  candidate: string;
  /** 采集时间（ISO 8601；取自事件流/attempt meta 的既有时间戳，不另造）。 */
  collected_at: string;
}

/**
 * 一条证据。`[facts]`/`[decision]` 用 `key` + `value`（机读键值），`[assessment]` 用 `text`
 * （自由文本 —— 智能体写什么就是什么，本模块**不解析其语义**）。
 */
export interface EvidenceItem extends EvidenceProvenance {
  kind: EvidenceKind;
  key: string | null;
  value: string | null;
  text: string | null;
}

/** 三组证据 + 该记录的机器采集上下文。 */
export interface EvidenceRecord {
  kind: "record";
  facts: EvidenceItem[];
  assessment: EvidenceItem[];
  decision: EvidenceItem[];
}

/* ============================================================================
 * 硬规则（三条）—— 常量 + 判定函数，供 ops 层与提示词/校验消费
 * ========================================================================== */

/** 三条硬规则（逐字来自 roadmap；常量 = 唯一文案源）。 */
export const EVIDENCE_HARD_RULES = [
  "智能体声称「测试通过」≠ 存在机器证据",
  "测试命令退出成功 ≠ 所有业务判据满足",
  "评审通过 ≠ 负责人已经授权交付",
] as const;

/**
 * 规则①：**自述不得冒充事实**。
 *
 * 智能体把「我跑过测试且通过」写进 Assessment 时，Facts 里**不得出现对应的测试结果条目**。
 * 判定依据是「同一条测试条目是否同时出现在两类里」—— 只按 `key` 比对（`test.` 前缀），
 * 不做任何自然语言理解： Assessment 的文字里写了什么都不会被提升为事实，反过来 Facts 里
 * 的条目也永远来自机器采集映射（见 `core/ops.ts` 的 `attemptEvidence()`）。
 *
 * 返回冲突的 key 列表（空 = 无冒充）。**纯函数**，绝不因脏数据抛错。
 */
export function assessmentFactCollisions(rec: EvidenceRecord): string[] {
  const factKeys = new Set(rec.facts.map((f) => String(f.key ?? "").trim()).filter(Boolean));
  const out = new Set<string>();
  for (const a of rec.assessment) {
    const k = String(a.key ?? "").trim();
    if (k && factKeys.has(k)) out.add(k);
  }
  return [...out].sort();
}

/** 判据是否已被「机器事实」覆盖：只有 Facts 里带 `criteria.<n>.verified` 且值为 `true` 才算。
 *
 *  **注意**：这**不**替换 goal.md 的 `✅已验` 人工标记，也不参与任何门禁；它只回答
 *  「本次 attempt 的机器证据里，判据 n 有没有被验证过」这一个读取问题（判据 3）。 */
export function criteriaVerifiedByFacts(rec: EvidenceRecord, criterion: number): boolean {
  const key = `criteria.${criterion}.verified`;
  return rec.facts.some((f) => String(f.key ?? "") === key && String(f.value ?? "") === "true");
}

/**
 * 规则②：**命令退出成功 ≠ 业务判据满足**——两者必须分别记录。
 *
 * `command.*.exit_code`（机器事实里的「命令跑完了、退出码多少」）与 `criteria.*`（业务判据）
 * 是两组独立的键：本函数返回 `{ commandOk, criteriaVerified }`，**不**把前者折算成后者。
 * 读取方（GUI/报告/审计脚本）必须分别读这两个字段才能下结论。
 */
export function exitCodeVsCriteria(rec: EvidenceRecord): {
  commandOk: boolean;
  commandExitCodes: number[];
  criteriaVerified: number[];
} {
  const codes: number[] = [];
  const verified: number[] = [];
  for (const f of rec.facts) {
    const key = String(f.key ?? "");
    if (key.startsWith("command.") && key.endsWith(".exit_code")) {
      const n = Number(String(f.value ?? "").trim());
      if (Number.isFinite(n)) codes.push(n);
    }
    const m = /^criteria\.(\d+)\.verified$/.exec(key);
    if (m && String(f.value ?? "") === "true") verified.push(Number(m[1]));
  }
  codes.sort((a, b) => a - b);
  verified.sort((a, b) => a - b);
  return { commandOk: codes.length > 0 && codes.every((c) => c === 0), commandExitCodes: codes, criteriaVerified: verified };
}

/* ============================================================================
 * 机读段落的解析 / 渲染
 * ========================================================================== */

/** 证据段落的起止标记（写入、读取、UI、测试共用同一常量；值里出现同名文本一律中和）。 */
export const EVIDENCE_BLOCK_BEGIN = "<!-- dsh-graph:evidence:begin -->";
export const EVIDENCE_BLOCK_END = "<!-- dsh-graph:evidence:end -->";
/** 段落标题（渲染出的可读标题；解析**不依赖**它）。 */
export const EVIDENCE_BLOCK_TITLE = "## 证据分类（Facts / Assessment / Decision）";
/** 分节标题 —— 三类各一节，缺节即该类证据为 0 条（不是错误）。 */
export const EVIDENCE_SECTION_TITLES: Readonly<Record<EvidenceKind, string>> = Object.freeze({
  facts: "### Facts（机器事实）",
  assessment: "### Assessment（智能体判断）",
  decision: "### Decision（裁决记录）",
});

// ⚠️ 一律用**工厂函数**生成正则字面量，绝不在模块级共享实例：
// 事实（本套件实测）：`new RegExp(re.source)` 会**复制源对象当前的 lastIndex**，
// 而 `exec` 命中后 lastIndex 就停在命中末尾；曾经因复用同一实例，第 2 条证据的 source_key
// 被从上一行残留的 lastIndex 起匹配而静默吞掉，最终误报「缺四要素」。
/** 证据行里**唯一**被承认的字段名（渲染与解析共用；任何其它 `k=v` 都是归属不明的条目）。 */
const EVIDENCE_KNOWN_FIELDS: readonly string[] = [
  ...EVIDENCE_REQUIRED_FIELDS, "key", "value", "text",
];
const kindTagRe = () => /^-\s*\[(facts|assessment|decision)\]\s*(.*)$/;
const provFieldRe = () => /^(source_key|attempt|candidate|collected_at)\s*=\s*(.*)$/;
const kvFieldRe = () => /^(key|value|text)\s*=\s*(.*)$/;

/** 值里的标记文本中和为占位（与 g-374 机器头的 `[results-marker]` 同一手法）。 */
function neutralMarkers(value: unknown): string {
  return String(value ?? "")
    .replace(/\r\n?/g, " ")
    .replace(/[\n\u2028\u2029]/g, " ")
    .split(EVIDENCE_BLOCK_BEGIN).join("[evidence-marker]")
    .split(EVIDENCE_BLOCK_END).join("[evidence-marker]")
    .trim();
}

/** 渲染一条证据为单行（`- [kind] source_key=… attempt=… candidate=… collected_at=… key=… value=…`）。 */
export function renderEvidenceLine(item: EvidenceItem): string {
  const parts = [`- [${item.kind}]`];
  for (const f of EVIDENCE_REQUIRED_FIELDS) {
    const v = item[f];
    parts.push(`${f}=${v === null || v === undefined || String(v) === "" ? "null" : renderFieldValue(v)}`);
  }
  if (item.text !== null && item.text !== undefined && String(item.text) !== "") {
    parts.push(`text=${renderFieldValue(item.text)}`);
  }
  if (item.key !== null && item.key !== undefined && String(item.key) !== "") parts.push(`key=${renderFieldValue(item.key)}`);
  if (item.value !== null && item.value !== undefined && String(item.value) !== "") parts.push(`value=${renderFieldValue(item.value)}`);
  return parts.join(" ");
}

/**
 * 单值渲染：字段边界（行首或空白后）的 `k=v` 形态前加 `\`，让读取方知道「这是数据，不是键」。
 *
 * 为什么必须在**写侧**做：值里的 `weird=1` 与真正的键在文本层无法区分，读取侧若自行猜测
 * 「哪些像键」就等于把数据提升成结构（本目标要禁的冒充）。写侧转义 + 读侧还原是唯一无歧义方案
 * （{@link unescapeFieldValue}）。正常值（sha、路径、中文句子）逐字不变。
 */
function renderFieldValue(value: unknown): string {
  // ① 反斜杠转义（往返无损）：`\` → `\\`
  // ② 字段边界（行首或空白后）的 `k=v` 形态前加 `\` —— 读取方据此知道「这是数据，不是键」
  return neutralMarkers(value)
    .replace(/\\/g, "\\\\")
    .replace(/(^|\s)([A-Za-z_][A-Za-z0-9_]*=)/g, "$1\\$2");
}

/** 解析侧还原 {@link renderFieldValue} 的转义（`\k=v` → `k=v`）。 */
function unescapeFieldValue(v: string): string {
  return v.startsWith("\\") ? v.slice(1) : v;
}


/**
 * 渲染整段证据（含三类分节）。空组也渲染出**分节标题 + `- （0 条）`**：
 * 「某类证据为空」必须是**显式的 0**，而不是「没写所以看不见」——后者正是冒充的温床。
 */
export function renderEvidenceBlock(rec: EvidenceRecord): string {
  const lines: string[] = [EVIDENCE_BLOCK_BEGIN, EVIDENCE_BLOCK_TITLE, ""];
  for (const kind of EVIDENCE_KINDS) {
    lines.push(EVIDENCE_SECTION_TITLES[kind], "");
    const group = kind === "facts" ? rec.facts : kind === "assessment" ? rec.assessment : rec.decision;
    if (group.length === 0) lines.push("- （0 条）");
    else for (const item of group) lines.push(renderEvidenceLine(item));
    lines.push("");
  }
  lines.push(...(EVIDENCE_MIXING_NOTE ? [EVIDENCE_MIXING_NOTE, ""] : []));
  lines.push(EVIDENCE_BLOCK_END);
  return lines.join("\n");
}

/** 段落里的固定说明（「三类互不冒充」的读取提示；唯一文案源）。 */
const EVIDENCE_MIXING_NOTE =
  "> Facts 来自机器采集，Assessment 来自智能体撰写（不是事实），Decision 来自裁决方记录（不是授权）。";

/** 解析结果：`present:false` ⇒ 旧格式（无证据段），调用方必须原样保留既有行为。 */
export interface EvidenceParseResult {
  present: boolean;
  record: EvidenceRecord | null;
  /** 解析期问题（未知行、四要素缺失、越界 kind）。**永不因此抛错**。 */
  problems: string[];
  /** 证据段落的原文（含标记；`present:false` 时为 null）。 */
  raw: string | null;
}

const EMPTY_PARSE: EvidenceParseResult = Object.freeze({
  present: false, record: null, problems: [] as string[], raw: null,
});

/**
 * 从一份结果文件全文中解析证据段。
 *
 * 兼容铁律（判据 5）：**没有标记 ⇒ 返回 `present:false`**，不抛错、不臆造空记录。
 * 只有起止标记都独占一行时才算真段落（与 g-374 机器头的 `findResultsHeaderEnd` 同一防御：
 * 正文里讨论这些标记的文本不得把段落提前截断）。
 */
export function parseEvidenceBlock(text: string): EvidenceParseResult {
  const raw = String(text ?? "");
  const begin = raw.indexOf(EVIDENCE_BLOCK_BEGIN);
  if (begin === -1) return { ...EMPTY_PARSE };
  const end = findOwnLineMarker(raw, EVIDENCE_BLOCK_END, begin + EVIDENCE_BLOCK_BEGIN.length);
  const problems: string[] = [];
  if (end === -1) {
    problems.push("证据段缺少独占一行的结束标记（按旧格式处理，不解析）");
    return { present: false, record: null, problems, raw: null };
  }
  const body = raw.slice(begin + EVIDENCE_BLOCK_BEGIN.length, end);
  const record: EvidenceRecord = { kind: "record", facts: [], assessment: [], decision: [] };
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    const m = kindTagRe().exec(line);
    if (!m) continue; // 标题、`- （0 条）`、引用说明、空行：都不是证据行
    const kind = m[1] as EvidenceKind;
    const item: EvidenceItem = {
      kind, source_key: "", attempt: "", candidate: "", collected_at: "",
      key: null, value: null, text: null,
    };
    let key: string | null = null;
    let value: string | null = null;
    let text: string | null = null;
    for (const part of splitFields(m[2], problems)) {
      // 字段边界之外的 `k=v` 文字一律是**值的内容**，不在这里做猜测式提升：
      // 「值里像键」与「键」在文本层无法区分，猜一次就是把数据提升成结构 —— 正是本目标要禁的冒充。
      // 归属不明的唯一判据是：**不是**已知字段名开头 ⇒ splitFields 已报 `未知字段`。
      // 写入侧保证自己的数据不以 `field=` 开头（见 renderFieldValue 的转义）。
      const pv = provFieldRe().exec(part);
      if (pv) {
        const v = unescapeFieldValue(pv[2].trim());
        item[pv[1] as EvidenceRequiredField] = v === "null" ? "" : v;
        continue;
      }
      const kv = kvFieldRe().exec(part);
      if (!kv) {
        problems.push(`未知字段：${oneLine(part).slice(0, 80)}`);
        continue;
      }
      const v = unescapeFieldValue(kv[2].trim());
      if (kv[1] === "key") key = v === "null" ? null : v;
      else if (kv[1] === "value") value = v === "null" ? null : v;
      else text = v === "null" ? null : v;
    }
    item.key = key;
    item.value = value;
    item.text = text;
    const missing = EVIDENCE_REQUIRED_FIELDS.filter((f) => !String(item[f] ?? "").trim());
    if (missing.length > 0) problems.push(`${kind} 证据缺四要素：${missing.join("/")}`);
    if (kind === "assessment") record.assessment.push(item);
    else if (kind === "decision") record.decision.push(item);
    else record.facts.push(item);
  }
  return { present: true, record, problems, raw: raw.slice(begin, end + EVIDENCE_BLOCK_END.length) };
}

/** `k=v k=v` 切分：容忍值里含空格（按下一个已知字段名切）。
 *
 *  前置的「声称成事实」式滑落防护：若字段串**不是**以已知键开头（如 `weird=1 source_key=…`），
 *  把这段前言单独报成未知字段，而不是把它并进第一个已知字段的值里 —— 后者会让
 *  「一个不认识的前缀」静默变成合法字段内容，这正是「归属不明」的温床。 */
function splitFields(s: string, problems: string[]): string[] {
  const src = String(s ?? "").trim();
  if (!src) return [];
  // 一次正则找出所有「字段名=」的位置（`m.index` 一定是该字段名的起点）。
  const re = /(?:^|\s)(source_key|attempt|candidate|collected_at|key|value|text)=/g;
  const starts: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    starts.push(m.index + (m[0].startsWith(" ") ? 1 : 0));
    re.lastIndex = m.index + m[0].length;
  }
  if (starts.length === 0) {
    problems.push(`未知字段：${src.slice(0, 80)}`);
    return [];
  }
  // 首个字段名之前的内容不是任何已知键 —— 必须报出来（不得并进第一个字段的值里）。
  const lead = src.slice(0, starts[0]).trim();
  if (lead) problems.push(`未知字段：${lead.slice(0, 80)}`);
  const out: string[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const stop = i + 1 < starts.length ? starts[i + 1] : src.length;
    out.push(src.slice(starts[i], stop).trim());
  }
  return out;
}

/** 定位**独占一行**的标记（前后都只有空白）。 */
function findOwnLineMarker(raw: string, marker: string, from: number): number {
  let idx = raw.indexOf(marker, from);
  while (idx !== -1) {
    const lineStart = raw.lastIndexOf("\n", idx - 1) + 1;
    const before = raw.slice(lineStart, idx).trim();
    const after = raw.slice(idx + marker.length);
    if (before === "" && /^[ \t]*(\n|$)/.test(after)) return idx;
    idx = raw.indexOf(marker, idx + 1);
  }
  return -1;
}

/** 一句话摘要（供 GUI 徽标/日志；不参与任何判定）。 */
export function summarizeEvidence(rec: EvidenceRecord | null): string {
  if (!rec) return "无证据段（旧格式）";
  return `facts=${rec.facts.length} assessment=${rec.assessment.length} decision=${rec.decision.length}`;
}

function oneLine(s: unknown): string {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}
