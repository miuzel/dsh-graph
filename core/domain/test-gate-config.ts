/**
 * g-760：**普通用户项目**的测试命令配置与门禁层级判定（纯域，零 IO、零 Node 内置导入）。
 *
 * 背景（g-744 的真实安装发布阻断）：门禁凭证生产者原先只认 dsh-graph 开发仓库的
 * `core/tests/tier-manifest.json` 四层清单，裸 `node --test` 无法证明任何层级，普通项目
 * （没有 tier-manifest）只能自报 `--level files`。修复：
 *   - 项目可在 `.dsh-graph/config.json` 的 `test_gate` 段声明自有测试命令与层级映射：
 *
 *       {
 *         "test_gate": {
 *           "level": "test",                       // 默认所需/声明层级（对应 test_commands.test）
 *           "test_commands": { "test": "node --test" },
 *           "levels": { "test": ["node --test"] }   // 可选：命令/层级映射的结果
 *         }
 *       }
 *
 *     （`level` 取 shakedown/integration/full/everything 之一时表示默认所需层级——
 *     `resolveRequiredLevel` 在 attempt/goal 未设 `acceptance_tier` 时读取它。）
 *   - 项目已有 `core/tests/tier-manifest.json`（dsh-graph 仓库形态）时继续由清单展开层级，
 *     用户配置不覆盖清单；`test_commands.test` = `node --test`（并带文件参数）时无法证明覆盖
 *     日常层级，仍 fail-closed。
 *   - `levels` 的层级名：`TEST_GATE_TIERS` 四个日常层级（可被同口径层级覆盖链证明）或自定义名
 *     （如 `test`；只在**同一层级名**的凭证间可复用，不逾界、不被日常生活层级顶替）。
 *
 * 判定只做纯集合运算；读文件/解析 JSON 在 `core/test-gate.ts`（IO 层）。
 */

export const TEST_GATE_CONFIG_RELATIVE_PATH = ".dsh-graph/config.json";

/** 配置文件 `test_gate` 段的合法顶层键（未知键忽略，不报错）。 */
export const TEST_GATE_CONFIG_KEYS = ["level", "test_commands", "levels"] as const;

/** 默认层级名（`test_commands.test` 对应层）。 */
export const TEST_GATE_DEFAULT_LEVEL_NAME = "test";

/** 是否为「普通项目」可声明的层级名（四个日常层 + 任意安全自定义名）。 */
export function isConfigLevelName(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const s = value.trim();
  return /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(s);
}

/** 命令 token 化（与 `--command` 的 `--` 边界口径一致；不含引号/转义，普通项目命令走命令配置）。 */
export function splitCommandTokens(command: string): string[] {
  return String(command ?? "").trim().split(/\s+/).filter(Boolean);
}

/** 是否 `node --test` 形态（含 `node --test <files…>` / `node --test <options>`）。 */
export function isNodeTestCommand(tokens: readonly string[]): boolean {
  return tokens.length > 0 && tokens[0] === "node" && tokens[1] === "--test";
}

/** 是否为「带文件参数的 node --test」：`node --test` 后存在非选项 token（且不是 `--` 后的选项）。 */
export function nodeTestFileTargets(tokens: readonly string[]): string[] | null {
  if (!isNodeTestCommand(tokens)) return null;
  const out: string[] = [];
  let afterSeparator = false;
  for (const token of tokens.slice(2)) {
    if (token === "--") {
      afterSeparator = true;
      continue;
    }
    if (!afterSeparator && token.startsWith("-")) continue;
    out.push(token);
  }
  return out.length > 0 ? out : null;
}

function shellQuote(token: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(token) ? token : `'${token.replaceAll("'", "'\\''")}'`;
}

/**
 * 完整覆盖 Node 默认发现规则（g-760 att-003）：Node 默认模式见 {@link nodeDefaultTestPattern}
 * （`**\/{test,test/**,test-*,**​*.test,**​*_test,**​*-test}.{js,mjs,cjs,ts,mts,cts}`，排除 `node_modules`）。
 * 本模块返回的候选文件集合必须与裸 `node --test` 实际加载的文件集合**逐字相等**，否则拒绝复用
 * （绝不拿部分文件冒充全部）。只枚举普通文件（不做符号链接跟随/自定义 exclude）。
 *
 * g-760 att-002 的旧实现只扫 test/ tests/ core/tests/ src/ 下 `*.test.{ts,..}`，会静默漏掉
 * `a/b/c.test.js`、`test/**\/*.js`（无 .test 后缀）、`test-*.js`、`foo_test.js` 等，
 * 导致部分通过冒充全部 —— 本实现按 Node 规则重写。
 */
export const NODE_TEST_DEFAULT_EXTENSIONS = ["js", "mjs", "cjs", "ts", "mts", "cts"] as const;

/** Node 默认测试发现通配（与 Node 内置 `**\/{test,test/**,test-*,**\/*[._-]test}.{js,mjs,cjs(,ts,mts,cts)}` 等价；排除 node_modules）。 */
export function nodeDefaultTestPattern(): string {
  const exts = [...NODE_TEST_DEFAULT_EXTENSIONS].join(",");
  return "**/{test,test/**,test-*,**/*.test,**/*_test,**/*-test}.{js,mjs,cjs,ts,mts,cts}";
}

/** 某 basename 是否命中 Node 默认测试文件名规则（用于 IO 层遍历）。 */
export function isNodeDefaultTestFileName(name: string, stripTypes: boolean): boolean {
  let ext = "";
  for (const e of NODE_TEST_DEFAULT_EXTENSIONS) {
    if (e === "ts" || e === "mts" || e === "cts") {
      if (!stripTypes) continue;
    }
    if (name.endsWith("." + e)) {
      ext = "." + e;
      break;
    }
  }
  if (!ext) return false;
  const base = name.slice(0, -ext.length);
  if (base === "test") return true;
  return /^(test-|.*(\.test|_test|-test)$)/.test(base);
}

/** 裸 `node --test`：恰好两个 token（`node` 与 `--test`），且无任何选项/目标。 */
export function isBareNodeTest(tokens: readonly string[]): boolean {
  return tokens.length === 2 && tokens[0] === "node" && tokens[1] === "--test";
}

/**
 * 从 `package.json` 中判断 `scripts.test` 是否就是 `node --test`（裸）/ `npm test` 是它的正常入口。
 * 返回自身脚本命令（`node --test`）或 null（非 `node --test` / 不认识）。
 * 仅用于「优先项目已有测试入口」：只有裸 `node --test` 能由本模块完整证明覆盖，其它入口原样保留、不采用。
 */
export function bareNodeTestScript(scripts: unknown): string | null {
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return null;
  const t = (scripts as Record<string, unknown>).test;
  if (typeof t !== "string") return null;
  const tokens = splitCommandTokens(t);
  if (isBareNodeTest(tokens)) return "node --test";
  if (tokens[0] === "npm" && tokens[1] === "test") return "node --test";
  return null;
}

/**
 * 归一 `test_gate` 命令为可证明覆盖的 argv：
 *   - 裸 `node --test`：必须由调用方给出**完整 Node 默认发现集合**
 *     `readNodeTestFiles()`（与裸 `node --test` 实际加载集合逐字相等的相对路径）；
 *     集合为空 ⇒ fail-closed；集合无法证明完整 ⇒ 调用方返回 `{ok:false}`。
 *   - `node --test <files…>`：保留原 argv（文件存在性由调用方校验；用于 `--files` 定向）。
 *   - 其它 ⇒ 不支持。
 */
export function normalizeGateCommand(
  command: string,
  opts: {
    readTestFiles: () => string[];
    fileExists: (rel: string) => boolean;
  },
): { ok: true; argv: string[]; display: string; level?: string } | { ok: false; reason: string } {
  const tokens = splitCommandTokens(command);
  if (!isNodeTestCommand(tokens)) {
    return { ok: false, reason: `test_gate 命令不是 node --test 形态（无法证明覆盖面）：${String(command).trim() || "（空）"}` };
  }
  const files = nodeTestFileTargets(tokens);
  if (files !== null) {
    const missing = files.filter((f) => /[*?[\]{}]/.test(f) || !opts.fileExists(f));
    if (missing.length > 0) {
      return { ok: false, reason: `test_gate 命令声明的测试文件在项目下不存在或为通配：${missing.join("、")}` };
    }
    return { ok: true, argv: tokens, display: tokens.map(shellQuote).join(" ") };
  }
  // 裸 `node --test` 必须完整无选项（任何其它选项如 --test-name-pattern/--test-reporter 改变加载集合/行为）
  if (!isBareNodeTest(tokens)) {
    return { ok: false, reason: `test_gate 命令不是裸 node --test（${String(command).trim()}）；带选项或未知形态无法证明发现集合完整` };
  }
  const discovered = opts.readTestFiles();
  if (discovered.length === 0) {
    return { ok: false, reason: "test_gate 命令 node --test 未发现任何测试文件（空集不得判绿）" };
  }
  const argv = ["node", "--test", ...discovered];
  return { ok: true, argv, display: argv.map(shellQuote).join(" "), level: "test" };
}

/**
 * 判断 `test_gate` 配置是否可以证明「声明层级 level」:
 *   - `level === "files"` 或 `focused/<topic>` ⇒ 只需要可解析的测试文件目标（由调用方校验）；
 *   - 四个日常层级属于 dsh-graph 清单语义 ⇒ 用户配置不得自报（必须先有 tier-manifest 或命令层级）；
 *   - 自定义层级名（如 `test`）⇒ 须 `test_gate.level === level`（或在 `levels` 的合法层级映射里）。
 */
export function configLevelCovers(
  config: { level?: unknown; levels?: unknown } | null | undefined,
  level: string,
  sharedTiers: readonly string[],
): { ok: boolean; reason?: string } {
  const lvl = String(level ?? "").trim();
  if (lvl === "files" || lvl.startsWith("focused/")) return { ok: true };
  if (sharedTiers.includes(lvl)) {
    return { ok: false, reason: `层级 ${lvl} 属于 dsh-graph 分层清单语义，普通项目配置不得自报（请使用自定义层级名或 --level files）` };
  }
  if (!config || typeof config !== "object") {
    return { ok: false, reason: `项目未配置 test_gate 层级（${lvl}）` };
  }
  const declared = typeof config.level === "string" ? config.level.trim() : "";
  if (declared === lvl) return { ok: true };
  const levels = config.levels;
  if (levels && typeof levels === "object" && !Array.isArray(levels)) {
    const def = (levels as Record<string, unknown>)[lvl];
    if (Array.isArray(def) && def.length > 0) return { ok: true };
    if (typeof def === "string" && def.trim()) return { ok: true };
  }
  return { ok: false, reason: `声明层级 ${lvl} 未被项目 test_gate 配置证明（test_gate.level=${declared || "未设置"}）` };
}

/** 读取 `test_gate.level`（若为合法自定义层级名或日常层）。 */
export function configDeclaredLevel(config: unknown): string | null {
  if (!config || typeof config !== "object") return null;
  const lvl = (config as Record<string, unknown>).level;
  return typeof lvl === "string" && lvl.trim() ? lvl.trim() : null;
}

/**
 * 解析 `test_gate.test_commands`：取 `level` 对应的命令，缺省回落 `test`。
 * 返回 `{ command, key }`；未配置时返回 null。
 */
export function resolveConfiguredCommand(config: unknown, level: string): { command: string; key: string } | null {
  if (!config || typeof config !== "object") return null;
  const cmd = (config as Record<string, unknown>).test_commands;
  if (!cmd || typeof cmd !== "object" || Array.isArray(cmd)) return null;
  const map = cmd as Record<string, unknown>;
  const pick = (key: string): string | null => {
    const v = map[key];
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  const byLevel = pick(level);
  if (byLevel) return { command: byLevel, key: level };
  const byTest = pick("test");
  if (byTest) return { command: byTest, key: "test" };
  return null;
}

/* ============================================================================
 * g-760 att-003：普通项目首次初始化/首次派发前的门禁自动发现（纯判定；IO 在 core/test-gate.ts）
 * ============================================================================ */

export type AutoTestGatePlan =
  | { kind: "keep"; reason: string; hint_en?: string }
  | { kind: "configure"; test_gate: { level: "test"; test_commands: { test: "node --test" } }; source: string; reason: string; hint_en?: string }
  | { kind: "no-auto"; reason: string; hint: string; hint_en?: string };

/**
 * 已有配置是否「正确」（原样保留，不覆写）：
 *   - 有 tier-manifest ⇒ 保留（dsh-graph 分层清单项目）；
 *   - 已有 `test_gate.level` + `test_gate.test_commands[level 或 test]` 且命令为裸 `node --test`
 *     或带 + 存在文件的 `node --test <files…>` ⇒ 保留；
 *   - 其它（非 node --test 命令、命令不可解析、缺 level）⇒ 不覆写，标记需要人工处理。
 */
export function planAutoTestGate(input: {
  hasTierManifest: boolean;
  existing: { level?: string | null; test_commands?: Record<string, string>; levels?: Record<string, unknown> } | null;
  /** 项目 package.json 的 scripts.test（已读；不存在为 null）。 */
  packageTestScript: string | null;
  packageJsonPresent: boolean;
  /** 项目可发现的完整 Node 默认测试文件集合（相对项目根排序）；未提供/null 表示无法枚举/未知。 */
  nodeTestFiles: string[] | null;
  /** 项目内是否有 `node --test` 可用（仅知道可执行 node 本身）。 */
}): AutoTestGatePlan {
  const notes: string[] = [];
  if (input.hasTierManifest) {
    return { kind: "keep", reason: "项目已有 core/tests/tier-manifest.json（dsh-graph 分层清单）；保留原配置，不写入 test_gate" };
  }
  const existing = input.existing;
  if (existing && existing.level) {
    const lvl = existing.level;
    const cmd = existing.test_commands?.[lvl] ?? existing.test_commands?.test ?? null;
    if (cmd) {
      const tokens = splitCommandTokens(cmd);
      if (isBareNodeTest(tokens)) {
        return { kind: "keep", reason: `已有 test_gate 配置（level=${lvl}，命令 node --test）；原样保留` };
      }
      if (isNodeTestCommand(tokens)) {
        return { kind: "keep", reason: `已有 test_gate 配置（level=${lvl}，命令 node --test <files…>）；原样保留（不自动改写）` };
      }
      return { kind: "no-auto", reason: `已有 test_gate 配置但命令不是 node --test（${cmd}）；不覆写、不伪造可复用门禁`, hint: "保留现有配置（不覆写）；该命令无法证明覆盖面、不能产出可复用凭证；如需自动门禁覆盖，请将 test_gate.test_commands.test 改为 \"node --test\"", hint_en: "existing test_gate command is not `node --test`; kept as-is (not overwritten). Set test_gate.test_commands.test to \"node --test\" to get a reusable gate credential" };
    }
    return { kind: "no-auto", reason: `已有 test_gate.level=${lvl} 但缺 test_commands；不覆写`, hint: "添加 test_gate.test_commands（如 {\"test\": \"node --test\"}）", hint_en: "test_gate.level is set but test_gate.test_commands is missing; add e.g. {\"test\": \"node --test\"}" };
  }
  // 已有 levels 映射但无 level / test_commands（如只写 levels）—— 不猜测、不覆写。
  if (existing && existing.levels && Object.keys(existing.levels).length > 0) {
    return { kind: "no-auto", reason: "已有 test_gate.levels 映射但缺 level/test_commands；不覆写", hint: "补齐 test_gate.level 与 test_gate.test_commands 后再派发", hint_en: "test_gate.levels exists but level/test_commands are missing; add them before dispatching" };
  }
  // 普通 Node 项目：优先项目已有测试入口（package.json scripts.test 为 node --test 等价），其次明确 node --test 可用且完整发现集非空。
  const scriptOk = bareNodeTestScript({ test: input.packageTestScript ?? "" }) === "node --test";
  if (!input.packageJsonPresent) {
    return { kind: "no-auto", reason: "未发现项目 package.json（无 Node 项目入口）", hint: "如需自动门禁，请在项目根提供 package.json 且 scripts.test = \"node --test\"；或在 .dsh-graph/config.json 配置 test_gate", hint_en: "no package.json found (not a Node project); provide package.json with scripts.test = \"node --test\" or configure test_gate in .dsh-graph/config.json" };
  }
  if (input.nodeTestFiles === null) {
    return { kind: "no-auto", reason: "无法枚举 Node 默认测试发现集合（目录不可读或未知）", hint: "无法证明裸 node --test 覆盖集合完整，不自动配置 test_gate", hint_en: "cannot enumerate the Node default test discovery set; refusing to auto-configure test_gate" };
  }
  if (input.nodeTestFiles.length === 0) {
    return { kind: "no-auto", reason: "项目未发现任何 Node 默认测试文件（test/ tests/ *.test.js 等）", hint: "在项目中添加 Node 测试（如 test/*.test.js），或在 .dsh-graph/config.json 配置 test_gate", hint_en: "no Node default test files found (test/ tests/ *.test.js ...); add tests or configure test_gate" };
  }
  if (!scriptOk) {
    if (input.packageTestScript) {
      return { kind: "no-auto", reason: `package.json scripts.test 不是 node --test（${input.packageTestScript}）；不覆写、不猜测`, hint: "若希望自动门禁覆盖，请确认裸 node --test 覆盖完整后手动配置 test_gate", hint_en: "package.json scripts.test is not `node --test`; not overwritten. Confirm bare `node --test` covers everything and configure test_gate manually" };
    }
    notes.push("package.json 无 scripts.test；但项目符合 Node 默认发现且发现集非空");
  }
  return {
    kind: "configure",
    test_gate: { level: "test", test_commands: { test: "node --test" } },
    source: scriptOk ? "package.json scripts.test = node --test" : "Node 默认测试发现（node --test 可用）",
    reason: `${scriptOk ? "项目已有测试入口（package.json scripts.test = node --test）" : "普通 Node 项目明确 node --test 可用"}；Node 默认发现集 ${input.nodeTestFiles.length} 个文件；采用 test 层（test_commands.test = "node --test"）`,
    hint_en: "test_gate was auto-configured (level=test, test_commands.test=\"node --test\")",
  };
}
