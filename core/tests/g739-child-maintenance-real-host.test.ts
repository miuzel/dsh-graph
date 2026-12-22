/**
 * g-739 判据3（真实宿主补充）：**真实子代理**调用维护工具被拒、且不放宽可见面。
 *
 * 背景：墨然 02:00 要求「force 权限和真实宿主子代理拒绝是关键负路径，候选实装 smoke 必须补实际证据，
 * 不能仅凭 mock」。既有 g702 真实宿主用例覆盖了普通会话/主管/claim/force，但子代理分支只断言了
 * 普通会话。本用例创建真实 child（有 parentSession 的 live Agent），验证：
 *   ① 子代理可见面不含任何维护工具（7 个 MAINTENANCE_TOOLS）；
 *   ② 子代理经真实宿主 tools.execute 管线调用维护工具被拒（非 unknown tool 以外的拒绝形状、不成功）；
 *   ③ 子代理调用 graph_resolve_accept(force=true) 被拒且零副作用（goal.md 字节/事件数不变）；
 *   ④ 子代理调用 graph_start_attempt 等非角色契约写工具被拒（主管写守卫）。
 *
 * 真实宿主栈：0.2.2-rc.5（共享只读栈通过 host-profile prep 注入），不是 mock。
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { makeRealHost } from "./_g610-real-host.ts";
import { createGoal, findGoalFile, setCriteria, transition } from "../ops.ts";
import { readEvents } from "../events.ts";
import { MAINTENANCE_TOOLS, NORMAL_SESSION_TOOLS } from "../tool-surface.ts";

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
      for (const name of MAINTENANCE_TOOLS) {
        assert.ok(!childNames.includes(name), `子代理不得可见维护工具 ${name}`);
      }

      // ② 子代理调用维护工具被拒（任何非成功形态）
      const deniedMaint = await execThroughHost(h, child, "graph_update_settings", { patch: { reviewer: "x" } });
      const deniedResult = deniedMaint?.result ?? deniedMaint;
      assert.ok(deniedResult?.isError === true || deniedResult?.ok === false || deniedMaint?.isError === true,
        `子代理调用维护工具必须失败/被拒，实际：${JSON.stringify(deniedResult ?? deniedMaint).slice(0, 240)}`);

      // ③ 子代理 force 被拒且零副作用
      const beforeBytes = readFileSync(goalFile, "utf8");
      const beforeEvents = readEvents(h.root).length;
      const forceRes = await execThroughHost(h, child, "graph_resolve_accept", { goal, verdict: "accept", force: true, reason: "越权" });
      const forceResult = forceRes?.result ?? forceRes;
      assert.ok(forceResult?.isError === true || forceResult?.ok === false || forceRes?.isError === true,
        `子代理调用 force 必须被拒：(实际: ${JSON.stringify(forceResult ?? forceRes).slice(0, 240)})`);
      assert.equal(readFileSync(goalFile, "utf8"), beforeBytes, "拒绝后 goal.md 字节不变");
      assert.equal(readEvents(h.root).length, beforeEvents, "拒绝后事件流不变");

      // ④ 子代理调用非角色契约写工具 graph_start_attempt 被拒（主管写守卫）
      const startRes = await execThroughHost(h, child, "graph_start_attempt", { goal, attempt_brief: "x y z", worktree: false });
      const startResult = startRes?.result ?? startRes;
      assert.ok(startResult?.isError === true || startResult?.ok === false || startRes?.isError === true,
        `子代理调用 graph_start_attempt 必须被拒，实际：${JSON.stringify(startResult ?? startRes).slice(0, 240)}`);

      // ⑤ 子代理正常调用自己可见的只读工具应可用（不误伤）
      const helpRes = await execThroughHost(h, child, "graph_help", {});
      const helpResult = helpRes?.result ?? helpRes;
      assert.ok(helpResult?.isError !== true && helpResult?.ok !== false,
        `子代理可见只读工具 graph_help 应可执行：${JSON.stringify(helpResult ?? helpRes).slice(0, 160)}`);
    } finally {
      gate.resolve();
    }
  } finally {
    h.fake.releaseAll();
    await h.shutdown();
  }
});
