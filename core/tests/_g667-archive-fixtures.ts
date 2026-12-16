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
import { mkdirSync, rmSync } from "node:fs";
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
