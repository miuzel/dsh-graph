import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { apply } from "../../dist/index.js";
import { appendEvent, readEvents } from "../events.ts";
import { createGoal, findGoalFile, init } from "../ops.ts";

function setup() {
  mkdirSync("tmp", { recursive: true });
  const workspace = mkdtempSync(join(process.cwd(), "tmp", "g486-"));
  const root = join(workspace, ".dsh-graph");
  init(root);
  const parent = { id: "parent-agent", session: { id: randomUUID(), header: { cwd: workspace } } };
  // g-702 返工：graph_message_subagent 是主管写工具；夹具登记父会话为当前主管。
  writeFileSync(join(root, "project.yaml"), `supervisor:\n  session: ${parent.session.id}\n`, "utf8");
  const child = randomUUID();
  const other = randomUUID();
  const rows = [{ id: child, name: "agent-1", label: "fixture", mode: "continuable", createdAt: 42 },
    { id: other, name: "agent-2", mode: "one-shot", createdAt: 43 }];
  const calls: any[] = [];
  let disposed = 0;
  const services: Record<string, any> = {
    sessionQuery: { observeSession: async (id: string) => ({
      projections: { values: { subagentCatalog: id === parent.session.id ? rows : [] } },
      [Symbol.dispose]() { disposed++; },
    }) },
    agents: { get: (id: string) => id === child ? { status: "idle" } : undefined },
    subagents: { async sendMessage(...args: any[]) {
      assert.equal(readEvents(root).at(-1)?.details?.outcome, "requested", "event before irreversible send");
      calls.push(args);
      return "message-42";
    } },
  };
  const tools = new Map<string, any>();
  apply({ get: (name: string) => services[name], effect: (f: any) => f(),
    tools: { register: (tool: any) => { tools.set(tool.name, tool); return () => {}; } } }, { root });
  const signal = new AbortController().signal;
  const call = (name: string, args: any, agent: any = parent) => tools.get(name).execute(args, { agent, signal });
  return { root, parent, child, other, signal, rows, services, calls, call, disposed: () => disposed };
}

test("g486: pages direct catalog, records identity, delegates once as the original parent", async () => {
  const h = setup();
  const goal = createGoal(h.root, { title: "collector fixture", actor: "fixture" });
  appendEvent(h.root, { actor: "fixture", event: "card.collecting", goal, details: { card: "card-001", child_id: h.child } });
  const result = await h.call("graph_list_subagents", { offset: 1, limit: 1 });
  assert.deepEqual(result.children[0], { child_id: h.child, name: "agent-1", label: "fixture", parent_session_id: h.parent.session.id,
    mode: "continuable", state: "idle", created_at: 42, goal, attempt: null, card: "card-001", role: "collector", message_blocked: null });
  assert.equal(result.total, 2);
  assert.equal(result.next_offset, null);
  assert.equal(h.disposed(), 1);
  assert.deepEqual(await h.call("graph_message_subagent", { child_id: h.child, message: "private payload" }), { messageId: "message-42" });
  assert.deepEqual(h.calls, [[h.parent, h.child, [{ type: "text", text: "private payload" }], { signal: h.signal }]]);
  const events = readEvents(h.root).filter(e => e.event.startsWith("subagent.control."));
  assert.deepEqual(events.map(e => e.details?.outcome), ["listed", "requested", "accepted"]);
  assert.equal(events[2]!.goal, goal);
  assert.equal(events[2]!.actor, `agent:${h.parent.session.id}`);
  assert.ok(events[1]!.details?.request_id);
  assert.equal(events[1]!.details?.request_id, events[2]!.details?.request_id);
  assert.doesNotMatch(JSON.stringify(events), /private payload/);
});

test("g486: rejects non-direct, one-shot, detached, and missing host capabilities without sending", async () => {
  const h = setup();
  const send = (child_id: string, agent?: any) => h.call("graph_message_subagent", { child_id, message: "wake" }, agent);
  // g-702 返工：让该调用者成为当前主管会话，写授权放行后仍由「直接子代理」目录校验拒绝。
  const otherAgent = { session: { id: randomUUID() } };
  writeFileSync(join(h.root, "project.yaml"), `supervisor:\n  session: ${otherAgent.session.id}\n`, "utf8");
  await assert.rejects(() => send(h.child, otherAgent), /直接子代理/);
  writeFileSync(join(h.root, "project.yaml"), `supervisor:\n  session: ${h.parent.session.id}\n`, "utf8");
  await assert.rejects(() => send("agent-1"), /完整 ID/);
  await assert.rejects(() => send(h.other), /不可继续/);
  const goal = createGoal(h.root, { title: "execution fixture", actor: "fixture" });
  const goalFile = findGoalFile(h.root, goal);
  const dir = join(goalFile, "..", "attempts", "att-001");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "attempt.md"), `---\nid: att-001\nchild_id: ${h.child}\ndetached: true\n---\n`);
  appendEvent(h.root, { actor: "fixture", event: "attempt.unbound", goal, details: { attempt: "att-001", child_id: h.child } });
  await assert.rejects(() => send(h.child), /已解绑/);
  delete h.services.subagents;
  h.rows.push({ id: "plain", name: "agent-3", mode: "continuable", createdAt: 44 });
  await assert.rejects(() => send("plain"), /sendMessage 不可用/);
  delete h.services.sessionQuery;
  await assert.rejects(() => h.call("graph_list_subagents", {}), /目录.*session_query_unavailable/);
  assert.equal(h.calls.length, 0);
  assert.equal(readEvents(h.root).filter(e => e.details?.outcome === "rejected").length, 6);
});

test("g486: delivered goals reject and missing host receipt never reports accepted", async () => {
  const h = setup();
  const goal = createGoal(h.root, { title: "delivered fixture", actor: "fixture" });
  const goalFile = findGoalFile(h.root, goal);
  const content = readFileSync(goalFile, "utf8");
  assert.match(content, /"status": "draft"/);
  writeFileSync(goalFile, content.replace('"status": "draft"', '"status": "delivered"'));
  appendEvent(h.root, { actor: "fixture", event: "card.collecting", goal, details: { card: "card-001", child_id: h.child } });
  const send = () => h.call("graph_message_subagent", { child_id: h.child, message: "wake" });
  await assert.rejects(send, /目标已 delivered/);
  assert.equal(h.calls.length, 0);
  writeFileSync(goalFile, content);
  h.services.subagents.sendMessage = async () => undefined;
  await assert.rejects(send, /投递未确认.*messageId/);
  const events = readEvents(h.root).filter(e => e.event === "subagent.control.message");
  assert.deepEqual(events.map(e => e.details?.outcome), ["rejected", "requested", "unconfirmed"]);
});
