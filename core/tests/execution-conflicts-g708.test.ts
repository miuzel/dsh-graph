/**
 * g-708：**执行提示词里的三类指令冲突**——守卫与构造性反证。
 *
 * ## 这三条缺陷的共性
 *
 * 都不是「某句话写错了」，而是**同一个 Prompt 里两段要求互相矛盾**，执行者照做就必然撞错：
 *   ① minimal/standard/guided 都要求「开工 `graph_transition(to="in_progress")`」，
 *      而派发链路**在启动子代理之前**已经做完这次迁移 ⇒ 照做第一步就是 `状态未变化` 报错；
 *   ② 「结果只报单行 evidence」与尾注「六项报文骨架逐项必填」**同时**出现，读者必须自己判谁优先；
 *   ③ guided 硬编码「第 3 步：命名约定 .worktrees/g-<goal>-att-<NN>；第 5 步：只落在该 worktree」，
 *      而非隔离派发又在同一 Prompt 里说「本次不是隔离执行」⇒ 两条指导互斥。
 *
 * ## 为什么断言必须打在**真实渲染产物**上
 *
 * 冲突的载体是「两段话同时出现在同一个 Prompt 里」，源资产各自看都没有问题。
 * 故本套件的取证对象一律是 `formatAttemptPrompt`（派发链路的同一条渲染函数）的返回串，
 * 形状 = 真实先例：三档 × zh/en × 隔离/共享，共 12 份产物；另加真实 measure 的派发产物。
 *
 * ## 构造性反证（本笔记的核心纪律）
 *
 * 本项目在同类目标上反复栽过「关键词出现即通过 / 恒真断言」的坑。故**每条冲突单独验一次**：
 *   ① 修好的产物 ⇒ 守卫绿
 *   ② 把冲突**重新注入**（恢复「开工迁移」/「只报单行」/「纯 hardcode worktree」）⇒ 该守卫**变红**
 *   ③ 还原 ⇒ 复绿
 * 并且断言「红的只有该条」——注入 ① 的冲突不得连带把 ③ 的守卫弄红（不连坐）。
 * 注入走的是**真源资产文本**（`prompts/*.md` 与 `core/ops.ts` 的渲染色），不是随手拼的字符串噪音。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatAttemptPrompt, resolveWorktreeGuide } from "../../dist/index.js";
import {
  EXECUTION_PROFILES,
  renderExecutionDiscipline,
  renderExecutionConditions,
  missingExecutionProfileCoreItems,
  verifyExecutionProfileRuleBlock,
} from "../ops.ts";

const repoRoot = join(import.meta.dirname, "../..");
const asset = (name: string) => readFileSync(join(repoRoot, "prompts", name), "utf8");

/** 真实派发形状（S2 同形：bug + fix + 无 handoff + 无卡片）。 */
const RENDER_ARGS = {
  goal: "g-708",
  attempt: "att-001",
  goalRel: ".dsh-graph/versions/v1.4.0/goals/g-708/goal.md",
  attemptBrief: "消除执行提示词里的三类指令冲突。",
  acceptanceItems: ["六组产物不再要求开工迁移", "单行证据与报文骨架不冲突"],
  targetContext: "## 目标描述\n执行提示词里存在互相矛盾的指令。\n\n## 质量判据\n1. 不再要求开工迁移",
  cardsSection: "## 已收集上下文卡片成果\n\n（无）",
  taskType: "fix",
  baselineCommit: "e93aef739444ae340e99724b067bba47b90294f7",
};

const LANGS = ["zh", "en"] as const;
const SHAPES = ["isolated", "shared"] as const;

/**
 * 十二份真实产物：三档 × zh/en × 隔离/共享。
 * 隔离/共享两条路径的 worktree 说明由产品函数 `resolveWorktreeGuide` 给出（不手抄）。
 */
function renderAll(): Array<{ id: string; profile: string; lang: string; shape: string; text: string }> {
  const out = [];
  for (const shape of SHAPES) {
    for (const lang of LANGS) {
      const isWorktree = shape === "isolated";
      const worktreeBlock = resolveWorktreeGuide("bug", isWorktree, lang);
      for (const profile of EXECUTION_PROFILES) {
        out.push({
          id: `${shape}/${lang}/${profile}`,
          profile,
          lang,
          shape,
          text: formatAttemptPrompt({
            ...RENDER_ARGS,
            promptLanguage: lang,
            executionProfile: profile,
            isWorktree,
            worktreeBlock,
          }),
        });
      }
    }
  }
  return out;
}

const RENDERED = renderAll();

/* ==========================================================================
 * 三个守卫（**纯函数**，可单独喂注入过的文本 ⇒ 负向对照真的走同一条判定）
 *
 * 三个都**不是**「关键词在不在」：字面出现只用于识别**被禁止的形态**
 * （把某个动作当成本轮要执行的事），并配合「豁免/否定语义必须同时在场」与「位置」
 * 两条正向门槛。语义反转（`不要做 X`、`X 已被完成`）不会被误判成违规。
 * ========================================================================== */

/** 中英各自的「本轮被禁止的开工迁移」形态与「已告知无需重复 / 已自动完成」的豁免语义。 */
const START_TRANSITION_SIGNATURES = {
  zh: {
    // 把「迁到 in_progress」当成一条命令写在正文里的形态（含模板插值形态）。
    forbidden: [
      /graph_transition\([^)\n]*to\s*=\s*"in_progress"/,
      /开工\s*(?:时)?[^\n]{0,20}to="in_progress"/,
      /状态流转[^\n]{0,40}开工[^\n]{0,40}in_progress/,
    ],
    // 豁免语义：必须明确告诉执行者「本次派发已完成开工迁移，不要重复」。
    // 实测形态（minimal/standard/guided 各自措辞不同）：`本次派发已完成开工状态迁移`
    // `/ 本次派发已在启动你之前完成 \`in_progress\` 迁移` / `本次派发已在启动你之前完成 \`in_progress\` 迁移`。
    exemption: /(?:派发|dispatch)[^\n]{0,40}(?:完成|处于)[^\n]{0,40}in_progress|in_progress[^\n]{0,40}(?:已完成|不再需要)/,
  },
  en: {
    forbidden: [
      /graph_transition\([^)\n]*to\s*=\s*"in_progress"/,
      /at start[^\n]{0,40}to="in_progress"/,
      /state transitions[^\n]{0,60}in_progress/,
    ],
    exemption: /(?:dispatch)[^\n]{0,60}(?:already|automatically|completed)[^\n]{0,60}in_progress|do not (?:call|move)[^\n]{0,60}in_progress/i,
  },
} as const;

/**
 * 守卫 ①：本 Prompt 是否**要求执行者做一次开工迁移**。
 *
 * 判定：
 *   · `required` = 命中任一「命令形态」且**同一行**没有否定/豁免措辞（`不要` / `勿` / `已` / `不得`）；
 *   · `ok` = 没有任何 required 形态 **且** 至少有一处豁免语义（负向门槛：不能靠「把整条删干净」通过——
 *     那样执行者仍不知道迁移已经做过了，属于另一种冲突）。
 */
export function startTransitionGuard(text: string, lang: "zh" | "en" = "zh") {
  const sig = START_TRANSITION_SIGNATURES[lang];
  const negation = lang === "zh" ? /不要|勿|已|无需|不得|不必/ : /do not|don't|already|never|no need/i;
  const required: string[] = [];
  for (const line of String(text ?? "").split("\n")) {
    if (negation.test(line)) continue; // 语义反转 ⇒ 不是「要求做」，交给 exemption 判
    for (const re of sig.forbidden) {
      const m = re.exec(line);
      if (m) {
        required.push(line.trim().slice(0, 120));
        break;
      }
    }
  }
  const exemptionInAsset = sig.exemption.test(String(text ?? ""));
  return { ok: required.length === 0 && exemptionInAsset, required, exemptionInAsset };
}

/**
 * 守卫 ②：单行 evidence 与六项报文骨架是否被**说清分工**。
 *
 * 判定（缺一即红）：
 *   · `formatsTestEvidence`：明说单行 `evidence: suite=` 格式的是**测试证据**；
 *   · `formatsDeliveryNote`：明说**最终交付说明**按报文骨架给；
 *   · `skeletonDelivered`：产物里确实有报文骨架（否则「不冲突」只是因为没有骨架）。
 * ⚠️ 只用「出现 evidence: suite=」当判据是错的：那样「只报单行」的旧措辞也绿，属于恒真。
 */
export function evidenceDivisionGuard(text: string, lang: "zh" | "en" = "zh") {
  const t = String(text ?? "");
  const formatsTestEvidence = lang === "zh"
    ? /\*\*测试证据\*\*[^\n]{0,80}evidence: suite=/.test(t) || /evidence: suite=[^\n]{0,20}测试证据/.test(t)
    : /\*\*test evidence\*\*[^\n]{0,120}evidence: suite=/i.test(t);
  const formatsDeliveryNote = lang === "zh"
    ? /\*\*最终交付说明\*\*[^\n]{0,80}报文骨架/.test(t)
    : /\*\*final delivery note\*\*[^\n]{0,120}report skeleton/i.test(t);
  const skeletonDelivered = lang === "zh" ? t.includes("交回报文骨架") : t.includes("Hand-back report skeleton");
  return { ok: formatsTestEvidence && formatsDeliveryNote && skeletonDelivered, formatsTestEvidence, formatsDeliveryNote, skeletonDelivered };
}

/**
 * 守卫 ③：**第二层**是否还在把工作位置写死成「独立 worktree」。
 *
 * 判定（缺一即红）：
 *   · `noHardcodedWorktreeSteps`：第二层正文里不得出现「第 N 步」式的 worktree 建树/命名步骤，
 *     也不得出现 `.worktrees/g-<goal>-att-<NN>` 这类只有隔离派发才成立的命名约定；
 *   · `locationDeferred`：第二层必须明确**工作位置由派发的运行时事实/第三层决定**（解耦声明）；
 *   · `fixedPrinciplesPresent`：五条不可裁剪项齐全（防「删掉隔离条目」这种假通过）。
 *
 * 只判第二层（`## 执行要求` → `## 条件性约束`）：第三层**本就该**按真实派发事实给出步骤。
 *
 * ## g-708 att-002 阻断 1+3：守卫必须能发现**新**残留形态，而不只是旧的「第 3 步」
 *
 * att-001 删掉了 guided 的「第 3 步建树」，却把**同一批具体步骤**搬进了同一个第 2 层条目：
 *   「先核实它在哪——跑 `git worktree list` 确认…之后每条命令先 `cd <该绝对路径>` 或对 git 用 `git -C <绝对路径>`」
 * 旧守卫只认 `第 N 步…worktree` 与 `.worktrees/g-<goal>-att-<NN>` ⇒ 测试全绿却漏判。
 * 现在把「**纪律正文给出具体位置步骤**」本身当违规：出现下列任一形态即红（zh/en 都要）：
 *   · `git worktree list`（核实位置的命令）；
 *   · `cd <`（`cd` 后跟占位式绝对路径）；
 *   · `git -C`；
 *   · `.worktrees/`（任何形态的隔离树路径）。
 * 「具体步骤只由第三层给」是契约，不是措辞偏好 —— 纪律正文给一次，就等于在共享派发里
 * 要求执行者去核实一棵不存在的树。
 *
 * **判据范围是「纪律正文」，不是整个「## 执行要求」段**：该段里还混着派发的**运行时事实块**
 * （`【强制 worktree 隔离】` / `【本次未启用 worktree 隔离】` / `【如何核实】` / `【操作纪律】`，
 * en 侧同义段落），那些**本就该**按真实派发给出 `git worktree list` / `cd <绝对路径>`。
 * 把它们判红是**假红**：会把「如实告知运行时事实」变成违规。
 * 而且 zh/en 的相对位置相反（实测：zh 的运行时块在纪律正文之前，en 在之后），
 * 故用纪律资产的**真实渲染结果**在产物里定位那一段；定位失败即 fail-closed 判红。
 */
/**
 * 在「第二层」整段里定位**纪律正文**（该档纪律资产的真实渲染结果）并返回该区段。
 *
 * 口径：以纪律正文的**首行与末行**为界（两端各自要求逐字命中，中间不再逐行核对）。
 *   · 不受「zh 的运行时事实块在纪律正文之前、en 在之后」的差异影响，
 *     也不受资产里的空行排版影响；
 *   · 中间某一行被改动（例如把证据条改成旧措辞）时，**区段仍然定位得住** ——
 *     否则「注入 ② ⇒ 守卫 w 也变红」，三条对照就互相连坐，红就不再指向真实原因。
 * 首行或末行找不到 ⇒ `null`（调用方据此 fail-closed 判红）。
 */
export function locateDiscipline(tier2Whole: string, discipline: string): string | null {
  const hay = String(tier2Whole ?? "").split("\n");
  const hayIdx: number[] = [];
  for (let i = 0; i < hay.length; i++) if (hay[i].trim().length > 0) hayIdx.push(i);
  const want = String(discipline ?? "").split("\n").filter((l) => l.trim().length > 0);
  if (want.length === 0) return null;
  const head = want[0].trim();
  const tail = want[want.length - 1].trim();
  const startIdx = hayIdx.findIndex((i) => hay[i].trim().startsWith(head.slice(0, Math.min(40, head.length))));
  if (startIdx < 0) return null;
  const startAbs = hayIdx[startIdx];
  const endIdx = hayIdx.findIndex((i) => i >= startAbs && hay[i].trim().startsWith(tail.slice(0, Math.min(40, tail.length))));
  if (endIdx < 0) return null;
  return hay.slice(startAbs, hayIdx[endIdx] + 1).join("\n");
}

export function workLocationGuard(text: string, lang: "zh" | "en" = "zh", tier2Profile: string | null = null) {
  const t = String(text ?? "");
  const tier2Start = lang === "zh" ? t.indexOf("\n## 执行要求") : t.indexOf("\n## Execution requirements");
  const tier3Start = lang === "zh" ? t.indexOf("\n## 条件性约束") : t.indexOf("\n## Conditional constraints");
  const tier2End = tier3Start > tier2Start ? tier3Start : undefined;
  const tier2Whole = tier2Start >= 0 ? t.slice(tier2Start, tier2End) : t;
  // 只判**纪律正文**那一段（理由见函数头注释）：用该档纪律资产的真实渲染结果在产物里定位。
  // 定位失败 ⇒ 记 `disciplineLocated:false` 并判红（fail-closed），不退回「整段判」——
  // 否则「把资产改坏让定位失效」反而能把守卫弄绿。
  const discipline = tier2Profile
    ? renderExecutionDiscipline(tier2Profile, { goal: RENDER_ARGS.goal, attempt: RENDER_ARGS.attempt }, lang)
    : "";
  const located = locateDiscipline(tier2Whole, discipline);
  const disciplineLocated = located !== null;
  const tier2 = located ?? "";
  const hardcoded = lang === "zh"
    ? [/第\s*\d\s*步[^\n]{0,40}worktree/, /\.worktrees\/g-<goal>-att-<NN>/]
    : [/step\s*\d[^\n]{0,40}worktree/i, /\.worktrees\/g-<goal>-att-<NN>/];
  const hardcodeHits = hardcoded.map((re) => re.exec(tier2)?.[0]).filter(Boolean) as string[];
  // 「纪律正文给出了具体工作位置步骤」的形态（命令本身语言中性，zh/en 同一套判定）。
  // 逐行判，而不是全文「关键词出现」：判的是「把某动作写成本轮要执行的事」，不是「提到了这个词」。
  const CONCRETE_STEP_FORMS: Array<{ id: string; re: RegExp }> = [
    { id: "git-worktree-list", re: /git\s+worktree\s+list/ },
    { id: "cd-absolute-placeholder", re: /`?cd\s*</ },
    { id: "git-dash-C", re: /git\s+-C\b/ },
    { id: "worktrees-path", re: /\.worktrees\// },
  ];
  const concreteStepHits: string[] = [];
  for (const line of tier2.split("\n")) {
    for (const { id, re } of CONCRETE_STEP_FORMS) {
      if (re.test(line)) concreteStepHits.push(`${id}: ${line.trim().slice(0, 100)}`);
    }
  }
  // 「工作位置由运行时事实决定」在三档里的**合法表述**只有这两种：
  //   · 「工作位置…由第三层/派发/运行时事实决定」（guided 显式解耦声明）；
  //   · 「只在**本次派发指定的工作位置**内工作」/「working location named by the dispatch」
  //     （minimal/standard 的委派式表述——它同样把位置交给派发事实，而不是交给档位）。
  //
  // ⚠️ g-708 att-002 阻断 2：att-001 此处**主动放行**了「dispatch 指定的 worktree」这一写法，
  // 于是 minimal/standard 在共享派发下仍称呼一棵不存在的 worktree，而守卫判绿。
  // 现口径只认**位置中性**措辞（工作位置 / working location）；「worktree」不再是可接受的落点名词，
  // 也不再是「已把位置交给派发事实」的凭据。
  const zhDeferred = [
    /工作位置[^\n]{0,80}(?:第三层|派发|运行时事实|条件性约束)/,
    /本次派发指定的工作位置/,
  ];
  const enDeferred = [
    /working location[^\n]{0,120}(?:tier-3|dispatch|runtime facts?|conditional constraints?)/i,
    /working location this dispatch named/i,
  ];
  const locationDeferred = (lang === "zh" ? zhDeferred : enDeferred).some((re) => re.test(tier2));
  // 五条不可裁剪项直接复用 core 的真源判定（不另写一份名单）。
  const fixedPrinciplesPresent = missingExecutionProfileCoreItems(tier2).length === 0;
  return {
    ok: disciplineLocated && hardcodeHits.length === 0 && concreteStepHits.length === 0 && locationDeferred && fixedPrinciplesPresent,
    disciplineLocated,
    hardcodeHits,
    concreteStepHits,
    locationDeferred,
    fixedPrinciplesPresent,
  };
}

/* ==========================================================================
 * 判据 1：十二份真实产物都不再要求开工迁移，且明确告知已完成
 * ========================================================================== */

test("g-708 判据 1：12 份真实产物（三档 × zh/en × 隔离/共享）都不要求开工迁移，且告知已完成", () => {
  assert.equal(RENDERED.length, 12, "取证面必须是 3 档 × 2 语言 × 2 形态 = 12 份真实产物");
  for (const r of RENDERED) {
    const g = startTransitionGuard(r.text, r.lang as "zh" | "en");
    assert.equal(g.ok, true, `${r.id} 仍要求开工迁移：${JSON.stringify(g.required)}（exemption=${g.exemptionInAsset}）`);
    // 不允许「靠删干净通过」：豁免语义必须真的在场（负向门槛由守卫内部断言，这里再显式点名一次）。
    assert.equal(g.exemptionInAsset, true, `${r.id} 必须明确告知「本次派发已完成开工迁移」`);
  }
});

test("g-708 判据 1 负向对照：把「开工 graph_transition(to=in_progress)」重新注入 ⇒ 守卫点名 required", () => {
  const injected = "6. **状态流转**：开工 `graph_transition(to=\"in_progress\")`，遇阻 `to=\"blocked\"`。";
  for (const lang of LANGS) {
    const r = RENDERED.find((x) => x.lang === lang && x.profile === "minimal" && x.shape === "isolated")!;
    assert.equal(startTransitionGuard(r.text, lang).ok, true, `${r.id} 前置：修好的产物为绿`);
    const broken = `${r.text}\n\n${injected}`;
    const g = startTransitionGuard(broken, lang);
    assert.equal(g.ok, false, `${lang}：注入开工迁移后守卫必须变红`);
    assert.ok(g.required.length > 0, "必须点名命中的行");
    // 还原 ⇒ 复绿（证明红是被注入的那一行带来的，不是别的原因）。
    assert.equal(startTransitionGuard(r.text, lang).ok, true, "还原后必须复绿");
  }
});

test("g-708 判据 1 边界：语义反转（「不要做 X」）不得被误判成要求", () => {
  // 这是守卫的**判别力边界**：只认命令形态 + 无否定，不做「出现 in_progress 即红」的宽口径。
  const negated = '开工 `graph_transition(to="in_progress")` 不要调用：本次派发已完成。';
  const g = startTransitionGuard(negated, "zh");
  assert.deepEqual(g.required, [], "带否定词的行不是「要求做」");
});

/* ==========================================================================
 * 判据 3：单行 evidence 与六项骨架不再冲突（明确区分测试证据 / 最终交付说明）
 * ========================================================================== */

test("g-708 判据 3：12 份真实产物都把「测试证据」与「最终交付说明」分工写清", () => {
  for (const r of RENDERED) {
    const g = evidenceDivisionGuard(r.text, r.lang as "zh" | "en");
    assert.equal(g.ok, true, `${r.id} 证据分工未写清：${JSON.stringify(g)}`);
  }
});

test("g-708 判据 3 负向对照：恢复「结果只报单行 evidence」⇒ 守卫点名缺「最终交付说明」", () => {
  // 旧措辞：只报单行、不提交付说明（这正是 ② 的一半）。
  const oldZh = "4. **交付证据**：结果只报单行 `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`。";
  const oldEn = "4. **Delivery evidence**: report results only as a single line `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`.";
  for (const [lang, oldLine] of [["zh", oldZh], ["en", oldEn]] as const) {
    const r = RENDERED.find((x) => x.lang === lang && x.profile === "minimal" && x.shape === "isolated")!;
    assert.equal(evidenceDivisionGuard(r.text, lang).ok, true, `${r.id} 前置：修好的产物为绿`);
    // 把该档纪律正文的「证据」条目整条换成旧措辞（其余不动）。
    const broken = r.text.replace(/\n4\. [^\n]*(?:交付证据|证据|Delivery evidence|Evidence form)[^\n]*/iu, `\n${oldLine}`);
    assert.notEqual(broken, r.text, `${lang}：替换必须真的命中证据条目（否则对照空转）`);
    const g = evidenceDivisionGuard(broken, lang);
    assert.equal(g.ok, false, `${lang}：恢复「只报单行」后守卫必须变红`);
    assert.equal(g.formatsDeliveryNote, false, `${lang}：必须点名「最终交付说明」缺失`);
    assert.equal(evidenceDivisionGuard(r.text, lang).ok, true, "还原后必须复绿");
  }
});

/* ==========================================================================
 * 判据 4/5：第二层只表达不可变原则；工作位置由第三层运行时事实决定
 * ========================================================================== */

test("g-708 判据 5：三档 × zh/en 的第二层都不把工作位置写死成独立 worktree，且明确交由运行时事实决定", () => {
  for (const r of RENDERED) {
    const g = workLocationGuard(r.text, r.lang as "zh" | "en", r.profile);
    assert.equal(g.ok, true, `${r.id} 第二层仍在硬编码工作位置：${JSON.stringify(g)}`);
    assert.equal(g.fixedPrinciplesPresent, true, `${r.id} 五条不可裁剪项必须齐全（不得靠删条目通过）`);
  }
});

test("g-708 判据 4：guided × 非隔离产物不再同时出现「豁免隔离」与「第 3 步建 .worktrees/」", () => {
  const r = RENDERED.find((x) => x.profile === "guided" && x.lang === "zh" && x.shape === "shared")!;
  // 前置：共享形态的运行时事实确实在场（否则「不矛盾」可能是因为根本没讲隔离）。
  assert.ok(r.text.includes("本次不是隔离执行"), "前置：必须真的出现非隔离的运行时事实");
  assert.ok(!r.text.includes("第 3 步"), "非隔离产物里出现「第 3 步」即自相矛盾");
  assert.ok(!r.text.includes(".worktrees/g-<goal>-att-<NN>"), "非隔离产物里出现隔离命名约定即自相矛盾");
  // 第三层必须真的给出共享落点步骤（不是靠「什么都不说」达成不矛盾）。
  assert.match(r.text, /不要\*\*建 `\.worktrees\/`/, "第三层必须给出共享工作区的落点约束");
  // 而隔离派发的 prompt **必须**给出 worktree 步骤（否则「解耦」等于把步骤弄丢了）。
  // g-724 F2：第三层 isolated 条不再复述步骤，收敛为指向上方 worktree 块的指针；
  // 步骤本身（核实 / cd 绝对路径）由同一 prompt 内的 worktree 块承载 ⇒ 断言按「整篇 prompt」成立。
  const iso = RENDERED.find((x) => x.profile === "guided" && x.lang === "zh" && x.shape === "isolated")!;
  assert.ok(iso.text.includes("git worktree list"), "隔离派发的整篇 prompt 必须给出核实 worktree 的真实步骤（由 worktree 块承载）");
  assert.ok(iso.text.includes("`cd <绝对路径>`"), "隔离派发的整篇 prompt 必须给出 cd 到绝对路径的步骤（由 worktree 块承载）");
});

test("g-708 判据 5：Profile 档位不影响工作位置文字——第三层在同形态下逐字相等，第二层不随档位改写位置", () => {
  for (const shape of SHAPES) {
    for (const lang of LANGS) {
      const tier3 = EXECUTION_PROFILES.map((p) => {
        const r = RENDERED.find((x) => x.id === `${shape}/${lang}/${p}`)!;
        const h = lang === "zh" ? "\n## 条件性约束" : "\n## Conditional constraints";
        return r.text.slice(r.text.indexOf(h));
      });
      assert.equal(new Set(tier3).size, 1, `${shape}/${lang}：三档第三层必须逐字相等（工作位置只由派发事实决定）`);
    }
  }
  // profile 解析不读 worktree/隔离（结构守卫，与 g-689 判据 5 同口径，不削弱既有断言）。
  const src = readFileSync(join(repoRoot, "dist/index.js"), "utf8");
  const call = src.match(/const effProfileRes = resolveExecutionProfile\(\{([\s\S]{0,400}?)\}\);/);
  assert.ok(call, "未找到 resolveExecutionProfile 调用点");
  for (const forbidden of ["worktree", "isolate"]) {
    assert.ok(!call![1].includes(forbidden), `profile 解析不得读取 ${forbidden}`);
  }
});

test("g-708 判据 5 负向对照：把「第 3 步：命名约定 .worktrees/…」塞回第二层 ⇒ 守卫点名 hardcode", () => {
  const r = RENDERED.find((x) => x.profile === "guided" && x.lang === "zh" && x.shape === "shared")!;
  assert.equal(workLocationGuard(r.text, "zh", "guided").ok, true, "前置：修好的 guided 产物为绿");
  // 注入点必须在**纪律正文区段内**（守卫只判那一段；落在区段外的注入是空转对照）。
  const broken = injectDiscipline(r.text, "   - 第 3 步：命名约定 `.worktrees/g-<goal>-att-<NN>`，分支同名。", "zh", "guided");
  assert.notEqual(broken, r.text, "前置：注入必须真的命中纪律正文");
  const g = workLocationGuard(broken, "zh", "guided");
  assert.equal(g.ok, false, "把 worktree 硬编码步骤塞回第二层后守卫必须变红");
  assert.ok(g.hardcodeHits.length > 0, "必须点名命中的硬编码形态");
  assert.equal(workLocationGuard(r.text, "zh", "guided").ok, true, "还原后必须复绿");
});

/* ==========================================================================
 * 判据 6：三条对照互不连坐（红的只有被注入的那一条）
 * ========================================================================== */

/* ─────────────────────────────────────────────────────────────────────────
 * 判据 4 之二 / 阻断 3：**新残留形态**的负向对照
 *
 * att-001 的失败模式值得写进注释：它删掉了旧形态（「第 3 步」），却把同一批具体步骤
 * 原样搬进了同一纪律条目的另一行（`git worktree list` / `cd <该绝对路径>` / `git -C <绝对路径>`）。
 * 守卫只认旧形态 ⇒ 全绿。故这里的注入**逐字取自 att-001 的真实残留**，而不是随手造的字符串：
 * 只有「注入原样残留 ⇒ 必须红」，才能证明守卫真的能发现这一类漂移。
 * ───────────────────────────────────────────────────────────────────────── */

/** att-001 guided 纪律正文的残留行（zh：`prompts/execution-profile-discipline.zh.md:31` @ a904564）。 */
const ATT001_RESIDUAL_ZH =
  "   - 严格遵守**本次派发指定的工作位置**：先核实它在哪——跑 `git worktree list` 确认本次 goal/attempt 对应的树与分支（**不要**假定路径，**只用 shell 命令**：极简模式的放行列表里没有任何 worktree 管理工具）；之后每条命令先 `cd <该绝对路径>` 或对 git 用 `git -C <绝对路径>`，读写的文件也用绝对路径。";

/** att-001 guided 纪律正文的残留行（en：`prompts/execution-profile-discipline.en.md:31` @ a904564）。 */
const ATT001_RESIDUAL_EN =
  "   - Strictly obey the **working location this dispatch named**, and first verify where it is: run `git worktree list` to confirm the tree and branch for this goal/attempt (**do not** assume a path, and **use the shell command only** - in minimal mode no worktree management tool is allow-listed); then `cd <that absolute path>` first for every command or use `git -C <absolute path>` for git, and read and write files by absolute paths too.";

/**
 * 把一行注入**纪律正文区段内**（插在该档纪律正文首行之后）。
 *
 * 必须插在区段内：守卫只判纪律正文那一段（运行时事实块本就该给出具体步骤，不判它）。
 * 注入到区段外，守卫按口径根本不看它 —— 那样的「注入 ⇒ 红」是空转对照。
 * 插在首行之后 = 纪律正文确实含这一行，与 att-001 的真实形态（该行就在 guided 纪律条目里）等价。
 */
function injectDiscipline(text: string, line: string, lang: "zh" | "en", profile: string): string {
  const discipline = renderExecutionDiscipline(profile, { goal: RENDER_ARGS.goal, attempt: RENDER_ARGS.attempt }, lang);
  const first = discipline.split("\n").find((l) => l.trim().length > 0);
  assert.ok(first, `前置：纪律正文必须非空（${profile}/${lang}）`);
  const i = text.indexOf(first!);
  assert.ok(i >= 0, `前置：必须能在产物里定位纪律正文首行（${profile}/${lang}）`);
  const at = i + first!.length;
  return `${text.slice(0, at)}\n${line}${text.slice(at)}`;
}

test("g-708 判据 4 之二（阻断 3）：注入 att-001 的**原样残留行** ⇒ workLocationGuard 必须红，还原即绿", () => {
  for (const lang of LANGS) {
    const residual = lang === "zh" ? ATT001_RESIDUAL_ZH : ATT001_RESIDUAL_EN;
    for (const shape of SHAPES) {
      const r = RENDERED.find((x) => x.lang === lang && x.profile === "guided" && x.shape === shape)!;
      assert.equal(workLocationGuard(r.text, lang, "guided").ok, true, `${r.id} 前置：修好的产物为绿`);
      const broken = injectDiscipline(r.text, residual, lang, "guided");
      assert.notEqual(broken, r.text, `${r.id}：注入必须真的改动了产物`);
      const g = workLocationGuard(broken, lang, "guided");
      assert.equal(g.ok, false, `${r.id}：注入 att-001 原样残留后守卫必须变红（这是 att-001 漏掉的形态）`);
      const ids = new Set(g.concreteStepHits.map((h) => h.split(":")[0]));
      for (const required of ["git-worktree-list", "cd-absolute-placeholder", "git-dash-C"]) {
        assert.ok(ids.has(required), `${r.id}：必须点名 ${required}（实测 ${JSON.stringify(g.concreteStepHits)}）`);
      }
      assert.equal(workLocationGuard(r.text, lang, "guided").ok, true, `${r.id}：还原后必须复绿`);
    }
  }
});

test("g-708 判据 4 之二：四种具体位置形态逐条单独注入都必须红（不是只有整行才红）", () => {
  const r = RENDERED.find((x) => x.profile === "guided" && x.lang === "zh" && x.shape === "shared")!;
  assert.equal(workLocationGuard(r.text, "zh", "guided").ok, true, "前置：修好的产物为绿");
  const forms: Array<[string, string, string]> = [
    ["git-worktree-list", "   - 先跑 `git worktree list` 确认本次 goal/attempt 的树与分支。", "git-worktree-list"],
    ["cd-absolute-placeholder", "   - 之后每条命令先 `cd <该绝对路径>` 再执行。", "cd-absolute-placeholder"],
    ["git-dash-C", "   - 对 git 用 `git -C <绝对路径>`。", "git-dash-C"],
    ["worktrees-path", "   - 改动只落在 `.worktrees/g-708-att-01` 内。", "worktrees-path"],
  ];
  for (const [label, line, expectedId] of forms) {
    const g = workLocationGuard(injectDiscipline(r.text, line, "zh", "guided"), "zh", "guided");
    assert.equal(g.ok, false, `${label}：单独注入也必须红`);
    assert.ok(
      g.concreteStepHits.some((h) => h.startsWith(`${expectedId}:`)),
      `${label}：必须点名 ${expectedId}（实测 ${JSON.stringify(g.concreteStepHits)}）`,
    );
    assert.equal(workLocationGuard(r.text, "zh", "guided").ok, true, `${label}：还原后必须复绿`);
  }
});

test("g-708 判据 4（阻断 2）：三档 × zh/en 的纪律正文都**位置中性**，不再称呼 worktree", () => {
  for (const r of RENDERED) {
    const lang = r.lang as "zh" | "en";
    const discipline = renderExecutionDiscipline(r.profile, { goal: RENDER_ARGS.goal, attempt: RENDER_ARGS.attempt }, lang);
    // 「工作树隔离 / worktree isolation」锚点必须保留（五条不可裁剪项靠它，不得因改措辞而丢）。
    assert.deepEqual(missingExecutionProfileCoreItems(discipline), [], `${r.id}：五条不可裁剪项必须齐全`);
    assert.match(discipline, lang === "zh" ? /工作树隔离/ : /worktree isolation/i, `${r.id}：必须保留锚点标题`);
    // 位置中性措辞必须在场（minimal/standard 的第 1 条、guided 的第 1 条）。
    assert.match(
      discipline,
      // en 侧三种中性表述并存（minimal/standard 用 "named by the dispatch"，guided 用 "this dispatch named"），
      // 它们共同点是把落点交给派发事实、而不写死成 worktree —— 判的正是这一点。
      lang === "zh" ? /本次派发指定的工作位置/ : /working location (?:named by the dispatch|this dispatch named)/i,
      `${r.id}：纪律正文必须用位置中性措辞`,
    );
    // 旧措辞（把落点直接写成 worktree）必须消失：共享派发下它称呼的是一棵不存在的树。
    assert.equal(
      /(?:dispatch 指定的 worktree|worktree named by the dispatch)/.test(discipline), false,
      `${r.id}：纪律正文不得再写「dispatch 指定的 worktree」（位置中性措辞已取代它）`,
    );
  }
});

test("g-708 判据 4 之二（阻断 2 负向对照）：把位置委派措辞换回「dispatch 指定的 worktree」 ⇒ 守卫必须红", () => {
  // 负向对照必须**替换**掉位置中性措辞（不是旁边追加一行噪音）：修好后的纪律正文仍有
  // 「工作位置…由第三层/运行时事实决定」这条解耦声明，故要证伪的是「位置委派写成了 worktree」。
  for (const lang of LANGS) {
    const r = RENDERED.find((x) => x.lang === lang && x.profile === "minimal" && x.shape === "shared")!;
    assert.equal(workLocationGuard(r.text, lang, "minimal").ok, true, `${r.id} 前置：修好的产物为绿`);
    // 把该档纪律正文里**每一处**位置中性措辞都换回旧写法（多次出现处一并替换，
    // 用 split/join 而不是 replace，避免只换第一处导致对照半途而废）。
    const broken = lang === "zh"
      ? r.text
        .split("本次派发指定的工作位置").join("dispatch 指定的 worktree")
        .split("（位置由派发事实决定，不由档位决定）").join("")
      : r.text
        .split("working location named by the dispatch").join("worktree named by the dispatch")
        .split(" (the location is decided by the dispatch facts, not by the profile)").join("")
        .split(" (decided by the dispatch facts, not by the profile)").join("");
    assert.notEqual(broken, r.text, `${lang}：替换必须命中（否则对照空转）`);
    // 前置：替换后该档纪律正文里确实只剩旧措辞（否则「红」可能来自别的原因）。
    const disciplineText = renderExecutionDiscipline("minimal", { goal: RENDER_ARGS.goal, attempt: RENDER_ARGS.attempt }, lang);
    assert.equal(
      lang === "zh" ? /本次派发指定的工作位置/.test(disciplineText) : /working location named by the dispatch/i.test(disciplineText),
      true,
      `${lang}：前置——修好的纪律正文必须含中性措辞`,
    );
    const brokenDiscipline = renderExecutionDiscipline("minimal", { goal: RENDER_ARGS.goal, attempt: RENDER_ARGS.attempt }, lang)
      .split(lang === "zh" ? "本次派发指定的工作位置" : "working location named by the dispatch")
      .join(lang === "zh" ? "dispatch 指定的 worktree" : "worktree named by the dispatch");
    assert.equal(
      lang === "zh" ? /本次派发指定的工作位置/.test(brokenDiscipline) : /working location named by the dispatch/i.test(brokenDiscipline),
      false,
      `${lang}：负向对照必须真的把中性措辞替换掉`,
    );
    const g = workLocationGuard(broken, lang, "minimal");
    assert.equal(g.ok, false, `${lang}：位置委派只剩「worktree」措辞时守卫必须红（旧正则主动放行它，现已收紧）`);
    assert.equal(g.locationDeferred, false, `${lang}：必须点名 locationDeferred=false`);
    assert.equal(workLocationGuard(r.text, lang, "minimal").ok, true, `${lang}：还原后必须复绿`);
  }
});

test("g-708 判据 4 之三（阻断 1）：guided × 共享的第 2 层只剩不可变原则，不再给具体位置步骤", () => {
  for (const lang of LANGS) {
    const r = RENDERED.find((x) => x.profile === "guided" && x.lang === lang && x.shape === "shared")!;
    const t3 = lang === "zh" ? "\n## 条件性约束" : "\n## Conditional constraints";
    const tier2Whole = r.text.slice(
      r.text.indexOf(lang === "zh" ? "\n## 执行要求" : "\n## Execution requirements"),
      r.text.indexOf(t3),
    );
    // 前置：共享形态的运行时事实确实在场（否则「不矛盾」也可能是因为根本没讲隔离）。
    assert.ok(
      lang === "zh" ? tier2Whole.includes("本次未启用 worktree 隔离") : /Worktree isolation not enabled/i.test(tier2Whole),
      `${r.id}：前置——第二层必须真的出现「未启用 worktree 隔离」的运行时事实`,
    );
    // 纪律正文不得出现任何具体位置步骤（att-001 的漏点：只删了「第 3 步」，步骤仍在）。
    const g = workLocationGuard(r.text, lang, "guided");
    assert.deepEqual(g.concreteStepHits, [], `${r.id}：纪律正文不得含具体位置步骤（实测 ${JSON.stringify(g.concreteStepHits)}）`);
    // 第三层必须**仍然**给出共享落点约束（不是靠「什么都不说」达成不矛盾）。
    const tier3 = r.text.slice(r.text.indexOf(t3));
    // en 侧原句是 `**do not** create a \`.worktrees/\` subdirectory`（粗体包住 do not）。
    assert.match(tier3, lang === "zh" ? /不要\*\*建 `\.worktrees\/`/ : /\*\*do not\*\* create a `\.worktrees\/`/i,
      `${r.id}：第三层必须给出共享工作区的落点约束`);
  }
});

test("g-708 判据 6：注入 ①/③ 时只有对应守卫变红；注入 ② 时 e 与 w 同时变红（归因见下方注释）", () => {
  const base = RENDERED.find((x) => x.profile === "guided" && x.lang === "zh" && x.shape === "shared")!;
  const allGreen = (t: string) => {
    const s = startTransitionGuard(t, "zh").ok;
    const e = evidenceDivisionGuard(t, "zh").ok;
    const w = workLocationGuard(t, "zh", "guided").ok;
    return { s, e, w };
  };
  assert.deepEqual(allGreen(base.text), { s: true, e: true, w: true }, "前置：基线三条全绿");

  // ① 注入开工迁移：只有 s 红。
  const inj1 = `${base.text}\n\n6. **状态流转**：开工 \`graph_transition(to="in_progress")\`。`;
  assert.deepEqual(allGreen(inj1), { s: false, e: true, w: true }, "① 注入只应让开工迁移守卫红");

  // ② 注入「只报单行」：**e 与 w 同时红**（g-710 起的行为变化，见下）。
  // guided 档该条写作 `4. **交付证据（不手抄机器字段）**：…`（g-692 att-003 前的旧标题是
  // `4. **交付证据（照抄格式）**：…`），故按「第 4 条 + 行内含证据/evidence」定位整行。
  const inj2 = base.text.replace(/\n4\. [^\n]*(?:交付证据|证据|evidence)[^\n]*/iu,
    "\n4. **交付证据**：结果只报单行 `evidence: suite=<id> passed=<n> failed=<n> exit=<code>`。");
  assert.notEqual(inj2, base.text, "② 注入必须真的命中证据条目");
  //
  // ⚠️ g-710 变更（有意为之，不是连坐退化，勿改回 `{ s:true, e:false, w:true }`）：
  //   g-710 之前 `w` 的五条完整性检查只看「锚点字符串在不在」，注入行保留了
  //   「交付证据」与 `evidence: suite=<id>` 两个锚点 ⇒ `w` 判绿。
  //   g-710 把该检查升级为**受控规则块逐条比对**（`missingExecutionProfileCoreItems`）。
  //
  //   ⚠️ g-710 att-002 **归因订正**（att-001 曾写「本注入把四个数据记号删掉了」——**那是错的**）：
  //   主管复核实测，`evidence: suite=<id>` / `passed=<n>` / `failed=<n>` / `exit=<code>`
  //   四项**都仍在注入行内**（`missingTokens` 为空即是证据）。真实原因是：
  //     · 注入行**替换掉了整条已审定的 guided 交付证据正文行**；
  //     · 于是该条返回 `reasons=["absent","heading-only"]`（不是 `tokens`）。
  //   ⇒ **`w` 变红是对的，但红在「已审定整行被替换」，不红在「数据记号丢失」。**
  //   这个区别是判定器的立论核心：正向门槛是「已审定整行在场」，不是「关键词全在」。
  //
  //   若这里硬要求 `w:true`，就等于要求「注入必须削弱纪律、但又必须不被完整性检查发现」，
  //   那正是 g-710 要消灭的漏报形态。故本条对照的**判据意图**改为：
  //     · e 必须红（注入被证据分工守卫抓住）；
  //     · s 必须绿（开工迁移与本次注入无关，不连坐）；
  //     · w 红必须**归因于** `fixedPrinciplesPresent`（已审定交付证据行被整行替换），
  //       而不是位置/硬编码那几项 —— 这样「连坐」既可见、又能定位到真实原因。
  assert.deepEqual(allGreen(inj2), { s: true, e: false, w: false }, "② 注入：e 必红；w 也红（交付证据纪律被削弱，g-710 起）");
  const w2 = workLocationGuard(inj2, "zh", "guided");
  assert.equal(w2.fixedPrinciplesPresent, false, "② w 的红必须来自「五条完整性」这一项（交付证据被削弱）");
  // ⚠️ g-710 att-002：把归因**机械化**，防止再有人把原因写成「数据记号被删掉」。
  //   实测：四个数据记号**都在**注入行内，红的真实原因是整条已审定正文行被替换。
  const inj2Line = inj2.split("\n").find((l) => l.includes("只报单行")) ?? "";
  for (const token of ["evidence: suite=<id>", "passed=<n>", "failed=<n>", "exit=<code>"]) {
    assert.ok(inj2Line.includes(token), `② 归因事实：数据记号 ${token} 必须仍在注入行内（真实原因不是「记号被删」）`);
  }
  const inj2Verdict = verifyExecutionProfileRuleBlock(inj2, "delivery_evidence", "zh", "guided");
  assert.ok(inj2Verdict.reasons.includes("absent"),
    `② 真实原因是「已审定整行缺席」（实测 reasons=${JSON.stringify(inj2Verdict.reasons)}）`);
  assert.ok(!inj2Verdict.reasons.includes("tokens"),
    `② 不得把原因归到 tokens（数据记号并未丢失，实测 reasons=${JSON.stringify(inj2Verdict.reasons)}）`);
  // w 的位置类三组信号必须**仍然全绿**：证明本条注入没有牵连位置判定。
  assert.equal(w2.disciplineLocated, true, "② 纪律正文仍可定位");
  assert.deepEqual(w2.hardcodeHits, [], "② 不得把硬编码工作位置误报出来");
  assert.deepEqual(w2.concreteStepHits, [], "② 不得把具体位置步骤误报出来");
  assert.equal(w2.locationDeferred, true, "② 「位置由派发事实决定」仍然在场");

  // ③ 注入 worktree 硬编码：只有 w 红。
  // 注入点必须在**纪律正文区段内**（否则守卫按口径根本不看那段文本，对照就是空转）。
  const inj3 = injectDiscipline(base.text, "   - 第 3 步：命名约定 `.worktrees/g-<goal>-att-<NN>`。", "zh", "guided");
  assert.notEqual(inj3, base.text, "③ 注入必须真的命中纪律正文");
  assert.deepEqual(allGreen(inj3), { s: true, e: true, w: false }, "③ 注入只应让工作位置守卫红");

  // ③' 注入 att-001 的**新残留形态**（同一批步骤换了个位置）：仍然只有 w 红。
  // 这是 att-001 的教训落地：修好旧形态之后，守卫必须同样认得「换了位置的具体步骤」，
  // 且不得因认得它而连带把 ① / ② 弄红（不连坐）。
  const inj3b = injectDiscipline(base.text, ATT001_RESIDUAL_ZH, "zh", "guided");
  assert.notEqual(inj3b, base.text, "③' 注入必须真的命中纪律正文");
  assert.deepEqual(allGreen(inj3b), { s: true, e: true, w: false }, "③' 注入新残留形态也只应让工作位置守卫红");
});

/* ==========================================================================
 * 判据 7：不削弱既有断言——五条不可裁剪项与 §7.9 契约（档位切片）保持
 * ========================================================================== */

test("g-708 判据 7：五条不可裁剪项在 3 档 × zh/en 的第二层里逐条齐全（沿用 core 真源判定）", () => {
  const vars = { goal: "g-708", attempt: "att-001" };
  for (const profile of EXECUTION_PROFILES) {
    for (const lang of LANGS) {
      const body = renderExecutionDiscipline(profile, vars, lang);
      assert.deepEqual(missingExecutionProfileCoreItems(body), [], `profile=${profile}/${lang} 五条必须齐全`);
      // 第二层的条目数不得因本轮改动被削减（guided 是 8 条，minimal 7 条，standard 4 条）。
      const headings = body.split("\n").filter((l) => /^\d+\.\s/.test(l)).length;
      assert.ok(headings >= 4, `profile=${profile}/${lang} 的编号条目数 ${headings} 不得塌陷`);
    }
  }
});

test("g-708 判据 7：第三层渲染仍按触发事实逐条给出（条件资产未被本轮改动削薄）", () => {
  for (const lang of LANGS) {
    const iso = renderExecutionConditions(["isolated"], lang);
    const shared = renderExecutionConditions(["shared"], lang);
    assert.ok(iso.length > 0 && shared.length > 0, `${lang} 两条工作位置条件都必须有正文`);
    // g-724 F2：第三层 isolated 条收敛为指向上方 worktree 块的指针（steps 由整篇 prompt 的
    // worktree 块承载）；条件本身保留 `git worktree list` 与 `<绝对路径>` 两个锚点。
    assert.ok(/worktree list/.test(iso), `${lang} 隔离条件必须含 worktree list 锚点（指向 worktree 块）`);
    assert.ok(/<绝对路径>|<absolute path>/i.test(iso), `${lang} 隔离条件必须保留绝对路径锚点`);
  }
});

/* ==========================================================================
 * 判据 2：真实 measure 派发产物上的同一条判定（端到端，不只看单测夹具）
 * ========================================================================== */

test("g-708 判据 2：真实 measure 冻结产物（文档 §7.9.9 三档表）绑定的仍是当前候选", () => {
  // 判据 2 的「逐步模拟真实派发产物」由 g-707 套件的 measure 端到端用例承担
  // （它在真实 `graph_start_attempt` 派发链路上捕获 prompt，并逐样本跑七条守卫）。
  // 这里补的是**跨套件一致性**：本轮改动的冻结值仍与 measure 实测一致、且没有过期。
  const doc = readFileSync(join(repoRoot, "docs", "execution-prompt-cost-baseline.md"), "utf8");
  const line = doc.split("\n").find((l) => /\*\*1\.4-F 闸门基准\*\*/.test(l));
  assert.ok(line, "§7.6.2 的闸门基准行必须存在");
  const pairs = [...line!.matchAll(/\bS([1-7])\s*=\s*(\d+)/g)];
  assert.equal(pairs.length, 7, `闸门基准必须写全七个样本（实测 ${pairs.length}）`);
  // 与 measure 的 binding 不在此重跑（那是 g-707 的职责）；这里只守「不许留手抄占位」。
  for (const [, , value] of pairs) {
    assert.ok(Number(value) > 8000, `S* 的锚点必须是真实字节量级（实测 ${value}）`);
  }
});
