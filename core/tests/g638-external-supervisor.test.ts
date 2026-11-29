import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { executeWriteCommand, registeredToolNames, dispatchRpc } from "../service/mcp.ts";
import { readEvents } from "../events.ts";
import { makePrivateWorkspace, seedFixtureBoard, snapshotTree, diffTrees } from "./fixtures/g623-service.ts";

function fixture(fn: (ctx: any, board: any) => void) {
  mkdirSync(join(process.cwd(), "tmp"), { recursive: true });
  const ws = makePrivateWorkspace("g638");
  try {
    const board = seedFixtureBoard(ws.graphRoot);
    fn({ graphRoot: ws.graphRoot, executionWorkspace: ws.executionWorkspace,
      authenticate: () => true, writeMode: { enabled: true } }, board);
  } finally { ws.cleanup(); }
}
const tools = ["graph_claim_supervisor", "graph_handoff", "graph_write_results", "graph_refresh_results"];

test("g638 external claim uses non-human identity and archives handoff", () => fixture((ctx) => {
  assert.ok(tools.every(t => registeredToolNames(ctx).includes(t)));
  assert.ok(tools.every(t => !registeredToolNames().includes(t)));
  writeFileSync(join(ctx.graphRoot, "HANDOFF.md"), "old handoff\n");
  const result: any = executeWriteCommand(ctx, "graph_claim_supervisor", {});
  assert.equal(result.supervisor_session, "mcp:local-service");
  assert.match(result.handoff, /skill `goal-graph-supervisor`/);
  assert.match(readFileSync(join(ctx.graphRoot, "project.yaml"), "utf8"), /mcp:local-service/);
  const archives = readdirSync(join(ctx.graphRoot, "handoffs"));
  assert.ok(archives.some(f => readFileSync(join(ctx.graphRoot, "handoffs", f), "utf8") === "old handoff\n"));
  const events = readEvents(ctx.graphRoot).filter(e => e.event === "supervisor.claimed");
  assert.equal(events.length, 1);
  assert.equal(events[0].actor, "mcp:local-service");
  executeWriteCommand(ctx, "graph_claim_supervisor", {});
  assert.equal(readEvents(ctx.graphRoot).filter(e => e.event === "supervisor.claimed").length, 1);
  assert.match((executeWriteCommand(ctx, "graph_handoff", {}) as any).handoff, /HANDOFF/);
}));

test("g638 external attempt and goal results reuse zero-LLM writers", () => fixture((ctx, board) => {
  const result: any = executeWriteCommand(ctx, "graph_write_results", {
    goal: board.goalId, attempt: board.attemptId, text: "External native worker output",
  });
  assert.equal(result.written, true);
  const body = readFileSync(result.file, "utf8");
  assert.match(body, /actor: mcp:local-service/);
  assert.match(body, /source: manual/);
  const summary: any = executeWriteCommand(ctx, "graph_refresh_results", {
    goal: board.goalId, content: "Host summary", llm: false,
  });
  assert.equal(summary[0].written, true);
  assert.match(readFileSync(summary[0].file, "utf8"), /source: manual/);
  const generated: any = executeWriteCommand(ctx, "graph_refresh_results", { goals: [board.goalId] });
  assert.equal(generated[0].written, true);
  assert.equal(generated[0].source, "deterministic");
}));

test("g638 injected identity, internal dispatch, human gate and LLM are rejected without writes", () => fixture((ctx, board) => {
  const before = snapshotTree(ctx.graphRoot);
  const cases: Array<[string, any]> = [
    ["graph_claim_supervisor", { actor: "human:fake" }],
    ["graph_claim_supervisor", { sessionId: "agent:fake" }],
    ["graph_refresh_results", { goal: board.goalId, llm: true }],
    ["graph_refresh_results", { goal: board.goalId, source: "llm" }],
    ["graph_write_results", { goal: board.goalId, attempt: "att-missing", text: "fake" }],
    ["graph_start_attempt", { goal: board.goalId }],
    ["graph_resolve_accept", { goal: board.goalId, force: true }],
    ["graph_transition", { goal: board.goalId, to: "delivered" }],
  ];
  for (const [name, args] of cases) {
    assert.throws(() => executeWriteCommand(ctx, name, args), undefined, name);
    const response = dispatchRpc(ctx, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    assert.ok(response?.error || (response?.result as any)?.isError, name);
  }
  for (const name of tools) assert.throws(() => executeWriteCommand({ ...ctx, writeMode: { enabled: false } }, name, {}));
  assert.deepEqual(diffTrees(before, snapshotTree(ctx.graphRoot)), []);
}));
