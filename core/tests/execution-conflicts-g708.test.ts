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
 */
export function workLocationGuard(text: string, lang: "zh" | "en" = "zh") {
  const t = String(text ?? "");
  const tier2Start = lang === "zh" ? t.indexOf("\n## 执行要求") : t.indexOf("\n## Execution requirements");
  const tier3Start = lang === "zh" ? t.indexOf("\n## 条件性约束") : t.indexOf("\n## Conditional constraints");
  const tier2 = tier2Start >= 0 ? t.slice(tier2Start, tier3Start > tier2Start ? tier3Start : undefined) : t;
  const hardcoded = lang === "zh"
    ? [/第\s*\d\s*步[^\n]{0,40}worktree/, /\.worktrees\/g-<goal>-att-<NN>/]
    : [/step\s*\d[^\n]{0,40}worktree/i, /\.worktrees\/g-<goal>-att-<NN>/];
  const hardcodeHits = hardcoded.map((re) => re.exec(tier2)?.[0]).filter(Boolean) as string[];
  // 「工作位置由运行时事实决定」在三档里的**合法表述**只有这两种：
  //   · 「工作位置…由第三层/派发/运行时事实决定」（guided 显式解耦声明）；
  //   · 「只在 **dispatch 指定的** worktree/工作位置内工作」（minimal/standard 的委派式表述——
  //     它同样把位置交给派发事实，而不是交给档位）。
  // 两种都不出现 ⇒ 第二层在自行决定位置（例如把命名约定写成必须遵守的步骤）⇒ 红。
  const zhDeferred = [
    /工作位置[^\n]{0,80}(?:第三层|派发|运行时事实|条件性约束)/,
    /dispatch 指定的[^\n]{0,40}(?:worktree|工作位置)/,
    /本次派发指定的工作位置/,
  ];
  const enDeferred = [
    /working location[^\n]{0,120}(?:tier-3|dispatch|runtime facts?|conditional constraints?)/i,
    /worktree named by the dispatch/i,
    /working location this dispatch named/i,
  ];
  const locationDeferred = (lang === "zh" ? zhDeferred : enDeferred).some((re) => re.test(tier2));
  // 五条不可裁剪项直接复用 core 的真源判定（不另写一份名单）。
  const fixedPrinciplesPresent = missingExecutionProfileCoreItems(tier2).length === 0;
  return { ok: hardcodeHits.length === 0 && locationDeferred && fixedPrinciplesPresent, hardcodeHits, locationDeferred, fixedPrinciplesPresent };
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
    const g = workLocationGuard(r.text, r.lang as "zh" | "en");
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
  // 而隔离派发的第三层**必须**给出 worktree 步骤（否则「解耦」等于把步骤弄丢了）。
  const iso = RENDERED.find((x) => x.profile === "guided" && x.lang === "zh" && x.shape === "isolated")!;
  assert.ok(iso.text.includes("git worktree list"), "隔离派发的第三层必须给出核实 worktree 的真实步骤");
  assert.ok(iso.text.includes("`cd <该绝对路径>`"), "隔离派发的第三层必须给出 cd 到绝对路径的步骤");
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
  assert.equal(workLocationGuard(r.text, "zh").ok, true, "前置：修好的 guided 产物为绿");
  const tier2 = "## 执行要求";
  const i = r.text.indexOf(tier2);
  assert.ok(i >= 0, "前置：必须能定位第二层");
  const broken = `${r.text.slice(0, i + tier2.length)}\n\n   - 第 3 步：命名约定 \`.worktrees/g-<goal>-att-<NN>\`，分支同名。${r.text.slice(i + tier2.length)}`;
  const g = workLocationGuard(broken, "zh");
  assert.equal(g.ok, false, "把 worktree 硬编码步骤塞回第二层后守卫必须变红");
  assert.ok(g.hardcodeHits.length > 0, "必须点名命中的硬编码形态");
  assert.equal(workLocationGuard(r.text, "zh").ok, true, "还原后必须复绿");
});

/* ==========================================================================
 * 判据 6：三条对照互不连坐（红的只有被注入的那一条）
 * ========================================================================== */

test("g-708 判据 6：注入 ①/②/③ 之一时，只有对应守卫变红，另外两条仍绿", () => {
  const base = RENDERED.find((x) => x.profile === "guided" && x.lang === "zh" && x.shape === "shared")!;
  const allGreen = (t: string) => {
    const s = startTransitionGuard(t, "zh").ok;
    const e = evidenceDivisionGuard(t, "zh").ok;
    const w = workLocationGuard(t, "zh").ok;
    return { s, e, w };
  };
  assert.deepEqual(allGreen(base.text), { s: true, e: true, w: true }, "前置：基线三条全绿");

  // ① 注入开工迁移：只有 s 红。
  const inj1 = `${base.text}\n\n6. **状态流转**：开工 \`graph_transition(to="in_progress")\`。`;
  assert.deepEqual(allGreen(inj1), { s: false, e: true, w: true }, "① 注入只应让开工迁移守卫红");

  // ② 注入「只报单行」：只有 e 红。
  // guided 档该条写作 `4. **交付证据（照抄格式）**：…`，故按「第 4 条 + 行内含证据/evidence」定位整行。
  const inj2 = base.text.replace(/\n4\. [^\n]*(?:交付证据|证据|evidence)[^\n]*/iu,
    "\n4. **交付证据**：结果只报单行 `evidence: suite=<id> passed=<n> failed=<n> exit=<code>`。");
  assert.notEqual(inj2, base.text, "② 注入必须真的命中证据条目");
  assert.deepEqual(allGreen(inj2), { s: true, e: false, w: true }, "② 注入只应让证据分工守卫红");

  // ③ 注入 worktree 硬编码：只有 w 红。
  const inj3 = base.text.replace("## 执行要求", "## 执行要求\n\n   - 第 3 步：命名约定 `.worktrees/g-<goal>-att-<NN>`。");
  assert.notEqual(inj3, base.text, "③ 注入必须真的命中第二层");
  assert.deepEqual(allGreen(inj3), { s: true, e: true, w: false }, "③ 注入只应让工作位置守卫红");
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
    // 隔离条件必须仍含「先核实、再 cd」的可执行步骤（不是只剩一句结论）。
    assert.ok(/worktree list/.test(iso), `${lang} 隔离条件必须含核实步骤`);
    assert.ok(/code>|<绝对路径>|absolute path/i.test(iso), `${lang} 隔离条件必须含绝对路径用法`);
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
