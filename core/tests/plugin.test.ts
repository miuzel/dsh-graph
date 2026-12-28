/** 插件工具输出的无损 JSON 回归测试（防止 undefined 字段这类问题再现）。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { init, findGoalFile, loadGoal, loadCard, createGoal, setCriteria, transition, readSupervisorSession } from "../ops.ts";
import { resolveRoot } from "../root.ts";
import { readEvents } from "../events.ts";
import { apply } from "../../dist/index.js";

function initDispatchGit(ws: string) {
  execFileSync("git", ["init", "-q", ws]);
  execFileSync("git", ["-C", ws, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-qm", "fixture"]);
  execFileSync("git", ["-C", ws, "branch", "v-t-test"]);
}

function assertLossless(v: unknown): void {
  assert.deepEqual(JSON.parse(JSON.stringify(v)), v, "输出必须是无损 JSON");
}

test("全部 graph_* 工具在 mock ctx 下可执行且输出无损 JSON", async () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-plugin-"));
  initDispatchGit(ws);
  const root = join(ws, ".dsh-graph");
  init(root);
  // g-702 返工：写工具要求当前主管会话；夹具登记并注入真实主管会话身份。
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: plugin-sup\n", "utf8");
  const registered: any[] = [];
  const ctx = {
    get: () => undefined, // 无 subagents 服务 → 走降级分支
    effect: (fn: () => unknown) => fn(),
    tools: {
      register: (def: any) => {
        registered.push(def);
        return () => {};
      },
      get: () => ({}),
    },
  };
  apply(ctx as any, { root });
  assert.equal(registered.length, 64); // 全量 64 个 graph_* 工具（g-701 新增 graph_batch_manage）

  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = {
    agent: { id: "plugin-agent", session: { id: "plugin-sup", header: { cwd: ws } } },
    signal: new AbortController().signal,
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const out = await byName.get(name)!.execute(args, exec);
    assertLossless(out);
    return out as any;
  };

  const { goal } = await call("graph_create_goal", { title: "t", version: "v-t" });
  const critOut = await call("graph_set_criteria", { goal, criteria: ["通过"] });
  assert.match(critOut.warnings_note, /已保存/, "g-750（G-11）：graph_set_criteria 返回说明明确已保存");
  assert.match(critOut.warnings_note, /无需重试/, "g-750（G-11）：明确无需重试去清空 warnings");
  // g-137：带 version 的目标初始状态已是 planning，无需再迁移
  const { card } = await call("graph_add_card", { goal, title: "c", kind: "text", scope: "goal" });
  // 无宿主会话上下文时不得建立绑定；成功输出在 bind-collect-card.test.ts 验证。
  await assert.rejects(() => call("graph_bind_collect_card", { goal, card, child_id: "child-t" }), /graph_start_attempt/);
  await call("graph_fill_card", { goal, card, text: "内容" });
  await call("graph_review_card", { goal, card });
  // g-304：graph_convert_card_to_shared / graph_convert_card_to_owned 工具封装
  const { card: ownedCard } = await call("graph_add_card", { goal, title: "转共享测试", kind: "text", scope: "goal" });
  await call("graph_convert_card_to_shared", { goal, card: ownedCard });
  // 转换后 id 变为 shared-*，从 goal 的 context_cards 获取新 id 再转回
  const goalDoc = loadGoal(findGoalFile(root, goal));
  const sharedCardId = goalDoc.meta.context_cards.find((c: string) => c.startsWith("shared-"));
  await call("graph_convert_card_to_owned", { goal, card: sharedCardId });
  const att = await call("graph_start_attempt", { goal });
  assert.equal(att.child_id, null); // 无 subagents → 降级
  assert.ok(typeof att.note === "string");
  // g-150：graph_record_attempt_handoff 登记返工 handoff
  const hf = await call("graph_record_attempt_handoff", {
    goal,
    source_attempts: [att.attempt],
    failures: "失败点",
    constraints: "禁止项",
    baseline: "基线",
    verification: "npm test",
  });
  assert.ok(hf.handoff, "返回 handoff id");
  const rs = await call("graph_report_status", { goal, attempt: att.attempt, status: "测试中" });
  assert.match(rs.note, /仅更新看板/, "g-750（G-13）：graph_report_status 返回说明明确仅更新看板");
  assert.match(rs.note, /不投递/, "g-750（G-13）：明确不投递");
  assert.match(rs.note, /不唤醒/, "g-750（G-13）：明确不唤醒");
  // g-753（G-12）：状态仍 in_progress 时的完成态汇报返回只读 next_step（不自动迁移）。
  const rsDone = await call("graph_report_status", { goal, attempt: att.attempt, status: "本轮完成", state: "done" });
  assert.match(rsDone.next_step, /graph_transition\(goal="[^"]+", to="review"\)/, "g-753：完成态汇报给出提交 review 的下一步");
  assert.equal(loadGoal(findGoalFile(root, goal)).meta.status, "in_progress", "g-753：next_step 不自动迁移状态");
  await call("graph_abandon_attempt", { goal, attempt: att.attempt, reason: "放弃测试" });
  const rss = await call("graph_report_supervisor_status", { status: "主管调度中" });
  assert.match(rss.note, /仅更新看板/, "g-750（G-13）：graph_report_supervisor_status 返回说明明确仅更新看板");
  assert.match(rss.note, /不投递/);
  assert.match(rss.note, /不唤醒/);
  assert.match(byName.get("graph_report_supervisor_status").description, /仅更新看板，不投递、不唤醒/, "g-750（G-13）：工具说明明确仅更新看板、不投递/不唤醒");
  assert.match(byName.get("graph_report_status").description, /仅更新看板，不投递、不唤醒/, "g-750（G-13）：工具说明明确仅更新看板、不投递/不唤醒");
  const { readSupervisorStatus, readSupervisorStatusAt } = await import("../ops.ts");
  assert.equal(readSupervisorStatus(root), "主管调度中");
  assert.equal(typeof readSupervisorStatusAt(root), "number");
  await call("graph_amend_goal", { goal, note: "测试修订", append: "补充：修订内容" });
  await call("graph_move_goal", { goal, to: "standalone" });
  const v = await call("graph_validate", {});
  assert.deepEqual(v.problems, []);
  const r = await call("graph_rebuild", {});
  assert.deepEqual(r.drift, []);
});

// ===== g-113：host 工具 root 跟随会话 workspace（session.header.cwd → sandboxPolicy → process.cwd 兜底） =====

function hostCtx(extra: Record<string, unknown> = {}) {
  const registered: any[] = [];
  return {
    registered,
    ctx: {
      get: (name: string) => (name === "sandboxPolicy" ? extra.sandboxPolicy ?? undefined : undefined),
      effect: (fn: () => unknown) => fn(),
      tools: {
        register: (def: any) => { registered.push(def); return () => {}; },
        get: () => ({}),
      },
    } as any,
  };
}

test("g-113 host 工具按 session.header.cwd 建目标（不用服务进程 cwd）", async () => {
  const base = mkdtempSync(join(tmpdir(), "dsh-graph-host-ws-"));
  const ws = join(base, "proj");
  const { registered, ctx } = hostCtx();
  apply(ctx, {}); // 无 config.root → 完全由会话 workspace 决定
  // g-702 返工：写工具要求当前主管会话；夹具登记并注入真实主管会话身份。
  init(join(ws, ".dsh-graph"));
  writeFileSync(join(ws, ".dsh-graph", "project.yaml"), "supervisor:\n  session: g113-sup\n", "utf8");
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = { agent: { session: { id: "g113-sup", header: { cwd: ws } } }, signal: new AbortController().signal };
  const out = await byName.get("graph_create_goal")!.execute({ title: "ws 目标" }, exec);
  const goalFile = findGoalFile(join(ws, ".dsh-graph"), out.goal);
  assert.ok(goalFile.startsWith(join(ws, ".dsh-graph")), "目标落在会话 workspace 的 .dsh-graph");
  // 进程 cwd（服务进程沙箱根）下即使有同名 id（per-root 顺序 g-001 会撞仓库自身目标），
  // 内容也绝不是本次创建的——标题不同即证明数据没落到服务进程 cwd
  const cwdRoot = resolveRoot({}, process.cwd());
  let cwdTitle: string | null = null;
  try { cwdTitle = loadGoal(findGoalFile(cwdRoot, out.goal)).meta.title; } catch { /* 进程 cwd 项目没有同名目标 */ }
  assert.notEqual(cwdTitle, "ws 目标", "数据未落到服务进程 cwd 的项目");
});

test("g-113 host 工具兜底 sandboxPolicy.workspaceRoot（无 session header 时）", async () => {
  const base = mkdtempSync(join(tmpdir(), "dsh-graph-host-ws-"));
  const ws = join(base, "proj2");
  const { registered, ctx } = hostCtx({ sandboxPolicy: { workspaceRoot: ws } });
  apply(ctx, {});
  // g-702 返工：写工具要求当前主管会话；会话仍无 header.cwd（继续测 sandboxPolicy 兜底）。
  init(join(ws, ".dsh-graph"));
  writeFileSync(join(ws, ".dsh-graph", "project.yaml"), "supervisor:\n  session: g113-sp\n", "utf8");
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = { agent: { session: { id: "g113-sp" } }, signal: new AbortController().signal }; // 无 header.cwd → 走 sandboxPolicy
  const out = await byName.get("graph_create_goal")!.execute({ title: "sp 目标" }, exec);
  const goalFile = findGoalFile(join(ws, ".dsh-graph"), out.goal);
  assert.ok(goalFile.startsWith(join(ws, ".dsh-graph")), "目标落在 sandboxPolicy.workspaceRoot 的 .dsh-graph");
});

test("g-113 graph_start_attempt 注入目标相对路径以 workspace 根为基准（.dsh-graph/versions/...）", async () => {
  const base = mkdtempSync(join(tmpdir(), "dsh-graph-host-rel-"));
  const ws = join(base, "proj");
  initDispatchGit(ws);
  init(join(ws, ".dsh-graph"));
  // g-702 返工：写工具要求当前主管会话；夹具登记并注入真实主管会话身份。
  writeFileSync(join(ws, ".dsh-graph", "project.yaml"), "supervisor:\n  session: s1\n", "utf8");
  const goalId = createGoal(join(ws, ".dsh-graph"), { title: "rel 目标", version: "v-t", actor: "test" });
  setCriteria(join(ws, ".dsh-graph"), goalId, ["判据一"], "test");
  let capturedPrompt = "";
  const registered: any[] = [];
  const ctx = {
    get: (name: string) => name === "subagents" ? {
      list: () => ["spawn"],
      getProvider: () => ({ prepareContinuable: () => {} }),
      startActivation: async (opts: any) => {
        capturedPrompt = opts.prompt?.[0]?.text ?? "";
        return { childId: "child-x" };
      },
    } : undefined,
    effect: (fn: () => unknown) => fn(),
    tools: {
      register: (def: any) => { registered.push(def); return () => {}; },
      get: () => ({}),
    },
  };
  apply(ctx as any, {});
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = { agent: { id: "a1", session: { header: { cwd: ws }, id: "s1" } }, signal: new AbortController().signal };
  const out = await byName.get("graph_start_attempt")!.execute({ goal: goalId }, exec);
  assert.equal(out.child_id, "child-x");
  // 子代理工作目录 = workspace 根 → 相对路径必须含 .dsh-graph 前缀（此前 relative(rootFor,...) 会漏掉它）
  const expected = relative(ws, findGoalFile(join(ws, ".dsh-graph"), goalId));
  assert.ok(capturedPrompt.includes(expected), `prompt 含 workspace 根基准相对路径：${expected}`);
  assert.ok(capturedPrompt.includes(".dsh-graph/versions/v-t/goals/"), "路径带 .dsh-graph 前缀（不是 versions/... 裸相对）");
});

// ===== g-202：graph_start_attempt 统一覆盖 Goal execution 与 card collection =====

test("g-202 graph_start_attempt：无 card 创建并绑定 Goal attempt、ready→in_progress", async () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g202-exec-"));
  initDispatchGit(ws);
  const root = join(ws, ".dsh-graph");
  init(root);
  // g-702 返工：写工具要求当前主管会话；夹具登记并注入真实主管会话身份。
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: super\n", "utf8");
  // g-378：ready 目标派发要求目标描述非空（空描述须先 graph_set_description 补写）。
  const goal = createGoal(root, {
    title: "执行目标", version: "v-t", actor: "test",
    description: "验证 graph_start_attempt 无 card 时创建并绑定 Goal attempt。",
  });
  setCriteria(root, goal, ["通过"], "test");
  transition(root, goal, "ready", { actor: "test" });
  const registered: any[] = [];
  const ctx = {
    get: (name: string) => name === "subagents" ? {
      list: () => ["spawn"], getProvider: () => ({ prepareContinuable: () => {} }),
      startActivation: async () => ({ childId: "exec-child", parentSessionId: "parent" }),
    } : undefined,
    effect: (fn: () => unknown) => fn(),
    tools: { register: (d: any) => { registered.push(d); return () => {}; }, get: () => ({}) },
  };
  apply(ctx as any, { root });
  const exec = { agent: { session: { id: "super" } }, signal: new AbortController().signal };
  const out = await new Map(registered.map((d) => [d.name, d])).get("graph_start_attempt")!.execute({ goal }, exec);
  assert.match(out.attempt, /^att-/);
  assert.equal(out.child_id, "exec-child");
  assert.equal(loadGoal(findGoalFile(root, goal)).meta.status, "in_progress");
  assert.ok(readEvents(root).some((e) => e.event === "attempt.bound" && e.details.child_id === "exec-child"));
});

test("g-202 graph_start_attempt：合法 card 用标准 prompt 派发并绑定，不创建 Goal attempt", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-g202-card-"));
  init(root);
  // g-702 返工：写工具要求当前主管会话；夹具登记并注入真实主管会话身份。
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: super\n", "utf8");
  const goal = createGoal(root, { title: "收集目标", version: "v-t", actor: "test" });
  const registered: any[] = [];
  let request: any;
  const ctx = {
    get: (name: string) => name === "subagents" ? {
      list: () => ["spawn"], getProvider: () => ({ prepareContinuable: () => {} }),
      startActivation: async (opts: any) => { request = opts; return { childId: "collect-child", parentSessionId: "parent" }; },
    } : undefined,
    effect: (fn: () => unknown) => fn(),
    tools: { register: (d: any) => { registered.push(d); return () => {}; }, get: () => ({}) },
  };
  apply(ctx as any, { root });
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = { agent: { session: { id: "super" } }, signal: new AbortController().signal };
  const card = (await byName.get("graph_add_card")!.execute({ goal, title: "资料", kind: "text" }, exec)).card;
  const brief = "CARD_BRIEF_SENTINEL";
  const out = await byName.get("graph_start_attempt")!.execute({ goal, card, provider: "p", model: "m", attempt_brief: brief }, exec);
  assert.deepEqual(Object.keys(out).sort(), ["card", "child_id", "child_error", "model_route"].sort());
  assert.equal(out.child_id, "collect-child");
  assert.match(request.prompt[0].text, new RegExp(`graph_fill_card\\(goal=\\"${goal}\\", card=\\"${card}`));
  assert.ok(request.prompt[0].text.includes(brief), "card 收集 prompt 应保留 attempt_brief");
  assert.equal(loadGoal(findGoalFile(root, goal)).meta.status, "planning");
  const cardFile = loadCard(root, goal, card).file;
  assert.equal(loadGoal(cardFile).meta.status, "collecting");
  const events = readEvents(root);
  assert.ok(events.some((e) => e.event === "card.collecting"));
  assert.ok(!events.some((e) => e.event === "attempt.started"));
  assert.equal(loadGoal(cardFile).meta.provider, "p");
  assert.equal(loadGoal(cardFile).meta.model, "m");
});

test("g-202 graph_start_attempt：无 subagents/非法 goal-card 返回明确错误且不污染状态", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-g202-errors-"));
  init(root);
  // g-702 返工：写工具要求当前主管会话；夹具登记并注入真实主管会话身份。
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: super\n", "utf8");
  const goal = createGoal(root, { title: "错误目标", version: "v-t", actor: "test" });
  const registered: any[] = [];
  const ctx = { get: () => undefined, effect: (fn: () => unknown) => fn(), tools: { register: (d: any) => { registered.push(d); return () => {}; }, get: () => ({}) } };
  apply(ctx as any, { root });
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = { agent: { session: { id: "super" } }, signal: new AbortController().signal };
  const card = (await byName.get("graph_add_card")!.execute({ goal, title: "资料", kind: "text" }, exec)).card;
  const out = await byName.get("graph_start_attempt")!.execute({ goal, card }, exec);
  assert.equal(out.card, card); assert.equal(out.child_id, null); assert.match(out.child_error, /subagents/);
  assert.equal(loadGoal(loadCard(root, goal, card).file).meta.status, "empty");
  await assert.rejects(() => byName.get("graph_start_attempt")!.execute({ goal: "g-999", card }, exec), /目标不存在/);
  await assert.rejects(() => byName.get("graph_start_attempt")!.execute({ goal, card: "card-nope" }, exec), /卡片不存在/);
});

// ===== g-117：graph_handoff / graph_claim_supervisor（换会话交接工具） =====

test("g-117 graph_handoff / graph_claim_supervisor：生成交接 + claim 会话（幂等）", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-handoff-"));
  init(root);
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: old-session\n");
  createGoal(root, { title: "handoff 目标", version: "v-t", actor: "test" });
  const registered: any[] = [];
  const ctx = {
    get: () => undefined,
    effect: (fn: () => unknown) => fn(),
    tools: {
      register: (def: any) => { registered.push(def); return () => {}; },
      get: () => ({}),
    },
  };
  apply(ctx as any, { root });
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = {
    agent: { id: "a1", session: { id: "session-claim", header: { cwd: root } } },
    signal: new AbortController().signal,
  };
  // g-702 返工：graph_handoff 是主管写工具 ⇒ 先 claim 成为当前主管，再生成交接。
  const c0 = await byName.get("graph_claim_supervisor")!.execute({}, exec);
  assert.equal(c0.supervisor_session, "session-claim");
  // graph_handoff：生成 + 落盘，产物含 board（无 standing memory 时不含环境事实段）
  const h = await byName.get("graph_handoff")!.execute({}, exec);
  assert.equal(h.ok, true);
  assert.match(h.handoff, /handoff 目标/);
  // g-318：无 standing memory 时不应出现硬编码的项目专属事实
  assert.doesNotMatch(h.handoff, /deepseek-official/);
  assert.ok(JSON.parse(JSON.stringify(h)), "输出无损 JSON");
  // graph_claim_supervisor：更新 session + 幂等 + 返回 HANDOFF
  const c1 = await byName.get("graph_claim_supervisor")!.execute({}, exec);
  assert.equal(c1.supervisor_session, "session-claim");
  assert.equal(readSupervisorSession(root), "session-claim");
  assert.equal(c1.changed, false, "g-750：同 session 再次 claim 不再重写 HANDOFF");
  assert.equal(c1.handoff_updated, false);
  assert.equal(c1.handoff, undefined, "g-750：同 session 再次 claim 不返回 HANDOFF 全文");
  assert.match(JSON.stringify(c1), /HANDOFF/, "同 session 再次 claim 返回简短幂等说明");
  const c2 = await byName.get("graph_claim_supervisor")!.execute({}, exec);
  assert.equal(c2.supervisor_session, "session-claim");
  assert.equal(c2.changed, false);
  assert.equal(c2.handoff, undefined);
});

// ===== g-310：graph_get_settings / graph_update_settings 配置管理工具 =====

test("g-310 graph_get_settings：只读查询返回配置 + 路径 + schema 提示", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-get-settings-"));
  init(root);
  // 写入一个含注释的 project.yaml
  writeFileSync(join(root, "project.yaml"), [
    "# 项目配置",
    "executor:",
    "  provider: deepseek-official",
    "  model: deepseek-v3",
    "  mode: standard",
    "supervisor:",
    "  automation:",
    "    scope_planning: human",
    "    rework: ai",
    "prompt_overrides:",
    "  subagent: default",
  ].join("\n"), "utf8");
  const registered: any[] = [];
  const ctx = { get: () => undefined, effect: (fn: () => unknown) => fn(), tools: { register: (d: any) => { registered.push(d); return () => {}; }, get: () => ({}) } };
  apply(ctx as any, { root });
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = { agent: undefined, signal: new AbortController().signal };
  const out = await byName.get("graph_get_settings")!.execute({}, exec);
  assertLossless(out);
  // 配置内容
  assert.equal(out.config.executor.provider, "deepseek-official");
  assert.equal(out.config.executor.model, "deepseek-v3");
  assert.equal(out.config.executor.mode, "standard");
  assert.equal(out.config.supervisor.automation.scope_planning, "human");
  assert.equal(out.config.supervisor.automation.rework, "ai");
  assert.equal(out.config.supervisor.automation.memory_promotion, null); // 未配置
  // 路径
  assert.equal(out.config_path, join(root, "project.yaml"));
  // schema 提示
  assert.ok(Array.isArray(out.schema_hints["supervisor.automation"].keys));
  assert.ok(out.schema_hints["supervisor.automation"].keys.length === 6);
  assert.deepEqual(out.schema_hints["supervisor.automation"].values, ["human", "ai"]);
  assert.ok(out.schema_hints["executor.mode"].includes("standard"));
  assert.ok(out.schema_hints["executor.mode"].includes("minimal"));
  assert.deepEqual(out.schema_hints["prompt_overrides.subagent"].states, ["default", "override", "disable"]);
});

test("g-310 graph_get_settings：无 project.yaml 时返回全 null 默认值", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-get-settings-empty-"));
  init(root);
  const registered: any[] = [];
  const ctx = { get: () => undefined, effect: (fn: () => unknown) => fn(), tools: { register: (d: any) => { registered.push(d); return () => {}; }, get: () => ({}) } };
  apply(ctx as any, { root });
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = { agent: undefined, signal: new AbortController().signal };
  const out = await byName.get("graph_get_settings")!.execute({}, exec);
  assertLossless(out);
  assert.equal(out.config.executor.provider, null);
  assert.equal(out.config.executor.model, null);
  assert.equal(out.config.executor.mode, null);
  assert.equal(out.config.supervisor.automation.scope_planning, null);
  assert.equal(out.config.prompt_overrides.subagent.state, "default");
});

test("g-310 graph_update_settings：合法 patch 成功写入并记 project.config_set 事件", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-update-settings-"));
  init(root);
  writeFileSync(join(root, "project.yaml"), "executor:\n  provider: old-provider\nsupervisor:\n  session: plugin-sup\n  automation:\n    scope_planning: human\n", "utf8");
  const registered: any[] = [];
  const ctx = { get: () => undefined, effect: (fn: () => unknown) => fn(), tools: { register: (d: any) => { registered.push(d); return () => {}; }, get: () => ({}) } };
  apply(ctx as any, { root });
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = {
    agent: { id: "plugin-sup", session: { id: "plugin-sup", header: { cwd: root } } },
    signal: new AbortController().signal,
  };
  const result = await byName.get("graph_update_settings")!.execute({
    patch: {
      executor: { provider: "new-provider", model: "new-model" },
      supervisor: { automation: { rework: "ai" } },
    },
  }, exec);
  assertLossless(result);
  assert.equal(result.ok, true);
  // 验证写入
  const updated = await byName.get("graph_get_settings")!.execute({}, exec);
  assert.equal(updated.config.executor.provider, "new-provider");
  assert.equal(updated.config.executor.model, "new-model");
  assert.equal(updated.config.supervisor.automation.scope_planning, "human"); // 未传的字段不变
  assert.equal(updated.config.supervisor.automation.rework, "ai");
  // 验证事件
  const events = readEvents(root);
  assert.ok(events.some((e) => e.event === "project.config_set" && e.details.fields.includes("executor") && e.details.fields.includes("supervisor")));
});

test("g-310 graph_update_settings：非法 patch 拒绝且原文件不变", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-update-settings-reject-"));
  init(root);
  const original = "executor:\n  provider: good-provider\nsupervisor:\n  session: plugin-sup\n";
  writeFileSync(join(root, "project.yaml"), original, "utf8");
  const registered: any[] = [];
  const ctx = { get: () => undefined, effect: (fn: () => unknown) => fn(), tools: { register: (d: any) => { registered.push(d); return () => {}; }, get: () => ({}) } };
  apply(ctx as any, { root });
  const byName = new Map(registered.map((d) => [d.name, d]));
  const exec = {
    agent: { id: "plugin-sup", session: { id: "plugin-sup", header: { cwd: root } } },
    signal: new AbortController().signal,
  };
  // 非法枚举值：schema 校验拦截
  try {
    await byName.get("graph_update_settings")!.execute({ patch: { supervisor: { automation: { scope_planning: "invalid" } } } }, exec);
    assert.fail("应抛出校验错误");
  } catch (err: any) {
    assert.ok(/校验失败|只允许|enum/.test(err.message), `unexpected error: ${err.message}`);
  }
  // 验证原文件不变
  const { readFileSync } = await import("node:fs");
  assert.equal(readFileSync(join(root, "project.yaml"), "utf8"), original);
  // 无 config_set 事件
  const events = readEvents(root);
  assert.ok(!events.some((e) => e.event === "project.config_set"));
});
