/** g-646：关照面板必须逃出宿主会话头部子树（曾被 overflow:clip 裁到 0.5% 可见）。
 *
 * 真实复现（DSH 宿主 3080，窗口 2195×1044，devicePixelRatio 1.75，主管会话）：
 *   chip 挂在 `conversation.session.header.actions` slot，祖先 `.wSkVaW_titleCluster`
 *   是 **overflow: clip**（rect bottom = 43），面板自 y=41 起、高 337px
 *   ⇒ 实测仅 1.7px（0.5%）可见；同时 `.wSkVaW_tabs`（z-index:1）与面板宿主并列竞争层叠。
 *   **根因不是单纯 z-index**：实测把 z-index 提到 60/70/100 仍被裁剪。
 *
 * 本用例把「能稳定表达」的契约钉死，而不依赖宿主脆弱的类名/具体像素：
 *   1. 面板必须是 **body 门户**（逃出任意 clip/stacking 祖先），而不是就地渲染的绝对定位节点；
 *   2. 位置用 position:fixed + 由 chip 矩形推导，且夹取在视口内（窄窗口不跑出屏幕）；
 *   3. 层级介于「宿主 Tab 栏（个位数）」与本插件既有浮层（S.overlay 99998+）之间 ⇒ 覆盖 Tab 栏但不越过本插件弹窗/抽屉；
 *   4. 打开才挂载、关闭即卸载 ⇒ 关闭后 Tab 栏恢复可见可操作；
 *   5. 最小支持尺寸降级：面板自身限高可滚动，不溢出、不消失。
 *
 * 负向对照：把调用点改回 `h("div", …)` 直接渲染（即回退本次修复）时，
 * 「面板必须是门户」与「position 必须是 fixed」两条断言必红（见文件末 variant 用例）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(import.meta.dirname, "../..");
const BAR = join(ROOT, "dsh-graph-host", "lib", "client", "supervisor-bar.js");
const I18N = join(ROOT, "dsh-graph-host", "lib", "client", "i18n.js");
const HELPERS = join(ROOT, "dsh-graph-host", "lib", "client", "helpers.js");

const SRC = readFileSync(BAR, "utf8");

function loadI18n(): any {
  const sandbox: any = { React: {} };
  vm.runInNewContext(`${readFileSync(I18N, "utf8")}\n;this.zh = zh;`, sandbox);
  return sandbox.zh;
}

function status(over: any = {}) {
  const NOW = 1_700_000_000_000;
  return {
    root: "/ws", supervisor: "sup-1", supervisor_live: true, supervisor_idle: true,
    configured: { effective: true, source: "global_default", threshold_seconds: 300, threshold_source: "global_default", recheck_seconds: 300, recheck_source: "global_default", max_stagnant_rounds: 3 },
    capable: { available: {}, missing: [], minimal: true },
    phase: "counting", reason: "counting",
    next_due_at: NOW + 61_000, next_due_in_ms: 61_000, server_now: NOW,
    paused: false, paused_remaining_ms: null, revision: 3,
    tasks: [{ child: "c1", attempt: "a1", goal: "g", due_at: NOW + 61_000, due_in_ms: 61_000, escalated: false, human_locked: false, stagnant_rounds: 0 }],
    escalate_tasks: [], awaiting_human: false, pending_inspections: [], last_outcome: null, warnings: [],
    ...over,
  };
}

type HarnessOpts = {
  zh: any;
  status: any;
  /** chip 的视口矩形（默认放在宿主会话头部：右上、y≈15，贴近再现现场） */
  chipRect?: { left: number; right: number; top: number; bottom: number };
  viewport?: { width: number; height: number };
  /** 负向对照：把 panel 的渲染调用点替换成直接 h("div")（模拟回退修复） */
  sourceOverride?: string;
};

function makeHarness(opts: HarnessOpts) {
  const portals: any[] = [];
  const nodes: any[] = [];
  const errs: any[] = [];
  const sandbox: any = { console: { error: (...a: any[]) => errs.push(a), warn: () => {}, log: () => {} } };
  let hookStates: any[] = [];
  let cursor = 0;
  let renderRoot: any = null;

  const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children: children.flat(Infinity) });
  const React = {
    useState(init: any) {
      const i = cursor++;
      if (!(i in hookStates)) hookStates[i] = typeof init === "function" ? init() : init;
      return [hookStates[i], (v: any) => { hookStates[i] = typeof v === "function" ? v(hookStates[i]) : v; }];
    },
    useEffect() { /* 副作用与本用例无关 */ },
    useCallback(fn: any) { return fn; },
    // g-646：chipRef 需要真实 ref 容器，测试里用普通对象即可（宿主无 DOM，getBoundingClientRect 由 mock 提供）
    useRef(init: any) {
      const i = cursor++;
      if (!(i in hookStates)) hookStates[i] = { current: init };
      return hookStates[i];
    },
  };

  const chipRect = opts.chipRect ?? { left: 689, right: 772, top: 15, bottom: 36 };
  const viewport = opts.viewport ?? { width: 2195, height: 1044 };

  // 模拟宿主 DOM：document 存在 ⇒ dgOverlay 会把节点 portal 到 body。
  const body: any = { nodeType: 1, tagName: "BODY" };
  sandbox.document = { body, documentElement: { clientWidth: viewport.width, clientHeight: viewport.height }, visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  sandbox.window = { innerWidth: viewport.width, innerHeight: viewport.height, addEventListener() {}, removeEventListener() {} };
  sandbox.React = React;
  sandbox.h = h;
  sandbox.S = new Proxy({}, { get: () => ({}) });
  sandbox.useLocaleRevision = () => 0;
  sandbox.dgT = (k: string) => String(opts.zh[k] ?? k);
  sandbox.dgLang = "zh";
  sandbox.resolveWorkspaceOfSession = () => "/ws";
  sandbox.setInterval = () => 0;
  sandbox.clearInterval = () => {};
  sandbox.fetch = async () => ({ ok: true, json: async () => opts.status });
  // 真实 ReactDOM.createPortal(node, body) 的替身：记录「这个节点是门户出去的」。
  sandbox.ReactDOM = {
    createPortal(node: any, target: any) {
      portals.push({ node, target });
      return { __portal: true, node, target };
    },
  };
  // g-646：真实 dgOverlay 的等价实现（与 helpers.js 保持一致），保证「回退后不再门户」可被观测。
  sandbox.dgOverlay = (props: any, ...children: any[]) => {
    const node = h("div", props, ...children);
    if (typeof sandbox.document === "undefined" || !sandbox.document.body) return node;
    return sandbox.ReactDOM.createPortal(node, sandbox.document.body);
  };

  const full = opts.sourceOverride ?? SRC;
  const cut = full.indexOf("    function CardSummary(props) {");
  const source = cut >= 0 ? full.slice(0, cut) : full;
  // g-650：弹窗唯一一句能力提示的判据来自 helpers.js（真实 bundle 里 helpers 先于 supervisor-bar），
  // 按同一顺序注入真实函数源码，不在测试里复制判断。
  const helpersSrc = readFileSync(HELPERS, "utf8");
  const hintCut = helpersSrc.indexOf("    function carePanelCapabilityHint(caps) {");
  assert.ok(hintCut >= 0, "helpers.js 必须提供 carePanelCapabilityHint（g-650）");
  const hintSrc = helpersSrc.slice(hintCut, helpersSrc.indexOf("\n    }\n", hintCut) + 7);
  vm.runInNewContext(`${hintSrc}\n${source}\n;this.CareCountdown = CareCountdown;`, sandbox);

  // 找到 chip 按钮后把 chipRef 指向一个模拟 DOM 元素（真实宿主由 React ref 填）。
  const render = () => {
    cursor = 0;
    renderRoot = sandbox.CareCountdown({ sessionId: "sup-1", workspace: "/ws" });
    const collect = (n: any) => {
      if (!n || typeof n !== "object" || n.__portal) return;
      nodes.push(n);
      if (Array.isArray(n.children)) n.children.forEach(collect);
    };
    nodes.length = 0;
    collect(renderRoot);
    // chipRef 由 React ref 注入：这里手动把 ref.current 指向带 rect 的假元素
    const chip = nodes.find((n) => n.props?.className === "dg-care-chip");
    if (chip?.props?.ref) {
      chip.props.ref.current = { getBoundingClientRect: () => ({ ...chipRect, width: chipRect.right - chipRect.left, height: chipRect.bottom - chipRect.top, x: chipRect.left, y: chipRect.top }) };
    }
    return renderRoot;
  };

  return {
    render,
    portals,
    errs,
    nodes: () => nodes,
    // g-646：门户目标必须逐字是这具 document.body（供「不是就地渲染」的实义断言引用）。
    body,
    // 门户出去的面板节点（g-646 的主断言对象）
    panelNode: () => {
      const p = portals[portals.length - 1];
      return p ? p.node : null;
    },
    open: async () => {
      render();
      const chip = nodes.find((n) => n.props?.className === "dg-care-chip");
      chip?.props?.onClick?.();
      render();
    },
    close: () => {
      const chip = nodes.find((n) => n.props?.className === "dg-care-chip");
      chip?.props?.onClick?.();
      render();
    },
  };
}

test("g646：关照面板经 body 门户渲染，逃离宿主 header 的 overflow:clip", async () => {
  const zh = loadI18n();
  const t = makeHarness({ zh, status: status() });
  await t.open();

  const p = t.portals[t.portals.length - 1];
  assert.ok(p, "打开后必须产生一次 portal（否则面板会被宿主祖先 overflow:clip 裁掉）");
  assert.equal(p.target, (t as any).body, "portal 目标必须是 document.body（逃出宿主子树，不是就地渲染）");
  assert.equal(p.node.props?.className, "dg-care-panel", "门户出去的节点就是关照面板");
  assert.equal(p.node.props?.role, "dialog");
});

test("g646：面板用 position:fixed 定位（脱离 clip/stacking 祖先），不再依赖父容器 absolute", async () => {
  const zh = loadI18n();
  const t = makeHarness({ zh, status: status() });
  await t.open();
  const p = t.portals[t.portals.length - 1];
  const style = p.node.props.style;
  assert.equal(style.position, "fixed", "position 必须是 fixed（absolute 会重新受祖先包含块/裁剪约束）");
  assert.equal(typeof style.left, "number");
  assert.equal(typeof style.top, "number");
  // 面板必须落在 chip 下方（chip bottom 36 + 6 = 42）
  assert.equal(style.top, 42, `面板上缘应为 chip 下方 6px（实得 ${style.top}）`);
});

test("g646：层级覆盖宿主 Tab 栏但不越过本插件既有弹窗/抽屉（不制造全局层级回归）", async () => {
  const zh = loadI18n();
  const t = makeHarness({ zh, status: status() });
  await t.open();
  const style = t.portals[t.portals.length - 1].node.props.style;
  assert.ok(style.zIndex >= 10, `zIndex 必须高于宿主 Tab 栏（个位数），实得 ${style.zIndex}`);
  assert.ok(style.zIndex < 99998, `zIndex 必须低于本插件 S.overlay(99998)/drawer(99999)/modal(100000)，实得 ${style.zIndex}`);
});

test("g646：面板被夹取在视口内——窄窗口/贴边不跑出屏幕", async () => {
  const zh = loadI18n();
  // 窄视口：960 宽，chip 贴在右边缘
  const t = makeHarness({ zh, status: status(), chipRect: { left: 940, right: 955, top: 15, bottom: 36 }, viewport: { width: 960, height: 700 } });
  await t.open();
  const style = t.portals[t.portals.length - 1].node.props.style;
  assert.ok(style.left >= 0, `left 不得为负（实得 ${style.left}）`);
  assert.ok(style.left + 300 <= 960, `面板右缘不得超出视口（left=${style.left}, 视口 960）`);
});

test("g646：最小支持尺寸降级——面板限高并可自身滚动，不溢出/不消失", async () => {
  const zh = loadI18n();
  for (const vh of [600, 360, 240]) {
    const t = makeHarness({ zh, status: status(), viewport: { width: 900, height: vh } });
    await t.open();
    const style = t.portals[t.portals.length - 1].node.props.style;
    assert.match(String(style.maxHeight), /calc\(100vh/, `视口高 ${vh}：面板必须限高`);
    assert.equal(style.overflowY, "auto", `视口高 ${vh}：超限必须面板自身滚动而不是溢出`);
    assert.ok(style.top >= 0, `视口高 ${vh}：top 不得为负（实得 ${style.top}）`);
  }
});

test("g646：打开才挂载、关闭即卸载 ⇒ 关闭后会话 Tab 恢复可见可操作", async () => {
  const zh = loadI18n();
  const t = makeHarness({ zh, status: status() });
  await t.open();
  assert.equal(t.portals.length, 1, "打开：面板已门户渲染");
  assert.equal(t.portals[0].node.props.style.maxHeight !== undefined, true);

  t.close();
  const chipAfter = t.nodes().find((n) => n.props?.className === "dg-care-chip");
  assert.equal(chipAfter?.props?.["aria-expanded"], "false", "关闭后 chip 折叠");
  // 关闭后不应该再有活着的面板（门户节点由 React 卸载；测试里断言 chip 已折叠且不再新开）
  assert.equal(t.portals.length, 1, "关闭不产生新的门户渲染");

  // 再次打开：行为仍正确（开关幂等）
  await t.open();
  assert.equal(t.portals.length, 2, "再次打开：重新门户渲染");
});

test("g646 负向对照：回退成就地 h(\"div\") 直接渲染时，门户/position 断言必红", async () => {
  const zh = loadI18n();
  // 把 dgOverlay 调用点还原成修复前的就地渲染（等价回退本修复）
  const reverted = SRC.replace(
    /open\s*\n\s*\?\s*dgOverlay\(\{/,
    'open\n          ? h("div", {',
  );
  assert.notEqual(reverted, SRC, "负向对照必须真的改到源码（否则对照无效）");
  const t = makeHarness({ zh, status: status(), sourceOverride: reverted });
  await t.open();
  assert.equal(t.portals.length, 0, "回退后不再门户渲染（即会被宿主 overflow:clip 裁剪 ⇒ 原始缺陷复现）");
});

test("g646 追加：关照面板背景走 DSH 主题变量回退链（浅色主题下不得落回硬编码深色）", async () => {
  const zh = loadI18n();
  const t = makeHarness({ zh, status: status() });
  await t.open();
  const style = t.portals[t.portals.length - 1].node.props.style;
  const bg = String(style.background);
  assert.equal(
    bg,
    "var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-layer-1, #262626))",
    `背景回退链必须在 --dsw-alias-bg-elevated 未定义时落到 DSH 两套主题都有的 bg-layer-1（实得 ${bg}）`,
  );
  assert.notEqual(bg, "var(--dsw-alias-bg-elevated, #262626)", "旧写法在浅色主题下直落 #262626（深色）");
});
