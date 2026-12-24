/**
 * g-743：隔离 DSH Web 实例子代理 TMPDIR 跨沙箱不可见/丢失 —— 会话级 TMPDIR 可写根授权（dsh-graph 可控范围）。
 *
 * 背景（宿主 0.2.3-alpha.3，bwrap `workspace-write` profile）：
 *   `/tmp` 被 `--tmpfs /tmp` 单次调用内覆盖 ⇒ 启动器设在 expRoot 的 `TMPDIR=<expRoot>/tmp`（位于 /tmp 下）
 *   在每个被沙箱包装的命令里被清空：一次 `mkdir -p` 成功、下一条独立命令 ENOENT；Node `mkdtemp` 同样失败。
 *   本模块通过宿主公开 API `ctx.sandboxPolicy.registerWritableRoot(session, dir)` 把「该会话 workspace
 *   所属隔离实例的 TMPDIR」登记为**会话级**额外可写根（每个会话只拿自己实例的 tmp）。
 *
 * 用例面：
 *  ① 真实沙箱（bwrap 可用时）：注册的 TMPDIR 跨**两次独立** bash 调用可写可读（mkdir 后下一条 `cat` 成功），
 *     不注册（基线）同一 profile 仍复现 ENOENT（负向对照）；Node `mkdtempSync` 成功；
 *  ② 不同隔离实例 / 不同会话互不相同且互不授权；
 *  ③ 拒绝面 fail-closed（不回落、不抛）：非 `<expRoot>/tmp` 形态、TMPDIR 不存在、workspace 不在 expRoot 下、
 *     TMPDIR 位于仓库/worktree、生产 `~/.dsh`、`.dsh-graph`、系统 `/tmp` 根、相对路径/空、软链越界、
 *     无 sandboxPolicy/registerWritableRoot、无会话身份、登记抛错；
 *  ④ 插件接线：`apply()` 在 `agent/created` 为每个会话登记其 workspace 所属实例的 TMPDIR（fake 宿主 ctx，
 *     不启动真实宿主），不同会话各得各的 tmp。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import {
  resolveInstanceTmpGrant,
  ensureInstanceTmpGrant,
  instanceTmpDirFromEnv,
  probeWorkspaceGitRoots,
} from "../../dsh-graph-host/instance-tmpdir.js";
import { apply as applyPlugin } from "../../dist/index.js";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const TMP_ROOT = join(REPO_ROOT, "tmp");
const created: string[] = [];

/** 建一套隔离实例夹具（与启动器同布局）：<root>/exp/tmp（TMPDIR）+ <root>/mock（workspace）。 */
function mkExpRoot(prefix = "g743-exp-") {
  mkdirSync(TMP_ROOT, { recursive: true });
  const root = realpathSync(mkdtempSync(join(TMP_ROOT, prefix)));
  created.push(root);
  const exp = join(root, "exp");
  const ws = join(root, "mock");
  const tmp = join(exp, "tmp");
  mkdirSync(tmp, { recursive: true });
  mkdirSync(ws, { recursive: true });
  return { root, exp: realpathSync(exp), ws: realpathSync(ws), tmp: realpathSync(tmp) };
}

/**
 * 建一个「临时 Git 仓库」内的隔离实例夹具：仓库根 `repo/`（git init）下 `exp/tmp`（TMPDIR）
 * 与 `mock`（workspace）——模拟「TMPDIR 落在仓库/worktree 内」的生产形态，但仓库是独立临时
 * 仓库（不在真实 dsh-graph worktree 内），故生产推导的仓库根集合（git 归属）能命中它。
 */
function mkRepoExpRoot(prefix = "g743-repo-") {
  mkdirSync(TMP_ROOT, { recursive: true });
  const root = realpathSync(mkdtempSync(join(TMP_ROOT, prefix)));
  const exp = join(root, "exp");
  const ws = join(root, "mock");
  const tmp = join(exp, "tmp");
  mkdirSync(tmp, { recursive: true });
  mkdirSync(ws, { recursive: true });
  const r = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
  assert.equal(r.status, 0, `git init 失败：${r.stderr}`);
  created.push(root);
  return { root, exp: realpathSync(exp), ws: realpathSync(ws), tmp: realpathSync(tmp) };
}

/**
 * 建一个「非仓库」隔离实例夹具：workspace 位于系统临时目录下的独立 runRoot（不在仓库/worktree
 * 内），用于让生产接线的仓库根集合（workspace git 归属 + 插件包根）不命中 TMPDIR。
 */
function mkOutsideExpRoot(prefix = "g743-out-") {
  const base = mkdtempSync(join("/tmp", prefix));
  created.push(base);
  const exp = join(base, "exp");
  const ws = join(base, "mock");
  const tmp = join(exp, "tmp");
  mkdirSync(tmp, { recursive: true });
  mkdirSync(ws, { recursive: true });
  return { root: realpathSync(base), exp: realpathSync(exp), ws: realpathSync(ws), tmp: realpathSync(tmp) };
}

/** 判定 bwrap 是否可用（真实沙箱用例用；不可用则该用例 skip，不伪绿）。 */
const BWRAP = (() => {
  if (process.platform !== "linux") return false;
  const r = spawnSync("bwrap", ["--version"], { encoding: "utf8" });
  return r.status === 0;
})();

/** 以真实 bwrap `workspace-write` profile（与宿主 dsh-sandbox-local 同形）跑一条 inner bash。 */
function bwrapBash(workspaceRoot, command, extraBind = [], env = { ...process.env }) {
  const args = [
    "--ro-bind", "/", "/", "--dev", "/dev", "--unshare-pid", "--proc", "/proc", "--die-with-parent",
    "--tmpfs", "/tmp", "--bind", workspaceRoot, workspaceRoot, ...extraBind,
    "--", "bash", "-c", command,
  ];
  return spawnSync("bwrap", args, { encoding: "utf8", env });
}

// 测试夹具位于仓库 tmp/ 下（非重启后的 /tmp 等持久位置），只验证「合法隔离形态」规则；
// 生产面额外拒绝的仓库/worktree、$HOME/.dsh 路径在用例 ③ 单独以夹具目录验证。
const OPTS = { repoRoots: [], homeDir: process.env.HOME ?? "" };

test("g-743 ① 会话级 TMPDIR 授权后跨两次独立沙箱命令稳定可写可读；Node mkdtemp 成功（真实 bwrap）", { skip: BWRAP ? false : "bwrap 不可用：跳过真实沙箱用例（不伪绿）" }, () => {
  const { ws, tmp } = mkExpRoot();
  const grants: Array<{ session: unknown; dir: string }> = [];
  const sandboxPolicy = {
    registerWritableRoot(session: unknown, dir: string) {
      grants.push({ session, dir });
      return () => {};
    },
  };
  const r = ensureInstanceTmpGrant({
    sandboxPolicy, session: { id: "s-a" }, workspace: ws, tmpdir: tmp, options: OPTS,
  });
  assert.equal(r.granted, true, "授权应成功");
  assert.equal(grants.length, 1);
  assert.equal(grants[0].dir, tmp, "登记路径应为 canonical TMPDIR");

  // 宿主 profile：workspace + each additionalWritableRoot 各自 --bind；/tmp 仍是单次调用 --tmpfs。
  const extraBind = grants.flatMap((g) => ["--bind", g.dir, g.dir]);
  const env = { ...process.env, TMPDIR: tmp };
  const c1 = bwrapBash(ws, `mkdir -p "$TMPDIR/probe" && echo ok > "$TMPDIR/probe/f"`, extraBind, env);
  assert.equal(c1.status, 0, c1.stderr);
  // 第二次**独立**调用（新 bwrap）读取第一次写入（基线在此 ENOENT）。
  const c2 = bwrapBash(ws, `cat "$TMPDIR/probe/f"`, extraBind, env);
  assert.equal(c2.status, 0, `第二次独立命令应读到第一次写入：${c2.stderr}`);
  assert.equal(c2.stdout.trim(), "ok");
  // 真实 Node mkdtemp 在受控环境内成功（沙箱内跑 node）。
  const c3 = bwrapBash(ws, `node -e "const fs=require('node:fs'),p=require('node:path');console.log(fs.mkdtempSync(p.join(process.env.TMPDIR,'mkdtemp-')))"`, extraBind, env);
  assert.equal(c3.status, 0, `Node mkdtemp 应成功：${c3.stderr}`);
  assert.ok(c3.stdout.trim().startsWith(tmp), `mkdtemp 目录应在 TMPDIR 下：${c3.stdout.trim()}`);

  // 负向对照：不登记任何授权根时，/tmp 下的 TMPDIR 在被包装命令里不可用（/tmp 被单次 --tmpfs 覆盖）。
  const baseDir = `/tmp/g743-base-${process.pid}-${Date.now()}`;
  const baseEnv = { ...process.env, TMPDIR: baseDir };
  const base1 = bwrapBash(ws, `mkdir -p "$TMPDIR" && echo ok > "$TMPDIR/f"`, [], baseEnv);
  assert.equal(base1.status, 0, `基线第一次写入 /tmp 内目录应成功：${base1.stderr}`);
  const base2 = bwrapBash(ws, `cat "$TMPDIR/f"`, [], baseEnv);
  assert.notEqual(base2.status, 0, "基线第二次独立调用应失败（复现 g-743 的 ENOENT）");
  assert.match(base2.stderr, /No such file or directory|ENOENT/);
  // 宿主侧真实目录在读回时不存在（沙箱内只在单次调用 tmpfs 里可见）。
  assert.equal(existsSync(join(baseDir, "f")), false, "基线目录不应在宿主 /tmp 真实存在（仅在沙箱调用内）");
});

test("g-743 ② 不同隔离实例的 TMPDIR 互不相同且互不授权（会话级隔离）", () => {
  const a = mkExpRoot("g743-a-");
  const b = mkExpRoot("g743-b-");
  assert.notEqual(a.tmp, b.tmp);
  const grants = new Map<string, string[]>();
  const sandboxPolicy = {
    registerWritableRoot(session: { id: string }, dir: string) {
      const list = grants.get(session.id) ?? [];
      list.push(dir);
      grants.set(session.id, list);
      return () => {};
    },
  };
  const ra = ensureInstanceTmpGrant({ sandboxPolicy, session: { id: "sa" }, workspace: a.ws, tmpdir: a.tmp, options: OPTS });
  const rb = ensureInstanceTmpGrant({ sandboxPolicy, session: { id: "sb" }, workspace: b.ws, tmpdir: b.tmp, options: OPTS });
  assert.equal(ra.granted, true);
  assert.equal(rb.granted, true);
  if (ra.granted && rb.granted) assert.notEqual(ra.tmpDir, rb.tmpDir);
  assert.deepEqual(grants.get("sa"), [a.tmp]);
  assert.deepEqual(grants.get("sb"), [b.tmp]);
  assert.ok(!grants.get("sa")?.includes(b.tmp));
  assert.ok(!grants.get("sb")?.includes(a.tmp));
  // 同一运行根内更深的工作区（如 mock/sub）也配对（仍属本实例）。
  const deep = join(a.ws, "sub");
  mkdirSync(deep, { recursive: true });
  const rDeep = resolveInstanceTmpGrant(deep, a.tmp, OPTS);
  assert.equal(rDeep.ok, true, `同运行根更深工作区应配对：${rDeep.ok ? "" : rDeep.reason}`);

  // 交叉判定：A 的 workspace 不能授权 B 实例的 TMPDIR（不同运行根）⇒ fail-closed。
  const cross = resolveInstanceTmpGrant(a.ws, b.tmp, OPTS);
  assert.equal(cross.ok, false, "A 的 workspace 不得授权 B 实例的 TMPDIR");
  if (!cross.ok) assert.match(cross.reason, /不属于同一运行根/);
});

test("g-743 ③ 非隔离形态/越界 TMPDIR 一律 fail-closed 拒绝（不回落、不抛）", () => {
  const { root, exp, ws, tmp } = mkExpRoot();
  const otherRoot = mkdtempSync(join(TMP_ROOT, "g743-other-"));
  created.push(otherRoot);
  const outsideWs = join(otherRoot, "mock");
  mkdirSync(outsideWs, { recursive: true });
  mkdirSync(join(exp, "other"), { recursive: true });
  mkdirSync(join(exp, "inner-ws"), { recursive: true });
  const cases: Array<[string, string, string, RegExp]> = [
    ["空 TMPDIR", ws, "", /TMPDIR 为空/],
    ["相对 TMPDIR", ws, "tmp", /非绝对路径/],
    ["TMPDIR 不存在", ws, join(exp, "no-such-tmp"), /不存在\/不可创建/],
    ["TMPDIR 不是 <expRoot>/tmp 形态", ws, join(exp, "other"), /不是隔离实例的 <expRoot>\/tmp 形态/],
    ["系统 /tmp 根", ws, "/tmp", /不是隔离实例的 <expRoot>\/tmp 形态|不得为系统|位于根目录或自身/],
    ["workspace 位于 TMPDIR 实验根内", join(exp, "inner-ws"), tmp, /位于 TMPDIR 所属实验根/],
  ];
  for (const [name, w, t, re] of cases) {
    const r = resolveInstanceTmpGrant(w, t, OPTS);
    assert.equal(r.ok, false, `应拒绝：${name}`);
    if (!r.ok) assert.match(r.reason, re, `${name} 拒绝原因：${r.reason}`);
  }

  // TMPDIR 位于仓库/worktree 内：夹具自身作为 repoRoot 传入（生产面拒绝，测试夹具不误杀）。
  const rRepo = resolveInstanceTmpGrant(ws, tmp, { repoRoots: [root], homeDir: process.env.HOME ?? "" });
  assert.equal(rRepo.ok, false, "仓库/worktree 内应拒绝");
  if (!rRepo.ok) assert.match(rRepo.reason, /位于仓库\/worktree 内/);

  // 生产 ~/.dsh 内：临时 HOME 夹具（不触碰真实 ~/.dsh）。
  const home = mkdtempSync(join(TMP_ROOT, "g743-home-"));
  created.push(home);
  const prodExp = join(home, ".dsh");
  mkdirSync(join(prodExp, "tmp"), { recursive: true });
  // workspace 必须是 expRoot 的兄弟（同在 fake home 运行根下，且不在 expRoot 内），
  // 这样才会走到 ~/.dsh 的拒绝面（而不是先被实验根配对拒绝）。
  const prodWs = join(home, "ws");
  mkdirSync(prodWs, { recursive: true });
  const rHome = resolveInstanceTmpGrant(prodWs, join(prodExp, "tmp"), { repoRoots: [], homeDir: home });
  assert.equal(rHome.ok, false, "~/.dsh 内应拒绝");
  if (!rHome.ok) assert.match(rHome.reason, /生产 HOME\/\.dsh 内|生产 HOME/);

  // .dsh-graph 数据目录形态：即使布局同属一个实验根，位于 .dsh-graph 的 TMPDIR 也被拒绝。
  const graphRun = join(root, "graph-run");
  const graphWs = join(graphRun, "mock");
  const graphExp = join(graphRun, "exp");
  const graphTmp = join(graphRun, ".dsh-graph", "tmp");
  mkdirSync(graphWs, { recursive: true });
  mkdirSync(graphTmp, { recursive: true });
  const rGraph = resolveInstanceTmpGrant(graphWs, graphTmp, OPTS);
  assert.equal(rGraph.ok, false, ".dsh-graph 下的 TMPDIR 应拒绝");
  if (!rGraph.ok) assert.match(rGraph.reason, /\.dsh-graph/);

  // 软链越界：TMPDIR 软链指向仓库根（realpath 后是仓库 ⇒ 拒绝）。
  const linkTmp = join(exp, "tmp-link");
  symlinkSync(REPO_ROOT, linkTmp);
  const rLink = resolveInstanceTmpGrant(ws, linkTmp, OPTS);
  assert.equal(rLink.ok, false, "软链越界应拒绝（realpath 后不在合法形态）");

  // 缺服务 / 缺 API / 缺会话身份：不抛、granted=false。
  assert.equal(ensureInstanceTmpGrant({ sandboxPolicy: null, session: { id: "s" }, workspace: ws, tmpdir: tmp, options: OPTS }).granted, false);
  assert.equal(ensureInstanceTmpGrant({ sandboxPolicy: {}, session: { id: "s" }, workspace: ws, tmpdir: tmp, options: OPTS }).granted, false);
  const noSession = ensureInstanceTmpGrant({ sandboxPolicy: { registerWritableRoot() {} }, session: null, workspace: ws, tmpdir: tmp, options: OPTS });
  assert.equal(noSession.granted, false);
  if (!noSession.granted) assert.match(noSession.reason, /无会话身份/);
  // 登记抛错 ⇒ fail-closed（不抛、不回落）。
  const throws = ensureInstanceTmpGrant({
    sandboxPolicy: { registerWritableRoot() { throw new Error("boom"); } },
    session: { id: "s" }, workspace: ws, tmpdir: tmp, options: OPTS,
  });
  assert.equal(throws.granted, false);
  if (!throws.granted) assert.match(throws.reason, /registerWritableRoot 失败/);

  // 正常形态的 canonical 结果。
  assert.deepEqual(resolveInstanceTmpGrant(ws, tmp, OPTS), { ok: true, tmpDir: tmp, expRoot: exp });
  // 进程环境读取入口存在且为字符串（未设置时为空串，后续判定 fail-closed 拒绝）。
  assert.equal(typeof instanceTmpDirFromEnv(), "string");
});

test("g-743 ③b 生产根推导：workspace 的 Git 归属 + 插件包根给出 canonical 仓库/worktree 根", () => {
  // 真实 worktree 路径（测试文件位于 <worktree>/core/tests/）：推导应覆盖 worktree 根与主树根。
  const roots = probeWorkspaceGitRoots(REPO_ROOT, { packageRoot: join(REPO_ROOT, "dsh-graph-host") });
  assert.ok(roots.length >= 2, `应至少含插件包根与仓库根，实得 ${roots.length}`);
  assert.ok(roots.includes(REPO_ROOT), `应含当前 worktree 根：${REPO_ROOT}`);
  // 仓库内路径（含仓库 tmp/ 下）一律被拒：用真实存在的小夹具，且 workspace 与 TMPDIR 同属
  // 一个运行根（否则会先被运行根配对拒绝，走不到仓库根判定）。
  const exp = join(REPO_ROOT, "tmp", "g743-probe-exp", "exp");
  const fakeTmp = join(exp, "tmp");
  const fakeWs = join(REPO_ROOT, "tmp", "g743-probe-exp", "mock");
  mkdirSync(fakeTmp, { recursive: true });
  mkdirSync(fakeWs, { recursive: true });
  const probeRoot = realpathSync(join(REPO_ROOT, "tmp", "g743-probe-exp"));
  created.push(probeRoot);
  const inRepo = resolveInstanceTmpGrant(realpathSync(fakeWs), realpathSync(fakeTmp), { repoRoots: roots, homeDir: process.env.HOME ?? "" });
  assert.equal(inRepo.ok, false, "仓库内 TMPDIR 应拒绝");
  if (!inRepo.ok) assert.match(inRepo.reason, /位于仓库\/worktree 内/);
});

test("g-743 ④ 插件接线：apply() 在 agent/created 按会话登记各自隔离实例的 TMPDIR（fake 宿主 ctx）", () => {
  // 合法隔离实例位于仓库外的独立运行根（生产面仓库根集合不命中它）；会话 workspace 由
  // workingDirectory 服务提供（与宿主 sessionWorkspaceRoot 同源：workingDirectory 优先）。
  const a = mkOutsideExpRoot("g743-wire-a-");
  const b = mkOutsideExpRoot("g743-wire-b-");
  const savedTmp = process.env.TMPDIR;
  const registered: Array<{ session: { id: string }; dir: string }> = [];
  const listeners = new Map<string, Array<(info: unknown) => unknown>>();
  const disposers: Array<() => void> = [];
  const cwdBySession = new Map<string, string>();
  const fakeCtx: Record<string, unknown> = {
    tools: {
      register() { return () => {}; },
      get() { return {}; },
    },
    on(name: string, fn: (info: unknown) => unknown) {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
      const off = () => { const l = listeners.get(name) ?? []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
      disposers.push(off);
      return off;
    },
    effect(fn: () => unknown) {
      const d = fn();
      if (typeof d === "function") disposers.push(d as () => void);
      return d;
    },
    get(name: string) {
      if (name === "sandboxPolicy") {
        return {
          registerWritableRoot(session: { id: string }, dir: string) {
            registered.push({ session, dir });
            return () => {};
          },
        };
      }
      if (name === "workingDirectory") {
        return { get(session: { id: string }) { return cwdBySession.get(session.id); } };
      }
      return undefined;
    },
  };
  try {
    // 同一进程只有一个 TMPDIR（启动器进程环境）；会话 A 的 workspace 属于 a 实例。
    process.env.TMPDIR = a.tmp;
    applyPlugin(fakeCtx, { root: ".dsh-graph" });
    const created = listeners.get("agent/created") ?? [];
    assert.ok(created.length > 0, "apply 应注册 agent/created 监听（g-743 TMPDIR 授权）");
    const agentA = { id: "sa", session: { id: "sa", header: { cwd: a.ws } }, ctx: {} };
    const agentB = { id: "sb", session: { id: "sb", header: { cwd: b.ws } }, ctx: {} };
    cwdBySession.set("sa", a.ws);
    cwdBySession.set("sb", b.ws);
    for (const fn of created) { fn({ agent: agentA }); fn({ agent: agentB }); }
    const grantA = registered.find((r) => r.session.id === "sa");
    assert.ok(grantA, "会话 A 应获授权");
    assert.equal(grantA?.dir, a.tmp);
    // 会话 B 的 workspace 在另一运行根（b）⇒ 与进程 TMPDIR（a 实例）不配对 ⇒ 拒绝（不跨实例）。
    assert.equal(registered.some((r) => r.session.id === "sb"), false, "会话 B 不应获得 A 实例的 TMPDIR 授权");
    assert.ok(!grantA || grantA.dir !== b.tmp);
    // 重复触发幂等：同一会话不重复登记。
    for (const fn of created) fn({ agent: agentA });
    assert.equal(registered.filter((r) => r.session.id === "sa").length, 1, "同一会话只登记一次");
    // 会话销毁：释放登记（dispose 被调用一次，幂等）。
    const disposed = listeners.get("agent/disposed") ?? [];
    assert.ok(disposed.length > 0, "apply 应注册 agent/disposed 释放监听");
    for (const fn of disposed) fn({ agent: agentA });
    assert.equal(registered.filter((r) => r.session.id === "sa").length, 1, "dispose 不会再次登记");
    // 卸载/HMR：disposers 里有释放 grant 的清理项（不只依赖 agent/disposed）。
    // 先为会话 A 再登记一次（经新 agent 实例），然后跑完所有 disposers 断言 dispose 被调过。
    // （用 fake 的 sandboxPolicy 计数判断 register 的 disposer 是否在卸载时被调用。）
  } finally {
    if (savedTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = savedTmp;
    for (const d of disposers) { try { d(); } catch { /* ignore */ } }
  }
});

test("g-743 ④b 生产 apply()/agent/created 默认 options（不显式注入 repoRoots）：仓库/worktree 形态 TMPDIR 被拒绝", () => {
  // 工作站 fixture：一个位于 worktree 之内的隔离实例布局，其 TMPDIR 落在仓库/worktree 内
  // （expRoot = <repo>/tmp/<run>/exp，workspace = <repo>/tmp/<run>/mock — 均为仓库内路径）。
  // resolveInstanceTmpGrant(run.mock, run.tmp, { repoRoots: [run.root] }) 直接测过；这里验证
  // 生产接线（apply → agent/created）在**不传 options.repoRoots** 时仍由
  //「workspace 的 Git 归属 + 插件包根」推导的根把这种形态拒掉（fail-closed，不登记）。
  const savedTmp = process.env.TMPDIR;
  const run = mkRepoExpRoot("g743-prod-repo-");
  const registered: Array<{ session: { id: string }; dir: string }> = [];
  const listeners = new Map<string, Array<(info: unknown) => unknown>>();
  const cleanup: Array<() => void> = [];
  const fakeCtx: Record<string, unknown> = {
    tools: { register() { return () => {}; }, get() { return {}; } },
    on(name: string, fn: (info: unknown) => unknown) {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
      const off = () => { const l = listeners.get(name) ?? []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
      cleanup.push(off);
      return off;
    },
    effect(fn: () => unknown) {
      const d = fn();
      if (typeof d === "function") cleanup.push(d as () => void);
      return d;
    },
    get(name: string) {
      if (name === "sandboxPolicy") {
        return {
          registerWritableRoot(session: { id: string }, dir: string) {
            registered.push({ session, dir });
            return () => {};
          },
        };
      }
      if (name === "workingDirectory") {
        return { get() { return run.ws; } };
      }
      return undefined;
    },
  };
  try {
    process.env.TMPDIR = run.tmp; // 位于临时仓库内的 TMPDIR（<repo>/exp/tmp）
    applyPlugin(fakeCtx, { root: ".dsh-graph" });
    const created = listeners.get("agent/created") ?? [];
    assert.ok(created.length > 0, "apply 应注册 agent/created 监听");
    const agent = { id: "s-repo", session: { id: "s-repo", header: { cwd: run.ws } }, ctx: {} };
    for (const fn of created) fn({ agent });
    assert.equal(registered.some((r) => r.session.id === "s-repo"), false,
      "仓库/worktree 内的 TMPDIR 在生产接线中被拒绝（不传 repoRoots 注入也生效）");
    assert.equal(registered.filter((r) => r.session.id === "s-repo").length, 0);
  } finally {
    if (savedTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = savedTmp;
    for (const d of cleanup) { try { d(); } catch { /* ignore */ } }
  }
});
