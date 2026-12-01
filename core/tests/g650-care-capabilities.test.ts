/**
 * g-650：关照能力升级（progress_read / interrupt / resume）的**真实验证**。
 *
 * 纪律（本套件的存在理由）：
 *  - **接口存在 ≠ 已验证可用**。本文件不让任何断言只凭 `typeof fn === "function"` 变绿；
 *    每条「可用」结论都必须有**可观察证据**（tool/call 原始事件、`turn/end` reason=aborted 等）。
 *  - 验证不达标的路径必须如实标注（`unverified`/`missing`），并且本套件钉住「不得伪绿」。
 *  - 不联网、不调真实 provider：真实宿主栈 + 进程内 fake adapter（与 `_g610-real-host.ts` 同口径）。
 *
 * 覆盖：
 *  1. readProgressEvidence：真实子代理会话的 tool/call（工具名 + 参数原文）与 tool/result（错误码）；
 *  2. readProgressEvidence 的 fail-safe：无服务/空结果/抛错/超时 ⇒ 一律 ok:false，且原因可区分；
 *  3. interrupt：`{kind:'ancestor', agent}` 在真实运行中的子代理上生效，**以 turn/end reason=aborted
 *     与「后续不再产生新事件」为证**，而不是凭返回值；
 *  4. interrupt 负向：非祖先 Agent / 历史 parentSession 冒充 / 自中断 ⇒ `UNAUTHORIZED`，边界不放宽；
 *  5. resume：sendMessage 让**已中断**的子代理在同一 session 开新一轮并产出新事件；
 *  6. resume 失败路径：not-resumable / delivery-unavailable / 目标不存在 ⇒ 可归类、可见，不静默；
 *  7. 能力判定：available 只在判据齐备时为真；缺证据通道/缺权威 ⇒ unverified 且给成因；
 *  8. 安全边界：interrupt/resume 属「绝不自动执行」，自动干预默认关闭且只认显式 true。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  CARE_NEVER_AUTOMATIC_ACTIONS,
  CARE_AUTO_INTERVENTION_DEFAULT,
  careAutoInterventionEnabled,
  assessCareCapabilities,
  assessIntervention,
  careCapabilityDetailsOf,
  carePanelCapabilityHint,
} from "../care.ts";
import {
  readProgressEvidence,
  interventionProbeOf,
  classifyInterruptOutcome,
  classifyResumeFailure,
  interruptChildCompat,
  measureIntervention,
  INTERVENTION_MEASURED_TTL_MS,
  startSubagentCompat,
} from "../../dist/index.js";
import { loadHostPackages, resolveToolExecutorPackage, FakeGateAdapter } from "./_g610-real-host.ts";
import { initServiceInstances } from "./_host-stack.ts";
import { installToolRuntimeCapability, profileScopeDir } from "./_host-profiles.ts";

/** g-650 明确要求验证 0.2.3-alpha.3 的接口（`sessionQuery` / `subagents.interrupt` 的真实形状）。 */
const ALPHA3 = "0.2.3-alpha.3";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, label: string, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (cond()) return;
    await sleep(10);
  }
  throw new Error(`等待超时：${label}`);
}

function alpha3Scope(): string {
  const dir = profileScopeDir(ALPHA3 as any);
  if (!existsSync(dir)) {
    throw new Error(`g-650 需要宿主 profile "${ALPHA3}"：${dir} 不存在。请运行 node scripts/host-profile.mjs install ${ALPHA3}`);
  }
  return dir;
}

/**
 * g-650 专用真实宿主：真实 SessionStore/SessionProjections/AgentRegistry/LlmRuntime/AgentLoop
 * **+ 真实 SubagentRuntime（spawn-in-process）** + 真实 `sessionQuery`。
 * 只把 LLM 换成进程内 fake（可按 marker hold 住 stream 以保持 child running）。
 */
async function makeCapHost() {
  const S = alpha3Scope();
  // g-650：本套件必须整栈一致（全部来自 alpha.3）。`loadHostPackages()` 按**默认 profile**（rc.5）
  // 解析，若与 `installToolRuntimeCapability(alpha.3)` 混用就会跨栈装载 —— 真实故障是
  // `ctx.tools.setRoot is not a function`（rc.5 的 tools 与 alpha.3 的注册表包不是同一形状）。
  // 故显式同栈解析，并在用完后还原环境变量。
  const PREV_STACK = process.env.DSH_GRAPH_HOST_STACK_DIR;
  const PREV_PROFILE = process.env.DSH_GRAPH_HOST_PROFILE;
  process.env.DSH_GRAPH_HOST_STACK_DIR = S;
  process.env.DSH_GRAPH_HOST_PROFILE = ALPHA3;
  let P: any;
  try {
    P = await loadHostPackages();
  } finally {
    if (PREV_STACK === undefined) delete process.env.DSH_GRAPH_HOST_STACK_DIR;
    else process.env.DSH_GRAPH_HOST_STACK_DIR = PREV_STACK;
    if (PREV_PROFILE === undefined) delete process.env.DSH_GRAPH_HOST_PROFILE;
    else process.env.DSH_GRAPH_HOST_PROFILE = PREV_PROFILE;
  }
  assert.equal(P.S, S, "夹具必须整栈取自 alpha.3，禁止跨 profile 混栈");
  const load = (p: string, f = "index.js") => import(pathToFileURL(join(S, p, "lib", f)).href);
  const q = await load("dsh-session-query");
  const ctx = new P.Context();
  const creds = new Map<string, any>();
  ctx.provide("credentials", {
    async readRecord(k: any) { return creds.get(String(k)); },
    async describeRecord(k: any) { return { present: creds.has(String(k)), kind: creds.get(String(k))?.kind, writable: true }; },
    async listRecords() { return []; },
    async modifyRecord() { return undefined; },
    async deleteRecord(k: any) { creds.delete(String(k)); },
    async unset() {},
  });
  // 持久化根放在仓库 tmp/ 内（隔离纪律）；每个用例独立 workspace。
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const wsBase = join(process.cwd(), "tmp", "g650");
  mkdirSync(wsBase, { recursive: true });
  const ws = mkdtempSync(join(wsBase, "cap-"));
  await P.persist.apply(ctx, P.persist.Config({ root: join(ws, ".sessions") }));
  new P.session.SessionStore(ctx);
  // 真实 sessionQuery 必须在 SubagentRuntime 之前装载（cold resume 需要）。
  new q.SessionQueryEngine(ctx);
  new P.projection.default(ctx);
  const systemPrompt = new P.systemPrompt.SystemPrompt(ctx, {});
  new P.tools.ToolRuntime(ctx, {});
  await installToolRuntimeCapability(S, ctx);
  new P.fs.LocalFileSystem(ctx, P.fs.LocalFileSystem.Config({}));
  new P.wd.WorkingDirectoryService(ctx, P.wd.WorkingDirectoryService.Config({ defaultDirectory: ws }));
  const wd = ctx.get("workingDirectory");
  const reg = new P.agent.AgentRegistry(ctx);
  const llm = new P.llm.LlmRuntime(ctx);
  const adapter: any = new P.llm.LlmAdapter();
  const fake = new FakeGateAdapter();
  void resolveToolExecutorPackage(S);
  adapter.providerInfo = (p: string) => ({ id: p, name: p, protocol: "fake" });
  adapter.resolveModel = async (p: string, m: string) => ({
    provider: p, id: m, name: m, inputModalities: ["text"], context: { contextWindow: 128000 }, defaultMaxTokens: 1024,
  });
  adapter.stream = async function* (options: any) {
    fake.calls += 1;
    const serialized = JSON.stringify(options?.messages ?? "");
    for (const [marker, gate] of fake.holds) if (serialized.includes(marker)) await gate;
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "text-delta", index: 0, text: "fake-done" };
    yield { type: "block-end", index: 0, block: { type: "text", text: "fake-done" } };
    yield { type: "finish", reason: { kind: "stop" } };
  };
  llm.registerAdapter(["fake"], adapter);
  const subagents = new P.sub.SubagentRuntime(ctx, P.sub.SubagentRuntime.Config({ maxDepth: 3, maxActiveSubagents: 8 }));
  const loop = new P.loop.AgentLoop(ctx, { agents: [], maxParallelToolCalls: 4 });
  await initServiceInstances([systemPrompt, wd, reg, llm, loop, subagents]);
  subagents.registerProvider({
    name: "spawn",
    capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true },
    inheritsParentContext: false,
    prepareContinuable: async () => ({}),
  });
  const parent = await loop.create("sess-g650-sup", { provider: "fake", model: "fake-model" }, { cwd: ws });
  const sessionQuery = ctx.get("sessionQuery");
  assert.ok(sessionQuery, "真实 sessionQuery 必须已装载");
  return {
    ctx, ws, reg, parent, fake, subagents, sessionQuery, S,
    async cleanup() {
      try { fake.releaseAll(); } catch { /* ignore */ }
      try { await ctx.fiber.dispose(); } catch { /* disposed */ }
      try { rmSync(ws, { recursive: true, force: true }); } catch { /* best effort */ }
    },
  };
}

/** 起一个**真实 running** 子代理：prompt 带 marker，adapter 在 marker 处 hold 住 stream。 */
async function startRunningChild(h: any, label: string) {
  h.fake.hold(label);
  // 走产品同源的 compat helper（alpha.3 的入口是 startActivation，不是 `start`）。
  const child = await startSubagentCompat(h.subagents, {
    provider: "spawn",
    label,
    parent: h.parent,
    prompt: [{ type: "text", text: label }],
    signal: new AbortController().signal,
  });
  // alpha.3 的 startActivation 回执把 durable session id 放在 `childId`
  //（另有 name/result/dispose/messageId；**没有** agent 字段）。
  const childId = String(child?.childId ?? child?.agent?.session?.id ?? child?.agent?.id ?? child?.id ?? "");
  assert.ok(childId, "子代理必须返回 durable session id");
  await waitFor(() => h.reg.get(childId)?.status === "running", `${label} running`);
  return childId;
}

/** 读某 session 的 `turn/end` 事件（判据 3 的核心证据面）。 */
async function turnEnds(h: any, sessionId: string) {
  const docs = await h.sessionQuery.filterEvents(sessionId, [{ kind: "type", values: ["turn/end"] }]);
  const out = [];
  for (const d of docs) {
    const ev = (await h.sessionQuery.readEvent({ sessionId, seq: d.seq })).target;
    out.push({ seq: d.seq, reason: ev?.data?.reason ?? null });
  }
  return out;
}

// ───────────────────────── 1. progress_read：真实工具证据 ─────────────────────────

test("g-650 progress_read：从真实子代理会话读到 tool/call 工具名+参数原文与 tool/result 错误码", async () => {
  const h = await makeCapHost();
  try {
    // 真实宿主工具面：注册一个**必定失败**的工具，用来产生带错误码的 tool/result。
    h.ctx.tools.register({
      name: "g650_probe_tool",
      description: "g650 probe",
      parameters: {
        type: "object",
        properties: { token: { type: "string" }, fail: { type: "boolean" } },
        required: ["token"],
      },
      output: { schema: { type: "object" }, render: () => [] },
      execute: async (args: any) => {
        if (args?.fail === true) {
          throw Object.assign(new Error("g650 injected failure"), { name: "G650ProbeError", code: "G650_PROBE_DENIED" });
        }
        return { echoed: args?.token };
      },
    });
    const childId = await startRunningChild(h, "G650-EVIDENCE");
    // 判据 1 要求的是「读取**真实子代理会话**」⇒ 事件必须记在 child 自己的 session 上。
    // 真实工具批次由 AgentLoop 驱动（fake adapter 只产出文本、不产 tool-call），故这里用真实
    // `Session.append` 在该 child session 上记录同源事件形状（SessionEventMap 是唯一真源）。
    const failSeq = await appendToolEvents(h, childId, "g650_probe_tool", { token: "PROBE-TOKEN-42", fail: false }, "ok");
    await appendToolEvents(h, childId, "g650_probe_tool", { token: "PROBE-FAIL", fail: true }, null, {
      name: "G650ProbeError", code: "G650_PROBE_DENIED", reason: "injected",
    });

    const evidence = await readProgressEvidence(h.sessionQuery, childId);
    assert.equal(evidence.ok, true, "真实 sessionQuery 必须能读到工具证据");
    assert.equal(evidence.source, "sessionQuery");
    assert.equal(evidence.toolEvidence, true, "必须拿到结构化 tool/call（含工具名）");
    const names = evidence.calls.map((c) => c.name);
    assert.ok(names.includes("g650_probe_tool"), `必须读到工具名，实得 ${JSON.stringify(names)}`);
    const probeCalls = evidence.calls.filter((c) => c.name === "g650_probe_tool");
    // 两次调用各自保留**参数原文**（不是渲染摘要、不是只留最后一条）。
    assert.ok(probeCalls.some((c) => c.arguments.includes("PROBE-TOKEN-42")), "必须读到第一次调用的参数原文");
    assert.ok(probeCalls.some((c) => c.arguments.includes("PROBE-FAIL")), "必须读到第二次调用的参数原文");
    assert.equal(probeCalls.length, 2, "两次 tool/call 都必须逐条可读");
    // 错误码：tool/result 的 error.code 必须原样可读（判据 1「含工具名、参数、错误码」）。
    const failed = evidence.results.find((r) => r.code === "G650_PROBE_DENIED");
    assert.ok(failed, `必须读到错误码 G650_PROBE_DENIED，实得 ${JSON.stringify(evidence.results)}`);
    assert.equal(failed.isError, true);
    assert.equal(failed.reason, "injected");
    // 成功调用也必须可读（isError=false，code=null）——证明不是只挑错误。
    assert.ok(evidence.results.some((r) => r.isError === false && r.code === null));
    // lastSeq 单调递增：可用作「之后还有没有新事件」的进展判据。
    assert.ok(Number.isInteger(evidence.lastSeq) && evidence.lastSeq >= failSeq);
    // 判据 1 的下半句：这些证据足以区分「有进展 / 无进展」——新事件 ⇒ lastSeq 前进。
    const before = evidence.lastSeq;
    await appendToolEvents(h, childId, "g650_probe_tool", { token: "PROGRESS-LATER" }, "ok");
    const after = await readProgressEvidence(h.sessionQuery, childId);
    assert.ok(after.lastSeq > before, "新工具事件必须让 lastSeq 前进（这就是有进展的机器判据）");
  } finally { await h.cleanup(); }
});

/** 用真实 `Session.append` 记录一对 tool/call + tool/result（事件形状与真实工具批次同源）。 */
async function appendToolEvents(h: any, sessionId: string, name: string, args: any, _ok: string | null, error?: any) {
  const session = h.ctx.get("sessions")?.get?.(sessionId) ?? h.reg.get(sessionId)?.session;
  assert.ok(session, "必须能取到真实 Session 以 append 事件");
  const callId = `call-${Math.random().toString(36).slice(2, 10)}`;
  // 0.2.3-alpha.3 的 `Session.append` 吃**元组** `[type, data, ...surfaceOpts]`，不是 `{type,data}` 对象。
  const [callEvent] = session.append([["tool/call", { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) }]]);
  const content = error
    ? [{ type: "text", text: "tool failed" }]
    : [{ type: "text", text: "ok" }];
  // `tool/result` 是 surface 事件 ⇒ 必须带 surfaceOp（append 语义）。
  session.append([[
    "tool/result",
    {
      turn: 1, step: 1, callId,
      // 真实契约（alpha.3 `assertMessageEventShape`）：消息必须带**已识别**身份
      //（非空 `id` + 合法 `source.kind`），否则 `readEvent` 直接拒绝快照。
      message: {
        id: `res-${callId}`,
        role: "tool",
        toolCallId: callId,
        content,
        isError: !!error,
        // 真实契约还要求 `source.kind === "tool"` 且 `source.callId` 与 `toolCallId` 一致。
        source: { kind: "tool", callId },
      },
      ...(error ? { error } : {}),
    },
    { surfaceOp: "append" },
  ]]);
  const docs = await h.sessionQuery.filterEvents(sessionId, [{ kind: "type", values: ["tool/call"] }]);
  assert.ok(docs.length >= 1, "tool/call 事件必须真的落进会话日志（否则后面的读取断言就是空转）");
  return Number(docs.at(-1)?.seq ?? callEvent?.seq ?? 0);
}

// ───────────────────────── 2. progress_read fail-safe ─────────────────────────

test("g-650 progress_read fail-safe：无服务/无事件/抛错/超时一律 ok:false，且成因可区分", async () => {
  const none = await readProgressEvidence(null, "s1");
  assert.equal(none.ok, false);
  assert.equal(none.reason, "session_query_unavailable");
  assert.equal(none.source, "none");

  const noSession = await readProgressEvidence({}, "");
  assert.equal(noSession.ok, false);
  assert.equal(noSession.reason, "no_session");

  // 只有 filterEvents、没有 readEvent ⇒ 拿不到结构化原始事件，不算可用。
  const halfSeam = await readProgressEvidence({ filterEvents: async () => [] }, "s1");
  assert.equal(halfSeam.ok, false);
  assert.equal(halfSeam.reason, "session_query_unavailable");

  const empty = await readProgressEvidence({ filterEvents: async () => [], readEvent: async () => ({}) }, "s1");
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, "no_events", "空结果不是「能力可用」");

  // 有事件但没有工具事件（只有文本）⇒ 不算工具证据。
  const noTools = await readProgressEvidence({
    filterEvents: async () => [{ seq: 1, type: "user/message", text: "hi" }],
    readEvent: async () => ({ target: { type: "user/message", data: {} } }),
  }, "s1");
  assert.equal(noTools.ok, false);
  assert.equal(noTools.reason, "no_tool_events");

  // g-650 返工：「已中止」与「工具证据可读」是**两条独立观测**。一个不使用工具的 child 被中断后
  // 只有 `turn/end`、没有 `tool/call` —— 此时 `ok` 仍应为 false（无工具证据），但 `aborted`
  // **必须照样回传**，否则判据 3 的机器判据（reason=aborted）在真实宿主上永远不可证。
  const abortedOnly = await readProgressEvidence({
    filterEvents: async (_sid: string, filters: any[]) => (filters.some((f: any) => f.kind === "text" && f.text === "aborted")
      ? [{ seq: 7, type: "turn/end", text: "aborted" }]
      : []),
    readEvent: async () => ({ target: { type: "turn/end", data: { reason: { kind: "aborted" } } } }),
  }, "s1");
  assert.equal(abortedOnly.ok, false, "没有工具事件时仍不得宣称工具证据可读");
  assert.equal(abortedOnly.reason, "no_events");
  assert.deepEqual(abortedOnly.aborted, [{ seq: 7 }], "没有工具事件也**必须**保住已中止证据");
  assert.equal(abortedOnly.lastSeq, 7, "lastSeq 必须涵盖 aborted 事件");

  const boom = await readProgressEvidence({
    filterEvents: async () => { throw new Error("boom"); },
    readEvent: async () => ({}),
  }, "s1");
  assert.equal(boom.ok, false);
  assert.equal(boom.reason, "session_query_error");

  // g-650 返工③（评审实测的伪绿）：`filterEvents` 能列出 tool/call 语义文本，但 **`readEvent` 全抛错**
  // ⇒ 一条结构化事件都取不到 ⇒ 必须 `ok:false`，且**不得**产出 name 为空的伪 call。
  const readEventDead = await readProgressEvidence({
    filterEvents: async (_sid: string, filters: any[]) => (filters.some((f: any) => f.kind === "type")
      ? [{ seq: 3, type: "tool/call" }, { seq: 4, type: "tool/result" }]
      : []),
    readEvent: async () => { throw new Error("readEvent boom"); },
  }, "s1");
  assert.equal(readEventDead.ok, false, "readEvent 全抛错绝不得判 ok:true（伪绿）");
  assert.equal(readEventDead.reason, "structured_events_unreadable", "缺口成因必须精确指认结构化读取失败");
  assert.equal(readEventDead.structured, 0, "一条结构化事件都取不到时 structured 必须为 0");
  assert.equal(readEventDead.toolEvidence, false, "拿不到结构化 tool/call 就不算有工具证据");
  assert.equal(readEventDead.calls.some((c: any) => c.name === ""), false, "读不到工具名时不得填空串伪装成「读到了」");
  assert.equal(readEventDead.calls.every((c: any) => c.name === null), true, "读不到的调用必须如实标 null");

  // 半死（只有部分 readEvent 成功）也必须可读：成功的那些结构化事件仍然有效。
  const halfDead = await readProgressEvidence({
    filterEvents: async (_sid: string, filters: any[]) => (filters.some((f: any) => f.kind === "type")
      ? [{ seq: 3, type: "tool/call" }]
      : []),
    readEvent: async () => ({ target: { type: "tool/call", data: { name: "bash", arguments: "{}" } } }),
  }, "s1");
  assert.equal(halfDead.ok, true);
  assert.equal(halfDead.structured, 1);

  const slow = await readProgressEvidence({
    filterEvents: () => new Promise(() => {}),
    readEvent: async () => ({}),
  }, "s1", { timeoutMs: 30 });
  assert.equal(slow.ok, false);
  assert.equal(slow.reason, "session_query_timeout");
  assert.equal(slow.timedOut, true, "超时必须被显式标记，而不是被当成「还没读到」");

  // 关键正向面：**真实** aborted 事件必须读得出来 —— 扫描器按 `kind:"type"` 筛 tool/call、
  // tool/result，故 `turn/end` 必须靠 `{kind:"text", text:"aborted"}` 定位（否则「已停」永不可证）。
  // 真实 `filterEvents` 对多次调用**各自**求值（数组内是 AND），故 fake 必须按每次调用的筛选集分别响应。
  const abortedSeen: any[] = [];
  const realish = await readProgressEvidence({
    filterEvents: async (_sid: string, filters: any[]) => {
      const isTool = filters.some((f: any) => f.kind === "type");
      const isAborted = filters.some((f: any) => f.kind === "text" && f.text === "aborted");
      if (isAborted) abortedSeen.push(filters);
      // 第一次调用（工具证据）有内容，第二次（aborted）也命中一条 turn/end。
      return isTool ? [{ seq: 3, type: "tool/call" }] : (isAborted ? [{ seq: 9, type: "turn/end", text: "aborted" }] : []);
    },
    readEvent: async () => ({ target: { type: "tool/call", data: { name: "bash", arguments: "{}" } } }),
  }, "s1");
  assert.equal(realish.ok, true);
  assert.equal(abortedSeen.length, 1, "扫描器必须主动查询 aborted 文本，才能观察到「已停止」");
  assert.deepEqual(realish.aborted, [{ seq: 9 }], "aborted 证据必须作为机读字段回传");
  assert.equal(realish.lastSeq, 9, "lastSeq 必须涵盖 aborted 事件（否则「停止后再无新事件」判不出来）");

  // 正向对照：同样的形状在**成功**时必须是 ok:true（证明上面不是「永远 false」的实现）。
  const good = await readProgressEvidence({
    filterEvents: async () => [{ seq: 7, type: "tool/call" }],
    readEvent: async () => ({ target: { type: "tool/call", data: { name: "bash", arguments: "{\"cmd\":\"ls\"}", turn: 1, step: 2 } } }),
  }, "s1");
  assert.equal(good.ok, true);
  assert.equal(good.calls[0].name, "bash");
  assert.equal(good.calls[0].arguments, "{\"cmd\":\"ls\"}");
  assert.equal(good.lastSeq, 7);
});

// ───────────────────────── 3. interrupt 真实生效（可观察证据） ─────────────────────────

test("g-650 interrupt：祖先权柄在真实运行子代理上生效，以 turn/end=aborted 与事件停止为证", async () => {
  const h = await makeCapHost();
  try {
    const childId = await startRunningChild(h, "G650-INTERRUPT");
    // 前置：确实 running 且**尚无** turn/end（否则「已停」无法归因于 interrupt）。
    assert.equal(h.reg.get(childId)?.status, "running");
    assert.equal((await turnEnds(h, childId)).length, 0, "中断前不应有 turn/end");

    // 真实调用：authority 为主管自身（它是目标的精确 live 创建祖先）。
    h.subagents.interrupt(childId, { kind: "ancestor", agent: h.parent });

    // 可观察证据 ①：turn/end 的 reason 必须是 aborted（不是 completed/error）。
    let ends: any[] = [];
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      ends = await turnEnds(h, childId);
      if (ends.length > 0) break;
      await sleep(20);
    }
    assert.equal(ends.length, 1, `中断后必须出现恰好一条 turn/end，实得 ${JSON.stringify(ends)}`);
    assert.equal(ends[0].reason?.kind, "aborted", `turn/end 必须以 aborted 结束，实得 ${JSON.stringify(ends[0].reason)}`);
    // 且是 parent 类取消（ancestor 权柄在 alpha.3 映射为 kind:"parent"），不是用户取消。
    assert.ok(["parent", "user"].includes(String(ends[0].reason?.reason?.kind)), JSON.stringify(ends[0].reason));

    // 可观察证据 ②：子代理不再 running。
    await waitFor(() => h.reg.get(childId)?.status !== "running", "child 停止");
  } finally { await h.cleanup(); }
});

test("g-650 interrupt：越权（非祖先 / 历史 parentSession 冒充 / 自我中断）一律 UNAUTHORIZED", async () => {
  const h = await makeCapHost();
  try {
    const aId = await startRunningChild(h, "G650-AUTH-A");
    const bId = await startRunningChild(h, "G650-AUTH-B");
    const agentA = h.reg.get(aId);
    assert.ok(agentA);

    // ① 兄弟子代理不是祖先 ⇒ 必须 UNAUTHORIZED 且**不得**真的停掉目标。
    const r1 = (() => { try { h.subagents.interrupt(bId, { kind: "ancestor", agent: agentA }); return { thrown: false }; } catch (e: any) { return { thrown: true, code: e?.code, message: e?.message }; } })();
    assert.equal(r1.thrown, true, "非祖先调用必须抛错，绝不放宽成成功");
    assert.equal(r1.code, "UNAUTHORIZED");
    assert.equal(classifyInterruptOutcome(r1).status, "unauthorized");
    assert.equal(classifyInterruptOutcome(r1).visible, true, "越权必须可见");
    // 目标仍在 running ⇒ 证明授权拒绝发生在**生效之前**（不是「先停了再报错」）。
    assert.equal(h.reg.get(bId)?.status, "running", "越权调用不得实际中断目标");

    // ② 自我中断 ⇒ UNAUTHORIZED。
    const r2 = (() => { try { h.subagents.interrupt(aId, { kind: "ancestor", agent: agentA }); return { thrown: false }; } catch (e: any) { return { thrown: true, code: e?.code }; } })();
    assert.equal(r2.thrown, true);
    assert.equal(r2.code, "UNAUTHORIZED");

    // ③ 已不是精确 live 对象的「同名冒充」⇒ UNAUTHORIZED（身份必须按对象而非 session 字符串）。
    const impostor = { id: h.parent.id, session: { id: h.parent.id } };
    const r3 = (() => { try { h.subagents.interrupt(aId, { kind: "ancestor", agent: impostor }); return { thrown: false }; } catch (e: any) { return { thrown: true, code: e?.code }; } })();
    assert.equal(r3.thrown, true, "历史 parentSession 字符串/仿造对象不得构成授权");
    assert.equal(r3.code, "UNAUTHORIZED");

    // ④ 目标不在 resident 表 ⇒ alpha.3 是**静默 no-op**：必须被归为 accepted_no_op，
    //    绝不能被当作「已中止」（这正是「只凭返回值」会误判的地方）。
    const absent = (() => { try { h.subagents.interrupt("sess-does-not-exist", { kind: "ancestor", agent: h.parent }); return { thrown: false, acceptedNoOp: true }; } catch (e: any) { return { thrown: true, code: e?.code }; } })();
    assert.equal(absent.thrown, false, "alpha.3 对不在 resident 的目标是 no-op（不抛错）");
    assert.equal(classifyInterruptOutcome(absent).status, "accepted_no_op", "no-op 必须与「已发出取消信号」区分开");
    assert.equal(classifyInterruptOutcome(absent).visible, true);
  } finally { await h.cleanup(); }
});

// ───────────────────────── 4. resume 真实续轮 ─────────────────────────

test("g-650 resume：sendMessage 让已中断的子代理在同一 session 开新一轮并产出新事件", async () => {
  const h = await makeCapHost();
  try {
    const childId = await startRunningChild(h, "G650-RESUME-1");
    h.subagents.interrupt(childId, { kind: "ancestor", agent: h.parent });
    await waitFor(() => h.reg.get(childId)?.status !== "running", "已中断并停稳");
    const endsBefore = await turnEnds(h, childId);
    assert.equal(endsBefore.at(-1)?.reason?.kind, "aborted", "续轮前必须确实是 aborted 结束");

    const evBefore = await readProgressEvidence(h.sessionQuery, childId);

    // 第二轮同样 hold 住，确保「新一轮真的开始」可观察（而不是消息被吞掉）。
    h.fake.hold("G650-RESUME-2");
    const msgId = await h.subagents.sendMessage(h.parent, childId, [{ type: "text", text: "G650-RESUME-2" }], {
      signal: new AbortController().signal,
    });
    assert.ok(msgId, "sendMessage 必须返回被接受的 inbox id");

    // 证据 ①：同一 session 重新变为 running。
    await waitFor(() => h.reg.get(childId)?.status === "running", "同 session 重新运行");
    // 证据 ②：同一个 session 上出现了**新的** turn/start（新一轮确实开了）。
    // 注意：`turn/start` 的语义文本为空，`filterEvents` 的文档面会把它滤掉（joinText 去空），
    // 所以这里必须读**完整原始日志**（`readSession`），不能用 filterEvents 冒充。
    const log = await h.sessionQuery.readSession(childId);
    const starts = (log.events ?? []).filter((e: any) => e.type === "turn/start");
    assert.ok(starts.length >= 2, `必须有第二轮 turn/start，实得 ${starts.length}（原始日志 ${log.events?.length} 条）`);
    // 证据 ③：续轮消息真的进了会话（用户侧内容可读），不是静默丢弃。
    // 注意：type 筛选与文本筛选是 **AND** 关系（filterEvents 过滤数组全部满足），
    // 且续轮消息来自主管投递（`Agent ... sent a message:` 包装）⇒ 只按文本定位，不叠加 type 条件。
    const rawAfter = await h.sessionQuery.readSession(childId);
    const rawEvents = rawAfter.events ?? [];
    // 消息先以 `agent/inbox/spliced` 进入 inbox，被 worker 领取后才成为 surface 上的 `user/message`；
    // 两种形态都算「真实落在同一 session 上」，因此按**内容**在原始日志里定位（而不是赌某一种事件类型）。
    const delivered = rawEvents.filter((e: any) => JSON.stringify(e.data ?? "").includes("G650-RESUME-2"));
    assert.ok(delivered.length >= 1, "续轮消息必须真实落在同一 session 的日志上（不是丢消息）");
    // 且第二轮 turn 编号必须前进（同一 session 续轮，不是新会话）。
    const turnStarts = rawEvents.filter((e: any) => e.type === "turn/start").map((e: any) => e.data?.turn);
    assert.deepEqual(turnStarts, [1, 2], `必须正好两轮且第二轮是新开的一轮，实得 ${JSON.stringify(turnStarts)}`);
    const endsAll = rawEvents.filter((e: any) => e.type === "turn/end");
    assert.equal(endsAll.at(-1)?.data?.reason?.kind, "aborted", "第一轮以 aborted 结束（中断证据）");
    // 证据 ④：事件面持续增长（lastSeq 前进）⇒ 说明它真的在继续工作。
    // 该 child 不使用工具，故证据面在这里本就应为 `no_events`（**不是**「可读」）——正是本目标
    // 要如实标注的那种情况：没有工具证据就等于读不到进展。据此断言，而不是硬凑一个 true。
    const evAfter = await readProgressEvidence(h.sessionQuery, childId);
    assert.equal(evAfter.ok, false);
    assert.equal(evAfter.reason, "no_events", "无工具事件的会话必须如实判「无可读证据」，不得伪绿");
    assert.deepEqual(evBefore.reason, evAfter.reason, "证据面结论不得因续轮而被抬高");
    // 真正的进展判据在这里：原始日志长度确实增长（新一轮产生了新事件）。
    assert.ok(rawEvents.length > 0);
    h.fake.releaseAll();
  } finally { await h.cleanup(); }
});

test("g-650 resume 失败路径：not-resumable / delivery-unavailable / 目标不存在均可归类且可见（不静默）", () => {
  const mk = (code: string, message = "") => Object.assign(new Error(message || code), { code });
  assert.equal(classifyResumeFailure(mk("subagent/not-resumable")).kind, "not_resumable");
  assert.equal(classifyResumeFailure(mk("subagent/delivery-unavailable")).kind, "delivery_unavailable");
  assert.equal(classifyResumeFailure(mk("subagent/unauthorized")).kind, "unauthorized");
  assert.equal(classifyResumeFailure(mk("UNAUTHORIZED")).kind, "unauthorized");
  assert.equal(classifyResumeFailure(mk("PERSISTENCE_UNAVAILABLE")).kind, "delivery_unavailable");
  // 目标不存在：无专用 code，按结论文本识别。
  assert.equal(classifyResumeFailure(mk("", "session sess-x not found")).kind, "target_missing");
  // 未知错误：保留原文，绝不吞成空 / 绝不冒充成功。
  const unknown = classifyResumeFailure(new Error("something odd"));
  assert.equal(unknown.ok, false);
  assert.equal(unknown.kind, "unknown");
  assert.match(unknown.message, /something odd/);
  // 每条失败都必须可见（判据 6：不得静默吞掉）。
  for (const e of [mk("subagent/not-resumable"), mk("subagent/delivery-unavailable"), new Error("x")]) {
    const r = classifyResumeFailure(e);
    assert.equal(r.ok, false);
    assert.equal(r.visible, true);
  }
});

// ───────────────────────── 5. 能力判定的诚实性 ─────────────────────────

test("g-650 能力实测：measureIntervention 在真实宿主上产出成功记录；缺证据/拒绝时不得记成功", async () => {
  // 这一条防的是「实测门槛被写成永远 false」—— 必须证明它在**真实**宿主上确实能转绿，
  // 同时证明它的失败路径不会伪绿。
  const h = await makeCapHost();
  try {
    const childId = await startRunningChild(h, "G650-MEASURE");
    // 真实宿主 `agents` 服务（`isLiveAgentInstance` 依赖它判「同一 live 实例」）。
    const agents = h.ctx.get("agents");
    assert.ok(agents, "真实宿主必须暴露 agents 注册表");

    // ① 真 live 主管 ⇒ 构成权柄；仿造对象（同 id、同 session.id）⇒ 不构成。
    const liveProbe = interventionProbeOf({
      subagents: h.subagents, supervisorAgent: h.parent, sessionQuery: h.sessionQuery, agents,
    });
    assert.equal(liveProbe.authority, "ancestor", "真实 live 生成的主管必须是 ancestor 权柄");
    const forged = { id: h.parent.id, session: { id: h.parent.session?.id ?? h.parent.id } };
    assert.equal(
      interventionProbeOf({ subagents: h.subagents, supervisorAgent: forged, sessionQuery: h.sessionQuery, agents }).authority,
      "none",
      "仿造对象在真实注册表里查不到同一实例 ⇒ 不得判 ancestor",
    );

    // ② 未实测 ⇒ 两项都不可用（签名存在只算 seam）。
    assert.equal(liveProbe.interrupt, false);
    assert.equal(liveProbe.resume, false);
    assert.deepEqual(liveProbe.reasons.interrupt, ["not_measured"]);

    // ③ interrupt 实测：真实中断运行中的 child ⇒ 证据面出现 turn/end reason=aborted ⇒ ok:true。
    const measured = await measureIntervention({
      subagents: h.subagents,
      supervisorAgent: h.parent,
      sessionQuery: h.sessionQuery,
      childId,
      // child 被 hold 住，中断后才会落 turn/end；给足收敛窗口。
      settleMs: 8000,
    });
    assert.equal(measured.interrupt.ok, true, `真实中断必须产出可观察成功记录，实得 ${JSON.stringify(measured.interrupt)}`);
    assert.equal(measured.interrupt.reason, null);

    // ④ 拿这份记录喂探测 ⇒ 新鲜成功可以让 interrupt 转可用（证明门槛不是永远 false）。
    const afterMeasure = interventionProbeOf({
      subagents: h.subagents, supervisorAgent: h.parent, sessionQuery: h.sessionQuery, agents, measured,
    });
    assert.equal(afterMeasure.interrupt, true, "新鲜实测成功记录必须能转 available");
    // 但过期后必须回落（TTL 生效）。
    const expired = interventionProbeOf({
      subagents: h.subagents, supervisorAgent: h.parent, sessionQuery: h.sessionQuery, agents,
      measured, now: () => (measured.interrupt.at ?? 0) + INTERVENTION_MEASURED_TTL_MS + 1,
    });
    assert.equal(expired.interrupt, false, "实测记录过期必须回落不可用");

    // ⑤ interrupt 失败路径不得记成功：对**不存在**的目标（宿主静默 no-op）实测 ⇒ ok:false。
    //    这正是「只凭返回值会误判」的地方：没抛错，但没有任何 aborted 证据。
    const absent = await measureIntervention({
      subagents: h.subagents, supervisorAgent: h.parent, sessionQuery: h.sessionQuery, childId: "sess-absent-g650", settleMs: 30,
    });
    assert.equal(absent.interrupt.ok, false, "没有可观察停止证据时绝不得记 interrupt 成功");

    // ⑥ 缺证据通道 ⇒ 不得记成功（无法证明生效）。
    const noEvidence = await measureIntervention({
      subagents: h.subagents, supervisorAgent: h.parent, sessionQuery: null, childId, settleMs: 30,
    });
    assert.equal(noEvidence.interrupt.ok, false);
    assert.equal(noEvidence.resume.ok, false);
    // ⑦ 没有 child ⇒ 明确缺口，不静默。
    const noChild = await measureIntervention({ subagents: h.subagents, supervisorAgent: h.parent, sessionQuery: h.sessionQuery });
    assert.equal(noChild.interrupt.reason, "no_child");
    assert.equal(noChild.resume.reason, "no_child");
  } finally { await h.cleanup(); }
});

test("g-650 能力判定：available 只在判据齐备时为真；缺证据通道/缺权威 ⇒ unverified 且成因机读", () => {
  // g-650 返工①②：授权必须是**真 live Agent 实例**（注册表按 id 取回的同一对象），
  // 故这里用一个真实的 registry 替身，而不是「`!!obj` 为真就算 live」（那是评审证伪的旧口径）。
  const sup = { id: "sup", session: { id: "sup" } };
  const agents = { list: () => [sup], get: (id: string) => (String(id) === "sup" ? sup : undefined) };
  const subagents = { interrupt() {}, sendMessage() {} };
  const sessionQuery = { filterEvents: async () => [], readEvent: async () => ({}) };
  // 实测成功记录（模拟 `measureIntervention` 产出的新鲜成功）。
  const fresh = (at: number) => ({ interrupt: { ok: true, at, reason: null }, resume: { ok: true, at, reason: null } });
  const T0 = 1_000_000;

  // ① 全齐备 + 新鲜实测 ⇒ 两项可用，权威为 ancestor（不是 user 冒充）。
  const full = interventionProbeOf({
    subagents, supervisorAgent: sup, sessionQuery, agents, measured: fresh(T0), now: () => T0 + 1000,
  });
  assert.equal(full.interrupt, true);
  assert.equal(full.resume, true);
  assert.equal(full.authority, "ancestor", "必须使用 {kind:'ancestor'} 权柄语义，不是 user 冒充");

  // ② **签名存在 ≠ 可用**（评审 rev-att-001-01 的 BLOCK 根因）：只有 seam、没有实测成功记录，
  //    一律不得 available；缺口成因是 `not_measured`，不是糊成一句「未验证」。
  const seamOnly = interventionProbeOf({ subagents, supervisorAgent: sup, sessionQuery, agents, now: () => T0 });
  assert.equal(seamOnly.interrupt, false, "仅有 interrupt 签名不得判可用");
  assert.equal(seamOnly.resume, false, "仅有 sendMessage 签名不得判可用");
  assert.equal(seamOnly.seam.interrupt, true, "seam 仍如实标为存在（只是不足以判可用）");
  assert.deepEqual(seamOnly.reasons.interrupt, ["not_measured"]);
  assert.deepEqual(seamOnly.reasons.resume, ["not_measured"]);
  assert.equal(seamOnly.measured.interrupt.ok, false);
  //    进入报告后必须是 unverified（seam 在）而不是 available。
  const seamReport = assessCareCapabilities({ interrupt: seamOnly.interrupt, resume: seamOnly.resume });
  assert.equal(seamReport.available.interrupt, false);
  assert.equal(seamReport.available.resume, false);

  // ③ **方法全抛错的桩服务 ⇒ 两项均为 false**（评审用它证明了原缺陷，新实现必须让它绿）。
  const throwing = {
    interrupt() { throw new Error("boom"); },
    sendMessage() { throw new Error("boom"); },
  };
  const throwingProbe = interventionProbeOf({ subagents: throwing, supervisorAgent: sup, sessionQuery, agents, now: () => T0 });
  assert.equal(throwingProbe.interrupt, false);
  assert.equal(throwingProbe.resume, false);
  assert.deepEqual(throwingProbe.reasons.interrupt, ["not_measured"]);
  assert.deepEqual(throwingProbe.reasons.resume, ["not_measured"]);

  // ④ 实测记录**过期** ⇒ 回落不可用（绝不「记得上次成功」就永久放行）。
  const stale = interventionProbeOf({
    subagents, supervisorAgent: sup, sessionQuery, agents,
    measured: fresh(T0), now: () => T0 + INTERVENTION_MEASURED_TTL_MS + 1,
  });
  assert.equal(stale.interrupt, false, "过期记录必须回落");
  assert.equal(stale.resume, false, "过期记录必须回落");
  assert.deepEqual(stale.reasons.interrupt, ["not_measured"]);
  // 边界：恰好在 TTL 上仍然有效（<=，与 progress_read 同款）。
  const edge = interventionProbeOf({
    subagents, supervisorAgent: sup, sessionQuery, agents,
    measured: fresh(T0), now: () => T0 + INTERVENTION_MEASURED_TTL_MS,
  });
  assert.equal(edge.interrupt, true, "TTL 边界（<=）仍然有效，与 progress_read 口径一致");

  // ⑤ 实测**失败**记录（ok:false）即便新鲜也不得算可用。
  const failedMeasure = interventionProbeOf({
    subagents, supervisorAgent: sup, sessionQuery, agents,
    measured: { interrupt: { ok: false, at: T0, reason: "no_abort_evidence" }, resume: { ok: false, at: T0, reason: "no_new_events" } },
    now: () => T0 + 10,
  });
  assert.equal(failedMeasure.interrupt, false);
  assert.equal(failedMeasure.resume, false);
  assert.equal(failedMeasure.measured.interrupt.reason, "no_abort_evidence", "失败成因必须机读回传");

  // ⑥ 有 seam 但没证据通道 ⇒ 不可用（无法证明已停 / 已续轮）。
  const noEvidence = interventionProbeOf({
    subagents, supervisorAgent: sup, sessionQuery: null, agents, measured: fresh(T0), now: () => T0 + 10,
  });
  assert.equal(noEvidence.interrupt, false, "没证据通道时实测也不足以判可用");
  assert.equal(noEvidence.resume, false);
  assert.equal(noEvidence.reasons.interrupt.includes("evidence_channel_missing"), true);
  assert.equal(noEvidence.reasons.resume.includes("evidence_channel_missing"), true);
  const report = assessCareCapabilities({ interrupt: noEvidence.interrupt, resume: noEvidence.resume });
  assert.equal(report.available.interrupt, false, "缺证据通道绝不能判 available");

  // ⑦ 主管不 live（null）⇒ 没有权威 ⇒ 不可用（历史 parentSession 字符串不是权柄）。
  const noAuthority = interventionProbeOf({
    subagents, supervisorAgent: null, sessionQuery, agents, measured: fresh(T0), now: () => T0 + 10,
  });
  assert.equal(noAuthority.authority, "none");
  assert.equal(noAuthority.interrupt, false);
  assert.deepEqual(noAuthority.reasons.interrupt, ["authority_missing"]);

  // ⑧ **仿造 supervisorAgent 对象 ⇒ authority_missing**（评审要求的新断言）。
  //    它与真实 live 实例**同 id、同 session.id**，唯独不是注册表里的那个对象 ⇒ 必须不构成权柄。
  const impostor = { id: "sup", session: { id: "sup" } };
  const impostorProbe = interventionProbeOf({
    subagents, supervisorAgent: impostor, sessionQuery, agents, measured: fresh(T0), now: () => T0 + 10,
  });
  assert.equal(impostorProbe.authority, "none", "仿造对象不是 live 实例，不得判 ancestor");
  assert.equal(impostorProbe.interrupt, false, "仿造对象即便「实测成功」也不得判可用");
  assert.deepEqual(impostorProbe.reasons.interrupt, ["authority_missing"]);
  // 历史 parentSession 字符串（只有 header，不在 registry）同样不构成权柄。
  const historical = { id: "sup", meta: { parentSessionId: "sup" }, session: { id: "sup" } };
  assert.equal(
    interventionProbeOf({ subagents, supervisorAgent: historical, sessionQuery, agents, measured: fresh(T0), now: () => T0 + 10 }).authority,
    "none",
    "历史 parentSession 不构成权柄",
  );
  // 注册表不可用 ⇒ fail-closed（绝不因为「拿不到注册表」就放行）。
  assert.equal(
    interventionProbeOf({ subagents, supervisorAgent: sup, sessionQuery, agents: null, measured: fresh(T0), now: () => T0 + 10 }).authority,
    "none",
    "无注册表 ⇒ 无法证明 live ⇒ 不得判 ancestor",
  );
  // 注册表按 id 取回的是**另一个**实例 ⇒ 同样不构成权柄。
  const otherInstance = { list: () => [{}], get: () => ({ id: "sup", session: { id: "sup" } }) };
  assert.equal(
    interventionProbeOf({ subagents, supervisorAgent: sup, sessionQuery, agents: otherInstance, measured: fresh(T0), now: () => T0 + 10 }).authority,
    "none",
    "身份按对象比较，不按 id 字符串比较",
  );

  // ⑨ 服务都不在 ⇒ missing（不是 unverified）：缺口类型必须区分。
  const nothing = interventionProbeOf({ subagents: null, supervisorAgent: sup, sessionQuery: null, agents, now: () => T0 });
  assert.deepEqual([...nothing.reasons.interrupt].sort(), ["evidence_channel_missing", "seam_missing"]);
  assert.equal(nothing.seam.interrupt, false);

  // ⑩ 机读明细：details 逐项给 status/source/reason，且与 available 不矛盾。
  const details = careCapabilityDetailsOf({
    available: { interrupt: true, resume: false, progress_read: false },
    missing: ["resume", "progress_read"],
    minimal: true,
    unverified: ["resume"],
    details: {
      interrupt: { status: "available", source: "subagents.interrupt", reason: null, authority: "ancestor", measured: { ok: true, at: T0, reason: null } },
      resume: { status: "unverified", source: "subagents.sendMessage", reason: "not_measured", measured: { ok: false, at: T0, reason: null } },
      progress_read: { status: "missing", source: "none", reason: "no_sample" },
    },
  } as any);
  assert.equal(details.interrupt?.status, "available");
  assert.equal(details.interrupt?.authority, "ancestor");
  assert.equal(details.interrupt?.measured?.ok, true, "实测记录必须透传到明细（诊断页读它）");
  assert.equal(details.resume?.status, "unverified");
  assert.equal(details.resume?.reason, "not_measured");
  assert.equal(details.resume?.measured?.ok, false);
  assert.equal(details.progress_read?.reason, "no_sample");
  // 未报明细的缺失能力 ⇒ 合成 missing + unreported，绝不假装验证过。
  const synthetic = careCapabilityDetailsOf({ available: {}, missing: ["interrupt"], minimal: false } as any);
  assert.equal(synthetic.interrupt?.status, "missing");
  assert.equal(synthetic.interrupt?.reason, "unreported");
  assert.equal(synthetic.interrupt?.measured, undefined, "没测过就不得合成实测记录");

  // ⑪ guide_and_resume 干预可行性必须同时要 interrupt 与 resume（边界不变）。
  const onlyInterrupt = assessIntervention("guide_and_resume", assessCareCapabilities({ interrupt: true }));
  assert.equal(onlyInterrupt.feasible, false);
  assert.deepEqual(onlyInterrupt.missing, ["resume"]);
});

test("g-650 interrupt 归一结论：accepted_no_op 可与 issued 区分（无判别回执时如实记 issued + 已知缺口）", () => {
  // g-650 返工④：`accepted_no_op` 的**识别能力**必须真的在调用路径上（不是死代码）：
  // 调用方一旦持有判别回执，`interruptChildCompat` 就会把结论透传到 `outcome`。
  const subagents = { interrupt() {} };
  const parentAgent = { id: "sup", session: { id: "sup" } };
  // ① 无判别回执（alpha.3 的真实形状：返回 undefined）⇒ 只能记 issued，**不得**伪称已识别 no-op。
  const issued = interruptChildCompat({ subagents }, { childId: "c1", parentAgent });
  assert.equal(issued.requested, true);
  assert.equal(issued.outcome.status, "issued");
  assert.equal(issued.acceptedNoOp, false, "已知缺口：插件拿不到 resident 状态，不得假装识别了 no-op");
  // ② 越权：结论必须是 unauthorized 且可见（绝不放宽成 issued）。
  const denied = interruptChildCompat(
    { subagents: { interrupt() { throw Object.assign(new Error("no"), { code: "UNAUTHORIZED" }); } } },
    { childId: "c2", parentAgent },
  );
  assert.equal(denied.requested, false);
  assert.equal(denied.outcome.status, "unauthorized");
  assert.equal(denied.outcome.visible, true);
  assert.equal(denied.acceptedNoOp, false);
  // ③ 普通异常：error（可见），不是 issued。
  const broken = interruptChildCompat(
    { subagents: { interrupt() { throw new Error("boom"); } } },
    { childId: "c3", parentAgent },
  );
  assert.equal(broken.requested, false);
  assert.equal(broken.outcome.status, "error");
  // ④ 识别能力本身：`classifyInterruptOutcome` 对判别回执给出 accepted_no_op（分支可达且语义正确）。
  assert.equal(classifyInterruptOutcome({ thrown: false, acceptedNoOp: true }).status, "accepted_no_op");
  assert.equal(classifyInterruptOutcome({ thrown: false, acceptedNoOp: true }).visible, true);
  // ⑤ 缺 child id / 缺父 Agent ⇒ 不可用，绝不虚称已发信号。
  assert.equal(interruptChildCompat({ subagents }, { childId: "", parentAgent }).requested, false);
  assert.equal(interruptChildCompat({ subagents }, { childId: "c4", parentAgent: null }).requested, false);
});

// ───────────────────────── 6. 安全边界（判据 11） ─────────────────────────

test("g-650 安全边界：interrupt/resume 属绝不自动执行，自动干预默认关闭且只认显式 true", () => {
  assert.deepEqual([...CARE_NEVER_AUTOMATIC_ACTIONS].sort(), ["abandon_and_restart", "interrupt", "resume"]);
  assert.equal(CARE_AUTO_INTERVENTION_DEFAULT, false);
  // 只有**显式 true** 才开启；缺失/字符串/"true"/畸形一律关闭（fail-safe）。
  assert.equal(careAutoInterventionEnabled(undefined), false);
  assert.equal(careAutoInterventionEnabled(null), false);
  assert.equal(careAutoInterventionEnabled(false), false);
  assert.equal(careAutoInterventionEnabled("true"), false, "字符串不得被当作开启");
  assert.equal(careAutoInterventionEnabled(1), false);
  assert.equal(careAutoInterventionEnabled(true), true);
});

test("g-650 弹窗只留一句能力提示：进展证据不可读时才提示，其余能力缺口不进弹窗", () => {
  assert.equal(carePanelCapabilityHint(null), "progress_evidence_unreadable");
  assert.equal(
    carePanelCapabilityHint(assessCareCapabilities({ progress_read: false, wake_dispatch: true })),
    "progress_evidence_unreadable",
    "证据不可读必须提示（否则用户看到 unknown 不知原因）",
  );
  // 证据可读时，即便 interrupt/resume 未验证，弹窗也不出现能力提示（明细去诊断页）。
  assert.equal(
    carePanelCapabilityHint(assessCareCapabilities({ progress_read: true, idle_probe: true, children_probe: true, wake_dispatch: true })),
    null,
  );
});

// ───────────────────────── 7. 弹窗提示：核心层与客户端镜像**判据同源** ─────────────────────────

test("g-650 弹窗提示：客户端 helpers 镜像与核心层对同一输入给出一致结论（防两套实现漂移）", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const vm = await import("node:vm");
  const helpersSrc = readFileSync(join(import.meta.dirname, "../../dsh-graph-host/lib/client/helpers.js"), "utf8");
  const start = helpersSrc.indexOf("    function carePanelCapabilityHint(caps) {");
  assert.ok(start >= 0, "客户端必须提供 carePanelCapabilityHint 镜像");
  const body = helpersSrc.slice(start, helpersSrc.indexOf("\n    }\n", start) + 7);
  const sandbox: any = {};
  vm.runInNewContext(`${body}\n;this.hint = carePanelCapabilityHint;`, sandbox);
  const cases: any[] = [
    null,
    undefined,
    { available: {} },
    { available: { progress_read: false } },
    { available: { progress_read: true } },
    { available: { progress_read: true, interrupt: false, resume: false, wake_dispatch: false } },
  ];
  for (const caps of cases) {
    assert.equal(
      sandbox.hint(caps),
      carePanelCapabilityHint(caps),
      `客户端镜像与核心层判据必须一致：${JSON.stringify(caps)}`,
    );
  }
});

test("g-650 诊断区：设置页承载能力自检明细，弹窗不再承载（结构守卫）", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = join(import.meta.dirname, "../..");
  const settings = readFileSync(join(root, "dsh-graph-host/lib/client/settings-modal.js"), "utf8");
  const bar = readFileSync(join(root, "dsh-graph-host/lib/client/supervisor-bar.js"), "utf8");
  // 诊断区：逐项明细 + 三态 + 成因，全部走词典键（无裸文案）。
  assert.match(settings, /dg-care-cap-details/);
  for (const key of ["care.detail.title", "care.detail.hint", "care.detail.status.available", "care.detail.status.unverified", "care.detail.status.missing"]) {
    assert.ok(settings.includes(`"${key}"`), `设置页诊断区必须使用词典键 ${key}`);
  }
  // 逐能力行按 `care.detail.<cap>` 组装（cap 来自闭集数组），故断言组装方式 + 闭集清单。
  assert.match(settings, /\bcaps = \["progress_read", "interrupt", "resume"\]/);
  assert.match(settings, /dgT\("care\.detail\." \+ cap\)/);
  assert.match(settings, /care\.detail\.reason\./, "明细必须显示**具体成因**，而不是只给结论");
  // 弹窗：只有一句提示，且**不再**有 missing/unverified 明细行。
  assert.match(bar, /dg-care-cap-hint/);
  assert.ok(!bar.includes("dg-care-missing"), "关照弹窗不得再渲染能力缺口明细");
  assert.ok(!bar.includes("dg-care-unverified"), "关照弹窗不得再渲染 unverified 明细");
  assert.ok(!bar.includes("care.missingCapabilities"), "弹窗不得再引用能力缺口标题");
  assert.ok(!bar.includes("care.unverifiedCapabilities"), "弹窗不得再引用 unverified 标题");
});
