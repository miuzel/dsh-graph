/** g-507 B 层依赖解析（g-647 收口）：**可复现、可移植、不靠作者机器绝对路径**。
 *
 * 真实宿主栈需要 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-host-webserver`、
 * `@deepseek-ai/dsh-client-connection`（版本与 DSH 宿主一致；本仓库 **不** 声明这些运行时依赖，
 * 它们是宿主侧包）。
 *
 * g-647 起解析**只有两条来源**，都经 `_host-profiles.ts` 的预检（包齐备 / 版本 = profile / 不混栈 / 能力形状）：
 *   ① 显式栈：`DSH_GRAPH_HOST_STACK_DIR` / `G505_HOST_STACK_DIR` / `G507_HOST_STACK_DIR`（任一非空）；
 *   ② 文档固定默认栈：`tmp/host-profiles/<profile>/node_modules/@deepseek-ai`
 *      （profile 由 `DSH_GRAPH_HOST_PROFILE` 指定，缺省 = 参考栈 `0.2.2-rc.5`）。
 *
 * **已删除的旧行为**（它们正是「隐性混合栈 / 跑半小时才发现不对」的来源）：
 *   · `npm root -g` 全局安装自动发现 —— 结果取决于当前机器装了什么，且不记录版本；
 *   · `tmp/g507-host-stack` 私有副本的**自动安装** —— 安装动作不再隐式发生在测试进程里，
 *     改为显式的 `node scripts/host-profile.mjs install <profile>`。
 *
 * 两条来源都拿不到 ⇒ **显式失败**（{@link G507HostStackMissing}），绝不静默跳过、绝不用 mock 顶替。
 * 真实宿主包只在测试里使用；产品代码不 import 任何 `@deepseek-ai/*` 包。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HOST_STACK_TRIO,
  HostProfileError,
  describeHostProfile,
  resolveHostProfile,
  selectHostProfile,
  type HostStackBinding,
} from "./_host-profiles.ts";

/**
 * 宿主栈「三件套」的**版本口径**（g-647 取代旧的 rc.1 字面量 pins）。
 *
 * 不再钉死某一个宿主版本 —— 那样每次宿主升级都要改这里，且「钉住 rc.1」会与声明区间
 * `>=0.2.2-rc.5 <0.2.4-0` 分叉。现在只有一条口径：
 *   · `dsh-*` 三件套必须**整栈同一发布版本**（= 当前 profile 名），这是宿主自身的发布纪律；
 *   · `cordis` 走自己的版本线（host 包 manifest 的 `~x.y.z` 区间决定），只要求**存在且可读**，
 *     不参与跨包同版本比较（rc.5 的 cordis 是 4.1.0，alpha.2/alpha.3 是 4.2.0-alpha.x）。
 *
 * 具体的「是否同一版本 / 是否与 profile 一致」判定全部在 `_host-profiles.ts` 的
 * {@link preflightHostProfile} 里，本文件不复制第二套口径。
 */
export const HOST_STACK_PINS = Object.freeze({
  /** 三件套必须同版本（值 = 当前 profile 的期望版本，由真源表决定）。 */
  samePublishVersion: true,
  /** 不参与跨包同版本的包（独立版本线）。 */
  independent: ["@deepseek-ai/cordis"] as const,
});

const PACKAGES = HOST_STACK_TRIO.map((name) => `@deepseek-ai/${name}`);

/** 依赖缺失（明确失败，不是 skip）。 */
export class G507HostStackMissing extends Error {
  constructor(message: string) {
    super(message);
    this.name = "G507HostStackMissing";
  }
}

function versionOf(scopeDir: string, pkg: string): string | undefined {
  // pkg 形如 "@deepseek-ai/<name>" ⇒ 目录 = <scopeDir>/<name>（scopeDir 已指向 @deepseek-ai）
  const name = pkg.split("/").pop() as string;
  try {
    const manifest = JSON.parse(readFileSync(join(scopeDir, name, "package.json"), "utf8"));
    return typeof manifest?.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 能力探测式的「三件套是否齐备」（取代 g-507 的「版本逐字相等」）。
 *
 * @param version 实测版本
 * @param expected 期望版本（当前 profile 名）
 * @returns 仅当**两者主干 (`major.minor.patch`) 相同**时视为兼容 —— 预发布/修版本字面量可以不同，
 *   但**不同发布版本的 stack 不能被当成同一宿主**（这一点由 `preflightHostProfile` 的混栈检测另行判红）。
 */
export function hostStackCompatible(version: string | undefined, expected: string): boolean {
  if (typeof version !== "string" || !version) return false;
  const trunkOf = (v: string) => v.split(/[+\-]/)[0];
  return trunkOf(version) === trunkOf(expected);
}

/** 哪个 profile 被选中（未显式给出时是文档默认参考栈）。 */
export function hostProfile(): string {
  try {
    return selectHostProfile();
  } catch (error: any) {
    throw new G507HostStackMissing(error?.message ?? String(error));
  }
}

/**
 * 解析宿主栈目录（**不安装**）。返回 `node_modules/@deepseek-ai` 的绝对路径。
 *
 * @returns {{dir: string, source: "explicit-env"|"profile-dir", profile: string}}
 */
export function resolveHostStack(): HostStackBinding {
  try {
    return resolveHostProfile();
  } catch (error: any) {
    if (error instanceof HostProfileError) throw new G507HostStackMissing(error.message);
    throw error;
  }
}

/** 旧名保留（g-507 文档/脚本引用）：现在只是「该 profile 必须显式安装」，不再自动安装。 */
export function privateStackDir(): string {
  return join(process.cwd(), "tmp", "host-profiles", hostProfile());
}

/** 旧名保留：显式安装入口已改到 `node scripts/host-profile.mjs install <profile>`。 */
export function installPrivateCopy(): string {
  const profile = hostProfile();
  throw new G507HostStackMissing(
    `宿主 profile "${profile}" 未安装，且测试进程**不再自动安装**（g-647：安装必须显式发生并留在 tmp/）。\n`
    + `  修复：node scripts/host-profile.mjs install ${profile}`,
  );
}

/**
 * 加载真实宿主栈模块（全部来自同一份已解析目录，已完成预检）。
 * @returns {Promise<{Context: any, WebServer: any, connectionApi: any, dir: string, source: string, profile: string}>}
 */
export async function loadHostStack() {
  const binding = resolveHostStack();
  const dir = binding.dir;
  const url = (pkg: string, file: string) => new URL(`file://${join(dir, pkg, "lib", file)}`).href;
  const { Context } = await import(url("cordis", "index.js"));
  const { WebServer } = await import(url("dsh-host-webserver", "index.js"));
  const connectionApi = await import(url("dsh-client-connection", "index.js"));
  return { Context, WebServer, connectionApi, dir, source: binding.source, profile: binding.profile };
}

/** 当前 profile 的三件套版本（报告/断言用；缺失 = `undefined`）。 */
export function hostStackVersions(binding: HostStackBinding = resolveHostStack()): Record<string, string | undefined> {
  return Object.fromEntries(PACKAGES.map((pkg) => [pkg, versionOf(binding.dir, pkg)]));
}

/** 一行可机读的 profile 摘要（evidence 用）。 */
export function hostStackSummary(): string {
  const binding = resolveHostStack();
  try {
    return describeHostProfile({
      ...binding,
      node: process.version,
      packages: {},
      dsh: versionOf(binding.dir, "dsh"),
      toolExecutor: undefined,
      problems: [],
    });
  } catch {
    return JSON.stringify({ profile: binding.profile, dir: binding.dir, source: binding.source });
  }
}

/** 宿主栈目录是否存在（用于报告，不据此 skip）。 */
export function hostStackAvailable(): boolean {
  try {
    resolveHostStack();
    return true;
  } catch {
    return false;
  }
}

/**
 * g-617：在进程内直构的宿主服务上**跑一遍它们的 `[Service.init]` 钩子**（等价于 cordis 装载时执行）。
 *
 * 为什么必须有它（A/B 两类共 139 例失败的同一根因）：
 *   cordis 只有在服务经 `ctx.plugin()` / fiber 装载时才自动调用 `instance[Service.init]()`；
 *   夹具都是 `new AgentLoop(ctx, …)` **直构**实例，于是：
 *   · `AgentRegistry[Service.init]` 里 `ctx.sessionProjections.register(turnBoundaryProjectionDefinition)`
 *     **从不执行** ⇒ `turnBoundaryProjectionHandle` 永远是 `undefined`
 *     ⇒ `agents.turnBoundaryOf()` 抛 `Cannot read properties of undefined (reading 'stateOf')`（A 类）；
 *   · `AgentLoop[Service.init]` 里 `ctx.agents.setFactory(this)` **从不执行**
 *     ⇒ `agents.create()` 抛 `no agent factory registered (load an agent-loop plugin)`（B 类）。
 *   两类是**同一个**“服务生命周期没被驱动”问题，只是先撞上哪个取决于调用方先碰 `create` 还是先碰 `turnBoundaryOf`。
 *
 * 为什么不是「改用别的公开构造路径」：`turnBoundaryProjectionHandle` 在 0.2.2-rc.1 里**仍然存在**
 * 且仍是 `turnBoundaryOf` 的唯一来源 —— 缺的不是句柄本身，而是**驱动 init 的那一步**。
 * 本函数不替换任何接口，只是把 cordis 本该替我们做的生命周期推进做出来（与 fiber 装载同一语义、同一顺序）。
 *
 * 按**能力探测**工作（判据 4：不得钉死某一宿主版本）：
 *   · 有 `[Service.init]` 就 await（依赖顺序由调用方给出：先 registry 后 loop）；
 *   · 没有该钩子的服务（纯注册型）直接跳过；
 *   · 版本相关的分支全部收敛在 {@link hostStackCompatible} 与这里的两处 `typeof … === "function"` 探测，
 *     不出现任何「本机是 0.2.x 所以…」的硬编码分支。
 *
 * @param services 按**依赖顺序**构造出的服务实例数组（被依赖者在前）。
 * @returns 同一个数组（便于链式使用），但已全部 init 完毕。
 * @throws {G507HostStackMissing} 当**一个**服务都找不到 init 钩子时 —— 说明宿主已改名/移除了该钩子，
 *   此时必须**明确报错**（而不是静默跳过、让下游以晦涩的 `stateOf` / `no agent factory` 报错收场）。
 *   见 {@link serviceInitHookMissing}。
 */
export async function initServiceInstances<T>(services: readonly T[]): Promise<readonly T[]> {
  // cordis 的 Service.init 是 `Symbol.for("cordis.init")`（lib/index.js：`Service.init = symbols.init`），
  // 用 Symbol.for 取同一个全局注册符号，避免依赖某个具体包导出的常量名。
  const INIT = Symbol.for("cordis.init");
  let ran = 0;
  for (const service of services) {
    const init = (service as any)?.[INIT];
    if (typeof init === "function") { await init.call(service); ran += 1; }
  }
  if (services.length > 0 && ran === 0) {
    // 兜底（主管要求）：钩子整体消失 ⇒ 明确失败。若未来宿主把 init 改到别处，这里会点名说清楚，
    // 而不是让 139 个用例各自抛出「读不到 stateOf」这种看不出根因的错。
    throw new G507HostStackMissing(
      `宿主服务生命周期钩子缺失：${services.map((s) => (s as any)?.constructor?.name ?? "?").join(", ")} `
      + `均未提供 Symbol.for("cordis.init") 钩子。cordis 可能已重命名/移除 Service.init —— `
      + `请按新宿主的公开装配方式更新 core/tests/_host-stack.ts 的 initServiceInstances()（不要 skip 用例）。`,
    );
  }
  return services;
}

