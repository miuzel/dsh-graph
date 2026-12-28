# 测试分层（按文件集合 × 两条正交轴）与 g-326 三档（按改动性质）

> 本文件是 **g-629** 的交付说明，**g-644** 增补 §4.2（一次性 mutation 套件）。**三条维度正交并存**，互不替代：
>
> | 维度 | 问的问题 | 真源 | 产物 |
> | --- | --- | --- | --- |
> | **日常回归梯度**（本文件 §2） | 日常该跑哪一档 | `core/tests/tier-manifest.json` 的 `tiers` | `node scripts/test-tier.mjs <层>` |
> | **focused 专题集合**（本文件 §3） | 某次重大修复/事故后，**按需**重跑哪些验证 | 同文件的 `focused.topics` | `node scripts/test-tier.mjs focused/<专题>` |
> | **一次性 mutation 套件**（本文件 §4.2，g-644） | 新测试/断言变更时，它**有没有判别力**（改坏必红） | 同文件的 `mutation.suites` | `node scripts/test-mutation.mjs <套件>` |
> | **g-326 三档** | 这一次改动**该配多重的测试力度** | `prompts/executor-discipline.zh.md` 第 3 条 | 执行者遵守的纪律，无命令 |
>
> 举例：一次「纯文案」改动（g-326 一档）日常只跑 `shakedown`；一次「核心层重写」（三档）
> 要跑 `integration` 乃至 `everything`。**梯度决定日常范围，专题决定按需验证面，三档决定力度。**

## 1. 发布门禁没有变

**发布门禁仍是无参 `node scripts/run-tests.mjs`**（= 磁盘全集 `core/tests/*.test.ts`）。
它的 `TEST_GLOB = "core/tests/*.test.ts"` 字面量与无参行为**未被本目标改动**（g350/g413/g415 守卫钉住）。

分层入口 `scripts/test-tier.mjs` 是**日常开发更快的入口**，不是发布门禁的替代品：

```bash
node scripts/run-tests.mjs          # ← 发布门禁：磁盘全集，权威，自证
```

**g-644 明确不变**：变异测试（`core/tests/mutations/*.mut.ts`）从来没有、今后也不进这条门禁；
门禁覆盖的确定性回归与安全/鉴权负向用例**一个都没少**（只是把「改坏必红」的自我验证搬到 §4.2）。

## 2. 日常回归梯度（`tiers`）

层级按 **include 派生**，`files` 是本层**新增**，实际集合 = include 链并集：

```
shakedown  ⊊  integration  ⊊  full          everything = full ∪ microTests = 磁盘全集
（日常主力）   （+真实宿主/构建链/UI）  （+重且低风险/平台/待核验）   （+细小低风险，仅 everything）
```

| 层 | 定位 | 纳入依据（**不按时长、不按文件名**） |
| --- | --- | --- |
| `shakedown` | **日常推荐层** | 纯 core：零真实宿主、零构建链、零长时间真实等待；**含三大家族全部文件** |
| `integration` | 主流程与 DSH 宿主集成 | 真实宿主栈（`makeRealHost`/`loadHostStack`）、真实 HTTP/端口、`build.sh`/`dist` 产物依赖、UI bundle、真实 CLI、真实等待/计时 |
| `full` | 完整回归边界 | integration + 重且低风险/平台专属/待核验项；**排除** `microTests` |
| `everything` | 磁盘全集 | `full ∪ microTests`；由入口按磁盘展开，**不登记**进 manifest（新增未分类文件因此会被守卫发现） |

- **层间不重复登记**：同一文件只写在一层的 `files` 里（守卫检查，重复即红）。
- `full ∪ microTests` 与磁盘 `core/tests/*.test.ts` **双向相等**：磁盘多一个、少一个都判红并点名。

### 2.1 `microTests`：细小低风险、舍不得删、只挂 everything

负责人原话：「everything 应包含一些细小的无需测试的一些测试用例，但又舍不得删的」。

下放**不是**凭文件名归类，逐项须同时满足（守卫 `g629-tier-manifest.test.ts` 逐项复算）：

1. **断言数 ≤ 8**（守卫真数源码里的 `assert.<method>(`）；
2. **不属于三大家族**（安全/鉴权、隔离、门禁防伪绿）；
3. **不依赖构建产物**（禁止 `import …/dist/…`）与逐字 ID / 长等待；
4. **仍有辨识力**：文件内自带负向对照，证明「改坏必红」（非恒真）。

| 文件 | 证据（代码复核） | 为谁而建 / 防什么复发 |
| --- | --- | --- |
| `g614-readme-gate-scope.test.ts` | 1 用例 / **4 assert** / 7 条具名检查；只读 `dsh-graph-host/README.md` 两行文案 | g-614：防「把 `0.2.0-rc.2` 及更早的行为误标成某版本起引入」的文案误导 |
| `guide-format-g340.test.ts` | 2 用例 / **5 assert**；只读 `prompts/supervisor-guide.{zh,en}.md` | g-340：指南格式红线此前**零机器守护**，防「g-编号/本次/标题版本号」回流 |
| `g434-script-var-multibyte-guard.test.ts` | 3 用例 / **8 assert**；纯读 `scripts/*.sh` | g-434：`$VAR` 紧跟全角字符被 macOS bash 3.2 吞并 ⇒ 源码构建 100% 失败 |

### 2.2 反例清单：这些「看着简单」为什么**不能**下放

| 文件 | 断言/用例 | 不可下放的理由 |
| --- | --- | --- |
| `g466-readme-host-range-badge.test.ts` | 18 assert | 不止文案：含 7 类变异对照 + `engines` 字段真源交叉核验 |
| `g371-changelog-guard.test.ts` | 13 assert | `EXPECTED_SECTIONS` 快照 + 6 组变异对照，属发布文档结构契约 |
| `g281-criteria-feedback-copy.test.ts` | 16 assert | 不只文案：双语 1:1 + `dist` 产物契约 + 资产正文逐字 |
| `g272-worktree-badge-i18n.test.ts` | 37 assert | i18n 对称 + `vm` 真实渲染，assert 远超上限 |
| `g408-check-dist-not-readonly.test.ts` | 11 assert | 发布门禁安全性（`pnpm check:dist` 非只读），属门禁域 |
| `g359-two-rename-fallback.test.ts` | 23 assert | 构建原子发布回滚/失败关闭，发布安全性 |
| `g616-care-coalesce*.test.ts` | 45 assert | 关照调度状态机，有真实计时语义 |
| `g389-literal-section-interpolate.test.ts` | 20 assert | 提示词字面段落插值契约，非纯文档 |
| `g313-architecture-eval-guard.test.ts` | 22 assert | 架构评估守卫，跨文件契约 |
| `prompt-newline-escape-g331.test.ts` | 6 assert | **轻量但有副作用**：`import ../../dist/core/ops.js`（构建产物依赖）+ 写 `tmp/` 重建数据根 ⇒ 归 `integration`，不入 `microTests` |

> **未找到任何「已被更强等价断言覆盖」的冗余项。** 特别地：i18n 对称检查在 client 侧**没有**全局等价覆盖
> （`prompt-i18n-parity.test.ts` 只覆盖提示词资产，不覆盖 client 渲染文案），因此不能以「别处已测」为由下放。

## 3. `focused`：关键目标**专题集合**（不是层级）

负责人原话：「focused 不是一个独立的等级，而是一些关键 goal 的专题测试，并不是一套测试，
是在必要时可以单独被调用的一系列测试。」

因此：**`focused` 不出现在 `tiers` 里，也不被 `shakedown/integration/full` include**（守卫双向检查）。
它是一组**具名专题**，每个专题说明「为哪个关键 goal/事故建的、要防什么复发」：

| 专题 | 文件数 | 为谁而建 / 防什么复发 |
| --- | --- | --- |
| `focused/rc3-host-compat` | 10 | g-321/g-351/g-469/g-473/g-475/g-477/g-624/g-625：宿主升级后插件静默失效 |
| `focused/reuse-baseline` | 17 | g-329/g-406/g-414/g-448/g-449/g-613/g-628：复用子代理后 cwd/基线错位、跨板写错板 |
| `focused/gate-integrity` | 12 | g-350/g-407/g-413/g-415—g-424/g-629：进程早退、静默少跑、伪造汇总冒充全绿 |
| `focused/auth-surface` | 6 | g-383/g-507：未鉴权即读看板、token 落盘明文、并发写撕裂 |
| `focused/event-first` | 6 | g-384/g-394/g-395/g-450/g-451：事件流与 frontmatter 漂移、并发写撕裂 |
| `focused/care-budget` | 27 | g-346/g-506/g-610/g-612/g-616/g-628：关照触发把预算/锁/子代理状态弄坏 |
| `focused/hostProfiles` | 5 | g-647：真实宿主 profile 矩阵的**默认集合**（见 §3.1） |

**专题内容与层级文件重叠是正常的、有意的**：同一文件既可能在 `shakedown`（日常回归梯度的一部分），
也可能属于某个专题（按需调用的验证脚本）。两者是不同维度的东西，不是重复登记。

按入口实测（`node scripts/test-tier.mjs --list` 的集合比对）：6 个专题的**成员**共 78 个，按层内各专题的
重叠数逐项核为 `10/10、15/17、12/12、6/6、6/6、27/27`；**去重后 78 个专题文件中 76 个（≈ 97%）落日常层**，
不重叠的 2 个只挂 `full`（`g613-reuse-idle-child.test.ts`、`g613-reuse-idle-child-real-host.test.ts`，都在
`focused/reuse-baseline` 里）。即「专题**可以**与层级重叠，但**不要求**且事实上**不是**全部重叠」。

### 3.1 真实宿主 profile 矩阵（与层级正交）

真实宿主用例「在哪个宿主演」不再是「本机当前全局」，而是声明区间的三个明确 profile
（`0.3.0-rc.4` 参考栈 / `0.4.0-alpha.1` / `0.4.0-rc.1`），真源是 `core/tests/_host-profiles.ts`；环境准备、预检判红条件、
矩阵入口与 g-645 复验命令见 [真实宿主测试环境](host-test-environment.md)。

- **矩阵 ≠ 全集**：每个 profile 只跑真实宿主**专题**（`node scripts/host-matrix.mjs`），
  **不**把 `full` 按 profile 数乘开；单参考栈 full 仍是无参 `node scripts/run-tests.mjs`。
- `focused/hostProfiles` 是矩阵**默认集合**（`g474`/`g505`/`g506`/`g506-bootstrap`/`g650`，共 113 例），
  与 `integration`/`full` 重叠是正常的；它**不是**层级、不被任何层 include。
- 默认集合之外的真实宿主文件（`g507`/`g610`/`g612-pause`/`g618`/`g628-cold`）在 manifest 的
  `focused.hostProfiles.extraSuites` 里逐条写明归类理由（认证面缺口 / 真实等待慢），
  用 `--suite` 显式加入，**不**隐式塞进默认集合。
- **owner-mint 专题（g-755 → g-756 收口）**：`0.3.0-rc.4` / `0.4.0-alpha.1` / `0.4.0-rc.1` 都是 alpha.2+ 形态、没有
  旧 `connection` 句柄的 owner mint 面；g-756 起改用**真实宿主登录夹具** `core/tests/_host-auth.ts`
  （经 `webserver/entry-url` 公开入口拿带 launch token 的登录 URL → 真实 HTTP GET → 宿主 303 + 签发的
  owner Cookie），不再依赖 `ownerAuthSurface()`。g-755 按用例粒度拆出的 8 个 `*-owner-mint.test.ts`
  （24 例，断言等价或更严：g507 B4 由内部 reason 字面量改为「503 + no-store + 拒绝语义」）迁回 `integration`（`full` 通过 include 覆盖），并登记进 `focused/auth-surface`；
  `focused/owner-mint` 专题已撤。夹具自证 `g756-host-auth-fixture.test.ts`（6 例）归 `full`。
  三个 profile 均可运行（真实验证记录见环境文档 §9.0b）。
- **全部产物在仓库 `tmp/` 内**：矩阵与跨树复验入口都在运行前自检 `TMPDIR`（及 `DSH_HOME`）必须解析到
  仓库 `tmp/` 下，不满足即 fail-closed 并给出可照抄的修复值；**没有**「指到仓库外」这种模式。
  详见 [真实宿主测试环境 §7.1](host-test-environment.md)。
- **构建链依赖**：`g348`/`g353`/`g359` 等会跑真实 `bash scripts/build.sh`，需要 `esbuild`/`react`/
  `react-dom`/`yaml`。worktree 的 `node_modules` 是主树软链、主树没装这些 devDependency 时，这 6 例会以
  `Cannot find module 'esbuild'` 判红（环境缺口，非产品缺陷）。补齐：
  见 [真实宿主测试环境 §7.2](host-test-environment.md)。
- 真实宿主套件仍按依赖归入 `integration`（见 §2 表）；「哪个宿主」由 profile 决定，不改变分层归属。

```bash
node scripts/host-matrix.mjs                       # 三 profile × 观测模板专题（逐 profile 预检 + 进度行）
node scripts/host-matrix.mjs --suite g505-keepalive.test.ts --suite g506-care.test.ts
node scripts/host-profile.mjs preflight <profile>  # 运行前预检（包/版本/混栈/能力）
node scripts/test-tier.mjs focused                  # 跑**全部**专题（并集）
node scripts/test-tier.mjs focused/gate-integrity   # 只跑单个专题
node scripts/test-tier.mjs --list                   # 列出层级 / 专题 / 标签规模，不运行
node scripts/test-tier.mjs focused/gate-integrity --list   # 打印该专题文件清单，不运行
```

## 4. 命令

```bash
node scripts/test-tier.mjs shakedown              # 日常推荐层
node scripts/test-tier.mjs integration            # 主流程与 DSH 宿主集成
node scripts/test-tier.mjs full                   # 完整回归（不含 microTests）
node scripts/test-tier.mjs everything             # 磁盘全集（与发布门禁同一文件集合）
node scripts/test-tier.mjs focused                # 全部专题
node scripts/test-tier.mjs focused/<专题>          # 单个专题
node scripts/test-tier.mjs full --labels perf     # 层 ∩ 标签（交，不是并）
node scripts/test-tier.mjs --list                 # 只打印规模，不运行
```

### 4.0 主管派单与执行纪律的对齐：唯一最低最终验收层（g-741）

**每个派单 brief 写清本次要证明什么，并给出唯一的最低最终验收层**（`shakedown` / `integration` / `full` 之一）
或一组**非包含专题**（`focused/<专题>`、`--labels perf`）。**不把包含链上的多层并列要求同一候选叠跑**——
`shakedown ⊊ integration ⊊ full ⊊ everything`（§2）里，高层真实全绿即覆盖其真子集，所以只要求最低的那一层。

- **选取由主管按改动性质与触及范围判定并写明依据**（不写死「某类改动→某层」的映射）；措辞写「最终验收层 = X」，
  不要写「按改动性质验证」这类不落到层的泛话。
- **允许主动升级、不强制升级**：触及宿主栈、构建链、跨模块或真实集成 → `integration`；纯低风险/文案 → `shakedown`；
  风险拿不准时升到 `full` 不会错，但**升级不是叠跑**（写 `full` 就不再另要 `integration` / `shakedown`）。
- **非包含专题照旧逐项保留、不因选了层而免掉**：安全/鉴权、隔离、门禁防伪绿；依赖、构建链；契约、并发/状态机、迁移；
  `focused` 专题（可与层级重叠，但**不要求全覆盖**）；`mutation` 仅按需（§4.2）；`perf` 正交标签（§4.1）；发布门禁仍是
  无参 `node scripts/run-tests.mjs`（everything）；小改动批量豁免（子代理不自跑 full 的语义与证据口径）原样保留。
- **可复用绿证据的成立条件（可观察，缺一不可）**：同候选（同一 commit/diff）、同环境（同一宿主栈 / 构建产物 / TMPDIR 下
  真实执行）、层或专题之间为**真子集**（§2 包含链，或同一专题文件集）。跨候选、失败修复后（任何改动之后）、环境变更后，
  或证据过期、范围不再覆盖当前候选，**不得引用旧绿**，必须重跑受影响范围。
- **预期节省按包含集合计**：去掉的是被包含/重复的层——重复的 `shakedown` 约 107 秒，或重复的 `integration` 约 175 秒
  （g-734/att-001 同候选依次跑 `shakedown → integration → full`，三档 3496 / 4333 / 4403 例、73823 / 100780 / 107571 ms，
  前两层都是 `full` 的真子集）。不是把 `full` 本身重复跑一遍。
- **核对用既有入口**：`node scripts/test-tier.mjs --list` 看层级/专题/标签规模，`node scripts/test-tier.mjs <层>` 展开并执行；
  **不新增工具、脚本、门禁或守卫测试**（治理质量按 §9 的周期性审查与成本数据评价）。

### 4.0.1 代表性派单示例与核对记录（g-734 类：依赖 / 构建链变更）

派单 brief 的验证段（只写一个最终验收层，并写明依据）：

```
验证（唯一最低最终验收层）：node scripts/test-tier.mjs integration
依据：改动触及依赖清单与 scripts/build.sh，按 docs/test-tiers.md §2 将「真实宿主栈 / 构建链」归入 integration；
      integration ⊊ full，故 full 是被包含层，不再另要 full / everything；
      若主动升级，改写为「最终验收层 = full」，不再叠跑 integration / shakedown。
非包含专题：focused/gate-integrity（门禁防伪绿，按需）；受影响的单测文件按小步跑，不另立层。
预期节省：去掉与 integration 重复的 shakedown 约 107 秒；不再重复 integration 约 175 秒（按包含集合计）。
```

核对记录（只用手工 + 既有分层入口，不新增工具/脚本/门禁/守卫测试）：

| 核对项 | 怎么核 | 结果 |
| --- | --- | --- |
| 入口与命令有效 | `node scripts/test-tier.mjs --list`；`node scripts/test-tier.mjs shakedown\|integration\|full` 展开并执行 | 三档与 `--list` 均为既有入口（`docs/test-tiers.md` §4），brief 只引用其一 |
| 层名/专题名真实 | `node scripts/test-tier.mjs --list` 输出中的层级、`focused/<专题>` 与 `@perf` 标签 | 示例中的 `integration`、`focused/gate-integrity` 为已登记名（不得臆造） |
| 包含关系 | §2：`shakedown ⊊ integration ⊊ full ⊊ everything`，守卫 `g629-tier-manifest.test.ts` 已钉住 | `integration` 的绿覆盖 `shakedown`；`full` 是 `integration` 的包含层，不另要求 |
| 证据绑定到候选/环境/覆盖 | 执行者按 brief 交付的 evidence 行带层/专题名与命令；候选与环境由系统采集/说明 | 同候选（commit/diff）＋同环境（宿主栈/构建产物/TMPDIR）＋真子集，三条件齐全才可引用旧绿 |
| 无新增治理工具 | 改动仅 `prompts/` 与 `docs/test-tiers.md`；`git diff --stat` 无脚本、无 gate、无守卫测试 | 不新增工具、脚本、门禁或守卫测试 |


### 4.1 `perf` 是**正交维度**，不是层

`perf`（真实等待/计时敏感）是**标签**，与选择项取**交**：

- `node scripts/test-tier.mjs everything --labels perf`
- 标签**不会**把文件挤出它所在的层。

> **g-644 变更**：`variant`（变异/反向对照）标签**已取消**。变异测试改由 §4.2 的独立一次性入口承载，
> 不再挂在任何层上 —— 用层标签承载变异的旧做法会让变异随 `full`/`everything` 一起跑，与负责人裁定冲突。

### 4.2 一次性 `mutation` 套件（按需，**不属于任何层**）

负责人裁定（g-644）：变异测试**只**用于「新测试首次生成 / 修改断言」时验证测试有效性；验证通过后
**不**每次回归重跑，**不**进 `shakedown`/`integration`/`full`/`everything`，**不**进发布门禁。

真源：`core/tests/tier-manifest.json` 的 **`mutation`** 块（`suites.<id>.files`）。入口：**`scripts/test-mutation.mjs`**。

```bash
node scripts/test-mutation.mjs --list                      # 列出全部变异套件，不运行
node scripts/test-mutation.mjs --all                       # 跑全部套件
node scripts/test-mutation.mjs g615-live-panel             # 跑单个套件（可多个，取并集）
node scripts/test-mutation.mjs g627-host-compat --list     # 打印该套件文件清单，不运行
node scripts/test-mutation.mjs g428-mutation-check --evidence docs/mutation-evidence.md   # 追加 PASS/FAIL 留痕
```

| 退出码 | 含义 |
| --- | --- |
| `0` | 全部通过，**且** `tests > 0`、`fail/skipped/todo/cancelled` 全 0、事件通道 ≡ 逐事件累加 ≡ 人类可读汇总、逐文件完成事件覆盖完整、临时根已清理 |
| `1` | 有失败或上述自证不达标（含临时根未清理） |
| `2` | **fail-closed**：用法错误 / 未知套件 / 空集合 / 清单缺 `mutation` 块 / 缺构建产物 / `NODE_OPTIONS` 带选集或分片开关 / 留痕写不进去 |

**为什么变异文件不叫 `*.test.ts`**：发布门禁的 `TEST_GLOB = "core/tests/*.test.ts"` **逐字不可改**，
分层也把磁盘 `core/tests/*.test.ts` 全集与 `full ∪ microTests` 双向对齐。变异测试改用
`core/tests/mutations/*.mut.ts` 命名，就**物理上**退出磁盘全集 —— 不需要任何层级特判，
也不可能「漏登记成未分类」或「被顺手跑进 everything」。

| 套件 id | 文件 | 为什么属于「测试有效性变异」 |
| --- | --- | --- |
| `g615-live-panel` | `core/tests/mutations/g615-live-panel.mut.ts` | 原 `g615-live-panel-mutation.test.ts`：内存里改坏 `dist/lib/client.js` 后同一套断言必红（M1–M12） |
| `g428-mutation-check` | `core/tests/mutations/g428-mutation-check.mut.ts` | 原 g428「判据 4」已构建分支：`win-smoke --mutation-check` 定向突变后对应检查必红 |
| `g627-host-compat` | `core/tests/mutations/g627-host-compat.mut.ts` | 原 g627「负向对照」一支：只改 peer/engines、旧分支回潮必红，合法变更不得误红 |

#### 4.2.1 盘点与分类（g-644 判据 1，逐项标注）

全仓「变异 / 反向对照」测试逐项分类结果。**只有「测试有效性变异」进 §4.2 套件**；
安全、鉴权、隔离、门禁防伪绿的负向用例**一律留在日常层**（搬走即判红，见 §6.1 ①）。

| 文件 / 用例 | 现有位置 | 分类 | 处置 |
| --- | --- | --- | --- |
| `g615-live-panel-mutation.test.ts`（M1–M12，内存里改坏 bundle 断言必红） | 原 `integration` + `variant` | **测试有效性变异** | → `mutations/g615-live-panel.mut.ts`（套件 `g615-live-panel`） |
| `g428-win-os-ledger.test.ts`「判据 4：`--mutation-check` 负向对照必红（已构建包）」 | 原 `full` | **测试有效性变异**（证明定向突变后对应检查有判别力） | → `mutations/g428-mutation-check.mut.ts`（套件 `g428-mutation-check`） |
| `g428-win-os-ledger.test.ts`「判据 4：未构建 ⇒ fail-closed」 | `full` | **门禁诚信语义**（防伪绿，不是变异对照） | **留日常层**，拆出为独立用例，断言不削弱 |
| `g627-host-compat-narrowing.test.ts`「负向对照：只改 peer/engines、旧分支回潮必红」 | 原 `shakedown` + `variant` | **测试有效性变异** | → `mutations/g627-host-compat.mut.ts`（套件 `g627-host-compat`） |
| `g627-host-compat-narrowing.test.ts`「判据：真源唯一…」+「hermetic」 | `shakedown` | **正向判据 / 隔离** | **留日常层**；判据实现抽到 `fixtures/g627-host-compat-rules.ts`，与套件共用同一份（不复制） |
| `g350 / g407 / g413 / g415 / g416–g424 / g629`（嵌套 runner 负向裁决、自证闸门） | `shakedown` | **门禁防伪绿负向用例** | **留日常层**（`families.gateIntegrity`） |
| `g507-auth-negative-controls` / `g507-http-auth-surface` / `g623-service-security` 等 | `shakedown` | **安全/鉴权负向用例** | **留日常层**（`families.security`） |
| `g406 / g414 / g448 / g449 / worktree-isolation-g283` 等 | `shakedown` | **隔离负向用例** | **留日常层**（`families.isolation`） |
| `g348-atomic-build` / `g630-events-index` 等（内含变异手法，但主要断言是正向行为） | `integration` | **正向回归（含变异手法）** | **留日常层**（不属「一次性有效性验证」） |

判据：一个测试属「测试有效性变异」，当且仅当它**唯一目的**是「把产品代码改坏，证明另一套断言会红」；
只要它还承担日常行为/安全/隔离/门禁的**正向或负向**覆盖，就必须留在日常层。

**留在日常层、不得搬走的**（判据 1 的分类红线，守卫机器化）：

- 安全/鉴权/隔离/门禁防伪绿（`families` 三大家族）的负向用例 —— 它们是日常判别力，不是一次性验证；
- `g627-host-compat-narrowing.test.ts` 的**正向判据 + hermetic**；
- `g428-win-os-ledger.test.ts` 的「未构建 ⇒ fail-closed」—— 那是门禁诚信语义，不是变异对照。

**临时物纪律**（判据 4）：变异入口只在 `<repo>/tmp/mutation-*`（已 `.gitignore`）建临时根，
运行结束（含失败/异常）`rm -rf` 并复核消失；`--keep` 供人工排查且不影响判定。打包层只读 `dist/`，
`core/tests/mutations/` 永不进发布包。

**新测试作者怎么用**：新写/改了断言的测试**首次**要证明它「改坏必红」→ 把该验证写成
`core/tests/mutations/<name>.mut.ts` 并登记进 `mutation.suites` → 跑一次入口 →
把命令与 PASS/FAIL 写进留痕（`--evidence`）→ 之后普通回归**不再**重复跑它。

## 5. 分层入口只做「集合展开」

`scripts/test-tier.mjs` 的唯一职责是**算出文件列表**，然后把**显式文件路径**原样交给
`scripts/run-tests.mjs`（`spawn`，`stdio: inherit`）。判定**全部继承**：

- 干净事件通道计数、三方交叉校验（事件汇总 ↔ 逐事件 tally ↔ 人类可读汇总）
- 逐文件**完成事件**覆盖断言（目标集合 ≡ 真正产出的文件集合）
- `NODE_OPTIONS` 选集/分片开关 fail-closed 拒绝
- `skipped` / `todo` / `cancelled` 不得伪装全绿、空集合 exit 2、退出码与计数矛盾判红

入口**不复制**上述任何逻辑（守卫断言入口源码里不存在 `parseEventChannel` / `coverageProblems` /
`cleanTestEnv` 等判定符号），并**自行**判空集（不依赖下游）与**原样透传**下游退出码。

入口自身另有一道 **fail-closed 清单自检**（在展开集合之前，不依赖下游、也不依赖守卫文件是否被选中），
优先级固定、逐条点名：

1. **focused 不得是层级**：`manifest.tiers.focused` 存在、或任一层 `include` 含 `focused` / 以 `focused` 开头
   ⇒ 立即判红（否则会被当普通层跑绿 —— 这是本轮的返工重点）；
2. **层内缺失**：某层/`microTests` 登记了磁盘上不存在的文件 ⇒「层级「X」登记了磁盘上不存在的文件：<名>」；
3. **未分类**：磁盘有文件不属于任何层也不属 `microTests` ⇒ 判红；
4. **层为空**：登记的层没有任何文件 ⇒ 判红。

（前三条的**顺序**是有意的：删掉一条登记会让文件同时表现为「缺失」与「未分类」，若先报未分类，真实原因就被掩盖。）
守卫测试用 `TEST_TIER_MANIFEST=<变异副本>` 让**真实进程**跑入口逐条验证（含合法清单的正向对照）。

## 6. 一致性守卫

`core/tests/g629-tier-manifest.test.ts`（22 个用例）守这些事：

1. 日常梯度**严格真子集链** `shakedown ⊊ integration ⊊ full`（相邻层**文件数相等**即判红，红因固定措辞
   「文件数相等（n）⇒ 不是真子集」）+ 层间不重复登记；
2. `everything = full ∪ microTests = 磁盘`：full 与 microTests **不相交**、并集与磁盘**双向相等**；
   磁盘出现未分类新文件 ⇒ fail-closed 判红并**点名**；**登记了磁盘上不存在的文件** ⇒ **专属**红因
   「层级「X」登记了磁盘上不存在的文件：<名>」，且**排在「未分类」之前**（否则删登记的真正原因被掩盖）；
3. `focused` **不是层级**：不得出现在 `tiers`、不得被任何层 include；专题非空、有目的说明、文件真实存在；
4. **三大家族必须有日常覆盖**（g-713 改造后）：**`manifest.families` 是唯一成员来源** ——
   遍历**每一个家族的每一个成员**，逐项核验「文件存在」+「属于日常层（`shakedown`/`integration`）」+
   「未下放 `microTests`」；红因**点名具体家族与文件**（含文件实际所在层）。
   测试内的 `REQUIRED_FAMILIES` 只是**下限名单**：它**只**防关键成员被从**对应家族**抹去，**不再**承担全量枚举
   （条目数不得 ≥ 该家族成员数，否则判「退化成全量枚举、职责越界」）。
   **不得把家族摊平后看并集**：旧实现摊平导致「错放到别的家族」因并集未变而静默通过；
   现在按家族判定，成员若以 `{ file, "g713-family" }` 形式**自证归属**，自证家族与登记家族不一致即判红
   （源码级守卫禁止 `Object.values(manifest.families).flatMap` 回潮）；
   **g-716：归属自证是常态而非可选项** —— 真实清单 42 份文件（45 条登记，其中 3 份跨族重复登记）**全部**
   写成对象形态：单一归属写 `"g713-family": "<族 id>"`，跨族成员写 `"g713-family": ["security","isolation"]`
   （每处登记都必须被自证覆盖）。缺自证、自证漏掉登记所在家族、自证指向不存在的家族、
   跨族只自证一族 —— 各自专属判红。**任何读取 `manifest.families.<id>.files` 的消费方必须先归一化成员形态**
   （`typeof e === "string" ? e : e.file`），不得直接对条目做 `.includes` / `.replace` / `String()`：
   `g629`、`g644-mutation-suite`、`scripts/test-mutation.mjs`、`g660` 四处已同步改造；
5. `microTests` **逐项复算代码证据**：断言数 ≤8、非家族、不 `import …/dist/…`、确实被排除在 full 外；
6. **反向变异必红**（对**同一套**判据函数 `manifestProblems` 施加变异；每条都断言**专属红因原文**，
   并显式断言**不是**别的红因冒充 —— 例如变异⑦ 先把下放项的 `why` 给足长度，确保红因是**家族规则**而不是
   「why 长度」；变异② 断言红因是「文件数相等」，并断言该变异**不得**触发「层为空」）：
   ①登记了磁盘上不存在的文件 ②上层等于下层 ③新增未分类文件（真写进 `tmp/` 再真 `readdir` 读回）
   ④把家族文件移出日常层 ⑤专题集合为空 ⑥把 focused 当层级 include / 放进 `tiers`
   ⑦把家族文件下放到 microTests ⑧`uncertain[].tier` 与实际层不符 / 用了非层名；
7. **结构化的 `uncertain`**：每条必须给 `tier` 字段（`shakedown`/`integration`/`full`/`everything`），
   且与该文件**实际所在层**精确一致 —— 自由文本的层声明不再被接受（此前 4 条声明与实际不符）；
8. 入口/闸门契约：`TEST_GLOB` 字面量逐字不变、入口只 spawn 显式文件、不出现判定符号；
   **真进程**负向对照：未知层 / 未知专题 ⇒ `exit 2`；**入口自身**的 fail-closed —— 用
   `TEST_TIER_MANIFEST=<变异副本>` 让入口跑 `tiers.focused` / `include: ["focused"]` / 缺失文件 / 未分类文件，
   全部必须 `exit≠0` 并点名原因（合法清单作正向对照必须 `exit 0`）。

**新增测试文件时**：把它登记进 `core/tests/tier-manifest.json` 的某一层 `files`（并考虑 `labels`、
是否属于某个 `focused` 专题），否则下一次跑该守卫就会 fail-closed 判红并点名。
**变异测试例外**：登记进 `mutation.suites`（不是任何层），文件放 `core/tests/mutations/*.mut.ts`。

**g-713 拆文件**：`g667-note-archive.test.ts` 原在 `full` + `perf`，同时含安全语义与计时断言。
现在拆成两个文件：`g667-note-archive.test.ts`（① ② ④–⑨：边界/审计/绝不自动/失效语义/客户端/旧权威安全/
投影一致性）在 **`shakedown`**（安全家族日常覆盖，零真实宿主、约 1s）；`g667-note-archive-perf.test.ts`
（原 ③ 量化性能，断言与阈值逐字未改）只在 **`full`** + `perf` 标签、按需单跑。两者共用
`core/tests/_g667-archive-fixtures.ts`（非 `*.test.ts`，不进分层全集），各自一方**独立根命名空间**。

### 6.1 g-644 变异套件守卫（`core/tests/g644-mutation-suite.test.ts`，8 个用例）

| 判据 | 守卫断言 |
| --- | --- |
| ① 盘点/分类 | `mutation.suites` 恰好覆盖三类历史变异点（g615/g428/g627）、每项有 `class=validation-mutation` + 目的说明；**三大家族文件不得进套件**（红因点名中文家族名） |
| ② 入口契约 | 套件文件必须以 `.mut.ts` 结尾；`run-tests.mjs` 的 `TEST_GLOB` 字面量逐字不变；入口不得 spawn `run-tests.mjs` |
| ③ 物理隔离 | `core/tests` 根目录出现 `*-mutation.test.ts` ⇒ 判红；套件成员出现在任何 `tiers`/`microTests`/`focused`/`labels` ⇒ 判红；`labels.variant` 复活 ⇒ 判红 |
| ④ 临时物 | 入口只在 `<repo>/tmp/mutation-*` 建根、`rm -rf` 并复核消失、不 import `node:os`；打包层不含 `core/tests/mutations` |
| ⑤ 覆盖不丢失 | 日常层仍含 g428/g615-lifecycle/g627-narrowing/g507/g415 等正常回归；变异文件一个都不在分层里 |
| ⑥ 负向对照 | **真进程**：合法清单 `--list` exit 0 → 把 `g615-live-panel.mut.ts` 混回 `tiers.full` ⇒ 入口 exit≠0 并点名「变异混回了日常层」；改名回 `*.test.ts` / 复活 `variant` / 清空套件 / 删套件 / 未知套件 / 缺 `mutation` 块 逐条判红（专属红因，不是子串巧合） |

## 7. 实测数据

逐层明细（文件数 / 测试数 / 墙钟 / 成本来源 / 采样噪声）见 `docs/g629-tier-measurements.md`。摘要：

| 集合 | 文件数 | 测试数 | 墙钟 |
| --- | --- | --- | --- |
| `shakedown`（**日常推荐**） | 206 | 2493 | 46.9 s |
| `integration` | 251 | 3074 | 57.2 s |
| `full` | 258 | 3143 | 94.7 s |
| `everything` | 261 | 3149 | 94.3 s |
| `focused/gate-integrity`（按需专题） | 12 | 166 | 2.8 s |
| `node scripts/run-tests.mjs`（发布门禁） | 261 | 3149 | 96.4 s |

**shakedown 相对全量 ≈ 2.06×**（96.4 s ÷ 46.9 s）—— 这才是日常开发用的层。
加速不来自「少跑测试」（2493 / 3149 ≈ **79%** 的测试仍在其中），而来自**把真实等待/构建链/真实宿主那批最贵的文件移出日常层**；
同机单次采样抖动约 ±10%，故加速比合理区间约 **1.9×–2.3×**。

## 8. 不确定项与已知限制

- 待核验清单见 manifest 的 `uncertain` 字段：每条必须带结构化 `tier`（`shakedown`/`integration`/`full`/`everything`）
  与可选 `labels`，守卫**机械校验**它与文件实际所在层一致 —— 自由文本的层声明（"归 integration"）不再被接受，
  因为它会与真实层级漂移且无人核（本轮修正了 4 条声明与实际不符的条目）。
- `g618-care-wake-compact.test.ts` 实测 61s：既有测试以 60s `waitFor` 上限等待 300s 冷却（等不到即超时再继续），
  **未修改该测试**，只归入 `full` + `perf`。要真正降它需要改测试语义 —— 超出本目标范围。
- 真实等待集中在少数文件上（`perf` 标签即「按需单独跑」的通道），这是 `shakedown` 能保持快的根本原因；
  但**不允许**因此把安全/隔离/门禁家族移出日常层（g614/g507-http-auth-real-host 等单价较高，仍留在 `shakedown`）。

## 9. 新增守卫前的三条判断（g-718：负责人定稿的治理原则）

> 负责人 2026-12-16 定稿：「**产品行为由测试保护，关键测试通过必要的负向对照证明有效，
> 治理质量通过周期性工程审查与实际成本数据评价。到此为止。**」
>
> **这是给人读的判断指南，不是运行时检查**——本节不产生任何新的守卫、门禁或审批环节，
> 也不要求执行者在报文里填报治理指标。判不出来的照常按现有分层与三档执行即可。

新增（或修改）一条守卫时，先依次问下面三句，答不上来就先别加：

1. **它保护什么产品行为？**（原则一）
   用一句可观察的话说出来：坏了会有什么*用户可见*的后果？
   - 答得出 ⇒ 留着，并在注释里写明这句（`g371` / `g643` / `g312` 都是这个写法：先写事故，再写断言面）。
   - 答不出（只能说出「让它长得和以前一样」）⇒ 它是**候选的纯形状守卫**，进待办、按版本复盘处理，
     **不要**为了它再补一条守卫。
2. **它属于关键测试吗？若是，负向对照证明了哪个具体失效？**（原则二）
   - 「关键」的判据：涉及**安全 / 鉴权 / 隔离 / 发布门禁 / 证据真实性**。只有这几类必须做负向对照，
     且对照要能点名**一个具体的失效**（「删掉这行后 `fail-closed` 退化成放行」），不能只说「改坏会红」。
   - 非关键（普通文案、文档、i18n 文本、纯结构快照）⇒ **不受此负担**，不必证明「为何没做变异」。
   - 恒真断言、空转对照不算测试（`compose × pre-render` 已确立的口径）。
3. **它会让「改一句普通提示词」多触及几个文件？**（原则三）
   - 数三个数：要同步改的**源文件**（zh/en 对偶 + 镜像）、被它钉死的**测试断言**、要跟着变的**文档数字**。
   - 若这条守卫让「等价改写一句非契约文案」的触及面明显变大，先问：它锁的是**语义**还是**措辞**？
     锁措辞的断言应改为锁语义，否则每次自然改写都会被判红——这是 g-718 试点量出的实际代价
     （该实例 `g374-results-tools` 仍是**短语白名单**、尚未语义化 —— 见 `docs/g718-guard-practices.md` §1.3.1 的
     过窄/过宽两个反例；已登记为「锁措辞·待语义化」）。
   - 已登记的「锁措辞·待语义化」守卫（`g340`、`g614`、`g374-results-tools F3-b`）**保留不删**；它们有明确产品行为，
     只是在实现上把散文/记号写死，按周期性审查择机语义化（口径见 `docs/g718-guard-practices.md` §2.1）。

**边际：允许纵深，不要求独占红灯。** 同一故障被多个守卫发现是正常的（纵深），
**不要求**「同一故障只能让一个守卫红」，也**不要求**「同义改写必须判红」——非契约性合法同义改写应保持绿。

**治理质量怎么评价**：不用「守卫数量 / 断言数量」，而用**周期性工程审查 + 实际成本数据**
（如本节与 `docs/execution-prompt-cost-baseline.md` 的实测字节；g-718 试点数据见
`docs/g718-guard-practices.md`）。「到此为止」= 不再为治理质量本身增设运行时守卫。
