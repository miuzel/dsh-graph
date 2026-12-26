# dsh-graph 仓库 Agent 操作红线

本文件只保留当前可执行约束。事故经过、目标编号流水账和 helper 内部实现以测试、专项文档及长期记忆为真源，不在此复述。命令以根 `package.json` 和现存脚本为准。

## 1. 源码、构建与生成物

- `core/*.ts` 是核心层真源；客户端真源是 `dsh-graph-host/lib/client/*.js`。`dsh-graph-host/` 是纯源码目录。
- `dist/`、`core-dist/`、`packages/`、`out/` 都是生成物，不得手改或提交。尤其不得直接编辑 `dist/core/*.js` 或 `dist/lib/client.js`；必须改源码后重建。
- 统一构建入口：`bash scripts/build.sh`（根 `package.json` 的 `build` 与 `prepare` 均指向它，无根 `prepack`）。它编译核心、拼装客户端并复制发布资产；GitHub 源码安装会自动触发 `prepare`。
- 构建后在对应隔离树运行 `node --check dist/lib/client.js`。打包必须先构建，再由 `scripts/pack-packages.mjs` 从 `dist/` 组装发布包；不得从 `dsh-graph-host/` 发布，也不得把 `.tgz` 留在 `dist/`。
- 纯只读产物新鲜度检查：`node --test core/tests/dist-freshness-g312.test.ts`。
- `pnpm check:dist` **不是只读入口**：pnpm 的 `verifyDepsBeforeRun` 可能先隐式安装依赖，触发根 `prepare`、完整构建并替换 `dist/`。`pnpm typecheck` 也有同类风险；类型检查直接用 `./node_modules/.bin/tsc --noEmit -p tsconfig.json`。

### 构建隔离

**实验性构建不得在主树进行。** 运行中的隔离宿主可能经 `link:` 在每次调用时现读主树 `dist/` 资产；验证构建一律在专属 worktree 或仓库内 `tmp/` 私有副本中进行，主树只在明确的发布/复核时点构建。原子替换不取消这条隔离纪律。

若 worktree 的 `node_modules` 是指向主树的软链，**禁止在该 worktree 内运行任何 `pnpm`**；只用 `bash scripts/build.sh` 和 `./node_modules/.bin/*`。真实依赖安装只能在 `tmp/` 私有副本中进行。

### 隔离 worktree 的构建/测试预置（g-740，方案 B）

- **唯一入口**：`node scripts/host-profile.mjs prep [--profile <profile>] [--] <command…>`。它一次导出本 worktree 私有运行态、校验共享只读宿主栈，并透传命令的真实退出码；只回传退出码/耗时/日志路径（失败保留完整日志，成功清理本次临时夹具）。不需要再手工逐项 `export DSH_HOME/TMPDIR/XDG_RUNTIME_DIR/...`。
- **共享只读宿主栈**：按版本固定在**主工作树根** `tmp/host-stack/<profile>/`（`DSH_GRAPH_SHARED_HOST_STACK_DIR` 可覆盖为只读根）；worktree 一律去这里找，不遍历其它 attempt/主树 tmp、不回落本机全局宿主。缺失或版本不匹配时入口非零退出并给出 `node scripts/host-profile.mjs install-shared <profile>`。共享栈由主管一次安装并 `chmod a-w`，执行者不得写入；运行态/缓存一律不写共享栈。
- **私有运行态**：每个 worktree 只在自身 `tmp/env/<profile>/` 下创建 `DSH_HOME`、`TMPDIR`、`XDG_RUNTIME_DIR`、npm/pnpm 缓存与日志（realpath 复核防软链越界）；也可 `source tmp/env/<profile>/env.sh` 一次导出。
- 适用场景：`prep --profile 0.2.2-rc.5 -- node scripts/run-tests.mjs …`、`prep --profile 0.2.3-alpha.3 -- node scripts/test-tier.mjs shakedown`、`prep --profile 0.2.2-rc.5 -- bash scripts/build.sh`。矩阵与跨树复验入口（`host-matrix.mjs` / `host-verify.mjs`）同样只认共享栈。细则见 `docs/host-test-environment.md` §3。

## 2. Worktree 与派发隔离

- 新 attempt 工作树命名为 `.worktrees/g-<goal-number>-att-<NN>`，分支使用同一后缀（如 `g-125-att-03`）；`NN` 是两位 attempt 序号。不得省略目标 id 或使用含混编号；既有 active/review 工作树不自动改名。
- 需要隔离或构建时，派发应显式传 `worktree: true`。`isolated: false` 不等于隔离失败；结合 `worktree`、`worktree_reason` 和创建/复用字段判断，不得只看一个布尔值臆断。
- 隔离派发后核验：`git worktree list` 命中该 attempt 路径；主树 `git status --porcelain` 无该 attempt 改动；主树 `dist/` mtime 未变。任一不符即按未隔离处理。

### 执行提示词三层结构与 profile

派发给执行子代理的提示词按三层组织，产物中以三个小标题标出边界，详见 `prompts/supervisor-guide.zh.md`「执行上下文三层结构与 profile 切换」：

- 第一层 `## 当前任务`（brief / 判据 / 覆盖声明）、第二层 `## 执行要求`（纪律正文，**profile 决定密度**）、第三层 `## 条件性约束`（**任务特征决定**，未触发则不出现）。
- 改纪律措辞只改 `prompts/execution-profile-discipline.<lang>.md` 的对应档位；改标题只改 `prompts/execution-tier-headings.<lang>.md`；改条件条目只改 `prompts/execution-conditional.<lang>.md`。三者都是 zh/en 双资产，受 `prompt-i18n-parity` 的行数/标题数/占位符/技术记号四重相等约束。
- **五条不可裁剪项**（工作树隔离、判据完整性、不削弱测试、交付证据要求、人工裁决边界）在每个档位都必须完整存在；三档枚举与校验的唯一真源是 `core/ops.ts` 的 `EXECUTION_PROFILES` 与 `missingExecutionProfileCoreItems`。缺任一条时派发 fail-closed 拒绝——**不要**为通过测试而删掉某档的某条，也不要放宽该校验。
- 切换：`graph_start_attempt(execution_profile=...)` > `project.yaml` 的 `executor.execution_profile`（用 `graph_update_settings` 写，会真正落盘） > 宿主设置表单的 `executionProfile` > 默认 `standard`；非法值一律拒绝，不猜不兜底。解析结果的 `source` 为 `malformed` 时同时回传 `malformed`（被拒来源）与 `effective`（实际采用级）。

## 3. 测试分层：按改动选范围，不做机械全量

**长程任务中禁止“改一点，全部测一遍”。** focused 是按需专题，不是比 shakedown 更小的一层；专题可与层级重叠。分层唯一真源是 `core/tests/tier-manifest.json`，语义与标签详见 `docs/test-tiers.md`。

| 时机 | 应跑范围 | 现行入口 |
| --- | --- | --- |
| 每个小步 | 只跑受影响文件、最近回归测试或对应专题 | `node scripts/run-tests.mjs core/tests/<name>.test.ts`（可列多个文件）；`node scripts/test-tier.mjs focused/<专题>` |
| 常规节点（完成一个逻辑改动/阶段，不是每次小步） | `shakedown` | `node scripts/test-tier.mjs shakedown` |
| 跨模块、构建链、宿主接口或真实集成改动 | `integration` | `node scripts/test-tier.mjs integration` |
| 候选收口、合并前 | `full` | `node scripts/test-tier.mjs full` |
| 发布前 | `everything` 磁盘全集；正式发布证据必须走无参权威门禁 | `node scripts/run-tests.mjs` |

非发布的显式全集分层检查可用 `node scripts/test-tier.mjs everything`，但它不替代无参 `node scripts/run-tests.mjs` 的发布门禁。发布收口直接跑后者即覆盖 everything，无需把两个全集入口机械各跑一遍。

- 用 `node scripts/test-tier.mjs --list` 查看层级、专题与标签，用 `node scripts/test-tier.mjs focused --list` 查看已登记专题；不得臆造专题名。`perf` 是正交标签，按需与层组合，不是新层级。
- **变异测试只在一次性套件里**（g-644）：`core/tests/mutations/*.mut.ts` + manifest `mutation.suites`，入口 `node scripts/test-mutation.mjs <套件|--all|--list>`；只在新测试首次生成或断言变更时跑一次并留痕，**不进任何层与发布门禁**。安全/鉴权/隔离/门禁负向用例必须留日常层，不得搬进该套件。
- 日常层级为 `shakedown ⊂ integration ⊂ full ⊂ everything`。新增测试必须登记进 manifest 的合适层，并按需登记专题/标签；未分类文件必须 fail-closed，不得静默漏跑。
- **可信绿证据可以复用**：同一候选（同一 commit/diff）、同一层次或专题、同一环境下已有完整自证通过记录，就直接引用，不得机械重跑。只有代码、测试、分层清单、依赖或环境变化，或证据过期、范围不再覆盖当前候选时，才重跑受影响范围。
- 不得为省时间删除测试、跳过必要层、削弱断言或降低判据。空集、非零退出、失败、跳过、取消、todo、输出截断或覆盖不全都不得伪装成全绿；低层绿证据不得冒充高层证据。
- **`tmp/` 规则的显式例外**（g-681 方案 B2；g-757 增 prep 会话分支）：`core/tests/_clean-sandbox.ts` 的干净沙箱根在**仓库外**——通用 shell 为 `<realpath(os.tmpdir())>/dsh-graph-clean-sandbox/`（取 `realpath` 是防软链绕过祖先链判定），经 `prep` 入口时为 prep 在宿主 `os.tmpdir()` 下独占分配的 `$DSH_GRAPH_HOST_PREP_ROOT/clean-sandbox/`（用完即删）——是唯一被认作「干净沙箱」的根，详见 `docs/test-temp-dir-fixtures.md`。「祖先链无 `.dsh-graph`」与「产物放仓库 `tmp/`」结构性互斥：仓库内任何位置（含主树 `tmp/`，其父即仓库根）祖先链必含主树看板。**另一类例外**只有负向对照临时目录：`g681` 守卫用例为验证 fail-closed 会在 `os.tmpdir()` 下临时建 `g681-dirty-*` / `g681-pre-dirty-*`（判据 2 与判据 3b 各一个），里面**故意**放脏 `.dsh-graph` 供断言命中——它不能放进干净根（会污染被测前提），也不在 `tmp/` 下，`finally` 用完即删。其余产物仍按规范放仓库 `tmp/`；理由与证据见 `docs/test-redline-cleanup-plan.md` §10。

- **治理质量的评价依据是周期性工程审查与实际成本数据，不是守卫数/断言数**（g-718）；新增守卫的判断标准见 `docs/test-tiers.md` §9，负向对照只对安全/鉴权/隔离/发布门禁/证据真实性这类关键测试强制，普通文案/文档/结构守卫不受此负担。

## 4. 测试闸门的可信判定

原始全集命令仍是 `node --test core/tests/*.test.ts`（根 `package.json` 的 `test`），不得改写其 glob；需要可信交付证据时统一使用 `node scripts/run-tests.mjs [测试文件…]`，分层入口也只负责展开文件集并交给它。

闸门必须保持以下现行契约，而不是只看进程返回码：

- 退出码为 0，`tests > 0`，`fail == 0`、`skipped == 0`、`cancelled == 0`、`todo == 0`，且计数自洽。
- 事件通道、逐事件计数与人类可读汇总做三方交叉校验；目标文件集合必须与实际产出逐文件完成事件的集合一致。
- `NODE_OPTIONS` 含 `--test-only`、`--test-name-pattern`、`--test-skip-pattern` 或 `--test-shard` 等选集/分片开关时 fail-closed。
- 大输出经 pipe 时使用 `process.exitCode` 收尾，避免未 flush 输出丢失。嵌套 runner 沿用同一证据纪律，并只接受明确的 shell 支持子集；不得复制出第二套判定口径。结构守卫见 `core/tests/g415-gate-hardening.test.ts`，完整细节见测试与 helper 源码。

## 5. 打包与发布门禁

多包发布为 `dsh-graph`、`goal-graph-cli`、`goal-graph-service`、`goal-graph-skills`、`goal-graph-mcp`。`core/` 与 `dsh-graph-host/` 位置不变；打包层只读已构建的 `dist/`，从不代为构建。在隔离发布树中依次使用：

```bash
bash scripts/build.sh
node scripts/pack-packages.mjs
node scripts/pack-packages.mjs --tarballs
node scripts/pack-packages.mjs --check
```

`--check` 只校验、不写盘；tarballs 与 `out/SHA256SUMS.txt` 由 `--tarballs` 生成。设计见 `docs/multi-package-design.md`，发布操作见 `docs/release-handbook.md`。

发布必须同时守住：

1. **全集门禁**：发布前通过无参 `node scripts/run-tests.mjs`（everything 全集）。
2. **Windows 真机**：每个版本在原生 Windows 完成 T1–T5，执行件为 `scripts/win-smoke-test.mjs`；Linux/WSL2 全绿不能替代。未验证时 README 必须如实标注“Windows 未验证”。
3. **版本一致**：核对 `dsh-graph-host/package.json`、`dist/package.json` 与五个发布包的 version、`PLUGIN_VERSION`、README 版本表述一致；根 `package.json` 是私有构建入口，没有发布 version。
4. **产物传递**：跨机器只传 tarball，并记录 sha256 对账。
5. **人工 gate**：测试全绿不等于自动交付或发布；review verdict、`delivered`、npm 发布、git tag 及 registry 登录仍按负责人确认与发布手册执行，不得自行越过。

## 6. 隔离开发/测试实例

开发验证使用与主 DSH 完全隔离的实例，隔离边界是 `DSH_HOME`；`DSH_HOME` 与 workspace 必须位于本仓库 `tmp/` 内，主 GUI（3080）不受影响。

```bash
bash scripts/dsh-test-web.sh <DSH版本> [--port PORT] [--host HOST] [--host-dir PATH] [--proxychains] [--skip-install] [--dry-run]
```

默认端口 3082，禁止 3080 与受管参数透传；插件经 `link:` 指向 `--host-dir`（默认 `dist/`）。源码变更须先在隔离树构建。参数与开发回路见 `docs/dev-instance-guide.md`。

## 7. Kimi WebBridge

- daemon 在 Windows 宿主，不在 WSL2。不要预先探测可达性，也不要调用 `kimi_webbridge_start_daemon`；直接使用 navigate / snapshot / click / fill / screenshot 等目标工具。
- 仅在实际调用失败后，请负责人确认宿主 WebBridge 状态，不要反复重试 `start_daemon`。
- 截图落在 Windows 临时目录时，WSL2 经对应 `/mnt/c/...` 路径读取。

## 8. 文本编辑工具与规范导航

- 修改已有文本前必须先 `read`。`edit` 的 `old_string` / `new_string` 只匹配正文；read 输出的行号、冒号及其后一个分隔空格不属于文件内容，多行编辑要逐行去掉该分隔空格，匹配失败先重读。
- `grep` 使用 ripgrep 正则；按字面搜索时自行转义 `[ ] . ? + * | ^ $ ( ) \\` 等元字符。

## 9. 质量判据只写产品行为（门禁/边界/纪律的落点）

`graph_set_criteria` 只收「**会因实现错误而失败的产品行为断言**」——主语是可观察产物，且失败只能归因于「实现做错了」。三类流程要求**不进判据**，各有唯一落点：

- **门禁**（build / tsc / 测试层级 / 打包 / 新鲜度通过与否）→ 本文件 §1/§3/§4/§5。门禁本来就该跑，通过不是成就、失败才是事故；**例外仅限 v1 里程碑目标**（目标本身就是「让这道门禁成立」，如发布准备——判定测试：若门禁永远绿，本目标是否就没有存在意义了）。
- **边界**（不动 X / 不改 main / 不打 tag / 不碰某目标）→ `graph_set_goal_scope`（`## 执行边界`，派发时与判据并列内联）或派发 brief。越界是**违规**，处置是撤销改动，不是「判据未达成」。
- **纪律**（不伪绿 / 禁 pnpm / 不动 test_note / 主树 mtime 不变 / 隔离）→ 本文件 §3 与长期记忆（`mem-7c26bd89`、`mem-73f84ba7`）。这些是常设义务，写进每个 goal 的判据等于稀释。

写入时引擎返回软警告（`warnings`，记入 `criteria.confirmed.details`），**永不拒绝**；只读审计用 `node scripts/criteria-purity-audit.mjs`（只读，不写盘，占比不构成门禁）。完整五条判定原则见 `prompts/supervisor-guide.zh.md`「判据纯净性与三类归位」。

其他现行规范不在此复制：

- 主管生命周期、判据、派发、复核与人工 gate：`prompts/supervisor-guide.zh.md`（skill `dsh-graph-supervisor`）。
- 长期记忆唯一真源：`.dsh-graph/memory/memory.jsonl`；`memory/long-term/` 仅为可选项目文档，不要求维护索引。
- Worktree 隔离：记忆条目 `executor-worktree-isolation`。
- Review 边界：记忆条目 `review-boundary-local-dev`。
