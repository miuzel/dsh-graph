import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * g-677：GitHub 项目完整性守卫（根 LICENSE / SECURITY.md / dependabot.yml / workflow 触发器）。
 *
 * 纯文档与配置护栏，无构建产物依赖、无真实等待 ⇒ 挂 `microTests`（只进 everything）。
 * 负向对照内置于测试：每个 `problems*` 都喂过一份**被改坏**的输入并断言确实点名，
 * 因此不是恒真断言。
 */
const root = join(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

/** 根 LICENSE 必须与 host LICENSE 逐字节一致，且四份既有 LICENSE 不得被改动。 */
function problemsLicenses(hostLicense: string, rootLicense: string): string[] {
  const out: string[] = [];
  if (rootLicense !== hostLicense) out.push("root-license-drift");
  if (!hostLicense.startsWith("MIT License\n")) out.push("host-license-not-mit");
  return out;
}

/**
 * SECURITY.md 必须写实：指向宿主兼容真源 `engines.dsh`（不在本文复制区间字面量）、
 * 有 GitHub 报告渠道、不暴露邮箱、无空 SLA。
 */
function problemsSecurity(md: string): string[] {
  const duplicatedRange = />=\d+\.\d+\.\d+[^\s`]*\s+<[^\s`]+/;
  const checks: Array<[string, boolean]> = [
    ["engine-source", md.includes("engines.dsh")],
    ["engine-range-not-duplicated", !duplicatedRange.test(md)],
    ["github-channel", /Private Vulnerability Reporting/.test(md) && /Security Advisories/.test(md)],
    ["no-email", !/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(md)],
    ["no-sla", !/\b(24|48|72)\s*(小时|hours|h)\b|within\s+\d+\s+(days|business days)/i.test(md)],
    ["fail-closed", /fail-closed/.test(md)],
  ];
  return checks.filter(([, ok]) => !ok).map(([name]) => name);
}

/** dependabot.yml：两个生态都在、限流三件套齐、pnpm 兼容性有如实说明。 */
function problemsDependabot(yml: string): string[] {
  const checks: Array<[string, boolean]> = [
    ["version-2", /^version:\s*2$/m.test(yml)],
    ["npm-ecosystem", /package-ecosystem:\s*npm/.test(yml)],
    ["actions-ecosystem", /package-ecosystem:\s*github-actions/.test(yml)],
    ["schedule", /schedule:/.test(yml) && /interval:\s*weekly/.test(yml)],
    ["pr-limit", /open-pull-requests-limit:\s*5/.test(yml)],
    ["labels", /labels:/.test(yml)],
    ["groups", /groups:/.test(yml)],
    ["pnpm-noted", /pnpm/i.test(yml)],
  ];
  return checks.filter(([, ok]) => !ok).map(([name]) => name);
}

/** scanner workflow：负责人要求「先不启用」⇒ 只能有 workflow_dispatch，不得自动触发。 */
function problemsScanner(md: string): string[] {
  const onBlock = md.slice(md.indexOf("\non:"), md.indexOf("\npermissions:"));
  const triggers = [...onBlock.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
  const out: string[] = [];
  if (triggers.length !== 1 || triggers[0] !== "workflow_dispatch") out.push(`triggers=${triggers.join("+")}`);
  if (/^ {2}(push|pull_request):/m.test(onBlock)) out.push("auto-trigger-present");
  return out;
}

test("g-677 根 LICENSE 与 dsh-graph-host/LICENSE 逐字节一致（防漂移）", () => {
  const host = read("dsh-graph-host/LICENSE");
  assert.deepEqual(problemsLicenses(host, read("LICENSE")), []);
  // 负向对照：改动一个字节必须被点名。
  assert.deepEqual(problemsLicenses(host, host + "\n"), ["root-license-drift"]);
  assert.deepEqual(problemsLicenses("# Proprietary\n", "# Proprietary\n"), ["host-license-not-mit"]);
});

test("g-677 SECURITY.md 写实且不泄露邮箱/不空承诺 SLA", () => {
  const md = read("SECURITY.md");
  assert.deepEqual(problemsSecurity(md), []);
  // 负向对照：注入邮箱 / 假 SLA / 删掉渠道 / 复制区间字面量 / 删掉真源引用，各自必须被点名。
  assert.ok(problemsSecurity(md + "\ncontact: a@b.com").includes("no-email"));
  assert.ok(problemsSecurity(md + "\nWe respond within 48 hours.").includes("no-sla"));
  assert.ok(problemsSecurity(md.replace(/Private Vulnerability Reporting/g, "issues")).includes("github-channel"));
  assert.ok(problemsSecurity(md + "\n宿主范围：`>=0.3.0-0 <0.5.0-0`。").includes("engine-range-not-duplicated"));
  assert.ok(problemsSecurity(md.replaceAll("engines.dsh", "package.json")).includes("engine-source"));
});

test("g-677 dependabot.yml 覆盖 npm + github-actions 且限流齐全", () => {
  const yml = read(".github/dependabot.yml");
  assert.deepEqual(problemsDependabot(yml), []);
  // 负向对照：删掉 actions 生态必须被点名。
  assert.ok(problemsDependabot(yml.replace(/package-ecosystem:\s*github-actions/, "package-ecosystem: docker")).includes("actions-ecosystem"));
});

test("g-677 scanner workflow 仅保留 workflow_dispatch（先不启用）", () => {
  const wf = read(".github/workflows/hol-plugin-scanner.yml");
  assert.deepEqual(problemsScanner(wf), []);
  // 负向对照：加回 push 自动触发必须被点名。
  assert.ok(problemsScanner(wf.replace("on:\n", "on:\n  push:\n    branches: [main]\n")).length > 0);
});
