/** v1.4.0：Handoff「生效记录」与「参考路径」必须来自**同一次选择**（单一真源）。
 *
 *  缺陷形态（实测于本目标基线）：注入 prompt 的约束由 `harvestReviewedAttemptHandoffs` 选
 *  （看 status / 四栏完整性 / superseded / 确认时间），而返工参考区的「全文在哪读」由
 *  `reviewedHandoffPath` **二次选择**（有 `handoff.md` 就取它，否则取 `handoffs/hf-*.md` 文件名排序
 *  的最后一个）。两套口径不必相同 ⇒ prompt 里的约束与按路径读到的原文**不是同一份**，
 *  执行者被隐性任务误导（g-705 判据 4 要消灭的正是这种风险）。
 *
 *  判据覆盖：
 *   1. hf-002 已确认 + hf-003 未确认 ⇒ 路径指向 hf-002；
 *   2. 生效记录(单文件)损坏 ⇒ 正文回退到遗留记录，路径同步指向该遗留记录；
 *   3. 返回三元组 {handoff, sourcePath, sourceRevision}，不二次选文件名；
 *   4. 负向对照：路径退回「按文件名排序最后一个」时 1、2 必须变红（见 g711 变异脚本）；
 *   5. 端到端：prompt 里的约束文本与路径指向的原文一致；
 *   6. 零回归：既有 handoff 行为（confirm/覆盖/superseded/预算）不变。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  init,
  createGoal,
  startAttempt,
  recordAttemptHandoff,
  harvestReviewedAttemptHandoffs,
  resolveEffectiveHandoff,
  reviewedHandoffPath,
  findGoalFile,
  formatReviewedAttemptHandoffsSection,
} from "../ops.ts";
import { serializeDoc } from "../model.ts";
import { formatAttemptPrompt } from "../../dist/index.js";

const REPO_TMP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tmp");

function repoTmp(prefix: string): string {
  mkdirSync(REPO_TMP_ROOT, { recursive: true });
  return mkdtempSync(join(REPO_TMP_ROOT, prefix));
}

function withTmp<T>(prefix: string, fn: (ws: string, root: string, goal: string) => T): T {
  const ws = repoTmp(prefix);
  try {
    const root = join(ws, ".dsh-graph");
    init(root);
    const goal = createGoal(root, { title: "handoff-single-source", version: "v-t", actor: "test" });
    startAttempt(root, goal, { executor: "agent:t", actor: "test" });
    return fn(ws, root, goal);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
}

/** 写一条**遗留** `handoffs/hf-*.md`（旧格式：多文件 + supersede 关系）。 */
function writeLegacy(root: string, goal: string, name: string, extra: Record<string, unknown> = {}): string {
  const dir = join(dirname(findGoalFile(root, goal)), "handoffs");
  mkdirSync(dir, { recursive: true });
  const id = name.replace(/\.md$/, "");
  const meta = {
    id,
    goal,
    status: "confirmed",
    source_attempts: ["att-001"],
    confirmed_by: "supervisor:s1",
    confirmed_at: "2026-01-01T00:00:00+08:00",
    revision: 1,
    failures: `${id} 的已核实失败`,
    constraints: `${id} 的返工约束`,
    baseline: `${id} 的推荐基线`,
    verification: `${id} 的验收命令`,
    ...extra,
  };
  const file = join(dir, name);
  writeFileSync(file, serializeDoc({ meta: meta as any, body: `# ${name}` }));
  return file;
}


// ---- 判据 1：hf-002 已确认 + hf-003 未确认 ⇒ 路径指向 hf-002 ----

test("v1.4.0：hf-002 已确认 + hf-003 未确认时，参考路径指向 hf-002（与注入记录同源）", () => {
  withTmp("g711-c1-", (ws, root, goal) => {
    writeLegacy(root, goal, "hf-002.md");
    // hf-003 是**未确认**草稿：内容更新、文件名更大 —— 正是旧口径「排序取最后一个」会误选的诱饵。
    writeLegacy(root, goal, "hf-003.md", { status: "draft", confirmed_at: "2026-02-01T00:00:00+08:00" });

    const eff = resolveEffectiveHandoff(root, goal, ws);
    assert.ok(eff, "必须选出生效记录");
    assert.equal(eff.handoff.id, "hf-002", "生效记录是已确认的 hf-002");
    assert.ok(
      eff.sourcePath?.endsWith("/handoffs/hf-002.md"),
      `参考路径必须指向 hf-002，实际：${eff.sourcePath}`,
    );
    // 与注入约束那条链路同源：两边选出的记录 id 必须一致
    assert.equal(harvestReviewedAttemptHandoffs(root, goal)[0]?.id, eff.handoff.id, "路径与注入记录同一条");
    // 旧口径会选中的诱饵确实存在，证明上面不是「恰好没有别的文件」
    assert.ok(eff.sourcePath?.includes("hf-002"), "不得选到文件名更大的未确认 hf-003");
  });
});

// ---- 判据 2：单文件损坏 ⇒ 正文回退与参考路径一致 ----

test("v1.4.0：生效记录(单文件)损坏时，正文回退到遗留记录且路径同步指向该遗留记录", () => {
  withTmp("g711-c2-", (ws, root, goal) => {
    const legacy = writeLegacy(root, goal, "hf-002.md");
    // 手写损坏的 handoff.md（YAML 无法解析）：正文必须回退，路径不得再指向它。
    writeFileSync(
      join(dirname(findGoalFile(root, goal)), "handoff.md"),
      "---\n{ not: [valid, yaml\n---\n\n@@@ 损坏正文\n",
    );

    const eff = resolveEffectiveHandoff(root, goal, ws);
    assert.ok(eff, "损坏不应导致整体取不到：应回退到遗留记录");
    assert.equal(eff.handoff.id, "hf-002", "正文回退到遗留 hf-002");
    assert.equal(eff.handoff.constraints, "hf-002 的返工约束", "回退的是遗留记录的内容");
    assert.equal(resolve(ws, eff.sourcePath!), resolve(legacy), "参考路径必须同步指向该遗留记录");
    assert.ok(
      !eff.sourcePath!.endsWith("/handoff.md"),
      "路径不得再指向损坏的单文件 handoff.md（旧实现的缺陷形态）",
    );
  });
});

// ---- 判据 3：三元组 {handoff, sourcePath, sourceRevision} ----

test("v1.4.0：resolveEffectiveHandoff 返回三元组，且 revision 取自原文文件而非另行推断", () => {
  withTmp("g711-c3-", (ws, root, goal) => {
    writeLegacy(root, goal, "hf-002.md", { revision: 7 });
    const eff = resolveEffectiveHandoff(root, goal, ws);
    assert.ok(eff, "必须选出生效记录");
    assert.deepEqual(Object.keys(eff).sort(), ["handoff", "sourcePath", "sourceRevision"], "恰好三个字段");
    assert.equal(eff.sourceRevision, 7, "revision 来自原文文件（不是硬编码 1）");
    assert.equal(eff.sourceRevision, eff.handoff.revision, "revision 与生效记录同一来源");
    // 路径确实指向那份原文文件（读回来验证字段一致，而非只比字符串）
    const raw = readFileSync(resolve(ws, eff.sourcePath!), "utf8");
    assert.ok(raw.includes("hf-002 的返工约束"), "路径指向的文件正是生效记录的原文");
  });
});

test("v1.4.0：无生效 handoff 时三元组为 null（不编路径）", () => {
  withTmp("g711-c3b-", (ws, root, goal) => {
    assert.equal(resolveEffectiveHandoff(root, goal, ws), null);
    assert.equal(reviewedHandoffPath(root, goal, ws), null);
    assert.deepEqual(harvestReviewedAttemptHandoffs(root, goal), []);
  });
});

test("v1.4.0：reviewedHandoffPath 是三元组的薄封装（同一次选择，不二次挑文件）", () => {
  withTmp("g711-c3c-", (ws, root, goal) => {
    writeLegacy(root, goal, "hf-002.md");
    writeLegacy(root, goal, "hf-003.md", { status: "draft" });
    assert.equal(reviewedHandoffPath(root, goal, ws), resolveEffectiveHandoff(root, goal, ws)!.sourcePath);
  });
});

// ---- 判据 5：端到端 —— prompt 约束文本与路径指向的原文一致 ----

test("v1.4.0 端到端：返工产物里 prompt 的约束文本与 handoff 路径指向的原文逐字一致", () => {
  withTmp("g711-c5-", (ws, root, goal) => {
    const goodFile = writeLegacy(root, goal, "hf-002.md");
    // 诱饵：文件名更大但未确认，内容与 hf-002 **明确不同**（顺序判定即可区分）
    writeLegacy(root, goal, "hf-003.md", {
      status: "draft",
      constraints: "hf-003 的返工约束——绝不会被注入",
    });

    const eff = resolveEffectiveHandoff(root, goal, ws);
    assert.ok(eff && eff.sourcePath, "必须有生效记录与路径");

    // 与真实派发同一形状：约束段由 core 渲染，结构化字段与路径取自同一个三元组
    const handoffSection = formatReviewedAttemptHandoffsSection(root, goal, undefined, [eff.handoff], "zh");
    const prompt = formatAttemptPrompt({
      goal,
      attempt: "att-002",
      goalRel: relative(ws, findGoalFile(root, goal)),
      attemptBrief: "返工：按已确认约束修复。",
      taskType: "fix",
      baselineCommit: "daba5ead09eee8c8a493c251026c9275ea0e9e8b",
      acceptanceItems: ["约束一致"],
      handoffSection,
      handoffFields: {
        baseline: eff.handoff.baseline,
        failures: eff.handoff.failures,
        constraints: eff.handoff.constraints,
        verification: eff.handoff.verification,
        sourceAttempts: eff.handoff.source_attempts,
        sourcePath: eff.sourcePath,
      },
      targetContext: "## 目标描述\n返工。\n\n## 质量判据\n1. 约束一致",
      // 返工形态（真实派发由 executionConditions 判定；此处显式开启以渲染「可选参考资料」区）
      executionConditions: ["rework"],
    });

    // prompt 里出现了该路径（返工参考区）
    const relPath = eff.sourcePath!;
    assert.ok(prompt.includes(relPath), `prompt 必须给出 handoff 原文路径：${relPath}`);
    // 该路径指向的原文，其约束文本与 prompt 注入的约束**逐字一致**
    const sourceRaw = readFileSync(resolve(ws, eff.sourcePath), "utf8");
    assert.ok(sourceRaw.includes(eff.handoff.constraints), "原文文件含被注入的约束文本");
    assert.ok(prompt.includes(eff.handoff.constraints), "prompt 注入的约束文本");
    assert.ok(!prompt.includes("hf-003 的返工约束"), "未确认记录的内容不得出现在 prompt 里");
    assert.equal(resolve(ws, eff.sourcePath), resolve(goodFile), "路径指向的就是那份原文");
  });
});

// ---- 判据 6：零回归 —— 既有 handoff 行为不变 ----

test("v1.4.0 零回归：已确认 handoff 的常规路径（单文件优先、覆盖递增、预算）行为不变", () => {
  withTmp("g711-c6-", (ws, root, goal) => {
    // 只有遗留目录时，遗留记录仍可读（旧契约）
    writeLegacy(root, goal, "hf-002.md");
    assert.equal(harvestReviewedAttemptHandoffs(root, goal)[0]?.id, "hf-002", "遗留记录仍可读");

    // 登记单文件 handoff（应优先于遗留）
    recordAttemptHandoff(root, goal, {
      source_attempts: ["att-001"],
      failures: "单文件失败",
      constraints: "单文件约束",
      baseline: "单文件基线",
      verification: "单文件验收",
      confirmed_by: "supervisor:s1",
      actor: "supervisor:s1",
    });
    const eff = resolveEffectiveHandoff(root, goal, ws)!;
    assert.equal(eff.handoff.constraints, "单文件约束", "单文件优先于遗留目录");
    assert.ok(eff.sourcePath!.endsWith("/handoff.md"), "路径指向单文件");
    assert.equal(eff.sourceRevision, 1, "首次登记 revision=1");

    // 覆盖写：revision 递增，路径不变（同一个真源文件）
    recordAttemptHandoff(root, goal, {
      source_attempts: ["att-001"],
      failures: "新失败",
      constraints: "新约束",
      baseline: "新基线",
      verification: "新验收",
      confirmed_by: "supervisor:s1",
      actor: "supervisor:s1",
    });
    const eff2 = resolveEffectiveHandoff(root, goal, ws)!;
    assert.equal(eff2.sourceRevision, 2, "覆盖后 revision 递增");
    assert.equal(eff2.sourcePath, eff.sourcePath, "真源文件不变");
    assert.equal(eff2.handoff.constraints, "新约束");
  });
});

test("v1.4.0 零回归：g-240 失败栏预算在约束段仍生效（截断提示与完整约束并存）", () => {
  withTmp("g711-c6b-", (ws, root, goal) => {
    const longFailures = "详尽的已核实失败追踪。".repeat(200);
    recordAttemptHandoff(root, goal, {
      source_attempts: ["att-001"],
      failures: longFailures,
      constraints: "约束必须完整",
      baseline: "基线必须完整",
      verification: "验收必须完整",
      confirmed_by: "supervisor:s1",
      actor: "supervisor:s1",
    });
    const section = formatReviewedAttemptHandoffsSection(root, goal, { maxFailuresChars: 100 });
    assert.ok(section.includes("已核实失败超出预算已截断"), "超预算时必须给出截断提示");
    assert.ok(section.includes("约束必须完整"), "返工约束不得被截断");
  });
});

test("v1.4.0 零回归：被 superseded 的遗留记录仍不被选中（语义未变）", () => {
  withTmp("g711-c6c-", (ws, root, goal) => {
    writeLegacy(root, goal, "hf-001.md", { superseded_by: "hf-002" });
    writeLegacy(root, goal, "hf-002.md");
    const eff = resolveEffectiveHandoff(root, goal, ws)!;
    assert.equal(eff.handoff.id, "hf-002", "superseded 的记录不得生效");
    assert.ok(eff.sourcePath!.endsWith("/hf-002.md"));
  });
});
