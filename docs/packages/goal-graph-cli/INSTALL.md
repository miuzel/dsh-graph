# goal-graph-cli 安装指南

goal-graph 命令行：`info` / `status` / `goal list|show` / `version` / `sync` / `claim` / `submit` / `open` / `serve` / `mcp`
（另有 `root-fingerprint` / `request-hook-poll` 两个给宿主 hook 用的子命令，`goal-graph help` 可看全量）。

### 工具面（三种形态，数量不同，别混用）

| 形态 | 启动方式 | 只读工具 | 默认（写模式）工具 |
|---|---|---|---|
| ① 零配置 stdio | `goal-graph mcp` | `--read-only` ⇒ **12**（自启内嵌 Web 共享权威；复用他人 Web / `--no-web` 为 **11**） | **44**（11 只读 + 31 写 + 2 纸条；复用他人 Web / `--no-web` 为 **42**） |
| ② 显式 HTTP 服务 | `goal-graph serve` | **12**（只读为默认） | `--allow-write` ⇒ **44** |

> ③ DSH 插件宿主内部的工具面是 **57**，那是 `dsh-graph` 插件的事，**不在本包范围**。
> ① 在默认自启**同进程**内嵌 Web（`started pid=<self>`）时与其共享内存权威，纸条工具（`graph_pending_requests` / `graph_request_action`）可用；
> 复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 时无共享权威，保持 fail-closed（不注册纸条工具，仅 42 / 11 工具）。

**自包含**：本包把所需的全部 core 运行时与提示词资产都打进了 tarball，**不依赖** `dsh-graph` 插件本体
或其他包。只装它就能直接操作看板，或为 Claude Code / Codex / OpenCode 提供零配置 stdio MCP（`goal-graph mcp`）。

## 1. 前置要求

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | ≥ 22 | `node -v` 自查 |
| 一个目标看板工作区 | `.dsh-graph/` 目录（或自定义目录名） | 命令默认从 cwd 向上查找；也可用 `--root` / `--graph-dir-name` 指定 |
| DeepSeek Harness | **不需要** | 本包独立运行，不依赖 DSH |

## 2. 安装

### 全局安装

```bash
npm install -g goal-graph-cli
goal-graph version
```

### 项目本地安装

```bash
npm install --save-dev --save-exact goal-graph-cli
npx goal-graph version          # 或 ./node_modules/.bin/goal-graph version
```

## 3. 最小验证步骤

在**含 `.dsh-graph/` 的项目根**执行：

```bash
# ① 版本（期望：goal-graph <版本> (node v…)，版本号与本包 package.json 一致）
goal-graph version

# ② 环境自检（期望：initialized: yes 与若干「可读」行）
goal-graph info

# ③ 看板只读状态（期望：JSON，含目标数/事件数）
goal-graph status --json

# ④ 零配置 stdio MCP 自检（--no-web 时 42 个工具；默认自启内嵌 Web 共享权威为 44 个；加 --read-only 为 12/11 个）
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | goal-graph mcp --no-web
```

实测输出（v1.3.0-alpha，节选）：

```
goal-graph 1.3.0-alpha (node v26.7.0)
node:            v26.7.0
graph root:      /path/to/project/.dsh-graph
workspace:       /path/to/project（mode=main-tree）
initialized:     yes
```

> 默认命令（`info` / `status` / `goal list` / `goal show` / `version`）**全部只读**：
> 不创建 `.dsh-graph`、不写事件、不建目录。会写文件的只有 `sync` / `claim` / `submit`。

## 4. 卸载

```bash
npm uninstall -g goal-graph-cli     # 全局
npm uninstall goal-graph-cli        # 项目本地
```

CLI 本身**不在看板里留任何状态**；卸载不会删除 `.dsh-graph/`。

## 5. 常见故障排查

### 5.1 版本不匹配

本包只要求 Node ≥ 22，**不要求 DSH**。若 `goal-graph version` 报语法错误或
`ERR_UNKNOWN_FILE_EXTENSION`，通常是 Node 过旧：

```bash
node -v                            # 必须 ≥ v22
node -p "require('goal-graph-cli/package.json').engines"
```

若你同时装了 DSH 插件本体（`dsh-graph`），两者版本号应一致（同一版本号，用
`node -p "require('goal-graph-cli/package.json').version"` 与插件处同样的查询核对），
以便命令语义与看板格式对齐。

### 5.2 端口占用

只有 `goal-graph serve` 子命令会监听端口（底层即 `goal-graph-service` 的能力）。
启动报「端口不可用（EADDRINUSE）」时：

```bash
ss -ltnp | grep <端口号>            # Linux
lsof -i :<端口号>                   # macOS
```

CLI **不会**抢占已占用端口、也不会静默回退到别的端口——必须显式换 `--port`。

### 5.3 token 缺失

`info` / `status` / `goal` / `sync` / `claim` / `submit` **都不需要 token**。
仅 `serve`（MCP endpoint）需要：token 由 `goal-graph serve init` 生成到 0600 凭据文件。
详见 `goal-graph-service` 的安装指南。

### 5.4 权限问题

- 全局安装 EACCES：改用用户级前缀
  ```bash
  npm config set prefix ~/.npm-global
  export PATH="$HOME/.npm-global/bin:$PATH"
  npm install -g goal-graph-cli
  ```
- `serve init` 报「私有状态目录权限过宽（755），要求 0700」：
  ```bash
  chmod 700 <state-dir>
  ```
  这是刻意的安全校验（凭据文件必须 0600、其目录必须 0700），不是可以绕过的噪音。

### 5.5 「非 goal-graph 工作区」

```
goal-graph: 当前目录 /tmp 及其所有祖先目录都没有 .dsh-graph（非 goal-graph 工作区）
```

在项目根运行，或显式指定：`goal-graph info --root /path/to/.dsh-graph`。
CLI **不会**回落到用户全局配置去猜看板位置。
