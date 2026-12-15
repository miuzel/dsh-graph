# g-657 设计文档：看板纸条机制（核心待办意图通道）

> **文档状态**：**设计稿 / 拟议方案（尚未实现）**。本目标（`g-657`）只产出设计文档，**不修改源码、不改 MCP 工具面、不改三宿主插件定义**。文中所有拟议模块、接口、工具名、配置样例与事件类型均属于**未来实现目标的契约草案**，**当前版本尚未支持**。
>
> **基线提交**：`d97fc53`（分支 `g-657-att-01`，`v1.2.0` 发布后主干）。
> **代码引用约定**：文中所有 `路径:行号` 均对照本基线工作树逐一核实可命中；其中目标描述曾提及的 `packages/goal-graph-mcp/lib/index.mjs` 为发包构建产物路径，仓库源码单一真源位于 `scripts/mcp/index.mjs`（它是**三宿主 MCP 配置生成器与传输选项定义模块**，`scripts/mcp/index.mjs:1-19`，而非 `--transport http` 常驻代理进程；实际处理 HTTP 请求的常驻进程为 `goal-graph serve`）。

---

## 1. 背景、问题与非目标

### 1.1 要解决的问题

1. **外部 TUI 宿主 + 独立浏览器看板场景**：在 Claude Code / Codex / Kimi / OpenCode 等外部 TUI 宿主中，会话通过 MCP 通道操作 `goal-graph`（三宿主配置由 `scripts/mcp/index.mjs:4-12` 生成，支持默认零配置 `stdio` 或显式 `--transport http` 指向常驻 `goal-graph serve`），用户同时在浏览器中打开独立本地看板查看进展。当前 MCP 写模式在 `core/service/mcp.ts:210-211` 与 `core/service/write-commands.ts:80-83` 明确将**主管身份/执行派发（`graph_start_attempt`）与人工裁决（`graph_resolve_accept`、`transition → delivered`）设为 fail-closed**；且 MCP 服务端 `capabilities` 为 `{ tools: { listChanged: false } }`（`core/service/mcp.ts:216`），属于纯客户端拉取模型，Web 服务无法主动命令 TUI 里的主管派发子代理。
2. **DSH 多会话协作场景**：同一工作区下可能同时存在多个 DSH 会话（例如用户的日常问答会话与当前担任主管的会话）。其他会话需要向当前主管留下「待办意图」（例如请求派发某个目标、补充复核或提醒处理），而不直接越权抢占主管身份或替主管触发执行。

### 1.2 核心设计原则（负责人裁决汇总，含 2026-12-10 校准）

- **单真源落位 `core/`**：纸条存储、格式契约、签名校验抽象与状态机统一落在 `core/requests.ts`，由 **DSH 插件（`dsh-graph-host/`）** 与 **独立服务（`core/service/`）** 两个消费方共用，禁止各自实现一套（规避同类双实现漂移风险）。
- **一视同仁 + 唯一格式契约**：不论纸条来自独立 Web 看板、其他 DSH 会话还是外部 harness，主管**同样读取、同样回复、统一格式**，不设特权或差异对待通道；未签名 Markdown 正文仅由已验结构化字段派生展示，不作为转发或校验输入。
- **签名密钥内存态、不落盘、重启即作废**：签发 HMAC secret 仅存于权威进程内存，全程不落盘；进程重启即轮换，既有未消费纸条明确作废并可观察提示。
- **hook 零密钥 + 索取式机械校验 + 显式报障**：TUI 宿主的 hook 不持有签名密钥，凭既有 MCP Bearer token 并强制携带本地独立计算的规范化 `expected_root_fp` 向权威进程索取**已通过校验**的待办列表，把伪造/篡改/作废拦截在模型看到正文之前；任何 401/409/连接故障必须写诊断并返回明确错误状态，绝不静默吞成 `exit 0`，也绝不把 HTTP 错误正文注入模型上下文。
- **信任边界校准（2026-12-10 负责人裁决）**：单机场景下默认信任可写 `.dsh-graph/` 目录的本地主体。**DSH 插件侧**具备真实 `sessionId`，消费纸条仍严格校验 `sessionId === readSupervisorSession(root)`（`core/ops.ts:702`）；**独立本地 HTTP MCP 侧（`goal-graph serve`）**不因协议层尚无法识别唯一会话 ID 而收紧为 fail-closed 拒绝消费，持合法本地 Bearer token 即可在信任边界内领用/结单，但在响应、事件与回执中**必须诚实标注未做会话级校验**（`session_id: "unknown"`、`verified: false`、`auth_basis: "trusted-local-bearer"`，**绝对禁止**将 `unknown` 标为 `verified: true`）。
- **子代理能力裁剪优于检测**：子代理不持有 `goal-graph` MCP 工具（无法签发合法纸条）；且纸条永不自动执行，始终由主管自主决策，不绕过 `core/service/mcp.ts:211` 派发 fail-closed 与人工 Gate。
- **双通道单一真源 + 统一锁域**：纸条文件只做投递与唤起媒介，状态真源一律进入 `events.jsonl`（事件先行）；写入、迁移、恢复与 GC 全部共用同一 `withLocalLock(root, "requests", ...)` 锁域；`done/` 文件仅作人类可读凭证，由发起方清理并配存活隔离的 TTL/GC 兜底。

### 1.3 非目标（本设计明确不做）

- **不实现代码**：本目标不新增/修改任何 `.ts`/`.js`/`.json` 源码或插件清单（`git status` 仅新增本文档）。
- **不做 ACP 桥接**：ACP 是客户端 ↔ agent 协议，Web 服务是第三方进程，方向与信任边界不匹配。
- **不引入服务端推送或长轮询**：不改变 `core/service/mcp.ts:216` 的拉取能力边界，也不放宽 `core/service/mcp.ts:210-211` 的 fail-closed 边界。
- **不做跨机器分发、纸条正文加密或多用户 RBAC**：延续 `docs/g622-local-web-mcp-design.md:15` 的单机单用户威胁模型，避免过度设计。
- **不干预 `.dsh-graph/` 内层 git 同步策略**：`requests/` 是否被内层 git 跟踪由仓库自身 `.gitignore` 决定（区别于 `core/root.ts:565-568` 的 `REQUIRED_IGNORE_ENTRIES` 仅管理 `.worktrees/` 与 `tmp/`，本项目不强行替用户写 `requests/` 忽略规则）。

---

## 2. 总体架构：落位、双消费方复用与权威域

### 2.1 `core/` 落位与既有原语复用

遵循 `core/` 现有扁平模块组织方式（如 `core/transaction.ts`、`core/events.ts`、`core/care.ts`、`core/keepalive.ts`），拟新增单一模块 **`core/requests.ts`** 承载全部纸条契约与状态机：

| 层次 | 模块（拟议 / 现有） | 职责边界 | 复用既有原语（已核实路径:行号） |
|---|---|---|---|
| **核心域（单一真源）** | `core/requests.ts`（拟议） | 格式编解码、规范化串、时间戳与前缀一致性校验、短哈希防篡改、HMAC 签发/校验接口、三态目录迁移、事件先行状态机、消费授权双轨校验、root 指纹与写入前可达性校验、权威存活租约与 GC 隔离回收 | · 同步互斥锁：`withLocalLock`（`core/transaction.ts:452-465`，按锁名分锁，全状态机共用单一锁名 `"requests"`）<br>· 事务模板：`withTx`（`core/transaction.ts:413`）<br>· 原子写盘：`atomicWrite`（`core/transaction.ts:469`，与 `writeSupervisorSession` `core/ops.ts:719-764` 同款临时文件 + rename，且拒写 symlink）<br>· 毫秒时间：`nowIsoMs`（`core/events.ts:33`）<br>· 事件追加：`appendEvent`（`core/events.ts:47`）<br>· 短哈希：`sha1(...).slice(0, 16)`（沿用 `core/ops.ts:6354`）<br>· 密钥生成：`generateSecret`（`core/service/credentials.ts:59`，OS CSPRNG ≥256 bit）<br>· 主管真源：`readSupervisorSession`（`core/ops.ts:702`）<br>· 根归一化：`resolveCanonicalRoot`（`core/root.ts:474`） |
| **消费方 A：独立服务** | `core/service/server.ts`、`core/service/mcp.ts`、`core/service/web-routes.ts`、`core/service/write-commands.ts`（现有，未来接入） | 持有独立服务进程的内存权威（`RequestAuthority`）与接收方绑定表（`ReceiverRegistry`）；Web 看板（Cookie `human:web`）与 HTTP MCP（Bearer）共用同一内存权威；提供写入前可达性门禁与 hook 索取式校验端点 | · 传输边界：`checkRequestBoundary`（`core/service/server.ts:215`）<br>· 认证隔离：`/mcp` 认 Bearer（`core/service/server.ts:10,259-278`），`/api/*` 认 Cookie 且拒 Bearer（`core/service/server.ts:9-13,296-312`） |
| **消费方 B：DSH 插件** | `dsh-graph-host/index.js`（现有，未来接入） | 持有插件进程级内存权威（`RequestAuthority`）；同进程多会话共享内存 secret，**无需 `goal-graph serve`**；主管回合结束后触发轮询并经维护队列投递 | · 根定位：`resolveCanonicalRoot(config, cwd)`（`dsh-graph-host/index.js:13207`）<br>· 回合结束感知：`onEvent("agent/status", ...)`（`dsh-graph-host/index.js:2558-2571`）<br>· 投递渠道：`agent.send(message, "next-turn", true)`（`dsh-graph-host/index.js:4970`）<br>· 工具面裁剪：`ctx.on("agent/created", ...)` + `at.restrict({ deny })`（`dsh-graph-host/index.js:13197-13225`） |

> **禁止双实现红线**：`dsh-graph-host/index.js` 与 `core/service/*` 均不得自行拼接纸条 frontmatter、不得自行计算哈希/HMAC、不得直接读写 `.dsh-graph/requests/` 文件。两者只能构造各自的进程内 `RequestAuthority` 实例并调用 `core/requests.ts` 导出的受控 API。

### 2.2 数据流与双通道示意

```text
  [写入前可达性与 root 同源门禁（先拦后写，fail-closed）]
  · Web 看板 (Cookie human:web) ──┐
  · HTTP MCP 会话 (Bearer) ───────┼──► Pre-write Gate ──► 1. 校验共享权威成立（无共享权威的 stdio：reused / --no-web 直接拒绝）
  · DSH 非子代理会话 ─────────────┘       (先于落盘)       2. 校验存在同源活跃接收方（client_root_fp === authority.rootFingerprint）
                                                           3. withLocalLock(root, "requests"):
                                                              · canonical + sha1(16) + HMAC(memorySecret)
                                                              · appendEvent("request.created") [事件先行]
                                                              · atomicWrite(.dsh-graph/requests/todo/<id>.md)

  [唤起与机械校验（hook 零密钥 + 必填本地 root 指纹）]
  · TUI hook (Bearer + 必填本地 expected_root_fp) ──► GET /mcp/requests/pending ──┐
  · DSH 插件 (agent/status → idle 退避) ───────────► listVerifiedRequests() ────┼──► 权威复算 sha1 + 前缀分钟 + timingSafeEqual(HMAC)
  · 无 hooks 兜底: graph_pending_requests ───────────────────────────────────────┘    ├─ 合法 ⇒ 仅返回已验结构化字段（绝不转发未签名正文）
                                                                                      └─ 不合法 ⇒ 拒绝转发 + 诊断日志 + request.rejected

  [主管自主决策与消费（双轨信任边界）]
  · DSH 插件侧：双锁序 "requests"→"project.yaml" 下强校验 sessionId === readSupervisorSession(root)（verified: true, auth_basis: "dsh-session-bound"）
  · 独立 HTTP MCP 侧：单机默认信任可写目录主体，持合法 Bearer 消费（诚实标 session_id: "unknown", verified: false, auth_basis: "trusted-local-bearer"）
    ├─ claimRequest(id) : 锁内前置目录/事件/盘面校验 + appendEvent("request.claimed", claim_tx_id) + renameSync(todo→doing)
    ├─ [主管自主判断是否派发/回复，永不自动执行，不放宽 mcp.ts:211 与 Human Gate]
    └─ ackRequest(id)   : 锁内授权校验 + appendEvent("request.acked") + 渲染含回执 done/<id>.md + 移除 doing/

  [清理与存活隔离 GC 兜底]
  · 正常：request 方调用 cleanDoneRequest(id) ⇒ withLocalLock("requests") + appendEvent("request.cleaned") + unlink(done/<id>.md)
  · 兜底：权威进程低频 GC ⇒ withLocalLock("requests") + 核验权威存活租约（严禁删其他存活权威纸条）+ appendEvent("request.gc_reclaimed") + unlink
```

---

## 3. 目录布局、命名规则、统一锁域与并发原语

### 3.1 目录布局

纸条全部位于独立子目录 `.dsh-graph/requests/`（自定义目录名时为 `<graphRoot>/requests/`），不污染 `<graphRoot>` 根目录：

```text
<graphRoot>/requests/
  .authorities/ <authority_id>.json           # 非秘密权威进程存活租约元数据（绝不含密钥/secret）
  todo/         202612091204.7d831290a9e5d06e.md  # 待主管领用
  doing/        202612091204.7d831290a9e5d06e.md  # 已被领用处理中
  done/         202612091204.7d831290a9e5d06e.md  # 已回复/结单（仅人类可读凭证）
```

### 3.2 文件名契约、排序规则与防撞名

- **文件名格式**：`<YYYYMMDDHHmm>.<shortHash>.md`
  - **时间前缀 `YYYYMMDDHHmm`**：12 位数字、**24 小时制 UTC**、精确到分钟（采用 UTC 可消除本地夏令时回拨或跨时区环境导致的跨分钟字典序倒置）。完整时间戳（含秒、毫秒与本地时区偏移，由 `core/events.ts:33` `nowIsoMs()` 生成）写入正文 frontmatter 的 `created_at` 字段，与文件名分钟精度并存。
  - **短哈希 `<shortHash>`**：16 位小写十六进制字符（64 bit），沿用 `core/ops.ts:6354` 的 `createHash("sha1").update(canonicalPayload, "utf8").digest("hex").slice(0, 16)`。
- **排序规则（明确区分跨分钟与同分钟全序）**：
  - 文件名 12 位 UTC 前缀 `YYYYMMDDHHmm` 仅保证**跨分钟的粗粒度字典序等同时间序**；同一分钟内的多条纸条前缀相同，而 `<shortHash>` 呈伪随机分布，因此仅按文件名排序**无法**保证同分钟内按秒/毫秒顺序排列。
  - 契约规定所有列表、投递与消费排序均采用两级确定性全序：**第一排序键为已验 frontmatter 中的完整毫秒时间戳 `Date.parse(created_at)`（UTC epoch ms 升序）**；**第二排序键（同一毫秒平局打破器）为文件名 16 位 `<shortHash>` 字典序**。
- **双职责**：
  1. **防篡改**：消费/校验前必须对 frontmatter 规范化串重算 SHA-1 前 16 位，与文件名 `<shortHash>` 及 frontmatter `content_hash` 严格比对，且同时校验 `created_at` 折算 UTC 后的 `YYYYMMDDHHmm` 严格等于文件名时间前缀；任一不一致即视为篡改或损坏，拒绝消费并留痕。
  2. **同分钟并发写去重与防撞名**：规范化串包含毫秒级 `created_at` 与 64 bit CSPRNG 随机 `nonce`（`randomBytes(8).toString("hex")`，严格 16 位小写 hex）。即使同一分钟甚至同一毫秒有多个会话并发写相同目标与理由，不同 `nonce` 仍产生不同 `<shortHash>`。

### 3.3 单一锁域、固定双锁序、原子抢占、细化 `ENOENT` 与主管切换重验

- **单一锁域铁律（修复多锁名不互斥风险）**：`core/transaction.ts:452-465` 的 `withLocalLock(root, name, fn)` 按 `name` 生成不同锁文件（`lockFilePath(root, name)`）；若写、迁、恢复、GC 使用不同锁名，并发操作将失去互斥保护。因此契约强制要求：**纸条状态机上的全部写盘、领用、结单、清理、崩溃恢复与 GC 回收操作，一律共享同一锁名 `withLocalLock(root, "requests", ...)`**，且临界区保持严格同步短时（不跨 `await`，契合 `core/transaction.ts:445-448`）。
- **DSH 插件侧固定锁序防授权竞态（消除主管切换 TOCTOU）**：`writeSupervisorSession`（`core/ops.ts:719-725`）持有的是 `withTx(..., { lockName: "project.yaml" })` 锁，与 `"requests"` 锁互不排斥；若 DSH 侧仅持 `"requests"` 锁读取 `readSupervisorSession(root)`，在核验通过至写入 `request.claimed` / `request.acked` 提交前可能并发发生主管切换。因此契约规定：**DSH 插件侧执行 `claim` 与 `ack` 时，强制按全局唯一锁序 `"requests"` → `"project.yaml"` 嵌套加锁**——先获取外层 `withLocalLock(root, "requests", ...)`，再获取内层 `withLocalLock(root, "project.yaml", ...)`，在双锁共同保护的同步临界区内原子完成 `readSupervisorSession(root)` 核验、状态对账与事件追加提交，反序释放。由于 `writeSupervisorSession`（`core/ops.ts:719-725`）仅持有 `"project.yaml"` 锁、**绝不反向申请 `"requests"` 锁**，单向全序从结构上完全杜绝死锁。
- **写盘防覆盖保障**：在 `withLocalLock(root, "requests", ...)` 内，先检查 `todo/`、`doing/`、`done/` 三目录均不存在同名 `<id>.md`（极低概率 64 bit 撞名时自动换新 16 位 `nonce` 重算，最多重试 3 次，绝不覆盖既有纸条），再先 `appendEvent("request.created")` 后以 `atomicWrite(targetPath, content)`（`core/transaction.ts:469`：临时文件 + rename + 拒写 symlink）一次性落盘到 `todo/<id>.md`。
- **原子抢占（`todo/ → doing/`）与细化 `ENOENT` 判定**：
  - **写入 `request.claimed` 之前的前置校验（先验后记，绝不误写幽灵事件）**：在 `withLocalLock(root, "requests", ...)`（DSH 插件侧同步嵌套内层 `"project.yaml"` 锁）内，**必须先按序完成以下三项校验，任一项不通过直接返回对应结果且绝不写入 `request.claimed`**：
    1. **目录基础设施存在性校验**：检查 `requests/todo/` 与 `requests/doing/` 两个目录均存在；任一缺失则直接返回 `{ claimed: false, reason: "directory_missing" }`，写错误诊断日志并上抛结构化存储错误（`E_STORAGE`），**不写 `request.claimed`**；
    2. **授权与事件流既有状态校验**：完成身份授权校验（DSH 侧在双锁内复核 `readSupervisorSession(root)`），并回放 `events.jsonl` 确认该 `<id>` 尚无 `request.claimed`、`request.acked`、`request.cleaned`、`request.gc_reclaimed` 或 `request.rejected`；若已存在则按最新状态直接返回 `already_claimed` / `already_acked` / `already_reclaimed_or_cleaned`，**不写 `request.claimed`**；
    3. **盘面与完整性校验**：确认 `todo/<id>.md` 存在且通过文件名前缀与 `created_at` UTC 分钟一致性、`content_hash` 与 `timingSafeEqual(HMAC)` 校验；若 `todo/<id>.md` 不存在，则按盘面（`doing/` / `done/`）与事件流直接判定 `already_claimed` / `already_acked` / `file_missing`，**不写 `request.claimed`**（若校验失败则按非法/篡改处理并记 `request.rejected`）。
  - **提交与抢占**：仅当以上全部前置校验通过，才生成本次调用唯一的 `claim_tx_id`（`randomBytes(8).toString("hex")`），在锁内追加携带 `claim_tx_id` 的 `request.claimed` 事件（或走 `withTx` `core/transaction.ts:413`），随后执行跨目录原子 `renameSync(todoPath, doingPath)`。
  - **极端竞态下 `renameSync` 返回 `ENOENT` 的严格分流（绝不被本次刚写的 `request.claimed` 遮蔽）**：若在写入 `request.claimed` 后因极端外部干预或目录删除导致 `renameSync` 仍抛出 `ENOENT`，必须在同一 `"requests"` 锁内按以下**固定先后顺序**判定：
    1. **先查目录存在性**：`requests/todo/` 或 `requests/doing/` 目录不存在 ⇒ **目录基础设施异常**：`{ claimed: false, reason: "directory_missing" }`，写错误诊断日志、追加补偿诊断事件 `request.rejected`（`reason: "claim_rename_directory_missing"`, `claim_tx_id: currentClaimTxId`）并上抛结构化存储错误（`E_STORAGE`），绝不伪装成并发竞争；
    2. **次查终态盘面与事件**：`done/<id>.md` 已存在，或事件流已记 `request.acked` ⇒ **已结单**：`{ claimed: false, reason: "already_acked" }`；事件流已记 `request.cleaned` / `request.gc_reclaimed` / 既有 `request.rejected` ⇒ **已清理或作废回收**：`{ claimed: false, reason: "already_reclaimed_or_cleaned" }`；
    3. **再查他方领用**：`doing/<id>.md` 已存在，或事件流存在**其他调用方**（`claim_tx_id !== currentClaimTxId`）写入的 `request.claimed` ⇒ **正常并发竞争失败**：`{ claimed: false, reason: "already_claimed" }`；
    4. **其余（三目录均无该文件，且事件流仅有本次 `claim_tx_id === currentClaimTxId` 刚写入的 `request.claimed`）** ⇒ **外部删除/落盘缺失**：`{ claimed: false, reason: "file_missing" }`，立即追加补偿诊断事件 `request.rejected`（`reason: "claim_rename_file_missing"`, `claim_tx_id: currentClaimTxId`）并写 stderr 诊断日志，**绝不伪装成 `already_claimed`**。
- **主管切换时对未结纸条的重验规则**：
  - `todo/` 中未领用的纸条：只要签发权威进程未重启且 HMAC 仍合法，不因 `supervisor.session` 切换而作废，由新主管按正常口径读取决策。
  - `doing/` 中由旧主管领用但尚未 `acked` 的未结纸条：
    - **DSH 插件侧（有真实 `sessionId`）**：调用 `ack` 时除重验 `callerSessionId === readSupervisorSession(root)` 外，还须核对 `request.claimed` 事件记录的 `claimed_by_session`。若主管已切换（`claimed_by_session !== callerSessionId`），**禁止静默替旧主管结单或把文件自动退回 `todo/`**（防止重复派发），返回明确结果 `claimed_by_previous_supervisor`，仅允许新主管显式记录 `request.acked` 时附带 `takeover_from: <oldSessionId>`（留痕接管审计）或由旧任务超时进入 `doing_stale` 后按需重发；
    - **独立 HTTP MCP 侧**：按权威隔离原则（§5.2），独立 `serve` 权威只处理本权威签发的 `doing/`，不会触碰 DSH 插件权威的 `doing/`；同权威内 `ack` 仍须重验事件状态与 HMAC。
- **结单回写（`doing/ → done/`）**：在 `withLocalLock(root, "requests", ...)` 内先追加包含完整结单元数据（`verdict`、`note`、`acked_by`、`session_id`、`verified`、`auth_basis`）的 `request.acked` 事件，再由已验 frontmatter 与事件回执渲染完整的 `done/<id>.md` 并经 `atomicWrite` 落盘，最后移除 `doing/<id>.md`，确保 `done/` 凭证永不半写、永不缺回执段。

---

## 4. 纸条唯一格式契约（Single Source of Truth）

所有字段、类型、编码与规范化规则均唯一定义于 `core/requests.ts`，DSH 插件与独立服务**禁止各自增减或重命名字段**。

### 4.1 编码、文件结构与未签名正文定位

- **编码与上限**：**UTF-8（无 BOM）**，行尾统一为 **LF (`\n`)**，文件大小上限 **32 KiB**（超限直接拒绝解析，防 DoS/上下文膨胀）。
- **结构**：与 `goal.md` 同风格的 **JSON frontmatter**（避免 YAML 缩进歧义与隐式类型转换，且严格 `JSON.parse` 校验字段白名单）+ Markdown 展示正文。
- **未签名 Markdown 正文定位规则（强制）**：frontmatter 结束分隔线 `---` 之后的 Markdown 正文（含「请求说明」及 `done/` 阶段的「主管回执」）**不参与 `content_hash` 与 HMAC 计算，属于未签名展示区**。契约强制规定：
  1. 写盘时，Markdown 正文**只能由已校验的 frontmatter 结构化字段（及 `done/` 阶段的 `request.acked` 事件字段）确定性派生渲染**；
  2. 校验、列表查询、hook 转发与主管消费时，**严禁解析或转发未签名 Markdown 正文**；所有返回给客户端与注入给模型的内容一律只取自已通过 `content_hash` + HMAC 校验的 frontmatter 结构化字段（防止攻击者篡改未签名 Markdown 区域进行提示词注入）。

#### 样例 A：独立 Web 看板发起的纸条（`session_id: "unknown"`，诚实标注 `verified: false`）

```markdown
---
{
  "schema_version": 1,
  "id": "202612091204.7d831290a9e5d06e",
  "created_at": "2026-12-09T20:04:15.382+08:00",
  "nonce": "8f31c0b9a47e2d10",
  "root_fingerprint": "a1b2c3d4e5f60718",
  "authority": {
    "kind": "serve",
    "id": "auth-9c4f1e2a0b7d"
  },
  "source": {
    "harness": "web-board",
    "session_id": "unknown",
    "actor": "human:web",
    "verified": false,
    "auth_basis": "web-session-cookie"
  },
  "target": {
    "goal": "g-657",
    "action": "dispatch",
    "payload": {
      "task_type": "fix",
      "card": null
    }
  },
  "reason": "用户在看板点击派发，希望主管评估并启动执行。",
  "content_hash": "7d831290a9e5d06e",
  "token": "hmac-sha256:e4b90a17c3f28d51b604e9a2c71f38d0"
}
---

## 请求说明（派生展示，不参与签名与转发）

用户在看板点击派发，希望主管评估并启动执行。

## 主管回执（仅 done/ 阶段由 request.acked 事件派生，不参与签发哈希/HMAC）

- 结单时间：2026-12-09T20:06:02.119+08:00
- 处理者：mcp:local-service（session_id=unknown, verified=false, auth_basis=trusted-local-bearer）
- 裁决结论：accepted | deferred | rejected
- 说明：已核对判据并启动 att-002。
```

#### 样例 B：DSH 插件内真实会话的 `source` 段对照（唯一可标 `verified: true` 的情形）

```json
"source": {
  "harness": "dsh",
  "session_id": "session-0ebcaa35-d774-42e5-bf3a-7188fa4af179",
  "actor": "agent:session-0ebcaa35-d774-42e5-bf3a-7188fa4af179",
  "verified": true,
  "auth_basis": "dsh-session-bound"
}
```

### 4.2 字段规范表与一致性强校验

| 字段 | 类型 | 必填 | 约束与语义 |
|---|---|---|---|
| `schema_version` | `1`（整型常量） | 是 | 未知版本号一律拒绝消费（fail-closed） |
| `id` | `string` | 是 | 必须严格等于文件名去掉 `.md` 后缀，匹配 `/^\d{12}\.[0-9a-f]{16}$/`；**其前 12 位 UTC 分钟段必须严格等于 `created_at` 折算 UTC 后的 `YYYYMMDDHHmm`**（如 `2026-12-09T20:04:15.382+08:00` → UTC `202612091204`），不符则判 `timestamp_prefix_mismatch` 拒绝 |
| `created_at` | `string` | 是 | 毫秒级 ISO-8601（`core/events.ts:33` `nowIsoMs()`），与文件名分钟前缀并存，作为全序第一排序键 |
| `nonce` | `string` | 是 | **严格 16 位小写十六进制**（`/^[0-9a-f]{16}$/`，64 bit CSPRNG），保证同分钟/同毫秒并发写不撞名 |
| `root_fingerprint` | `string` | 是 | `sha256(canonicalGraphRoot).slice(0, 16)`（`/^[0-9a-f]{16}$/`），用于 root 同源校验（见 §9） |
| `authority.kind` | `"serve" \| "dsh-plugin"` | 是 | 签发权威类别（见 §5.2 权威隔离） |
| `authority.id` | `string` | 是 | 权威进程启动时生成的随机实例标识（如 `auth-<12 hex>`，非密钥，用于关联存活租约与区分重启/异源权威） |
| `source.harness` | `string` | 是 | 真实来源宿主（如 `"web-board"` / `"dsh"` / `"claude-code"` / `"codex"` / `"unknown"`） |
| `source.session_id` | `string` | 是 | 发起会话 ID；无法由运行时强确认时**必须**填 `"unknown"`，**禁止伪造或轻信客户端自报值** |
| `source.actor` | `string` | 是 | 服务端认证得到的真实通道 actor（如 `human:web`、`mcp:local-service`、`agent:<sessionId>`） |
| `source.verified` | `boolean` | 是 | **严格语义**：仅表示 `source.session_id` 是否经宿主运行时强确认（不代表通道认证）。**不变式：当 `source.session_id === "unknown"` 时，`source.verified` 必须为 `false`**；仅 DSH 插件内可强确认真实会话 ID 时为 `true`。解析器发现 `session_id === "unknown" && verified === true` 一律按契约违例拒绝 |
| `source.auth_basis` | `"dsh-session-bound" \| "web-session-cookie" \| "trusted-local-bearer"` | 是 | 如实标明该条记录所依据的认证层（区分「真实会话绑定」「Web Cookie 登录」与「共享本地 MCP Bearer」），消除 `actor` 与 `session_id` 混用 |
| `target.goal` | `string \| null` | 是 | 目标编号（如 `"g-657"`），全局类请求可为 `null` |
| `target.action` | `"dispatch" \| "review" \| "nudge" \| "note"` | 是 | 显式枚举动作；**均为请求意图，绝不自动执行** |
| `target.payload` | `object` | 是 | 建议性参数（如 `{ task_type, card, guidance }`），禁止包含 `actor`/`approval`/`human`/`token` 等保留键（沿用 `core/service/mcp.ts:200-202,296`） |
| `reason` | `string` | 是 | 非空人类可读说明，单条长度上限 2000 字符 |
| `content_hash` | `string` | 是 | `sha1(canonicalPayload).slice(0, 16)`（`/^[0-9a-f]{16}$/`），必须严格等于文件名中的 `<shortHash>` |
| `token` | `string` | 是 | `hmac-sha256:<32 hex>`（HMAC-SHA256 截断 128 bit = 32 位小写 hex），由权威进程内存 secret 签发 |

### 4.3 规范化串（Canonicalization）算法

为消除键序与空白差异、同时允许 `done/` 阶段在未签名展示区派生「主管回执」而不破坏原始签名，规范化串**仅覆盖不可变签发载荷**，由 `core/requests.ts` 的单一函数 `canonicalizeRequestPayload(input)` 生成（固定顺序的 JSON 数组一次性序列化，无额外空格，UTF-8 编码）。其中 **`sortKeysDeep(value)` 明确返回「键名按 ASCII 字典序递归排序后的规范纯对象/数组/基本值」（绝不先转成 JSON 字符串再嵌套进外层数组，避免二次转义歧义）**，且 `target.payload` 入参禁止包含 `undefined`、`NaN`、`Infinity`、`BigInt`、函数或 Symbol 等非 JSON 值：

```ts
// 拟议伪代码（归属 core/requests.ts，当前未实现）
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

const canonicalPayload = JSON.stringify([
  1, // schema_version
  created_at,
  nonce,
  root_fingerprint,
  authority.kind,
  authority.id,
  source.harness,
  source.session_id,
  source.actor,
  source.verified,
  source.auth_basis,
  target.goal,
  target.action,
  sortKeysDeep(target.payload), // 返回递归键排序后的规范对象，由外层一次性 JSON.stringify
  reason,
]);

// 防篡改短哈希（沿用 core/ops.ts:6354）
const content_hash = createHash("sha1").update(canonicalPayload, "utf8").digest("hex").slice(0, 16);

// 鉴权签名（128 bit 截断，比对时必须使用 crypto.timingSafeEqual）
const tokenHex = createHmac("sha256", memorySecret).update(canonicalPayload, "utf8").digest("hex").slice(0, 32);
const token = `hmac-sha256:${tokenHex}`;
```

> **样例 A 复算锚点**：按上述 `sortKeysDeep` + 一次性 `JSON.stringify([...])` 对 §4.1 样例 A 实算，`canonicalPayload` 中 `target.payload` 序列化为 `{"card":null,"task_type":"fix"}`，SHA-1 前 16 位精确等于 **`7d831290a9e5d06e`**，与样例 A 的 `content_hash` 及 `id` 后缀（`202612091204.7d831290a9e5d06e`）零误差一致。

> **为什么 `token` 保留 32 hex（128 bit）而文件名 `<shortHash>` 用 16 hex（64 bit）**：文件名 `<shortHash>` 为求短沿用 `core/ops.ts:6354` 的 16 hex；正文 frontmatter 内的 `token` 不占文件名长度，保留 128 bit（32 hex）可提供充分抗碰撞与防爆破裕度，校验时必须对等长 `Buffer` 使用 `timingSafeEqual`（复用 `core/service/credentials.ts:19` 惯例）。

---

## 5. 密钥生命周期、权威作用域与降级边界

### 5.1 内存态 secret 生命周期（全程不落盘）

1. **生成**：权威进程（`goal-graph serve` 或 DSH 插件实例）启动初始化时，调用 `generateSecret(32)`（`core/service/credentials.ts:59`，OS CSPRNG 256 bit）在**进程堆内存**中生成 `memorySecret`，同时生成非秘密的 `authorityId`（如 `auth-${randomBytes(6).toString("hex")}`）和诊断指纹 `keyFingerprint = sha256(memorySecret).slice(0, 12)`。
2. **绝不落盘、绝不打印**：`memorySecret` **从不写入任何文件**（不进 `.dsh-graph/`、不进 `.authorities/` 租约文件、不进 `XDG_STATE_HOME`、不进环境变量、不进日志、不进 HTTP 响应或错误文案）。该模式与 `core/service/credentials.ts:12` 中 `WebSessionStore`（`core/service/credentials.ts:333`）「会话秘密存于内存、不落盘、重启即失效」一脉相承；而落盘的 0600 凭据仅限既有的 MCP Bearer token（`core/service/serve.ts:7`、`core/service/credentials.ts:7-10`）。
3. **重启即轮换与作废语义**：
   - 权威进程退出或重启 ⇒ 旧 `memorySecret` 随进程内存销毁 ⇒ 新进程产生全新的 `memorySecret` 与 `authorityId`。
   - 磁盘上残留的旧未消费纸条（`todo/`）在新进程复算 HMAC 时必然失败 ⇒ **一律判定为已作废（`invalidated_by_restart` / `token_mismatch`）**，不再投递给主管，由发起方按需重新发起。
   - 纸条被明确定义为**短暂意图**而非持久队列数据，此取舍经负责人显式裁决接受。
4. **用户可观察表现（禁止静默）**：
   - **Web 看板**：展示 `requests/todo/` 列表时，结合 `.authorities/` 存活租约区分「已失活权威重启作废」与「另一存活权威纸条」；对确认已作废条目显式标灰并显示提示：「`签发服务已重启（权威已轮换），该纸条签名已作废，请重新发起。`」，附「一键清理」按钮。
   - **校验/查询响应**：在返回体中附带 `diagnostics` 计数（`rejected_invalid_token`、`rejected_tampered_hash`、`skipped_live_foreign_authority` 等，仅含原因码与脱敏计数，不含密钥或未验原文），使客户端与用户清晰感知「有纸条因重启作废」。
   - **诊断与事件留痕**：首次检测到某 `request_id` 签名失效时向 stderr 写一行诊断日志（含 `request_id`、`authority.id`、`current_authority_id`、`keyFingerprint`）并在事件流记一次 `request.rejected`（按 `request_id` 去重，避免周期轮询重复刷事件）。

### 5.2 权威作用域：成立形态 vs 不成立形态

**铁律**：纸条的**签发（签 `token`）**与**校验（验 `token`）**必须由**同一个权威进程**承担；两个不同进程各自持有独立内存 secret，**互不承认对方签发的纸条**。

| 运行形态 | 共享同一内存权威？ | 纸条通道状态 | 行为与降级要求 |
|---|---|---|---|
| **① 独立服务 HTTP 形态**：常驻 `goal-graph serve --allow-write`（`core/service/serve.ts:272`、`core/service/server.ts:185`），外部 MCP 客户端按 `scripts/mcp/index.mjs:8`（发包对应 `packages/goal-graph-mcp/lib/index.mjs`）生成的 `--transport http` 配置连入该 `serve`，浏览器访问同一 `serve` 进程的 Web 看板（`core/service/server.ts:5-6`） | **是**（Web API 与 `/mcp` 同进程共享 `RequestAuthority`） | **✅ 成立** | 满足 §9.2 写入前同源接收方门禁后，看板写纸条、HTTP MCP 会话写/消费纸条、hook 凭 Bearer 向同一 `serve` 索取已校验列表，全链路成立 |
| **①b. 零配置 `stdio` + 同进程自启内嵌 Web（g-670）**：`goal-graph mcp`（未传 `--no-web`，且本工作区无存活 runtime 可供复用 ⇒ `started pid=<self>`，`core/service/stdio-mcp.ts`） | **是**（内嵌 Web `RunningService` 与 stdio MCP 在同一进程内共享 `RequestAuthority`） | **✅ 成立** | `ensureWorkspaceWebService` 返回的 `service.requestChannel`（`shape: "shared"`）接入 `mcpCtx.requestChannel`：write 模式 `tools/list` 为 44（11 只读 + 31 写 + 2 纸条）、`--read-only` 为 12（11 + `graph_pending_requests`）；纸条由内嵌 Web 权威签发，stdio MCP 可 `graph_pending_requests` / `claim` / `ack`（身份仍为 `HTTP_MCP_CONSUMER`：`mcp:local-service` / `unknown` / `verified:false` / `trusted-local-bearer`）。复用他人进程 Web（`reused pid=<other>`）或 `--no-web` 不属于此形态，仍按形态 ③ fail-closed |
| **② DSH 插件多会话形态**：多个 DSH 会话运行在同一 DSH 插件实例下（`dsh-graph-host/index.js`） | **是**（插件实例内存天然在同进程各会话间共享） | **✅ 成立（无需 `serve`）** | 不依赖 `goal-graph serve`，与 `docs/g622-local-web-mcp-design.md:11`「新服务不是 DSH 的前置依赖」一致 |
| **③ 纯 `stdio` MCP + 独立 `goal-graph serve` 看板**（或 `goal-graph mcp` 复用了另一 `pid` 的自动 Web 服务，`core/service/stdio-mcp.ts:414` `reused pid=...`） | **否**（`stdio` MCP 子进程与独立 `serve`/外部 Web 进程内存隔离，无共享 secret） | **✅ 可用（g-668 起改为「照写 + 提示」）** | **写入不再以「有无在线接收方」为拒绝条件**：纸条是持久化投递载体，照常落盘 `requests/todo/` 并补 `request.created`；只读接口如实下发 `receiverBound`，UI 提示「已存下，但当前没有在线接收方——请到 TUI 提醒主管提取」。查询侧仍保持 fail-closed（无共享权威时不返回伪空列表） |
| **④ DSH 插件与 `goal-graph serve` 同时运行于同一 `graphRoot`**（或两个同类型独立进程并存） | **否**（各自独立内存 secret、各自维护存活租约） | **隔离运行，不跨权威流通** | 各自只消费本 `authority.id` 签发的纸条；遇到其他仍存活权威的纸条记为 `skipped_live_foreign_authority` 跳过，**严禁仅因实例号不同或年龄超时而删除对方纸条**（见 §11.2） |

> **对 `goal-graph mcp`（`stdio`）自启内嵌 Web 的补充说明（g-668 修订）**：`core/service/stdio-mcp.ts` 在单会话首次启动且未传 `--no-web` 时会在本进程内启动临时 Web（`started pid=${process.pid}`），第二个会话进入同工作区时则 `reused pid=<他人>`。早期设计据此把「纯 `stdio` 形态」整体置为不可用，理由是跨进程的内存隔离会导致「第一个窗口偶尔能用、第二个窗口神秘失效」的**非确定性**行为。
>
> **g-670 修订（同进程自启形态恢复共享权威）**：仅当 `started pid=<self>`（本进程 `owned` 且 `service.requestChannel.shape === "shared"`、规范化 graphRoot 一致）时，把该内嵌 Web 的 `requestChannel` 接入 stdio MCP，纸条工具在此形态真实可用；`reused pid=<other>` 与 `--no-web` 仍无共享权威，保持 fail-closed（不注册纸条工具 / 直接调用返 `request_authority_unavailable` + 可读引导）。不得凭「`webHandle` 存在」误判共享权威成立。
>
> **该论证在 g-668 被负责人裁定推翻**，因为它把这个非确定性误当成了「必须拒写」的代价：
> 1. **纸条是持久化投递载体，不是需要实时握手的消息队列。** 没有接收方 ≠ 丢失，只是延迟送达；而延迟送达是用户**可感知、可补救**的（到 TUI 说一声，让主管自己从 `.dsh-graph` 目录提取）。
> 2. 拒写的代价远大于延迟送达：用户点「定义/润色」「执行/派发」只看到一句 `receiver_not_bound`，纸条连存都没存下，**没有任何可补救的东西**。这正是负责人 2026-12-15 在 `goal-graph mcp` 自启内嵌 Web 场景实际遇到的缺陷。
>
> 因此现口径为：**无在线接收方时照写**（落盘 `todo/` + `request.created`），接收方可用性经只读接口 `receiverBound` 下发供 UI 提示；`hook` / `http-mcp` 的登记、租约、解绑**全部保留**，但只用于选择提示文案，**不再作为写入拒绝条件**。
>
> **仍然保留的拒绝（真错误）**：无共享权威（看板未初始化 / 纯查询形态）⇒ `request_authority_unavailable`；页面指纹缺失 ⇒ `400 missing_root_fingerprint`；指纹不符 ⇒ `409 root_fingerprint_mismatch`。
>
> **插件侧（`dsh-graph-host`）只读诊断的唯一性（g-668 返工 BLOCKER#1）**：`GET /api/dsh-graph/requests` 的
> `supervisorBound` 只由 `gateway.snapshot(workspace)` 提供，而 `snapshot()` 与 `POST` 的写入口共用**同一**
> `supervisorLiveness(root)` 核验（登记的 `supervisor.session` 必须解析到本 root 的 live Agent，且该 Agent
> 不在 `running`）。上一版把同一判定分别写在 `write()` 与另一个**无路由调用**的 `fingerprint()` 里，而 GET 走的
> `snapshot()` 根本没算这个字段 ⇒ GET 恒 `false`、POST 恒 `true`，同一刻给出相反答案，看板在主管真实在线时
> 仍常驻「无在线接收方」。该 `fingerprint()` 副本现已删除；任何「再写一份同样的判定」都会立即被
> `core/tests/requests-g661-real-host.test.ts` 的**真实 HTTP 双态**用例（GET 与 POST 交叉对账）打出红。
>
> ⚠️ 自启内嵌 Web 的「临时性」缺陷**依然存在且未被本目标修复**：该 Web 随首个 stdio 会话退出即销毁，跨进程 `reused` 时两边的内存权威仍互相独立。因此**生产推荐形态仍是** `goal-graph serve --allow-write` + `--transport http`（§5.2 形态 ①）；内嵌 Web 只是「单会话临时看板」的便利形态。

**无共享权威时的显式拒绝文案（拟议；`--no-web` 或 `reused pid=<other>` 形态适用）**：

```json
{
  "ok": false,
  "code": "E_FORBIDDEN",
  "reason": "request_authority_unavailable",
  "message": "纸条通道在纯 stdio MCP 形态下不可用：签发密钥驻留权威进程内存且不落盘，当前 stdio 进程与独立看板进程无共享权威。请改用 `goal-graph serve --allow-write` 启动共享权威，并将外部 MCP 客户端配置切至 `--transport http` 连接同一服务后重试。"
}
```

---

## 6. hook 零密钥、索取式校验与接口契约

### 6.1 核心机制：校验发生在模型看到内容之前

TUI 宿主的 hook 脚本**绝不持有 HMAC secret、绝不直接读 `.dsh-graph/requests/todo/` 文件内容转发给模型**：

1. hook 仅读取环境变量中的既有 MCP Bearer token（默认 `GOAL_GRAPH_MCP_TOKEN`，来源为 `core/service/serve.ts:7` 初始化的 0600 凭据文件，`scripts/mcp/index.mjs:17`），并在**本地独立计算**当前工作区的规范化 `expected_root_fp`（**强制必填，不得省略**）；
2. hook 向同一 `goal-graph serve` 权威进程发起本地 loopback HTTP 请求；
3. 权威进程完成全部机械校验（传输边界 → Bearer 鉴权 → 必填 `expected_root_fp` 同源比对 → 登记同源接收方心跳 → 扫描 `todo/` → 校验文件名前缀与 `created_at` UTC 分钟一致 + `content_hash` 复算 + `timingSafeEqual(HMAC)` → 与事件流对账去重 → 按 `created_at` 毫秒时间戳 + `<shortHash>` 稳定排序）；
4. 仅将**全部校验通过的结构化 frontmatter 摘要**返回给 hook（**绝不包含未签名 Markdown 正文**）；不匹配的纸条（伪造、篡改、重启作废、异源权威）**绝不返回、绝不转发给主管模型**，不消耗主管上下文。

### 6.2 HTTP 端点形态与鉴权隔离

**关键架构约束**：`core/service/server.ts:9-13,296-312` 明确规定 `/api/*` **一律拒绝 Bearer 凭据**（确保 MCP token 永不升格为 `human:web` Web 会话/审批权）。因此 hook 与 HTTP MCP 客户端使用的 Bearer 鉴权接口**绝不能**挂在 `/api/*` 下，而应挂在 `/mcp/` 命名空间下，复用 `POST /mcp` 的同一认证边界（`core/service/server.ts:259-278`）：

- **hook 索取已验待办路由**：`GET /mcp/requests/pending?expected_root_fp=<16 hex>&limit=<1..20>`
  - **`expected_root_fp` 为强制必填项**（16 位小写 hex，由调用方从当前工作区独立计算；缺失或格式错误返回 `400 E_INPUT`，与权威不符返回 `409 E_INPUT`）；
  - 仍经过 `hasTokenLikeParam`（`core/service/mcp.ts:140`）拒绝任何 URL query 凭据参数；
  - 传输边界与 `/mcp` 相同，先过 `checkRequestBoundary`（`core/service/server.ts:215`，仅 loopback + Host/Origin 白名单）；
  - 鉴权仅接受 `Authorization: Bearer <GOAL_GRAPH_MCP_TOKEN>`，经 `credentials.verify(bearer)` 校验（`core/service/server.ts:266`）。校验且同源比对通过后，权威顺带刷新 `ReceiverRegistry` 中该 `channel: "hook"` 的同源活跃租约。
- **Web 看板发起/清理纸条路由**（走既有 Cookie 边界）：`POST /api/dsh-graph/requests` 与 `DELETE /api/dsh-graph/requests/<id>`（仅认 `human:web` HttpOnly Cookie + 同源 `Origin`，见 `core/service/server.ts:313-319` 与 `core/service/web-routes.ts:10-12`，同样拒绝 Bearer；`POST` 写入前必过 §9.2 写入前可达性与同源门禁）。

### 6.3 请求/响应与拒绝文案示例（拟议）

**成功响应（HTTP 200）**：

```json
{
  "ok": true,
  "root_fingerprint": "a1b2c3d4e5f60718",
  "authority_id": "auth-9c4f1e2a0b7d",
  "consumer_auth_basis": "trusted-local-bearer",
  "consumer_session_verified": false,
  "pending": [
    {
      "id": "202612091204.7d831290a9e5d06e",
      "created_at": "2026-12-09T20:04:15.382+08:00",
      "source": {
        "harness": "web-board",
        "session_id": "unknown",
        "actor": "human:web",
        "verified": false,
        "auth_basis": "web-session-cookie"
      },
      "target": { "goal": "g-657", "action": "dispatch", "payload": { "task_type": "fix", "card": null } },
      "reason": "用户在看板点击派发，希望主管评估并启动执行。"
    }
  ],
  "diagnostics": {
    "rejected_invalid_token": 0,
    "rejected_tampered_hash": 0,
    "skipped_live_foreign_authority": 0
  }
}
```

**典型拒绝响应与文案（错误码严格沿用 `core/service/queries.ts:24-31` 的 7 个稳定 `ServiceErrorCode`；现行 `core/service/server.ts:201-205` 的 `noteReject` 仅更新内存计数与 `audit` 行、不写 `events.jsonl`，下表中对纸条端点 401 追加 `request.consume_denied` 为本次拟议新增扩展）**：

| 场景 | HTTP 状态码 | `code`（`ServiceErrorCode`） / `reason` | 拒绝文案 | 留痕动作 |
|---|---|---|---|---|
| 缺 Bearer 或 Bearer 错误（指向 `GET /mcp/requests/pending` 或 `/mcp` 纸条工具消费请求） | `401` | `E_FORBIDDEN` / `mcp_unauthorized` | `未认证：请提供合法的 Authorization: Bearer <GOAL_GRAPH_MCP_TOKEN>` | 除调用既有 `noteReject("mcp_unauthorized")`（`core/service/server.ts:201-205,274`）外，**向 `events.jsonl` 追加 `request.consume_denied`**（`reason: "mcp_unauthorized"`, `endpoint`, `token_present: boolean`，**绝不记录任何 token 原文或前缀**；同类原因每 **10 秒**滑动窗口限频落盘 1 条并附 `suppressed_count` 防刷爆）；不触碰纸条文件 |
| URL query 携带 token（指向纸条端点或 `/mcp` 纸条工具） | `401` | `E_FORBIDDEN` / `mcp_query_token_forbidden` | `MCP 端点不接受 URL query 凭据参数` | 除调用既有 `noteReject("mcp_query_token_forbidden")`（`core/service/server.ts:201-205`）外，**向 `events.jsonl` 追加 `request.consume_denied`**（`reason: "mcp_query_token_forbidden"`, `endpoint`, `token_present: true`，零 token 脱敏 + 10 秒滑动窗口限频并附 `suppressed_count`）；不触碰纸条文件 |
| 省略 `expected_root_fp` 或格式非法 | `400` | `E_INPUT` / `missing_root_fingerprint` | `缺少必填参数 expected_root_fp：调用方必须基于当前工作区独立计算 16 位规范化 graphRoot 指纹` | stderr 诊断日志 |
| `expected_root_fp` 与权威不符 | `409` | `E_INPUT` / `root_fingerprint_mismatch` | `graphRoot 不一致：调用方指纹 <exp>，当前权威指纹 <act>（<canonicalGraphRoot>），拒绝读/写纸条` | stderr 诊断日志（绝不返回空待办列表） |
| ~~写入前未检测到同源活跃接收方~~ | ~~`409` / `receiver_not_bound`~~ | **g-668 已移除**：不再拒写 | 改为 **200 + 照常落盘**，响应体与只读诊断带 `receiverBound: false`；UI 提示「纸条会存下来，但当前没有在线接收方——请到 TUI 里提醒主管从 `.dsh-graph` 目录提取纸条」 | 照常写 `request.created`；接收方可用性只做提示，不落事件 |
| 单个纸条 HMAC 不匹配 / 哈希或时间前缀篡改 | （该条过滤，其余合法项返回 `200`） | 内部原因：`token_mismatch` / `hash_mismatch` / `timestamp_prefix_mismatch` | stderr：`[requests] reject id=<id> reason=<reason> authority=<aid> current=<cid>` | 事件流按 `request_id` 去重写一次 `request.rejected` |
| DSH 插件内非主管会话调用消费/领用/结单 | `403`（或插件工具拒绝） | `E_FORBIDDEN` / `supervisor_session_mismatch` | `消费被拒：仅当前主管会话（supervisor.session=<expected>）可领用或回写纸条，当前会话为 <actual>` | 事件流写入 `request.consume_denied`（含 `request_id`、`caller_session`、`expected_supervisor`） |

---

## 7. 授权模型、信任边界校准、子代理裁剪与三宿主实测结论

### 7.1 非对称写侧与双轨消费侧授权模型（含 2026-12-10 负责人裁决）

1. **写侧授权边界（按能力裁剪收紧后的最终口径）**：
   - 写权限以**「持有合法 MCP token（HTTP 权威形态）/ 持有 goal-graph 纸条签发工具（DSH 非子代理会话或 Web `human:web` 看板）」**为界。
   - 任何具备该能力的非子代理会话/harness/看板均可写纸条，主管**一视同仁读取与回复**。
   - **子代理明确排除在外**：子代理直接向主代理回报，不得通过纸条通道反向指挥主管。
2. **消费侧双轨授权口径（遵循 2026-12-10 负责人裁决：单机默认信任可写 `.dsh-graph/` 目录的本地主体）**：
   - **轨道 A —— DSH 插件侧（具备运行时强确认 `sessionId`）**：
     - 领用（`todo → doing`）与结单（`doing → done`）继续严格校验 `callerSessionId === readSupervisorSession(root)`（`core/ops.ts:702`）；且提交时强制采用固定双锁序 **`withLocalLock(root, "requests", ...)` → `withLocalLock(root, "project.yaml", ...)`**，在双锁保护下原子完成 `readSupervisorSession(root)` 核验与事件追加，与 `writeSupervisorSession`（`core/ops.ts:719-725` 仅持 `"project.yaml"` 锁、绝不反向申请 `"requests"` 锁）完全互斥且无死锁，彻底消除主管切换 TOCTOU 授权竞态。
     - 非主管会话尝试消费 ⇒ 明确返回 `E_FORBIDDEN` 可读拒绝文案并写 `request.consume_denied` 事件，禁止静默失败。
     - 事件与响应标注真实会话：`session_id: "<realSessionId>"`、`verified: true`、`auth_basis: "dsh-session-bound"`。
   - **轨道 B —— 独立本地 HTTP MCP 侧（`goal-graph serve`）**：
     - `core/service/write-commands.ts:64-70` 的 `MCP_WRITE_ACTOR = "mcp:local-service"` 是**固定通道 actor，不是唯一会话 ID**；当前 HTTP MCP 协议层不携带宿主内部会话 ID。
     - 依据 2026-12-10 负责人裁决，单机场景下默认信任可写 `.dsh-graph/` 目录的本地主体，**不收紧为「因协议层无法识别唯一主管会话 ID 而 fail-closed 拒绝消费」**：持合法本地 MCP Bearer token（经 `credentials.verify(bearer)` 核验）即可在本地信任边界内领用与结单同一 `serve` 权威签发的纸条；**无合法 Bearer（缺失、错误或置于 URL query）的纸条消费/查询请求一律返回 `401 E_FORBIDDEN` 可读文案，除调用既有 `noteReject`（`core/service/server.ts:201-205`）外，还须向 `events.jsonl` 追加脱敏且 10s 限频的 `request.consume_denied` 事件（拟议新增，绝不记录 token 原文或前缀）**。
     - **诚实审计铁律**：独立 HTTP MCP 消费产生的所有响应、`request.claimed` / `request.acked` 事件与 `done/` 人读回执，必须如实标注 **`session_id: "unknown"`、`verified: false`、`auth_basis: "trusted-local-bearer"`**，绝不把 `mcp:local-service` 冒充为已验证的唯一主管会话 ID，也绝不将 `unknown` 误标为 `verified: true`。
     - **跨权威边界保护**：由于独立 `serve` 权威与 DSH 插件权威各自持有独立内存 secret 与 `authority.id`（§5.2），独立 HTTP MCP 只能消费同一 `serve` 权威签发的纸条，不会越界消费 DSH 插件主管的纸条。
3. **为何该边界仍确保纸条永不自动执行、不绕过 `core/service/mcp.ts:211` 与 Human Gate**：
   - **永不自动执行**：纸条只是待办意图，写入 `todo/`、领入 `doing/` 或结单 `done/` 均只更新纸条状态机，**不会自动触发任何子代理创建、代码修改或目标状态跃迁**；是否据此派发、如何派发或直接拒绝，**100% 由主管自主判断**。
   - **工具面与 Human Gate 零放宽**：外部 MCP 服务端在任何写模式下仍**根本不注册** `graph_start_attempt`、`graph_resolve_accept`，且 `graph_transition` 仍拒绝 `to=delivered`（`core/service/mcp.ts:126,210-211`；`core/service/write-commands.ts:80-102`）。
   - **审批权不升格**：MCP Bearer token 仍被 `/api/*` 一律拒绝（`core/service/server.ts:302-312`），不能伪造 `human:web` 审批；反过来 Web 看板用户点「派发」只是留纸条请主管评估，同样不越过主管侧执行边界。
   - **来源不可伪装**：`source.actor`、`source.harness`、`source.auth_basis` 与 `source.verified` 一律由权威进程按认证通道写入，客户端参数中注入 `actor`/`human`/`approval`/`token` 会被 `RESERVED_PARAM_KEYS` 直接拒绝（`core/service/mcp.ts:200-202,296`）；无法确认会话 ID 时强制写 `session_id: "unknown"` + `verified: false`。

### 7.2 子代理能力裁剪原则

沿用本项目既有安全模型 —— **「不提供能力」优于「运行时靠模型自律拦截」**：
- 独立服务既有先例：`core/service/mcp.ts:126` 写模式关闭时，写工具名根本不注册进 `tools/list`。
- DSH 插件既有先例：`dsh-graph-host/index.js:13171-13225` 通过 `ctx.on("agent/created", ({ agent }) => agent.ctx.tools.restrict({ deny }))` 实现会话级工具面真裁剪（量测口 `ctx.tools.schemas(agent)`）。未来落地纸条工具时，DSH 插件在 `agent/created` 中识别子代理会话，将纸条签发/消费工具（或按角色受限的 `graph_*` 工具）从子代理可见面真正移除。
- 外部 TUI 宿主侧：目标是在宿主派发子代理的配置中**不向子代理暴露 `goal-graph` MCP 工具**（且不向子代理环境注入 `GOAL_GRAPH_MCP_TOKEN`），使子代理既拿不到签发接口（算不出内存 HMAC），手写 `.dsh-graph/requests/todo/` 文件也会被权威的 HMAC 校验直接丢弃。

### 7.3 三宿主实测结论（Claude Code / Codex / Kimi）

> **实测口径**：遵循仓库既有验证纪律（参照 `plugins/codex/INSTALL.md` §9 与 `plugins/opencode/INSTALL.md` §8），**仅将本机实际执行并含负向对照的结论记为已实测**；本机无在线 LLM 上游或未安装 CLI 的项目一律明标 **`UNVERIFIED`**，绝不假设支持。
> **现状核实**：检查本基线 `plugins/claude-code/.mcp.json`、`plugins/codex/.mcp.json`、`plugins/opencode/opencode.json` 及各 `.claude-plugin/plugin.json`，三份既有插件定义目前**均无** `allowedTools` / `disallowedTools` / `permissions` / `tools` 或 hooks 配置（且仓库 `plugins/` 下无 Kimi 插件目录）。

| 宿主 | 本机环境与版本 | 已实测项（含负向对照证据） | 配置写法（拟议 / Schema 级） | 仍标 `UNVERIFIED` 的边界（列为外部接入前置条件） |
|---|---|---|---|---|
| **Claude Code** | 已安装：`2.1.332`（`node .../claude-code/cli-wrapper.cjs --version`） | ① `--help` 确认存在 `--agents <json-or-file>`、`--disallowedTools`、`--strict-mcp-config`、`--mcp-config`。<br>② 本地 `--bare --agents ... --print "hi"` 在登录前即执行 Zod schema 校验，**负向对照**：传 `disallowedTools: 123` 报错 `expected array, received number`；传 `mcpServers: 123` 报错 `expected array, received number`；传 `tools: 123` 报错 `expected array, received number`；缺 `prompt` 报错 `expected string, received undefined`。<br>③ **正向对照**：传 `{"worker":{"description":"test","prompt":"work","disallowedTools":["mcp__goal-graph__*"],"mcpServers":[]}}` 通过 schema 校验进入认证阶段（输出 `Not logged in · Please run /login`）。<br>④ 二进制符号确认含 `disallowedTools`、`mcpServers`、`hooks.json`、`PreToolUse`、`PostToolUse`、`UserPromptSubmit`、`Stop`、`SubagentStart`、`SubagentStop`。 | 两种候选写法：<br>1) `.claude/agents/worker.md` frontmatter 或 `--agents` JSON 显式声明 `disallowedTools: ["mcp__goal-graph__*"]` 与 `mcpServers: []`；<br>2) `claude agents` / 独立后台会话可用 `--strict-mcp-config` 不加载 `goal-graph`。 | **`UNVERIFIED`**：本机未登录在线 LLM 上游，未能在真实会话中通过 `Agent` 工具派发自定义子代理并观测运行时工具列表确认 `mcp__goal-graph__*` 确实被移除（特别是通配符 `mcp__goal-graph__*` 在子代理 `disallowedTools` 中的匹配语义、`mcpServers: []` 是否阻断继承父会话插件 MCP，以及 hooks 回合注入协议，均须在线真机实测确认）。 |
| **Codex** | 已安装：`codex-cli 0.166.0`（`/home/miuzel/.local/bin/codex`） | ① `codex features list` 确认 `hooks = stable (true)`、`multi_agent = stable (true)`。<br>② 会话级 MCP 禁用与工具裁剪：**负向对照** `codex app-server --strict-config --print-startup-config` 对 `[mcp_servers.goal-graph] definitely_unknown_mcp_key = true` 报错退出（exit 1, JSON-RPC `-32600`）；**正向对照**接受 `enabled = false` 与 `disabled_tools = ["graph_create_goal"]`。<br>③ 运行时 `codex app-server --stdio` 的 `mcpServerStatus/list` 对照：`enabled = false` 时 `tools: {}, toolsError: null`（不拉起不握手）；`enabled = true` 时真实拉起并进入 MCP 握手。<br>④ **关键负向对照**：对 `[agents.worker]` 内未知键及 `config_file = "worker.toml"` 内未知键，`--strict-config --print-startup-config` **均未校验**（仍返回 exit 0），说明启动期配置检查不覆盖子代理 `config_file`。<br>⑤ 原生二进制字符串含 `hooks.json`、`config_file`、`enabled_tools`、`disabled_tools`、`PreToolUse`、`PostToolUse`、`UserPromptSubmit`、`SessionStart`、`SubagentStart`、`SubagentStop`、`Stop`。 | 候选写法（`~/.codex/config.toml` + `worker.toml`）：<br>`[agents.worker]`<br>`description = "执行子代理"`<br>`config_file = "worker.toml"`<br>并在 `worker.toml` 中写：<br>`[mcp_servers.goal-graph]`<br>`enabled = false`（或 `disabled_tools = [...]`） | **`UNVERIFIED`**：① `[agents.<role>] config_file` 在真实 `spawn_agent` 运行时是否真正生效并禁用/裁剪父会话的 `goal-graph` MCP 工具；② 通过 `codex plugin add goal-graph@goal-graph` 安装的插件级 MCP 服务器能否被子代理 `worker.toml` 中的 `[mcp_servers.goal-graph] enabled = false` 覆盖禁用；③ Codex `hooks.json` 字段路径与回合注入协议。以上三项均须在线真机实测。 |
| **Kimi**（`kimi` / `kimi-code`） | **本机未安装**（`which kimi kimi-code` 无结果，全路径搜索无命中；仓库 `plugins/` 无 Kimi 目录） | 无（未安装 CLI，无法执行任何本地探针） | **不可给出来源未经核实的配置写法** | **全部 `UNVERIFIED`**：子代理限制 MCP 工具面支持度、配置语法、原生 hooks 支持度与事件名**均未核实**，不得假设支持。 |

> **工程结论**：上述三宿主的运行时子代理 MCP 裁剪证据与外部 hooks 回合注入协议，均作为**外部宿主接入的前置验证条件**；在获得在线真机证据之前，不得在文档或 UI 中宣称外部 TUI 宿主已完全封堵「子代理经继承 MCP 工具代签纸条」路径（仍由「纸条永不自动执行 + 主管自主判断 + Human Gate 保留」托底）。

---

## 8. 唤起、轮询策略与无 hooks 兜底

### 8.1 TUI 宿主：经 hook 轮询（显式报障、零密钥与宿主差异化配置）

#### 8.1.1 通用零密钥 hook 辅助脚本规范（拟议，禁止吞错与禁止将错误正文注入模型）

hook 脚本不接触 `.dsh-graph/requests/` 文件、不持有签名 secret，且**必须**：
1. 在本地独立计算当前工作区的规范化 `expected_root_fp`（缺失时直接报错，不得省略）；
2. 明确区分 **「无待办（正常空退出）」**、**「401 未授权」**、**「409 根不匹配」**、**「连接失败/服务不可达」** 与 **「其他异常」**；
3. **异常绝不吞成 `exit 0`**（写明诊断到 stderr 与本地诊断日志并返回明确非零退出码），且 **stdout 保持完全为空**，**绝不将任何 HTTP 错误正文或堆栈注入模型上下文**；
4. 仅在 HTTP `200` 且 `pending` 非空时，将权威返回的结构化字段按**字符硬限**渲染为紧凑待办摘要输出到 stdout（单条 `reason` 截断上限 **100 字符**，单条摘要硬限 **240 字符**，单次上限 **5 条**，单轮注入总长硬限 **1,400 字符**）。

```bash
#!/usr/bin/env bash
# 拟议示例脚本（当前未实现）：零密钥 + 必填本地 root 指纹 + 显式错误分层（绝不吞错、绝不把错误正文写进 stdout）
set -euo pipefail

: "${GOAL_GRAPH_SERVE_URL:=http://127.0.0.1:7788}"
: "${GOAL_GRAPH_MCP_TOKEN:?[goal-graph-hook] 缺少 GOAL_GRAPH_MCP_TOKEN（对应 serve 0600 凭据）}"
LOG_FILE="${XDG_RUNTIME_DIR:-/tmp}/goal-graph-request-hook.log"

log_err() {
  local line="[goal-graph-hook $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"
  printf '%s\n' "$line" >&2
  printf '%s\n' "$line" >> "$LOG_FILE" 2>/dev/null || true
}

# 1. 本地独立计算当前工作区的规范化 root 指纹（不得省略，绝不从服务端反查回传）
#    始终基于当前 $PWD（及可选自定义目录名）实时计算；禁止通过静态环境变量跳过本地求值
FP_ARGS=(--cwd "$PWD")
if [ -n "${GOAL_GRAPH_DIR_NAME:-}" ]; then
  FP_ARGS+=(--graph-dir-name "$GOAL_GRAPH_DIR_NAME")
fi
ROOT_FP="$(goal-graph root-fingerprint "${FP_ARGS[@]}" 2>/dev/null || true)"
if ! [[ "$ROOT_FP" =~ ^[0-9a-f]{16}$ ]]; then
  log_err "无法从当前工作区计算合法的 16 位 expected_root_fp（cwd=$PWD），中止轮询"
  exit 10
fi

# 2. 节流冷却（最小 15s；仅在 HTTP 200 且 JSON 结构校验通过后再刷新时间戳，避免畸形响应掩盖后续重试）
STAMP="${XDG_RUNTIME_DIR:-/tmp}/gg-req-hook-${ROOT_FP}.ts"
NOW="$(date +%s)"
if [ -f "$STAMP" ] && [ $((NOW - $(cat "$STAMP" 2>/dev/null || echo 0))) -lt 15 ]; then
  exit 0
fi

# 3. 发起本地 loopback 请求，分离 body 与 HTTP status（禁止 || exit 0 吞错）
TMP_BODY="$(mktemp)"
trap 'rm -f "$TMP_BODY" "${TMP_BODY}.err"' EXIT
CURL_RC=0
HTTP_CODE="$(curl -sS --max-time 1.5 -o "$TMP_BODY" -w '%{http_code}' \
  -H "Authorization: Bearer ${GOAL_GRAPH_MCP_TOKEN}" \
  "${GOAL_GRAPH_SERVE_URL}/mcp/requests/pending?expected_root_fp=${ROOT_FP}&limit=5" 2>"${TMP_BODY}.err")" || CURL_RC=$?

if [ "$CURL_RC" -ne 0 ]; then
  log_err "连接权威服务失败（url=${GOAL_GRAPH_SERVE_URL}, curl_rc=${CURL_RC}, detail=$(tr '\n' ' ' < "${TMP_BODY}.err" | head -c 160)）"
  rm -f "${TMP_BODY}.err"
  exit 13
fi
rm -f "${TMP_BODY}.err"

# 4. 严格按 HTTP 状态码分流；异常一律仅写 stderr/日志，stdout 保持空白（不污染模型上下文）
case "$HTTP_CODE" in
  200)
    # 不在此处提前刷新 $STAMP，待下方完成 JSON 结构合法性校验后再刷新
    ;;
  401)
    log_err "HTTP 401 未授权：GOAL_GRAPH_MCP_TOKEN 无效或与当前 serve 不匹配"
    exit 11
    ;;
  409)
    log_err "HTTP 409 root 同源校验失败：本地 expected_root_fp=${ROOT_FP} 与 ${GOAL_GRAPH_SERVE_URL} 指向的 graphRoot 不一致"
    exit 12
    ;;
  *)
    log_err "HTTP ${HTTP_CODE} 异常响应：权威服务拒绝或内部错误（详情不注入模型上下文）"
    exit 14
    ;;
esac

# 5. 校验 HTTP 200 JSON 合法性 → 刷新冷却时间戳 → 汇报作废/篡改诊断 → 仅 pending 非空时渲染摘要到 stdout
node -e '
  const fs = require("node:fs");
  const [bodyPath, stampPath, nowStr, logPath] = process.argv.slice(1);
  const writeDiag = (msg) => {
    const line = `[goal-graph-hook ${new Date().toISOString()}] ${msg}\n`;
    process.stderr.write(line);
    try { fs.appendFileSync(logPath, line); } catch {}
  };
  let d;
  try {
    d = JSON.parse(fs.readFileSync(bodyPath, "utf8"));
  } catch {
    writeDiag("HTTP 200 响应 JSON 解析失败（未刷新冷却时间戳）");
    process.exit(15);
  }
  if (!d || d.ok !== true || !Array.isArray(d.pending)) {
    writeDiag("HTTP 200 响应结构异常（未刷新冷却时间戳）");
    process.exit(15);
  }
  // 仅在 HTTP 200 且 JSON 结构合法后刷新 15s 冷却时间戳
  try { fs.writeFileSync(stampPath, nowStr); } catch {}
  const diag = d.diagnostics && typeof d.diagnostics === "object" ? d.diagnostics : {};
  const invalidated = Number(d.invalidated_count ?? diag.rejected_invalid_token ?? 0) || 0;
  const rejected = Number(d.rejected_count ?? diag.rejected_tampered_hash ?? 0) || 0;
  if (invalidated > 0 || rejected > 0) {
    // 不吞重启作废/篡改诊断：写入 stderr 与日志，但保持不向 stdout 注入异常噪点
    writeDiag(`检测到 ${invalidated} 条因权威重启作废 / ${rejected} 条校验被拒的纸条，请由发起方重发`);
  }
  if (d.pending.length === 0) process.exit(0); // 无待办：stdout 保持空白正常退出
  const shown = d.pending.slice(0, 5);
  const lines = shown.map((r) => {
    const reason = String(r.reason ?? "").replace(/\s+/g, " ").slice(0, 100);
    const line = `- [${r.id}] goal=${r.target?.goal ?? "-"} action=${r.target?.action} from=${r.source?.harness}/${r.source?.actor}: ${reason}`;
    return line.slice(0, 240);
  });
  const extra = d.pending.length > 5 ? `\n（其余 ${d.pending.length - 5} 条请调用 graph_pending_requests 查看）` : "";
  const out = `[goal-graph 待办纸条 ${d.pending.length} 条（已由权威进程校验）]\n${lines.join("\n")}${extra}\n请主管自主判断是否领用处理。`;
  process.stdout.write(out.slice(0, 1400) + "\n");
' "$TMP_BODY" "$STAMP" "$NOW" "$LOG_FILE"
```

#### 8.1.2 Claude Code 挂载点与示例配置（拟议，回合注入协议标 `UNVERIFIED`）

- **配置载体差异**：Claude Code 使用 `.claude/settings.json` 或插件 `hooks/hooks.json`，支持 `UserPromptSubmit` 与 `Stop`（可选低频 `PostToolUse`）挂载。
- **示例片段（`.claude/settings.json` 或 `plugins/claude-code/hooks/hooks.json`，拟议）**：

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "goal-graph request-hook-poll --host claude-code --timeout-ms 1500",
            "timeout": 3
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "goal-graph request-hook-poll --host claude-code --timeout-ms 1500 --min-interval-sec 15",
            "timeout": 3
          }
        ]
      }
    ]
  }
}
```

- **`UNVERIFIED` 前置验证项**：Claude Code 2.1.332 二进制已确认含 `hooks.json` / `UserPromptSubmit` / `Stop` 符号，但本机离线未跑通真机回合，以下三项标 **`UNVERIFIED`** 并列为外部接入前置条件：① `UserPromptSubmit` / `Stop` 的精确回合注入协议（stdout 纯文本 vs JSON `hookSpecificOutput.additionalContext`）；② 非零退出码（11/12/13）在 Claude Code 中的告警呈现与是否阻塞用户输入；③ `Stop` hook 在有待办时如何避免反复重入死循环。

#### 8.1.3 Codex 挂载点与差异化示例配置（拟议，Schema 与回合注入协议标 `UNVERIFIED`）

- **配置载体差异**：与 Claude Code 的 `.claude/settings.json` 不同，Codex 使用 `~/.codex/config.toml` 开启 `hooks` feature 开关（`codex-cli 0.166.0` 已实测 `hooks = stable (true)`，默认已启用），并通过 Codex 侧 `hooks.json` 声明命令式 hook（二进制已确认含 `hooks.json` 与 `UserPromptSubmit`、`Stop`、`SessionStart` 事件符号）。
- **拟议配置片段 1（`~/.codex/config.toml`，MCP 切至 HTTP 形态 + 保持 hooks 开启）**：

```toml
# 拟议样例（当前未实现）：与 goal-graph serve 共享内存权威
[features]
hooks = true

[mcp_servers.goal-graph]
url = "http://127.0.0.1:7788/mcp"
bearer_token_env_var = "GOAL_GRAPH_MCP_TOKEN"
```

- **拟议配置片段 2（Codex `hooks.json` 草案，字段路径与注入协议标 `UNVERIFIED`）**：

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "type": "command",
        "command": "goal-graph request-hook-poll --host codex --timeout-ms 1500",
        "timeout": 3
      }
    ],
    "Stop": [
      {
        "type": "command",
        "command": "goal-graph request-hook-poll --host codex --timeout-ms 1500 --min-interval-sec 15",
        "timeout": 3
      }
    ]
  }
}
```

- **`UNVERIFIED` 前置验证项**：本机离线未跑通 Codex 真机回合，以下四项标 **`UNVERIFIED`** 并列为外部接入前置条件：① Codex `hooks.json` 的精确存放路径（`~/.codex/hooks.json` vs 项目 `.codex/hooks.json`）与嵌套 schema 结构；② stdout/JSON 回合上下文注入协议；③ 非零退出码的诊断展示行为与 `Stop` 防重入语义；④ §7.3 中 `[agents.<role>] config_file` 在真实 `spawn_agent` 时禁用/裁剪 `goal-graph` MCP 工具的有效性。

#### 8.1.4 Kimi 宿主

- 本机未安装 CLI，hooks 支持度与子代理 MCP 工具裁剪均标 **`UNVERIFIED`**（见 §7.3），直接按 §8.3 无 hooks 兜底方案运行。

### 8.2 DSH 插件：一轮结束后轮询与空闲退避策略

DSH 插件拥有宿主运行时事件面，**不需要**外部 shell hook，也不依赖 `goal-graph serve`：

1. **核心触发点（一轮结束后）**：复用 `dsh-graph-host/index.js:2558-2571` 的 `onEvent("agent/status", payload)` 监听当前主管会话（`agent.session.id === readSupervisorSession(root)`）从 `running` 转为 `idle` 的瞬间。
2. **「不宜太频繁」的量化口径**：
   - **活跃期间禁轮询**：主管处于 `running` 状态时**不扫描、不打断**，避免干扰正在进行的工具调用或思考流。
   - **回合结束防抖 + 硬冷却下限**：`running → idle` 后延迟 **`2s`** 执行一次检查（合并连续工具子回合抖动）；相邻两次磁盘扫描之间强制保留 **`15s` 最小冷却下限**（硬红线，禁止 1–5s 高频轮询）。
   - **持续空闲指数退避**：若主管停留在 `idle` 状态且无新纸条，后台定时器按 **`30s → 60s → 120s → 300s`**（上限 5 分钟）逐级退避，极大降低空闲态磁盘与 CPU 开销。
   - **同进程零延迟唤醒优化（不破坏退避原则）**：当 DSH 内另一个会话调用纸条写工具落盘时，因为与主管同属一个 DSH 插件进程，写操作完成后可在内存直接标记 `dirty = true` 并复位退避计时；若主管当前已处于 `idle` 且已过 `2s` 防抖窗口，则立即安排一次投递，无需傻等 300s，也无需高频扫盘。
3. **投递通道与防重入**：
   - 复用 `dsh-graph-host/index.js:4970` 的 `agent.send(message, "next-turn", true)` 投递紧凑待办摘要（与 `care` 维护队列对齐，单次最多投递 **5 条**，总长硬限 **1,400 字符**；已投递且仍在 `todo/` 的 `request_id` 记录 `lastNotifiedAt`，同一纸条在未变动时至少间隔 **10 分钟**才提醒一次，防止空转刷屏）。

### 8.3 无 hooks 宿主与「用户完全不知道有待办」最坏情况兜底

当宿主不支持 hooks（如 Kimi 现状或用户禁用 hooks），但已通过 `--transport http` 连入 `goal-graph serve` 时，采用三层退路：

1. **显式拉取与消费工具（拟议新增）**：在 MCP 工具面新增 `graph_pending_requests`（只读查询已校验待办列表，返回完整已验结构化字段）与精简写工具 `graph_request_action`（合并 `claim`/`ack`），均绑定权威校验与本地 `expected_root_fp` 核验。**`clean` 不属于智能体工具面**（见 §11.1：删除是用户侧操作）；**`graph_create_request` 已撤除**（负责人 2026-12-15：它只能写到 serve 自身的 graphRoot，等于给自己留纸条、易死循环；纸条暂留作 goal-graph 内部投递，签发走看板 UI/`POST /api/dsh-graph/requests`）。
2. **既有只读工具附带极轻待办摘要**：在高频入口工具（`graph_board`、`graph_list_goals`、`graph_query_goal`）的 JSON 返回体顶部，**仅当 `pending_count > 0` 时**附加 `_pending_requests` 摘要字段（`pending_count === 0` 时完全省略该键）：
   ```json
   "_pending_requests": {
     "count": 2,
     "oldest_age_sec": 45,
     "items": [
       { "id": "202612091204.7d831290a9e5d06e", "goal": "g-657", "action": "dispatch", "from": "web-board" }
     ],
     "hint": "调用 graph_pending_requests 查看完整理由并自主决定是否领用"
   }
   ```
3. **双阶段人工兜底（与 §9.2 写入前门禁及 `ReceiverRegistry` 严格衔接，零语义脱节）**：
   - **阶段一 —— 写入时的接收方提示（无有效同源接收方绑定 / 纯 `stdio` / HTTP MCP 会话已断开或超时过期 / 无已登记主管）**：
     - **g-668 起不拦截**：纸条照常落盘 `requests/todo/` 并补 `request.created`，接口返回 `200` 且带 `receiverBound: false`；
     - 看板**立即**在纸条 chip 与面板上如实提示「纸条会存下来，但当前没有在线接收方——请到 TUI 里提醒主管从 `.dsh-graph` 目录提取纸条」，并提供连接诊断（当前 `root_fingerprint`、`ReceiverRegistry` 最近活跃状态）；
     - 理由见 §5.2：「没有接收方」只是延迟送达，用户可补救；把它做成拒写会让用户连纸条都存不下。
   - **阶段二 —— 写入后等待兜底（无 hooks，但原生 HTTP MCP 客户端已建立有效同源长空闲会话绑定，纸条已成功落盘 `todo/`）**：
     - 浏览器看板绝不假装「已送达执行」，而是在纸条落盘 `todo/` 后真实展示状态流转与等待时长（如：`已投递至 todo/ · 等待主管查收（已等待 1m 20s）`）；
     - 当该纸条停留 `todo/` 超过 **60 秒**仍未被领入 `doing/`（无 hooks 且主管尚未再次调用任何 `graph_*` 工具）时，看板弹出明确提示条，说明原因（「当前宿主未启用 hooks 或主管尚未轮询」）并提供**一键复制唤起短句**（如：`请调用 graph_pending_requests 查收我刚在看板提交的待办纸条`）以及连接诊断入口。

### 8.4 对提示词体积与工具 Schema Token 成本的评估

> **计量口径说明**：由于代码层不内置特定模型 tokenizer，所有**可执行硬上限均按字符数/条数强制截断**；下表中的 token 数值均为按中英文混合文本给出的**体积估算值**（非精确 token 硬限额）。

| 成本项 | 代码层硬限（可执行） | 估算 Token 开销 | 控制策略 |
|---|---|---|---|
| **新增 MCP 工具 Schema**（每轮随 `tools/list` 注入） | 新增工具数硬控 **≤ 2 个**（`graph_pending_requests` + 合并 `claim`/`ack` 的 `graph_request_action`；`clean` 不给智能体；`graph_create_request` 已撤除），单工具 description ≤ 120 字符 | 写模式看板基础工具 42 个（11 只读 + 31 写），加纸条工具后 44 个（自启内嵌 Web stdio / `serve --allow-write` 实测；`plugins/codex/skills/goal-graph/SKILL.md` 已同步）。新增 2 个工具约 **+260 ~ +420 tokens / 轮**（只读 `serve` / `mcp --read-only` 仅暴露 `graph_pending_requests`，约 **+90 ~ +120 tokens / 轮**） | 合并同族操作、保持单句 description；禁止在 schema 描述中堆砌长示例 |
| **既有工具返回体附带摘要**（`_pending_requests`） | `count === 0` 时省略该键（**0 字符**）；`count > 0` 时最多内嵌 **3 条**精简索引，单次附带硬限 **≤ 320 字符** | `count === 0` 为 **0 tokens**；`count > 0` 估算约 **~60–110 tokens** | 绝不在既有工具返回体中内嵌 `reason` 长正文或 `payload`，仅放 `id`/`goal`/`action`/`from` |
| **hook / DSH 注入提示词** | 单条 `reason` 截断 **≤ 100 字符**，单条渲染 **≤ 240 字符**，单次上限 **5 条**，单轮注入总长硬限 **≤ 1,400 字符** | 按中英文混合估算约 **~450–700 tokens**（超 5 条仅附一句 `其余 M 条请查收`） | 防止纸条堆积撑爆主管上下文；仅取已验结构化字段，严禁注入未签名正文或 HTTP 错误体 |
| **DSH 引导提示词（`GUIDE_HINT`）** | 维持现有 ~120 字规模（`dsh-graph-host/index.js:13242`），增量为 **0 字符** | **0 tokens** | **不向子代理或普通会话的 `GUIDE_HINT` 写入纸条文件路径与格式细节**（保持子代理不知情与零额外开销） |

---

## 9. root 同源保护与写入前可达性门禁（三方一致性校验）

### 9.1 静默失败根因

独立 Web 服务（`core/service/serve.ts:272`）、MCP 服务（HTTP 经 `serve` 或 stdio 经 `core/service/stdio-mcp.ts:152` `resolveMcpGraphRoot`）与 DSH 插件（`dsh-graph-host/index.js:7963,13207` 经 `core/root.ts:474` `resolveCanonicalRoot`）支持自定义目录名（`--graph-dir-name`）、显式分离根（`assertSeparatedRoots`，`core/service/config.ts:77-104`）、Git linked worktree 归一化与符号链接。若写纸条与读纸条指向不同 `graphRoot`，或写方连的是独立 `serve` 而读方跑的是纯 `stdio`，纸条就会落进无人轮询的目录造成静默丢失。

### 9.2 统一指纹算法与五处强制校验点（全部 fail-closed，先拦后写）

- **规范化口径**：三方统一先走 `resolveCanonicalRoot`（工作区模式）或显式 `--root` 的 `realpathSync`（目录不存在时回退 `path.resolve`），去除末尾分隔符，计算 **`root_fingerprint = createHash("sha256").update(canonicalGraphRoot, "utf8").digest("hex").slice(0, 16)`**。
- **独立计算原则**：客户端（HTTP MCP 会话与 hook）提交给权威的 `expected_root_fp` **必须由客户端在自身当前工作区本地独立计算**，**严禁从服务端接口读出指纹后再原样回传**（否则错根时客户端会盲从服务端指纹，同源校验退化为同义反复）。

1. **权威进程启动期（`goal-graph serve` / `startService` `core/service/server.ts:185`）**：
   - 校验 `existsSync(join(graphRoot, "events.jsonl"))`（未初始化时拒绝签发纸条，返回 `E_NOT_INITIALIZED`）；
   - 校验 `assertSeparatedRoots(graphRoot, executionWorkspace)`（沿用 `core/service/serve.ts:192`、`core/service/config.ts:77`）；
   - 计算并固化 `canonicalGraphRoot` 与 `authority.rootFingerprint`，在 `initialize` 响应 `instructions`（`core/service/mcp.ts:218`）中公开暴露供人工核对，并在内存初始化 `ReceiverRegistry`。
2. **接收方接入、同源指纹传递与分类续租期（HTTP MCP & hook）**：
   - **客户端本地独立计算与传递 `client_root_fp` 的路径（区分既有与拟议）**：
     - **hook 路径（拟议）**：每次轮询基于当前 `$PWD` 实时调用 `goal-graph root-fingerprint --cwd "$PWD"` 计算 16 位指纹并置于必填查询参数 `expected_root_fp=<clientFp>`；
     - **原生 HTTP MCP 客户端路径 ①（推荐，拟议扩展）**：由配置生成器 `scripts/mcp/index.mjs:1-19` 在为当前工作区生成 `--transport http` 配置时，在本地独立计算当前工作区规范化 `graphRoot` 指纹并写入静态请求头 `X-Goal-Graph-Root-Fp: <16 hex>`（或经配套本地 launcher/wrapper 按运行期 `$PWD` 动态计算并附加到每次 HTTP 请求头）；
     - **原生 HTTP MCP 客户端路径 ②（辅助，拟议，宿主支持度标 `UNVERIFIED`）**：对支持 MCP `roots/list` 的宿主，服务端可在 `initialize` 后请求 `roots/list` 复核客户端申报工作区并本地折算指纹（未实测确认支持 `roots/list` 的外部宿主一律标 `UNVERIFIED`，不作为唯一依赖）；
     - 此外，所有新增纸条 MCP 工具（`graph_pending_requests`、`graph_request_action`）均显式校验调用方本地工作区指纹（优先取请求头 `X-Goal-Graph-Root-Fp`，工具入参可辅带本地计算的 `expected_root_fp`），缺失或不一致一律 fail-closed 拒绝。
   - **权威校验与 `ReceiverRegistry` 分类租约（区分 hook 高频心跳 vs 无 hook HTTP MCP 长空闲会话）**：
     - 权威进程逐字比对 `clientFp === authority.rootFingerprint`：
       - **不匹配** ⇒ 立即返回 **`409 Conflict`**（`code: "E_INPUT"`, `reason: "root_fingerprint_mismatch"`）并写诊断日志，**绝不登记接收方、绝不返回空待办列表**；
       - **匹配且 Bearer 合法** ⇒ 在内存 `ReceiverRegistry` 中按通道分类登记/续期同源活跃接收方记录：
         - **`channel: "hook"`（hook 心跳租约）**：由周期/回合 hook 刷新，短 TTL（默认 **`120s`**），快速检测 hook 停摆或跨目录失配；
         - **`channel: "http-mcp"`（无 hook HTTP MCP 会话绑定）**：在 `initialize` 或任意常规 `tools/call`（以及轻量 `ping`）通过 Bearer + `client_root_fp` 校验后登记并续租，绑定会话标识（`Mcp-Session-Id` 或连接句柄），采用**长空闲会话 TTL（默认 `30 分钟` / `1800s`，可配置）**；会话显式关闭、连接断开或 `serve` 重启时立即失效。此机制确保无 hooks 的原生 HTTP MCP 宿主在正常对话空闲期（超过 120s 但仍保持会话绑定）不会被写入前门禁误拒，从而平滑衔接 §8.3 阶段二的「落盘后 60s 人工唤起提示」兜底。
3. **写入前可达性与同源门禁（前置到看板/接口接受写纸条之前 —— 只拦真错误）**：
   - 当 Web 看板调用 `POST /api/dsh-graph/requests`（或任何写纸条入口）时，**在写 `events.jsonl` 与落盘 `todo/` 之前**强制按序校验：
     1. **权威形态校验**：当前进程为纯 `stdio` 且**无共享权威**（复用他人进程 Web 或 `--no-web`）⇒ 直接拒绝（`E_FORBIDDEN` / `request_authority_unavailable`）；同进程自启内嵌 Web（g-670 `started pid=<self>`）具备共享权威，不在此拒绝列；
     2. **页面标签防串项目校验**：校验看板请求携带的 `expected_root_fingerprint === authority.rootFingerprint`（防止后台重启并切到另一项目端口后旧标签页误投）。缺失/非法 ⇒ `400 missing_root_fingerprint`；不符 ⇒ `409 root_fingerprint_mismatch`。**这两项是真错误，绝不因放宽接收方口径而一并移除。**
   - **g-668：原第 3 项「同源活跃接收方存在性」已从门禁降级为提示口径**（负责人 2026-12-15 裁定）：
     - **独立 `serve` 形态**：`ReceiverRegistry` 中是否存在未过期的同源 `http-mcp` / `hook` 记录，**只**决定只读接口 `GET /api/dsh-graph/requests` 的 `receiverBound` 取值与 UI 文案；不存在时**照写**，UI 提示需人工到 TUI 提醒主管提取。
     - **DSH 插件形态**：`readSupervisorSession(root)` 对应的会话是否解析到本 `root` 的 live Agent，同样只决定 `supervisorBound` 提示口径；不存在（未认领 / 陈旧主管）时**照写**。
   - 登记、租约（`hook` 120s / `http-mcp` 30 分钟）与解绑语义**全部保留不变**，它们现在只服务提示口径与诊断。
4. **hook 每次轮询期（强制必填）**：
   - `GET /mcp/requests/pending` 缺失 `expected_root_fp` 一律返回 `400 E_INPUT`，不匹配返回 `409 E_INPUT`，不存在「省略参数跳过校验」的后门。
5. **DSH 插件多会话期**：
   - 延续 `dsh-graph-host/index.js:13189-13207` 的唯一 workspace 口径（一律取 `agent.session.header.cwd` 经 `resolveCanonicalRoot` 归一化），每个 `root_fingerprint` 维护独立权威视图；会话 A（项目 X）不能给项目 Y 的主管写纸条。

**root 不一致 / 未建立同源接收方绑定时的标准失败文案（拟议）**：

```text
[情形 A：root 同源校验失败（HTTP 409）]
错误（root 同源校验失败）：客户端本地解析的看板根指纹为 <clientFp>（<clientRoot>），但当前连接的权威服务指向 <serverRoot>（指纹 <serverFp>）。
已拒绝读/写纸条以防止静默丢失。请检查 `goal-graph serve --root` 与当前工作区 `--graph-dir-name` 配置是否一致。

[情形 B：未检测到同源活跃接收方（g-668 起：HTTP 200，照写 + 提示，**不再是错误**）]
看板提示：纸条会存下来，但当前没有在线接收方 —— 请到 TUI 里提醒主管从 .dsh-graph 目录提取纸条。
响应体：{"ok":true,"request":{...},"receiverBound":false}
（旧口径「409 receiver_not_bound / 纸条未写入」已于 g-668 移除：没有接收方只是延迟送达，用户可补救。）
```

---

## 10. 双通道一致性与崩溃恢复矩阵

### 10.1 真源划分铁律

- **事件流 `events.jsonl` 是唯一机读真源**：所有纸条生命周期迁移均必须在 `withLocalLock(root, "requests", ...)` 保护下**事件先行**（复用 `core/events.ts:47` `appendEvent` 与 `core/transaction.ts:413` `withTx`），再落盘/搬移文件：
  - `request.created`：纸条签发入 `todo/`（完整记录 `id`、`created_at`、`authority`、`source`、`target`、`reason`、`content_hash` 等结构化字段，供崩溃重建使用）
  - `request.claimed`：主管领用 `todo/ → doing/`（记录 `claim_tx_id`、`claimed_by_actor`、`claimed_by_session`、`verified`、`auth_basis`）
  - `request.acked`：主管回复结单 `doing/ → done/`（记录 `verdict: accepted | deferred | rejected`、`note`、`acked_by_actor`、`acked_by_session`、`verified`、`auth_basis`、`takeover_from?`）
  - `request.rejected`：权威校验拦截非法/篡改/重启作废/未登记纸条（按 `request_id` 去重）
  - `request.consume_denied`：DSH 非主管会话尝试消费被拒，以及指向纸条端点的无合法 Bearer 消费/查询请求被拒（缺失、错误或 URL query 携带 token；记录 `reason`、`endpoint`、`token_present`、`suppressed_count?`，零 token 脱敏并配 10s 滑动窗口限频，属本次拟议新增扩展）
  - `request.cleaned`：发起方主动清理 `done/` 凭证
  - `request.gc_reclaimed`：GC 兜底回收超期 `done/`、已失活权威作废 `todo/`、损坏文件或僵死 `doing/`
- **文件目录 `requests/{todo,doing,done}/` 仅作投递媒介与人类可读凭证**：
  - `todo/`、`doing/` 用于原子抢占与低开销目录列表；
  - `done/` 文件**仅作人类可读残留凭证，绝不作为机读状态真源**（看板历史查询、统计、幂等去重一律以事件流回放投影为准）。

### 10.2 双通道崩溃恢复与不一致判定矩阵（全部在 `"requests"` 单锁内幂等执行）

| 不一致现象 | 典型成因 | 判定规则（以事件流为真源） | 幂等修复方向（须持 `withLocalLock(root, "requests", ...)`） |
|---|---|---|---|
| **① 事件有 `request.created`，但三态目录均无文件** | 事件追加成功后磁盘写失败（`tx.persist_failed`），或文件被外部删除 | 未落盘 / 已失踪，不阻塞后续纸条；看板显示 `投递未落盘（可重发）` | 无需凭空补写 `todo/`（避免旧意图意外复活），发起方可重新创建新纸条 |
| **② `todo/` 有文件，但事件流无 `request.created`** | 外部脚本/子代理手写文件，或极端异常拷贝 | HMAC 不合法 ⇒ 直接按伪造/作废拦截；即使签名合法也违反「事件先行」不变式 | 拒绝消费，写入 `request.rejected`（`reason: "token_mismatch"` 或 `"unlogged_file"`，按 id 去重），待 §11.2 隔离 GC 回收 |
| **③ 事件已记 `request.claimed`，但文件仍滞留 `todo/`** | 写完 `request.claimed` 事件后进程崩溃，`renameSync(todo → doing)` 未完成 | **以事件流为准** ⇒ 该纸条已进入 `doing` 态，**绝不二次投递给主管或允许重复领用** | 扫描/恢复流程在 `"requests"` 锁内幂等补执行 `renameSync(todo/<id>.md, doing/<id>.md)` 并写恢复诊断日志（若事件流已有更晚的 `request.acked` 且无更晚清理/回收事件，转按第 ⑤ 条处理；若已有更晚的 `request.cleaned`/`request.gc_reclaimed`，仅幂等删除残留，严禁重建 `done/`） |
| **④ 文件在 `doing/`，但事件流无 `request.claimed`** | 人工手动 `mv` 或状态撕裂 | 非法状态；绝不自动当作已领用，也绝不自动退回 `todo/` | 阻断自动流转，写 `request.rejected`（`reason: "state_mismatch"`，按 id 去重）并标诊断提示，由人工确认或所属权威失活/超期后经 GC 清理 |
| **⑤ 事件已记 `request.acked`，但文件仍滞留 `todo/`/`doing/` 或 `done/` 缺失/无回执** | 写完 `request.acked` 事件后进程崩溃，含回执的 `done/<id>.md` 尚未写出或旧文件未删除；或该纸条之后已被 `cleaned`/`gc_reclaimed` | **以事件流最新状态为准** ⇒ 区分「最新有效终态停留在 `request.acked`」与「其后已有更晚的 `request.cleaned` / `request.gc_reclaimed`」，**绝不二次投递、绝不复活已删凭证** | ① **仅当最新有效终态停留在 `request.acked`（其后不存在 `request.cleaned` 或 `request.gc_reclaimed`）**且 `done/<id>.md` 缺失或缺少回执段时：严禁直接 `renameSync` 原文件，必须从 `events.jsonl` 的 `request.created` + `request.acked` **重新渲染完整含「主管回执」段的 `done/<id>.md`** 并经 `atomicWrite` 落盘，再幂等删除 `todo/`、`doing/` 残留并写恢复日志；<br>② **若事件流已存在更晚的 `request.cleaned` 或 `request.gc_reclaimed`（如 `dir: "done"`）**：**严禁重建 `done/<id>.md`**，仅幂等删除任何残留文件（`todo/`、`doing/`、残留 `done/`）并写诊断日志 |
| **⑥ 事件有 `request.claimed` 且文件在 `doing/`，但长时间无 `request.acked`** | 主管会话崩溃、切换会话或忘记结单 | 超过 `doing` 租约阈值（默认 **24 小时**）判定为僵死 | **禁止静默退回 `todo/` 自动重派**（防重复执行）；看板标「领用超时未回复」，在满足 §11.2 权威所有权/失活隔离条件下由 GC 回收文件并记 `request.gc_reclaimed`（`reason: "doing_stale"` 或 `"dead_authority_doing_stale"`），需人工/发起方按需重发 |

---

## 11. `done/` 清理机制与权威存活隔离 TTL/GC 兜底策略

### 11.1 正常路径：发起方（request 方）负责清理

为避免 `done/` 无限堆积，原则上由**发起纸条的一方**在确认回执后清理（均持 `withLocalLock(root, "requests", ...)`）：
- **Web 看板发起**：看板收到 `request.acked` 回执并向用户展示结果后，用户点击「已知悉/关闭」触发 `DELETE /api/dsh-graph/requests/<id>`，由权威进程先写 `request.cleaned` 事件，再删除 `done/<id>.md`。
- **会话发起（DSH 会话 / HTTP MCP 会话）**：发起方轮询/查询到自己提交的 `request_id` 进入 `acked` 态后，**清理由用户侧完成**。**智能体工具面只有 `claim` / `ack`**（`graph_request_action` 不再提供 `clean`）；已完成纸条的归档/删除由看板 UI 或用户会话操作（`DELETE /api/dsh-graph/requests/<id>`，仅发起方本人可清）。

### 11.2 权威存活租约与 GC 隔离策略（严禁误删其他存活权威的纸条）

#### 11.2.1 非秘密权威存活租约（`.authorities/<authority_id>.json`）

为了在不落盘任何密钥的前提下让 GC 精确区分**「权威已重启/退出（纸条永久作废）」**与**「另一个并存权威仍存活（例如 DSH 插件与 `goal-graph serve` 并存，或同类型双实例并存）」**：
- 每个权威进程启动时在 `<graphRoot>/requests/.authorities/<authority_id>.json` 以 `atomicWrite` 写入**仅含非秘密运行元数据**的租约文件：`{ authority_id, kind, pid, root_fingerprint, started_at, heartbeat_at, lease_ttl_ms: 300000, stopped_at: null }`（**绝不写入 `memorySecret` 或任何密钥派生材料**）；
- 权威运行期每 **60 秒**刷新 `heartbeat_at`；优雅退出时写入 `stopped_at`（或清理自身租约文件）；
- 权威实例失活判定（全部在本地单机执行）：满足以下任一即证实已失活——① 租约文件标有 `stopped_at`；② 同机 `process.kill(pid, 0)` 返回 `ESRCH`（进程已不存在）；③ 租约缺失或 `now - heartbeat_at > 3 * lease_ttl_ms`（15 分钟）且无法确认存活 PID。**只要租约未过期且同机 PID 仍存活，一律视为「存活权威」，任何其他进程严禁删除其任何目录下的纸条。**

#### 11.2.2 分类回收矩阵（全部在 `withLocalLock(root, "requests", ...)` 内执行）

| 归属与类别 | 触发前提（存活隔离门禁） | 默认回收阈值 | 触发频率与互斥 | 事件留痕 | 说明 |
|---|---|---|---|---|---|
| **本权威** `done/` 已结单凭证 | `authority.id === currentAuthority.id` | 结单后 **72 小时**（按 `request.acked` 时间优先，缺失回退文件 mtime；可配置，下限 ≥ 1 小时） | 启动延迟 60s 首扫，随后每 **15 分钟**低频触发（或写新纸条距上次 GC ≥ 15 分钟惰性触发）；**全程持 `withLocalLock(root, "requests", ...)`** | **必须留痕**：逐条先写 `request.gc_reclaimed`（`dir: "done"`, `reason: "done_ttl"`）再 `unlink` | 72 小时覆盖跨工作日复查；历史结论永存于 `events.jsonl` |
| **本权威** `doing/` 僵死纸条 | `authority.id === currentAuthority.id` | 领用后 **24 小时**无 `request.acked` | 同上 | **必须留痕**：`request.gc_reclaimed`（`dir: "doing"`, `reason: "doing_stale"`） | 永不静默退回 `todo/` |
| **其他仍存活权威**的任意纸条（不论 `authority.kind` 相同或不同） | 对应 `authority.id` 的租约有效且进程存活 | **永不回收（∞，直接跳过）** | 同上 | 不删盘、不写回收事件，仅记诊断计数 `skipped_live_foreign_authority` | **彻底杜绝**仅凭 `authority.id` 不同、同类双实例或文件年龄 >24h 误删另一存活权威活跃纸条 |
| **已证实失活权威**的残留纸条（含服务重启轮换导致的作废 `todo/`） | 对应 `authority.id !== current` **且**经 §11.2.1 证实权威已失活（进程退出/租约过期） | · `todo/`（签发密钥已随进程消亡，永久作废）：失活后宽限 **1 小时**回收（留足看板展示「重启作废」提示窗口）<br>· `doing/`：超过 **24 小时**未结单回收<br>· `done/`：超过 **72 小时**回收 | 同上 | **必须留痕**：逐条先写 `request.gc_reclaimed`（`reason: "dead_authority_invalidated"` / `"dead_authority_doing_stale"` / `"done_ttl"`）再 `unlink` | **明确回答判据 #12**：重启作废纸条由 GC 一并回收，且严格受失活确认保护 |
| **格式损坏 / `content_hash` 篡改 / 无法识别合法权威**的残留文件 | 无法解析合法 frontmatter，或 `content_hash` / 时间戳前缀校验失败时，**必须先按文件名 `<id>` 反查 `events.jsonl` 中 `request.created` 真源归属**：<br>· 若归属**另一仍存活权威**（按 §11.2.1 判定）⇒ **严禁删除（直接跳过并记 `skipped_live_foreign_authority` 诊断）**；<br>· 仅当归属本权威、归属已证实失活权威、或事件流无 `request.created` 登记（外部野文件）时才允许进入回收 | 满足上述归属隔离前提后，首次发现宽限 **1 小时**（保留诊断现场）后回收 | 同上 | **必须留痕**：满足隔离前提后先写 `request.gc_reclaimed`（`reason: "malformed_or_tampered"`）再 `unlink`；属他方存活权威时绝不删盘，仅记 `skipped_live_foreign_authority` | 先查真源归属、保护他方存活权威、留证后再清理 |

### 11.3 误删仍待人读凭证的风险评估

- **会不会误删仍待人工阅读的 `done/` 凭证？** 存在理论可能（例如用户周五下班前发起请求、周一晚才回看板查看，刚好超过 72 小时）。
- **缓解与兜底**：
  1. `done/` 计时起点取**结单时间**（`acked_at`）而非创建时间，保证人读窗口是完整的 72 小时；
  2. `done/` 文件**不是真源** —— `request.acked` 与 `request.gc_reclaimed` 永久保留在 `events.jsonl` 中，看板「历史请求」视图直接从事件流投影展示，磁盘文件被 GC 回收不会导致历史结论或回执丢失；
  3. 阈值支持在项目配置中按需调大（例如 168 小时 / 7 天），但不允许设为无限以防目录膨胀。

---

## 12. 已知问题、风险口径更新与安全边界

> **重要声明**：**绝不在任何位置声称纸条通道「绝对可信」**。纸条通道是单机单用户下的低耦合意图投递机制，安全底线由「DSH 会话强校验 / 单机本地信任边界 + 纸条永不自动执行 + `core/service/mcp.ts:211` 派发 fail-closed 与 Human Gate 保留」共同托底。

### 12.1 伪造风险口径更新（随内存态 secret 裁决修正）

- **已关闭路径（不再成立）**：早期方案曾设想将 HMAC secret 落盘为 0600 凭据文件，对应存在「具备同 UID 文件系统读取能力的子代理/进程可偷读凭据文件并伪造合法纸条」的低风险残留问题。**由于现行定稿改为「签发密钥全程驻留权威进程内存、从不落盘、重启即轮换」，该「读取凭据文件伪造纸条」路径不再成立。**

### 12.2 真实保留的约束与残留风险

| 编号 | 约束 / 残留风险 | 严重性 | 现状与缓解措施 |
|---|---|---|---|
| **K-1** | **权威作用域限制与重启作废**：签发与校验必须在同一权威进程内完成；权威重启后既有未消费纸条立即作废；DSH 插件权威与 `goal-graph serve` 权威互不流通。 | 设计取舍（非漏洞） | 看板与诊断接口显式提示「重启已作废，请重新发起」，失活确认后由 GC 按 1 小时宽限期回收并记事件；明确告知用户纸条为短暂意图。 |
| **K-2** | **无共享权威的 `stdio` 形态**：复用他人进程 Web（`goal-graph mcp` 显示 `reused pid=<other>`）、`--no-web`，或纯 `stdio` 配合独立 `goal-graph serve` 看板时，当前 stdio 进程无共享内存权威。 | 使用约束（**g-668 / g-670 修订**） | **写入侧不再拒绝**：看板（内嵌 Web 或独立 serve）照常落盘并如实下发 `receiverBound`，UI 提示「已存下，需到 TUI 提醒主管提取」（§5.2, §9.2）。**纸条工具侧仍 fail-closed**：无共享权威时不注册工具、调用返 `request_authority_unavailable`，不返回伪空列表，绝不降级为无校验读取。同进程自启内嵌 Web（`started pid=<self>`）自 g-670 起接入共享权威，纸条工具真实可用（44 / 只读 12）。生产推荐形态仍是 `goal-graph serve --allow-write` + `--transport http`。 |
| **K-3** | **外部三宿主子代理 MCP 工具裁剪与 hooks 回合注入协议 `UNVERIFIED`**（见 §7.3, §8.1）：若外部宿主实际运行中未成功把 `goal-graph` MCP 工具从子代理剥离，或子代理继承了宿主环境变量中的 `GOAL_GRAPH_MCP_TOKEN`（及同 UID 可读的 0600 Bearer token 文件），则子代理仍可能经 sanctioned HTTP 接口请求签发纸条（注意：这是调用签发接口，而非靠偷读 HMAC secret 伪造文件）。 | 中低风险 | ① 将三宿主在线真机实测列为外部宿主接入前置条件；② 外部宿主不要向子代理环境注入 `GOAL_GRAPH_MCP_TOKEN`；③ 即使子代理成功投递纸条，**纸条永不自动执行**，主管结合上下文自主拒绝对方请求即可。 |
| **K-4** | **同 UID 进程内存读取边界**：同 UID 下具备 `ptrace` / 调试权限的恶意进程理论上可读取任意本用户进程内存。 | 架构范围外 | 延续 `docs/g622-local-web-mcp-design.md:15` 的单机单用户威胁模型，不抵御同 UID 恶意调试攻击。 |
| **K-5** | **无 hooks 宿主的投递延迟**：Kimi 等未确认 hooks 能力的宿主在连入 HTTP `serve` 后仍无法在回合边缘即时唤起，只能等待下次调用 `graph_*` 工具或人工复制提示词。 | 体验退化 | 看板超时 60s 给出显式等待提示与一键复制唤起短句（§8.3），绝不伪装成已派发执行。 |
| **K-6** | **独立 HTTP MCP 共享本地 Bearer 的多客户端边界**（2026-12-10 负责人确认接受）：在独立 `goal-graph serve` HTTP 形态下，MCP 协议层尚不传递宿主内部会话 ID，所有持有同一 `GOAL_GRAPH_MCP_TOKEN` 的本地 HTTP MCP 客户端共享通道 actor `mcp:local-service`（`core/service/write-commands.ts:64-70`），服务端无法在协议层区分究竟是哪一个本地客户端执行了领用或结单。 | 单机默认信任边界 | ① 按 2026-12-10 裁决，单机场景默认信任可写 `.dsh-graph/` 目录的本地主体，因此不收紧为 fail-closed 拒绝消费；② 响应、事件与回执**诚实标注 `session_id: "unknown"`、`verified: false`、`auth_basis: "trusted-local-bearer"`**（绝不虚标已做会话校验）；③ DSH 插件侧仍强制校验真实 `sessionId === readSupervisorSession(root)`；④ 纸条永不自动执行，且不放宽 `core/service/mcp.ts:211` 派发 fail-closed 与 Human Gate。 |

---

## 13. 后续实施拆分建议（不属本目标交付）

本设计评审通过后，建议按以下独立实现目标渐进落地，每步均可独立验收：

1. **核心层（`core/requests.ts` + 单元测试）**：唯一格式契约（含 16 位 `nonce`、时间戳 UTC 分钟前缀一致性、`session_id === "unknown" => verified === false` 不变式、未签名正文派生隔离）、规范化串、`sha1` 短哈希、内存态 `RequestAuthority`（`generateSecret` + HMAC-SHA256）、单一锁域 `withLocalLock(root, "requests", ...)`、`atomicWrite` + `renameSync` 抢占（含细化 `ENOENT` 分类与主管切换重验测试）、事件先行、崩溃恢复矩阵（含 `claimed`-in-`todo` 补移与 `acked` 重建含回执 `done/`）、权威存活租约与隔离 GC。
2. **独立服务接入（`core/service/`）**：在 `server.ts` 接入进程级 `RequestAuthority` 与 `ReceiverRegistry`、写入前可达性与同源门禁、`GET /mcp/requests/pending`（Bearer 鉴权 + 必填 `expected_root_fp` + `409 Conflict`）、`POST/DELETE /api/dsh-graph/requests`（Cookie 鉴权）、MCP 精简纸条工具（≤3 个）及无共享权威 `stdio` 形态显式报错（g-670 起同进程自启内嵌 Web 接入共享权威）；配套 `goal-graph request-hook-poll` 与 `goal-graph root-fingerprint` 子命令。
3. **DSH 插件接入（`dsh-graph-host/index.js`）**：接入同一 `core/requests.ts`、插件级 `RequestAuthority`（真实 `sessionId` 强校验 `verified: true`）、`agent/status` 回合结束 2s 防抖 + 15s 最小冷却 + `30s→300s` 退避轮询、`agent.send(..., "next-turn", true)` 投递与 `agent/created` 子代理工具真裁剪。
4. **外部宿主真机实测与插件更新（`plugins/{claude-code,codex,...}`）**：在有在线 LLM 上游的环境中先完成 Claude Code / Codex / Kimi 的前置验证（子代理 MCP 裁剪、hooks 回合注入协议与非零退出码表现），按实测结果逐个更新插件定义与 `INSTALL.md` 验证表。

---

## 附录：本文引用的既有代码核对表

| 引用位置 | 核实内容 |
|---|---|
| `scripts/mcp/index.mjs:1-19` | 三宿主 MCP 配置生成器与传输选项定义模块（默认 `stdio` 与显式 `--transport http`，发包对应 `packages/goal-graph-mcp/lib/index.mjs`）及 `DEFAULT_TOKEN_ENV = "GOAL_GRAPH_MCP_TOKEN"` |
| `core/service/mcp.ts:126` | 写模式关闭时写工具名根本不注册（`isRegisteredTool`） |
| `core/service/mcp.ts:140` | `hasTokenLikeParam` 拒绝 URL query/body 中的伪 token 参数 |
| `core/service/mcp.ts:200-202,296` | `RESERVED_PARAM_KEYS` 拒绝客户端自报 `actor`/`approval`/`root`/`token` 等可信上下文字段 |
| `core/service/mcp.ts:210-211,216,218` | `initialize` 说明人工裁决与主管身份/执行派发 fail-closed；`capabilities: { tools: { listChanged: false } }`；`instructions` 字段 |
| `core/service/write-commands.ts:64-70,80-102` | `MCP_WRITE_ACTOR = "mcp:local-service"`（固定通道 actor，非唯一会话 ID）；`HUMAN_GATE_TOOLS`（`graph_resolve_accept`、`graph_start_attempt`）；`WRITE_MODE_TRANSITION_TARGETS`（不含 `delivered`） |
| `core/service/server.ts:5-13,185,201-205,215,259-278,296-319` | 同进程 Web/API/MCP；`startService`；`noteReject`（现行仅更新内存计数与 `audit`，纸条端点写 `events.jsonl` 为拟议扩展）；`checkRequestBoundary` 传输边界；`/mcp` 认 Bearer、`/api/*` 认 Cookie 且拒 Bearer |
| `core/service/serve.ts:7,192,272` | `serve init` 生成 ≥256 bit 0600 凭据；`assertSeparatedRoots`；`runServe` |
| `core/service/credentials.ts:7-12,19,59,333` | `generateSecret`（OS CSPRNG ≥256 bit）、`timingSafeEqual`、0700/0600 私有凭据权限约束、内存态 `WebSessionStore` |
| `core/service/config.ts:77-104` | `assertSeparatedRoots` 绝对路径与 realpath 分离校验 |
| `core/service/stdio-mcp.ts:152,407-418` | `resolveMcpGraphRoot`、`ensureWorkspaceWebService`（`reused pid=...` / `started pid=...`） |
| `core/service/queries.ts:24-31` | `ServiceErrorCode` 7 个稳定服务错误码（`E_NOT_INITIALIZED` / `E_NOT_FOUND` / `E_INPUT` / `E_FORBIDDEN` / `E_UNKNOWN_COMMAND` / `E_NOT_READ_ONLY` / `E_STORAGE`） |
| `core/service/web-routes.ts:10-12` | `WEB_ACTOR = "human:web"` 与 `webGraphRoute` 入口 |
| `core/ops.ts:702,719-764,6354` | `readSupervisorSession`、`writeSupervisorSession`（`719-725` 经 `withTx` 持 `lockName: "project.yaml"` + 事件先行 + `atomicWrite`）、`sha1(...).slice(0, 16)` 短哈希惯例 |
| `core/transaction.ts:413,445-448,452-465,469` | `withTx`、同步短锁契约、`withLocalLock`（按 `name` 分锁 ⇒ 状态机统一单锁名 `"requests"`）、`atomicWrite`（临时文件 + rename + 拒写 symlink） |
| `core/events.ts:33,47` | `nowIsoMs`（毫秒时间戳）、`appendEvent` |
| `core/root.ts:474,565-568` | `resolveCanonicalRoot`、`REQUIRED_IGNORE_ENTRIES` |
| `dsh-graph-host/index.js:2558-2571,4970,7963,13171-13225,13242` | `onEvent("agent/status", ...)`、`agent.send(message, "next-turn", true)`、`resolveCanonicalRoot`、`ctx.on("agent/created", ...)` + `at.restrict({ deny })`、`GUIDE_HINT` |
| `docs/g622-local-web-mcp-design.md:11,15` | 新服务不是 DSH 的前置依赖；单机单用户威胁模型 |
| `plugins/codex/skills/goal-graph/SKILL.md` | 外部宿主写模式：自启内嵌 Web 共享权威 44 工具（11 只读 + 31 写 + 2 纸条）；复用他人 Web / `--no-web` 为 42（11 + 31）；只读面 12 / 11 |
