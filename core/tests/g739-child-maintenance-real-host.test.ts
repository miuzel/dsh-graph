/**
 * g-739 判据3（真实宿主补充）：**真实子代理**调用维护工具被拒、且不放宽可见面；
 * 真实 backlog 目标直接 graph_start_attempt / graph_write_results 被拒且提示先排期。
 *
 * 背景：墨然 02:00/04:30 要求「force 权限和真实宿主子代理拒绝是关键负路径、backlog 直接
 * start_attempt/write_results 被拒，必须是实际证据，不能仅凭 mock」。既有 g702 真实宿主
 * 用例覆盖了普通会话/主管/claim/force，但子代理分支只断言了普通会话。本用例创建真实
 * child（有 parentSession 的 live Agent），验证：
 *   ① 子代理可见面不含任何维护工具（7 个 MAINTENANCE_TOOLS）；
 *   ② 子代理经真实宿主 tools.execute 管线调用维护工具被拒；
 *   ③ 子代理调用 graph_resolve_accept(force=true) 被拒且零副作用（goal.md 字节/事件数不变）；
 *   ④ 子代理调用 graph_start_attempt 等非角色契约写工具被拒（主管写守卫）；
 *   ⑤ 子代理可见只读工具 graph_help 仍可用（不误伤）；
 *   ⑥ 真实 backlog 目标（draft）直接 graph_start_attempt → 被拒且提示先用 graph_move_goal 排期；
 *   ⑦ 真实 backlog 目标直接 graph_write_results → 被拒且提示先排期 + 派发真实 attempt。
 *
 * 真实宿主栈：0.2.2-rc.5（共享只读栈通过 host-profile prep 注入），不是 mock。
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { makeRealHost } from "./_g610-real-host.ts";
import { createGoal, findGoalFile, goalDetail, setCriteria, transition } from "../ops.ts";
import { readEvents } from "../events.ts";
import { existsSync } from "node:fs";

const sig = () => new AbortController().signal;

const waitFor = async (predicate: () => boolean, label: string) => {
  const deadline = Date.now() + 20000;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

function visibleToolNames(agent: any): string[] {
  const t = agent.ctx.tools;
  const defs = typeof t.getAll === "function" ? t.getAll(agent) : t.schemas(agent);
  return defs.map((d: any) => d.name).sort();
}

async function execThroughHost(h: any, agent: any, name: string, args: any): Promise<any> {
  const r = await h.ctx.tools.execute({
    calls: [{ id: `c-${name}`, name, arguments: args }],
    signal: sig(),
    agent,
  });
  return r.results[0]?.result ?? r.results[0];
}

const isRejected = (res: any) => res?.isError === true || res?.ok === false;

test("g-739 判据3（真实宿主子代理）：子代理不可见维护工具、调用被拒零副作用；force 被拒且零副作用", async () => {
  const h = await makeRealHost({ projectYaml: "supervisor:\n  session: sess-sup\n" });
  try {
    const sup = await h.reg.create({
      sessionId: "sess-sup",
      meta: { cwd: h.ws },
      agentOptions: { provider: "fake", model: "fake-model" },
    });
    const supAgent = sup.agent;
    const goal = createGoal(h.root, { title: "g739 child deny", version: "v-t", actor: "human:gui" });
    setCriteria(h.root, goal, ["判据一：产品行为"], "human:gui");
    transition(h.root, goal, "in_progress", { actor: "human:gui" });
    transition(h.root, goal, "review", { actor: "human:gui" });
    const goalFile = findGoalFile(h.root, goal);

    // 真实子代理（有 parentSession 的 live Agent）
    const gate = h.fake.hold();
    const started = await h.startChild("g739 child");
    await waitFor(() => h.childLive(started.childId) === "running", "child running");
    const child = h.reg.get(started.childId);
    assert.ok(child?.session, "真实 child 有 session");
    try {
      // ① 子代理可见面不含维护工具
      const childNames = visibleToolNames(child);
      for (const name of ["graph_update_settings", "graph_maintenance_mode", "graph_abandon_attempt", "graph_rebuild", "graph_delete_goal", "graph_unarchive_goal", "graph_clean_worktree"]) {
        assert.ok(!childNames.includes(name), `子代理不得可见维护工具 ${name}`);
      }

      // ② 子代理调用维护工具被拒
      const deniedMaint = await execThroughHost(h, child, "graph_update_settings", { patch: { reviewer: "x" } });
      assert.ok(isRejected(deniedMaint), `子代理调用维护工具必须被拒，实际：${JSON.stringify(deniedMaint).slice(0, 240)}`);

      // ③ 子代理 force 被拒且零副作用
      const beforeBytes = readFileSync(goalFile, "utf8");
      const beforeEvents = readEvents(h.root).length;
      const forceRes = await execThroughHost(h, child, "graph_resolve_accept", { goal, verdict: "accept", force: true, reason: "越权" });
      assert.ok(isRejected(forceRes), `子代理调用 force 必须被拒：(实际: ${JSON.stringify(forceRes).slice(0, 240)})`);
      assert.equal(readFileSync(goalFile, "utf8"), beforeBytes, "拒绝后 goal.md 字节不变");
      assert.equal(readEvents(h.root).length, beforeEvents, "拒绝后事件流不变");

      // ④ 子代理调用非角色契约写工具 graph_start_attempt 被拒（主管写守卫）
      const startRes = await execThroughHost(h, child, "graph_start_attempt", { goal, attempt_brief: "x y z", worktree: false });
      assert.ok(isRejected(startRes), `子代理调用 graph_start_attempt 必须被拒，实际：${JSON.stringify(startRes).slice(0, 240)}`);

      // ⑤ 子代理正常调用自己可见的只读工具应可用（不误伤）
      const helpRes = await execThroughHost(h, child, "graph_help", {});
      assert.ok(!isRejected(helpRes), `子代理可见只读工具 graph_help 应可执行：${JSON.stringify(helpRes).slice(0, 160)}`);
    } finally {
      gate.resolve();
    }
  } finally {
    h.fake.releaseAll();
    await h.shutdown();
  }
});

test("g-739 backlog 负路径（真实宿主主管）：直接 start_attempt/write_results 被拒且提示先排期", async () => {
  const h = await makeRealHost({ projectYaml: "supervisor:\n  session: sess-sup\n" });
  try {
    const sup = await h.reg.create({
      sessionId: "sess-sup",
      meta: { cwd: h.ws },
      agentOptions: { provider: "fake", model: "fake-model" },
    });
    const agent = sup.agent;
    const backlogGoal = createGoal(h.root, { title: "g739 backlog deny", actor: "human:gui" });

    const startRes = await execThroughHost(h, agent, "graph_start_attempt", { goal: backlogGoal, attempt_brief: "x y z", worktree: false });
    const startMsg = String(startRes?.error?.message ?? startRes?.content?.[0]?.text ?? startRes);
    assert.equal(startRes?.isError, true, `backlog 直接 start_attempt 必须失败：${startMsg.slice(0, 200)}`);
    assert.match(startMsg, /backlog/, "拒绝理由须指明 backlog 暂存目标");
    assert.match(startMsg, /graph_move_goal/, "拒绝理由须提示先用 graph_move_goal 排期");
    assert.match(startMsg, /排期/, "拒绝理由须提示排期语义");

    const writeRes = await execThroughHost(h, agent, "graph_write_results", { goal: backlogGoal, attempt: "att-001", text: "试图直接写" });
    const writeMsg = String(writeRes?.error?.message ?? writeRes?.content?.[0]?.text ?? writeRes);
    assert.equal(writeRes?.isError, true, `backlog 直接 write_results 必须失败：${writeMsg.slice(0, 200)}`);
    assert.match(writeMsg, /backlog/, "write_results 拒绝理由须指明 backlog 暂存目标");
    assert.match(writeMsg, /graph_move_goal/, "write_results 拒绝理由须提示先用 graph_move_goal 排期");
    assert.match(writeMsg, /排期/, "write_results 拒绝理由须提示排期语义");

    // 拒绝零副作用：目标仍为 draft、没有 attempt 目录、没有结果文件
    const backlogFile = findGoalFile(h.root, backlogGoal);
    assert.equal(basename(backlogFile), `${backlogGoal}.md`, "backlog 目标文件应仍在 backlog 目录下");
    const detail = goalDetail(h.root, backlogGoal);
    assert.equal(String(detail?.meta?.status ?? detail?.status ?? "draft"), "draft", "目标仍是 draft（未排期）");
    assert.ok(!existsSync(join(dirname(backlogFile), "attempts")), "backlog 目标没有 attempts 目录");
    const remaining = readEvents(h.root).filter((e: any) => e.goal === backlogGoal && /attempt|results/.test(String(e.event ?? "")));
    assert.equal(remaining.length, 0, "拒绝后该目标无 attempt/results 事件残留");
  } finally {
    h.fake.releaseAll();
    await h.shutdown();
  }
});
