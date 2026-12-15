# goal-graph for Codex

把本地 goal-graph 目标看板接入 Codex CLI。本目录提供 Codex 可识别的插件清单、**零配置 stdio MCP** 配置与外部宿主版技能正文。

> **零配置开箱即用**：装好 `goal-graph-cli` 与本插件后，在任意工作区启动 Codex 即可使用（无需手动跑 `goal-graph serve`、无需固定端口 `7788`、无需 `export GOAL_GRAPH_MCP_TOKEN`）。
> Codex 直接读取 `.claude-plugin/marketplace.json` / `plugin.json` 与 `.mcp.json`，自动在当前工作区拉起 `goal-graph mcp`（默认自启内嵌 Web 共享权威时 44 个读写工具，含 2 个纸条工具；复用他人 Web 或 `--no-web` 时为 42 个，并按工作区以 `127.0.0.1:0` 自动分配空闲端口起/复用本地 Web 看板，退出自动回收）。

## 打开已登录看板

安装后可说“打开看板”，使用内置 `goal-graph-open` 技能。在目标项目运行 `goal-graph open`，复用 MCP 自动启动的本地 Web 服务；显式 serve 实例用 `goal-graph open --state-dir <实例状态目录>` 或启动时加 `--open`。
命令本地签发独立 90 秒一次性链接并调起系统浏览器（WSL2/Windows、macOS、Linux）；浏览器换取 human:web HttpOnly Cookie 后立即 302 到无 token 的 `/`。新签发替换未消费链接；过期可重试。不读取或回显长期 MCP/Web 凭据，也不把链接放进对话。自定义根/状态目录见 `skills/goal-graph-open/SKILL.md`。

## 1. 前置

| 项 | 要求 | 检查 |
|---|---|---|
| Node.js | ≥ 22 | `node --version` |
| goal-graph CLI | `goal-graph-cli`（提供 `goal-graph mcp` 与 `goal-graph serve`） | `goal-graph version` |
| Codex CLI | ≥ 0.166（需 `plugin` / `plugin marketplace` / `mcp` 子命令） | `codex --version` |
| 看板数据 | 目标项目内已有 `.dsh-graph/`（或自定义核心资料目录；未初始化时 MCP 照常启动，查询返回 `E_NOT_INITIALIZED`） | 该项目内 `goal-graph status` |

## 2. 一条命令安装

```bash
codex plugin marketplace add <本目录路径> && codex plugin add goal-graph@goal-graph
```

`<本目录路径>` 换成 `plugins/codex` 的绝对路径。例：

```bash
codex plugin marketplace add /path/to/dsh-graph/plugins/codex
codex plugin add goal-graph@goal-graph
```

Codex 的 `plugin marketplace add` 接受**本地路径**。插件内置的 `.mcp.json` 采用原生 stdio 形态：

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

若不想安装插件而直接写入 `~/.codex/config.toml`，也可执行：

```bash
codex mcp add goal-graph -- goal-graph mcp
```

## 3. 传输方式与工具模式

- **默认零配置 stdio（`goal-graph mcp`）**：直连当前工作区，**无需 token 或固定端口**，自启内嵌 Web 共享权威时注册 **44 个工具**（11 只读 + 31 执行类写工具 + 2 个纸条工具，固定 actor `mcp:local-service`），并在后台自动按工作区以 `127.0.0.1:0` 分配空闲端口起/复用本地 Web 看板（多工作区零端口冲突）；复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 时无共享权威，保持 fail-closed 为 42 个工具且不注册纸条工具。
- **只读模式**：将 `args` 改为 `["mcp", "--read-only"]` 即切回只读面：共享权威成立时 **12 个只读工具**（11 + `graph_pending_requests`），无共享权威时 **11 个只读工具**；不需本地 Web 时可加 `--no-web`。
- **写模式只能由服务端参数决定**：客户端在请求中传入 `actor` / `owner` / `human` / `approval` / `allowWrite` / `writeMode` / `mode` 一律被拒。

## 4. 进阶：显式 HTTP `goal-graph serve` 模式

若你需要连接手动管理的长期前台 HTTP 服务（默认只读，按需 `--allow-write`），需先显式初始化并注入 token：

```bash
export DSH_BOARD="$HOME/.dsh-graph-boards/$(basename "$PWD")"
export DSH_WS="$PWD"
mkdir -p "$DSH_BOARD"

goal-graph serve init --root "$DSH_BOARD" --workspace "$DSH_WS" --port 7788
export GOAL_GRAPH_MCP_TOKEN="$(cat "${XDG_STATE_HOME:-$HOME/.local/state}/goal-graph-service/token")"
goal-graph serve --root "$DSH_BOARD" --workspace "$DSH_WS" --port 7788
# 需要写模式时由服务端显式加 --allow-write：
goal-graph serve --root "$DSH_BOARD" --workspace "$DSH_WS" --port 7788 --allow-write
```

> ⚠️ 显式 HTTP 模式下 Codex 必须使用 `bearer_token_env_var = "GOAL_GRAPH_MCP_TOKEN"`（`headers` 与 `env_http_headers` 在插件路径运行时均不发送认证头）。可用 `goal-graph-mcp codex --transport http --port 7788` 生成片段。

## 5. 最小验证

**5a. 确认插件与 stdio 条目已就绪**：

```bash
codex plugin list
codex mcp get goal-graph
```

预期 `codex mcp get goal-graph` 显示：

```
goal-graph
  enabled: true
  transport: stdio
  command: goal-graph
  args: mcp
```

**5b. 确认 `goal-graph mcp` 本身正常响应 stdio JSON-RPC**：

```bash
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | goal-graph mcp --no-web
```

预期：stdout 输出合法 JSON-RPC 响应；`--no-web` 含 **42 个工具**（加 `--read-only` 为 **11 个**）。默认不带 `--no-web` 且本进程自启内嵌 Web 时为 **44 个工具**（`--read-only` 为 **12 个**）。

**5c. 在 Codex 会话中实测**：在含看板的项目目录里让 Codex 调用一次 `graph_list_goals`（最轻只读工具），确认拿到真实返回。

## 6. 能做什么 / 做不到什么

与 Claude Code 版一致：零配置 stdio 自启内嵌 Web 共享权威 44 个读写工具（`--read-only` 为 12 个；复用他人 Web / `--no-web` 保持 fail-closed 为 42 / 11 个）；**显式 HTTP `goal-graph serve`
默认只读为 12 个**（11 + `graph_pending_requests`），`--allow-write` 为 44 个（详见下文三面表）；
`graph_resolve_accept` / `transition → delivered` / `graph_start_attempt`
**在任何模式下都不可达**，必须回 DSH 看板或本地 GUI 裁决。详见 `skills/goal-graph/SKILL.md`。

> **⚠️ 三个工具面不要混淆（g-662 实测）**：外部宿主经 MCP 接入有**两种**形态，另有 DSH 宿主内部面。
>
> | 工具面 | 入口 | 工具数 | 纸条工具 |
> |---|---|---|---|
> | ① 外部 **零配置 stdio** | `goal-graph mcp`（默认写 / `--read-only`） | **44**（11 只读 + 31 写 + 2 纸条）/ **12**（11 + 1）；复用他人 Web 或 `--no-web` 为 **42** / **11** | 自启同进程内嵌 Web（`started pid=<self>`）接入共享权威：`graph_pending_requests` + `graph_request_action`；复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 无共享权威 ⇒ **0 个**（fail-closed，调用返 `request_authority_unavailable`） |
> | ② 外部 **显式 HTTP serve**（g-660 共享权威） | `goal-graph serve` → `POST /mcp` | **12**（11 + 1）/ **44**（42 + 2，需 `--allow-write`） | 只读含 `graph_pending_requests`；`--allow-write` 另含 `graph_request_action` |
> | ③ DSH **宿主插件内部面** | `dsh-graph-host/index.js` | **57** | `graph_claim_request`、`graph_ack_request` |
>
> 证据：真实 `tools/list` 逐项比对：① 自启内嵌 Web `44` / `12`（复用他人 Web / `--no-web` `42` / `11`）；② HTTP `serve` 只读 `12`、`--allow-write` `44`；
> ③ 宿主 `57`。宿主 57 包含 `graph_claim_request`/`graph_ack_request`/`graph_start_review`/`graph_set_relation`/`graph_start_attempt`/`graph_resolve_accept` 等 DSH 内部工具。
>
> **两条容易搞错的地方**：
> - `graph_pending_requests` / `graph_request_action` **属于 ① 自启内嵌 Web 与 ② 显式 HTTP serve，不属于 ③（宿主独有）**——
>   它们在宿主 57 里实测 absent，在复用他人进程 Web 或 `--no-web` 的 stdio 里也 absent。
> - 本插件面向的是 ①（`goal-graph mcp`）：默认自启内嵌 Web 共享权威时**可领用/结单纸条**；复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 时**拿不到纸条工具**，需要纸条能力须切到 ② 的显式
>   HTTP `serve` 形态（见 §9d）。**不要把「57 个工具」写进本插件文档**——那是 DSH 内部面。

## 7. 卸载

```bash
codex plugin remove goal-graph@goal-graph
codex plugin marketplace remove goal-graph
```

如曾用过显式 `serve` 模式，服务侧清理（不动看板数据）：`goal-graph serve uninstall`。

## 8. 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| Codex 找不到 `goal-graph` 命令 | `goal-graph-cli` 未安装或不在 Codex 进程 `PATH` 中 | 执行 `npm install -g goal-graph-cli`，确认 `which goal-graph` 可见后重启 Codex |
| `E_NOT_INITIALIZED` | 当前工作区没有 `.dsh-graph/events.jsonl` | 在目标项目根启动 Codex，或用 `--graph-dir-name` 指定自定义目录名 |
| `E_UNKNOWN_COMMAND` | 工具未注册（开启了 `--read-only` / 显式只读 `serve`，或人工裁决保留项） | 需要写就去掉 `--read-only`（显式 HTTP 加 `--allow-write`）；裁决走 GUI |
| `E_FORBIDDEN` | 参数被拒（典型 `to=delivered` 或传入保留参数） | 迁到 `review`，交付由人裁决 |
| 显式 HTTP 模式连不上 `127.0.0.1:7788` | **① `--root` 与 `--workspace` 相同或互相包含 → 服务根本没起来**（`错误：graphRoot 与 executionWorkspace 不得相同：<路径>`，exit 2）<br>② 未显式 `--port` 或端口被占<br>③ 服务未启动 | 两路径必须不同且不互相包含（见 §4）；建议优先使用零配置 stdio 模式 |
| 显式 HTTP 模式报 401 | 误用 `headers`/`env_http_headers` 或未导出 `GOAL_GRAPH_MCP_TOKEN` | HTTP 模式改用 `bearer_token_env_var` 并导出变量；或改用默认零配置 stdio |
| `serve init` / 自动 Web 服务报 `ENOENT ... mkdir '<XDG 路径>/goal-graph-service'` | `XDG_STATE_HOME` 指向的位置**不可写**（沙盒/只读挂载），服务状态目录由它派生 | 把 `XDG_STATE_HOME` 指向可写目录（或传 `--state-dir <可写绝对路径>` / `--no-web`） |
| **同一 XDG 目录连跑两次 `opencode run`，第二次不再连 MCP** | 探针实测：第一次有 `server=goal-graph` 连接记录，第二次同目录重跑未再发起连接（**确切原因未查明**，不对机制作断言；该现象在 OpenCode 侧观测，Codex 侧未做同类对照） | 跨宿主验证时每轮用**全新** `XDG_*` 目录 |
| 版本不匹配 | 插件 `1.0.0` 与 CLI 版本差距过大 | 升级 `goal-graph-cli` |

## 9. 验证状态（哪些实测过、哪些没有）

> **口径**：只有**实际跑过并留下输出**的条目才算「✅ 已实测」；其余一律标「❌ 未验证」并写明原因，
> **不声称已通过**。本表与 OpenCode 版（`plugins/opencode/INSTALL.md` §8）同一口径，
> 并由 `core/tests/g633-host-plugins.test.ts` 的 ⑧b-codex 守卫逐条钉住。

### 9a. 已实测（`codex-cli 0.166.0`）

| 项 | 状态 | 证据（当时实跑的输出） |
|---|---|---|
| `codex plugin marketplace add <本目录>` 能接受本地路径 | ✅ 已实测 | 输出 `Added marketplace`，exit 0 |
| `codex plugin add goal-graph@goal-graph` 能装上并启用 | ✅ 已实测 | 输出 `installed, enabled`；`codex mcp get goal-graph` 显示 `transport: stdio`、`command: goal-graph`、`args: mcp` |
| Codex 插件路径运行时**真实拉起** `goal-graph mcp` 并完成 MCP 握手与工具列表发现 | ✅ 已实测（`codex app-server` 运行时探针） | 安装本目录插件后启动 `codex app-server` 并查询 `mcpServerStatus/list`：shim 日志捕获真实子进程启动（`args=mcp`），响应返回 `pluginId="goal-graph@goal-graph"`、`serverInfo={"name":"goal-graph-local","version":"1.0-draft.1"}` 及当时全部 38 个工具（新增四工具需随当前候选重验） |
| `codex mcp add goal-graph -- goal-graph mcp` 生成配置形状 | ✅ 已实测 | `config.toml` 写入 `[mcp_servers.goal-graph]` + `command = "goal-graph"` + `args = ["mcp"]`，与 `goal-graph-mcp codex` 默认产出逐字一致 |
| 进阶 HTTP 模式：`bearer_token_env_var` 运行时发 `Bearer <token>`、`env_http_headers` 不发头 | ✅ 已实测（受控探针） | 同一插件对比：`bearer_token_env_var` 实收 `Bearer <token>`；`env_http_headers` 实收 `undefined` |

### 9b. 未实测（如实标注，不要按「已通过」理解）

| 项 | 状态 | 原因 / 边界 |
|---|---|---|
| Codex **会话内**经模型走完 `tools/call` 的完整链路 | ❌ **未验证** | 本轮已实测到插件安装 + `codex app-server` 真实拉起 `goal-graph mcp` 并完成 `initialize`/`tools/list`；但**模型在会话里实际调用一次 `graph_*` 工具并拿到结果**这一步未在本机跑过（无在线 LLM 上游）。请在你的 Codex 会话中按 §5c 确认 |
| `skills/` 目录被 Codex 自动发现并加载 | ❌ **未验证** | 未做实测；Codex 侧技能目录规则未确认，请按你的 Codex 版本手工放置或核对 |
| `codex plugin remove` / `plugin marketplace remove`（§7 卸载命令） | ❌ **未验证** | 卸载命令按 CLI 帮助写成，未在本轮实跑 |
| Codex 侧「同一 XDG 目录连跑两次第二次不连 MCP」的同类对照 | ❌ **未验证** | 该现象在 **OpenCode 侧**实测到；Codex 侧**没有做**同类对照，故 §8 该行明确写了「Codex 侧未做」 |
| **子代理是否被真正剥离 `goal-graph` MCP 工具** | ❌ **未验证** | 卡在**无在线 LLM 上游**：`codex exec`（隔离 `CODEX_HOME`）真实调用返回 `ERROR codex_login::auth::manager: Failed to refresh token status=403 Forbidden`（`auth_mode=chatgpt`，`last_refresh=2026-11-01`，token 已过期/被撤销）。子代理裁剪是**模型驱动行为**，无上游即拿不到子代理工具清单或拒绝调用原话。**不得以读文档推断代替** |
| Codex 原生子代理（`/subagent` 或等价能力）在本版本的可用性与裁剪表现 | ❌ **未验证** | 同上，需真实会话；本轮只到 CLI 探测与认证失败 |

### 9c. hooks 脚本侧协议（**宿主无关**，`request-hook-poll` 真机实测）

> 这一节的结论**不依赖任何宿主 CLI**：直接对真起的隔离 `goal-graph serve` 跑脚本，
> 因此**可以**作为判据证据；「把脚本挂进某宿主的 hooks 配置后是否按宿主语义注入」仍属 §9b 未验证项。

实测环境：隔离 `serve`（`--root <ws>/.dsh-graph --workspace <exec> --state-dir <0700> --port 0 --host 127.0.0.1` → `http://127.0.0.1:44746`）。

| 路径 | 退出码 | stdout | stderr |
|---|---|---|---|
| **有待办（成功）** | `0` | `[goal-graph 待办纸条 1 条（已由权威进程校验）]` + 单行条目 + `请主管自主判断是否领用处理。` | **空** |
| 无待办 | `0` | **空** | 空 |
| 缺 `GOAL_GRAPH_MCP_TOKEN` | `16` | **空** | `缺少 GOAL_GRAPH_MCP_TOKEN（对应 serve 0600 凭据），中止轮询` |
| Bearer 无效 | `11` | **空** | `HTTP 401 未授权：GOAL_GRAPH_MCP_TOKEN 无效或与当前 serve 不匹配` |
| 服务不可达 | `13` | **空** | `连接权威服务失败（url=…, detail=fetch failed）` |
| root 不同源 | `12` | **空** | `HTTP 409 root 同源校验失败：本地 expected_root_fp=… 与 … 不一致` |
| 用法错误 | `2` | **空** | `用法错误：未知选项：--bogus` |

**结论**：stdout/stderr **严格分离**（7 条路径中错误一律不进 stdout），退出码**逐类可区分**且「无待办（0+空）」
与「出错（非零）」**可严格区分**，因此 hook 框架拿到非零退出码时不会把错误正文污染进模型上下文。

> **语义澄清**：摘要头注「已由权威进程校验」指**完整性/同源**（Bearer + `expected_root_fp` + 哈希），
> 纸条体本身仍为 `verified:false` —— **不代表来源已认证**，主管仍须自主判断。

### 9d. 无 hooks 兜底双阶段（§8.3）实测：阶段一 ✅ / 阶段二 UNVERIFIED

| 阶段 | 状态 | 证据 / 阻塞点 |
|---|---|---|
| 阶段一：~~写入前 409 门禁（无同源接收方时绝不落盘）~~ | **g-668 起已作废** | g-662 当时实测为 `HTTP 409 / reason=receiver_not_bound`、`todo/` 零落盘。**该行为已被负责人 2026-12-15 裁定移除**：纸条是持久化投递载体，没有接收方只是延迟送达（可到 TUI 提醒主管提取），故改为 **200 + 照写 + `receiverBound:false` 提示**。当前口径见 `docs/g657-board-request-notes-design.md` §5.2/§9.2 |
| 阶段二：落盘后 **60s 人工唤起提示** | ❌ **未验证** | **缺 UI，不是缺实测环境**：`dsh-graph-host/lib/client/` 下**没有任何纸条/requests 面板模块**（`grep 纸条\|pending_request` 零命中）；g-660 只交付 `POST/DELETE /api/dsh-graph/requests` **API**，g-661 明确「不改 `dsh-graph-host/**`」，设计 §13 四步拆分中也没有任何一步负责看板纸条面板。⇒ 该提示条尚未被任何目标交付，**无界面可验**；本插件文档不对其作「已支持」声明 |

> **对无 hooks 宿主的实际建议**：阶段一那个「绝不落盘」的门禁**已作废**（g-668）——现在纸条**照写**，无人查收时由看板 UI 提示需人工提醒主管提取，因此「纸条写进去就等于主管看到了」是错误预期；在阶段二 UI 落地前，
> 无 hooks 宿主请**主动**在回合结束后调用一次 `graph_pending_requests`，**不要期待**看板会自动提醒你有待办。
>
> ⚠️ **前提**：`goal-graph mcp` 默认自启同进程内嵌 Web 共享权威时**可直接用** `graph_pending_requests`（只读 12 / 写模式 44 个工具）；**复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 时该工具不存在**（fail-closed，42 / 11 个工具）——见 §6 的三面表。或切到显式 HTTP `serve` 形态（`goal-graph serve` 默认即含 `graph_pending_requests`，共 12 个工具；`--allow-write` 为 44 个）。
> 另一条路是配 hooks 跑 `request-hook-poll`，那条不依赖纸条工具。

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
