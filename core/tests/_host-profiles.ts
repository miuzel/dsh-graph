/** g-647：**真实宿主 profile 矩阵**——「在哪个宿主上跑」的唯一真源。
 *
 * 为什么需要它：g-645 回归曾在 `G505_HOST_STACK_DIR` / `G507_HOST_STACK_DIR` / `DSH_GATE_DSH_ROOT`
 * 全为空的情况下，由 helper 静默回落到「本机全局安装的某个 DSH」，跑到几十分钟后才暴露跨版本差异；
 * 又一次整层无输出被反复取消/重启，单次消耗约两小时。根因是三件事：
 *   ① 「跑的是哪个宿主」没有被显式声明（隐式 = 当前机器全局，可能随时漂移）；
 *   ② 包/版本/能力失配只在**用到那一个包时**才炸，而不是运行前一次性报出；
 *   ③ 栈解析散落在多个 helper 里，各自的回落顺序不同（`G505_HOST_STACK_DIR || G507_…`，g612 甚至重复同一变量）。
 *
 * 本文件收口三件事：
 *   · {@link HOST_PROFILES}：声明区间内的明确 profile（`0.3.0-rc.4` / `0.4.0-alpha.1` / `0.4.0-rc.1`）；
 *   · {@link resolveHostProfile}：显式栈（环境变量）**或**文档固定默认栈（`tmp/host-profiles/<version>/`），
 *     任何其它来源（本机全局安装、私有副本自动安装）都**不做隐式回落**——找不到就给出精确的修复命令；
 *   · {@link preflightHostProfile}：运行前核对*包齐备 + 版本 = profile + 三个关键包同版本（不混栈）+
 *     工具执行器/注册表能力形状*，任何一项不符即 fail-closed 并报告**实际 DSH/关键包版本、Node 版本、栈目录**。
 *
 * 边界：本文件只做**环境判定**，不装配宿主、不安装依赖、不改产品代码；真实宿主包只在测试里 import，
 * 产品代码始终不 import 任何 `@deepseek-ai/*` 包。
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";

/**
 * 声明支持的宿主 profile（与 `dsh-graph-host/package.json` 的 `engines.dsh` =
 * `>=0.3.0-0 <0.5.0-0` 一一对应；`g466`/`g627` 守卫该区间，本表**不得**超出它）。
 *
 * 顺序有语义：第一个是「参考栈」——`scripts/run-tests.mjs` 全集默认用它（见 docs/host-test-environment.md）。
 * 每个 profile 都必须能跑真实宿主专题；矩阵**不**把完整全集按 profile 数乘开。
 */
export const HOST_PROFILES = Object.freeze([
  /** 参考栈：0.3.x 线（本机 `dsh --version` 实测线；semver 正式版 0.3.0 在 npm 尚未发布，
   * 用已发布的 0.3.0-rc.4 作真实参考栈，落在 `>=0.3.0` 区间内）。 */
  "0.3.0-rc.4",
  /** 声明区间上段（0.4.x 线）：`dsh-subagent` 把 provider 的 `prepareContinuable()` 方法换成
   * `continuable: true` 布尔位，且 `dsh-session-store` 从 `dsh-session` 拆成独立包。 */
  "0.4.0-alpha.1",
  /** 0.4.x 线 RC：g-766 实测宿主（npm 已发布 0.4.0-rc.1）；与 alpha.1 同线，验证 0.4.0 RC 不回归。 */
  "0.4.0-rc.1",
] as const);

export type HostProfile = (typeof HOST_PROFILES)[number];

/** 参考栈：单参考栈 full 与「无参权威入口」固定用它。 */
export const REFERENCE_HOST_PROFILE: HostProfile = HOST_PROFILES[0];

/** 参考栈名（函数形态，避免各套件 import 常量时静默抄一份）。 */
export function referenceHostProfile(): HostProfile {
  return REFERENCE_HOST_PROFILE;
}

/** 三个 profile 都必须具备的「栈三件套」（与 `_host-stack.ts` 的 `HOST_STACK_PINS` 同源口径）。 */
export const HOST_STACK_TRIO = Object.freeze(["cordis", "dsh-host-webserver", "dsh-client-connection"] as const);

/** 真实宿主夹具（`_g610-real-host.ts`）逐条装配的包：缺任何一个都在预检里点名，而不是等 `import` 才炸。 */
export const HOST_FIXTURE_PACKAGES = Object.freeze([
  "dsh",
  "cordis",
  "dsh-host-webserver",
  "dsh-client-connection",
  "dsh-agent",
  "dsh-agent-loop",
  "dsh-llm",
  "dsh-session",
  "dsh-session-projection",
  "dsh-session-persistence-jsonl",
  "dsh-system-prompt",
  "dsh-tools",
  "dsh-fs-local",
  "dsh-working-directory",
  "dsh-subagent",
] as const);

/** 工具执行器/注册表：0.2.2–0.2.3-alpha.2 发布前者，0.2.3-alpha.3 起改为后者（旧供电路径保留）。 */
export const TOOL_EXECUTOR_PACKAGES = Object.freeze(["dsh-tool-executor-native", "dsh-tool-registry-native"] as const);

/** 显式栈环境变量，按优先级。与旧 helper 的 `G505_`/`G507_` 名字兼容（不再各自回落不同顺序）。 */
const STACK_ENV_KEYS = ["DSH_GRAPH_HOST_STACK_DIR", "G505_HOST_STACK_DIR", "G507_HOST_STACK_DIR"] as const;

/** profile 缺省时回落到的参考栈——**文档固定默认栈**，不是「本机当前全局」。 */
export const DEFAULT_HOST_PROFILE: HostProfile = REFERENCE_HOST_PROFILE;

/**
 * 私有栈根目录：`<cwd>/tmp/host-profiles`。
 *
 * 硬约束（判据 2）：安装、npm 缓存、`DSH_HOME`、测试 workspace 都必须落在仓库 `tmp/` 内；
 * 这里的 `tmp/` 是**当前工作树**的 `tmp/`，所以本 helper 绝不用绝对机器路径。
 */
export function hostProfilesRoot(): string {
  return resolve(process.cwd(), "tmp", "host-profiles");
}

/**
 * g-740（方案 B：按版本共享只读宿主栈 + 每 worktree 私有运行态）。
 *
 * 共享只读栈根：`DSH_GRAPH_SHARED_HOST_STACK_DIR`（显式）或仓库根的 `tmp/host-stack/`（固定默认）。
 * - 「仓库根」= 主工作树：linked worktree 的 `.git` 是文件，指向主树 `.git/worktrees/<name>`；
 *   由此定位主树根，使所有 worktree 看到**同一份**共享栈（不在其它 attempt 的 tmp 里查找）。
 * - 以 `DSH_GRAPH_HOST_STACK_DIR` / `G505_…` / `G507_…` 显式整栈目录运行时，整栈优先（source=explicit-env）。
 * - 共享栈只读：写入由 `host-profile.mjs install-shared` 一次完成并 chmod a-w；入口只做只读核对。
 */
export function sharedHostStackRoot(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = String(env.DSH_GRAPH_SHARED_HOST_STACK_DIR ?? "").trim();
  if (explicit) return resolve(explicit);
  return resolve(sharedRepoRootPath(), "tmp", "host-stack");
}

export function sharedProfileDir(profile: HostProfile, env: NodeJS.ProcessEnv = process.env): string {
  return join(sharedHostStackRoot(env), profile);
}

export function sharedProfileScopeDir(profile: HostProfile, env: NodeJS.ProcessEnv = process.env): string {
  return join(sharedProfileDir(profile, env), "node_modules", "@deepseek-ai");
}

/** 主工作树根（仓库本身；worktree 经 `.git` 的 gitdir 指回去）。 */
export function sharedRepoRootPath(cwd: string = process.cwd()): string {
  let cur = resolve(cwd);
  for (;;) {
    const dotGit = join(cur, ".git");
    if (existsSync(dotGit)) {
      try {
        const stat = statSync(dotGit);
        if (stat.isDirectory()) return cur;
        const text = readFileSync(dotGit, "utf8");
        const match = /^gitdir:\s*(.+)\s*$/m.exec(text);
        if (match) {
          const gitdir = resolve(cur, match[1].trim());
          const common = join(gitdir, "commondir");
          let gitCommon = gitdir;
          if (existsSync(common)) gitCommon = resolve(gitdir, readFileSync(common, "utf8").trim());
          // git 公共目录 = 主树 `.git/`；主树根是其父目录（git 公共目录若不在 `.git` 名下则退回当前目录）
          if (basename(gitCommon) === ".git") return resolve(gitCommon, "..");
          return resolve(gitCommon);
        }
      } catch { /* fall through */ }
      return cur;
    }
    const parent = resolve(cur, "..");
    if (parent === cur) return resolve(process.cwd());
    cur = parent;
  }
}

/** 某个 profile 的私有栈目录（安装前缀）。 */
export function profileDir(profile: HostProfile): string {
  return join(hostProfilesRoot(), profile);
}

/** 某个 profile 的 `node_modules/@deepseek-ai` 目录（夹具实际加载的目录）。 */
export function profileScopeDir(profile: HostProfile): string {
  return join(profileDir(profile), "node_modules", "@deepseek-ai");
}

/** 预检失败：**不做隐式回落**，只报出精确原因与修复命令。 */
export class HostProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostProfileError";
  }
}

/** 从 package.json 读包版本；不存在/不可解析都返回 `undefined`（由调用方决定是否判红）。 */
export function packageVersionIn(scopeDir: string, pkg: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(scopeDir, pkg, "package.json"), "utf8"));
    return typeof manifest?.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

/** 包的入口文件是否齐备（版本对但没构建产物同样不可用）。 */
function hasEntry(scopeDir: string, pkg: string): boolean {
  return existsSync(join(scopeDir, pkg, "lib", "index.js"));
}

/** 判断一个字符串是否是本表声明的 profile。 */
export function isHostProfile(value: unknown): value is HostProfile {
  return typeof value === "string" && (HOST_PROFILES as readonly string[]).includes(value);
}

/** 解析 profile 名：显式参数 → `DSH_GRAPH_HOST_PROFILE` → 参考栈（**不**取本机全局版本）。 */
export function selectHostProfile(explicit?: string, env: NodeJS.ProcessEnv = process.env): HostProfile {
  const raw = explicit ?? env.DSH_GRAPH_HOST_PROFILE ?? "";
  const name = String(raw).trim();
  if (!name) return DEFAULT_HOST_PROFILE;
  if (!isHostProfile(name)) {
    throw new HostProfileError(
      `未知宿主 profile：${JSON.stringify(name)}；必须是 ${HOST_PROFILES.map((p) => `"${p}"`).join(" / ")} 之一`
      + `（声明区间 = dsh-graph-host/package.json 的 engines.dsh）。本表只列已实测宿主，不扩大到 0.3.1 线及以上。`,
    );
  }
  return name;
}

/** 一条解析结果：`dir` 是 `…/node_modules/@deepseek-ai`，`source` 说明为什么选它（报告里必须带上）。 */
export interface HostStackBinding {
  profile: HostProfile;
  dir: string;
  /** `explicit-env` = 环境变量显式指定；`shared-stack` = 共享只读栈（`tmp/host-stack/<profile>/` 或 `DSH_GRAPH_SHARED_HOST_STACK_DIR`）；`profile-dir` = 本 worktree 私有栈目录。 */
  source: "explicit-env" | "shared-stack" | "profile-dir";
  /** 显式指定时用的环境变量名（报告用）。 */
  envKey?: string;
}

/**
 * 解析栈目录。**只认两个来源**，不做「全局安装自动发现」：
 *   ① 显式：`DSH_GRAPH_HOST_STACK_DIR` / `G505_HOST_STACK_DIR` / `G507_HOST_STACK_DIR`（任一非空）；
 *   ② 固定默认栈：`tmp/host-profiles/<profile>/node_modules/@deepseek-ai`。
 *
 * 两者都没有 ⇒ 抛 {@link HostProfileError}，并把**精确的安装命令**写进错误信息
 * （装上以后不会再「跑到半小时才发现缺包」）。绝不静默回落到全局安装——那正是本目标要消灭的漂移源。
 */
export function resolveHostProfile(explicit?: string, env: NodeJS.ProcessEnv = process.env): HostStackBinding {
  return resolveHostProfileFrom(explicit, env, { allowPrivateFallback: true });
}

/**
 * 运行入口用（判据 1/2）：只认显式栈或共享只读栈，**不**回落到本 worktree 私有 `tmp/host-profiles/`；
 * 共享栈缺失/失配时直接报出可执行的 `install-shared <profile>`，不遍历其它树、不回落全局宿主。
 */
export function resolveSharedHostProfile(explicit?: string, env: NodeJS.ProcessEnv = process.env): HostStackBinding {
  return resolveHostProfileFrom(explicit, env, { allowPrivateFallback: false });
}

function resolveHostProfileFrom(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv,
  opts: { allowPrivateFallback: boolean },
): HostStackBinding {
  const profile = selectHostProfile(explicit, env);
  for (const key of STACK_ENV_KEYS) {
    const value = String(env[key] ?? "").trim();
    if (!value) continue;
    const dir = resolve(value);
    if (!/node_modules[\\/]@deepseek-ai$/.test(dir)) {
      throw new HostProfileError(
        `${key}=${value} 必须指向宿主栈的 \`node_modules/@deepseek-ai\` 目录（例：`
        + `${profileScopeDir(profile)}）；收到的是 ${dir}。`,
      );
    }
    if (!existsSync(dir)) {
      throw new HostProfileError(`${key}=${value} 指到的目录不存在：${dir}（先按下面的命令准备该栈，或改回默认 profile）`);
    }
    return { profile, dir, source: "explicit-env", envKey: key };
  }
  const sharedDir = sharedProfileScopeDir(profile, env);
  if (existsSync(sharedDir)) {
    return { profile, dir: sharedDir, source: "shared-stack" };
  }
  if (opts.allowPrivateFallback) {
    const privateDir = profileScopeDir(profile);
    if (existsSync(privateDir)) return { profile, dir: privateDir, source: "profile-dir" };
  }
  const privateHint = opts.allowPrivateFallback
    ? `  或在当前 worktree 私有安装：node scripts/host-profile.mjs install ${profile}\n`
    : "";
  throw new HostProfileError(
    `宿主 profile "${profile}" 尚未在共享只读栈就绪：查找路径 ${sharedDir} 不存在。\n`
    + `  修复（在共享栈根按版本安装一次；缓存/日志只在当前 worktree tmp/，不遍历其它树、不回落全局宿主）：\n`
    + `    node scripts/host-profile.mjs install-shared ${profile}\n`
    + privateHint
    + `  或显式指向已有栈：DSH_GRAPH_HOST_STACK_DIR=<某 DSH 的 node_modules/@deepseek-ai>`,
  );
}

/** 结构化预检报告：**每一次真实宿主测试都必须能打印它**（判据 1 的「记录」就落在这里）。 */
export interface HostProfileReport {
  profile: HostProfile;
  source: HostStackBinding["source"];
  dir: string;
  node: string;
  /** `@deepseek-ai` 下各包的实测版本（只记本次关心的那些）。 */
  packages: Record<string, string | undefined>;
  /** `dsh` 包自报的版本（缺失 = 骨架栈，判红）。 */
  dsh: string | undefined;
  /** `dsh-tool-executor-native` 存在则为它，否则 `dsh-tool-registry-native`；两者皆无 = fail-closed。 */
  toolExecutor: string | undefined;
  problems: string[];
}

/**
 * 运行前预检。**只读**，可直接被测试、脚本、入口调用。
 *
 * 判红条件（fail-closed）：
 *   · 夹具需要的包缺任何一个（含没有 `lib/index.js` 构建产物）；
 *   · `dsh` 版本 ≠ profile 名（栈目录与 profile 不一致）；
 *   · 栈三件套或夹具主体包之间**版本不一致**（混栈：把 alpha.2 的 dsh 和 alpha.3 的 dsh-tools 拼在一起）；
 *   · 工具执行器/注册表两包皆缺（宿主能力形状不符）。
 *
 * 返回 `problems[]` 而不是直接 throw：调用方（测试/脚本）自己决定是断言还是打印；
 * {@link assertHostProfile} 负责「有问题就抛」。
 */
export function preflightHostProfile(binding: HostStackBinding): HostProfileReport {
  const problems: string[] = [];
  const names = [...HOST_FIXTURE_PACKAGES, ...TOOL_EXECUTOR_PACKAGES];
  const packages: Record<string, string | undefined> = {};
  for (const name of names) packages[name] = packageVersionIn(binding.dir, name);

  for (const name of HOST_FIXTURE_PACKAGES) {
    if (packages[name] === undefined) problems.push(`缺包：@deepseek-ai/${name}（${join(binding.dir, name)} 无 package.json）`);
    // `dsh` 本体是 CLI 骨架（bin = lib/bin.js，无 lib/index.js），只有夹具 import 的 `dsh-*` 包需要构建产物。
    else if (name !== "dsh" && !hasEntry(binding.dir, name)) problems.push(`缺构建产物：@deepseek-ai/${name}/lib/index.js 不存在`);
  }

  const dsh = packages.dsh;
  if (dsh !== undefined && dsh !== binding.profile) {
    problems.push(`栈与 profile 不一致：dsh 实测 ${dsh}，profile 声明 ${binding.profile}（不要用别的栈冒充该 profile）`);
  }

  // 混栈检测：三件套与夹具主体包必须同版本。唯一允许不同的是 cordis（独立版本线，只按其自身规则校验）。
  const versioned = HOST_FIXTURE_PACKAGES.filter((name) => name !== "dsh" && name !== "cordis");
  const seen = new Set<string>();
  for (const name of versioned) {
    const value = packages[name];
    if (value === undefined) continue;
    seen.add(value);
  }
  if (seen.size > 1) {
    const detail = versioned.map((n) => `${n}@${packages[n] ?? "missing"}`).join(", ");
    problems.push(`混栈：栈内 dsh-* 包版本不一致（${detail}）—— 必须整栈同一发布版本`);
  }
  if (dsh !== undefined && seen.size === 1 && !seen.has(dsh)) {
    problems.push(`混栈：dsh@${dsh} 与其余 dsh-* 包版本 ${[...seen].join("/")} 不一致`);
  }

  const toolExecutor = TOOL_EXECUTOR_PACKAGES.find((name) => packages[name] !== undefined);
  if (!toolExecutor) {
    problems.push(`缺能力：${TOOL_EXECUTOR_PACKAGES.join(" 与 ")} 均不在栈内 ⇒ 工具批次无法执行（TOOL_EXECUTOR_UNAVAILABLE）`);
  }

  return {
    profile: binding.profile,
    source: binding.source,
    dir: binding.dir,
    node: process.version,
    packages,
    dsh,
    toolExecutor,
    problems,
  };
}

/** 预检 + 有问题即抛（错误信息含完整报告，含 Node 版本与栈目录）。 */
export function assertHostProfile(binding: HostStackBinding): HostProfileReport {
  const report = preflightHostProfile(binding);
  if (report.problems.length > 0) {
    throw new HostProfileError(
      `宿主 profile "${report.profile}" 预检失败（dir=${report.dir}，node=${report.node}）：\n  - ${report.problems.join("\n  - ")}\n`
      + `  修复：node scripts/host-profile.mjs install ${report.profile}（重装该 profile 的私有栈）`,
    );
  }
  return report;
}

/**
 * 「真实宿主测试正在用哪个栈」的**统一入口**：所有真实宿主套件都走这里，而不是各自 `||` 回落。
 *
 * 返回值额外带上 `report`，调用方可直接打印进证据（`describeHostProfile` 一行 JSON）。
 */
export function resolveVerifiedHostStack(explicit?: string, env: NodeJS.ProcessEnv = process.env) {
  const binding = resolveHostProfile(explicit, env);
  const report = assertHostProfile(binding);
  return { ...binding, report };
}

/** 一行可机读的 profile 描述（evidence 用；不含换行）。 */
export function describeHostProfile(report: HostProfileReport): string {
  return JSON.stringify({
    profile: report.profile,
    dsh: report.dsh,
    node: report.node,
    toolExecutor: report.toolExecutor,
    source: report.source,
    dir: report.dir,
  });
}

/**
 * 按**栈实际形状**装载并安装「工具执行器 / 工具注册表」——取代各套件里写死的
 * `load("dsh-tool-executor-native")` + `tools.setExecutor(new NativeToolExecutor(ctx))`。
 *
 * 两条真实能力分支（都必须保留，不得只留一条）：
 *   · 0.2.2-rc.5 ~ 0.2.3-alpha.2：`dsh-tool-executor-native` 导出 `NativeToolExecutor`，
 *     由宿主插件 `apply(ctx)` 安装到 `ctx.tools.setExecutor(...)`（本函数仍走它的公开 `apply`）；
 *   · 0.2.3-alpha.3 起：改为 `dsh-tool-registry-native` 导出 `NativeToolRegistry`，`apply(ctx)` 安装为
 *     `ctx.tools.setRoot(...)`。旧路径**不能**用 `setExecutor` 冒充，宿主会以 TOOL_EXECUTOR_UNAVAILABLE 收场。
 *
 * 两个包都缺 / 都不导出 `apply` ⇒ 抛 {@link HostProfileError}（fail-closed，绝不 skip、绝不 mock 顶替）。
 * 返回被测包名与其导出符号，供调用方记录进证据。
 */
export async function installToolRuntimeCapability(
  scopeDir: string,
  ctx: any,
): Promise<{ package: string; symbol: string; loaded: any }> {
  for (const name of TOOL_EXECUTOR_PACKAGES) {
    if (!hasEntry(scopeDir, name)) continue;
    const loaded: any = await import(`file://${join(scopeDir, name, "lib", "index.js")}`);
    if (typeof loaded.apply !== "function") {
      throw new HostProfileError(`@deepseek-ai/${name} 未导出 apply(ctx) ⇒ 无法按宿主插件方式安装工具执行能力（${scopeDir}）`);
    }
    await loaded.apply(ctx);
    const symbol = loaded.NativeToolRegistry ? "NativeToolRegistry" : "NativeToolExecutor";
    return { package: name, symbol, loaded };
  }
  throw new HostProfileError(
    `宿主栈缺少工具执行器/注册表包（${TOOL_EXECUTOR_PACKAGES.join(" 与 ")} 均不在 ${scopeDir}）⇒ fail-closed`,
  );
}

/**
 * g-647：**owner launch token 的能力探测**——宿主签发的 owner cookie 由谁 mint。
 *
 * 实测结论（三个 profile 逐版核对，见 docs/host-test-environment.md 的「能力缺口」一节）：
 *   · `0.2.2-rc.5`：`connection` 句柄**自带** `authenticatedUrl(base)` + `authorizeIndex(req,res)`，
 *     B2/B3 等「真实宿主签发 owner cookie」用例可直接跑；
 *   · `0.2.3-alpha.2` / `0.2.3-alpha.3`：认证拆到独立插件 `dsh-host-authentication-token`，`BrowserAuth`
 *     **不导出**、只在插件 `apply()` 内自建并以闭包形式被验证器隐式持有，公开面只留 `authenticate`。
 *     即 alpha.2+ 的宿主动机**不再对外提供**「替我 mint 一个 launch token URL / 交换成 cookie」的入口。
 *
 * 因此本函数在 alpha.2+ 上**明确 fail-closed**（抛 {@link HostProfileError}），由调用方把它转成
 * 「该 profile 无此能力」的显式失败——**不是** skip、**不是**用 mock/自造签名器顶替。要在 alpha.2+ 上
 * 跑这类用例，需要向宿主方索取一个公开 mint 面（或在声明区间里另立一个可核验的接缝），
 * 那是本目标的**范围外**决定（改动宿主或扩大声明面）。
 */
export interface OwnerAuthSurface {
  /** `connection-handle`：rc.5 形状，连接句柄自带 mint 面。 */
  flavor: "connection-handle";
  /** 该 profile 上真实 mint 一次 owner cookie（返回 `Cookie` 头值）。 */
  mint: (origin: string) => Promise<string>;
  /** 撤销临时资源（rc.5 分支为空操作）。 */
  dispose: () => Promise<void>;
}

/** 认证插件包名（alpha.2 起宿主单独发布）。 */
export const HOST_AUTH_TOKEN_PACKAGE = "dsh-host-authentication-token";

/** 在 `authorizeIndex` 的响应汇上执行一次 token→cookie 交换（走宿主自己的实现）。 */
function exchangeToken(auth: any, origin: string): string {
  const url = auth.authenticatedUrl(`${origin}/`);
  const token = new URL(url).searchParams.get("token");
  if (!token) throw new HostProfileError("认证面未携带 launch token");
  let status = 0;
  let setCookie: string | undefined;
  auth.authorizeIndex({ method: "GET", url: `/?token=${encodeURIComponent(token)}`, headers: { host: new URL(origin).host } }, {
    writeHead(code: number, headers: any) { status = code; setCookie = headers?.["set-cookie"]; },
    end() {},
  });
  if (![302, 303].includes(status) || !setCookie) throw new HostProfileError("真实 token 交换失败（宿主未签发 owner cookie）");
  return setCookie.split(";")[0] as string;
}

/** 该宿主句柄是否自带 mint 面（能力探测，不是版本比较）。 */
export function hasOwnerAuthHandle(connection: any): boolean {
  return typeof connection?.authenticatedUrl === "function" && typeof connection?.authorizeIndex === "function";
}

/**
 * 按能力选分支：有 mint 面 → 真实走宿主；没有 → fail-closed 点名缺口。
 * @param connection 真实 `ctx.get("connection")` 句柄
 * @param profile 当前 profile 名（只用于错误信息，不参与判定）
 */
export async function ownerAuthSurface(connection: any, profile: string): Promise<OwnerAuthSurface> {
  if (hasOwnerAuthHandle(connection)) {
    return {
      flavor: "connection-handle",
      mint: async (origin: string) => exchangeToken(connection, origin),
      dispose: async () => {},
    };
  }
  throw new HostProfileError(
    `宿主 profile "${profile}" 没有公开的 owner launch-token mint 面：\`connection\` 句柄只含 transport 面，`
    + `alpha.2+ 的认证实例（BrowserAuth）不导出、只由 ${HOST_AUTH_TOKEN_PACKAGE} 内部持有`
    + `（公开面仅 authenticate）。该 profile 上无法在不自造签名器的前提下签发真实 owner cookie ⇒ `
    + `这条能力分支需要宿主提供公开 mint 面（或另立已核实接缝），属本目标范围外的决定。`,
  );
}

/**
 * 判据 2 的整层入口前置：`dir` 必须解析到仓库 `tmp/` 内（安装、缓存、`DSH_HOME`、测试 workspace 都在此）。
 * 返回规范化后的目录；不满足时给出**可照抄**的修复值，由调用方 fail-closed。
 */
export function requireInsideRepoTmp(dir: string, what = "TMPDIR") {
  const real = (() => { try { return realpathSync(dir); } catch { return resolve(dir); } })();
  const root = (() => { try { return realpathSync(repoTmpRootPath()); } catch { return repoTmpRootPath(); } })();
  if (real === root || real.startsWith(root + sep)) return { ok: true as const, dir: real };
  return {
    ok: false as const,
    reason: `${what}=${real} 不在仓库 tmp/ 内（${root}）。本项目要求临时/中间文件统一放仓库根 tmp/，`
      + `且本目标判据 2 明确要求「安装、缓存、DSH_HOME 与测试 workspace 均在仓库 tmp/ 内」。`
      + ` 请设置 ${what}=${join(root, "run")}。`,
  };
}

/**
 * **祖先链前置**：仓库 `tmp/` 自身及其祖先不得有 `.dsh-graph`。
 *
 * 为什么必须显式判：`locateGraphRoot` 的「非工作区」语义是「沿 cwd 向上找不到看板」——
 * 若 `tmp/` 的祖先链上正好有看板（典型：**attempt 工作树位于主工作树 `.worktrees/` 之下**，
 * 而主工作树根有 `.dsh-graph`），那组用例无论 TMPDIR 指哪都必然失败，且失败与产品无关。
 * 这里在运行前一次性点名，而不是让 6 个用例各自报超时。
 */
export function repoTmpAncestorBoard(): string | null {
  // 只在本模块无法 import locate 时退化（避免循环依赖）：用 fs 沿祖先找同名目录。
  let cur = repoTmpRootPath();
  for (;;) {
    if (existsSync(join(cur, ".dsh-graph"))) return cur;
    const parent = resolve(cur, "..");
    if (parent === cur) return null;
    cur = parent;
  }
}

/** 仓库 `tmp/` 的绝对路径（判据 2 的唯一允许落点）。 */
export function repoTmpRootPath(): string {
  return resolve(process.cwd(), "tmp");
}

/** `dir` 是否落在仓库 `tmp/` 内（判据 2：安装/缓存/DSH_HOME/workspace 都不得写到 tmp 外）。 */
export function isInsideRepo(tmpRoot: string, dir: string): boolean {
  const root = resolve(tmpRoot);
  const target = resolve(dir);
  return target === root || target.startsWith(root + sep);
}
