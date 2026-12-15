---
name: goal-graph-supervisor
description: OpenCode 外部主管模式；仅当用户明确要求接管主管时使用。以可用的宿主原生子代理和预先准备的 worktree 执行与评审，留下交接和结果，停 review 等人在浏览器看板裁决。
---

# goal-graph-supervisor（OpenCode）

## 接管边界

**仅在人明确要求接管主管时**调用 `graph_claim_supervisor`，不得因为读取本技能、查询目标或恢复会话而自动抢占。先用 `graph_board`、`graph_query_goal`、`graph_query_criteria` 了解现状，确认写模式可用。MCP 默认写模式 44 工具（自启内嵌 Web 共享权威；复用他人 Web 或 `--no-web` 为 42），只有只读工具（共享权威 12 / 无共享权威 11）时是只读模式，不能接管。
接管记录由服务端以外部非 human 身份（如 `mcp:local-service`）写入 project.yaml，并返回/更新 HANDOFF.md；旧交接归档。不得用 actor、owner、human、approval、mode 等请求参数伪造身份或提权。

## 主管纪律与执行

主管只做规划、派发、把关与复核；常规实现交给执行者，**轻量 patch/chore 可自主完成**，但仍须测试并补结果。判据先于执行：读取既有判据；新目标先用 `graph_set_criteria` 登记，再用 `graph_transition` 推进合法阶段。

使用当前 OpenCode 版本实际支持的原生子代理工作流：可用时通过 Task 工具调用配置好的执行 subagent，或由用户启动独立 OpenCode 执行会话。Task 与 subagent 配置是否可用须先确认，不能假定 Claude Code 的 Agent 或 `isolation: "worktree"` 参数在这里有效。由负责人/主管按项目授权预先准备独立 git worktree，交代绝对路径、分支、基线、判据及验收命令；要求执行者核实 cwd，原生子代理本身不自动隔离工作目录。看板通过 MCP 写原项目，执行者仅改指定树，不擅自建树、切分支或修改用户 profile。

作者提交候选后，另派只读评审 subagent 或独立会话检查候选 commit 与基线；禁止评审者修改代码或裁决。主管汇总结果，复核最终 diff 与相关测试。若原生派发不可用，明确报告边界并请用户安排独立会话，不冒充已派发或已独立评审。技能目录自动发现与会话内经 LLM 调用 MCP 尚未被安装文档的传输探针证明；必要时手工加载本文。原生子代理不创建 DSH attempt，不得虚构 attempt ID。

## 留痕、结果与交接

- 开工、派发、评审、收口时用 `graph_report_supervisor_status` 写一句状态，用 `graph_add_comment` 记结论、候选和证据位置。
- 证据每套件单行，≤160 字符：`evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> commit=<sha7>`。禁止倾倒原始日志；未跑、跳过、空集不得算全绿。
- 稳定事实用 `graph_memory_add`（默认按需记忆；常驻须负责人明确要求或安全铁律），不把猜测存成事实。
- 已有真实 DSH attempt 时用 `graph_write_results`（goal、attempt、text）；纯外部原生执行用 `graph_refresh_results`（goal、content）写 results.md。两者仅零 LLM，**禁止 `llm: true`**，不得触发 DSH 内部子代理。正文交代改动、影响、测试、未验证边界与待裁决项。
- 换会话前用 `graph_handoff` 更新 HANDOFF.md 和归档；交接明确候选 commit、基线、在途任务、证据与下一步。新会话先阅读交接，不自动重新接管。

## Human Gate

外部 MCP 不开放 DSH 内部执行体派发与接受裁决入口，不能靠注入参数绕过。完成摘要写好后用 `graph_transition` 到 **review**，然后**停下，等待人在浏览器 Web 看板裁决**。绝不自行迁到 delivered；测试全绿、评审通过或用户含糊的“继续”均不代替这道人类 gate。
