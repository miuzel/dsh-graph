/**
 * g-670：同进程自启内嵌 Web（`started pid=<self>`）的共享权威接入 stdio MCP 纸条工具面。
 *
 * 覆盖：
 *  ① 真实 stdio MCP 子进程（默认写模式、未传 `--no-web`、自启内嵌 Web）：
 *     `tools/list` 含 `graph_pending_requests` + `graph_request_action`（44 = 11 + 31 + 2）；
 *     内嵌 Web 写纸条 → stdio claim → ack，文件 `todo → doing → done`，
 *     `events.jsonl` 出现 `request.claimed` / `request.acked`；
 *     事件与响应身份沿用 `HTTP_MCP_CONSUMER`（`mcp:local-service` / `unknown` / `false` /
 *     `trusted-local-bearer`），绝不伪造已验证主管会话。
 *  ② 复用他人进程 Web（`reused pid=<other>`）或 `--no-web`：fail-closed ——
 *     纸条工具不注册（42 工具），直接调用返回 `E_FORBIDDEN` / `request_authority_unavailable` + 引导；
 *     **不得**凭 `webHandle` 存在误判共享权威。
 *  ③ `--read-only`：共享权威成立时只读面 12 工具（11 + `graph_pending_requests`），
 *     不注册写类 `graph_request_action`（-32601）；`--no-web` 时仍为 11 只读工具。
 *  ④ 验签边界不变：外部存活权威签发的纸条记 `skipped_live_foreign_authority` 不可 claim；
 *     已停权威签发的纸条记 `invalidated_by_restart` 不可 claim，且不移动原件。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { init, writeProjectConfig } from "../ops.ts";
import { RequestAuthority, requestRootFingerprint } from "../requests.ts";
import { REQUEST_TOOL_NAMES, REQUEST_READONLY_TOOL_NAMES, REQUEST_WRITE_TOOL_NAMES } from "../service/request-tools.ts";
import { READ_ONLY_COMMAND_NAMES } from "../service/queries.ts";
import { WRITE_MODE_COMMAND_NAMES } from "../service/write-commands.ts";
import { makeRepoTmpSandbox } from "./_clean-sandbox.ts";

const repoRoot = join(import.meta.dirname, "../..");
const SRC_BIN = join(repoRoot, "bin", "goal-graph.mjs");
/** 无共享权威时的 stdio 写模式工具数（11 只读 + 31 写）；共享权威成立时另加 2 个纸条工具。 */
const BASE_TOOL_COUNT = READ_ONLY_COMMAND_NAMES.length + WRITE_MODE_COMMAND_NAMES.length;

interface StdioClient {
  child: ChildProcessWithoutNullStreams;
  request(msg: { id: number; method: string; params?: unknown }, timeoutMs?: number): Promise<any>;
  waitStderr(pattern: RegExp, timeoutMs?: number): Promise<string>;
  stderrText(): string;
  rawStdout(): string;
  closeAndWait(timeoutMs?: number): Promise<number | null>;
}

function spawnMcp(args: string[], cwd: string): StdioClient {
  const child = spawn(process.execPath, [SRC_BIN, "mcp", ...args], { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let rawStdout = "";
  let stdoutBuf = "";
  let stderr = "";
  const lines: string[] = [];
  const lineWaiters: Array<(line: string) => void> = [];

  child.stdout.on("data", (chunk: Buffer) => {
    const s = chunk.toString("utf8");
    rawStdout += s;
    stdoutBuf += s;
    for (;;) {
      const nl = stdoutBuf.indexOf("\n");
      if (nl < 0) break;
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (line === "") continue;
      const waiter = lineWaiters.shift();
      if (waiter) waiter(line);
      else lines.push(line);
    }
  });
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  child.once("exit", (code) => {
    while (lineWaiters.length > 0) {
      lineWaiters.shift()!(JSON.stringify({ __exited: code, stderr }));
    }
  });

  const nextLine = (timeoutMs: number): Promise<string> => {
    if (lines.length > 0) return Promise.resolve(lines.shift()!);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = lineWaiters.indexOf(onLine);
        if (idx >= 0) lineWaiters.splice(idx, 1);
        reject(new Error(`等待 stdio MCP 响应超时；stderr=${stderr}`));
      }, timeoutMs);
      const onLine = (line: string) => { clearTimeout(timer); resolve(line); };
      lineWaiters.push(onLine);
    });
  };

  return {
    child,
    async request(msg, timeoutMs = 15_000) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
      const parsed = JSON.parse(await nextLine(timeoutMs));
      if (parsed && parsed.__exited !== undefined) throw new Error(`子进程已退出：${parsed.stderr}`);
      return parsed;
    },
    stderrText: () => stderr,
    rawStdout: () => rawStdout,
    waitStderr(pattern, timeoutMs = 20_000) {
      if (pattern.test(stderr)) return Promise.resolve(stderr);
      return new Promise((resolve, reject) => {
        const started = Date.now();
        const tick = () => {
          if (pattern.test(stderr)) return resolve(stderr);
          if (Date.now() - started > timeoutMs) return reject(new Error(`等待 stderr 匹配 ${pattern} 超时；实际=${stderr}`));
          setTimeout(tick, 50);
        };
        tick();
      });
    },
    closeAndWait(timeoutMs = 15_000) {
      return new Promise((resolve, reject) => {
        if (child.exitCode !== null) return resolve(child.exitCode);
        const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("子进程退出超时")); }, timeoutMs);
        child.once("exit", (code) => { clearTimeout(timer); resolve(code); });
        child.stdin.end();
      });
    },
  };
}

function makeBoard(tag: string) {
  const root = makeRepoTmpSandbox(tag).dir;
  const projectDir = join(root, "project");
  const graphRoot = join(projectDir, ".dsh-graph");
  const stateBase = join(root, "state");
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(stateBase, { recursive: true });
  init(graphRoot, { project: tag, owner: "human:fixture" });
  // g-723 起纸条默认关闭；本套件验证 stdio 共享权威纸条工具面，显式开启。
  writeProjectConfig(graphRoot, { modules: { request_notes: true } }, "human:fixture");
  return { root, projectDir, graphRoot, stateBase, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function parseEvents(graphRoot: string): any[] {
  return readFileSync(join(graphRoot, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function toolPayload(resp: any): any {
  return JSON.parse(resp.result.content[0].text);
}

async function loginAndFingerprint(origin: string, tokenPath: string) {
  const host = new URL(origin).host;
  const humanToken = readFileSync(join(join(tokenPath, ".."), "web-login", "token"), "utf8").trim();
  const login = await fetch(`${origin}/api/session`, {
    method: "POST", headers: { host, origin, "content-type": "application/json" },
    body: JSON.stringify({ token: humanToken }),
  });
  assert.equal(login.status, 200, "人工登录必须成功");
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const diag = await fetch(`${origin}/api/dsh-graph/requests`, { headers: { host, origin, cookie } });
  const body: any = await diag.json();
  assert.equal(diag.status, 200, JSON.stringify(body));
  return { host, cookie, fp: String(body.rootFingerprint) };
}

function createNoteViaForeignAuthority(graphRoot: string, fp: string, reason: string) {
  const authority = new RequestAuthority(graphRoot, "serve");
  const created = authority.createRequest(
    {
      source: { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" },
      target: { goal: "g-670", action: "note", payload: {} },
      reason,
    },
    fp,
  );
  return { authority, created };
}

// ─────────────────────────────────────────────────────────────────────────────
// ① 同进程自启内嵌 Web：纸条工具真实可用 + claim→ack 端到端 + 身份诚实
// ─────────────────────────────────────────────────────────────────────────────

test("g-670 ① 真实 stdio 子进程自启内嵌 Web：44 工具含纸条工具，claim→ack 文件流转 + 事件身份诚实", async () => {
  const b = makeBoard("g670-stdio-e2e");
  const proc = spawnMcp(["--state-dir", b.stateBase], b.projectDir);
  try {
    const err = await proc.waitStderr(/\[goal-graph mcp\] web=(http:\/\/127\.0\.0\.1:(\d+)\/).*\(started pid=(\d+)\)/);
    const origin = /web=(http:\/\/127\.0\.0\.1:\d+)\//.exec(err)![1].replace(/\/$/, "");
    const webPid = Number(/started pid=(\d+)/.exec(err)![1]);
    assert.equal(webPid, proc.child.pid, "必须是本进程自启内嵌 Web（started pid=<self>）");
    const tokenPath = /tokenPath=(\S+)/.exec(err)![1];
    const mcpToken = readFileSync(tokenPath, "utf8").trim();
    assert.ok(!err.includes(mcpToken), "stderr 不得泄露 token 明文");

    const { host, cookie, fp } = await loginAndFingerprint(origin, tokenPath);
    assert.match(fp, /^[a-f0-9]{16}$/);

    // tools/list：写模式共享权威 ⇒ 11 只读 + 31 写 + 2 纸条工具 = 44。
    await proc.request({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    const list = await proc.request({ id: 2, method: "tools/list" });
    const names: string[] = list.result.tools.map((t: any) => t.name);
    assert.equal(names.length, BASE_TOOL_COUNT + REQUEST_TOOL_NAMES.length, `stdio 自启共享权威写模式工具数应为 ${BASE_TOOL_COUNT + 2}`);
    for (const name of REQUEST_TOOL_NAMES) assert.ok(names.includes(name), `tools/list 必须含纸条工具：${name}`);

    const initResp = await proc.request({ id: 3, method: "initialize", params: {} });
    assert.match(String(initResp.result.instructions), /纸条通道/);
    assert.ok(String(initResp.result.instructions).includes(fp), "initialize instructions 必须暴露固化指纹");

    // 看板（内嵌 Web 权威）写纸条 ⇒ todo/ 落盘。
    const post = await fetch(`${origin}/api/dsh-graph/requests`, {
      method: "POST", headers: { host, origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ action: "note", goal: null, reason: "g-670 stdio 端到端", expected_root_fingerprint: fp }),
    });
    const postBody: any = await post.json();
    assert.equal(post.status, 200, JSON.stringify(postBody));
    const id = String(postBody.request.id);
    assert.ok(existsSync(join(b.graphRoot, "requests", "todo", `${id}.md`)), "纸条必须由内嵌 Web 权威落盘 todo/");

    // stdio：pending → claim → ack。
    const pending = await proc.request({
      id: 4, method: "tools/call",
      params: { name: "graph_pending_requests", arguments: { expected_root_fp: fp } },
    });
    assert.equal(pending.result.isError, false, JSON.stringify(pending));
    const pendingPayload = toolPayload(pending);
    assert.ok(pendingPayload.pending.some((p: any) => p.id === id), "stdio pending 必须看到本权威签发的纸条");
    assert.equal(pendingPayload.session_id, "unknown");
    assert.equal(pendingPayload.verified, false);
    assert.equal(pendingPayload.consumer_auth_basis, "trusted-local-bearer");

    const claimed = await proc.request({
      id: 5, method: "tools/call",
      params: { name: "graph_request_action", arguments: { op: "claim", id, expected_root_fp: fp } },
    });
    assert.equal(claimed.result.isError, false, JSON.stringify(claimed));
    assert.equal(toolPayload(claimed).claimed, true);
    assert.equal(existsSync(join(b.graphRoot, "requests", "todo", `${id}.md`)), false, "claim 后 todo 原件必须移走");
    assert.ok(existsSync(join(b.graphRoot, "requests", "doing", `${id}.md`)), "claim 后必须位于 doing/");

    const acked = await proc.request({
      id: 6, method: "tools/call",
      params: { name: "graph_request_action", arguments: { op: "ack", id, verdict: "accepted", note: "已评估", expected_root_fp: fp } },
    });
    assert.equal(acked.result.isError, false, JSON.stringify(acked));
    assert.equal(toolPayload(acked).acked, true);
    assert.equal(existsSync(join(b.graphRoot, "requests", "doing", `${id}.md`)), false, "ack 后 doing 原件必须移走");
    assert.ok(existsSync(join(b.graphRoot, "requests", "done", `${id}.md`)), "ack 后必须位于 done/");

    const events = parseEvents(b.graphRoot);
    const claimedEvent = events.find((e) => e.event === "request.claimed" && e.details?.request_id === id);
    const ackedEvent = events.find((e) => e.event === "request.acked" && e.details?.request_id === id);
    assert.ok(claimedEvent, "events.jsonl 必须出现 request.claimed");
    assert.ok(ackedEvent, "events.jsonl 必须出现 request.acked");
    assert.equal(claimedEvent.actor, "mcp:local-service", "claim 事件 actor 必须为 mcp:local-service");
    assert.equal(ackedEvent.actor, "mcp:local-service", "ack 事件 actor 必须为 mcp:local-service");
    assert.equal(claimedEvent.details.claimed_by_actor, "mcp:local-service");
    assert.equal(claimedEvent.details.claimed_by_session, "unknown");
    assert.equal(claimedEvent.details.verified, false);
    assert.equal(claimedEvent.details.auth_basis, "trusted-local-bearer");
    assert.equal(ackedEvent.details.acked_by_actor, "mcp:local-service");
    assert.equal(ackedEvent.details.acked_by_session, "unknown");
    assert.equal(ackedEvent.details.verified, false);
    assert.equal(ackedEvent.details.auth_basis, "trusted-local-bearer");
    assert.equal(proc.rawStdout().trim().split("\n").every((l) => {
      try { return JSON.parse(l).jsonrpc === "2.0"; } catch { return false; }
    }), true, "stdout 每行必须是合法 JSON-RPC");
  } finally {
    await proc.closeAndWait().catch(() => {});
    b.cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ② 复用他人进程 Web / --no-web：维持 fail-closed
// ─────────────────────────────────────────────────────────────────────────────

test("g-670 ② reused pid=<other> 与 --no-web 均 fail-closed：42 工具、纸条工具不注册、调用返 request_authority_unavailable", async () => {
  const b = makeBoard("g670-stdio-negative");
  const fp = requestRootFingerprint(b.graphRoot);
  const procA = spawnMcp(["--state-dir", b.stateBase], b.projectDir);
  let procB: StdioClient | null = null;
  let procC: StdioClient | null = null;
  try {
    await procA.waitStderr(/\[goal-graph mcp\] web=http:\/\/127\.0\.0\.1:\d+\/.*\(started pid=\d+\)/);
    const listA = await procA.request({ id: 1, method: "tools/list" });
    const namesA: string[] = listA.result.tools.map((t: any) => t.name);
    assert.equal(namesA.length, BASE_TOOL_COUNT + 2, "自启方（对照）写模式应为 44 工具");
    for (const name of REQUEST_TOOL_NAMES) assert.ok(namesA.includes(name), `自启方应含：${name}`);

    // 同工作区第二个 stdio 进程复用他人进程的 Web ⇒ 本进程无共享权威。
    procB = spawnMcp(["--state-dir", b.stateBase], b.projectDir);
    const errB = await procB.waitStderr(/\[goal-graph mcp\] web=http:\/\/127\.0\.0\.1:\d+\/.*\(reused pid=(\d+)\)/);
    const reusedPid = Number(/reused pid=(\d+)/.exec(errB)![1]);
    assert.equal(reusedPid, procA.child.pid, "复用方必须指向原进程 pid");
    assert.notEqual(reusedPid, procB.child.pid);

    const listB = await procB.request({ id: 1, method: "tools/list" });
    const namesB: string[] = listB.result.tools.map((t: any) => t.name);
    assert.equal(namesB.length, BASE_TOOL_COUNT, `reused 形态不得因 webHandle 存在而注册纸条工具（应为 ${BASE_TOOL_COUNT}）`);
    for (const name of REQUEST_TOOL_NAMES) assert.equal(namesB.includes(name), false, `reused 不得注册：${name}`);

    for (const [id, name, args] of [
      [2, "graph_pending_requests", { expected_root_fp: fp }],
      [3, "graph_request_action", { op: "claim", id: "202601010000.0123456789abcdef", expected_root_fp: fp }],
    ] as const) {
      const resp = await procB.request({ id, method: "tools/call", params: { name, arguments: args } });
      assert.equal(resp.error, undefined, `${name}：不得退化为 -32601 泛化拒绝`);
      assert.equal(resp.result?.isError, true, `${name}：reused 下必须 isError`);
      const payload = toolPayload(resp);
      assert.equal(payload.code, "E_FORBIDDEN", `${name}：实际 ${JSON.stringify(payload)}`);
      assert.equal(payload.reason, "request_authority_unavailable");
      assert.match(payload.message, /goal-graph serve --allow-write/);
    }
    const codeB = await procB.closeAndWait();
    assert.equal(codeB, 0);
    procB = null;

    // --no-web：无内嵌 Web、无共享权威，同样 fail-closed。
    procC = spawnMcp(["--root", b.graphRoot, "--no-web"], b.projectDir);
    const listC = await procC.request({ id: 1, method: "tools/list" });
    const namesC: string[] = listC.result.tools.map((t: any) => t.name);
    assert.equal(namesC.length, BASE_TOOL_COUNT, `--no-web 写模式应保持 ${BASE_TOOL_COUNT} 工具`);
    for (const name of REQUEST_TOOL_NAMES) assert.equal(namesC.includes(name), false, `--no-web 不得注册：${name}`);
    const callC = await procC.request({
      id: 2, method: "tools/call",
      params: { name: "graph_pending_requests", arguments: { expected_root_fp: fp } },
    });
    assert.equal(callC.result?.isError, true);
    const payloadC = toolPayload(callC);
    assert.equal(payloadC.code, "E_FORBIDDEN");
    assert.equal(payloadC.reason, "request_authority_unavailable");
    assert.match(payloadC.message, /goal-graph serve --allow-write/);
    const codeC = await procC.closeAndWait();
    assert.equal(codeC, 0);
    procC = null;
  } finally {
    await procB?.closeAndWait().catch(() => {});
    await procC?.closeAndWait().catch(() => {});
    await procA.closeAndWait().catch(() => {});
    b.cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ③ --read-only：共享权威形态只注册只读纸条工具，写类纸条工具不注册
// ─────────────────────────────────────────────────────────────────────────────

test("g-670 ③ --read-only：自启共享权威 ⇒ 12 工具仅含 graph_pending_requests、无 graph_request_action；--no-web ⇒ 11 工具", async () => {
  const b = makeBoard("g670-stdio-readonly");
  const fp = requestRootFingerprint(b.graphRoot);
  const procShared = spawnMcp(["--read-only", "--state-dir", b.stateBase], b.projectDir);
  let procNoWeb: StdioClient | null = null;
  try {
    const err = await procShared.waitStderr(/\[goal-graph mcp\] web=http:\/\/127\.0\.0\.1:\d+\/.*\(started pid=\d+\)/);
    assert.match(err, /mode=read-only/, "必须以 --read-only 只读模式启动");
    const list = await procShared.request({ id: 1, method: "tools/list" });
    const names: string[] = list.result.tools.map((t: any) => t.name);
    assert.equal(names.length, READ_ONLY_COMMAND_NAMES.length + REQUEST_READONLY_TOOL_NAMES.length, "共享权威只读面应为 12（11 + 1）");
    for (const name of REQUEST_READONLY_TOOL_NAMES) assert.ok(names.includes(name), `只读面应含只读纸条工具：${name}`);
    for (const name of REQUEST_WRITE_TOOL_NAMES) assert.equal(names.includes(name), false, `--read-only 不得注册写纸条工具：${name}`);

    // 只读列表可用；写工具未注册（-32601 / E_UNKNOWN_COMMAND）。
    const pending = await procShared.request({
      id: 2, method: "tools/call",
      params: { name: "graph_pending_requests", arguments: { expected_root_fp: fp } },
    });
    assert.equal(pending.result.isError, false, JSON.stringify(pending));
    assert.equal(toolPayload(pending).ok, true);
    const denied = await procShared.request({
      id: 3, method: "tools/call",
      params: { name: "graph_request_action", arguments: { op: "claim", id: "202601010000.0123456789abcdef", expected_root_fp: fp } },
    });
    assert.equal(denied.error?.code, -32601, "--read-only 下写纸条工具必须未注册");
    assert.equal(denied.error?.data?.code, "E_UNKNOWN_COMMAND");
    assert.equal(await procShared.closeAndWait(), 0);

    procNoWeb = spawnMcp(["--read-only", "--no-web", "--root", b.graphRoot], b.projectDir);
    const listNoWeb = await procNoWeb.request({ id: 1, method: "tools/list" });
    const namesNoWeb: string[] = listNoWeb.result.tools.map((t: any) => t.name);
    assert.deepEqual(namesNoWeb, [...READ_ONLY_COMMAND_NAMES], "--read-only --no-web 必须恰为 11 个只读看板工具");
    const callNoWeb = await procNoWeb.request({
      id: 2, method: "tools/call",
      params: { name: "graph_pending_requests", arguments: { expected_root_fp: fp } },
    });
    assert.equal(callNoWeb.result?.isError, true);
    assert.equal(toolPayload(callNoWeb).reason, "request_authority_unavailable");
    assert.equal(await procNoWeb.closeAndWait(), 0);
    procNoWeb = null;
  } finally {
    await procShared.closeAndWait().catch(() => {});
    await procNoWeb?.closeAndWait().catch(() => {});
    b.cleanup();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ④ 验签边界不变：foreign live / invalidated_by_restart 拒绝语义不放宽
// ─────────────────────────────────────────────────────────────────────────────

test("g-670 ④ 外部存活权威纸条 skipped_live_foreign_authority；已停权威纸条 invalidated_by_restart（经 stdio 仍拒绝）", async () => {
  // A. 外部存活权威（同机另一 RequestAuthority 进程/实例）签发的纸条不得被 stdio 认领。
  const foreignBoard = makeBoard("g670-stdio-foreign");
  const foreignFp = requestRootFingerprint(foreignBoard.graphRoot);
  const { authority: foreign, created: foreignNote } = createNoteViaForeignAuthority(foreignBoard.graphRoot, foreignFp, "外部权威纸条");
  const procForeign = spawnMcp(["--state-dir", foreignBoard.stateBase], foreignBoard.projectDir);
  try {
    await procForeign.waitStderr(/\[goal-graph mcp\] web=http:\/\/127\.0\.0\.1:\d+\/.*\(started pid=\d+\)/);
    const pending = await procForeign.request({
      id: 1, method: "tools/call",
      params: { name: "graph_pending_requests", arguments: { expected_root_fp: foreignFp } },
    });
    const pendingPayload = toolPayload(pending);
    assert.equal(pendingPayload.pending.some((p: any) => p.id === foreignNote.id), false, "外部存活权威纸条不得出现在本权威 pending");
    assert.equal(pendingPayload.diagnostics.skipped_live_foreign_authority, 1);

    const claimed = await procForeign.request({
      id: 2, method: "tools/call",
      params: { name: "graph_request_action", arguments: { op: "claim", id: foreignNote.id, expected_root_fp: foreignFp } },
    });
    const claimPayload = toolPayload(claimed);
    assert.equal(claimPayload.claimed, false);
    assert.equal(claimPayload.reason, "skipped_live_foreign_authority");
    assert.ok(existsSync(join(foreignBoard.graphRoot, "requests", "todo", `${foreignNote.id}.md`)), "外权威原件绝不得被移动");
    assert.equal(parseEvents(foreignBoard.graphRoot).some((e) => e.event === "request.claimed" && e.details?.request_id === foreignNote.id), false);
    assert.equal(await procForeign.closeAndWait(), 0);
  } finally {
    foreign.close();
    await procForeign.closeAndWait().catch(() => {});
    foreignBoard.cleanup();
  }

  // B. 已停权威（重启/退出）签发的纸条：invalidated_by_restart，绝不被认领。
  const stoppedBoard = makeBoard("g670-stdio-stopped");
  const stoppedFp = requestRootFingerprint(stoppedBoard.graphRoot);
  const { authority: old, created: oldNote } = createNoteViaForeignAuthority(stoppedBoard.graphRoot, stoppedFp, "已停权威纸条");
  old.close();
  const procStopped = spawnMcp(["--state-dir", stoppedBoard.stateBase], stoppedBoard.projectDir);
  try {
    await procStopped.waitStderr(/\[goal-graph mcp\] web=http:\/\/127\.0\.0\.1:\d+\/.*\(started pid=\d+\)/);
    const claimed = await procStopped.request({
      id: 1, method: "tools/call",
      params: { name: "graph_request_action", arguments: { op: "claim", id: oldNote.id, expected_root_fp: stoppedFp } },
    });
    const claimPayload = toolPayload(claimed);
    assert.equal(claimPayload.claimed, false);
    assert.equal(claimPayload.reason, "invalidated_by_restart");
    assert.ok(existsSync(join(stoppedBoard.graphRoot, "requests", "todo", `${oldNote.id}.md`)), "已停权威纸条原件不得被移动");

    const pending = await procStopped.request({
      id: 2, method: "tools/call",
      params: { name: "graph_pending_requests", arguments: { expected_root_fp: stoppedFp } },
    });
    const pendingPayload = toolPayload(pending);
    assert.equal(pendingPayload.pending.length, 0);
    assert.equal(pendingPayload.diagnostics.invalidated_by_restart, 1);
    const rejected = parseEvents(stoppedBoard.graphRoot).find((e) => e.event === "request.rejected" && e.details?.request_id === oldNote.id);
    assert.equal(rejected?.details?.reason, "invalidated_by_restart");
    assert.equal(await procStopped.closeAndWait(), 0);
  } finally {
    await procStopped.closeAndWait().catch(() => {});
    stoppedBoard.cleanup();
  }
});
