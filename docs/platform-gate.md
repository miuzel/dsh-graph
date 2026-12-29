# 平台门禁（macOS / Linux 合并执行件）

**执行件**：[`scripts/platform-smoke-test.mjs`](../scripts/platform-smoke-test.mjs)（单文件、纯 Node、零第三方依赖）
**状态（v0.16.1 / g-362）**：执行件已就绪，**Linux（WSL2）侧已实测全绿**（见 §6）；**macOS 侧结论待回填**（见 §7）。
**本页不预先声明 macOS 已验证。**

本页是**一份**跨平台门禁手册：执行件用法、检查分层、macOS 与 Linux 各自可直接粘贴的命令序列、
每项的预期输出与判读口径、取消项及其理由、以及结论回填位置。

> v0.16.0 的 macOS 专用手册 [`docs/macos-gate.md`](macos-gate.md) 已被本页取代（保留作历史记录）。
> 执行件也随之合并：`scripts/macos-smoke-test.mjs` 降为**转发 shim**，原 M1–M4 实现归档在
> [`scripts/archived/macos-smoke-test.mjs`](../scripts/archived/macos-smoke-test.mjs)（内容一字未改）。

---

## 1. 为什么合并成一份实现

v0.16.0 有 `win-smoke-test.mjs`（跨平台 T1–T5）+ `macos-smoke-test.mjs`（M1–M4）。macOS 与 Linux 的
门禁需求高度重叠（同一批 FS/locale 语义、同一批真实风险面），维护两份必然漂移：同一风险面要写两遍、
修一遍漏一遍。g-362 的裁决是**一份实现、平台差异只体现在判定口径与平台标注**：

- **同一份判定代码**：`judgeCaseSensitivity` / `judgeSymlinkRoot` / `judgeMountType` / `judgeConcurrentCas` /
  `judgeAtomicWrite` / `judgeExdev` / `judgeLocaleRoundTrip` 都是纯函数，macOS 与 Linux 走同一分支；
  差异只出现在「今日本机是哪一侧」与 WARN 的**影响说明措辞**（如 APFS 默认不敏感 vs Linux 上非 POSIX 语义）。
- **转发的 T1–T5 结论具平台效力**：在**原生 macOS/Linux** 上跑，`win-smoke-test.mjs` 的 T3–T5 是**真跑**
  （建目标/CAS/实例启动/REST 都真的发生）⇒ 结论**对本平台有效**。win 脚本自己打印的「非 win32 上
  T3–T5 只能证明脚本与代码可跑」是**针对 Windows 真机结论**的免责声明（发布红线 1），执行件会把这两层
  明确分开打印，避免误读。
- **不保留第二份实现**：`scripts/linux-smoke-test.mjs` 不存在（本目标明确不加）；旧 macOS 路径只留 shim，
  `core/tests/g362-platform-gate.test.ts` 用结构守卫钉住「shim 里不得出现任何判定函数/判定表」。

---

## 2. 执行件位置与用法

```text
node scripts/platform-smoke-test.mjs --skip-build                       # 秒级：P1–P3 + M4（跳过依赖 dist 的 P4/P5/P6）
node scripts/platform-smoke-test.mjs --static-only .                    # 秒级：P1–P6 + M4 + 转发的 T1 静态门禁
node scripts/platform-smoke-test.mjs --tarball ~/dsh-graph-<ver>.tgz    # 完整门禁：P1–P6 + M4 + 转发的 T1–T5
node scripts/platform-smoke-test.mjs --self-test                        # 离线自检（本脚本 + win-smoke）
node scripts/macos-smoke-test.mjs …                                     # 旧路径：打印取代提示后原样转发给新件
```

| 选项 | 作用 |
| --- | --- |
| `--tarball <file>` / `--spec <spec>` / `--path <dir>` / `--static-only <dir>` | 与既有 `win-smoke-test.mjs` 同义，**原样转发**（四者互斥；`--self-test` 可并存） |
| `--self-test` | 离线自检（本脚本判定逻辑 + 转发的 win-smoke 自检），不跑平台探针 |
| `--port` / `--profile` / `--dsh-home` / `--dsh` / `--timeout` | 一并转发 |
| `--repo <dir>` | 仓库根（默认本脚本所在目录的上一级） |
| `--temp-root <dir>` | 探测沙箱根（默认 `<repo>/tmp/platform-gate`） |
| `--skip-build` | 跳过依赖已构建 `dist/core/*.js` 的 P4/P5/P6（未 `pnpm build` 时）；**如实降级为 WARN，不伪装 PASS** |
| `--keep-temp` / `--json` | 保留探针临时目录 / 额外打印机器可读结果 |
| `--h3-dispatch-json <file>` | **H3 真机/实例事实**（g-475）：隔离实例上三条派发路径的 `child_id` 与错误；不给则 H3 显式 `SKIP`（见 §3.5.2）。等价环境变量 `DSH_GATE_H3_DISPATCH_JSON` |
| `--dsh-root <dir>` | 组合声明来源（DSH 安装目录或其 `node_modules`），可重复 / 可逗号分隔；等价环境变量 `DSH_GATE_DSH_ROOT`。不给则自动发现（仓库/工作目录 `node_modules`、当前 Node 的全局 `node_modules`、`npm root -g`（Windows 经 `npm.cmd` + shell）、Windows 的 `%APPDATA%\npm\node_modules` 与 `%LOCALAPPDATA%\npm-cache\_npx\**\node_modules`、DSH 自己的 `~/.dsh/profiles/**/node_modules`；g-477 补全） |

**转发的执行件 `win-smoke-test.mjs` 另有自己的入口**（g-428 新增两项；Windows 真机门禁按第 1 行执行）：

```text
node scripts/win-smoke-test.mjs --self-test            # 秒级：判定逻辑 + 台账 + 步骤清单 + H 系列判定的自检（必须打印「自检全部通过。」）
node scripts/win-smoke-test.mjs --static-only .        # 秒级：T1 静态门禁 + T1 台账层 + T1 派发可用层 + T1 H 系列组合探针层，并打印完整覆盖清单
node scripts/win-smoke-test.mjs --mutation-check       # 分钟级：负向对照（需已构建 dist/），实拍「定向突变必红」（g-428 三条 + g-475 H 突变①②）
node scripts/win-smoke-test.mjs --tarball <tgz>        # 完整门禁（含 Windows 真机门禁的 T1–T5 + 32 步生命周期 + H 系列）
node scripts/win-smoke-test.mjs --static-only . --h3-dispatch-json <facts.json>   # 带真机派发事实的 H3（见 §3.5.2）
```

**退出码**：`0` = 无 FAIL 且转发的执行件通过；`1` = 有 FAIL 项（或 `--self-test` 失败）；`2` = 用法错误
（未知选项、互斥来源）；其余 = 转发执行件的退出码。WARN **不**导致非零退出（只报告风险并要求人工判读）。

**沙箱纪律（必须遵守）**：`TMPDIR`、`--dsh-home`、npm 缓存一律落**仓库内 `tmp/`**——
沙盒（workspace-write）只允许写工作区，且 P1/P3 的大小写与挂载探针**只有与 graph root 同一文件系统**
才有意义（系统 `/tmp` 在 macOS 上是软链、在 WSL2 上常是 tmpfs）。执行件默认即如此，并会在报告里打印实际路径。

---

## 3. 检查分层

### 3.1 六项平台探针（P1–P6，判定口径随平台标注）

| 项 | 检查内容 | PASS | WARN | FAIL |
| --- | --- | --- | --- | --- |
| **P1** | 大小写敏感性：同目录建 `A` / `a`（文件 + 目录），看是否互相别名（同 inode / 同名归一） | 大小写敏感（两个不同实体） | 不敏感：仅大小写不同的 slug/id 会互相别名 ⇒ 附**平台口径**的影响说明（macOS 点出 APFS 默认不敏感；Linux 上的 vfat/exFAT 等点出非 POSIX 语义） | —— |
| **P2** | 软链 root 边界：显式传入**含软链**的 root 必须被拒（`graph root symlink is not allowed`），**物理路径**必须通过 | 两者都成立 | 未构建 `dist` / 无法建软链（未实测，不冒充通过） | 软链 root 未被拒（守卫失效）**或**物理路径也被拒（会话打不开看板） |
| **P3** | 挂载类型识别：读 `/proc/mounts`（Linux）或 `mount(8)`（macOS，先规范成同一形状），按最长前缀定位目标 FS，并用 `statfs` magic 交叉验证 | 本地盘（ext4/xfs/btrfs/apfs/hfs…） | 网络挂载（cifs/nfs/smb/sshfs…）/ tmpfs / WSL drvfs(`/mnt/*`) / overlayfs 叠加在非本地盘上 ⇒ 附影响说明（锁、原子性、易失性、别名） | —— |
| **P4.a** | 并发 CAS：4 个独立进程以同一 `base_tags` 抢写 | 恰好 1 成功 / 3 冲突 / 0 异常 | 未构建 dist 或 `--skip-build` | 出现 2 成功、0 成功、或任何异常 |
| **P4.b** | 原子写：16 并发写者 + 轮询读者（目标 FS 上） | 写者全成功、0 次撕裂读、最终内容完整、无 `.tmp.` 残留 | 同上 | 撕裂读 / 终态不完整 / 写者失败 / 有残留 |
| **P5** | 跨 FS `rename` 的 `EXDEV`：对可写的**第二文件系统**实测，并核对发布物 `replaceFileAtomic` 如实上抛（不静默降级为拷贝） | EXDEV + 源保留 + 目标未落地 + 代码上抛 | 无可写第二 FS（未实测）/ 非 EXDEV 错误（环境问题） | 静默降级为拷贝 / EXDEV 后源文件丢失 / 目标意外落地 |
| **P6** | locale / 编码：`LANG=C`、`LC_ALL=C` 下 `createGoal`(CJK 标题) + `setGoalDescription`(CJK 正文)，标题与正文**逐字节**出现在 `goal.md`、整文件 utf8 往返无损、`prompts` 资产逐字节可读且含非 ASCII | 全部成立 | 未构建 dist | 任一字节往返失败（locale 下的静默 mojibake 是真实数据损坏） |

### 3.2 平台无关附加检查：M4 发布脚本可移植性审计（承自 g-359）

`M4` 扫描 `scripts/*.sh|*.mjs`（顶层）与 `core/tests/**`，命中 `LINUX_ONLY_PATTERNS`（GNU/BSD 差异表：
`renameat2`、GNU `mv` 专有选项、`readlink -f`、`stat -c`、`md5sum`、`sha256sum`、无 backup 后缀的 `sed -i`、
`grep -P`、`date -d`、`cp --reflink`、无模板的 `mktemp -d`），逐处判「已被能力探测+回退覆盖」或「隐患」：
**发布/测试路径里的隐患 ⇒ FAIL**；`scripts/archived/**` 只列 INFO（非发布路径）；模式定义表自身豁免。
它守的是**发布脚本对 macOS/BSD 的可移植性**，与在哪台机器上跑无关 ⇒ 合并后仍保持存活并导出
（`LINUX_ONLY_PATTERNS` / `scanLinuxOnlyAssumptions` / `collectScanFiles` / `isCommentLine` / `ignoredLineMask`），
`core/tests/g359-macos-gate.test.ts` 的两个 M4 用例即从**新件**导入这组导出。

**已知盲区（2026-10-06 真机证伪，g-434）**：M4 是**静态**审计 —— 它在 0.19.7 候选期判定 PASS 的同一时刻，
`scripts/build.sh` 在原生 macOS 上**必然中止**：`行 112: STAGE_ROOT_REL<0xEF>: 未绑定的变量`
（macOS 自带 bash 3.2 在 UTF-8 locale 下把 `$VAR` 后**紧跟的多字节字符首字节**并进变量名 ⇒ `set -u` 判未绑定）。
该形态不在 `LINUX_ONLY_PATTERNS` 的 GNU/BSD 差异表内，且静态表天然覆盖不到「解释器版本语义差异」这类陷阱。
⇒ 此类缺陷改由 `core/tests/g434-script-var-multibyte-guard.test.ts` 断言（文件集非空 + 该模式 0 命中 +
判别力自检）；真机事故、根因与处置见 §7.4。

### 3.3 转发的既有门禁（T1–T5，由 `win-smoke-test.mjs` 执行）

不复制其逻辑，`--tarball/--spec/--path/--static-only/--self-test` 原样转发。在**原生 macOS/Linux** 上运行时，
其 T1–T5 结论**对本平台具平台效力**（T3–T5 真跑）；**Windows 真机结论仍必须由负责人在原生 Windows 上执行
`node scripts/win-smoke-test.mjs --tarball <tgz>`**（发布红线 1）——三条红线与职责边界见根 `AGENTS.md`「发布门禁」。

### 3.4 Windows 真机门禁的覆盖清单（g-428：清单式全覆盖 + 防漂移）

**动机是真实漏检，不是理论风险**：v0.18.0 的 Windows 真机 T1–T5 **全绿**（见 §7 回填表），却漏掉了
g-427 —— **目录形态的目标移入版本泳道在 Windows 上必然 EPERM、重试永不收敛，还会留下一个空目标目录**。
根因不在判定口径，而在**覆盖面**：旧 T3 只调 `init / createGoal / setCriteria / setGoalTags / validate`，
看板的**文件系统生命周期零覆盖**，而缺陷正落在那条无人走过的路径上。

故 `win-smoke-test.mjs` 现在由四层组成，**任一层不成立即判红**：

| 层 | 内容 | 判红条件 |
| --- | --- | --- |
| **T1 台账层** | 静态枚举产品代码（`core/*.ts`、`dsh-graph-host/index.js`、`lib/**/*.js`）里的每一个 OS 相关调用点，逐项登记「风险面 + 映射（`ws:<冒烟步骤>` / `pg:<平台探针>`）或豁免理由」 | **未登记 ⇒ 红**；命中数或顶层函数集合与清单不一致（漂移）⇒ 红；清单项在实现里消失（幽灵项）⇒ 红；映射指向不存在的步骤/探针 ⇒ 红；豁免理由过短 ⇒ 红 |
| **T1 派发可用层**（g-473，新） | 对**真正会跑起来的**那份代码静态断言「harness 工具名平台无关性」：`core/ops.ts`（仓库根）或编译产物 `core/ops.js`（已安装包）里**带引号的 `"bash"` 只允许出现在两处**——候选表 `SHELL_TOOL_CANDIDATES = ["bash", "pwsh"]` 与平台回落 `win32 ? "pwsh" : "bash"`；并自证解析/诊断接线在册（`SHELL_TOOL_SLOT`、`SHELL_TOOL_CANDIDATES`、`{{shell}}` 占位符、`diagnoseDispatchCapability`、`dispatch.capability_missing`）。风险面与事故留痕见 §3.4.6 | 白名单 / 必需清单 / 文案里出现硬编码 shell 名（= 回退修复）⇒ 红；接线缺失 ⇒ 逐项红；既无 `core/*.ts` 也无 `core/ops.js` ⇒ **WARN 降级**（不伪装 PASS） |
| **T3 清单式生命周期** | 真跑安装包的 `core/ops.js`：32 步看板文件系统生命周期，每步都断言**磁盘最终状态** | 任一步失败；步骤清单与实跑集合不一致；失败路径文案泄漏平台错误码；盘面出现双份/残留空目标目录/锁残留；`tx.persist_failed` 计数不符 |
| **负向对照** `--mutation-check` | 对已构建包的 `core/ops.js` 做定向突变，实拍「对应检查必红」 | 突变后仍全绿（对照无鉴别力）；基线（未突变）已红；旧顺序突变未泄漏 EPERM（说明「不泄漏错误码」这条断言没有鉴别力） |

#### 3.4.1 T1 台账层：按文件的风险面与覆盖方式

当前清单 **65 项 / 命中 253 处 / 扫描 16 个文件（其中 9 个文件含 OS 调用点）/ 忽略处数 0**
（`忽略处数` 每次都打印；有意的例外只能走**成对标记** `dsh-win-os-ledger:ignore-os-sites` … `:end-…`，
标记不配对直接抛错，不存在静默放宽）：

| 文件 | 登记项 | 命中 | 覆盖方式（映射 / 豁免） |
| --- | --- | --- | --- |
| `core/ops.ts` | 22 | 133 | 冒烟 16 步 + 探针 P4.b + 豁免 2 |
| `core/platform.ts` | 12 | 40 | 冒烟 3 步 + 探针 P4.b/P1 |
| `core/transaction.ts` | 10 | 42 | 冒烟 2 步 + 探针 P4.b |
| `core/events.ts` | 6 | 10 | 冒烟 1 步 + 探针 P4.b |
| `core/version-lane.ts` | 5 | 13 | 冒烟 1 步 + 探针 P1 + 豁免 3 |
| `dsh-graph-host/index.js` | 4 | 7 | 冒烟 1 步 + 豁免 3 |
| `core/root.ts` | 3 | 4 | 冒烟 2 步 + 探针 P2 + 豁免 1 |
| `core/worktree.ts` | 2 | 3 | 豁免 2 |
| `core/cache.ts` | 1 | 1 | 豁免 1 |

**豁免项（12 项，全部带理由；「同 API 语义已由其它步骤覆盖」也算理由，但必须指名是哪个步骤）**：

| 站点 | 风险面 | 豁免理由 |
| --- | --- | --- |
| `core/cache.ts#statSync` | 看板缓存新鲜度探测（mtime+size，只读） | 只读探测、无平台分叉，不进 T3 写路径 |
| `core/ops.ts#caseAlias` | 附件路径的卷大小写别名解析（g-364） | 需真实大小写不敏感卷或注入；平台语义由 `pg:P1` 探测，注入复现见 `core/tests/g364-*` |
| `core/ops.ts#crlf` | 用户文本 CRLF 归一（纯字符串，无 FS 语义） | 字符串归一、无平台分叉；Windows 真机由 T3 全链路读写间接覆盖 |
| `core/root.ts#statSync` | git 元数据 mtime 探测（根新鲜度） | 仅只读 git mtime 探测，无写路径 |
| `core/version-lane.ts#renameSync` | 版本目录改名（`renameVersion`） | 版本改名走独立入口、T3 不触发；目录 rename 同 API 语义由 `ws:T3.layout_s1_to_version` 覆盖 |
| `core/version-lane.ts#rmdirSync` | 版本目录自底向上删除 | `deleteVersion` 走独立入口、T3 不触发；rmdir 空目录同 API 语义由 `ws:T3.layout_s1_to_backlog` 覆盖 |
| `core/version-lane.ts#rmSync` | 版本删除的文件清理 | `deleteVersion` 走独立入口、T3 不触发；rm 同 API 语义由 `ws:T3.dir_delete_archived` 覆盖 |
| `core/worktree.ts#mkdirSync` | worktree 目录创建（`.worktrees`） | worktree 管理需 git 仓库，不在看板冒烟范围 |
| `core/worktree.ts#realpathSync` | worktree 路径 realpath（软链保护） | 同上；软链 root 边界另见 `pg:P2` |
| `dsh-graph-host/index.js#crlf` | 去重键的 CRLF 归一 | 宿主端字符串归一，无 FS 语义 |
| `dsh-graph-host/index.js#realpathSync` | workspace canonical key / worktree 真实路径 | 宿主 workspace 归一由 T4/T5 间接覆盖；软链拒绝见 `pg:P2` |
| `dsh-graph-host/index.js#statSync` | 文件 mtime 探测（REST 载荷） | 只读探测；REST 读路径由 T5 覆盖 |

**显式非目标 API**（口径也登记在案，避免「为什么不查它」变成隐性判断）：
`readFileSync` / `writeFileSync` / `appendFileSync`、`readdirSync`、`existsSync`、`cpSync` / `copyFileSync`、
`chownSync` / `utimesSync` / `watch` / `watchFile`、`closeSync` / `readSync` / `writeSync`。

> 完整的 65 行清单（含每项的顶层函数名与命中数）由执行件打印：
> `node scripts/win-smoke-test.mjs --static-only .` ⇒ 「覆盖清单（文件 | API | 命中 | 顶层函数 | 风险面 | 映射/豁免）」。
> **不要**把那份清单手工抄进文档（必然漂移）：本页只写**汇总与豁免理由**，真源是 `OS_SITE_ROWS`，
> 一致性由 `core/tests/g428-win-os-ledger.test.ts` 钉住。
>
> 台账需要**产品源码**（`core/*.ts`）：在仓库根运行时扫描仓库源码；若在仓库之外、只对着一个已安装的
> 发布包运行（包内只有编译产物 `dist/core/*.js`），台账层会**如实降级为 WARN**并提示改用
> `--static-only .`，**不会**伪装 PASS。⇒ **Windows 真机门禁请在仓库根执行**（`git clone` 后 `bash scripts/build.sh` 再跑）。

#### 3.4.2 T3 清单式生命周期：32 步，每步都核对磁盘

| 分组 | 步骤（id） | 每步断言的磁盘事实 |
| --- | --- | --- |
| 基座 | `init_create` / `set_criteria` / `tags_write` / `tags_cas_overwrite` / `tags_cas_conflict` / `tags_clear` | 建目标/判据落盘；标签 CAS 的三态（写、覆盖、冲突必被拒） |
| 布局往返 | `layout_s1_create` / `layout_s1_to_version` / `layout_s1_to_standalone` / `layout_s1_to_backlog` / `layout_s1_to_standalone_again` | 目录形态 ↔ 扁平形态双向搬迁：**源位置必须消失、目标必须完整**（`goal.md` + `cards/`），且该目标在整块板上**恰有 1 份** |
| 卡片 / attempts / 附件 | `cards_own_and_shared` / `attempts_dir_present` / `attachments_store_delete` / `memory_roundtrip` | 目标自有卡与共享卡各自落盘；`attempts/` 随目标**整体**搬迁；附件原子删除走 trash 往返；记忆 jsonl + 锁往返 |
| 锁 | `tx_lock_reclaim` / `tags_lock_stale_reclaim` | 正常释放、死进程抢占、坏锁隔离回收；陈旧标签锁（死 PID + 过期 mtime）回收 |
| 生命周期（g-427 形态） | `lifecycle_move_dir_with_extras` / `lifecycle_move_back_to_version` / `lifecycle_archive_version_form` / `lifecycle_unarchive_version_form` / `lifecycle_postpone` / `lifecycle_backlog_dir_to_version` | **目录形态带 `cards/`+`attempts/` 搬迁**（g-427 现场）：归档 / 取消归档 / 暂缓（→ backlog 目录形态）/ 目录形态 → 版本泳道 |
| 失败路径 | `delete_fixture_create` / `failure_nonempty_target` / `failure_retry_converges` | 预置**非空**目标目录 ⇒ 明确业务错误（含目标路径 + 「已存在/非空」语义，**无平台错误码**），源与阻碍物都完好，`tx.persist_failed` 恰好 +1；排除阻碍后**重试收敛** |
| 扁平形态 + 删除 | `flat_create_and_move` / `flat_archive_unarchive` / `dir_delete_archived` / `flat_archive_delete` | 扁平 backlog ↔ 独立互转；归档后删除（目录形态连 `cards/`+`attempts/` 整目录清掉、扁平形态清 `.md`）；`goal.deleted` 事件落地 |
| 收尾 | `locks_and_board_summary` / `validate` | 无锁/临时产物残留、无残留空目标目录、**全板目标无重复**、`persistFailed == 预期`；`validate` 返回空 |

两条**结构性**自证（防止覆盖面被悄悄删小）：

1. **清单 ≡ 实跑**：执行件内的 `WIN_SMOKE_STEP_IDS` 必须全部真的跑过，且实跑集合里不得出现清单外的步骤（双向）。
2. **`--self-test` 反查**：`--self-test` 断言每个步骤 id 都出现在内嵌冒烟源里，并断言关键算子
   （`moveGoal` / `archiveGoal` / `unarchiveGoal` / `postponeGoal` / `deleteGoal` / `storeAttachment` /
   `deleteAttachment` / `addCard` / `setGoalTags` / `validate` …）与盘面断言（「源位置未消失」「在板上出现 N 份」
   「未随目录整体搬迁」「残留空目标目录」「锁/临时产物残留」）仍在文本里。

#### 3.4.3 负向对照：`--mutation-check`（判定力必须被实拍）

Linux 上**无法**用「还原旧顺序」自然复现 g-427（POSIX 的 `rename(dir, emptyDir)` 会成功），故对照以
**定向突变**做成，并且**先跑一次未突变基线**证明红是突变引起的：

```text
node scripts/win-smoke-test.mjs --mutation-check            # 需要已构建 dist/（worktree 内先 bash scripts/build.sh）
```

| 突变 | 期望结果 |
| --- | --- |
| 基线（未突变，同一夹具） | 32 步全通过、`validate` 空 |
| ① 还原 g-427 旧顺序（先建目标目录再 rename） | 首个失败步骤必须落在 **g-427 形态步骤**里，且文案**泄漏 `EPERM`** ⇒ 同时证明「不泄漏平台错误码」这条断言有鉴别力 |
| ② 搬迁退化为复制（残留双份） | 必须报出「该目标在板上出现 2 份」 |

突变形状识别失败（源码结构变了）⇒ 返回 `null` 并**判红**，绝不做一次静默无效的对照。

#### 3.4.4 v0.18.0 漏检记录（g-427，必须留痕）

| 项 | 内容 |
| --- | --- |
| 现象 | Windows 真机把**目录形态**目标移入版本泳道**必然 EPERM**；**重试永不收敛**；并在目标位置留下一个**空目标目录**；错误文案直接抛平台错误码 |
| 当时结论 | v0.18.0 Windows T1–T5 **全绿**（§7 回填表那一行）——因为旧 T3 完全不碰看板文件系统生命周期 |
| 影响面 | 单机用户的**常规操作**（目标归类到版本、归档、暂缓）在 Windows 上会失败；POSIX 上不可复现 ⇒ Linux/WSL2 全绿**不能**发现 |
| 修复 | `core/ops.ts` 新增 `renameDirInto`（只建父目录、回收遗留空目标目录、抛带路径与「已存在/非空」语义的 `GraphError`），4 个调用方（`moveGoal` / `archiveGoal` / `unarchiveGoal` / `postponeGoal`）统一改走它 |
| 防再犯（本目标） | 覆盖面上移到**清单式**：台账层逐调用点登记 + T3 32 步生命周期 + 每步盘面断言 + 清单≡实跑 + `--mutation-check` 必红实拍 |
| **仍未关闭** | **Windows 原生真机结论未取得**（本目标只在 Linux 上验证脚本与判定力）。README 与 §7 必须如实标注「未执行真机门禁」，真机结论由负责人在原生 Windows 上跑一次后回填 |

#### 3.4.5 维护指令（改了产品代码或加了步骤怎么办）

1. **新增/改动任何 OS 调用点** ⇒ `node scripts/win-smoke-test.mjs --static-only .` 会打印
   `[FAIL] OS 调用点覆盖清单（台账层） — … [unregistered] core/xxx.ts#renameSync …`；
   在 `scripts/win-smoke-test.mjs` 的 `OS_SITE_ROWS` 里补一行
   `["core/xxx.ts", "renameSync", <命中数>, ["<顶层函数>"], "<风险面>", "ws:<步骤>|pg:<探针>|exempt:<理由>"]`
   后复跑即可（映射必须指向**真实存在**的步骤/探针 id，否则判红）。
2. **新增冒烟步骤** ⇒ 把 id 加进 `WIN_SMOKE_STEP_IDS`，并保证内嵌冒烟源里真的 `step("<id>", …)`（否则 `--self-test` 判红）；
   若属 g-427 形态（目录搬迁）还要加进 `G427_FORM_STEP_IDS`。
3. **改动判定逻辑** ⇒ 在 `selfTest()` 里补**正反例**（真问题必红 + 干净样本必绿），再跑
   `node scripts/win-smoke-test.mjs --self-test`（必须打印 `自检全部通过。`）。
4. **每次改动后**跑三件套：`--self-test` / `--static-only .` / `--mutation-check`，外加
   `node scripts/platform-smoke-test.mjs --skip-build` 与 `--static-only .`（P1–P6 + M4 不得回退），
   最后跑整套件自证闸门 `node scripts/run-tests.mjs`。
5. **改动失败路径判据**（`judgeExpectedFailure`）⇒ 目标路径比对**必须**走 `posixPath` 归一化：产品文案里的位置来自平台
   `join()`（Windows 上为反斜杠），而夹具的 `expectedPath` 由 POSIX 拼接 ⇒ **裸 `includes` 在真机上恒假**，会把
   **正确的**业务错误判成「未包含目标路径」（2026-10-06 真机实测过一次假红，现场修正提交 `e313233`，见 §7.1）。
   `--self-test` 与 `core/tests/g428-win-os-ledger.test.ts` 各有一条**正例**（反斜杠文案 + 斜杠期望路径 ⇒ 判绿）
   与一条**反例**（确实缺路径 ⇒ 仍判红）钉住；归一化**不得**演变为放宽判定（缺路径必须仍判红）。
6. **改动派发可用层**（§3.4.6）⇒ 判定逻辑在 `auditDispatchToolPortability` / `DISPATCH_WIRING_REQUIRED`：
   新增 shell 候选或新增「必须存在」的接线项时同步登记该表，并在 `selfTest()` 的
   「派发可用正例/反例」两组样本上复查（反例必须判红：白名单里硬编码 shell 名、接线缺失各一）；
   另有一条**真源核对**：`--self-test` 会用当前仓库源码重扫一次，硬编码 shell 名或接线缺失即判红。
   所有消费点：`--static-only <repo>`（扫产品源码）、完整门禁（扫**已安装包**的 `core/ops.js`，即真正会跑的那份代码）。
   产品代码侧的对应断言在 `core/tests/g473-tool-capability-probe.test.ts`（四组合 × 三路径 + 负向对照）。

#### 3.4.6 「harness 工具名依赖」风险面（g-473，必须留痕）

**这是与 g-427 并列的第二类真实漏检，且同样「Linux/WSL2 全绿照不出来」。**

| 项 | 内容 |
| --- | --- |
| 现象 | Windows 上 `reviewer`（独立评审）、`collector`（上下文收集）、`executor-minimal`（极简模式执行）三条派发路径**必然失败**：子代理起不来，工具调用报 `tools.restrict() names unknown global tool "bash"` |
| 根因 | ① DSH 在 win32 上**不注册** `bash`，注册的是 `pwsh`（`dsh-tool-pwsh`；preset 里 `tool-bash` 被 `disabled: process.platform === 'win32'` 关掉）；② `@deepseek-ai/dsh-tools` 的 `restrict(filter)` 对**未知名硬抛错**（不是静默忽略）。产品代码把 shell 名硬编码进角色白名单 / 必需清单 / 文案 ⇒ 两个事实相乘即必然炸 |
| 为什么 T1–T5 全绿也照不出来 | T1–T5 只覆盖**安装 / 启动 / REST**层，**不含派发维度**（§7 回填表里 v0.20.1 三行均如实标注「Windows 上『派发可用』维度未覆盖」）⇒ 该维度此前只有 Linux/WSL2 隔离实例上的验证 |
| 天然不可复现 | POSIX 上 `bash` 就在注册表里 ⇒ 硬编码「恰好正确」，本地怎么跑都是绿的；只有 win32 注册表能让它变红 |
| 修复（g-473） | shell 名**不再硬编码**：候选表 `["bash","pwsh"]` + 宿主探针 `tools.get(name, <parent agent>)` 解析（`probe` 优先，无探针回落 `win32 ? "pwsh" : "bash"`）；白名单/必需清单里用槽位常量、按解析结果展开并**与当前 scope 实际存在的名字求交**（缺 `dsh-tool-web` ⇒ `web_*` 静默剔除，不炸）；必需工具缺失 ⇒ 记 `dispatch.capability_missing` 事件 + 可读诊断（点名缺失项/探针来源/候选与回落值）并**不派发**；文案改用解析结果或中性表述 |
| 防再犯（本层） | `auditDispatchToolPortability`：产品代码（或已安装包的 `core/ops.js`）里带引号的 `"bash"` **只允许**出现在候选表与平台回落两处，其余任何位置（白名单/必需清单/文案）出现即判红；并自证解析/诊断接线在册。负向对照实测：把白名单改回硬编码 `bash` ⇒ 本层必红（`--self-test` 的「白名单里硬编码 bash」样本即是该对照） |
| 映射 | 本层不是 OS 调用点，故**不进** `OS_SITE_ROWS`（台账层映射仍是 `ws:` / `pg:` / `exempt:` 三类）；本层的机器可读身份是 `auditDispatchToolPortability` 的判定结果与 `覆盖=` 报告里的 `派发可用=` 段 |
| **仍未关闭** | **Windows 原生真机结论未取得**：本层是**静态**断言（跨平台同结论，Linux 上即可跑），它证明「不会提交未知名给 `restrict()`」，**不替代**真机上的端到端派发验证；真机结论由负责人在原生 Windows 上跑一次后回填 |
| **后续（g-475）** | 本层只问「产品代码有没有硬编码 shell 名」；**「产品与今天的 harness 组合是否一致」由 §3.5 的 H1–H6 探针接管**（含 H3 的端到端派发事实回传通道），本节不再重复 |

---

### 3.5 「harness 组合 / OS 行为差异」风险面（g-475，必须留痕）

**第三类真实漏检**，与 §3.4.4（g-427 目录形态搬迁）和 §3.4.6（g-473 harness 工具名依赖）并列：
前两类分别漏在「看板 FS 生命周期零覆盖」与「派发维度零覆盖」上，本类漏在**覆盖面本身没有盯住
「harness 组合」这个输入面** —— 组合变了（平台条件化 profile 段、装了哪些 `dsh-tool-*`），
门禁却仍在断言产品代码「自己跟自己一致」。

#### 3.5.1 探针清单（H1–H6：单一真源，两件消费）

清单、判定与运行器的**唯一真源**在 [`scripts/win-smoke-test.mjs`](../scripts/win-smoke-test.mjs)
（`HARNESS_PROBE_ROWS` / `judge*` / `HARNESS_PROBE_RUNNERS`）；
[`scripts/platform-smoke-test.mjs`](../scripts/platform-smoke-test.mjs) 只 `import` 并消费，**不定义第二份**。
为什么宿主是 win-smoke 而不是新开 `scripts/lib/`：win-smoke 的契约是「单文件、纯 Node、可单独拷到原生
Windows 上运行」（发布红线 1 的执行件，`win-smoke-test.cmd` 双击即用），新增本地共享模块会让那种拷贝失效；
而 platform-smoke **本来就**依赖同目录的 win-smoke 存在（`forwardSmoke` 直接 spawn 它）。

| 探针 | 覆盖什么 | 判定口径（PASS / FAIL / 降级） | 与既有层的关系（零重复） |
| --- | --- | --- | --- |
| **H1** | shell 工具名解析：平台条件化组合声明 → 插件解析 | PASS = 组合声明里 `tool-bash`/`tool-pwsh` 的 `disabled: !!js process.platform …` 按目标平台求值后**恰好一个启用**，且与 `resolveShellTool()`（探针优先 + 无探针平台回落）**逐平台一致**（win32→pwsh / linux、darwin→bash）；FAIL = 不一致、`disabled` 出现**无法识别的平台形态**、组合声明了未登记的工具插件；WARN = 找不到 DSH 组合声明（未实测，不冒充通过） | g-473 的 §3.4.6 是**静态扫产品代码**（`auditDispatchToolPortability`：带引号的 `"bash"` 只许出现在候选表与回落）；H1 是**读真实组合声明**再与解析结果对账 —— 一个问「代码有没有硬编码」，一个问「代码与今天的组合是否一致」 |
| **H2** | 角色白名单求交（组合工具名台账驱动） | PASS = `reviewer` / `collector` / `executor-minimal`（含 minimal 变体）的 `toolFilterForRole().allow` ⊆ 组合**实际存在**名字集合；shell 槽位解析为组合的 shell 名、另一平台的名字不出现；**负向对照**：注入一个已知不存在的名字必须判红（证明断言非恒真）；注入「缺 `dsh-tool-web`」⇒ `web_*` 静默剔除、注入「缺 shell」⇒ 可读诊断且不派发；FAIL = 越界名字 / 工具插件未登记 / 求交未生效；WARN = 无可导入的 `core/ops.js` | g-473 的产品侧断言在 `core/tests/g473-tool-capability-probe.test.ts`（四组合 × 三路径，**合成探针**）；H2 用**真实组合的工具名台账**驱动同一组 API，并在门禁里跑，故组合一变就红 |
| **H3** | 派发可用（端到端） | PASS = 隔离实例上真实派发三条路径都拿到非空 `child_id`、无 `tools.restrict() names unknown`、无「子代理启动失败」/`child_error`；**SKIP（需真机/实例）** = 未回传真机事实时**显式标注跳过**，禁止静默通过 | §3.4.6 表格里「Windows 上『派发可用』维度未覆盖」这一行的**收口点**：H3 把该维度变成一个可回传、可判定的探针（不再靠人读日志） |
| **H4** | 路径分隔符与大小写语义 | PASS = 反斜杠 / 绝对路径 / `..` 形态的附件名被**可读拒绝**（不静默建目录、不泄漏平台错误码），`a/b.txt` 正常；且**注入**「大小写不敏感卷」时别名解析命中、注入「大小写敏感」时不命中（与真实卷无关，跨平台同结论）；**判定前置条件（g-477 真机发现后新增）**：注入三态必须全部忠实 —— 注入「敏感卷」时引擎**不得咨询真实 FS**，见 §3.5.4；WARN = 无可导入的 `core/ops.js` / `core/platform.js` | **H4.a** 断言产品既有拒绝语义（`storeAttachment`），不同于 T1 台账（那是**静态**登记调用点）；**H4.b** 用 `withCaseInsensitiveVolumeForTesting` **注入**卷语义，P1 量的是**真实**卷 ⇒ 一个测「引擎在两种卷语义下都正确」，一个测「今日本机是哪种卷」 |
| **H5** | CRLF/LF 与编码往返 | PASS = 含 `\r\n` 与星平面字符（🙂）的正文写进 `goal.md` 后**逐字节**读回一致、UTF-8 往返无损且无孤立 `\r`；`results` 机器头字段里注入 `\r\n` 只被**折叠进同一行**（不新增行、字段齐备），正文换行归一为 LF 且逻辑行不丢；WARN = 无可导入的 `core/ops.js` | **P6** 是 locale（`LANG=C`）下 CJK/prompt 的逐字节往返；**H5** 是换行风格（CRLF/LF 混用）+ 机器头**注入折叠** + 星平面字符 —— 正交的两组编码风险 |
| **H6** | 命令拼接与引号 | PASS = `splitCmd` 按空白/**引号分组**解析 `--dsh` 单串（含带空格路径）；`quoteForCmd` / `buildShellCommandLine` 按 cmd.exe 元字符集合 `[\s"&^\|<>]` 加引号且不重复加；**真实 argv 传递**（`shell:false` 与 shell:true 组合命令行）逐字节一致 | 复用 win-smoke 既有的三个函数（不新写一份引号规则）；**新增**的是真实 argv 传递自检 —— 真机/实例轮靠它回传结论（mem 记录的 `--dsh` 引号坑：`--dsh` 取**一个**字符串，带空格路径必须靠引号分组） |

**一行跨平台矩阵结论**（两件执行件都打印**同一形状**，可直接逐项对比）：

```text
harness 组合矩阵 | 平台=<win32|linux|darwin> | H1=… H2=… H3=SKIP(需真机/实例) H4=… H5=… H6=… | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
```

#### 3.5.2 真机/实例事实怎么回传（H3）

H3 需要**真实派发事实**，不接受自报。执行件提供了单一回传通道：

```bash
# 隔离实例上跑完三条派发（reviewer / collector / executor-minimal）后，把事实写成 JSON：
#   { "roles": [ { "role": "reviewer", "childId": "<真实 child id>", "errors": [] }, … ] }
node scripts/win-smoke-test.mjs --static-only . --h3-dispatch-json <facts.json>
node scripts/platform-smoke-test.mjs --static-only . --h3-dispatch-json <facts.json>   # 两件都会判定并与转发的 win-smoke 一致
# 等价环境变量（不想改命令时）：DSH_GATE_H3_DISPATCH_JSON=<facts.json>
```

**不给事实文件时 H3 一律是 `SKIP`，文案逐字为「跳过（需真机/实例）… 不冒充通过」** ——
既不会把「没测」读成 PASS，也不会因为缺事实而把整条门禁判红（真机结论按 §7 回填表留痕）。

#### 3.5.3 维护指令（改了组合、加了工具插件、加了探针怎么办）

1. **新增工具插件**（组合声明里出现新的 `@deepseek-ai/dsh-tool-*`）⇒ H2 会打印
   `[FAIL] … H2 … :: [registry] … 组合声明了未登记的工具插件 …`；
   在 `DSH_TOOL_PLUGIN_REGISTRY` 里补一行 `["@deepseek-ai/<pkg>", ["<工具名>…"] | null, "<非目标理由>"]`。
   登记为「有工具名」时，工具名必须能被该包自己的 `package.json` description 佐证（否则判红 `tool-name-unverified`）；
   声明里的子路径形态（`@deepseek-ai/dsh-tool-subagent-control/list-agents`）按**包名**归一，不必单独登记。
2. **组合声明换了平台条件写法** ⇒ H1 判红 `unknown-platform-condition`；在 `PLATFORM_CONDITION_FORMS`
   里补该形态并同步 `--self-test` 的正反例（`env` 等**非平台**条件明确不在平台条件审计面内，不判红）。
3. **新增 H 探针** ⇒ 三处必须同步（缺一处由 `auditHarnessProbeManifest` / `auditHarnessProbeConsumers` 判红）：
   `HARNESS_PROBE_IDS` + `HARNESS_PROBE_ROWS`（清单）+ `HARNESS_PROBE_RUNNERS`（运行器）；
   两件执行件**自动**消费（`runHarnessProbes` 遍历清单），无需改文件名列表。
4. **改动 H 判定逻辑** ⇒ 在 `win-smoke-test.mjs --self-test` 与
   `core/tests/g475-harness-combo-probes.test.ts` 各补**正反例**（真问题必红 + 干净样本必绿）；
   产品侧修复回退的机器化对照在 `--mutation-check` 的 **H 突变①②**（求交失效 / 候选表退化为只认 `bash`），
   基线未突变时必须 H1/H2 全绿、突变体必须让指定探针判红。
5. **每次改动后**跑四入口（见 §3.4.5 第 4 条）+ §4 的 Linux 序列；Windows 真机按 §5 之外的
   红线 1 流程执行，并把 H 层矩阵行逐字回填 §7。

#### 3.5.4 H4 的判定前置条件：注入三态必须忠实、判定与真实卷解耦（g-477 真机发现）

**第四类真实漏检**：既不是「覆盖面为零」，也不是「判定口径写错」，而是**判定赖以成立的 seam 在真机上
静默失真** —— 口径写着「与真实卷无关，跨平台同结论」，实现却在真机上**落回了真实卷语义**。

**真机现象（Windows Round A，win32/x64 + Node v24.21.0，2026-10-10）**：
`大小写注入：请求=a.txt；不敏感卷→A.txt(aliased=true)；敏感卷→A.txt(aliased=true)` ⇒ H4 **判红**
（H1/H2 另因组合声明发现失效而 WARN，本轮一并修复，见 §3.5.5）。

**根因**：`core/platform.ts` 的 `resolveExistingEntry` 只处理 `caseInsensitiveVolumeOverride === true`，
对 `=== false`（注入「敏感卷」）**没有分支** ⇒ 落到真实 FS 的 `lstatSync(请求名)` 探测；NTFS/APFS 等
**真实不敏感卷**上该探测大小写不敏感地成功 ⇒ 仍返回 `aliased: true` ⇒ **注入语义失效**。
Linux（ext4）之所以「绿」，是因为 `lstat('a.txt')` 恰好 ENOENT ⇒ 返回 `null` —— 用的是**真实卷语义**
而非注入语义，属**碰巧对**；树上测试此前**只注入 `true`**，故该缺陷长期未被发现。

**修复与钉法（最小、零生产行为变更）**：
- `=== false` 补**短路**：只认逐字节同名，其后一律 `null`，**不再咨询真实 FS**；`lstat` 探测**仅**保留给
  `override === null`（生产/未注入）。
- 判定抽成**纯函数** `decideCaseAliasEntry(entries, requested, present, override)`（`resolveExistingEntry`
  退化为薄 FS 包装、只负责采集真实输入）—— **这是本条的机器化关键**：Linux 上「跑一遍探针」**无法区分
  新旧实现**（ext4 上旧实现也返回 `null`），只有把 `present`（真实 FS 是否命中）从判定里显式抽出来，
  才能在敏感卷开发机上把「注入敏感 ∧ 真实命中 ∧ 拼写不同」这一 Windows 真机形态钉死。
- 守卫 `core/tests/g477-case-alias-injection-and-win-discovery.test.ts`：**穷尽决策表**（三态 × present ×
  拼写，含 `false ∧ present=true ∧ 拼写不同 ⇒ null` 与 `null ∧ present=true ∧ 拼写不同 ⇒ 别名命中` 两侧）、
  **负向对照**（旧实现逐字复刻在同一输入上必然判别名 ⇒ 回退修复即红）、以及**结构守卫**（`false` 短路
  必须存在且 `lstat` 只在 `override === null` 分支内）。T1 台账 `core/platform.ts | caseAlias` 行如实同步
  函数集合（`decideCaseAliasEntry`），命中数不变。

**判定前置条件（回填前必须成立）**：任何平台上的 H4 结论，都以「注入三态全部忠实且判定与真实卷解耦」
为前提 —— 该前提由上条纯函数决策表在**每次** `run-tests` 中机器复核，不依赖真机重跑。

#### 3.5.5 H1/H2 的前置条件：组合声明发现必须跨平台可用（g-477 真机发现）

**真机现象**：H1/H2 均 `[WARN] 未找到 DSH 组合声明（presets/*.patch.yml / cordis.patch.yml）——可用
DSH_GATE_DSH_ROOT=<dir> 显式指定`（真机上「自动发现」从来没能成功，且文案没告诉用户去哪儿找）。

**根因**：`scripts/win-smoke-test.mjs` 的 `discoverDshRoots`
1. `spawnSync("npm", ["root", "-g"])` —— Windows 上 `npm` 是 `npm.cmd`，**不经 shell 直接 spawn 必然失败**
   ⇒ 该回退在 Windows 上**恒失效**（Linux 上有效，掩盖了问题）；
2. 候选面缺 Windows 的 `%APPDATA%\npm\node_modules`、`%LOCALAPPDATA%\npm-cache\_npx\**\node_modules`
   与 DSH 自己的 `~/.dsh/profiles/**/node_modules`；
3. 失败时只给变量名，没给**定位命令**。

**修复**：命令构造抽成可注入的 `npmGlobalRootInvocation`（Windows：`process.execPath` 同目录的
`npm.cmd` + `shell: true`，并按 DEP0190 只传**单条命令行字符串**；POSIX 保持 `npm` + args + `shell:false`），
配 `npmGlobalRootInvocationProblems` **fail-closed**（`{file:"npm", shell:false}` 在 win32 上被拒且**不启动进程**）；
候选枚举抽成可注入 `env`/`homedir`/`platform`/`execPath` 的 `dshRootCandidates`（补齐上述三类 Windows 目录，
并修正「含 `@deepseek-ai` 直接子项的根」（如 `<profile>/node_modules`）此前被形状过滤器丢弃的问题）；
WARN 文案附**可复制**的定位命令（Windows PowerShell `Get-ChildItem` / `where.exe dsh` / `npm root -g`，
POSIX `npm root -g` / `ls ~/.dsh/profiles/*/node_modules/@deepseek-ai` / `which -a dsh`）。
守卫：`--self-test` 新正反例 + `core/tests/g477-*`（伪造 `%APPDATA%`/`_npx`/`profiles` 树必须命中；
裸 `spawnSync("npm")` 必红）。

**与 §3.4.6 的边界（不重复）**：§3.4.6 记录的是 **g-473 的缺陷面与产品修复的静态防再犯**；
本节记录的是 **g-475 新增的「组合依赖」覆盖面本身**（H1–H6 探针、单一真源、防漂移守卫与真机回传通道）。
两者共用同一组产品 API（`resolveShellTool` / `toolFilterForRole` / `diagnoseDispatchCapability`），
但断言对象不同：前者断言「产品代码里没有硬编码」，后者断言「产品与今天的组合一致」。

**仍未关闭**：**Windows / macOS 原生真机上的 H3 端到端派发结论未取得**（本目标只在 Linux 上验证了
执行件、判定力与变异对照）。H1/H2/H4–H6 是跨平台同结论的静态/离线探针（Linux 上即可跑，Windows 上会
读 Windows 的组合声明与卷语义），**不替代**真机上的端到端派发验证。

---

## 4. Linux 可粘贴命令序列

```bash
cd <repo>                                   # 建议用 worktree，避免在主树跑构建（AGENTS.md「构建隔离」）
export npm_config_cache="$PWD/tmp/npm-cache"  # 沙盒：npm/npx 缓存也落仓库内

# 4.1 秒级预检（不联网、不安装、不需要已构建 dist）
node scripts/platform-smoke-test.mjs --skip-build

# 4.2 静态门禁（需要已构建 dist：P4/P5/P6 依赖 dist/core/*.js）
bash scripts/build.sh
node scripts/platform-smoke-test.mjs --static-only .

# 4.3 完整门禁（P1–P6 + M4 + 转发的 T1–T5；会 npx 安装 DSH 并起隔离实例）
(cd dist && pnpm pack --pack-destination /tmp/… )   # 或在 dist/ 内 pnpm pack，产物挪到仓库内 tmp/
node scripts/platform-smoke-test.mjs --tarball "$PWD/tmp/dsh-graph-<ver>.tgz"

# 4.4 离线自检（确认执行件自身没坏；不装插件、不起实例）
node scripts/platform-smoke-test.mjs --self-test

# 4.5 H 系列（g-475）：上面的 --static-only / --tarball 已自动带上；单独复现某一件时：
node scripts/win-smoke-test.mjs --static-only .        # H1/H2/H4–H6 需已构建 dist + 能发现 DSH 组合声明
node scripts/win-smoke-test.mjs --static-only . --h3-dispatch-json tmp/h3-facts.json   # H3 真机派发事实（见 §3.5.2）
node scripts/win-smoke-test.mjs --mutation-check       # H 突变①②：求交失效 / 候选表退化为只认 bash ⇒ 必须判红
```

**H 系列的两个降级口径（如实登记，不伪装 PASS）**：
① 找不到 DSH 组合声明 ⇒ `H1`/`H2` 为 `WARN`（可用 `--dsh-root` 指定安装目录）；
② 未回传真机派发事实 ⇒ `H3` 逐字标注 `SKIP(需真机/实例)`。其余 H 探针在 Linux 侧应全为 `PASS`。

**sha256 对账**（产物传递纪律：跨机器唯一渠道是 tarball）：`sha256sum tmp/dsh-graph-<ver>.tgz`，
与发布清单对账（v0.16.0 = `fe852e23…`；**本目标零发布物影响**：改造前后同一份源码重建 + `pnpm pack`
的 sha256 逐字节相同）。

---

## 5. macOS 可粘贴命令序列

macOS 自带 bash 是 **3.2**（无 `mapfile` / 关联数组 / `**`），执行件是 Node 实现，完全绕开 bashism。

```bash
# 5.0 前提：Node ≥ 22；仓库已 clone；在仓库内建 tmp/
cd <repo>
export npm_config_cache="$PWD/tmp/npm-cache"

# 5.1 把产物与执行件拷到 Mac 本地盘（跨机器唯一渠道是 tarball）
cp ~/Downloads/dsh-graph-<ver>.tgz tmp/
shasum -a 256 tmp/dsh-graph-<ver>.tgz          # 与发布清单对账（macOS 用 shasum，不是 sha256sum）

# 5.2 秒级预检（不联网、不安装）
node scripts/platform-smoke-test.mjs --skip-build

# 5.3 静态门禁（需要已构建 dist）
bash scripts/build.sh
node scripts/platform-smoke-test.mjs --static-only .

# 5.4 完整门禁（P1–P6 + M4 + 转发的 T1–T5）
node scripts/platform-smoke-test.mjs --tarball "$PWD/tmp/dsh-graph-<ver>.tgz"

# 5.5 离线自检
node scripts/platform-smoke-test.mjs --self-test
```

**macOS 上必须注意**：探测沙箱默认 `<repo>/tmp/platform-gate`（**不要**改到 `/tmp`、`/var` 之下 ——
那是软链，P2 会（正确地）拒绝，P1/P3 也不再与 graph root 同 FS）。完整门禁会起一个隔离实例
（`--dsh-home` 默认在 `<repo>/tmp/platform-gate/dsh-home-<时间戳>`），不触碰主 GUI。

---

## 6. 每项的预期输出与判读（Linux 实跑记录已回填）

逐项判定行形如：

```text
逐项判定（六项平台探针）：P1=PASS  P2=PASS  P3=PASS  P4=PASS  P5=PASS  P6=PASS
平台无关附加检查：M4=PASS（发布脚本可移植性审计，承自 g-359）
通过 8 项，失败 0 项，告警 0 项。
```

未运行过的项显示 `SKIP`（**不冒充 PASS**）；`--skip-build` 时 P4/P5/P6 显示 `WARN` + 原因。

**Linux（WSL2）实测记录 —— 2026-09-25，worktree `.worktrees/g-362-att-02`，node v26.7.0**：

| 项 | 实测结论 |
| --- | --- |
| P1 | `fsType=ext4 大小写敏感=true（A/a 是两个不同实体）` |
| P2 | `软链root被拒=true 物理路径被拒=false`（`repoPathSymlinked=false`） |
| P3 | `fsType=ext4 mount=…/g-362-att-02 source=/dev/sdd magic=ext2/3/4(0xef53) 表=/proc/mounts network=false tmpfs=false overlay=false drvfs=false wsl=true` ⇒ 本地盘 PASS（WSL2 内核，但 repo 在 ext4 上，非 drvfs） |
| P4.a | `成功=1 冲突=3 异常=0` |
| P4.b | `写者=16/16 读次数=23~42 撕裂读=0 最终完整=true 残留=0` |
| P5 | `secondFs=/dev/shm(tmpfs) dev 2096→156 rename=EXDEV 源保留=true 目标未落地=true replaceFileAtomic 抛出=true` |
| P6 | `locale=C 标题逐字节=true 正文逐字节=true goal.md往返=true prompts=14(非ASCII 14) prompts逐字节=true` |
| M4 | `扫描 98 个文件 ⇒ 命中 20 处（已覆盖 20 / 隐患 0）；archived 另 41 处仅列 INFO` |
| 转发 | `--static-only .` ⇒ T1 通过；`--tarball tmp/pack-final/dsh-graph-0.16.0.tgz` ⇒ 通过 10 / 失败 0 / 告警 0，`exit=0` |

单行证据（可直接粘贴）：

```text
evidence: suite=platform-gate.mjs probes=P1..P6+P4a/P4b result=PASS passed=8 failed=0 warn=0 exit=0 commit=<commit>
evidence: suite=platform-gate.mjs evidence: forwarded=tarball T1..T5 passed=10 failed=0 warn=0 exit=0 tarball_sha256=fe852e2353d5223ae6229bdc914eee32d8655df1c2fb96582a025dcd8e34f827
evidence: suite=core/tests node --test passed=1379 failed=0 skipped=0 exit=0
```

---

## 7. 回填表（负责人填写）

| 平台 | 执行日期 | 平台/架构 | Node | P1 | P2 | P3 | P4 | P5 | P6 | M4 | 转发的 T1–T5 | 结论 | 执行人 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Linux (WSL2) | 2026-09-25 | linux/x64 | v26.7.0 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | 10/0/0 | **PASS**（已填） | agent:g-362-att-002 |
| Linux (WSL2) · **v0.17.0** | 2026-09-30 | linux/x64 | v26.7.0 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | 10/0/0 | **PASS**（已填；完整段 P1–P6/M4 = 9/0/0 + 转发 T1–T5 = 10/0/0，宿主 `0.2.0-rc.2`，端口 3095，最终包 sha256 `b5b3e0a4…`） | agent:独立验证者（v0.17.0 发布收尾） |
| Windows · **v0.18.0** | 2026-10-01 | win32/x64 | v24.13.0 | — | — | — | — | — | — | — | 10/0/0 | **PASS**（T1–T5 全过；宿主 `0.2.0-rc.2`，端口 3088；**被测产物即发布候选包** `dsh-graph-0.18.0.tgz` sha256 `3ae728dd…` 570157 B）<br>⚠️ **但漏检 g-427**：目录形态目标移入版本泳道在 Windows 上必然 EPERM、重试不收敛、残留空目标目录（根因=覆盖面，见 §3.4.4）⇒ 该行的 PASS **不代表**看板文件系统生命周期已被覆盖 |
| macOS · **v0.18.0** | 2026-10-01 | darwin/arm64 | v26.8.2 | — | — | — | — | — | — | — | 10/0/0 | **PASS**（非 win32 口径：T1/T2 结论有效，T3–T5 只证明脚本与代码可跑、**不替代 Windows 真机结论**；被测产物同 `3ae728dd…`；tarball 路径不跑 `build.sh` ⇒ BSD rename 回退仍未验证） |
| Windows · **v0.19.0-alpha**（g-428 覆盖清单版；含 g-425/g-427/g-429 修复） | 2026-10-06 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（真机 T1–T5：通过 15 / 失败 0 / 告警 1；宿主 `0.2.0-rc.2`，端口 3088；被测产物 = 复验包 `dsh-graph-0.19.0-alpha.fix3.tgz` sha256 `5744c1db9c5f9f7239627cdcec16e3f723461e9ae2fc6a36b54d36b3f25a2173` 623485 B，其载荷与 lane tip 的产品代码**逐字节相同**、仅版本串后缀不同）。**T3 看板文件系统生命周期 32/32 步**（g-427 形态 8 步，每步盘面断言）；失败路径（预置非空目标）判据全绿（含目标路径与业务语义、无平台错误码、源与阻碍物完好、`tx.persist_failed` 恰 +1、重试收敛）；跨进程 CAS 4 抢 1；32 步文案无 EPERM/ENOTEMPTY/EBUSY/EACCES。本次运行**同时闭环三处真机修复**：g-425 冷启动（T4 就绪）、g-427 目录形态搬迁（8 步全过）、g-429 相对路径分隔符族（32 步全跑；上一轮卡在第 20 步「无法确定目标…当前位置」）。<br>⚠️ 唯一告警 = `--tarball` 模式下发布包内不含 `core/*.ts` ⇒ 台账对账改在仓库根完成（`node scripts/win-smoke-test.mjs --static-only .` = 台账 65 项 / 253 处命中 / 未登记 0 / 忽略 0 行），**属设计而非缺陷**。逐字报告见 §7.1 | 负责人（真机）+ 主管（复验包） |
| Windows · **v0.19.0-alpha**（复验包 **fix4**：+ g-431 客户端语言跟随修复） | 2026-10-06 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（同一 lane 的第二次真机复验；被测产物 `dsh-graph-0.19.0-alpha.fix4.tgz` sha256 `ff08d3cf68cc2fb48ada1575855860b3ca8f09d100e20c0ab78d91a18abdd026` 624764 B，产品代码 = lane tip `9a96920`（含 g-425/g-427/g-428/g-429/**g-431**）；`结果=PASS 通过15/失败0/告警1`、`覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）`，唯一告警同前（`--tarball` 模式无 `core/*.ts`，台账对账在仓库根完成）。**证明客户端 bundle 改动不破坏 Windows 门禁**；逐字报告见 §7.2。附：g-431 的 desktop 语言跟随由负责人在**原生 desktop** 上手动复验通过（切语言当场跟随 + 重启保持新语言） | 负责人（真机）+ 主管（复验包） |

| Windows · **v0.19.7**（发布候选包；含 0.19.x 全线修复） | 2026-10-06 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（真机 T1–T5：通过 15 / 失败 0 / 告警 1；宿主 `0.2.0-rc.2`，端口 3088；**被测产物 = v0.19.7 发布候选包** `dsh-graph-0.19.7.tgz` sha256 `86198a3935988536ef2fa5294cbe3e641f9786b8c8fa00be3c21744796ebb90a` 625760 B，即发布树 `ab99b2c` 构建的产物）。**T3 看板文件系统生命周期 32/32 步**（g-427 形态 8 步，每步盘面断言）+ 失败路径（预置非空目标）判据全绿 + 跨进程 CAS 4 抢 1 + 32 步文案无平台错误码；台账对账在仓库根 `node scripts/win-smoke-test.mjs --static-only .` = **PASS 通过2/失败0/告警0**（清单 65 项 / 253 处命中 / 未登记 0 / 忽略 0 行）。唯一告警 = `--tarball` 模式不含 `core/*.ts`（设计而非缺陷 ⇒ 台账对账改在仓库根完成）。逐字报告见 §7.3；「被测候选包 vs 终版包」的差异记录见 §7.4 | 负责人（真机） |
| Windows · **v0.19.8**（发布候选包；含 16 项目标改动） | 2026-10-08 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（真机 T1–T5：通过 15 / 失败 0 / 告警 1；宿主 `0.2.0-rc.2`，端口 3088；**被测产物 = v0.19.8 发布候选包** `dsh-graph-0.19.8.tgz` sha256 `16cbe277d9a273bfe8fe82804e6efff66ba0cc058377983f513fe0a170fd43c6` 694847 B，脚本自报指纹与发布清单 §4 完全一致）。**T3 看板文件系统生命周期 32/32 步**（g-427 形态 8 步，每步盘面断言）+ 失败路径判据全绿 + 跨进程 CAS 4 抢 1 + 32 步文案无平台错误码；台账对账在仓库根 `node scripts/win-smoke-test.mjs --static-only .` = **PASS 通过2/失败0/告警0**（台账 **66 项 / 258 处命中 / 未登记 0 / 忽略 0 行**；**该轮在 `linux/x64` 上取得，如实标注，不冒充 Windows 结论**）。唯一告警 = `--tarball` 模式不含 `core/*.ts`（设计而非缺陷 ⇒ 台账对账改在仓库根完成）。逐字报告见 §7.6 | 负责人（真机）+ 主管（仓库根台账对账） |
| macOS · **v0.19.8**（发布候选包；含 16 项目标改动） | 2026-10-08 | darwin/arm64 | v26.8.2 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（`--tarball` 轮：通过 15 / 失败 0 / 告警 1；**被测产物 = v0.19.8 发布候选包** `dsh-graph-0.19.8.tgz` sha256 `16cbe277d9a273bfe8fe82804e6efff66ba0cc058377983f513fe0a170fd43c6` 694847 B —— **与 Windows 轮同一个 RC**；**T3 看板文件系统生命周期 32/32 步**（g-427 形态 8 步，每步盘面断言）；隔离 DSH_HOME 在 `/private/var/folders/…`、跑完已清理；唯一告警 = `--tarball` 模式不含 `core/*.ts`（设计而非缺陷）。**台账层未在 macOS 单独执行**（Mac 上无仓库源码树、也不在该机编译 ⇒ 未单独跑 `--static-only .`）；台账对账由**仓库根轮**覆盖（`linux/x64`：通过 2 / 失败 0 / 告警 0，台账 66 项 / 258 处命中 / 未登记 0），如实登记、不冒充 macOS 台账结论。**非 win32 口径**：T3–T5 在真实 POSIX 语义下真跑，对 macOS 具平台效力，**不替代 Windows 真机结论**（Windows 另有独立记录，见同表上行）。逐字报告见 §7.7 | 负责人（真机） |

| macOS · **v0.19.7** | 2026-10-06 | darwin/arm64 | v26.8.2 | WARN | PASS | PASS | PASS | WARN | PASS | PASS | **16/0/0**（`--tarball`） | **PASS**（`--static-only .` = 通过 7 / 失败 0 / 告警 2；`--tarball` = 通过 16 / 失败 0 / 告警 0，被测产物 = 冻结候选包 `dsh-graph-0.19.7.tgz` sha256 `86198a39…` 625760 B，T3 生命周期 32/32 步；宿主 `0.2.0-rc.2`）。**源码构建已实测**：修复 `2c6c5c3` 后 `bash scripts/build.sh` 在原生 macOS 上三步走完并原子就位（首建走「dist 不存在 ⇒ 单次 rename 就位」，**未触及** `mv --exchange` 两次 rename 回退——该回退由 `core/tests/g359-two-rename-fallback.test.ts` 注入真跑覆盖）。两处 WARN 均**非缺陷**：P1 = APFS 默认大小写不敏感（判读表即如此定义，已把该限制写入两份 README 的「已知限制」）；P5 = 无「可写的第二文件系统」，执行件按设计拒绝冒充通过。首轮构建失败（bash 3.2 多字节陷阱）与根因见 §7.4 | 负责人（真机） |
| Windows · **v0.20.0**（发布终版包；含 10 项目标改动） | 2026-10-09 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（真机 T1–T5：通过 15 / 失败 0 / 告警 1；宿主 `0.2.0-rc.2`，端口 3088；**原生 Windows 进程，经 WSL↔Windows 互操作驱动**）。**被测产物 ①** = g-466 候选包 `dsh-graph-0.20.0.tgz` sha256 `5d50aeab7943d678f521e8822b7f716c540b6f9e460950cdcee42b6d418f684d` 1436632 B；**② = 发布终版包** sha256 `51d7de25134725c1955a5d6a177352a2ae53f10c39b1af1678311d714ae86e5a` 1436959 B（README 回填后重建重打 ⇒ **被测产物 == 发布产物**，② 已重跑真机）。**T3 看板文件系统生命周期 32/32 步**（g-427 形态 8 步，每步盘面断言）+ 步骤清单自证 + 失败路径判据全绿 + 跨进程 CAS 4 抢 1 + 32 步文案无平台错误码。台账轮 `--static-only` **两平台分记、不混记**：Windows 轮 `win32/x64` = 通过2/失败0/告警0（台账 **67 项 / 259 处命中 / 未登记 0 / 忽略 0 行**）；Linux 轮 `linux/x64`（Node v26.7.0）同结论。唯一告警 = `--tarball` 模式不含 `core/*.ts`（设计而非缺陷 ⇒ 台账对账改在仓库根完成）。**一手坑**：UNC 路径直喂 `--tarball` 必失败（pnpm 报 `…0.20.0.tgz" as it does not exist.`，该轮 `通过1/失败2/告警0`）⇒ 须先复制到 `%TEMP%` 原生路径。互操作与纯原生场景的 4 点差异见 §7.8。逐字报告见 §7.8 | agent:g-467-att-001 |
| Windows · **v0.20.1**（发布候选包轮 = 第 1 轮；含 1 项目标改动：g-469 派发 API 双版本兼容） | 2026-10-10 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（真机 T1–T5：通过 15 / 失败 0 / 告警 1；宿主 `0.2.0-rc.2`，端口 3088；**原生 Windows 进程，经 WSL↔Windows 互操作驱动**）。**被测产物 = v0.20.1 候选包** `dsh-graph-0.20.1.tgz` sha256 `9b3e3e37afec42e40ebdce0c567f75c69e383b512fe8a3d37e7409fd4c83709b` 1437282 B。**T3 看板文件系统生命周期 32/32 步**（g-427 形态 8 步，每步盘面断言）+ 步骤清单自证 32/32 + 失败路径（业务错误、`tx.persist_failed=1`、重试收敛）+ 盘面总览 + 32 步文案无平台错误码 + 跨进程并发 CAS 4 抢 1。**唯一告警 = T1 台账层 WARN**（`--tarball` 模式发布包内无 `core/*.ts` ⇒ 未对账，**设计而非缺陷** ⇒ 台账对账改在仓库根完成）。**本轮记作「候选包轮」**：README 平台表回填后重建重打 ⇒ 第 2 轮（被测产物 == 发布产物 闭环轮）**已由负责人于 2026-10-10 执行并 PASS**（宿主 **`@deepseek-ai/dsh@0.2.1-alpha.2`**，见下一行）；本轮 `npx -y @deepseek-ai/dsh` 解析到 `latest` = `0.2.0-rc.2`，**未覆盖本版真正要修的 `0.2.1` 宿主代际**（该代际缺口已由第 2 轮补上）。⚠️ **Windows 上「派发可用」维度未覆盖**（T1–T5 不含派发）：本行结论只覆盖**安装 / 启动 / REST**层；派发可用维度本版在 Linux/WSL2 隔离实例上验证，**Windows 未经真机验证** —— 不得读作 Windows 三维度齐全。互操作形态与纯原生场景的 4 点差异同 §7.8；逐字报告见 §7.9 | 负责人（真机） |
| Windows · **v0.20.1**（第 2 轮 = **闭环轮**，被测产物 == 当轮发布产物；含 1 项目标改动：g-469 派发 API 双版本兼容） | 2026-10-10 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（真机 T1–T5：通过 15 / 失败 0 / 告警 1；宿主 DSH **`0.2.1-alpha.2`**（经 `--dsh` 显式锁定），默认端口 3088；**原生 Windows 进程，经 WSL↔Windows 互操作驱动**；执行时刻 `2026-10-10T07:05:09.850Z`）。**被测产物 = 终态发布候选** `dsh-graph-0.20.1.tgz` sha256 `94459a16ae7d8dd378230d4c8daaf0f7885d2cd68b08e67b743d28d3b2d9c22c` 1437660 B，**== 当轮发布产物 ⇒ 该轮闭环成立**（其后 att-004 重建重打 ⇒ 终态见下一行）。**T3 看板文件系统生命周期 32/32 步**（g-427 形态 8 步，每步盘面断言）+ 步骤清单自证 32/32 + 失败路径（业务错误、`tx.persist_failed=1`、重试收敛）+ 盘面总览 + 32 步文案无平台错误码 + 跨进程并发 CAS 4 抢 1。**唯一告警 = T1 台账层 WARN**（`--tarball` 模式发布包内无 `core/*.ts` ⇒ 未对账，**设计而非缺陷** ⇒ 台账对账改在仓库根完成，与第 1 轮同）。⚠️ **Windows 上「派发可用」维度未覆盖**（T1–T5 不含派发）：本行结论只覆盖**安装 / 启动 / REST**层；派发可用维度本版在 Linux/WSL2 隔离实例上验证，**Windows 未经真机验证** —— 不得读作 Windows 三维度齐全。互操作形态与纯原生场景的 4 点差异同 §7.8；逐字报告见 §7.9 | 负责人（真机） |
| Windows · **v0.20.1**（第 3 轮 = **终轮 / 闭环轮**，被测产物 == 终态发布产物；含 1 项目标改动：g-469 派发 API 双版本兼容） | 2026-10-10 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **15/0/1** | **PASS**（真机 T1–T5：通过 15 / 失败 0 / 告警 1；宿主 DSH **`0.2.1-alpha.2`**（经 `--dsh` 显式锁定），端口 3088；**原生 Windows 进程，经 WSL↔Windows 互操作驱动**；执行时刻 `2026-10-10T08:38:52.827Z`）。**被测产物 = 终态发布产物** `dsh-graph-0.20.1.tgz` sha256 `44dc4473940d41a7f1141e7b9b96f1e89e49788c7f070a818c8913a5e716f6ee` 1437812 B，**== 发布产物 ⇒ 闭环成立**。**T3 看板文件系统生命周期 32/32 步**（g-427 形态 8 步，每步盘面断言）+ 步骤清单自证 32/32 + 失败路径（业务错误、`tx.persist_failed=1`、重试收敛）+ 盘面总览 + 32 步文案无平台错误码 + 跨进程并发 CAS 4 抢 1。**唯一告警 = T1 台账层 WARN**（`--tarball` 模式发布包内无 `core/*.ts` ⇒ 未对账，**设计而非缺陷** ⇒ 台账对账改在仓库根完成，与第 1/2 轮同）。⚠️ **Windows 上「派发可用」维度未覆盖**（T1–T5 不含派发）：本行结论只覆盖**安装 / 启动 / REST**层；派发可用维度本版在 Linux/WSL2 隔离实例上验证，**Windows 未经真机验证** —— 不得读作 Windows 三维度齐全。互操作形态与纯原生场景的 4 点差异同 §7.8；逐字报告见 §7.9 | 负责人（真机） |
| Linux (WSL2) · **v0.20.2**（发布准备轮：候选包静态层 + H3 事实通道实证） | 2026-10-10 | linux/x64 | v26.7.0 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | `exit=0`（转发件） | **PASS**（`platform-smoke-test.mjs --static-only .` = **通过 15 / 失败 0 / 告警 0**，含 H1–H6 全 PASS —— 其中 **H3 由隔离实例真派发事实判定**；`win-smoke-test.mjs --static-only . --h3-dispatch-json <facts>` = **通过 9 / 失败 0 / 告警 0**；转发执行件 `exit=0`；整套件自证闸门 2411/2411。**H3 的实例侧证据**：隔离实例装候选 `dist`（`link:`）→ 两轮独立真派发 `collector` / `executor-minimal` / `reviewer` 三条路径 → 真 `child_id` 落事实文件 → 磁盘侧独立核对命中（详见 §7.11 的 Linux 段）。**本行只对 Linux 具平台效力**，不替代 Windows 真机结论） | agent:g-476-att-001 |
| Windows · **v0.23.0**（发布候选包真机门禁；含 g-505/g-506/g-507/g-561/g-610/g-612） | 2026-11-02 | win32/x64 | v24.21.0 | — | — | — | — | — | — | — | **22/0/0** | **PASS**（真机 T1–T5：通过 22 / 失败 0 / 告警 0；宿主 `@deepseek-ai/dsh@0.2.1-rc.5`，端口 3088；被测产物即发布包 `dsh-graph-0.23.0.tgz` sha256 `139a8ed07979d8dd83df879bd58d96dbcb74f26200bc465ea6bd76603f1855e8` 1677228 B）。**T3 看板文件系统生命周期 32/32 步全通过** + 失败路径判据全绿 + 跨进程 CAS 4 抢 1 + 32 步文案无平台错误码；**T1 台账层 67 项 / 命中 268 处 / 忽略 0 行**；**T1 派发可用层零硬编码 shell 名**；**H 系列组合探针 5/6 PASS（H3 需实例真派发显式跳过）**；**T5 REST 鉴权冒烟换票握手通过**。逐字报告见 §7.13 | 负责人（真机） |

回填时请一并粘贴「可复制回传的报告」整段（执行件在结论后自动打印），并在本页新增本节（`### 7.N v<版本>（日期，来源）`）记录结论。
**不要再回填到 README**：自 g-685 起平台状态的明细只在**本页**，每个版本在 `CHANGELOG.md` 里各记一句结论
（README 只保留指向本页的链接）——两处副本必然漂移，g-684 事故就是这么发生的。
该报告块自 g-428 起额外含 **`覆盖=…`** 一行（台账项数/命中数/忽略处数 + T3 生命周期步数），
它是「真机到底覆盖了什么」的对账依据 ⇒ **回填时必须连同这一行一起粘贴**；
若该行缺失或台账显示 `忽略处数 > 0`，视为回填不完整（后者需在 §3.4.1 补登理由）。

### 7.1 v0.19.0-alpha 真机报告（逐字粘贴，2026-10-06）

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.19.0-alpha.fix3.tgz (实际版本 0.19.0-alpha.fix3)
产物指纹=sha256:5744c1db9c5f9f7239627cdcec16e3f723461e9ae2fc6a36b54d36b3f25a2173  623485 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791228540564\_smoke\dsh-web.log
```

复跑序列与细节（同一轮，供对账）：`--tarball` 全跑 15 项全绿（T2 安装 + 依赖落地 + 版本定位、T1 静态门禁 15 文件、
T3 七项、T4 启动、T5 路由/载荷/Web）；台账对账在仓库根 `--static-only .` 为 `PASS 通过2/失败0/告警0`，
台账 `65项/253处命中（忽略0行，未登记即判红）`，`--mutation-check` 为 `PASS 通过4/失败0/告警0`。
**真机现场另修一处夹具缺陷**（非产品）：失败路径判据用 POSIX 形态 `expectedPath` 比对产品文案里的**平台路径**（Windows 反斜杠）
⇒ 假红，修正为两侧先归一化（提交 `e313233`，正反断言见 §3.4.5 第 5 条）。

### 7.2 v0.19.0-alpha 第二次真机复验（复验包 **fix4**，逐字粘贴，2026-10-06）

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.19.0-alpha.fix4.tgz (实际版本 0.19.0-alpha.fix4)
产物指纹=sha256:ff08d3cf68cc2fb48ada1575855860b3ca8f09d100e20c0ab78d91a18abdd026  624764 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791231400385\_smoke\dsh-web.log
```

**为什么需要这一次**：fix4 相对 fix3 多了 **g-431 客户端 bundle 改动**（`dist/lib/client.js`：locale 迟到绑定），
属「被测产物 = 发布产物」口径下必须重跑的那类改动（`--tarball` 模式下 T3 跑的是服务端 `core/ops.js`，
覆盖不到客户端 UI；T1 的静态扫描会扫到包内 bundle）。结论：**客户端改动不破坏 Windows 门禁**，
产品代码 = lane tip `9a96920`（g-425/g-427/g-428/g-429/g-431 全部在内）。
后续 g-426 的修复**只改 `core/tests/**`**（不产生产物差异）⇒ **不影响本行的结论**；正式发布候选包（仅版本串不同）仍按发布门禁再跑一次。

### 7.3 v0.19.7 发布候选包真机报告（逐字粘贴，2026-10-06）

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.19.7.tgz (实际版本 0.19.7)
产物指纹=sha256:86198a3935988536ef2fa5294cbe3e641f9786b8c8fa00be3c21744796ebb90a  625760 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791256504140\_smoke\dsh-web.log
```

同一轮在仓库根的台账对账（`--tarball` 模式不含 `core/*.ts`，故必须另跑；逐字报告）：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph
结果=PASS 通过2/失败0/告警0
覆盖=台账=65项/253处命中（忽略0行，未登记即判红）
```

真机 T3 明细（同一轮 7 项全绿）：32 步建/移/归档/取消归档/暂缓/删除 + 卡片（自有/共享）/附件/attempts + 锁与陈旧回收，
**每步核对磁盘最终状态**（源已消失、目标完整、全板计数唯一）；步骤清单自证（32 个步骤 id 与实跑集合完全一致）；
失败路径「预置非空目标 ⇒ 明确业务错误」（含目标路径与「已存在/非空」语义、无平台错误码、源与阻碍物完好、
`tx.persist_failed` 恰 +1、重试收敛）；盘面总览（目标副本唯一、无残留空目录、无锁/临时产物）；
用户可见文案不泄漏平台错误码（32 步文案无 EPERM/ENOTEMPTY/EBUSY/EACCES）；跨进程并发 CAS 4 抢 1（1 成功 3 冲突被拒）。
T4/T5：实例就绪 + dsh-graph 路由已注册 + 看板载荷可读 + Web UI 可达。
被测产物 = 发布树 `ab99b2c` 构建的 tarball（sha256 见上）；随后为「面向用户口径清理 README」提交 `7787175`
（仅两份 `README.md`）⇒ 终版包与本次被测候选包的差异**仅 README 内容**，产品代码/客户端 bundle 逐字节相同，
差异实拍见 §7.4。

### 7.4 macOS v0.19.7 首轮真机（**构建失败 ⇒ 非结论**，2026-10-06）

真机命令与输出（逐字粘贴；终端打印的非法字节按 `<0xEF>` 转写）：

```text
$ bash scripts/build.sh
=== 统一构建：核心层 + 客户端 + dist 组装（原子发布）===
scripts/build.sh: 行 112: STAGE_ROOT_REL<0xEF>: 未绑定的变量
```

```text
dsh-graph 平台门禁 | 平台=darwin/arm64 node=v26.8.2 标注=macOS
仓库=/Users/miuzel/workspace/dsh-graph-test/dsh-graph
逐项=P1=WARN P2=WARN P3=PASS P4=WARN P5=WARN P6=WARN M4=PASS
结果=PASS 通过3/失败0/告警6 转发exit=0
  WARN P1 大小写敏感性 :: fsType=apfs 大小写敏感=false fileAliased=true sameInode=true dirAliased=true（预期：APFS 默认不敏感）
  WARN P2 软链 root 边界 :: 未找到可载入的 dist/core/root.js ⇒ 未能实测（explicitSymlink=(未构建 dist)）
  WARN P4.a 并发 CAS(4抢1) / P4.b 原子写 / P5 跨 FS EXDEV / P6 locale :: 未找到 dist/core/*.js、dist/prompts：请先 `pnpm build`
```

**根因（真 bug，非环境问题）**：第 112 行原文是 `echo "暂存目录：$STAGE_ROOT_REL（发布前 dist/ 保持不变）"`
—— 变量名后**紧跟全角括号**（UTF-8 `EF BC 88`）。macOS 自带 **bash 3.2** 在 UTF-8 locale 下把该多字节字符
首字节**并进变量名**（报错里的 `STAGE_ROOT_REL<0xEF>` 即其证），展开的名字不存在 ⇒ `set -euo pipefail`
（`scripts/build.sh:69`）判「未绑定变量」并立即中止。Linux / Git Bash 用的是 bash 4/5，在 ASCII 边界停止
（本机 bash 5.3 实测 `$x（` 正常展开）⇒ 同一份源码长期不暴露；且 **build.sh 此前从未在 macOS 上真跑过**
（v0.18.0 的 macOS 门禁只走 tarball 路径，不执行 build.sh）⇒ 这正是 §3.2 M4 静态审计的盲区。

**影响面**：macOS 上**任何源码构建**都必然失败（含 `npm install github:miuzel/dsh-graph` 触发的 `prepare`）。
**npm / dsh-market 安装 tarball 的用户不受影响**（`scripts/` 不在发布包内，tarball 内 `scripts` 条目数 = 0）
⇒ 本缺陷**不改变任何发布产物**，Windows 真机结论（§7.3）与已冻结候选包继续有效。

**处置**：`2c6c5c3` —— `scripts/build.sh` 4 处 + `scripts/dsh-test-web.sh` 6 处（含 `$1（` 位置参数形态）
一律改 `${VAR}`（只加花括号，语义与输出文案逐字不变），新增
`core/tests/g434-script-var-multibyte-guard.test.ts`（文件集非空 + 该模式 0 命中 + 判别力自检，
负向对照实测为真）；全量门禁 `tests=2077 pass=2077 fail=0 exit=0`。**重跑后结论已回填 §7 表（PASS）。**

**重跑（修复后，同机同日；逐字粘贴）**：

```text
$ bash scripts/build.sh
=== 统一构建：核心层 + 客户端 + dist 组装（原子发布）===
暂存目录：.dist-stage.FZNXc8（发布前 dist/ 保持不变）

--- 步骤 1/3：编译核心层 → dist/core/ ---
== OK：.dist-stage.FZNXc8/dist/core/*.js 为根 core/*.ts 的编译产物 ==

--- 步骤 2/3：打包客户端 → dist/lib/client.js ---
✅ client.js 已组装完成 (   16481 行)

--- 步骤 3/3：组装发布产物到 dist/（暂存，未发布）---
✅ 原子发布（首次）：dist/ 由暂存树单次 rename 就位

=== 构建完成 ===
```

```text
dsh-graph 平台门禁 | 平台=darwin/arm64 node=v26.8.2 标注=macOS
仓库=/Users/miuzel/workspace/dsh-graph-test/dsh-graph
逐项=P1=WARN P2=PASS P3=PASS P4=PASS P5=WARN P6=PASS M4=PASS
结果=PASS 通过7/失败0/告警2 转发exit=0
  WARN P1 大小写敏感性（建 A / a 是否互相别名，文件 + 目录） :: fsType=apfs 大小写敏感=false fileAliased=true sameInode=true dirAliased=true
  WARN P5 跨 FS rename(EXDEV) :: 未找到可写的第二文件系统（候选：/dev/shm, /tmp, /var/tmp）
```

```text
dsh-graph Windows 冒烟 | 平台=darwin/arm64 node=v26.8.2
安装来源=dsh-graph-0.19.7.tgz (实际版本 0.19.7)
产物指纹=sha256:86198a3935988536ef2fa5294cbe3e641f9786b8c8fa00be3c21744796ebb90a  625760 B
结果=PASS 通过16/失败0/告警0
覆盖=台账=65项/253处命中（忽略0行，未登记即判红）  T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
```

（`--tarball` 那一跑的转发报告块标题仍自报为 "Windows 冒烟" —— 那是执行件对自身产物的命名；本机是原生 macOS，
其 T3–T5 在真实 POSIX 语义下真跑，对 macOS 具平台效力。）

**结论**：修复后 macOS **三条路径全部实测通过** —— ① 源码构建 `bash scripts/build.sh`；
② 平台探针 `--static-only .`（7/0/2，两处 WARN 均非缺陷：APFS 默认大小写不敏感 / 无可写第二 FS）；
③ 安装 + 起隔离实例 `--tarball`（16/0/0，被测产物即冻结候选包，指纹与 §7.3 同一份）。
**这是源码构建路径第一次在 macOS 上被真机验证**（v0.18.0 的 macOS 门禁只走 tarball，不执行 build.sh）。

### 7.5 被测候选包 vs 终版包（差异实拍，2026-10-06）

终版包 `tmp/release-0197-final/dsh-graph-0.19.7.tgz`（**624934 B**，sha256 `3800ba76…`）与**被测候选包**
`tmp/release-0197/dsh-graph-0.19.7.tgz`（**625760 B**，sha256 `86198a39…`）各自解包后逐文件对比：

```text
$ diff -rq tmp/rc-extract/package tmp/final-extract/package
Files tmp/rc-extract/package/README.md and tmp/final-extract/package/README.md differ
```

⇒ **差异文件数 = 1（仅 `README.md`），逐字节相同 = 36 / 37**；两包的 `package/package.json` version 与
`package/lib/client.js` 的 `PLUGIN_VERSION` 均为 `0.19.7`。差异内容**全部是用户可见文案**：平台状态表三行
（Windows / macOS 的结论表述 + macOS 行）、README 顶部版本行，以及移除开发过程措辞（内部工作编号、
门禁机制描述、核对表 / platform-gate 链接、「本仓未复现」限定语）。

**边界**：`scripts/*.sh` 的 10 处花括号修复与 `docs/` 的全部改动**不在发布包内**（包内 `scripts` / `docs`
条目数 = 0）⇒ 该修复对发布产物**零影响**，§7.3 / §7.4 的真机结论对终版包继续有效。

### 7.6 v0.19.8 发布候选包真机报告（逐字粘贴，2026-10-08）

**被测产物**：`dsh-graph-0.19.8.tgz`（v0.19.8 发布候选包，**694847 B**，sha256
`16cbe277d9a273bfe8fe82804e6efff66ba0cc058377983f513fe0a170fd43c6`；**脚本自报指纹与发布清单 §4 完全一致**）。
发布门禁红线 1：每个版本发布前必须在**原生 Windows** 上做一次 T1–T5 兼容性测试。

负责人在**原生 Windows** 上的逐字回传（`--tarball` 轮，**红线 1 的真机结论以此为准**；
环境：`win32/x64`，Node `v24.21.0`，宿主 `0.2.0-rc.2`，隔离 DSH_HOME / profile 均为 `win-smoke` 临时目录、跑完已清理）：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.19.8.tgz (实际版本 0.19.8)
产物指纹=sha256:16cbe277d9a273bfe8fe82804e6efff66ba0cc058377983f513fe0a170fd43c6  694847 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791471634096\_smoke\dsh-web.log
```

同一轮在**仓库根**的台账对账（`--tarball` 模式不含 `core/*.ts`，故必须另跑；逐字报告）。
**该次运行平台为 `linux/x64`（Node `v26.7.0`），非 Windows —— 如实标注**（执行件自身尾注亦要求
「发布门禁要求在**原生 Windows 上再跑一次**本脚本」；按 v0.19.7 §7.3 同形做法登记为「仓库根台账对账」）：

```text
dsh-graph Windows 冒烟 | 平台=linux/x64 node=v26.7.0
安装来源=dsh-graph
结果=PASS 通过2/失败0/告警0
覆盖=台账=66项/258处命中（忽略0行，未登记即判红）
```

真机 T1–T5 明细（同一轮全绿）：**T2** 安装版本 `0.19.8`、插件自带 `yaml` 已落地；**T1** 静态门禁扫描 15 个文件
无 POSIX 专有常量具名导入；**T3** 核心运行时 32 步全通过 + 步骤清单自证 + 失败路径
+ 盘面总览（`tx.persist_failed=1`）+ 文案无平台错误码 + 跨进程并发 CAS（4 抢 1：1 成功、3 冲突被拒）；
**T4** 实例启动就绪 `http://127.0.0.1:3088/`；**T5** 路由已注册、看板载荷可读、Web UI 可达（HTTP 303）。
**唯一告警为设计内**：`--tarball` 模式下发布包内只有编译产物、无产品源码（`core/*.ts`）⇒ 台账对账改在仓库根完成，
**非缺陷**（已由上面的 `--static-only .` 轮补偿：台账 66 项 / 258 处命中 / 未登记 0 / 忽略 0 行）。

**平台归属如实标注**：红线 1 的 Windows 真机结论以 `--tarball` 轮（`win32/x64`）为准；`--static-only .` 台账轮在 **Linux** 上取得，
不冒充 Windows 结论。**macOS 本次未执行**（其最近一次真机结论见 §7.4，覆盖的是 v0.19.7 产品代码，不能替代本版）。

**被测产物 vs 发布产物**：本轮真机跑在上述 **RC** 上；真机结论回填后在同一隔离 worktree 内重建重打**终版包**
（`tmp/release-0198-final/dsh-graph-0.19.8.tgz`，**694954 B**，sha256 `8915d7dd…`），两者 `diff -rq` 实拍
**仅 `README.md` 不同**，其余 **36 / 37 逐字节相同**（产品代码 / 客户端 bundle / `prompts` 逐字节相同）
⇒ 真机结论对发布产物**继续有效**；可复现性：同 worktree 重打一轮 sha256 复算一致。详见发布清单 §4 / §6。

### 7.7 macOS v0.19.8 发布候选包真机报告（逐字粘贴，2026-10-08）

**被测产物**：`dsh-graph-0.19.8.tgz`（v0.19.8 发布候选包，**694847 B**，sha256
`16cbe277d9a273bfe8fe82804e6efff66ba0cc058377983f513fe0a170fd43c6`）—— **与 §7.6 的 Windows 轮是同一个 RC**
（脚本自报指纹与发布清单 §4 完全一致）。本轮承担 **macOS 平台效力**；红线 1 的 Windows 真机结论另见 §7.6。

负责人在**原生 macOS** 上的逐字回传（`--tarball` 轮；环境：`darwin/arm64`，Node `v26.8.2`，
隔离 DSH_HOME 位于 `/private/var/folders/…`、跑完已清理）：

```text
dsh-graph Windows 冒烟 | 平台=darwin/arm64 node=v26.8.2
安装来源=dsh-graph-0.19.8.tgz (实际版本 0.19.8)
产物指纹=sha256:16cbe277d9a273bfe8fe82804e6efff66ba0cc058377983f513fe0a170fd43c6  694847 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=/private/var/folders/bw/4t0pwtt56c979t7k91td7lrm0000gn/T/dsh-graph-win-smoke-1791474302451/_smoke/dsh-web.log
```

（报告块首行自报为 "dsh-graph Windows 冒烟" 是**执行件对自身产物的命名**；本机是原生 macOS，其 T3–T5 在真实 POSIX
语义下真跑，对 macOS 具平台效力 —— 同 §7.4 的说明。）

真机明细（同一轮全绿）：**T1** 静态门禁扫描 15 个文件无 POSIX 专有常量具名导入；**T2** 安装版本 `0.19.8`；
**T3** 核心运行时 32 步全通过（g-427 形态 8 步，每步盘面断言）+ 步骤清单自证 + 失败路径 + 盘面总览 + 文案无平台错误码
+ 跨进程并发 CAS（4 抢 1）；**T4** 实例启动就绪；**T5** 路由已注册、看板载荷可读、Web UI 可达。
**唯一告警为设计内**：`--tarball` 模式下发布包内只有编译产物、无产品源码（`core/*.ts`）⇒ 台账对账须在仓库根完成，
**非缺陷**（与 §7.6 的 Windows 轮同一条告警）。

**平台归属与台账层说明（负责人裁定，如实登记）**：被测 Mac 上**无仓库源码树、也不在该机器上编译**
⇒ **未在 macOS 上单独执行 `node scripts/win-smoke-test.mjs --static-only .`** ⇒ **macOS 的台账层对账本轮未单独执行**；
台账对账由**仓库根轮**覆盖（§7.6 的 `--static-only .`：通过 2 / 失败 0 / 告警 0，台账 66 项 / 258 处命中 / 未登记 0 / 忽略 0 行；
**该轮平台为 `linux/x64`，不是一个 macOS 结论**）。执行件尾注「这是在非 Windows 上取得的 PASS，发布门禁要求再在原生
Windows 上跑一次」是**给非 Windows 分支的通用提示** ⇒ **macOS 轮的结论就是 macOS 结论**（T3–T5 在真实 POSIX 语义下真跑、
具平台效力）；Windows 轮另有独立记录（§7.6），**两者互不替代**。

**被测产物 vs 发布产物**：本轮 macOS 真机跑在上述 **RC**（694847 B / sha256 `16cbe277…`）上；macOS 结论回填后在同一
隔离 worktree 内重建重打**第二次终版包**（`tmp/release-0198-final2/dsh-graph-0.19.8.tgz`，**694948 B**，
sha256 `b98e4934…`）。链路上逐次 `diff -rq` 实拍**每一步都仅 `README.md` 不同**（RC → 第一次终版 `8915d7dd…` →
第二次终版 `b98e4934…`，其余 **36 / 37 逐字节相同**；产品代码 / 客户端 bundle / `prompts` 逐字节相同）
⇒ 真机结论对发布产物**继续有效**；可复现性：同 worktree 重打一轮 sha256 复算一致。详见发布清单 §4 / §6。

### 7.8 v0.20.0 发布候选包与终版包真机报告（逐字粘贴，2026-10-09）

**执行树**：worktree `.worktrees/g-467-att-01`，分支 `g-467-att-01`，基线 `e3a2dba`（= 打包基线 = `v0.20.0-test` tip）。

**被测产物（两轮，各自钉 sha256）**：

| 轮 | 产物 | 字节数 | sha256 |
| --- | --- | --- | --- |
| ① 候选包（回填前） | `tmp/uat-v0200/final-verify-20261009T233319/pack/dsh-graph-0.20.0.tgz`（= g-466 交付的发布候选包；两条独立构建路径同 sha） | 1436632 | `5d50aeab7943d678f521e8822b7f716c540b6f9e460950cdcee42b6d418f684d` |
| ② 终版包（README 回填后重建重打） | `.worktrees/g-467-att-01/tmp/release-0200-final/dsh-graph-0.20.0.tgz` | 1436959 | `51d7de25134725c1955a5d6a177352a2ae53f10c39b1af1678311d714ae86e5a` |

两包均为 **43 成员**；`package/package.json` version = `0.20.0`，`package/lib/client.js` 的 `PLUGIN_VERSION` = `0.20.0`。
**② 是「被测产物 == 发布产物」的闭环轮** —— 回填 README 后重建重打**并对新包重跑真机**。

**执行形态（WSL↔Windows 互操作）**：由 WSL2（Arch Linux）内的 `cmd.exe` 驱动，**显式给 Windows cwd**
（Windows `node.exe` **不接受 WSL cwd、会挂起**）：

```sh
cmd.exe /c "cd /d C:\Users\mingxuan\AppData\Local\Temp && D:\scoop\apps\fnm\current\aliases\default\node.exe \\wsl.localhost\archlinux\…\scripts\win-smoke-test.mjs --tarball <Windows 本地路径>"
```

**另一处一手事实（如实留痕）**：把 **UNC 路径**直接传给 `--tarball` **必失败** —— `dsh plugin add` 内的 pnpm 报
`…0.20.0.tgz" as it does not exist.`（exit=1），`T2` 安装与连带 `T1` 定位 `core/ops.js` 双双 FAIL
（该轮实测 `通过1/失败2/告警0`，总判定 FAIL ❌）。⇒ 被测 tarball 先由 Windows 侧进程复制到 `%TEMP%`
（**原生 Windows 路径**）再交给 `--tarball`，此后两轮均 PASS。

**环境（两轮相同）**：`win32/x64`（原生 Windows 进程）、Windows Node `v24.21.0`、宿主 DSH `0.2.0-rc.2`
（经 `npx -y @deepseek-ai/dsh` 取得）、默认端口 3088；隔离 `DSH_HOME` / profile 位于
Windows `%TEMP%\dsh-graph-win-smoke-<ts>`，两轮均由脚本自动清理。

**① 候选包轮（逐字报告，回填前）**：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.20.0.tgz (实际版本 0.20.0)
产物指纹=sha256:5d50aeab7943d678f521e8822b7f716c540b6f9e460950cdcee42b6d418f684d  1436632 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791560247294\_smoke\dsh-web.log
---------------------------
```

**② 终版包轮（逐字报告；被测产物 == 发布产物）**：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.20.0.tgz (实际版本 0.20.0)
产物指纹=sha256:51d7de25134725c1955a5d6a177352a2ae53f10c39b1af1678311d714ae86e5a  1436959 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791560481739\_smoke\dsh-web.log
---------------------------
```

两轮的检查项集合归一（抹掉时间戳 / `sha256` / 隔离目录名）后 **逐行相同（18/18）** —— 回填只改 README 文案，
未改变任何被检查行为。

**T1–T5 明细（两轮一致）**：**T2** 安装版本 `0.20.0`、插件自带 `yaml` 已随安装落地（真实 pnpm 安装语义）；
**T1** 静态门禁扫描 15 个文件无 POSIX 专有常量具名导入；**T3** 核心运行时 **32 步全通过**（g-427 形态 8 步，每步盘面断言）
+ 步骤清单自证（清单 ≡ 实跑，32 个 id 完全一致）+ 失败路径（预置非空目标 ⇒ 明确业务错误、无平台错误码、源与阻碍物完好、
`tx.persist_failed` 恰 +1、重试收敛）+ 盘面总览（目标副本唯一 / 无残留空目录 / 无锁 / `tx.persist_failed=1`）
+ 32 步文案无 `EPERM/ENOTEMPTY/EBUSY/EACCES` + 跨进程并发 CAS（4 抢 1：1 成功、3 冲突被拒）；
**T4** 实例启动就绪 `http://127.0.0.1:3088/`；**T5** 路由已注册、看板载荷可读、Web UI 可达（HTTP 303）。
**唯一告警为设计内**：`--tarball` 模式下包内只有编译产物、无 `core/*.ts` ⇒ 台账对账改在仓库根完成，**非缺陷**。

**台账轮（`--static-only`；跨平台脚本，两轮平台如实分记、不混记）**。**Windows 轮**为 `win32/x64` +
Node `v24.21.0`（UNC 指向上述执行树的仓库根，即 `e3a2dba`）：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph
结果=PASS 通过2/失败0/告警0
覆盖=台账=67项/259处命中（忽略0行，未登记即判红）
---------------------------
```

另跑一轮 **Linux 轮**（`linux/x64` + Node `v26.7.0`，同树内 `node scripts/win-smoke-test.mjs --static-only .`）：

```text
dsh-graph Windows 冒烟 | 平台=linux/x64 node=v26.7.0
安装来源=dsh-graph
结果=PASS 通过2/失败0/告警0
覆盖=台账=67项/259处命中（忽略0行，未登记即判红）
---------------------------
```

两轮台账结论相同：**PASS 通过2/失败0/告警0**，台账 **67 项 / 259 处命中 / 未登记 0 / 忽略 0 行**
（g-428 口径；较 v0.19.8 的 66 项 / 258 处 **+1 项 +1 处**）。**Linux 轮不冒充 Windows 结论，Windows 轮亦不冒充 Linux 结论。**

**互操作路径与纯原生用户场景的差异（如实登记 ⇒ 不得读作「与原生完全一致」）**：

1. Windows 侧 `DSH_HOME` / workspace 位于 Windows `%TEMP%`（**非用户目录**），且由 WSL 内的 `cmd.exe` 驱动
   ⇒ **不是**用户在自己终端 / 双击直启的纯原生交互会话；
2. 被测 tarball 需**先由 Windows 进程复制到 `%TEMP%`** 再安装 —— 安装时的路径形态是**原生 Windows 路径**
   （这一点与原生场景一致），但「先复制」这步是互操作附加物（原生用户通常直接对下载目录里的 tarball 执行，**且 UNC 直喂必失败**，见上）；
3. 环境变量继承自 WSL 启动的 `cmd.exe`（`TEMP` / `USERPROFILE` 等已是 Windows 原生值，由脚本自报的 `%TEMP%` 隔离目录路径反证）；
4. **未覆盖**的纯原生场景：Windows 终端直启、非 `%TEMP%` 的用户目录、全新机器首次 `npx` 下载宿主。

⇒ 结论口径：**T1–T5 真跑在原生 Windows 进程上**（`win32/x64` 平台判定、`%TEMP%` 上的真实 NTFS 文件系统语义、
真实 pnpm 安装与依赖落地、真实 `dsh web` 实例与 REST），**但不是**「纯原生交互场景的完全等价复验」；
上述 4 点即本结论的边界。

**被测候选包 vs 终版包（差异实拍）**：两包各自解包后逐文件对比：

```text
$ diff -rq tmp/g467/rc-extract/package tmp/g467/final-extract/package
Files tmp/g467/rc-extract/package/README.md and tmp/g467/final-extract/package/README.md differ
```

⇒ **差异文件数 = 1（仅 `README.md`），逐字节相同 = 42 / 43**；产品代码 / 客户端 bundle / `prompts` / `diagrams`
全部逐字节相同。差异内容**全部是用户可见文案**：两份 README 的平台状态表 Windows 行由「未验证（待执行）」改为
「已实测通过」并附实测事实（**macOS 行保持不变**）。⇒ ① 的真机结论对 ② 继续有效，且 **② 自身已重新真机验证**。

**平台归属如实标注**：红线 1 的 Windows 真机结论以 ① / ② 两轮（`win32/x64`）为准；台账轮按 Windows / Linux 分记。
**macOS 本次未执行**（最近一次真机结论见 §7.7，覆盖 v0.19.8 产品代码，**不能替代**本版）。

**Windows 侧临时目录清理**：本轮自建的暂存目录 `%TEMP%\g467win`、`%TEMP%\g467win-final`，以及脚本自建的
`%TEMP%\dsh-graph-win-smoke-1791560247294` / `-1791560481739`（含 UNC 失败轮 `-1791560136721`）均已删除。
`%TEMP%` 下另有一个 **2026-10-06** 创建的旧 `dsh-graph-win-smoke-1791228282449`，**非本次 attempt 所建、保持原样未动**（如实登记）。
仓库内无 Windows 侧残留产物（主树 `git status --porcelain` = 0）。

**证据留存（防 worktree 清理后失效）**：上述 5 份原始逐字日志全文（两轮真机 + UNC 失败轮 + 两平台台账轮）
与回填后的整套件闸门输出另存于**仓库主树** `tmp/uat-v0200/g467-evidence/`；**回填重打的终版包**另存一份于
`tmp/uat-v0200/g467-final-pack/dsh-graph-0.20.0.tgz`（sha256 `51d7de25134725c1955a5d6a177352a2ae53f10c39b1af1678311d714ae86e5a`，
与发布清单 §5「终版包」列**逐字一致**）。两处均位于 gitignored `tmp/` 下，**供发布与对账取证，不入 git**。

---

### 7.9 v0.20.1 真机报告（三轮均 PASS：① 候选包轮 + ② / ③ 闭环轮；逐字粘贴，2026-10-10）

**执行树**：真机侧 = 负责人的**原生 Windows 主机**，经 WSL↔Windows 互操作驱动（形态同 §7.8）；仓库侧 =
worktree `.worktrees/g-471-att-02`（第 1 轮）/ `.worktrees/g-471-att-03`（第 2 轮文档回填）/
`.worktrees/g-471-att-04`（第 3 轮：README 平台行改跨轮稳定措辞 + 重建重打 + docs 指纹回填）/
`.worktrees/g-471-att-05`（第 3 轮真机结论回填 + 发布正文合并去重 + tag 树重建重打对账预演），
分支 `g-471-att-02` / `g-471-att-03` / `g-471-att-04` / `g-471-att-05`，第 1 轮基线 `39a47c81be7917d897c37c700c7aa4f30680ae13`
（= `v0.20.1-test` 顶点 = att-001 候选包所在树），第 3 轮基线 `69d1e9cd659ca68f62b3ea90f16876a059ab40c7`，
第 3 轮真机结论回填基线（att-005）`e02b03a783b4f0a0bc63d6131f8433a5b8062adc`。

**被测产物（逐轮各自钉 sha256）**：

| 轮 | 产物 | 字节数 | sha256 | 结果 |
| --- | --- | --- | --- | --- |
| ① 候选包轮（第 1 轮，回填前） | att-001 发布的 v0.20.1 候选包 `dsh-graph-0.20.1.tgz`（本轮结束后**另存**为 `tmp/uat-v0201/dsh-graph-0.20.1.round1-9b3e3e37.tgz`，保留第 1 轮证据） | 1437282 | `9b3e3e37afec42e40ebdce0c567f75c69e383b512fe8a3d37e7409fd4c83709b` | PASS（宿主 `0.2.0-rc.2`） |
| ② 闭环轮（第 2 轮，**已执行 PASS**） | README 平台表回填后**重建重打**的当轮发布候选 `tmp/uat-v0201/dsh-graph-0.20.1.tgz`（**= 当轮发布产物**，43 成员；另存为 `tmp/uat-v0201/dsh-graph-0.20.1.round2-94459a16.tgz`） | 1437660 | `94459a16ae7d8dd378230d4c8daaf0f7885d2cd68b08e67b743d28d3b2d9c22c` | PASS（宿主 `0.2.1-alpha.2`） |
| ③ 第 3 轮（**终轮，闭环**；README 平台行改为**按宿主代际陈述的跨轮稳定措辞**后重建重打；**已执行**） | **终态发布产物** `tmp/uat-v0201/dsh-graph-0.20.1.tgz`（43 成员；相对 ② **只改包内 `README.md` 两处 hunk `52c52` / `294c294`**，其余 42/43 逐字节相同，包内 `index.js` 仍 `d24c5e1f…b213`） | 1437812 | `44dc4473940d41a7f1141e7b9b96f1e89e49788c7f070a818c8913a5e716f6ee` | **PASS**（宿主 `0.2.1-alpha.2`，经 `--dsh` 显式锁定；通过 15 / 失败 0 / 告警 1，T3 32/32 步；执行时刻 `2026-10-10T08:38:52.827Z`）⇒ **被测产物 == 发布产物，闭环成立** |

**① 候选包轮 · 环境**：`win32/x64`（原生 Windows 进程）、Windows Node `v24.21.0`、宿主 DSH `0.2.0-rc.2`
（经 `npx -y @deepseek-ai/dsh` 取得 = npm `latest` 标签）、默认端口 3088；隔离 `DSH_HOME` / profile 位于
Windows `%TEMP%\dsh-graph-win-smoke-1791613122032`，跑完由脚本**自动清理**。

**① 候选包轮 · 执行形态（WSL↔Windows 互操作，沿用 §7.8 的两条一手事实）**：由 WSL2（Arch Linux）内的 `cmd.exe` 驱动并
**显式给 Windows cwd**（Windows `node.exe` **不接受 WSL cwd、会挂起**）；被测 tarball **先由 Windows 侧进程
复制到 `%TEMP%`**（**原生 Windows 路径**）再交给 `--tarball` —— **UNC 路径直喂必失败**（§7.8 实测：pnpm 报
`…as it does not exist.`，该轮 `通过1/失败2/告警0`）。

**① 候选包轮（逐字报告）**：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.20.1.tgz (实际版本 0.20.1)
产物指纹=sha256:9b3e3e37afec42e40ebdce0c567f75c69e383b512fe8a3d37e7409fd4c83709b  1437282 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=%TEMP%\dsh-graph-win-smoke-1791613122032\…\dsh-web.log（隔离目录，脚本自建、跑完已自动清理）
---------------------------
```

> 上块**按执行件同形组织**，各行内容**逐字取自负责人第 1 轮报告的「可直接引用事实」**；脚本原始 stdout 全文由负责人留存。

**① 候选包轮 · 分层事实（本轮真机实测，逐项）**：

- **T2 隔离 profile 安装 OK**：安装版本 `0.20.1`、插件自带依赖 `yaml` 随安装落地（真实 pnpm 安装语义）。
- **T1 静态门禁 OK**：扫描 **15 个文件**，无 POSIX 专有常量具名导入。
- **T1 台账层 WARN**：发布包内无产品源码（`core/*.ts`）⇒ 本次**未做台账对账** —— **设计内**，台账对账应改在
  仓库根用 `--static-only .` 完成；这也是本轮**唯一告警**。
- **T3 全 OK**：看板文件系统生命周期 **32 步全通过**（g-427 形态 8 步，每步盘面断言）+ **步骤清单自证 32/32**
  （清单 ≡ 实跑）+ 失败路径（明确**业务错误**、无平台错误码、`tx.persist_failed=1`、重试收敛）+ 盘面总览 +
  32 步文案无平台错误码 + **跨进程并发 CAS（4 抢 1：1 成功、3 冲突被拒）**。
- **T4 实例启动 / 插件加载 OK**：`http://127.0.0.1:3088/?token=***`。
- **T5 路由已注册 / 看板载荷可读 / Web UI 可达（HTTP 303）**。
- **合计：通过 15 / 失败 0 / 告警 1，总判定 PASS。**

**① 候选包轮 · 边界（必须如实读，不得越过）**：

1. **本轮记作「候选包轮」**：被测产物 = att-001 候选包；README 平台表回填后须**重建重打并对新包重跑**，才算
   「被测产物 == 发布产物」的**闭环轮** —— **第 2 轮已由负责人于 2026-10-10 执行并 PASS**（见下「② 闭环轮」）。
2. **宿主代际未锁到本版目标**：`npx -y @deepseek-ai/dsh` 解析到 `latest` = `0.2.0-rc.2`，**未覆盖本版真正要修的
   `0.2.1` 宿主线** ⇒ 第 2 轮**已锁定** `@deepseek-ai/dsh@0.2.1-alpha.2`（见下「② 闭环轮」，代际缺口已补上）。
3. **Windows 上「派发可用」维度未覆盖**：T1–T5 **不含派发** ⇒ 本行结论只覆盖**安装 / 启动 / REST**层；
   「派发可用」维度本版在 **Linux/WSL2 隔离实例**上验证（新宿主 `startActivation` 形态与旧宿主 `startContinuable`
   形态**各成功派发一次、各拿到真实 `childId`**，见发布清单 §4），**Windows 未经真机验证** —— **不得**把本轮
   PASS 读作 Windows 三维度（安装 / 启动 / 派发可用）齐全。
4. **互操作形态与纯原生用户场景的 4 点差异同 §7.8**（`%TEMP%` 隔离 home、tarball 先复制到 `%TEMP%`、
   环境变量继承自 WSL 启动的 `cmd.exe`、未覆盖 Windows 终端直启 / 非 `%TEMP%` 用户目录 / 全新机器首次 `npx` 下载宿主）。
5. **macOS 本次未执行**（最近一次真机结论见 §7.7，覆盖 v0.19.8 产品代码，**不能替代**本版）。

**候选包 vs 回填后新包（差异实拍，供第 2 轮参照）**：两包各自解包后逐文件对比：

```text
$ diff -rq tmp/uat-v0201/extract-round1/package tmp/uat-v0201/extract-new/package
Files tmp/uat-v0201/extract-round1/package/README.md and tmp/uat-v0201/extract-new/package/README.md differ
```

⇒ **差异文件数 = 1（仅 `README.md`），逐字节相同 = 42 / 43**；产品代码 / 客户端 bundle / `prompts` / `diagrams`
全部逐字节相同。差异**恰 4 处、全部是用户可见文案**（`diff` 输出 `52c52` / `61c61` / `294c294` / `303c303`）：
包内 README 的**平台状态表 Windows 行（中 / 英）**与**「本版这样验证 / How this release was verified」要点（中 / 英）**
由「未验证」改为「已实测通过 …」并附 caveat（**macOS 行保持不变**）。⇒ ① 的真机结论对新包的**被检查行为**继续有效
（与 §7.8 同形）；**第 2 轮已在新包上真跑并 PASS（见下「② 闭环轮」），不以本段差异实拍替代第 2 轮结论。**

**② 闭环轮（第 2 轮）真机报告（逐字，2026-10-10）**：

**② 闭环轮 · 环境**：`win32/x64`（原生 Windows 进程）、Windows Node `v24.21.0`、宿主 DSH **`0.2.1-alpha.2`**
（经 `--dsh "npx -y @deepseek-ai/dsh@0.2.1-alpha.2"` **显式锁定**，不用 npm `latest`）、默认端口 3088；
隔离 `DSH_HOME` / profile 位于 Windows `C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791615909851`，
跑完由脚本**自动清理**。执行时刻 `2026-10-10T07:05:09.850Z`。

**② 闭环轮 · 命令形态（本轮新增的一手互操作事实）**：

- `--dsh` 在脚本内是**单个字符串**（`splitCmd` 按空白拆分）⇒ PowerShell 里经 `cmd.exe /c "…"` 调用时
  内层引号必须写成 **`""npx -y @deepseek-ai/dsh@0.2.1-alpha.2""`**；更省事的等价形态是**在 PowerShell 里直跑**
  （`Set-Location $env:TEMP` 后 `& node.exe <UNC 脚本> --dsh "…" --tarball "$env:TEMP\…tgz"`），因 cwd 已是 Windows 路径。
- `npx -y @deepseek-ai/dsh` 解析到 `latest` = `0.2.0-rc.2` ⇒ 要覆盖 **`0.2.1` 代际必须显式锁版本**
  （第 1 轮的代际缺口已在本轮补上）。

**② 闭环轮（逐字报告）**：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.20.1.tgz (实际版本 0.20.1)
产物指纹=sha256:94459a16ae7d8dd378230d4c8daaf0f7885d2cd68b08e67b743d28d3b2d9c22c  1437660 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791615909851\…\dsh-web.log（隔离目录，脚本自建、跑完已自动清理）
---------------------------
```

> 上块**按执行件同形组织**，各行内容**逐字取自负责人第 2 轮报告的「可直接引用事实」**；脚本原始 stdout 全文由负责人留存。

**② 闭环轮 · 分层事实（本轮真机实测，逐项）**：

- **T2 隔离 profile 安装 OK**：宿主 dsh 版本 `0.2.1-alpha.2`；安装版本 `0.20.1`、插件自带依赖 `yaml` 随安装落地（真实 pnpm 安装语义）。
- **T1 静态门禁 OK**：扫描 **15 个文件**，无 POSIX 专有常量具名导入。
- **T1 台账层 WARN**：发布包内无产品源码（`core/*.ts`）⇒ 本次**未做台账对账** —— **设计内**（与第 1 轮同），
  台账对账应改在仓库根用 `--static-only .` 完成；这也是本轮**唯一告警**。
- **T3 全 OK**：看板文件系统生命周期 **32 步全通过**（g-427 形态 8 步，每步盘面断言）+ **步骤清单自证 32/32**
  （清单 ≡ 实跑）+ 失败路径（明确**业务错误**、无平台错误码、`tx.persist_failed=1`、重试收敛）+ 盘面总览 +
  32 步文案无平台错误码 + **跨进程并发 CAS（4 抢 1：1 成功、3 冲突被拒）**。
- **T4 实例启动 / 插件加载 OK**：`http://127.0.0.1:3088/?token=***`。
- **T5 路由已注册 / 看板载荷可读 / Web UI 可达（HTTP 303）**。
- **合计：通过 15 / 失败 0 / 告警 1，总判定 PASS。**

**② 闭环轮 · 闭环成立结论**：第 2 轮的被测产物 = **终态发布候选** `dsh-graph-0.20.1.tgz`
（sha256 `94459a16ae7d8dd378230d4c8daaf0f7885d2cd68b08e67b743d28d3b2d9c22c` / 1437660 B）= 发布产物本身
⇒ **「被测产物 == 发布产物」闭环成立**。两轮 PASS：第 1 轮候选包轮宿主 `0.2.0-rc.2`、
第 2 轮闭环轮宿主 `0.2.1-alpha.2`（本版修复目标代际）；此后不再改包内文件。

**② 闭环轮 · 边界（必须如实读，不得越过）**：

1. **Windows 上「派发可用」维度未覆盖**：T1–T5 **不含派发** ⇒ 本行结论只覆盖**安装 / 启动 / REST**层；
   「派发可用」维度本版在 **Linux/WSL2 隔离实例**上验证（新宿主 `startActivation` 形态与旧宿主 `startContinuable`
   形态**各成功派发一次、各拿到真实 `childId`**，见发布清单 §4），**Windows 未经真机验证** —— **不得**把本轮
   PASS 读作 Windows 三维度（安装 / 启动 / 派发可用）齐全。
2. **互操作形态与纯原生用户场景的 4 点差异同 §7.8**（`%TEMP%` 隔离 home、tarball 先复制到 `%TEMP%`、
   环境变量继承自 WSL 启动的 `cmd.exe`、未覆盖 Windows 终端直启 / 非 `%TEMP%` 用户目录 / 全新机器首次 `npx` 下载宿主）。
3. **macOS 本次未执行**（最近一次真机结论见 §7.7，覆盖 v0.19.8 产品代码，**不能替代**本版）。

**③ 第 3 轮（终轮，闭环）真机报告（逐字，2026-10-10）**：

**③ 终轮 · 环境**：`win32/x64`（原生 Windows 进程）、Windows Node `v24.21.0`、宿主 DSH **`0.2.1-alpha.2`**
（经 `--dsh "npx -y @deepseek-ai/dsh@0.2.1-alpha.2"` **显式锁定**，不用 npm `latest`）、端口 3088；
隔离 `DSH_HOME` / profile 位于 Windows `C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791621532828`，
跑完由脚本**自动清理**。执行时刻 `2026-10-10T08:38:52.827Z`。

**③ 终轮 · 命令形态**：与 ② 同形 —— PowerShell 内直跑
（`Set-Location $env:TEMP` 后 `& node.exe <UNC 脚本> --dsh "npx -y @deepseek-ai/dsh@0.2.1-alpha.2" --tarball "$env:TEMP\…tgz"`，
cwd 已是 Windows 路径）；tarball **先由 Windows 侧复制到 `%TEMP%`** 再喂原生 Windows 路径（UNC 直喂必失败）。
细节同「② 闭环轮 · 命令形态」（上文）与 §7.8 两条一手事实。

**③ 终轮（逐字报告）**：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.20.1.tgz (实际版本 0.20.1)
产物指纹=sha256:44dc4473940d41a7f1141e7b9b96f1e89e49788c7f070a818c8913a5e716f6ee  1437812 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）——请在仓库根用 `node scripts/win-smoke-test.mjs --static-only .` 做台账核对
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1791621532828\…\dsh-web.log（隔离目录，脚本自建、跑完已自动清理）
---------------------------
```

> 上块**按执行件同形组织**，各行内容**逐字取自负责人第 3 轮报告的「可直接引用事实」**；脚本原始 stdout 全文由负责人留存。

**③ 终轮 · 分层事实（本轮真机实测，逐项）**：

- **T2 隔离 profile 安装 OK**：宿主 dsh 版本 `0.2.1-alpha.2`；安装版本 `0.20.1`、插件自带依赖 `yaml` 随安装落地（真实 pnpm 安装语义）。
- **T1 静态门禁 OK**：扫描 **15 个文件**，无 POSIX 专有常量具名导入。
- **T1 台账层 WARN**：发布包内无产品源码（`core/*.ts`）⇒ 本次**未做台账对账** —— **设计内**（与第 1 / 2 轮同），
  台账对账应改在仓库根用 `--static-only .` 完成；这也是本轮**唯一告警**。
- **T3 全 OK**：看板文件系统生命周期 **32 步全通过**（g-427 形态 8 步，每步盘面断言）+ **步骤清单自证 32/32**
  （清单 ≡ 实跑）+ 失败路径（明确**业务错误**、无平台错误码、`tx.persist_failed=1`、重试收敛）+ 盘面总览 +
  32 步文案无平台错误码 + **跨进程并发 CAS（4 抢 1：1 成功、3 冲突被拒）**。
- **T4 实例启动 / 插件加载 OK**：`http://127.0.0.1:3088/?token=***`。
- **T5 路由已注册 / 看板载荷可读 / Web UI 可达（HTTP 303）**。
- **合计：通过 15 / 失败 0 / 告警 1，总判定 PASS。**

**③ 终轮 · 闭环成立结论**：第 3 轮的被测产物 = **终态发布产物** `dsh-graph-0.20.1.tgz`
（sha256 `44dc4473940d41a7f1141e7b9b96f1e89e49788c7f070a818c8913a5e716f6ee` / 1,437,812 B / 43 成员）=
发布产物本身 ⇒ **「被测产物 == 发布产物」闭环成立**。**三轮均 PASS**：第 1 轮候选包轮宿主 `0.2.0-rc.2`、
第 2 轮闭环轮与**第 3 轮终轮**宿主 `0.2.1-alpha.2`（本版修复目标代际），三轮 T1–T5 **均 15/0/1**、T3 **均 32/32 步**
（唯一告警三轮同为发布包内无 `core/*.ts` 的台账提示，设计内）。⇒ **发布产物 `44dc4473…` 即终态**；此后 `docs/` 回填
**不入包** ⇒ 指纹不再变化，**不会触发第 4 轮**。

**③ 终轮 · 边界（必须如实读，不得越过）**：

1. **Windows 上「派发可用」维度未覆盖**：T1–T5 **不含派发** ⇒ 本轮结论只覆盖**安装 / 启动 / REST**层；
   「派发可用」维度本版在 **Linux/WSL2 隔离实例**上验证（新宿主 `startActivation` 形态与旧宿主 `startContinuable`
   形态**各成功派发一次、各拿到真实 `childId`**，见发布清单 §4），**Windows 未经真机验证** —— **不得**把本轮
   PASS 读作 Windows 三维度（安装 / 启动 / 派发可用）齐全。
2. **命令形态与互操作差异同 ② / §7.8**（`%TEMP%` 隔离 home、tarball 先复制到 `%TEMP%`、环境变量继承自 WSL 启动的
   `cmd.exe` / PowerShell、未覆盖 Windows 终端直启 / 非 `%TEMP%` 用户目录 / 全新机器首次 `npx` 下载宿主）。
3. **宿主代际覆盖仍为两代际、但终态产物上只实测了一种**：③ 与 ② 同锁 `0.2.1-alpha.2`；`0.2.0-rc.2` 由 ① 覆盖，
   而 ① 的被测包是**回填前候选包**（`9b3e3e37…`）⇒ **终态发布产物 `44dc4473…` 上实测的宿主代际仅 `0.2.1-alpha.2`**，
   不得读作终态产物已在两个代际上真机验证。
4. **macOS 本次未执行**（最近一次真机结论见 §7.7，覆盖 v0.19.8 产品代码，**不能替代**本版）。

**平台归属如实标注**：红线 1 的 Windows 真机结论本版以**已执行的三轮**（① 候选包轮 + ② 闭环轮 + ③ 终轮，均 `win32/x64`；
T1–T5 **均 15/0/1**、T3 **均 32/32 步**）为准；**② 的被测产物即当轮发布产物、③ 的被测产物即终态发布产物 ⇒ 两轮闭环均成立**。
包内 README 平台行自第 3 轮起为**按宿主代际陈述的跨轮稳定措辞**（覆盖 `0.2.0-rc.2` 与 `0.2.1-alpha.2`，不写轮次计数
⇒ 后续 `docs/` 回填不再触发改包）⇒ att-004 **重建重打**得终态发布产物 `44dc4473…`（相对 ② **只改 `README.md` 两处 hunk**、
42/43 逐字节相同），**③ 已在该产物上真机 PASS ⇒ 终态发布产物的「被测产物 == 发布产物」闭环成立**；att-005 在本 worktree
复现的 tag 树重建重打对账预演得**逐字节同一包**（`44dc4473…` / sha1 `9c376204…` / 1,437,812 B / 43 成员，见发布清单 §5）。
「派发可用」维度仍**不含在 T1–T5 内**（Windows 未经真机验证）；**原生 macOS 本版仍未执行**。

---

### 7.10 v0.20.2 Round A' 真机结论（**已回填：负责人真机实测 2026-10-10 · 全绿**）

**为什么需要这一轮**：Windows Round A（2026-10-10，win32/x64 + Node v24.21.0）在 v0.20.2 候选前
暴露了 **H4 判红**与 **H1/H2 WARN**（两处均只在真机暴露，Linux 上全绿；根因与修复见 §3.5.4 / §3.5.5）。
修复轮在 Linux 上已全绿，但**修复的真机有效性必须由负责人重跑 Round A 才能定论**。

**回填前必须成立的前置条件**（由自动化守卫保证，与真机无关）：
- §3.5.4 的注入三态忠实性（`false ∧ present=true ∧ 拼写不同 ⇒ null`）由 `core/tests/g477-*` 穷尽决策表
  + 结构守卫在每次 `run-tests` 中复核；
- §3.5.5 的发现命令构造/候选面由 `--self-test` 与 `core/tests/g477-*` 夹具复核。

**如何在真机上取证**（负责人执行，逐字粘贴回本小节）：

```text
# ① 自检（离线、秒级；应打印「自检全部通过。」）
node scripts/win-smoke-test.mjs --self-test
# ② 静态门禁 + 台账 + H 系列组合探针（应打印完整覆盖清单与 harness 组合矩阵）
node scripts/win-smoke-test.mjs --static-only .
node scripts/platform-smoke-test.mjs --static-only .
```
**预期判读（回填时逐项核对）**：H4 = `PASS`，且 H4 详情里的「大小写注入」一段必须是
`不敏感卷→A.txt(aliased=true)；敏感卷→null`（**敏感侧必须是 `null`**，这是本轮的判定点）；
H1/H2 = `PASS`（组合声明被发现）或至少 WARN 文案给出可复制的定位命令；矩阵行与「可复制回传的报告」
整段（含 `覆盖=…` 行）一并粘贴。

| 平台 | 执行日期 | 平台/架构 | Node | H1 | H2 | H3 | H4 | H5 | H6 | T1–T5 | 结论 | 执行人 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Windows · **v0.20.2**（Round A' = **修复后静态复跑**） | 2026-10-10 | win32/x64 | v24.21.0 | **PASS** | **PASS** | SKIP（需真机/实例） | **PASS** | **PASS** | **PASS** | —（Round A' 不跑 T1–T5，见 §7.11） | **PASS**（win-smoke **8/0/0** 全绿；platform-smoke **12/0/2**，两条 WARN 见下） | 负责人（miuzel） |

> ✅ **本小节已由负责人真机实测回填**（2026-10-10，win32/x64 + Node v24.21.0）：**agent 未预填任何 PASS/FAIL、
> 未把 Linux 结论抄成 Windows 结论**（发布红线 1 保持）—— 独立性的证据是「判红在前、转绿在后」：
> Round A 的判红原始记录仍逐字保留在 §3.5.4 / §3.5.5 的「真机现象」段，与本轮构成
> 「**真机判红 → 修复 → 真机复验转绿**」闭环（若为预填/抄录，§3.5.4 的 `984,000 B` 等真机细节无从产生）。

**本轮两件执行件分别取证（各自对应一个必须的测量面）**：

| 命令 | 被测树 | 为何必须这样跑 |
| --- | --- | --- |
| `win-smoke-test.mjs --static-only <仓库>`（**UNC 直跑**，cwd 在 `%TEMP%`） | `.worktrees/g-476-att-01` = `v0.20.2-test` 提交 `6a1d5e5` | H1/H2/H4/H5 要真 import 产品模块 ⇒ 依赖经 WSL 侧 `node_modules` 解析即可判定；代价：cwd 不在树内 ⇒ `--self-test` 的 **H 消费审计打 INFO 跳过**（**不算通过**），同一守卫另由 `core/tests/g475-*` 在 Linux 门禁逐次复核 |
| `win-smoke-test.mjs --static-only .` + `platform-smoke-test.mjs --static-only .`（**解到 Windows 本地盘 NTFS** 的树包 `windows-gate-tree.tgz`，sha256 `6d806ced…`） | 同上（树包内容 = `6a1d5e5` 树 + 已构建 `dist/` + 产品运行时依赖 `node_modules/yaml`） | P1/P4/P5/P6 是**在目标 FS 上实测**（大小写别名 / 并发 CAS / 跨 FS rename / locale 往返）⇒ 走 UNC 等于在测 WSL 侧文件系统，结论对 NTFS 无效 |

**逐字回传（负责人粘贴；`覆盖=…` 行与矩阵行原样，未改写任何判定字符）**：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
结果=PASS 通过8/失败0/告警0
覆盖=台账=67项/260处命中（忽略0行，未登记即判红）  派发可用=零硬编码 shell 名（接线齐备）  H组合=5/6 通过，1 项显式跳过（需真机/实例）
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
组合来源：92 个声明文件（…\npm-cache\_npx\…\node_modules ×6, C:\Users\mingxuan\.dsh\profiles, …\profiles\node_modules）

dsh-graph 平台门禁 | 平台=win32/x64 node=v24.21.0 标注=非支持平台(win32)
逐项=P1=WARN P2=PASS P3=PASS P4=PASS P5=WARN P6=PASS M4=PASS H=H1:PASS H2:PASS H3:SKIP H4:PASS H5:PASS H6:PASS
结果=PASS 通过12/失败0/告警2 转发exit=0
  WARN P1 大小写敏感性 :: 大小写敏感=false fileAliased=true sameInode=true dirAliased=true
  WARN P5 跨 FS rename(EXDEV) :: 未找到可写的第二文件系统（候选：/dev/shm, /tmp, /var/tmp）
```

**本轮判定点逐项核对（三条关键点全中）**：

1. **修复的真机有效性（g-477①）**：H4 详情为
   `分隔符：a\b.txt=拒绝 /abs.txt=拒绝 ../esc.txt=拒绝 a/b.txt=接受 ok.txt=接受；大小写注入：请求=a.txt；不敏感卷→A.txt(aliased=true)；敏感卷→null`
   ⇒ **敏感侧已是 `null`**，与 Round A 的「敏感卷下 `a.txt` 仍被别名到 `A.txt`」**正相反** ⇒
   注入三态在**真实不敏感卷（NTFS）**上忠实（Round A 之所以判红，正是因为它退到 `lstatSync` 而 NTFS 大小写不敏感地找到了文件）。
2. **原始缺陷的真机闭环（g-473）**：H1 =
   `组合声明：win32=pwsh linux=bash darwin=bash；插件解析（探针）逐平台一致；回落=win32:pwsh linux:bash darwin:bash；当前平台 win32=pwsh（来源 probe）；组合来源=92 个声明文件`；
   H2 = 三路径（`reviewer` / `collector` / `executor-minimal`，standard 与 minimal 两种模式）在 `@win32` 全部解析为 `pwsh`、
   在 `@linux` 全部为 `bash`，且 `负向对照已判红`、`组合工具名=8+graph_*51`
   ⇒ **win32 组合里不再出现 `bash`**、白名单求交按组合实际存在名字驱动 ⇒ 「Windows 上派发必然起不来」那条病根获得**真机反证**。
3. **发现链路真机可用（g-477②）**：`组合来源=92 个声明文件`（含 `_npx\…` 与 `\.dsh\profiles`）
   ⇒ Windows 上组合声明**被发现**，H1/H2 不再因「找不到声明」退化为 WARN（Round A 的病根之一即发现不到）。

**告警与边界（如实登记，不读作通过）**：

- `P1` WARN = **NTFS 大小写不敏感**（设计内、已附影响说明）：仅大小写不同的 goal id / version slug 会落到**同一实体**
  （后写覆盖前者）、`A`/`a` 目录互相别名。**该风险是否要在引擎侧加护栏（拒绝创建仅大小写不同的新实体）属负责人决策**，
  本轮只报告（口径同 P1 的「本项只报告风险」）。
  ⇒ **负责人裁决（2026-10-10）：记为已知限制、不改引擎**（单机单用户场景下，为「仅大小写不同的 id 互相别名」
  引入创建期拒绝逻辑收益低、复杂度高）。**本条即该限制的权威登记位置** —— 排查「看板串档 / 目标莫名被覆盖」时
  先按此口径核对 goal id 与 version slug 的**大小写拼写**是否与他人重复（引擎不会替你拒绝）。
- `P5` WARN = Windows 上无第二个可写文件系统 ⇒ **跨 FS `rename(EXDEV)` 在 win32 上未实测**（代码侧缓解：临时文件与目标同目录）；不影响本轮结论。
- `H3=SKIP(需真机/实例)` **逐字保留** ⇒ **「Windows 上真派发 reviewer + collector + executor-minimal」尚未被回答**，
  须由 §7.11 的 H3 段回传事实后才能定论；本节不得据此声称派发端到端可用。
- 本轮**不跑 T1–T5**（安装 / 启动 / REST）⇒ 表内 `T1–T5` 列记 `—（见 §7.11 Round B）`；
  platform-smoke 的「本机平台是 win32（非 macOS/Linux）⇒ 平台效力声明不成立」边界原样保留。

> 📌 **过程留痕（同一轮的第一次尝试失败，已废弃、勿引用其数字）**：首次本地树包**排除了全部 `node_modules`**，
> 而 H1/H2/H4/H5 与 P4.a/P6 会真 import 产品模块（`dist/core/ops.js` ⇒ `yaml`）⇒ 真机上
> `Cannot find package 'yaml'`：H1/H2/H4/H5 退化为 **WARN（= 本轮没测到，H4 结论未取得）**、P4.a/P6 连带 FAIL。
> 该次尝试同时暴露**验证方法缺陷**：树解在**仓库内部**自验会因 Node 解析沿父目录上溯而**捡到主树 `node_modules`** ⇒ 假绿。
> 树包已修（单独追加零依赖的 `node_modules/yaml`），并在**无任何祖先 `node_modules`** 的目录复验后才上机；
> 上表为修复后的复跑结果。**教训（已写入 Windows 取证食谱）**：①「解在仓库内」不构成验证；② H1/H2/H4/H5 出现 `WARN` 一律视为本轮没测到。

---

### 7.11 v0.20.2 Round B（完整 tarball 门禁）与 H3（派发可用）真机结论（**已回填：负责人真机实测 2026-10-10 · 两项全绿 PASS**）

**为什么需要这两项**：

- **Round B = T1–T5 全量**（安装 / 启动 / REST 层；链接宿主 **`@deepseek-ai/dsh@0.2.1-alpha.2`**，即本版修复目标代际）。
  ⚠️ **口径边界**：T1–T5 **不含「派发可用」维度** ⇒ Round B 的 PASS 只能读作安装 / 启动 / REST 已通过。
- **H3 = 派发可用**（三条路径：`reviewer` / `collector` / `executor-minimal`）。**v0.20.1 的教训**是本版新增 H 系列探针的直接原因：
  那一轮的 T1–T5 在 Windows 上**全绿**，却漏掉了「Windows 上派发根本起不来」这一类问题（根因与修复见 §3.5.4 / §3.5.5）
  ⇒ 只有 H3 才能真正回答「Windows 上派得出去吗」。H3 **不是** T1–T5 的替代，两项都必须有。

**被测产物（两轮共用，即本版发布候选）**：`dsh-graph-0.20.2.tgz` —— sha256
`f39517c3aa0470e3aa60d9541a06842f4633523f024fd697b456e68aed0e0703`、1,444,792 B、**43 成员**、包内不含 `docs/`、
包内 `package.json` version 与 `PLUGIN_VERSION` = `0.20.2`（见 `docs/release-checklist-v0.20.2.md` §5）。

**如何在真机上取证**（负责人执行；三段可复制命令与两条一手互操作事实见本地产物
`tmp/uat-v0202/WINDOWS-GATE-RECIPE.md`，`tmp/` 不入版本控制）：

```text
# Round B（%TEMP% 内、原生 Windows 路径；UNC 直喂 --tarball 必失败）
Copy-Item \\wsl.localhost\archlinux\home\miuzel\workspace\personal\dsh-graph\tmp\uat-v0202\dsh-graph-0.20.2.tgz $env:TEMP\dsh-graph-0.20.2.tgz
(Get-FileHash $env:TEMP\dsh-graph-0.20.2.tgz -Algorithm SHA256).Hash   # 应 == F39517C3…E0703
Set-Location $env:TEMP
& <node.exe> \\wsl.localhost\archlinux\home\miuzel\workspace\personal\dsh-graph\scripts\win-smoke-test.mjs --dsh "npx -y @deepseek-ai/dsh@0.2.1-alpha.2" --tarball "$env:TEMP\dsh-graph-0.20.2.tgz"

# H3（Windows 隔离实例；DSH_HOME 与 workspace 都在 %TEMP% 下，端口 3093）
# ① 装候选并起实例 ② GUI 新建会话 → graph_claim_supervisor 接管（唯一人工一步）
# ③ 采集三条真派发事实 ④ 两道门禁消费事实 —— 完整命令见配方 §段 3
```

**回填时逐项核对（Round B）**：`结果=PASS 通过15/失败0/告警1`、**T3 生命周期 32/32 步**、唯一告警 =
`--tarball` 模式发布包内无 `core/*.ts`（设计而非缺陷 ⇒ 台账对账改在仓库根完成）；
并把「可复制回传的报告」**整段**（含 `覆盖=…` 行）粘贴回本小节。

**回填表 · Round B（T1–T5）**

| 平台 | 执行日期 | 平台/架构 | Node | 宿主 DSH | 被测产物 sha256 | T1–T5 | T3 步数 | 结论 | 执行人 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Windows · **v0.20.2**（Round B，完整 tarball 门禁） | 2026-10-10 | win32/x64 | v24.21.0 | `0.2.1-alpha.2`（配方锁定代际） | `f39517c3…`（**实测对账一致**，1,444,792 B） | **15/0/1** | **32/32** | **PASS**（仅读作安装 / 启动 / REST 已通过；**不含派发维度**） | 负责人（miuzel） |
| Windows · **v0.20.2**（Round B **附测**：旧代际宿主兼容） | 2026-10-10 | win32/x64 | v24.21.0 | `0.2.0-rc.2`（**非**配方锁定代际，属附加证据） | `f39517c3…`（**同一产物**） | **15/0/1** | **32/32** | **PASS**（同一候选产物在更旧的宿主代际上同样通过 ⇒ 未见宿主代际回归） | 负责人（miuzel） |

**逐字回传（Round B；`覆盖=…` 行与 T2/T3/T4/T5 关键行原样）**：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.20.2.tgz (实际版本 0.20.2)
产物指纹=sha256:f39517c3aa0470e3aa60d9541a06842f4633523f024fd697b456e68aed0e0703  1444792 B
结果=PASS 通过15/失败0/告警1
覆盖=T3生命周期=32步（g-427 形态 8 步，每步盘面断言）
  WARN T1 OS 调用点覆盖清单（台账层） :: 未找到产品源码（core/*.ts）：本次未做台账对账（发布包内只有编译产物）

T2 · 全新隔离 profile 安装 — dsh 版本 0.2.1-alpha.2；[ OK ] 安装 tarball；[ OK ] 插件自带依赖已随安装落地 — yaml 已安装；已安装 dsh-graph 版本 0.20.2
T3 · 建目标/判据/标签锁/CAS/validate — goal=g-001，32 步全通过，validate 返回空
T3 · 看板文件系统生命周期（清单式 32 步） + 步骤清单自证（清单 ≡ 实跑，32/32）
T3 · 失败路径：预置非空目标 ⇒ 明确业务错误（含路径与「已存在/非空」语义、无平台错误码、源与阻碍物完好、tx.persist_failed 恰好 +1）
T3 · 盘面总览（副本数唯一 / 无残留空目录 / 无锁与临时产物 / tx.persist_failed=1）
T3 · 用户可见文案不泄漏平台错误码 — 已核 32 步文案，无 EPERM/ENOTEMPTY/EBUSY/EACCES
T3 · 跨进程并发 CAS（4 抢 1） — 恰好 1 个成功、3 个冲突被拒
T4 · 实例启动 / 插件加载 — 就绪 http://127.0.0.1:3088/?token=***
T5 · dsh-graph 路由已注册 / 看板载荷可读 / Web UI 可达 — HTTP 303
（两次运行均在结束时自动清理隔离 DSH_HOME）
```

**Round B 的三点判读（逐项核对通过）**：

1. **产物传递纪律成立**：`Get-FileHash` 与实跑打印的指纹**双向一致** = `f39517c3…`/1,444,792 B，且包内实际版本 `0.20.2` ⇒ 跨机器传递的唯一渠道（tarball + sha256 对账）无缺口。
2. **运行依赖在真实安装上闭合**：T2 `[ OK ] 插件自带依赖已随安装落地 — yaml 已安装` ⇒ 发布包**自带声明**了运行时依赖
   `yaml`（全新隔离 profile 安装后即可解析）—— 这正是 Round A' 首轮手搓源码树时必须显式补 `yaml` 的**产品侧答案**（真实安装不受该问题影响）。
3. **唯一告警是设计而非缺陷**：`--tarball` 模式被测物是**发布包**（只有编译产物、无 `core/*.ts`）⇒ 台账层不对账；
   该维度由 **Round A' 在同一棵树上的 `--static-only .`** 覆盖（清单 67 项 / 命中 260 处 / 忽略 0 行）⇒ 两轮合并后台账维度无缺口。

**回填表 · H3（派发可用；三条路径各一次真派发）**

| 平台 | 执行日期 | `reviewer` child_id | `collector` child_id | `executor-minimal` child_id | 事实文件 | 判定 | 执行人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Windows · **v0.20.2**（隔离实例，端口 3093） | 2026-10-10 | `964dd21c…` | `218156f3…` | `391377c4…` | `%TEMP%\h3-dispatch-facts.json` | **PASS** | 负责人（miuzel） |

**逐字回传（H3；两条门禁消费后的判定输出 + 事实文件三行实体）**：

```text
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=PASS H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
T1 · H · H3 派发可用（隔离实例真派发 reviewer + collector + executor-minimal 各一次） — reviewer=child_id✓ collector=child_id✓ executor-minimal=child_id✓；事实来源=C:\Users\mingxuan\AppData\Local\Temp\h3-dispatch-facts.json
win-smoke（--static-only . --h3-dispatch-json <facts>）: 结果=PASS 通过9/失败0/告警0
platform-smoke（--static-only . --h3-dispatch-json <facts>）: 逐项=P1=WARN P2=PASS P3=PASS P4=PASS P5=WARN P6=PASS M4=PASS H=H1:PASS H2:PASS H3:PASS H4:PASS H5:PASS H6:PASS → 结果=PASS 通过13/失败0/告警2 转发exit=0

facts.json: attempted=true  collected_at=2026-10-10T16:16:56.738Z  base=http://127.0.0.1:3093  workspace=%TEMP%\dsh-h3-v0202\ws
  collector        / standard → 218156f3-da0d-452d-9c3e-c783d7ec4387  (goal=g-003, card=card-932963c4, errors=[])
  executor-minimal / minimal  → 391377c4-b190-4424-98e3-df44f2703b26  (goal=g-004, att-001, baseline_commit=59ce20bd…, errors=[])
  reviewer         / standard → 964dd21c-244a-441a-9d1a-1d3c0e949030  (goal=g-004, att-001, review_id=rev-att-001-01, candidate_commit=59ce20bd…, errors=[])

磁盘侧独立佐证（隔离实例自己的看板，非采集器自述）：
  …\ws\.dsh-graph\goals\g-003\cards\card-932963c4.md
  …\ws\.dsh-graph\goals\g-004\attempts\att-001\attempt.md
  …\ws\.dsh-graph\goals\g-004\reviews\rev-att-001-01.md
```

**H3 的四点判读（含两条防误读）**：

1. **派发真的发生了**：三条路径各得**非空 UUID**、`errors` 全空、`child_error=null`；且三份实体文件在**隔离实例自己的磁盘**上独立存在
   （与 Linux 轮同一取证口径：不接受采集器自述，必须落到实例看板文件上）。
2. **⚠️ 控制台中文乱码 ≠ 产品缺陷**：回传的 `raw.steps` 里中文标题显示为乱码（如 `H3 鎺㈤拡 …`），成因是
   **Windows PowerShell `Get-Content` 默认按 ANSI/GBK 解码 UTF-8 文件**（取证显示层）。同一实例上 **H5（CRLF/LF 与编码往返）探针 PASS**、
   判据也不依赖控制台中文显示 ⇒ 两者不矛盾。回传/复核时用 `Get-Content -Encoding utf8`。
3. **⚠️ `independent_ok=false` / `independent_missing=true` 属本口径内的预期**：H3 只回答「**派发是否起得来**」（非空 `child_id` + 无失败签名），
   **不**回答「评审是否完成了独立验证」；后者由 g-436 的留痕规范另行承载。不得据此读作 H3 不完整，也不得读作独立验证已通过。
4. **隔离判定字段形态正确**：`worktree=false / isolated=false / worktree_reason=type_default`（task 类型默认快速通道）与 g-406 语义一致 —— 顺带证明该判定字段在 win32 上形态正确。
   另注：**H3 的 PASS 不替代 T1–T5**（§「为什么需要这两项」已写明），本版两者都在场。

**H3 判定口径（与两道执行件同源，不是本小节的自由解释）**：事实文件形状
`{ "attempted": true, "roles": [ { "role": …, "mode": …, "childId": …, "errors": [] } ] }`；
**PASS** 要求三条路径**均有非空 `childId`** 且 `errors` 未命中失败签名
（`tools.restrict() … names unknown` / 子代理启动失败 / 兼容层缺接口）；**未回传事实**时 H3 必须逐字打印
`SKIP(需真机/实例)`（这是「不冒充通过」的正确形态，**不是失败**）。

**Linux 侧已实证（H3 事实通道跑通；**只对 Linux 具平台效力**，不得当作 Windows 结论）**：
隔离实例 `bash scripts/dsh-test-web.sh 0.2.1-alpha.2 --port 3092 --host-dir <worktree>/dist`（插件 `link:` 指向候选
`dist`）→ GUI 内 `graph_claim_supervisor` 接管 → `node tmp/uat-v0202/h3-collect-facts.mjs --base http://127.0.0.1:3092
--workspace <隔离 workspace> --out <facts.json>`（走产品 REST 端点 `start-collection` / `start-execution`（`mode=minimal`）
/ `start-review`）⇒ **两轮独立采集**各得三条真 `child_id`（`collector` `0130c587…` / `b82a58be…`、
`executor-minimal` `aaa63717…` / `2985c648…`、`reviewer` `69057991…` / `bb76ee09…`），且同一 `child_id` 在隔离实例
自己的 `cards/*.md` / `attempts/att-001/attempt.md` / `reviews/rev-att-001-01.md` 里**独立核对命中** ⇒ 派发确实发生；
两道门禁消费后 `win-smoke` = 通过 9/失败 0/告警 0、`platform-smoke` = 通过 15/失败 0/告警 0（`H3=PASS`）。
逐字证据（实例启动、link 目标、两次 child_id、门禁输出、磁盘核对）见 `tmp/uat-v0202/h3-linux-evidence.md`。

> ✅ **本小节两项（Round B / H3）均已回填**（2026-10-10，负责人真机实测；agent 未预填 PASS/FAIL、未把 Linux 结论抄成 Windows 结论）。
> **Round B = PASS**（`15/0/1` × 两个宿主代际：配方锁定的 `0.2.1-alpha.2` + 附测 `0.2.0-rc.2`）；
> **H3 = PASS**（三条路径真派发、非空 `child_id`、磁盘实体独立佐证）。Round A' 的回填位是上一小节 **§7.10**（同样已回填）。
> ⇒ 本版**可**声称的 Windows 结论（三个维度都到场）：**安装 / 启动 / REST（T1–T5）**、**静态 harness 组合矩阵 H1–H6**、**真派发可用（H3）**。
> ⇒ 本版**不可**声称的：原生 macOS 的任何结论（本版未验证）、以及 win32 上 P1/P5 两个恒定 WARN 所指的跨 FS 行为（未实测）。
> 🔴 红线作为**流程纪律**保留：任何未回传项一律 `SKIP/待回填`，不得由 agent 预填结论、不得跨平台搬运结论（发布红线 1）。

### 7.12 v0.21.0 完整 tarball 门禁真机结论（**已回填：2026-10-12 · PASS 22/0/0**）

| 平台 | 执行日期 | 平台/架构 | Node | 宿主 DSH | 被测产物 | T1–T5 | T3 步数 | H1–H6 | 结论 | 执行人 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Windows · **v0.21.0**（完整 tarball 门禁） | 2026-10-12 | win32/x64 | v24.21.0 | `0.2.0-rc.2` | `dsh-graph-0.21.0.tgz`（**实测对账一致**，1,499,147 B，sha256 `d92838d31eec60b89bbde40c44fc2ad0a1ea9be815d389d792ab9487f3cb3175`） | **22/0/0** | **32/32** | H1=PASS H2=PASS **H3=SKIP** H4=PASS H5=PASS H6=PASS | **PASS** | 主管（agent，经 WSL interop 调 Windows 原生 node） |

**执行方式（本版特有，须留痕）**：本机 Windows 侧**未独立安装 Node**，故经 WSL2 interop 调用
**DSH 桌面自带运行时**中的 Windows 原生 node：
`/mnt/c/Users/mingxuan/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe`
（`process.platform` 自报 **`win32`**/x64，`runtime.json` 记 `node 24.21.0` / `platform win32`）
⇒ 为**真·Windows 原生进程**，非 WSL Node。

⚠️ **路径传递坑（复现须知）**：直接把 WSL 形态路径（`/home/...`）交给 `--tarball` 时，执行件会将其转成
`\\wsl.localhost\<distro>\...` UNC 形态，而 **pnpm 解析不了该形态**（T2 报 `does not exist`、
`pnpm add "\\wsl.localhost\archlinux\..."` 失败）——**这是路径传递问题，非产品缺陷**。
解法：先用 Windows 原生 node 把 tarball 读进来、写到 Windows 侧 `%TEMP%`（中转件
`tmp/win-gate-stage.mjs`，纯 Node 无依赖），再把 **Windows 原生路径**交给 `--tarball`；
中转前后 **sha256 逐字节一致**（已对账）。

**逐字回传（可复制回传行）**：

```text
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.21.0.tgz (实际版本 0.21.0)
产物指纹=sha256:d92838d31eec60b89bbde40c44fc2ad0a1ea9be815d389d792ab9487f3cb3175  1499147 B
结果=PASS 通过22/失败0/告警0
覆盖=台账=67项/260处命中（忽略0行，未登记即判红）  T3生命周期=32步（g-427 形态 8 步，每步盘面断言）  派发可用=零硬编码 shell 名（接线齐备）  H组合=5/6 通过，1 项显式跳过（需真机/实例）
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
```

**本版实测覆盖到的关键层**（含历史上漏检过的 g-427 面）：

- **T1 台账层**：清单 **67 项 / 命中 260 处 / 扫 16 文件 / 忽略 0 行**（未登记即判红）；派发可用层零硬编码 shell 名。
- **T1 H 系列**：`win32→pwsh`、`linux/darwin→bash` 逐平台一致（组合来源 92 个声明文件）；H4 分隔符拒绝语义 + 卷大小写注入；H5 目标正文逐字节 + CRLF/UTF-8 往返；H6 命令拼接与引号（含 `cmd.exe` 元字符集合与 argv 逐字节回传）。
- **T3 核心运行时（本版重点）**：**32 步清单式看板文件系统生命周期全通过**（建/移/归档/取消归档/暂缓/删除 + 卡片/附件/attempts + 锁与陈旧回收；**每步核对磁盘最终状态**）；失败路径「预置非空目标 ⇒ 明确业务错误、**无平台错误码泄漏**、`tx.persist_failed` 恰好 +1、重试收敛」；盘面总览「目标副本数唯一、**无残留空目标目录**（g-427 典型症状）、无锁/临时产物」；**跨进程并发 CAS 4 抢 1**「恰好 1 成功、3 冲突被拒」。
- **T4/T5**：Windows 上真实启动 `dsh web`、插件加载、`dsh-graph` 路由注册、看板载荷可读、Web UI 可达。

**未覆盖 / 显式跳过（不得据此声称已覆盖）**：

- **H3（隔离实例真派发 reviewer + collector + executor-minimal）** = `SKIP`（执行件显式标注「需真机/实例」、
  **不冒充通过**）。补齐方式：在 Windows 隔离实例上真派发三条路径后，以 `--h3-dispatch-json <facts>` 复用
  §7.11 同一事实文件契约再跑一次。**本版尚未补齐**。
- **H 组合矩阵 5/6**：6 项中 1 项即上述 H3，其余 5 项 PASS。
- 原生 **macOS** 的任何结论：本版未验证。
- **GUI 画面语义**：本门禁不含视觉判读（无图像通道）；v0.21.0 的界面目视证据由集成评审的渲染树/DOM 断言承担，
  其「画面语义未判读」已在 `reviews/rev-att-003-01.md` 如实登记。

> ✅ **agent 未预填 PASS/FAIL**：本节结论来自**实测输出逐字回传**（执行件自身判定 + 可复制回传行），
> 非 agent 推断；产物 sha256/字节数经**独立对账**（中转前后一致）。
> 🔴 红线仍作为流程纪律保留：**Linux/WSL2 全绿不能替代 Windows 真机结论**（发布红线 1），
> 而本版 Windows 结论**仅覆盖上表所列维度**，H3 与 macOS 仍为未验证项。

---

### 7.13 v0.23.0 Windows 原生真机报告（逐字回传，2026-11-02）

**执行环境**：
- 平台：`win32/x64`（原生 Windows 进程，经 WSL2↔Windows PowerShell 互操作驱动）
- Node.js：`v24.21.0`
- 宿主 DSH：`0.2.1-rc.5`
- 被测产物：`D:\workspace\play\dsh-graph-0.23.0.tgz`（发布包，**1,677,228 字节**，sha256 `139a8ed07979d8dd83df879bd58d96dbcb74f26200bc465ea6bd76603f1855e8`；与 `tmp/` 下指纹逐字一致）。

**逐字回传报告**：

```text
========================================================================
dsh-graph Windows 快速验收
========================================================================
平台：win32 x64    Node：v24.21.0    2026-11-02T07:16:55.572Z
隔离 DSH_HOME：C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1793604869427
隔离 profile：win-smoke    工作区：C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1793604869427\workspace

========================================================================
T2 全新隔离 profile 安装
========================================================================
dsh 版本：0.2.1-rc.5
[ OK ] T2 · 初始化 web 模板 profile — --dump-config 写好 profile 即退出
[info] T2 · 被测产物指纹 — dsh-graph-0.23.0.tgz  1677228 B  sha256=139a8ed07979d8dd83df879bd58d96dbcb74f26200bc465ea6bd76603f1855e8
[ OK ] T2 · 安装 tarball dsh-graph-0.23.0.tgz
[ OK ] T2 · 插件自带依赖已随安装落地 — yaml 已安装
[info] T2 · 已安装包定位 — C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1793604869427\profiles\win-smoke\node_modules\dsh-graph
已安装 dsh-graph 版本：0.23.0

========================================================================
T1 静态门禁（发布包不得具名导入 POSIX 专有常量）
========================================================================
[ OK ] T1 · 无 POSIX 专有常量的 ESM 具名导入 — 已扫描 17 个文件

========================================================================
T1 台账层（OS 调用点覆盖清单：未登记即判红）
========================================================================
[ OK ] T1 · OS 调用点覆盖清单（台账层） — 清单 67 项 / 命中 268 处 / 扫描 18 文件 / 忽略处数=0；每项均给出风险面与映射（ws:/pg:）或豁免理由，未登记项即判红

========================================================================
T1 派发可用层（harness 工具名平台无关性：硬编码 shell 名即判红）
========================================================================
[ OK ] T1 · 派发可用（工具名平台无关性） — 已安装包编译产物 core\ops.js（core/ops.js）：带引号的 "bash" 只出现在候选表与平台回落；槽位/候选/占位符/诊断/事件接线齐备

========================================================================
T1 harness 组合探针层（H1–H6：harness 组合 / OS 行为差异）
========================================================================
[ OK ] T1 · H · H1 shell 工具名解析（平台条件化组合声明 → 插件解析一致：win32→pwsh / POSIX→bash） — 组合声明：win32=pwsh linux=bash darwin=bash；插件解析（探针）逐平台一致；回落=win32:pwsh linux:bash darwin:bash；当前平台 win32=pwsh（来源 probe）；组合来源=100 个声明文件
[ OK ] T1 · H · H2 角色白名单求交（组合工具名台账驱动；reviewer / collector / executor-minimal 三路径） — 三路径（含 minimal）+ 注入 3 组；reviewer/standard@win32=pwsh reviewer/minimal@win32=pwsh collector/standard@win32=pwsh collector/minimal@win32=pwsh executor/minimal@win32=pwsh reviewer/standard@linux=bash reviewer/minimal@linux=bash collector/standard@linux=bash collector/minimal@linux=bash executor/minimal@linux=bash；负向对照已判红；组合工具名=8+graph_*53
[skip] T1 · H · H3 派发可用（隔离实例真派发 reviewer + collector + executor-minimal 各一次） — 跳过（需真机/实例）：未在隔离实例上真实派发 reviewer + collector + executor-minimal —— 不冒充通过
[ OK ] T1 · H · H4 路径分隔符与大小写语义（产品侧拒绝语义 + 卷语义注入下的引擎行为） — 分隔符：a\b.txt=拒绝 /abs.txt=拒绝 ../esc.txt=拒绝 a/b.txt=接受 ok.txt=接受；大小写注入：请求=a.txt；不敏感卷→A.txt(aliased=true)；敏感卷→null
[ OK ] T1 · H · H5 CRLF/LF 与编码往返（目标正文逐字节 + results 机器头注入折叠） — 正文：别名=无 逐字节=✓ utf8=✓；机器头：折叠=✓ 注入自成一行的痕迹=无 正文归一=✓
[ OK ] T1 · H · H6 命令拼接与引号（`--dsh` 单串解析 + cmd.exe 引号 + 真实 argv 传递自检） — --dsh 单串按空白/引号分组；cmd.exe 元字符集合 [\s"&^|<>]；argv 逐字节回传（含 cmd.exe 组合命令行）；argv 用例 1 条 / shell 组合 1 条
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
组合来源：100 个声明文件（C:\Users\mingxuan\AppData\Local\npm-cache\_npx\1e7f6d9597241db0\node_modules, C:\Users\mingxuan\AppData\Local\npm-cache\_npx\4f4f47d9854f3c73\node_modules, C:\Users\mingxuan\AppData\Local\npm-cache\_npx\61d1239fe6befc35\node_modules, C:\Users\mingxuan\AppData\Local\npm-cache\_npx\750cc96126099c02\node_modules, C:\Users\mingxuan\AppData\Local\npm-cache\_npx\7eff65a5cfe9d1d1\node_modules, C:\Users\mingxuan\AppData\Local\npm-cache\_npx\b5c6312874079fe8\node_modules, C:\Users\mingxuan\.dsh\profiles, C:\Users\mingxuan\.dsh\profiles\desktop\node_modules, C:\Users\mingxuan\.dsh\profiles\node_modules）

========================================================================
T3 核心运行时（完整看板文件系统生命周期 + 每步盘面断言 + 并发 CAS）
========================================================================
[ OK ] T3 · 建目标 / 判据 / 标签锁 / CAS / validate — goal=g-001，32 步全通过，validate 返回空
[ OK ] T3 · 看板文件系统生命周期（清单式 32 步） — 建/移/归档/取消归档/暂缓/删除 + 卡片/附件/attempts + 锁与陈旧回收；每步均核对磁盘最终状态（源已消失、目标完整、全板计数唯一）
[ OK ] T3 · 步骤清单自证（清单 ≡ 实跑） — 32 个步骤 id 与实跑集合完全一致
[ OK ] T3 · 失败路径：预置非空目标 ⇒ 明确业务错误 — 含目标路径与「已存在/非空」语义、无平台错误码、源与阻碍物完好、tx.persist_failed 恰好 +1（可诊断），且重试收敛
[ OK ] T3 · 盘面总览（双份/空目录/锁残留/事件计数） — 目标副本数唯一（2 个存活目标）、无残留空目标目录、无锁/临时产物、tx.persist_failed=1
[ OK ] T3 · 用户可见文案不泄漏平台错误码 — 已核 32 步文案，无 EPERM/ENOTEMPTY/EBUSY/EACCES
[ OK ] T3 · 跨进程并发 CAS（4 抢 1） — 恰好 1 个成功、3 个冲突被拒

========================================================================
T4/T5 实例启动与 REST 冒烟
========================================================================
[ OK ] T4 · 实例启动 / 插件加载 — 就绪：http://127.0.0.1:3088/?token=***
[ OK ] T5 · dsh-graph 路由已注册
[ OK ] T5 · 看板载荷可读
[ OK ] T5 · Web UI 可达 — HTTP 303

========================================================================
结论
========================================================================
通过 22 项，失败 0 项，告警 0 项。

总判定：PASS ✅

----- 可复制回传的报告 -----
dsh-graph Windows 冒烟 | 平台=win32/x64 node=v24.21.0
安装来源=dsh-graph-0.23.0.tgz (实际版本 0.23.0)
产物指纹=sha256:139a8ed07979d8dd83df879bd58d96dbcb74f26200bc465ea6bd76603f1855e8  1677228 B
结果=PASS 通过22/失败0/告警0
覆盖=台账=67项/268处命中（忽略0行，未登记即判红）  T3生命周期=32步（g-427 形态 8 步，每步盘面断言）  派发可用=零硬编码 shell 名（接线齐备）  H组合=5/6 通过，1 项显式跳过（需真机/实例）
harness 组合矩阵 | 平台=win32 | H1=PASS H2=PASS H3=SKIP(需真机/实例) H4=PASS H5=PASS H6=PASS | 清单=6 项（单一真源，win-smoke + platform-smoke 两件消费）
启动日志=C:\Users\mingxuan\AppData\Local\Temp\dsh-graph-win-smoke-1793604869427\_smoke\dsh-web.log
---------------------------
```

**分层事实与判定总结**：
- **T2 安装与依赖落地**：宿主 `0.2.1-rc.5`，依赖 `yaml` 正常安装，无权限阻断。
- **T1 静态/台账/派发/组合**：扫描 18 文件 268 处 OS 调用点未登记 0、忽略 0；零硬编码 shell 名；H1/H2/H4/H5/H6 全 PASS。
- **T3 完整看板 FS 生命周期**：32/32 步盘面断言全过，CAS 并发 4 抢 1 正常，无 EPERM 或锁残留。
- **T4/T5 实例启动与鉴权**：T5 成功以 launch token 交换 Cookie 鉴权访问，路由与看板载荷均正常 200 响应。
- **总评**：**通过 22 / 失败 0 / 告警 0，总判定 PASS**。发布红线 1 在 Windows 原生实机闭环成立。

---

### 7.14 v1.0.0（2026-11-21，三平台收口回填）

- **Linux / WSL2**：✅ **已实测通过**（commit `c4c62aa`）：全量自证门禁 `3332/3332 fail=0 skipped=0`；`node scripts/win-smoke-test.mjs --static-only .` 通过 8/8（台账 86 项 / 296 处命中未登记 0、忽略 0，H1/H2/H4/H5/H6 PASS）；DSH `0.2.2-rc.5` 浏览器端到端实机验证与 Claude Code 零配置 stdio MCP 实机验证通过。
- **原生 macOS**：✅ **已实测通过**（2026-11-21，负责人原生 macOS 真机实测）：`dsh-graph-1.0.0.tgz` 实机安装通过；`node ./win-smoke-test.mjs --tarball ./dsh-graph-1.0.0.tgz`（T1–T5）与 `node ./scripts/platform-smoke-test.mjs --skip-build --tarball ./dsh-graph-1.0.0.tgz`（P1–P3 + T1–T5）均 PASS。**未覆盖边界**：本次 macOS 走 `--skip-build` 未执行依赖源码构建的 P4–P6 与 H3 派发，如实留痕。
- **原生 Windows**：⚠️ **DSH Desktop 实机安装通过，T1–T5 脚本待补跑**（2026-11-21，负责人原生 Windows DSH Desktop 实机安装并基础体验通过，暂未发现严重 bug）；本版尚未在原生 Windows 执行 `win-smoke-test.mjs --tarball` 完整命令行脚本（本机 WSL2 调 `pwsh.exe` 撞 `UtilAcceptVsock:273 accept4 failed 110` 无法代跑；跨平台 T1 静态/台账 86 项 296 处已在 Linux 侧全绿；最近一次原生 Windows 完整 T1–T5 历史记录见 §7.13）。

---

### 7.15 v1.3.0（2026-12-15，承自 g-675 发布清单 → g-685 归位）

> g-685 前，这一份结论同时写在根 `README.md` 与 `dsh-graph-host/README.md` 的平台状态表里；
> 两份副本随版本漂移（`g-684` 事故：v1.3.1 的 README 表里挂着 v1.3.0 的 Windows 记录）。
> 自 g-685 起**平台状态只记在本页**，README 只留指向本页的链接。原始报告：[windows-gate-v1.3.0.md](windows-gate-v1.3.0.md)。

- **原生 Windows**：✅ **已实测通过**（原生 `win32/x64`，Node `v24.21.0`，2026-12-16 负责人复跑最终包）：T1–T5 通过 **21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**（g-427 形态 8 步、每步盘面断言），harness 组合 **5/6**（H3 显式跳过：需真机/实例）。被测产物 `dsh-graph-1.3.0.tgz` sha256 `18ef92538044a76e498424310003748a47c45677131cac97e8cda2826189b53f`（2347678 B / 99 文件，与 `out/SHA256SUMS.txt` 一致）。唯一告警为 tarball 模式的 **T1 台账层未对账**（包内只有编译产物、无 `core/*.ts`，属设计而非缺陷），已由仓库根 `win-smoke-test.mjs --static-only .` 补跑 **8/0/0**（台账 93 项 / 307 处）闭环。发布清单侧的同一结论见 `docs/release-checklist-v1.3.0.md` §4「自动化与实机门禁结论」。
- **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 §7.14）。
- **Linux / WSL2**：本版平台门禁未单独重跑；构建/打包/类型检查与全集门禁数字见 `docs/release-checklist-v1.3.0.md`（本页只记平台门禁口径，不重复登记发布清单数字）。

### 7.17 v1.6.0（2026-12-21，正式发布准备）

- **原生 Windows**：✅ **已实测通过**（最终发布包 `dsh-graph-1.6.0.tgz`，sha256 `b6a44e71e94dd28eaae7e2bc1a03f308e033f1d15dbaffd3fd9bf735b1493317`，2606720 B，120 文件；2026-12-21 负责人真机回传，原生 `win32/x64`，Node `v24.21.0`）：T1–T5 通过 **21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**，harness 组合 **5/6**（H3 显式跳过：需真机/实例）。唯一 T1 台账层告警由仓库根 `win-smoke-test.mjs --static-only .` 补跑 **8/0/0**（台账 95 项 / 315 处，忽略 0 行）闭环。预发布包 `1.6.0-alpha.5` 先验实测同结果（sha256 `4fe72317…`），最终包已独立复跑通过；详见 [windows-gate-v1.6.0.md](windows-gate-v1.6.0.md)。
- **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 §7.14）。
- **Linux / WSL2**：✅ 已实测（v1.6.0-test，worktree `.worktrees/v1.6.0-test`，HEAD `e9c5929` + 本回填提交）：构建、类型检查、打包与无参全集门禁通过；发布清单数字见 `docs/release-checklist-v1.6.0.md`（本页只记平台门禁口径，不重复登记发布清单数字）。

### 7.18 v1.7.0（2026-12-23，正式发布准备）

- **原生 Windows**：✅ **已实测通过**（最终发布包 `dsh-graph-1.7.0.tgz` 已实测通过，sha256 `65d27bca4cb3396a87baa26e4306b580d907ea51848b50821b39a390a1026dcf`，2617779 B，120 文件；2026-12-23 负责人真机回传（含 g-735 返工修复 `252ac45`），原生 `win32/x64`，Node `v24.21.0`）：T1–T5 通过 **21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**，harness 组合 **5/6**（H3 显式跳过：需真机/实例）。唯一 T1 台账层告警由仓库根 `win-smoke-test.mjs --static-only .` 补跑 **8/0/0**（台账 95 项 / 315 处，忽略 0 行）闭环；详见 [windows-gate-v1.7.0.md](windows-gate-v1.7.0.md)。
- **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 §7.14）。
- **Linux / WSL2**：✅ 已实测（v1.7.0-rel，worktree `.worktrees/v1.7.0-rel`，代码候选提交 `a9137be`）：构建、类型检查、打包与无参全集门禁通过；发布清单数字见 `docs/release-checklist-v1.7.0.md`。

### 7.19 v1.8.0（2026-12-26，正式发布准备）

- **原生 Windows**：✅ **已实测通过**（最终发布包 `dsh-graph-1.8.0.tgz`，sha256 `c23f79ffd5912487e5ac11cd7b832d25e9fac6e98d032ce17aff9540e864a921`，2691052 B，128 文件；2026-12-26 主管真机回传，原生 `win32/x64`，Node `v24.21.0`；DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两个隔离 profile 内精确 `allow-version`，未改全局 profile）：**PASS 通过 21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**，harness 组合 **5/6**（H3 显式跳过），T4/T5 通过。唯一 T1 台账层告警由仓库根 `win-smoke-test.mjs --static-only .` 补跑 **8/0/0**（台账 98 项 / 329 处，忽略 0 行）闭环；详见 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md)。
- **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 §7.14）。
- **Linux / WSL2**：✅ 已实测（v1.8.0 候选树 `.worktrees/g-761-att-01`，代码候选提交 `e6ad87b`）：构建、类型检查、打包与无参全集门禁通过；发布清单数字见 `docs/release-checklist-v1.8.0.md`。

### 7.20 v1.8.1（2026-12-26，安装兼容补丁）

- **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/g-762-att-01`，代码候选提交 `292e568`）：构建、打包与无参全集门禁通过（`node scripts/run-tests.mjs`：`tests=4508 pass=4508 fail=0 skipped=0 cancelled=0 todo=0 exit=0`）；隔离 DSH `0.3.0-rc.4` 与 `0.3.0-rc.5` 执行 `plugin add out/dsh-graph-1.8.1.tgz` 成功、安装后版本为 `1.8.1`，无需 `allow-version`；`dsh-graph@1.8.1` 线上包解包后与本地 tarball 128 个文件 `diff -rq` 一致。
- **原生 Windows**：⚠️ **本版未重跑 T1–T5**（本版只调整宿主兼容声明与版本号；v1.8.0 原生 Windows 证据见 [windows-gate-v1.8.0.md](windows-gate-v1.8.0.md)）。本版不宣称 Windows 已验证。
- **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 §7.14）。

### 7.21 v1.8.2（2026-12-28，正式发布准备）

- **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/g-764-att-01`，代码候选提交 `01d35e9`）：构建、类型检查、打包与无参全集门禁通过（`node scripts/run-tests.mjs`：`tests=4551 pass=4551 fail=0 skipped=0 cancelled=0 todo=0 exit=0`）；构建 / 打包连续两次得到同一组 tarball sha256。逐包判定与产物 sha256 见 `docs/release-checklist-v1.8.2.md`（本页不重复登记发布清单数字）。
- **原生 Windows**：✅ **已实测通过**（最终发布候选 `dsh-graph-1.8.2.tgz`，sha256 `72ddd1bc46ba9a319796d25e80e7aff2ce1bdbcfa8dedd12d47cb3448bfe3bf0`，2735285 B，142 文件；原生 `win32/x64`，Node `v24.21.0`）：DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两轮均 **PASS 通过 21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**，harness 组合 **5/6**（H3 显式 SKIP）；唯一 T1 台账层告警由候选树 `--static-only .` 补跑 **8/0/0**（台账 120 项 / 371 处）闭环；详见 [windows-gate-v1.8.2.md](windows-gate-v1.8.2.md)。
- **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 §7.14）。

### 7.22 v1.8.3（2026-12-29，正式发布准备）

- **Linux / WSL2**：✅ 已实测（候选树 `.worktrees/g-769-att-01`，基线 `6edb4fa`）：构建、类型检查、打包与无参全集门禁通过（`node scripts/run-tests.mjs`：`tests=4562 pass=4562 fail=0 skipped=0 cancelled=0 todo=0 exit=0`）；独立副本重建 / 打包得到同一组 tarball sha256。逐包判定与产物 sha256 见 `docs/release-checklist-v1.8.3.md`（本页不重复登记发布清单数字）。
- **原生 Windows**：✅ **已实测通过**（最终发布候选 `dsh-graph-1.8.3.tgz`，sha256 `1ca72b3bd783f7639b9d120ef1a52e8651d638187d0c876155e8c1e02915d808`，2737165 B，142 文件；原生 `win32/x64`，Node `v24.21.0`）：DSH `0.3.0-rc.4` 与 `0.4.0-alpha.1` 两轮均 **PASS 通过 21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**，harness 组合 **5/6**（H3 显式 SKIP）；唯一 T1 台账层告警由候选树 `--static-only .` 补跑 **8/0/0**（台账 120 项 / 371 处）闭环；详见 [windows-gate-v1.8.3.md](windows-gate-v1.8.3.md)。
- **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 §7.14）。

### 7.16 v1.3.1（2026-12-16，承自 g-684 / g-687 发布清单 → g-685 归位）

> 归位理由同 §7.15。原始报告：[windows-gate-v1.3.1.md](windows-gate-v1.3.1.md)。

- **原生 Windows**：✅ **已实测通过**（原生 `win32/x64`，Node `v24.21.0`）：T1–T5 通过 **21 / 失败 0 / 告警 1**，T3 生命周期 **32 步**，harness 组合 **5/6**（H3 显式跳过：需真机/实例）。被测产物 `dsh-graph-1.3.1.tgz` sha256 `6a161675d50a3ca2a44a99421cec2765b41eba58fbf1bb83d7f04c97c6fdc466`（2344124 B / 99 文件，与 `out/SHA256SUMS.txt` 一致）。唯一告警同为 tarball 模式 T1 台账层，已由仓库根 `--static-only .` 补跑 **8/0/0**（台账 93 项 / 307 处）闭环。
- **原生 macOS**：⚠️ **本版未验证**：v1.3.1 尚未在原生 macOS 跑 `win-smoke-test.mjs` / `platform-smoke-test.mjs`（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 §7.14）。
- **Linux / WSL2**：✅ 已实测（v1.3.1 候选树，worktree `.worktrees/g-684-att-03`）：构建、类型检查、打包三步与受影响套件全绿；**无参全集门禁的退出码与计数逐条登记在 `docs/release-checklist-v1.3.1.md`**，本页不复制。


---

## 8. 取消项及其理由（g-362 范围收窄，必须留痕）

| 项 | 原设想 | 取消理由（负责人裁决） | 处置 |
| --- | --- | --- | --- |
| **L1**（原 Linux 专检第 1 项） | 用 `BUILD_FORCE_TWO_RENAME=1` 强制 `build.sh` 的**退化发布路径**（无 `mv --exchange` 时两次 rename + 告警），在 Linux 上复刻 macOS 分支 | 该分支**已由 macOS 门禁的 M4 覆盖**（指针：`build.sh` 的 `mv --exchange --help` 能力探测 + 两次 rename 回退已被 M4 判为「已覆盖」，且真实 macOS 构建走的正是这条路径）⇒ 在 Linux 上人为强制是重复覆盖 <br>⚠️ **2026-10-06 真机证伪（g-434）**：M4 是**静态**审计，它判该分支「已覆盖」的同一时刻，`scripts/build.sh` 在真实 macOS 构建上因「多字节变量名吞并」**必然失败**（§7.4）⇒「真实 macOS 构建走的正是这条路径」**不构成**覆盖证据；该回退路径的机器覆盖现由 `core/tests/g359-two-rename-fallback.test.ts`（`BUILD_FORCE_TWO_RENAME=1`，真跑 `build.sh`）承担。教训：**发布脚本的跨平台可移植性不能只靠静态审计** | L1 的**代码与测试用例一并删除**（不在新件、不在新测试里） |
| **L5**（原 Linux 专检第 5 项） | 全仓库 GNU-only 假设审计（`readlink -f` / `stat -c` / `sha256sum` / `flock` / `cp --reflink` / `realpath -m` / `sort -V` / `xargs -r` / `find -printf` …） | 与 **M4** 是同一件事的两个实现（M4 自 g-359 起就在守这条），保留两份必然漂移 ⇒ 合并期只留 M4 | L5 **不实现**；M4 作为平台无关检查在新件里保持存活并导出（见 §3.2） |
| **`scripts/linux-smoke-test.mjs`** | 另开一个 Linux 专属执行件 | 「一份实现」是本次裁决：跨平台差异只体现在判定口径，不另开文件 | 不创建；若曾创建则删除（已删） |
| **`scripts/macos-smoke-test.mjs`（原实现）** | 继续维护 macOS 专属实现 | 同上；但**既有测试零削减**是硬约束 ⇒ 不能真删 | 降为**转发 shim**（打印取代提示 + 原样转发），原实现**归档**到 `scripts/archived/macos-smoke-test.mjs`（内容一字未改），既有用例只改 import 来源 |

---

## 9. 相关文件

- 执行件：[`scripts/platform-smoke-test.mjs`](../scripts/platform-smoke-test.mjs)（唯一实现）
- 旧路径（shim）：[`scripts/macos-smoke-test.mjs`](../scripts/macos-smoke-test.mjs) → 转发新件
- 归档：[`scripts/archived/macos-smoke-test.mjs`](../scripts/archived/macos-smoke-test.mjs)（M1–M4 原实现）+ [`scripts/archived/README.md`](../scripts/archived/README.md)
- 历史手册：[`docs/macos-gate.md`](macos-gate.md)（v0.16.0，已被本页取代）
- 转发的既有门禁：[`scripts/win-smoke-test.mjs`](../scripts/win-smoke-test.mjs)（T1–T5；Windows 真机门禁执行件；
  g-428 起另含 **T1 台账层**（`OS_SITE_ROWS` / `OS_SITE_REGISTRY` / `auditOsSiteLedger`）、**32 步清单式 T3 生命周期**、
  负向对照 `--mutation-check`）
- H 系列（g-475）守卫：[`core/tests/g475-harness-combo-probes.test.ts`](../core/tests/g475-harness-combo-probes.test.ts)（清单穷尽 + 两件消费防漂移 + H1–H6 判定力正反例 + H2 负向对照必红 + H3 未派发必 `SKIP` + 既有导出点零削减）
- 测试守卫：[`core/tests/g362-platform-gate.test.ts`](../core/tests/g362-platform-gate.test.ts)（本次新增）、[`core/tests/g359-macos-gate.test.ts`](../core/tests/g359-macos-gate.test.ts)（用例零削减，仅改 import）、[`core/tests/g428-win-os-ledger.test.ts`](../core/tests/g428-win-os-ledger.test.ts)（g-428：台账与实现同步、未登记即判红、步骤清单≡实跑、判定力正反例、`--mutation-check` 必红实拍）、[`core/tests/g477-case-alias-injection-and-win-discovery.test.ts`](../core/tests/g477-case-alias-injection-and-win-discovery.test.ts)（g-477：注入三态穷尽决策表 + 回退必红负向对照 + 结构守卫 + 附件链路旁证 + 组合声明发现夹具/WARN 文案）
- P1 的下游影响面：[`docs/case-alias-naming.md`](case-alias-naming.md)（g-364：真实命名入口在大小写不敏感卷上的保护现状、注入复现方式与平台实测状态）
