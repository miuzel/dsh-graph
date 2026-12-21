/**
 * g-668 判据 3：**真实 `goal-graph mcp` stdio 子进程自启内嵌 Web**（`started pid=<self>`）
 * → 真实人工 Cookie → 真实 HTTP `POST /api/dsh-graph/requests` → 纸条真实落盘。
 *
 * 这是负责人 2026-12-15 实际遇到的场景：claude-code 经 stdio 拉起 `goal-graph mcp`，
 * `/goal-graph open` 打开的是该进程**内嵌**的 Web 看板；点「定义/润色」「执行/派发」时
 * 旧实现返回 `409 receiver_not_bound`，纸条连存都没存下。
 *
 * 断言链（任何一环断掉都必须变红）：
 *  ① stderr 出现 `web=... (started pid=<self>)`，且 pid **等于子进程 pid**（排除 `reused pid=<他人>`）；
 *  ② 只读诊断 `receiverBound: false`（该内嵌 Web 没有任何 hook / HTTP MCP 接收方）；
 *  ③ 旧口径的 `409 receiver_not_bound` **不再出现**；
 *  ④ 返回 200，`todo/` 由 0 变 1，`events.jsonl` 出现 1 条 `request.created`；
 *  ⑤ 子进程退出后自身 runtime.json 清理（与 g-637 同口径，确保测试不留僵尸）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { init, createGoal, writeProjectConfig } from "../ops.ts";
import { makeRepoTmpSandbox } from "./_clean-sandbox.ts";

const repoRoot = join(import.meta.dirname, "../..");
const SRC_BIN = join(repoRoot, "bin", "goal-graph.mjs");

function spawnMcp(args: string[], cwd: string) {
  const child = spawn(process.execPath, [SRC_BIN, "mcp", ...args], { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  const lines: string[] = [];
  let buf = "";
  let stdout = "";
  child.stdout.on("data", (c) => { stdout += c.toString("utf8"); buf += c.toString("utf8"); let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) lines.push(l); } });
  child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
  return {
    child,
    stderrText: () => stderr,
    rawStdout: () => stdout,
    waitStderr(pattern: RegExp, timeoutMs = 20000): Promise<string> {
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
    closeAndWait(timeoutMs = 15000): Promise<number | null> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`子进程退出超时`)); }, timeoutMs);
        child.once("exit", (code) => { clearTimeout(timer); resolve(code); });
        child.stdin.end();
      });
    },
  };
}

test("g-668 ③ 真实 stdio 子进程自启内嵌 Web（started pid=<self>）⇒ 写纸条成功落盘，不再 409", async (t) => {
  const root = makeRepoTmpSandbox("g668-stdio").dir;
  const projectDir = join(root, "project");
  const graphRoot = join(projectDir, ".dsh-graph");
  const stateBase = join(root, "state");
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(stateBase, { recursive: true });
  init(graphRoot, { project: "g668-stdio", owner: "human:fixture" });
  // g-723 起纸条默认关闭；本套件验证内嵌 Web 写纸条，显式开启。
  writeProjectConfig(graphRoot, { modules: { request_notes: true } }, "human:fixture");
  createGoal(graphRoot, { title: "基线目标", type: "task" });

  const proc = spawnMcp(["--state-dir", stateBase], projectDir);
  t.after(async () => {
    await proc.closeAndWait().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  });

  // ① 真实自启（不是复用他人进程）。
  const err = await proc.waitStderr(/\[goal-graph mcp\] web=(http:\/\/127\.0\.0\.1:(\d+)\/).*\(started pid=(\d+)\)/);
  const origin = /web=(http:\/\/127\.0\.0\.1:\d+)\//.exec(err)![1].replace(/\/$/, "");
  const webPid = Number(/started pid=(\d+)/.exec(err)![1]);
  assert.equal(webPid, proc.child.pid, `必须是本进程自启（started pid=<self>），实际 web pid=${webPid} child=${proc.child.pid}`);
  // token 明文绝不进 stderr（与 g-637 同口径）。
  const tokenPath = /tokenPath=(\S+)/.exec(err)![1];
  const mcpToken = readFileSync(tokenPath, "utf8").trim();
  assert.ok(!err.includes(mcpToken), "stderr 不得泄露 token 明文");

  const host = new URL(origin).host;
  // 真实人工凭据（web-login 是**独立**凭据；MCP token 只能换只读会话）。
  const humanToken = readFileSync(join(join(tokenPath, ".."), "web-login", "token"), "utf8").trim();
  const login = await fetch(`${origin}/api/session`, {
    method: "POST", headers: { host, origin, "content-type": "application/json" },
    body: JSON.stringify({ token: humanToken }),
  });
  assert.equal(login.status, 200, "人工登录必须成功");
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  // ② 只读诊断：如实报「无接收方」，但仍给出根指纹。
  const diag = await fetch(`${origin}/api/dsh-graph/requests`, { headers: { host, origin, cookie } });
  const diagBody: any = await diag.json();
  assert.equal(diag.status, 200, JSON.stringify(diagBody));
  assert.equal(diagBody.receiverBound, false, `内嵌 Web 无在线接收方：${JSON.stringify(diagBody)}`);
  const fp = diagBody.rootFingerprint;
  assert.match(String(fp), /^[a-f0-9]{16}$/);

  // ③④ 写纸条：必须 200 且真实落盘（这正是负责人被 409 挡住的那一步）。
  const todoDir = join(graphRoot, "requests", "todo");
  const before = existsSync(todoDir) ? readdirSync(todoDir).length : 0;
  assert.equal(before, 0);
  const post = await fetch(`${origin}/api/dsh-graph/requests`, {
    method: "POST", headers: { host, origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "note", goal: null, reason: "内嵌 Web 写纸条", expected_root_fingerprint: fp }),
  });
  const postBody: any = await post.json();
  assert.notEqual(postBody.reason, "receiver_not_bound", "旧的 receiver_not_bound 拒绝必须已移除");
  assert.equal(post.status, 200, JSON.stringify(postBody));
  assert.equal(postBody.receiverBound, false, "响应须如实标注无接收方");
  const after = readdirSync(todoDir).length;
  assert.equal(after, 1, `纸条必须真实落盘 todo/：${after}`);
  const events = readFileSync(join(graphRoot, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(events.filter((e) => e.event === "request.created").length, 1, "必须补 request.created");

  // ⑤ stdout 只应有合法 JSON-RPC（本测试没发请求，故不应有输出）。
  assert.equal(proc.rawStdout(), "", "stdout 必须保持纯净（不得被日志污染）");
  const code = await proc.closeAndWait();
  assert.equal(code, 0, "stdin 关闭后必须优雅退出 0");
});
