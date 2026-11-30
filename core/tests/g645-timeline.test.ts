import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import {
  ROLE_PROFILES,
  buildSubagentDefaultPersona,
  init,
  readProjectConfig,
  writeProjectConfig,
} from "../ops.ts";
import {
  apply,
  extractTimelinePromptBlock,
  formatAttemptPrompt,
  probeTimelineToolRegistry,
} from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const prompts = join(repoRoot, "prompts");
const hostSource = () => readFileSync(join(repoRoot, "dsh-graph-host/index.js"), "utf8");
const discipline = (lang: "zh" | "en") => readFileSync(join(repoRoot, "dist/prompts", `discipline.${lang}.md`), "utf8");

function tempBoard(t: any): { ws: string; root: string; file: string } {
  const tmp = join(repoRoot, "tmp");
  mkdirSync(tmp, { recursive: true });
  const ws = mkdtempSync(join(tmp, "g645-config-"));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const root = join(ws, ".dsh-graph");
  init(root);
  return { ws, root, file: join(root, "project.yaml") };
}

test("g-645 配置：默认 true 的存储形态为 null，true/false/null 往返保真且未知键不新增", (t) => {
  const { root, file } = tempBoard(t);
  assert.equal(readProjectConfig(root).supervisor.timeline, null, "未配置 = null = 默认 true，不物化第二默认值");
  for (const [patch, expected, literal] of [
    [true, true, "timeline: true"],
    [false, false, "timeline: false"],
    [null, null, null],
    [true, true, "timeline: true"],
  ] as const) {
    writeProjectConfig(root, { supervisor: { timeline: patch } }, "human:test");
    assert.equal(readProjectConfig(root).supervisor.timeline, expected);
    const text = readFileSync(file, "utf8");
    if (literal) assert.ok(text.includes(literal), `应写入 ${literal}`);
    else assert.doesNotMatch(text, /timeline:\s*(?:true|false)/, "null 清空布尔值，恢复未配置=默认 true（沿用既有空标量写法）");
  }
  assert.equal(readProjectConfig(root).supervisor.agent_teams, null, "既有开关不受 timeline 写入影响");
});

test("g-645 配置：畸形旧值确定降为未配置=默认 true；写侧严格拒绝且文件逐字不变", (t) => {
  const { root, file } = tempBoard(t);
  for (const literal of ['"false"', "1", "yes", "[]", "{}"]) {
    writeFileSync(file, `supervisor:\n  timeline: ${literal}\n`, "utf8");
    assert.equal(readProjectConfig(root).supervisor.timeline, null, `${literal} 不得被误读成显式 false`);
  }
  const baseline = readFileSync(file, "utf8");
  for (const bad of ["false", 0, 1, [], {}, "yes"]) {
    assert.throws(
      () => writeProjectConfig(root, { supervisor: { timeline: bad } }, "human:test"),
      /supervisor\.timeline|project\.yaml patch 校验失败/,
      `写侧必须拒绝 ${JSON.stringify(bad)}`,
    );
    assert.equal(readFileSync(file, "utf8"), baseline, "非法 patch 零写入");
  }
});

function loadSettingsDraftFunctions() {
  const src = readFileSync(join(repoRoot, "dsh-graph-host/lib/client/settings-modal.js"), "utf8");
  const start = src.indexOf("function normalizeSettingsDraft(");
  const end = src.indexOf("function SettingsModal(", start);
  assert.ok(start > 0 && end > start, "设置草稿段边界必须存在");
  const sandbox: any = {};
  vm.runInNewContext(
    `(function () {\n${src.slice(start, end)}\n` +
      "globalThis.__normalize = normalizeSettingsDraft;\n" +
      "globalThis.__patch = buildSettingsPatch;\n" +
      "globalThis.__dirty = settingsDraftIsDirty;\n" +
      "globalThis.__tabs = SETTINGS_TAB_ITEMS;\n})()",
    sandbox,
  );
  return sandbox;
}

const plain = (value: any) => JSON.parse(JSON.stringify(value));

test("g-645 设置入口：草稿归一、dirty、稀疏 patch 与页签归属同步，i18n 对偶", () => {
  const seg = loadSettingsDraftFunctions();
  const norm = (value: any) => plain(seg.__normalize({ supervisor: { timeline: value } }, "15").supervisor.timeline);
  assert.equal(norm(undefined), null);
  assert.equal(norm(null), null);
  assert.equal(norm("false"), null, "畸形显示值不得被回填成显式禁用");
  assert.equal(norm(false), false);
  assert.equal(norm(true, true), true);
  assert.ok(seg.__tabs.advanced.includes("supervisor.timeline"), "现有高级设置页签必须登记且只登记该叶子");
  assert.equal(seg.__tabs.advanced.filter((k: string) => k === "supervisor.timeline").length, 1);

  const baseline = { supervisor: { timeline: null } };
  const changed = { supervisor: { timeline: false } };
  assert.equal(seg.__dirty(seg.__normalize(baseline, "15"), changed, "15"), true);
  assert.equal(seg.__dirty(seg.__normalize(baseline, "15"), baseline, "15"), false);
  assert.deepEqual(plain(seg.__patch(changed, baseline)), { supervisor: { timeline: false } });
  assert.deepEqual(plain(seg.__patch({ supervisor: { timeline: true } }, changed)), { supervisor: { timeline: true } });
  assert.deepEqual(plain(seg.__patch(baseline, { supervisor: { timeline: true } })), { supervisor: { timeline: null } });

  const modal = readFileSync(join(repoRoot, "dsh-graph-host/lib/client/settings-modal.js"), "utf8");
  assert.match(modal, /id: "dg-supervisor-timeline"/);
  assert.match(modal, /checked: form\.supervisor\?\.timeline !== false/);
  assert.match(modal, /set\(\["supervisor", "timeline"\], e\.target\.checked\)/);
  const i18n = readFileSync(join(repoRoot, "dsh-graph-host/lib/client/i18n.js"), "utf8");
  const sandbox: any = { React: {} };
  vm.runInNewContext(`${i18n}\n;this.zh = zh; this.en = en;`, sandbox);
  for (const key of ["settings.timelineLabel", "settings.timelineHint"]) {
    assert.equal(typeof sandbox.zh[key], "string");
    assert.equal(typeof sandbox.en[key], "string");
  }
  assert.match(sandbox.zh["settings.timelineHint"], /畸形读值按默认开启/);
  assert.match(sandbox.en["settings.timelineHint"], /malformed stored values use the default/);
  assert.doesNotMatch(sandbox.en["settings.timelineHint"], /[\u3400-\u9fff]/);
  const bundle = readFileSync(join(repoRoot, "dist/lib/client.js"), "utf8");
  assert.ok(bundle.includes("dg-supervisor-timeline"), "dist 客户端必须包含新设置控件");
});

test("g-645 指南：启用分工段与禁用句同源抽取，中英结构/技术记号对偶", () => {
  for (const lang of ["zh", "en"] as const) {
    const enabled = extractTimelinePromptBlock(lang, "guidance");
    const disabled = extractTimelinePromptBlock(lang, "disabled");
    assert.ok(enabled.length > 200);
    assert.ok(disabled.length > 80);
    assert.ok(enabled.includes("timeline_tree"));
    assert.ok(enabled.includes("graph_report_supervisor_status"));
    assert.ok(enabled.includes("graph_report_status"));
    assert.ok(enabled.includes("timeline_*"));
    assert.ok(disabled.includes("supervisor.timeline: false"));
    assert.ok(disabled.includes("timeline_*"));
    assert.ok(!disabled.includes(enabled.split("\n")[0]), "禁用句不得携带分工小节标题");
    assert.ok(disabled.includes("timeline-experimental"));
  }
  const zh = extractTimelinePromptBlock("zh", "guidance");
  const en = extractTimelinePromptBlock("en", "guidance");
  assert.equal(zh.split("\n").length, en.split("\n").length);
  assert.deepEqual(zh.match(/^#{1,6} /gm), en.match(/^#{1,6} /gm));
  for (const token of ["timeline_tree", "timeline_*", "graph_report_supervisor_status", "graph_report_status", "supervisor.timeline"]) {
    assert.ok(zh.includes(token) && en.includes(token), `${token} 必须中英对偶`);
  }
  assert.match(zh, /≥3 个可勾选步骤且跨多轮/);
  assert.match(zh, /planning 描述未定稿前不建树/);
  assert.match(en, /at least 3 checkable steps spanning multiple rounds/);
  assert.match(en, /before the planning description is finalized/);
  assert.doesNotMatch(en, /[\u3400-\u9fff]/);
});

test("g-645 探测：只查 registry 的 timeline_tree，缺失/异常按不可用", () => {
  const agent = { id: "agent-scope" };
  const calls: Array<[string, unknown]> = [];
  const available = probeTimelineToolRegistry({
    tools: {
      get(name: string, scope: unknown) {
        calls.push([name, scope]);
        return name === "timeline_tree" ? { name } : undefined;
      },
    },
  }, agent);
  assert.equal(available, true);
  assert.deepEqual(calls, [["timeline_tree", agent]], "只探测 timeline_tree 且使用当前 agent scope");
  assert.equal(probeTimelineToolRegistry({ tools: { get: () => undefined } }, agent), false);
  assert.equal(probeTimelineToolRegistry({ tools: { get: () => { throw new Error("registry failed"); } } }, agent), false);
  assert.equal(probeTimelineToolRegistry({}, agent), false);
  assert.equal(probeTimelineToolRegistry({ tools: { get: () => ({}) } }, null), false);

  const src = hostSource();
  assert.equal(src.split('tools.get("timeline_tree", agentScope)').length - 1, 1, "timeline registry 探测点必须收敛到一处");
  assert.doesNotMatch(src, /import\s+[^;]*timeline[^;]*from\s*["'][^"']*timeline/i, "不得 import timeline 内部模块");
});

type TimelineMode = "available" | "missing" | "throw";

function supervisorHarness(yaml: string, mode: TimelineMode = "missing", lang: "zh" | "en" = "zh") {
  const tmp = join(repoRoot, "tmp");
  mkdirSync(tmp, { recursive: true });
  const ws = mkdtempSync(join(tmp, "g645-prompt-"));
  const root = join(ws, ".dsh-graph");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "project.yaml"), yaml, "utf8");
  const sections: any[] = [];
  const registered: any[] = [];
  const timelineCalls: unknown[] = [];
  let currentMode = mode;
  const ctx: any = {
    get(key: string) {
      if (key === "systemPrompt") return { section: (s: any) => { sections.push(s); return () => {}; } };
      if (key === "settings" && lang === "en") return { get: (ns: string) => (ns === "locale" ? { preference: "en" } : undefined) };
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    tools: {
      register: (def: any) => { registered.push(def); return () => {}; },
      get(name: string, scope: unknown) {
        if (name !== "timeline_tree") return {};
        timelineCalls.push(scope);
        if (currentMode === "throw") throw new Error("timeline registry unavailable");
        return currentMode === "available" ? { name } : undefined;
      },
    },
  };
  apply(ctx, {});
  const section = sections.find((s) => s.name === "dsh-graph-supervisor-discipline");
  assert.ok(section, "主管 discipline section 必须注册");
  const agent = { session: { id: "sup", header: { cwd: ws } } };
  return {
    ws,
    agent,
    registered,
    timelineCalls,
    setMode(next: TimelineMode) { currentMode = next; },
    write(next: string) { writeFileSync(join(root, "project.yaml"), next, "utf8"); },
    render(context: any = agent) { return section.text({ agent: context }); },
    cleanup() { rmSync(ws, { recursive: true, force: true }); },
  };
}

const yamlFor = (value?: string) => `supervisor:\n  session: sup${value === undefined ? "" : `\n  timeline: ${value}`}\n`;

test("g-645 主管提示词：默认/true 仅在探测成功时注入分工段，非主管零注入", () => {
  for (const configured of [undefined, "true"] as const) {
    const h = supervisorHarness(yamlFor(configured), "available");
    try {
      const out = h.render();
      assert.ok(out.startsWith(`\n${discipline("zh")}`));
      assert.ok(out.includes("## 会话内任务树（timeline）"));
      assert.ok(out.includes("dsh-graph 是跨会话项目真源"));
      assert.ok(!out.includes("此开关只约束提示词"), "不得混入禁用句");
      assert.equal(h.timelineCalls.length, 1);
      assert.equal(h.timelineCalls[0], h.agent);
    } finally { h.cleanup(); }
  }
  const en = supervisorHarness(yamlFor("true"), "available", "en");
  try {
    assert.ok(en.render().includes("## In-Session Task Tree (timeline)"));
    assert.ok(en.render().includes("cross-session project source of truth"));
  } finally { en.cleanup(); }

  const other = supervisorHarness(yamlFor("true"), "available");
  try {
    assert.equal(other.render({ session: { id: "not-sup", header: { cwd: other.ws } } }), "");
    assert.equal(other.timelineCalls.length, 0, "非主管不得触发 timeline 探测");
  } finally { other.cleanup(); }
});

test("g-645 主管提示词：false 只注入禁用句且不探测；缺失/异常不注入使用指导", () => {
  const off = supervisorHarness(yamlFor("false"), "available");
  try {
    const out = off.render();
    assert.ok(out.startsWith(`\n${discipline("zh")}`));
    assert.ok(out.includes("主管禁止调用任何 `timeline_*` 工具"));
    assert.ok(!out.includes("## 会话内任务树（timeline）"));
    assert.ok(!out.includes("dsh-graph 是跨会话项目真源"));
    assert.equal(off.timelineCalls.length, 0, "显式 false 不需要也不应探测");
    assert.ok(off.registered.every((def) => def.name.startsWith("graph_")), "不得注册/改变 timeline 工具面");
  } finally { off.cleanup(); }

  for (const mode of ["missing", "throw"] as const) {
    const h = supervisorHarness(yamlFor("true"), mode);
    try {
      assert.equal(h.render(), `\n${discipline("zh")}`, `${mode} 时保持既有主管纪律，不能出现使用指导或禁用句`);
      assert.equal(h.timelineCalls.length, 1);
    } finally { h.cleanup(); }
  }
});

test("g-645 主管提示词：畸形值按默认 true，配置更新即时换段且不改变工具注册数", () => {
  const malformed = supervisorHarness(yamlFor('"false"'), "available");
  try {
    assert.ok(malformed.render().includes("## 会话内任务树（timeline）"), '字符串 "false" 不得误禁用主管');
  } finally { malformed.cleanup(); }

  const h = supervisorHarness(yamlFor("false"), "available");
  try {
    const count = h.registered.length;
    assert.ok(h.render().includes("主管禁止调用任何 `timeline_*` 工具"));
    h.write(yamlFor("true"));
    assert.ok(h.render().includes("## 会话内任务树（timeline）"), "false→true 后按新配置即时注入");
    h.setMode("missing");
    assert.equal(h.render(), `\n${discipline("zh")}`, "工具消失后立即回到无指导降级");
    h.setMode("available");
    h.write(yamlFor());
    assert.ok(h.render().includes("## 会话内任务树（timeline）"), "删除配置恢复默认 true，不误禁用");
    assert.equal(h.registered.length, count, "开关与探测均不改变 graph 工具注册数");
  } finally { h.cleanup(); }
});

test("g-645 子代理：所有角色与任务资产始终禁止 timeline_*，执行进度只走 graph_report_status", () => {
  for (const role of ["executor", "collector", "reviewer", "pm", "summarizer"] as const) {
    const text = ROLE_PROFILES[role].disciplineLines.join("\n");
    assert.ok(text.includes("始终禁止调用 timeline_*"), `${role} 角色纪律必须含始终禁令`);
    assert.ok(text.includes("宿主 mask"), `${role} 必须说明宿主 mask 行为边界`);
  }
  const persona = buildSubagentDefaultPersona("g-645", "att-001");
  assert.ok(persona.includes("进度/阻塞只经 graph_report_status 回报主管"));
  for (const lang of ["zh", "en"] as const) {
    const attempt = formatAttemptPrompt({ goal: "g-645", attempt: "att-001", promptLanguage: lang });
    assert.ok(attempt.includes("timeline_*"));
    assert.ok(attempt.includes("graph_report_status"));
    if (lang === "en") assert.match(attempt, /regardless of `supervisor\.timeline`/);
    else assert.match(attempt, /无论 `supervisor\.timeline` 为何值/);
  }
  for (const base of ["collect-task", "review-task", "pm-task", "summary-task"]) {
    for (const lang of ["zh", "en"] as const) {
      const text = readFileSync(join(prompts, `${base}.${lang}.md`), "utf8");
      assert.ok(text.includes("timeline_*"), `${base}.${lang} 必须含子代理禁令`);
      assert.ok(text.includes("supervisor.timeline"), `${base}.${lang} 必须说明不受开关放开`);
      if (lang === "en") assert.doesNotMatch(text, /[\u3400-\u9fff]/);
    }
  }
});
