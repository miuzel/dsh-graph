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
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { appendEvent, readEvents } from "./events.ts";
import { findGoalFile as findGoalFileImpl } from "./cli/goal-files.ts";
import {
  evaluateCredentialReuse,
  isWellFormedCredential,
  TEST_GATE_CREDENTIAL_VERSION,
  TEST_GATE_TIERS,
  type CredentialExpectation,
  type CredentialReuseDecision,
  type TestGateCandidate,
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

/** 一次 `git` 调用（在指定树内）。 */
function gitRun(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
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
  const expectation: CredentialExpectation = {
    level: opts.required_level,
    candidate,
    environment_fingerprint: env.fingerprint,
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
    const d = evaluateCredentialReuse(c, expectation);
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
  };
  return credential;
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
export function resolveRequiredLevel(root: string, goal: string, attempt?: string | null, goalDirIn?: string | null): string {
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
): { found: boolean; credential_id: string | null; credential: TestGateCredential | null; decision: CredentialReuseDecision; required_level: string; repo_dir: string } {
  let goalDir: string | null = null;
  try {
    goalDir = goalDirFor(root, goal);
  } catch {
    goalDir = null;
  }
  const required = opts.required_level ?? resolveRequiredLevel(root, goal, attempt, goalDir);
  if (!goalDir) {
    return {
      found: false,
      credential_id: null,
      credential: null,
      decision: { reusable: false, reasons: [{ code: "missing", detail: "未找到可核验的门禁凭证" }], summary: "拒绝复用（需重跑）：未找到可核验的门禁凭证" },
      required_level: required,
      repo_dir: opts.repoDir ?? resolve(dirname(root)),
    };
  }
  const repoDir = opts.repoDir ?? repoDirForAttempt(root, goal, attempt);
  const r = decideTestGateReuse(root, goalDir, {
    goal,
    attempt: attempt ?? null,
    repoDir,
    required_level: required,
    env: opts.env,
  });
  return { found: r.credential !== null, credential_id: r.credential_id, credential: r.credential, decision: r.decision, required_level: required, repo_dir: repoDir };
}
