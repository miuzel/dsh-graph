# g-657 设计文档：看板纸条机制（核心待办意图通道）

> **文档状态**：**设计稿 / 拟议方案（尚未实现）**。本目标（`g-657`）只产出设计文档，**不修改源码、不改 MCP 工具面、不改三宿主插件定义**。文中所有拟议模块、接口、工具名、配置样例与事件类型均属于**未来实现目标的契约草案**，**当前版本尚未支持**。
>
> **基线提交**：`d97fc53`（分支 `g-657-att-01`，`v1.2.0` 发布后主干）。
> **代码引用约定**：文中所有 `路径:行号` 均对照本基线工作树逐一核实可命中；其中目标描述曾提及的 `packages/goal-graph-mcp/lib/index.mjs` 为发包构建产物路径，仓库源码单一真源位于 `scripts/mcp/index.mjs`（后文统一注明对应关系）。

---

## 1. 背景、问题与非目标

### 1.1 要解决的问题

1. **外部 TUI 宿主 + 独立浏览器看板场景**：在 Claude Code / Codex / Kimi / OpenCode 等外部 TUI 宿主中，会话通过 MCP 通道操作 `goal-graph`（默认 `stdio` 或进阶 `--transport http`，见 `scripts/mcp/index.mjs:4-12`），用户同时在浏览器中打开独立本地看板查看进展。当前 MCP 写模式在 `core/service/mcp.ts:210-211` 与 `core/service/write-commands.ts:80-83` 明确将**主管身份/执行派发（`graph_start_attempt`）与人工裁决（`graph_resolve_accept`、`transition → delivered`）设为 fail-closed**；且 MCP 服务端 `capabilities` 为 `{ tools: { listChanged: false } }`（`core/service/mcp.ts:216`），属于纯客户端拉取模型，Web 服务无法主动命令 TUI 里的主管派发子代理。
2. **DSH 多会话协作场景**：同一工作区下可能同时存在多个 DSH 会话（例如用户的日常问答会话与当前担任主管的会话）。其他会话需要向当前主管留下「待办意图」（例如请求派发某个目标、补充复核或提醒处理），而不直接越权抢占主管身份或替主管触发执行。

### 1.2 核心设计原则（负责人裁决汇总）

- **单真源落位 `core/`**：纸条存储、格式契约、签名校验抽象与状态机统一落在 `core/requests.ts`，由 **DSH 插件（`dsh-graph-host/`）** 与 **独立服务（`core/service/`）** 两个消费方共用，禁止各自实现一套（规避同类双实现漂移风险）。
- **一视同仁 + 唯一格式契约**：不论纸条来自独立 Web 看板、其他 DSH 会话还是外部 harness，主管**同样读取、同样回复、统一格式**，不设特权或差异对待通道。
- **签名密钥内存态、不落盘、重启即作废**：签发 HMAC secret 仅存于权威进程内存，全程不落盘；进程重启即轮换，既有未消费纸条明确作废并可观察提示。
- **hook 零密钥 + 索取式机械校验**：TUI 宿主的 hook 不持有签名密钥，仅凭既有 MCP Bearer token 向权威进程索取**已通过校验**的待办列表，把伪造/篡改/作废拦截在模型看到正文之前。
- **子代理能力裁剪优于检测**：子代理不持有 `goal-graph` MCP 工具（无法签发合法纸条），同时纸条永不自动执行，消费侧仍严格绑定 `readSupervisorSession(root)`。
- **双通道单一真源**：纸条文件只做投递与唤起媒介，状态真源一律进入 `events.jsonl`（事件先行）；`done/` 文件仅作人类可读凭证，由发起方清理并配 TTL/GC 兜底。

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
| **核心域（单一真源）** | `core/requests.ts`（拟议） | 格式编解码、规范化串、短哈希防篡改、HMAC 签发/校验接口、三态目录迁移、事件先行状态机、消费授权校验、root 指纹比对、GC 回收 | · 互斥锁：`withLocalLock`（`core/transaction.ts:452`）<br>· 事务模板：`withTx`（`core/transaction.ts:413`）<br>· 原子写盘：`atomicWrite`（`core/transaction.ts:469`，与 `writeSupervisorSession` `core/ops.ts:719-764` 同款临时文件 + rename，且拒写 symlink）<br>· 毫秒时间：`nowIsoMs`（`core/events.ts:33`）<br>· 事件追加：`appendEvent`（`core/events.ts:47`）<br>· 短哈希：`sha1(...).slice(0, 16)`（沿用 `core/ops.ts:6354`）<br>· 密钥生成：`generateSecret`（`core/service/credentials.ts:59`，OS CSPRNG ≥256 bit）<br>· 主管真源：`readSupervisorSession`（`core/ops.ts:702`）<br>· 根归一化：`resolveCanonicalRoot`（`core/root.ts:474`） |
| **消费方 A：独立服务** | `core/service/server.ts`、`core/service/mcp.ts`、`core/service/web-routes.ts`、`core/service/write-commands.ts`（现有，未来接入） | 持有独立服务进程的内存权威（`RequestAuthority`）；Web 看板（Cookie `human:web`）与 HTTP MCP（Bearer）共用同一内存权威；提供 hook 索取式校验端点 | · 传输边界：`checkRequestBoundary`（`core/service/server.ts:215`）<br>· 认证隔离：`/mcp` 认 Bearer（`core/service/server.ts:10,259-278`），`/api/*` 认 Cookie 且拒 Bearer（`core/service/server.ts:9-13,296-312`） |
| **消费方 B：DSH 插件** | `dsh-graph-host/index.js`（现有，未来接入） | 持有插件进程级内存权威（`RequestAuthority`）；同进程多会话共享内存 secret，**无需 `goal-graph serve`**；主管回合结束后触发轮询并经维护队列投递 | · 根定位：`resolveCanonicalRoot(config, cwd)`（`dsh-graph-host/index.js:13207`）<br>· 回合结束感知：`onEvent("agent/status", ...)`（`dsh-graph-host/index.js:2558-2571`）<br>· 投递渠道：`agent.send(message, "next-turn", true)`（`dsh-graph-host/index.js:4970`）<br>· 工具面裁剪：`ctx.on("agent/created", ...)` + `at.restrict({ deny })`（`dsh-graph-host/index.js:13197-13225`） |

> **禁止双实现红线**：`dsh-graph-host/index.js` 与 `core/service/*` 均不得自行拼接纸条 frontmatter、不得自行计算哈希/HMAC、不得直接读写 `.dsh-graph/requests/` 文件。两者只能构造各自的进程内 `RequestAuthority` 实例并调用 `core/requests.ts` 导出的受控 API。

### 2.2 数据流与双通道示意

```text
  [发起方]                                      [权威进程（内存 secret，不落盘）]
  · Web 看板 (Cookie human:web) ──┐
  · HTTP MCP 会话 (Bearer) ───────┼──► createRequest() ──► 1. 计算 canonical + sha1(16) + HMAC(secret)
  · DSH 非子代理会话 ─────────────┘                        2. appendEvent("request.created") [事件先行]
                                                           3. atomicWrite(.dsh-graph/requests/todo/<id>.md)

  [唤起与机械校验]
  · TUI hook (仅持 MCP Bearer, 零密钥) ──► GET /mcp/requests/pending ──┐
  · DSH 插件 (agent/status → idle 退避) ──► listVerifiedRequests() ────┼──► 权威进程复算 sha1 + timingSafeEqual(HMAC)
  · 无 hooks 兜底: graph_pending_requests ─────────────────────────────┘    ├─ 合法 ⇒ 返回待办摘要给主管
                                                                             └─ 不合法 ⇒ 拒绝转发 + 诊断日志 + request.rejected

  [主管自主决策与消费（高权）]
  当前主管 (actor/session === readSupervisorSession(root))
    ├─ claimRequest(id) : 校验主管身份 + withLocalLock + appendEvent("request.claimed") + renameSync(todo→doing)
    ├─ [主管自主判断是否派发/回复，永不自动执行]
    └─ ackRequest(id)   : 校验主管身份 + withLocalLock + appendEvent("request.acked")   + atomicWrite/renameSync(doing→done)

  [清理与兜底]
  · 正常：request 方调用 cleanDoneRequest(id) ⇒ appendEvent("request.cleaned") + unlink(done/<id>.md)
  · 兜底：权威进程低频 GC ⇒ appendEvent("request.gc_reclaimed") + unlink(超时 done / 作废 todo / 过期 doing)
```

---

## 3. 目录布局、命名规则与并发原语

### 3.1 目录布局

纸条全部位于独立子目录 `.dsh-graph/requests/`（自定义目录名时为 `<graphRoot>/requests/`），不污染 `<graphRoot>` 根目录：

```text
<graphRoot>/requests/
  todo/   202612091204.2d711642a9c0e1b3.md    # 待主管领用
  doing/  202612091204.2d711642a9c0e1b3.md    # 已被当前主管领用处理中
  done/   202612091204.2d711642a9c0e1b3.md    # 主管已回复/结单（仅人类可读凭证）
```

### 3.2 文件名契约与防撞名

- **文件名格式**：`<YYYYMMDDHHmm>.<shortHash>.md`
  - **时间前缀 `YYYYMMDDHHmm`**：12 位数字、**24 小时制 UTC**、精确到分钟，保证文件名短且**字典序严格等同时间序**（采用 UTC 可消除本地夏令时回拨或跨时区环境导致的字典序倒置）。完整时间戳（含秒、毫秒与本地时区偏移，由 `core/events.ts:33` `nowIsoMs()` 生成）写入正文 frontmatter 的 `created_at` 字段。
  - **短哈希 `<shortHash>`**：16 位小写十六进制字符（64 bit），沿用 `core/ops.ts:6354` 的 `createHash("sha1").update(canonicalPayload, "utf8").digest("hex").slice(0, 16)`。
- **双职责**：
  1. **防篡改**：消费/校验前必须对正文重算规范化串的 SHA-1 前 16 位，与文件名 `<shortHash>` 及 frontmatter `content_hash` 严格比对；任一不一致即视为篡改，拒绝消费并留痕。
  2. **同分钟并发写去重与防撞名**：规范化串包含毫秒级 `created_at` 与 64 bit CSPRNG 随机 `nonce`（`randomBytes(8).toString("hex")`）。即使同一分钟甚至同一毫秒有多个会话并发写相同目标与理由，不同 `nonce` 仍产生不同 `<shortHash>`。
- **写盘防覆盖保障**：
  - 写入必须在 `withLocalLock(root, "requests-write", ...)`（`core/transaction.ts:452`）保护下执行；
  - 落盘先检查 `todo/`、`doing/`、`done/` 三目录均不存在同名 `<id>.md`（极低概率 64 bit 撞名时自动换新 `nonce` 重算，最多重试 3 次，绝不覆盖既有纸条）；
  - 通过 `atomicWrite(targetPath, content)`（`core/transaction.ts:469`：临时文件 + `replaceFileAtomic` + 拒写 symlink）一次性落盘到 `todo/<id>.md`，避免扫描方读到半截文件。

### 3.3 状态迁移与原子抢占

- **抢占语义（`todo/ → doing/`）**：在同一文件系统下，经 `withLocalLock(root, "requests-state", ...)` 校验主管身份并先追加 `request.claimed` 事件（或使用 `withTx` `core/transaction.ts:413` 的 prepare/event/persist 模式），再执行 `renameSync(todoPath, doingPath)`。
- **并发竞争处理**：跨目录 `renameSync` 在 POSIX/NTFS 同卷下为原子操作。即使出现极端跨进程锁超时或竞争，第二个执行 `renameSync(todoPath, doingPath)` 的调用方会收到 **`ENOENT`** —— 契约明确将 `ENOENT` 定义为**正常并发竞争结果**（返回结构化 `{ claimed: false, reason: "already_claimed" }`），绝不视为存储损坏或抛未捕获异常。
- **结单回写（`doing/ → done/`）**：主管完成判断并回复后，在锁保护下先追加 `request.acked` 事件，再以 `atomicWrite` 写出含 `resolution` 回执段的新文件到临时名后原子迁至 `done/<id>.md` 并移除 `doing/<id>.md`（或在同目录原子覆盖 `doing/<id>.md` 后 `renameSync` 至 `done/<id>.md`），确保 `done/` 凭证永不半写。

---

## 4. 纸条唯一格式契约（Single Source of Truth）

所有字段、类型、编码与规范化规则均唯一定义于 `core/requests.ts`，DSH 插件与独立服务**禁止各自增减或重命名字段**。

### 4.1 编码与文件结构

- 编码：**UTF-8（无 BOM）**，行尾统一为 **LF (`\n`)**，文件大小上限 **32 KiB**（超限直接拒绝解析，防 DoS/上下文膨胀）。
- 结构：与 `goal.md` 同风格的 **JSON frontmatter**（避免 YAML 缩进歧义与隐式类型转换，且严格 `JSON.parse` 校验字段白名单）+ Markdown 正文：

```markdown
---
{
  "schema_version": 1,
  "id": "202612091204.2d711642a9c0e1b3",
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
    "verified": true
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
  "content_hash": "2d711642a9c0e1b3",
  "token": "hmac-sha256:e4b90a17c3f28d51b604e9a2c71f38d0"
}
---

## 请求说明

用户在看板点击派发，希望主管评估并启动执行。

## 主管回执（仅 done/ 阶段追加，不参与签发哈希/HMAC）

- 结单时间：2026-12-09T20:06:02.119+08:00
- 处理主管：agent:session-xxx
- 裁决结论：accepted | deferred | rejected
- 说明：已核对判据并启动 att-002。
```

### 4.2 字段规范表

| 字段 | 类型 | 必填 | 约束与语义 |
|---|---|---|---|
| `schema_version` | `1`（整型常量） | 是 | 未知版本号一律拒绝消费（fail-closed） |
| `id` | `string` | 是 | 必须严格等于文件名去掉 `.md` 后缀，匹配 `/^\d{12}\.[0-9a-f]{16}$/` |
| `created_at` | `string` | 是 | 毫秒级 ISO-8601（`core/events.ts:33` `nowIsoMs()`），与文件名分钟前缀同时保留 |
| `nonce` | `string` | 是 | 16 位小写十六进制（64 bit CSPRNG），保证同分钟/同毫秒并发写不撞名 |
| `root_fingerprint` | `string` | 是 | `sha256(canonicalGraphRoot).slice(0, 16)`，用于 root 同源校验（见 §9） |
| `authority.kind` | `"serve" \| "dsh-plugin"` | 是 | 签发权威类别（见 §5.3 权威隔离） |
| `authority.id` | `string` | 是 | 权威进程启动时生成的随机实例标识（非密钥、可用于诊断区分「重启作废」与「异源权威」） |
| `source.harness` | `string` | 是 | 真实来源宿主（如 `"web-board"` / `"dsh"` / `"claude-code"` / `"codex"` / `"unknown"`） |
| `source.session_id` | `string` | 是 | 发起会话 ID；不可确认时必须填 `"unknown"`，**禁止伪造或轻信客户端自报值** |
| `source.actor` | `string` | 是 | 服务端认证得到的真实 actor（如 `human:web`、`mcp:local-service`、`agent:<sessionId>`） |
| `source.verified` | `boolean` | 是 | 标识 `session_id` 是否经服务端/宿主运行时强确认（如 DSH 插件内可强确认会话 ID ⇒ `true`；HTTP MCP 固定 actor 下外部 TUI 会话 ID 不可确认 ⇒ `false`） |
| `target.goal` | `string \| null` | 是 | 目标编号（如 `"g-657"`），全局类请求可为 `null` |
| `target.action` | `"dispatch" \| "review" \| "nudge" \| "note"` | 是 | 显式枚举动作；**均为请求意图，绝不自动执行** |
| `target.payload` | `object` | 是 | 建议性参数（如 `{ task_type, card, guidance }`），禁止包含 `actor`/`approval`/`human`/`token` 等保留键（沿用 `core/service/mcp.ts:200-202,296`） |
| `reason` | `string` | 是 | 非空人类可读说明，单条长度上限 2000 字符 |
| `content_hash` | `string` | 是 | `sha1(canonicalPayload).slice(0, 16)`，必须等于文件名中的 `<shortHash>` |
| `token` | `string` | 是 | `hmac-sha256:<32 hex>`（HMAC-SHA256 截断 128 bit = 32 hex），由权威进程内存 secret 签发 |

### 4.3 规范化串（Canonicalization）算法

为消除键序与空白差异、同时允许 `done/` 阶段在正文末尾追加「主管回执」而不破坏原始签名，规范化串**仅覆盖不可变签发载荷**，由 `core/requests.ts` 的单一函数 `canonicalizeRequestPayload(input)` 生成（固定顺序的 JSON 数组序列化，无额外空格，UTF-8 编码）：

```ts
// 拟议伪代码（归属 core/requests.ts，当前未实现）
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
  target.goal,
  target.action,
  stableJson(target.payload), // 按键名 ASCII 字典序递归排序
  reason,
]);

// 防篡改短哈希（沿用 core/ops.ts:6354）
const content_hash = createHash("sha1").update(canonicalPayload, "utf8").digest("hex").slice(0, 16);

// 鉴权签名（128 bit 截断，比对时必须使用 crypto.timingSafeEqual）
const tokenHex = createHmac("sha256", memorySecret).update(canonicalPayload, "utf8").digest("hex").slice(0, 32);
const token = `hmac-sha256:${tokenHex}`;
```

> **为什么截断为 32 hex（128 bit）而非 16 hex（64 bit）**：文件名 `<shortHash>` 为求短沿用 `core/ops.ts:6354` 的 16 hex；正文内 `token` 不占文件名长度，保留 128 bit（32 hex）可提供充分抗碰撞与防爆破裕度，且体积仅增 16 字节。校验时必须对等长 `Buffer` 使用 `timingSafeEqual`（复用 `core/service/credentials.ts:19` 惯例）。

---

## 5. 密钥生命周期、权威作用域与降级边界

### 5.1 内存态 secret 生命周期（全程不落盘）

1. **生成**：权威进程（`goal-graph serve` 或 DSH 插件实例）启动初始化时，调用 `generateSecret(32)`（`core/service/credentials.ts:59`，OS CSPRNG 256 bit）在**进程堆内存**中生成 `memorySecret`，同时生成非秘密的 `authorityId`（如 `auth-${randomBytes(6).toString("hex")}`）和诊断指纹 `keyFingerprint = sha256(memorySecret).slice(0, 12)`。
2. **绝不落盘、绝不打印**：`memorySecret` **从不写入任何文件**（不进 `.dsh-graph/`、不进 `XDG_STATE_HOME`、不进环境变量、不进日志、不进 HTTP 响应或错误文案）。该模式与 `core/service/credentials.ts:12` 中 `WebSessionStore`（`core/service/credentials.ts:333`）「会话秘密存于内存、不落盘、重启即失效」一脉相承；而落盘的 0600 凭据仅限既有的 MCP Bearer token（`core/service/serve.ts:7`、`core/service/credentials.ts:7-10`）。
3. **重启即轮换与作废语义**：
   - 权威进程退出或重启 ⇒ 旧 `memorySecret` 随进程内存销毁 ⇒ 新进程产生全新的 `memorySecret` 与 `authorityId`。
   - 磁盘上残留的旧未消费纸条（`todo/`）在新进程复算 HMAC 时必然失败 ⇒ **一律判定为已作废（`invalidated_by_restart` / `token_mismatch`）**，不再投递给主管，由发起方按需重新发起。
   - 纸条被明确定义为**短暂意图**而非持久队列数据，此取舍经负责人显式裁决接受。
4. **用户可观察表现（禁止静默）**：
   - **Web 看板**：展示 `requests/todo/` 列表时，将签名失效条目显式标灰并显示提示：「`签发服务已重启（权威已轮换），该纸条签名已作废，请重新发起。`」，附「一键清理」按钮。
   - **校验/查询响应**：在返回体中附带 `invalidated_count` 与 `skipped_reasons`（仅含原因码与 `request_id`，不含密钥或原文），使客户端与用户清晰感知「有纸条因重启作废」。
   - **诊断与事件留痕**：首次检测到某 `request_id` 签名失效时向 stderr 写一行诊断日志（含 `request_id`、`authority.id`、`current_authority_id`、`keyFingerprint`）并在事件流记一次 `request.rejected`（按 `request_id` 去重，避免周期轮询重复刷事件）。

### 5.2 权威作用域：成立形态 vs 不成立形态

**铁律**：纸条的**签发（签 `token`）**与**校验（验 `token`）**必须由**同一个权威进程**承担；两个不同进程各自持有独立内存 secret，**互不承认对方签发的纸条**。

| 运行形态 | 共享同一内存权威？ | 纸条通道状态 | 行为与降级要求 |
|---|---|---|---|
| **① 独立服务 HTTP 形态**：MCP 客户端使用 `--transport http` 连接 `goal-graph serve`（`scripts/mcp/index.mjs:8`，发包对应 `packages/goal-graph-mcp/lib/index.mjs`），浏览器访问同一 `serve` 进程的 Web 看板（`core/service/server.ts:5-6`） | **是**（Web API 与 `/mcp` 同进程共享 `RequestAuthority`） | **✅ 成立** | 看板写纸条、HTTP MCP 会话写纸条、hook 凭 Bearer 向同一 `serve` 索取已校验列表，全链路成立 |
| **② DSH 插件多会话形态**：多个 DSH 会话运行在同一 DSH 插件实例下（`dsh-graph-host/index.js`） | **是**（插件实例内存天然在同进程各会话间共享） | **✅ 成立（无需 `serve`）** | 不依赖 `goal-graph serve`，与 `docs/g622-local-web-mcp-design.md:11`「新服务不是 DSH 的前置依赖」一致 |
| **③ 纯 `stdio` MCP + 独立 `goal-graph serve` 看板**（或 `goal-graph mcp` 复用了另一 `pid` 的自动 Web 服务，`core/service/stdio-mcp.ts:414` `reused pid=...`） | **否**（`stdio` MCP 子进程与独立 `serve`/外部 Web 进程内存隔离，无共享 secret） | **❌ 不可用（fail-closed）** | **必须如实报错并说明原因，禁止静默丢弃或降级为无校验读取**（见下方错误文案） |
| **④ DSH 插件与 `goal-graph serve` 同时运行于同一 `graphRoot`** | **否**（两权威各自独立、各自轮换） | **隔离运行，不跨权威流通** | 各自只消费本 `authority.id` 签发的纸条；遇到 `authority.kind`/`authority.id` 不同的纸条记为 `foreign_authority` 跳过，**不得误删对方活跃纸条** |

> **对 `goal-graph mcp`（`stdio`）自启内嵌 Web 的补充说明**：`core/service/stdio-mcp.ts:407-418` 在单会话首次启动且未传 `--no-web` 时可能在本进程内启动临时 Web（`started pid=${process.pid}`），但第二个会话进入同工作区时会 `reused pid=<他人>` 形成跨进程分裂，且进程随首个 stdio 会话退出即销毁。因此本设计明确规定：**外部 TUI 宿主使用纸条通道的标准成立形态是 `--transport http` 连接显式 `goal-graph serve`**；纯 `stdio` 形态默认将纸条接口置为不可用并显式报错，避免出现「第一个窗口偶尔能用、第二个窗口神秘失效」的非确定性行为。

**纯 `stdio` / 无共享权威时的显式拒绝文案（拟议）**：

```json
{
  "ok": false,
  "code": "E_FORBIDDEN",
  "reason": "request_authority_unavailable",
  "message": "纸条通道在纯 stdio MCP 形态下不可用：签发密钥驻留权威进程内存且不落盘，当前 stdio 进程与独立看板进程无共享权威。请改用 `goal-graph serve --allow-write` 启动共享权威，并将 MCP 客户端切至 `--transport http` 连接同一服务后重试。"
}
```

---

## 6. hook 零密钥、索取式校验与接口契约

### 6.1 核心机制：校验发生在模型看到内容之前

TUI 宿主的 hook 脚本**绝不持有 HMAC secret、绝不直接读 `.dsh-graph/requests/todo/` 文件内容转发给模型**：

1. hook 仅读取环境变量中的既有 MCP Bearer token（默认 `GOAL_GRAPH_MCP_TOKEN`，来源为 `core/service/serve.ts:7` 初始化的 0600 凭据文件，`scripts/mcp/index.mjs:17`）；
2. hook 向同一 `goal-graph serve` 权威进程发起本地 loopback HTTP 请求；
3. 权威进程完成全部机械校验（传输边界 → Bearer 鉴权 → root 同源校验 → 扫描 `todo/` → 文件名与正文 `content_hash` 比对 → `timingSafeEqual` 复算 HMAC `token` → 与事件流对账去重）；
4. 仅将**全部校验通过**的待办纸条返回给 hook；不匹配的纸条（伪造、篡改、重启作废、异源权威）**绝不返回、绝不转发给主管模型**，不消耗主管上下文 token。

### 6.2 HTTP 端点形态与鉴权隔离

**关键架构约束**：`core/service/server.ts:9-13,296-312` 明确规定 `/api/*` **一律拒绝 Bearer 凭据**（确保 MCP token 永不升格为 `human:web` Web 会话/审批权）。因此 hook 与 HTTP MCP 客户端使用的 Bearer 鉴权接口**绝不能**挂在 `/api/*` 下，而应挂在 `/mcp/` 命名空间下，复用 `POST /mcp` 的同一认证边界（`core/service/server.ts:259-278`）：

- **路由**：`GET /mcp/requests/pending`（可选 query：`expected_root_fp=<16 hex>&limit=<1..20>`；仍经过 `hasTokenLikeParam` `core/service/mcp.ts:140` 拒绝任何 URL 凭据参数）
- **传输边界**：与 `/mcp` 相同，先过 `checkRequestBoundary`（`core/service/server.ts:215`，仅 loopback + Host/Origin 白名单）
- **鉴权方式**：仅接受 `Authorization: Bearer <GOAL_GRAPH_MCP_TOKEN>`，经 `credentials.verify(bearer)` 校验（`core/service/server.ts:266`）。**关键性质**：能调用该接口 ⟺ 已持有合法 MCP Bearer token（本就是 sanctioned 路径，不引入新提权面）。
- **Web 看板发起纸条路由**（属于 Web UI 操作，走既有 Cookie 边界）：`POST /api/dsh-graph/requests` 与 `DELETE /api/dsh-graph/requests/<id>`（仅认 `human:web` HttpOnly Cookie + 同源 `Origin`，见 `core/service/server.ts:313-319` 与 `core/service/web-routes.ts:10-12`，同样拒绝 Bearer）。

### 6.3 请求/响应与拒绝文案示例（拟议）

**成功响应（HTTP 200）**：

```json
{
  "ok": true,
  "root_fingerprint": "a1b2c3d4e5f60718",
  "authority_id": "auth-9c4f1e2a0b7d",
  "supervisor_session": "mcp:local-service",
  "pending": [
    {
      "id": "202612091204.2d711642a9c0e1b3",
      "created_at": "2026-12-09T20:04:15.382+08:00",
      "source": {
        "harness": "web-board",
        "session_id": "unknown",
        "actor": "human:web",
        "verified": true
      },
      "target": { "goal": "g-657", "action": "dispatch", "payload": { "task_type": "fix" } },
      "reason": "用户在看板点击派发，希望主管评估并启动执行。"
    }
  ],
  "diagnostics": {
    "rejected_invalid_token": 0,
    "rejected_tampered_hash": 0,
    "skipped_foreign_authority": 0
  }
}
```

**典型拒绝响应与文案**：

| 场景 | HTTP 状态码 | 错误码（沿用 `core/service/queries.ts:25-31`） | 拒绝文案 | 留痕动作 |
|---|---|---|---|---|
| 缺 Bearer 或 Bearer 错误 | `401` | `E_FORBIDDEN` | `未认证：请提供合法的 Authorization: Bearer <GOAL_GRAPH_MCP_TOKEN>` | `noteReject("mcp_unauthorized")`（`core/service/server.ts:274`），不触碰 store |
| URL query 携带 token | `401` | `E_FORBIDDEN` | `MCP 端点不接受 URL query 凭据参数` | `noteReject("mcp_query_token_forbidden")` |
| 携带 `expected_root_fp` 与权威不符 | `409` | `E_INPUT` | `graphRoot 不一致：期望指纹 <exp>，当前权威指纹 <act>（<canonicalGraphRoot>），拒绝读/写纸条` | stderr 诊断日志（不静默返回空列表） |
| 单个纸条 HMAC 不匹配 / 哈希篡改 | （该条过滤，其余合法项正常返回 `200`） | 内部原因：`token_mismatch` / `hash_mismatch` | stderr：`[requests] reject id=<id> reason=<reason> authority=<aid> current=<cid>` | 事件流单次去重写入 `request.rejected` |
| 非主管身份调用消费/领用/结单 | `403` | `E_FORBIDDEN` | `消费被拒：仅当前主管会话（supervisor.session=<expected>）可领用或回写纸条，当前调用身份为 <actual>` | 事件流写入 `request.consume_denied`（含 `request_id`、`caller`、`expected_supervisor`） |

---

## 7. 授权模型、子代理能力裁剪与三宿主实测结论

### 7.1 非对称授权模型（写权限边界与消费高权）

1. **写侧授权边界（按能力裁剪收紧后的最终口径）**：
   - 写权限以**「持有合法 MCP token（HTTP 权威形态）/ 持有 goal-graph 纸条签发工具（DSH 非子代理会话或 Web `human:web` 看板）」**为界。
   - 任何具备该能力的非子代理会话/harness/看板均可写纸条，主管**一视同仁读取与回复**。
   - **子代理明确排除在外**：子代理直接向主代理回报，不得通过纸条通道反向指挥主管。
2. **消费侧高权（绝不放松）**：
   - 只有满足 `callerSessionOrActor === readSupervisorSession(root)`（`core/ops.ts:702`）的当前主管可把纸条从 `todo/` 迁入 `doing/` 并回写 `done/`。
   - 非授权身份尝试消费 ⇒ 返回 §6.3 的 `E_FORBIDDEN` 可读拒绝文案并写 `request.consume_denied` 事件，**禁止静默失败**。
   - **外部 MCP 主管身份说明**：当外部 TUI 会话经用户显式指令调用 `graph_claim_supervisor`（`core/service/write-commands.ts:144`）接管主管时，`project.yaml` 的 `supervisor.session` 为 `mcp:local-service`。此时 HTTP MCP 通道下同一权威的 `mcp:local-service` 身份匹配 `readSupervisorSession(root)`；若当前 `supervisor.session` 为某个 DSH 会话（如 `session-xxxx`），外部 MCP 会话尝试消费纸条将被**明确拒绝**，防止外部工具越权抢消费 DSH 主管的纸条。
3. **为何写侧开放不绕过 `core/service/mcp.ts:211` 的 fail-closed 边界**：
   - **永不自动执行**：纸条只代表「一条待办意图」，写入 `todo/` 不会触发任何子代理创建、文件修改或状态迁移；是否据此派发、如何派发或直接拒绝，**100% 由主管自主判断**。
   - **工具面不变**：外部 MCP 服务端在任何写模式下仍**不注册** `graph_start_attempt`、`graph_resolve_accept`，且 `graph_transition` 仍拒绝 `to=delivered`（`core/service/mcp.ts:126,210-211`；`core/service/write-commands.ts:80-102`）。
   - **审批权不升格**：MCP Bearer token 仍被 `/api/*` 拒绝（`core/service/server.ts:302-312`），不能伪造 `human:web` 审批；反过来 Web 看板用户点「派发」只是留纸条请主管评估，同样不越过主管侧执行边界。
   - **来源真实可追溯**：`source.actor` 与 `source.harness` 由权威进程按认证通道写入，客户端在参数中注入 `actor`/`human`/`approval` 会被 `RESERVED_PARAM_KEYS` 直接拒绝（`core/service/mcp.ts:200-202,296`）；外部无法确认的 `session_id` 如实标 `"unknown"` + `verified: false`。

### 7.2 子代理能力裁剪原则

沿用本项目既有安全模型 —— **「不提供能力」优于「运行时靠模型自律拦截」**：
- 独立服务既有先例：`core/service/mcp.ts:126` 写模式关闭时，写工具名根本不注册进 `tools/list`。
- DSH 插件既有先例：`dsh-graph-host/index.js:13171-13225` 通过 `ctx.on("agent/created", ({ agent }) => agent.ctx.tools.restrict({ deny }))` 实现会话级工具面真裁剪（量测口 `ctx.tools.schemas(agent)`）。未来落地纸条工具时，DSH 插件在 `agent/created` 中识别子代理会话，将纸条签发/消费工具（或按角色受限的 `graph_*` 工具）从子代理可见面真正移除。
- 外部 TUI 宿主侧：目标是在宿主派发子代理的配置中**不向子代理暴露 `goal-graph` MCP 工具**，使子代理既拿不到签发接口（算不出内存 HMAC），手写 `.dsh-graph/requests/todo/` 文件也会被 hook/权威的 HMAC 校验直接丢弃。

### 7.3 三宿主实测结论（Claude Code / Codex / Kimi）

> **实测口径**：遵循仓库既有验证纪律（参照 `plugins/codex/INSTALL.md` §9 与 `plugins/opencode/INSTALL.md` §8），**仅将本机实际执行并含负向对照的结论记为已实测**；本机无在线 LLM 上游或未安装 CLI 的项目一律明标 **`UNVERIFIED`**，绝不假设支持。
> **现状核实**：检查本基线 `plugins/claude-code/.mcp.json`、`plugins/codex/.mcp.json`、`plugins/opencode/opencode.json` 及各 `.claude-plugin/plugin.json`，三份既有插件定义目前**均无** `allowedTools` / `disallowedTools` / `permissions` / `tools` 或 hooks 配置（且仓库 `plugins/` 下无 Kimi 插件目录）。

| 宿主 | 本机环境与版本 | 已实测项（含负向对照证据） | 配置写法（拟议 / Schema 级） | 仍标 `UNVERIFIED` 的边界 |
|---|---|---|---|---|
| **Claude Code** | 已安装：`2.1.332`（`node .../claude-code/cli-wrapper.cjs --version`） | ① `--help` 确认存在 `--agents <json-or-file>`、`--disallowedTools`、`--strict-mcp-config`、`--mcp-config`。<br>② 本地 `--bare --agents ... --print "hi"` 在登录前即执行 Zod schema 校验，**负向对照**：传 `disallowedTools: 123` 报错 `expected array, received number`；传 `mcpServers: 123` 报错 `expected array, received number`；传 `tools: 123` 报错 `expected array, received number`；缺 `prompt` 报错 `expected string, received undefined`。<br>③ **正向对照**：传 `{"worker":{"description":"test","prompt":"work","disallowedTools":["mcp__goal-graph__*"],"mcpServers":[]}}` 通过 schema 校验进入认证阶段（输出 `Not logged in · Please run /login`）。<br>④ 二进制符号确认含 `disallowedTools`、`mcpServers`、`hooks.json`、`PreToolUse`、`PostToolUse`、`UserPromptSubmit`、`Stop`、`SubagentStart`、`SubagentStop`。 | 两种候选写法：<br>1) `.claude/agents/worker.md` frontmatter 或 `--agents` JSON 显式声明 `disallowedTools: ["mcp__goal-graph__*"]` 与 `mcpServers: []`；<br>2) `claude agents` / 独立后台会话可用 `--strict-mcp-config` 不加载 `goal-graph`。 | **`UNVERIFIED`**：本机未登录在线 LLM 上游，未能在真实会话中通过 `Agent` 工具派发自定义子代理并观测运行时工具列表确认 `mcp__goal-graph__*` 确实被移除（特别是通配符 `mcp__goal-graph__*` 在子代理 `disallowedTools` 中的匹配语义及 `mcpServers: []` 是否阻断继承父会话插件 MCP，须在线真机实测确认）。 |
| **Codex** | 已安装：`codex-cli 0.166.0`（`/home/miuzel/.local/bin/codex`） | ① `codex features list` 确认 `hooks = stable (true)`、`multi_agent = stable (true)`。<br>② 会话级 MCP 禁用与工具裁剪：**负向对照** `codex app-server --strict-config --print-startup-config` 对 `[mcp_servers.goal-graph] definitely_unknown_mcp_key = true` 报错退出（exit 1, JSON-RPC `-32600`）；**正向对照**接受 `enabled = false` 与 `disabled_tools = ["graph_create_goal"]`。<br>③ 运行时 `codex app-server --stdio` 的 `mcpServerStatus/list` 对照：`enabled = false` 时 `tools: {}, toolsError: null`（不拉起不握手）；`enabled = true` 时真实拉起并进入 MCP 握手。<br>④ **关键负向对照**：对 `[agents.worker]` 内未知键及 `config_file = "worker.toml"` 内未知键，`--strict-config --print-startup-config` **均未校验**（仍返回 exit 0），说明启动期配置检查不覆盖子代理 `config_file`。<br>⑤ 原生二进制字符串含 `hooks.json`、`config_file`、`enabled_tools`、`disabled_tools`、`PreToolUse`、`PostToolUse`、`UserPromptSubmit`、`SessionStart`、`SubagentStart`、`SubagentStop`、`Stop`。 | 候选写法（`~/.codex/config.toml` + `worker.toml`）：<br>`[agents.worker]`<br>`description = "执行子代理"`<br>`config_file = "worker.toml"`<br>并在 `worker.toml` 中写：<br>`[mcp_servers.goal-graph]`<br>`enabled = false`（或 `disabled_tools = [...]`） | **`UNVERIFIED`**：① `[agents.<role>] config_file` 在真实 `spawn_agent` 运行时是否真正生效并禁用/裁剪父会话的 `goal-graph` MCP 工具；② 通过 `codex plugin add goal-graph@goal-graph` 安装的插件级 MCP 服务器能否被子代理 `worker.toml` 中的 `[mcp_servers.goal-graph] enabled = false` 覆盖禁用。以上两项均待在线 LLM 真机实测。 |
| **Kimi**（`kimi` / `kimi-code`） | **本机未安装**（`which kimi kimi-code` 无结果，全路径搜索无命中；仓库 `plugins/` 无 Kimi 目录） | 无（未安装 CLI，无法执行任何本地探针） | **不可给出来源未经核实的配置写法** | **全部 `UNVERIFIED`**：子代理限制 MCP 工具面支持度、配置语法、原生 hooks 支持度与事件名**均未核实**，不得假设支持。 |

> **工程结论**：在三宿主运行时子代理裁剪均获得在线真机证据之前，实施路线图必须将其列为前置验证项，且**不得**在文档或 UI 中宣称外部 TUI 宿主已完全封堵「子代理经继承 MCP 工具代签纸条」路径（仍由 §7.1 的消费高权与主管自主判断兜底）。

---

## 8. 唤起、轮询策略与无 hooks 兜底

### 8.1 TUI 宿主：经 hook 轮询（挂载点与示例配置）

#### 8.1.1 通用零密钥 hook 辅助脚本（拟议）

hook 脚本不接触 `.dsh-graph/requests/` 文件、不持有签名 secret，仅以短超时（≤1.5s）+ 本地节流文件（如 `${XDG_RUNTIME_DIR:-/tmp}/gg-req-poll-<root_fp>.ts`，冷却 ≥15s）调用权威进程 `GET /mcp/requests/pending`：

```bash
#!/usr/bin/env bash
# 拟议示例脚本（当前未实现）：零密钥，仅用既有 MCP Bearer 向权威索取已校验待办
set -euo pipefail
: "${GOAL_GRAPH_SERVE_URL:=http://127.0.0.1:7788}"
: "${GOAL_GRAPH_MCP_TOKEN:?需导出 GOAL_GRAPH_MCP_TOKEN（对应 serve 0600 凭据）}"
ROOT_FP="${GOAL_GRAPH_ROOT_FP:-}"
STAMP="${XDG_RUNTIME_DIR:-/tmp}/gg-req-hook-${ROOT_FP:-default}.ts"
NOW="$(date +%s)"
if [ -f "$STAMP" ] && [ $((NOW - $(cat "$STAMP" 2>/dev/null || echo 0))) -lt 15 ]; then
  exit 0
fi
printf '%s' "$NOW" > "$STAMP"

QS="limit=5"
[ -n "$ROOT_FP" ] && QS="${QS}&expected_root_fp=${ROOT_FP}"
RESP="$(curl -fsS --max-time 1.5 \
  -H "Authorization: Bearer ${GOAL_GRAPH_MCP_TOKEN}" \
  "${GOAL_GRAPH_SERVE_URL}/mcp/requests/pending?${QS}" 2>/dev/null)" || exit 0

# 仅当 pending 非空时输出紧凑摘要（≤5 条，单条 ≤120 tokens），不向模型倾倒长正文
node -e '
  const d = JSON.parse(process.argv[1]);
  if (!d.ok || !Array.isArray(d.pending) || d.pending.length === 0) process.exit(0);
  const lines = d.pending.slice(0, 5).map(r =>
    `- [${r.id}] goal=${r.target?.goal ?? "-"} action=${r.target?.action} from=${r.source?.harness}/${r.source?.actor}: ${String(r.reason ?? "").slice(0, 100)}`
  );
  console.log(`[goal-graph 待办纸条 ${d.pending.length} 条（已由权威进程校验）]\n` + lines.join("\n") + "\n请主管自主判断是否领用处理。");
' "$RESP"
```

#### 8.1.2 Claude Code 挂载点与示例配置（拟议）

- **推荐挂载点**：
  1. `UserPromptSubmit`：用户发消息前检查一次，实时把看板留下的待办带入当前回合；
  2. `Stop`：主代理一轮回复结束时检查一次（配合 ≥15s 节流，避免死循环唤醒）；
  3. （可选）`PostToolUse`：仅匹配低频完成态工具，且必须受脚本内 ≥15s 冷却保护，避免每次工具调用打请求。
- **示例片段（`.claude/settings.json` 或插件 `hooks/hooks.json`，拟议）**：

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "goal-graph request-hook-poll --timeout-ms 1500",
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
            "command": "goal-graph request-hook-poll --timeout-ms 1500 --min-interval-sec 15",
            "timeout": 3
          }
        ]
      }
    ]
  }
}
```

> 注：上述配置结构依据 Claude Code 2.1.332 二进制确认的 `hooks.json` / `UserPromptSubmit` / `Stop` 事件名拟定，实际插件内挂接与回合注入格式须在实现阶段在线真机验证（当前标 `UNVERIFIED`）。

#### 8.1.3 Codex 挂载点与示例配置（拟议）

- `codex-cli 0.166.0` 已实测 `hooks` feature 为 `stable (true)`，原生二进制包含 `hooks.json` 及 `UserPromptSubmit`、`Stop`、`SessionStart` 等事件符号。
- 挂载策略与 Claude Code 一致（优先 `UserPromptSubmit` + `Stop`，配合 ≥15s 节流），使用同款零密钥 `goal-graph request-hook-poll` 命令。
- **`UNVERIFIED` 标注**：Codex `hooks.json` 的精确字段路径、stdout 注入上下文协议以及 `Stop` hook 是否支持非阻塞提示而不反复重入回合，本机离线环境未跑通真机回合，标为 **`UNVERIFIED`**，实现前须先做 Codex hook 探针。

#### 8.1.4 Kimi 宿主

- hooks 支持度 **`UNVERIFIED`**（见 §7.3），直接按 §8.3 无 hooks 兜底方案运行。

### 8.2 DSH 插件：一轮结束后轮询与空闲退避策略

DSH 插件拥有宿主运行时事件面，**不需要**外部 shell hook，也不依赖 `goal-graph serve`：

1. **核心触发点（一轮结束后）**：复用 `dsh-graph-host/index.js:2558-2571` 的 `onEvent("agent/status", payload)` 监听当前主管会话（`agent.session.id === readSupervisorSession(root)`）从 `running` 转为 `idle` 的瞬间。
2. **「不宜太频繁」的量化口径**：
   - **活跃期间禁轮询**：主管处于 `running` 状态时**不扫描、不打断**，避免干扰正在进行的工具调用或思考流。
   - **回合结束防抖 + 硬冷却下限**：`running → idle` 后延迟 **`2s`** 执行一次检查（合并连续工具子回合抖动）；相邻两次磁盘扫描之间强制保留 **`15s` 最小冷却下限**（硬红线，禁止 1–5s 高频轮询）。
   - **持续空闲指数退避**：若主管停留在 `idle` 状态且无新纸条，后台定时器按 **`30s → 60s → 120s → 300s`**（上限 5 分钟）逐级退避，极大降低空闲态磁盘与 CPU 开销。
   - **同进程零延迟唤醒优化（不破坏退避原则）**：当 DSH 内另一个会话调用纸条写工具落盘时，因为与主管同属一个 DSH 插件进程，写操作完成后可在内存直接标记 `dirty = true` 并复位退避计时；若主管当前已处于 `idle` 且已过 `2s` 防抖窗口，则立即安排一次投递，无需傻等 300s，也无需高频扫盘。
3. **投递通道与防重入**：
   - 复用 `dsh-graph-host/index.js:4970` 的 `agent.send(message, "next-turn", true)` 投递紧凑待办摘要（与 `care` 维护队列对齐，单次最多投递 5 条，已投递且仍在 `todo/` 的 `request_id` 记录 `lastNotifiedAt`，同一纸条在未变动时至少间隔 **10 分钟**才提醒一次，防止空转刷屏）。

### 8.3 无 hooks 宿主与「用户完全不知道有待办」最坏情况兜底

当宿主不支持 hooks（如 Kimi 现状或用户禁用 hooks）时，采用三层退路：

1. **显式拉取工具（拟议新增）**：在 MCP 工具面新增 `graph_pending_requests`（只读查询已校验待办列表，返回完整字段）与 `graph_claim_request` / `graph_ack_request` / `graph_create_request`（写模式按需注册，均绑定权威校验与消费授权）。
2. **既有只读工具附带极轻待办摘要**：在高频入口工具（`graph_board`、`graph_list_goals`、`graph_query_goal`）的 JSON 返回体顶部，**仅当 `pending_count > 0` 时**附加 `_pending_requests` 摘要字段（`pending_count === 0` 时完全省略该键）：
   ```json
   "_pending_requests": {
     "count": 2,
     "oldest_age_sec": 45,
     "items": [
       { "id": "202612091204.2d711642a9c0e1b3", "goal": "g-657", "action": "dispatch", "from": "web-board" }
     ],
     "hint": "调用 graph_pending_requests 查看完整理由并自主决定是否领用"
   }
   ```
3. **最坏情况兜底（无 hooks 且 TUI 长时间未调用任何 `graph_*` 工具）**：
   - 浏览器看板绝不假装「已送达执行」，而是在提交纸条后真实展示状态流转与等待时长（如：`已投递至 todo/ · 等待主管查收（已等待 1m 20s）`）；
   - 当一条纸条停留 `todo/` 超过 **60 秒**仍未被领入 `doing/` 时，看板弹出明确提示条，说明原因（「TUI 宿主未启用 hooks 或主管尚未轮询」）并提供**一键复制唤起短句**（如 `请调用 graph_pending_requests 查收我刚在看板提交的待办纸条`）以及连接诊断入口（核对是否使用 `--transport http` 连同一 `serve`）。

### 8.4 对提示词体积与工具 Schema Token 成本的评估

| 成本项 | 估算开销 | 控制策略（硬预算） |
|---|---|---|
| **新增 MCP 工具 Schema**（每轮随 `tools/list` 注入） | 现有写模式 MCP 共 42 个工具（`plugins/codex/skills/goal-graph/SKILL.md:27,52`）。若新增 4 个工具（`graph_create_request`、`graph_pending_requests`、`graph_claim_request`、`graph_ack_request`），每个工具描述+入参 schema 约 90–140 tokens，合计约 **+360 ~ +560 tokens / 轮**（若合并为 2 个工具如 `graph_request_send` + `graph_request_inbox` 可压至 **+220 ~ +300 tokens / 轮**） | 建议实现时控制新增工具数 ≤ 3 个（例如将 `claim` 与 `ack` 合并为一个带 `op: "claim" \| "ack" \| "clean"` 的工具，或与 `pending` 拆为「读 + 写」2 工具），并保持 description 单句化；纯只读 `serve` 仅暴露 `graph_pending_requests`（+100 tokens） |
| **既有工具返回体附带摘要**（`_pending_requests`） | `count === 0` 时 **0 tokens**；`count > 0` 时最多内嵌 3 条精简索引，合计 **≤ 80 tokens** | 绝不在既有工具返回体中内嵌纸条长正文 `reason` 或 `payload`，仅放 `id`/`goal`/`action`/`from` |
| **hook / DSH 注入提示词** | 单条待办摘要压缩至 **≤ 120 tokens**，单次投递上限 **5 条**（超量仅报 `其余 M 条请查收`），单轮注入硬上限 **≤ 650 tokens** | 避免纸条堆积把主管上下文窗口撑爆；`reason` 在注入摘要中截断至 100 字符，完整内容按需查询 |
| **DSH 引导提示词（`GUIDE_HINT`）** | 现有 `GUIDE_HINT` 约 ~120 字（`dsh-graph-host/index.js:13242`） | **不向子代理或普通会话的 `GUIDE_HINT` 写入纸条文件路径与格式细节**（保持子代理不知情与低 token 成本） |

---

## 9. root 同源保护（三方一致性校验）

### 9.1 静默失败根因

独立 Web 服务（`core/service/serve.ts:272`）、MCP 服务（HTTP 经 `serve` 或 stdio 经 `core/service/stdio-mcp.ts:152` `resolveMcpGraphRoot`）与 DSH 插件（`dsh-graph-host/index.js:7963,13207` 经 `core/root.ts:474` `resolveCanonicalRoot`）支持自定义目录名（`--graph-dir-name`）、显式分离根（`assertSeparatedRoots`，`core/service/config.ts:77-104`）、Git linked worktree 归一化与符号链接。若写纸条与读纸条指向不同 `graphRoot`，纸条会落在 A 目录而主管在 B 目录轮询，造成极难排查的静默失败。

### 9.2 统一指纹算法与校验点

- **规范化口径**：三方统一先走 `resolveCanonicalRoot`（工作区模式）或显式 `--root` 的 `realpathSync`（目录不存在时回退 `path.resolve`），去除末尾分隔符，计算 **`root_fingerprint = createHash("sha256").update(canonicalGraphRoot, "utf8").digest("hex").slice(0, 16)`**。
- **四个强制校验点（全部 fail-closed）**：
  1. **权威进程启动期（`goal-graph serve` / `startService` `core/service/server.ts:185`）**：
     - 校验 `existsSync(join(graphRoot, "events.jsonl"))`（未初始化时拒绝签发纸条，返回 `E_NOT_INITIALIZED`）；
     - 校验 `assertSeparatedRoots(graphRoot, executionWorkspace)`（沿用 `core/service/serve.ts:192`、`core/service/config.ts:77`）；
     - 计算并固化 `canonicalGraphRoot` 与 `root_fingerprint`，在 `initialize` 响应 `instructions`（`core/service/mcp.ts:218`）与 `/mcp/requests/pending` 响应中公开暴露，供客户端与 hook 核对。
  2. **hook / HTTP MCP 客户端配置与首次轮询期**：
     - 生成或运行 hook 时，从当前工作区本地解析期望 `canonicalGraphRoot`（调用同源 `resolveCanonicalRoot`），计算 `expected_root_fp` 作为查询参数传给 `GET /mcp/requests/pending?expected_root_fp=<fp>`；
     - 权威进程逐字比对 `expected_root_fp === authority.rootFingerprint`：不一致立即返回 HTTP `409` + 明确错误文案，**绝不返回空列表掩盖错位**。
  3. **Web 看板写纸条期**：
     - 看板前端加载时从权威进程获取 `root_fingerprint` 并在 `POST /api/dsh-graph/requests` 请求体中回传 `expected_root_fingerprint`；若中途后台重启并切到了另一个项目的 `serve` 端口，旧浏览器标签页的提交会被立即拦截，防止跨项目错投。
  4. **DSH 插件多会话期**：
     - 延续 `dsh-graph-host/index.js:13189-13207` 的唯一 workspace 口径（一律取 `agent.session.header.cwd` 经 `resolveCanonicalRoot` 归一化），每个 `root_fingerprint` 维护独立视图；会话 A（项目 X）不能给项目 Y 的主管写纸条。

**root 不一致时的标准失败文案（拟议）**：

```text
错误（root 同源校验失败）：客户端解析的看板根为 <clientRoot>（指纹 <clientFp>），但当前连接的权威服务指向 <serverRoot>（指纹 <serverFp>）。
已拒绝读/写纸条以防止静默丢失。请检查 `goal-graph serve --root` 与当前工作区 `--graph-dir-name` 配置是否一致。
```

---

## 10. 双通道一致性口径

### 10.1 真源划分铁律

- **事件流 `events.jsonl` 是唯一机读真源**：所有纸条生命周期迁移均必须**事件先行**（复用 `core/events.ts:47` `appendEvent` 与 `core/transaction.ts:413` `withTx`），再落盘/搬移文件：
  - `request.created`：纸条签发入 `todo/`
  - `request.claimed`：主管领用 `todo/ → doing/`
  - `request.acked`：主管回复结单 `doing/ → done/`（含裁决结论 `accepted | deferred | rejected` 与摘要）
  - `request.rejected`：权威校验拦截非法/篡改/重启作废纸条（按 `request_id` 去重）
  - `request.consume_denied`：非主管身份尝试消费被拒
  - `request.cleaned`：发起方主动清理 `done/` 凭证
  - `request.gc_reclaimed`：GC 兜底回收超时 `done/`、作废 `todo/` 或僵死 `doing/`
- **文件目录 `requests/{todo,doing,done}/` 仅作投递媒介与人类可读凭证**：
  - `todo/`、`doing/` 用于原子抢占与低开销目录列表；
  - `done/` 文件**仅作人类可读残留凭证，绝不作为机读状态真源**（看板历史查询、统计、幂等去重一律以事件流回放投影为准）。

### 10.2 不一致情形的判定与修复矩阵

| 不一致现象 | 典型成因 | 判定规则（以事件流为准） | 修复方向（幂等、可审计） |
|---|---|---|---|
| **① 事件有 `request.created`，但三态目录均无文件** | 事件追加成功后磁盘写失败（`tx.persist_failed`），或被人工删除 | 未落盘 / 已失踪，不阻塞后续纸条；看板显示 `投递未落盘（可重发）` | 无需补写文件（无内存正文或已过期），发起方可重新创建新纸条 |
| **② `todo/` 有文件，但事件流无 `request.created`** | 外部脚本/子代理手写文件，或极端异常拷贝 | 若 HMAC 不合法 ⇒ 直接按伪造/作废拦截（`request.rejected`）；即使签名合法也视为违反事件先行不变式 | 拒绝消费，写入 `request.rejected`（`reason: "unlogged_file"`）并保留现场待 GC 回收 |
| **③ 事件已有 `request.acked`（终态），但文件仍滞留 `todo/` 或 `doing/`** | 写完 `request.acked` 事件后进程崩溃，`renameSync` 未完成 | **事件流为真源** ⇒ 该纸条已结单，**绝不二次投递给主管** | 权威扫描发现时幂等补移至 `done/`（若 `done/` 已有则删除旧残留），记诊断日志 |
| **④ 文件在 `doing/`，但事件流无 `request.claimed`** | 人工手动 `mv` 或状态撕裂 | 非法状态 | 拒绝自动流转，标 `state_mismatch` 诊断，由人工/GC 清理 |
| **⑤ 事件有 `request.claimed` 且文件在 `doing/`，但长时间无 `request.acked`** | 主管会话崩溃、换会话或忘记结单 | 超过 `doing` 租约阈值（默认 **24 小时**）判定为僵死 | **禁止静默退回 `todo/` 自动重派**（防重复执行）；看板标「主管领用超时未回复」，由 GC 回收文件并记 `request.gc_reclaimed`（`reason: "doing_stale"`），需人工/发起方按需重发 |

---

## 11. `done/` 清理机制与 TTL/GC 兜底策略

### 11.1 正常路径：发起方（request 方）负责清理

为避免 `done/` 无限堆积，原则上由**发起纸条的一方**在确认回执后清理：
- **Web 看板发起**：看板收到 `request.acked` 回执并向用户展示结果后，用户点击「已知悉/关闭」（或在看板界面明确确认已读）触发 `DELETE /api/dsh-graph/requests/<id>`，由权威进程先写 `request.cleaned` 事件，再删除 `done/<id>.md`。
- **会话发起（DSH 会话 / HTTP MCP 会话）**：发起方轮询/查询到自己提交的 `request_id` 进入 `acked` 态后，调用清理动作（如 `graph_request_clean(id)`）删除 `done/<id>.md` 并记 `request.cleaned`。

### 11.2 TTL/GC 兜底策略（含作废纸条一并回收）

当发起方已离线、关闭浏览器或遗忘清理，以及权威进程重启导致大量旧 `todo/` 纸条因 secret 轮换而作废时，由权威进程执行低频 GC 兜底：

| 目标目录与类别 | 默认回收阈值 | 触发与互斥 | 事件留痕 | 说明 |
|---|---|---|---|---|
| `done/` 已结单凭证 | 结单后 **72 小时**（按 `request.acked` 时间优先，缺失时回退文件 mtime；可配置，下限 ≥ 1 小时） | 权威启动后延迟 60s 执行首次扫描，随后每 **15 分钟**低频触发（或写新纸条且距上次 GC ≥ 15 分钟时惰性触发）；全程持 `withLocalLock(root, "requests-gc", ...)` | **必须留痕**：逐条追加 `request.gc_reclaimed`（含 `request_id`、`dir: "done"`、`reason: "done_ttl"`、`created_at`、`reclaimed_at`） | 72 小时覆盖跨工作日人工复查；即使被删，完整回执摘要仍保存在 `events.jsonl` |
| `todo/` **已作废纸条**（因重启 secret 轮换导致 HMAC 失效，或哈希损坏/非法格式） | · 同 `authority.kind` 且 `authority.id !== current`（明确为本类服务重启遗留）：宽限 **1 小时**后回收（留给用户 1 小时窗口在看板看到「重启作废」提示）<br>· 格式损坏 / 哈希篡改：宽限 **1 小时**后回收<br>· **异源权威**（如 DSH 插件扫到 `authority.kind === "serve"` 的文件）：**不因 HMAC 不匹配立即删除**，仅当文件年龄超过 **24 小时**仍未被其原权威消费时兜底回收 | 同上 | **必须留痕**：追加 `request.gc_reclaimed`（`reason: "token_invalidated"` 或 `"malformed_or_tampered"` 或 `"foreign_stale"`） | **明确回答判据 12**：重启作废纸条**由 GC 一并回收**，同时用 `authority.kind` + 1 小时/24 小时双阈值避免误删另一个并存权威的活跃纸条 |
| `doing/` 僵死纸条 | 超过 **24 小时**无 `request.acked`（且若重启导致 token 已失效同样适用） | 同上 | **必须留痕**：追加 `request.gc_reclaimed`（`reason: "doing_stale"`） | 回收前先记事件，永不静默退回 `todo/` |

### 11.3 误删仍待人读凭证的风险评估

- **会不会误删仍待人工阅读的 `done/` 凭证？** 存在理论可能（例如用户周五下班后发起请求、周一晚才回看板查看，刚好超过 72 小时）。
- **缓解与兜底**：
  1. `done/` 计时起点取**结单时间**（`acked_at`）而非创建时间，保证人读窗口是完整的 72 小时；
  2. `done/` 文件**不是真源** —— `request.acked` 与 `request.gc_reclaimed` 永久保留在 `events.jsonl` 中，看板「历史请求」视图直接从事件流投影展示，磁盘文件被 GC 回收不会导致历史结论丢失；
  3. 阈值支持在项目配置中按需调大（例如 168 小时 / 7 天），但不允许设为无限以防目录膨胀。

---

## 12. 已知问题、风险口径更新与安全边界

> **重要声明**：**绝不在任何位置声称纸条通道「绝对可信」**。纸条通道是单机单用户下的低耦合意图投递机制，安全底线由「消费侧 `supervisor.session` 校验 + 纸条永不自动执行 + Human Gate 保留」共同托底。

### 12.1 伪造风险口径更新（随内存态 secret 裁决修正）

- **已关闭路径（不再成立）**：早期方案曾设想将 HMAC secret 落盘为 0600 凭据文件，对应存在「具备同 UID 文件系统读取能力的子代理/进程可偷读凭据文件并伪造合法纸条」的低风险残留问题。**由于现行定稿改为「签发密钥全程驻留权威进程内存、从不落盘、重启即轮换」，该「读取凭据文件伪造纸条」路径不再成立。**

### 12.2 真实保留的约束与残留风险

| 编号 | 约束 / 残留风险 | 严重性 | 现状与缓解措施 |
|---|---|---|---|
| **K-1** | **权威作用域限制与重启作废**：签发与校验必须在同一权威进程内完成；权威重启后既有未消费纸条立即作废；DSH 插件权威与 `goal-graph serve` 权威互不流通。 | 设计取舍（非漏洞） | 看板与诊断接口显式提示「重启已作废，请重新发起」，GC 按宽限期回收并记事件；明确告知用户纸条为短暂意图。 |
| **K-2** | **纯 `stdio` 形态不可用**：外部 TUI 使用默认零配置 `stdio`（`goal-graph mcp`）配合独立 `goal-graph serve` 看板时无共享内存权威，纸条通道不可用。 | 使用约束 | **fail-closed 显式报错**，引导用户切换至 `goal-graph serve --allow-write` + MCP `--transport http` 形态；绝不静默丢弃或降级为无校验读取。 |
| **K-3** | **外部三宿主子代理 MCP 工具裁剪运行时状态 `UNVERIFIED`**（见 §7.3）：若外部宿主实际运行中未成功把 `goal-graph` MCP 工具从子代理剥离，或子代理继承了宿主环境变量中的 `GOAL_GRAPH_MCP_TOKEN`（及同 UID 可读的 0600 Bearer token 文件），则子代理仍可能经 sanctioned HTTP 接口请求签发纸条（注意：这是调用签发接口，而非靠偷读 HMAC secret 伪造文件）。 | 中低风险 | ① 实现阶段先对 Claude Code / Codex / Kimi 逐一完成在线真机裁剪实测；② 建议外部宿主不把 `GOAL_GRAPH_MCP_TOKEN` 注入子代理环境；③ 即使子代理成功投递纸条，**消费仍由主管独享且永不自动执行**，主管结合上下文自主拒绝对方请求即可。 |
| **K-4** | **同 UID 进程内存读取边界**：同 UID 下具备 `ptrace` / 调试权限的恶意进程理论上可读取任意本用户进程内存。 | 架构范围外 | 延续 `docs/g622-local-web-mcp-design.md:15` 的单机单用户威胁模型，不抵御同 UID 恶意调试攻击。 |
| **K-5** | **无 hooks 宿主的投递延迟**：Kimi 等未确认 hooks 能力的宿主无法在回合边缘即时唤起，只能等待下次调用 `graph_*` 工具或人工复制提示词。 | 体验退化 | 看板超时 60s 给出显式等待提示与一键复制唤起短句（§8.3），绝不伪装成已派发执行。 |

---

## 13. 后续实施拆分建议（不属本目标交付）

本设计评审通过后，建议按以下独立实现目标渐进落地，每步均可独立验收：

1. **核心层（`core/requests.ts` + 单元测试）**：落盘格式契约、规范化串、`sha1` 短哈希、内存态 `RequestAuthority`（`generateSecret` + HMAC-SHA256）、`withLocalLock` + `atomicWrite` + `renameSync` 抢占（含 `ENOENT` 竞争测试）、事件先行、root 指纹校验与 GC 兜底。
2. **独立服务接入（`core/service/`）**：在 `server.ts` 接入进程级 `RequestAuthority`、`GET /mcp/requests/pending`（Bearer 鉴权）、`POST/DELETE /api/dsh-graph/requests`（Cookie 鉴权）、MCP 精简纸条工具及纯 `stdio` 形态显式报错；配套 `goal-graph request-hook-poll` 子命令。
3. **DSH 插件接入（`dsh-graph-host/index.js`）**：接入同一 `core/requests.ts`、插件级 `RequestAuthority`、`agent/status` 回合结束防抖+退避轮询、`agent.send(..., "next-turn", true)` 投递与 `agent/created` 子代理工具真裁剪。
4. **外部宿主真机实测与插件更新（`plugins/{claude-code,codex,...}`）**：在有在线 LLM 上游的环境中补齐 Claude Code / Codex / Kimi 的子代理 MCP 裁剪与 hooks 实测探针，按实测结果逐个更新插件定义与 `INSTALL.md` 验证表。

---

## 附录：本文引用的既有代码核对表

| 引用位置 | 核实内容 |
|---|---|
| `scripts/mcp/index.mjs:4-12,17` | 默认 `stdio` 与进阶 `--transport http`（发包后对应 `packages/goal-graph-mcp/lib/index.mjs`）及 `DEFAULT_TOKEN_ENV = "GOAL_GRAPH_MCP_TOKEN"` |
| `core/service/mcp.ts:126` | 写模式关闭时写工具名根本不注册（`isRegisteredTool`） |
| `core/service/mcp.ts:140` | `hasTokenLikeParam` 拒绝 URL query/body 中的伪 token 参数 |
| `core/service/mcp.ts:200-202,296` | `RESERVED_PARAM_KEYS` 拒绝客户端自报 `actor`/`approval`/`root`/`token` 等可信上下文字段 |
| `core/service/mcp.ts:210-211,216` | `initialize` 说明人工裁决与主管身份/执行派发 fail-closed；`capabilities: { tools: { listChanged: false } }` |
| `core/service/write-commands.ts:70,80-102,144` | `MCP_WRITE_ACTOR`、`HUMAN_GATE_TOOLS`（`graph_resolve_accept`、`graph_start_attempt`）、`WRITE_MODE_TRANSITION_TARGETS`（不含 `delivered`）、`graph_claim_supervisor` |
| `core/service/server.ts:5-13,185,215,259-278,296-319` | 同进程 Web/API/MCP；`/mcp` 认 Bearer、`/api/*` 认 Cookie 且拒 Bearer；`checkRequestBoundary` 传输边界；`noteReject` |
| `core/service/serve.ts:7,192,272` | `serve init` 生成 ≥256 bit 0600 凭据；`assertSeparatedRoots`；`runServe` |
| `core/service/credentials.ts:7-12,19,59,170,333` | `generateSecret`（OS CSPRNG ≥256 bit）、`timingSafeEqual`、`assertPrivateTree`（0700/0600）、内存态 `WebSessionStore` |
| `core/service/config.ts:77-104` | `assertSeparatedRoots` 绝对路径与 realpath 分离校验 |
| `core/service/stdio-mcp.ts:152,381,407-418` | `resolveMcpGraphRoot`、`runMcpCommand`、`ensureWorkspaceWebService`（`reused pid=...` / `started pid=...`） |
| `core/service/queries.ts:25-31` | `ServiceErrorCode` 7 个稳定服务错误码 |
| `core/service/web-routes.ts:10-12` | `WEB_ACTOR = "human:web"` 与 `webGraphRoute` 入口 |
| `core/ops.ts:702,719-764,6354` | `readSupervisorSession`、`writeSupervisorSession`（`withTx` + 事件先行 + `atomicWrite`）、`sha1(...).slice(0, 16)` 短哈希惯例 |
| `core/transaction.ts:413,452,469` | `withTx`、`withLocalLock`、`atomicWrite`（临时文件 + rename + 拒写 symlink） |
| `core/events.ts:33,47` | `nowIsoMs`（毫秒时间戳）、`appendEvent` |
| `core/root.ts:474,565-568` | `resolveCanonicalRoot`、`REQUIRED_IGNORE_ENTRIES` |
| `dsh-graph-host/index.js:2558-2571,4970,7963,13171-13225,13242` | `onEvent("agent/status", ...)`、`agent.send(message, "next-turn", true)`、`resolveCanonicalRoot`、`ctx.on("agent/created", ...)` + `at.restrict({ deny })`、`GUIDE_HINT` |
| `docs/g622-local-web-mcp-design.md:11,15` | 新服务不是 DSH 的前置依赖；单机单用户威胁模型 |
| `plugins/codex/skills/goal-graph/SKILL.md:27,52` | 外部宿主写模式当前共 42 工具（11 只读 + 31 写） |
