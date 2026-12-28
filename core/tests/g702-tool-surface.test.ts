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
 *  · 判据 7：全部 graph_* 工具在 apply 期照常注册；裁剪只影响 sessions 的可见面。
 *
 * 真实宿主（0.2.2-rc.5）端到端测量在 `g702-tool-surface-real-host.test.ts`（integration 层）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ALL_SESSION_SURFACE_TOOLS,
  CHILD_ACCESSIBLE_WRITE_TOOLS,
  EXISTING_AUTH_WRITE_TOOLS,
  HIDDEN_READ_ONLY_TOOLS,
  MAINTENANCE_MODE_TOOL,
  MAINTENANCE_TOOLS,
  NORMAL_SESSION_TOOLS,
  SUPERVISOR_DAILY_TOOLS,
  SUPERVISOR_WRITE_TOOLS,
  isChildAccessibleWriteTool,
  needsSupervisorWriteAuth,
  sessionDeniedTools,
  sessionVisibleTools,
  toolSurfaceTierOf,
} from "../tool-surface.ts";
import { init, readSupervisorSession, findGoalFile, saveGoal } from "../ops.ts";
import { appendEvent, readEvents } from "../events.ts";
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

test("g-702 分类表与真实注册面精确相等（64 个 graph_* 工具三层全覆盖、无重叠、无残留）", () => {
  const real = registeredToolNames();
  assert.equal(real.length, 64, `真实注册工具名应为 64 个（实得 ${real.length}）`);
  const all = [...ALL_SESSION_SURFACE_TOOLS];
  assert.equal(new Set(all).size, all.length, "分层表内不得有重复工具名");
  assert.equal(all.length, 64, "三层并集应恰为 64 个工具");
  assert.deepEqual([...all].sort(), real, "分层表必须与真实注册工具名集合精确相等（新增工具必须归类）");

  // 三层互斥
  const n = new Set(NORMAL_SESSION_TOOLS);
  const d = new Set(SUPERVISOR_DAILY_TOOLS);
  const m = new Set(MAINTENANCE_TOOLS);
  for (const name of NORMAL_SESSION_TOOLS) assert.ok(!d.has(name) && !m.has(name), `${name} 不得跨层`);
  for (const name of SUPERVISOR_DAILY_TOOLS) assert.ok(!m.has(name), `${name} 不得跨层`);
  assert.equal(toolSurfaceTierOf("graph_help"), "normal");
  assert.equal(toolSurfaceTierOf("graph_create_goal"), "normal");
  assert.equal(toolSurfaceTierOf("graph_board"), "normal");
  assert.equal(toolSurfaceTierOf("graph_query_goal"), "normal");
  assert.equal(toolSurfaceTierOf("graph_rebuild"), "maintenance");
  assert.equal(toolSurfaceTierOf("not_a_tool"), null);

  // 口径抽样：普通层 = 帮助/只读/显式接管
  for (const name of ["graph_help", "graph_claim_supervisor", "graph_get_settings", "graph_board", "graph_query_goal", "graph_create_goal", "graph_validate", "graph_memory_recall", "graph_list_worktrees"]) {
    assert.ok(n.has(name), `${name} 必须属于普通会话可见层`);
  }
  for (const name of ["graph_start_attempt", "graph_resolve_accept", "graph_transition", "graph_fill_card"]) {
    assert.ok(!n.has(name), `${name} 是管理类，普通会话不得可见`);
  }
  // 低频维护类：普通与主管两层都隐藏
  for (const name of ["graph_rebuild", "graph_clean_worktree", "graph_unbind_goal_child", "graph_abandon_attempt", "graph_update_settings", "graph_delete_goal", "graph_unarchive_goal"]) {
    assert.ok(m.has(name), `${name} 必须归维护类`);
    assert.ok(!sessionVisibleTools("normal").includes(name), `${name} 对普通会话隐藏`);
    assert.ok(!sessionVisibleTools("supervisor").includes(name), `${name} 对主管会话同样隐藏`);
  }
  // 纯函数：deny 候选 = 全部 − 可见层
  assert.equal(sessionDeniedTools("normal").length, 64 - NORMAL_SESSION_TOOLS.length);
  assert.equal(sessionDeniedTools("supervisor").length, MAINTENANCE_TOOLS.length);
  assert.deepEqual(sessionDeniedTools("supervisor"), [...MAINTENANCE_TOOLS]);
  assert.equal(sessionDeniedTools("normal").length + sessionVisibleTools("normal").length, 64);
  assert.equal(sessionDeniedTools("supervisor").length + sessionVisibleTools("supervisor").length, 64);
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
  // g-723 起纸条默认关闭；本套件只验证身份分层可见面，显式开启纸条以保持既有身份层计数。
  writeFileSync(join(root, "project.yaml"), projectYaml + "modules:\n  request_notes: true\n");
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
  assert.equal(h.registered.length, 64, "apply 期仍注册全部 64 个工具（判据 7）");
  const agent = createAgent(h, { id: "normal-1" });
  const names = schemaNames(agent);
  assert.deepEqual(
    names.filter((n: string) => n.startsWith("graph_")).sort(),
    [...NORMAL_SESSION_TOOLS].sort(),
    "普通会话 graph_* 可见面恰为普通层",
  );
  for (const hidden of ["graph_start_attempt", "graph_resolve_accept", "graph_set_criteria", "graph_rebuild", "graph_clean_worktree", "graph_update_settings"]) {
    assert.ok(!names.includes(hidden), `${hidden} 不得对普通会话可见`);
  }
  for (const visible of ["graph_board", "graph_query_goal", "graph_create_goal"]) {
    assert.ok(names.includes(visible), `${visible} 应对普通会话可见（g-762：只读看板 + backlog 创建）`);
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
  assert.equal(schemaNames(child).filter((n: string) => n.startsWith("graph_")).length, 54, "身份层不裁剪子代理；子代理基线 deny 去掉 2 个纸条消费工具 + 维护通道开关 + 7 个维护工具");
  assert.deepEqual(h.restrictCalls, [{ agentId: "sub-1", deny: ["graph_claim_request", "graph_ack_request", MAINTENANCE_MODE_TOOL, ...MAINTENANCE_TOOLS] }], "子代理触发基线 deny（纸条 + 维护通道开关 + 维护工具），无身份层 restrict");
  // 无 cwd：不猜 workspace ⇒ 不裁剪、不抛错（与模块裁剪同一 fail-safe 口径）
  const nocwd = createAgent(h, { id: "s-nocwd", cwd: null });
  assert.equal(schemaNames(nocwd).filter((n: string) => n.startsWith("graph_")).length, 64, "无 cwd ⇒ 不裁剪");
  assert.equal(h.restrictCalls.length, 1, "无 cwd ⇒ 不新增 restrict");
});

test("g-702 判据6：宿主缺 ctx.on 或 tools.restrict ⇒ 静默降级，工具照常全部可见、apply 不抛错", () => {
  for (const opts of [{ on: false }, { restrict: false }, { on: false, restrict: false }]) {
    const { ws } = makeWorkspace("supervisor:\n  session: sup-1\n");
    const h = makeHostMock(ws, opts);
    assert.doesNotThrow(() => apply(h.ctx, {}), `降级 ${JSON.stringify(opts)} 下 apply 不得抛错`);
    assert.equal(h.registered.length, 64, "降级不改变注册面");
    const normal = makeAgent(h, { id: "normal-x" });
    assert.equal(schemaNames(normal).filter((n: string) => n.startsWith("graph_")).length, 64, "无裁剪能力 ⇒ 全部工具照常可见");
    assert.equal(schemaNames(normal).length, 64 + 4, "含宿主 4 个工具也全部可见");
    assert.deepEqual(h.restrictCalls, [], "无裁剪能力 ⇒ 零 restrict 调用");
  }
});

// ---------------------------------------------------------------------------
// ④ 接管后工具面升级
// ---------------------------------------------------------------------------

test("g-702 判据4 + g-739 判据4：普通会话 claim 成为主管后升级主管层并自动开启维护通道；局内可自行关闭", () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-other\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const agent = createAgent(h, { id: "claimant-1" });
  assert.ok(!schemaNames(agent).includes("graph_start_attempt"), "claim 前：普通会话看不到管理工具");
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
  // g-739 判据4：claim 成功 ⇒ 维护通道自动开启（纯内存态）⇒ 7 个维护工具全部可见
  for (const visible of MAINTENANCE_TOOLS) assert.ok(after.includes(visible), `claim 后维护类 ${visible} 自动可见`);
  assert.deepEqual(
    after.filter((n: string) => n.startsWith("graph_")).sort(),
    [...sessionVisibleTools("supervisor", { maintenance: true })].sort(),
    "claim 后可见面 = 主管层 + 维护通道（全部 62）",
  );
  assert.deepEqual(out.maintenance, {
    enabled: true,
    tools: [...MAINTENANCE_TOOLS],
    project_settings: { read: "graph_get_settings", update: "graph_update_settings", examples: ["reviewer", "regions"] },
    close: 'graph_maintenance_mode(action="disable")',
  }, "claim 返回值带维护通道状态与项目 settings 读取/修改指引");
  assert.match(out.hint, /graph_get_settings/, "hint 指引 graph_get_settings");
  assert.match(out.hint, /graph_update_settings/, "hint 指引 graph_update_settings");
  assert.match(out.hint, /reviewer/, "hint 点明 reviewer");
  assert.match(out.hint, /regions/, "hint 点明 regions");
  assert.match(out.hint, /graph_maintenance_mode\(action="disable"\)/, "hint 指引完成项目设置后自行关闭维护通道");
  assert.match(out.hint, /无需 compact/, "hint 明确无需 compact 才能维护");
  assert.equal(h.restrictCalls.length, 1, "claim 后旧普通层限制被撤销；全部可见时不再追加 deny（无新 restrict）");

  // 幂等：再次 claim 不重复叠加限制（同层同 root 同维护状态直接复用状态）
  const again: any = claimDef.execute({}, { agent, signal: new AbortController().signal });
  assert.equal(again.supervisor_session, "claimant-1");
  assert.equal(h.restrictCalls.length, 1, "重复 claim 不重复 restrict");

  // 主管自行关闭维护通道 ⇒ 恢复主管层（维护类重新隐藏，deny 恰为维护类）
  const maintDef = h.registeredDefs.get("graph_maintenance_mode");
  const off: any = maintDef.execute({ action: "disable" }, { agent, signal: new AbortController().signal });
  assert.equal(off.maintenance, false, "disable 后维护通道关闭");
  const afterOff = schemaNames(agent);
  for (const hidden of MAINTENANCE_TOOLS) assert.ok(!afterOff.includes(hidden), `disable 后维护类 ${hidden} 重新隐藏`);
  assert.deepEqual(
    afterOff.filter((n: string) => n.startsWith("graph_")).sort(),
    [...sessionVisibleTools("supervisor")].sort(),
    "disable 后可见面 = 主管层",
  );
  assert.equal(h.restrictCalls.length, 2, "disable 后追加一次主管层 restrict");
  assert.deepEqual([...h.restrictCalls[1].deny].sort(), [...MAINTENANCE_TOOLS].sort(), "关闭后的 deny 恰为维护类");
});

test("g-702 判据7：裁剪只动可见面 —— 注册清单在普通/主管/claim 前后保持不变", () => {
  const { ws } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const before = [...h.registered].sort();
  createAgent(h, { id: "normal-1" });
  createAgent(h, { id: "sup-1" });
  assert.equal(h.registered.length, 64, "任何身份下注册数恒为 64");
  assert.deepEqual([...h.registered].sort(), before, "注册清单不随可见面裁剪变化");
});

// ---------------------------------------------------------------------------
// g-702 返工：写授权分类真源 + 主管写入口拒绝（判据 5）
// ---------------------------------------------------------------------------

test("g-702 返工分类：主管写工具 = 隐藏写面扣除只读与既有授权项（单一真源，无遗漏无重叠）", () => {
  const hidden = [...SUPERVISOR_DAILY_TOOLS, ...MAINTENANCE_TOOLS];
  assert.equal(NORMAL_SESSION_TOOLS.length, 12, "普通层 12（帮助/只读/只读看板/显式接管/backlog 创建）");
  assert.equal(SUPERVISOR_DAILY_TOOLS.length, 45, "主管日常层 45（含维护通道开关）");
  assert.equal(MAINTENANCE_TOOLS.length, 7, "维护层 7");
  assert.equal(ALL_SESSION_SURFACE_TOOLS.length, 64, "总注册面 64");
  assert.equal(sessionVisibleTools("supervisor").length, 57, "主管可见 57（12 + 45）");
  // 主管写集合与隐藏写面的补集关系：隐藏 = 只读 ∪ 既有授权 ∪ 主管写（互斥且穷尽）
  const groups = [
    [...HIDDEN_READ_ONLY_TOOLS],
    [...EXISTING_AUTH_WRITE_TOOLS],
    [...SUPERVISOR_WRITE_TOOLS],
  ];
  const all = groups.flat();
  assert.equal(new Set(all).size, all.length, "三类互不重叠");
  assert.deepEqual([...all].sort(), [...hidden].sort(), "三类并集恰为隐藏面（daily + maintenance）");
  assert.equal(SUPERVISOR_WRITE_TOOLS.length, 44, "主管写工具 44（52 隐藏 − 1 只读 − 7 既有授权）");
  for (const name of ["graph_batch_manage", "graph_resolve_accept", "graph_update_settings", "graph_delete_goal", "graph_rebuild", "graph_clean_worktree"]) {
    assert.ok(SUPERVISOR_WRITE_TOOLS.includes(name), `${name} 必须在主管写授权守卫集合`);
    assert.equal(needsSupervisorWriteAuth(name, {}), true, `${name} 需要当前主管授权`);
  }
  // g-762：graph_create_goal 属普通层可见，仅「指定 version」需要当前主管授权
  assert.equal(needsSupervisorWriteAuth("graph_create_goal", {}), false, "不指定 version：普通会话可创建 backlog");
  assert.equal(needsSupervisorWriteAuth("graph_create_goal", { version: "v-t" }), true, "指定 version：仍须当前主管");
  for (const name of ["graph_claim_request", "graph_ack_request", "graph_care_outcome", "graph_attach_shared_card", "graph_detach_shared_card", "graph_unbind_goal_child", "graph_abandon_attempt"]) {
    assert.ok(EXISTING_AUTH_WRITE_TOOLS.includes(name), `${name} 保既有授权（不重复拦截、不改变错误形状）`);
    assert.equal(needsSupervisorWriteAuth(name, {}), false, `${name} 不进入通用主管守卫`);
  }
  assert.deepEqual([...HIDDEN_READ_ONLY_TOOLS], ["graph_delta"]);
  assert.equal(needsSupervisorWriteAuth("graph_delta", {}), false, "只读隐藏工具不受写授权守卫");
  // 普通层中除 graph_create_goal（仅带 version 才需主管）外一律不受写守卫
  for (const name of NORMAL_SESSION_TOOLS) {
    if (name === "graph_create_goal") continue;
    assert.equal(needsSupervisorWriteAuth(name, {}), false, `${name} 不受写守卫`);
  }
  // graph_delete_card：普通删除需主管；detach_only 分支保持既有 owner/主管授权
  assert.equal(needsSupervisorWriteAuth("graph_delete_card", {}), true);
  assert.equal(needsSupervisorWriteAuth("graph_delete_card", { detach_only: true }), false);
  // 子代理免守卫集合 = 角色契约内写工具
  for (const name of CHILD_ACCESSIBLE_WRITE_TOOLS) {
    assert.ok(SUPERVISOR_WRITE_TOOLS.includes(name), `${name} 是主管写工具，但子代理契约内放行`);
    assert.equal(isChildAccessibleWriteTool(name), true);
  }
  assert.equal(isChildAccessibleWriteTool("graph_batch_manage"), false, "accept 类不得被子代理豁免");
  assert.equal(isChildAccessibleWriteTool("graph_resolve_accept"), false, "accept 类不得被子代理豁免");
});

test("g-702 判据5（返工）：隐藏写工具直接调用按当前主管会话授权被拒且零副作用；executor 子代理不被误伤", async () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const sup = createAgent(h, { id: "sup-1" });
  const oldSup = createAgent(h, { id: "old-sup" });
  const normal = createAgent(h, { id: "normal-1" });
  const child = createAgent(h, { id: "child-exec-1", parent: "sup-1" });
  const sig = () => new AbortController().signal;
  const call = (name: string, args: Record<string, unknown>, agent: any) =>
    h.registeredDefs.get(name).execute(args, { agent, signal: sig() });

  const goal = (await call("graph_create_goal", { title: "review 目标", version: "v-t" }, sup)).goal;
  await call("graph_set_criteria", { goal, criteria: ["判据一：产品行为"] }, sup);
  await call("graph_transition", { goal, to: "in_progress" }, sup);
  await call("graph_transition", { goal, to: "review" }, sup);
  assert.equal(readSupervisorSession(root), "sup-1");

  const goalFile = findGoalFile(root, goal);
  const goalBytes = readFileSync(goalFile, "utf8");
  const eventsBefore = readEvents(root).length;
  const projectYaml = readFileSync(join(root, "project.yaml"), "utf8");

  // 旧主管（曾可见主管面）、普通会话、未绑定 reviewer 的子代理：accept 写入口一律被拒
  for (const [label, agent] of [["旧主管", oldSup], ["普通会话", normal], ["executor 子代理", child]] as const) {
    await assert.rejects(
      async () => call("graph_batch_manage", { action: "accept", goals: [goal] }, agent),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
      `${label} 调 graph_batch_manage(accept) 必须被拒`,
    );
    await assert.rejects(
      async () => call("graph_resolve_accept", { goal, verdict: "accept" }, agent),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
      `${label} 调 graph_resolve_accept 必须被拒`,
    );
  }
  // force / fast_track 旁路同样必须被拒
  for (const args of [
    { goal, verdict: "accept", force: true, reason: "x" },
    { goal, verdict: "accept", fast_track: true },
  ]) {
    await assert.rejects(
      async () => call("graph_resolve_accept", args, oldSup),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
    );
    await assert.rejects(
      async () => call("graph_resolve_accept", args, normal),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
    );
  }
  // 其它隐藏写工具（主管日常层 + 维护层）直接调用同样被拒
  for (const [name, args] of [
    ["graph_create_goal", { title: "越权", version: "v-t" }],
    ["graph_set_criteria", { goal, criteria: ["x"] }],
    ["graph_update_settings", { patch: { executor: { provider: "evil" } } }],
    ["graph_rebuild", {}],
    ["graph_archive_goal", { goal }],
  ] as const) {
    await assert.rejects(
      async () => call(name, args as any, normal),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
      `普通会话直接调 ${name} 必须被拒`,
    );
  }
  // 零副作用：目标逐字节不变、事件流零新增、project.yaml 零改动、仍非 delivered
  assert.equal(readFileSync(goalFile, "utf8"), goalBytes, "拒绝不得改 goal.md");
  assert.equal(readEvents(root).length, eventsBefore, "拒绝不得写任何事件（含 batch.authorized）");
  assert.equal(readFileSync(join(root, "project.yaml"), "utf8"), projectYaml, "拒绝不得改 project.yaml");
  assert.ok(!readEvents(root).some((e: any) => e.event.startsWith("batch.")), "无 batch 事件");

  // 当前主管成功（正对照）：batch accept 走既有交付门禁并写 batch.authorized
  const ok: any = await call("graph_batch_manage", { action: "accept", goals: [goal] }, sup);
  assert.equal(ok.all_ok, true, "当前主管可批量验收");
  assert.equal(ok.counts.succeeded, 1);
  assert.equal(loadGoalStatus(goalFile), "delivered");

  // executor 子代理：graph_report_status / graph_transition 不被误伤（真实 parentSession 形态）
  const g2 = (await call("graph_create_goal", { title: "执行目标", version: "v-t" }, sup)).goal;
  await call("graph_set_criteria", { goal: g2, criteria: ["判据一：产品行为"] }, sup);
  await call("graph_transition", { goal: g2, to: "in_progress" }, sup);
  const attDir = join(dirname(findGoalFile(root, g2)), "attempts", "att-001");
  mkdirSync(attDir, { recursive: true });
  saveGoal(join(attDir, "attempt.md"), {
    meta: {
      id: "att-001", goal: g2, status: "in_progress", result: "pending",
      child_id: "child-exec-1", started_at: "2026-12-18T00:00:00+08:00",
      baseline_commit: "abc123", status_line: "开工", status_state: "working",
    },
    body: "",
  } as any);
  const rep: any = await call("graph_report_status", { goal: g2, attempt: "att-001", status: "阶段完成", state: "working" }, child);
  assert.equal(rep.ok, true, "executor 子代理可 graph_report_status");
  const tr: any = await call("graph_transition", { goal: g2, to: "blocked", reason: "等待依赖" }, child);
  assert.equal(tr.ok, true, "executor 子代理可 graph_transition");
  // 同一工具普通会话调用仍被拒且零副作用
  const g2Bytes = readFileSync(findGoalFile(root, g2), "utf8");
  const evs2 = readEvents(root).length;
  await assert.rejects(
    async () => call("graph_transition", { goal: g2, to: "review" }, normal),
    (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
  );
  assert.equal(readFileSync(findGoalFile(root, g2), "utf8"), g2Bytes);
  assert.equal(readEvents(root).length, evs2);

  // reviewer 身份仍按既有 assertNotReviewerIdentity 被拒 accept（有 parentSession 的真实 child 形态）
  const g3 = (await call("graph_create_goal", { title: "评审目标", version: "v-t" }, sup)).goal;
  await call("graph_set_criteria", { goal: g3, criteria: ["判据一：产品行为"] }, sup);
  await call("graph_transition", { goal: g3, to: "in_progress" }, sup);
  await call("graph_transition", { goal: g3, to: "review" }, sup);
  appendEvent(root, {
    actor: "agent:rev-child-1",
    event: "review.bound",
    goal: g3,
    details: {
      review_id: "rev-att-001-01", source_attempt: "att-001",
      candidate_sha: "abc123", reviewer_child_id: "rev-child-1",
      parent_session_id: "sup-1",
    },
  });
  const reviewer = createAgent(h, { id: "rev-child-1", parent: "sup-1" });
  const g3Bytes = readFileSync(findGoalFile(root, g3), "utf8");
  const evs3 = readEvents(root).length;
  await assert.rejects(
    async () => call("graph_batch_manage", { action: "accept", goals: [g3] }, reviewer),
    (e: any) => e instanceof Error && /复核子代理身份不得执行「graph_batch_manage\(accept\)」/.test(e.message),
    "reviewer 仍由既有 assertNotReviewerIdentity 拒绝（错误形状保持）",
  );
  await assert.rejects(
    async () => call("graph_resolve_accept", { goal: g3, verdict: "accept", force: true, reason: "x" }, reviewer),
    (e: any) => e instanceof Error && /复核子代理身份不得执行「graph_resolve_accept\(force\)」/.test(e.message),
  );
  assert.equal(readFileSync(findGoalFile(root, g3), "utf8"), g3Bytes, "reviewer 拒绝零副作用");
  assert.equal(readEvents(root).length, evs3, "reviewer 拒绝零事件");
});

function loadGoalStatus(file: string): string {
  const raw = readFileSync(file, "utf8");
  const m = /"status":\s*"([^"]+)"/.exec(raw);
  assert.ok(m, "goal.md 必须含 status");
  return m[1];
}

// ---------------------------------------------------------------------------
// g-739：维护通道未开启的可操作错误（tools/pre-execute 监听）；resolve_accept force 拒绝
// ---------------------------------------------------------------------------

test("g-739 判据3：当前主管维护通道未开启调用维护工具 → pre-execute deny 给出可操作理由；开启后放行；非主管不拦截", () => {
  const { ws } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const listeners = h.events.get("tools/pre-execute") ?? [];
  assert.ok(listeners.length >= 1, "必须注册 tools/pre-execute 监听");
  const run = async (agent: any, name: string) => {
    let nextCalled = false;
    const next = () => { nextCalled = true; return Promise.resolve({ kind: "allow" }); };
    const res = await listeners[0]({ name, agent, arguments: {} }, next);
    return { res, nextCalled };
  };
  const sup = createAgent(h, { id: "sup-1" });
  const normal = createAgent(h, { id: "normal-1" });
  const child = createAgent(h, { id: "child-1", parent: "sup-1" });
  return (async () => {
    const denied = await run(sup, "graph_update_settings");
    assert.equal(denied.nextCalled, false, "未开启时不得放行");
    assert.equal(denied.res.kind, "deny", "必须 deny");
    assert.match(denied.res.reason, /维护通道未开启/);
    assert.match(denied.res.reason, /graph_maintenance_mode\(action="enable"\)/, "理由给出 enable 调用");
    assert.match(denied.res.reason, /disable/, "理由给出关闭 action");

    // 开启维护通道后放行
    h.registeredDefs.get("graph_maintenance_mode").execute({ action: "enable" }, { agent: sup, signal: new AbortController().signal });
    const allowed = await run(sup, "graph_update_settings");
    assert.equal(allowed.nextCalled, true, "开启后放行");
    assert.equal(allowed.res.kind, "allow");

    // 普通会话 / 子代理：本监听不拦截（保持既有拒绝路径），零放宽
    const n = await run(normal, "graph_update_settings");
    assert.equal(n.nextCalled, true, "普通会话不被本监听接管（既有可见面隐藏 + 写守卫拒绝）");
    const c = await run(child, "graph_update_settings");
    assert.equal(c.nextCalled, true, "子代理不被本监听接管（既有子代理基线 deny 拒绝）");

    // 维护类之外的日常工具不受影响
    const daily = await run(sup, "graph_create_goal");
    assert.equal(daily.nextCalled, true, "日常工具不拦截");
  })();
});

test("g-739 判据1：graph_resolve_accept 公开 schema 不再暴露 force；调用传 force=true 被拒且零副作用", async () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const sup = createAgent(h, { id: "sup-1" });
  const ex = { agent: sup, signal: new AbortController().signal };
  const def = h.registeredDefs.get("graph_resolve_accept");
  assert.ok(def, "graph_resolve_accept 已注册");
  assert.equal(Object.prototype.hasOwnProperty.call(def.parameters?.properties ?? {}, "force"), false, "公开 schema 不暴露 force");
  assert.equal(Object.prototype.hasOwnProperty.call(h.registeredDefs.get("graph_transition").parameters?.properties ?? {}, "force"), false, "graph_transition 公开 schema 不承诺 force");

  const goal = h.registeredDefs.get("graph_create_goal").execute({ title: "g739 rej", version: "v-t" }, ex).goal;
  h.registeredDefs.get("graph_set_criteria").execute({ goal, criteria: ["判据一：产品行为"] }, ex);
  h.registeredDefs.get("graph_transition").execute({ goal, to: "in_progress" }, ex);
  h.registeredDefs.get("graph_transition").execute({ goal, to: "review" }, ex);
  const gFile = findGoalFile(root, goal);
  const beforeBytes = readFileSync(gFile, "utf8");
  const beforeEvents = readEvents(root).length;
  await assert.rejects(
    async () => def.execute({ goal, verdict: "accept", force: true, reason: "越权" }, ex),
    (e: any) => e instanceof Error && /force/.test(e.message) && /人工授权/.test(e.message),
    "会话 actor 传 force=true 必须被拒并说明人工授权",
  );
  assert.equal(readFileSync(gFile, "utf8"), beforeBytes, "拒绝后 goal.md 不变");
  assert.equal(readEvents(root).length, beforeEvents, "拒绝后事件流不变");

  // transition 传 force 不改变迁移结果：无判据目标与不传 force 的拒绝逐字一致
  const g2 = h.registeredDefs.get("graph_create_goal").execute({ title: "g739 trans", version: "v-t" }, ex).goal;
  let m1 = "";
  let m2 = "";
  try { h.registeredDefs.get("graph_transition").execute({ goal: g2, to: "in_progress" }, ex); } catch (e: any) { m1 = String(e?.message ?? e); }
  try { h.registeredDefs.get("graph_transition").execute({ goal: g2, to: "in_progress", force: true }, ex); } catch (e: any) { m2 = String(e?.message ?? e); }
  assert.ok(m1.length > 0, "无判据迁移被门禁拒绝");
  assert.equal(m2, m1, "传 force 与不传 force 的拒绝逐字一致（不静默豁免）");
});
