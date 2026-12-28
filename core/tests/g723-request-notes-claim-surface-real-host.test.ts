/**
 * g-723 返工（真实宿主）：模块关闭的 deny 必须独立于角色层；普通会话 claim 升级为主管后
 * 不得重新露出被模块禁用的工具。
 *
 * 复现（负责人独立复验 3b5690a）：`modules.request_notes=false` 时
 *   初始主管 A = 55（= 57 − 2 个纸条工具）
 *   普通 B claim 成为主管后 = 57（graph_claim_request / graph_ack_request 重新露出）❌
 *
 * 根因：g-702 身份层监听器先 apply（把日常+维护类从 agent 视图隐藏），模块裁剪监听器随后用
 * `tools.get(name, agent)`（已受角色层限制污染的可见性）过滤模块 deny，被角色层先隐藏的
 * 纸条工具被滤掉；claim 只重算角色层并撤销普通层限制 ⇒ 纸条工具重新可见。
 *
 * 修复：模块监听器对「已被身份层自身 deny」的名字改用全局存在性判定（仍可点名），使模块
 * deny 层完整包含全部禁用工具，且该层独立于角色层、跨 claim 持续生效；同时保留祖先层/own 层
 * 遮蔽的过滤语义（不把不可点名的名字放进 deny）。
 *
 * 覆盖：
 *  ① 关闭模块：A=55；普通 B claim 后仍=55，纸条工具不可见/不可解析；注册面恒 64。
 *  ② 对照：开启模块时 B claim 后=57（正常升级）。
 *  ③ 跨模块：tags/memory/shared_cards/automation_prompts/attachments 同病同修。
 *  ④ 负向对照：把 dist 私有副本的模块 deny 过滤改回旧的 `scoped()`（agent 视图）⇒ 关闭态
 *     复现用例必须判红（B claim 后 57 且纸条工具重新露出）。
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { makeRealHost } from "./_g610-real-host.ts";
import { HARNESS_MODULE_IDS, MODULE_TOOL_NAMES, init, moduleToolNames, readSupervisorSession } from "../ops.ts";
import { NORMAL_SESSION_TOOLS } from "../tool-surface.ts";

const sig = () => new AbortController().signal;
const REQUEST_TOOLS = ["graph_claim_request", "graph_ack_request"];

/** 真实宿主当前对话可见的工具名（0.2.2-rc.5 用 schemas(scope)，0.2.3-alpha.3 用 getAll(scope)）。 */
function visibleToolNames(agent: any): string[] {
  const t = agent.ctx.tools;
  const defs = typeof t.getAll === "function" ? t.getAll(agent) : t.schemas(agent);
  return defs.map((d: any) => d.name).sort();
}

const visibleGraphNames = (agent: any): string[] => visibleToolNames(agent).filter((n) => n.startsWith("graph_")).sort();

async function withHost(
  projectYaml: string,
  fn: (h: any, createSession: (sessionId: string) => Promise<any>) => Promise<void>,
): Promise<void> {
  const h = await makeRealHost({ projectYaml });
  const handles: any[] = [];
  try {
    await fn(h, async (sessionId: string) => {
      const handle = await h.reg.create({
        sessionId,
        meta: { cwd: h.ws },
        agentOptions: { provider: "fake", model: "fake-model" },
      });
      handles.push(handle);
      return handle.agent;
    });
  } finally {
    for (const handle of handles.reverse()) { try { await handle.dispose(); } catch { /* disposed */ } }
    await h.shutdown();
  }
}

test("g-723 返工（真实宿主）：request_notes 关 —— 初始主管 A=55；普通 B claim 后仍=55，纸条工具不重新露出", async () => {
  await withHost("modules:\n  request_notes: false\nsupervisor:\n  session: sess-a\n", async (h, createSession) => {
    assert.equal(h.registered.length, 64, "注册面恒 64（裁剪只在会话可见面）");
    const A = await createSession("sess-a");
    const B = await createSession("sess-b");
    const aGraph = visibleGraphNames(A);
    assert.equal(aGraph.length, 55, "初始主管 A 可见 graph_* = 57 − 2 个纸条工具 = 55");
    for (const n of REQUEST_TOOLS) assert.ok(!aGraph.includes(n), `关闭 ⇒ A 不可见 ${n}`);

    const bBefore = visibleGraphNames(B);
    assert.deepEqual(bBefore, [...NORMAL_SESSION_TOOLS].sort(), "claim 前：普通层 12 个");

    const claimed: any = await h.tools.get("graph_claim_supervisor").execute({}, { agent: B, signal: sig() });
    assert.equal(claimed.supervisor_session, "sess-b", "B claim 成功成为当前主管");
    assert.equal(readSupervisorSession(h.root), "sess-b", "project.yaml 已登记新主管");

    const bAfter = visibleGraphNames(B);
    // g-739：claim 成功后自动开启维护通道（+7 维护工具）⇒ 关纸条 55 + 7 = 62；模块关闭的纸条工具不得重新露出
    assert.equal(bAfter.length, 62, "claim 后 B 可见 graph_* = 55 + 7 维护工具（claim 自动开启维护通道）");
    for (const n of REQUEST_TOOLS) {
      assert.ok(!bAfter.includes(n), `claim 后模块关闭的 ${n} 不得重新露出`);
      assert.equal(B.ctx.tools.get(n, B), undefined, `claim 后 ${n} 在真实宿主 tools.get(scope) 仍不可解析`);
    }
    const expected = [...new Set([...aGraph, ...bAfter])].sort();
    assert.deepEqual(bAfter, expected, "B claim 后可见面恰为 A 的主管层 ∪ 自动开启的维护工具（无额外工具露出）");
    assert.equal(B.ctx.tools.get("graph_create_goal", B)?.name, "graph_create_goal", "claim 后主管日常工具正常可见");
    for (const hidden of ["graph_rebuild", "graph_clean_worktree", "graph_update_settings"]) {
      assert.ok(bAfter.includes(hidden), `g-739：claim 后维护类 ${hidden} 随维护通道自动可见`);
    }
    assert.equal(visibleGraphNames(A).length, 55, "A 的既有可见面不因 B claim 改变（已文档化限制亦不放宽）");
  });
});

test("g-723 返工（真实宿主）对照：request_notes 开 —— 普通 B claim 后=57，纸条工具正常可见", async () => {
  await withHost("modules:\n  request_notes: true\nsupervisor:\n  session: sess-a\n", async (h, createSession) => {
    const A = await createSession("sess-a");
    const B = await createSession("sess-b");
    assert.equal(visibleGraphNames(A).length, 57, "开启 ⇒ 初始主管 A=57");
    const claimed: any = await h.tools.get("graph_claim_supervisor").execute({}, { agent: B, signal: sig() });
    assert.equal(claimed.supervisor_session, "sess-b");
    const bAfter = visibleGraphNames(B);
    assert.equal(bAfter.length, 64, "开启 ⇒ 普通 B claim 后升级为主管层 57 + 自动开启维护通道 7 = 64");
    for (const n of REQUEST_TOOLS) {
      assert.ok(bAfter.includes(n), `开启 ⇒ claim 后 ${n} 可见`);
      assert.equal(B.ctx.tools.get(n, B)?.name, n, `开启 ⇒ ${n} 可解析`);
    }
  });
});

test("g-723 返工（真实宿主）跨模块：tags/memory/shared_cards/automation_prompts/attachments 同病同修", async () => {
  for (const id of HARNESS_MODULE_IDS) {
    if (id === "request_notes") continue; // 上方主用例已覆盖
    const disabled = [...MODULE_TOOL_NAMES[id]];
    const expectedSupervisor = 57 - disabled.length;
    await withHost(`modules:\n  ${id}: false\n  request_notes: true\nsupervisor:\n  session: sess-a\n`, async (h, createSession) => {
      const A = await createSession("sess-a");
      const B = await createSession("sess-b");
      assert.equal(h.registered.length, 64, `${id}: 注册面恒 64`);
      const aGraph = visibleGraphNames(A);
      assert.equal(aGraph.length, expectedSupervisor, `${id} 关 ⇒ 初始主管 A=${expectedSupervisor}`);
      for (const n of disabled) assert.ok(!aGraph.includes(n), `${id} 关 ⇒ A 不可见 ${n}`);

      const expectedNormal = NORMAL_SESSION_TOOLS.filter((n) => !disabled.includes(n)).length;
      assert.equal(visibleGraphNames(B).length, expectedNormal, `${id} 关 ⇒ 普通 B claim 前=${expectedNormal}`);

      const claimed: any = await h.tools.get("graph_claim_supervisor").execute({}, { agent: B, signal: sig() });
      assert.equal(claimed.supervisor_session, "sess-b", `${id}: B claim 成功`);
      const bAfter = visibleGraphNames(B);
      // g-739：claim 后自动开启维护通道（+7）⇒ ${expectedSupervisor} + 7
      assert.equal(bAfter.length, expectedSupervisor + 7, `${id} 关 ⇒ B claim 后=${expectedSupervisor + 7}（主管层 + 自动开启的 7 维护工具；模块关闭工具不得重新露出）`);
      for (const n of disabled) {
        assert.ok(!bAfter.includes(n), `${id} 关 ⇒ claim 后 ${n} 不得重新露出`);
        assert.equal(B.ctx.tools.get(n, B), undefined, `${id} 关 ⇒ claim 后 ${n} 不可解析`);
      }
      // 其它模块的工具不受误伤（例如关闭 tags 不应影响 memory/attachments 工具）
      for (const other of HARNESS_MODULE_IDS) {
        if (other === id) continue;
        for (const n of moduleToolNames(other)) {
          if (disabled.includes(n)) continue;
          assert.ok(bAfter.includes(n), `${id} 关不得误伤 ${other} 的 ${n}`);
        }
      }
    });
  }
});

// ---------------------------------------------------------------------------
// ④ 负向对照：dist 私有副本把模块 deny 过滤改回旧的 `scoped()`（agent 视图）
// ---------------------------------------------------------------------------

type StrictHostMock = {
  ws: string;
  root: string;
  events: Map<string, Function[]>;
  restrictCalls: { agentId: string; deny: string[] }[];
  ctx: any;
  registered: string[];
  defs: Map<string, any>;
  globalSet: Set<string>;
};

/** 与真宿主同构的严格夹具：`tools.get(name, agent)` 会反映已生效的限制层（旧 `scoped()` 因此被污染）。 */
function makeStrictHostMock(ws: string, root: string): StrictHostMock {
  const events = new Map<string, Function[]>();
  const restrictCalls: { agentId: string; deny: string[] }[] = [];
  const registered: string[] = [];
  const defs = new Map<string, any>();
  const globalSet = new Set<string>();
  const ctx: any = {
    get: (key: string) => (key === "systemPrompt" ? { section: (s: any) => { void s; return () => {}; } } : undefined),
    effect: (fn: any) => {
      const d = typeof fn === "function" ? fn() : undefined;
      return () => { if (typeof d === "function") d(); };
    },
    tools: {
      register: (def: any) => {
        registered.push(def.name);
        globalSet.add(def.name);
        defs.set(def.name, def);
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
  return { ws, root, events, restrictCalls, ctx, registered, defs, globalSet };
}

function makeStrictAgent(h: StrictHostMock, opts: { id: string; cwd?: string; parent?: string }) {
  const id = opts.id;
  const cwd = opts.cwd ?? h.ws;
  const header: any = { cwd };
  if (opts.parent) header.parentSession = opts.parent;
  const layers: { deny: Set<string> }[] = [];
  const visibleNames = () => [...h.globalSet].filter((n) => layers.every((l) => !l.deny.has(n)));
  const agent: any = {
    status: "idle",
    session: { id, header },
    ctx: {
      effect: (fn: any) => {
        const d = typeof fn === "function" ? fn() : undefined;
        return () => { if (typeof d === "function") d(); };
      },
      tools: {
        get: (name: string, scope?: any) => {
          if (!h.globalSet.has(name)) return undefined;
          if (!scope) return { name };
          if (scope !== agent) return undefined;
          return layers.every((l) => !l.deny.has(name)) ? { name } : undefined;
        },
        restrict: (filter: any) => {
          const deny = filter?.deny ?? [];
          if (deny.length === 0) throw new Error("tools.restrict({}) is a no-op: pass `allow` and/or `deny`");
          // 真源：0.2.2-rc.5 对 deny 名单也校验 restrictable names（未知 global tool 抛错）
          for (const n of deny) {
            if (!h.globalSet.has(n)) throw new Error(`tools.restrict() names unknown global tool "${n}"`);
          }
          const layer = { deny: new Set<string>(deny) };
          layers.push(layer);
          h.restrictCalls.push({ agentId: id, deny: [...layer.deny] });
          return () => { const i = layers.indexOf(layer); if (i >= 0) layers.splice(i, 1); };
        },
        schemas: () => visibleNames().map((name) => ({ name })),
      },
    },
  };
  return agent;
}

const strictGraphNames = (agent: any): string[] =>
  agent.ctx.tools.schemas().map((s: any) => s.name).filter((n: string) => n.startsWith("graph_")).sort();

test("g-723 返工负向对照：dist 副本把模块 deny 改回被 scoped()（agent 视图）过滤 ⇒ 关闭态断言必红", async () => {
  const repoRoot = join(import.meta.dirname, "../..");
  const DIST = join(repoRoot, "dist");
  const TMP_ROOT = join(repoRoot, "tmp");
  const ws = mkdtempSync(join(TMP_ROOT, "g723-surface-mut-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  writeFileSync(join(root, "project.yaml"), "modules:\n  request_notes: false\nsupervisor:\n  session: sess-a\n");
  const copy = mkdtempSync(join(TMP_ROOT, "g723-surface-mut-dist-"));
  try {
    cpSync(DIST, copy, { recursive: true });
    const idxPath = join(copy, "index.js");
    const idx = readFileSync(idxPath, "utf8");
    const anchor = "if (identityDenied.has(name)) return at.get(name) !== undefined;";
    assert.ok(idx.includes(anchor), "模块 deny 过滤锚点必须存在（否则变异对照无的放矢）");
    // 改回旧的 `scoped()`：模块 deny 只看 agent 当前视图（被角色层先隐藏的候选会被滤掉）
    writeFileSync(idxPath, idx.replace(anchor, "if (false && identityDenied.has(name)) return at.get(name) !== undefined;"));

    const mutated: any = await import(pathToFileURL(idxPath).href);
    const h = makeStrictHostMock(ws, root);
    let disposer: any = null;
    try {
      disposer = mutated.apply(h.ctx, {});
      assert.equal(h.registered.length, 64, "变异副本仍注册 64 个工具");
      const A = makeStrictAgent(h, { id: "sess-a" });
      const B = makeStrictAgent(h, { id: "sess-b" });
      // 初始主管 A 已在 project.yaml 登记（与真实宿主用例同前提）
      for (const fn of h.events.get("agent/created") ?? []) fn({ agent: A });
      for (const fn of h.events.get("agent/created") ?? []) fn({ agent: B });
      assert.equal(strictGraphNames(A).length, 55, "变异后初始主管 A 仍为 55（主管层可见纸条工具但模块层裁掉）");
      assert.deepEqual(strictGraphNames(B), [...NORMAL_SESSION_TOOLS].sort(), "变异后普通 B claim 前仍为 12");

      const out: any = await h.defs.get("graph_claim_supervisor").execute({}, { agent: B, signal: sig() });
      assert.equal(out.supervisor_session, "sess-b", "变异副本 B claim 成功");
      const bAfter = strictGraphNames(B);
      // 旧逻辑：模块层漏掉被角色层先隐藏的纸条工具，claim 撤销普通层限制后纸条工具重新露出
      // g-739：claim 自动开启维护通道（+7）⇒ 旧 scoped 过滤下 57 + 7 = 64
      assert.equal(bAfter.length, 64, "负向对照：旧 scoped 过滤 ⇒ B claim 后重新露出到 57 + 7 = 64");
      for (const n of REQUEST_TOOLS) assert.ok(bAfter.includes(n), `负向对照：旧逻辑下 ${n} 重新可见（证明 62 断言非恒真）`);
    } finally {
      try { disposer?.(); } catch { /* ignore */ }
    }
  } finally {
    const resolved = resolve(copy);
    assert.ok(resolved.startsWith(resolve(TMP_ROOT) + sep), `拒绝删除 TMP_ROOT 之外的路径：${resolved}`);
    rmSync(resolved, { recursive: true, force: true });
    const resolvedWs = resolve(ws);
    assert.ok(resolvedWs.startsWith(resolve(TMP_ROOT) + sep), `拒绝删除 TMP_ROOT 之外的路径：${resolvedWs}`);
    rmSync(resolvedWs, { recursive: true, force: true });
  }
});
