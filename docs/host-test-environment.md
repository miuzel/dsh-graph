# 真实宿主测试环境（g-647）

本文是**真实宿主测试**（`makeRealHost` / `loadHostStack` / 真实 HTTP 链路）的唯一环境说明。
它回答三个问题：**在哪个宿主上跑**、**怎么准备**、**失配时怎么快速判红**。

## 1. 三个明确 profile（不是「本机当前全局」）

插件声明支持 `>=0.3.0-0 <0.5.0-0`（真源：`dsh-graph-host/package.json` 的 `engines.dsh`；g-747 起声明面收口到 0.3.0 下界，覆盖 0.3.x 与 0.4.x 两线；0.2.x 线已放弃，不再声明支持）。声明区间内
需要真实宿主覆盖的是三个 profile，写在 `core/tests/_host-profiles.ts` 的 `HOST_PROFILES`（唯一真源）：

| profile | 说明 | 工具执行能力包 |
| --- | --- | --- |
| `0.3.0-rc.4` | **参考栈**（默认）。单参考栈 full 与无参权威入口都用它 | `dsh-tool-registry-native`（`setRoot`） |
| `0.4.0-alpha.1` | 0.4.x 线：`prepareContinuable()` 改为 `continuable: true`；`dsh-session-store` 独立成包 | `dsh-tool-registry-native`（`setRoot`） |
| `0.4.0-rc.1` | 0.4.x RC（g-766）：`AgentLoop.create()` 移除，建 Agent 统一走 `AgentRegistry`；其余同 alpha.1 线 | `dsh-tool-registry-native`（`setRoot`） |

历史 profile（`0.2.2-rc.5` / `0.2.3-alpha.2` / `0.2.3-alpha.3`）已随 0.2.x 线放弃，不再列入 `HOST_PROFILES`；
其 `dsh-tool-executor-native` / `dsh-tool-registry-native` 双供电分支代码仍保留（`installToolRuntimeCapability` 按栈实际形状探测）。

**不再有「npm 全局自动发现」**：g-647 删除了 `core/tests/_host-stack.ts` 里的 `npm root -g` 回落，以及
「测试进程内自行安装私有栈」的行为（旧实现会 npm install 到 `tmp/g507-host-stack/`）。安装现在只能显式发生：
`node scripts/host-profile.mjs install-shared <profile>`（g-740：共享只读栈 `tmp/host-stack/<profile>/`，一次安装、安装后 `chmod a-w`；旧的 `install <profile>` 安装到本 worktree `tmp/host-profiles/<profile>/` 仅作兼容）。
（旧路径 `tmp/g507-host-stack/` 若在你机器上仍存在，只是历史目录，**没有任何代码再读它**，可随时删除。）
旧行为会让「跑的是哪个宿主」取决于当前机器装了什么，且无法在报告里写清版本 —— 这正是 g-645 回归
单次耗时约两小时的来源（隐性混合栈、跑到中途才炸）。

## 2. 栈解析（共享只读栈优先；g-740 方案 B）

1. **显式栈**：`DSH_GRAPH_HOST_STACK_DIR`（兼容旧名 `G505_HOST_STACK_DIR` / `G507_HOST_STACK_DIR`，按此优先级），
   必须指向某份栈的 `node_modules/@deepseek-ai` 目录；
2. **共享只读栈（默认，入口只认它）**：**主工作树根** `tmp/host-stack/<profile>/node_modules/@deepseek-ai`
   （共享根可用 `DSH_GRAPH_SHARED_HOST_STACK_DIR` 覆盖；profile 由参数或 `DSH_GRAPH_HOST_PROFILE`
   指定，缺省 = 参考栈 `0.3.0-rc.4`）。worktree 经 `.git` 的 gitdir 定位主树根，**不**遍历其它 attempt
   或主树的 `tmp/host-profiles`，也**不**回落本机全局宿主；
3. 仅 `resolveHostProfile`（测试 helper）保留的兼容回落：本 worktree 私有
   `tmp/host-profiles/<profile>/`。运行入口（`prep` / `host-matrix.mjs` / `host-verify.mjs`）走
   `resolveSharedHostProfile`，**不**使用该回落。

以上都没有 ⇒ 入口非零退出并给出**可直接执行的预置命令**（含版本）：

```bash
node scripts/host-profile.mjs install-shared 0.3.0-rc.4   # 共享只读栈，一次安装（chmod a-w）
```

共享栈是只读依赖：入口对版本/完整性/写位做只读核对，写位仍在即报 `SHARED-STACK-FAIL` 并提示
`install-shared` 重新固化；执行者不得写入共享栈，运行态与缓存一律落在本 worktree `tmp/env/<profile>/`。

## 3. 准备：共享只读栈、唯一运行入口与预检

**唯一运行入口（g-740）**：`node scripts/host-profile.mjs prep [--profile <profile>] [--] <command…>`。
它一次导出本 worktree 私有运行态（`DSH_HOME`/`TMPDIR`/`XDG_RUNTIME_DIR`/npm/pnpm 缓存），只读校验共享栈，
再把命令经 `tee` 落盘运行：成功清理本次临时夹具并输出 `[host-prep] profile=… exit=0 ms=…`；
失败保留完整日志并输出退出码/耗时/日志路径；真实退出码原样透传。**不再手工逐项 export**：

```bash
node scripts/host-profile.mjs prep --profile 0.3.0-rc.4 -- node scripts/run-tests.mjs core/tests/g474-child-reuse.test.ts
node scripts/host-profile.mjs prep --profile 0.4.0-alpha.1 -- node scripts/test-tier.mjs shakedown
node scripts/host-profile.mjs prep --profile 0.4.0-rc.1 -- node scripts/test-tier.mjs focused/hostProfiles
node scripts/host-profile.mjs prep --profile 0.3.0-rc.4 -- bash scripts/build.sh
```

私有运行态变量也可一次性导出：`source tmp/env/<profile>/env.sh`（由 `prep` 生成并校验 realpath 不越界）。

一次性管理命令（主管/负责人，装一次）：

```bash
node scripts/host-profile.mjs list                      # 三个 profile 是否就绪（只读，显示共享栈路径与来源）
node scripts/host-profile.mjs install-shared 0.3.0-rc.4 # 共享只读栈（主树根 tmp/host-stack/<profile>/，chmod a-w）
node scripts/host-profile.mjs install-shared --all      # 三个 profile 逐个固化
node scripts/host-profile.mjs preflight <profile>       # 运行前预检；失配立即列出缺什么/哪处不一致
node scripts/host-profile.mjs report <profile>          # 一行 JSON（profile / dsh / node / 工具执行能力 / 栈目录 / 来源）
```

旧的 `node scripts/host-profile.mjs install <profile>`（本 worktree 私有 `tmp/host-profiles/<profile>/`）仅供
脱离共享栈的兼容场景；运行入口不回落它。安装、npm 缓存、`DSH_HOME`、测试 workspace **全部限制在仓库 `tmp/` 内**，
不写主 profile、不碰共享 `node_modules`、不跑 pnpm；共享栈只写一次且装完即只读（`chmod a-w`）。

安装细节（`scripts/host-profile.mjs`）：

- `install-shared <profile>` 与 `install <profile>` 同为 `npm install --no-save --force --ignore-scripts --prefix <目标目录> @deepseek-ai/dsh@<profile>`（共享栈目标 = 主树根 `tmp/host-stack/<profile>`，装完 `chmod a-w`；私有目标 = 本 worktree `tmp/host-profiles/<profile>`）；
- `--force` 只用于绕开「严格 peer 把预发布 cordis 判出区间」的 ERESOLVE（g-642 已记录该安装期现象）；
- `--ignore-scripts` 保证只解包、不执行任何宿主构建脚本；
- npm 缓存/日志固定在 `tmp/npm-cache`、`tmp/npm-logs`（不污染全局 npm cache）。

## 4. 固定组合根（平台/组合声明探针的可复现性）

`scripts/win-smoke-test.mjs`（平台门禁 T1–T5 与 `--static-only`）会枚举本机所有 DSH 安装，并把它们的
`cordis.patch.yml` 组成「组合声明」。在固定栈语义下这必须可复现 —— 否则探针判定的是「本机当前装了什么」。

为此新增**显式发现模式**（缺省行为逐字不变）：

```bash
DSH_GATE_DISCOVERY=explicit \
DSH_GATE_DSH_ROOT="<主树根>/tmp/host-stack/<profile>/node_modules/@deepseek-ai" \
node scripts/win-smoke-test.mjs --static-only .
```

- `explicit` 时只认 `DSH_GATE_DSH_ROOT`（及 `--dsh-root`）给出的根，不再追加本机全局安装 / `~/.dsh/profiles`；
- 平台门禁测试（`g362`/`g428`）据此只判定**你指定的那份栈**，组合来源与结论因此可复现；
- 未设置时保持旧行为（全枚举），既有用例与历史证据不受影响。

## 5. 预检判红条件（fail-closed）

`preflightHostProfile()`（`core/tests/_host-profiles.ts`）在**运行测试之前**核对，任何一项不符即判红：

1. 夹具需要的包缺任何一个（`dsh`、`cordis`、`dsh-agent`、`dsh-agent-loop`、`dsh-llm`、`dsh-tools` 等），
   或包在但缺 `lib/index.js` 构建产物；
2. `dsh` 版本 ≠ profile 名 ⇒ **不要用别的栈冒充该 profile**；
3. 栈内 `dsh-*` 包版本不一致，或与 `dsh` 不一致 ⇒ **混栈**；
4. `dsh-tool-executor-native` 与 `dsh-tool-registry-native` 都不存在 ⇒ 工具批次无法执行
   （宿主会以 `TOOL_EXECUTOR_UNAVAILABLE` 收场）。

报告固定包含：**profile 名、实际 `dsh`/关键包版本、Node 版本、栈目录、来源（显式/固定默认栈）**。
`node scripts/host-profile.mjs report <profile>` 输出一行机读 JSON，可直接进证据。

## 6. 矩阵：三 profile × 真实宿主专题（不跑三份 full）

```bash
node scripts/host-matrix.mjs                     # 三个 profile 跑观测模板专题
node scripts/host-matrix.mjs --profile 0.4.0-alpha.1
node scripts/host-matrix.mjs --profile 0.4.0-rc.1
node scripts/host-matrix.mjs --suite g505-keepalive.test.ts --suite g506-care.test.ts
node scripts/host-matrix.mjs --dry-run           # 只打印计划与预检结果
```

- 每个 profile **先预检、后跑测试**；预检不过立即 fail-closed，不进入测试；
- 每个 profile / 套件打印 `[host-matrix] profile=… START/PASS/FAIL` 进度行 —— 「整层无输出」不再等于
  「不知道在等什么」；**不靠无输出取消/重启排查**；
- 判定口径（计数三方交叉校验、exit code）全部**继承** `scripts/run-tests.mjs`，矩阵脚本不复制第二套判定；
- 矩阵只跑专题，**不**把完整全集乘三。

### 矩阵默认集合 `focused/hostProfiles`

`core/tests/tier-manifest.json` 的 `focused.topics.hostProfiles.files` 是矩阵**默认跑哪些文件**的登记表：

| 文件 | 用例（`node --test` 显示名） |
| --- | --- |
| `g474-child-reuse.test.ts` | `g-474 真实宿主 child 工作目录基线：same` / `different` / `unknown` |
| `g505-keepalive.test.ts` | 保活（B1–B6、B-ROOT 等 33 例） |
| `g506-care.test.ts` | 关照（到期唤醒、暂停/预算、负向回执等） |
| `g506-care-bootstrap.test.ts` | 启动自举（17 例） |

合计 113 例，三 profile 各跑一次（见 §9.1-A）。g474 的真实宿主用例就注册在这个集合里 —— 它是
`makeRealHost` 直构真实宿主的，不是纯单测。

其余真实宿主文件**不进默认集合**，归类口径写在 `focused.hostProfiles.extraSuites`（机器可读）：
`g507`（认证面缺口）、`g610`（owner HTTP 路径依赖认证面）、`g612-pause`/`g618`/`g628-cold`（真实等待、慢）。
它们通过 `--suite` 显式加入（见 §9.1-B），矩阵不接受隐式「把什么都塞进来」。

## 7. 单参考栈 full（与矩阵正交）

文档指定的**参考栈**是 `0.3.0-rc.4`。候选收口只在它上面跑一次无参全集（只走唯一入口，无需手工 export）：

```bash
node scripts/host-profile.mjs prep --profile 0.3.0-rc.4 -- node scripts/run-tests.mjs
```

`prep` 自动导出共享栈（`DSH_GRAPH_HOST_STACK_DIR`/`DSH_GATE_DSH_ROOT`）、私有 `DSH_HOME`/`TMPDIR`、
`DSH_GATE_DISCOVERY=explicit` 与 npm/pnpm 缓存（全部在本 worktree `tmp/env/0.3.0-rc.4/` 下）。

**口径**：三宿主矩阵绿 ⇒「真实宿主专题在三 profile 绿」，**不等于**「三宿主全集绿」；
单参考栈 full 绿 ⇒「参考栈全集绿」，**不等于**「声明区间所有版本全集绿」。两者不得互相冒充。

> **本机差异提示**：全集/单跑的结果**可能因本机全局宿主已装未登记插件而不同**。
> 平台/组合声明探针缺省会枚举本机所有 DSH 安装（含全局与 `~/.dsh/profiles`），本机若装过未在
> `DSH_TOOL_PLUGIN_REGISTRY` 登记的插件，会出现「组合声明了未登记的工具插件」类判红 —— 与候选无关。
> 复现时请设 `DSH_GATE_DISCOVERY=explicit` + `DSH_GATE_DSH_ROOT=<profile 栈>`（§4、§7 的命令已包含）。

### 7.1 全部产物都在仓库 `tmp/` 内（判据 2 的前置，已改为硬前置）

`TMPDIR`、`DSH_HOME`、npm 缓存、profile 安装目录、测试 workspace **一律**在仓库根 `tmp/` 下：
`scripts/host-matrix.mjs` / `scripts/host-verify.mjs` 在跑测试前自检 `TMPDIR`（与 `DSH_HOME`）必须解析到
`tmp/` 内，否则 `TMPDIR-PRECONDITION-FAIL` 并给出可照抄的修复值；不再有「把 TMPDIR 指到仓库外」这种例外
（上一版为绕开「非工作区」用例曾这么做，与项目规范及判据 2 冲突，已删除）。

### 7.2 判据 5 的红线裁定（**已被 g-681 方案 B2 消解，见 §7.2.0**）

> **§7.2.0 已消解（先读这一段）**：本节下述「6 例环境红线 / 判据 5 未达成」是 **g-647 时期的旧结论**，
> 已于 2026-12-16 由 **g-681 方案 B2** 消解。干净沙箱根由「仓库 `tmp/` 内」改为**仓库外**
> `<realpath(os.tmpdir())>/dsh-graph-clean-sandbox`，那 6 例**断言原样真跑真绿**（未 skip、未削弱）：
>
> | 命令 | 旧（B2 前） | 现（B2 后） |
> | --- | --- | --- |
> | 四组 `g637+g316+g317+g314` | `tests 72 / pass 66 / fail 6` | `tests 72 / pass 72 / fail 0`（`skipped=0`） |
>
> **结论的权威位置是 [test-redline-cleanup-plan.md §10](test-redline-cleanup-plan.md)**；本节余下内容仅作
> 历史留档（它记录的是「为什么当时会红」的归因分析，对理解结构性成因仍然有用），**不要再据此判定当前状态为红**。
> 本节末尾「判据 5 状态 = 未达成（环境红线）」一句已作废。
>
> 唯一仍成立的运行前提：全集必须补齐构建链依赖（`esbuild` 等 6 例），那是**另一类**缺口，与红线无关 —— 见本节下文。

**结论（历史·已作废）**：在「全部临时产物都在仓库 `tmp/` 内」这一前提下，参考栈无参全集**无法**全绿。

**⚠ 运行前提（照抄文档前必读）**：全集必须**先补齐构建链依赖**，否则构建链测试
（`g348`×1 / `g353`×4 / `g359`×1，共 **6 例**）会以 `Cannot find module 'esbuild'` 判红 —— 那是**环境缺口**，
不是产品缺陷，也不是本红线的一部分：

```bash
node scripts/host-profile.mjs build-deps          # 装到仓库 tmp/build-deps（缓存 tmp/npm-cache）
NODE_PATH="$PWD/tmp/build-deps/node_modules" node scripts/run-tests.mjs    # 全集必须带 NODE_PATH
```

（`scripts/build-standalone.mjs` 顶层 `require('esbuild')`；`esbuild`/`react`/`react-dom`/`yaml` 是根
`package.json` 的 **devDependency**。attempt 工作树的 `node_modules` 指向主树的软链，主树通常没装它们。）

**两组真实计数（同一命令、同一 `TMPDIR=$PWD/tmp/run`、`DSH_HOME=$PWD/tmp/hm/dsh-home`，栈与缓存全在 `tmp/`）**

| 环境 | 全集（无参 `node scripts/run-tests.mjs`） | 排除 4 个红线文件后 |
| --- | --- | --- |
| **(i) 未补 esbuild** | `tests 3359 / pass 3347 / fail 12` = 6 例 esbuild 缺口 + 6 例红线 | `tests 3287 / pass 3281 / fail 6` = 6 例 esbuild 缺口 |
| **(ii) 已补 esbuild**（`NODE_PATH=tmp/build-deps/node_modules`） | `tests 3359 / pass 3353 / fail 6` = **恰为 6 例红线** | `tests 3287 / pass 3287 / fail 0 / exit 0` |

> 读法：(i) 与 (ii) 的 `fail` 差值恰为 **6**，就是那 6 例 esbuild 缺口 —— 补上依赖即转绿，与红线无关。
> (ii) 那一轮全集**恰好只有那 6 例红线**（3359−3353=6），不含任何抖动。
> 另有一次收口跑出现过 `g-374 F2：同一秒内多次归档` 的**时序抖动**（单跑 17/17 通过两次、本候选未改动该文件
> 与相关实现），不计入红线 —— 它**不稳定复现**，正说明与本改动无关。
> 红线因此**恒为 6 例**，与构建依赖是否补齐无关。上表两组计数均在同一候选 `c099f84` 上实跑取得
> （总数 3359 一致）；更早的守卫加入前代码曾得到 3356/3344/12 与 3284/3278/6，因总数差 3 例守卫
> 而不再罗列，避免与当前候选混淆。

**证据链（可复现）**

1. 同一集合、不同 `TMPDIR` 位置（基线代码 2526ba1，**本候选未改动这 4 个文件**）：

   | `TMPDIR` | 结果 |
   | --- | --- |
   | 仓库 `tmp/` 下 | `tests 72 / pass 66 / fail 6` |
   | 仓库外 | `tests 72 / pass 72 / exit 0` |

2. 失败归因（三类并存，同一根因家族）：

   | 用例 | 断言前提 | 在仓库 `tmp/` 下的实际 |
   | --- | --- | --- |
   | `g316` 非工作区、`g314` 非工作区、`g317` 判据7 | 沿 cwd 向上**找不到** `.dsh-graph` | `locateGraphRoot` 命中祖先链上的看板 |
   | `g317` 判据4 非 git 目录 | `git rev-parse --is-inside-work-tree` 为 **false** | 仓库本身是 Git 工作树，`tmp/` 在树内 ⇒ 恒为 true（git 的定义） |
   | `g637` ④ 未初始化工作区 | 同第 1 行 | 同上 |
   | `g314` 判据4 `["info"]` 非工作区退出码 | 同第 1 行 | 同上 |

3. 祖先链为何必然有看板：本 attempt 工作树位于主工作树 `.worktrees/` 之下，而**主工作树根有 `.dsh-graph`**，
   于是任何 `tmp/...` 路径的祖先链上都有看板。实测：`findGraphWorkspace(<worktree>/tmp/x)` 返回
   `<repo 根>`（主工作树）；把同样文件临时放进主工作树跑，`findGraphWorkspace(<主树>/tmp/x)` 返回的仍是
   `<主树根>`（主树 `tmp/` 的父目录就是仓库根，根上就有看板）。即**两棵树都没有「祖先链无看板」的 `tmp/`**。
   ——该实验只在工作区 `tmp/` 内做，实验后主工作树已用 `git checkout` 完全还原（`git status` 仅剩既有的
   `?? docs/training/`）。

**受影响文件清单与用例名**（共 6 例；5 例需要「祖先无看板」、1 例需要「非 git 目录」）：

| 文件 | 用例 |
| --- | --- |
| `g314-dsh-graph-cli.test.ts` | `判据 5（负向）：越界 / 不存在 / 非目录 / 空值…`、`判据 4：退出码分层…` |
| `g316-claim.test.ts` | `判据6：非工作区 ⇒ 非零退出 + 提示 --root…` |
| `g317-submit.test.ts` | `判据4：Git 统计口径…`（非 git 目录）、`判据7：非工作区 / 未初始化 / 只读看板…` |
| `g637-stdio-mcp-autostart.test.ts` | `④ 未初始化工作区照常启动且查询返回 E_NOT_INITIALIZED` |

**排除这 4 个文件后的全集**（同一环境、同一命令，只去掉上述文件，**且已补 esbuild**）：
`tests 3287 / pass 3287 / fail 0 / exit 0`
——即**其余全部用例在「所有产物都在仓库 `tmp/` 内」前提下全绿**，红的范围被完整限定在上表。
（同一命令**未补 esbuild** 时为 `tests 3287 / pass 3281 / fail 6`，差的正是上表所述 6 例构建依赖缺口；
两组都是 3287 例，可直接对照。）

注意：`g-374 F2：同一秒内多次归档…` 在全集中偶发失败一次，单跑 17/17 通过两次，属既有的时序抖动
（本候选未改动该文件与相关实现），不作为红线计入。

**同批次的其余用例仍然全部绿**：`g637` ②③⑤ 等使用真实看板的用例已经改到「仓库 `tmp/` 内 + 不要求祖先干净」
的沙箱（`makeRepoTmpSandbox`），只有真正需要「非工作区」语义的少数用例才用 `makeCleanSandbox`。

**对照实验（不满足本目标前置，仅用于证明断言有效性，不计入判据 5）**：

```bash
# 在仓库外的一个空目录里跑这 4 个文件（不改仓库、不改产品代码；仅为这组用例提供「祖先链干净」环境）
OUT=$(mktemp -d) && cd "$OUT"
TMPDIR="$OUT" DSH_HOME="$OUT/dsh-home" \
  node <repo>/scripts/run-tests.mjs \
    <repo>/core/tests/g314-dsh-graph-cli.test.ts <repo>/core/tests/g316-claim.test.ts \
    <repo>/core/tests/g317-submit.test.ts <repo>/core/tests/g637-stdio-mcp-autostart.test.ts
```

该命令在**仓库外**跑，因此**不满足本目标的判据 2 前置、不计入判据 5**。它唯一的用途是：证明这 6 例的
断言本身仍然有效，失败确由「祖先链有看板 / 在 git 工作树内」这一环境前提造成，而不是断言写坏了。

**~~因此本目标的判据 5 状态 = 未达成（环境红线）~~ —— 该结论已作废**（见本节 §7.2.0）。g-681 方案 B2 把沙箱
改到仓库外后，上表 6 例原样真跑真绿，判据 5 **已达成**；权威记录见
[test-redline-cleanup-plan.md §10](test-redline-cleanup-plan.md)。

## 8. g-645 候选的复验命令（跨树，可执行）

g-645 的集成候选在 `g-645-att-01` 工作树的 `39bb8b8`。**难点**：那棵树是旧代码，没有
`core/tests/_host-profiles.ts`，在它里面 `export DSH_GRAPH_HOST_PROFILE=…` 没有任何东西会读 ⇒ 预检不会发生。
因此用 **`scripts/host-verify.mjs`（本候选树提供）**：预检**永远在本树**做（唯一真源），通过后用 `--cwd`
把同一份显式栈环境交给目标树自己的 `scripts/run-tests.mjs` 执行（目标树必须已构建自己的 `dist/`）。

```bash
# 以下命令必须在**本 attempt 工作树根**（.worktrees/g-647-att-02）执行；
# --cwd 相对本树根解析，候选树是同级目录，故写 ../g-645-att-01。
node scripts/host-profile.mjs preflight 0.3.0-rc.4        # ① 前置：共享只读栈 profile 就绪
(cd ../g-645-att-01 && bash scripts/build.sh && node --check dist/lib/client.js)   # ② 候选树自建
for p in 0.3.0-rc.4 0.4.0-alpha.1 0.4.0-rc.1; do
  node scripts/host-profile.mjs prep --profile "$p" -- node scripts/host-verify.mjs --cwd ../g-645-att-01 --profile "$p" \
    --suite g474-child-reuse.test.ts --suite g505-keepalive.test.ts \
    --suite g506-care.test.ts --suite g506-care-bootstrap.test.ts --label "g-645@39bb8b8"
done
```

> 若在主仓库根（而不是本工作树）执行，则把两处 `../g-645-att-01` 换成 `.worktrees/g-645-att-01`；
> `--cwd` 一律相对**当前目录**解析，写错会得到 `exit 2 目标树不存在`。

输出固定含：`PREFLIGHT-PASS {profile,dsh,node,toolExecutor,source,dir}` → `START` → `PASS|FAIL exit=<code> ms=<n>`。
目标树未构建时**拒绝运行**（否则测的是别人的 `dist/`，结论不成立）。

**已实际执行（rc.5 profile，对 `g-645@39bb8b8`）**：

```
node scripts/host-verify.mjs --cwd ../g-645-att-01 --profile 0.2.2-rc.5 \
  --suite g474-child-reuse.test.ts --label "g-645@39bb8b8"
→ PREFLIGHT-PASS / START / ℹ tests 3 / pass 0 / fail 3 / FAIL exit=1
```

**如实记录**：`tests=3 / fail=3` 的根因是该候选树**旧版 `core/tests/_g610-real-host.ts`
没有把 `SystemPrompt` 纳入 `[Service.init]`**（`initServiceInstances([wd, reg, llm, loop, subagents])`），
在新宿主的装配语义下 `assemble()` 读 `this.admission.stateOf()` 抛错、子代理起不来 ⇒ `等待超时：child running`。
**这属于候选树自身的限制，不是 `host-verify.mjs` 的缺陷**；命令本身可执行、计数真实。
g-645 是否可交付由主管在 review 关口裁决，本文不做结论。

## 9. 已知能力缺口（如实记录，不是 skip）

`0.2.3-alpha.2` / `0.2.3-alpha.3` 把浏览器 owner 认证拆到独立插件 `dsh-host-authentication-token`：
该插件在 `apply()` 内自建 `BrowserAuth`，**不导出实例**，公开面只剩注册表上的「验证器」
（`connection.authentication` 里只有 `{ authenticate }`），`connection` 句柄也只剩 transport 面
（不再有 rc.5 的 `authenticatedUrl` / `authorizeIndex`）。

因此「用宿主自己签发的 owner cookie 打真实 HTTP」的用例（`g507-http-auth-real-host` 的 B2/B3 等）在 alpha.2+
上**没有公开 mint 面**可走：测试端既不能自造签名器（那会冒充真实鉴权），也不允许把用例改成 skip。
`core/tests/_host-profiles.ts` 的 `ownerAuthSurface()` 对这类 profile 显式 fail-closed，并点名缺口。
补齐它需要宿主提供公开 mint 面（或另立一个可核验接缝），属**范围外**决定，需主管/负责人裁决。

凭 `connection.admit()` 的 401/403/503 负向用例不受影响（不需要 mint 面），在声明区间的三个 profile 上都可运行。

### 9.0a g-755：owner-mint 用例的专题归位（当前声明区间三个 profile 均无公开 mint 面）

`HOST_PROFILES` 现为 `0.3.0-rc.4`（参考栈）、`0.4.0-alpha.1` 与 `0.4.0-rc.1`，三者都是 alpha.2+ 形态、**没有公开 mint 面**
（`ownerAuthSurface()` 判 `HostProfileError`）。g-647 时代「`0.2.2-rc.5` 连接句柄自带 mint 面」的共享栈在
本机 `tmp/host-stack/0.2.2-rc.5/` 仍可能存在（0.2.x 线已放弃、不在 `HOST_PROFILES`，`prep --profile` 不接受它），
只能按 `docs/test-tiers.md` §3 专题说明手动运行。

按负责人要求「当前宿主该有的认证测试没有被搬走假绿」：g-755 **只按用例粒度**把依赖 owner mint 面的
用例从 8 个原文件拆到同名的 `*-owner-mint.test.ts`（断言原样不改、不 skip、不 mock 顶替），登记为
`focused/owner-mint` 专题（8 个文件）；原文件里的非 mint 用例继续留在原地与日常层（shakedown/integration）。
拆出的 24 例：`g507` B2–B6（5）、`g610` rev-02/rev-03 HTTP（2）、`g612-att011` F（1）、
`g612-goal-budget-http`（1）、`g612-goal-budget-ui` 真实渲染/HTTP（1）、`g667-plugin-archive-http`（4）、
`g667-plugin-revoke-http`（7）、`requests-g661-real-host` BLOCKER#1 HTTP GET（3）。在参考栈上这 24 例以
`HostProfileError` 如实判红；在含 mint 面的 0.2.2-rc.5 共享栈上应全绿（本机该栈是否仍可用需现场复核）。

### 9.0b g-756：真实宿主鉴权公共夹具（webserver/entry-url 公开入口）

`0.3.0-rc.4` / `0.4.0-alpha.1` / `0.4.0-rc.1` 的 `connection` 句柄只有 transport 面（无 `authenticatedUrl` /
`authorizeIndex`），`dsh-host-authentication-token` 的 `BrowserAuth` 不导出。g-756 确认**不读任何私有字段
即可拿到宿主签发的 owner Cookie**，走的是宿主自己公开的登录入口：

1. 在同一个 root ctx 上真实 `apply` 认证插件（公开 `apply/inject/Config`；它 inject `connection`）；
2. `webserver/entry-url` 事件（Cordis 以 `webServer` 为事件主体：`ctx.emit(webServer, 'webserver/entry-url',
   baseUrl, entries)`）→ 认证插件同步 push `{ label: 'dsh web', url: 带进程 launch token 的登录 URL, open: true }`
   （见 `@deepseek-ai/dsh-host-authentication-token` README 与 `dsh-web-app` 的 `announceReady`）；
3. 对该 URL 发**真实 HTTP GET** ⇒ 宿主回 `303` + `Set-Cookie: dsh-auth-*`（宿主自己的 token 交换与签名）；
4. 用该 Cookie 访问 `/api/dsh-graph` ⇒ 真实 admit（200）；匿名/篡改/过期/跨 authority ⇒ 401/403。

夹具复用入口（**唯一**，`core/tests/_host-auth.ts`）：

| 导出 | 用途 |
| --- | --- |
| `applyHostAuthToken(root, stackDir)` | 按公开 `apply` 装载认证插件（栈目录来自 `loadHostStack().dir`） |
| `collectEntryUrl(root, webServer)` | 同步 emit `webserver/entry-url` 并取回带 token 的登录 URL；无条目抛 `HostAuthEntryUnavailableError`（可读、非 skip） |
| `loginOwner(root, webServer)` | 真实 HTTP GET 完成 token 交换，返回 `{ cookie, loginUrl, authority, origin }` |
| `tamperSignature / expirePayload / renameCookie` | 仅用于负向样本（在**已签发** Cookie 上做篡改，证明宿主拒绝） |
| `hostRequest(origin, method, path, headers)` | 真实 socket 请求（真实 Host 头） |

三个 profile 的适配差异：公开登录面**同形**——`0.3.0-rc.4`、`0.4.0-alpha.1` 与 `0.4.0-rc.1` 都提供
`dsh-host-authentication-token`（`apply/inject/Config`）与 `webserver/entry-url` 监听；夹具只依赖这两处
公开面，不含版本分支、不读 `BrowserAuth`、不自造签名器、不读生产凭据。宿主子代理运行时的可续轮
能力字段有版本差异（0.3 线读 `prepareContinuable()` 方法，0.4 线读 `continuable: true` 布尔位），
但两线的 `continuable: true` provider 都只走 `manager.startLocal`；因此 `g610-owner-mint-real-host.test.ts`
rev-02 的确定性屏障（在 `manager.startLocal` 上 hold，释放前 spawn 不返回）对三个 profile 同形适用，
不再依赖 `prepareContinuable` 或时序等待。

夹具自证套件 `core/tests/g756-host-auth-fixture.test.ts`（6 例，登记 `full`）：① 公开入口 → 真实 303 +
Cookie → 业务 200；② 匿名 401、篡改/过期/陌生名/无效 Cookie 401；③ 跨 authority（Host 替换 / 跨源
Origin / `sec-fetch-site: cross-site`）401/403 + 同 authority 对照 200；④ 清理生命周期（关闭后原端口不再
接受连接、私有根不存在、server 不 listening）；⑤ 无公开入口时抛 `HostAuthEntryUnavailableError`（不是
skip）；⑥ 单一受保护入口不回归。

真实验证记录（本机共享只读栈，`node scripts/host-profile.mjs prep --profile <p> -- node scripts/run-tests.mjs …`）：

| 范围 | 0.3.0-rc.4（参考栈） | 0.4.0-alpha.1 | 0.4.0-rc.1（g-766） |
| --- | --- | --- | --- |
| 夹具自证 `g756-host-auth-fixture.test.ts` | 6/6 pass | 6/6 pass | 6/6 pass |
| 8 个 `*-owner-mint.test.ts`（24 例） | 24/24 pass | 24/24 pass（见下注） | pass（`focused/auth-surface` 整组 60/60） |
| `g610-owner-mint-real-host.test.ts` rev-02 连续重跑（att-002 修复后） | 确定通过 | 确定通过 | pass（同组实跑） |
| `g507-http-auth-real-host.test.ts`（3 例非 mint） | 3/3 pass | — | pass（78 例真实宿主批次） |
| `g610-single-active-real-host.test.ts`（15 例非 mint） | 15/15 pass | — | pass（78 例真实宿主批次） |

注：g-756 att-002 修复前，`g610-owner-mint-real-host.test.ts` 的 rev-02 在 **0.3.0-rc.4 与
0.4.0-alpha.1 都会间歇失败**（在途 abandon 断言与 `dispatch_in_flight` 窗口被提前结算的时序竞态，
原因为 `holdPrepare` 只挂在 `prepareContinuable` 上——0.3 无调用方、0.4 的 `continuable: true`
provider 也不走它）。修复后该例在两个 profile 上由 `manager.startLocal` 确定性屏障卡住在途窗口，
连续重跑通过；其余 7 个文件各 profile 稳定全绿（0.4.0-rc.1 在 g-766 复核）。

已迁移：g-755 拆出的 8 个 `*-owner-mint.test.ts`（24 例）改用上述夹具（g507 5 + g610 2 + g612 1+1+1 +
g667 4+7 + requests-g661 3），移除 `ownerAuthSurface()` 的 `HostProfileError` fail-closed 依赖；分层从
`focused/owner-mint`（专题已撤）**迁回 `integration`**（`full` 通过 include 覆盖），并登记进
`focused/auth-surface`。`g756-host-auth-fixture.test.ts` 归 `full`。原 44 个非 mint 日常用例未动。

已知未验证项：Windows 原生宿主未验证；0.2.x 线（非声明区间）不再验证。

### 9.0 隔离实例子代理 TMPDIR 的已知宿主限制（g-743）

宿主 0.2.3-alpha.3 的 bwrap `workspace-write` profile 以 `--tmpfs /tmp` 覆盖 `/tmp`（单次调用内的
临时挂载）⇒ 启动器设在 expRoot 上的 `TMPDIR=<expRoot>/tmp` 在每个被沙箱包装的命令里不可见：第一次
`mkdir` 成功、下一条独立命令 ENOENT，Node `mkdtemp` 同样 ENOENT。dsh-graph 在可控范围内用宿主公开
API `ctx.sandboxPolicy.registerWritableRoot(session, dir)` 为**每个会话**登记其 workspace 所属隔离
实例的 TMPDIR（会话级、全或无、不符合隔离形态一律拒绝、不回落）。预期路径、跨调用语义与已知宿主限制
见 [`docs/isolated-ab-instance.md` §8](isolated-ab-instance.md#8-子代理-tmpdir-的跨调用语义与已知宿主限制g-743)；
自动化守卫在 `core/tests/g743-instance-tmpdir.test.ts`。

### 9.1 三 profile 实测结果（真实命令 + 真实计数）

三套证据各自独立统计，**不合并成「更大的一个绿」**：

**A. 矩阵默认集合**（`focused/hostProfiles` 的 5 个文件 = g474/g505/g506/g506-bootstrap/g650）：

```bash
node scripts/host-profile.mjs prep -- node scripts/host-matrix.mjs   # 三个 profile 各跑一次（共享只读栈 + 私有运行态）
```

| profile | 结果 | 命令 |
| --- | --- | --- |
| `0.3.0-rc.4` | tests 113 / pass 113 / fail 0 / skipped 0 / exit 0 | `node scripts/host-matrix.mjs` |
| `0.4.0-alpha.1` | tests 113 / pass 113 / fail 0 / skipped 0 / exit 0 | 同上 |
| `0.4.0-rc.1` | tests 113 / pass 113 / fail 0 / skipped 0 / exit 0 | 同上 |

g-766 实测（2026-12-27，prep 隔离运行）：`[host-matrix] summary profiles=3 failed=0`。
矩阵在 prep 下运行时先剥掉 prep 导出的显式栈变量，再按 profile 解析各自共享只读栈（否则每个 profile 都会落到参考栈）。

**B. g-766：0.4.0-rc.1 的其他真实宿主路径**

```bash
node scripts/host-profile.mjs prep --profile 0.4.0-rc.1 -- node scripts/test-tier.mjs focused/auth-surface
node scripts/host-profile.mjs prep --profile 0.4.0-rc.1 -- node scripts/test-tier.mjs integration
```

| 范围 | 结果 |
| --- | --- |
| `focused/auth-surface`（14 文件） | tests 60 / pass 60 / fail 0 / exit 0 |
| 真实宿主批次（g507/g610 鉴权与单活、g756 鉴权夹具、g613、g628-reuse-cwd、g696、g702、g723、g739 等 11 文件） | tests 78 / pass 78 / fail 0 / exit 0 |
| `integration`（353 文件，含真实宿主/构建链/UI/CLI） | tests 4437 / pass 4437 / fail 0 / exit 0 |

真实安装/启动复核（独立 DSH_HOME，未用 `allow-version`）：`dsh plugin --profile web add link:<候选 dist>` 成功；
`dsh web --dump-config` 命中 `dsh-graph` 真实 bundle 条目且无 skipped bundle；启动后经登录 URL 完成真实
token 交换（303）→ 首页 200（含 `dsh-graph/client.js`）→ `/api/dsh-graph?workspace=…`、`care/status`、`decisions` 均 200；匿名请求 401。
该轮发现并修复的宿主差异：`0.4.0-rc.1` 移除了 `AgentLoop.create()`，测试夹具统一改走 `AgentRegistry.create`
（旧线同形），普通 fork 改走 `session.readonlyView().fork()` + `ctx.agents.createFromData`（能力探测，三线通过）。

> 口径提醒：以上是**专题/受影响的真实宿主面**证据；三个 profile 的全集绿仍需各自跑 `full`，单参考栈全集见 §7。
