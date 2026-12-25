/**
 * g-740：隔离 worktree 构建/测试环境预置（方案 B）——共享只读宿主栈 + 每 worktree 私有运行态。
 *
 * 用例面（不联网、不安装、不改真实共享栈；所有夹具在 tmp/ 下用后删除）：
 *  ① 共享栈缺失：prep 非零退出、输出缺项/实际查找路径/可直接执行的 install-shared <version>，不回落全局宿主；
 *  ② 共享栈就绪且只读：prep 一次导出 DSH_HOME/TMPDIR/XDG_RUNTIME_DIR/npm/pnpm 缓存到本 worktree tmp/env/，
 *     重复运行幂等；共享栈对执行者写入失败（只读位）；
 *  ③ 共享栈版本不匹配/仍有写位：拒绝（SHARED-STACK-FAIL）并给预置命令；
 *  ④ 真实退出码透传；失败保留完整日志、成功清理本次日志夹具；
 *  ⑤ 私有运行态软链越界（realpath 复核）拒绝。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join, resolve, sep } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const TMP_ROOT = join(REPO_ROOT, "tmp");
const SCRIPT = join(REPO_ROOT, "scripts", "host-profile.mjs");
const SKIP = process.platform === "win32" ? "g-740 预置覆盖 linux/WSL2（chmod 只读位语义）；原生 Windows 未验证" : false;
const created: string[] = [];

function fakeShared(spec: Record<string, string | undefined>, profile = "0.3.0-rc.4") {
  mkdirSync(TMP_ROOT, { recursive: true });
  const root = mkdtempSync(join(TMP_ROOT, "g740-prep-shared-"));
  created.push(root);
  const scope = join(root, profile, "node_modules", "@deepseek-ai");
  mkdirSync(scope, { recursive: true });
  for (const [name, version] of Object.entries(spec)) {
    if (version === undefined) continue;
    const dir = join(scope, name);
    mkdirSync(join(dir, "lib"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@deepseek-ai/${name}`, version }));
    if (name !== "dsh") writeFileSync(join(dir, "lib", "index.js"), "export {};\n");
  }
  return root;
}

/** 递归去写位（模拟 install-shared 的 chmod a-w；仅作用于本套件创建的假共享栈）。 */
function makeReadOnly(dir: string) {
  let st;
  try { st = lstatSync(dir); } catch { return; }
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    for (const name of readdirSync(dir)) makeReadOnly(join(dir, name));
    chmodSync(dir, st.mode & ~0o222);
  } else if (st.isFile()) chmodSync(dir, st.mode & ~0o222);
}

function cleanSpec(version = "0.3.0-rc.4"): Record<string, string> {
  const spec: Record<string, string> = {};
  for (const n of ["dsh", "cordis", "dsh-host-webserver", "dsh-client-connection", "dsh-agent", "dsh-agent-loop", "dsh-llm", "dsh-session", "dsh-session-projection", "dsh-session-persistence-jsonl", "dsh-system-prompt", "dsh-tools", "dsh-fs-local", "dsh-working-directory", "dsh-subagent", "dsh-tool-executor-native"]) {
    spec[n] = n === "cordis" ? "4.1.0" : version;
  }
  return spec;
}

function runPrep(args: string[], env: Record<string, string | undefined> = {}) {
  const merged = { ...process.env, ...env };
  delete merged.DSH_GRAPH_HOST_STACK_DIR;
  for (const k of ["G505_HOST_STACK_DIR", "G507_HOST_STACK_DIR"]) delete merged[k];
  return spawnSync(process.execPath, [SCRIPT, "prep", ...args], { cwd: REPO_ROOT, encoding: "utf8", env: merged as NodeJS.ProcessEnv });
}

/**
 * g-757：`tmp/env/<profile>` 是否正是**当前进程**（外层 prep / run-tests）正在使用的私有运行态。
 * 该目录下 `tmp/` 是进程 TMPDIR，run-tests 的干净事件通道也落在那里；删除它会连带删掉外层证据通道 ⇒ 外层自证判红。
 * 嵌套运行（本套件经 prep 入口执行）时不得删除它；直接 `node --test` 运行时它不是运行态，可以照旧清理。
 */
function isActiveProfileRuntime(profile: string): boolean {
  const dir = join(TMP_ROOT, "env", profile);
  const t = process.env.TMPDIR ?? "";
  return resolve(t) === join(dir, "tmp") || resolve(t).startsWith(join(dir, "tmp") + sep);
}

/** 恢复写位后删除（假共享栈是只读的，直接 rm 会失败）。 */
function removeTree(dir: string) {
  let st;
  try { st = lstatSync(dir); } catch { return; }
  if (st.isSymbolicLink() || !st.isDirectory()) { try { rmSync(dir, { force: true }); } catch { /* ignore */ } return; }
  for (const name of readdirSync(dir)) removeTree(join(dir, name));
  try { chmodSync(dir, 0o700); } catch { /* ignore */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

test.after(() => {
  for (const dir of created.splice(0)) {
    const real = resolve(dir);
    if (!real.startsWith(TMP_ROOT + sep)) continue;
    removeTree(real);
  }
  // 清理本套件生成的私有运行态（仅本次 profile）。
  // g-757：当本套件自己也是经 `prep` 入口运行的（TMPDIR = tmp/env/<profile>/tmp），删除
  // `tmp/env/<profile>` 会连带删掉外层 run-tests 的干净事件通道目录（也在该 TMPDIR 下）⇒ 外层自证判红。
  // 这种嵌套场景下该目录属于外层 prep 的运行态，不由本套件清理；非嵌套时照旧清理。
  if (!isActiveProfileRuntime("0.3.0-rc.4")) {
    try { rmSync(join(TMP_ROOT, "env", "0.3.0-rc.4"), { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test("g-740 ①：共享栈缺失 → 非零退出 + 查找路径 + install-shared <version>，不回落全局宿主", { skip: SKIP }, () => {
  const absent = join(TMP_ROOT, "g740-absent-shared-root");
  const r = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: absent });
  assert.notEqual(r.status, 0, "共享栈缺失必须非零退出");
  assert.match(r.stderr, /查找路径 .*0\.3\.0-rc\.4.*node_modules\/@deepseek-ai/, "必须输出实际查找路径");
  assert.match(r.stderr, /node scripts\/host-profile\.mjs install-shared 0\.3\.0-rc\.4/, "必须给出含版本的预置命令");
});

test("g-740 ②③④：共享栈只读就绪 → 一次导出私有运行态、幂等、写入失败、退出码透传与日志清理/保留", { skip: SKIP }, () => {
  const root = fakeShared(cleanSpec());
  const sharedProfile = join(root, "0.3.0-rc.4");

  const writable = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.notEqual(writable.status, 0, "共享栈仍有写位必须拒绝");
  assert.match(writable.stderr, /SHARED-STACK-FAIL/);
  assert.match(writable.stderr, /install-shared 0\.3\.0-rc\.4/);
  // 写位由预置流程固化：模拟 install-shared 完成 chmod a-w
  makeReadOnly(sharedProfile);
  const script = `const o={stack:process.env.DSH_GRAPH_HOST_STACK_DIR,home:process.env.DSH_HOME,tmp:process.env.TMPDIR,xdg:process.env.XDG_RUNTIME_DIR,npm:process.env.npm_config_cache,pnpm:process.env.pnpm_config_store_dir};console.log(JSON.stringify(o))`;
  const ok1 = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", script], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.equal(ok1.status, 0, ok1.stderr);
  const first = JSON.parse(String(ok1.stdout).split("\n").find((l) => l.startsWith("{"))!);
  for (const key of ["home", "tmp", "xdg", "npm", "pnpm"]) {
    assert.ok(String(first[key]).startsWith(join(REPO_ROOT, "tmp", "env", "0.3.0-rc.4") + sep), `${key} 必须在私有运行态：${first[key]}`);
    assert.ok(existsSync(first[key]), `${key} 目录应已创建`);
  }
  assert.equal(first.stack, join(root, "0.3.0-rc.4", "node_modules", "@deepseek-ai"));
  assert.match(ok1.stderr, /\[host-prep\] profile=0\.3\.0-rc\.4 exit=0 ms=\d+/, "成功摘要：退出码/耗时");
  assert.doesNotMatch(ok1.stderr, /log=\/.*\/run\.log/, "成功不保留日志夹具 (log=(cleaned))");
  // 只断言“本次运行”的日志目录已清理（g-740 嵌套 prep 场景下同一 runs 目录里可能有外层运行的目录，不能要求目录为空）。
  const runMatch = /run=(\S+)/.exec(ok1.stderr);
  assert.ok(runMatch, "START 行应给出本次 run 目录");
  assert.equal(existsSync(runMatch[1]), false, "成功时本次临时日志目录已清理");

  // 幂等：重复运行结果一致、跳过安装（无 npm 调用）
  const ok2 = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", script], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.equal(ok2.status, 0, ok2.stderr);
  assert.deepEqual(JSON.parse(String(ok2.stdout).split("\n").find((l) => l.startsWith("{"))!), first, "重复运行幂等");

  // 共享栈只读：执行者写入失败
  assert.throws(() => writeFileSync(join(sharedProfile, "node_modules", "@deepseek-ai", "dsh-tools", "x"), "x"), /EACCES|EPERM/);

  // 真实退出码透传；失败保留完整日志
  const fail = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", "console.error('boom-reason'); process.exit(7)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.equal(fail.status, 7, "真实退出码必须透传");
  const m = /log=(\S+)/.exec(fail.stderr);
  assert.ok(m && existsSync(m[1]), "失败必须保留日志路径");
  assert.match(readFileSync(m[1], "utf8"), /boom-reason/);
  assert.match(fail.stderr, /\[host-prep\] profile=0\.3\.0-rc\.4 exit=7 ms=\d+/);
  // 版本不匹配（别的版本冒充）→ 拒绝
  const wrongRoot = fakeShared(cleanSpec("0.2.3-alpha.2"));
  const wrong = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: wrongRoot });
  assert.notEqual(wrong.status, 0, "版本不匹配必须拒绝");
  assert.match(wrong.stderr, /栈与 profile 不一致|SHARED-STACK-FAIL/);
  assert.match(wrong.stderr, /install-shared 0\.3\.0-rc\.4/);
});

test("g-740 ⑤：私有运行态软链越界（realpath）拒绝；共享栈文件缺失给可行动路径", { skip: SKIP }, () => {
  const root = fakeShared(cleanSpec());
  makeReadOnly(join(root, "0.3.0-rc.4"));
  const envRoot = join(TMP_ROOT, "env");
  const home = join(envRoot, "0.3.0-rc.4", "dsh-home");
  // g-757：嵌套 prep 运行时不得删外层运行态目录（它承载外层 TMPDIR/事件通道）；先记下原 run 的
  // `tmp` 内容并原地构造软链越界场景，结束后再按原状恢复，仅非嵌套时照旧整目录清理。
  const activeRuntime = isActiveProfileRuntime("0.3.0-rc.4");
  let savedTmpDir: string | null = null;
  if (!activeRuntime) {
    try { rmSync(join(envRoot, "0.3.0-rc.4"), { recursive: true, force: true }); } catch { /* ignore */ }
  } else {
    // 运行态目录已存在：保留其下一切（含 tmp/ 事件通道），只挪开 dsh-home 让我们能造软链越界。
    savedTmpDir = join(envRoot, "0.3.0-rc.4", "dsh-home-saved-" + process.pid);
    try { rmSync(savedTmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { renameSync(home, savedTmpDir); } catch { /* dsh-home may not exist */ }
  }
  mkdirSync(envRoot, { recursive: true });
  mkdirSync(join(envRoot, "0.3.0-rc.4"), { recursive: true });
  // 把 dsh-home 指到 tmp 外（仓库根 docs/）→ realpath 复核拒绝
  try { symlinkSync(join(REPO_ROOT, "docs"), home); } catch { /* exists */ }
  const escape = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.notEqual(escape.status, 0, "软链越界必须拒绝");
  assert.match(escape.stderr, /PRIVATE-ENV-FAIL|realpath/);
  if (activeRuntime && savedTmpDir !== null) {
    // 还原：去掉我们建的软链/目录，把原 dsh-home 放回（保留 tmp/ 等运行态内容）。
    try { lstatSync(home).isSymbolicLink() && rmSync(home, { force: true }); } catch { /* ignore */ }
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
    try { if (existsSync(savedTmpDir)) renameSync(savedTmpDir, home); } catch { /* ignore */ }
  } else {
    try { rmSync(join(envRoot, "0.3.0-rc.4"), { recursive: true, force: true }); } catch { /* ignore */ }
  }

  // 共享栈缺文件（dsh-subagent 缺失）→ 拒绝 + install-shared
  const broken = cleanSpec();
  delete broken["dsh-subagent"];
  const brokenRoot = fakeShared(broken);
  makeReadOnly(join(brokenRoot, "0.3.0-rc.4"));
  const r = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: brokenRoot });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /dsh-subagent|SHARED-STACK-FAIL/);
  assert.match(r.stderr, /install-shared 0\.3\.0-rc\.4/);
});

test("g-757 prep 干净沙箱根：在宿主 os.tmpdir() 下独占分配并导出，命令结束（成功/失败）即删除；与私有运行态 TMPDIR/DSH_HOME 并列", { skip: SKIP }, () => {
  const root = fakeShared(cleanSpec());
  makeReadOnly(join(root, "0.3.0-rc.4"));
  // 子命令把 prep 导出的干净根、私有 TMPDIR/DSH_HOME 都打印出来，并验证干净根祖先链无 .dsh-graph/.git。
  const probe = `const fs=require('node:fs'),o=require('node:path'),s={repo:process.env.DSH_GRAPH_TEST_REPO_ROOT,root:process.env.DSH_GRAPH_HOST_PREP_ROOT,tmp:process.env.TMPDIR,home:process.env.DSH_HOME};
const real=p=>{try{return fs.realpathSync(p)}catch{return p}};
let cur=real(s.root),hit=null;for(;;){if(fs.existsSync(o.join(cur,'.dsh-graph'))||fs.existsSync(o.join(cur,'.git')))hit=o.join(cur,'.dsh-graph');const p=o.dirname(cur);if(p===cur)break;cur=p}
console.log(JSON.stringify({...s,exists:fs.existsSync(s.root),hit}))`;
  const r = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", probe], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(String(r.stdout).split("\n").find((l) => l.startsWith("{"))!);
  assert.ok(out.root && out.root.includes("dsh-graph-host-prep-"), `应导出 prep 干净根：${out.root}`);
  // 嵌套 prep（本套件自身就在一个 prep 会话里跑）时，新 root 在外层 prep 根（宿主 os.tmpdir() 下）内；
  // 单层 prep 时直接在宿主 os.tmpdir() 下。两种都在仓库外。
  const hostTmp = realpathSync(tmpdir());
  const outerPrep = process.env.DSH_GRAPH_HOST_PREP_ROOT;
  assert.ok(out.root.startsWith(hostTmp + "/") || (outerPrep && out.root.startsWith(realpathSync(outerPrep) + "/")),
    `干净根必须在宿主 os.tmpdir()（或其外层 prep 根）下：${out.root}`);
  assert.equal(out.exists, true, "命令运行期间干净根应存在");
  assert.equal(out.hit, null, `干净根祖先链不得含 .dsh-graph/.git：${out.hit}`);
  assert.equal(out.repo, realpathSync(REPO_ROOT), "DSH_GRAPH_TEST_REPO_ROOT 必须指向当前 worktree 根");
  // 私有运行态 TMPDIR/DSH_HOME 仍在 worktree 的 tmp/env/<profile> 下（g-740 边界不撤销）。
  assert.ok(out.tmp.startsWith(join(REPO_ROOT, "tmp", "env", "0.3.0-rc.4") + "/"), `TMPDIR 仍须为私有运行态：${out.tmp}`);
  assert.ok(out.home.startsWith(join(REPO_ROOT, "tmp", "env", "0.3.0-rc.4") + "/"), `DSH_HOME 仍须为私有运行态：${out.home}`);
  assert.notEqual(out.root, out.tmp, "干净根与私有运行态 TMPDIR 必须分离");
  assert.notEqual(out.root, out.home);
  assert.equal(existsSync(out.root), false, "prep 结束后应删除本次干净根（不堆垃圾）");

  // 失败路径同样清理干净根（日志仍保留诊断）。
  const failProbe = `console.log(process.env.DSH_GRAPH_HOST_PREP_ROOT)`;
  const fail = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", `${failProbe}; process.exit(5)`], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.equal(fail.status, 5);
  const failHostTmp = realpathSync(tmpdir());
  const failOuterPrep = process.env.DSH_GRAPH_HOST_PREP_ROOT ? realpathSync(process.env.DSH_GRAPH_HOST_PREP_ROOT) : null;
  const failRoot = String(fail.stdout).split("\n").find((l) =>
    l.startsWith(failHostTmp + "/") || (failOuterPrep !== null && l.startsWith(failOuterPrep + "/")));
  assert.ok(failRoot, "失败运行也应导出过干净根");
  assert.equal(existsSync(failRoot!), false, "失败路径也必须删除本次干净根");

  // 宿主临时目录不干净（TMPDIR 指进带 .git 的仓库内）→ 拒绝分配，不悄悄回落。
  // 嵌套 prep 会话里新根取自外层 prep 根（而非 TMPDIR），此时该断言不适用——如实跳过该子断言，
  // 并改为断言新根仍在外层 prep 根下且干净（不把 TMPDIR 的脏当成自己的根）。
  const dirtyTmp = join(REPO_ROOT, "core", "tests");
  const dirtyProbe = "console.log(JSON.stringify({root:process.env.DSH_GRAPH_HOST_PREP_ROOT}))";
  // 嵌套 prep 时，新 prep 会继承外层 prep 的隔离根；此处子命令只看新 prep 的 TMPDIR 是否被 built 成不安全，
  // 用子进程内联脚本判断 TMPDIR 是否落在 core/tests（仓库内）。
  const dirty = runPrep(["--profile", "0.3.0-rc.4", "--", "node", "-e", dirtyProbe], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root, TMPDIR: dirtyTmp });
  if (process.env.DSH_GRAPH_HOST_PREP_ROOT) {
    // 嵌套 prep：新根取自外层 prep 根（宿主 os.tmpdir() 下、干净），与传入的脏 TMPDIR 无关 ⇒ 不失败，
    // 且导出的根仍在外层 prep 根之下；脏 TMPDIR 不被当成自己的根。
    assert.equal(dirty.status, 0, dirty.stderr);
    const dirtyOut = JSON.parse(String(dirty.stdout).split("\n").find((l) => l.startsWith("{"))!);
    assert.ok(dirtyOut.root.startsWith(realpathSync(process.env.DSH_GRAPH_HOST_PREP_ROOT!) + "/"),
      "嵌套 prep 的干净根必须在外层 prep 根下");
    assert.notEqual(dirtyOut.root, dirtyTmp);
    assert.equal(existsSync(dirtyOut.root), false, "嵌套 prep 结束后其干净根也应删除");
  } else {
    assert.notEqual(dirty.status, 0, "宿主临时目录不安全时必须拒绝分配干净根");
    assert.match(dirty.stderr, /CLEAN-ROOT-FAIL/);
  }
});
