// extracted from core/ops.ts (g-746)

// ---- 上下文卡片（SCHEMA §2.5） ----

import { goalDirOf, isArchivedFile } from "./goal-store.ts";
import { GraphError } from "./machine.ts";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { atomicWrite, findGoalFile, listGoalFiles, loadGoal, saveGoal } from "./goal-store.ts";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { appendEvent, nowIso, readEvents } from "./events.ts";
import type { GoalDoc } from "./model.ts";
import { resolveExistingEntry } from "./platform.ts";
import { withLocalLock } from "./transaction.ts";
import { normalizeRelPath, relPathStartsWithSegments } from "./rel-path.ts";
export const CARD_KINDS = ["text", "file", "image", "data"] as const;
export const CARD_STATUSES = ["empty", "collecting", "filled", "reviewed"] as const;
export const CARD_SCOPES = ["goal", "shared"] as const;
export type CardScope = (typeof CARD_SCOPES)[number];

/**
 * 安全 id 校验：卡片/goal/附件名等用于拼路径的标识，禁止路径穿越与分隔符（g-183 路径安全）。
 * 拒绝绝对路径、`..`、路径分隔符、空值、NUL 字节。输入必须是单个、可审计的身份片段。
 */
export function assertSafeId(id: string, label: string): string {
  const s = String(id ?? "");
  if (s === "") throw new GraphError(`${label} 不能为空`);
  if (/\0/.test(s)) throw new GraphError(`${label} 含非法 NUL 字节`);
  if (isAbsolute(s)) throw new GraphError(`${label} 不能是绝对路径`);
  if (s.includes("..")) throw new GraphError(`${label} 含非法路径片段（..）`);
  if (s.includes("/") || s.includes("\\")) throw new GraphError(`${label} 含非法路径分隔符`);
  return s;
}

/** 项目的独立共享卡池（与 versions/goals/backlog 平级；g-183）。 */
export function sharedCardsDir(root: string): string {
  return join(root, "shared-cards");
}

const SHARED_CARD_PREFIX = "shared-";

/** 判断卡片 id 是否位于共享命名空间（仅用于快速判定；权威以 resolveCard 位置为准）。 */
function isSharedCardId(id: string): boolean {
  return id.startsWith(SHARED_CARD_PREFIX);
}

/** 单张卡的摘要字段（供 board/详情/列表共用），scope 默认 "goal"。 */
export function cardSummaryFields(
  meta: Record<string, any>,
  cardFilePath: string,
  scope: CardScope,
): Record<string, any> {
  return {
    id: meta.id,
    title: meta.title,
    kind: meta.kind,            // g-183：仅供兼容读取；业务不再按 kind 分支
    status: meta.status,
    filled_by: meta.filled_by ?? null,
    summary: meta.summary ?? null,
    child_id: meta.child_id ?? null,
    parent_session_id: meta.parent_session_id ?? null,
    provider: meta.provider ?? null,
    model: meta.model ?? null,
    scope,
    cardFile: cardFilePath, // g-154: 暴露卡片文件绝对路径
    // g-183：正文中引用的附件相对路径（@att/<name>），稳定、可审计
    attachments: (() => {
      try { return parseAttachmentRefs(loadGoal(cardFilePath).body); } catch { return []; }
    })(),
  };
}


export function addCard(
  root: string,
  goalId: string,
  opts: { title: string; kind?: string; scope?: CardScope; actor: string },
): string {
  // g-183：kind 仅为兼容字段，不再强制/驱动创建
  if (opts.kind !== undefined && (typeof opts.kind !== "string" || opts.kind.trim() === "")) {
    throw new GraphError("卡片 kind 若提供必须是非空字符串");
  }
  // g-183：新建默认共享卡（最终需求），goal 自有必须显式 scope="goal"。
  const scope = opts.scope ?? "shared";
  if (scope !== "shared" && scope !== "goal") {
    throw new GraphError(`非法卡片 scope：${scope}（仅支持 shared|goal）`);
  }
  if (scope === "shared") {
    // g-183 返工 #5：先校验 goal 存在，避免无效 goal 先建共享文件留孤儿；失败则清理已建共享卡。
    const goalIdSafe = assertSafeId(goalId, "goal id");
    findGoalFile(root, goalIdSafe); // 不存在抛错（不产生任何文件）
    const sharedId = createSharedCard(root, { title: opts.title, kind: opts.kind, actor: opts.actor });
    try {
      addSharedCardRef(root, goalIdSafe, sharedId, opts.actor);
    } catch (e) {
      try { rmSync(join(sharedCardsDir(root), `${sharedId}.md`), { force: true }); } catch { /* 忽略 */ }
      throw e;
    }
    return sharedId;
  }
  const file = findGoalFile(root, goalId);
  const dir = goalDirOf(file);
  const cardId = "card-" + randomUUID().slice(0, 8);
  const cardDir = join(dir, "cards");
  mkdirSync(cardDir, { recursive: true });
  const meta: Record<string, any> = {
    id: cardId,
    goal: goalId,
    title: opts.title,
    status: "empty",
    filled_by: null,
    filled_at: null,
    content_ref: null,
    summary: null,            // 一句摘要（看板芯片/抽屉标题下显示）
    child_id: null,           // 收集子代理 id（graph_bind_collect_card 绑定）
    parent_session_id: null,  // 派发方会话 id（GUI 打开子代理用）
  };
  if (opts.kind !== undefined) meta.kind = opts.kind; // 兼容字段，非必须
  saveGoal(join(cardDir, `${cardId}.md`), { meta, body: "\n" });
  const doc = loadGoal(file);
  if (!Array.isArray(doc.meta.context_cards)) doc.meta.context_cards = [];
  doc.meta.context_cards.push(cardId);
  saveGoal(file, doc);
  appendEvent(root, {
    actor: opts.actor,
    event: "card.created",
    goal: goalId,
    details: { card: cardId, title: opts.title, ...(opts.kind !== undefined ? { kind: opts.kind } : {}) },
  });
  return cardId;
}

/** 判断 goal 的 context_cards 是否引用指定卡片（字符串比较；非数组视为未引用）。 */
export function goalReferencesCard(root: string, goalId: string, cardId: string): boolean {
  const goalFile = findGoalFile(root, goalId);
  const doc = loadGoal(goalFile);
  const refs = Array.isArray(doc.meta.context_cards) ? doc.meta.context_cards : [];
  return refs.map(String).includes(cardId);
}

/** 解析卡片：goal 自有目录优先，其次项目共享池（g-183）。
 *  返回 file（物理文件）/doc/scope。旧自有卡路径与字符串引用保持可读。
 *  g-183 返工：共享卡必须由当前 goal 的 context_cards 引用才能解析（未引用 goal 不得读写）。 */
export function resolveCard(
  root: string,
  goalId: string,
  cardId: string,
): { file: string; doc: GoalDoc; scope: CardScope } {
  const goalIdSafe = assertSafeId(goalId, "goal id");
  const cardIdSafe = assertSafeId(cardId, "卡片 id");
  const goalFile = findGoalFile(root, goalIdSafe);
  // backlog 目标没有目录结构，无法存储自有卡；但可引用共享卡（resolve 到共享池）
  if (basename(goalFile) === "goal.md") {
    const ownFile = join(goalDirOf(goalFile), "cards", `${cardIdSafe}.md`);
    if (existsSync(ownFile)) return { file: ownFile, doc: loadGoal(ownFile), scope: "goal" };
  }
  const sharedFile = join(sharedCardsDir(root), `${cardIdSafe}.md`);
  if (existsSync(sharedFile)) {
    // 共享卡访问守卫：只有引用了该共享卡的 goal 才能解析（读/写均受限）。
    // 读权限遵循既定兼容语义：无引用 goal 连 filled/reviewed 也不可经此接口读取；
    // 共享面板/列表直接用 sharedCards() 读权威池，不经过此守卫。
    if (!goalReferencesCard(root, goalIdSafe, cardIdSafe)) {
      throw new GraphError(
        `共享卡 ${cardIdSafe} 未被目标 ${goalIdSafe} 引用，无法访问——请先用 graph_attach_shared_card 挂载（或经共享管理面板）`,
      );
    }
    return { file: sharedFile, doc: loadGoal(sharedFile), scope: "shared" };
  }
  throw new GraphError(`卡片不存在：${cardIdSafe}（目标 ${goalIdSafe}）`);
}

export function loadCard(
  root: string,
  goalId: string,
  cardId: string,
): { file: string; doc: GoalDoc; scope: CardScope } {
  return resolveCard(root, goalId, cardId);
}

// ---- 共享卡操作（g-183） ----

/** 在共享池创建一张零引用共享卡（面板「新建共享卡」）。返回卡片 id。 */
export function createSharedCard(
  root: string,
  opts: { title: string; kind?: string; actor: string },
): string {
  if (opts.kind !== undefined && (typeof opts.kind !== "string" || opts.kind.trim() === "")) {
    throw new GraphError("卡片 kind 若提供必须是非空字符串");
  }
  const dir = sharedCardsDir(root);
  mkdirSync(dir, { recursive: true });
  const cardId = SHARED_CARD_PREFIX + randomUUID().slice(0, 8);
  const meta: Record<string, any> = {
    id: cardId,
    scope: "shared",          // 共享卡无单一属主
    title: opts.title,
    status: "empty",
    filled_by: null,
    filled_at: null,
    content_ref: null,
    summary: null,            // 一句摘要（看板芯片/抽屉标题下显示）
    child_id: null,
    parent_session_id: null,
  };
  if (opts.kind !== undefined) meta.kind = opts.kind; // 兼容字段，非必须
  saveGoal(join(dir, `${cardId}.md`), { meta, body: "\n" });
  appendEvent(root, {
    actor: opts.actor,
    event: "card.shared_created",
    details: { card: cardId, title: opts.title, ...(opts.kind !== undefined ? { kind: opts.kind } : {}) },
  });
  return cardId;
}

/** 在 goal 的 context_cards 中追加一条共享卡引用（幂等：已引用则跳过）。 */
export function addSharedCardRef(root: string, goalId: string, sharedId: string, actor: string): void {
  const goalIdSafe = assertSafeId(goalId, "goal id");
  const sharedIdSafe = assertSafeId(sharedId, "共享卡 id");
  // 必须是共享池中的卡
  const sharedFile = join(sharedCardsDir(root), `${sharedIdSafe}.md`);
  if (!existsSync(sharedFile)) {
    throw new GraphError(`共享卡不存在：${sharedIdSafe}（请先在共享管理面板创建）`);
  }
  const goalFile = findGoalFile(root, goalIdSafe);
  const goalDoc = loadGoal(goalFile);
  if (!Array.isArray(goalDoc.meta.context_cards)) goalDoc.meta.context_cards = [];
  if (!goalDoc.meta.context_cards.includes(sharedIdSafe)) {
    goalDoc.meta.context_cards.push(sharedIdSafe);
    saveGoal(goalFile, goalDoc);
    appendEvent(root, {
      actor,
      event: "card.shared_referenced",
      goal: goalIdSafe,
      details: { card: sharedIdSafe },
    });
  }
}

/** 统计共享卡被多少个 goal（含已归档）引用。 */
export function referenceCount(root: string, sharedId: string): number {
  const sharedIdSafe = assertSafeId(sharedId, "共享卡 id");
  let count = 0;
  for (const file of listGoalFiles(root, { includeArchived: true })) {
    let doc: GoalDoc;
    try {
      doc = loadGoal(file);
    } catch {
      continue;
    }
    const refs = Array.isArray(doc.meta.context_cards) ? doc.meta.context_cards : [];
    if (refs.map(String).includes(sharedIdSafe)) count++;
  }
  return count;
}

/** 列出引用指定共享卡的 goal id 清单（含已归档；供共享面板按 goal 逐项解除引用）。 */
export interface SharingGoalRef {
  id: string;
  title: string;
  archived: boolean;
}

/** 列出引用指定共享卡的 goal 清单（含已归档；含 id/title/archived，供共享面板逐项解除引用）。 */
export function referencingGoals(root: string, sharedId: string): SharingGoalRef[] {
  const sharedIdSafe = assertSafeId(sharedId, "共享卡 id");
  const goals: SharingGoalRef[] = [];
  for (const file of listGoalFiles(root, { includeArchived: true })) {
    let doc: GoalDoc;
    try {
      doc = loadGoal(file);
    } catch {
      continue;
    }
    const refs = Array.isArray(doc.meta.context_cards) ? doc.meta.context_cards : [];
    if (refs.map(String).includes(sharedIdSafe)) {
      goals.push({
        id: String(doc.meta.id ?? basename(file).replace(/\.md$/, "")),
        title: String(doc.meta.title ?? doc.meta.id ?? basename(file).replace(/\.md$/, "")),
        archived: doc.meta.archived === true || isArchivedFile(file),
      });
    }
  }
  return goals;
}

/** 列出共享池全部共享卡（面板数据源，按 id 排序）。 */
export function sharedCards(root: string): Array<Record<string, any>> {
  const dir = sharedCardsDir(root);
  if (!existsSync(dir)) return [];
  const out: Array<Record<string, any>> = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".md")) continue;
    const cardFile = join(dir, f);
    try {
      const doc = loadGoal(cardFile);
      out.push({
        ...cardSummaryFields(doc.meta, cardFile, "shared"),
        refCount: referenceCount(root, String(doc.meta.id)),
        referencingGoals: referencingGoals(root, String(doc.meta.id)),
        content: doc.body.trim(),
      });
    } catch {
      /* 跳过坏卡片 */
    }
  }
  return out;
}

/** 把 goal 自有卡转换为共享卡：原 goal 继续保留引用；内容不丢失（g-183 判据 #3）。
 *  g-183 返工：生成不冲突的 shared-* 新 id 落共享池（不再保留 card-* id 进共享命名空间），
 *  目标文件已存在即拒绝；写入/更新引用/删除自有副本三步原子，任一步失败回滚前序，不留半转换/双副本。 */
export function convertOwnedToShared(
  root: string,
  goalId: string,
  cardId: string,
  opts: { actor: string },
): string {
  const { file, doc, scope } = resolveCard(root, goalId, cardId);
  if (scope !== "goal") {
    throw new GraphError(`卡片 ${cardId} 已是共享卡，无需转换`);
  }
  if (doc.meta.status === "collecting") {
    throw new GraphError(`卡片 ${cardId} 正在收集中，不能转换——请先停止/完成收集`);
  }
  const goalIdSafe = assertSafeId(goalId, "goal id");
  const dir = sharedCardsDir(root);
  mkdirSync(dir, { recursive: true });
  const newId = SHARED_CARD_PREFIX + randomUUID().slice(0, 8);
  const newFile = join(dir, `${newId}.md`);
  if (existsSync(newFile)) {
    throw new GraphError(`共享卡目标已存在：${newId}，请重试（避免覆盖）`);
  }
  // 事务语义（R-02 + 失败可追溯）：先记 conversion_started；仅当 step-1/2/3 全部成功（step-3 rm 后）才记 shared_converted；
  // step-1/2/3 任一失败都记 conversion_failed（含 rollback），从不让成功事件误导。
  appendEvent(root, {
    actor: opts.actor,
    event: "card.conversion_started",
    goal: goalIdSafe,
    details: { card: cardId, from: "goal", to: newId },
  });
  // 一：写入共享池权威副本（scope=shared、新 id）
  const newMeta: Record<string, any> = { ...doc.meta, id: newId, scope: "shared" };
  delete newMeta.goal;
  try {
    saveGoal(newFile, { meta: newMeta, body: doc.body });
  } catch (e) {
    // step-1 失败：原子写保证无半文件；无变更需回滚（goal 引用未改、旧卡未动）
    appendEvent(root, {
      actor: opts.actor,
      event: "card.conversion_failed",
      goal: goalIdSafe,
      details: { card: cardId, from: "goal", to: newId, error: String((e as Error).message), rollback: "ok" },
    });
    throw e;
  }
  // 二：把 goal 的 context_cards 引用自 cardId 改为 newId（失败回滚共享副本）
  const goalFile = findGoalFile(root, goalIdSafe);
  try {
    const goalDoc = loadGoal(goalFile);
    const refs = Array.isArray(goalDoc.meta.context_cards) ? goalDoc.meta.context_cards : [];
    const idx = refs.indexOf(cardId);
    if (idx < 0) throw new GraphError(`目标 ${goalIdSafe} 的 context_cards 中未找到引用 ${cardId}`);
    refs[idx] = newId;
    goalDoc.meta.context_cards = refs;
    saveGoal(goalFile, goalDoc);
  } catch (e) {
    let restoreErr: unknown = null;
    try { rmSync(newFile, { force: true }); } catch (re) { restoreErr = re; }
    // 补偿审计：step-2 目标引用保存失败（此时尚未记 shared_converted，不误导）
    appendEvent(root, {
      actor: opts.actor,
      event: "card.conversion_failed",
      goal: goalIdSafe,
      details: { card: cardId, from: "goal", to: newId, error: String((e as Error).message), rollback: restoreErr ? "failed" : "ok" },
    });
    if (!restoreErr) {
      appendEvent(root, {
        actor: opts.actor,
        event: "card.conversion_rolled_back",
        goal: goalIdSafe,
        details: { card: cardId, from: "goal", to: newId },
      });
    }
    if (restoreErr) throw new GraphError(`卡片 ${cardId} 转换失败且回滚出错，需人工恢复：${String((restoreErr as Error).message)}`);
    throw e;
  }
  // 三：删除自有副本（此时目标已指向共享权威，删除不再有读者断引用）。
  //  若最后一步 rm 失败，回滚：goal 引用还原为旧 id，删除共享副本，恢复原状（不留双副本）。
  //  回滚失败不吞异常：显式抛出 GraphError 并说明需人工恢复的可恢复状态。
  //  补偿审计：追加 card.conversion_failed（含 rollback 状态）与 card.conversion_rolled_back，事件可追溯。
  try {
    rmSync(file, { force: true });
  } catch (e) {
    let restoreErr: unknown = null;
    try {
      const rb = loadGoal(goalFile);
      const rrefs = Array.isArray(rb.meta.context_cards) ? rb.meta.context_cards : [];
      const ridx = rrefs.indexOf(newId);
      if (ridx >= 0) { rrefs[ridx] = cardId; rb.meta.context_cards = rrefs; saveGoal(goalFile, rb); }
      rmSync(newFile, { force: true });
    } catch (re) { restoreErr = re; }
    appendEvent(root, {
      actor: opts.actor,
      event: "card.conversion_failed",
      goal: goalIdSafe,
      details: {
        card: cardId, from: "goal", to: newId,
        error: String((e as Error).message),
        rollback: restoreErr ? "failed" : "ok",
      },
    });
    if (!restoreErr) {
      appendEvent(root, {
        actor: opts.actor,
        event: "card.conversion_rolled_back",
        goal: goalIdSafe,
        details: { card: cardId, from: "goal", to: newId },
      });
    }
    if (restoreErr) {
      throw new GraphError(
        `卡片 ${cardId} 转换清理失败且回滚出错，需人工恢复（目标引用与新/旧文件或不一致）：${String((restoreErr as Error).message)}`,
      );
    }
    throw e;
  }
  // 三步全部成功（step-3 rm 已提交）才记 converted
  appendEvent(root, {
    actor: opts.actor,
    event: "card.shared_converted",
    goal: goalIdSafe,
    details: { card: cardId, from: "goal", to: newId },
  });
  return newId;
}

/** 把共享卡转换回 goal 自有卡：仅当引用计数恰好为 1（且该 goal 是唯一引用者）时成功（判据 #4）。
 *  g-183 返工：生成不冲突的 card-* 新 id 落 goal 自有目录（共享/自有命名空间分离），
 *  目标文件已存在即拒绝；写入/更新引用/删除共享副本三步原子，任一步失败回滚前序。 */
export function convertSharedToOwned(
  root: string,
  goalId: string,
  cardId: string,
  opts: { actor: string },
): string {
  const { file, doc, scope } = resolveCard(root, goalId, cardId);
  if (scope !== "shared") {
    throw new GraphError(`卡片 ${cardId} 是 goal 自有卡，无需转换`);
  }
  if (doc.meta.status === "collecting") {
    throw new GraphError(`共享卡 ${cardId} 正在收集中，不能转换——请先停止/完成收集`);
  }
  const goalIdSafe = assertSafeId(goalId, "goal id");
  const refs = referenceCount(root, cardId);
  if (refs !== 1) {
    throw new GraphError(
      `共享卡 ${cardId} 被 ${refs} 个 goal 引用，只有引用计数恰为 1 时才能转回 goal 自有卡——请先解除其余引用`,
    );
  }
  // 确认唯一引用者是当前 goal（否则拒绝，即使计数为 1 也应归属引用方）
  const goalFile = findGoalFile(root, goalIdSafe);
  const goalDoc = loadGoal(goalFile);
  const refsList = Array.isArray(goalDoc.meta.context_cards) ? goalDoc.meta.context_cards : [];
  if (!refsList.map(String).includes(cardId)) {
    throw new GraphError(`共享卡 ${cardId} 未被目标 ${goalIdSafe} 引用，无法转换（请在引用方操作）`);
  }
  // 目标已存在即拒绝（防覆盖冲突），事件先行（R-02）
  const newId = "card-" + randomUUID().slice(0, 8);
  const ownDir = join(goalDirOf(goalFile), "cards");
  mkdirSync(ownDir, { recursive: true });
  const newFile = join(ownDir, `${newId}.md`);
  if (existsSync(newFile)) {
    throw new GraphError(`goal 自有卡目标已存在：${newId}，请重试（避免覆盖）`);
  }
  // 事务语义（R-02 + 失败可追溯）：先记 conversion_started；仅当 step-1/2/3 全部成功（step-3 rm 后）才记 owned_converted。
  appendEvent(root, {
    actor: opts.actor,
    event: "card.conversion_started",
    goal: goalIdSafe,
    details: { card: cardId, from: "shared", to: newId },
  });
  // 一：写入 goal 自有目录（新 card-* id）
  const newMeta: Record<string, any> = { ...doc.meta, id: newId, scope: "goal", goal: goalIdSafe };
  try {
    saveGoal(newFile, { meta: newMeta, body: doc.body });
  } catch (e) {
    // step-1 失败：原子写保证无半文件；无变更需回滚（goal 引用未改、共享卡未动）
    appendEvent(root, {
      actor: opts.actor,
      event: "card.conversion_failed",
      goal: goalIdSafe,
      details: { card: cardId, from: "shared", to: newId, error: String((e as Error).message), rollback: "ok" },
    });
    throw e;
  }
  // 二：把 goal 的 context_cards 引用自 cardId 改为 newId（失败回滚自有副本）
  try {
    const goalDoc2 = loadGoal(goalFile);
    const refs2 = Array.isArray(goalDoc2.meta.context_cards) ? goalDoc2.meta.context_cards : [];
    const idx = refs2.indexOf(cardId);
    if (idx < 0) throw new GraphError(`目标 ${goalIdSafe} 的 context_cards 中未找到引用 ${cardId}`);
    refs2[idx] = newId;
    goalDoc2.meta.context_cards = refs2;
    saveGoal(goalFile, goalDoc2);
  } catch (e) {
    let restoreErr: unknown = null;
    try { rmSync(newFile, { force: true }); } catch (re) { restoreErr = re; }
    // 补偿审计：step-2 目标引用保存失败（此时尚未记 owned_converted，不误导）
    appendEvent(root, {
      actor: opts.actor,
      event: "card.conversion_failed",
      goal: goalIdSafe,
      details: { card: cardId, from: "shared", to: newId, error: String((e as Error).message), rollback: restoreErr ? "failed" : "ok" },
    });
    if (!restoreErr) {
      appendEvent(root, {
        actor: opts.actor,
        event: "card.conversion_rolled_back",
        goal: goalIdSafe,
        details: { card: cardId, from: "shared", to: newId },
      });
    }
    if (restoreErr) throw new GraphError(`共享卡 ${cardId} 转换失败且回滚出错，需人工恢复：${String((restoreErr as Error).message)}`);
    throw e;
  }
  // 三：删除共享池权威副本（此时目标已指向自有卡）。
  //  若最后一步 rm 失败，回滚：goal 引用还原为旧 shared id，删除自有副本，恢复原状（不留双副本）。
  //  回滚失败不吞异常：显式抛出 GraphError 并说明需人工恢复的可恢复状态。
  //  补偿审计：追加 card.conversion_failed（含 rollback 状态）与 card.conversion_rolled_back，事件可追溯。
  try {
    rmSync(file, { force: true });
  } catch (e) {
    let restoreErr: unknown = null;
    try {
      const rb = loadGoal(goalFile);
      const rrefs = Array.isArray(rb.meta.context_cards) ? rb.meta.context_cards : [];
      const ridx = rrefs.indexOf(newId);
      if (ridx >= 0) { rrefs[ridx] = cardId; rb.meta.context_cards = rrefs; saveGoal(goalFile, rb); }
      rmSync(newFile, { force: true });
    } catch (re) { restoreErr = re; }
    appendEvent(root, {
      actor: opts.actor,
      event: "card.conversion_failed",
      goal: goalIdSafe,
      details: {
        card: cardId, from: "shared", to: newId,
        error: String((e as Error).message),
        rollback: restoreErr ? "failed" : "ok",
      },
    });
    if (!restoreErr) {
      appendEvent(root, {
        actor: opts.actor,
        event: "card.conversion_rolled_back",
        goal: goalIdSafe,
        details: { card: cardId, from: "shared", to: newId },
      });
    }
    if (restoreErr) {
      throw new GraphError(
        `共享卡 ${cardId} 转换清理失败且回滚出错，需人工恢复（目标引用与新/旧文件或不一致）：${String((restoreErr as Error).message)}`,
      );
    }
    throw e;
  }
  // 三步全部成功（step-3 rm 已提交）才记 converted
  appendEvent(root, {
    actor: opts.actor,
    event: "card.owned_converted",
    goal: goalIdSafe,
    details: { card: cardId, from: "shared", to: newId },
  });
  return newId;
}

/** 从 goal 解除对共享卡的引用（共享卡本体保留在共享池，零引用也仅可显式删除）。 */
export function removeSharedCardRef(root: string, goalId: string, sharedId: string, actor: string): void {
  const goalIdSafe = assertSafeId(goalId, "goal id");
  const sharedIdSafe = assertSafeId(sharedId, "共享卡 id");
  // g-183 返工 #4：collecting 中的共享卡拒绝解除引用（避免收集 owner 解除后绑定 child 回填因成员守卫失败丢成果）。
  const sharedFile = join(sharedCardsDir(root), `${sharedIdSafe}.md`);
  if (existsSync(sharedFile)) {
    const sdoc = loadGoal(sharedFile);
    if (sdoc.meta.status === "collecting") {
      throw new GraphError(
        `共享卡 ${sharedIdSafe} 正在收集中，不能解除引用——请先停止/完成收集子代理（否则绑定收集者回填会被成员守卫拒绝）`,
      );
    }
  }
  const goalFile = findGoalFile(root, goalIdSafe);
  const goalDoc = loadGoal(goalFile);
  if (!Array.isArray(goalDoc.meta.context_cards)) return;
  const idx = goalDoc.meta.context_cards.indexOf(sharedIdSafe);
  if (idx < 0) {
    throw new GraphError(`目标 ${goalIdSafe} 未引用共享卡 ${sharedIdSafe}`);
  }
  goalDoc.meta.context_cards.splice(idx, 1);
  saveGoal(goalFile, goalDoc);
  appendEvent(root, {
    actor,
    event: "card.shared_unreferenced",
    goal: goalIdSafe,
    details: { card: sharedIdSafe },
  });
}

/** 显式删除零引用共享卡；被引用的共享卡禁止删除（判据 #5）。
 *  g-183 返工：collecting 中的共享卡（无论是否零引用）禁止删除，须先停止/完成收集子代理。 */
export function deleteSharedCard(root: string, sharedId: string, opts: { actor: string }): void {
  const sharedIdSafe = assertSafeId(sharedId, "共享卡 id");
  const file = join(sharedCardsDir(root), `${sharedIdSafe}.md`);
  if (!existsSync(file)) {
    // 可能是自有卡——拒绝并提示（避免误删 goal 自有卡）
    throw new GraphError(`共享卡不存在：${sharedIdSafe}（或该卡是 goal 自有卡）`);
  }
  const doc = loadGoal(file);
  if (doc.meta.status === "collecting") {
    throw new GraphError(
      `共享卡 ${sharedIdSafe} 正在收集子代理中，不能删除——请先停止子代理或等其完成`,
    );
  }
  const refs = referenceCount(root, sharedIdSafe);
  if (refs > 0) {
    throw new GraphError(
      `共享卡 ${sharedIdSafe} 被 ${refs} 个 goal 引用，不能删除——请先在共享管理面板解除引用`,
    );
  }
  // 事件先行（R-02）
  appendEvent(root, {
    actor: opts.actor,
    event: "card.shared_deleted",
    details: { card: sharedIdSafe, title: doc.meta.title, kind: doc.meta.kind, refCount: refs },
  });
  rmSync(file, { force: true });
}

// ---- 附件模型（g-183 返工 v2：真实文件 + 安全子目录 + 原子落盘 + realpath/lstat 包含） ----

/** 附件统一存放目录（项目根 .dsh-graph/attachments/；g-183）。 */
export function attachmentsDir(root: string): string {
  return join(root, "attachments");
}

/** 单文件附件大小上限（审计/资源保护；g-183 返工）。 */
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

const ATT_REF_PREFIX = "@att/";

/** 生成稳定、可审计的附件引用格式（卡片正文 / goal.md 内联引用）。 */
export function formatAttachmentRef(relativeName: string): string {
  return `${ATT_REF_PREFIX}${relativeName}`;
}

/** 校验附件相对路径（可含安全子目录）：拒绝绝对路径、`.`/`..`、反斜杠、冒号、NUL、
 *  连续/空片段；每段仅允许 [A-Za-z0-9._-]。返回规范相对路径。 */
export function sanitizeAttachmentPath(name: string): string {
  const s = String(name ?? "").trim();
  if (s === "") throw new GraphError("附件路径不能为空");
  if (/\0/.test(s)) throw new GraphError("附件路径含非法 NUL 字节");
  if (isAbsolute(s)) throw new GraphError(`附件路径不能是绝对路径：${s}`);
  if (s.includes("\\")) throw new GraphError(`附件路径含非法反斜杠：${s}`);
  if (s.includes(":")) throw new GraphError(`附件路径含非法冒号：${s}`);
  const segs = s.split("/");
  if (segs.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new GraphError(`附件路径含非法片段（空/./..）：${s}`);
  }
  if (segs.some((seg) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(seg))) {
    throw new GraphError(`附件路径片段含非法字符：${s}`);
  }
  // g-183 v12 终审：文件名不能以点号结尾（a. 与句末 . 歧义；禁止存储以免 parse/计数/删除守卫绕过）
  if (segs.some((seg) => seg.endsWith("."))) {
    throw new GraphError(`附件路径片段不能以点号结尾：${s}`);
  }
  return s;
}

/** 安全判断：给定相对路径是否可通过 @att/<relativeName> 合法引用（不抛错）。 */
export function isValidAttachmentPath(name: string): boolean {
  try { sanitizeAttachmentPath(name); return true; } catch { return false; }
}

/** 句末/分隔/关闭括号等会被捕获的尾部标点（中英文），@att 引用名尾部应剥掉这些不会被安全路径使用。
 *  注：以点号结尾的附件文件名已被 sanitizeAttachmentPath 禁止（a. 与句末 . 歧义），因此这里剥尾点不丢真实文件。 */
const ATT_REF_TRAILING_PUNCT = new Set([
  ",", ";", ":", ".", "!", "?", ")", "]", "}", "\"", "'", "<", ">", "*",
  "，", "。", "！", "？", "；", "：", "）", "】", "〉", "》", "」", "』", "”", "’", "“", "‘", "、", "…", "〕", "］",
]);

/** 把正则捕获到的 @att token 规整为稳定引用名：仅从尾部剥掉上述句末/分隔标点（含点号），
 *  然后校验为安全附件路径；无法合法返回 null（越界/恶意/残留非路径字符）。不扩大任意路径/URL。 */
function normalizeAttachmentRefToken(raw: string): string | null {
  let cur = raw;
  let guard = 0;
  while (cur.length > 0 && guard < 64 && ATT_REF_TRAILING_PUNCT.has(cur[cur.length - 1])) {
    cur = cur.slice(0, -1);
    guard++;
  }
  return isValidAttachmentPath(cur) ? cur : null;
}

/** @att token 边界：空白 + 强分隔符 + 中英文关闭/括号等（用于判断 @att 所在 token 的起止）。 */
const ATT_URL_TOKEN_BOUNDARY = /[\s()\[\]{}"'\x60<>\u3000\u3001\u3002\uFF08\uFF09\u3010\u3011\u300A\u300B\u300C\u300D\u201C\u201D\u2018\u2019]/;
/** URL 专用 token boundary：与上面相同但**不含** '[' ']'（保留 IPv6 bracket URL 的连续 token，如 `//[::1]/@att/x`）。 */
const ATT_URL_TOKEN_BOUNDARY_URL = /[\s()\{\}"'\x60<>\u3000\u3001\u3002\uFF08\uFF09\u3010\u3011\u300A\u300B\u300C\u300D\u201C\u201D\u2018\u2019]/;

/** 从 openIdx 处的 `(` 出发，找到与之配对的 `)`（处理嵌套括号、`\(`/`\)` 转义）；无配对返回 -1。 */
function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") return -1; // Markdown destination 不能跨行/后续正文，遇换行即非法
    if (ch === "\\") { i++; continue; } // 跳过转义
    if (ch === "(") depth++;
    else if (ch === ")") { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/** 判断 protocol-relative URL 的 authority（`//` 之后到下一个 URL 分隔符）是否为真实 URL 主机（域样/IPv4/IPv6 bracket/localhost），
 *  并支持 userinfo（user[:pass]@host）与 port、query/fragment。`//path/...` 这类裸词 host 视为普通正文/注释。 */
function isProtocolRelativeUrl(token: string): boolean {
  if (!token.startsWith("//")) return false;
  const rest = token.slice(2);
  // authority 分隔符：/ 空白 ) } , ; ? #（不含 [ ]，保留 IPv6 bracket）
  const end = rest.search(/[\/\s\)\}\},;?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const atIdx = authority.lastIndexOf("@");
  const hostPort = atIdx === -1 ? authority : authority.slice(atIdx + 1); // strip userinfo
  let host = hostPort;
  if (hostPort.startsWith("[")) {
    // IPv6 bracket: [addr] 或 [addr]:port
    const close = hostPort.indexOf("]");
    host = close === -1 ? hostPort : hostPort.slice(0, close + 1);
  } else {
    const colon = hostPort.indexOf(":");
    if (colon !== -1) host = hostPort.slice(0, colon); // strip port
  }
  if (host.startsWith("[") && host.endsWith("]")) return true;            // IPv6
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;                  // IPv4
  if (host === "localhost") return true;                                  // localhost
  if (/[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(host)) return true;             // 域样
  return false;
}

/** 判断 @att/ 是否位于 URL/目的地语境（scheme://、protocol-relative `//host`（域名样 host，含 userinfo）、或 Markdown 链接目标 `[x](DEST)`）——
 *  这类不应视为附件引用。采用 token 级识别，区分普通正文路径（`a/b/@att/x`、`foo//bar/@att/x`、`comment //path/@att/x`）。 */
function isAttachmentRefInURL(text: string, attIndex: number): boolean {
  // 1) Markdown 链接目标 [x](DEST) 里的 @att —— destination 起点即屏蔽目标内 token，且不吞后文。
  //    若同行闭合（findMatchingParen 找到 `)`），destination 为其区间；若未闭合/跨行（返回值 -1），
  //    destination 直到本行行末——后续正文（换行后）不受屏蔽。
  const before = text.slice(0, attIndex);
  const mdLink = before.lastIndexOf("](");
  if (mdLink >= 0) {
    const openBracket = before.lastIndexOf("[", mdLink);
    if (openBracket >= 0 && openBracket < mdLink) {
      const closeLink = findMatchingParen(text, mdLink + 1);
      let destEnd;
      if (closeLink !== -1) destEnd = closeLink; // 同行闭合
      else {
        // 未闭合/跨行：destination 到本行行末（不吞换行后的后续正文）
        const nl = text.indexOf("\n", mdLink + 2);
        destEnd = nl === -1 ? text.length : nl;
      }
      if (attIndex >= mdLink + 2 && attIndex < destEnd) return true;
    }
  }
  // 2) 定位 @att 所在的非分隔 token——为正确捕获 IPv6 bracket URL，URL 专用 boundary 不含 '[' ']'
  let tkStart = attIndex;
  while (tkStart > 0 && !ATT_URL_TOKEN_BOUNDARY_URL.test(text[tkStart - 1])) tkStart--;
  let tkEnd = attIndex;
  while (tkEnd < text.length && !ATT_URL_TOKEN_BOUNDARY_URL.test(text[tkEnd])) tkEnd++;
  const token = text.slice(tkStart, tkEnd);
  // scheme:// URL（如 https://）
  if (/[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(token)) return true;
  // protocol-relative URL：真实主机（域样/IPv4/IPv6 bracket/localhost，含 userinfo/port）；`//path/...` 视为普通正文/注释
  if (isProtocolRelativeUrl(token)) return true;
  return false;
}

/** 统一 token 化：遍历文本中所有 `@att/<name>`，跳过 URL 语境，去重返回 { valid, unsafe }。
 *  valid = 可归一化的稳定引用名；unsafe = 无法归一为合法安全路径的原始片段（越界/恶意/残留非路径字符）。 */
function collectAttachmentRefTokens(text: string): { valid: string[]; unsafe: string[] } {
  const valid: string[] = [];
  const unsafe: string[] = [];
  const seenValid = new Set<string>();
  const seenUnsafe = new Set<string>();
  // 仅捕获路径安全字符（[A-Za-z0-9._-] 与子目录分隔 /），让标点/中文词/括号等自然终止引用名，
  // 避免把句末/后续中文词并进引用名（如 @att/z.md。再 只捕获 z.md）。
  const re = /@att\/([A-Za-z0-9._\-\/]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (isAttachmentRefInURL(text, m.index)) continue; // URL 语境不作为引用
    const raw = m[1];
    const name = normalizeAttachmentRefToken(raw);
    if (name) { if (!seenValid.has(name)) { seenValid.add(name); valid.push(name); } }
    else { if (!seenUnsafe.has(raw)) { seenUnsafe.add(raw); unsafe.push(raw); } }
  }
  return { valid, unsafe };
}

/** 从正文/文本中解析出所有附件引用（@att/<relativeName>），返回去重、仅含安全路径的稳定顺序列表。
 *  尾部句末/分隔/中文/关闭括号标点会被剥离（如 `@att/x.png.` → `x.png`、`@att/a.md,` → `a.md`）；
 *  越界/恶意引用（../ 、.、绝对路径、残留非路径字符）被丢弃，不进入结果；
 *  URL 语境中的 `@att/`（如 `https://x/@att/a.md`、`[x](https://x/@att/a.md)`）不作为附件引用。
 *  所有消费方（count/展示/注入/validate）共用本解析语义。 */
export function parseAttachmentRefs(text: string): string[] {
  if (typeof text !== "string") return [];
  return collectAttachmentRefTokens(text).valid;
}

/** 尝试 lstat；不存在/出错返回 null。 */
function tryLstat(p: string): ReturnType<typeof lstatSync> | null {
  try { return lstatSync(p); } catch { return null; }
}

/** 确保 attachments 根存在并返回其 canonical realpath；根自身若为 symlink 一律拒绝。
 *  createDirs=true（store）会 mkdir 缺失根；createDirs=false（只读）时根缺失返回 null，不改变树。 */
function ensureAttachmentsRoot(root: string, createDirs = true): string | null {
  const dir = attachmentsDir(root);
  if (tryLstat(dir)?.isSymbolicLink()) {
    throw new GraphError(`attachments 根不允许是 symlink：${dir}`);
  }
  if (!tryLstat(dir)) {
    if (!createDirs) return null; // 只读操作：根不存在即视为无附件，不创建目录
    mkdirSync(dir, { recursive: true });
  }
  // 再检查（防 mkdir/realtime 竞态）：若已是 symlink，拒绝
  if (tryLstat(dir)?.isSymbolicLink()) {
    throw new GraphError(`attachments 根不允许是 symlink：${dir}`);
  }
  return realpathSync(dir);
}

/** attachments 根的 canonical 绝对路径（不创建目录；仅用于 prompt 展示，拒绝 symlink）。 */
export function attachmentsCanonicalPath(root: string): string {
  const dir = attachmentsDir(root);
  if (tryLstat(dir)?.isSymbolicLink()) {
    throw new GraphError(`attachments 根不允许是 symlink：${dir}`);
  }
  return resolve(dir);
}

/** 解析附件相对路径到 canonical 绝对路径，校验根/子目录 symlink 与越界；返回 {realRoot, segs, file}。
 *  createDirs=true 时缺失子目录会被创建（仅 store 用）；false 时缺失根/子目录返回 null，不改变树。 */
function resolveAttachmentPath(root: string, relPath: string, createDirs = false): { realRoot: string; segs: string[]; file: string } | null {
  const safeName = sanitizeAttachmentPath(relPath);
  const realRoot = ensureAttachmentsRoot(root, createDirs);
  if (realRoot === null) return null; // 根不存在：视为文件不存在
  const segs = safeName.split("/");
  const base = segs[segs.length - 1];
  let cur = realRoot;
  for (const seg of segs.slice(0, -1)) {
    // g-364：目录段同样可能只大小写不同（不敏感卷上 `Sub/` 与既有 `sub/` 是同一实体）。
    // 折叠命中时改用**磁盘实际段名**，使读/写/删除都落在真实条目上，且返回的引用名可用。
    const ent = resolveExistingEntry(cur, seg);
    const next = join(cur, ent ? ent.actual : seg);
    const st = tryLstat(next);
    if (st && st.isSymbolicLink()) throw new GraphError(`附件路径含 symlink 目录：${seg}`);
    if (st && !st.isDirectory()) throw new GraphError(`附件路径段不是目录：${seg}`);
    if (!st) {
      if (!createDirs) return null; // 父目录缺失 → 文件不存在（不创建）
      mkdirSync(next, { recursive: true });
    }
    const dirReal = realpathSync(next);
    if (!(dirReal === realRoot || dirReal.startsWith(realRoot + sep))) {
      throw new GraphError("附件路径越界（realpath 不在 attachments 根内）");
    }
    cur = dirReal;
  }
  // g-364：基名同样解析到磁盘实际拼写——不敏感卷上请求 `Foo.md` 可能解析到既有 `foo.md`；
  // 敏感卷上只有异名条目时 resolveExistingEntry 返回 null，仍按请求名新建（不产生假别名）。
  const baseEnt = resolveExistingEntry(cur, base);
  return { realRoot, segs, file: join(cur, baseEnt ? baseEnt.actual : base) };
}

/** 在真正执行 fs 操作前重验父目录仍安全（防 TOCTOU：解析后被替换为指向外部的 symlink）：
 *  父目录不得为 symlink，且其 realpath 须在 canonical attachments 根内。 */
function reassertContainedParent(attRootReal: string, file: string): void {
  const parent = dirname(file);
  const st = tryLstat(parent);
  if (st?.isSymbolicLink()) throw new GraphError("附件父目录被替换为 symlink，拒绝操作");
  let parentReal: string;
  try { parentReal = realpathSync(parent); } catch { throw new GraphError("附件父目录不可达，拒绝操作"); }
  if (!(parentReal === attRootReal || parentReal.startsWith(attRootReal + sep))) {
    throw new GraphError("附件路径越界（父目录 realpath 不在 attachments 根内）");
  }
}

/** 根据扩展名推断 Content-Type；标记安全内联与否（HTML/Markdown/SVG 等强制下载）。 */
export function attachmentContentType(name: string): { type: string; inline: boolean } {
  const ext = (basename(name).split(".").pop() ?? "").toLowerCase();
  const map: Record<string, string> = {
    txt: "text/plain", md: "text/plain", mdtext: "text/plain", html: "text/html", htm: "text/html",
    svg: "image/svg+xml", xml: "application/xml", css: "text/css", js: "text/javascript", json: "application/json",
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp",
    csv: "text/csv", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pdf: "application/pdf", zip: "application/zip", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };
  const type = map[ext] ?? "application/octet-stream";
  // 内联渲染有 XSS 风险的文本/标记类型 → 强制下载（不 inline）。Markdown(.md) 一律强制下载。
  const forceDownload = ext === "md" || ext === "mdtext" || ["text/html", "text/css", "text/javascript", "image/svg+xml", "application/xml", "text/markdown", "text/csv"].includes(type);
  return { type, inline: !forceDownload };
}

/**
 * g-643：**可内联预览的位图扩展名白名单**（唯一真源）。
 *
 * 只列真正能安全 `<img>` 渲染的位图：png/jpg/jpeg/gif/webp。**svg 不在其中**（可内嵌脚本，
 * 属 XSS 面，服务器已强制下载）；bmp 也不在其中（历史白名单里是 `image/bmp` inline，但本目标
 * 的完成证明区不做 bmp 预览，且客户端**不得**自己复制一份白名单来补漏——见 {@link attachmentPreview}）。
 *
 * 客户端拿到的判定来自 {@link attachmentPreview}（由本函数派生），不解析扩展名、不持有副本，
 * 因此「两套白名单漂移」这一类缺陷在结构上不可能发生。
 */
export const INLINE_IMAGE_EXTS = Object.freeze(["png", "jpg", "jpeg", "gif", "webp"] as const);

/** 附件是否属于可内联预览的位图（**派生**白名单 + 服务器的 inline 判定，双重条件缺一不可）。 */
export function isPreviewableImage(name: string): boolean {
  const ext = (basename(String(name ?? "")).split(".").pop() ?? "").toLowerCase();
  if (!(INLINE_IMAGE_EXTS as readonly string[]).includes(ext)) return false;
  return attachmentContentType(name).inline;
}

/**
 * g-643：附件**只读投影**用的安全元数据（不含任何磁盘绝对路径）。
 *
 * 为什么合进 core（而不是客户端自己推）：判据 5 要求「预览白名单单一真源」——客户端若按
 * 扩展名自己判 inline，就会与服务器 `content-disposition` 的判定形成两套规则，早晚漂移。
 * 本函数把 contentType / inline / previewable 一并算好下发，客户端只做展示。
 */
export function attachmentPreview(name: string): { contentType: string; inline: boolean; previewable: boolean } {
  const ct = attachmentContentType(name);
  return { contentType: ct.type, inline: ct.inline, previewable: isPreviewableImage(name) };
}


/** 读附件：校验根/子目录 symlink + 越界，返回 {buffer, size, digest, contentType, inline}。只读不创建目录。 */
export function readAttachment(root: string, name: string): { buffer: Buffer; size: number; digest: string; contentType: string; inline: boolean } {
  const r = resolveAttachmentPath(root, name);
  if (!r) throw new GraphError(`附件不存在：${name}`);
  const st = tryLstat(r.file);
  if (!st || !st.isFile() || st.isSymbolicLink()) throw new GraphError(`附件不存在或非普通文件：${name}`);
  reassertContainedParent(r.realRoot, r.file); // 读前重验父目录（防 TOCTOU 父目录替换 symlink 越界读）
  const buffer = readFileSync(r.file);
  const digest = createHash("sha1").update(buffer).digest("hex").slice(0, 16);
  const ct = attachmentContentType(name);
  return { buffer, size: buffer.length, digest, contentType: ct.type, inline: ct.inline };
}


/** 附件存储：把真实字节写入 .dsh-graph/attachments/<safeRelPath>（g-183）。
 *  - content/base64/bytes 三选一提供（支持文本、图片、csv/Excel、二进制）；
 *  - 路径规范化（可安全子目录）拒绝绝对路径、. / ..、NUL、反斜杠、冒号；
 *  - realpath/lstat 包含校验：attachments 根内任何途中目录/symlink 均被拒绝，落盘目标不越界；
 *  - 原子写：temp + fsync + rename；异常/中断不留半文件；
 *  - 覆盖保护：目标已存在且内容相同 → 幂等返回**磁盘实际引用名**；内容不同 → 追加短 digest 唯一名，绝不覆盖；
 *  - g-364：在大小写不敏感卷（APFS 默认 / WSL drvfs / 部分网络挂载）上，请求名可能只与既有条目
 *    相差大小写——此时**返回磁盘实际名**（不是请求拼写）并复用/派生到真实条目上，避免返回一个
 *    磁盘上并不存在的名字（那会让 @att 引用在大小写敏感卷上悬空）。
 *  - 返回稳定、可审计的相对引用名（供 @att/<name> 引用）。 */
export function storeAttachment(
  root: string,
  opts: { name: string; content?: string; base64?: string; bytes?: Uint8Array | number[]; actor: string },
): string {
  const relPath = sanitizeAttachmentPath(opts.name);
  let data: Buffer;
  if (opts.bytes) {
    data = Buffer.from(opts.bytes);
  } else if (opts.base64 !== undefined) {
    data = Buffer.from(opts.base64, "base64");
  } else if (opts.content !== undefined) {
    data = Buffer.from(opts.content, "utf8");
  } else {
    throw new GraphError("storeAttachment 需要提供 content/base64/bytes 之一");
  }
  if (data.length === 0) throw new GraphError("附件内容为空");
  if (data.length > MAX_ATTACHMENT_BYTES) {
    throw new GraphError(`附件过大（${data.length} 字节 > ${MAX_ATTACHMENT_BYTES}），拒绝存储`);
  }
  const r = resolveAttachmentPath(root, relPath, true);
  if (!r) throw new GraphError("附件存储失败：attachments 根不可用"); // createDirs=true 下根缺失会被创建，不应为 null
  const { realRoot: attRootReal, file } = r;
  const parentReal = dirname(file);
  if (!(parentReal === attRootReal || parentReal.startsWith(attRootReal + sep))) {
    throw new GraphError("附件路径越界（realpath 不在 attachments 根内）");
  }
  const digest = createHash("sha1").update(data).digest("hex");
  /** 相对 attachments 根的**磁盘实际**引用名（目录段已 canonical，基名取真实条目拼写）。 */
  const relOf = (abs: string): string => relative(attRootReal, abs).split(sep).join("/");
  let target = file;
  let finalRel = relOf(file);
  const tst = tryLstat(target);
  if (tst) {
    if (tst.isSymbolicLink()) throw new GraphError(`附件目标存在且为 symlink：${relPath}`);
    if (!tst.isFile()) throw new GraphError(`附件目标非普通文件：${relPath}`);
    const actualBase = basename(target);
    if (readFileSync(target).equals(data)) return finalRel; // 幂等：同内容复用，返回磁盘实际名，不覆盖
    // 内容不同 → 唯一名（追加短 digest）。基名取**磁盘实际基名**，与目录既有拼写约定一致。
    const dot = actualBase.lastIndexOf(".");
    const b = dot > 0 ? actualBase.slice(0, dot) : actualBase;
    const e = dot > 0 ? actualBase.slice(dot) : "";
    const newBase = `${b}-${digest.slice(0, 8)}${e}`;
    // g-364：唯一名同样按卷语义解析——不敏感卷上它可能命中一个仅大小写不同的既有条目
    // （同一内容的重复存储应幂等返回磁盘实际名，而不是报「已存在」）。
    const newEnt = resolveExistingEntry(parentReal, newBase);
    target = join(parentReal, newEnt ? newEnt.actual : newBase);
    finalRel = relOf(target);
    const ntst = tryLstat(target);
    if (ntst) {
      if (ntst.isSymbolicLink() || !ntst.isFile()) {
        throw new GraphError(`唯一名目标不可用（非普通文件）：${finalRel}`);
      }
      if (!readFileSync(target).equals(data)) {
        throw new GraphError(`唯一名目标已存在且内容不同：${finalRel}`); // 摘要碰撞：明确拒绝，绝不覆盖
      }
      // 同内容：幂等返回磁盘实际名（此前会误报「唯一名目标已存在」）
    }
  }
  reassertContainedParent(attRootReal, target); // 写前重验父目录（防 TOCTOU 父目录替换 symlink 越界写）
  atomicWrite(target, data);
  appendEvent(root, {
    actor: opts.actor,
    event: "attachment.stored",
    details: { name: finalRel, digest: digest.slice(0, 16) },
  });
  return finalRel;
}

/** 递归列出项目全部附件相对路径（含安全子目录；目录不存在返回空）。 */
export function listAttachments(root: string): string[] {
  // 根 symlink 拒绝（即使 dangling：lstat 才能识别；existsSync 跟随连接可能返回 false 静默 []）
  const rootSt = tryLstat(attachmentsDir(root));
  if (!rootSt) return [];
  if (rootSt.isSymbolicLink()) throw new GraphError(`attachments 根不允许是 symlink：${attachmentsDir(root)}`);
  const dir = ensureAttachmentsRoot(root, false);
  if (!dir) return [];
  const out: string[] = [];
  const walk = (rel: string) => {
    const abs = join(dir, rel);
    const ents = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      // 隐藏文件/.gitkeep/.tmp-*/.trash-* 均跳过（残留内部 temp/trash 不视为附件）
      if (e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk("");
  return out;
}

/** 附件信息：仅在文件实际存在时返回 {name,size,digest,exists}，否则 exists=false。
 *  g-643：`contentType` / `inline` / `previewable` **恒有值**（由 {@link attachmentPreview} 从扩展名
 *  派生，与服务器 `content-disposition` 判定同源）；文件不存在时同样给出类型判定，
 *  以便只读投影在「悬空引用」情形下仍能告诉客户端「这本该是张图，但文件不在了」。
 *  三者都不含任何磁盘路径——安全白名单仍是**单一真源**（见 {@link INLINE_IMAGE_EXTS}）。 */
export function attachmentInfo(root: string, name: string): {
  name: string; exists: boolean; size: number | null; digest: string | null;
  contentType: string; inline: boolean; previewable: boolean;
} {
  const safeName = sanitizeAttachmentPath(name);
  const preview = attachmentPreview(safeName);
  try {
    const { buffer } = readAttachment(root, safeName);
    return {
      name: safeName, exists: true, size: buffer.length,
      digest: createHash("sha1").update(buffer).digest("hex").slice(0, 16),
      ...preview,
    };
  } catch {
    return { name: safeName, exists: false, size: null, digest: null, ...preview };
  }
}

/**
 * g-643：**不抛错**的附件安全信息查询——给「完成证明」等只读投影用。
 * 脏数据（越界、绝对路径、恶意名字）在这里退化为 `{ name: <原样截断>, exists: false, ... }`，
 * 绝不因为一条坏引用让整个目标详情报错（判据 8：附件不可读/不存在时降级为明确占位）。
 * 返回的名字**只**是引用名（attachment 目录内的相对名），不含宿主绝对路径。
 */
export function attachmentInfoSafe(root: string, name: string): {
  name: string; exists: boolean; size: number | null;
  contentType: string; inline: boolean; previewable: boolean;
} {
  try {
    const info = attachmentInfo(root, name);
    // digest 不进证明投影（与附件元数据契约无关，且没有展示价值）。
    return { name: info.name, exists: info.exists, size: info.size, contentType: info.contentType, inline: info.inline, previewable: info.previewable };
  } catch {
    return {
      name: String(name ?? "").slice(0, 200), exists: false, size: null,
      contentType: "application/octet-stream", inline: false, previewable: false,
    };
  }
}


/** 把附件引用名解析到 **canonical 文件路径**（存在且为普通文件时）；不抛错。
 *  g-364：用于判断两个拼写是否指向**同一实体**——不敏感卷上 `Foo.md` 与 `foo.md` 是同一文件，
 *  只有按同一性而非按字面相等计数，才不会把「仍被 @att/旧拼写 引用」的附件判为可删。 */
function resolveExistingAttachmentReal(root: string, name: string): string | null {
  try {
    const r = resolveAttachmentPath(root, name, false);
    if (!r) return null;
    const st = tryLstat(r.file);
    if (!st || !st.isFile() || st.isSymbolicLink()) return null;
    return realpathSync(r.file);
  } catch {
    return null;
  }
}

/** 统计某个附件相对路径在「所有 goal 正文 + 所有卡片正文（自有卡 + 共享池，含已归档）」中的引用次数。
 *  g-364：字面同名**或解析到同一 canonical 文件**（大小写/规范化别名指向同一实体）都计入，
 *  绝不因拼写差异漏计而让删除留下悬空引用。 */
export function attachmentReferenceCount(root: string, name: string): number {
  const safeName = sanitizeAttachmentPath(name);
  const targetReal = resolveExistingAttachmentReal(root, safeName);
  let count = 0;
  const bodies: string[] = [];
  for (const gfile of listGoalFiles(root, { includeArchived: true })) {
    try { bodies.push(loadGoal(gfile).body); } catch { /* 跳过 */ }
    if (basename(gfile) === "goal.md") {
      const cdir = join(dirname(gfile), "cards");
      if (existsSync(cdir)) {
        for (const f of readdirSync(cdir)) {
          if (!f.endsWith(".md")) continue;
          try { bodies.push(loadGoal(join(cdir, f)).body); } catch { /* 跳过 */ }
        }
      }
    }
  }
  const sdir = sharedCardsDir(root);
  if (existsSync(sdir)) {
    for (const f of readdirSync(sdir)) {
      if (!f.endsWith(".md")) continue;
      try { bodies.push(loadGoal(join(sdir, f)).body); } catch { /* 跳过 */ }
    }
  }
  // 用 parseAttachmentRefs 精确计数：仅当正文实际解析出该附件 ref 才 +1（避免 foo 误配 foo2）。
  // 别名判定按「解析到同一 canonical 文件」——精确同名仍是最常见分支，先判以免多跑 fs。
  for (const body of bodies) {
    const refs = parseAttachmentRefs(body);
    if (refs.includes(safeName)) { count++; continue; }
    if (!targetReal) continue;
    if (refs.some((ref) => resolveExistingAttachmentReal(root, ref) === targetReal)) count++;
  }
  return count;
}

/** 显式删除附件；仍被引用的附件禁止删除（解除/删除卡片不误删仍引用附件）。
 *  根/子目录 symlink 与越界由 resolveAttachmentPath 统一拒绝。
 *  g-364：引用计数按「解析到同一实体」统计（别名拼写也算），事件记录**磁盘实际名**——
 *  删除请求可以只大小写不同，但账本与磁盘必须一致（不留下对不上盘的 slug）。 */
export function deleteAttachment(root: string, name: string, opts: { actor: string }): void {
  const safeName = sanitizeAttachmentPath(name);
  const r = resolveAttachmentPath(root, safeName);
  if (!r) throw new GraphError(`附件不存在：${safeName}`);
  const st = tryLstat(r.file);
  if (!st || !st.isFile() || st.isSymbolicLink()) throw new GraphError(`附件不存在或非普通文件：${safeName}`);
  const actualRel = relative(r.realRoot, r.file).split(sep).join("/");
  const refs = attachmentReferenceCount(root, safeName);
  if (refs > 0) {
    throw new GraphError(`附件 ${safeName} 仍被 ${refs} 处引用，不能删除——请先解除引用`);
  }
  // 原子删除：先 rename 到同目录 trash（原子、内容保留），再记事件；事件失败则 rename 回滚；最后删 trash。
  // 覆盖 rm 失败（rename 抛错，文件仍在）与事件失败（文件恢复原状，事件缺失不漂移）。
  reassertContainedParent(r.realRoot, r.file);
  const trash = join(dirname(r.file), `.trash-${basename(r.file)}-${randomUUID()}`);
  try {
    renameSync(r.file, trash);
  } catch (e) {
    throw new GraphError(`附件删除失败，文件仍在：${safeName}（${String((e as Error).message)}）`);
  }
  let eventErr: unknown = null;
  try {
    appendEvent(root, { actor: opts.actor, event: "attachment.deleted", details: { name: actualRel } });
  } catch (e) {
    eventErr = e;
  }
  if (eventErr) {
    // 补偿恢复：把 trash 还原回 file（原子 rename），避免“文件已删、事件缺失”
    try {
      renameSync(trash, r.file);
    } catch (re) {
      throw new GraphError(`附件 ${safeName} 已删除但事件记录失败且恢复失败，需人工核对（${String((re as Error).message)}）`);
    }
    throw new GraphError(`附件 ${safeName} 已删除但事件记录失败，已恢复原状（${String((eventErr as Error).message)}）`);
  }
  // 事件成功：清理 trash（best-effort；残留的 .trash-* 为隐藏文件，listAttachments 过滤，不视为附件）
  try { rmSync(trash, { force: true }); } catch { /* 残留 .trash-* 过滤 */ }
}

/** 校验所有 goal 正文与卡片正文中 @att 引用：越界/不安全 ref 报错、引用缺失文件报错（g-183 返工 #7）。 */
export function attachmentProblems(root: string): string[] {
  const problems: string[] = [];
  const checkBody = (where: string, body: string): void => {
    // 消费统一 token 化（与 parseAttachmentRefs 同一语义），按 ref 去重，避免重复问题
    const { valid, unsafe } = collectAttachmentRefTokens(body);
    for (const raw of unsafe) {
      // 无法成为合法安全路径 → 不安全引用（越界/恶意/残留非路径字符）
      problems.push(`${where}: 附件引用不安全 @att/${raw}`);
    }
    for (const name of valid) {
      // 存在性：需能被安全解析且文件存在（只读解析，不创建目录）
      try {
        const r = resolveAttachmentPath(root, name);
        if (!r) { problems.push(`${where}: 附件引用不存在 @att/${name}`); continue; }
        const st = tryLstat(r.file);
        if (!st || !st.isFile() || st.isSymbolicLink()) { problems.push(`${where}: 附件引用不存在 @att/${name}`); continue; }
        // g-364：**只读诊断**——引用拼写与磁盘实际条目名仅大小写/规范化不同（靠卷别名才解析得到）。
        // 这不是可自动修的问题（不自动改名/删数据/迁移引用）：该引用搬到大小写敏感卷（Linux ext4）
        // 上就会悬空，故如实报告并提示手工改名。大小写敏感卷上异名引用根本解析不到文件，
        // 走上面「引用不存在」分支，本诊断不会误报。
        const actualRel = relative(r.realRoot, realpathSync(r.file)).split(sep).join("/");
        if (actualRel !== name) {
          problems.push(
            `${where}: 附件引用 @att/${name} 依赖卷的大小写别名（磁盘实际名 @att/${actualRel}）——` +
              "在大小写敏感卷上会悬空，请手工改为实际名",
          );
        }
      } catch (e) {
        problems.push(`${where}: 附件引用无法解析 @att/${name}：${(e as Error).message}`);
      }
    }
  };
  for (const gfile of listGoalFiles(root, { includeArchived: true })) {
    let doc: GoalDoc;
    try { doc = loadGoal(gfile); } catch { continue; }
    const label = `目标 ${String(doc.meta.id ?? basename(gfile))}`;
    checkBody(label, doc.body);
    if (basename(gfile) === "goal.md") {
      const cdir = join(dirname(gfile), "cards");
      if (existsSync(cdir)) {
        for (const f of readdirSync(cdir)) {
          if (!f.endsWith(".md")) continue;
          try { checkBody(`${label}/卡片 ${f}`, loadGoal(join(cdir, f)).body); } catch { /* 跳过 */ }
        }
      }
    }
  }
  const sdir = sharedCardsDir(root);
  if (existsSync(sdir)) {
    for (const f of readdirSync(sdir)) {
      if (!f.endsWith(".md")) continue;
      try { checkBody(`共享卡 ${f}`, loadGoal(join(sdir, f)).body); } catch { /* 跳过 */ }
    }
  }
  return problems;
}


function collectionGoalOf(root: string, cardId: string, meta: Record<string, any>): string | undefined {
  if (meta.collection_goal || meta.status !== "collecting") return meta.collection_goal;
  const event = readEvents(root).reverse().find((entry) => entry.event === "card.collecting" && entry.details?.card === cardId);
  return event?.details?.child_id === meta.child_id ? event?.goal ?? undefined : undefined;
}

export function fillCard(
  root: string,
  goalId: string,
  cardId: string,
  opts: { text?: string; contentRef?: string; summary?: string; by: string; actor: string;
    strictCollector?: boolean; authorizeRecovery?: (childId: string, parentSessionId: string | null) => void },
): void {
  return withLocalLock(root, `collection-${assertSafeId(cardId, "卡片 id")}`, () => {
  const { file, doc, scope } = loadCard(root, goalId, cardId);
  const collectionGoal = collectionGoalOf(root, cardId, doc.meta);
  if ((collectionGoal !== undefined || (doc.meta.status === "collecting" && scope === "shared")) && collectionGoal !== goalId) {
    throw new GraphError(`卡片 ${cardId} 的收集归属于其他目标`);
  }
  let recoveredChild: string | undefined;
  if (opts.authorizeRecovery) {
    if (doc.meta.status !== "collecting" || !doc.meta.child_id || collectionGoal !== goalId) {
      throw new GraphError(`卡片 ${cardId} 没有可恢复的收集绑定`);
    }
    recoveredChild = String(doc.meta.child_id);
    opts.authorizeRecovery(recoveredChild, doc.meta.parent_session_id ?? null);
  }

  // g-145：绑定保护——如果卡片处于 collecting 状态且有 child_id，
  // 则只有绑定的 child 或非 collect agent（human/supervisor 通过工具调用）可以填充。
  // human actor 以 "human:" 开头；supervisor/其他 agent 以 "agent:" 开头但 by !== child_id。
  // g-183 返工：共享卡（scope=shared）collecting 时只允许唯一权威收集者（或 human override）写，
  //  其他充填者硬拒绝（判据 #6「其他 goal 只能引用 filled/reviewed，不并行写入」）；
  //  goal 自有卡保持 g-145 既有软语义（记 mismatch 事件但允许写入）。
  if (doc.meta.child_id && (doc.meta.status === "collecting" || (opts.strictCollector && collectionGoal))) {
    const isBoundChild = opts.by === doc.meta.child_id || opts.by === `agent:${doc.meta.child_id}`;
    const isHuman = opts.actor.startsWith("human:");
    if (!isBoundChild && !isHuman && !recoveredChild) {
      appendEvent(root, {
        actor: opts.actor,
        event: "card.fill_mismatch",
        goal: goalId,
        details: {
          card: cardId,
          by: opts.by,
          expected_child: doc.meta.child_id,
          message: "填充者与绑定的 child 不匹配"
        },
      });
      if (scope === "shared" || opts.strictCollector) {
        throw new GraphError(
          `${scope === "shared" ? "共享卡" : "卡片"} ${cardId} 绑定至 ${doc.meta.child_id}，只有绑定的收集者（或 human override）可写入`,
        );
      }
    }
  }

  if (opts.text !== undefined) doc.body = "\n" + opts.text + "\n";
  if (opts.contentRef !== undefined) doc.meta.content_ref = opts.contentRef;
  if (opts.summary !== undefined) doc.meta.summary = opts.summary;
  doc.meta.status = "filled";
  doc.meta.filled_by = opts.by;
  doc.meta.filled_at = nowIso();
  appendEvent(root, {
    actor: opts.actor,
    event: "card.filled",
    goal: goalId,
    details: { card: cardId, by: opts.by, ...(recoveredChild ? { recovered_child: recoveredChild } : {}) },
  });
  saveGoal(file, doc);
  });
}

export function reviewCard(
  root: string,
  goalId: string,
  cardId: string,
  opts: { by: string; actor: string },
): void {
  const { file, doc } = loadCard(root, goalId, cardId);
  if (doc.meta.status !== "filled") {
    throw new GraphError(`卡片 ${cardId} 状态为 ${doc.meta.status}，只有 filled 可复核`);
  }
  doc.meta.status = "reviewed";
  saveGoal(file, doc);
  appendEvent(root, {
    actor: opts.actor,
    event: "card.reviewed",
    goal: goalId,
    details: { card: cardId, by: opts.by },
  });
}

/** g-501：deleteCard 的删除结果——`scope` 如实回报被删卡片的归属，
 *  便于工具层把「删的是共享池实体」与「删的是目标自有卡」区分开（调用方据此提示）。 */
export interface DeleteCardResult {
  card: string;
  scope: CardScope;
  /** 删除后该卡的剩余引用数（自有卡恒为 0；共享卡删除前已校验为 0）。 */
  refCount: number;
}

/** 删除上下文卡片（g-128）：删卡片文件 + context_cards 移除引用 + 记 card.deleted 事件（事件先行 R-02）。
 *  前置校验：卡片存在；正在收集中的卡片（status=collecting）拒绝删除（需先停止子代理）。
 *  g-183：被引用的共享卡不可经 deleteCard 删除——共享卡走 deleteSharedCard（零引用显式删除）。
 *  g-501：**零引用共享卡**改为可经 deleteCard 直接显式删除（补齐「会话内无 shared_cards 模块工具」
 *  时的安全删除通道）；**非零引用**共享卡仍严格拒绝（避免删掉其他 goal 仍在用的实体）。
 *
 *  解析顺序（g-501 修正的关键点）：共享池按 **cardId 直查**优先。
 *   理由：零引用共享卡**必然**已不在任何 goal 的 `context_cards` 里，而 `resolveCard` 对共享卡要求
 *   「调用 goal 仍引用它」才能解析 ⇒ 若沿用 `loadCard`，零引用共享卡将**永远无法被解析**，
 *   「零引用可删」形同虚设。故此处先判共享池存在性，再走共享分支；否则退回自有卡解析。
 *   访问边界不放松：共享卡删除仍受 collecting 守卫 + 引用计数门禁约束（**非零引用一律拒绝**），
 *   因此「绕过 goal 引用解析」不会带来越权删除——被其他 goal 引用的卡依旧删不掉。
 *
 *  共享卡删除走与 deleteSharedCard 同一条权威路径（同一守卫 + 同一门禁 + 同一事件），本函数不另写一份。
 *  返回 DeleteCardResult（scope 与剩余引用数）。 */
export function deleteCard(
  root: string,
  goalId: string,
  cardId: string,
  opts: { actor: string },
): DeleteCardResult {
  const cardIdSafe = assertSafeId(cardId, "卡片 id");
  const sharedFile = join(sharedCardsDir(root), `${cardIdSafe}.md`);
  if (existsSync(sharedFile)) {
    // g-501：零引用共享卡可删；非零引用由 deleteSharedCard 统一拒绝（同因同话；collecting 同源守卫）。
    deleteSharedCard(root, cardIdSafe, { actor: opts.actor });
    return { card: cardIdSafe, scope: "shared", refCount: referenceCount(root, cardIdSafe) };
  }
  const { file, doc, scope } = loadCard(root, goalId, cardIdSafe);
  // 前置校验：正在收集中的卡片不可删除（自有卡；共享卡的同一守卫在 deleteSharedCard 内）
  if (doc.meta.status === "collecting") {
    throw new GraphError(`卡片 ${cardIdSafe} 正在收集子代理中，不能删除——请先停止子代理或等其完成`);
  }
  // 事件先行（R-02）
  appendEvent(root, {
    actor: opts.actor,
    event: "card.deleted",
    goal: goalId,
    details: { card: cardIdSafe, title: doc.meta.title, kind: doc.meta.kind },
  });
  // 从 goal 的 context_cards 移除引用
  const goalFile = findGoalFile(root, goalId);
  const goalDoc = loadGoal(goalFile);
  if (Array.isArray(goalDoc.meta.context_cards)) {
    const idx = goalDoc.meta.context_cards.indexOf(cardIdSafe);
    if (idx >= 0) {
      goalDoc.meta.context_cards.splice(idx, 1);
      saveGoal(goalFile, goalDoc);
    }
  }
  // 删卡片文件
  rmSync(file, { force: true });
  return { card: cardIdSafe, scope, refCount: 0 };
}

/** g-501：共享卡引用的**保底**解除通道——不依赖 `shared_cards` 模块被裁剪关闭的四个共享池工具
 *  （graph_detach_shared_card / graph_list_shared_cards / graph_attach_shared_card / graph_convert_*）。
 *
 *  与 `removeSharedCardRef` 的关系（不新增第二份语义）：
 *   · 二者共用同一条落地实现——本函数只是「不带 owner/主管鉴权的核心解引用入口」，
 *     鉴权一律留在工具层（`authorizeSharedCardLink`），因此**不产生第二条授权真源**；
 *   · 语义完全一致：卡本体保留在共享池、记 `card.shared_unreferenced` 事件、`collecting` 拒绝解除。
 *
 *  存在意义：`graph_delete_card` **不受**任何模块开关管理 ⇒ 当会话内 `shared_cards: false` 关闭时，
 *  它仍在模型可见工具面内。本函数据此让「解除引用」在无模块工具时仍有可达路径（避免操作死锁），
 *  与「零引用共享卡可经 graph_delete_card 直接删除」共同构成保底闭环。
 *  注意：本函数本身仍是 ops 层公开 API（REST/测试可直接用），**工具面暴露必须走 graph_delete_card 的
 *  `detachOnly` 开关**，不得新增第二个共享池专属工具名（否则会被模块映射表的命名面前缀吞并）。 */
export function detachSharedCardRef(root: string, goalId: string, sharedId: string, actor: string): number {
  removeSharedCardRef(root, goalId, sharedId, actor);
  return referenceCount(root, sharedId);
}

/** g-388：共享卡「正在收集」冲突文案的唯一真源——bindCardChild 的拒绝与 spawn 前准入共用同一句，
 *  保证同因同话（避免两处文案各自漂移）。 */
function collectConflictMessage(cardId: string, childId: string): string {
  return `共享卡 ${cardId} 正在由 ${childId} 收集，不能并行收集——只允许一个权威收集者（如需重收先停止该子代理）`;
}

/** g-388：收集派发的 spawn 前准入门禁——与 bindCardChild 的 g-183 拒绝条件严格同源
 *  （共享卡 + status=collecting + 已有 child_id）。把冲突判定前移到 spawn 之前，避免
 *  「先启动 child、再在绑定时被拒」留下无人追踪且仍在写卡的孤儿 worker。
 *  通过返回 void；冲突抛 GraphError（文案与 bindCardChild 逐字一致）。
 *  自有卡（scope=goal）沿用 g-119 语义（换 child 重收仍正常写），不在此拦截。 */
export function assertCollectAdmission(root: string, goalId: string, cardId: string): void {
  const { doc, scope } = loadCard(root, goalId, cardId);
  if (doc.meta.status === "filled" || doc.meta.status === "reviewed") {
    throw new GraphError(`卡片 ${cardId} 已回填，不能重新派发收集`);
  }
  if (scope === "shared" && doc.meta.status === "collecting" && doc.meta.child_id) {
    throw new GraphError(collectConflictMessage(cardId, String(doc.meta.child_id)));
  }
}

/** 把收集子代理绑定到卡片（g-109）：写 child_id/parent_session_id、置 status=collecting，并记 card.collecting 事件（事件先行）。
 *  g-119：幂等——同一 child_id+parent_session_id 对同一卡片重复绑定（状态已 collecting）为 no-op，
 *  不重写、不重复记事件（防重试/重复派发刷事件流）；换 child（重新收集）或换 parent 仍正常写。
 *  g-194：支持持久化 provider / model。 */
export function bindCardChild(
  root: string,
  goalId: string,
  cardId: string,
  opts: {
    childId: string;
    parentSessionId?: string | null;
    actor: string;
    provider?: string | null;
    model?: string | null;
    replaceLegacy?: string;
  },
): void {
  return withLocalLock(root, `collection-${assertSafeId(cardId, "卡片 id")}`, () => {
  const { file, doc, scope } = loadCard(root, goalId, cardId);
  const parentSessionId = opts.parentSessionId ?? null;
  const collectionGoal = collectionGoalOf(root, cardId, doc.meta);
  if (collectionGoal && collectionGoal !== goalId) {
    throw new GraphError(`卡片 ${cardId} 的收集归属于其他目标`);
  }
  const legacyReplacement = opts.replaceLegacy !== undefined;
  if (legacyReplacement && (doc.meta.status !== "collecting" || doc.meta.child_id !== opts.replaceLegacy ||
      doc.meta.parent_session_id !== parentSessionId || collectionGoal !== goalId)) {
    throw new GraphError(`卡片 ${cardId} 的历史绑定或收集目标不可确认`);
  }
  if (doc.meta.status === "filled" || doc.meta.status === "reviewed") {
    if (doc.meta.filled_by === opts.childId || doc.meta.filled_by === `agent:${opts.childId}`) return;
    throw new GraphError(`卡片 ${cardId} 已由其他调用者回填，不能覆盖收集状态`);
  }
  // g-183：共享卡 collecting 时只允许一个权威收集者——换 child 重新收集被拒绝（判据 #6）。
  if (!legacyReplacement && scope === "shared" && doc.meta.status === "collecting" && doc.meta.child_id && doc.meta.child_id !== opts.childId) {
    throw new GraphError(collectConflictMessage(cardId, String(doc.meta.child_id)));
  }
  const provider = opts.provider !== undefined ? (opts.provider || null) : (doc.meta.provider ?? null);
  const model = opts.model !== undefined ? (opts.model || null) : (doc.meta.model ?? null);
  if (
    doc.meta.status === "collecting" &&
    doc.meta.child_id === opts.childId &&
    (doc.meta.parent_session_id ?? null) === parentSessionId &&
    (doc.meta.provider ?? null) === provider &&
    (doc.meta.model ?? null) === model
  ) {
    return;
  }
  doc.meta.child_id = opts.childId;
  doc.meta.collection_goal = goalId;
  doc.meta.parent_session_id = parentSessionId;
  doc.meta.status = "collecting";
  if (provider) doc.meta.provider = provider;
  else if (doc.meta.provider) delete doc.meta.provider;
  if (model) doc.meta.model = model;
  else if (doc.meta.model) delete doc.meta.model;
  const details: Record<string, any> = { card: cardId, child_id: opts.childId };
  if (legacyReplacement) details.replaced_legacy_child = opts.replaceLegacy;
  if (provider) details.provider = provider;
  if (model) details.model = model;
  appendEvent(root, {
    actor: opts.actor,
    event: "card.collecting",
    goal: goalId,
    details,
  });
  saveGoal(file, doc);
  });
}

// ---- 已收集卡片成果注入（g-120） ----

export interface HarvestedCard {
  id: string;
  title: string;
  /** 兼容读取的旧 kind 字段；业务不再按 kind 分支（g-183）。 */
  kind: string;
  status: string;
  summary: string | null;
  /** g-183：卡片作用域（goal=自有 / shared=共享），注入段据此标注共享标签 */
  scope: CardScope;
  /** 卡片正文全文（trim 后；空卡片为 ""） */
  content: string;
  /** g-183：正文引用的附件相对路径（@att/<name> 的 name 部分），稳定、可审计 */
  attachments: string[];
  /** g-183：卡片的唯一审计摘要（sha1 前 16 位，供注入段可审计）。 */
  digest: string | null;
  /** 卡片文件的**工作区相对**路径（用于预算超限时精确按需查阅；g-447：以实际解析出的图根为基准）。 */
  path?: string;
}

/** 读取卡片正文中引用的附件相对路径（安全过滤）。 */
function cardAttachmentNames(doc: GoalDoc): string[] {
  return parseAttachmentRefs(doc.body);
}

/** 计算某附件的简短审计摘要（sha1 前 16 位）；文件不可读返回 null。 */
export function attachmentDigest(root: string, name: string): string | null {
  try {
    const safeName = sanitizeAttachmentPath(name);
    const r = resolveAttachmentPath(root, safeName);
    if (!r) return null;
    const st = tryLstat(r.file);
    if (!st || !st.isFile() || st.isSymbolicLink()) return null;
    return createHash("sha1").update(readFileSync(r.file)).digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}

/** 按 context_cards 顺序读取 filled/reviewed 卡片的成果（title+summary+正文全文），
 *  跳过 empty/collecting；无成果卡片时返回空数组（g-120）。
 *  悬空引用与坏卡片跳过（由 validate 报告），不在此抛错。
 *  g-183：共享引用解析到共享池权威内容（各 goal 引用读同一份）；
 *  引用 id 经 assertSafeId 安全解析，恶意/越界 ref 被跳过（统一安全解析）。 */
/** 将 graph 内部卡片路径转换为相对工作区根的精确路径（供执行者按需读取）。
 *  g-447：以**实际解析出的图根**为基准 —— 图根真源是 `core/root.ts` 的
 *  `resolveCanonicalRoot(config, workspace)`（相对值基于 workspace、绝对值独立覆盖）。调用方把该次
 *  解析所用的**同一个 workspace** 传进来即可，此处不再自造第二套解析：
 *  传入 `workspaceRoot` 时直接返回 `relative(workspaceRoot, cardFile)` ⇒ 默认根 `.dsh-graph/…`、
 *  相对自定义根 `board-a/…`、嵌套 `boards/board-n/…`、工作区内绝对根按 workspace 相对展开，
 *  均指向**真实卡片文件**。旧写法无条件硬拼 `.dsh-graph`：自定义根下会指向默认根的同名卡片
 *  （内容/digest 不符＝静默误读）或根本不存在的文件。
 *  工作区外的绝对根展开为 `../…` 形态（不申请任何额外读取权限；该形态未验证）。
 *  未传 `workspaceRoot` 时保持 g-429 旧契约（仅默认根形态精确），供既有调用方兼容。 */
export function toWorkspaceCardPath(root: string, cardFile: string, workspaceRoot?: string): string {
  if (typeof workspaceRoot === "string" && workspaceRoot !== "") {
    return normalizeRelPath(relative(resolve(workspaceRoot), resolve(cardFile)));
  }
  // g-429：走归一化（Windows 上 `relative()` 产出 `\`，旧写法 `startsWith(".dsh-graph/")` 不命中
  // ⇒ 落进 join 分支拼出 `.dsh-graph\.dsh-graph\…` 的重复前缀）。返回值为 POSIX `/` 形态（注入契约）。
  if (basename(root) === ".dsh-graph") {
    return normalizeRelPath(relative(dirname(root), cardFile));
  }
  const rel = normalizeRelPath(relative(root, cardFile));
  return relPathStartsWithSegments(rel, [".dsh-graph"]) ? rel : join(".dsh-graph", rel);
}

export function harvestedCards(root: string, goalId: string, workspaceRoot?: string): HarvestedCard[] {
  const file = findGoalFile(root, goalId);
  const dir = basename(file) === "goal.md" ? dirname(file) : null;
  const doc = loadGoal(file);
  const refs = Array.isArray(doc.meta.context_cards) ? doc.meta.context_cards : [];
  const out: HarvestedCard[] = [];
  for (const ref of refs) {
    const id = String(ref);
    let cardFile: string | null = null;
    let scope: CardScope = "goal";
    let relPath: string | null = null;
    try {
      assertSafeId(id, "卡片 id");
    } catch {
      continue; // 越界/恶意 ref 跳过（validate 会报告）
    }
    if (dir) {
      const ownFile = join(dir, "cards", `${id}.md`);
      if (existsSync(ownFile)) {
        cardFile = ownFile;
        scope = "goal";
        relPath = toWorkspaceCardPath(root, ownFile, workspaceRoot);
      }
    }
    if (!cardFile) {
      const sharedFile = join(sharedCardsDir(root), `${id}.md`);
      if (!existsSync(sharedFile)) continue; // 悬空引用（validate 管）
      cardFile = sharedFile;
      scope = "shared";
      relPath = toWorkspaceCardPath(root, sharedFile, workspaceRoot);
    }
    try {
      const card = loadGoal(cardFile);
      const status = String(card.meta.status ?? "");
      if (status !== "filled" && status !== "reviewed") continue; // 跳过 empty/collecting
      out.push({
        id,
        title: String(card.meta.title ?? id),
        kind: String(card.meta.kind ?? ""),
        status,
        summary: card.meta.summary ?? null,
        scope,
        content: card.body.trim(),
        attachments: cardAttachmentNames(card),
        digest: atomicCardDigest(cardFile) ?? null,
        path: relPath ?? undefined,
      });
    } catch {
      /* 坏卡片跳过（validate 管） */
    }
  }
  return out;
}

/** 卡片文件内容的简短审计摘要（自身 sha1 前 16 位；可读性审计用）。 */
function atomicCardDigest(cardFile: string): string | null {
  try { return createHash("sha1").update(readFileSync(cardFile)).digest("hex").slice(0, 16); } catch { return null; }
}

export interface CardBudgetOptions {
  maxCardChars?: number;     // 单卡正文预算（默认 4096）
  maxTotalChars?: number;    // 总卡片正文预算（默认 4000）
  maxFullCards?: number;     // 完整展开卡片数量上限（默认 8）
  diagnostics?: boolean;     // g-296：启用预算诊断（输出各段字符数与超预算来源）
  reworkSummary?: boolean;   // g-705：返工形态——只给定位三件套（见 `formatReworkCardSummary`）
}

/** 卡片段的**精确路径清单**（工作目录相对），供返工参考区列出「全文在哪读」。
 *  与 `formatHarvestedCardsSection` 用同一个 `toWorkspaceCardPath` 口径，确保两处路径一字不差。 */
export function harvestedCardPaths(
  root: string,
  goalId: string,
  preHarvestedCards?: HarvestedCard[],
  workspaceRoot?: string,
): string[] {
  const cards = preHarvestedCards ?? harvestedCards(root, goalId, workspaceRoot);
  return cards.map((c) => (c.path ? c.path : toWorkspaceCardPath(
    root,
    c.scope === "shared"
      ? join(sharedCardsDir(root), `${c.id}.md`)
      : join(dirname(findGoalFile(root, goalId)), "cards", `${c.id}.md`),
    workspaceRoot,
  )));
}

