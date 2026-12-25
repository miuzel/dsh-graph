#!/usr/bin/env node
/**
 * g-631：多包打包层 —— 从 `dist/` 组装 5 个**可独立安装**的 npm 包。
 *
 * 为什么是「打包层」而不是真正的 monorepo：
 *   `scripts/run-tests.mjs` 的 `TEST_GLOB = "core/tests/*.test.ts"` 与 `tsconfig.json` 的
 *   **精确枚举** include（g335 禁止 `core/**`）把源码位置钉死在仓库根。搬动 `core/` 或
 *   `dsh-graph-host/` 会同时击穿两道守卫，而收益为零（单用户场景）。故：
 *
 *     **源码位置一律不动；`packages/<name>/` 只是「从 dist/ 取产物组装」的打包层。**
 *
 * 单包独立性怎样保证（判据 2）：每个包的**文件集合由真实模块图推导**，不是手写清单
 *   （手写清单必然随 core 演进漂移，且漂移的后果是「装了却跑不起来」）。流程：
 *     ① 从入口（bin / index.js / service）沿 **ESM 静态与动态 import** 求传递闭包；
 *     ② 按目录归属把闭包分到各包：`core/service/**` → service；`core/cli/**`、`bin/**` → cli；
 *        其余 `core/**` → **共享运行时**（见下）；
 *     ③ 每个包把**自己闭包里的一切**都打进 tarball（含共享运行时）⇒ 单装任意一包即可运行，
 *        不需要先装别的包。
 *
 * 共享运行时为什么「复制」而不是「声明依赖」：
 *   CLI 与 SERVICE 共用 24 个 core 模块，且 `core/cli/main.js` 对 `core/service/serve.js` 是
 *   **动态** import（`serve` 子命令），`core/service/queries.js` 又反向依赖公共 core。
 *   若拆成一个 `dsh-graph-runtime` 依赖包，就要把这 24 个模块先切出去 —— 那是「搬源码」，
 *   直接撞 g335/g350。复制进各包只多占约 1.5MB 未压缩体积，换来的是
 *   **零包间依赖、装哪个用哪个**（判据 2 原话：「不假设其他包已装」）。
 *
 * 提示词资产（易错点）：`core/ops.js` 在**运行期**按 `new URL("../prompts/", import.meta.url)`
 *   现读正文。任何携带 `core/` 的包（插件本体 / cli / service）都**必须**把合并后的
 *   `prompts/` 放在与 `core/` 同级的位置，否则运行到读资产时才炸。本脚本按「闭包里是否含
 *   core/」自动附带，不靠人工记得。
 *
 * 用法：
 *   node scripts/pack-packages.mjs            # 组装到 packages/<name>/（覆盖生成物）
 *   node scripts/pack-packages.mjs --check    # 只校验不写盘（供守卫测试使用）
 *   node scripts/pack-packages.mjs --tarballs # 组装 + npm pack 到 out/ 并打 sha256 清单
 *
 * 前置：必须先 `bash scripts/build.sh`（本脚本**只读** dist/，从不构建）。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";

/**
 * 仓库根：默认本脚本所在目录的上一层。
 *
 * g-685：测试经 `DSH_GRAPH_PACK_ROOT` 把「仓库根」改指到**一次性沙箱**（模块已加载后再给它喂
 * 变异副本：删掉 docs 真源 / 换成带版本叙述的 README），从而对**真实组装代码**做负向对照，
 * 而**不需要**去改名或删改任何受版本控制的文件（att-002 的原地 `renameSync` 既会在进程被杀时
 * 留下脏树，也与并发读 `docs/` 的测试竞态）。仓库根必须显式解析为绝对路径，否则后续
 * `import()` 会把它当裸包名解析。
 */
const repoRoot = process.env.DSH_GRAPH_PACK_ROOT
  ? resolve(process.env.DSH_GRAPH_PACK_ROOT)
  : join(import.meta.dirname, "..");
const DIST = join(repoRoot, "dist");
/** 组装根：默认仓库内 `packages/`（已 gitignore）。测试经 `DSH_GRAPH_PACKAGES_DIR` 改指到
 *  os.tmpdir() 私有副本，避免「只读断言」顺手污染工作树（g-631 评审注记 1）。 */
const PACKAGES = process.env.DSH_GRAPH_PACKAGES_DIR
  ? resolve(process.env.DSH_GRAPH_PACKAGES_DIR)
  : join(repoRoot, "packages");

/** 所有包共享的版本号与宿主范围真源（g466：engines.dsh 与 peer dsh-settings 必须逐字相等）。 */
const HOST_PKG = JSON.parse(readFileSync(join(repoRoot, "dsh-graph-host", "package.json"), "utf8"));
export const VERSION = HOST_PKG.version;
export const DSH_RANGE = HOST_PKG.engines.dsh;
export const NODE_RANGE = HOST_PKG.engines.node;

export const PACKAGE_NAMES = [
  "dsh-graph",
  "goal-graph-cli",
  "goal-graph-service",
  "goal-graph-skills",
  "goal-graph-mcp",
];

/**
 * 模块归属表：给定 dist 内相对路径，判定它属于哪一类。
 * 顺序敏感（先匹配 cli/service 专属目录，其余 core 一律视为共享运行时）。
 */
export function classifyDistPath(rel) {
  const p = rel.split(sep).join("/");
  if (p === "bin/goal-graph.mjs") return "cli-entry";
  if (p.startsWith("core/cli/")) return "cli";
  if (p.startsWith("core/service/")) return "service";
  if (p.startsWith("core/")) return "shared";
  if (p.startsWith("prompts/")) return "prompts";
  if (p === "index.js" || p.startsWith("lib/") || p === "cordis.patch.yml" || p === "icon.svg") return "plugin";
  if (p.startsWith("diagrams/")) return "plugin";
  // g-760：测试门禁凭证生产者（版本无关入口 `test-gate-credential`）属于插件/CLI 共享的随包资产；
  // `dist/scripts/` 与 `dist/core/domain/*.mjs` 由 build.sh 生成，不得落入 "other" 被各包丢弃。
  if (p.startsWith("scripts/")) return "shared";
  if (p.startsWith("core/")) return "shared";
  return "other";
}

/** 去注释后提取 ESM 依赖（注释里提到 `import("./ops.ts")` 会造成假依赖）。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
}

function moduleDeps(absFile) {
  if (!existsSync(absFile)) return [];
  const src = stripComments(readFileSync(absFile, "utf8"));
  const out = [];
  const re = /(?:from\s*|import\s*\(\s*|import\s+)["']([^"']+)["']/g;
  for (const m of src.matchAll(re)) {
    if (!m[1].startsWith(".")) continue;
    out.push(normalize(join(dirname(absFile), m[1])));
  }
  return out;
}

/** 传递闭包（dist 内绝对路径集合）。不存在的模块（如指向未发布源码）跳过并记为告警。 */
export function closureOf(entries) {
  const seen = new Set();
  const missing = [];
  const stack = entries.map((e) => join(DIST, e));
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    if (!existsSync(file)) {
      missing.push(relative(DIST, file).split(sep).join("/"));
      continue;
    }
    seen.add(file);
    for (const d of moduleDeps(file)) stack.push(d);
  }
  return { files: [...seen].sort(), missing: [...new Set(missing)].sort() };
}

/** 各包的入口模块（相对 dist）与它需要的非代码资产。 */
export function packageEntries() {
  return {
    "dsh-graph": {
      entries: ["index.js", "lib/client.js", "lib/server-i18n.js"],
      // index.js 静态 import ./core/{ops,care,root,events}.js；宿主另读 lib/client.js。
      // g-760：测试门禁凭证真实入口随包提供（scripts/test-gate-credential.mjs + core/test-gate.js 闭包）。
      assets: ["prompts", "diagrams", "icon.svg", "cordis.patch.yml", "scripts/test-gate-credential.mjs", "core/test-gate-credential.mjs", "core/domain/test-reporter-events.mjs", "core/domain/test-event-channel.js", "core/domain/test-gate-config.js"],
    },
    "goal-graph-cli": {
      entries: ["bin/goal-graph.mjs", "core/cli/main.js"],
      // 携带 core/ ⇒ 必须带 prompts/（运行期现读）。cli 不读 diagrams/client。
      assets: ["prompts", "lib/client.js", "lib/client.css", "lib/standalone.js", "diagrams", "scripts/test-gate-credential.mjs", "core/test-gate-credential.mjs", "core/domain/test-reporter-events.mjs", "core/domain/test-event-channel.js", "core/domain/test-gate-config.js"],
    },
    "goal-graph-service": {
      entries: ["core/service/serve.js", "core/service/stdio-mcp.js"],
      assets: ["prompts", "lib/client.js", "lib/client.css", "lib/standalone.js", "diagrams", "scripts/test-gate-credential.mjs", "core/test-gate-credential.mjs", "core/domain/test-reporter-events.mjs", "core/domain/test-event-channel.js", "core/domain/test-gate-config.js"],
    },
    "goal-graph-skills": { entries: [], assets: [] },
    "goal-graph-mcp": { entries: [], assets: [] },
  };
}

/**
 * 计算某包应携带的 dist 内文件列表（相对 dist 的正斜杠路径）。
 * 规则：入口闭包 + （闭包含 core/ 时）prompts/ 全量 + 该包 entries 里显式列出的资产。
 */
export function filesForPackage(name) {
  const spec = packageEntries()[name];
  if (!spec) throw new Error(`未知包：${name}`);
  if (name === "goal-graph-skills" || name === "goal-graph-mcp") return [];
  const { files, missing } = closureOf(spec.entries);
  const rels = new Set(files.map((f) => relative(DIST, f).split(sep).join("/")));
  const hasCore = [...rels].some((r) => r.startsWith("core/"));
  for (const asset of spec.assets) {
    const abs = join(DIST, asset);
    if (!existsSync(abs)) continue;
    if (statSync(abs).isDirectory()) {
      for (const f of walk(abs)) rels.add(relative(DIST, f).split(sep).join("/"));
    } else {
      rels.add(asset);
    }
  }
  // 兜底：携带 core/ 就必须有 prompt 资产，否则运行期才炸。
  if (hasCore && ![...rels].some((r) => r.startsWith("prompts/"))) {
    throw new Error(`${name}: 闭包含 core/ 但未携带 prompts/（core/ops.js 运行期现读）`);
  }
  return { files: [...rels].sort(), missing };
}

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/**
 * g-666：把「文件相对路径集合」折叠成 npm `files` 白名单的**目录前缀**集合。
 *
 * 为什么需要它：npm 的 `files` 是**白名单**，`npm pack` 按它过滤 —— 白名单没写的路径即使
 * 已经躺在包目录里也会被静默丢弃。g-666 的真实故障正是如此：`assets` 声明了 `lib/` 与
 * `diagrams/` 并**确实组装进了** `packages/<pkg>/`，但手写的 `files` 白名单漏了这两项，
 * 于是 tarball 里 `package/lib/`、`package/diagrams/` 目录根本不存在，已安装的 CLI/SERVICE
 * 的 Web 看板 `/lib/*.js` 全 404。手写白名单与组装逻辑必然随演进漂移，且漂移后果是
 * 「装了却跑不起来」，故改为**从组装结果派生**。
 *
 * 规则：对每个文件的顶层目录（`a/b/c.js` → `a/`；顶层文件 `LICENSE` → `LICENSE`）去重，
 * 只保留「目录项」与「顶层文件项」，保证覆盖全部已组装文件且不产生空条目。
 */
export function deriveFileEntries(files) {
  const dirs = new Set();
  const topFiles = new Set();
  for (const rel of files) {
    const parts = rel.split("/");
    if (parts.length === 1) topFiles.add(parts[0]);
    else dirs.add(parts[0] + "/");
  }
  const sortKey = (s) => s;
  return [...dirs].sort(sortKey).concat([...topFiles].sort(sortKey));
}

/**
 * g-666：判定某个已组装文件是否被 `files` 白名单覆盖。
 *
 * npm 语义下白名单项可以是目录（`lib/`、`lib`）或文件（`README.md`）。这里只做**保守**判定：
 * 目录前缀命中或逐字相等即视为覆盖；未命中即「声明了却没进 tarball」的候选缺陷。
 */
export function isCoveredByFiles(rel, files) {
  const want = rel.split("/");
  for (const entry of files) {
    const e = entry.replace(/^\.\//, "").replace(/\/+$/, "");
    if (e === "") continue;
    const ep = e.split("/");
    if (ep.length === want.length && ep.every((seg, i) => seg === want[i])) return true;
    if (ep.length < want.length && ep.every((seg, i) => seg === want[i])) return true;
  }
  return false;
}

const LICENSE = readFileSync(join(repoRoot, "dsh-graph-host", "LICENSE"), "utf8");
const REPO = HOST_PKG.repository;

/** g466 不变的共享字段：engines.dsh 与 peer dsh-settings **逐字相等**。 */
function hostEngineFields() {
  return {
    engines: { node: NODE_RANGE, dsh: DSH_RANGE },
    peerDependencies: { "@deepseek-ai/dsh-settings": DSH_RANGE },
    peerDependenciesMeta: { "@deepseek-ai/dsh-settings": { optional: true } },
  };
}

function baseManifest(name, description, extra = {}) {
  return {
    name,
    version: VERSION,
    description,
    license: "MIT",
    type: "module",
    repository: REPO,
    ...extra,
  };
}

/**
 * 组装后的包内文件（相对包根的正斜杠路径），**排除** `package.json`（npm 总是包含它）。
 * 未组装过（目录不存在）时返回 `null`，让调用方决定是报错还是退回静态白名单。
 */
export function assembledFiles(name) {
  const pkgDir = join(PACKAGES, name);
  if (!existsSync(pkgDir)) return null;
  return walk(pkgDir)
    .map((f) => relative(pkgDir, f).split(sep).join("/"))
    .filter((rel) => rel !== "package.json")
    .sort();
}

/** g-685：`assemblePackage` 回退分支写入的 README/INSTALL（只存在于 `docs/packages/<name>/` 的才算）。 */
function docsPackageFiles(name) {
  const docsDir = join(repoRoot, "docs", "packages", name);
  return ["README.md", "INSTALL.md"].filter((f) => existsSync(join(docsDir, f)));
}

/**
 * g-666：`files` 白名单**从组装结果派生**（而不是手写）。
 *
 * 优先读**组装后的真实目录**（`packages/<name>/`）：这是唯一无争议的真源。
 * 包目录不存在时（测试用 `DSH_GRAPH_PACKAGES_DIR` 指向空临时目录、或首次组装前的自省调用），
 * 退回「按组装规则推算的期望文件集」`filesForPackage(name)` + 固定会写入的
 * LICENSE / README.md / INSTALL.md —— 它与 `assemblePackage` 的写入逻辑同源，仍然**不是**
 * 手写的资产白名单，因此不会重现 g-666 的漂移。真正写盘时 `assemblePackage` 总会先落文件、
 * 再以真实目录派生，故落盘的 manifest 始终来自真实组装结果。
 */
function derivedFiles(name) {
  const assembled = assembledFiles(name);
  if (assembled !== null) return deriveFileEntries(assembled);
  // skills / mcp 两个包的文件由代码生成（不来自 dist 闭包），回退时按生成规则显式列出。
  if (name === "goal-graph-skills") {
    const rels = ["install.mjs", "bin/goal-graph-skills.mjs"];
    for (const skill of SKILL_SOURCES) for (const f of skill.files) rels.push(`skills/${skill.id}/${f.to}`);
    for (const skill of SKILL_SOURCES) rels.push(`skills/${skill.id}/SKILL.md`);
    return deriveFileEntries([...rels, "LICENSE", ...docsPackageFiles(name)].sort());
  }
  if (name === "goal-graph-mcp") {
    const mcpDir = join(repoRoot, "scripts", "mcp");
    const rels = walk(mcpDir).map((f) => `lib/${relative(mcpDir, f).split(sep).join("/")}`);
    rels.push("bin/goal-graph-mcp.mjs");
    return deriveFileEntries([...rels, "LICENSE", ...docsPackageFiles(name)].sort());
  }
  const { files } = filesForPackage(name);
  return deriveFileEntries([...files, "LICENSE", ...docsPackageFiles(name)].sort());
}

/** 各包 package.json（唯一真源；生成物落 packages/<name>/package.json）。 */
export function manifestFor(name) {
  const common = { author: HOST_PKG.author };
  switch (name) {
    case "dsh-graph":
      return {
        ...baseManifest(
          "dsh-graph",
          "DSH plugin: graph-based goal management + two-dimensional swimlane kanban (graph_* tools).",
          {
            icon: "icon.svg",
            main: "index.js",
            // g-666：此包此前**没有** files 字段（npm 于是按 .npmignore/默认规则全收），资产
            // 恰好没丢；但仍显式派生，使「声明与组装脱节」对五个包一视同仁地不可能发生。
            files: derivedFiles("dsh-graph"),
            exports: {
              ".": "./index.js",
              "./client": "./lib/client.js",
              "./cordis.patch.yml": "./cordis.patch.yml",
              "./package.json": "./package.json",
            },
            keywords: HOST_PKG.keywords,
            ...common,
            ...hostEngineFields(),
            peerDependencies: {
              ...hostEngineFields().peerDependencies,
              "@deepseek-ai/cordis": "^4.0.2",
              "@deepseek-ai/schemastery": "^3.18.2",
            },
            peerDependenciesMeta: {
              ...hostEngineFields().peerDependenciesMeta,
              "@deepseek-ai/cordis": { optional: true },
              "@deepseek-ai/schemastery": { optional: true },
            },
            dependencies: { yaml: "^2.9.1" },
            dsh: {
              bundle: { patch: "./cordis.patch.yml" },
              client: HOST_PKG.dsh.client,
              promptAssets: { layout: "merged", dir: "./prompts" },
            },
          },
        ),
      };
    case "goal-graph-cli":
      return baseManifest(
        "goal-graph-cli",
        "Command line for goal-graph boards: info / status / goal / version / sync / claim / submit / serve.",
        {
          bin: { "goal-graph": "./bin/goal-graph.mjs" },
          exports: { ".": "./core/cli/main.js", "./package.json": "./package.json" },
          // g-666：从组装结果派生（含 lib/ 与 diagrams/），不再手写白名单。
          files: derivedFiles("goal-graph-cli"),
          keywords: ["goal-graph", "cli", "goals", "kanban"],
          ...common,
          engines: { node: NODE_RANGE },
          dependencies: { yaml: "^2.9.1" },
        },
      );
    case "goal-graph-service":
      return baseManifest(
        "goal-graph-service",
        "Local service for goal-graph: Web app + Web API + localhost MCP endpoint (127.0.0.1 only, read-only by default).",
        {
          main: "./core/service/serve.js",
          exports: {
            ".": "./core/service/serve.js",
            "./server": "./core/service/server.js",
            "./mcp": "./core/service/mcp.js",
            "./package.json": "./package.json",
          },
          // g-666：同上，从组装结果派生。
          files: derivedFiles("goal-graph-service"),
          keywords: ["goal-graph", "service", "mcp", "web"],
          ...common,
          ...hostEngineFields(),
          dsh: { promptAssets: { layout: "merged", dir: "./prompts" } },
        },
      );
    case "goal-graph-skills":
      return baseManifest(
        "goal-graph-skills",
        "Agent skills for goal-graph / dsh-graph: dsh-graph (board usage) and dsh-graph-supervisor (supervisor guide).",
        {
          main: "./install.mjs",
          bin: { "goal-graph-skills": "./bin/goal-graph-skills.mjs" },
          exports: { ".": "./install.mjs", "./package.json": "./package.json" },
          files: derivedFiles("goal-graph-skills"),
          keywords: ["goal-graph", "skills", "agent"],
          ...common,
          engines: { node: NODE_RANGE },
        },
      );
    case "goal-graph-mcp":
      return baseManifest(
        "goal-graph-mcp",
        "MCP adapter for goal-graph with config generators for Claude Code, Codex and OpenCode (no tokens in config files).",
        {
          main: "./lib/index.mjs",
          bin: { "goal-graph-mcp": "./bin/goal-graph-mcp.mjs" },
          exports: { ".": "./lib/index.mjs", "./package.json": "./package.json" },
          files: derivedFiles("goal-graph-mcp"),
          keywords: ["goal-graph", "mcp", "claude-code", "codex", "opencode"],
          ...common,
          engines: { node: NODE_RANGE },
        },
      );
    default:
      throw new Error(`未知包：${name}`);
  }
}

function ensureDir(p) {
  mkdirSync(p, { recursive: true });
}

/** 把 dist 内文件复制进包目录（保持相对结构）。 */
function copyDistFiles(pkgDir, rels) {
  for (const rel of rels) {
    const from = join(DIST, rel);
    const to = join(pkgDir, rel);
    ensureDir(dirname(to));
    cpSync(from, to);
    if (rel === "bin/goal-graph.mjs") {
      // 可执行位必须保留，否则全局安装后 CLI 不可直接调用。
      chmodSync(to, 0o755);
    }
  }
}

/** skills 包的源：仓库根 prompts/ 下的技能正文（dsh-graph / dsh-graph-supervisor）。 */
const SKILL_SOURCES = [
  {
    id: "dsh-graph",
    files: [
      { from: "prompts/usage.zh.md", to: "SKILL.zh.md" },
      { from: "prompts/usage.en.md", to: "SKILL.en.md" },
      { from: "prompts/help.zh.md", to: "REFERENCE.zh.md" },
      { from: "prompts/help.en.md", to: "REFERENCE.en.md" },
    ],
  },
  {
    id: "dsh-graph-supervisor",
    files: [
      { from: "prompts/supervisor-guide.zh.md", to: "SKILL.zh.md" },
      { from: "prompts/supervisor-guide.en.md", to: "SKILL.en.md" },
    ],
  },
];

function writeSkillsPackage(pkgDir) {
  for (const skill of SKILL_SOURCES) {
    for (const f of skill.files) {
      const src = join(repoRoot, f.from);
      if (!existsSync(src)) throw new Error(`skills 源缺失：${f.from}`);
      const to = join(pkgDir, "skills", skill.id, f.to);
      ensureDir(dirname(to));
      cpSync(src, to);
    }
    // SKILL.md = 中文正文 + frontmatter（DSH/Claude 技能入口约定：name + description）
    const zh = readFileSync(join(pkgDir, "skills", skill.id, "SKILL.zh.md"), "utf8");
    const firstLine = zh.split("\n").find((l) => l.trim()) ?? "";
    const desc = firstLine.replace(/^#+\s*/, "").trim().slice(0, 200);
    writeFileSync(
      join(pkgDir, "skills", skill.id, "SKILL.md"),
      `---\nname: ${skill.id}\ndescription: ${desc}\n---\n\n${zh}`,
    );
  }
  cpSync(join(repoRoot, "scripts", "pack-skills-install.mjs"), join(pkgDir, "install.mjs"));
  ensureDir(join(pkgDir, "bin"));
  // bin 入口必须是**真正的启动器**：既 import 模块，又显式调用它的 main。
  // 只 `import("../install.mjs")` 时，模块自身的 `argv[1] === import.meta.url` 判定不成立
  // （argv[1] 是本包装器的路径），于是 main() 永不执行、命令静默 exit 0 —— 实测踩到过。
  writeFileSync(
    join(pkgDir, "bin", "goal-graph-skills.mjs"),
    [
      "#!/usr/bin/env node",
      'import { main } from "../install.mjs";',
      'import { fileURLToPath } from "node:url";',
      "try {",
      "  process.exitCode = main(process.argv.slice(2));",
      "} catch (e) {",
      '  process.stderr.write(`goal-graph-skills: ${e.message}\\n`);',
      "  process.exitCode = 1;",
      "}",
      "",
    ].join("\n"),
  );
  chmodSync(join(pkgDir, "bin", "goal-graph-skills.mjs"), 0o755);
}

/** mcp 包源：仓库 scripts/mcp/ 下的适配器与三宿主配置生成器。 */
function writeMcpPackage(pkgDir) {
  cpSync(join(repoRoot, "scripts", "mcp"), join(pkgDir, "lib"), { recursive: true });
  ensureDir(join(pkgDir, "bin"));
  // 同上：必须是启动器，不能只 import（否则 main 不执行、静默 exit 0）。
  writeFileSync(
    join(pkgDir, "bin", "goal-graph-mcp.mjs"),
    [
      "#!/usr/bin/env node",
      'import { run, usage } from "../lib/cli.mjs";',
      "try {",
      "  const r = run(process.argv.slice(2));",
      "  process.stdout.write(r.out);",
      "  process.exitCode = r.code;",
      "} catch (e) {",
      '  process.stderr.write(`goal-graph-mcp: ${e.message}\\n\\n${usage()}\\n`);',
      "  process.exitCode = 2;",
      "}",
      "",
    ].join("\n"),
  );
  chmodSync(join(pkgDir, "bin", "goal-graph-mcp.mjs"), 0o755);
}

/** 从 dsh-graph-host/package.json 派生插件的发布形态（与 build.sh 生成 dist/package.json 同口径）。 */
function writePluginManifest(pkgDir, manifest) {
  writeFileSync(join(pkgDir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
}

/** 组装单个包到 packages/<name>/。 */
export function assemblePackage(name) {
  const pkgDir = join(PACKAGES, name);
  rmSync(pkgDir, { recursive: true, force: true });
  ensureDir(pkgDir);
  // g-666：先放一个**占位** manifest（内容组装需要它存在，但 files 此刻还无从派生），
  // 等全部文件落盘后，再用「从组装结果派生 files」的正式 manifest 覆盖它。
  writeFileSync(join(pkgDir, "package.json"), "{}\n");
  writeFileSync(join(pkgDir, "LICENSE"), LICENSE);

  if (name === "goal-graph-skills") {
    writeSkillsPackage(pkgDir);
  } else if (name === "goal-graph-mcp") {
    writeMcpPackage(pkgDir);
  } else {
    const { files, missing } = filesForPackage(name);
    copyDistFiles(pkgDir, files);
    if (missing.length > 0) {
      process.stderr.write(`⚠️ ${name}: 模块图中不存在的引用（已跳过）：${missing.join(", ")}\n`);
    }
  }
  // 每包一致的 README/INSTALL 由 docs/packages/ 真源复制（单一真源，不手写两份）。
  // g-685：五包**一律**从这里取，`dsh-graph` 不再特殊复制 `dsh-graph-host/README.md`。
  // 包内 README 会随 tarball 发布，任何「最新亮点 / 本版状态 / 版本字面量」都会随版本失活
  // （g-684 事故：包内仍是 v1.3.0 的叙述）；叙述归 CHANGELOG 与 docs/platform-gate.md。
  // 守卫：core/tests/g685-package-readme-guard.test.ts。`dist/README.md` 仍是 host README，与本处无关。
  const docsDir = join(repoRoot, "docs", "packages");
  for (const f of ["README.md", "INSTALL.md"]) {
    const src = join(docsDir, name, f);
    if (!existsSync(src)) {
      // 缺包内 README ⇒ npm 会退化成「无 README」的空白包页；拦在打包层，别等 npm 静默放行。
      if (f === "README.md") throw new Error(`${name}: 缺少 docs/packages/${name}/README.md（包内 README 唯一真源）`);
      continue;
    }
    cpSync(src, join(pkgDir, f));
  }
  // g-666：此刻 `packages/<name>/` 的文件集合已定稿 ⇒ 派生 files 白名单并落正式 manifest
  // （dsh 字段等发布形态也在这份里，layout: merged）。白名单与组装结果因此不可能脱节。
  writePluginManifest(pkgDir, manifestFor(name));
  return pkgDir;
}

export function assembleAll() {
  if (!existsSync(DIST)) throw new Error("缺少 dist/：请先运行 bash scripts/build.sh");
  const out = [];
  for (const name of PACKAGE_NAMES) out.push(assemblePackage(name));
  return out;
}

/** 携带静态资源的包（g-666 判据 4：这三个包必须逐个做真实安装验证）。 */
export const ASSET_PACKAGES = Object.freeze(["dsh-graph", "goal-graph-cli", "goal-graph-service"]);

/**
 * 各包 tarball 内**必须**存在的 Web 静态资源（缺任一个 ⇒ `/lib/*` 404 ⇒ 永远停在登录页）。
 *
 * 为什么按包区分而不是一刀切「三个都要求三项」：
 *   `core/service/web-app.ts` 的 `standaloneAsset()` 是 `serve` 自带 Web 看板的读取者，而
 *   `serve` 只由 `goal-graph-service`（及其内含它的 `goal-graph-cli`）驱动 ⇒ 这两个包**必须**
 *   带齐 `client.js` / `client.css` / `standalone.js`。
 *   `dsh-graph` 是 DSH 宿主插件：看板 UI 由**宿主**渲染，它只需要 `lib/client.js` 供宿主加载，
 *   故其 `assets` 本就不含 `client.css` / `standalone.js` —— 对它的正确校验是「声明的都已进
 *   tarball」，而不是「强行要求三项」，否则会逼出一个与设计不符的假失败。
 */
export const REQUIRED_WEB_ASSETS = Object.freeze({
  "dsh-graph": Object.freeze(["package/lib/client.js"]),
  "goal-graph-cli": Object.freeze([
    "package/lib/client.js",
    "package/lib/client.css",
    "package/lib/standalone.js",
  ]),
  "goal-graph-service": Object.freeze([
    "package/lib/client.js",
    "package/lib/client.css",
    "package/lib/standalone.js",
  ]),
});

/**
 * g-666 校验 A：`assets` 声明了某路径，但 manifest `files` 白名单未覆盖 ⇒ 判红。
 *
 * 只校验「组装目录里**真实存在**的已组装文件」——确实被组装进来却进不了 tarball，这正是
 * g-666 的原发缺陷形态。返回问题清单（空数组即通过）。
 */
export function checkAssetsCoveredByFiles(name) {
  const pkgDir = join(PACKAGES, name);
  const problems = [];
  if (!existsSync(join(pkgDir, "package.json"))) {
    problems.push(`${name}: 未组装（缺 packages/${name}/package.json）`);
    return problems;
  }
  const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const files = Array.isArray(manifest.files) ? manifest.files : null;
  if (files === null) {
    // 无 files 字段 = npm 按默认规则全收，不存在「白名单漏项」问题；但仍要求显式声明，
    // 否则五个包的守卫口径不一致（g-666 起一律派生，不允许残留手写/缺失形态）。
    problems.push(`${name}: manifest 缺少 files 白名单（g-666 要求从组装结果派生并显式写入）`);
    return problems;
  }
  const spec = packageEntries()[name];
  const declared = Array.isArray(spec?.assets) ? spec.assets : [];
  const assembled = assembledFiles(name) ?? [];
  for (const asset of declared) {
    const abs = join(DIST, asset);
    if (!existsSync(abs)) continue; // 未构建出的资产不算本类问题
    const rels = statSync(abs).isDirectory()
      ? walk(abs).map((f) => relative(DIST, f).split(sep).join("/"))
      : [asset];
    for (const rel of rels) {
      // 只对**确实组装进包目录**的文件判定；否则那是「组装阶段就没带上」，由 A′ 另行判定。
      if (!assembled.includes(rel)) {
        problems.push(`${name}: assets 声明 ${asset}（${rel}）但未组装进 packages/${name}/`);
        continue;
      }
      if (!isCoveredByFiles(rel, files)) {
        problems.push(`${name}: assets 声明 ${rel}，但 manifest files 白名单未覆盖 ⇒ npm pack 会丢弃它`);
      }
    }
  }
  return problems;
}

/**
 * g-666 校验 B：tarball 里缺少某资产 ⇒ 判红。
 *
 * 这是**端到端**判定：不看声明、不看白名单，直接读 `out/` 内真实的 .tgz 成员表。
 * 三个含静态资源的包必须含 `package/lib/{client.js,client.css,standalone.js}` 与非空
 * `package/diagrams/`；且 tarball 文件数必须等于组装后的文件数（含 package.json）。
 */
export function checkTarballAssets(pkgDirOut, name) {
  const problems = [];
  const outDir = pkgDirOut;
  const prefix = `${name}-`;
  const candidates = existsSync(outDir)
    ? readdirSync(outDir).filter((f) => f.startsWith(prefix) && f.endsWith(".tgz"))
    : [];
  if (candidates.length === 0) {
    problems.push(`${name}: out/ 内没有 tarball（请先运行 node scripts/pack-packages.mjs --tarballs）`);
    return problems;
  }
  const tgz = join(outDir, candidates.sort().pop());
  const r = spawnSync("tar", ["-tzf", tgz], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) {
    problems.push(`${name}: 无法读取 tarball 成员表 ${candidates.join(",")}：${r.stderr}`);
    return problems;
  }
  const entries = r.stdout.split("\n").filter((l) => l.length > 0);
  const files = entries.filter((e) => !e.endsWith("/"));
  // npm 的 .tgz 成员恒以 package/ 为根。
  const filesInPkg = files.map((e) => (e.startsWith("package/") ? e : `package/${e}`));
  if (ASSET_PACKAGES.includes(name)) {
    for (const want of REQUIRED_WEB_ASSETS[name] ?? []) {
      if (!filesInPkg.includes(want)) problems.push(`${name}: tarball 缺少 ${want}`);
    }
    const diagrams = filesInPkg.filter((e) => e.startsWith("package/diagrams/"));
    if (diagrams.length === 0) problems.push(`${name}: tarball 内 package/diagrams/ 为空或不存在`);
  }
  // 文件数对账：组装后（含 package.json）应逐个进 tarball。
  const assembled = assembledFiles(name);
  if (assembled !== null) {
    const assembledCount = assembled.length + 1; // + package.json
    if (filesInPkg.length !== assembledCount) {
      problems.push(
        `${name}: tarball 文件数 ${filesInPkg.length} ≠ 组装后 ${assembledCount}（相差 ${assembledCount - filesInPkg.length}）`,
      );
    }
    const missing = assembled.filter((rel) => !filesInPkg.includes(`package/${rel}`));
    if (missing.length > 0) {
      problems.push(`${name}: tarball 缺少已组装的 ${missing.length} 个文件：${missing.slice(0, 8).join(", ")}`);
    }
  }
  return problems;
}

/**
 * g-685：包内 README 的「版本叙述」判定（**发布产物**层面的绝对门槛）。
 *
 * 为什么需要：README 会被 npm 无条件打进 tarball 并展示在包页上，但内容质量此前不在任何门禁
 * 范围内 —— g-684 就是这样把「What's new (v1.3.0)」和「v1.3.0 的 Windows 实测记录」打进了 v1.3.1。
 * 包内 README 只该回答「这是什么 / 怎么装 / 去哪看完整文档」；版本叙述归 CHANGELOG，
 * 平台状态明细归 `docs/platform-gate.md`。
 *
 * 与 `core/tests/g685-package-readme-guard.test.ts` 的关系（**同源不同层**）：
 *   守卫测试用的是更严的「组装目录 + 13 条误伤/负向对照」口径；这里是发布链上的绝对门槛，
 *   **不复用测试 helper、不运行测试**，两者判定规则各自独立实现、互为兜底（测试文件不进 tarball，
 *   也不能指望「发布前一定跑过测试」）。
 *
 * 豁免（避免误伤合法内容，实测四包短 README 里确有这几类）：
 *   - 围栏代码块：`npm i -g goal-graph-cli@1.3.1` 这类安装命令，版本号是**安装参数的示例**；
 *   - 依赖约束：JSON 里的 `"pkg": "^1.4.0"` 是**区间声明**，不是本包版本；
 *   - URL 与 IPv4：`127.0.0.1:7801` 会被三段式 semver 正则命中（实测 goal-graph-service /
 *     goal-graph-mcp 各 1 处），它是回环地址，不是版本号。
 * 不做剥离的部分（保持简单）：行内 `` `1.3.1` `` 仍判红 —— 包内 README 本就不该出现本包版本字面量。
 */
const PACKAGE_README_BANNED_HEADINGS = [
  "最新亮点",
  "本版状态",
  "What's new",
  "Status for this release",
  "Release highlights",
];

/** 剥离顺序敏感：先 URL（含 IPv4）→ 围栏代码块 → 依赖约束对。 */
function stripPackageReadmeExempt(text) {
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "") // URL（`http://127.0.0.1:7801` 整体消失）
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "") // 裸 IPv4（含可选端口）
    .replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, "") // 围栏代码块（安装命令示例）
    .replace(/"[^"\n]+"\s*:\s*"[~^]?[0-9][^"\n]*"/g, ""); // 依赖约束 "pkg": "^1.4.0"
}

export function packageReadmeProblems(text) {
  const problems = [];
  const body = stripPackageReadmeExempt(text);
  const semver = [...new Set((body.match(/\bv?\d+\.\d+\.\d+\b/g) ?? []))];
  if (semver.length > 0) {
    problems.push(`含版本号（叙述性版本字面量）：${semver.slice(0, 6).join(", ")}`);
  }
  const banned = PACKAGE_README_BANNED_HEADINGS.filter((h) => body.includes(h));
  if (banned.length > 0) {
    problems.push(`含叙述性章节：${banned.join(", ")}（叙述归 CHANGELOG，平台明细归 docs/platform-gate.md）`);
  }
  return problems;
}

/** g-685：`--check` 层判定 —— 组装目录里的包内 README 必须合规且存在。 */
export function checkPackageReadmes(name) {
  const problems = [];
  const readme = join(PACKAGES, name, "README.md");
  if (!existsSync(readme)) {
    problems.push(`${name}: 包内缺 README.md（唯一真源 docs/packages/${name}/README.md）`);
    return problems;
  }
  for (const p of packageReadmeProblems(readFileSync(readme, "utf8"))) problems.push(`${name} package/README.md: ${p}`);
  return problems;
}

/** g-666：`--check` 的完整校验体（只读，不写盘）。返回问题清单，空即可通过。 */
export function runChecks() {
  const problems = [];
  if (!existsSync(PACKAGES)) {
    problems.push(`未组装：${relative(repoRoot, PACKAGES)} 不存在（请先运行 node scripts/pack-packages.mjs）`);
    return problems;
  }
  for (const name of PACKAGE_NAMES) {
    const manifestPath = join(PACKAGES, name, "package.json");
    if (!existsSync(manifestPath)) {
      problems.push(`${name}: 未组装（缺 package.json）`);
      continue;
    }
    const m = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (m.version !== VERSION) problems.push(`${name} 版本不一致：${m.version} != ${VERSION}`);
    if (m.name !== name) problems.push(`${name}: manifest name 为 ${m.name}`);
    problems.push(...checkAssetsCoveredByFiles(name));
    problems.push(...checkTarballAssets(join(repoRoot, "out"), name));
    problems.push(...checkPackageReadmes(name));
  }
  return problems;
}

/** 计算 tarball：npm pack --dry-run 拿文件清单，再真实 pack。 */
export function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function packTarballs(outDir) {
  ensureDir(outDir);
  const lines = [];
  for (const name of PACKAGE_NAMES) {
    const pkgDir = join(PACKAGES, name);
    const r = spawnSync("npm", ["pack", "--json", "--pack-destination", outDir], {
      cwd: pkgDir,
      encoding: "utf8",
      env: { ...process.env, npm_config_offline: "true", npm_config_audit: "false", npm_config_fund: "false" },
    });
    if (r.status !== 0) throw new Error(`${name}: npm pack 失败\n${r.stderr}`);
    // npm ≥ 11 的 `--json` 输出是「包名 → 元信息」的对象；npm 10 及更早是单元素数组。
    // 两种形状都接受，避免打包脚本在 npm 版本间静默失效。
    const parsed = JSON.parse(r.stdout);
    const meta = Array.isArray(parsed) ? parsed[0] : parsed[Object.keys(parsed)[0]];
    const file = join(outDir, meta.filename);
    const bytes = statSync(file).size;
    lines.push({ name, file: meta.filename, sha256: sha256(file), bytes, entries: meta.entryCount });
  }
  return lines;
}

const isMain = process.argv[1] && normalize(process.argv[1]) === normalize(join(import.meta.dirname, "pack-packages.mjs"));

if (isMain) {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const wantTarballs = args.includes("--tarballs");
  if (!existsSync(DIST)) {
    console.error("❌ 缺少 dist/：请先运行 bash scripts/build.sh（本脚本只读 dist/，不构建）");
    process.exit(1);
  }
  // --check：只校验、不落盘（g-666 起含「assets↔files 覆盖」与「tarball 缺资产」两类判红）。
  if (checkOnly) {
    const problems = runChecks();
    if (problems.length > 0) {
      console.error(`❌ 校验失败：${problems.length} 项问题`);
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log(
      `✅ 校验通过：${PACKAGE_NAMES.length} 个包，版本统一 ${VERSION}；` +
        `assets↔files 覆盖与 tarball 资产（${ASSET_PACKAGES.join(" / ")}）全部就位`,
    );
    process.exit(0);
  }
  const dirs = assembleAll();
  for (const d of dirs) console.log(`  → ${relative(repoRoot, d)}`);
  console.log(`✅ 已组装 ${dirs.length} 个包（版本 ${VERSION}）`);
  if (wantTarballs) {
    const outDir = join(repoRoot, "out");
    const rows = await packTarballs(outDir);
    const lines = ["# dsh-graph / goal-graph v" + VERSION + " tarball 清单（sha256）", ""];
    for (const r of rows) {
      lines.push(`${r.name}\t${r.file}\tsha256=${r.sha256}\tbytes=${r.bytes}\tfiles=${r.entries}`);
    }
    writeFileSync(join(outDir, "SHA256SUMS.txt"), lines.join("\n") + "\n");
    console.log(`✅ tarball 与 sha256 清单：${relative(repoRoot, join(outDir, "SHA256SUMS.txt"))}`);
  }
}
