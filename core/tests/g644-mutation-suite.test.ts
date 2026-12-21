/**
 * core/tests/g644-mutation-suite.test.ts
 *
 * g-644 结构守卫：**测试有效性变异**必须留在「一次性按需套件」里，且**不得**回潮进日常层/发布门禁。
 *
 * 负责人裁定：变异测试只用于「新测试首次生成 / 修改断言」时验证测试有效性，验证通过后不每次回归重跑，
 * 不进 full/everything，也不进发布门禁；变异临时物只落 `tmp/` 并在运行结束清理。
 *
 * 本守卫钉住六件事（对应目标质量判据 1/2/3/4/6）：
 *   ① **盘点表在册**：manifest 的 `mutation.suites` 正好覆盖三类历史变异点（g615/g428/g627），
 *      每套件有 class / description / files，且文件真实存在、后缀是 `.mut.ts`；
 *   ② **物理隔离**：`core/tests/mutations/*.mut.ts` 不是 `*.test.ts`（因此天然退出 `run-tests.mjs` 的
 *      `TEST_GLOB = core/tests/*.test.ts` 磁盘全集）；`core/tests` 根目录**不得**再出现变异测试文件
 *      （旧名 `*-mutation.test.ts` 的形态一律判红）；
 *   ③ **日常层不含变异**：`mutation.suites` 的文件不得出现在任何 `tiers.*.files` / `microTests` /
 *      `focused.topics.*.files` 里；旧 `variant` 集合不得复活（它会把变异重新绑回层标签）；
 *   ④ **分类不越界**：三大家族（安全/鉴权·隔离·门禁防伪绿）文件**不得**被收进 mutation 套件
 *      —— 它们必须留在日常层，这是「不通过删测试/搬走负向覆盖来解耦」的机器化形态；
 *   ⑤ **临时目录纪律**：入口只在 `<repo>/tmp/mutation-*` 下建临时根、运行结束 `rm -rf` 清理、
 *      绝不裸写 `tmpdir()`；`.gitignore` 忽略 `tmp/` 与 `**\/.dsh-graph\/`（变异物不入库/不入包）；
 *   ⑥ **负向对照（判据 6）**：在 gitignored 的 `tmp/` 私有副本里**真的**生产变异清单并跑**真实入口进程**，
 *      证明「把变异重新混回 full」会判红 —— 而不是靠读源码字面。每条红因都必须**专属点名**，
 *      并先断言正向对照 exit 0（否则「红」不是变异造成的）。
 *
 * 负向对照全部在 `tmp/` 私有副本里进行（`TEST_TIER_MANIFEST` 只换清单路径，不改任何判定语义），
 * 结束即删；**不碰**真实 manifest、不改任何既有测试、不写被跟踪文件。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "..", "..");
const MANIFEST_REL = "core/tests/tier-manifest.json";
const TESTS_DIR = "core/tests";
const MUT_DIR = "core/tests/mutations";
const MUT_SUFFIX = ".mut.ts";
const ENTRY_REL = "scripts/test-mutation.mjs";

/** 历史变异点的盘点（判据 1）：套件 id → 原文件/原分支，**每条都必须有归属**。 */
const REQUIRED_SUITES = {
  "g615-live-panel": "core/tests/mutations/g615-live-panel.mut.ts",
  "g428-mutation-check": "core/tests/mutations/g428-mutation-check.mut.ts",
  "g627-host-compat": "core/tests/mutations/g627-host-compat.mut.ts",
};

const readManifest = () => JSON.parse(readFileSync(join(repoRoot, MANIFEST_REL), "utf8"));
/**
 * g-716：家族成员条目 → 文件名字符串。
 * `manifest.families.<id>.files` 的成员可以是字符串，也可以是自带归属自证的
 * `{ file, "g713-family" }` 对象；**所有**消费方都须先经这里归一化，否则对象形态会让
 * `f.replace(...)` 抛错或 `String(f)` 变成 `[object Object]` 后静默漏判。
 */
const familyMemberFile = (entry) => {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object" && typeof entry.file === "string") return entry.file;
  return "";
};
/** 变异文件路径口径：`g615-live-panel.mut.ts` → `core/tests/mutations/g615-live-panel.mut.ts`。 */
const asPath = (name) => {
  const n = String(name ?? "");
  if (n.startsWith(`${MUT_DIR}/`)) return n;
  const rel = n.startsWith("mutations/") ? n.slice("mutations/".length) : n;
  return `${MUT_DIR}/${rel.startsWith("mutations/") ? rel.slice("mutations/".length) : rel}`;
};
/** 分层侧口径（`tiers`/`microTests`/`focused` 里的成员名是 `core/tests/<名>`）。 */
const tierPath = (name) => (name.startsWith(TESTS_DIR) ? name : `${TESTS_DIR}/${name}`);
const diskMutFiles = () =>
  readdirSync(join(repoRoot, MUT_DIR))
    .filter((n) => n.endsWith(MUT_SUFFIX))
    .sort()
    .map((n) => `${MUT_DIR}/${n}`);

/** 全部日常定位集合（层 ∪ microTests ∪ 专题）——「变异不得混回日常层」的比对基线。 */
function dailyLocators(manifest) {
  const out = new Map();
  const add = (file, where) => {
    const key = tierPath(file);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(where);
  };
  for (const [tier, def] of Object.entries(manifest.tiers ?? {})) {
    for (const f of def?.files ?? []) add(f, `tiers.${tier}`);
  }
  for (const entry of manifest.microTests?.files ?? []) if (entry?.file) add(entry.file, "microTests");
  for (const [topic, def] of Object.entries(manifest.focused?.topics ?? {})) {
    for (const f of def?.files ?? []) add(f, `focused.${topic}`);
  }
  for (const [label, def] of Object.entries(manifest.labels ?? {})) {
    for (const f of def?.files ?? []) add(f, `labels.${label}`);
  }
  return out;
}

/**
 * 纯函数判据（真实清单与变异副本共用同一实现）：返回**全部**问题，空数组 = 全绿。
 * 红因逐条点名，顺序固定：缺套件 → 文件不存在/后缀 → 日常层污染 → variant 复活 → 家族越界 → 空套件。
 */
function mutationProblems(manifest, disk) {
  const problems = [];
  const block = manifest.mutation;
  if (!block || typeof block !== "object") return ["manifest 缺少 mutation 块 ⇒ 一次性变异套件没有真源"];
  const suites = block.suites ?? {};
  if (Object.keys(suites).length === 0) problems.push("manifest.mutation.suites 为空 ⇒ 变异套件集合为空，不得判绿");

  // ① 盘点表在册
  for (const [id, file] of Object.entries(REQUIRED_SUITES)) {
    if (!suites[id]) problems.push(`盘点表缺套件「${id}」⇒ 历史变异点覆盖丢失（应登记 ${file}）`);
  }
  const diskSet = new Set(disk);
  const declared = new Set();
  for (const [id, def] of Object.entries(suites)) {
    const files = (def?.files ?? []).map(asPath);
    if (files.length === 0) problems.push(`变异套件「${id}」为空 ⇒ 不得判绿`);
    if (typeof def?.description !== "string" || def.description.trim().length < 20) {
      problems.push(`变异套件「${id}」缺少目的说明（description）⇒ 判红`);
    }
    if (def?.class !== "validation-mutation") {
      problems.push(`变异套件「${id}」的 class「${def?.class}」非法 ⇒ 只收测试有效性变异（validation-mutation）`);
    }
    for (const f of files) {
      declared.add(f);
      if (!f.endsWith(MUT_SUFFIX)) {
        problems.push(`变异套件「${id}」的文件 ${f} 不以 ${MUT_SUFFIX} 结尾 ⇒ 会被 *.test.ts 磁盘全集吃回去`);
      }
      if (!diskSet.has(f)) problems.push(`变异套件「${id}」登记了磁盘上不存在的文件：${f}`);
    }
  }
  const unclassified = disk.filter((f) => !declared.has(f));
  if (unclassified.length > 0) {
    problems.push(`磁盘有未登记的变异测试文件 ⇒ fail-closed 判红：${unclassified.join("、")}`);
  }

  // ② 物理隔离：core/tests 根目录不得再出现变异测试
  for (const f of disk.filter((x) => /-mutation\.test\.ts$/.test(x))) {
    problems.push(`变异测试回到了 *.test.ts 形态（${f}）⇒ 会被发布门禁吃进去，必须迁到 ${MUT_DIR}/*${MUT_SUFFIX}`);
  }

  // ③ 日常层不得含变异成员（日常侧口径 `core/tests/<名>`；变异成员名会以 `mutations/` 形态落在层里）
  const locators = dailyLocators(manifest);
  for (const f of declared) {
    const where = locators.get(f) ?? locators.get(f.replace(`${MUT_DIR}/`, `${TESTS_DIR}/`));
    if (where) problems.push(`变异套件文件 ${f} 仍登记在日常定位集合（${where.join("、")}）⇒ 变异混回了日常层/发布门禁`);
  }

  // ③' 旧的 variant 集合不得复活（它曾把 g615 变异绑在 integration 层上）
  if (manifest.labels && Object.hasOwn(manifest.labels, "variant")) {
    problems.push("manifest.labels.variant 复活 ⇒ 变异/反向对照已迁入一次性 mutation 套件，不得再用层标签承载");
  }

  // ④ 分类不越界：三大家族必须留在日常层
  // 家族键 → 中文家族名（`security`→安全/鉴权 等）：红因必须用**人能读的家族名**，而不是 manifest 键。
  const FAMILY_LABELS = { security: "安全/鉴权", isolation: "隔离", gateIntegrity: "门禁防伪绿" };
  const families = new Map();
  for (const [name, def] of Object.entries(manifest.families ?? {})) {
    if (!def || typeof def !== "object") continue;
    // g-716：成员可能是字符串，也可能是 `{ file, "g713-family" }` 自证对象 ——
    // 旧代码 `f.replace(...)` 在对象上会抛 TypeError（或归一化成字符串后静默失效）。
    for (const entry of def.files ?? []) {
      const file = familyMemberFile(entry);
      if (file) families.set(file.replace(/^core\/tests\//, ""), FAMILY_LABELS[name] ?? name);
    }
  }
  for (const [id, def] of Object.entries(suites)) {
    for (const f of (def?.files ?? []).map(asPath)) {
      const family = families.get(f.replace(`${MUT_DIR}/`, ""));
      if (family) {
        problems.push(`变异套件「${id}」收进了家族「${family}」的文件 ${f} ⇒ 安全/鉴权/隔离/门禁负向必须留日常层`);
      }
    }
  }
  return problems;
}

/** 真写进 tmp/ 私有副本再真读回（不留「写了不读」的死代码）。 */
function diskMutFilesIsReadable() {
  const base = join(repoRoot, "tmp");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "g644-disk-"));
  try {
    mkdirSync(join(dir, MUT_DIR), { recursive: true });
    const name = "g644-probe.mut.ts";
    writeFileSync(join(dir, MUT_DIR, name), "// g-644 磁盘展开探针\n", "utf8");
    const readBack = readdirSync(join(dir, MUT_DIR)).filter((n) => n.endsWith(MUT_SUFFIX));
    assert.deepEqual(readBack, [name], "变异文件名的磁盘展开必须真被读取（`.mut.ts` 后缀口径）");
    assert.ok(!readdirSync(join(dir, MUT_DIR)).includes(name.replace("mut.ts", "test.ts")), "探针不得伪装成 *.test.ts");
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 真进程跑入口：把变异 manifest 写到 gitignored 的 `tmp/` 私有目录，经 `TEST_TIER_MANIFEST`
 * 指过去（只换清单路径，不改任何选择/判定语义）。`--list` 只做清单自检、不启动 node --test。
 */
function runEntryWithManifest(mutant, args = ["--list"]) {
  const base = join(repoRoot, "tmp");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "g644-entry-"));
  try {
    const path = join(dir, "tier-manifest.json");
    writeFileSync(path, JSON.stringify(mutant, null, 2), "utf8");
    const res = spawnSync(process.execPath, [join(repoRoot, ENTRY_REL), ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, TEST_TIER_MANIFEST: path },
    });
    return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 正向：真实清单必须全绿 ───────────────────────────────────────────────────

test("g-644 正向：盘点表在册 + 变异文件全部在 mutations/*.mut.ts + 日常定位集合零污染", (t) => {
  const manifest = readManifest();
  const disk = diskMutFiles();
  assert.ok(diskMutFilesIsReadable(), "磁盘展开自检");
  const problems = mutationProblems(manifest, disk);
  assert.deepEqual(problems, [], `变异套件清单不达标 —— ${problems.join("；")}`);
  t.diagnostic(
    `evidence: suite=g644-mutation-manifest suites=${Object.keys(manifest.mutation.suites).length} files=${disk.length} ` +
      `labels=${Object.keys(manifest.labels ?? {}).join(",")}`,
  );
});

test("g-644 正向：三类历史变异点逐项有归属（g615 / g428 / g627），覆盖不丢失", () => {
  const suites = readManifest().mutation.suites;
  for (const [id, file] of Object.entries(REQUIRED_SUITES)) {
    assert.ok(suites[id], `套件「${id}」必须在册（盘点不漏项）`);
    assert.deepEqual(suites[id].files, [file.split("/").pop()], `套件「${id}」应恰好指向 ${file}`);
    assert.ok(existsSync(join(repoRoot, file)), `套件文件必须真实存在：${file}`);
  }
});

test("g-644 正向：入口只展开 mutation 套件、不把文件交给发布门禁入口", () => {
  const entry = readFileSync(join(repoRoot, ENTRY_REL), "utf8");
  // ① 不得把变异文件喂给 run-tests.mjs（那是发布门禁的入口，喂进去就等于把变异混回门禁）
  assert.ok(!/spawn\([^)]*run-tests\.mjs/.test(entry), "变异入口不得 spawn scripts/run-tests.mjs");
  assert.ok(!entry.includes("scripts\", \"run-tests.mjs\""), "变异入口不得引用 run-tests.mjs 作为执行件");
  // ② 必须有自身的空集/前置 fail-closed 与临时根清理
  assert.match(entry, /集合为空/, "入口必须自身判空集失败");
  assert.match(entry, /清理/, "入口必须清理临时根");
  // ③ 发布门禁的 glob 字面量必须逐字未变（本目标不得动它）
  const gate = readFileSync(join(repoRoot, "scripts", "run-tests.mjs"), "utf8");
  assert.equal(
    /const TEST_GLOB = "([^"]+)"/.exec(gate)?.[1],
    "core/tests/*.test.ts",
    "run-tests.mjs 的 TEST_GLOB 字面量必须逐字不变（变异由 .mut.ts 后缀物理退出，而不是改 glob）",
  );
});

test("g-644 正向：临时物只落 tmp/ 且运行结束清理；不裸写系统临时目录", () => {
  const entry = readFileSync(join(repoRoot, ENTRY_REL), "utf8");
  assert.match(entry, /mkdtempSync\(join\(base, "mutation-"\)\)/, "临时根必须建在 <repo>/tmp/mutation-* 下");
  assert.ok(!/from "node:os"/.test(entry) && !entry.includes("tmpdir("), "入口不得使用系统临时目录（tmpdir）");
  assert.match(entry, /rmSync\(dir, \{ recursive: true, force: true \}\)/, "临时根必须被 rm -rf 清理");
  assert.match(entry, /existsSync\(dir\)/, "清理后必须复核临时根确实消失");
  // .gitignore 必须忽略 tmp/ 与内层 .dsh-graph（变异物不入库、不入包）
  const ignore = readFileSync(join(repoRoot, ".gitignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
  assert.ok(ignore.includes("tmp/"), ".gitignore 必须忽略 tmp/（变异临时物不入库）");
  // 打包层只读 dist/（pack-packages 不读 core/tests），故 .mut.ts 天然不进发布包
  const packer = readFileSync(join(repoRoot, "scripts", "pack-packages.mjs"), "utf8");
  assert.ok(!/core\/tests\/mutations/.test(packer), "打包层不得把 core/tests/mutations 纳入发布包");
});

test("g-644 正向：日常层仍执行全部确定性回归（变异移出后分层集合仍有全部正常测试）", () => {
  const manifest = readManifest();
  const full = new Set();
  for (const tier of ["shakedown", "integration", "full"]) {
    for (const f of manifest.tiers[tier].files ?? []) full.add(f);
  }
  // 移出去的只有变异文件本身；正常回归文件一个都不能少（逐项断言三大家族的代表文件仍在日常层）
  for (const required of [
    "g428-win-os-ledger.test.ts",
    "g615-live-panel-lifecycle.test.ts",
    "g627-host-compat-narrowing.test.ts",
    "g507-http-auth-real-host.test.ts",
    "g415-gate-hardening.test.ts",
  ]) {
    assert.ok(full.has(required), `日常层必须仍包含 ${required}（不得借解耦删测试）`);
  }
  // 变异文件一个都不得在分层里
  for (const f of diskMutFiles()) {
    assert.ok(!full.has(f.split("/").pop()), `${f} 不得登记进分层（应只在 mutation.suites）`);
  }
});

// ── ⑥ 负向对照：把变异重新混回 full/日常层 ⇒ 必须判红（真进程 + 真清单变体）──────────────

test("g-644 负向对照：把变异文件混回 full ⇒ 入口与判据都判红（真进程）", () => {
  const real = readManifest();
  const victim = "g615-live-panel.mut.ts";
  // 先证明“正向对照 exit 0” —— 否则下面的红不是变异造成的。
  const ok = runEntryWithManifest(real);
  assert.equal(ok.status, 0, `合法清单必须以 --list exit 0，实际 ${ok.status}：${ok.stderr}`);

  // 两种**真实**写法都必须被判红：裸文件名（`g615-live-panel.mut.ts`）与层内相对写法
  // （`mutations/g615-live-panel.mut.ts`）。后者曾因路径归一化多拼一次 `mutations/` 而漏判
  // （入口与守卫各自的 `asPath` 同时踩坑）—— 故两条都在此钉死，不留单点。
  for (const name of [victim, `mutations/${victim}`]) {
    const m = structuredClone(real);
    m.tiers.full.files = [...m.tiers.full.files, name];
    const res = runEntryWithManifest(m);
    assert.notEqual(res.status, 0, `混回 full（成员名 ${name}）必须让真入口判红，实际 exit ${res.status}`);
    assert.match(res.stderr, new RegExp(victim.replace(/\./g, "\\.")), `入口必须点名被混回的变异文件（成员名 ${name}）`);
    assert.match(res.stderr, /日常定位集合|tiers\.full/, "入口红因必须说明“变异混回了日常层”");
  }

  const mutant = structuredClone(real);
  mutant.tiers.full.files = [...mutant.tiers.full.files, victim];
  // 判据层（纯函数，同一实现）
  const problems = mutationProblems(mutant, diskMutFiles());
  const hit = problems.find((p) => p.includes(victim) && p.includes("仍登记在日常定位集合"));
  assert.ok(hit, `混回 full 必须报**专属**红因「仍在日常定位集合」，实际：${JSON.stringify(problems)}`);
  assert.match(hit, /tiers\.full/, "红因必须点名它落到了哪一层（tiers.full）");

  // 真进程：入口必须判红并点名
  const res = runEntryWithManifest(mutant);
  assert.notEqual(res.status, 0, `混回 full 必须让真入口判红，实际 exit ${res.status}`);
  assert.match(res.stderr, new RegExp(`${victim.replace(/\./g, "\\.")}`), "入口必须点名被混回的变异文件");
  assert.match(res.stderr, /日常定位集合|tiers\.full/, "入口红因必须说明“变异混回了日常层”");
});

test("g-644 负向对照：变异改名回 *.test.ts / 复活 variant 标签 / 家族文件进套件 ⇒ 判红", () => {
  const real = readManifest();
  assert.deepEqual(mutationProblems(real, diskMutFiles()), [], "变异前正向必须全绿，否则对照无意义");

  // ① 改名回 *.test.ts：磁盘上出现 `-mutation.test.ts` ⇒ 判红并点名
  const asTest = mutationProblems(real, [...diskMutFiles(), `${TESTS_DIR}/g615-live-panel-mutation.test.ts`]);
  assert.ok(
    asTest.some((p) => p.includes("回到了 *.test.ts 形态") && p.includes("g615-live-panel-mutation.test.ts")),
    `变异回到 *.test.ts 必须专属判红，实际：${JSON.stringify(asTest)}`,
  );

  // ② 复活 variant 标签 ⇒ 判红（防止变异重新绑回层标签）
  const revived = structuredClone(real);
  revived.labels.variant = { description: "复活", files: ["g615-live-panel.mut.ts"] };
  assert.ok(
    mutationProblems(revived, diskMutFiles()).some((p) => p.includes("labels.variant 复活")),
    "复活 variant 标签必须判红",
  );

  // ③ 家族文件（门禁防伪绿）混进套件 ⇒ 红因必须是**家族规则**，而不是缺文件之类
  const polluted = structuredClone(real);
  polluted.mutation.suites["g627-host-compat"].files = ["g627-host-compat.mut.ts", "g415-gate-hardening.test.ts"];
  const problems = mutationProblems(polluted, diskMutFiles());
  const family = problems.find((p) => p.includes("家族") && p.includes("g415-gate-hardening.test.ts"));
  assert.ok(family, `家族文件进套件必须报家族规则红因，实际：${JSON.stringify(problems)}`);
  assert.match(family, /家族「门禁防伪绿」/, "红因必须点名「门禁防伪绿」家族（用中文家族名，而不是 manifest 键）");

  // ④ 清空套件 / 删套件 ⇒ 判红（覆盖不丢失）
  const emptied = structuredClone(real);
  emptied.mutation.suites["g428-mutation-check"].files = [];
  assert.ok(mutationProblems(emptied, diskMutFiles()).some((p) => p.includes("g428-mutation-check") && p.includes("为空")),
    "套件清空必须判红并点名");
  const dropped = structuredClone(real);
  delete dropped.mutation.suites["g627-host-compat"];
  assert.ok(mutationProblems(dropped, diskMutFiles()).some((p) => p.includes("盘点表缺套件「g627-host-compat」")),
    "删套件必须报「盘点表缺套件」");
});

test("g-644 负向对照：入口对未知套件 / 空 manifest.mutation / 缺构建产物 ⇒ exit 2（真进程）", () => {
  const real = readManifest();
  const run = (args, manifest = real) => {
    const r = runEntryWithManifest(manifest, args);
    return r;
  };
  const unknown = run(["no-such-suite"]);
  assert.equal(unknown.status, 2, `未知套件必须 exit 2，实际 ${unknown.status}`);
  assert.match(unknown.stderr, /未知变异套件/, "未知套件必须点名并列出已有套件");

  const noBlock = structuredClone(real);
  delete noBlock.mutation;
  const noMutation = run(["--list"], noBlock);
  assert.equal(noMutation.status, 2, `缺 mutation 块必须 exit 2，实际 ${noMutation.status}`);
  assert.match(noMutation.stderr, /缺少 mutation 块/, "缺 mutation 块必须点名");

  // 未构建前置：把构建产物名单改到不存在的路径也无法伪造 —— 直接断言入口源码里的 fail-closed 分支存在，
  // 并在真进程上用「空 manifest + 不存在的套件」之外的方式无法构造缺 dist 场景（dist 由构建链产生），
  // 故此处只钉源码分支与文案（真跑缺 dist 会在未构建环境里自然触发，届时必须 exit 2）。
  const entry = readFileSync(join(repoRoot, ENTRY_REL), "utf8");
  assert.match(entry, /缺少构建产物/, "入口必须有“缺构建产物 ⇒ fail-closed”分支");
  assert.match(entry, /return fail\(/, "前置失败必须走 fail()（exit 2），不得静默 PASS");
});
