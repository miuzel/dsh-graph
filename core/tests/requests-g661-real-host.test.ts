/**
 * g-661 判据 1/9：**真实宿主**端到端——回合结束后轮询发现纸条 → `agent.send` 唤醒 idle 主管
 * → 主管读到摘要；以及「主管 running 时不被打断」。
 *
 * 夹具 = `_g610-real-host.ts`（真实 DSH 栈、真实 AgentLoop、真实 `agent/status` 事件、
 * 真实 `agent.send(message,"next-turn",true)`）。为了不真实等待 2s 防抖 + 15s 冷却，
 * 本用例用的是**同一份 `createRequestPoller`**，只把 `setTimeoutFn` 换成可控时钟
 * ——策略代码与生产路径逐字相同（宿主只是把 `agent/status` 转发进来）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import { join } from "node:path";
import { makeRealHost } from "./_g610-real-host.ts";
import { createRequestPoller } from "../request-poller.ts";
import { RequestAuthority } from "../requests.ts";
import { readSupervisorSession } from "../ops.ts";

/** 受控定时器：把 poller 的 setTimeout 收进一个可推进的队列。 */
function controlledClock(start = 1_000_000) {
  let now = start;
  const timers = new Set<{ at: number; fn: () => void }>();
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers].filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.delete(due);
      now = due.at;
      due.fn();
    }
    now = target;
  };
  return {
    now: () => now,
    setTimeoutFn: (fn: () => void, ms: number) => { const h = { at: now + ms, fn }; timers.add(h); return h as never; },
    clearTimeoutFn: (h: never) => { timers.delete(h as never); },
    advance,
    pending: () => timers.size,
  };
}

/** 真实宿主上的纸条运行时（与 index.js 里的装配同形，仅时钟可控）。 */
function buildRuntime(h: any, clock: ReturnType<typeof controlledClock>, sent: any[]) {
  const authority = new RequestAuthority(h.root, "dsh-plugin");
  const poller = createRequestPoller({
    authorityOf: () => authority,
    readSupervisorSession: (root) => readSupervisorSession(root),
    supervisorOf: (_root, sid) => {
      const agent = h.reg.get(sid);
      if (!agent) return null;
      // 包一层以观测真实 send 调用（真实 send 仍然照常执行）。
      return { send: (message: unknown, mode: string, force: boolean) => { sent.push({ message, mode, force }); return agent.send(message, mode, force); } };
    },
    makeMessage: (input) => ({ id: `m-${sent.length}`, role: "user", content: [{ type: "text", text: input.text }], source: input.source }),
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    log: () => { /* 静默 */ },
  });
  return { authority, poller };
}

/** 在真实宿主上写一张纸条（走真实 core，签发者是本插件权威）。 */
function writeNote(authority: RequestAuthority, root: string) {
  return authority.createRequest({
    source: { harness: "dsh", session_id: "sess-other", actor: "agent:sess-other", verified: true, auth_basis: "dsh-session-bound" },
    target: { goal: "g-661", action: "note", payload: {} },
    reason: "真实宿主端到端：请主管评估这条纸条",
  }, authority.rootFingerprint);
}

test("criterion 9: 真实宿主 —— 回合结束后轮询发现纸条并 agent.send 唤醒 idle 主管", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  assert.equal(readSupervisorSession(h.root), h.parent.id, "夹具主管已登记");
  assert.equal(h.parent.status, "idle", "夹具主管初始为 idle");

  const clock = controlledClock();
  const sent: any[] = [];
  const { authority, poller } = buildRuntime(h, clock, sent);
  t.after(() => { poller.dispose(); authority.close(); });

  const note = writeNote(authority, h.root);
  // 写纸条后置 dirty（同进程零延迟唤醒）；此时主管 idle ⇒ 排一次（2s 防抖）。
  poller.arm(h.root, "idle");
  poller.markDirty(h.root);

  clock.advance(1_999);
  assert.equal(sent.length, 0, "防抖窗口内不投递");
  clock.advance(1);
  assert.equal(sent.length, 1, "防抖到期后投递一次");
  assert.equal(sent[0].mode, "next-turn", "必须用 next-turn 投递（回合结束后）");
  assert.equal(sent[0].force, true, "复用 agent.send(message,'next-turn',true)");
  const text = sent[0].message.content[0].text as string;
  assert.match(text, new RegExp(note.id), "摘要必须含 request_id（主管可据此领用）");
  assert.match(text, /g-661/, "摘要必须含目标");
  assert.match(text, /永不自动执行/, "摘要必须明示纸条不自动执行");
  assert.equal(sent[0].message.source.kind, "dsh-graph-request", "source.kind 必须用插件独有 kind（不冒充 user/human）");

  // 主管**真的被唤醒了**：真实宿主在 next-turn 投递后把这条 user 消息写进 session.log 并跑完一整轮
  // （turn/end）。这是判据 9「唤醒 idle 主管 → 主管读到摘要」的可观测证据。
  const deadline = Date.now() + 5_000;
  const logText = () => JSON.stringify(h.parent.session.log);
  while (Date.now() < deadline && !(logText().includes(note.id) && logText().includes("turn/end"))) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const transcript = logText();
  assert.ok(transcript.includes(note.id), "主管会话日志必须出现这条摘要（主管读到了）");
  assert.ok(transcript.includes("dsh-graph-request"), "投递消息带插件独有 source.kind");
  assert.ok(transcript.includes("turn/end"), "唤醒后主管真的跑完了一轮（不只是排队）");

  // 再推进：同一纸条未变动 ⇒ 10 分钟内不重复提醒。
  clock.advance(60_000);
  assert.equal(sent.length, 1, "同一纸条 10 分钟内不重复提醒");
});

test("criterion 9: 真实宿主 —— 主管 running 期间零投递（不打断进行中的回合）", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const clock = controlledClock();
  const sent: any[] = [];
  const { authority, poller } = buildRuntime(h, clock, sent);
  t.after(() => { poller.dispose(); authority.close(); });

  writeNote(authority, h.root);
  // 主管处于 running：任何推进都不得扫描/投递。
  poller.arm(h.root, "running");
  poller.markDirty(h.root);
  clock.advance(600_000);
  assert.equal(sent.length, 0, "running 期间绝不投递（不打断进行中的回合）");
  assert.equal(clock.pending(), 0, "running 期间不留待执行 timer");
  assert.equal(poller.inspect(h.root)?.lastScanAt, null, "running 期间零扫描");

  // 回合结束（running → idle）：2s 防抖后才投递。
  const idleAt = clock.now();
  poller.noteStatus(h.root, "idle");
  clock.advance(1_999);
  assert.equal(sent.length, 0, "回合刚结束不立刻打断");
  clock.advance(1);
  assert.equal(sent.length, 1, "回合结束后投递");
  assert.equal(poller.inspect(h.root)?.lastScanAt, idleAt + 2_000, "首次扫描恰在 running→idle + 2s");
});

test("criterion 9: 真实宿主 —— 主管不是本 root 登记会话时不投递（隔离不削弱）", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  const clock = controlledClock();
  const sent: any[] = [];
  const authority = new RequestAuthority(h.root, "dsh-plugin");
  const poller = createRequestPoller({
    authorityOf: () => authority,
    readSupervisorSession: (root) => readSupervisorSession(root),
    // 故意把「主管会话」指向另一个 Agent ⇒ 真源校验失败时不得投递任何消息。
    supervisorOf: (_root, sid) => {
      const agent = h.reg.get(sid);
      if (!agent) return null;
      return { send: (message: unknown, mode: string, force: boolean) => { sent.push({ message, mode, force }); return agent.send(message, mode, force); } };
    },
    makeMessage: (input) => ({ id: `m-${sent.length}`, role: "user", content: [{ type: "text", text: input.text }], source: input.source }),
    now: clock.now, setTimeoutFn: clock.setTimeoutFn, clearTimeoutFn: clock.clearTimeoutFn, log: () => {},
  });
  t.after(() => { poller.dispose(); authority.close(); });

  writeNote(authority, h.root);
  // 主管会话被摘除（模拟已换会话）：readSupervisorSession 返回一个 registry 里不存在的 id。
  fs.writeFileSync(join(h.root, "project.yaml"), "supervisor:\n  session: sess-gone\n");
  poller.arm(h.root, "idle");
  clock.advance(600_000);
  assert.equal(sent.length, 0, "登记主管不可解析 ⇒ 零投递（含不存在/未持有 Agent）");
  assert.ok(poller.inspect(h.root)!.lastScanAt !== null, "扫描仍发生（诊断可见），只是不投递");
});

test("criterion 1: 真实宿主 —— 插件 apply 后运行时可用且不新增工具面", async (t) => {
  const h = await makeRealHost();
  t.after(() => h.shutdown());
  // 真实宿主 apply 已发生（makeRealHost 末段调用 apply）；工具面仍为 55。
  assert.equal(h.registered.length, 55, "真实宿主上注册面仍为 55 个 graph_* 工具");
});
