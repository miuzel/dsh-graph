# 隔离 DSH Web profile 实例启动器（g-742）

常用入口：`scripts/isolated-dsh-instance.mjs`。定位（负责人 2026-12-23 明确）是**独立 Web profile 的实例启动器**：
从现有宿主复制一份 credential 到隔离的独立 profile（受支持方式）、把待测试插件（tgz 或 npm 版本）安装到这个
独立 profile、启动私有端口的 `dsh web` 实例并报告就绪 URL；会话由人在浏览器里直接操作这个 profile。
脚本内**不**自动驱动会话、**不**要求 API key、**不**跑 smoke；也**不**在真实 dsh-graph 仓库或其 worktree 内做 A/B 实验。

`scripts/dsh-test-web.sh` 与 `scripts/host-profile.mjs` 的既有行为/退出码不变；本脚本只复用它们的判定口径
（端口/前导零/保留端口、`--dry-run` 只读预检作为辅助信号；宿主栈布局复用 `hostStack` / `host-profile.mjs`）。
正式交付脚本**不提供任何绕过隔离准入的环境开关**；默认拒绝口径始终成立。

## 1. 配置（唯一入口，JSON 或 KEY=VALUE 行）

```json
{
  "expRoot": "/abs/outside/expA",
  "workspace": "/abs/outside/mock-repo-a",
  "hostVersion": "0.3.0-rc.4",
  "hostStack": "/abs/dsh-stack-dir",
  "port": 46210,
  "plugin": { "kind": "tgz", "path": "/abs/dsh-graph-1.7.0-alpha.tgz" },
  "pluginVersion": "1.7.0-alpha"
}
```

- `expRoot`：实验根；私有 `DSH_HOME`、`TMPDIR`、`XDG_*`、npm/pnpm 缓存、`runtime/`、`logs/`、`summaries/`、
  `instance.json` 全部落在其内，**不**回落到仓库 `tmp/`。隔离准入拒绝 `expRoot` 位于正式仓库/worktree 内，
  故实验根放在**仓库外独立目录**（例如 `/tmp/dsh-exp-a` 或 `/home/<user>/dsh-exp-a`）。
  `/tmp` 本身允许：它只是仓库外的普通目录，会随开机清理，日志由用户自行保留。
- `plugin` 二选一：`{kind:"tgz",path}`（校验 sha256 与版本）或 `{kind:"version", version}`。
- `plugin.kind=version` 需给出 `plugin.version`（或 `pluginVersion`），脚本在**私有** `DSH_HOME` 的 profile 里真实执行
  `dsh plugin --profile web add dsh-graph@<version>` 从 npm 安装；不读/不改全局或生产 profile。
  版本在 npm registry 不存在时安装会失败（如未发布的 `1.7.0-alpha`；本地 alpha 用 `kind:"tgz"` 传 tgz）。
- `hostStack` 可选：指向已安装的宿主栈（含 `node_modules/.bin/dsh`）；必须在 `expRoot` 之外且不在正式仓库/worktree 内（共享只读栈在正式仓库里时复制到独立目录再传）。复制时保留软链（如 `.bin/dsh -> ../@deepseek-ai/dsh/lib/bin.js`）：
  `cp -a` 会保留软链；`cp -rL` 会把 `.bin/dsh` 展开成普通文件而丢失相对链接（实测报 `ERR_MODULE_NOT_FOUND bin-*.js`），因此复制后应确认 `.bin/dsh` 仍是软链。缺省时在 `expRoot/runtime/<版本>` 安装。
- `host`、`logDir`、`pluginVersion`、`readyTimeoutMs` 可选。`config-schema` 输出字段说明。

## 2. 命令

```bash
node scripts/isolated-dsh-instance.mjs config-schema
node scripts/isolated-dsh-instance.mjs preflight  --config cfg.json   # 只读：隔离准入/端口/credential 可否复制/工具
node scripts/isolated-dsh-instance.mjs start      --config cfg.json   # 预检通过才写盘；复制 credential；装插件；后台 dsh web；等就绪
node scripts/isolated-dsh-instance.mjs verify     --config cfg.json   # 实际加载版本 + tgz sha256 + graph root 私有 + credential 元数据
node scripts/isolated-dsh-instance.mjs status     --config cfg.json   # 只读列出登记实例
node scripts/isolated-dsh-instance.mjs stop       --config cfg.json   # 只终止登记 PID 所在进程组；等端口释放；保留日志
node scripts/isolated-dsh-instance.mjs credential --config cfg.json   # 可选：单独重跑 credential 复制（start 自动执行）
node scripts/isolated-dsh-instance.mjs record     --input rec.json [--out metrics.jsonl]  # 可选：A/B 指标记录
```

退出码：`0` 成功/可启动；`1` 拒绝或阻塞；`2` 用法错误。`start` 成功后就绪 URL 打在 `web.log` / `start.log` 与
`instance-access.json`（0600，仅本机用）中，人用浏览器打开该 profile 即可；不自动跑会话或 smoke。

## 3. 隔离准入（全部在 mkdir/install 前，零写入，exit 1）

拒绝项清单（任一命中即拒绝并逐条给出原因）：

1. `expRoot` / `workspace` / 私有运行态规范化后位于正式主仓库（仅当脚本自身位于某个 git 仓库树内时启用：以脚本所在目录
   `git rev-parse --show-toplevel` 与 `--git-common-dir` 的父目录共同确定；common-dir 解析失败即 fail-closed `exit 2`，**不**回落为脚本父目录）
   及其全部 `.worktrees/*` 内，或指向 `.dsh-graph`；脚本在 git 仓库之外运行（独立部署）时拒绝集合为空，只保留其它准入；
2. `workspace` 位于生产 `HOME/.dsh` 内；`workspace` 不在其 git 仓库根（父目录才是仓库）；
3. `workspace` 是 linked worktree：`.git` 是文件，或 `git rev-parse --git-common-dir` 等于正式仓库，或它所在 git 仓库根落在正式主仓库内；
4. `workspace` 与 `expRoot` 互相包含；`DSH_HOME`/日志/`TMPDIR`/`XDG`/缓存规范化后落在 `expRoot` 之外（含软链越界）；
   `logDir` 为绝对路径时原样取 canonical 后判是否在 `expRoot` 内（不静默拼接到 `expRoot` 下），相对路径按 `expRoot` 解析后再判；
5. 端口 `3080` / `44860` / `46101`（保留）、非法端口（非数字、越界、前导零）、端口为空；
6. `plugin` 非 tgz/version 二选一、tgz 路径为空/非绝对/不存在/非 tgz；`hostVersion` 为空/非法；`expRoot`/`workspace` 为空或非绝对（空/非绝对路径统一 exit 1，拒绝且零写入）；
7. `workspace` 的祖先链任一层落在 git 仓库树内（模拟项目必须是任何真实仓库及其 worktrees 之外的独立 git repo），
   或 `.git` 是文件（linked worktree/submodule）或 git common-dir 的父目录不等于 `workspace`（并非独立仓库根）；
8. `hostStack` 位于正式仓库/worktree 内或位于 `expRoot` 内。

拒绝项全部在 mkdir/install 前返回 exit 1 并零写入。`/tmp` 等仓库外目录**不**在拒绝项内（与 §1 口径一致）。

启动时还会拒绝端口已占用、`hostStack` 不是已装栈、profile 中无 dsh-graph 插件、版本与 `pluginVersion` 不符。

## 4. 凭据与日志

- **credential 复制（受支持方式）**：宿主 0.3.0-rc.4 的凭据存储是 `$DSH_HOME/.credentials.yaml`
  （`@deepseek-ai/dsh-credentials-local`；`DSH_HOME` 默认 `~/.dsh`，可用环境变量覆盖），文件权限必须仅属主可读（0600）。
  `start` 在私有运行态建好后把**该文件**原样字节复制到本实验私有 `DSH_HOME/.credentials.yaml`
  （私有 DSH_HOME 目录 `0700`、目标文件 `0600`），只复制这一个文件、不解析内容；值**从不**打印/写入日志、状态、summary 或 stdout。
  宿主文件缺失、或权限过宽（非 0600）时明确提示并**不**复制，可在私有实例的 Web 配置页填写；`verify` 只报告元数据
  （路径/是否存在/是否已复制/权限），从不读值。脚本不修改/不读取其它宿主文件或全局 profile。
- **日志遮罩**：`web.log` / `start.log` 只写入遮罩后的安全文本（`?token=…`、`sk-…`、`Bearer …`、`"apiKey":"…"`、
  `"token":"…"` 等均替换为 `<redacted>`）；实例一次性访问 token 仅存在于 `expRoot/instance-access.json`（0600，不含 API key）。
- **日志不自动删除**；`stop` 只终止 `instance.json` 登记的 PID 所在进程组（核验 cmdline 为 `__serve` 且 `DSH_HOME` 为本实验），
  并等待端口释放。`stop` 不会触碰其它进程或 3080/44860/46101。

## 5. A/B 指标记录（`record`，可选）

`record --input rec.json [--out metrics.jsonl]` 校验统一维度并追加 `dsh-graph.ab-metrics.v1` 行；缺维度/凭据类字段拒绝写入：

- 固定：`suite`、`arm`（A/B）、`task`、`runId`、`startedAt`、`model`、`mode`、`profile`、`baseline`
- 耗时分开：`prepMs`、`execMs`、`reviewMs`、`wallMs`
- token：`tokens.input`、`tokens.output`、`tokens.cacheRead`
- 测试：`tests.set`、`tests.count`、`tests.ms`、`tests.exit`
- 候选质量：`candidateQuality.verdict`、`candidateQuality.summary`

A/B 两份同基线模拟仓库各配一份 `expRoot`/端口，依次 `preflight → start → verify → status → stop`，
再各写一条 `record`，两次运行产出的行格式相同（记录为可选辅助，非启动必需）。

## 6. 验证方式

手工验证不依赖任何固定临时目录；按 §1 自备一份 `cfg.json` 与仓库外的独立 git 仓库即可复现：

```bash
node scripts/isolated-dsh-instance.mjs preflight --config cfg.json   # 期望 exit 0
node scripts/isolated-dsh-instance.mjs start --config cfg.json       # 期望 exit 0，ready=true
node scripts/isolated-dsh-instance.mjs verify --config cfg.json      # 期望 ok=true、problems=[]
node scripts/isolated-dsh-instance.mjs status --config cfg.json
node scripts/isolated-dsh-instance.mjs stop --config cfg.json        # 端口释放、日志保留
```

要点：`expRoot`/`workspace` 自选为仓库外**独立**目录（不是正式仓库或 worktree 内）；`verify` 的 `graphRoot` 应为
`<workspace>/.dsh-graph`；`credential.copied=true dstMode=600`；`web.log` 中 token 已遮罩为 `<redacted>`；
负向用例（`workspace` 指向正式仓库/子目录/`<repo>/.worktrees/*`、保留端口、越界 `logDir`、空/相对路径、
`HOME/.dsh`、非二选一 plugin 等）应 exit 1 且零写入。临时目录可能被清理，以上命令不依赖任何既有目录。

**未验证**：会话与子代理完成本身（按负责人 15:00 定位，脚本不自动驱动会话、不要求 API key；需要人在浏览器里对该 profile 操作，
由使用者按需观察）。

## 7. 边界

- 不改正式仓库 `.dsh-graph`，不动 `main` / 发布 / Alpha tarball / `g-731`；不影响 3080 / 44860 / 46101 上的实例。
- 不运行耗时的真实 dsh-graph 基准；轻量验证上限 1 个微型模拟项目、1 次启动、1 组会话/子代理。
- 平台：linux/WSL2（bash + GNU coreutils）；原生 Windows/macOS 未验证。

## 8. 子代理 TMPDIR 的跨调用语义与已知宿主限制（g-743）

### 8.1 根因（宿主 0.2.3-alpha.3，不改宿主）

宿主 `dsh-sandbox-local` 对 `workspace-write` 的 bwrap profile 是
`--ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent --tmpfs /tmp --bind <workspaceRoot> <workspaceRoot> ...`
（`dsh-sandbox-local/src/profiles.ts` 的 `bwrapProfileArgs`）：**`/tmp` 被单次调用内的临时 tmpfs 覆盖**。

启动器（`scripts/isolated-dsh-instance.mjs`）把 `TMPDIR` 设为 `<expRoot>/tmp`（默认在 `/tmp` 之下的
`/tmp/dsh-ab-exp/arm-x/exp/tmp` 一类路径）——它位于被覆盖的 `/tmp` 子树内 ⇒ 每个被沙箱包装的 bash 命令里
这个目录都不存在：第一次 `mkdir -p` 成功（写进该次调用的 tmpfs），**下一条独立命令再访问就 ENOENT**；
Node `mkdtempSync` 于是在 executor 里报 `ENOENT ... mkdtemp '<expRoot>/tmp/...'`（A/B 日志
`tmp/dsh-ab-exp/full-children-{a,b}.json`，B seq 41/49/73/81/89/97）。同一 profile 只把 `workspaceRoot`
与 `additionalWritableRoots` 以 `--bind` 真实挂回，`/tmp` 不在其中。

### 8.2 规避（dsh-graph 可控范围）

`dsh-graph-host/instance-tmpdir.js` + `index.js` 的 `agent/created` 监听：用宿主公开 API
`ctx.sandboxPolicy.registerWritableRoot(session, directory)` 把「该会话 workspace 所属隔离实例的 TMPDIR」
登记为**会话级**额外可写根（不新增沙箱能力、不改正式 profile、不做 profile 级全局配置）。

- **预期路径**：`TMPDIR === <expRoot>/tmp`，且 `workspace` 位于 `<expRoot>` 的兄弟运行根下（启动器布局
  `<runRoot>/exp/tmp` + `<runRoot>/mock`；workspace 不在 `<expRoot>` 内）；`<expRoot>` 不在仓库/worktree、
  不在 `$HOME/.dsh`、不是 `.dsh-graph`、不是 `/tmp` 根。
- **跨调用语义**：登记后该会话的 **bash 调用**（含子代理 executor/reviewer 的独立命令）都在真实目录
  `<expRoot>/tmp` 上读写——连续两次独立命令 `mkdir`/`cat` 成功，Node `mkdtempSync` 成功；不再出现
  「一次 mkdir 后下一次失效」。
- **会话级隔离**：每个会话只登记自己 workspace 所属实例的 TMPDIR（登记表是 `WeakMap<Agent, …>`，宿主侧
  也按 session 隔离）；不同实例的 TMPDIR 互不相同、互不授权——A 实例的 workspace 不会拿到 B 实例的 TMPDIR。
  会话 workspace 与宿主 `sandboxPolicy.sessionWorkspaceRoot` 同源：`workingDirectory.get(session)` 优先，
  其次 `session.header.cwd`；两者皆空则不登记。插件卸载/HMR 时 `disposers` 会释放所有仍存活的会话级登记
  （另由 `agent/disposed` 释放已销毁会话）。
- **fail-closed（不回落）**：非 `<expRoot>/tmp` 形态、TMPDIR 不存在/非目录、workspace 与 expRoot 不同运行根、
  TMPDIR 位于仓库/worktree、`$HOME/.dsh`、`.dsh-graph` 或 `/tmp` 根、无 `sandboxPolicy`/`registerWritableRoot`
  或登记抛错 —— 一律**不授予**（打印 `[dsh-graph-host] TMPDIR 授权拒绝（fail-closed）：<原因>`），绝不
  回落到 `/tmp`、仓库 tmp、其他 worktree 或 `~/.dsh`；沙箱仍按既有 workspace 边界执行。
  仓库/worktree 根集合由**生产接线自行推导**（不依赖测试注入）：workspace 的 Git 归属（`git worktree list`
  全部 worktree、`--show-toplevel`、`--git-common-dir` 的父目录）＋ 插件自身包根（`import.meta.url` 所在
  目录及其父目录）；因此仓库/worktree 内任何路径（含仓库 `tmp/` 内的实例布局）都会被拒。
- **旧宿主 / 无沙箱**：缺 `ctx.sandboxPolicy.registerWritableRoot` 时静默跳过（无沙箱就不存在该问题）。

### 8.3 已知宿主限制（dsh 侧未修，需宿主改 profile 才能彻底解决）

- 宿主若把 boot 的 `TMPDIR` 放在 `/tmp` 之下（本启动器默认如此），**不登记**该会话时仍会复现 8.1 的
  ENOENT（负向对照见 `core/tests/g743-instance-tmpdir.test.ts` 用例 ①：不登记时第二次 `cat` 失败）。
  彻底根治需宿主在 `bwrapProfileArgs` 里对 `workspace-write` 提供真实 `/tmp` 落盘（或显式 bind `os.tmpdir()`）。
- 其他只读内核限制（`read-only` 模式）不授予 TMPDIR 可写根（`registerWritableRoot` 只影响 `workspace-write`）。
- `dsh-test-web.sh` 的测试 workspace 位于仓库 `tmp/` 内，按 AGENTS.md 常驻约定不适用本授权（其 `TMPDIR`
  不指向 `expRoot/tmp` 形态）；本模块只服务隔离实例（`isolated-dsh-instance.mjs`）。
- 原生 Windows/macOS 的宿主沙箱语义不同，本模块未在原生平台验证。

最小复现见 `core/tests/g743-instance-tmpdir.test.ts`：① 真实 bwrap 授权前后对照（`--tmpfs /tmp` 下授权
`--bind <expRoot>/tmp` 后两次独立命令成功、Node `mkdtempSync` 成功）；② 两实例交叉判定；③ 拒绝面清单；
④ `apply()` 的 `agent/created` 接线。启动器配置可照 §1 构造 `expRoot`/`workspace` 同运行根目录即可。
