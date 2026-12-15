/**
 * core/tests/g355-mock-seed-shared-card.test.ts
 *
 * g-355 回归守卫：`scripts/dsh-graph-mock-seed.mjs` 定位卡片必须走**项目共享池**
 * `.dsh-graph/shared-cards/`（g-183 起 `add-card` CLI 默认建共享卡），而不是 goal 自有目录。
 *
 * 为什么需要（不是理论风险）：polish 第 4 步曾按 `<goal>/cards/<id>.md` 找卡，而 add-card
 * 默认把卡建进共享池 ⇒ 真实运行必然 ENOENT
 * `…/.dsh-graph/versions/v1.4/goals/g-003/cards/shared-<id>.md` 且 seed exit 1，
 * README（根 + npm）的截图复现回路整条断掉。该故障只有「真跑一次 seed」才暴露：
 * 静态读代码、单测引擎 API 都看不到 seed 自己的路径拼接。
 *
 * 两个断言面（全部 hermetic：MOCK_ROOT 落在 os.tmpdir() 的一次性沙箱，绝不触碰仓库数据，
 * 也绝不写主树 dist/）：
 *  A. 端到端（判据 1/2/4/6）：真跑 seed（带 `--validate`）⇒ exit 0、stderr 无 ENOENT、
 *     `validate: PASS` + `rebuild: consistent`、14 个目标 / 4 张共享卡；
 *     并定点断言 polish 第 4 步写的那张收集卡（g-003 引用的共享卡）在**共享池**里
 *     status=collecting、summary 已写 —— 修复后仍命中同一张卡，语义未退化。
 *  B. 负向对照「改坏即红」（判据 1）：把 seed 源码里的卡片定位锚点**锚定回退**成旧布局
 *     （锚点必须恰好命中一次，漂移即抛错，绝不静默变成永真），在沙箱镜像里重放同一 seed
 *     ⇒ 必须非 0 退出且 stderr 报 `<goal>/cards/shared-*.md` 的 ENOENT。
 *     判别力由 B 钉住：把 A 的修复撤掉，B 的断言面立刻翻转为红。
 *
 * 落点（负责人 2026-12-15 裁决）：**沙箱与镜像一律落在本项目仓库的 `tmp/`**（`tempRoot()`），
 * 不再挑系统临时目录 —— 受限沙箱只保证 `<仓库>/tmp/` 可写。断言面（exit 0 / 共享池定位 /
 * 计数）一字未改。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const SEED = join(REPO, "scripts", "dsh-graph-mock-seed.mjs");
const VERSION_SLUG = "v1.4";

/** seed 自带脱敏自检的敏感字样（见 `scripts/dsh-graph-mock-seed.mjs` 的脱敏自检段）。 */
const SEED_SENSITIVE = ["session-", "/home/", "/workspace/", "~/.dsh", "api_key", "token"];

/**
 * 本套件的临时根：**本项目仓库内的 `tmp/`**（负责人 2026-12-15 裁决）。
 *
 * 为什么不再挑「仓库外的系统临时目录」：受限沙箱只保证 `<仓库>/tmp/` 可写，系统 `/tmp` 下
 * 既不可写、也无法让镜像里的 `core/*.ts` 正常解析（实测负向用例在 `/tmp` 镜像里
 * `ERR_MODULE_NOT_FOUND`）—— 那是**环境**红，不是断言面红。故统一落在 `<仓库>/tmp/`
 * （已被 .gitignore 忽略，用例结束即删，与仓库其它测试的临时目录纪律一致）。
 *
 * 脱敏自检不受影响：seed 的敏感字样自检作用在 **mock 数据里内嵌的路径**上，而 mock 数据根
 * 由调用方显式给出（本套件用 `mockRoot` 参数），与沙箱/镜像落点解耦。
 */
function tempRoot(): string {
  const base = join(REPO, "tmp");
  mkdirSync(base, { recursive: true });
  return base;
}

/**
 * **mock 数据根**：与沙箱/镜像落点解耦的一处可写位置，且路径不含 seed 脱敏自检的敏感字样。
 *
 * 为什么要解耦：裁决要求沙箱/镜像落在本项目 `tmp/`，但 mock 数据里内嵌的是**绝对路径**，
 * 而本仓库路径含 `/home/`、`/workspace/` ⇒ seed 的脱敏自检（正确地）判红。
 * 该自检是产品行为，不得放宽；只能让**数据**落在不含敏感字样的位置。
 * 候选顺序：显式覆盖 ⇒ 系统临时目录；均不可用时返回仓库 `tmp/`（届时自检会如实报红，
 * 不会被静默吞掉）。
 */
function mockDataRoot(): string {
  const repoPrefix = `${resolve(REPO)}/`;
  for (const raw of [process.env.DSH_G355_OUTSIDE_TMP, "/tmp", process.env.TEMP, process.env.TMP, tmpdir()]) {
    if (!raw) continue;
    const base = resolve(raw);
    if (`${base}/`.startsWith(repoPrefix)) continue;
    if (SEED_SENSITIVE.some((x) => `${base}/`.includes(x))) continue;
    try {
      const probe = mkdtempSync(join(base, "g355-probe-"));
      rmSync(probe, { recursive: true, force: true });
      return base;
    } catch { /* 不可写 ⇒ 试下一个 */ }
  }
  return tempRoot();
}

/** 解析 seed 写出的 `--- <JSON> ---` frontmatter（与 seed 的 readGoalDoc 同构）。 */
function frontmatter(file: string): Record<string, any> {
  const text = readFileSync(file, "utf8");
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  assert.ok(m, `frontmatter 解析失败：${file}`);
  return JSON.parse(m![1]);
}

function runSeed(script: string, mockRoot: string) {
  return spawnSync(process.execPath, [script, "--validate"], {
    cwd: dirname(script),
    env: { ...process.env, MOCK_ROOT: mockRoot },
    encoding: "utf8",
    timeout: 300_000,
  });
}

/**
 * 让 tmp 镜像里的 `core/*.ts` 仍能解析 `yaml` 等依赖：把镜像根下的 node_modules 符号链接到
 * 仓库（或任一上层目录）的 node_modules（与 g347-help-asset-guard 同一手法）——
 * 镜像因此不必落在仓库内，沙箱保持 hermetic。
 * @returns 是否成功建立链接（未找到 node_modules 时返回 false，调用方给出可读诊断）
 */
function linkDependencies(mirrorRoot: string): boolean {
  for (let dir = REPO; ; ) {
    const candidate = join(dir, "node_modules");
    if (existsSync(candidate)) {
      symlinkSync(candidate, join(mirrorRoot, "node_modules"), "dir");
      return true;
    }
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

const T = { timeout: 300_000 };

test("g-355 A：seed 端到端跑通，收集卡落在共享池（不再 ENOENT）", T, () => {
  const sandbox = mkdtempSync(join(tempRoot(), "g355-seed-"));
  // 落点自证（负责人 2026-12-15 裁决）：沙箱必须在**本项目** `tmp/` 下，不得漂回系统临时目录。
  assert.ok(sandbox.startsWith(join(REPO, "tmp") + sep), `沙箱必须落在本项目 tmp/（实得 ${sandbox}）`);
  // 沙箱在本项目 tmp/（裁决）；**mock 数据**另落 `mockDataRoot()`（不含敏感字样）——
  // 否则数据里内嵌的仓库绝对路径会命中 seed 脱敏自检（那是产品行为，不放宽）。
  const mockRoot = join(mkdtempSync(join(mockDataRoot(), "g355-mock-")), "mock-demo");
  try {
    const r = runSeed(SEED, mockRoot);
    const stderr = r.stderr ?? "";
    const stdout = r.stdout ?? "";
    assert.equal(r.status, 0, `seed 必须 exit 0（ENOENT 回归）；stderr=${stderr}`);
    assert.doesNotMatch(stderr, /ENOENT/, "修复后不得再出现 ENOENT");
    assert.match(stdout, /validate: PASS/);
    assert.match(stdout, /rebuild: consistent/);

    // 条目计数（判据 6）：14 个目标（10 版本内 + 3 backlog + 1 独立）
    assert.equal((stdout.match(/\[seed\] 创建 g-\d+/g) ?? []).length, 14);

    const graph = join(mockRoot, ".dsh-graph");
    const sharedDir = join(graph, "shared-cards");
    assert.ok(existsSync(sharedDir), "项目共享池 .dsh-graph/shared-cards/ 必须存在");
    const shared = readdirSync(sharedDir).filter((f) => f.endsWith(".md"));
    assert.ok(shared.length >= 4, `共享卡至少 4 张（实际 ${shared.length}）`);
    for (const f of shared) assert.match(f, /^shared-[0-9a-f]{8}\.md$/);

    // 定点：g-003 的收集卡 = polish 第 4 步写入的那张，必须在共享池且语义正确
    const g3 = frontmatter(join(graph, "versions", VERSION_SLUG, "goals", "g-003", "goal.md"));
    assert.equal(g3.context_cards.length, 1, "g-003 引用 1 张共享卡");
    for (const ref of g3.context_cards as string[]) {
      const f = join(sharedDir, `${ref}.md`);
      assert.ok(existsSync(f), `收集卡必须在共享池：${ref}`);
      const meta = frontmatter(f);
      assert.equal(meta.scope, "shared");
      assert.equal(meta.status, "collecting");
      assert.equal(meta.summary, "收集子代理已派发，等待填充");
    }
    // 旧布局不得再被写：goal 自有 cards/ 目录不该出现在 mock 数据里
    assert.ok(
      !existsSync(join(graph, "versions", VERSION_SLUG, "goals", "g-003", "cards")),
      "g-003 不应再有 goal 自有 cards/ 目录",
    );

    // 其余卡片生成不退化（判据 4）：g-006 的 3 张卡同样经共享池解析
    const g6 = frontmatter(join(graph, "versions", VERSION_SLUG, "goals", "g-006", "goal.md"));
    assert.equal(g6.context_cards.length, 3, "g-006 引用 3 张共享卡");
    for (const ref of g6.context_cards as string[]) {
      const f = join(sharedDir, `${ref}.md`);
      assert.ok(existsSync(f), `g-006 的卡必须在共享池：${ref}`);
      const meta = frontmatter(f);
      assert.equal(meta.status, "reviewed");
      assert.ok(meta.summary && meta.filled_by, "填卡/复核状态不得退化");
    }

    // backlog / 版本泳道结构不退化
    assert.equal(
      readdirSync(join(graph, "backlog")).filter((f) => f.endsWith(".md")).length,
      3,
      "backlog 3 个目标",
    );
    assert.ok(existsSync(join(graph, "versions", VERSION_SLUG, "version.md")));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("g-355 B 负向对照：卡片定位回退到 goal 自有目录 ⇒ seed 必红", T, () => {
  const sandbox = mkdtempSync(join(tempRoot(), "g355-neg-"));
  // 落点自证同上：镜像也必须在本项目 `tmp/` 下（裁决要求，也为修掉「/tmp 镜像导入不了源码」）。
  assert.ok(sandbox.startsWith(join(REPO, "tmp") + sep), `镜像沙箱必须落在本项目 tmp/（实得 ${sandbox}）`);
  const mirror = join(sandbox, "mirror");
  try {
    // 锚点化回退：每个锚点必须恰好命中一次（锚点漂移即抛错，不静默变成永真）
    const src = readFileSync(SEED, "utf8");
    const ANCHOR = "const cardFile = cardFileOf(pc.file, pc.cardId);";
    assert.equal(src.split(ANCHOR).length - 1, 1, "锚点必须恰好命中一次");
    const reverted = src.replace(
      ANCHOR,
      'const cardFile = path.join(path.dirname(pc.file), "cards", `${pc.cardId}.md`);',
    );
    assert.notEqual(reverted, src);

    mkdirSync(join(mirror, "scripts"), { recursive: true });
    writeFileSync(join(mirror, "scripts", "dsh-graph-mock-seed.mjs"), reverted);
    // 镜像 core 入口及其纯域依赖，不改变负向断言目标。
    cpSync(join(REPO, "core", "domain"), join(mirror, "core", "domain"), { recursive: true });
    mkdirSync(join(mirror, "core"), { recursive: true });
    for (const f of readdirSync(join(REPO, "core"))) {
      if (f.endsWith(".ts")) cpSync(join(REPO, "core", f), join(mirror, "core", f));
    }
    // g-630：ops.ts 现在经 `./cli/goal-files.ts` 转调目标文件枚举/读取的**唯一实现**（相对导入），
    // 镜像必须一并复制 `core/cli/*.ts`（只需非测试的模块文件），否则镜像里的 ops.ts 在 import 期
    // 就 ERR_MODULE_NOT_FOUND，负向断言的错误签名会被掩盖。只补依赖，不放宽任何裁决。
    cpSync(join(REPO, "core", "cli"), join(mirror, "core", "cli"), {
      recursive: true,
      filter: (src) => !src.includes(`${sep}tests${sep}`) && (statSync(src).isDirectory() || src.endsWith(".ts")),
    });
    // g-667：`core/requests.ts` 现在经 `./service/credentials.ts` 取签发密钥生成器（相对导入）。
    // 镜像必须一并复制 `core/service/*.ts`，否则镜像里的 requests.ts 在 import 期就
    // ERR_MODULE_NOT_FOUND ⇒ 负向断言的错误签名（ENOENT）被掩盖。只补依赖，不放宽裁决。
    cpSync(join(REPO, "core", "service"), join(mirror, "core", "service"), {
      recursive: true,
      filter: (src) => !src.includes(`${sep}tests${sep}`) && (statSync(src).isDirectory() || src.endsWith(".ts")),
    });
    // g-496：core 现在会在**模块加载期**读取提示词正文资产（`attempt-report-skeleton.<lang>.md` 等），
    // 按模块位置解析 ⇒ 本镜像的 `core/ops.ts` 走源形态 `../prompts/`（**公共层**，位于 core 同级）。
    // 必须把 prompts 一并复制，否则 seed 会在 import 期 fail-closed 抛错（错误签名变成
    // «prompt asset missing»，掩盖本用例真正要验的 ENOENT 回退缺陷）。只补依赖，不放宽裁决。
    cpSync(join(REPO, "prompts"), join(mirror, "prompts"), { recursive: true });
    assert.ok(linkDependencies(mirror), "未找到 node_modules，无法在 tmp 镜像里解析 yaml 等依赖");

    // 同 A：镜像在项目 tmp/（裁决），mock 数据另落不含敏感字样的位置。
    const brokenRoot = join(mkdtempSync(join(mockDataRoot(), "g355-brok-")), "mock-broken");
    const r = runSeed(join(mirror, "scripts", "dsh-graph-mock-seed.mjs"), brokenRoot);
    assert.notEqual(r.status, 0, "回退到旧布局后 seed 必须失败");
    assert.match(r.stderr ?? "", /ENOENT/);
    assert.match(r.stderr ?? "", /cards[/\\]shared-/, "必须报出 goal 自有 cards/ 下的共享卡路径");
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
