/**
 * g-736：目标描述编辑窗口的图片附件（拖入 / 粘贴 / 选择文件）——复用既有附件链路。
 *
 * 覆盖（按判据）：
 *   A. 上传纯函数：文件名归一为 proof/<goal>/<stem>-<stamp>.<ext>（中文/空格/非法字符归一，
 *      不接受非位图）；`uploadGoalImageAttachment` 走 POST /api/dsh-graph/store-attachment
 *      （原始二进制 + ?name=），返回服务端核定的 `{ok,name,ref}`；`insertAttachmentRef` 追加
 *      且幂等（已有引用不重复追加）。
 *   B. core 只读投影 `goalDetail.description_attachments`：复用 parseAttachmentRefs +
 *      attachmentInfoSafe（white-list 单一真源在 core）；越界/缺失引用降级而不抛错；
 *      `validate` 对描述里的缺失/不安全 @att 引用仍如实报告。
 *   C. 渲染级（真实 dist/lib/client.js + 迷你 React）：描述正文中 previewable 的 @att
 *      渲染为 `<img loading=lazy decoding=async>`（src 为同源 /api/dsh-graph/attachment），
 *      非图片仍是 `<a>` 链接；缺失图片给占位而不是 img。
 *   D. 编辑态源码契约：隐藏 file input（accept=image/*）、drag/drop、paste 与「添加图片」
 *      按钮都存在；插入引用后调用 set-description 落盘（同一保存入口）；i18n 文案 zh/en 对称、
 *      en 零 CJK；build-client.sh 的 PARTS 含 attachment-upload 且排在 goal-modal 之前。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
  init,
  createGoal,
  storeAttachment,
  setGoalDescription,
  goalDetail,
  validate,
  attachmentInfo,
  attachmentsDir,
  withCaseInsensitiveVolumeForTesting,
} from "../ops.ts";
import {
  isGoalAttachmentImage,
  goalAttachmentName,
  insertAttachmentRef,
  uploadGoalImageAttachment,
  goalAttachmentImageExt,
} from "../../dsh-graph-host/lib/client/attachment-upload.js";

const rootDir = join(import.meta.dirname, "../..");
const clientDir = join(rootDir, "dsh-graph-host/lib/client");
const readClient = (name: string) => readFileSync(join(clientDir, `${name}.js`), "utf8");
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-g736-"));
  init(dir);
  return dir;
}

function loadI18n() {
  const sandbox: any = { React: {} };
  vm.runInNewContext(readClient("i18n") + "; this.zh = zh; this.en = en;", sandbox);
  return { zh: sandbox.zh as Record<string, string>, en: sandbox.en as Record<string, string> };
}

// ---------------------------------------------------------------------------
// A. 上传纯函数
// ---------------------------------------------------------------------------

test("g-736 A1：图片类型判定只认位图白名单（非图片拒绝）", () => {
  assert.equal(isGoalAttachmentImage({ name: "shot.PNG" }), true);
  assert.equal(isGoalAttachmentImage({ name: "a.jpg" }), true);
  assert.equal(isGoalAttachmentImage({ name: "a.jpeg" }), true);
  assert.equal(isGoalAttachmentImage({ name: "a.gif" }), true);
  assert.equal(isGoalAttachmentImage({ name: "a.webp" }), true);
  assert.equal(isGoalAttachmentImage({ name: "a.svg" }), false, "svg 不安全（强制下载、不内联）");
  assert.equal(isGoalAttachmentImage({ name: "a.html" }), false);
  assert.equal(isGoalAttachmentImage({ name: "a.md" }), false);
  // 无后缀但 MIME 为位图时按 MIME 补
  assert.equal(isGoalAttachmentImage({ name: "paste", type: "image/png" }), true);
  assert.equal(isGoalAttachmentImage({ name: "paste", type: "application/pdf" }), false);
  assert.equal(goalAttachmentImageExt("a.PNG"), "png");
  assert.equal(goalAttachmentImageExt("noext"), "");
});

test("g-736 A2：goalAttachmentName 归一到 proof/<goal>/ 且只含安全字符", () => {
  const n = goalAttachmentName("g-1", "我的 截图 (1).PNG", "123");
  assert.equal(n, "proof/g-1/1-123.png", "中文/空格/括号归为 -，扩展名小写");
  assert.match(n, /^proof\/g-1\/[A-Za-z0-9._-]+\.png$/);
  // 空基名回退 image
  assert.equal(goalAttachmentName("g-1", ".png", "9"), "proof/g-1/image-9.png");
  // 目录分隔符归一：只取末段
  assert.equal(goalAttachmentName("g-1", "dir\\sub\\shot.png", "7"), "proof/g-1/shot-7.png");
  // goalId 非法字符归一
  const g = goalAttachmentName("g/x y", "a.png", "5");
  assert.match(g, /^proof\/g-x-y\/a-5\.png$/);
  assert.doesNotMatch(goalAttachmentName("g-1", "a b c.png", "1"), /[^A-Za-z0-9._/~-]/);
});

test("g-736 A3：insertAttachmentRef 追加到文本且幂等", () => {
  assert.equal(insertAttachmentRef("", "@att/proof/g-1/a.png"), "@att/proof/g-1/a.png");
  assert.equal(insertAttachmentRef("正文", "@att/x.png"), "正文\n@att/x.png");
  assert.equal(insertAttachmentRef("正文 @att/x.png", "@att/x.png"), "正文 @att/x.png", "已有不重复");
  assert.equal(insertAttachmentRef("正文\n\n", "@att/x.png"), "正文\n@att/x.png", "去掉尾空白再追加");
});

test("g-736 A4：uploadGoalImageAttachment 走 store-attachment（二进制 + ?name=）并回传 ref", async () => {
  const calls: Array<{ url: string; init: any }> = [];
  const prevFetch = globalThis.fetch;
  const prevGraphUrl = (globalThis as any).graphUrl;
  (globalThis as any).graphUrl = (p: string) => p + "?workspace=%2Fws";
  (globalThis as any).fetch = async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return { json: async () => ({ ok: true, name: "proof/g-1/shot-1.png", ref: "@att/proof/g-1/shot-1.png", digest: "d" }) };
  };
  try {
    const blob = { name: "shot.png", arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
    const r = await uploadGoalImageAttachment("g-1", blob, { stamp: "1" });
    assert.equal(r.ok, true, "成功回包");
    assert.equal(r.name, "proof/g-1/shot-1.png");
    assert.equal(r.ref, "@att/proof/g-1/shot-1.png");
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/api\/dsh-graph\/store-attachment\?workspace=%2Fws&name=proof%2Fg-1%2Fshot-1\.png/);
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers["content-type"], "application/octet-stream");
    assert.ok(calls[0].init.body instanceof ArrayBuffer || ArrayBuffer.isView(calls[0].init.body), "原始字节上传");
  } finally {
    (globalThis as any).fetch = prevFetch;
    (globalThis as any).graphUrl = prevGraphUrl;
  }
});

// ---------------------------------------------------------------------------
// B. core：description_attachments 投影 + validate
// ---------------------------------------------------------------------------

test("g-736 B1：description_attachments 投影给出 previewable/exists（复用 core 白名单）", () => {
  const root = tmpRoot();
  try {
    const id = createGoal(root, { title: "图", version: "v-t", actor: "test" });
    const png = storeAttachment(root, { name: `proof/${id}/shot-1.png`, base64: PNG_1PX.toString("base64"), actor: "human:gui" });
    const md = storeAttachment(root, { name: `proof/${id}/note.md`, content: "# note\n", actor: "human:gui" });
    assert.equal(png, `proof/${id}/shot-1.png`);
    setGoalDescription(root, id, `说明\n\n@att/${png}\n@att/${md}`, "human:gui");
    const d = goalDetail(root, id);
    assert.ok(Array.isArray(d.description_attachments), "goalDetail 下发 description_attachments");
    const p = d.description_attachments.find((a: any) => a.name === png);
    assert.ok(p, "图片引用进入投影");
    assert.equal(p.exists, true);
    assert.equal(p.previewable, true, "位图 previewable=true（唯一真源 core）");
    assert.equal(p.contentType, "image/png");
    const m = d.description_attachments.find((a: any) => a.name === md);
    assert.equal(m.previewable, false, "md 不得预览（强制下载）");
    // 绝不泄露绝对路径
    assert.ok(!JSON.stringify(d.description_attachments).includes(attachmentsDir(root)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-736 B2：描述中的缺失/不安全 @att 引用由 validate 报告（并入附件问题）", () => {
  const root = tmpRoot();
  try {
    const id = createGoal(root, { title: "缺失", version: "v-t", actor: "test" });
    setGoalDescription(root, id, "坏引用 @att/../etc/passwd 和 @att/proof/x/missing.png", "human:gui");
    const problems = validate(root).filter((p) => p.includes("附件"));
    assert.ok(problems.some((p) => p.includes("不安全")), "越界引用报告为不安全");
    assert.ok(problems.some((p) => p.includes("不存在")), "缺失引用报告为不存在");
    // 投影不抛错、不泄露绝对路径
    const d = goalDetail(root, id);
    assert.ok(Array.isArray(d.description_attachments));
    const missing = d.description_attachments.find((a: any) => a.name === "proof/x/missing.png");
    assert.equal(missing.exists, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-736 B3：大小写别名引用如实提示（复用既有 g-364 诊断）", () => {
  const root = tmpRoot();
  try {
    const id = createGoal(root, { title: "别名", version: "v-t", actor: "test" });
    withCaseInsensitiveVolumeForTesting(true, () => {
      storeAttachment(root, { name: `proof/${id}/Shot.PNG`, base64: PNG_1PX.toString("base64"), actor: "human:gui" });
    });
    setGoalDescription(root, id, `@att/proof/${id}/shot.png`, "human:gui");
    // 大小写敏感卷上该引用解析不到 → 不存在；如平台卷不敏感则可能有别名诊断（两者都指向同一问题：引用与实际名不一致）
    const problems = validate(root).filter((p) => p.includes("附件"));
    assert.ok(problems.length >= 1, `引用拼写与磁盘名不一致应有诊断：${JSON.stringify(problems)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("g-736 B4：storeAttachment 对描述引用路径的越界名仍拒绝（不复用绕过）", () => {
  const root = tmpRoot();
  try {
    assert.throws(() => storeAttachment(root, { name: "../escape.png", bytes: PNG_1PX, actor: "human:gui" }));
    assert.throws(() => storeAttachment(root, { name: "proof/g-1/a\\b.png", bytes: PNG_1PX, actor: "human:gui" }));
    assert.throws(() => storeAttachment(root, { name: "C:/x.png", bytes: PNG_1PX, actor: "human:gui" }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// C. 渲染级：markdown 内联图片 + DescriptionBox 编辑态
// ---------------------------------------------------------------------------

const CLIENT_BUNDLE = readFileSync(join(rootDir, "dist/lib/client.js"), "utf8");

function createHarness(detailFor: (goal: string) => any) {
  const elements: any[] = [];
  const fetchLog: Array<{ url: string; init?: any }> = [];
  const noop = () => {};
  let factory: any = null;
  const makeFakeNode = () => ({
    clientWidth: 900, scrollWidth: 0, scrollHeight: 0, scrollTop: 0, style: {}, offsetWidth: 0,
    children: [], focus: noop, select: noop, blur: noop, contains: () => false,
    addEventListener: noop, removeEventListener: noop, appendChild: noop, setAttribute: noop,
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ width: 900, height: 10, top: 0, left: 0, right: 900 }),
    click: noop,
  });
  const RealError = Error;
  const callerFn = () => {
    RealError.prepareStackTrace = (_e: any, frames: any) => frames;
    const frames: any = new RealError().stack;
    RealError.prepareStackTrace = undefined;
    return frames?.[1]?.getFunction?.() ?? null;
  };
  const slots = new Map<any, any[]>();
  const cursor = new Map<any, number>();
  let pendingEffects: any[] = [];
  let dirty = false;
  const depsEqual = (a: any, b: any) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const slotAt = () => {
    const fn = callerFn();
    let arr = slots.get(fn);
    if (!arr) { arr = []; slots.set(fn, arr); }
    const i = cursor.get(fn) ?? 0;
    cursor.set(fn, i + 1);
    return { arr, i };
  };
  const ReactStub: any = {
    createElement(type: any, props: any, ...children: any[]) {
      const p = props ? { ...props } : {};
      const el = { type, props: p, children };
      if (typeof type === "string" && p.ref && typeof p.ref === "object" && p.ref.current == null) p.ref.current = makeFakeNode();
      elements.push(el);
      return el;
    },
    useState(init: any) {
      const { arr, i } = slotAt();
      if (!(i in arr)) arr[i] = { value: typeof init === "function" ? init() : init };
      const s = arr[i];
      return [s.value, (v: any) => {
        const nv = typeof v === "function" ? v(s.value) : v;
        if (!Object.is(nv, s.value)) { s.value = nv; dirty = true; }
      }];
    },
    useRef(init: any) { const { arr, i } = slotAt(); if (!(i in arr)) arr[i] = { current: init }; return arr[i]; },
    useEffect(fn: any, deps: any) {
      const { arr, i } = slotAt();
      const s = arr[i] || (arr[i] = {});
      if (!s.fn || !depsEqual(s.deps, deps)) { s.fn = fn; s.deps = deps; pendingEffects.push(s); }
      else s.fn = fn;
    },
    useLayoutEffect(fn: any, deps: any) { ReactStub.useEffect(fn, deps); },
    useMemo(fn: any, deps: any) {
      const { arr, i } = slotAt();
      const s = arr[i];
      if (!s || !depsEqual(s.deps, deps)) { const v = fn(); arr[i] = { deps, value: v }; return v; }
      return s.value;
    },
    useCallback(fn: any, deps: any) { return ReactStub.useMemo(() => fn, deps); },
    useSyncExternalStore(_sub: any, getSnapshot: any) { return getSnapshot(); },
    Fragment: "Fragment",
    memo: (c: any) => c,
    Component: class { props: any; state: any; constructor(props: any) { this.props = props; this.state = {}; } setState() {} },
  };
  const json = (v: any) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => v, text: async () => JSON.stringify(v) });
  const board = {
    lazy: false, backlog_loaded: true, backlog_count: 0,
    generated_at: "2026-12-25T00:00:00Z", supervisorSession: null,
    versions: [{ slug: "v-t", name: "v-t", status: "active", goals: [{ id: "g-1", title: "图", status: "planning", type: "improvement", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 1, lazy: false, loaded: true }],
    standalone: [], backlog: [],
  };
  const sandbox: any = {
    console, URL, URLSearchParams, TextEncoder, TextDecoder, performance,
    setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
    queueMicrotask, requestAnimationFrame: () => 1, cancelAnimationFrame: noop,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop, key: () => null, length: 0 },
    navigator: {},
    fetch: async (url: any, init?: any) => {
      const u = String(url);
      fetchLog.push({ url: u, init });
      if (u.includes("/api/dsh-graph/goal") && !u.includes("/api/dsh-graph/goal-")) {
        const m = /(?:id|goal)=([^&]+)/.exec(u);
        return json(detailFor(m ? decodeURIComponent(m[1]) : "g-1"));
      }
      if (u.includes("/api/dsh-graph/store-attachment")) {
        return json({ ok: true, name: "proof/g-1/shot-9.png", ref: "@att/proof/g-1/shot-9.png", digest: "d" });
      }
      if (u.includes("/api/dsh-graph/set-description")) return json({ ok: true, goal: "g-1" });
      if (u.includes("/api/dsh-graph")) return json(board);
      return json({});
    },
    ResizeObserver: class { constructor(_cb: any) {} observe() {} disconnect() {} unobserve() {} },
    document: {
      createElement: () => makeFakeNode(),
      querySelectorAll: () => [], getElementById: () => null,
      addEventListener: noop, removeEventListener: noop,
      head: { appendChild: noop }, body: { appendChild: noop, removeChild: noop },
      activeElement: null,
    },
    CustomEvent: class { type: string; constructor(type: string) { this.type = type; } },
    Event: class { type: string; constructor(type: string) { this.type = type; } },
  };
  sandbox.window = {
    __ModuleLoader__: { load: (def: any) => { factory = def.factory; } },
    addEventListener: noop, removeEventListener: noop, dispatchEvent: noop,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(CLIENT_BUNDLE, sandbox, { filename: "dist/lib/client.js" });
  const requireStub = (name: string) => {
    if (name === "react") return ReactStub;
    if (name === "react-dom") return { render: noop, createPortal: (node: any) => node, createRoot: () => ({ render: noop, unmount: noop }) };
    throw new Error(`module not found: ${name}`);
  };
  const mod = factory(requireStub);
  const registered: { def: any; renderer: any }[] = [];
  const workspacesRt = { list: { getSnapshot: () => ({ items: [{ path: "/ws", sessionIds: ["s1"] }] }) } };
  const slotsObj = { inject: (_n: string, cb: any) => { cb?.(); return noop; }, register: (def: any, renderer: any) => { registered.push({ def, renderer }); return noop; } };
  const ctx: any = {
    sessions: { list: { getSnapshot: () => ({ byId: {}, items: [], subagentsByParent: {} }) } },
    get: (n: string) => (n === "workspaces" ? workspacesRt : null),
    slots: slotsObj, on: noop, effect: (fn: any) => fn(),
    inject: (_deps: string[], cb: any) => { cb?.({ sidebarRightTabs: { register: () => noop }, slots: slotsObj }); return { dispose: noop }; },
  };
  mod.apply(ctx);
  const cv = registered.find((r) => r.def?.name === "conversation.view");
  const EXPAND = new Set(["GoalModal", "DescriptionBox", "GoalMarkdown", "ImageAttachmentFigure", "RelationBadges", "RelationList", "RelationMarker"]);
  const expand = (node: any, depth = 0): any => {
    if (depth > 24 || node == null || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((n) => expand(n, depth));
    if (typeof node.type === "function" && EXPAND.has(node.type.name)) return expand(node.type(node.props ?? {}), depth + 1);
    if (Array.isArray(node.children)) node.children = node.children.map((c) => expand(c, depth));
    return node;
  };
  let lastStart = 0;
  async function settle(props: any = { sessionId: "s1", host: "sidebar" }) {
    const KanbanView = cv.renderer(props).type;
    let tree: any = null;
    for (let p = 0; p < 30; p++) {
      dirty = false; cursor.clear(); pendingEffects = []; lastStart = elements.length;
      tree = expand(KanbanView(props));
      for (const s of pendingEffects) { if (typeof s.cleanup === "function") s.cleanup(); s.cleanup = s.fn(); }
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      if (!dirty) break;
    }
    return { passElements: () => elements.slice(lastStart), root: () => tree };
  }
  return { settle, fetchLog };
}

const treeOf = (node: any, out: any[] = []): any[] => {
  if (node == null || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const n of node) treeOf(n, out); return out; }
  if (node.type) { out.push(node); treeOf(node.children, out); }
  return out;
};

async function openModal(h: any) {
  let r = await h.settle();
  const card = r.passElements().find((e: any) => e?.props?.["data-goal-id"] === "g-1");
  assert.ok(card, "看板卡片存在");
  card.props.onClick();
  for (let i = 0; i < 10; i++) { r = await h.settle(); if (r.root()) break; }
  return r;
}

test("g-736 C1（渲染级）：描述里 previewable 的 @att 渲染为 lazy img，非图片仍是链接", async () => {
  const detail = {
    description: "说明正文\n\n@att/proof/g-1/shot-1.png\n@att/proof/g-1/note.md",
    description_attachments: [
      { name: "proof/g-1/shot-1.png", exists: true, size: 70, contentType: "image/png", inline: true, previewable: true },
      { name: "proof/g-1/note.md", exists: true, size: 6, contentType: "text/plain", inline: true, previewable: false },
    ],
    body: "## 目标描述\n\n说明正文\n\n@att/proof/g-1/shot-1.png\n@att/proof/g-1/note.md\n",
    meta: { id: "g-1", title: "图", status: "planning", type: "improvement", version: "v-t", depends_on: [], relations: [] },
    cards: [], attempts: [], worktrees: { status: "ok", items: {} }, events: [], comments: [], directive: null,
  };
  const h = createHarness(() => detail);
  const r = await openModal(h);
  const els = treeOf(r.root());
  const img = els.find((e: any) => e.type === "img" && String(e.props.className || "").includes("dg-desc-att-img"));
  assert.ok(img, "previewable 的 @att 渲染为 <img>");
  assert.match(img.props.src, /\/api\/dsh-graph\/attachment\?name=proof%2Fg-1%2Fshot-1\.png/, "src 为同源附件端点");
  assert.equal(img.props.loading, "lazy");
  assert.equal(img.props.decoding, "async");
  const links = els.filter((e: any) => e.type === "a" && String(e.props.href || "").includes("note.md"));
  assert.ok(links.length >= 1, "非图片 @att 仍是 <a> 链接");
  assert.ok(!els.some((e: any) => e.type === "img" && String(e.props.src || "").includes("note.md")), "非图片不渲染 img");
});

test("g-736 C2（渲染级）：缺失的图片附件给占位而不是 img", async () => {
  const detail = {
    description: "@att/proof/g-1/gone.png",
    description_attachments: [
      { name: "proof/g-1/gone.png", exists: false, size: null, contentType: "image/png", inline: true, previewable: true },
    ],
    body: "## 目标描述\n\n@att/proof/g-1/gone.png\n",
    meta: { id: "g-1", title: "图", status: "planning", type: "improvement", version: "v-t", depends_on: [], relations: [] },
    cards: [], attempts: [], worktrees: { status: "ok", items: {} }, events: [], comments: [], directive: null,
  };
  const h = createHarness(() => detail);
  const r = await openModal(h);
  const els = treeOf(r.root());
  assert.ok(!els.some((e: any) => e.type === "img" && String(e.props.className || "").includes("dg-desc-att-img")), "缺失图片不渲染 img");
  const missing = els.filter((e: any) => String(e.props?.className || "").includes("dg-desc-att-missing"));
  assert.ok(missing.length >= 1, "缺失图片给占位");
});

test("g-736 C3（渲染级）：编辑态点「添加图片」触发文件选择，选图后 POST store-attachment 并自动保存描述", async () => {
  const detail = {
    description: "原描述",
    description_attachments: [],
    body: "## 目标描述\n\n原描述\n",
    meta: { id: "g-1", title: "图", status: "planning", type: "improvement", version: "v-t", depends_on: [], relations: [] },
    cards: [], attempts: [], worktrees: { status: "ok", items: {} }, events: [], comments: [], directive: null,
  };
  const h = createHarness(() => detail);
  let r = await openModal(h);
  // 进入编辑
  const editBtn = treeOf(r.root()).find((e: any) => e.type === "button" && e.props.title === "就地编辑目标描述");
  assert.ok(editBtn, "编辑按钮存在");
  editBtn.props.onClick();
  for (let i = 0; i < 6; i++) r = await h.settle();
  const els = treeOf(r.root());
  const addBtn = els.find((e: any) => e.type === "button" && String(e.props.className || "").includes("dg-desc-att-add"));
  assert.ok(addBtn, "编辑态有「添加图片」按钮");
  const input = els.find((e: any) => e.type === "input" && e.props.type === "file");
  assert.ok(input, "编辑态渲染隐藏文件选择器");
  assert.equal(input.props.accept, "image/*");
  // 触发文件选择（input 的 onChange）
  const file = { name: "shot.png", type: "image/png", arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
  input.props.onChange({ target: { files: [file], value: "" } });
  for (let i = 0; i < 12; i++) r = await h.settle();
  const urls = h.fetchLog.map((c: any) => c.url);
  assert.ok(urls.some((u: string) => u.includes("/api/dsh-graph/store-attachment")), "选图后 POST store-attachment");
  const saveCall = h.fetchLog.find((c: any) => c.url.includes("/api/dsh-graph/set-description"));
  assert.ok(saveCall, "插入后自动保存描述");
  const body = JSON.parse(saveCall.init.body);
  assert.match(body.description, /@att\/proof\/g-1\/shot-9\.png/, "保存的描述包含返回的 @att 引用");
  assert.equal(body.goal, "g-1");
});

test("g-736 C4（渲染级）：粘贴图片也走同一上传路径（textarea onPaste）", async () => {
  const detail = {
    description: "原描述",
    description_attachments: [],
    body: "## 目标描述\n\n原描述\n",
    meta: { id: "g-1", title: "图", status: "planning", type: "improvement", version: "v-t", depends_on: [], relations: [] },
    cards: [], attempts: [], worktrees: { status: "ok", items: {} }, events: [], comments: [], directive: null,
  };
  const h = createHarness(() => detail);
  let r = await openModal(h);
  treeOf(r.root()).find((e: any) => e.type === "button" && e.props.title === "就地编辑目标描述").props.onClick();
  for (let i = 0; i < 6; i++) r = await h.settle();
  const ta = treeOf(r.root()).find((e: any) => e.type === "textarea");
  assert.ok(ta && typeof ta.props.onPaste === "function", "编辑态 textarea 有 onPaste 处理");
  const file = { name: "paste.png", type: "image/png", arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
  let prevented = false;
  ta.props.onPaste({ preventDefault: () => { prevented = true; }, clipboardData: { files: [file], items: [] } });
  for (let i = 0; i < 12; i++) r = await h.settle();
  assert.equal(prevented, true, "粘贴图片阻止默认文本粘贴");
  assert.ok(h.fetchLog.some((c: any) => c.url.includes("/api/dsh-graph/store-attachment")), "粘贴后 POST store-attachment");
});

test("g-736 C5（渲染级）：只读态点「移除引用」只删文本引用并保存（不删磁盘文件、不走删除附件端点）", async () => {
  const detail = {
    description: "说明正文\n\n@att/proof/g-1/shot-1.png",
    description_attachments: [
      { name: "proof/g-1/shot-1.png", exists: true, size: 70, contentType: "image/png", inline: true, previewable: true },
    ],
    body: "## 目标描述\n\n说明正文\n\n@att/proof/g-1/shot-1.png\n",
    meta: { id: "g-1", title: "图", status: "planning", type: "improvement", version: "v-t", depends_on: [], relations: [] },
    cards: [], attempts: [], worktrees: { status: "ok", items: {} }, events: [], comments: [], directive: null,
  };
  const h = createHarness(() => detail);
  const r = await openModal(h);
  const els = treeOf(r.root());
  const removeBtn = els.find((e: any) => e.type === "button" && String(e.props.className || "").includes("dg-desc-att-remove"));
  assert.ok(removeBtn, "只读态附件清单有「移除引用」按钮");
  removeBtn.props.onClick();
  for (let i = 0; i < 10; i++) await h.settle();
  const saveCall = h.fetchLog.find((c: any) => c.url.includes("/api/dsh-graph/set-description"));
  assert.ok(saveCall, "移除引用后保存描述");
  assert.ok(!String(JSON.parse(saveCall.init.body).description).includes("@att/proof/g-1/shot-1.png"), "保存的描述不再含该引用");
  assert.ok(!h.fetchLog.some((c: any) => c.url.includes("/api/dsh-graph/delete-attachment")), "绝不调用 delete-attachment 删磁盘文件");
});

test("g-736 C6（渲染级）：拖入图片到编辑区触发上传（onDrop）", async () => {
  const detail = {
    description: "原描述",
    description_attachments: [],
    body: "## 目标描述\n\n原描述\n",
    meta: { id: "g-1", title: "图", status: "planning", type: "improvement", version: "v-t", depends_on: [], relations: [] },
    cards: [], attempts: [], worktrees: { status: "ok", items: {} }, events: [], comments: [], directive: null,
  };
  const h = createHarness(() => detail);
  let r = await openModal(h);
  treeOf(r.root()).find((e: any) => e.type === "button" && e.props.title === "就地编辑目标描述").props.onClick();
  for (let i = 0; i < 6; i++) r = await h.settle();
  const zone = treeOf(r.root()).find((e: any) => String(e.props?.className || "").includes("dg-desc-att-dropzone"));
  assert.ok(zone && typeof zone.props.onDrop === "function", "编辑态有拖放区 onDrop");
  const file = { name: "drop.png", type: "image/png", arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
  let prevented = false;
  zone.props.onDrop({ preventDefault: () => { prevented = true; }, dataTransfer: { files: [file] } });
  for (let i = 0; i < 12; i++) r = await h.settle();
  assert.equal(prevented, true, "drop 阻止默认行为");
  assert.ok(h.fetchLog.some((c: any) => c.url.includes("/api/dsh-graph/store-attachment")), "拖入后 POST store-attachment");
});

test("g-736 D1：源码契约——build-client PARTS 含 attachment-upload 且排在 goal-modal 之前", () => {
  const build = readFileSync(join(rootDir, "scripts/build-client.sh"), "utf8");
  const au = build.indexOf('"attachment-upload"');
  const gm = build.indexOf('"goal-modal"');
  assert.ok(au > 0, "attachment-upload 已登记进 PARTS");
  assert.ok(au < gm, "attachment-upload 必须排在 goal-modal 之前");
  const bundle = CLIENT_BUNDLE;
  assert.ok(bundle.includes("function uploadGoalImageAttachment("), "bundle 含上传函数");
  assert.ok(bundle.includes("dg-desc-att-dropzone"), "bundle 含拖放区");
  assert.ok(bundle.includes("function descriptionAttachmentInfo("), "bundle 含附件元数据查询");
});

test("g-736 D2：i18n——attachment.* 文案 zh/en 齐备、键集对称、en 零 CJK", () => {
  const { zh, en } = loadI18n();
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), "zh/en 字典键完全对称");
  const keys = Object.keys(zh).filter((k) => k.startsWith("attachment."));
  assert.ok(keys.length >= 10, `attachment.* 文案数量（实际 ${keys.length}）`);
  for (const k of keys) {
    assert.ok(zh[k] && zh[k].length > 0, `zh ${k} 非空`);
    assert.ok(en[k] && en[k].length > 0, `en ${k} 非空`);
    assert.doesNotMatch(en[k], /[\u3400-\u9fff]/, `en ${k} 不得含中文`);
  }
});

test("g-736 D3：goal-modal DescriptionBox 含拖入 / 粘贴 / 隐藏 input 的接入源码", () => {
  const src = readClient("goal-modal");
  const start = src.indexOf("function DescriptionBox(");
  const end = src.indexOf("// g-150：评论组件", start);
  const slice = src.slice(start, end);
  assert.ok(slice.includes("onPaste:"), "编辑态 textarea 有 onPaste");
  assert.ok(slice.includes("onDrop:"), "有 onDrop 处理");
  assert.ok(slice.includes("onDragOver:"), "有 onDragOver 处理");
  assert.ok(slice.includes('accept: "image/*"'), "隐藏 input accept=image/*");
  assert.ok(slice.includes('type: "file"'), "隐藏 input type=file");
  assert.ok(slice.includes("uploadGoalImageAttachment(goalId, file)"), "走既有上传函数");
  assert.ok(slice.includes("/api/dsh-graph/set-description"), "复用既有保存端点");
});

// ---------------------------------------------------------------------------
// E. att-002 返工回归：上传自动保存保持编辑态 / 非图片提示 / 移除引用专用文案
// ---------------------------------------------------------------------------

const baseDetail = (description: string, extra: any = {}) => ({
  description,
  description_attachments: [],
  body: "## 目标描述\n\n" + description + "\n",
  meta: { id: "g-1", title: "图", status: "planning", type: "improvement", version: "v-t", depends_on: [], relations: [] },
  cards: [], attempts: [], worktrees: { status: "ok", items: {} }, events: [], comments: [], directive: null,
  ...extra,
});

async function enterEditingWithImage(h: any) {
  let r = await openModal(h);
  treeOf(r.root()).find((e: any) => e.type === "button" && e.props.title === "就地编辑目标描述").props.onClick();
  for (let i = 0; i < 6; i++) r = await h.settle();
  return r;
}

test("g-736 E1（渲染级回归）：选图上传自动保存后编辑态仍在（textarea 仍在、body 含新引用），手动保存仍退出编辑态", async () => {
  const h = createHarness(() => baseDetail("原描述"));
  let r = await enterEditingWithImage(h);
  let els = treeOf(r.root());
  assert.ok(els.find((e: any) => e.type === "textarea"), "编辑态有 textarea");
  const input = els.find((e: any) => e.type === "input" && e.props.type === "file");
  assert.ok(input, "编辑态渲染隐藏文件选择器");
  const file = { name: "shot.png", type: "image/png", arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
  input.props.onChange({ target: { files: [file], value: "" } });
  for (let i = 0; i < 12; i++) r = await h.settle();
  const saveCall = h.fetchLog.find((c: any) => c.url.includes("/api/dsh-graph/set-description"));
  assert.ok(saveCall, "上传成功后自动保存描述");
  const body = JSON.parse(saveCall.init.body);
  assert.match(body.description, /@att\/proof\/g-1\/shot-9\.png/, "保存 body 含新 @att 引用");
  // 回归核心：自动保存不关闭编辑态
  assert.ok(treeOf(r.root()).find((e: any) => e.type === "textarea"), "自动保存后 textarea 仍在（编辑态未关闭）");
  assert.ok(!treeOf(r.root()).find((e: any) => e.type === "button" && e.props.title === "就地编辑目标描述"), "仍处于编辑态（无「就地编辑」只读入口）");
  // 手动保存仍退出编辑态（按按钮文案定位：中文降级字典「保存」或 key「description.save」）
  els = treeOf(r.root());
  const manualSave = els.find((e: any) => e.type === "button"
    && (e.children || []).some((c: any) => c === "description.save" || c === "保存" || String(c).includes("保存")));
  assert.ok(manualSave, "编辑态有手动保存按钮");
  manualSave.props.onClick();
  for (let i = 0; i < 12; i++) r = await h.settle();
  assert.ok(!treeOf(r.root()).find((e: any) => e.type === "textarea"), "手动保存后退出编辑态（textarea 消失）");
  assert.ok(treeOf(r.root()).find((e: any) => e.type === "button" && e.props.title === "就地编辑目标描述"), "手动保存后回到只读态");
});

test("g-736 E2（渲染级回归）：粘贴图片自动保存后 textarea 仍在；粘贴非图片给可理解提示（不静默丢弃）", async () => {
  const h = createHarness(() => baseDetail("原描述"));
  let r = await enterEditingWithImage(h);
  let ta = treeOf(r.root()).find((e: any) => e.type === "textarea");
  assert.ok(ta && typeof ta.props.onPaste === "function", "编辑态 textarea 有 onPaste");
  const file = { name: "paste.png", type: "image/png", arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
  let prevented = false;
  ta.props.onPaste({ preventDefault: () => { prevented = true; }, clipboardData: { files: [file], items: [] } });
  for (let i = 0; i < 12; i++) r = await h.settle();
  assert.equal(prevented, true, "粘贴图片阻止默认文本粘贴");
  const saveCall = h.fetchLog.find((c: any) => c.url.includes("/api/dsh-graph/set-description"));
  assert.ok(saveCall, "粘贴图片后自动保存描述");
  assert.match(JSON.parse(saveCall.init.body).description, /@att\/proof\/g-1\/shot-9\.png/, "保存 body 含新引用");
  assert.ok(treeOf(r.root()).find((e: any) => e.type === "textarea"), "粘贴自动保存后 textarea 仍在（编辑态未关闭）");
  // 非图片粘贴：不静默丢弃 → 给出可理解提示（i18n attachment.notImage）
  const nonImg = { name: "doc.pdf", type: "application/pdf", arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  ta = treeOf(r.root()).find((e: any) => e.type === "textarea");
  let prevented2 = false;
  ta.props.onPaste({ preventDefault: () => { prevented2 = true; }, clipboardData: { files: [nonImg], items: [] } });
  for (let i = 0; i < 12; i++) r = await h.settle();
  assert.ok(!h.fetchLog.some((c: any) => c.url.includes("/api/dsh-graph/store-attachment") && c.url.includes("doc")), "非图片不上传");
  const notes = treeOf(r.root()).filter((e: any) => e.type === "div" && String(e.children?.[0] ?? "").includes("只接受图片文件"));
  assert.ok(notes.length >= 1, "非图片粘贴给出可理解提示（attachment.notImage 文案）");
});

test("g-736 E3（渲染级回归）：拖入图片自动保存后 textarea 仍在、body 含引用；拖入非图片给出可理解提示", async () => {
  const h = createHarness(() => baseDetail("原描述"));
  let r = await enterEditingWithImage(h);
  const zone = treeOf(r.root()).find((e: any) => String(e.props?.className || "").includes("dg-desc-att-dropzone"));
  assert.ok(zone && typeof zone.props.onDrop === "function", "编辑态有拖放区 onDrop");
  const file = { name: "drop.png", type: "image/png", arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
  let prevented = false;
  zone.props.onDrop({ preventDefault: () => { prevented = true; }, dataTransfer: { files: [file] } });
  for (let i = 0; i < 12; i++) r = await h.settle();
  assert.equal(prevented, true, "drop 阻止默认行为");
  const saveCall = h.fetchLog.find((c: any) => c.url.includes("/api/dsh-graph/set-description"));
  assert.ok(saveCall, "拖入图片后自动保存描述");
  assert.match(JSON.parse(saveCall.init.body).description, /@att\/proof\/g-1\/shot-9\.png/, "保存 body 含新引用");
  assert.ok(treeOf(r.root()).find((e: any) => e.type === "textarea"), "拖入自动保存后 textarea 仍在（编辑态未关闭）");
  // 拖入非图片：保留可理解提示
  const nonImg = { name: "slides.pptx", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  const ta = treeOf(r.root()).find((e: any) => e.type === "textarea");
  assert.ok(ta, "仍处于编辑态");
  const zone2 = treeOf(r.root()).find((e: any) => String(e.props?.className || "").includes("dg-desc-att-dropzone"));
  let prevented2 = false;
  zone2.props.onDrop({ preventDefault: () => { prevented2 = true; }, dataTransfer: { files: [nonImg] } });
  for (let i = 0; i < 12; i++) r = await h.settle();
  assert.equal(prevented2, true, "drop 仍阻止浏览器默认打开文件");
  const notes = treeOf(r.root()).filter((e: any) => e.type === "div" && String(e.children?.[0] ?? "").includes("只接受图片文件"));
  assert.ok(notes.length >= 1, "非图片拖入给出可理解提示（attachment.notImage 文案）");
});

test("g-736 E4（渲染级回归）：只读态移除引用成功 note 用专用 refRemoved 文案（不是 refInserted）", async () => {
  const detail = baseDetail("说明正文\n\n@att/proof/g-1/shot-1.png", {
    description_attachments: [{ name: "proof/g-1/shot-1.png", exists: true, size: 70, contentType: "image/png", inline: true, previewable: true }],
  });
  const h = createHarness(() => detail);
  let r = await openModal(h);
  const removeBtn = treeOf(r.root()).find((e: any) => e.type === "button" && String(e.props.className || "").includes("dg-desc-att-remove"));
  assert.ok(removeBtn, "只读态附件清单有「移除引用」按钮");
  removeBtn.props.onClick();
  for (let i = 0; i < 10; i++) r = await h.settle();
  const divs = treeOf(r.root()).filter((e: any) => e.type === "div");
  const noteDivs = divs.filter((e: any) => (String(e.children?.[0] ?? "").includes("@att 引用") || String(e.children?.[0] ?? "").includes("attachment.ref")));
  assert.ok(noteDivs.length >= 1, "移除引用后有成功 note");
  const text = String(noteDivs[0].children?.[0] ?? "");
  assert.ok(text.includes("attachment.refRemoved") || text.includes("@att 引用已从描述移除"), `note 用专用移除文案：${text}`);
  assert.ok(!text.includes("attachment.refInserted"), "绝不复用「引用已插入」文案");
});

test("g-736 E5：i18n——refRemoved 文案 zh/en 成对且 en 无 CJK；goal-modal 移除路径引用 refRemoved", () => {
  const { zh, en } = loadI18n();
  assert.ok(zh["attachment.refRemoved"] && zh["attachment.refRemoved"].includes("移除"), "zh refRemoved 语义为移除");
  assert.ok(en["attachment.refRemoved"] && /removed/i.test(en["attachment.refRemoved"]), "en refRemoved 语义为 removed");
  assert.doesNotMatch(en["attachment.refRemoved"], /[\u3400-\u9fff]/, "en refRemoved 无 CJK");
  const src = readClient("goal-modal");
  const start = src.indexOf("function DescriptionBox(");
  const end = src.indexOf("// g-150：评论组件", start);
  const slice = src.slice(start, end);
  assert.ok(slice.includes('dgT("attachment.refRemoved")'), "移除引用成功 note 用专用文案");
  assert.ok(!slice.includes('saveDescription(next, dgT("attachment.refInserted"))'), "不再误用 refInserted");
  assert.ok(slice.includes("keepEditing: true"), "上传自动保存传 keepEditing");
});
