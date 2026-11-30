# 真实宿主测试环境（g-647）

本文是**真实宿主测试**（`makeRealHost` / `loadHostStack` / 真实 HTTP 链路）的唯一环境说明。
它回答三个问题：**在哪个宿主上跑**、**怎么准备**、**失配时怎么快速判红**。

## 1. 三个明确 profile（不是「本机当前全局」）

插件声明支持 `>=0.2.2-rc.5 <0.2.4-0`（真源：`dsh-graph-host/package.json` 的 `engines.dsh`）。声明区间内
需要真实宿主覆盖的是三个 profile，写在 `core/tests/_host-profiles.ts` 的 `HOST_PROFILES`（唯一真源）：

| profile | 说明 | 工具执行能力包 |
| --- | --- | --- |
| `0.2.2-rc.5` | **参考栈**（默认）。单参考栈 full 与无参权威入口都用它 | `dsh-tool-executor-native`（`setExecutor`） |
| `0.2.3-alpha.2` | 当前开发机全局宿主同版本线；认证拆到独立插件 | `dsh-tool-executor-native`（`setExecutor`） |
| `0.2.3-alpha.3` | 工具注册表模型的第一个宿主 | `dsh-tool-registry-native`（`setRoot`） |

**不再有「npm 全局自动发现」**：g-647 删除了 `core/tests/_host-stack.ts` 里的 `npm root -g` 回落，以及
「测试进程内自行安装私有栈」的行为（旧实现会 npm install 到 `tmp/g507-host-stack/`）。安装现在只能显式发生：
`node scripts/host-profile.mjs install <profile>`，产物在 `tmp/host-profiles/<profile>/`。
（旧路径 `tmp/g507-host-stack/` 若在你机器上仍存在，只是历史目录，**没有任何代码再读它**，可随时删除。）
旧行为会让「跑的是哪个宿主」取决于当前机器装了什么，且无法在报告里写清版本 —— 这正是 g-645 回归
单次耗时约两小时的来源（隐性混合栈、跑到中途才炸）。

## 2. 栈解析（只有两个来源）

1. **显式栈**：`DSH_GRAPH_HOST_STACK_DIR`（兼容旧名 `G505_HOST_STACK_DIR` / `G507_HOST_STACK_DIR`，按此优先级），
   必须指向某份栈的 `node_modules/@deepseek-ai` 目录；
2. **文档固定默认栈**：`tmp/host-profiles/<profile>/node_modules/@deepseek-ai`（profile 由
   `DSH_GRAPH_HOST_PROFILE` 指定，缺省 = 参考栈 `0.2.2-rc.5`）。

两者都没有 ⇒ 立即报错并给出**精确安装命令**，不会静默回落。

## 3. 准备：安装与预检

安装、npm 缓存、`DSH_HOME`、测试 workspace **全部限制在仓库 `tmp/` 内**，不写主 profile、不碰共享
`node_modules`、不跑 pnpm：

```bash
node scripts/host-profile.mjs list                # 三个 profile 是否就绪（只读）
node scripts/host-profile.mjs install 0.2.2-rc.5  # 私有安装到 tmp/host-profiles/<profile>/
node scripts/host-profile.mjs install --all       # 三个 profile 全装（串行）
node scripts/host-profile.mjs preflight <profile> # 运行前预检；失配立即列出缺什么/哪处不一致
node scripts/host-profile.mjs report <profile>    # 一行 JSON（profile / dsh / node / 工具执行能力 / 栈目录）
```

安装细节（`scripts/host-profile.mjs`）：

- 用 `npm install --no-save --force --ignore-scripts --prefix tmp/host-profiles/<profile> @deepseek-ai/dsh@<profile>`；
- `--force` 只用于绕开「严格 peer 把预发布 cordis 判出区间」的 ERESOLVE（g-642 已记录该安装期现象）；
- `--ignore-scripts` 保证只解包、不执行任何宿主构建脚本；
- npm 缓存/日志固定在 `tmp/npm-cache`、`tmp/npm-logs`（不污染全局 npm cache）。

## 4. 固定组合根（平台/组合声明探针的可复现性）

`scripts/win-smoke-test.mjs`（平台门禁 T1–T5 与 `--static-only`）会枚举本机所有 DSH 安装，并把它们的
`cordis.patch.yml` 组成「组合声明」。在固定栈语义下这必须可复现 —— 否则探针判定的是「本机当前装了什么」。

为此新增**显式发现模式**（缺省行为逐字不变）：

```bash
DSH_GATE_DISCOVERY=explicit \
DSH_GATE_DSH_ROOT="$PWD/tmp/host-profiles/<profile>/node_modules/@deepseek-ai" \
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
node scripts/host-matrix.mjs --profile 0.2.3-alpha.3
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

合计 93 例，三 profile 各跑一次（见 §9.1-A）。g474 的真实宿主用例就注册在这个集合里 —— 它是
`makeRealHost` 直构真实宿主的，不是纯单测。

其余真实宿主文件**不进默认集合**，归类口径写在 `focused.hostProfiles.extraSuites`（机器可读）：
`g507`（认证面缺口）、`g610`（owner HTTP 路径依赖认证面）、`g612-pause`/`g618`/`g628-cold`（真实等待、慢）。
它们通过 `--suite` 显式加入（见 §9.1-B），矩阵不接受隐式「把什么都塞进来」。

## 7. 单参考栈 full（与矩阵正交）

文档指定的**参考栈**是 `0.2.2-rc.5`。候选收口只在它上面跑一次无参全集：

```bash
export DSH_GRAPH_HOST_PROFILE=0.2.2-rc.5
export DSH_GRAPH_HOST_STACK_DIR="$PWD/tmp/host-profiles/0.2.2-rc.5/node_modules/@deepseek-ai"
export DSH_HOME="$PWD/tmp/hm/dsh-home"
# ① TMPDIR 必须在**仓库之外**（见 §7.1；这是「非工作区」用例组的前置条件）
export TMPDIR=/tmp/g647-tmp
# ② 平台/组合声明探针只判定这份固定栈（否则会枚举本机全局安装，结论不可复现）
export DSH_GATE_DISCOVERY=explicit
export DSH_GATE_DSH_ROOT="$DSH_GRAPH_HOST_STACK_DIR"
node scripts/run-tests.mjs
```

实测（本目标返工候选）：`tests 3354 / pass 3354 / fail 0 / cancelled 0 / skipped 0 / todo 0 / exit 0`。

**口径**：三宿主矩阵绿 ⇒「真实宿主专题在三 profile 绿」，**不等于**「三宿主全集绿」；
单参考栈 full 绿 ⇒「参考栈全集绿」，**不等于**「声明区间所有版本全集绿」。两者不得互相冒充。

### 7.1 TMPDIR 双前置（判据 4 × 判据 5 的冲突，已按 (a) 实现）

仓库里有两组用例对 `TMPDIR` 的要求**相反**，把它写成一个全局默认值必然让其中一组无缘无故变红：

| 用例组 | 对 TMPDIR 的要求 | 原因 |
| --- | --- | --- |
| 「非工作区 / 非 git 目录」组（`g314`/`g316`/`g317`/`g637`） | **必须在仓库之外** | 它们要求在沙箱祖先链上找不到 `.dsh-graph`；本仓库工作树里就有，TMPDIR 落在树内时向上查找必然命中（`collectGitChanges` 会返回本树状态、`locateGraphRoot` 会命中本树看板） |
| 交付物落盘纪律 | 倾向仓库 `tmp/` 内 | 隔离产物不出仓库 |

实测对照（同一集合、同一次修改）：`TMPDIR` 指仓库外 ⇒ **72/72 绿**；`TMPDIR` 指仓库内 ⇒ **66/72**（同样的 6 例）。
即这 6 例与产品行为无关，纯粹是前置条件不同。

**实现**：两个入口都在运行前**显式自检**这一前置，而不是把某一方的要求写死：

- `scripts/host-matrix.mjs`：默认要求 `TMPDIR` 解析到仓库**之外**，不满足就 `TMPDIR-PRECONDITION-FAIL` 并说明原因
  （不静默换目录、不靠用例自己猜）；给需要相反前置的调用方保留 `--tmpdir inside`，此时那组用例如实失败并可见。
- 参考栈 full（§7）：同样把 `TMPDIR` 指向仓库外，并在文档里写明它为什么必须是仓库外。

于是「矩阵专题绿」与「参考栈全集绿」可以**同时成立**：前者不依赖 TMPDIR 位置（真实宿主用例不用系统临时目录语义），
后者在正确前置下 3354/3354。两者仍是**不同的证据**，不能用前者冒充后者。

## 8. g-645 候选的复验命令（跨树，可执行）

g-645 的集成候选在 `g-645-att-01` 工作树的 `39bb8b8`。**难点**：那棵树是旧代码，没有
`core/tests/_host-profiles.ts`，在它里面 `export DSH_GRAPH_HOST_PROFILE=…` 没有任何东西会读 ⇒ 预检不会发生，
跑出的结果无法归因到某个 profile。

因此用 **`scripts/host-verify.mjs`（本候选树提供）**：预检**永远在本树**做（唯一真源），通过后用
`--cwd` 把同一份显式栈环境交给目标树自己的 `scripts/run-tests.mjs` 执行，目标树必须已构建自己的 `dist/`。

```bash
# ① 前置：本树已装好三个 profile
node scripts/host-profile.mjs preflight 0.2.2-rc.5

# ② 候选树必须用自己的构建（不要替它构建；node_modules 若是主树软链则禁止任何 pnpm）
cd .worktrees/g-645-att-01 && bash scripts/build.sh && node --check dist/lib/client.js && cd -

# ③ integration：三 profile 跑候选树的真实宿主专题（预检在本树，执行在候选树）
export TMPDIR=/tmp/g647-tmp && mkdir -p "$TMPDIR"
for p in 0.2.2-rc.5 0.2.3-alpha.2 0.2.3-alpha.3; do
  node scripts/host-verify.mjs --cwd .worktrees/g-645-att-01 --profile "$p" \
    --suite g474-child-reuse.test.ts --suite g505-keepalive.test.ts \
    --suite g506-care.test.ts --suite g506-care-bootstrap.test.ts \
    --label "g-645@39bb8b8"
done

# ④ full：单参考栈，在**候选树**里跑（保证测的是候选自己的 dist/）
cd .worktrees/g-645-att-01
DSH_GRAPH_HOST_PROFILE=0.2.2-rc.5 \
DSH_GRAPH_HOST_STACK_DIR="<你的仓库根>/tmp/host-profiles/0.2.2-rc.5/node_modules/@deepseek-ai" \
DSH_HOME=/tmp/g647-dsh-home TMPDIR=/tmp/g647-tmp \
DSH_GATE_DISCOVERY=explicit DSH_GATE_DSH_ROOT="$DSH_GRAPH_HOST_STACK_DIR" \
node scripts/run-tests.mjs
```

`host-verify.mjs` 的输出固定包含：`PREFLIGHT-PASS {profile,dsh,node,toolExecutor,source,dir}` →
`target=<候选树> profile=<p> suites=<n> START` → `target=… PASS|FAIL exit=<code> ms=<n> label=…`。
目标树未构建时它**拒绝运行**（否则测的是别人的 `dist/`，结论不成立）。

**已验证可执行**（本候选对 g-645 `39bb8b8` 实跑）：

```
node scripts/host-verify.mjs --cwd .worktrees/g-645-att-01 --profile 0.2.2-rc.5 \
  --suite g474-child-reuse.test.ts --label "g-645@39bb8b8"
→ PREFLIGHT-PASS {...} / START / ℹ tests 3 / pass 0 / fail 3 / FAIL exit=1 ms=61625
```

失败原因是候选树的 `_g610-real-host.ts` 仍是旧版（没有 g-647 的 `SystemPrompt` 入列 `[Service.init]` 修复），
alpha.2+ 语义下 `assemble()` 读 `this.admission.stateOf()` 抛错、子代理起不来 ⇒ `等待超时：child running`。
**这只证明命令可执行、计数真实**；g-645 候选自身是否可交付由主管在 review 关口裁决，本文不做结论。

## 9. 已知能力缺口（如实记录，不是 skip）

`0.2.3-alpha.2` / `0.2.3-alpha.3` 把浏览器 owner 认证拆到独立插件 `dsh-host-authentication-token`：
该插件在 `apply()` 内自建 `BrowserAuth`，**不导出实例**，公开面只剩注册表上的「验证器」
（`connection.authentication` 里只有 `{ authenticate }`），`connection` 句柄也只剩 transport 面
（不再有 rc.5 的 `authenticatedUrl` / `authorizeIndex`）。

因此「用宿主自己签发的 owner cookie 打真实 HTTP」的用例（`g507-http-auth-real-host` 的 B2/B3 等）在 alpha.2+
上**没有公开 mint 面**可走：测试端既不能自造签名器（那会冒充真实鉴权），也不允许把用例改成 skip。
`core/tests/_host-profiles.ts` 的 `ownerAuthSurface()` 对这类 profile 显式 fail-closed，并点名缺口。
补齐它需要宿主提供公开 mint 面（或另立一个可核验接缝），属**范围外**决定，需主管/负责人裁决。

凭 `connection.admit()` 的 401/403/503 负向用例不受影响（不需要 mint 面），在三 profile 上都可运行。

### 9.1 三 profile 实测结果（真实命令 + 真实计数）

两套集合各自独立统计，**不合并成「更大的一个绿」**：

**A. 矩阵默认集合**（`focused/hostProfiles` 的 4 个文件 = g474/g505/g506/g506-bootstrap）：

```bash
mkdir -p /tmp/g647-tmp && export TMPDIR=/tmp/g647-tmp     # 见 §7 的 TMPDIR 前置
node scripts/host-matrix.mjs                              # 三个 profile 各跑一次
```

| profile | 结果 | 命令 |
| --- | --- | --- |
| `0.2.2-rc.5` | tests 93 / pass 93 / fail 0 / skipped 0 / exit 0 | `node scripts/host-matrix.mjs` |
| `0.2.3-alpha.2` | tests 93 / pass 93 / fail 0 / skipped 0 / exit 0 | 同上 |
| `0.2.3-alpha.3` | tests 93 / pass 93 / fail 0 / skipped 0 / exit 0 | 同上 |

**B. 追加真实宿主集合**（`--suite` 显式指定，共 7 个文件 43 例）：

```bash
export DSH_GRAPH_HOST_PROFILE=<profile>
export DSH_GRAPH_HOST_STACK_DIR="$PWD/tmp/host-profiles/<profile>/node_modules/@deepseek-ai"
export DSH_HOME="$PWD/tmp/hm/dsh-home" TMPDIR=/tmp/g647-tmp
node scripts/run-tests.mjs \
  core/tests/g507-http-auth-real-host.test.ts core/tests/g610-single-active-real-host.test.ts \
  core/tests/g612-pause-budget-realhost.test.ts core/tests/g612-real-host-budget.test.ts \
  core/tests/g613-reuse-idle-child-real-host.test.ts core/tests/g618-care-wake-compact.test.ts \
  core/tests/g628-real-cold-child.test.ts
```

| profile | 结果 | 说明 |
| --- | --- | --- |
| `0.2.2-rc.5` | tests 43 / pass 43 / fail 0 / exit 0 | 全绿 |
| `0.2.3-alpha.2` | tests 43 / pass 36 / **fail 7** / exit 1 | 7 例 = §9 的认证面缺口 |
| `0.2.3-alpha.3` | tests 43 / pass 36 / **fail 7** / exit 1 | 同上 |

那 7 例是 `g507` B2–B6 与 `g610` rev-02/rev-03 的 owner HTTP 路径（都需要宿主签发 owner cookie），
在 alpha.2+ 上以 `HostProfileError` 判红并点名缺口 —— 这是**如实失败**，不是跳过，也不是用 mock 顶替。
因为它们只覆盖「owner cookie 签发」这一能力面，**不进默认矩阵集合**（见 `focused/hostProfiles.extraSuites`）。

> 口径提醒：A 的 93/93 × 3 与 B 的 43/43 是**专题**级证据，都不是「三宿主全集绿」；单参考栈全集见 §7。
