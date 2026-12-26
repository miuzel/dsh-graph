# 测试临时目录夹具（g-757）

测试临时目录按**用途**分三类。普通隔离产物仍放当前 worktree 的 `tmp/`；只有 structurally 要求「祖先链无
`.dsh-graph`、不在 Git 工作树内」的沙箱才走独立干净根。真源是 `core/tests/_clean-sandbox.ts` 与
`scripts/host-profile.mjs` 的 `prep`。

| 用途 | helper / 落点 | 谁在用 |
| --- | --- | --- |
| 普通隔离产物（祖先链有没有看板无所谓） | `makeRepoTmpSandbox()` → `<当前 worktree>/tmp/<prefix>-XXXXXX` | 大多数 CLI / MCP / ops 用例 |
| 明确要求「非工作区 / 非 git 目录」的沙箱 | `makeCleanSandbox()` / `cleanSandboxContainer()` → 干净根 `/dsh-graph-clean-sandbox` 形态（见下） | g314 / g316 / g317 / g637（`makeOutsideSandbox`）、g681 守卫 |
| 宿主运行态 | `prep` 导出的 worktree 私有 `DSH_HOME` / `TMPDIR` / `XDG_RUNTIME_DIR` / 缓存（`<worktree>/tmp/env/<profile>/…`）与共享只读栈（主树 `tmp/host-stack/<profile>/`） | 所有经 `prep` 运行的测试 |

## 干净根如何解析（g-757）

`cleanSandboxRoot()` 按会话来源给出**唯一**候选（`_clean-sandbox.ts`），建沙箱时仍经 `assertClean` 逐条
自证并 fail-closed（不会回落到「差不多的目录」）：

1. **prep 会话**（`prep` 导出 `DSH_GRAPH_HOST_PREP_ROOT`）：`<prepRoot>/clean-sandbox/`。
   `prep` 在**宿主 `os.tmpdir()`** 下为本次调用独占 `mkdtemp("dsh-graph-host-prep-")` + `chmod 0700`，
   祖先链现场自证无 `.dsh-graph`、无 `.git`；命令结束后（成功或失败，先于日志清理/保留）整体删除。
   宿主临时根自身不干净时拒绝分配（`CLEAN-ROOT-FAIL`，不悄悄回落）。
   - **嵌套 prep**（测试里的 `prep` 在另一个 prep 会话内跑）：继承的 `TMPDIR` 已是 worktree 私有运行态，
     不是宿主临时根；此时在**外层 prep 根**（同样是宿主 `os.tmpdir()` 下的独占目录）里再 `mkdtemp` 一个本次
     独占子根并导出，清理只删本次创建的那个（不删外层根）。
2. **通用 shell / 裸 `node --test`**：g-681 方案 B2 的权威根 `<realpath(os.tmpdir())>/dsh-graph-clean-sandbox/`。

祖先链判定用**原始祖先**（每个祖先目录自身是否带 `.dsh-graph`，`boardInRawAncestors`），不经
`locateGraphRoot` 的 workspace/git 根短路——否则 prep 隔离根落在 worktree 下时会被「看起来干净」地放过。

## 为什么不能继续用 prep 的 TMPDIR 当干净根

g-740 `prep` 把进程 `TMPDIR` 设为 worktree 私有运行态 `<worktree>/tmp/env/<profile>/tmp`。给它套上 g-681
的根 ⇒ `<worktree>/tmp/env/<profile>/tmp/dsh-graph-clean-sandbox/…`，祖先链必经过 worktree（位于
`.worktrees/` 下）与主树 `.dsh-graph`，`locateGraphRoot` 会命中看板 —— 「非工作区」语义永远不成立。
这是 g-740 私有运行态与 g-681 干净祖先的**结构性冲突**（g-756 full-review 中 g314/316/317/637/681/693
共 10 项失败的同源表现之一）。

g-757 不改 g-740 的私有运行态，不改全局 `TMPDIR`，也不放松 g-743 的会话级 TMPDIR 授权：两类根并列
导出、互不替代，干净根由 `prep` 单独分配并负责回收。

**同类前提的两处夹具调整（g-757，断言原样保留）**：

- `g693-review-gate` P0①（`worktree:false` 路径，前提是「工作区仓库不是 git 仓库」）：prep 的 `TMPDIR` 在
  worktree 私有运行态里，祖先链带 `.git` ⇒ `readRepoHead` 会沿祖先命中该工作树。夹具把该用例的工作区放到
  `cleanSandboxContainer()` 的仓库外干净根（祖先链无 `.git`）里，前提才真正成立；断言不变。
- `g740` 守卫自身的清理（`tmp/env/<profile>`）：经 `prep` 嵌套运行时会删到外层运行态（其中含 run-tests 的
  干净事件通道目录）⇒ 外层自证判红。改为：若 `tmp/env/<profile>/tmp` 正是当前进程的 `TMPDIR`（外层运行态），
  不整目录删除，只挪开/还原自己需要的 `dsh-home`；非嵌套时照旧清理。

## 仓库根与 `tmp/` 的归属（g-757）

`_clean-sandbox.ts` 的 `repoRoot` / `repoTmpRoot` 由 `_repo-tmp.ts` 解析：优先 `prep` 导出的
`DSH_GRAPH_TEST_REPO_ROOT`（当前 worktree），其次 `process.cwd()`（`prep` 以 cwd=worktree 根启动），
最后才回落 `import.meta.dirname` 所在树。这样经软链（如 `node_modules → 主树` 的 worktree）运行时，
`tmp/` 不会落到别的 worktree 或主树。

## 清理纪律

- `makeCleanSandbox` 的容器是 `mkdtemp` 独占目录，`cleanup()` 只删该容器；prep 会话里干净根归本次
  prep 所有，由 prep 在结束时整体删除（单条 `cleanup()` 不删 prep 根）。
- 不并发清理他人目录：负向对照临时目录（`g681-dirty-*` / `g681-pre-dirty-*`）在 `finally` 即删，
  仓库 `tmp/` 仅在「开始时不存在且现在为空」时才非递归 `rmdir`。
- 既有 `ENOENT` 竞态（别人 `rm -rf` 同目录）与本次根因无关：修法仅是「各自独占 + 自证 + 只删自己」。
- 并发清理导致的 `ENOENT` 若在日志中出现，先确认命中的是哪一个**其他进程的根**（路径里的 pid /
  boot 段）；本套夹具不跨进程清理，不会产生这类竞争。

## Windows 路径约束（如实说明，Linux/WSL2 上未实测原生 Windows 路径语义）

- **realpath**：判定一律在 `realpathSync` 后的路径上做（`_clean-sandbox.ts`、`prep` 的 `realpath` 复核）。
  原生 Windows 上 `TMPDIR` / `%TEMP%` 常是 `C:\\Users\\…\\AppData\\Local\\Temp` 或 8.3 短名（如 `RUNNER~1`），
  不同写法指向同一位置时**必须**比较 canonical 形式，否则「不在仓库内」会被绕过或误判。
- **祖先链判定**：只用 `dirname` 向上逐级检查目录自身是否含 `.dsh-graph`（不解析 git/workspace 根），
  到文件系统根（`C:\\` 或 `/`）即止；盘符大小写差异（`c:` vs `C:`）用 `realpathSync` 统一后再比较。
- **junction / 符号链接**：Windows 的目录 junction 与 symlink 都会让 `lstat` 与 `realpath` 结果不同；
  `realpathSync` 在 Node 上会解析 junction 与 symlink 到最终目标，干净根自证因此覆盖它们。
  创建干净根时 `mkdtemp` 建有随机名的独占目录，不预建可被认作重定向的软链；`cleanSandboxContainer`
  检测到根被软链改指到别处时直接判红（不跟随）。
- **大小写**：NTFS 默认不区分大小写，`path.relative` 式的「是否在前缀内」判断不能只靠字符串比较；
  本实现统一 `realpathSync` 后再做段比较，且路径分隔符用 `path.join` 生成。
- **权限**：`prep` 对干净根做 `chmod 0700`；Windows 上 `chmod` 语义有限（只影响只读位），但不影响
  本次的隔离目标——根的唯一性靠 `mkdtemp` 随机名与「本次调用独占」保证。
- **未验证**：原生 Windows 真机 T1–T5（`scripts/win-smoke-test.mjs`）不在本目标范围；本文件的 Windows
  结论是设计约束说明，不是实测结论。

## 不做的事

- 不改生产逻辑（`core/*.ts`、`dsh-graph-host/`）；不改无参 `node scripts/run-tests.mjs` 的 glob 与闸门口径。
- 不写共享只读栈 `tmp/host-stack/`、不改全局 `TMPDIR`、不在其他 worktree 读写临时数据。
- 不删除 g-681 守卫的负向对照与脏祖先断言；不 skip、不降级业务断言。

## 验证入口（focused）

```bash
node scripts/host-profile.mjs prep --profile 0.3.0-rc.4 -- node scripts/run-tests.mjs \
  core/tests/g314-dsh-graph-cli.test.ts core/tests/g316-claim.test.ts core/tests/g317-submit.test.ts \
  core/tests/g637-stdio-mcp-autostart.test.ts core/tests/g681-clean-sandbox-external.test.ts \
  core/tests/g693-lifecycle.test.ts core/tests/g693-review-gate.test.ts core/tests/g693-state-prep-guard.test.ts
node scripts/run-tests.mjs core/tests/g740-host-prep.test.ts core/tests/g743-instance-tmpdir.test.ts
```

`g314` 判据 1 的两条 `dist` 用例要求先构建（`bash scripts/build.sh`），在未构建的 worktree 里与本次
夹具改动无关；`g693` P0① 的 `worktree:false` 用例要求在非 Git 目录的工作区仓库里读取 HEAD——当
`TMPDIR` 位于某 Git 工作树（如 prep 私有运行态或 worktree）之下时，`readRepoHeadCached` 会沿祖先
命中该工作树；这是「`TMPDIR` 在仓库内」的固有前提，非本次夹具冲突（见交付报文的风险段）。
