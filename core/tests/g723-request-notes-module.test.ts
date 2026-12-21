/**
 * g-723：看板纸条（request notes）成为工作区配置 `modules.request_notes` 的**整块功能切片**。
 *
 * 覆盖（对齐质量判据）：
 *  ① 配置面：schema/settings/读写/缺省默认关闭、显式 true 开启/畸形值按默认关闭（复用 resolveModuleSwitches，单一真源）。
 *  ② 关闭后整块安静：看板 payload 不下发纸条投影；UI 入口（chip/面板）不渲染；两个消费工具对该会话不可见；
 *     提示词注入停、动态记忆里工具名提及被剔；宿主轮询/投递/唤醒停止；独立服务纸条路由/待办端点/MCP 纸条工具停。
 *  ③ 数据不删除：关闭不删 `requests/` 文件；重新开启后投影与功能恢复。
 *  ④ 与既有机制同源：工具注册面恒为 62（不随配置漂移）、既有 5 个模块开关行为由 g480/g494 原样守住。
 *  ⑤ 负向对照：去掉关闭逻辑（poller 无 isEnabled / dist 私有副本把模块门控变异为恒真）⇒ 判据必须报红。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import {
  HARNESS_MODULE_IDS,
  MODULE_TOOL_NAMES,
  moduleToolNames,
  resolveModuleSwitches,
  readProjectConfig,
  writeProjectConfig,
  validateSchema,
  settingsPostSchema,
  init,
  boardPayload,
  moduleSwitchPayload,
  isModuleEnabled,
  isModuleEnabledForRoot,
  writeSupervisorSession,
  addMemory,
  stripModuleToolMentions,
} from "../ops.ts";
import { RequestAuthority } from "../requests.ts";
import { createRequestPoller, REQUEST_POLL_DEBOUNCE_MS, REQUEST_POLL_MIN_COOLDOWN_MS } from "../request-poller.ts";
import { apply, getRequestRuntime, getRequestGateway } from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const DIST = join(repoRoot, "dist");
const HOST = join(repoRoot, "dsh-graph-host");
const CLIENT_DIR = join(HOST, "lib", "client");
const TMP_ROOT = join(repoRoot, "tmp");
const WEB_SOURCE = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
const REQUEST_TOOLS = ["graph_claim_request", "graph_ack_request"];

function tmpDir(tag: string): string {
  return mkdtempSync(join(TMP_ROOT, `g723-${tag}-`));
}

function makeWorkspace(projectYaml = "", opts: { initBoard?: boolean } = {}): { ws: string; root: string } {
  const ws = tmpDir("ws");
  const root = join(ws, ".dsh-graph");
  init(root);
  writeFileSync(join(root, "project.yaml"), projectYaml);
  return { ws, root: realpathSync(root) };
}

function seedNote(root: string, reason = "g723 纸条数据保留"): string {
  const auth = new RequestAuthority(root, "dsh-plugin");
  try {
    const created = auth.createRequest({
      source: WEB_SOURCE,
      target: { goal: null, action: "note", payload: { intent: "polish" } },
      reason,
    }, auth.rootFingerprint);
    return created.id;
  } finally {
    auth.close();
  }
}

// ---------------------------------------------------------------------------
// 宿主模拟（真实 `apply()`；工具面/section/事件与 g480 同构的严格夹具）
// ---------------------------------------------------------------------------

type HostMock = {
  ws: string;
  root: string;
  events: Map<string, Function[]>;
  restrictCalls: { agentId: string; deny: string[] }[];
  sections: any[];
  ctx: any;
  registered: string[];
  globalSet: Set<string>;
};

function makeHostMock(ws: string, root: string): HostMock {
  const events = new Map<string, Function[]>();
  const restrictCalls: { agentId: string; deny: string[] }[] = [];
  const sections: any[] = [];
  const registered: string[] = [];
  const globalSet = new Set<string>();
  const ctx: any = {
    get: (key: string) => (key === "systemPrompt" ? { section: (s: any) => { sections.push(s); return () => {}; } } : undefined),
    effect: (fn: any) => {
      const d = typeof fn === "function" ? fn() : undefined;
      return () => { if (typeof d === "function") d(); };
    },
    tools: {
      register: (def: any) => { registered.push(def.name); globalSet.add(def.name); return () => {}; },
      get: (name: string) => (globalSet.has(name) ? { name } : undefined),
      restrict: () => () => {},
    },
    on: (ev: string, fn: Function) => {
      const arr = events.get(ev) ?? [];
      arr.push(fn);
      events.set(ev, arr);
      return () => { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); };
    },
  };
  return { ws, root, events, restrictCalls, sections, ctx, registered, globalSet };
}

function makeAgent(h: HostMock, opts: { id?: string; cwd?: string; parent?: string; status?: string } = {}) {
  const id = opts.id ?? "s-1";
  const cwd = opts.cwd ?? h.ws;
  const header: any = { cwd };
  if (opts.parent) header.parentSession = opts.parent;
  const visible = new Set(h.globalSet);
  const layers: { deny: Set<string> }[] = [];
  const agent: any = {
    status: opts.status ?? "idle",
    session: { id, header },
    ctx: {
      effect: (fn: any) => { const d = typeof fn === "function" ? fn() : undefined; return () => { if (typeof d === "function") d(); }; },
      tools: {
        get: (name: string, scope?: any) => (scope
          ? (scope.__visible.has(name) ? { name } : undefined)
          : (h.globalSet.has(name) ? { name } : undefined)),
        restrict: (filter: any) => {
          const deny = filter?.deny ?? [];
          for (const n of deny) if (!h.globalSet.has(n)) throw new Error(`tools.restrict() names unknown global tool "${n}"`);
          const layer = { deny: new Set(deny) };
          layers.push(layer);
          h.restrictCalls.push({ agentId: id, deny: [...layer.deny] });
          return () => { const i = layers.indexOf(layer); if (i >= 0) layers.splice(i, 1); };
        },
        schemas: () => [...visible]
          .filter((n) => !layers.some((l) => l.deny.has(n)))
          .map((n) => ({ name: n })),
      },
    },
    __visible: visible,
  };
  return agent;
}

const schemaNames = (agent: any): string[] => agent.ctx.tools.schemas().map((s: any) => s.name);

function applyPlugin(t: { after: (fn: () => void) => void }, h: HostMock): () => void {
  let disposer: any = null;
  try {
    disposer = apply(h.ctx, {});
  } catch (e) {
    t.after(() => { try { disposer?.(); } catch { /* ignore */ } });
    throw e;
  }
  t.after(() => { try { disposer?.(); } catch { /* ignore */ } });
  return () => { try { disposer?.(); } catch { /* ignore */ } };
}

function emit(h: HostMock, event: string, info: any): void {
  for (const fn of h.events.get(event) ?? []) fn(info);
}

function sectionText(h: HostMock, name: string, cwd: string, sessionId = "s-1"): string {
  const s = h.sections.find((x) => x.name === name);
  assert.ok(s, `section ${name} 必须已注册`);
  return s.text({ agent: { session: { id: sessionId, header: { cwd } } } });
}

// ---------------------------------------------------------------------------
// ① 配置面：schema / 读写 / 默认开启 / 畸形 fail-safe
// ---------------------------------------------------------------------------

test("g-723 ①：module id 与工具映射 —— request_notes 纳入既有模块闭集（未配置默认关闭）", () => {
  assert.deepEqual([...HARNESS_MODULE_IDS], ["tags", "memory", "shared_cards", "automation_prompts", "attachments", "request_notes"],
    "新增 request_notes 追加在既有 5 个模块之后（既有顺序不变）");
  assert.deepEqual([...MODULE_TOOL_NAMES.request_notes], REQUEST_TOOLS, "纸条受管工具恰为两个消费工具");
  const all = moduleToolNames();
  assert.equal(new Set(all).size, all.length, "受管工具不得重复归属多个模块");
  for (const n of REQUEST_TOOLS) assert.ok(all.includes(n), `${n} 必须在受管工具清单内`);

  const { root } = makeWorkspace("");
  const cfg = readProjectConfig(root);
  assert.equal(cfg.modules.request_notes, null, "未配置 ⇒ null（不实体化）");
  assert.deepEqual(resolveModuleSwitches(cfg).switches.request_notes,
    { module: "request_notes", on: false, configured: false, reason: "default_off" }, "未配置 ⇒ 默认关闭");
  assert.equal(isModuleEnabled(cfg, "request_notes"), false);
  assert.equal(isModuleEnabledForRoot(root, "request_notes"), false);
  assert.equal(moduleSwitchPayload(root).request_notes, false, "看板下发默认 false（纸条功能整块安静）");
});

test("g-723 ①：configuration/schema —— 只收真布尔或 null；关闭写入可追溯且非法值按默认关闭", () => {
  const { root } = makeWorkspace("executor:\n  mode: minimal\n");
  writeProjectConfig(root, { modules: { request_notes: false } }, "human:gui");
  const yaml = readFileSync(join(root, "project.yaml"), "utf8");
  assert.match(yaml, /modules:\n {2}request_notes: false/, "行级写入 modules.request_notes: false");
  const cfg = readProjectConfig(root);
  assert.deepEqual(resolveModuleSwitches(cfg).switches.request_notes,
    { module: "request_notes", on: false, configured: true, reason: "explicit_off" });
  assert.deepEqual(resolveModuleSwitches(cfg).disabledTools, REQUEST_TOOLS, "关闭 ⇒ deny 名单恰为两个纸条工具");
  const events = readFileSync(join(root, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const last = events[events.length - 1];
  assert.equal(last.event, "project.config_set");
  assert.deepEqual(last.details.fields, ["modules.request_notes"], "事件点名被改的叶子");

  // schema：接受 true/false/null，拒绝隐式形态与未知键
  for (const ok of [{ modules: { request_notes: true } }, { modules: { request_notes: false } }, { modules: { request_notes: null } }]) {
    assert.equal(validateSchema(ok, settingsPostSchema).valid, true, `合法 patch 通过 schema：${JSON.stringify(ok)}`);
  }
  for (const bad of [{ modules: { request_notes: "false" } }, { modules: { request_notes: 1 } }, { modules: { request_notes: {} } }, { modules: { notes: false } }]) {
    assert.equal(validateSchema(bad, settingsPostSchema).valid, false, `schema 必须拒绝 ${JSON.stringify(bad)}`);
  }
  const before = readFileSync(join(root, "project.yaml"), "utf8");
  assert.throws(() => writeProjectConfig(root, { modules: { request_notes: "false" } }, "t"), /modules/i);
  assert.equal(readFileSync(join(root, "project.yaml"), "utf8"), before, "被拒后零写入");

  // 畸形手写 YAML ⇒ 读侧归一到未配置 ⇒ 按默认关闭（不因畸形值误开高级功能）
  writeFileSync(join(root, "project.yaml"), 'modules:\n  request_notes: "false"\n');
  const malformed = readProjectConfig(root);
  assert.equal(malformed.modules.request_notes, null, "畸形值读侧归一 null");
  assert.equal(isModuleEnabledForRoot(root, "request_notes"), false, "畸形值按默认关闭");
  assert.equal(resolveModuleSwitches({ modules: { request_notes: "false" } }).switches.request_notes.reason, "invalid_value");
  assert.equal(resolveModuleSwitches({ modules: { request_notes: "false" } }).switches.request_notes.on, false);
});

// ---------------------------------------------------------------------------
// ② 看板 payload + 数据不删除 + 重新开启恢复
// ---------------------------------------------------------------------------

test("g-723 ②/③：关闭 ⇒ payload.modules=false 且不下发纸条投影；requests/ 原样保留；重新开启恢复", () => {
  const { root } = makeWorkspace("modules:\n  request_notes: true\n");
  const noteId = seedNote(root);
  const todoDir = join(root, "requests", "todo");
  const filesBefore = readdirSync(todoDir).sort();
  const file = join(todoDir, `${noteId}.md`);
  assert.ok(filesBefore.includes(`${noteId}.md`), "前置：纸条文件已落盘");
  const contentBefore = readFileSync(file, "utf8");
  const requestEvents = () => readFileSync(join(root, "events.jsonl"), "utf8").trim().split("\n")
    .map((l) => JSON.parse(l)).filter((e) => e.event.startsWith("request."));
  const requestEventsBefore = JSON.stringify(requestEvents());

  const on = boardPayload(root);
  assert.equal(on.modules.request_notes, true, "显式开启：payload.modules.request_notes=true");
  assert.ok(on.notes && on.notes.counts.todo === 1, "显式开启：payload.notes 正常投影");
  assert.equal(on.notes.todo[0].id, noteId);

  writeProjectConfig(root, { modules: { request_notes: false } }, "human:gui");
  const off = boardPayload(root);
  assert.equal(off.modules.request_notes, false, "关闭 ⇒ payload.modules.request_notes=false");
  assert.equal(off.notes, null, "关闭 ⇒ payload 不下发纸条投影（看板无 chip/面板数据源）");
  assert.deepEqual(readdirSync(todoDir).sort(), filesBefore, "关闭不删除任何纸条文件");
  assert.equal(readFileSync(file, "utf8"), contentBefore, "纸条原件逐字节未动");
  assert.equal(JSON.stringify(requestEvents()), requestEventsBefore, "只读投影/关闭开关不追加纸条事件");

  writeProjectConfig(root, { modules: { request_notes: true } }, "human:gui");
  const back = boardPayload(root);
  assert.equal(back.modules.request_notes, true, "重新开启 ⇒ true");
  assert.ok(back.notes && back.notes.counts.todo === 1, "重新开启 ⇒ 纸条投影恢复");
  assert.equal(back.notes.todo[0].id, noteId, "恢复后可见的是同一张纸条");
});

// ---------------------------------------------------------------------------
// ③ 工具面真裁剪（同既有机制）+ 提示词/注入
// ---------------------------------------------------------------------------

test("g-723 ②：显式开启 ⇒ 纸条工具可见；未配置/关闭 ⇒ 不可见；注册面恒 62", (t) => {
  // 显式开启基线（以主管会话为参照：g-702 身份分层对普通会话另有 deny，本用例只对纸条模块的 deny 断言）
  const on = makeWorkspace("modules:\n  request_notes: true\n");
  writeSupervisorSession(on.root, "s-on", "t");
  const hOn = makeHostMock(on.ws, on.root);
  applyPlugin(t, hOn);
  assert.equal(hOn.registered.length, 62, "注册面恒 62（不随配置漂移）");
  const aOn = makeAgent(hOn, { id: "s-on" });
  emit(hOn, "agent/created", { agent: aOn });
  for (const c of hOn.restrictCalls) {
    for (const n of REQUEST_TOOLS) assert.ok(!c.deny.includes(n), `显式开启纸条模块 ⇒ 不得因模块开关 deny ${n}`);
  }
  const onVisible = schemaNames(aOn);
  for (const n of REQUEST_TOOLS) assert.ok(onVisible.includes(n), `全开 ⇒ ${n} 可见`);

  // 未配置（默认关闭）
  const off = makeWorkspace("");
  writeSupervisorSession(off.root, "s-off", "t");
  const hOff = makeHostMock(off.ws, off.root);
  applyPlugin(t, hOff);
  assert.equal(hOff.registered.length, 62, "关闭也不改变注册面（apply 期无条件注册）");
  for (const n of REQUEST_TOOLS) assert.ok(hOff.registered.includes(n), `${n} 仍已注册（裁剪发生在会话可见面）`);
  const aOff = makeAgent(hOff, { id: "s-off" });
  emit(hOff, "agent/created", { agent: aOff });
  const denyUnion = new Set(hOff.restrictCalls.flatMap((c) => c.deny));
  for (const n of REQUEST_TOOLS) assert.ok(denyUnion.has(n), `未配置默认关闭 ⇒ ${n} 被 deny`);
  assert.equal(
    [...denyUnion].filter((n) => REQUEST_TOOLS.includes(n)).sort().join(","),
    [...REQUEST_TOOLS].sort().join(","),
    "模块开关的 deny 名单恰为两个纸条工具",
  );
  const visible = schemaNames(aOff);
  for (const n of REQUEST_TOOLS) assert.ok(!visible.includes(n), `${n} 必须从模型可见工具清单消失`);
  assert.equal(visible.length, onVisible.length - REQUEST_TOOLS.length, "其余可见面只少这两个工具（身份层 denylist 与全开一致）");
  // 既有 5 模块行为同机制：未配置的其它模块不产生 deny
  assert.ok(visible.includes("graph_set_goal_tags") && visible.includes("graph_memory_add") && visible.includes("graph_store_attachment"));
});

test("g-723 ②：提示词/注入 —— 动态记忆里的纸条工具名按行剔除；注入资产不含纸条；轮询注入停", (t) => {
  const { ws, root } = makeWorkspace("modules:\n  request_notes: true\n");
  addMemory(root, { kind: "project", scope: "standing", text: "KEEP-G723-LINE 保留行", actor: "human:gui" });
  addMemory(root, { kind: "project", scope: "standing", text: "需要处理纸条时调用 graph_claim_request 与 graph_ack_request", actor: "human:gui" });
  const h = makeHostMock(ws, root);
  applyPlugin(t, h);
  const onText = sectionText(h, "dsh-graph-standing-memory", ws);
  assert.ok(onText.includes("KEEP-G723-LINE"), "全开 ⇒ 常驻记忆正常注入");
  assert.ok(onText.includes("graph_claim_request") && onText.includes("graph_ack_request"), "全开 ⇒ 记忆正文原样保留（diff=0）");

  writeProjectConfig(root, { modules: { request_notes: false } }, "human:gui");
  const offText = sectionText(h, "dsh-graph-standing-memory", ws);
  assert.ok(offText.includes("KEEP-G723-LINE"), "仅剔受管工具名所在行，其余正文逐字保留");
  assert.ok(!offText.includes("graph_claim_request") && !offText.includes("graph_ack_request"),
    "关闭 ⇒ 提示词投影不再提及纸条工具名（stripModuleToolMentions 复用既有单点）");
  assert.equal(stripModuleToolMentions("x graph_claim_request\ny", REQUEST_TOOLS), "x graph_claim_request\ny".split("\n").filter((l) => !l.includes("graph_claim_request")).join("\n"));

  // 自动注入的三条 section 资产本身不承载纸条细节（纸条注入只在运行时 digest）
  for (const file of ["guide-hint.zh.md", "guide-hint.en.md", "discipline.zh.md", "discipline.en.md"]) {
    const text = readFileSync(join(repoRoot, "prompts", file), "utf8");
    assert.ok(!/graph_claim_request|graph_ack_request|看板纸条|request notes/i.test(text), `${file} 不含纸条工具/注入内容`);
  }
});

// ---------------------------------------------------------------------------
// ④ 运行时：宿主轮询/投递/唤醒 + gateway 整块停下；重新开启恢复
// ---------------------------------------------------------------------------

test("g-723 ②/③：宿主运行时 —— 关闭 ⇒ 不布防/不扫描/注入不投递、gateway 503；重新开启恢复", (t) => {
  const { ws, root } = makeWorkspace("modules:\n  request_notes: false\n");
  writeSupervisorSession(root, "sup-1", "t");
  const h = makeHostMock(ws, root);
  const dispose = applyPlugin(t, h);
  const runtime = getRequestRuntime() as any;
  const gateway = getRequestGateway() as any;
  assert.ok(runtime, "运行时对象仍创建（模块开关按 workspace 现读，不阻断其它 workspace）");
  assert.ok(gateway, "gateway 句柄仍在（便于按 root 动态门控）");

  // 关闭：gateway 整块拒绝（读/写/归档/作废/消费）
  for (const [label, call] of [
    ["snapshot", () => gateway.snapshot(ws)],
    ["write", () => gateway.write(ws, { goal: null, action: "note", reason: "x", expected_root_fingerprint: "0123456789abcdef" })],
    ["archive", () => gateway.archive(ws, { ids: ["x"], expected_root_fingerprint: "0123456789abcdef" })],
    ["revoke", () => gateway.revoke(ws, { ids: ["x"], expected_root_fingerprint: "0123456789abcdef" })],
    ["consume", () => gateway.consume("claim", ws, "sup-1", { id: "x" })],
  ] as Array<[string, () => any]>) {
    const out = call();
    assert.equal(out.ok, false, `关闭 ⇒ ${label} 必须拒绝`);
    assert.equal(out.status, 503, `关闭 ⇒ ${label} 返回 503`);
    assert.equal(out.reason, "request_notes_disabled", `关闭 ⇒ ${label} 原因码可诊断`);
  }

  // 关闭：主管会话事件不驱动轮询/投递（不布防、无 timer）
  const supervisor = makeAgent(h, { id: "sup-1", status: "idle" });
  emit(h, "agent/created", { agent: supervisor });
  emit(h, "agent/status", { agent: supervisor, status: "idle" });
  assert.equal(runtime.inspect(root), null, "关闭 ⇒ 不创建轮询状态（无 timer、无扫描、无投递）");

  // 重新开启：事件重新布防；gateway 恢复读写；纸条数据仍在
  writeProjectConfig(root, { modules: { request_notes: true } }, "human:gui");
  const snap = gateway.snapshot(ws);
  assert.equal(snap.ok, true, "重新开启 ⇒ snapshot 恢复");
  const fp = snap.rootFingerprint;
  assert.match(fp, /^[a-f0-9]{16}$/);
  const written = gateway.write(ws, { goal: null, action: "note", reason: "重新开启后恢复", expected_root_fingerprint: fp });
  assert.equal(written.ok, true, "重新开启 ⇒ write 恢复");
  emit(h, "agent/created", { agent: supervisor });
  const state = runtime.inspect(root);
  assert.ok(state, "重新开启 ⇒ 轮询状态重新创建");
  assert.ok(state.timerDueAt !== null || state.debounceReadyAt !== null, "重新开启 ⇒ 重新布防（有 timer 或防抖到期点）");
  dispose();
  assert.equal(getRequestRuntime(), null, "卸载后运行时句柄清空");
});

test("g-723 ②/⑤：poller 门控 —— isEnabled=false 不扫描不投递；去掉门控（负向对照）⇒ 必然扫描（判红）", () => {
  const ROOT = "/tmp/g723-poller";
  const SUP = "sess-supervisor";
  const summary = (id: string) => ({
    id, created_at: "2026-12-18T01:00:00.000+08:00",
    source: { harness: "dsh", session_id: "sess-other", actor: "agent:sess-other", verified: true, auth_basis: "dsh-session-bound" },
    target: { goal: "g-723", action: "note", payload: {} }, reason: "纸条提示",
  }) as any;
  function harness(withGate: boolean) {
    let clock = 1_000_000;
    const timers = new Set<{ at: number; fn: () => void }>();
    let enabled = true;
    const scans: number[] = [];
    const sent: string[] = [];
    let pending: any[] = [summary("r-1")];
    const poller = createRequestPoller({
      ...(withGate ? { isEnabled: () => enabled } : {}),
      authorityOf: (root) => (root === ROOT ? {
        rootFingerprint: "0123456789abcdef",
        listVerifiedRequests: () => { scans.push(clock); return { pending, diagnostics: {} }; },
      } : null),
      readSupervisorSession: (root) => (root === ROOT ? SUP : null),
      supervisorOf: (root, sid) => (root === ROOT && sid === SUP ? { send: (m: any) => { sent.push(String(m?.text ?? "")); } } : null),
      makeMessage: (input) => ({ ...input }),
      now: () => clock,
      setTimeoutFn: (fn, ms) => { const h = { at: clock + ms, fn }; timers.add(h); return h as never; },
      clearTimeoutFn: (h) => { timers.delete(h as never); },
      log: () => {},
    });
    const advance = (ms: number) => {
      const target = clock + ms;
      for (;;) {
        const due = [...timers].filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        clock = due.at;
        due.fn();
      }
      clock = target;
    };
    return { poller, scans, sent, advance, setEnabled: (v: boolean) => { enabled = v; }, setPending: (p: any[]) => { pending = p; }, timers: () => timers.size };
  }

  const h = harness(true);
  h.setEnabled(false);
  h.poller.arm(ROOT, "idle");
  h.poller.markDirty(ROOT);
  h.poller.noteStatus(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS + REQUEST_POLL_MIN_COOLDOWN_MS * 4);
  assert.deepEqual(h.scans, [], "关闭 ⇒ 零扫描");
  assert.deepEqual(h.sent, [], "关闭 ⇒ 零投递/零注入");
  assert.equal(h.timers(), 0, "关闭 ⇒ 不装任何 timer");

  // 开启 ⇒ 正常扫描并投递
  h.setEnabled(true);
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.equal(h.scans.length, 1, "开启 ⇒ 防抖到期扫描一次");
  assert.equal(h.sent.length, 1, "开启 ⇒ 投递一次（注入恢复）");
  assert.ok(h.sent[0]!.includes("graph_claim_request"), "投递摘要照常包含消费工具指引（全开行为不变）");
  // 运行中关闭 ⇒ 停 timer 且不再扫描/投递
  h.setEnabled(false);
  h.poller.markDirty(ROOT);
  h.setPending([summary("r-2")]);
  h.advance(REQUEST_POLL_MIN_COOLDOWN_MS * 4);
  assert.equal(h.scans.length, 1, "运行中关闭 ⇒ 后续不再扫描");
  assert.equal(h.timers(), 0, "运行中关闭 ⇒ timer 被清除");

  // 负向对照：去掉门控逻辑（不传 isEnabled）⇒ 即使业务语义上「关闭」，poller 仍扫描/投递 ⇒ 上面的关闭断言必红
  const mutant = harness(false);
  mutant.setEnabled(false);
  mutant.poller.arm(ROOT, "idle");
  mutant.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.ok(mutant.scans.length > 0, "负向对照：去掉门控后必然扫描（证明关闭态断言有鉴别力）");
  assert.ok(mutant.sent.length > 0, "负向对照：去掉门控后必然投递");
});

// ---------------------------------------------------------------------------
// ⑤ UI：模块门控 / 真实渲染夹具 / 设置表单 / i18n
// ---------------------------------------------------------------------------

function loadModuleGate(): any {
  const src = readFileSync(join(CLIENT_DIR, "module-gate.js"), "utf8")
    .replace(/\/\/ >>>ESM-EXPORTS-START>>>[\s\S]*?\/\/ <<<ESM-EXPORTS-END<<</, "");
  const sandbox: any = {};
  vm.runInNewContext(`${src}\n;globalThis.__m = { MODULE_UI_ENTRIES, MODULE_UI_IDS, moduleEnabled, visibleModuleEntries };`, sandbox);
  return sandbox.__m;
}

function extractFunction(src: string, signature: string): string {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `函数 ${signature} 必须存在`);
  let i = src.indexOf("{", start);
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  assert.fail(`${signature} 括号未配平`);
}

const i18nDicts = (() => {
  const sandbox: any = { React: {} };
  vm.runInNewContext(`${readFileSync(join(CLIENT_DIR, "i18n.js"), "utf8")}\n;globalThis.__d = { zh, en };`, sandbox);
  return sandbox.__d as { zh: Record<string, string>; en: Record<string, string> };
})();

test("g-723 ②：UI —— module-gate 登记 request_notes 入口；SupervisorBar 真实渲染关闭时不产出 chip", () => {
  const gate = loadModuleGate();
  assert.ok([...gate.MODULE_UI_IDS].includes("request_notes"), "客户端模块 id 闭集含 request_notes（与 core 同源，g494 对账）");
  const entries = gate.MODULE_UI_ENTRIES.request_notes;
  assert.ok(Array.isArray(entries) && entries.some((e: any) => e.key === "notes" && e.container === "supervisor-statusline"),
    "纸条 chip 入口登记在 statusline 容器");
  assert.equal(gate.moduleEnabled({ request_notes: false }, "request_notes"), false);
  assert.equal(gate.moduleEnabled({ request_notes: true }, "request_notes"), true);
  assert.equal(gate.moduleEnabled(undefined, "request_notes"), true, "载荷缺失 fail-safe 开启");
  assert.deepEqual([...gate.visibleModuleEntries({ request_notes: false }, "supervisor-statusline")], [], "关闭 ⇒ statusline 纸条入口不可见");
  assert.deepEqual([...gate.visibleModuleEntries({ request_notes: true }, "supervisor-statusline")], ["notes"], "开启 ⇒ 入口恢复");

  // 真实渲染：取 supervisor-bar.js 的 SupervisorBar 函数体，在迷你 React 下调用。
  const barSrc = readFileSync(join(CLIENT_DIR, "supervisor-bar.js"), "utf8");
  const fnSrc = extractFunction(barSrc, "function SupervisorBar(props)");
  const h = (type: any, props: any, ...children: any[]) => ({ type, props: props || {}, children: children.flat(Infinity).filter((c: any) => c !== null && c !== undefined && c !== false) });
  function renderSupervisorBar(props: any) {
    const sandbox: any = {
      h,
      moduleEnabled: gate.moduleEnabled,
      dgT: (k: string, vars?: any) => {
        let s = i18nDicts.zh[k] ?? k;
        if (vars) for (const [key, v] of Object.entries(vars)) s = s.replace(`{${key}}`, String(v));
        return s;
      },
      S: new Proxy({}, { get: () => ({}) }),
      rowBtnStyle: () => ({}),
      isStandalone: () => false,
      useSessionModel: () => ({ model: null, modelErr: null }),
      openSessionTarget: () => {},
      activateChatTab: () => {},
      CareCountdown: function CareCountdown() { return null; },
      LiveStrip: function LiveStrip() { return null; },
      StandaloneSupervisorStatus: function StandaloneSupervisorStatus() { return null; },
      NoteStatusChip: function NoteStatusChip() { return null; },
    };
    vm.runInNewContext(`${fnSrc}\n;globalThis.__SB = SupervisorBar;`, sandbox);
    return sandbox.__SB(props);
  }
  const base = { id: "sup-1", workspace: "/ws", statusLine: "ok", statusAt: new Date().toISOString(), narrow: false };
  const treeOff: any = renderSupervisorBar({ ...base, modules: { request_notes: false } });
  const noteChipTypes = (node: any): number => {
    if (!node || typeof node !== "object") return 0;
    let n = node.type?.name === "NoteStatusChip" ? 1 : 0;
    for (const c of node.children ?? []) n += noteChipTypes(c);
    return n;
  };
  assert.equal(noteChipTypes(treeOff), 0, "关闭 ⇒ SupervisorBar 不渲染 NoteStatusChip（chip 与「无在线接收方」提示均无 DOM）");
  const treeOn: any = renderSupervisorBar({ ...base, modules: { request_notes: true } });
  assert.ok(noteChipTypes(treeOn) >= 1, "开启 ⇒ SupervisorBar 渲染纸条 chip（开态行为不变）");
  const treeLegacy: any = renderSupervisorBar({ ...base, modules: undefined });
  assert.ok(noteChipTypes(treeLegacy) >= 1, "旧载荷缺 modules ⇒ fail-safe 仍渲染 chip（零回退）");

  // kanban 同源门控：关闭时不请求纸条只读状态，并把同一份 modules 传给 SupervisorBar
  const kanbanSrc = readFileSync(join(CLIENT_DIR, "kanban.js"), "utf8");
  assert.match(kanbanSrc, /notesModuleOn = !!state\.data && moduleEnabled\(state\.data\.modules, "request_notes"\)/,
    "kanban 用下发 modules 门控纸条状态请求（关闭态零请求）");
  assert.match(kanbanSrc, /modules: b\.modules/, "SupervisorBar 收到同一份 modules（无第二真源）");
  // 设置弹窗表单：新模块键 + 文案键（zh/en 对称、en 零 CJK）
  const modalSrc = readFileSync(join(CLIENT_DIR, "settings-modal.js"), "utf8");
  assert.match(modalSrc, /const MODULE_SWITCH_KEYS = \["tags", "memory", "shared_cards", "automation_prompts", "attachments", "request_notes"\]/);
  assert.match(modalSrc, /"modules\.request_notes"/, "设置页签归属表含 modules.request_notes");
  for (const k of ["settings.module.requestNotes", "settings.moduleHint.requestNotes"]) {
    assert.ok(i18nDicts.zh[k], `zh 缺 ${k}`);
    assert.ok(i18nDicts.en[k], `en 缺 ${k}`);
    assert.ok(!/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/.test(i18nDicts.en[k]!), `en 的 ${k} 不得含 CJK`);
  }
  // dist 构建产物同样包含新入口（构建后）
  const bundle = readFileSync(join(DIST, "lib", "client.js"), "utf8");
  assert.match(bundle, /request_notes: \[\s*\{ key: "notes", container: "supervisor-statusline"/, "构建产物含纸条 UI 入口登记");
});

// ---------------------------------------------------------------------------
// ⑥ 独立服务：web 纸条路由 / 待办端点 / MCP 纸条工具也受同一开关控制
// ---------------------------------------------------------------------------

test("g-723 ②：独立服务门控 —— request-tools 描述符与执行在关闭后整体隐藏/拒绝", async () => {
  const { root } = makeWorkspace("modules:\n  request_notes: true\n");
  // 直接构造 shared channel 形态所需的道具（描述符/执行门控只看 canonicalGraphRoot 的配置）
  const mod = await import("../service/request-tools.ts");
  const fakeChannel: any = { shape: "shared", canonicalGraphRoot: root, rootFingerprint: "0123456789abcdef", authorityId: "auth-x", authority: {}, receivers: {} };
  assert.deepEqual(mod.requestToolDescriptors({ allowWrite: true, channel: fakeChannel }).map((d: any) => d.name).sort(),
    ["graph_pending_requests", "graph_request_action"], "开启 ⇒ 两个纸条 MCP 工具可见");
  writeProjectConfig(root, { modules: { request_notes: false } }, "human:gui");
  assert.deepEqual(mod.requestToolDescriptors({ allowWrite: true, channel: fakeChannel }), [], "关闭 ⇒ 纸条 MCP 工具从工具表隐藏");
  assert.throws(() => mod.executeRequestTool("graph_pending_requests", fakeChannel, { expected_root_fp: "0123456789abcdef" }),
    (e: any) => e?.reason === "request_notes_disabled" || /request_notes_disabled/.test(String(e?.message)),
    "关闭 ⇒ 即使直接调用纸条工具也被拒绝（fail-closed）");
  writeProjectConfig(root, { modules: { request_notes: true } }, "human:gui");
  assert.equal(mod.requestToolDescriptors({ allowWrite: true, channel: fakeChannel }).length, 2, "重新开启 ⇒ 工具表恢复");
});

// ---------------------------------------------------------------------------
// ⑦ 负向对照：dist 私有副本把关闭逻辑变异为恒真 ⇒ 关闭态判据必须报红
// ---------------------------------------------------------------------------

test("g-723 ⑤：负向对照 —— 去掉宿主/看板关闭逻辑（dist 副本真实变异）⇒ 关闭态断言必红", async (t) => {
  const { ws, root } = makeWorkspace("modules:\n  request_notes: false\n");
  seedNote(root);
  writeSupervisorSession(root, "sup-1", "t");
  const copy = mkdtempSync(join(TMP_ROOT, "g723-mut-"));
  try {
    cpSync(DIST, copy, { recursive: true });
    const idxPath = join(copy, "index.js");
    const opsPath = join(copy, "core", "ops.js");
    const idx = readFileSync(idxPath, "utf8");
    const ops = readFileSync(opsPath, "utf8");
    const idxAnchor = "const requestNotesEnabledForRoot = (rootForRead) =>\n    readModuleSwitchesForRoot(rootForRead)?.switches?.request_notes?.on !== false;";
    assert.ok(idx.includes(idxAnchor), "宿主关闭逻辑锚点必须存在（否则变异对照无的放矢）");
    const opsRe = /export function isModuleEnabledForRoot\(root, module\) \{[\s\S]*?\n\}/;
    assert.match(ops, opsRe, "看板关闭逻辑锚点必须存在");
    writeFileSync(idxPath, idx.replace(idxAnchor, "const requestNotesEnabledForRoot = (rootForRead) => true;"));
    writeFileSync(opsPath, ops.replace(opsRe, "export function isModuleEnabledForRoot(root, module) { return true; }"));

    const mutatedIndex: any = await import(pathToFileURL(idxPath).href);
    const mutatedOps: any = await import(pathToFileURL(opsPath).href);
    // 变异后的看板投影：关闭态仍下发 notes ⇒ 本文件「关闭 ⇒ notes=null」断言必红
    const mutatedPayload = mutatedOps.boardPayload(root);
    assert.notEqual(mutatedPayload.notes, null, "负向对照：去掉关闭逻辑后看板仍下发纸条投影（证明关闭断言非恒真）");
    // 变异后的宿主：关闭态下 gateway 不再 503、事件也照常布防轮询 ⇒ 本文件关闭态运行时断言必红
    const h = makeHostMock(ws, root);
    let disposer: any = null;
    try {
      disposer = mutatedIndex.apply(h.ctx, {});
      const gateway = mutatedIndex.getRequestGateway();
      const snap = gateway.snapshot(ws);
      assert.equal(snap.ok, true, "负向对照：去掉关闭逻辑后关闭态 snapshot 不再被拒");
      const runtime = mutatedIndex.getRequestRuntime();
      const supervisor = makeAgent(h, { id: "sup-1", status: "idle" });
      emit(h, "agent/created", { agent: supervisor });
      assert.notEqual(runtime.inspect(root), null, "负向对照：去掉关闭逻辑后轮询照常布防");
    } finally {
      try { disposer?.(); } catch { /* ignore */ }
    }
  } finally {
    const resolved = resolve(copy);
    assert.ok(resolved.startsWith(resolve(TMP_ROOT) + sep), `拒绝删除 TMP_ROOT 之外的路径：${resolved}`);
    rmSync(resolved, { recursive: true, force: true });
  }
});
