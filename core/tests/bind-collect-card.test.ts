/** g-119：graph_bind_collect_card 工具（host）单测。
 *  验证：① 工具注册（参数 schema：goal/card/child_id 必填，parent_session_id 可选）；
 *  ② 执行成功：卡片 meta 写 child_id/parent_session_id、status=collecting，
 *     card.collecting 事件恰 1 条（事件先行，R-02）；
 *  ③ 幂等：同参重复绑定为 no-op（不重复记事件）；换 child（重新收集）仍正常记事件；
 *  ④ 缺参（缺 goal/card/child_id）报错；卡片不存在报错；
 *  ⑤ parent_session_id 缺省取当前会话 id，显式传入优先；
 *  ⑥ core bindCardChild 幂等（直调核心层验证）；
 *  ⑦ supervisor-guide.md 信息收集规范含绑定硬约束文本（未绑定即流程违规 + parentSession 反查 + 禁止推断）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { init, createGoal, addCard, findGoalFile, loadGoal, bindCardChild, loadCard, saveGoal, addSharedCardRef, writeSupervisorSession, withLocalLock } from "../ops.ts";
import { readEvents } from "../events.ts";
import { apply } from "../../dist/index.js";

/** 临时图根 + mock ctx 应用插件，返回 { root, byName }（byName 为工具名 → 定义）。 */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-bind-"));
  init(root);
  // g-702 返工：写工具要求当前主管会话；夹具登记父会话为当前主管。
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: session-gui\n", "utf8");
  const identity = (id: string, parentSession?: string) => ({ id, session: { id, header: { cwd: root, parentSession } }, status: "idle" });
  const parent = identity("session-gui");
  const children = [identity(child1, parent.id), identity(child2, parent.id)];
  const agents = new Map([parent, ...children].map((agent) => [agent.id, agent]));
  const subagents = { rootOf: () => parent, resolveName: async (_: unknown, name: string) => name === "agent-1" ? child1 : name };
  const registered: any[] = [];
  const ctx: any = {
    get: (key: string) => key === "agents" ? agents : key === "subagents" ? subagents : undefined,
    effect: (fn: () => unknown) => fn(),
    tools: {
      register: (def: any) => { registered.push(def); return () => {}; },
      get: () => ({}),
    },
  };
  apply(ctx, { root });
  return { root, byName: new Map(registered.map((d) => [d.name, d])), ex: exec(parent), children, agents };
}

const child1 = "d7390900-6059-45bb-9204-f55066929815";
const child2 = "d7390900-6059-45bb-9204-f55066929816";
const exec = (agent?: unknown) => ({
  agent,
  signal: new AbortController().signal,
});

const collectEvents = (root: string, goal: string) =>
  readEvents(root).filter((e) => e.event === "card.collecting" && e.goal === goal);

const cardMeta = (root: string, goal: string, card: string) =>
  loadGoal(join(dirname(findGoalFile(root, goal)!), "cards", `${card}.md`)).meta;

test("g-119 ① 工具注册：graph_bind_collect_card 已注册，goal/card/child_id 必填、parent_session_id 可选", () => {
  const { byName } = setup();
  const t = byName.get("graph_bind_collect_card");
  assert.ok(t, "graph_bind_collect_card 应已注册");
  assert.deepEqual(t.parameters.required, ["goal", "card", "child_id"]);
  assert.ok(t.parameters.properties.parent_session_id, "parent_session_id 应为可选参数");
});

test("g-119 ② 执行成功：写 child_id/parent_session_id/status=collecting，card.collecting 事件恰 1 条", async () => {
  const { root, byName, ex } = setup();
  const goal = (await byName.get("graph_create_goal").execute({ title: "t", version: "v-t" }, ex)).goal;
  const card = (await byName.get("graph_add_card").execute({ goal, title: "c", kind: "text", scope: "goal" }, ex)).card;

  const out = await byName.get("graph_bind_collect_card").execute(
    { goal, card, child_id: "agent-1", parent_session_id: "session-gui" },
    ex,
  );
  assert.deepEqual(out, { ok: true, card, child_id: child1, parent_session_id: "session-gui" });

  const meta = cardMeta(root, goal, card);
  assert.equal(meta.child_id, child1);
  assert.equal(meta.parent_session_id, "session-gui");
  assert.equal(meta.status, "collecting");

  const evs = collectEvents(root, goal);
  assert.equal(evs.length, 1, "执行成功应写 card.collecting 事件恰 1 条");
  assert.equal(evs[0].details.card, card);
  assert.equal(evs[0].details.child_id, child1);
});

test("g-119 ③ 幂等：同参重复绑定不重复记事件；换 child（重新收集）仍正常记事件", async () => {
  const { root, byName, ex } = setup();
  const goal = (await byName.get("graph_create_goal").execute({ title: "t", version: "v-t" }, ex)).goal;
  const card = (await byName.get("graph_add_card").execute({ goal, title: "c", kind: "text", scope: "goal" }, ex)).card;
  const bind = (child_id: string) =>
    byName.get("graph_bind_collect_card").execute({ goal, card, child_id }, ex);

  await bind(child1);
  await bind(child1); // 同参重复 → 幂等 no-op
  assert.equal(collectEvents(root, goal).length, 1, "重复绑定同一 child 不重复记事件");

  await bind(child2); // 换 child → 重新收集，正常写
  const evs = collectEvents(root, goal);
  assert.equal(evs.length, 2);
  assert.equal(evs[1].details.child_id, child2);
  assert.equal(cardMeta(root, goal, card).child_id, child2);
});

test("g-119 ④ 缺参报错：缺 child_id / 缺 card / 缺 goal 抛错；卡片不存在抛错", async () => {
  const { root, byName, ex } = setup();
  const goal = (await byName.get("graph_create_goal").execute({ title: "t", version: "v-t" }, ex)).goal;
  const card = (await byName.get("graph_add_card").execute({ goal, title: "c", kind: "text", scope: "goal" }, ex)).card;
  const bindTool = byName.get("graph_bind_collect_card");

  await assert.rejects(async () => bindTool.execute({ goal, card }, ex), /缺参/);
  await assert.rejects(async () => bindTool.execute({ goal, child_id: child1 }, ex), /缺参/);
  await assert.rejects(async () => bindTool.execute({ card, child_id: child1 }, ex), /缺参/);
  await assert.rejects(
    async () => bindTool.execute({ goal, card: "card-nope", child_id: child1 }, ex),
    /卡片不存在/,
  );
  assert.equal(collectEvents(root, goal).length, 0, "报错路径不得写事件");
});

test("g-641 无效身份拒绝且不写卡片或事件", async () => {
  const { root, byName, ex, children } = setup();
  const goal = (await byName.get("graph_create_goal").execute({ title: "t", version: "v-t" }, ex)).goal;
  const card = (await byName.get("graph_add_card").execute({ goal, title: "c", kind: "text", scope: "goal" }, ex)).card;

  const before = cardMeta(root, goal, card);
  const eventCount = readEvents(root).length;
  const bind = (args: object) => byName.get("graph_bind_collect_card").execute({ goal, card, ...args }, ex);
  await assert.rejects(() => bind({ child_id: "agent-99" }), /graph_start_attempt/);
  await assert.rejects(() => bind({ child_id: "d7390900-6059-45bb-9204-f55066929819" }), /graph_start_attempt/);
  await assert.rejects(() => bind({ child_id: child1, parent_session_id: "session-other" }), /graph_start_attempt/);
  children[1].session.header.parentSession = "session-other";
  await assert.rejects(() => bind({ child_id: child2 }), /graph_start_attempt/);
  children[0].session.header.cwd = dirname(root);
  await assert.rejects(() => bind({ child_id: "agent-1" }), /graph_start_attempt/);
  assert.deepEqual(cardMeta(root, goal, card), before);
  assert.equal(readEvents(root).length, eventCount);
});

test("g-119 ⑥ core bindCardChild 幂等（直调核心层）", () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-bind-core-"));
  init(root);
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  const card = addCard(root, id, { title: "c", kind: "text", actor: "test", scope: "goal" });
  bindCardChild(root, id, card, { childId: "child-a", parentSessionId: "session-p", actor: "test" });
  bindCardChild(root, id, card, { childId: "child-a", parentSessionId: "session-p", actor: "test" }); // no-op
  assert.equal(collectEvents(root, id).length, 1, "同参重复绑定只记 1 条事件");
  bindCardChild(root, id, card, { childId: "child-a", parentSessionId: "session-other", actor: "test" }); // 换 parent → 正常写
  assert.equal(collectEvents(root, id).length, 2, "换 parent 应正常记事件");
  assert.equal(cardMeta(root, id, card).parent_session_id, "session-other");
});

test("g-641 历史短名双拒后只能显式修正；真实采集者随后回填", async () => {
  const { root, byName, ex, children, agents } = setup();
  const goal = createGoal(root, { title: "t", actor: "test" });
  const card = addCard(root, goal, { title: "c", actor: "test", scope: "shared" });
  const binding = { goal, card, child_id: child1, replace_legacy_child: "agent-1" };
  const fill = (caller: ReturnType<typeof exec>, recover = false) => byName.get("graph_fill_card").execute({ goal, card, text: "ok", recover }, caller);
  const bind = () => byName.get("graph_bind_collect_card").execute(binding, ex);
  bindCardChild(root, goal, card, { childId: "agent-1", actor: "test", parentSessionId: "session-gui" });
  const old = loadCard(root, goal, card);
  delete old.doc.meta.collection_goal;
  saveGoal(old.file, old.doc);
  await assert.rejects(async () => fill(exec(children[0])), /只有绑定的收集者/);
  await assert.rejects(async () => fill(ex), /只有绑定的收集者/);
  assert.equal(readEvents(root).filter((e) => e.event === "card.fill_mismatch").length, 2);
  assert.equal(loadCard(root, goal, card).doc.meta.status, "collecting");
  // g-702 返工：未登记主管时，写授权守卫拒绝（与「必须当前主管」口径一致）。
  const yamlPath = join(root, "project.yaml");
  const savedYaml = readFileSync(yamlPath, "utf8");
  writeFileSync(yamlPath, "# no supervisor yet\n", "utf8");
  await assert.rejects(async () => bind(), /仅限当前已登记的主管会话/);
  writeFileSync(yamlPath, savedYaml, "utf8");
  writeSupervisorSession(root, "session-gui", "test");
  await assert.rejects(async () => fill(ex, true), /历史短名/);
  await bind();
  assert.equal(collectEvents(root, goal).at(-1)?.details.replaced_legacy_child, "agent-1");
  await fill(exec(children[0]));
  assert.equal(loadCard(root, goal, card).doc.meta.filled_by, `agent:${child1}`);
  await assert.rejects(async () => fill(ex), /只有绑定的收集者/);
  assert.equal(readEvents(root).filter((e) => e.event === "card.filled").length, 1);
});

test("g-641 仅原工作区 live 主管可恢复其空闲采集者；不会冒充 human", async () => {
  const { root, byName, ex, children } = setup();
  const goal = createGoal(root, { title: "t", actor: "test" });
  const other = createGoal(root, { title: "other", actor: "test" });
  const card = addCard(root, goal, { title: "c", actor: "test", scope: "shared" });
  addSharedCardRef(root, other, card, "test");
  writeSupervisorSession(root, "session-gui", "test");
  bindCardChild(root, goal, card, { childId: child1, actor: "test", parentSessionId: "session-gui" });
  const fill = (caller: ReturnType<typeof exec>, goalId = goal) => byName.get("graph_fill_card").execute({ goal: goalId, card, text: "recovered", recover: true }, caller);
  const before = readEvents(root).length;
  assert.throws(() => fill(exec(children[1])), /live 主管/);
  assert.throws(() => fill(ex, other), /其他目标/);
  children[0].status = "running";
  assert.throws(() => fill(ex), /未确认空闲/);
  assert.equal(readEvents(root).length, before);
  children[0].status = "idle";
  fill(ex);
  const event = readEvents(root).at(-1)!;
  assert.equal(event.event, "card.filled");
  assert.equal(event.actor, "agent:session-gui");
  assert.equal(event.details.recovered_child, child1);
});

test("g-641 卡片锁跨目标共享；先回填后绑定不降级", async () => {
  const { root, byName, ex, children } = setup();
  const goal = createGoal(root, { title: "t", actor: "test" });
  const other = createGoal(root, { title: "other", actor: "test" });
  const card = addCard(root, goal, { title: "c", actor: "test", scope: "shared" });
  addSharedCardRef(root, other, card, "test");
  const opts = { childId: child1, actor: "test", parentSessionId: "session-gui" };
  withLocalLock(root, `collection-${card}`, () => {
    assert.throws(() => bindCardChild(root, other, card, opts), /lock|锁/i);
  });
  const lateBind = byName.get("graph_bind_collect_card").execute({ goal, card, child_id: "agent-1" }, ex);
  byName.get("graph_fill_card").execute({ goal, card, text: "early" }, exec(children[0]));
  await lateBind;
  assert.equal(loadCard(root, goal, card).doc.meta.status, "filled");
  assert.equal(collectEvents(root, goal).length, 0);
});

test("g-119 ⑦ supervisor-guide.md 信息收集规范含绑定硬约束文本", () => {
  const guide = readFileSync(
    new URL("../../dist/prompts/supervisor-guide.zh.md", import.meta.url),
    "utf8",
  );
  assert.ok(guide.includes("graph_bind_collect_card"), "guide 应引用 graph_bind_collect_card 工具");
  assert.ok(guide.includes("未绑定即流程违规"), "guide 应含「未绑定即流程违规」硬约束");
  assert.ok(guide.includes("parentSession"), "guide 应含 parentSession 反查（权威来源）");
  assert.ok(guide.includes("禁止按工作区+时间推断"), "guide 应禁止按工作区+时间推断");
});
