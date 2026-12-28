/**
 * g-744：测试门禁凭证的 **IO / 采集层**（读写凭证文件、计算候选身份与环境指纹、记录
 * 执行/复用/拒绝事件与计数）。纯判定逻辑在 `core/domain/test-gate.ts`（两处共用同一套
 * 类型与 {@link evaluateCredentialReuse}）。
 *
 * 设计约束（与目标判据一一对应）：
 *  - 凭证由**实际运行**产生：本模块只采集/校验/落盘，`result` 计数由运行器干净事件通道给出
 *    （`scripts/test-gate-credential.mjs` / `scripts/run-tests.mjs`），本模块**不**从自述文本猜；
 *  - 候选身份含**未提交/非版本化**输入（`git diff HEAD` + 未跟踪文件内容 + 配置摘要）——
 *    任一变化 ⇒ `input_digest` 变 ⇒ 拒绝复用（判据 5）；
 *  - 环境指纹含 node 版本/平台/架构与影响测试结果的环境变量（判据 2 的环境变化重跑）；
 *  - 不新建测试管理系统：凭证只是 `<goalDir>/credentials/<id>.json` 的少量 JSON 文件 +
 *    事件流里的 `gate.*` 事件（执行/复用/拒绝计数可回放核对，判据 4）。
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { appendEvent, readEvents } from "./events.ts";
import {
  NODE_TEST_DEFAULT_EXTENSIONS,
  planAutoTestGate,
  splitCommandTokens,
  type AutoTestGatePlan,
} from "./domain/test-gate-config.ts";
import { findGoalFile as findGoalFileImpl } from "./cli/goal-files.ts";
import { criteriaItems, parseDoc } from "./domain/model.ts";
import {
  evaluateCredentialReuse,
  isWellFormedCredential,
  resultIsCleanPass,
  TEST_GATE_CREDENTIAL_VERSION,
  TEST_GATE_TIERS,
  type CredentialExpectation,
  type CredentialReuseDecision,
  type TestGateCandidate,
  type TestGateCriteriaBinding,
  type TestGateCredential,
  type TestGateEnvironment,
  type TestGateResult,
  type TestGateRole,
  type TestGateScope,
} from "./domain/test-gate.ts";

/** 凭证事件名（`gate.*`；独立于 review 闭集，不污染评审记录重放）。 */
export const GATE_EVENT_CREATED = "gate.credential.created";
export const GATE_EVENT_REUSED = "gate.credential.reused";
export const GATE_EVENT_REJECTED = "gate.credential.rejected";
export const GATE_EVENT_NAMES = [GATE_EVENT_CREATED, GATE_EVENT_REUSED, GATE_EVENT_REJECTED] as const;

/** 凭证目录名（相对 goal 目录）。 */
export const CREDENTIALS_DIR = "credentials";

/**
 * g-760：读取普通用户项目的测试门禁配置（`.dsh-graph/config.json` 的 `test_gate` 段）。
 * 不存在/非法 JSON/无该段 ⇒ null（fail-safe：按未配置处理，不阻断派发）。只读、不抛错。
 * 配置文件是「测试输入」的一部分：已纳入 `input_digest`（`config:.dsh-graph/config.json`）。
 */
export function readProjectTestGateConfig(root: string): {
  path: string;
  level: string | null;
  test_commands: Record<string, string>;
  levels: Record<string, unknown>;
} | null {
  try {
    const file = join(root, "config.json");
    if (!existsSync(file)) return null;
    const box = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const tg = box?.test_gate;
    if (!tg || typeof tg !== "object" || Array.isArray(tg)) return null;
    const raw = tg as Record<string, unknown>;
    const test_commands: Record<string, string> = {};
    if (raw.test_commands && typeof raw.test_commands === "object" && !Array.isArray(raw.test_commands)) {
      for (const [k, v] of Object.entries(raw.test_commands as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) test_commands[k] = v.trim();
      }
    }
    const levels: Record<string, unknown> = {};
    if (raw.levels && typeof raw.levels === "object" && !Array.isArray(raw.levels)) {
      for (const [k, v] of Object.entries(raw.levels as Record<string, unknown>)) levels[k] = v;
    }
    return {
      path: file,
      level: typeof raw.level === "string" && raw.level.trim() ? raw.level.trim() : null,
      test_commands,
      levels,
    };
  } catch {
    return null;
  }
}

/** g-760 att-003：读取任意项目目录 `.dsh-graph/config.json` 的 test_gate 段（候选 worktree 的自有配置）。 */
export function readTestGateConfigInDir(projectDir: string): {
  level: string | null;
  test_commands: Record<string, string>;
  levels: Record<string, unknown>;
} | null {
  try {
    const file = join(projectDir, ".dsh-graph", "config.json");
    if (!existsSync(file)) return null;
    const box = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const tg = box?.test_gate;
    if (!tg || typeof tg !== "object" || Array.isArray(tg)) return null;
    const raw = tg as Record<string, unknown>;
    const test_commands: Record<string, string> = {};
    if (raw.test_commands && typeof raw.test_commands === "object" && !Array.isArray(raw.test_commands)) {
      for (const [k, v] of Object.entries(raw.test_commands as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) test_commands[k] = v.trim();
      }
    }
    const levels: Record<string, unknown> = {};
    if (raw.levels && typeof raw.levels === "object" && !Array.isArray(raw.levels)) {
      for (const [k, v] of Object.entries(raw.levels as Record<string, unknown>)) levels[k] = v;
    }
    return {
      level: typeof raw.level === "string" && raw.level.trim() ? raw.level.trim() : null,
      test_commands,
      levels,
    };
  } catch {
    return null;
  }
}

/** 一次 `git` 调用（在指定树内）。 */
function gitRun(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}

/* ============================================================================
 * g-760 att-003：Node 默认测试发现（与裸 `node --test` 实际加载集合逐字等价，或拒绝）
 * ========================================================================== */

/** Node 是否启用了 TS 剥离（默认开启；`--no-strip-types`/`--no-experimental-strip-types` 关闭）。 */
function nodeStripTypesEnabled(): boolean {
  const opts = process.execArgv.concat(
    String(process.env.NODE_OPTIONS ?? "").split(/\s+/).filter(Boolean),
  );
  if (opts.some((o) => o === "--no-strip-types" || o === "--no-experimental-strip-types")) return false;
  return true;
}

/** `discoverNodeDefaultTestFiles` 的结构化失败原因（调用方据此区分「空集」与「无法枚举」，不解析文案）。 */
export type NodeTestDiscoveryFailure = "empty" | "unreadable" | "symlink-dir" | "symlink-file";

/**
 * 枚举项目内与 Node 默认发现**完全等价**的测试文件集合（相对项目根、`/` 分隔、排序）；
 * 无法证明完整时返回 `{ ok:false, code, reason }`。
 *
 * 等价性依据（Node 内置 test_runner 源码 + Node 26.13.1 实测）：
 *   - `kPatterns = ['test','test 目录下递归通配','test-*','*[._-]test']`，`kFileExtensions = ['js','mjs','cjs']`
 *     （启用 --strip-types 时 + `ts,mts,cts`）；
 *   - Glob 在任意深度跳过 `.` 开头条目（目录与文件都跳过）与 `node_modules`（实测）。
 * 故命中条件：文件扩展名允许，且
 *   - 路径中存在目录段 `test`（任意深度，目录下任意扩展名文件）；或
 *   - basename（去扩展名）= `test` / 以 `test-` 开头；或
 *   - basename 以 `.test` / `_test` / `-test` 结尾：`*[._-]test` 中 `*` 允许为空 ⇒ `_test`/`-test`
 *     空前缀命中（实测 Node 加载 `_test.js`、`a/_test.js`、`x/-test.js`）；`.test` 为空前差点前缀文件名，
 *     已被隐藏条目规则排除（实测 Node 不加载 `.test.js`）。
 * `test-*` 是文件/目录名模式：`test-utils/e.js` 不命中（实测 Node 不加载）。
 * 符号链接：目录（Node 是否进入取决于匹配模式）与命中规则的文件链接无法静态证明等价 ⇒ 明确拒绝复用；
 * 断链忽略（Node 不加载）。
 */
export function discoverNodeDefaultTestFiles(projectDir: string): { ok: true; files: string[] } | { ok: false; code: NodeTestDiscoveryFailure; reason: string } {
  const stripTypes = process.features?.typescript !== undefined ? Boolean(process.features.typescript) : nodeStripTypesEnabled();
  const files: string[] = [];
  const problems: string[] = [];
  let failCode: NodeTestDiscoveryFailure | null = null;
  const noteProblem = (code: NodeTestDiscoveryFailure, msg: string): void => {
    failCode ??= code;
    problems.push(msg);
  };
  const exts: readonly string[] = stripTypes ? NODE_TEST_DEFAULT_EXTENSIONS : NODE_TEST_DEFAULT_EXTENSIONS.slice(0, 3);
  const hit = (relPath: string): boolean => {
    const normalized = relPath.replace(/\\/g, "/");
    const segs = normalized.split("/");
    const name = segs[segs.length - 1];
    const dot = name.lastIndexOf(".");
    if (dot < 0) return false;
    const ext = name.slice(dot + 1);
    if (!exts.includes(ext)) return false;
    const base = name.slice(0, dot);
    const dirs = segs.slice(0, -1);
    if (dirs.some((d) => d === "test")) return true;
    if (base === "test" || base.startsWith("test-")) return true;
    // Node kPatterns `*[._-]test`：`*` 可为空 ⇒ `_test`/`-test` 空前缀命中；`.test` 为空前差点前缀（被隐藏规则排除）。
    return base.endsWith(".test") || base.endsWith("_test") || base.endsWith("-test");
  };
  const isHidden = (name: string): boolean => name.startsWith(".");
  const visit = (abs: string, rel: string): void => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch (e: any) {
      noteProblem("unreadable", `${rel || "."}: ${e?.code ?? e?.message ?? "无法读取"}`);
      return;
    }
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (isHidden(e.name)) continue;
      if (e.isDirectory()) {
        if (e.name === "node_modules") continue;
        visit(join(abs, e.name), relPath);
      } else if (e.isSymbolicLink()) {
        let st;
        try {
          st = statSync(join(abs, e.name));
        } catch {
          continue; // 断链：Node 不加载
        }
        if (st.isDirectory()) {
          if (e.name === "node_modules") continue;
          noteProblem("symlink-dir", `存在符号链接目录，无法证明与 Node 默认发现严格等价：${relPath}`);
          continue;
        }
        if (st.isFile() && hit(relPath)) {
          noteProblem("symlink-file", `符号链接文件命中测试规则，无法证明 Node 是否计入：${relPath}`);
        }
      } else if (e.isFile()) {
        if (hit(relPath)) files.push(relPath);
      }
    }
  };
  visit(projectDir, "");
  if (problems.length > 0) return { ok: false, code: failCode ?? "unreadable", reason: problems.join("；") };
  files.sort();
  if (files.length === 0) return { ok: false, code: "empty", reason: "未发现 Node 默认测试文件（空集）" };
  return { ok: true, files };
}

function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

/** 影响测试输入的配置文件（存在时计入 `input_digest` 与 `config_digest`）。 */
export const TEST_GATE_CONFIG_FILES = [
  "core/tests/tier-manifest.json",
  "scripts/run-tests.mjs",
  "scripts/test-tier.mjs",
  "package.json",
  // g-760：普通项目的测试门禁配置（test_gate 段）同样影响测试输入。
  ".dsh-graph/config.json",
] as const;

/**
 * 计算候选身份：commit / tree / input_digest。
 *
 * `input_digest` 覆盖「影响测试输入」的全部内容：
 *  - `git diff HEAD --binary`（已暂存 + 未暂存 对 HEAD 的差异，含未提交改动）；
 *  - 未跟踪（非忽略）文件的路径 + 内容哈希（非版本化输入）；
 *  - {@link TEST_GATE_CONFIG_FILES} 中存在的配置文件内容（套件/运行器/包配置）。
 *
 * 任一变化（代码、测试、套件、未提交/未跟踪输入）⇒ `input_digest` 变 ⇒ 拒绝复用。
 */
export function computeCandidateIdentity(repoDir: string): TestGateCandidate {
  const commit = gitRun(repoDir, ["rev-parse", "HEAD"]).trim();
  const tree = gitRun(repoDir, ["rev-parse", "HEAD^{tree}"]).trim();
  const h = createHash("sha256");
  h.update("commit:" + commit + "\n");
  h.update("tree:" + tree + "\n");
  try {
    h.update("diff:" + sha256(gitRun(repoDir, ["diff", "HEAD", "--binary"])) + "\n");
  } catch {
    h.update("diff:none\n");
  }
  let untracked: string[] = [];
  try {
    untracked = gitRun(repoDir, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean).sort();
  } catch {
    untracked = [];
  }
  for (const rel of untracked) {
    let content = "";
    try {
      content = sha256(readFileSync(join(repoDir, rel)));
    } catch {
      content = "unreadable";
    }
    h.update("untracked:" + rel + ":" + content + "\n");
  }
  for (const rel of TEST_GATE_CONFIG_FILES) {
    const p = join(repoDir, rel);
    if (existsSync(p)) {
      try {
        h.update("config:" + rel + ":" + sha256(readFileSync(p)) + "\n");
      } catch {
        h.update("config:" + rel + ":unreadable\n");
      }
    }
  }
  return { commit, tree, input_digest: h.digest("hex") };
}

/** 套件/配置版本摘要（`config_digest`）：对存在的配置文件取哈希再 sha256。 */
export function computeConfigDigest(repoDir: string): string {
  const h = createHash("sha256");
  let any = false;
  for (const rel of TEST_GATE_CONFIG_FILES) {
    const p = join(repoDir, rel);
    if (existsSync(p)) {
      try {
        h.update(rel + ":" + sha256(readFileSync(p)) + "\n");
        any = true;
      } catch {
        /* 读不到不计入 */
      }
    }
  }
  return any ? "cfg-" + h.digest("hex").slice(0, 16) : "none";
}

/** 影响测试结果的环境变量（纳入环境指纹；任一变化 ⇒ 指纹变化 ⇒ 拒绝复用）。 */
export const TEST_GATE_ENV_VARS = [
  "DSH_GRAPH_SHARED_HOST_STACK_DIR",
  "DSH_GRAPH_HOST_PROFILE",
  "NODE_ENV",
  "TEST_GATE_ENV",
] as const;

/** 计算环境指纹（node 版本 / 平台 / 架构 + 影响测试的环境变量）。 */
export function computeEnvironmentFingerprint(env: Record<string, string | undefined> = process.env): TestGateEnvironment {
  const node = process.version;
  const platform = process.platform;
  const arch = process.arch;
  const h = createHash("sha256");
  h.update(JSON.stringify({ node, platform, arch }));
  for (const name of TEST_GATE_ENV_VARS) {
    const v = env[name];
    if (typeof v === "string" && v.trim()) h.update(`${name}=${v.trim()}\n`);
  }
  return { fingerprint: "env-" + h.digest("hex").slice(0, 16), node, platform, arch };
}

/** 凭证目录（`<goalDir>/credentials`）。 */
export function credentialsDirOf(goalDir: string): string {
  return join(goalDir, CREDENTIALS_DIR);
}

/** 规范化凭证 id（只允许安全字符）。 */
function safeCredentialId(id: string): string {
  const s = String(id ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(s)) throw new Error("非法凭证 id");
  return s;
}

/** 写入一份凭证（落盘 `<goalDir>/credentials/<id>.json`，事件先行 `gate.credential.created`）。 */
export function writeTestGateCredential(
  root: string,
  goalDir: string,
  credential: TestGateCredential,
  opts: { actor?: string } = {},
): TestGateCredential {
  if (!isWellFormedCredential(credential)) throw new Error("凭证结构不完整，拒绝落盘");
  const id = safeCredentialId(credential.id);
  const dir = credentialsDirOf(goalDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.json`);
  appendEvent(root, {
    actor: opts.actor ?? `agent:${String(credential.role || "executor")}`,
    event: GATE_EVENT_CREATED,
    goal: credential.goal,
    details: {
      credential_id: id,
      attempt: credential.attempt,
      role: credential.role,
      level: credential.gate.level,
      command: credential.gate.command,
      tier: credential.gate.level,
      targets: credential.gate.targets,
      exit_code: credential.result.exit_code,
      pass: credential.result.pass,
      fail: credential.result.fail,
      skip: credential.result.skip,
      cancel: credential.result.cancel,
      todo: credential.result.todo,
      candidate_commit: credential.candidate.commit,
      tree: credential.candidate.tree,
      input_digest: credential.candidate.input_digest,
      environment_fingerprint: credential.environment.fingerprint,
      criteria_digest: credential.criteria?.digest ?? null,
      criteria_revision: credential.criteria?.revision ?? null,
      log_ref: credential.result.log_ref,
      created_at: credential.created_at,
    },
  });
  writeFileSync(file, JSON.stringify(credential, null, 2) + "\n", "utf8");
  return credential;
}

/** 读取一份凭证（不存在/坏文件 ⇒ null）。 */
export function readTestGateCredential(goalDir: string, id: string): TestGateCredential | null {
  try {
    const raw = readFileSync(join(credentialsDirOf(goalDir), `${safeCredentialId(id)}.json`), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return isWellFormedCredential(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 列出某目标目录下全部凭证（按 created_at 升序；坏文件跳过）。 */
export function listTestGateCredentials(goalDir: string): TestGateCredential[] {
  const dir = credentialsDirOf(goalDir);
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: TestGateCredential[] = [];
  for (const n of names) {
    const c = readTestGateCredential(goalDir, n.slice(0, -5));
    if (c) out.push(c);
  }
  out.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return out;
}

/** g-760 att-005：一棵已测树（按 commit/tree 归并的凭证事实；只读、确定性）。 */
export interface TestGateTestedTreeRecord {
  credential_id: string;
  role: string;
  attempt: string;
  level: string;
  command: string;
  clean_pass: boolean;
  exit_code: number | null;
  pass: number;
  fail: number;
  skip: number;
  cancel: number;
  todo: number;
  environment_fingerprint: string;
  input_digest: string;
  log_ref: string;
  created_at: string;
}

export interface TestGateTestedTree {
  /** 树身份：凭证真实运行时的 commit / tree（可辨候选树与合并后/最终树）。 */
  commit: string;
  tree: string;
  /** candidate = 匹配某 attempt 记录的候选 commit；workspace-head = 共享工作区当前 HEAD；other = 合并后/最终/其他树。 */
  kind: "candidate" | "workspace-head" | "other";
  /** kind=candidate 时对应的 attempt id（可能多个）。 */
  attempts: string[];
  records: TestGateTestedTreeRecord[];
}

function sameCommitPrefix(a: string, b: string): boolean {
  const x = String(a ?? "").trim().toLowerCase();
  const y = String(b ?? "").trim().toLowerCase();
  if (!x || !y) return false;
  return x === y || (x.length >= 7 && y.startsWith(x)) || (y.length >= 7 && x.startsWith(y));
}

/** 读取目标内各 attempt 记录的候选 commit（收尾固化的 candidate_commit，回落 worktree.head）。 */
function attemptCandidateCommits(goalDir: string): Array<{ attempt: string; commit: string }> {
  const out: Array<{ attempt: string; commit: string }> = [];
  let names: string[] = [];
  try {
    names = readdirSync(join(goalDir, "attempts"));
  } catch {
    return out;
  }
  for (const name of names) {
    if (!name.startsWith("att-")) continue;
    try {
      const txt = readFileSync(join(goalDir, "attempts", name, "attempt.md"), "utf8");
      const m = /^---\n([\s\S]*?)\n---/.exec(txt);
      if (!m) continue;
      const meta = JSON.parse(m[1]) as any;
      const frozen = typeof meta?.candidate_commit === "string" ? meta.candidate_commit.trim() : "";
      const wt = meta?.worktree && typeof meta.worktree === "object" && typeof meta.worktree.head === "string" ? meta.worktree.head.trim() : "";
      const commit = frozen || wt;
      if (commit) out.push({ attempt: name, commit });
    } catch {
      /* 单个 attempt 读不到不影响其余事实 */
    }
  }
  out.sort((a, b) => a.attempt.localeCompare(b.attempt));
  return out;
}

/**
 * g-760 att-005：收集本目标**全部凭证**按树身份（commit/tree）归并的「已测层级」记录。
 *
 * 只认真实运行落盘的凭证（`<goalDir>/credentials/*.json`）；未经凭证的裸测试没有机器记录，
 * 不在此表、不算「已测」。只读、零写盘、确定性（同一文件集给同一结果，不含当前时刻）。
 */
export function collectTestGateTestedTrees(root: string, goal: string): TestGateTestedTree[] {
  let goalDir: string;
  try {
    goalDir = goalDirFor(root, goal);
  } catch {
    return [];
  }
  const creds = listTestGateCredentials(goalDir);
  if (creds.length === 0) return [];
  const attempts = attemptCandidateCommits(goalDir);
  let workspaceHead: string | null = null;
  try {
    workspaceHead = gitRun(resolve(dirname(root)), ["rev-parse", "HEAD"]).trim() || null;
  } catch {
    workspaceHead = null;
  }
  const groups = new Map<string, TestGateTestedTree>();
  for (const c of creds) {
    const commit = String(c.candidate?.commit ?? "").trim();
    const tree = String(c.candidate?.tree ?? "").trim();
    const key = `${commit}:${tree}`;
    let g = groups.get(key);
    if (!g) {
      const matched = attempts.filter((a) => sameCommitPrefix(a.commit, commit)).map((a) => a.attempt);
      const kind: TestGateTestedTree["kind"] = matched.length > 0
        ? "candidate"
        : (workspaceHead && sameCommitPrefix(workspaceHead, commit) ? "workspace-head" : "other");
      g = { commit, tree, kind, attempts: matched, records: [] };
      groups.set(key, g);
    }
    const clean = resultIsCleanPass(c.result);
    g.records.push({
      credential_id: c.id,
      role: String(c.role ?? ""),
      attempt: String(c.attempt ?? ""),
      level: String(c.gate?.level ?? ""),
      command: String(c.gate?.command ?? ""),
      clean_pass: clean.ok,
      exit_code: c.result?.exit_code ?? null,
      pass: c.result?.pass ?? -1,
      fail: c.result?.fail ?? -1,
      skip: c.result?.skip ?? -1,
      cancel: c.result?.cancel ?? -1,
      todo: c.result?.todo ?? -1,
      environment_fingerprint: String(c.environment?.fingerprint ?? ""),
      input_digest: String(c.candidate?.input_digest ?? ""),
      log_ref: String(c.result?.log_ref ?? ""),
      created_at: String(c.created_at ?? ""),
    });
  }
  const order: Record<string, number> = { candidate: 0, "workspace-head": 1, other: 2 };
  return [...groups.values()].sort((a, b) =>
    (order[a.kind] - order[b.kind])
    || a.commit.localeCompare(b.commit)
    || a.tree.localeCompare(b.tree));
}

/** 共享凭证只读接口：给评审/主管侧「按 attempt 找最新凭证」。 */
export function latestCredentialFor(
  goalDir: string,
  opts: { attempt?: string | null; level?: string | null } = {},
): TestGateCredential | null {
  const all = listTestGateCredentials(goalDir);
  const filtered = all.filter((c) => {
    if (opts.attempt && c.attempt !== opts.attempt) return false;
    if (opts.level && c.gate.level !== opts.level) return false;
    return true;
  });
  return filtered.length > 0 ? filtered[filtered.length - 1] : null;
}

/**
 * 记录一次复用决策事件（`gate.credential.reused` / `gate.credential.rejected`）。
 * 返回带事件字段的决策（供调用方展示「复用原因与来源」）。
 */
export function recordGateReuseDecision(
  root: string,
  goal: string,
  input: {
    role: TestGateRole | string;
    credential?: TestGateCredential | null;
    credential_id?: string | null;
    required_level: string;
    decision: CredentialReuseDecision;
    actor?: string;
    attempt?: string | null;
    source?: string | null;
    /** g-752：本次复用判定所依据的当前判据快照/版本。 */
    criteria_digest?: string | null;
    criteria_revision?: number | null;
  },
): void {
  const ev = input.decision.reusable ? GATE_EVENT_REUSED : GATE_EVENT_REJECTED;
  appendEvent(root, {
    actor: input.actor ?? `agent:${String(input.role || "executor")}`,
    event: ev,
    goal,
    details: {
      credential_id: input.credential?.id ?? input.credential_id ?? null,
      role: input.role,
      attempt: input.attempt ?? null,
      required_level: input.required_level,
      provided_level: input.credential?.gate.level ?? null,
      reusable: input.decision.reusable,
      reasons: input.decision.reasons,
      summary: input.decision.summary,
      source: input.source ?? (input.credential ? `<goalDir>/credentials/${input.credential.id}.json` : null),
      candidate_commit: input.credential?.candidate.commit ?? null,
      environment_fingerprint: input.credential?.environment.fingerprint ?? null,
      command: input.credential?.gate.command ?? null,
      log_ref: input.credential?.result.log_ref ?? null,
      credential_criteria_digest: input.credential?.criteria?.digest ?? null,
      credential_criteria_revision: input.credential?.criteria?.revision ?? null,
      criteria_digest: input.criteria_digest ?? input.credential?.criteria?.digest ?? null,
      criteria_revision: input.criteria_revision ?? input.credential?.criteria?.revision ?? null,
    },
  });
}

/**
 * 三角色门禁执行/复用计数（回放 `gate.*` 事件，可核对）：按角色统计执行（created）、
 * 复用（reused）、拒绝（rejected）次数；`executions_total` = 全部实际运行次数。
 */
export function testGateCounts(
  root: string,
  goal: string,
): {
  executions_total: number;
  reuses_total: number;
  rejections_total: number;
  by_role: Record<string, { executions: number; reuses: number; rejections: number }>;
  events: Array<{ event: string; role: string | null; credential_id: string | null; level: string | null; summary: string | null; source: string | null }>;
} {
  const by_role: Record<string, { executions: number; reuses: number; rejections: number }> = {};
  const roll = (role: string) => {
    if (!by_role[role]) by_role[role] = { executions: 0, reuses: 0, rejections: 0 };
    return by_role[role];
  };
  let executions = 0;
  let reuses = 0;
  let rejections = 0;
  const events: Array<{ event: string; role: string | null; credential_id: string | null; level: string | null; summary: string | null; source: string | null }> = [];
  let all: any[] = [];
  try {
    all = readEvents(root) as any[];
  } catch {
    all = [];
  }
  for (const ev of all) {
    if (ev?.goal !== goal) continue;
    if (!(GATE_EVENT_NAMES as readonly string[]).includes(String(ev.event))) continue;
    const d = ev.details ?? {};
    const role = typeof d.role === "string" && d.role.trim() ? d.role.trim() : null;
    if (ev.event === GATE_EVENT_CREATED) {
      executions += 1;
      if (role) roll(role).executions += 1;
    } else if (ev.event === GATE_EVENT_REUSED) {
      reuses += 1;
      if (role) roll(role).reuses += 1;
    } else if (ev.event === GATE_EVENT_REJECTED) {
      rejections += 1;
      if (role) roll(role).rejections += 1;
    }
    events.push({
      event: String(ev.event),
      role,
      credential_id: d.credential_id == null ? null : String(d.credential_id),
      level: (d.level ?? d.required_level ?? null) == null ? null : String(d.level ?? d.required_level),
      summary: d.summary == null ? null : String(d.summary),
      source: d.source == null ? null : String(d.source),
    });
  }
  return { executions_total: executions, reuses_total: reuses, rejections_total: rejections, by_role, events };
}

/** 从 `gate.credential.created` 事件里找本目标/本 attempt 的凭证 id 列表（事件为真源，按出现顺序）。 */
function credentialIdsForAttempt(root: string, goal: string, attempt?: string | null): string[] {
  const ids: string[] = [];
  try {
    for (const ev of readEvents(root) as any[]) {
      if (ev?.goal !== goal || ev.event !== GATE_EVENT_CREATED) continue;
      const d = ev.details ?? {};
      if (attempt && String(d.attempt ?? "") !== String(attempt)) continue;
      if (typeof d.credential_id === "string" && d.credential_id.trim()) {
        const id = d.credential_id.trim();
        if (!ids.includes(id)) ids.push(id);
      }
    }
  } catch {
    /* 事件流读不到 ⇒ 空 */
  }
  return ids;
}

/**
 * 供评审/主管复用的入口：在目标目录找该 attempt 的门禁凭证并按当前候选/环境/所需层级判定是否可复用。
 *
 * 候选池 = 事件流 `gate.credential.created` 登记的本 attempt 凭证 id（事件为真源；缺事件时回落到
 * 目录内该 attempt 的全部凭证）。**优先**采用任一可复用的凭证（如执行者的最终门禁凭证）；没有可复用
 * 凭证时，报告最新一份凭证的拒绝原因（含 reviewed targeted 补测凭证不会顶掉执行者的全量凭证）。
 */
export function decideTestGateReuse(
  root: string,
  goalDir: string,
  opts: {
    goal: string;
    attempt?: string | null;
    repoDir: string;
    required_level: string;
    /** 明确指定凭证 id（缺省评估本 attempt 的全部凭证，优先可复用的那份）；仍要按判定函数验证。 */
    credential_id?: string | null;
    env?: Record<string, string | undefined>;
  },
): { credential: TestGateCredential | null; credential_id: string | null; decision: CredentialReuseDecision; expectation: CredentialExpectation } {
  const candidate = computeCandidateIdentity(opts.repoDir);
  const env = computeEnvironmentFingerprint(opts.env ?? process.env);
  const criteriaState = readGoalCriteriaState(root, opts.goal);
  const expectation: CredentialExpectation = {
    level: opts.required_level,
    candidate,
    environment_fingerprint: env.fingerprint,
    ...(criteriaState ? { criteria: { digest: criteriaState.digest, revision: criteriaState.revision } } : {}),
  };
  // 候选凭证池（按 created_at 升序，最新优先评估）。
  let pool: TestGateCredential[] = [];
  if (opts.credential_id) {
    const one = readTestGateCredential(goalDir, opts.credential_id);
    pool = one ? [one] : [];
  } else {
    const eventIds = credentialIdsForAttempt(root, opts.goal, opts.attempt ?? null);
    const byId = new Map<string, TestGateCredential>();
    for (const id of eventIds) {
      const c = readTestGateCredential(goalDir, id);
      if (c) byId.set(c.id, c);
    }
    if (byId.size === 0) {
      for (const c of listTestGateCredentials(goalDir)) {
        if (opts.attempt && c.attempt !== opts.attempt) continue;
        byId.set(c.id, c);
      }
    }
    pool = [...byId.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }
  if (pool.length === 0) {
    const decision: CredentialReuseDecision = {
      reusable: false,
      reasons: [{ code: "missing", detail: "未找到可核验的门禁凭证" }],
      summary: "拒绝复用（需重跑）：未找到可核验的门禁凭证",
    };
    return { credential: null, credential_id: null, decision, expectation };
  }
  // 最新优先：任一凭证可复用即采用（不因后补的针对性补测凭证顶掉有效全量凭证）。
  let best: { credential: TestGateCredential; decision: CredentialReuseDecision } | null = null;
  let latestRejected: { credential: TestGateCredential; decision: CredentialReuseDecision } | null = null;
  for (let i = pool.length - 1; i >= 0; i--) {
    const c = pool[i];
    // g-752：旧版凭证（无 criteria 绑定）仅在能证明「凭证之后判据未修订」时按未绑定兼容处理；
    // 判据有正式修订后，旧凭证必须按 criteria_unbound 拒绝。
    const expectForCredential = c.criteria
      ? expectation
      : (() => {
          if (!expectation.criteria || criteriaRevisedAfterCredential(root, opts.goal, c)) return expectation;
          const { criteria: _omit, ...rest } = expectation;
          return rest;
        })();
    const d = evaluateCredentialReuse(c, expectForCredential);
    if (d.reusable) {
      best = { credential: c, decision: d };
      break;
    }
    if (!latestRejected) latestRejected = { credential: c, decision: d };
  }
  const pick = best ?? latestRejected!;
  return {
    credential: pick.credential,
    credential_id: pick.credential.id,
    decision: pick.decision,
    expectation,
  };
}

/** 由真实门禁运行记录构造凭证（供 `scripts/test-gate-credential.mjs` 调用；不信任自述）。 */
export function buildTestGateCredential(input: {
  id: string;
  goal: string;
  attempt: string;
  role: TestGateRole | string;
  repoDir: string;
  level: string;
  command: string;
  config_digest?: string;
  targets: number;
  result: TestGateResult;
  created_at: string;
  env?: Record<string, string | undefined>;
  /** g-752：产生凭证时的判据快照绑定（真实入口写入；缺省不写入以保留旧调用形状）。 */
  criteria?: TestGateCriteriaBinding;
}): TestGateCredential {
  const candidate = computeCandidateIdentity(input.repoDir);
  const environment = computeEnvironmentFingerprint(input.env ?? process.env);
  const credential: TestGateCredential = {
    version: TEST_GATE_CREDENTIAL_VERSION,
    id: input.id,
    goal: input.goal,
    attempt: input.attempt,
    role: input.role,
    gate: {
      level: input.level,
      command: input.command,
      config_digest: input.config_digest ?? computeConfigDigest(input.repoDir),
      targets: input.targets,
    },
    candidate,
    environment,
    result: input.result,
    created_at: input.created_at,
    ...(input.criteria ? { criteria: input.criteria } : {}),
  };
  return credential;
}

/* ============================================================================
 * g-752：判据快照/版本（G-01）
 *  - 判据正文仍是可读 Markdown；验收凭证/事件只引用摘要、修订序号与只读快照；
 *  - 摘要基于 criteriaItems（与目标文件同源），任何判据文本变化都会改变摘要；
 *  - 修订序号由每次 criteria.confirmed / criteria.updated 递增（meta.criteria_revision 与事件计数取较大值，
 *    旧目标无 meta 时以事件计数回放，保持兼容）。
 * ========================================================================== */

/** 判据条目摘要（稳定、可跨进程复算；基于 criteriaItems 的原始条目含序号）。 */
export function criteriaDigestOf(items: string[]): string {
  const normalized = (items ?? []).map((s) => String(s ?? "").trim()).filter(Boolean);
  return "crit-" + sha256(JSON.stringify(normalized)).slice(0, 24);
}

/** 判据正式修订事件名（与别处写入方一致；用于修订序号回放与「凭证之后是否修订」判定）。 */
const CRITERIA_REVISION_EVENTS = ["criteria.confirmed", "criteria.updated"] as const;

function criteriaRevisionFromEvents(root: string, goal: string): number {
  try {
    let n = 0;
    for (const ev of readEvents(root) as any[]) {
      if (ev?.goal === goal && (CRITERIA_REVISION_EVENTS as readonly string[]).includes(String(ev.event))) n += 1;
    }
    return n;
  } catch {
    return 0;
  }
}

export interface GoalCriteriaState {
  items: string[];
  digest: string;
  revision: number;
}

/** 读取目标的当前判据快照（判据原文、摘要、修订序号）。读不到/坏文件 ⇒ null。 */
export function readGoalCriteriaState(root: string, goal: string, goalFile?: string): GoalCriteriaState | null {
  try {
    const file = goalFile ?? findGoalFileImpl(root, goal);
    const doc = parseDoc(readFileSync(file, "utf8"));
    const items = criteriaItems(doc.body);
    const digest = criteriaDigestOf(items);
    const metaRevRaw = Number(doc.meta?.criteria_revision);
    const metaRev = Number.isFinite(metaRevRaw) && metaRevRaw > 0 ? Math.floor(metaRevRaw) : 0;
    const revision = Math.max(metaRev, criteriaRevisionFromEvents(root, goal));
    return { items, digest, revision };
  } catch {
    return null;
  }
}

/** 判据快照绑定（日志/凭证共用形状）。 */
export function criteriaBindingFromState(state: GoalCriteriaState): TestGateCriteriaBinding {
  return { digest: state.digest, revision: state.revision, items: [...state.items] };
}

/**
 * 旧版凭证（无 criteria 绑定）是否可沿用：仅当事件流能证明「该凭证创建之后没有任何判据正式修订」。
 * 无法找到该凭证的 created 事件（无法证明）⇒ 返回 true（按已修订处理、拒绝绑定缺失的旧凭证）。
 */
function criteriaRevisedAfterCredential(root: string, goal: string, credential: TestGateCredential): boolean {
  try {
    const events = readEvents(root) as any[];
    let credIndex = -1;
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev?.goal !== goal || ev.event !== GATE_EVENT_CREATED) continue;
      if (String(ev?.details?.credential_id ?? "") !== String(credential.id ?? "")) continue;
      credIndex = i;
      break;
    }
    if (credIndex < 0) return true;
    for (let i = credIndex + 1; i < events.length; i++) {
      const ev = events[i];
      if (ev?.goal === goal && (CRITERIA_REVISION_EVENTS as readonly string[]).includes(String(ev.event))) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/** 解析目标目录（`<root>/…/goals/<goal>/goal.md` 的父目录）。 */
export function goalDirFor(root: string, goal: string): string {
  const file = findGoalFileImpl(root, goal);
  return dirname(file);
}

/** 规范化 goal 目录（realpath 若存在）。 */
export function canonicalGoalDir(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

/** 未设置 `acceptance_tier` 时的固定缺省所需层级（不得由凭证自授层级）。 */
export const TEST_GATE_DEFAULT_REQUIRED_LEVEL = "full";

/** 合法的所需层级枚举（四个日常层级；attempt/goal 的 `acceptance_tier` 只接受这些值）。 */
export function isValidAcceptanceTier(v: unknown): v is string {
  return typeof v === "string" && (TEST_GATE_TIERS as readonly string[]).includes(v.trim());
}

/**
 * g-760：普通项目配置声明的**自定义层级名**（非日常层/非 focused/files；`isValidAcceptanceTier` 之外的
 * 合法层级标识）。用于 `resolveRequiredLevel` 接受项目配置的自定义层级并判定复用。
 */
export function isValidConfigLevel(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const s = v.trim();
  // 只接受纯标识符（不含 `/`）⇒ 自然排除 `focused/<topic>` 与 `files`（代码层无相对路径分隔符手术）。
  if (s === "files") return false;
  return /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(s);
}

/**
 * 解析「所需门禁层级」：attempt 记录的 `acceptance_tier`（g-744 派发时写入）→ goal 的 `acceptance_tier`
 * → 项目配置 `.dsh-graph/config.json` 的 `test_gate.level`（g-760：普通用户项目自有测试命令声明）
 * → 固定缺省 `"full"`。
 *
 * **不得**用「本 attempt 最新凭证的层级」自授所需层级：那会让 `tierCovers(gate.level, required)` 恒成立，
 * 低层（shakedown）凭证即可自我证明「所需层就是 shakedown」。未设置或取值非法 ⇒ 固定缺省 `full`
 * （fail-closed：低层凭证覆盖不了 full）。
 * 读取均为只读；读不到就回落，绝不抛错。
 */
export function resolveRequiredLevel(root: string, goal: string, attempt?: string | null, goalDirIn?: string | null, candidateDir?: string | null): string {
  try {
    const dir = goalDirIn ?? goalDirFor(root, goal);
    if (attempt) {
      const attFile = join(dir, "attempts", String(attempt), "attempt.md");
      if (existsSync(attFile)) {
        const txt = readFileSync(attFile, "utf8");
        const m = /^---\n([\s\S]*?)\n---/.exec(txt);
        if (m) {
          try {
            const meta = JSON.parse(m[1]);
            // 枚举校验：非法值不采纳（回落 goal / 缺省），不把任意字符串当所需层级。
            if (isValidAcceptanceTier(meta?.acceptance_tier)) return meta.acceptance_tier.trim();
          } catch {
            /* 非 JSON frontmatter：忽略 */
          }
        }
      }
    }
    const goalFile = findGoalFileImpl(root, goal);
    const gtxt = readFileSync(goalFile, "utf8");
    const gm = /^---\n([\s\S]*?)\n---/.exec(gtxt);
    if (gm) {
      try {
        const meta = JSON.parse(gm[1]);
        if (isValidAcceptanceTier(meta?.acceptance_tier)) return meta.acceptance_tier.trim();
      } catch {
        /* 非 JSON frontmatter：忽略 */
      }
    }
  } catch {
    /* 读取失败 ⇒ 回落 */
  }
  // g-760：普通用户项目在 `.dsh-graph/config.json` 的 test_gate.level 声明自有测试层级名
  // （如 `test`）；只在 attempt/goal 都未设时生效，非法值不采纳。
  try {
    const tgLevel = readProjectTestGateConfig(root)?.level ?? null;
    if (tgLevel && isValidAcceptanceTier(tgLevel)) return tgLevel;
    if (tgLevel && isValidConfigLevel(tgLevel)) return tgLevel.trim();
  } catch {
    /* 读不到 ⇒ 回落缺省 */
  }
  // g-760 att-003/att-005：候选目录（隔离 worktree）的 test_gate.level（自动配置写共享根并镜像到候选；
  // 共享未配置时以候选配置兜底；不认则回落 full）。
  if (candidateDir && typeof candidateDir === "string" && candidateDir.trim()) {
    try {
      const cand = readTestGateConfigInDir(candidateDir);
      const tgLevel = cand?.level ?? null;
      if (tgLevel && isValidAcceptanceTier(tgLevel)) return tgLevel;
      if (tgLevel && isValidConfigLevel(tgLevel)) return tgLevel.trim();
    } catch {
      /* 读不到 ⇒ 回落缺省 */
    }
  }
  return TEST_GATE_DEFAULT_REQUIRED_LEVEL;
}

/**
 * 解析 attempt 的「有效源码树」目录（用于凭证的候选/环境核对）：
 * attempt 记录有隔离工作树路径且目录存在 ⇒ 用该工作树；`worktree===false` 或缺失 ⇒ `dirname(root)`
 * （看板根 `<repo>/.dsh-graph` 的父目录即项目仓库根）。
 */
export function repoDirForAttempt(root: string, goal: string, attempt?: string | null): string {
  try {
    const dir = goalDirFor(root, goal);
    if (attempt) {
      const attFile = join(dir, "attempts", String(attempt), "attempt.md");
      if (existsSync(attFile)) {
        const txt = readFileSync(attFile, "utf8");
        const m = /^---\n([\s\S]*?)\n---/.exec(txt);
        if (m) {
          try {
            const meta = JSON.parse(m[1]);
            const wt = meta?.worktree;
            if (wt && typeof wt === "object" && typeof wt.path === "string" && wt.path.trim() && existsSync(wt.path)) {
              return wt.path;
            }
          } catch {
            /* 非 JSON frontmatter：忽略 */
          }
        }
      }
    }
  } catch {
    /* 读不到 ⇒ 回落 */
  }
  return resolve(dirname(root));
}

/**
 * 主管（resolveAccept）/评审（dispatchReview）共用的凭证复用判定入口：
 * 在目标目录找该 attempt 最新凭证，按**当前有效源码树**的候选身份与当前环境指纹判定；
 * 不抛错。返回 `{credential_id, decision, role_counts}`（调用方决定是否记录事件）。
 */
export function evaluateGateReuseForAttempt(
  root: string,
  goal: string,
  attempt: string | null | undefined,
  role: string,
  opts: { env?: Record<string, string | undefined>; repoDir?: string; required_level?: string } = {},
): { found: boolean; credential_id: string | null; credential: TestGateCredential | null; decision: CredentialReuseDecision; required_level: string; repo_dir: string; criteria_digest: string | null; criteria_revision: number | null } {
  let goalDir: string | null = null;
  try {
    goalDir = goalDirFor(root, goal);
  } catch {
    goalDir = null;
  }
  // 共享配置为主；隔离 worktree 的镜像/旧版候选配置同样参与层级解析（共享未配置时兜底）；
  // 未给 repoDir 时按 attempt 记录解析。
  let repoDir: string;
  try {
    repoDir = opts.repoDir ?? repoDirForAttempt(root, goal, attempt);
  } catch {
    repoDir = resolve(dirname(root));
  }
  const required = opts.required_level ?? resolveRequiredLevel(root, goal, attempt, goalDir, repoDir);
  if (!goalDir) {
    return {
      found: false,
      credential_id: null,
      credential: null,
      decision: { reusable: false, reasons: [{ code: "missing", detail: "未找到可核验的门禁凭证" }], summary: "拒绝复用（需重跑）：未找到可核验的门禁凭证" },
      required_level: required,
      repo_dir: opts.repoDir ?? resolve(dirname(root)),
      criteria_digest: null,
      criteria_revision: null,
    };
  }
  const criteriaState = readGoalCriteriaState(root, goal);
  const r = decideTestGateReuse(root, goalDir, {
    goal,
    attempt: attempt ?? null,
    repoDir,
    required_level: required,
    env: opts.env,
  });
  return {
    found: r.credential !== null,
    credential_id: r.credential_id,
    credential: r.credential,
    decision: r.decision,
    required_level: required,
    repo_dir: repoDir,
    criteria_digest: criteriaState?.digest ?? null,
    criteria_revision: criteriaState?.revision ?? null,
  };
}

/* ============================================================================
 * g-760 att-003：普通项目首次初始化/首次派发前自动发现并一次配置门禁（IO）
 * ========================================================================== */

export interface AutoTestGateResult {
  /** 是否已具备可用门禁（既有正确配置/清单，或本次自动写入）。 */
  configured: boolean;
  /** 本次是否写入了 `.dsh-graph/config.json` 的 test_gate 段（只写一次）。 */
  written: boolean;
  level: string | null;
  command: string | null;
  reason: string;
  /** 无法自动确定/不支持时给用户的具体提示（所需配置）。 */
  hint: string | null;
  /** 结构化提示（en 渲染不出现汉字；缺省时由 reason/hint 不会进入 en prompt）。 */
  hint_en?: string | null;
}

/** 自动配置的 kind（供 en 渲染选择英文固定文案）。 */
export interface AutoTestGateResultExtra {
  kind?: "keep" | "configure" | "no-auto";
}

/** en 文案（不依赖 zh 文本；供英文 prompt 的配置提示段使用）。 */
export function enAutoGateHint(extra: { hint_en?: string | null; kind?: string } | null | undefined): string {
  const h = extra?.hint_en?.trim();
  if (h) return h;
  if (extra?.kind === "configure") return "test_gate was auto-configured (level=test, test_commands.test=\"node --test\")";
  if (extra?.kind === "keep") return "existing test_gate / tier-manifest configuration is kept as-is";
  return "set test_gate in .dsh-graph/config.json (e.g. {\"test\": \"node --test\"}) or make node --test discoverable in package.json";
}

function readProjectTestScript(projectDir: string): { present: boolean; test: string | null } {
  try {
    const p = join(projectDir, "package.json");
    if (!existsSync(p)) return { present: false, test: null };
    const pkg = JSON.parse(readFileSync(p, "utf8")) as any;
    const t = pkg?.scripts?.test;
    return { present: true, test: typeof t === "string" && t.trim() ? t.trim() : null };
  } catch {
    return { present: false, test: null };
  }
}

/**
 * 普通项目「自动发现并一次配置门禁」规划（纯判定，IO 由调用方/本文件包装）：
 * 返回写入计划（不写盘），供公开配置工作流与首次派发前共用同一口径。
 */
export function planProjectAutoTestGate(
  root: string,
  projectDir: string,
  existingOverride?: { level: string | null; test_commands: Record<string, string>; levels: Record<string, unknown> } | null,
): AutoTestGatePlan & { project_dir: string; discovery: { ok: boolean; files?: string[]; reason?: string; code?: NodeTestDiscoveryFailure } | null } {
  const existing = existingOverride ?? readProjectTestGateConfig(root);
  const hasTierManifest = existsSync(join(projectDir, "core", "tests", "tier-manifest.json"));
  const hasTierManifestRoot = existsSync(join(resolve(dirname(root)), "core", "tests", "tier-manifest.json"));
  if (hasTierManifest || hasTierManifestRoot) {
    return { kind: "keep", reason: "项目已有 core/tests/tier-manifest.json（dsh-graph 分层清单）；保留原配置，不写入 test_gate", project_dir: projectDir, discovery: null };
  }
  const pkg = readProjectTestScript(projectDir);
  // 只对 Node 项目枚举 Node 默认发现集（非 Node 不写死 Node）。
  let discovery: { ok: boolean; files?: string[]; reason?: string; code?: NodeTestDiscoveryFailure } | null = null;
  if (pkg.present) discovery = discoverNodeDefaultTestFiles(projectDir);
  // 空集（ok=false 且 reason 为「未发现 Node 默认测试文件（空集）」）不是「无法枚举」：
  // 明确按空集提示（不写 test_gate），避免消息误导。
  const isEmptyDiscovery = discovery !== null && discovery.ok === false && discovery.code === "empty";
  const plan = isEmptyDiscovery
    ? {
        kind: "no-auto" as const,
        reason: "项目未发现任何 Node 默认测试文件（test/ tests/ *.test.js 等）",
        hint: "在项目中添加 Node 测试（如 test/*.test.js），或在 .dsh-graph/config.json 配置 test_gate",
        hint_en: "no Node default test files found (test/ tests/ *.test.js ...); add tests or configure test_gate",
      }
    : planAutoTestGate({
        hasTierManifest: false,
        existing,
        packageTestScript: pkg.test,
        packageJsonPresent: pkg.present,
        nodeTestFiles: discovery && discovery.ok ? discovery.files ?? [] : null,
      });
  return { ...plan, project_dir: projectDir, discovery };
}

/** 公开配置工作流：`goal-graph test-gate-config`（以及首次派发前自动调用）。
 *  **落点对齐（g-760 att-005）**：普通项目的 `test_gate` 写在共享 workspace `.dsh-graph/config.json`
 *  （`root`；合并后/最终树与 reviewer/supervisor 都读它），并在共享事件流记录一次 `project.config_set`。
 *  隔离候选树若存在/需要，再镜像一份到 `<candidate>/.dsh-graph/config.json`（纳入候选输入身份，
 *  不重复记事件；候选已有不同配置时原样保留）。显式 `configRoot` 只用于公开配置/测试的定向写入。 */
export function autoConfigureProjectTestGate(
  root: string,
  opts: { actor: string; projectDir?: string | null; configRoot?: string | null; write?: (patch: any) => void },
): AutoTestGateResult {
  const projectDir = opts.projectDir ?? resolve(dirname(root));
  const isSharedRoot = resolve(projectDir) === resolve(dirname(root));
  const candBoard = isSharedRoot ? null : join(projectDir, ".dsh-graph");
  const configRoot = opts.configRoot && opts.configRoot.trim() ? resolve(opts.configRoot) : resolve(root);
  const mirrorSameRoot = candBoard !== null && configRoot === resolve(root);
  const sharedCfg = readProjectTestGateConfig(configRoot);
  const candCfg = mirrorSameRoot ? readTestGateConfigInDir(projectDir) : null;
  // 共享配置不存在但候选已有 test_gate（旧版只写候选）：保留候选并把它迁到共享看板，避免继续分裂。
  const existing = sharedCfg ?? candCfg;
  const plan = planProjectAutoTestGate(configRoot, projectDir, existing);
  const mirror = (cfg: { level: string | null; test_commands: Record<string, string>; levels: Record<string, unknown> } | null) => {
    if (!mirrorSameRoot || !candBoard || !cfg || !cfg.level) return;
    if (candCfg) return; // 候选已有自己的配置：不覆写
    const tg = { level: cfg.level, test_commands: cfg.test_commands, ...(Object.keys(cfg.levels).length ? { levels: cfg.levels } : {}) };
    writeTestGateConfigFile(candBoard, tg);
  };
  if (plan.kind === "keep") {
    const lvl = existing?.level ?? null;
    const cmd = lvl ? (existing?.test_commands?.[lvl] ?? existing?.test_commands?.test ?? null) : null;
    let written = false;
    if (!sharedCfg && candCfg && lvl) {
      // 迁移旧版候选配置到共享根（记录共享 project.config_set）；候选原样保留。
      const tg = { level: lvl, test_commands: candCfg.test_commands, ...(Object.keys(candCfg.levels).length ? { levels: candCfg.levels } : {}) };
      writeProjectTestGateConfig(configRoot, tg, { actor: opts.actor });
      written = true;
    } else if (sharedCfg) {
      mirror(sharedCfg);
    }
    return { configured: true, written, level: lvl, command: cmd, reason: plan.reason, hint: null, hint_en: plan.hint_en ?? (plan.reason.includes("tier-manifest") ? "existing tier-manifest project: configuration kept as-is" : "existing test_gate configuration kept as-is") };
  }
  if (plan.kind === "no-auto") {
    return { configured: false, written: false, level: existing?.level ?? null, command: null, reason: plan.reason, hint: plan.hint, hint_en: plan.hint_en ?? null };
  }
  // 写一次：只 patch test_gate 段（不动其它配置/不写 tier-manifest）。
  const write = opts.write ?? ((patch: any) => writeProjectTestGateConfig(configRoot, patch.test_gate, { actor: opts.actor }));
  write({ test_gate: plan.test_gate });
  mirror({ level: plan.test_gate.level, test_commands: plan.test_gate.test_commands, levels: (plan.test_gate as any).levels ?? {} });
  return {
    configured: true,
    written: true,
    level: plan.test_gate.level,
    command: plan.test_gate.test_commands.test,
    reason: `${plan.reason}（${plan.source}）`,
    hint: null,
    hint_en: plan.hint_en ?? "test_gate was auto-configured (level=test, test_commands.test=\"node --test\")",
  };
}

/**
 * 派发前的门禁配置上下文（供 prompt 给出可复制执行的完整命令与路径）：
 * 路径/含空格/Windows 原生准确引用；`--root` 是 `.dsh-graph`、`--project` 是候选目录。
 */
export interface DispatchGateContext extends AutoTestGateResult {
  /** 完整可复制的凭证运行命令（已带正确引号）。 */
  run_command: string;
  /** 无法自动配置时的具体提示（含所需配置与手动命令）。 */
  hint: string | null;
}

function shellArg(value: string): string {
  const v = String(value);
  // 需要引用：空白、单双引号或 Windows 特殊字符（^ & | < > ( ) ; %）。普通路径（含盘符与反斜杠）不引用。
  if (/[\s"'^&|<>();%]/.test(v) || v === "") {
    if (/"/.test(v)) return `'${v.replaceAll("'", "'\\''")}'`;
    return `"${v}"`;
  }
  return v;
}

/** 组装完整可执行命令：`node <entry> --role executor --root <root> --goal <g> --attempt <att> --project <candidate> --use-configured-command`。 */
export function buildGateRunCommand(input: {
  entryCmd: string;
  root: string;
  goal: string;
  attempt: string;
  role?: string;
  projectDir: string;
  useConfigured?: boolean;
}): string {
  const parts = [input.entryCmd.trim()];
  const push = (k: string, v: string) => {
    parts.push(k, shellArg(v));
  };
  push("--role", input.role ?? "executor");
  push("--root", input.root);
  push("--goal", input.goal);
  push("--attempt", input.attempt);
  push("--project", input.projectDir);
  if (input.useConfigured !== false) parts.push("--use-configured-command");
  return parts.join(" ");
}

/** 把一次自动配置结果渲染为派发上下文（失败/不可用时给出具体提示，不丢给 worker）。 */
export function buildDispatchGateContext(input: {
  autoconfig: AutoTestGateResult;
  entryCmd: string;
  root: string;
  goal: string;
  attempt: string;
  candidateDir: string;
  /** 失败/不可用时提供手动配置提示（含所需配置 JSON 与命令示例）。 */
  manualHint?: string;
}): DispatchGateContext {
  const run_command = buildGateRunCommand({
    entryCmd: input.entryCmd,
    root: input.root,
    goal: input.goal,
    attempt: input.attempt,
    projectDir: input.candidateDir,
    useConfigured: input.autoconfig.configured,
  });
  const hintBase = input.manualHint ?? "";
  let hint: string | null = input.autoconfig.hint;
  if (!input.autoconfig.configured) {
    hint = (hint ? hint + "；" : "") + hintBase;
    if (hint && hint.trim()) hint = hint.trim();
  }
  return { ...input.autoconfig, run_command, hint };
}

/**
 * 公开配置写入口：把 `test_gate` 段写入 `.dsh-graph/config.json`，并追加 `project.config_set` 事件
 * （与 `writeProjectConfig` 同一事件名/审计口径）。不修改其它键；写入后读回校验。
 * 只由「普通项目首次初始化/首次派发前自动配置」或公开配置命令调用（写一次，幂等）。
 */
function writeTestGateConfigFile(
  root: string,
  testGate: { level: string; test_commands: Record<string, string>; levels?: Record<string, unknown> },
): { file: string; written: boolean } {
  const file = join(root, "config.json");
  mkdirSync(root, { recursive: true });
  let box: Record<string, unknown> = {};
  if (existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`.dsh-graph/config.json 不是对象，拒绝写入 test_gate`);
    }
    box = parsed as Record<string, unknown>;
  }
  const next = { ...box, test_gate: { ...testGate } };
  const text = JSON.stringify(next, null, 2) + "\n";
  const prev = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (prev === text) return { file, written: false };
  writeFileSync(file, text, "utf8");
  return { file, written: true };
}

export function writeProjectTestGateConfig(
  root: string,
  testGate: { level: string; test_commands: Record<string, string>; levels?: Record<string, unknown> },
  opts: { actor: string; recordEvent?: boolean },
): { file: string; written: boolean } {
  const res = writeTestGateConfigFile(root, testGate);
  if (!res.written) return res;
  if (opts.recordEvent !== false) {
    appendEvent(root, {
      actor: opts.actor,
      event: "project.config_set",
      details: { fields: ["test_gate"], test_gate: testGate, source: "auto-test-gate" },
    });
  }
  return res;
}
