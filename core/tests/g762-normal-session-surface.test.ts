/**
 * g-762：同一 workspace 普通会话的只读看板 + backlog 创建边界（shakedown 层）。
 *
 * 判据对应：
 *  · 判据 1：普通会话无需 claim 即可读取本 workspace 看板（版本/目标状态/裁决与执行摘要），
 *    且读不到其他 workspace 的数据；
 *  · 判据 2：普通会话可调用 graph_create_goal 创建 backlog 目标（不指定 version）并得到 goal id，
 *    创建者/来源可追溯；指定 version（已存在/未授权/new/standalone）仍被拒绝且零副作用；
 *  · 判据 3：其他管理/写能力对普通会话仍拒绝且零副作用；子代理既有可调用集合不变；
 *  · 判据 4：主管会话现有可见面与写操作不受影响。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { apply } from "../../dist/index.js";
import {
  createGoal, findGoalFile, init, loadGoal, setCriteria, transition,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import { NORMAL_SESSION_TOOLS, sessionVisibleTools } from "../tool-surface.ts";

const repoRoot = join(import.meta.dirname, "../..");
const TMP_ROOT = join(repoRoot, "tmp");

type HostMock = {
  ws: string;
  root: string;
  events: Map<string, Function[]>;
  ctx: any;
  globalSet: () => Set<string>;
  registered: string[];
  registeredDefs: Map<string, any>;
};

function makeWorkspace(projectYaml: string): { ws: string; root: string } {
  mkdirSync(TMP_ROOT, { recursive: true });
  const ws = mkdtempSync(join(TMP_ROOT, "g762-ws-"));
  const root = join(ws, ".dsh-graph");
  mkdirSync(root, { recursive: true });
  init(root);
  writeFileSync(join(root, "project.yaml"), projectYaml);
  return { ws, root };
}

function makeHostMock(ws: string): HostMock {
  const registered: string[] = [];
  const registeredDefs = new Map<string, any>();
  const events = new Map<string, Function[]>();
  const globalSet = new Set<string>(["read", "write", "edit", "bash"]);
  const ctx: any = {
    get: () => undefined,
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
      return () => {};
    },
  };
  return { ws, root: join(ws, ".dsh-graph"), events, ctx, globalSet: () => globalSet, registered, registeredDefs };
}

function makeAgent(h: HostMock, opts: { id?: string; cwd?: string; parent?: string } = {}) {
  const id = opts.id ?? "s-x";
  const visible = new Set<string>([...h.globalSet()]);
  const layers: Array<{ deny: Set<string> }> = [];
  const agent: any = {
    id,
    session: {
      id,
      header: opts.parent ? { parentSession: opts.parent, cwd: opts.cwd ?? h.ws } : { cwd: opts.cwd ?? h.ws },
    },
  };
  agent.ctx = {
    effect: (fn: any) => { const d = typeof fn === "function" ? fn() : undefined; return () => { if (typeof d === "function") d(); }; },
    tools: {
      get: (name: string, scope?: any) => {
        if (scope) return visible.has(name) && layers.every((l) => !l.deny.has(name)) ? { name } : undefined;
        return h.globalSet().has(name) ? { name } : undefined;
      },
      restrict: (filter: any) => {
        const layer = { deny: new Set<string>(filter?.deny ?? []) };
        layers.push(layer);
        return () => { const at = layers.indexOf(layer); if (at >= 0) layers.splice(at, 1); };
      },
      schemas: () => [...visible].filter((n) => layers.every((l) => !l.deny.has(n))).map((n) => ({ name: n })),
    },
  };
  for (const fn of h.events.get("agent/created") ?? []) fn({ agent });
  return agent;
}

const sig = () => new AbortController().signal;
const call = (h: HostMock, name: string, args: Record<string, unknown>, agent: any) =>
  h.registeredDefs.get(name).execute(args, { agent, signal: sig() });

/** 从看板投影取出全部目标的 {id,title,status}（版本/独立/backlog）。 */
function boardGoals(board: any): Array<{ id: string; title: string; status: string }> {
  return [
    ...(board.versions ?? []).flatMap((v: any) => v.goals ?? []).map((g: any) => ({ id: g.id, title: g.title, status: g.status })),
    ...(board.standalone ?? []).map((g: any) => ({ id: g.id, title: g.title, status: g.status })),
    ...(board.backlog ?? []).map((g: any) => ({ id: g.id, title: g.title, status: g.status })),
  ];
}

test("g-762 判据1：普通会话无需 claim 即可读取本 workspace 看板，且不能读取其他 workspace 数据", () => {
  const a = makeWorkspace("supervisor:\n  session: sup-a\n");
  const b = makeWorkspace("supervisor:\n  session: sup-b\n");
  createGoal(a.root, { title: "A 占位目标", version: "v-t", actor: "human:a" });
  const gA = createGoal(a.root, { title: "A 看板目标", version: "v-t", actor: "human:a" });
  setCriteria(a.root, gA, ["判据一：可读"], "human:a");
  transition(a.root, gA, "in_progress", { actor: "human:a" });
  transition(a.root, gA, "review", { actor: "human:a" });
  const gB = createGoal(b.root, { title: "B 看板目标", version: "v-t", actor: "human:b" });

  const ha = makeHostMock(a.ws);
  apply(ha.ctx, {});
  const normalA = makeAgent(ha, { id: "normal-a" });
  assert.ok(NORMAL_SESSION_TOOLS.includes("graph_board"), "普通层包含只读看板工具");
  assert.ok(NORMAL_SESSION_TOOLS.includes("graph_query_goal"), "普通层包含目标详情只读工具");

  const board: any = call(ha, "graph_board", {}, normalA);
  const goalsA = boardGoals(board);
  assert.ok(goalsA.some((g) => g.title === "A 看板目标"), "普通会话可读本 workspace 目标");
  assert.ok(!goalsA.some((g) => g.title === "B 看板目标"), "不得读到其他 workspace 的目标");
  const versionA = (board.versions ?? []).find((v: any) => v.slug === "v-t");
  assert.ok(versionA, "普通会话可读版本列表");
  assert.equal(goalsA.find((g) => g.id === gA)?.status, "review", "普通会话可读目标状态");

  const detail: any = call(ha, "graph_query_goal", { goal: gA }, normalA);
  assert.equal(detail.meta.id, gA, "普通会话可读单个目标详情");
  assert.ok(String(detail.body).includes("判据一：可读"), "详情含判据");
  assert.ok(detail.results !== undefined, "详情含结果摘要投影");
  assert.ok(detail.review_state !== undefined, "详情含独立评审/裁决只读状态");
  assert.equal(detail.goalFile, undefined, "详情脱敏 goalFile 绝对路径");
  assert.equal(detail.root, undefined, "详情脱敏 board root");
  assert.equal(detail.attachmentsDir, undefined, "详情脱敏 attachmentsDir");

  const hb = makeHostMock(b.ws);
  apply(hb.ctx, {});
  const normalB = makeAgent(hb, { id: "normal-b" });
  const goalsB = boardGoals(call(hb, "graph_board", {}, normalB));
  assert.ok(goalsB.some((g) => g.title === "B 看板目标"), "另一 workspace 读自己的看板");
  assert.ok(!goalsB.some((g) => g.title === "A 看板目标"), "另一 workspace 读不到 A 的数据");
  assert.throws(
    () => call(hb, "graph_query_goal", { goal: gA }, normalB),
    /目标不存在/,
    "B 会话读 A 的目标 id 必须失败",
  );
});

test("g-762 判据2：普通会话创建 backlog 目标（不指定 version）并留下创建者/来源；指定 version 仍被拒", () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-a\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const normal = makeAgent(h, { id: "normal-creator" });
  assert.ok(NORMAL_SESSION_TOOLS.includes("graph_create_goal"), "普通层可见 graph_create_goal");

  const created: any = call(h, "graph_create_goal", { title: "普通会话新需求" }, normal);
  assert.match(created.goal, /^g-\d+$/, "返回 goal id");
  const file = findGoalFile(root, created.goal);
  assert.equal(loadGoal(file).meta.status, "draft", "默认进入 backlog（draft）");
  assert.equal(loadGoal(file).meta.version, null, "不指定 version 时 version 为 null");
  assert.equal(loadGoal(file).meta.created_by, "agent:normal-creator", "created_by 记录创建者");
  const createdEvent = readEvents(root).find((e) => e.event === "goal.created" && e.goal === created.goal);
  assert.ok(createdEvent, "记 goal.created 事件");
  assert.equal(createdEvent.actor, "agent:normal-creator", "事件 actor 记录来源会话");

  const eventsBefore = readEvents(root).length;
  for (const version of ["v-t", "v-new", "standalone"]) {
    assert.throws(
      () => call(h, "graph_create_goal", { title: `越权 ${version}`, version }, normal),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
      `指定 version=${version} 必须被拒`,
    );
  }
  assert.equal(readEvents(root).length, eventsBefore, "指定 version 拒绝零副作用（无新事件）");
  assert.deepEqual(existsSync(join(root, "versions")) ? readdirSync(join(root, "versions")) : [], [], "拒绝不得创建任何版本目录");
});

test("g-762 判据3：其他管理/写能力对普通会话仍拒绝且零副作用；子代理既有可调用集合不变", () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-a\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const normal = makeAgent(h, { id: "normal-writer" });
  const child = makeAgent(h, { id: "child-exec", parent: "sup-a" });
  const goal = createGoal(root, { title: "受保护目标", version: "v-t", actor: "human:a" });
  setCriteria(root, goal, ["判据一：产品行为"], "human:a");

  const eventsBefore = readEvents(root).length;
  const goalBytesBefore = readFileSync(findGoalFile(root, goal), "utf8");
  const cases: Array<[string, Record<string, unknown>]> = [
    ["graph_transition", { goal, to: "in_progress" }],
    ["graph_move_goal", { goal, to: "backlog" }],
    ["graph_start_attempt", { goal }],
    ["graph_set_criteria", { goal, criteria: ["越权"] }],
    ["graph_resolve_accept", { goal, verdict: "accept" }],
    ["graph_archive_goal", { goal }],
    ["graph_postpone_goal", { goal }],
    ["graph_add_card", { goal, title: "越权卡片" }],
    ["graph_store_attachment", { name: "evil.txt", content: "x" }],
    ["graph_memory_add", { kind: "project", text: "越权记忆" }],
    ["graph_update_settings", { patch: { executor: { provider: "evil" } } }],
  ];
  for (const [name, args] of cases) {
    assert.throws(
      () => call(h, name, args, normal),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
      `普通会话调用 ${name} 必须被拒`,
    );
  }
  // 新增只读看板工具对普通会话开放，但对子代理不开放（子代理可调用集合不变）
  assert.doesNotThrow(() => call(h, "graph_board", {}, normal), "普通会话可调 graph_board");
  for (const name of ["graph_board", "graph_query_goal"]) {
    assert.throws(
      () => call(h, name, name === "graph_query_goal" ? { goal } : {}, child),
      (e: any) => e instanceof Error && /不对子代理开放/.test(e.message),
      `子代理不得调用新增只读工具 ${name}`,
    );
  }
  // graph_create_goal 对子代理同样不可用（即使不指定 version）
  assert.throws(
    () => call(h, "graph_create_goal", { title: "子代理建目标" }, child),
    (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
    "子代理不得创建目标",
  );
  assert.equal(readFileSync(findGoalFile(root, goal), "utf8"), goalBytesBefore, "目标文件未被写");
  assert.equal(readEvents(root).length, eventsBefore, "拒绝零副作用（无新事件）");
  assert.equal(loadGoal(findGoalFile(root, goal)).meta.status, "planning", "状态未被普通会话迁移");
});

test("g-762 判据4：主管会话现有可见面与写操作不受影响", () => {
  const { ws, root } = makeWorkspace("supervisor:\n  session: sup-a\n");
  const h = makeHostMock(ws);
  apply(h.ctx, {});
  const sup = makeAgent(h, { id: "sup-a" });
  const normal = makeAgent(h, { id: "normal-a" });

  const hiddenForSupervisor = h.registered.filter((n) => n.startsWith("graph_") && !sessionVisibleTools("supervisor").includes(n));
  assert.deepEqual(
    hiddenForSupervisor.sort(),
    ["graph_rebuild", "graph_clean_worktree", "graph_unbind_goal_child", "graph_abandon_attempt", "graph_update_settings", "graph_delete_goal", "graph_unarchive_goal"].sort(),
    "主管默认仅隐藏 7 个维护工具（既有可见面不缩小）",
  );
  for (const name of ["graph_board", "graph_query_goal", "graph_create_goal", "graph_start_attempt", "graph_resolve_accept"]) {
    assert.ok(sessionVisibleTools("supervisor").includes(name), `主管可见 ${name}`);
  }

  const g = call(h, "graph_create_goal", { title: "主管排期目标", version: "v-t" }, sup).goal;
  assert.equal(loadGoal(findGoalFile(root, g)).meta.version, "v-t", "主管仍可指定 version 创建");
  call(h, "graph_set_criteria", { goal: g, criteria: ["判据一：主管写"] }, sup);
  call(h, "graph_transition", { goal: g, to: "in_progress" }, sup);
  assert.equal(loadGoal(findGoalFile(root, g)).meta.status, "in_progress", "主管写操作不受影响");
  assert.ok(call(h, "graph_board", {}, sup).versions.length > 0, "主管仍可读看板");

  const backlog = call(h, "graph_create_goal", { title: "普通会话 backlog" }, normal).goal;
  assert.equal(loadGoal(findGoalFile(root, backlog)).meta.created_by, "agent:normal-a");
  assert.ok(existsSync(findGoalFile(root, backlog)));
});
