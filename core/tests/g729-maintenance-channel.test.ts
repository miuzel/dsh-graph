/**
 * g-729：g-702 会话工具面的「维护通道」（shakedown 层；严格宿主 mock）。
 *
 * 覆盖：
 *  · 分类：graph_maintenance_mode 为主管日常层（普通会话不可见），7 个维护工具默认仅主管写开关可临时显现；
 *  · 默认暴露：普通会话 12 个；主管默认 57 个（64 − 7 维护）；子代理（含 executor standard 夹具）
 *    默认不含维护工具与维护通道开关；
 *  · 显隐切换：当前主管 enable 后本会话 64 个可见，disable 后恢复隐藏；enable/disable 幂等；
 *  · 权限：非主管（普通/子代理/旧主管）调用被拒且零副作用（文件/事件/可见面均不变）；
 *  · 身份变化：新主管 claim 后旧主管维护可见面被真正撤去；会话结束 effect 清理限制；
 *  · 提示词：维护通道提示只注入当前主管会话。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ALL_SESSION_SURFACE_TOOLS,
  MAINTENANCE_MODE_TOOL,
  MAINTENANCE_TOOLS,
  NORMAL_SESSION_TOOLS,
  SUPERVISOR_DAILY_TOOLS,
  SUPERVISOR_WRITE_TOOLS,
  needsSupervisorWriteAuth,
  sessionDeniedTools,
  sessionVisibleTools,
  toolSurfaceTierOf,
} from "../tool-surface.ts";
import { init, readSupervisorSession, toolFilterForRole } from "../ops.ts";
import { readEvents } from "../events.ts";
import { apply } from "../../dist/index.js";

const repoRoot = join(import.meta.dirname, "../..");
const TMP_ROOT = join(repoRoot, "tmp");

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
  const ws = mkdtempSync(join(TMP_ROOT, "g729-ws-"));
  const root = join(ws, ".dsh-graph");
  mkdirSync(root, { recursive: true });
  init(root);
  // g-723 起纸条默认关闭；本套件只验证维护通道显隐，显式开启纸条以保持既有主管/维护工具计数。
  writeFileSync(join(root, "project.yaml"), projectYaml + "modules:\n  request_notes: true\n");
  return { ws, root };
}

function makeHostMock(ws: string): HostMock {
  const sections: any[] = [];
  const registered: string[] = [];
  const registeredDefs = new Map<string, any>();
  const events = new Map<string, Function[]>();
  const restrictCalls: RestrictCall[] = [];
  const globalSet = new Set<string>(["read", "write", "edit", "bash"]);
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
      restrict: () => () => {},
    },
    on: (ev: string, fn: Function) => {
      const arr = events.get(ev) ?? [];
      arr.push(fn);
      events.set(ev, arr);
      return () => { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); };
    },
  };
  return { ws, root: join(ws, ".dsh-graph"), events, restrictCalls, ctx, globalSet: () => globalSet, registered, registeredDefs, sections };
}

function makeAgent(h: HostMock, opts: { id: string; parent?: string }) {
  const id = opts.id;
  const visible = new Set<string>([...h.globalSet()]);
  const layers: Array<{ allow: Set<string> | null; deny: Set<string> }> = [];
  const cleanups: Function[] = [];
  const agent: any = { session: { id, header: opts.parent ? { parentSession: opts.parent } : {} } };
  agent.session.header.cwd = h.ws;
  const admitted = (name: string) => layers.every((l) => (!l.allow || l.allow.has(name)) && !l.deny.has(name));
  agent.ctx = {
    effect: (fn: any) => {
      const d = typeof fn === "function" ? fn() : undefined;
      const cleanup = () => { if (typeof d === "function") d(); };
      cleanups.push(cleanup);
      return () => { cleanup(); };
    },
    tools: {
      get: (name: string, scope?: any) => {
        if (!scope) return h.globalSet().has(name) ? { name } : undefined;
        if (scope !== agent) return undefined;
        return visible.has(name) && admitted(name) ? { name } : undefined;
      },
      restrict: (filter: any) => {
        const denyNames: string[] = filter?.deny ?? [];
        if (denyNames.length === 0) throw new Error("tools.restrict({}) is a no-op: pass `allow` and/or `deny`");
        for (const n of denyNames) {
          if (!h.globalSet().has(n)) throw new Error(`tools.restrict() names unknown global tool "${n}"`);
        }
        const layer = { allow: null, deny: new Set(denyNames) };
        layers.push(layer);
        h.restrictCalls.push({ agentId: id, deny: [...layer.deny] });
        return () => { const at = layers.indexOf(layer); if (at >= 0) layers.splice(at, 1); };
      },
      schemas: () => [...visible].filter((n) => admitted(n)).map((name) => ({ name })),
    },
    __dispose: () => { for (const fn of cleanups.splice(0).reverse()) fn(); },
  };
  return agent;
}

function createAgent(h: HostMock, opts: { id: string; parent?: string }) {
  const agent = makeAgent(h, opts);
  for (const fn of h.events.get("agent/created") ?? []) fn({ agent });
  return agent;
}

const graphNames = (agent: any): string[] =>
  agent.ctx.tools.schemas().map((s: any) => s.name).filter((n: string) => n.startsWith("graph_")).sort();

const callTool = (h: HostMock, name: string, args: Record<string, unknown>, agent: any) =>
  h.registeredDefs.get(name).execute(args, { agent, signal: new AbortController().signal });

test("g-729 分类真源：维护通道开关属主管日常层；默认隐藏 7 个维护工具，开启语义仅主管有效", () => {
  assert.equal(MAINTENANCE_MODE_TOOL, "graph_maintenance_mode");
  assert.equal(MAINTENANCE_TOOLS.length, 7, "维护工具仍为 7 个");
  assert.ok(SUPERVISOR_DAILY_TOOLS.includes(MAINTENANCE_MODE_TOOL), "开关归主管日常层");
  assert.equal(toolSurfaceTierOf(MAINTENANCE_MODE_TOOL), "daily");
  assert.ok(!NORMAL_SESSION_TOOLS.includes(MAINTENANCE_MODE_TOOL), "普通会话不可见开关");
  assert.ok(ALL_SESSION_SURFACE_TOOLS.includes(MAINTENANCE_MODE_TOOL));
  assert.equal(ALL_SESSION_SURFACE_TOOLS.length, 64, "注册/分类面 64");
  assert.ok(SUPERVISOR_WRITE_TOOLS.includes(MAINTENANCE_MODE_TOOL), "开关受主管写授权守卫");
  assert.equal(needsSupervisorWriteAuth(MAINTENANCE_MODE_TOOL, {}), true);

  assert.deepEqual(sessionDeniedTools("supervisor"), [...MAINTENANCE_TOOLS], "主管默认 deny 维护类");
  assert.deepEqual(sessionDeniedTools("supervisor", { maintenance: true }), [], "开启后 deny 清空");
  assert.equal(sessionVisibleTools("supervisor").length, 57, "主管默认可见 57（64 − 7）");
  assert.equal(sessionVisibleTools("supervisor", { maintenance: true }).length, 64, "开启后 64 全可见");
  // 普通会话即使传 maintenance 也不受影响
  assert.deepEqual(sessionVisibleTools("normal", { maintenance: true }), [...NORMAL_SESSION_TOOLS]);
  assert.equal(sessionVisibleTools("normal", { maintenance: true }).length, 12, "普通会话恒为 12");
  // g-473 语义不回归：executor standard 仍不裁剪
  assert.equal(toolFilterForRole("executor", "standard"), undefined, "executor standard 不裁剪（g-473 不变）");
  assert.equal(toolFilterForRole("supervisor", "standard"), undefined);
});

test("g-729 显隐切换：主管默认隐藏 7 维护，enable 后全可见，disable 恢复隐藏（幂等）", async () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  assert.equal(h.registered.length, 64, "注册面恒为 64");
  const sup = createAgent(h, { id: "sup-1" });
  const before = graphNames(sup);
  assert.equal(before.length, 57, "主管默认视觉面 57（64 − 7 维护）");
  for (const name of MAINTENANCE_TOOLS) assert.ok(!before.includes(name), `${name} 默认隐藏`);

  const res: any = await callTool(h, MAINTENANCE_MODE_TOOL, { action: "enable", reason: "负责人要求清理" }, sup);
  assert.equal(res.ok, true);
  assert.equal(res.maintenance, true);
  const enabled = graphNames(sup);
  assert.equal(enabled.length, 64, "enable 后 64 个 graph 工具全部可见");
  for (const name of [...MAINTENANCE_TOOLS, MAINTENANCE_MODE_TOOL]) assert.ok(enabled.includes(name), `${name} 开启后可见`);

  // 幂等 enable：不重复 restrict/不改变可见面
  const restrictCallsAfterEnable = h.restrictCalls.length;
  const again: any = await callTool(h, MAINTENANCE_MODE_TOOL, { action: "enable" }, sup);
  assert.equal(again.ok, true);
  assert.equal(h.restrictCalls.length, restrictCallsAfterEnable, "幂等 enable 不追加 restrict");
  assert.deepEqual(graphNames(sup), enabled);

  const off: any = await callTool(h, MAINTENANCE_MODE_TOOL, { action: "disable" }, sup);
  assert.equal(off.ok, true);
  assert.equal(off.maintenance, false);
  const disabled = graphNames(sup);
  assert.equal(disabled.length, 57, "disable 后恢复 57");
  for (const name of MAINTENANCE_TOOLS) assert.ok(!disabled.includes(name), `${name} 恢复隐藏`);
  assert.ok(disabled.includes(MAINTENANCE_MODE_TOOL), "开关自身仍可见");
  // 幂等 disable
  const callsAfterDisable = h.restrictCalls.length;
  const off2: any = await callTool(h, MAINTENANCE_MODE_TOOL, { action: "disable" }, sup);
  assert.equal(off2.ok, true);
  assert.equal(h.restrictCalls.length, callsAfterDisable, "幂等 disable 不追加 restrict");
  assert.deepEqual(graphNames(sup), disabled);
  // 非法 action 被拒且可见面不变
  await assert.rejects(
    async () => callTool(h, MAINTENANCE_MODE_TOOL, { action: "explode" }, sup),
    (e: any) => e instanceof Error && /action 非法/.test(e.message),
  );
  assert.deepEqual(graphNames(sup), disabled);
  assert.equal(readSupervisorSession(root), "sup-1");
});

test("g-729 权限：普通会话、子代理、旧主管调用开启/关闭一律被拒且零副作用", async () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const sup = createAgent(h, { id: "sup-1" });
  const normal = createAgent(h, { id: "normal-1" });
  const child = createAgent(h, { id: "child-exec-1", parent: "sup-1" });
  const other = createAgent(h, { id: "old-sup" });

  assert.deepEqual(graphNames(normal), [...NORMAL_SESSION_TOOLS].sort(), "普通会话恰见 12 个普通层工具");
  assert.ok(!graphNames(normal).includes(MAINTENANCE_MODE_TOOL), "普通会话不可见维护通道开关");
  assert.ok(!graphNames(normal).includes("graph_start_attempt"), "普通会话不可见日常层");
  // executor standard 夹具（standard 无角色 allow）：仍不可见维护工具与开关
  assert.equal(toolFilterForRole("executor", "standard"), undefined);
  const childGraph = graphNames(child);
  for (const name of [...MAINTENANCE_TOOLS, MAINTENANCE_MODE_TOOL]) {
    assert.ok(!childGraph.includes(name), `子代理默认不可见 ${name}`);
  }
  assert.ok(!childGraph.includes("graph_claim_request") && !childGraph.includes("graph_ack_request"));

  const projectBefore = readFileSync(join(root, "project.yaml"), "utf8");
  const eventsBefore = readEvents(root).length;
  const surfaceBefore = {
    normal: graphNames(normal), child: graphNames(child), other: graphNames(other), sup: graphNames(sup),
  };
  const restrictBefore = h.restrictCalls.length;

  for (const [label, agent] of [["普通会话", normal], ["子代理", child], ["非主管会话", other]] as const) {
    for (const action of ["enable", "disable"] as const) {
      await assert.rejects(
        async () => callTool(h, MAINTENANCE_MODE_TOOL, { action }, agent),
        (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
        `${label} ${action} 必须被拒`,
      );
    }
  }
  // handler 自校验（绕过写守卫也无法开启）：以非主管身份直接驱使 run 的等价路径被守卫拒绝，
  // 且上述拒绝一律零副作用。
  assert.deepEqual(graphNames(normal), surfaceBefore.normal);
  assert.deepEqual(graphNames(child), surfaceBefore.child);
  assert.deepEqual(graphNames(other), surfaceBefore.other);
  assert.deepEqual(graphNames(sup), surfaceBefore.sup);
  assert.equal(h.restrictCalls.length, restrictBefore, "拒绝不新增 restrict");
  assert.equal(readFileSync(join(root, "project.yaml"), "utf8"), projectBefore, "拒绝不改 project.yaml");
  assert.equal(readEvents(root).length, eventsBefore, "拒绝不写事件");
  // 子代理也看不到被隐藏写工具的授权顺延：直接调维护工具同样被拒
  await assert.rejects(
    async () => callTool(h, "graph_rebuild", {}, child),
    (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
  );
  assert.equal(readEvents(root).length, eventsBefore);
});

test("g-729 身份变化：新主管 claim 后旧主管维护可见面被真正撤去；会话结束清理 restrict", async () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-a\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const A = createAgent(h, { id: "sup-a" });
  const B = createAgent(h, { id: "sup-b" });
  await callTool(h, MAINTENANCE_MODE_TOOL, { action: "enable" }, A);
  assert.equal(graphNames(A).length, 64, "A 开启后可见 64");
  assert.equal(graphNames(B).length, 12, "B claim 前普通层 12");

  const claimed: any = await callTool(h, "graph_claim_supervisor", {}, B);
  assert.equal(claimed.supervisor_session, "sup-b");
  assert.equal(readSupervisorSession(root), "sup-b");
  assert.equal(claimed.maintenance?.enabled, true, "g-739：claim 成功后自动开启维护通道");
  assert.equal(graphNames(B).length, 64, "g-739：B claim 后维护通道自动开启（主管层 57 + 维护 7 = 64）");
  for (const name of MAINTENANCE_TOOLS) assert.ok(graphNames(B).includes(name), `新主管 B claim 后可见 ${name}`);
  const aAfter = graphNames(A);
  assert.equal(aAfter.length, 57, "A 的维护通道被撤去（维护类重新隐藏）");
  for (const name of MAINTENANCE_TOOLS) assert.ok(!aAfter.includes(name), `旧主管 A 不再可见 ${name}`);
  // 旧主管仍不能调用开关，且零副作用
  const aBeforeBytes = graphNames(A);
  await assert.rejects(
    async () => callTool(h, MAINTENANCE_MODE_TOOL, { action: "enable" }, A),
    (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
  );
  assert.deepEqual(graphNames(A), aBeforeBytes);

  // 会话结束 effect 清理：B 开启→关闭（存在 maintenance deny 层）→模拟 ctx dispose ⇒ restrict 被释放
  await callTool(h, MAINTENANCE_MODE_TOOL, { action: "enable" }, B);
  await callTool(h, MAINTENANCE_MODE_TOOL, { action: "disable" }, B);
  assert.equal(graphNames(B).length, 57);
  B.ctx.__dispose();
  assert.equal(graphNames(B).length, 64, "会话销毁后身份层 restrict 被 effect 撤销（维护类不再残留隐藏层）");
});

test("g-729 提示词：维护通道提示只注入当前主管会话（普通/子代理不注入）", () => {
  const { ws } = makeWorkspace("supervisor:\n  session: sup-1\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const section = h.sections.find((s) => s.name === "dsh-graph-supervisor-discipline");
  assert.ok(section, "主管纪律 section 必须注册");
  const render = (id: string, parent?: string) => {
    const agent: any = { session: { id, header: { cwd: ws, ...(parent ? { parentSession: parent } : {}) } } };
    return String(section.text({ agent }) ?? "");
  };
  const supText = render("sup-1");
  assert.ok(supText.includes("graph_maintenance_mode"), "主管提示必须给出开关工具名");
  assert.match(supText, /维护通道/, "主管提示说明何时可开启维护通道");
  assert.match(supText, /enable/, "主管提示包含开启 action");
  assert.match(supText, /disable/, "主管提示包含撤去 action");
  assert.match(supText, /graph_decision_center/, "提示点明 decisionCenter 维护类选项的触发场景");
  assert.equal(render("normal-1"), "", "普通会话不注入主管纪律/维护提示");
  assert.equal(render("child-1", "sup-1"), "", "子代理不注入主管纪律/维护提示");
  // zh/en 资产均含提示（i18n 对称性另由 prompt-i18n-parity 守卫）
  for (const lang of ["zh", "en"]) {
    const asset = readFileSync(join(repoRoot, "prompts", `discipline.${lang}.md`), "utf8");
    assert.ok(asset.includes("graph_maintenance_mode"), `discipline.${lang} 必须含开关工具名`);
    assert.ok(asset.includes("graph_decision_center"), `discipline.${lang} 必须含触发场景`);
  }
});
