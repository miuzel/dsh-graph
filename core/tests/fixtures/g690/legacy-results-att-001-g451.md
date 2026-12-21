<!-- dsh-graph:results:begin -->
generated_at: 2026-10-09T03:30:49.092+08:00
goal: g-451
attempt: att-001
child_id: 5c91cebf-bd40-426b-b52e-921ff7dc6a4b
source: subagent/end
stop_reason: completed
truncated: false
placeholder: false
reason: null
actor: agent:session-3287a541-202a-46cc-8190-612b42d5aa01
bytes: 3917
original_bytes: 3917
<!-- dsh-graph:results:end -->

> ⚠️ 本文件由机器生成，下次写入整体覆盖（手工编辑会被覆盖）。

## att-001 完成摘要

## A. executor 报文

**1. 交付位置** — worktree `.worktrees/g-451-att-01`｜分支 `g-451-att-01`｜commit `adace2c`｜基线 `87a9218`（`v0.20.0-test` tip）。

**2. 改了什么**
- [core/worktree.ts](.worktrees/g-451-att-01/core/worktree.ts)：`writeBoardOwner` 由非原子 `writeFileSync` 改为同目录 temp + `rename` 的 `atomicWrite(...)`；标记路径/字段/内容字节不变；另加 schema 注释显式记录损坏标记取舍。
- [core/ops.ts](.worktrees/g-451-att-01/core/ops.ts)：既有 `atomicWrite`（同目录 `.tmp-<uuid>` + fsync + `replaceFileAtomic` + 失败 `rmSync` + 目录 fsync）加 `export` 供复用，无第二套实现。
- [g451-board-owner-atomic-write.test.ts](.worktrees/g-451-att-01/core/tests/g451-board-owner-atomic-write.test.ts)（新增，6 用例）：原子化不变式 + 两处「本板写标记失败」注入零残留 + 四形态回归 + 完整标记反向边界 + 结构钉住与变异负向对照。
- [win-smoke-test.mjs](.worktrees/g-451-att-01/scripts/win-smoke-test.mjs)：OS 台账登记新调用点 `core/worktree.ts#atomicWrite` → `pg:P4.b`（既有 g428 fail-closed 门禁要求，非新门禁）。

**3. 怎么改的** — 崩溃/断电把标记截断成半/空文件后，清理面按「无归属证明即放行」⇒ 保护静默失效。原子替换后磁盘上只可能「完整标记」或「无标记」；temp 在 rename 前 fsync 还消除断电空文件。被否方案：①在 worktree.ts 内自写原子写（重复实现）；②改清理面 fail-closed（锁死 legacy/孤儿树，判据 2 禁止）；③改 `schema/SCHEMA.md`（CONTRACT_PATH ⇒ 升级 strict）。

**4. 影响面** — 仅归属标记写入面；宿主/其他目标无感；`WorktreeCandidate` 字段、status/reason 枚举、g-448/g-449 跨板拒绝语义逐字不变；无配置/`engines`/打包/版本串改动。

**5. 测过什么 / 没测什么** — `node scripts/run-tests.mjs`：`tests=2278 pass=2278 fail=0 skipped=0 todo=0 cancelled=0 exit=0`（自证通过）；`./node_modules/.bin/tsc --noEmit -p tsconfig.json` exit 0；基线对照 43/43 → 含新用例 49/49；**负向对照**：真实改回非原子 `writeFileSync` ⇒ 结构用例判红（6/5/1），恢复后 6/6 绿。未测：真实断电断截端到端（不可在测试内可靠制造）；原生 Windows（失败注入用 POSIX chmod/占位语义，与既有 shared-card/g394 同源，Windows 真机走发布门禁 smoke）。

**6. 值得注意的点** — ①无标记/损坏标记遗留树仍可按 g-449 语义被他板清理（既有登记取舍，未变）；②两处失败注入依赖 POSIX 权限语义；③`core/ops.ts` 仅多一个 `export`。

**7. 与判据的对应** — 判据1 ✅（结构钉住+两处失败注入 `residue=0`，用例①②③⑥）；判据2 ✅（四形态仍 null、清理面放行，schema 注释+用例④名/断言显式记录）；判据3 ✅（用例④ + 用例⑤「完整标记仍拒绝」反向边界 + 零残留断言）；判据4 ✅（未动枚举/字段，g448/g449 全绿，用例⑤钉字段集合）；判据5 ✅（2278/0 绿 + tsc 0；diff 4 文件 +381/-6，产品代码 core 仅 +41/-6）。

**8. 需主管裁决** — ①`schema/SCHEMA.md` 是否追加归属标记小节？建议**不必**（contract path 会升级 strict，标记从未登记于此，schema 注释+测试已记录）。②是否接受 `core/ops.ts` 的 `export`（复用 vs 再造）？建议**接受**。

evidence: suite=run-tests tests=2278 pass=2278 fail=0 skipped=0 todo=0 cancelled=0 exit=0
evidence: suite=tsc exit=0
evidence: suite=atomic-write temp+rename=yes residue-on-failure=0
evidence: suite=corrupt-marker-shapes=4 behavior=unchanged
evidence: suite=diff files=4f/+381/-6 commit=adace2c

判据 1–5 达成，已提交 `g-451-att-01`（`adace2c`）并将目标转入 review 等待复核；B 段（reviewer 报文）留给复核者。
