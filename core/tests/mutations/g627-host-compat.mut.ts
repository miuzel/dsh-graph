/**
 * core/tests/mutations/g627-host-compat.mut.ts —— g-627 **负向对照（测试有效性变异）**（一次性按需）。
 *
 * 【g-644 迁移】本用例原名 `core/tests/g627-host-compat-narrowing.test.ts` 的
 * 「g-627 负向对照：只改 peer / 只改 engines / 旧分支回潮 / 删迁移引用 必红；合法变更不误红」。
 * 分类：它验证 g-627 判据**有没有判别力**（改坏必红、合法变更不得误红），属测试有效性变异，
 * 移出日常层，按需运行：`node scripts/test-mutation.mjs g627-host-compat`。
 *
 * 覆盖不丢失：负向对照一支**整支**迁入（用例体、变异体、B1/B2 缺陷原文逐字保留），未删任何断言；
 * 日常层仍保留正向判据与 hermetic（见 `g627-host-compat-narrowing.test.ts`）。
 * 判据实现 import 自 `core/tests/fixtures/g627-host-compat-rules.ts` —— 与日常层同一份真源。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { narrowingProblems, realInput } from "../fixtures/g627-host-compat-rules.ts";

/** att-002 的缺陷原文（B1）：把已退出的 `0.2.x` 线说成仍在声明范围内，并称本版不收窄。 */
const B1_DEFECTIVE_ZH = "- **实测范围（如实）**：本节的鉴权行为只在 **DSH `0.2.2-rc.5`** 上实测（真实宿主 `BrowserAuth` + 真实 Token 交换 + 真实 HTTP）。`engines.dsh` 声明的其余宿主版本（含 `0.2.2-rc.5`、`0.2.3-alpha.3` 各版本）**本次未逐版验证**；若某宿主缺少公开 `admit`，按上表 HTTP 入口会 503，这一点**未经逐版核实**，因此不能把声明范围读成「当前 Web 鉴权结论」。兼容范围的取舍由维护者决定，本版不做收窄或扩张。";
const B2_DEFECTIVE_EN = "- **Verified scope, stated plainly**: the behaviour in this section was measured **only on DSH `0.2.2-rc.5`** (real host `BrowserAuth`, real token exchange, real HTTP). The other host versions declared in `engines.dsh` (including `0.2.2-rc.5` and the `0.2.3` line) were **not verified version by version** in this round. Widening or narrowing the range is the maintainer's call; this release does neither.";

test("g-627 负向对照：只改 peer / 只改 engines / 旧分支回潮 / 删迁移引用 必红；合法变更不误红", () => {
  const base = realInput();
  const expectRed = (mutate: (input: ReturnType<typeof realInput>) => void, needle: string, why: string) => {
    const copy = structuredClone(base);
    mutate(copy);
    const problems = narrowingProblems(copy);
    assert.ok(problems.some((p) => p.includes(needle)), `期望判红且点名「${needle}」（${why}），实得：${JSON.stringify(problems)}`);
  };

  // g-747 收口到 0.3.0；1.8.1 起下界改为 0.3.0-0 以覆盖当前 DSH 0.3.0 预发布（0.3.0-rc.4/rc.5），上界 0.5.0-0；0.2.x 线已放弃，0.5.0 整线排除。
  // 下面的变异体**只**保留各自要考的那一处缺陷，其余部分用真源当前上界填平，
  // 避免「上界写旧值」把用例变成另一种缺陷（那会让 ⑤ 之外的分支假红/假绿）。
  const UPPER = (base.manifest.engines!.dsh as string).split(" ")[1].replace(/^</, "");
  assert.equal(UPPER, "0.5.0-0", `变异基线的上界应为 0.5.0-0（实得 ${UPPER}）——若声明再次调整，需同步复核本套件`);
  assert.equal((base.manifest.engines!.dsh as string).split(" ")[0], ">=0.3.0-0",
    "变异基线的下界应为 >=0.3.0-0 —— 若声明再次调整，需同步复核本套件");

  // ① 只改 engines（peer 未同步）⇒ 真源不唯一
  expectRed((i) => { i.manifest.engines!.dsh = `>=0.2.2-rc.2 <${UPPER}`; }, "真源必须唯一", "只改 engines");
  // ② 只改 peer ⇒ 同上
  expectRed((i) => { i.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = `>=0.2.2-rc.2 <${UPPER}`; }, "真源必须唯一", "只改 peer");
  // ③ 下界退回旧值（放宽）⇒ 超出本轮下限
  expectRed((i) => {
    i.manifest.engines!.dsh = `>=0.1.5-rc.2 <${UPPER}`;
    i.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = `>=0.1.5-rc.2 <${UPPER}`;
  }, "下界必须恰为 0.3.0-0", "下界退回 0.1.5-rc.2");
  // ④ 下界抬高到下一线（0.4.0）⇒ 不满足「恰为 0.3.0-0」，且会排除当前已验证宿主
  expectRed((i) => {
    i.manifest.engines!.dsh = `>=0.4.0 <${UPPER}`;
    i.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = `>=0.4.0 <${UPPER}`;
  }, "下界必须恰为 0.3.0-0", "下界抬高到下一线");
  // ④' 下界回落到 0.2.2-rc.5（g-627 旧下限）⇒ 重新把已放弃的 0.2.x 线纳入声明范围
  expectRed((i) => {
    i.manifest.engines!.dsh = `>=0.2.2-rc.5 <${UPPER}`;
    i.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = `>=0.2.2-rc.5 <${UPPER}`;
  }, "下界必须恰为 0.3.0-0", "下界退回 0.2.2-rc.5");
  // ⑤ 上界放宽到未实测的下一线
  expectRed((i) => {
    i.manifest.engines!.dsh = ">=0.3.0-0 <0.5.1-0";
    i.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = ">=0.3.0-0 <0.5.1-0";
  }, "上界必须为 0.5.0-0", "上界放宽到 0.5.1-0");
  // ⑤' 上界**收紧回旧值**（`0.3.1-0`）⇒ 同样判红：旧上界会排除已实测的 0.4.x 线
  expectRed((i) => {
    i.manifest.engines!.dsh = ">=0.3.0-0 <0.3.1-0";
    i.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = ">=0.3.0-0 <0.3.1-0";
  }, "上界必须为 0.5.0-0", "上界收紧回 0.3.1-0");
  // ⑤'' 上界误写成 `<0.5.0`（无 -0，陷阱形态：includePrerelease 下会放行未实测的 0.5.0 预发布线）⇒ 必须判红
  expectRed((i) => {
    i.manifest.engines!.dsh = ">=0.3.0-0 <0.5.0";
    i.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = ">=0.3.0-0 <0.5.0";
  }, "上界必须为 0.5.0-0", "上界写成 <0.5.0（0.5.0 预发布陷阱）");
  // ⑥ 旧分支回潮（代码里重新调用已下线 API）
  expectRed((i) => { i.sources[0].text += "\nconst legacy = () => subagents.startContinuable({ provider: \"spawn\" });\n"; },
    "startContinuable", "旧派发名回潮");
  expectRed((i) => { i.sources[0].text += "\nconst legacy2 = () => agents.isOwnedBy(id, owner);\n"; },
    "isOwnedBy", "旧归属 API 回潮");
  expectRed((i) => { i.sources.filter((s) => s.name.includes("client")).at(0)!.text += "\nconst nav = (rt) => rt.open(id);\n"; },
    "sessions.open 回退", "客户端会话导航回退回潮");
  // ⑦ 迁移说明引用被删
  expectRed((i) => { i.hostReadme = "（无引用）"; }, "必须指向迁移说明", "删 README 引用");
  // ⑧ 迁移说明缺失 / 缺小节
  expectRed((i) => { i.compatDoc = null; }, "缺少迁移说明", "删迁移说明");
  expectRed((i) => { i.compatDoc = i.compatDoc!.replace("明确保留", "其他"); }, "明确保留", "删保留清单小节");

  // ⑧' **跨文件一致性**（评审要求）：三处口径任一处漂移必红且点名。三处 = manifest 下界 /
  //   迁移说明 §1「最低 DSH」/ g624 形态声明的「宿主下限 = `>=<版本>`」。
  const LOWER = "0.3.0-0";
  // (a) 只改迁移说明 ⇒ 与 manifest 漂移
  expectRed((i) => { i.compatDoc = i.compatDoc!.replace("**`0.3.0-0`**", "**`0.3.0-rc.1`**"); },
    "迁移说明「最低 DSH」= 0.3.0-rc.1", "只改迁移说明最低 DSH");
  // (b) 只改 g624 形态声明 ⇒ 与 manifest 漂移（att-001 的自相矛盾正属此形态）
  expectRed((i) => { i.g624Doc = i.g624Doc!.replace("宿主下限 = `>=0.3.0-0`", "宿主下限 = `>=0.3.0-rc.1`"); },
    "形态守卫声明的宿主下限 = 0.3.0-rc.1", "只改 g624 形态声明");
  // (c) 三处**一起**改回 rc.1 ⇒ 下界硬钉仍判红（自洽地错也必须红）
  expectRed((i) => {
    i.manifest.engines!.dsh = `>=${"0.3.0-rc.1"} <${UPPER}`;
    i.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = i.manifest.engines!.dsh;
    i.compatDoc = i.compatDoc!.replace("**`0.3.0-0`**", "**`0.3.0-rc.1`**");
    i.g624Doc = i.g624Doc!.replace("宿主下限 = `>=0.3.0-0`", "宿主下限 = `>=0.3.0-rc.1`");
  }, "下界必须恰为 0.3.0-0", "三处一起改回 rc.1（自洽地错）");
  // (d) 迁移说明的「最低 DSH」行被删 ⇒ 无从核对，判红
  expectRed((i) => { i.compatDoc = i.compatDoc!.replace(/^\|\s*最低 DSH\s*\|.*$/m, ""); },
    "缺少可解析的「最低 DSH」行", "删最低 DSH 行");
  // (e) g624 形态声明被删 ⇒ 无从核对，判红
  expectRed((i) => { i.g624Doc = i.g624Doc!.replace("宿主下限 = `>=0.3.0-0`", "宿主下限已定"); },
    "缺少「宿主下限", "删 g624 形态声明");

  // ⑧'' **散文口径**（第三轮返工新增，B1/B2 复发的直接防线）：README 把旧线说成在范围内、
  //      index.js 写「不得抬高」这类相反指令 ⇒ 必红。
  // (f) README 中文 —— **逐字复原 att-002 的缺陷原文**（B1 原形，把 0.2.x 线说成声明范围内），必须判红
  expectRed((i) => {
    i.hostReadme = i.hostReadme!.replace(
      /^- \*\*实测范围（如实）\*\*：.*$/m,
      B1_DEFECTIVE_ZH,
    );
  }, "README.md:", "README 把 0.2.x 说成声明范围内（B1 原形）");
  // (g) README 英文镜像复原缺陷原文
  expectRed((i) => {
    i.hostReadme = i.hostReadme!.replace(/^- \*\*Verified scope, stated plainly\*\*:.*$/m, B2_DEFECTIVE_EN);
  }, "README.md:", "README 英文镜像把 0.2.x 说成声明范围内");
  // (h) 「本版不做收窄或扩张」（与 :45 已收窄直接矛盾）
  expectRed((i) => {
    i.hostReadme = i.hostReadme!.replace(/^- \*\*Verified scope, stated plainly\*\*:.*$/m,
      "- **Verified scope**: the other host versions declared in `engines.dsh` (including the `0.2.2` and `0.2.3` lines) were **not verified version by version**; widening or narrowing the range is the maintainer's call; this release does neither.");
  }, "README.md:", "README 称本版不做收窄或扩张");
  // (f') 仓库根 README 同一类散文（第四处残留，本轮全仓扫描发现）必须判红
  expectRed((i) => {
    i.rootReadme = i.rootReadme!.replace(/^鉴权行为已在 DSH `.*$/m,
      "鉴权行为只在 DSH `0.2.2-rc.5` 实测；`engines.dsh` 声明的其它宿主版本未逐版验证。完整口径见下。");
  }, "README.md:", "根 README 把其它宿主版本说成仍在声明范围内");

  // (i) index.js 出现「engines 下界维持 >=0.1.5-rc.2，不得抬高」这类与当前下限相反的指令性注释（B2 原形）
  expectRed((i) => {
    i.sources[0].text += "\n// 不影响 attempt 生命周期与既有功能）。engines 下界维持 >=0.1.5-rc.2，**不得抬高**。\n";
  }, "不得抬高", "index.js 写入「不得抬高」相反指令（B2 原形）");
  // (j) index.js 仅「不得抬高」口吻（不写旧版本号）同样判红
  expectRed((i) => {
    i.sources[0].text += "\n// engines 下界不得抬高。\n";
  }, "不得抬高", "index.js 仅出现「不得抬高」口吻");
  // (k) 客户端模块同样纳入扫描
  expectRed((i) => {
    i.sources.filter((x) => x.name.includes("client")).at(0)!.text += "\n// engines 下界不得抬高\n";
  }, "不得抬高", "客户端模块出现相反指令");

  // ⑨ 合法变更不得误红：注释里提到已删除的旧 API（留痕）不是违规
  const withComment = structuredClone(base);
  withComment.sources[0].text += "\n// g-627：旧名 startContinuable / isOwnedBy 分支已删除（留痕说明，不算代码）\n";
  assert.deepEqual(narrowingProblems(withComment), [], "注释里的历史说明不得误红");
  // ⑨' 散文口径不得误红：把旧版本号写成**显式历史描述**是正确形态，必须放行
  const asHistory = structuredClone(base);
  asHistory.sources[0].text += "\n// 历史描述（**已不在支持范围**，仅解释代码为何仍容忍该字段被忽略）：0.1.5-rc.2 / 0.1.5-rc.3\n";
  // 锚到当前 README 的「宿主兼容范围」段：在末尾补一句显式历史描述（旧线版本号 + 已不在支持范围）。
  asHistory.hostReadme = asHistory.hostReadme!.replace(
    "**宿主兼容范围**：以 `engines.dsh` 为真源",
    "**宿主兼容范围**：以 `engines.dsh` 为真源",
  );
  asHistory.hostReadme = asHistory.hostReadme!.replace(
    "未逐版实测的版本均 **UNVERIFIED**。Node 下限不变",
    "未逐版实测的版本均 **UNVERIFIED**。历史描述（已不在支持范围）：0.1.5-rc.2 / 0.1.5-rc.3 / 0.2.2-rc.5 曾在较早轮次实测。Node 下限不变",
  );
  // 防静默空操作：`replace` 无匹配时不报错，会让这条“不误红对照”退化为恒真。
  assert.ok(
    asHistory.hostReadme!.includes("历史描述（已不在支持范围）：0.1.5-rc.2 / 0.1.5-rc.3 / 0.2.2-rc.5 曾在较早轮次实测"),
    "⑨' 对照必须真正改到 README 文案（否则本用例静默变成空操作）",
  );
  assert.deepEqual(narrowingProblems(asHistory), [], "显式标注为历史描述的旧版本号不得误红");

  // ⑩ 合法变更不得误红：上界以外的合法重排（换行/空白）不影响判定
  const reformatted = structuredClone(base);
  reformatted.manifest.engines!.dsh = `  ${reformatted.manifest.engines!.dsh}  `;
  reformatted.manifest.peerDependencies!["@deepseek-ai/dsh-settings"] = reformatted.manifest.engines!.dsh;
  assert.deepEqual(narrowingProblems(reformatted), [], "范围串两侧空白不得误红（按 trim 后逐字比较）");
});
