/**
 * g-681（方案 B2）：**仓库外、祖先链干净**的隔离沙箱。
 *
 * 冲突背景（判据 2 × 判据 5）：仓库规范要求临时/中间文件统一放仓库根 `./tmp/`；而「非工作区 / 非 git 目录」
 * 这组用例要求沙箱的**祖先链上没有任何 `.dsh-graph`**（否则 `locateGraphRoot` 向上查找命中本树看板、
 * `collectGitChanges` 把本树当成「非 git 目录」判反）。直接 `mkdtemp(tmp/)` 只是半个答案：祖先链干净
 * 必须**显式判定**，不能靠「碰巧没人往 tmp/ 里放看板」。
 *
 * 本文件提供三件东西：
 *   ① {@link cleanSandboxContainer} / {@link makeCleanSandbox}：在**仓库外**的 `os.tmpdir()` 下建沙箱，
 *      创建后立刻自证「整个祖先链无 `.dsh-graph`」，不满足就 fail-closed（绝不静默回落到某个"差不多的"目录）；
 *   ② {@link requireCleanTmpdir}：把「一个已有目录能否充当干净根」抽成**可单独断言**的纯判定（仓库外 + 祖先链无
 *      `.dsh-graph`）。注意它**不是**分层入口的前置检查，目前只被守卫用例调用（详见该函数的注释）；
 *   ③ **为什么在仓库外**（g-681 方案 B2，负责人 2026-12-16 裁决）：「祖先链干净」这条要求与「产物放仓库
 *      `tmp/`」**结构性互斥** —— 仓库内任何位置（含主树 `tmp/`，其父即仓库根）的祖先链上，本仓库主树的
 *      `.dsh-graph` 必然出现；attempt 工作树位于 `.worktrees/` 之下时更是如此。故本组用例是
 *      `AGENTS.md`「临时产物统一放 workspace 的 `./tmp/`」的**显式例外**，理由见
 *      `docs/test-redline-cleanup-plan.md` §10。
 *
 * 「非 git 目录」这一条（文件头 ③ 旧红线）由方案 B2 一并解除：仓库外沙箱本来就不在 Git 工作树内，
 * `git rev-parse --is-inside-work-tree` 如实返回 false，断言真跑真绿，无需替代验证方式。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import { repoRoot as resolvedRepoRoot, repoTmpRoot as resolvedRepoTmpRoot } from "./_repo-tmp.ts";

/** 仓库根（g-757：见 `_repo-tmp.ts`——经软链运行时归属调用方所在 worktree，不落到别的树）。 */
export const repoRoot = resolvedRepoRoot;

/** 仓库 `tmp/` —— 普通隔离产物（不需要祖先链干净的那些）的唯一允许落点。 */
export const repoTmpRoot = resolvedRepoTmpRoot;

/**
 * 外部干净沙箱根的**固定前缀**。它是「仓库外」这条例外的**唯一允许区域**，也是判据与清理的锚点：
 * 只有落在 `<realpath(os.tmpdir())>/dsh-graph-clean-sandbox/` 之下的目录才被认作干净沙箱。
 */
export const CLEAN_SANDBOX_DIRNAME = "dsh-graph-clean-sandbox";

const GRAPH_DIR = ".dsh-graph";

/**
 * g-757：宿主 prep 为**本次调用**分配的干净沙箱根（见 `scripts/host-profile.mjs` 的 `allocateHostPrepTmp`）。
 *
 * g-740 的 `prep` 把进程 `TMPDIR` 设为 worktree 私有运行态 `<worktree>/tmp/env/<profile>/tmp`，其祖先链
 * 必经 worktree 与主树 `.dsh-graph` ⇒ g-681 的根 `<realpath(TMPDIR)>/dsh-graph-clean-sandbox` 在 prep 下
 * 永远不干净。故 prep 另在**宿主 `os.tmpdir()`** 下独占分配干净根并经本变量导出；本模块在 prep 会话
 * 内把干净根解析为 `<prepRoot>/clean-sandbox`。不撤销私有运行态、不改全局 TMPDIR。
 */
export const HOST_PREP_ROOT_ENV = "DSH_GRAPH_HOST_PREP_ROOT";

/**
 * 干净根解析（g-681 方案 B2 + g-757）：默认 `<realpath(os.tmpdir())>/dsh-graph-clean-sandbox`；
 * 仅当 `DSH_GRAPH_HOST_PREP_ROOT` 存在（prep 会话）时改为 `<prepRoot>/clean-sandbox`。
 * `prepRoot` 必须是绝对路径（相对路径可被 cwd 改写，拒绝）。
 * 所有候选都仍要经 {@link assertClean} 的祖先链/非 Git 工作树自证，不满足即 fail-closed。
 */
export function cleanSandboxRoot(): string {
  const prepRoot = (process.env[HOST_PREP_ROOT_ENV] ?? "").trim();
  if (prepRoot) {
    if (!isAbsolute(prepRoot)) throw new Error(`${HOST_PREP_ROOT_ENV} 必须是绝对路径（实际 ${prepRoot}）`);
    const real = (() => { try { return realpathSync(prepRoot); } catch { return join(prepRoot); } })();
    return join(real, "clean-sandbox");
  }
  return join(realpathSync(tmpdir()), CLEAN_SANDBOX_DIRNAME);
}

/** 祖先链上**自身带 `.dsh-graph`** 的目录（原始 fs 遍历，不经 `findGraphWorkspace` 的 workspace/git 根短路）。 */
export function boardInRawAncestors(dir: string): string | null {
  let cur: string;
  try { cur = realpathSync(dir); } catch { cur = dir; }
  for (;;) {
    if (existsSync(join(cur, GRAPH_DIR))) return cur;
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/** 判据 2 的前置：`TMPDIR` 必须解析到仓库 `tmp/` 内。 */
export function isInsideRepoTmp(dir: string): boolean {
  const real = (() => { try { return realpathSync(dir); } catch { return join(dir); } })();
  const root = (() => { try { return realpathSync(repoTmpRoot); } catch { return repoTmpRoot; } })();
  return real === root || real.startsWith(root + sep);
}

/** `dir` 是否落在「仓库外干净沙箱根」之内（realpath 后比较，防软链绕过）。 */
export function isInsideCleanSandboxRoot(dir: string): boolean {
  const real = (() => { try { return realpathSync(dir); } catch { return join(dir); } })();
  const root = (() => { try { return realpathSync(cleanSandboxRoot()); } catch { return cleanSandboxRoot(); } })();
  return real === root || real.startsWith(root + sep);
}

/**
 * 祖先链上命中的**看板根目录**（无则 `null`）。
 *
 * 返回的是「哪个目录里存在 `.dsh-graph`」而不是布尔值 —— 报错必须能点名真实命中的目录，
 * 否则用户会去清理一个根本不存在的目录（g-681 判据 5 的原始事故就是这句误导文案）。
 */
export function boardRootInAncestors(dir: string): string | null {
  // g-757：用原始祖先链（目录自身是否带 .dsh-graph），不经 locate 的 workspace/git 根短路。
  return boardInRawAncestors(dir);
}

/** 目录自身及其全部祖先都没有 `.dsh-graph`（`locateGraphRoot` 向上查找会返回 null）。 */
function noBoardInAncestors(dir: string): boolean {
  return boardRootInAncestors(dir) === null;
}

/** `dir` 是否在 Git 工作树内（`true` ⇒ 不是「非 git 目录」）。 */
function insideGitWorkTree(dir: string): boolean {
  let cur = realpathSync(dir);
  for (;;) {
    // 只认目录形态的 `.git`（工作树根）或 `.git` 文件（linked worktree 的 gitdir 指针）。
    if (existsSync(join(cur, ".git"))) return true;
    const parent = dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

/**
 * 一条沙箱是否满足「在仓库外干净根内、祖先无看板、不在 Git 工作树内」。
 *
 * 三条都是**断言级**前提：任何一条不成立都说明沙箱不再具备「非工作区 / 非 git 目录」语义，
 * 必须判红，而不是让用例跑出一个与产品无关的失败。
 */
export function isCleanSandboxDir(dir: string): boolean {
  return isInsideCleanSandboxRoot(dir) && noBoardInAncestors(dir) && !insideGitWorkTree(dir);
}

/**
 * 一条沙箱为什么不干净 —— **逐条如实列出所有命中的原因**（空数组 = 干净）。
 *
 * 刻意不在第一个不满足项处短路：只报「不在干净根内」会把**真正命中的看板路径**藏起来，
 * 而那正是用户要看的那个目录。三条原因彼此独立，一起给出才不至于让人去清理一个无关目录。
 */
function cleanlinessProblems(dir: string): string[] {
  const problems: string[] = [];
  const hit = boardRootInAncestors(dir);
  if (hit !== null) {
    problems.push(`祖先链命中看板目录 ${join(hit, GRAPH_DIR)}（被测路径：${dir}）`);
  }
  if (insideGitWorkTree(dir)) {
    problems.push(`落在 Git 工作树内（祖先链上存在 .git）⇒「非 git 目录」语义不成立（被测路径：${dir}）`);
  }
  if (!isInsideCleanSandboxRoot(dir)) {
    problems.push(
      `不在仓库外干净沙箱根 ${cleanSandboxRoot()} 之内（该组用例要求祖先链无 ${GRAPH_DIR}，`
      + `而仓库内任何位置的祖先链都含本仓库主树看板 ⇒ 沙箱只能放仓库外）`,
    );
  }
  return problems;
}

/** 把 {@link cleanlinessProblem} 变成抛错（fail-closed；绝不「差不多就行」地继续跑）。 */
function assertClean(dir: string): string {
  const real = realpathSync(dir);
  const problems = cleanlinessProblems(real);
  if (problems.length > 0) {
    throw new Error(
      `干净沙箱不满足前提：${real}\n  - ${problems.join("\n  - ")}\n`
      + `  该组用例要求沙箱祖先链无 ${GRAPH_DIR} 且不在 Git 工作树内；`
      + `修复方式是让沙箱落在 ${cleanSandboxRoot()} 之下（本 helper 会自动这么做），`
      + `**不要**去清理任何已有看板，也**不要**用环境变量改判据。`,
    );
  }
  return real;
}

/**
 * 取（必要时创建）**仓库外** `os.tmpdir()` 下、祖先链干净的容器目录。
 *
 * 只负责建目录并自证；不建看板、不写产物。容器被外部软链改指到别处时直接判红，
 * 不允许「碰巧落在别的地方」的运行继续下去。
 */
export function cleanSandboxContainer(tag = "g647-clean-sandbox"): string {
  // 固定根自身用 mkdir（幂等）建立，随机后缀留给**容器名**：mkdtemp 把 XXXXXX 展开在模板末尾，
  // 若拿它当上层目录，路径就会落在固定根之外（判据/清理的锚点跟着失效）。
  const root = cleanSandboxRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const realRoot = realpathSync(root);
  if (realRoot !== realpathSync(cleanSandboxRoot())) {
    throw new Error(`干净沙箱根被软链指到别处：${root} → ${realRoot}（干净沙箱不接受重定向）`);
  }
  const candidate = realpathSync(mkdtempSync(join(realRoot, `${tag}-`)));
  if (!isInsideCleanSandboxRoot(candidate)) {
    disposeContainer(candidate, realRoot);
    throw new Error(`沙箱容器落在干净沙箱根之外：${candidate}（根 ${realRoot}）`);
  }
  const hit = boardInRawAncestors(candidate);
  if (hit !== null) {
    disposeContainer(candidate, realRoot);
    throw new Error(
      `沙箱容器 ${candidate} 的祖先链上有 ${GRAPH_DIR}（命中 ${join(hit, GRAPH_DIR)}）⇒「非工作区」语义不成立。`
      + ` 干净根 ${realRoot} 的祖先链上不应出现看板；请确认干净根位于仓库外（prep 会话见 ${HOST_PREP_ROOT_ENV}）`
      + `后重跑，**不要**去清理与本沙箱无关的看板。`,
    );
  }
  return candidate;
}

/**
 * 收掉**本次调用刚建的空容器**（失败路径专用）。
 *
 * 只在「容器由本函数 mkdtemp 独占创建、尚未交给调用方」时调用，所以删除是安全的：
 * 它不可能装着任何人的数据。必须删，否则每次判红都会在 `/tmp` 留一个空目录 —— 那就是本目标的
 * 「不在 `/tmp` 堆垃圾」被自己违反。
 *
 * 双保险：① 只删 `root/<tag>-XXXXXX` 形状（不删根、不删 `.dsh-graph` 等非容器项，更不去
 * 「顺手清理」造成判红的那个看板 —— 那应当是被人看见并处理的事实，不是被测试悄悄抹掉）；
 * ② 删完若根目录已空则一并删根，使正常/失败路径都不留痕。
 */
function disposeContainer(container: string, root: string): void {
  try {
    const real = realpathSync(container);
    if (dirname(real) !== realpathSync(root)) return; // 只处理干净根的直接子目录
    rmSync(real, { recursive: true, force: true });
  } catch {
    return; // 清理失败不掩盖真正要报的错误
  }
  try {
    if (readdirSync(realpathSync(root)).length === 0) rmdirSync(realpathSync(root));
  } catch { /* 根非空/已消失都无所谓 */ }
}

/**
 * 在 `os.tmpdir()` 下建一个祖先链干净的沙箱；创建后立刻自证，不满足直接抛（fail-closed）。
 *
 * 清理纪律：容器由本调用 **mkdtemp 独占创建**（随机后缀），`cleanup()` 连同容器一起删除，
 * 不在 `/tmp` 留垃圾。多进程并发时各自持有自己的容器，互不干扰。
 */
export function makeCleanSandbox(prefix: string, tag = "g647-clean-sandbox"): { dir: string; cleanup: () => void } {
  const container = cleanSandboxContainer(tag);
  let released = false;
  const cleanup = (): void => {
    if (released) return;
    released = true;
    // container 是本次调用独占的 mkdtemp 目录：删它即连根清理，且绝不越过该目录。
    const real = (() => { try { return realpathSync(container); } catch { return null; } })();
    if (!real || !isInsideCleanSandboxRoot(real)) return; // 绝不清理干净根之外的路径
    try { rmSync(real, { recursive: true, force: true }); } catch { /* 清理失败不掩盖测试结论 */ }
    // 容器删掉后若干净根已空，根也一并收掉：任何路径都不在 /tmp 留痕。
    // g-757：prep 会话的干净根归本次 prep 所有（由 prep 在结束时整体删除），这里只收自己的容器。
    try {
      if (!process.env[HOST_PREP_ROOT_ENV] && readdirSync(cleanSandboxRoot()).length === 0) rmdirSync(cleanSandboxRoot());
    } catch { /* 根非空/已消失都无所谓 */ }
  };
  try {
    const dir = assertClean(mkdtempSync(join(container, `${prefix}-`)));
    return { dir, cleanup };
  } catch (error) {
    cleanup(); // 自证失败也要把已建容器收掉，不留半成品
    throw error;
  }
}

/**
 * 「只是要一个在仓库 tmp/ 内的隔离沙箱」（**不**要求祖先链干净）。
 *
 * 绝大多数用例属于这一类：它们在自己的沙箱里建看板、跑 CLI/MCP，祖先链上有没有别的看板无关紧要。
 * 只有「非工作区 / 非 git 目录」那组才需要 {@link makeCleanSandbox} 的额外前提（在仓库外）。
 */
export function makeRepoTmpSandbox(prefix: string): { dir: string; cleanup: () => void } {
  mkdirSync(repoTmpRoot, { recursive: true });
  const base = realpathSync(repoTmpRoot);
  const dir = realpathSync(mkdtempSync(join(base, `${prefix}-`)));
  if (!isInsideRepoTmp(dir)) throw new Error(`隔离沙箱必须在仓库 tmp/ 内：${dir}`);
  return {
    dir,
    cleanup: () => {
      const real = (() => { try { return realpathSync(dir); } catch { return null; } })();
      if (!real || !isInsideRepoTmp(real)) return;
      try { rmSync(real, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

/** 断言：在仓库外干净根内、祖先链无看板、不在 Git 工作树内。 */
export function assertCleanSandbox(dir: string): void {
  assertClean(dir);
}

/**
 * 判定一个**已有目录**能否充当本组用例的「干净根」：在仓库 `tmp/` 之外，且祖先链无 `.dsh-graph`。
 *
 * ⚠ 如实说明**调用面**：本函数目前**没有生产调用点**（`scripts/`、`core/cli/`、分层入口都不调用它），
 * 唯一的调用者是守卫套件 `g681-clean-sandbox-external.test.ts` 的判据 3b。它**不是**「整层入口前置」：
 * 分层入口不校验 `TMPDIR` 位置，也不需要校验 —— `makeCleanSandbox` 自己就把沙箱建在仓库外的固定根并自证
 * （见 {@link cleanSandboxContainer} / {@link assertClean}），不依赖进程级 `TMPDIR` 落在哪。
 *
 * 保留它是因为它把「目录是否满足干净前提」抽成**可单独断言**的纯判定，守卫用例靠它钉住 fail-closed 文案；
 * 若将来真的要有前置校验，应显式接入入口，而不是靠本注释暗示它已在生效（att-004 返工项 ⑤ 修的就是这处误导）。
 *
 * @returns 规范化（realpath）后的目录；不满足则返回 `{ ok: false, reason }`（由入口 fail-closed）
 */
export function requireCleanTmpdir(dir: string, what = "TMPDIR"): { ok: true; dir: string } | { ok: false; reason: string } {
  const real = (() => { try { return realpathSync(dir); } catch { return null; } })();
  if (real === null) return { ok: false, reason: `${what}=${dir} 不存在` };
  if (isInsideRepoTmp(real)) {
    return {
      ok: false,
      reason: `${what}=${real} 落在仓库 tmp/ 内：该组用例要求祖先链无 ${GRAPH_DIR}，而仓库内任何位置的祖先链`
        + `必含主树看板 ⇒ 必须指向仓库外目录（例：${cleanSandboxRoot()}）。`,
    };
  }
  const hit = boardRootInAncestors(real);
  if (hit !== null) {
    return {
      ok: false,
      reason: `${what}=${real} 的祖先链上有 ${join(hit, GRAPH_DIR)} ⇒「非工作区」语义不成立；请换一个干净的仓库外目录。`,
    };
  }
  return { ok: true, dir: real };
}
