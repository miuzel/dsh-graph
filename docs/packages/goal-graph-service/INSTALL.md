# goal-graph-service 安装指南

goal-graph 本地服务模块：提供零配置 stdio MCP（`goal-graph mcp`，按工作区以 `127.0.0.1:0` 自动起/复用本地 Web 看板；默认自启内嵌 Web 共享权威时 44 工具、`--read-only` 12 工具；复用他人 Web 或 `--no-web` 时无共享权威，保持 42 / 11 工具）与显式 HTTP 服务（`goal-graph serve`，同一进程提供 Web App `/`、Web API `/api/…` 与 localhost MCP `POST /mcp`，默认只读 12 工具、按需 `--allow-write` 44 工具）。

### 工具面（三种形态，数量不同，别混用）

| 形态 | 启动方式 | 只读工具 | 默认（写模式）工具 |
|---|---|---|---|
| ① 零配置 stdio | `goal-graph mcp` | `--read-only` ⇒ **12**（自启内嵌 Web 共享权威；复用他人 Web / `--no-web` 为 **11**） | **44**（11 只读 + 31 写 + 2 纸条；复用他人 Web / `--no-web` 为 **42**） |
| ② 显式 HTTP 服务 | `goal-graph serve` | **12**（只读为默认） | `--allow-write` ⇒ **44** |

> ③ DSH 插件宿主内部的工具面是 **57**，属 `dsh-graph` 插件，**不在本包范围**。
> ① 在默认自启同进程内嵌 Web（`started pid=<self>`）时与 `serve` 一样具备共享权威，纸条工具（`graph_pending_requests` / `graph_request_action`）可用；
> 复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 时无共享权威，保持 fail-closed（不注册纸条工具，仅 42 / 11 工具）。

### 本包自带 Web 看板的静态资源

`lib/client.js`、`lib/client.css`、`lib/standalone.js` 与 `diagrams/` 全部打进 tarball。
装好后 `serve` 的根页面 `/` 会引用它们；若 `/lib/standalone.js` 返回 404，页面会永远停在登录页。

**自包含**：所需的 core 运行时与提示词资产都在 tarball 内，不依赖其他包。

## 1. 前置要求

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | ≥ 22 | `node -v` 自查 |
| DeepSeek Harness | 见 `engines.dsh` | 与 peer 逐字一致；精确区间只在真源维护 |
| 一个已初始化的看板 | `.dsh-graph/` 含 `events.jsonl` | 服务**不会**自动 init/claim 看板 |
| 回环地址 | 仅 `127.0.0.1` | 拒绝 `0.0.0.0` / `::` / LAN / 主机名 |

## 2. 安装

```bash
npm install -g goal-graph-service        # 全局
npm install --save-exact goal-graph-service   # 项目本地
```

> 本包**不自带可执行入口**（`bin`）：驱动方式有两条——装 `goal-graph-cli` 后用
> `goal-graph serve …`，或直接在 Node 里 import `goal-graph-service` 的 `runServeCommand`。
> 若你只想要命令行入口，请装 `goal-graph-cli`（它已内含本服务）。

## 3. 最小验证步骤

```bash
# ① 首次初始化：生成 ≥256 bit token（0600 凭据）+ 运行配置
#
# ⚠️ --root 与 --workspace 必须**互不包含**：服务会拒绝「图根位于执行工作区内」或反之的配置
#    （安全语义：看板数据不得混在被扫描的工作树里）。所以看板目录要放在工作区**之外**，
#    例如 ~/.dsh-graph-boards/myproject —— 不要写成 <project>/.dsh-graph 配 <project>。
mkdir -p ~/.goal-graph-service && chmod 700 ~/.goal-graph-service
goal-graph serve init \
  --root ~/.dsh-graph-boards/myproject \
  --workspace /path/to/project \
  --state-dir ~/.goal-graph-service \
  --port 7801
# 期望：{ "ok": true, "tokenCreated": true, "graphInitialized": true, ... }

# ② 状态（只读）
goal-graph serve status --state-dir ~/.goal-graph-service
# 期望：{ "ok": true, "initialized": true, "tokenPresent": true, ... }

# ③ 启动后做一次真实 MCP 往返
goal-graph serve --root ~/.dsh-graph-boards/myproject --workspace /path/to/project \
  --state-dir ~/.goal-graph-service --port 7801 &
curl -s -X POST http://127.0.0.1:7801/mcp \
  -H "Authorization: Bearer $(cat ~/.goal-graph-service/token)" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
```

实测输出（v1.3.0-alpha）：

```
启动横幅：goal-graph 本地只读服务已启动：http://127.0.0.1:7801
MCP initialize → {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18",
  "serverInfo":{"name":"goal-graph-local","version":"<版本>"} ...}}
tools/list → 12 个只读工具（graph_board、graph_list_goals、graph_query_goal … + 纸条取件工具）
serve --allow-write 时 tools/list → 44 个工具
无 token / 错 token → HTTP 401
```

## 4. 卸载

```bash
goal-graph serve uninstall --state-dir ~/.goal-graph-service   # 只删本服务自有凭据与运行配置
npm uninstall -g goal-graph-service
```

`serve uninstall` **只删服务自有的运行配置与凭据**，看板数据（`.dsh-graph/`）一字不动。

## 5. 常见故障排查

### 5.1 版本不匹配

```bash
node -p "require('goal-graph-service/package.json').engines"
```

要求 DSH 满足 `engines.dsh`（与 peer 逐字一致；精确区间只在真源维护）。超出上限（下一个未适配的宿主版本线，含其预发布）本包未经适配。
说明：`engines.dsh` 的下限采用预发布闭区间语义（包含 `0.3.0-alpha.*` / `0.3.0-rc.*` 预发布）；1.8.1 起当前 DSH `0.3.0-rc.4` / `0.3.0-rc.5` 与 `0.4.0-alpha.*` 可直接安装，无需 `allow-version`。参考栈 `0.3.0-rc.4` 即声明区间内的预发布实测形态。声明不等于逐版验证，未逐版实测的版本均 **UNVERIFIED**。

### 5.2 端口占用

```
错误：端口不可用（7801）：EADDRINUSE —— 不抢占已占用端口，也不回退到其他端口
```

```bash
ss -ltnp | grep 7801        # Linux
lsof -i :7801               # macOS
```

改用 `--port <其他端口>`。服务刻意**不回退**——静默换端口会让 MCP 配置里的 endpoint 失配。

### 5.3 token 缺失 / 401

- `serve status` 显示 `"tokenPresent": false` ⇒ 尚未 `serve init`，或凭据文件被删。
  重新执行 `serve init`（会生成新 token）。
- MCP 请求 401：`Authorization: Bearer <token>` 缺失、为空、错误、已轮换或已撤销**一律 401**，
  且响应**不区分**原因、不回显 token。
- token **不接受**作为参数 / URL（`?token=`）/ 请求体字段——只能走 Authorization 头。

### 5.4 权限问题

```
错误：私有状态目录权限过宽（755），要求 0700：/path/to/state
```

```bash
chmod 700 <state-dir>
```

凭据目录必须 0700、token 文件必须 0600；权限无法收紧时服务**拒绝启动**（不是警告）。

### 5.5 `graphInitialized: false`

指到了没有 `events.jsonl` 的目录。`--root` 要指向**已初始化的看板目录**
（例如 `.dsh-graph` 或独立的看板目录），`--workspace` 是另一个**独立**的执行目录，两者必须显式分离。
