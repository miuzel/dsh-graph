/**
 * g-661 判据 1/9（BLOCK 3 返工）：**真实宿主 + 真实事件接线**端到端。
 *
 * 与上一版的关键差别：本版**不另建测试私有 poller**，而是直接使用
 * `apply()` 在 `dsh-graph-host/index.js` 里注册的**真实** `ctx.on("agent/status")` /
 * `ctx.on("agent/created")` → `onStatus` / `onCreated` / `armRootFor` → 真实 `RequestAuthority`
 * → 真实 `agent.send(message,"next-turn",true)`。测试只通过**公开入口**（看板路由的
 * write/claim/ack）与**真实宿主事件**（`h.fake.hold()` 让真实 `h.parent` 真的跑 running→idle）
 * 来驱动，绝手工调用 `arm`/`markDirty`/`noteStatus`。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs, { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeRealHost } from "./_g610-real-host.ts";
import { getRequestRuntime, getRequestGateway } from "../../dist/index.js";
import { readEvents } from "../events.ts";
import { requestRootFingerprint } from "../requests.ts";
import * as distBoardNotes from "../../dist/core/board-notes.js";

/**
 * g-686 att-003：宿主 `graph_*` 工具面的**真源** = `dsh-graph-host/index.js` 的 `const tools = [...]`
 * （`apply()` 里 `tools.map((t) => ctx.tools.register(t.def))` 是唯一注册路径，逐字来自该数组）。
 *
 * 为什么不从 `READ_ONLY_COMMAND_NAMES` / `WRITE_MODE_COMMAND_NAMES` 推导：那两份清单是 **MCP/Web
 * 服务面**（44 名），与宿主工具面（59 名）不是同一集合——`graph_start_attempt` / `graph_help` /
 * `graph_memory_recall` 等 31 个工具只在宿主注册，而 `graph_board` / `graph_events` 等 17 个只在
 * 服务面注册。用服务的清单去断言宿主计数会**静默放行**大批真实注册面变化。
 */
const HOST_TOOL_DEF_NAMES: readonly string[] = (() => {
  const src = readFileSync(join(import.meta.dirname, "../../dsh-graph-host/index.js"), "utf8");
  const start = src.indexOf("  const tools = [");
  assert.ok(start >= 0, "必须在 dsh-graph-host/index.js 里找到 `const tools = [` 定义表");
  // 从 `[` 起做**括号配平**扫描（工具定义内含嵌套对象/数组/字符串），取出整张表再取 name。
  let i = src.indexOf("[", start);
  let depth = 0;
  let end = -1;
  for (; i < src.length; i += 1) {
    if (src[i] === "[") depth += 1;
    else if (src[i] === "]") {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  assert.ok(end > start, "工具定义表的括号必须配平");
  const names = Array.from(src.slice(start, end).matchAll(/name:\s*"([a-z_]+)"/g), (m) => m[1]);
  assert.ok(names.length > 0, "工具定义表必须至少解析出一个工具名");
  return names;
})();

/** 按事件名读事件流（诊断用）。 */
const eventsOf = (root: string, name: string) => readEvents(root).filter((e) => e.event === name);

/** 等一个条件成立（真实宿主事件是异步的；有界轮询，不引入真实长等待）。 */
async function until(fn: () => boolean, label: string, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`超时未满足：${label}`);
}

/** 汇总主管会话日志（真实 transcript）。 */
const transcriptOf = (h: any) => JSON.stringify(h.parent.session.log ?? []);

/** 经**真实插件 HTTP** 取只读诊断（g-755 用例拆分时漏迁的 helper，从原文件原样恢复）。 */
const requestsUrl = (h: any) => `/api/dsh-graph/requests?workspace=${encodeURIComponent(h.ws)}`;
const getRequestStatus = async (h: any, cookie: string) => {
  const r = await h.http.request("GET", requestsUrl(h), { cookie });
  return { status: r.status, body: r.body };
};

test("g-668 BLOCKER#1（插件侧 HTTP GET）：活体主管在线 ⇒ GET 与 POST 都报 supervisorBound=true", async (t) => {
  const h = await makeRealHost({ http: true });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();

  // 真实主管在线：makeRealHost 把 parent 真实会话登记进 project.yaml，且该 Agent 真实存在。
  const get1 = await getRequestStatus(h, cookie);
  assert.equal(get1.status, 200, `GET 必须 200：${JSON.stringify(get1.body)}`);
  assert.equal(get1.body?.ok, true);
  assert.equal(get1.body?.supervisorBound, true,
    `活体主管在线时 GET 必须报 true（缺陷形态：恒 false）—— 实得 ${JSON.stringify(get1.body)}`);
  assert.match(String(get1.body?.rootFingerprint), /^[a-f0-9]{16}$/, "GET 必须同时给出页面根指纹");

  // 同一刻 POST 必须给出**相同**答案（缺陷形态：GET=false 而 POST=true，自相矛盾）。
  const post = await h.http.request("POST", requestsUrl(h), { cookie },
    { action: "note", reason: "两态交叉对账", expected_root_fingerprint: get1.body.rootFingerprint });
  assert.equal(post.status, 201, `无接收方/有接收方都要照写：${JSON.stringify(post.body)}`);
  assert.equal(post.body?.supervisorBound, get1.body?.supervisorBound,
    "GET 与 POST 对同一刻接收方状态的结论必须一致（BLOCKER#1 的直接回归）");
  assert.equal(post.body?.supervisorBound, true);
});

test("g-668 BLOCKER#1（插件侧 HTTP GET）：无主管登记 ⇒ GET 与 POST 都报 false，且纸条照写落盘", async (t) => {
  const h = await makeRealHost({ http: true });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  // 真实指纹先取到，再抹掉登记（GET 本身不依赖主管，仅用来拿指纹）。
  const fp = (await getRequestStatus(h, cookie)).body.rootFingerprint;
  fs.writeFileSync(join(h.root, "project.yaml"), "modules:\n  request_notes: true\nsupervisor:\n  session: null\n");

  const get2 = await getRequestStatus(h, cookie);
  assert.equal(get2.status, 200);
  assert.equal(get2.body?.supervisorBound, false, "无主管登记时 GET 必须如实报 false（UI 据此提示人工提醒）");
  const post = await h.http.request("POST", requestsUrl(h), { cookie },
    { action: "note", reason: "无主管也照写", expected_root_fingerprint: fp });
  assert.equal(post.status, 201, "无接收方不得再被拒写");
  assert.equal(post.body?.supervisorBound, false);
  assert.equal(post.body?.supervisorBound, get2.body?.supervisorBound, "GET 与 POST 必须一致");
  const todo = join(h.root, "requests", "todo");
  assert.equal(fs.existsSync(todo) ? fs.readdirSync(todo).length : 0, 1, "纸条必须真实落盘 todo/");
});

test("g-668 BLOCKER#1（插件侧 HTTP GET）：陈旧主管（登记在册但 Agent 不活跃）⇒ GET 报 false（不误报已送达）", async (t) => {
  const h = await makeRealHost({ http: true });
  t.after(() => h.shutdown());
  const cookie = await h.http.mintOwnerCookie();
  const fp = (await getRequestStatus(h, cookie)).body.rootFingerprint;
  fs.writeFileSync(join(h.root, "project.yaml"), "modules:\n  request_notes: true\nsupervisor:\n  session: sess-stale-supervisor\n");

  const get3 = await getRequestStatus(h, cookie);
  assert.equal(get3.status, 200);
  assert.equal(get3.body?.supervisorBound, false,
    "project.yaml 有静态字符串但无 live Agent ⇒ 绝不能被当成在线接收方");
  const post = await h.http.request("POST", requestsUrl(h), { cookie },
    { action: "note", reason: "陈旧主管也照写", expected_root_fingerprint: fp });
  assert.equal(post.status, 201, "陈旧主管同样不是拒写条件");
  assert.equal(post.body?.supervisorBound, false);
  assert.equal(post.body?.supervisorBound, get3.body?.supervisorBound, "GET 与 POST 必须一致");
});
