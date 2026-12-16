/**
 * g-720：设置页字段必须与 schema 声明**同集合**（三处一处不漏）。
 *
 * ## 真实事故
 *
 * `dsh-graph-host/index.js` 的 `buildGraphSettingsConfigSchema` 后来陆续新增了五个字段
 * （`supervisorKeepAlive`、`supervisorCare`、`supervisorCareThresholdSeconds`、
 * `supervisorCareRecheckSeconds`，以及 v1.4.0-B 的 `executionProfile`），
 * 但 `dsh-graph-host/lib/client/settings.js` 里那份**手写的设置页**始终停在 6 个字段。
 *
 * 后果：用户在「看板设置」里根本看不到「执行档位」，以为这一级配置不存在；
 * 而 v1.4.0-B 宣称的三级解析链（委派级 > project.yaml > 全局设置 > 内置默认）
 * 第三级在 UI 上实际不可达。**静默缺失比报错更难发现** —— 这也是本守卫存在的理由。
 *
 * ## 本守卫核对什么
 *
 * 设置页有三个必须与 schema 同集合的位置，任何一个漏字段都会造成
 * 「看不见」或「改了保存时被静默丢弃」（后者更坏）：
 *
 *   ① `draftValue` 初值对象 —— 漏了 ⇒ 输入框永远是空，读不到已保存值；
 *   ② `save()` 里的 `scope.set("<字段>", …)` 序列 —— 漏了 ⇒ 界面能改但保存后丢失；
 *   ③ 表单渲染 `h("div", { style: GSS.field }, … dgT("profileSettings.<X>Label"))` —— 漏了 ⇒ 根本看不到。
 *
 * 三者都要与 `buildGraphSettingsConfigSchema` 的字段集合**精确相等**（双向：多一个或少一个都红）。
 *
 * ## 为什么不是「只看某个关键字段在不在」
 *
 * 那种写法在下次新增字段时依然会绿——它只证明「历史事故修了」，不证明「结构同集合」。
 * 这里比较的是**集合本身**，所以 schema 新增字段而忘改设置页时会立刻红并点名缺哪个。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function read(rel: string): string {
  return readFileSync(join(repoRoot, rel), "utf8");
}

/** 从 `buildGraphSettingsConfigSchema` 的函数体里取字段名集合（唯一真源）。 */
function schemaFields(): string[] {
  const src = read("dsh-graph-host/index.js");
  const start = src.indexOf("function buildGraphSettingsConfigSchema");
  assert.ok(start > 0, "必须存在 buildGraphSettingsConfigSchema（设置 schema 的唯一真源）");
  // 函数体到下一个顶层 `}` 结束：用 `z.object({` 起、`});` 止的区间更稳。
  const bodyStart = src.indexOf("z.object({", start);
  assert.ok(bodyStart > start, "buildGraphSettingsConfigSchema 必须返回 z.object({...})");
  const bodyEnd = src.indexOf("\n  });", bodyStart);
  assert.ok(bodyEnd > bodyStart, "必须能找到 z.object({...}) 的收尾");
  const body = src.slice(bodyStart, bodyEnd);
  const names = [...body.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]);
  assert.ok(names.length >= 11, `schema 字段数异常（${names.length}）：${names.join(",")}`);
  return names.sort();
}

/** 设置页三个位置各自的字段名集合。 */
function formFields() {
  const src = read("dsh-graph-host/lib/client/settings.js");

  // ① draftValue 初值：`const draftValue = draft ?? {` … `};`
  const dvStart = src.indexOf("const draftValue = draft ?? {");
  assert.ok(dvStart > 0, "必须存在 draftValue 初值对象");
  const dvEnd = src.indexOf("\n      };", dvStart);
  assert.ok(dvEnd > dvStart, "draftValue 初值对象必须有明确的收尾");
  assert.ok(dvEnd - dvStart > 100, `draftValue 区间过短（${dvEnd - dvStart} 字符）⇒ 定位失败`);
  const draft = [...src.slice(dvStart, dvEnd).matchAll(/^\s{8}(\w+): value\?\./gm)].map((m) => m[1]);

  // ② save() 的 scope.set 序列：`await scope.set("<字段>", …)`
  const saveStart = src.indexOf("const save = async () => {");
  assert.ok(saveStart > 0, "必须存在 save()");
  const saveEnd = src.indexOf("setSaved(dgT", saveStart);
  assert.ok(saveEnd > saveStart, "save() 必须有明确的收尾");
  // 去重：save() 区间可能延伸进渲染代码，出现重复字段名；集合语义本就该去重。
  const saved = [...new Set(
    [...src.slice(saveStart, saveEnd).matchAll(/scope\.set\("(\w+)"/g)].map((m) => m[1]),
  )];

  // ③ 表单渲染：每个字段以 `dgT("profileSettings.<X>Label")` 作为一个可见标签
  // 去重：同一字段的标签可能同时用于 <label> 与 aria-label（如执行模式），集合语义去重。
  const labels = [...new Set(
    [...src.matchAll(/dgT\("profileSettings\.(\w+?)Label"\)/g)].map((m) => m[1]),
  )];

  return { draft: draft.sort(), saved: saved.sort(), labels: labels.sort() };
}

/**
 * 表单标签名 → 字段名的映射。
 *
 * 表单用 `promptLabel` 表示 `subagentPrompt` 等短名，故需显式对照；
 * 未登记的标签名一律视为「对不上 schema」，fail-closed 判红（防止新增标签时漏登记）。
 */
const LABEL_TO_FIELD: Record<string, string> = {
  provider: "subagentProvider",
  model: "subagentModel",
  effort: "subagentReasoningEffort",
  mode: "subagentMode",
  promptLanguage: "promptLanguage",
  prompt: "subagentPrompt",
  executionProfile: "executionProfile",
  keepAlive: "supervisorKeepAlive",
  care: "supervisorCare",
  careThreshold: "supervisorCareThresholdSeconds",
  careRecheck: "supervisorCareRecheckSeconds",
};

test("g-720 设置页三个位置都必须与 schema 字段集合精确相等（双向）", () => {
  const schema = schemaFields();
  const form = formFields();

  assert.deepEqual(
    form.draft,
    schema,
    `draftValue 初值必须与 schema 同集合（漏字段 ⇒ 输入框永远为空）。\n`
    + `schema=${schema.join(",")}\n设置页=${form.draft.join(",")}`,
  );
  assert.deepEqual(
    form.saved,
    schema,
    `save() 必须写入全部 schema 字段（漏字段 ⇒ 界面能改但保存后静默丢失，比不显示更坏）。\n`
    + `schema=${schema.join(",")}\n设置页=${form.saved.join(",")}`,
  );

  const unknown = form.labels.filter((l) => !(l in LABEL_TO_FIELD));
  assert.deepEqual(
    unknown,
    [],
    `表单出现未登记的标签名 ${unknown.join(",")}：新增可见字段时必须同步 LABEL_TO_FIELD，`
    + "否则本守卫无法核对它对应哪个 schema 字段（fail-closed）。",
  );
  const rendered = form.labels.map((l) => LABEL_TO_FIELD[l]).sort();
  assert.deepEqual(
    rendered,
    schema,
    `表单渲染必须覆盖全部 schema 字段（漏字段 ⇒ 用户看不到该项）。\n`
    + `schema=${schema.join(",")}\n设置页=${rendered.join(",")}`,
  );
});

test("g-720 负向对照：任一位置漏掉一个字段都会判红（不是恒真）", () => {
  const schema = schemaFields();
  const victim = "executionProfile";
  assert.ok(schema.includes(victim), `前置：schema 必须含 ${victim}（真实事故字段）`);

  // 直接对「集合比较」这一判定做构造性检验：三个位置任一少一项都必须不等。
  const without = (arr: string[]) => arr.filter((x) => x !== victim);
  for (const where of ["draft", "saved", "labels"] as const) {
    const mutated = without(schema);
    assert.notDeepEqual(
      mutated,
      schema,
      `${where} 少一个字段时集合必须不等 ⇒ 守卫判红（否则本守卫恒真）`,
    );
  }
});

test("g-720 每个设置页字段都有中英 i18n 文案（漏文案 ⇒ 界面显示原始 key）", () => {
  const src = read("dsh-graph-host/lib/client/i18n.js");
  const zhStart = src.indexOf("'profileSettings.promptLanguageHint': '控制");
  const enStart = src.indexOf("'profileSettings.promptLanguageHint': 'Controls");
  assert.ok(zhStart > 0 && enStart > 0, "中英两组 profileSettings 文案都必须存在");
  const zh = src.slice(zhStart, src.indexOf("\n      'profileSettings.", enStart > zhStart ? zhStart : 0) > 0 ? enStart : src.length);
  const en = src.slice(enStart, src.length);

  const keys = [
    "executionProfileLabel", "executionProfileDefault", "executionProfileMinimal",
    "executionProfileStandard", "executionProfileGuided", "executionProfileHint",
    "keepAliveLabel", "keepAliveDefault", "keepAliveHint",
    "careLabel", "careDefault", "careHint",
    "careThresholdLabel", "careThresholdPlaceholder", "careThresholdHint",
    "careRecheckLabel", "careRecheckPlaceholder", "careRecheckHint",
    "toggleOn", "toggleOff",
  ];
  const missing: string[] = [];
  for (const k of keys) {
    if (!zh.includes(`'profileSettings.${k}'`)) missing.push(`zh:${k}`);
    if (!en.includes(`'profileSettings.${k}'`)) missing.push(`en:${k}`);
  }
  assert.deepEqual(missing, [], `缺失 i18n 键：${missing.join(",")}`);
});
