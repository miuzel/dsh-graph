// extracted from core/ops.ts (g-746)

import { EXECUTION_PROFILES, SUBAGENT_MODES, normalizeExecutionProfile } from "./execution-profile.ts";
import type { SubagentMode } from "./execution-profile.ts";
import { KEEP_ALIVE_EXEMPT_TTL_MS, isKeepAliveModeMalformed, normalizeKeepAliveMode } from "./keepalive.ts";
import type { KeepAliveMode } from "./keepalive.ts";
import { CARE_MODES, CARE_THRESHOLD_MAX_SECONDS, CARE_THRESHOLD_MIN_SECONDS, careEffectiveProjection, isCareModeMalformed, normalizeCareMode, normalizeCareSeconds } from "./care.ts";
import type { CareEffectiveProjection, CareMode } from "./care.ts";
import { HARNESS_MODULE_IDS, normalizeSubagentMode, resolveModuleSwitches } from "./role-profiles.ts";
import type { HarnessModuleId, PromptOverride, ReviewListRawValue } from "./role-profiles.ts";
import { REVIEW_LIST_FIELDS, REVIEW_POLICIES, diagnoseConfigList, isMalformedConfigList, isUnrecognizedReviewPolicy, normalizeReviewPolicy, reviewEffectiveProjection } from "./review-policy.ts";
import type { ReviewListEffective, ReviewListFieldKey, ReviewPolicy } from "./review-policy.ts";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { recallMemory } from "./memory.ts";
import { appendEvent } from "./events.ts";
import type { MemoryEntry } from "./events.ts";
import { GraphError } from "./machine.ts";
import { schemaErrorResponse, settingsPostSchema, validateSchema } from "./schema.ts";
import { replaceFileAtomic } from "./platform.ts";
export interface ProjectConfig {
  executor: { provider: string | null; model: string | null; mode: SubagentMode | null; reasoning_effort?: string | null };
  defaults: {
    review: { reviewer: string | null; prompt: string | null };
    pk: { lanes: number | null; sandbox: string | null };
  };
  supervisor: {
    automation: Record<string, string | null>;
    /** g-440：Agent Teams 最小契约开关（负责人资格判定）。null/未配置 = off。 */
    agent_teams: boolean | null;
    /**
     * g-645：主管 timeline 提示词开关。`null`/缺失/畸形读值 = 未配置 = 默认 true；
     * 只有显式 false 禁止主管并 suppress 分工段。子代理禁令不读此字段。
     */
    timeline: boolean | null;
    /**
     * g-649：小改动批量验证豁免开关。**默认开启**：`null`/未配置/畸形值都按 `true` 消费
     * （`normalizeMinorBatchVerification`），只有显式 `false` 才关闭注入。
     */
    minor_batch_verification?: boolean | null;
    /**
     * g-505：主管上下文缓存保活的项目级三态（归一读值）。`null`/缺失 = 未配置 = `inherit`。
     * 写侧 schema 只接受 `inherit`/`true`/`false`/null（拒绝隐式形态）。
     */
    keep_alive?: KeepAliveMode | null;
    /**
     * g-505 B5：**显式可信长 TTL**（可选，默认 null = 未知 ⇒ 短缓存有界策略）。
     * 只接受同时给出完整 provider+model+ttl_ms 的条目；ttl_ms 必须 ≥
     * `KEEP_ALIVE_EXEMPT_TTL_MS` 且 ≤ 24h。只有与**当前观察到的正常 loop route** 精确匹配时才豁免；
     * 绝不按 provider/model 名字猜。
     */
    keep_alive_ttl?: { provider: string; model: string; ttl_ms: number } | null;
    /** 读侧元信息：keep_alive_ttl 存在但形态非法（按未知 TTL 处理，不豁免）。 */
    keep_alive_ttl_malformed?: boolean;
    /** 读侧元信息：非法条目的 JSON 安全投影（仅展示）。 */
    keep_alive_ttl_raw?: unknown;
    /**
     * g-505 **仅读侧元信息**（写侧 schema 明确拒绝）：`supervisor.keep_alive` 原始值存在但
     * 无法判定为三态之一。宿主与调度器据此 **fail-closed 按关闭处理**，绝不把坏值归一
     * `inherit` 后默认启用。
     */
    keep_alive_malformed?: boolean;
    /** g-505 **仅读侧元信息**：畸形原始值的 JSON 安全投影（仅用于展示/诊断，绝不回写）。 */
    keep_alive_raw?: unknown;
    /**
     * g-506：子代理长任务关照的项目级三态（`inherit`/`true`/`false`）。未配置/缺失 ⇒ `null`。
     * 畸形原始值 ⇒ 归一为 `inherit` 且 `care_malformed=true`（宿主/调度器 fail-closed 关闭）。
     */
    care?: CareMode | null;
    /** g-506 **仅读侧元信息**：`supervisor.care` 原始值（畸形判定用，绝不回写）。 */
    care_raw?: unknown;
    /** g-506 **仅读侧元信息**：`supervisor.care` 原始值无法判定为三态之一。 */
    care_malformed?: boolean;
    /** g-506：项目级任务工作阈值（秒）；`null` = 继承全局。 */
    care_threshold_seconds?: number | null;
    /** g-506：项目级复查间隔（秒）；`null` = 继承全局。 */
    care_recheck_seconds?: number | null;
    /** g-506 **仅读侧元信息**：时间参数原始值存在但非法（按继承处理并显示告警）。 */
    care_threshold_seconds_malformed?: boolean;
    care_recheck_seconds_malformed?: boolean;
    /**
     * g-618：项目级「首次全量、后续精简」开关。`null` = 未配置 = **开启**（默认）；
     * `false` = 逐字回退「每份都内联完整纪律」的旧行为。它只管文案投递方式，不是纪律内容 override。
     */
    care_wake_compact?: boolean | null;
    /** g-506：关照的**项目半边**只读投影（host 会以真实全局值重新投影后下发 UI/REST）。 */
    care_effective?: CareEffectiveProjection;
  };
  prompt_overrides: { subagent: PromptOverride };
  /**
   * g-480：harness 模块可选开关（workspace 级单层）。未配置/缺失 = `null` = **开启**（与改造前逐字节一致）。
   * 读侧只暴露五个键的真值；旧键 `memory.tools_enabled` 的迁移痕迹见 `modules_legacy_keys`。
   */
  modules: Record<HarnessModuleId, boolean | null>;
  /**
   * g-480 **仅读侧元信息**（非配置项，写侧 schema 明确拒绝）：哪些模块的生效值来自**已弃用**的旧键。
   * 用于「明确弃用 + 旧值迁移」的可追溯性；一旦写侧写入 `modules.<id>`，对应旧键即被删除。
   */
  modules_legacy_keys?: Partial<Record<HarnessModuleId, string>>;
  /**
   * g-311/g-435：顶层 review 配置——policy 未配置/空/非三值一律为 null；三项列表支持未配置(null)与显式列表。
   * `config_malformed` / `invalid_fields` 是**仅读侧元信息**（非配置项，写侧 schema 明确拒绝），
   * 用于表达「字段存在但不可解析/无法判定」的畸形态；二者绝不作为配置值参与往返。
   */
  review: {
    policy: ReviewPolicy | null;
    regions?: ReviewListRawValue;
    contract_paths?: ReviewListRawValue;
    non_product_prefixes?: ReviewListRawValue;
    /** 整档 YAML 不可解析或 review 段结构无法判定 ⇒ fail-closed 信号（读侧元信息，非配置项）。 */
    config_malformed?: boolean;
    /** 逐字段畸形原因：字段名 → 指向 project.yaml 的用户可读说明（读侧元信息，非配置项）。 */
    invalid_fields?: Record<string, string>;
    /**
     * g-442：三项列表字段的**只读投影**（生效值 + 来源 + 畸形态 + 写侧约束）。
     * 与 `config_malformed`/`invalid_fields` 同为读侧元信息：写侧 schema 明确拒绝，绝不参与往返。
     */
    effective?: Record<ReviewListFieldKey, ReviewListEffective>;
  };
}

const AUTOMATION_KEYS = [
  "scope_planning",
  "integration_decision",
  "rework",
  "memory_promotion",
  "skill_proposal",
  "release",
] as const;
const AUTOMATION_VALUES = ["human", "ai"] as const;
const PROMPT_OVERRIDE_KEYS = ["subagent"] as const;

/** 行缩进长度（空格/tab 计长）。 */
function lineIndent(l: string): number {
  return /^[ \t]*/.exec(l)![0].length;
}

/** 在 lines[start..end) 内找「恰好为 indent 缩进的 key[:]」行，返回行号或 -1。 */
function findKeyLine(lines: string[], key: string, indent: number, start: number, end: number): number {
  const prefix = " ".repeat(indent);
  for (let i = start; i < end; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (!l.startsWith(prefix)) continue;
    const body = l.slice(prefix.length);
    if (body === key || body.startsWith(key + ":")) return i;
  }
  return -1;
}

/** block 头行（<indent><key>:）的「内容行」结束索引（exclusive）：首个缩进 <= blockIndent 的行。
 *  注释行（首个非空白是 #）不参与结构判定——它们不缩进/不结块，跨块注释（如块内被 # 注释掉的
 *  字段行）不干扰块边界。 */
function blockChildrenEnd(lines: string[], blockIdx: number, blockIndent: number): number {
  for (let i = blockIdx + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (/^[ \t]*#/.test(l)) continue; // comment-only line: 不参与块边界
    if (lineIndent(l) <= blockIndent) return i;
  }
  return lines.length;
}

/** 解析 YAML 单行标量（支持双引号/单引号/裸值；截断行尾注释），返回解码值或 ""。 */
function parseYamlScalar(raw: string): string | null {
  let s = raw.trim();
  if (s === "" || s === "null" || s === "~") return null;
  if (s.startsWith('"')) return decodeDoubleQuoted(s);
  if (s.startsWith("'")) return decodeSingleQuoted(s);
  // 裸值：去掉行尾注释（以「空白+#」为界）
  const idx = s.search(/\s#/);
  if (idx >= 0) s = s.slice(0, idx);
  s = s.trim();
  return s === "" ? null : s;
}

function decodeDoubleQuoted(s: string): string {
  let out = "";
  let i = 1;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') return out;
    if (c === "\\") {
      const n = s[i + 1];
      if (n === "n") out += "\n";
      else if (n === "t") out += "\t";
      else if (n === "r") out += "\r";
      else if (n === '"') out += '"';
      else if (n === "\\") out += "\\";
      else if (n === "/") out += "/";
      else if (n === "u") { out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16)); i += 4; }
      else if (n === "U") { out += String.fromCodePoint(parseInt(s.slice(i + 2, i + 10), 16)); i += 8; }
      else out += "\\" + n;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function decodeSingleQuoted(s: string): string {
  let out = "";
  let i = 1;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      // '' → 单引号
      if (s[i + 1] === "'") { out += "'"; i += 2; continue; }
      return out;
    }
    out += c;
    i++;
  }
  return out;
}

/** 把 raw（`key: <value>  # comment` 的值部分）拆成 value 与注释（注释含前导空白；无注释则 ""）。 */
function splitValueComment(raw: string): { value: string; comment: string } {
  const t = raw.trimStart();
  let inDQ = false, inSQ = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inDQ) { if (c === "\\") { i++; continue; } if (c === '"') inDQ = false; continue; }
    if (inSQ) { if (c === "'") inSQ = false; continue; }
    if (c === '"') { inDQ = true; continue; }
    if (c === "'") { inSQ = true; continue; }
    if (c === "#" && (i === 0 || /[ \t]/.test(t[i - 1]))) {
      let j = i - 1;
      while (j > 0 && /[ \t]/.test(t[j])) j--;
      return { value: t.slice(0, j + 1).trimEnd(), comment: t.slice(j + 1) };
    }
  }
  return { value: t.trimEnd(), comment: "" };
}

/** 读取叶子标量（路径如 ["defaults","pk","lanes"]）。缺失返回 null。 */
export function readScalarByPath(lines: string[], path: string[]): string | null {
  let start = 0, end = lines.length, indent = 0;
  let idx = -1;
  for (let lvl = 0; lvl < path.length; lvl++) {
    const key = path[lvl];
    idx = findKeyLine(lines, key, indent, start, end);
    if (idx < 0) return null;
    const keyIndent = lineIndent(lines[idx]);
    if (lvl < path.length - 1) {
      indent = keyIndent + 2;
      start = idx + 1;
      end = blockChildrenEnd(lines, idx, keyIndent);
    } else {
      const raw = lines[idx].slice(keyIndent + key.length + 1); // `key: `
      return parseYamlScalar(raw);
    }
  }
  return null;
}

/** 列表字段读侧判定结果：`value` 为原样取值，`malformed` 表示「字段存在但无法判定」。 */
interface ListReadResult {
  value: ReviewListRawValue;
  malformed: boolean;
}

/**
 * 逐行读取字符串列表（路径如 ["review","regions"]），**绝不产生内部哨兵**。
 *
 * - 未配置/键不存在/显式 `null`/`~` → `{value:null, malformed:false}`（合法未配置）；
 * - 显式 `[]` → `{value:[], malformed:false}`；
 * - 字段存在但取值为非列表标量，或列表含 null/纯数字等非字符串元素 → **原样透出取值**并置
 *   `malformed:true`（fail-closed，绝不返回 null 冒充「未配置」）。
 *
 * 本函数只在整档 YAML 不可解析（parsedDoc 为 null，此时整体由 `detectConfigMalformed` 判为畸形）
 * 或键不在已解析文档中时兜底；可解析文档的字段级判定见 readProjectConfig 内的 `list()`。
 */
function readListByPath(lines: string[], path: string[]): ListReadResult {
  let start = 0, end = lines.length, indent = 0;
  let idx = -1;
  for (let lvl = 0; lvl < path.length; lvl++) {
    const key = path[lvl];
    idx = findKeyLine(lines, key, indent, start, end);
    if (idx < 0) return { value: null, malformed: false };
    const keyIndent = lineIndent(lines[idx]);
    if (lvl < path.length - 1) {
      indent = keyIndent + 2;
      start = idx + 1;
      end = blockChildrenEnd(lines, idx, keyIndent);
    } else {
      const raw = lines[idx].slice(keyIndent + key.length + 1).trim();
      const { value: valPart } = splitValueComment(raw);
      // 内联形态：null / ~ ⇒ 合法未配置
      if (valPart === "null" || valPart === "~") return { value: null, malformed: false };
      if (valPart.startsWith("[") && valPart.includes("]")) {
        const inside = valPart.slice(1, valPart.indexOf("]")).trim();
        if (inside === "") return { value: [], malformed: false };
        const items: unknown[] = [];
        let malformed = false;
        for (const s of inside.split(",")) {
          const t = s.trim();
          // 未加引号的 null / 空项 / 纯数字在 YAML 语义下都不是字符串 ⇒ 畸形；原样透出以便机读判定
          if (t === "null" || t === "~" || t === "") {
            items.push(null);
            malformed = true;
            continue;
          }
          if (/^\d+$/.test(t)) {
            items.push(Number(t));
            malformed = true;
            continue;
          }
          const parsed = parseYamlScalar(s);
          if (parsed === null) {
            items.push(t);
            malformed = true;
          } else {
            items.push(parsed);
          }
        }
        return { value: items, malformed };
      }
      // 多行列表形态：收集子行 `- item`
      const listEnd = blockChildrenEnd(lines, idx, keyIndent);
      const out: string[] = [];
      let foundAnyListItem = false;
      for (let i = idx + 1; i < listEnd; i++) {
        const l = lines[i];
        if (l.trim() === "" || /^[ \t]*#/.test(l)) continue;
        const itemMatch = /^[ \t]*-[ \t]*(.*)$/.exec(l);
        if (itemMatch) {
          foundAnyListItem = true;
          const parsed = parseYamlScalar(itemMatch[1]);
          if (parsed !== null) out.push(parsed);
        }
      }
      if (foundAnyListItem) return { value: out, malformed: false };
      if (valPart === "[]") return { value: [], malformed: false };
      if (valPart === "" || valPart === "null" || valPart === "~") return { value: null, malformed: false };
      // 手写非列表标量（例如 contract_paths: 123）：原样透出并标为畸形（绝不返回 null 冒充「未配置」）
      const scalar = parseYamlScalar(valPart);
      return { value: (scalar ?? valPart) as ReviewListRawValue, malformed: true };
    }
  }
  return { value: null, malformed: false };
}

/** 是否为「普通映射」（非 null、非数组）。 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 整档/结构级畸形判定（fail-closed 信号源）。
 *
 * 不变量（g-435 第三轮独立复核 F1）：**「字段不存在 ⇒ 合法未配置」与「字段存在但不可解析/无法判定 ⇒ 畸形」
 * 严格区分**；仅在后者返回 true，调用方必须安全升级 strict（绝不套默认放行）。
 *
 * - 整档 YAML 不可解析（未闭合 flow、Tab 缩进等语法错误）⇒ 畸形（保守做法：无法逐字段判定时整体不可信，
 *   `policy` 标量同样「读不到就不放行」）；
 * - 整档是标量/数组（非映射）⇒ 无法判定任何字段 ⇒ 畸形；
 * - `review` 段存在但不是映射（`review: 123` / `review: []`）⇒ 畸形；缺失或显式 `null` ⇒ 合法未配置；
 * - 空档 / 纯注释档（解析得 null 且非语法错误）⇒ **合法未配置**，不是畸形。
 */
function detectConfigMalformed(parsedDoc: unknown, parseFailed: boolean): boolean {
  if (parseFailed) return true;
  if (parsedDoc === null || parsedDoc === undefined) return false;
  if (!isPlainObject(parsedDoc)) return true;
  if ("review" in parsedDoc) {
    const rv = parsedDoc.review;
    if (rv !== null && rv !== undefined && !isPlainObject(rv)) return true;
  }
  return false;
}

/** 读取 prompt_overrides.<key> 的三态覆盖。未配置/缺失 → default（继承 profile 全局值）。
 *  编码形态：裸 `default` → default；`disable`/`null`/`~`/`""`/`''`/空 → disable；
 *  其余标量（含 `writeProjectConfig` 用 JSON.stringify 编码的多行文本）→ override 并解码转义。 */
export function readPromptOverride(root: string, key: "subagent"): PromptOverride {
  const file = join(root, "project.yaml");
  if (!existsSync(file)) return { state: "default", value: null };
  const lines = readFileSync(file, "utf8").split("\n");
  const { value } = readPromptOverrideConfig(lines, key);
  if (value === null) return { state: "default", value: null };
  return value;
}

function readPromptOverrideConfig(lines: string[], key: string): { value: PromptOverride | null } {
  const poIdx = findKeyLine(lines, "prompt_overrides", 0, 0, lines.length);
  if (poIdx < 0) return { value: null }; // 未配置 → default
  const indent = lineIndent(lines[poIdx]);
  const end = blockChildrenEnd(lines, poIdx, indent);
  const kIdx = findKeyLine(lines, key, indent + 2, poIdx + 1, end);
  if (kIdx < 0) return { value: null }; // 未配置该键 → default
  const raw = lines[kIdx].slice(lineIndent(lines[kIdx]) + key.length + 1);
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") return { value: { state: "disable", value: null } };
  if (trimmed === "default") return { value: { state: "default", value: null } };
  // g-333：`disable` **裸字面量**必须读成 disable 态——它与 `default` 同为对外声明的状态名
  // （schema_hints 广告 default/override/disable）。此前只认 `""`，裸写 `subagent: disable` 会被
  // 当成 override 文本 "disable" 注入子代理 prompt（「看起来能配、实际注入垃圾」的同类缺陷）；
  // 规范化写入仍是 `""`（writeProjectConfig），两种形态自此等价读回。
  // 带引号的 `"disable"` 仍按 YAML 标量语义视为显式文本覆盖（需要文本时用引号转义）。
  if (trimmed === "disable") return { value: { state: "disable", value: null } };
  if (trimmed === '""' || trimmed === "''") return { value: { state: "disable", value: null } };
  const decoded = parseYamlScalar(raw);
  if (decoded === null) return { value: { state: "disable", value: null } };
  if (decoded === "") return { value: { state: "disable", value: null } };
  return { value: { state: "override", value: decoded } };
}

/** 读取整个 workspace 配置（settings 面板回填用）。 */
export function readProjectConfig(root: string): ProjectConfig {
  const file = join(root, "project.yaml");
  if (!existsSync(file)) {
    return {
      executor: { provider: null, model: null, mode: null },
      defaults: { review: { reviewer: null, prompt: null }, pk: { lanes: null, sandbox: null } },
      supervisor: { automation: Object.fromEntries(AUTOMATION_KEYS.map((k) => [k, null])), agent_teams: null, timeline: null, minor_batch_verification: null, keep_alive: null, keep_alive_ttl: null, keep_alive_ttl_malformed: false, care: null, care_malformed: false, care_threshold_seconds: null, care_recheck_seconds: null, care_threshold_seconds_malformed: false, care_recheck_seconds_malformed: false, care_wake_compact: null },
      prompt_overrides: { subagent: { state: "default", value: null } },
      // g-480：文件缺省 ⇒ 六个模块全部 null（未配置 = 各模块默认值，纸条默认关闭），无旧键可迁移。
      modules: Object.fromEntries(HARNESS_MODULE_IDS.map((k) => [k, null])) as Record<HarnessModuleId, boolean | null>,
      review: {
        policy: null,
        regions: null,
        contract_paths: null,
        non_product_prefixes: null,
        // 文件缺省时同样下发只读投影（全部为普适缺省来源），UI 无需自备第二份默认值
        effective: reviewEffectiveProjection({ regions: null, contract_paths: null, non_product_prefixes: null }),
      },
    };
  }
  const rawText = readFileSync(file, "utf8");

  // 尝试使用完整 YAML 解析器作为备选读取，精准支持包含 flow-style 映射或标量类型判定的合法配置
  let parsedDoc: any = null;
  let parseFailed = false;
  try {
    parsedDoc = parseYaml(rawText);
  } catch {
    parseFailed = true;
  }

  // 整档/结构级畸形判定（fail-closed 信号源）：
  // 「字段不存在 ⇒ 合法未配置」与「字段存在但不可解析/无法判定 ⇒ 畸形」严格区分（见 detectConfigMalformed）。
  const documentMalformed = detectConfigMalformed(parsedDoc, parseFailed);

  const lines = rawText.split("\n");
  const scal = (path: string[]): string | null => {
    if (parsedDoc && typeof parsedDoc === "object") {
      let cur = parsedDoc;
      for (const p of path) {
        if (cur && typeof cur === "object" && p in cur) cur = cur[p];
        else { cur = undefined; break; }
      }
      if (cur !== undefined) return cur === null ? null : String(cur);
    }
    return readScalarByPath(lines, path);
  };

  // 布尔标量读取（fail-safe）。仅接受**真布尔**（YAML `true`/`false`）或行级 `true`/`false`
  // 字面量；其余（缺失 / null / 字符串 / 数字 / 映射）一律视为**未配置（null）**，由各字段自己的
  // 默认口径决定开/关：agent_teams 默认 off，modules 与 supervisor.timeline 默认 on。
  // 因而 `agent_teams: yes` 不会误开扇出，畸形 timeline 也不会把主管误禁用。
  const boolScalar = (path: string[]): boolean | null => {
    if (parsedDoc && typeof parsedDoc === "object") {
      let cur: any = parsedDoc;
      let found = true;
      for (const p of path) {
        if (cur && typeof cur === "object" && p in cur) cur = cur[p];
        else { found = false; break; }
      }
      if (found) return typeof cur === "boolean" ? cur : null;
      return null;
    }
    const raw = readScalarByPath(lines, path);
    if (raw === null) return null;
    const s = raw.trim().toLowerCase();
    if (s === "true") return true;
    if (s === "false") return false;
    return null;
  };

  const list = (path: string[]): ListReadResult => {
    // 优先尝试从 parsedDoc 读取以获取真实的数组结构与元素类型
    if (isPlainObject(parsedDoc)) {
      let cur: unknown = parsedDoc;
      let foundKey = true;
      for (const p of path) {
        if (isPlainObject(cur) && p in cur) cur = cur[p];
        else { foundKey = false; break; }
      }
      if (foundKey) {
        if (cur === null || cur === undefined) return { value: null, malformed: false };
        if (!Array.isArray(cur)) {
          // 字段存在但取值不是列表（例如 123、"x"、映射）：原样透出并标为畸形，绝不冒充「未配置」
          return { value: cur as ReviewListRawValue, malformed: true };
        }
        const arr = cur as unknown[];
        // 元素原样透出（含非字符串元素）；畸形判定**唯一真源** = 引擎同一条诊断
        //（非数组/非字符串/空串/绝对路径/尾随斜杠/`..`/重复），读侧不再自持窄口径谓词
        return { value: arr as string[], malformed: isMalformedConfigList(arr, false) };
      }
    }
    // 文档不可解析或键不在顶层映射：退回逐行读取（同样不产生哨兵）；
    // 逐行形态自身的信号（标量解析失败等）保留，并与引擎诊断取并集 ⇒ 只增不减
    const fallback = readListByPath(lines, path);
    return { value: fallback.value, malformed: fallback.malformed || isMalformedConfigList(fallback.value, false) };
  };

  // review.policy 标量：字段存在但取值无法判定为字符串三值 ⇒ 畸形。
  // 读侧仍归一为三值/null（保持既有「未配置 → 按类型派生」语义），畸形性由 config_malformed 承担 fail-closed。
  const policyRead = (): { value: ReviewPolicy | null; malformed: boolean } => {
    if (isPlainObject(parsedDoc) && "review" in parsedDoc) {
      const rv = parsedDoc.review;
      if (isPlainObject(rv) && "policy" in rv) {
        const rawPolicy = rv.policy;
        if (rawPolicy === null || rawPolicy === undefined) return { value: null, malformed: false };
        if (typeof rawPolicy === "string") {
          return { value: normalizeReviewPolicy(rawPolicy), malformed: isUnrecognizedReviewPolicy(rawPolicy) };
        }
        if (typeof rawPolicy === "number" || typeof rawPolicy === "boolean") {
          return { value: normalizeReviewPolicy(String(rawPolicy)), malformed: true };
        }
        return { value: null, malformed: true }; // 映射/数组：无法判定
      }
    }
    return { value: normalizeReviewPolicy(scal(["review", "policy"])), malformed: false };
  };

  const regionsRead = list(["review", "regions"]);
  const contractRead = list(["review", "contract_paths"]);
  const nonProductRead = list(["review", "non_product_prefixes"]);
  const policyResult = policyRead();

  /**
   * g-505：`supervisor.keep_alive` 的读侧装配（**原始值判畸形**，不拿归一后的形态判）。
   *
   * - 合法形态（真布尔 / `"inherit"`/`"true"`/`"false"` / 缺失 / null）⇒ 归一三态；
   *   未配置保持 `null`（与显式 `inherit` 语义相同，但读回形状可区分）。
   * - 畸形形态（数字、映射、数组、`"yes"`、`"on"`…）⇒ `keep_alive` 归一为 `inherit` 以保持
   *   既有读回类型，但 **`keep_alive_malformed = true`** 且原值以 JSON 安全形态透出。
   *   宿主/调度器必须据此 **fail-closed 关闭**，绝不「归一 inherit ⇒ 默认开启」。
   * - 整档 YAML 不可解析 ⇒ 无法确认任何 supervisor 配置 ⇒ 同样 fail-closed。
   */
  const keepAliveRead = (): Pick<ProjectConfig["supervisor"], "keep_alive" | "keep_alive_malformed" | "keep_alive_raw"> => {
    if (documentMalformed) {
      return { keep_alive: null, keep_alive_malformed: true, keep_alive_raw: null };
    }
    let raw: unknown;
    let present = false;
    if (isPlainObject(parsedDoc) && "supervisor" in parsedDoc) {
      const sv = (parsedDoc as any).supervisor;
      if (isPlainObject(sv) && "keep_alive" in sv) {
        raw = sv.keep_alive;
        present = true;
      }
    } else {
      const lineValue = readScalarByPath(lines, ["supervisor", "keep_alive"]);
      if (lineValue !== null) {
        raw = lineValue;
        present = true;
      }
    }
    if (!present || raw === null || raw === undefined) {
      return { keep_alive: null, keep_alive_malformed: false };
    }
    if (isKeepAliveModeMalformed(raw)) {
      // 原值只做 JSON 安全投影（标量/数组/映射都会被 JSON 序列化截断），不参与写回。
      let safeRaw: unknown = null;
      try { safeRaw = JSON.parse(JSON.stringify(raw)); } catch { safeRaw = null; }
      return { keep_alive: normalizeKeepAliveMode(raw), keep_alive_malformed: true, keep_alive_raw: safeRaw };
    }
    return { keep_alive: normalizeKeepAliveMode(raw), keep_alive_malformed: false };
  };
  const keepAliveConfig = keepAliveRead();

  /**
   * g-506：`supervisor.care*` 的读侧装配（**原始值判畸形**，与 keep_alive 同口径）。
   *
   * - `care` 合法三态/真布尔/未配置 ⇒ 归一；畸形 ⇒ 归一 `inherit` 但 `care_malformed=true`
   *   （宿主 fail-closed 关闭，绝不把坏值当「开」）。
   * - 时间参数非法存在值 ⇒ 归一 `null`（继承）但 *_malformed=true（界面告警，不静默）。
   * - 项目半边 `care_effective` 只作提示；host 会以真实全局值重新投影。
   */
  const careRead = (): Pick<
    ProjectConfig["supervisor"],
    | "care" | "care_raw" | "care_malformed"
    | "care_threshold_seconds" | "care_threshold_seconds_malformed"
    | "care_recheck_seconds" | "care_recheck_seconds_malformed"
    | "care_wake_compact"
    | "care_effective"
  > => {
    const sv = isPlainObject(parsedDoc) && isPlainObject((parsedDoc as any).supervisor)
      ? (parsedDoc as any).supervisor as Record<string, unknown>
      : null;
    const pickRaw = (key: string): { present: boolean; value: unknown } => {
      if (sv && key in sv) return { present: true, value: sv[key] };
      const lineValue = readScalarByPath(lines, ["supervisor", key]);
      return { present: lineValue !== null, value: lineValue };
    };
    const modeRaw = pickRaw("care");
    const thresholdRaw = pickRaw("care_threshold_seconds");
    const recheckRaw = pickRaw("care_recheck_seconds");
    const wakeCompactRaw = pickRaw("care_wake_compact");
    const threshold = normalizeCareSeconds(thresholdRaw.present ? thresholdRaw.value : null);
    const recheck = normalizeCareSeconds(recheckRaw.present ? recheckRaw.value : null);
    const modeMalformed = documentMalformed
      || (modeRaw.present && isCareModeMalformed(modeRaw.value));
    const stored: CareMode | null = modeRaw.present && !documentMalformed
      ? normalizeCareMode(modeRaw.value)
      : null;
    let safeRaw: unknown = null;
    if (modeRaw.present) {
      try { safeRaw = JSON.parse(JSON.stringify(modeRaw.value)); } catch { safeRaw = null; }
    }
    const projectHalf = {
      mode: modeMalformed ? (modeRaw.value as any) : stored,
      thresholdSeconds: threshold,
      recheckSeconds: recheck,
    };
    return {
      care: stored,
      ...(modeRaw.present ? { care_raw: safeRaw } : {}),
      care_malformed: modeMalformed,
      care_threshold_seconds: threshold,
      care_threshold_seconds_malformed: thresholdRaw.present && threshold === null,
      care_recheck_seconds: recheck,
      care_recheck_seconds_malformed: recheckRaw.present && recheck === null,
      care_wake_compact: wakeCompactRaw.present && !documentMalformed && wakeCompactRaw.value === false ? false : null,
      care_effective: careEffectiveProjection(projectHalf, { enabled: null, thresholdSeconds: null, recheckSeconds: null }),
    };
  };
  const careConfig = careRead();

  /**
   * g-505 B5：`supervisor.keep_alive_ttl` 的读侧装配（可选显式可信长 TTL）。
   * 只认完整 `{provider, model, ttl_ms}` 映射；provider/model 非空字符串（≤128），
   * ttl_ms 为 [KEEP_ALIVE_EXEMPT_TTL_MS, 24h] 的整数。缺失/null ⇒ null（未知）。
   * 形态非法 ⇒ `keep_alive_ttl_malformed=true` + safe raw，但**不**关闭保活（回落未知 TTL 策略）。
   */
  const keepAliveTtlRead = (): Pick<ProjectConfig["supervisor"], "keep_alive_ttl" | "keep_alive_ttl_malformed" | "keep_alive_ttl_raw"> => {
    if (documentMalformed) return { keep_alive_ttl: null, keep_alive_ttl_malformed: true, keep_alive_ttl_raw: null };
    let raw: unknown;
    let present = false;
    if (isPlainObject(parsedDoc) && "supervisor" in parsedDoc) {
      const sv = (parsedDoc as any).supervisor;
      if (isPlainObject(sv) && "keep_alive_ttl" in sv) { raw = sv.keep_alive_ttl; present = true; }
    }
    if (!present || raw === null || raw === undefined) return { keep_alive_ttl: null, keep_alive_ttl_malformed: false };
    const malformed = (safeRaw: unknown = raw) => {
      let safe: unknown = null;
      try { safe = JSON.parse(JSON.stringify(safeRaw)); } catch { safe = null; }
      return { keep_alive_ttl: null, keep_alive_ttl_malformed: true, keep_alive_ttl_raw: safe };
    };
    if (!isPlainObject(raw)) return malformed();
    const keys = Object.keys(raw);
    if (keys.some((k) => !["provider", "model", "ttl_ms"].includes(k))) return malformed();
    const provider = raw.provider;
    const model = raw.model;
    const ttl = raw.ttl_ms;
    if (typeof provider !== "string" || provider.trim() === "" || provider.length > 128) return malformed();
    if (typeof model !== "string" || model.trim() === "" || model.length > 128) return malformed();
    if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < KEEP_ALIVE_EXEMPT_TTL_MS || ttl > 86_400_000) return malformed();
    return {
      keep_alive_ttl: { provider: provider.trim(), model: model.trim(), ttl_ms: ttl },
      keep_alive_ttl_malformed: false,
    };
  };
  const keepAliveTtlConfig = keepAliveTtlRead();

  // 读侧元信息：逐字段标注「存在但不可用」的原因（指向 project.yaml），绝不把内部哨兵当配置条目暴露。
  const invalidFields: Record<string, string> = {};
  if (documentMalformed) {
    invalidFields.review =
      "project.yaml 的 review 配置无法解析（整档 YAML 语法错误，或 review 段不是映射）——已按不可用处理，请修正 project.yaml";
  }
  if (policyResult.malformed) {
    invalidFields.policy = "review.policy 取值非法（只允许 auto/strict/none 或 null）——已按不可用处理，请修正 project.yaml";
  }
  if (regionsRead.malformed) {
    invalidFields.regions = "review.regions 取值非法（不是合法的字符串路径列表）——已按不可用处理，请修正 project.yaml";
  }
  if (contractRead.malformed) {
    invalidFields.contract_paths = "review.contract_paths 取值非法（不是合法的字符串路径列表）——已按不可用处理，请修正 project.yaml";
  }
  if (nonProductRead.malformed) {
    invalidFields.non_product_prefixes = "review.non_product_prefixes 取值非法（不是合法的字符串路径列表）——已按不可用处理，请修正 project.yaml";
  }
  const reviewMalformed = Object.keys(invalidFields).length > 0;

  const auto: Record<string, string | null> = {};
  for (const k of AUTOMATION_KEYS) auto[k] = scal(["supervisor", "automation", k]);
  // g-480：模块开关读取（真布尔或 null；fail-safe 见 boolScalar 注释）。旧键迁移见下方 memory 分支。
  const moduleValues = Object.fromEntries(HARNESS_MODULE_IDS.map((k) => [k, boolScalar(["modules", k])])) as Record<HarnessModuleId, boolean | null>;
  const moduleLegacyKeys: Partial<Record<HarnessModuleId, string>> = {};
  if (moduleValues.memory === null) {
    const legacy = boolScalar(["memory", "tools_enabled"]);
    if (legacy !== null) {
      moduleValues.memory = legacy;
      moduleLegacyKeys.memory = "memory.tools_enabled";
    }
  }
  const lanesRaw = scal(["defaults", "pk", "lanes"]);
  const subagent = readPromptOverrideConfig(lines, "subagent").value ?? { state: "default", value: null };
  const modeRaw = scal(["executor", "mode"]);
  return {
    executor: (() => {
      const effort = scal(["executor", "reasoning_effort"]);
      const obj: any = {
        provider: scal(["executor", "provider"]),
        model: scal(["executor", "model"]),
        mode: normalizeSubagentMode(modeRaw),
      };
      if (effort) obj.reasoning_effort = effort;
      return obj;
    })(),
    defaults: {
      review: { reviewer: scal(["defaults", "review", "reviewer"]), prompt: scal(["defaults", "review", "prompt"]) },
      pk: { lanes: lanesRaw === null ? null : parseInt(lanesRaw, 10), sandbox: scal(["defaults", "pk", "sandbox"]) },
    },
    // g-649：`minor_batch_verification` 读侧保留三态原值（null=未配置），消费侧统一走
    // `normalizeMinorBatchVerification`（只有显式 false 才关闭）——读与派发同一真源。
    supervisor: { automation: auto, agent_teams: boolScalar(["supervisor", "agent_teams"]), timeline: boolScalar(["supervisor", "timeline"]), minor_batch_verification: boolScalar(["supervisor", "minor_batch_verification"]), ...keepAliveConfig, ...keepAliveTtlConfig, ...careConfig },
    // g-480：五个模块开关（真布尔或 null=未配置）；旧键 `memory.tools_enabled` 只作为 **memory 模块
    // 的读侧默认**保留一次，并在 `modules.memory` 落盘时被删除（见 writeProjectConfig）⇒ 同一时刻
    // 只有一个生效真源，且旧值不会被静默丢弃（判据 5）。
    modules: moduleValues,
    ...(Object.keys(moduleLegacyKeys).length > 0 ? { modules_legacy_keys: moduleLegacyKeys } : {}),
    prompt_overrides: { subagent },
    review: {
      policy: policyResult.value,
      regions: regionsRead.value,
      contract_paths: contractRead.value,
      non_product_prefixes: nonProductRead.value,
      // g-442：三项列表字段的只读投影（生效值 + 来源：显式配置 / 缺省(普适) + allow_empty），
      // 与读侧元信息同处 review 段；写侧 schema 的 additionalProperties:false 会拒绝任何回填。
      effective: reviewEffectiveProjection({
        regions: regionsRead.value,
        contract_paths: contractRead.value,
        non_product_prefixes: nonProductRead.value,
        invalid_fields: invalidFields,
      }),
      // 仅在畸形时附带元信息，保持合法配置的读回形状不变（无多余键）
      ...(reviewMalformed ? { config_malformed: true, invalid_fields: invalidFields } : {}),
    },
  };
}
/**
 * g-480：记忆工具开关——**真源已扶正到 `modules.memory`**。
 *
 * 改造前这里是「裸 YAML 键 `memory.tools_enabled`」的直读，与 `modules.memory` 并存即两套真源。
 * 现在的口径：
 * - 读：`readProjectConfig(root).modules.memory`（未配置 ⇒ `true`）；`modules.memory` 未配置而旧键
 *   存在时，`readProjectConfig` 已把旧值作为该模块的**读侧默认**折进来（一次性兼容，见
 *   `modules_legacy_keys`）；
 * - 写：`setMemoryToolsEnabled` 改写 `modules.memory`（走 schema + `project.config_set` 事件），
 *   并删除旧键 ⇒ 迁移后**只剩一套真源**，旧键不再被任何写路径产生。
 */
export function isMemoryToolsEnabled(root: string): boolean {
  try {
    const cfg = readProjectConfig(root);
    return resolveModuleSwitches(cfg).switches.memory.on;
  } catch {
    // 配置不可读：fail-safe 按「开启」（与改造前 readScalarByPath 异常路径一致的默认）
    return true;
  }
}

/** g-480：写入 `modules.memory`（旧键 `memory.tools_enabled` 在同一次原子写里被删除 = 迁移）。 */
export function setMemoryToolsEnabled(root: string, enabled: boolean, actor = "human:gui"): void {
  writeProjectConfig(root, { modules: { memory: enabled === true } }, actor);
}

export interface FormatStandingMemoryOptions {
  actor?: string;
  maxItems?: number;
  maxChars?: number;
}

export function isHumanActor(actor?: string): boolean {
  if (!actor) return false;
  return actor.startsWith("human:") || actor === "user" || actor === "human";
}

/** 格式化常驻记忆：供所有会话作为独立 section 固定植入。
 *
 *  g-252 计量与溢出策略（只修选择/说明，**不**引入第二套预算体系）：
 *  - 计量口径唯一：`maxChars` 计的是**整条渲染行的码点数**（`- **[id]**（来源，目标:x）正文`），
 *    id / 来源权威标注 / 正文三者一并计入 ⇒ 声明预算即真实上界，不再「正文没超、渲染超了」；
 *    `maxItems` 计注入条目数。两者都是**硬上限**，任何分支都不得豁免。
 *  - 关键禁令超限策略：优先级仍为 关键约束（安全/隔离禁令关键词或 importance≥5）> 人类授权
 *    > 重要度 > 更新时间，因此禁令只会被**另一条禁令**挤出，不会被普通条目挤占；但约束
 *    **不再豁免**条数/字符上限（修复 g-240 遗留的 `isConstraint || 预算检查` OR 放行）。
 *    关键约束落入溢出时不算静默丢弃：段内**显式停报**（未注入条数 + id + 停报原因 + 处置建议）。
 *    记忆条目本身绝不删除，仍可由 recallMemory 按需取回。
 *  - 溢出提示自身有界：列出条数 / 单条 digest / 整块字符三重上限，且只给 id+digest、
 *    **不复制禁令正文** ⇒ 不会用另一段无界文本把折叠掉的禁令补回来。
 *  - 明确来源权威区分：人类授权沉淀 vs Agent 自发总结，避免提升背景材料权威。
 *  - 隐私 user 记忆隔离（现状如实，未改）：`recallMemory` 对 `kind:"user"` 只放行
 *    `actor` 非空且 `owner === actor` 的条目 ⇒ 无 actor 的常驻路径（host 固定植入章节）
 *    看不到任何 user 条目，user 常驻记忆在该路径等价「仅按需 recall」；只有传入可信 actor
 *    的路径（如 generateHandoff）才按 owner 注入，且不同 actor 之间互不可见。
 */
export function formatStandingMemorySection(
  root: string,
  opts?: FormatStandingMemoryOptions,
): string | null {
  try {
    const memories = recallMemory(root, { scope: "standing", actor: opts?.actor }).matches;
    if (!memories.length) return null;

    const maxItems = typeof opts?.maxItems === "number" && opts.maxItems > 0 ? opts.maxItems : 10;
    const maxChars = typeof opts?.maxChars === "number" && opts.maxChars > 0 ? opts.maxChars : 2000;

    const isConstraint = isConstraintMemory;

    // 优先级排序：
    // 1. 关键约束（安全/隔离禁令与最高重要度）优先——保证禁令不会被普通条目挤占（只会被另一条禁令挤出）
    // 2. 人类授权优先于 Agent 自述（避免错误提升来源权威）
    // 3. 重要度（importance）降序
    // 4. 更新时间（updated_at）倒序
    const sorted = [...memories].sort((a, b) => {
      const ca = isConstraint(a) ? 1 : 0;
      const cb = isConstraint(b) ? 1 : 0;
      if (ca !== cb) return cb - ca;

      const ha = isHumanActor(a.created_by) ? 1 : 0;
      const hb = isHumanActor(b.created_by) ? 1 : 0;
      if (ha !== hb) return hb - ha;

      const ia = a.importance ?? 0;
      const ib = b.importance ?? 0;
      if (ia !== ib) return ib - ia;

      return b.updated_at.localeCompare(a.updated_at);
    });

    // 渲染行必须与下方输出**逐字同源**：计量与输出共用它，才能保证「声明的 maxChars 是真实上界」。
    const renderLine = (m: MemoryEntry): string => {
      const auth = isHumanActor(m.created_by)
        ? `人类授权${m.created_by ? `:${m.created_by}` : ""}`
        : `Agent自述${m.created_by ? `:${m.created_by}` : ""}，参考`;
      const goalPart = m.source_goal ? `，目标:${m.source_goal}` : "";
      return `- **[${m.id}]**（${auth}${goalPart}）${m.text}`;
    };

    const included: MemoryEntry[] = [];
    const overflow: MemoryEntry[] = [];
    let accumulatedChars = 0;

    for (const m of sorted) {
      const lineLen = [...renderLine(m)].length;
      // g-252：约束**不再豁免**上限——预算内优先，预算外进溢出并显式停报（见 renderStandingOverflowNotice）。
      // 既不允许「含禁令关键词」无界放行条数/字符，也不静默丢弃禁令。
      if (included.length < maxItems && accumulatedChars + lineLen <= maxChars) {
        included.push(m);
        accumulatedChars += lineLen;
      } else {
        overflow.push(m);
      }
    }

    const overflowConstraints = overflow.filter(isConstraint);
    // 关键约束连一条都放不进预算 ⇒ 不静默返回 null（那等于禁令无声消失），改为显式停报段。
    if (!included.length && !overflowConstraints.length) return null;

    const lines = [
      "## dsh-graph 常驻记忆（环境硬性约束与重要事实）",
      "",
      "以下常驻记忆包含项目约束与硬性事实（已按来源标明权威，所有会话与 Agent 均须严格遵守人类授权与环境隔离约束，参考 Agent 总结）：",
      "",
    ];

    for (const m of included) lines.push(renderLine(m));

    if (overflow.length > 0) {
      lines.push("", ...renderStandingOverflowNotice(overflow, overflowConstraints, {
        included: included.length,
        maxItems,
        maxChars,
      }));
    }

    return lines.join("\n");
  } catch {
    return null;
  }
}


/** g-252：关键约束分类（安全/隔离禁令关键词或高重要度）——排序优先级与溢出停报共用同一分类，
 *  避免「排序认它是禁令、停报却不认」的口径漂移。 */
function isConstraintMemory(m: MemoryEntry): boolean {
  return (m.importance !== undefined && m.importance >= 5) ||
    /隔离|安全|禁令|禁止|红线|凭据|沙盒|worktree/i.test(m.text);
}

/** g-252：常驻段溢出提示自身的硬上限（**独立于**注入预算，不占 maxChars/maxItems）。
 *  三重有界 ⇒ 折叠再多条目，溢出说明也不会膨胀成「另一段无界文本」。 */
const STANDING_OVERFLOW_MAX_LISTED = 12;
const STANDING_OVERFLOW_DIGEST_CHARS = 16;
const STANDING_OVERFLOW_MAX_CHARS = 600;

/** g-252：渲染有界溢出摘要（id + 来源权威 + 有界 digest）；**只给摘要，绝不复制完整正文**。 */
function renderStandingOverflowDigests(entries: MemoryEntry[]): { text: string; hidden: number } {
  const pieces: string[] = [];
  let used = 0;
  for (const m of entries) {
    if (pieces.length >= STANDING_OVERFLOW_MAX_LISTED) break;
    const cp = [...m.text];
    const digest = cp.slice(0, STANDING_OVERFLOW_DIGEST_CHARS).join("") + (cp.length > STANDING_OVERFLOW_DIGEST_CHARS ? "…" : "");
    const piece = `[${m.id}](${isHumanActor(m.created_by) ? "人类授权" : "Agent自述"}, ${digest})`;
    if (used + [...piece].length + 1 > STANDING_OVERFLOW_MAX_CHARS) break;
    pieces.push(piece);
    used += [...piece].length + 1;
  }
  return { text: pieces.join("，"), hidden: entries.length - pieces.length };
}

/** g-252：溢出提示——有界、诚实（说明省略了什么、为什么），关键约束溢出时显式停报。
 *  - 不再无条件宣称「核心约束恒定保留」（约束自身超限时那是假话）；改为逐项说明实际未注入的关键条目。
 *  - 不复制禁令正文，也不自动删除记忆条目：可见性靠 id + recallMemory，而非把预算补回来。 */
function renderStandingOverflowNotice(
  overflow: MemoryEntry[],
  overflowConstraints: MemoryEntry[],
  budget: { included: number; maxItems: number; maxChars: number },
): string[] {
  const out: string[] = [];
  const ordinary = overflow.filter((m) => !isConstraintMemory(m));
  const { text: ordinaryDigests, hidden: hiddenOrdinary } = renderStandingOverflowDigests(ordinary);

  if (overflowConstraints.length > 0) {
    const shown = overflowConstraints.slice(0, STANDING_OVERFLOW_MAX_LISTED).map((m) => m.id);
    const idText = shown.join("，") + (overflowConstraints.length > shown.length ? `（…另有 ${overflowConstraints.length - shown.length} 条）` : "");
    out.push(
      `> ⛔ 关键隔离禁令未完整注入（预算不足，**非**静默丢弃）：${overflowConstraints.length} 条关键约束（安全/隔离禁令关键词或 importance≥5，按既有分类）放不进本次注入预算（条数上限 ${budget.maxItems}、字符上界 ${budget.maxChars}，按码点计整条渲染行）。未注入 id：${idText}。停报原因：预算无法同时容纳全部关键约束；处置：精炼/合并禁令后重写，或由负责人授权有界摘要——本提示自身有界且不复制禁令正文。`,
    );
  }

  out.push(
    `> ⚠️ 常驻记忆预算超限：已注入前 ${budget.included} 条高优先级条目，其余 ${overflow.length} 条条目已折叠（可通过 recallMemory 按需检索）：${ordinaryDigests || "（见上方未注入 id 列表）"}${hiddenOrdinary > 0 ? `，……另有 ${hiddenOrdinary} 条未列出（id 见 memory/memory.jsonl）` : ""}。`,
  );
  return out;
}

/** 校验配置 patch（字段类型与允许值）。不合法抛 GraphError。 */
function validateConfigPatch(patch: any): void {
  if (patch === null || typeof patch !== "object") throw new GraphError("配置必须是对象");
  const needObj = (v: any, name: string) => { if (v !== undefined && v !== null && typeof v !== "object") throw new GraphError(`${name} 必须是对象`); };
  const needStr = (v: any, name: string, { nullable = false, nonEmpty = false } = {}) => {
    if (v === undefined || v === null) { if (!nullable) throw new GraphError(`${name} 不能为空`); return; }
    if (typeof v !== "string") throw new GraphError(`${name} 必须是字符串`);
    if (nonEmpty && v.trim() === "") throw new GraphError(`${name} 不能为空`);
  };
  if ("executor" in patch) {
    needObj(patch.executor, "executor");
    const e = patch.executor ?? {};
    needStr(e.provider, "executor.provider", { nullable: true });
    needStr(e.model, "executor.model", { nullable: true });
    needStr(e.reasoning_effort, "executor.reasoning_effort", { nullable: true });
    if ("reasoning_effort" in e && e.reasoning_effort !== undefined && e.reasoning_effort !== null && typeof e.reasoning_effort !== "string") throw new GraphError("executor.reasoning_effort 必须是字符串");
    if ("mode" in e && e.mode !== undefined && e.mode !== null && e.mode !== "") {
      if (typeof e.mode !== "string" || !normalizeSubagentMode(e.mode)) {
        throw new GraphError(`executor.mode 只允许 ${SUBAGENT_MODES.join("/")}`);
      }
    }
  }
  if ("defaults" in patch) {
    needObj(patch.defaults, "defaults");
    const d = patch.defaults ?? {};
    needObj(d.review, "defaults.review");
    needObj(d.pk, "defaults.pk");
    const rv = d.review ?? {}, pk = d.pk ?? {};
    needStr(rv.reviewer, "defaults.review.reviewer", { nullable: true, nonEmpty: false });
    needStr(rv.prompt, "defaults.review.prompt", { nullable: true });
    if ("lanes" in pk) {
      const lanes = pk.lanes;
      if (lanes !== null && lanes !== undefined && (!Number.isInteger(lanes) || lanes < 1)) throw new GraphError("defaults.pk.lanes 必须是 >=1 的整数");
    }
    needStr(pk.sandbox, "defaults.pk.sandbox", { nullable: true, nonEmpty: false });
  }
  if ("supervisor" in patch) {
    needObj(patch.supervisor, "supervisor");
    const s = patch.supervisor ?? {};
    needObj(s.automation, "supervisor.automation");
    const auto = s.automation ?? {};
    for (const k of AUTOMATION_KEYS) {
      if (!(k in auto)) continue;
      const v = auto[k];
      if (v === null || v === undefined) continue;
      if (typeof v !== "string" || !(AUTOMATION_VALUES as readonly string[]).includes(v)) {
        throw new GraphError(`supervisor.automation.${k} 只允许 ${AUTOMATION_VALUES.join("/")}`);
      }
    }
    // g-440：Agent Teams 开关必须是真布尔或 null（拒绝字符串 "true"/1 等隐式形态）。
    if ("agent_teams" in s && s.agent_teams !== undefined && s.agent_teams !== null && typeof s.agent_teams !== "boolean") {
      throw new GraphError("supervisor.agent_teams 只允许 true/false 或 null（未配置）");
    }
    // g-645：timeline 只接受真布尔或 null；字符串/数字/映射写入一律拒绝，读侧畸形旧值按未配置=true。
    if ("timeline" in s && s.timeline !== undefined && s.timeline !== null && typeof s.timeline !== "boolean") {
      throw new GraphError("supervisor.timeline 只允许 true/false 或 null（未配置=默认允许主管）");
    }
    // g-649：小改动批量验证豁免开关同样是「真布尔或 null」，拒绝字符串 "false"/0 之类隐式形态。
    if ("minor_batch_verification" in s && s.minor_batch_verification !== undefined && s.minor_batch_verification !== null && typeof s.minor_batch_verification !== "boolean") {
      throw new GraphError("supervisor.minor_batch_verification 只允许 true/false 或 null（未配置，等同开启）");
    }
    // g-506：关照三态必须落在合法闭集（真布尔 / "inherit"|"true"|"false" / null）；畸形即拒绝。
    if ("care" in s && isCareModeMalformed(s.care)) {
      throw new GraphError(`supervisor.care 只允许 ${CARE_MODES.join("/")} 或 null（未配置）`);
    }
    // g-506：时间参数必须是合法秒数或 null（继承）；越界/字符串垃圾一律拒绝，绝不静默接受。
    for (const key of ["care_threshold_seconds", "care_recheck_seconds"] as const) {
      if (!(key in s)) continue;
      const v = (s as any)[key];
      if (v === null || v === undefined) continue;
      if (normalizeCareSeconds(v) === null) {
        throw new GraphError(
          `supervisor.${key} 只允许 ${CARE_THRESHOLD_MIN_SECONDS}~${CARE_THRESHOLD_MAX_SECONDS} 之间的秒数或 null（继承）`,
        );
      }
    }
  }
  if ("prompt_overrides" in patch) {
    needObj(patch.prompt_overrides, "prompt_overrides");
    const po = patch.prompt_overrides ?? {};
    for (const key of PROMPT_OVERRIDE_KEYS) {
      if (!(key in po)) continue;
      const v = po[key];
      needObj(v, `prompt_overrides.${key}`);
      const o = v ?? {};
      if (o.state !== undefined && !["default", "override", "disable"].includes(o.state)) throw new GraphError(`prompt_overrides.${key}.state 只允许 default/override/disable`);
      needStr(o.value, `prompt_overrides.${key}.value`, { nullable: true });
    }
  }
  // g-480：模块开关二次校验——只允许五个已知模块，取值只允许真布尔或 null（拒绝 "true"/1 等隐式形态）；
  // 未知键在此**显式点名**（schema 的 additionalProperties:false 也会拒，这里是第二道且文案更可读）。
  if ("modules" in patch) {
    needObj(patch.modules, "modules");
    const m = patch.modules ?? {};
    for (const k of Object.keys(m)) {
      if (!(HARNESS_MODULE_IDS as readonly string[]).includes(k)) {
        throw new GraphError(`modules.${k} 不是已知模块（只允许 ${HARNESS_MODULE_IDS.join("/")}）`);
      }
    }
    for (const id of HARNESS_MODULE_IDS) {
      if (!(id in m)) continue;
      const v = m[id];
      if (v !== undefined && v !== null && typeof v !== "boolean") {
        throw new GraphError(`modules.${id} 只允许 true/false 或 null（未配置=开启）`);
      }
    }
  }
  // g-311/g-435：顶层 review 配置二次校验（schema 已校验基本结构，此处做业务规则与非法路径拒绝）。
  if ("review" in patch) {
    needObj(patch.review, "review");
    const rv = patch.review ?? {};
    if (rv.policy !== undefined && rv.policy !== null) {
      if (typeof rv.policy !== "string" || !(REVIEW_POLICIES as readonly string[]).includes(rv.policy)) {
        throw new GraphError(`review.policy 只允许 ${REVIEW_POLICIES.join("/")}`);
      }
    }
    // 写侧与引擎/读侧同源：**畸形判定**由 core 的 diagnoseConfigList 唯一决定，
    // 本循环只把诊断翻译成人读原因（含具体下标与条目），不再重复一套判定规则。
    const validateStringList = (list: unknown, fieldName: string, allowEmptyArray = true, allowTrailingSlash = false) => {
      if (list === undefined || list === null) return;
      if (!Array.isArray(list)) throw new GraphError(`${fieldName} 必须是数组或 null`);
      if (list.length === 0) {
        if (!allowEmptyArray) throw new GraphError(`${fieldName} 不允许为空数组`);
        return;
      }
      const problem = diagnoseConfigList(list, allowTrailingSlash);
      if (!problem) return;
      const i = problem.index;
      switch (problem.kind) {
        case "not_string":
          throw new GraphError(`${fieldName}[${i}] 必须是字符串`);
        case "empty_string":
          throw new GraphError(`${fieldName}[${i}] 不能为空字符串`);
        case "reserved_prefix":
          throw new GraphError(
            `${fieldName}[${i}] 取值非法："invalid:" 是内部保留前缀，不是合法路径；请修正 project.yaml 中该字段的取值`,
          );
        case "absolute_path":
          throw new GraphError(`${fieldName}[${i}] 不能是绝对路径`);
        case "trailing_slash":
          throw new GraphError(`${fieldName}[${i}] 不能有尾随斜杠`);
        case "dotdot_segment":
          throw new GraphError(`${fieldName}[${i}] 不能包含 .. 路径段`);
        case "duplicate":
          throw new GraphError(`${fieldName} 包含重复条目: ${String(problem.item)}`);
        default:
          // 兜底（not_array 已在上方拦截）：诊断出而无法解释 ⇒ 明确报错，绝不静默放行
          throw new GraphError(`${fieldName} 取值非法（${problem.kind}）`);
      }
    };
    // g-442：三项列表的写侧约束由 REVIEW_LIST_FIELDS 单一真源驱动（`regions` 不允许显式空列表：
    // 无可评估区域 ⇒ 策略层 fail-closed 升级 strict，写侧一并拒收，UI 与 API 同口径）。
    for (const spec of REVIEW_LIST_FIELDS) {
      if (spec.key in rv) validateStringList(rv[spec.key], `review.${spec.key}`, spec.allowEmpty, false);
    }
  }
}

/** g-132 写入 project.yaml 安全配置字段。patch 为部分字段（缺省字段不动）。
 *  整读 → schema 校验 → 行编辑 → 原子写（tmp + rename）；校验失败抛 GraphError 不落盘。
 *  仅当确有值变化时记 project.config_set 事件（幂等/防噪音）。
 *  g-207：新增 schema 校验入口，拒绝未知字段与隐式 coercion。 */
/**
 * g-480：删除**已弃用**的旧键 `memory.tools_enabled`（旧值已被 `readProjectConfig` 折进 `modules.memory`）。
 * 与 `modules.memory` 的写入同处一次原子写 ⇒ 迁移后 project.yaml 里**只剩一套真源**。
 *
 * 只处理行级可编辑的块映射形态（`memory:` 头 + 缩进 2 的 `tools_enabled:` 子行）；inline/flow-style
 * （`memory: {tools_enabled: false}`）行级不可编辑，此时**不动 YAML**：但 `modules.memory` 一旦存在即胜出，
 * 旧值不再参与任何判定，因此不构成第二真源。子块删空后连头行一并清掉（不留 `memory:` 空壳），
 * 头行带注释时保留头行。
 *
 * @returns 是否真的删掉了 `tools_enabled` 行。
 */
function deleteLegacyMemoryToolsKey(lines: string[]): boolean {
  const head = findKeyLine(lines, "memory", 0, 0, lines.length);
  if (head < 0) return false;
  const after = lines[head].slice(lineIndent(lines[head]) + "memory".length + 1);
  if (splitValueComment(after).value.trim() !== "") return false; // 非块映射头 ⇒ 行级不可编辑
  const childIdx = findKeyLine(lines, "tools_enabled", 2, head + 1, blockChildrenEnd(lines, head, 0));
  if (childIdx < 0) return false;
  lines.splice(childIdx, 1);
  const rest = lines.slice(head + 1, blockChildrenEnd(lines, head, 0)).some((l) => l.trim() !== "");
  if (!rest && !lines[head].includes("#")) lines.splice(head, 1);
  return true;
}

/**
 * g-505：删除块映射里的一级标量子键（`parent:\n  child: ...`），用于把项目三态恢复成
 * 「未配置 = inherit」（不把 `keep_alive: ` 空壳留在 project.yaml 里）。
 * 只处理行级可编辑的块映射；父块本身保留（它可能还有 `session:` 等其它键）。
 */
function deleteScalarChild(lines: string[], parentPath: string[], childKey: string): boolean {
  if (parentPath.length !== 1) return false;
  const head = findKeyLine(lines, parentPath[0], 0, 0, lines.length);
  if (head < 0) return false;
  const after = lines[head].slice(lineIndent(lines[head]) + parentPath[0].length + 1);
  if (splitValueComment(after).value.trim() !== "") return false; // 非块映射头 ⇒ 行级不可编辑
  const childIdx = findKeyLine(lines, childKey, lineIndent(lines[head]) + 2, head + 1, blockChildrenEnd(lines, head, lineIndent(lines[head])));
  if (childIdx < 0) return false;
  lines.splice(childIdx, 1);
  return true;
}

/** 删除 `parentPath.key` 的整个行级块（key 行 + 其缩进子块）。仅支持单层父块。 */
function deleteMappingChild(lines: string[], parentPath: string[], key: string): boolean {
  if (parentPath.length !== 1) return false;
  const head = findKeyLine(lines, parentPath[0], 0, 0, lines.length);
  if (head < 0) return false;
  const after = lines[head].slice(lineIndent(lines[head]) + parentPath[0].length + 1);
  if (splitValueComment(after).value.trim() !== "") return false;
  const indent = lineIndent(lines[head]);
  const childIdx = findKeyLine(lines, key, indent + 2, head + 1, blockChildrenEnd(lines, head, indent));
  if (childIdx < 0) return false;
  const childIndent = lineIndent(lines[childIdx]);
  let end = childIdx + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() === "") { end += 1; continue; }
    if (lineIndent(line) <= childIndent) break;
    end += 1;
  }
  lines.splice(childIdx, end - childIdx);
  return true;
}

export function writeProjectConfig(root: string, patch: any, actor: string): void {
  // g-207：schema 严格校验（拒绝未知字段、类型不匹配、隐式 coercion）
  const schemaResult = validateSchema(patch, settingsPostSchema);
  if (!schemaResult.valid) {
    const resp = schemaErrorResponse(schemaResult.errors);
    throw new GraphError(`project.yaml patch 校验失败：${resp.error} — ${resp.details.map((d) => `${d.field}(${d.code})`).join(", ")}`);
  }

  // 保留原有的 validateConfigPatch 作为二次校验（值范围、业务规则）
  validateConfigPatch(patch);
  const file = join(root, "project.yaml");
  const original = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = original === "" ? [] : original.split("\n");

  // 通用：把 leaf 标量设为 value（null/"" 清空）；encode 返回写入的标量文本。
  const setScalar = (path: string[], value: string | number, encode?: (v: any) => string) => {
    const enc = encode ?? ((v: any) => (v === null || v === undefined || v === "" ? "" : String(v)));
    setScalarAtPath(lines, path, value, enc);
  };

  if (patch.executor) {
    if ("provider" in patch.executor) setScalar(["executor", "provider"], patch.executor.provider ?? "");
    if ("model" in patch.executor) setScalar(["executor", "model"], patch.executor.model ?? "");
    if ("mode" in patch.executor) setScalar(["executor", "mode"], patch.executor.mode ?? "");
    if ("reasoning_effort" in patch.executor) setScalar(["executor", "reasoning_effort"], patch.executor.reasoning_effort ?? "");
    // v1.4.0-B：项目级 profile 插槽必须**真正落盘**。
    // 历史缺陷：schema 允许写该键，但这里没有分支 ⇒ `graph_update_settings` 返回 ok、
    // 值却被静默丢弃（只有手改 project.yaml 才生效）。「声称成功但没做」比报错更糟。
    // 写入前再归一一次：非三档值直接拒绝（不落盘坏值，也不兜底成默认档）。
    if ("execution_profile" in patch.executor) {
      const raw = patch.executor.execution_profile;
      if (raw === null || raw === undefined || raw === "") {
        setScalar(["executor", "execution_profile"], "");
      } else {
        const normalized = normalizeExecutionProfile(raw);
        if (!normalized) {
          throw new GraphError(`execution_profile 只允许 ${EXECUTION_PROFILES.join("/")}（收到：${String(raw)}）`);
        }
        setScalar(["executor", "execution_profile"], normalized);
      }
    }
  }
  if (patch.defaults) {
    const d = patch.defaults ?? {};
    if (d.review) {
      if ("reviewer" in d.review) setScalar(["defaults", "review", "reviewer"], d.review.reviewer ?? "");
      if ("prompt" in d.review) setScalar(["defaults", "review", "prompt"], d.review.prompt ?? "");
    }
    if (d.pk) {
      if ("lanes" in d.pk) setScalar(["defaults", "pk", "lanes"], String(d.pk.lanes ?? 1));
      if ("sandbox" in d.pk) setScalar(["defaults", "pk", "sandbox"], d.pk.sandbox ?? "");
    }
  }
  if (patch.supervisor && patch.supervisor.automation) {
    for (const k of AUTOMATION_KEYS) {
      if (k in patch.supervisor.automation) setScalar(["supervisor", "automation", k], patch.supervisor.automation[k] ?? "");
    }
  }
  // g-440：Agent Teams 开关落盘——true/false 写布尔字面量；null/undefined 清空该叶子（回到未配置=off）。
  if (patch.supervisor && "agent_teams" in patch.supervisor) {
    const v = patch.supervisor.agent_teams;
    setScalar(["supervisor", "agent_teams"], v === true ? "true" : v === false ? "false" : "");
  }
  // g-645：timeline 开关落盘——true/false 写布尔字面量；null 清空叶子（未配置=默认 true）。
  if (patch.supervisor && "timeline" in patch.supervisor) {
    const v = patch.supervisor.timeline;
    setScalar(["supervisor", "timeline"], v === true ? "true" : v === false ? "false" : "");
  }
  // g-649：小改动批量验证豁免开关落盘——true/false 写布尔字面量；null/undefined 清空该叶子
  //（= 回到未配置 = 默认开启）。
  if (patch.supervisor && "minor_batch_verification" in patch.supervisor) {
    const v = patch.supervisor.minor_batch_verification;
    setScalar(["supervisor", "minor_batch_verification"], v === true ? "true" : v === false ? "false" : "");
  }
  // g-505：保活三态落盘——`true`/`false` 写布尔字面量；`inherit`/null 清空该叶子（= 跟随全局，
  // 也是默认态）。「清空」而非写字符串 "inherit"：未配置与显式 inherit 语义完全相同。
  // 写侧不接受除此之外的形态（schema 已先拒绝），故这里不存在「坏值被归一后落盘」的路径。
  if (patch.supervisor && "keep_alive" in patch.supervisor) {
    const mode = normalizeKeepAliveMode(patch.supervisor.keep_alive);
    if (mode === "inherit") {
      deleteScalarChild(lines, ["supervisor"], "keep_alive");
    } else {
      setScalar(["supervisor", "keep_alive"], mode);
    }
  }
  // g-505 B5：显式可信长 TTL 条目（完整 provider+model+ttl_ms）。null/缺省 ⇒ 删除整块（未知）。
  if (patch.supervisor && "keep_alive_ttl" in patch.supervisor) {
    const ttl = patch.supervisor.keep_alive_ttl;
    if (!ttl) {
      deleteMappingChild(lines, ["supervisor"], "keep_alive_ttl");
    } else {
      setScalar(["supervisor", "keep_alive_ttl", "provider"], ttl.provider);
      setScalar(["supervisor", "keep_alive_ttl", "model"], ttl.model);
      setScalar(["supervisor", "keep_alive_ttl", "ttl_ms"], String(ttl.ttl_ms));
    }
  }
  if (patch.prompt_overrides) {
    for (const key of PROMPT_OVERRIDE_KEYS) {
      const o = patch.prompt_overrides[key];
      if (!o) continue;
      const state = o.state ?? (o.value ? "override" : "default");
      let encoded = "default";
      if (state === "disable") encoded = '""';
      else if (state === "override") encoded = JSON.stringify(o.value ?? "");
      setScalar(["prompt_overrides", key], "", () => encoded);
    }
  }
  // g-506：关照三态落盘——`inherit`/null 清空叶子（跟随全局，默认态）；`true`/`false` 写布尔字面量。
  if (patch.supervisor && "care" in patch.supervisor) {
    const mode = normalizeCareMode(patch.supervisor.care);
    if (mode === "inherit") deleteScalarChild(lines, ["supervisor"], "care");
    else setScalar(["supervisor", "care"], mode);
  }
  // g-506：时间参数落盘——合法秒数写数字；null/继承清空叶子（绝不写 "inherit" 噪声）。
  for (const key of ["care_threshold_seconds", "care_recheck_seconds"] as const) {
    if (!patch.supervisor || !(key in patch.supervisor)) continue;
    const v = normalizeCareSeconds((patch.supervisor as any)[key]);
    if (v === null) deleteScalarChild(lines, ["supervisor"], key);
    else setScalar(["supervisor", key], String(v));
  }
  // g-311/g-435：顶层 review 列表写入
  if (patch.review) {
    if ("policy" in patch.review) {
      setScalar(["review", "policy"], patch.review.policy ?? "");
    }
    const setList = (field: string, list: string[] | null | undefined) => {
      setListAtPath(lines, ["review", field], list);
    };
    if ("regions" in patch.review) setList("regions", patch.review.regions);
    if ("contract_paths" in patch.review) setList("contract_paths", patch.review.contract_paths);
    if ("non_product_prefixes" in patch.review) setList("non_product_prefixes", patch.review.non_product_prefixes);
  }
  // g-480：模块开关落盘——true/false 写布尔字面量；null/undefined 清空该叶子（回到未配置=开启）。
  // 写入 `modules.memory` 的**同一次原子写**里删除已弃用旧键 `memory.tools_enabled`（旧值迁移，
  // 不留两套真源）。写其它模块不触碰旧键（那时旧键仍是 memory 的读侧默认，尚未被取代）。
  if (patch.modules) {
    for (const id of HARNESS_MODULE_IDS) {
      if (!(id in patch.modules)) continue;
      const v = patch.modules[id];
      setScalar(["modules", id], v === true ? "true" : v === false ? "false" : "");
      if (id === "memory") deleteLegacyMemoryToolsKey(lines);
    }
  }

  const updated = lines.join("\n");
  if (updated === original) {
    // 无实际变化：不写盘、不记事件
    return;
  }
  writeFileSync(`${file}.tmp`, updated, "utf8");
  replaceFileAtomic(`${file}.tmp`, file);
  const changed: string[] = [];
  for (const k of Object.keys(patch ?? {})) {
    // g-480：模块开关逐项登记（`modules.memory` 而非笼统的 `modules`），使「谁被改了」在事件流里可判。
    if (k === "modules" && patch.modules && typeof patch.modules === "object") {
      for (const id of HARNESS_MODULE_IDS) if (id in patch.modules) changed.push(`modules.${id}`);
      continue;
    }
    changed.push(k);
  }
  appendEvent(root, {
    actor,
    event: "project.config_set",
    details: { fields: changed },
  });
}

/** g-450：写入前核验「父级是块式映射头」（`key:` 后为空或仅注释），否则 fail-closed。
 *  父级为标量 / 内联 flow-style 值（非空值）或块式序列（首个内容行为 `- `）时，向其中写键都会产出
 *  不可解析 YAML；此前写路径不设防 ⇒ 返回 200 却写坏配置（静默数据损坏，与 g-435 列表变体同族）。 */
function assertBlockMappingParent(lines: string[], idx: number, path: string[]): void {
  const line = lines[idx];
  const indent = lineIndent(line);
  const body = line.slice(indent);
  const colon = body.indexOf(":");
  const parentKey = colon >= 0 ? body.slice(0, colon) : body;
  const pathText = path.join(".");
  const notMapping = (why: string): never => {
    throw new GraphError(`无法写入 ${pathText}：父级「${parentKey}」不是块式映射（${why}），请先改为标准缩进 YAML 块式映射`);
  };
  if (colon < 0) notMapping("缺少 \"key:\" 结构");
  const { value } = splitValueComment(body.slice(colon + 1));
  if (value !== "") notMapping("其值非空，是标量或内联 flow-style 值");
  const end = blockChildrenEnd(lines, idx, indent);
  for (let i = idx + 1; i < end; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (/^[ \t]*#/.test(l)) continue; // 注释行不参与结构判定（与 blockChildrenEnd 同口径）
    if (/^[ \t]*-([ \t]|$)/.test(l)) notMapping("其内容为序列");
    break;
  }
}

/** 在 lines 上按路径把叶子标量设为 encode(value)（保留行尾注释；缺失块按缩进创建；整条链缺失则文末补）。 */
function setScalarAtPath(lines: string[], path: string[], value: string | number, encode: (v: any) => string): void {
  const ensureBlock = (parentIdx: number, parentEnd: number, childIndent: string, childKey: string): number => {
    // 在 parent 块内容结束处（end）插入 `childIndent+childKey:` 头，并返回其行号
    lines.splice(parentEnd, 0, `${childIndent}${childKey}:`);
    // 插入后块尾全局后移；本轮只需行号（无子级）
    return parentEnd;
  };
  // 根块查找/创建
  const rootKey = path[0];
  let rootIdx = findKeyLine(lines, rootKey, 0, 0, lines.length);
  if (rootIdx < 0) {
    buildMissingChain(lines, path, encode(value));
    return;
  }
  assertBlockMappingParent(lines, rootIdx, path);
  let parentIdx = rootIdx;
  let parentIndent = lineIndent(lines[parentIdx]);
  for (let lvl = 1; lvl < path.length - 1; lvl++) {
    const key = path[lvl];
    const childIndent = " ".repeat(parentIndent + 2);
    const end = blockChildrenEnd(lines, parentIdx, parentIndent);
    const keyIdx = findKeyLine(lines, key, childIndent.length, parentIdx + 1, end);
    if (keyIdx < 0) {
      // 插入中间块头
      const inserted = ensureBlock(parentIdx, end, childIndent, key);
      parentIdx = inserted;
      parentIndent = childIndent.length;
      continue;
    }
    assertBlockMappingParent(lines, keyIdx, path);
    parentIdx = keyIdx;
    parentIndent = lineIndent(lines[keyIdx]);
  }
  // 现在 parentIdx 为叶子块的父块头；设置叶子键
  const leafKey = path[path.length - 1];
  const leafIndent = " ".repeat(parentIndent + 2);
  const end = blockChildrenEnd(lines, parentIdx, parentIndent);
  const leafIdx = findKeyLine(lines, leafKey, leafIndent.length, parentIdx + 1, end);
  const encoded = encode(value);
  if (leafIdx < 0) {
    lines.splice(end, 0, `${leafIndent}${leafKey}: ${encoded}`);
  } else {
    const existing = lines[leafIdx];
    const afterKey = existing.slice(lineIndent(existing) + leafKey.length + 1);
    const { comment } = splitValueComment(afterKey);
    const trimmedEnc = encoded.trim();
    lines[leafIdx] = `${leafIndent}${leafKey}: ${trimmedEnc}${comment}`;
  }
}

/** 在 lines 上按路径把列表写为 list（null/undefined 则清空/删除子行并置为 null；[] 写为 []；非空写为缩进 - 项）。保留行尾注释与其它键。 */
function setListAtPath(lines: string[], path: string[], list: string[] | null | undefined): void {
  const ensureBlock = (parentIdx: number, parentEnd: number, childIndent: string, childKey: string): number => {
    lines.splice(parentEnd, 0, `${childIndent}${childKey}:`);
    return parentEnd;
  };
  const rootKey = path[0];
  let rootIdx = findKeyLine(lines, rootKey, 0, 0, lines.length);
  if (rootIdx < 0) {
    // 根不存在且待写入值为 null/undefined 时无需创建
    if (list === null || list === undefined) return;
    buildMissingListChain(lines, path, list);
    return;
  }
  // g-450：父级须为块式映射头（g-435 只挡了根级内联 flow-style 映射，标量与序列形态漏网）
  assertBlockMappingParent(lines, rootIdx, path);
  let parentIdx = rootIdx;
  let parentIndent = lineIndent(lines[parentIdx]);
  for (let lvl = 1; lvl < path.length - 1; lvl++) {
    const key = path[lvl];
    const childIndent = " ".repeat(parentIndent + 2);
    const end = blockChildrenEnd(lines, parentIdx, parentIndent);
    const keyIdx = findKeyLine(lines, key, childIndent.length, parentIdx + 1, end);
    if (keyIdx < 0) {
      if (list === null || list === undefined) return;
      const inserted = ensureBlock(parentIdx, end, childIndent, key);
      parentIdx = inserted;
      parentIndent = childIndent.length;
      continue;
    }
    assertBlockMappingParent(lines, keyIdx, path);
    parentIdx = keyIdx;
    parentIndent = lineIndent(lines[keyIdx]);
  }

  const leafKey = path[path.length - 1];
  const leafIndent = " ".repeat(parentIndent + 2);
  const end = blockChildrenEnd(lines, parentIdx, parentIndent);
  const leafIdx = findKeyLine(lines, leafKey, leafIndent.length, parentIdx + 1, end);

  if (leafIdx < 0) {
    // 键不存在
    if (list === null || list === undefined) return;
    if (list.length === 0) {
      lines.splice(end, 0, `${leafIndent}${leafKey}: []`);
    } else {
      const newLines: string[] = [`${leafIndent}${leafKey}:`];
      const itemIndent = " ".repeat(parentIndent + 4);
      for (const item of list) {
        newLines.push(`${itemIndent}- ${JSON.stringify(item)}`);
      }
      lines.splice(end, 0, ...newLines);
    }
    return;
  }

  // 键已存在：保留其行尾注释
  const existing = lines[leafIdx];
  const afterKey = existing.slice(lineIndent(existing) + leafKey.length + 1);

  // 如果已有键采用 flow-style 内联映射形态（如 review: { policy: auto, regions: [src] }），拒绝写坏
  if (lines[parentIdx].includes("{") && lines[parentIdx].includes("}")) {
    throw new GraphError(`不支持向内联 flow-style YAML 映射中结构化更新列表字段，请使用标准缩进 YAML`);
  }

  const { comment } = splitValueComment(afterKey);
  const commentStr = comment ? (comment.startsWith(" ") ? comment : ` ${comment}`) : "";

  // 严格寻找紧跟在 leafIdx 下面的 - 项行，只删除实际列表项行，绝不误删同级或后续未知键前的注释
  let firstItemIdx = -1;
  let lastItemIdx = -1;
  for (let i = leafIdx + 1; i < end; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (/^[ \t]*#/.test(l)) {
      // 如果还没遇到任何列表项，这是写在列表头下方的注释行（如条目关联注释），若已有列表项则可能是条目间的注释
      continue;
    }
    const isListItem = /^[ \t]*-[ \t]/.test(l);
    if (isListItem) {
      if (firstItemIdx < 0) firstItemIdx = i;
      lastItemIdx = i;
    } else {
      // 遇到了非列表项行（如另一个同级 key），停止
      break;
    }
  }

  // 如果找到列表项行区间，删除从 firstItemIdx 到 lastItemIdx
  if (firstItemIdx >= 0 && lastItemIdx >= firstItemIdx) {
    lines.splice(firstItemIdx, lastItemIdx - firstItemIdx + 1);
  }

  if (list === null || list === undefined) {
    lines[leafIdx] = `${leafIndent}${leafKey}:${commentStr ? commentStr : ""}`;
  } else if (list.length === 0) {
    lines[leafIdx] = `${leafIndent}${leafKey}: []${commentStr}`;
  } else {
    lines[leafIdx] = `${leafIndent}${leafKey}:${commentStr ? commentStr : ""}`;
    const newItems: string[] = [];
    const itemIndent = " ".repeat(parentIndent + 4);
    for (const item of list) {
      newItems.push(`${itemIndent}- ${JSON.stringify(item)}`);
    }
    lines.splice(leafIdx + 1, 0, ...newItems);
  }
}

/** 列表路径整条链缺失时在文末补建。 */
function buildMissingListChain(lines: string[], path: string[], list: string[]): void {
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (lines.length && lines[lines.length - 1] !== "") lines.push("");
  for (let lvl = 0; lvl < path.length - 1; lvl++) {
    lines.push(" ".repeat(lvl * 2) + `${path[lvl]}:`);
  }
  const leafIndent = " ".repeat((path.length - 1) * 2);
  const leafKey = path[path.length - 1];
  if (list.length === 0) {
    lines.push(`${leafIndent}${leafKey}: []`);
  } else {
    lines.push(`${leafIndent}${leafKey}:`);
    const itemIndent = " ".repeat(path.length * 2);
    for (const item of list) {
      lines.push(`${itemIndent}- ${JSON.stringify(item)}`);
    }
  }
}


/** 路径整条链缺失时，在文末补建（保持块缩进层级）。 */
export function buildMissingChain(lines: string[], path: string[], leafValue: string): void {
  // 去掉文末空行
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (lines.length && lines[lines.length - 1] !== "") lines.push("");
  for (let lvl = 0; lvl < path.length - 1; lvl++) {
    lines.push(" ".repeat(lvl * 2) + `${path[lvl]}:`);
  }
  lines.push(" ".repeat((path.length - 1) * 2) + `${path[path.length - 1]}: ${leafValue}`);
}
