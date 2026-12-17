/**
 * g-661 判据 2/7/8：插件侧接入的**零干扰**与**能力缺失 fail-closed**。
 *
 * 断言对象是真实的 `dsh-graph-host/index.js`（经 `dist/index.js`），用 mock ctx 驱动：
 *   · 工具注册面恒为 55（判据 8：只增不减；本目标**不新增**任何工具）；
 *   · 宿主缺 `onEvent`（无 `ctx.on`）或缺 `tools.restrict` ⇒ 纸条通道不启用、写可读诊断；
 *   · 两种缺失下**其余功能照常**（工具注册、看板 apply 不抛）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { init } from "../ops.ts";
import { apply, getRequestRuntime } from "../../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));

/** 捕获 stderr 的诊断行（apply 期写入）。 */
function captureStderr(fn: () => void): string[] {
  const lines: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; }) as never;
  try { fn(); } finally { process.stderr.write = original as never; }
  return lines;
}

function fixture(options: { withOn?: boolean; withRestrict?: boolean } = {}) {
  const ws = mkdtempSync(join(tmpdir(), "g661-plugin-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  const registered: { name: string }[] = [];
  const listeners = new Map<string, (info: unknown) => void>();
  const ctx: Record<string, unknown> = {
    get: () => undefined,
    effect: (fn: () => unknown) => fn(),
    tools: {
      register: (def: { name: string }) => { registered.push(def); return () => {}; },
      get: () => ({}),
    },
  };
  if (options.withOn !== false) {
    ctx.on = (event: string, fn: (info: unknown) => void) => { listeners.set(event, fn); return () => listeners.delete(event); };
  }
  if (options.withRestrict !== false) (ctx.tools as Record<string, unknown>).restrict = () => () => {};
  return { ws, root, registered, listeners, ctx };
}

/** 应用一次并在用例结束时**必定卸载**（`getRequestRuntime` 是模块级单例，不卸载会串污染后续用例）。 */
function usePlugin(t: { after: (fn: () => void) => void }, f: ReturnType<typeof fixture>) {
  let disposer: (() => void) | null = null;
  let threw: unknown = null;
  const lines = captureStderr(() => {
    try { disposer = apply(f.ctx as never, { root: f.root }) as () => void; } catch (e) { threw = e; }
  });
  t.after(() => { try { disposer?.(); } catch { /* 卸载失败不影响断言 */ } });
  return { lines, threw: threw as unknown, disposer: () => disposer };
}

test("criterion 8（方案 1）：注册面 55 → 59，只增不减", (t) => {
  const f = fixture();
  usePlugin(t, f);
  assert.equal(f.registered.length, 59, "工具注册数 55 -> 59（判据 8：只增不减；g-686 新增 graph_set_goal_scope）");
  const names = f.registered.map((d) => d.name);
  assert.equal(new Set(names).size, 59, "不得重复注册");
  // 方案 1（负责人裁决）：消费侧确实新增了两个工具——但只允许**这两个**，且仅限消费；
  // 写入/诊断仍走看板路由（见 requests-g661-real-host / g507 路由矩阵）。
  assert.deepEqual(
    names.filter((n) => /request/i.test(n)).sort(),
    ["graph_ack_request", "graph_claim_request"],
    "纸条相关工具只允许这两个消费工具",
  );
});

test("criterion 2: 纸条通道启用时也不改动消息流/会话状态（不伪造事件）", (t) => {
  const f = fixture();
  usePlugin(t, f);
  assert.equal(f.registered.length, 59);
  // 本插件只订阅宿主**既有**生命周期事件；纸条通道自己额外订阅的就是 agent/status 与 agent/created。
  assert.ok(f.listeners.has("agent/status"), "纸条轮询依赖 agent/status（回合结束信号）");
  assert.ok(f.listeners.has("agent/created"), "新会话创建时补布防");
  // 本目标绝不 emit 伪造事件、也不写 user/model 消息：mock ctx 未提供 emit，若代码尝试 emit 会抛。
  assert.equal(typeof (f.ctx as Record<string, unknown>).emit, "undefined", "ctx 无 emit ⇒ 代码未依赖伪造事件通道");
});

test("criterion 7: 宿主缺 tools.restrict ⇒ 纸条通道不启用并给可读诊断，工具面不受影响", (t) => {
  const f = fixture({ withRestrict: false });
  const run = usePlugin(t, f);
  assert.equal(run.threw, null, "缺能力绝不能让 apply 抛错（否则会话创建回滚）");
  assert.equal(f.registered.length, 59, "59 个工具照常注册");
  const diagnostic = run.lines.join("");
  assert.match(diagnostic, /看板纸条通道未启用/, "必须有可读诊断");
  assert.match(diagnostic, /tools\.restrict/, "诊断必须点名缺失的接口");
  assert.match(diagnostic, /不受影响/, "必须说明其余功能不受影响");
  assert.equal(getRequestRuntime(), null, "能力缺失 ⇒ 运行时为 null（不半启动）");
  // 注意：`agent/status` 也由关照/保活等**既有**子系统订阅，不能据此判定纸条通道是否启用；
  // 纸条通道的启用真源是 `getRequestRuntime()`（上面已断言为 null）与诊断行。
  assert.ok(!/纸条轮询.*已启用/.test(diagnostic), "不得出现「已启用」的假象");
});

test("criterion 7: 宿主缺 onEvent（无 ctx.on）⇒ 同样 fail-closed 且不误伤其他功能", (t) => {
  const f = fixture({ withOn: false });
  const run = usePlugin(t, f);
  assert.equal(run.threw, null, "缺 onEvent 也不得抛错");
  assert.equal(f.registered.length, 59);
  const diagnostic = run.lines.join("");
  assert.match(diagnostic, /agent\/status/, "诊断必须点名 onEvent(\"agent/status\")");
  assert.equal(getRequestRuntime(), null);
});

test("criterion 7: 能力齐备时通道启用，且卸载 disposer 不抛（可重复调用）", (t) => {
  const f = fixture();
  const run = usePlugin(t, f);
  const disposer = run.disposer();
  assert.equal(typeof disposer, "function");
  assert.notEqual(getRequestRuntime(), null, "能力齐备 ⇒ 运行时存在");
  assert.doesNotThrow(() => disposer!());
  assert.equal(getRequestRuntime(), null, "卸载后观测句柄清空");
  assert.doesNotThrow(() => disposer!(), "卸载幂等：重复调用不抛");
});

test("criterion 7: GUIDE_HINT 零增量——纸条细节不进入引导提示词资产", () => {
  // 判据 7：不向子代理/普通会话提示词写入纸条文件路径与格式细节（§8.4 增量为 0 字符）。
  // 真源资产在仓库根 `prompts/`（`dsh-graph-host/prompts/` 只镜像一份由构建复制）。
  for (const lang of ["zh", "en"]) {
    const text = readFileSync(join(here, "..", "..", "prompts", `guide-hint.${lang}.md`), "utf8");
    assert.ok(!/requests?\/todo|\.dsh-graph\/requests|hmac|request_id|纸条/i.test(text), `guide-hint.${lang}.md 不得出现纸条路径/格式细节`);
  }
});


test("方案 1：两个纸条消费工具已注册，且调用面不接受调用方自报身份", (t) => {
  const f = fixture();
  usePlugin(t, f);
  const byName = new Map(f.registered.map((d: any) => [d.name, d]));
  for (const n of ["graph_claim_request", "graph_ack_request"]) {
    assert.ok(byName.has(n), `${n} 必须注册`);
    const params = (byName.get(n) as any)?.parameters ?? {};
    const props = params.properties ?? params;
    // 参数不暴露 session_id / actor / verified —— 身份只能来自宿主注入的 ex.agent.session.id。
    assert.ok(!Object.hasOwn(props, "session_id"), `${n} 不得接受调用方自报 session_id`);
    assert.ok(!Object.hasOwn(props, "actor"), `${n} 不得接受调用方自报 actor`);
    assert.ok(!Object.hasOwn(props, "verified"), `${n} 不得接受调用方自报 verified`);
  }
});
