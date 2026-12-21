/**
 * g-686：判据纯净性——**判定一条质量判据是不是「产品行为断言」**。
 *
 * 背景（负责人 2026-12-16 发现）：主管写的判据里混入大量**流程要求**——门禁命令、越界禁令、
 * 通用纪律。实测最近 12 个目标的 96 条判据里流程性占 34.4%。危害是复核者把精力花在证明
 * 「我跑了 tsc」上，真正的业务判据被埋没，且判据膨胀后负责人一眼看不出这个 goal 要交付什么。
 *
 * 根因是**激励结构**（流程项 100% 能打勾 = 保底分），不是「写错了」。因此本模块**只做诊断、
 * 永不拒绝、永不阻断**：写入时给出软警告，让人当场看见；统计脚本用它做只读回收审计。
 * 不做硬拒绝——可被话术规避的检查器等同噪音。
 *
 * 判定原则（分析报告 §3.3，五条，全部可机械执行）：
 *   v1 **里程碑**：目标本身就是「让某个门禁/口径成立」时（发布准备、版本线建立、测试红线清理），
 *      该门禁的**结果**可作判据 ⇒ 整份判据集豁免门禁类警告。
 *   v2 **产物**：门禁**产出的东西**（`out/*.tgz`、`dist/LICENSE` 存在、`SHA256SUMS.txt` 内容）算业务；
 *      门禁**通过与否**（`exit 0`）在非 v1 目标里不算。
 *   v3 **主语**：判据主语必须是可观察产物；以命令名/层级名开头 ⇒ 默认不是判据。
 *   v4 **可归因**：失败时应答动作决定类别——修实现→判据；补跑→门禁；撤销越界→边界；返工→纪律。
 *   v5 **引用豁免**：引号/书名号内文本不参与判定；含元动作主语（分析/评估/给出方案/说明/调查/讨论）
 *      的条目，其被分析对象的关键词不构成命中。
 *
 * 保守原则（误伤控制）：只判定**高置信**形态（纯门禁 / 纯边界 / 纯纪律 / 层级词夹带）；
 * 混条（业务断言 + 流程要求挤在同一行）**不报警**，因为拆分建议容易误伤真业务判据。
 * 「判不清就不报」——漏报的代价远小于误伤。
 */

/** 污染类别：与目标描述的三类污染（门禁 / 边界 / 纪律）一一对应。 */
export type CriteriaImpurityKind = "gate" | "boundary" | "discipline";

/** 单条判据的纯净性问题。 */
export interface CriteriaImpurity {
  /** 该判据在输入数组里的 0-based 序号（与 criteriaItems 同源顺序）。 */
  index: number;
  /** 原生文本（已去掉 `N. ` 序号）。 */
  text: string;
  /** 类别。 */
  kind: CriteriaImpurityKind;
  /** 命中的规则 id（稳定、可用于守卫测试与统计口径）。 */
  rule: string;
  /** 一句话人话说明：为什么不是判据 + 该放哪。 */
  hint: string;
}

/** 引号/书名号配对（v5）：这些包裹内的文本不参与判定。
 *  **刻意不含反引号**：Markdown 反引号是**强调命令/路径/标识符**的语法，恰好标记的就是门禁命令
 *  （`bash scripts/build.sh`、`tsc --noEmit`）——剥掉它等于把最该检出的文本豁免掉。
 *  引号/书名号则用于**引用别人的话**（g-686·3 引用 g-684 被批判的原句），那才是 v5 要豁免的对象。 */
const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["「", "」"],
  ["『", "』"],
  ["“", "”"],
  ['"', '"'],
  ["（", "）"],
];

/** 剥掉引号/书名号内文本（v5 引用豁免）。未闭合的引号保守保留原文（宁可少剥）。 */
export function stripQuoted(text: string): string {
  let out = text;
  for (const [open, close] of QUOTE_PAIRS) {
    if (open === close) {
      // 成对出现的同形引号：只剥配对的部分；落单的保留。
      out = out.replace(new RegExp(`${escapeRe(open)}([^${escapeRe(open)}]*)${escapeRe(close)}`, "g"), (m) =>
        m.length > 2 ? `${open}${close}` : m,
      );
      continue;
    }
    out = out.replace(new RegExp(`${escapeRe(open)}[^${escapeRe(close)}]*${escapeRe(close)}`, "g"), `${open}${close}`);
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 去掉 `N. ` / `N、` / `- ` 等列表前缀与前后空白（criteriaItems 可能带序号）。 */
export function stripCriterionOrdinal(item: string): string {
  return String(item ?? "").replace(/^\s*(?:\d+\s*[.、)]\s*|[-*]\s+)/, "").trim();
}

/**
 * v5 元动作主语：条目在**讨论/生产**关于流程的文字（分析报告、给出方案、调查失败清单），
 * 此时流程关键词是被分析对象，不构成命中。
 */
const META_ACTION_RE =
  /(分析|评估|给出方案|给出.{0,6}方案|说明|调查|讨论|归类|统计|评审|报告|清单|枚举|指出|梳理)/;

/** 层级词（测试分层名）：v3 的主语禁令与 v2 的「层级词夹带」共用。 */
const TIER_WORD_RE = /\b(shakedown|integration|everything)\b/;

/** 命名的**具体用例**：出现 `xxx.test.ts` / `xxx.mut.ts` 才算「有可核对用例名的回归断言」。
 *  刻意**不收** `out/`、`.tgz`、`dist/LICENSE` 这类**门禁产物**——v2 规定「门禁产出的东西算业务」，
 *  但一条整句都在讲 `build.sh exit 0` 的条目里顺带提到 `dist/LICENSE 仍生成`，其主体仍是门禁。
 *  产物断言应当**另行独立成条**（那才是 v2 想要的形态）。 */
const CONCRETE_CASE_RE = /[A-Za-z0-9_*-]+\.(?:test|mut)\.ts/i;

/** v3 主语：整条是否**只有**命令/层级词而无可观察产物主体。 */
const GATE_SUBJECT_ONLY_RE =
  /^(?:构建|打包|类型检查|门禁|构建与门禁|构建\/打包)\b|^[\s`]*(?:bash|node|tsc|\.\/node_modules)/;

/** 门禁命令/层级/流程词（v3 主语禁令的核心词表）。 */
const GATE_COMMAND_RE =
  /(?:bash\s+scripts\/|scripts\/[A-Za-z0-9_-]+\.(?:sh|mjs)|build\.sh|tsc\s+--noEmit|node\s+--check|node\s+--test|run-tests\.mjs|test-tier\.mjs|pack-packages|dist-freshness|win-smoke-test|exit\s*0|--check\b|--static-only)/i;

/** 边界禁令开头（v4：应答是「撤销越界改动」）。只认**条目开头**，避免句中引用误伤。
 *  同时覆盖 `未改 main` / `main 未被改动` 这类**事后事实陈述**——它们与禁令同义（分析报告 G11/G12）。 */
const BOUNDARY_PREFIX_RE =
  /^(?:不越界|不许越界|禁止越界|不打\s*tag|不\s*push|不\s*npm\s+publish|不发布|不动|不改|不碰|不修改|不删除|不新增|不引入|不回头改|未改|未动|未碰|未修改|未越界|范围|边界|不做)/;

/** `main` 未被改动 / 未 bump 版本号 这类事后陈述式边界句（不在条目开头也要认）。 */
const BOUNDARY_STATEMENT_RE =
  /(?:main|master)\s*未被?(?:本|\S{0,8}?)?改动|(?:未改|未动|未\s*bump)\s*(?:`?main`?|\S{0,10}版本号)/;

/** 边界禁令里的对象词（用于确认「这条确实在讲范围」而非「不得顺手删掉断言」这类护栏句）。 */
const BOUNDARY_OBJECT_RE =
  /(main|master|分支|tag|push|publish|worktree|工作树|\.ts\b|\.js\b|core\/|prompts\/|scripts\/|视频|video\/|test_note|版本号|bump)/i;

/** 纪律关键词（v4：应答是「返工重做流程」）。与长期记忆 `mem-7c26bd89`/`mem-73f84ba7` 同源。 */
const DISCIPLINE_PREFIX_RE =
  /^(?:不伪绿|禁\s*pnpm|禁止.{0,4}pnpm|全程禁止.{0,4}pnpm|隔离|不改\s*test_note|不动\s*video|主树\s*(?:dist|git\s*status|mtime))/;

const DISCIPLINE_KEYWORD_RE =
  /(不伪绿|伪装成全绿|pnpm|test_note|主树\s*(?:dist|git\s*status|mtime)|mtime\s*不变)/i;

/**
 * v1 里程碑：目标本身就是「让门禁/口径成立」。
 *
 * 判定测试（分析报告 §3.3）：**若这个门禁永远绿，本目标是否就没有存在意义了？是 → 判据。**
 * 可机械近似：目标标题落在「发布准备、版本线建立、测试红线/失败清零、版本一致性修复、
 * README 校正」这几类里。命中的目标**豁免门禁类**警告——但**不豁免边界/纪律**：发布目标也不会
 * 因此允许动 main，也不会因此把「禁 pnpm」变成验收条件。
 *
 * 注意 `chore` 类型单独**不构成**里程碑（版本线建立、LICENSE/SECURITY 补齐都是 chore，
 * 但它们的「build 绿不绿」与交付物无关）——必须标题也命中里程碑词。
 */
/** 里程碑标题：**目标本身就是让一道门禁/口径成立**。
 *
 *  判定测试（分析报告 §3.3）：**若这个门禁永远绿，本目标是否就没有存在意义了？**
 *  - `v1.3.1 发布准备：版本号、CHANGELOG/README、构建与 tarball，交付 Windows 真机测试包`
 *    ⇒ 是：门禁全绿直接决定能否发布 ⇒ **里程碑**（g-684，负责人明确举例的合法判据）。
 *  - `GitHub 项目完整性：根 LICENSE、SECURITY.md、dependabot 配置`
 *    ⇒ 否：「LICENSE 存在」与 build 绿不绿无关 ⇒ **不是**里程碑（g-677）。
 *  - `产物 tarball 剥离与代码无关内容：README/INSTALL/平台状态移出包`
 *    ⇒ 否：交付物是包内容，不是「打包链通过」 ⇒ **不是**里程碑（g-685）。
 *
 *  机械近似：必须命中**里程碑动作前置词**（发布准备 / 版本线建立 / 版本一致性修复 / 测试红线清理），
 *  且标题里确有门禁/发布语义。`产物剥离`、`README 取包内`这类**内容型**标题不得豁免。 */
const MILESTONE_TITLE_RE =
  /(?:发布准备|release\s+prep|版本线建立|版本一致性|红线清理|红线清零|失败清零|全绿收口)/i;

/** 内容型/工具型标题（**不得**因含「打包」「README」等词被误判为里程碑）。 */
const CONTENT_TITLE_RE = /(?:剥离|移出包|包内\s*README|取包内|内容)/i;

/** v1 豁免：目标是否属于「里程碑型」（门禁结果本身是交付条件）。 */
export function isMilestoneGoal(title: string | null | undefined): boolean {
  if (!title) return false;
  // 内容型标题优先否决：`产物 tarball 剥离…README…` 虽含「README/打包」字样，交付物是包内容而非门禁。
  if (CONTENT_TITLE_RE.test(title)) return false;
  return MILESTONE_TITLE_RE.test(title);
}

/** 点名的具体用例/用例簇（`g671/g669/g667-note-revoke`、`g371-changelog-guard` 等）：
 *  出现即说明该条在断言**具体行为**，层级词只是顺带提到。 */
const NAMED_CASE_RE = /(?:^|[\s：:（(])(?:g\d{3,}[a-z0-9-]*|[a-z0-9-]*(?:test|guard)\.ts|\*[a-z0-9-]*-\*)/i;

/** 门禁**结果断言**：`通过` / `exit 0` / `未破` / `全绿` / `无 unregistered`。
 *  v3 主语原则要求「以命令名开头」，v2 要求「通过与否」才算门禁——两者合并成一条：
 *  条目既提到命令/脚本，**又**在断言它的执行结果，才是门禁条目。
 *  `pack-packages.mjs:540 的分支已删除`、`从 docs/... 取 README` 这类是**产物/代码断言**，不在此列。 */
const GATE_RESULT_RE = /(?:通过|exit\s*0|均\s*exit|全绿|未破|无\s*unregistered|fail=0|skipped=0|cancelled=0|todo=0)/i;

/** v3/v4：单条判据的判定。 */
function classifyOne(text: string): { kind: CriteriaImpurityKind; rule: string; hint: string } | null {
  const trimmed = text.trim();
  // v5：先剥**引号/书名号**内文本（引用别人的话不参与判定）；反引号**保留**（它是命令/路径强调）。
  const unquoted = stripQuoted(trimmed);
  const hasMetaAction = META_ACTION_RE.test(unquoted);

  // ---- 混条保守（形态 D）：同一条里**既有**可核对用例名、**又有**流程关键词 ⇒ 不判定。
  //      拆混条是作者的动作，机器只报高置信形态；漏报优于误伤。
  const hasConcreteCase = CONCRETE_CASE_RE.test(unquoted);

  // ---- 纯边界（形态 B）：条目开头就是禁令/事后陈述，且讲的是范围对象，且无元动作。
  const boundaryHead = BOUNDARY_PREFIX_RE.test(trimmed) || BOUNDARY_STATEMENT_RE.test(unquoted);
  if (boundaryHead && BOUNDARY_OBJECT_RE.test(unquoted) && !hasMetaAction && !hasConcreteCase) {
    return {
      kind: "boundary",
      rule: "pure_boundary",
      hint: "边界不是判据（越界是违规，处置是撤销改动而非「判据未达成」）——改登记到目标描述的「不做的」小节",
    };
  }

  // ---- 纯纪律（形态 C）：禁止 pnpm / 不伪绿 / 隔离 / 主树 mtime。
  if (DISCIPLINE_PREFIX_RE.test(trimmed) && !hasMetaAction && !hasConcreteCase) {
    return {
      kind: "discipline",
      rule: "pure_discipline",
      hint: "通用纪律不是判据（长期记忆与 AGENTS.md 已常设）——删掉即可，无需在判据里重复",
    };
  }

  // ---- 纯门禁（形态 A）：整条以命令/命令清单为主，且无具体用例名，且无元动作。
  if (GATE_COMMAND_RE.test(unquoted) && GATE_RESULT_RE.test(unquoted) && !hasConcreteCase && !hasMetaAction) {
    return {
      kind: "gate",
      rule: "gate_command",
      hint: "门禁本来就要跑，通过不是成就（失败才是事故）——移出判据；只有发布/版本线类目标的门禁结果才是判据（v1）",
    };
  }

  // ---- 层级词夹带（形态 E）：不写命令，只写「shakedown 基线通过 / everything 全绿」。
  //      条目里已点名**具体用例**（`g667-*-revoke` 这类）则视为真回归断言，不报（分析报告 G6/G3 口径）。
  if (TIER_WORD_RE.test(unquoted) && !hasConcreteCase && !hasMetaAction && !NAMED_CASE_RE.test(unquoted)) {
    return {
      kind: "gate",
      rule: "tier_word",
      hint: "层级名不是验收口径（它描述「跑过哪一层」）——写成具体用例名，或移出判据",
    };
  }

  // ---- 兜底：纯纪律关键词且无具体用例名（`全程禁止运行 pnpm`、`主树 dist mtime 不变`）。
  if (DISCIPLINE_KEYWORD_RE.test(unquoted) && !hasMetaAction && !hasConcreteCase) {
    return {
      kind: "discipline",
      rule: "discipline_keyword",
      hint: "通用纪律不是判据——已在 AGENTS.md §3 与长期记忆里常设",
    };
  }

  return null;
}

/**
 * 判定一组判据的纯净性问题（**纯函数、零 IO、永不抛错**）。
 *
 * @param criteria 判据原文（可带 `N. ` 序号；内部会剥掉）。
 * @param opts.milestone 目标是否为里程碑型（v1 豁免）：true 时跳过**门禁类**判定。
 * @returns 问题列表（按输入顺序）；空数组 = 未发现高置信流程性判据。
 */
export function checkCriteriaPurity(
  criteria: readonly string[],
  opts?: { milestone?: boolean },
): CriteriaImpurity[] {
  const milestone = opts?.milestone === true;
  const out: CriteriaImpurity[] = [];
  criteria.forEach((raw, index) => {
    const text = stripCriterionOrdinal(raw);
    if (!text) return;
    const verdict = classifyOne(text);
    if (!verdict) return;
    // v1：里程碑目标免除门禁类警告（门禁结果本身就是交付条件）；边界/纪律照常提示。
    if (milestone && verdict.kind === "gate") return;
    out.push({ index, text, kind: verdict.kind, rule: verdict.rule, hint: verdict.hint });
  });
  return out;
}

/** 一句话概要（给工具返回值与事件 details 用）：`流程性判据 3/6 条（门禁 1 / 边界 1 / 纪律 1）`。 */
export function summarizeImpurities(
  total: number,
  impurities: readonly CriteriaImpurity[],
): string {
  if (total <= 0) return "判据 0 条";
  if (impurities.length === 0) return `判据 ${total} 条，未发现流程性污染`;
  const count = (kind: CriteriaImpurityKind) => impurities.filter((i) => i.kind === kind).length;
  return `判据 ${total} 条，其中流程性 ${impurities.length} 条（门禁 ${count("gate")} / 边界 ${count("boundary")} / 纪律 ${count("discipline")}）`;
}

/** 给人类看的多行提示（工具返回值 warnings 之外的可读补充；不上报时为空串）。 */
export function formatImpurityHint(impurities: readonly CriteriaImpurity[]): string {
  if (impurities.length === 0) return "";
  return impurities
    .map((i) => `- 第 ${i.index + 1} 条（${i.kind}/${i.rule}）：${i.hint}`)
    .join("\n");
}
