// extracted from core/ops.ts (g-746)

import { GraphError } from "./machine.ts";
export const EVIDENCE_SUMMARY_PREFIX = "evidence:";

/** 单条交付证据的字符上限（含前缀），对应质量判据 2 的「单条 ≤160 字符」。 */
export const EVIDENCE_SUMMARY_MAX_CHARS = 160;

/** 单个 JSON 片段超过该长度即判定为「数据倾倒」而不是结构化概要。 */
export const EVIDENCE_SUMMARY_JSON_DUMP_CHARS = 200;

/** 软观测阈值：status 超 40 字符、评论超 800 字符只追加 report.oversize 事件，绝不拒绝。 */
export const OVERSIZE_STATUS_CHARS = 40;
export const OVERSIZE_COMMENT_CHARS = 800;

/** DOM dump 关键词（大小写不敏感）：命中即说明在倾倒运行态 DOM，而不是给断言结论。 */
const EVIDENCE_DOM_DUMP_MARKERS: readonly string[] = [
  "<!doctype",
  "<html",
  "<body",
  "<div",
  "<span",
  "<svg",
  "<script",
  "outerhtml",
  "innerhtml",
  "textcontent",
  "queryselector",
  "getboundingclientrect",
  "getcomputedstyle",
];

/** 代码围栏标记：多行日志/JSON 的典型包装。 */
const EVIDENCE_FENCE_MARKERS: readonly string[] = ["```", "~~~"];

export interface EvidenceSummary {
  suite: string;
  passed: number;
  failed: number;
  exit: number;
  ms: number;
  diffFiles: number;
  diffAdded: number;
  diffRemoved: number;
  commit: string;
}

/** 格式化入参与解析产物同构（单一形态，避免两套字段名漂移）。 */
export type EvidenceSummaryInput = EvidenceSummary;

export type EvidenceSummaryIssue =
  | "empty"
  | "multiline"
  | "code_fence"
  | "json_dump"
  | "dom_dump"
  | "too_long"
  | "format";

export interface EvidenceSummaryValidation {
  ok: boolean;
  issue: EvidenceSummaryIssue | null;
  detail: string;
}

const EVIDENCE_SUMMARY_KEYS: readonly string[] = ["suite", "passed", "failed", "exit", "ms", "diff", "commit"];

function evidenceInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new GraphError(`evidence 概要保持纯函数语义：${field} 必须是非负整数，实际为 ${JSON.stringify(value)}`);
  }
  return value;
}

/** 找出文本里成对括号包起来的片段（启发式，不要求是合法 JSON）：用于识别数据倾倒。 */
function evidenceBracketSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < text.length; i += 1) {
    const open = text[i];
    if (open !== "{" && open !== "[") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === "{" || ch === "[") depth += 1;
      else if (ch === "}" || ch === "]") {
        depth -= 1;
        if (depth === 0) {
          spans.push({ start: i, end: j + 1 });
          i = j;
          break;
        }
      }
    }
  }
  return spans;
}

/**
 * 把结构化概要渲染为**单行**规范形态（质量判据 2 的唯一格式）：
 *   `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`
 *
 * 纯函数、无 IO。非法字段（非整数计数 / 空 suite / 非十六进制 commit）抛 GraphError；
 * 渲染结果超过 `EVIDENCE_SUMMARY_MAX_CHARS` 同样抛错——该函数不允许产出违反契约的行。
 */
export function formatEvidenceSummary(input: EvidenceSummaryInput): string {
  if (!input || typeof input !== "object") throw new GraphError("evidence 概要输入必须是对象");
  const suite = typeof input.suite === "string" ? input.suite.trim() : "";
  if (!suite || /\s/.test(suite)) {
    throw new GraphError(`evidence 概要保持纯函数语义：suite 必须是非空且不含空白的套件标识，实际为 ${JSON.stringify(input.suite)}`);
  }
  const passed = evidenceInt(input.passed, "passed");
  const failed = evidenceInt(input.failed, "failed");
  const exit = evidenceInt(input.exit, "exit");
  const ms = evidenceInt(input.ms, "ms");
  const diffFiles = evidenceInt(input.diffFiles, "diffFiles");
  const diffAdded = evidenceInt(input.diffAdded, "diffAdded");
  const diffRemoved = evidenceInt(input.diffRemoved, "diffRemoved");
  const commitRaw = typeof input.commit === "string" ? input.commit.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{7,40}$/.test(commitRaw)) {
    throw new GraphError(`evidence 概要保持纯函数语义：commit 必须是 7–40 位十六进制 sha，实际为 ${JSON.stringify(input.commit)}`);
  }
  const line =
    `${EVIDENCE_SUMMARY_PREFIX} suite=${suite} passed=${passed} failed=${failed} exit=${exit} ms=${ms}` +
    ` diff=${diffFiles}f/+${diffAdded}/-${diffRemoved} commit=${commitRaw.slice(0, 7)}`;
  if (line.length > EVIDENCE_SUMMARY_MAX_CHARS) {
    throw new GraphError(
      `evidence 概要超长（${line.length} > ${EVIDENCE_SUMMARY_MAX_CHARS} 字符）：缩短 suite 标识或拆分套件，不要靠删格式字段绕过`,
    );
  }
  return line;
}

/**
 * 宽松解析规范单行；非规范文本一律返回 null（**不抛错**，调用方可据此软观测）。
 * 只接受 `EVIDENCE_SUMMARY_KEYS` 这套键——多一个未知键即视为非规范形态（防「概要里夹带私货」）。
 */
export function parseEvidenceSummary(text: unknown): EvidenceSummary | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("\n") || trimmed.includes("\r")) return null;
  if (!trimmed.startsWith(EVIDENCE_SUMMARY_PREFIX)) return null;
  const fields = new Map<string, string>();
  for (const token of trimmed.slice(EVIDENCE_SUMMARY_PREFIX.length).trim().split(/\s+/)) {
    const at = token.indexOf("=");
    if (at <= 0) return null;
    const key = token.slice(0, at);
    if (fields.has(key)) return null;
    fields.set(key, token.slice(at + 1));
  }
  if (fields.size !== EVIDENCE_SUMMARY_KEYS.length) return null;
  for (const key of EVIDENCE_SUMMARY_KEYS) if (!fields.has(key)) return null;
  const suite = fields.get("suite") as string;
  if (!suite) return null;
  const diff = /^(\d+)f\/\+(\d+)\/-(\d+)$/.exec(fields.get("diff") as string);
  if (!diff) return null;
  const commit = fields.get("commit") as string;
  if (!/^[0-9a-f]{7,40}$/.test(commit)) return null;
  const numbers = [fields.get("passed"), fields.get("failed"), fields.get("exit"), fields.get("ms")];
  if (numbers.some((value) => value === undefined || !/^\d+$/.test(value))) return null;
  return {
    suite,
    passed: Number(numbers[0]),
    failed: Number(numbers[1]),
    exit: Number(numbers[2]),
    ms: Number(numbers[3]),
    diffFiles: Number(diff[1]),
    diffAdded: Number(diff[2]),
    diffRemoved: Number(diff[3]),
    commit,
  };
}

/**
 * 「禁止倾倒」的机器化定义（质量判据 2）：一条交付证据**必须**是单行规范概要。
 * 拒绝多行、代码围栏、>200 字符的 JSON 片段、DOM dump 关键词、超长与非规范形态。
 * 返回结构化判定而非抛错，便于上层做软观测（永不硬拒绝用户输入）。
 *
 * 判定顺序固定为 empty → code_fence → multiline → json_dump → dom_dump → too_long → format：
 * 越靠前越具体（先认出「这是围栏日志」「这是 300 字符的 JSON」这类形态，再落到通用的多行/超长），
 * 从而给出可执行的修正建议；每条规则都必须能被单独观测到（core/tests/evidence-summary-g312.test.ts 逐条覆盖）。
 */
export function validateEvidenceSummary(text: unknown): EvidenceSummaryValidation {
  if (typeof text !== "string" || !text.trim()) {
    return { ok: false, issue: "empty", detail: "证据为空：至少给一行 `evidence: …` 结构化概要" };
  }
  for (const fence of EVIDENCE_FENCE_MARKERS) {
    if (text.includes(fence)) {
      return { ok: false, issue: "code_fence", detail: `证据不得包含代码围栏「${fence}」：围栏即多行日志/JSON 倾倒的形态` };
    }
  }
  if (text.includes("\n") || text.includes("\r")) {
    return { ok: false, issue: "multiline", detail: "证据必须是单行：多行正文请落到测试代码或文件里，正文只留一行结构化概要" };
  }
  const spans = evidenceBracketSpans(text);
  const longest = spans.reduce((max, span) => Math.max(max, span.end - span.start), 0);
  if (longest > EVIDENCE_SUMMARY_JSON_DUMP_CHARS) {
    return {
      ok: false,
      issue: "json_dump",
      detail: `证据含 ${longest} 字符的 JSON 片段（上限 ${EVIDENCE_SUMMARY_JSON_DUMP_CHARS}）：请改为断言命令与结论，数据留在测试代码里`,
    };
  }
  const lowered = text.toLowerCase();
  for (const marker of EVIDENCE_DOM_DUMP_MARKERS) {
    if (lowered.includes(marker)) {
      return { ok: false, issue: "dom_dump", detail: `证据含 DOM dump 关键词「${marker}」：DOM 断言应沉淀为测试代码，不倾倒运行态快照` };
    }
  }
  if (text.trim().length > EVIDENCE_SUMMARY_MAX_CHARS) {
    return {
      ok: false,
      issue: "too_long",
      detail: `证据超长（${text.trim().length} > ${EVIDENCE_SUMMARY_MAX_CHARS} 字符）：一套件一行，超出部分改为断言或文件引用`,
    };
  }
  if (!parseEvidenceSummary(text)) {
    return {
      ok: false,
      issue: "format",
      detail: `证据不是规范单行概要，应为：${EVIDENCE_SUMMARY_PREFIX} ${EVIDENCE_SUMMARY_KEYS.map((key) => `${key}=<…>`).join(" ")}`,
    };
  }
  return { ok: true, issue: null, detail: "规范单行结构化概要" };
}
