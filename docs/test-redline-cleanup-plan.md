# 测试「已知红线」清点与清理方案（g-681 第一阶段）

> **本文件只出方案，不改产品代码、不改测试、不改分层清单。** 第二阶段按选定路径另行派发。
>
> 基线：`v1.4.0-test @ 7abaca8`；实跑工作树 `.worktrees/g-681-att-01`（与本清单同分支）。
> 本方案全部数字均为**现场实测**，每条结论都挂命令与原始输出摘录。

---

## 0. 结论摘要（先看这里）

| 项 | 实测 | 结论 |
| --- | --- | --- |
| shakedown 基线失败 | `tests 2820 / pass 2697 / fail 123` | 与 `g-678` att-002 报告**完全一致**，可复现 |
| 装参考栈 `0.2.2-rc.5` 后 | `tests 2827 / pass 2823 / fail 4` | **119 例纯环境缺口转绿**；剩余 4 例与 `docs/release-checklist-v1.3.0.md` §5 记录的「shakedown 4 例已知红线」**逐条同名** |
| 剩余 4 例 | 全部为祖先链结构性红线 | 无代码缺陷 |
| **真缺陷** | **0 例** | 本次未发现任何真缺陷 |

**一句话**：当前 123 条「已知红线」里，**119 条根本不是红线**——它们是「本机没装参考栈」造成的噪声，装上即绿；真正结构性不可消解的只有 **4 条**，而且这 4 条**可以在祖先链干净的外部根里全部转绿**（已实测 51/51）。

最关键的发现：**「已知红线」这个词掩盖了 119 条可修复的环境缺口**。`docs/release-checklist-v1.3.0.md` §5 裁定的「shakedown 4 例」是一个**有栈环境**下的数字；一旦栈被磁盘清理删掉，同样的 4 条红线会膨胀成 123 条，而看板上仍然只写「已知红线」。这就是负责人要清理的那类失效。

---

## 1. 实测基线（证据链）

### 1.1 三组计数（同一工作树、同一命令）

```bash
export NODE_PATH="$PWD/tmp/build-deps/node_modules"
export npm_config_cache="$PWD/tmp/npmcache"
node scripts/test-tier.mjs shakedown
```

| # | 前置条件 | 结果 | 日志 |
| --- | --- | --- | --- |
| ① | 未构建 `dist/` | 无用：114/234 文件未产出完成事件，闸门自证失败 | `tmp/shakedown.log` |
| ② | `bash scripts/build.sh` 后，未装栈 | `tests 2820 / pass 2697 / fail 123` | `tmp/shakedown2.log` |
| ③ | 装 `0.2.2-rc.5` 后 | `tests 2827 / pass 2823 / fail 4` | `tmp/shakedown3.log` |

> ① 说明一个**前置纪律**：`bash scripts/build.sh` 必须先跑。未构建时 `dist/core/ops.js` 等文件 ENOENT，会让 114 个文件静默无完成事件——这类红与红线无关，不应混入清点。本清单的 ② 与 ③ 都已构建。

> **③ 与 v1.3.0 发布记录逐字一致**：`docs/release-checklist-v1.3.0.md:75` 记录的是
> 「`node scripts/test-tier.mjs shakedown`：`tests 2827 / pass 2823 / fail 4`，4 条失败均为…祖先链红线（`g316`、`g317`×2、`g637`）」。
> 本次装栈后实测**同样是 `2827 / 2823 / 4`**，且 4 条用例名逐条对应（`g316` 判据6；`g317` 判据4、判据7；`g637` ④）。
> ⇒ 这 123 条红**没有任何一条是 v1.3.0 之后引入的回归**，纯粹是「栈被删掉了」。

原始输出摘录（②）：

```
ℹ tests 2820
ℹ pass 2697
ℹ fail 123
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

原始输出摘录（③）：

```
ℹ tests 2827
ℹ pass 2823
ℹ fail 4
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

> 测试总数从 2820 涨到 2827、通过数从 2697 涨到 2823、失败从 123 掉到 4：装栈后**多跑出 7 例**（原本因栈缺失连注册都没完成的用例），且这 7 例全绿。

### 1.2 123 条失败的根因分布

按失败消息归并（`tmp/failures-full.tsv`）：

| 根因 | 例数 | 失败消息摘录 |
| --- | --- | --- |
| 参考栈 `0.2.2-rc.5` 未安装（用例级） | **118** | `宿主 profile "0.2.2-rc.5" 尚未安装：<worktree>/tmp/host-profiles/0.2.2-rc.5/node_modules/@deepseek-ai 不存在` |
| 参考栈未安装（`g507` 文件级，同根因） | **1** | 模块顶层 `await loadHostStack()` 崩溃，消息为空 |
| 沙箱祖先链含 `.dsh-graph` | **4** | `沙箱容器 …/tmp/g647-clean-sandbox 的祖先链上有 .dsh-graph ⇒「非工作区」语义不成立` |
| 真缺陷 | **0** | — |
| **合计** | **123** | 118 + 1 + 4 ✅ |

---

## 2. 完整失败清单（逐条）

### 2.1 A 类：参考栈缺失（119 例 = 118 用例级 + 1 文件级）

全部经由**同一个**入口失败：`resolveVerifiedHostStack()` → `_host-profiles.ts:178-181` 抛 `HostProfileError`（`:180` 为那句「尚未安装」消息）。

| 文件（`core/tests/`） | 例数 | 失败消息前缀 |
| --- | ---: | --- |
| `g506-care.test.ts` | 27 | `g506 真实宿主栈不可用（宿主 profile "0.2.2-rc.5" 尚未安装…` |
| `g505-keepalive.test.ts` | 20 | `g505 真实宿主栈不可用（…` |
| `g506-care-bootstrap.test.ts` | 17 | `g506bootstrap 真实宿主栈不可用（…` |
| `g612-pause-resume-budget-field.test.ts` | 13 | `g610 real-host 需要明确且预检通过的宿主栈：宿主 profile "0.2.2-rc.5" 尚未安装…` |
| `g612-idle-cold-resume.test.ts` | 8 | 同上 |
| `g612-att011-start-budget-race.test.ts` | 8 | 同上 |
| `g612-budget-cooldown-fake-clock.test.ts` | 6 | 同上 |
| `g612-att009-budget-fields.test.ts` | 5 | 同上 |
| `g612-pause-resume-cooldown.test.ts` | 4 | 同上 |
| `g474-child-reuse.test.ts` | 3 | 同上 |
| `g612-runtime-recreate-running.test.ts` | 2 | 同上 |
| `g628-resumed-care-effects.test.ts` | 1 | 同上 |
| `g612-supervisor-switch.test.ts` | 1 | 同上 |
| `g612-goal-budget-http.test.ts` | 1 | 同上 |
| `g612-d2-old-outcome-multitarget.test.ts` | 1 | 同上 |
| `g612-d1-budget-edit-after-care.test.ts` | 1 | 同上 |
| —— 用例级小计 | **118** | 以上 16 个文件 |
| `g507-http-auth-real-host.test.ts` | 1（文件级） | `G507HostStackMissing`：模块顶层 `await loadHostStack()` 抛错，整个文件无完成事件 |
| **A 类合计** | **119** | |

> `g507-http-auth-real-host.test.ts` 的形状与其余 118 例不同：它在**模块顶层**就 `await loadHostStack()`（`g507-http-auth-real-host.test.ts:42`），所以栈缺失时是整个文件炸掉，`run-tests` 会额外报「1/234 文件未产出完成事件」。因此它在 `fail` 里是**文件级条目、消息为空**，不计入那 118 条用例级失败。**根因相同**，装栈即绿（已验证，见 §4.1）。

**4 条祖先链用例全名**（这是唯一剩下的结构性红线）：

| 文件 | 用例全名 |
| --- | --- |
| `g316-claim.test.ts` | `g-316 判据6：非工作区 ⇒ 非零退出 + 提示 --root，且目录不被初始化` |
| `g317-submit.test.ts` | `g-317 判据4：Git 统计口径 —— numstat HEAD（含暂存）+ 未跟踪单列；无变更/不干净各有明确行为` |
| `g317-submit.test.ts` | `g-317 判据7：非工作区 / 未初始化 / 只读看板 ⇒ 可读非零退出且零副作用（真进程）` |
| `g637-stdio-mcp-autostart.test.ts` | `g-637 ④ 未初始化工作区照常启动且查询返回 E_NOT_INITIALIZED（零目录副作用）` |

> 另有 `g314-dsh-graph-cli.test.ts` 的 2 例同族（`判据5（负向）` / `判据4`），但它登记在 **integration** 层、不在 shakedown，所以本次 shakedown 计数里没有它。全量（everything）时它会让祖先链条数变成 6。

---

## 3. 逐条根因分类

### 3.1 分类判定依据（代码位置）

**A 类（119 例）——「可本地消解」**

```ts
// core/tests/_host-profiles.ts:177-181
const dir = profileScopeDir(profile);          // <cwd>/tmp/host-profiles/<profile>/node_modules/@deepseek-ai
if (!existsSync(dir)) {
  throw new HostProfileError(
    `宿主 profile "${profile}" 尚未安装：${dir} 不存在。\n`   // ← 第 180 行
```

- 解析只有两个来源（`resolveHostProfile`，`_host-profiles.ts:160-184`）：显式环境变量 `DSH_GRAPH_HOST_STACK_DIR` 等，或固定默认栈 `tmp/host-profiles/<profile>/`。**不做全局自动发现**——这是 g-647 有意设计（防隐性混栈）。
- 两处注释明确这是有意的 fail-closed：`_host-profiles.ts:158`「绝不静默回落到全局安装——那正是本目标要消灭的漂移源」；`_host-profiles.ts:311`「两个包都缺 / 都不导出 `apply` ⇒ 抛 `HostProfileError`（fail-closed，**绝不 skip**、绝不 mock 顶替）」⇒ fail-closed 是**有意行为**，不是 bug。
- 三条测试入口都收敛到同一处：`_g610-real-host.ts:76-78`（`resolveScope`）、`g505-keepalive.test.ts:149-151`（`hostScope`）、`_host-stack.ts:99-103`（`resolveHostStack`）。

现场证据：`node scripts/host-profile.mjs list` 在装栈前输出

```
missing  0.2.2-rc.5 (reference)	宿主 profile "0.2.2-rc.5" 尚未安装：…/tmp/host-profiles/0.2.2-rc.5/node_modules/@deepseek-ai 不存在。
missing  0.2.3-alpha.2	…不存在。
missing  0.2.3-alpha.3	…不存在。
```

并且三棵树（主树、`v1.4.0-test`、`v1.3.1-test`）的 `tmp/host-profiles` **都已不存在** ⇒ A 类红是磁盘清理的必然结果，不是代码回归。**可本地消解**。

> **数字口径说明（重要，避免误读 116 / 118 / 119）**：`g-678` att-002 与目标描述写的是「116 条」，本次实测为 **118 + 1 = 119 条同根因**。分解如下（`tmp/failures-full.tsv` 逐条核过）：
>
> | 子类 | 例数 | 说明 |
> | --- | ---: | --- |
> | 逐用例失败，消息含「尚未安装」 | 118 | 16 个文件的**用例级**失败 |
> | `g507-http-auth-real-host.test.ts` 文件级失败 | 1 | 模块顶层 `await loadHostStack()` 崩溃 ⇒ 整个文件无完成事件，`fail` 里以文件级条目计入，其消息为空（故不在上面 118 内） |
> | **A 类合计** | **119** | 即 `fail` 从 123 → 4 消失的条数 |
> | B 类祖先链 | 4 | |
> | **总计** | **123** | 118 + 1 + 4 = 123 ✅ |
>
> 本文件正文统一用 **119（A 类合计）**；使用「118」时特指「消息含尚未安装的用例级条目」。

**B 类（4 例）——「结构性不可消解」（在仓内）**

```ts
// core/tests/_clean-sandbox.ts:22-27
export const repoRoot = join(import.meta.dirname, "..", "..");   // ← 锚定在【文件自身位置】
export const repoTmpRoot = join(repoRoot, "tmp");

// :62-68
if (!noBoardInAncestors(real)) {
  throw new Error(`沙箱容器 ${real} 的祖先链上有 ${GRAPH_DIR} ⇒「非工作区」语义不成立。`);
}
```

**C 类（真缺陷）——0 例。**

### 3.2 逐文件分类表

| 文件 | 例数 | 根因 | 分类 | 推荐路径 |
| --- | ---: | --- | --- | --- |
| `g506-care.test.ts` | 27 | 参考栈缺失 | 可本地消解 | **A**（装栈） |
| `g505-keepalive.test.ts` | 20 | 参考栈缺失 | 可本地消解 | **A** |
| `g506-care-bootstrap.test.ts` | 17 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-pause-resume-budget-field.test.ts` | 13 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-idle-cold-resume.test.ts` | 8 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-att011-start-budget-race.test.ts` | 8 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-budget-cooldown-fake-clock.test.ts` | 6 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-att009-budget-fields.test.ts` | 5 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-pause-resume-cooldown.test.ts` | 4 | 参考栈缺失 | 可本地消解 | **A** |
| `g474-child-reuse.test.ts` | 3 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-runtime-recreate-running.test.ts` | 2 | 参考栈缺失 | 可本地消解 | **A** |
| `g628-resumed-care-effects.test.ts` | 1 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-supervisor-switch.test.ts` | 1 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-goal-budget-http.test.ts` | 1 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-d2-old-outcome-multitarget.test.ts` | 1 | 参考栈缺失 | 可本地消解 | **A** |
| `g612-d1-budget-edit-after-care.test.ts` | 1 | 参考栈缺失 | 可本地消解 | **A** |
| `g507-http-auth-real-host.test.ts` | 1 | 参考栈缺失（模块顶层） | 可本地消解 | **A** |
| `g316-claim.test.ts` | 1 | 祖先链 | 结构性不可消解（仓内） | **C**（外部干净根） |
| `g317-submit.test.ts` | 2 | 祖先链 | 结构性不可消解（仓内） | **C** |
| `g637-stdio-mcp-autostart.test.ts` | 1 | 祖先链 | 结构性不可消解（仓内） | **C** |
| **合计** | **123** | | | |

---

## 4. 三条路径的取舍（含实测）

### 4.1 路径 A：真的装栈（**推荐，A 类全部据此收敛**）

**现成机制已具备**，无需新写代码：

```bash
node scripts/host-profile.mjs install 0.2.2-rc.5    # 一条命令装整栈
node scripts/host-profile.mjs report 0.2.2-rc.5     # 一行 JSON 报告 + preflight
node scripts/host-profile.mjs build-deps            # 构建链依赖（esbuild/react/react-dom/yaml）
```

`install()`（`scripts/host-profile.mjs:51-74`）的行为已核实：`npm install --no-save --force --ignore-scripts --prefix tmp/host-profiles/<profile> @deepseek-ai/dsh@<profile>`，缓存/日志都在仓库 `tmp/`，**不碰共享 `node_modules`、不写主 profile、不跑 pnpm**；装完立刻跑 `preflightHostProfile` 自证。`--force` 用于绕开预发布 cordis 的 ERESOLVE（g-642 已记录）。

**实测成本（本工作树真实跑过）**：

| 指标 | 实测值 |
| --- | --- |
| 耗时 | **1m05.9s**（`real 1m5.914s`） |
| 磁盘 | **1.2G**（`tmp/host-profiles/0.2.2-rc.5`），另加 npm 缓存 **298M** |
| 包数 | 338 个 `@deepseek-ai/*` |
| 预检 | `preflight=PASS`，`{"profile":"0.2.2-rc.5","dsh":"0.2.2-rc.5","node":"v26.13.1","toolExecutor":"dsh-tool-executor-native","source":"profile-dir"}` |

**效果实测**：装栈后 shakedown `fail 123 → 4`，且 6 个抽样文件（`g505` / `g506` / `g612-pause-resume-budget-field` / `g507-http-auth-real-host` / `g474-child-reuse` / `g628-resumed-care-effects`）**全部转绿**。

**风险**：

1. **磁盘**：单 profile 1.2G；三 profile 全装约 3.6G。本机 `/home` 有 620G 可用，**当前不构成瓶颈**。
2. **网络**：必须能到 `registry.npmjs.org`。本次实测可达；沙盒内 `npm view` 曾因 `~/.npm` EROFS 失败，**必须显式设 `npm_config_cache` 到 `tmp/` 内**（`install()` 已内置这一点）。
3. **磁盘清理会再次删掉它**——这正是这次 119 条红的成因。⇒ **必须配合防复发措施**（见 §5.1）。
4. **栈版本漂移**：`install <profile>` 用精确版本号，不会漂移；但若有人手工改 `tmp/host-profiles/`，`preflightHostProfile` 会以「混栈 / 版本与 profile 不符」判红，不会静默。
5. **每次新 worktree 都要重装 1.2G**。⇒ 建议装到**共享位置**而非每树一份（见 §6 待裁决项）。

**满足「不得伪装成全绿」**：最彻底——测试**真跑真绿**，没有任何 skip。

### 4.2 路径 B：显式 SKIP + 反向守卫（**不推荐**，仅作对照）

**为什么现在看起来有吸引力**：fail-closed 本身是对的，但「本机永远没装 ⇒ 永远红 ⇒ 被当红线放行」在效果上**等价于静默跳过**，而且更坏——它污染了「红线」这个概念，让 119 条可修复的红淹没真正的 4 条。

**但路径 B 的代价远高于收益**：

1. 现行代码**明确禁止** skip（`_host-profiles.ts:158`/`:311` 注释、`_host-stack.ts` 删除 `hostStackAvailable` 时记录的理由：「会诱发『不可用就 skip』的写法」）。要走 B 必须**推翻** g-647 的设计决定，重新引入该诱因。
2. `AGENTS.md` 要求 `skipped == 0` 才算绿；`scripts/run-tests.mjs` 的闸门把 `skipped != 0` 直接判红。要么改闸门口径（**削弱门禁，不可接受**），要么 skip 在总账里依然算红（那就与现状等价，白改）。
3. 反向守卫只能事后比对「有栈却 skip ⇒ 判红」。而**有栈时根本不会触发 skip** ⇒ 守卫实际上是空转的恒真断言。

**如果负责人仍坚持要 B，守卫必须这样写才有效**（否则按判据 4 属于无效方案）：

- 守卫位置：`g647-host-profile-matrix.test.ts`（已有结构守卫）新增一条**真实执行**断言。
- 逻辑：探测「参考栈是否就绪」→ 若**就绪**，则强制对 A 类所在 17 个文件跑一次真实 `node --test`，断言 `skipped == 0 && fail == 0`；若**不就绪**，断言这些用例的 skip 计数 **恰好等于**登记值 119（多一少一都判红，防静默扩大）。
- 关键：这条守卫**自己**必须在有栈机器上跑，且其「有栈」判定同样走 `resolveVerifiedHostStack()`，不能用别的路径——否则又是两套口径。

**结论**：B 能成立，但需要同时改 `run-tests.mjs` 的 `skipped == 0` 契约 + 推翻 g-647 的 fail-closed 设计 + 新增一条复杂守卫，**远不如 A**。**不推荐**。

### 4.3 路径 C：移出日常层（**推荐用于 B 类祖先链**）

对祖先链 4 例：不进 shakedown/integration，改为「在祖先链干净的外部根按需跑」。**已实测可行**（见 §5.2）。

对 A 类 119 例：**不推荐**。理由——它们本来就是 shakedown 层的核心内容（真实宿主上的关照/保活/预算），移出去等于**日常层不再覆盖真实宿主语义**，与 `AGENTS.md`「安全/鉴权/隔离/门禁自证测试必须放在 shakedown 或 integration」冲突。装栈只要 66 秒，没有移出的理由。

---

## 5. 推荐方案

### 5.1 A 类 119 例 → 路径 A（装栈）+ 防复发

**做法**：把「装参考栈」变成**入门前置的一步**，而不是一个记得就做、忘了就变红的隐式前提。

1. **文档前置**：`docs/host-test-environment.md` 与 `AGENTS.md` §3 的 shakedown 行，加上一句「首次跑 shakedown 前先 `node scripts/host-profile.mjs install 0.2.2-rc.5`」。（本阶段不改，留第二阶段）
2. **防复发守卫（关键）**：现有 `g647-host-profile-matrix.test.ts` 是**结构**守卫，不跑真实栈。新增一条**回归护栏**：断言「`tmp/host-profiles/<reference>` 就绪」时给出明确提示；不就绪时，**失败信息里必须直接给出修复命令**（现在 `_host-profiles.ts:180` 已经这么做了 ✅）。
   - 更重要的：**在发布检查清单里把「shakedown 失败数」与「已知红线数」做机器比对**。现状 `release-checklist-v1.3.0.md` §5 是**人工写死**的「4 例」，栈一丢就变成 123 而清单毫无感知。建议第二阶段加一个脚本，把实测 fail 数与登记的红线数比对，**不等即判红**。
3. **共享栈位置**（待裁决）：现在 `hostProfilesRoot()` 是 `<cwd>/tmp/host-profiles`（`_host-profiles.ts:86-88`），每棵树各自 1.2G。可选改进：允许 `DSH_GRAPH_HOST_STACK_DIR` 指向一份共享栈——**该机制已存在**，无需改代码，只需在文档里写明推荐用法。

**风险**：见 §4.1。核心风险是「磁盘清理再次删掉栈」，缓解手段就是上面第 2 点（机器比对，而不是人工记忆）。

### 5.2 B 类 4 例 → 路径 C（外部干净根），**已实测全部转绿**

**为什么在 `.worktrees/` 下必然红**（判据 5 的结构性判定）：

1. `findGraphWorkspace`（`core/cli/locate.ts:81-88`）从起点**逐级向上**找 `.dsh-graph`，命中即返回。
2. 沙箱容器路径是 `<worktree>/tmp/g647-clean-sandbox`。它的祖先链：`…/g-681-att-01/tmp` → `…/g-681-att-01` → `…/.worktrees` → **`/home/miuzel/workspace/personal/dsh-graph`（主树根，上面有正在用的看板）** → …
3. 实测（本工作树）：

```bash
node -e 'import("./core/cli/locate.ts").then(({findGraphWorkspace})=>{
  console.log(findGraphWorkspace(process.cwd()+"/tmp/g647-clean-sandbox/x"))})'
# → /home/miuzel/workspace/personal/dsh-graph   ← 命中主树根看板
```

**关键**：**主树跑也不行**。同一命令对 `/home/miuzel/workspace/personal/dsh-graph/tmp/x` 同样返回 `/home/miuzel/workspace/personal/dsh-graph`——因为主树 `tmp/` 的父目录就是仓库根，根上就有看板。**两棵树都没有「祖先链无看板」的 `tmp/`**。

**所以「把这类用例改到非 worktree 环境（主树）跑」不可行**（判据 5 明确要求评估这一点，结论是否）。`docs/host-test-environment.md` §7.2 也记录了同一实验。

**已经排除的规避手段**：

| 手段 | 可行性 | 依据 |
| --- | --- | --- |
| 改 cwd 到仓库外 | ❌ | `repoRoot` 锚定在 `import.meta.dirname`（`_clean-sandbox.ts:23`），与 cwd 无关。实测：从外部 cwd 跑 `g316` 仍报同一个祖先链错误 |
| `TMPDIR` 环境变量 | ❌ | `_clean-sandbox.ts` 内**没有任何 `process.env`**（`grep -n process.env` 零命中），无逃逸开关 |
| bwrap 挂 tmpfs 盖住 `.dsh-graph` | ❌ | 实测 `--tmpfs …/.dsh-graph` 后目录**仍在**（`entries=0` 但 `ls -d` 仍存在）⇒ `noBoardInAncestors` 依然命中 |
| 删主树 `.dsh-graph` | ❌ | 不可接受（负责人已明确） |
| **外部干净根**（`/tmp` 下的一份物理副本） | ✅ **实测 51/51 全绿** | 见下 |

**实测证据（外部干净根）**：

```bash
EXT=$(mktemp -d /tmp/attprobe.XXXXXX)
tar -c --exclude=./node_modules --exclude=./tmp --exclude=./.git -f - . | tar -x -C "$EXT"
ln -s <main>/node_modules "$EXT/node_modules"; mkdir -p "$EXT/tmp"; cp -r tmp/build-deps "$EXT/tmp/build-deps"
cd "$EXT" && NODE_PATH="$EXT/tmp/build-deps/node_modules" \
  node scripts/run-tests.mjs core/tests/g316-claim.test.ts core/tests/g317-submit.test.ts \
    core/tests/g637-stdio-mcp-autostart.test.ts
```

原始输出：

```
ℹ tests 51
ℹ pass 51
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

⇒ **这 4 例的断言本身完全有效**，失败纯粹由祖先链造成。这也**证明它们不是真缺陷**。

**推荐落地方式**（第二阶段实施，二选一，需裁决）：

- **C1（推荐）**：新增 `scripts/test-clean-root.mjs`，把上述流程脚本化（`mktemp` + 拷贝 + 跑指定文件 + 清理），在 `docs/test-tiers.md` 登记为「祖先链专题」，**不进任何层**，只在收口时按需跑。
  - 注意：`AGENTS.md` 要求临时文件放仓库 `tmp/`，而**干净根必须在仓库外**——这是本方案对既有规范的一次**显式例外**，必须在文档里写明理由（祖先链要求与「产物在 tmp/ 内」在本机物理上不可兼得）。
- **C2**：把这些用例从 shakedown/integration 移出，登记到 `focused` 专题 + 只在 C1 的干净根里跑。

**不做的**：不把 `makeCleanSandbox` 改成「找不到就看环境变量放行」——那会削弱断言（判据 4/8 意义上的伪装绿）。

---

## 6. 明确「不做」的项与理由

| 项 | 不做 | 理由 |
| --- | --- | --- |
| 删除任何测试 | ❌ | `AGENTS.md` 明确禁止「为省时间删除测试」。且 119 例实测可绿 |
| 修 119 例的 fail-closed 为 skip | ❌（不推荐） | 见 §4.2：要同时改闸门 `skipped==0` 契约与 g-647 设计，收益远低于装栈 |
| 把 A 类移出日常层 | ❌ | 会让 shakedown 不再覆盖真实宿主语义，与分层纪律冲突 |
| 改主树 `.dsh-graph` 位置 | ❌ | 负责人已明确不可接受；且看板根就是主树根 |
| 在 `_clean-sandbox.ts` 加环境变量逃逸 | ❌ | 等于削弱断言，属伪装绿 |
| 用 bwrap/tmpfs 盖看板 | ❌ | 实测无效（目录仍在） |
| 改分层清单 / 产品代码 | ❌ | **本阶段范围外**，方案定稿后另行派发 |
| 把 4 例标成「真缺陷」 | ❌ | 外部干净根实测 51/51 全绿，证明断言有效、非缺陷 |

---

## 7. 建议的实施顺序（第二阶段）

| 步 | 内容 | 预期效果 | 依赖 |
| --- | --- | --- | --- |
| 1 | 文档前置：`host-test-environment.md` + `AGENTS.md` §3 写明「跑 shakedown 前装参考栈」 | 消除「忘了装 ⇒ 119 红」的隐式前提 | 无 |
| 2 | 防复发：脚本比对「实测 fail 数」vs「登记红线数」，不等即判红；接进发布检查清单 | 栈被清理时**立刻可见**，不再靠人工记忆 | 无 |
| 3 | `scripts/test-clean-root.mjs`：外部干净根跑祖先链 4（+integration 里的 `g314` 2 例） | 4~6 例从「红线」变成「可验证绿」 | 需裁决 §5.2 的规范例外 |
| 4 | 更新 `docs/host-test-environment.md` §7.2：把「已知红线 6 例」改成「外部干净根下可全绿」 | 红线清单收敛到 0 或仅剩文档说明 | 步 3 |
| 5 | 把 `g314` 的两例同步纳入干净根 | everything 层也收敛 | 步 3 |

---

## 8. 需主管 / 负责人裁决

1. **A 类是否走路径 A（装栈）**——推荐是；代价 1.2G/66s/树。若同意，是否允许把栈装到**共享位置**并用 `DSH_GRAPH_HOST_STACK_DIR` 指过去（机制已存在，零代码改动），避免每树 1.2G？**默认建议：同意 A + 共享栈。**
2. **B 类外部干净根是否可作为对 `AGENTS.md`「临时产物放 `tmp/`」的显式例外**——实测这是唯一可行路径。**默认建议：同意，但必须在文档写明理由与清理责任。**
3. **是否需要现在就补 integrity 层的 `g314` 2 例**（本次 shakedown 不含它）。**默认建议：纳入步 3 一并处理。**
4. **114~123 条红的性质认定**：本方案结论是**零真缺陷**，无需另开目标。请确认。

---

## 9. 覆盖度量化与分层影响（g-681 att-002）

> 本节回答负责人的问题：**把这些测试挪到 `everything` 后，日常层还剩什么覆盖？** 只做量化与建议，不改代码、不改 `tier-manifest.json`。
>
> 基线：`v1.4.0-test @ 7abaca8`；实跑工作树 `.worktrees/g-681-att-02`（本分支，无源码改动）。
> 全部数字为现场实测，每条结论挂命令与 `file:line`。

### 9.0 量化结论（先看这里）

| 量 | 实测 | 含义 |
| --- | --- | --- |
| 四组用例总数 | **72**（g637 5 + g316 22 + g317 24 + g314 21） | 分母 |
| 在 `.worktrees` 下失败 | **6** | 全部因祖先链 |
| 在外部干净根下失败 | **0**（72/72 绿） | 证明 6 例断言有效、非真缺陷 |
| **不依赖干净祖先链的用例** | **66 / 72 = 91.7%** | 它们本就照常跑绿 |
| 依赖干净祖先链的用例 | **6 / 72 = 8.3%** | 只有这 6 个需要特殊环境 |
| 四组断言总数 | **564** | 77 + 133 + 231 + 123 |
| 6 个受限用例内的断言 | **60 / 564 = 10.6%** | 而这 60 条里真正**必须**干净祖先链的只有 **19 条**（4+4+11+1+2；③⑤⑥ 各只有 1~2 条受限） |

**一句话**：把四组整体挪到 `everything`，会连带挪走 **66 个根本不依赖祖先链的用例**（约 **90%** 的断言覆盖）。**「祖先链」不是这四组的属性，只是 6 个用例的属性。** 这正是方案 B（拆分）优于方案 A（整体挪走）的量化依据。

---

### 9.1 关键事实：真正受限的是 6 个用例，不是 4 个文件

四组里调用「干净沙箱」的地方**只有 6 处**，且与实测失败的 6 个用例**一一对应**（无例外、无遗漏）：

| 文件 | 用例（`file:line`） | 依赖干净祖先链的原因 |
| --- | --- | --- |
| `g637-stdio-mcp-autostart.test.ts` | ④ `:394` | 「未初始化工作区」需 cwd 向上**找不到**任何 `.dsh-graph` |
| `g316-claim.test.ts` | 判据6 `:673` | 「非工作区」需向上查找失败 |
| `g317-submit.test.ts` | 判据4 `:811` | `collectGitChanges(非 git 目录)` 需 `git rev-parse` 判 false |
| `g317-submit.test.ts` | 判据7 `:1038` | 「非工作区」+「非 git 目录」 |
| `g314-dsh-graph-cli.test.ts` | 判据5 `:340` | 需 `graph-not-found`（不得回落全局配置） |
| `g314-dsh-graph-cli.test.ts` | 判据4 `:482` | 非工作区 ⇒ 退出码 1 |

复现命令与原始输出：

```bash
cd .worktrees/g-681-att-02
export NODE_PATH="$PWD/tmp/build-deps/node_modules"
export DSH_GRAPH_BUILD_DEPS="$PWD/tmp/build-deps"
bash scripts/build.sh   # 必须先构建（否则 g314 另有 2 例 dist 缺失假红，与祖先链无关）
node scripts/run-tests.mjs core/tests/g637-stdio-mcp-autostart.test.ts \
  core/tests/g316-claim.test.ts core/tests/g317-submit.test.ts core/tests/g314-dsh-graph-cli.test.ts
```

```
ℹ tests 72
ℹ pass 66
ℹ fail 6
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

> 构建前跑同一命令是 `pass 64 / fail 8`：多出的 2 例是 `g314:211`、`g314:239` 的 `dist/` 缺失假红（报错 `请先运行 bash scripts/build.sh`），**与祖先链无关**。这段差异说明：不构建就跑会把 2 例构建缺口误算进「祖先链红线」。

各测试文件的用例数与断言数（`grep -cE '^test\('` / 块内 `assert.` 计数）：

| 文件 | 用例数 | 断言数 | 层级（`tier-manifest.json`） |
| --- | --- | --- | --- |
| `g637-stdio-mcp-autostart.test.ts` | 5 | 77 | shakedown（另登记 `families: security, isolation`） |
| `g316-claim.test.ts` | 22 | 133 | shakedown |
| `g317-submit.test.ts` | 24 | 231 | shakedown |
| `g314-dsh-graph-cli.test.ts` | 21 | 123 | integration |
| **合计** | **72** | **564** | |

> 层级口径：`tier-manifest.json` 的 `shakedown ⊂ integration ⊂ full` 是 **include 派生**（`integration.include = ["shakedown"]`），因此 shakedown 的 3 个文件同时属于 integration 与 full。`g314` 只在 integration 的文件列表里。

**旁证（反向确认）**：若把 6 处干净沙箱调用逐个关掉，其余 66 个用例完全不受影响——它们在 `.worktrees` 下已经**实测全绿**，这本身就是「不依赖祖先链」的证据，无需额外实验。

---

### 9.2 逐用例能力面清单（6 个受限用例保护什么）

下表是这 6 个用例保护的能力面，逐条具体到行为：

| # | 用例 | 保护的行为（具体） | 断言数 | 其中必须干净祖先链 |
| --- | --- | --- | --- | --- |
| ① | `g637` ④ `:394` | `bin/goal-graph.mjs mcp` 在**向上找不到 `.dsh-graph`** 时仍照常启动（`initialize` 回 `goal-graph-local`），查询返回 `E_NOT_INITIALIZED`，且**不创建 `.dsh-graph/`** | 4 | 4 |
| ② | `g316` 判据6 `:673` | `claim` 在**非工作区**非零退出、stderr 命中「非 goal-graph 工作区 / 没有 .dsh-graph」并提示 `--root`，且目录**零副作用**（`readdirSync` 为空） | 4 | 4 |
| ③ | `g317` 判据4 `:811` | `collectGitChanges()` 对**非 git 目录**返回 `null`（不抛错、不当 0 变更） | 14 | **1** |
| ④ | `g317` 判据7 `:1038` | `submit` 在非工作区 ⇒ 退出 1 + 可操作提示 + 零副作用；未初始化 root ⇒ 非零 + 零副作用；只读看板 ⇒ `board-unwritable` + 零 `.lock.*` | 11 | 11 |
| ⑤ | `g314` 判据5 `:340` | `locateGraphRoot` 对**非工作区**报 `graph-not-found`（**绝不**回落 `~/.dsh` / `$DSH_HOME`） | 18 | **1** |
| ⑥ | `g314` 判据4 `:482` | `info` 在**非工作区** ⇒ 退出码 1（而非 0 或 2） | 9 | **2** |

**关键量化**：60 条断言里，**只有 19 条**真的需要干净祖先链；另外 **41 条**（③ 的 13 条、⑤ 的 17 条、⑥ 的 7 条、④ 的 4 条等）与祖先链无关，只是因为**同一用例内**先跑了别的断言、再进入干净沙箱段，才被一起带红。

行号锚点（关键断言）：

- ① `g637-stdio-mcp-autostart.test.ts:396`（`makeCleanSandbox`）、`:402-403`（`isError` + `E_NOT_INITIALIZED`）、`:404`（不创建 `.dsh-graph/`）
- ② `g316-claim.test.ts:674`（`makeOutsideSandbox`）、`:677-679`（退出码、文案、`--root` 提示）、`:680`（`readdirSync` 为空）
- ③ `g317-submit.test.ts:864`（`makeOutsideSandbox`）、`:865`（`collectGitChanges(outside.dir) === null`）
- ④ `g317-submit.test.ts:1040`（夹具）、`:1042-1044`（退出码/提示/零副作用）、`:1052-1055`（未初始化）、`:1067-1082`（只读 + 无 `.lock.*`）
- ⑤ `g314-dsh-graph-cli.test.ts:452`（夹具）、`:462`（`graph-not-found`）
- ⑥ `g314-dsh-graph-cli.test.ts:502`（夹具）、`:509`（`info` 在非工作区退出 1）

---

### 9.3 替代覆盖对照表（日常层里还有谁在测这些能力面）

对 9.2 的每个能力面，在 `shakedown` / `integration` 里找其它覆盖：

| # | 能力面 | 日常层替代覆盖 | 覆盖程度 |
| --- | --- | --- | --- |
| ① | MCP 在无看板目录仍启动 + `E_NOT_INITIALIZED` | `g660-board-request-service.test.ts:186`（shakedown）「未初始化看板：服务仍能启动，但纸条入口一律返回 E_NOT_INITIALIZED」；`g623-service.test.ts:386`（integration）同域 HTTP/MCP | **仅间接相关**——两者的「未初始化」都指**已知 graphRoot 未 init**，不是「向上找不到看板」；`stdio-mcp.ts:161` 的 `graph-not-found` 回落分支**无人替代** |
| ② | `claim` 非工作区 ⇒ 非零 + `--root` 提示 + 零副作用 | 无等价替身。`g632-write-mode-and-custom-root.test.ts:562`（shakedown）**明确绕开**该断言（注释：「不断言『报非工作区』（那会被祖先看板命中），只断言解析目标」） | **仅间接相关**（g632 证明了这条断言的脆弱性，但没替代它） |
| ③ | `collectGitChanges(非 git)` ⇒ `null` | `g317` 判据4 同一用例内的前 13 条（干净 repo / dirty / staged / .gitignore）都在**真 git 仓库**里 | **不重叠**——「非 git 目录」这一支**仅此一处** |
| ④ | `submit` 非工作区 / 未初始化 / 只读看板 | `g660:262`（shakedown）「graphRoot 与 workspace 未分离 ⇒ 拒绝启动」；`g316` 判据6 只读看板（另一文件）；未初始化/只读另有若干 | **部分重叠**（只读与未初始化有替身；「非工作区」这一支无） |
| ⑤ | `locateGraphRoot` 非工作区 ⇒ `graph-not-found`，不回落全局 | `g632:562-569`（shakedown）注释明写「不断言『报非工作区』（那会被祖先看板命中）」，只断言「默认名不得命中自定义名目录」⇒ **显式放弃**断言 `graph-not-found` | **仅间接相关** |
| ⑥ | `info` 非工作区 ⇒ 退出码 1 | 同用例前 7 条覆盖 version/info/status/goal list 的退出 0 与用法错误 2 | **不重叠**（退出码 1 的非工作区分支**仅此一处**） |

**claim/ack/submit 专项（brief 点名）**：`core/requests.ts` / `core/board-notes.ts` 的纸条 claim/ack 语义，日常层的主力是 `g660-board-request-service.test.ts`（shakedown，`claim→ack` 端到端在 `:670-700`）、`g668-no-receiver-write.test.ts`（shakedown）、`g671-rejected-revoke` / `g674-rejected-gc-revoke`（均 shakedown）。

**这一点很重要**：`g316`/`g317` 测的是 **CLI 命令 `claim` / `submit`**（`core/cli/claim.ts`、`core/cli/submit.ts`），**不是** `core/requests.ts` 的纸条 claim/ack——两者同名但不同域。因此 `g660`/`g668` 并不能替代 `g316`/`g317` 的能力面；**真正的替代覆盖不存在**，这也是不能整体挪走的原因。

---

### 9.4 「仅此一处覆盖」清单（挪走即失去日常回归）

按 9.3 的对照，以下能力面**只有**受限用例在保护：

| 能力面 | 保护它的用例 | 挪到 everything 的后果 |
| --- | --- | --- |
| **A. `collectGitChanges` 对非 git 目录返回 `null`** | `g317:864-865` | 日常层不再有「非 git 目录不算 0 变更」的回归 |
| **B. `info` 在非工作区退出码为 1（而非 0/2）** | `g314:502,509` | 退出码分层退化为只在发布前验 |
| **C. `locateGraphRoot` 非工作区 ⇒ `graph-not-found`，不回落 `~/.dsh`/`$DSH_HOME`** | `g314:452,462` | **鉴权/隔离语义**失去日常回归（回落全局配置 = 跨项目串看板） |
| **D. `claim` 非工作区 ⇒ 非零 + `--root` 提示 + 零副作用** | `g316:674-680` | 同上 |
| **E. `submit` 非工作区 ⇒ 退出 1 + 零副作用** | `g317:1040-1044` | 同上 |
| **F. MCP 在「向上无看板」时仍启动并回 `E_NOT_INITIALIZED`（`stdio-mcp.ts:161` 回落分支）** | `g637:396-404` | **该代码分支日常层零覆盖** |

**判据等级提醒**：C/D/E/F 属「隔离 / 鉴权 / 门禁」语义。`AGENTS.md` 写明「安全、鉴权、隔离和门禁自证测试必须放在 `shakedown` 或 `integration`，**不能只放 `everything`**」。⇒ **方案 A（整体挪走）与这一条硬冲突**，这是本节最重要的结论。

---

### 9.5 拆分可行性分析（重点，方案 B）

**问题的正确切法**：这几组测试并非「每个用例都依赖干净祖先链」。实测 **66/72（91.7%）不依赖**，且其中 4 个用例（③⑤⑥ 及部分 ④）是「大部分断言无关、只在尾段碰干净沙箱」。

**为什么必须依赖干净祖先链**（一句话）：它们要断言「**向上查找失败**」（`graph-not-found` / 非 git / 非工作区 / `E_NOT_INITIALIZED` 回落），而查找的实现就是从 cwd 逐级向上找 `.dsh-graph`（`core/cli/locate.ts`）；只要祖先链上有一块看板，断言前提就不成立。

**为什么在 `.worktrees/` 下必然红**：

1. 沙箱容器是 `<worktree>/tmp/g647-clean-sandbox`；
2. 其祖先链逐级向上是 `…/g-681-att-02` → `…/.worktrees` → **`/home/miuzel/workspace/personal/dsh-graph`（主树根，有正在用的看板）**；
3. `findGraphWorkspace` 命中即返回 ⇒ 干净前提不成立。实测：

```bash
node -e 'import("./core/cli/locate.ts").then(({findGraphWorkspace})=>{
  console.log(" repo tmp :", findGraphWorkspace(process.cwd()+"/tmp/g647-clean-sandbox/x"));
  console.log(" /tmp     :", findGraphWorkspace("/tmp/some-dir-x"));
})'
# repo tmp : /home/miuzel/workspace/personal/dsh-graph   ← 命中主树根看板
# /tmp     : null                                       ← 干净
```

> 注意 `.clean-sandbox.ts:64-67` 的报错文案会提示「请清理 `tmp/.dsh-graph`」——**现场核查 `tmp/.dsh-graph` 并不存在**，真正命中的是**主树根**那块看板。文案指向错误，建议第二阶段顺带修正（本阶段不改）。

**拆分方案（B）的具体形态**——两种，可组合：

| 形态 | 做法 | 保留在日常层 | 移到 everything |
| --- | --- | --- | --- |
| **B1 拆用例** | 把 ③⑤⑥（以及 ④ 中的「未初始化 / 只读看板」段）中**不依赖祖先链**的断言留原处，只把碰干净沙箱的那 1~2 条断言拆成**独立用例** | 约 **41 条断言**（③ 13 + ⑤ 17 + ⑥ 7 + ④ 4）= 其中 19 条必受限、22 条可全留 ⇒ 保留 **545/564 ≈ 96.6%** | 19 条断言（6 个薄用例） |
| **B2 换环境** | 保留全部 72 条断言在日常层，但**干净沙箱夹具改为「在仓库外建」**（`os.tmpdir()` + 祖先链自证），不再是 `<worktree>/tmp` | 全部 72 条 | 无 |

**B2 可行性实测（推荐）**：把整棵树复制到 `/tmp` 外部干净根后跑同一命令：

```bash
EXT=$(mktemp -d /tmp/att02probe.XXXXXX)
tar -c --exclude=./node_modules --exclude=./tmp --exclude=./.git -f - -C . | tar -x -C "$EXT"
ln -s <main>/node_modules "$EXT/node_modules"; mkdir -p "$EXT/tmp"; cp -r tmp/build-deps "$EXT/tmp/build-deps"
cd "$EXT" && NODE_PATH="$EXT/tmp/build-deps/node_modules" node scripts/run-tests.mjs \
  core/tests/g637-stdio-mcp-autostart.test.ts core/tests/g316-claim.test.ts \
  core/tests/g317-submit.test.ts core/tests/g314-dsh-graph-cli.test.ts
```

```
ℹ tests 72
ℹ pass 72
ℹ fail 0
```

⇒ **72/72 全绿**。这同时证明两件事：(a) 6 例断言**完全有效**、不是真缺陷；(b) 只要夹具换到祖先链干净的位置，**一条断言都不必挪走**。

**B2 的规范代价**：`AGENTS.md` 要求临时产物放仓库 `tmp/`；干净根**必须在仓库外**——二者在本机物理上不可兼得。这是必须显式裁决的**规范例外**（§8 第 2 条已提过）。

**B1 与 B2 的关系**：B2 解决「怎么跑绿」，B1 解决「万一不能用外部根时，日常层还剩多少覆盖」。二者不互斥；**先 B2（保全覆盖），若外部根不被批准则退回 B1（保 95% 覆盖）**。

---

### 9.6 净影响评估与三个方案的建议

前提：`g637/g316/g317` 在 **shakedown**（且经 include 派生进 integration/full），`g314` 在 **integration**。

| 方案 | shakedown 少跑 | 失去日常回归的能力面 | 与 `AGENTS.md` 冲突 | 建议 |
| --- | --- | --- | --- | --- |
| **A. 四组整体挪 everything** | **66 个用例、约 504 条断言**（564 − 60），其中 44 条是**根本不需要**祖先链的 | 9.4 的 **A~F 全部 6 项** | ❌ **硬冲突**：C/D/E/F 属鉴权/隔离/门禁，不能只放 everything | **不推荐** |
| **B1. 拆用例** | 仅 **6 个薄用例、19 条断言**（≈3.4%） | 仍是 A~F 六项（只是变薄） | ❌ 仍然冲突（薄用例仍属隔离语义） | 作为 B2 不可行时的退路 |
| **B2. 换干净根（推荐）** | **0** | **0** | ✅ 不冲突（断言全留日常层） | **推荐** |
| **C. 外部干净根 + 提权，只在有权限时跑** | 0（有权限时） | 无权限时**全部失去** | ⚠️ 取决于「无权限时怎么报」——若是 skip 则等于伪装绿 | 仅作 B2 的运行时投影，**不得**用 skip 表达缺失 |

**方案 C 为什么不能单独用**：`AGENTS.md` 明确「空集、非零退出、失败、跳过、取消、todo 都不得伪装成全绿」，而当前闸门契约就是 `skipped == 0`（`scripts/run-tests.mjs` 自证）。若「没权限 ⇒ skip」，那条用例在日常层等于消失；若「没权限 ⇒ fail」，则是把环境问题变成红。**只要落地形态是 B2（干净根本身可用、无需提权），C 的问题就不存在**——因为容器内 `/tmp` 可写、无需 root。

**关于负责人「先量化再定」的答复**：量化结果是——挪走后日常层**失去 6 项能力面的回归，其中 4 项属鉴权/隔离语义**，与 `AGENTS.md` 冲突；而这 6 项只需**换一个干净根**即可在日常层全部保住，**代价是 0 条断言**。因此**不建议按原意整体挪到 everything**。

---

### 9.7 本节「不做」的项

| 项 | 不做 | 理由 |
| --- | --- | --- |
| 改 `tier-manifest.json` | ❌ | 本阶段只出分析（brief 明确） |
| 改测试 / 代码 | ❌ | 同上；B1/B2 的落地留第二阶段 |
| 把 6 例改成 `test.skip` 或「找不到父看板就放行」 | ❌ | 等于削弱断言 = 伪装绿（`AGENTS.md` §4） |
| 把 `_clean-sandbox.ts` 改成读环境变量逃逸 | ❌ | 同上（§6 已列） |
| 整体挪 everything | ❌ | 见 9.6，与 `AGENTS.md` 硬冲突 |
| 修 `.clean-sandbox.ts:64` 的误导文案 | ⏸ | 本阶段不改；已在 9.5 记录为第二阶段待改项 |

---

## 附：复现命令汇总

```bash
cd .worktrees/g-681-att-01
node scripts/host-profile.mjs build-deps
export NODE_PATH="$PWD/tmp/build-deps/node_modules"
export npm_config_cache="$PWD/tmp/npmcache"
bash scripts/build.sh                                   # 必须先构建
node scripts/test-tier.mjs shakedown                    # 基线：2820/2697/123
node scripts/host-profile.mjs install 0.2.2-rc.5        # 1.2G / 66s
node scripts/host-profile.mjs report 0.2.2-rc.5         # preflight=PASS
node scripts/test-tier.mjs shakedown                    # 装栈后：2827/2823/4
```

---

## 10. 第二阶段落地记录：方案 B2（g-681 att-003）

负责人 2026-12-16 裁决「那就不用提权，采用 B2」。本节记录**实际落地形态**与实测证据，取代 §5.2 的预演结论。

### 10.1 改动清单

| 文件 | 改动 |
| --- | --- |
| `core/tests/_clean-sandbox.ts` | 干净沙箱根由「仓库 `tmp/` 内」改为**仓库外** `<realpath(os.tmpdir())>/dsh-graph-clean-sandbox`；容器由 `mkdtemp` 独占创建；三条前提（在干净根内 / 祖先链无 `.dsh-graph` / 不在 Git 工作树内）逐条自证，不满足即抛；报错**逐条如实点名**命中的看板目录；补全 `requireCleanTmpdir`（原文件末尾只有签名注释、无实现） |
| `core/tests/g637-stdio-mcp-autostart.test.ts` | 判据 ③ 原为 `makeCleanSandbox(...).dir` + 自己 `rmSync(dir)`，只删叶子不删独占容器 ⇒ 每次运行在 `/tmp` 留一个空容器（旧实现因共用固定容器而未暴露）。改为持有 `sandbox` 并在 `finally` 调 `sandbox.cleanup()` |
| `core/tests/g681-clean-sandbox-external.test.ts` | 新增 4 个守卫用例（shakedown 层），钉死「仓库外 + fail-closed 文案如实 + 用完即删」 |
| `core/tests/tier-manifest.json` | 新套件登记进 `shakedown`；四个原套件的层级**未动** |

`makeRepoTmpSandbox`（不需要干净祖先链的普通沙箱）**保持不变**，仍落在仓库 `tmp/` 内。

### 10.2 为什么必须是仓库外（`AGENTS.md` 的显式例外）

`AGENTS.md` 要求「临时或中间文件统一放 workspace 根目录的 `./tmp/`」。本组用例与这条规范**结构性互斥**：

> 该组用例要求沙箱祖先链无 `.dsh-graph`，而仓库内任何位置（含主树 `tmp/`，其父即仓库根）祖先链必含主树看板；故沙箱根必须落在仓库外。

现场证据（`g-681` att-003 实测）：

```bash
cd .worktrees/g-681-att-03 && ls -d tmp/.dsh-graph        # ls: cannot access 'tmp/.dsh-graph': No such file or directory
ls -d ../../.dsh-graph                                     # /home/miuzel/workspace/personal/dsh-graph/.dsh-graph  ← 真正命中的是主树根看板
```

即旧报错「请清理 `<repo>/tmp/.dsh-graph`」指向的目录**并不存在**，真正命中的是主树根看板——那不可能、也不应该被清理。
工作树位于 `.worktrees/` 之下时，`tmp/` 的祖先链必然穿过主树根，因此「仓库内 + 祖先无看板」在 worktree 场景下**无解**。

**例外的边界**：只有 `<realpath(os.tmpdir())>/dsh-graph-clean-sandbox/` 之下被认作干净沙箱；其余产物仍按 `AGENTS.md` 放仓库 `tmp/`。

### 10.3 落地后的实测（同一 worktree、同一构建）

| 命令 | 改动前 | 改动后 |
| --- | --- | --- |
| 四组 `g637+g316+g317+g314` | `tests 72 / pass 66 / fail 6` | **`tests 72 / pass 72 / fail 0`**（`skipped=0`） |
| `node scripts/test-tier.mjs shakedown`（`DSH_GRAPH_HOST_STACK_DIR` 指向 `0.2.2-rc.5`） | `tests 2827 / pass 2823 / fail 4` | **`tests 2831 / pass 2831 / fail 0`** |

两次均 `skipped=0 / todo=0 / cancelled=0`，`node scripts/run-tests.mjs` 自证通过、`exit=0`。
条数 `2827 → 2831` 的差额正好是新登记进 shakedown 的 `g681` 守卫套件的 4 个用例（文件数 `234 → 235`），
没有用例被移除，6 条原先的红全部转为通过。

A 类（119 条环境红）由**真装栈 + 共享栈**消解，不是 skip：`_host-profiles.ts` 早已支持 `DSH_GRAPH_HOST_STACK_DIR`（`:157-176`，要求指向 `node_modules/@deepseek-ai`），实测 preflight `problems: []`。执行侧只需把已装好的参考栈指过去：

```bash
export DSH_GRAPH_HOST_STACK_DIR=<某工作树>/tmp/host-profiles/0.2.2-rc.5/node_modules/@deepseek-ai
```

### 10.4 为什么不是 skip / 不是削弱断言

| 曾经的红线说法 | 现在的处置 | 是否伪装绿 |
| --- | --- | --- |
| 6 个用例永远红、当「已知红线」放行 | 沙箱换到仓库外，**断言原样全跑真绿** | 否：`skipped=0`，断言未改 |
| A 类 119 条「本机没装栈 ⇒ 永远红」 | 真装栈 + 共享栈指针，**真跑真绿** | 否：栈缺失时仍 fail-closed 抛错（`_host-profiles.ts:180`） |
| 「非 git 目录」这条曾被列为「围栏内做不到」 | 仓库外沙箱天然不在 Git 工作树内，**原断言成立** | 否：新增自证把「不在 `.git` 工作树内」也钉住 |

**没有引入任何 `test.skip`、没有删除测试、没有放宽断言、没有环境变量逃逸开关。**

### 10.5 残余风险

| 风险 | 说明 |
| --- | --- |
| 依赖 `os.tmpdir()` 可写 | 容器与 root 不可写时**判红**（不是 skip）。极端只读环境下本组用例会红——这是 fail-closed 的代价，须显式处理而非静默放行 |
| `/tmp` 被 `nosuid`/清理策略回收 | 沙箱生命周期短（单个用例内创建并删除），不跨进程存活；**实测连续 3 次运行后 `/tmp` 残留为 0** |
| 多进程并发 | 每次调用 `mkdtemp` 独占容器，互不干扰（守卫用例覆盖） |

### 10.6 落地过程中自查并修掉的两个缺陷（如实记录）

1. **容器泄漏**：`mkdtemp` 用「随机后缀在模板末尾」展开，若把随机串当上层目录，路径会落在固定根之外。
   改法：固定根用 `mkdir` 幂等建立，随机后缀只做**容器名**；失败路径用 `disposeContainer` 收掉刚建的空容器。
2. **失败路径留垃圾**：初次实现中「祖先链被污染」判红时把容器原样留着（怕误删），结果每次判红都在 `/tmp` 留一个空目录，
   而且**下一次运行**会在这些残留容器的祖先链上看到污染，造成「同样的命令时红时绿」的假失败。
   改法：判红只**收掉本次刚建的空容器**，绝不"顺手清理"造成判红的那个看板（那是要被人看见并处理的事实）；
   修复后污染场景连跑 2 次均为 `66/6`、残留仅剩被植入的 `.dsh-graph`，确定且无垃圾。
3. **`g637` 只删叶子**：见 10.1 表格，改为调用 `cleanup()`。

上述三条均由**实跑发现**（守卫用例与连续复跑），不是事后补记。

### 10.7 att-004 返工：守卫套件自身的「环境红线」（rev-att-003-01 判 BLOCK）

att-003 的核心实现（沙箱根改仓库外、完整祖先链校验、fail-closed、`/tmp` 清理）经复核 **PASS**，未动。
但**新增的守卫套件自己成了新的红线**：它假设了 `repo/tmp/` 与 `repo/.dsh-graph/` 存在，而两者都是**未跟踪**目录，
全新 `git archive` / 全新 clone 里根本没有。本 attempt 只修这些，不动实现。

| # | 缺陷 | 改法 |
| --- | --- | --- |
| ① | `g681:71` `realpathSync(repoTmpRoot)` → 洁净环境 `ENOENT` | 新增 `normalizePathMaybeMissing`：存在走 `realpath`（消除软链），不存在退到 `join(...)`；比较「是否落在其中」照样成立 |
| ② | `g681:40/83` 硬断言 `REAL_BOARD_ROOT !== null` | 必需负向对照改为**自建脏看板目录**（不依赖仓库祖先有什么）；真实看板场景降为 `if (REAL_BOARD_ROOT !== null)` 的条件附加断言 |
| ③ | `g681:147` 断言 `requireCleanTmpdir(repoTmpRoot).reason` 含 `.dsh-graph` | 分两支：`tmp/` **不存在**时断言原因如实点名该路径；**存在**时才要求原因含 `.dsh-graph`。并受控 `mkdir` 一次再按需删，覆盖「存在」分支 |
| ④ | `g637` ④ `finally { await closeAndWait(); sandbox.cleanup(); }` | 嵌套 `try/finally`：`closeAndWait()` reject 也必定执行 `cleanup()`；`spawnMcp` 移入内层 `try`（同步抛错不漏容器）；外层再兜一次幂等 `cleanup()` |
| ⑤ | `requireCleanTmpdir` 注释称「整层入口前置」但无生产调用点 | 改注释（不改行为）：如实写明只有守卫用例调用、**不是**入口前置，入口不校验也不需要校验（`makeCleanSandbox` 自建自证，不依赖进程级 `TMPDIR`） |
| ⑥ | `g317:859-863` 与 `host-test-environment.md` §7.2 仍称 6 例是「环境红线 / 判据 5 未达成」 | 改为指向本节 §10；§7.2 顶部加「已消解」横幅，旧文保留作历史归因，末尾「未达成」结论标注作废；`g637` ④ 注释同步 |
| ⑦ | `AGENTS.md` 写 `<os.tmpdir()>`，实现取 `realpath(...)`；`g681` 在 `os.tmpdir()` 直接建 `g681-dirty-*` | `AGENTS.md` 改为 `<realpath(os.tmpdir())>` 并登记负向对照临时目录这第二类例外；`g681` 文件头与两处调用点注明「负向对照临时目录，故意脏、不在干净根内、`finally` 即删」 |

**洁净环境验收（本次返工最重要的一条）**：`git archive` 解包到无 `tmp/`、无 `.dsh-graph`、无 `.git` 的目录后
直接跑守卫套件，必须 `tests 4 / fail 0`。att-003 的代码在同样环境下是 `tests 4 / pass 1~2 / fail 2~3`。

**为什么 ⑤ 选「改注释」而不是「接入入口」**：`makeCleanSandbox` 已经把沙箱建在仓库外固定根并逐条自证，
进程级 `TMPDIR` 落在哪对判据没有影响；若强行加一道 `TMPDIR` 前置校验，反而会让「`TMPDIR` 指向仓库 `tmp/`」
的既有合法用法（多数用例根本不要求祖先干净）变成硬失败 —— 那是凭空制造新红线，是 att-003 错误的同型复发。
保留该函数是因为它把判定抽成可单独断言的纯函数，守卫用例靠它钉住 fail-closed 文案。
