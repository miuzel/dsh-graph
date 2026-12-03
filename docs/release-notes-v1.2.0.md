# dsh-graph / goal-graph v1.2.0 发布记录

## v1.2.0 — 2026-12-03

在 v1.1.0 之上补齐「干完的活怎么被看见、跑歪了怎么被叫醒、新项目怎么不踩坑」这三件事。

### 核心亮点

- **完成证明：截图终于能点开看了**：目标详情新增「完成证明」小节，用固定机读表格登记证据，正文一律写 `@att/<name>` 引用，图片、日志、产物直接可点可预览。此前 414 个目标里 9 张 UI 截图**零张**被真正引用——它们只以裸文件名写在纯文本评论区，既不可点也搜不到。证明条目**不计入**判据判定，也不新增任何必填校验：它是给人看的，不是给门禁加戏的。
- **关照能力升级，但永不自动动手**：关照巡检会逐项报告宿主到底支持哪些能力（空闲探测 / 子代理探测 / 进度读取 / 唤醒派发 / 中断 / 续轮），给出可用、缺失或未验证，不再用「看起来支持」糊弄。底线写死：`interrupt`、`resume`、`abandon_and_restart` 属 `CARE_NEVER_AUTOMATIC_ACTIONS`，只能由人触发，自动介入默认关闭。关照小弹窗里可直接开关关照、改为跟随全局、调整时长阈值。
- **新项目自动补忽略规则**：`graph_init` 与归一化入口自动把 `.worktrees/` 和 `tmp/` 写进仓库根 `.gitignore`。判定用三态（已忽略 / 未忽略 / 无法确认），git 缺失、超时或探测失败时**一律不写盘**并如实报告缺口，绝不凭猜测改用户的文件。
- **小改动不再逼子代理跑全量**：新增配置键 `minor_batch_verification`（**默认开启**，只有显式 `false` 才关）。子代理做零行为逻辑的小改动时，派发提示词不再要求它自行跑 full 或全集，改由主管按批次统一验证。判定权仍在主管——引擎不判断改动大小，也不新增强制门禁。
- **主管不再被 timeline 分心**：新增配置键 `supervisor.timeline`（默认 `true`）。显式设为 `false` 时主管提示词不再注入 timeline 分工段并明确禁止调用 `timeline_*`；子代理始终禁止，不受此键影响。该键只控制提示词，不接管 DSH timeline-experimental、不改工具注册。

### 安装 / 升级

- **DSH 插件（DSH Web / Desktop）**：
  ```sh
  dsh plugin --profile <profile-name> add dsh-graph
  ```
  推荐经 DSH 官方插件安装器安装（已验证路径）。已知限制：宿主携带**预发布** cordis（如 `4.2.0-alpha.2`）时，直接 `npm install` 本插件可能报 `ERESOLVE`（npm 严格 peer 解析不把预发布版匹配进 caret 范围）——请改用官方安装器，勿以 `--legacy-peer-deps` 作为常规用法。
- **跨宿主 CLI + Claude Code / Codex / OpenCode 插件**：
  ```sh
  npm install -g goal-graph-cli
  ```
  各包完整安装指南见 `docs/packages/<package-name>/INSTALL.md` 与 `plugins/<host>/INSTALL.md`。

**本版升级是否需要手工动作**：不需要。两个新配置键都有安全默认值（`supervisor.timeline` 默认 `true`、
`minor_batch_verification` 默认开启），不配置即保持既有行为。

**注意：本版 `goal-graph-mcp` 没有新版本**——它的内容与 v1.1.0 逐字节相同，按多包按需发布口径留在 `1.1.0`。
`npm view goal-graph-mcp version` 返回 `1.1.0` 是**预期行为，不是漏发**。详见发布清单 §6。

### 验证与产物

- **平台真机门禁**：
  - **Linux / WSL2**：✅ 已实测。构建、类型检查、版本一致性等守卫全绿；全集 `tests 3494 / pass 3488 / fail 6`，6 条均为 g-647 已裁定的结构性红线（`_clean-sandbox` 要求祖先链无看板，而工作树根必然有本项目看板），**负责人已确认按现状放行**；排除这 6 例所在的 4 个文件后 **3422/3422 全绿**。详见 [release-checklist-v1.2.0.md](release-checklist-v1.2.0.md) §4–§5。
  - **原生 Windows**：✅ **已实测通过（2026-12-03）**：Node `v24.21.0` 下 `win-smoke-test.mjs` T1–T5 **PASS 21/0/1**；T3 生命周期 32 步。台账告警已由仓库根 `--static-only .` 补跑 **PASS 8/0/0（台账 86 项 / 296 处 / 忽略 0）** 闭环；H3 真实派发按门禁口径显式跳过，不计作通过。详见 [Windows 门禁记录](windows-gate-v1.2.0.md)。
  - **原生 macOS**：⚠️ **本版未验证**（上一次 macOS 实测记录为 v1.0.0，2026-11-21，见 [platform-gate §7.14](platform-gate.md)）。
- **发布产物**：本版发布 **4 个包**，`goal-graph-mcp` 按多包按需发布口径**跳过**（留在 `1.1.0`）。release 附件即下列 4 个 tarball + `SHA256SUMS.txt`：

  | 包 | 大小 (B) | sha256 |
  | --- | --- | --- |
  | `dsh-graph-1.2.0.tgz` | 2257130 | `49a11a718870f1fcf50e094ac77df43eeea4acc3c781f90eb2145802d51a773d` |
  | `goal-graph-cli-1.2.0.tgz` | 551334 | `900980be65967ce873388f0c69c05d0e9b03c82140cba3ce7c1009e89a8c2d19` |
  | `goal-graph-service-1.2.0.tgz` | 495903 | `02666383c945e1ee1c2bc098c54a1e67ec5b8c099b58056152c31b05f300bdf2` |
  | `goal-graph-skills-1.2.0.tgz` | 92770 | `53d6fd17324c307ab1e68a1b3cb557f712e52d851f7f21d277668aaa15764374` |

  逐包判定依据见 [release-checklist-v1.2.0.md](release-checklist-v1.2.0.md) §6。本次采用**直发 tarball**
  （`npm publish <绝对路径>`），按手册 §4.1 的 v0.20.0 实证，registry 不重打 ⇒ 注册表侧可做**字节级**
  （sha1 + sha512）对账；registry 侧对账结论见下方「发布后核对」。

#### 发布后核对：registry 字节级对账（2026-12-03 实测）

直发 tarball 时 registry **不重打**，四个包的 `dist.shasum`（sha1）与 `dist.integrity`（sha512）
与本地终版包**逐字一致**：

| 包 | registry sha1 | 与本地一致 |
| --- | --- | --- |
| `dsh-graph@1.2.0` | `ddb3da62ffad849c7e173404f4d018b63f6c0c2d` | ✅ |
| `goal-graph-cli@1.2.0` | `0f758b59055032e60d822c9e07232e474ed72771` | ✅ |
| `goal-graph-service@1.2.0` | `1bffbc99c02e803a53721b46a2fb8f3d036f601f` | ✅ |
| `goal-graph-skills@1.2.0` | `fa9c26a389b4dc4ae84a36001e084fed11c5649a` | ✅ |

sha512（`integrity`）同样逐字一致。⇒ **被测产物 == 发布产物 == release 附件**是同一份字节。

`goal-graph-mcp` 线上仍为 `1.1.0`（本版按 §4.0 判定跳过，内容与 v1.1.0 逐字节相同）。
- **发布记录**：指向 [docs/release-checklist-v1.2.0.md](release-checklist-v1.2.0.md)。
- **可复现性**：`bash scripts/build.sh` → `node scripts/pack-packages.mjs --tarballs`；
  `--check` 已校验五包版本统一 `1.2.0`；发布源树为 `v1.2.0` tag 所指提交（`c3865fe`）。
  独立构建路径核对：集成分支 `.worktrees/v1.2.0-test` 与 `main` 主工作树**各自独立构建并打包**，
  五个包的 sha256 逐字一致 ⇒ 本地侧字节可复现。

### 本版在收敛门禁时修掉的真实回归（透明记录）

全集门禁从 14 条红收敛到 6 条，其中 8 条是**本版引入的真实回归**，全部在发布前修复：

- `g-374` ×4：`PROOF_COLLAPSE_LINES is not defined`——`proof-view` 在客户端拼装顺序里排在引用方之后，
  而该常量是 `const`（无提升），**安装后会真实崩溃**。已把模块前移并用守卫钉住。
- `g-352`：签名 fixture 与源码不同步（正文逐字节未变，仅 source hash 更新）。
- `g-359`：dist 文件数常量 117 → 120（新增 3 个产物文件）。
- `g-362` / `g-428`：DSH 0.2.3-alpha.3 新增的 4 个工具插件未登记进台账，已逐项核实后登记。

逐项根因与修复见 [release-checklist-v1.2.0.md](release-checklist-v1.2.0.md) §4.1。
