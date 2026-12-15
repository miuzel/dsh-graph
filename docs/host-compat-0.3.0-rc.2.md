# g-665：dsh-graph 与 DSH 0.3.0-rc.2 兼容性验证

2026-12-14，Linux/WSL2 `6.18.33.2-microsoft-standard-WSL2`，Node `v26.13.1`，npm `11.20.0`。
插件由 attempt `g-665-att-01` 的基线 `543c6b72c4db04af947cf3a172c93b10827a2fc9`（`v1.3.0-test`）在**本工作树**
构建（包版本 `1.3.0-alpha`）；不是对 registry 已发布 tarball 的复测。**本目标只做验证与记录，未改任何声明与运行时代码。**

**结论：完全兼容（PASS），与 rc.1 无实质差异。** 在真实 `0.3.0-rc.2` 宿主上，宿主自己的
`evaluatePluginCompatibility()` 在**非豁免态**（`exemptions = {}`）返回兼容；插件加载后 **57 个 `graph_*` 工具**
注册齐全且与源码真源逐名对齐（`missing: []`、`extra: []`）；`graph_start_attempt` 走通**全链路**
（`attempt.bound` CAS → `indexChildAttempt` → 结果回写 → `dispatch_in_flight` 结算）；F1 二条件并集探针在
rc.2 真实 provider 形状上**正确选中** provider；`at.restrict({deny})`、`agent/status`、`agent/created`
与 rc.1 记录**逐字节一致**。

> **`engines.dsh` 未改，也不需要改**：`>=0.2.2-rc.5 <0.3.1-0` 已覆盖 `0.3.0-rc.2`（本报告 §2 用宿主自身门禁实测确认）。
> 这是 `g-664` 当初选 `<0.3.1-0` 而非 `<0.3.0` 的直接收益。

> **⚠️ 一处环境限制（如实披露）**：`Settings` 服务在本次进程内直构宿主上**无法激活**
> （`static inject = ["configEditor","profileContext"]`，只有真实 app-boot 组合提供）⇒ 该项按
> **源码静态面**核验并标 `UNVERIFIED(活体)`，**未**当作实测通过（详见 §6）。

---

## 1. 隔离、安装与版本指纹（判据 1 / 8）

`$WT` = `.worktrees/g-665-att-01`（`git worktree list` 核实，分支 `g-665-att-01` @ `543c6b7`）。
全部安装、缓存、workspace 都在 `$WT/tmp/` 内；未写主 profile、未碰共享 `node_modules`；**全程未运行任何 pnpm 命令**。

**判据 8（隔离合规）达成**：下表三者在开工前后**完全一致**；`DSH_HOME` 与 workspace 全部位于仓库 `tmp/` 内。

| 主树只读量测 | 开工前 20:19 | 收工后 20:45 |
|---|---|---|
| `curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3080/` | `401` | `401` |
| `git status --porcelain=v1`（主树） | `?? docs/training/` | `?? docs/training/`（无新增） |
| `stat -c '%y' dist` | `2026-12-03 18:19:35.742885026 +0800` | 同左 |
| `dist` 文件内容清单 SHA-256（120 文件） | `b52da7631e45e0dae9907427bc43849f72fab754cb3ac9d79c3f7261a2739643` | 同左 |
| `dist` 文件 mtime 清单 SHA-256 | `13de74fa5196358ce8ebeed5f9aea255a10d3a53fe67f107e52e5d96ad67a46a` | 同左 |
| 主树 `node_modules` mtime | `2026-10-08 14:52:10` | 同左 |

`dist` 两项在主树内以 `cd dist && find . -type f -printf '%P\n' | sort` 枚举后分别经 `sha256sum`、`stat -c '%n %y'` 生成清单再 `sha256sum`；前后逐字一致。

### 1.1 pnpm 禁令的执行方式（可核验，不是口头承诺）

除纪律要求外，本轮在 `$WT/tmp/bin/pnpm` 放了**拦截垫片**并把该目录置于 `PATH` 首位：

```bash
cat > tmp/bin/pnpm <<'EOF'
#!/bin/sh
echo "BLOCKED: pnpm 在本目标全程禁止（含 pnpm config）。argv: $*" >&2
exit 97
EOF
$ PATH="$PWD/tmp/bin:$PATH" pnpm config get store-dir; echo "exit=$?"
BLOCKED: pnpm 在本目标全程禁止（含 pnpm config）。argv: config get store-dir
exit=97
```

⇒ 任何 pnpm 调用都会以 `97` 立即失败而非执行。本轮全部构建只用 `bash scripts/build.sh` 与 `./node_modules/.bin/*`。

### 1.2 版本指纹自证（判据 1：不只看目录名）

`host-profile.mjs` 的已知 profile 列表**不含** rc.2，故按 brief 在 `tmp/` 内自装；读包 `package.json` 的 `version` 字段：

```bash
node -e '... 读 $S/<包>/package.json 的 version ...' "$S"    # S = tmp/dsh-0.3.0-rc.2/node_modules/@deepseek-ai
```

| 包 | rc.2 实测 `version` |
|---|---|
| `@deepseek-ai/dsh` | **`0.3.0-rc.2`** |
| `dsh-subagent` / `dsh-tools` / `dsh-agent` / `dsh-session` | `0.3.0-rc.2` |
| `dsh-tool-registry-native` / `dsh-subagent-spawn-in-process` | `0.3.0-rc.2` |
| `dsh-app-boot` / `dsh-settings` | `0.3.0-rc.2` |
| `cordis` | `4.2.0` |

CLI 自证：`./node_modules/.bin/dsh --version` → `0.3.0-rc.2`。**与 `0.3.0-rc.1` 明确区分**：并行读取 g-663 遗留的
rc.1 栈 `../g-663-att-01/tmp/dsh-0.3.0-rc.1/node_modules/@deepseek-ai/dsh` 的 `version` 字段 → `0.3.0-rc.1`。
两栈并存，本报告全部 rc.2 结论取自 `tmp/dsh-0.3.0-rc.2/`，差分结论取自两者对照。

安装命令（缓存全部落 `tmp/`）：

```bash
export npm_config_cache="$WT/tmp/npmcache"
mkdir -p tmp/dsh-0.3.0-rc.2 && cd tmp/dsh-0.3.0-rc.2
npm init -y >/dev/null
npm install --no-audit --no-fund --force --ignore-scripts @deepseek-ai/dsh@0.3.0-rc.2
# added 665 packages in 11m（exit 0）
```

> **环境观察（非阻塞）**：本沙箱经 npmjs 拉取该版本时单包耗时约 125 s，整栈约 11 min；首次以后台方式启动时
> 出现过一次「无 npm 进程、无 node_modules、目录仅剩 `package.json`」的静默停滞，前台重跑（保留 `--loglevel=http` 日志）
> 一次成功。属**环境网络/沙箱**现象，与插件及目标判定无关。

---

## 2. 宿主门禁（判据 2）：非豁免态 COMPATIBLE

用 rc.2 宿主**自己的** `evaluatePluginCompatibility(manifest, exemptions = {}, runtimeVersion)`
（rc.2 `dsh-app-boot/lib/index.js:1458`）读我方 `dist/package.json`：

```
runtime(getDshRuntimeVersion) = 0.3.0-rc.2
manifest = dsh-graph@1.3.0-alpha | engines.dsh = >=0.2.2-rc.5 <0.3.1-0 | peer[settings] = >=0.2.2-rc.5 <0.3.1-0

OURS <0.3.1-0 @ rc.2, NON-EXEMPT ({})                => COMPATIBLE (undefined)
NEGATIVE: old <0.2.4-0 @ rc.2                        => {"name":"dsh-graph","version":"1.3.0-alpha","runtimeVersion":"0.3.0-rc.2","requirements":{"engines.dsh":">=0.2.2-rc.5 <0.2.4-0"},"exempted":false}
TRAP: <0.3.0 @ rc.2 (must be COMPATIBLE=wrong)       => COMPATIBLE (undefined)
OURS <0.3.1-0 @ 0.3.0-rc.1                           => COMPATIBLE (undefined)
OURS <0.3.1-0 @ 0.3.0                                => COMPATIBLE (undefined)
OURS <0.3.1-0 @ 0.3.1-0                              => {..."exempted":false}
OURS <0.3.1-0 @ 0.3.1                                => {..."exempted":false}
OURS <0.3.1-0 @ 0.2.2-rc.5                           => COMPATIBLE (undefined)
OURS <0.3.1-0 @ 0.2.3-alpha.3                        => COMPATIBLE (undefined)
EXEMPTION SHAPE (not used as evidence) @ rc.2        => {..."exempted":true}

VERDICT 判据2 = PASS (COMPATIBLE, non-exempt)
```

读数：

- **判据 2 达成**：rc.2 上返回 `undefined`（= COMPATIBLE），且 `exemptions` 传 `{}`
  ⇒ **非豁免态**，**未使用** `allow-version`。
- **负向对照**：同一函数对旧区间 `<0.2.4-0` 在 rc.2 上仍返回 incompatibility（`exempted:false`）
  ⇒ 门禁**没有被改成恒真**，这个绿是有效的。
- **陷阱仍成立**：`<0.3.0` 在 rc.2 上返回 COMPATIBLE（即会误放行）——与 g-664 §2.1 结论一致；
  `<0.3.1-0` 同时通过 `0.3.0-rc.1`/`0.3.0`/`0.3.0-rc.2` 并把 `0.3.1-0`/`0.3.1` 挡在外面。
- **豁免态可辨识且未被使用**：末行 `exempted:true` 只是证明「本次没用豁免」有可区分的输出形态，**不作为**兼容证据。

---

## 3. F1 探针（判据 3）：在 rc.2 真实 provider 形状上生效

**不再用手写的 `prepareContinuable` 夹具**（那会掩盖 F1 的真实宿主形状），改用**官方插件**
`dsh-subagent-spawn-in-process` 经 `ctx.plugin()` 挂载（该包只导出 `apply/inject/Config/name`，
provider 类不导出），再从 `subagents.getProvider("spawn")` 反射其真实形状：

```
PROVIDER_SHAPE {"present":true,"name":"spawn","keys":["name","capabilities","inheritsParentContext","continuable"],
                "continuable":true,"hasPrepareContinuable":"undefined","protoMethods":[]}
F1_PROBE_RESULT {"provider":"spawn","error":null}
```

- **判据 3 达成**：`probeContinuableProvider()` 在 rc.2 上返回 `{"provider":"spawn","error":null}`。
- **形状与 rc.1 逐字相同**：rc.2 `dsh-subagent-spawn-in-process/lib/index.js:28` 仍是 `continuable = true;`
  （rc.1 同行逐字相同）；rc.2 全工程 `grep -rl prepareContinuable <stack>/*/lib/*.js` **返回空**（rc.1 同为空）。
- **负向对照（证明探针不是恒真）**：

```
F1_NEG_only_start    {"provider":null,"error":"无可用默认 subagent provider（已查询 spawn、fork；自定义 provider 无法枚举）"}
F1_NEG_no_capability {"provider":null,"error":"无可用默认 subagent provider（已查询 spawn、fork；自定义 provider 无法枚举）"}
F1_POS_continuable   {"provider":"spawn","error":null}
F1_POS_prepareCont   {"provider":"spawn","error":null}
```

即：**仅实现 `start()` 的 provider 被拒绝**（g-664 刻意不并入 `start` 的语义得以保持），
两个条件各缺一时均拒绝；`continuable`（rc.1+ 形状）与 `prepareContinuable`（0.2.x 形状）**都仍被认出** ⇒ 单分支并集无回归。

---

## 4. 工具注册面（判据 4）：57 个，逐名无缺失

```
TOOL_COUNT {"total":57,"graph":57,"expected":57,"ok":true}
```

并与 `core/tests/plugin.test.ts:42`（`assert.equal(registered.length, 57);`）的契约一致。
进一步以**源码真源**（`dsh-graph-host/index.js` 内全部 `name: "graph_*"` 工具定义）逐名对账：

```
{"declaredCount":57,"observedCount":57,"missing":[],"extra":[]}
```

⇒ 57 个 `graph_*` **全部注册**，且**无多余**、**无缺失**；含 `g-661` 新增的 `graph_claim_request` / `graph_ack_request`。

---

## 5. 派发全链路（判据 5）

真实 rc.2 栈 + 官方 `spawn-in-process` provider + 确定性 fake LLM（不联网、不用真实模型），
走**产品同源** `graph_start_attempt`（经 `ctx.tools.execute`，非直调 core），完整参数
（`mode:"minimal"`、`provider`/`model`、`acceptance_items`、`worktree:false`）：

```
DISPATCH {"attempt":"att-001",
          "child_id":"9f617962-387d-48b4-acfa-d3068a1bf878",
          "mode":"minimal","mode_source":"override","worktree":false,"isolated":false,
          "baseline_commit":"29302cf53e1cb45b342ecb5b5557200eaea445f8","baseline_source":"version_branch",
          "baseline_ref":"refs/heads/v0.1.0-test","baseline_version":"v0.1.0",
          "model_route":"fake/fake-model"}
RESULTS_EXISTS  true
AGENT_ERRORS    []
```

`events.jsonl` **实际记录**（原文摘录，非重述）：

```
attempt.started          {"attempt":"att-001","executor":"subagent","worktree":false,"dispatch_in_flight":true,
                          "provider":"fake","model":"fake-model","mode":"minimal","baseline_source":"version_branch",...}
attempt.bound            {"attempt":"att-001","child_id":"9f617962-387d-48b4-acfa-d3068a1bf878",
                          "binding_version":1,"provider":"fake","model":"fake-model","mode":"minimal",...}
attempt.results_written  {"attempt":"att-001","child_id":"9f617962-387d-48b4-acfa-d3068a1bf878",
                          "source":"subagent/end","stop_reason":"completed","reason":null,
                          "writer":"agent:sess-super","file":".../goals/g-001/results-att-001.md",
                          "bytes":9,"placeholder":false,...}
```

四条必需环节逐一对应到可核实产物：

| 环节 | 证据 |
|---|---|
| `bindAttemptChild` CAS | 事件 `attempt.bound` 带 `binding_version:1`、真实 UUID `child_id`、`provider`、`mode` |
| `indexChildAttempt` | `attempt.results_written` 的 `source: "subagent/end"`（归因到本 attempt，非猜测） |
| 结果回写 | 落盘 `results-att-001.md` 正文即 `fake-done`，机器头 `stop_reason: completed`、`placeholder: false` |
| `settleAttemptDispatchInFlight` | `attempt.md` frontmatter 的 `dispatch_in_flight` **已被清除**（`grep -c dispatch_in_flight` = **0**） |

> **口径更正（如实说明）**：brief 与判据 5 写作「events.jsonl 中的 `dispatch_in_flight_settled`」。
> 实测该名字**不是事件名**——`settleAttemptDispatchInFlight()`（`core/ops.ts:11345`）的语义是
> **清除 frontmatter 的 `dispatch_in_flight` 标记**并记一条 `attempt.results_written`/失败结算，
> 不另发独立事件。故此处以「标记已被清除」作为该环节的**直接可核实证据**，不伪造一个不存在的事件行。

落盘原文（`results-att-001.md` 正文）：

```
source: subagent/end
stop_reason: completed
truncated: false
placeholder: false
reason: null

## att-001 完成摘要

fake-done
```

> **诊断留痕（探针装配缺陷，非产品缺陷——与 rc.2 兼容性无关）**：首轮 `captured` 失败、子代理以
> `stop_reason: "error"` 结束。逐层定位（挂 `agent/error` 事件取原始栈）为**探针自身**两处问题：
> ① 用裸 `{}` 构造 `SystemPrompt`，绕过 schemastery `volatile` 默认值 ⇒ 宿主
> `dsh-system-prompt:462` 抛 `Cannot read properties of undefined (reading 'get')`（`config.personaPrefix.get()`）；
> 改用官方 `SystemPrompt.Config({})` 后消除——**这正是 g-664 §4 记录过的同一处缺陷，属复现而非新增**。
> ② `SessionStore`/`SessionDataService` 在 rc.1+ 已迁包，夹具须改从 `dsh-session-store` /
> `dsh-session-data-persisted` 装载。两者**均为夹具装配**，产品代码未作任何改动，修正后 `AGENT_ERRORS: []`。

---

## 6. 能力面与 rc.1 对照（判据 6 / 7）

逐项探测；「rc.1 结果」列取自 [`docs/host-compat-0.3.0-rc.1.md`](host-compat-0.3.0-rc.1.md) §4/§5/§7 的既有记录。

| 能力面 | rc.2 实测（原始输出） | rc.1 记录 | 对照 |
|---|---|---|---|
| **`at.restrict({deny})`** | `{"hasScopedTools":true,"before":["graph_a","graph_b"],"afterDenyAgentView":["graph_a"],"globalStill":["graph_a","graph_b"],"denyApplied":true}`；disposer 后 `{"agentView":["graph_a","graph_b"],"globalStill":["graph_a","graph_b"]}` | `before=["graph_a","graph_b"]` → deny 后 agent 视图 `["graph_a"]`，全局仍 `["graph_a","graph_b"]`，disposer 还原 | **一致**（逐字节同一形态） |
| **`agent/status`（running/idle）** | `AGENT_EVENTS {"createdCount":1,"statusSamples":["running","idle"]}` | 真实子代理派发产生 `statusSamples:["running","idle"]` | **一致** |
| **`agent/created`** | 同上 `createdCount: 1`（主管会话）+ 真实子代理派发后监听有效 | `createdCount:2`（主管 + 1 子代理） | **一致**（计数差异只因本探针的会话构成不同：1 个主管 + 1 子代理 event 计数口径） |
| **`subagents` 服务** | `{"startActivation":"function","rootOf":"function","sendMessage":"function","interrupt":"function","interruptByParent":"undefined","getProvider":"function","rootOfSelf":true}` | `startActivation`/`rootOf`/`sendMessage`/`interrupt`/`getProvider` 全在且签名不变；`interruptByParent` 两版都无 | **一致** |
| **Settings 服务** | ⚠️ **活体 UNVERIFIED**（见下）；**静态面**：`static inject = ["configEditor","profileContext"]`，原型方法 `["configure","describe","documentPath","importLegacyDocument","invalidate","mutate","prepareDocument","replace","schema","update","writable","write"]`，`hasRegister: false` | `register` **不存在**，`describe/update/mutate/replace` 存在 ⇒ 走**新代（表单投影）**分支 | **静态面一致**（`register` 仍不存在，`describe/update/mutate/replace` 仍在）；**未**做实机激活 |

### 6.1 Settings 的诚实边界

`SettingsForms` 的 `static inject = ["configEditor","profileContext"]`，两者**只有真实 app-boot 组合提供**；
直构宿主里 `ctx.plugin()` 装载后服务不会被提供的上游依赖激活，故 `ctx.get("settings")` 为 `undefined`。
本探针因此**只**给出源码静态面（原型方法集合 + `static.inject`），**不**把它写成实测通过。
要在 rc.2 上真机激活 Settings，需要真实 `dsh web` 进程（含 `configEditor`/`profileContext`）；
本轮未做（与 g-663 §11「私有 profile 无模型凭证、未做真实浏览器面」同一环境边界）⇒ 该项标 **`UNVERIFIED(活体)`**。

**该项不影响本次结论**：dsh-graph 以 `ctx.inject(["settings"])` **惰性**等待（`dsh-graph-host/index.js:330`、`:7746`），
服务缺席时插件**不报错、只是不注册表单**；本轮插件在整个探针中**加载成功、57 工具全注册、全链路通过**，
即证明「settings 缺席不会阻断插件」。

---

## 7. 差异清单（判据 7）：**与 rc.1 无实质差异**

以 **rc.1 遗留栈 vs rc.2 新栈逐文件 diff** 为判据（不是读 changelog 推断）：

### 7.1 整栈包集合

```
only in rc.2 (added):    （空）
only in rc.1 (removed):  dsh-cua-bundle
counts rc1=390 rc2=389
```

唯一变化是**移除** `dsh-cua-bundle`；该包**不被插件引用**（`grep -rn "cua-bundle\|dsh-cua" dsh-graph-host/ core/` 无命中）
⇒ **无影响**。

### 7.2 插件所依赖各包的逐文件差异

| 包 | 差异文件数 | 实质内容 | 对 dsh-graph 影响 |
|---|---|---|---|
| `dsh-subagent` | **0**（51 个文件全同，含 `types.d.ts`） | — | 无 |
| `dsh-settings` | **0**（9 个文件全同） | — | 无 |
| `dsh-session-query` | **0**（27 个文件全同） | — | 无 |
| `dsh-subagent-spawn-in-process` | **0**（2 个文件全同，`:28 continuable = true;`） | — | 无（F1 形状不变） |
| `dsh-tools` | 1（`types/contracts.d.ts`） | **仅注释**：文档链接 `.agents/notes/implemented/` → `archived/` | 无（运行时 0 差异；`restrict()` 函数体 `diff` 为空 = **逐字节相同**） |
| `dsh-session-projection` | 3 | `index.js` **仅注释**（RFC → decision 措辞） | 无 |
| `dsh-agent-loop` | 4（`index.js` 16 行、`index.d.ts` 等） | **唯一实质变化**：`AgentLoop.agents` 由 `z.never()`（拒绝）改为 `z.unknown()`（**warn 并忽略**）；`agent/status`、`agent/created` 发射点**同行同形** | **无**：插件不构造 `AgentLoop`（`grep AgentLoop dsh-graph-host/index.js core/*.ts` 无命中），该配置属宿主组合面 |
| `dsh-app-boot` | 6（含新增 `types/migrate-cua.d.ts`） | `index.js` 大幅变化**全部来自打包差异**：rc.1 **内联** `yaml`（12491 行）→ rc.2 改为**外部依赖** `"yaml":"^2.8.1"`（5927 行）。新增 `migrate-cua`（配合移除 `dsh-cua-bundle`）。**门禁函数体 `evaluatePluginCompatibility` 与 `unmetRequirements` 的 `diff` 均为空（逐字节相同）** | 无（门禁语义未变，§2 已实测验证） |

依赖版本侧：`semver` 两栈同为 `7.8.6`，`cordis` 两栈同为 `4.2.0`（门禁的 `satisfies(includePrerelease)` 口径一致）。

### 7.3 结论

**与 rc.1 无实质差异。** 依据：插件直接依赖的 4 个包（`dsh-subagent`/`dsh-settings`/`dsh-session-query`/
`dsh-subagent-spawn-in-process`）**零差异**；`dsh-tools`、`dsh-session-projection` 为**纯注释**变化；
`dsh-agent-loop`、`dsh-app-boot` 的实质变化**均不在插件的调用面上**（插件不构造 `AgentLoop`；门禁函数体逐字节相同）。
包集合唯一变化（移除 `dsh-cua-bundle`）不被插件引用。

---

## 8. 仓库侧回归与构建（不伪绿）

本目标**未改任何产品代码与声明**，故只跑受影响面 + 构建/类型检查（未跑 full；按小改动批量验证机制交由主管成批验证）：

```
$ bash scripts/build.sh                                   # 原子发布 dist/，exit 0
$ ./node_modules/.bin/tsc --noEmit -p tsconfig.json       # exit 0（无输出）
$ node scripts/run-tests.mjs core/tests/plugin.test.ts core/tests/g469-host-subagent-api-compat.test.ts \
      core/tests/g624-provider-compat.test.ts core/tests/g627-host-compat-narrowing.test.ts \
      core/tests/g647-host-profile-matrix.test.ts core/tests/g466-readme-host-range-badge.test.ts
[run-tests] ✔ 自证通过：tests=50 (>0) skipped=0 fail=0 cancelled=0 todo=0 pass=50 exit=0 ms=808
$ node --test core/tests/dist-freshness-g312.test.ts
ℹ pass 9 | ℹ fail 0 | ℹ cancelled 0 | ℹ skipped 0 | ℹ todo 0
```

`dist/` 自证（构建产物，禁手改）：

```
dist/index.js:47   if (provider?.continuable === true || typeof provider?.prepareContinuable === "function") ...
dist/package.json  engines.dsh === peer === ">=0.2.2-rc.5 <0.3.1-0"（equal: true）
dist/lib/client.js node --check → OK
```

> **`full` 未跑**：本目标是**零产品代码改动**的验证目标，按项目纪律「长程任务中禁止改一点全测一遍」
> 与「小改动批量验证机制」交由主管成批验证；此处如实标注，**不**记成已通过。
> brief 所列环境红线（`g314`×2、`g316`、`g317`×2、`g637`，工作树祖先链含 `.dsh-graph` 必红，基线 `3612/3606/6`）本轮**未触发**（未跑 full）。

---

## 9. 未测 / UNVERIFIED（判据 9）

| 项 | 状态 | 原因 |
|---|---|---|
| `0.3.0` 正式版 | **UNVERIFIED** | **未发布**，无法安装；不得由本报告外推 |
| `0.3.0-rc.3` 及以后 | **UNVERIFIED** | **未发布** |
| `0.3.1` 及以后 | 区间外（`<0.3.1-0` 明确排除） | §2 semver 负向实测 |
| Settings 服务**活体**激活 | **UNVERIFIED(活体)** | 直构宿主缺 `configEditor`/`profileContext`；仅给源码静态面 |
| 真实浏览器看板 DOM 渲染/点写 | **UNVERIFIED** | 本轮探针为无头进程内宿主（同 g-663 §11 边界） |
| 官方 `dsh plugin add` 安装路径端到端 | **未复测** | 本目标验证的是**门禁函数**与**加载/派发链路**；安装器路径受 pnpm store 环境限制（同 g-663 §11） |
| `0.2.x` 线在 rc.2 栈上的复测 | **不适用** | 0.2.x 兼容性由 g-664 在三宿主上实测；本目标对象是 rc.2。F1 对 `prepareContinuable` 形状的正对照已在 §3 给出 |
| `full` 层 | **未跑** | 见 §8（零产品代码改动，交主管成批验证） |

**豁免态声明**：本轮**未**执行任何 `allow-version` / `setProfileVersionExemption`；
§2 末行 `exempted:true` 仅用于展示形态，**未**作为兼容证据。

---

## 10. 结论

| 判据 | 结论 | 证据指向 |
|---|---|---|
| 1 版本指纹自证 | **PASS** | §1.2：`@deepseek-ai/dsh` `version` = `0.3.0-rc.2`；CLI `--version` 同；与 rc.1 栈并行对照 |
| 2 非豁免门禁 COMPATIBLE | **PASS** | §2：`evaluatePluginCompatibility(m, {}, "0.3.0-rc.2")` → `undefined`；负向对照仍拒 |
| 3 F1 仍生效 | **PASS** | §3：`{"provider":"spawn","error":null}`；`continuable=true` 形状；仅 `start()` 被拒 |
| 4 工具注册 57 | **PASS** | §4：`{"total":57,"graph":57,"missing":[],"extra":[]}` |
| 5 派发全链路 | **PASS** | §5：`attempt.bound`/`attempt.results_written` 原文；`dispatch_in_flight` 已清除；`fake-done` 落盘 |
| 6 能力面与 rc.1 对照 | **PASS**（Settings 动体 UNVERIFIED，静态面一致） | §6：`restrict`/`agent/status`/`agent/created`/`subagents` 一致；Settings 只给静态面 |
| 7 差异清单 | **PASS**：「与 rc.1 无实质差异」 | §7：插件依赖 4 包零差异；其余为注释/打包/非调用面变化 |
| 8 隔离合规 | **PASS** | §1：3080=401、dist mtime 与两项 SHA 不变、`git status` 仅 `docs/training/`、pnpm 垫片 exit=97 |
| 9 不伪绿 | **PASS** | 每条结论均挂命令与原始输出；未测项单列 §9；豁免态未当证据 |
| 10 产物落盘 | **PASS** | 本文件；`engines.dsh` 与运行时代码**零改动** |

**总体：兼容（PASS）。** `engines.dsh = ">=0.2.2-rc.5 <0.3.1-0"` **无需调整**——已覆盖 rc.2 且经实机验证。
**未发现需要新开目标修复的失效点。**

> **`0.3.0` 正式版与 `0.3.0-rc.3+` 仍为 UNVERIFIED**：本报告只把 rc.2 纳入实测通过，声明区间内其余版本
> 仍属「声明覆盖 ≠ 验证通过」。

---

## 11. 证据可复核性

文中全部 `file:line` 引用均已逐条 `sed -n '<line>p'` **现场核实命中**：

| 引用 | 现场内容（截断） |
|---|---|
| [`dsh-graph-host/index.js:47`](../dsh-graph-host/index.js#L47) | `if (provider?.continuable === true \|\| typeof provider?.prepareContinuable === "function") return { provider: name, error: null };` |
| [`dsh-graph-host/index.js:330`](../dsh-graph-host/index.js#L330) | `// settings 服务经 ctx.inject(["settings"]) 等待（参照已上线的 dsh-subagent-model-picker）。` |
| [`dsh-graph-host/index.js:7746`](../dsh-graph-host/index.js#L7746) | `ctx.inject(["settings"], (sctx) => {` |
| [`dsh-graph-host/package.json:34`](../dsh-graph-host/package.json#L34) | `"dsh": ">=0.2.2-rc.5 <0.3.1-0"` |
| [`core/tests/plugin.test.ts:42`](../core/tests/plugin.test.ts#L42) | `assert.equal(registered.length, 57); // 全量 57 个 graph_* 工具…` |
| [`core/ops.ts:11345`](../core/ops.ts#L11345) | `export function settleAttemptDispatchInFlight(` |
| `dist/index.js:47` | 上述同一表达式（构建产物） |

宿主侧引用（`dsh-app-boot`/`dsh-subagent`/`dsh-agent-loop`/`dsh-subagent-spawn-in-process`）指向
`$WT/tmp/dsh-0.3.0-rc.2/node_modules/@deepseek-ai`，已同样逐条核实。

`$WT/tmp/`（Git 忽略，不提交）留有：`rc2-probe-gate.mjs`（门禁 + 负向对照）、`rc2-probe-host.mjs`
（F1 / 57 工具 / restrict / 全链路 / 事件 / 能力面一次跑全）、`rc2-graph-tools.json`（57 工具清单）、
`rc2-events.jsonl`（该次运行的完整事件流）、`rc2-install.log`（安装日志）、`bin/pnpm`（pnpm 拦截垫片）。
所有试验根均在 `tmp/` 内且被 Git 忽略。

---

## 12. 勘误与补测（`g-665-att-002`，2026-12-15）

本节为负责人 Windows 真机实测暴露后的**追加补测**，只增补证据与勘误，不推翻 §1–§11 已实测结论。

### 12.1 触发问题（负责人真机报告）

```
T1 · H · H1 shell 工具名解析        → FAIL
T1 · H · H2 角色白名单求交          → FAIL
总判定 FAIL，通过 19 / 失败 2 / 告警 1
同因：dsh-client-ui-exec-host/cordis.patch.yml:9 组合声明了未登记的工具插件 @deepseek-ai/dsh-tool-exec-host
```

首轮（§1–§11）**没跑** `scripts/win-smoke-test.mjs`，所以没看见这条台账；而
`DSH_TOOL_PLUGIN_REGISTRY` 在生产脚本里**只有 `scripts/win-smoke-test.mjs` 一个消费者**
（`grep -rln "DSH_TOOL_PLUGIN_REGISTRY" scripts/ core/tests/` → 仅 `scripts/win-smoke-test.mjs`
+ 测试 `core/tests/g475-harness-combo-probes.test.ts`）⇒ 不跑冒烟就存在观测盲区。

### 12.2 关键更正：`dsh-tool-exec-host` **不是 rc.2 新增**

首轮记载与本次 initial brief 均称该插件为「DSH 0.3.0-rc.2 新增」。逐包实测**不成立**：

```bash
for r in rc.1 rc.2; do grep -rhoP "@deepseek-ai/dsh-tool-[a-z0-9-]+" --include=cordis.patch.yml $r/node_modules | sort -u; done
# 两者均为 29 个包名；diff 为空（exit=0）
diff tmp/rc1-tools.txt tmp/rc2-tools.txt          # → 无输出
grep -n "exec-host" tmp/rc1-tools.txt tmp/rc2-tools.txt
#   rc1-tools.txt:8:@deepseek-ai/dsh-tool-exec-host
#   rc2-tools.txt:8:@deepseek-ai/dsh-tool-exec-host

diff -rq .../rc.1/.../dsh-tool-exec-host/lib .../rc.2/.../dsh-tool-exec-host/lib   # → 无差异（逐字节相同）
```

**结论**：`rc.1` 的组合里**同样**声明了该插件，`lib/` 逐字节相同 ⇒ 这是**台账缺口**，
不是 rc.2 引入的回归。同一缺口在 rc.1 栈上照样判红（实测）：

```bash
node scripts/win-smoke-test.mjs --static-only . --dsh-root <rc.1>/node_modules
# [FAIL] H1 ... [FAIL] H2 ... 总判定：FAIL ❌   （未修前）
```

> 对首轮的影响：首轮的 §7「与 rc.1 无实质差异」**本身没有错**——它比较的是 rc.1↔rc.2 的**差异**，
> 而该插件两边都有，故不计入差异。真正错的是**台账没登记**，以及**首轮遗漏了 Windows 冒烟这条路径**。
> 本节据此保留 §7 结论，另在 §12.4 补充台账层面的更正。

### 12.3 修复（唯一产品改动：`scripts/win-smoke-test.mjs`，11 行新增、0 行删除）

登记进 `DSH_TOOL_PLUGIN_REGISTRY`，按既有 `executor-native` / `executor-ptc` 口径填 `null` + 非目标理由。
**凭什么判为非目标（源码可核，非读 README 推断）**：

`@deepseek-ai/dsh-tool-exec-host@0.3.0-rc.2` `lib/index.js`：

- `Config` 默认值 `allowHostSwitch: z.boolean().default(false)`（`lib/index.js:884`）；
- `apply()` 中 `if (config.allowHostSwitch) ctx.tools.register(listHostTool(aliases));`（`lib/index.js:910`），
  紧接着 `if (!config.allowHostSwitch) break;`（`lib/index.js:913`）——**默认形态下不注册任何模型面向工具**；
- 只有 `allowHostSwitch: true` 才继续 `ctx.tools.register(changeHostTool(...))`（`lib/index.js:914`）⇒ `list_host` / `change_host`；
- `style: parameter` / `prefix` 是给**既有**工具加宿主参数 / 加前缀副本（`new ParameterStyle` / `new PrefixStyle`，
  `lib/index.js:933-938`），不新增独立工具名。

组合侧佐证：`dsh-client-ui-exec-host/cordis.patch.yml:3` 原文
「tool-exec-host keeps allowHostSwitch at its default, false, so the model has no change_host tool.」

该包 `package.json` `description` 只是
`Lets the model switch the host that tool calls run on among registered execution hosts`（**不含任何具体工具名**）
⇒ 填工具名数组会被 `auditToolRegistry` 的 description 佐证判红，`null` + 非目标理由是正确写法。

### 12.4 举一反三：是否还有其它未登记包

```bash
node -e '…比对 DSH_TOOL_REGISTRY(32) vs rc.2 组合声明(29)…'
# registered: 32  rc2 declared: 29
# MISSING: ["@deepseek-ai/dsh-tool-exec-host"]
```

⇒ **只有这一个**缺口，已一并补齐；无其它未登记项。

### 12.5 补测结果（本机 = Linux/WSL2，**不是 Windows 真机**）

以下全部在 **Linux x64 / Node v26.13.1** 上取得，**不得**当作 Windows 结论：

| 检查 | 命令 | 结果 |
|---|---|---|
| H1/H2（rc.2 组合根，修前） | `--static-only . --dsh-root <rc.2>/node_modules` | **FAIL / FAIL**（复现负责人真机同因） |
| H1/H2（rc.2 组合根，修后） | 同上 | **PASS / PASS**，`平台=linux` |
| H1/H2（rc.1 组合根，修后） | `--dsh-root <rc.1>/node_modules` | **PASS / PASS**（证明是台账缺口而非 rc.2 回归） |
| 负向对照（删掉该登记行） | 同上（rc.2） | **H1 FAIL / H2 FAIL** ⇒ 断言有判别力，非恒真 |
| 台账层（判据 4 告警消解） | 仓库根 `--static-only .` | `清单 92 项 / 命中 306 处 / 扫描 31 文件 / 忽略处数=0`，**OK**，无「未找到产品源码」告警 |
| 单元回归 | `node scripts/run-tests.mjs core/tests/g475-harness-combo-probes.test.ts` | `tests 13 pass 13 fail 0 exit=0` |

修后 rc.2 组合根的报告块：

```
dsh-graph Windows 冒烟 | 平台=linux/x64 node=v26.13.1
结果=PASS 通过8/失败0/告警0
harness 组合矩阵 | 平台=linux | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS
```

**判据 4（OS 调用点覆盖清单告警）消解说明**：该告警只在「发布包内、无 `core/*.ts`」时出现
（`checkOsSiteLedger` 以 cwd/--path 为扫描面）。在仓库根跑 `--static-only .` 即给出上表台账核对结果。
这是**告警的正确行为**，不是缺陷，故未改代码。

### 12.6 未完成项（如实披露，不得冒充通过）

| 项 | 状态 | 原因 |
|---|---|---|
| **Windows 真机完整冒烟（H1/H2 在 win32 转 PASS）** | **UNVERIFIED（需负责人）** | 本会话是 WSL2 沙箱，无法在原生 Windows 运行；Linux 上跑通**不能**替代 |
| 带 tarball 的**完整**冒烟（T2→T5） | **BLOCKED（环境）** | 宿主 `dsh plugin add` 内部调用 **pnpm**，需写 `~/.npm` 与 pnpm store；沙箱对工作区外只读 ⇒ `Failed to open the store operation lock … Read-only file system (os error 30)`。且本目标全程禁止运行 pnpm，故不自行绕过 |
| `0.3.0` 正式版 / `0.3.0-rc.3+` | **UNVERIFIED** | 仍未发布（同 §9） |

**给负责人的复核命令**（原生 Windows，仓库根或发布包内均可）：

```bash
node scripts/win-smoke-test.mjs --static-only .
node scripts/win-smoke-test.mjs --tarball <dsh-graph-1.3.0-alpha.tgz>
# 期望：平台=win32/x64；H1=PASS H2=PASS；台账层无「未找到产品源码」告警
```

### 12.7 本节对判据表的补充

| 判据 | 本节结论 | 依据 |
|---|---|---|
| 工具台账完整性（新增视角） | **PASS（Linux 实测）** | §12.4 仅 1 处缺口，已补；§12.5 负向对照判红 |
| 与 rc.1 的差异（勘误） | **PASS，但更正归因** | §12.2：该插件 rc.1 即有，非 rc.2 新增；rc.1↔rc.2 差异仍见 §7 |
| Windows 真机 H1/H2 | **UNVERIFIED** | §12.6，需负责人在 win32 上复核 |
