<!-- dsh-graph:results:begin -->
generated_at: 2026-11-15T22:34:46.355+08:00
goal: g-316
attempt: att-001
child_id: 39778a30-ba3c-43d2-8517-1ec2d76514f3
source: subagent/end
stop_reason: completed
truncated: false
placeholder: false
reason: null
actor: agent:session-a08a303f-a469-4b78-9965-1b2579edd94c
bytes: 4346
original_bytes: 4346
<!-- dsh-graph:results:end -->

> ⚠️ 本文件由机器生成，下次写入整体覆盖（手工编辑会被覆盖）。

## att-001 完成摘要

### 执行者报文（6 项逐项必填）

1. **交付位置与改动**
   - worktree `.worktrees/g-316-att-01` / 分支 `g-316-att-01` / commit **`a3bca3f`** / 基线 `f8f0f8d`。
   - `core/cli/claim.ts`（新增，377 行）：认领核心——经 core 解析目标与判据、调 core `transition` 迁移、收集边界、渲染任务单、定义 `ClaimError` 错误码族。
   - `core/cli/args.ts`：登记 `claim` 命令（恰 1 个位置参数，缺参/多参/未知选项均用法错误）。
   - `core/cli/main.ts`：`runClaimCommand` 分派（人类可读 / `--json`）+ 帮助文本新增 claim 段。
   - `core/tests/g316-claim.test.ts`（新增，849 行，22 条用例）。
   - `core/tests/g359-two-rename-fallback.test.ts`：`DIST_FILE_COUNT` 95→96（新增 `dist/core/cli/claim.js`，带理由注释）。
   - `README.md` / `docs/dsh-cli-guide.md`：新增 claim 使用说明（能力边界、幂等、事件先行、退出码表）。

2. **怎么改的**
   - 解析全复用 core（`findGoalFile`/`loadGoal`/`criteriaItems`/`sectionText`）；迁移**只调** `transition`，由其内部 `assertTransition` + `commitPrepared` 保证状态机与事件先行。CLI 不拼 events 行、不写 goal.md。
   - 锁：用 core `withLocalLock(.lock.claim-<id>)` 包住「读取→校验→迁移」，**锁内重读即 CAS**。否方案：叠加 `withTx` —— `transition` 自身已提交且不持锁，再进 `withTx` 会构成同进程嵌套获取被 core 判死锁。
   - 幂等选**幂等成功**（非拒绝）：`in_progress` 时退出 0、`changed=false`、零事件，并仍输出完整任务单（可重复执行）。
   - 只读目录预检刻意**先于**取锁（取锁会创建 `.lock.*`）；「未初始化」先于「不可写」判定（否则目录不存在会误报只读）。

3. **影响面**
   - `dsh-cli` 新增一个写命令；既有命令语义与只读性不变。发布产物多 1 个 `dist/core/cli/claim.js`（随包文件数 95→96）。
   - 不影响宿主/Web/其他目标；无配置迁移。兼容性：Node ≥22.6 源码形态与 dist 形态均实测可跑；Windows/macOS 仍未验证（沿用既有口径）。

4. **测过什么 / 没测什么**
   - `evidence: suite=g316-claim passed=22 failed=0 exit=0 ms=6522 diff=2f/+1226`
   - `evidence: suite=run-tests passed=3130 failed=0 exit=0 ms=95168 skipped=0 todo=0 commit=a3bca3f`
   - `evidence: suite=tsc --noEmit exit=0` / `evidence: suite=build.sh exit=0 files=96` / `evidence: suite=dist-load exit=0`
   - 负向对照（4 条真源码副本变异，均先验未变异基线再验变异体变红）：拆幂等短路 ⇒ 基线「changed=false」判红；拆空判据门禁 ⇒ 基线「没有质量判据」判红；`exit 1` 吞成 `0` ⇒ 退出码断言判红；拆 `withLocalLock` ⇒ 锁忙拒绝断言判红。另人工复验幂等变异体确实 `exit=1 状态未变化`。
   - 未验证：Windows/macOS 真机；GUI 侧调用（claim 不进 GUI）。

5. **残余风险与判据对应**
   - 残余：persist 阶段失败时事件已落盘（事件先行固有余量）——CLI 如实标注 `eventsWritten` 并提示重试收敛；测试以只读父目录真实复现。
   - 残余：锁忙阈值 1.5s 为经验值；长临界区（大看板）理论上可能被误判并发，已给可读原因与重试提示。
   - 残余：`withLocalLock` 无跨内核 FD 保证（沿用 core 既有锁语义，未新增实现）。
   - 判据对应：①精确解析+拒绝 ✅ 用例1-4；②复用状态机/事件先行/锁 ✅ 用例5-7+静态守卫；③事件先于文件 ✅ 用例8-9（含注入）；④轻量任务单 ✅ 用例10；⑤幂等/并发 ✅ 用例11-13；⑥边界零副作用（整树 hash）✅ 用例14-19；⑦变异 + 全量闸门 ✅ 用例20-22 + 自证闸门；⑧不改 AGENTS.md 与 g350/g353/g408/g415 ✅（`git status` 空）；⑨文档+证据、未发布 ✅。

6. **需主管裁决事项**
   - `DIST_FILE_COUNT` 95→96：按 g-315 先例（新增模块 +1 并加理由注释）维护，属收紧而非弱化 —— 请确认接受。
   - 幂等语义选「幂等成功」而非「明确拒绝」：符合判据 5「二者选一」并已在文档化说明 —— 如偏好拒绝请指示。
   - 待裁决：是否将本分支合入版本集成分支（我未 push/tag/merge）。
