#!/usr/bin/env node
/**
 * g-703 / v1.6.0-G：**大版本端到端认知成本验证（30 目标规模实测）**的可复跑脚本。
 *
 * 目标：用**真实可运行的 30 目标版本**（以及 5 目标对照版本）走真实宿主链路
 * （`apply(ctx)` + 真实工具 + 真实宿主 `subagent/start|end` 回调 + 真实 Git 提交/隔离树），
 * 实测四项指标并证明管理注意力不随执行活动线性增长。
 *
 * ## 真实链路（每一步都是正式入口，不直调纯函数替代动作）
 *
 * - 建目标 / 判据：`graph_create_goal` / `graph_set_criteria`
 * - 派发：`graph_start_attempt`（`worktree:true`，真实建隔离树与分支）
 * - 执行活动：子代理身份（`ex.agent.id = childId`）调用 `graph_report_status`
 * - 收尾：宿主回调 `subagent/start` + 在执行树真实 git commit + `subagent/end`
 * - 进 review：执行子代理身份调用 `graph_transition`（与执行提示词里的收尾动作一致）
 * - 评审：`graph_start_review` + reviewer 子代理宿主 `subagent/start|end`（结论行 PASS）
 * - 增量 / 决策队列：`graph_delta`（游标）/ `graph_decision_center`（只读队列）
 * - 验收：`graph_batch_manage(action:"accept")`（逐目标独立门禁与独立 `batch.authorized`）
 * - 授权负向对照：reviewer 身份调用 accept 被拒；未完成目标在同批被拒且零副作用
 * - 读侧核验：只读 `readEvents` / `loadGoal` / 结果文件解析（不写任何 attempt 元数据）
 *
 * 禁项自检（结构性）：本脚本**不**调用 `createGoal` / `setCriteria` / `transition` /
 * `resolveAccept` / `writeAttemptResults`，**不**写 `attempt.md`，**不**传 `transitionLegal`。
 * 全部状态变更只经宿主注册工具或宿主生命周期回调发生。
 *
 * ## 四项指标
 *
 * 1. 固定管理提示词字节：调用既有 `scripts/measure-execution-prompt.mjs --no-variant --json`，
 *    并与 `docs/execution-prompt-cost-baseline.md`（g-688）冻结数字对比。
 * 2. 主管工具调用次数：按角色（supervisor / executor）与阶段统计真实 `tool.execute` 调用。
 * 3. 用户呈报（协议口径，**不是**真人被打断实测）：口径 = 主管把一次非空决策队列呈报给用户计 1 次，
 *    空队列不计；计数由真实 `graph_decision_center` 读取日志 + harness 呈报记录点核算（非写死常量），
 *    对比「逐项呈报」基线的待决项数（由 `graph_decision_center` 实测 `count`）。
 * 4. 交付报文长度：每个 attempt 的 `results-att-*.md` 机器事实字节/行数，以及执行者自述段字节。
 *
 * ## 用法
 *
 *   bash scripts/build.sh
 *   node scripts/g703-cognitive-cost-validation.mjs                 # 人类可读摘要
 *   node scripts/g703-cognitive-cost-validation.mjs --json          # 机器可读 JSON
 *   node scripts/g703-cognitive-cost-validation.mjs --json --out tmp/g703.json
 *   node scripts/g703-cognitive-cost-validation.mjs --skip-prompt-measure
 *   node scripts/g703-cognitive-cost-validation.mjs --keep          # 保留沙箱便于人工检查
 *
 * 退出码：0 = 全部断言成立；1 = 任一断言失败。
 * 沙箱位于 `<repo>/tmp/g703-validation-<随机>/`，默认在 finally 清理（不触碰真实 `.dsh-graph`）。
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE_COMMIT = "3bd1a9ab42a81cff4e76fd37f5069e8134e998c6";
const PRODUCT_SOURCE_PATHS = ["core", "dsh-graph-host", "prompts", "scripts/build.sh", "package.json"];
const G688_FROZEN = {
  S1: 10671, S2: 13519, S3: 13517, S4: 13671, S5: 14167, S6: 14566, S7: 13626,
};
const G688_FRAMEWORK = {
  S1: 10494, S2: 13191, S3: 13276, S4: 13192, S5: 13638, S6: 13730, S7: 13420,
};
const G688_REPORT_SEGMENT = 1970; // §2.1「交付报文要求」段（固定骨架指令）
const G688_FRAMEWORK_MEDIAN = 97.04;
const G688_FRAMEWORK_RANGE = [94.26, 98.34];

const argv = process.argv.slice(2);
const hasFlag = (f) => argv.includes(f);
const flagValue = (f) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};
const JSON_OUT = hasFlag("--json");
const OUT_FILE = flagValue("--out");
const KEEP = hasFlag("--keep");
const SKIP_PROMPT_MEASURE = hasFlag("--skip-prompt-measure");

const { apply } = await import(join(REPO_ROOT, "dist", "index.js"));
const ops = await import(join(REPO_ROOT, "dist", "core", "ops.js"));
const { readEvents } = await import(join(REPO_ROOT, "dist", "core", "events.js"));
const { parseArchiveBlock } = await import(join(REPO_ROOT, "dist", "core", "domain", "archive.js"));
const { parseLifecycleBlock } = await import(join(REPO_ROOT, "dist", "core", "domain", "lifecycle.js"));
const { parseExecutorReportBlock } = await import(join(REPO_ROOT, "dist", "core", "domain", "report.js"));

/* ============================================================================
 * 断言与统计辅助
 * ========================================================================== */

const checks = [];
function check(condition, id, detail) {
  const ok = Boolean(condition);
  checks.push({ id, ok, detail: detail ?? null });
  if (!ok) throw new Error(`断言失败 [${id}]${detail ? `：${detail}` : ""}`);
}

function sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

/** 与 scripts/measure-execution-prompt.mjs 的 dirDigest 同口径（相对路径 + 内容）。 */
function dirDigest(dir) {
  const h = createHash("sha256");
  const walk = (d, prefix) => {
    for (const name of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(d, name.name);
      const rel = prefix ? `${prefix}/${name.name}` : name.name;
      if (name.isDirectory()) walk(full, rel);
      else {
        h.update(rel);
        h.update("\0");
        h.update(readFileSync(full));
        h.update("\0");
      }
    }
  };
  walk(dir, "");
  return h.digest("hex");
}

function listFilesRecursive(dir, base = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...listFilesRecursive(p, base));
    else out.push(p.slice(base.length + 1));
  }
  return out;
}

function snapshotDir(dir) {
  const out = {};
  for (const rel of listFilesRecursive(dir)) out[rel] = sha256(readFileSync(join(dir, rel)));
  return out;
}

function median(nums) {
  const a = [...nums].sort((x, y) => x - y);
  if (a.length === 0) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

function pct(n) {
  return Number((n * 100).toFixed(2));
}

/* ============================================================================
 * 真实宿主夹具（与 core/tests/g696-real-host-e2e.test.ts 同构）
 * ========================================================================== */

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeSandbox(prefix) {
  const tmpRoot = join(REPO_ROOT, "tmp");
  mkdirSync(tmpRoot, { recursive: true });
  const ws = mkdtempSync(join(tmpRoot, `g703-validation-${prefix}-`));
  execFileSync("git", ["init", "-q", "-b", "main", ws]);
  git(ws, ["config", "user.email", "g703@example.invalid"]);
  git(ws, ["config", "user.name", "g703-validation"]);
  writeFileSync(join(ws, ".gitignore"), ".dsh-graph/\n.worktrees/\n.sessions/\ntmp/\n");
  writeFileSync(join(ws, "README.md"), "# g703 scale sandbox\n");
  git(ws, ["add", "."]);
  git(ws, ["commit", "-qm", "base"]);
  const base = git(ws, ["rev-parse", "HEAD"]);
  const root = join(ws, ".dsh-graph");
  ops.init(root);
  const SUP = "sess-supervisor-g703";
  writeFileSync(join(root, "project.yaml"), `supervisor:\n  session: ${SUP}\n`);
  return { ws, root, base, SUP };
}

function ensureVersionBranch(ws, base, version) {
  const branch = `${version}-test`;
  const exists = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: ws }).status === 0;
  if (!exists) git(ws, ["update-ref", `refs/heads/${branch}`, base]);
  return branch;
}

function realHostHarness(sb) {
  const { ws, root, SUP } = sb;
  const registered = new Map();
  const events = {};
  const activations = [];
  const startedChildren = [];
  let auto = 0;
  let messageSeq = 0;
  const webServer = { register: () => () => {} };
  const ctx = {
    get: (name) => {
      if (name === "webServer") return webServer;
      if (name === "connection") return {};
      if (name === "sandboxPolicy") return { workspaceRoot: ws };
      if (name === "agents") return { get: () => ({ id: "agent-supervisor" }) };
      if (name === "sessionQuery") {
        return {
          observeSession: async () => ({
            projections: { values: { subagentCatalog: startedChildren.map((c) => ({ ...c, mode: "continuable" })) } },
            [Symbol.dispose]: () => {},
          }),
        };
      }
      if (name === "subagents") {
        return {
          list: () => ["spawn"],
          getProvider: () => ({ prepareContinuable: () => {} }),
          startActivation: async (o) => {
            activations.push(o);
            const id = `child-${++auto}`;
            startedChildren.push({ id, label: String(o?.label ?? "") });
            return { childId: id, parentSessionId: SUP };
          },
          sendMessage: async () => `message-${++messageSeq}`,
          interruptByParent: () => {},
        };
      }
      return undefined;
    },
    effect: (fn) => fn(),
    webServer,
    tools: {
      register: (def) => {
        registered.set(def.name, def);
        return () => {};
      },
      get: () => ({}),
      restrict: () => () => {},
    },
    on: (name, fn) => {
      (events[name] = events[name] ?? []).push(fn);
      return () => {};
    },
  };
  apply(ctx, { root });

  /** 角色化执行上下文：supervisor 使用 project.yaml 登记的主管会话身份。 */
  const execContextFor = (role, id) => ({
    agent: {
      id: role === "supervisor" ? "supervisor-agent" : id,
      session: {
        // 真实子代理 session 的 header 带 parentSession（当前主管会话）；supervisor 身份保持 id === SUP。
        header: role === "supervisor" ? { cwd: ws } : { cwd: ws, parentSession: SUP },
        id: role === "supervisor" ? SUP : id,
      },
    },
    signal: new AbortController().signal,
  });
  const supervisorCtx = execContextFor("supervisor");
  const childCtxFor = (id) => execContextFor("child", id);

  const calls = { supervisor: {}, executor: {}, unknown: {} };
  const decisionCenterReads = [];
  const userPresentationRecords = [];
  let decisionReadSeq = 0;
  const record = (bucket, name) => {
    calls[bucket][name] = (calls[bucket][name] ?? 0) + 1;
  };
  const call = async (role, name, args, ctxOverride) => {
    const t = registered.get(name);
    if (!t) throw new Error(`工具未注册：${name}`);
    record(role, name);
    const ex = ctxOverride ?? (role === "supervisor" ? supervisorCtx : childCtxFor(args?.__childId ?? "child"));
    const result = await t.execute(args, ex);
    if (name === "graph_decision_center") {
      decisionCenterReads.push({
        seq: ++decisionReadSeq,
        stage: null,
        caller: role,
        count: Number(result?.count),
        empty: result?.empty === true,
      });
    }
    return result;
  };
  const callDecisionCenter = async (stage) => {
    const result = await call("supervisor", "graph_decision_center", {});
    const read = decisionCenterReads[decisionCenterReads.length - 1];
    read.stage = stage;
    return { result, read };
  };
  /** 协议呈报记录点：主管把非空决策队列呈报给用户时调用；空队列不呈报、不记录。 */
  const presentDecisionQueue = (read) => {
    if (!(Number(read?.count) > 0)) return null;
    const rec = {
      seq: userPresentationRecords.length + 1,
      stage: read.stage,
      read_seq: read.seq,
      count: Number(read.count),
    };
    userPresentationRecords.push(rec);
    return rec;
  };
  const callChild = async (childId, name, args) => {
    const t = registered.get(name);
    if (!t) throw new Error(`工具未注册：${name}`);
    record("executor", name);
    return await t.execute(args, childCtxFor(childId));
  };
  const emit = (name, info) => {
    const fns = events[name] ?? [];
    if (fns.length === 0) throw new Error(`apply 未登记 ${name} 回调`);
    for (const fn of fns) fn(info);
  };

  return {
    ...sb,
    registered,
    calls,
    call,
    callChild,
    callDecisionCenter,
    presentDecisionQueue,
    decisionCenterReads,
    userPresentationRecords,
    emit,
    supervisorCtx,
    childCtxFor,
    activations,
    startedChildren,
  };
}

let runSeq = 0;
const nextRunId = () => `run-${++runSeq}`;

function commitGoalFile(wtPath, name, content, message) {
  writeFileSync(join(wtPath, name), content);
  git(wtPath, ["add", "."]);
  git(wtPath, ["commit", "-qm", message]);
  return git(wtPath, ["rev-parse", "HEAD"]);
}

function sumCalls(calls) {
  return Object.values(calls).reduce((a, b) => a + b, 0);
}

/* ============================================================================
 * 协议口径「用户呈报」核算（唯一真源 = 实际运行记录）
 * ========================================================================== */

/**
 * 协议定义下向用户呈报非空决策队列的计数（**不是**真人被打断实测）：
 * - reads：实际发生的每次主管 `graph_decision_center` 调用及其返回 count（真实工具入口自动记录）；
 * - records：每次协议呈报非空决策队列的真实记录（harness `presentDecisionQueue` 记录点）；
 * - reportedTotal：报告声称的总数（应来自本核算；传入常量或漏计会被判红）。
 *
 * 核算成立条件：每条非空读取恰有一条呈报记录；空队列读取不得被呈报；呈报记录 count 与读取一致；
 * 记录数 === 非空读取数 === 报告总数。违反任一条件 `ok=false`。
 */
function accountPresentations(reads, records, reportedTotal) {
  const errors = [];
  const nonEmptyReads = reads.filter((r) => Number(r.count) > 0);
  const emptyReads = reads.filter((r) => !(Number(r.count) > 0));
  const readBySeq = new Map(reads.map((r) => [r.seq, r]));
  const presentedSeqs = new Set();
  for (const rec of records) {
    const read = readBySeq.get(rec.read_seq);
    if (!read) {
      errors.push(`presentation record ${rec.seq} references unknown read ${rec.read_seq}`);
      continue;
    }
    if (!(Number(read.count) > 0)) {
      errors.push(`presentation record ${rec.seq} presents empty/non-positive read ${read.seq}`);
    }
    if (presentedSeqs.has(rec.read_seq)) {
      errors.push(`read ${rec.read_seq} presented more than once`);
    }
    presentedSeqs.add(rec.read_seq);
    if (Number(rec.count) !== Number(read.count)) {
      errors.push(`presentation record ${rec.seq} count ${rec.count} != read count ${read.count}`);
    }
  }
  for (const read of nonEmptyReads) {
    if (!presentedSeqs.has(read.seq)) {
      errors.push(`non-empty read ${read.seq} (count=${read.count}) was not presented`);
    }
  }
  const measured = records.length;
  if (nonEmptyReads.length !== measured) {
    errors.push(`non-empty reads ${nonEmptyReads.length} != presentation records ${measured}`);
  }
  if (reportedTotal !== undefined && reportedTotal !== measured) {
    errors.push(`reported total ${reportedTotal} != measured presentations ${measured}`);
  }
  return {
    ok: errors.length === 0,
    errors,
    measured,
    read_count: reads.length,
    non_empty_read_count: nonEmptyReads.length,
    empty_read_count: emptyReads.length,
    presented_read_count: presentedSeqs.size,
  };
}

/* ============================================================================
 * 场景：N 目标版本端到端（真实链路）
 * ========================================================================== */

async function runScaleScenario(n, statusRounds = 3) {
  const version = `v160-scale-${n}`;
  const sb = makeSandbox(`scale-${n}`);
  const h = realHostHarness(sb);
  const { root, ws, base } = h;
  ensureVersionBranch(ws, base, version);

  const goals = [];
  try {
    // ① 编写阶段：建目标 + 登记判据（真实工具）
    for (let i = 1; i <= n; i += 1) {
      const nn = String(i).padStart(2, "0");
      const created = await h.call("supervisor", "graph_create_goal", {
        title: `${version} 目标 ${nn}：生成 goal-${nn}.txt`,
        version,
        type: "task",
      });
      const goal = created.goal;
      await h.call("supervisor", "graph_set_criteria", {
        goal,
        criteria: [`候选提交新增 goal-${nn}.txt 且内容为 token-${nn}，评审结论 PASS ✅已验`],
      });
      goals.push({ goal, nn, fileName: `goal-${nn}.txt`, token: `token-${nn}` });
    }
    const authoringCalls = sumCalls(h.calls.supervisor);

    // ② 首次基线增量：主管看到可派发目标
    const baseDelta = await h.call("supervisor", "graph_delta", {});
    check(baseDelta.ok === true && baseDelta.mode === "baseline", `${version}.delta.baseline`, baseDelta.mode);
    check(baseDelta.total_goals === n, `${version}.delta.total`, String(baseDelta.total_goals));
    check(
      baseDelta.dispatchable.length === n && baseDelta.dispatchable.every((x) => goals.some((g) => g.goal === x.goal)),
      `${version}.delta.dispatchable`,
      `dispatchable=${baseDelta.dispatchable.length}`,
    );
    let cursor = baseDelta.cursor;

    // ③ 派发 N 个目标（隔离树）
    for (const g of goals) {
      const d = await h.call("supervisor", "graph_start_attempt", {
        goal: g.goal,
        attempt_brief: `在仓库根新增 ${g.fileName}，内容为 ${g.token}，验证后提交。`,
        worktree: true,
      });
      check(Boolean(d.attempt && d.child_id), `${g.goal}.dispatch.child`, JSON.stringify({ attempt: d.attempt, child: d.child_id }));
      check(d.isolated === true, `${g.goal}.dispatch.isolated`, String(d.isolated));
      check(d.worktree_created === true, `${g.goal}.dispatch.worktree_created`, String(d.worktree_created));
      check(d.worktree_reused === false, `${g.goal}.dispatch.worktree_reused`, String(d.worktree_reused));
      check(d.baseline_commit === base, `${g.goal}.dispatch.baseline`, `${d.baseline_commit} vs ${base}`);
      const wtPath = d.worktree?.path;
      check(typeof wtPath === "string" && wtPath.length > 0 && wtPath !== ws, `${g.goal}.dispatch.worktree_path`, String(wtPath));
      g.attempt = d.attempt;
      g.childId = d.child_id;
      g.worktreePath = wtPath;
      g.worktreeBranch = d.worktree?.branch ?? null;
      g.runId = nextRunId();

      // 执行子代理开工（宿主 subagent/start）+ 真实提交
      h.emit("subagent/start", { id: g.childId, runId: g.runId, local: true });
      g.candidate = commitGoalFile(wtPath, g.fileName, `${g.token}\n`, `${version} ${g.goal} ${g.fileName}`);
    }

    // ④ 执行活动轮：子代理逐轮汇报（真实 graph_report_status），主管只读增量 + 决策队列
    const roundStats = [];
    for (let r = 1; r <= statusRounds; r += 1) {
      for (const g of goals) {
        await h.callChild(g.childId, "graph_report_status", {
          goal: g.goal,
          attempt: g.attempt,
          status: `第 ${r}/${statusRounds} 轮执行中`,
          state: "working",
        });
      }
      const dlt = await h.call("supervisor", "graph_delta", { cursor });
      cursor = dlt.cursor;
      check(dlt.ok === true && dlt.mode === "delta", `${version}.round${r}.delta`, String(dlt.mode));
      check(
        dlt.completed.length === 0 && dlt.blocked.length === 0 && dlt.decision.length === 0 && dlt.dispatchable.length === 0,
        `${version}.round${r}.delta.no_actionable`,
        JSON.stringify({ completed: dlt.completed.length, blocked: dlt.blocked.length, decision: dlt.decision.length, dispatchable: dlt.dispatchable.length }),
      );
      check(dlt.normal.count === n, `${version}.round${r}.delta.normal`, String(dlt.normal.count));
      check(dlt.events.pending >= n, `${version}.round${r}.delta.pending`, String(dlt.events.pending));

      const dcRead = await h.callDecisionCenter(`round-${r}`);
      const dc = dcRead.result;
      h.presentDecisionQueue(dcRead.read);
      check(dc.ok === true && dc.count === 0 && dc.empty === true, `${version}.round${r}.decision.empty`, JSON.stringify({ count: dc.count, empty: dc.empty }));
      check(dc.normal.goals === n, `${version}.round${r}.decision.normal`, String(dc.normal.goals));
      roundStats.push({
        round: r,
        status_reports: n,
        delta_pending_events: dlt.events.pending,
        delta_items: 0,
        delta_normal: dlt.normal.count,
        decision_items: dc.count,
        user_presentations: h.userPresentationRecords.filter((p) => p.stage === `round-${r}`).length,
      });
    }

    // ⑤ 执行子代理收尾：各子代理自行迁 review（执行提示词的收尾动作），随后宿主 subagent/end 收尾
    for (const g of goals) {
      await h.callChild(g.childId, "graph_transition", { goal: g.goal, to: "review" });
      const report = `已新增 ${g.fileName}（内容 ${g.token}）并通过验证，无已知残余风险。`;
      g.report = report;
      h.emit("subagent/end", {
        id: g.childId,
        runId: g.runId,
        local: true,
        stopReason: "completed",
        lastAssistantMessage: [{ type: "text", text: report }],
      });
    }

    // ⑥ 主管用增量看到「新完成（等待评审）」
    const afterExec = await h.call("supervisor", "graph_delta", { cursor });
    cursor = afterExec.cursor;
    check(afterExec.mode === "delta", `${version}.after_exec.delta_mode`, String(afterExec.mode));
    const completedGoals = new Set(afterExec.completed.map((i) => i.goal));
    check(
      afterExec.completed.length === n && goals.every((g) => completedGoals.has(g.goal)),
      `${version}.after_exec.completed`,
      `completed=${afterExec.completed.length}/${n}`,
    );
    check(afterExec.completed.every((i) => i.status === "review" && i.kind === "review"), `${version}.after_exec.kind`, "all review");
    check(afterExec.blocked.length === 0 && afterExec.decision.length === 0, `${version}.after_exec.no_blockers`, "0");

    // ⑦ 评审：逐目标派发 reviewer（真实 graph_start_review），reviewer 子代理收尾给出 PASS
    for (const g of goals) {
      const rv = await h.call("supervisor", "graph_start_review", {
        goal: g.goal,
        attempt: g.attempt,
        candidate_commit: g.candidate,
        baseline_commit: base,
      });
      check(Boolean(rv.review_id && rv.reviewer_child_id), `${g.goal}.review.dispatched`, JSON.stringify({ review_id: rv.review_id, reviewer: rv.reviewer_child_id }));
      check(rv.candidate_sha === g.candidate, `${g.goal}.review.candidate`, `${rv.candidate_sha} vs ${g.candidate}`);
      g.reviewId = rv.review_id;
      g.reviewerChildId = rv.reviewer_child_id;
      const rRun = nextRunId();
      h.emit("subagent/start", { id: g.reviewerChildId, runId: rRun, local: true });
      h.emit("subagent/end", {
        id: g.reviewerChildId,
        runId: rRun,
        local: true,
        stopReason: "completed",
        lastAssistantMessage: [{ type: "text", text: `结论：PASS\n验证：${g.candidate} 含 ${g.fileName} 且内容为 ${g.token}，无阻断。` }],
      });
      const rec = ops.readReviewRecord(root, g.goal, g.reviewId);
      check(rec?.meta?.status === "completed", `${g.goal}.review.status`, String(rec?.meta?.status));
      check(rec?.meta?.conclusion === "PASS", `${g.goal}.review.conclusion`, String(rec?.meta?.conclusion));
      g.reviewConclusion = rec.meta.conclusion;
    }

    // ⑧ 决策中心：一次集中队列；先证明它是只读的（目录快照不变、状态不变）
    const beforeDcSnapshot = snapshotDir(root);
    const dcFinalRead = await h.callDecisionCenter("decision-wave");
    const dcFinal = dcFinalRead.result;
    const afterDcSnapshot = snapshotDir(root);
    check(sha256(JSON.stringify(beforeDcSnapshot)) === sha256(JSON.stringify(afterDcSnapshot)), `${version}.decision_center.read_only`, "graph root unchanged");
    check(dcFinal.ok === true && dcFinal.count === n, `${version}.decision_center.count`, `count=${dcFinal.count}/${n}`);
    check(dcFinal.by_kind.goal_acceptance === n, `${version}.decision_center.kind`, JSON.stringify(dcFinal.by_kind));
    check(
      dcFinal.items.every((it) => it.kind === "goal_acceptance" && it.options.every((o) => o.requires_human === true)),
      `${version}.decision_center.requires_human`,
      "all items require human confirmation",
    );
    // 用户呈报（协议口径，不是真人打断实测）：由 decision_center 读取日志 + 呈报记录点核算；
    // 空队列不呈报、非空队列每次呈报计 1（非写死常量）。
    h.presentDecisionQueue(dcFinalRead.read);
    const presentationAccounting = accountPresentations(h.decisionCenterReads, h.userPresentationRecords);
    check(presentationAccounting.ok, `${version}.presentation.accounting_valid`, JSON.stringify(presentationAccounting.errors));
    check(
      presentationAccounting.read_count === statusRounds + 1 && presentationAccounting.empty_read_count === statusRounds,
      `${version}.presentation.read_log`,
      JSON.stringify({ reads: presentationAccounting.read_count, empty: presentationAccounting.empty_read_count }),
    );
    const userPresentations = presentationAccounting.measured;
    check(
      userPresentations === presentationAccounting.non_empty_read_count,
      `${version}.presentation.non_empty_match`,
      `${userPresentations} vs ${presentationAccounting.non_empty_read_count}`,
    );
    const runtimeRoundPresentations = h.userPresentationRecords.filter((p) => String(p.stage).startsWith("round-")).length;
    const decisionWavePresentations = h.userPresentationRecords.filter((p) => p.stage === "decision-wave").length;
    check(
      userPresentations === runtimeRoundPresentations + decisionWavePresentations,
      `${version}.presentation.stage_breakdown`,
      JSON.stringify({ total: userPresentations, rounds: runtimeRoundPresentations, decision_wave: decisionWavePresentations }),
    );
    const pendingDecisionItems = dcFinal.count;

    // 验收前：全部目标仍为 review（没有被自动交付）
    for (const g of goals) {
      const st = ops.loadGoal(ops.findGoalFile(root, g.goal)).meta.status;
      check(st === "review", `${g.goal}.pre_accept.status`, String(st));
    }

    // ⑨ 批量验收（一次调用逐个目标走同一单目标门禁）
    const batch = await h.call("supervisor", "graph_batch_manage", {
      action: "accept",
      goals: goals.map((g) => g.goal),
      version,
    });
    check(batch.ok === true && batch.all_ok === true && batch.partial === false, `${version}.batch.accept_ok`, JSON.stringify(batch.counts));
    check(batch.counts?.total === n && batch.counts?.succeeded === n && batch.counts?.failed === 0, `${version}.batch.counts`, JSON.stringify(batch.counts));
    const deliveredAt = new Date().toISOString();

    // ⑩ 质量与证据核验（只读）
    const events = readEvents(root);
    const authEvents = events.filter((e) => e.event === "batch.authorized");
    const batchStarted = events.filter((e) => e.event === "batch.started");
    const batchCompleted = events.filter((e) => e.event === "batch.completed");
    check(authEvents.length === n, `${version}.auth.count`, String(authEvents.length));
    check(
      authEvents.every((e) => e.details?.batch_id === batch.batch_id && e.details?.action === "accept" && e.details?.verdict === "accept"),
      `${version}.auth.batch_binding`,
      batch.batch_id,
    );
    check(new Set(authEvents.map((e) => e.goal)).size === n, `${version}.auth.unique_goal`, String(new Set(authEvents.map((e) => e.goal)).size));
    check(new Set(authEvents.map((e) => e.details?.order)).size === n, `${version}.auth.unique_order`, "each goal own order");
    check(batchStarted.length === 1 && batchCompleted.length === 1, `${version}.auth.batch_events`, `${batchStarted.length}/${batchCompleted.length}`);

    const resultStats = [];
    const isolation = [];
    const quality = [];
    for (const g of goals) {
      // 状态 delivered
      const status = ops.loadGoal(ops.findGoalFile(root, g.goal)).meta.status;
      check(status === "delivered", `${g.goal}.final.status`, String(status));

      // 判据满足率：判据文本全部 ✅已验；并且候选提交真实包含判据要求的文件与内容
      const goalDoc = ops.loadGoal(ops.findGoalFile(root, g.goal));
      const criteriaOk = ops.allCriteriaVerified(goalDoc.body);
      const contentAtCandidate = git(ws, ["show", `${g.candidate}:${g.fileName}`]).trim();
      const criterionMet = criteriaOk && contentAtCandidate === g.token;
      check(criterionMet, `${g.goal}.criteria`, JSON.stringify({ criteriaOk, contentAtCandidate }));
      quality.push({ goal: g.goal, delivered: true, criteriaVerified: criteriaOk, criterionContentMatched: contentAtCandidate === g.token });

      // 交付证据完整性：结果文件归档段 reviewable / 无缺口 / 证据已采集组装 / 候选一致
      const goalFile = ops.findGoalFile(root, g.goal);
      const resultsFile = ops.attemptResultsFile(goalFile, g.attempt);
      const resultsText = readFileSync(resultsFile, "utf8");
      const archive = parseArchiveBlock(resultsText);
      const lifecycle = parseLifecycleBlock(resultsText);
      const reportBlock = parseExecutorReportBlock(resultsText);
      check(archive.present === true && archive.state === "reviewable", `${g.goal}.results.archive`, String(archive.state));
      check(Array.isArray(archive.gaps) && archive.gaps.length === 0, `${g.goal}.results.gaps`, JSON.stringify(archive.gaps));
      check(archive.captured === true && archive.assembled === true, `${g.goal}.results.captured_assembled`, JSON.stringify({ captured: archive.captured, assembled: archive.assembled }));
      check(lifecycle.present === true && lifecycle.state?.canEnterReview === true, `${g.goal}.results.lifecycle`, JSON.stringify(lifecycle.state));
      const reportText = ["result", "verification", "risk"]
        .map((k) => (typeof reportBlock.sections?.[k] === "string" ? reportBlock.sections[k] : ""))
        .join("\n")
        .trim();
      check(reportBlock.present === true && reportText.length > 0, `${g.goal}.results.report`, String(reportText.length));
      const bytes = Buffer.byteLength(resultsText);
      const lines = resultsText.split("\n").length;
      const reportBytes = Buffer.byteLength(reportText);
      const authoredBytes = Buffer.byteLength(g.report);
      resultStats.push({ goal: g.goal, bytes, lines, reportBytes, authoredReportBytes: authoredBytes, reportLines: reportText.split("\n").length, source: "subagent/end" });
      g.resultsBytes = bytes;
      g.resultsLines = lines;

      // 工作区隔离：attempt 元数据记录隔离树/分支，主树 HEAD 不变且不含目标文件
      const attFile = join(dirname(goalFile), "attempts", g.attempt, "attempt.md");
      const attMeta = ops.loadGoal(attFile).meta;
      check(attMeta.candidate_commit === g.candidate, `${g.goal}.isolation.candidate`, `${attMeta.candidate_commit} vs ${g.candidate}`);
      check(attMeta.worktree?.path === g.worktreePath, `${g.goal}.isolation.worktree_path`, String(attMeta.worktree?.path));
      check(attMeta.worktree?.branch === g.worktreeBranch, `${g.goal}.isolation.worktree_branch`, String(attMeta.worktree?.branch));
      check(attMeta.worktree?.head === base, `${g.goal}.isolation.anchor`, String(attMeta.worktree?.head));
      check(attMeta.worktree?.path !== ws, `${g.goal}.isolation.not_main`, String(attMeta.worktree?.path));
      check(git(g.worktreePath, ["rev-parse", "HEAD"]) === g.candidate, `${g.goal}.isolation.worktree_head`, "candidate");
      check(!existsSync(join(ws, g.fileName)), `${g.goal}.isolation.main_clean`, `${g.fileName} absent from main workspace`);
      let candidateInMain = false;
      try {
        git(ws, ["merge-base", "--is-ancestor", g.candidate, "main"]);
        candidateInMain = true;
      } catch {
        candidateInMain = false;
      }
      check(candidateInMain === false, `${g.goal}.isolation.not_merged_to_main`, "candidate not ancestor of main");
      isolation.push({
        goal: g.goal,
        isolated: true,
        worktree_created: true,
        worktree_path: g.worktreePath,
        branch: g.worktreeBranch,
        candidate: g.candidate,
      });
    }
    const mainHead = git(ws, ["rev-parse", "HEAD"]);
    check(mainHead === base, `${version}.isolation.main_head`, `${mainHead} vs ${base}`);
    check(new Set(isolation.map((i) => i.worktree_path)).size === n, `${version}.isolation.unique_paths`, String(new Set(isolation.map((i) => i.worktree_path)).size));
    const worktreeList = git(ws, ["worktree", "list", "--porcelain"]);
    check(worktreeList.includes(ws) && (worktreeList.match(/^worktree /gm) ?? []).length === n + 1, `${version}.isolation.worktree_list`, `${(worktreeList.match(/^worktree /gm) ?? []).length} trees`);

    const supervisorCalls = h.calls.supervisor;
    const executorCalls = h.calls.executor;
    const lifecycleCalls = {
      start_attempt: supervisorCalls.graph_start_attempt ?? 0,
      start_review: supervisorCalls.graph_start_review ?? 0,
      total: (supervisorCalls.graph_start_attempt ?? 0) + (supervisorCalls.graph_start_review ?? 0),
    };
    const attentionCalls = {
      graph_delta: supervisorCalls.graph_delta ?? 0,
      graph_decision_center: supervisorCalls.graph_decision_center ?? 0,
      graph_batch_manage: supervisorCalls.graph_batch_manage ?? 0,
    };
    const runtimeCalls = sumCalls(supervisorCalls) - authoringCalls;
    const totalSupervisorCalls = sumCalls(supervisorCalls);
    const totalExecutorCalls = sumCalls(executorCalls);
    const activityStatusReports = n * statusRounds;
    const executorActivityCalls = (executorCalls.graph_report_status ?? 0) + (executorCalls.graph_transition ?? 0);
    check(executorCalls.graph_report_status === activityStatusReports, `${version}.activity.status_reports`, String(executorCalls.graph_report_status));
    check(executorCalls.graph_transition === n, `${version}.activity.transition_review`, String(executorCalls.graph_transition));

    return {
      n,
      version,
      authoring: { create_goal: n, set_criteria: n, calls: authoringCalls },
      supervisor_calls: {
        total: totalSupervisorCalls,
        authoring: authoringCalls,
        runtime: runtimeCalls,
        per_goal_total: Number((totalSupervisorCalls / n).toFixed(3)),
        per_goal_runtime: Number((runtimeCalls / n).toFixed(3)),
        by_tool: supervisorCalls,
        lifecycle_per_goal: lifecycleCalls,
        attention: {
          by_tool: attentionCalls,
          total: sumCalls(attentionCalls),
          per_goal: Number((sumCalls(attentionCalls) / n).toFixed(3)),
          per_activity_event: Number((sumCalls(attentionCalls) / activityStatusReports).toFixed(4)),
        },
      },
      executor_activity: {
        status_rounds: statusRounds,
        status_reports: activityStatusReports,
        transition_review: n,
        executor_tool_calls: totalExecutorCalls,
        executor_activity_calls: executorActivityCalls,
        by_tool: executorCalls,
      },
      rounds: roundStats,
      user_interruptions: {
        protocol:
          "协议口径的用户呈报计数：主管每把一次非空决策队列呈报给用户计 1 次，空队列不计；"
          + "由真实 graph_decision_center 读取日志 + harness presentDecisionQueue 呈报记录点核算；"
          + "这是协议定义下的呈报计数，不是真人被打断实测。逐项呈报基线=同一时刻待决项数。",
        is_human_interruption_measurement: false,
        measured_from: "graph_decision_center read log + harness presentDecisionQueue records",
        runtime_rounds_interruptions: runtimeRoundPresentations,
        decision_wave_presentations: decisionWavePresentations,
        total: userPresentations,
        decision_center_reads: presentationAccounting.read_count,
        non_empty_decision_center_reads: presentationAccounting.non_empty_read_count,
        empty_decision_center_reads: presentationAccounting.empty_read_count,
        presentation_records: h.userPresentationRecords.length,
        presentation_accounting: presentationAccounting,
        pending_decision_items: pendingDecisionItems,
        per_item_baseline: pendingDecisionItems,
        per_goal_total: Number((userPresentations / n).toFixed(3)),
        queue_count: dcFinal.count,
      },
      delivery_report: {
        attempts: n,
        results_bytes: resultStats.map((r) => r.bytes),
        results_lines: resultStats.map((r) => r.lines),
        report_bytes: resultStats.map((r) => r.reportBytes),
        median_results_bytes: median(resultStats.map((r) => r.bytes)),
        min_results_bytes: Math.min(...resultStats.map((r) => r.bytes)),
        max_results_bytes: Math.max(...resultStats.map((r) => r.bytes)),
        median_results_lines: median(resultStats.map((r) => r.lines)),
        median_report_bytes: median(resultStats.map((r) => r.reportBytes)),
        median_authored_report_bytes: median(resultStats.map((r) => r.authoredReportBytes)),
        sample: resultStats[0],
      },
      event_stream: {
        total_events: events.length,
        by_event: Object.fromEntries(
          Object.entries(events.reduce((acc, e) => {
            acc[e.event] = (acc[e.event] ?? 0) + 1;
            return acc;
          }, {})).sort(([a], [b]) => a.localeCompare(b)),
        ),
      },
      quality: {
        delivered: n,
        criteria_satisfied: quality.filter((q) => q.criteriaVerified && q.criterionContentMatched).length,
        criteria_rate: pct(quality.filter((q) => q.criteriaVerified && q.criterionContentMatched).length / n),
        reviews_pass: goals.filter((g) => g.reviewConclusion === "PASS").length,
        results_reviewable_gaps_empty: n,
        batch_authorizations_independent: authEvents.length,
        isolation_ok: isolation.length,
        worktree_created_ok: isolation.length,
        main_head_unchanged: mainHead === base,
        main_clean_of_goal_files: true,
        per_goal: quality,
      },
      deliveredAt,
    };
  } finally {
    if (!KEEP) {
      try {
        rmSync(ws, { recursive: true, force: true });
      } catch { /* 清理尽力而为 */ }
    } else {
      console.error(`[g703] 保留沙箱：${ws}`);
    }
  }
}

/* ============================================================================
 * 授权有效性负向对照场景（独立沙箱，避免干扰规模场景的决策队列计数）
 * ========================================================================== */

async function runAuthorizationProbes() {
  const version = "v160-auth-probe";
  const sb = makeSandbox("auth-probe");
  const h = realHostHarness(sb);
  const { root, ws, base } = h;
  ensureVersionBranch(ws, base, version);
  try {
    const created = [];
    for (let i = 1; i <= 2; i += 1) {
      const nn = String(i).padStart(2, "0");
      const goal = (await h.call("supervisor", "graph_create_goal", {
        title: `${version} 授权探针 ${nn}`,
        version,
        type: "task",
      })).goal;
      await h.call("supervisor", "graph_set_criteria", {
        goal,
        criteria: [`候选提交新增 probe-${nn}.txt 且内容为 probe-${nn} ✅已验`],
      });
      created.push({ goal, nn, fileName: `probe-${nn}.txt`, token: `probe-${nn}` });
    }
    const [valid, pending] = created;

    // valid：完整真实链路到 review（含评审 PASS）
    const d = await h.call("supervisor", "graph_start_attempt", {
      goal: valid.goal,
      attempt_brief: `新增 ${valid.fileName}`,
      worktree: true,
    });
    check(d.attempt && d.child_id && d.isolated === true, "auth-probe.dispatch", JSON.stringify({ attempt: d.attempt, isolated: d.isolated }));
    const runId = nextRunId();
    h.emit("subagent/start", { id: d.child_id, runId, local: true });
    const candidate = commitGoalFile(d.worktree.path, valid.fileName, `${valid.token}\n`, `${version} probe-01`);
    await h.callChild(d.child_id, "graph_transition", { goal: valid.goal, to: "review" });
    h.emit("subagent/end", {
      id: d.child_id,
      runId,
      local: true,
      stopReason: "completed",
      lastAssistantMessage: [{ type: "text", text: `已新增 ${valid.fileName}，验证通过，无残余风险。` }],
    });
    const rv = await h.call("supervisor", "graph_start_review", {
      goal: valid.goal,
      attempt: d.attempt,
      candidate_commit: candidate,
      baseline_commit: base,
    });
    const rRun = nextRunId();
    h.emit("subagent/start", { id: rv.reviewer_child_id, runId: rRun, local: true });
    h.emit("subagent/end", {
      id: rv.reviewer_child_id,
      runId: rRun,
      local: true,
      stopReason: "completed",
      lastAssistantMessage: [{ type: "text", text: "结论：PASS\n验证一致，无阻断。" }],
    });

    // 决策队列只读：快照图根全部文件，调用前后逐文件哈希一致
    const snapBefore = snapshotDir(root);
    const dcRead = await h.callDecisionCenter("auth-probe");
    const dc = dcRead.result;
    const snapAfter = snapshotDir(root);
    check(sha256(JSON.stringify(snapBefore)) === sha256(JSON.stringify(snapAfter)), "auth-probe.decision_center.read_only", "graph root unchanged");
    check(dc.count === 1 && dc.items[0].goal === valid.goal && dc.items[0].kind === "goal_acceptance", "auth-probe.decision_center.item", JSON.stringify({ count: dc.count }));
    h.presentDecisionQueue(dcRead.read);
    check(ops.loadGoal(ops.findGoalFile(root, valid.goal)).meta.status === "review", "auth-probe.decision_center.no_auto_accept", "still review");

    // 负向 1：reviewer 身份不得调用验收（真实工具入口）
    const reviewerCtx = h.childCtxFor(rv.reviewer_child_id);
    let reviewerDirectRejected = false;
    let reviewerDirectError = null;
    try {
      await h.registered.get("graph_resolve_accept").execute({ goal: valid.goal, verdict: "accept" }, reviewerCtx);
    } catch (e) {
      reviewerDirectRejected = true;
      reviewerDirectError = String(e?.message ?? e);
    }
    check(reviewerDirectRejected, "auth-probe.reviewer.direct_accept_rejected", reviewerDirectError ?? "accepted unexpectedly");
    let reviewerBatchRejected = false;
    let reviewerBatchError = null;
    try {
      await h.registered.get("graph_batch_manage").execute({ action: "accept", goals: [valid.goal], version }, reviewerCtx);
    } catch (e) {
      reviewerBatchRejected = true;
      reviewerBatchError = String(e?.message ?? e);
    }
    check(reviewerBatchRejected, "auth-probe.reviewer.batch_accept_rejected", reviewerBatchError ?? "accepted unexpectedly");
    check(ops.loadGoal(ops.findGoalFile(root, valid.goal)).meta.status === "review", "auth-probe.reviewer.zero_side_effect", "still review");

    // 负向 2：批量中混入未完成目标 ⇒ 合格目标成功、未完成目标被拒且零目标事件/零改动
    check(ops.loadGoal(ops.findGoalFile(root, pending.goal)).meta.status === "planning", "auth-probe.pending.pre_status", "planning");
    const pendingFileBefore = readFileSync(ops.findGoalFile(root, pending.goal), "utf8");
    const pendingEventsBefore = readEvents(root).filter((e) => e.goal === pending.goal).length;
    const batch = await h.call("supervisor", "graph_batch_manage", {
      action: "accept",
      goals: [valid.goal, pending.goal],
      version,
    });
    check(batch.ok === true && batch.partial === true && batch.all_ok === false, "auth-probe.batch.partial", JSON.stringify(batch.counts));
    check(batch.counts?.total === 2 && batch.counts?.succeeded === 1 && batch.counts?.failed === 1, "auth-probe.batch.counts", JSON.stringify(batch.counts));
    const resValid = batch.results.find((r) => r.goal === valid.goal);
    const resPending = batch.results.find((r) => r.goal === pending.goal);
    check(resValid?.ok === true && resValid?.result === "accepted" && resValid?.post_status === "delivered", "auth-probe.batch.valid_ok", JSON.stringify(resValid));
    check(resPending?.ok === false && resPending?.result === "rejected" && resPending?.pre_status === "planning", "auth-probe.batch.pending_rejected", JSON.stringify(resPending));
    check(ops.loadGoal(ops.findGoalFile(root, valid.goal)).meta.status === "delivered", "auth-probe.batch.valid_delivered", "delivered");
    check(ops.loadGoal(ops.findGoalFile(root, pending.goal)).meta.status === "planning", "auth-probe.batch.pending_unchanged", "planning");
    const pendingFileAfter = readFileSync(ops.findGoalFile(root, pending.goal), "utf8");
    const pendingEventsAfter = readEvents(root).filter((e) => e.goal === pending.goal).length;
    check(pendingFileAfter === pendingFileBefore, "auth-probe.batch.pending_file_unchanged", "goal.md byte-identical");
    check(pendingEventsAfter === pendingEventsBefore, "auth-probe.batch.pending_zero_goal_events", `${pendingEventsBefore} -> ${pendingEventsAfter}`);
    const authEvents = readEvents(root).filter((e) => e.event === "batch.authorized");
    check(authEvents.length === 1 && authEvents[0].goal === valid.goal, "auth-probe.batch.independent_auth", JSON.stringify(authEvents.map((e) => e.goal)));
    check(authEvents[0].details?.batch_size === 2 && authEvents[0].details?.order === 1, "auth-probe.batch.auth_details", JSON.stringify(authEvents[0].details));

    return {
      decision_center_read_only: true,
      decision_center_no_auto_accept: true,
      reviewer_direct_accept_rejected: true,
      reviewer_direct_error: reviewerDirectError,
      reviewer_batch_accept_rejected: true,
      reviewer_batch_error: reviewerBatchError,
      batch_partial: { counts: batch.counts, valid: resValid, pending: resPending },
      pending_zero_side_effects: true,
      independent_batch_authorization: authEvents.length,
    };
  } finally {
    if (!KEEP) {
      try {
        rmSync(ws, { recursive: true, force: true });
      } catch { /* 清理尽力而为 */ }
    } else {
      console.error(`[g703] 保留沙箱：${ws}`);
    }
  }
}

/* ============================================================================
 * 用户呈报计数口径探针（全空队列 = 0；多波非空队列 = 实测递增；负向对照）
 * ========================================================================== */

async function runPresentationAccountingProbes() {
  const version = "v160-presentation-probe";
  const sb = makeSandbox("presentation-probe");
  const h = realHostHarness(sb);
  const { root, ws, base } = h;
  ensureVersionBranch(ws, base, version);
  try {
    const goals = [];
    for (let i = 1; i <= 2; i += 1) {
      const nn = String(i).padStart(2, "0");
      const goal = (await h.call("supervisor", "graph_create_goal", {
        title: `${version} 呈报探针 ${nn}`,
        version,
        type: "task",
      })).goal;
      await h.call("supervisor", "graph_set_criteria", {
        goal,
        criteria: [`候选提交新增 pres-${nn}.txt 且内容为 pres-${nn} ✅已验`],
      });
      goals.push({ goal, nn, fileName: `pres-${nn}.txt`, token: `pres-${nn}` });
    }

    // ① 全空队列：目标尚未进入 review，决策中心返回 count=0 ⇒ 呈报计数实测为 0
    const empty0 = await h.callDecisionCenter("probe-empty-0");
    check(
      empty0.result.ok === true && empty0.result.count === 0 && empty0.result.empty === true,
      "presentation-probe.empty.count",
      JSON.stringify({ count: empty0.result.count, empty: empty0.result.empty }),
    );
    h.presentDecisionQueue(empty0.read);
    const emptyOnly = accountPresentations(h.decisionCenterReads, h.userPresentationRecords);
    check(emptyOnly.ok === true, "presentation-probe.empty.accounting_valid", JSON.stringify(emptyOnly.errors));
    check(
      emptyOnly.measured === 0 && emptyOnly.non_empty_read_count === 0 && emptyOnly.empty_read_count === 1,
      "presentation-probe.empty.measured_zero",
      JSON.stringify(emptyOnly),
    );

    // ② 多波非空队列：两个目标先后进入 review，各自读取决策中心并呈报 ⇒ 实测累计 2 次（非常量 1）
    for (const [idx, g] of goals.entries()) {
      const d = await h.call("supervisor", "graph_start_attempt", {
        goal: g.goal,
        attempt_brief: `新增 ${g.fileName}`,
        worktree: true,
      });
      check(
        d.attempt && d.child_id && d.isolated === true,
        `presentation-probe.dispatch.${g.nn}`,
        JSON.stringify({ attempt: d.attempt, isolated: d.isolated }),
      );
      const runId = nextRunId();
      h.emit("subagent/start", { id: d.child_id, runId, local: true });
      const candidate = commitGoalFile(d.worktree.path, g.fileName, `${g.token}\n`, `${version} ${g.nn}`);
      await h.callChild(d.child_id, "graph_transition", { goal: g.goal, to: "review" });
      h.emit("subagent/end", {
        id: d.child_id,
        runId,
        local: true,
        stopReason: "completed",
        lastAssistantMessage: [{ type: "text", text: `已新增 ${g.fileName}，验证通过，无残余风险。` }],
      });
      const rv = await h.call("supervisor", "graph_start_review", {
        goal: g.goal,
        attempt: d.attempt,
        candidate_commit: candidate,
        baseline_commit: base,
      });
      const rRun = nextRunId();
      h.emit("subagent/start", { id: rv.reviewer_child_id, runId: rRun, local: true });
      h.emit("subagent/end", {
        id: rv.reviewer_child_id,
        runId: rRun,
        local: true,
        stopReason: "completed",
        lastAssistantMessage: [{ type: "text", text: "结论：PASS\n验证一致，无阻断。" }],
      });
      const waveSeq = idx + 1;
      const wave = await h.callDecisionCenter(`probe-wave-${waveSeq}`);
      check(
        wave.result.ok === true && wave.result.count === waveSeq && wave.result.empty === false,
        `presentation-probe.wave${waveSeq}.count`,
        JSON.stringify({ count: wave.result.count }),
      );
      const rec = h.presentDecisionQueue(wave.read);
      check(
        rec !== null && rec.read_seq === wave.read.seq && rec.count === waveSeq,
        `presentation-probe.wave${waveSeq}.record`,
        JSON.stringify(rec),
      );
    }
    const multiWave = accountPresentations(h.decisionCenterReads, h.userPresentationRecords);
    check(multiWave.ok === true, "presentation-probe.multi.accounting_valid", JSON.stringify(multiWave.errors));
    check(multiWave.measured === 2, "presentation-probe.multi.measured_two", JSON.stringify(multiWave));
    check(
      multiWave.non_empty_read_count === 2 && multiWave.empty_read_count === 1,
      "presentation-probe.multi.read_breakdown",
      JSON.stringify(multiWave),
    );

    // ③ 负向对照（基于实际记录的可控篡改）：漏计 / 写回常量 / 全空队列报 1 / 空队列被呈报，核算必须判红
    const reads = h.decisionCenterReads;
    const records = h.userPresentationRecords;
    const emptyReads = reads.filter((r) => !(Number(r.count) > 0));
    const negative = {
      missed_record: accountPresentations(reads, records.slice(0, records.length - 1)),
      constant_writeback: accountPresentations(reads, records, 1),
      empty_queue_reported_as_one: accountPresentations(emptyReads, [], 1),
      empty_read_presented: accountPresentations(emptyReads, [
        { seq: 1, stage: "tamper", read_seq: emptyReads[0].seq, count: 0 },
      ]),
    };
    check(
      negative.missed_record.ok === false,
      "presentation-probe.negative.missed_record_red",
      JSON.stringify(negative.missed_record.errors),
    );
    check(
      negative.constant_writeback.ok === false,
      "presentation-probe.negative.constant_writeback_red",
      JSON.stringify(negative.constant_writeback.errors),
    );
    check(
      negative.empty_queue_reported_as_one.ok === false,
      "presentation-probe.negative.empty_queue_constant_red",
      JSON.stringify(negative.empty_queue_reported_as_one.errors),
    );
    check(
      negative.empty_read_presented.ok === false,
      "presentation-probe.negative.empty_read_presented_red",
      JSON.stringify(negative.empty_read_presented.errors),
    );

    return {
      all_empty_measured: emptyOnly.measured,
      multi_wave_measured: multiWave.measured,
      accounting: multiWave,
      records,
      negative_controls: Object.fromEntries(
        Object.entries(negative).map(([k, v]) => [k, { ok: v.ok, errors: v.errors }]),
      ),
      all_negative_controls_red: Object.values(negative).every((v) => v.ok === false),
    };
  } finally {
    if (!KEEP) {
      try {
        rmSync(ws, { recursive: true, force: true });
      } catch { /* 清理尽力而为 */ }
    } else {
      console.error(`[g703] 保留沙箱：${ws}`);
    }
  }
}

/* ============================================================================
 * 固定管理提示词字节（复用既有测量脚本/口径）
 * ========================================================================== */

function runPromptMeasurement() {
  const script = join(REPO_ROOT, "scripts", "measure-execution-prompt.mjs");
  const res = spawnSync(process.execPath, [script, "--no-variant", "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`measure-execution-prompt 失败（exit=${res.status}）：${(res.stderr ?? "").slice(-800)}`);
  }
  const payload = JSON.parse(res.stdout);
  const samples = (payload.samples ?? []).map((s) => {
    const key = String(s.id ?? "").split(" ")[0]; // S1..S7
    const frozen = G688_FROZEN[key] ?? null;
    const frozenFramework = G688_FRAMEWORK[key] ?? null;
    return {
      key,
      id: s.id,
      totalBytes: s.totalBytes,
      frameworkBytes: s.fixedVsVariable?.frameworkBytes ?? null,
      executorBytes: s.fixedVsVariable?.executorBytes ?? null,
      frameworkRatio: s.fixedVsVariable?.frameworkRatio ?? null,
      reportSegmentBytes: s.segments?.report?.bytes ?? null,
      g688TotalBytes: frozen,
      g688FrameworkBytes: frozenFramework,
      totalDeltaBytes: frozen == null ? null : s.totalBytes - frozen,
      totalDeltaPct: frozen == null ? null : pct((s.totalBytes - frozen) / frozen),
      frameworkDeltaBytes: frozenFramework == null ? null : (s.fixedVsVariable?.frameworkBytes ?? 0) - frozenFramework,
    };
  });
  const reportSeg = samples.find((s) => s.key === "S2")?.reportSegmentBytes ?? null;
  return {
    source: "node scripts/measure-execution-prompt.mjs --no-variant --json",
    binding: payload.binding ?? null,
    sourceBinding: payload.sourceBinding ?? null,
    samples,
    g688: {
      frozen_totals: G688_FROZEN,
      frozen_framework: G688_FRAMEWORK,
      framework_median_pct: G688_FRAMEWORK_MEDIAN,
      framework_range_pct: G688_FRAMEWORK_RANGE,
      report_requirement_segment_bytes: G688_REPORT_SEGMENT,
    },
    report_requirement_segment_bytes: reportSeg,
    report_segment_delta_bytes: reportSeg == null ? null : reportSeg - G688_REPORT_SEGMENT,
    all_samples_increased_vs_g688: samples.every((s) => s.totalDeltaBytes > 0),
    median_total_delta_pct: median(samples.map((s) => s.totalDeltaPct)),
  };
}

/* ============================================================================
 * 主流程
 * ========================================================================== */

async function main() {
  const headCommit = git(REPO_ROOT, ["rev-parse", "HEAD"]);
  let productSourceUnchanged = false;
  let productDiff = "";
  try {
    productDiff = git(REPO_ROOT, ["diff", "--name-only", BASELINE_COMMIT, "--", ...PRODUCT_SOURCE_PATHS]);
    productSourceUnchanged = productDiff === "";
  } catch (e) {
    productDiff = `git diff failed: ${e?.message ?? e}`;
  }
  check(productSourceUnchanged, "binding.product_source_unchanged", productDiff);

  const promptsDigestScope = "dist/prompts/*（按文件名排序后逐个 sha256 串接）";
  const promptsDir = join(REPO_ROOT, "dist", "prompts");
  let promptsDigest = null;
  if (existsSync(promptsDir)) promptsDigest = dirDigest(promptsDir);
  check(promptsDigest !== null, "binding.dist_prompts_present", "dist/prompts missing; run bash scripts/build.sh");

  const promptBytes = SKIP_PROMPT_MEASURE ? null : runPromptMeasurement();
  if (promptBytes?.binding?.promptsDigest) {
    check(promptBytes.binding.promptsDigest === promptsDigest, "binding.prompts_digest_matches_measure", `${promptsDigest} vs ${promptBytes.binding.promptsDigest}`);
  }
  if (promptBytes) {
    check(promptBytes.samples.length === 7, "prompt.samples", String(promptBytes.samples.length));
  }

  const scenario5 = await runScaleScenario(5);
  const scenario30 = await runScaleScenario(30);
  const authProbes = await runAuthorizationProbes();
  const presentationProbes = await runPresentationAccountingProbes();

  // 规模对比结论与断言
  const goalsRatio = 30 / 5;
  const activityRatio = scenario30.executor_activity.executor_activity_calls / scenario5.executor_activity.executor_activity_calls;
  const attentionRatio = scenario30.supervisor_calls.attention.total / scenario5.supervisor_calls.attention.total;
  const runtimeRatio = scenario30.supervisor_calls.runtime / scenario5.supervisor_calls.runtime;
  const totalRatio = scenario30.supervisor_calls.total / scenario5.supervisor_calls.total;
  check(activityRatio === goalsRatio, "scaling.activity_ratio", `${activityRatio} vs ${goalsRatio}`);
  check(attentionRatio === 1, "scaling.attention_constant", `${scenario5.supervisor_calls.attention.total} -> ${scenario30.supervisor_calls.attention.total}`);
  check(runtimeRatio < goalsRatio, "scaling.runtime_sublinear", `${runtimeRatio} < ${goalsRatio}`);
  check(scenario30.supervisor_calls.attention.per_activity_event < scenario5.supervisor_calls.attention.per_activity_event, "scaling.per_activity_decreases", "30-goal per-activity lower than 5-goal");
  check(scenario30.supervisor_calls.attention.per_goal < scenario5.supervisor_calls.attention.per_goal, "scaling.per_goal_decreases", "30-goal per-goal attention lower than 5-goal");
  check(scenario30.user_interruptions.total === scenario5.user_interruptions.total, "scaling.user_interruptions_constant", `${scenario5.user_interruptions.total} -> ${scenario30.user_interruptions.total}`);
  check(
    scenario5.user_interruptions.presentation_accounting.ok === true
      && scenario30.user_interruptions.presentation_accounting.ok === true,
    "scaling.presentation_accounting_valid",
    "5 and 30 goal presentation logs consistent",
  );
  check(
    scenario5.user_interruptions.total === scenario5.user_interruptions.presentation_accounting.measured
      && scenario30.user_interruptions.total === scenario30.user_interruptions.presentation_accounting.measured,
    "scaling.user_interruptions_from_records",
    `${scenario5.user_interruptions.total} / ${scenario30.user_interruptions.total}`,
  );
  check(
    scenario5.user_interruptions.total === scenario5.user_interruptions.non_empty_decision_center_reads
      && scenario30.user_interruptions.total === scenario30.user_interruptions.non_empty_decision_center_reads,
    "scaling.user_interruptions_from_reads",
    `${scenario5.user_interruptions.total} / ${scenario30.user_interruptions.total}`,
  );
  check(
    presentationProbes.all_empty_measured === 0,
    "scaling.presentation_probe_empty_zero",
    String(presentationProbes.all_empty_measured),
  );
  check(
    presentationProbes.multi_wave_measured === 2,
    "scaling.presentation_probe_multi_two",
    String(presentationProbes.multi_wave_measured),
  );
  check(
    presentationProbes.all_negative_controls_red === true,
    "scaling.presentation_probe_negative_controls_red",
    JSON.stringify(presentationProbes.negative_controls),
  );
  check(scenario30.user_interruptions.pending_decision_items === 30, "scaling.decision_items_30", String(scenario30.user_interruptions.pending_decision_items));
  check(scenario5.user_interruptions.pending_decision_items === 5, "scaling.decision_items_5", String(scenario5.user_interruptions.pending_decision_items));
  check(scenario30.quality.criteria_satisfied === 30, "quality.criteria_30", String(scenario30.quality.criteria_satisfied));
  check(scenario30.quality.results_reviewable_gaps_empty === 30, "quality.evidence_30", String(scenario30.quality.results_reviewable_gaps_empty));
  check(scenario30.quality.isolation_ok === 30 && scenario30.quality.main_head_unchanged === true, "quality.isolation_30", "30/30");
  check(scenario30.quality.batch_authorizations_independent === 30, "quality.auth_30", String(scenario30.quality.batch_authorizations_independent));

  const out = {
    generatedBy: "scripts/g703-cognitive-cost-validation.mjs",
    schema: "g703-cognitive-cost-validation/v1",
    binding: {
      baseline_commit: BASELINE_COMMIT,
      head_commit: headCommit,
      product_source_unchanged_vs_baseline: productSourceUnchanged,
      product_source_paths: PRODUCT_SOURCE_PATHS,
      dist_prompts_digest: promptsDigest,
      dist_prompts_digest_scope: promptsDigestScope,
      note: "脚本以 3bd1a9ab42a81cff4e76fd37f5069e8134e998c6（v1.6.0-test 返工后最终集成 SHA，含 g-698/g-699/g-700 返工）为产品源基线；只允许新增验证文档/脚本，核心源/提示词/宿主变更即断言失败。",
    },
    prompt_bytes: promptBytes,
    scenarios: { "5": scenario5, "30": scenario30 },
    scaling: {
      goals_ratio: goalsRatio,
      executor_activity_calls_ratio: activityRatio,
      supervisor_attention_calls_ratio: attentionRatio,
      supervisor_runtime_calls_ratio: runtimeRatio,
      supervisor_total_calls_ratio: totalRatio,
      attention_calls: { "5": scenario5.supervisor_calls.attention.total, "30": scenario30.supervisor_calls.attention.total },
      attention_per_activity_event: {
        "5": scenario5.supervisor_calls.attention.per_activity_event,
        "30": scenario30.supervisor_calls.attention.per_activity_event,
      },
      attention_per_goal: {
        "5": scenario5.supervisor_calls.attention.per_goal,
        "30": scenario30.supervisor_calls.attention.per_goal,
      },
      runtime_calls_per_goal: {
        "5": scenario5.supervisor_calls.per_goal_runtime,
        "30": scenario30.supervisor_calls.per_goal_runtime,
      },
      total_calls_per_goal: {
        "5": scenario5.supervisor_calls.per_goal_total,
        "30": scenario30.supervisor_calls.per_goal_total,
      },
      user_interruptions: { "5": scenario5.user_interruptions.total, "30": scenario30.user_interruptions.total },
      user_interruptions_protocol: "协议定义下的非空决策队列呈报计数（非真人打断实测）；由 graph_decision_center 读取日志 + 呈报记录点核算，不是常量。",
      pending_decision_items_per_item_baseline: {
        "5": scenario5.user_interruptions.per_item_baseline,
        "30": scenario30.user_interruptions.per_item_baseline,
      },
      conclusion:
        `执行活动 5→30 目标线性放大 ${goalsRatio} 倍，主管注意力工具调用（delta/decision_center/batch_manage）两档同为 `
        + `${scenario5.supervisor_calls.attention.total}→${scenario30.supervisor_calls.attention.total} 次（比例 ${attentionRatio}）；`
        + `运行时主管总调用比例 ${runtimeRatio}（=${scenario5.supervisor_calls.runtime}→${scenario30.supervisor_calls.runtime}，含每目标必需的派发 1 + 评审 1 = 2 次/目标），`
        + `每目标/每活动注意力成本随规模下降；协议口径用户呈报次数（非真人打断实测）两档同为 ${scenario5.user_interruptions.total}→${scenario30.user_interruptions.total} 次（决策队列集中呈报，由实际记录核算），`
        + `逐项呈报基线为 ${scenario5.user_interruptions.pending_decision_items}→${scenario30.user_interruptions.pending_decision_items} 项。`,
    },
    authorization_probes: authProbes,
    presentation_probes: presentationProbes,
    assertions: {
      total: checks.length,
      passed: checks.filter((c) => c.ok).length,
      failed: checks.filter((c) => !c.ok).length,
      all_ok: checks.every((c) => c.ok),
    },
    checks,
  };

  if (OUT_FILE) {
    mkdirSync(dirname(resolve(REPO_ROOT, OUT_FILE)), { recursive: true });
    writeFileSync(resolve(REPO_ROOT, OUT_FILE), JSON.stringify(out, null, 2) + "\n");
  }
  if (JSON_OUT) {
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  } else {
    printSummary(out);
  }
}

function printSummary(out) {
  const s5 = out.scenarios["5"];
  const s30 = out.scenarios["30"];
  const lines = [];
  lines.push("g-703 v1.6.0-G 认知成本验证（30 目标规模实测）");
  lines.push(`基线：产品源 ${out.binding.baseline_commit.slice(0, 12)}（与基线 diff 为空：${out.binding.product_source_unchanged_vs_baseline}）`);
  lines.push("");
  if (out.prompt_bytes) {
    lines.push("① 固定管理提示词字节（measure-execution-prompt --no-variant）");
    for (const s of out.prompt_bytes.samples) {
      lines.push(`  ${s.key}: total=${s.totalBytes} (g-688 ${s.g688TotalBytes}, ${s.totalDeltaPct >= 0 ? "+" : ""}${s.totalDeltaPct}%) framework=${s.frameworkBytes} executor=${s.executorBytes}`);
    }
    lines.push(`  交付报文要求段：${out.prompt_bytes.report_requirement_segment_bytes} B（g-688 ${out.prompt_bytes.g688.report_requirement_segment_bytes} B，Δ ${out.prompt_bytes.report_segment_delta_bytes >= 0 ? "+" : ""}${out.prompt_bytes.report_segment_delta_bytes} B）`);
    lines.push("");
  }
  lines.push("② 主管工具调用次数（真实工具入口计数）");
  for (const [label, s] of [["5 目标", s5], ["30 目标", s30]]) {
    lines.push(`  ${label}: total=${s.supervisor_calls.total}（authoring=${s.supervisor_calls.authoring}, runtime=${s.supervisor_calls.runtime}, attention=${s.supervisor_calls.attention.total}）per_goal_total=${s.supervisor_calls.per_goal_total} per_goal_runtime=${s.supervisor_calls.per_goal_runtime}`);
    lines.push(`    by_tool=${JSON.stringify(s.supervisor_calls.by_tool)}`);
  }
  lines.push("");
  lines.push("③ 用户呈报次数（协议口径：非空决策队列呈报，不是真人打断实测；由读取日志+呈报记录核算）");
  for (const [label, s] of [["5 目标", s5], ["30 目标", s30]]) {
    lines.push(`  ${label}: presentations=${s.user_interruptions.total}（执行轮 ${s.user_interruptions.runtime_rounds_interruptions} + 决策队列集中呈报 ${s.user_interruptions.decision_wave_presentations}；决策中心读取 ${s.user_interruptions.decision_center_reads} 次，非空 ${s.user_interruptions.non_empty_decision_center_reads} 次/空 ${s.user_interruptions.empty_decision_center_reads} 次），待决项=${s.user_interruptions.pending_decision_items}，逐项呈报基线=${s.user_interruptions.per_item_baseline}`);
  }
  lines.push(`  负向对照：全空队列实测=${out.presentation_probes.all_empty_measured}，多波非空实测=${out.presentation_probes.multi_wave_measured}，漏计/写回常量/空队列报 1 全判红=${out.presentation_probes.all_negative_controls_red}`);
  lines.push("");
  lines.push("④ 交付报文长度（results-att-*.md）");
  for (const [label, s] of [["5 目标", s5], ["30 目标", s30]]) {
    const d = s.delivery_report;
    lines.push(`  ${label}: results bytes median=${d.median_results_bytes} [${d.min_results_bytes}..${d.max_results_bytes}], lines median=${d.median_results_lines}, report段 median=${d.median_report_bytes} B, 执行者自述 median=${d.median_authored_report_bytes} B`);
  }
  lines.push("");
  lines.push("注意力不线性增长（5→30 目标，6×）");
  const sc = out.scaling;
  lines.push(`  执行活动工具调用比例=${sc.executor_activity_calls_ratio}（6×）`);
  lines.push(`  主管注意力调用=${sc.attention_calls["5"]}→${sc.attention_calls["30"]}（比例 ${sc.supervisor_attention_calls_ratio}）`);
  lines.push(`  主管运行时总调用比例=${sc.supervisor_runtime_calls_ratio}；每目标注意力 ${sc.attention_per_goal["5"]}→${sc.attention_per_goal["30"]}；每活动注意力 ${sc.attention_per_activity_event["5"]}→${sc.attention_per_activity_event["30"]}`);
  lines.push(`  协议口径用户呈报 ${sc.user_interruptions["5"]}→${sc.user_interruptions["30"]}（逐项基线 ${sc.pending_decision_items_per_item_baseline["5"]}→${sc.pending_decision_items_per_item_baseline["30"]}）`);
  lines.push("");
  lines.push("质量约束");
  lines.push(`  判据满足率：30 目标 ${s30.quality.criteria_satisfied}/30（${s30.quality.criteria_rate}%）；5 目标 ${s5.quality.criteria_satisfied}/5`);
  lines.push(`  交付证据：30/30 results reviewable 且缺项为空`);
  lines.push(`  用户授权：30/30 独立 batch.authorized；reviewer 直调验收被拒=${out.authorization_probes.reviewer_direct_accept_rejected}；部分失败隔离=${out.authorization_probes.batch_partial.counts.failed === 1}`);
  lines.push(`  工作区隔离：30/30 worktree_created、主树 HEAD 不变=${s30.quality.main_head_unchanged}`);
  lines.push(`  断言：${out.assertions.passed}/${out.assertions.total} 通过`);
  process.stdout.write(lines.join("\n") + "\n");
}

main().catch((e) => {
  try {
    process.stderr.write(`[g703] 失败：${e?.stack ?? e}\n`);
  } catch { /* ignore */ }
  process.exitCode = 1;
});
