# g-667：用纸条把快捷交互接回看板 UI（设计 + 实现口径）

> 上位设计见 `docs/g657-board-request-notes-design.md`（纸条通道本身），本文只定
> 「**快捷交互 = 带 intent 的纸条**」这一层，并记录实现中发现并修正的口径。

## 1. 问题

`dsh-graph` 插件的快捷交互（`dsh-graph-host/lib/client/goal-actions.js`：🚀 执行 / 📝 定义·润色）
能直连宿主 API，因为插件跑在 DSH 进程内。`goal-graph serve` 是独立进程，**够不到 TUI 主管会话**，
点按钮没有对象可发。

纸条通道（g-657 设计 → g-660 后端 → g-661 消费）本来就是为这件事建的。

## 2. 决定

### 2.1 快捷按钮 = 写一张带 `intent` 的纸条（不直接执行）

- 通道**复用**既有 `POST /api/dsh-graph/requests`，**不新增**任何写入路由。
- `payload.intent` 是唯一的结构化意图位：
  - `"polish"` → 请求主管对该目标发起定义/润色；`action` 取 `note`（纸条通道白名单动作不含 polish）。
  - `"dispatch"` → 请求主管派发执行子代理；`action` 取 `dispatch`。
- 入口**只写纸条**：不改目标状态、不派发、不生成提示词。`intent` 是**请求**不是命令。
- **g-678（负责人 2026-12-16 裁决）**：卡片泳道上的两枚快捷按钮（`QuickNoteActions`）与纸条面板的
  手动新建表单（`NoteCreateForm`）均已删除 —— dsh-graph 有 DSH 原生 UI 功能，不需要纸条在卡片上兜一圈。
  发起入口保留在卡片打开后的弹窗/抽屉（DSH 宿主直接发起 / goal-graph 纸条面板）。

### 2.2 主管侧按意图处理（主管自主决策）

轮询摘要带出 `intent`（`core/request-poller.ts#renderRequestItem` 追加 `intent=…` 字段），主管据此选择：

| intent | 对应既有工具语义 | 说明 |
|---|---|---|
| `polish` | 读 `goal.md` → 与负责人往返定稿 → `graph_set_description` / `graph_set_criteria` | 「润色」是**主管自己的动作**，不是派发 PM 子代理（`graph_*` 工具面无 PM 派发） |
| `dispatch` | `graph_start_attempt` | 派发前仍走全部准入门禁；结果写 `graph_report_status` |
| 其他/缺失 | 按 `action` 走既有纸条处理 | 未知 intent 一律按普通纸条处理 |

回写结果走既有 `graph_ack_request`。

### 2.3 看板状态可见（三态 + 处理进度 + 原因）

- core 新增只读投影 `core/board-notes.ts#readBoardNotes`：验签（`RequestAuthority.listVerifiedRequests`
  + `recoverRequests`）与事件折叠**都在 core**，客户端不扫目录、不另解析事件。
- 每张纸条产出：`lane`(todo/doing/done/rejected) / `step`(created/claimed/acked/rejected/gc_reclaimed) /
  `goal` / `action` / `intent` / `reason` / `created_at` / `claimed_by`(actor+session+verified) /
  `receipt`(verdict+note) / `rejection`(reason+event)。
- 经 `boardPayload.notes` 下发（单次读盘，与 supervisor 状态复用同一份事件数组）。

**实现中发现的硬约束（已按它改）**：`RequestAuthority` 的签名密钥只在内存，`close()` 后其未结单纸条
会被判 `invalidated_by_restart`。看板载荷是**每次轮询都读**的，若每次新建权威，就会「每刷新一次判死
一批在途纸条」。故投影改为**每 root 一个长生命周期共享权威**（与 `core/service/requests.ts` 的通道形态
一致），并在启动时**接管**最近一批纸条的旧签署权威（`RequestAuthority.claimLegacyAuthority`：只在该
权威**确实已停止**时生效；HMAC 无法复算时退到内容哈希完整性校验）。

### 2.4 挂载位置 = 主管 statusline（不是浮层）

- 对齐 `supervisor-bar.js` 的 chip 形态：`NoteStatusChip` 渲染在 `.dg-supervisor` 这一条 statusline
  的**同一 DOM** 内（随 statusline 显隐），点开才经 `dgOverlay` portal 到 `document.body` 弹出面板
  （与 g-646 关照面板同一套逃逸机制）。
- 无 `supervisorSession` ⇒ 整条 statusline（含 chip）都不渲染。

### 2.5 goal-graph 独立看板的 supervisory statusline

- `SupervisorBar` 不再在独立形态整条早退：仍渲染 `supervisorSession` / `supervisorStatus` /
  `supervisorStatusAt`（全部来自事件流，**不标降级**）。
- 唯一降级的是「主管此刻是否在线」：独立形态显示 `StandaloneSupervisorStatus`（「最后汇报于 X 前」），
  **不读** `.authorities/*.json` 的 `heartbeat_at`；「转到对话」按钮在独立形态下不渲染（够不到宿主会话）。
- 独立看板没有宿主主题变量 ⇒ statusline / 面板 / chip 的文本色与背景色改为**不透明回退色**
  （实测「黑字黑底」后修）；否则文本在深色底上不可读。

### 2.6 事件流读取健壮性（坏行 / 截断末行）

`readEvents` 原实现对**任何**非法 JSON 行抛错，调用方只能整体降级为空 —— 一行坏数据就让主管状态栏
与纸条面板整块消失。现口径：

- 跳过非 JSON / 缺 `event|actor` / 被截断的末行，计入 `readEventsSkipped(root)`（stderr 诊断，不落事件）；
- 新增 `readEventsCorrupted(root)`：**需要 fail-closed 的判定**必须显式用它 —— 目前两处：
  care 状态恢复（`loadCareState`：脏则 `events_unreadable`，不投递巡检、不重建锁/暂停）与执行门禁
  （`assertNoActiveExecutionChild`：事件流不可信时不因「读不到结束事件」而放行）；
- `core/cli/events-index.ts#fullScanAndIndex`（status/诊断的权威全量校验）改为**在自身内逐行判红**并
  报准确行号（与 core 旧口径逐字一致），并与 `readEventsSkipped` 对账；索引层仍不放过坏行。

### 2.7 页面根指纹（客户端身份自证）

写纸条要求 `expected_root_fingerprint`，服务端**绝不代为回填**。看板在客户端本地计算：
`sha256(resolve(workspace))` 前 16 位 hex（`notes-panel.js#dgRootFingerprintSync`，纯 JS，与
`core/requests.ts#requestRootFingerprint` 同算法、同输入）。独立看板的 workspace 标识默认是
`"standalone"`（服务端解析到自身 cwd 之下）；渲染证据脚本通过 `window.__DG_STANDALONE_WORKSPACE`
把它对齐到真实工作区，使页面算出的指纹与服务端权威**逐字相等**（脚本断言）。

指纹不一致时服务端 `root_fingerprint_mismatch` 拒绝 —— 绝不静默放行、绝不由服务端猜。

## 3. 被否方案

1. **在 `goal-graph serve` 里直接派发/润色**：进程够不到宿主 API，且等于绕开准入门禁与 Human Gate。否决。
2. **给纸条加「自动执行」标志**：与「纸条永不自动执行」的安全边界冲突。否决。
3. **新增 intent 专用工具**：纸条通道已承载写入，再加工具等于第二套写入口。否决。
4. **润色走 `define-polish` 端点派发 PM 子代理**：那是插件宿主路由，独立服务没有，`graph_*` 也没有
   PM 派发工具。润色交给主管本人，行为与「📝 定义/润色」的产品语义一致。
5. **投影每次新建 `RequestAuthority`**：会「每刷新一次判死一批在途纸条」（见 §2.3）。否决，改为共享权威 + 接管。

## 4. 验证

| 判据 | 证据方式 |
|---|---|
| ①②③⑤⑥⑦⑧⑨⑪（可离线部分） | `node scripts/run-tests.mjs core/tests/g667-note-intents.test.ts` |
| ①②③④⑤⑥（真实渲染） | `node scripts/g667-notes-render-check.mjs`（Playwright + 真实 `goal-graph serve`，单行 JSON 证据 + 截图） |
| ⑩ 依赖前置 | 渲染证据要求 `dist/lib/{client.js,client.css,standalone.js}`；缺失即报 `UI_UNVERIFIED` 退出码 2 |
## 5. 已完成的纸条会无限堆积 ⇒ 归档通道（判据扩展）

需求（负责人）：「已完成的纸条要能删除或归档，否则就会越来越多，拖慢 UI 并浪费上下文带宽。」

### 5.1 选型：归档，不删除

`events.jsonl` 是**只追加**的审计日志。删掉纸条文件而事件还在 ⇒ 孤儿事件，反而更难查。
故走**归档**：

- `requests/done/<id>.md` → `requests/archive/<YYYY-MM>/<id>.md`（**保留原件**，人能回看回执）；
- 事件流补一条 `request.archived`（`details`：`reason` / `from: "done"` / `archived_to` 相对路径，
  `actor` = 谁归档的）⇒ 审计链 `created → claimed → acked → archived` 完整不断。

### 5.2 硬边界

| 约束 | 实现 |
|---|---|
| 只作用于 `done/` | `RequestAuthority.archiveDoneRequest` 先 `#requireDirs("done")`，再判「已 acked 或已 rejected」，否则 `not_completed`；不在 `done/` 目录里 ⇒ `not_in_done` |
| 绝不自动 | 无定时器、无轮询触发；只有显式调用（面板按钮 / 主管工具 / HTTP）。测试 ④ 用「反复读投影后 `done/` 原样不动」反证 |
| 不碰既有失效语义 | `doing_stale` / `dead_authority_*` 一行未改；测试 ⑤ 断言它们的结论与事件原样保留 |
| 幂等 | 已归档 ⇒ `already_archived`，不追加事件、不重复移动 |
| 写门禁同源 | HTTP 入口复用「先拦后写」：`expected_root_fingerprint` 缺失即 400、不符即 409，绝不错根归档 |

### 5.3 性能为什么真的变快

`board-notes` 的投影要**逐文件验签**：`done/` 里每多一条就多验一次。归档把它移出三态目录 ⇒
下次列表不再扫它。另有**增量缓存**（事件流指纹 + 三态目录 id 集合都没变才复用折叠结果），
使稳态轮询不再重复付验签成本。测试 ③ 的实测（220 条已完成，同机同进程）：

```
[g667-perf] n=220 done_before=220 done_after=0 full_list_before_ms=34.40 full_list_after_ms=7.94 cached_ms=0.433
```

即全量列表 **34.40ms → 7.94ms（约 4.3×）**，缓存命中 **0.433ms**。测试同时断言
「归档后必须显著更快（≥2×）」与「缓存不得吞掉变化」（新增纸条后立刻可见），避免拿缓存冒充归档收益。

### 5.4 UI 与 i18n

- 每张**已完成**纸条有「归档此条」；「已完成」泳道头有「归档全部已完成」（只有真的存在条目才出现）。
- 未完成的纸条**不渲染**归档按钮（服务端同样拒绝，不给「点了才知道不行」的死路）。
- 面板顶部显示「已归档 N」（来自事件流计数，不扫磁盘）。
- 中英双语 7 个键，测试断言两侧各一条（`notes.archive.*`）。
### 5.5 实现中修掉的一个真实缺陷：投影曾自建权威

第一版 `readBoardNotes` 在 `managerFor` 里**自己 `new RequestAuthority`**（为了一次性把验签诊断、
接管旧权威都做好）。后果是：`boardPayload` 挂在 `/api/goals` 等**只读**端点上，一次只读请求就会
凭空写出 `requests/.authorities/auth-*.json` 租约文件 —— g-623 F 矩阵「负向请求零副作用」当场判红。

修正后的职责边界：

- **权威的生命周期归通道所有者**（`core/service/requests.ts` 的 `openServiceRequestChannel`、
  插件侧的 `authorities` Map）。它们把已有权威经 `adoptChannelAuthority(root, authority)` 登记给投影；
- 投影**只复用**；没登记就走 `foldOnly`（纯事件流 + 目录折叠，不验 HMAC、不建目录、不写租约）；
- 归档是**写**操作，必须有登记过的权威，否则 `request_authority_unavailable`（投影不代造身份）。

回归守卫：`core/tests/g667-note-intents.test.ts` 的「只读端点零副作用」用例——断开登记后读投影，
整棵 graph 树必须逐字节不变。
