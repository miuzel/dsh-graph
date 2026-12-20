/**
 * g-702：会话身份分层工具面（integration 层，真实 0.2.2-rc.5 宿主栈）。
 *
 * 实测（不是 mock）：真实 `@deepseek-ai/dsh-tools` 的 `tools.restrict({deny})` +
 * `agent/created` 事件 + 真实 `AgentRegistry.create()` 创建的新会话。
 * 覆盖判据 2（普通会话隐藏管理/维护）、3（主管隐藏维护）、4（claim 后升级）、
 * 5（隐藏 ≠ 授权放宽：直接调用仍按既有授权被拒）、7（注册面恒 62）。
 *
 * 能力探测结论与宿主代码位置见 `docs/g702-session-tool-surface.md`。
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { makeRealHost } from "./_g610-real-host.ts";
import { createGoal, findGoalFile, readSupervisorSession, setCriteria, transition } from "../ops.ts";
import { readEvents } from "../events.ts";
import {
  MAINTENANCE_MODE_TOOL,
  MAINTENANCE_TOOLS,
  NORMAL_SESSION_TOOLS,
  SUPERVISOR_DAILY_TOOLS,
  sessionVisibleTools,
} from "../tool-surface.ts";

const sig = () => new AbortController().signal;

/** 真实宿主当前对话可见的工具名（0.2.2-rc.5 用 schemas(scope)，0.2.3-alpha.3 用 getAll(scope)）。 */
function visibleToolNames(agent: any): string[] {
  const t = agent.ctx.tools;
  const defs = typeof t.getAll === "function" ? t.getAll(agent) : t.schemas(agent);
  return defs.map((d: any) => d.name).sort();
}

const visibleGraphNames = (agent: any): string[] => visibleToolNames(agent).filter((n) => n.startsWith("graph_")).sort();

async function withHost(
  projectYaml: string,
  fn: (h: any) => Promise<void>,
): Promise<void> {
  // g-723 起纸条默认关闭；本套件只验证身份分层可见面，显式开启纸条以保持既有身份层计数。
  const h = await makeRealHost({ projectYaml: projectYaml + "modules:\n  request_notes: true\n" });
  const handles: any[] = [];
  try {
    await fn(Object.assign(h, {
      createSession: async (sessionId: string) => {
        const handle = await h.reg.create({
          sessionId,
          meta: { cwd: h.ws },
          agentOptions: { provider: "fake", model: "fake-model" },
        });
        handles.push(handle);
        return handle.agent;
      },
    }));
  } finally {
    for (const handle of handles.reverse()) { try { await handle.dispose(); } catch { /* disposed */ } }
    await h.shutdown();
  }
}

test("g-702 判据2（真实宿主）：普通会话只见帮助/只读/显式接管；管理/维护类被真实裁剪，宿主工具不受影响", async () => {
  await withHost("supervisor:\n  session: sess-other\n", async (h) => {
    assert.equal(h.registered.length, 62, "apply 期仍注册全部 62 个 graph 工具（判据 7）");
    const agent = await h.createSession("sess-normal");
    const names = visibleToolNames(agent);
    const graph = visibleGraphNames(agent);
    assert.deepEqual(graph, [...NORMAL_SESSION_TOOLS].sort(), "普通会话 graph_* 可见面恰为普通层");
    for (const hidden of ["graph_create_goal", "graph_set_criteria", "graph_start_attempt", "graph_resolve_accept", "graph_rebuild", "graph_clean_worktree", "graph_update_settings"]) {
      assert.ok(!names.includes(hidden), `${hidden} 不得对普通会话可见`);
    }
    assert.ok(names.includes("graph_claim_supervisor"), "显式接管入口可见");
    assert.ok(names.includes("graph_help"), "帮助可见");
    for (const hostTool of ["read", "write", "edit", "bash"]) {
      assert.ok(names.includes(hostTool), `宿主工具 ${hostTool} 不受身份裁剪影响`);
    }
    // 旧普通层限制真的在真实宿主上生效（不只是 mock 记账）
    assert.equal(agent.ctx.tools.get("graph_create_goal", agent), undefined, "真实 tools.get(scope) 读不到被裁剪工具");
    assert.ok(agent.ctx.tools.get("graph_help", agent), "普通层工具仍可解析");
  });
});

test("g-702 判据3（真实宿主）：主管会话可见日常管理/派发/评审/验收，低频维护类隐藏", async () => {
  await withHost("supervisor:\n  session: sess-sup\n", async (h) => {
    const agent = await h.createSession("sess-sup");
    const graph = visibleGraphNames(agent);
    assert.deepEqual(graph, [...sessionVisibleTools("supervisor")].sort(), "主管会话 graph_* 可见面 = 普通层 ∪ 日常层");
    assert.equal(graph.length, NORMAL_SESSION_TOOLS.length + SUPERVISOR_DAILY_TOOLS.length, "55 个可见 graph 工具（62 − 7 维护类）");
    for (const daily of ["graph_create_goal", "graph_start_attempt", "graph_start_review", "graph_resolve_accept", "graph_transition", "graph_fill_card"]) {
      assert.ok(graph.includes(daily), `日常工具 ${daily} 必须可见`);
    }
    for (const hidden of MAINTENANCE_TOOLS) {
      assert.ok(!graph.includes(hidden), `低频维护类 ${hidden} 不得对主管可见`);
    }
  });
});

test("g-702 判据4（真实宿主）：普通会话 claim 成功后同一会话升级为主管工具面（维护类仍隐藏）", async () => {
  await withHost("supervisor:\n  session: sess-other\n", async (h) => {
    const agent = await h.createSession("sess-claimant");
    assert.deepEqual(visibleGraphNames(agent), [...NORMAL_SESSION_TOOLS].sort(), "claim 前：普通层");
    assert.ok(!visibleGraphNames(agent).includes("graph_create_goal"), "claim 前：管理工具不可见");

    const out: any = await h.tools.get("graph_claim_supervisor").execute({}, { agent, signal: sig() });
    assert.equal(out.supervisor_session, "sess-claimant", "claim 成功更新 supervisor.session");
    assert.equal(readSupervisorSession(h.root), "sess-claimant", "project.yaml 已登记新主管");

    const after = visibleGraphNames(agent);
    assert.deepEqual(after, [...sessionVisibleTools("supervisor")].sort(), "claim 后：升级为主管层");
    assert.ok(after.includes("graph_create_goal"), "claim 后管理工具可见");
    assert.ok(after.includes("graph_start_attempt"), "claim 后派发工具可见");
    assert.ok(after.includes("graph_resolve_accept"), "claim 后验收工具可见");
    for (const hidden of MAINTENANCE_TOOLS) assert.ok(!after.includes(hidden), `claim 后维护类 ${hidden} 仍隐藏`);
    assert.ok(agent.ctx.tools.get("graph_create_goal", agent), "真实 tools.get(scope) 升级后能解析管理工具");
    assert.deepEqual(agent.ctx.tools.get("graph_rebuild", agent), undefined, "维护类仍不可解析");
  });
});

test("g-702 判据5（真实宿主）：隐藏不等于授权放宽 —— 被隐藏的管理工具直接调用仍按既有授权被拒", async () => {
  await withHost("supervisor:\n  session: sess-other\n", async (h) => {
    const normal = await h.createSession("sess-normal-auth");
    assert.ok(!visibleGraphNames(normal).includes("graph_claim_request"), "前置：普通会话看不到 supervisor-only 的纸条工具");
    // 绕过可见面直接调用注册 def（隐藏工具的既有授权仍由 core 按 supervisor.session 强校验）
    const out: any = await h.tools.get("graph_claim_request").execute(
      { id: "000000000001.0123456789abcdef" },
      { agent: normal, signal: sig() },
    );
    assert.equal(out.ok, false, "直接调用必须被拒");
    assert.equal(out.code, "unauthorized_consumer", "拒绝原因 = 既有授权校验（非主管会话不得消费纸条）");
  });
});

test("g-702 判据5（返工·真实宿主）：旧主管 A/普通 C 直接调批量验收与验收裁决被拒且零副作用；当前主管 B 成功", async () => {
  await withHost("supervisor:\n  session: sess-a\n", async (h) => {
    const A = await h.createSession("sess-a");
    const B = await h.createSession("sess-b");
    const C = await h.createSession("sess-c");
    const makeReviewGoal = (title: string) => {
      const goal = createGoal(h.root, { title, version: "v-t", actor: "human:test" });
      setCriteria(h.root, goal, ["判据一：产品行为"], "human:test");
      transition(h.root, goal, "in_progress", { actor: "human:test" });
      transition(h.root, goal, "review", { actor: "human:test" });
      return goal;
    };
    const gBatch = makeReviewGoal("批量验收目标");
    const gAccept = makeReviewGoal("裁决验收目标");

    // 初始主管 A → B claim 成为当前主管（A 的可见面不降级是已文档化限制，但不是授权边界）
    assert.equal(readSupervisorSession(h.root), "sess-a");
    const claimed: any = await h.tools.get("graph_claim_supervisor").execute({}, { agent: B, signal: sig() });
    assert.equal(claimed.supervisor_session, "sess-b", "B claim 成功");
    assert.equal(readSupervisorSession(h.root), "sess-b");
    assert.ok(visibleGraphNames(A).includes("graph_batch_manage"), "已知限制：A 仍可见主管工具面");

    const before = {
      batchBytes: readFileSync(findGoalFile(h.root, gBatch), "utf8"),
      acceptBytes: readFileSync(findGoalFile(h.root, gAccept), "utf8"),
      events: readEvents(h.root).length,
    };

    // 旧主管 A：批量验收被拒且零副作用
    await assert.rejects(
      async () => h.tools.get("graph_batch_manage").execute({ action: "accept", goals: [gBatch] }, { agent: A, signal: sig() }),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
      "旧主管 A 不得批量验收",
    );
    await assert.rejects(
      async () => h.tools.get("graph_resolve_accept").execute({ goal: gAccept, verdict: "accept" }, { agent: A, signal: sig() }),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
      "旧主管 A 不得裁决验收",
    );

    // 普通会话 C：直接 tool.execute 调用隐藏写工具全部被拒且零副作用
    await assert.rejects(
      async () => h.tools.get("graph_batch_manage").execute({ action: "accept", goals: [gBatch] }, { agent: C, signal: sig() }),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
      "普通会话 C 不得批量验收",
    );
    for (const args of [
      { goal: gAccept, verdict: "accept" },
      { goal: gAccept, verdict: "accept", force: true, reason: "越权" },
      { goal: gAccept, verdict: "accept", fast_track: true },
    ]) {
      await assert.rejects(
        async () => h.tools.get("graph_resolve_accept").execute(args, { agent: C, signal: sig() }),
        (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
        "普通会话 C 不得裁决验收（含 force/fast_track）",
      );
    }
    for (const [name, args] of [
      ["graph_create_goal", { title: "越权目标", version: "v-t" }],
      ["graph_update_settings", { patch: { executor: { provider: "evil" } } }],
    ] as const) {
      await assert.rejects(
        async () => h.tools.get(name).execute(args as any, { agent: C, signal: sig() }),
        (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
        `普通会话 C 直接调 ${name} 被拒`,
      );
    }
    // 零副作用：目标逐字节不变、无新事件（含 batch.authorized）、目标仍 review
    assert.equal(readFileSync(findGoalFile(h.root, gBatch), "utf8"), before.batchBytes, "拒绝不改批量目标");
    assert.equal(readFileSync(findGoalFile(h.root, gAccept), "utf8"), before.acceptBytes, "拒绝不改裁决目标");
    assert.equal(readEvents(h.root).length, before.events, "拒绝零事件（无 batch.authorized / 无 delivered 迁移）");
    assert.ok(!readEvents(h.root).some((e: any) => e.event === "batch.authorized"), "无 batch.authorized");

    // 当前主管 B 成功：批量验收 + 单目标裁决
    const okBatch: any = await h.tools.get("graph_batch_manage").execute(
      { action: "accept", goals: [gBatch] }, { agent: B, signal: sig() },
    );
    assert.equal(okBatch.all_ok, true, "当前主管 B 批量验收成功");
    assert.equal(okBatch.counts?.succeeded, 1);
    assert.ok(readEvents(h.root).some((e: any) => e.event === "batch.authorized" && e.goal === gBatch), "成功时写 batch.authorized");
    const okAccept: any = await h.tools.get("graph_resolve_accept").execute(
      { goal: gAccept, verdict: "accept" }, { agent: B, signal: sig() },
    );
    assert.equal(okAccept.ok, true, "当前主管 B 裁决验收成功");
  });
});

test("g-729 维护通道（真实宿主）：主管 enable/disable 动态显隐 7 个维护工具；非主管拒绝零副作用", async () => {
  await withHost("supervisor:\n  session: sess-sup\n", async (h) => {
    const A = await h.createSession("sess-sup");
    const B = await h.createSession("sess-normal");
    assert.equal(visibleGraphNames(A).length, 55, "主管默认 55 = 62 − 7");
    const regTool = h.registered.find((t: any) => t.name === MAINTENANCE_MODE_TOOL);
    assert.ok(regTool, "graph_maintenance_mode 已注册");
    assert.equal(visibleGraphNames(B).length, NORMAL_SESSION_TOOLS.length, "普通会话默认 9");

    const on: any = await regTool.execute({ action: "enable", reason: "真实宿主验证" }, { agent: A, signal: sig() });
    assert.equal(on.ok, true, "主管 enable 成功");
    const onGraph = visibleGraphNames(A);
    assert.equal(onGraph.length, 62, "enable 后主管可见全部 62 个 graph 工具");
    for (const name of MAINTENANCE_TOOLS) {
      assert.ok(onGraph.includes(name), `${name} 开启后可见`);
      assert.ok(A.ctx.tools.get(name, A), `${name} 在真实 tools.get(scope) 可解析`);
    }

    // 非主管调用被拒且零副作用（可见面/事件均不变）
    const bSurface = visibleGraphNames(B);
    const eventsBefore = readEvents(h.root).length;
    await assert.rejects(
      async () => regTool.execute({ action: "enable" }, { agent: B, signal: sig() }),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
    );
    await assert.rejects(
      async () => regTool.execute({ action: "disable" }, { agent: B, signal: sig() }),
      (e: any) => e instanceof Error && /仅限当前已登记的主管会话/.test(e.message),
    );
    assert.deepEqual(visibleGraphNames(B), bSurface, "拒绝不改变普通会话可见面");
    assert.equal(readEvents(h.root).length, eventsBefore, "拒绝零事件");

    const off: any = await regTool.execute({ action: "disable" }, { agent: A, signal: sig() });
    assert.equal(off.ok, true, "主管 disable 成功");
    const offGraph = visibleGraphNames(A);
    assert.equal(offGraph.length, 55, "disable 后恢复 55");
    for (const name of MAINTENANCE_TOOLS) {
      assert.ok(!offGraph.includes(name), `${name} 关闭后恢复隐藏`);
      assert.equal(A.ctx.tools.get(name, A), undefined, `${name} 真实 tools.get(scope) 不可解析`);
    }
  });
});
