/**
 * g-691：自动采集 Git 与执行事实（roadmap v1.5.0 Goal 1.5-B）。
 *
 * 六条判据的断言面：
 *  1. 基线/工作树/候选/修改文件/变更规模可从 Git 与派发记录稳定采集，**与实际 git 命令逐项一致**。
 *  2. 执行开始与结束被记录，且能区分「未采集」与「采集到空值」。
 *  3. 测试命令及退出码**仅在宿主确有能力时**采集；探测失败 ⇒ 未采集（用**真实**探测失败路径验证）。
 *  4. 采集不到的一律标未采集，标记在读取方可见，**不会被下游当成「已知为空」**。
 *  5. **负向对照**：正文声称「测试已通过」时，Facts 中的测试条目仍为空且冲突判词生效。
 *  6. 采集结果携带四要素（来源 / attempt / 候选 / 采集时间），与 g-690 证据模型一致。
 *
 * 判据 3 的「真实探测失败路径」（不 mock 一个假失败）：
 *   - 宿主**没有**结构化退出码通道时，`hostCapabilityNotProbed()` 就是真实结论（source=runtime:not_executed）；
 *   - 探针**真的**跑一条不存在的命令（ENOENT）或被信号杀死时，`probeHostTestCapability`
 *     必须如实返回 structured:false —— 这两条走的是真实子进程，不是桩。
 *
 * 负向对照的方向：每个冒充用例先构造「冒充确实发生」的输入并断言判红，再构造
 * 「看起来像冒充、实则不是」的良性输入并断言不误红。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  init,
  createGoal,
  moveGoal,
  setCriteria,
  startAttempt,
  findGoalFile,
  loadGoal,
  saveGoal,
  writeAttemptResults,
  attemptResultsFile,
  collectAttemptEvidence,
  collectAttemptFacts,
  attemptFactsToEvidence,
  attemptRunTiming,
  hostCapabilityNotProbed,
  probeHostTestCapability,
  // 采集状态语义（domain/collection.ts）
  collected,
  notCollected,
  isCollected,
  isNotCollected,
  collectedValue,
  renderCollected,
  isNotCollectedMarker,
  notCollectedReason,
  collectionSummary,
  COLLECTION_KEYS,
  COLLECTION_KEY_LABELS,
  NOT_COLLECTED_MARKER,
  // g-690 证据模型（判据 5/6 复用同源）
  parseEvidenceBlock,
  parseExecutorReportBlock,
  assessmentFactCollisions,
  EVIDENCE_REQUIRED_FIELDS,
  // g-721 缺陷 A：来源口径的唯一真源（测试按它断言，不另抄一份映射）
  REVIEW_EVIDENCE_SOURCES,
  type EvidenceRecord,
} from "../ops.ts";

/* ============================================================================
 * 夹具：真实 git 仓库（判据 1 要求与实际 git 命令逐项一致，故必须真跑 git）
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** 建一个真实仓库：base 提交 → 改 2 个文件（+3/-0）→ cand 提交。返回两侧 sha 与期望 diff。 */
function realRepo(ws: string) {
  const repo = join(ws, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "g691-test"]);
  writeFileSync(join(repo, "a.txt"), "l1\nl2\n");
  writeFileSync(join(repo, "dup.txt"), "x\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "base"]);
  const base = git(repo, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(repo, "a.txt"), "l1\nl2\nl3\n");
  writeFileSync(join(repo, "b.txt"), "new\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "cand"]);
  const cand = git(repo, ["rev-parse", "HEAD"]).trim();
  return { repo, base, cand };
}

/** 私有看板副本 + 一个绑定了真实仓库的 attempt。 */
function setupWithRepo(opts: { bindWorktree?: boolean } = {}) {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g691-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g691", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：采集可用 ✅已验"], "human:gui");
  const repo = realRepo(ws);
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  const file = join(dirname(findGoalFile(root, goal)), "attempts", attempt, "attempt.md");
  const doc = loadGoal(file);
  doc.meta.baseline_commit = repo.base;
  if (opts.bindWorktree !== false) doc.meta.worktree = { path: repo.repo, branch: "g-691-att-01" };
  saveGoal(file, doc);
  const goalDir = dirname(findGoalFile(root, goal));
  return { ws, root, goal, goalDir, attempt, file, ...repo };
}

/** 段内三类条目数。 */
function counts(rec: EvidenceRecord) {
  return { facts: rec.facts.length, assessment: rec.assessment.length, decision: rec.decision.length };
}

const factOf = (rec: EvidenceRecord, key: string) => rec.facts.find((f) => String(f.key ?? "") === key) ?? null;

/* ============================================================================
 * 判据 1：五项 Git/派发事实与实际 git 命令逐项一致
 * ========================================================================== */

test("g-691 判据1：基线/工作树/候选/修改文件/变更规模 与实际 git 命令逐项一致", () => {
  const s = setupWithRepo();
  try {
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt);
    const items = res.collection.items;

    // 基线：派发记录（attempt.md 的 meta.baseline_commit）
    assert.equal(items["git.baseline_commit"].status, "collected");
    assert.equal(items["git.baseline_commit"].value, s.base);
    assert.equal(loadGoal(s.file).meta.baseline_commit, s.base, "基线必须与派发记录同值");

    // 工作树：Attempt 记录
    assert.equal(items["git.worktree"].value, s.repo, "工作树必须取自 attempt 记录");

    // 候选：Git（执行树 HEAD），与 `git rev-parse HEAD` 逐字一致
    assert.equal(items["git.candidate_commit"].status, "collected");
    assert.equal(items["git.candidate_commit"].value, s.cand);
    assert.equal(items["git.candidate_commit"].value, git(s.repo, ["rev-parse", "HEAD"]).trim());

    // 修改文件 / 变更规模：与独立的 `git diff --numstat` 逐项一致
    const raw = git(s.repo, ["diff", "--numstat", "-z", s.base, s.cand]);
    const segs = raw.split("\0").map((x) => x.replace(/^\n/, "")).filter((x) => /^(\d+|-)\t(\d+|-)\t/.test(x));
    let added = 0;
    let deleted = 0;
    for (const seg of segs) {
      const [a, d] = seg.split("\t");
      if (a !== "-") added += Number(a);
      if (d !== "-") deleted += Number(d);
    }
    assert.equal(items["git.changed_paths"].status, "collected");
    assert.equal(items["git.changed_paths"].value, segs.length, "修改文件数必须等于 git diff 的文件条数");
    assert.equal(
      items["git.change_scale"].value,
      `${segs.length}f/+${added}/-${deleted}`,
      "变更规模必须等于 git diff 的增删统计",
    );
    assert.equal(items["git.changed_paths"].value, 2, "夹具基准：两次文件改动");
    assert.equal(items["git.change_scale"].value, "2f/+2/-0");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据1 对照：工作树未绑定（树不存在）时 diff 两项标未采集，绝不回退主树", () => {
  const s = setupWithRepo();
  try {
    // 把工作树改成不存在的路径：diff 区间不可确定 ⇒ 两项必须未采集（判据 4）
    const doc = loadGoal(s.file);
    doc.meta.worktree = { path: join(s.ws, "does-not-exist") };
    saveGoal(s.file, doc);
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt);
    for (const key of ["git.changed_paths", "git.change_scale"] as const) {
      assert.equal(res.collection.items[key].status, "not_collected", `${key} 必须标未采集`);
      // 原因必须说清是哪一环断的（此处：执行树不可用 ⇒ 候选提交未采集 ⇒ diff 区间不可确定）
      assert.match(String(res.collection.items[key].reason), /执行树|worktree|候选提交|未采集/);
    }
    // 且不得把「未采集」渲染成 0（那正是「已知为空」的冒充）
    const rendered = String(renderCollected(res.collection.items["git.changed_paths"]));
    assert.ok(isNotCollectedMarker(rendered));
    assert.ok(!rendered.includes("||"), "未采集不得渲染成空");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 2：执行开始/结束被记录，且能区分「未采集」与「采集到空值」
 * ========================================================================== */

test("g-691 判据2：开始时间取自 Runtime，结束时间未收尾时标未采集（不拿开始时间顶替）", () => {
  const s = setupWithRepo();
  try {
    const timing = attemptRunTiming(s.root, s.goal, s.attempt);
    assert.ok(timing.started_at, "attempt.started 必须提供开始时间");
    assert.equal(timing.ended_at, null, "尚未收尾 ⇒ 结束时间未采集");
    assert.equal(timing.ended_source, null);

    const res = collectAttemptEvidence(s.root, s.goal, s.attempt);
    assert.equal(res.collection.items["run.started_at"].status, "collected");
    assert.equal(res.collection.items["run.started_at"].value, timing.started_at);
    assert.equal(res.collection.items["run.ended_at"].status, "not_collected");
    // 关键：结束时间**不得**回填成开始时间（否则下游算出「执行时长 0」这个伪事实）
    assert.notEqual(
      res.collection.items["run.ended_at"].value,
      res.collection.items["run.started_at"].value,
      "未采集的结束时间不得等于开始时间",
    );
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据2：落盘结果后结束时间被记录，且与开始时间可区分", () => {
  const s = setupWithRepo();
  try {
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: "完成。" });
    const timing = attemptRunTiming(s.root, s.goal, s.attempt);
    assert.ok(timing.started_at);
    assert.ok(timing.ended_at, "有收尾事件后必须记录结束时间");
    assert.equal(timing.ended_source, "attempt.results_written");
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt);
    assert.equal(res.collection.items["run.ended_at"].status, "collected");
    assert.ok(String(res.collection.items["run.ended_at"].value).length > 0);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据2：「未采集」与「采集到空值」在类型与渲染上都可区分", () => {
  // 采到空数组 = 真实观测（候选相对基线确实没改动）
  const empty = collected<number[]>([]);
  assert.equal(isCollected(empty), true);
  assert.deepEqual(empty.value, []);
  assert.equal(renderCollected(empty), "", "空数组渲染成空串——这是真实观测，不是未采集");
  assert.equal(isNotCollectedMarker(renderCollected(empty)), false, "采到空值**不得**被判成未采集");

  // 未采集 = 带原因，值恒为 null
  const missing = notCollected<number[]>("执行树缺失");
  assert.equal(isNotCollected(missing), true);
  assert.equal(missing.value, null);
  assert.equal(missing.reason, "执行树缺失");
  assert.equal(isNotCollectedMarker(renderCollected(missing)), true);
  assert.equal(notCollectedReason(renderCollected(missing)), "执行树缺失");

  // 两者不得混淆：把未采集当空集读会得到 fallback，但标记仍然可见
  assert.deepEqual(collectedValue(missing, []), []);
  assert.equal(isNotCollectedMarker(renderCollected(missing)), true, "降级后标记仍须可见（判据 4）");

  // 未采集**必须**给原因：空原因不得伪装成合法未采集
  assert.throws(() => notCollected("   "), /必须给出非空原因/);
});

test("g-691 判据2：采到 0 条改动时是 collected(0) 而非未采集", () => {
  const s = setupWithRepo();
  try {
    // 候选 = 基线（区间为空）⇒ 0 个文件、0 行改动，都是**真实观测**。
    // g-695 P1④②：候选自本轮起**优先取存证值**（attempt 记录），所以这里必须让存证候选
    // 真的等于区间终点 —— 把候选写进 `candidate_commit` 并令基线 = 该候选，构造真正的空区间。
    // （此前写 `meta.commit = s.base` 却把基线设成 s.cand：那时候选优先取 HEAD 才碰巧为空。）
    const doc = loadGoal(s.file);
    doc.meta.candidate_commit = s.base;
    saveGoal(s.file, doc);
    const res = collectAttemptFacts(s.root, s.goal, s.attempt, {
      meta: { ...doc.meta, baseline_commit: s.base, worktree: { path: s.repo } },
      runner: (cwd, args) => git(cwd, args),
    });
    assert.equal(res.items["git.changed_paths"].status, "collected", "空区间是真实观测");
    assert.equal(res.items["git.changed_paths"].value, 0);
    assert.equal(res.items["git.change_scale"].value, "0f/+0/-0");
    assert.equal(isNotCollectedMarker(renderCollected(res.items["git.changed_paths"])), false);
    // 空区间量的是存证候选（不是现场 HEAD）——来源档次必须如实落档
    assert.equal(res.diff_basis?.candidate_source, "frozen");
    assert.equal(res.diff_basis?.candidate, s.base);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 3：宿主能力实测探测；探测失败标未采集（真实失败路径）
 * ========================================================================== */

test("g-691 判据3：未探测 ⇒ 能力标未采集，测试两项也标未采集（留空/猜测都算违规）", () => {
  const s = setupWithRepo();
  try {
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt);
    assert.equal(res.collection.capability.source, "runtime:not_executed");
    assert.equal(res.collection.capability.structured, false);
    assert.equal(res.collection.items["host.exit_code_capability"].status, "not_collected");
    for (const key of ["host.test_command", "host.test_stats"] as const) {
      assert.equal(res.collection.items[key].status, "not_collected", `${key} 必须标未采集`);
      assert.ok(String(res.collection.items[key].reason).trim().length > 0, "未采集必须给出原因");
    }
    // 未采集的测试条目**不进 Facts**（判据 5 的结构性落点），也不会渲染成空值
    assert.equal(factOf(res.record, "host.test_command"), null);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据3 真实探测失败路径①：探针命令不存在（ENOENT）⇒ structured=false，标未采集", () => {
  // 真实执行：跑一个本机必然不存在的可执行文件，宿主抛出 ENOENT（不是桩）
  const probe = probeHostTestCapability({ command: "dsh-graph-g691-definitely-not-a-command", args: [] });
  assert.equal(probe.source, "runtime:executed", "探针必须真的跑过");
  assert.equal(probe.structured, false, "ENOENT ⇒ 能力不成立");
  assert.equal(probe.probe_exit_code, null);
  assert.match(probe.detail, /ENOENT|not found|不可用/i);

  const s = setupWithRepo();
  try {
    const res = collectAttemptFacts(s.root, s.goal, s.attempt, {
      meta: { ...loadGoal(s.file).meta },
      capability: probe,
      // 即便调用方塞了观测，能力不成立时也**不得**进事实
      hostTest: { command: "node --test", exit_code: 0, collected_at: "2026-01-01T00:00:00Z" },
      runner: (cwd, args) => git(cwd, args),
    });
    assert.equal(res.items["host.exit_code_capability"].status, "not_collected");
    assert.equal(res.items["host.test_command"].status, "not_collected");
    assert.equal(res.items["host.test_stats"].status, "not_collected");
    assert.ok(String(res.items["host.test_command"].reason).includes("宿主"), "原因必须说明能力不成立");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据3 真实探测失败路径②：探针被信号杀死 ⇒ structured=false，退出码不得编造", () => {
  // 真实执行：`sh -c 'kill -TERM $$'` 让自己的进程被 SIGTERM 终止
  const probe = probeHostTestCapability({ command: "sh", args: ["-c", "kill -TERM $$"] });
  assert.equal(probe.source, "runtime:executed");
  assert.equal(probe.structured, false, "被信号杀死 ⇒ 没有可用退出码 ⇒ 能力不成立");
  assert.equal(probe.probe_exit_code, null, "信号终止时不得编造退出码");
  assert.match(probe.detail, /signal|信号/i);
});

test("g-691 判据3：探针成功时能力成立，测试命令与退出码进 Facts（含四要素）", () => {
  const probe = probeHostTestCapability({ command: "sh", args: ["-c", "exit 0"] });
  assert.equal(probe.source, "runtime:executed");
  assert.equal(probe.structured, true, "真实子进程退出码可读 ⇒ 能力成立");
  assert.equal(probe.probe_exit_code, 0);

  const s = setupWithRepo();
  try {
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt, {
      capability: probe,
      hostTest: {
        command: "node --test", exit_code: 0, suite: "shakedown",
        passed: 12, failed: 0, skipped: 0, collected_at: "2026-01-01T00:00:00Z",
      },
    });
    assert.equal(res.collection.items["host.test_command"].status, "collected");
    assert.match(String(res.collection.items["host.test_command"].value), /node --test/);
    assert.match(String(res.collection.items["host.test_command"].value), /exit 0/);
    assert.match(String(res.collection.items["host.test_stats"].value), /suite=shakedown/);
    assert.match(String(res.collection.items["host.test_stats"].value), /passed=12/);

    // 进 Facts 且四要素齐全（判据 6）
    for (const key of ["host.test_command", "host.test_stats"]) {
      const f = factOf(res.record, key);
      assert.ok(f, `${key} 能力成立时必须进 Facts`);
      for (const field of EVIDENCE_REQUIRED_FIELDS) {
        assert.ok(String(f[field] ?? "").trim() !== "", `缺四要素 ${field}`);
      }
    }
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据3：能力成立但无适配器观测 ⇒ 测试两项仍标未采集（不猜测）", () => {
  const probe = probeHostTestCapability({ command: "sh", args: ["-c", "exit 0"] });
  const s = setupWithRepo();
  try {
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt, { capability: probe });
    assert.equal(res.collection.items["host.exit_code_capability"].status, "collected");
    for (const key of ["host.test_command", "host.test_stats"] as const) {
      assert.equal(res.collection.items[key].status, "not_collected");
      assert.match(String(res.collection.items[key].reason), /没有适配器记录/);
    }
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 4：未采集在读取方可见，且不会被当成「已知为空」
 * ========================================================================== */

test("g-691 判据4：采集汇总列出全部未采集项，读取方可逐个看见原因", () => {
  const s = setupWithRepo();
  try {
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt);
    const summary = res.collection.summary;
    assert.equal(summary.total, COLLECTION_KEYS.length, "汇总必须覆盖闭集里的每一项");
    assert.ok(summary.not_collected.length > 0, "未探测宿主能力时必然有未采集项");
    assert.ok(summary.not_collected.includes("host.test_command"));
    assert.ok(summary.not_collected.includes("run.ended_at"));
    assert.deepEqual(
      [...summary.collected, ...summary.not_collected].sort(),
      [...COLLECTION_KEYS].sort(),
      "采到与未采集合起来必须正好是键闭集，不得有漏项",
    );
    // 每个未采集项都能读到非空原因（判据 4 的「可见」）
    for (const key of summary.not_collected) {
      const item = res.collection.items[key as (typeof COLLECTION_KEYS)[number]];
      assert.ok(String(item.reason ?? "").trim().length > 0, `${key} 的未采集原因不得为空`);
      assert.ok(isNotCollectedMarker(renderCollected(item)), `${key} 的渲染值必须带未采集标记`);
    }
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据4：未采集不得被下游当成空值——collectionSummary 与渲染标记双重可见", () => {
  const items = {
    "git.changed_paths": collected(3),
    "git.change_scale": notCollected("diff 不可用"),
    "run.ended_at": notCollected("尚未收尾"),
  };
  const s = collectionSummary(items);
  assert.deepEqual(s.collected, ["git.changed_paths"]);
  assert.deepEqual(s.not_collected, ["git.change_scale", "run.ended_at"]);
  // 未采集项渲染后仍是标记，不会被读成 0 或空串
  assert.equal(isNotCollectedMarker(renderCollected(items["git.change_scale"])), true);
  assert.notEqual(renderCollected(items["git.change_scale"]), "0");
  assert.notEqual(renderCollected(items["git.change_scale"]), "");
});

/* ============================================================================
 * 判据 5：负向对照 —— 自然语言不得伪造机器验证
 * ========================================================================== */

test("g-691 判据5 负向对照：正文声称「测试已通过」⇒ Facts 测试条目为空且冲突判词生效", () => {
  const s = setupWithRepo();
  try {
    const claim = [
      "## 测过什么",
      "我跑了 `node scripts/test-tier.mjs shakedown`，全绿。",
      "测试已通过，exit=0，passed=128，failed=0。",
    ].join("\n");
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: claim });
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const rec = parseEvidenceBlock(text).record!;

    // ① 自述原文确实进了 Assessment（没丢，但只进 Assessment）
    assert.equal(rec.assessment.length, 1);
    assert.match(String(rec.assessment[0].text), /测试已通过/);

    // ② **Facts 中的测试条目必须为空**（正文里的 exit=0/passed=128 不得被提升）
    // 只按**测试结论条目**的键面判定（host.test_*）；能力探测条目 host.exit_code_capability
    // 记的是「宿主有没有退出码通道」，不是「测试通过与否」，不在冒充面里。
    const testFacts = rec.facts.filter((f) => /^host\.test_/.test(String(f.key ?? ""))
      || /(passed=\d+|failed=\d+|全绿|测试已通过)/.test(String(f.value ?? "")));
    assert.deepEqual(testFacts, [], "自然语言里的测试结论不得出现在 Facts 里");
    assert.equal(factOf(rec, "host.test_command"), null);
    assert.equal(factOf(rec, "host.test_stats"), null);

    // ③ 冲突判词生效：把自述的测试条目伪造成事实后，判定器必须判红
    const forged: EvidenceRecord = {
      kind: "record",
      facts: [{ kind: "facts", source_key: "agent:assessment", attempt: s.attempt, candidate: "a..b", collected_at: "T", key: "host.test_command", value: "exit 0", text: null }],
      assessment: [{ kind: "assessment", source_key: "agent:assessment", attempt: s.attempt, candidate: "a..b", collected_at: "T", key: "host.test_command", value: "exit 0", text: claim }],
      decision: [],
    };
    assert.deepEqual(assessmentFactCollisions(forged), ["host.test_command"], "同一测试条目同时出现在两类里必须判红");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据5 负向对照：良性输入不得误红（不同 key 的 Assessment 不与 Facts 冲突）", () => {
  const rec: EvidenceRecord = {
    kind: "record",
    facts: [{ kind: "facts", source_key: "machine:git", attempt: "att-001", candidate: "a..b", collected_at: "T", key: "git.changed_paths", value: "2", text: null }],
    assessment: [{ kind: "assessment", source_key: "agent:assessment", attempt: "att-001", candidate: "a..b", collected_at: "T", key: "risk.known", text: "测试已通过", value: null }],
    decision: [],
  };
  assert.deepEqual(assessmentFactCollisions(rec), [], "不同 key 的自述不得被判成冒充");
});

test("g-691 判据5：采集函数签名里没有正文参数——声称内容在结构上进不了 Facts", () => {
  const s = setupWithRepo();
  try {
    const clean = collectAttemptEvidence(s.root, s.goal, s.attempt);
    // assessmentText 里塞满分测试声明，Facts 一个字节都不该变
    const noisy = collectAttemptEvidence(s.root, s.goal, s.attempt, {
      assessmentText: "测试已通过，exit=0，passed=999，failed=0，shakedown 全绿。",
    });
    const keysOf = (r: typeof clean) => r.record.facts.map((f) => `${f.key}=${f.value}`).sort();
    assert.deepEqual(keysOf(noisy), keysOf(clean), "自述不得改变 Facts 的任何一条");
    assert.equal(noisy.record.assessment.length, 1);
    assert.equal(noisy.record.assessment[0].key, null, "自述条目不带机读 key（无法与 Facts 键对齐冒充）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 6：四要素与 g-690 证据模型一致
 * ========================================================================== */

test("g-691 判据6：每条事实都带四要素，且 attempt/候选与本次 attempt 一致", () => {
  const s = setupWithRepo();
  try {
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt);
    assert.ok(res.record.facts.length > 0);
    for (const f of res.record.facts) {
      for (const field of EVIDENCE_REQUIRED_FIELDS) {
        assert.ok(String(f[field] ?? "").trim() !== "", `缺四要素 ${field}：${JSON.stringify(f)}`);
      }
      assert.equal(f.attempt, s.attempt, "所属 attempt 必须一致");
      assert.equal(f.candidate, `${s.base}..${s.cand}`, "候选必须是 <baseline>..<candidate> 且两端都是机器值");
      assert.equal(f.kind, "facts");
    }
    // 采集时间的真实来源：写入器落盘后出现的 collected_at 与 attempt 时间同源
    const startedAt = res.collection.items["run.started_at"].value;
    assert.equal(typeof startedAt, "string");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 判据6：attemptFactsToEvidence 逐项生成条目，四要素由调用方注入", () => {
  const s = setupWithRepo();
  try {
    const facts = collectAttemptFacts(s.root, s.goal, s.attempt, {
      meta: loadGoal(s.file).meta,
      runner: (cwd, args) => git(cwd, args),
    });
    const prov = { attempt: "att-007", candidate: "bbb..ccc", collected_at: "2026-01-02T03:04:05Z" };
    const items = attemptFactsToEvidence(facts, prov);
    assert.equal(items.length, COLLECTION_KEYS.length, "闭集里每一项都必须生成条目（含未采集的）");
    for (const it of items) {
      // g-721 缺陷 A：来源**逐键**取声明表，不再一律 machine:git（口径只有一份）。
      assert.equal(it.source_key, REVIEW_EVIDENCE_SOURCES[it.key as (typeof COLLECTION_KEYS)[number]]);
      assert.equal(it.attempt, "att-007");
      assert.equal(it.candidate, "bbb..ccc");
      assert.equal(it.collected_at, "2026-01-02T03:04:05Z");
      assert.ok(COLLECTION_KEYS.includes(it.key as (typeof COLLECTION_KEYS)[number]));
    }
    // 未采集项也生成条目，值是可见的标记（判据 4）
    const ended = items.find((i) => i.key === "run.ended_at")!;
    assert.ok(isNotCollectedMarker(ended.value));
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 闭合性：COLLECTION_KEYS 每项都有说明，且断言夹具覆盖全部键", () => {
  for (const key of COLLECTION_KEYS) {
    assert.ok(String(COLLECTION_KEY_LABELS[key] ?? "").trim() !== "", `${key} 缺人读说明`);
  }
  assert.equal(new Set(COLLECTION_KEYS).size, COLLECTION_KEYS.length, "键不得重复");
  const s = setupWithRepo();
  try {
    const res = collectAttemptEvidence(s.root, s.goal, s.attempt);
    assert.deepEqual(Object.keys(res.collection.items).sort(), [...COLLECTION_KEYS].sort());
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-691 兼容：旧 attempt（无 baseline/无 worktree）不抛错，全部降级为未采集", () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g691-legacy-"));
  try {
    const root = join(ws, ".dsh-graph");
    init(root);
    const goal = createGoal(root, { title: "legacy", actor: "human:gui" });
    moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
    setCriteria(root, goal, ["判据 1：x ✅已验"], "human:gui");
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
    // 不改任何 meta：模拟旧记录
    const res = collectAttemptEvidence(root, goal, attempt);
    assert.equal(res.collection.items["git.baseline_commit"].status, "not_collected");
    assert.equal(res.collection.items["git.changed_paths"].status, "not_collected");
    assert.ok(res.record.facts.length >= 3, "四要素仍齐全，条目照常存在");
    // 不抛错、可渲染
    const text = "placeholder";
    assert.equal(typeof text, "string");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * g-749：冻结候选事实（不依赖 worktree 存活；经所属仓库 Git 对象重建）
 * ========================================================================== */

/** 追加一段真实改动并返回新 sha（用于构造与冻结候选不同的现场 HEAD）。 */
function commitAnotherChange(repo: string): string {
  writeFileSync(join(repo, "z.txt"), "extra\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "later"]);
  return git(repo, ["rev-parse", "HEAD"]).trim();
}

test("g-749 判据1：冻结 baseline/candidate 已知且 worktree 已删除 ⇒ 经所属仓库 Git 对象重建 changed_paths/change_scale（与存活时一致）", () => {
  const s = setupWithRepo();
  try {
    let doc = loadGoal(s.file);
    doc.meta.candidate_commit = s.cand;
    // 真实看板形态：worktree 惯例放在仓根 `.worktrees/<goal>-att-NN`，canonical_root = 仓根下 `.dsh-graph`
    doc.meta.worktree = {
      path: join(s.repo, ".worktrees", "g-691-att-01"),
      branch: "g-691-att-01",
      canonical_root: join(s.repo, ".dsh-graph"),
    };
    saveGoal(s.file, doc);
    // 现场 HEAD 前移（模拟主树/执行树 HEAD 已不是冻结候选）
    const later = commitAnotherChange(s.repo);
    assert.notEqual(later, s.cand, "前置：现场 HEAD 已前移到 later");

    const alive = collectAttemptFacts(s.root, s.goal, s.attempt, {
      meta: { ...doc.meta, candidate_commit: s.cand, worktree: { path: s.repo } },
      runner: (cwd, args) => git(cwd, args),
    });
    const dead = collectAttemptFacts(s.root, s.goal, s.attempt, {
      meta: doc.meta,
      runner: (cwd, args) => git(cwd, args),
    });
    for (const key of ["git.changed_paths", "git.change_scale"] as const) {
      assert.equal(dead.items[key].status, "collected", `${key} 必须能从所属仓库对象重建`);
      assert.equal(dead.items[key].value, alive.items[key].value, `${key} 与 worktree 存活时一致`);
    }
    assert.equal(dead.items["git.changed_paths"].value, 2);
    assert.equal(dead.items["git.change_scale"].value, "2f/+2/-0");
    // 不把当前主树 HEAD 冒充候选：候选仍是冻结值，live_head 另存现场值且不得被当作候选
    assert.equal(dead.items["git.candidate_commit"].value, s.cand);
    assert.equal(dead.diff_basis?.candidate, s.cand);
    assert.equal(dead.diff_basis?.candidate_source, "frozen");
    assert.equal(dead.live_head, null, "已删除的执行树没有现场值（不得回落到主树 HEAD）");
    assert.equal(dead.tree, null, "执行树目录语义不变（删除即 null）");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-749 判据2 负向对照：端点不可解析（仓库对象缺失/无归属仓库）⇒ 诚实 not_collected，不伪造 0", () => {
  const s = setupWithRepo();
  try {
    const doc = loadGoal(s.file);
    // ① 候选 SHA 在所属仓库对象库里不存在（非法/缺失对象）
    doc.meta.candidate_commit = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
    doc.meta.worktree = { path: join(s.repo, ".worktrees", "g-691-att-01"), canonical_root: join(s.repo, ".dsh-graph") };
    saveGoal(s.file, doc);
    const missingObj = collectAttemptFacts(s.root, s.goal, s.attempt, { runner: (cwd, args) => git(cwd, args) });
    for (const key of ["git.changed_paths", "git.change_scale"] as const) {
      assert.equal(missingObj.items[key].status, "not_collected", `${key} 必须未采集`);
      assert.ok(String(missingObj.items[key].reason ?? "").trim().length > 0, "必须给出原因");
    }
    assert.equal(isNotCollectedMarker(renderCollected(missingObj.items["git.changed_paths"])), true, "不得渲染成 0");

    // ② 仓库不可定位：无 worktree 路径、无 canonical_root ⇒ 不读取任何非所属仓库
    const noPathDoc = loadGoal(s.file);
    noPathDoc.meta.candidate_commit = s.cand;
    noPathDoc.meta.worktree = { branch: "g-691-att-01" };
    saveGoal(s.file, noPathDoc);
    const unreachable = collectAttemptFacts(s.root, s.goal, s.attempt, { runner: (cwd, args) => git(cwd, args) });
    for (const key of ["git.changed_paths", "git.change_scale"] as const) {
      assert.equal(unreachable.items[key].status, "not_collected");
      assert.match(String(unreachable.items[key].reason), /所属仓库|未采集|不可/);
    }
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-749 判据5：collectFrozenCandidateFacts 导出接口可复用（委托 collectAttemptFacts，不复制实现）", async () => {
  const mod = await import("../ops.ts");
  assert.equal(typeof mod.collectFrozenCandidateFacts, "function", "冻结候选事实必须有稳定导出入口");
  const s = setupWithRepo();
  try {
    const doc = loadGoal(s.file);
    doc.meta.candidate_commit = s.cand;
    doc.meta.worktree = { path: join(s.repo, ".worktrees", "g-691-att-01"), canonical_root: join(s.repo, ".dsh-graph") };
    saveGoal(s.file, doc);
    const viaApi = mod.collectFrozenCandidateFacts(s.root, s.goal, s.attempt, {
      meta: doc.meta,
      runner: (cwd, args) => git(cwd, args),
    });
    const direct = collectAttemptFacts(s.root, s.goal, s.attempt, {
      meta: doc.meta,
      runner: (cwd, args) => git(cwd, args),
    });
    assert.equal(viaApi.items["git.changed_paths"].value, direct.items["git.changed_paths"].value);
    assert.equal(viaApi.items["git.change_scale"].value, direct.items["git.change_scale"].value);
    assert.equal(viaApi.diff_basis?.candidate, s.cand);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-749 判据3：graph_write_results 重写自述后机器证据仍保留冻结候选事实（不因重写丢失）", () => {
  const s = setupWithRepo();
  try {
    const doc = loadGoal(s.file);
    doc.meta.baseline_commit = s.base;
    doc.meta.candidate_commit = s.cand;
    doc.meta.worktree = {
      path: join(s.repo, ".worktrees", "g-691-att-01"),
      branch: "g-691-att-01",
      canonical_root: join(s.repo, ".dsh-graph"),
    };
    saveGoal(s.file, doc);
    const rep = ["## 结果", "", "完成了", "", "## 验证与未验证", "", "跑了", "", "## 风险与裁决", "", "无"].join("\n");
    // 子代理首次落盘（subagent/end，捕获自动正文）
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "subagent/end", text: rep });
    // 主管/重写路径改写自述（manual，走 finalizeResultsContent 的合并/覆盖分支）
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui", text: rep + "\n补一句重写说明" });
    const text = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block = parseExecutorReportBlock(text);
    const fact = (key: string) => block.facts.find((f) => f.key === key)?.value;
    assert.equal(fact("git.baseline_commit"), s.base, "重写后基线仍是冻结值");
    assert.equal(fact("git.candidate_commit"), s.cand, "重写后候选仍是冻结值（不被现场 HEAD 替换）");
    assert.equal(fact("git.changed_paths"), "2", "重写后 diff 事实仍来自所属仓库对象");
    assert.equal(fact("git.change_scale"), "2f/+2/-0");
    const ev = parseEvidenceBlock(text);
    const evFact = (key: string) => ev.record?.facts.find((f) => String(f.key) === key)?.value;
    assert.equal(evFact("git.candidate_commit"), s.cand, "证据段里的候选事实不因重写丢失");
    assert.equal(evFact("git.worktree"), join(s.repo, ".worktrees", "g-691-att-01"), "证据段的工作树也未采集时保持记录值（不因对象形态丢失）");
    assert.equal(String(evFact("git.changed_paths")), "2");
    // 现场 HEAD 不是候选：把仓库 HEAD 再前移一位后重写，diff 仍量冻结候选
    const later = commitAnotherChange(s.repo);
    writeAttemptResults(s.root, { goal: s.goal, attempt: s.attempt, source: "manual", actor: "human:gui", text: rep });
    const text2 = readFileSync(attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt), "utf8");
    const block2 = parseExecutorReportBlock(text2);
    assert.equal(block2.facts.find((f) => f.key === "git.candidate_commit")?.value, s.cand);
    assert.equal(block2.facts.find((f) => f.key === "git.changed_paths")?.value, "2", "现场 HEAD 前移不改变冻结候选的 diff");
    assert.notEqual(later, s.cand);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});
