<!-- dsh-graph:results:begin -->
generated_at: 2026-10-01T02:26:23.669+08:00
goal: g-378
attempt: att-001
child_id: d835de3b-31e4-4108-a2c5-faf152ee52a6
source: subagent/end
stop_reason: completed
truncated: false
placeholder: false
reason: null
actor: agent:session-3287a541-202a-46cc-8190-612b42d5aa01
bytes: 1965
original_bytes: 1965
<!-- dsh-graph:results:end -->

> ⚠️ 本文件由机器生成，下次写入整体覆盖（手工编辑会被覆盖）。

## att-001 完成摘要

**g-378 att-001 完成** — 已提交 `4644ad6`（worktree `.worktrees/g-378-att-01`，基线 `8e75e69`），看板已置 `review` 停轮待裁决。

**做了什么**
1. **提醒**：`supervisor-guide.zh.md` / `.en.md` 各加 1 行「派发前先写目标描述」（同一行号、中英对称、en 零 CJK，点明 `graph_start_attempt` + `graph_set_description`）。
2. **检查**：`graph_start_attempt` 工具入口新增描述门禁 —— 空/「（待填写）」/仅注释 ⇒ 拒绝，返回可操作中文提示（补写后重试），且**零副作用**（快照断言：目标文件字节、attempt 目录与编号、事件流、spawn、`results-att-*.md` 全不变）。
3. **补写后重试即通过**（`att-001`，编号不被拒绝消耗）。

**关键设计收敛（本次唯一取舍点）**：门禁只作用于「尚未开始执行的准备态」`collecting|ready`。
- `planning` 豁免 —— g-236 既有「无描述也能派发」路径，其 `fallback` 断言**不得改**；全状态门禁会连坐它。
- `in_progress|review` 豁免 —— 已执行目标（含 GUI 强制启动/拖拽）不被存量空描述回溯拦截。
- HTTP 入口（拖拽/执行按钮/强制启动）不设门禁 ⇒ 按非目标「不阻断拖拽或既有强制启动路径」。

实测证据：`suite=core/tests passed=1524 failed=0 exit=0 ms=21756 diff=8f/+331/-5 commit=4644ad6`（基线 `1514/0`）；负向对照 `gate=false ⇒ 4 条 g-378 用例必红、g236/g241 不受影响`；`tsc --noEmit exit=0`、`node --check dist/lib/client.js exit=0`、`pnpm pack --dry-run exit=0`；工具计数仍 **49**；构建全在 worktree 内，主树 `git status` 干净。

新增测试 `core/tests/g378-description-gate.test.ts`（10 例，含负向/豁免正向成对）；既有测试仅 2 处 ready fixture 补 `description`（断言未改，未削弱任何门禁）。已把完整 executor 报文（含 3 条需主管裁决事项）发给主管会话。
