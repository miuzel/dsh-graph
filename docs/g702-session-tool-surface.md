# g-702：会话身份分层的工具可见面（v1.6.0-F）

目标：关闭/收敛主管与普通会话暴露的 `graph_*` 工具面，减少无关工具对模型上下文的占用，
同时**不引入宿主兼容问题**、**不改授权边界**、**不改变注册面**。

分层真源：[`core/tool-surface.ts`](../core/tool-surface.ts)（纯分类表 + 纯函数，宿主不另抄字面量）；
运行时接线：[`dsh-graph-host/index.js`](../dsh-graph-host/index.js) 的 `applySessionToolSurface()` 与
`agent/created` 监听器。

---

## 1. 能力探测（先探测，再实现）

### 1.1 宿主版本

| 环境 | `@deepseek-ai/dsh` | `dsh-tools` | 说明 |
|---|---|---|---|
| 本机全局安装 | `0.3.0-rc.4` | `0.3.0-rc.4` | 当前宿主；只读核对 API 形状 |
| 测试参考栈（`tmp/host-profiles/0.2.2-rc.5`） | `0.2.2-rc.5` | 同栈 | 真实宿主测试矩阵参考栈 |
| 测试栈（`tmp/host-profiles/0.2.3-alpha.3`） | `0.2.3-alpha.3` | 同栈 | 新 ToolRegistry 模型 |

### 1.2 结论：宿主支持按会话限制工具可见面（无需宿主改动）

1. **按会话裁剪 API 存在且形状一致**：`agent.ctx.tools.restrict({ allow?, deny? })`
   - `dsh-tools@0.3.0-rc.4` `lib/index.js:571`（类型 `lib/types/index.d.ts:123`）：
     `restrict(filter: ToolRestriction): () => void`（返回精确撤销限制的 disposer）。
   - `dsh-tools@0.2.2-rc.5` `lib/index.js:453`；`dsh-tools@0.2.3-alpha.3` `lib/index.js:568`。
   - 语义：限制**调用作用域（agent scope）继承到的工具**；限制层沿 scope 链求交；本 scope 自有注册
     不受影响；`allow`/`deny` 均可，空过滤与保留名 `run_code` 抛错。
   - 兼容差异：`0.2.2-rc.5` 对 `deny` 名单也校验 restrictable names（未知名抛
     `unknown global tool`），`0.3.0-rc.4` 允许 `deny` 先于注册点名。本实现仍按旧口径对候选做
     `tools.get(name)` / `tools.get(name, agent)` 双确认（与既有模块裁剪同一保护）。
   - **模块裁剪与角色层独立（g-723 返工）**：模块监听器对「已被身份层自身 deny」的候选改按
     全局存在性判定（不再被身份层先造成的 agent 视图隐藏污染），模块 deny 成为独立限制层，
     跨 claim/升级持续生效；claim 后不得重新露出被模块禁用的工具。
2. **会话身份可取得**：
   - `agent/created` 事件由 `AgentRegistry.announce()` 以串行监听发出，载荷为 `{ agent, source }`
     （`0.3.0-rc.4` `dsh-agent/lib/index.js:758`；0.2.x 同形状，既有 g-480/g-661 已依赖）。
   - `agent.session.id` 为会话 id；`agent.session.header.cwd` 为会话 workspace；
     `agent.session.header.parentSession`（或 `agent.meta.parentSessionId`）标记子代理。
   - 主管身份真源仍是 `project.yaml` 的 `supervisor.session`（`readSupervisorSession(root)`），
     与主管守则注入 section 同源；worktree 会话经 `resolveCanonicalRoot` 归一到主树看板，
     因此 worktree 里的主管会话同样被识别。
3. **动态身份切换可用**：
   - 宿主在每个模型步重新组装工具表（`dsh-agent-loop` 的 `ToolStep.capture(tools, ...)` 后
     `systemPrompt.assemble({ ..., toolStep })`），`tools.restrict()` 的限制层是动态的
     （`layers.effect` + `tools/change`），disposer 可即时撤销。
   - 因此普通会话调用 `graph_claim_supervisor` 成功后，插件在同一调用内撤销旧的普通层限制、
     追加主管层限制；下一次模型步即可见主管工具面，**无需重启/重新开会话**。

### 1.3 实测输出（真实 0.2.2-rc.5 栈，`makeRealHost` 夹具）

脚本（`tmp/` 一次性探针，不入库；等价断言在 `core/tests/g702-tool-surface-real-host.test.ts`）：

```
normal: graph_visible=12 has_help=true has_claim=true has_create_goal=true has_start_attempt=false has_rebuild=false has_clean_worktree=false
supervisor: graph_visible=57 has_help=true has_claim=true has_create_goal=true has_start_attempt=true has_rebuild=false has_clean_worktree=false
claim-before: graph_visible=12 has_help=true has_claim=true has_create_goal=true has_start_attempt=false has_rebuild=false has_clean_worktree=false
claim-result: supervisor_session=sess-claimant project_yaml_supervisor=sess-claimant
claim-after: graph_visible=57 has_help=true has_claim=true has_create_goal=true has_start_attempt=true has_rebuild=false has_clean_worktree=false
```

同一套真实宿主测试在 `0.2.2-rc.5` 与 `0.2.3-alpha.3` 两个 profile 上均通过（5/5）。

---

## 2. 身份分层口径（唯一真源 `core/tool-surface.ts`）

| 身份 | 可见 `graph_*` 工具 | 数量 |
|---|---|---|
| 普通会话（非主管、非子代理） | 帮助 / 只读查询 / 只读看板 / 显式接管 / backlog 创建 | 12 |
| 项目主管（`supervisor.session === session.id`） | 普通层 + 日常项目管理 / 派发 / 评审 / 验收 / 记忆 / 协同交接 / 状态 + 维护通道开关 | 57 |
| 低频维护类（普通与主管默认隐藏；主管显式开启维护通道后临时可见） | 修复 / 特殊解绑 / 配置 / 历史管理 | 7 |

- **普通层（12）**：`graph_help`、`graph_get_settings`、`graph_board`、`graph_query_goal`、
  `graph_create_goal`（仅不指定 version 的 backlog 创建；带 version 仍须当前主管）、
  `graph_decision_center`、`graph_list_shared_cards`、`graph_list_subagents`、`graph_list_worktrees`、
  `graph_memory_recall`、`graph_validate`、`graph_claim_supervisor`。
- **主管日常层（45，与普通层合计 57）**：目标与判据（set_criteria/scope/transition/move/
  rename/type/tags/budget/relation/amend/description/directive/comment/archive/postpone）、
  卡片与附件（add/fill/review/delete/convert×2/attach/detach/store/delete/bind_collect）、
  派发执行评审验收（start_attempt/message_subagent/start_review/resolve_accept/
  batch_manage/record_attempt_handoff/write_results/refresh_results/care_outcome）、记忆写（add/replace/remove）、
  协同交接（handoff/claim_request/ack_request）、状态（report_status/report_supervisor_status）、
  维护通道开关（g-729 新增 `graph_maintenance_mode`，仅当前主管会话可调用；见 §3.6）。
- **维护类（7）**：`graph_rebuild`、`graph_clean_worktree`、`graph_unbind_goal_child`、
  `graph_abandon_attempt`、`graph_update_settings`、`graph_delete_goal`、`graph_unarchive_goal`。

分类表与真实注册面**精确相等**（64 个工具、三层全覆盖、不重叠、无残留；g-700 新增只读 `graph_decision_center` 归普通层，g-701 新增 `graph_batch_manage` 归主管日常层，g-729 新增 `graph_maintenance_mode` 归主管日常层，g-762 新增只读 `graph_board`/`graph_query_goal` 并放行普通层 backlog 创建 `graph_create_goal`），由
`g702-tool-surface.test.ts` 从 `dsh-graph-host/index.js` 的注册真源校验；新增工具未归类即判红。

---

## 3. 裁剪机制

1. `core/tool-surface.ts` 给出 `sessionDeniedTools(tier)`（普通层隐藏 = 日常 + 维护；主管层隐藏 =
   维护）。只列 `graph_*` 工具名，**绝不下 `allow`**（避免裁掉宿主自带工具如 read/write/bash）。
2. `apply()` 内 `applySessionToolSurface(agent, opts)`：
   - 能力探测复用 `moduleTrimSupported`（`ctx.on` + `ctx.tools.restrict` 同时存在）；
   - 跳过子代理（既有角色 allow + 纸条 deny 负责子代理工具面）；
   - workspace 口径唯一：`agent.session.header.cwd`（无 cwd 不裁剪、不猜 workspace，与模块裁剪同源）；
   - `readSupervisorSession(root) === agent.session.id` ⇒ `supervisor`，否则 `normal`；
   - 对候选名做 `tools.get(name)` 全局视图 + `tools.get(name, agent)` 作用域视图双确认，再
     `agent.ctx.tools.restrict({ deny })`；disposer 挂到 `agent.ctx.effect` 随会话销毁。
3. `agent/created` 监听器（在模块裁剪监听器之前注册，互不覆盖；限制层求交）为每个新会话应用一次。
   模块监听器的 `scoped` 对身份层已 deny 的名字（状态来自 `sessionSurfaceStates`）只校验全局
   存在性，使模块开关的 deny 独立于角色层并完整包含全部禁用工具；claim 撤销/重算身份层时不
   撤销模块层，关闭的模块工具不会重新露出。
4. `graph_claim_supervisor` 成功后调用 `applySessionToolSurface(ex.agent, { root, supervisor: true })`：
   撤销旧普通层限制并追加主管层限制（同层同 root 幂等，不重复叠加）。
5. **注册面无条件**：64 个 `graph_*` 工具照常全部注册（与 g-480 模块裁剪叠加时同理）。
6. **维护通道（g-729）**：默认 deny = 7 个 `MAINTENANCE_TOOLS`（普通/主管均隐藏）。
   - 当前主管调用 `graph_maintenance_mode { action: "enable" | "disable", reason? }`：enable 撤销维护
     deny 并让本会话临时可见 7 个维护工具（64 全可见）；disable 恢复隐藏（57）；重复调用幂等。
   - 工具自身属主管日常层且受主管写守卫；普通会话不可见、子代理默认 deny（含本开关与 7 个维护
     工具，`executor standard` 亦如此，不改 g-473 的 `toolFilterForRole` 语义）；旧主管/子代理/
     普通会话直接调用被写守卫拒绝且零副作用。
   - 维护态是每会话内存态：`agent/ctx.effect` 在会话销毁时撤销限制；新主管 claim 或 `agent/created`
     触发身份重算时，旧主管的维护可见面被真正撤去（`revokeStaleMaintenance`）。
   - 主管纪律提示新增第 12 条（仅在当前主管会话渲染），说明何时可开启、结束后立即撤去。

---

## 4. 权限边界（隐藏写工具必须同时是授权边界）

身份分层只改变**模型可见面 / `tools.get(name, agent)` 解析**；被隐藏的写工具即使被直接调用，
也必须通过**当前主管会话**的授权校验（g-702 返工伤口修复：此前 `graph_batch_manage(accept)` /
`graph_resolve_accept` 只做了 reviewer 身份检查，旧主管/普通会话可直接批量验收）。

- 写工具分类的**单一真源**在 `core/tool-surface.ts`：
  - 普通层 12 个（帮助 / 只读 / 只读看板 / 显式接管 / backlog 创建）与只读隐藏工具 `graph_delta` 不进入写守卫；
    其中 `graph_create_goal` 仅在指定 version 时要求当前主管会话（普通会话只可建 backlog）。
  - 既有显式授权工具（`graph_claim_request` / `graph_ack_request` / `graph_care_outcome` /
    `graph_attach_shared_card` / `graph_detach_shared_card` / `graph_unbind_goal_child` /
    `graph_abandon_attempt`）保持各自既有校验与错误形状/owner 语义，不重复拦截；
  - 其余隐藏写工具（`SUPERVISOR_WRITE_TOOLS`，45 个，含 `graph_maintenance_mode`）在 host 统一 `execute` 入口核验
    `agent.session.id === readSupervisorSession(root)`，不匹配（含旧主管与普通会话）一律拒绝且
    **零副作用**（不写事件 / 不改 goal.md / 不写 batch.authorized / 不 delivered）。
- **子代理不被误伤**：`CHILD_ACCESSIBLE_WRITE_TOOLS`（executor: `graph_report_status` /
  `graph_transition`；collector: `graph_fill_card` / `graph_store_attachment`；summarizer:
  `graph_refresh_results`）对有 `parentSession` 的子代理免主管守卫（仍走各自 handler/core 校验）；
  其余写工具（尤其 accept 类）子代理照常被拒。
- **reviewer 既有错误形状保持**：`graph_resolve_accept`（含 force/fast_track）、
  `graph_batch_manage(accept)`、`graph_transition(to=delivered)` 由既有
  `assertNotReviewerIdentity` 继续拒绝并抛既有错误（仍零副作用）。
- **真实宿主实测（判据 5）**：旧主管 A（B claim 后仍可见主管面但不再是当前主管）、普通 C 直接
  `tool.execute` 调 `graph_batch_manage(accept)` / `graph_resolve_accept` 均被拒且零副作用；
  当前主管 B 成功；`graph_claim_request` 仍返回既有 `unauthorized_consumer`、`graph_care_outcome`
  仍返回既有 `wrong_identity`。
- 工具面是**上下文收敛**手段，授权边界由当前主管会话校验承担；不新增元守卫、不改变人工裁决或
  判据门禁。

---

## 5. 降级与已知限制

- **宿主不支持**（无 `ctx.on` 或无 `tools.restrict`，含旧宿主/精简夹具）：整块不注册监听、不抛错，
  全部工具照常可见（与改造前一致）；主管写授权守卫不依赖 `tools.restrict`，仍在执行入口生效。
- **无 cwd 的会话**：不裁剪（无法确定 workspace；不兜底 `sandboxPolicy`/`process.cwd()`，保证与
  提示词 section 的 workspace 口径同源）。
- **project.yaml 缺失/损坏/未登记 supervisor**：`readSupervisorSession` 返回 `null` ⇒ 按普通会话
  处理（fail-closed 隐藏管理面；普通会话仍可调用 `graph_claim_supervisor` 完成接管）。
- **旧主管被新主管取代**：新会话 claim 只升级自身工具面；原主管既有日常工具面限制不会在同一进程内
  自动降级（**日常可见面**仍是主管层，这是已文档化限制）；但维护通道可见面会在 claim/`agent/created`
  重算时被 `revokeStaleMaintenance` 真正撤去。所有主管写工具在执行入口按当前 `supervisor.session`
  强校验，旧主管无法实际验收/改判据/写配置——拒绝且零副作用。重新开会话或插件重载后按当前登记计算。
- **插件运行时重载**：限制在 `agent/created` 与 claim 时应用；重载后既有存活会话不重新计算，直到
  会话重建或再次 claim。
- **子代理**：不参与身份分层裁剪；工具面由既有角色 allow 过滤 + 子代理基线 deny（2 个纸条消费
  工具 + 维护通道开关 + 7 个维护工具）决定，因此任何子代理默认看不到维护面与开关。写授权侧只对
  角色契约内写工具（见 §4）免主管守卫，其余隐藏写工具仍被拒。
- **只裁本插件工具**：不触碰宿主工具与其他插件的工具；宿主是否进一步在 `execute` 侧限制被裁剪工具
  不在本目标范围（本目标只依赖既有 `tools.restrict` 语义）。
- **多会话共享同一 session id**：身份判定只看 `session.id` 与 `supervisor.session` 相等；不额外
  校验 live registry（与既有主管守则/身份校验同口径；授权侧仍复核 live 主管身份）。

---

## 6. 测试

- `core/tests/g702-tool-surface.test.ts`（shakedown）：分类表与注册真源精确相等；严格宿主 mock 下
  普通/主管/子代理/无 cwd/能力缺失降级/claim 升级/注册面不变；写工具分类单一真源、旧主管/普通
  会话/子代理直接调用隐藏写工具拒绝且零副作用、executor 子代理不被误伤、reviewer 既有错误形状保持。
- `core/tests/g729-maintenance-channel.test.ts`（shakedown）：维护通道分类、默认暴露（12/57）、
  主管 enable/disable（64↔57）与幂等、非主管/子代理/旧主管拒绝零副作用、claim 后旧主管维护面
  撤去、会话销毁 effect 清理、提示词仅主管注入。
- `core/tests/g702-tool-surface-real-host.test.ts`（integration）：真实 `0.2.2-rc.5` 宿主栈上的
  判据 2/3/4/5/7 端到端（`0.2.3-alpha.3` 同套件实测通过）；返回工新增真实宿主复现场景：
  初始主管 A → B claim → A/普通 C 直接调用批量验收与裁决被拒且零副作用、当前主管 B 成功；
  g-729 维护通道真实宿主 enable/disable 动态显隐与普通会话拒绝零副作用。
- 既有 `g480-modules.test.ts` / `g501-shared-card-lifecycle.test.ts`：夹具把模块裁剪测试会话登记为
  主管，模块裁剪断言与注册计数（64）保持有效；身份分层由本专项测试覆盖。
