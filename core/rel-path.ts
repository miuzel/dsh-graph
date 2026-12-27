// extracted from core/ops.ts (g-746): relative path normalization helpers

import { isAbsolute } from "node:path";

// ---- g-429：相对路径归一化（Windows 反斜杠 → POSIX `/`）与看板归属分类 ----
//
// 背景（真机实证，非理论风险）：`relative()` / `file.slice(root.length + 1)` 在 Windows 上产出 `\`
// 分隔路径，而归档/取消归档/位置一致性/搬迁对账四处站点硬编码 `/` 切分与匹配 ⇒
// 前两者必抛（`无法确定目标 … 的当前位置：versions\v-win-smoke\goals\g-001\goal.md`，用户点「归档」100% 失败），
// 后两者**静默失效**（一致性检查与搬迁对账被跳过、不报错）。结论回填见 docs/platform-gate.md §7。
//
// 收口：**core 内对相对路径的分隔符手术只允许出现在下面这个标记区间里**（其余站点一律调用这里导出的
// 纯函数；结构守卫 core/tests/g429-win-rel-separator.test.ts 会把区间外的裸 split("/")/startsWith("x/") 判红）。

// g-429:rel-separator-surgery:begin

/**
 * 归一化「板内相对路径」：把 `\` 一律换成 `/`（Windows `relative()` / `slice(root.length+1)` 的产出形态）。
 *
 * rel 的来源与安全前提（为什么可以无条件把 `\` 当分隔符，而不是只在 Windows 上转换）：
 *  1. **来源**：只接受本仓看板布局的产物 —— `init`/`join()` 构造的 `versions|goals|backlog` 树、
 *     卡片/附件路径（g-364 已把附件路径解析收口到 `sanitizeAttachmentPath` + realpath/lstat 校验），
 *     以及 `relative(root, file)` / `file.slice(root.length + 1)` 对它们的取值；
 *  2. **前提**：合法条目名里不可能出现会被误当分隔符的 `\` —— 版本泳道 slug 由 `assertVersionSlug`/`isVersionSlug`
 *     校验（含路径分隔符即判非法），附件名由 `sanitizeAttachmentPath` 显式拒绝 `\` 与 `:`，目标 id 形如 `g-<n>`；
 *  3. **不适用**：git 输出、用户任意文件名等不满足 1/2 的字符串**不得**走本函数（`core/review-policy.ts` 的
 *     `p.startsWith("core/")` 是对 git 路径的匹配，不在此列）。
 */
export function normalizeRelPath(rel: string): string {
  return String(rel).replace(/\\/g, "/");
}

/** 归一化后按 `/` 切分的片段数组。这是 core 内**唯一**允许对相对路径做 `split("/")` 的出口
 *  （站点自行切分 = Windows 上只切出一整段，正是 g-429 的缺陷形态；由结构守卫判红）。 */
export function relPathSegments(rel: string): string[] {
  return normalizeRelPath(rel).split("/");
}

/** 归一化后的「目录前缀」判定：`segments` 逐段相等**且后面还至少有一段**（等价于旧写法 `rel.startsWith("x/")`）。
 *  站点不再自行写 `startsWith("x/")`，故 Windows 反斜杠形态同样命中。 */
export function relPathStartsWithSegments(rel: string, segments: string[]): boolean {
  const parts = relPathSegments(rel);
  if (parts.length <= segments.length) return false;
  return segments.every((seg, i) => parts[i] === seg);
}

/** 相对路径是否逃出根目录（`..` / `../…` / 绝对路径）。归一化后判定 ⇒ Windows 的 `..\..\x` 同样命中
 *  （旧写法 `rel.startsWith(".." + "/")` 在 Windows 上 fail-open，嵌套上跳漏检）。 */
export function relEscapesRoot(rel: string): boolean {
  const n = normalizeRelPath(rel);
  return n === ".." || n.startsWith("../") || isAbsolute(rel);
}

/** 顶层归属：`backlog` 泳道 / 排期泳道（`goals|versions`）/ 其他（`validate` 的搬迁对账用）。 */
export function relOwnership(rel: string): "backlog" | "schedule" | "other" {
  if (relPathStartsWithSegments(rel, ["backlog"])) return "backlog";
  if (relPathStartsWithSegments(rel, ["goals"]) || relPathStartsWithSegments(rel, ["versions"])) return "schedule";
  return "other";
}

/** 目标文件相对路径的形态（`archiveGoal`/`unarchiveGoal` 的分类依据）。 */
export type GoalRelForm =
  | "version-goal"        // versions/<v>/goals/<id>/goal.md
  | "version-archived"    // versions/<v>/archived/<id>/goal.md
  | "archived-version"    // versions/archived/<id>/goal.md（无版本目录，需 meta.version 才能复原）
  | "standalone-goal"     // goals/<id>/goal.md
  | "standalone-archived" // goals/archived/<id>/goal.md
  | "backlog-goal"        // backlog/<id>/goal.md 或 backlog/<id>.md
  | "backlog-archived"    // backlog/archived/<id>/goal.md 或 backlog/archived/<id>.md
  | "unknown";            // 非板内布局（调用方按既有逻辑抛错）

/** 目标文件相对路径的归属分类结果。 */
export interface GoalRelLocation {
  /** 归一化（POSIX `/`）后的相对路径 */
  rel: string;
  /** 归一化后的片段（分隔符手术已收口，调用方只读不切） */
  segments: string[];
  form: GoalRelForm;
  /** 顶层目录；非板内布局为 null */
  top: "versions" | "goals" | "backlog" | null;
  /** `versions/<v>/…` 的 `<v>`（`versions/archived/…` 时为 `"archived"`）；非 versions 为 null */
  version: string | null;
  /** 是否位于 archived 层 */
  archived: boolean;
}

/** **纯函数**：按相对路径分类目标文件归属。注入 `\` 形态的相对路径即可在 Linux 上判定 Windows 语义
 *  （`versions\v1\goals\g-1\goal.md`、`backlog\archived\g-1.md` …），不依赖真机。 */
export function classifyGoalRel(rel: string): GoalRelLocation {
  const normalized = normalizeRelPath(rel);
  const segments = normalized.split("/");
  const head = segments[0];
  const top: GoalRelLocation["top"] =
    head === "versions" || head === "goals" || head === "backlog" ? head : null;
  const isVersions = top === "versions";
  let form: GoalRelForm = "unknown";
  if (isVersions && segments[1] === "archived") form = "archived-version";
  else if (isVersions && segments[2] === "archived") form = "version-archived";
  else if (isVersions) form = "version-goal";
  else if (top === "goals" && segments[1] === "archived") form = "standalone-archived";
  else if (top === "goals") form = "standalone-goal";
  else if (top === "backlog" && segments[1] === "archived") form = "backlog-archived";
  else if (top === "backlog") form = "backlog-goal";
  const archived =
    form === "version-archived" || form === "archived-version" ||
    form === "standalone-archived" || form === "backlog-archived";
  return { rel: normalized, segments, form, top, version: isVersions ? (segments[1] ?? null) : null, archived };
}

/** **纯函数**：归档目标相对路径（POSIX `/` 形态；调用方 `join(root, …)`）。
 *  `null` = 非板内布局，调用方按既有文案抛「无法确定…位置」。
 *  `dirForm` = 源是目录形态（`<dir>/goal.md`）而非扁平 `.md`（backlog 两种形态由此区分，与 g-110 一致）。 */
export function archiveTargetRel(loc: GoalRelLocation, id: string, dirForm: boolean): string | null {
  if (loc.top === "versions") return ["versions", loc.segments[1], "archived", id, "goal.md"].join("/");
  if (loc.top === "goals") return ["goals", "archived", id, "goal.md"].join("/");
  if (loc.top === "backlog") {
    return dirForm ? ["backlog", "archived", id, "goal.md"].join("/") : ["backlog", "archived", `${id}.md`].join("/");
  }
  return null;
}

/** **纯函数**：取消归档的目标相对路径（POSIX `/` 形态）。
 *  `metaVersion` = `meta.version`（仅 `archived-version` 形态需要，用于复原版本目录；缺失时调用方先行报错）。
 *  `null` = 位置形态无法确定（非 archived 层），调用方按既有文案抛错。 */
export function unarchiveTargetRel(
  loc: GoalRelLocation,
  id: string,
  dirForm: boolean,
  metaVersion: string | null,
): string | null {
  switch (loc.form) {
    case "archived-version":
      return metaVersion ? ["versions", metaVersion, "goals", id, "goal.md"].join("/") : null;
    case "version-archived":
      return ["versions", loc.segments[1], "goals", id, "goal.md"].join("/");
    case "standalone-archived":
      return ["goals", id, "goal.md"].join("/");
    case "backlog-archived":
      return dirForm ? ["backlog", id, "goal.md"].join("/") : ["backlog", `${id}.md`].join("/");
    default:
      return null;
  }
}

// g-429:rel-separator-surgery:end
