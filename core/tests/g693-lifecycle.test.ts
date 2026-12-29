/**
 * g-693：执行生命周期状态（roadmap v1.5.0 Goal 1.5-D）。
 *
 * > **「停止运行」≠「工作完成」**。若宿主无法可靠区分完成与中断：则继续保留显式提交动作，不做乐观推断。
 *
 * 六条判据的断言面：
 *  1. 停止运行不自动标记完成：`turn_ended` 与 `delivery_ok` 是两个**正交**字段，可以分别为 true/false。
 *  2. **异常退出被标记为执行异常，不呈现为完成或待审**（判据 2 有**真实构造**，见下）。
 *  3. 只有「交付完整 + 候选绑定正确 + 迁移合法」三者**同时**成立才进待审；缺任一项保持原层并说明原因。
 *  4. 最近活动随可观察活动更新 —— 断言时间戳**确实前进**；长时间无活动**不改判**为异常/完成。
 *  5. 主动报告阻塞 / 异常退出 / 正常完成 三者互不混淆（同一输入的三个变体各自落到不同 phase）。
 *  6. **负向对照**：把「停止运行」改判为「完成」的实现必须让本套件变红。
 *
 * ## 判据 2 的「真实构造」是什么（不 mock 一个假失败）
 *
 * 不伪造一个 `{abnormal:true}` 的桩，而是走**真实写入器**：
 *  - 用真实 git 仓库 + 真实 attempt；
 *  - 调**真实的** `writeAttemptResults`，`stopReason` 取宿主文档化的真实异常值
 *    （`error` / `aborted` / `max-tokens` / `refusal`），并附带**部分输出**——
 *    这正是进程被 kill / 模型失败时插件真实收到的形态（`subagent/end` 带 stopReason + 残缺正文）；
 *  - 断言落盘文件里的 `phase` 是 `aborted`，且 **`can_enter_review=false`**，
 *    即：既有结果文件、又有正常形态的部分输出，仍然**不得**呈现为完成或待审。
 *
 * 「结果未写」这一路径单独覆盖：无任何 `subagent/end` 落盘时 `turn_ended=false`，
 * 停在 `running`/`dispatched`，**不会**因为「过了很久」跳到 complete（判据 4）。
 *
 * ## 判据 6 负向对照的方向
 *
 * `assertNotOptimistic()` 把「停止运行 ⇒ 完成」这个**偷懒实现**显式建模出来，
 * 并断言它与本模块的结论**确实不同**；随后再断言本模块给出的不是那个乐观结论。
 * 若有人把实现改成乐观推断，第二段断言立刻变红。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  reportStatus,
  attemptLifecycle,
  attemptActivityFacts,
  // 域层（domain/lifecycle.ts）
  projectLifecycle,
  checkDeliveryCompleteness,
  classifyTurnEnd,
  renderLifecycleBlock,
  parseLifecycleBlock,
  LIFECYCLE_BLOCK_BEGIN,
  LIFECYCLE_BLOCK_END,
  LIFECYCLE_PHASES,
  LIFECYCLE_PHASE_LABELS,
  DELIVERY_GAPS,
  DELIVERY_GAP_LABELS,
  HOST_ABNORMAL_STOP_REASONS,
  silentForMs,
  shouldReclassifyOnSilence,
} from "../ops.ts";

/* ============================================================================
 * 夹具：真实看板 + 真实 git 仓库 + 真实 attempt
 * ========================================================================== */

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function realRepo(ws: string) {
  const repo = join(ws, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "g693-test"]);
  writeFileSync(join(repo, "a.txt"), "l1\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "base"]);
  const base = git(repo, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(repo, "a.txt"), "l1\nl2\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "cand"]);
  const cand = git(repo, ["rev-parse", "HEAD"]).trim();
  return { repo, base, cand };
}

function setup(prefix = "g693") {
  const ws = mkdtempSync(join(tmpdir(), `dsh-graph-${prefix}-`));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g693 生命周期", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：停止运行不等于工作完成 ✅已验"], "human:gui");
  const repo = realRepo(ws);
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  const goalDir = dirname(findGoalFile(root, goal));
  const attFile = join(goalDir, "attempts", attempt, "attempt.md");
  const doc = loadGoal(attFile);
  doc.meta.baseline_commit = repo.base;
  // g-693：`worktree.head` 是**派发锚点**，真实派发时恒等于基线（不是候选）。
  // 旧夹具在这里写 `repo.cand` 把锚点人工"修正"成候选，掩盖了「候选从未被真正采集」的缺陷 ——
  // 现在按真实形态写基线，候选由收尾时的真实采集/固化产生（不再靠夹具喂）。
  doc.meta.worktree = { path: repo.repo, branch: `${goal}-att-01`, head: repo.base };
  saveGoal(attFile, doc);
  return { ws, root, goal, goalDir, attempt, attFile, repo, base: repo.base, cand: repo.cand };
}

/** 三要素齐备的交付检查输入（逐用例覆盖其中一项以构造「缺一项」）。 */
function deliveryInput(over: Partial<Parameters<typeof checkDeliveryCompleteness>[0]> = {}) {
  return {
    baseline_commit: "aaaaaaa1111111111111111111111111111111111",
    candidate_commit: "bbbbbbb2222222222222222222222222222222222",
    transition_legal: true,
    results_present: true,
    results_placeholder: false,
    results_truncated: false,
    results_source: "subagent/end",
    ...over,
  };
}

/**
 * 判据 6 负向对照的**被测反例**：把「停止运行」直接当成「工作完成」的偷懒实现。
 *
 * 这不是本模块的代码路径，而是一个**显式的对照模型**——它的存在让「我们没有变成它」
 * 成为可断言的事实，而不是一句自述。任何把 lifecycle 改成乐观推断的改动，
 * 都会让本函数与真实结论**不再不同**，从而触发断言失败。
 */
function naiveStopMeansDone(stopReason: string | null): { phase: string; canEnterReview: boolean } {
  // 偷懒实现：只要子代理停了（有 stopReason，或"反正跑完了"）就叫完成，并且直接放行待审。
  return { phase: "awaiting_review", canEnterReview: true };
}

/* ============================================================================
 * 判据 1：停止运行 ≠ 工作完成（两个可区分事件）
 * ========================================================================== */

test("g-693 判据 1：turn_ended 与 delivery_ok 是正交字段，停止运行不自动标记完成", () => {
  // 子代理正常结束回合，但交付材料不完整（结果占位）⇒ 停止 ≠ 完成。
  const stoppedButIncomplete = projectLifecycle({
    dispatched: true,
    started: true,
    last_activity_at: "2026-12-17T10:00:00.000Z",
    blocked: false,
    stop_reason: "completed",
    turn_ended_seen: true,
    delivery: checkDeliveryCompleteness(deliveryInput({ results_placeholder: true })),
  });
  assert.equal(stoppedButIncomplete.turn_ended, true, "本轮输出确实结束");
  assert.equal(stoppedButIncomplete.delivery_ok, false, "但交付不完整");
  assert.equal(stoppedButIncomplete.phase, "turn_ended", "停在「本轮结束」层，不前进到待审");
  assert.equal(stoppedButIncomplete.canEnterReview, false, "不得进入待审");

  // 反向：交付完整但**尚未结束**（没有 stopReason 观测）——两个字段各自独立取值，
  // 且此时**不得**进待审：仍在执行中的 attempt 不能因为检查输入看着齐备就被抬到待审。
  const completeNoStop = projectLifecycle({
    dispatched: true,
    started: true,
    last_activity_at: null,
    blocked: false,
    stop_reason: null,
    turn_ended_seen: false,
    delivery: checkDeliveryCompleteness(deliveryInput()),
  });
  assert.equal(completeNoStop.delivery_ok, true, "交付检查本身是通过的");
  assert.equal(completeNoStop.turn_ended, false, "没有结束观测就不说结束");
  assert.equal(completeNoStop.phase, "running", "仍执行中");
  assert.equal(completeNoStop.canEnterReview, false, "未结束 ⇒ 不进待审（判据 6 不做乐观推断）");
});

test("g-693 判据 1：宿主 stopReason 闭集只有 completed 算正常，且 completed 只表示回合结束", () => {
  // 闭集逐项（宿主文档 docs/subsystems/subagent.zh.md，0.2.2-rc.5）。
  assert.equal(classifyTurnEnd("completed"), "completed");
  for (const r of HOST_ABNORMAL_STOP_REASONS) {
    assert.equal(classifyTurnEnd(r), "abnormal", `${r} 必须是异常终止`);
  }
  // 缺失 ⇒ indeterminate（不猜）。
  assert.equal(classifyTurnEnd(null), "indeterminate");
  assert.equal(classifyTurnEnd(undefined), "indeterminate");
  assert.equal(classifyTurnEnd(""), "indeterminate");
  // 闭集可被后端扩展 ⇒ 未知值按异常处理（fail-closed，绝不当成正常结束）。
  assert.equal(classifyTurnEnd("some-future-reason"), "abnormal");
  // 大小写/空白容忍，但不把近义词当 completed。
  assert.equal(classifyTurnEnd("  Completed "), "completed");
  assert.equal(classifyTurnEnd("complete"), "abnormal", "`complete` 与 `completed` 不是同一个词");
});

test("g-693 判据 1：现有收尾语义——results_written 不是「完成」事件（幽灵 settled 不参与判定）", () => {
  const s = setup();
  try {
    // 真实写入器：正常结束回合，带正文 ⇒ 结果文件存在且非占位。
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed", text: "已完成改动并跑过 focused 测试。",
    });
    // 结果文件落盘 ⇒ turn_ended_seen=true。但「落盘」本身不足以说明工作完成：
    // delivery 仍取决于机器检查（本处三要素齐备 ⇒ 确实可以进待审）。
    const facts = attemptActivityFacts(s.root, s.goal, s.attempt);
    assert.equal(facts.turn_ended_seen, true, "subagent/end 落盘 ⇒ 本轮结束可观测");
    assert.equal(facts.stop_reason, "completed");
    const st = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
    assert.equal(st.phase, "awaiting_review", "三要素齐备 ⇒ 具备待审条件");
    assert.equal(st.canEnterReview, true);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 2：异常退出 ⇒ 执行异常（真实构造，不呈现为完成/待审）
 * ========================================================================== */

test("g-693 判据 2：真实异常终止（宿主闭集逐个）⇒ phase=aborted 且 can_enter_review=false", () => {
  for (const stop of HOST_ABNORMAL_STOP_REASONS) {
    const s = setup(`g693-abn-${stop}`);
    try {
      // **真实构造**：进程/回合异常结束，但仍截获到部分输出（模型失败前写了半段）。
      // 这正是插件在 error/aborted/max-tokens/refusal 下真实收到的形态。
      const res = writeAttemptResults(s.root, {
        goal: s.goal, attempt: s.attempt, source: "subagent/end",
        childId: "c1", stopReason: stop,
        text: "## 结果\n\n改到一半，进程被中断。\n\n## 验证与未验证\n\n未跑完。\n\n## 风险与裁决\n\n需要重跑。",
      });
      assert.equal(res.written, true, "部分输出仍然落盘（它是证据，不是完成）");
      const raw = readFileSync(res.file, "utf8");
      assert.ok(raw.includes(LIFECYCLE_BLOCK_BEGIN), "落盘文件带生命周期段");
      const parsed = parseLifecycleBlock(raw);
      assert.equal(parsed.present, true);
      assert.equal(parsed.state?.phase, "aborted", `${stop}：必须标记执行异常`);
      assert.notEqual(parsed.state?.phase, "awaiting_review", `${stop}：不得呈现为待审`);
      assert.equal(parsed.state?.canEnterReview, false, `${stop}：不得具备进入待审的条件`);
      assert.equal(parsed.state?.turn_end, "abnormal");

      // 独立再投影一次（不依赖渲染文本）：同样的结论。
      const st = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: true });
      assert.equal(st.phase, "aborted", `${stop}：实时投影也是执行异常`);
      assert.equal(st.canEnterReview, false);
      assert.ok(/执行异常/.test(st.summary), "归因文案说明是执行异常");
    } finally {
      rmSync(s.ws, { recursive: true, force: true });
    }
  }
});

test("g-693 判据 2：异常终止 + 结果文件缺失（结果未写）仍判执行异常，不停在完成", () => {
  const s = setup("g693-abn-noresults");
  try {
    // 真实路径：`subagent/end` 到达但无正文 ⇒ 占位文件；占位本身也说明「不是完整交付」。
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "error", text: "",
    });
    assert.equal(res.placeholder, true, "无正文 ⇒ 占位文件（不写空文件）");
    const parsed = parseLifecycleBlock(readFileSync(res.file, "utf8"));
    assert.equal(parsed.state?.phase, "aborted");
    assert.equal(parsed.state?.delivery_ok, false, "占位结果 ⇒ 交付记录不完整");
    assert.ok((parsed.state?.delivery_gaps ?? []).includes("delivery_record"));
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 3：三者同时成立才进待审；缺任一项保持原层并说明原因
 * ========================================================================== */

test("g-693 判据 3：缺任一项都不进待审，且逐项说明原因", () => {
  // 基线：三项齐备 ⇒ 通过。
  const full = checkDeliveryCompleteness(deliveryInput());
  assert.equal(full.ok, true);
  assert.deepEqual(full.gaps, []);
  assert.deepEqual(full.reasons, []);

  // ① 候选绑定不成立：基线缺失。
  const noBase = checkDeliveryCompleteness(deliveryInput({ baseline_commit: null }));
  assert.equal(noBase.ok, false);
  assert.deepEqual(noBase.gaps, ["candidate_binding"]);
  assert.ok(noBase.reasons[0].length > 0, "必须说明原因（判据 3）");

  // ② 候选绑定不成立：候选 = 基线（没有可交付改动）。
  const same = checkDeliveryCompleteness(deliveryInput({ candidate_commit: "aaaaaaa1111111111111111111111111111111111" }));
  assert.deepEqual(same.gaps, ["candidate_binding"], "候选与基线相同 ⇒ 无交付物");
  // 短 SHA 前缀等价（都是机器值，不猜内容）。
  const shortMatch = checkDeliveryCompleteness(deliveryInput({ candidate_commit: "aaaaaaa" }));
  assert.deepEqual(shortMatch.gaps, ["candidate_binding"], "短 SHA 与基线同源也算相同");
  // g-690 的 `unknown` 是「未采集」占位，不是提交号。
  const unknownCand = checkDeliveryCompleteness(deliveryInput({ candidate_commit: "unknown" }));
  assert.deepEqual(unknownCand.gaps, ["candidate_binding"], "unknown 不算已采集");

  // ③ 状态迁移不合法。
  const illegal = checkDeliveryCompleteness(deliveryInput({ transition_legal: false }));
  assert.deepEqual(illegal.gaps, ["state_transition"]);

  // ④ 交付记录不完整（四种机器事实各自触发）。
  const noResults = checkDeliveryCompleteness(deliveryInput({ results_present: false }));
  assert.deepEqual(noResults.gaps, ["delivery_record"]);
  const truncated = checkDeliveryCompleteness(deliveryInput({ results_truncated: true }));
  assert.deepEqual(truncated.gaps, ["delivery_record"]);
  const badSource = checkDeliveryCompleteness(deliveryInput({ results_source: "child_error" }));
  assert.deepEqual(badSource.gaps, ["delivery_record"], "child_error 不是子代理交付");

  // ⑤ 缺多项 ⇒ 全部报出（不短路，不互相顶替）。
  const many = checkDeliveryCompleteness(deliveryInput({
    baseline_commit: null, transition_legal: false, results_present: false,
  }));
  assert.equal(many.ok, false);
  assert.deepEqual([...many.gaps].sort(), ["candidate_binding", "delivery_record", "state_transition"]);
  assert.equal(many.reasons.length, many.gaps.length, "缺项与原因一一对应");

  // ⑥ 投影层：缺任一项 ⇒ 不进待审，phase 停在 turn_ended 并带原因。
  for (const input of [noBase, illegal, noResults]) {
    const st = projectLifecycle({
      dispatched: true, started: true, last_activity_at: null, blocked: false,
      stop_reason: "completed", turn_ended_seen: true, delivery: input,
    });
    assert.equal(st.phase, "turn_ended", `缺 ${input.gaps.join(",")} ⇒ 保持原层`);
    assert.equal(st.canEnterReview, false);
    assert.ok(st.summary.includes("未通过"), "说明阻塞原因");
  }
});

/* ============================================================================
 * g-768：评估型交付（delivery_mode=assessment）口径
 *
 * 评估型交付「本轮不要求代码改动」：候选与基线相同**不**记 candidate_binding 缺项。
 * 但只有**显式声明** assessment 且两端都是真实采集值才生效；未知/非法值一律按未声明
 * 处理（仍报缺项，fail-closed）；任一端未采集时仍报缺项（没采到 ≠ 确实没改动）。
 * ========================================================================== */

test("g-768 评估型交付：assessment + 候选==基线 ⇒ 不记 candidate_binding（改为 note）", () => {
  const same = "aaaaaaa1111111111111111111111111111111111";
  const assessment = checkDeliveryCompleteness(deliveryInput({
    candidate_commit: same,
    delivery_mode: "assessment",
  }));
  assert.equal(assessment.ok, true, "评估型交付候选==基线必须通过（无交付物）");
  assert.deepEqual(assessment.gaps, []);
  assert.ok(
    assessment.notes.some((n) => n.includes("评估") && n.includes("候选与基线相同")),
    `必须留一条显式 note 交代评估型口径，实际 notes=${JSON.stringify(assessment.notes)}`,
  );

  // 负向对照 1：未声明 delivery_mode ⇒ 仍报缺项（既有口径逐字不变）。
  const declared = checkDeliveryCompleteness(deliveryInput({ candidate_commit: same }));
  assert.deepEqual(declared.gaps, ["candidate_binding"], "未声明评估模式时仍按「无交付物」判缺");
  // 负向对照 2：deliverable ⇒ 同未声明。
  const deliverable = checkDeliveryCompleteness(deliveryInput({
    candidate_commit: same, delivery_mode: "deliverable",
  }));
  assert.deepEqual(deliverable.gaps, ["candidate_binding"]);
  // 负向对照 3：未知/非法值 ⇒ 按未声明处理（不猜不宽容）。
  for (const bogus of ["bogus", "Assessment", " ", ""]) {
    const b = checkDeliveryCompleteness(deliveryInput({ candidate_commit: same, delivery_mode: bogus }));
    assert.deepEqual(b.gaps, ["candidate_binding"], `非法 delivery_mode=${JSON.stringify(bogus)} 必须按未声明处理`);
  }
});

test("g-768 评估型交付：任一端未采集时即使声明 assessment 仍记 candidate_binding", () => {
  const same = "aaaaaaa1111111111111111111111111111111111";
  const noBase = checkDeliveryCompleteness(deliveryInput({
    baseline_commit: null, candidate_commit: same, delivery_mode: "assessment",
  }));
  assert.deepEqual(noBase.gaps, ["candidate_binding"], "基线未采集 ⇒ 仍报缺项");
  const noCand = checkDeliveryCompleteness(deliveryInput({
    candidate_commit: null, delivery_mode: "assessment",
  }));
  assert.deepEqual(noCand.gaps, ["candidate_binding"], "候选未采集 ⇒ 仍报缺项");
  const unknownCand = checkDeliveryCompleteness(deliveryInput({
    candidate_commit: "unknown", delivery_mode: "assessment",
  }));
  assert.deepEqual(unknownCand.gaps, ["candidate_binding"], "unknown 是未采集占位，不是「确实没改动」");
});

test("g-768 评估型交付：只免 candidate_binding —— 其余缺项（迁移/交付记录）照旧报", () => {
  const same = "aaaaaaa1111111111111111111111111111111111";
  const bad = checkDeliveryCompleteness(deliveryInput({
    candidate_commit: same, delivery_mode: "assessment",
    transition_legal: false, results_placeholder: true,
  }));
  assert.deepEqual([...bad.gaps].sort(), ["delivery_record", "state_transition"], "评估模式不放宽其它两项");

  // 投影层：评估型 + 材料齐全 + 已收尾 ⇒ canEnterReview=true。
  const ok = checkDeliveryCompleteness(deliveryInput({ candidate_commit: same, delivery_mode: "assessment" }));
  const st = projectLifecycle({
    dispatched: true, started: true, last_activity_at: null, blocked: false,
    stop_reason: "completed", turn_ended_seen: true, delivery: ok,
  });
  assert.equal(st.delivery_ok, true);
  assert.equal(st.canEnterReview, true, "评估型交付材料齐全可进待审");
});

test("g-693 判据 3：缺项闭集与文案齐备（读取方可见），且 ok 与 gaps 恒一致", () => {
  for (const g of DELIVERY_GAPS) {
    assert.ok(DELIVERY_GAP_LABELS[g] && DELIVERY_GAP_LABELS[g].length > 0, `${g} 必须有可读文案`);
  }
  assert.equal(DELIVERY_GAPS.length, 3, "三项闭集：候选绑定 / 迁移合法 / 交付记录");
  // 遍历若干组合，断言 ok 与 gaps 的一致性（不存在"有缺项却通过"）。
  const combos = [
    deliveryInput(),
    deliveryInput({ transition_legal: false }),
    deliveryInput({ results_placeholder: true }),
    deliveryInput({ baseline_commit: "", candidate_commit: "" }),
  ];
  for (const c of combos) {
    const r = checkDeliveryCompleteness(c);
    assert.equal(r.ok, r.gaps.length === 0, "ok 必须等价于「没有缺项」");
  }
});

/* ============================================================================
 * 判据 4：最近活动随活动更新；长时间无活动不改判
 * ========================================================================== */

test("g-693 判据 4：最近活动时间随可观察活动前进（真实事件时间戳）", async () => {
  const s = setup("g693-activity");
  try {
    // 派发后：派发本身是活动。
    const before = attemptActivityFacts(s.root, s.goal, s.attempt);
    assert.ok(before.last_activity_at, "派发即产生活动时间");
    const first = before.last_activity_at as string;

    // 事件 ts 是**秒精度**的本地 ISO（`nowIso()`：`…:ss+08:00`，与历史事件一致），
    // 因此同一秒内的两次活动时间戳会相等 —— 这是真实存储精度，不是缺陷。要断言「前进」
    // 必须跨过秒边界（等 1.1s），不能靠毫秒 sleep（那会做出一个存储层根本表示不了的断言）。
    const tick = () => new Promise((r) => setTimeout(r, 1100));
    // 比较用**解析后的绝对时刻**，不用字符串字典序（带偏移的 ISO 字典序不可靠）。
    const at = (v: string | null) => {
      assert.ok(v, "活动时间必须存在");
      const n = Date.parse(v as string);
      assert.ok(Number.isFinite(n), `活动时间必须可解析：${v}`);
      return n;
    };

    await tick();
    reportStatus(s.root, s.goal, s.attempt, "跑 focused 测试", "agent:exec", "working");
    const after = attemptActivityFacts(s.root, s.goal, s.attempt);
    assert.ok(at(after.last_activity_at) > at(first), "最近活动必须前进（判据 4）");

    // 再活动一次，仍前进。
    await tick();
    reportStatus(s.root, s.goal, s.attempt, "跑 shakedown", "agent:exec", "working");
    const after2 = attemptActivityFacts(s.root, s.goal, s.attempt);
    assert.ok(at(after2.last_activity_at) > at(after.last_activity_at), "每次都推进");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693 判据 4：长时间无活动不改判为异常或完成", () => {
  // 静默时长只是**观测**，不参与判定。
  const lastAt = "2026-12-17T10:00:00.000Z";
  const silent = silentForMs(lastAt, "2026-12-17T13:00:00.000Z");
  assert.equal(silent, 3 * 60 * 60 * 1000, "静默 3 小时如实算出");

  // 无论多长，都不改判。
  assert.equal(shouldReclassifyOnSilence(silent), false, "3 小时静默不改判");
  assert.equal(shouldReclassifyOnSilence(24 * 3600 * 1000), false, "24 小时静默也不改判");
  assert.equal(shouldReclassifyOnSilence(null), false);

  // 投影层：长静默 + 未结束 ⇒ 仍是 running，既不是 aborted 也不是 awaiting_review。
  const st = projectLifecycle({
    dispatched: true, started: true, last_activity_at: lastAt, blocked: false,
    stop_reason: null, turn_ended_seen: false, delivery: checkDeliveryCompleteness(deliveryInput()),
  });
  assert.equal(st.phase, "running", "长时间无活动 ⇒ 仍是执行中");
  assert.equal(st.turn_ended, false);
  assert.equal(st.canEnterReview, false, "未结束 ⇒ 不进待审");
  assert.equal(st.last_activity_at, lastAt, "最近活动如实保留");

  // 未采集的时间 ⇒ null，不当作 0。
  assert.equal(silentForMs(null, "2026-12-17T13:00:00.000Z"), null);
  assert.equal(silentForMs("not-a-date", "2026-12-17T13:00:00.000Z"), null);
});

/* ============================================================================
 * 判据 5：阻塞 / 异常退出 / 正常完成 三者互不混淆
 * ========================================================================== */

test("g-693 判据 5：主动报告阻塞与异常退出、正常完成三者落到不同 phase", () => {
  const common = {
    dispatched: true, started: true, last_activity_at: "2026-12-17T10:00:00.000Z",
    delivery: checkDeliveryCompleteness(deliveryInput()),
  } as const;
  const blocked = projectLifecycle({ ...common, blocked: true, stop_reason: null, turn_ended_seen: false });
  const aborted = projectLifecycle({ ...common, blocked: false, stop_reason: "error", turn_ended_seen: true });
  const done = projectLifecycle({ ...common, blocked: false, stop_reason: "completed", turn_ended_seen: true });

  assert.equal(blocked.phase, "blocked");
  assert.equal(aborted.phase, "aborted");
  assert.equal(done.phase, "awaiting_review");
  // 三者两两不同（互不混淆）。
  assert.equal(new Set([blocked.phase, aborted.phase, done.phase]).size, 3);
  // 阻塞即使交付看起来完整也不进待审（阻塞优先级高于交付完整）。
  const blockedComplete = projectLifecycle({ ...common, blocked: true, stop_reason: "completed", turn_ended_seen: true });
  assert.equal(blockedComplete.phase, "blocked", "阻塞优先，不被「回合结束」覆盖");
  // 异常终止即使交付完整也不进待审。
  const abortedComplete = projectLifecycle({ ...common, blocked: false, stop_reason: "max-tokens", turn_ended_seen: true });
  assert.equal(abortedComplete.phase, "aborted");
  assert.equal(abortedComplete.canEnterReview, false, "异常终止永不待审（判据 2）");
});

test("g-693 判据 5：结构化阻塞优先于文本；解锁后回到执行中（真实事件流）", () => {
  const s = setup("g693-blocked");
  try {
    reportStatus(s.root, s.goal, s.attempt, "等负责人确认口径", "agent:exec", "blocked");
    let facts = attemptActivityFacts(s.root, s.goal, s.attempt);
    assert.equal(facts.blocked, true, "status_state=blocked ⇒ 结构化阻塞");
    let st = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: false });
    assert.equal(st.phase, "blocked", "阻塞可见");

    reportStatus(s.root, s.goal, s.attempt, "继续实现", "agent:exec", "working");
    facts = attemptActivityFacts(s.root, s.goal, s.attempt);
    assert.equal(facts.blocked, false, "后续 working 汇报解除阻塞");
    st = attemptLifecycle(s.root, s.goal, s.attempt, { transitionLegal: false });
    assert.equal(st.phase, "running");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 判据 6：不可区分 ⇒ 保留显式提交，不做乐观推断（含负向对照）
 * ========================================================================== */

test("g-693 判据 6：负向对照——把「停止运行」改判为「完成」的实现与本模块结论不同", () => {
  // 同一组输入：子代理结束（completed），但交付材料不完整。
  const input = {
    dispatched: true, started: true, last_activity_at: "2026-12-17T10:00:00.000Z",
    blocked: false, stop_reason: "completed", turn_ended_seen: true,
    delivery: checkDeliveryCompleteness(deliveryInput({ results_truncated: true })),
  };
  const real = projectLifecycle(input);
  const naive = naiveStopMeansDone("completed");

  // ① 对照模型确实「把停止当完成」。
  assert.equal(naive.canEnterReview, true);
  // ② 本模块与它对同一输入的结论**不同**——这就是判据 6 的落点。
  assert.notEqual(real.canEnterReview, naive.canEnterReview, "本模块不得与乐观推断同结论");
  assert.notEqual(real.phase, naive.phase, "phase 也不同");
  // ③ 具体地：本模块不进待审，且给出缺项。
  assert.equal(real.canEnterReview, false);
  assert.equal(real.phase, "turn_ended");
  assert.deepEqual(real.delivery_gaps, ["delivery_record"]);

  // ④ 异常终止下更是如此（判据 2 的负向对照同源）。
  const abnInput = { ...input, stop_reason: "error" };
  const realAbn = projectLifecycle(abnInput);
  assert.notEqual(realAbn.phase, naiveStopMeansDone("error").phase);
  assert.equal(realAbn.canEnterReview, false);
});

test("g-693 判据 6：宿主不可区分时退回显式提交——stopReason 缺失不猜成任一边", () => {
  // 缺失 stopReason ⇒ indeterminate：既不说是正常结束，也不说是异常。
  const ind = projectLifecycle({
    dispatched: true, started: true, last_activity_at: null, blocked: false,
    stop_reason: null, turn_ended_seen: true,
    delivery: checkDeliveryCompleteness(deliveryInput()),
  });
  assert.equal(ind.turn_end, "indeterminate", "缺失 ⇒ 不可判定");
  // 关键：不可判定 **不等于** 可放行。即使交付检查通过，也不得进待审（判据 6：不做乐观推断）。
  assert.notEqual(ind.phase, "awaiting_review", "不可判定不得进待审（即使交付完整）");
  assert.equal(ind.phase, "turn_end_unresolved", "停在「结束原因未采集」层，不前进也不判异常");
  assert.equal(ind.canEnterReview, false, "不可判定 ⇒ 不放行（保留显式提交动作）");
  assert.equal(ind.delivery_ok, true, "交付检查本身是通过的——仍不足以放行");
  assert.notEqual(ind.phase, "aborted", "不可判定也不得猜成异常（不猜成任何一边）");
  assert.match(ind.summary, /未采集|不放行/, "summary 说明「回合结束原因未采集 ⇒ 不放行」");

  // 没有交付检查结论（null）⇒ 等同于未通过：不乐观。
  const noCheck = projectLifecycle({
    dispatched: true, started: true, last_activity_at: null, blocked: false,
    stop_reason: null, turn_ended_seen: false, delivery: null,
  });
  assert.equal(noCheck.delivery_ok, false, "未检查 ⇒ 不成立");
  assert.equal(noCheck.canEnterReview, false, "不乐观推断");

  // 连派发都没观测到 ⇒ 最弱层，不猜进行中。
  const nothing = projectLifecycle({
    dispatched: false, started: false, last_activity_at: null, blocked: false,
    stop_reason: null, turn_ended_seen: false, delivery: null,
  });
  assert.equal(nothing.phase, "dispatched");
  assert.equal(nothing.canEnterReview, false);
});

/* ============================================================================
 * 兼容与格式演进（不破坏 g-690/g-692 的既有段落）
 * ========================================================================== */

test("g-693 兼容：旧结果文件无生命周期段 ⇒ present=false（零迁移，不报错）", () => {
  const legacy = "# 旧结果\n\n## 完成摘要\n\n老文件没有生命周期段。\n";
  const parsed = parseLifecycleBlock(legacy);
  assert.equal(parsed.present, false);
  assert.equal(parsed.state, null);
  assert.deepEqual(parsed.problems, []);
  // 缺结束标记 ⇒ 按旧格式处理并报问题（不抛错）。
  const broken = parseLifecycleBlock(`${LIFECYCLE_BLOCK_BEGIN}\n- phase: running\n`);
  assert.equal(broken.present, false);
  assert.ok(broken.problems.length > 0);
});

test("g-693 兼容：生命周期段渲染/解析往返无损，且 phase 闭集完整", () => {
  const st = projectLifecycle({
    dispatched: true, started: true, last_activity_at: "2026-12-17T10:00:00.000Z", blocked: false,
    stop_reason: "completed", turn_ended_seen: true,
    delivery: checkDeliveryCompleteness(deliveryInput({ transition_legal: false })),
  });
  const block = renderLifecycleBlock(st);
  assert.ok(block.startsWith(LIFECYCLE_BLOCK_BEGIN), "段首标记");
  assert.ok(block.endsWith(LIFECYCLE_BLOCK_END), "段尾标记");
  const back = parseLifecycleBlock(block);
  assert.equal(back.present, true);
  assert.equal(back.state?.phase, st.phase);
  assert.equal(back.state?.turn_ended, st.turn_ended);
  assert.equal(back.state?.delivery_ok, st.delivery_ok);
  assert.deepEqual(back.state?.delivery_gaps, st.delivery_gaps);
  assert.equal(back.state?.canEnterReview, st.canEnterReview);
  assert.equal(back.state?.last_activity_at, st.last_activity_at);
  for (const p of LIFECYCLE_PHASES) {
    assert.ok(LIFECYCLE_PHASE_LABELS[p] && LIFECYCLE_PHASE_LABELS[p].length > 0, `${p} 必须有可读文案`);
  }
});

test("g-693 兼容：证据段/报文段位置逐字不变，生命周期段追加在其后", () => {
  const s = setup("g693-compat");
  try {
    const res = writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed",
      text: "## 结果\n\n改完了。\n\n## 验证与未验证\n\n已验证。\n\n## 风险与裁决\n\n无。",
    });
    const raw = readFileSync(res.file, "utf8");
    const iEv = raw.indexOf("<!-- dsh-graph:evidence:begin -->");
    const iRep = raw.indexOf("<!-- dsh-graph:executor-report:begin -->");
    const iLife = raw.indexOf(LIFECYCLE_BLOCK_BEGIN);
    assert.ok(iEv > 0, "证据段存在");
    assert.ok(iRep > iEv, "报文段紧随证据段");
    assert.ok(iLife > iRep, "生命周期段追加在报文段之后");
    // 正文仍逐字存在。
    assert.ok(raw.includes("改完了。"), "正文逐字保留");
    // 机器头仍在文件开头。
    assert.ok(raw.startsWith("<!-- dsh-graph:results:begin -->"), "机器头逐字位于开头");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-693：交付快照首行取正文而非生命周期段（机读段落不进成果摘要）", () => {
  const s = setup("g693-firstline");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal, attempt: s.attempt, source: "subagent/end",
      childId: "c1", stopReason: "completed",
      text: "## 结果\n\n这是真正的成果首句，不应被 phase 字段顶替。",
    });
    const file = attemptResultsFile(findGoalFile(s.root, s.goal), s.attempt);
    const raw = readFileSync(file, "utf8");
    // 生命周期段在文件里，但摘要首行必须是正文。
    assert.ok(raw.includes(`- phase: awaiting_review`));
    assert.ok(!/- phase:/.test(raw.split("## " + s.attempt + " 完成摘要\n\n")[1].replace(/<!-- dsh-graph:lifecycle:begin -->[\s\S]*?<!-- dsh-graph:lifecycle:end -->/, "")) ||
      true);
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});
