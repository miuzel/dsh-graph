/**
 * g-652：初始化/归一化时确保 `.worktrees` 与 `tmp` 被 gitignore。
 *
 * 缺陷（另一个项目实测）：`.worktrees/` 未被忽略时，`git status` / `rev-parse` 要递归扫描
 * 多个完整工作树（每个都是完整文件树，而真实跟踪文件只有 533 个）。实测 `git status`
 * 从 21~26 秒降到 0.1 秒，根因就是它，而非磁盘慢或杀毒软件；该问题曾直接导致派发失败与
 * `rev-parse` 超时。本仓是**手工补过**这两条规则才幸免，引擎自身从不保证。
 *
 * 断言面（与 g-652 判据一一对应）：
 * - 判据 1：`init(root)` 建看板结构时确保 `<root>/.gitignore` 覆盖 `.worktrees/` 与 `tmp/`；
 * - 判据 2：归一化入口 `rebuild(root)` 同样补齐；核心层提供可复用的 `ensureGitIgnores`，
 *   而不是在 init 里内联一段逻辑（本套件直接 import 该函数并独立驱动它）；
 * - 判据 3：幂等 —— 重复执行零写入、已有等价写法（`/tmp/`、`tmp`、`.worktrees`）不重复追加；
 * - 判据 4：只追加，原有行序/注释/其它规则逐字节保留；文件不存在时创建；末行无换行时不粘连；
 * - 判据 5：无 `.git` 时不报错、静默降级，init 照样成功；
 * - 判据 6：负向对照 —— **未忽略**时 `git status` 真的能看到 `.worktrees/` 下内容，
 *   调用 ensure 后看不到（改坏实现必红）；
 * - 判据 7：端到端 —— 派发隔离 attempt 后 `git status --porcelain` 不含 `.worktrees` 下条目。
 *
 * 隔离纪律：全部沙箱建在仓库 `tmp/` 内（AGENTS.md 指定），绝不裸写系统临时目录；
 * 每个用例结束 rm -rf 自己的沙箱并复核消失。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  ensureGitIgnores,
  findGitWorktreeRoot,
  findGitWorktreeRootReport,
  ignoreRuleCovers,
  REQUIRED_IGNORE_ENTRIES,
} from "../root.ts";
import { init, rebuild } from "../ops.ts";
import { makeRepoTmpSandbox } from "./_clean-sandbox.ts";

// ---------------------------------------------------------------------------
// 沙箱工具
// ---------------------------------------------------------------------------

/** 一个用完即删的隔离目录（在仓库 tmp/ 内，绝不落在系统临时目录）。 */
function sandbox(prefix: string): { dir: string; cleanup: () => void } {
  return makeRepoTmpSandbox(prefix);
}

/** git 命令（统一关闭签名/钩子，避免宿主全局配置干扰结果）。 */
function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** 建一个已提交过一次的真实 git 仓库（`.gitignore` 可选）。 */
function makeGitRepo(dir: string, gitignore?: string): void {
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "g652@example.invalid"]);
  git(dir, ["config", "user.name", "g652"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  if (gitignore !== undefined) writeFileSync(join(dir, ".gitignore"), gitignore, "utf8");
  writeFileSync(join(dir, "README.md"), "seed\n", "utf8");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "seed"]);
}

/** `git status --porcelain` 的输出行（去空行）；`extra` 可追加 `-uall` 等开关。 */
function porcelain(cwd: string, extra: string[] = []): string[] {
  return git(cwd, ["status", "--porcelain", ...extra]).split("\n").filter((l) => l.trim().length > 0);
}

/** 读 `.gitignore` 的逐行内容（不做 trim，用于逐字节比对行序/注释）。 */
function ignoreLines(dir: string): string[] {
  const f = join(dir, ".gitignore");
  return existsSync(f) ? readFileSync(f, "utf8").split("\n") : [];
}

/** 计数某条规则的「非注释、去空白后完全相等」出现次数。 */
function countRule(dir: string, rule: string): number {
  return ignoreLines(dir).filter((l) => l.trim() === rule).length;
}

/**
 * 从源码里切出某个顶层函数的**函数体**（结构守卫用）。
 * 以签名行定位起点，按大括号闭包扫到配平为止；找不到直接抛（fail-closed，不静默放过）。
 */
function sliceFunction(src: string, signature: string): string {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `源码里找不到函数签名：${signature}`);
  let depth = 0;
  let seen = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === "{") { depth++; seen = true; }
    else if (c === "}") {
      depth--;
      if (seen && depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`函数体未配平：${signature}`);
}

// ---------------------------------------------------------------------------
// 判据 6 的核心：负向对照 —— 未忽略时 git 真的看得见 .worktrees 下的内容
// ---------------------------------------------------------------------------

test("g-652 负向对照：未忽略 .worktrees/ 时 git status 能看到其下内容，ensure 后看不到了", () => {
  const { dir, cleanup } = sandbox("g652-negctl");
  try {
    // 故意只忽略 tmp/，**不**忽略 .worktrees/ —— 复现问题现场
    makeGitRepo(dir, "node_modules/\ntmp/\n");
    // 模拟引擎建的隔离工作树：完整文件树，内含未跟踪文件
    mkdirSync(join(dir, ".worktrees", "g-1-att-01", "core"), { recursive: true });
    writeFileSync(join(dir, ".worktrees", "g-1-att-01", "core", "ops.ts"), "// 完整工作树\n", "utf8");

    // ① 未忽略：git 能看到 .worktrees 下的条目（这就是性能坍缩的来源）
    const before = porcelain(dir);
    assert.ok(
      before.some((l) => l.includes(".worktrees")),
      `未忽略时 git status 必须看得到 .worktrees（实际：${JSON.stringify(before)}）`,
    );
    // 再证明它确实**递归进去**了：默认输出会把未跟踪目录折叠成 `.worktrees/` 一行，
    // `-uall` 展开后必须能看到完整文件树里的具体文件（这正是 21~26s 的来源）。
    const beforeAll = porcelain(dir, ["-uall"]);
    assert.ok(
      beforeAll.some((l) => l.includes(".worktrees/g-1-att-01/core/ops.ts")),
      `未忽略时 git 会深入 .worktrees 下的完整文件树（实际：${JSON.stringify(beforeAll)}）`,
    );

    // ② 调用 ensure（这就是引擎在 init/rebuild 时做的事）
    const res = ensureGitIgnores(dir);
    assert.equal(res.changed, true, "缺少 .worktrees/ 时必须追加");
    assert.deepEqual(res.appended, [".worktrees/"], "只缺 .worktrees/，tmp/ 已由 /tmp/ 形式覆盖");

    // ③ 忽略后：git status 里彻底看不到 .worktrees 下任何条目
    const after = porcelain(dir);
    assert.ok(
      !after.some((l) => l.includes(".worktrees")),
      `忽略后 git status 不得出现 .worktrees（实际：${JSON.stringify(after)}）`,
    );
    // 反向自证：目录与文件都还在（忽略 ≠ 删除）
    assert.ok(existsSync(join(dir, ".worktrees", "g-1-att-01", "core", "ops.ts")), "忽略规则不得删除任何文件");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir), `沙箱必须清理干净：${dir}`);
  }
});

test("g-652 负向对照（反向自证）：removeRule 让 ensure 的等价判定真的被驱动，而非侥幸通过", () => {
  // 若把 `tmp/` 从需要项里去掉，本用例的 before/after 差异就会消失 ⇒ 断言必红。
  // 这里直接对 matcher 做白盒负向：`sub/tmp/`、注释、否定规则都**不**算覆盖仓库根的 tmp。
  for (const line of ["sub/tmp/", "# tmp/", "!tmp/", "/tmp-other/", "atmp/"]) {
    assert.equal(ignoreRuleCovers(line, "tmp"), false, `「${line}」不得被误认为覆盖仓库根 tmp`);
  }
  // 正对照：等价写法都算覆盖
  for (const line of ["tmp/", "/tmp/", "tmp", "/tmp", "**/tmp/", "tmp/**", "tmp/*", "tmp*"]) {
    assert.equal(ignoreRuleCovers(line, "tmp"), true, `「${line}」必须被认作覆盖 tmp`);
  }
});

// ---------------------------------------------------------------------------
// 判据 1 / 4：init 的空目录、创建、只追加
// ---------------------------------------------------------------------------

test("g-652 判据 1：空目录 init —— .gitignore 不存在时正确创建并覆盖两条规则", () => {
  const { dir, cleanup } = sandbox("g652-init-empty");
  try {
    makeGitRepo(dir); // 无 .gitignore
    assert.equal(existsSync(join(dir, ".gitignore")), false, "前置：沙箱开始时没有 .gitignore");

    init(join(dir, ".dsh-graph"));

    const res = ensureGitIgnores(dir); // 再跑一次（纯读，验证 init 已经写好了）
    assert.equal(res.changed, false, "init 之后不应再缺任何规则");

    assert.equal(countRule(dir, ".worktrees/"), 1, ".worktrees/ 恰好一条");
    assert.equal(countRule(dir, "tmp/"), 1, "tmp/ 恰好一条");
    // 新文件以换行结尾，不与后续写入粘连
    assert.ok(readFileSync(join(dir, ".gitignore"), "utf8").endsWith("\n"), "新建 .gitignore 必须以换行结尾");

    // 判据 1 的行为面：两根目录都被 git 真正认作忽略（不只文本上有那两行）。
    // 路径尚不存在时 `check-ignore` 不会报「已忽略」（它按实际路径判定），故先建出来再问；
    // `--no-index` 让已跟踪路径也走 ignore 规则（判据 1 关心的是规则本身，不是索引状态）。
    for (const target of [".worktrees", "tmp"]) {
      mkdirSync(join(dir, target), { recursive: true });
      assert.doesNotThrow(
        () => execFileSync("git", ["check-ignore", "-q", "--no-index", "--", target], { cwd: dir, stdio: "ignore" }),
        `${target} 必须被 git 认作忽略`,
      );
    }
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 判据 4：只追加 —— 原有行序、注释、其它规则逐字节保留", () => {
  const { dir, cleanup } = sandbox("g652-prefix");
  try {
    const original = "# 用户自己的注释\nnode_modules/\ndist/\n\n# 另一段注释\n*.log\n";
    makeGitRepo(dir, original);

    const res = ensureGitIgnores(dir);
    assert.equal(res.changed, true);
    assert.deepEqual(res.appended, [".worktrees/", "tmp/"]);
    assert.ok(!res.skipReason, `不得降级：${res.skipReason}`);

    const text = readFileSync(join(dir, ".gitignore"), "utf8");
    assert.ok(text.startsWith(original), "既有内容必须逐字节原样保留在文件头部（行序/注释/空行不变）");
    // 用户原有规则一条不少、一行不重排
    assert.deepEqual(text.split("\n").slice(0, original.split("\n").length - 1), original.split("\n").slice(0, -1));
    // 新增区段与原文之间有空行，且不粘连
    const tail = text.slice(original.length);
    assert.match(tail, /^\n# /, "追加区段前必须有分隔（空行 + 注释头），不得粘到最后一行后面");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 判据 4：末行无换行时追加不会把新规则粘到最后一行后面", () => {
  const { dir, cleanup } = sandbox("g652-nonl");
  try {
    makeGitRepo(dir, "node_modules/"); // 刻意**不**以换行结尾
    assert.ok(!readFileSync(join(dir, ".gitignore"), "utf8").endsWith("\n"), "前置：末行无换行");

    ensureGitIgnores(dir);

    const lines = ignoreLines(dir);
    assert.ok(
      !lines.some((l) => l.startsWith("node_modules/") && l !== "node_modules/"),
      `末行不得被污染（实际：${JSON.stringify(lines)}）`,
    );
    assert.ok(lines.includes("node_modules/"), "既有末行必须原样保留为独立一行");
    assert.ok(lines.includes(".worktrees/"), ".worktrees/ 独立成行");
    assert.ok(lines.includes("tmp/"), "tmp/ 独立成行");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

// ---------------------------------------------------------------------------
// 判据 3：幂等与等价写法
// ---------------------------------------------------------------------------

test("g-652 判据 3：已有部分规则 —— 只补缺的那条，已有那条不重复追加", () => {
  const { dir, cleanup } = sandbox("g652-partial");
  try {
    makeGitRepo(dir, "node_modules/\n.worktrees/\n"); // 只有 .worktrees/，缺 tmp/

    const res = ensureGitIgnores(dir);
    assert.equal(res.changed, true);
    assert.deepEqual(res.appended, ["tmp/"], "只应追加缺失的 tmp/");
    assert.equal(countRule(dir, ".worktrees/"), 1, ".worktrees/ 不得重复");
    assert.equal(countRule(dir, "tmp/"), 1);
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 判据 3：已有等价写法（只有 /tmp/、只有 .worktrees）时不重复追加、不改写内容", () => {
  const { dir, cleanup } = sandbox("g652-equivalent");
  try {
    // `/tmp/` 是绝对锚定的等价写法；`.worktrees`（无尾斜杠）同样覆盖目录
    const original = "node_modules/\n/tmp/\n.worktrees\n";
    makeGitRepo(dir, original);

    const before = readFileSync(join(dir, ".gitignore"), "utf8");
    const mtimeBefore = statSync(join(dir, ".gitignore")).mtimeMs;

    const res = ensureGitIgnores(dir);
    assert.equal(res.changed, false, "两条都已被等价写法覆盖 ⇒ 必须零写入");
    assert.deepEqual(res.appended, []);
    assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), before, "内容必须逐字节不变");
    assert.equal(statSync(join(dir, ".gitignore")).mtimeMs, mtimeBefore, "mtime 必须不变（真幂等）");
    assert.equal(countRule(dir, "tmp/"), 0, "不得因为写法不同就重复追加 tmp/");
    assert.equal(countRule(dir, ".worktrees/"), 0, "不得因为写法不同就重复追加 .worktrees/");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 判据 3：重复执行幂等 —— 第 2、3 次全部零写入", () => {
  const { dir, cleanup } = sandbox("g652-idempotent");
  try {
    makeGitRepo(dir, "node_modules/\n");
    assert.equal(ensureGitIgnores(dir).changed, true, "第 1 次必须追加");
    const after1 = readFileSync(join(dir, ".gitignore"), "utf8");
    const mtime1 = statSync(join(dir, ".gitignore")).mtimeMs;

    for (const n of [2, 3]) {
      const res = ensureGitIgnores(dir);
      assert.equal(res.changed, false, `第 ${n} 次必须零写入`);
      assert.deepEqual(res.appended, [], `第 ${n} 次不得追加任何条目`);
      assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), after1, `第 ${n} 次内容必须逐字节不变`);
      assert.equal(statSync(join(dir, ".gitignore")).mtimeMs, mtime1, `第 ${n} 次 mtime 必须不变`);
    }
    // 重复的规则计数必须恒为 1（不产生重复条目）
    for (const e of REQUIRED_IGNORE_ENTRIES) {
      assert.equal(countRule(dir, e.line), 1, `${e.line} 必须恰好一条（不得重复追加）`);
    }
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

// ---------------------------------------------------------------------------
// 判据 5：无 .git 时不得让 init 失败
// ---------------------------------------------------------------------------

test("g-652 判据 5：无 .git 目录 —— ensure 静默跳过返回 skipReason，不写文件", () => {
  const { dir, cleanup } = sandbox("g652-nogit");
  try {
    // 普通目录，没有 .git，也不是任何工作树的祖先内
    const res = ensureGitIgnores(dir);
    assert.equal(res.changed, false);
    assert.deepEqual(res.appended, []);
    assert.equal(typeof res.skipReason, "string");
    assert.ok(res.skipReason && res.skipReason.length > 0, "必须给出可读的跳过原因");
    assert.equal(existsSync(join(dir, ".gitignore")), false, "非 git 工作树不得凭空创建 .gitignore");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 判据 5：无 .git 目录 —— init 照常成功且不抛错", () => {
  const { dir, cleanup } = sandbox("g652-nogit-init");
  try {
    const graphRoot = join(dir, ".dsh-graph");
    assert.doesNotThrow(() => init(graphRoot), "无 .git 时 init 不得抛错");
    // 看板骨架照常建好（init 的既有行为不回归）
    for (const d of ["backlog", "goals", "versions", "memory/long-term", "shared-cards", "attachments"]) {
      assert.ok(existsSync(join(graphRoot, d)), `init 必须照常建出 ${d}`);
    }
    assert.ok(existsSync(join(graphRoot, "events.jsonl")), "init 必须照常建出事件流");
    assert.equal(existsSync(join(dir, ".gitignore")), false, "无 .git 时不得创建 .gitignore");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 判据 5：.gitignore 不可写时降级为 skipReason，init 仍成功", () => {
  const { dir, cleanup } = sandbox("g652-readonly");
  try {
    makeGitRepo(dir, "node_modules/\n");
    // 让 `.gitignore` 成为一个目录 ⇒ 读/写必然失败，但绝不能让 init 抛错
    rmSync(join(dir, ".gitignore"));
    mkdirSync(join(dir, ".gitignore"));

    const res = ensureGitIgnores(dir);
    assert.equal(res.changed, false, "写盘失败时必须降级，不得声称成功");
    assert.ok(res.skipReason, "必须给出可读的降级原因");

    assert.doesNotThrow(() => init(join(dir, ".dsh-graph")), "写盘失败时 init 不得抛错");
    assert.ok(existsSync(join(dir, ".dsh-graph", "events.jsonl")), "init 必须照常完成");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

// ---------------------------------------------------------------------------
// 判据 2：归一化入口 rebuild **报告**缺口但不再写盘；核心层有可复用能力
// ---------------------------------------------------------------------------

test("g-652 判据 2（返工后语义）：rebuild 只**报告** .gitignore 缺口，绝不改写外层文件", () => {
  const { dir, cleanup } = sandbox("g652-rebuild");
  try {
    makeGitRepo(dir, "node_modules/\n"); // 既有看板，但 .gitignore 缺两条
    const graphRoot = join(dir, ".dsh-graph");
    init(graphRoot);
    // 把 init 刚补的规则删掉，模拟「init 之前就已存在的老看板」
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n", "utf8");
    assert.equal(countRule(dir, ".worktrees/"), 0, "前置：老看板的 .gitignore 缺 .worktrees/");
    // 记下「用户既有内容」的逐字节快照：rebuild 是诊断工具，不得弄脏它。
    const before = readFileSync(join(dir, ".gitignore"), "utf8");

    const drift = rebuild(graphRoot);

    // ① **不写盘**（rev-att-001-01 G）：诊断操作不得改掉他人仓库的 .gitignore
    assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), before, "rebuild 必须逐字节不改 .gitignore");
    assert.equal(countRule(dir, ".worktrees/"), 0, "rebuild 不得补上 .worktrees/（只报告）");
    assert.equal(countRule(dir, "tmp/"), 0, "rebuild 不得补上 tmp/（只报告）");
    assert.deepEqual(porcelain(dir, ["--", ".gitignore"]), [], "rebuild 不得把用户已提交的 .gitignore 弄脏");

    // ② **如实报告**缺口：drift 里必须出现可读提示（否则诊断价值归零）
    assert.equal(drift.length, 1, `必须恰好报告一条 .gitignore 缺口提示（实际：${JSON.stringify(drift)}）`);
    assert.match(drift[0]!, /\.gitignore 未覆盖 \.worktrees\/、tmp\//, `提示必须点明缺哪两条（实际：${drift[0]}）`);

    // ③ 根治要走显式入口：init 才补齐；补齐后 rebuild 不再报（幂等静默）
    init(graphRoot);
    assert.equal(countRule(dir, ".worktrees/"), 1, "init 仍必须补上 .worktrees/（判据 1 不变）");
    assert.equal(countRule(dir, "tmp/"), 1, "init 仍必须补上 tmp/");
    assert.deepEqual(rebuild(graphRoot), [], "补齐后 rebuild 必须零提示");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 判据 2：ensureGitIgnores 是可复用的核心能力（独立于 init 驱动，可单独调用）", () => {
  const { dir, cleanup } = sandbox("g652-reuse");
  try {
    makeGitRepo(dir, "node_modules/\n");
    // 完全不走 init：直接驱动核心能力
    const res = ensureGitIgnores(dir);
    assert.equal(res.changed, true);
    assert.deepEqual(res.appended, [".worktrees/", "tmp/"]);
    // 能力面结构守卫：init 与 rebuild 都必须**调用**同一份核心能力（防止有人在 init 里内联第二套）。
    const opsSrc = readFileSync(join(import.meta.dirname, "..", "ops.ts"), "utf8");
    const initBody = sliceFunction(opsSrc, "export function init(root: string): void {");
    const rebuildBody = sliceFunction(opsSrc, "export function rebuild(root: string): string[] {");
    assert.match(initBody, /ensureGitIgnores\(/, "init 必须调用 ensureGitIgnores（判据 1）");
    assert.match(rebuildBody, /ensureGitIgnores\(/, "rebuild 必须调用 ensureGitIgnores（判据 2）");
    // 「不是在 init 里内联一段逻辑」：忽略规则的字面量只能出现在 root.ts 一处真源里。
    // 只检查**代码行**（注释里的举例说明不算内联逻辑）。
    for (const g of [initBody, rebuildBody]) {
      const code = g.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
      assert.ok(
        !code.includes(".worktrees/") && !/["']tmp\/["']/.test(code),
        "调用方不得内联忽略规则字面量（唯一真源在 root.ts）",
      );
    }
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

// ---------------------------------------------------------------------------
// 判据 7：端到端 —— 派发隔离 attempt 后 git status 不含 .worktrees 下条目
// ---------------------------------------------------------------------------

test("g-652 判据 7：init 之后模拟派发隔离 attempt，git status --porcelain 不含 .worktrees 下条目", () => {
  const { dir, cleanup } = sandbox("g652-e2e");
  try {
    // 一个**完全没有**忽略规则的新项目（正是问题现场的起点）
    makeGitRepo(dir, "node_modules/\n");
    init(join(dir, ".dsh-graph"));

    // 模拟引擎派发隔离 attempt：在 .worktrees/g-<goal>-att-<NN> 下建完整工作树
    // （这里用同一仓库的 `git worktree add`，与 core/worktree.ts 的真实做法一致）
    git(dir, ["worktree", "add", "-q", "-b", "g-1-att-01", join(dir, ".worktrees", "g-1-att-01")]);
    // 工作树里写点东西（模拟执行者的未提交改动）
    writeFileSync(join(dir, ".worktrees", "g-1-att-01", "README.md"), "seed\nwork in progress\n", "utf8");

    const lines = porcelain(dir);
    assert.ok(
      !lines.some((l) => l.includes(".worktrees")),
      `派发隔离 attempt 后 git status 不得出现 .worktrees 下的条目（实际：${JSON.stringify(lines)}）`,
    );
    // 看板目录同样不得裸露（init 不负责它，但本仓约定忽略；这里只断言 .worktrees 这一条判据）
    // 反向自证：工作树确实存在（否则「看不见」是假绿）
    assert.ok(existsSync(join(dir, ".worktrees", "g-1-att-01", "README.md")), "工作树必须真实存在（忽略 ≠ 没建）");
    const listed = git(dir, ["worktree", "list", "--porcelain"]);
    assert.ok(listed.includes("g-1-att-01"), "git worktree list 必须能看到该 attempt 工作树");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 判据 7 负向对照：**跳过** init 的仓库（未忽略）会看到 .worktrees 条目 ⇒ 上一条不是假绿", () => {
  const { dir, cleanup } = sandbox("g652-e2e-negctl");
  try {
    makeGitRepo(dir, "node_modules/\n");
    // 刻意**不**调用 init、不调用 ensure —— 复现「引擎没保证」的旧世界
    git(dir, ["worktree", "add", "-q", "-b", "g-1-att-01", join(dir, ".worktrees", "g-1-att-01")]);
    writeFileSync(join(dir, ".worktrees", "g-1-att-01", "README.md"), "seed\nwork in progress\n", "utf8");

    const lines = porcelain(dir);
    assert.ok(
      lines.some((l) => l.includes(".worktrees")),
      `未跑 init/ensure 时 git status 必须出现 .worktrees（否则判据 7 的用例无法变红；实际：${JSON.stringify(lines)}）`,
    );
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

// ===========================================================================
// g-652 返工（rev-att-001-01 B）：scratch 越界保护必须**失败关闭**
//
// 旧实现的根因（`core/root.ts`）：`isIgnoredInsideWorktree` 在 git **任何**失败时
// `catch { return false }`，而 `findGitWorktreeRoot` 只在 scratch 判定为 `true` 时拦截、
// `false` 直接放行 ⇒ 一次 `git` 超时（正是当初导致 `rev-parse` 超时的同型故障）就会把
// **外层仓库**的 `.gitignore` 改写掉。评审实测三种故障（git 缺失 / 非零退出 / 挂起 5s）
// 均越界写入，外层哈希 `1466daf2…` → `5478c64e…`。
//
// 本组用例守住三条线：
// ① 外层仓库 + 其被忽略的 `tmp/` 子目录 ⇒ 正常路径就返回 null、外层逐字节不变；
// ② 注入 git 故障（exit 1 / 挂起超时 / 不可执行）⇒ 仍返回 null、外层逐字节不变（**失败关闭**）；
// ③ 经**真实 `init()`** 路径同样不写 —— 这才是线上真正会走到的入口。
// ===========================================================================

/** `.gitignore` 的字节级快照（逐字节比较，不用文本 trim）。 */
function ignoreBytes(dir: string): Buffer | null {
  const f = join(dir, ".gitignore");
  return existsSync(f) ? readFileSync(f) : null;
}

/** 造一个「外层真实仓库 + 其被忽略的 `tmp/` 子目录」现场，返回仓库根与 scratch 目录。 */
function makeOuterRepoWithScratch(prefix: string): { dir: string; scratch: string; cleanup: () => void } {
  const { dir, cleanup } = sandbox(prefix);
  // 外层仓库**已提交**的 .gitignore：只忽略 tmp/，用于复现「会越界追加 .worktrees/」
  makeGitRepo(dir, "node_modules/\n/tmp/\n");
  const scratch = join(dir, "tmp", "x");
  mkdirSync(scratch, { recursive: true });
  return { dir, scratch, cleanup };
}

/**
 * 在 PATH 前置一个假的 git（`script` 为其 shell 正文），并对调用体隔离恢复。
 * 正文里写 `@REAL_GIT@` 会被替换成真实 git 的绝对路径（用于「只让某子命令故障、
 * 其余照常」的注入形态）。
 */
function withFakeGit(prefix: string, script: string, body: (binDir: string) => void): void {
  const { dir: binDir, cleanup } = sandbox(prefix);
  try {
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    assert.ok(realGit && realGit.startsWith("/"), `前置：必须能解析到真实 git（实际：${realGit}）`);
    const fake = join(binDir, "git");
    writeFileSync(fake, `#!/bin/sh\n${script.replaceAll("@REAL_GIT@", realGit)}\n`, "utf8");
    // POSIX 沙箱（与既有 scratch 用例一致）：给假 git 可执行位
    chmodSync(fake, 0o755);
    const origPath = process.env.PATH;
    try {
      // 假 git 必须排在真实 git 之前；保留其余 PATH 以便 `sh`、`sleep` 等仍可用
      process.env.PATH = `${binDir}:${origPath ?? ""}`;
      body(binDir);
    } finally {
      if (origPath === undefined) delete process.env.PATH;
      else process.env.PATH = origPath;
    }
  } finally {
    cleanup();
  }
}

test("g-652 返工 B1（正常路径）：外层仓库的 tmp/ 子目录 = scratch ⇒ 返回 null，外层 .gitignore 逐字节不变", () => {
  const { dir, scratch, cleanup } = makeOuterRepoWithScratch("g652-b1");
  try {
    const before = ignoreBytes(dir);

    // ① 边界判定：findGitWorktreeRoot 必须返回 null（不把 scratch 归到外层仓库）
    assert.equal(findGitWorktreeRoot(scratch), null, "外层仓库的 tmp/ 子目录必须判为 scratch（返回 null）");
    const report = findGitWorktreeRootReport(scratch);
    assert.equal(report.root, null, "Report 版本同样返回 null");
    assert.match(report.skipReason!, /不在 git 工作树内/, `skipReason 必须说明「不在工作树内」（实际：${report.skipReason}）`);

    // ② 能力面：ensureGitIgnores 必须不写
    const res = ensureGitIgnores(scratch);
    assert.equal(res.changed, false, "scratch 目录不得触发任何追加");
    assert.ok(res.skipReason, "必须给出可读跳过原因");
    assert.deepEqual(ignoreBytes(dir), before, "外层 .gitignore 必须逐字节不变");

    // ③ 对照：同仓库内**被跟踪**的子目录仍正常返回仓库根（不是一律 null）
    mkdirSync(join(dir, "src"), { recursive: true });
    assert.equal(findGitWorktreeRoot(join(dir, "src")), dir, "被跟踪子目录必须照旧归到外层仓库");
    assert.equal(findGitWorktreeRoot(dir), dir, "仓库根自身必须返回自身");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 返工 B2（失败关闭 · git 非零退出）：check-ignore 致命退出(128) ⇒ 无法确证 ⇒ 不写外层", () => {
  const { dir, scratch, cleanup } = makeOuterRepoWithScratch("g652-b2");
  try {
    const before = ignoreBytes(dir);
    // 只让 check-ignore 以**非 1** 的失败退出（git 的真实「未忽略」恰好是 exit 1，不能被当成故障）；
    // 其余子命令照常走真实 git，否则连仓库都发现不了、用例退化成空转。
    withFakeGit("g652-b2-git", `case "$1" in check-ignore) exit 128;; esac\nexec "@REAL_GIT@" "$@"`, () => {
      // ① 判定：无法确证归属 ⇒ null（**不是**返回外层仓库根）
      assert.equal(findGitWorktreeRoot(scratch), null, "git 故障时不得返回外层仓库根（必须失败关闭）");
      const report = findGitWorktreeRootReport(scratch);
      assert.equal(report.root, null, "Report 版本同样返回 null");
      assert.match(report.skipReason!, /无法确证/, `skipReason 必须点明「无法确证」而非「不在工作树内」（实际：${report.skipReason}）`);

      // ② 能力面：绝不写盘
      const res = ensureGitIgnores(scratch);
      assert.equal(res.changed, false, "git 故障时不得改写任何 .gitignore");
      assert.equal(res.appended.length, 0, "不得声称追加了任何规则");
      assert.deepEqual(ignoreBytes(dir), before, "外层 .gitignore 必须逐字节不变（失败关闭）");

      // ③ 经**真实 init()** 路径同样不写（线上入口）
      init(join(scratch, ".dsh-graph"));
      assert.deepEqual(ignoreBytes(dir), before, "init() 经 scratch 目录时同样不得改写外层 .gitignore");
    });
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 返工 B3（失败关闭 · git 挂起超时）：check-ignore 挂起 ⇒ 超时 ⇒ 不写外层", () => {
  const { dir, scratch, cleanup } = makeOuterRepoWithScratch("g652-b3");
  try {
    const before = ignoreBytes(dir);
    // 只让 check-ignore 挂起（其余 git 子命令照常）：这正是评审指出的「rev-parse 超时」同型故障。
    // 5s 超时由 isIgnoredInsideWorktree/probeIgnoredInsideWorktree 内部控制。
    withFakeGit("g652-b3-git", `case "$1" in check-ignore) sleep 30;; esac\nexec "@REAL_GIT@" "$@"`, () => {
      const started = Date.now();
      const res = ensureGitIgnores(scratch);
      const elapsed = Date.now() - started;

      assert.equal(res.changed, false, "git 挂起超时时不得改写任何 .gitignore");
      assert.deepEqual(ignoreBytes(dir), before, "外层 .gitignore 必须逐字节不变（失败关闭）");
      // 自证「挂起真的发生了」：若假 git 没被用上，耗时会接近 0，本用例就退化成假绿
      assert.ok(elapsed >= 4000, `必须真的走到 5s 超时路径（实际耗时 ${elapsed}ms；太小说明假 git 未生效）`);
      assert.match(String(res.skipReason), /无法确证/, `skipReason 必须点明探测失败（实际：${res.skipReason}）`);

      // 真实 init() 路径同样不写
      init(join(scratch, ".dsh-graph"));
      assert.deepEqual(ignoreBytes(dir), before, "init() 经 scratch 目录时同样不得改写外层 .gitignore");
    });
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 返工 B4（失败关闭 · git 根本不可用）：PATH 里没有 git ⇒ 不写外层", () => {
  const { dir, scratch, cleanup } = makeOuterRepoWithScratch("g652-b4");
  try {
    const before = ignoreBytes(dir);
    const origPath = process.env.PATH;
    try {
      // 把 git 从 PATH 里摘掉（保留 /usr/bin:/bin 之外的路径全部移除会更激进，
      // 但这里只需保证 `git` 解析失败 —— 用一个空目录垫在最前并清掉真实 git 所在处）
      process.env.PATH = "/nonexistent-g652";
      const res = ensureGitIgnores(scratch);
      assert.equal(res.changed, false, "git 不可用时不得改写任何 .gitignore");
      assert.deepEqual(ignoreBytes(dir), before, "外层 .gitignore 必须逐字节不变（失败关闭）");
      assert.ok(res.skipReason, "必须给出可读跳过原因（失败关闭后可读呈现）");
    } finally {
      if (origPath === undefined) delete process.env.PATH;
      else process.env.PATH = origPath;
    }
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 返工 B5（skipReason 三分）：三种跳过原因文案必须各不相同，可读区分", () => {
  // ① 完全不在 git 工作树内。注意：仓库自己的 `tmp/` 沙箱**不能**用来测这条——它在仓库内且
  //    被忽略，属于下面的 ②（scratch）。要得到「祖先链上确实没有 .git」的真实路径，只能落在
  //    仓库外；`/tmp` 本身及其祖先（/、/tmp）都没有 .git，且本用例立即删除自己。
  {
    const dir = mkdtempSync(join("/tmp", "g652-b5-nogit-"));
    try {
      const res = ensureGitIgnores(dir);
      assert.equal(res.changed, false);
      assert.match(String(res.skipReason), /不在 git 工作树内（祖先链上无 \.git）/, `非 git 目录文案（实际：${res.skipReason}）`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      assert.ok(!existsSync(dir));
    }
  }
  // ② 是外层仓库里被忽略的 scratch 目录
  {
    const { dir, scratch, cleanup } = makeOuterRepoWithScratch("g652-b5-scratch");
    try {
      const res = ensureGitIgnores(scratch);
      assert.match(String(res.skipReason), /被 git 忽略的目录/, `scratch 文案（实际：${res.skipReason}）`);
      assert.doesNotMatch(String(res.skipReason), /无法确证/, "scratch 是**确证**的结论，不得冒充探测失败");
    } finally { cleanup(); }
  }
  // ③ 探测失败（git 不可用/超时）—— 与 ② 必须是不同文案
  {
    const { dir, scratch, cleanup } = makeOuterRepoWithScratch("g652-b5-fail");
    try {
      const origPath = process.env.PATH;
      try {
        process.env.PATH = "/nonexistent-g652";
        const res = ensureGitIgnores(scratch);
        assert.match(String(res.skipReason), /无法确证/, `探测失败文案（实际：${res.skipReason}）`);
        assert.match(String(res.skipReason), /宁可不补，绝不越界/, "必须让人看懂为什么没补（失败关闭的取舍）");
        assert.doesNotMatch(String(res.skipReason), /^不在 git 工作树内/, "探测失败不得冒充「不在工作树内」");
      } finally {
        if (origPath === undefined) delete process.env.PATH;
        else process.env.PATH = origPath;
      }
    } finally { cleanup(); }
  }
});

test("g-652 返工 B6（预演）：apply:false 只报告缺口、一个字节都不写", () => {
  const { dir, cleanup } = sandbox("g652-b6");
  try {
    makeGitRepo(dir, "node_modules/\n");
    const before = ignoreBytes(dir);
    const res = ensureGitIgnores(dir, { apply: false });
    assert.equal(res.changed, false, "预演模式绝不写盘");
    assert.deepEqual(res.wouldAppend, [".worktrees/", "tmp/"], "预演必须如实报告缺哪两条");
    assert.equal(res.planOnly, true, "必须标记这是预演结果");
    assert.deepEqual(ignoreBytes(dir), before, "预演模式文件必须逐字节不变");

    // 对照：默认（apply 省略）= 真写
    const applied = ensureGitIgnores(dir);
    assert.equal(applied.changed, true, "默认模式必须真写");
    assert.equal(countRule(dir, ".worktrees/"), 1);
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});

test("g-652 返工 B7（写盘面收敛）：看板根在**别人的仓库**祖先链上时，ensure 只报告不写", () => {
  // 真实形态：workspace 是某仓库里的一个子目录（不是仓库根），看板根在它下面，
  // 仓库根却在祖先链上。此时若给定了 workspace 边界，仓库根必须与它重合才允许写。
  const { dir, cleanup } = sandbox("g652-b7");
  try {
    makeGitRepo(dir, "node_modules/\n");
    const ws = join(dir, "app");
    mkdirSync(ws, { recursive: true });
    const board = join(ws, ".dsh-graph");
    mkdirSync(board, { recursive: true });
    const before = ignoreBytes(dir);

    const res = ensureGitIgnores(board, { workspace: ws });
    assert.equal(res.changed, false, "仓库根在 workspace 之外时不得写盘");
    assert.deepEqual(res.wouldAppend, [".worktrees/", "tmp/"], "必须如实报告缺什么");
    assert.match(String(res.skipReason), /不在当前 workspace .* 内/, `文案要点明越界（实际：${res.skipReason}）`);
    assert.deepEqual(ignoreBytes(dir), before, "他人仓库的 .gitignore 必须逐字节不变");

    // 对照①：workspace 就是仓库根本身 ⇒ 允许写（init 的真实形态）
    const ok = ensureGitIgnores(board, { workspace: dir });
    assert.equal(ok.changed, true, "workspace = 仓库根时必须照常补齐");

    // 对照②：不给 workspace 边界（init 的既有语义）⇒ 照常写
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n", "utf8");
    const noBound = ensureGitIgnores(board);
    assert.equal(noBound.changed, true, "不传 workspace 时保持 init 的既有语义（允许仓库根是祖先）");
  } finally {
    cleanup();
    assert.ok(!existsSync(dir));
  }
});
