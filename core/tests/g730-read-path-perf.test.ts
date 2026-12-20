/**
 * g-730：v1.6.0-alpha.2 之后读取路径性能修复的确定性回归。
 *
 * 断言面不依赖计时/sleep，全部走真实读取入口：
 *  1. readEvents 同一 root 文件未变只读文件一次；追加/改写/删除/重建后立即可见，
 *     坏行与截断末行跳过计数与 readEventsCorrupted 口径不变；
 *  2. versionGoals/backlogGoals/goalDetail 读取一大票版本/目标时，事件文件只读一次，
 *     versions 目录不被每个目标/attempt 重新扫描；
 *  3. attemptObservation 命中调用方 goalFile/事件快照，不再为每个目标全量重扫；
 *  4. 无冻结候选的 attempt 重复读取复用 git rev-parse 结果；HEAD 变化（外部提交）后立即刷新。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { init, createGoal, moveGoal, setCriteria, startAttempt, findGoalFile, loadGoal, saveGoal, versionGoals, backlogGoals, goalDetail, attemptObservation, postponeGoal } from "../ops.ts";
import { readEvents, readEventsSkipped, readEventsCorrupted, appendEvent } from "../events.ts";

function freshRoot(tag: string) {
  const ws = fs.mkdtempSync(join(tmpdir(), `dsh-graph-g730-${tag}-`));
  const root = join(ws, ".dsh-graph");
  init(root);
  return { ws, root, cleanup: () => { try { fs.rmSync(ws, { recursive: true, force: true }); } catch {} } };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function makeVersionGoal(root: string, title: string, version: string): string {
  const id = createGoal(root, { title, actor: "human:gui" });
  moveGoal(root, id, { to: "version", version, actor: "human:gui" });
  setCriteria(root, id, ["判据 1：读取路径性能 ✅已验"], "human:gui");
  return id;
}

test("g730 判据 4：readEvents 未变化只读一次；写后立即可见，坏行/截断跳过语义保持", () => {
  const { ws, root, cleanup } = freshRoot("events");
  const file = join(root, "events.jsonl");
  try {
    const origRead = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = ((p: any, ...args: any[]) => {
      if (String(p) === file) reads += 1;
      return (origRead as (...a: any[]) => any).call(fs, p, ...args);
    }) as typeof fs.readFileSync;
    syncBuiltinESMExports();
    try {
      const first = readEvents(root);
      const second = readEvents(root);
      assert.equal(reads, 1, "同一 root 文件未变时不得重复 readFileSync");
      assert.deepEqual(second, first);
      // 返回值是数组浅拷贝：调用方 reverse 不得污染缓存顺序
      const mutable = readEvents(root);
      mutable.reverse();
      assert.deepEqual(readEvents(root), first, "调用方修改返回数组不得改变缓存内容");
      assert.equal(reads, 1, "缓存命中不得因数组拷贝而重读文件");

      // 追加可见
      appendEvent(root, { actor: "test", event: "goal.created", goal: "g-new", details: {} });
      const afterAppend = readEvents(root);
      assert.equal(afterAppend.length, first.length + 1);
      assert.ok(afterAppend.some((e) => e.goal === "g-new"));
      assert.ok(reads >= 2, "追加后必须重新读取文件");

      // 直接改写（含坏行 + 截断末行）立即可见
      const goodA = JSON.stringify({ ts: "2026-01-01T00:00:00+08:00", actor: "a", event: "goal.created", goal: "g-a", details: {} });
      const goodB = JSON.stringify({ ts: "2026-01-01T00:00:01+08:00", actor: "a", event: "goal.created", goal: "g-b", details: {} });
      const truncated = JSON.stringify({ ts: "2026-01-01T00:00:02+08:00", actor: "a", event: "goal.created", goal: "g-c", details: {} }).slice(0, -5);
      fs.writeFileSync(file, `${goodA}\nnot-json\n${goodB}\n${truncated}`, "utf8");
      const dirty = readEvents(root);
      assert.equal(dirty.length, 2, "坏行与截断末行都跳过，其余事件照常读出");
      assert.deepEqual(dirty.map((e) => e.goal), ["g-a", "g-b"]);
      assert.equal(readEventsSkipped(root), 2);
      assert.equal(readEventsCorrupted(root), true);

      // 修复后跳过计数归零（同一份解析口径）
      fs.writeFileSync(file, `${goodA}\n`, "utf8");
      const clean = readEvents(root);
      assert.equal(clean.length, 1);
      assert.equal(readEventsSkipped(root), 0);
      assert.equal(readEventsCorrupted(root), false);

      // 删除 -> 空数组；重建 -> 立即可见
      fs.unlinkSync(file);
      assert.deepEqual(readEvents(root), []);
      fs.writeFileSync(file, `${goodA}\n${goodB}\n`, "utf8");
      assert.equal(readEvents(root).length, 2);
    } finally {
      fs.readFileSync = origRead;
      syncBuiltinESMExports();
    }
  } finally {
    cleanup();
  }
});

test("g730 判据 1/2/5：versionGoals 读多版本多目标不再按目标重扫版本目录或重读事件", () => {
  const { root, cleanup } = freshRoot("version");
  try {
    const targets: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const id = makeVersionGoal(root, `目标 ${i}`, "v-target");
      startAttempt(root, id, { executor: "agent:exec", actor: "human:gui", worktree: false });
      targets.push(id);
    }
    const noise: string[] = [];
    for (let i = 0; i < 20; i += 1) noise.push(makeVersionGoal(root, `噪声 ${i}`, "v-noise"));
    const noiseFiles = noise.map((id) => findGoalFile(root, id));
    const eventsFile = join(root, "events.jsonl");
    const versionsDir = join(root, "versions");

    const origRead = fs.readFileSync;
    const origReaddir = fs.readdirSync;
    let eventReads = 0;
    let versionDirScans = 0;
    const noiseReads = new Map<string, number>();
    for (const f of noiseFiles) noiseReads.set(f, 0);
    fs.readFileSync = ((p: any, ...args: any[]) => {
      const s = String(p);
      if (s === eventsFile) eventReads += 1;
      if (noiseReads.has(s)) noiseReads.set(s, (noiseReads.get(s) ?? 0) + 1);
      return (origRead as (...a: any[]) => any).call(fs, p, ...args);
    }) as typeof fs.readFileSync;
    fs.readdirSync = ((p: any, ...args: any[]) => {
      if (String(p) === versionsDir) versionDirScans += 1;
      return (origReaddir as (...a: any[]) => any).call(fs, p, ...args);
    }) as typeof fs.readdirSync;
    syncBuiltinESMExports();
    try {
      const items = versionGoals(root, "v-target");
      assert.equal(items.length, 3);
      assert.ok(items.every((it) => it.observation !== null), "每个目标仍必须带真实观测");
    } finally {
      fs.readFileSync = origRead;
      fs.readdirSync = origReaddir;
      syncBuiltinESMExports();
    }
    assert.equal(eventReads, 1, "事件文件只能读一次，不得随目标数增长");
    assert.equal(versionDirScans, 1, "versions 目录只被全局关系索引扫描一次，不随目标数重扫");
    for (const f of noiseFiles) {
      assert.equal(noiseReads.get(f) ?? 0, 1, `噪声目标 goal.md 只应被关系索引读一次：${f}`);
    }
    assert.equal(targets.length, 3);
  } finally {
    cleanup();
  }
});

test("g730 判据 1/5：backlogGoals 兼容嵌套目录 + attempt，事件只读一次", () => {
  const { root, cleanup } = freshRoot("backlog");
  try {
    for (let i = 0; i < 2; i += 1) {
      const id = createGoal(root, { title: `暂缓 ${i}`, actor: "human:gui" });
      moveGoal(root, id, { to: "standalone", actor: "human:gui" });
      setCriteria(root, id, ["判据 1：读取路径性能 ✅已验"], "human:gui");
      const att = startAttempt(root, id, { executor: "agent:exec", actor: "human:gui", worktree: false });
      const attFile = join(fs.realpathSync(join(root, "goals")), id, "attempts", att, "attempt.md");
      const doc = loadGoal(attFile);
      doc.meta.result = "completed";
      saveGoal(attFile, doc);
      postponeGoal(root, id, { actor: "human:gui", reason: "测试" });
    }
    const eventsFile = join(root, "events.jsonl");
    const origRead = fs.readFileSync;
    let eventReads = 0;
    fs.readFileSync = ((p: any, ...args: any[]) => {
      if (String(p) === eventsFile) eventReads += 1;
      return (origRead as (...a: any[]) => any).call(fs, p, ...args);
    }) as typeof fs.readFileSync;
    syncBuiltinESMExports();
    try {
      const items = backlogGoals(root);
      assert.equal(items.length, 2);
      assert.ok(items.every((it) => it.observation !== null), "嵌套 backlog 目标的 attempt 观测照常呈现");
    } finally {
      fs.readFileSync = origRead;
      syncBuiltinESMExports();
    }
    assert.equal(eventReads, 1, "backlog 读取事件流只解析一次");
  } finally {
    cleanup();
  }
});

test("g730 判据 1/2/5：goalDetail 多 attempt 读取事件一次、不按目标重复扫描版本目录", () => {
  const { root, cleanup } = freshRoot("detail");
  try {
    const goal = makeVersionGoal(root, "详情目标", "v-detail");
    for (let i = 0; i < 3; i += 1) {
      startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui", worktree: false });
    }
    for (let i = 0; i < 12; i += 1) makeVersionGoal(root, `其它 ${i}`, "v-other");
    const eventsFile = join(root, "events.jsonl");
    const versionsDir = join(root, "versions");
    const origRead = fs.readFileSync;
    const origReaddir = fs.readdirSync;
    let eventReads = 0;
    let versionDirScans = 0;
    fs.readFileSync = ((p: any, ...args: any[]) => {
      if (String(p) === eventsFile) eventReads += 1;
      return (origRead as (...a: any[]) => any).call(fs, p, ...args);
    }) as typeof fs.readFileSync;
    fs.readdirSync = ((p: any, ...args: any[]) => {
      if (String(p) === versionsDir) versionDirScans += 1;
      return (origReaddir as (...a: any[]) => any).call(fs, p, ...args);
    }) as typeof fs.readdirSync;
    syncBuiltinESMExports();
    try {
      const detail = goalDetail(root, goal);
      assert.equal(detail.attempts.length, 3);
      assert.ok(detail.attempts.every((a: any) => a.observation && a.observation.activity));
    } finally {
      fs.readFileSync = origRead;
      fs.readdirSync = origReaddir;
      syncBuiltinESMExports();
    }
    assert.equal(eventReads, 1, "详情读取事件流只解析一次（不随 attempt 数增长）");
    assert.ok(versionDirScans <= 1, `详情读取不得按 attempt/目标重扫 versions 目录（实际 ${versionDirScans}）`);
  } finally {
    cleanup();
  }
});

test("g730 判据 3：无冻结候选的 attempt 重复读取不重复起 git；HEAD 外部变化立即刷新", () => {
  const { ws, root, cleanup } = freshRoot("git");
  try {
    const repo = join(ws, "repo");
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.email", "test@example.invalid"]);
    git(repo, ["config", "user.name", "g730-test"]);
    fs.writeFileSync(join(repo, "a.txt"), "l1\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "base"]);
    const base = git(repo, ["rev-parse", "HEAD"]).trim();
    fs.writeFileSync(join(repo, "a.txt"), "l1\nl2\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "c1"]);
    const c1 = git(repo, ["rev-parse", "HEAD"]).trim();
    assert.notEqual(c1, base);

    const goal = createGoal(root, { title: "git 观测", actor: "human:gui" });
    moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
    setCriteria(root, goal, ["判据 1：读取路径性能 ✅已验"], "human:gui");
    const att = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui", baselineCommit: base });
    const attFile = join(fs.realpathSync(join(root, "goals")), goal, "attempts", att, "attempt.md");
    const doc = loadGoal(attFile);
    doc.meta.baseline_commit = base;
    doc.meta.worktree = { path: repo, branch: "g730", head: base };
    saveGoal(attFile, doc);

    const candidateOf = (obs: any): string => {
      const ev = obs.progress.evidence.find((x: any) => x.source === "field:attempt.md#candidate_commit");
      return String(ev?.value ?? "");
    };
    const warm = attemptObservation(root, goal, att);
    assert.ok(candidateOf(warm).startsWith(c1), "首次读取应现场采集执行树 HEAD");

    const binDir = join(ws, "fake-bin");
    fs.mkdirSync(binDir);
    const log = join(ws, "git-calls.log");
    fs.writeFileSync(
      join(binDir, "git"),
      `#!/bin/sh\necho "$@" >> "${log}"\nexit 1\n`,
      { mode: 0o755 },
    );
    const oldPath = process.env.PATH;
    process.env.PATH = `${binDir}:${oldPath ?? ""}`;
    try {
      const again1 = attemptObservation(root, goal, att);
      const again2 = attemptObservation(root, goal, att);
      assert.ok(candidateOf(again1).startsWith(c1));
      assert.ok(candidateOf(again2).startsWith(c1));
      assert.equal(fs.existsSync(log), false, "缓存命中时不得再同步启动 git rev-parse");
    } finally {
      process.env.PATH = oldPath;
    }

    // 外部提交改变 HEAD：缓存必须感知并刷新（不返回旧候选）
    fs.writeFileSync(join(repo, "a.txt"), "l1\nl2\nl3\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "c2"]);
    const c2 = git(repo, ["rev-parse", "HEAD"]).trim();
    assert.notEqual(c2, c1);
    const refreshed = attemptObservation(root, goal, att);
    assert.ok(candidateOf(refreshed).startsWith(c2), "HEAD 变化后必须立即重新读取执行树 HEAD");
  } finally {
    cleanup();
  }
});
