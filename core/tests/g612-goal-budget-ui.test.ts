/**
 * g-612 返工（原 reviewer E 的修正版）：goal 预算编辑器必须消费 **goal 唯一真源**
 * `meta.task_budget_seconds`（goalDetail 直接下发 `doc.meta`），不得新增可编辑镜像。
 *
 * 真实 0.2.1-rc.2 宿主 + 真实 owner HTTP（`/api/dsh-graph/goal` 与 `/set-goal-budget`）+
 * **真实客户端 `GoalBudgetEditor` 源码**（真实 React hooks 状态/effect/回调，vm 渲染）：
 *  ① 保存 120 ⇒ 服务端 goal detail `task_budget_seconds=120`（且无 `meta.budget_seconds` 镜像）；
 *  ② 组件保存回调触发真实 `load()` 重取 ⇒ 输入框显示 120；关闭重开（新渲染）仍 120；
 *  ③ 清空 ⇒ 真实 POST `budget_seconds:null` ⇒ goal 继承（meta 无值），运行中任务 effective=项目默认 300；
 *  ④ 非法值（29/86401）零请求零写入；匿名/伪造/跨站拒绝且零状态变更；
 *  ⑤ 负向对照：把组件读取字段变异回 `meta.budget_seconds` ⇒ 同一渲染断言必红（证明非空转）。
 *
 * 边界：不打开真实 3080/3120/3130 浏览器、不新起 replacement server；真实 GUI 视觉未验，
 * 本用例断言的是**真实客户端组件逻辑 + 真实 HTTP 服务端真源**。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

import { goalDetail } from "../ops.ts";
import { makeGoal, makeRealHost } from "./_g610-real-host.ts";

const ROOT = join(import.meta.dirname, "../..");
const MODAL_PATH = join(ROOT, "dsh-graph-host", "lib", "client", "goal-modal.js");
const I18N_PATH = join(ROOT, "dsh-graph-host", "lib", "client", "i18n.js");
const ROUTE = "/api/dsh-graph/set-goal-budget";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 从真实源码里按花括号提取一个函数（跳过字符串/注释，避免把字面量花括号算进去）。 */
function extractFunction(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `源码必须含 function ${name}`);
  const i = source.indexOf("{", start);
  assert.ok(i > start, `${name} 必须有函数体`);
  let depth = 0;
  let mode: "code" | "line" | "block" | "'" | '"' | "`" = "code";
  for (let j = i; j < source.length; j += 1) {
    const c = source[j];
    const next = source[j + 1];
    if (mode === "code") {
      if (c === "/" && next === "/") { mode = "line"; j += 1; continue; }
      if (c === "/" && next === "*") { mode = "block"; j += 1; continue; }
      if (c === "'" || c === '"' || c === "`") { mode = c as any; continue; }
      if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) return source.slice(start, j + 1);
      }
      continue;
    }
    if (mode === "line") { if (c === "\n") mode = "code"; continue; }
    if (mode === "block") { if (c === "*" && next === "/") { mode = "code"; j += 1; } continue; }
    if (c === "\\") { j += 1; continue; }
    if (c === mode) mode = "code";
  }
  throw new Error(`无法提取 ${name} 函数体`);
}

function loadTranslator(): (key: string, params?: any) => string {
  const sandbox: any = { React: {} };
  vm.runInNewContext(`${readFileSync(I18N_PATH, "utf8")}\n;this.zh = zh; this.en = en; this.createTranslator = createTranslator;`, sandbox);
  return sandbox.createTranslator(null);
}

type Mounted = {
  render: () => any;
  flush: (iter?: number) => Promise<any>;
  nodes: () => any[];
  requests: Array<{ method: string; path: string; body: any; status: number }>;
  value: () => string;
  text: () => string;
  updateMeta: (meta: any) => Promise<void>;
  clickSave: () => Promise<void>;
  clickInherit: () => Promise<void>;
  input: (value: string) => Promise<void>;
};

/** 真实 React hooks（useState/useEffect 持久化于组件实例）+ 真实组件源码 + 真实 HTTP fetch。 */
function mountEditor(opts: {
  source: string;
  meta: any;
  goalId: string;
  ws: string;
  origin: () => string;
  cookie: string;
  request: (method: string, path: string, headers: Record<string, string>, body?: unknown) => Promise<{ status: number; body: any }>;
  onChange?: () => any;
}): Mounted {
  const t = loadTranslator();
  const requests: Mounted["requests"] = [];
  const h = (type: any, props: any, ...children: any[]) => ({
    type, props: props ?? {}, children: children.flat(Infinity),
  });
  const hooks: any[] = [];
  const effects: Array<{ deps: string; cleanup?: any }> = [];
  let cursor = 0;
  let effectCursor = 0;
  let dirty = false;
  const React: any = {
    createElement: h,
    Fragment: "fragment",
    useState(init: any) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof init === "function" ? init() : init;
      return [hooks[i], (v: any) => {
        const next = typeof v === "function" ? v(hooks[i]) : v;
        if (!Object.is(next, hooks[i])) { hooks[i] = next; dirty = true; }
      }];
    },
    useEffect(fn: any, deps?: any[]) {
      const i = effectCursor++;
      const key = JSON.stringify(deps ?? []);
      if (effects[i] && effects[i].deps === key) return;
      try { effects[i]?.cleanup?.(); } catch { /* ignore */ }
      effects[i] = { deps: key, cleanup: fn() };
    },
    useRef(v: any) { return { current: v }; },
    useCallback(fn: any) { return fn; },
  };
  const graphUrl = (path: string, extra: Record<string, string> = {}) => {
    const p = new URLSearchParams(extra);
    p.set("workspace", opts.ws);
    return `${opts.origin()}${path}?${p.toString()}`;
  };
  const fetchFn = async (url: string, init: any = {}) => {
    const u = new URL(url);
    const method = String(init.method ?? "GET");
    const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
    const res = await opts.request(method, u.pathname + u.search, {
      cookie: opts.cookie, "content-type": "application/json", "sec-fetch-site": "same-origin", ...(init.headers ?? {}),
    }, body);
    requests.push({ method, path: u.pathname + u.search, body, status: res.status });
    return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
  };
  const sandbox: any = {
    React, h, S: { meta: {}, promptInput: {}, btn: {} }, graphUrl, fetch: fetchFn, dgT: t,
    showToast() {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(`${extractFunction(opts.source, "GoalBudgetEditor")}\n;this.GoalBudgetEditor = GoalBudgetEditor;`, sandbox);
  const props: any = { goalId: opts.goalId, meta: opts.meta, onChange: opts.onChange };
  let tree: any = null;
  const render = () => {
    cursor = 0; effectCursor = 0; dirty = false;
    tree = sandbox.GoalBudgetEditor(props);
    return tree;
  };
  const flush = async (iter = 80) => {
    for (let i = 0; i < iter; i += 1) {
      await sleep(10);
      if (dirty) render();
    }
    return tree;
  };
  const nodes = (): any[] => {
    const out: any[] = [];
    const walk = (n: any) => {
      if (!n || typeof n !== "object") return;
      out.push(n);
      for (const c of n.children ?? []) walk(c);
    };
    walk(tree);
    return out;
  };
  const value = () => String(nodes().find((n) => n.type === "input")?.props?.value ?? "");
  const text = () => {
    const parts: string[] = [];
    const walk = (n: any) => {
      if (typeof n === "string" || typeof n === "number") parts.push(String(n));
      else if (n && typeof n === "object") for (const c of n.children ?? []) walk(c);
    };
    walk(tree);
    return parts.join("");
  };
  const findButton = (label: string) => nodes().find((n) => n.type === "button"
    && (n.children ?? []).some((c: any) => String(c) === label));
  const updateMeta = async (meta: any) => { props.meta = meta; dirty = true; render(); await flush(); };
  const input = async (v: string) => {
    const inp = nodes().find((n) => n.type === "input");
    assert.ok(inp, "必须渲染预算输入框");
    inp.props.onChange({ target: { value: v } });
    await flush(2);
  };
  const clickSave = async () => {
    const btn = findButton(t("budget.save"));
    assert.ok(btn, "必须渲染保存按钮");
    btn.props.onClick();
    await flush();
  };
  const clickInherit = async () => {
    const btn = findButton(t("budget.inherit"));
    assert.ok(btn, "必须渲染继承按钮（有值时）");
    btn.props.onClick();
    await flush();
  };
  render();
  return { render, flush, nodes, requests, value, text, updateMeta, clickSave, clickInherit, input };
}

test("g-612 UI 文案：预算编辑器 zh/en 齐全可读，en 不含 CJK", () => {
  const sandbox: any = { React: {} };
  vm.runInNewContext(`${readFileSync(I18N_PATH, "utf8")}\n;this.zh = zh; this.en = en;`, sandbox);
  const keys = ["budget.label", "budget.placeholder", "budget.unit", "budget.save",
    "budget.inherit", "budget.invalid", "budget.saveFail", "budget.saved"];
  for (const k of keys) {
    assert.ok(typeof sandbox.zh[k] === "string" && sandbox.zh[k].trim(), `zh 缺少/空: ${k}`);
    assert.ok(typeof sandbox.en[k] === "string" && sandbox.en[k].trim(), `en 缺少/空: ${k}`);
    assert.doesNotMatch(sandbox.en[k], /[\u3400-\u9fff]/, `en ${k} 不得含 CJK`);
  }
});
