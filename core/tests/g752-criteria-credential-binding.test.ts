/**
 * g-752（G-01）：判据修订与验收凭证一致性。
 *
 * 断言面（对质量判据）：
 *  1. 判据正式修订（setCriteria / updateCriteria）留下可追溯记录：meta 修订序号/摘要 + 事件
 *     criteria_revision / criteria_digest / previous_digest / criteria_items；旧判据下产生的凭证
 *     在新判据下复用被拒绝（criteria_changed / criteria_revision），新凭证可复用。
 *  2. 判据文本仍是 Markdown（goal.md 的 `## 质量判据`），凭证/事件与判据正文分离保存；不把
 *     验收结果写回判据文本。
 *  3. 旧版未绑定判据的凭证：凭证之后判据未修订时保持兼容可复用；判据正式修订后按
 *     criteria_unbound 拒绝复用（不因升级误伤未修订判据的既有目标）。
 *  4. 既有 setCriteria / updateCriteria / amendGoal 调用方式保持兼容，Markdown 判据可读。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  init,
  createGoal,
  setCriteria,
  updateCriteria,
  amendGoal,
  findGoalFile,
  loadGoal,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import { criteriaItems } from "../model.ts";
import {
  buildTestGateCredential,
  criteriaBindingFromState,
  criteriaDigestOf,
  decideTestGateReuse,
  readGoalCriteriaState,
  writeTestGateCredential,
} from "../test-gate.ts";
import { evaluateCredentialReuse, TEST_GATE_CREDENTIAL_VERSION, type TestGateCredential } from "../domain/test-gate.ts";

const REPO_ROOT = join(import.meta.dirname, "..", "..");

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** 最小 isolated 夹具：git 仓库（候选身份真源）+ 仓库外的看板根（判据/凭证写在这里）。 */
function makeFixture() {
  const base = mkdtempSync(join(tmpdir(), "dsh-graph-g752-"));
  const ws = join(base, "ws");
  const root = join(base, "board");
  mkdirSync(ws, { recursive: true });
  git(ws, ["init", "-q"]);
  git(ws, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(ws, ["config", "user.email", "t@e"]);
  git(ws, ["config", "user.name", "t"]);
  writeFileSync(join(ws, "README.md"), "fixture\n", "utf8");
  git(ws, ["add", "."]);
  git(ws, ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  init(root);
  return { base, ws, root, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

function makeCredential(input: {
  ws: string;
  goal: string;
  attempt: string;
  id: string;
  criteria?: TestGateCredential["criteria"];
  created_at?: string;
}): TestGateCredential {
  return buildTestGateCredential({
    id: input.id,
    goal: input.goal,
    attempt: input.attempt,
    role: "executor",
    repoDir: input.ws,
    level: "shakedown",
    command: "node --test",
    targets: 1,
    result: {
      exit_code: 0,
      pass: 1,
      fail: 0,
      skip: 0,
      cancel: 0,
      todo: 0,
      at: "2026-12-27T00:00:00.000Z",
      log_ref: "logs/cred.log",
    },
    created_at: input.created_at ?? "2026-12-27T00:00:00.000Z",
    env: {},
    ...(input.criteria ? { criteria: input.criteria } : {}),
  });
}

test("g-752 判据1/2：判据正式修订留可追溯记录，旧判据凭证在新判据下失效，新判据凭证可复用", () => {
  const f = makeFixture();
  try {
    const goal = createGoal(f.root, { title: "g-752 绑定", version: "v-g752", actor: "human:gui" });
    setCriteria(f.root, goal, ["判据A"], "human:gui");
    const goalFile = findGoalFile(f.root, goal);
    const goalDir = dirname(goalFile);

    const state1 = readGoalCriteriaState(f.root, goal)!;
    assert.match(state1.digest, /^crit-/, "判据摘要可复算");
    assert.equal(state1.digest, criteriaDigestOf(state1.items));
    const rev1 = state1.revision;
    assert.ok(rev1 >= 1, "首次登记即有修订序号");

    // 凭证绑定旧判据快照/版本（与判据 Markdown 分文件保存）。
    const cred1 = makeCredential({ ws: f.ws, goal, attempt: "att-001", id: "cred-old", criteria: criteriaBindingFromState(state1) });
    writeTestGateCredential(f.root, goalDir, cred1);
    const reuse1 = decideTestGateReuse(f.root, goalDir, { goal, attempt: "att-001", repoDir: f.ws, required_level: "shakedown" });
    assert.equal(reuse1.decision.reusable, true, "同判据版本下旧凭证可复用");

    // 执行开始后正式修订判据（Markdown 判据仍可读；结果不写回判据）。
    setCriteria(f.root, goal, ["判据A", "判据B"], "human:gui");
    const doc = loadGoal(goalFile);
    assert.deepEqual(criteriaItems(doc.body), ["1. 判据A", "2. 判据B"], "判据保持 Markdown 可读");
    assert.ok(!criteriaItems(doc.body).some((c) => c.includes("✅")), "不靠改写判据文本表达已验收");
    assert.equal(doc.meta.criteria_digest, criteriaDigestOf(["1. 判据A", "2. 判据B"]));

    const state2 = readGoalCriteriaState(f.root, goal)!;
    assert.notEqual(state2.digest, state1.digest, "判据文本变化 ⇒ 摘要变化");
    assert.notEqual(state2.revision, rev1, "正式修订 ⇒ 修订序号递增");
    const evs = readEvents(f.root).filter((e) => e.goal === goal && e.event === "criteria.confirmed");
    const last = evs[evs.length - 1] as any;
    assert.equal(last.details.criteria_revision, state2.revision, "事件记录修订序号");
    assert.equal(last.details.criteria_digest, state2.digest, "事件记录判据摘要");
    assert.equal(last.details.previous_digest, state1.digest, "事件记录前一判据摘要（可追溯）");
    assert.deepEqual(last.details.criteria_items, state2.items, "事件记录修订后判据快照");
    assert.equal(doc.meta.criteria_revision, state2.revision);
    assert.equal(cred1.criteria!.revision, rev1, "凭证文件本身不被改写（修订只追加新记录）");

    // 旧凭证在新判据下被拒绝复用，原因可核对。
    const reuse2 = decideTestGateReuse(f.root, goalDir, { goal, attempt: "att-001", repoDir: f.ws, required_level: "shakedown" });
    assert.equal(reuse2.decision.reusable, false, "旧判据凭证不能用于新判据");
    assert.ok(reuse2.decision.reasons.some((r) => r.code === "criteria_changed"), `原因含 criteria_changed（实际：${JSON.stringify(reuse2.decision.reasons)}）`);
    assert.ok(reuse2.decision.reasons.some((r) => r.code === "criteria_revision"), "原因含 criteria_revision");
    assert.equal(reuse2.credential_id, "cred-old");

    // 新判据下产生的新凭证可复用。
    const cred2 = makeCredential({ ws: f.ws, goal, attempt: "att-001", id: "cred-new", criteria: criteriaBindingFromState(state2) });
    writeTestGateCredential(f.root, goalDir, cred2);
    const reuse3 = decideTestGateReuse(f.root, goalDir, { goal, attempt: "att-001", repoDir: f.ws, required_level: "shakedown" });
    assert.equal(reuse3.decision.reusable, true, "新判据下产生的新凭证可复用");
    assert.equal(reuse3.credential_id, "cred-new");
  } finally {
    f.cleanup();
  }
});

test("g-752 判据1/3：旧版未绑定凭证兼容（判据未修订）→ 判据正式修订后按 criteria_unbound 拒绝", () => {
  const f = makeFixture();
  try {
    const goal = createGoal(f.root, { title: "g-752 旧凭证", version: "v-g752", actor: "human:gui" });
    setCriteria(f.root, goal, ["旧判据"], "human:gui");
    const goalDir = dirname(findGoalFile(f.root, goal));

    // 旧版凭证：无 criteria 绑定；创建时判据未再修订 ⇒ 兼容可复用。
    const legacy = makeCredential({ ws: f.ws, goal, attempt: "att-001", id: "cred-legacy" });
    assert.equal(legacy.criteria, undefined, "旧版形状不含 criteria 绑定");
    writeTestGateCredential(f.root, goalDir, legacy);
    const before = decideTestGateReuse(f.root, goalDir, { goal, attempt: "att-001", repoDir: f.ws, required_level: "shakedown" });
    assert.equal(before.decision.reusable, true, "未修订判据的既有目标不被额外阻断");

    // 人工经既有 GUI 编辑入口修订判据（criteria.updated，不冒充 confirmed）。
    const confirmedBefore = readEvents(f.root).filter((e) => e.goal === goal && e.event === "criteria.confirmed").length;
    updateCriteria(f.root, goal, { items: ["旧判据", "新判据"], actor: "human:gui" });
    assert.equal(
      readEvents(f.root).filter((e) => e.goal === goal && e.event === "criteria.confirmed").length,
      confirmedBefore,
      "人工编辑不伪造 criteria.confirmed",
    );
    const updated = readEvents(f.root).find((e) => e.goal === goal && e.event === "criteria.updated") as any;
    assert.ok(updated.details.criteria_revision >= 2, "criteria.updated 记录修订序号");
    assert.match(updated.details.criteria_digest, /^crit-/);
    assert.deepEqual(updated.details.criteria_items, ["1. 旧判据", "2. 新判据"]);

    const after = decideTestGateReuse(f.root, goalDir, { goal, attempt: "att-001", repoDir: f.ws, required_level: "shakedown" });
    assert.equal(after.decision.reusable, false, "判据正式修订后旧版未绑定凭证不得复用");
    assert.ok(after.decision.reasons.some((r) => r.code === "criteria_unbound"), `原因含 criteria_unbound（实际：${JSON.stringify(after.decision.reasons)}）`);

    // 既有 amendGoal 路径保持兼容：只追加描述，不改判据/修订序号。
    const stateBefore = readGoalCriteriaState(f.root, goal)!;
    amendGoal(f.root, goal, { note: "人工修订说明", actor: "human:gui" });
    const stateAfter = readGoalCriteriaState(f.root, goal)!;
    assert.deepEqual(stateAfter.items, stateBefore.items, "amendGoal 不改判据");
    assert.equal(stateAfter.revision, stateBefore.revision, "amendGoal 不产生判据修订");
    setCriteria(f.root, goal, ["兼容既有调用"], "human:gui");
    assert.deepEqual(criteriaItems(loadGoal(findGoalFile(f.root, goal)).body), ["1. 兼容既有调用"]);
  } finally {
    f.cleanup();
  }
});

test("g-752 判据1：纯复用判定矩阵 — criteria 摘要/版本缺失与不匹配一律拒绝", () => {
  const expect = {
    level: "full",
    candidate: { commit: "a".repeat(40), tree: "b".repeat(40), input_digest: "c".repeat(64) },
    environment_fingerprint: "env-1",
    criteria: { digest: "crit-new", revision: 2 },
  };
  const base: TestGateCredential = {
    version: TEST_GATE_CREDENTIAL_VERSION,
    id: "cred",
    goal: "g",
    attempt: "att-001",
    role: "executor",
    gate: { level: "full", command: "node --test", config_digest: "cfg", targets: 1 },
    candidate: expect.candidate,
    environment: { fingerprint: "env-1", node: "v", platform: "linux", arch: "x64" },
    result: { exit_code: 0, pass: 1, fail: 0, skip: 0, cancel: 0, todo: 0, at: "t", log_ref: "l" },
    created_at: "t",
  };
  const bound = { digest: "crit-new", revision: 2, items: ["1. x"] };
  assert.equal(evaluateCredentialReuse({ ...base, criteria: bound }, expect).reusable, true);
  const changed = evaluateCredentialReuse({ ...base, criteria: { ...bound, digest: "crit-old" } }, expect);
  assert.equal(changed.reusable, false);
  assert.ok(changed.reasons.some((r) => r.code === "criteria_changed"));
  const oldRev = evaluateCredentialReuse({ ...base, criteria: { ...bound, revision: 1 } }, expect);
  assert.equal(oldRev.reusable, false);
  assert.ok(oldRev.reasons.some((r) => r.code === "criteria_revision"));
  const unbound = evaluateCredentialReuse({ ...base }, expect);
  assert.equal(unbound.reusable, false);
  assert.ok(unbound.reasons.some((r) => r.code === "criteria_unbound"));
  // 未提供 criteria 期望的旧调用方不受影响。
  const { criteria: _omit, ...legacyExpect } = expect;
  assert.equal(evaluateCredentialReuse({ ...base }, legacyExpect).reusable, true);
});

test("g-752 判据3：监督指南与复核提示明确 G-08/G-10 验收口径（默认配置真实闭环、行为不变量、不冻结旧内部阈值）", () => {
  const zhGuide = readFileSync(join(REPO_ROOT, "prompts", "supervisor-guide.zh.md"), "utf8");
  const enGuide = readFileSync(join(REPO_ROOT, "prompts", "supervisor-guide.en.md"), "utf8");
  const zhReview = readFileSync(join(REPO_ROOT, "prompts", "review-task.zh.md"), "utf8");
  const enReview = readFileSync(join(REPO_ROOT, "prompts", "review-task.en.md"), "utf8");
  for (const [text, tokens] of [
    [zhGuide, ["G-08/G-10", "默认配置", "真实可达", "行为不变量", "测试规格", "像素"]],
    [enGuide, ["G-08/G-10", "default configuration", "reachable", "Behavior invariants", "test specs", "pixel"]],
    [zhReview, ["G-08/G-10", "默认配置", "行为不变量", "测试规格", "像素"]],
    [enReview, ["G-08/G-10", "default configuration", "behavior invariants", "test specs", "pixel"]],
  ] as const) {
    for (const token of tokens) {
      assert.ok(text.toLowerCase().includes(token.toLowerCase()), `缺少验收口径标记：${token}`);
    }
  }
  // 判据正文与验收凭证分离：凭证落盘目录不进 goal.md 的判据小节。
  const guide = zhGuide;
  assert.match(guide, /不得把旧实现的内部像素\/坐标\/颜色阈值/);
});
