/**
 * g-692 att-003：**生产指令与解析统一** —— 「不要求手抄机器字段」在指令侧同样成立。
 *
 * ## 缺陷（负责人实测）
 *
 * `prompts/execution-profile-discipline.<lang>.md` 的三档（minimal / standard / guided）都要求
 * 「照抄 `evidence: … diff=… commit=…`」，并点名写进骨架的「测过什么」项。而
 * `prompts/attempt-report-skeleton.<lang>.md` 只有三段（结果 / 验证与未验证 / 风险与裁决），
 * **根本没有「测过什么」这一项**，且开篇明写机器事实「**不要**在报文里复述」。
 * ⇒ 生产指令自相矛盾，且与 v1.5.0 的核心主张（不要求手抄机器字段）直接冲突。
 *
 * ## 本套件断言什么
 *
 * ① 三档 × zh/en 都不再把 `diff=` / `commit=` / `baseline=` 写进**要求抄写**的证据格式；
 * ② 引用的骨架项名是三段真实项名之一（「验证与未验证」/「结果」/「风险与裁决」），不是「测过什么」；
 * ③ 有价值的部分仍在：跑过什么 / 结论 / **明确写出没验证的部分**（含宿主采不到的情形）；
 * ④ 「不要手抄」必须**明写**在同一行里——只删格式而不说「不要写」会让执行者继续猜。
 *
 * 负向对照：把旧措辞（`diff=… commit=…` + 「测过什么」）注入任一档 ⇒ 对应断言必须变红。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { EXECUTION_PROFILES, renderExecutionDiscipline } from "../ops.ts";

const repoRoot = join(import.meta.dirname, "../..");
const promptPath = (name: string) => join(repoRoot, "prompts", name);
const VARS = { goal: "g-692", attempt: "att-003" };
const LANGS = ["zh", "en"] as const;

/**
 * 骨架三段真实项名（唯一真源是 `core/domain/report.ts` 的常量；此处按字面引用，
 * 并有下面的「骨架资产必须含它们」用例保证字面与资产仍然一致）。
 */
const SKELETON_SECTION_NAMES = ["结果", "验证与未验证", "风险与裁决"] as const;

/** 旧措辞的三种形态（逐字取自修复前的资产，不另造样本）。 */
const OLD_WORDING_PROBES = [
  "diff=<files>f/+<a>/-<d> commit=<sha7>",
  "diff=… commit=…",
  "「测过什么」",
] as const;

/** 一档纪律正文里「要求手抄机器字段」的判定（返回命中的片段，空数组 ⇒ 干净）。 */
function handCopyHits(body: string): string[] {
  const hits: string[] = [];
  for (const line of String(body ?? "").split("\n")) {
    // 「照抄」是这一类要求的标志词：不要求手抄时不会出现它。
    if (/照抄|copy the format/i.test(line)) hits.push(`仍要求「照抄」格式：${line.slice(0, 60)}`);
    // 引用了不存在的骨架项
    if (/测过什么|\bwhat you tested\b/i.test(line)) hits.push(`引用了骨架不存在的项「测过什么」：${line.slice(0, 60)}`);
    // 旧格式串本体：`diff=<files>f/+<a>/-<d>`（要求抄写时才会出现的占位形态）。
    // ⚠️ 不能用裸 `diff=` 判：新正文里**禁令**那两处恰恰引用了这串写法（「不要写 `diff=… commit=…`」），
    //    用裸串判会把「明确禁止」误判成「仍在要求」——断言必须依赖被测语义，不能依赖字符串巧合。
    if (/diff=<?[a-z]*>?f?\/\+<?[a-z]*>?\/-/.test(line) || /diff=…/.test(line)) {
      // 同一条里若带否定词（不要 / 不得 / 禁），那是禁令引用，不是要求。
      const isProhibition = /不要|不得|禁止|never|do not|not /i.test(line);
      if (!isProhibition) hits.push(`证据格式仍含 diff=… 机器字段：${line.slice(0, 60)}`);
    }
  }
  return hits;
}

test("g-692 att-003 指令侧：三档 × zh/en 都不再要求手抄机器字段（diff=… commit=…）", () => {
  let checked = 0;
  for (const lang of LANGS) {
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, VARS, lang);
      assert.ok(body.trim().length > 0, `${lang}/${profile}：纪律正文不得为空`);
      assert.deepEqual(handCopyHits(body), [], `${lang}/${profile} 仍在要求手抄机器字段`);
      checked += 1;
    }
  }
  assert.equal(checked, LANGS.length * EXECUTION_PROFILES.length, "三档 × 双语必须逐档检查（不得空转）");
});

test("g-692 att-003 指令侧：证据行格式只剩测试侧记号，不再夹带基线/候选/变更规模", () => {
  for (const lang of LANGS) {
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, VARS, lang);
      // 测试证据行仍要被写明（「不要求手抄机器字段」≠「不要给测试证据」）
      assert.match(body, /evidence: suite=<id>/, `${lang}/${profile}：必须保留测试证据行格式`);
      // 达交付证据要求（不可裁剪项）的锚点仍在
      assert.ok(/交付证据|delivery evidence/i.test(body), `${lang}/${profile}：必须保留「交付证据」这一条`);
      // 防重复口径仍在，且**落点是骨架真实项名**（旧落点是「测过什么」——骨架里不存在的那一项）。
      // 三档英译各有一种句式，故判的是语义而不是某一句措辞：
      //   ① 有一个「不复述」的否定式承诺（不许把同一组数字在正文再写一遍）；
      //   ② 这个承诺指向骨架的某个真实段名。
      const noRestate = lang === "zh"
        ? /同一组数字[^。；]{0,12}不复述|只写一次/.test(body)
        : /(?:never restate|no restatement|state each number set once)/i.test(body);
      assert.ok(noRestate, `${lang}/${profile}：必须保留「同一组数字不复述」的承诺`);
      const pointsAtSection = lang === "zh"
        ? /「(?:验证与未验证|结果|风险与裁决)」/.test(body)
        : /\[(?:verified and not verified|result|risks and decisions)\]/i.test(body);
      assert.ok(pointsAtSection, `${lang}/${profile}：防重复口径必须指向骨架的真实项名（不得指向「测过什么」）`);
    }
  }
});

test("g-692 att-003 指令侧：引用的骨架项名是三段真实项名之一（不是「测过什么」）", () => {
  for (const lang of LANGS) {
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, VARS, lang);
      // 骨架项名的**英文形态**（真源是 `core/domain/report.ts` 的 REPORT_SECTION_TITLES_EN）。
      const EN_NAMES = ["Result", "Verified and not verified", "Risks and decisions"];
      const refs = lang === "zh"
        ? SKELETON_SECTION_NAMES.filter((n) => body.includes(`「${n}」`))
        : EN_NAMES.filter((n) => {
            const low = body.toLowerCase();
            return low.includes(n.toLowerCase());
          });
      assert.ok(refs.length > 0, `${lang}/${profile}：证据分工必须指向骨架的某个真实项名（实测中文引用 ${JSON.stringify(refs)}）`);
      assert.ok(!/测过什么|what you tested/i.test(body), `${lang}/${profile}：不得引用骨架里不存在的「测过什么」`);
    }
  }
});

test("g-692 att-003 指令侧：「不要手抄」必须明写在同一行（只删格式会让执行者继续猜）", () => {
  for (const lang of LANGS) {
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, VARS, lang);
      const evidenceLine = body.split("\n").find((l) => l.includes("evidence: suite=<id>"))!;
      assert.ok(evidenceLine, `${lang}/${profile}：必须能找到证据条目那一行`);
      const noHandCopy = lang === "zh"
        ? /不要手抄|不手抄/.test(evidenceLine)
        : /do not[\s\S]{0,40}copy|never copy machine facts/i.test(evidenceLine);
      assert.ok(noHandCopy, `${lang}/${profile}：证据条目必须明写「不要手抄机器字段」（实测：${evidenceLine.slice(0, 80)}）`);
    }
  }
});

test("g-692 att-003 指令侧：保留有价值的部分——跑过什么 / 结论 / 明确写出没验证的部分", () => {
  for (const lang of LANGS) {
    for (const profile of EXECUTION_PROFILES) {
      const body = renderExecutionDiscipline(profile, VARS, lang);
      // 宿主**采不到**的测试结果仍要人说明（负责人原话：宿主未采集的测试保留明确说明）
      const canary = lang === "zh"
        ? /采不到|宿主.{0,6}(?:采不到|cannot)|没验证|未验证/
        : /cannot[\s\S]{0,30}collect|not verified/i;
      assert.match(body, canary, `${lang}/${profile}：必须保留「宿主采不到的测试要明确说明」`);
      // 「验证与未验证」这一项本身必须被点名（跑过什么/结论/没验证什么都在这一项里）
      const named = lang === "zh" ? body.includes("「验证与未验证」") : body.includes("[verified and not verified]");
      assert.equal(named, true, `${lang}/${profile}：必须点名骨架项「验证与未验证」`);
    }
  }
});

test("g-692 att-003 指令侧：骨架资产确实只有三段（否则上面的「项名」断言失去意义）", () => {
  for (const lang of LANGS) {
    const skeleton = readFileSync(promptPath(`attempt-report-skeleton.${lang}.md`), "utf8");
    const names = lang === "zh" ? SKELETON_SECTION_NAMES : ["Result", "Verified and not verified", "Risks and decisions"];
    for (const name of names) {
      const present = lang === "zh" ? skeleton.includes(name) : skeleton.toLowerCase().includes(name.toLowerCase());
      assert.equal(present, true, `${lang} 骨架必须含三段之一：${name}`);
    }
    assert.ok(!/测过什么|what you tested/i.test(skeleton), `${lang} 骨架不含「测过什么」——它从来不是骨架的项`);
  }
});

test("g-692 att-003 指令侧 zh/en 四重对等（行数 / 标题数 / 占位符 / 技术记号）", () => {
  // prompt-i18n-parity 是全域守卫；这里是本资产的就近回归，改完立即红、不必等全量。
  for (const lang of LANGS) {
    assert.ok(readFileSync(promptPath(`execution-profile-discipline.${lang}.md`), "utf8").length > 0);
  }
  const zh = readFileSync(promptPath("execution-profile-discipline.zh.md"), "utf8");
  const en = readFileSync(promptPath("execution-profile-discipline.en.md"), "utf8");
  assert.equal(en.split("\n").length, zh.split("\n").length, "行数必须相等");
  assert.equal((en.match(/^#{1,6} /gm) ?? []).length, (zh.match(/^#{1,6} /gm) ?? []).length, "标题数必须相等");
  const holes = (t: string) => [...t.matchAll(/\{\{?([A-Za-z0-9_.-]+)\}?\}/g)].map((m) => m[1]).sort();
  assert.deepEqual(holes(en), holes(zh), "占位符多重集必须相等");
  const tokens = (t: string) =>
    [...t.matchAll(/(?:graph_[A-Za-z0-9_]+|@att\/[A-Za-z0-9_./<>-]+|worktree=false)/g)].map((m) => m[0]).sort();
  assert.deepEqual([...new Set(tokens(en))], [...new Set(tokens(zh))], "技术记号必须相等");
});

test("g-692 att-003 指令侧负向对照：注入旧措辞 ⇒ 对应断言必须变红", () => {
  const body = renderExecutionDiscipline("guided", VARS, "zh");
  assert.deepEqual(handCopyHits(body), [], "前置：当前 guided 正文是干净的");
  for (const probe of OLD_WORDING_PROBES) {
    const injected = `${body}\n4. **交付证据（照抄格式）**：每套件一行 \`evidence: suite=<id> passed=<n>\`，写进报文骨架的${probe === "「测过什么」" ? "「测过什么」项内" : ` \`evidence: … ${probe}\`，并写在骨架的「测过什么」项内`}。`;
    const hits = handCopyHits(injected);
    assert.ok(hits.length > 0, `注入旧措辞后必须判红（probe=${probe}）`);
    assert.notEqual(injected, body, "注入必须真的改动了正文");
  }
  // 还原后复绿（证明红的不是「任意注入」，而是这些具体形态）
  assert.deepEqual(handCopyHits(body), [], "还原后必须复绿");
});
