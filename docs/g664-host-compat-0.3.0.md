# g-664：修复 F1 探针并把 `engines.dsh` 上界扩到 `0.3.0` 全系

2026-12-14，Linux/WSL2 `6.18.33.2-microsoft-standard-WSL2`，Node `v26.13.1`，npm `11.20.0`。
本文件是 `g-664` 的实施与实测记录，体例对齐 [`g-663` 评估报告](host-compat-0.3.0-rc.1.md)（该报告是**只读真源**）。
工作树 `.worktrees/g-664-att-01`（分支 `g-664-att-01`），基线 `aae66a7b81a545b370ca9ef5ffc1238cda6c4685`（`v1.3.0-test`）。

**结论：F1 已修，声明区间扩到 `>=0.2.2-rc.5 <0.3.1-0`。** 在真实 `0.3.0-rc.1` 宿主上，宿主自身的
`evaluatePluginCompatibility()` 在**非豁免态**返回兼容、插件加载、55 个 `graph_*` 工具注册齐全，
`graph_start_attempt` **完整参数**走通全链路（CAS 绑定 → 子代理归因 → 结果回写 → 在途结算）。
`0.2.2-rc.5` / `0.2.3-alpha.3` 上同一单分支探针与同一条链路**同样全绿**（无回归）。

> ## ⚠️ 前提披露（必读，不伪绿）
>
> 声明上界 `0.3.0` 全系（`>=0.2.2-rc.5 <0.3.1-0`）是**负责人裁决的声明范围**，
> 其依据是「暂不会有 breaking 改动」的**判断**，**不是逐版实测**：
>
> | 宿主 | 状态 | 依据 |
> |---|---|---|
> | `0.3.0-rc.1` | **实测 PASS**（本文件 §3、§4） | 真实栈 + 真实门禁 + 全链路派发 |
> | `0.3.0-alpha.1` | 实测为**同一失效**（F1），已修 | `g-663` §3 实测 `child_id:null` |
> | `0.3.0-rc.2` / `0.3.0` 正式版 | **UNVERIFIED**（**未发布**，无法安装） | 区间内放行，但未逐版验证 |
> | `0.3.1` 及以后 | 区间外（`<0.3.1-0` 明确排除） | semver 负向断言 |
>
> 因此本文件的每一条「兼容」都只对**已列出的实测版本**成立；其余为声明覆盖，不等于验证通过。
> 豁免态（`allow-version`）的结果**一律**未在本文件中作为兼容证据使用。

---

## 1. 产品代码改动（唯一一处，1 行判定）

[`dsh-graph-host/index.js`](../dsh-graph-host/index.js) 的 `probeContinuableProvider()`：

```js
// 修复前
if (typeof subagents.getProvider(name)?.prepareContinuable === "function") return { provider: name, error: null };
// 修复后（二条件并集，单分支）
const provider = subagents.getProvider(name);
if (provider?.continuable === true || typeof provider?.prepareContinuable === "function") return { provider: name, error: null };
```

**为什么是二条件、而不是 `g-663` §8 建议的三条件**：`g-663` 建议把 `typeof p.start === "function"` 也并进来，
**该建议经复核后否决**。宿主 `dsh-subagent`（`0.3.0-rc.1` `lib/index.js:3387-3395`）对「仅实现 `start`」的
provider 走 `manager.startExternal`（外部一次性），传 `spec.childId` **直接抛 `UNSUPPORTED_CAPABILITY`**
且**不可续轮**。原探针刻意不认 `start` 是有道理的；并入 `start` 等于**放宽语义**，把不可续轮的 provider
误判为可用。负向对照见 §5「仅含 `start()` 必须被拒绝」。

**单分支，不分流宿主版本**：两种形状只是一个能力的两种拼写，并集表达式同时覆盖，
故不按宿主版本 `if/else`（`g-663` §10 选项 C 被否决）。

## 2. 声明真源两处同步（逐字相等）

[`dsh-graph-host/package.json`](../dsh-graph-host/package.json)：

| 字段 | 值 |
|---|---|
| `engines.dsh`（`:34`） | `>=0.2.2-rc.5 <0.3.1-0` |
| `peerDependencies["@deepseek-ai/dsh-settings"]`（`:39`） | `>=0.2.2-rc.5 <0.3.1-0` |
| `peerDependenciesMeta["@deepseek-ai/dsh-settings"]`（`:48-50`） | `{ "optional": true }`（**另一件事**，不参与版本判定） |

```
$ node -e 'const p=require("./dsh-graph-host/package.json");
  const e=p.engines.dsh,s=p.peerDependencies["@deepseek-ai/dsh-settings"];
  console.log("byteEqual =", e===s, "| optional =", p.peerDependenciesMeta["@deepseek-ai/dsh-settings"].optional)'
byteEqual = true | optional = true
```

构建产物同口径：`dist/package.json` 的 `engines.dsh` 与 peer 亦逐字相等（`equal: true`，见 §6）。

### 2.1 为什么上界是 `<0.3.1-0`，不是 `<0.3.0`

`<0.3.0` **看似收紧、实则放宽**。用宿主自带 `semver@7.8.6`（`includePrerelease: true`，与
`dsh-app-boot/lib/index.js:7988` 的 `satisfies()` 同口径）实测：

```
$ node -e '...semver.satisfies("0.3.0-rc.2", ">=0.2.2-rc.5 <0.3.0", {includePrerelease:true})'
  satisfies(0.3.0-rc.2, ">=0.2.2-rc.5 <0.3.0") = true      # ← 会误放行未实测的 rc.2
```

宿主门禁本身也证实这一点（§3 的 trap 组）：`<0.3.0` 在 `0.3.0-rc.2` 上返回 **COMPATIBLE**。

`<0.3.1-0` 的边界（real semver，`VIOLATIONS: 0`）：

| 版本 | 期望 | 实测 |
|---|---|---|
| `0.2.2-rc.5` | 区间内 | `true` |
| `0.2.3-alpha.4` | 区间内 | `true` |
| `0.3.0-alpha.1` | 区间内 | `true` |
| `0.3.0-rc.1` | 区间内 | `true` |
| `0.3.0-rc.2` | 区间内 | `true` |
| `0.3.0` | 区间内 | `true` |
| `0.3.0+build.1` | 区间内 | `true` |
| `0.3.1-alpha.1` | 区间外 | `false` |
| `0.3.1` | 区间外 | `false` |

**工程附带收益**：仓库两处守卫解析器（`g627-host-compat-rules.ts` 的 `parseHostRange`、
`g647` 的 `satisfiesDeclaredRange`）**只认 `>=X <Y` 形态**；用 `<0.3.1-0` 可沿用既有解析，
不必改正则（`<=0.3.0-rc.1` 这类写法会同时打坏两处解析器）。

## 3. 宿主门禁（非豁免态）实测

用 `0.3.0-rc.1` 宿主**自己的** `evaluatePluginCompatibility(manifest, {}, runtime)`
（签名实测为 `(manifest, exemptions = {}, runtimeVersion)`）：

```
runtime = 0.3.0-rc.1
manifest = dsh-graph@1.3.0-alpha engines.dsh = >=0.2.2-rc.5 <0.3.1-0
peer[settings] = >=0.2.2-rc.5 <0.3.1-0

fixed manifest @ rc.1, NON-EXEMPT ({}) => COMPATIBLE (undefined)
old <0.2.4-0 @ rc.1                    => INCOMPATIBLE exempted=false     # 基线对照：门禁本身是活的
trap <0.3.0 @ 0.3.0-rc.2               => COMPATIBLE (WRONG: unmeasured rc.2 admitted)
ours <0.3.1-0 @ 0.3.0-rc.2             => COMPATIBLE
ours <0.3.1-0 @ 0.3.0                  => COMPATIBLE
ours <0.3.1-0 @ 0.3.1                  => INCOMPATIBLE
ours <0.3.1-0 @ 0.3.1-0                => INCOMPATIBLE
```

读数：
- **判据 6（前半）达成**：修复后 rc.1 上**不再** `INCOMPATIBLE`，且 `exemptions` 传 `{}`
  ⇒ **非豁免态**，不是靠 `allow-version` 绕过。
- **负向对照**：同一函数对旧区间仍返回 `INCOMPATIBLE exempted=false` ⇒ 门禁没有被「改成恒真」。
- **坑 2 现场复现**：`<0.3.0` 确实放行了未实测的 `0.3.0-rc.2`。

## 4. 插件加载 + 注册面 + 全链路派发（判据 6 后半 / 判据 7）

真实 `0.3.0-rc.1` 栈（666 包，整栈同版本）+ 官方 `dsh-subagent-spawn-in-process` provider +
确定性 fake LLM（不联网、不用真实模型）。插件入口走**构建产物** `dist/index.js`。

```
VERSION_FINGERPRINT {"dsh":"0.3.0-rc.1","dsh-subagent":"0.3.0-rc.1","dsh-tools":"0.3.0-rc.1",
  "dsh-agent":"0.3.0-rc.1","dsh-session":"0.3.0-rc.1","dsh-tool-registry-native":"0.3.0-rc.1","cordis":"4.2.0"}

SPAWN_PROVIDER {"name":"spawn","keys":["name","capabilities","inheritsParentContext","continuable"],
  "hasPrepareContinuable":"undefined","continuable":true,
  "probe":{"provider":"spawn","error":null}}          # ← 修复前是 {"provider":null,...}
TOOL_COUNT {"total":55,"graph":55,"expected":55,"ok":true}
```

`graph_start_attempt` 用**完整参数**（`mode: "minimal"` ⇒ 内部生成 `toolFilter`；
`provider`/`model` ⇒ 生成 `agentOptions`；另含 `executor`/`task_type`/`baseline_commit`/
`acceptance_items`/`worktree`）调用后：

```
CHAIN {"attempt":"att-001",
 "child_id":"8cc775ba-4b10-4b49-a2ff-9f8f905d93b1",
 "child_id_is_real_uuid":true,
 "bind_attempt_cas":{"binding_version":1,"provider":"fake","mode":"minimal"},
 "index_child_attempt":{"source":"subagent/end","stop_reason":"completed",
                        "writer":"agent:sess-super","file_basename":"results-att-001.md"},
 "results_file_exists":true,"results_has_body":true,"results_header_source":"subagent/end",
 "captured":true,"dispatch_in_flight_settled":true,
 "lifecycle_events":["subagent/start:?","subagent/end:completed"]}
VERDICT {"probeProvider":true,"toolCount55":true,"realChild":true,"boundCas":true,
         "writtenOnce":true,"resultsBody":true} ALL_PASS=true
```

四条必需环节逐一对应到可核实的产物：

| 环节 | 证据 |
|---|---|
| `bindAttemptChild` CAS | 事件 `attempt.bound` 带 `binding_version:1`、`provider`、`mode` |
| `indexChildAttempt` | `attempt.results_written` 的 `source: "subagent/end"`（归因到本 attempt，非猜） |
| 结果回写 `attempt.result` | `results-att-001.md` 正文含 `fake-done`，机器头 `source: subagent/end` |
| `settleAttemptDispatchInFlight` | `dispatch_in_flight_settled: true`（派发成功后无残留阻断） |

落盘原文（`results-att-001.md`）：

```
child_id: 8cc775ba-4b10-4b49-a2ff-9f8f905d93b1
source: subagent/end
stop_reason: completed
## att-001 完成摘要

fake-done
```

> **诊断留痕（非产品缺陷）**：首轮探针曾报 `captured:false`。逐层定位为**探针自身**两处缺陷：
> ① 用 `{ }` 直接构造 rc.1 的 `SystemPrompt`，绕过了 schemastery `volatile` 默认值 ⇒ 宿主
> `dsh-system-prompt:462` 抛 `undefined.get()`（改用官方 `SystemPrompt.Config({})` 后消除）；
> ② 结果文件名误拼成 `results-att-att-001.md`（attempt id 已含 `att-` 前缀）。
> 两者均为**探针装配**问题，产品代码未作任何额外改动；修正后 `ALL_PASS=true`。

## 5. 0.2.x 不回归（判据 2）

同一探针、同一 fake LLM、**同一份修复后插件**，仅换宿主栈：

| 宿主 | provider 形状 | `probe` | `graph_*` | 全链路 |
|---|---|---|---|---|
| `0.2.2-rc.5`（声明下界） | `prepareContinuable: "function"` | `{"provider":"spawn","error":null}` | 55 | `ALL_PASS=true` |
| `0.2.3-alpha.3` | `prepareContinuable: "function"` | `{"provider":"spawn","error":null}` | 55 | `ALL_PASS=true` |
| `0.3.0-rc.1` | `continuable: true` | `{"provider":"spawn","error":null}` | 55 | `ALL_PASS=true` |

⇒ 三种宿主形状上**同一条单分支表达式**都正确认出 provider，0.2.x 的 `prepareContinuable` 路径未被破坏。

## 6. 门禁与产物

```
$ bash scripts/build.sh                    # 原子发布 dist/，exit 0
$ ./node_modules/.bin/tsc --noEmit -p tsconfig.json   # exit 0
$ node scripts/run-tests.mjs <必跑 11 个文件>
[run-tests] ✔ 自证通过：tests=98 (>0) skipped=0 fail=0 cancelled=0 todo=0 pass=98 exit=0
```

必跑套件明细（同一命令）：`g624-provider-compat`、`g627-host-compat-narrowing`、`g647-host-profile-matrix`、
`g466-readme-host-range-badge`、`plugin`、`g650-care-capabilities`、`g507-http-auth-surface`、
`dist-freshness-g312`、`g469-host-subagent-api-compat`、`g624-activation-spec-compat`、`g642*`。

`dist/` 自证（构建产物，禁手改；由 `bash scripts/build.sh` 产出）：

```
dist/index.js:47    if (provider?.continuable === true || typeof provider?.prepareContinuable === "function") ...
dist/package.json   engines.dsh === peer === ">=0.2.2-rc.5 <0.3.1-0"  (equal: true)
dist/README.md      badge 已同步 0.3.1--0
```

变异套件（一次性，不进层级）：`node scripts/test-mutation.mjs g627-host-compat` →
`PASS exit=0 tests=1 fail=0 ms=6650`。本轮**新增**的上界变异体：`<0.3.2-0`（放宽）、
`<0.2.4-0`（收紧回旧值）、`<0.3.0`（rc.2 陷阱）**均判红**。

### 6.1 环境红线（基线可复现，**不记为通过**）

**候选收口 `full` 层**（287 个文件）：

```
$ node scripts/test-tier.mjs full
ℹ tests 3524 | ℹ pass 3518 | ℹ fail 6 | ℹ skipped 0 | ℹ cancelled 0 | ℹ todo 0
✖ g-314 判据 4：退出码分层（0 成功 / 1 运行期失败 / 2 用法错误）
✖ g-314 判据 5（负向）：越界 / 不存在 / 非目录 / 空值 一律 LocateError，绝不回落到全局配置
✖ g-316 判据6：非工作区 ⇒ 非零退出 + 提示 --root，且目录不被初始化
✖ g-317 判据4：Git 统计口径 —— numstat HEAD（含暂存）+ 未跟踪单列；无变更/不干净各有明确行为
✖ g-317 判据7：非工作区 / 未初始化 / 只读看板 ⇒ 可读非零退出且零副作用（真进程）
✖ g-637 ④ 未初始化工作区照常启动且查询返回 E_NOT_INITIALIZED（零目录副作用）
```

6 红**全部**同一条根因（逐条日志一致）：
`沙箱容器 …/tmp/g647-clean-sandbox 的祖先链上有 .dsh-graph ⇒「非工作区」语义不成立`。
即 worktree 根自身含 `.dsh-graph`（看板数据必须写主工作树/工作树根），使「祖先链无看板」
这一环境前提在任何 worktree 内天然不成立。

在**pristine 基线**（`git stash` 后、未含本目标任何改动）上跑同一组文件，同样 4 红（g-314 未纳入该次子集，抽查同源）：

```
$ node scripts/run-tests.mjs core/tests/g637-stdio-mcp-autostart.test.ts core/tests/g316*.test.ts core/tests/g317*.test.ts
✖ g-316 判据6：非工作区 ⇒ 非零退出 + 提示 --root，且目录不被初始化
✖ g-317 判据4：Git 统计口径 —— numstat HEAD（含暂存）+ 未跟踪单列；无变更/不干净各有明确行为
✖ g-317 判据7：非工作区 / 未初始化 / 只读看板 ⇒ 可读非零退出且零副作用（真进程）
✖ g-637 ④ 未初始化工作区照常启动且查询返回 E_NOT_INITIALIZED（零目录副作用）
ℹ tests 51 | ℹ pass 47 | ℹ fail 4
```

⇒ 6 红**均与环境（worktree 祖先链含 `.dsh-graph`）有关，与本目标改动无关**，按 brief 如实记录为环境红线，
**不记成已通过**。（`g348`/`g353`/`g359` 的构建链缺 esbuild 一类问题经 `tmp/build-deps` 已消除。）

除这 6 条外，`full` 层**零意外失败**（`fail` 恰为 6，全部可点名到上表）。

## 7. 隔离合规（判据 9）

`$WT` = `.worktrees/g-664-att-01`。全部安装、`DSH_HOME`、workspace、npm 缓存都在 `$WT/tmp/` 内；
未写主 profile、未碰共享 `node_modules`、**全程未运行任何 pnpm 命令**（含 `pnpm config`）。

| 主树只读量测 | 开工前 | 收工后 |
|---|---|---|
| `curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3080/` | `401` | `401` |
| `git status --porcelain`（主树） | `?? docs/training/` | `?? docs/training/`（无新增） |
| `stat -c '%y' dist`（主树） | `2026-12-03 18:19:35.742885026 +0800` | 同左 |

`DSH_HOME`（`$WT/tmp/rc1-home-664`、`$WT/tmp/a3-home-664`、`$WT/tmp/rc5-home-664`）与
workspace（`$WT/tmp/g664/rc1-*`）全部位于仓库 `tmp/` 内。

## 8. 守卫全量同步（判据 5）

`git grep 0.2.4-0` 的**逐项处置**（不得削弱、不得注释掉）：

| 位置 | 处置 |
|---|---|
| `core/tests/fixtures/g627-host-compat-rules.ts:170` | 硬钉 `upper !== "0.2.4-0"` → `"0.3.1-0"`（仍是**硬钉**，不改为跟随 manifest 推导） |
| `core/tests/mutations/g627-host-compat.mut.ts` | 变异体上界统一由真源派生（`UPPER`），并**新增** `<0.3.2-0` / `<0.2.4-0` / `<0.3.0` 三个变异体 |
| `core/tests/g647-host-profile-matrix.test.ts` | 区间外反例 `0.2.4-0` → `0.3.1-0`/`0.3.1`（`0.2.4-0` 现已在区间内，再当反例会恒假） |
| `README.md` + `dsh-graph-host/README.md` 徽标 | 两处 shields 编码段 → `%3C0.3.1--0`（受 `g466` 硬卡，已复核由 manifest 推导仍一致） |
| `dsh-graph-host/README.md` 散文（中/英） | 同步区间 + 明示「覆盖 0.3.0 全系基于负责人判断，非逐版实测」 |
| `docs/host-compat-v0.25.0.md` | 表「engines.dsh」/「上界」两行 + 升级步骤 + 新增前提披露条目 |
| `docs/packages/{dsh-graph,goal-graph-service}/INSTALL.md` | 表格行与上限说明（`0.3.1 及以上`）+ UNVERIFIED 说明 |
| `dsh-graph-host/index.js:13419`（现 `:13430`） | 注释里的区间串同步 |
| `docs/host-test-environment.md`、`core/tests/_host-profiles.ts`、`core/tests/_host-stack.ts` | 散文区间串同步 |
| `scripts/verify-g642-host.ts` | 反例改 `0.3.1-0`/`0.3.1`，并**新增**正向断言 `0.3.0-*` 全系放行 |

**仍保留 `0.2.4-0` 字面量的位置**均为**历史记录**（`CHANGELOG.md`、`docs/release-notes-v1.1.0.md`、
`docs/release-checklist-v1.1.0.md`/`v1.2.0`、`docs/g642-*`、`docs/g658-*` 等）或**刻意保留的变异体**，
不属于「当前声明」⇒ 不应改（改历史记录才是失真）。

### 8.1 一处**必须**同步的守卫（g-664 之外发现）

[`core/tests/g469-host-subagent-api-compat.test.ts`](../core/tests/g469-host-subagent-api-compat.test.ts)
断言「源码探测的能力名**恰为** `prepareContinuable`」。二条件并集引入后该断言会红 ——
**这不是放宽，而是守卫的前提变了**。处置：改为精确等值 `{prepareContinuable, continuable}`
并**额外**加一条负向钉子 `assert.ok(!caps.includes("start"))`。判定仍是**精确等值**（不是「包含其一即可」），
新增第三个名字或混入 `start` 都会判红；已做变异验证：

```
CURRENT caps:        ["continuable","prepareContinuable"]
MUTANT +start caps:  ["continuable","prepareContinuable","start"]     # ⇒ 判红
MUTANT rename caps:  ["continuableX","prepareContinuable"]            # ⇒ 判红
```

## 9. 未测 / UNVERIFIED（判据 10）

| 项 | 状态 | 原因 |
|---|---|---|
| `0.3.0-rc.2` | **UNVERIFIED** | **未发布**，无法安装 |
| `0.3.0` 正式版 | **UNVERIFIED** | **未发布**，无法安装 |
| 「覆盖 0.3.0 全系」的逐版验证 | **未做** | 是**负责人裁决的声明前提**（「暂不会有 breaking」），非实测结论 |
| `0.3.0-alpha.1` 修复后复测 | **未复测** | 该版仅作为「同一失效」的定位样本（`g-663`），修复后的链路已在 rc.1 上全覆盖 |
| 官方 `dsh plugin add` 安装路径在 rc.1 上的端到端 | **未复测** | 本目标验证的是**门禁函数**与**加载/派发链路**；安装器路径受 pnpm store 环境限制（同 `g-663` §11） |
| 真实浏览器看板 DOM 点写 / 热卸载 | **UNVERIFIED** | 私有 profile 无模型凭证（同 `g-663`/`g-658` 边界） |
| 非 owner 真实 HTTP 凭证 | **UNVERIFIED** | 不伪造凭证（同 `g-663`） |

**其余能力面无回归的引用**：看板 HTTP 读写 + owner 鉴权、关照六项、`at.restrict({deny})`、
`agent/status` 与 `agent/created` 的**逐字节**证据由 `g-663` 在 rc.1 上给出（`g-663` §4/§5/§7）。
本目标**未改动**这些面相关的任何代码（改动仅限 `probeContinuableProvider` 的判定式 + 声明 + 守卫/文档），
且 `g650-care-capabilities`、`g507-http-auth-surface`、`plugin` 三套在本候选上**全绿**（§6）。

## 10. 证据可复核性

本文件即本目标的实测留痕。临时物全部落在 `$WT/tmp/`（Git 忽略，不提交），
`git status --porcelain` 无 tracked/untracked 产物提交。
`$WT/tmp/rc1-probe-664.mjs`（本目标全链路探针）、`$WT/tmp/rc1-adapter.mjs`（栈根适配器，
**不改仓库代码**）、`$WT/tmp/probe-gate-664*.mjs`（门禁探针，含 trap 与负向对照）。
