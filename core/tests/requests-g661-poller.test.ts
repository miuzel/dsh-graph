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
  sanitizeIntent,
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
  /** 模拟「扫描本身消耗墙钟」（大目录/锁竞争）：推进假时钟，用于锁死 lastScanAt 取结束时刻。 */
  let scanCost = 0;
  const authority = {
    rootFingerprint: "0123456789abcdef",
    listVerifiedRequests() {
      scans.push(clock);
      if (scanCost) clock += scanCost;
      return { pending: pending(), diagnostics: {} };
    },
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
    setScanCost: (ms: number) => { scanCost = ms; },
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

test("g-667 非阻塞项 1：payload.intent 必须折叠换行，不得在唤醒摘要里注入伪造条目", () => {
  // 实测缺陷形态：`intent: "polish\n- INJECTED_LINE"` 原样插值 ⇒ 摘要里多出一条真实换行，
  // 看起来就像投递器自己发出的第二个条目（提示注入面）。
  const injected = "polish\n- INJECTED_LINE";
  const item = summary("202612140400.cccccccccccccccc", { target: { goal: "g-667", action: "note", payload: { intent: injected } } } as any);
  const line = renderRequestItem(item, "zh");
  assert.equal(line.includes("\n"), false, `单条渲染绝不含换行（实得 ${JSON.stringify(line)}）`);
  // 关键判据是「不能让伪造内容自成一**行**」：注入串被折叠进同一行、且不再以 `- ` 起头。
  assert.equal(/^- INJECTED_LINE/.test(line) || line.includes("\n- INJECTED"), false, "不得出现伪造的条目行");
  assert.match(line, /polish/, "合法意图前缀必须仍可见（折叠而非丢弃）");

  // 整份摘要同样不得出现注入条目。
  const digest = renderRequestDigest([item], "zh");
  const body = digest.text.split("\n").slice(1, -1).filter((l) => l.startsWith("- "));
  assert.equal(body.length, 1, `必须恰好 1 条正文条目（实得 ${body.length}：${JSON.stringify(body)}）`);

  // 收敛规则：只留标识符字符、折叠空白、≤32 字符；全非法 ⇒ null（按普通纸条呈现）。
  assert.equal(sanitizeIntent("polish"), "polish");
  assert.equal(sanitizeIntent("  dispatch  "), "dispatch");
  assert.equal(sanitizeIntent("polish\n- INJECTED_LINE"), "polish_-_INJECTED_LINE");
  assert.equal(sanitizeIntent("a\u0000b\u007f"), "a_b");
  assert.equal(sanitizeIntent("x".repeat(64))?.length, 32, "长度收敛到 32");
  assert.equal(sanitizeIntent("\n\n\t "), null, "全空白 ⇒ null");
  assert.equal(sanitizeIntent(undefined), null);
  assert.equal(sanitizeIntent(123), null, "非字符串一律不认");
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

// g-668（负责人裁定）：纸条是持久化投递载体，没有主管在线 ≠ 丢失，只是延迟送达 ⇒ **照写**，
// 只把 `supervisorBound: false` 作为提示口径（UI 据此提示「需到 TUI 提醒主管提取」）。
test("g-668 criterion 5: 无已登记主管 ⇒ **放行照写**，但如实回报 supervisorBound=false", () => {
  const verdict = checkRequestWriteGate({
    authorityFingerprint: "0123456789abcdef",
    expectedRootFingerprint: "0123456789abcdef",
    supervisorSession: null,
  });
  assert.equal(verdict.ok, true, "无主管在线不得再构成写入拒绝");
  assert.equal((verdict as { supervisorBound: boolean }).supervisorBound, false);
});

test("g-668 criterion 5: 有活跃已登记主管 ⇒ 放行且 supervisorBound=true", () => {
  const verdict = checkRequestWriteGate({
    authorityFingerprint: "0123456789abcdef",
    expectedRootFingerprint: "0123456789abcdef",
    supervisorSession: "sess-supervisor",
  });
  assert.equal(verdict.ok, true);
  assert.equal((verdict as { supervisorBound: boolean }).supervisorBound, true);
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

test("criterion 5: 英文语言下**仍拦的真错误**提示同样可读（指纹不符）", () => {
  const verdict = checkRequestWriteGate({
    authorityFingerprint: "0123456789abcdef",
    expectedRootFingerprint: "ffffffffffffffff",
    supervisorSession: null,
    lang: "en",
  });
  assert.equal(verdict.ok, false);
  assert.equal((verdict as { reason: string }).reason, "root_fingerprint_mismatch");
  assert.match((verdict as { message: string }).message, /does not match/);
});

// ── BLOCK 1 回归：留置纸条不得退化为 15s 高频扫盘 ──────────────────────────────
test("BLOCK1：首投后 0..610s 内只按 300s 档位扫描，不得出现 15s 高频扫盘", () => {
  const h = harness({ pending: () => [summary("202612140400.1212121212121212")] });
  h.poller.arm(ROOT, "idle");
  // 观察窗口取 600s：恰好是 10 分钟防重入的**边界**（`t - prior.at < 600000` 才抑制，
  // 到 600000 整即允许再提醒）。窗口内必须只投递一次。
  h.advance(599_000);
  const gaps = h.scans.slice(1).map((t, i) => t - h.scans[i]);
  assert.ok(h.scans.length <= 4, `599s 内扫描次数必须很少（实得 ${h.scans.length} 次：${h.scans.join(",")}）`);
  assert.ok(!gaps.includes(REQUEST_POLL_MIN_COOLDOWN_MS), `不得出现 15s 间隔（实得 ${gaps.join(",")}）`);
  for (const gap of gaps) assert.ok(gap >= REQUEST_POLL_BACKOFF_MS[REQUEST_POLL_BACKOFF_MS.length - 1], `间隔必须 ≥300s（实得 ${gap}）`);
  assert.equal(h.delivered, 1, "10 分钟窗口内只投递一次（防重入生效）");
  // 结果枚举可观测：被防重入抑制，而不是「失败」。
  assert.equal(h.poller.inspect(ROOT)?.lastOutcome, "suppressed_cooldown");
  // 越过 600s 边界后才允许再提醒一次——且仍走 300s 档位（不是 15s 高频）。
  h.advance(10_000);
  assert.equal(h.delivered, 2, "越过 10 分钟边界允许再提醒一次");
  const gaps2 = h.scans.slice(1).map((t, i) => t - h.scans[i]);
  assert.ok(gaps2.every((g) => g >= REQUEST_POLL_BACKOFF_MS[REQUEST_POLL_BACKOFF_MS.length - 1]), `全部间隔 ≥300s（实得 ${gaps2.join(",")}）`);
});

test("BLOCK1：无主管时走正常退避（30s→60s→120s→300s），不是 2s 快重试", () => {
  const h = harness({ pending: () => [summary("202612140400.3434343434343434")], supervisor: null });
  h.poller.arm(ROOT, "idle");
  h.advance(600_000);
  const gaps = h.scans.slice(1).map((t, i) => t - h.scans[i]);
  assert.ok(!gaps.includes(REQUEST_POLL_MIN_COOLDOWN_MS), `无主管时也不得 15s 扫盘（实得 ${gaps.join(",")}）`);
  // 前几档就是 30s/60s/120s/300s 的退避阶梯（允许首次因防抖略短）。
  assert.deepEqual(gaps.slice(0, 3), [REQUEST_POLL_BACKOFF_MS[0], REQUEST_POLL_BACKOFF_MS[1], REQUEST_POLL_BACKOFF_MS[2]],
    `无主管必须按退避阶梯（实得 ${gaps.join(",")}）`);
  assert.equal(h.delivered, 0, "无主管 ⇒ 零投递");
  assert.equal(h.poller.inspect(ROOT)?.lastOutcome, "no_supervisor");
});

test("BLOCK1：send 真失败也按退避收敛，不得无限 15s 轮询", () => {
  const h = harness({ pending: () => [summary("202612140400.5656565656565656")], send: () => false });
  h.poller.arm(ROOT, "idle");
  h.advance(600_000);
  const gaps = h.scans.slice(1).map((t, i) => t - h.scans[i]);
  assert.ok(gaps.length >= 2, "持续失败仍要继续尝试（不能放弃）");
  assert.ok(!gaps.includes(REQUEST_POLL_MIN_COOLDOWN_MS), `关键：失败路径也不得 15s 高频（实得 ${gaps.join(",")}）`);
  for (const gap of gaps) assert.ok(gap >= REQUEST_POLL_BACKOFF_MS[0], `失败重试间隔必须 ≥30s（退避档）（实得 ${gap}）`);
  assert.equal(h.poller.inspect(ROOT)?.lastOutcome, "send_failed");
});

// ── 非阻塞 1：冷却基准必须取「扫描结束」而非「扫描开始」 ──────────────────────
test("非阻塞1：扫描内部耗时 +5s 时，相邻扫描的真实间隔仍 ≥15s（锁死 lastScanAt 取结束时刻）", () => {
  const h = harness();
  // 让「扫描」真的消耗 5 秒墙钟（模拟大目录/锁竞争），从第一次扫描起生效。
  h.setScanCost(5_000);
  h.poller.arm(ROOT, "idle");
  h.advance(REQUEST_POLL_DEBOUNCE_MS);
  const firstScanStart = h.scans[0];
  h.poller.markDirty(ROOT);
  h.advance(REQUEST_POLL_MIN_COOLDOWN_MS + 5_000);
  const second = h.scans[1];
  assert.ok(second !== undefined, "应发生第二次扫描");
  // 若 lastScanAt 取开始时刻 ⇒ 第二次会在 start+15s 发生（真实间隔 15s，但扫描耗时被吃掉）；
  // 取结束时刻 ⇒ 第二次必 ≥ start + 15s + 5s。这条断言把两种实现区分开。
  assert.ok(second - firstScanStart >= REQUEST_POLL_MIN_COOLDOWN_MS + 5_000,
    `扫描耗时必须计入冷却（实得间隔 ${second - firstScanStart}ms，应 ≥ ${REQUEST_POLL_MIN_COOLDOWN_MS + 5_000}）`);
});

// ── BLOCK 2 回归：任意输入下恒 ≤1,400 字符 ────────────────────────────────────
test("BLOCK2：EN + 长 session_id + 6 条纸条，摘要恒 ≤1400 字符", () => {
  const longId = "sess-" + "s".repeat(200);
  const items = Array.from({ length: 6 }, (_, i) => ({
    id: `202612140400.${String(i).padStart(16, "0")}`, created_at: "2026-12-14T04:00:00.000+08:00",
    source: { harness: "dsh", session_id: longId, actor: `agent:${longId}`, verified: true, auth_basis: "dsh-session-bound" },
    target: { goal: "g-661", action: "dispatch", payload: {} }, reason: "r".repeat(300),
  })) as never[];
  for (const lang of ["en", "zh"] as const) {
    const d = renderRequestDigest(items, lang);
    assert.ok(d.text.length <= REQUEST_DELIVER_MAX_CHARS, `[${lang}] 必须 ≤ ${REQUEST_DELIVER_MAX_CHARS}（实得 ${d.text.length}）`);
    assert.ok(d.delivered >= 1, `[${lang}] 至少投递 1 条`);
    assert.ok(d.delivered <= REQUEST_DELIVER_MAX_ITEMS, `[${lang}] 不超过条数上限`);
  }
});

test("BLOCK2：模糊扫描（语言 × session_id 长度 × reason 长度 × 条数）恒不超限", () => {
  let worst = 0;
  for (const lang of ["zh", "en"] as const) {
    for (const sidLen of [1, 20, 80, 200, 900]) {
      for (const rlen of [0, 50, 100, 300, 2000]) {
        for (const n of [1, 2, 5, 6, 20]) {
          const sid = "s".repeat(sidLen);
          const items = Array.from({ length: n }, (_, i) => ({
            id: `202612140400.${String(i).padStart(16, "0")}`, created_at: "2026-12-14T04:00:00.000+08:00",
            source: { harness: "dsh", session_id: sid, actor: `agent:${sid}`, verified: true, auth_basis: "dsh-session-bound" },
            target: { goal: `g-${i}`, action: "dispatch", payload: {} }, reason: "r".repeat(rlen),
          })) as never[];
          const d = renderRequestDigest(items, lang);
          worst = Math.max(worst, d.text.length);
          assert.ok(d.text.length <= REQUEST_DELIVER_MAX_CHARS, `超限：lang=${lang} sid=${sidLen} reason=${rlen} n=${n} → ${d.text.length}`);
          assert.ok(d.delivered >= 1, `空投递：lang=${lang} sid=${sidLen} reason=${rlen} n=${n}`);
        }
      }
    }
  }
  assert.ok(worst > 0);
});

// ── BLOCK#2（第 4 轮）：摘要尾注不得指向已删除的 HTTP 接口 ──────────────────────
test("BLOCK#2：摘要尾注引导 graph_claim_request / graph_ack_request，绝不含已删除的 HTTP 路由", () => {
  const items = [summary("202612140400.7777777777777777")];
  for (const lang of ["zh", "en"] as const) {
    const { text } = renderRequestDigest(items, lang);
    assert.ok(text.includes("graph_claim_request"), `[${lang}] 必须引导 graph_claim_request`);
    assert.ok(text.includes("graph_ack_request"), `[${lang}] 必须引导 graph_ack_request`);
    assert.ok(!/requests\/claim/.test(text), `[${lang}] 不得再出现已删除的 /requests/claim`);
    assert.ok(!/requests\/ack/.test(text), `[${lang}] 不得再出现已删除的 /requests/ack`);
    assert.ok(!/`\/ack`/.test(text), `[${lang}] 不得出现裸 /ack 指引`);
  }
});

test("BLOCK#2：改文案后 1,400 字符硬钳在 250 组合模糊扫描下仍成立", () => {
  let worst = 0;
  for (const lang of ["zh", "en"] as const) {
    for (const sidLen of [1, 20, 80, 200, 900]) {
      for (const rlen of [0, 50, 100, 300, 2000]) {
        for (const n of [1, 2, 5, 6, 20]) {
          const sid = "s".repeat(sidLen);
          const items = Array.from({ length: n }, (_, i) => ({
            id: `202612140400.${String(i).padStart(16, "0")}`, created_at: "2026-12-14T04:00:00.000+08:00",
            source: { harness: "dsh", session_id: sid, actor: `agent:${sid}`, verified: true, auth_basis: "dsh-session-bound" },
            target: { goal: `g-${i}`, action: "dispatch", payload: {} }, reason: "r".repeat(rlen),
          })) as never[];
          const d = renderRequestDigest(items, lang);
          worst = Math.max(worst, d.text.length);
          assert.ok(d.text.length <= REQUEST_DELIVER_MAX_CHARS, `超限：lang=${lang} sid=${sidLen} reason=${rlen} n=${n} -> ${d.text.length}`);
          assert.ok(d.delivered >= 1, `空投递：lang=${lang} sid=${sidLen} reason=${rlen} n=${n}`);
        }
      }
    }
  }
  assert.ok(worst > 0);
});
