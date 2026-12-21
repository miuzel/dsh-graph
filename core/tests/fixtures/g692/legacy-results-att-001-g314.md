<!-- dsh-graph:results:begin -->
generated_at: 2026-11-15T16:42:19.623+08:00
goal: g-314
attempt: att-001
child_id: c7a4ff04-ec21-4fa7-8b1e-8d1217db72b0
source: subagent/end
stop_reason: completed
truncated: false
placeholder: false
reason: null
actor: agent:session-a08a303f-a469-4b78-9965-1b2579edd94c
bytes: 4589
original_bytes: 4589
<!-- dsh-graph:results:end -->

> ⚠️ 本文件由机器生成，下次写入整体覆盖（手工编辑会被覆盖）。

## att-001 完成摘要

已交付至 `88bc746`，等待复核。

## 执行者报文

### 1. 交付位置与改动
worktree `.worktrees/g-314-att-01` / 分支 `g-314-att-01` / commit `88bc746` / 基线 `111b0d4`（18 文件 +1998/-8）。

**CLI 核心（新增）**
- `core/cli/args.ts` — 手写参数解析，未知命令/选项/缺参返回结构化错误码
- `core/cli/locate.ts` — 路径定位：向上查找、`--root` 绝对/相对、危险路径拒绝、经 core `resolveCanonicalRoot` 收口
- `core/cli/health.ts` — 轻量自检（stat 级探针 + 只读 1 字节），模块图不含 ops/yaml
- `core/cli/diagnostics.ts` — 汇总状态/目标列表/目标详情，复用 core 的 `readProjectConfig`(含 `*_malformed` 标志)/`readEvents`/`listGoalFiles`/`loadGoal`
- `core/cli/main.ts` — 命令分派，退出码 0/1/2，`diagnostics` 动态 import
- `bin/dsh-cli.mjs` — 双形态入口（发布态 `dist/core/cli/*.js`，源码态 `core/cli/*.ts`）

**构建/配置**：`dsh-graph-host/package.json`(+bin)、`tsconfig.json`(+`core/cli/*.ts`)、`scripts/sync-core.sh`(同步 cli/ 并缺目录 fail-closed)、`scripts/build.sh`(复制入口 + 暂存根 bin/ 同构软链)

**测试/文档**：`core/tests/g314-dsh-cli.test.ts`(21 用例)、`docs/dsh-cli-guide.md`、`README.md`；4 个既有守卫按精确枚举扩充（g-312 复制清单/目标归一、g-335 include、g-348/g-353/g-359 沙箱镜像与文件数基线）

### 2. 怎么改的
`main.ts` 只静态依赖 node 内置 + `locate.ts`；`info` 走 `health.ts`，会连带 `ops.ts`+`yaml`(实测 41ms) 的 `diagnostics.ts` 由 `status`/`goal` 动态 import — 这是冷启动从 95ms 降到 38ms 的关键。
**被否方案**：① “`--root` 必须在 cwd 之内或祖先链”——单测当场报红，它误杀 `cd src && dsh-cli --root ../.dsh-graph` 这一最典型写法，改判客观红线（系统根/家目录/`$DSH_HOME`）；② 快路径只校验首末行+抽样——会漏检中间行损坏，改为逐行全量校验（34ms vs 68ms），损坏时回退 core `readEvents` 给准确行号。

### 3. 影响面
- **运行环境**：Node ≥22.6（源码态需 type-stripping）；发布形态纯 JS 无额外要求
- **发布含义**：包内新增 `dist/bin/dsh-cli.mjs` 与 `dist/core/cli/*.js`，`package.json` 新增 `bin.dsh-cli`
- **兼容性**：现有插件与宿主行为不变（`dist/index.js` 加载正常，68 exports）；构建脚本产物变化已被 g-312/g-348/g-353/g-359 守卫覆盖
- **配置迁移**：无

### 4. 测过什么 / 没测什么
`evidence: suite=g314-cli passed=21 failed=0 exit=0 | suite=self-gate passed=3082 failed=0 skipped=0 cancelled=0 exit=0 ms=91435 | tsc exit=0 | build exit=0 | commit=88bc746`

- **负向对照（4 条反向变异，均实测变红后还原）**：禁用危险路径守卫→3 条红；吞掉退出码→1 条红；引入写副作用→4 条红；入口缺失→非零退出
- **基线对照**：变异对照中每项均先断言真实实现通过、再断言变异体失败
- **未验证**：① Windows/macOS 真机未测（仅在 WSL2 Linux 验证）；② `npm i -g` / `npx` 的真实安装链接未实跑（仅校验 `bin` 字段与产物形态）；③ 超大看板下 `status` 未达标（见下）

### 5. 残余风险与判据对应
1. **判据 2 未完全达成**：`status` 在 18404 事件的大看板上 best 142ms / median 148ms **超过 100ms**；小看板（12 目标）76ms 达标。成本结构已实测分解（启动 20 + ops 加载 41 + locate 16 + 事件流逐行校验 34 + 目标枚举 30），随事件流线性增长，非启动成本。已在 docs 如实标注 ❌，未降低判据。**其余判据 1/3/4/5/6/7/8/9/10 全部达成**，证据见上。
2. `events.jsonl` 被读两次（health 探针 + 快路径）——已消除，但若事件流继续膨胀仍是首个瓶颈。
3. 入口双形态依赖文件存在性判别；`dist/core/cli` 缺失时报可读错误并非零退出（有测试钉住）。

### 6. 需主管裁决事项
1. **判据 2 的 `status` 超标是否接受**：默认建议——接受交付并单独开目标做事件流增量索引（apex 计数 + 末事件指针），使 `status` 不再线性扫全量事件流。
2. **既有守卫的精确枚举扩充**（g-312/g-335/g-348/g-353/g-359）：均为追加断言 + 精确清单/镜像/基线更新，无删除弱化。默认建议——接受。
3. `--root` 指向 workspace 时自动补 `.dsh-graph`（而非原样当 root）：默认建议——保留，避免 `--root <项目根>` 静默读到空目录。

已超预算：约 5.1 KiB/4 KiB
