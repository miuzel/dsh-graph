#!/usr/bin/env node
/**
 * scripts/test-mutation.mjs —— g-644 变异测试的**一次性按需入口**。
 *
 * 负责人裁定（原话要点）：变异测试**只**用于「新测试首次生成 / 修改断言」时验证测试有效性；
 * 验证通过后**不**每次回归重跑，**不**进 full/everything/发布门禁。
 *
 * 因此本入口与 `scripts/test-tier.mjs`（层级集合展开）**完全独立**：
 *
 *   - 层级入口只认 `core/tests/*.test.ts` 的**集合展开**；本入口只认 manifest 的
 *     `mutation` 块（`suites.<id>.files`），**不**调用、**不**修改、也**不**复用 test-tier 的展开逻辑；
 *   - 本入口**不**把文件交给 `scripts/run-tests.mjs`：那种 `mutation.test.ts` 登记进分层清单的写法，
 *     会让「磁盘全集 = everything = 发布门禁」重新吃进变异文件（这正是要防的回潮）。
 *     本入口自带红绿判定（`node --test` 的退出码 + 事件通道交叉校验 + 逐文件完成事件覆盖 + 空集判红）。
 *
 * 为什么「变异测试文件不叫 *.test.ts」是硬约束：
 *   `run-tests.mjs` 的 `TEST_GLOB = "core/tests/*.test.ts"` 是逐字不可改的发布门禁，分层守卫也把
 *   `core/tests/*.test.ts` 磁盘全集与 `full ∪ microTests` 做双向相等。变异测试改用 `*.mut.ts` 命名，
 *   就从**物理上**退出「磁盘全集」，无需任何层级侧特判，也就不可能「漏登记成未分类」或「被顺手跑进 full」。
 *
 * 用法与退出码契约（与 docs/test-tiers.md §4.2 逐字对应）：
 *
 *   node scripts/test-mutation.mjs --list                 # 列出全部套件（不运行）
 *   node scripts/test-mutation.mjs --all                  # 跑全部套件
 *   node scripts/test-mutation.mjs g615-live-panel        # 跑单个套件
 *   node scripts/test-mutation.mjs g615-live-panel --list # 打印该套件文件清单（不运行）
 *   node scripts/test-mutation.mjs <id> --evidence <文件>  # 追加一行 PASS/FAIL 留痕
 *
 *   退出码：0 = 全部通过（且 tests>0、skipped/todo/cancelled 全 0、逐文件完成事件覆盖完整）；
 *           1 = 有失败 / 自证不达标 / 临时目录未清理；
 *           2 = 用法错误、未知套件、空集合、缺 dist 前置等 **fail-closed**（绝不当成「全绿」）。
 *
 * 临时目录纪律（判据 4）：变异过程中产生的副本、突变源码、构建物、日志**只**落
 * `<仓库根>/tmp/mutation-<时间戳>-<pid>/`（`tmp/` 已被 .gitignore 忽略），运行结束（含失败/异常）
 * 一律 `rm -rf` 清理；`--keep` 仅供人工排查，且**不**改变 PASS/FAIL 判定，只打印保留路径。
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, mkdirSync, mkdtempSync, rmSync, appendFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// 计数通道与注入摘除的**唯一实现**复用（绝不在此另写一份判定口径）。
import {
  cleanTestEnv,
  findTestSelectionOption,
  parseEventChannel,
  parseTestSummary,
} from "../core/tests/fixtures/nested-runner.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_REL = "core/tests/tier-manifest.json";
const MUTATION_DIR = "core/tests/mutations";
const MUTATION_SUFFIX = ".mut.ts";
const TMP_DIR = "tmp";

/** 变异前必须真实存在的构建产物（缺了就是「未构建」⇒ fail-closed exit 2，绝不当成全绿）。 */
const BUILD_ARTIFACTS = ["dist/lib/client.js", "dist/core/ops.js"];

process.stdout.on("error", (e) => {
  if (e?.code === "EPIPE") process.exit(0);
  throw e;
});

const USAGE =
  "用法：node scripts/test-mutation.mjs <--list | --all | <suite-id>…> [--evidence <文件>] [--keep]";

function fail(message, code = 2) {
  // 只设 exitCode（不 process.exit），与本仓 g-415 的 flush 纪律一致。
  process.stderr.write(`[test-mutation] ✖ ${message}\n`);
  process.exitCode = code;
}

/** 成员名归一（`g615.mut.ts` / `mutations/g615.mut.ts` / `core/tests/mutations/g615.mut.ts` 同一口径）。 */
const asPath = (name) => {
  const n = String(name ?? "");
  if (n.startsWith(`${MUTATION_DIR}/`)) return n;
  const rel = n.startsWith(`${MUTATION_DIR}/`) ? "" : n.startsWith("mutations/") ? n.slice("mutations/".length) : n;
  return `${MUTATION_DIR}/${rel.startsWith("mutations/") ? rel.slice("mutations/".length) : rel}`;
};

/**
 * 清单路径：`TEST_TIER_MANIFEST` 只换**路径**（与 `scripts/test-tier.mjs` 同口径），不改任何
 * 选择/判定语义 —— 守卫测试用它把变异清单写进 `tmp/` 私有副本后跑**真实入口进程**做负向对照。
 */
const MANIFEST_PATH = process.env.TEST_TIER_MANIFEST ? resolve(process.env.TEST_TIER_MANIFEST) : join(repoRoot, MANIFEST_REL);

function loadManifest() {
  const raw = readFileSync(MANIFEST_PATH, "utf8");
  return { manifest: JSON.parse(raw), hash: createHash("sha256").update(raw).digest("hex").slice(0, 12) };
}

function mutationBlock(manifest) {
  const block = manifest.mutation;
  if (!block || typeof block !== "object") {
    throw new Error(`${MANIFEST_REL} 缺少 mutation 块（g-644 的一次性变异套件真源）⇒ fail-closed`);
  }
  const suites = block.suites ?? {};
  if (Object.keys(suites).length === 0) throw new Error("manifest.mutation.suites 为空 ⇒ 变异套件集合为空，不得判绿");
  return { block, suites };
}

/** 磁盘上的变异测试文件（`.mut.ts`）—— 清单漏登记必须 fail-closed 点名，不得静默漏跑。 */
function diskMutationFiles() {
  const dir = join(repoRoot, MUTATION_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(MUTATION_SUFFIX))
    .sort()
    .map((n) => `${MUTATION_DIR}/${n}`);
}

/**
 * 入口侧清单自检（独立实现，不依赖守卫文件是否被选中）：返回问题数组，空 = 全绿。
 * 红因逐条点名，顺序固定：套件为空 → 文件不存在 → 未登记 → 分类缺失 → 层级污染。
 */
function integrityProblems(suites, disk) {
  const problems = [];
  const diskSet = new Set(disk);
  const declared = new Set();
  for (const [id, def] of Object.entries(suites)) {
    const files = (def?.files ?? []).map(asPath);
    if (files.length === 0) problems.push(`变异套件「${id}」为空 ⇒ 不得判绿`);
    if (typeof def?.description !== "string" || def.description.trim().length < 20) {
      problems.push(`变异套件「${id}」缺少目的说明（description）⇒ 判红`);
    }
    if (!["validation-mutation", "security-negative"].includes(def?.class)) {
      problems.push(`变异套件「${id}」的 class「${def?.class}」非法（须为 validation-mutation / security-negative）`);
    }
    for (const f of files) {
      declared.add(f);
      if (!diskSet.has(f)) problems.push(`变异套件「${id}」登记了磁盘上不存在的文件：${f.split("/").pop()}`);
    }
  }
  const unclassified = disk.filter((f) => !declared.has(f));
  if (unclassified.length > 0) {
    problems.push(`磁盘有未登记的变异测试文件 ⇒ fail-closed 判红：${unclassified.map((f) => f.split("/").pop()).join("、")}`);
  }
  return problems;
}

/**
 * 入口侧的**混层**自检（判据 6 的机器化形态）：变异套件成员不得出现在任何日常定位集合
 * （`tiers.*` / `microTests` / `focused.*`）。真源是同一份 manifest ⇒ 把变异重新混回 full 时，
 * 入口必须**直接判红**，而不是悄悄把它当普通层成员跑绿。
 * 这是 g-644 的防回潮主判据：日常层一旦收进 `.mut.ts`，它就会随 full/everything 一起被跑，
 * 「变异只在断言变更时一次性运行」的裁定即被推翻。
 */
function tierContaminationProblems(manifest, suites) {
  const problems = [];
  const declared = new Map();
  for (const [id, def] of Object.entries(suites)) {
    for (const f of def?.files ?? []) declared.set(asPath(f).replace(`${MUTATION_DIR}/`, ""), id);
  }
  const located = new Map();
  const add = (file, where) => {
    const key = asPath(file).replace(`${MUTATION_DIR}/`, "");
    if (!located.has(key)) located.set(key, []);
    located.get(key).push(where);
  };
  for (const [tier, def] of Object.entries(manifest.tiers ?? {})) {
    for (const f of def?.files ?? []) if (typeof f === "string") add(f, `tiers.${tier}`);
  }
  for (const entry of manifest.microTests?.files ?? []) if (entry?.file) add(entry.file, "microTests");
  for (const [topic, def] of Object.entries(manifest.focused?.topics ?? {})) {
    for (const f of def?.files ?? []) if (typeof f === "string") add(f, `focused.${topic}`);
  }
  for (const [key, id] of declared) {
    const where = located.get(key);
    if (where) {
      problems.push(
        `变异套件「${id}」的文件 ${MUTATION_DIR}/${key.split("/").pop()} 仍登记在日常定位集合（${where.join("、")}）` +
          `⇒ 变异混回了日常层/发布门禁，必须只留在 manifest.mutation.suites`,
      );
    }
  }
  return problems;
}

/**
 * 家族成员条目 → 文件名字符串（g-716 混合形态归一）。
 *
 * `manifest.families.<id>.files` 的成员可以是**字符串**，也可以是自带归属自证的
 * `{ file, "g713-family" }` 对象（g-713 引入、g-716 起真实清单逐条使用）。
 * 旧实现直接把条目丢给 `asPath(f)`（内部 `String(f)`）⇒ 对象会变成 `[object Object]`，
 * 家族污染检查静默失效。故**所有**消费方必须先经这里取文件名。
 * 缺 `file` 的畸形条目返回空串，由调用方当作「查不到」处理（不抛异常，判定交给守卫测试）。
 */
function familyMemberFile(entry) {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object" && typeof entry.file === "string") return entry.file;
  return "";
}

/**
 * 分类硬约束（判据 1）：**安全/鉴权/隔离/门禁负向**用例**不**得被搬进一次性变异套件 —— 它们
 * 是日常层的常驻判别力，搬走就等于弱化日常回归。故变配套件里**不得**出现三大家族文件。
 */
function familyContaminationProblems(manifest, suites) {
  const problems = [];
  const FAMILY_LABELS = { security: "安全/鉴权", isolation: "隔离", gateIntegrity: "门禁防伪绿" };
  const familyOf = new Map();
  for (const [name, def] of Object.entries(manifest.families ?? {})) {
    if (!def || typeof def !== "object") continue;
    // g-716：先归一化成员形态；空串（畸形条目）不入表，避免污染键。
    for (const entry of def.files ?? []) {
      const file = familyMemberFile(entry);
      if (file) familyOf.set(asPath(file).replace(`${MUTATION_DIR}/`, ""), FAMILY_LABELS[name] ?? name);
    }
  }
  for (const [id, def] of Object.entries(suites)) {
    const files = (def?.files ?? []).map(asPath);
    const contaminated = files.filter((f) => familyOf.has(f.replace(`${MUTATION_DIR}/`, "")));
    if (contaminated.length > 0) {
      problems.push(
        `变异套件「${id}」含三大家族文件 ⇒ 不得移出日常层：` +
          contaminated.map((f) => `${f.split("/").pop()}（家族「${familyOf.get(f.replace(`${MUTATION_DIR}/`, ""))}」）`).join("、"),
      );
    }
  }
  return problems;
}

function parseArgs(argv) {
  const selectors = [];
  let list = false;
  let all = false;
  let keep = false;
  let evidence = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--list" || arg === "-l") list = true;
    else if (arg === "--all") all = true;
    else if (arg === "--keep") keep = true;
    else if (arg === "--evidence") {
      evidence = argv[++i];
      if (!evidence) throw new Error("--evidence 需要一个文件路径");
    } else if (arg.startsWith("--evidence=")) evidence = arg.slice("--evidence=".length);
    else if (arg.startsWith("-")) throw new Error(`未知开关：${arg}`);
    else selectors.push(arg);
  }
  return { selectors, list, all, keep, evidence };
}

/** 选集：`--all` = 全部套件；否则按 id 逐个展开（并集）。 */
function resolveSelection(suites, parsed) {
  const ids = parsed.all ? Object.keys(suites) : parsed.selectors;
  if (ids.length === 0) throw new Error("未指定套件（用 --all 或给出套件 id，`--list` 可查看）");
  const out = new Set();
  for (const id of ids) {
    const def = suites[id];
    if (!def) throw new Error(`未知变异套件：${id}（已有：${Object.keys(suites).join("、")}）`);
    for (const f of def.files ?? []) out.add(asPath(f));
  }
  return { files: [...out].sort(), title: ids.join("+") };
}

// ── 临时工作目录（判据 4）：只在 <repo>/tmp 下，绝不写系统临时目录 ──────────────────────

function createTempRoot() {
  const base = join(repoRoot, TMP_DIR);
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, "mutation-"));
}

function cleanupTempRoot(dir) {
  if (!dir) return true;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 下面用 existsSync 复核，复核不过就是未清理 */
  }
  return !existsSync(dir);
}

// ── 判定（独立于 run-tests.mjs，但沿用同一批**判定口径**）───────────────────────────────

/**
 * 跑一个套件：`node --test`（**不经** `run-tests.mjs`，避免把变异文件喂给发布门禁入口）。
 *
 * 计数通道沿用仓内唯一实现（`scripts/test-reporter-events.mjs` + `parseEventChannel` / `cleanTestEnv`
 * / `parseTestSummary`，均 import 自 fixtures 的同一份实现，**不复制**判定口径）。判定口径：
 *   ① 退出码 0；② tests > 0；③ fail/skipped/todo/cancelled 全为 0；
 *   ④ 三方交叉校验：事件通道逐事件累加 ≡ runner 汇总 ≡ 人类可读末尾汇总；
 *   ⑤ 逐文件完成事件覆盖：带 `file` 的 summary 事件集合 ≡ 选中文件集合（不多不少）；
 *   ⑥ 事件通道无坏行。
 * 任一条不达标 ⇒ EXIT≠0（绝不当成全绿）。
 */
function runSuite(files, tempRoot) {
  return new Promise((resolvePromise) => {
    const env = cleanTestEnv();
    // 隔离：变异过程只在临时根里落副本/日志；显式传入供套件内使用（缺省仍是 <repo>/tmp）。
    env.MUTATION_TMP_ROOT = tempRoot;
    // NODE_OPTIONS 的选集/分片开关会让「跑绿」变成「只跑了一部分」，一律 fail-closed 拒绝。
    const selection = findTestSelectionOption(env.NODE_OPTIONS ?? "");
    if (selection) {
      resolvePromise({ code: 2, problems: [`NODE_OPTIONS 含 ${selection} ⇒ fail-closed（不得用选集/分片伪装全绿）`] });
      return;
    }
    const eventsPath = join(tempRoot, "events.ndjson");
    const args = [
      "--test",
      "--test-reporter=spec",
      "--test-reporter-destination=stdout",
      `--test-reporter=${pathToFileURL(join(repoRoot, "scripts", "test-reporter-events.mjs")).href}`,
      `--test-reporter-destination=${eventsPath}`,
      ...files.map((f) => relative(repoRoot, join(repoRoot, f))),
    ];
    const started = Date.now();
    const child = spawn(process.execPath, args, { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] });
    let human = "";
    child.stdout.on("data", (d) => {
      human += String(d);
      process.stdout.write(d);
    });
    child.stderr.on("data", (d) => process.stderr.write(d));
    child.on("error", (e) => resolvePromise({ code: 2, problems: [`无法启动 node --test：${e?.message ?? e}`] }));
    child.on("close", (code, signal) => {
      if (signal) return resolvePromise({ code: 1, problems: [`node --test 被信号终止（${signal}）⇒ 不得判绿`] });
      const problems = [];
      let channel = null;
      try {
        channel = parseEventChannel(readFileSync(eventsPath, "utf8"));
      } catch (e) {
        problems.push(`事件通道不可读（${relative(repoRoot, eventsPath)}）：${e?.message ?? e}`);
      }
      const humanSummary = parseTestSummary(human);
      const stats = channel?.summary ?? humanSummary;
      if (channel) {
        if (channel.badLines > 0) problems.push(`事件通道有 ${channel.badLines} 行坏行`);
        if (!channel.tally) problems.push("事件通道缺少 tally（逐事件累加）⇒ 无法三方交叉校验");
        for (const field of ["tests", "pass", "fail", "cancelled", "skipped", "todo"]) {
          const a = channel.summary?.[field];
          const b = channel.tally?.[field];
          const c = humanSummary?.[field];
          if (a !== b || a !== c) {
            problems.push(`三方交叉校验不一致：${field} 事件汇总=${a} 逐事件=${b} 人类可读=${c}`);
          }
        }
        const done = new Set(channel.files.map((f) => relative(repoRoot, f)));
        const missing = files.filter((f) => !done.has(f));
        const extra = [...done].filter((f) => !files.includes(f));
        if (missing.length > 0) problems.push(`逐文件完成事件缺失：${missing.join("、")}`);
        if (extra.length > 0) problems.push(`产出与目标集合不一致（多出）：${extra.join("、")}`);
      }
      if (code !== 0) problems.push(`退出码 ${code} ≠ 0`);
      if (!(stats?.tests > 0)) problems.push(`tests=${stats?.tests ?? "?"}（必须 > 0，空集不得判绿）`);
      for (const k of ["fail", "skipped", "todo", "cancelled"]) {
        if (stats?.[k] !== 0) problems.push(`${k}=${stats?.[k] ?? "?"} ≠ 0`);
      }
      resolvePromise({ code: problems.length === 0 ? 0 : 1, stats, ms: Date.now() - started, problems });
    });
  });
}

const evidenceLine = ({ title, hash, files, result, ms, commit }) =>
  `| ${new Date().toISOString()} | 套件 \`${title}\` | manifest=${hash} | 文件 ${files.length} | ${commit ? `候选 ${commit}` : "候选（本地工作树，未提交）"} | ` +
  `${result.code === 0 ? "PASS" : "FAIL"} exit=${result.code} tests=${result.stats?.tests ?? "?"} fail=${result.stats?.fail ?? "?"} ms=${ms ?? "?"} ` +
  `command=\`node scripts/test-mutation.mjs ${title.replace(/\+/g, " ")}\` |`;

/** 留痕里的「候选」列：能取到 commit 就写 sha，取不到就如实写「未提交」（不编造）。 */
function gitHead() {
  const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8", timeout: 15_000 });
  return (r.stdout ?? "").trim();
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (e) {
    return fail(`${e.message}\n${USAGE}`);
  }

  let manifest;
  let hash;
  let suites;
  try {
    ({ manifest, hash } = loadManifest());
    ({ suites } = mutationBlock(manifest));
  } catch (e) {
    return fail(`清单不可用 ⇒ fail-closed：${e.message}`);
  }

  // ── 清单自检（不依赖守卫文件是否被选中）──────────────────────────────────────────
  const integrity = [
    ...integrityProblems(suites, diskMutationFiles()),
    ...familyContaminationProblems(manifest, suites),
    ...tierContaminationProblems(manifest, suites),
  ];
  if (integrity.length > 0) return fail(`变异清单不达标 ⇒ fail-closed：\n  - ${integrity.join("\n  - ")}`);

  if (parsed.list && parsed.selectors.length === 0 && !parsed.all) {
    process.stdout.write(`[test-mutation] manifest=${MANIFEST_REL} hash=${hash}\n`);
    process.stdout.write("  一次性变异套件（按需调用，**不**属任何日常层、不进发布门禁）：\n");
    for (const [id, def] of Object.entries(suites)) {
      process.stdout.write(
        `    ${id.padEnd(28)} ${String((def.files ?? []).length).padStart(2)} 个文件  class=${def.class}  ${def.description.split("。")[0]}。\n`,
      );
    }
    process.exitCode = 0;
    return;
  }

  let selection;
  try {
    selection = resolveSelection(suites, parsed);
  } catch (e) {
    return fail(`${e.message}\n${USAGE}`);
  }
  const { files, title } = selection;
  if (files.length === 0) return fail(`集合为空（${title}）⇒ 不得判绿`);

  if (parsed.list) {
    process.stdout.write(`[test-mutation] 套件：${title} → ${files.length} 个文件\n`);
    for (const f of files) process.stdout.write(`${f}\n`);
    process.exitCode = 0;
    return;
  }

  // ── 前置：变异对象必须是**真实的构建产物**；未构建一律 fail-closed（不得静默跳过）──
  const missing = BUILD_ARTIFACTS.filter((p) => !existsSync(join(repoRoot, p)));
  if (missing.length > 0) {
    return fail(
      `缺少构建产物（${missing.join("、")}）⇒ 未构建时 fail-closed，绝不静默 PASS。` +
        `请在隔离 worktree 里先 \`bash scripts/build.sh\`（或按 docs/test-tiers.md §3 的构建链说明）。`,
    );
  }

  const tempRoot = createTempRoot();
  process.stdout.write(`[test-mutation] 套件：${title}\n`);
  process.stdout.write(`[test-mutation] 文件数：${files.length}　manifest hash：${hash}　临时根：${relative(repoRoot, tempRoot)}/\n`);

  let result;
  try {
    result = await runSuite(files, tempRoot);
  } finally {
    if (parsed.keep) {
      process.stdout.write(`[test-mutation] --keep：保留临时根 ${relative(repoRoot, tempRoot)}/（人工排查用，不影响判定）\n`);
    } else if (!cleanupTempRoot(tempRoot)) {
      result = result ?? { code: 1, problems: [] };
      result.code = 1;
      result.problems = [...(result.problems ?? []), "临时根未能清理"];
    }
  }

  const commit = gitHead();
  const line = evidenceLine({ title, hash, files, result, ms: result.ms, commit });
  if (parsed.evidence) {
    const target = resolve(repoRoot, parsed.evidence);
    try {
      if (!existsSync(target)) {
        appendFileSync(target, "| 时间(UTC) | 套件 | manifest | 文件数 | 候选 | 结果 |\n| --- | --- | --- | --- | --- | --- |\n", "utf8");
      }
      appendFileSync(target, `${line}\n`, "utf8");
      process.stdout.write(`[test-mutation] 留痕已追加：${relative(repoRoot, target)}\n`);
    } catch (e) {
      return fail(`留痕写入失败（${parsed.evidence}）：${e?.message ?? e}（套件本身结果：${result.code === 0 ? "PASS" : "FAIL"}）`);
    }
  }
  process.stdout.write(`\n[test-mutation] 结束：套件=${title} 文件数=${files.length} manifest=${hash} exit=${result.code}\n`);
  if (result.code !== 0) {
    process.stderr.write(`[test-mutation] ✖ ${(result.problems ?? []).join("；") || result.out || "未达标"}\n`);
  }
  process.stdout.write(`${line}\n`);
  process.exitCode = result.code;
}

main();
