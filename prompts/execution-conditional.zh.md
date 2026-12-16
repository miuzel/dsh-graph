<!-- dsh-graph:phrase:rework -->
- **返工**：`## 历史 handoff` 段里的前序失败**已被验证**，不得重蹈；其中列出的禁止项与上次失败的根因是本条约束的核心。
<!-- dsh-graph:phrase:integration -->
- **集成任务**：候选来源与合并策略见 brief 的 `task_type=merge` 声明；合入前先确认候选 commit 与基线锚点一致，冲突不得自行择一丢弃。
<!-- dsh-graph:phrase:contract -->
- **契约变更**：改的是对外契约（schema / 提示词资产 / 配置键 / 返回结构），必须同时确认兼容性——新增字段不得破坏旧读取方，删除或改义必须有迁移说明。
<!-- dsh-graph:phrase:concurrency -->
- **并发逻辑**：涉及并发/状态机时必须做并发专项验证（重复调用、竞态窗口、CAS 冲突），不能只靠串行路径通过。
<!-- dsh-graph:phrase:isolated -->
- **独立工作树**：本次在隔离 worktree 内执行（**工作位置由本条件决定，不由 profile 档位决定**）：先跑 `git worktree list` 核实本次 goal/attempt 的真实 worktree 路径与分支（**不要**假定路径），之后每条命令先 `cd <该绝对路径>` 或对 git 用 `git -C <绝对路径>`，读写的文件也用 worktree 内绝对路径；改动、测试、生成文件只落在该 worktree，完成后在 worktree 提交并等待 supervisor 复核。隔离边界见上方工作树说明；新建树可能缺 `node_modules` / `tmp/build-deps` / `dist`——需要构建或跑脚本前，**先**用项目自带入口把它们准备好（脚本会自动解析依赖位置），**不要**靠记忆逐个 export 环境变量，也**不要**跑任何包管理器安装。
<!-- dsh-graph:phrase:shared -->
- **共享工作区保护**：本次不是隔离执行（**工作位置由本条件决定，不由 profile 档位决定**），改动直接落在共享工作区——**不要**建 `.worktrees/` 隔离树，也**不要** `cd` 到别的 worktree 执行；**先**确认没有其他尝试正在改动同一批文件，写盘前核对绝对路径，**绝不**删除或回退不属于本次改动的文件。
<!-- dsh-graph:phrase:owner -->
- **负责人补充指令**：本次派发的「子代理补充提示词」段为额外要求，与本条同级生效。
