/**
 * g-685 判据 6：**包内 README** 守卫 —— 打进 tarball 的那份 README 不得携带会随版本失活的内容。
 *
 * 为什么需要（g-684 事故，真实漏检非理论风险）：README 是发布产物（npm **无条件**打包 `README*`，
 * `files` 白名单与 `.npmignore` 都拦不住 —— 第一阶段 `2fedd7a` 已实测），但内容质量此前不在任何门禁
 * 范围内。于是 v1.3.1 的 tarball 里同时躺着 `**What's new (v1.3.0)**`、宣传已被 g-678 删除的「卡片快捷
 * 按钮」，以及把 **v1.3.0 的 Windows 实测**挂到 v1.3.1 名下的平台状态表。
 *
 * 修法不是「少打一个文件」（注册表页面会变空白，且四个原本合规的包白白损失信息），而是
 * **打进包的那份不再承载会失活的内容**，并让这条约束机器可判：
 *   包内 README 只回答「这是什么 / 怎么装 / 去哪看完整文档」；版本叙述归 `CHANGELOG.md`，
 *   平台状态明细归 `docs/platform-gate.md`（判据 3/4 的单一真源）。
 *
 * 断言面：
 *  0. **前置：`dist/` 必须已存在**（att-002 的返工点）。此前每个用例开头都写
 *     `if (!existsSync(DIST)) return;` ⇒ 无 `dist/` 时**五个用例全绿而只跑了自检用例**，
 *     这是典型伪绿。现在缺 `dist/` 直接判红并给出构建命令（与 g312 的「dist 必须已构建」同一前提）：
 *     拿不到真实产物就**不能**声称包内 README 合规。
 *  A. **五个包各自**的包内 README（真实组装产物 `packages/<name>/README.md`）合规：
 *     无三段式 semver 叙述、无「最新亮点 / What's new / 本版状态 / Status for this release / Release highlights」。
 *  B. **真源与产物同源**：`docs/packages/<name>/README.md` 与组装出的 `packages/<name>/README.md` 逐字相同，
 *     且包内 README **不是** `dsh-graph-host/README.md`（判据 1：`dist/README.md` 源自它，与本处无关）。
 *  C. **每个包的 README 都确实来自 `docs/packages/`**：在**一次性沙箱**里删掉 docs 真源，真实组装代码
 *     必须 fail-closed。**不碰受版本控制的文件**（att-002 用原地 `renameSync` 把它挪到仓库根，进程被
 *     kill 就留脏树、还与并发读 `docs/` 的测试竞态）；沙箱用完即删 —— 由 `after()` **真的删**
 *     （att-003 的注释这么写、代码却只删了 `realRoot`，`/tmp` 每次跑完都留一个 `g685-sandbox-*`）。
 *     `after()` 同时把 `DSH_GRAPH_PACK_ROOT` / `DSH_GRAPH_PACKAGES_DIR` 还原成进入本文件前的值。
 *  D. **负向对照**（同一套判定函数，改坏必红）：
 *     ①混入版本字面量 ②`## 最新亮点` ③`**What's new (v1.3.0)**` ④表头 `| 平台 | 本版状态 |`
 *     ⑤表头 `| Platform | Status for this release |` ⑥`## Release highlights`；
 *     并**误伤对照**（合法内容必须保持绿）：安装命令代码块里的 `@1.3.1`、依赖约束 `"pkg": "^1.4.0"`、
 *     回环地址 `127.0.0.1:7801`、`Node.js ≥ 22`；
 *     另有一条**端到端**对照：把事故原样的 README 注入沙箱真源，`assemblePackage` 组装出的包内 README
 *     必须同样判红（证明判定函数接的确实是组装线路，而不是只对内存字符串有效）。
 *  E. **hermetic**：对照只改内存副本 / 沙箱副本，末尾断言三份真实文件（docs 真源 / host README /
 *     组装产物）逐字未变，且仓库内曾在 att-002 出现过的暂存文件 `g685-readme-stash.md` 不存在。
 *
 * 刻意不做：
 *  - **不把 `INSTALL.md` 纳入同一判定**：五份 INSTALL 的「实测输出（vX.Y.Z）」是安装自检的样例输出，
 *    性质与「最新亮点」不同，需另立更窄的规则（第一阶段 §6.5 / 待裁决项 D，本阶段不动）。
 *  - **不复用 `scripts/pack-packages.mjs` 的 `--check` 判定**：那是发布链上的**绝对门槛**（读组装目录，
 *    不跑测试），本守卫是**开发期**的严格口径（对真实产物 + 对照）。两者各自实现、互为兜底 ——
 *    若复用同一函数，判据 6 就无法独立于发布脚本的改动而存在。
 *  - 不校验「亮点内容是否真在 CHANGELOG 里」：那是 `g371-changelog-guard` 的职责，重复会造第二套口径。
 *  - 不与 git tag 绑定（沿用 `g371` 既有取舍：测试可能在无 `.git` 的 dist/tarball 环境运行）。
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = join(import.meta.dirname, "../..");
const DIST = join(repoRoot, "dist");
const PACK_SCRIPT = join(repoRoot, "scripts", "pack-packages.mjs");
const HOST_README = join(repoRoot, "dsh-graph-host", "README.md");
/** att-002 的 G 守卫会把真源原地挪到这里；本守卫断言它**不存在**（脏树残留探测）。 */
const LEGACY_STASH = join(repoRoot, "g685-readme-stash.md");

const PACKAGE_NAMES = ["dsh-graph", "goal-graph-cli", "goal-graph-service", "goal-graph-skills", "goal-graph-mcp"];

/** 叙述性章节：出现即「本版讲了什么」，而这类内容必然随版本失活。 */
const NARRATIVE_HEADINGS = ["最新亮点", "What's new", "本版状态", "Status for this release", "Release highlights"];

/** 三段式 semver（可带 v 前缀）。 */
const SEMVER = /\bv?\d+\.\d+\.\d+\b/;

/**
 * 剥离「不可能是版本叙述」的形态（顺序敏感：URL → 裸 IPv4 → 围栏代码块 → 依赖约束对）。
 *
 * v1 原型的教训（第一阶段实测）：直接对全文跑 semver 正则会**误伤** `127.0.0.1`
 * （goal-graph-service / goal-graph-mcp 的真实 README 各命中 1）与 `"goal-graph-service": "^1.4.0"`。
 * 守卫若不做剥离，一上线就把两份**完全合法**的 README 判红 —— 那正是「避免误伤」要挡的形态。
 */
function stripLegit(text: string): string {
  return (
    text
      .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "") // URL（`http://127.0.0.1:7801` 整体消失）
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "") // 裸 IPv4（含可选端口）
      .replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, "") // 围栏代码块（安装命令示例 `npm i -g x@1.3.1`）
      .replace(/"[^"\n]+"\s*:\s*"[~^]?[0-9][^"\n]*"/g, "") // 依赖约束 `"pkg": "^1.4.0"`
  );
}

/** 判定函数（真实产物与内存副本共用同一实现）。返回违规描述清单，空即合规。 */
function readmeProblems(text: string): string[] {
  const problems: string[] = [];
  const body = stripLegit(text);
  const semvers = [...new Set(body.match(/\bv?\d+\.\d+\.\d+\b/g) ?? [])];
  if (semvers.length > 0) {
    problems.push(`semver:${semvers.slice(0, 5).join("|")}`);
  }
  for (const h of NARRATIVE_HEADINGS) {
    if (body.includes(h)) problems.push(`heading:${h}`);
  }
  return problems;
}

const docsReadme = (name: string) => join(repoRoot, "docs", "packages", name, "README.md");

/**
 * 前置门禁：`dist/` 必须存在。**不是 `return`** —— 拿不到真实产物就没有任何证据说包内 README 合规。
 * 与 g312（`dist-freshness-g312`）同一前提，只是那边查「新鲜度」，这边查「存在」。
 */
before(() => {
  assert.ok(existsSync(DIST), `缺少 dist/：请先运行 bash scripts/build.sh（包内 README 守卫必须针对真实组装产物）`);
  for (const name of PACKAGE_NAMES) {
    assert.ok(existsSync(docsReadme(name)), `缺少 docs/packages/${name}/README.md（包内 README 唯一真源）`);
  }
});

// =====================================================================================
// 真实组装：一次装配，五个用例共用（避免「每个用例各自装配」的重复写盘）
// =====================================================================================

/** 真实组装根：`os.tmpdir()` 下的一次性目录，**跑完即删**（att-002 的 mkdtemp 从不清理）。 */
let realRoot: string | null = null;
let realPackagesDir: string | null = null;

/** 沙箱根（判据 C/D2 用）：同样**跑完即删**，与 `realRoot` 一起在 `after()` 里清。 */
type Sandbox = {
  mod: any;
  root: string;
  /** 沙箱里 `docs/packages/<name>/README.md` 的路径（注入用）。 */
  docsReadme: (name: string) => string;
};

let sandbox: Sandbox | null = null;

/**
 * 清理一切本文件创建的东西：两处 mkdtemp 根 + 两个被改写的 env 变量。
 *
 * att-003 的教训（att-004 返工阻断）：`after()` 只删了 `realRoot`，**沙箱 `mkdtemp` 从未清理** ——
 * 每次跑完（即便 6/6 全绿）都在 `/tmp` 留下一个 `g685-sandbox-*`，内含 dist/scripts/docs 镜像与
 * 组装包；注释却写着「沙箱用完即删」。同类问题还有 `DSH_GRAPH_PACK_ROOT` 设了不还原，
 * 测试跑完给同进程后续用例留下全局副作用。
 *
 * 恢复 env 用 `delete` 而非赋 `undefined`：`process.env.X = undefined` 会写入字符串 `"undefined"`，
 * 那不是「未设置」，反而会造出新的脏状态。
 */
const ENV_KEYS = ["DSH_GRAPH_PACK_ROOT", "DSH_GRAPH_PACKAGES_DIR"] as const;
const originalEnv = new Map<string, string | undefined>(ENV_KEYS.map((k) => [k, process.env[k]]));

after(() => {
  if (realRoot !== null) rmSync(realRoot, { recursive: true, force: true });
  if (sandbox !== null) rmSync(sandbox.root, { recursive: true, force: true });
  for (const k of ENV_KEYS) {
    const before = originalEnv.get(k);
    if (before === undefined) delete process.env[k];
    else process.env[k] = before;
  }
});

/**
 * 真实组装模块（`scripts/pack-packages.mjs`），每个进程只 `import()` 一次。
 *
 * **顺序依赖（att-004 返工点 ③，只记录不改结构）**：`pack-packages.mjs` 在**模块求值期**就把
 * `DSH_GRAPH_PACK_ROOT` / `DSH_GRAPH_PACKAGES_DIR` 读进常量 `repoRoot` / `PACKAGES`，而 ES 模块
 * 缓存使同一 URL 只求值一次。因此：
 *   1. **硬性**：本函数必须在设好 `DSH_GRAPH_PACKAGES_DIR` **之后**才首次 `import`（见下方 `if` 块）——
 *      先 import 后改 env，模块读到的还是旧目录，写盘会落到别处而断言仍可能「偶然」通过。
 *   2. **软性**：它现在恰好先于沙箱 import 调用，但两者 import 的是**不同 URL**（沙箱内是另一份脚本
 *      副本），各有自己的模块常量，**互不干扰**，因此不构成必须维持的顺序。若将来有人把两者改成
 *      import 同一 URL，才会踩到「后 import 覆盖先 import 的 env」的坑。
 * 之所以不改成显式传参/工厂函数：那要改 `pack-packages.mjs` 的导出契约（发布链脚本），
 * 超出本目标范围，记录约束即可。
 */
async function realPackModule() {
  assert.ok(existsSync(DIST), "缺少 dist/（before 守卫应已拦下）");
  // 真实组装必须指「本仓库」：若调用方环境里已设 `DSH_GRAPH_PACK_ROOT`（例如有人在别的沙箱里跑本文件），
  // `pack-packages.mjs` 会把它当仓库根，于是去读一个不存在、甚至指向别处仓库的 docs 真源 ——
  // 那既不是本守卫要判的对象，也会让断言在有 dist/ 的情况下莫名判红。显式清掉，让「真实组装」
  // 就是「本仓库的真实组装」。与 `after()` 的还原配套：这里删的是**本文件自己**引入的泄漏源。
  delete process.env.DSH_GRAPH_PACK_ROOT;
  if (realPackagesDir === null) {
    realRoot = mkdtempSync(join(tmpdir(), "g685-pkg-"));
    realPackagesDir = join(realRoot, "packages");
    process.env.DSH_GRAPH_PACKAGES_DIR = realPackagesDir;
  }
  const mod = await import(pathToFileURL(PACK_SCRIPT).href);
  assert.equal(mod.PACKAGE_NAMES.length, PACKAGE_NAMES.length, "包清单必须是这五个");
  assert.deepEqual([...mod.PACKAGE_NAMES].sort(), [...PACKAGE_NAMES].sort(), "包清单必须是这五个");
  // 幂等：已组装就直接复用（第二、三个用例不重复写盘）
  for (const name of PACKAGE_NAMES) {
    if (!existsSync(join(realPackagesDir, name, "README.md"))) mod.assemblePackage(name);
  }
  return mod;
}

const packedReadme = (name: string) => join(realPackagesDir as string, name, "README.md");

// =====================================================================================
// 判据 A：五个包各自的包内 README 合规（真实组装产物）
// =====================================================================================

test("g-685 A：五个包的包内 README 不含 semver 叙述与叙述性章节（真实组装产物）", async () => {
  await realPackModule();
  const seen: string[] = [];
  for (const name of PACKAGE_NAMES) {
    const readme = packedReadme(name);
    assert.ok(existsSync(readme), `${name}: 组装产物缺 package/README.md（唯一真源 docs/packages/${name}/README.md）`);
    const text = readFileSync(readme, "utf8");
    assert.deepEqual(readmeProblems(text), [], `${name} 的包内 README 不合规`);
    seen.push(name);
  }
  // 不得空跑：五个包必须逐个真的被检查过（守卫退化不得伪装成绿）
  assert.deepEqual(seen.sort(), [...PACKAGE_NAMES].sort());
});

// =====================================================================================
// 判据 B：真源唯一 —— 包内 README 逐字来自 docs/packages/，不再是 host README
// =====================================================================================

test("g-685 B：包内 README 与 docs/packages/<name>/README.md 逐字相同，且不等于 host README", async () => {
  await realPackModule();
  const hostText = readFileSync(HOST_README, "utf8");
  for (const name of PACKAGE_NAMES) {
    assert.equal(
      readFileSync(packedReadme(name), "utf8"),
      readFileSync(docsReadme(name), "utf8"),
      `${name}: 包内 README 必须逐字来自 docs/packages/${name}/README.md`,
    );
  }
  // 判据 1 的直接证据：dsh-graph 不再复制 host README
  assert.notEqual(
    readFileSync(packedReadme("dsh-graph"), "utf8"),
    hostText,
    "dsh-graph 的包内 README 不得再是 dsh-graph-host/README.md 的拷贝",
  );
  // 事故形态本身也必须不再存在于 host README（判据 3：README 里没有第二份会漂移的副本）。
  // 注意这里**只**判叙述性章节，**不**判 semver：host README 里的 `0.2.2-rc.5` / `0.3.0-rc.1`
  // 是宿主兼容范围的真实约束（engines.dsh），合法且必须保留；本判定的对象是「最新亮点 / 平台状态」
  // 这类随版本失活的叙述，判据 3 要求的也正是这两节的移出。
  for (const h of NARRATIVE_HEADINGS) {
    assert.equal(hostText.includes(h), false, `dsh-graph-host/README.md 不得再含叙述性章节「${h}」（判据 3）`);
  }
});

// =====================================================================================
// 判据 C：沙箱注入（不碰受版本控制的文件）
// =====================================================================================

/**
 * 造一个**与真实仓库同构的一次性组装沙箱**：`scripts/` + `docs/` + `dist/` + `prompts/` + `dsh-graph-host/` 镜像，
 * `node_modules` 以软链共享（与 g348 / g353 的构建沙箱同构，不写仓库）。
 *
 * 真实组装代码经 `DSH_GRAPH_PACK_ROOT` 指到沙箱 ⇒ 删/改沙箱里的 docs 真源，**真实**的
 * `assemblePackage` 就会看到变化，而 `docs/packages/...`（受版本控制）一个字节都不动。
 *
 * **`prompts/` 是必须的，不是可选项**（att-004 返工点 ①）：`assemblePackage("goal-graph-skills")`
 * 走 `writeSkillsPackage()`，那里逐文件 `join(repoRoot, "prompts/usage.zh.md")` 等，缺了直接抛
 * 「skills 源缺失」。此前沙箱没镜像 `prompts/`，本文件的用例恰好只组装 mcp 与 dsh-graph 而没踩到，
 * 一旦有人把 skills 包也纳入沙箱验证就会因缺 `prompts/` 而莫名失败。镜像成本很低，就不留这个雷。
 */
async function sandboxModule(): Promise<Sandbox> {
  if (sandbox !== null) return sandbox;
  // 沙箱根先建，并把**组装根**交给 mkdtemp：`os.tmpdir()` 在必要时会被指到仓库内 `tmp/`，
  // 在那里建 `gxxx-*` 残留会踩 AGENTS.md §3 的干净沙箱红线；落在自己的根里则随根一起删。
  const root = mkdtempSync(join(tmpdir(), "g685-sandbox-"));
  const repo = join(root, "repo");
  cpSync(join(repoRoot, "scripts"), join(repo, "scripts"), { recursive: true });
  cpSync(join(repoRoot, "docs", "packages"), join(repo, "docs", "packages"), { recursive: true });
  cpSync(DIST, join(repo, "dist"), { recursive: true });
  cpSync(join(repoRoot, "prompts"), join(repo, "prompts"), { recursive: true });
  mkdirSync(join(repo, "dsh-graph-host"), { recursive: true });
  cpSync(join(repoRoot, "dsh-graph-host", "LICENSE"), join(repo, "dsh-graph-host", "LICENSE"));
  cpSync(join(repoRoot, "dsh-graph-host", "package.json"), join(repo, "dsh-graph-host", "package.json"));
  symlinkSync(join(repoRoot, "node_modules"), join(repo, "node_modules"), "dir");
  assert.equal(existsSync(join(repo, "docs", "packages", "dsh-graph", "README.md")), true, "沙箱镜像缺 docs 真源");
  // prompts/ 必须真的进了镜像：skills 包的组装源全在这里（缺了 `assemblePackage("goal-graph-skills")` 直接抛错）。
  // 断言具体文件而不是目录存在，避免空目录蒙混过关。
  for (const f of ["prompts/usage.zh.md", "prompts/supervisor-guide.zh.md"]) {
    assert.equal(existsSync(join(repo, f)), true, `沙箱镜像缺 ${f}（skills 包的组装源）`);
  }

  process.env.DSH_GRAPH_PACK_ROOT = repo;
  process.env.DSH_GRAPH_PACKAGES_DIR = join(root, "packages");
  const mod = await import(pathToFileURL(join(repo, "scripts", "pack-packages.mjs")).href);
  sandbox = { mod, root, docsReadme: (name: string) => join(repo, "docs", "packages", name, "README.md") };
  return sandbox;
}

test("g-685 C：README 真源缺失即组装失败（沙箱注入，不碰受版本控制的文件）", async () => {
  const sb = await sandboxModule();
  const source = sb.docsReadme("dsh-graph");
  const original = readFileSync(source, "utf8");
  assert.equal(existsSync(LEGACY_STASH), false, "仓库里残留 g685-readme-stash.md（att-002 的原地 rename 遗留？）");
  try {
    // 只在**沙箱副本**里删真源：真实 assemblePackage 必须 fail-closed
    rmSync(source);
    assert.throws(
      () => sb.mod.assemblePackage("dsh-graph"),
      /缺少 docs\/packages\/dsh-graph\/README\.md/,
      "删除 docs 真源后组装必须 fail-closed（否则 npm 会静默产出无 README 的空白包页）",
    );
  } finally {
    writeFileSync(source, original); // 还原沙箱副本，后续用例仍可用
  }
  assert.equal(existsSync(source), true, "负向对照后必须还原沙箱副本");
  // 受版本控制的真源在整段对照里逐字未变（这才是「不碰受控文件」的可执行证据）
  assert.equal(readFileSync(docsReadme("dsh-graph"), "utf8"), original, "负向对照污染了 docs 真源（受版本控制）");
  assert.equal(existsSync(LEGACY_STASH), false, "负向对照不得在仓库根留下暂存文件");
});

// =====================================================================================
// 判据 D/E：负向对照（改坏必红）+ 误伤对照（合法内容必绿）+ 端到端 + hermetic
// =====================================================================================

test("g-685 D：版本字面量/叙述性章节必红；安装命令、依赖约束、回环地址、Node 下限不误伤", async () => {
  await realPackModule();
  const hostBefore = readFileSync(HOST_README, "utf8");
  const docsBefore = readFileSync(docsReadme("dsh-graph"), "utf8");
  const packedBefore = readFileSync(packedReadme("dsh-graph"), "utf8");
  const green = packedBefore;
  assert.deepEqual(readmeProblems(green), [], "基线副本本身必须合规（否则下面的对照没有意义）");

  const expectRed = (mutant: string, needle: string, why: string) => {
    assert.notEqual(mutant, green, `变异确实生效：${why}`);
    const problems = readmeProblems(mutant);
    assert.ok(problems.some((p) => p.includes(needle)), `期望判红且点名「${needle}」（${why}），实得 ${JSON.stringify(problems)}`);
  };

  // ①②③ 版本叙述：事故里的三种真实形态
  expectRed(green + "\n**当前版本**：v1.3.1\n", "semver:v1.3.1", "粗体当前版本");
  expectRed(green + "\n自 1.0.0 起支持该能力。\n", "semver:1.0.0", "裸叙述版本");
  expectRed(green + "\n**What's new (v1.3.0)**\n\n- 某功能\n", "heading:What's new", "事故原样：What's new (v1.3.0)");
  // ④⑤⑥ 叙述性章节（表头形态即事故里的平台状态表）
  expectRed(green + "\n| 平台 | 本版状态 |\n|------|----------|\n| Linux | ✅ |\n", "heading:本版状态", "事故原样：本版状态表头");
  expectRed(green + "\n| Platform | Status for this release |\n|---|---|\n", "heading:Status for this release", "事故原样：英文平台状态表头");
  expectRed(green + "\n## 最新亮点\n", "heading:最新亮点", "中文最新亮点章节");
  expectRed(green + "\n## Release highlights\n", "heading:Release highlights", "英文 Release highlights 章节");

  // 误伤对照：这些都是包内 README 合法会出现的形态，必须保持绿
  const notMisflagged: Array<[string, string]> = [
    ["```bash\nnpm i -g goal-graph-cli@1.3.1\n```", "代码块内安装命令的版本参数"],
    ['```json\n{ "dependencies": { "goal-graph-service": "^1.4.0" } }\n```', "依赖约束（代码块内）"],
    ['"dependencies": { "goal-graph-service": "^1.4.0" }', "依赖约束（代码块外）"],
    ["三宿主配置均指向同一 `http://127.0.0.1:7801/mcp`，端口 7801。", "回环地址 + 端口"],
    ["裸地址 127.0.0.1 也算合法。", "裸 IPv4"],
    ["需要 Node.js ≥ 22。", "Node 下限"],
  ];
  for (const [text, why] of notMisflagged) {
    assert.deepEqual(readmeProblems(green + "\n" + text + "\n"), [], `合法内容不得误伤：${why}`);
  }

  // hermetic：三份真实文件逐字未变
  assert.equal(readFileSync(docsReadme("dsh-graph"), "utf8"), docsBefore, "对照污染了 docs 真源");
  assert.equal(readFileSync(HOST_README, "utf8"), hostBefore, "对照污染了 host README");
  assert.equal(readFileSync(packedReadme("dsh-graph"), "utf8"), packedBefore, "对照污染了组装产物");
});

test("g-685 D2（端到端）：把事故原样的 README 注入沙箱真源，组装出的包内 README 同样判红", async () => {
  const sb = await sandboxModule();
  const source = sb.docsReadme("goal-graph-mcp");
  const original = readFileSync(source, "utf8");
  const incident = [
    "# goal-graph-mcp",
    "",
    "**What's new (v1.3.0)**",
    "",
    "- 卡片快捷按钮（已被 g-678 删除）",
    "",
    "| 平台 | 本版状态 |",
    "|---|---|",
    "| Windows | ✅ v1.3.0 实测 |",
    "",
  ].join("\n");
  try {
    writeFileSync(source, incident);
    const dir = sb.mod.assemblePackage("goal-graph-mcp");
    // 先证明注入确实走到了组装线路（写盘内容 == 注入内容），再证明它被判红
    assert.equal(readFileSync(join(dir, "README.md"), "utf8"), incident, "注入未生效：组装产物不是注入的 README");
    const problems = readmeProblems(readFileSync(join(dir, "README.md"), "utf8"));
    assert.ok(problems.some((p) => p === "heading:What's new"), `端到端必须点名 heading:What's new，实得 ${JSON.stringify(problems)}`);
    assert.ok(problems.some((p) => p === "heading:本版状态"), `端到端必须点名 heading:本版状态，实得 ${JSON.stringify(problems)}`);
    assert.ok(problems.some((p) => p.startsWith("semver:v1.3.0")), `端到端必须点名 semver:v1.3.0，实得 ${JSON.stringify(problems)}`);
  } finally {
    writeFileSync(source, original);
  }
  // 受控真源与真实产物都不受影响
  assert.equal(readFileSync(docsReadme("goal-graph-mcp"), "utf8"), original, "端到端对照污染了 docs 真源（受版本控制）");
});

// 保底：SEMVER 常量确实能命中三段式（防止上面的正则在改动后变成永不命中的死代码）
test("g-685 判定力自检：SEMVER 正则在剥离后仍能命中叙述，剥离不掉真实版本", () => {
  assert.ok(SEMVER.test("v1.3.1"));
  assert.ok(SEMVER.test("1.0.0"));
  assert.equal(stripLegit("`npm i -g x@1.3.1`"), "`npm i -g x@1.3.1`", "行内不会剥离（保持简单，本守卫不豁免行内版本）");
  assert.equal(SEMVER.test(stripLegit("```\nnpm i -g x@1.3.1\n```")), false, "围栏代码块内的版本被剥离");
  assert.equal(SEMVER.test(stripLegit("见 http://127.0.0.1:7801/mcp")), false, "URL 内的 IP 被剥离");
  assert.equal(SEMVER.test(stripLegit('"goal-graph-service": "^1.4.0"')), false, "依赖约束被剥离");
  assert.equal(SEMVER.test(stripLegit("**当前版本**：v1.3.0")), true, "叙述性版本不被剥离");
});
