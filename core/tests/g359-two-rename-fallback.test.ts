/**
 * core/tests/g359-two-rename-fallback.test.ts
 *
 * g-359 质量判据 3 的自动化守卫：`scripts/build.sh` 的**退化发布路径**
 * （`mv` 不支持 `--exchange` ⇒ 两次 rename + stderr 告警）必须有机器覆盖，
 * 且为它提供的测试注入 `BUILD_FORCE_TWO_RENAME` 必须是**行为中性**的。
 *
 * 为什么需要（不是理论风险）：
 *   - 该分支在 coreutils ≥ 9.6 的构建机上**永远走不到**，g-348 的测试里
 *     `grep exchange` 0 命中 ⇒ 退化路径长期零覆盖，改坏了也没人知道；
 *   - 它影响的不是小众场景：macOS/BSD 的 `mv` 没有 `--exchange`，coreutils < 9.6 的
 *     Linux 用户同样走这里 —— 也就是说「非 WSL2 的 macOS 发布构建」正是这条路径。
 *
 * 四个断言面（全部在 os.tmpdir() 的 hermetic 沙箱里跑**真实** scripts/build.sh，
 * 绝不触碰仓库 dist/ —— 在测试里构建活动 dist 正是 g-348 要消除的故障）：
 *
 *  A. 正常路径（未设置注入）：exit 0、走 `mv -T --exchange`、**stderr 零告警**；
 *  B. 退化路径（`BUILD_FORCE_TWO_RENAME=1`）：exit 0、stderr 出现注入告警、
 *     且**不**出现 `mv -T --exchange`（证明确实切换了发布方式，而不是静默走原路径）；
 *  C. 行为中性：A 与 B 的 `dist/` 全树（路径 + 尺寸 + sha256）**逐字节一致**，
 *     71 个文件（g-462 起含 6 张设计哲学图；g-496 起随包 prompts 增 10 个资产；
 *     g-496 att-007 起资产分层合并、宿主层再增 18 份 GUI 模板，见下方常量注释）、
 *     `node --check dist/lib/client.js` 通过、无暂存残留；
 *  D. 边界 + 负向对照：注入只认字面 "1"（`=0` 仍走 exchange）；把注入条件从
 *     build.sh 里锚点化移除后，同一 `=1` 调用**必须**回到 exchange 路径 ⇒
 *     证明 B 的「不出现 exchange」不是恒真断言，改坏必红。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname, "../..");
const BUILD_SCRIPT = join(repoRoot, "scripts", "build.sh");

/** g-359 注入的告警行（stderr，仅退化路径出现）。 */
const FORCE_WARN_RE = /BUILD_FORCE_TWO_RENAME=1（g-359 测试注入）/;
/** 正常路径的发布方式标志（stdout）。 */
const EXCHANGE_RE = /mv -T --exchange/;
/** 退化路径的口径行（stderr）——两条分支都含「退回两次 rename」。 */
const FALLBACK_RE = /退回两次 rename/;

/** `dist/` 应有文件数（g-348/g-359 判据里的固定产物面；g-462 起 +6 张设计哲学图 = 37 + 6；
 *  g-496 起随包 `prompts/` 增 10 个资产：`executor-discipline.{zh,en}.md`、`agent-teams-contract.{zh,en}.md`、
 *  `attempt-report-skeleton.{zh,en}.md`、`automation-guidance.{zh,en}.md`、`subagent-mode.{zh,en}.md`
 *  = 43 + 10 = 53；
 *  g-496 att-007 起提示词资产改为**分层合并**投递（公共层 `prompts/` + 宿主专属层
 *  `dsh-graph-host/prompts/` ⇒ 合并进 `dist/prompts/`），宿主层新增 9 类 GUI 模板 × zh/en
 *  = 18 份：`gui-criteria-feedback-supervisor` / `gui-criteria-feedback-executor` /
 *  `gui-define-polish-request` / `gui-accept-review-request` / `gui-backward-reason` /
 *  `gui-reexecute` / `gui-batch-accept-review-request` / `gui-deliver-notice` /
 *  `gui-help-takeover-example`（各 `.zh.md` + `.en.md`）
 *  = 53 + 18 = 71；
 *  g-496 att-009 起五类实际运行期固定正文抽入公共层（收集 / 摘要 / PM / 评审 / 执行定位，
 *  各 `.zh.md` + `.en.md`）：`collect-task` / `summary-task` / `pm-task` / `review-task` /
 *  `attempt-instructions` = 71 + 10 = 81；
 *  新增插件图标 icon.svg：81 + 1 = 82；g-505 新增 dist/core/keepalive.js：82 + 1 = 83；
 *  g-618 关照纪律外置到公共层 `care-discipline.{zh,en}.md` = +2。
 *  以 cd42089 的**实测**随包文件数 84（含上述全部项与 diagrams/lib 等）为基线 ⇒ 84 + 2 = 86）。
 *  刻意用**精确计数**而不是派生：派生需要在测试里再持有一份 build.sh 的资产清单（第二副本），
 *  与本包「单一真源」口径冲突；清单漂移由本常量的精确比较如实判红。 */
// g-393: two compiled hostless domain modules; keep the exact count fail-closed.
// g-314: dsh-graph 入口 dist/bin/dsh-graph.mjs（+1）与编译核心 dist/core/cli/*.js（args/diagnostics/
//   health/locate/main 共 +5）⇒ 88 + 6 = 94。
// g-315: dsh-graph sync 投影模块 dist/core/cli/sync.js（+1）⇒ 94 + 1 = 95。
// g-316: dsh-graph claim 认领模块 dist/core/cli/claim.js（+1）⇒ 95 + 1 = 96。
// g-317: dsh-graph submit 提交模块 dist/core/cli/submit.js（+1）⇒ 96 + 1 = 97。
// g-623: 独立本地服务编译产物 dist/core/service/*.js（policy/credentials/config/queries/web-app/
//   mcp/server/serve 共 +8）⇒ 97 + 8 = 105。
// g-630: 事件流增量索引 dist/core/cli/events-index.js（+1）与目标文件轻量叶子模块
//   dist/core/cli/goal-files.js（+1）⇒ 105 + 2 = 107。
// g-632: MCP 写模式白名单 dist/core/service/write-commands.js（+1）⇒ 107 + 1 = 108。
// g-637: 零配置 stdio MCP + 按工作区自动起本地 Web 服务 dist/core/service/stdio-mcp.js（+1）⇒ 108 + 1 = 109。
// v1.0.0 architecture diagram: dsh-graph-host/diagrams/design-philosophy.architecture.{html,json,png}（+3）⇒ 109 + 3 = 112。
// g-635: web-routes.js + offline React shim lib/standalone.js + extracted lib/client.css (+3).
// g-636: isolated one-time bootstrap mailbox and system-browser launcher (+2).
// v1.2.0: core/domain/proof.js（g-643 完成证明抽取）+ prompts/minor-batch-verification.{zh,en}.md（g-649 小改动批量验证）(+3) ⇒ 117 + 3 = 120。
// g-659: shared paper-note core compiles to dist/core/requests.js (+1) ⇒ 120 + 1 = 121.
// g-660: paper-note service wiring compiles to dist/core/service/requests.js +
//        dist/core/service/request-tools.js + dist/core/cli/request-hook.js (+3) ⇒ 121 + 3 = 124.
// g-661: DSH-side request polling policy compiles to dist/core/request-poller.js (+1) ⇒ 124.
// g-667: board note projection compiles to dist/core/board-notes.js (+1) ⇒ 125 + 1 = 126.
// g-686: criteria purity rules compile to dist/core/domain/criteria-purity.js (+1) ⇒ 126 + 1 = 127.
// g-689: 执行提示词三层结构新增三个提示词资产族（execution-profile-discipline /
//        execution-conditional / execution-tier-headings，各 zh+en）(+6) ⇒ 127 + 6 = 133.
// g-705: 返工四类分区新增提示词资产族 execution-rework-zones（zh+en）(+2) ⇒ 133 + 2 = 135.
// g-690: 统一机器证据模型编译到 dist/core/domain/evidence.js（+1）⇒ 135 + 1 = 136.
// g-677: 根 LICENSE 进入发布包 dist/LICENSE（+1）⇒ 136 + 1 = 137.
// g-692: 执行结果报文重构编译到 dist/core/domain/report.js（+1）⇒ 137 + 1 = 138.
// g-693: 执行生命周期模型编译到 dist/core/domain/lifecycle.js（+1）⇒ 138 + 1 = 139.
// g-697: 活动/进展/健康三概念观测模型编译到 dist/core/domain/observation.js（+1）⇒ 140 + 1 = 141。
// g-702: 会话身份分层工具面编译到 dist/core/tool-surface.js（+1）⇒ 141 + 1 = 142。
// g-699: 主管增量视图编译到 dist/core/delta.js（+1）⇒ 142 + 1 = 143。
// g-698: 关照机器信号分类（异常驱动关照）编译到 dist/core/domain/care-triage.js（+1）⇒ 143 + 1 = 144。
// g-700: 统一用户决策中心编译到 dist/core/decisions.js（+1）⇒ 144 + 1 = 145。
// g-699 att-002: 可审事实派生编译到 dist/core/review-facts.js（+1）⇒ 146 + 1 = 147（基线实测 146）。
// g-743: 隔离实例子代理 TMPDIR 授权模块随包复制到 dist/instance-tmpdir.js（+1）⇒ 147 + 1 = 148。
// g-744: 测试门禁凭证纯域模型 dist/core/domain/test-gate.js 与 IO 层 dist/core/test-gate.js（+2）⇒ 148 + 2 = 150。
// g-760: 测试门禁凭证真实入口随包提供（dist/core/test-gate-credential.mjs、dist/scripts/test-gate-credential.mjs、
//        dist/core/domain/test-reporter-events.mjs）+ 域模块 test-event-channel.js / test-gate-config.js（+5）⇒ 150 + 5 = 155。
// g-759: 关照快照独立存储编译到 dist/core/care-store.js、迁移 CLI 到 dist/core/cli/care-migrate.js（+2）⇒ 155 + 2 = 157。
// g-746: core/ops.ts 拆分到 execution-profile / role-profiles / project-config / cards / review-format /
//        evidence-summary / results-digest / memory / goal-store / rel-path 共 10 个模块（+10）⇒ 157 + 10 = 167；
//        基线实测随包文件数为 168（含既有未计入的 1 项），故以实测 168 为准。
const DIST_FILE_COUNT = 168;

// ============================================================================
// 沙箱（与 g-348 测试同构：真实仓库布局，但只在 os.tmpdir() 内读写）
// ============================================================================

interface Sandbox {
  root: string;
  repo: string;
}

function makeSandbox(): Sandbox {
  assert.ok(
    existsSync(join(repoRoot, "dist", "prompts")),
    "dist/ 不存在或不完整：请先运行 bash scripts/build.sh 再跑测试（dist/ 是生成物，禁止手改）",
  );
  const root = mkdtempSync(join(tmpdir(), "dsh-graph-g359-"));
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  cpSync(join(repoRoot, "scripts"), join(repo, "scripts"), { recursive: true });
  cpSync(join(repoRoot, "dsh-graph-host"), join(repo, "dsh-graph-host"), { recursive: true });
  // g-496：公共层提示词资产在仓库根 `prompts/`（构建合并两层的源之一），沙箱须同构镜像。
  cpSync(join(repoRoot, "prompts"), join(repo, "prompts"), { recursive: true });
  // g-314：dsh-graph 入口源码（bin/）与核心子目录（core/cli/）同为构建必需源目录，须同构镜像。
  cpSync(join(repoRoot, "bin"), join(repo, "bin"), { recursive: true });
  mkdirSync(join(repo, "core"), { recursive: true });
  cpSync(join(repoRoot, "core", "domain"), join(repo, "core", "domain"), { recursive: true });
  cpSync(join(repoRoot, "core", "cli"), join(repo, "core", "cli"), { recursive: true });
  // g-623：独立本地服务（core/service/*.ts → dist/core/service/*.js）同样是构建必需源目录。
  cpSync(join(repoRoot, "core", "service"), join(repo, "core", "service"), { recursive: true });
  for (const name of readdirSync(join(repoRoot, "core"))) {
    // g-760：`core/*.ts`（编译真源）与 `core/test-gate-credential.mjs`（随包复制进 dist 的真实入口）。
    if (name.endsWith(".ts") || name.endsWith(".mjs")) cpSync(join(repoRoot, "core", name), join(repo, "core", name));
  }
  for (const name of ["tsconfig.json", "package.json"]) {
    cpSync(join(repoRoot, name), join(repo, name));
  }
  cpSync(join(repoRoot, "dist"), join(repo, "dist"), { recursive: true });
  symlinkSync(join(repoRoot, "node_modules"), join(repo, "node_modules"), "dir");
  return { root, repo };
}

function cleanupSandbox(sb: Sandbox): void {
  rmSync(sb.root, { recursive: true, force: true });
}

/** 干净 env：先把宿主环境里的注入变量摘掉，再叠加本次用例的取值。 */
function buildEnv(force?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BUILD_FORCE_TWO_RENAME;
  if (force !== undefined) env.BUILD_FORCE_TWO_RENAME = force;
  return env;
}

interface BuildRun {
  code: number | null;
  out: string;
  err: string;
}

function runBuild(sb: Sandbox, force?: string): Promise<BuildRun> {
  return new Promise((resolve) => {
    const child = spawn("bash", ["scripts/build.sh"], {
      cwd: sb.repo,
      env: buildEnv(force),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += String(chunk)));
    child.stderr.on("data", (chunk) => (err += String(chunk)));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

function runNode(args: string[], cwd: string): Promise<BuildRun> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += String(chunk)));
    child.stderr.on("data", (chunk) => (err += String(chunk)));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

function listFilesRel(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFilesRel(dir, rel));
    else out.push(rel);
  }
  return out.sort();
}

/**
 * `dist/` 全树清单：逐文件 sha256（**不含** mtime —— 判据只要求「产物一致」，
 * 时间戳天然不同，拿它做断言只会引入假失败）。
 */
function treeManifest(dir: string): string {
  const lines: string[] = [];
  for (const rel of listFilesRel(dir)) {
    const body = readFileSync(join(dir, rel));
    const hash = createHash("sha256").update(body).digest("hex");
    lines.push(`${hash}  ${rel}`);
  }
  return lines.join("\n");
}

/** 构建残留：暂存根 / 退化路径旧树临时名 / 编译中间目录。 */
function residue(repo: string): string[] {
  return readdirSync(repo)
    .filter((name) => name.startsWith(".dist-stage.") || name.startsWith("dist.prev.") || name === "core-dist")
    .sort();
}

/** 恰好命中一次的字面替换；命中 0 次或多次即抛错（防止锚点漂移后对照静默失效）。 */
function replaceOnce(src: string, from: string, to: string): string {
  const parts = src.split(from);
  assert.equal(
    parts.length,
    2,
    `锚点必须恰好命中 1 次（实际 ${parts.length - 1} 次）：${JSON.stringify(from)}；` +
      "build.sh 结构已变，请同步更新本测试，切勿让它静默失效",
  );
  return parts[0] + to + parts[1];
}

// ============================================================================
// 断言
// ============================================================================

test("g-359 判据 3：退化发布路径（无 mv --exchange 时两次 rename）有机器覆盖且注入行为中性", async (t) => {
  const sb = makeSandbox();
  try {
    // 前置：本机 mv 必须**支持** --exchange，否则「正常路径」与「退化路径」无从区分，
    // 本测试的判别力归零；此时显式 skip，而不是把不可区分当成通过。
    const mvProbe = await new Promise<number | null>((resolve) => {
      const c = spawn("bash", ["-c", "mv --exchange --help >/dev/null 2>&1"], { cwd: sb.repo });
      c.on("close", (code) => resolve(code));
    });
    if (mvProbe !== 0) {
      t.skip("本机 mv 不支持 --exchange：正常/退化路径不可区分，跳过（在 macOS/BSD 或 coreutils<9.6 上属预期）");
      return;
    }

    const distDir = join(sb.repo, "dist");

    // ---- A. 正常路径（注入未设置）----
    const normal = await runBuild(sb, undefined);
    assert.equal(normal.code, 0, `正常构建应成功，实际 exit=${normal.code}\n${normal.out.slice(-1200)}`);
    assert.match(normal.out, EXCHANGE_RE, "未设置注入时仍应走 mv -T --exchange（历史行为不变）");
    assert.doesNotMatch(
      normal.err,
      FORCE_WARN_RE,
      `未设置注入时 stderr 不得出现退化路径告警（行为中性），实际 stderr：${normal.err.slice(0, 400)}`,
    );
    const normalManifest = treeManifest(distDir);
    const normalFiles = listFilesRel(distDir);
    assert.ok(normalFiles.includes("core/requests.js"), "compiled g659 core module missing");
    for (const name of ['bootstrap', 'browser']) assert.ok(normalFiles.includes(`core/service/${name}.js`), `compiled g636 module missing: ${name}`);
    for (const name of ["model", "machine"]) {
      assert.ok(normalFiles.includes(`core/domain/${name}.js`), `compiled domain module missing: ${name}`);
    }
    assert.equal(
      normalFiles.length,
      DIST_FILE_COUNT,
      `正常路径 dist/ 应有 ${DIST_FILE_COUNT} 个文件，实际 ${normalFiles.length}`,
    );

    // ---- B. 退化路径（注入 = "1"）----
    const forced = await runBuild(sb, "1");
    assert.equal(forced.code, 0, `退化路径构建应成功（exit 0），实际 exit=${forced.code}\n${forced.out.slice(-1200)}`);
    assert.match(
      forced.err,
      FORCE_WARN_RE,
      `退化路径必须在 stderr 告警，实际 stderr：${forced.err.slice(0, 400)}`,
    );
    assert.match(forced.err, FALLBACK_RE, "告警须点明退回两次 rename 的口径");
    assert.doesNotMatch(
      forced.out,
      EXCHANGE_RE,
      "BUILD_FORCE_TWO_RENAME=1 必须真的切换发布方式（若仍打印 mv -T --exchange，说明注入已失效）",
    );
    const forcedManifest = treeManifest(distDir);
    const forcedFiles = listFilesRel(distDir);
    t.diagnostic(
      `evidence: suite=g359-two-rename normalExit=${normal.code} forcedExit=${forced.code} ` +
        `files=${forcedFiles.length} sameTree=${forcedManifest === normalManifest} residue=${residue(sb.repo).length}`,
    );

    // ---- C. 行为中性：两条路径产物逐字节一致 ----
    assert.equal(
      forcedFiles.length,
      DIST_FILE_COUNT,
      `退化路径 dist/ 应有 ${DIST_FILE_COUNT} 个文件，实际 ${forcedFiles.length}`,
    );
    assert.equal(
      forcedManifest,
      normalManifest,
      "退化路径与正常路径的 dist/ 全树必须逐字节一致（注入只改变发布方式，不改变产物）",
    );
    const syntax = await runNode(["--check", join(distDir, "lib", "client.js")], sb.repo);
    assert.equal(syntax.code, 0, `退化路径后 node --check dist/lib/client.js 应通过：${syntax.err.slice(0, 600)}`);
    assert.deepEqual(residue(sb.repo), [], "两条路径都不得留下暂存/旧树/编译中间残留");
    assert.ok(statSync(distDir).isDirectory(), "退化发布后 dist 必须仍是普通目录");

    // ---- D1. 边界：注入只认字面 "1" ----
    const zero = await runBuild(sb, "0");
    assert.equal(zero.code, 0, `BUILD_FORCE_TWO_RENAME=0 构建应成功，实际 exit=${zero.code}`);
    assert.match(zero.out, EXCHANGE_RE, 'BUILD_FORCE_TWO_RENAME=0 不得触发退化路径（只认字面 "1"）');
    assert.doesNotMatch(zero.err, FORCE_WARN_RE, "BUILD_FORCE_TWO_RENAME=0 不得打印注入告警");

    // ---- D2. 负向对照（改坏即红）：把注入条件从 build.sh 移除 ----
    const script = readFileSync(join(sb.repo, "scripts", "build.sh"), "utf8");
    // 结构性锚点：注入点必须仍是这两处（漂移即抛错，绝不静默失效）。
    const mutated = replaceOnce(
      replaceOnce(
        script,
        'FORCE_TWO_RENAME="${BUILD_FORCE_TWO_RENAME:-0}"',
        'FORCE_TWO_RENAME="0"',
      ),
      'elif [ "$FORCE_TWO_RENAME" != "1" ] && mv --exchange --help >/dev/null 2>&1; then',
      'elif mv --exchange --help >/dev/null 2>&1; then',
    );
    writeFileSync(join(sb.repo, "scripts", "build.sh"), mutated);
    const gutted = await runBuild(sb, "1");
    assert.equal(gutted.code, 0, `削弱注入后构建仍应成功，实际 exit=${gutted.code}`);
    assert.match(
      gutted.out,
      EXCHANGE_RE,
      "移除注入条件后，同一 BUILD_FORCE_TWO_RENAME=1 调用必须回到 exchange 路径 —— " +
        "这正是 B 中「不出现 exchange」断言的判别力来源（改坏即红）",
    );
    assert.doesNotMatch(gutted.err, FORCE_WARN_RE, "移除注入条件后不得再出现注入告警");
    assert.equal(treeManifest(distDir), normalManifest, "削弱注入不应改变产物（对照只为钉住判别力）");
  } finally {
    cleanupSandbox(sb);
  }
});
