#!/usr/bin/env node
/**
 * g-707 / v1.4.0-F：**收口守卫的判定器**（纯函数，无副作用）。
 *
 * ## 为什么判定器要单独成文件、不从测试里内联
 *
 * 1.4-F 的产出必须能被**两条路径**同时使用：
 *   · `scripts/measure-execution-prompt.mjs`（真实派发链路，`--json` 产物自带守卫结论）；
 *   · `core/tests/execution-guards-g707.test.ts`（日常层回归，含负向对照）。
 *
 * 若判定器写死在测试里，measure 的 `--json` 就只能复述「measure 自己觉得对不对」，
 * 测试也无法用**改坏的输入**去证明判定器真的会红。把判定器抽成纯函数后：
 * 判定器即被测对象，测试喂「合规产物」必须绿、喂「注入违规的产物」必须红，
 * 而 measure 用的是**同一个函数**——两份结论口径不会漂移。
 *
 * ## 七条守卫的判定口径（全部只看**渲染产物文本**，不看模板源文件）
 *
 * | id | 守卫 | 判定 |
 * |---|---|---|
 * | G1 | 无关规则不得注入 | 未触发的第三层条件条目在产物里**零出现** |
 * | G2 | 相同约束不得重复出现 | 每条**语义签名**在产物里的重复次数 ≤ 基线值 |
 * | G3 | 极简模式不得出现不可用工具指导 | minimal 档产物里 `graph_*` 只出现极简放行的工具 |
 * | G4 | 不需要返工时不得出现返工纪律 | 非返工派发产物不得含返工纪律签名 |
 * | G5 | 当前任务必须能与历史材料明确区分 | 历史材料必须落在参考区 / 历史段，不得混进当前要求 |
 * | G6 | 权限、隔离、验收边界不得因裁剪丢失 | 五条不可裁剪项 + 隔离 / 交付 / 换行边界签名齐全 |
 * | G7 | 中英文语义保持一致 | en 产物零汉字，且中英七类语义标记逐条对偶 |
 *
 * ## 反「空转 / 恒真」的三条内建约束
 *
 * 1. **每条守卫都必须有「必然触发」与「必然不触发」两侧**：只有排除项（G1/G4 那类
 *    "不得出现"）的守卫在空产物上恒真，故本文件对每条守卫同时给出正向证据要求
 *    （见各 `check*` 的 `positive` 字段）。测试对**空串**跑一遍，必须判红而不是全绿。
 * 2. **签名是双向的**：G2 的 `SIGNATURE_SOURCES` 既给出重复上限，又给出「底线」——
 *    一条签名在产物里**消失**同样算红（防「删掉约束来降低重复」）。
 * 3. **判定器无输入过滤**：本文件不对传入文本做 trim/归一后再判，也不吃「已过滤」的入参；
 *    调用方必须传**真实渲染产物**。
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 惰性解析 core 模块（五条不可裁剪项的**唯一真源**）。
 *
 * 为什么惰性 + 可注入：
 *   · 本文件是**纯函数判定器**，顶层同步 import 会把「能判务逻辑」与「能读 core 构建产物」
 *     绑死，测试/measure 已各自持有 `ops` 句柄时应复用它（避免二次加载、避免两份缓存）；
 *   · 没有句柄时按 `dist/core/ops.js` → `core/ops.ts` 顺序尝试（构建产物优先，
 *     未构建的纯源码树回落到 `.ts`，由 Node 的类型剥离直接加载）。
 * 两条路径**取到的是同一个模块**，因此判定口径只有一份。
 */
let RESOLVED_OPS = null;
let OPS_RESOLVED = false;
/** **同步**解析 core 模块（G6 是纯同步判定器，不能等待 import）。 */
function resolveOps() {
  if (OPS_RESOLVED) return RESOLVED_OPS;
  OPS_RESOLVED = true;
  const repoRoot = join(import.meta.dirname, "..");
  const require = createRequire(import.meta.url);
  const candidates = [
    join(repoRoot, "dist", "core", "ops.js"),
    join(repoRoot, "core", "ops.ts"),
  ];
  for (const spec of candidates) {
    try {
      // `.ts` 由 Node 的类型剥离直接加载；`.js` 走 require。两者取到同一模块口径。
      const mod = spec.endsWith(".ts")
        ? require(toTsRequireSpec(spec))
        : require(spec);
      if (typeof mod.missingExecutionProfileCoreItems === "function") {
        RESOLVED_OPS = mod;
        return RESOLVED_OPS;
      }
    } catch {
      // 尝试下一个候选；全部失败则 RESOLVED_OPS 保持 null（调用方 fail-closed）。
    }
  }
  return RESOLVED_OPS;
}
/** `.ts` 候选在 require 下需要先转成 file URL 形态（createRequire 接受绝对路径即可，
 *  这里保留一个显式转换点，便于将来切换到 import）。 */
function toTsRequireSpec(absPath) {
  return pathToFileURL(absPath).href;
}

/** 供测试/measure 注入已加载的 core 模块（幂等；注入优先于自动解析）。 */
export function setGuardsOpsForTesting(mod) {
  RESOLVED_OPS = mod ?? null;
  OPS_RESOLVED = mod != null;
}

/* ==========================================================================
 * 极简模式放行工具（真源口径：core/ops.ts 的 GRAPH_MINIMAL_ALLOWED_TOOLS，
 * 由调用方经 `toolFilterForRole("executor","minimal")` 传入，这里只保留兜底默认）
 * ========================================================================== */

export const MINIMAL_DEFAULT_ALLOWED_TOOLS = [
  "bash", "edit", "read", "write", "graph_report_status", "graph_transition",
];

/**
 * 产物里出现的所有 `graph_*` / `timeline_*` 工具名（去重后按出现顺序）。
 *
 * ⚠️ 早期实现只匹配 `graph_[a-z_]+`，于是 `timeline_get` 这类**宿主 mask 边界的工具**
 * 被整体漏扫、`offending` 恒空 —— 这正是本目标要杜绝的「断言空转」形态，
 * 由 G3 的 `timeline_*` 负向用例当场抓到（写进测试后，删掉这条正则会立即变红）。
 */
export function mentionedTools(text) {
  const s = String(text ?? "");
  return [...new Set(s.match(/(?:graph|timeline)_[a-z_]+/g) ?? [])];
}

/** 极简模式下**不得被指导**的工具：产物里出现的 `graph_`/`timeline_` 前缀工具名减去放行列表。
 *  `timeline_*` 是宿主 mask 边界（见 core `TIMELINE_SUBAGENT_MASK_BOUNDARY`），任何档都不得点名。 */
export function unavailableToolsIn(text, allowedTools = MINIMAL_DEFAULT_ALLOWED_TOOLS) {
  const allowed = new Set(allowedTools.map(String));
  return mentionedTools(text).filter((t) => !allowed.has(t));
}

/* ==========================================================================
 * G1：无关规则不得注入
 *
 * 口径：「无关」= **未被触发的第三层条件条目**。真源 = `prompts/execution-conditional.<lang>.md`
 * 的 phrase 片段；调用方传入「本样本实际触发的条件键集合」，未列出的条件正文必须零出现。
 * 这样做而不是按关键字猜「无关」，是因为条件触发判定本身在 `resolveExecutionConditions`
 * 里（已被 g-704 覆盖），G1 只负责**渲染产物与触发集合一致**这一步。
 *
 * ── g-715：期望集合的来源改为**声明式期望表**（`scripts/g1-expectations.json`）──────────
 *
 * 修前：measure 在 `main()` 里用一组正则**再实现一遍**条件分类（`/并发|竞态|race|…/`、
 * `/契约|兼容|schema|…/`、`task_type === "merge"`、`goalType === "improvement"`），
 * 与产品的 `resolveExecutionConditions` 是**两份实现**。g-709 改分类器后两份立刻分叉
 * （`improvement ⇒ contract` 兜底已删、词边界已收紧），measure 侧的旧推断把 S4 误判成
 * 「该有 contract」，产生**假红**。此后每次改分类器都要人工同步两处 —— 这正是本目标要消掉的成本。
 *
 * 现在：期望集合是数据，不是算法。`resolveG1Expectation()` **只做查表**：
 *   ① 按样本 id 找表项；
 *   ② 把表项声明的派发事实（`worktree` / `taskType` / `rounds`）与**真实派发事实**逐字段
 *      字面量比较（不做归一化、不做语义推理、不碰 brief 文本）；
 *   ③ 不符即报 `factsMismatch`（表过期），返回的 `active` 仅为该行的**字面量数组**。
 *
 * 这**不是**「直接调用产品判定」：产品判定改了而表没改 ⇒ 产物里出现的条件与表不符 ⇒ G1 红。
 * 红得正确，因为执行者收到的行为确实变了；维护者改一行 JSON 即可，不必再同步第二套正则。
 * 也没有第二份分类逻辑：本函数里没有任何关键词、正则或 `goalType` 分支。
 * ========================================================================== */

/** 条件键闭集（与 `resolveExecutionConditions` 的返回值域一致；出现全集外的键即判红）。 */
export const CONDITION_KEYS = ["rework", "integration", "contract", "concurrency", "isolated", "shared", "owner"];

/** 期望表里参与「派发事实」比对的字段（字面量，就这三项；增删需同步 product 侧派发事实来源）。 */
const G1_FACT_FIELDS = ["worktree", "taskType", "rounds"];

/**
 * 读期望表并做**结构自检**（表坏了必须炸，不能静默退化成空期望集）。
 *
 * @param {string} jsonText `scripts/g1-expectations.json` 的原文
 * @returns {{ samples: Array<{sample: Record<string, any>, expect: string[], why: string}> }}
 * @throws 表结构不合法时抛错（调用方据此判红）
 */
export function loadG1ExpectationTable(jsonText) {
  let doc;
  try {
    doc = JSON.parse(String(jsonText ?? ""));
  } catch (err) {
    throw new Error(`g1-expectations.json 不是合法 JSON：${err?.message ?? err}`);
  }
  const samples = doc?.samples;
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error("g1-expectations.json 必须含非空 samples 数组（空表不得伪装成全绿）");
  }
  const seen = new Set();
  for (const entry of samples) {
    const id = entry?.sample?.id;
    if (typeof id !== "string" || !id) throw new Error(`g1-expectations.json 有表项缺少 sample.id：${JSON.stringify(entry)}`);
    if (seen.has(id)) throw new Error(`g1-expectations.json 的样本 id 重复：${id}`);
    seen.add(id);
    if (!Array.isArray(entry?.expect)) throw new Error(`${id} 的 expect 必须是数组`);
    for (const key of entry.expect) {
      if (!CONDITION_KEYS.includes(key)) throw new Error(`${id} 的 expect 含闭集外的条件键 ${JSON.stringify(key)}（允许：${CONDITION_KEYS.join("/")}）`);
    }
    if (typeof entry?.why !== "string" || !entry.why.trim()) {
      throw new Error(`${id} 缺少 why（期望表是给人读的声明，必须写清为什么这样期望）`);
    }
    for (const field of G1_FACT_FIELDS) {
      if (!(field in (entry.sample ?? {}))) throw new Error(`${id} 的 sample 缺少派发事实字段 ${field}`);
    }
  }
  return { samples };
}

/**
 * 查表得出某样本的**期望条件集合**。只做查找与字面量比对，不做分类。
 *
 * @param {{samples: Array<any>}} table `loadG1ExpectationTable()` 的返回值
 * @param {{id: string, worktree: boolean, taskType: string|null, rounds: number}} facts 真实派发事实
 * @returns {{ found: boolean, active: string[], factsMismatch: Array<{field: string, expected: any, actual: any}>, why: string }}
 */
export function resolveG1Expectation(table, facts) {
  const entry = (table?.samples ?? []).find((e) => e?.sample?.id === facts?.id);
  if (!entry) return { found: false, active: [], factsMismatch: [], why: "" };
  const factsMismatch = [];
  for (const field of G1_FACT_FIELDS) {
    const expected = entry.sample[field] ?? null;
    const actual = facts?.[field] ?? null;
    if (expected !== actual) factsMismatch.push({ field, expected, actual });
  }
  return { found: true, active: [...entry.expect], factsMismatch, why: entry.why };
}

/**
 * G1 的**表驱动求值**：期望来自表，产物检查仍交给 `checkG1NoIrrelevantInjection`。
 *
 * 期望表过期（派发事实变了）或表里没这个样本 ⇒ 一律 `ok:false`，**不**退化成「什么都期望」。
 * @returns {{ ok: boolean, leaked: string[], missing: string[], expectedCount: number, expectation: any }}
 */
export function checkG1FromExpectationTable(prompt, { phrases, table, facts }) {
  const expectation = resolveG1Expectation(table, facts);
  if (!expectation.found) {
    return { ok: false, leaked: [], missing: [], expectedCount: 0, expectation, reason: "expectation-table-missing-sample" };
  }
  if (expectation.factsMismatch.length) {
    return { ok: false, leaked: [], missing: [], expectedCount: expectation.active.length, expectation, reason: "expectation-table-stale" };
  }
  const r = checkG1NoIrrelevantInjection(prompt, { phrases, active: expectation.active });
  return { ...r, expectation };
}

/** 从 `execution-conditional` 资产正文里切出 phrase 片段（与 core `readPromptAssetPhrases` 同形）。 */
export function conditionalPhrases(assetText) {
  const out = {};
  const lines = String(assetText ?? "").split("\n");
  let cur = null;
  for (const line of lines) {
    const m = /^<!--\s*dsh-graph:phrase:([A-Za-z0-9_-]+)\s*-->$/.exec(line.trim());
    if (m) {
      cur = m[1];
      out[cur] = [];
      continue;
    }
    if (cur) out[cur].push(line);
  }
  for (const key of Object.keys(out)) out[key] = out[key].join("\n").trim();
  return out;
}

/**
 * @param {string} prompt 真实渲染产物
 * @param {{ phrases: Record<string,string>, active: string[] }} spec
 *        `phrases` = 该语言的 execution-conditional 片段表；`active` = 本样本实际触发的条件键。
 * @returns {{ ok: boolean, leaked: string[], missing: string[], expectedCount: number }}
 *   `leaked`  = 未触发却出现了的条件（**无关规则注入**）
 *   `missing` = 已触发却没出现（触发链路断了，不是「无关注入」但同样是红）
 */
export function checkG1NoIrrelevantInjection(prompt, { phrases, active }) {
  const text = String(prompt ?? "");
  const activeSet = new Set(active ?? []);
  const leaked = [];
  const missing = [];
  for (const [key, body] of Object.entries(phrases ?? {})) {
    const anchor = firstAnchorLine(body);
    if (!anchor) continue;
    const hit = text.includes(anchor);
    if (!activeSet.has(key) && hit) leaked.push(key);
    if (activeSet.has(key) && !hit) missing.push(key);
  }
  return { ok: leaked.length === 0 && missing.length === 0, leaked, missing, expectedCount: activeSet.size };
}

/** 片段里可作为「唯一锚点」的一行：优先取带粗体条目标题的首行，退化为首行非空内容。 */
function firstAnchorLine(body) {
  const lines = String(body ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "";
  return lines[0];
}

/* ==========================================================================
 * G2：相同约束不得重复出现
 *
 * ⚠️ 口径必须是**语义签名**，不是 g-688 那套单字关键字（`worktree|隔离` 会把「工作树」「在 worktree 内」
 * 都算命中）。语义签名 = 同一条管理要求的**载体句**（含工具名与动作的整句），
 * 这样「同一句话出现两遍」才是真正的重复。
 *
 * 双向：`max` 是上限（防止重复涨回来），`min` 是底线（防止把约束整条删掉来「降低重复」）。
 * ========================================================================== */

/**
 * 签名真源。`wire` 是产物里稳定出现的片段（`includes` 命中即按**行**计数：
 * 真正的重复形态是「同一句在多个段里各出现一遍」，不是同一行里重复几个字）。
 *
 * ## 为什么必须**按档位**登记（这是实测逼出来的，不是设计洁癖）
 *
 * 三档的纪律正文来自 `prompts/execution-profile-discipline.<lang>.md` 的**三个不同片段**，
 * 同一签名在不同档位出现次数**天然不同**（下表为 v1.4.0-F 实测）：
 *
 * | 签名 | minimal | standard | guided | 原因 |
 * |---|---|---|---|---|
 * | `状态摘要（status_line）由你维护` | 0 | 1 | 0 | 只有 standard 段有「看板协同」整块 |
 * | `绝不自行 graph_transition 到 "delivered"` | 0 | 1 | 0 | minimal/guided 用别的措辞 |
 * | `不削弱` | 1 | 0 | 1 | standard 段写作「绝不因「轻量/文案」跳过、删改或削弱既有测试」 |
 * | `人工裁决边界` | 1 | 0 | 1 | standard 段该条叫「泳道迁移（Human Gate 约束）」 |
 *
 * 若用**一张**跨档签名表，minimal/guided 档只能在「0 次」与「1 次」之间二选一，
 * 结果是**大部分签名在大部分档位上恒被跳过**（空转对照）——那正是本目标要杜绝的东西。
 * 故这里显式给出**每档一张表**：在一档里登记的签名，在该档必须精确出现 `max` 次
 * （`min === max` ⇒ 既防重复涨回来，也防把约束删掉来「降低重复」）。
 *
 * 取值全部来自 v1.4.0-F 实测（`formatAttemptPrompt` 渲染 S2 形状产物，三档各一次）。
 * 任何一条签名多出现一行、少出现一行，`checkG2` 立即判红并点名。
 */

/** 三档共有的签名（跨档稳定，不随 profile 变）。`count` 在下方由 `signaturesForProfile` 补齐。 */
const COMMON_SIGNATURES = [
  { id: "evidence-form", label: "交付证据单行格式", wire: "evidence: suite=<id> passed=<n> failed=<n> exit=<code>" },
  { id: "timeline-mask", label: "禁止调用 timeline_*", wire: "timeline_*" },
  { id: "worktree-isolation", label: "工作树隔离", wire: "worktree" },
];

/** 档位专属签名（每档一张表）。 */
export const SIGNATURE_SOURCES_BY_PROFILE = {
  minimal: [
    ...COMMON_SIGNATURES,
    { id: "no-test-weakening", label: "不削弱测试", wire: "不削弱" },
    { id: "human-gate", label: "人工裁决边界", wire: "人工裁决边界" },
  ],
  standard: [
    ...COMMON_SIGNATURES,
    { id: "status-lane-truth", label: "看板状态 = status_line 真实进展", wire: "状态摘要（status_line）由你维护" },
    { id: "human-gate-no-delivered", label: "人工裁决边界：绝不自行 delivered", wire: '绝不自行 graph_transition 到 "delivered"' },
    { id: "board-lanes", label: "看板协同与状态流转块", wire: "看板协同与状态流转" },
  ],
  guided: [
    ...COMMON_SIGNATURES,
    { id: "no-test-weakening", label: "不削弱测试", wire: "不削弱" },
    { id: "human-gate", label: "人工裁决边界", wire: "人工裁决边界" },
  ],
};

/**
 * `worktree` 在产物里的行数实测（**zh 口径**：G2 签名表里的 `wire` 全是中文短语，本表随之按中文产物标定；
 *  en 产物在这些签名上天然为 0，故本表**不**对 en 成立——en 侧的守卫是 g-708 的
 *  `workLocationGuard`（位置形态判定，语言中性），不是 G2 签名表）。
 * **必须按「是否有 worktree 块」再分一层**：
 *   · 有 worktreeBlock（S2–S7）：zh 实测 minimal=9 / standard=9 / guided=10
 *     （v1.4.0 之前 guided 段把隔离纪律逐步写成 5 步，故比 standard 多 3 行 = 12；
 *      指令冲突修正把「工作位置」从 guided 的硬编码步骤拆回**不可变原则**，具体步骤
 *      改由第三层「条件性约束」按真实派发事实给出 ⇒ guided 只比 standard 多 2 行 = 10。
 *      **这是契约变更，不是「约束被删」**：guided 段的条目数仍是 8 条、五条不可裁剪项齐全，
 *      且第三层在隔离派发上真的给出 `git worktree list` / `cd <绝对路径>` 等真实步骤。）
 *   · 无 worktreeBlock（S1 这类 `worktree:false` 样本）：zh 实测 minimal=5 / standard=5 / guided=6
 *     —— 无块时只剩纪律正文与第三层「共享工作区保护」里的少量提及，基线不能沿用 8，
 *        否则 S1 会被误判为「约束被删」。guided 多出的 2 行是「工作位置由本条件决定、不由 profile 决定」
 *        与第三层运行时事实的呼应（契约变更，非重复）。
 *
 * ## g-708 att-002 阻断 4 的同型教训：**表本身也可能漂，而没人看得见**
 *
 * 本表此前**只有 withBlock 三档**被测试覆盖（g-707 只测 withBlock，measure 的 S1 只在 standard 档走
 * withoutBlock）⇒ 另外几格一旦漂移就没人看得见：g-708 att-002 改措辞时 withBlock 的 minimal/standard
 * 就曾从 9 掉到 8，全靠本表才发现。现口径：本表的**每一格**都由
 * `core/tests/execution-guards-g707.test.ts` 的「G2 基线表覆盖」用例拿真实渲染产物逐格核对
 * （minimal/standard/guided × 有无块共 6 格），漂一格即点名。
 */
const WORKTREE_LINE_COUNT = {
  withBlock: { minimal: 9, standard: 9, guided: 10 },
  withoutBlock: { minimal: 5, standard: 5, guided: 6 },
};

/** 组装某档的签名表（返回带 `max`/`min` 的完整清单）。未知档返回 `null`。 */
export function signaturesForProfile(profile, { hasWorktreeBlock = true } = {}) {
  const base = SIGNATURE_SOURCES_BY_PROFILE[profile];
  if (!base) return null;
  const wtTable = hasWorktreeBlock ? WORKTREE_LINE_COUNT.withBlock : WORKTREE_LINE_COUNT.withoutBlock;
  return base.map((sig) => {
    const n = sig.wire === "worktree" ? wtTable[profile] : 1;
    return { ...sig, max: n, min: n };
  });
}

/** 默认（standard 档）签名表：measure 与测试的通用入口。 */
export const SIGNATURE_SOURCES = signaturesForProfile("standard");

/** 统计单条签名在产物里出现的**行数**（同一行重复出现只算一次出现的行）。 */
export function signatureLineCount(text, wire) {
  if (!wire) return 0;
  return String(text ?? "").split("\n").filter((line) => line.includes(wire)).length;
}

/** g-760 返工：G2 的重复上限是「纪律约束不重复」的计数——**环境事实**行的 `worktree` 字样（已安装
 *  入口的绝对路径可能经过 `.../.worktrees/g-760-att-02/...`）不是约束重复。签名匹配前先移除这类
 *  路径 token（仅用于 `worktree` 签名；其它签名不受影响）。路径替换成占位符，不删除整行。
 *  该归一化只对 `worktree` 生效，保持「同一约束多写一行即红」的判别力。 */
function normalizeG2Line(line, wire) {
  if (wire !== "worktree") return line;
  // 路径 token 以 `<placeholder>` 整体替换（占位符里不含 `worktree` ⇒ 不再计入约束签名）。
  return String(line ?? "").replace(/[^\s`"')]*[\\/]\.worktrees?\/[^\s`"')]*/g, "<wt-path>");
}

/**
 * @returns {{ ok: boolean, over: Array<{id,max,count}>, under: Array<{id,min,count}>, counts: Record<string,number> }}
 */
export function checkG2NoDuplicateConstraints(prompt, signatures = SIGNATURE_SOURCES) {
  const text = String(prompt ?? "");
  const counts = {};
  const over = [];
  const under = [];
  for (const sig of signatures) {
    const count = String(text ?? "").split("\n").filter((line) => normalizeG2Line(line, sig.wire).includes(sig.wire)).length;
    counts[sig.id] = count;
    if (typeof sig.max === "number" && count > sig.max) over.push({ id: sig.id, max: sig.max, count });
    if (typeof sig.min === "number" && count < sig.min) under.push({ id: sig.id, min: sig.min, count });
  }
  return { ok: over.length === 0 && under.length === 0, over, under, counts };
}

/* ==========================================================================
 * G3：极简模式不得出现不可用工具指导
 *
 * measure 的 `unavailableTools` 是**主守卫**（g-704 实证：单测先过滤再断言，守不住纪律正文）。
 * 本函数是同一判定在测试侧的实现，两者共享 `unavailableToolsIn` 口径。
 * ========================================================================== */

/**
 * @param {string} prompt 真实渲染产物
 * @param {string[]} allowedTools 极简放行列表（真源 `toolFilterForRole`）
 * @param {{ userMaterial?: string }} [opts] `userMaterial` = 本次派发注入的**用户材料原文**（brief 等）
 *
 * ## 为什么要有 `userMaterial`，以及它为什么不是「先过滤再断言」
 *
 * 用户材料里提到某工具名是**合法行为** —— 例如 S2 的 brief 原文就是
 * 「修复极简模式下 prompt 仍提及 graph_write_results 的缺陷」，它在描述一个缺陷，
 * 不是在给子代理下达"去调用它"的指导。把这算成违规会让守卫在正确产物上永远红。
 *
 * 但「先过滤再断言」正是 g-704 踩过的坑（先归一化，再断言）。所以这里的做法不同：
 *   1. **先**对全文判定（`beforeExclusion`）并如实返回 —— 排除前是否干净**永远可见**；
 *   2. 再把**逐字出现**的用户材料原文从被测文本中移除，得到 `frameworkText`；
 *   3. 只在 `frameworkText` 上判「框架是否在指导不可用工具」，并把 **`frameworkHits`**
 *      （框架文本里命中的每一项）逐条返回，供测试/measure 复算与点名。
 *
 * 排除是**逐字原文替换**（不是关键词过滤、不是归一化）：用户材料没原样出现时它什么也摘不掉，
 * 于是「框架正文自己写回工具名」依然会被抓住（见测试里的纪律正文负向用例）。
 */
export function checkG3NoUnavailableToolGuidance(prompt, allowedTools = MINIMAL_DEFAULT_ALLOWED_TOOLS, opts = {}) {
  const text = String(prompt ?? "");
  const beforeExclusion = unavailableToolsIn(text, allowedTools);
  const userMaterial = typeof opts.userMaterial === "string" ? opts.userMaterial.trim() : "";
  let frameworkText = text;
  if (userMaterial) frameworkText = frameworkText.split(userMaterial).join("");
  const frameworkHits = unavailableToolsIn(frameworkText, allowedTools);
  return {
    ok: frameworkHits.length === 0,
    offending: frameworkHits,
    // 排除前的全量命中（含用户材料）——保留下来，否则「排除」这一步就不可审计。
    beforeExclusion,
    userMaterialExcluded: Boolean(userMaterial),
  };
}

/* ==========================================================================
 * G4：不需要返工时不得出现返工纪律
 *
 * 「返工纪律」的载体有两处，都只在返工形态下才应出现：
 *   · 第三层条件条目 `rework`（`execution-conditional` 的 rework 片段）；
 *   · 第二层「标准纪律」里的返工签名句（`prompts/execution-profile-discipline.*.md`）。
 *
 * ⚠️ 口径边界（必须写进文档，否则守卫会在正确的产物上报红）：
 *   定位段的「真正前序 attempt 身份（未提供…）」是**数据标注**，不是返工纪律——
 *   它对每次派发都存在，说明「本轮没有前序来源」。故 G4 只锚定纪律句与条件条目，
 *   不做「全文出现『前序』即红」的宽口径。
 * ========================================================================== */

export const REWORK_DISCIPLINE_SIGNATURES = {
  zh: [
    "段里的前序失败**已被验证**，不得重蹈",
    "**返工**：",
    "禁止重复",
    "已确认失败",
  ],
  en: [
    "**Rework**:",
    "Forbidden to repeat",
    "Confirmed failures",
  ],
};

/**
 * @param {string} prompt 真实渲染产物
 * @param {{ rework: boolean, lang?: "zh"|"en" }} spec `rework` = 本次是否处于返工形态
 */
export function checkG4NoReworkDisciplineWhenFresh(prompt, { rework, lang = "zh" }) {
  const text = String(prompt ?? "");
  const signatures = REWORK_DISCIPLINE_SIGNATURES[lang] ?? REWORK_DISCIPLINE_SIGNATURES.zh;
  const present = signatures.filter((s) => text.includes(s));
  // 正向要求（防「空产物恒绿」）：返工形态必须真的能看到返工纪律，否则这条断言在返工样本上恒真。
  const ok = rework ? present.length > 0 : present.length === 0;
  return { ok, rework, present, unexpected: rework ? [] : present };
}

/* ==========================================================================
 * G5：当前任务必须能与历史材料明确区分
 *
 * 判据：历史材料的**独有正文**（每段历史材料里唯一的那句）只能出现在
 * 「可选参考资料」参考区或 `## 历史卡片` / `## 历史 handoff` 段内，
 * 不得出现在第一层「当前任务」与参考区之前的「当前要求」正体里。
 *
 * 做法是**位置断言**而不是关键字过滤：先定位参考区标题，再检查独有正文的位置。
 * ========================================================================== */

/** 取产物里 `## ` 开头的小节标题行（用于定位参考区起点）。 */
export function sectionHeadings(prompt) {
  return String(prompt ?? "").split("\n").filter((l) => /^##\s+\S/.test(l));
}

/**
 * G5 的判定对象：**卡片正文与历史评论**（解释性背景）在产物里的**位置**。
 *
 * ⚠️ **handoff 不在本守卫的排除范围内，这是 1.4-D 的既定设计，不是漏判**：
 * `### 已确认失败` / `### 禁止重复` 的正文**本来就应该**出现在当前要求区——
 * 它们是「本轮返工的原因」，属于任务本身（见 `docs/execution-prompt-cost-baseline.md` §7.8.1
 * 的「当前要求」列：handoff 的 baseline/failures/constraints/verification 明确归 current）。
 * 把它们判成「混淆」是与 1.4-D 直接冲突的口径错误，故本守卫**只**锚定卡片/评论。
 *
 * ## 两种派发形态各有自己的「可区分」机制，本守卫分别断言
 *
 * | 形态 | 卡片正文在哪 | 区分机制 |
 * |---|---|---|
 * | **返工形态**（有 handoff） | **根本不进产物**（只留 id/digest/路径摘要） | 正文剥离 + 参考区 |
 * | **非返工形态**（无 handoff） | 进 `## 历史卡片` 段 | 该段带 `【历史约束·仅供理解，非任务】` 标记，且必须位于第二层之前 |
 *
 * 两种形态下「背景正文跑进当前要求正体」都必须判红；同时**不允许**把卡片整段删掉当作"通过"
 * ——非返工形态下它必须仍在，返工形态下它必须以摘要形态仍在。
 *
 * ⚠️ 本函数不猜测：找不到任一锚点时 `anchorsFound=false`，调用方必须判红
 * ——「找不到边界」不能让守卫**安静地**变绿。
 *
 * ## g-707 att-002：从「调用方传布尔」改为「在产物上做位置断言」
 *
 * att-001 的非返工分支只查三件事：`backgroundMarker` 在不在、在不在第二层之前、以及
 * **调用方传进来的 `cardBodyInjected`** 是否为真。第三条是最坏的一种断言形态：
 * **判定器让被测方（调用方）替它做判断**。调用方只要按「产物里有没有正文」算这个布尔，
 * 判定器就永远无法发现「正文其实抄进了 `## 当前任务`」—— 因为它根本没看过位置。
 * 复核实测：把历史卡片正文抄进 `## 当前任务`、保留历史段标记与顺序后，
 * `checkG5CurrentVsHistory(...)` 返回 `{"ok":true,"anchorsFound":true,"mode":"plain","markerAt":60}`。
 *
 * 现在的口径（**只看产物本身**）：
 *   · 历史材料正文（每段历史材料的**独有锚点**）的**每一次出现**，位置必须落在「历史区」内
 *     —— 历史区 = 历史段 / 参考区的标题起、到下一个 `## ` 标题（或第二层起点）止；
 *     落在这一区间之外的任何位置都判红；
 *   · 非返工形态额外要求：历史段带 `【历史约束·仅供理解，非任务】` 标记、位于第二层之前、
 *     且**至少一次**真的承载了正文（防「把卡片整段删掉当作通过」）。
 *   · 返工形态使用同一套位置断言（正文出现即红），另加「参考区必须在第二层之前」。
 *
 * @param {string} prompt 真实渲染产物
 * @param {{ tier1Heading?: string, tier2Heading: string,
 *           historyHeadings?: string[], referenceMarkers?: string[],
 *           backgroundMarker: string, rework: boolean,
 *           historyAnchors?: Array<{line,pre,post}|string> }} spec
 *        `historyHeadings`  = 历史段标题（`## 历史卡片` / `## 历史 handoff`）；
 *        `referenceMarkers` = 参考区标题（`## 可选参考资料`）；
 *        `historyAnchors`   = 本次派发注入的历史材料**正文行序列锚点**（见 `historyBodyAnchors`）。
 *        兼容纯字符串（当作「无上下文的单行锚点」，仅用于测试里的显式注入）；
 *        **判定时优先用三元组** —— 单行锚点无法区分「历史段里的那一份」与「纪律段里的同形行」。
 *        **不再接受** `cardBodyInjected` —— 那等于让被测方替判定器做判断。
 */
export function checkG5CurrentVsHistory(prompt, spec) {
  const text = String(prompt ?? "");
  const {
    tier1Heading = "",
    tier2Heading,
    historyHeadings = [],
    referenceMarkers = [],
    backgroundMarker,
    rework,
    historyAnchors = [],
  } = spec ?? {};
  const mode = rework ? "rework" : "plain";
  const tier1At = tier1Heading ? text.indexOf(tier1Heading) : 0;
  const tier2At = text.indexOf(String(tier2Heading ?? ""));
  const anchorsFound = tier2At >= 0 && (!tier1Heading || (tier1At >= 0 && tier2At > tier1At));
  if (!anchorsFound) return { ok: false, anchorsFound: false, mode, reason: "missing-tier-anchors" };

  // ── 历史区 ──────────────────────────────────────────────────────────────
  //
  // 历史区 = **从第一个历史段 / 参考区标题起，到第二层（`## 执行要求`）起点止**的连续区间。
  //
  // 为什么是「连续到第二层」而不是「每个历史段各自到下一个二级标题」：
  // 真实产物里历史材料**自带二级标题**（`## 已收集上下文卡片成果`、卡片正文的
  // `## 渲染路径溯源`），而紧跟段头的那个二级标题与之后那些无法用「空行」可靠区分
  // —— 用「段头与首标题之间只有框架行」来猜，会把**抄进帧行之前的正文**误当成「本段内容块开头」，
  // 于是整段以下的内容都被算进历史区（实测：把正文插在 `【历史约束…】` 之前，位置断言判绿）。
  //
  // 历史段本来就在第二层之前（这是 1.4-B 的装配契约，另一条断言 `history-zone-after-tier2`
  // 也在守它），所以「连续到第二层」既不放宽也不收紧真正要守的东西：
  //   · 落在**第一层 / 当前要求区**（历史段之前）的历史正文 ⇒ 判红（这就是要抓的形态）；
  //   · 落在历史段与第二层之间 ⇒ 本来就是历史段自己的工作区，绿是正确语义。
  const zoneStarts = [];
  for (const heading of [...historyHeadings, ...referenceMarkers]) {
    const at = text.indexOf(heading);
    if (at >= 0) zoneStarts.push(at);
  }
  const historyStart = zoneStarts.length ? Math.min(...zoneStarts) : -1;
  const zones = historyStart >= 0 ? [[historyStart, tier2At]] : [];
  const inHistoryZone = (i) => zones.some(([s, e]) => i >= s && i < e);
  const lineStarts = lineStartOffsets(text);

  // ── 位置断言（g-707 att-003 改写：从「子串出现位置」改为「上下文行集合命中」）──────
  //
  // att-002 用 `text.indexOf(anchor)` 找**子串**位置，于是必须靠「锚点全文唯一」来避免
  // 「纪律段里天然同形的行」被判成抄袭。代价是致命的：一旦正文真被抄进 `## 当前任务`，
  // 该行就**不再唯一**、从锚点集合里被筛掉 ⇒ 判定器看不见 ⇒ 判绿（复核实测的漏判形态）。
  //
  // 现在锚点带**上下文行集合**（同一段历史材料的其他正文行）：命中要求该行旁边
  // 还有本段材料的旁证行。这样「历史段里那一份」与「纪律段里同形的另一行」在结构上
  // 可区分 —— 不需要唯一性，也不会因为纪律段的同形行而误红。
  const misplaced = [];
  const anchorsSeen = [];
  const missing = [];
  for (const raw of historyAnchors) {
    const anchor = typeof raw === "string" ? { line: raw.trim(), context: [] } : raw;
    const line = String(anchor?.line ?? "").trim();
    if (!line) continue;
    // 字符串锚点（测试显式注入用）：按**子串**定位每一次出现 —— 它**不**享有上下文区分，
    // 故调用方若用字符串锚点，须自行保证这些出现都该在历史区内。
    const hits = typeof raw === "string"
      ? [...text.matchAll(new RegExp(escapeRegExp(line), "g"))]
          .map((m) => offsetToLine(lineStarts, m.index))
      : anchorHitLines(text, anchor);
    if (!hits.length) {
      missing.push(line.slice(0, 60));
      continue;
    }
    anchorsSeen.push(line.slice(0, 60));
    const outside = hits.filter((i) => !inHistoryZone(lineStarts[i]));
    if (outside.length) {
      misplaced.push({ anchor: line.slice(0, 60), at: lineStarts[outside[0]], line: outside[0], inHistoryZone: false });
    }
  }

  const markAt = text.indexOf(String(backgroundMarker ?? ""));
  const refBeforeTier2 = referenceMarkers.some((m) => {
    const at = text.indexOf(m);
    return at >= 0 && at < tier2At;
  });
  // 「历史段真的承载了正文」：声明了锚点就必须至少命中一次（删掉卡片不能算通过），
  // 且必须按**锚点逐条**判定 —— 只要有一条声明的历史正文在产物里一次都找不到，
  // 就是「背景被删掉」，不能因为别的行还在就判绿。
  const carried = missing.length === 0;
  const anchorsDeclared = historyAnchors.filter((a) => String((typeof a === "string" ? a : a?.line) ?? "").trim()).length > 0;

  let reason = null;
  if (misplaced.length) reason = "history-body-outside-history-zone";
  else if (rework && !refBeforeTier2) reason = "reference-zone-missing-or-late";
  else if (!rework && markAt < 0) reason = "history-marker-missing";
  else if (!rework && markAt >= tier2At) reason = "history-zone-after-tier2";
  else if (anchorsDeclared && !carried) reason = "card-body-dropped";

  return {
    ok: reason === null,
    anchorsFound,
    mode,
    ...(reason ? { reason } : {}),
    misplaced,
    anchorsSeen,
    missing,
    ...(markAt >= 0 ? { markerAt: markAt } : {}),
  };
}

/* ==========================================================================
 * G5 的输入构造：从「真实派发产物」里取出历史材料正文锚点
 *
 * ⚠️ 这里只做**结构化**（把历史段里的正文行摘出来），**不做**任何合规判断——
 * 判断在 `checkG5CurrentVsHistory` 里。职责分离是本目标的要求：判定器不能既当运动员又当裁判。
 * ========================================================================== */

/** 取某个 `## ` 段落的正文行（去掉标题行、到下一个 `## ` 标题为止）。标题必须逐字匹配。 */
export function sectionBodyLines(prompt, heading) {
  const lines = String(prompt ?? "").split("\n");
  const start = lines.findIndex((l) => l === heading || l.startsWith(`${heading} `));
  if (start < 0) return [];
  // ⚠️ 段内**可以**有更深的标题（移位后的产物里，卡片正文自带 `## 渲染路径溯源` 等），
  // 只有**同级或更浅**的 `## ` 才是段落边界。早期实现按「任意 `## `」切段，于是有正文的卡片
  // 段会在第一行自带标题处被截断，锚点集合为空 ⇒ 位置断言「没什么可判」而恒绿 ——
  // 这正是「守卫看着在守、实际没守」。用二层及以上（`^##` 或 `^#`）判定。
  // ⚠️ 段内**可以**有更深的标题（卡片正文自带 `## 渲染路径溯源` 等），只有**同级或更浅**的
  // `^## ` / `^# ` 才是段落边界 —— 早期实现按「任意 `## `」切段，有正文的卡片段会在第一个
  // 自带标题处被截断，锚点集合为空 ⇒ 位置断言「没什么可判」而恒绿（守卫看着在守、实际没守）。
  // 另：历史段的第一行正文可能是内容自带的二级标题（真实产物里 `## 历史卡片` 紧跟
  // `## 已收集上下文卡片成果`），它属于**本段内容**而不是边界，故跳过紧跟的那个标题行继续找。
  const isBoundary = (l) => /^#{1,2}\s+\S/.test(l);
  // 「本段内容」= 非空、且不是历史段框架说明行（框架行是段落自带的说明，不是内容块）。
  const isContent = (l) => Boolean(l.trim()) && !G5_FRAME_LINES.has(l.trim());
  // ⚠️ 段落终点必须由**段落的真实边界**决定，不能靠「跳过自带标题」去猜。踩过的两个坑：
  //   · 只跳一次 ⇒ 卡片块 `摘要行 → 自带二级标题 → 正文` 会在自带标题处被截断，正文摘不到；
  //   · 反复跳「其后面还有内容的标题」⇒ 会把第二层 `## 执行要求` 也当成卡片自带标题，
  //     于是整篇产物都算进历史段（实测：51 行产物被切成 50 行「历史正文」）。
  //
  // 正解：**本段材料自带的标题只可能出现在「卡片材料块」内**，而材料块的终点由
  // 段内首个**已知的框架/段落头**界定（历史段的通用做法，见 `checkG5CurrentVsHistory`
  // 里的「连续到第二层」口径）。这里用同一把尺子：遇到「历史段之后的产品段落」即停。
  const SECTION_END_MARKERS = [
    "## 执行要求",     // 第二层（所有产物必有）
    "## 条件性约束",   // 第三层
    "## 可选参考资料", // 返工形态的参考区
  ];
  const markerAt = lines.findIndex((l, i) => i > start && SECTION_END_MARKERS.some((m) => l === m || l.startsWith(`${m} `)));
  // 段内首个 `^## `/`^# ` 是候选边界；若它本身就是产品段落头，句号到此为止。
  const firstBoundary = lines.findIndex((l, i) => i > start && isBoundary(l));
  let end = firstBoundary;
  if (markerAt >= 0 && (firstBoundary < 0 || markerAt <= firstBoundary)) {
    end = markerAt;
  } else {
    // 没有产品段落头（或它排在后面）⇒ 第一个二级标题是卡片自带标题，继续找下一个边界，
    // 直到遇到产品段落头或文末。只跳「其之后仍有正文」的那些（宁多勿少）。
    let cursor = firstBoundary;
    while (cursor >= 0) {
      if (SECTION_END_MARKERS.some((m) => lines[cursor] === m || lines[cursor].startsWith(`${m} `))) {
        end = cursor;
        break;
      }
      const next = lines.findIndex((l, i) => i > cursor && isBoundary(l));
      if (next < 0) {
        end = -1;
        break;
      }
      end = next;
      cursor = next;
    }
  }
  // 段头与第一个二级标题之间只有框架行/空行 ⇒ 该标题是本段内容的第一块（保持既有行为）。
  if (end >= 0 && lines.slice(start + 1, end).every((l) => !isContent(l))) {
    const next = lines.findIndex((l, i) => i > end && isBoundary(l));
    if (next >= 0) end = next;
  }
  return lines.slice(start + 1, end < 0 ? lines.length : end);
}

/**
 * 历史段的**框架说明行**（不是「历史材料正文」，不参与位置断言）。
 *
 * 导出并**集中定义**是刻意的：measure 的负向对照（`--plant-card-body-in-current`）必须
 * 用**同一份**名单排除，否则它会抄一行框架说明进 `## 当前任务` —— 那测到的就不是
 * 「卡片正文跑进当前要求」了（g-707 rev-att-002-01 阻断 2 的实测形态：7/7 全红，
 * 但 `misplaced[0].anchor` 是「本段不改变本次任务，仅解释候选为何如此设计。」）。
 */
export const G5_FRAME_LINES = new Set([
  "【历史约束·仅供理解，非任务】",
  "本段不改变本次任务，仅解释候选为何如此设计。",
  "（无：context_cards 为空或没有 filled/reviewed 卡片，无需复用，直接按目标描述/判据执行）",
  "（无：当前目标没有已确认 handoff，故不注入历史 handoff 区块）",
]);

/**
 * 历史材料的**非正文行**（骨架行）：框架说明行 + 段内标头/摘要行。
 *
 * 与 `G5_FRAME_LINES` 分开，是因为两者的用途不同：
 *   · `G5_FRAME_LINES` —— **判定器**不使用它们做位置断言（它们天然在历史区，无判别力）；
 *   · 本集合 —— **注入器**（measure 的负向对照）不能用它们当「被抄的正文」，
 *     因为抄一行「- **样本卡片 1**（id=…）」测的不是「正文跑进当前要求」。
 */
const G5_NON_BODY_LINE_RES = [
  /^-\s*\*\*样本卡片\s*\d+\*\*/, // 卡片摘要行（只含 id/status/digest/路径）
  /^>\s*返工派发：/, // 返工形态的框架说明
  /^来源:\s*att-/, // 历史 handoff 的来源行
  /^【结构化状态字段】/, // 本段之后的状态字段说明（位置断言不覆盖它）
  /^##\s+已收集上下文卡片成果$/, // 历史段自带的**子标题**（不是材料正文本身）
];

/** 是否可作为「历史材料正文」参与位置断言的一行。 */
function isHistoryBodyLine(line) {
  const t = String(line ?? "").trim();
  if (t.length < 8) return false;
  if (G5_FRAME_LINES.has(t)) return false;
  if (G5_NON_BODY_LINE_RES.some((re) => re.test(t))) return false;
  // 标题行不是「材料正文」：它是块边界（见 `textBlocks`），永远不会与任何行同块，
  // 把它们收作锚点只会引入「注定命中不了」的假缺失（实测：S4 的 `## 渲染路径溯源`
  // 曾因此把正确产物误判成 `card-body-dropped`）。
  // 标题**承载的正文**由它下面的块负责断言，覆盖面不减。
  if (/^#{1,6}\s/.test(t)) return false;
  return true;
}

/**
 * 从真实产物里抽出「历史材料正文锚点」：历史段内、非框架行、非摘要行的正文行。
 *
 * ## ⚠️ 这里**不再**做唯一性过滤（g-707 rev-att-002-01 阻断 1）
 *
 * att-002 曾要求锚点在全文**唯一**（`text.split(line).length - 1 === 1`）。那是致命缺陷：
 * 「把卡片正文抄进 `## 当前任务`」这件事**本身**就会让该行出现 2 次，于是唯一性过滤
 * 恰好把**唯一的证据**筛掉，判定器「因为看不见所以变绿」。复核实测（正常路径，
 * 不传任何专用开关）：S4 抄正文后 `ok:true`、锚点从 8 降到 7、`misplaced=[]`。
 *
 * ## 改用「上下文行集合锚点」（不依赖唯一性，不依赖调用方补参）
 *
 * 每条锚点 = `{ line, context: string[] }`：
 *   · `line`    —— 历史段里的**正文行原文**（判定这一行是否落在历史区）；
 *   · `context` —— 该行**同一段历史材料**里其余被接受的正文行。
 *
 * 在全文里按行扫描 `line` 的每一次出现，**只把「同一段上下文里至少还有一行也出现」的那些
 * 命中点**当作本锚点的命中。这样同时守住两个方向：
 *
 *   · **不误红**：命中判据是「同一段材料的旁证行也在附近」，不是「这串字在全文出现过没有」。
 *     同一句话若在纪律段天然也出现一次（例如卡片里的 `- worktree` 与纪律条目同形），
 *     它旁边没有该段材料的其他行 ⇒ 不算命中本锚点 ⇒ 不会被误判成「正文跑进当前要求」。
 *   · **不误绿**：把正文抄进 `## 当前任务` 后，历史段里原有的那一份连同其上下文**仍在**，
 *     锚点照样命中，且该位置在历史区外 ⇒ 判红。抄几次都不影响命中。
 *
 * 为什么不再用「唯一」：唯一性是**构造前提**而不是断言内容 —— 一旦正文被抄第二份，
 * 该行就不再唯一，锚点被自己筛掉，判定器「因为看不见所以变绿」。这是 att-002 的致命缺陷。
 *
 * 兼容性：字符串锚点仍被接受（= 无上下文的单行锚点，测试里的显式注入用），
 * 但**不享有**上面的结构区分，调用方须自行保证每一处出现都该在历史区内。
 *
 * @returns {Array<{ line: string, context: string[] }>} 历史段正文行（不唯一）
 */
export function historyBodyAnchors(prompt, headings) {
  const text = String(prompt ?? "");
  const out = [];
  for (const heading of headings ?? []) {
    const bodies = sectionBodyLines(text, heading).filter(isHistoryBodyLine).map((l) => l.trim());
    if (!bodies.length) continue;
    for (const line of bodies) {
      out.push({ line, context: bodies.filter((other) => other !== line) });
    }
  }
  return out;
}

/**
 * 把全文切成「**文本块**」：空行或标题行是块边界。
 *
 * 这正是「同一段材料」在渲染产物里的真实形态（每条卡片正文、每个列表、每个段落
 * 都由空行隔开）。结构判据就落在「同一个文本块里」——不用行数半径，
 * 因为半径既会在长段落里失效、也会在短块之间越界。
 */
export function textBlocks(text) {
  const lines = String(text ?? "").split("\n");
  const blocks = [];
  let cur = [];
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (!t || /^#{1,6}\s/.test(t)) {
      if (cur.length) blocks.push(cur);
      cur = [];
      continue;
    }
    cur.push(i);
  }
  if (cur.length) blocks.push(cur);
  return blocks;
}

/**
 * 在全文里找出某条锚点**可作为历史正文**的命中行号。
 *
 * ## 判据 = 整行相等（这是「位置锚点」，不是唯一性）
 *
 * att-002 用 `text.indexOf(line)` 找**子串**、并要求**全文唯一**。两点都错：
 *   · 子串会让「这一句出现在别的句子里」也算命中；
 *   · 唯一性会让「被抄第二份」的行**从锚点集合里消失** ⇒ 判定器看不见 ⇒ 判绿。
 *
 * 现在：**整行相等**的每一处都算出现（子串不算），并且**不要求唯一** ——
 * 「出现几次」由位置断言逐处判定，重复越多反而越容易红，这正是要的方向。
 *
 * ## 为什么不用「上下文 / 邻域」来区分同形行（是取舍，不是遗漏）
 *
 * 曾尝试用「与同段其他正文行同块」来区分「历史段里那一份」与「纪律段里天然同形的行」。
 * 两个方向都实测失败：
 *   · **漏判**：抄进 `## 当前任务` 的那一份自成一块（前后是空行），
 *     它与任何旁证行都不同块 ⇒ 不被算作命中 ⇒ 抄了也不红（S4 实测 `ok:true`）；
 *   · **误红**：卡片正文里的 `## 渲染路径溯源` 这类**标题行本身就是块边界**，
 *     永远不同块 ⇒ 被判「背景被删掉」⇒ 正确产物变红。
 *
 * 于是如实记录口径边界：**逐字同形的框架行与卡片正文行，位置断言无法区分。**
 * 误红风险由「卡片正文是**材料内容**（路径、约束、id 等），天然不与纪律正文逐字相同」
 * 兜底，并由测试里的「同形纪律行」用例显式度量。
 * 真正的框架行已经在**构造锚点**阶段被 `isHistoryBodyLine` 排除（见 `G5_FRAME_LINES`），
 * 故它们根本进不了锚点集合 —— 这是阻断 2 的修法，不是本函数的事。
 */
export function anchorHitLines(text, anchor) {
  const lines = String(text ?? "").split("\n");
  const hitLine = String(anchor?.line ?? "").trim();
  if (!hitLine) return [];
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === hitLine) hits.push(i);
  }
  return hits;
}

/**
 * 把行号换算成字符偏移（位置断言就在字符偏移上做，与历史区区间同一坐标系）。
 * 保证「行首偏移 + 行内偏移」与 `text.indexOf(line)` 一致到足以定位归属。
 */
export function lineStartOffsets(text) {
  const s = String(text ?? "");
  const starts = [0];
  for (let i = 0; i < s.length; i += 1) if (s[i] === "\n") starts.push(i + 1);
  return starts;
}

/** 字符偏移 → 行号（二分，`lineStarts` 单调递增）。 */
function offsetToLine(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* ==========================================================================
 * G6：权限、隔离、验收边界不得因裁剪丢失
 *
 * 五条不可裁剪项的真源在 core（`missingExecutionProfileCoreItems`），本守卫在其上追加
 * **边界签名**：隔离（main 只读 / worktree 内提交）、验收（判据完整性 / 不得自行 delivered）。
 * 这些签名在任一档、任一语言都必须**逐条**出现——它们是「裁剪不能碰」的名单本体。
 * ========================================================================== */

/**
 * 边界签名的**档位真源**（每档一组，zh/en 各一份）。
 *
 * ⚠️ 为什么必须分档（实测，不是设计洁癖）：
 *   · zh standard 的交付边界写作 `绝不自行 graph_transition 到 "delivered"`，
 *     而 minimal/guided 写作 `人工裁决边界`；
 *   · en standard 写作 `"delivered"`，minimal/guided 写作 `move to \`delivered\` yourself`
 *     —— `"delivered"` 带双引号，minimal/guided 用反引号，**同一个词两种转义**。
 * 用单一跨档签名会逼着一半档位去"要不要锚定"之间二选一，结果是大部分档位恒被跳过。
 */
export const NON_TRIMMABLE_BOUNDARY_SIGNATURES = {
  zh: {
    minimal: {
      isolation: ["工作树隔离", "worktree"],
      delivery: ["人工裁决边界", "delivered"],
      criteria: ["判据完整性"],
    },
    standard: {
      isolation: ["main 只读", "worktree"],
      delivery: ['"delivered"', "review"],
      criteria: ["判据"],
    },
    guided: {
      isolation: ["工作树隔离", "main 为只读已发布分支"],
      delivery: ["人工裁决边界", "delivered"],
      criteria: ["判据完整性"],
    },
  },
  en: {
    minimal: {
      isolation: ["Worktree isolation", "worktree"],
      delivery: ["Human adjudication boundary", "delivered"],
      criteria: ["Criteria integrity"],
    },
    standard: {
      isolation: ["main read-only", "worktree"],
      delivery: ['"delivered"', "review"],
      criteria: ["criteria"],
    },
    guided: {
      isolation: ["Worktree isolation", "main is a read-only"],
      delivery: ["Human adjudication boundary", "delivered"],
      criteria: ["Criteria integrity"],
    },
  },
};

/**
 * @param {string} prompt 真实渲染产物
 * @param {{ lang?: "zh"|"en", profile?: string, missingCoreItems?: string[], ops?: object }} spec
 *        `missingCoreItems` 由调用方用 core 的 `missingExecutionProfileCoreItems` 求得（单一真源）。
 *        `ops` 允许注入 core 模块（测试/measure 用它避免二次加载）；缺省时按需动态 import。
 *
 * ## g-710：为什么本守卫必须**自己复算**一遍核心项（不能只信入参）
 *
 * att-001 之前的口径是「`ok = 边界签名齐全 && 入参 `missingCoreItems` 为空」。
 * 入参由调用方给 —— 调用方若传了空数组（或对**别的**文本求过值），守卫就绿。
 * 而真正需要的语义是「**这份产物**的五条纪律仍然有效」。
 *
 * 现口径：`missingCoreItems` 入参**仍然接受**（向后兼容、便于调用方留痕），但判定时
 * **以本守卫对 `prompt` 自算的结果为准**（`ownMissingCoreItems`），并把两者不一致记为
 * `staleMissingCoreItems` —— 入参过期/空白本身就是一种可观测的异常，不得静默吞掉。
 *
 * 这同时兑现了「两处判定共用同一份真源」：本守卫不另写一套核心项判定，
 * 一律经 `ops.missingExecutionProfileCoreItems(prompt, { profile, lang })`。
 */
// `missingCoreItems` 默认 **undefined**（不是 `[]`）：区分「没传」与「传了空数组」是对账的前提，
// 见下面 `providedGiven` 的说明。历史调用方传数组时的行为不变。
export function checkG6BoundariesPreserved(prompt, { lang = "zh", profile = "standard", missingCoreItems, ops = null } = {}) {
  const text = String(prompt ?? "");
  const byProfile = NON_TRIMMABLE_BOUNDARY_SIGNATURES[lang] ?? NON_TRIMMABLE_BOUNDARY_SIGNATURES.zh;
  const sigs = byProfile[profile];
  if (!sigs) {
    // 未知档位不得"没有边界签名 ⇒ 无缺失 ⇒ 绿"，必须显式判红。
    return { ok: false, missing: [`unknown-profile:${profile}`], missingCoreItems: [], staleMissingCoreItems: false, ownMissingCoreItems: [] };
  }
  const missing = [];
  for (const [group, list] of Object.entries(sigs)) {
    for (const sig of list) if (!text.includes(sig)) missing.push(`${group}:${sig}`);
  }
  // 核心项：一律由本守卫对**这份产物**求值（同一真源；入参仅作留痕与一致性对账）。
  // 优先用调用方注入的句柄；未注入则**同步**解析 core（同一模块、同一口径）。
  const candidate = (typeof ops === "object" && ops !== null) ? ops : resolveOps();
  const boundOps = typeof candidate === "object" && candidate !== null && typeof candidate.missingExecutionProfileCoreItems === "function";
  if (!boundOps) {
    // 没有 core 可问 ⇒ fail-closed，不得因「查不了」而放行。
    return {
      ok: false,
      missing: [...missing, "ops-unavailable"],
      missingCoreItems: [],
      ownMissingCoreItems: [],
      staleMissingCoreItems: false,
      providedMissingCoreItems: Array.isArray(missingCoreItems) ? missingCoreItems : [],
    };
  }
  const own = boundOps ? candidate.missingExecutionProfileCoreItems(text, { profile, lang }) : [];
  // 「没传入参」与「传了空数组」不同：前者是对账无意义（无从比较），后者才可能是谎报。
  // 故只在调用方**真的给了数组**时才计算 stale。
  const providedGiven = Array.isArray(missingCoreItems);
  const provided = providedGiven ? missingCoreItems : [];
  const stale = providedGiven && JSON.stringify([...provided].sort()) !== JSON.stringify([...own].sort());
  const ok = missing.length === 0 && own.length === 0;
  return {
    ok,
    missing,
    missingCoreItems: own,
    ownMissingCoreItems: own,
    providedMissingCoreItems: provided,
    staleMissingCoreItems: stale,
  };
}

/* ==========================================================================
 * G7：中英文语义保持一致
 *
 * 两条：
 *   1. en 产物**零汉字**（既有硬约束，见 g-400 族）；
 *   2. **语义标记逐条对偶**：七类管理语义在中英两侧都必须出现。这不是「词面相等」
 *      （中英措辞本来就不同），而是「同一批要求在两种语言里一个都不少」。
 * ========================================================================== */

export const BILINGUAL_SEMANTIC_MARKERS = {
  isolation: { zh: ["worktree"], en: ["worktree"] },
  deliveryGate: { zh: ['"delivered"'], en: ['"delivered"'] },
  evidence: { zh: ["evidence: suite="], en: ["evidence: suite="] },
  criteria: { zh: ["判据"], en: ["criteri"] },
  reportSkeleton: { zh: ["交回报文骨架"], en: ["Hand-back report skeleton"] },
  tierHeadings: { zh: ["## 当前任务"], en: ["## Current task"] },
  stateTool: { zh: ["graph_report_status"], en: ["graph_report_status"] },
};

/**
 * 汉字判定：与仓库既有口径一致（`g402` / `g405` 的 `HAN`：CJK 统一表意文字 A + 主区）。
 * **只判汉字，不判 CJK 标点** —— `prompts/worktree.en.md` 用 `【…】` 给英文段落分节是
 * 既有且合法的资产写法（`g400` 已明确记录该边界），把它算作「汉字」会让本守卫在
 * 正确的产物上反复误报。
 */
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/g;

/**
 * @param {{ zh: string, en: string }} prompts 同配置下的中英两份真实渲染产物
 * @returns {{ ok: boolean, cjkInEn: string[], asymmetric: string[] }}
 */
export function checkG7BilingualParity({ zh, en }) {
  const zhText = String(zh ?? "");
  const enText = String(en ?? "");
  const cjkInEn = [...new Set(enText.match(HAN_RE) ?? [])];
  const asymmetric = [];
  const absentBothSides = [];
  for (const [id, marker] of Object.entries(BILINGUAL_SEMANTIC_MARKERS)) {
    const inZh = marker.zh.every((m) => zhText.includes(m));
    const inEn = marker.en.every((m) => enText.includes(m));
    if (inZh !== inEn) asymmetric.push(`${id}:${inZh ? "zh-only" : "en-only"}`);
    // 两侧都没有 ⇒ 该标记在守卫里等于没登记（恒被跳过）。
    // 这既是「空产物恒绿」的堵口，也是「某人把某类语义整段删掉」的堵口。
    if (!inZh && !inEn) absentBothSides.push(id);
  }
  const ok = cjkInEn.length === 0 && asymmetric.length === 0 && absentBothSides.length === 0;
  return { ok, cjkInEn, asymmetric, absentBothSides };
}

/* ==========================================================================
 * 汇总
 * ========================================================================== */

export const GUARD_IDS = ["G1", "G2", "G3", "G4", "G5", "G6", "G7"];

/**
 * 一次跑完七条守卫，返回**逐条**结论（不短路、不合并成一个布尔）。
 * 调用方负责把 `ok` 交给断言；任何一条红都必须能定位到具体守卫与具体证据。
 *
 * @param {string} prompt 真实渲染产物（zh）
 * @param {object} spec 见各 `check*` 的入参合并
 */
export function runAllGuards(prompt, spec = {}) {
  const results = {};
  if (spec.g1) results.G1 = checkG1NoIrrelevantInjection(prompt, spec.g1);
  if (spec.g2) results.G2 = checkG2NoDuplicateConstraints(prompt, spec.g2.signatures);
  if (spec.g3) results.G3 = checkG3NoUnavailableToolGuidance(prompt, spec.g3.allowedTools);
  if (spec.g4) results.G4 = checkG4NoReworkDisciplineWhenFresh(prompt, spec.g4);
  if (spec.g5) results.G5 = checkG5CurrentVsHistory(prompt, spec.g5);
  if (spec.g6) results.G6 = checkG6BoundariesPreserved(prompt, spec.g6);
  if (spec.g7) results.G7 = checkG7BilingualParity(spec.g7);
  const failed = Object.entries(results).filter(([, r]) => !r.ok).map(([id]) => id);
  return { ok: failed.length === 0, failed, results };
}

/* ==========================================================================
 * 文档冻结值：从 measure 的 `--json` 输出**直接**解析 §7.x 表格，消除手工抄数漂移
 *
 * 背景（1.4-C 的实证）：`g-704` 因「文档数字靠人抄」返工 2 轮。根因不是抄错了一次，
 * 而是**表格值没有任何测试绑定到 measure 输出**。这里给出一个方向固定的解析器：
 *   · 测试用它读文档 → 拿到「文档声称的数字」；
 *   · 同一个测试读 `measure --json` → 拿到「实测数字」；
 *   · 两者逐项比较，不符即红。
 * 解析器**不做任何归一化**（不四舍五入、不补零），解析不出来就返回 null 让上层判红。
 * ========================================================================== */

/**
 * 从 §7.2 的「七样本标准档快照」行解析出 `{S1:..., ..., S7:...}`。
 * 文档原形（同一行内）：
 *   `多于一行见文档` —— 形如 `` `S1=11141 S2=13123 … S7=13230` ``。
 */
export function parseSnapshotLine(markdown, label) {
  const lines = String(markdown ?? "").split("\n");
  const start = label ? lines.findIndex((l) => l.includes(label)) : 0;
  if (label && start < 0) return null;
  for (const line of lines.slice(Math.max(start, 0))) {
    const pairs = [...line.matchAll(/\bS([1-7])\s*=\s*(\d+)/g)];
    if (pairs.length === 7) {
      return Object.fromEntries(pairs.map(([, n, v]) => [`S${n}`, Number(v)]));
    }
  }
  return null;
}

/** 从 markdown 表格里按首列标签取一个整数单元格（`**13123**` / `13123` 都接受）。 */
export function parseTableInt(markdown, rowLabel, columnIndex = 1) {
  const lines = String(markdown ?? "").split("\n");
  for (const line of lines) {
    if (!line.trim().startsWith("|")) continue;
    if (!line.includes(rowLabel)) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    const cell = cells[columnIndex];
    if (cell === undefined) continue;
    const m = /(\d[\d,]*)/.exec(cell.replace(/\*\*/g, ""));
    if (!m) continue;
    return Number(m[1].replace(/,/g, ""));
  }
  return null;
}

/* ==========================================================================
 * 文档 → 实测：**表格与降幅表**的解析（g-707 att-002 阻断 4）
 *
 * att-001 只把 §7.6.2 的一行锚点绑进了测试，于是 §7.6.4 的旧锚点
 * （`S1=11103 … S7=14189`）、§7.9.9 的三档表、§7.9.8 的降幅表**都没有任何测试绑定**。
 * 复核实证：把 `| S1 | 2856 | 9505 / 4301 |` 改成 `9500`、`+5.31%` 改成 `+9.99%`，
 * 测试仍 `pass 44 / fail 0 / exit 0`。
 *
 * 这里给出三组**无归一化**解析器（解析不出来返回 `null`，由上层判红）：
 *   · `parseTierRow`     —— §7.9.9 的 `| S1 | 2856 | 9505 / 4301 | 11238 / 6034 | …`；
 *   · `parseDeltaRow`    —— §7.9.8 的 `| S1 简单文案 | 10671 | **11238** | **+5.31%**（涨） |`；
 *   · `computeDeltaPct`  —— 由基线/实测**算出**降幅，与文档写的百分数比较（±0.005 以内）。
 * ========================================================================== */

/** 取 markdown 里某个 `## ` 小节的正文（到下一个同级或更高级标题为止）。 */
export function sectionText(markdown, heading) {
  const text = String(markdown ?? "");
  const at = text.indexOf(heading);
  if (at < 0) return null;
  const rest = text.slice(at + heading.length);
  const next = rest.search(/\n#{2,3} /);
  return next < 0 ? rest : rest.slice(0, next);
}

/**
 * §7.9.9 的一行：`| S1 | 2856 | 9505 / 4301 | 11238 / 6034 | 12799 / 7595 | 2348 |`
 * @returns {{ tier1Bytes:number, minimal:{totalBytes,tier2Bytes}, standard:{...},
 *             guided:{...}, tier3Bytes:number } | null}
 */
export function parseTierRow(markdown, sampleKey) {
  const lines = String(markdown ?? "").split("\n");
  const line = lines.find((l) => new RegExp(`^\\|\\s*${sampleKey}\\s*\\|`).test(l));
  if (!line) return null;
  const cells = line.split("|").slice(1, -1).map((c) => c.trim());
  const int = (s) => {
    const m = /^(\d+)$/.exec(s.replace(/\*/g, ""));
    return m ? Number(m[1]) : null;
  };
  const pair = (s) => {
    const m = /^(\d+)\s*\/\s*(\d+)$/.exec(s.replace(/\*/g, ""));
    return m ? { totalBytes: Number(m[1]), tier2Bytes: Number(m[2]) } : null;
  };
  if (cells.length < 6) return null;
  const tier1 = int(cells[1]);
  const minimal = pair(cells[2]);
  const standard = pair(cells[3]);
  const guided = pair(cells[4]);
  const tier3 = int(cells[5]);
  if (tier1 === null || !minimal || !standard || !guided || tier3 === null) return null;
  return { tier1Bytes: tier1, minimal, standard, guided, tier3Bytes: tier3 };
}

/**
 * §7.9.8 的一行：`| S1 简单文案 | 10671 | **11238** | **+5.31%**（涨） |`
 * @returns {{ baselineBytes:number, measuredBytes:number, documentedPct:number,
 *             measured:boolean } | null} `measured` ≈ measure 实测，需外部传入判定
 */
export function parseDeltaRow(markdown, sampleKey) {
  const lines = String(markdown ?? "").split("\n");
  // ⚠️ 不能用 `\b` 收尾：`S1 简单文案` 里 `1` 与 `简` 之间**没有**词边界（CJK 不算 `\w`），
  // 于是 `^\|\s*S1\b` 对 `| S1 简单文案 |` 恒不匹配 —— 而这正是「解析器静默读不到 ⇒ 判红」
  // 的典型形态。改为「键后必须紧跟空白或竖线」。
  //
  // ⚠️ 另一个坑：必须**挑出真正的降幅行**，不能取第一个 `| S1 …` 行。样例文本里
  // `| S1 | 2856 | 9505 / 4301 | …`（三档表行）也以 `| S1 ` 开头，取第一个会解析失败返回 null
  // （本文件的自证用例就是这么抓到它的 —— 解析器不能依赖「文档里行的先后顺序恰好正确」）。
  const keyRe = new RegExp(`^\\|\\s*${sampleKey}(?=[\\s|])`);
  const cellsOf = (l) => l.split("|").slice(1, -1).map((c) => c.trim().replace(/\*/g, ""));
  // 候选行必须**同时**满足「键匹配 + 列数够 + 三列都是整数/百分数」才算数 ——
  // 只按键挑会选中三档表行（`| S1 | 2856 | 9505 / 4301 |`），随后被列数检查整行丢掉。
  const sameKey = lines.filter((l) => l.trim().startsWith("|") && keyRe.test(l.trim()) && cellsOf(l).length >= 4);
  const line = sameKey.find((l) => {
    const c = cellsOf(l);
    return /^(\d+)$/.test(c[1]) && /^(\d+)$/.test(c[2]) && /^([+\u2212-]?)(\d+(?:\.\d+)?)%/.test(c[3]);
  });
  if (!line) return null;
  const cells = cellsOf(line);
  const bm = /^(\d+)$/.exec(cells[1]);
  const mm = /^(\d+)$/.exec(cells[2]);
  const pm = /^([+\u2212-]?)(\d+(?:\.\d+)?)%/.exec(cells[3]);
  const sign = pm[1] === "-" || pm[1] === "\u2212" ? -1 : 1;
  return {
    baselineBytes: Number(bm[1]),
    measuredBytes: Number(mm[1]),
    documentedPct: sign * Number(pm[2]),
  };
}

/**
 * 相对降幅（%），**带符号**（负数 = 下降）。保留到 2 位小数，与文档的写法一致；
 * 比较时用 `Math.abs(a-b) <= 0.005` 吸收 ±0.01 的取整差（不做四舍五入到整数）。
 */
export function computeDeltaPct(baselineBytes, measuredBytes) {
  if (!(baselineBytes > 0)) return null;
  return Number((((measuredBytes - baselineBytes) / baselineBytes) * 100).toFixed(2));
}

/** 读仓库里的文档（相对仓库根）。 */
export function readDoc(repoRoot, relPath) {
  return readFileSync(join(repoRoot, relPath), "utf8");
}

/**
 * 从某小节的正文里解析「`minimal` 省 **<N> B**」这一处**当前值**（g-707 att-003 阻断 4）。
 *
 * 为什么需要它：`§7.6.4` 的 `minimal 省 1677 B` 与 §7.9.9 / §7.10.2 的 `1733` **矛盾**，
 * 且**没有任何测试绑定到它**（复核实测：把 1677 改成 1666，测试仍 `pass 54 / fail 0`）。
 * 判定「文档写了多少」必须由解析器读出、由断言与实测比对 —— 不靠人眼看。
 *
 * 解析口径（**不做任何归一化/回退**）：
 *   · 只认 `省 **<整数> B**` 这种粗体写法（文档既有口径）；
 *   · 一节的正文里必须**恰好出现一次**（0 次 = 读不到，≥2 次 = 口径不清，两者都返回 `null`）。
 */
export function parseMinimalSavesBytes(markdown, sectionHeading) {
  const sec = sectionText(markdown, sectionHeading);
  if (sec === null) return null;
  const hits = [...sec.matchAll(/省\s*\*\*(\d+)\s*B\*\*/g)];
  if (hits.length !== 1) return null;
  return Number(hits[0][1]);
}

/**
 * g-708 att-002 阻断 4：解析器**只绑了一行**（`省 **N B**`），于是同一节的另外两种写法可以悄悄漂。
 *
 * 实测残留（att-001 的 `§7.6.4`）：`:649` 写「省 **1615 B**」、`:651` 写「`1458 B` 是唯一当前值」、
 * `:655` 写「当前档间差为 **1458 B**」——**同一节自相矛盾**，而 `parseMinimalSavesBytes` 只认第一种写法，
 * 篡改后两种时测试仍全绿。这正是本系列反复踩的同一个坑（守住一处、漏掉旁边两处）。
 *
 * 现口径：把本节的**全部「当前值」形态**都收进来——凡是在声明 minimal 省多少 / 档间差多少的写法，
 * 都是同一个数的不同说法，必须**同时**被解析与绑定：
 *   · `省 **<N> B**`（粗体，正文口径）
 *   · `当前档间差为 **<N> B**`
 *   · `` `<N> B` 是唯一当前值 ``
 *   · `minimalSavesTier2Bytes` 同为 <N>
 * 返回 **去重后的字节数集合**（0 个 = 读不到；任意 >1 个不同值 = 本节自相矛盾）。调用方据此
 * 既判「有没有写」又判「写没写岔」，不再靠人眼。历史留档（`此前写 X` 这类过去时叙述）不在上述
 * 四种形态内，不会被误收。
 */
export function parseMinimalSavesByteClaims(markdown, sectionHeading) {
  const sec = sectionText(markdown, sectionHeading);
  if (sec === null) return null;
  const claims = [];
  const collect = (re, pick = 1) => {
    for (const m of sec.matchAll(re)) claims.push(Number(m[pick]));
  };
  collect(/省\s*\*\*(\d+)\s*B\*\*/g);
  collect(/当前档间差为\s*\*\*(\d+)\s*B\*\*/g);
  collect(/`(\d+)\s*B`\s*是唯一当前值/g);
  collect(/minimalSavesTier2Bytes`?\s*同为\s*`?(\d+)/g);
  if (claims.length === 0) return null;
  return [...new Set(claims)];
}
