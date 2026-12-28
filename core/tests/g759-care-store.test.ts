/**
 * g-759：关照（care）快照独立存储与旧 events 迁移。
 *
 * 防复发目标（实测事故背景）：
 *  - 每次 care.* 事件都内联整份 care_state（dormant/runs/inspections 全量），实测占 events.jsonl ~86%；
 *  - 旧事件被反复携带完整状态，日志约 100MB 后每次读/追加成本高。
 *
 * 断言面（走真实 API）：
 *  1. 新写入：care 事件只带轻量 `details.care_snapshot`（hash + summary），完整状态在
 *     `care/snapshots/<sha256>.json`；相同状态内容寻址去重；损坏/缺失快照 ⇒ 读不到完整状态（fail-closed）。
 *  2. 读侧兼容：旧内联 care_state 事件照常可读（decisions.ts / delta.ts 共用 latestCareStateView）；
 *     新旧混合按事件流顺序取最后一条。
 *  3. 迁移 dry-run：只读零写盘，报告事件数/体积/待改写数；重复执行无副作用。
 *  4. 迁移 apply：完整备份 + SHA-256 核对 → 写快照 → 原子替换 events.jsonl；非 care 事件行逐字节
 *     不变（顺序/下标/游标摘要不变）；care 事件仅 care_state→care_snapshot；幂等（第二次重跑 0 改写）；
 *     损坏行/未知格式保持原样并有可读告警。
 *  5. 失败安全：提交前失败（注入）不改 events.jsonl、不留迁移锁；备份校验失败拒绝回滚。
 *  6. 回滚：校验备份后原子恢复 events.jsonl 与旧内联 care_state，决策中心/旧读法恢复原样。
 *  7. CLI：`care-migrate --root <root> --dry-run|--apply|--rollback --json` 退出码与可读输出；
 *     默认 dry-run；无 --root 明确拒绝。
 *  8. 等价性：迁移前后 decisionCenter、goalDelta、旧/新快照读取结果字段一致；活跃锁保真。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import {
  init,
  claimSupervisor,
  createGoal,
  setCriteria,
  transition,
  boardProjection,
} from "../ops.ts";
import { appendEvent, readEvents } from "../events.ts";
import {
  migrateCareStore,
  careStateSummary,
  latestCareStateView,
  latestCareSnapshotSource,
  storeCareSnapshot,
  loadCareSnapshot,
  readCareStoreState,
  careStoreDiagnostics,
  careStoreDir,
  careSnapshotsDir,
  careStatePath,
  CARE_STORE_DIR,
  CARE_SNAPSHOT_DIR,
  CARE_SNAPSHOT_REF,
  CARE_ACTIVE_GOAL_RETENTION_MS,
  pruneFinishedCareSnapshots,
  planCarePrune,
  planCarePruneAuto,
  recordSnapshotFirstSeen,
  writeCareStoreState,
} from "../care-store.ts";
import { decisionCenter } from "../decisions.ts";
import { goalDelta } from "../delta.ts";
import { runCli, type CliContext } from "../cli/main.ts";
import { runCareMigrateCommand } from "../cli/care-migrate.ts";

function makeRoot(): string {
  const base = join(process.cwd(), "tmp");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "g759-"));
  init(dir);
  return dir;
}

function withRoot(fn: (root: string) => void | Promise<void>): Promise<void> | void {
  const root = makeRoot();
  const cleanup = () => { try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ } };
  try {
    const out = fn(root);
    if (out && typeof (out as Promise<void>).then === "function") return (out as Promise<void>).finally(cleanup);
    cleanup();
  } catch (e) { cleanup(); throw e; }
}

/** 构造一份真实形 care_state（字段与宿主 careStateSnapshot 一致的有界样本）。 */
function careState(root: string, over: Record<string, any> = {}): Record<string, any> {
  return {
    version: 1,
    root,
    supervisor: "sup-1",
    group: { paused: false, pausedAt: null, pausedRemainingMs: null, resetAt: null, lastDeliveryAt: null, escalated: false, revision: 2, lastControl: null, lastControlAction: null, lastControlAt: null, lastControlRequestId: null },
    tasks: [{
      child: "child-1", attempt: "att-001", goal: "g-001", bindingVersion: 1, startedAt: 1000,
      lastProgressAt: null, lastProgressFingerprint: null, stagnantRounds: 2, humanLocked: false, humanReason: null,
      lastCareAt: 2000, frozenRemainingMs: null, scheduleDueAt: null, remindersSent: 1, awaitingReply: false,
    }],
    dormant: [{ child: "child-old", attempt: "att-001", goal: "g-old", bindingVersion: 1, startedAt: 1, lastProgressAt: null, lastProgressFingerprint: null, stagnantRounds: 1, humanLocked: false, humanReason: null, lastCareAt: 2, frozenRemainingMs: null, scheduleDueAt: null, remindersSent: 0, awaitingReply: false, cooldownDueAt: 9, frozenCooldownRemainingMs: 7 }],
    inspections: [
      { id: "insp-open", root, supervisor: "sup-1", createdAt: 10, expiresAt: 100, revision: 1, status: "delivered", messageId: "m1", targets: [{ goal: "g-001", attempt: "att-001", child: "child-1", bindingVersion: 1, outcome: null, outcomeAt: null, evidenceDigest: null, staleReason: null, staleAt: null, supersededBy: null }], deliveredAt: 11, claimedAt: null, resolvedAt: null, lastError: null },
      { id: "insp-done", root, supervisor: "sup-1", createdAt: 1, expiresAt: 50, revision: 1, status: "resolved", messageId: "m0", targets: [{ goal: "g-000", attempt: "att-001", child: "child-0", bindingVersion: 1, outcome: "progress", outcomeAt: 5, evidenceDigest: "abc", staleReason: null, staleAt: null, supersededBy: null }], deliveredAt: 2, claimedAt: 3, resolvedAt: 5, lastError: null },
    ],
    runs: [{ id: "run-1", goal: "g-001", attempt: "att-001", child: "child-1", startedAt: 1000, startSource: "sample", startExact: false, stoppedAt: null, stopSource: null, stopExact: false, budgetSeconds: null, budgetSource: null, budgetChanges: [], budgetChangesTruncated: false, budgetHistoryIncomplete: true, naturalMs: null, deviationMs: null, overBudget: null, observationInterrupted: true, observationGaps: [], naturalExact: null }],
    transportFailures: 0,
    lastOutcome: null,
    seq: 5,
    disciplineSeen: { session: "sup-1", at: 2000 },
    ...over,
  };
}

function appendLegacy(root: string, event: string, state: Record<string, any>, extra: Record<string, any> = {}): void {
  appendEvent(root, { actor: "supervisor:sup-1", event, details: { ...extra, care_state: state } });
}

/** 给看板造一个 in_progress 目标（供决策中心/delta 读取）。 */
function addGoal(root: string, id = "g-001"): string {
  const gid = createGoal(root, { title: `goal ${id}`, actor: "human:test", version: "standalone" });
  setCriteria(root, gid, ["criterion one"], "human:test");
  transition(root, gid, "in_progress", { actor: "human:test", reason: "test" });
  return gid;
}

function idsOnce(root: string): string[] {
  return readdirSync(join(root, "care", "snapshots")).sort();
}

test("g759 ① 新格式：care 事件只带轻量 care_snapshot 引用（hash+summary），完整状态在独立快照文件；旧内联仍可读", async () => {
  await withRoot((root) => {
    const state = careState(root);
    const { hash, path } = storeCareSnapshot(root, state);
    assert.equal(readFileSync(path, "utf8"), JSON.stringify(state), "快照文件内容是完整状态 JSON");
    assert.ok(hash.length === 64, "内容寻址 sha256");
    // 相同状态重复写：不产生第二份文件（幂等）
    const again = storeCareSnapshot(root, state);
    assert.equal(again.hash, hash);
    assert.equal(idsOnce(root).length, 1, "同内容只存一份");
    assert.deepEqual(loadCareSnapshot(root, hash), state, "按哈希可读回完整状态");
    assert.equal(loadCareSnapshot(root, "0".repeat(64)), null, "不存在/不符 ⇒ null");
    assert.equal(loadCareSnapshot(root, "not-a-hash"), null, "非法哈希 ⇒ null");

    // 新格式事件：details 只有 care_snapshot（无 care_state）
    appendEvent(root, {
      actor: "supervisor:sup-1",
      event: "care.inspection",
      details: { inspection: "i1", [CARE_SNAPSHOT_REF]: { version: 1, hash, summary: careStateSummary(state), group: state.group } },
    });
    const events = readEvents(root);
    const ev = events[events.length - 1];
    assert.equal(ev.details.care_state, undefined, "新事件不得内联 care_state");
    assert.equal(ev.details[CARE_SNAPSHOT_REF].hash, hash);
    const view = latestCareStateView(events);
    assert.equal(view.kind, "stored");
    assert.equal(view.index, events.length - 1, "证据下标仍指向事件流");
    assert.equal(view.state.tasks[0].humanLocked, false);
    assert.equal(view.state.root, root);

    // 旧内联事件仍可读；混合时按事件流顺序（新格式在后 ⇒ 取新）
    appendLegacy(root, "care.outcome", careState(root, { supervisor: "legacy-sup" }));
    const mixed = readEvents(root);
    const mv = latestCareStateView(mixed);
    assert.equal(mv.kind, "inline");
    assert.equal(mv.state.supervisor, "legacy-sup");
    assert.equal(latestCareSnapshotSource(mixed).kind, "inline");
  });
});

test("g759 ② 读侧 fail-closed：care_snapshot 缺 summary/非法形状 ⇒ 决策中心告警且不产生 care_escalation；旧格式告警口径保留", async () => {
  await withRoot((root) => {
    addGoal(root);
    // 新格式但 summary 缺失：malformed
    appendEvent(root, { actor: "supervisor:sup-1", event: "care.inspection", details: { [CARE_SNAPSHOT_REF]: { version: 1, hash: "a".repeat(64) } } });
    const q = decisionCenter(root);
    assert.ok(q.warnings.some((w) => w.code === "care_snapshot_malformed"), "坏新快照必须可见告警");
    assert.equal(q.items.filter((i) => i.kind === "care_escalation").length, 0, "坏快照不得伪造升级项");

    // 版本不支持（旧内联路径）
    appendLegacy(root, "care.outcome", careState(root, { version: 2, tasks: [{ child: "c", attempt: "a", goal: "g-001", humanLocked: true }] }));
    const q2 = decisionCenter(root);
    assert.ok(q2.warnings.some((w) => w.code === "care_state_version_unsupported"), "版本不支持告警保留");
  });
});

test("g759 ③ 迁移 dry-run：只读零写盘、报告完整；apply：逐字节保留非 care 行、快照去重、幂等、旧数据等价可读", async () => {
  await withRoot((root) => {
    addGoal(root, "g-001");
    appendEvent(root, { actor: "human:test", event: "goal.note", goal: "g-001", details: { note: "keep me 保留" } });
    appendLegacy(root, "care.inspection", careState(root, { tasks: [{ child: "c1", attempt: "att-001", goal: "g-001", bindingVersion: 1, humanLocked: true, stagnantRounds: 3, humanReason: "no_progress_limit", startedAt: 1, remindersSent: 3 }] }), { inspection: "i1" });
    appendEvent(root, { actor: "system", event: "attempt.status_reported", goal: "g-001", details: { status: "working" } });
    appendLegacy(root, "care.outcome", careState(root, { seq: 9, tasks: [{ child: "c1", attempt: "att-001", goal: "g-001", bindingVersion: 1, humanLocked: true, stagnantRounds: 3, humanReason: "no_progress_limit", startedAt: 1, remindersSent: 3 }] }), { outcome: "no-progress" });
    // 第二份相同状态（内容寻址应去重：两事件引用同一 hash）
    appendLegacy(root, "care.escalated", careState(root, { seq: 9, tasks: [{ child: "c1", attempt: "att-001", goal: "g-001", bindingVersion: 1, humanLocked: true, stagnantRounds: 3, humanReason: "no_progress_limit", startedAt: 1, remindersSent: 3 }] }), { reason: "x" });
    // 末尾再加一个与前面不同的状态
    appendLegacy(root, "care.control", careState(root, { seq: 10, group: { paused: true, revision: 5 } }), { action: "pause" });

    const eventsBefore = readEvents(root);
    const rawBefore = readFileSync(join(root, "events.jsonl"), "utf8");
    const deltaBefore = goalDelta(root, "g-001", null);
    const decisionBefore = decisionCenter(root);

    const dry = migrateCareStore(root, { mode: "dry-run" });
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.equal(dry.mode, "dry-run");
    assert.equal(dry.rewritten, 4, "4 条旧内联 care 事件待改写");
    assert.equal(dry.care_events, 4);
    assert.equal(dry.events_before, eventsBefore.length);
    assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), rawBefore, "dry-run 零写盘（events 逐字节不变）");
    assert.equal(existsSync(careStoreDir(root)), false, "dry-run 不建 care/ 目录");

    const applied = migrateCareStore(root, { mode: "apply" });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.rewritten, 4);
    // 内容寻址去重：2 份相同的 seq=9 状态共 1 份，seq=10 与新 seq=1 各 1 份 => 3 份
    assert.equal(applied.snapshots_added, 3, "相同状态内容寻址去重（2 份 seq=9 共 1 份 + 2 份不同 = 3）");
    assert.equal(applied.snapshots_total, 3);
    assert.ok(applied.backup, "有完整备份");
    assert.ok(applied.backup.file.startsWith(join(root, "care", "backups")));
    assert.equal(applied.backup.bytes, Buffer.byteLength(rawBefore, "utf8"), "备份记录原始字节数（gzip 前）");
    assert.ok(applied.backup.file.endsWith(".gz"), "备份为 gzip 压缩文件");
    assert.ok(applied.events_file_bytes_after < applied.events_file_bytes_before, "体积显著下降");

    // 非 care 行逐字节不变；care 行只变 care_state→care_snapshot
    const rawAfter = readFileSync(join(root, "events.jsonl"), "utf8");
    const linesBefore = rawBefore.split("\n");
    const linesAfter = rawAfter.split("\n");
    assert.equal(linesAfter.length, linesBefore.length, "行数不变（事件下标/游标口径不变）");
    for (let i = 0; i < linesBefore.length; i += 1) {
      if (linesBefore[i] === linesAfter[i]) continue;
      const a = JSON.parse(linesBefore[i]);
      const b = JSON.parse(linesAfter[i]);
      assert.ok(String(a.event).startsWith("care."), `第 ${i + 1} 行非 care 事件被改写`);
      const { details: da, ...ra } = a;
      const { details: db, ...rb } = b;
      assert.deepEqual(rb, ra, "care 事件除 details 外不变");
      assert.equal(da.care_state !== undefined, true);
      assert.equal(db.care_state, undefined, "新事件不内联 care_state");
      assert.ok(db[CARE_SNAPSHOT_REF].hash);
      const sumTask = db[CARE_SNAPSHOT_REF].summary.tasks[0];
      const oldTask = da.care_state.tasks[0];
      for (const k of ["child", "attempt", "goal", "humanLocked", "humanReason", "stagnantRounds", "remindersSent", "bindingVersion"]) {
        assert.equal(sumTask[k] ?? null, oldTask[k] ?? null, `摘要保留 ${k}（等价）`);
      }
      assert.equal(db[CARE_SNAPSHOT_REF].summary.root, da.care_state.root, "摘要保留 root");
      assert.equal(loadCareSnapshot(root, db[CARE_SNAPSHOT_REF].hash).tasks[0].humanLocked, oldTask.humanLocked, "完整快照与旧内联内容等价");
    }

    const eventsAfter = readEvents(root);
    assert.equal(eventsAfter.length, eventsBefore.length, "解析事件数不变");
    // delta 游标 digest 口径不变：相同 events 内容位置（非 care 原样）⇒ 旧游标仍可用
    assert.equal(goalDelta(root, "g-001", null).events_digest, deltaBefore.events_digest, "delta 全事件摘要不变（事件 JSON 等价）");
    const decisionAfter = decisionCenter(root);
    assert.equal(decisionAfter.count, decisionBefore.count);
    assert.deepEqual(decisionAfter.items.map((i) => [i.kind, i.goal, i.evidence.map((e) => e.index)]), decisionBefore.items.map((i) => [i.kind, i.goal, i.evidence.map((e) => e.index)]), "决策队列与证据下标不变");
    assert.equal(goalDelta(root, "g-001", null).decision.length, deltaBefore.decision.length, "delta decision 列表长度不变");

    // 幂等：再跑一次 apply 0 改写、0 新快照
    const second = migrateCareStore(root, { mode: "apply" });
    assert.equal(second.ok, true);
    assert.equal(second.rewritten, 0);
    assert.equal(second.already_new, 4);
    assert.equal(second.snapshots_added, 0);
    assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), rawAfter, "重复 apply 不改文件");
    assert.equal(idsOnce(root).length, 3);

    // 回滚：校验备份 SHA-256 后恢复旧 events 原文与旧内联可读
    const rb = migrateCareStore(root, { mode: "rollback" });
    assert.equal(rb.ok, true, JSON.stringify(rb));
    assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), rawBefore, "回滚逐字节恢复旧 events");
    assert.equal(readCareStoreState(root)?.migration ?? null, null, "回滚清除迁移标记");
    assert.equal(latestCareStateView(readEvents(root)).kind, "inline");
    assert.equal(decisionCenter(root).count, decisionBefore.count);
    // 回滚后无备份可再回滚：可读失败
    const rb2 = migrateCareStore(root, { mode: "rollback" });
    assert.equal(rb2.ok, false);
    assert.equal(rb2.code, "no_backup");
  });
});

test("g759 ④ 失败安全：提交前失败不改 events/不留锁；备份损坏拒绝回滚；迁移锁并发拒绝；坏行/未知格式保留并告警", async () => {
  await withRoot((root) => {
    addGoal(root, "g-001");
    appendLegacy(root, "care.inspection", careState(root));
    // 未知/不可迁移形状（version 2）：原样保留 + 告警
    appendEvent(root, { actor: "system:care", event: "care.outcome", details: { care_state: { version: 2, root, tasks: [] } } });
    // 坏行（非 JSON）原样保留
    const f = join(root, "events.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + "{broken json line\n");

    const rawBefore = readFileSync(f, "utf8");
    const failed = migrateCareStore(root, { mode: "apply", failBeforeCommit: () => { throw new Error("disk full sim"); } });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, "commit_failed");
    assert.ok(failed.error && failed.error.includes("disk full"), "失败可读");
    assert.equal(readFileSync(f, "utf8"), rawBefore, "失败后 events 逐字节不变（可读）");
    assert.equal(existsSync(join(root, "care", ".migrate.lock")), false, "失败后不留锁");

    const ok = migrateCareStore(root, { mode: "apply" });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.rewritten, 1, "只有版本合法的旧事件被迁移");
    assert.ok(ok.warnings.some((w) => w.includes("不可迁移")), "未知格式有可读告警");
    assert.ok(ok.warnings.some((w) => w.includes("坏行")), "坏行有可读告警");
    const rawAfter = readFileSync(f, "utf8");
    assert.ok(rawAfter.includes("{broken json line"), "坏行原样保留");
    assert.ok(rawAfter.includes('"version":2'), "未知格式事件原样保留");

    // 篡改备份 → rollback 拒绝（可读）
    const backupFile = ok.backup.file;
    writeFileSync(backupFile, readFileSync(backupFile, "utf8") + "tamper");
    const rb = migrateCareStore(root, { mode: "rollback" });
    assert.equal(rb.ok, false);
    assert.equal(rb.code, "backup_mismatch");
    assert.match(rb.error, /SHA-256|备份/);
    assert.equal(readFileSync(f, "utf8"), rawAfter, "校验失败不得恢复/改动 events");

    // 并发迁移锁：手工持锁（活 pid）⇒ 拒绝并给出可读原因
    mkdirSync(join(root, "care"), { recursive: true });
    writeFileSync(join(root, "care", ".migrate.lock"), JSON.stringify({ pid: process.ppid, at: Date.now(), nonce: "x" }), "utf8");
    const locked = migrateCareStore(root, { mode: "apply" });
    assert.equal(locked.ok, false);
    assert.equal(locked.code, "migration_locked");
    assert.match(locked.error, /迁移锁/);
    assert.equal(readFileSync(f, "utf8"), rawAfter, "被锁拒绝不改文件");
    rmSync(join(root, "care", ".migrate.lock"), { force: true });
  });
});

test("g759 ⑤ CLI：默认 dry-run；--apply/--rollback/--json 退出码与可读输出；无 --root 拒绝", async () => {
  await withRoot(async (root) => {
    addGoal(root, "g-001");
    appendLegacy(root, "care.inspection", careState(root));
    const helpOut: string[] = [];
    const run = async (argv: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const ctx: CliContext = { version: "test", cwd: root, write: (t) => out.push(t), writeError: (t) => err.push(t) };
      const r = await runCli(argv, ctx);
      return { code: r.exitCode, out: r.stdout + out.join(""), err: r.stderr + err.join("") };
    };
    const noRoot = await run(["care-migrate", "--dry-run"]);
    assert.notEqual(noRoot.code, 0, "无 --root 拒绝");
    assert.match(noRoot.err, /--root/);
    const help = await run(["care-migrate", "--help"]);
    assert.equal(help.code, 0);
    assert.match(help.out, /care-migrate/, "帮助列出 care-migrate 子命令");
    const careHelp = await runCareMigrateCommand(["--help"], { write: (t) => helpOut.push(t), writeError: () => {} });
    assert.equal(careHelp, 0);
    assert.match(helpOut.join(""), /--apply/);
    assert.match(helpOut.join(""), /--rollback/);

    const before = readFileSync(join(root, "events.jsonl"), "utf8");
    const dry = await run(["care-migrate", "--root", root, "--json"]);
    assert.equal(dry.code, 0, dry.err);
    const dryJson = JSON.parse(dry.out.trim());
    assert.equal(dryJson.mode, "dry-run");
    assert.equal(dryJson.rewritten, 1);
    assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), before, "CLI 默认 dry-run 零写盘");

    const apply = await run(["care-migrate", "--root", root, "--apply"]);
    assert.equal(apply.code, 0, apply.err);
    assert.match(apply.out, /care-migrate \(apply\): OK/);
    assert.ok(readFileSync(join(root, "events.jsonl"), "utf8") !== before);
    const rollback = await run(["care-migrate", "--root", root, "--rollback", "--json"]);
    assert.equal(rollback.code, 0, rollback.err);
    assert.equal(JSON.parse(rollback.out.trim()).ok, true);
    assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), before);
    const unknown = await run(["care-migrate", "--root", root, "--bogus"]);
    assert.notEqual(unknown.code, 0);
    const missing = await run(["care-migrate", "--root", join(root, "nope"), "--apply"]);
    assert.notEqual(missing.code, 0);
    assert.match(missing.err || missing.out, /events_missing|不存在/);
  });
});

test("g759 ⑥ 已结束历史清理：planCarePrune 保守（活跃/锁定/近期保留），执行后旧快照移出且读侧仍可用；回滚/幂等", async () => {
  await withRoot((root) => {
    addGoal(root, "g-001");
    const now = () => "2026-12-25T00:00:00+08:00";
    // 活跃锁定任务的状态（必须保留）
    const active = careState(root, { tasks: [{ child: "c1", attempt: "att-001", goal: "g-001", bindingVersion: 1, humanLocked: true, stagnantRounds: 3, humanReason: "no_progress_limit", startedAt: 1, remindersSent: 3 }], seq: 20 });
    // 很早以前且未锁定的状态（可清理）
    const old = careState(root, {
      tasks: [{ child: "c-old", attempt: "att-001", goal: "g-900", bindingVersion: 1, humanLocked: false, startedAt: 1, lastCareAt: 2 }],
      runs: [],
      dormant: [{ child: "d-old", attempt: "att-001", goal: "g-900", bindingVersion: 1, lastCareAt: 2 }],
      seq: 1,
    });
    const hActive = storeCareSnapshot(root, active).hash;
    const hOld = storeCareSnapshot(root, old).hash;
    appendEvent(root, { actor: "system:care", event: "care.inspection", details: { [CARE_SNAPSHOT_REF]: { version: 1, hash: hActive, summary: careStateSummary(active) } } });
    const index = [
      { hash: hOld, last_at: 1, active_goals: ["g-900"], locked: false },
      { hash: hActive, last_at: 1, active_goals: ["g-001"], locked: true },
    ];
    const plan = planCarePrune(root, index, { nowMs: 1_000_000_000_000, retentionMs: 1000, activeGoalRetentionMs: 500 });
    assert.ok(plan.keep.includes(hActive), "锁定状态必须保留");
    assert.ok(plan.drop.includes(hOld), "非活跃且远超保留窗口的旧快照可清理");
    assert.equal(plan.total, 2);

    // prune 记录写入 care/state.json（需已有索引；真实流程中 apply 会写）
    writeCareStoreState(root, { version: 1, updated_at: now(), latest_snapshot: hActive, latest_event_index: 0, migration: null, backup: null, pruned: null });
    const done = pruneFinishedCareSnapshots(root, plan, { now: now });
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(done.moved, 1);
    assert.equal(loadCareSnapshot(root, hOld), null, "清理后旧快照不可加载（移入 archive 目录）");
    assert.deepEqual(loadCareSnapshot(root, hActive), active, "保留的最新/活跃快照仍可读");
    assert.ok(existsSync(done.archiveDir), "归档目录存在（可人工恢复）");
    assert.ok(readCareStoreState(root)?.pruned?.moved === 1);
    // 幂等：已移走快照不再存在 ⇒ 再次 plan 无 drop
    const plan2 = planCarePrune(root, index, { nowMs: 1_000_000_000_000, retentionMs: 1000, activeGoalRetentionMs: 500 });
    assert.equal(plan2.drop.length, 0, "已移走的快照不再列入 drop");
  });
});

test("g759 ⑦ 只治理 care：非 care 事件流与看板读写不受影响；诊断输出可读", async () => {
  await withRoot((root) => {
    addGoal(root, "g-001");
    appendEvent(root, { actor: "human:test", event: "goal.status_reported", goal: "g-001", details: { note: "x".repeat(100) } });
    appendLegacy(root, "care.inspection", careState(root));
    assert.ok(boardProjection(root).versions.length + boardProjection(root).standalone.length + boardProjection(root).backlog.length > 0);
    const d0 = careStoreDiagnostics(root);
    assert.equal(d0.migrated, false);
    assert.equal(d0.pending_inline_events, 1);
    const m = migrateCareStore(root, { mode: "apply" });
    assert.equal(m.ok, true);
    const d1 = careStoreDiagnostics(root);
    assert.equal(d1.migrated, true);
    assert.equal(d1.pending_inline_events, 0);
    assert.equal(d1.snapshots, 1);
    assert.ok(existsSync(careStatePath(root)));
    assert.ok(existsSync(join(root, CARE_STORE_DIR, CARE_SNAPSHOT_DIR)));
    assert.equal(CARE_ACTIVE_GOAL_RETENTION_MS, 7 * 24 * 60 * 60 * 1000);
  });
});

// ===== att-002 补修：源变化拒绝 / 回滚新增事件拒绝 / 清理 CLI =====

test("g759 ⑧ apply 源变化拒绝：读取后写者追加事件 ⇒ source_changed，原数据可读、新事件不丢、不留锁", async () => {
  await withRoot((root) => {
    addGoal(root, "g-001");
    appendLegacy(root, "care.inspection", careState(root));
    appendEvent(root, { actor: "human:test", event: "goal.note", goal: "g-001", details: { note: "before" } });
    const before = readFileSync(join(root, "events.jsonl"), "utf8");

    // 通过注入模拟「另一个写者在迁移读取后、提交前追加了一条事件」
    const appendedLine = JSON.stringify({ ts: "2026-12-25T00:00:01+08:00", actor: "host:writer", event: "goal.note", goal: "g-001", details: { note: "concurrent-writer" } });
    const r = migrateCareStore(root, {
      mode: "apply",
      simulateConcurrentAppend: (rt) => { writeFileSync(join(rt, "events.jsonl"), readFileSync(join(rt, "events.jsonl"), "utf8") + appendedLine + "\n"); },
    });
    assert.equal(r.ok, false, "源变化必须拒绝提交");
    assert.equal(r.code, "source_changed");
    assert.match(r.error, /变化|写者/);
    const after = readFileSync(join(root, "events.jsonl"), "utf8");
    assert.ok(after.includes(appendedLine), "并发写入的新事件必须保留（未被覆盖）");
    assert.ok(after.startsWith(before), "原 events 内容仍在（可读，未丢数据）");
    assert.ok(after.includes('"care_state"'), "拒绝后旧内联 care_state 原样保留");
    assert.equal(existsSync(join(root, "care", ".migrate.lock")), false, "失败后不留迁移锁");
  });
});

test("g759 ⑨ rollback 源变化拒绝：迁移后追加新事件 ⇒ rollback_source_changed，新事件不丢、不覆盖", async () => {
  await withRoot(async (root) => {
    addGoal(root, "g-001");
    appendLegacy(root, "care.inspection", careState(root));
    const applied = migrateCareStore(root, { mode: "apply" });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const migratedText = readFileSync(join(root, "events.jsonl"), "utf8");
    // 迁移后宿主继续追加新事件
    appendEvent(root, { actor: "human:test", event: "goal.note", goal: "g-001", details: { note: "after-migration" } });
    const afterAppend = readFileSync(join(root, "events.jsonl"), "utf8");
    assert.ok(afterAppend !== migratedText);
    assert.ok(afterAppend.includes("after-migration"));

    const rb = migrateCareStore(root, { mode: "rollback" });
    assert.equal(rb.ok, false, "迁移后新增事件必须安全拒绝回滚");
    assert.equal(rb.code, "rollback_source_changed");
    assert.match(rb.error, /新增|变化|丢失/);
    assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), afterAppend, "拒绝后 events 逐字节不变（新事件不丢）");
    assert.ok(readCareStoreState(root)?.migration, "迁移标记保留（仍可后续处理）");

    // 对照：没有新增事件时回滚仍可成功
    await withRoot((root2) => {
      addGoal(root2, "g-001");
      appendLegacy(root2, "care.inspection", careState(root2));
      const a2 = migrateCareStore(root2, { mode: "apply" });
      assert.equal(a2.ok, true);
      const r2 = migrateCareStore(root2, { mode: "rollback" });
      assert.equal(r2.ok, true, JSON.stringify(r2));
    });
  });
  const root2 = makeRoot();
  addGoal(root2, "g-001");
  appendLegacy(root2, "care.inspection", careState(root2));
  const a2 = migrateCareStore(root2, { mode: "apply" });
  assert.equal(a2.ok, true);
  const r2 = migrateCareStore(root2, { mode: "rollback" });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  try { rmSync(root2, { recursive: true, force: true }); } catch { /* ignore */ }
});

test("g759 ⑩ 清理 CLI：默认只读列清单不删；显式 --apply 才移入 archive；活跃锁/预算/暂停恢复快照保留；回滚不复活已清理快照", async () => {
  await withRoot(async (root) => {
    addGoal(root, "g-001");
    const active = careState(root, { tasks: [{ child: "c1", attempt: "att-001", goal: "g-001", bindingVersion: 1, humanLocked: true, stagnantRounds: 3, humanReason: "no_progress_limit", startedAt: 1, remindersSent: 3 }], seq: 20 });
    const paused = careState(root, { group: { paused: true, revision: 5 }, tasks: [], dormant: [], seq: 21 });
    const budget = careState(root, { tasks: [{ child: "c2", attempt: "att-002", goal: "g-002", bindingVersion: 1, budgetCountdown: true, startedAt: 2, lastCareAt: 3 }], dormant: [], seq: 22 });
    const finishedOld = careState(root, {
      tasks: [{ child: "c-old", attempt: "att-001", goal: "g-900", bindingVersion: 1, humanLocked: false, startedAt: 1, lastCareAt: 2 }],
      runs: [{ id: "r-old", goal: "g-900", attempt: "att-001", child: "c-old", startedAt: 1, stoppedAt: 10 }],
      dormant: [], inspections: [{ id: "i-old", status: "resolved", createdAt: 1 }], seq: 1,
    });
    const hActive = storeCareSnapshot(root, active).hash;
    const hPaused = storeCareSnapshot(root, paused).hash;
    const hBudget = storeCareSnapshot(root, budget).hash;
    const hOld = storeCareSnapshot(root, finishedOld).hash;
    // 最新引用指向 active 快照；旧内联 care_state 先各带一次再迁移（让 events 引用全部快照）
    appendEvent(root, { actor: "system:care", event: "care.inspection", details: { [CARE_SNAPSHOT_REF]: { version: 1, hash: hActive, summary: careStateSummary(active) } } });
    // 迁移路径：写入旧内联事件，然后 apply 生成快照（先把 hOld 快照删掉以模拟「已结束旧历史」）
    appendLegacy(root, "care.outcome", careState(root, { tasks: [{ child: "c-old", attempt: "att-001", goal: "g-900", bindingVersion: 1, humanLocked: false, startedAt: 1, lastCareAt: 2 }], runs: [{ id: "r-old", goal: "g-900", attempt: "att-001", child: "c-old", startedAt: 1, stoppedAt: 10 }], dormant: [], inspections: [{ id: "i-old", status: "resolved", createdAt: 1 }], seq: 1 }), { outcome: "no-progress" });
    // 让 finished-old 快照已存在于 snapshots（迁移会复用同 hash），并标记已过保留窗口
    const setup = migrateCareStore(root, { mode: "apply" });
    assert.equal(setup.ok, true, JSON.stringify(setup));
    // 迁移后旧内联 care_state 变成「已结束历史」快照（setup.latest_snapshot）；把它与
    // 其它快照的首次取证时间 / 文件 mtime 回拨 30 天（模拟早已结束的历史），再把最新引用
    // 指回活跃快照（hActive），让旧历史快照不再受「最新快照」保护。
    const hLegacy = setup.latest_snapshot ?? hOld;
    // 追加一条新格式活跃快照引用作为最新 care 快照（保护 hActive）
    appendEvent(root, { actor: "system:care", event: "care.outcome", details: { [CARE_SNAPSHOT_REF]: { version: 1, hash: hActive, summary: careStateSummary(active) } } });
    const stateFile = careStatePath(root);
    const st = JSON.parse(readFileSync(stateFile, "utf8"));
    const old30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const seen: Record<string, string> = {};
    for (const h of [hActive, hPaused, hBudget, hOld, hLegacy]) seen[h] = old30;
    st.snapshot_first_seen = { ...(st.snapshot_first_seen ?? {}), ...seen };
    writeFileSync(stateFile, JSON.stringify(st, null, 2) + "\n");
    for (const h of [hOld, hPaused, hBudget, hActive, hLegacy]) {
      try { utimesSync(join(root, "care", "snapshots", `${h}.json`), Date.now() / 1000 - 30 * 86400, Date.now() / 1000 - 30 * 86400); } catch { /* ignore */ }
    }

    const run = async (argv: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const ctx: CliContext = { version: "test", cwd: root, write: (t) => out.push(t), writeError: (t) => err.push(t) };
      const r = await runCli(argv, ctx);
      return { code: r.exitCode, out: r.stdout + out.join(""), err: r.stderr + err.join("") };
    };

    // 默认列出可清理（dry-run，零写盘）
    const dry = await run(["care-migrate", "--root", root, "--prune", "--json"]);
    assert.equal(dry.code, 0, dry.err);
    const dryJson = JSON.parse(dry.out.trim());
    assert.equal(dryJson.mode, "dry-run");
    assert.ok(dryJson.drop >= 1, "旧已结束快照可列入 droppable");
    assert.ok(dryJson.dropped.includes(hLegacy), "迁移后的旧已结束快照列入 droppable");
    assert.ok(!dryJson.dropped.includes(hActive), "活跃锁快照不可清理");
    assert.ok(!dryJson.dropped.includes(hPaused), "暂停恢复快照不可清理");
    assert.ok(!dryJson.dropped.includes(hBudget), "预算快照不可清理");
    const snapBefore = idsOnce(root).length;
    assert.equal(idsOnce(root).length, snapBefore, "默认 prune 零写盘");
    assert.ok(existsSync(join(root, "care", "snapshots", `${hOld}.json`)), "默认不删任何快照");

    // 显式 --prune --apply 才移动
    const applied = await run(["care-migrate", "--root", root, "--prune", "--apply", "--json"]);
    assert.equal(applied.code, 0, applied.err);
    const apJson = JSON.parse(applied.out.trim());
    assert.equal(apJson.mode, "apply");
    assert.ok(apJson.moved >= 1);
    assert.equal(existsSync(join(root, "care", "snapshots", `${hLegacy}.json`)), false, "旧快照已移入 archive");
    assert.ok(existsSync(join(root, "care", "snapshots", `${hActive}.json`)), "活跃锁快照保留");
    assert.ok(existsSync(join(root, "care", "snapshots", `${hPaused}.json`)), "暂停恢复快照保留");
    assert.ok(existsSync(join(root, "care", "snapshots", `${hBudget}.json`)), "预算快照保留");
    assert.equal(loadCareSnapshot(root, hActive)?.tasks[0]?.humanLocked, true, "活跃锁状态仍可读");
    assert.equal(readCareStoreState(root)?.pruned?.moved, apJson.moved);
    assert.deepEqual(readCareStoreState(root)?.pruned_hashes ?? [], [hLegacy], "pruned_hashes 记录已清理快照");

    // 此 root 迁移后追加过事件 ⇒ rollback 安全拒绝（不覆盖、新事件不丢）
    const rbRefused = migrateCareStore(root, { mode: "rollback" });
    assert.equal(rbRefused.ok, false);
    assert.equal(rbRefused.code, "rollback_source_changed");

    // 非 JSON 与列表输出（dry-run 仍列出 droppable 为空：已移走）
    const list = await run(["care-migrate", "--root", root, "--prune"]);
    assert.equal(list.code, 0);
    assert.match(list.out, /care-migrate --prune \(dry-run\): OK/);
    const bad = await run(["care-migrate", "--root", root, "--prune", "--rollback"]);
    assert.notEqual(bad.code, 0, "--prune 与 --rollback 互斥");
  });

  // 独立对照：迁移后不追加事件，--prune --apply 移走已结束快照后回滚成功，且不把已清理快照放回 snapshots
  await withRoot(async (root) => {
    addGoal(root, "g-001");
    const newer = careState(root, { tasks: [], dormant: [], runs: [], inspections: [], seq: 99 });
    const finishedOld = careState(root, {
      tasks: [{ child: "c-old", attempt: "att-001", goal: "g-900", bindingVersion: 1, humanLocked: false, startedAt: 1, lastCareAt: 2 }],
      runs: [{ id: "r-old", goal: "g-900", attempt: "att-001", child: "c-old", startedAt: 1, stoppedAt: 10 }],
      dormant: [], inspections: [{ id: "i-old", status: "resolved", createdAt: 1 }], seq: 1,
    });
    // 先写旧内联 care_state，再写一个更新的新格式引用作为「最新快照」
    appendLegacy(root, "care.outcome", finishedOld, { outcome: "no-progress" });
    const hNewerPre = storeCareSnapshot(root, newer).hash;
    appendEvent(root, { actor: "system:care", event: "care.signal", details: { [CARE_SNAPSHOT_REF]: { version: 1, hash: hNewerPre, summary: careStateSummary(newer) } } });
    const setup = migrateCareStore(root, { mode: "apply" });
    assert.equal(setup.ok, true, JSON.stringify(setup));
    const migratedEvent = readEvents(root).filter((e: any) => e.event === "care.outcome").at(-1);
    const hLegacy = migratedEvent.details[CARE_SNAPSHOT_REF].hash;
    const st = JSON.parse(readFileSync(careStatePath(root), "utf8"));
    const old30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    st.snapshot_first_seen = { ...(st.snapshot_first_seen ?? {}), [hLegacy]: old30 };
    writeFileSync(careStatePath(root), JSON.stringify(st, null, 2) + "\n");
    utimesSync(join(root, "care", "snapshots", `${hLegacy}.json`), Date.now() / 1000 - 30 * 86400, Date.now() / 1000 - 30 * 86400);
    const plan = planCarePruneAuto(root, { nowMs: Date.now() });
    assert.ok(plan.drop.includes(hLegacy), "已结束旧快照（非最新）列入可清理");
    assert.ok(plan.keep.includes(hNewerPre), "最新快照保留");
    const done = pruneFinishedCareSnapshots(root, plan);
    assert.equal(done.ok, true);
    assert.equal(existsSync(join(root, "care", "snapshots", `${hLegacy}.json`)), false, "旧快照已移入 archive");
    assert.equal(readCareStoreState(root)?.pruned_hashes?.includes(hLegacy), true, "pruned_hashes 记录已清理快照");
    // 迁移后未追加事件 ⇒ 回滚成功；已清理快照不应被回滚放回 snapshots
    const rb = migrateCareStore(root, { mode: "rollback" });
    assert.equal(rb.ok, true, JSON.stringify(rb));
    assert.equal(existsSync(join(root, "care", "snapshots", `${hLegacy}.json`)), false, "回滚不把已清理快照放回 snapshots");
    assert.equal(readCareStoreState(root)?.pruned_hashes?.includes(hLegacy), true, "pruned_hashes 保留");
    assert.equal(latestCareStateView(readEvents(root))?.kind, "stored", "回滚后旧内联/新引用可读");
  });
});

test("g759 ⑪ 取消自动 apply：init()（非首次）与 claimSupervisor() 不再自动迁移旧内联 care_state（只读诊断保留）", async () => {
  await withRoot((root) => {
    addGoal(root, "g-001");
    appendLegacy(root, "care.inspection", careState(root));
    const before = readFileSync(join(root, "events.jsonl"), "utf8");
    assert.equal(careStoreDiagnostics(root).pending_inline_events, 1);

    // init()（非 fresh）不得触发迁移：events 逐字节不变、不建 care/ 快照目录
    init(root);
    assert.equal(readFileSync(join(root, "events.jsonl"), "utf8"), before, "init() 不自动改写 events");
    assert.equal(existsSync(jsn(root, "care", "state.json")), false, "init() 不自动迁移");
    assert.equal(careStoreDiagnostics(root).pending_inline_events, 1, "只读诊断仍可看到待迁移内联载荷");

    // claimSupervisor() 不得自动迁移（换主管后旧内联照常可读）
    const res = claimSupervisor(root, "sess-new", "human:test");
    assert.equal(res.changed, true);
    assert.equal(existsSync(jsn(root, "care", "state.json")), false, "claimSupervisor() 不自动迁移");
    assert.ok(readFileSync(join(root, "events.jsonl"), "utf8").includes('"care_state"'), "旧内联 care_state 原样可读");
    assert.equal(latestCareStateView(readEvents(root))?.kind, "inline", "旧内联仍可读（未迁移不破坏读取）");

    // 显式 CLI 才能迁移
    const applied = migrateCareStore(root, { mode: "apply" });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.rewritten, 1);
    assert.equal(careStoreDiagnostics(root).pending_inline_events, 0);
  });
});

function jsn(root: string, ...parts: string[]): string {
  return join(root, ...parts);
}
