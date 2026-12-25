/**
 * goal-graph care-migrate：关照载荷迁移 CLI（g-759）。
 *
 * 用法（也支持 --root <graph-root> / --root=<graph-root> 显式指定）:
 *   goal-graph care-migrate [--root <root>] [--dry-run | --apply | --rollback] [--json]
 * 默认 dry-run（只读，零写盘）；必须显式 --apply 才执行迁移，--rollback 回滚到最近备份。
 * 失败时输出可读原因并以非零退出码（1=运行期失败；0=成功）。
 */
import { migrateCareStore, CareStoreError, careStoreDiagnostics } from "../care-store.ts";

interface CareArgs {
  root: string | null;
  mode: "dry-run" | "apply" | "rollback";
  json: boolean;
  help: boolean;
  error: string | null;
}

function parseCareArgs(argv: string[]): CareArgs {
  let root: string | null = null;
  let mode: "dry-run" | "apply" | "rollback" | null = null;
  let json = false;
  let help = false;
  let error: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === "--dry-run" || t === "--apply" || t === "--rollback") {
      const m = t === "--apply" ? "apply" : t === "--rollback" ? "rollback" : "dry-run";
      if (mode && mode !== m) error = error ?? "选项 --dry-run/--apply/--rollback 只能给出一个";
      mode = mode ?? m;
    } else if (t === "--json") json = true;
    else if (t === "--help" || t === "-h") help = true;
    else if (t.startsWith("--root=")) root = t.slice("--root=".length) || null;
    else if (t === "--root") {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) { error = error ?? "--root 需要一个路径值"; break; }
      root = v; i += 1;
    } else {
      error = error ?? `未知参数：${t}`;
    }
  }
  return { root, mode: mode ?? "dry-run", json, help, error };
}

const HELP = `goal-graph care-migrate — 关照（care）载荷迁移

用法：
  goal-graph care-migrate [--root <graph-root>] [--dry-run | --apply | --rollback] [--json]

  --dry-run    只读分析并输出结果（默认；不写盘）
  --apply      执行迁移：完整备份并核对 → 写独立 care 快照 → 原子提交 events.jsonl
  --rollback   校验备份 SHA-256 后原子恢复 events.jsonl，并清除迁移标记
  --root <dir> 直接指定 graph root（默认按当前目录向上查找 .dsh-graph）
  --json       机器可读输出（单行 JSON）
`;

export interface CareMigrateCliIo {
  write: (text: string) => void;
  writeError: (text: string) => void;
}

export function runCareMigrateCommand(argv: string[], io: CareMigrateCliIo): number {
  const args = parseCareArgs(argv);
  if (args.help) { io.write(HELP); return 0; }
  if (args.error) { io.writeError(`care-migrate: ${args.error}\n`); return 2; }
  if (!args.root) { io.writeError("care-migrate: 需要 --root <graph-root>（避免误迁移未知目录）\n"); return 2; }
  try {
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
