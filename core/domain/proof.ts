/**
 * g-643：`## 完成证明`（completion proof）小节的**唯一解析/渲染真源**。
 *
 * 为什么要有这一节：历史证据形态是「截图画了但没人看得见」——414 个 goal.md 里 9 张 UI 截图
 * **零张**被 `@att/` 引用（只在评论里写裸文件名，而评论区是纯文本、连链接都不可点）；58 处
 * `@att` 有 36 处在评论里同样不可点；g-358 的 png 落盘后成孤儿，其 evidence.md 指向 worktree
 * tmp 的路径早已失效；g-484 的 13 张截图全在宿主 Windows 临时目录并发生过「声称截图未落盘」
 * 事故。旧「证据台账」小节（v0.1–v0.15 用过 13 个目标）因纯手工填写有摩擦而被自动 results
 * 捕获取代，此后为 0。
 *
 * 本节的设计取舍：
 * - **固定机读表格**（不是自由列表）：列名/类型枚举都是本文件的常量，UI、校验、测试读同一份；
 *   与旧证据台账同形，414 个历史目标中即便存在同名小节也不会出现解析歧义。
 * - **存储复用 `.dsh-graph/attachments/`**（约定子目录 `proof/<goalId>/`）：symlink/越界/
 *   大小写别名/引用计数/删除守卫已整套存在，新建 goal 内资产目录等于引入第二套校验与第二套
 *   删除语义。本节正文一律写 `@att/<name>`，与既有引用链路同源。
 * - **展示证据不参与裁决**：证明条目**不计入**判据 ✅ 判定，`graph_validate` 不新增任何必填
 *   校验。来源是自述，历史缺失时不伪造。
 * - **纯函数、零 fs、零抛错**：解析永远返回确定结果（脏数据 → `problems`），绝不因一个坏表格
 *   行让整个目标详情/看板报错。
 *
 * 小节位置（{@link buildProofSection}）：固定在「最近指令」之后；没有最近指令的目标退化为
 * 「质量判据」之后。重复调用**幂等**（已存在则不重复建、不改动既有内容）。
 */

import { computeClosedFenceMask, findSectionBounds, sectionText } from "./model.ts";

/** 小节标题（唯一常量：写入、读取、UI 标题、测试锚点共用）。 */
export const PROOF_SECTION = "完成证明";
export const PROOF_SECTION_HEADING = `## ${PROOF_SECTION}`;

/** 表格列名（唯一常量，顺序即渲染顺序）。 */
export const PROOF_COLUMNS = ["id", "类型", "说明", "附件引用", "来源", "时间"] as const;
export type ProofColumn = (typeof PROOF_COLUMNS)[number];

/** 类型枚举（闭集）。表头与行渲染都用 {@link PROOF_TYPE_SEPARATOR} 连接。 */
export const PROOF_TYPES = ["截图", "测试", "日志", "补丁", "其他"] as const;
export type ProofType = (typeof PROOF_TYPES)[number];
export const PROOF_TYPE_SEPARATOR = " / ";

/**
 * 类型 → **ASCII 稳定键**（`screenshot` / `test` / `log` / `patch` / `other`）。
 *
 * 为什么还要一个 ASCII 键：客户端按 i18n 词条渲染类型名，若客户端自己维护
 * 「截图 → proof.typeScreenshot」这张中文映射表，就等于在客户端**复制一份中文枚举**——
 * 既与 core 的闭集形成第二真源，也违反「客户端非 i18n 源码零硬编码 CJK」的既有纪律
 * （core/tests/g272-att002-zh-convergence.test.ts 会直接判红）。故这里下发的就是键本身。
 */
export const PROOF_TYPE_KEYS: Readonly<Record<ProofType, string>> = Object.freeze({
  截图: "screenshot",
  测试: "test",
  日志: "log",
  补丁: "patch",
  其他: "other",
});

/** 类型 → ASCII 键（未知值归 other，永不抛错）。 */
export function proofTypeKey(type: ProofType): string {
  return PROOF_TYPE_KEYS[type] ?? "other";
}

/** 类型规范化输入：大小写不敏感；截图类中英文别名统一到「截图」。未知值归「其他」（不抛错）。 */
export function normalizeProofType(raw: unknown): ProofType {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "截图" || s === "screenshot") return "截图";
  if (s === "测试" || s === "test" || s === "tests") return "测试";
  if (s === "日志" || s === "log" || s === "logs") return "日志";
  if (s === "补丁" || s === "patch" || s === "diff") return "补丁";
  return "其他";
}

/** 单条证明（解析后的稳定形态；`attachment` 为已归一的安全附件相对名或 null）。 */
export interface ProofEntry {
  /** 稳定的行标识（表格 `id` 列的原文，规范化去空白后；空串表示作者没填）。 */
  id: string;
  /** 规范化后的类型（闭集内，恒有值）。 */
  type: ProofType;
  /** 类型的 **ASCII 稳定键**（供客户端 i18n 渲染；见 {@link PROOF_TYPE_KEYS}）。 */
  typeKey: string;
  /** 表格里的原始类型文本（便于如实回显作者的写法；规范化在 `type`）。 */
  rawType: string;
  /** 说明（自由文本，已去首尾空白）。 */
  description: string;
  /** 正文里声明的附件引用原文（如 `@att/proof/g-643/a.png`）；没有则 null。 */
  ref: string | null;
  /** 归一后的安全附件相对名（`proof/g-643/a.png`）；越界/恶意/缺失一律 null。 */
  attachment: string | null;
  /** 来源（自述；历史缺失时为空串——不伪造）。 */
  source: string;
  /** 时间（自由文本；历史缺失时为空串）。 */
  time: string;
}

/** 解析问题（只用于诊断与 UI 提示，**绝不**阻断读取，也绝不参与判据裁决）。 */
export type ProofProblemCode =
  /** `@att/` 后面不是合法安全附件路径（越界、`..`、绝对路径、非法字符）。 */
  | "unsafe-ref"
  /** 声明了附件引用但附件在磁盘上不存在（悬空引用）。 */
  | "dangling-ref"
  /** 多行声明了**同一个**安全附件名（只保留第一条，其余进 problems）。 */
  | "duplicate-ref"
  /** 声明了附件引用但从正文里识别不出任何 `@att/<name>` token。 */
  | "unparsed-ref";

export interface ProofProblem {
  code: ProofProblemCode;
  /** 行标识（有则带上，便于作者定位）。 */
  id: string;
  /** 出问题的原始引用/片段（已截断，绝不含宿主绝对路径——原始 `@att` token 本身就不含）。 */
  detail: string;
}

/**
 * 解析结果。`entries` 永远可用（可能为空数组）；`problems` 只做诊断。
 *
 * `byName` 是**去重后**的安全附件名 → 条目映射（`duplicate-ref` 只保留首条）。
 */
export interface ProofParseResult {
  entries: ProofEntry[];
  problems: ProofProblem[];
  /** 去重后的安全附件相对名（stable：按首次出现顺序），供 UI 只读投影一次性取元数据。 */
  attachments: string[];
}

/** 附件安全路径的**最小**前置过滤（与 ops.sanitizeAttachmentPath 同口径；本模块不 import ops 以免环）。 */
function isSafeAttachmentName(name: string): boolean {
  if (!name || name.includes("\\") || name.includes(":") || name.includes("\0")) return false;
  const segs = name.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return false;
  if (segs.some((s) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s))) return false;
  if (segs.some((s) => s.endsWith("."))) return false;
  return true;
}

/**
 * 从某个偏移起扫一个 `@att/` token 的原始片段（**不**受字符类限制）。
 *
 * 为什么不能只用 `/([A-Za-z0-9._\-/]+)/` 抓：那样 `@att/../evil.png` 会被截成 `evil.png`、
 * `@att/a\b.png` 会被截成 `a` 再补成合法名 —— **越界/恶意字节被静默「修复」成合法附件名**，
 * 正是本功能要防的那一类假证据。故这里抓「一直到空白/引号/括号等分隔符」的原始 token，
 * 再整段交给安全校验：任何非法字节都让整段判 unsafe（丢弃），绝不选择性地只保留合法子串。
 */
const AT_ATT_RAW_START = "@att/";

/**
 * 扫描 `@att/` token 的原始片段，并判定它是否**被截断**（g-643 修复）。
 *
 * 上一版直接以 `TOKEN_STOP`（含空白与 `|`）截断取片段。问题：`@att/proof/g/a|b.png`
 * 会被截成 `proof/g/a` 且判为**合法**（无 problem code）——虽然截断结果仍受
 * {@link isSafeAttachmentName} 约束、也需真实文件存在才 `exists:true`，不构成越界或伪造，
 * 但它属于「静默修复成合法名」，与本文件注释「绝不选择性只保留合法子串」的承诺相悖。
 *
 * 现在区分两种终止：
 *   - **正常收尾**：分隔符之后不是「附件名可能延续」的字符（如 `@att/a.png` 后跟表格分隔
 *     ` |`、中文标点、结尾换行、右括号等）⇒ 视为完整 token，照常做安全校验；
 *   - **被截断**：分隔符属于 `|` 或空白，且紧随其后的仍是 `[A-Za-z0-9._\-/]`（说明作者其实
 *     写了一个更长的名字，只是被我们停了） ⇒ 整段判 unsafe，不返回截断后的短名。
 *
 * 这样既能堵住 `a|b.png` / `a b.png` 的静默合法化，又不会误伤 `@att/a.png | 说明` 这类
 * 正常表格写法。
 */
const TRUNCATING_STOP = /[\s|]/;
const NAME_CONTINUATION = /[A-Za-z0-9._\-/]/;

function readRawAttToken(src: string, from: number): { token: string; truncated: boolean } {
  let i = from;
  while (i < src.length && !TOKEN_STOP.test(src[i])) i++;
  const token = src.slice(from, i);
  // 未遇到分隔符即到字符串末尾 ⇒ 完整 token。
  if (i >= src.length) return { token, truncated: false };
  // 分隔符本身不属于「名字内出现即解析歧义」的那类（如中文句号、右括号）⇒ 正常收尾。
  if (!TRUNCATING_STOP.test(src[i])) return { token, truncated: false };
  return { token, truncated: NAME_CONTINUATION.test(src[i + 1] ?? "") };
}

const TOKEN_STOP = /[\s"'`<>()\[\]{}|，。！？；：、（）【】《》〈〉「」『』“”‘’…]/;

/** `@att/<name>` token 捕获；尾部标点由 {@link stripTrailing} 剥离后再整段安全校验。 */
const AT_ATT_RE = /@att\//g;
const TRAILING_PUNCT = new Set([
  ",", ";", ":", ".", "!", "?", ")", "]", "}", "\"", "'", "<", ">", "*",
  "，", "。", "！", "？", "；", "：", "）", "】", "〈", "〉", "《", "》", "」", "』", "”", "’", "“", "‘", "、", "…",
]);

function stripTrailing(raw: string): string {
  let cur = raw;
  let guard = 0;
  while (cur.length > 0 && guard < 64 && TRAILING_PUNCT.has(cur[cur.length - 1])) {
    cur = cur.slice(0, -1);
    guard++;
  }
  return cur;
}

/** 是否位于 URL 语境（`scheme://…` 或 `//host/…`）——这类 `@att` 不是附件引用。 */
function isInUrlContext(src: string, at: number): boolean {
  let start = at;
  while (start > 0 && !/[\s"'`<>()[\]{}|]/.test(src[start - 1])) start--;
  const token = src.slice(start, at);
  return /[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(token) || /\/\/[A-Za-z0-9[]/.test(token);
}

/** 从单元格/自由文本里取出**第一个**可归一的安全附件名；无则 null。 */
export function extractAttachmentRef(text: string): { name: string | null; raw: string | null; unsafe: string | null } {
  const src = String(text ?? "");
  AT_ATT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AT_ATT_RE.exec(src)) !== null) {
    // URL 语境内的 @att（`https://x/@att/a.png`）不是附件引用：继续找下一个 token。
    if (isInUrlContext(src, m.index)) continue;
    const scan = readRawAttToken(src, m.index + AT_ATT_RAW_START.length);
    const rawTok = scan.token;
    // 被分隔符截断且后接名字延续字符 ⇒ 整段判 unsafe（不把 `a|b.png` 静默修成 `a`）。
    if (scan.truncated) return { name: null, raw: null, unsafe: rawTok };
    const cleaned = stripTrailing(rawTok);
    if (isSafeAttachmentName(cleaned)) return { name: cleaned, raw: `@att/${cleaned}`, unsafe: null };
    return { name: null, raw: null, unsafe: rawTok };
  }
  return { name: null, raw: null, unsafe: null };
}

/** 表格单元格切分：支持首尾可选 `|`；**不**处理单元格内转义竖线（证明表格的说明列请避免 `|`，
 *  写了也会被切成多列，结果确定、不抛错——多余列并入最后一列，见 {@link parseProofTableRow}）。 */
function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

const SEP_ROW_RE = /^[|\s:-]+$/;

/**
 * 解析 `## 完成证明` 小节正文。
 *
 * 契约（判据 3）：
 * - 0 行 → `{ entries: [], problems: [], attachments: [] }`；
 * - 1/N 行 → 稳定顺序（表格行序）；
 * - 悬空 `@att`（文件不存在）→ 条目保留（`attachment` 仍给名字），`problems` 记 `dangling-ref`；
 * - `@att/../evil` 等越界 → `attachment: null`，`problems` 记 `unsafe-ref`，**不抛错**；
 * - URL 内的 `@att`（`https://x/@att/a.png`）→ 不识别为附件（`unparsed-ref`）；
 * - 重复名 → 只保留首条进 `attachments`/`byName`，其余记 `duplicate-ref`；
 * - 裸文件名（`g287.png`、`screenshot/a.png` 不带前缀）→ **不做猜测式识别**，只是普通说明文字。
 *
 * @param body 小节正文（不含 `## 完成证明` 标题行）；也可传整个 goal body（自动切片）。
 * @param exists 附件存在性判定（可选）。缺省不判定存在性（→ 不产生 dangling-ref）。
 */
export function parseProofSection(
  body: string | null | undefined,
  exists?: (name: string) => boolean,
): ProofParseResult {
  const entries: ProofEntry[] = [];
  const problems: ProofProblem[] = [];
  const attachments: string[] = [];
  const seen = new Set<string>();
  const text = typeof body === "string" ? body : "";
  // 允许直接传整个 goal body：若含小节标题则先切片（多一层便利，行为确定）。
  const inner = text.includes(PROOF_SECTION_HEADING) ? (sectionText(text, PROOF_SECTION) ?? "") : text;
  const lines = inner.split("\n");
  const fenceMask = computeClosedFenceMask(lines);
  let headerSeen = false;
  for (let i = 0; i < lines.length; i++) {
    if (fenceMask[i]) continue; // 围栏内的表格样行不是数据
    const raw = lines[i];
    if (!raw.includes("|")) continue;
    const cells = splitTableRow(raw);
    if (cells.length < 2) continue;
    if (!headerSeen) {
      // 第一张表格的表头行：识别出 id/类型 列后跳过（不把表头当数据）。
      headerSeen = true;
      continue;
    }
    if (SEP_ROW_RE.test(raw)) continue;
    if (cells.every((c) => c === "")) continue;
    // 列数多于 6：多出的列**全部并入最后一列（来源）**，前五列的语义位置（id/类型/说明/附件引用/
    // 来源）原样对齐。为什么不并入「说明」：说明紧邻附件引用列，并进去会把 `@att/` 字面量
    // 吞进正文，让附件引用在「脏行」里被静默丢弃——那正好制造假证据。来源是自由文本且不携带
    // 引用语义，是唯一安全的吸收列。
    let cols: string[] = cells;
    if (cols.length > PROOF_COLUMNS.length) {
      const head = cols.slice(0, PROOF_COLUMNS.length - 1);
      cols = [...head, cols.slice(PROOF_COLUMNS.length - 1).join(" | ")];
    }
    while (cols.length < PROOF_COLUMNS.length) cols.push("");
    const [id, rawType, description, refCell, source, time] = cols;
    const found = extractAttachmentRef(refCell);
    let attachment: string | null = found.name;
    if (found.unsafe !== null) {
      attachment = null;
      problems.push({ code: "unsafe-ref", id, detail: truncateDetail(`@att/${found.unsafe}`) });
    } else if (refCell !== "" && found.name === null) {
      problems.push({ code: "unparsed-ref", id, detail: truncateDetail(refCell) });
    } else if (found.name !== null) {
      if (seen.has(found.name)) {
        problems.push({ code: "duplicate-ref", id, detail: found.name });
      } else if (exists && !exists(found.name)) {
        problems.push({ code: "dangling-ref", id, detail: found.name });
      }
      if (!seen.has(found.name)) {
        seen.add(found.name);
        attachments.push(found.name);
      }
    }
    const type = normalizeProofType(rawType);
    entries.push({
      id,
      type,
      typeKey: proofTypeKey(type),
      rawType,
      description,
      ref: found.raw,
      attachment,
      source,
      time,
    });
  }
  return { entries, problems, attachments };
}

/** 诊断详情截断：够定位即可，绝不把长文本/路径整段带进投影。 */
function truncateDetail(s: string): string {
  const t = String(s ?? "");
  return t.length > 120 ? `${t.slice(0, 120)}…` : t;
}

/** 表格行渲染（列数固定 6；空值渲染为空单元格，保持机读对齐）。 */
export function renderProofRow(e: ProofEntry): string {
  return `| ${e.id} | ${e.rawType || e.type} | ${e.description} | ${e.ref ?? ""} | ${e.source} | ${e.time} |`;
}

/** 表头行（列名 + 类型枚举都来自本文件的唯一常量）。 */
export function renderProofHeader(): string {
  return `| ${PROOF_COLUMNS.join(" | ")} |`;
}

/** 分隔行。 */
export function renderProofSeparator(): string {
  return `|${PROOF_COLUMNS.map(() => "------").join("|")}|`;
}

/**
 * 渲染**新建**小节内容（含说明与空表格占位）。
 *
 * 这个空表格是给作者看的脚手架：列名与类型枚举一目了然，直接往上填行即可；
 * 它同时也是「解析 0 行 → 空态」的天然 fixture（占位行不算数据行）。
 */
export function buildProofSection(): string {
  return [
    "",
    `<!-- 证据展示小节（固定机读表格）。类型枚举：${PROOF_TYPES.join(PROOF_TYPE_SEPARATOR)}。`,
    "     附件一律用 @att/<name> 引用（约定目录 proof/<目标编号>/，经 graph_store_attachment 落盘）。",
    "     来源为自述，不作为判据依据；本小节不参与 ✅ 裁决，也不做必填校验。 -->",
    "",
    renderProofHeader(),
    renderProofSeparator(),
    "",
    "",
  ].join("\n");
}

/** 插入锚点（按优先级）：小节固定出现在锚点小节**之后**。 */
const PROOF_ANCHOR_SECTIONS = ["最近指令", "质量判据", "目标描述"] as const;

/**
 * 幂等补建 `## 完成证明` 小节（判据 2）：
 * - 已存在 ⇒ **逐字节原样返回**（不改动任何既有内容，重复写不会重复建）；
 * - 不存在 ⇒ 在固定位置（最近指令之后 → 质量判据之后 → 目标描述之后 → 文末）插入新建小节。
 *
 * @returns `{ body, changed }`；`changed=false` 时 body === 输入（同一字符串值）。
 */
export function ensureProofSection(body: string): { body: string; changed: boolean } {
  const src = typeof body === "string" ? body : "";
  // 用 findSectionBounds 判断（它自带围栏感知：围栏里的 `## 完成证明` 不算小节）。
  if (findSectionBounds(src, PROOF_SECTION)) return { body: src, changed: false };
  const lines = src.split("\n");
  const block = buildProofSection();
  for (const anchor of PROOF_ANCHOR_SECTIONS) {
    const b = findSectionBounds(src, anchor);
    if (!b) continue;
    // 插在下一个小节标题之前（= 锚点小节末尾）；文末则在末尾追加。
    const at = b.end;
    const before = lines.slice(0, at);
    const after = lines.slice(at);
    // 锚点小节末尾若已有一个空行，先丢掉它，由 block 自带的前导空行接上（避免出现两连空行）。
    while (before.length > 0 && before[before.length - 1].trim() === "") before.pop();
    return { body: [...before, PROOF_SECTION_HEADING, ...block.split("\n"), ...after].join("\n"), changed: true };
  }
  // 没有任何锚点小节（极端畸形 body）：保守地追加到文末。
  const tail = src.endsWith("\n") || src === "" ? "" : "\n";
  return { body: `${src}${tail}\n${PROOF_SECTION_HEADING}${block}\n`, changed: true };
}

/** 证明条目是否构成可预览位图（**只看类型枚举**，不复制扩展名白名单——白名单唯一真源在 ops）。 */
export function isScreenshotProof(e: ProofEntry): boolean {
  return e.type === "截图";
}
