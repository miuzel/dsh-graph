/**
 * g-697（v1.6.0-A）：客户端真实渲染回归 —— Activity / Progress / Health 三项在 UI 面呈现。
 *
 * 渲染对象是真实 dist/lib/client.js 里的 `ObservationPanel` / `ObservationLine`（经 plugin
 * 显式登记的 `__test` 入口），输入是用**正式读取入口** `attemptObservation()` 从真实看板/事件流
 * 算出来的观测值（不是手写假对象）。证据层级：vm + 迷你 React（SIMULATED-ONLY，无真实宿主）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClientHarness, snapText } from "./fixtures/client-render-harness.ts";
import {
  init,
  createGoal,
  moveGoal,
  setCriteria,
  startAttempt,
  reportStatus,
  attemptObservation,
} from "../ops.ts";

function makeObservation() {
  const ws = mkdtempSync(join(tmpdir(), "dsh-graph-g697-ui-"));
  try {
    const root = join(ws, ".dsh-graph");
    init(root);
    const goal = createGoal(root, { title: "g697 ui", actor: "human:gui" });
    moveGoal(root, goal, { to: "standalone", actor: "human:gui" });
    setCriteria(root, goal, ["判据 1：三概念分开呈现 ✅已验"], "human:gui");
    const attempt = startAttempt(root, goal, { executor: "agent:exec", actor: "human:gui" });
    reportStatus(root, goal, attempt, "正在运行测试", "agent:exec", "working");
    return attemptObservation(root, goal, attempt);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
}

function localeService(lang: "zh" | "en" = "zh") {
  const dicts = new Map<string, Record<string, string>>();
  const bindings: Array<(key: string) => string> = [];
  return {
    register: (_ns: string, d: Record<string, Record<string, string>>) => {
      for (const [k, v] of Object.entries(d)) dicts.set(k, v);
    },
    bind: (_ns: string) => {
      const fn = (key: string) => {
        const d = dicts.get(lang) ?? {};
        return d[key] !== undefined ? d[key] : key;
      };
      bindings.push(fn);
      return fn;
    },
    get preference() { return lang; },
    subscribe: () => () => {},
    locale: lang,
  };
}

test("g697 UI：真实 client bundle 的 ObservationPanel/ObservationLine 分别呈现活动/进展/健康与来源", () => {
  const obs = makeObservation();
  assert.equal(obs.activity.kind, "active", "前置：真实读取入口给出的活动观测");
  assert.equal(obs.progress.kind, "none");
  assert.equal(obs.health.kind, "normal");

  const locale = localeService("zh");
  const harness = createClientHarness({ services: { locale } });
  const mod: any = harness.mod;
  assert.ok(mod.__test?.ObservationPanel, "plugin 必须把 ObservationPanel 登记到 __test（真实渲染入口）");
  assert.ok(mod.__test?.ObservationLine, "plugin 必须把 ObservationLine 登记到 __test");

  const panel = harness.mount(mod.__test.ObservationPanel, { observation: obs });
  const panelText = snapText(panel.flush());
  assert.ok(panelText.includes("运行观测"), "面板标题可见");
  for (const label of ["活动：", "进展：", "健康："]) {
    assert.ok(panelText.includes(label), `面板必须分别呈现 ${label}`);
  }
  assert.ok(panelText.includes("正在执行"), "活动取值可见");
  assert.ok(panelText.includes("尚无实质成果"), "进展取值可见");
  assert.ok(panelText.includes("正常（无需干预）"), "健康取值可见");
  assert.ok(panelText.includes("正在运行测试"), "活动摘要（status_line）可见");
  assert.ok(panelText.includes("attempt.md#status_line"), "事实证据来源可见");
  panel.unmount();

  const line = harness.mount(mod.__test.ObservationLine, { observation: obs });
  const lineText = snapText(line.flush());
  assert.ok(lineText.includes("活动：正在执行"), "卡片行分别呈现活动");
  assert.ok(lineText.includes("进展：尚无实质成果"), "卡片行分别呈现进展");
  assert.ok(lineText.includes("健康：正常（无需干预）"), "卡片行分别呈现健康");
  assert.ok(!lineText.includes("combined"), "UI 不呈现综合结论字段");
  line.unmount();
});
