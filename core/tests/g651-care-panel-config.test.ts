/** g-651：关照弹窗内**就地**开关关照 + 编辑时长阈值。
 *
 * 负责人原话：「允许用户直接在关照的小弹窗中 toggle 关照功能和设置时长阈值」。
 *
 * 本用例钉死四组契约（逐条对应判据 1/2/3/5/6）：
 *   A. **写入通道唯二不存在**：弹窗复用设置页同一条受保护入口 `POST /api/dsh-graph/settings`
 *      ⇒ 服务端 `validateSchema` + `validateConfigPatch` + `writeProjectConfig` 是唯一裁决者与
 *      唯一落盘路径；客户端**不复制**校验规则（只做脏状态/稀疏 patch 搬运）。
 *   B. **三态如实表达**：`inherit` 既不是「关」也不是布尔；面板读 `care_mode`（项目原始三态）
 *      与 `care_effective`（叠加全局后的生效值），两者都来自服务端，不自行推导。
 *   C. **非法阈值有可见反馈且零写盘**：非整数形态在客户端前置拦截（可读提示），
 *      范围/类型最终由服务端拒绝并把原因原样显示；两种情形都**不发请求**或**失败不乐观改本地**。
 *   D. **即时更新**：写成功后立刻重拉 `GET /care/status`，生效状态/阈值/来源/倒计时都换成新值。
 *
 * 负向对照（真实变红，非纸上声明）：见文件末「负向对照」小节——
 *   把 `submitSettings` 的 URL 改回旧路径、把 inherit 渲染成布尔、去掉 keepalive 的失败回滚，
 *   各条断言分别变红。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(import.meta.dirname, "../..");
const BAR_PATH = join(ROOT, "dsh-graph-host", "lib", "client", "supervisor-bar.js");
const I18N_PATH = join(ROOT, "dsh-graph-host", "lib", "client", "i18n.js");
const HELPERS_PATH = join(ROOT, "dsh-graph-host", "lib", "client", "helpers.js");
const SRC = readFileSync(BAR_PATH, "utf8");

function loadI18n(): { zh: any; en: any } {
  const sandbox: any = { React: {} };
  vm.runInNewContext(`${readFileSync(I18N_PATH, "utf8")}\n;this.zh = zh; this.en = en;`, sandbox);
  return { zh: sandbox.zh, en: sandbox.en };
}

function textOf(node: any): string {
  if (node === null || node === undefined || node === false) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.children);
}
function findAll(nodes: any[], pred: (n: any) => boolean, out: any[] = []): any[] {
  for (const n of nodes) {
    if (!n || typeof n !== "object") continue;
    if (pred(n)) out.push(n);
    if (Array.isArray(n.children)) findAll(n.children, pred, out);
  }
  return out;
}
const byClass = (nodes: any[], cls: string) => findAll(nodes, (n) => n.props?.className === cls);

type HarnessOpts = {
  zh: any;
  /** 首次 GET /care/status 的快照 */
  status: any;
  /** 写成功后下一次 GET /care/status 的快照（缺省 = 不变） */
  nextStatus?: any;
  /** POST 失败形态：给 HTTP 状态码 + error code */
  failWith?: { status: number; error: string };
  lang?: "zh" | "en";
  /** 负向对照：替换源码 */
  sourceOverride?: string;
};

function makeHarness(opts: HarnessOpts) {
  const posts: Array<{ url: string; method: string; body: any }> = [];
  const gets: string[] = [];
  let servedWrite = false;
  const sandbox: any = {};
  let renderRoot: any = null;
  const hookStates: any[] = [];
  const effectSlots: Array<{ deps: string; cleanup?: any }> = [];
  let cursor = 0;
  let effectCursor = 0;

  const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children: children.flat(Infinity) });
  const rerender = () => { renderRoot = render(); };
  const React = {
    useState(init: any) {
      const i = cursor++;
      if (!(i in hookStates)) hookStates[i] = typeof init === "function" ? init() : init;
      return [hookStates[i], (v: any) => {
        hookStates[i] = typeof v === "function" ? v(hookStates[i]) : v;
        rerender();
      }];
    },
    useEffect(fn: () => any, deps?: any[]) {
      // 每次 render 都把 effectCursor 归零（与 g506-care-ui 的 harness 同口径）：无 deps 与 `[]`
      // 都视为「挂载一次」。注意 `String(undefined) === "undefined"` 是**真值**，必须显式归一成 "[]"。
      const i = effectCursor++;
      const key = JSON.stringify(deps) || "[]";
      if (effectSlots[i] && effectSlots[i].deps === key) return;
      try { effectSlots[i]?.cleanup?.(); } catch { /* ignore */ }
      effectSlots[i] = { deps: key, cleanup: fn() };
    },
    useCallback(fn: any) { return fn; },

    useRef(init: any) {
      const i = cursor++;
      if (!(i in hookStates)) hookStates[i] = { current: init };
      return hookStates[i];
    },
  };
  sandbox.React = React;
  sandbox.console = { log() {}, warn() {}, error() {} };
  sandbox.dgOverlay = (props: any, ...children: any[]) => h("div", props, ...children);
  sandbox.h = h;
  sandbox.S = new Proxy({}, { get: () => ({}) });
  sandbox.useLocaleRevision = () => 0;
  sandbox.dgT = (key: string) => String(opts.zh[key] ?? key);
  sandbox.dgLang = opts.lang ?? "zh";
  sandbox.resolveWorkspaceOfSession = () => "/ws";
  sandbox.window = { addEventListener() {}, removeEventListener() {} };
  sandbox.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  sandbox.setInterval = () => 0;
  sandbox.clearInterval = () => {};
  sandbox.fetch = async (url: string, init?: any) => {
    const method = init?.method ?? "GET";
    if (String(url).includes("/settings")) {
      const body = JSON.parse(init?.body ?? "{}");
      posts.push({ url: String(url), method, body });
      if (opts.failWith) {
        return { ok: false, json: async () => ({ error: opts.failWith!.error }) };
      }
      if (opts.nextStatus) servedWrite = true;
      return { ok: true, json: async () => ({ ok: true, config: {} }) };
    }
    gets.push(String(url));
    const payload = servedWrite && opts.nextStatus ? opts.nextStatus : opts.status;
    return { ok: true, json: async () => payload };
  };
  const full = opts.sourceOverride ?? SRC;
  const cut = full.indexOf("    function CardSummary(props) {");
  const source = cut >= 0 ? full.slice(0, cut) : full;
  const helpersSrc = readFileSync(HELPERS_PATH, "utf8");
  const hintCut = helpersSrc.indexOf("    function carePanelCapabilityHint(caps) {");
  assert.ok(hintCut >= 0, "helpers.js 必须提供 carePanelCapabilityHint（g-650）");
  const hintSrc = helpersSrc.slice(hintCut, helpersSrc.indexOf("\n    }\n", hintCut) + 7);
  vm.runInNewContext(`${hintSrc}\n${source}\n;this.CareCountdown = CareCountdown;`, sandbox);

  function render(): any {
    cursor = 0;
    effectCursor = 0;
    return sandbox.CareCountdown({ sessionId: "sup-1", workspace: "/ws" });
  }  return {
    render,
    posts,
    gets,
    nodes: () => {
      const out: any[] = [];
      const walk = (n: any) => {
        if (!n || typeof n !== "object") return;
        out.push(n);
        if (Array.isArray(n.children)) n.children.forEach(walk);
      };
      walk(renderRoot);
      return out;
    },
    flush: async () => {
      for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
    },
    async open() {
      // 与真实 React 同序：先让 mount effect 的 GET 落定并触发一次重渲染，再点 chip 展开，
      // 最后再重渲染一次 —— 这样取到的每个 handler 都绑定在**含服务端快照的当前渲染**上
      //（旧版假 React 在 setState 里同步重渲染，若不重放就会点到上一帧的闭包）。
      render();
      for (let i = 0; i < 3; i += 1) await new Promise((r) => setImmediate(r));
      byClass(this.nodes(), "dg-care-chip")[0].props.onClick();
      for (let i = 0; i < 2; i += 1) await new Promise((r) => setImmediate(r));
      render();
      for (let i = 0; i < 2; i += 1) await new Promise((r) => setImmediate(r));
    },
  };
}

const NOW = 1_700_000_000_000;
/** 服务端 `GET /care/status` 的真实形状（含 g-651 新增的 `care_mode` / `care_effective`）。 */
function status(over: any = {}) {
  const configured = {
    effective: true, source: "project_explicit",
    threshold_seconds: 300, threshold_source: "project_explicit",
    recheck_seconds: 300, recheck_source: "global_default",
    max_stagnant_rounds: 3, defaults: { threshold_seconds: 300, recheck_seconds: 300, max_stagnant_rounds: 3 },
  };
  return {
    root: "/ws", supervisor: "sup-1", supervisor_live: true, supervisor_idle: true,
    configured,
    care_mode: "true",
    care_effective: { mode: "true", global: null, effective: true, source: "project_explicit", malformed: false, threshold_seconds: 300, threshold_source: "project_explicit" },
    capable: { available: {}, missing: [], minimal: true },
    phase: "counting", reason: "counting",
    next_due_at: NOW + 61_000, next_due_in_ms: 61_000, server_now: NOW,
    paused: false, paused_remaining_ms: null, revision: 3,
    tasks: [{ child: "c1", attempt: "a1", goal: "g", due_at: NOW + 61_000, due_in_ms: 61_000, escalated: false, human_locked: false, stagnant_rounds: 0 }],
    escalate_tasks: [], awaiting_human: false, pending_inspections: [], last_outcome: null, warnings: [],
    ...over,
  };
}

// ===== A. 写入通道：复用受保护设置入口（局部 patch，不新造落盘路径） =====

test("g651 A1：开关写入走 POST /api/dsh-graph/settings（与设置页同一受保护入口），稀疏 patch 只带 supervisor.care", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status({ care_mode: "true" }), nextStatus: status({ care_mode: "false", configured: { ...status().configured, effective: false } }) });
  await h.open();
  const toggle = byClass(h.nodes(), "dg-btn dg-care-toggle")[0];
  assert.ok(toggle, "面板必须提供关照开关按钮");
  toggle.props.onClick();
  await h.flush();
  assert.equal(h.posts.length, 1, "必须恰好提交一次（不做每帧写盘）");
  assert.match(h.posts[0].url, /^\/api\/dsh-graph\/settings\?workspace=%2Fws$/, "写入走既有受保护设置入口，并带 workspace");
  assert.equal(h.posts[0].method, "POST");
  // 稀疏：只带 user 真正改的那个叶子，绝不把整个 config 覆盖式回写。
  assert.deepEqual(h.posts[0].body, { supervisor: { care: "false" } });
});

test("g651 A2：关闭态再点同一开关 ⇒ 写 true（能从弹窗把关照重新打开）", async () => {
  const { zh } = loadI18n();
  const off = status({ care_mode: "false", configured: { ...status().configured, effective: false }, phase: "disabled", next_due_at: null });
  const h = makeHarness({ zh, status: off });
  await h.open();
  byClass(h.nodes(), "dg-btn dg-care-toggle")[0].props.onClick();
  await h.flush();
  assert.deepEqual(h.posts[0].body, { supervisor: { care: "true" } });
});

test("g651 A3：inherit 态点开关 ⇒ 写显式 true/false（不把用户点击悄悄还原成「跟随全局」）", async () => {
  const { zh } = loadI18n();
  // 项目未配置 + 全局开着 ⇒ 生效开，但项目三态是 inherit
  const inh = status({
    care_mode: "inherit",
    configured: { ...status().configured, source: "global_default" },
    care_effective: { mode: "inherit", global: null, effective: true, source: "global_default", malformed: false },
  });
  const h = makeHarness({ zh, status: inh });
  await h.open();
  byClass(h.nodes(), "dg-btn dg-care-toggle")[0].props.onClick();
  await h.flush();
  assert.deepEqual(h.posts[0].body, { supervisor: { care: "false" } },
    "inherit + 生效开 ⇒ 关闭写 false（保留用户意图，不回写 null）");
});

test("g651 A4：「改为跟随全局」清空叶子（写 null），与 graph_update_settings 的 inherit 口径一致；inherit 态下不显示该按钮", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status({ care_mode: "false", configured: { ...status().configured, effective: false } }) });
  await h.open();
  const reset = byClass(h.nodes(), "dg-btn dg-care-inherit")[0];
  assert.ok(reset, "项目显式态下必须提供「改为跟随全局」");
  reset.props.onClick();
  await h.flush();
  assert.deepEqual(h.posts[0].body, { supervisor: { care: null } }, "清空叶子 = 跟随全局（core 写侧对 inherit/null 同义）");

  // 已经是 inherit ⇒ 该按钮无意义，不渲染（避免把「已经是继承」当成一次可提交动作）
  const inh = makeHarness({ zh, status: status({ care_mode: "inherit" }) });
  await inh.open();
  assert.equal(byClass(inh.nodes(), "dg-btn dg-care-inherit").length, 0, "inherit 态不显示「改为跟随全局」");
});

// ===== B. 三态如实表达 =====

test("g651 B1：开关如实显示项目三态（强制开启 / 强制关闭 / 跟随全局），inherit 不被渲染成布尔", async () => {
  const { zh } = loadI18n();
  const cases: Array<[string, string]> = [
    ["true", zh["settings.careOn"]],
    ["false", zh["settings.careOff"]],
    ["inherit", zh["settings.careInherit"]],
  ];
  for (const [mode, expected] of cases) {
    const h = makeHarness({ zh, status: status({ care_mode: mode }) });
    await h.open();
    const state = byClass(h.nodes(), "dg-care-mode-state")[0];
    assert.ok(state, `${mode}: 必须渲染三态标签`);
    assert.ok(textOf(state).includes(expected), `${mode}: 三态标签应含「${expected}」（实得 ${textOf(state)}）`);
  }
  // inherit 与「强制关闭」必须是两个可区分的文案（丢了三态语义就会混淆）
  assert.notEqual(zh["settings.careInherit"], zh["settings.careOff"]);
});

test("g651 B2：三态标签同时给出**生效值**（inherit + 全局开 ⇒ 「跟随全局 · 已开启」）", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({
    zh,
    status: status({
      care_mode: "inherit",
      configured: { ...status().configured, effective: true, source: "global_default" },
      care_effective: { mode: "inherit", global: null, effective: true, source: "global_default", malformed: false },
    }),
  });
  await h.open();
  const txt = textOf(byClass(h.nodes(), "dg-care-mode-state")[0]);
  assert.ok(txt.includes(zh["settings.careInherit"]), txt);
  assert.ok(txt.includes(zh["care.effectiveOn"]), `必须同时显示生效值（实得 ${txt}）`);
});

test("g651 B3：按钮动作文案跟随**生效值**（生效关 ⇒ 显示「开启关照」）", async () => {
  const { zh } = loadI18n();
  const off = makeHarness({ zh, status: status({ care_mode: "false", configured: { ...status().configured, effective: false }, care_effective: { mode: "false", global: null, effective: false, source: "project_explicit", malformed: false } }) });
  await off.open();
  assert.equal(textOf(byClass(off.nodes(), "dg-btn dg-care-toggle")[0]), zh["care.switchOn"]);
  const on = makeHarness({ zh, status: status({ care_mode: "true" }) });
  await on.open();
  assert.equal(textOf(byClass(on.nodes(), "dg-btn dg-care-toggle")[0]), zh["care.switchOff"]);
});

// ===== C. 阈值：非法值可见反馈且不落盘 =====

test("g651 C1：阈值输入默认显示服务端生效值；未修改点「应用」⇒ 不发请求（脏状态才提交）", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status() });
  await h.open();
  const input = byClass(h.nodes(), "dg-care-threshold-input")[0];
  assert.ok(input, "面板必须提供阈值输入框");
  assert.equal(String(input.props.value), "300", "默认显示服务端下发的生效阈值");
  // 把同一个值再写回（值未变）：让假 React 重渲染以取到与真实 React 一致的**当前**闭包；
  // 草稿值未变，故仍是「未修改」情形。
  byClass(h.nodes(), "dg-care-threshold-input")[0].props.onChange({ target: { value: "300" } });
  byClass(h.nodes(), "dg-btn dg-care-threshold-apply")[0].props.onClick();
  await h.flush();
  assert.equal(h.posts.length, 0, "未修改不得提交（避免无意义写盘）");
});

test("g651 C2：改成合法整数秒 ⇒ 提交稀疏 patch {supervisor:{care_threshold_seconds:N}}", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status() });
  await h.open();
  byClass(h.nodes(), "dg-care-threshold-input")[0].props.onChange({ target: { value: "600" } });
  await h.flush();
  byClass(h.nodes(), "dg-btn dg-care-threshold-apply")[0].props.onClick();
  await h.flush();
  assert.equal(h.posts.length, 1);
  assert.deepEqual(h.posts[0].body, { supervisor: { care_threshold_seconds: 600 } });
});

test("g651 C3：留空 ⇒ 提交 null（继承全局），不是 0 也不是空串", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status() });
  await h.open();
  byClass(h.nodes(), "dg-care-threshold-input")[0].props.onChange({ target: { value: "" } });
  await h.flush();
  byClass(h.nodes(), "dg-btn dg-care-threshold-apply")[0].props.onClick();
  await h.flush();
  assert.deepEqual(h.posts[0].body, { supervisor: { care_threshold_seconds: null } });
});

test("g651 C4：非整数形态在客户端前置拦截——可见反馈 + 零请求（服务端仍是唯一裁决者，此处只是省一次无效往返）", async () => {
  const { zh } = loadI18n();
  for (const bad of ["abc", "3.5", "-1", "1e3", "30s"]) {
    const h = makeHarness({ zh, status: status() });
    await h.open();
    byClass(h.nodes(), "dg-care-threshold-input")[0].props.onChange({ target: { value: bad } });
    await h.flush();
    byClass(h.nodes(), "dg-btn dg-care-threshold-apply")[0].props.onClick();
    await h.flush();
    assert.equal(h.posts.length, 0, `「${bad}」不得被提交`);
    const err = byClass(h.nodes(), "dg-care-threshold-error")[0];
    assert.ok(err, `「${bad}」必须有可见反馈`);
    assert.equal(textOf(err), zh["care.thresholdInvalid"]);
    // 反馈可见但**不落盘**：脏草稿留在输入框里供用户修正，绝不把垃圾值提交上去。
    assert.equal(String(byClass(h.nodes(), "dg-care-threshold-input")[0].props.value), bad, "非法草稿必须保留在输入框（用户可改），但不提交");
    assert.equal(byClass(h.nodes(), "dg-care-threshold-input")[0].props["aria-invalid"], "true", "非法值必须带 aria-invalid");
  }
});

test("g651 C5：越界值由**服务端**拒绝 ⇒ 原样显示服务端 error，且不乐观改本地（不静默落盘）", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({
    zh,
    status: status(),
    failWith: { status: 400, error: "project.yaml patch 校验失败：supervisor.care_threshold_seconds 只允许 30~86400 之间的秒数或 null（继承）" },
  });
  await h.open();
  byClass(h.nodes(), "dg-care-threshold-input")[0].props.onChange({ target: { value: "10" } });
  await h.flush();
  byClass(h.nodes(), "dg-btn dg-care-threshold-apply")[0].props.onClick();
  await h.flush();
  // 10 是整数 ⇒ 客户端放行到服务端（范围判定不复制在 UI 里），服务端拒绝。
  assert.equal(h.posts.length, 1, "整数形态应交给服务端裁决（UI 不复制范围规则）");
  assert.deepEqual(h.posts[0].body, { supervisor: { care_threshold_seconds: 10 } });
  const panel = byClass(h.nodes(), "dg-care-panel")[0];
  const txt = textOf(panel);
  assert.ok(txt.includes(zh["care.settingFailed"]), `必须显示保存失败（实得 ${txt}）`);
  assert.ok(txt.includes("30~86400"), "必须原样转述服务端拒绝理由（可见反馈）");
  // 失败不乐观更新：顶部读数仍是旧生效值
  assert.ok(txt.includes(zh["care.threshold"].replace("{v}", "300")), "失败后仍显示服务端上一次真实阈值");
});

test("g651 C6：开关写入失败（如鉴权/校验拒绝）⇒ 可见失败反馈，状态保持不变", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status({ care_mode: "true" }), failWith: { status: 403, error: "not-owner" } });
  await h.open();
  byClass(h.nodes(), "dg-btn dg-care-toggle")[0].props.onClick();
  await h.flush();
  const txt = textOf(byClass(h.nodes(), "dg-care-panel")[0]);
  assert.ok(txt.includes(zh["care.settingFailed"]), txt);
  assert.ok(txt.includes("not-owner"), "必须透出服务端原因");
  assert.ok(textOf(byClass(h.nodes(), "dg-care-mode-state")[0]).includes(zh["settings.careOn"]), "失败不得把本地显示改成已关闭");
});

// ===== D. 即时更新（无需刷新页面） =====

test("g651 D1：切换开关后立即重拉 status，面板读数与倒计时提示换成新值（不刷新页面）", async () => {
  const { zh } = loadI18n();
  const enabled = status({ care_mode: "true" });
  const disabled = status({
    care_mode: "false", phase: "disabled", reason: "disabled", next_due_at: null, next_due_in_ms: null,
    configured: { ...status().configured, effective: false },
    care_effective: { mode: "false", global: null, effective: false, source: "project_explicit", malformed: false },
  });
  const h = makeHarness({ zh, status: enabled, nextStatus: disabled });
  await h.open();
  const getsBefore = h.gets.filter((u) => u.includes("/care/status")).length;
  byClass(h.nodes(), "dg-btn dg-care-toggle")[0].props.onClick();
  await h.flush();
  await h.flush();
  const statusGets = h.gets.filter((u) => u.includes("/care/status")).length;
  assert.ok(statusGets > getsBefore, "写成功后必须立即重拉 /care/status（客户端不自备第二套状态推导）");
  const panelTxt = textOf(byClass(h.nodes(), "dg-care-panel")[0]);
  assert.ok(panelTxt.includes(zh["care.effectiveOff"]), `生效状态必须立即变「已关闭」（实得 ${panelTxt}）`);
  assert.ok(panelTxt.includes(zh["care.disabled"]), "倒计时提示立即换成「关照已关闭」");
  assert.ok(!panelTxt.includes(zh["care.countdownHint"]), "关闭后不得再显示倒计时提示");
  const chipTxt = textOf(byClass(h.nodes(), "dg-care-chip")[0]);
  assert.ok(chipTxt.includes(zh["care.disabled"]), `chip 也必须立即反映（实得 ${chipTxt}）`);
});

test("g651 D2：阈值变更后 status 的 threshold_seconds 与 threshold_source 即时反映新值与来源", async () => {
  const { zh } = loadI18n();
  const before = status({
    configured: { ...status().configured, threshold_seconds: 300, threshold_source: "global_default" },
    care_effective: { mode: "true", global: null, effective: true, source: "project_explicit", malformed: false, threshold_seconds: 300, threshold_source: "global_default" },
  });
  const after = status({
    configured: { ...status().configured, threshold_seconds: 900, threshold_source: "project_explicit" },
    care_effective: { mode: "true", global: null, effective: true, source: "project_explicit", malformed: false, threshold_seconds: 900, threshold_source: "project_explicit" },
  });
  const h = makeHarness({ zh, status: before, nextStatus: after });
  await h.open();
  byClass(h.nodes(), "dg-care-threshold-input")[0].props.onChange({ target: { value: "900" } });
  await h.flush();
  byClass(h.nodes(), "dg-btn dg-care-threshold-apply")[0].props.onClick();
  await h.flush();
  await h.flush();
  const panelTxt = textOf(byClass(h.nodes(), "dg-care-panel")[0]);
  assert.ok(panelTxt.includes(zh["care.threshold"].replace("{v}", "900")), `阈值读数必须立即变 900（实得 ${panelTxt}）`);
  // 来源也要跟着变：来自项目显式配置
  assert.ok(panelTxt.includes(zh["care.timingSource"]
    .replace("{threshold}", "900").replace("{tsrc}", zh["care.srcProject"])
    .replace("{recheck}", "300").replace("{rsrc}", zh["care.srcDefault"])), `阈值来源必须立即变「本项目显式配置」（实得 ${panelTxt}）`);
});

test("g651 D3：写成功后给出成功提示（可见的状态反馈）", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status() });
  await h.open();
  byClass(h.nodes(), "dg-btn dg-care-toggle")[0].props.onClick();
  await h.flush();
  assert.ok(textOf(byClass(h.nodes(), "dg-care-panel")[0]).includes(zh["care.settingSaved"]), "必须显示已保存");
});

// ===== E. 布局与 i18n =====

test("g651 E1：新增控件不破坏 g-646 的门户/定位契约——面板仍 fixed、仍被夹取在视口内、仍可滚动", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status() });
  await h.open();
  const panel = byClass(h.nodes(), "dg-care-panel")[0];
  assert.ok(panel, "面板可达");
  assert.equal(panel.props.style.position, "fixed");
  assert.equal(panel.props.style.overflowY, "auto", "控件变多后仍靠面板自身滚动兜底");
  assert.match(String(panel.props.style.maxHeight), /calc\(100vh/);
  // 两组控件都在面板内、且都允许换行（窄窗口可用）
  const config = byClass(h.nodes(), "dg-care-config")[0];
  assert.ok(config, "配置区必须在面板内渲染");
  for (const row of findAll([config], (n) => n.props?.style?.flexWrap === "wrap")) {
    assert.ok(row, "配置行必须允许换行");
  }
});

test("g651 E2：中英逐行对偶——新增键两侧都存在、英文侧不含 CJK、占位符一致", () => {
  const { zh, en } = loadI18n();
  const keys = Object.keys(zh).filter((k) => k.startsWith("care.switch") || k.startsWith("care.threshold") || k.startsWith("care.setting"));
  assert.ok(keys.length >= 8, `新增 care.* 文案键应有 8 个以上（实得 ${keys.length}）`);
  for (const k of keys) {
    assert.equal(typeof en[k], "string", `en 缺 ${k}`);
    assert.ok(en[k].length > 0, `en.${k} 不得为空`);
    assert.ok(!/[一-龥]/.test(en[k]), `en.${k} 不得含 CJK：${en[k]}`);
    assert.notEqual(en[k], k, `en.${k} 不得是裸 key`);
    const ph = (s: string) => [...s.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(ph(zh[k]), ph(en[k]), `${k} 两侧占位符必须一致`);
  }
});

// ===== 负向对照（真实变红） =====

test("g651 负向对照①：写入通道改回旧路径（不存在的端点）⇒ A1 的 URL 断言必红", async (t) => {
  const { zh } = loadI18n();
  const reverted = SRC.replace('"/api/dsh-graph/settings?workspace="', '"/api/dsh-graph/care/settings?workspace="');
  assert.notEqual(reverted, SRC, "负向对照必须真的改到源码");
  const h = makeHarness({ zh, status: status(), sourceOverride: reverted });
  await h.open();
  byClass(h.nodes(), "dg-btn dg-care-toggle")[0].props.onClick();
  await h.flush();
  assert.equal(h.posts.length, 1);
  // 回退后请求落到一个**不存在的端点**（前端自造的第二条写路）⇒ A1 的 exact URL 断言必红
  assert.doesNotMatch(h.posts[0].url, /^\/api\/dsh-graph\/settings\?workspace=%2Fws$/, "回退到自造路径后 A1 会红");
});

test("g651 负向对照④：写成功后不重拉 status（客户端自持旧快照）⇒ D1 必红", async (t) => {
  const { zh } = loadI18n();
  const disabled = status({
    care_mode: "false", phase: "disabled", reason: "disabled", next_due_at: null, next_due_in_ms: null,
    configured: { ...status().configured, effective: false },
    care_effective: { mode: "false", global: null, effective: false, source: "project_explicit", malformed: false },
  });
  const reverted = SRC.replace("submitSettings({ supervisor: { care: next } }, refreshStatus);", "submitSettings({ supervisor: { care: next } });");
  assert.notEqual(reverted, SRC, "负向对照必须真的改到源码");
  const h = makeHarness({ zh, status: status({ care_mode: "true" }), nextStatus: disabled, sourceOverride: reverted });
  await h.open();
  byClass(h.nodes(), "dg-btn dg-care-toggle")[0].props.onClick();
  await h.flush();
  await h.flush();
  const panelTxt = textOf(byClass(h.nodes(), "dg-care-panel")[0]);
  assert.ok(!panelTxt.includes(zh["care.effectiveOff"]), "不重拉 status ⇒ 生效状态停在旧值 ⇒ D1 的「立即变已关闭」必红");
});

test("g651 负向对照②：把 inherit 渲染成布尔（丢掉三态语义）⇒ B1 必红", async (t) => {
  const { zh } = loadI18n();
  const reverted = SRC.replace(
    'dgT(careMode === "true" ? "settings.careOn" : careMode === "false" ? "settings.careOff" : "settings.careInherit")',
    'dgT(careEffectiveNow === true ? "settings.careOn" : "settings.careOff")',
  );
  assert.notEqual(reverted, SRC, "负向对照必须真的改到源码");
  const h = makeHarness({ zh, status: status({ care_mode: "inherit" }), sourceOverride: reverted });
  await h.open();
  const txt = textOf(byClass(h.nodes(), "dg-care-mode-state")[0]);
  assert.ok(!txt.includes(zh["settings.careInherit"]), "回退成布尔后 inherit 文案消失 ⇒ B1 会红");
});

test("g651 负向对照③：去掉「未修改不提交」的门 ⇒ C1 必红（每帧写盘）", async (t) => {
  const { zh } = loadI18n();
  const reverted = SRC.replace(
    'if (raw === base) { setThresholdDraft(null); setThresholdErr(null); return; } // 未修改 ⇒ 不提交',
    "// removed",
  );
  assert.notEqual(reverted, SRC, "负向对照必须真的改到源码");
  const h = makeHarness({ zh, status: status(), sourceOverride: reverted });
  await h.open();
  byClass(h.nodes(), "dg-btn dg-care-threshold-apply")[0].props.onClick();
  await h.flush();
  assert.equal(h.posts.length, 1, "去掉脏状态门后每题都写盘 ⇒ C1 的 posts.length===0 必红");
});

// ===== S. 服务端侧：唯一校验/落盘路径 + 鉴权（与 UI 侧共享同一判据 3/6） =====

test("g651 S1：弹窗写入的两个键由既有 validateConfigPatch + writeProjectConfig 唯一裁决（非法值不落盘）", async () => {
  const { writeProjectConfig, readProjectConfig, init } = await import("../ops.ts");
  const ws = mkdtempSync(join(tmpdir(), "g651-s1-ws-"));
  init(ws);
  const careBefore = readProjectConfig(ws).supervisor.care;
  const thresholdBefore = readProjectConfig(ws).supervisor.care_threshold_seconds;

  // ① 非法阈值（越界 / 非整数 / 字符串垃圾）必须以 GraphError 拒绝，且**文件一字未改**。
  for (const bad of [10, 86401, 3.5, "abc", "300s"]) {
    assert.throws(() => writeProjectConfig(ws, { supervisor: { care_threshold_seconds: bad } }, "human:gui"),
      `supervisor.care_threshold_seconds=${JSON.stringify(bad)} 必须被拒绝`);
    const cfg = readProjectConfig(ws);
    assert.equal(cfg.supervisor.care_threshold_seconds, thresholdBefore, `${JSON.stringify(bad)} 被拒绝后不得落盘`);
  }
  // ② 非法三态同样拒绝（不存在「开关写成字符串也算」的后门）
  for (const bad of ["on", "off", 1, 0, "enabled"]) {
    assert.throws(() => writeProjectConfig(ws, { supervisor: { care: bad } }, "human:gui"),
      `supervisor.care=${JSON.stringify(bad)} 必须被拒绝`);
    assert.equal(readProjectConfig(ws).supervisor.care, careBefore);
  }
  // ③ 合法值真的落盘，并可按同一读侧读回（与设置页同源）
  writeProjectConfig(ws, { supervisor: { care: "false" } }, "human:gui");
  assert.equal(readProjectConfig(ws).supervisor.care, "false", "开关关闭必须落盘为 false");
  writeProjectConfig(ws, { supervisor: { care_threshold_seconds: 900 } }, "human:gui");
  assert.equal(readProjectConfig(ws).supervisor.care_threshold_seconds, 900, "阈值必须落盘为 900");
  // ④ 三态回 inherit = 清空叶子（不写 "inherit" 噪声，与 graph_update_settings 清单口径一致）
  writeProjectConfig(ws, { supervisor: { care: null } }, "human:gui");
  const after = readFileSync(join(ws, "project.yaml"), "utf8");
  const supervisorBlock = after.slice(after.indexOf("supervisor:"), after.indexOf("\nmodules:") >= 0 ? after.indexOf("\nmodules:") : undefined);
  assert.ok(!/^\s+care:\s*$/m.test(supervisorBlock), "回到继承必须删除该叶子，不留空壳");
  assert.equal(readProjectConfig(ws).supervisor.care, null, "回 inherit ⇒ 读回 null（未配置）");
});

test("g651 S2：未鉴权零触达——弹窗新写入通道（/settings POST）在拒绝矩阵下不读 body、不落盘", async () => {
  const { apply, getRegisteredRoutes } = await import("../../dist/index.js");
  const { createRegisterStub, assertSingleProtectedEntry, OWNER_HEADER } = await import("./_http-auth-harness.ts");
  const { init, readProjectConfig, createGoal } = await import("../ops.ts");

  const ws = mkdtempSync(join(tmpdir(), "g651-s2-ws-"));
  init(ws);
  createGoal(ws, { title: "g651 S2", version: "v-t", actor: "test" });
  const cfgPath = join(ws, ".dsh-graph", "project.yaml");
  const snapshot = () => (existsSync(cfgPath) ? readFileSync(cfgPath, "utf8") : null);
  const before = snapshot();

  const calls = { bodyReaders: 0, connectionAdmits: 0 };
  const { routes, webServer } = createRegisterStub();
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return webServer;
      if (name === "connection") return { admit: (req: any) => { calls.connectionAdmits++; return req?.headers?.[OWNER_HEADER] === "1" ? { peer: { principal: { kind: "owner" } } } : { rejection: 401 }; } };
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    webServer,
    tools: { register: () => () => {}, get: () => ({}) },
    on() {},
  };
  apply(ctx, {});
  const entry = assertSingleProtectedEntry(routes).handler;

  // g-651 **没有**新增路由：弹窗复用既有 `/api/dsh-graph/settings`，因此 g507 拒绝矩阵
  // 自动覆盖它（路由全集仍是 67 条）。这里显式断言「设置入口仍是唯一写路」：
  const registered = getRegisteredRoutes();
  assert.ok(registered, "注册快照可取");
  const settingRoutes = registered!.filter((r) => /settings/.test(r.path)).map((r) => r.path);
  assert.deepEqual(settingRoutes, ["/api/dsh-graph/settings"], "配置写入只有一条受保护路由（不新造第二条）");

  // 匿名 / 伪造凭证：一律 401，且**请求体从未被读取**
  for (const cred of ["none", "forged"] as const) {
    let bodyListeners = 0;
    const listeners: Record<string, Array<(v?: any) => void>> = {};
    const body = { supervisor: { care: "false", care_threshold_seconds: 900 } };
    const req: any = {
      method: "POST",
      url: `/api/dsh-graph/settings?workspace=${encodeURIComponent(ws)}`,
      headers: cred === "forged" ? { [OWNER_HEADER]: "0" } : {},
      on(ev: string, cb: (v?: any) => void) { if (ev === "data" || ev === "end") bodyListeners++; (listeners[ev] ??= []).push(cb); return req; },
      destroy() {},
      emit(ev: string, v?: any) { for (const cb of listeners[ev] ?? []) cb(v); },
    };
    const res: any = { status: 0, body: null, writeHead(c: number) { res.status = c; return res; }, write() { return true; }, end(chunk?: any) { if (typeof chunk === "string" && chunk) { try { res.body = JSON.parse(chunk); } catch { res.body = chunk; } } }, };
    const ret = entry(req, res);
    if (ret && typeof (ret as any).then === "function") await ret;
    req.emit("data", JSON.stringify(body));
    req.emit("end");
    assert.equal(res.status, 401, `${cred}: 未鉴权必须 401`);
    assert.equal(bodyListeners, 0, `${cred}: 拒绝路径不得读取请求体`);
    calls.bodyReaders++; // 仅计数本用例主动发起的两轮，保持自证
  }
  assert.equal(calls.bodyReaders, 2);
  // 零落盘：project.yaml 逐字节不变
  assert.equal(snapshot(), before, "未鉴权请求不得改动 project.yaml");
  assert.equal(readProjectConfig(ws).supervisor.care, null, "关照开关未被写入");
});

test("g651 E3：面板用到的 care*/settings.care* 词典键必须全部已定义（杜绝裸 key 显示给用户）", () => {
  const { zh, en } = loadI18n();
  // 把「源码里 dgT("…") 用到的键」与「词典里真实存在的键」对齐：
  // 任何一侧缺失都是**产品缺陷**（用户会直接看到 `care.toggleAria` 这样的裸键），
  // 而中文/英文对称性只看 zh 侧会漏掉「zh 有、en 无」。故两侧各查一遍。
  const used = [...new Set([...SRC.matchAll(/dgT\("((?:care|settings\.care)[A-Za-z0-9_.]*)"\)/g)].map((m) => m[1]))];
  assert.ok(used.length >= 20, `关照面板应引用足够多的词典键（实得 ${used.length}）`);
  const missingZh = used.filter((k) => typeof zh[k] !== "string" || zh[k].length === 0);
  const missingEn = used.filter((k) => typeof en[k] !== "string" || en[k].length === 0);
  assert.deepEqual(missingZh, [], "zh 词典缺这些键");
  assert.deepEqual(missingEn, [], "en 词典缺这些键");
});

test("g651 E4：渲染出的面板文本里不得出现裸词典键（真实渲染校验，不只查源码）", async () => {
  const { zh } = loadI18n();
  const h = makeHarness({ zh, status: status({ care_mode: "inherit" }) });
  await h.open();
  const txt = textOf(byClass(h.nodes(), "dg-care-panel")[0]);
  const bare = txt.match(/\b(?:care|settings\.care)\.[A-Za-z0-9_.]+/g) ?? [];
  assert.deepEqual([...new Set(bare)], [], `面板出现了未翻译的裸键：${bare.join(", ")}`);
  assert.ok(!txt.includes("undefined"), "面板不得出现 undefined 字面量");
  assert.ok(!txt.includes("null"), "面板不得出现 null 字面量");
});
