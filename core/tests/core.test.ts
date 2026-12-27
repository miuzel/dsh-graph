/** 核心层单元测试（node:test，零依赖）。 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  parseDoc,
  serializeDoc,
  sectionText,
  replaceSection,
  criteriaPresent,
  criteriaItems,
} from "../model.ts";
import { readEvents } from "../events.ts";
import {
  init,
  createGoal,
  setCriteria,
  transition,
  validate,
  rebuild,
  findGoalFile,
  loadGoal,
  moveGoal,
  addCard,
  bindCardChild,
  readSupervisorSession,
  writeSupervisorSession,
  generateHandoff,
  writeHandoff,
  claimSupervisor,
  requestAcceptReview,
  resolveAccept,
  readAcceptStatus,
  boardProjection,
  boardPayload,
  reportSupervisorStatus,
  readProjectConfig,
  writeProjectConfig,
  readPromptOverride,
  resolveSubagentMode,
  normalizeSubagentMode,
  toolFilterForMode,
  // g-473：shell 名是解析结果（探针优先 / 平台回落），断言必须按解析语义写
  resolveShellTool,
  buildSubagentDefaultPersona,
  GraphError,
} from "../ops.ts";

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-graph-test-"));
  init(dir);
  return dir;
}

// ---- g-191 controlled subagent modes, toolFilter and default persona ----

test("g-191 模式枚举与优先级：单次覆盖 > workspace > profile > 系统默认", () => {
  assert.equal(normalizeSubagentMode(" MINIMAL "), "minimal");
  assert.equal(normalizeSubagentMode("arbitrary-command"), null);
  // g-473：显式探针（bash 可用）下渲染结果与修复前逐字相同 ⇒ 文案零漂移由机器证明，
  // 且断言不再依赖运行平台（无探针时 win32 会解析成 pwsh）。
  assert.deepEqual(resolveSubagentMode("minimal", "standard", "minimal", "zh", { available: (n) => n === "bash", platform: "win32" }), { mode: "minimal", source: "override", prompt: "【极简模式执行策略】仅提供受控 6 项基础工具（bash、edit、read、write、graph_report_status、graph_transition），保持紧凑输出，不展开冗余高级调用。" });
  assert.equal(resolveSubagentMode(null, "minimal", "standard").source, "project");
  assert.equal(resolveSubagentMode(null, null, "minimal").source, "global");
  assert.equal(resolveSubagentMode("invalid", "also-invalid", "bad").mode, "standard");
});

test("g-191 project.yaml 模式只接受受控值，非法值安全回退且写入拒绝", () => {
  const root = tmpRoot();
  writeFileSync(join(root, "project.yaml"), "executor:\n  mode: MINIMAL\n");
  assert.equal(readProjectConfig(root).executor.mode, "minimal");
  writeFileSync(join(root, "project.yaml"), "executor:\n  mode: arbitrary-command\n");
  assert.equal(readProjectConfig(root).executor.mode, null);
  assert.throws(() => writeProjectConfig(root, { executor: { mode: "arbitrary-command" } }, "human:gui"), GraphError);
});

test("g-191: minimal 模式生成受控工具过滤，不影响 standard 模式", () => {
  // g-473：壳位按平台回落解析（win32→pwsh，否则 bash）⇒ 断言与运行平台无关
  assert.deepEqual(toolFilterForMode("minimal"), { allow: [resolveShellTool().name, "edit", "read", "write", "graph_report_status", "graph_transition"] });
  assert.equal(toolFilterForMode("standard"), undefined);

});

test("g-191: buildSubagentDefaultPersona 包含纪律与目标参数", () => {
  const persona = buildSubagentDefaultPersona("g-001", "att-002");
  assert.match(persona, /dsh-graph 子代理通用执行纪律/);
  assert.match(persona, /graph_report_status/);
  assert.match(persona, /graph_transition/);
  assert.match(persona, /绝不自行 delivered/);
  assert.match(persona, /当前派发目标：g-001，执行 attempt：att-002/);
});

// ---- model ----

test("parseDoc/serializeDoc 往返保持正文逐字节不变", () => {
  const body = "\n## 目标描述\n\n随便什么 **正文**。\n\n## 质量判据\n\n1. 甲\n";
  const doc = parseDoc(`---\n{"id":"g-x","status":"draft"}\n---\n${body}`);
  assert.equal(doc.meta.id, "g-x");
  assert.equal(doc.body, body);
  const again = parseDoc(serializeDoc(doc));
  assert.equal(again.body, body);
  assert.deepEqual(again.meta, doc.meta);
});

test("sectionText/replaceSection/criteriaPresent", () => {
  const body = "\n## 质量判据\n\n<!-- 注释 -->\n\n## 其他\n\nx\n";
  assert.equal(criteriaPresent(body), false);
  const next = replaceSection(body, "质量判据", "\n1. 通过测试\n");
  assert.equal(criteriaPresent(next), true);
  assert.equal(sectionText(next, "其他")!.trim(), "x");
});

test("criteriaItems 保留判据原顺序并忽略注释/空行", () => {
  assert.deepEqual(criteriaItems("\n## 质量判据\n\n1. 第一\n<!-- 跨行\n注释 -->\n（待登记；进入 in_progress 前必须非空且已确认）\n（待登记）\n（待填写）\n\n2. 第二\n3. 第三\n"), ["1. 第一", "2. 第二", "3. 第三"]);
});

test("boardProjection 提供与判据顺序一致的 criteria_items", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "criteria", actor: "test" });
  setCriteria(root, id, ["第一", "第二", "第三"], "test");
  const goal = boardProjection(root).backlog.find((g) => g.id === id);
  assert.deepEqual(goal?.criteria_items, ["1. 第一", "2. 第二", "3. 第三"]);
});

test("boardPayload 下发有序 criteria_items，而非只有 criteria_count", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "payload criteria", actor: "test" });
  setCriteria(root, id, ["第一", "第二", "第三"], "test");
  const goal = boardPayload(root).backlog.find((g) => g.id === id);
  assert.equal(goal?.criteria_count, 3);
  assert.deepEqual(goal?.criteria_items, ["1. 第一", "2. 第二", "3. 第三"]);
});

test("g-211 boardPayload 源码静态契约：单次 readEvents 并复用 events 内存数组", () => {
  const opsSource = readFileSync(join(import.meta.dirname, "../ops.ts"), "utf8");
  // 定位 boardPayload 函数实现
  const boardPayloadMatch = opsSource.match(/export function boardPayload\([\s\S]*?\n\}/);
  assert.ok(boardPayloadMatch, "找到 boardPayload 函数实现");
  const fnBody = boardPayloadMatch[0];

  // 1. 验证仅调用 1 次 readEvents(root)
  const readEventsCalls = fnBody.match(/readEvents\(root\)/g) ?? [];
  assert.equal(readEventsCalls.length, 1, "boardPayload 函数体内仅有 1 处 readEvents(root) 调用");

  // 2. 验证把 events 传入 boardProjection, readSupervisorStatus, readSupervisorStatusAt
  assert.ok(/boardProjection\(root,\s*\{[\s\S]*?events\s*\}?\)/.test(fnBody), "boardProjection 接收 events 内存数组");
  assert.ok(/readSupervisorStatus\(events\)/.test(fnBody), "readSupervisorStatus 接收 events 内存数组");
  assert.ok(/readSupervisorStatusAt\(events\)/.test(fnBody), "readSupervisorStatusAt 接收 events 内存数组");

  // 3. 验证功能正常且返回值完整
  const root = tmpRoot();
  const id = createGoal(root, { title: "g211 test", actor: "test" });
  setCriteria(root, id, ["判据1"], "test");
  reportSupervisorStatus(root, "主管工作中", "supervisor");

  const payload = boardPayload(root);
  assert.equal(payload.supervisorStatus, "主管工作中");
  assert.ok(typeof payload.supervisorStatusAt === "number");
  assert.ok(payload.backlog.some((g) => g.id === id));
});

// ---- 状态机 ----

test("合法迁移链 planning→collecting→ready", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "ready");
});

test("无收集需求时 planning→ready 直达合法", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "ready");
});

test("backlog 目标（draft）直接进行阶段迁移被拒绝，必须先 moveGoal 排期", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  assert.throws(() => transition(root, id, "planning", { actor: "test" }), /backlog.*不允许阶段迁移/);
});

test("readExecutorModel 读取 executor.provider/model，缺失返回 null", async () => {
  const { readExecutorModel } = await import("../ops.ts");
  const root = tmpRoot();
  assert.deepEqual(readExecutorModel(root), { provider: null, model: null, mode: null });
  writeFileSync(
    join(root, "project.yaml"),
    "name: t\nexecutor:\n  provider: kimi-coding   # 注释\n  model: kimi-for-coding\n",
  );
  assert.deepEqual(readExecutorModel(root), {
    provider: "kimi-coding",
    model: "kimi-for-coding",
    mode: null,
  });
});

test("readExecutorModel 使用 YAML 语义读取注释/空行，并安全降级非法配置", async () => {
  const { readExecutorModel } = await import("../ops.ts");
  const root = tmpRoot();
  writeFileSync(join(root, "project.yaml"), [
    "name: unrelated",
    "executor:",
    "# 注释不应截断子键",
    "  provider: openai-codex # inline comment",
    "",
    "  model: gpt-5.6-luna",
    "other: wrong",
    "",
  ].join("\n"));
  assert.deepEqual(readExecutorModel(root), { provider: "openai-codex", model: "gpt-5.6-luna", mode: null });
  writeFileSync(join(root, "project.yaml"), "executor: [unterminated");
  assert.deepEqual(readExecutorModel(root), { provider: null, model: null, mode: null });
  writeFileSync(join(root, "project.yaml"), "executor:\n  provider: 42\n  model: null\n");
  assert.deepEqual(readExecutorModel(root), { provider: null, model: null, mode: null });
});

test("跳阶段迁移被拒绝", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  assert.throws(
    () => transition(root, id, "delivered", { actor: "test" }),
    GraphError,
  );
});

test("blocked 必须有 reason；解除只能回原状态", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  assert.throws(
    () => transition(root, id, "blocked", { actor: "test" }),
    /reason/,
  );
  transition(root, id, "blocked", { reason: "等人", actor: "test" });
  assert.throws(
    () => transition(root, id, "collecting", { actor: "test" }),
    /原状态/,
  );
  transition(root, id, "planning", { actor: "test" }); // 回 blocked_from
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "planning");
});

test("无判据不得进 in_progress；set-criteria 后自动快照规则版本并放行", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test", scope: ["core/"] });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  assert.throws(
    () => transition(root, id, "in_progress", { actor: "test" }),
    GraphError,
  );
  setCriteria(root, id, ["脚本通过"], "test");
  // setCriteria 自动从 rules.md 快照规则版本
  assert.equal(
    loadGoal(findGoalFile(root, id)).meta.rules_snapshot,
    "r-init",
  );
  transition(root, id, "in_progress", { actor: "test" });
});

// ---- validate ----

test("validate 发现位置不一致与非法状态", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  assert.deepEqual(validate(root), []);
  const file = findGoalFile(root, id);
  const doc = loadGoal(file);
  doc.meta.status = "flying";
  writeFileSync(file, serializeDoc(doc), "utf8");
  const problems = validate(root);
  assert.ok(problems.some((p) => p.includes("非法状态")));
});

test("validate 检测依赖环", () => {
  const root = tmpRoot();
  const a = createGoal(root, { title: "a", actor: "test" });
  const b = createGoal(root, { title: "b", actor: "test" });
  for (const [id, dep] of [
    [a, b],
    [b, a],
  ] as const) {
    const file = findGoalFile(root, id);
    const doc = loadGoal(file);
    doc.meta.depends_on = [{ goal: dep, consumes: ["x"] }];
    writeFileSync(file, serializeDoc(doc), "utf8");
  }
  const problems = validate(root);
  assert.ok(problems.some((p) => p.includes("依赖环")));
});

test("validate 检测目标描述小节重复", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  const file = findGoalFile(root, id);
  const doc = loadGoal(file);
  // 手动构造重复小节的 body
  doc.body = "\n## 目标描述\n\n第一次内容\n\n## 目标描述\n\n第二次内容\n";
  writeFileSync(file, serializeDoc(doc), "utf8");
  const problems = validate(root);
  assert.ok(problems.some((p) => p.includes("目标描述小节重复")));
});

test("createGoal 连号 id：读 frontmatter，跳过随机 id 与 slug 目录名", () => {
  const root = tmpRoot();
  const a = createGoal(root, { title: "a", actor: "test" });
  const b = createGoal(root, { title: "b", actor: "test" });
  assert.equal(a, "g-001");
  assert.equal(b, "g-002");
  // 历史随机 id（含全数字的 8 位 hex）不影响连号序列
  writeFileSync(
    join(root, "backlog", "g-a92e1406.md"),
    serializeDoc({ meta: { id: "g-a92e1406", status: "draft" }, body: "" }),
    "utf8",
  );
  writeFileSync(
    join(root, "backlog", "g-77647351.md"),
    serializeDoc({ meta: { id: "g-77647351", status: "draft" }, body: "" }),
    "utf8",
  );
  // 真实仓库惯例（发现#24）：目录/文件用 slug 名，g-id 只在 frontmatter
  mkdirSync(join(root, "versions", "v9", "goals", "session-embed"), {
    recursive: true,
  });
  writeFileSync(
    join(root, "versions", "v9", "goals", "session-embed", "goal.md"),
    serializeDoc({ meta: { id: "g-107", status: "review" }, body: "" }),
    "utf8",
  );
  const c = createGoal(root, { title: "c", actor: "test" });
  assert.equal(c, "g-108");
});

// ---- rebuild ----

test("rebuild 发现 frontmatter 被篡改的 drift", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  assert.deepEqual(rebuild(root), []);
  const file = findGoalFile(root, id);
  const raw = readFileSync(file, "utf8");
  writeFileSync(file, raw.replace('"planning"', '"ready"'), "utf8");
  const drift = rebuild(root);
  assert.equal(drift.length, 1);
  assert.ok(drift[0].includes("不一致"));
});

test("set-criteria 对缺少质量判据小节的草稿自动追加小节", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  // 删掉模板的质量判据小节，模拟 backlog 草稿
  const file = findGoalFile(root, id);
  const doc = loadGoal(file);
  doc.body = doc.body.replace(/## 质量判据[\s\S]*?(?=## 证据台账)/, "");
  writeFileSync(file, serializeDoc(doc), "utf8");
  setCriteria(root, id, ["甲"], "test");
  const after = loadGoal(findGoalFile(root, id));
  assert.ok(after.body.includes("## 质量判据"));
  assert.ok(after.body.includes("1. 甲"));
});

test("move-goal：backlog↔standalone↔version，带附件拒绝回 backlog", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" }); // backlog 平铺
  moveGoal(root, id, { to: "standalone", actor: "test" });
  let doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.version, null);
  moveGoal(root, id, { to: "version", version: "v-x", actor: "test" });
  doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.version, "v-x");
  assert.deepEqual(validate(root), []);
  // 带上 cards 附件后拒绝回 backlog
  addCard(root, id, { title: "c", kind: "text", actor: "test", scope: "goal" });
  assert.throws(() => moveGoal(root, id, { to: "backlog", actor: "test" }), /附件/);
  const events = readEvents(root).filter((e) => e.event === "goal.moved");
  assert.equal(events.length, 2);
});

// ---- g-147：standalone ↔ version 迁移保留生命周期状态 ----

test("move-goal：standalone ↔ version 迁移保留 delivered 状态（g-145 场景）", () => {
  const root = tmpRoot();
  // 创建独立目标并推进到 delivered 状态
  const id = createGoal(root, { title: "t", actor: "test" }); // backlog
  moveGoal(root, id, { to: "standalone", actor: "test" }); // backlog → standalone, 变为 planning
  setCriteria(root, id, ["测试判据"], "test"); // 设置判据以允许进入 in_progress
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test" });
  transition(root, id, "review", { actor: "test" });
  transition(root, id, "delivered", { actor: "test" });

  // 验证当前状态为 delivered
  let doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "delivered");

  // standalone → version，应保留 delivered 状态
  moveGoal(root, id, { to: "version", version: "v0.5", actor: "test" });
  doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "delivered");
  assert.equal(doc.meta.version, "v0.5");

  // version → standalone，仍应保留 delivered 状态
  moveGoal(root, id, { to: "standalone", actor: "test" });
  doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "delivered");
  assert.equal(doc.meta.version, null);

  // 验证事件序列：3 次 goal.moved；其中只有 backlog→standalone 改动了状态（draft→planning），
  // g-403 起该「位置变更附带的状态调整」必须由 moveGoal 自身补记 goal.transition（此前只有
  // 手动 transition，事件流无法独立重建 status）；另两次保留 delivered、状态未变，不补记。
  const movedEvents = readEvents(root).filter((e) => e.event === "goal.moved");
  assert.equal(movedEvents.length, 3); // backlog→standalone, standalone→version, version→standalone
  const transitionEvents = readEvents(root).filter((e) => e.event === "goal.transition");
  // 手动调用的 5 次（collecting, ready, in_progress, review, delivered）+ 搬迁派生的 1 次
  assert.equal(transitionEvents.length, 6);
  const moveTransitions = transitionEvents.filter(
    (e) => e.details?.from === "draft" && e.details?.to === "planning",
  );
  assert.equal(moveTransitions.length, 1, "backlog→standalone 的 draft→planning 必须补记 transition");
});

test("move-goal：standalone ↔ version 迁移保留 collecting 状态", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  moveGoal(root, id, { to: "standalone", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });

  let doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "collecting");

  moveGoal(root, id, { to: "version", version: "v1", actor: "test" });
  doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "collecting");
  assert.equal(doc.meta.version, "v1");
});

test("move-goal：standalone ↔ version 迁移保留 blocked 状态", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  moveGoal(root, id, { to: "standalone", actor: "test" });
  setCriteria(root, id, ["测试判据"], "test"); // 设置判据以允许进入 in_progress
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test" });
  transition(root, id, "blocked", { actor: "test", reason: "等待依赖" });

  let doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "blocked");

  moveGoal(root, id, { to: "version", version: "v2", actor: "test" });
  doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "blocked");
  assert.equal(doc.meta.version, "v2");
});

test("move-goal：backlog → standalone 仍变为 planning", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" }); // draft

  moveGoal(root, id, { to: "standalone", actor: "test" });
  const doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "planning");
  assert.equal(doc.meta.version, null);
});

test("move-goal：backlog → version 仍变为 planning", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" }); // draft

  moveGoal(root, id, { to: "version", version: "v3", actor: "test" });
  const doc = loadGoal(findGoalFile(root, id));
  assert.equal(doc.meta.status, "planning");
  assert.equal(doc.meta.version, "v3");
});

// ---- g-109 卡片收集绑定（bindCardChild） ----

test("bindCardChild 写 card.collecting 事件并绑定 child_id/status", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  const card = addCard(root, id, { title: "c", kind: "text", actor: "test", scope: "goal" });
  bindCardChild(root, id, card, { childId: "child-abc", parentSessionId: "session-x", actor: "human:gui" });
  // 事件先行：card.collecting 已记
  const ev = readEvents(root).filter((e) => e.event === "card.collecting");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].details.card, card);
  assert.equal(ev[0].details.child_id, "child-abc");
  // 卡片文件 meta 更新：child_id / parent_session_id / status=collecting
  const cardFile = join(dirname(findGoalFile(root, id)), "cards", `${card}.md`);
  const meta = loadGoal(cardFile).meta;
  assert.equal(meta.child_id, "child-abc");
  assert.equal(meta.parent_session_id, "session-x");
  assert.equal(meta.status, "collecting");
});

test("bindCardChild 不存在的卡片抛错", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  assert.throws(() => bindCardChild(root, id, "card-nope", { childId: "c1", actor: "test" }), /卡片不存在/);
});

// ---- g-109 接受机制（requestAcceptReview / resolveAccept / readAcceptStatus） ----

test("requestAcceptReview 写 review.requested 事件并返回 pending", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  const r = requestAcceptReview(root, id, "human:gui");
  assert.equal(r.pending, true);
  assert.equal(r.goal, id);
  const ev = readEvents(root).filter((e) => e.event === "review.requested");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].details.targetStage, "draft");
  assert.equal(ev[0].details.what, "描述");
});

test("resolveAccept accept 按阶段映射追加事件（review 状态）", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  // g-305：planning 状态不再允许直接 accept，改用 review 状态
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  transition(root, id, "review", { actor: "test" });
  requestAcceptReview(root, id, "human:gui");
  resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" });
  const ev = readEvents(root);
  assert.ok(ev.some((e) => e.event === "review.passed"));
  assert.ok(ev.some((e) => e.event === "goal.transition" && e.details.to === "delivered"));
});

test("resolveAccept object 写 review.objected", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  requestAcceptReview(root, id, "human:gui");
  resolveAccept(root, id, { actor: "supervisor:k3", verdict: "object", objection: "描述不够清晰" });
  const ev = readEvents(root);
  assert.ok(ev.some((e) => e.event === "review.objected" && e.details.objection === "描述不够清晰"));
  const st = readAcceptStatus(root, id);
  assert.equal(st.state, "objection");
});

test("resolveAccept force 直接生效并记录理由", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  resolveAccept(root, id, { actor: "human:gui", verdict: "accept", force: true, reason: "紧急上线" });
  const ev = readEvents(root);
  assert.ok(ev.some((e) => e.event === "goal.amended" && e.details.note.includes("紧急上线")));
  assert.ok(ev.some((e) => e.event === "description.confirmed"));
});

test("readAcceptStatus 状态流转：none → pending → resolved", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  assert.equal(readAcceptStatus(root, id).state, "none");
  // g-305：仅 in_progress/review 允许 accept，使用 in_progress 状态
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  requestAcceptReview(root, id, "human:gui");
  assert.equal(readAcceptStatus(root, id).state, "pending");
  resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" });
  assert.equal(readAcceptStatus(root, id).state, "resolved");
});

test("ready 状态下 resolveAccept(accept) 返回明确错误", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  requestAcceptReview(root, id, "human:gui");
  // g-305：ready 状态不再允许直接 accept，应返回明确错误
  assert.throws(() => resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" }), /ready.*不允许直接 accept/);
  // 状态仍应为 ready
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "ready");
});

// ---- g-305：resolveAccept in_progress 自动补迁移与非 review/in_progress 状态错误 ----

test("g-305：in_progress 状态下 resolveAccept(accept) 自动补 in_progress→review→delivered", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  // 不手动迁移到 review，直接调用 resolveAccept
  const result = resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" });
  assert.equal(result.ok, true);
  // 最终状态应为 delivered
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "delivered");
  const ev = readEvents(root);
  // 应有 in_progress→review 迁移事件
  assert.ok(ev.some((e) => e.event === "goal.transition" && e.details.from === "in_progress" && e.details.to === "review"));
  // 应有 review→delivered 迁移事件
  assert.ok(ev.some((e) => e.event === "goal.transition" && e.details.from === "review" && e.details.to === "delivered"));
  // 应有 review.passed 事件
  assert.ok(ev.some((e) => e.event === "review.passed"));
});

test("g-305：blocked 状态下 resolveAccept(accept) 返回明确错误", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  transition(root, id, "blocked", { reason: "等待上游接口", actor: "test" });
  assert.throws(() => resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" }), /blocked.*不允许直接 accept/);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "blocked");
});

test("g-305：delivered 状态下 resolveAccept(accept) 返回明确错误", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  transition(root, id, "review", { actor: "test" });
  transition(root, id, "delivered", { actor: "test" });
  assert.throws(() => resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" }), /delivered.*不允许直接 accept/);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "delivered");
});

test("g-305：draft 状态下 resolveAccept(accept) 返回明确错误", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", actor: "test" });
  assert.throws(() => resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" }), /draft.*不允许直接 accept/);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "draft");
});

test("g-305：planning 状态下 resolveAccept(accept) 返回明确错误", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  assert.throws(() => resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" }), /planning.*不允许直接 accept/);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "planning");
});

test("g-305：collecting 状态下 resolveAccept(accept) 返回明确错误", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  assert.throws(() => resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" }), /collecting.*不允许直接 accept/);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "collecting");
});

test("g-305：force 绕过状态限制（in_progress 可 force accept）", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  const result = resolveAccept(root, id, { actor: "human:gui", verdict: "accept", force: true, reason: "紧急上线" });
  assert.equal(result.ok, true);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "delivered");
});

test("g-305：review 状态 resolveAccept(accept) 正常路径不受影响", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  transition(root, id, "review", { actor: "test" });
  const result = resolveAccept(root, id, { actor: "supervisor:k3", verdict: "accept" });
  assert.equal(result.ok, true);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "delivered");
  const ev = readEvents(root);
  assert.ok(ev.some((e) => e.event === "review.passed"));
});

test("g-305：force blocked 状态明确失败（GraphError）", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  transition(root, id, "blocked", { reason: "等待上游", actor: "test" });
  assert.throws(() => resolveAccept(root, id, { actor: "human:gui", verdict: "accept", force: true, reason: "强行通过" }), /blocked.*无 accept 映射/);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "blocked");
});

test("g-305：force delivered 状态明确失败（GraphError）", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "t", version: "v-t", actor: "test" });
  transition(root, id, "collecting", { actor: "test" });
  transition(root, id, "ready", { actor: "test" });
  transition(root, id, "in_progress", { actor: "test", force: true });
  transition(root, id, "review", { actor: "test" });
  transition(root, id, "delivered", { actor: "test" });
  assert.throws(() => resolveAccept(root, id, { actor: "human:gui", verdict: "accept", force: true, reason: "重复交付" }), /delivered.*无 accept 映射/);
  assert.equal(loadGoal(findGoalFile(root, id)).meta.status, "delivered");
});

test("g-305：force 六态兼容——draft/planning/collecting/ready/in_progress/review 均可 force accept", () => {
  const statuses = ["draft", "planning", "collecting", "ready", "in_progress", "review"];
  for (const target of statuses) {
    const root = tmpRoot();
    const id = createGoal(root, { title: `force-${target}`, version: "v-t", actor: "test" });
    // 依次迁移到目标状态
    if (target === "collecting") transition(root, id, "collecting", { actor: "test" });
    if (target === "ready") { transition(root, id, "collecting", { actor: "test" }); transition(root, id, "ready", { actor: "test" }); }
    if (target === "in_progress") { transition(root, id, "collecting", { actor: "test" }); transition(root, id, "ready", { actor: "test" }); transition(root, id, "in_progress", { actor: "test", force: true }); }
    if (target === "review") { transition(root, id, "collecting", { actor: "test" }); transition(root, id, "ready", { actor: "test" }); transition(root, id, "in_progress", { actor: "test", force: true }); transition(root, id, "review", { actor: "test" }); }
    const result = resolveAccept(root, id, { actor: "human:gui", verdict: "accept", force: true, reason: "兼容测试" });
    assert.equal(result.ok, true, `force accept 应成功：${target}`);
  }
});

// ---- project.yaml supervisor.session（g-108） ----

test("readSupervisorSession：读 supervisor.session，去注释/引号，缺失返回 null", () => {
  const root = tmpRoot();
  assert.equal(readSupervisorSession(root), null); // 无 project.yaml
  writeFileSync(
    join(root, "project.yaml"),
    'name: t\nsupervisor:\n  session: session-abc123   # 主管会话\n  automation:\n    release: human\n',
  );
  assert.equal(readSupervisorSession(root), "session-abc123");
  // 引号形态
  writeFileSync(join(root, "project.yaml"), 'supervisor:\n  session: "session-quoted"\n');
  assert.equal(readSupervisorSession(root), "session-quoted");
  // 别的块的 session 不算
  writeFileSync(join(root, "project.yaml"), 'other:\n  session: nope\n');
  assert.equal(readSupervisorSession(root), null);
});

// ---- g-117：supervisor 会话交接（graph_handoff / graph_claim_supervisor） ----

test("writeSupervisorSession：替换值保留注释与其他键，原子写 + 记 supervisor.claimed", () => {
  const root = tmpRoot();
  writeFileSync(
    join(root, "project.yaml"),
    'name: t\nsupervisor:\n  session: old-session   # 主管会话\n  automation:\n    release: human\nexecutor:\n  provider: deepseek-official\n',
  );
  writeSupervisorSession(root, "session-new", "agent:s");
  const text = readFileSync(join(root, "project.yaml"), "utf8");
  assert.match(text, /session: session-new/);
  assert.match(text, /# 主管会话/); // 行尾注释保留
  assert.match(text, /release: human/); // 其他键保留
  assert.match(text, /provider: deepseek-official/);
  assert.equal(readSupervisorSession(root), "session-new");
  const claimed = readEvents(root).filter((e) => e.event === "supervisor.claimed");
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].actor, "agent:s");
  assert.equal(claimed[0].details.supervisor_session, "session-new");
});

test("writeSupervisorSession：无 supervisor 块时文末新建；有块无 session 键时插入", () => {
  const root = tmpRoot();
  writeFileSync(join(root, "project.yaml"), "name: t\ndescription: x\n");
  writeSupervisorSession(root, "s-1", "agent:s");
  assert.equal(readSupervisorSession(root), "s-1");
  assert.match(readFileSync(join(root, "project.yaml"), "utf8"), /supervisor:\n  session: s-1/);
  // 有块无 session 键：插入且保留其他键
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  automation:\n    release: human\n");
  writeSupervisorSession(root, "s-2", "agent:s");
  assert.equal(readSupervisorSession(root), "s-2");
  assert.match(readFileSync(join(root, "project.yaml"), "utf8"), /release: human/);
});

// ---- g-132：workspace 配置读写（project.yaml 安全配置字段） ----

const SAMPLE_CONFIG = `name: dsh-graph
description: 基于图的目标管理 DSH 插件体系
defaults:
  review:
    reviewer: human        # 本期全部由负责人审核
    prompt: null
  pk:
    lanes: 1
    sandbox: directory
  disposition: {}
supervisor:
  session: session-abc   # 主管 Agent 会话
  automation:
    scope_planning: human      # 版本范围由负责人确认
    integration_decision: human
    rework: human
    memory_promotion: ai       # 我（supervisor）提炼
    skill_proposal: human
    release: human
executor:
  provider: openai-codex
  model: gpt-5.6-luna
prompt_overrides:
  subagent: default
`;

test("readProjectConfig：回填 executor/defaults/automation/prompt_overrides（含注释与未知键）", () => {
  const root = tmpRoot();
  writeFileSync(
    join(root, "project.yaml"),
    SAMPLE_CONFIG + "unknown_block:\n  mystery: keep-me   # 未知键保留\n",
  );
  const cfg = readProjectConfig(root);
  assert.deepEqual(cfg.executor, { provider: "openai-codex", model: "gpt-5.6-luna", mode: null });
  assert.deepEqual(cfg.defaults.review, { reviewer: "human", prompt: null });
  assert.deepEqual(cfg.defaults.pk, { lanes: 1, sandbox: "directory" });
  assert.deepEqual(cfg.supervisor.automation, {
    scope_planning: "human", integration_decision: "human", rework: "human",
    memory_promotion: "ai", skill_proposal: "human", release: "human",
  });
  assert.deepEqual(cfg.prompt_overrides.subagent, { state: "default", value: null });
});

test("writeProjectConfig：写 executor/defaults/automation 保留注释与未知键，记 project.config_set", () => {
  const root = tmpRoot();
  writeFileSync(join(root, "project.yaml"), SAMPLE_CONFIG + "unknown_block:\n  mystery: keep-me\n");
  writeProjectConfig(root, {
    executor: { provider: "xiaomi", model: "mimo" },
    defaults: { review: { reviewer: "ai" }, pk: { lanes: 3, sandbox: "directory" } },
    supervisor: { automation: { memory_promotion: "human" } },
  }, "human:gui");
  const text = readFileSync(join(root, "project.yaml"), "utf8");
  assert.match(text, /provider: xiaomi/);
  assert.match(text, /model: mimo/);
  assert.match(text, /reviewer: ai/);
  assert.match(text, /lanes: 3/);
  assert.match(text, /memory_promotion: human/);
  assert.match(text, /# 本期全部由负责人审核/); // 注释保留
  assert.match(text, /unknown_block:/);      // 未知键保留
  assert.match(text, /mystery: keep-me/);
  assert.match(text, /name: dsh-graph/);      // 其他键保留
  const evts = readEvents(root).filter((e) => e.event === "project.config_set");
  assert.equal(evts.length, 1);
  assert.equal(evts[0].actor, "human:gui");
  assert.ok(evts[0].details.fields.includes("executor"));
});

test("writeProjectConfig：无 project.yaml 时创建；三态提示词覆盖可往返", () => {
  const root = tmpRoot();
  // 无 project.yaml
  writeProjectConfig(root, { executor: { provider: "p1", model: "m1" } }, "human:gui");
  assert.equal(readProjectConfig(root).executor.provider, "p1");
  // 提示词覆盖：override
  writeProjectConfig(root, { prompt_overrides: { subagent: { state: "override", value: "多行\n提示 # C" } } }, "human:gui");
  let ov = readPromptOverride(root, "subagent");
  assert.equal(ov.state, "override");
  assert.equal(ov.value, "多行\n提示 # C");
  // disable
  writeProjectConfig(root, { prompt_overrides: { subagent: { state: "disable" } } }, "human:gui");
  assert.equal(readPromptOverride(root, "subagent").state, "disable");
  // 写回 default
  writeProjectConfig(root, { prompt_overrides: { subagent: { state: "default" } } }, "human:gui");
  assert.equal(readPromptOverride(root, "subagent").state, "default");
  // 未配置键 → default
  assert.equal("supervisor" in readProjectConfig(root).prompt_overrides, false);
});

test("writeProjectConfig：非法值抛 GraphError 且不半写入（文件保持原样）", () => {
  const root = tmpRoot();
  writeFileSync(join(root, "project.yaml"), SAMPLE_CONFIG);
  const before = readFileSync(join(root, "project.yaml"), "utf8");
  assert.throws(() => writeProjectConfig(root, { defaults: { pk: { lanes: 0 } } }, "human:gui"), GraphError);
  assert.throws(() => writeProjectConfig(root, { supervisor: { automation: { release: "robot" } } }, "human:gui"), GraphError);
  assert.throws(() => writeProjectConfig(root, { prompt_overrides: { subagent: { state: "ghost" } } }, "human:gui"), GraphError);
  assert.equal(readFileSync(join(root, "project.yaml"), "utf8"), before);
  assert.equal(readEvents(root).filter((e) => e.event === "project.config_set").length, 0);
});

test("writeProjectConfig：值未变时不写盘、不记事件（幂等）", () => {
  const root = tmpRoot();
  writeFileSync(join(root, "project.yaml"), SAMPLE_CONFIG);
  const before = readFileSync(join(root, "project.yaml"), "utf8");
  writeProjectConfig(root, { executor: { provider: "openai-codex" } }, "human:gui"); // 值与现有一致
  assert.equal(readFileSync(join(root, "project.yaml"), "utf8"), before);
  assert.equal(readEvents(root).filter((e) => e.event === "project.config_set").length, 0);
});

test("g-132 回归：块内被 # 注释的字段行不干扰读取/写回（保留注释）", () => {
  const root = tmpRoot();
  writeFileSync(join(root, "project.yaml"),
    "executor:\n#  provider: xiaomi-token-plan-cn   # 旧 provider（注释掉）\n#  model: mimo-v2.5-pro\n  provider: openai-codex\n  model: gpt-5.6-luna\n");
  const cfg = readProjectConfig(root);
  assert.deepEqual(cfg.executor, { provider: "openai-codex", model: "gpt-5.6-luna", mode: null });
  // 写回新值，仍保留被注释掉的旧行
  writeProjectConfig(root, { executor: { provider: "xiaomi" } }, "human:gui");
  const text = readFileSync(join(root, "project.yaml"), "utf8");
  assert.match(text, /provider: xiaomi/);
  assert.match(text, /#  provider: xiaomi-token-plan-cn/); // 被注释的旧行保留
  assert.equal(readProjectConfig(root).executor.provider, "xiaomi");
});

test("g-132 源契约：config 读写函数 + 三态继承语义在 core/ops.ts 兼容门面与 project-config 模块落位", () => {
  const src = [readFileSync(join(process.cwd(), "core", "ops.ts"), "utf8"), readFileSync(join(process.cwd(), "core", "project-config.ts"), "utf8"), readFileSync(join(process.cwd(), "core", "role-profiles.ts"), "utf8")].join("\n");
  assert.match(src, /export function readProjectConfig/);
  assert.match(src, /export function writeProjectConfig/);
  assert.match(src, /export function readPromptOverride/);
  // 三态语义：default 继承 / override 覆盖 / disable 禁用
  assert.match(src, /"default" \| "override" \| "disable"/);
  assert.match(src, /default（继承 profile 全局值）/);
  assert.match(src, /project\.config_set/);   // 事件
  assert.match(src, /renameSync/);           // 原子写
  assert.match(src, /未配置\/缺失 → default/);
   assert.doesNotMatch(src, /PROMPT_OVERRIDE_KEYS = \["subagent", "supervisor"\]/); // 未配置默认为 default
});

test("generateHandoff：board 投影 + 常驻记忆环境事实 + 长期记忆，不依赖会话上下文", () => {
  const root = tmpRoot();
  const id = createGoal(root, { title: "交接测试目标", version: "v-t", actor: "test" });
  writeFileSync(join(root, "memory", "long-term", "mem-x.md"), "内容");
  const content = generateHandoff(root);
  assert.match(content, /# HANDOFF（换会话交接）/);
  assert.match(content, /交接测试目标/);
  // g-318：无 standing memory 时不应出现硬编码的项目专属事实
  assert.doesNotMatch(content, /deepseek-official/);
  assert.doesNotMatch(content, /关键环境事实/);
  assert.match(content, /mem-x\.md/);
  assert.match(content, new RegExp(id)); // 目标 id 出现在看板段
  // 产物不依赖会话：同一 root 两次生成内容一致（除时间戳行）
  const content2 = generateHandoff(root);
  assert.match(content2, /交接测试目标/);
});

test("generateHandoff(opts.write)：落盘 HANDOFF.md 且内容与返回值一致", () => {
  const root = tmpRoot();
  createGoal(root, { title: "写盘目标", version: "v-t", actor: "test" });
  const content = generateHandoff(root, { write: true });
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), content);
});

test("claimSupervisor：更新 session + 记事件（幂等）+ 返回 HANDOFF 全文", () => {
  const root = tmpRoot();
  createGoal(root, { title: "claim 目标", version: "v-t", actor: "test" });
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: old-session\n");
  const r1 = claimSupervisor(root, "session-new", "agent:new");
  assert.equal(r1.supervisor_session, "session-new");
  assert.equal(readSupervisorSession(root), "session-new");
  assert.match(r1.handoff, /# HANDOFF（换会话交接）/);
  assert.match(r1.handoff, /claim 目标/);
  assert.equal(readEvents(root).filter((e) => e.event === "supervisor.claimed").length, 1);
  // 幂等：同会话重复调用不重复记事件
  const r2 = claimSupervisor(root, "session-new", "agent:new");
  assert.equal(readEvents(root).filter((e) => e.event === "supervisor.claimed").length, 1);
  assert.equal(r2.changed, false, "g-750：同 session 重复 claim 不重写 HANDOFF");
  assert.equal(r2.handoff_updated, false);
  assert.equal(r2.handoff, undefined, "g-750：同 session 重复 claim 不返回 HANDOFF 全文");
  assert.ok((r2.message ?? "").length > 0, "g-750：同 session 重复 claim 返回简短说明");
  // 缺 session id 抛错
  assert.throws(() => claimSupervisor(root, "", "agent:new"), GraphError);
});

test("g-750 判据1：同 session 重复 claim 不重写/归档 HANDOFF；换主管仍完整交接；graph_handoff 仍可刷新", () => {
  const root = tmpRoot();
  createGoal(root, { title: "g750 幂等目标", version: "v-t", actor: "test" });
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: old-session\n");
  const r1 = claimSupervisor(root, "session-a", "agent:a");
  assert.equal(r1.changed, true);
  assert.equal(r1.handoff_updated, true);
  assert.match(r1.handoff ?? "", /# HANDOFF（换会话交接）/);
  const first = readFileSync(join(root, "HANDOFF.md"), "utf8");
  assert.equal(first, r1.handoff, "首 claim 落盘");
  // 看板变化后再同 session claim：不重写、不归档、不返回全文（即使 board 已变）
  createGoal(root, { title: "g750 新目标", version: "v-t", actor: "test" });
  const r2 = claimSupervisor(root, "session-a", "agent:a");
  assert.equal(r2.changed, false);
  assert.equal(r2.handoff_updated, false);
  assert.equal(r2.handoff, undefined);
  assert.ok(!/HANDOFF（换会话交接）/.test(JSON.stringify(r2)), "幂等返回不含 HANDOFF 全文");
  assert.deepEqual(r2, {
    supervisor_session: "session-a",
    changed: false,
    handoff_updated: false,
    message: r2.message,
  });
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), first, "重复 claim 不重写 HANDOFF.md");
  assert.equal(existsSync(join(root, "handoffs")), false, "重复 claim 不归档");
  // 显式 graph_handoff 仍可刷新（旧版归档语义不变）
  const refreshed = generateHandoff(root, { write: true, actor: "agent:a" });
  assert.notEqual(refreshed, first);
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), refreshed);
  const archivedAfterExplicit = readdirSync(join(root, "handoffs")).filter((f) => f.startsWith("HANDOFF-")).length;
  assert.equal(archivedAfterExplicit, 1, "显式刷新仍归档旧版");
  // 真正换主管（不同 session）：完整交接 + 落盘 + 旧版先归档（归档只发生在写新 HANDOFF 之前，
  // 不依赖归档文件名是否因同毫秒覆盖而新增条数）
  const r3 = claimSupervisor(root, "session-b", "agent:b");
  assert.equal(r3.changed, true);
  assert.equal(r3.handoff_updated, true);
  assert.match(r3.handoff ?? "", /# HANDOFF（换会话交接）/);
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), r3.handoff);
  assert.ok(readdirSync(join(root, "handoffs")).filter((f) => f.startsWith("HANDOFF-")).length >= archivedAfterExplicit, "换主管旧版仍走归档");
  assert.equal(readSupervisorSession(root), "session-b");
  assert.equal(readEvents(root).filter((e) => e.event === "supervisor.claimed").length, 2);
});

// ---- g-121：HANDOFF 旧版归档 ----

test("generateHandoff(opts.write) g-121：首写无归档；二次写内容不同时旧文件归档（内容/时间戳/目录）", () => {
  const root = tmpRoot();
  createGoal(root, { title: "归档目标", version: "v-t", actor: "test" });
  // 首写：无旧文件，不产生归档
  const c1 = generateHandoff(root, { write: true });
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), c1);
  assert.equal(existsSync(join(root, "handoffs")), false, "首写不应创建归档目录");
  // 二次写：board 变化（新增目标）→ 内容不同 → 旧版归档
  createGoal(root, { title: "归档目标2", version: "v-t", actor: "test" });
  const c2 = generateHandoff(root, { write: true });
  assert.notEqual(c1, c2, "board 变化后内容应不同");
  const files = readdirSync(join(root, "handoffs")).filter((f) => f.startsWith("HANDOFF-"));
  assert.equal(files.length, 1, "应恰好归档一份旧文件");
  assert.match(files[0], /^HANDOFF-\d{8}-\d{6}-\d{3}\.md$/, "归档文件名应带时间戳");
  // 归档内容 = 旧 HANDOFF.md 内容
  assert.equal(readFileSync(join(root, "handoffs", files[0]), "utf8"), c1);
  // 新文件内容 = 新生成的 HANDOFF
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), c2);
});

test("writeHandoff g-121：内容相同不归档（幂等写盘）", () => {
  const root = tmpRoot();
  writeHandoff(root, "v1");
  assert.equal(existsSync(join(root, "handoffs")), false);
  writeHandoff(root, "v1"); // 内容相同 → 不归档
  assert.equal(existsSync(join(root, "handoffs")), false, "内容相同不应归档");
  writeHandoff(root, "v2"); // 内容不同 → 归档
  const files = readdirSync(join(root, "handoffs")).filter((f) => f.startsWith("HANDOFF-"));
  assert.equal(files.length, 1);
  assert.equal(readFileSync(join(root, "handoffs", files[0]), "utf8"), "v1");
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), "v2");
});

test("claimSupervisor g-121：返回 HANDOFF 时同时落盘（写盘走归档逻辑）", () => {
  const root = tmpRoot();
  createGoal(root, { title: "claim 归档目标", version: "v-t", actor: "test" });
  writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: old-session\n");
  // 首次 claim：无旧 HANDOFF，不归档，直接落盘
  const r1 = claimSupervisor(root, "session-new", "agent:new");
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), r1.handoff, "claim 返回时应同时落盘");
  assert.equal(existsSync(join(root, "handoffs")), false, "首写不归档");
  // 二次 claim：board 变化 → 旧 HANDOFF 归档
  createGoal(root, { title: "claim 归档目标2", version: "v-t", actor: "test" });
  // g-750：同 session 二次 claim 不再重写/归档 HANDOFF；旧版归档语义由换主管路径覆盖
  const r2 = claimSupervisor(root, "session-new", "agent:new");
  assert.equal(r2.handoff_updated, false);
  assert.equal(r2.handoff, undefined);
  assert.equal(existsSync(join(root, "handoffs")), false, "同 session 重复 claim 不归档");
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), r1.handoff, "同 session 重复 claim 不重写");
  // 换主管：旧 HANDOFF 归档
  const r3 = claimSupervisor(root, "session-switch", "agent:switch");
  const files = readdirSync(join(root, "handoffs")).filter((f) => f.startsWith("HANDOFF-"));
  assert.equal(files.length, 1, "换主管应归档旧版");
  assert.equal(readFileSync(join(root, "handoffs", files[0]), "utf8"), r1.handoff);
  assert.equal(readFileSync(join(root, "HANDOFF.md"), "utf8"), r3.handoff);
  // 幂等（事件）不受影响：同 session 仍只记一条；换主管新增一条
  assert.equal(readEvents(root).filter((e) => e.event === "supervisor.claimed").length, 2);
});

test("g-121：归档目录不进 git（仓库根 .gitignore 排除 handoffs/）", () => {
  const root = tmpRoot();
  writeHandoff(root, "v1");
  writeHandoff(root, "v2"); // 触发归档 → <root>/handoffs/
  assert.equal(existsSync(join(root, "handoffs")), true);
  // 仓库根 .gitignore 断言（相对于测试文件定位仓库根）
  const repoRoot = join(dirname(new URL(import.meta.url).pathname), "..", "..");
  const gi = readFileSync(join(repoRoot, ".gitignore"), "utf8");
  assert.match(gi, /handoffs\//, "仓库根 .gitignore 应排除 handoffs/ 目录");
});
