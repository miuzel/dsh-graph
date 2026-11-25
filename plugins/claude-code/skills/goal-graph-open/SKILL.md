---
name: goal-graph-open
description: 打开已登录的目标看板。当用户说“打开看板”“浏览器查看目标”“open board”时使用；本地一次性认证，无需读取或回显长期凭据。
---

# 打开看板

1. 在用户目标项目的工作目录运行 `goal-graph open`。插件的 `goal-graph mcp` 会自动启动该项目的本地 Web 服务；若服务尚未运行，先确认 MCP 已连接。不要另起 DSH GUI，也不要访问 3080。
2. 自定义看板目录可用 `goal-graph open --graph-dir-name board-a`，或 `--root <看板目录绝对路径>`；自定义 MCP 状态根须同时传 `--root` 和 `--state-dir <状态根>`。
3. 显式 `serve` 实例使用 `goal-graph open --state-dir <该实例状态目录>`；也可在原 `goal-graph serve --root <看板绝对路径> --workspace <独立执行目录> --state-dir <实例状态目录>` 启动命令后加 `--open`（需先 `serve init`）。
4. 命令在本地生成独立 90 秒一次性链接并调起 WSL2/Windows `cmd.exe /c start`、macOS `open` 或 Linux `xdg-open`。浏览器兑换 HttpOnly、SameSite=Strict 的 human:web Cookie，立即 302 到不含 token 的 `/`。新签发会替换未消费的旧链接。
5. 只回复“已请求浏览器打开看板”。不要读取、复制、打印 `token`、`web-login/token` 或一次性链接，不把凭据写入对话/日志/MCP 参数。MCP Bearer 不具备人工审批权限，不能代替浏览器登录。
6. 若失败，检查 CLI、服务和系统浏览器启动程序，并让用户重试；不要打印凭据来排障。首次打开失败/链接过期时重新运行命令。
