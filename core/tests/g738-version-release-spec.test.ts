/**
 * g-738：版本发布规范（`version.md` 模板）与发布前共同目标自动验证（`scripts/verify-version-release.mjs`）。
 *
 * 断言面：
 *  A. 模板单一真源 `docs/version-md-template.md` 含四个必需小节标题（范围 / 版本共同目标（单一真源）/
 *     发布流程规范 / 发布前检查项）与发布命令序列（build → pack → tarballs → check）；
 *  B. `docs/release-handbook.md` 与模板同一真源（§4.2 指向模板与验证器），且不放宽 AGENTS §5；
 *  C. 验证器**只读**（运行前后沙箱逐字节不变）且**fail-closed**：
 *     - 缺版本/缺 `version.md` → 非零且可用；
 *     - 缺必需小节（如缺 `## 发布流程规范`）→ 非零并点名；
 *     - 版本号不一致（PLUGIN_VERSION / README 与 host package.json）→ 非零并点名；
 *     - 未交付目标（存在非 `delivered` 目标）→ 非零并列出 id/status；
 *     - 空版本（无目标）→ 非零（空集不得冒充通过）；
 *     - 缺门禁证据 → 非零；
 *     通过路径：四个必需小节齐全 + 共同目标非空 + 目标全 delivered + 门禁证据（`--gate-evidence`）→ exit 0。
 *  D. 验证器复用现有真源：版本号判定与 `g-643`（`PLUGIN_VERSION`）同口径；打包校验调
 *     `scripts/pack-packages.mjs --check` 而不是复制判定（源码断言）。
 *
 * 全部只读仓库；合成看板在仓库 `tmp/` 私有目录创建并在 finally 清理。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "../..");
const TMP_ROOT = join(repoRoot, "tmp");
const TEMPLATE = join(repoRoot, "docs", "version-md-template.md");
const HANDBOOK = join(repoRoot, "docs", "release-handbook.md");
const VERIFIER = join(repoRoot, "scripts", "verify-version-release.mjs");

const HOST_VERSION = JSON.parse(readFileSync(join(repoRoot, "dsh-graph-host", "package.json"), "utf8")).version;
/** 合成看板的版本 slug：取 host version 的前三段（如 1.8.0-alpha.1 → 1.8.0），使版本号一致项可过。 */
const SLUG = "v" + HOST_VERSION.split("-")[0];

function mkBoard() {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, "g738-board-"));
  mkdirSync(join(dir, "versions", SLUG, "goals"), { recursive: true });
  return dir;
}

const GOOD_BODY = `## 范围

测试版本范围。

## 版本共同目标（单一真源）

共同目标：交付链路可追踪。

## 发布流程规范

### 发布命令序列

\`\`\`bash
bash scripts/build.sh
node scripts/pack-packages.mjs
node scripts/pack-packages.mjs --tarballs
node scripts/pack-packages.mjs --check
\`\`\`

### 版本共同目标清单与验收口径

| id | 共同目标 | 验收口径 |
| --- | --- | --- |
| CG-1 | 交付可追踪 | 全集门禁全绿 |

### 发布前检查项

- [ ] 版本号一致

## 发布前检查项

- [ ] 版本号一致
`;

function writeVersion(dir, body) {
  const vdir = join(dir, "versions", SLUG);
  mkdirSync(join(vdir, "goals"), { recursive: true });
  writeFileSync(
    join(vdir, "version.md"),
    `---\n${JSON.stringify({ id: "v-test", name: SLUG, status: "planning", created_at: "2026-01-01T00:00:00+08:00" }, null, 2)}\n---\n\n${body}`,
    "utf8",
  );
}

function writeGoal(dir, id, status) {
  const gdir = join(dir, "versions", SLUG, "goals", id);
  mkdirSync(gdir, { recursive: true });
  writeFileSync(
    join(gdir, "goal.md"),
    `---\n${JSON.stringify({ id, title: `目标 ${id}`, status, type: "task", version: SLUG }, null, 2)}\n---\n\n## 目标描述\n\n测试目标。\n`,
    "utf8",
  );
}

function writeGateEvidence(dir) {
  const p = join(dir, "gate.json");
  writeFileSync(p, JSON.stringify({ passed: true, suite: "everything", note: "fixture" }), "utf8");
  return p;
}

function runVerifier(args) {
  return spawnSync("node", [VERIFIER, ...args], { cwd: repoRoot, encoding: "utf8" });
}

test("g-738 A：version.md 模板含四个必需小节与发布命令序列", () => {
  assert.ok(existsSync(TEMPLATE), "缺 docs/version-md-template.md");
  const text = readFileSync(TEMPLATE, "utf8");
  for (const heading of ["## 范围", "## 版本共同目标（单一真源）", "## 发布流程规范", "## 发布前检查项"]) {
    assert.ok(text.includes(heading), `模板缺必需小节 ${heading}`);
  }
  for (const cmd of [
    "bash scripts/build.sh",
    "node scripts/pack-packages.mjs",
    "node scripts/pack-packages.mjs --tarballs",
    "node scripts/pack-packages.mjs --check",
  ]) {
    assert.ok(text.includes(cmd), `模板缺发布命令 ${cmd}`);
  }
  assert.match(text, /版本共同目标清单/, "模板须含版本共同目标清单");
  assert.match(text, /发布前检查项/, "模板须含发布前检查项");
});

test("g-738 B：release-handbook 与模板同一真源，不放宽 AGENTS §5", () => {
  const hb = readFileSync(HANDBOOK, "utf8");
  assert.match(hb, /version-md-template\.md/, "发布手册须指向版本模板（同一真源）");
  assert.match(hb, /verify-version-release\.mjs/, "发布手册须登记自动验证入口");
  assert.match(hb, /AGENTS\.md[^\n]*§5/, "发布手册须仍以 AGENTS §5 为权威红线");
  // 不得把人工 gate 改成自动放行
  assert.doesNotMatch(hb, /自动验证通过[^\n]*即(可|自动)发布/, "不得宣称验证全绿即可自动发布");
});

test("g-738 C1：验证器通过路径（四节齐全 / 目标交付 / 门禁证据）exit 0 且只读", () => {
  const dir = mkBoard();
  try {
    writeVersion(dir, GOOD_BODY);
    writeGoal(dir, "g-1", "delivered");
    const gate = writeGateEvidence(dir);
    const before = readFileSync(join(dir, "versions", SLUG, "version.md"), "utf8");
    const r = runVerifier(["--board-root", dir, "--version", SLUG, "--gate-evidence", gate, "--skip-pack-check"]);
    assert.equal(r.status, 0, `应通过：\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /全部通过/);
    assert.equal(readFileSync(join(dir, "versions", SLUG, "version.md"), "utf8"), before, "验证器不得改盘");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g-738 C2：缺少必需小节（发布流程规范）→ 非零并点名", () => {
  const dir = mkBoard();
  try {
    writeVersion(dir, "## 范围\n\n范围。\n\n## 版本共同目标（单一真源）\n\n共同目标。\n\n## 发布前检查项\n\n- [ ] x\n");
    writeGoal(dir, "g-1", "delivered");
    const gate = writeGateEvidence(dir);
    const r = runVerifier(["--board-root", dir, "--version", SLUG, "--gate-evidence", gate, "--skip-pack-check"]);
    assert.notEqual(r.status, 0, "缺发布流程规范必须非零");
    assert.match(r.stdout, /发布流程规范/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g-738 C3：未交付目标 → 非零并逐项列出 id/status", () => {
  const dir = mkBoard();
  try {
    writeVersion(dir, GOOD_BODY);
    writeGoal(dir, "g-1", "delivered");
    writeGoal(dir, "g-2", "in_progress");
    const gate = writeGateEvidence(dir);
    const r = runVerifier(["--board-root", dir, "--version", SLUG, "--gate-evidence", gate, "--skip-pack-check"]);
    assert.notEqual(r.status, 0, "存在未交付目标必须非零");
    assert.match(r.stdout, /g-2\[in_progress\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g-738 C4：空版本（无目标）→ 非零（空集不得冒充通过）", () => {
  const dir = mkBoard();
  try {
    writeVersion(dir, GOOD_BODY);
    const gate = writeGateEvidence(dir);
    const r = runVerifier(["--board-root", dir, "--version", SLUG, "--gate-evidence", gate, "--skip-pack-check"]);
    assert.notEqual(r.status, 0, "空版本必须非零");
    assert.match(r.stdout, /没有目标/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g-738 C5：缺门禁证据 → 非零", () => {
  const dir = mkBoard();
  try {
    writeVersion(dir, GOOD_BODY);
    writeGoal(dir, "g-1", "delivered");
    // 用自己的空 docs 根隔离仓库产物：真实 1.8.0 发布清单已存在时，不能拿它当合成看板的门禁证据。
    const emptyDocs = join(dir, "docs");
    mkdirSync(emptyDocs, { recursive: true });
    const r = runVerifier(["--board-root", dir, "--version", SLUG, "--docs-root", emptyDocs, "--skip-pack-check"]);
    assert.notEqual(r.status, 0, "缺门禁证据必须非零");
    assert.match(r.stdout, /门禁证据/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g-738 C6：版本号不一致 → 非零并点名（PLUGIN_VERSION / README 同真源）", () => {
  // 用一个与 host 版本号不一致的版本 slug 触发「version-consistency」失败。
  const dir = mkBoard();
  try {
    const other = "v0.0.1";
    mkdirSync(join(dir, "versions", other, "goals"), { recursive: true });
    writeFileSync(
      join(dir, "versions", other, "version.md"),
      `---\n${JSON.stringify({ id: "v-x", name: other, status: "planning", created_at: "2026-01-01T00:00:00+08:00" })}\n---\n\n${GOOD_BODY}`,
      "utf8",
    );
    writeGoal(dir, "g-1", "delivered");
    const gate = writeGateEvidence(dir);
    const r = runVerifier(["--board-root", dir, "--version", other, "--gate-evidence", gate, "--skip-pack-check"]);
    assert.notEqual(r.status, 0, "版本号不一致必须非零");
    assert.match(r.stdout, /version-consistency|不一致/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g-738 D：验证器复用现有真源（pack-packages --check / 不复制版本号判定）", () => {
  const src = readFileSync(VERIFIER, "utf8");
  assert.match(src, /pack-packages\.mjs/, "验证器须调用 pack-packages --check");
  assert.match(src, /PLUGIN_VERSION/, "验证器须核对 PLUGIN_VERSION（g-643 同真源）");
  assert.match(src, /dsh-graph-host[\\/"]?.*package\.json|package\.json/, "验证器须读 host package.json");
  // 只读：不得写盘（不含 writeFileSync / mkdirSync / rmSync）
  assert.doesNotMatch(src, /writeFileSync|mkdirSync|rmSync|cpSync/, "验证器不得写盘");
});
