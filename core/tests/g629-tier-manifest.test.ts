/**
 * g-629：测试**分层清单**的一致性守卫。
 *
 * 分层按**文件集合**（shakedown ⊊ integration ⊊ full ⊊ full ∪ microTests = everything）；
 * 既有 g-326 是**按改动性质**的三档（一档零行为/二档小幅逻辑/三档新增功能）。
 * 两者**正交并存**：本文件只管「跑哪些文件」，不改变「该配什么测试力度」。
 *
 * 唯一真源：`core/tests/tier-manifest.json`。本文件守这些事：
 *  ① 日常回归梯度是**严格真子集链**（shakedown ⊊ integration ⊊ full），相邻层相等即判红；
 *  ② `everything` = `full ∪ microTests` = 磁盘全集：full 与 microTests 不相交、
 *     并集与磁盘**双向**相等；磁盘出现未分类新文件 ⇒ fail-closed 判红并点名；幽灵项 ⇒ 判红；
 *  ③ `focused` 是**关键目标专题集合**，不是层级：层级**不得** include `focused`，
 *     `focused` 不得出现在 `tiers` 里，每个专题必须非空且说明「为谁而建」；
 *  ④ 安全/鉴权、隔离、门禁防伪绿**三大家族必须有日常覆盖**（全部位于 shakedown 或 integration，
 *     清单在本文件**显式枚举**，缺一判红）；
 *  ⑤ **反向变异**必红（每类都对**同一套判据函数** `manifestProblems` 施加变异并断言报错）：
 *     删掉某层文件 / 上层改成与下层相等 / 新增未分类文件 / 把家族文件移出日常层 /
 *     专题集合为空 / 把 focused 当层级 include。
 *
 * 变异做法：在**纯数据**上改（`structuredClone` 后的 manifest、内存里的磁盘文件列表），
 * 必要时在仓库内 gitignored 的 `tmp/` 下建私有副本跑**真实的**入口脚本（负向对照）。
 * 不碰真实 manifest、不修改任何既有测试、不写被跟踪的文件。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "..", "..");
const MANIFEST_REL = "core/tests/tier-manifest.json";
const TESTS_DIR_REL = "core/tests";
const TEST_SUFFIX = ".test.ts";
const ENTRY_REL = "scripts/test-tier.mjs";

/** 日常回归梯度：相邻必须严格递增（后者真包含前者）。`everything` 是磁盘全集端，单独核。 */
const TIER_ORDER = ["shakedown", "integration", "full"];

/** microTests 的硬上限：断言数 ≤8（细则见 docs/test-tiers.md）。 */
const MICRO_MAX_ASSERTS = 8;

/**
 * 三大家族：**显式枚举**（不靠通配），缺一判红。这是「必须被日常覆盖的下限」——
 * manifest.families 只能比它多，不能比它少；且每个文件必须真在 **shakedown 或 integration**。
 */
const REQUIRED_FAMILIES = {
  // g-713：**下限名单**（每族只列防抹去的关键成员），不承担全量枚举 ——
  // 全量成员来源是 `manifest.families`（见下方 `familyProblems`）。
  "安全/鉴权": [
    "g507-auth-negative-controls.test.ts",
    "g507-evidence-collect.test.ts",
    "g507-http-auth-guard.test.ts",
    "g507-http-auth-real-host.test.ts",
    "g507-http-auth-surface.test.ts",
    "g611-private-workspace-isolation.test.ts",
    "g383-lock-ownership.test.ts",
  ],
  隔离: [
    "g289-workspace-cleanliness.test.ts",
    "g363-scratch-isolation.test.ts",
    "g406-dispatch-isolation-verdict.test.ts",
    "g414-dispatch-prediction-readonly.test.ts",
    "g448-cross-board-worktree-ownership.test.ts",
    "g449-cross-board-clean-ownership.test.ts",
    "g611-private-workspace-isolation.test.ts",
    "worktree-isolation-g283.test.ts",
    "g329-abandon-worktree.test.ts",
  ],
  门禁防伪绿: [
    "g350-test-hygiene.test.ts",
    "g407-nested-runner-context.test.ts",
    "g413-gate-integrity.test.ts",
    "g415-gate-hardening.test.ts",
    "g416-nested-runner-coverage.test.ts",
    "g417-nested-runner-selection-and-paths.test.ts",
    "g418-nested-runner-strict-targets.test.ts",
    "g419-nested-runner-fallback-injection.test.ts",
    "g420-nested-runner-crosscheck-and-shell-subset.test.ts",
    "g421-nested-runner-negative-verdict.test.ts",
    "g424-negative-verdict-skip-todo.test.ts",
  ],
};

// ── 纯函数判据（真实清单与变异副本共用同一套；这是「变异必红」有意义的前提）──────────────

/** 沿 include 链展开**登记在 manifest 里**的层（并集语义）。
 *  未知层级 / include 环**不抛异常**，而是作为问题返回（fail-closed），
 *  这样「层级 include 了 focused」这类结构错误能被判据本身点名，而不是让守卫崩掉。 */
function expandDeclared(manifest, tier, chain = [], problems = []) {
  const def = manifest.tiers?.[tier];
  if (!def) {
    problems.push(`层级定义缺失：include 链引用了不存在的层级「${tier}」⇒ 判红`);
    return new Set();
  }
  if (chain.includes(tier)) {
    problems.push(`层级 include 出现环：${[...chain, tier].join(" → ")} ⇒ 判红`);
    return new Set();
  }
  const next = [...chain, tier];
  const set = new Set();
  for (const parent of def.include ?? []) {
    for (const f of expandDeclared(manifest, parent, next, problems)) set.add(f);
  }
  for (const name of def.files ?? []) set.add(name);
  return set;
}

/**
 * 每条登记**真正声明的层**（红因点名用）：先找 `files` 里直接写了它的层；
 * 都不写（forward include 情形）再退回到「展开集合含它」的层。
 */
function declaringTiers(manifest, file) {
  const direct = Object.keys(manifest.tiers ?? {}).filter((t) =>
    (manifest.tiers[t].files ?? []).includes(file),
  );
  if (direct.length > 0) return direct;
  const inherited = Object.keys(manifest.tiers ?? {}).filter((t) =>
    expandDeclared(manifest, t).has(file),
  );
  return inherited.length > 0 ? inherited : ["（无层声明）"];
}

/** 全部定位集合：日常梯度 + everything（磁盘端）+ microTests + focused 各专题。 */
function buildSets(manifest, diskFileList, problems = []) {
  const tiers = {};
  // 未知层级也展开（fail-closed 点名，不让结构错误把守卫打崩）：`tiers.focused` 之类的误登记
  // 必须能被「每层非空 / 层内缺失」这类判据看到，而不是只靠一个特判。
  for (const tier of new Set([...TIER_ORDER, ...Object.keys(manifest.tiers ?? {})])) {
    if (tier === "everything") continue;
    tiers[tier] = expandDeclared(manifest, tier, [], problems);
  }
  tiers.everything = new Set(diskFileList);
  const micro = new Set((manifest.microTests?.files ?? []).map((e) => e.file));
  const topics = {};
  for (const [name, def] of Object.entries(manifest.focused?.topics ?? {})) {
    topics[name] = new Set(def.files ?? []);
  }
  return { tiers, micro, topics };
}

const list = (set) => [...set].sort();

/** ① ② ③ ④：返回**全部**问题（空数组 = 全绿）。变异用同一函数，不得另写一份宽松版。 */
function manifestProblems(manifest, diskFileList) {
  const problems = [];
  const diskSet = new Set(diskFileList);
  const { tiers, micro, topics } = buildSets(manifest, diskFileList, problems);

  // ── ⓞ 登记成员必须真实存在（**先于**未分类判定）──────────────────────────
  // 删掉某层的登记条目会让该文件**同时**表现为「层内缺失」与「磁盘未分类」。若先报未分类，
  // 真实红因就被掩盖了（评审实测：变异① 过去红的是「未分类」而「层内缺失」判据从未被验证）。
  // 故「层内缺失」必须是**专属且排在最前**的红因，并点名真正声明它的层。
  const unionAll = new Set();
  for (const tier of Object.keys(manifest.tiers ?? {})) {
    for (const file of manifest.tiers[tier].files ?? []) unionAll.add(file);
  }
  for (const entry of manifest.microTests?.files ?? []) if (entry?.file) unionAll.add(entry.file);
  const phantomAll = list(unionAll).filter((f) => !diskSet.has(f));
  if (phantomAll.length > 0) {
    for (const file of phantomAll) {
      problems.push(`层级「${declaringTiers(manifest, file).join("、")}」登记了磁盘上不存在的文件：${file}`);
    }
  }

  // ── ③ focused 不是层级 ────────────────────────────────────────────────────
  if (manifest.tiers?.focused) {
    problems.push("focused 出现在 tiers 里 ⇒ focused 是专题集合、不是层级，判红");
  }
  for (const [tier, def] of Object.entries(manifest.tiers ?? {})) {
    for (const parent of def?.include ?? []) {
      if (parent === "focused" || String(parent).startsWith("focused")) {
        problems.push(`层级「${tier}」include 了 focused ⇒ 专题集合不得作日常层底座，判红`);
      }
    }
  }
  const topicEntries = Object.entries(manifest.focused?.topics ?? {});
  if (topicEntries.length === 0) {
    problems.push("focused 专题集合为空 ⇒ 判红");
  }
  for (const [name, def] of topicEntries) {
    const files = def.files ?? [];
    if (files.length === 0) problems.push(`专题「focused/${name}」为空 ⇒ 判红`);
    if (new Set(files).size !== files.length) problems.push(`专题「focused/${name}」含重复文件 ⇒ 判红`);
    const ghost = files.filter((f) => !diskSet.has(f));
    if (ghost.length > 0) problems.push(`专题「focused/${name}」含磁盘上不存在的文件 ⇒ 判红：${ghost.join("、")}`);
    // 专题必须说明「为哪个关键 goal/事故建的、要防什么复发」
    if (typeof def.description !== "string" || def.description.trim().length < 20) {
      problems.push(`专题「focused/${name}」缺少有意义的目的说明（description）⇒ 判红`);
    }
  }

  // ── ② everything = full ∪ microTests = 磁盘全集 ───────────────────────────
  const full = tiers.full;
  const overlap = list(micro).filter((f) => full.has(f));
  if (overlap.length > 0) {
    problems.push(`microTests 必须**排除**在 full 之外（full 已含）⇒ 判红：${overlap.join("、")}`);
  }
  const unionFiles = new Set([...full, ...micro]);
  const unclassified = diskFileList.filter((f) => !unionFiles.has(f));
  if (unclassified.length > 0) {
    problems.push(`磁盘有未分类测试文件（既不在 full 也不在 microTests）⇒ fail-closed 判红：${unclassified.join("、")}`);
  }
  // 幽灵项（登记了磁盘上不存在的文件）已由上面的 ⓞ 块**专属点名**，此处不重复报。
  for (const [name, entry] of (manifest.microTests?.files ?? []).entries()) {
    if (!entry.file || typeof entry.file !== "string") problems.push(`microTests[${name}] 缺少 file ⇒ 判红`);
    if (!entry.why || String(entry.why).trim().length < 20) {
      problems.push(`microTests[${name}]（${entry.file}）缺少代码证据 why ⇒ 判红`);
    }
  }

  // ── ④ 三大家族必须有日常覆盖 ──────────────────────────────────────────────
  const daily = new Set([...tiers.shakedown, ...tiers.integration]);
  // g-713：成员来源**只有** `manifest.families`（清单是唯一真源），逐**家族**逐**成员**核验；
  // 旧实现只迭代测试内下限名单、且把三族摊平成并集 ⇒ 16 份新增成员完全不受逐项日常层检查，
  // 且「错放到别的家族」因并集未变而静默通过。详见 `familyProblems`。
  problems.push(...familyProblems(manifest, daily, micro, diskSet));

  // ── ① 严格真子集链 shakedown ⊊ integration ⊊ full ────────────────────────
  for (let i = 0; i + 1 < TIER_ORDER.length; i++) {
    const lower = TIER_ORDER[i];
    const upper = TIER_ORDER[i + 1];
    const notSubset = list(tiers[lower]).filter((f) => !tiers[upper].has(f));
    if (notSubset.length > 0) {
      problems.push(`「${lower}」不是「${upper}」的子集 ⇒ 判红：${notSubset.join("、")}`);
    }
    if (tiers[lower].size === tiers[upper].size) {
      problems.push(`「${lower}」与「${upper}」文件数相等（${tiers[lower].size}）⇒ 不是真子集，层级失去意义`);
    }
  }
  // 层与层之间**不重复登记**（每层 files 是「本层新增」；重复登记会让并集口径与「层」概念漂移）
  const declaredIn = new Map();
  for (const tier of Object.keys(manifest.tiers ?? {})) {
    for (const f of manifest.tiers[tier].files ?? []) {
      if (declaredIn.has(f)) problem_dup(problems, f, declaredIn.get(f), tier);
      else declaredIn.set(f, tier);
    }
  }

  // 每层非空；标签非空且成员真实存在
  for (const tier of [...TIER_ORDER, "everything"]) {
    if (tiers[tier].size === 0) problems.push(`层级「${tier}」为空 ⇒ 判红`);
  }
  const labels = manifest.labels ?? {};
  if (Object.keys(labels).length === 0) problems.push("manifest 没有任何标签维度 ⇒ 判红");
  for (const [label, def] of Object.entries(labels)) {
    const files = def.files ?? [];
    if (files.length === 0) problems.push(`标签「${label}」为空 ⇒ 判红`);
    if (new Set(files).size !== files.length) problems.push(`标签「${label}」含重复文件 ⇒ 判红`);
    const ghost = files.filter((f) => !diskSet.has(f));
    if (ghost.length > 0) problems.push(`标签「${label}」含磁盘上不存在的文件 ⇒ 判红：${ghost.join("、")}`);
  }

  // ── ⑤ uncertain：层声明必须是**机械可核**的字段，而不是自由文本 ────────────
  // 自由文本（"归 integration"）会与真实层级漂移且无人核（评审实测 4 条声明层与实际不符）。
  // 故每条必须给 `tier` ∈ {shakedown, integration, full, everything}，且与文件**实际所在层**
  // （小写层名精确相等）一致；`uncertain` 里不允许出现已下放 microTests 的文件。
  for (const [index, entry] of (manifest.uncertain ?? []).entries()) {
    const label = `uncertain[${index}]（${entry?.file ?? "缺 file"}）`;
    if (!entry?.file || typeof entry.file !== "string") {
      problems.push(`${label} 缺少 file ⇒ 判红`);
      continue;
    }
    if (!diskSet.has(entry.file)) {
      problems.push(`${label} 指向磁盘上不存在的文件 ⇒ 判红`);
      continue;
    }
    if (typeof entry.why !== "string" || entry.why.trim().length < 10) {
      problems.push(`${label} 缺少理由 why ⇒ 判红`);
    }
    if (micro.has(entry.file)) {
      problems.push(`${label} 属 microTests ⇒ uncertain 只登记层级内的待核验项（microTests 由全文单列核验）`);
      continue;
    }
    if (!TIER_ORDER.includes(entry.tier) && entry.tier !== "everything") {
      problems.push(`${label} 的 tier 字段「${entry.tier}」不是合法层名（须为 ${[...TIER_ORDER, "everything"].join(" / ")}）`);
      continue;
    }
    const actual = [...TIER_ORDER, "everything"].filter((t) => tiers[t].has(entry.file));
    if (!actual.includes(entry.tier)) {
      problems.push(
        `${label} 声明的 tier「${entry.tier}」与文件实际所在层「${actual.join("、") || "无"}」不一致 ⇒ 判红`,
      );
    }
  }

  // 专题文件**可以**与层级重叠（这是有意的：专题是按需验证脚本，层级是回归梯度），
  // 但专题本身不得引用 microTests 之外的空洞 —— 上面已核「磁盘存在」。
  return problems;
}

function problem_dup(problems, file, firstTier, secondTier) {
  problems.push(`文件「${file}」被重复登记在「${firstTier}」与「${secondTier}」⇒ 各层 files 应为本层新增，判红`);
}

// ── ④ 三大家族日常覆盖（g-713：清单是唯一成员来源，逐家族逐成员）─────────────────

/** `families` 下允许的非家族键（顶层说明文字）。任何其它键都必须是家族。 */
const FAMILY_META_KEYS = new Set(["description"]);

/** 下限名单用的是**中文族名**（点名红因），清单里是**稳定 ASCII id** ⇒ 显式映射。 */
const REQUIRED_FAMILY_ID = {
  "安全/鉴权": "security",
  隔离: "isolation",
  门禁防伪绿: "gateIntegrity",
};

const manifestFamilyNames = (manifest) =>
  Object.keys(manifest.families ?? {}).filter((name) => !FAMILY_META_KEYS.has(name));

/**
 * 家族成员条目归一化为文件名。
 *
 * **唯一成员来源是清单**：成员写成字符串即该家族成员；写成 `{ file, g713-family }` 时，
 * 条目自带的归属声明必须**与它登记所在的家族一致**（这是「错放到别的家族」的自证形态）。
 * 两种情况都要能被判据看见，故返回 `{ file, claims }`，`claims` 为空表示该条目没自带声明。
 */
function normalizeFamilyMember(entry) {
  if (typeof entry === "string") return { file: entry, claims: [] };
  if (entry && typeof entry === "object" && typeof entry.file === "string") {
    return { file: entry.file, claims: familyOwnerIds(entry) };
  }
  return { file: undefined, claims: [] };
}

/** 读条目自带的归属声明（等价字符族名数组；单族可写字符串）。 */
function familyOwnerIds(entry) {
  const raw = entry?.["g713-family"];
  if (typeof raw === "string") return raw.trim() === "" ? [] : [raw];
  if (Array.isArray(raw)) return raw.filter((id) => typeof id === "string" && id.trim() !== "");
  return [];
}

/**
 * g-713 ④：**逐家族逐成员**核验日常覆盖（清单是唯一成员来源）。
 *
 * 旧实现的两个盲区（治理文档 §3 P0-A）：
 *  ① 只迭代测试内的**下限名单**（26 份），清单里新增的 42−26=16 份成员从不做逐项日常层检查；
 *  ② 家族先**摊平**成并集再判断 ⇒ 把成员「错放到别的家族」时并集未变、**不报错**。
 * 现在：
 *  · 遍历 `manifest.families` 的每一个家族、每一个成员 —— 文件必须**存在**（点名家族+文件）
 *    且**属于日常层**（shakedown/integration），也不得下放 microTests；
 *  · **家族归属逐族判定**：报错点名「登记在哪个家族」与「自证属于哪个家族」，
 *    单看跨家族并集永远看不出错放；
 *  · 测试内下限名单（`REQUIRED_FAMILIES`）**只**防关键成员被从对应家族抹去 —— 不再承担全量枚举。
 */
function familyProblems(manifest, daily, micro, diskSet) {
  const problems = [];
  const families = manifest.families ?? {};
  const names = manifestFamilyNames(manifest);
  if (names.length === 0) {
    problems.push("manifest.families 没有任何家族 ⇒ 三大家族（安全/鉴权、隔离、门禁防伪绿）必须有日常覆盖，判红");
    return problems;
  }

  // 文件 → 登记它的家族（多值）：跨族重复登记单独判，否则「错放」判据会被并列掩盖。
  const declaredInFamilies = new Map();
  for (const name of names) {
    const def = families[name];
    if (typeof def?.description !== "string" || def.description.trim().length < 10) {
      problems.push(`家族「${name}」缺少有意义的 description ⇒ 判红`);
    }
    const entries = def.files ?? [];
    if (entries.length === 0) problems.push(`家族「${name}」为空 ⇒ 判红`);

    const files = [];
    for (const entry of entries) {
      const { file, claims } = normalizeFamilyMember(entry);
      if (!file) {
        problems.push(`家族「${name}」有成员既不是文件名字符串、也没有 file 字段 ⇒ 判红`);
        continue;
      }
      files.push(file);
      if (!declaredInFamilies.has(file)) declaredInFamilies.set(file, []);
      declaredInFamilies.get(file).push(name);

      // ① 文件必须真实存在（幽灵项），红因点名**家族 + 文件**。
      if (!diskSet.has(file)) {
        problems.push(`家族「${name}」登记了磁盘上不存在的成员（幽灵项）⇒ 判红：${file}`);
      }
      // ② 文件必须属于**日常层**：这是旧实现漏给 16 份新成员的核心检查，红因点名家族 + 文件 + 实际层。
      if (!daily.has(file)) {
        const actual = [...TIER_ORDER].filter((t) => expandDeclaredSafe(manifest, t).has(file));
        problems.push(
          `家族「${name}」的成员不在日常层（shakedown/integration）⇒ 判红：${file}` +
            `（实际所在层：${actual.join("、") || "无"}）`,
        );
      }
      // ③ 不得下放到 microTests（与「日常层」互斥，单独点名便于定位）。
      if (micro.has(file)) {
        problems.push(`家族「${name}」的成员被下放到 microTests ⇒ 判红：${file}`);
      }
      // ④ 条目自带归属声明时，必须包含它登记所在的家族（去向与自证不符 = 错放）。
      for (const claimed of claims) {
        if (!names.includes(claimed)) {
          problems.push(`家族「${name}」的成员 ${file} 自证所属家族「${claimed}」不存在于 families ⇒ 判红`);
        } else if (claimed !== name) {
          problems.push(
            `家族「${name}」的成员文件 ${file} 自证所属家族是「${claimed}」⇒ 错放到别的家族` +
              `（即使跨家族并集未变也判红）`,
          );
        }
      }
    }
    if (files.length > 0 && new Set(files).size !== files.length) {
      problems.push(`家族「${name}」含重复文件 ⇒ 判红`);
    }
  }

  // ⑤ 下限名单：**只**防关键成员被从**对应家族**抹去（不再承担全量枚举）。
  for (const [label, required] of Object.entries(REQUIRED_FAMILIES)) {
    const familyId = REQUIRED_FAMILY_ID[label];
    if (!familyId) {
      problems.push(`下限名单「${label}」没有对应的 manifest 家族 id ⇒ 映射表与清单漂移，判红`);
      continue;
    }
    if (!names.includes(familyId)) {
      problems.push(`家族「${label}」（${familyId}）在 manifest.families 里缺失 ⇒ 关键成员无人守，判红`);
      continue;
    }
    const members = (families[familyId].files ?? []).map((e) => normalizeFamilyMember(e).file);
    const erased = required.filter((f) => !members.includes(f));
    if (erased.length > 0) {
      problems.push(`下限名单要求的关键成员被从家族「${label}」（${familyId}）抹去 ⇒ 判红：${erased.join("、")}`);
    }
    // 反向：下限名单不得退化成「家族全量副本」——它只该是关键**子集**。
    if (members.length > 0 && required.length >= members.length) {
      problems.push(
        `下限名单「${label}」的条目数（${required.length}）不少于清单家族（${members.length}）⇒ ` +
          `它退化成了全量枚举、职责越界，判红（g-713：下限名单只防关键成员被抹去）`,
      );
    }
  }

  return problems;
}

/** 展开某层的集合；层级缺失/成环时返回空集（红因由 `expandDeclared` 负责，这里只用于点名实际层）。 */
function expandDeclaredSafe(manifest, tier) {
  try {
    return expandDeclared(manifest, tier);
  } catch {
    return new Set();
  }
}

/** microTests 的断言数上界核验（粗粒度但可复算的代码证据，不靠文件名归类）。 */
function countAsserts(source) {
  const matches = source.match(/(?:^|[^A-Za-z0-9_$.])assert\.[A-Za-z]+\(/g) ?? [];
  return matches.length;
}

function readManifest() {
  return JSON.parse(readFileSync(join(repoRoot, MANIFEST_REL), "utf8"));
}

/** 磁盘展开（everything 的真源）：与入口/闸门同一 `core/tests/*.test.ts` 语义。 */
function diskFiles() {
  return readdirSync(join(repoRoot, TESTS_DIR_REL))
    .filter((name) => name.endsWith(TEST_SUFFIX))
    .sort();
}

// ── 正向：真实清单必须全绿 ──────────────────────────────────────────────────

test("g-629 正向：真子集链 + everything=full∪microTests=磁盘 + 专题非空 + 家族日常覆盖", (t) => {
  const manifest = readManifest();
  const files = diskFiles();
  const problems = manifestProblems(manifest, files);
  assert.deepEqual(problems, [], `分层清单不达标 —— ${problems.join("；")}`);
  const { tiers, micro, topics } = buildSets(manifest, files);
  t.diagnostic(
    `evidence: suite=g629-tier-manifest shakedown=${tiers.shakedown.size} integration=${tiers.integration.size} ` +
      `full=${tiers.full.size} micro=${micro.size} everything=${tiers.everything.size} ` +
      `topics=${Object.keys(topics).length} problems=0`,
  );
});

test("g-629 正向：三大家族**逐家族逐成员**在日常层（清单是唯一成员来源，下滑/抹去缺一判红）", (t) => {
  const manifest = readManifest();
  const { tiers, micro } = buildSets(manifest, diskFiles());
  const daily = new Set([...tiers.shakedown, ...tiers.integration]);
  const disk = new Set(diskFiles());
  // 逐**家族**逐**成员**（不是摊平后看并集）。
  let members = 0;
  for (const family of manifestFamilyNames(manifest)) {
    for (const member of manifest.families[family].files ?? []) {
      const file = normalizeFamilyMember(member).file;
      assert.ok(file, `家族「${family}」成员必须是文件名：${JSON.stringify(member)}`);
      assert.ok(disk.has(file), `家族「${family}」成员必须真实存在：${file}`);
      assert.ok(daily.has(file), `家族「${family}」成员必须位于日常层（shakedown/integration）：${file}`);
      assert.ok(!micro.has(file), `家族「${family}」成员不得下放 microTests：${file}`);
      members++;
    }
    t.diagnostic(`evidence: suite=g629-tier-family family=${family} members=${(manifest.families[family].files ?? []).length} missing=0`);
  }
  t.diagnostic(`evidence: suite=g629-tier-family members_total=${members} daily=all`);
  // 下限名单：**只**防关键成员被抹去（不是全量枚举）。
  for (const [family, required] of Object.entries(REQUIRED_FAMILIES)) {
    const listed = new Set(
      (manifest.families?.[REQUIRED_FAMILY_ID[family]]?.files ?? []).map((m) => (typeof m === "object" ? m.file : m)),
    );
    const erased = required.filter((f) => !listed.has(f));
    assert.deepEqual(erased, [], `下限名单的关键成员被从家族「${family}」抹去：${erased.join("、")}`);
    t.diagnostic(`evidence: suite=g629-tier-floor family=${family} required=${required.length} erased=0`);
  }
});

test("g-629 正向：focused 专题不是层级（层级不 include 它、tiers 里也没有它）", () => {
  const manifest = readManifest();
  assert.equal(manifest.tiers?.focused, undefined, "focused 不得作为 tiers 的一个层级");
  for (const tier of TIER_ORDER) {
    const include = manifest.tiers[tier].include ?? [];
    assert.ok(!include.includes("focused"), `层级「${tier}」不得 include focused（专题不是日常层底座）`);
  }
  assert.ok(Object.keys(manifest.focused?.topics ?? {}).length > 0, "focused 必须至少有一个具名专题");
});

test("g-629 正向：microTests 逐项有代码证据（断言数 ≤8、非家族、非构建产物依赖、真被排除在 full 外）", (t) => {
  const manifest = readManifest();
  const { tiers, micro } = buildSets(manifest, diskFiles());
  const famFiles = new Set(Object.values(manifest.families ?? {}).flatMap((fam) => fam.files ?? []));
  const entries = manifest.microTests?.files ?? [];
  assert.ok(entries.length > 0, "microTests 不得为空集（everything 必须真包含细小低风险集）");
  for (const entry of entries) {
    const file = entry.file;
    assert.ok(!tiers.full.has(file), `${file} 属于 microTests ⇒ full **不得**包含它`);
    assert.ok(micro.has(file), `${file} 必须在 microTests 里`);
    assert.ok(!famFiles.has(file), `${file} 属于三大家族 ⇒ 不得下放 microTests`);
    const source = readFileSync(join(repoRoot, TESTS_DIR_REL, file), "utf8");
    const asserts = countAsserts(source);
    assert.ok(
      asserts <= MICRO_MAX_ASSERTS,
      `${file} 断言数 ${asserts} 超过下放上限 ${MICRO_MAX_ASSERTS} ⇒ 不得归入 microTests（须逐项用代码证据复核）`,
    );
    // 构建产物依赖（读 dist/）⇒ 必须留 integration，不得算「无副作用」
    assert.ok(
      !/from\s+["'][^"']*\/dist\//.test(source),
      `${file} 依赖构建产物（import …/dist/…）⇒ 不得下放 microTests`,
    );
    t.diagnostic(`evidence: suite=g629-tier-micro file=${file} asserts=${asserts} inFull=no`);
  }
});

test("g-629 正向：专题内容允许与层级重叠，但每个专题可独立展开且非空", (t) => {
  const manifest = readManifest();
  const { tiers, topics } = buildSets(manifest, diskFiles());
  const daily = new Set([...tiers.shakedown, ...tiers.integration]);
  let overlapped = 0;
  for (const [name, files] of Object.entries(topics)) {
    assert.ok(files.size > 0, `专题 focused/${name} 为空`);
    if ([...files].some((f) => daily.has(f))) overlapped++;
  }
  // 这是**有意的**语义：专题常复用日常层文件做「按需快验证」，不是重复登记错误。
  t.diagnostic(`evidence: suite=g629-tier-topic count=${Object.keys(topics).length} overlapWithDaily=${overlapped}`);
});

// ── ⑤ 反向变异：每类都必须让**同一套判据**报错 ────────────────────────────

/**
 * 反向变异骨架：**真数据 + 真读磁盘**，唯一变异是 `mutate(ctx)`。
 * 变异前先断言正向全绿 —— 否则「红」不是变异造成的，对照就没有意义。
 * （形参只有 `mutate`：旧版首参从未被使用 = 死参数，评审点名，已删。）
 */
function fresh(mutate) {
  const manifest = readManifest();
  const files = diskFiles();
  assert.deepEqual(manifestProblems(manifest, files), [], "变异前正向必须全绿，否则变异对照无意义");
  const ctx = { manifest: structuredClone(manifest), disk: [...files] };
  mutate(ctx);
  return {
    manifest: ctx.manifest,
    disk: ctx.disk,
    problems: manifestProblems(ctx.manifest, ctx.disk),
  };
}

/** 判据给「专属红因」而不是靠子串巧合：命中则返回该条，便于断言**不是**别的红因。 */
const findProblem = (problems, predicate) => problems.find(predicate);

test("g-629 反向变异①：删掉某层的登记条目 ⇒ 红因是**专属**的「层级「X」登记了磁盘上不存在的文件」", () => {
  // 选**磁盘上已不存在**的文件做受害项：这才是「登记了不存在的文件」的本义。
  // （若改用「磁盘有、manifest 漏登记」，那会**同时**触发「未分类」，红因不专属 —— 评审变异① 的歧义正在这里。）
  const victim = "g629-mutant-ghost.test.ts";
  const { problems, disk } = fresh(({ manifest, disk: d }) => {
    assert.ok(!d.includes(victim), `前置：${victim} 不在磁盘上（否则不是「不存在」的登记）`);
    manifest.tiers.shakedown.files = [...manifest.tiers.shakedown.files, victim];
  });
  assert.ok(!disk.includes(victim), "磁盘集合未变");
  const hit = findProblem(problems, (p) => p.includes(`登记了磁盘上不存在的文件：${victim}`));
  assert.ok(hit, `必须报专属红因「层内缺失」（不是只出现文件名），实际：${JSON.stringify(problems)}`);
  assert.match(hit, /^层级「shakedown」登记了磁盘上不存在的文件：/, "红因必须点名真正声明它的层");
  // 该文件同时会变成「未分类」，但**专属红因必须先出现**且排在未分类之前（否则真实原因被掩盖）。
  const missingIndex = problems.indexOf(hit);
  const unclassifiedIndex = problems.findIndex((p) => p.includes("未分类") && p.includes(victim));
  assert.ok(missingIndex >= 0, "层内缺失必须被报告");
  assert.ok(
    unclassifiedIndex === -1 || missingIndex < unclassifiedIndex,
    `层内缺失必须先于未分类判定，实际顺序：${JSON.stringify(problems)}`,
  );
});

test("g-629 反向变异②：上层等于下层 ⇒ 红因是**专属**的「文件数相等（…）⇒ 不是真子集」", () => {
  const { problems } = fresh(({ manifest }) => {
    // 让 integration 的本层新增 = shakedown 本层新增的**一份副本** ⇒ integration ≡ shakedown（文件数相等），
    // 且 full 的本层新增照旧保留 ⇒ **没有**任何层为空、也没有「反向子集」噪声；红因只剩「文件数相等」这条。
    // （旧变异清空 integration.files：integration 仍真包含 shakedown，且红的是「真子集」字样巧合，评审点名。）
    manifest.tiers.integration.files = [...manifest.tiers.shakedown.files];
  });
  const hit = findProblem(problems, (p) => p.includes("文件数相等"));
  assert.ok(hit, `integration ≡ shakedown 必须报专属红因「文件数相等」，实际：${JSON.stringify(problems)}`);
  assert.match(hit, /^「shakedown」与「integration」文件数相等（\d+）⇒ 不是真子集，层级失去意义$/);
  // **不是**「层为空」冒充：该变异下没有任何层为空。
  assert.equal(
    problems.find((p) => p.includes("为空")),
    undefined,
    `该变异不得触发「层为空」（否则红因是空的、不是相等）：${JSON.stringify(problems)}`,
  );
  // **不是**「不是子集」单腿：integration 仍真包含 shakedown，反向子集判据不得命中。
  assert.ok(
    !problems.some((p) => p.includes("不是「integration」的子集") || p.includes("不是「full」的子集")),
    `不得出现「不是子集」红因（否则红因来自别的判据）：${JSON.stringify(problems)}`,
  );
});

test("g-629 反向变异③：磁盘新增未分类测试文件 ⇒ fail-closed 判红并点名", () => {
  const mutantName = "g629-unclassified-new.test.ts";
  // **真读**：在 gitignored 的 tmp/ 私有副本里真写一个文件，再用 readdir 真读回来（不留死代码准备）。
  const base = join(repoRoot, "tmp");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "g629-mutant-"));
  try {
    mkdirSync(join(dir, TESTS_DIR_REL), { recursive: true });
    writeFileSync(join(dir, TESTS_DIR_REL, mutantName), "// g-629 变异对照用的未分类占位文件\n", "utf8");
    const readBack = readdirSync(join(dir, TESTS_DIR_REL)).filter((n) => n.endsWith(TEST_SUFFIX));
    assert.deepEqual(readBack, [mutantName], "变异目录必须真被读取（禁止写了不读的死代码）");
    const { problems } = fresh((ctx) => {
      ctx.disk = [...ctx.disk, mutantName].sort();
    });
    assert.ok(
      problems.some((p) => p.includes("未分类") && p.includes(mutantName)),
      `磁盘新增未分类文件必须 fail-closed 判红并点名，实际：${JSON.stringify(problems)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g-629 反向变异④：把家族文件移出日常层 ⇒ 判红并点名", () => {
  const victim = "g415-gate-hardening.test.ts";
  const { problems } = fresh(({ manifest }) => {
    // 把它从 shakedown 挪到 full 的「本层新增」（日常层不再覆盖门禁家族）
    manifest.tiers.shakedown.files = manifest.tiers.shakedown.files.filter((f) => f !== victim);
    manifest.tiers.full.files = [...manifest.tiers.full.files, victim];
  });
  assert.ok(
    // g-713：成员来源改为清单后，红因用清单里的**家族 id** 点名（更精确）；中文下限族名仍可用于说明。
    problems.some(
      (p) => p.includes("家族「gateIntegrity」") && p.includes("不在日常层") && p.includes(victim),
    ),
    `家族文件移出日常层必须判红并点名，实际：${JSON.stringify(problems)}`,
  );
});

test("g-629 反向变异⑤：专题集合为空 ⇒ 判红", () => {
  const emptyAll = fresh(({ manifest }) => {
    manifest.focused.topics = {};
  });
  assert.ok(
    emptyAll.problems.some((p) => p.includes("专题集合为空")),
    `专题集合为空必须判红，实际：${JSON.stringify(emptyAll.problems)}`,
  );
  const emptyOne = fresh(({ manifest }) => {
    manifest.focused.topics["gate-integrity"].files = [];
  });
  assert.ok(
    emptyOne.problems.some((p) => p.includes("focused/gate-integrity") && p.includes("为空")),
    `单个专题清空必须判红并点名，实际：${JSON.stringify(emptyOne.problems)}`,
  );
});

test("g-629 反向变异⑥：把 focused 当层级用（层级 include focused / 放进 tiers）⇒ 判红", () => {
  const asInclude = fresh(({ manifest }) => {
    manifest.tiers.shakedown.include = ["focused"];
  });
  assert.ok(
    asInclude.problems.some((p) => p.includes("include 了 focused")),
    `层级 include focused 必须判红，实际：${JSON.stringify(asInclude.problems)}`,
  );
  const asTier = fresh(({ manifest }) => {
    manifest.tiers.focused = { description: "把专题误做成层级", include: [], files: [] };
  });
  assert.ok(
    asTier.problems.some((p) => p.includes("focused 出现在 tiers")),
    `focused 出现在 tiers 必须判红，实际：${JSON.stringify(asTier.problems)}`,
  );
});

test("g-629 反向变异⑦：把家族文件下放到 microTests ⇒ 红因必须是**家族规则**，不是 why 长度", () => {
  const victim = "g507-http-auth-guard.test.ts";
  const { problems } = fresh(({ manifest }) => {
    manifest.tiers.shakedown.files = manifest.tiers.shakedown.files.filter((f) => f !== victim);
    manifest.microTests.files = [
      ...manifest.microTests.files,
      {
        file: victim,
        // why 必须**合法**（≥20 字符）：否则红因会变成「缺少代码证据 why」，家族规则根本没被执行
        // —— 评审实测此处过去正是被 why 长度（<20）判红冒充的。
        why: "变异对照用：故意把安全家族文件下放 microTests，why 字段本身合法，只为触发家族规则。",
        guard: "变异对照（不带真负向对照）。",
      },
    ];
  });
  assert.ok(
    problems.every((p) => !p.includes("缺少代码证据 why")),
    `why 已给足长度 ⇒ 不得出现「why 长度」红因（否则家族规则未被真正执行）：${JSON.stringify(problems)}`,
  );
  const family = findProblem(problems, (p) => p.includes("被下放到 microTests") && p.includes(victim));
  assert.ok(family, `必须报**家族**规则红因「被下放到 microTests」，实际：${JSON.stringify(problems)}`);
  // g-713：红因点名清单里的家族 id（`security`），中文名「安全/鉴权」是其显示名。
  assert.match(
    family,
    /^家族「security」的成员被下放到 microTests ⇒ 判红：/,
    "红因必须点名「安全/鉴权」家族（清单 id `security`）",
  );
  // 「不在日常层」也是家族规则的另一条腿（同一变异必然同时命中），两条都要点名受害文件。
  assert.ok(
    findProblem(problems, (p) => p.includes("不在日常层") && p.includes(victim) && p.includes("security")),
    `必须同时报「有文件不在日常层」并点名 security：${JSON.stringify(problems)}`,
  );
});

test("g-629 反向变异⑧：uncertain 的 tier 声明与实际层不符 ⇒ 判红（自由文本改机械核验）", () => {
  const entry = readManifest().uncertain[0];
  assert.ok(entry?.tier, "前置：uncertain 必须带结构化 tier 字段（否则本变异无意义）");
  const wrongTier = entry.tier === "shakedown" ? "full" : "shakedown";
  const mismatch = fresh(({ manifest }) => {
    manifest.uncertain[0].tier = wrongTier;
  });
  assert.ok(
    mismatch.problems.some(
      (p) => p.includes(entry.file) && p.includes(`声明的 tier「${wrongTier}」`) && p.includes("不一致"),
    ),
    `tier 声明与真实层不符必须判红并点名，实际：${JSON.stringify(mismatch.problems)}`,
  );
  const bogus = fresh(({ manifest }) => {
    manifest.uncertain[0].tier = "focused";
  });
  assert.ok(
    bogus.problems.some((p) => p.includes(entry.file) && p.includes("不是合法层名")),
    `tier 必须是合法层名（focused 不是层）⇒ 判红，实际：${JSON.stringify(bogus.problems)}`,
  );
});

// ── g-713：清单是唯一成员来源（覆盖盲区修复的**验收见证**）─────────────────────────

test("g-713 验收①：清单副本新增「不在旧名单内且仅在 full」的家族成员 ⇒ 点名**具体家族与文件**", () => {
  // 「不在旧名单内」= 不被 `REQUIRED_FAMILIES` 覆盖；「仅在 full」= 只登记在 full 本层新增。
  // 旧实现在这种情况下**静默通过**（只迭代下限名单、且摊平后看并集）。
  const victim = "g613-reuse-idle-child.test.ts";
  assert.ok(diskFiles().includes(victim), `前置：${victim} 必须真在磁盘上`);
  assert.ok(!Object.values(REQUIRED_FAMILIES).flat().includes(victim), `前置：${victim} 不得在旧下限名单内`);
  assert.ok(
    readManifest().tiers.full.files.includes(victim),
    `前置：${victim} 必须只在 full 本层新增（否则不是「仅在 full」）`,
  );

  const { problems } = fresh(({ manifest }) => {
    manifest.families.security.files = [...manifest.families.security.files, victim];
  });
  const hit = findProblem(
    problems,
    (p) => p.includes("家族「security」") && p.includes("不在日常层") && p.includes(victim),
  );
  assert.ok(
    hit,
    `仅在 full 的新成员必须被判红并**点名家族与文件**，实际：${JSON.stringify(problems)}`,
  );
  assert.match(hit, /^家族「security」的成员不在日常层（shakedown\/integration）⇒ 判红：g613-reuse-idle-child\.test\.ts/);
  assert.match(hit, /实际所在层：full/, "红因必须给出文件实际所在层（full），便于定位");
  // **不是**下限名单的红因冒充：新成员不在任何下限名单里。
  assert.ok(
    !problems.some((p) => p.includes("下限名单") && p.includes(victim)),
    `红因不得来自下限名单（该文件本就不在名单内）：${JSON.stringify(problems)}`,
  );
});

test("g-713 验收②：把下限成员**错放到别的家族** ⇒ 即使跨家族并集未变也必须报错", () => {
  const victim = "g415-gate-hardening.test.ts"; // 门禁防伪绿的下限成员
  assert.ok(Object.values(REQUIRED_FAMILIES).flat().includes(victim), "前置：victim 必须是下限成员");
  const unionOf = (m) =>
    list(
      new Set(
        manifestFamilyNames(m).flatMap((n) => (m.families[n].files ?? []).map((e) => normalizeFamilyMember(e).file)),
      ),
    );
  const unionBefore = unionOf(readManifest());

  // 「错放」的机器形态：成员**登记在 security**，但条目自证「我属于 gateIntegrity」。
  // 跨家族**并集完全不变**（该文件仍在家族的某个名单里）—— 只看并集的旧实现因此静默通过。
  const { problems, manifest: mutant } = fresh(({ manifest }) => {
    manifest.families.security.files = [
      ...manifest.families.security.files,
      { file: victim, "g713-family": "gateIntegrity" },
    ];
  });
  assert.deepEqual(unionOf(mutant), unionBefore, "前置：跨家族**并集未变**（否则本对照不成立）");

  const misplaced = findProblem(
    problems,
    (p) => p.includes("错放到别的家族") && p.includes(victim) && p.includes("gateIntegrity"),
  );
  assert.ok(misplaced, `错放家族必须判红（不能只看并集），实际：${JSON.stringify(problems)}`);
  assert.match(
    misplaced,
    /^家族「security」的成员文件 g415-gate-hardening\.test\.ts 自证所属家族是「gateIntegrity」/,
    "红因必须点名「登记所在的家族」与「自证的原家族」",
  );

  // 另一形态：**挪出对应家族**（gateIntegrity 里删掉）⇒ 下限名单的「防抹去」职责必须单独报错。
  const erased = fresh(({ manifest }) => {
    manifest.families.gateIntegrity.files = manifest.families.gateIntegrity.files.filter((f) => f !== victim);
    manifest.families.security.files = [...manifest.families.security.files, victim];
  });
  assert.ok(
    erased.problems.some((p) => p.includes("下限名单") && p.includes("门禁防伪绿") && p.includes(victim)),
    `下限成员被从对应家族抹去必须报错：${JSON.stringify(erased.problems)}`,
  );
  // 抹去后它确实不在 gateIntegrity 了，但**仍在** security —— 并集未必变，故「防抹去」与「防错放」是两条独立职责。
  assert.ok(
    unionOf(erased.manifest).length === unionBefore.length,
    "该变异下跨家族并集规模不变 ⇒ 只有逐家族判据能发现",
  );
});

test("g-713 判据：覆盖检查**不得**摊平家族后判断（源码级回归守卫）", () => {
  // 旧缺陷形态：`Object.values(manifest.families).flatMap(...)` 建一个并集再判断是否登记。
  // 摊平后「错放到别的家族」永远看不出来，故此处把「不得摊平」钉成源码级断言。
  const source = readFileSync(join(import.meta.dirname, "g629-tier-manifest.test.ts"), "utf8");
  // 只取**判据实现**（manifestProblems + familyProblems）的源码，避免把用例/注释里的示例文字也算进来。
  const start = source.indexOf("function manifestProblems(");
  const end = source.indexOf("/** microTests 的断言数上界核验");
  assert.ok(start >= 0 && end > start, "必须能定位判据实现区间（manifestProblems … familyProblems）");
  const judge = source.slice(start, end);
  assert.ok(
    !/Object\.values\(\s*manifest\.families\s*\)\s*\.\s*flatMap/.test(judge),
    "覆盖检查不得把 families 摊平成并集后判断（必须逐家族逐成员，能区分家族）",
  );
  assert.match(judge, /function familyProblems\(/, "必须存在专门的逐家族逐成员判据函数");
  assert.match(
    judge,
    /for \(const name of names\)[\s\S]{0,600}for \(const entry of entries\)/,
    "必须**逐家族**遍历其成员（两层循环），而不是全量并集",
  );
});

// ── 入口 / 闸门契约（真实源码断言）──────────────────────────────────────────

test("g-629 入口/闸门契约：分层入口只展开集合、不改闸门 glob 与无参行为", () => {
  const gate = readFileSync(join(repoRoot, "scripts", "run-tests.mjs"), "utf8");
  assert.equal(
    /const TEST_GLOB = "([^"]+)"/.exec(gate)?.[1],
    "core/tests/*.test.ts",
    "run-tests.mjs 的 TEST_GLOB 字面量必须逐字不变（g-629 不得改动发布门禁入口）",
  );
  const entry = readFileSync(join(repoRoot, ENTRY_REL), "utf8");
  // ① 入口必须把显式文件路径交给 run-tests.mjs
  assert.match(entry, /spawn\(\s*process\.execPath\s*,\s*\[\s*GATE\b/, "入口必须以显式路径 spawn scripts/run-tests.mjs");
  // ② 入口**不得复制**闸门的判定逻辑（不出现这些判定符号）
  for (const forbidden of [
    "parseEventChannel",
    "test-reporter-events",
    "assertNestedSuiteRan",
    "nestedSuitePassProblems",
    "coverageProblems",
    "findTestSelectionOption",
    "cleanTestEnv",
  ]) {
    assert.ok(
      !entry.includes(forbidden),
      `分层入口不得复制闸门逻辑（出现 ${forbidden}）⇒ 判定必须全部继承 run-tests.mjs`,
    );
  }
  // ③ 入口自身防空集（不依赖下游 exit 2）
  assert.match(entry, /files\.length === 0/, "入口必须自己判空集失败");
  // ④ 入口必须支持专题选择与全专题选择
  assert.match(entry, /FOCUSED_PREFIX/, "入口必须支持 focused/<专题> 选择");
});

/**
 * 真进程跑**入口本身**：把变异 manifest 写到 gitignored 的 `tmp/` 私有目录，经
 * `TEST_TIER_MANIFEST` 指过去（只换清单路径，不改任何选择/判定语义），断言入口 exit≠0 且点名原因。
 * 用 `--list` 以避免真的启动 run-tests.mjs（fail-closed 判定发生在选择展开**之前**）。
 */
function runEntryWithManifestArg(mutant, args = ["everything", "--list"]) {
  const base = join(repoRoot, "tmp");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "g629-entry-mutant-"));
  try {
    const path = join(dir, "tier-manifest.json");
    writeFileSync(path, JSON.stringify(mutant, null, 2), "utf8");
    const res = spawnSync(process.execPath, [join(repoRoot, ENTRY_REL), ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, TEST_TIER_MANIFEST: path },
    });
    return { status: res.status, stdout: res.stdout, stderr: res.stderr, path };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 入口对**合法** manifest 必须照样判绿（保证下面每一条「红」都是变异造成的，不是恒红）。 */
test("g-629 入口正向对照：合法 manifest ⇒ 入口 exit 0（变异红的参照）", () => {
  const ok = runEntryWithManifestArg(readManifest());
  assert.equal(ok.status, 0, `合法清单必须 exit 0，实际 ${ok.status}：${ok.stderr}`);
  // 入口收到 `everything --list` ⇒ 打印该集合的规模与文件清单（前缀断言，不依赖缩进细节）。
  assert.match(ok.stdout, /集合：everything → \d+ 个文件/, "必须真的打印选中集合与文件数");
});

test("g-629 入口反向变异（最重要）：manifest 新增 tiers.focused / 层 include focused ⇒ 入口真进程 exit≠0", () => {
  const asTier = structuredClone(readManifest());
  asTier.tiers.focused = { description: "把专题误当层级", include: [], files: [] };
  const r1 = runEntryWithManifestArg(asTier);
  assert.notEqual(r1.status, 0, `tiers.focused 必须被入口直接判红（不得当普通层跑绿），实际 exit ${r1.status}`);
  assert.match(r1.stderr, /tiers\.focused 存在/, "必须点名 tiers.focused，而不是靠「未知层级/层为空」巧合拒绝");

  const asInclude = structuredClone(readManifest());
  asInclude.tiers.shakedown.include = ["focused"];
  const r2 = runEntryWithManifestArg(asInclude);
  assert.notEqual(r2.status, 0, `层级 include focused 必须判红，实际 exit ${r2.status}`);
  assert.match(r2.stderr, /include 含「focused」/, "必须点名 include focused");

  const asTopicPrefix = structuredClone(readManifest());
  asTopicPrefix.tiers.full.include = ["focused/gate-integrity"];
  const r3 = runEntryWithManifestArg(asTopicPrefix);
  assert.notEqual(r3.status, 0, `include 以 focused 开头的成员同样必须判红，实际 exit ${r3.status}`);
  assert.match(r3.stderr, /focused\/gate-integrity/, "必须点名违规的 focused/… 成员");
});

test("g-629 入口反向变异：层内登记了磁盘不存在的文件 ⇒ 专属红因、先于未分类（真进程）", () => {
  const ghost = "g629-ghost-missing.test.ts";
  const mutant = structuredClone(readManifest());
  mutant.tiers.shakedown.files = [...mutant.tiers.shakedown.files, ghost];
  const res = runEntryWithManifestArg(mutant, ["everything", "--list"]);
  assert.notEqual(res.status, 0, `登记不存在的文件必须让入口判红，实际 exit ${res.status}`);
  assert.match(res.stderr, /层级「shakedown」登记了磁盘上不存在的文件：/, "入口必须报专属红因「层内缺失」");
  // 入口按固定优先级输出：先「层内缺失」，再（若有）「未分类」。
  const missingAt = res.stderr.indexOf("登记了磁盘上不存在的文件");
  const unclassifiedAt = res.stderr.indexOf("未分类");
  assert.ok(missingAt >= 0, "缺失红因缺失");
  assert.ok(unclassifiedAt === -1 || missingAt < unclassifiedAt, "层内缺失必须先于未分类判定");
});

test("g-629 入口反向变异：磁盘新增未分类文件 ⇒ 入口 fail-closed exit≠0 并点名（真进程）", () => {
  // 语义等价形态：manifest **少登记**一个真实存在的文件 ⇒ 该文件在任何层里都查不到 = 磁盘未分类。
  const victim = "memory.test.ts";
  assert.ok(diskFiles().includes(victim), `前置：${victim} 必须真的在磁盘上`);
  const mutant = structuredClone(readManifest());
  for (const tier of Object.keys(mutant.tiers)) {
    mutant.tiers[tier].files = mutant.tiers[tier].files.filter((f) => f !== victim);
  }
  const declared = Object.values(mutant.tiers).flatMap((d) => d.files ?? []);
  assert.ok(!declared.includes(victim), "前置：变异后该文件不在任何层的登记里（= 未分类）");
  const res = runEntryWithManifestArg(mutant, [victim, "--list"]);
  assert.notEqual(res.status, 0, `未分类文件必须让入口判红，实际 exit ${res.status}`);
  assert.match(res.stderr, /未分类测试文件/, "必须报「未分类」红因");
  assert.match(res.stderr, new RegExp(victim.replace(/\./g, "\\.")), "必须点名该文件");
});

test("g-629 入口负向对照：未知层 / 未知专题 ⇒ 真实进程 exit 2（不跑任何判定）", () => {
  const run = (args) =>
    spawnSync(process.execPath, [join(repoRoot, ENTRY_REL), ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      env: process.env,
    });
  const unknownTier = run(["no-such-tier"]);
  assert.equal(unknownTier.status, 2, `未知层必须 exit 2，实际 ${unknownTier.status}`);
  assert.match(unknownTier.stderr, /未知层级/, "未知层必须点名原因");
  const unknownTopic = run(["focused/no-such-topic"]);
  assert.equal(unknownTopic.status, 2, `未知专题必须 exit 2，实际 ${unknownTopic.status}`);
  assert.match(unknownTopic.stderr, /未知专题/, "未知专题必须点名原因，并列出已有专题");
  // 注：full 覆盖磁盘全集 ⇒ 层 ∩ 标签**本就不可能为空**（这正是「full ∪ micro = 磁盘」的推论），
  // 故空集合只能用「专题清空 / 层被清空」这类清单侧变异验证（见变异⑤与下面的静态断言）。
  const emptyGuard = readFileSync(join(repoRoot, ENTRY_REL), "utf8");
  assert.match(emptyGuard, /集合为空/, "入口必须有**自身**的空集合判红分支（不得只靠 run-tests 的 exit 2）");
});
