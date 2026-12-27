/**
 * g-744：**测试门禁凭证**（Test Gate Credential）——跨角色（Executor → Reviewer → Supervisor）
 * 共享同一份「真实运行过并通过」的门禁证据的**纯域模型**（零 fs、零 IO、零抛错）。
 *
 * 背景：执行者交付前跑一次最终门禁，评审者与主管默认复用这份证据；只有候选、环境、门禁范围
 * 任一变化或凭证缺失/不合格时才需要重跑。凭证必须**由实际运行产生**（真实命令退出码 +
 * 计数来自测试运行器的干净事件通道），绝不是模型自述、日期文件或口头宣称。
 *
 * 本模块只定义：
 *  - 凭证形状 {@link TestGateCredential}（含候选身份 / 环境指纹 / 门禁范围 / 结果计数 / 日志引用）；
 *  - 门禁层级包含关系（与 g-741 同一口径：`shakedown ⊊ integration ⊊ full ⊊ everything`）；
 *  - **复用判定** {@link evaluateCredentialReuse}：同候选 + 同环境 + 同门禁范围（含层级覆盖）
 *    + 有效通过计数（无 fail/skip/cancel/todo、tests > 0、exit 0）⇒ 允许复用；任一不满足
 *    ⇒ 拒绝并给出可核对的 reason。
 *
 * 判定是**纯函数**：采集/哈希/读写文件在 `core/test-gate.ts`（IO 层），两处共用本模块的类型与
 * 判定函数，不存在第二套口径。
 */

/** 凭证 schema 版本（形状变更时递增；读取方只接受当前版本）。 */
export const TEST_GATE_CREDENTIAL_VERSION = 1 as const;

/** 门禁层级梯度（含真子集关系；唯一真源复用 `docs/test-tiers.md` 的口径）。 */
export const TEST_GATE_TIERS = ["shakedown", "integration", "full", "everything"] as const;
export type TestGateTier = (typeof TEST_GATE_TIERS)[number];

/** 凭证由谁产生（记录来源角色，用于三角色执行/复用统计；不参与复用判定）。 */
export const TEST_GATE_ROLES = ["executor", "reviewer", "supervisor"] as const;
export type TestGateRole = (typeof TEST_GATE_ROLES)[number];

/** 门禁范围：层级（或指定专题/文件集）+ 真实命令 + 套件配置版本。 */
export interface TestGateScope {
  /** 层级名（shakedown / integration / full / everything）或 `focused/<topic>` / `files` / 普通项目自定义层级（如 `test`）。 */
  level: string;
  /** 实际执行的门禁命令原文（如 `node scripts/test-tier.mjs integration`）。 */
  command: string;
  /** 套件/配置文件身份（tier-manifest 等配置文件的 sha256 截断；无配置时为 `none`）。 */
  config_digest: string;
  /** 该次运行实际覆盖的测试文件数（>0 才算有效通过；空集不得复用）。 */
  targets: number;
}

/** 候选身份：commit/tree + 影响测试输入（含未提交/非版本化）的哈希身份。 */
export interface TestGateCandidate {
  commit: string;
  tree: string;
  /** 影响测试输入的哈希身份：`git diff HEAD` + 未跟踪文件内容 + 测试/套件/包配置摘要。 */
  input_digest: string;
}

/** 环境指纹：node 版本 / 平台 / 宿主栈等影响测试结果的运行环境摘要。 */
export interface TestGateEnvironment {
  fingerprint: string;
  node: string;
  platform: string;
  arch: string;
}

/** 一次真实门禁运行的结果计数（来自运行器干净事件通道，不是模型自述）。 */
export interface TestGateResult {
  exit_code: number | null;
  pass: number;
  fail: number;
  skip: number;
  cancel: number;
  todo: number;
  /** 运行完成时间（ISO 8601）。 */
  at: string;
  /** 本次运行的日志引用（相对/绝对路径或事件通道路径）。 */
  log_ref: string;
}

/** 一份测试门禁凭证（落盘为 `<goalDir>/credentials/<id>.json`）。 */
export interface TestGateCredential {
  version: typeof TEST_GATE_CREDENTIAL_VERSION;
  id: string;
  goal: string;
  attempt: string;
  role: TestGateRole | string;
  gate: TestGateScope;
  candidate: TestGateCandidate;
  environment: TestGateEnvironment;
  result: TestGateResult;
  /** 产生时间（ISO 8601）。 */
  created_at: string;
  /**
   * g-752：产生凭证时的判据快照（摘要 + 修订序号 + 原文列表）。
   * 旧版凭证没有该字段（读取方按「未绑定」处理：判据在凭证之后有正式修订即拒绝复用）。
   */
  criteria?: TestGateCriteriaBinding;
}

/** 判据快照/版本绑定：凭证只对产生时的判据版本有效。 */
export interface TestGateCriteriaBinding {
  /** 判据条目（`criteriaItems` 同源，含 `1. ` 序号）的规范化摘要。 */
  digest: string;
  /** 判据正式修订序号（每次 criteria.confirmed / criteria.updated 递增）。 */
  revision: number;
  /** 产生凭证时的判据原文快照（与目标文件同源、只读留痕；与判据正文分文件保存）。 */
  items: string[];
}

/** 复用判定结果。 */
export interface CredentialReuseDecision {
  reusable: boolean;
  /** 拒绝/复用原因集合（机器可读 code → 人读 detail）。reusable=true 时为空。 */
  reasons: Array<{ code: string; detail: string }>;
  /** 一句话可核对结论（展示复用原因与来源）。 */
  summary: string;
}

/** 一次复用/拒绝请求需要的期望值（由调用方从原子真源采集，本模块不采集）。 */
export interface CredentialExpectation {
  /** 需要的门禁层级（或 `focused/<topic>` / `files`）。 */
  level: string;
  /** 当前候选身份（commit/tree/input_digest）——三者都必须与凭证据逐字一致。 */
  candidate: TestGateCandidate;
  /** 当前环境指纹。 */
  environment_fingerprint: string;
  /**
   * g-752：当前判据快照/版本。提供时凭证必须与之一致：
   *  - 有绑定但摘要或修订序号不同 ⇒ 拒绝（旧判据下的凭证不得用于新判据）；
   *  - 凭证缺绑定（旧版凭证）⇒ 拒绝；调用方仅在能证明「凭证之后判据未修订」时才省略该字段。
   */
  criteria?: { digest: string; revision: number | null };
}

/**
 * 层级包含：`provided` 是否覆盖 `required`（同层级或更高层）。
 *
 * g-760：除 dsh-graph 四层清单语义外，普通项目可配置**自定义层级名**（如 `test`）：
 *   - 两边都是日常层级 ⇒ 高层覆盖低层（g-741 的包含语义：shakedown ⊊ integration ⊊ full ⊊ everything）；
 *   - 任一侧是自定义层级名（非日常层、非 `focused/<topic>`、非 `files`）⇒ 只有**同一层级名**才可复用
 *     （自定义层级不得冒充/顶替日常层级，日常层级也不得覆盖自定义层级）；
 *   - 专题/文件集等非包含范围只接受同一范围（不跨范围冒充）。
 */
export function tierCovers(provided: string, required: string): boolean {
  const p = String(provided ?? "").trim();
  const r = String(required ?? "").trim();
  if (!p || !r) return false;
  if (p === r) return true;
  const pi = (TEST_GATE_TIERS as readonly string[]).indexOf(p);
  const ri = (TEST_GATE_TIERS as readonly string[]).indexOf(r);
  // 两边都是日常层级：高层覆盖低层（g-741 的包含语义：shakedown ⊊ integration ⊊ full ⊊ everything）。
  if (pi !== -1 && ri !== -1) return pi >= ri;
  // 专题/文件集等包含范围只接受同一范围（不跨范围冒充）。
  return false;
}


/** 结果计数是否「有效通过」：exit 0、tests > 0、无 fail/skip/cancel/todo（空集/失败/跳过不得复用）。 */
export function resultIsCleanPass(r: TestGateResult | null | undefined): { ok: boolean; detail: string } {
  if (!r || typeof r !== "object") return { ok: false, detail: "结果计数缺失" };
  const nums = [r.pass, r.fail, r.skip, r.cancel, r.todo];
  if (nums.some((n) => typeof n !== "number" || !Number.isFinite(n) || n < 0)) {
    return { ok: false, detail: "结果计数不完整（pass/fail/skip/cancel/todo 缺项或非法）" };
  }
  if (r.exit_code !== 0) return { ok: false, detail: `退出码非 0（exit=${r.exit_code === null ? "null" : r.exit_code}）` };
  const total = r.pass + r.fail + r.skip + r.cancel + r.todo;
  if (total <= 0) return { ok: false, detail: "空集（tests=0）不得复用" };
  if (r.fail > 0) return { ok: false, detail: `存在失败用例（fail=${r.fail}）` };
  if (r.skip > 0) return { ok: false, detail: `存在跳过用例（skip=${r.skip}）` };
  if (r.cancel > 0) return { ok: false, detail: `存在取消用例（cancel=${r.cancel}）` };
  if (r.todo > 0) return { ok: false, detail: `存在待办用例（todo=${r.todo}）` };
  return { ok: true, detail: `通过（pass=${r.pass}，无 fail/skip/cancel/todo）` };
}

/** 凭证基本结构校验（形状/字段齐全，不判可复用性）。 */
export function isWellFormedCredential(c: unknown): c is TestGateCredential {
  if (!c || typeof c !== "object") return false;
  const v = c as Record<string, unknown>;
  if (v.version !== TEST_GATE_CREDENTIAL_VERSION) return false;
  for (const k of ["id", "goal", "attempt", "role", "created_at"]) {
    if (typeof v[k] !== "string" || !String(v[k]).trim()) return false;
  }
  const gate = v.gate as Record<string, unknown> | null;
  const cand = v.candidate as Record<string, unknown> | null;
  const env = v.environment as Record<string, unknown> | null;
  const res = v.result as Record<string, unknown> | null;
  if (!gate || typeof gate !== "object") return false;
  if (typeof gate.level !== "string" || typeof gate.command !== "string" || typeof gate.config_digest !== "string") return false;
  if (typeof gate.targets !== "number" || !Number.isFinite(gate.targets)) return false;
  if (!cand || typeof cand !== "object") return false;
  if (typeof cand.commit !== "string" || typeof cand.tree !== "string" || typeof cand.input_digest !== "string") return false;
  if (!env || typeof env !== "object" || typeof env.fingerprint !== "string") return false;
  if (!res || typeof res !== "object" || typeof res.at !== "string" || typeof res.log_ref !== "string") return false;
  return true;
}

/**
 * 复用判定：判断一份凭证可否被当前角色复用。
 *
 * 全部条件同时成立才可复用（无例外）：
 *  ① 凭证结构完整（{@link isWellFormedCredential}）；
 *  ② 结果有效通过：exit 0、tests > 0、无 fail/skip/cancel/todo（{@link resultIsCleanPass}）；
 *  ③ 候选完全一致：commit、tree、input_digest 三者逐字相等（未提交/非版本化输入变化 ⇒ 不等）；
 *  ④ 环境指纹一致；
 *  ⑤ 门禁范围一致或更高层覆盖（{@link tierCovers}），且覆盖的测试文件数 > 0。
 *
 * 任一不满足 ⇒ `reusable:false` 并给出全部原因（可核对，不是只报第一个）。
 */
export function evaluateCredentialReuse(
  credential: unknown,
  expect: CredentialExpectation,
): CredentialReuseDecision {
  const reasons: Array<{ code: string; detail: string }> = [];
  if (!isWellFormedCredential(credential)) {
    return { reusable: false, reasons: [{ code: "malformed", detail: "凭证结构不完整或版本不符" }], summary: "拒绝复用：凭证结构不完整或版本不符" };
  }
  const c = credential;
  const clean = resultIsCleanPass(c.result);
  if (!clean.ok) reasons.push({ code: "result", detail: clean.detail });
  if (c.candidate.commit !== expect.candidate.commit) {
    reasons.push({ code: "candidate_commit", detail: `候选 commit 变化（凭证 ${c.candidate.commit} ≠ 当前 ${expect.candidate.commit}）` });
  }
  if (c.candidate.tree !== expect.candidate.tree) {
    reasons.push({ code: "candidate_tree", detail: `候选 tree 变化（凭证 ${c.candidate.tree} ≠ 当前 ${expect.candidate.tree}）` });
  }
  if (c.candidate.input_digest !== expect.candidate.input_digest) {
    reasons.push({ code: "input_digest", detail: "影响测试输入（含未提交/未跟踪内容与套件配置）已变化" });
  }
  if (c.environment.fingerprint !== expect.environment_fingerprint) {
    reasons.push({ code: "environment", detail: "环境指纹变化" });
  }
  if (!tierCovers(c.gate.level, expect.level)) {
    reasons.push({ code: "scope", detail: `门禁范围不覆盖：凭证层级 ${c.gate.level} 不覆盖所需 ${expect.level}` });
  }
  if (!(c.gate.targets > 0)) {
    reasons.push({ code: "empty_set", detail: "凭证覆盖的测试文件数为 0（空集）" });
  }
  if (expect.criteria) {
    if (!c.criteria || typeof c.criteria.digest !== "string" || !c.criteria.digest) {
      reasons.push({ code: "criteria_unbound", detail: "凭证未绑定判据快照/版本（旧版凭证或缺少判据绑定）" });
    } else {
      if (c.criteria.digest !== expect.criteria.digest) {
        reasons.push({ code: "criteria_changed", detail: "判据内容已变化（凭证产生的判据快照 ≠ 当前判据快照）" });
      }
      if (
        typeof expect.criteria.revision === "number"
        && typeof c.criteria.revision === "number"
        && c.criteria.revision !== expect.criteria.revision
      ) {
        reasons.push({ code: "criteria_revision", detail: `判据修订序号已变化（凭证 ${c.criteria.revision} ≠ 当前 ${expect.criteria.revision}）` });
      }
    }
  }
  if (reasons.length === 0) {
    return {
      reusable: true,
      reasons: [],
      summary: `复用有效凭证 ${c.id}：候选 ${c.candidate.commit.slice(0, 12)} 同输入、同环境、门禁 ${c.gate.level} 覆盖 ${expect.level}（${clean.detail}；命令：${c.gate.command}）`,
    };
  }
  return {
    reusable: false,
    reasons,
    summary: `拒绝复用（需重跑）：${reasons.map((r) => r.detail).join("；")}`,
  };
}
