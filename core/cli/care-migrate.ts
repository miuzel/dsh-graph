/**
 * goal-graph care-migrate：关照载荷迁移 CLI（g-759）。
 *
 * 用法（也支持 --root <graph-root> / --root=<graph-root> 显式指定）:
 *   goal-graph care-migrate [--root <root>] [--dry-run | --apply | --rollback] [--json]
 *   goal-graph care-migrate [--root <root>] --prune [--dry-run | --apply] [--retention-days <n>] [--json]
 *
 * 默认 dry-run（只读，零写盘）。默认（无 --prune）先执行**先停所有旧/新写者**的迁移：
 * `--apply` 才执行迁移（完整备份 + 源变化校验 + 原子提交），`--rollback` 回滚到最近备份
 * （迁移后新增事件会被安全拒绝）。`--prune` 是独立的已结束历史清理入口：默认只列出可清理
 * 快照（零写盘），`--prune --apply` 才把可清理快照移入 `care/archive/<ts>/`（可人工恢复）。
 * 失败时输出可读原因并以非零退出码（1=运行期失败；2=用法错误；0=成功）。
 */
import {
  migrateCareStore,
  CareStoreError,
  careStoreDiagnostics,
  planCarePruneAuto,
  pruneFinishedCareSnapshots,
  CARE_ACTIVE_GOAL_RETENTION_MS,
} from "../care-store.ts";

interface CareArgs {
  root: string | null;
  mode: "dry-run" | "apply" | "rollback";
  prune: boolean;
  retentionDays: number | null;
  nowIso: string | null;
  json: boolean;
  help: boolean;
  error: string | null;
}

function parseCareArgs(argv: string[]): CareArgs {
  let root: string | null = null;
  let mode: "dry-run" | "apply" | "rollback" | null = null;
  let prune = false;
  let retentionDays: number | null = null;
  let nowIso: string | null = null;
  let json = false;
  let help = false;
  let error: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === "--dry-run" || t === "--apply" || t === "--rollback") {
      const m = t === "--apply" ? "apply" : t === "--rollback" ? "rollback" : "dry-run";
      if (mode && mode !== m) error = error ?? "选项 --dry-run/--apply/--rollback 只能给出一个";
      mode = mode ?? m;
    } else if (t === "--prune") prune = true;
    else if (t === "--json") json = true;
    else if (t === "--help" || t === "-h") help = true;
    else if (t.startsWith("--root=")) root = t.slice("--root=".length) || null;
    else if (t === "--root") {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) { error = error ?? "--root 需要一个路径值"; break; }
      root = v; i += 1;
    } else if (t.startsWith("--retention-days=") || t === "--retention-days") {
      const v = t.startsWith("--retention-days=") ? t.slice("--retention-days=".length) : argv[i + 1];
      if (!t.startsWith("--retention-days=")) i += 1;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) { error = error ?? "--retention-days 需要非负数字"; break; }
      retentionDays = n;
    } else if (t.startsWith("--now=") || t === "--now") {
      const v = t.startsWith("--now=") ? t.slice("--now=".length) : argv[i + 1];
      if (!t.startsWith("--now=")) i += 1;
      if (!v || !Number.isFinite(Date.parse(v))) { error = error ?? "--now 需要可解析的 ISO 时间"; break; }
      nowIso = v;
    } else {
      error = error ?? `未知参数：${t}`;
    }
  }
  if (prune && mode === "rollback") error = error ?? "--prune 不能与 --rollback 同时使用";
  return { root, mode: mode ?? "dry-run", prune, retentionDays, nowIso, json, help, error };
}

const HELP = `goal-graph care-migrate — 关照（care）载荷迁移与已结束历史清理

用法：
  goal-graph care-migrate --root <graph-root> --dry-run | --apply | --rollback [--json]
  goal-graph care-migrate --root <graph-root> --prune [--dry-run | --apply] [--retention-days <n>] [--json]

  --dry-run    只读分析并输出结果（默认；不写盘）
  --apply      执行迁移：完整备份并核对 → 写独立 care 快照 → 原子提交 events.jsonl。
               **必须先在升级前停止所有旧/新写者**；迁移期间检测到 events 变化会拒绝提交。
  --rollback   校验备份 SHA-256 后原子恢复 events.jsonl，并清除迁移标记；迁移后若新增了事件会拒绝。
  --prune      已结束关照历史清理：默认只列出可清理快照（零写盘）；加 --apply 才移入
               care/archive/<ts>/（可人工恢复，不删除 events，活跃锁/预算/绑定/暂停恢复保留）。
  --retention-days <n>  --prune 的保留窗口（天；默认 7）
  --root <dir> 直接指定 graph root（必填，避免误迁移未知目录）
  --json       机器可读输出（单行 JSON）
`;

export interface CareMigrateCliIo {
  write: (text: string) => void;
  writeError: (text: string) => void;
}

/** 清理 CLI 的 JSON 输出形状。 */
interface PruneCliReport {
  ok: boolean;
  mode: "dry-run" | "apply";
  action: "prune";
  root: string;
  total: number;
  keep: number;
  drop: number;
  drop_bytes: number;
  total_bytes: number;
  moved: number;
  archive_dir: string | null;
  retention_days: number;
  dropped: string[];
  code?: string;
  error?: string;
}

function runPrune(root: string, args: CareArgs, io: CareMigrateCliIo): number {
  const retentionMs = args.retentionDays !== null ? args.retentionDays * 24 * 60 * 60 * 1000 : CARE_ACTIVE_GOAL_RETENTION_MS;
  const nowMs = args.nowIso ? Date.parse(args.nowIso) : Date.now();
  const plan = planCarePruneAuto(root, { nowMs, retentionMs });
  const mode: "dry-run" | "apply" = args.mode === "apply" ? "apply" : "dry-run";
  let report: PruneCliReport = {
    ok: true,
    mode,
    action: "prune",
    root,
    total: plan.total,
    keep: plan.keep.length,
    drop: plan.drop.length,
    drop_bytes: plan.drop_bytes,
    total_bytes: plan.total_bytes,
    moved: 0,
    archive_dir: null,
    retention_days: args.retentionDays ?? Math.round(CARE_ACTIVE_GOAL_RETENTION_MS / (24 * 60 * 60 * 1000)),
    dropped: plan.drop,
  };
  if (mode === "apply" && plan.drop.length > 0) {
    const r = pruneFinishedCareSnapshots(root, plan, args.nowIso ? { now: () => args.nowIso as string } : {});
    if (!r.ok) {
      report = { ...report, ok: false, code: r.code, error: r.error };
      if (args.json) io.write(JSON.stringify(report) + "\n");
      else io.writeError(`care-migrate --prune: ${r.code ?? "prune_failed"}: ${r.error ?? "unknown"}\n`);
      return 1;
    }
    report = { ...report, moved: r.moved, archive_dir: r.archiveDir };
  }
  if (args.json) {
    io.write(JSON.stringify(report) + "\n");
  } else {
    const lines = [
      `care-migrate --prune (${mode}): ${report.ok ? "OK" : "FAILED"}`,
      `  root: ${report.root}`,
      `  snapshots: total=${report.total}; keep=${report.keep}; droppable=${report.drop}; droppable_bytes=${report.drop_bytes}; total_bytes=${report.total_bytes}`,
      `  retention_days: ${report.retention_days}${mode === "dry-run" ? "（dry-run：未移动任何文件；加 --apply 才移入 care/archive）" : ""}`,
    ];
    if (mode === "apply") {
      lines.push(`  moved: ${report.moved}${report.archive_dir ? ` → ${report.archive_dir}` : ""}`);
    } else if (plan.drop.length > 0) {
      lines.push("  droppable hashes:");
      for (const h of plan.drop) lines.push(`    ${h}`);
    }
    if (!report.ok) lines.push(`  error[${report.code ?? "error"}]: ${report.error ?? "unknown"}`);
    io.write(lines.join("\n") + "\n");
  }
  return report.ok ? 0 : 1;
}

export function runCareMigrateCommand(argv: string[], io: CareMigrateCliIo): number {
  const args = parseCareArgs(argv);
  if (args.help) { io.write(HELP); return 0; }
  if (args.error) { io.writeError(`care-migrate: ${args.error}\n`); return 2; }
  if (!args.root) { io.writeError("care-migrate: 需要 --root <graph-root>（避免误迁移未知目录）\n"); return 2; }
  try {
    if (args.prune) return runPrune(args.root, args, io);
    const report = migrateCareStore(args.root, { mode: args.mode });
    if (args.json) {
      io.write(JSON.stringify(report) + "\n");
    } else {
      const lines = [
        `care-migrate (${report.mode}): ${report.ok ? "OK" : "FAILED"}`,
        `  root: ${report.root}`,
        `  events: ${report.events_file_bytes_before} → ${report.events_file_bytes_after} bytes (${report.bytes_saved} saved)`,
        `  events: before=${report.events_before} after=${report.events_after}; care=${report.care_events}; rewritten=${report.rewritten}; already_new=${report.already_new}; stray=${report.stray_care_state}`,
        `  snapshots: added=${report.snapshots_added}; total=${report.snapshots_total}; latest=${report.latest_snapshot ?? "-"}`,
      ];
      if (report.backup) lines.push(`  backup: ${report.backup.file} sha256=${report.backup.sha256} bytes=${report.backup.bytes}`);
      for (const w of report.warnings) lines.push(`  warning: ${w}`);
      if (!report.ok) lines.push(`  error[${report.code ?? "error"}]: ${report.error ?? "unknown"}`);
      io.write(lines.join("\n") + "\n");
    }
    return report.ok ? 0 : 1;
  } catch (e: any) {
    const msg = `care-migrate: ${e instanceof CareStoreError ? `${e.code}: ` : ""}${String(e?.message ?? e)}\n`;
    if (args.json) io.write(JSON.stringify({ ok: false, error: String(e?.message ?? e) }) + "\n");
    io.writeError(msg);
    return 1;
  }
}

/** 诊断输出（测试/人工核对用；只读）。 */
export function careMigrateDiagnostics(root: string): ReturnType<typeof careStoreDiagnostics> {
  return careStoreDiagnostics(root);
}
