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

**不再有「npm 全局自动发现」**：g-647 删除了 helper 里的 `npm root -g` 回落与 `tmp/g507-host-stack` 隐式安装。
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

### 观测模板专题 `focused/hostProfiles`

`core/tests/tier-manifest.json` 的 `focused.hostProfiles` 是「矩阵默认跑哪些文件」的登记表。它是**观测模板**：
用作矩阵默认集合，并作为「真实宿主目录/会话维护」的目标文件（不是把全部真实宿主套件都塞进矩阵）。
矩阵也接受显式 `--suite`，不受该模板限制。

## 7. 单参考栈 full（与矩阵正交）

文档指定的**参考栈**是 `0.2.2-rc.5`。候选收口只在它上面跑一次无参全集：

```bash
export DSH_GRAPH_HOST_PROFILE=0.2.2-rc.5
export DSH_GRAPH_HOST_STACK_DIR="$PWD/tmp/host-profiles/0.2.2-rc.5/node_modules/@deepseek-ai"
export DSH_HOME="$PWD/tmp/hm/dsh-home" TMPDIR="$PWD/tmp/hm/tmpdir"
# 平台/组合声明探针只判定这份固定栈（否则会枚举本机全局安装，结论不可复现）
export DSH_GATE_DISCOVERY=explicit
export DSH_GATE_DSH_ROOT="$DSH_GRAPH_HOST_STACK_DIR"
node scripts/run-tests.mjs
```

**口径**：三宿主矩阵绿 ⇒「真实宿主专题在三 profile 绿」，**不等于**「三宿主全集绿」；
单参考栈 full 绿 ⇒「参考栈全集绿」，**不等于**「声明区间所有版本全集绿」。两者不得互相冒充。

## 8. g-645 候选的复验命令

g-645 的集成候选在 `g-645-att-01` 工作树的 `39bb8b8`（插件功能代码）。复验要**先在候选树构建**，再用
本目标的 profile 环境跑真实宿主专题：

```bash
# ① 候选树构建（worktree 内；node_modules 若是主树软链，禁止任何 pnpm —— 见 AGENTS.md §1）
cd .worktrees/g-645-att-01
git checkout 39bb8b8
bash scripts/build.sh && node --check dist/lib/client.js

# ② integration：三 profile 真实宿主专题（栈来自本仓库 tmp/host-profiles/）
#    注意：候选树里的脚本是 39bb8b8 的版本；矩阵脚本需从本目标候选树调用，或用第 ① 步的构建产物跑显式文件集
cd /path/to/g-647-candidate          # 本目标候选树（含 scripts/host-matrix.mjs）
node scripts/host-matrix.mjs --suite g474-child-reuse.test.ts \
  --suite g505-keepalive.test.ts --suite g506-care.test.ts --suite g506-care-bootstrap.test.ts

# ③ full：单参考栈（在**候选树**里跑，保证测的是候选的 dist/）
cd .worktrees/g-645-att-01
export DSH_GRAPH_HOST_PROFILE=0.2.2-rc.5
export DSH_GRAPH_HOST_STACK_DIR="<repo>/tmp/host-profiles/0.2.2-rc.5/node_modules/@deepseek-ai"
export DSH_HOME="<repo>/tmp/hm/dsh-home" TMPDIR="<repo>/tmp/hm/tmpdir"
export DSH_GATE_DISCOVERY=explicit DSH_GATE_DSH_ROOT="$DSH_GRAPH_HOST_STACK_DIR"
NODE_PATH="<repo>/tmp/g647-deps/node_modules" node scripts/run-tests.mjs
```

`NODE_PATH` 是可选的「只供构建链测试」的私有依赖目录（`esbuild`/`react`/`react-dom`/`yaml`）：
worktree 的 `node_modules` 是主树软链、主树没有这些 devDependency 时，构建链测试（`g348`/`g353` 等）
需要它才能跑起真实构建；包只装在仓库 `tmp/g647-deps/`，不写主树。

环境要求：三个 profile 已按第 3 节安装并 `preflight` 通过；`DSH_HOME`/`TMPDIR` 均在仓库 `tmp/` 内；
Node 版本随 profile 记录在预检报告的 `node` 字段中（不同 profile 的宿主对 Node 可能有各自要求，
预检只报告实际值，不替你换 Node）。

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

### 9.1 三 profile 实测结果（本目标 commit 上的真实运行）

| 套件集合 | `0.2.2-rc.5` | `0.2.3-alpha.2` | `0.2.3-alpha.3` |
| --- | --- | --- | --- |
| g474 / g505 / g506 / g506-bootstrap | 93/93 PASS | 93/93 PASS | 93/93 PASS |
| 上述 + g507 / g610 / g612-pause / g612-real-host / g613 / g618 / g628-cold | 128/128 PASS | 129/136（7 例 = 认证面缺口） | 129/136（7 例 = 认证面缺口） |

那 7 例全部是「需要宿主签发 owner cookie」的用例（`g507` B2–B6 与 `g610` rev-02/rev-03 的 owner HTTP 路径），
在 alpha.2+ 上以 `HostProfileError` 判红并点名缺口 —— 这是**如实失败**，不是跳过，也不是用 mock 顶替。
