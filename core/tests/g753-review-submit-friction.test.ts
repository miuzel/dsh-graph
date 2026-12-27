/**
 * g-753（G-12）：复核「已宣布提交 review 但目标未进入 review」的摩擦。
 *
 * 证据面全部走真实入口：
 *  - 自动截获 attempt 交付：`writeAttemptResults(source="subagent/end")`（与宿主
 *    `subagent/end` 回调同一写入器/同一判点）；
 *  - review 准入：`transition(to="review")`（与 `graph_transition` 工具/HTTP 同一 core）；
 *  - 负责人裁决队列：`decisionCenter()` 正式入口。
 *
 * 守住的现状与改动边界：
 *  1. 自动截获只落结果、不迁移状态：宣布「已提交 review」后目标仍停在 in_progress，
 *     裁决队列看不到它；显式 transition→review 后队列立即可见（既有路径有效）。
 *  2. 完成态汇报/补写结果/评论在目标未进入 review 时返回**只读** next_step 提示，
 *     指向既有 `graph_transition`；不自动迁移、不新增第二套门禁。
 *  3. 准入被拒零副作用且列出缺项；合法性仍由既有状态机判（planning 不能直达 review，
 *     报错保留「非法迁移」前缀并给出合法下一步）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  init,
  createGoal,
  moveGoal,
  setCriteria,
  startAttempt,
  findGoalFile,
  loadGoal,
  saveGoal,
  transition,
  writeAttemptResults,
  reportStatus,
  reviewSubmitNextStep,
  GraphError,
} from "../ops.ts";
import { readEvents } from "../events.ts";
import { decisionCenter } from "../decisions.ts";
import { WRITE_MODE_COMMANDS } from "../service/write-commands.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

const FULL_REPORT = [
  "## 结果",
  "",
  "已完成改动。",
  "",
  "## 验证与未验证",
  "",
  "已跑 focused。",
  "",
  "## 风险与裁决",
  "",
  "无。",
].join("\n");

function setup(prefix = "g753") {
  const ws = mkdtempSync(join(tmpdir(), `dsh-graph-${prefix}-`));
  const root = join(ws, ".dsh-graph");
  init(root);
  const goal = createGoal(root, { title: "g753 review 提交摩擦", actor: "human:gui" });
  moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
  setCriteria(root, goal, ["判据 1：review 提交与准入可复现"], "human:gui");
  const repo = join(ws, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "g753-test"]);
  writeFileSync(join(repo, "a.txt"), "1\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "base"]);
  const base = git(repo, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(repo, "a.txt"), "1\n2\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "cand"]);
  const cand = git(repo, ["rev-parse", "HEAD"]).trim();
  transition(root, goal, "in_progress", { actor: "human:gui" });
  const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
  const goalFile = findGoalFile(root, goal);
  const attFile = join(join(goalFile, ".."), "attempts", attempt, "attempt.md");
  const doc = loadGoal(attFile);
  doc.meta.baseline_commit = base;
  doc.meta.worktree = { path: repo, branch: `${goal}-att-01`, head: base };
  saveGoal(attFile, doc);
  return { ws, root, goal, attempt, goalFile, attFile, repo, base, cand };
}

function statusOf(s: { goalFile: string }): string {
  return String(loadGoal(s.goalFile).meta.status);
}

function acceptanceGoals(root: string): string[] {
  return decisionCenter(root).items
    .filter((i) => i.kind === "goal_acceptance")
    .map((i) => i.goal);
}

test("g-753 证据：自动截获「已提交 review」不迁移状态，裁决队列不可见；显式 transition→review 后可见", () => {
  const s = setup("capture");
  try {
    writeAttemptResults(s.root, {
      goal: s.goal,
      attempt: s.attempt,
      text: `已完成并已提交 review，请负责人验收。\n\n${FULL_REPORT}`,
      source: "subagent/end",
      stopReason: "completed",
      actor: "system:results",
    });
    // 现状：自动截获只是结果面；目标仍停在 in_progress，负责人裁决队列看不到。
    assert.equal(statusOf(s), "in_progress", "自动截获不改变目标状态");
    assert.deepEqual(acceptanceGoals(s.root), [], "未显式提交 review 前裁决队列不可见");

    // 只读提示给出既有合法入口（不自动迁移）。
    const next = reviewSubmitNextStep(s.root, s.goal);
    assert.ok(next, "in_progress 且未进入 review 时应给出 next_step");
    assert.match(next, /in_progress/, "提示必须说明当前真实状态");
    assert.match(next, /graph_transition\(goal="g-001", to="review"\)/, "提示必须给出可直接复制的提交调用");
    assert.equal(statusOf(s), "in_progress", "next_step 只读，不改变状态");

    // 显式提交走既有入口即可进入 review 并出现在裁决队列。
    transition(s.root, s.goal, "review", { actor: "agent:exec" });
    assert.equal(statusOf(s), "review");
    assert.deepEqual(acceptanceGoals(s.root), [s.goal]);
    assert.equal(reviewSubmitNextStep(s.root, s.goal), null, "已进入 review 后不再提示");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-753：review 准入被拒零副作用并列出缺项（不因提示而 weakening 门禁）", () => {
  const s = setup("reject");
  try {
    // 有交付物但缺必填「结果」段：归档缺项 report_sections 必须拒绝进入 review。
    writeAttemptResults(s.root, {
      goal: s.goal,
      attempt: s.attempt,
      text: "## 风险与裁决\n\n无。\n",
      source: "subagent/end",
      stopReason: "completed",
      actor: "system:results",
    });
    const beforeEvents = readEvents(s.root).length;
    assert.throws(
      () => transition(s.root, s.goal, "review", { actor: "agent:exec" }),
      (e: unknown) => e instanceof GraphError
        && /拒绝进入 review/.test((e as Error).message)
        && /report_sections/.test((e as Error).message)
        && /缺项/.test((e as Error).message),
      "缺必填结果段必须被明确拒绝并点名缺项",
    );
    assert.equal(statusOf(s), "in_progress", "拒绝后目标状态必须不变");
    assert.equal(readEvents(s.root).length, beforeEvents, "拒绝不得追加任何事件（零副作用）");
    assert.deepEqual(acceptanceGoals(s.root), [], "被拒后不得进入负责人裁决队列");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});

test("g-753：planning 不能直接 review；报错给出合法下一步且状态不变", () => {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g753-planning-"));
  const root = join(ws, ".dsh-graph");
  try {
    init(root);
    const goal = createGoal(root, { title: "g753 planning", version: "v-t", actor: "human:gui" });
    setCriteria(root, goal, ["判据 1：planning 不可直达 review"], "human:gui");
    const file = findGoalFile(root, goal);
    assert.equal(String(loadGoal(file).meta.status), "planning");
    assert.throws(
      () => transition(root, goal, "review", { actor: "agent:exec" }),
      (e: unknown) => e instanceof GraphError
        && /非法迁移：planning → review/.test((e as Error).message)
        && /in_progress/.test((e as Error).message)
        && /review/.test((e as Error).message),
      "状态机仍拒绝 planning→review，但给出合法下一步",
    );
    assert.equal(String(loadGoal(file).meta.status), "planning", "拒绝后状态不变");
    // 合法路径仍可用：planning → in_progress（判据已确认）。
    transition(root, goal, "in_progress", { actor: "agent:exec" });
    assert.equal(String(loadGoal(file).meta.status), "in_progress");
    assert.match(reviewSubmitNextStep(root, goal) ?? "", /graph_transition\(goal="g-001", to="review"\)/);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("g-753：完成态汇报、补写结果、评论在未进入 review 时返回只读 next_step", () => {
  const s = setup("hints");
  try {
    // 核心汇报：只有 state=done 才提示；working 不提示（不制造噪音）。
    reportStatus(s.root, s.goal, s.attempt, "仍在实现", "agent:exec", "working");
    assert.equal(reviewSubmitNextStep(s.root, s.goal)?.includes("graph_transition"), true);
    // 写模式工具（外部/MCP 入口）同样返回 next_step，且不自动迁移。
    const writeResults = WRITE_MODE_COMMANDS.find((c) => c.name === "graph_write_results");
    const addComment = WRITE_MODE_COMMANDS.find((c) => c.name === "graph_add_comment");
    assert.ok(writeResults && addComment);
    const wr = writeResults!.run({ graphRoot: s.root } as any, {
      goal: s.goal,
      attempt: s.attempt,
      text: `本轮完成。\n\n${FULL_REPORT}`,
    }) as Record<string, unknown>;
    assert.match(String(wr.next_step ?? ""), /to="review"/, "补写结果后返回 review 下一步");
    assert.equal(statusOf(s), "in_progress", "next_step 不自动迁移");

    const ac = addComment!.run({ graphRoot: s.root } as any, {
      goal: s.goal,
      text: "交付证据：已提交 review，待负责人裁决。",
    }) as Record<string, unknown>;
    assert.match(String(ac.next_step ?? ""), /to="review"/, "证据评论同样返回 review 下一步");
    assert.equal(statusOf(s), "in_progress", "证据评论不自动迁移");
  } finally {
    rmSync(s.ws, { recursive: true, force: true });
  }
});
