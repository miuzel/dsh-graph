# version.md 标准模板（发布规范单一真源）

> 本文件是**版本记录 `version.md` 的标准模板**，也是「版本发布流程规范」的单一真源。
> 每个版本的 `.dsh-graph/versions/<slug>/version.md` 由它派生的**必需小节**构成：
> 主管不必自行编写发布手册、也不必翻找历史版本发布记录——发布命令序列、版本共同目标
> 清单与验收口径、发布前检查项都在这里，并且与 [`AGENTS.md`](../AGENTS.md) §5 的发布红线、
> [`docs/release-handbook.md`](release-handbook.md) 的操作流程保持同一口径（互不复制第二套判定）。
>
> **谁校验**：`node scripts/verify-version-release.mjs [--version <slug>]`（只读、fail-closed；
> 等价 `npm run verify:version-release`）。
> 它逐项核对版本号一致、README 版本表述、共同目标清单、未交付目标清单与门禁证据；
> 失败时逐项列出未达成项并以非零退出码收场。模板与校验项**同源**：本文件没有的检查项，
> 校验器不会凭空新增；校验器新增的检查项，本文件必须同步登记。

## 一、必需小节（每个版本都必须具备）

`version.md` 的 frontmatter 由引擎维护（`id` / `name` / `status` / `created_at`），**不要手改**。
正文按下面顺序包含**四个**必需小节（标题须逐字一致，`verify-version-release.mjs` 按标题匹配）：

| 小节标题 | 作用 | 空/缺失时 |
| --- | --- | --- |
| `## 范围` | 本版本包含哪些目标、为何纳入/排除 | fail-closed（缺标题或空内容） |
| `## 版本共同目标（单一真源）` | **本版本所有目标共同遵守的交付目标**，子目标背景只引这一条 | fail-closed（缺标题或空内容） |
| `## 发布流程规范` | 发布命令序列、版本共同目标清单与验收口径、发布前检查项 | fail-closed（缺标题或空内容） |
| `## 发布前检查项` | 发布前逐项打勾的检查清单（见下） | fail-closed（缺标题或空内容） |

> 历史版本（v1.5.0 / v1.6.0）已有 `## 版本共同目标（单一真源）`；其余版本缺
> `## 发布流程规范` 与 `## 发布前检查项`。**既有版本记录是既成事实，不回头改写**；
> 新版本（含 v1.8.0 起）必须带全四个小节，校验器对**当前/最新版本**严格要求。

## 二、模板骨架（复制到 `version.md` 正文）

```markdown
## 范围

（本版本包含哪些目标、为何纳入/排除。一句话说明版本目标。）

- **集成分支**：`vX.Y.Z-test`（自上一发布 tag 拉出），工作树 `.worktrees/vX.Y.Z-test`
- **承接目标**：`g-…`（一句话）

## 版本共同目标（单一真源）

> （这一段话是本版本全部目标的共同目标。子目标背景只引这一条，不复制整版路线图。）

**这段话是 vX.Y.Z 全部 N 个目标的共同目标。**

### 用户可见的成功路径

（用户真实会走的路径，一条链。）

### 关键失败路径（每条都必须不冒充）

| 失败 | 期望 |
|---|---|
| （失败形态） | （期望行为） |

## 发布流程规范

### 发布命令序列

在**发布 tag 的独立 worktree** 里按顺序执行（严禁在集成分支或主工作区直接发布）：

```bash
bash scripts/build.sh
node scripts/pack-packages.mjs
node scripts/pack-packages.mjs --tarballs
node scripts/pack-packages.mjs --check
```

- 纯只读检查（不构建、不修复）：`node --test core/tests/dist-freshness-g312.test.ts`
- ⚠️ 不要用 `pnpm check:dist` 当只读入口（pnpm `verifyDepsBeforeRun` 会隐式 install → 构建并替换 `dist/`）。
- 打包与自证闸门的先后：**先跑闸门再打包**，或打包后先移除 `dist/*.tgz`。
- 发布前门禁：无参 `node scripts/run-tests.mjs`（everything 全集）；Windows 真机 T1–T5
  （`scripts/win-smoke-test.mjs`）；版本号一致；tarball sha256 对账；人工 gate（负责人确认）。

### 版本共同目标清单与验收口径

逐条列出本版本共同目标，并给出**可核对**的验收口径（默认：全集门禁全绿 + 五个发布包版本一致 +
产物 sha256 对账 + 人工 gate；共同目标中的具体项在此处逐条落地）：

| id | 共同目标 | 验收口径 |
| --- | --- | --- |
| CG-1 | （目标） | （可执行/可核对的验收方式） |

### 发布前检查项

- [ ] 版本号一致：`dsh-graph-host/package.json`、`dist/package.json`、五个发布包 version、`PLUGIN_VERSION`、README 版本表述
- [ ] `node scripts/pack-packages.mjs --check` 通过（五包版本统一、assets↔files 覆盖、tarball 资产就位）
- [ ] 无参 `node scripts/run-tests.mjs` 通过（everything 全集）
- [ ] Windows 真机 T1–T5 完成（`scripts/win-smoke-test.mjs`）；未验证平台 README 如实标注
- [ ] 版本全部非归档目标 `delivered`（未交付清单为空）
- [ ] 人工 gate：负责人确认发布/tag/registry

## 发布前检查项

（逐项打勾；与 `## 发布流程规范 › 发布前检查项` 同源，可用
`node scripts/verify-version-release.mjs` 自动核对可机检项。）

- [ ] 版本号一致
- [ ] README 版本表述一致
- [ ] 版本共同目标清单与验收口径已填写
- [ ] 未交付目标清单为空
- [ ] 门禁证据齐全（全集门禁 / pack --check / Windows 真机）
```

## 三、机检项与真源对应（`verify-version-release.mjs` 逐项核对的内容）

| 检查项 | 读取的真源 | 失败（fail-closed）条件 |
| --- | --- | --- |
| 必需小节 | `version.md` 正文标题 | 缺任一必需标题，或小节去注释后为空 |
| 发布流程规范子结构 | `## 发布流程规范` 正文 | 缺「发布命令序列 / 版本共同目标清单 / 发布前检查项」任一 |
| 版本号一致 | `dsh-graph-host/package.json` 的 `version` | 与 `PLUGIN_VERSION` / README 版本表述不一致 |
| README 版本表述 | 根 `README.md`「当前版本 v…」、`dsh-graph-host/README.md`「当前版本：v…」 | 与 host `version` 不一致，或找不到版本表述 |
| 共同目标清单 | `## 版本共同目标（单一真源）` | 缺小节/空内容；或 `## 发布流程规范` 中无「版本共同目标清单」 |
| 未交付目标清单 | 版本 `goals/` 下非归档目标的 `status` | 存在非 `delivered` 目标（逐项列出 id/标题/状态）；或版本 `goals/` 目录/`version.md` 不存在 |
| 门禁证据 | `docs/release-checklist-v<版本>.md`（须有已勾选 `- [x]` 的门禁证据项）；可选 `--gate-evidence <json>`（`passed:true`） | 无发布清单 / 清单缺已勾选证据项（fail-closed，不以缺文件或未勾选模板行冒充通过） |
| 发布包校验 | 复用 `node scripts/pack-packages.mjs --check`（不复制判定） | 该命令非零；缺 `dist/`/`packages/`/`out/` 时如实报未验证（fail-closed） |

> **不复制第二套口径**：版本号一致性沿用 `g-643`（`PLUGIN_VERSION`）与 `AGENTS.md` §5 第 3 条；
> 打包校验直接调 `scripts/pack-packages.mjs --check`；门禁证据以无参 `node scripts/run-tests.mjs`
> 与 `scripts/win-smoke-test.mjs` 为准。校验器**只读**，不改盘、不构建、不发布。

## 四、与 `docs/release-handbook.md` 的关系（同一真源）

- 发布**操作步骤**（发布树、按需发布判定、直发 tarball、发布后对账）见
  [`docs/release-handbook.md`](release-handbook.md) §4；**其现行口径与本模板一致**。
- 本模板规定「每个版本的 `version.md` 长什么样、发布前机检什么」；发布手册规定「怎么发布」。
  两者**互相引用而不是互相复制**：手册不重复定义检查项，模板不重复定义发布命令细节。
- 发布红线以根 [`AGENTS.md`](../AGENTS.md) §5 为权威；本模板与手册都**不得放宽或改写**它的口径。
