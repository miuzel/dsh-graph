/**
 * g-667 归档套件的**共享夹具**（真实文件 + 真实验签的临时根/权威/已完成纸条）。
 *
 * 为什么单独成模块（g-713）：原 `g667-note-archive.test.ts` 被按「文件」整体看待，
 * 无法只把计时断言拆给 `perf` 而把安全语义留在日常层。拆文件后两个文件都需要同一套夹具，
 * **复制第二份就是漂移风险**（两份 `makeRoot`/`seedCompleted` 迟早不一致），故抽成本模块：
 * `g667-note-archive.test.ts`（日常层）与 `g667-note-archive-perf.test.ts`（perf）各自
 * `createG667ArchiveFixtures("<自己>")` 拿一份**独立根命名空间**的夹具实例。
 *
 * ⚠️ 这里**不是**测试文件（不以 `.test.ts` 结尾）⇒ 不参与分层全集，也不会被门禁 glob 展开。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { adoptChannelAuthority, closeBoardNotes } from "../board-notes.ts";
import { RequestAuthority } from "../requests.ts";
import { init, writeSupervisorSession } from "../ops.ts";

export interface G667ArchiveFixtures {
  /** 本实例的根命名空间（`tmp/g667-archive-<tag>/`），也用作纸条 `writeSupervisorSession` 的会话标签。 */
  readonly rootTag: string;
  trackAuthority(root: string, auth: RequestAuthority): RequestAuthority;
  makeRoot(name: string): string;
  seedCompleted(root: string, count: number, goal: string): string[];
  /** 收尾：关闭全部权威、删掉**自己这棵**临时根。调用方在 `test.after` 里调一次。 */
  close(): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// g-714：租约目录（`requests/.authorities/`）的**独立观察点**
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 生产端租约目录的**相对路径字面量**。
 *
 * ⚠️ 这里**故意不复用**生产端的路径函数（`RequestAuthority` 的 `#path()` / `#leasePath()` 都是私有的，
 * 测试侧也没有同义导出）：若预期值与实现共用同一个路径来源，**两边一起改错时断言仍会绿**（同源同错）。
 * 字面量是独立真源；它一旦与生产端不一致，用例里的**磁盘物证前置断言**会当场判红
 * （`RequestAuthority` 构造后必须在该路径下真的写出 `<id>.json`，见 archive ⑩ / intents ⑪）。
 *
 * 依据（人工核对）：`core/requests.ts` 的 `#path()` 为 `join(root, "requests", dir)`、
 * `#leasePath()` 为 `join(#path(".authorities"), id + ".json")`。
 */
export const LEASE_DIR_LITERAL = ["requests", ".authorities"] as const;

/** 租约目录的绝对路径（只用上面那条字面量拼，不经任何生产端函数）。 */
export function leaseDirOf(root: string): string {
  return join(root, ...LEASE_DIR_LITERAL);
}

/**
 * 租约目录观察点的一次快照：**只记文件名与内容摘要（sha256 前 12 位）**。
 *
 * 为什么只用摘要而不是原文：租约里有 HMAC 会话相关的运行态标识，测试**不得打印租约内容**；
 * 摘要足以区分「同名文件被改写」，又不会把内容泄进日志或断言失败消息。
 * 允许目录不存在的场景 ⇒ `present=false` 且文件表为空，调用方据此**单列**断言。
 */
export interface LeaseSnapshot {
  readonly present: boolean;
  /** `文件名 → sha256 前 12 位`，按文件名排序（Map 保留插入顺序，构造时已 sort）。 */
  readonly files: ReadonlyMap<string, string>;
}

/** 读一次租约目录（不存在 ⇒ `present=false`，不抛错）。 */
export function snapshotLeaseDir(root: string): LeaseSnapshot {
  const dir = observedLeaseDir(root);
  if (!existsSync(dir)) return { present: false, files: new Map() };
  const files = new Map<string, string>();
  for (const name of readdirSync(dir).sort()) {
    const buf = readFileSync(join(dir, name));
    files.set(name, createHash("sha256").update(buf).digest("hex").slice(0, 12));
  }
  return { present: true, files };
}

/**
 * 人读却**不含内容**的形态：`present` 或 `absent`，后跟 `名:摘要` 列表。
 * 只给文件名与 12 位摘要 ⇒ 失败消息里不会出现租约正文。
 */
export function describeLeaseSnapshot(snap: LeaseSnapshot): string {
  if (!snap.present) return "absent";
  return `present[${[...snap.files].map(([n, h]) => `${n}:${h}`).join(", ")}]`;
}

/**
 * **负向对照开关**（g-714 第 ② 步）：把租约观察点改回「漏写 `requests`」的错误形态。
 *
 * 错误发生在**观测点**（快照函数看错了目录），**不是**生产端路径 —— 生产端自始至终是对的。
 * 打开后 `snapshotLeaseDir` 退回图根上的 `.authorities`（那里不存在），
 * 即治理文档 §3 P0-B 描述的真实缺陷形态：前后两次比较都得到 `<absent>`。
 *
 * 由环境变量驱动而不是写死，是为了让「改坏 → 变红 → 还原 → 复绿」四步可以**用同一条命令**
 * 完成闭环（`G714_LEASE_WATCH_BUG=1 node scripts/run-tests.mjs …`），不必改文件再改回来。
 */
const LEASE_WATCH_BUG = process.env.G714_LEASE_WATCH_BUG === "1";

/** 观察点目录：正常 = `requests/.authorities`；缺陷形态 = 图根 `.authorities`（少一层）。 */
function observedLeaseDir(root: string): string {
  return LEASE_WATCH_BUG ? join(root, ".authorities") : leaseDirOf(root);
}

/**
 * 两次租约快照的差异（只给文件名与种类，**不含内容**）。
 * 返回形如 `新增：<名>` / `删除：<名>` / `内容变化：<名>` / `目录由 absent 变为 present` 的字符串数组，
 * 排序后返回 ⇒ 断言可用 `deepEqual` 精确表达「哪种变化被看到了」。
 */
export function diffLeaseSnapshots(before: LeaseSnapshot, after: LeaseSnapshot): string[] {
  const out: string[] = [];
  if (before.present !== after.present) out.push(`目录存在性：${before.present ? "present" : "absent"}→${after.present ? "present" : "absent"}`);
  for (const [name, hash] of after.files) {
    const prev = before.files.get(name);
    if (prev === undefined) out.push(`新增：${name}`);
    else if (prev !== hash) out.push(`内容变化：${name}`);
  }
  for (const name of before.files.keys()) if (!after.files.has(name)) out.push(`删除：${name}`);
  return out.sort();
}

/** 租约目录里的文件名列表（不存在 ⇒ 空数组）。仅用于「夹具中确实存在预期租约」的前置断言。 */
export function listLeaseFiles(root: string): string[] {
  const dir = observedLeaseDir(root);
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

/** 在夹具副本上**增加**一个租约文件（内容自定，本用例只比摘要、不读正文）。 */
export function addLeaseFile(root: string, name: string): void {
  const dir = leaseDirOf(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `${JSON.stringify({ authority_id: name.replace(/\.json$/, ""), note: "g714-injected" })}\n`, "utf8");
}

/** 在夹具副本上**改写**一个同名租约文件（内容必须与原来不同）。 */
export function rewriteLeaseFile(root: string, name: string): void {
  const path = join(leaseDirOf(root), name);
  const prev = readFileSync(path);
  // 追加一个字节 ⇒ 内容摘要必然改变。不改动原有字段（不引入解析/重序列化，避免额外依赖）。
  writeFileSync(path, Buffer.concat([prev, Buffer.from([0x0a])]), { flag: "w" });
}

/** 在夹具副本上**移除**一个租约文件。 */
export function removeLeaseFile(root: string, name: string): void {
  rmSync(join(leaseDirOf(root), name), { force: true });
}

/**
 * 每个调用方一个**独立**根命名空间：`tmp/g667-archive-<tag>/`。
 *
 * g-713 拆文件后日常层与 perf 是**两个文件、可能同进程并行**（`node --test` 多文件同跑），
 * 若共用一个根，先跑完的一方在 `after` 里整体 `rm -rf tmp/g667-archive/`，会把另一方的场地
 * 当场删掉（实测：perf 用例报 `directory_missing`）。故根名按 tag 隔离，清理只删自己的那棵。
 */
export function createG667ArchiveFixtures(tag: string): G667ArchiveFixtures {
  const rootTag = `g667-archive-${tag}`;

  // 中等#5（g-667 返工）：本套件会建大量真实纸条与权威，必须**收尾干净**。
  // 病征（返工前实测）：① `tmp/g667-archive/` 越积越多，从不移除；
  // ② 测试里 `new RequestAuthority(...)` 从不 `close()` ⇒ 内存 HMAC 密钥不 fill(0)、
  //    `.authorities/` 租约永远停在「在世」状态，污染同机后续测试的 GC/存活判定。
  // 这里登记所有创建的根与权威，`close()` 里统一精确关闭并删掉本实例自己的临时目录。
  const createdRoots = new Set<string>();
  const openedAuthorities = new Set<RequestAuthority>();

  function trackAuthority(root: string, auth: RequestAuthority): RequestAuthority {
    openedAuthorities.add(auth);
    return auth;
  }

  function close(): void {
    for (const auth of openedAuthorities) {
      try { auth.close(); } catch { /* 已关闭 / 已过期 ⇒ 忽略 */ }
    }
    openedAuthorities.clear();
    // 本实例所有根都在 `tmp/<rootTag>/` 下 ⇒ 整体删掉这一个目录即可（绝对路径、按 rootTag 精确拼接，
    // 绝不碰 tmp/ 下其它测试的内容，也不碰另一个归档文件的根）。
    try {
      rmSync(join(process.cwd(), "tmp", rootTag), { recursive: true, force: true });
    } catch { /* 清理失败不影响测试结论 */ }
    for (const root of createdRoots) {
      try { closeBoardNotes(root); } catch { /* 未打开 ⇒ 忽略 */ }
    }
    createdRoots.clear();
  }

  function makeRoot(name: string): string {
    const base = join(process.cwd(), "tmp", rootTag, `${name}-${Math.random().toString(36).slice(2, 8)}`);
    mkdirSync(join(base, "tmp"), { recursive: true }); // 事件锚点：与既有测试同一约定
    const root = join(base, ".dsh-graph");
    mkdirSync(root, { recursive: true });
    init(root);
    createdRoots.add(root);
    return root;
  }

  /** 造 `count` 张**已完成**纸条（全部真实签名 + 真实 claim/ack），返回 id 列表。 */
  function seedCompleted(root: string, count: number, goal: string): string[] {
    const auth = trackAuthority(root, new RequestAuthority(root, "dsh-plugin"));
    writeSupervisorSession(root, auth.id, rootTag);
    const caller = { session_id: auth.id, actor: `agent:${auth.id}`, verified: true, auth_basis: "dsh-session-bound" as const };
    const src = { harness: "web-board", session_id: "unknown", actor: "human:web", verified: false, auth_basis: "web-session-cookie" };
    const fp = auth.rootFingerprint;
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const note = auth.createRequest({ source: src, target: { goal, action: "note", payload: { intent: "polish" } }, reason: `已完成 #${i}` }, fp);
      auth.claimRequest(note.id, caller, fp);
      auth.ackRequest(note.id, caller, { verdict: "accepted", note: "已完成" }, fp);
      ids.push(note.id);
    }
    // 不关闭：把它**登记**给投影 —— 这正是通道所有者的真实形态（服务/插件在启动时登记自己的长生命周期权威）。
    // 测试不能自造「没有权威的投影」再期待验签行为：投影本身绝不建权威。
    adoptChannelAuthority(root, auth);
    return ids;
  }

  return { rootTag, trackAuthority, makeRoot, seedCompleted, close };
}
