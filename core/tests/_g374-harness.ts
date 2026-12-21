// g-374 共用宿主桩：注册插件、捕获子代理派发请求、捕获 `subagent/end` 处理器、直连工具与 REST 路由。
//
// 为什么共用：F5（LLM 摘要通道 / 缓存 / 降级 / 归因红线）、F6（报文骨架）、F7（输入预算）三套断言
// 必须落在**同一个**宿主行为上；各写一份桩会让「归因红线」这类跨路径断言出现口径漂移。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { init, createGoal, setCriteria, findGoalFile, loadGoal, saveGoal } from "../ops.ts";
import { readEvents } from "../events.ts";
import { apply } from "../../dist/index.js";
import { ownerConnectionStub, OWNER_HEADER } from "./_http-auth-harness.ts";

export function createHarness() {
  return createHarnessWith({});
}

/**
 * g-469：同宿主桩的**可参数化**入口——用于把「派发 API 形态」当自变量。
 *
 * 宿主 `@deepseek-ai/dsh-subagent` 在 `0.2.1-alpha.2` 把 `startContinuable` 改名为
 * `startActivation`，故派发口径必须两版可测：
 *   · `activation`（**默认**，g-627 起 = 当前支持面）：只有 `startActivation`（扁平 spec，
 *     receipt **刻意不带 `parentSessionId`**，与真实新宿主一致 ⇒ 顺带钉住 `?? null` 兜底）；
 *   · `legacy`：只有 `startContinuable`——只用于「低于下限宿主」的负向夹具（插件必须 fail-closed，
 *     绝不得回退旧名）；
 *   · `both`：两版同时挂着（用于断言旧名**绝不被调用**）；
 *   · `none`：两版皆无（用于断言 fail-closed，不得静默回退）。
 *
 * `capturedRequests` 的既有元素形状（原始 spec；g-627 起是**扁平** spec，`.prompt` / `.label` 直接可读）；
 * 新增的 `capturedVia` 平行记录本次实际走的是哪个方法名。
 */
export type HarnessDispatchApi = "legacy" | "activation" | "both" | "none";

/**
 * g-613：复用空闲专家子代理所需的**宿主面桩**（全部可选；缺省 = 与 g-374 以来逐字一致的行为）。
 *
 * 为什么复用同一桩：复用路径同样要过「准入 → attempt 落盘 → 绑定 → 投递 → 归因 → 结果截获」，
 * 各写一份桩会让「谁被绑定/谁收到提示词/哪个 end 被丢弃」出现口径漂移。
 *   · `childRegistry`：`agents.get` / `agents.isOwnedBy` 的可控返回值（id → { status, ownedBy }）。
 *     未列出的 child 视为 `gone`（不存在于 live registry）。
 *   · `sendMessage`：`subagents.sendMessage` 的行为（accepted / reject / hang）。
 */
export interface ReuseChildStub {
  status?: "running" | "idle" | "unknown";
  /** 允许向其发消息的父 Agent id；缺省 = 任意（测试不关心归属时）。 */
  ownedBy?: string[];
  /**
   * g-625：rc.3 下把该 child 声明为「未管理/陈旧实例」——`subagents.rootOf(child)` 必须抛
   * `SubagentError(UNAUTHORIZED)`。插件只能据此判「归属不可确认」，**不得**判「无归属」。
   */
  unmanaged?: boolean;
  /**
   * g-626：rc.3 下公开的 `session.header.parentSession`（直接创建者会话 id）。
   * 缺省 `"sess-exec"`（= 本夹具主管 execAgent 的会话 id）；`null` = 显式缺失。
   * `rootOf` 抛错时插件回退到该证据判定归属（相等 ⇒ yes / 不等 ⇒ no / 缺失 ⇒ unknown）。
   */
  parentSession?: string | null;
}

export interface ReuseHarnessOptions {
  childRegistry?: Record<string, ReuseChildStub | undefined>;
  sendMessage?: (parent: any, targetId: string, content: any[]) => Promise<string>;
}

export function createHarnessWith(opts: {
  dispatchApi?: HarnessDispatchApi;
  dispatchError?: unknown;
  reuse?: ReuseHarnessOptions;
  /**
   * g-625 / g-627：归属 API 形态（**缺省 `rootOf`** = 当前唯一支持面）：
   *   · `rootOf`（默认）：`agents` **没有** `isOwnedBy`，只有 `subagents.rootOf` + 公开
   *     `session.header.parentSession`（rc.3）。`rootOf` 对 `unmanaged` child 抛 UNAUTHORIZED。
   *   · `legacy`：`agents.isOwnedBy`（rc.1 旧 API）—— 生产侧读取已在 g-627 删除，**仅**用于
   *     「旧分支不得回潮」的负向对照（显式传入时才搭旧桩）。
   */
  ownershipApi?: "legacy" | "rootOf";
  /**
   * g-625：rc.3 子级目录 provider（只提供 `sessionQuery.observeSession`，**不提供** `listChildren`）。
   * 返回 `any[]` = catalog 投影；返回 `null` = **缺 catalog 投影**（必须当不可用/unknown）。
   */
  childCatalog?: () => any[] | null;
}) {
  // g-627：宿主下限提到 >=0.2.2-rc.1 ⇒ 默认桩必须是**当前唯一支持面**（只有 startActivation）。
  // 旧的 `legacy`（只有 startContinuable）不再是默认值；显式传 `"legacy"` 仍可构造「低于下限的宿主」
  // 负向夹具（用于断言插件会 fail-closed，而不是静默回退旧名）。
  const dispatchApi: HarnessDispatchApi = opts.dispatchApi ?? "activation";
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g374-h-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: ws });
  writeFileSync(join(ws, ".gitignore"), ".dsh-graph/\n.worktrees/\n");
  execFileSync("git", ["add", ".gitignore"], { cwd: ws });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@e", "commit", "-qm", "init"], { cwd: ws });
  execFileSync("git", ["branch", "v1.0-test"], { cwd: ws });
  const root = join(ws, ".dsh-graph");
  init(root);
  // g-702 返工：默认主管身份与夹具的 execContext（session=sess-exec）一致，
  // 使主管写工具调用走真实的当前主管授权路径。
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-exec\n", "utf8");
  const capturedRequests: any[] = [];
  const capturedVia: string[] = [];
  const registeredTools: any[] = [];
  const routes: any[] = [];
  const handlers = new Map<string, Array<(info: any) => void>>();
  const webServer = { register: (r: any) => { routes.push(r); return () => {}; } };
  const service: any = {
    list: () => ["spawn"],
    getProvider: (n: string) => (n === "spawn" ? { prepareContinuable: () => {} } : {}),
  };
  const record = (via: string, spec: any, receipt: any) => {
    capturedRequests.push(spec);
    capturedVia.push(via);
    return { childId: `child-${capturedRequests.length}`, ...receipt };
  };
  if (dispatchApi === "legacy" || dispatchApi === "both") {
    service.startContinuable = async (spec: any) => {
      if (opts.dispatchError) throw opts.dispatchError;
      return record("startContinuable", spec, { parentSessionId: "sess-super" });
    };
  }
  if (dispatchApi === "activation" || dispatchApi === "both") {
    service.startActivation = async (spec: any) => {
      if (opts.dispatchError) throw opts.dispatchError;
      // 真实新宿主 receipt = { childId, result, dispose }（无 parentSessionId，g-469 夹具实测）。
      return record("startActivation", spec, {});
    };
  }
  const sentMessages: Array<{ parentId: string; targetId: string; content: any[] }> = [];
  const childRegistry = opts.reuse?.childRegistry ?? null;
  // g-627：缺省走 **rc.3 归属形态**（`rootOf`）。旧 `legacy`（`agents.isOwnedBy`）分支的生产侧读取已在
  // g-627 删除 —— 若仍以 legacy 为缺省，用例会以为在测「归属拒绝」，实际恒为 `unknown`（静默误测）。
  // 仅**显式**传 `ownershipApi: "legacy"` 时才搭旧桩，用于「旧分支不得回潮」的负向对照。
  const ownershipApi = opts.ownershipApi ?? "rootOf";
  if (childRegistry) {
    service.sendMessage = async (parent: any, targetId: string, content: any[]) => {
      sentMessages.push({ parentId: String(parent?.id ?? ""), targetId: String(targetId), content });
      if (opts.reuse?.sendMessage) return opts.reuse.sendMessage(parent, targetId, content);
      return `msg-${sentMessages.length}`;
    };
  }
  // g-625：rc.3 归属形态的 Agent 对象（**对象身份**必须稳定 —— rootOf 的比较口径是 Agent 对象）。
  const execAgent: any = { id: "a1", session: { header: { cwd: ws }, id: "sess-exec" } };
  const supervisorAgent: any = { id: "sess-super", session: { id: "sess-super", header: { cwd: ws } } };
  const childAgentOf = (id: string) => {
    const row = childRegistry?.[String(id)];
    if (!row) return undefined;
    const base: any = { id, status: row.status ?? "idle" };
    // 仅 rc.3 形态补公开 session 头（rc.1 桩形状保持逐字不变，避免影响既有进度/能力断言）。
    // g-626：`parentSession` 可由用例显式指定（`null` = 缺失），缺省仍是本夹具主管会话 "sess-exec"。
    const parentSession = row.parentSession === undefined ? "sess-exec" : row.parentSession;
    return ownershipApi === "rootOf"
      ? {
          ...base,
          session: { id, header: { cwd: ws, ...(parentSession === null ? {} : { parentSession }) } },
        }
      : base;
  };
  if (ownershipApi === "rootOf") {
    // rc.3：`rootOf(agent)` 返回**同一 Agent 对象**的树根；未管理/陈旧实例抛 UNAUTHORIZED。
    service.rootOf = (agent: any) => {
      const id = String(agent?.id ?? "");
      const row = childRegistry?.[id];
      if (row) {
        if (row.unmanaged) {
          throw Object.assign(new Error("agent has no active runtime owner"), { code: "UNAUTHORIZED" });
        }
        if (!row.ownedBy || row.ownedBy.includes("a1")) return execAgent;
        return { id: "other-root", session: { id: "other-root" } };
      }
      if (id === "a1" || id === "sess-super") return agent;
      throw Object.assign(new Error("subagent tree access requires the exact live caller"), { code: "UNAUTHORIZED" });
    };
  }
  // g-625：rc.3 子级目录（`sessionQuery.observeSession`）；缺省不提供该服务（既有桩行为不变）。
  const catalogState = opts.childCatalog ? { observes: 0, disposals: 0 } : null;
  const sessionQuery = opts.childCatalog
    ? {
        observeSession: async () => {
          catalogState!.observes += 1;
          const rows = opts.childCatalog!();
          return {
            ...(rows === null ? {} : { projections: { values: { subagentCatalog: rows } } }),
            [Symbol.dispose]() { catalogState!.disposals += 1; },
          };
        },
      }
    : null;
  const ctx: any = {
    get: (name: string) => {
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "workingDirectory") return { get: () => ws };
      if (name === "sessionQuery" && sessionQuery) return sessionQuery;
      if (name === "agents" && childRegistry && ownershipApi === "rootOf") {
        return {
          // rc.3：没有 isOwnedBy；get/list 返回**稳定身份**的 live Agent。
          get: (id: string) => {
            const key = String(id);
            if (key === "a1") return execAgent;
            if (key === "sess-super") return supervisorAgent;
            return childAgentOf(key);
          },
          list: () => [execAgent, supervisorAgent, ...Object.keys(childRegistry).map(childAgentOf).filter(Boolean)],
        };
      }
      if (name === "agents" && childRegistry) {
        return {
          get: (id: string) => {
            const row = childRegistry[String(id)];
            return row ? { id, session: { id }, status: row.status ?? "idle" } : undefined;
          },
          isOwnedBy: (id: string, _agent: any) => {
            const row = childRegistry[String(id)];
            if (!row) return false;
            if (!row.ownedBy) return true;
            return row.ownedBy.includes(String(_agent?.id ?? ""));
          },
        };
      }
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "webServer") return webServer;
      if (name === "connection") return ownerConnectionStub(); // g-507：测试自有 owner 凭证夹具（经唯一门禁入口）
      if (name === "subagents") return service;
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    webServer,
    tools: { register: (def: any) => { registeredTools.push(def); return () => {}; }, get: () => ({}) },
    on: (evt: string, fn: (info: any) => void) => {
      const list = handlers.get(evt) ?? [];
      list.push(fn);
      handlers.set(evt, list);
      return () => {};
    },
  };
  apply(ctx, { root });
  const toolsByName = new Map(registeredTools.map((t: any) => [t.name, t]));
  const execContext = {
    agent: execAgent,
    signal: new AbortController().signal,
  };
  const call = (name: string, args: any) => {
    const tool = toolsByName.get(name);
    assert.ok(tool, `工具未注册：${name}`);
    return tool.execute(args, execContext);
  };
  /** 触发宿主事件（如 `subagent/end`）。 */
  const emit = (evt: string, info: any) => {
    for (const fn of handlers.get(evt) ?? []) fn(info);
  };
  /** 子代理派发的 label 列表（用于「谁被派发了」的精确断言）。 */
  const labels = () => capturedRequests.map((r) => r?.label ?? "");
  return {
    ws, root, toolsByName, routes, call, emit, labels, capturedRequests, capturedVia, execContext, handlers,
    /** g-627：宿主 ctx（`get(name)` 返回本夹具的服务桩），供直接调用收口 helper 的负向对照使用。 */
    ctx,
    /** g-613：复用路径投递到既有子代理的消息（parent/target/正文）。 */
    sentMessages,
    /** g-625：rc.3 子级目录观察统计（observe 次数 / dispose 次数；缺省 null = 未提供该服务）。 */
    catalogState,
  };
}

export function prepare(h: ReturnType<typeof createHarness>, opts: { title?: string; description?: string } = {}) {
  writeFileSync(join(h.root, "project.yaml"), "supervisor:\n  session: sess-exec\n", "utf8");
  const goal = createGoal(h.root, {
    title: opts.title ?? "F5 摘要", version: "v1.0", actor: "human:gui",
    ...(opts.description ? { description: opts.description } : {}),
  });
  setCriteria(h.root, goal, ["判据 1"], "human:gui");
  const goalFile = findGoalFile(h.root, goal);
  return { goal, goalFile, dir: dirname(goalFile) };
}

/** 派发一个 attempt 并返回 attempt id（同时会捕获 1 次子代理派发）。 */
export async function dispatch(h: ReturnType<typeof createHarness>, goal: string, brief = "做点事") {
  const res = await h.call("graph_start_attempt", { goal, attempt_brief: brief, task_type: "fix" });
  assert.ok(res?.attempt, "派发必须返回 attempt");
  return res.attempt as string;
}

/** 极简 REST 请求/响应桩（readBodyCapped 只用到 data/end/error 事件）。 */
export function restCall(route: any, body: any, method = "POST") {
  const req: any = Readable.from([Buffer.from(JSON.stringify(body), "utf8")]);
  req.method = method;
  req.url = route.path;
  req.headers = { [OWNER_HEADER]: "1" }; // g-507：经门禁入口 ⇒ 带测试自有 owner 凭证
  const res: any = {
    code: 0, payload: null,
    writeHead(code: number) { this.code = code; },
    end(text: string) { this.payload = JSON.parse(text); },
  };
  return route.handler(req, res).then(() => res);
}

/** g-613：直接构造一条「目标正在执行/已交付」的事实（不经过工具，避免把被测派发路径绕回来）。 */
export function seedGoalState(root: string, goal: string, attempt: string, childId: string, opts: { status?: string; result?: string } = {}) {
  const file = join(root, "versions", "v1.0", "goals", goal, "goal.md");
  const att = join(root, "versions", "v1.0", "goals", goal, "attempts", attempt, "attempt.md");
  const goalDoc = loadGoal(file);
  if (opts.status) goalDoc.meta.status = opts.status;
  saveGoal(file, goalDoc);
  const attDoc = loadGoal(att);
  attDoc.meta.child_id = childId;
  attDoc.meta.binding_version = (Number(attDoc.meta.binding_version) || 0) + 1;
  if (opts.result) attDoc.meta.result = opts.result;
  saveGoal(att, attDoc);
  return { file, att };
}

/** g-613：读 attempt.md 的 meta（测试断言归属/绑定版本真源）。 */
export function attemptMeta(root: string, goal: string, attempt: string): Record<string, any> {
  return loadGoal(join(root, "versions", "v1.0", "goals", goal, "attempts", attempt, "attempt.md")).meta as Record<string, any>;
}

/** g-613：读整个事件流（断言 attempt.bound / attempt.reused / attempt.reuse_failed 等）。 */
export function readAllEvents(root: string) {
  return readEvents(root);
}
