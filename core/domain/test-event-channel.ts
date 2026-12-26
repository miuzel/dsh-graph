/**
 * g-413：`node --test` 的**干净事件通道**解析器（零依赖、零 IO、无 Node 内置导入）。
 *
 * 唯一实现：`core/tests/fixtures/nested-runner.ts` 的 `parseEventChannel` 与
 * `core/test-gate.ts`（门禁凭证计数）都委托到这里；`core/tests/fixtures/nested-runner.ts`
 * 与它保持同一语义（受 `g421` 结构性守卫保护），不得出现第二套口径。
 *
 * 事件通道由 `scripts/test-reporter-events.mjs` 产出（NDJSON，一行一个对象）：
 *   - `summary`：runner 自产汇总（带 `file` 的是逐文件完成事件；最后一条不带 file 为全局汇总）；
 *   - `tally`：reporter 按带类型事件独立累加的计数（source 耗尽时才产出 ⇒ 缺失 = 通道未完成）；
 *   - `failure`：每个 `test:fail` 一条实体级明细（区分真实断言失败与文件包装失败）。
 *
 * 判定「账号可信」只看本通道，不看人类可读 stdout（测试自己的 `console.log` 与 runner 汇总
 * 混在一起，无法从文本区分）。
 */

/** 人类可读汇总（spec / TAP）的机械摘要。 */
export interface TestSummary {
  tests: number;
  suites: number;
  pass: number;
  fail: number;
  cancelled: number;
  skipped: number;
  todo: number;
  hasSummary: boolean;
  runnerSkippedFiles: boolean;
  summaryBlocks: number;
}

/** `test:fail` 的实体级明细（见 `scripts/test-reporter-events.mjs` 的 `failure` 记录）。 */
export interface TestFailureEvent {
  name: string;
  entityType: string;
  message: string;
  file: string | null;
  exitCode: number | null;
  signal: string | null;
}

/** 干净事件通道的解析结果。 */
export interface EventChannelReading {
  summary: TestSummary | null;
  tally: TestSummary | null;
  summaries: number;
  files: string[];
  failures: TestFailureEvent[];
  badLines: number;
}

function summaryFromCounts(counts: Record<string, unknown>): TestSummary {
  const num = (...keys: string[]): number => {
    for (const key of keys) {
      const value = counts?.[key];
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return 0;
  };
  return {
    tests: num("tests"),
    suites: num("suites"),
    pass: num("passed", "pass"),
    fail: num("failed", "fail"),
    cancelled: num("cancelled"),
    skipped: num("skipped"),
    todo: num("todo"),
    hasSummary: true,
    runnerSkippedFiles: false,
    summaryBlocks: 1,
  };
}

/** 解析干净事件通道的 NDJSON 文本（见 {@link EventChannelReading}）。 */
export function parseEventChannel(text: string): EventChannelReading {
  let summary: TestSummary | null = null;
  let tally: TestSummary | null = null;
  let summaries = 0;
  let badLines = 0;
  const files: string[] = [];
  const failures: TestFailureEvent[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    let record: {
      type?: unknown;
      counts?: unknown;
      file?: unknown;
      name?: unknown;
      entityType?: unknown;
      message?: unknown;
      exitCode?: unknown;
      signal?: unknown;
    };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      badLines += 1;
      continue;
    }
    if (typeof record?.type !== "string") {
      badLines += 1;
      continue;
    }
    if (record.type === "failure") {
      failures.push({
        name: typeof record.name === "string" ? record.name : "",
        entityType: typeof record.entityType === "string" ? record.entityType : "unknown",
        message: typeof record.message === "string" ? record.message : "",
        file: typeof record.file === "string" ? record.file : null,
        exitCode: typeof record.exitCode === "number" ? record.exitCode : null,
        signal: typeof record.signal === "string" ? record.signal : null,
      });
      continue;
    }
    const counts = record.counts;
    if (typeof counts !== "object" || counts === null) {
      badLines += 1;
      continue;
    }
    if (record.type === "summary") {
      summaries += 1;
      if (typeof record.file === "string" && record.file !== "") files.push(record.file);
      summary = summaryFromCounts(counts as Record<string, unknown>);
    } else if (record.type === "tally") {
      tally = summaryFromCounts(counts as Record<string, unknown>);
    } else {
      badLines += 1;
    }
  }
  return { summary, tally, summaries, files, failures, badLines };
}

/** 归一化计数摘要（与 {@link TestSummary} 同形状的子集；供跨模块比较）。 */
export function channelTallyValues(channel: EventChannelReading | null | undefined): {
  tests: number;
  pass: number;
  fail: number;
  cancelled: number;
  skipped: number;
  todo: number;
} | null {
  const t = channel?.tally ?? null;
  if (!t) return null;
  return {
    tests: t.tests,
    pass: t.pass,
    fail: t.fail,
    cancelled: t.cancelled,
    skipped: t.skipped,
    todo: t.todo,
  };
}
