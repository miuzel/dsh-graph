/**
 * g-661：看板纸条（request notes）在 **DSH 插件侧**的消费运行时。
 *
 * 落位理由：本轮询/投递节奏是纯策略（timers + 时钟 + 上限），与宿主事件面解耦后可在
 * `tmp/` 外的纯 Node 单测里用**假时钟**逐毫秒断言（判据 3/4 要求「全部有可观测断言」）。
 * 宿主（`dsh-graph-host/index.js`）只负责两件事：把 `onEvent("agent/status")` 的
 * running/idle 转成本模块的 `noteStatus()`，以及提供 `send()` 与 `agents` 查询。
 *
 * 单一真源铁律（判据 1/5）：纸条的**存储、格式、哈希/HMAC、三态目录、事件先行状态机**
 * 全部在 `core/requests.ts`。本模块**不拼 frontmatter、不算哈希、不碰 `.dsh-graph/requests/`
 * 文件**，只调用 `RequestAuthority` 的公开方法。它是「什么时候去看」的策略层，不是第二套存储。
 *
 * 轮询节奏（设计 §8.2）：
 *   · `running` 期间**零扫描**（`noteStatus("running")` 直接取消一切待执行 timer）；
 *   · `running → idle` 后 `2s` 防抖（合并连续工具子回合抖动）；
 *   · 相邻两次磁盘扫描 **≥ 15s** 最小冷却硬下限（禁止 1–5s 高频轮询）；
 *   · 持续空闲 `30s → 60s → 120s → 300s` 指数退避（上限 300s）；
 *   · 同进程写纸条后 `dirty = true` 零延迟唤醒，但仍过防抖与冷却。
 *
 * 投递（设计 §8.2 第 3 条）：单次 ≤ 5 条、总长硬限 1,400 字符、同一 `request_id` 未变动时
 * ≥ 10 分钟才重复提醒。投递**仅为提示**——纸条永不自动执行（判据 8）。
 *
 * 一切异常在此吞掉并留结构化 stderr：轮询失败绝不影响工具面、看板与既有生命周期
 * （判据 7「不误伤其他功能」）。
 */
import type { RequestSummary } from "./requests.ts";

/** `running → idle` 后的防抖窗口（ms）。 */
export const REQUEST_POLL_DEBOUNCE_MS = 2_000;
/** 相邻两次磁盘扫描的最小冷却（ms）——**硬下限**，dirty 唤醒也不得突破。 */
export const REQUEST_POLL_MIN_COOLDOWN_MS = 15_000;
/** 持续空闲的指数退避阶梯（ms）；最后一项为上限。 */
export const REQUEST_POLL_BACKOFF_MS = Object.freeze([30_000, 60_000, 120_000, 300_000]);
/** 同一纸条未变动时的重复提醒最小间隔（ms）。 */
export const REQUEST_NOTIFY_COOLDOWN_MS = 600_000;
/** 单次投递的条数上限。 */
export const REQUEST_DELIVER_MAX_ITEMS = 5;
/** 单次投递的总长硬限（字符）。 */
export const REQUEST_DELIVER_MAX_CHARS = 1_400;
/** 单条 `reason` 的截断上限（字符）。 */
export const REQUEST_REASON_MAX_CHARS = 100;
/** 单条渲染的硬上限（字符）。 */
export const REQUEST_ITEM_MAX_CHARS = 240;
/** `close()` 时内存密钥清零（由 core RequestAuthority 完成；此处只保留语义常量供断言）。 */
export const REQUEST_SECRET_WIPED_ON_CLOSE = true;

export type PollerStatus = "running" | "idle" | "unknown";
export type PollTimer = ReturnType<typeof setTimeout>;
/**
 * 一次投递尝试的**明确结果**（g-661 BLOCK 1）。
 *
 * 用枚举而非 boolean 的原因：`false` 把「本来就不该再提醒」（suppressed_cooldown）、
 * 「没主管可投」（no_supervisor）与「真失败」（send_failed）混成一类，导致 `scanOnce`
 * 一律按 2s 快速重试 ⇒ 经 15s 冷却钳位后变成**永久的 15s 高频扫盘**，指数退避完全失效。
 * 三者必须走不同节奏：只有真失败才快速重试，其余一律回到正常退避。
 */
export type DeliveryOutcome = "delivered" | "suppressed_cooldown" | "no_supervisor" | "send_failed";

export type RequestPollDeps = {
  /** g-723：该 root 的纸条模块是否开启（未提供 ⇒ 按开启，保持既有行为）。关闭时不布防/不扫描/不投递。 */
  isEnabled?: (root: string) => boolean;
  /** 当前 root 的权威实例（构造失败期返回 null ⇒ 本 root 不轮询）。 */
  authorityOf: (root: string) => { listVerifiedRequests: (fp: string) => { pending: RequestSummary[]; diagnostics: Record<string, number> }; rootFingerprint: string } | null;
  /** 该 root 的已登记主管会话 id（`readSupervisorSession`）；无主管 ⇒ 不轮询。 */
  readSupervisorSession: (root: string) => string | null;
  /** 该 root 的 live 主管 Agent（供 `send`）。查不到 ⇒ 本次不投递（下次再试）。 */
  supervisorOf: (root: string, sid: string) => { send?: (message: unknown, mode: string, force: boolean) => unknown } | null;
  /** 构造一条真实宿主可接受的 UserMessage（宿主提供 `createCareUserMessage` 同款形状）。 */
  makeMessage: (input: { text: string; source: Record<string, unknown> }) => unknown;
  /** 显式当前时间（默认 Date.now）。 */
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => PollTimer;
  clearTimeoutFn?: (handle: PollTimer) => void;
  /** 结构化诊断输出（默认写 stderr；测试可注入）。 */
  log?: (line: string) => void;
  /** 提示语言（zh/en），仅影响注入文案。 */
  lang?: () => "zh" | "en";
};

type RootState = {
  root: string;
  status: PollerStatus;
  timer: PollTimer | null;
  timerDueAt: number | null;
  /** 已执行过的最后一次扫描**结束**时刻（冷却基准；空则尚未扫过）。 */
  lastScanAt: number | null;
  /** 退避档位下标（0..3）。 */
  backoffIndex: number;
  /** 回合结束后的防抖到期时刻（未结束为 null）。 */
  debounceReadyAt: number | null;
  dirty: boolean;
  /** request_id → 上次投递时刻 + 上次投递时的内容指纹（变动即允许立刻再提醒）。 */
  notified: Map<string, { at: number; fingerprint: string }>;
  lastError: string | null;
  lastScanPending: number;
  lastDelivered: number;
  /** 上一次投递尝试的结果（诊断用；未投递过为 null）。 */
  lastOutcome: DeliveryOutcome | null;
};

const clamp = (text: unknown, max: number) => {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1))}…`;
};

/** `payload.intent` 的字符集与长度上限（`polish` / `dispatch` / `review` / `nudge` 等标识符）。 */
const INTENT_MAX_CHARS = 32;
const INTENT_CHARSET = /[^A-Za-z0-9_.:-]+/g;

/**
 * 收敛结构化意图为一个**单行安全标识符**（g-667 返工非阻塞项 1）。
 *
 * `intent` 会被插值进唤醒摘要的单行条目，因此必须满足：① 无任何空白/换行（杜绝注入伪造条目）；
 * ② 只保留标识符字符（`[A-Za-z0-9_.:-]`，其余一律替换为 `_`）；③ 长度 ≤ 32。
 * 收敛后仍可能为空（原值全是非法字符）⇒ 返回 null，按「普通纸条」呈现而不是留一个空占位。
 * 本函数**只做显示收敛**，绝不改变纸条自身状态、也绝不触发任何动作（纸条永不自动执行）。
 */
export function sanitizeIntent(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const collapsed = raw.replace(/\s+/g, " ").trim().replace(INTENT_CHARSET, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  if (!collapsed) return null;
  return collapsed.length <= INTENT_MAX_CHARS ? collapsed : collapsed.slice(0, INTENT_MAX_CHARS);
}

/** 纸条的**内容指纹**：任一关键字段变了 ⇒ 视为新纸条（允许立刻再提醒）。 */
export function requestFingerprint(summary: RequestSummary): string {
  return [summary.id, summary.created_at, summary.source?.session_id ?? "", summary.source?.verified === true ? "v" : "u",
    summary.target?.goal ?? "", summary.target?.action ?? "", summary.reason ?? ""].join("\u0000");
}

/**
 * 渲染单条投递行（≤ 240 字符，含 id/goal/action/来源/意图/理由摘要）。
 * 「不丢关键字段」：id、action、goal、可信度、**结构化意图 intent**、理由摘要在超长时**逐项保留**，
 * 只截断理由正文。
 *
 * g-667：`payload.intent`（polish / dispatch）是看板快捷按钮写进来的**结构化请求**——
 * 主管据此判断「这是要我做润色/派发」而不是普通纸条。它是**请求不是命令**，故这里只如实呈现，
 * 不在本模块触发任何动作（纸条永不自动执行）。
 */
export function renderRequestItem(summary: RequestSummary, lang: "zh" | "en" = "zh"): string {
  const verified = summary.source?.verified === true;
  const session = summary.source?.session_id ?? "unknown";
  const actor = summary.source?.actor ?? "unknown";
  const origin = verified ? `${actor}（session=${session}）` : `${actor}（${lang === "en" ? "unverified" : "未验证"} session=${session}）`;
  const goal = summary.target?.goal ?? (lang === "en" ? "(no goal)" : "（无目标）");
  const action = summary.target?.action ?? "note";
  // 注入边界（g-667 返工非阻塞项 1）：`payload.intent` 由**看板前端**写入，是不可信输入，
  // 与 `reason` 一样必须先折叠空白并收敛字符集，否则 `intent: "polish\n- INJECTED_LINE"` 会在
  // 唤醒摘要里注入一条**真实换行**，伪装成摘要自身的条目（提示注入面）。
  const intent = sanitizeIntent((summary.target?.payload as Record<string, unknown> | undefined)?.intent);
  const head = `- \`${summary.id}\` [${action}]${intent ? ` ${lang === "en" ? "intent" : "意图"}=${intent}` : ""} goal=${goal} ${lang === "en" ? "from" : "来自"} ${origin}`;
  const tail = `${lang === "en" ? "reason" : "理由"}：${clamp(summary.reason, REQUEST_REASON_MAX_CHARS)}`;
  const line = `${head} — ${tail}`;
  return line.length <= REQUEST_ITEM_MAX_CHARS ? line : `${line.slice(0, REQUEST_ITEM_MAX_CHARS - 1)}…`;
}

/**
 * 渲染整份投递正文：≤ 5 条、≤ 1,400 字符硬限。
 *
 * 超限时**按条丢弃尾部**并显式写出「其余 N 条请查收」——绝不因截断而让主管以为只有这几条。
 * 单条已保证携带 id/action/goal/来源/理由摘要（关键字段不丢）。
 */
export function renderRequestDigest(items: RequestSummary[], lang: "zh" | "en" = "zh"): { text: string; delivered: number; omitted: number } {
  const head = lang === "en"
    ? "Board request notes awaiting the supervisor (these are **intent notices only**: do not auto-execute; decide on your own)."
    : "看板纸条待主管查收（**仅为待办意图提示，永不自动执行**；是否处理、如何处理由主管自主决定）。";
  const foot = lang === "en"
    ? "To act, call `graph_claim_request` (todo→doing) then `graph_ack_request` (doing→done); leaving it in `todo/` is a valid decision."
    : "如需处理，调用 `graph_claim_request` 领用（todo→doing）、再调 `graph_ack_request` 结单（doing→done）；不处理也可，留在 `todo/` 是合法决定。";
  const budget = REQUEST_DELIVER_MAX_CHARS - head.length - foot.length - 4;
  const lines: string[] = [];
  let used = 0;
  let delivered = 0;
  for (const item of items.slice(0, REQUEST_DELIVER_MAX_ITEMS)) {
    const line = renderRequestItem(item, lang);
    if (used + line.length + 1 > budget) break;
    lines.push(line);
    used += line.length + 1;
    delivered += 1;
  }
  // 保证至少投递 1 条（即使单条超预算也给出首条的真实前缀——关键字段在最前面）。
  if (!delivered && items.length) {
    const first = renderRequestItem(items[0], lang);
    lines.push(first.slice(0, Math.max(40, budget - 1)));
    delivered = 1;
  }
  const omitted = items.length - delivered;
  const rest = omitted > 0
    ? (lang === "en" ? `\n(+${omitted} more pending; digest truncated by size)` : `\n（另有 ${omitted} 条待查收，已按体量截断）`)
    : "";
  // 硬上限兜底（BLOCK 2）：上面的预算未扣除 `rest` 尾注，且头尾文案/语言/单条上限都可能变化，
  // 因此**最后再无条件钳一次**——绝不让任意输入突破 REQUEST_DELIVER_MAX_CHARS。
  // 先尝试带 rest 的完整形态；超限则逐条丢弃尾部并把弃掉的条数并回 rest；仍超限则硬截断正文。
  const build = (kept: number) => {
    const dropped = items.length - kept;
    const tail = dropped > 0
      ? (lang === "en" ? `\n(+${dropped} more pending; digest truncated by size)` : `\n（另有 ${dropped} 条待查收，已按体量截断）`)
      : "";
    return { text: `${head}\n${lines.slice(0, kept).join("\n")}${tail}\n${foot}`, kept, dropped };
  };
  let kept = delivered;
  let built = build(kept);
  while (built.text.length > REQUEST_DELIVER_MAX_CHARS && kept > 1) {
    kept -= 1;
    built = build(kept);
  }
  // 单条都放不下（极端长文案）⇒ 对**正文行**做硬截断，保证 total ≤ 上限且保留头部关键信息。
  // 算术：总长 = head + "\n" + 正文 + "\n" + foot（+ tail 若还有未投递条目）。
  // 上一版把 `head.length` 也加进 bodyBudget 再拼接 head，等于重复计入；且丢了 tail。此处按分量重算。
  let text = built.text;
  if (text.length > REQUEST_DELIVER_MAX_CHARS) {
    const dropped = items.length - built.kept; // 仍要如实告知还有几条
    const tail = dropped > 0
      ? (lang === "en" ? `\n(+${dropped} more pending; digest truncated by size)` : `\n（另有 ${dropped} 条待查收，已按体量截断）`)
      : "";
    // 可用正文预算 = 上限 − (head + 2×换行 + tail + foot + 省略号)
    const overhead = head.length + foot.length + tail.length + 3 /* \n \n … */ + 1;
    const bodyBudget = Math.max(24, REQUEST_DELIVER_MAX_CHARS - overhead);
    const body = lines[0].length <= bodyBudget
      ? lines[0]
      : `${lines[0].slice(0, Math.max(1, bodyBudget - 1))}…`;
    text = `${head}\n${body}${tail}\n${foot}`;
    // 最后一道保险：仍超限则硬截（保留头部关键信息）。
    if (text.length > REQUEST_DELIVER_MAX_CHARS) text = text.slice(0, REQUEST_DELIVER_MAX_CHARS);
  }
  return { text, delivered: built.kept, omitted: items.length - built.kept };
}

/**
 * 写入前门禁（DSH 插件形态；**g-668 起口径变更**）—— **纯判定，不落盘**。
 *
 * 只拦**真错误**（缺一即拒）：
 *   ① 权威可用（插件进程内有该 root 的 `RequestAuthority`）；
 *   ② 权威的 `root_fingerprint` 与调用方本地独立计算的指纹**一致**（防止错根落盘）。
 *
 * **g-668 移除**：原先「无活跃已登记主管 ⇒ 409 `supervisor_not_bound`」。负责人 2026-12-15 裁定
 * 纸条是**持久化投递载体**，不是需要实时握手的消息队列：没有主管在线 ≠ 丢失，只是延迟送达
 * （用户可到 TUI 提醒主管提取），因此改为**照写 + 提示**。`supervisorSession` 仅用于把
 * `supervisorBound` 提示口径回报给 UI（见返回值 `supervisorBound`），**不再**决定放行与否。
 *
 * 安全底线未松动：纸条永不被自动执行；`graph_resolve_accept` / `transition → delivered` 仍由
 * 消费侧 Human Gate 拦截，与本门禁无关。
 */
export function checkRequestWriteGate(input: {
  authorityFingerprint: string | null;
  expectedRootFingerprint: string;
  supervisorSession: string | null;
  lang?: "zh" | "en";
}): { ok: true; supervisorBound: boolean } | { ok: false; code: "E_FORBIDDEN" | "E_NOT_INITIALIZED"; reason: string; message: string } {
  const lang = input.lang ?? "zh";
  const zh = lang !== "en";
  if (!input.authorityFingerprint) {
    return {
      ok: false, code: "E_NOT_INITIALIZED", reason: "request_authority_unavailable",
      message: zh
        ? "纸条通道不可用：当前工作区尚未初始化看板（缺 events.jsonl），插件进程内无纸条权威。请先初始化看板后重试。"
        : "Request channel unavailable: this workspace has no initialized board (missing events.jsonl), so the plugin holds no request authority.",
    };
  }
  if (input.authorityFingerprint !== input.expectedRootFingerprint) {
    return {
      ok: false, code: "E_FORBIDDEN", reason: "root_fingerprint_mismatch",
      message: zh
        ? `纸条写入被拒：调用方本地计算的根指纹 ${input.expectedRootFingerprint} 与插件权威 ${input.authorityFingerprint} 不一致（错根误投）。`
        : `Request rejected: caller root fingerprint ${input.expectedRootFingerprint} does not match plugin authority ${input.authorityFingerprint}.`,
    };
  }
  // g-668：无主管在线不再是拒绝条件 —— 纸条照写，由 UI 如实提示「需人工提醒主管提取」。
  return { ok: true, supervisorBound: Boolean(input.supervisorSession) };
}

/**
 * 创建纸条轮询运行时（宿主 apply 内使用；测试注入假时钟/假定时器/假权威）。
 *
 * 生命周期：`noteStatus` 接收真实回合状态；`markDirty` 由同进程写纸条后调用；
 * `dispose()` 清空全部 timer 与内存表（不触碰权威——权威由宿主另行 `close()`）。
 */
export function createRequestPoller(deps: RequestPollDeps) {
  const now = deps.now ?? (() => Date.now());
  const setTimeoutFn = deps.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimeoutFn = deps.clearTimeoutFn ?? ((h: PollTimer) => clearTimeout(h));
  const log = deps.log ?? ((line: string) => { try { process.stderr.write(`${line}\n`); } catch { /* 忽略 */ } });
  const langOf = deps.lang ?? (() => "zh" as const);
  const enabledFor = (root: string): boolean => {
    try { return deps.isEnabled ? deps.isEnabled(root) !== false : true; } catch { return false; }
  };
  const states = new Map<string, RootState>();
  let disposed = false;
  const audit = { scans: 0, deliveries: 0, sendFailures: 0, capabilityErrors: 0 };

  const stateOf = (root: string): RootState => {
    let s = states.get(root);
    if (!s) {
      s = { root, status: "unknown", timer: null, timerDueAt: null, lastScanAt: null, backoffIndex: 0, debounceReadyAt: null,
        dirty: false, notified: new Map(), lastError: null, lastScanPending: 0, lastDelivered: 0, lastOutcome: null };
      states.set(root, s);
    }
    return s;
  };
  const clearTimer = (s: RootState) => {
    if (s.timer === null) return;
    try { clearTimeoutFn(s.timer); } catch { /* 忽略 */ }
    s.timer = null;
    s.timerDueAt = null;
  };
  const backoffOf = (index: number) => REQUEST_POLL_BACKOFF_MS[Math.min(index, REQUEST_POLL_BACKOFF_MS.length - 1)];

  const schedule = (s: RootState, delay: number) => {
    if (disposed) return;
    if (!enabledFor(s.root)) { clearTimer(s); return; } // g-723：模块关闭 ⇒ 不装 timer
    clearTimer(s);
    const at = now() + Math.max(0, delay);
    s.timerDueAt = at;
    s.timer = setTimeoutFn(() => { s.timer = null; s.timerDueAt = null; runScan(s); }, Math.max(0, delay));
    try { (s.timer as { unref?: () => void })?.unref?.(); } catch { /* 忽略 */ }
  };

  /** 计算「现在能不能立刻扫」；不能则给出距下一次的等待毫秒（冷却与防抖都要满足）。 */  const gateDelay = (s: RootState): number => {
    const t = now();
    const waits: number[] = [];
    if (s.debounceReadyAt !== null && t < s.debounceReadyAt) waits.push(s.debounceReadyAt - t);
    if (s.lastScanAt !== null) {
      const cooled = s.lastScanAt + REQUEST_POLL_MIN_COOLDOWN_MS - t;
      if (cooled > 0) waits.push(cooled);
    }
    return waits.length ? Math.max(...waits) : 0;
  };

  /** 安排一次「尽快扫描」：遵守防抖 + 冷却硬下限；被推迟时**不消耗**退避档位。 */
  const scheduleSoon = (s: RootState) => {
    if (disposed) return;
    if (s.status === "running") { clearTimer(s); return; } // running 期间零扫描
    const wait = gateDelay(s);
    schedule(s, wait);
  };

  /**
   * 执行一次真实扫描（已通过全部门禁）。返回值为「下一次延迟」的**建议**：
   * 冷却基准由调用方在 `finally` 里按**扫描结束时刻**写入，故这里绝不自行排程。
   */
  const scanOnce = (s: RootState): number => {
    s.dirty = false;
    audit.scans += 1;

    let pending: RequestSummary[] = [];
    try {
      const authority = deps.authorityOf(s.root);
      if (!authority) { s.lastError = "authority_unavailable"; pending = []; }
      else {
        const listed = authority.listVerifiedRequests(authority.rootFingerprint);
        pending = listed.pending;
        const diag = listed.diagnostics ?? {};
        const rejected = Object.entries(diag).filter(([k, v]) => (k.startsWith("rejected_") || k === "invalidated_by_restart") && v > 0);
        if (rejected.length) {
          // 「旧纸条作废可观察」：重启轮换后签名失效的条目在此显式留痕（不静默）。
          s.lastError = null;
          log(`[dsh-graph-host] 纸条校验拒绝 ${rejected.map(([k, v]) => `${k}=${v}`).join(" ")}（root=${s.root}）`);
        }
        s.lastError = null;
      }
    } catch (e) {
      // 权威内部错误（锁/IO）：绝不影响其他功能，只记一次诊断并回到退避。
      s.lastError = String((e as Error)?.message ?? e).slice(0, 160);
      audit.capabilityErrors += 1;
      log(`[dsh-graph-host] 纸条轮询失败（已降级，不影响看板与工具）：${s.lastError}`);
      pending = [];
    }
    s.lastScanPending = pending.length;

    /** 正常退避：按当前档位排下一次，然后递增（30s→60s→120s→300s，封顶）。 */
    const backoffNext = () => {
      const delay = backoffOf(s.backoffIndex);
      s.backoffIndex = Math.min(s.backoffIndex + 1, REQUEST_POLL_BACKOFF_MS.length - 1);
      return delay;
    };

    if (!pending.length) {
      // 持续空闲 ⇒ 正常退避（30s→60s→120s→300s）。
      return backoffNext();
    }

    const outcome = deliver(s, pending);
    s.lastOutcome = outcome;
    // 有待办（无论是否刚投递）⇒ 用最保守档位再补偿：等主管处理，保持低频。
    // 注意：这里先推进到最保守档，再由 backoffNext 决定「本次等待」——第一次投递成功后等 300s。
    if (outcome === "delivered") {
      s.backoffIndex = REQUEST_POLL_BACKOFF_MS.length - 1;
      return backoffOf(s.backoffIndex);
    }
    // suppressed_cooldown（10 分钟防重入内）与 no_supervisor（无主管/主管晚到）
    // ⇒ **正常退避**，绝不是 2s 快速重试（BLOCK 1：那会经 15s 冷却钳位变成永久 15s 扫盘）。
    if (outcome === "suppressed_cooldown" || outcome === "no_supervisor") return backoffNext();
    // send_failed（真失败）⇒ 也走退避，只是从当前档起算；禁止无限 15s 轮询。
    return backoffNext();
  };

  /** 读当前回合状态（经函数读到，避免 TS 对同一变量的跨调用窄化）。 */
  const statusNow = (s: RootState): PollerStatus => s.status;

  const runScan = (s: RootState) => {
    if (disposed) return;
    // g-723：模块关闭 ⇒ 取消定时器、不扫描、不投递、不再排程（重新开启由 arm/noteStatus 恢复）。
    if (!enabledFor(s.root)) { clearTimer(s); return; }
    // running 期间绝不扫描（即使 timer 因竞态触发也要再判一次）——判据 1「不打断进行中的回合」。
    if (statusNow(s) === "running") { clearTimer(s); return; }
    // 硬门禁：任何路径（含 dirty 唤醒与 timer 抖动）都不得突破防抖与冷却。
    if (gateDelay(s) > 0) { scheduleSoon(s); return; }
    let next = REQUEST_POLL_BACKOFF_MS[0];
    try {
      next = scanOnce(s);
    } catch (e) {
      // scanOnce 已自行捕获权威异常；此处是最后一道兜底——绝不让轮询异常冒泡到宿主事件循环。
      s.lastError = String((e as Error)?.message ?? e).slice(0, 160);
      audit.capabilityErrors += 1;
      next = REQUEST_POLL_BACKOFF_MS[0];
    } finally {
      // 冷却基准 = 扫描**结束**时刻 ⇒ 相邻两次扫描的真实间隔必 ≥ 15s（含扫描自身耗时）。
      s.lastScanAt = now();
    }
    // 扫描期间主管可能已转 running（新回合开始）⇒ 此时绝不排程下一次。
    // 用函数读取以绕开 TS 对 `scanOnce` 调用前后状态的错误窄化（deliver 里可能触发重入）。
    if (disposed || statusNow(s) === "running") { clearTimer(s); return; }
    schedule(s, next);
  };

  /**
   * 投递一次摘要；返回**明确结果枚举**（见 `DeliveryOutcome`）。10 分钟防重入 + 条数/长度硬限在此集中实现。
   */
  const deliver = (s: RootState, pending: RequestSummary[]): DeliveryOutcome => {
    if (!enabledFor(s.root)) return "no_supervisor";
    const sid = (() => { try { return deps.readSupervisorSession(s.root); } catch { return null; } })();
    if (!sid) return "no_supervisor"; // 无已登记主管 ⇒ 不投递（写入侧另有门禁）
    const t = now();
    const fresh = [];
    for (const item of pending) {
      const fp = requestFingerprint(item);
      const prior = s.notified.get(item.id);
      if (prior && prior.fingerprint === fp && t - prior.at < REQUEST_NOTIFY_COOLDOWN_MS) continue;
      fresh.push(item);
    }
    // 全部都在 10 分钟防重入窗口内 ⇒ **已提醒过**，回到正常退避即可，绝不快速重试。
    if (!fresh.length) return "suppressed_cooldown";
    const agent = (() => { try { return deps.supervisorOf(s.root, sid); } catch { return null; } })();
    // 主管已登记但 Agent 尚不可解析（晚到 / 重建中）⇒ 按正常退避等，不刷屏。
    if (!agent || typeof agent.send !== "function") return "no_supervisor";
    const lang = langOf();
    const digest = renderRequestDigest(fresh, lang);
    const source = Object.freeze({
      kind: "dsh-graph-request",
      form: "notice",
      summary: `board request notes: ${digest.delivered} pending`,
      workspaceRoot: s.root,
      supervisorSession: sid,
      requestIds: fresh.slice(0, digest.delivered).map((r) => r.id),
    });
    let message: unknown;
    try { message = deps.makeMessage({ text: digest.text, source }); }
    catch { audit.sendFailures += 1; return "send_failed"; }
    let sent: unknown;
    try { sent = agent.send(message, "next-turn", true); }
    catch { audit.sendFailures += 1; log(`[dsh-graph-host] 纸条投递失败（send 抛错，root=${s.root}）`); return "send_failed"; }
    if (sent === false) { audit.sendFailures += 1; return "send_failed"; }
    // 公开契约：send 返回 void ⇒ 只记 queued，绝不当作主管已处理。
    for (const item of fresh.slice(0, digest.delivered)) s.notified.set(item.id, { at: t, fingerprint: requestFingerprint(item) });
    s.lastDelivered = digest.delivered;
    audit.deliveries += 1;
    return "delivered";
  };

  return {
    /** 真实回合状态输入（宿主 `onEvent("agent/status")` 转发；含主管会话判定由宿主完成）。 */
    noteStatus(root: string, status: PollerStatus) {
      if (disposed || !root) return;
      if (!enabledFor(root)) { if (states.has(root)) clearTimer(stateOf(root)); return; }
      const s = stateOf(root);
      const prev = s.status;
      s.status = status;
      if (status === "running") {
        // running 期间零扫描：取消一切待执行 timer 与防抖。
        clearTimer(s);
        s.debounceReadyAt = null;
        return;
      }
      if (status !== "idle") return;
      if (prev !== "running" && prev !== "idle") return; // unknown → idle：没有「回合结束」信号，等显式 arm
      // running → idle（或 idle 复报）：2s 防抖后扫一次；冷却硬下限另行叠加。
      s.debounceReadyAt = now() + REQUEST_POLL_DEBOUNCE_MS;
      s.backoffIndex = 0;
      scheduleSoon(s);
    },
    /** 同进程写纸条后的零延迟唤醒（仍过防抖与冷却）。 */
    markDirty(root: string) {
      if (disposed || !root) return;
      if (!enabledFor(root)) { if (states.has(root)) clearTimer(stateOf(root)); return; }
      const s = stateOf(root);
      s.dirty = true;
      s.backoffIndex = 0;
      if (s.status === "running") { clearTimer(s); return; }
      scheduleSoon(s);
    },
    /** 主管认领/切换后布防（幂等：一 root 单 timer）。running 期间只记录状态、不排程。 */
    arm(root: string, status: PollerStatus = "idle") {
      if (disposed || !root) return;
      if (!enabledFor(root)) { if (states.has(root)) clearTimer(stateOf(root)); return; }
      const s = stateOf(root);
      s.status = status;
      if (status === "running") { clearTimer(s); s.debounceReadyAt = null; return; }
      if (status !== "idle") return;
      if (s.debounceReadyAt === null) s.debounceReadyAt = now() + REQUEST_POLL_DEBOUNCE_MS;
      scheduleSoon(s);
    },
    /** 卸载/主管切换：停该 root 的全部 timer（保留已投递记录，避免卸载重挂刷屏）。 */
    disarm(root: string) { if (states.has(root)) clearTimer(stateOf(root)); },
    /** 只读观测面（测试与诊断使用；绝不装 timer）。 */
    inspect(root: string) {
      const s = states.get(root);
      if (!s) return null;
      return { status: s.status, timerDueAt: s.timerDueAt, lastScanAt: s.lastScanAt, backoffIndex: s.backoffIndex,
        debounceReadyAt: s.debounceReadyAt, dirty: s.dirty, lastError: s.lastError,
        lastScanPending: s.lastScanPending, lastDelivered: s.lastDelivered, lastOutcome: s.lastOutcome,
        notifiedCount: s.notified.size };
    },
    audit() { return { ...audit }; },
    dispose() {
      disposed = true;
      for (const s of states.values()) clearTimer(s);
      states.clear();
    },
  };
}

export type RequestPoller = ReturnType<typeof createRequestPoller>;
