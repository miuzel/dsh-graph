# 关照（care）快照独立存储与迁移（g-759）

## 1. 为什么

关照子系统每次员工/主管巡检都会把**整份 care_state**（tasks、dormant、最近 runs、inspections、group 等）
内联进 `events.jsonl` 的每条 `care.*` 事件里。实测主树看板 99.7MB 的 `events.jsonl` 中 1173 条 care 事件占
约 86%，日志随运行时间线性膨胀，读/追加与备份成本越来越高。

本改动只治理 care 载荷：**快照独立存盘、事件只留轻量引用**，旧数据由迁移命令一次性改写，且可回滚。

## 2. 存储布局

```
<root>/
  events.jsonl                       # 事件流：非 care 行逐字节不变；care 事件只带引用
  care/
    snapshots/<sha256>.json          # 内容寻址的完整 care_state 快照（同内容只存一份）
    state.json                       # 索引/迁移审计（latest_snapshot、backup、pruned）；不含事件内容
    backups/events-<id>.jsonl.gz     # 迁移前的 events.jsonl 完整备份（gzip；解压后 SHA-256 须与记录一致）
    archive/<timestamp>/<hash>.json  # 已结束历史清理时移入的快照（可人工恢复）
    .migrate.lock                    # 迁移期间的排他锁（含 pid/时间/nonce）
```

新写入的事件形如：

```json
{"ts":"…","actor":"supervisor:…","event":"care.inspection","details":{
  "inspection":"…",
  "care_snapshot":{"version":1,"hash":"<sha256>","summary":{ /* 有界恢复所需字段 + tasks/dormant 锁字段 */ }}
}}
```

- 完整状态（含未进入摘要的字段：历史 runs、已解析 inspections 详情、group 全字段等）在 `care/snapshots/<hash>.json`。
- 读侧（宿主 `loadCareState`、`core/decisions.ts` 的决策中心、`core/delta.ts` 的 delta）都经
  `latestCareStateView`：**优先读新引用，读不到时才回落旧内联 `care_state`**；新旧混合按事件流顺序取最后一条。
  因此迁移前后、旧版本事件与新事件并存都可以读。
- 若快照摘要形状非法 ⇒ 决策中心给出 `care_snapshot_malformed` 告警且不采集 care 升级项（fail-closed）；
  旧内联版本号不符仍报 `care_state_version_unsupported`。
- 写快照文件失败时，宿主**回退内联 `care_state`**（stderr 有警告）——保证关照不因存储改造而中断。
- 旧事件、非 care 事件、看板读写、delta 游标/摘要、决策中心队列与证据下标均不受影响。

## 3. 迁移命令

CLI 命令名是 **`goal-graph care-migrate`**（`package.json` 的 bin 只注册 `goal-graph`；没有 `care-migrate`
或 `dsh-graph care-migrate` 这个可执行名）。**升级流程：先停所有旧/新写者，再显式运行**：

```bash
# 0) 停掉所有会写该看板的宿主/进程（旧版本与新版本都停），确认没有写者
# 1) 预演（默认，只读零写盘）：报告事件数、待改写 care 事件数、去重后快照数、体积变化与告警
goal-graph care-migrate --root <看板根目录> --dry-run
#   --json 输出单行机器可读报告（含 code/error/warnings）

# 2) 执行迁移（完整备份 + 核对 → 写快照 → 自检 → 原子替换 events.jsonl → 写 care/state.json）
goal-graph care-migrate --root <根目录> --apply

# 3) 回滚（校验备份 SHA-256 后原子恢复 events.jsonl，清除迁移标记）
goal-graph care-migrate --root <根目录> --rollback

# 4) 已结束历史清理（默认只列可清理快照、零写盘；显式 --apply 才移入 care/archive，可人工恢复）
goal-graph care-migrate --root <根目录> --prune
goal-graph care-migrate --root <根目录> --prune --apply
```

- **不自动触发**：`init()` / `claimSupervisor()` 等运行中入口**不会**自动执行迁移（宿主 `appendFileSync`
  与迁移没有共用锁，自动全量替换 events 有丢新增事件风险）。必须显式运行上面的 CLI；未迁移时旧内联
  `care_state` 照常可读。只读诊断仍可随时查看待迁移数量。
- 必须显式给 `--root`（缺省报用法错误，退出码 2），不会猜当前工作区。
- 不带模式参数等价于 `--dry-run`；`--dry-run/--apply/--rollback` 互斥；`--prune` 不能与 `--rollback` 同用。
- 成功退出码 0，失败退出码 1，失败原因可读（`events_missing`、`migration_locked`、`backup_failed`、
  `backup_mismatch`、`snapshot_corrupt`、`verify_failed`、`commit_failed`、`source_changed`、
  `rollback_source_changed` 等），且**失败时 events.jsonl 逐字节不变**。
- **源变化保护（apply）**：apply 读取 events.jsonl 时记录 size/mtime/sha256 指纹；提交前（含备份、自检后）
  若指纹变化（有写者在迁移窗口追加/改写了事件）⇒ `source_changed` 拒绝，原数据可读、新事件不丢、不留锁。
  所以即使忘记停写者也不会丢事件；但仍强烈建议先停写者（否则迁移窗口后写入的新事件继续带旧内联格式）。
- **源变化保护（rollback）**：迁移成功后 `care/state.json` 记录迁移产物 `events_sha256`；rollback 前若
  events 不再等于该 hash（迁移后追加/改动了事件）⇒ `rollback_source_changed` 安全拒绝，不覆盖新事件。
  无新增事件时回滚正常成功。

### 迁移语义

- 逐行处理：非 care 行**逐字节**保留；care 行只把 `details.care_state` 换成 `details.care_snapshot`，
  其余字段（ts/actor/event/details 其他键）不动。事件条数、顺序、下标、delta 摘要均不变。
- 内容寻址去重：同一状态被多个事件引用（历史 care.* 多次写相同快照）只存一份快照文件。
- 幂等：第二次 `--apply` 报告 `rewritten: 0, already_new: N`，不改 events、不新增快照、**不覆盖首次的旧载荷备份**
  （否则回滚会退化成「回滚到已迁移状态」）。
- 坏行（非 JSON）与无法迁移的形状（如未知 version 对象）**原样保留**并给出可读告警，不影响其他事件迁移。
- 迁移锁：同一 root 并发执行会被拒（`migration_locked`），持有者 pid 已死且锁超过 120s 才可回收（存活进程持有的锁会等待最多 5s 后以 migration_locked 拒绝）。

## 4. 备份与回滚

- `--apply` 前会把 `events.jsonl` **按原始字节完整备份**到 `care/backups/events-<pid>-<ms>.jsonl.gz`，
  并核对解压后大小和 SHA-256；核对不一致立即失败且不改 events。
- 备份记录在 `care/state.json` 的 `backup` 字段（路径、sha256、原始字节数）。回滚前再次校验；
  备份缺失/被篡改 ⇒ 拒绝回滚并报可读原因，不会用坏备份覆盖 events。
- 回滚后 `care/state.json` 的 `migration`/`backup` 清空，`events.jsonl` 逐字节回到迁移前，旧内联 `care_state` 可读；
  快照文件保留（不删任何数据），需要清理可另行人工处理。
- 备份为 gzip（实测 100MB events 压到约 12MB；`state.json` 的 `events_bytes` 记录的是解压后的原始字节数）。
- 回滚前提：迁移后 events 未被追加新事件（命令会校验 `migration.events_sha256`，检测到新增/改动 ⇒
  `rollback_source_changed` 安全拒绝，不覆盖新事件）。确需回到旧格式须先停所有写者并人工核对处理。

## 5. 已结束历史的清理

CLI：`goal-graph care-migrate --root <根> --prune`（默认 dry-run 只列清单、零写盘），加 `--apply` 才执行。
`--retention-days <n>` 可调保留窗口（默认 7 天）。底层是 `planCarePruneAuto`（读快照内容 + 最新引用 +
`state.snapshot_first_seen`/文件 mtime 推导的保守计划）与 `pruneFinishedCareSnapshots`（移入 archive）。

- 当前最新 care 快照 → 永远保留；
- 仍含人工锁（`humanLocked=true`）的任务 → 永远保留；
- 仍含非零预算状态（`budgetCountdown`/`budgetHistory`/`budgetBaseAt` 等）、暂停恢复（`group.paused`/
  `pausedRemainingMs`/`cooldownDueAt` 等）、未结束任务或巡检（`queued/delivered/claimed`）→ 保留；
- 其余「已结束历史」按首次见到该快照的时间（`state.snapshot_first_seen`，缺失用文件 mtime）超出保留窗口
  才可清理；移入 `care/archive/<timestamp>/`（不删除，可人工恢复），并写 `state.json.pruned` 与
  `pruned_hashes`；`events.jsonl` 不动，活跃锁/预算/绑定/暂停恢复状态与必要决策证据不变。
- 回滚不复活已清理快照（`pruned_hashes` 仍保留，archive 里的文件不清除，可人工恢复）。

## 6. Windows 路径与 PowerShell 示例

`care/` 下路径与 `events.jsonl` 都在 `<root>` 内，用 `path.join` 拼接，无硬编码 `/`；根目录即看板的
`.dsh-graph` 目录（例如 `C:\Users\<user>\workspace\proj\.dsh-graph`）。

```powershell
# 预演（只读；先停所有旧/新写者）
goal-graph care-migrate --root "C:\Users\me\workspace\proj\.dsh-graph" --dry-run --json

# 执行迁移
goal-graph care-migrate --root "C:\Users\me\workspace\proj\.dsh-graph" --apply

# 回滚（必须先停所有写者；迁移后新增了事件会被安全拒绝）
goal-graph care-migrate --root "C:\Users\me\workspace\proj\.dsh-graph" --rollback
```

- 手动检查备份（PowerShell，不依赖 gzip 工具）：
  ```powershell
  Get-ChildItem "C:\Users\me\workspace\proj\.dsh-graph\care\backups"
  ```
  备份是 gzip 压缩的原始 events 文本；校验由命令自身完成（解压后比对 `care/state.json` 里记录的 `sha256`）。
- 路径含空格/中文时脚本内一律用 `path.join(root, "care", ...)`，不受影响；在 PowerShell 中给 `--root` 加引号。
- WSL 用户可直接用 `/mnt/c/...` 路径；Linux 原生路径如 `/home/me/proj/.dsh-graph` 同口径。
- 所有文件写入走「临时文件 + fsync + 原子替换」；Windows 上若杀毒/索引短暂占用目标文件，命令报错可读
  且 events 保持不变，稍后重跑即可（幂等）。

## 7. 实测（隔离副本，不触碰生产数据）

把主树 `.dsh-graph` 复制到 worktree 的 `tmp/` 隔离副本后实测（2026-12-25，att-002 复测；看板较 att-001 有增长）：

| 指标 | 数值 |
| --- | --- |
| events.jsonl 迁移前 | 101,031,007 B（约 96 MiB），24,787 条事件 |
| 其中 care 事件（旧内联） | 1,186 条，全部改写 |
| 迁移后 events.jsonl | 36,985,259 B（约 35 MiB） |
| 独立快照 | 1,186 份，合计 86,515,272 B（约 82.5 MiB） |
| 备份（gzip） | 原始 101,031,007 B，压缩后 11,638,461 B（约 11.1 MiB） |
| 耗时 | 本机实测 apply 约 12.3s（dry-run 秒级） |
| 事件条数 | 24,787 → 24,787（不变） |

**如实口径**：`101.03MB → 36.99MB` 只指 **events.jsonl 的缩减**，不代表磁盘总占用减少。
迁移后新增了 `care/snapshots`（86.5MB）与 `care/backups`（gzip 11.6MB）：
- 迁移后合计约 36.99MB + 86.5MB + 11.6MB ≈ **135MB**（迁移前 events 约 101MB），总占用短期内反而增加；
- 可清理性（同一副本实测 `goal-graph care-migrate --prune` 预演）：1186 份快照中 **可清理 21 份
  （1,452,029 B ≈ 1.4MB）**，其余 1165 份因仍是活跃/最新/带锁/预算/暂停恢复/开放运行等必要状态而保留
  （把全部快照的首次取证时间与文件 mtime 回拨 90 天、模拟久远历史后测得；未回拨时刚迁移的快照都在 7 天
  保留窗口内，可清理 0）。`--prune --apply` 把可清理快照移入 `care/archive/<ts>/`（仍占盘，可人工删除）；
- 备份仅在确认不再需要回滚后可人工删除。本改动**不声称**磁盘空间已减少或自动实测速度提升。

## 8. 测试

- `core/tests/g759-care-store.test.ts`（shakedown）：新格式写入/去重/读取、读侧 fail-closed、迁移 dry-run/apply/幂等/
  回滚、提交前失败不改文件、备份篡改拒绝、并发锁、坏行与未知格式保留、CLI 退出码、历史清理计划与执行；
  att-002 增补：apply 源变化拒绝（source_changed，新事件不丢）、rollback 新增事件拒绝（rollback_source_changed）、
  `--prune` CLI 默认只读/显式 --apply 移入 archive、活跃锁/预算/暂停恢复保留、回滚不复活已清理快照、
  init()/claimSupervisor() 不自动迁移。
- 既有 care 回归（g506 / g612 / g618）断言改为兼容 `details.care_state ?? details.care_snapshot.summary` 两种来源，
  机制与断言强度不变。
