/**
 * g-702：会话身份分层工具面（shakedown 层；纯分类 + 严格宿主 mock）。
 *
 * 判据对应：
 *  · 判据 1（探测结论另见 docs/g702-session-tool-surface.md 与本文件 mock 能力探测）：
 *    宿主提供 `agent/created` + `agent.ctx.tools.restrict({deny})` 时按身份裁剪；缺任一能力时
 *    整块静默降级（判据 6）。
 *  · 判据 2：普通会话（非主管、非子代理）只见 帮助/只读查询/显式接管；管理/维护类隐藏。
 *  · 判据 3：主管会话加日常管理/派发/评审/验收，仍看不到低频维护类（rebuild/clean_worktree/
 *    unbind/abandon/update_settings/delete_goal/unarchive_goal）。
 *  · 判据 4：普通会话 claim 成功后可见面升级为主管层（同一会话，无需重启）。
 *  · 判据 7：全部 59 个 graph_* 工具在 apply 期照常注册；裁剪只影响 sessions 的可见面。
 *
 * 真实宿主（0.2.2-rc.5）端到端测量在 `g702-tool-surface-real-host.test.ts`（integration 层）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ALL_SESSION_SURFACE_TOOLS,
  MAINTENANCE_TOOLS,
  NORMAL_SESSION_TOOLS,
  SUPERVISOR_DAILY_TOOLS,
  sessionDeniedTools,
  sessionVisibleTools,
  toolSurfaceTierOf,
} from "../tool-surface.ts";
import { init, readSupervisorSession } from "../ops.ts";
import { apply } from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const HOST = join(repoRoot, "dsh-graph-host");
const TMP_ROOT = join(repoRoot, "tmp");

/** 真实注册源里的全部 `graph_*` 工具名（与其它套件同口径：从 `dsh-graph-host/index.js` 解析）。 */
function registeredToolNames(): string[] {
  const src = readFileSync(join(HOST, "index.js"), "utf8");
  const names = new Set<string>();
  for (const m of src.matchAll(/name:\s*"(graph_[a-z_]+)"/g)) names.add(m[1]);
  return [...names].sort();
}

// ---------------------------------------------------------------------------
// ① 分类真源：与注册面精确相等、互斥、覆盖三层
// ---------------------------------------------------------------------------

test("g-702 分类表与真实注册面精确相等（59 个 graph_* 工具三层全覆盖、无重叠、无残留）", () => {
  const real = registeredToolNames();
  assert.equal(real.length, 59, `真实注册工具名应为 59 个（实得 ${real.length}）`);
  const all = [...ALL_SESSION_SURFACE_TOOLS];
  assert.equal(new Set(all).size, all.length, "分层表内不得有重复工具名");
  assert.equal(all.length, 59, "三层并集应恰为 59 个工具");
  assert.deepEqual([...all].sort(), real, "分层表必须与真实注册工具名集合精确相等（新增工具必须归类）");

  // 三层互斥
  const n = new Set(NORMAL_SESSION_TOOLS);
  const d = new Set(SUPERVISOR_DAILY_TOOLS);
  const m = new Set(MAINTENANCE_TOOLS);
  for (const name of NORMAL_SESSION_TOOLS) assert.ok(!d.has(name) && !m.has(name), `${name} 不得跨层`);
  for (const name of SUPERVISOR_DAILY_TOOLS) assert.ok(!m.has(name), `${name} 不得跨层`);
  assert.equal(toolSurfaceTierOf("graph_help"), "normal");
  assert.equal(toolSurfaceTierOf("graph_create_goal"), "daily");
  assert.equal(toolSurfaceTierOf("graph_rebuild"), "maintenance");
  assert.equal(toolSurfaceTierOf("not_a_tool"), null);

  // 口径抽样：普通层 = 帮助/只读/显式接管
  for (const name of ["graph_help", "graph_claim_supervisor", "graph_get_settings", "graph_validate", "graph_memory_recall", "graph_list_worktrees"]) {
    assert.ok(n.has(name), `${name} 必须属于普通会话可见层`);
  }
  for (const name of ["graph_create_goal", "graph_start_attempt", "graph_resolve_accept", "graph_transition", "graph_fill_card"]) {
    assert.ok(!n.has(name), `${name} 是管理类，普通会话不得可见`);
  }
  // 低频维护类：普通与主管两层都隐藏
  for (const name of ["graph_rebuild", "graph_clean_worktree", "graph_unbind_goal_child", "graph_abandon_attempt", "graph_update_settings", "graph_delete_goal", "graph_unarchive_goal"]) {
    assert.ok(m.has(name), `${name} 必须归维护类`);
    assert.ok(!sessionVisibleTools("normal").includes(name), `${name} 对普通会话隐藏`);
    assert.ok(!sessionVisibleTools("supervisor").includes(name), `${name} 对主管会话同样隐藏`);
  }
  // 纯函数：deny 候选 = 全部 − 可见层
  assert.equal(sessionDeniedTools("normal").length, 59 - NORMAL_SESSION_TOOLS.length);
  assert.equal(sessionDeniedTools("supervisor").length, MAINTENANCE_TOOLS.length);
  assert.deepEqual(sessionDeniedTools("supervisor"), [...MAINTENANCE_TOOLS]);
  assert.equal(sessionDeniedTools("normal").length + sessionVisibleTools("normal").length, 59);
  assert.equal(sessionDeniedTools("supervisor").length + sessionVisibleTools("supervisor").length, 59);
});

// ---------------------------------------------------------------------------
// 严格宿主 mock（与 g-480 夹具同构：分层 + 作用域过滤 + 校验先于效果）
// ---------------------------------------------------------------------------

type RestrictCall = { agentId: string; deny: string[]; allow?: string[] };

type HostMock = {
  ws: string;
  root: string;
  events: Map<string, Function[]>;
  restrictCalls: RestrictCall[];
  ctx: any;
  globalSet: () => Set<string>;
  registered: string[];
  registeredDefs: Map<string, any>;
  sections: any[];
};

function makeWorkspace(projectYaml: string): { ws: string; root: string } {
  mkdirSync(TMP_ROOT, { recursive: true });
  const ws = mkdtempSync(join(TMP_ROOT, "g702-ws-"));
  const root = join(ws, ".dsh-graph");
  mkdirSync(root, { recursive: true });
  init(root);
  writeFileSync(join(root, "project.yaml"), projectYaml);
  return { ws, root };
}

function makeHostMock(ws: string, opts: { on?: boolean; restrict?: boolean; hostTools?: string[] } = {}): HostMock {
  const sections: any[] = [];
  const registered: string[] = [];
  const registeredDefs = new Map<string, any>();
  const events = new Map<string, Function[]>();
  const restrictCalls: RestrictCall[] = [];
  const globalSet = new Set<string>(opts.hostTools ?? ["read", "write", "edit", "bash"]);
  const ctx: any = {
    get: (key: string) => (key === "systemPrompt" ? { section: (s: any) => { sections.push(s); return () => {}; } } : undefined),
    effect: (fn: any) => { if (typeof fn === "function") fn(); return () => {}; },
    tools: {
      register: (def: any) => {
        registered.push(def.name);
        registeredDefs.set(def.name, def);
        globalSet.add(def.name);
        return () => {};
      },
      get: (name: string) => (globalSet.has(name) ? { name } : undefined),
    },
  };
  if (opts.restrict !== false) ctx.tools.restrict = () => () => {};
  if (opts.on !== false) {
    ctx.on = (ev: string, fn: Function) => {
      const arr = events.get(ev) ?? [];
      arr.push(fn);
      events.set(ev, arr);
      return () => {};
    };
  }
  return { ws, root: join(ws, ".dsh-graph"), events, restrictCalls, ctx, globalSet: () => globalSet, registered, registeredDefs, sections };
}

function makeAgent(
  h: HostMock,
  opts: { id?: string; cwd?: string | null; own?: string[]; parent?: string; hidden?: string[] } = {},
) {
  const id = opts.id ?? "s-x";
  const ownPlane = new Set<string>(opts.own ?? []);
  const restrictable = new Set<string>([...h.globalSet(), ...ownPlane]);
  const visible = new Set<string>([...h.globalSet(), ...ownPlane]);
  for (const n of opts.hidden ?? []) visible.delete(n);
  const layers: Array<{ allow: Set<string> | null; deny: Set<string> }> = [];
  const agent: any = { id, session: { id, header: opts.parent ? { parentSession: opts.parent } : {} } };
  if (opts.cwd !== null) agent.session.header.cwd = opts.cwd ?? h.ws;
  agent.__visible = visible;
  const admitted = (name: string) => layers.every((l) => (!l.allow || l.allow.has(name)) && !l.deny.has(name));
  agent.ctx = {
    effect: (fn: any) => { const d = typeof fn === "function" ? fn() : undefined; return () => { if (typeof d === "function") d(); }; },
    tools: {
      get: (name: string, scope?: any) =>
        (scope
          ? (visible.has(name) && (ownPlane.has(name) || admitted(name)) ? { name } : undefined)
          : (h.globalSet().has(name) ? { name } : undefined)),
      restrict: (filter: any) => {
        const allowNames: string[] | undefined = filter?.allow;
        const denyNames: string[] | undefined = filter?.deny;
        if (allowNames === undefined && denyNames === undefined) throw new Error("tools.restrict({}) is a no-op");
        for (const n of [...(allowNames ?? []), ...(denyNames ?? [])]) {
          if (n === "run_code") throw new Error('tools.restrict() cannot name "run_code"');
          if (!restrictable.has(n)) throw new Error(`tools.restrict() names unknown global tool "${n}"`);
        }
        const layer = { allow: allowNames === undefined ? null : new Set(allowNames), deny: new Set(denyNames ?? []) };
        layers.push(layer);
        const rec: RestrictCall = { agentId: id, deny: [...layer.deny] };
        if (allowNames !== undefined) rec.allow = [...allowNames];
        h.restrictCalls.push(rec);
        return () => { const at = layers.indexOf(layer); if (at >= 0) layers.splice(at, 1); };
      },
      schemas: () => [...visible]
        .filter((n) => (ownPlane.has(n) ? true : admitted(n)))
        .map((n) => ({ name: n })),
    },
  };
  return agent;
}

function createAgent(h: HostMock, opts: Parameters<typeof makeAgent>[1] = {}) {
  const agent = makeAgent(h, opts);
  for (const fn of h.events.get("agent/created") ?? []) fn({ agent });
  return agent;
}

const schemaNames = (agent: any): string[] => agent.ctx.tools.schemas().map((s: any) => s.name);

// ---------------------------------------------------------------------------
// ② / ③ 按身份裁剪
// ---------------------------------------------------------------------------

test("g-702 判据2：普通会话只见帮助/只读/显式接管 —— 管理类与维护类被隐藏，宿主工具不受影响", () => {
  const { ws } = makeWorkspace("supervisor:\n  session: sup-other\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  assert.equal(h.registered.length, 59, "apply 期仍注册全部 59 个工具（判据 7）");
  const agent = createAgent(h, { id: "normal-1" });
  const names = schemaNames(agent);
  assert.deepEqual(
    names.filter((n: string) => n.startsWith("graph_")).sort(),
    [...NORMAL_SESSION_TOOLS].sort(),
    "普通会话 graph_* 可见面恰为普通层",
  );
  for (const hidden of ["graph_create_goal", "graph_start_attempt", "graph_resolve_accept", "graph_set_criteria", "graph_rebuild", "graph_clean_worktree", "graph_update_settings"]) {
    assert.ok(!names.includes(hidden), `${hidden} 不得对普通会话可见`);
  }
  for (const hostTool of ["read", "write", "edit", "bash"]) assert.ok(names.includes(hostTool), `非 graph 宿主工具 ${hostTool} 不受身份裁剪`);
  assert.equal(h.restrictCalls.length, 1, "恰一次身份层 restrict");
  assert.deepEqual([...h.restrictCalls[0].deny].sort(), [...sessionDeniedTools("normal")].sort(), "deny 恰为普通层隐藏候选");
  assert.equal(h.restrictCalls[0].allow, undefined, "只下 deny，绝不下 allow（避免裁掉宿主工具）");
});

test("g-702 判据3：主管会话可见日常管理/派发/评审/验收，但低频维护类仍隐藏", () => {
  const { ws } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const agent = createAgent(h, { id: "sup-1" });
  const names = schemaNames(agent);
  const graph = names.filter((n: string) => n.startsWith("graph_")).sort();
  assert.deepEqual(graph, [...sessionVisibleTools("supervisor")].sort(), "主管会话 graph_* 可见面 = 普通层 ∪ 日常层");
  for (const visible of ["graph_create_goal", "graph_set_criteria", "graph_start_attempt", "graph_start_review", "graph_resolve_accept", "graph_transition", "graph_fill_card", "graph_claim_request"]) {
    assert.ok(names.includes(visible), `日常工具 ${visible} 必须对主管可见`);
  }
  for (const hidden of ["graph_rebuild", "graph_clean_worktree", "graph_unbind_goal_child", "graph_abandon_attempt", "graph_update_settings", "graph_delete_goal", "graph_unarchive_goal"]) {
    assert.ok(!names.includes(hidden), `低频维护类 ${hidden} 不得对主管可见`);
  }
  assert.deepEqual([...h.restrictCalls[0].deny].sort(), [...MAINTENANCE_TOOLS].sort(), "主管层 deny 恰为维护类");
});

test("g-702 判据2/6：子代理不接收身份层裁剪（既有角色 allow + 纸条 deny 接管）；无 cwd 不猜 workspace", () => {
  const { ws } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  // 子代理：显式 parent → 身份层跳过（不应出现 identity 的 deny 调用）
  const child = createAgent(h, { id: "sub-1", parent: "sup-1" });
  assert.equal(schemaNames(child).filter((n: string) => n.startsWith("graph_")).length, 57, "身份层不裁剪子代理；只被既有纸条裁剪去掉 2 个消费工具");
  assert.deepEqual(h.restrictCalls, [{ agentId: "sub-1", deny: ["graph_claim_request", "graph_ack_request"] }], "子代理只触发既有纸条裁剪，无身份层 restrict");
  // 无 cwd：不猜 workspace ⇒ 不裁剪、不抛错（与模块裁剪同一 fail-safe 口径）
  const nocwd = createAgent(h, { id: "s-nocwd", cwd: null });
  assert.equal(schemaNames(nocwd).filter((n: string) => n.startsWith("graph_")).length, 59, "无 cwd ⇒ 不裁剪");
  assert.equal(h.restrictCalls.length, 1, "无 cwd ⇒ 不新增 restrict");
});

test("g-702 判据6：宿主缺 ctx.on 或 tools.restrict ⇒ 静默降级，工具照常全部可见、apply 不抛错", () => {
  for (const opts of [{ on: false }, { restrict: false }, { on: false, restrict: false }]) {
    const { ws } = makeWorkspace("supervisor:\n  session: sup-1\n");
    const h = makeHostMock(ws, opts);
    assert.doesNotThrow(() => apply(h.ctx, {}), `降级 ${JSON.stringify(opts)} 下 apply 不得抛错`);
    assert.equal(h.registered.length, 59, "降级不改变注册面");
    const normal = makeAgent(h, { id: "normal-x" });
    assert.equal(schemaNames(normal).filter((n: string) => n.startsWith("graph_")).length, 59, "无裁剪能力 ⇒ 全部工具照常可见");
    assert.equal(schemaNames(normal).length, 59 + 4, "含宿主 4 个工具也全部可见");
    assert.deepEqual(h.restrictCalls, [], "无裁剪能力 ⇒ 零 restrict 调用");
  }
});

// ---------------------------------------------------------------------------
// ④ 接管后工具面升级
// ---------------------------------------------------------------------------

test("g-702 判据4：普通会话 claim 成为主管后，同一会话的可见面升级为主管层（维护类仍隐藏）", () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-other\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const agent = createAgent(h, { id: "claimant-1" });
  assert.ok(!schemaNames(agent).includes("graph_create_goal"), "claim 前：普通会话看不到管理工具");
  assert.ok(schemaNames(agent).includes("graph_claim_supervisor"), "claim 前：显式接管入口可见");
  assert.equal(h.restrictCalls.length, 1, "claim 前：一次普通层 restrict");

  const claimDef = h.registeredDefs.get("graph_claim_supervisor");
  assert.ok(claimDef?.execute, "graph_claim_supervisor 必须已注册");
  const out: any = claimDef.execute({}, { agent, signal: new AbortController().signal });
  assert.equal(out.supervisor_session, "claimant-1", "claim 成功更新 supervisor.session");
  assert.equal(readSupervisorSession(root), "claimant-1", "project.yaml 已登记新主管");

  const after = schemaNames(agent);
  assert.ok(after.includes("graph_create_goal"), "claim 后：管理工具可见");
  assert.ok(after.includes("graph_start_attempt"), "claim 后：派发工具可见");
  assert.ok(after.includes("graph_resolve_accept"), "claim 后：验收工具可见");
  for (const hidden of MAINTENANCE_TOOLS) assert.ok(!after.includes(hidden), `claim 后维护类 ${hidden} 仍隐藏`);
  assert.deepEqual(
    after.filter((n: string) => n.startsWith("graph_")).sort(),
    [...sessionVisibleTools("supervisor")].sort(),
    "claim 后可见面 = 主管层",
  );
  assert.equal(h.restrictCalls.length, 2, "claim 后：旧普通层限制被撤销、追加一次主管层 restrict");
  assert.deepEqual([...h.restrictCalls[1].deny].sort(), [...MAINTENANCE_TOOLS].sort(), "升级后的 deny 恰为维护类");

  // 幂等：再次 claim 不重复叠加限制（同层同 root 直接复用状态）
  const again: any = claimDef.execute({}, { agent, signal: new AbortController().signal });
  assert.equal(again.supervisor_session, "claimant-1");
  assert.equal(h.restrictCalls.length, 2, "重复 claim 不重复 restrict");
});

test("g-702 判据7：裁剪只动可见面 —— 注册清单在普通/主管/claim 前后保持不变", () => {
  const { ws } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const before = [...h.registered].sort();
  createAgent(h, { id: "normal-1" });
  createAgent(h, { id: "sup-1" });
  assert.equal(h.registered.length, 59, "任何身份下注册数恒为 59");
  assert.deepEqual([...h.registered].sort(), before, "注册清单不随可见面裁剪变化");
});
