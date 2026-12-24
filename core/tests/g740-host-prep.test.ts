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
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve, sep } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const TMP_ROOT = join(REPO_ROOT, "tmp");
const SCRIPT = join(REPO_ROOT, "scripts", "host-profile.mjs");
const SKIP = process.platform === "win32" ? "g-740 预置覆盖 linux/WSL2（chmod 只读位语义）；原生 Windows 未验证" : false;
const created: string[] = [];

function fakeShared(spec: Record<string, string | undefined>, profile = "0.2.2-rc.5") {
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

function cleanSpec(version = "0.2.2-rc.5"): Record<string, string> {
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
  // 清理本套件生成的私有运行态（仅本次 profile）
  try { rmSync(join(TMP_ROOT, "env", "0.2.2-rc.5"), { recursive: true, force: true }); } catch { /* ignore */ }
});

test("g-740 ①：共享栈缺失 → 非零退出 + 查找路径 + install-shared <version>，不回落全局宿主", { skip: SKIP }, () => {
  const absent = join(TMP_ROOT, "g740-absent-shared-root");
  const r = runPrep(["--profile", "0.2.2-rc.5", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: absent });
  assert.notEqual(r.status, 0, "共享栈缺失必须非零退出");
  assert.match(r.stderr, /查找路径 .*0\.2\.2-rc\.5.*node_modules\/@deepseek-ai/, "必须输出实际查找路径");
  assert.match(r.stderr, /node scripts\/host-profile\.mjs install-shared 0\.2\.2-rc\.5/, "必须给出含版本的预置命令");
});

test("g-740 ②③④：共享栈只读就绪 → 一次导出私有运行态、幂等、写入失败、退出码透传与日志清理/保留", { skip: SKIP }, () => {
  const root = fakeShared(cleanSpec());
  const sharedProfile = join(root, "0.2.2-rc.5");

  const writable = runPrep(["--profile", "0.2.2-rc.5", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.notEqual(writable.status, 0, "共享栈仍有写位必须拒绝");
  assert.match(writable.stderr, /SHARED-STACK-FAIL/);
  assert.match(writable.stderr, /install-shared 0\.2\.2-rc\.5/);
  // 写位由预置流程固化：模拟 install-shared 完成 chmod a-w
  makeReadOnly(sharedProfile);
  const script = `const o={stack:process.env.DSH_GRAPH_HOST_STACK_DIR,home:process.env.DSH_HOME,tmp:process.env.TMPDIR,xdg:process.env.XDG_RUNTIME_DIR,npm:process.env.npm_config_cache,pnpm:process.env.pnpm_config_store_dir};console.log(JSON.stringify(o))`;
  const ok1 = runPrep(["--profile", "0.2.2-rc.5", "--", "node", "-e", script], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.equal(ok1.status, 0, ok1.stderr);
  const first = JSON.parse(String(ok1.stdout).split("\n").find((l) => l.startsWith("{"))!);
  for (const key of ["home", "tmp", "xdg", "npm", "pnpm"]) {
    assert.ok(String(first[key]).startsWith(join(REPO_ROOT, "tmp", "env", "0.2.2-rc.5") + sep), `${key} 必须在私有运行态：${first[key]}`);
    assert.ok(existsSync(first[key]), `${key} 目录应已创建`);
  }
  assert.equal(first.stack, join(root, "0.2.2-rc.5", "node_modules", "@deepseek-ai"));
  assert.match(ok1.stderr, /\[host-prep\] profile=0\.2\.2-rc\.5 exit=0 ms=\d+/, "成功摘要：退出码/耗时");
  assert.doesNotMatch(ok1.stderr, /log=\/.*\/run\.log/, "成功不保留日志夹具 (log=(cleaned))");
  // 只断言“本次运行”的日志目录已清理（g-740 嵌套 prep 场景下同一 runs 目录里可能有外层运行的目录，不能要求目录为空）。
  const runMatch = /run=(\S+)/.exec(ok1.stderr);
  assert.ok(runMatch, "START 行应给出本次 run 目录");
  assert.equal(existsSync(runMatch[1]), false, "成功时本次临时日志目录已清理");

  // 幂等：重复运行结果一致、跳过安装（无 npm 调用）
  const ok2 = runPrep(["--profile", "0.2.2-rc.5", "--", "node", "-e", script], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.equal(ok2.status, 0, ok2.stderr);
  assert.deepEqual(JSON.parse(String(ok2.stdout).split("\n").find((l) => l.startsWith("{"))!), first, "重复运行幂等");

  // 共享栈只读：执行者写入失败
  assert.throws(() => writeFileSync(join(sharedProfile, "node_modules", "@deepseek-ai", "dsh-tools", "x"), "x"), /EACCES|EPERM/);

  // 真实退出码透传；失败保留完整日志
  const fail = runPrep(["--profile", "0.2.2-rc.5", "--", "node", "-e", "console.error('boom-reason'); process.exit(7)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.equal(fail.status, 7, "真实退出码必须透传");
  const m = /log=(\S+)/.exec(fail.stderr);
  assert.ok(m && existsSync(m[1]), "失败必须保留日志路径");
  assert.match(readFileSync(m[1], "utf8"), /boom-reason/);
  assert.match(fail.stderr, /\[host-prep\] profile=0\.2\.2-rc\.5 exit=7 ms=\d+/);
  // 版本不匹配（别的版本冒充）→ 拒绝
  const wrongRoot = fakeShared(cleanSpec("0.2.3-alpha.2"));
  const wrong = runPrep(["--profile", "0.2.2-rc.5", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: wrongRoot });
  assert.notEqual(wrong.status, 0, "版本不匹配必须拒绝");
  assert.match(wrong.stderr, /栈与 profile 不一致|SHARED-STACK-FAIL/);
  assert.match(wrong.stderr, /install-shared 0\.2\.2-rc\.5/);
});

test("g-740 ⑤：私有运行态软链越界（realpath）拒绝；共享栈文件缺失给可行动路径", { skip: SKIP }, () => {
  const root = fakeShared(cleanSpec());
  makeReadOnly(join(root, "0.2.2-rc.5"));
  const envRoot = join(TMP_ROOT, "env");
  const home = join(envRoot, "0.2.2-rc.5", "dsh-home");
  try { rmSync(join(envRoot, "0.2.2-rc.5"), { recursive: true, force: true }); } catch { /* ignore */ }
  mkdirSync(envRoot, { recursive: true });
  mkdirSync(join(envRoot, "0.2.2-rc.5"), { recursive: true });
  // 把 dsh-home 指到 tmp 外（仓库根 docs/）→ realpath 复核拒绝
  try { symlinkSync(join(REPO_ROOT, "docs"), home); } catch { /* exists */ }
  const escape = runPrep(["--profile", "0.2.2-rc.5", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: root });
  assert.notEqual(escape.status, 0, "软链越界必须拒绝");
  assert.match(escape.stderr, /PRIVATE-ENV-FAIL|realpath/);
  try { rmSync(join(envRoot, "0.2.2-rc.5"), { recursive: true, force: true }); } catch { /* ignore */ }

  // 共享栈缺文件（dsh-subagent 缺失）→ 拒绝 + install-shared
  const broken = cleanSpec();
  delete broken["dsh-subagent"];
  const brokenRoot = fakeShared(broken);
  makeReadOnly(join(brokenRoot, "0.2.2-rc.5"));
  const r = runPrep(["--profile", "0.2.2-rc.5", "--", "node", "-e", "process.exit(0)"], { DSH_GRAPH_SHARED_HOST_STACK_DIR: brokenRoot });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /dsh-subagent|SHARED-STACK-FAIL/);
  assert.match(r.stderr, /install-shared 0\.2\.2-rc\.5/);
});
