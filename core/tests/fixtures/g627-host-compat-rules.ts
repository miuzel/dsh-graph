/**
 * core/tests/fixtures/g627-host-compat-rules.ts —— g-627 判定与夹具的**单一真源**（g-644 抽取）。
 *
 * 为什么抽出来：g-644 把「负向对照（变异必红）」从日常层移到一次性 mutation 套件，同时**保留**
 * 正向判据 `narrowingProblems(realInput()) === []` 在日常层（shakedown）。两处若各抄一份判定实现，
 * 日常层守的就不再是变异对照验证过的那套规则 —— 抽取同一份真源是唯一不削弱断言的做法。
 * 本模块**不含** `test()`，只导出纯函数与常量：
 *   - 日常层 `core/tests/g627-host-compat-narrowing.test.ts`（正向判据 + hermetic）；
 *   - 变异套件 `core/tests/mutations/g627-host-compat.mut.ts`（负向对照，按需一次性运行）。
 *
 * 原 g-627 文件头（说明与断言面 A–E）保留如下：
 * g-627：**宿主兼容面收窄**的结构守卫（真源唯一 + 旧分支不得回潮 + 迁移说明存在）。
 *
 * 为什么需要：v0.25.0 把宿主下限由 `>=0.1.5-rc.2 <0.2.4-0` 收紧到 `>=0.2.2-rc.5 <0.2.4-0`，
 * 并删除了一批只为更低版本保留的分支。这类改动最容易出的两类错：
 *   ① 只改了 `engines.dsh` 或只改了 peer（宿主门禁在 `engines.dsh` 存在时只认它，两处漂移会让
 *      「市场读到的范围」与「实际门禁」不一致）；
 *   ② 分支删了、但某处悄悄又长回来（「顺手兼容一下」），于是「跑在任何宿主上都不会用到的路径」
 *      重新进入维护面。
 *
 * 断言面：
 *  A. **真源唯一 + 下限可达质量**：`engines.dsh` 与 `peerDependencies["@deepseek-ai/dsh-settings"]`
 *     逐字相等；范围形态合法；下界解析后**恰为** `0.2.2-rc.5`（负责人裁决：rc.1/rc.2 从未真机验证）。
 *     本守卫对「下界」本身是硬钉的（它是本轮最核心的声明），对**范围串**的其它部分才跟随 manifest。
 *  A'. **跨文件一致性**（评审新增）：同一事实「最低支持的 DSH」在三处 —— manifest 下界、迁移说明
 *     §1「最低 DSH」、g624 形态声明的「宿主下限 = `>=<版本>`」—— 必须**逐字一致**，任一处漂移即判红。
 *     att-001 的失败形态正是三处「自洽地错」（都写 rc.1，而代码已删 rc.1 所需嵌套 spec）。
 *  B. **旧分支不得回潮**：`dsh-graph-host/index.js` 与 `lib/client/*.js` 的**可执行代码**里
 *     不得出现已下线的旧宿主 API（注释里记录「已删除」不算违规）。
 *  C. **迁移说明存在且被引用**：`docs/host-compat-v0.25.0.md` 必须列出「明确保留」与「已知限制」，
 *     且包内 README（随包发布）必须指向它。
 *  D. **负向对照**：对**内存副本**施加变异（只改 peer / 只改 engines / 加回旧分支 / 删迁移说明引用），
 *     同一套判定函数必须报红 —— 证明判据本身有效，而不是恒真。
 *  E. hermetic：负向对照只改副本变量，末尾断言真实文件逐字未变。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const HOST_PKG = join(repoRoot, "dsh-graph-host", "package.json");
const CLIENT_DIR = join(repoRoot, "dsh-graph-host", "lib", "client");
const HOST_SOURCE = join(repoRoot, "dsh-graph-host", "index.js");
const HOST_README = join(repoRoot, "dsh-graph-host", "README.md");
const ROOT_README = join(repoRoot, "README.md");
const COMPAT_DOC_REL = "docs/host-compat-v0.25.0.md";
/** g624 形态守卫（其头注释声明「本版只支持扁平 spec」的宿主下限口径）。 */
const G624_SPEC_DOC_REL = "core/tests/g624-activation-spec-compat.test.ts";

/** 已下线的旧宿主 API（g-627 删除的收口分支）——不得再出现在可执行代码里。 */
const RETIRED_HOST_APIS: Array<{ label: string; pattern: RegExp }> = [
  { label: "subagents.startContinuable(", pattern: /\bstartContinuable\s*\(/ },
  { label: "subagents.interruptByParent(", pattern: /\binterruptByParent\s*\(/ },
  { label: "subagents.listChildren(", pattern: /\blistChildren\s*\(/ },
  { label: "agents.isOwnedBy(", pattern: /\bisOwnedBy\s*\(/ },
  { label: "subagents.list()（provider 枚举）", pattern: /\bsubagents\??\.list\s*\(/ },
  { label: "sessions.openSubagent(", pattern: /\bopenSubagent\s*\(/ },
  { label: "sessions.open 回退（rt.open(）", pattern: /\brt\??\.open\s*\(/ },
  { label: "snap.current / snap.currentAddress", pattern: /\bsnap\.current\b|\bsnap\.currentAddress\b/ },
  { label: "getSnapshot().queue（0.1.5 排队快照）", pattern: /getSnapshot\(\)\s*\.\s*queue/ },
];

/**
 * 只看**可执行代码**：抹掉行注释 / 块注释 / 字符串**内容**，输出与输入行数相同的数组（便于点名行号）。
 * 为什么不止去 `//`：本仓库的块注释（`/** … * …`）里会写「已删除 `startContinuable`」这类留痕，
 * 那是**说明**不是调用；字符串里的渲染文案同理。
 */
function stripCommentsWithLineMap(source: string): string {
  let out = "";
  let i = 0;
  let mode: "code" | "line" | "block" | "str" = "code";
  let quote = "";
  const blank = (n: number) => source.slice(i, i + n).replace(/[^\n]/g, " ");
  while (i < source.length) {
    const c = source[i];
    const c2 = source[i + 1];
    if (mode === "line") {
      if (c === "\n") { mode = "code"; out += "\n"; i++; } else { out += blank(1); i++; }
      continue;
    }
    if (mode === "block") {
      if (c === "*" && c2 === "/") { out += blank(2); i += 2; mode = "code"; } else { out += blank(1); i++; }
      continue;
    }
    if (mode === "str") {
      if (c === "\\") { out += blank(2); i += 2; continue; }
      if (c === quote) { mode = "code"; out += c; i++; continue; }
      out += blank(1); i++; continue;
    }
    if (c === "/" && c2 === "/") { out += blank(2); i += 2; mode = "line"; continue; }
    if (c === "/" && c2 === "*") { out += blank(2); i += 2; mode = "block"; continue; }
    if (c === '"' || c === "'" || c === "`") { mode = "str"; quote = c; out += c; i++; continue; }
    out += c; i++;
  }
  return out;
}

function codeLines(source: string): string[] {
  return stripCommentsWithLineMap(source).split("\n");
}

/** 一组源码里命中的下线 API（带文件与行号）。 */
function retiredFindings(sources: Array<{ name: string; text: string }>): string[] {
  const out: string[] = [];
  for (const { name, text } of sources) {
    const lines = codeLines(text);
    for (const { label, pattern } of RETIRED_HOST_APIS) {
      lines.forEach((line, i) => {
        if (pattern.test(line)) out.push(`${name}:${i + 1} 出现已下线的旧宿主 API「${label}」`);
      });
    }
  }
  return out;
}

/** 解析 `>=X <Y` 形态的兼容范围；不合法返回 null。 */
function parseHostRange(range: unknown): { lower: string; upper: string } | null {
  if (typeof range !== "string") return null;
  const m = /^>=(\S+) <(\S+)$/.exec(range.trim());
  return m ? { lower: m[1], upper: m[2] } : null;
}

/** 把 `0.2.2-rc.1` 归一成可比较的元组（数字段 + 预发布段字符串）。 */
function semverOf(version: string): { nums: number[]; pre: string | null } | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
}

/** 语义化比较：返回 <0 / 0 / >0（预发布按「先于同号正式版」处理）。 */
function compareSemver(a: string, b: string): number {
  const x = semverOf(a);
  const y = semverOf(b);
  assert.ok(x && y, `非法版本串：${a} / ${b}`);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i];
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1; // 正式版 > 预发布
  if (y.pre === null) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** 判据全量判定（真实文件与内存副本共用同一实现）。 */
export function narrowingProblems(input: {
  manifest: { engines?: Record<string, string>; peerDependencies?: Record<string, string> };
  sources: Array<{ name: string; text: string }>;
  hostReadme: string | null;
  rootReadme: string | null;
  compatDoc: string | null;
  g624Doc: string | null;
}): string[] {
  const problems: string[] = [];
  const enginesRange = input.manifest.engines?.dsh;
  const peerRange = input.manifest.peerDependencies?.["@deepseek-ai/dsh-settings"];
  if (!enginesRange) problems.push("manifest 必须声明 engines.dsh");
  if (!peerRange) problems.push('manifest 必须声明 peerDependencies["@deepseek-ai/dsh-settings"]');
  if (enginesRange && peerRange && enginesRange !== peerRange) {
    problems.push(`真源必须唯一：engines.dsh（${enginesRange}）与 peer 范围（${peerRange}）必须逐字相等`);
  }
  const parsed = parseHostRange(enginesRange);
  if (!parsed) {
    problems.push(`engines.dsh 形态必须为「>=<下界> <上界>」（实得 ${String(enginesRange)}）`);
  } else {
    const { lower, upper } = parsed;
    assertEqualRangeShape(problems, lower, upper);
    // 下界 g-747 收口到 `0.3.0`；1.8.1 起为让当前 DSH 预发布（0.3.0-rc.4/rc.5）直接满足声明，下界改为
    // `0.3.0-0`（`>=0.3.0-0 <0.5.0-0`；0.2.x 支持放弃，不为保 0.2.x 硬堆分支）。仍是**硬钉**：
    // 放宽会重新把 0.2.x 线（含已删除的 `prepareContinuable` 能力名与嵌套 spec 分支）纳入声明范围；
    // 抬高到 `0.3.0` 则会排除本轮真机验证过的 0.3.0-rc.4/rc.5 预发布。
    if (compareSemver(lower, "0.3.0-0") !== 0) problems.push(`下界必须恰为 0.3.0-0（实得 ${lower}）⇒ 超出本轮声明的下限`);
    // 上界 g-747：由 `0.3.1-0` 抬到 `0.5.0-0`（覆盖 0.3.x 与 0.4.x 两线，负责人裁决 2026-12-25）。仍是**硬钉**：
    // 判定强度不降（不是跟随 manifest 推导，否则「自洽地改宽」就不会红）。
    // 为何不是 `<0.4.0`：`semver.satisfies("0.4.0-alpha.1", ">=0.3.0-0 <0.4.0", {includePrerelease:true})`
    // 返回 **true**（预发布先于同号正式版），会误放行未实测的 0.4.0 线 —— 看似收紧、实则放宽。
    // 为何不是 `<0.5.0`（**无 -0**）：includePrerelease 下 `0.5.0-alpha.1 < 0.5.0` 为 true ⇒ 会把未实测的
    // 0.5.0 预发布线误放行 —— 必须在预发布段之前截断，即 `<0.5.0-0`：0.5.0-0 是最小的 0.5.0 预发布。
    if (upper !== "0.5.0-0") problems.push(`上界必须为 0.5.0-0（未实测的 0.5.0 线含预发布必须排除），实得 ${upper}`);
    problems.push(...crossFileConsistency(enginesRange, lower, input.compatDoc, input.g624Doc));
    problems.push(...proseRangeConsistency(enginesRange, lower, [
      { name: "dsh-graph-host/README.md", text: input.hostReadme },
      { name: "README.md", text: input.rootReadme },
    ], input.sources));
  }
  problems.push(...retiredFindings(input.sources));
  if (input.hostReadme === null) {
    problems.push("缺少随包发布的 dsh-graph-host/README.md");
  } else if (!input.hostReadme.includes("host-compat-v0.25.0.md")) {
    problems.push("包内 README 必须指向迁移说明 docs/host-compat-v0.25.0.md（用户从旧宿主升级时找得到）");
  }
  if (input.compatDoc === null) {
    problems.push(`缺少迁移说明 ${COMPAT_DOC_REL}`);
  } else {
    for (const need of ["明确保留", "已知限制", "升级步骤", "低于下限时的诊断"]) {
      if (!input.compatDoc.includes(need)) problems.push(`迁移说明缺少「${need}」小节`);
    }
  }
  return problems;
}

function assertEqualRangeShape(problems: string[], lower: string, upper: string): void {
  for (const [label, value] of [["下界", lower], ["上界", upper]] as const) {
    if (!semverOf(value)) problems.push(`兼容范围${label}不是合法 semver：${value}`);
  }
}

/**
 * **跨文件一致性**（评审要求新增，防再次漂移）：同一事实「本版最低支持的 DSH」散落在三处，
 * 任一处单独漂移都会产生**同类缺陷**（例如 att-001 就是 manifest 写 rc.1、迁移文档同步写 rc.1、
 * 而代码已删了 rc.1 所需的嵌套 spec ⇒ 三处「自洽地错」，对外宣告了一个跑不起来的宿主）。
 *
 * 三处口径：
 *   ① `dsh-graph-host/package.json` 的 `engines.dsh` **下界**（真源，其余两处都向它对齐）；
 *   ② `docs/host-compat-v0.25.0.md` §1「最低 DSH」行声明的版本；
 *   ③ `core/tests/g624-activation-spec-compat.test.ts` 头注释里「宿主下限 = `>=<版本>`」的形态声明。
 * 任一与 ① 逐字（按版本号解析后恰好相等）不一致 ⇒ 判红并点名漂移的那一处。
 *
 * 为什么用「解析后相等」而不是裸字符串包含：②③ 是散文，版本号两侧有反引号/加粗/不同措辞，
 * 裸子串比较会把合法排版判红；只要**版本号本身**逐字相同即可。反过来，`0.2.2-rc.1` 与
 * `0.2.2-rc.5` 解析后不等 ⇒ 任何真实漂移都接得住（负向对照已钉住）。
 */
function crossFileConsistency(
  enginesRange: string,
  lower: string,
  compatDoc: string | null,
  g624Doc: string | null,
): string[] {
  const problems: string[] = [];
  // ② 迁移说明 §1「最低 DSH」行
  if (compatDoc === null) {
    problems.push(`跨文件一致性：缺少迁移说明 ${COMPAT_DOC_REL}，无法核对「最低 DSH」`);
  } else {
    const row = /^\|\s*最低 DSH\s*\|\s*[^|]*\|\s*([^|]*)\|/m.exec(compatDoc);
    const declared = row ? /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(row[1])?.[1] : undefined;
    if (!declared) {
      problems.push(`跨文件一致性：${COMPAT_DOC_REL} 缺少可解析的「最低 DSH」行（必须声明下界 ${lower}）`);
    } else if (declared !== lower) {
      problems.push(
        `跨文件一致性：迁移说明「最低 DSH」= ${declared}，但 engines.dsh 下界 = ${lower} ⇒ 两者必须逐字一致`,
      );
    }
  }
  // ③ g624 形态声明的宿主下限
  if (g624Doc === null) {
    problems.push(`跨文件一致性：缺少形态守卫 ${G624_SPEC_DOC_REL}，无法核对形态声明的下限`);
  } else {
    const m = /宿主下限\s*=\s*`>=([^`\s]+)`/.exec(g624Doc);
    if (!m) {
      problems.push(`跨文件一致性：${G624_SPEC_DOC_REL} 缺少「宿主下限 = \`>=<版本>\`」形态声明（须声明 ${lower}）`);
    } else if (m[1] !== lower) {
      problems.push(
        `跨文件一致性：形态守卫声明的宿主下限 = ${m[1]}，但 engines.dsh 下界 = ${lower} ⇒ 两者必须逐字一致`,
      );
    }
  }
  // ① 自上而下自洽：engines 范围串里必须真的含这个下界（防止解析与原始串脱节）
  if (!enginesRange.includes(lower)) {
    problems.push(`跨文件一致性：engines.dsh（${enginesRange}）不含解析出的下界 ${lower}`);
  }
  return problems;
}

/**
 * **散文口径一致性**（g-627 第三轮返工新增；B1/B2 复发的直接防线）。
 *
 * `crossFileConsistency` 只核「版本号」三处真源，覆盖不到**散文里对范围的断言**：att-002 的两个
 * 复发缺陷正是这一类 —— README 说「`0.1.x`、`0.2.0` 各版本本次未逐版验证 … 本版不做收窄或扩张」
 * （把已退出的旧线说成**仍在声明范围内**），以及 `index.js` 注释写「engines 下界维持 >=0.1.5-rc.2,
 * 不得抬高」（与真源相反的**指令性**口吻，写在产品源码里）。
 *
 * 判定口径是「**声明语境**」而不是「出现即红」——历史描述必须可留，故：
 *   A. README：同一条列表项里既出现**低于下界**的旧版本号、又出现「未逐版验证」这类**把它们算作
 *      声明范围**的措辞 ⇒ 红；若该条同时**明确**把它们标为不在支持范围（`已不在支持范围` /
 *      `不再支持` / no longer supported 等），则视为正确写法，放行。
 *   B. 源码注释：出现旧下界 `>=0.1.5-rc.2` 或 `不得抬高`/`维持` 一类**与当前下限相反的指令性**
 *      断言 ⇒ 红（正确写法是引用 manifest 的 engines 范围且说明「不改变下限」）。
 *   C. **按当前下界动态推导「低于下界的线」**（g-747 起；1.8.1 起下界为 `0.3.0-0`）：
 *      `0.2.x` 线整条线（`0.2.1` / `0.2.2-rc.5` / `0.2.3-alpha.3`）都成了「低于下界」，
 *      不能只盯 `0.1.x` / `0.2.0` / `0.2.1` 这几个写死的旧值；对 `0.2.2` / `0.2.3` 的旧范围声明
 *      同样要接住。写法 = 把 manifest 下界翻成比较元组，散文里的 `X.Y.Z[...]` 低于下界即入选。
 *   D. 历史描述可留的唯一形态：把旧版本号放在**显式标注为非当前**的句子里（本函数的负向对照里
 *      `历史描述（**已不在支持范围**…）` 即该形态）。
 */
function parseRangeBounds(enginesRange: string): { lower: string; upper: string } | null {
  const m = /^\s*>=\s*([^\s]+)\s+<\s*([^\s]+)\s*$/.exec(enginesRange ?? "");
  if (!m) return null;
  return { lower: m[1]!, upper: m[2]! };
}

/** 把 `x.y.z-pre` 归一成可比较元组。 */
function versionTuple(v: string): [number, number, number, string[]] {
  const [core, pre = ""] = v.split("-");
  const nums = core.split(".").map((n) => Number.parseInt(n, 10));
  while (nums.length < 3) nums.push(0);
  return [nums[0]!, nums[1]!, nums[2]!, pre ? pre.split(".") : []];
}

function compareTuples(a: [number, number, number, string[]], b: [number, number, number, string[]]): number {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  const ap = a[3], bp = b[3];
  if (ap.length === 0 && bp.length === 0) return 0;
  if (ap.length === 0) return 1; // 正式版高于同号预发布
  if (bp.length === 0) return -1;
  const n = Math.min(ap.length, bp.length);
  for (let i = 0; i < n; i += 1) {
    const x = ap[i]!, y = bp[i]!;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) { const d = Number(x) - Number(y); if (d !== 0) return d < 0 ? -1 : 1; continue; }
    if (xn !== yn) return xn ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (ap.length !== bp.length) return ap.length < bp.length ? -1 : 1;
  return 0;
}

/** 低于当前下界的版本号（散文里出现的版本引用）：动态从 manifest 下界推导，不写死旧线。 */
function belowFloorVersionRegex(enginesRange: string): RegExp | null {
  const bounds = parseRangeBounds(enginesRange);
  if (!bounds) return null;
  const floor = versionTuple(bounds.lower);
  // 匹配任何 semver 形态的版本引用；命中后由调用方用 compareTuples 判定是否低于下界。
  return /\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\b/g;
}

function versionsBelowFloor(text: string, enginesRange: string): string[] {
  const bounds = parseRangeBounds(enginesRange);
  if (!bounds) return [];
  const floor = versionTuple(bounds.lower);
  const re = belowFloorVersionRegex(enginesRange)!;
  const found: string[] = [];
  for (const m of text.matchAll(re)) {
    const v = m[0]!;
    // 需要小于下界（含预发布比较）；同时排除「下界自身的预发布同号族」被误当旧线
    // （下界为 `0.3.0-0` 时，`0.3.0-rc.4` 属当前线候选；0.2.x 线仍低于下界）。
    const t = versionTuple(v);
    const sameCore = t[0] === floor[0] && t[1] === floor[1] && t[2] === floor[2];
    if (sameCore) continue; // 同号核心段的预发布属于「当前线」的候选，不作为旧线
    if (compareTuples(t, floor) < 0) found.push(v);
  }
  return found;
}

function proseRangeConsistency(
  enginesRange: string,
  lower: string,
  readmes: Array<{ name: string; text: string | null }>,
  sources: Array<{ name: string; text: string }>,
): string[] {
  const problems: string[] = [];
  // 「把它们算作声明范围」的措辞：未逐版验证 / 声明的其余宿主版本 / 不做收窄或扩张
  const countsAsInScope = /未逐版验证|未逐版核实|声明的其余宿主版本|其余宿主版本|不做收窄或扩张|neither narrows nor widens|does neither/i;
  // 「明确排除」的措辞：写了就等于正确（不是把它们当成在范围内）。
  const explicitlyExcluded = /已不在支持范围|不再支持|不支持|已删除|低于宿主下限|低于下限|低于下界|no longer supported|not supported|below the (?:host )?(?:lower bound|floor)/i;

  for (const { name, text } of readmes) {
    if (text === null) {
      problems.push(`散文口径：缺少 ${name}，无法核对支持范围散文`);
      continue;
    }
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      const oldVersions = versionsBelowFloor(line, enginesRange);
      const hasOld = oldVersions.length > 0;
      if (!hasOld || !countsAsInScope.test(line)) return;
      if (explicitlyExcluded.test(line)) return;
      problems.push(
        `散文口径：${name}:${i + 1} 把低于下界 ${lower} 的旧宿主版本描述为声明范围内（「未逐版验证」一类，如 ${oldVersions.slice(0, 3).join("/")}）`
        + " ⇒ 必须改为「只在历史轮次实测；当前声明范围未逐版验证」或显式标注已不在支持范围",
      );
    });
  }

  // 「与当前下限相反的指令性注释」：旧下界串 + 不得抬高/维持 的口吻
  for (const src of sources) {
    const lines = src.text.split("\n");
    lines.forEach((line, i) => {
      // 「与 engines 下限相反的指令性断言」必须**同时**满足两点才判红，避免误伤与下限无关的
      // 普通散文（如「维持一条定时器」「准入错误维持 400」）：
      //   ① 出现**低于下界**的版本号（按当前下界动态判定，见 versionsBelowFloor），或
      //   ② 出现 `不得抬高` 这类**明说下限的升降**口吻（本身即指令性）。
      const hasOld = versionsBelowFloor(line, enginesRange).length > 0;
      const directive = /不得抬高/.test(line);
      const maintainTone = /维持/.test(line) && /engines|下界|下限/.test(line);
      if (!((directive || maintainTone) || (hasOld && /engines|下界|下限/.test(line)))) return;
      if (explicitlyExcluded.test(line)) return;
      problems.push(
        `散文口径：${src.name}:${i + 1} 出现与当前下限 ${lower} 相反的指令性断言（「不得抬高」/旧下界）`
        + " ⇒ 应改为「engines 下界 = " + lower + "（见 package.json）；特性探测仅用于缺能力时静默降级，不改变下限」",
      );
    });
  }
  return problems;
}

function readOrNull(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function clientSources(): Array<{ name: string; text: string }> {
  return readdirSync(CLIENT_DIR)
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({ name: `lib/client/${f}`, text: readFileSync(join(CLIENT_DIR, f), "utf8") }));
}

export function realInput() {
  return {
    manifest: JSON.parse(readFileSync(HOST_PKG, "utf8")),
    sources: [{ name: "index.js", text: readFileSync(HOST_SOURCE, "utf8") }, ...clientSources()],
    hostReadme: readOrNull(HOST_README),
    rootReadme: readOrNull(ROOT_README),
    compatDoc: readOrNull(join(repoRoot, COMPAT_DOC_REL)),
    g624Doc: readOrNull(join(repoRoot, G624_SPEC_DOC_REL)),
  };
}
