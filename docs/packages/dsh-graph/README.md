# dsh-graph

把工作组织成**目标看板**的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件：
基于图的目标管理 + 二维泳道看板。这是**插件本体**——装它就有 `graph_*` 工具、侧边栏看板与
本地 Web 看板，不需要先装 CLI / 服务 / 技能 / MCP。

体系里另外四个包是**可选的外围入口**，同一份看板数据、互不依赖：

| 包 | 用途 |
|---|---|
| `goal-graph-cli` | 跨宿主命令行：`info` / `status` / `goal` / `version` / `sync` / `claim` / `submit` / `serve` / `mcp` |
| `goal-graph-service` | 本地只读服务：Web 看板 + Web API + localhost MCP（默认只绑 `127.0.0.1`） |
| `goal-graph-skills` | Agent 技能包：`dsh-graph`（看板用法）与 `dsh-graph-supervisor`（主管指南） |
| `goal-graph-mcp` | 把看板 MCP endpoint 接进 Claude Code / Codex / OpenCode |

## 安装

```bash
dsh plugin --profile <profile-name> add dsh-graph
```

推荐走 DSH 官方插件安装器（plugin-manager），该路径已验证。需要 Node.js ≥ 22；宿主兼容范围（一个
区间，不是单个下限版本）以包内 `package.json` 的 `engines.dsh` 为真源。

## 完整文档

- **安装、验证与排障**：包内 **INSTALL.md**（与本 README 同目录）
- **完整使用文档**（看板用法、侧边栏、数据目录、宿主兼容矩阵）：
  <https://github.com/miuzel/dsh-graph/blob/main/dsh-graph-host/README.md>
- **每个版本改了什么**：<https://github.com/miuzel/dsh-graph/blob/main/CHANGELOG.md>
- **各平台门禁实测记录**：<https://github.com/miuzel/dsh-graph/blob/main/docs/platform-gate.md>
- **设计哲学**（为什么这样组织开发）：
  <https://github.com/miuzel/dsh-graph/blob/main/docs/design-philosophy.zh.md>

本 README 刻意只回答「这是什么 / 怎么装 / 去哪看」：版本叙述与平台状态不写在这里，
它们分别以 `CHANGELOG.md` 与 `docs/platform-gate.md` 为单一真源。

MIT License · <https://github.com/miuzel/dsh-graph>
