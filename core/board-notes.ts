/**
 * g-667：看板纸条的**只读投影**（三态列表 + 每张纸条处理到哪一步、被谁领用、被拒原因）。
 *
 * ——为什么在 core 而不在客户端 ——
 * 纸条的格式、签名（HMAC/内容哈希）与状态机都在 `core/requests.ts`（唯一真源，R-02）。
 * 若让浏览器/独立看板自己扫 `requests/*.md` 再拼 `events.jsonl`，就会长出**第二套解析**：
 * 验签口径、`request.claimed`→`request.acked` 的先后判定、被拒原因映射都可能与核心漂移。
 * 故这里只做两件事：
 *
 *   1. **验签**：调用 `RequestAuthority` 的**零副作用**只读方法 `inspectVerifiedRequests`
 *      （校验 token / content_hash / root 指纹，口径与写通道逐字相同，但**绝不**追加事件或移动文件）；
 *   2. **折叠事件**：把 `request.*` 事件按 id 折叠成「当前步骤 + 领用人 + 裁决 + 拒绝原因」，
 *      状态归类只认事件流（文件在哪个目录只当诊断，不当状态）。
 *
 * 安全边界（g-667 判据 11 + 返工 BLOCKER#4）：本模块**只读**，从来不领用/结单/执行/判死；
 * 「对篡改文件记 `request.rejected`」只发生在写通道（消费/认领/GC），**绝不**在只读 GET 里发生 ——
 * 否则一次页面刷新就能改写审计链。`intent` 只是请求不是命令。
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import { readEvents, type GraphEvent } from "./events.ts";
import { readSupervisorSession } from "./ops.ts";
import { RequestAuthority, RequestError, requestRootFingerprint } from "./requests.ts";

/**
 * 进程级共享权威登记表（root → 实例）。
 *
 * ——为什么必须共享（真实语义，不是为测试开的后门）——
 * `RequestAuthority` 的签名密钥只在内存里，`close()` 后写 `stopped_at` 即**不可再用**：此后凡由它
 * 签署、尚未结单的纸条一律被判 `invalidated_by_restart`（这是正确的安全语义）。而看板载荷是**每次
 * 轮询都读**的投影，若每次都新建一个权威，就会每读一次「判死一批在途纸条」——那等于让 UI 把用户
 * 刚写的纸条自己作废。同理，「谁是在线主管」也由 `project.yaml` 的 `supervisor.session` 声明
 * （插件形态写入真实会话；服务形态登记其权威 id），投影必须尊重这个声明而不是自己造身份。
 *
 * 故：**每个 root 一个长生命周期权威**（与 `core/service/requests.ts#openServiceRequestChannel`、
 * 插件侧 `authorities` Map 同一形态），投影只复用它、不关闭它（由 `closeBoardNotes(root)` 停机时收）。
 */
const managers = new Map<string, { authority: RequestAuthority | null; error: string | null }>();

/**
 * g-667 修正：**投影绝不自己造权威**。
 *
 * `new RequestAuthority(root, kind)` 在构造期就会建立 `requests/`、`.authorities/` 并写一份租约文件
 * —— 那是**写副作用**。投影被 `boardPayload` 调用，而 `boardPayload` 挂在 `/api/goals` 这类**只读**
 * 端点上；一次只读请求凭空多出一个租约文件，直接违反了「只读端点零副作用」（g-623 F 矩阵当场判红）。
 *
 * 正确形态：权威的**所有者**是通道（`core/service/requests.ts` 的 `openServiceRequestChannel`、
 * 插件侧的 `authorities` Map）。它们把已有权威注册进来，投影只管复用：
 *   · 注册过 ⇒ 用它的验签结果（在途纸条不会被判死）；
 *   · 没注册 ⇒ 走**纯只读折叠**（不验 HMAC，只按事件流得三态 + 已归档计数），零写盘。
 * 所以本文件的职责边界是「读投影」，写入（归档）必须由调用方显式给出权威。
 */
function managerFor(root: string): { authority: RequestAuthority | null; error: string | null } {
  return managers.get(root) ?? { authority: null, error: null };
}

/**
 * 由通道所有者登记一个**长生命周期**权威（幂等：同 id 直接返回现值）。
 * 只登记、绝不关闭 —— 生命周期归通道所有。
 */
export function adoptChannelAuthority(root: string, authority: RequestAuthority): void {
  if (!authority || typeof authority.id !== "string") return;
  const key = canonicalKey(root);
  const hit = managers.get(key);
  if (hit?.authority?.id === authority.id) return;
  managers.set(key, { authority, error: null });
  projections.delete(key);
}

/** 取消登记（通道关闭时调用；不关闭权威本身）。 */
export function releaseChannelAuthority(root: string): void {
  const key = canonicalKey(root);
  managers.delete(key);
  projections.delete(key);
}

function canonicalKey(root: string): string {
  try { return realpathSync(resolve(root)); } catch { return resolve(root); }
}

/**
 * g-667：归档一张**已完成**纸条（单条或批量）。
 *
 * 只有两件事：交给共享权威 `archiveDoneRequest`（唯一实现：验签/事件先行/移动文件都在 core/requests.ts），
 * 然后**让缓存失效**（下一次读必然全量重算）。本函数**不提供**删除、不碰 `todo/`/`doing/`，
 * 也没有任何定时器 —— 只有显式调用才会归档。
 */
export function archiveBoardNotes(root: string, ids: string[], actor: string, reason = "manual_archive"): {
  archived: string[];
  skipped: Array<{ id: string; reason: string }>;
  unavailable: string | null;
} {
  if (!existsSync(join(root, "events.jsonl"))) return { archived: [], skipped: [], unavailable: "E_NOT_INITIALIZED" };
  const key = canonicalKey(root);
  const mgr = managerFor(key);
  // 归档是**写**操作：必须有通道登记过的权威（投影自己绝不造权威，见 `adoptChannelAuthority`）。
  if (!mgr.authority) return { archived: [], skipped: [], unavailable: "request_authority_unavailable" };
  const fp = requestRootFingerprint(root);
  const archived: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id) continue;
    try {
      const out = mgr.authority.archiveDoneRequest(id, actor, fp, reason) as { archived: boolean; reason?: string };
      if (out.archived) archived.push(id);
      else skipped.push({ id, reason: out.reason ?? "not_archived" });
    } catch (error) {
      skipped.push({ id, reason: error instanceof RequestError ? (error.reason ?? error.code) : "storage_unavailable" });
    }
  }
  projections.delete(key); // 目录集合变了 ⇒ 强制全量重算，杜绝旧缓存冒充新状态
  return { archived, skipped, unavailable: null };
}

/**
 * g-667 追加（负责人 2026-12-15，范围 B）：**作废**在途纸条（`todo/` / `doing/` → `requests/revoked/`）。
 *
 * 与 `archiveBoardNotes` 同一形态：唯一实现是共享权威的 `revokeRequest`（验签/移动原件/事件都在
 * `core/requests.ts`），本函数只做「批量 + 逐条如实回报 + 缓存失效」。
 *
 * 与归档的两点差别，都是本条需求的核心：
 *   · **作废进不了 `done/`**（已结单/已归档一律 `not_in_flight`）；g-671/g-674 起，已判拒
 *     （`request.rejected`）与已被回收（`request.gc_reclaimed`，未 acked）的纸条也允许作废：
 *     有原件（仍在 todo/doing）则移入 `requests/revoked/`，原件已被 GC 移除时只追加
 *     `request.revoked` 纯事件终态；
 *   · **多步确认在 UI 层**（`doing/` 至少二次确认并写明「该纸条已被 <actor> 领用，作废将强行中断」）；
 *     服务端仍是权威：哪怕 UI 被绕过，作废也只能作用于上述纸条，**绝不自动、绝不批量隐式**。
 */
export function revokeBoardNotes(root: string, ids: string[], actor: string, reason = "manual_revoke"): {
  revoked: string[];
  skipped: Array<{ id: string; reason: string }>;
  unavailable: string | null;
} {
  if (!existsSync(join(root, "events.jsonl"))) return { revoked: [], skipped: [], unavailable: "E_NOT_INITIALIZED" };
  const key = canonicalKey(root);
  const mgr = managerFor(key);
  // 作废是**写**操作：必须有通道登记过的权威（投影自己绝不造权威，见 `adoptChannelAuthority`）。
  if (!mgr.authority) return { revoked: [], skipped: [], unavailable: "request_authority_unavailable" };
  const fp = requestRootFingerprint(root);
  const revoked: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id) continue;
    try {
      const out = mgr.authority.revokeRequest(id, actor, fp, reason) as { revoked: boolean; reason?: string };
      if (out.revoked) revoked.push(id);
      else skipped.push({ id, reason: out.reason ?? "not_revoked" });
    } catch (error) {
      skipped.push({ id, reason: error instanceof RequestError ? (error.reason ?? error.code) : "storage_unavailable" });
    }
  }
  projections.delete(key); // 目录集合变了 ⇒ 强制全量重算，杜绝旧缓存冒充新状态
  return { revoked, skipped, unavailable: null };
}

/** 停机/卸载时清掉该 root 的登记与缓存（幂等；未知 root 静默忽略）。
 *  **不关闭**权威本身 —— 生命周期归通道所有者（`releaseChannelAuthority` 只解登记）。 */
export function closeBoardNotes(root: string): void {
  const key = canonicalKey(root);
  if (!managers.has(key)) { projections.delete(key); return; }
  managers.delete(key);
  projections.delete(key);
}

/** 诊断：当前登记表大小（测试与 `--check` 用，不改变判定）。 */
export function boardNotesManagerCount(): number {
  return managers.size;
}

/** 三态（与 `core/requests.ts` 的 `todo/doing/done` 目录一一对应）。 */
/**
 * 纸条所在的**泳道**（= 它在看板上被展示的那一组）。
 *
 * g-667 追加：`revoked` 是**只读历史桶**（原件在 `requests/revoked/`）。它不是操作泳道 ——
 * 但它必须是 `note.lane` 的取值之一，因为客户端按 `note.lane` 决定「给不给作废入口」；
 * 若这里仍报「原泳道 doing」，UI 就会在**已作废**的卡片上继续给作废按钮（实测到的缺陷）。
 * 原泳道信息另行保留在 `revocation.from`，不丢。
 */
export type NoteLane = "todo" | "doing" | "done" | "revoked";

/** 磁盘上真实存在的三态目录（`revoked/` 是作废原件的存放处，**不是**参与扫描的泳道）。 */
export type DiskLane = "todo" | "doing" | "done";

/**
 * 一张纸条在看板上的投影。
 *
 * `step` 是**事件流折叠出的处理进度**（比目录更细，能表达「todo/ 里但已被判拒」）：
 *   created → claimed → acked | rejected | gc_reclaimed（终态）
 */
export interface BoardNote {
  id: string;
  /** 归类泳道：排队 / 已被领用 / 已结单。 */
  lane: NoteLane;
  /** 处理进度（事件流折叠）。 */
  step: "created" | "claimed" | "acked" | "rejected" | "gc_reclaimed" | "revoked";
  created_at: string | null;
  /** 创建事件的 ts（与 created_at 可能略有差异：前者是落事件时刻，后者写进签名正文）。 */
  created_ts: string | null;
  goal: string | null;
  action: string | null;
  /** 结构化意图（`payload.intent`）：polish / dispatch / null（普通纸条或未知值）。 */
  intent: string | null;
  reason: string;
  source: { harness: string; actor: string; session_id: string; verified: boolean; auth_basis: string } | null;
  /** 领用人（`request.claimed`）。 */
  claimed_by: { actor: string; session_id: string; verified: boolean; at: string } | null;
  /** 结单裁决（`request.acked`）：accepted / deferred / rejected + 说明。 */
  receipt: { verdict: string; note: string; actor: string; session_id: string; at: string } | null;
  /** 被拒 / 被回收：原因 + 发生时刻（`request.rejected` / `request.gc_reclaimed`）。 */
  rejection: { reason: string; at: string; event: string } | null;
  /** g-667 追加：被作废（`request.revoked`）—— 作废者、理由、原泳道；非作废纸条为 null。 */
  revocation: { by: string; reason: string; from: string; at: string } | null;
  /** 最近一次状态变化时刻。 */
  updated_at: string | null;
}

export interface BoardNotes {
  /** 通道不可用时的遮蔽原因（未初始化 / 存储不可用）；可用时为 null。 */
  unavailable: string | null;
  todo: BoardNote[];
  doing: BoardNote[];
  done: BoardNote[];
  /** 被拒且已离开三态目录的纸条（仍在 todo/ 的拒绝会出现在 `todo` 里，`step = "rejected"`）。 */
  rejected: BoardNote[];
  /**
   * g-667 追加：已作废的纸条（原件在 `requests/revoked/`）。
   *
   * 为什么不静默消失：作废后纸条离开 todo/doing 是**正确的**，但用户若在 UI 上完全看不到它，
   * 会以为「纸条丢了」。故单列一个只读桶（含作废者/理由/原泳道），面板显示「已作废 N 条」并可展开。
   */
  revoked: BoardNote[];
  /** 计数（供状态栏徽标，不必遍历三组）。 */
  counts: { todo: number; doing: number; done: number; rejected: number; archived: number; revoked: number };
  /**
   * 已归档纸条的 id（**只从事件流推导，不扫磁盘**）。归档后这些纸条不再进三态列表、不再验签，
   * 面板只显示 `counts.archived`；本字段供「单条归档」后的幂等回执与测试断言。
   */
  archived_ids: string[];
  /** `listVerifiedRequests` 的验签诊断（拒绝计数等），原样透出，不美化。 */
  diagnostics: Record<string, number>;
}

/* 磁盘泳道只这三个（`revoked` 不是目录：作废原件落在 `requests/revoked/`，按事件流归类）。 */
const LANES: readonly DiskLane[] = ["todo", "doing", "done"];
const EVENT_KINDS = ["request.created", "request.claimed", "request.acked", "request.rejected", "request.gc_reclaimed", "request.archived", "request.cleaned", "request.revoked"] as const;

type Fold = {
  id: string;
  created?: GraphEvent;
  claimed?: GraphEvent;
  acked?: GraphEvent;
  rejected?: GraphEvent;
  gc?: GraphEvent;
  /** g-667 返工 BLOCKER#3：显式清理（`request.cleaned`）。终态，同 `gc_reclaimed` 归类。 */
  cleaned?: GraphEvent;
  /** g-667：已归档（`request.archived`）。归档后不再进三态列表、不再验签。 */
  archived?: GraphEvent;
  /** g-667 追加（范围 B）：已作废（`request.revoked`）。终态；原件保留在 `requests/revoked/`。 */
  revoked?: GraphEvent;
  /** 记事件顺序里的最后一条（终态判定用它，而不是按时间猜测）。 */
  last?: GraphEvent;
};

/** 把一串事件按 request_id 折叠（与 `core/requests.ts#history` 同一判定口径，但**只读**）。 */
function foldEvents(events: GraphEvent[]): Map<string, Fold> {
  const byId = new Map<string, Fold>();
  for (const event of events) {
    if (!(EVENT_KINDS as readonly string[]).includes(event.event)) continue;
    const id = String(event.details?.request_id ?? "");
    if (!id) continue;
    const f = byId.get(id) ?? byId.set(id, { id }).get(id)!;
    switch (event.event) {
      case "request.created": if (!f.created) f.created = event; break;
      case "request.claimed": if (!f.acked && !f.rejected) f.claimed = event; break;
      case "request.acked": if (!f.rejected) { f.acked = event; delete f.rejected; } break;
      case "request.rejected": if (!f.acked && !f.gc) f.rejected = event; break;
      case "request.gc_reclaimed": if (!f.acked) f.gc = event; break;
      // g-667 返工 BLOCKER#3：`cleaned` 与 `gc_reclaimed` 同为终态（核心 `terminal()` 已如此认定）。
      // 旧实现漏登记 kinds ⇒ 被清理的纸条保留「最后一条已知状态」⇒ 在 foldOnly 里**误归回 todo**
      // （或按其旧目录留在 done）。与 `gc` 共用同一终态字段，保证两条投影路径同源同序。
      case "request.cleaned": if (!f.acked) f.gc = event; break;
      // g-667 追加（范围 B）：作废同属终态，与核心 `terminal()` 逐字对齐（`core/requests.ts#history`）。
      // 单列字段（不是复用 `gc`）是因为作废**保留原件**、需要在 UI 上说明「谁、为什么、从哪作废」。
      // g-671：已判拒但仍在 todo/doing 的纸条人工作废后，revoked 是合法终态（不得因先有 rejected 被忽略，
      // 否则看板不会把它从排队中移走，也会把它归回 rejected/todo）。
      // g-674：被拒 / 已被回收（gc_reclaimed）的纸条作废后，revoked 必须能覆盖 rejected / gc 成为终态；
      // 但 acked、已归档、cleaned 与已 revoked 仍不允许被覆盖（与 core/requests.ts#history 同口径）。
      case "request.revoked":
        if (!f.acked && !f.archived && !f.revoked && f.last?.event !== "request.cleaned") f.revoked = event;
        break;
      // g-667：归档是终态之后的显式清理（原件已移入 requests/archive/）⇒ 只标记不改变终态语义。
      // g-672：与核心 `#history` 的 `request.archived` 分支同口径 —— 真终态（cleaned / gc_reclaimed /
      // revoked）不得被 archived 覆盖。缺这一条时，合成的乱序序列 `rejected → revoked → archived`
      // 会同时置上 `f.revoked` 与 `f.archived`，而下方两条投影都**先**按 `f.archived` 分流（`continue`
      // 且不进三态）⇒ 已作废纸条被隐藏，用户看不见它曾被作废。守卫放在折叠处而非投影处，是因为
      // 「终态不可被覆盖」是折叠语义，两条投影路径（权威 / foldOnly）必须同源，不能各写一份。
      case "request.archived":
        if (!f.revoked && !f.gc) f.archived = event;
        break;
    }
    f.last = event;
  }
  return byId;
}

function laneFiles(root: string, lane: DiskLane): string[] {
  const dir = join(root, "requests", lane);
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -3));
  } catch {
    return [];
  }
}

function project(id: string, lane: NoteLane, fold: Fold | undefined): BoardNote {
  const e = (ev?: GraphEvent) => ev ?? undefined;
  const created = e(fold?.created);
  const claimed = e(fold?.claimed);
  const acked = e(fold?.acked);
  const rejected = e(fold?.rejected);
  const gc = e(fold?.gc);
  const revoked = e(fold?.revoked);
  const details = (created?.details ?? {}) as Record<string, any>;
  const target = (details.target ?? {}) as Record<string, any>;
  const src = (details.source ?? null) as BoardNote["source"];
  const intentRaw = target?.payload?.intent;
  const step: BoardNote["step"] = acked ? "acked" : revoked ? "revoked" : gc ? "gc_reclaimed" : rejected ? "rejected" : claimed ? "claimed" : "created";
  const lastTs = fold?.last?.ts ?? created?.ts ?? null;
  return {
    id,
    lane,
    step,
    created_at: typeof details.created_at === "string" ? details.created_at : (created?.ts ?? null),
    created_ts: created?.ts ?? null,
    goal: typeof target.goal === "string" ? target.goal : null,
    action: typeof target.action === "string" ? target.action : null,
    intent: typeof intentRaw === "string" && intentRaw.trim() ? intentRaw.trim() : null,
    reason: typeof details.reason === "string" ? details.reason : "",
    source: src && typeof src === "object" ? {
      harness: String(src.harness ?? ""), actor: String(src.actor ?? ""),
      session_id: String(src.session_id ?? ""), verified: src.verified === true,
      auth_basis: String(src.auth_basis ?? ""),
    } : null,
    claimed_by: claimed ? {
      actor: String(claimed.details?.claimed_by_actor ?? ""),
      session_id: String(claimed.details?.claimed_by_session ?? ""),
      verified: claimed.details?.verified === true,
      at: claimed.ts,
    } : null,
    receipt: acked ? {
      verdict: String(acked.details?.verdict ?? ""),
      note: String(acked.details?.note ?? ""),
      actor: String(acked.details?.acked_by_actor ?? ""),
      session_id: String(acked.details?.acked_by_session ?? ""),
      at: acked.ts,
    } : null,
    rejection: rejected || gc ? {
      reason: String((rejected ?? gc)!.details?.reason ?? "unknown"),
      at: (rejected ?? gc)!.ts,
      event: (rejected ?? gc)!.event,
    } : null,
    // g-667 追加：作废**不是**拒绝——它带独立的 by/reason/from 三元组（用户要知道「谁、为什么、从哪」）。
    revocation: revoked ? {
      by: String(revoked.details?.revoked_by ?? ""),
      reason: String(revoked.details?.reason ?? ""),
      from: String(revoked.details?.from ?? ""),
      at: revoked.ts,
    } : null,
    updated_at: lastTs,
  };
}

const EMPTY: BoardNotes = {
  unavailable: null, todo: [], doing: [], done: [], rejected: [], revoked: [],
  counts: { todo: 0, doing: 0, done: 0, rejected: 0, archived: 0, revoked: 0 }, diagnostics: {}, archived_ids: [],
};

/**
 * 投影增量缓存（每个 root 一份）。
 *
 * 为什么需要：`done/` 里每多一张纸条，列表就要多验一次签；面板每次刷新都全量扫 ⇒ 完成项越多越慢。
 * 缓存**只在事件流未变化且三态目录 id 集合未变化时**复用折叠结果；任一变化即全量重算（不含时间猜测）。
 * 归档（`archiveDoneRequest`）会让 `done/` 的 id 集合变小 ⇒ 下一次必然全量重算，随后进入新稳态。
 */
const projections = new Map<string, {
  eventsSig: string;
  laneIds: string;
  computedAt: number;
  value: BoardNotes;
}>();

/** 事件流指纹（长度 + 末条 request.* 事件 ts/id/event），只读不变式，不读全文件两次。 */
function eventsSignature(root: string): string {
  try {
    const text = readFileSync(join(root, "events.jsonl"), "utf8");
    let last = "";
    const idx = text.lastIndexOf("request.");
    // 末条 request.* 事件（末位置之后到行尾）足以区分「有新请求事件」；长度变化覆盖其它追加。
    if (idx >= 0) {
      const lineEnd = text.indexOf("\n", idx);
      last = text.slice(idx, lineEnd === -1 ? undefined : lineEnd);
    }
    return `${text.length}::${last}`;
  } catch {
    return "unreadable";
  }
}

function laneSignature(root: string): string {
  return LANES.map((lane) => `${lane}:${laneFiles(root, lane).slice().sort().join(",")}`).join("|");
}

/**
 * **纯只读折叠**：通道未登记权威时的投影路径。
 *
 * 只读事件流（折叠出 created/claimed/acked/rejected/archived）+ 三态目录的 id 集合，**不**验 HMAC、
 * **不**建目录、**不**写租约文件、**不**调用 `recoverRequests`（那会移动文件）。因此它可以安全地
 * 挂在 `/api/goals` 这类只读端点上（g-623 F 矩阵要求负向/只读请求零副作用）。
 *
 * 与带权威路径的差别只有一个：`diagnostics` 为空（验签诊断需要权威）。三态分类、`step`、归档计数
 * 与带权威路径**同源同序**（同一份 `foldEvents` + `project`），不存在第二套判定。
 */
function foldOnly(root: string, key: string, eventsSig: string, laneIds: string): BoardNotes {
  try {
    const folds = foldEvents(readEvents(root));
    // `present` 只装**磁盘上真实存在**的泳道（todo/doing/done）；`revoked` 不是目录，故类型上用
    // `DiskLane` 而不是 `NoteLane`（否则会诱导出「磁盘上有个 revoked 目录」的误解）。
    const present = new Map<string, DiskLane>();
    for (const lane of LANES) for (const id of laneFiles(root, lane)) if (!present.has(id)) present.set(id, lane);
    const todo: BoardNote[] = [];
    const doing: BoardNote[] = [];
    const done: BoardNote[] = [];
    const rejected: BoardNote[] = [];
    const revoked: BoardNote[] = [];
    for (const [id, f] of folds) {
      if (!f.created) continue; // 无 created 事件的文件不是纸条（与带权威路径同一判据）
      const note = project(id, present.get(id) ?? "todo", f);
      // 已归档的纸条**不**出现在三态里（它已移出 done/，也不再参与验签）。
      if (f.archived) continue;
      // g-667 追加（范围 B）：已作废的纸条**不**出现在三态里 —— 它已移出 todo/doing，原件在
      // `requests/revoked/`。必须与带权威路径**逐字同序**地先分流到 `revoked`，否则 `request.revoked`
      // 之后 `f.last.event` 不匹配任何终态分支 ⇒ 落到末尾 `todo.push(...)` 把**已作废**的纸条
      // 重新归回 todo（g-667 在 `archived` 上犯过的同一类缺陷）。
      if (f.revoked) { revoked.push(project(id, "revoked", f)); continue; }
      // ⚠️ BLOCKER#3（g-667 返工）：三态归类必须与带权威路径**逐字同序**。
      // 旧实现直接用 `note.lane`（= 磁盘目录或 todo 兜底）+ 无条件 `rejected.push(note)`：
      //   · `cleaned`/`gc_reclaimed` 落在磁盘目录上 ⇒ 被误归回 todo；
      //   · 已拒绝的纸条同时进 `todo` 与 `rejected` ⇒ 两个桶互相污染、计数虚高。
      // 现在：终态（rejected/gc）优先；仍在三态目录里的归 todo（用户最需要看见），
      // 已离开目录的归 rejected —— 与 `readBoardNotes` 权威分支完全一致。
      const last = f.last?.event;
      // g-667 返工 BLOCKER#3：`request.cleaned` 与 `gc_reclaimed` 同为终态，必须走同一分支，
      // 否则被清理的纸条会按磁盘目录「归回 todo」（旧缺陷）。
      if (last === "request.rejected" || last === "request.gc_reclaimed" || last === "request.cleaned") {
        const lane = present.get(id);
        if (lane) todo.push(project(id, lane, f));
        else rejected.push(project(id, "todo", f));
        continue;
      }
      if (last === "request.acked" || present.get(id) === "done") { done.push(project(id, "done", f)); continue; }
      if (last === "request.claimed" || present.get(id) === "doing") { doing.push(project(id, "doing", f)); continue; }
      todo.push(project(id, "todo", f));
    }
    const archivedIds = [...folds.values()].filter((f) => f.archived).map((f) => f.id).sort();
    const byCreated = (a: BoardNote, b: BoardNote) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""));
    todo.sort(byCreated); doing.sort(byCreated); done.sort(byCreated); rejected.sort(byCreated); revoked.sort(byCreated);
    const value: BoardNotes = {
      unavailable: null,
      todo, doing, done, rejected, revoked,
      counts: { todo: todo.length, doing: doing.length, done: done.length, rejected: rejected.length, archived: archivedIds.length, revoked: revoked.length },
      diagnostics: {},
      archived_ids: archivedIds,
    };
    projections.set(key, { eventsSig, laneIds, computedAt: Date.now(), value });
    return value;
  } catch {
    return { ...EMPTY, unavailable: "storage_unavailable" };
  }
}

/** 只读投影：不写盘、不建目录、**不派发/不领用/不结单**。任何异常 ⇒ 空三态 + `unavailable`。
 *
 *  `opts.fresh === true` 跳过增量缓存强制全量重算（性能对照与「归档后立即核对」用）。 */
export function readBoardNotes(root: string, opts: { fresh?: boolean } = {}): BoardNotes {
  if (!existsSync(join(root, "events.jsonl"))) return { ...EMPTY, unavailable: "E_NOT_INITIALIZED" };
  const key = canonicalKey(root);
  const mgr = managerFor(key);
  // 增量复用：事件流与三态目录 id 集合都没变 ⇒ 直接返回上次折叠结果（不验签、不扫盘）。
  const eventsSig = eventsSignature(root);
  const laneIds = laneSignature(root);
  const cached = projections.get(key);
  if (!opts.fresh && cached && cached.eventsSig === eventsSig && cached.laneIds === laneIds) return cached.value;
  // 通道没有登记权威 ⇒ **纯只读折叠**（不验 HMAC、不建目录、不写租约）。看板显示的仍是真源：
  // 结构与计数来自事件流 + 三态目录；只是「验签诊断」缺席（那需要权威，属于写通道的职责）。
  if (!mgr.authority) return foldOnly(root, key, eventsSig, laneIds);
  const authority = mgr.authority;
  try {
    // ⚠️ BLOCKER#4（g-667 返工）：本函数是**只读 GET** 的投影入口，**绝不写盘、绝不追加事件**。
    //
    // 旧实现做了三件有副作用的事，全部已删除：
    //   ① `recoverRequests()` —— 会 rename/删除三态目录里的文件；
    //   ② `claimLegacyAuthority(...)` —— 接管旧权威（见下），随后 `gcRequests()` 会把被接管的纸条
    //      全部判死为 `malformed_or_tampered` 并硬删（数据丢失级缺陷，该方法已整体删除）；
    //   ③ `listVerifiedRequests(...)` —— 验签失败时会 `#reject` 追加 `request.rejected` 事件：
    //      **一次页面刷新就能改写审计链**。
    // 现在改用同判定口径、零副作用的 `inspectVerifiedRequests`。真正的判死/落事件只发生在写通道。
    const verified = authority.inspectVerifiedRequests(requestRootFingerprint(root));
    const folds = foldEvents(readEvents(root));
    const present = new Map<string, NoteLane>();
    for (const lane of LANES) for (const id of laneFiles(root, lane)) if (!present.has(id)) present.set(id, lane);

    // 待办以**验签通过**的清单为准（todo/ 里被篡改/非法的文件不算待办，已被记为 rejected）。
    const pending = new Set(verified.pending.map((p) => p.id));
    for (const p of verified.pending) {
      const f = folds.get(p.id);
      if (f && !f.created) {
        f.created = {
          ts: p.created_at, actor: p.source?.actor ?? "unknown", event: "request.created",
          details: { request_id: p.id, created_at: p.created_at, source: p.source, target: p.target, reason: p.reason },
        };
      }
    }

    const todo: BoardNote[] = [];
    const doing: BoardNote[] = [];
    const done: BoardNote[] = [];
    const rejected: BoardNote[] = [];
    const revoked: BoardNote[] = [];
    for (const [id, f] of folds) {
      const last = f.last?.event;
      if (!last) continue;
      // g-667 纵深对称：已归档的纸条**不**出现在三态里（它已移出 done/，也不再参与验签）——
      // 与 `foldOnly` 的同一判据逐字一致。缺这一行时，`request.archived` 之后 `f.last.event`
      // 是 `archived`（不匹配任何终态分支），而 `present` 里已无该 id ⇒ 会落到末尾
      // `todo.push(...)` 把**已归档**的纸条重新归回 todo（旧缺陷）。
      if (f.archived) continue;
      // g-667 追加（范围 B）：已作废的纸条**不**出现在三态里 —— 与 `foldOnly` 的同一判据逐字一致。
      // 缺这一行时 `request.revoked` 之后 `f.last.event` 不匹配任何终态分支，而 `present` 里已无该 id
      // ⇒ 落到末尾 `todo.push(...)` 把**已作废**的纸条重新归回 todo（`archived` 上犯过的同一类缺陷）。
      if (f.revoked) { revoked.push(project(id, "revoked", f)); continue; }
      // g-667 返工 BLOCKER#3：`request.cleaned` 与 `gc_reclaimed` 同为终态，必须走同一分支，
      // 否则被清理的纸条会按磁盘目录「归回 todo」（旧缺陷）。
      if (last === "request.rejected" || last === "request.gc_reclaimed" || last === "request.cleaned") {
        // 仍在三态目录里的拒绝归入 todo（用户最需要看见它）；已离开目录的归入 rejected。
        const lane = present.get(id);
        if (lane) todo.push(project(id, lane, f));
        else rejected.push(project(id, "todo", f));
        continue;
      }
      if (last === "request.acked" || present.get(id) === "done") { done.push(project(id, "done", f)); continue; }
      if (last === "request.claimed" || present.get(id) === "doing") { doing.push(project(id, "doing", f)); continue; }
      if (!pending.has(id) && present.get(id) !== "todo") continue;
      todo.push(project(id, "todo", f));
    }
    // 已归档纸条：只从事件流取摘要（**不扫磁盘**）—— 归档后不再验签、不再计入三态列表，
    // 这正是「归档后扫描开销下降」的直接来源；面板只显示计数与本轮归档的条数。
    const archivedIds = [...folds.values()].filter((f) => f.archived).map((f) => f.id).sort();
    const byCreated = (a: BoardNote, b: BoardNote) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""));
    todo.sort(byCreated); doing.sort(byCreated); done.sort(byCreated); rejected.sort(byCreated); revoked.sort(byCreated);
    const value: BoardNotes = {
      unavailable: null,
      todo, doing, done, rejected, revoked,
      counts: { todo: todo.length, doing: doing.length, done: done.length, rejected: rejected.length, archived: archivedIds.length, revoked: revoked.length },
      diagnostics: verified.diagnostics ?? {},
      archived_ids: archivedIds,
    };
    projections.set(key, { eventsSig, laneIds, computedAt: Date.now(), value });
    return value;
  } catch {
    return { ...EMPTY, unavailable: "storage_unavailable" };
  }
}
