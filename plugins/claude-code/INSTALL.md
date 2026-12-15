# goal-graph for Claude Code

把本地 goal-graph 目标看板接入 Claude Code：一个插件同时带来 **零配置 stdio MCP 工具** 与 **外部宿主版技能正文**。

> **零配置开箱即用**：装好 `goal-graph-cli` 与本插件后，在任意工作区打开 Claude Code 即可直接使用（无需手动跑 `goal-graph serve`、无需配固定端口 `7788`、无需手动导出 `GOAL_GRAPH_MCP_TOKEN`）。
> Claude Code 会在当前工作区自动拉起 `goal-graph mcp`（默认自启内嵌 Web 共享权威时开启 44 个执行类读写工具，含 2 个纸条工具；复用他人进程 Web 或 `--no-web` 时为 42 个，同时按工作区自动以 `127.0.0.1:0` 分配空闲端口启动/复用本地 Web 看板；退出时自动回收）。
> **本插件不含产品代码**：MCP 能力来自你已安装的 `goal-graph` CLI（`goal-graph-cli`），技能正文由插件内 `skills/` 提供。

## 打开已登录看板

安装后可说“打开看板”或调用 `/goal-graph-open` 技能。在目标项目运行 `goal-graph open`，复用 MCP 自动启动的本地 Web 服务；显式 serve 实例用 `goal-graph open --state-dir <实例状态目录>` 或启动时加 `--open`。
命令本地签发独立 90 秒一次性链接并调起系统浏览器（WSL2/Windows、macOS、Linux）；浏览器换取 human:web HttpOnly Cookie 后立即 302 到无 token 的 `/`。新签发替换未消费链接；过期可重试。不读取或回显长期 MCP/Web 凭据，也不把链接放进对话。自定义根/状态目录见 `skills/goal-graph-open/SKILL.md`。

## 1. 前置

| 项 | 要求 | 检查 |
|---|---|---|
| Node.js | ≥ 22 | `node --version` |
| goal-graph CLI | `goal-graph-cli`（提供 `goal-graph mcp` 与 `goal-graph serve`） | `goal-graph version` |
| Claude Code | ≥ 2.1（需 `plugin` / `plugin marketplace` 子命令） | `claude --version` |
| 看板数据 | 目标项目内已有 `.dsh-graph/`（或自定义核心资料目录；未初始化时 MCP 照常启动，查询返回 `E_NOT_INITIALIZED`） | 该项目内 `goal-graph status` |

## 2. 一条命令安装

```bash
claude plugin marketplace add <本目录路径> && claude plugin install goal-graph@goal-graph -y
```

把 `<本目录路径>` 换成 `plugins/claude-code` 的绝对路径。例：

```bash
claude plugin marketplace add /path/to/dsh-graph/plugins/claude-code
claude plugin install goal-graph@goal-graph -y
```

插件内置的 `.mcp.json` 直接配置零配置 stdio 入口：

```json
{
  "mcpServers": {
    "goal-graph": {
      "type": "stdio",
      "command": "goal-graph",
      "args": ["mcp"]
    }
  }
}
```

安装完成后直接进入目标项目打开 Claude Code 即可使用：
- 默认开启 **44 个工具**（11 只读 + 31 执行类写工具 + 2 个纸条工具，actor 固定 `mcp:local-service`；复用他人进程 Web 或 `--no-web` 时无共享权威，保持 fail-closed 为 42 工具）；
- 需要仅只读时，把 `args` 改为 `["mcp", "--read-only"]`（自启内嵌 Web 共享权威时 12 个只读工具，含 `graph_pending_requests`；复用他人 Web 或 `--no-web` 时 11 个只读工具）；
- 启动时按当前工作区自动检查/复用或以 `127.0.0.1:0` 分配随机空闲端口启动本地 Web 看板（多工作区并行零端口冲突），不需要 Web 时可加 `--no-web`。

## 3. 最小验证

先在终端确认插件结构合法且被 Claude Code 识别：

```bash
claude plugin validate /path/to/dsh-graph/plugins/claude-code
claude plugin details goal-graph@goal-graph
```

预期 `details` 输出包含：

```
Component inventory
  Skills (2)  goal-graph, goal-graph-supervisor
  MCP servers (1)  goal-graph
```

也可直接用一行 JSON-RPC 验证 `goal-graph mcp` stdio 响应：

```bash
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | goal-graph mcp --no-web
```

预期：stdout 输出单行合法 JSON-RPC 响应；`--no-web` 含 **42 个工具**（加 `--read-only` 为 **11 个**）。默认不带 `--no-web` 且本进程自启内嵌 Web 时为 **44 个工具**（`--read-only` 为 **12 个**）。
随后在 Claude Code 会话里让它列目标（`graph_list_goals`），预期能直接读到当前工作区的看板数据。

## 4. 能做什么 / 做不到什么

- **默认零配置 stdio（`goal-graph mcp`）**：自启内嵌 Web 共享权威时为 **44 个工具**（11 只读 + 31 写工具 + 2 个纸条工具），可建目标、登记判据、迁移到
  `draft/planning/collecting/ready/in_progress/review/blocked`、写卡片/评论/记忆/设置（actor=`mcp:local-service`），并可用 `graph_pending_requests` / `graph_request_action` 认领、回执纸条；
  复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 时无共享权威，保持 fail-closed 为 42 个工具且不注册纸条工具。
- **只读模式**：`goal-graph mcp --read-only` 共享权威成立时为 **12** 个查询工具（11 + `graph_pending_requests`），无共享权威时为 **11** 个只读工具；**显式 HTTP `goal-graph serve` 默认只读为 12 个**
  （11 + `graph_pending_requests`，g-660 共享权威），`--allow-write` 为 44 个（11 + 31 + 2 个纸条工具）。详见下文三面表。
- **做不到（人工裁决保留项）**：`graph_resolve_accept`、`graph_transition → delivered`、
  `graph_start_attempt` 在任何模式下都不可达。
  Claude 最多把目标推进到 `review`，**必须由人在 DSH 看板或本地 GUI 裁决**。

详见插件内技能正文 `skills/goal-graph/SKILL.md`。

> **⚠️ 三个工具面不要混淆（g-662 实测）**：外部宿主经 MCP 接入有**两种**形态，另有 DSH 宿主内部面，
> 三者的工具集不同，纸条工具归属尤其容易搞错。
>
> | 工具面 | 入口 | 工具数 | 纸条工具 |
> |---|---|---|---|
> | ① 外部 **零配置 stdio** | `goal-graph mcp`（默认写 / `--read-only`） | **44**（11 只读 + 31 写 + 2 纸条）/ **12**（11 + 1）；复用他人 Web 或 `--no-web` 为 **42** / **11** | 自启同进程内嵌 Web（`started pid=<self>`）接入共享权威：`graph_pending_requests` + `graph_request_action`；复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 无共享权威 ⇒ **0 个**（fail-closed，调用返 `request_authority_unavailable`） |
> | ② 外部 **显式 HTTP serve**（g-660 共享权威） | `goal-graph serve` → `POST /mcp` | **12**（11 + 1）/ **44**（42 + 2，需 `--allow-write`） | 只读含 `graph_pending_requests`；`--allow-write` 另含 `graph_request_action` |
> | ③ DSH **宿主插件内部面** | `dsh-graph-host/index.js` | **57** | `graph_claim_request`、`graph_ack_request` |
>
> 证据：真实 `tools/list` 逐项比对 —— ① 自启内嵌 Web `44` / `12`（复用他人 Web / `--no-web` `42` / `11`）；② HTTP `serve` 只读 `12`、`--allow-write` `44`；
> ③ 宿主 `57`。宿主 57 包含 `graph_claim_request`/`graph_ack_request`/`graph_start_review`/`graph_set_relation`/`graph_start_attempt`/`graph_resolve_accept` 等 DSH 内部工具。
>
> **两条容易搞错的地方**：
> - `graph_pending_requests` / `graph_request_action` **属于 ① 自启内嵌 Web 与 ② 显式 HTTP serve，不属于 ③（宿主独有）**——
>   它们在宿主 57 里实测 absent，在复用他人进程 Web 或 `--no-web` 的 stdio 里也 absent。
> - 本插件面向的是 ①（`goal-graph mcp`）：默认自启内嵌 Web 共享权威时**可领用/结单纸条**；复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 时**拿不到纸条工具**，需要纸条能力须切到 ② 的显式 HTTP `serve` 形态。**不要把「57 个工具」写进本插件文档**——
>   那是 DSH 内部面，写进来会让用户以为外部宿主能调 DSH 内部工具。
>
> **g-668 / g-670 更正（写纸条 ≠ 纸条工具）**：`goal-graph mcp` 自启的内嵌 Web
> 看板（`started pid=<self>`）**可以正常写纸条**——纸条照常落盘 `requests/todo/` 并补 `request.created`；
> 自 g-670 起该同进程共享权威也接入 stdio MCP，因此自启形态**同时具备纸条 MCP 工具**（`graph_pending_requests` / `graph_request_action`）。
> 早期版本会对此返回 `409 receiver_not_bound`（负责人 2026-12-15 实际踩到的缺陷），现已按「照写 + 提示」修正：
> 没有在线接收方时看板如实提示「纸条会存下来，但当前没有在线接收方——请到 TUI 里提醒主管提取」，
> **不再拒写**。复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 时无共享权威，仍不注册纸条工具（fail-closed）；
> `--no-web` 时连内嵌 Web 看板也不存在。

## 4b. 验证状态（g-662 实测，`claude 2.1.332`）

> **口径**：只有**实际跑过并留下输出**的条目才算「✅ 已实测」；其余一律标「❌ 未验证」并写明卡在哪一步，
> **不声称已通过**。本节与 OpenCode / Codex 版同一口径。

### 4b-1. 已实测

| 项 | 状态 | 证据（当时实跑的输出） |
|---|---|---|
| Claude Code CLI 可执行 | ✅ 已实测 | `~/.local/share/fnm/node-versions/v26.7.0/installation/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe --version` → `2.1.332 (Claude Code)`，exit 0。**注意该文件名为 `.exe` 但实为 ELF x86-64 Linux 可执行文件**，可直接运行；`~/.local/bin/claude` 软链指向的 `cli-wrapper.cjs` 在当前沙箱下 `Permission denied`，不能据此判断宿主不支持 hooks |
| 原生支持 hooks 事件 | ✅ 已实测（仅证事件串存在） | 在对上述真实二进制 grep 得 `UserPromptSubmit`=69 / `PreToolUse`=195 / `SessionStart`=128 / `SubagentStop`=41 / `SessionEnd`=62 处。**这是事件名字符串证据，不等于协议/退出码语义已证** |
| MCP 工具面数量 | ✅ 已实测 | g-670 真实 stdio 子进程：`goal-graph mcp` 自启内嵌 Web → **44** 工具（含 2 个纸条工具）；`--read-only` → **12**（含 `graph_pending_requests`、不含 `graph_request_action`）；复用他人进程 Web 或 `--no-web` → **42** / `--read-only --no-web` → **11**。与本文件 §4 表述一致 |

### 4b-2. 未验证（如实标注，不要按「已通过」理解）

| 项 | 状态 | 卡在哪一步 / 原因 |
|---|---|---|
| **子代理是否被真正剥离 `goal-graph` MCP 工具** | ❌ **未验证** | 卡在**无在线 LLM 上游**：`claude -p "Reply exactly: PONG"`（`CLAUDE_CONFIG_DIR` 已隔离）返回 `Not logged in · Please run /login`（exit 1），`claude auth status` 为 `{"loggedIn":false,"authMethod":"none"}`。子代理裁剪是**模型驱动行为**，没有上游就拿不到「子代理工具清单」或「拒绝调用原话」。**不得以读文档推断代替** |
| hooks 回合注入协议的退出码语义（`request-hook-poll` 挂进 Claude hooks 后是否按约定注入） | ❌ **未验证** | 同上，需真实会话触发 `UserPromptSubmit`/`Stop` 才能观测。**脚本侧**的 stdout/stderr 分离与非零退出码已单独实测（见 `plugins/codex/INSTALL.md` §9c，宿主无关） |
| `skills/` 被 Claude Code 自动发现 | ❌ **未验证** | 本机无登录会话，未实跑；请在你的会话里确认 |

> **风险与缓解（若后续证明确实无法剥离子代理的 MCP 工具）**：纸条/待办**永不自动执行**——摘要只提示
> 「请主管自主判断是否领用处理」；领用/结单需显式工具调用；`graph_resolve_accept`、`transition → delivered`、
> `graph_start_attempt` 始终 fail-closed，**Human Gate 保留**。即子代理即使持有工具也无法越过人工裁决。
> **不假设支持**：在该项实测通过前，不要按「已剥离」设计工作流。

## 5. 进阶：显式 HTTP `goal-graph serve` 模式

若你需要手工管理固定端口与 bearer token（例如跨终端共享单个长期前台服务或默认只读策略），仍可使用显式 HTTP 服务模式：

```bash
# DSH_BOARD：看板数据目录（放在工作树之外，与执行目录分离）
# DSH_WS   ：执行目录（你实际改代码的项目根）
export DSH_BOARD="$HOME/.dsh-graph-boards/$(basename "$PWD")"
export DSH_WS="$PWD"
mkdir -p "$DSH_BOARD"

goal-graph serve init --root "$DSH_BOARD" --workspace "$DSH_WS" --port 7788
export GOAL_GRAPH_MCP_TOKEN="$(cat "${XDG_STATE_HOME:-$HOME/.local/state}/goal-graph-service/token")"
goal-graph serve --root "$DSH_BOARD" --workspace "$DSH_WS" --port 7788
# 需要写模式时由服务端显式加 --allow-write：
goal-graph serve --root "$DSH_BOARD" --workspace "$DSH_WS" --port 7788 --allow-write
```

再用 `claude mcp add` 或 `goal-graph-mcp claude-code --transport http --port 7788` 生成 HTTP 配置：

```bash
claude mcp add --transport http goal-graph http://127.0.0.1:7788/mcp \
  --header "Authorization: Bearer $GOAL_GRAPH_MCP_TOKEN"
```

## 6. 卸载

```bash
claude plugin uninstall goal-graph@goal-graph
claude plugin marketplace remove goal-graph
```

如曾用过显式 `serve` 模式，可一并清理服务自有凭据与配置（**看板数据不动**）：

```bash
goal-graph serve uninstall
```

## 7. 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| 宿主报找不到 `goal-graph` 命令 | `goal-graph-cli` 未安装或不在宿主进程 `PATH` 中 | 执行 `npm install -g goal-graph-cli`，确认 `which goal-graph` 可见并重启 Claude Code |
| `E_NOT_INITIALIZED` | 当前工作区没有 `.dsh-graph/events.jsonl` | 确认在目标项目目录下打开 Claude Code，或先初始化项目看板；自定义目录名可给 `mcp` 追加 `--graph-dir-name <名>` |
| `E_UNKNOWN_COMMAND` | 工具未注册：开启了 `--read-only` / 默认只读 `serve`，或碰了人工裁决保留项 | 零配置 stdio 默认可写（去掉 `--read-only`）；显式 HTTP 需加 `--allow-write`；人工裁决走 GUI |
| `E_FORBIDDEN` | 参数被拒（典型：`to=delivered` 或客户端传入保留参数 `actor/allowWrite/mode` 等） | 改用 `review`，交付由人裁决；不要传递保留参数 |
| `plugin install` 报找不到插件 | marketplace 名/插件名不对 | `claude plugin marketplace list` 确认名字是 `goal-graph` |
| 显式 HTTP 模式连不上 `127.0.0.1:7788` | **① `--root` 与 `--workspace` 相同或互相包含 → 服务根本没起来**（`错误：graphRoot 与 executionWorkspace 不得相同：<路径>`，exit 2）<br>② 端口被占或未显式 `--port`<br>③ 服务没起 | 两路径必须不同且不互相包含（见 §5）；显式 HTTP 模式建议改用默认零配置 stdio `goal-graph mcp` |
| 显式 HTTP 模式报 401 | `GOAL_GRAPH_MCP_TOKEN` 没注入或与凭据文件不一致 | 重新 `export GOAL_GRAPH_MCP_TOKEN=...` 或改用默认零配置 stdio |
| `serve init` / 自动 Web 服务报 `ENOENT ... mkdir '<XDG 路径>/goal-graph-service'` | `XDG_STATE_HOME` 指向的位置**不可写**（沙盒/只读挂载），服务状态目录由它派生 | 把 `XDG_STATE_HOME` 指向可写目录（或传 `--state-dir <可写绝对路径>` / `--no-web`） |
| **同一 XDG 目录连跑两次 `opencode run`，第二次不再连 MCP** | 探针在 OpenCode 侧实测：第一次连接成功，第二次同目录重跑未再发起连接（**确切原因未查明**，不对机制作断言） | 在跨宿主排障/验证时每轮使用**全新** `XDG_*` 目录 |
| 版本不匹配 | 插件 `1.0.0` 与 CLI 大版本不一致 | 升级 `goal-graph-cli` 到同版本 |

不想用插件而想手配零配置 stdio MCP 时：

```bash
claude mcp add --transport stdio goal-graph -- goal-graph mcp
```

## 5b. 子代理 MCP 工具裁剪：风险与缓解（g-662）

**风险**：外部宿主（Claude Code / Codex / OpenCode）的原生子代理是否被**真正剥离** `goal-graph` MCP 工具，
三座宿主在本轮**均未验证**（阻塞点统一为「本机无在线 LLM 上游」，见各宿主验证状态表）。若某个宿主实际不裁剪，
子代理会继承 MCP 工具面。**本文件不假设支持**，在该项实测通过前不得按「已剥离」设计工作流。

**缓解（与裁剪无关，纵深防御）**：
- **纸条永不自动执行**：hook / 轮询摘要只提示「请主管自主判断是否领用处理」，不自动调用任何工具；
- **主管自主决策**：领用与结单是显式工具调用，且摘要本身只是提示，不构成授权；
- **Human Gate 保留**：`graph_resolve_accept`、`graph_transition → delivered`、`graph_start_attempt`
  在**外部 MCP 面不可达**（不在外部 MCP 工具面内），即使子代理拿到工具也无法越过人工裁决；
- **写入前门禁**（g-668 现行口径）：只拦**真错误**——缺 `expected_root_fingerprint` ⇒ 400、
  指纹不符 ⇒ 409 `root_fingerprint_mismatch`、权威不可用 ⇒ 409 `request_authority_unavailable`。
  **无在线接收方不再拒写**：纸条照写落盘 `requests/todo/` 并补 `request.created`，
  由看板 UI 提示「纸条会存下来，但当前没有在线接收方——请到 TUI 里提醒主管提取」，
  而不让用户误以为已实时送达（如实字段：服务侧 `receiverBound` / 插件侧 `supervisorBound`）。

> 结论：**裁剪未验证不影响「纸条不会被自动执行、人工裁决不可被绕过」这两条**；它影响的是
> 「子代理能否读到/写纸条」这一体验与最小权限面。待任一台机器有在线凭据时按各宿主验证状态表复测。

## 显式主管模式

本插件同时提供 `goal-graph` 与 `goal-graph-supervisor` 两份技能。只有用户明确要求接管主管时才加载后者并调用 `graph_claim_supervisor`；平常查询不要抢占。
写模式新增 `graph_claim_supervisor` / `graph_handoff` / `graph_write_results` / `graph_refresh_results`，外部写模式共 44 个工具（11 只读 + 31 写工具 + 2 纸条工具；复用他人 Web 或 `--no-web` 为 42 个）。接管与交接记录外部 MCP 身份并更新 project.yaml / HANDOFF.md（旧交接归档），不会授予 human 权限。结果摘要只用零 LLM，禁止 `llm: true`。
常规执行与只读评审由宿主原生子代理承担并隔离工作树；轻量 patch/chore 可主管自做。完成后写 results.md 并停在 review，等人在浏览器看板裁决。详见 [主管技能](./skills/goal-graph-supervisor/SKILL.md)。
安装后确认两份技能均被发现；Codex / OpenCode 的技能自动发现仍按上文未验证边界处理，可手工加载正文，不把 MCP 握手成功当成主管 E2E 通过。
