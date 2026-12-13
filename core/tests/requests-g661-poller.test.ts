/**
 * g-661 判据 3/4/8：纸条轮询节奏与投递上限（**假时钟**逐毫秒断言，零真实等待）。
 *
 * 断言对象是 `core/request-poller.ts` 的**同一份策略实现**——宿主只把
 * `onEvent("agent/status")` 转发给它，因此这里断言的就是生产路径。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRequestPoller,
  renderRequestDigest,
  renderRequestItem,
  requestFingerprint,
  REQUEST_DELIVER_MAX_CHARS,
  REQUEST_DELIVER_MAX_ITEMS,
  REQUEST_ITEM_MAX_CHARS,
  REQUEST_NOTIFY_COOLDOWN_MS,
  REQUEST_POLL_BACKOFF_MS,
  REQUEST_POLL_DEBOUNCE_MS,
  REQUEST_POLL_MIN_COOLDOWN_MS,
  REQUEST_REASON_MAX_CHARS,
} from "../request-poller.ts";
import type { RequestSummary } from "../requests.ts";

const ROOT = "/tmp/g661-poller";
const SUP = "sess-supervisor";

function summary(id: string, over: Partial<RequestSummary> = {}): RequestSummary {
  return {
    id,
    created_at: "2026-12-14T04:00:00.000+08:00",
    source: { harness: "dsh", session_id: "sess-other", actor: "agent:sess-other", verified: true, auth_basis: "dsh-session-bound" },
    target: { goal: "g-661", action: "note", payload: {} },
    reason: "请主管评估这件事",
    ...over,
  } as RequestSummary;
}

/** 假时钟 + 假定时器：`advance(ms)` 逐档触发到期的 timer，可断言每次扫描时刻。 */
function harness(options: { pending?: () => RequestSummary[]; send?: () => unknown; supervisor?: string | null } = {}) {
  let clock = 1_000_000;
  const timers = new Set<{ at: number; fn: () => void }>();
  const scans: number[] = [];
  const sent: { text: string; source: Record<string, unknown> }[] = [];
  /** 只有 `send` 未被判失败时的计数（`makeMessage` 在失败路径也会被调用，不能当投递次数）。 */
  let delivered = 0;
  const disposeFns: (() => void)[] = [];
  let pending = options.pending ?? (() => [] as RequestSummary[]);
  const authority = {
    rootFingerprint: "0123456789abcdef",
    listVerifiedRequests() { scans.push(clock); return { pending: pending(), diagnostics: {} }; },
  };
  const poller = createRequestPoller({
    authorityOf: (root) => (root === ROOT ? authority : null),
    readSupervisorSession: (root) => (root === ROOT ? (options.supervisor === undefined ? SUP : options.supervisor) : null),
    supervisorOf: (root, sid) => (root === ROOT && sid === SUP
      ? { send: () => { const r = options.send ? options.send() : undefined; if (r !== false) delivered += 1; return r; } }
      : null),
    makeMessage: (input) => { sent.push({ text: input.text, source: input.source }); return { id: `m-${sent.length}` }; },
    now: () => clock,
    setTimeoutFn: (fn, ms) => { const h = { at: clock + ms, fn }; timers.add(h); return h as never; },
    clearTimeoutFn: (h) => { timers.delete(h as never); },
    log: () => { /* 测试静默 */ },
  });
  const advance = (ms: number) => {
    const target = clock + ms;
    for (;;) {
      const due = [...timers].filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.delete(due);
      clock = due.at;
      due.fn();
    }
    clock = target;
  };
  return {
    poller, scans, sent, advance, disposeFns,
    get delivered() { return delivered; },
    get clock() { return clock; },
    setPending: (fn: () => RequestSummary[]) => { pending = fn; },
    timerCount: () => timers.size,
  };
}

test("criterion 3: running 期间零扫描，running→idle 后 2s 才扫第一次", () => {
  const h = harness();
  h.poller.arm(ROOT, "running");
  h.advance(60_000);
  assert.equal(h.scans.length, 0, "running 期间绝不扫描（不打断进行中的回合）");
  assert.equal(h.timerCount(), 0, "running 期间不得留下任何待执行 timer");

  const idleAt = h.clock;
  h.poller.noteStatus(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS - 1);
  assert.equal(h.scans.length, 0, "防抖窗口内不扫");
  h.advance(1);
  assert.equal(h.scans.length, 1, "2s 防抖到期扫一次");
  assert.ok(h.scans[0] >= idleAt + REQUEST_POLL_DEBOUNCE_MS, "首次扫描不得早于 running→idle + 2s");
  assert.ok(h.scans[0] - idleAt < REQUEST_POLL_DEBOUNCE_MS + 1_000, "首次扫描不得被无谓推迟");
});

test("criterion 3: 相邻扫描硬冷却 ≥15s，即使 dirty 唤醒也不突破", () => {
  const h = harness();
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.equal(h.scans.length, 1);
  const first = h.scans[0];

  // dirty 零延迟唤醒：必须等满冷却，不能立刻扫。
  h.poller.markDirty(ROOT);
  h.advance(1);
  assert.equal(h.scans.length, 1, "冷却未满 ⇒ dirty 唤醒也绝不扫");
  assert.equal(h.poller.inspect(ROOT)?.timerDueAt, first + REQUEST_POLL_MIN_COOLDOWN_MS, "dirty 被排到冷却期满时刻");
  h.advance(first + REQUEST_POLL_MIN_COOLDOWN_MS - h.clock);
  assert.equal(h.scans.length, 2, "冷却期满后 dirty 唤醒生效");
  assert.ok(h.scans[1] - first >= REQUEST_POLL_MIN_COOLDOWN_MS, `相邻扫描间隔必 ≥15s（实得 ${h.scans[1] - first}ms）`);

  // 任意次数 dirty 抖动都不得把间隔压到 15s 以下。
  for (let i = 0; i < 20; i++) { h.poller.markDirty(ROOT); h.advance(500); }
  assert.ok(h.scans.length >= 2);
  for (let i = 1; i < h.scans.length; i++) {
    assert.ok(h.scans[i] - h.scans[i - 1] >= REQUEST_POLL_MIN_COOLDOWN_MS, `扫描 #${i} 间隔违反硬下限（${h.scans[i] - h.scans[i - 1]}ms）`);
  }
});

test("criterion 3: 持续空闲按 30s→60s→120s→300s 退避并封顶", () => {
  const h = harness();
  h.poller.arm(ROOT, "idle");
  // 一次性推进足够长的时间，然后读**相邻扫描的真实间隔**（档位由实现决定，不由测试推进步长决定）。
  h.advance(1_500_000);
  const gaps = h.scans.slice(1).map((t, i) => t - h.scans[i]);
  assert.ok(h.scans.length >= 6, `15 分钟内应有 ≥6 次扫描（实得 ${h.scans.length}）`);
  // 首次扫描后依次等 30s、60s、120s、300s，之后恒为 300s（上限）。
  const [a, b, c, d] = REQUEST_POLL_BACKOFF_MS;
  const capped = REQUEST_POLL_BACKOFF_MS[REQUEST_POLL_BACKOFF_MS.length - 1];
  assert.deepEqual(gaps.slice(0, 4), [a, b, c, d], `退避阶梯应 ${REQUEST_POLL_BACKOFF_MS.join("→")}，实得 ${gaps.slice(0, 4)}`);
  for (const gap of gaps.slice(4)) assert.equal(gap, capped, "封顶后恒为 300s");
  for (const gap of gaps) assert.ok(gap <= capped, "任何间隔都不得超过 300s");
});

test("criterion 3: 扫描失败/权威不可用不抛错，只降级并保持低频", () => {
  let fail = true;
  const h = harness({ pending: () => { if (fail) throw new Error("lock_busy"); return []; } });
  h.poller.arm(ROOT, "idle");
  assert.doesNotThrow(() => h.advance(REQUEST_POLL_DEBOUNCE_MS));
  assert.equal(h.poller.inspect(ROOT)?.lastError, "lock_busy");
  assert.ok(h.poller.audit().capabilityErrors >= 1);
  fail = false;
  h.advance(400_000);
  assert.ok(h.scans.length >= 2, "恢复后继续按退避扫描");
});

test("criterion 4: 单次最多 5 条、总长 ≤1400 字符，超限显式标注其余条数", () => {
  const many = Array.from({ length: 9 }, (_, i) => summary(`202612140400.${String(i).padStart(16, "0")}`, { reason: "很长的理由".repeat(30) }));
  const digest = renderRequestDigest(many, "zh");
  assert.ok(digest.delivered <= REQUEST_DELIVER_MAX_ITEMS, `条数 ≤ ${REQUEST_DELIVER_MAX_ITEMS}`);
  assert.ok(digest.text.length <= REQUEST_DELIVER_MAX_CHARS, `总长 ≤ ${REQUEST_DELIVER_MAX_CHARS}（实得 ${digest.text.length}）`);
  assert.equal(digest.omitted, 9 - digest.delivered);
  assert.match(digest.text, new RegExp(`另有 ${digest.omitted} 条`), "超限必须显式告知还有几条，不静默丢弃");
  assert.match(digest.text, /永不自动执行/, "投递必须明示纸条不自动执行");
});

test("criterion 4: 超长理由只截断正文，关键字段（id/action/goal/来源/可信度）不丢", () => {
  const item = summary("202612140400.aaaaaaaaaaaaaaaa", { reason: "x".repeat(5_000) });
  const line = renderRequestItem(item, "zh");
  assert.ok(line.length <= REQUEST_ITEM_MAX_CHARS, `单条 ≤ ${REQUEST_ITEM_MAX_CHARS}`);
  assert.match(line, /202612140400\.aaaaaaaaaaaaaaaa/, "id 必须保留");
  assert.match(line, /\[note\]/, "action 必须保留");
  assert.match(line, /goal=g-661/, "goal 必须保留");
  assert.match(line, /agent:sess-other/, "来源 actor 必须保留");
  assert.ok(line.includes("x".repeat(REQUEST_REASON_MAX_CHARS - 5)), "理由按 ≤100 字符截断");
});

test("criterion 4: send 失败不标记已投递，下次仍会提醒", () => {
  let attempt = 0;
  const h = harness({ pending: () => [summary("202612140400.bbbbbbbbbbbbbbbb")], send: () => { attempt += 1; return attempt === 1 ? false : undefined; } });
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.equal(h.delivered, 0, "send 返回 false ⇒ 不算投递");
  assert.equal(h.poller.inspect(ROOT)?.notifiedCount, 0);
  assert.ok(h.poller.audit().sendFailures >= 1);
  h.advance(400_000);
  assert.equal(h.delivered, 1, "恢复后重试成功");
});

test("criterion 4: 同一 request_id 未变动时 ≥10 分钟才重复提醒", () => {
  const h = harness({ pending: () => [summary("202612140400.cccccccccccccccc")] });
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.equal(h.delivered, 1, "首次发现即投递");
  // 就算连续扫到，10 分钟内也不重复提醒。
  h.advance(REQUEST_NOTIFY_COOLDOWN_MS - 10_000);
  assert.equal(h.delivered, 1, "10 分钟窗口内不重复提醒");
  h.advance(400_000);
  assert.equal(h.delivered, 2, "超过 10 分钟后允许再提醒一次");
});

test("criterion 4: 纸条内容变动（指纹变化）允许立刻再提醒", () => {
  let reason = "初始理由";
  const h = harness({ pending: () => [summary("202612140400.dddddddddddddddd", { reason })] });
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.equal(h.delivered, 1);
  reason = "补上了新的证据";
  h.poller.markDirty(ROOT);
  h.advance(REQUEST_POLL_MIN_COOLDOWN_MS + 10);
  assert.equal(h.delivered, 2, "内容变了 ⇒ 不受 10 分钟限制");
  assert.notEqual(
    requestFingerprint(summary("202612140400.dddddddddddddddd", { reason: "初始理由" })),
    requestFingerprint(summary("202612140400.dddddddddddddddd", { reason: "新" })),
  );
});

test("criterion 3/7: 无已登记主管时不投递（不向非主管会话注入）", () => {
  const h = harness({ pending: () => [summary("202612140400.eeeeeeeeeeeeeeee")], supervisor: null });
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.equal(h.delivered, 0, "无主管绑定 ⇒ 零投递");
  assert.equal(h.scans.length, 1, "但扫描本身正常（诊断可见）");
});

test("criterion 2: 投递消息使用插件独有 source.kind，不冒充 user/human", () => {
  const h = harness({ pending: () => [summary("202612140400.ffffffffffffffff")] });
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.equal(h.delivered, 1);
  const { source } = h.sent[0];
  assert.equal(source.kind, "dsh-graph-request");
  assert.notEqual(source.kind, "user");
  assert.notEqual(source.kind, "human");
  assert.equal(source.supervisorSession, SUP);
  assert.deepEqual(source.requestIds, ["202612140400.ffffffffffffffff"]);
});

test("criterion 2: verify:false 的纸条在摘要里显式标注未验证，绝不当作已认证指令", () => {
  const unverified = summary("202612140400.1010101010101010", {
    source: { harness: "codex", session_id: "unknown", actor: "mcp:local-service", verified: false, auth_basis: "trusted-local-bearer" } as never,
  });
  const zh = renderRequestItem(unverified, "zh");
  assert.match(zh, /未验证/, "未验证来源必须在摘要里标出来");
  assert.match(zh, /session=unknown/);
  const en = renderRequestItem(unverified, "en");
  assert.match(en, /unverified/);
  const verifiedItem = renderRequestItem(summary("202612140400.2020202020202020"), "zh");
  assert.ok(!verifiedItem.includes("未验证"), "已验证条目不得被误标为未验证");
});

test("dispose 清空全部 timer 与内存表（不泄漏、不残留扫描）", () => {
  const h = harness();
  h.poller.arm(ROOT, "idle");
  assert.ok(h.timerCount() >= 1);
  h.poller.dispose();
  assert.equal(h.timerCount(), 0, "dispose 后零待执行 timer");
  h.advance(1_000_000);
  assert.equal(h.scans.length, 0, "dispose 后不再扫描");
  assert.equal(h.poller.inspect(ROOT), null);
});

test("running 中途转入 idle 才排程：不因 dirty 或旧 timer 打断 running", () => {
  const h = harness();
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  assert.equal(h.scans.length, 1);
  h.poller.markDirty(ROOT); // 制造一个待执行 timer
  h.poller.noteStatus(ROOT, "running");
  assert.equal(h.timerCount(), 0, "进入 running 立即取消待执行 timer");
  h.advance(500_000);
  assert.equal(h.scans.length, 1, "running 全程零扫描");
});

// ── 判据 5：写入前门禁（只有本 root 上存在活跃已登记主管才允许写） ──────────────────
import { checkRequestWriteGate } from "../request-poller.ts";

test("criterion 5: 有活跃已登记主管且指纹一致 ⇒ 允许写入", () => {
  const verdict = checkRequestWriteGate({
    authorityFingerprint: "0123456789abcdef",
    expectedRootFingerprint: "0123456789abcdef",
    supervisorSession: "sess-supervisor",
  });
  assert.equal(verdict.ok, true);
});

test("criterion 5: 无已登记主管 ⇒ 拒绝写入并提示先认领主管", () => {
  const verdict = checkRequestWriteGate({
    authorityFingerprint: "0123456789abcdef",
    expectedRootFingerprint: "0123456789abcdef",
    supervisorSession: null,
  });
  assert.equal(verdict.ok, false);
  assert.equal((verdict as { reason: string }).reason, "supervisor_not_bound");
  assert.equal((verdict as { code: string }).code, "E_FORBIDDEN");
  assert.match((verdict as { message: string }).message, /认领主管/, "必须给出「先认领主管」的可读指引");
});

test("criterion 5: 未初始化（无权威）⇒ fail-closed，不是静默落盘", () => {
  const verdict = checkRequestWriteGate({
    authorityFingerprint: null,
    expectedRootFingerprint: "0123456789abcdef",
    supervisorSession: "sess-supervisor",
  });
  assert.equal(verdict.ok, false);
  assert.equal((verdict as { code: string }).code, "E_NOT_INITIALIZED");
});

test("criterion 5/6: 根指纹不一致 ⇒ 拒绝（防纸条落进无人轮询的目录 / 跨工作区串写）", () => {
  const verdict = checkRequestWriteGate({
    authorityFingerprint: "0123456789abcdef",
    expectedRootFingerprint: "ffffffffffffffff",
    supervisorSession: "sess-supervisor",
  });
  assert.equal(verdict.ok, false);
  assert.equal((verdict as { reason: string }).reason, "root_fingerprint_mismatch");
  assert.match((verdict as { message: string }).message, /0123456789abcdef/);
});

test("criterion 5: 英文语言下提示同样可读", () => {
  const verdict = checkRequestWriteGate({
    authorityFingerprint: "0123456789abcdef",
    expectedRootFingerprint: "0123456789abcdef",
    supervisorSession: null,
    lang: "en",
  });
  assert.equal(verdict.ok, false);
  assert.match((verdict as { message: string }).message, /Claim the supervisor/);
});
