---
name: goal-graph-open
description: 打开已登录的目标看板。当用户说“打开看板”“浏览器查看目标”“open board”时使用；本地一次性认证，无需读取或回显长期凭据。
---

# 打开看板

在用户目标项目工作目录运行 `goal-graph open`。插件的 `goal-graph mcp` 已自动启动该项目的 Web 服务；未运行时先确认 MCP 连接，不要另起 DSH GUI 或访问 3080。

- 自定义目录：`goal-graph open --graph-dir-name board-a` 或 `--root <看板目录绝对路径>`。
- 自定义 MCP 状态根：同时传 `--root` 与 `--state-dir <状态根>`。
- 显式 serve：`goal-graph open --state-dir <实例状态目录>`；或在原 serve 启动命令加 `--open`（先 serve init）。

命令本地签发独立 90 秒一次性链接，自动调用 WSL2/Windows `cmd.exe /c start`、macOS `open` 或 Linux `xdg-open`。浏览器兑换 HttpOnly、SameSite=Strict human:web Cookie 后立即 302 到无 token 的 `/`。新签发替换未消费的旧链接。

只回复“已请求浏览器打开看板”。不要读取、回显或复制 token、web-login/token、一次性链接；不要把凭据写入对话、日志或 MCP 参数。MCP Bearer 不能代替人工浏览器登录/审批。失败时检查 CLI、MCP 服务和浏览器启动程序，重新运行命令；不要用打印凭据排障。
