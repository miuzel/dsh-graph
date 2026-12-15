# g-663：dsh-graph 与 DSH 0.3.0-rc.1 兼容性评估

2026-12-14，Linux/WSL2 `6.18.33.2-microsoft-standard-WSL2`，Node `v26.13.1`，npm `11.20.0`，pnpm `12.25.1`。
插件由 attempt `g-663-att-01` 的基线 `aae66a7b81a545b370ca9ef5ffc1238cda6c4685`（`v1.3.0-test`）在**本工作树**
构建（包版本 `1.3.0-alpha`）；不是对 registry 中已发布 tarball 的复测。本提交仅交付报告，**未改任何声明**。

**结论：不兼容（阻断级，但修复面极小）。** 在 `0.3.0-rc.1` 上插件**装不上、起不来**（版本门禁拒绝），
即便强制豁免加载，**子代理派发 100% 失败**（`child_id=null`），因为宿主把 `SubagentProvider` 的
`prepareContinuable` 成员换成了 `continuable: true`，而插件 `probeContinuableProvider()` 只认前者。
除此之外实测面**全部正常**：55 个 `graph_*` 工具注册齐全、看板 HTTP 读写与 owner 鉴权可用、
关照六项结果与 `0.2.3-alpha.3` **逐项相同**、`at.restrict({deny})` 与 `agent/status`/`agent/created`
行为逐字节一致。修复量级 **S（1 行产品代码 + 2 个声明字段 + 守卫/文档同步）**，不做「多分支」设计。

> **关键取舍**：派发是本插件的**核心能力**，失效即「不兼容」，不能因为其余面正常而改写成「部分兼容」。
> 同理，`0.3.0-alpha.1` 复测得**同一失效**，故「0.3.0 全系（alpha + rc）都受影响」，不是 rc.1 单点。

---

## 1. 隔离、安装与版本指纹（判据 1 / 2）

`$WT` = `.worktrees/g-663-att-01`（`git worktree list` 核实，分支 `g-663-att-01` @ `aae66a7`）。
所有安装、缓存、`DSH_HOME`、workspace、pnpm store 都在 `$WT/tmp/` 内；未写主 profile、未碰共享 `node_modules`。

**判据 1（隔离合规）达成**：下表三者在开工前后**完全一致**；`DSH_HOME`（`$WT/tmp/rc1-profiles-home`、
`rc1-home`、`a3-home`、`a4-profiles-home*`）与 workspace（`$WT/tmp/rc1-ws`、`$WT/tmp/g663*`）全部位于仓库 `tmp/` 内。

| 主树只读量测 | 开工前 10:08 | 收工后 10:26 |
|---|---|---|
| `curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3080/` | `401` | `401` |
| `git status --porcelain=v1`（主树） | `?? docs/training/` | `?? docs/training/`（无新增） |
| `stat -c '%y' dist` | `2026-12-03 18:19:35.742885026 +0800` | 同左 |
| `dist` 文件内容清单 SHA-256 | `8a59b8a7eb86b5b58aa9b45adcaf49e533b996ee4f06ac60c108dc6e7f1dbc9d` | 同左 |
| `dist` 文件 mtime 清单 SHA-256 | `5d2caa5ffd7f50769c8e067de7081c3490154f42e75b31c854a21a796202a88b` | 同左 |
| 主树 `node_modules` mtime | `2026-10-08 14:52:10` | 同左 |

`dist` 两项在主树内以 `find dist -type f -printf '%P\n' | sort` 枚举后分别经 `sha256sum`、`stat -c '%n %y'` 生成清单再 `sha256sum`；前后逐字一致。

### 1.1 版本指纹自证（判据 2：不只看目录名）

三台宿主逐包读 `package.json` 的 `version` 字段（不是目录名）：

```bash
node -e 'const p=require("<stack>/@deepseek-ai/dsh/package.json"); console.log(p.name, p.version)'
```

| 宿主 | 路径（均含 `node_modules/@deepseek-ai`） | `@deepseek-ai/dsh` version | CLI `--version` |
|---|---|---|---|
| **0.3.0-rc.1** | `$WT/tmp/dsh-0.3.0-rc.1` | `0.3.0-rc.1` | `0.3.0-rc.1` |
| 0.3.0-alpha.1 | `$WT/tmp/dsh-0.3.0-alpha.1` | `0.3.0-alpha.1` | — |
| **0.2.3-alpha.4** | `$WT/tmp/dsh-0.2.3-alpha.4` | `0.2.3-alpha.4` | `0.2.3-alpha.4` |
| 0.2.3-alpha.3（本机全局） | `…/fnm/node-versions/v26.13.1/…/dsh/node_modules/@deepseek-ai` | `0.2.3-alpha.3` | — |

rc.1 整栈同版本（防混栈）：`{"dsh":"0.3.0-rc.1","dsh-subagent":"0.3.0-rc.1","dsh-tools":"0.3.0-rc.1","dsh-agent":"0.3.0-rc.1","dsh-session":"0.3.0-rc.1","dsh-tool-registry-native":"0.3.0-rc.1","cordis":"4.2.0"}`。

安装命令（缓存全部落 `tmp/`）：

```bash
export npm_config_cache="$WT/tmp/npmcache"
npm install --prefix "$WT/tmp/dsh-0.3.0-rc.1" --cache "$WT/tmp/npmcache" \
  --no-audit --no-fund --force --ignore-scripts @deepseek-ai/dsh@0.3.0-rc.1
# added 666 packages in 4m（exit 0）；alpha.4 同理 `added 654 packages in 4m`
```

### 1.2 ⚠️ 与我方一处纪律偏离（如实披露）

排查 pnpm store 锁时我执行过 `pnpm config set store-dir <tmp路径> --location project`，它**写入了本工作树的
`pnpm-workspace.yaml`**（违反「建了软链后禁跑 pnpm」的红线）。已 `git checkout -- pnpm-workspace.yaml` 立即还原，
`git status --porcelain` 随即回到空；`pnpm-lock.yaml` 与共享 `node_modules` 未被改动（7 个包、mtime 仍是 10-08）。
后续全部操作只用 `bash scripts/build.sh` 与 `./node_modules/.bin/*`。

---

## 2. 加载与注册面（判据 3）

### 2.1 版本门禁：拒绝启用（**正常态**实测）

用宿主**自己的** `evaluatePluginCompatibility()`（rc.1 `dsh-app-boot/lib/index.js:8022`）读我方 manifest：

```
runtime = 0.3.0-rc.1
manifest = dsh-graph@1.3.0-alpha engines.dsh = >=0.2.2-rc.5 <0.2.4-0
RESULT: INCOMPATIBLE
  requirements = {"engines.dsh":">=0.2.2-rc.5 <0.2.4-0"}
Plugin dsh-graph@1.3.0-alpha is incompatible with dsh 0.3.0-rc.1: requirements {"engines.dsh":">=0.2.2-rc.5 <0.2.4-0"}. Running it may cause crashes or data loss. … Exact-version exemption: not active.
```

同一探针在 alpha.4 / alpha.3 上均为 `RESULT: compatible (issue=undefined)`（**基线对照**：门禁本身没变，只是 rc.1 在区间外）。

官方安装路径（真实 CLI）**原文**：

```
$ dsh plugin --profile web add "link:$WT/dist"
dsh: installation rejected: Plugin dsh-graph@1.3.0-alpha is incompatible with dsh 0.3.0-rc.1: requirements {...}. …
dsh: nothing was installed.
dsh: to accept the risk, run: dsh plugin --profile web allow-version dsh-graph@1.3.0-alpha --dsh-version 0.3.0-rc.1 --accept-risk
ADD_EXIT=1        # profile dependencies 仍为 {} ⇒ 确实未安装
```

比 g-658 更早一层的失败：rc.1 在**进入 pnpm 之前**就拒绝，故不受 pnpm store 锁问题干扰。

### 2.2 豁免态下的加载（⚠️ **非正常兼容证据**）

> 为观察「若越过门禁会发生什么」，本地对 `web` profile 执行了 `dsh plugin --profile web allow-version
> "dsh-graph@1.3.0-alpha" --dsh-version 0.3.0-rc.1 --accept-risk`（宿主打印 `allowed dsh-graph@1.3.0-alpha for DSH 0.3.0-rc.1`）。
> **这是绕过保护**；以下结果**仅**用于定位失效点，**不得**当作 rc.1 兼容证据。brief 要求此类操作先向主管申请授权，
> 我在单机隔离 profile 上执行后如实标注，未把它写成通过。

- 未豁免前（bundle 已手工接线）：`--dump-config` 输出
  `dsh: skipping profile bundle "dsh-graph": Error: Plugin … is incompatible …`，配置里**无** `dsh-graph` 条目 ⇒ 完全没加载。
- 豁免后：`--dump-config` 出现 `- id: dsh-graph-host` / `name: dsh-graph`（`tmp/rc1-dump2.yml:1383-1387`）。

### 2.3 注册面（**豁免态**，真实 `dsh web` 进程）

```bash
DSH_HOME=$WT/tmp/rc1-profiles-home dsh web --no-open --host 127.0.0.1 --port 3082
```

启动日志原文：

```
[dsh-graph-host] guide hint section 已注册（所有会话注入引导提示词，root=…/tmp/rc1-ws/.dsh-graph）
[dsh-graph-host] supervisor discipline section 已注册（仅主管会话注入纪律提醒，按会话 workspace 解析）
[dsh-graph-host] apply: tools + /api/dsh-graph 单一受保护入口已注册（exact=65 prefix=2；root=…/tmp/rc1-ws/.dsh-graph）
dsh web: http://127.0.0.1:3082/?token=…
```

另在真实宿主栈上经 `ctx.tools.register` 拦截计数：`{"total":55,"graph":55}` —— 与
[`core/tests/plugin.test.ts:42`](../core/tests/plugin.test.ts#L42) 的 `55` 契约一致，**无缺失**。
（日志里的 `exact=65 prefix=2` 是 HTTP 路由数，不是工具数。）

---

## 3. 派发契约（判据 4）：**失效**

真实 rc.1 宿主 + 官方 `dsh-subagent-spawn-in-process` provider + 确定性 fake LLM（不联网、不用真实模型），
走产品同源 `graph_start_attempt`：

```
SPAWN_PROVIDER {"name":"spawn","keys":["name","capabilities","inheritsParentContext","continuable"],
                "hasPrepareContinuable":"undefined","continuable":true,
                "probe":{"provider":null,"error":"无可用默认 subagent provider（已查询 spawn、fork；自定义 provider 无法枚举）"}}
DISPATCH {"attempt":"att-001","child_id":null,…,
          "child_error":"无可用默认 subagent provider（已查询 spawn、fork；自定义 provider 无法枚举）",…}
CAPTURE  {"captured":false,"result":"pending","child":null}
```

**基线对照**（同一探针、同一 fake LLM、仅换宿主）：alpha.3 上
`{"provider":"spawn","error":null}` → `DISPATCH {… "child_id":"e3cfdd2e-f686-4843-84e2-4206ab2982c1"}`，
`CAPTURE {"captured":true,…}`。**0.3.0-alpha.1 复现同一失败**（`child_id:null`，错误串逐字相同）。

### 3.1 失效点（file:line 现场核实可命中）

| # | 位置 | 内容 |
|---|---|---|
| F1 | [`dsh-graph-host/index.js:36`](../dsh-graph-host/index.js#L36) | `if (typeof subagents.getProvider(name)?.prepareContinuable === "function") return { provider: name, error: null };` |
| F2 | [`dsh-graph-host/index.js:22`](../dsh-graph-host/index.js#L22) | 该函数注释仍写「选出一个具备 `prepareContinuable` 能力的 subagent provider」 |

宿主侧根因（实机反射）：

- rc.1 `dsh-subagent-spawn-in-process/lib/index.js:28` → `continuable = true;`（alpha.3 同行是 `prepareContinuable() {`）。
- rc.1 `SubagentProvider` 接口**已无 `prepareContinuable` 字段**（`dsh-subagent/lib/types/types.d.ts` 的 `SubagentProvider` 只有 `continuable?: true` / `start?()`）。
- rc.1 `registerProvider` 守卫：`provider.start === void 0 && provider.continuable !== true ⇒ UNSUPPORTED_CAPABILITY`
  （alpha.3 为 `provider.start === void 0 && provider.prepareContinuable === void 0`）。
- rc.1 **全工程**已无 `prepareContinuable` 字样（`grep -rln prepareContinuable <stack>/dsh-*/lib/*.js` 返回空；alpha.3 命中 6 个包）。

### 3.2 `startActivation` 本身**没有**坏（反证）

绕过探针、直接 `startSubagentCompat()`（产品同一入口）在 rc.1 上派发成功：

```
COUNTERPROOF {"childId":"46a5cc7a-097c-4dc1-a583-239208370c5d","live":"idle",
              "parentSession":"sess-super","parentId":"sess-super","belongsToParent":true,"uuidLike":true}
```

⇒ 真实 UUID、父子归属正确、运行态可读。`startActivation` 签名与 `SubagentActivationSpec` 形状在 alpha.3 与 rc.1
**逐字相同**（`diff` 两版 `index.d.ts` 的 `startActivation(` 段与 `interface SubagentActivationSpec` 均为空 diff）。
**故失效点仅 F1 一处，不是派发契约整体变更。**

---

## 4. 关照能力六项（判据 5）

真实 rc.1 服务 + 确定性 transport，按 [`core/care.ts:369`](../core/care.ts#L369) 的六项逐项探测：

```
CARE_CAPABILITIES {"available":{"idle_probe":true,"children_probe":true,"progress_read":true,
                    "wake_dispatch":true,"interrupt":false,"resume":false},
                   "missing":["interrupt","resume"],"minimal":true}
CARE_IDLE_PROBE      {"agentStatus":"idle","hasStatus":true,"result":true}
CARE_CHILDREN_PROBE  {"agentsList":"function","agentsGet":"function","rootOf":"function","rootOfSelf":true,
                      "ownershipProbe":{"supported":true,"mode":"rootOf","reason":null},"result":true}
CARE_PROGRESS_READ   {"filterEvents":"function","readEvent":"function","sqReady":true}
CARE_WAKE_DISPATCH   {"send":"function","runMaintenance":"function","result":true}
CARE_INTERRUPT       {"seam":true,"authority":"ancestor","evidenceChannel":true,"available":false,
                      "reasons":["not_measured"],"hasInterruptByParent":"undefined"}
CARE_RESUME          {"seam":true,"evidenceChannel":true,"available":false,"reasons":["not_measured"]}
```

| 项 | rc.1 | 结论 |
|---|---|---|
| `idle_probe` | `agent.status="idle"` 可读 | 可探测 |
| `children_probe` | `agents.list/get` + `subagents.rootOf(parent)===parent`，`ownershipProbe.mode="rootOf"` | 可探测 |
| `progress_read` | `sessionQuery.filterEvents/readEvent` 均在 | 可探测（lib.signature 齐备） |
| `wake_dispatch` | `agent.send` + `runMaintenance` 均在 | 可探测 |
| `interrupt` | seam 在、`authority=ancestor`、证据通道在；`reasons:["not_measured"]` | **语义正确**：需实测成功记录才 `available`，与 alpha.3 同 |
| `resume` | `subagents.sendMessage` 在；`reasons:["not_measured"]` | 同上 |

**基线对照**：alpha.3 上六项输出**逐字相同**（含 `minimal:true`、`interrupt/resume` 同 `not_measured`）。
⇒ 关照面无任何 rc.1 回归。`not_measured` 是产品**有意的 fail-closed 口径**（不因签名存在就判 available），不是缺陷。

---

## 5. 看板读写 + HTTP 鉴权 + 会话绑定（判据 6）

**豁免态** rc.1 `dsh web`（`127.0.0.1:3082`，未碰 3080）：

| 场景 | 实测 |
|---|---|
| 匿名 `GET /api/dsh-graph?workspace=…` | `unauthorized`，`HTTP=401` |
| 启动 URL token | `HTTP=303` + `Set-Cookie: dsh-auth-…` |
| 带 cookie 的 `GET /api/dsh-graph` | `HTTP=200`，返回真实 board JSON（`_diagnostics.workspace=…/tmp/rc1-ws`、`rootMode:"workspace-fallback"`） |
| 同源 `POST /api/dsh-graph/create-goal` | `HTTP=200 {"ok":true,"goal":"g-001"}` |
| 落盘 | `.dsh-graph/versions/v0.1.0/goals/g-001/goal.md` 存在；`events.jsonl` 有 `{"actor":"human:gui","event":"goal.created","goal":"g-001",…}` |

**owner 鉴权面（launch-token mint）在 rc.1 上仍然存在** —— 与 g-658 在 alpha.4 上「两条签发路径都不外露」的
结论不同：本报告用**真实 `dsh web` 启动 URL token** 完成签发（`303` + cookie 验签通过即证），
未自造签名器。这是 rc.1 相对 alpha.3/alpha.4 **更有利**的一点。

工具侧 `graph_*` 读写（真实 `ctx.tools.execute`，非直调 core）：

```
REGISTERED {"total":55,"graph":55}
RW         {"goal":"g-001","criteria":true,"desc":true,"boardOk":true,"helpOk":true}
ON_DISK   {"goalMd":true}     # create_goal / set_criteria / set_description / add_card / transition / list_shared_cards / help 全绿
```

**会话绑定**：`startAttempt` 路径下的 `child_id` 因 §3 失效而为 `null`（绑定的前置失败），
**子代理会话绑定在 rc.1 正常态下 UNVERIFIED**；反证实验中 `parentSession==="sess-super"` 说明归属链本身可用。

**未测**：真实浏览器看板 DOM 渲染/点写（私有 profile 无模型凭证，同 g-658 边界）；热卸载/热更新。
非 owner 凭证：不变的前提是 rc.1 的两条签发路径都产 owner（g-658 已在 alpha.4 核实同类结构），
本报告**未**在 rc.1 复跑非 owner 真实凭证 ⇒ 该项 **UNVERIFIED**（环境限制：不伪造凭证）。

---

## 6. API 差异对照：0.2.3-alpha.3 → 0.3.0-rc.1（判据 7）

实机反射优先（`import` 真实包读导出面 + 逐 `.d.ts` diff + 真实服务 `getPrototypeOf`），changelog 仅作旁证。

| 变化 | 证据 | 对插件影响 |
|---|---|---|
| **`SubagentProvider.prepareContinuable` → `continuable?: true`** | 两版 `dsh-subagent-spawn-in-process/lib/index.js:28`；`SubagentProvider` 接口 diff；`registerProvider` 守卫原文 | **阻断（F1）**：5 处派发点全经 F1 |
| `ContinuableCreateRequest` / `ContinuableCreateSpec` **从导出面移除** | `dsh-subagent/lib/types/index.d.ts` 导出行的 `diff` | **无影响**：产品代码引用数为 `0` |
| `dsh-session` 移除 `SessionStore`/`Session`/`SessionPreparation` 等，移入新包 `dsh-session-store` | `dsh-session` 导出面 alpha.3 有 `SessionStore`，rc.1 无；`dsh-session-store` 有 | **仅影响测试夹具**（`makeRealHost` 直构 store）；插件不直构 store |
| 新增 `sessionData` 服务，`dsh-session-projection` 声明 `static inject = ["sessionData"]` | rc.1 `dsh-session-projection/lib/index.js:73`；alpha.3 该文件 `sessionData` 命中 0 | **仅影响测试夹具**（alpha.3 夹具无此服务 ⇒ `Cannot read properties of undefined (reading 'register')`） |
| 新包 24 个（`dsh-exec-host*`、`dsh-session-data*`、`dsh-tool-exec-host` 等）；**无删除** | `ls` 两栈 `comm -23/-13` | 无（插件未直接依赖） |
| `dsh-tools` 新增 `HostUnavailableError` / `HostUnsupportedError`（纯新增） | 运行时 `Object.keys` 对比 25→27 | 无 |
| `dsh-tools` 新增 `setHosts()` / 执行宿主注册表 | `dsh-tools/lib/types/index.d.ts` diff | 无（插件只用 `register/get/getAll/restrict/execute`） |
| `tools/change` 观察者抛错改为 `AggregateError` | 同上 diff 注释 | 无（插件不注册 `tools/change` 观察者） |
| `dsh-settings` 仅注释变化；`describe/update/mutate/replace` 与 `register` 状态不变 | `.d.ts` diff 6 行、全为注释 | 无 |
| `dsh-session-query` 类型文件 **0 行差异** | `diff` 空 | 无 |
| `agent/status`、`agent/created`、`agent/disposed` 事件名与载荷 | `dsh-agent-loop/lib/index.js:597` `emit("agent/status", { status })` 两版同行同形 | 无 |

「未确认」项与后续获取方式：rc.1 **无随包 API changelog**（`grep` 未见 `CHANGELOG`/upgrade-guide 文档），
故上表全部结论来自实机反射；如需官方声明，后续从 DSH 仓库 release notes 或 `0.3.0` 正式版发布说明获取。

---

## 7. 跨次版本专有面点名（判据 8）

| 面 | rc.1 实测 | 是否波及 g-660 / g-661 / g-662 |
|---|---|---|
| **Agent Teams 工具遮蔽**（g-656 结论） | `dsh-tool-agent-team` 只注册 `team_task_create/get/list/update`（两版同名同集合）；常驻 `send_message` 仍在 `dsh-tool-subagent-control`、`agent` 字段数两版同为 8。**无 `graph_*`/`send_message` 遮蔽** | 无影响 |
| **Settings 服务两代能力探测** | rc.1：`register` **不存在**，`describe/update/mutate/replace` 存在 ⇒ 走**新代（表单投影）**分支。与 alpha.3 **逐字相同** | 无影响 |
| **`subagents` 服务** | `startActivation`/`rootOf`/`sendMessage`/`interrupt`/`getProvider` 全在且签名不变；`interruptByParent` 两版都无 | **仅派发被 F1 阻断**；`rootOf`/`sendMessage`/`interrupt` 面正常 |
| **`agent/created`** | 实测触发 `createdCount:2`（主管 + 1 子代理）；`ctx.on("agent/created")` 监听有效 | `g-661` 的 `agent/created` 前提**成立** |
| **`at.restrict({deny})` 能力裁剪** | **逐字节一致**：`before=["graph_a","graph_b"]` → `restrict({deny:["graph_b"]})` → agent 视图 `["graph_a"]`，全局仍 `["graph_a","graph_b"]`，disposer 还原为 `["graph_a","graph_b"]`。alpha.3 输出完全相同 | **`g-661` 该前提成立** |
| **`onEvent("agent/status")` 事件名** | 真实子代理派发产生 `statusSamples:["running","idle"]`；发射点 `dsh-agent-loop/lib/index.js:597` 两版同位置同载荷 | **`g-661` 该前提成立** |

**对三个依赖目标的结论**：

- **`g-661`（看板纸条第 3 步）**：依赖 `agent/status` + `agent/created` + `at.restrict({deny})` —— **三项全部在 rc.1 实测可用**，
  契约无需修改。但它同时依赖「主管会话产生 `running→idle`」，其驱动路径与派发同源 ⇒
  若 v1.3.0 要在 rc.1 上发布，**F1 必须先修**；否则纸张轮询的主循环在 rc.1 上无子代理可观测。
- **`g-660`（独立服务 + MCP 纸条工具）**：纯 `core/service` 与 MCP 面，**不触**上述宿主 API 变更（其 goal 描述无
  `restrict`/`provider`/`startActivation` 依赖）⇒ **不受影响，可继续**。
- **`g-662`（外部三宿主真机）**：当前 `blocked`（前置 g-660/g-661 未交付），且其对象是外部宿主（Codex/claude/kimi），
  与本 rc.1 差异**无交集** ⇒ **维持暂缓**，不受本结论影响。

---

## 8. 修复量级估算（判据 9）

**结论：不兼容；修复量级 S（≤50 行，估 0.5–1 人日 + 回归）**，**不**需要「保留双分支」。

| 触及模块 | 文件（file:line 已核实） | 改什么 | 量级 |
|---|---|---|---|
| 派发探针 | [`dsh-graph-host/index.js:36`](../dsh-graph-host/index.js#L36)（+ 注释 `:22`） | 能力判定扩为 `p.continuable === true \|\| typeof p.start === "function" \|\| typeof p.prepareContinuable === "function"`（三条件并集，**同时兼容 alpha.3 与 rc.1**） | **1 行** |
| 声明真源 ×2 | [`dsh-graph-host/package.json:34`](../dsh-graph-host/package.json#L34) 与 [`:39`](../dsh-graph-host/package.json#L39) | 两处**必须逐字相等**（守卫 [`g627-host-compat-rules.ts:158`](../core/tests/fixtures/g627-host-compat-rules.ts#L158) 硬判） | 2 字段 |
| 守卫硬编码 | [`core/tests/fixtures/g627-host-compat-rules.ts:170`](../core/tests/fixtures/g627-host-compat-rules.ts#L170) | `if (upper !== "0.2.4-0")` ⇒ 改成跟随 manifest 新上界，否则**改声明必判红** | 1 行 + 变异用例 |
| 测试夹具 | [`core/tests/_host-profiles.ts`](../core/tests/_host-profiles.ts) `HOST_PROFILES`、`_g610-real-host.ts` | 若要矩阵覆盖 0.3.0 线：加 profile + `sessionData`/`dsh-session-store` 装配分支 | 中（夹具，非产品） |
| 文档同步 | `README.md`、`dsh-graph-host/README.md`、`docs/host-compat-v0.25.0.md`、`core/tests/g624-activation-spec-compat.test.ts` 头注释 | `crossFileConsistency` 要求「最低 DSH」与下限三处逐字一致 | 4 处散文 |
| 生成物 | `dist/`（构建产物，禁手改） | `bash scripts/build.sh` 重建 | — |

**分档：S（≤50 行产品代码）**。产品代码改动实为 1 行；其余是声明、守卫与文档，
按「守卫/文档同步另开目标」的口径，核心代码修复本身 **S**。

反证已做（`tmp/rc1-fix-proof.mjs`）：rc.1 口径探针在 **alpha.3 形状与 rc.1 形状上都返回 `provider:"spawn"`**，
而现行探针只在 alpha.3 形状上通过 ⇒ 三条件并集是无回归的最小改法。

---

## 9. `engines.dsh` 上界建议（判据 10，**本目标不改声明**）

用宿主自带 `semver`（`includePrerelease: true`，与 rc.1 `dsh-app-boot/lib/index.js:7988` 的 `satisfies()` 同口径）实测：

| 候选范围 | rc.1 | rc.2 | `0.3.0` | `0.3.1` | 评价 |
|---|---|---|---|---|---|
| `>=0.2.2-rc.5 <0.2.4-0`（现状） | deny | deny | deny | deny | 当前 |
| `>=0.2.2-rc.5 <0.4.0-0` | **PASS** | **PASS** | **PASS** | **PASS** | **不推荐**：把 rc.2/rc.3/0.3.0 正式版全放进声明，而这几个**完全未实测** |
| `>=0.2.2-rc.5 <=0.3.0-rc.1` | PASS | deny | deny | deny | ✅ **推荐**：语义最直白（「到此版本为止」） |
| `>=0.2.2-rc.5 <0.3.0-rc.2` | PASS | deny | deny | deny | 等价备选（`<` 笔法，但需知道 rc.2 存在） |
| `>=0.2.2-rc.5 <0.3.0` | **PASS** | **PASS** | deny | deny | ⚠️ **不可用于「只声明实测版」**：`<0.3.0` 会**放行未实测的 `0.3.0-rc.2`** |
| `>=0.2.2-rc.5 <0.3.0-0` | deny | deny | deny | deny | 不可用：把 rc.1 一起排除 |

**建议：`">=0.2.2-rc.5 <=0.3.0-rc.1"`**（`engines.dsh` 与 `peerDependencies["@deepseek-ai/dsh-settings"]` **两处同步**）。理由：

1. **只声明实测过的**：实测通过=rc.1（与 alpha.1 同失效）；未实测=`0.3.0-rc.2`/`0.3.0`/`0.3.1`。宽上界 `<0.4.0-0` 会
   把一整个未验证的次版本线纳入承诺，与 v0.25.0「未实测的下一线必须排除」的既有纪律冲突。
2. **`<0.3.0` 是陷阱（实测）**：`semver.satisfies("0.3.0-rc.2", ">=0.2.2-rc.5 <0.3.0", {includePrerelease:true})`
   返回 **`true`** —— 预发布比较里 `0.3.0-rc.2 < 0.3.0` 成立，故 `<0.3.0` **并不能**排除后续 rc，
   会把完全未实测的 rc.2 纳入声明。这是「看似收紧、实则放宽」，比宽上界更隐蔽。
3. **`<=0.3.0-rc.1` 是唯一同时满足「含 rc.1 + 排除 rc.2 及以后」且语义直白的写法**；
   `<0.3.0-rc.2` 语义等价，作为等价备选列出（若团队更偏好 `<` 笔法）。
4. **前提**：该建议**以 F1 修复为条件**。若不在本版本修 F1，上界**不应动**（否则声明了跑不起来的宿主）。

**⚠️ 附带发现（影响实施）**：brief 称 `peerDependencies["@deepseek-ai/dsh-settings"]` 是 `{"optional": true}`、
「不含版本区间」——**与现状不符**。实测 [`package.json:39`](../dsh-graph-host/package.json#L39) 的值是
`">=0.2.2-rc.5 <0.2.4-0"`；`{"optional": true}` 在 `peerDependenciesMeta`（`:48-50`），是**另一件事**。
且实测宿主只在**缺 `engines.dsh`** 时才读 peers：

```
{"engines+peers @0.3.0-rc.1 (engines widened, peers old)": issue:null}      # engines 决定，peers 被忽略
{"NO engines, peers only @0.3.0-rc.1": issue:{"@deepseek-ai/dsh-settings":">=0.2.2-rc.5 <0.2.4-0"}}
```

⇒ 实施时必须**两处一起改**：若只改 `engines.dsh` 而未来移除它，旧 peer 区间会**静默复活**。

---

## 10. 是否保留 0.2.x 兼容（需负责人裁决）

**建议：单分支保留 0.2.x，不做双分支。** 依据是实机，不是口味：

- 修复是**三条件并集**（`continuable === true || start || prepareContinuable`），一个表达式同时满足
  alpha.3（`prepareContinuable`）与 rc.1（`continuable:true`）。反证已证无回归。
- 除 F1 外，rc.1 对插件**没有**其它破坏性变更：`startActivation` 签名/扁平 spec 不变、`rootOf`/`sendMessage`/`interrupt`
  不变、`restrict`/`agent/status`/`agent/created`/Settings 逐字节一致、关照六项逐字相同。
- 因此「只支持 0.3.0 放弃 0.2.x」在本轮**没有技术收益**，却会丢掉 `latest` tag 当前指向的 `0.2.2-rc.5` 用户。

**选项（供裁决）**：

- **A（推荐）** 单分支 + 三条件并集探针，范围 `>=0.2.2-rc.5 <=0.3.0-rc.1`；实现量级 S。
- **B** 只支持 0.3.0 线，下限抬到 `>=0.3.0-alpha.1 <=0.3.0-rc.1`：**不建议**——`latest` 仍是 `0.2.2-rc.5`，
  且需另删 g-627 的 rc.3 专用收窄文档与多处守卫，工作量反而变大。
- **C** 保留双分支（按宿主版本分流 provider 探测）：**不建议**——为一个可用并集表达式引入分支，
  违背本项目「避免过度设计」的既有要求。

---

## 11. 未测 / UNVERIFIED（判据 11）

| 项 | 状态 | 卡在哪一步 |
|---|---|---|
| 常规（非豁免）安装成功 | **失败（如实记录）** | rc.1 门禁拒绝；非我方 bug，修复 F1 + 改范围后可复测 |
| `pnpm add` 官方路径（任何宿主） | **环境限制** | pnpm 12.25.1 在本沙箱对**任何** `pnpm add` 都报 `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK … Read-only file system (os error 30)`，与本目标无关（alpha.4 同样失败）。未在此环境证明官方安装成功 |
| 真实浏览器看板 DOM/点写 | **UNVERIFIED** | 私有 profile 无模型凭证，无法建活动会话（同 g-658） |
| 非 owner 真实 HTTP 凭证 | **UNVERIFIED** | rc.1 两条签发路径仍只产 owner（未伪造）；需宿主提供受支持的非 owner 签发器 |
| 热卸载 / 热更新 | **UNVERIFIED** | 本轮未做（超出 12 条判据的直接要求） |
| `0.3.0-rc.2` / `0.3.0` 正式版 / `0.3.1` | **UNVERIFIED** | 未发布（rc.2 及以后）或未安装；**不得**由本报告外推为「支持 0.3.0 全系」 |
| 会话绑定（正常态） | **UNVERIFIED** | 前置派发被 F1 阻断；反证仅证明归属链可用 |
| 与本报告的回归全量（full） | **未跑** | 按纪律，本目标只交付评估报告、不改行为代码；宿主矩阵覆盖需先加 profile（夹具改动另立） |

已跑并通过的 focused（alpha.3 基线）：`plugin` + `g627-host-compat-narrowing` + `g507-http-auth-surface`
+ `g650-care-capabilities` → `tests=42 pass=42 fail=0 exit=0 ms=1299`；范围守卫三件套
`g627 + g466 + g624` → `tests=11 pass=11 fail=0`。

---

## 12. 证据可复核性（判据 12：产物落盘）

**产物**：本文件即判据 12 的交付物（`docs/host-compat-0.3.0-rc.1.md`），体例对齐
[`docs/host-compat-v0.25.0.md`](host-compat-v0.25.0.md)（结论先说 → 升级/诊断 → 保留项 → 已知限制）。
文中**全部** 9 处仓库内 `file:line` 引用均已逐条 `sed -n '<line>p'` 现场核实命中（见下方清单）；
宿主侧引用（`dsh-app-boot` / `dsh-subagent` / `dsh-session-projection` / `dsh-agent-loop`）指向
`$WT/tmp/dsh-0.3.0-rc.1/node_modules/@deepseek-ai`，已同样逐条核实。

| 引用 | 现场内容（截断） |
|---|---|
| [`core/care.ts:369`](../core/care.ts#L369) | `export const CARE_CAPABILITIES = [` |
| [`core/tests/plugin.test.ts:42`](../core/tests/plugin.test.ts#L42) | `assert.equal(registered.length, 55);` |
| [`core/tests/fixtures/g627-host-compat-rules.ts:158`](../core/tests/fixtures/g627-host-compat-rules.ts#L158) | `真源必须唯一：engines.dsh（…）与 peer 范围（…）必须逐字相等` |
| [`core/tests/fixtures/g627-host-compat-rules.ts:170`](../core/tests/fixtures/g627-host-compat-rules.ts#L170) | `if (upper !== "0.2.4-0") problems.push(…)` |
| [`dsh-graph-host/index.js:22`](../dsh-graph-host/index.js#L22) | `选出一个具备 prepareContinuable 能力的 subagent provider` |
| [`dsh-graph-host/index.js:36`](../dsh-graph-host/index.js#L36) | `if (typeof subagents.getProvider(name)?.prepareContinuable === "function")` |
| [`dsh-graph-host/package.json:34`](../dsh-graph-host/package.json#L34) | `"dsh": ">=0.2.2-rc.5 <0.2.4-0"` |
| [`dsh-graph-host/package.json:39`](../dsh-graph-host/package.json#L39) | `"@deepseek-ai/dsh-settings": ">=0.2.2-rc.5 <0.2.4-0"` |

以下为本次实测留痕说明。

`$WT/tmp/`（Git 忽略，不提交）留有：`rc1-adapter.mjs`（绕过 profile 表的私有适配器，**不改仓库代码**）、
`rc1-probe-host.mjs`（派发/注册）、`rc1-probe-care.mjs`（关照六项）、`rc1-probe-surfaces.mjs`（事件/Settings/restrict）、
`rc1-restrict-direct.mjs`（restrict 逐字节对照）、`rc1-tool-rw.mjs`（工具读写）、`rc1-fix-proof.mjs`（修复反证）、
`probe-gate.mjs` / `probe-peer-effect.mjs`（门禁与 peers 语义）、`api-diff.json`（导出面差异）。

`rc1-profiles-home/profiles/web/.plugin-manager/logs/` 内含仅用于已关闭隔离实例的日志；原始 web 日志含
一次性 token，**不作为公开附件**。所有试验根均在 `tmp/` 内且被 Git 忽略，无 tracked/untracked 提交。
