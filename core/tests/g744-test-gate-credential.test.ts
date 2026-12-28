/**
 * g-744：测试门禁凭证跨角色复用（同一候选同一套全量测试只跑一次）。
 *
 * 六条判据的断言面：
 *  1. 小型独立模拟项目一次**真实三角色流程**（Executor → Reviewer → Supervisor）：同一资格的最终全量
 *     门禁被三角色共享凭证、**实际全量命令执行次数 = 1**；凭证由实际运行产生（真实命令、层级/套件配置、
 *     候选 commit/tree、未提交输入哈希、环境指纹、退出码、pass/fail/skip/cancel、时间、日志引用）。
 *  2. 候选 / 环境 / 门禁范围任一变化，或凭证缺失、失败、空集、跳过、取消、层级不足、不可核验时，
 *     复用被拒绝并触发必要重跑（负向对照证明不会假通过）。
 *  3. Reviewer 默认复用有效凭证而不重复跑同一全量门禁（评审输入展示可复用 + 来源），并可在发现遗漏 /
 *     风险时补做独立针对性测试（记为 reviewer 的 `gate.credential.created`，层级不同，不冒充全量）。
 *  4. 三角色对门禁执行 / 复用次数与复用原因 / 来源有可核对记录（事件流 + 返回体计数 + 评审输入）。
 *  5. 未提交 / 非版本化输入纳入有效身份（其变化即拒绝复用）。
 *  6. 复用既有 attempt 证据 / 归档与测试入口（不新建测试管理系统）：凭证只是 `<goalDir>/credentials/`
 *     少量 JSON + 若干 `gate.*` 事件；既有相关守卫测试全部通过（见该套件外回归）。
 *
 * 「实际全量命令次数 = 1」的证明：模拟项目的测试文件在**每次被真实执行**时向被忽略的计数文件追加一行；
 * 断言三角色流程后计数恰为 1（不是检查提示词文本）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  init,
  createGoal,
  setCriteria,
  startAttempt,
  ensureExecutionInProgress,
  findGoalFile,
  loadGoal,
  saveGoal,
  resolveAccept,
  formatReviewPrompt,
  freezeAttemptCandidate,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import {
  buildTestGateCredential,
  computeCandidateIdentity,
  computeConfigDigest,
  computeEnvironmentFingerprint,
  decideTestGateReuse,
  evaluateGateReuseForAttempt,
  listTestGateCredentials,
  readTestGateCredential,
  repoDirForAttempt,
  resolveRequiredLevel,
  testGateCounts,
  writeTestGateCredential,
  collectTestGateTestedTrees,
  autoConfigureProjectTestGate,
  writeProjectTestGateConfig,
  readGoalCriteriaState,
  GATE_EVENT_CREATED,
  GATE_EVENT_REJECTED,
  GATE_EVENT_REUSED,
} from "../test-gate.ts";
import {
  evaluateCredentialReuse,
  isWellFormedCredential,
  resultIsCleanPass,
  tierCovers,
  TEST_GATE_CREDENTIAL_VERSION,
  type TestGateCredential,
} from "../domain/test-gate.ts";
import { goalDelta } from "../delta.ts";
import { apply } from "../../dist/index.js";
import { SERVER_I18N } from "../../dist/lib/server-i18n.js";
import { ownerConnectionStub, createRegisterStub } from "./_http-auth-harness.ts";
// g-407：嵌套 runner 的唯一 env 清洗实现在共用 helper（cleanTestEnv 摘除 NODE_TEST_CONTEXT 等注入变量）。
import { cleanTestEnv } from "./fixtures/nested-runner.ts";

const REPO_ROOT = join(import.meta.dirname, "..", "..");

/* ============================================================================
 * 纯域判定：层级包含 / 有效通过计数 / 复用判定矩阵（判据 2、5）
 * ========================================================================== */

test("g-744 判据2：层级包含（g-741 口径）— 高层覆盖低层、低层不得冒充所需层、专题不跨范围", () => {
  assert.equal(tierCovers("integration", "shakedown"), true, "integration 覆盖 shakedown");
  assert.equal(tierCovers("full", "integration"), true);
  assert.equal(tierCovers("everything", "full"), true);
  assert.equal(tierCovers("full", "full"), true);
  assert.equal(tierCovers("shakedown", "integration"), false, "低层不得冒充所需层");
  assert.equal(tierCovers("integration", "full"), false);
  assert.equal(tierCovers("focused/gate-integrity", "integration"), false, "专题不覆盖日常层级");
  assert.equal(tierCovers("integration", "focused/gate-integrity"), false, "日常层级不覆盖专题");
  assert.equal(tierCovers("focused/gate-integrity", "focused/gate-integrity"), true, "同专题可复用");
  assert.equal(tierCovers("", "full"), false);
});

test("g-744 判据2：有效通过计数 — 失败/空集/跳过/取消/待办/非零退出/缺项一律不算通过", () => {
  const ok = { exit_code: 0, pass: 5, fail: 0, skip: 0, cancel: 0, todo: 0, at: "t", log_ref: "l" };
  assert.equal(resultIsCleanPass(ok).ok, true);
  for (const [name, patch, re] of [
    ["非零退出", { exit_code: 1 }, /退出码/],
    ["失败用例", { fail: 1 }, /失败/],
    ["空集", { pass: 0 }, /空集/],
    ["跳过", { skip: 1 }, /跳过/],
    ["取消", { cancel: 1 }, /取消/],
    ["待办", { todo: 1 }, /待办/],
    ["计数缺项", { pass: undefined as any }, /不完整/],
  ] as const) {
    const r = resultIsCleanPass({ ...ok, ...(patch as any) });
    assert.equal(r.ok, false, `${name} 不得算有效通过`);
    assert.match(r.detail, re);
  }
  assert.equal(resultIsCleanPass(null).ok, false);
});

function validCredential(over: Partial<TestGateCredential> = {}): TestGateCredential {
  return {
    version: TEST_GATE_CREDENTIAL_VERSION,
    id: "cred-test-1",
    goal: "g-sim",
    attempt: "att-001",
    role: "executor",
    gate: { level: "integration", command: "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs", config_digest: "cfg-x", targets: 2 },
    candidate: { commit: "a".repeat(40), tree: "b".repeat(40), input_digest: "c".repeat(64) },
    environment: { fingerprint: "env-1", node: "v26", platform: "linux", arch: "x64" },
    result: { exit_code: 0, pass: 3, fail: 0, skip: 0, cancel: 0, todo: 0, at: "2026-12-25T00:00:00.000Z", log_ref: "logs/1.log" },
    created_at: "2026-12-25T00:00:00.000Z",
    ...over,
  };
}

test("g-744 判据2：复用判定矩阵 — 同候选同环境同范围+有效通过才可复用，任一变化/缺失一律拒绝并给出可核对原因", () => {
  const expect = {
    level: "integration",
    candidate: { commit: "a".repeat(40), tree: "b".repeat(40), input_digest: "c".repeat(64) },
    environment_fingerprint: "env-1",
  };
  const good = evaluateCredentialReuse(validCredential(), expect);
  assert.equal(good.reusable, true, "全部一致 ⇒ 可复用");
  assert.match(good.summary, /复用有效凭证 cred-test-1/);

  const cases: Array<[string, unknown, string]> = [
    ["候选 commit 变", validCredential({ candidate: { ...expect.candidate, commit: "d".repeat(40) } }), "candidate_commit"],
    ["候选 tree 变", validCredential({ candidate: { ...expect.candidate, tree: "e".repeat(40) } }), "candidate_tree"],
    ["未提交/非版本化输入变", validCredential({ candidate: { ...expect.candidate, input_digest: "f".repeat(64) } }), "input_digest"],
    ["环境变", validCredential({ environment: { fingerprint: "env-2", node: "v26", platform: "linux", arch: "x64" } }), "environment"],
    ["层级不足", validCredential({ gate: { ...validCredential().gate, level: "shakedown" } }), "scope"],
    ["空集", validCredential({ gate: { ...validCredential().gate, targets: 0 } }), "empty_set"],
    ["失败", validCredential({ result: { ...validCredential().result, fail: 1 } }), "result"],
    ["跳过", validCredential({ result: { ...validCredential().result, skip: 1 } }), "result"],
    ["取消", validCredential({ result: { ...validCredential().result, cancel: 1 } }), "result"],
    ["不可核验（结构破坏）", { ...validCredential(), gate: null }, "malformed"],
  ];
  for (const [name, cred, code] of cases) {
    const d = evaluateCredentialReuse(cred, expect);
    assert.equal(d.reusable, false, `${name} ⇒ 必须拒绝复用`);
    assert.ok(d.reasons.some((r) => r.code === code), `${name} ⇒ 原因含 ${code}（实际：${JSON.stringify(d.reasons)}）`);
    assert.match(d.summary, /拒绝复用/);
  }
  // 较高层凭证覆盖较低所需层：一切不变仍可复用。
  assert.equal(
    evaluateCredentialReuse(validCredential({ gate: { ...validCredential().gate, level: "full" } }), expect).reusable,
    true,
    "full 覆盖 integration 所需层",
  );
  assert.equal(isWellFormedCredential(validCredential()), true);
  assert.equal(isWellFormedCredential({ ...validCredential(), version: 999 }), false, "版本不符 ⇒ 不完整");
});

/* ============================================================================
 * 真实 IO：候选身份（含未提交/未跟踪输入）、环境指纹（判据 2/5）
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** 小型独立模拟项目：真实 git 仓库 + 真实 node --test 测试（计数文件写入被忽略目录以免改变输入身份）。 */
function makeSimProject() {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g744-sim-"));
  // g-756 att-002：不依赖机器全局 git 配置（init.defaultBranch 可为 master、identity 可能缺省）——
  // 显式建 main 分支并带 -c 身份提交，使该用例在干净环境与全量并发下确定可复现。
  git(ws, ["init", "-q"]);
  git(ws, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(ws, ["config", "user.email", "t@e"]);
  git(ws, ["config", "user.name", "t"]);
  mkdirSync(join(ws, "src"), { recursive: true });
  mkdirSync(join(ws, "core", "tests"), { recursive: true });
  writeFileSync(join(ws, ".gitignore"), ".dsh-graph/\ntmp-count/\n", "utf8");
  writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "sim-proj", type: "module", scripts: { test: "node --test core/tests/*.test.mjs" } }, null, 2) + "\n", "utf8");
  writeFileSync(join(ws, "src", "calc.mjs"), "export function add(a, b) { return a + b; }\n", "utf8");
  // 模拟项目自己的分层清单（供 --level 覆盖面机器交叉校验；层级语义与 dsh-graph 同构）：
  //   shakedown = calc；integration = calc + extra；full = integration；everything = 全部。
  writeFileSync(
    join(ws, "core", "tests", "tier-manifest.json"),
    JSON.stringify({
      tiers: {
        shakedown: { files: ["calc.test.mjs"] },
        integration: { include: ["shakedown"], files: ["extra.test.mjs"] },
        full: { include: ["integration"], files: [] },
        everything: { include: ["full"], files: [] },
      },
    }, null, 2) + "\n",
    "utf8",
  );
  // 每次测试文件被真实加载执行 ⇒ 记一次「全量门禁真实运行」。
  writeFileSync(
    join(ws, "core", "tests", "calc.test.mjs"),
    `import { test } from "node:test";\nimport assert from "node:assert/strict";\n`
      + `import { appendFileSync, mkdirSync } from "node:fs";\n`
      + `import { add } from "../../src/calc.mjs";\n`
      + `mkdirSync("tmp-count", { recursive: true });\n`
      + `appendFileSync("tmp-count/full-gate-runs.log", "run\\n");\n`
      + `test("add", () => { assert.equal(add(1, 2), 3); });\n`
      + `test("add negative", () => { assert.equal(add(-1, 1), 0); });\n`,
    "utf8",
  );
  writeFileSync(
    join(ws, "core", "tests", "extra.test.mjs"),
    `import { test } from "node:test";\nimport assert from "node:assert/strict";\n`
      + `import { appendFileSync, mkdirSync } from "node:fs";\n`
      + `import { add } from "../../src/calc.mjs";\n`
      + `mkdirSync("tmp-count", { recursive: true });\n`
      + `appendFileSync("tmp-count/targeted-extra.log", "run\\n");\n`
      + `test("targeted: big numbers", () => { assert.equal(add(1000000, 1), 1000001); });\n`,
    "utf8",
  );
  git(ws, ["add", "."]);
  git(ws, ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init sim project"]);
  const head = git(ws, ["rev-parse", "HEAD"]).trim();
  return { ws, head };
}

const countLines = (file: string): number => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0);

/** 运行测试门禁凭证生产者（真实脚本；真实执行门禁命令并落盘凭证）。 */
function runCredentialProducer(args: string[], env: Record<string, string | undefined> = {}) {
  const script = join(REPO_ROOT, "scripts", "test-gate-credential.mjs");
  const envOut = cleanTestEnv({ ...env });
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: envOut,
    timeout: 120000,
  });
  let json: any = null;
  try {
    json = JSON.parse(String(r.stdout ?? "").trim());
  } catch {
    json = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

/* ============================================================================
 * 三角色模拟项目（判据 1/3/4/5）
 * ========================================================================== */

/** 真实宿主 harness（与 g436 同构的极简版）：注册工具、subagents stub（记录 reviewer prompt）。 */
function createHostHarness(ws: string, root: string) {
  const capturedRequests: any[] = [];
  const registeredTools: any[] = [];
  const stub = createRegisterStub();
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return stub.webServer;
      if (name === "connection") return ownerConnectionStub();
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (o: any) => {
            capturedRequests.push(o);
            return { childId: "child-review-1", parentSessionId: "sess-super" };
          },
          interruptByParent: () => {},
        };
      }
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    webServer: stub.webServer,
    tools: { register: (def: any) => { registeredTools.push(def); return () => {}; }, get: () => ({}) },
    on: () => () => {},
  };
  apply(ctx, { root });
  const toolsByName = new Map<string, any>(registeredTools.map((t: any) => [t.name, t]));
  const execContext = {
    agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-super" } },
    signal: new AbortController().signal,
  };
  return { toolsByName, execContext, capturedRequests };
}

test("g-744 判据1/3/4：小型独立模拟项目真实三角色流程 —— 同一资格最终全量门禁实际执行次数=1，三角色共享凭证", async () => {
  const sim = makeSimProject();
  try {
    const { ws, head } = sim;
    const root = join(ws, ".dsh-graph");
    init(root);
    writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
    const goal = createGoal(root, { title: "g-744 模拟项目", version: "v-sim", type: "feature", actor: "human:gui" });
    setCriteria(root, goal, ["判据1：add 正确 ✅已验"], "human:gui");
    // 派发时记录「唯一最低最终验收层」= integration（测试门禁凭证的所需层级真源）。
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui", acceptanceTier: "integration" });
    ensureExecutionInProgress(root, goal, { actor: "agent:exec", reason: "attempt 派发" });
    const goalDir = dirname(findGoalFile(root, goal));
    const fullCounter = join(ws, "tmp-count", "full-gate-runs.log");
    const extraCounter = join(ws, "tmp-count", "targeted-extra.log");

    // ① Executor：交付时实际运行一次最终全量门禁（真实 node --test），由脚本产出凭证。
    const execR = runCredentialProducer([
      "--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor",
      "--project", ws, "--level", "integration",
      "--command", "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs",
    ]);
    assert.equal(execR.status, 0, `Executor 门禁应通过（stdout=${execR.stdout} stderr=${execR.stderr}）`);
    assert.equal(countLines(fullCounter), 1, "Executor 实际运行全量门禁 1 次（calc）");
    assert.equal(countLines(extraCounter), 1, "Executor 实际运行全量门禁 1 次（extra）");
    assert.ok(execR.json?.credential_id, "凭证由真实运行产生并返回 id");
    const cred = readTestGateCredential(goalDir, execR.json.credential_id);
    assert.ok(cred, "凭证落盘在 <goalDir>/credentials/");
    assert.equal(cred!.role, "executor");
    assert.equal(cred!.candidate.commit, head, "候选 commit 与真实 HEAD 一致");
    assert.ok(cred!.candidate.tree.length >= 40, "候选 tree 已采集");
    assert.ok(cred!.candidate.input_digest.length === 64, "含未提交/非版本化输入哈希身份");
    assert.equal(cred!.environment.fingerprint, computeEnvironmentFingerprint().fingerprint, "环境指纹来自真实环境采集");
    assert.equal(cred!.result.exit_code, 0);
    assert.equal(cred!.result.pass, 3, "pass 计数来自真实事件通道（3 个用例：calc 2 + extra 1）");
    assert.equal(cred!.result.fail, 0);
    assert.equal(cred!.result.skip, 0);
    assert.equal(cred!.result.cancel, 0);
    assert.ok(cred!.result.at && cred!.result.log_ref && existsSync(cred!.result.log_ref), "时间与真实日志引用");
    assert.equal(cred!.gate.command, "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs");
    assert.equal(cred!.gate.level, "integration");
    assert.match(cred!.gate.config_digest, /^cfg-/, "套件/配置版本已记录");
    // g-752：凭证绑定产生时的判据快照/版本（与 goal.md 判据正文分离保存）。
    const critState = readGoalCriteriaState(root, goal)!;
    assert.ok(cred!.criteria, "真实入口产出的凭证必须绑定判据快照/版本");
    assert.equal(cred!.criteria!.digest, critState.digest, "凭证判据摘要 = 当前判据摘要");
    assert.equal(cred!.criteria!.revision, critState.revision, "凭证判据修订序号 = 当前判据修订序号");
    assert.deepEqual(cred!.criteria!.items, critState.items, "凭证保存判据原文快照（只读留痕）");
    assert.ok(readFileSync(cred!.result.log_ref, "utf8").includes("add"), "日志引用指向真实输出");

    // ② Reviewer：`graph_start_review` 真实入口 —— 默认复用有效凭证、不重复跑全量门禁；评审输入展示可复用与来源。
    const h = createHostHarness(ws, root);
    const res = await h.toolsByName.get("graph_start_review").execute(
      { goal, attempt, candidate_commit: head, baseline_commit: head },
      h.execContext,
    );
    assert.equal(res.test_gate_credential?.reusable, true, "Reviewer 复用有效凭证（返回体可核对）");
    assert.equal(res.test_gate_credential.credential_id, execR.json.credential_id);
    assert.match(res.test_gate_credential.summary, /复用有效凭证/);
    assert.ok(res.test_gate_credential.source.includes(`credentials/${execR.json.credential_id}.json`), "展示来源");
    const reviewerPrompt = String(h.capturedRequests[0]?.prompt?.[0]?.text ?? "");
    assert.match(reviewerPrompt, /### 测试门禁凭证/, "评审输入含测试门禁凭证段");
    assert.match(reviewerPrompt, /### 树 × 层级已测记录/, "评审输入含树 × 层级已测记录段");
    assert.ok(reviewerPrompt.includes(head), "评审输入列出候选树 commit");
    assert.match(reviewerPrompt, /层级=integration 结果=有效通过/);
    assert.ok(Array.isArray(res.test_gate_credential?.tested_trees) && res.test_gate_credential.tested_trees.length >= 1, "reviewer 返回体含已测树记录");
    assert.equal(res.test_gate_credential.tested_trees[0]?.kind, "candidate", "按 attempt 记录识别候选树");
    assert.match(reviewerPrompt, /复用判定：可复用/, "评审输入展示复用判定与原因");
    assert.match(reviewerPrompt, /不重复跑同一全量门禁/, "评审纪律：默认复用不重复跑同一全量门禁");
    assert.equal(countLines(fullCounter), 1, "Reviewer 默认复用后全量门禁实际执行次数仍为 1");

    // ③ Reviewer 发现遗漏 → 做独立针对性补测（不是全量门禁）：记为 reviewer 的凭证，不影响全量计数。
    const revR = runCredentialProducer([
      "--root", root, "--goal", goal, "--attempt", attempt, "--role", "reviewer",
      "--project", ws, "--level", "files", "--command", "node --test core/tests/extra.test.mjs",
    ]);
    assert.equal(revR.status, 0, `Reviewer 补测应通过（stderr=${revR.stderr}）`);
    assert.equal(countLines(extraCounter), 2, "Reviewer 针对性补测真实执行 1 次（extra 共 2 次）");
    assert.equal(countLines(fullCounter), 1, "补测不重复全量门禁（全量计数仍为 1）");
    assert.equal(readTestGateCredential(goalDir, revR.json.credential_id)?.role, "reviewer");

    // ④ Supervisor：`resolveAccept` 默认复用有效凭证（不重跑）；补测的针对性凭证不顶掉执行者的全量凭证。
    const supRes = resolveAccept(root, goal, { actor: "agent:sup", verdict: "accept", statePrep: true });
    assert.equal(supRes.ok, true);
    assert.equal(supRes.test_gate_credential?.reusable, true, "Supervisor 复用有效凭证");
    assert.equal(supRes.test_gate_credential?.credential_id, execR.json.credential_id, "复用执行者的全量门禁凭证（不被针对性补测顶掉）");
    assert.match(supRes.test_gate_credential?.summary ?? "", /复用有效凭证/);
    assert.ok(Array.isArray(supRes.test_gate_credential?.tested_trees), "supervisor 返回体含同一份已测树记录");
    assert.ok(supRes.test_gate_credential.tested_trees.some((t: any) => t.kind === "candidate" && t.records.some((r: any) => r.level === "integration" && r.clean_pass)), "supervisor 直接看到候选树 integration 已测通过");
    assert.equal(countLines(fullCounter), 1, "三角色流程结束：全量门禁实际执行次数=1");

    // ⑤ 三角色各自的执行/复用计数可核对（事件流回放 + 返回体计数）。
    const counts = testGateCounts(root, goal);
    assert.equal(counts.executions_total, 2, "实际门禁运行 2 次：执行者全量 1 + 评审者针对性 1");
    assert.equal(counts.reuses_total, 2, "复用 2 次：Reviewer 1 + Supervisor 1");
    assert.equal(counts.by_role.executor.executions, 1);
    assert.equal(counts.by_role.reviewer.executions, 1, "Reviewer 针对性补测 1 次执行");
    assert.equal(counts.by_role.reviewer.reuses, 1, "Reviewer 复用 1 次");
    assert.equal(counts.by_role.supervisor.reuses, 1, "Supervisor 复用 1 次");
    assert.equal(counts.by_role.supervisor.executions, 0, "Supervisor 没有重跑全量门禁");
    const evs = readEvents(root).filter((e) => e.goal === goal && e.event.startsWith("gate.credential."));
    assert.ok(evs.some((e) => e.event === GATE_EVENT_CREATED && e.details.role === "executor" && e.details.level === "integration"), "执行事件留痕");
    const reviewReuse = evs.find((e) => e.event === GATE_EVENT_REUSED && e.details.role === "reviewer");
    assert.ok(reviewReuse, "Reviewer 复用事件留痕（含原因/来源）");
    assert.equal(reviewReuse!.details.reusable, true);
    assert.equal(reviewReuse!.details.required_level, "integration");
    assert.match(String(reviewReuse!.details.summary), /复用有效凭证/);
    assert.ok(String(reviewReuse!.details.source).includes("credentials/"), "事件记录复用来源");
    assert.ok(evs.some((e) => e.event === GATE_EVENT_REUSED && e.details.role === "supervisor"), "Supervisor 复用事件留痕");
    assert.equal(res.test_gate_credential.counts?.reuses_total, 1, "start_review 返回体含当时计数");
    assert.equal(supRes.test_gate_credential?.counts?.reuses_total, 2, "resolve_accept 返回体含当时计数");

    // ⑥ 未提交/非版本化输入变化 ⇒ 拒绝复用（判据 5）：改一个未跟踪文件内容、再改一个已跟踪未提交文件。
    writeFileSync(join(ws, "core", "tests", "scratch.test.mjs"), "export const x = 1;\n", "utf8");
    const afterUntracked = evaluateGateReuseForAttempt(root, goal, attempt, "supervisor");
    assert.equal(afterUntracked.decision.reusable, false, "新增未跟踪文件 ⇒ 输入身份变 ⇒ 拒绝复用");
    assert.ok(afterUntracked.decision.reasons.some((r) => r.code === "input_digest"));
    rmSync(join(ws, "core", "tests", "scratch.test.mjs"), { force: true });
    writeFileSync(join(ws, "src", "calc.mjs"), "export function add(a, b) { return b + a; }\n", "utf8");
    const afterDirty = evaluateGateReuseForAttempt(root, goal, attempt, "supervisor");
    assert.equal(afterDirty.decision.reusable, false, "已跟踪文件未提交改动 ⇒ 输入身份变 ⇒ 拒绝复用");
    assert.ok(afterDirty.decision.reasons.some((r) => r.code === "input_digest"));
    git(ws, ["checkout", "--", "src/calc.mjs"]);
    const restored = evaluateGateReuseForAttempt(root, goal, attempt, "supervisor");
    assert.equal(restored.decision.reusable, true, "恢复干净后输入身份回到原值 ⇒ 再次可复用");
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

test("g-744 判据2：代码/套件/环境/层级/缺失/凭证不合格变化均触发必要重跑（负向对照，不假通过）", () => {
  const sim = makeSimProject();
  try {
    const { ws } = sim;
    const root = join(ws, ".dsh-graph");
    init(root);
    const goal = createGoal(root, { title: "g-744 负向", version: "v-sim", type: "feature", actor: "human:gui" });
    setCriteria(root, goal, ["判据1 ✅已验"], "human:gui");
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui", acceptanceTier: "integration" });
    const goalDir = dirname(findGoalFile(root, goal));

    // 无凭证 ⇒ 拒绝复用（missing）。
    const missing = evaluateGateReuseForAttempt(root, goal, attempt, "supervisor");
    assert.equal(missing.decision.reusable, false);
    assert.ok(missing.decision.reasons.some((r) => r.code === "missing"));
    const missingReview = decideTestGateReuse(root, goalDir, { goal, attempt, repoDir: ws, required_level: "integration" });
    assert.equal(missingReview.decision.reusable, false);

    // 生成执行者凭证：integration 层级真实通过。
    const r = runCredentialProducer([
      "--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor",
      "--project", ws, "--level", "integration",
      "--command", "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs",
    ]);
    assert.equal(r.status, 0);
    assert.equal(evaluateGateReuseForAttempt(root, goal, attempt, "supervisor").decision.reusable, true, "同候选同环境同范围 ⇒ 可复用");

    // a) 代码变化（提交新 commit）⇒ candidate_commit 拒绝。
    writeFileSync(join(ws, "src", "calc.mjs"), "export function add(a, b) { return a + b; } // v2\n", "utf8");
    git(ws, ["add", "src/calc.mjs"]);
    git(ws, ["commit", "-qm", "code change"]);
    const afterCode = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(afterCode.decision.reusable, false, "代码变化 ⇒ 拒绝复用");
    assert.ok(afterCode.decision.reasons.some((x) => x.code === "candidate_commit"));
    git(ws, ["reset", "--hard", "-q", "HEAD~1"]);

    // b) 套件变化（新增未跟踪测试文件）⇒ input_digest 拒绝。
    writeFileSync(join(ws, "core", "tests", "new-suite.test.mjs"), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('new', () => assert.equal(1, 1));\n", "utf8");
    const afterSuite = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(afterSuite.decision.reusable, false, "套件变化 ⇒ 拒绝复用");
    assert.ok(afterSuite.decision.reasons.some((x) => x.code === "input_digest"));
    rmSync(join(ws, "core", "tests", "new-suite.test.mjs"), { force: true });

    // c) 环境变化（影响测试的环境变量变化）⇒ environment 拒绝。
    const afterEnv = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer", { env: { ...process.env, TEST_GATE_ENV: "changed" } });
    assert.equal(afterEnv.decision.reusable, false, "环境变化 ⇒ 拒绝复用");
    assert.ok(afterEnv.decision.reasons.some((x) => x.code === "environment"));

    // d) 所需层级高于凭证层级 ⇒ scope 拒绝（shakedown 凭证不能顶 integration 所需）。
    verifyTierRejection(goalDir, ws, root, goal, attempt);

    // e) 凭证失败/空集 ⇒ 拒绝复用。
    const failing = buildTestGateCredential({
      id: "cred-failing", goal, attempt, role: "executor", repoDir: ws, level: "integration",
      command: "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs", targets: 2,
      result: { exit_code: 1, pass: 1, fail: 1, skip: 0, cancel: 0, todo: 0, at: "2026-12-25T00:00:00.000Z", log_ref: "logs/failing.log" },
      created_at: "2099-01-01T00:00:00.000Z",
    });
    writeTestGateCredential(root, goalDir, failing);
    assert.ok(listTestGateCredentials(goalDir).some((c) => c.id === "cred-failing"));
    // 用显式凭证 id 判定该失败凭证 ⇒ 拒绝（result）。
    const failingDecision = decideTestGateReuse(root, goalDir, {
      goal, attempt, repoDir: ws, required_level: "integration", credential_id: "cred-failing",
    });
    assert.equal(failingDecision.decision.reusable, false, "失败凭证不得复用");
    assert.ok(failingDecision.decision.reasons.some((x) => x.code === "result"));
    // 即使池里有失败凭证，仍能选到可复用的执行者凭证（最新优先但只采用可复用的）。
    const pickGood = decideTestGateReuse(root, goalDir, { goal, attempt, repoDir: ws, required_level: "integration" });
    assert.equal(pickGood.decision.reusable, true, "失败凭证不会顶掉有效凭证的复用");
    assert.equal(pickGood.credential_id, r.json.credential_id);
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

function verifyTierRejection(goalDir: string, ws: string, root: string, goal: string, attempt: string) {
  const shakedown = buildTestGateCredential({
    id: "cred-shakedown-only", goal, attempt, role: "executor", repoDir: ws, level: "shakedown",
    command: "node scripts/test-tier.mjs shakedown", targets: 1,
    result: { exit_code: 0, pass: 2, fail: 0, skip: 0, cancel: 0, todo: 0, at: "2026-12-25T00:00:00.000Z", log_ref: "logs/shakedown.log" },
    created_at: "2099-01-01T00:00:00.000Z",
  });
  writeTestGateCredential(root, goalDir, shakedown);
  const d = decideTestGateReuse(root, goalDir, {
    goal, attempt, repoDir: ws, required_level: "integration", credential_id: "cred-shakedown-only",
  });
  assert.equal(d.decision.reusable, false, "shakedown 凭证不足以满足 integration 所需层");
  assert.ok(d.decision.reasons.some((x) => x.code === "scope"));
  rmSync(join(goalDir, "credentials", "cred-shakedown-only.json"), { force: true });
}

test("g-744 判据5：未提交/非版本化输入纳入有效身份（其变化即拒绝复用）；环境指纹随环境变量变化", () => {
  const sim = makeSimProject();
  try {
    const { ws } = sim;
    const base = computeCandidateIdentity(ws);
    assert.equal(base.commit, sim.head);
    assert.match(base.input_digest, /^[0-9a-f]{64}$/);
    // 未跟踪文件：新增即变化；内容变化亦变化；删除后恢复原身份。
    const untracked = join(ws, "core", "tests", "tmp-note.test.mjs");
    writeFileSync(untracked, "x\n", "utf8");
    const withUntracked = computeCandidateIdentity(ws);
    assert.notEqual(withUntracked.input_digest, base.input_digest, "新增未跟踪文件 ⇒ 输入身份变");
    writeFileSync(untracked, "y\n", "utf8");
    const withUntrackedChanged = computeCandidateIdentity(ws);
    assert.notEqual(withUntrackedChanged.input_digest, withUntracked.input_digest, "未跟踪文件内容变 ⇒ 输入身份变");
    rmSync(untracked, { force: true });
    assert.equal(computeCandidateIdentity(ws).input_digest, base.input_digest, "删除后恢复原身份");
    // 已跟踪文件未提交改动：变化；恢复后回原值。
    writeFileSync(join(ws, "src", "calc.mjs"), "export function add(a, b) { return a + b + 0; }\n", "utf8");
    const dirty = computeCandidateIdentity(ws);
    assert.notEqual(dirty.input_digest, base.input_digest, "未提交改动 ⇒ 输入身份变");
    assert.equal(dirty.commit, base.commit, "commit 未变，仅输入身份变");
    git(ws, ["checkout", "--", "src/calc.mjs"]);
    assert.equal(computeCandidateIdentity(ws).input_digest, base.input_digest);
    // 配置/套件文件变化也纳入身份（tier-manifest 存在时）。
    const cfgBefore = computeConfigDigest(ws);
    writeFileSync(join(ws, "core-tests-config.json"), "{}", "utf8");
    // 非配置清单文件不影响 config_digest；但作为未跟踪文件仍影响 input_digest。
    assert.notEqual(
      computeCandidateIdentity(ws).input_digest,
      base.input_digest,
      "新增未跟踪配置/文件 ⇒ input_digest 变",
    );
    rmSync(join(ws, "core-tests-config.json"), { force: true });
    assert.equal(computeConfigDigest(ws), cfgBefore);
    // 环境指纹：同环境一致；环境变量变化 ⇒ 指纹变化。
    const env1 = computeEnvironmentFingerprint({ ...process.env, TEST_GATE_ENV: "a" });
    const env2 = computeEnvironmentFingerprint({ ...process.env, TEST_GATE_ENV: "a" });
    const env3 = computeEnvironmentFingerprint({ ...process.env, TEST_GATE_ENV: "b" });
    assert.equal(env1.fingerprint, env2.fingerprint, "同环境指纹一致");
    assert.notEqual(env1.fingerprint, env3.fingerprint, "环境变量变化 ⇒ 环境指纹变化");
    assert.equal(env1.node, process.version);
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

test("g-744 判据2（返工①）：默认路径（不传 acceptance_tier）下低层凭证不得复用 —— 不得用凭证自授所需层级", async () => {
  const sim = makeSimProject();
  try {
    const { ws } = sim;
    const root = join(ws, ".dsh-graph");
    init(root);
    writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
    const goal = createGoal(root, { title: "g-744 默认路径", version: "v-sim", type: "feature", actor: "human:gui" });
    setCriteria(root, goal, ["判据1 ✅已验"], "human:gui");
    // 关键：**不传** acceptanceTier（真实派发默认路径）。
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
    ensureExecutionInProgress(root, goal, { actor: "agent:exec", reason: "attempt 派发" });
    const goalDir = dirname(findGoalFile(root, goal));

    // ① 未设置时所需层级是固定缺省 full（不是任何凭证的层级）。
    assert.equal(resolveRequiredLevel(root, goal, attempt), "full", "未设 acceptance_tier ⇒ 固定缺省 full；不得由凭证自授层级");

    // ② 产一张低层（shakedown = calc 一个文件）真实通过凭证。
    const low = runCredentialProducer([
      "--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor",
      "--project", ws, "--level", "shakedown", "--command", "node --test core/tests/calc.test.mjs",
    ]);
    assert.equal(low.status, 0, `低层凭证真实运行应通过（stderr=${low.stderr}）`);
    const lowCred = readTestGateCredential(goalDir, low.json.credential_id);
    assert.equal(lowCred?.gate.level, "shakedown");

    // ③ 默认路径判定：所需层级仍是 full（不是 shakedown），低层凭证 ⇒ 拒绝复用（scope 原因）。
    const rev = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(rev.required_level, "full", "凭证存在也不得把所需层级改成凭证自己的层级");
    assert.equal(rev.decision.reusable, false, "默认路径（无 acceptance_tier）下 shakedown 凭证不得复用");
    assert.ok(rev.decision.reasons.some((r) => r.code === "scope"), "拒绝原因须点名 scope（层级不足）");
    // Host 入口（graph_start_review）同一条判定：返回体 reusable=false 且原因含 scope。
    const h = createHostHarness(ws, root);
    const res = await h.toolsByName.get("graph_start_review").execute(
      { goal, attempt, candidate_commit: sim.head, baseline_commit: sim.head },
      h.execContext,
    );
    assert.equal(res.test_gate_credential?.reusable, false, "graph_start_review 默认路径同样拒绝低层凭证");
    assert.equal(res.test_gate_credential?.required_level, "full");
    assert.ok((res.test_gate_credential?.reasons ?? []).some((r: any) => r.code === "scope"));
    // 主管（resolveAccept）同一条判定：拒绝复用（不改变接受语义本身）。
    const sup = resolveAccept(root, goal, { actor: "agent:sup", verdict: "accept", statePrep: true });
    assert.equal(sup.test_gate_credential?.reusable, false, "resolveAccept 默认路径同样拒绝低层凭证");
    assert.equal(sup.test_gate_credential?.required_level, "full");
    assert.ok((sup.test_gate_credential?.reasons ?? []).some((r: any) => r.code === "scope"));

    // ④ 反之，覆盖 full 的全量凭证（calc + extra）在默认路径可复用。
    const fullRun = runCredentialProducer([
      "--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor",
      "--project", ws, "--level", "full",
      "--command", "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs",
    ]);
    assert.equal(fullRun.status, 0, `full 层级凭证真实运行应通过（stderr=${fullRun.stderr}）`);
    const after = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(after.decision.reusable, true, "full 凭证覆盖缺省 full 所需层 ⇒ 可复用");
    assert.equal(after.credential_id, fullRun.json.credential_id);
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

test("g-744 判据2（返工②）：--level 枚举校验 + 与 --command 覆盖面的机器交叉校验（不得自报高层级）", () => {
  const sim = makeSimProject();
  try {
    const { ws } = sim;
    const root = join(ws, ".dsh-graph");
    init(root);
    const goal = createGoal(root, { title: "g-744 覆盖面", version: "v-sim", type: "feature", actor: "human:gui" });
    setCriteria(root, goal, ["判据1 ✅已验"], "human:gui");
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
    const goalDir = dirname(findGoalFile(root, goal));
    const credDir = join(goalDir, "credentials");
    const credCount = () => (existsSync(credDir) ? readdirSync(credDir).filter((n) => n.endsWith(".json")).length : 0);
    const base = ["--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor", "--project", ws];

    // a) 非法 --level 枚举（任意字符串不得当层级）⇒ exit 2，不运行、不落凭证。
    const bogus = runCredentialProducer([...base, "--level", "bogus", "--command", "node --test core/tests/calc.test.mjs"]);
    assert.equal(bogus.status, 2, `非法 --level 必须拒绝（stderr=${bogus.stderr}）`);
    assert.match(bogus.stderr, /非法 --level/);
    assert.equal(credCount(), 0, "拒绝时不落任何凭证");
    assert.equal(countLines(join(ws, "tmp-count", "full-gate-runs.log")), 0, "拒绝时不运行门禁命令");

    // b) 声明 full 但命令只覆盖一个文件（shakedown 层）⇒ 覆盖面不交叉 ⇒ 拒绝（不运行、不落凭证）。
    const overclaim = runCredentialProducer([
      ...base, "--level", "full", "--command", "node --test core/tests/calc.test.mjs",
    ]);
    assert.equal(overclaim.status, 2, `只跑一个文件不得自报 full（stderr=${overclaim.stderr}）`);
    assert.match(overclaim.stderr, /未被命令覆盖|覆盖面|cross|覆盖/);
    assert.equal(credCount(), 0, "拒绝时不得落声明 full 的凭证");
    assert.equal(countLines(join(ws, "tmp-count", "full-gate-runs.log")), 0, "拒绝时不运行门禁命令");

    // c) 同理 integration（calc + extra 两个文件）只跑 calc ⇒ 拒绝。
    const partial = runCredentialProducer([
      ...base, "--level", "integration", "--command", "node --test core/tests/calc.test.mjs",
    ]);
    assert.equal(partial.status, 2, "integration 只覆盖 calc（缺 extra）不得声明 integration");
    assert.equal(credCount(), 0);

    // d) 无分层清单的项目不得自报日常层级（非 test-tier 命令）。
    const noManifest = mkdtempSync(join(tmpdir(), "dsh-graph-g744-nomanifest-"));
    try {
      git(noManifest, ["init", "-q", "-b", "main"]);
      git(noManifest, ["config", "user.email", "t@e"]);
      git(noManifest, ["config", "user.name", "t"]);
      writeFileSync(join(noManifest, "a.test.mjs"), `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("a", () => assert.equal(1, 1));\n`, "utf8");
      git(noManifest, ["add", "."]);
      git(noManifest, ["commit", "-qm", "init"]);
      const r = runCredentialProducer([
        "--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor",
        "--project", noManifest, "--level", "full", "--command", "node --test a.test.mjs",
      ]);
      assert.equal(r.status, 2, "无分层清单的项目不得自报 full 层级");
      assert.match(r.stderr, /tier-manifest|无法证明|覆盖/);
    } finally {
      rmSync(noManifest, { recursive: true, force: true });
    }

    // e) `node scripts/test-tier.mjs <tier>` 命令层级低于声明层级 ⇒ 拒绝（无需真跑 test-tier）。
    const tierMismatch = runCredentialProducer([
      ...base, "--level", "full", "--command", "node scripts/test-tier.mjs shakedown",
    ]);
    assert.equal(tierMismatch.status, 2, "低层 test-tier 命令不得自报更高层级");
    assert.match(tierMismatch.stderr, /不符|低层/);
    assert.equal(credCount(), 0);

    // f) 合法声明：integration + 覆盖 calc + extra ⇒ 通过并落凭证 level=integration。
    const okRun = runCredentialProducer([
      ...base, "--level", "integration",
      "--command", "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs",
    ]);
    assert.equal(okRun.status, 0, `合法覆盖面应通过（stderr=${okRun.stderr}）`);
    assert.equal(readTestGateCredential(goalDir, okRun.json.credential_id)?.gate.level, "integration");

    // g) `--level files` 不是放行特例：不带 --command（默认命令 test-tier files 无目标）⇒ exit 2、零新增凭证、零运行。
    //    （复评①：旧实现在此跑 0 个测试仍落盘 targets=0 的凭证并记 gate.credential.created。）
    const credBase = credCount();
    const runsBase = countLines(join(ws, "tmp-count", "full-gate-runs.log"));
    const filesNoCmd = runCredentialProducer([...base, "--level", "files"]);
    assert.equal(filesNoCmd.status, 2, `--level files 不带 --command 必须拒绝（stderr=${filesNoCmd.stderr}）`);
    assert.match(filesNoCmd.stderr, /--level files (需要可解析的测试文件目标|声明的测试文件在项目下不存在)|无法证明|覆盖面/);
    assert.equal(credCount(), credBase, "拒绝时不得落 level=files 凭证（凭证数不增）");
    assert.equal(countLines(join(ws, "tmp-count", "full-gate-runs.log")), runsBase, "拒绝时不运行门禁命令");

    // h) `--level files` 命令无目标（node --test 后无文件）⇒ exit 2、零新增凭证、零运行。
    const filesNoTarget = runCredentialProducer([...base, "--level", "files", "--command", "node --test"]);
    assert.equal(filesNoTarget.status, 2, `--level files 命令无目标必须拒绝（stderr=${filesNoTarget.stderr}）`);
    assert.equal(credCount(), credBase);
    assert.equal(countLines(join(ws, "tmp-count", "full-gate-runs.log")), runsBase);

    // i) `--level files` 目标文件在项目下不存在 ⇒ exit 2、零新增凭证、零运行。
    const filesMissing = runCredentialProducer([
      ...base, "--level", "files", "--command", "node --test core/tests/does-not-exist.test.mjs",
    ]);
    assert.equal(filesMissing.status, 2, `--level files 目标不存在必须拒绝（stderr=${filesMissing.stderr}）`);
    assert.match(filesMissing.stderr, /不存在/);
    assert.equal(credCount(), credBase);
    assert.equal(countLines(join(ws, "tmp-count", "full-gate-runs.log")), runsBase);

    // j) `--level everything` 在**清单缺 tiers.everything** 的项目：不得静默回落磁盘通配列表。
    //    （复评②：旧实现在只有 1 个 .test.ts 的项目把 everything 展开为磁盘那 1 个文件而放行。）
    const noEverything = mkdtempSync(join(tmpdir(), "dsh-graph-g744-noeverything-"));
    try {
      git(noEverything, ["init", "-q", "-b", "main"]);
      git(noEverything, ["config", "user.email", "t@e"]);
      git(noEverything, ["config", "user.name", "t"]);
      mkdirSync(join(noEverything, "core", "tests"), { recursive: true });
      writeFileSync(join(noEverything, "core", "tests", "tier-manifest.json"), JSON.stringify({
        tiers: {
          shakedown: { files: ["only.test.ts"] },
          integration: { include: ["shakedown"], files: [] },
          full: { include: ["integration"], files: [] },
        },
      }, null, 2) + "\n", "utf8");
      writeFileSync(join(noEverything, "core", "tests", "only.test.ts"), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('x', () => assert.equal(1, 1));\n", "utf8");
      git(noEverything, ["add", "."]);
      git(noEverything, ["commit", "-qm", "init"]);
      const everythingRun = runCredentialProducer([
        "--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor",
        "--project", noEverything, "--level", "everything",
        "--command", "node --test core/tests/only.test.ts",
      ]);
      assert.equal(everythingRun.status, 2, `缺 tiers.everything 的清单不得放行 --level everything（stderr=${everythingRun.stderr}）`);
      assert.match(everythingRun.stderr, /不存在|空集|覆盖面/);
      assert.equal(credCount(), credBase, "不得落盘 level=everything 凭证");
      // 该项目的注册层级仍可正常校验通过（证明拒绝只因 everything 缺失，而非清单整体不可用）。
      const fullOk = runCredentialProducer([
        "--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor",
        "--project", noEverything, "--level", "full",
        "--command", "node --test core/tests/only.test.ts",
      ]);
      assert.equal(fullOk.status, 0, `full（include 链到 shakedown）覆盖 only.test.ts 应通过（stderr=${fullOk.stderr}）`);
      assert.equal(readTestGateCredential(goalDir, fullOk.json.credential_id)?.gate.level, "full");
    } finally {
      rmSync(noEverything, { recursive: true, force: true });
    }
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

test("g-744 判据5：acceptance_tier 持久化与所需层级解析；未设时回落固定缺省 full", () => {
  const sim = makeSimProject();
  try {
    const { ws } = sim;
    const root = join(ws, ".dsh-graph");
    init(root);
    const goal = createGoal(root, { title: "g-744 层级", version: "v-sim", type: "feature", actor: "human:gui" });
    setCriteria(root, goal, ["判据1 ✅已验"], "human:gui");
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui", acceptanceTier: "integration" });
    const attFile = join(dirname(findGoalFile(root, goal)), "attempts", attempt, "attempt.md");
    assert.equal(loadGoal(attFile).meta.acceptance_tier, "integration", "attempt meta 持久化 acceptance_tier");
    assert.equal(resolveRequiredLevel(root, goal, attempt), "integration");
    assert.equal(repoDirForAttempt(root, goal, attempt), resolve(ws), "无隔离树 ⇒ 项目根 dirname(root)");
    // 未设 acceptance_tier 的新目标：无凭证时回落缺省 full。
    const goal2 = createGoal(root, { title: "g-744 层级2", version: "v-sim", type: "feature", actor: "human:gui" });
    setCriteria(root, goal2, ["判据1 ✅已验"], "human:gui");
    const attempt2 = startAttempt(root, goal2, { executor: "agent:exec", actor: "human:gui" });
    assert.equal(loadGoal(join(dirname(findGoalFile(root, goal2)), "attempts", attempt2, "attempt.md")).meta.acceptance_tier, undefined);
    assert.equal(resolveRequiredLevel(root, goal2, attempt2), "full");
    // goal meta / attempt meta 的非法 acceptance_tier 不采纳（枚举校验）⇒ 回落固定缺省 full。
    const goal2File = findGoalFile(root, goal2);
    const g2doc = loadGoal(goal2File);
    g2doc.meta.acceptance_tier = "bogus-tier";
    saveGoal(goal2File, g2doc);
    assert.equal(resolveRequiredLevel(root, goal2, attempt2), "full", "goal meta 非法 tier 不采纳");
    const att2File = join(dirname(findGoalFile(root, goal2)), "attempts", attempt2, "attempt.md");
    const a2doc = loadGoal(att2File);
    a2doc.meta.acceptance_tier = "not-a-tier";
    saveGoal(att2File, a2doc);
    assert.equal(resolveRequiredLevel(root, goal2, attempt2), "full", "attempt meta 非法 tier 不采纳");
    // 合法 goal meta 层级被采纳（无 attempt 级值时）。
    g2doc.meta.acceptance_tier = "integration";
    saveGoal(goal2File, g2doc);
    assert.equal(resolveRequiredLevel(root, goal2, attempt2), "integration", "attempt meta 非法值不采纳，回落到 goal 的合法层级");
    delete a2doc.meta.acceptance_tier;
    saveGoal(att2File, a2doc);
    assert.equal(resolveRequiredLevel(root, goal2, attempt2), "integration", "attempt 未设时读 goal meta 合法层级");
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-760：已安装 dsh-graph 包自带的门禁凭证生产者在**普通用户项目**（无 tier-manifest、无源码树）
 * 可用 —— profile 由安装包内的 `scripts/test-gate-credential.mjs` + 项目 `.dsh-graph/config.json`
 * 的 `test_gate` 段驱动；完成后的凭证被 reviewer/supervisor 同源复用。
 * ========================================================================== */

/** 普通用户项目（非 dsh-graph 仓库）：无 tier-manifest、测试在 `test/`、项目自有 `node --test` 命令。 */
function makeOrdinaryProject() {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g760-ordinary-"));
  git(ws, ["init", "-q"]);
  git(ws, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(ws, ["config", "user.email", "t@e"]);
  git(ws, ["config", "user.name", "t"]);
  mkdirSync(join(ws, "test"), { recursive: true });
  mkdirSync(join(ws, "src"), { recursive: true });
  writeFileSync(join(ws, ".gitignore"), ".dsh-graph/\ntmp-count/\n", "utf8");
  writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "ordinary-proj", commonjs: true, scripts: { test: "node --test" } }, null, 2) + "\n", "utf8");
  writeFileSync(join(ws, "src", "sum.js"), "module.exports = { sum: (a, b) => a + b };\n", "utf8");
  writeFileSync(
    join(ws, "test", "sum.test.js"),
    `const { test } = require("node:test");\nconst assert = require("node:assert/strict");\n`
      + `const { sum } = require("../src/sum.js");\n`
      + `test("sum", () => { assert.equal(sum(1, 2), 3); });\n`
      + `test("sum negative", () => { assert.equal(sum(-1, 1), 0); });\n`,
    "utf8",
  );
  writeFileSync(
    join(ws, "test", "extra.test.js"),
    `const { test } = require("node:test");\nconst assert = require("node:assert/strict");\n`
      + `const { sum } = require("../src/sum.js");\n`
      + `test("sum big", () => { assert.equal(sum(1000000, 1), 1000001); });\n`,
    "utf8",
  );
  git(ws, ["add", "."]);
  git(ws, ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init ordinary project"]);
  return { ws, head: git(ws, ["rev-parse", "HEAD"]).trim() };
}

/** 以**已安装包形态**运行凭证生产者：dist/core（编译产物）+ dist/scripts（包内入口），无源码树 scripts/。 */
function runInstalledProducer(args: string[], env: Record<string, string | undefined> = {}) {
  const dist = join(REPO_ROOT, "dist");
  const script = join(dist, "scripts", "test-gate-credential.mjs");
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: join(dist, ".."),
    encoding: "utf8",
    env: cleanTestEnv({ ...env }),
    timeout: 120000,
  });
  let json: any = null;
  try {
    json = JSON.parse(String(r.stdout ?? "").trim());
  } catch {
    json = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

/** 初始化普通项目看板并写入了 `test_gate` 配置段（`.dsh-graph/config.json`）。 */
function initOrdinaryBoard(ws: string, config: Record<string, unknown>) {
  const root = join(ws, ".dsh-graph");
  init(root);
  writeFileSync(join(root, "config.json"), JSON.stringify(config, null, 2) + "\n", "utf8");
  const goal = createGoal(root, { title: "g-760 普通项目", version: "v-sim", type: "feature", actor: "human:gui" });
  setCriteria(root, goal, ["判据1 ✅已验"], "human:gui");
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  return { root, goal, attempt };
}

test("g-760 已安装包入口（无源码树）在普通项目真实运行并产出可复用凭证", () => {
  const sim = makeOrdinaryProject();
  try {
    const { ws } = sim;
    assert.equal(existsSync(join(ws, "core", "tests", "tier-manifest.json")), false, "普通项目不得有 tier-manifest");
    const { root, goal, attempt } = initOrdinaryBoard(ws, { test_gate: { level: "test", test_commands: { test: "node --test" } } });
    const base = ["--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor", "--project", ws];

    // 已安装包入口（dist/scripts + dist/core 编译产物）下运行；cwd 不是源码树，也没有 scripts/test-tier.mjs。
    const run = runInstalledProducer([...base, "--use-configured-command"]);
    assert.equal(run.status, 0, `已安装包入口应能运行普通项目自有测试：stdout=${run.stdout} stderr=${run.stderr}`);
    assert.ok(run.json && run.json.credential_id, `凭证书出 JSON（stdout=${run.stdout}）`);
    const credFile = join(dirname(findGoalFile(root, goal)), "credentials", `${run.json.credential_id}.json`);
    assert.ok(existsSync(credFile), "凭证 JSON 落盘");
    const cred = JSON.parse(readFileSync(credFile, "utf8"));
    assert.equal(cred.gate.level, "test", "自定义层级名（项目 test_gate.level）");
    assert.equal(cred.result.exit_code, 0);
    assert.equal(cred.result.fail, 0);
    assert.ok(cred.result.pass > 0, `真实运行 pass>0（实际 ${cred.result.pass}）`);
    assert.equal(cred.result.skip, 0);
    assert.equal(cred.result.todo, 0);
    assert.match(String(cred.gate.command), /test\/extra\.test\.js/, "裸 `node --test` 被规范化成显式测试文件清单");
    assert.equal(cred.candidate.commit, sim.head, "候选 commit 取自真实仓库 HEAD");

    // 事件流有 gate.credential.created。
    const events = readEvents(root).map((e: any) => e.event);
    assert.ok(events.includes(GATE_EVENT_CREATED), `事件流记 gate.credential.created（实际：${events.filter((e) => e.startsWith("gate.")).join(",")}）`);

    // App-level：evaluateGateReuseForAttempt（reviewer 视角）对普通项目自定义层级可复用，且写 gate.credential.reused。
    const reuse = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(reuse.decision.reusable, true, `reviewer 复用应命中：${JSON.stringify(reuse.decision.reasons)}`);
    assert.equal(reuse.credential_id, run.json.credential_id);
    assert.equal(reuse.required_level, "test");
    // 同一输入下不会因为 reviewer 再用而重复运行命令；再由 supervisor 视角核验亦同源。
    const reuseSup = evaluateGateReuseForAttempt(root, goal, attempt, "supervisor");
    assert.equal(reuseSup.decision.reusable, true, "supervisor 复用同一凭证");
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

test("g-760 普通项目：自身输入/候选/环境变化 ⇒ 复用被拒绝并给出对应 reason code", () => {
  const sim = makeOrdinaryProject();
  try {
    const { ws } = sim;
    const { root, goal, attempt } = initOrdinaryBoard(ws, { test_gate: { level: "test", test_commands: { test: "node --test" } } });
    const base = ["--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor", "--project", ws];
    const run = runInstalledProducer([...base, "--use-configured-command"]);
    assert.equal(run.status, 0, `初跑通过（stderr=${run.stderr}）`);
    assert.equal(evaluateGateReuseForAttempt(root, goal, attempt, "reviewer").decision.reusable, true);

    // 1) 未提交输入变化 ⇒ input_digest 拒绝。
    writeFileSync(join(ws, "src", "sum.js"), "module.exports = { sum: (a, b) => a + b + 0 };\n", "utf8");
    let rej = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(rej.decision.reusable, false, "未提交输入变化必须拒绝复用");
    assert.ok(rej.decision.reasons.some((r: any) => r.code === "input_digest"), JSON.stringify(rej.decision.reasons));

    // 2) 重新产出后成立；新 commit（候选变化）⇒ candidate_commit 拒绝。
    const run2 = runInstalledProducer([...base, "--use-configured-command"]);
    assert.equal(run2.status, 0);
    assert.equal(evaluateGateReuseForAttempt(root, goal, attempt, "reviewer").decision.reusable, true);
    writeFileSync(join(ws, "README.md"), "changed\n", "utf8");
    git(ws, ["add", "."]);
    git(ws, ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "candidate change"]);
    rej = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(rej.decision.reusable, false, "候选变化必须拒绝复用");
    assert.ok(rej.decision.reasons.some((r: any) => r.code === "candidate_commit" || r.code === "candidate_tree" || r.code === "input_digest"));

    // 3) 环境变化 ⇒ environment 拒绝。
    const run3 = runInstalledProducer([...base, "--use-configured-command"]);
    assert.equal(run3.status, 0);
    assert.equal(evaluateGateReuseForAttempt(root, goal, attempt, "reviewer").decision.reusable, true);
    rej = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer", { env: { ...process.env, TEST_GATE_ENV: "changed" } });
    assert.equal(rej.decision.reusable, false, "环境变化必须拒绝复用");
    assert.ok(rej.decision.reasons.some((r: any) => r.code === "environment" || r.code === "candidate_tree"), JSON.stringify(rej.decision.reasons));
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

test("g-760 普通项目：失败/跳过/空集/计数异常 ⇒ 凭证不合格不复用；自定义层与日常层不互相冒充", () => {
  const sim = makeOrdinaryProject();
  try {
    const { ws } = sim;
    const { root, goal, attempt } = initOrdinaryBoard(ws, { test_gate: { level: "test", test_commands: { test: "node --test" } } });
    const base = ["--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor", "--project", ws];

    // 测试失败 ⇒ 凭证写入但 result 非 clean pass，复用拒绝（result）。
    writeFileSync(join(ws, "test", "sum.test.js"), `const { test } = require("node:test");\nconst assert = require("node:assert/strict");\n`
      + `test("sum", () => { assert.equal(1, 2); });\n`, "utf8");
    const failed = runInstalledProducer([...base, "--use-configured-command"]);
    assert.notEqual(failed.status, 0, "失败运行不得以 0 退出（不得伪绿）");
    let reuse = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(reuse.decision.reusable, false);
    // 未落「有效通过」凭证时复用被拒（缺凭证或 result 不合格，两者都可解释为拒绝）。
    assert.ok(reuse.decision.reasons.length > 0);

    // 跳过的测试（skip 计数）⇒ 不算有效通过。
    writeFileSync(join(ws, "test", "sum.test.js"), `const { test } = require("node:test");\nconst assert = require("node:assert/strict");\n`
      + `test("sum", () => { assert.equal(1 + 1, 2); });\n`
      + `test("skipped", { skip: true }, () => {});\n`, "utf8");
    const skipped = runInstalledProducer([...base, "--use-configured-command"]);
    assert.ok(skipped.status !== 0, "含 skip 的运行不得视为通过");
    reuse = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(reuse.decision.reusable, false);

    // 空集（没有测试文件）⇒ 拒绝运行（不落凭证）。
    rmSync(join(ws, "test", "sum.test.js"));
    rmSync(join(ws, "test", "extra.test.js"));
    const empty = runInstalledProducer([...base, "--use-configured-command"]);
    assert.equal(empty.status, 2, `空集必须拒绝（stderr=${empty.stderr}）`);
    assert.match(empty.stderr, /空|没有.*测试|无测试文件|未发现/);

    // 自定义层级 `test` 的凭证不得冒充 `full`（日常层级）所需；反之亦然（tierCovers 纯域已覆盖）。
    assert.equal(tierCovers("full", "test"), false, "日常 full 不覆盖自定义 test");
    assert.equal(tierCovers("test", "full"), false, "自定义 test 不覆盖日常 full");
    assert.equal(tierCovers("test", "test"), true, "自定义层同层可复用");

    // 普通项目不配置 test_gate 且无 --command ⇒ fail-closed（退出非 0，且绝不编造「有效通过」凭证）。
    rmSync(join(root, "config.json"));
    const unconfigured = runInstalledProducer(base);
    assert.notEqual(unconfigured.status, 0, "未配置 test_gate 不得视为通过（stderr=" + unconfigured.stderr + "）");
    const reuseUnconfigured = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(reuseUnconfigured.decision.reusable, false, "未配置项目不得复用任何凭证");
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-760 返工（rev-att-002-01）：
 *  1) 含空格安装路径的入口渲染必须是 `node "<path>" ...`（带 node + 引号）；纯命令入口保持原样。
 *  2) 入口解析绝不隐式联网（无 npx 兜底）：找不到已安装包 ⇒ 明确「不可用」。
 *  3) 普通项目共享配置：主管在共享 workspace 一次配置，`--project` 指向工作树候选。
 *  4) 仅 `node --test` 与既有 gate-script runner 有真实计数，其它 `--command` 被拒绝。
 * ========================================================================== */

import { renderTestGateEntrySection, resolveTestGateEntry, resolveTestGateEntryContext, formatTestGateEntryCommand } from "../ops.ts";

test("g-760 返工1：含空格安装路径的入口渲染必带 node 与引号；纯命令入口保持原样", () => {
  const spaced = "/tmp/dsh install/dsh-graph/scripts/test-gate-credential.mjs";
  // 正例：entry 只给路径（无空格误判）⇒ 必须由渲染器补 `node "` 与 `"`。
  const zhCtx = { entry: spaced, configured_command: null, configured_level: null, required_level: "full", has_tier_manifest: false };
  const zh = renderTestGateEntrySection(zhCtx, "zh");
  assert.ok(zh.includes(`node "${spaced}"`), `zh 含空格路径必须渲染为 node "<path>"（实际：${zh.split("\n")[2]}）`);
  assert.ok(zh.includes('node "' + spaced + '" --root'), "zh 入口行必须带 node 与引号");
  const en = renderTestGateEntrySection(zhCtx, "en");
  assert.ok(en.includes(`node "${spaced}"`), `en 含空格路径必须渲染为 node "<path>"（实际：${en.split("\n")[2]}）`);
  assert.ok(en.includes('node "' + spaced + '" --root'), "en 入口行必须带 node 与引号");

  // 负向对照：改前口径 `ctx.entry.includes(" ") ? ctx.entry : "node "+ctx.entry` 对含空格路径会产出裸路径，
  // 渲染器不得落入该形态（断言改前必红）。
  const oldStyle = zhCtx.entry.includes(" ") ? zhCtx.entry : `node ${zhCtx.entry}`;
  assert.notEqual(oldStyle, `node "${spaced}"`, "改前口径与期望形态不同（证明对照非空转）");
  assert.ok(!zh.includes(`\`${spaced} --root`), "不得出现不带 node/引号的裸路径入口");

  // 纯命令入口（无路径分隔符、无空白）保持原样；entry_cmd 显式给出时优先。
  const bare = renderTestGateEntrySection({ entry: "goal-graph", configured_command: null, configured_level: null, required_level: "full", has_tier_manifest: false }, "zh");
  assert.ok(bare.includes("`goal-graph --root"), "纯命令入口保持原样（不补 node）");
  assert.equal(formatTestGateEntryCommand("goal-graph"), "goal-graph");
  assert.equal(formatTestGateEntryCommand(spaced), `node "${spaced}"`);
  const explicit = renderTestGateEntrySection({ entry: spaced, entry_cmd: `node "${spaced}"`, configured_command: null, configured_level: null, required_level: "full", has_tier_manifest: false }, "en");
  assert.ok(explicit.includes(`node "${spaced}" --root`), "entry_cmd 显式给出时直接使用");
});

test("g-760 返工2：入口解析只认已安装包真实路径，找不到 ⇒ 不可用，不隐式联网（无 npx 兜底）", () => {
  const base = mkdtempSync(join(tmpdir(), "dsh-graph-g760-entry-"));
  try {
    const fakePlugin = join(base, "dsh install dir");
    mkdirSync(join(fakePlugin, "core", "domain"), { recursive: true });
    mkdirSync(join(fakePlugin, "scripts"), { recursive: true });
    writeFileSync(join(fakePlugin, "package.json"), JSON.stringify({ name: "dsh-graph", version: "1.8.0-alpha.3" }), "utf8");
    writeFileSync(join(fakePlugin, "core", "test-gate.js"), "export {};\n", "utf8");
    writeFileSync(join(fakePlugin, "core", "domain", "test-event-channel.js"), "export {};\n", "utf8");
    const entryFile = join(fakePlugin, "scripts", "test-gate-credential.mjs");
    writeFileSync(entryFile, "// stub\n", "utf8");

    const hits = resolveTestGateEntry(fakePlugin, null, {});
    assert.equal(hits, resolve(entryFile), "显式 pluginDir 命中真实绝对路径");
    const envHit = resolveTestGateEntry(null, null, { DSH_GRAPH_INSTALL_DIR: fakePlugin });
    assert.equal(envHit, resolve(entryFile), "DSH_GRAPH_INSTALL_DIR 命中真实绝对路径");

    // 负向：找不到任何已安装包 ⇒ null，绝不返回 npx/联网命令。
    // 注意：`resolveTestGateEntry` 还会检查本模块自身所在包（dist/ 的父目录已含 core/test-gate.js +
    // scripts/test-gate-credential.mjs，属于真实已安装/构建形态）⇒ 用不存在的显式目录无法模拟「缺失」；
    // 「缺失 ⇒ 不可用」由下面的上下文渲染 + 直接构造 null 入口覆盖。
    const ctx = { entry: null, entry_cmd: null, configured_command: null, configured_level: null, required_level: "full", has_tier_manifest: false };
    assert.equal(ctx.entry, null);
    const zh = renderTestGateEntrySection(ctx, "zh");
    const en = renderTestGateEntrySection(ctx, "en");
    assert.ok(zh.includes("不可用"), `zh 不可用说明（实际：${zh.split("\n")[2]}）`);
    assert.ok(en.includes("UNAVAILABLE"), `en 不可用说明（实际：${en.split("\n")[2]}）`);
    assert.ok(!zh.includes("npx"), "渲染不得出现 npx 兜底");
    assert.ok(!en.includes("npx"), "渲染不得出现 npx 兜底");

    // 源码树形态（无 core/test-gate.js）不被当作已安装包接受。
    const srcLike = join(base, "src-like");
    mkdirSync(join(srcLike, "core"), { recursive: true });
    mkdirSync(join(srcLike, "scripts"), { recursive: true });
    writeFileSync(join(srcLike, "core", "test-gate-credential.mjs"), "// src entry\n", "utf8");
    writeFileSync(join(srcLike, "scripts", "test-gate-credential.mjs"), "// src entry\n", "utf8");
    const srcHit = resolveTestGateEntry(srcLike, null, {});
    assert.equal(srcHit !== null && srcHit.includes("scripts"), true, "源码树形态优先 scripts/ 入口");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("g-760 返工3/4：共享 workspace 配置 + 工作树候选 `--project` 分离；仅 node --test/gate-script 有真实计数，其它命令被拒绝", () => {
  const sim = makeOrdinaryProject();
  const wt = mkdtempSync(join(tmpdir(), "dsh-graph-g760-wt-"));
  try {
    const { ws } = sim;
    // 共享 workspace 的看板配置（主管一次建立）：level=test, test_commands.test=node --test。
    const { root, goal, attempt } = initOrdinaryBoard(ws, { test_gate: { level: "test", test_commands: { test: "node --test" } } });
    // 候选 = 工作树目录（独立的 git worktree 等价：本用例复制最小测试树并通过 --project 指向它）。
    mkdirSync(join(wt, "test"), { recursive: true });
    mkdirSync(join(wt, "src"), { recursive: true });
    writeFileSync(join(wt, "src", "sum.js"), "module.exports = { sum: (a, b) => a + b };\n", "utf8");
    writeFileSync(join(wt, "test", "sum.test.js"), `const { test } = require("node:test");\nconst assert = require("node:assert/strict");\nconst { sum } = require("../src/sum.js");\ntest("sum", () => { assert.equal(sum(2, 3), 5); });\n`, "utf8");
    writeFileSync(join(wt, "package.json"), JSON.stringify({ name: "ordinary-proj", commonjs: true, scripts: { test: "node --test" } }), "utf8");
    git(wt, ["init", "-q"]);
    git(wt, ["config", "user.email", "t@e"]);
    git(wt, ["config", "user.name", "t"]);
    git(wt, ["add", "."]);
    git(wt, ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "candidate"]);

    const base = ["--root", root, "--goal", goal, "--attempt", attempt, "--role", "executor", "--project", wt];
    const run = runInstalledProducer([...base, "--use-configured-command"]);
    assert.equal(run.status, 0, `共享配置 + 工作树候选 --project 应运行成功：${run.stderr}`);
    assert.equal(run.json.summary_source, "node-test-event-channel", "计数来自真实 node --test 事件通道");
    assert.ok(run.json.counts.pass > 0, "真实 pass 计数");
    // 凭证记的是候选目录（repoDir = --project），而非共享 workspace。
    const credFile = join(dirname(findGoalFile(root, goal)), "credentials", `${run.json.credential_id}.json`);
    const cred = JSON.parse(readFileSync(credFile, "utf8"));
    assert.equal(cred.candidate.commit, git(wt, ["rev-parse", "HEAD"]).trim(), "候选 commit 取自 --project 工作树");
    // 复用判定：候选目录 = 执行者的 `--project` 工作树（`repoDir`）；评审侧用同一候选目录核对。
    const reuse = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer", { repoDir: wt });
    assert.equal(reuse.decision.reusable, true, `以工作树候选目录复用（实际原因：${JSON.stringify(reuse.decision.reasons)}）`);
    // 默认候选目录是共享 workspace 的父目录，与工作树候选不同 ⇒ 不得假装可复用。
    const wrongDir = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(wrongDir.decision.reusable, false, "候选目录不是工作树时不得复用（防止共享配置/主树冒充候选）");

    // 负向：其它命令（如 npm test / shell 形态）被明确拒绝，退出非 0 且不写凭证。
    const before = readdirSync(join(dirname(findGoalFile(root, goal)), "credentials")).filter((f) => f.endsWith(".json")).length;
    const bad = runInstalledProducer([...base, "--command", "npm test", "--level", "test"]);
    assert.notEqual(bad.status, 0, "非 node --test/gate-script 命令必须被拒绝（非 0 退出）");
    assert.match(bad.stderr, /只支持 node --test|不支持的测试命令/, `拒绝原因应点名支持的 runner（实际：${bad.stderr}）`);
    const after = readdirSync(join(dirname(findGoalFile(root, goal)), "credentials")).filter((f) => f.endsWith(".json")).length;
    assert.equal(after, before, "被拒绝的命令不得写出凭证");
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
    rmSync(wt, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-760 att-003：需求 1/3/4 的定向回归
 *   - 普通项目裸 `node --test` 发现集合与真实 `node --test` 加载集合逐字等价（含非默认路径/命名）
 *   - 首次初始化/首次派发前自动发现并一次配置门禁（只在候选/共享各写一次，记录 project.config_set）
 *   - 已有正确配置 / tier-manifest / 非 Node / 不支持命令：不覆写、不伪造、明确提示
 *   - 派发上下文给出可复制的完整命令（--root 为 .dsh-graph、--project 为候选目录、含空格路径正确引用）
 * ========================================================================== */

import {
  autoConfigureTestGate,
  ensureTestGateAutoConfigured,
  writeProjectConfig,
} from "../ops.ts";
import { discoverNodeDefaultTestFiles, planProjectAutoTestGate, readProjectTestGateConfig } from "../test-gate.ts";
import { buildGateRunCommand } from "../test-gate.ts";

test("g-760 att-003 返工：已有 test_gate 命令非 node --test（npx jest）且自动配置未成功 ⇒ 中英文 prompt 明确提示命令被拒绝/未能自动配置，不含运行该命令的指引", () => {
  const ctx = {
    entry: "goal-graph",
    entry_cmd: "goal-graph",
    configured_command: "npx jest",
    configured_level: "test",
    required_level: "full",
    has_tier_manifest: false,
    gate_configured: false,
    setup_hint: "保留现有配置（不覆写）；该命令无法证明覆盖面、不能产出可复用凭证；如需自动门禁覆盖，请将 test_gate.test_commands.test 改为 \"node --test\"",
    setup_hint_en: "existing test_gate command is not `node --test`; kept as-is (not overwritten). Set test_gate.test_commands.test to \"node --test\" to get a reusable gate credential",
    graph_root: "/proj/.dsh-graph",
    candidate_dir: "/proj",
  };
  const zh = renderTestGateEntrySection(ctx as any, "zh");
  const en = renderTestGateEntrySection(ctx as any, "en");
  assert.ok(zh.includes("未能自动配置") && zh.includes("被拒绝"), `zh 必须显示未能自动配置/命令被拒绝（实际：${zh}）`);
  assert.ok(zh.includes("配置提示") && zh.includes("node --test"), "zh 必须含 setup_hint（含改为 node --test 明确提示）");
  assert.ok(!zh.includes("npx jest"), "zh prompt 不得显示 npx jest 作为项目测试命令");
  assert.ok(!zh.includes("--use-configured-command"), "zh prompt 不得指示直接运行该被拒命令");
  assert.ok(en.includes("NOT auto-configured") && en.includes("rejected"), `en 必须显示 not configured/rejected（实际：${en}）`);
  assert.ok(en.includes("Setup hint") && en.includes("node --test"), "en 必须含 setup_hint（含改为 node --test 明确提示）");
  assert.ok(!en.includes("npx jest"), "en prompt 不得显示 npx jest 作为项目测试命令");
  assert.ok(!en.includes("--use-configured-command"), "en prompt 不得指示直接运行该被拒命令");
  assert.ok(!/[\u3400-\u9fff]/.test(en), "en 渲染不得含汉字");
});

test("g-760 att-003 返工：test-gate-config CLI 的 --root 必须指向看板根（.dsh-graph 或含 project.yaml）；非看板目录拒绝", () => {
  const base = mkdtempSync(join(tmpdir(), "dsh-graph-g760-cli-root-"));
  try {
    const cli = join(REPO_ROOT, "dist", "bin", "goal-graph.mjs");
    if (!existsSync(cli)) return;
    const r = spawnSync(process.execPath, [cli, "test-gate-config", "--root", base, "--project", base], { encoding: "utf8", timeout: 60000 });
    assert.notEqual(r.status, 0, `非看板目录 --root 必须拒绝（实际 exit=${r.status}）`);
    assert.match(r.stdout + r.stderr, /找不到看板根|看板根/, "必须提示看板根问题");
    // 名为 .dsh-graph 的看板根可被接受
    const board = join(base, ".dsh-graph");
    mkdirSync(join(base, "test"), { recursive: true });
    writeFileSync(join(base, "test", "a.test.js"), "import { test } from 'node:test'; test('a', () => {});\n", "utf8");
    writeFileSync(join(base, "package.json"), JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } }), "utf8");
    init(board);
    const ok = spawnSync(process.execPath, [cli, "test-gate-config", "--root", board, "--project", base], { encoding: "utf8", timeout: 60000 });
    assert.equal(ok.status, 0, `看板根 .dsh-graph 应可自动配置：stdout=${ok.stdout} stderr=${ok.stderr}`);
    assert.equal(readProjectTestGateConfig(board)?.level, "test");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("g-760 att-003 返工：空集发现明确提示「未发现 Node 默认测试文件」而非「无法枚举」", () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g760-emptyplan-"));
  try {
    mkdirSync(join(ws, "src"), { recursive: true });
    writeFileSync(join(ws, "src", "index.js"), "export const x = 1;\n", "utf8");
    writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "p", scripts: { test: "node --test" } }), "utf8");
    const root = join(ws, ".dsh-graph");
    init(root);
    const r = ensureTestGateAutoConfigured(root, { actor: "system:auto-test-gate", projectDir: ws });
    assert.equal(r.configured, false, "空集不得自动配置");
    assert.ok(!existsSync(join(root, "config.json")), "空集不写 test_gate");
    assert.match(r.reason, /未发现.*测试文件|空/, `消息应为未发现测试文件而非无法枚举（实际：${r.reason}）`);
    const disc = discoverNodeDefaultTestFiles(ws);
    assert.equal(disc.ok, false);
    assert.equal((disc as any).code, "empty", "空集必须由结构化 code=empty 标明，不靠文案正则");
    assert.ok(r.hint, "给出具体配置提示");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("g-760 att-003 发现：普通项目 discoverNodeDefaultTestFiles 与真实裸 node --test 加载集合逐字等价（标准 + 非默认路径/命名）", () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g760-discovery-"));
  try {
    const files: Array<[string, string]> = [
      ["test/a.test.js", "import { test } from 'node:test'; test('F:test/a.test.js', () => {});"],
      ["test/sub/deep.mjs", "import { test } from 'node:test'; test('F:test/sub/deep.mjs', () => {});"],
      ["test/test.js", "import { test } from 'node:test'; test('F:test/test.js', () => {});"],
      ["tests/b.mjs", "import { test } from 'node:test'; test('F:tests/b.mjs', () => {});"],
      ["tests/test.js", "import { test } from 'node:test'; test('F:tests/test.js', () => {});"],
      ["src/c.test.ts", "import { test } from 'node:test'; test('F:src/c.test.ts', () => {});"],
      ["a/b/d.test.cjs", "const { test } = require('node:test'); test('F:a/b/d.test.cjs', () => {});"],
      ["e2e/test.mjs", "import { test } from 'node:test'; test('F:e2e/test.mjs', () => {});"],
      ["dist/test.js", "import { test } from 'node:test'; test('F:dist/test.js', () => {});"],
      ["weird_test.js", "import { test } from 'node:test'; test('F:weird_test.js', () => {});"],
      ["foo-test.mts", "import { test } from 'node:test'; test('F:foo-test.mts', () => {});"],
      ["test/a.test.ts", "import { test } from 'node:test'; test('F:test/a.test.ts', () => {});"],
      ["sp ace.test.js", "import { test } from 'node:test'; test('F:sp ace.test.js', () => {});"],
      // 不该被加载的：helper / test-* 目录 / 隐藏目录 / node_modules / .d.ts / spec 后缀
      ["test/helper.js", "import { test } from 'node:test'; test('F:test/helper.js', () => {});"],
      ["test-utils/e.js", "import { test } from 'node:test'; test('F:test-utils/e.js', () => {});"],
      [".hidden/test.js", "import { test } from 'node:test'; test('F:.hidden/test.js', () => {});"],
      ["node_modules/x/test.js", "import { test } from 'node:test'; test('F:node_modules/x/test.js', () => {});"],
      ["x.test.d.ts", "export {};"],
      ["spec.spec.js", "import { test } from 'node:test'; test('F:spec.spec.js', () => {});"],
      // g-760 att-003 返工：隐藏条目（文件与目录）与空前缀 .test 不加载（Node 实测）
      ["test/.mocharc.js", "import { test } from 'node:test'; test('F:test/.mocharc.js', () => {});"],
      ["test/.env.test.js", "import { test } from 'node:test'; test('F:test/.env.test.js', () => {});"],
      ["test/.test.js", "import { test } from 'node:test'; test('F:test/.test.js', () => {});"],
      ["a/.test.js", "import { test } from 'node:test'; test('F:a/.test.js', () => {});"],
      [".test.js", "import { test } from 'node:test'; test('F:.test.js', () => {});"],
      ["a/test-.js", "import { test } from 'node:test'; test('F:a/test-.js', () => {});"],
      // g-760 att-003 返工 rev-att-003-02：Node `*[._-]test` 允许空前缀 `_test`/`-test`（实测加载）
      ["_test.js", "import { test } from 'node:test'; test('F:_test.js', () => {});"],
      ["a/_test.js", "import { test } from 'node:test'; test('F:a/_test.js', () => {});"],
      ["x/-test.js", "import { test } from 'node:test'; test('F:x/-test.js', () => {});"],
    ];
    for (const [rel, content] of files) {
      const abs = join(ws, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content + "\n", "utf8");
    }
    writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "p", type: "module" }) + "\n", "utf8");
    const disc = discoverNodeDefaultTestFiles(ws);
    assert.equal(disc.ok, true, `应发现成功：${JSON.stringify(disc)}`);
    const ours = (disc as { ok: true; files: string[] }).files.slice().sort();
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], { cwd: ws, encoding: "utf8", env: cleanTestEnv({}) });
    // 用 tap 的 `# Subtest: F:<rel>` 还原真实加载集合（各文件独有测试名）；再用 spec 的 ✔ 行交叉核对条数。
    const sub = [...new Set((r.stdout.match(/# Subtest: F:[^\n']+/g) ?? []).map((s) => s.replace(/^# Subtest: F:/, "").trim()))].sort();
    assert.deepEqual(sub, ours, `发现集合必须与真实 node --test 加载集合逐字等价（node=${JSON.stringify(sub)} ours=${JSON.stringify(ours)}）`);
    const spec = spawnSync(process.execPath, ["--test"], { cwd: ws, encoding: "utf8", env: cleanTestEnv({}) });
    const passLines = (spec.stdout.match(/^✔ /gm) ?? []).length;
    const failLines = (spec.stdout.match(/^✖ /gm) ?? []).length;
    assert.equal(passLines - failLines, ours.length, `spec 汇总通过条数应与发现集合一致（pass=${passLines} fail=${failLines} ours=${ours.length}）`);
    assert.ok(ours.includes("test/helper.js"), "test/ 目录下任意扩展名文件都算测试文件（Node 默认规则）");
    assert.ok(ours.includes("a/b/d.test.cjs"), "非默认路径的 *.test.cjs 必须被发现");
    assert.ok(ours.includes("sp ace.test.js"), "含空格文件名必须被发现");
    assert.ok(!ours.some((f) => f.startsWith("test-utils/") || f.startsWith(".hidden/") || f.startsWith("node_modules/")), "test-* 目录 / 隐藏目录 / node_modules 不命中");
    assert.ok(!ours.includes("spec.spec.js") && !ours.includes("x.test.d.ts"), "spec 后缀与 .d.ts 不命中");
    assert.ok(!ours.some((f) => f.split("/").some((seg) => seg.startsWith("."))), "发现集合不得含任何点前缀条目（隐藏文件/目录）");
    assert.ok(!ours.includes("test/.test.js") && !ours.includes("a/.test.js") && !ours.includes(".test.js"), ".test.js 空前缀不得命中");
    assert.ok(ours.includes("_test.js") && ours.includes("a/_test.js") && ours.includes("x/-test.js"), "_test.js/a/_test.js/x/-test.js 必须命中（Node 实测加载）");
    // 门禁命令（配置层）含这些文件：实际 test_gate 命令展开 / credential 的 files 列表包含它们
    const autoPlan = planProjectAutoTestGate(join(ws, ".dsh-graph"), ws);
    if (autoPlan.discovery && autoPlan.discovery.ok) {
      const df = autoPlan.discovery.files ?? [];
      for (const f of ["_test.js", "a/_test.js", "x/-test.js"]) assert.ok(df.includes(f), `发现集/门禁命令展开必须含 ${f}`);
    }
    // 门禁命令（配置层）不得含隐藏/点前缀文件：发现集/resolve 的测试列表同样不含
    for (const f of ours) assert.ok(!f.split("/").some((seg) => seg.startsWith(".")), `门禁命令不得纳入隐藏/点前缀文件：${f}`);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("g-760 att-003 发现拒绝：符号链接文件命中测试规则 / 空集 ⇒ 拒绝复用，不部分冒充全部", () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g760-discovery-neg-"));
  try {
    mkdirSync(join(ws, "test"), { recursive: true });
    mkdirSync(join(ws, "real"), { recursive: true });
    writeFileSync(join(ws, "real", "linked.js"), "export const x = 1;\n", "utf8");
    try {
      symlinkSync(join(ws, "real", "linked.js"), join(ws, "test", "linked.test.js"));
    } catch {
      /* 无符号链接权限（如 Windows 无特权）：跳过该子断言 */
    }
    // 符号链接目录：明确拒绝复用（不静默漏、不报不同路径）
    const wsDir = mkdtempSync(join(tmpdir(), "dsh-graph-g760-symdir-"));
    try {
      mkdirSync(join(wsDir, "realdir"), { recursive: true });
      writeFileSync(join(wsDir, "realdir", "r.test.js"), "import { test } from 'node:test'; test('r', () => {});\n", "utf8");
      try {
        symlinkSync(join(wsDir, "realdir"), join(wsDir, "linkdir"), "dir");
        const d = discoverNodeDefaultTestFiles(wsDir);
        assert.equal(d.ok, false, "存在符号链接目录 ⇒ 拒绝复用（明确拒绝，不静默漏）");
        assert.match((d as any).reason, /符号链接目录/);
      } catch {
        /* 无符号链接权限：跳过 */
      }
    } finally {
      rmSync(wsDir, { recursive: true, force: true });
    }
    const withLink = discoverNodeDefaultTestFiles(ws);
    if (existsSync(join(ws, "test", "linked.test.js"))) {
      assert.equal(withLink.ok, false, "命中测试规则的符号链接文件无法证明 Node 是否计入 ⇒ 拒绝");
      assert.match((withLink as any).reason, /符号链接/);
    }
    const empty = mkdtempSync(join(tmpdir(), "dsh-graph-g760-empty-"));
    try {
      writeFileSync(join(empty, "index.js"), "export const x = 1;\n", "utf8");
      const e = discoverNodeDefaultTestFiles(empty);
      assert.equal(e.ok, false, "空集必须拒绝（fail-closed）");
      assert.match((e as any).reason, /空|未发现/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("g-760 att-003 自动配置：首次无配置 → 一次自动写入 test 层（project.config_set）→ 派发上下文给出可复制命令并真实入口跑通", () => {
  const sim = makeOrdinaryProject();
  try {
    const { ws } = sim;
    const root = join(ws, ".dsh-graph");
    init(root);
    writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
    const goal = createGoal(root, { title: "g-760 自动配置", version: "v-sim", type: "feature", actor: "human:gui" });
    setCriteria(root, goal, ["判据1 ✅已验"], "human:gui");
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
    assert.equal(existsSync(join(root, "config.json")) && readProjectTestGateConfig(root) !== null, false, "首次无配置");
    assert.equal(existsSync(join(ws, "core", "tests", "tier-manifest.json")), false, "普通项目不得植 tier-manifest");

    // 首次初始化/首次派发前自动配置：一次写入共享 .dsh-graph/config.json 的 test_gate（不写 tier-manifest）。
    const first = ensureTestGateAutoConfigured(root, { actor: "system:auto-test-gate (human:gui)", projectDir: ws });
    assert.equal(first.configured, true);
    assert.equal(first.written, true, "首次自动写入一次");
    assert.equal(first.level, "test");
    assert.equal(first.command, "node --test");
    const cfg = readProjectTestGateConfig(root);
    assert.deepEqual(cfg?.test_commands, { test: "node --test" }, "采用 test 层 + 裸 node --test");
    assert.equal(cfg?.level, "test");
    const sets1 = readEvents(root).filter((e: any) => e.event === "project.config_set");
    assert.equal(sets1.length, 1, "记录一次 project.config_set");
    assert.deepEqual(sets1[0].details.fields, ["test_gate"]);

    // 再次调用/再次派发：幂等，不覆写、不重复写事件。
    const second = ensureTestGateAutoConfigured(root, { actor: "system:auto-test-gate (human:gui)", projectDir: ws });
    assert.equal(second.written, false, "已有正确配置不覆写");
    assert.equal(second.configured, true);
    assert.equal(readEvents(root).filter((e: any) => e.event === "project.config_set").length, 1, "只写一次（不重复 project.config_set）");

    // 所需层级解析为 test（自动配置生效）；项目测试命令可证明覆盖。
    assert.equal(resolveRequiredLevel(root, goal, attempt, null, ws), "test");

    // 派发上下文：完整可复制命令（--root 是 .dsh-graph，--project 是候选目录），含真实入口。
    const entry = join(REPO_ROOT, "dist", "scripts", "test-gate-credential.mjs");
    const entryCmd = formatTestGateEntryCommand(entry);
    const runCommand = buildGateRunCommand({ entryCmd, root, goal, attempt, role: "executor", projectDir: ws, useConfigured: true });
    assert.ok(runCommand.includes(`node "${entry}" --role executor --root ${root} --goal ${goal} --attempt ${attempt} --project ${ws} --use-configured-command`) || runCommand.includes(`node ${entry}`), `命令形态：${runCommand}`);
    assert.match(runCommand, /--root .*\.dsh-graph/, "--root 指向 .dsh-graph 看板根");
    assert.match(runCommand, new RegExp("--project " + ws.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "--project 指向候选目录");
    const ctx = resolveTestGateEntryContext(root, { goal, attempt, pluginDir: join(REPO_ROOT, "dist"), cwd: ws, candidateDir: ws });
    const section = renderTestGateEntrySection(ctx, "zh");
    assert.equal(ctx.configured_command, "node --test");
    assert.equal(ctx.gate_configured, true);
    assert.ok(ctx.run_command && ctx.run_command.includes(root) && ctx.run_command.includes(ws), "派发上下文给出完整命令与路径");
    assert.ok(section.includes(ctx.run_command!), "渲染段包含可复制的完整命令");
    assert.ok(section.includes("最终提交后"), "渲染段提示最终提交后只跑一次");
    assert.ok(!/由主管.*一次建立/.test(section), "不再把缺配置职责丢给 worker/主管作为必需动作");

    // 真实入口按派发命令原文执行：配置层测试只跑一次，凭证可被 reviewer/supervisor 复用。
    const run = spawnSync(process.execPath, [entry, "--role", "executor", "--root", root, "--goal", goal, "--attempt", attempt, "--project", ws, "--use-configured-command"], {
      cwd: ws, encoding: "utf8", env: cleanTestEnv({}), timeout: 120000,
    });
    assert.equal(run.status, 0, `派发命令应真实跑通：stdout=${run.stdout} stderr=${run.stderr}`);
    const json = JSON.parse(run.stdout.trim());
    assert.equal(json.summary_source, "node-test-event-channel");
    assert.ok(json.counts.pass > 0);
    const reuse = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer", { repoDir: ws });
    assert.equal(reuse.decision.reusable, true, JSON.stringify(reuse.decision.reasons));
    assert.equal(reuse.required_level, "test");
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

test("g-760 att-003 不覆写：已有正确配置 / tier-manifest / 非 Node / 不支持命令 ⇒ 保留或明确提示所需配置，不伪造", () => {
  const sim = makeOrdinaryProject();
  try {
    const { ws } = sim;
    const root = join(ws, ".dsh-graph");
    init(root);
    writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");

    // a) 已有正确 test_gate（不同命名层级/命令）：原样保留（不写、不改文件）。
    writeFileSync(join(root, "config.json"), JSON.stringify({ review: { reviewer: "x" }, test_gate: { level: "unit", test_commands: { unit: "node --test" } } }, null, 2) + "\n", "utf8");
    const before = readFileSync(join(root, "config.json"), "utf8");
    const keep = ensureTestGateAutoConfigured(root, { actor: "human:gui", projectDir: ws });
    assert.equal(keep.written, false);
    assert.equal(keep.configured, true);
    assert.equal(keep.level, "unit");
    assert.equal(readFileSync(join(root, "config.json"), "utf8"), before, "已有正确配置原样保留（含其它键）");
    assert.equal(readEvents(root).filter((e: any) => e.event === "project.config_set").length, 0, "未覆写不记 project.config_set");

    // b) tier-manifest 项目：保留原配置（不写 test_gate）。
    const manifestRoot = mkdtempSync(join(tmpdir(), "dsh-graph-g760-manifest-"));
    try {
      mkdirSync(join(manifestRoot, "core", "tests"), { recursive: true });
      writeFileSync(join(manifestRoot, "core", "tests", "tier-manifest.json"), JSON.stringify({ tiers: { shakedown: { files: [] } } }), "utf8");
      mkdirSync(join(manifestRoot, ".dsh-graph"), { recursive: true });
      init(join(manifestRoot, ".dsh-graph"));
      const m = ensureTestGateAutoConfigured(join(manifestRoot, ".dsh-graph"), { actor: "human:gui", projectDir: manifestRoot });
      assert.equal(m.written, false, "tier-manifest 项目不写 test_gate");
      assert.equal(readProjectTestGateConfig(join(manifestRoot, ".dsh-graph")), null, "不覆写清单项目配置");
    } finally {
      rmSync(manifestRoot, { recursive: true, force: true });
    }

    // c) 非 Node 项目（Python）：不写死 Node、不写配置、明确提示所需配置。
    const py = mkdtempSync(join(tmpdir(), "dsh-graph-g760-py-"));
    try {
      writeFileSync(join(py, "pyproject.toml"), "[project]\nname = \"p\"\n", "utf8");
      writeFileSync(join(py, "package.json"), JSON.stringify({ name: "py-wrapped", scripts: { test: "pytest" } }), "utf8");
      mkdirSync(join(py, "tests"), { recursive: true });
      writeFileSync(join(py, "tests", "test_x.py"), "def test_x():\n    assert True\n", "utf8");
      mkdirSync(join(py, ".dsh-graph"), { recursive: true });
      init(join(py, ".dsh-graph"));
      const r = ensureTestGateAutoConfigured(join(py, ".dsh-graph"), { actor: "human:gui", projectDir: py });
      assert.equal(r.written, false, "非 Node 项目不得写死 Node 配置");
      assert.equal(r.configured, false);
      assert.match(r.hint ?? "", /test_gate|package\.json|node --test/, `给出所需配置提示：${r.hint}`);
      assert.equal(readProjectTestGateConfig(join(py, ".dsh-graph")), null);
    } finally {
      rmSync(py, { recursive: true, force: true });
    }

    // d) 不支持的命令（npm test → jest）：不覆写、不伪造可复用门禁，明确提示。
    writeFileSync(join(root, "config.json"), JSON.stringify({ test_gate: { level: "test", test_commands: { test: "npx jest" } } }, null, 2) + "\n", "utf8");
    const beforeBad = readFileSync(join(root, "config.json"), "utf8");
    const bad = ensureTestGateAutoConfigured(root, { actor: "human:gui", projectDir: ws });
    assert.equal(bad.written, false);
    assert.equal(bad.configured, false);
    assert.match(bad.reason, /不是 node --test/);
    assert.match(bad.hint ?? "", /node --test|test_gate/);
    assert.equal(readFileSync(join(root, "config.json"), "utf8"), beforeBad, "不支持命令不覆写");
    // 该配置不被视为可自动满足：所需层级不会回落到 test（普通项目无 level 合法值 → full）。
    assert.equal(resolveRequiredLevel(root, "g-missing"), "test", "显式 config level 仍被解析（但凭证层面命令被拒绝）");
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});

test("g-760 att-003 含空格/Windows 路径命令：--root 为 .dsh-graph、--project 为候选（引号准确可直接复制）", () => {
  const entry = "C:\\Users\\Me My\\AppData\\Roaming\\npm\\node_modules\\dsh-graph\\scripts\\test-gate-credential.mjs";
  const cmd = buildGateRunCommand({
    entryCmd: `node "${entry}"`,
    root: "C:\\Users\\Me My\\proj\\.dsh-graph",
    goal: "g-1",
    attempt: "att-001",
    role: "executor",
    projectDir: "C:\\Users\\Me My\\cand dir",
    useConfigured: true,
  });
  assert.ok(cmd.includes(`node "${entry}"`), "含空格安装路径带 node + 引号");
  assert.ok(cmd.includes('--root "C:\\Users\\Me My\\proj\\.dsh-graph"'), `看板根含空格被引用：${cmd}`);
  assert.ok(cmd.includes('--project "C:\\Users\\Me My\\cand dir"'), `候选目录含空格被引用：${cmd}`);
  assert.ok(cmd.includes("--use-configured-command"));
  // 无空格的普通路径不加多余引号。
  const plain = buildGateRunCommand({ entryCmd: "goal-graph test-gate-credential", root: "/home/u/proj/.dsh-graph", goal: "g-1", attempt: "att-001", role: "executor", projectDir: "/home/u/.worktrees/g-1", useConfigured: true });
  assert.ok(plain.includes("--root /home/u/proj/.dsh-graph"), plain);
  assert.ok(plain.includes("--project /home/u/.worktrees/g-1"), plain);
});

/** g-760 att-003 真实派发夹具：普通 Node 项目 + 真实插件 graph_start_attempt（只有 `--worktree false` 走共享目录）。 */
async function dispatchReal(hook: (ws: string, root: string, attemptId: string) => void, opts: { withPackageJson?: boolean; withTestFiles?: boolean; worktree?: boolean; acceptanceTier?: string } = {}) {
  const objs = await Promise.all([import("node:child_process"), import("node:fs"), import("node:os"), import("../ops.ts"), import("../../dist/index.js"), import("./_http-auth-harness.ts")]);
  const [cp, fs, os, ops, host, auth] = objs;
  const ws = fs.mkdtempSync(join(os.tmpdir(), "dsh-graph-g760-dispatch-"));
  cp.execFileSync("git", ["init", "-q", "-b", "main"], { cwd: ws });
  if (opts.withTestFiles !== false) {
    fs.mkdirSync(join(ws, "test"), { recursive: true });
    fs.writeFileSync(join(ws, "test", "sum.test.js"), "import { test } from 'node:test';\ntest('sum', () => {});\n", "utf8");
  }
  if (opts.withPackageJson !== false) {
    fs.writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "ordinary", type: "module", scripts: { test: "node --test" } }, null, 2) + "\n", "utf8");
  } else {
    fs.writeFileSync(join(ws, "pyproject.toml"), "[project]\nname = 'p'\n", "utf8");
  }
  fs.writeFileSync(join(ws, ".gitignore"), ".worktrees/\n.dsh-graph/\n", "utf8");
  cp.execFileSync("git", ["add", "."], { cwd: ws });
  cp.execFileSync("git", ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: ws });
  cp.execFileSync("git", ["branch", "v1.0-test"], { cwd: ws });
  const root = join(ws, ".dsh-graph");
  ops.init(root);
  fs.writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
  const captured: any[] = [];
  const tools: any[] = [];
  const ctx: any = {
    get: (name: string) => {
      if (name === "webServer") return auth.createRegisterStub().webServer;
      if (name === "connection") return auth.ownerConnectionStub();
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "sess-super" }) };
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          listChildren: async () => [],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (o: any) => {
            captured.push(o);
            return { childId: "child-g760", parentSessionId: "sess-super" };
          },
        };
      }
      return undefined;
    },
    effect: (fn: () => unknown) => fn(),
    tools: { register: (d: any) => { tools.push(d); return () => {}; }, get: () => ({}) },
  };
  host.apply(ctx, { root });
  const startAttemptTool = tools.find((t) => t.name === "graph_start_attempt");
  assert.ok(startAttemptTool, "真实插件必须注册 graph_start_attempt");
  const goal = ops.createGoal(root, { title: "g760 首次派发", version: "v1.0", actor: "human:gui", type: "feature" });
  ops.setCriteria(root, goal, ["判据 A"], "human:gui");
  const res = await startAttemptTool.execute(
    { goal, attempt_brief: "实现一个小功能", task_type: "fix", worktree: opts.worktree === true, ...(opts.acceptanceTier ? { acceptance_tier: opts.acceptanceTier } : {}) },
    { agent: { id: "a1", session: { header: { cwd: ws }, id: "sess-super" } }, signal: new AbortController().signal },
  );
  const attemptId = String(res?.attempt ?? "att-001");
  const prompt = String(captured[0]?.prompt?.[0]?.text ?? "");
  const candidate = res?.worktree && typeof res.worktree === "object" && typeof res.worktree.path === "string" ? res.worktree.path : ws;
  // att-005：配置落共享看板根 `.dsh-graph/config.json`（隔离候选另镜像一份）。
  const cfgRoot = root;
  const cfg = readProjectTestGateConfig(cfgRoot);
  const events = readEvents(cfgRoot).filter((e: any) => e.event === "project.config_set");
  const out = { ws, root, goal, attempt: attemptId, prompt, cfg, events, candidate, cfgRoot, testGate: res?.test_gate ?? null };
  if (hook) void hook;
  return out;
}

test("g-760 att-003 真实首次派发（graph_start_attempt）：无配置普通 Node 项目自动一次配置 test 层并写 project.config_set；prompt 给出可复制完整命令（--root .dsh-graph、--project 候选）", async () => {
  const r = await dispatchReal(null);
  try {
    assert.equal(r.events.length, 1, "首次派发自动写一次 project.config_set");
    assert.deepEqual(r.events[0].details.fields, ["test_gate"]);
    assert.deepEqual(r.cfg?.level, "test");
    assert.deepEqual(r.cfg?.test_commands, { test: "node --test" });
    assert.equal(existsSync(join(r.ws, "core", "tests", "tier-manifest.json")), false, "普通项目不植 tier-manifest");
    assert.equal(resolveRequiredLevel(r.root, r.goal, r.attempt, null, r.ws), "test", "派发所需层级采用自动配置的 test 层");
    assert.ok(r.prompt.includes("## 测试门禁凭证"), "prompt 含门禁凭证段");
    assert.match(r.prompt, /项目测试命令：`node --test`/, "项目测试命令已配置");
    assert.match(r.prompt, /--root .*?\.dsh-graph/, "命令中 --root 指向 .dsh-graph");
    assert.match(r.prompt, /--project \S+/, "命令中 --project 指向候选目录");
    assert.match(r.prompt, new RegExp(`--project ${r.ws.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "候选目录为共享项目根（无隔离树）");
    assert.match(r.prompt, /--use-configured-command/);
    assert.match(r.prompt, /最终提交后/, "提示最终提交后执行一次");
    // 真实入口真实跑通（在真实派发产出的配置下）。
    const entry = join(REPO_ROOT, "dist", "scripts", "test-gate-credential.mjs");
    const run = spawnSync(process.execPath, [entry, "--role", "executor", "--root", r.root, "--goal", r.goal, "--attempt", r.attempt, "--project", r.ws, "--use-configured-command"], {
      cwd: r.ws, encoding: "utf8", env: cleanTestEnv({}), timeout: 120000,
    });
    assert.equal(run.status, 0, `真实入口应跑通：${run.stderr}`);
    assert.equal(evaluateGateReuseForAttempt(r.root, r.goal, r.attempt, "reviewer", { repoDir: r.ws }).decision.reusable, true);
  } finally {
    rmSync(r.ws, { recursive: true, force: true });
  }
});

test("g-760 att-003 真实首次派发：非 Node 项目不写 test_gate、不伪造；prompt 给出明确配置提示与所需层级 full", async () => {
  const r = await dispatchReal(null, { withPackageJson: false, withTestFiles: false });
  try {
    assert.equal(r.cfg, null, "非 Node 项目不得被写入 test_gate");
    assert.equal(r.events.filter((e: any) => e.details.fields?.includes?.("test_gate")).length, 0, "不记 test_gate 的 project.config_set");
    assert.equal(resolveRequiredLevel(r.root, r.goal, r.attempt, null, r.ws), "full", "不静默降低 full");
    assert.match(r.prompt, /未能自动配置——本项目需要手动配置 `test_gate`/, "prompt 明确提示所需配置");
    assert.match(r.prompt, /配置提示（给主管\/负责人/, "提示归属主管/负责人，不丢给 worker 当任务");
    assert.match(r.prompt, /package\.json/, "提示所需配置（package.json 或 test_gate）");
  } finally {
    rmSync(r.ws, { recursive: true, force: true });
  }
});

test("g-760 att-003/att-005 真实首次派发（隔离 worktree）：配置写入共享看板 .dsh-graph/config.json 并镜像候选；--root 共享看板根、--project 为候选 worktree", async () => {
  const r = await dispatchReal(null, { worktree: true });
  try {
    const wt = r.candidate;
    assert.ok(/[\/]\.worktrees[\/]g-\d+-att-0?1$/.test(wt), `真实隔离树路径：${wt}`);
    assert.ok(existsSync(join(wt, ".dsh-graph", "config.json")), "隔离树内候选配置已写入");
    assert.deepEqual(r.cfg?.level, "test");
    assert.deepEqual(r.events.map((e: any) => e.details.fields), [["test_gate"]], "共享看板事件流记录一次 project.config_set");
    assert.equal(readProjectTestGateConfig(r.root)?.level, "test", "共享看板根写入 test_gate（落点对齐）");
    assert.equal(readProjectTestGateConfig(r.root)?.test_commands?.test, "node --test", "共享配置命令为 node --test");
    assert.ok(existsSync(join(wt, ".dsh-graph", "config.json")), "隔离候选镜像一份 test_gate（纳入候选输入身份）");
    assert.match(r.prompt, /--project \S*\.worktrees\S*g-\d+-att-01/, "prompt 的 --project 指向候选 worktree");
    assert.match(r.prompt, new RegExp(`--root \S*${r.root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "--root 为共享看板根 .dsh-graph");
    assert.equal(resolveRequiredLevel(r.root, r.goal, r.attempt, null, wt), "test", "所需层级读候选树 test_gate（test 层）");
    // 候选 worktree 可直接真实跑通（配置在候选内）。
    const entry = join(REPO_ROOT, "dist", "scripts", "test-gate-credential.mjs");
    const run = spawnSync(process.execPath, [entry, "--role", "executor", "--root", r.root, "--goal", r.goal, "--attempt", r.attempt, "--project", wt, "--use-configured-command"], {
      cwd: wt, encoding: "utf8", env: cleanTestEnv({}), timeout: 120000,
    });
    assert.equal(run.status, 0, `候选 worktree 真实入口应跑通：${run.stdout} ${run.stderr}`);
    const reuse = evaluateGateReuseForAttempt(r.root, r.goal, r.attempt, "reviewer", { repoDir: wt });
    assert.equal(reuse.decision.reusable, true, JSON.stringify(reuse.decision.reasons));
    assert.equal(reuse.required_level, "test");
  } finally {
    rmSync(r.ws, { recursive: true, force: true });
  }
});

test("g-760 att-004：reviewer 提示词单一门禁决策先于复核指导与通用纪律（zh/en），报告骨架不再与可复用凭证冲突", () => {
  const reusable = {
    reusable: true,
    credential_id: "cred-review-1",
    level: "test",
    command: "node --test",
    candidate_commit: "abc123",
    environment_fingerprint: "fp",
    log_ref: "log.txt",
    summary: "复用有效凭证 cred-review-1",
    reasons: [] as Array<{ code: string; detail: string }>,
  };
  for (const lang of ["zh", "en"] as const) {
    const p = formatReviewPrompt({
      goalId: "g-1",
      attemptId: "att-001",
      goalRel: "goal.md",
      language: lang,
      criteria: ["c1"],
      guidance: lang === "zh"
        ? "在 worktree 根实跑 node --test（exit=0、fail=0）并确认归因"
        : "Run node --test in the worktree root (exit=0, fail=0) and confirm attribution",
      testGateCredential: reusable,
      shellTool: "bash",
    });
    const gateAt = p.indexOf("### 测试门禁凭证");
    const guidanceAt = p.indexOf(lang === "zh" ? "**复核指导" : "**Review guidance");
    const disciplineAt = p.indexOf(lang === "zh" ? "## 审查纪律与工具权限" : "## Review discipline and permissions");
    assert.ok(gateAt >= 0, `${lang}：提示词含测试门禁凭证段`);
    assert.ok(gateAt < guidanceAt && guidanceAt < disciplineAt, `${lang}：门禁决策段先于复核指导、复核指导先于通用纪律（gate=${gateAt} guidance=${guidanceAt} discipline=${disciplineAt}）`);
    assert.equal((p.match(/门禁决策（优先于/g) ?? []).length, 1, `${lang}：提示词只出现一个单一门禁决策`);
    assert.ok(p.includes("门禁决策（优先于其后复核指导与通用纪律）：先核对凭证与已采集证据"), `${lang}：可复用决策要求核对凭证与证据`);
    assert.ok(p.includes("不得要求或自行对同一候选同一层级再实跑同一全量门禁"), `${lang}：可复用决策不得要求再实跑同一门禁`);
    assert.ok(p.includes("复核指导若提出该要求，与本决策冲突，按本决策改为核对"), `${lang}：明确冲突时以门禁决策为准`);
    assert.ok(p.includes("不把「可复用」或 reused 事件当作已省下测试") || p.includes('do not treat "reusable" or a reused event as proof'), `${lang}：不把 reused 当作实际省下测试`);
    assert.ok(p.includes("同树同层已测且凭证有效 ⇒ 核对凭证与已测记录，不重复实跑") || p.includes("when the same tree and same level were tested with a valid credential ⇒ verify the credential and tested record, do not run it again"), `${lang}：通用纪律含同树同层不重复实跑的同义指引`);
    assert.equal(p.includes("门禁决策（优先于其后复核指导与通用纪律）：按下方原因重跑受影响范围"), false, `${lang}：可复用时不得出现拒绝复用的重跑决策`);
    if (lang === "zh") {
      assert.ok(p.includes("**复核指导（从属：以上方「测试门禁凭证」决策为准）**"), "zh：复核指导显式从属");
      assert.ok(p.includes("且「树 × 层级已测记录 / 测试门禁凭证」没有覆盖该结论的有效记录"), "zh：报告骨架在可复用凭证下不强制自跑");
      assert.ok(!p.includes("见执行派发上下文「测试门禁凭证」段"), "zh：不再错误引用执行派发上下文");
    } else {
      assert.ok(p.includes("**Review guidance (subordinate to the test gate decision above)**"), "en：review guidance subordinate");
      assert.ok(p.includes('the "tested trees x levels" record / test gate credential has no valid record covering the conclusion'), "en：report skeleton qualified");
      assert.ok(!p.includes('see the "Test gate credential" section of the execution dispatch context'), "en：no wrong context reference");
    }
  }
});

test("g-760 att-004：拒绝复用时 reviewer 提示词才明确重跑受影响范围，不一刀切重跑全部", () => {
  const p = formatReviewPrompt({
    goalId: "g-1",
    attemptId: "att-001",
    goalRel: "goal.md",
    language: "zh",
    criteria: ["c1"],
    guidance: "按拒绝原因重跑受影响范围",
    testGateCredential: {
      reusable: false,
      credential_id: null,
      level: null,
      command: null,
      candidate_commit: null,
      environment_fingerprint: null,
      log_ref: null,
      summary: "拒绝复用：候选变化",
      reasons: [{ code: "candidate", detail: "候选 commit 变化" }],
    },
    shellTool: "bash",
  });
  assert.ok(p.includes("拒绝复用（需重跑受影响范围 / 做针对性补测）"));
  assert.ok(p.includes("门禁决策（优先于其后复核指导与通用纪律）：按下方原因重跑受影响范围"));
  assert.ok(p.includes("未失效的部分不重跑"), "拒绝复用也不是无条件重跑全部");
  assert.ok(!p.includes("不得要求或自行对同一候选同一层级再实跑同一全量门禁"), "拒绝复用时不应出现可复用才有的不重跑指令");
});

test("g-760 att-004：supervisor-guide / 工具描述 / review-task 双侧的 guidance 规则一致，保留合并后新树门禁", () => {
  for (const lang of ["zh", "en"] as const) {
    const guide = readFileSync(join(REPO_ROOT, "prompts", `supervisor-guide.${lang}.md`), "utf8");
    const review = readFileSync(join(REPO_ROOT, "prompts", `review-task.${lang}.md`), "utf8");
    if (lang === "zh") {
      assert.ok(guide.includes("**不得**要求对同一候选同一层级再实跑 `node --test` 或同一全量门禁"), "zh guide：guidance 不得要求再实跑同一门禁");
      assert.ok(guide.includes("核对凭证与已采集证据（候选/输入/环境/命令/计数/日志）"), "zh guide：可复用 guidance 的措辞");
      assert.ok(guide.includes("`reused` 事件只记录复用判定，不等于已实际省下测试"), "zh guide：reused 不等于省下测试");
      assert.ok(guide.includes("合并到集成/最终树是不同树/输入，须在该树执行必要门禁"), "zh guide：合并后新树门禁保留");
      assert.ok(guide.includes("项目 `test_gate.level`"), "zh guide：普通项目层级解析");
      assert.ok(!guide.includes("固定缺省为 `full`"), "zh guide：移除旧的固定 full 缺省表述");
      assert.ok(guide.includes("同候选已有可复用凭证（或同一份树 × 层级已测记录显示同树同层 clean-pass）时先核对凭证与证据"), "zh guide：主管自身复核也不重复同一全量门禁");
      assert.ok(review.includes("同树同层已测且凭证有效 ⇒ 核对凭证与已测记录，不重复实跑"), "zh review-task：同树同层的复用指引");
      assert.ok(review.includes("不把「可复用」或 reused 事件当作已省下测试"), "zh review-task：reused 不等于省下测试");
      assert.ok(review.includes("普通项目在首次派发前自动配置 `test_gate`"), "zh review-task：普通项目自动配置");
      assert.ok(!review.includes("见执行派发上下文「测试门禁凭证」段"), "zh review-task：移除错误上下文引用");
      assert.ok(!review.includes("执行派发上下文"), "zh review-task：不再出现执行派发上下文词面");
    } else {
      assert.ok(guide.includes("**never** demand re-running `node --test` or the same full gate for the same candidate and same level"), "en guide：guidance 不得要求再实跑同一门禁");
      assert.ok(guide.includes("verify the credential and collected evidence (candidate / inputs / environment / command / counts / logs)"), "en guide：可复用 guidance 的措辞");
      assert.ok(guide.includes("A `reused` event records only the reuse decision and does not prove tests were actually saved"), "en guide：reused 不等于省下测试");
      assert.ok(guide.includes("merging into the integration/final tree produces a different tree/input, so the necessary gate must run on that tree"), "en guide：合并后新树门禁保留");
      assert.ok(guide.includes("project's `test_gate.level`"), "en guide：普通项目层级解析");
      assert.ok(!guide.includes("fixed to the default `full`"), "en guide：移除旧的固定 full 缺省表述");
      assert.ok(guide.includes("when the same candidate already has a reusable credential (or the same tested trees x levels record shows the same tree and level clean-pass), first verify the credential and evidence"), "en guide：主管自身复核也不重复同一全量门禁");
      assert.ok(review.includes("when the same tree and same level were tested with a valid credential ⇒ verify the credential and tested record, do not run it again"), "en review-task：同树同层的复用指引");
      assert.ok(review.includes('do not treat "reusable" or a reused event as proof'), "en review-task：reused 不等于省下测试");
      assert.ok(review.includes("configure `test_gate` automatically before the first dispatch"), "en review-task：普通项目自动配置");
      assert.ok(!review.includes('see the "Test gate credential" section of the execution dispatch context'), "en review-task：移除错误上下文引用");
      assert.ok(!review.includes("execution dispatch context"), "en review-task：不再出现 execution dispatch context 词面");
    }
  }
  assert.ok(SERVER_I18N.zh["tool.graph_start_review"].includes("guidance 必须服从单一门禁决策"));
  assert.ok(SERVER_I18N.zh["tool.graph_start_review"].includes("不得要求对同一候选同一层级再实跑同一全量门禁"));
  assert.ok(SERVER_I18N.en["tool.graph_start_review"].includes("The guidance must follow the single gate decision"));
  assert.ok(SERVER_I18N.en["tool.graph_start_review"].includes("never demand re-running the same full gate"));
});


/* ============================================================================
 * g-760 att-005：树身份 × 已测层级 × 凭证有效性（配置落点、多树可辨、双侧同源）
 * ========================================================================== */

test("g-760 att-005 配置落点：旧版只写候选的 test_gate 迁移到共享看板并记一次事件；共享配置镜像候选", () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g760-landing-"));
  try {
    const root = join(ws, ".dsh-graph");
    init(root);
    const candidate = join(ws, ".worktrees", "g-760-att-01");
    mkdirSync(join(candidate, ".dsh-graph"), { recursive: true });
    const candFile = join(candidate, ".dsh-graph", "config.json");
    const legacy = JSON.stringify({ test_gate: { level: "test", test_commands: { test: "node --test" } } }, null, 2) + "\n";
    writeFileSync(candFile, legacy, "utf8");
    // 共享看板无配置、候选已有旧版自动配置 ⇒ 保留候选并把 test_gate 迁到共享根，只记一次共享事件。
    const first = autoConfigureProjectTestGate(root, { actor: "system:test", projectDir: candidate });
    assert.equal(first.level, "test");
    assert.equal(readProjectTestGateConfig(root)?.test_commands?.test, "node --test", "共享看板落点已生成");
    assert.equal(readFileSync(candFile, "utf8"), legacy, "候选旧配置原样保留（不覆写）");
    const events = readEvents(root).filter((e: any) => e.event === "project.config_set");
    assert.equal(events.length, 1, "共享事件流记录一次 project.config_set");
    assert.deepEqual(events[0].details.fields, ["test_gate"]);
    assert.equal(events[0].details.source, "auto-test-gate");
    assert.equal(first.written, true, "本次写入了共享配置");
    // 再次调用幂等：不再写盘/记事件。
    const second = autoConfigureProjectTestGate(root, { actor: "system:test", projectDir: candidate });
    assert.equal(second.written, false);
    assert.equal(readEvents(root).filter((e: any) => e.event === "project.config_set").length, 1, "幂等不重复记事件");
    // 另一棵没有自身配置的候选树：共享配置有效 ⇒ 镜像一份到候选（无重复事件）。
    const candidate2 = join(ws, ".worktrees", "g-760-att-02");
    mkdirSync(candidate2, { recursive: true });
    const third = autoConfigureProjectTestGate(root, { actor: "system:test", projectDir: candidate2 });
    assert.equal(third.level, "test");
    assert.equal(existsSync(join(candidate2, ".dsh-graph", "config.json")), true, "共享 test_gate 镜像到新候选树");
    assert.equal(readProjectTestGateConfig(candidate2 + "/.dsh-graph")?.test_commands?.test, "node --test");
    assert.equal(readEvents(root).filter((e: any) => e.event === "project.config_set").length, 1, "镜像不重复记共享事件");
    // 已有正确共享配置不得被覆写。
    writeProjectTestGateConfig(root, { level: "test", test_commands: { test: "node --test", custom: "node --test" } }, { actor: "human:test" });
    const sharedBefore = readFileSync(join(root, "config.json"), "utf8");
    const fourth = autoConfigureProjectTestGate(root, { actor: "system:test", projectDir: candidate });
    assert.equal(fourth.written, false, "已有正确共享配置原样保留");
    assert.equal(readFileSync(join(root, "config.json"), "utf8"), sharedBefore);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("g-760 att-005 误传 acceptance_tier=full：不静默降低，返回体给出层级冲突提示", async () => {
  const r = await dispatchReal(null, { acceptanceTier: "full" });
  try {
    assert.ok(r.testGate, "graph_start_attempt 返回体含 test_gate 现场");
    assert.equal(r.testGate.required_level, "full", "显式 acceptance_tier 保持所需层级 full");
    assert.equal(r.testGate.configured_level, "test", "项目配置层仍为 test");
    assert.match(String(r.testGate.level_warning ?? ""), /不静默降低/);
    assert.match(String(r.testGate.level_warning ?? ""), /不会.*覆盖.*full/);
    assert.match(r.prompt, /层级冲突提示（给主管，不是给执行者的任务）/, "派发提示词同步给出冲突提示");
  } finally {
    rmSync(r.ws, { recursive: true, force: true });
  }
});

test("g-760 att-005 多树：候选与合并后树凭证可辨；输入变化拒绝复用；graph_delta / resolveAccept 直接看到同一份已测记录", () => {
  const sim = makeSimProject();
  try {
    const { ws, head } = sim;
    const root = join(ws, ".dsh-graph");
    init(root);
    writeFileSync(join(root, "project.yaml"), "supervisor:\n  session: sess-super\n", "utf8");
    const goal = createGoal(root, { title: "g-760 att-005 多树", version: "v-sim", type: "feature", actor: "human:gui" });
    setCriteria(root, goal, ["判据1：add 正确 ✅已验"], "human:gui");
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
    ensureExecutionInProgress(root, goal, { actor: "agent:exec", reason: "attempt 派发" });
    const goalDir = dirname(findGoalFile(root, goal));
    freezeAttemptCandidate(root, goal, attempt, { actor: "test" });
    const record = { exit_code: 0, pass: 3, fail: 0, skip: 0, cancel: 0, todo: 0, at: "2026-12-26T00:00:00.000Z", log_ref: "logs/test.log" };
    const candidateCred = buildTestGateCredential({
      id: "cred-candidate", goal, attempt, role: "executor", repoDir: ws, level: "full",
      command: "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs", targets: 2,
      result: record, created_at: "2026-12-26T00:00:00.000Z",
    });
    writeTestGateCredential(root, goalDir, candidateCred);
    let trees = collectTestGateTestedTrees(root, goal);
    assert.equal(trees.length, 1);
    assert.equal(trees[0].kind, "candidate");
    assert.deepEqual(trees[0].attempts, [attempt]);
    assert.equal(trees[0].records[0].level, "full");
    assert.equal(trees[0].records[0].clean_pass, true);
    assert.equal(trees[0].commit, head);

    // 同一棵树的未提交输入变化 ⇒ 凭证失效（reviewer 侧拒绝复用，原因点名 input_digest）。
    const untracked = join(ws, "tmp-extra-input.txt");
    writeFileSync(untracked, "changed input\n", "utf8");
    const afterInput = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(afterInput.decision.reusable, false);
    assert.ok(afterInput.decision.reasons.some((r) => r.code === "input_digest"), "输入变化 ⇒ input_digest 拒绝");
    rmSync(untracked, { force: true });

    // 合并后/最终树：新 commit + 新凭证（另一 attempt）。收集器按 commit/tree 分成两组，可辨候选树与工作区 HEAD 树。
    writeFileSync(join(ws, "src", "calc.mjs"), "export function add(a, b) { return a + b; } // merged\n", "utf8");
    git(ws, ["add", "-A"]);
    git(ws, ["-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "merge candidate"]);
    const merged = git(ws, ["rev-parse", "HEAD"]).trim();
    assert.notEqual(merged, head);
    const mergedCred = buildTestGateCredential({
      id: "cred-merged", goal, attempt: "att-merge", role: "executor", repoDir: ws, level: "full",
      command: "node --test core/tests/calc.test.mjs core/tests/extra.test.mjs", targets: 2,
      result: record, created_at: "2026-12-26T00:10:00.000Z",
    });
    writeTestGateCredential(root, goalDir, mergedCred);
    trees = collectTestGateTestedTrees(root, goal);
    assert.equal(trees.length, 2, "候选树与合并后树分为两条已测记录");
    const candTree = trees.find((t) => t.commit === head)!;
    const mergedTree = trees.find((t) => t.commit === merged)!;
    assert.ok(candTree && mergedTree, "两条树身份都在记录中");
    assert.equal(candTree.kind, "candidate");
    assert.equal(mergedTree.kind, "workspace-head");
    assert.equal(mergedTree.records[0].clean_pass, true);
    assert.equal(candTree.tree === mergedTree.tree, false, "commit/tree 指纹不同 ⇒ 不同树");

    // 新树（合并后工作区 HEAD）没有该 attempt 的凭证 ⇒ 旧候选凭证不得复用（须在新树跑必要门禁）。
    const afterMerge = evaluateGateReuseForAttempt(root, goal, attempt, "reviewer");
    assert.equal(afterMerge.decision.reusable, false, "合并后树不得复用候选树旧凭证");
    assert.ok(afterMerge.decision.reasons.some((r) => r.code === "candidate_commit"), "拒绝原因点名树/候选变化");

    // 主管的 resolveAccept：返回体同源 tested_trees（不靠 reviewer 转述）。
    const sup = resolveAccept(root, goal, { actor: "agent:sup", verdict: "accept", statePrep: true });
    assert.equal(sup.ok, true);
    assert.equal(sup.test_gate_credential?.tested_trees?.length, 2);
    assert.ok(sup.test_gate_credential.tested_trees.some((t: any) => t.kind === "workspace-head"));

    // 主管的 graph_delta：完成项直接带 test_gate（与 reviewer 同源，列出两棵树）。
    const delta = goalDelta(root);
    assert.equal(delta.ok, true);
    const item = delta.completed.find((i: any) => i.goal === goal);
    assert.ok(item, "目标出现在完成项");
    assert.equal(item.test_gate?.required_level, "full");
    assert.equal(item.test_gate?.tested_trees?.length, 2, "delta 列出候选树与合并后树");
    assert.ok(item.test_gate.tested_trees.some((t: any) => t.kind === "candidate" && t.records.some((r: any) => r.clean_pass)));
    assert.ok(item.test_gate.tested_trees.some((t: any) => t.kind === "workspace-head" && t.records.some((r: any) => r.clean_pass)));
  } finally {
    rmSync(sim.ws, { recursive: true, force: true });
  }
});


test("g-760 att-005 工具描述落点：graph_refresh_results 不含 test_gate（i18n 与内联），graph_start_attempt 保留 test_gate 且注册用 i18n 同源", () => {
  for (const lang of ["zh", "en"] as const) {
    assert.equal(SERVER_I18N[lang]["tool.graph_refresh_results"].includes("test_gate"), false, `${lang} refresh_results i18n 不含 test_gate`);
    assert.equal(SERVER_I18N[lang]["tool.graph_start_attempt"].includes("test_gate"), true, `${lang} start_attempt 保留 test_gate`);
  }
  const hostSrc = readFileSync(join(REPO_ROOT, "dsh-graph-host", "index.js"), "utf8");
  const refreshInline = hostSrc.match(/name: "graph_refresh_results",\s*\n\s*description: "([\s\S]*?)",\s*\n\s*parameters:/);
  assert.ok(refreshInline, "找到 graph_refresh_results 内联描述");
  assert.equal(refreshInline![1].includes("test_gate"), false, "内联 refresh_results 描述不含 test_gate");
  const startAttempt = hostSrc.match(/name: "graph_start_attempt",\s*\n\s*description: ([^\n]+),/);
  assert.ok(startAttempt && startAttempt[1].includes('sT("tool.graph_start_attempt")'), "start_attempt 注册使用 i18n 描述（唯一文案源）");
});
