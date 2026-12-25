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
 * 把一条 `test_gate` 命令归一成**可证明覆盖**的 argv（相对项目根执行）：
 *   - `node --test`（裸）⇒ 展开为 `node --test` + 磁盘测试文件（`readTestFiles()` 由调用方提供，
 *     相对项目根）；空集 ⇒ 返回 error（fail-closed，不跑 0 个测试）。
 *   - `node --test <files…>` ⇒ 校验文件存在（相对项目根）后原样保留。
 *   - 其它命令 ⇒ 不支持（无法证明覆盖面；请用 `node --test …`）。
 */
export function normalizeGateCommand(
  command: string,
  opts: {
    readTestFiles: () => string[];
    fileExists: (rel: string) => boolean;
  },
): { ok: true; argv: string[]; display: string } | { ok: false; reason: string } {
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
  const discovered = opts.readTestFiles();
  if (discovered.length === 0) {
    return { ok: false, reason: "test_gate 命令 node --test 未发现任何测试文件（空集不得判绿）" };
  }
  const argv = ["node", "--test", ...discovered];
  return { ok: true, argv, display: argv.map(shellQuote).join(" ") };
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
