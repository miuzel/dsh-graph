/**
 * g-647：真实宿主 profile 矩阵的**结构守卫**（不启动任何宿主、不联网、不安装）。
 *
 * 守这四件事：
 *  ① profile 表**必须**恰好是声明区间内的已实测宿主（`0.3.0-rc.4` / `0.4.0-alpha.1` / `0.4.0-rc.1`），
 *     且每个都落在 `dsh-graph-host/package.json` 的 `engines.dsh` 内（防止「声明区间」与「矩阵」分叉）；
 *  ② 栈解析**只有两个来源**（显式环境变量 / 文档固定默认栈），且默认栈根必须在仓库 `tmp/` 内
 *     —— 旧的「本机全局自动发现」不得回归（那是隐性混合栈与不可复现证据的来源）；
 *  ③ 预检对「缺包 / 混栈 / 版本与 profile 不符 / 缺工具执行能力」这几类真实故障**都必须判红**，
 *     且报告里带 dsh/关键包版本、Node 版本、栈目录（负向对照：临时伪造一个栈目录逐一施加）；
 *  ④ 环境文档与分层文档登记了矩阵入口，且 `focused/hostProfiles` 只作观测模板（不是层级）。
 *
 * 负向对照都只写仓库 `tmp/` 下的临时目录（用后删除），不碰真实栈、不改被跟踪文件。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join, resolve, sep } from "node:path";
import {
  HOST_PROFILES,
  REFERENCE_HOST_PROFILE,
  HOST_FIXTURE_PACKAGES,
  HostProfileError,
  preflightHostProfile,
  describeHostProfile,
  hostProfilesRoot,
  isHostProfile,
  isInsideRepo,
  profileScopeDir,
  resolveHostProfile,
  selectHostProfile,
} from "./_host-profiles.ts";

const repoRoot = join(import.meta.dirname, "..", "..");
const tmpRoot = join(repoRoot, "tmp");

/**
 * 声明区间解析（`>=X <Y` 形态，含预发布比较）。
 *
 * 为什么不用 `semver` 包：本仓库不依赖它，真实栈里才有；而本守卫必须能在**未装宿主**时也跑。
 * 预发布序：同一主干下 `X-alpha.3 < X-rc.5`（alpha < beta < rc < 正式），`X-<任意预发布> < X`。
 */
function compareVersions(a: string, b: string): number {
  // `1.2.3+build` 的构建元数据不参与 semver 优先级比较（只影响同一先行版本的来源标注）。
  const stripBuild = (v: string) => v.split("+")[0] as string;
  const [coreA, preA] = stripBuild(a).split("-") as [string, string | undefined];
  const [coreB, preB] = stripBuild(b).split("-") as [string, string | undefined];
  const pa = coreA.split(".").map(Number);
  const pb = coreB.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return (pa[i] ?? 0) - (pb[i] ?? 0);
  if (preA === undefined && preB === undefined) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  // 逐标识符比较预发布段（semver 2.0.0 §11）：
  //   · **纯数字标识符按数值比较**，且**低于**任何含字母的标识符
  //     （`-0` < `-1` < `-alpha.1`；对照 `semver.compare` 实测：`0.3.1-0` < `0.3.1-1` < `0.3.1-alpha.1`）；
  //   · 数字之间、字母之间各自比较；数字段少者为小。
  // g-664 修：原实现用 `["alpha","beta","rc"].indexOf(label)` 给**标签**排序，
  // 对纯数字预发布（如 `0.3.1-0` / `0.3.1-1`）返回 -1，导致两串都被当作同名标签、
  // 再 `Number("0")-Number("1")` 之外的分支走到 NaN ⇒ `NaN < 0 === false`，
  // 上界 `0.3.1-0` 的**开区间端点判定被静默跳过**（边界永远"通过"）。本用例把它钉住。
  const ids = (pre: string): string[] => pre.split(".");
  const isNumeric = (id: string) => /^\d+$/.test(id);
  const idsA = ids(preA);
  const idsB = ids(preB);
  for (let i = 0; i < Math.max(idsA.length, idsB.length); i += 1) {
    const x = idsA[i];
    const y = idsB[i];
    if (x === undefined) return -1; // 前缀较短者为小
    if (y === undefined) return 1;
    if (isNumeric(x) && isNumeric(y)) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
      continue;
    }
    // 纯数字标识符**低于**含字母的标识符
    if (isNumeric(x) !== isNumeric(y)) return isNumeric(x) ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * 声明区间判定 —— **与宿主 dsh-app-boot 的 `semver.satisfies(v, range, { includePrerelease: true })`
 * 同口径**（逐字语义，不做任何特判）：
 *   · 下界 `0.3.0-0` 已包含 0.3.0 的预发布：`0.3.0-rc.4` / `0.3.0-rc.5` 直接满足声明（宿主
 *     `unmetRequirements` 放行，无需 `allow-version`）；0.2.x 线仍低于下界。
 *   · 上界按普通 semver 比较（`<U`）：`U` 写成 `0.5.0-0` 才是「0.5.0 整线（含预发布）全部拒绝」；
 *     写成 `0.5.0` 时 `0.5.0-alpha.1 < 0.5.0` 成立 ⇒ 会误放行未实测的 0.5.0 预发布线。
 *
 * g-747 返工：删掉上一版为「让 0.3.0-rc.4 判为满足」而加的 `preMatch` 特判 —— 它把
 * `0.3.0-rc.4` 伪造成满足区间、把 `0.5.0-alpha.1` 伪造成不满足，**与宿主真实语义相反**（假绿）。
 * 现在的断言就是纯 semver 比较，两条腿（本函数手写比较器 / `verify-g642-host.ts` 真实 semver）一致。
 */
function satisfiesDeclaredRange(version: string): boolean {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "dsh-graph-host", "package.json"), "utf8"));
  const range = manifest.engines?.dsh;
  assert.equal(typeof range, "string", "dsh-graph-host/package.json 必须有 engines.dsh");
  const lower = />=([^\s]+)/.exec(range)?.[1];
  const upper = /<([^\s]+)/.exec(range)?.[1];
  assert.ok(lower && upper, `engines.dsh 必须是 ">=L <U" 形态（实得 ${range}）`);
  return compareVersions(version, lower) >= 0 && compareVersions(version, upper) < 0;
}

const created: string[] = [];

/** 在仓库 tmp/ 下建一个可随意篡改的假栈目录（每个包只有 package.json + lib/index.js）。 */
function fakeStack(spec: Record<string, string | undefined>, opts: { skipEntryFor?: string } = {}): string {
  mkdirSync(tmpRoot, { recursive: true });
  const root = mkdtempSync(join(tmpRoot, "g647-preflight-"));
  const dir = join(root, "node_modules", "@deepseek-ai");
  mkdirSync(dir, { recursive: true });
  created.push(root);
  for (const [name, version] of Object.entries(spec)) {
    if (version === undefined) continue;
    const pkgDir = join(dir, name);
    mkdirSync(join(pkgDir, "lib"), { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: `@deepseek-ai/${name}`, version }));
    if (name !== opts.skipEntryFor) writeFileSync(join(pkgDir, "lib", "index.js"), "export {};\n");
  }
  return dir;
}

/** 一个「干净」的栈：全部夹具包与工具执行器同版本（用来验证「只有被改坏的那一项判红」）。 */
function cleanSpec(version = REFERENCE_HOST_PROFILE): Record<string, string> {
  const spec: Record<string, string> = {};
  for (const name of HOST_FIXTURE_PACKAGES) spec[name] = name === "cordis" ? "4.1.0" : version;
  spec["dsh-tool-executor-native"] = version;
  return spec;
}

function track(dir: string): string {
  created.push(dir);
  return dir;
}
test.after(() => {
  for (const dir of created.splice(0)) {
    const real = resolve(dir);
    if (!real.startsWith(tmpRoot + sep)) continue; // 绝不清理 tmp 外的路径
    try { rmSync(real, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test("g-647 ①：profile 表恰为声明区间内的已实测宿主；参考栈落在声明区间内", () => {
  assert.deepEqual([...HOST_PROFILES], ["0.3.0-rc.4", "0.4.0-alpha.1", "0.4.0-rc.1"]);
  assert.equal(REFERENCE_HOST_PROFILE, "0.3.0-rc.4", "参考栈 = 0.3.x 实测线（文档固定默认栈）");
  // 声明区间内（按真实宿主 semver 语义，即 `semver.satisfies(v, ">=0.3.0-0 <0.5.0-0", {includePrerelease:true})`）：
  assert.ok(satisfiesDeclaredRange("0.4.0-alpha.1"), "0.4.0-alpha.1 必须落在声明区间内");
  assert.ok(satisfiesDeclaredRange("0.4.0-rc.1"), "0.4.0-rc.1 必须落在声明区间内");
  assert.ok(satisfiesDeclaredRange("0.3.0"), "0.3.0 正式版必须落在声明区间内");
  // 1.8.1 起下界为 `0.3.0-0`，参考栈 0.3.0-rc.4（及 rc.5）直接落在声明区间内，安装不再被宿主拒绝。
  assert.ok(satisfiesDeclaredRange("0.3.0-rc.4"), "0.3.0-rc.4 必须落在声明区间内（1.8.1 下界 0.3.0-0）");
  assert.ok(satisfiesDeclaredRange("0.3.0-rc.5"), "0.3.0-rc.5 必须落在声明区间内（当前 DSH latest）");
  // 反向：声明区间外的版本不是 profile（表不扩大到未实测的 0.5.0 线及以上）。
  for (const outside of ["0.2.2-rc.5", "0.2.3-alpha.3", "0.5.0", "0.5.1-alpha.1", "0.1.5-rc.2"]) {
    assert.equal(isHostProfile(outside), false, `${outside} 不得被当成 profile`);
    assert.ok(!satisfiesDeclaredRange(outside), `${outside} 本就不在声明区间（负向对照须真为假）`);
  }
});

/**
 * g-747 判据 3：`engines.dsh` 区间边界的**逐版本**断言（与宿主真实 semver 语义同口径）。
 *
 * g-747 返工：上一版用 `preMatch` 把 `0.3.0-rc.4` 伪造成「满足 >=0.3.0」、把 `0.5.0-alpha.1`
 * 伪造成「不满足 <0.5.0」—— 与宿主 `semver.satisfies(..., {includePrerelease:true})` 相反（假绿）。
 * 现在区间声明收口为 `>=0.3.0-0 <0.5.0-0`，本用例按**纯 semver 比较**钉住：
 *   · 下界 `0.3.0-0` 覆盖 0.3.0 的**预发布**（alpha/rc）；参考栈 0.3.0-rc.4 与 rc.5 都直接放行。
 *   · 上界 `0.5.0-0` 把 0.5.0 整线（含预发布）全部拒绝 —— 若写成 `<0.5.0`，`0.5.0-alpha.1` 会被放行。
 *   · `0.3.0+build.1` 的构建元数据不参与比较 ⇒ 与 `0.3.0` 同结论（放行）。
 */
test("g-747 ③：engines.dsh 边界逐版本断言（宿主真实 semver 语义）", () => {
  /** 声明区间**内**（必须放行）：0.3.x 正式/补丁与 0.4.x 全系（含预发布）。 */
  const INSIDE = ["0.3.0-0", "0.3.0-alpha.1", "0.3.0-rc.4", "0.3.0-rc.5", "0.3.0", "0.3.0+build.1", "0.3.1-alpha.1", "0.3.1", "0.4.0-alpha.1", "0.4.0-rc.1", "0.4.0", "0.4.9", "0.4.9-alpha.1"];
  /** 声明区间**外**（必须拒绝）：低于下界的 0.2.x 线、0.3.0 的预发布线、0.5.0 整线（含预发布）。 */
  const OUTSIDE = ["0.2.3-alpha.3", "0.5.0-0", "0.5.0-alpha.1", "0.5.0", "0.5.1-alpha.1"];

  for (const version of INSIDE) {
    assert.ok(satisfiesDeclaredRange(version), `${version} 必须落在声明区间内（>=0.3.0-0 <0.5.0-0）`);
  }
  for (const version of OUTSIDE) {
    assert.equal(satisfiesDeclaredRange(version), false, `${version} 必须落在声明区间外（0.2.x 线已放弃；0.5.0 整线被 <0.5.0-0 排除）`);
  }

  // ③ 上界端点 `0.5.0` 与整条 0.5.0 预发布线必须被拒绝 —— 防止把上界写成 `<0.5.0`（那会放行 0.5.0-alpha.1）。
  assert.equal(satisfiesDeclaredRange("0.5.0"), false, "上界 0.5.0 自身必须被拒绝（区间为开区间）");
  assert.equal(satisfiesDeclaredRange("0.5.0-alpha.1"), false, "0.5.0-alpha.1 必须被拒绝（<0.5.0-0 整线排除）");
  // ③b 下界端点 `0.3.0` 自身必须被放行（`>=` 是闭区间）。
  assert.equal(satisfiesDeclaredRange("0.3.0"), true, "下界 0.3.0 自身必须被放行");
  // ③c 1.8.1 起下界 0.3.0-0 覆盖 0.3.0 预发布：参考栈与 alpha 均直接放行（不再需要 allow-version）。
  assert.equal(satisfiesDeclaredRange("0.3.0-rc.4"), true, "0.3.0-rc.4 满足 >=0.3.0-0");
  assert.equal(satisfiesDeclaredRange("0.3.0-alpha.1"), true, "0.3.0-alpha.1 满足 >=0.3.0-0");

  // ① 反例钉子：若把上界改成 `<0.4.0`，`0.4.0-alpha.1` 会被**误放行**。
  const WOULD_ADMIT_UNDER_WRONG_UPPER = compareVersions("0.4.0-alpha.1", "0.4.0") < 0;
  assert.equal(WOULD_ADMIT_UNDER_WRONG_UPPER, true,
    "0.4.0-alpha.1 < 0.4.0 ⇒ 用 <0.4.0 作上界必然误放行未实测的 0.4.0 线（这正是 g-747 选 <0.5.0-0 的原因）");
  // ①' 反例钉子：若把上界写成 `<0.5.0`（无 -0），`0.5.0-alpha.1` 会被误放行 ⇒ 必须 `<0.5.0-0`。
  assert.equal(compareVersions("0.5.0-alpha.1", "0.5.0") < 0, true, "0.5.0-alpha.1 < 0.5.0 ⇒ <0.5.0 会放行 0.5.0 预发布线（必须用 <0.5.0-0）");
  assert.equal(compareVersions("0.5.0-alpha.1", "0.5.0-0") < 0, false, "0.5.0-0 是最小 0.5.0 预发布 ⇒ 0.5.0-alpha.1 不小于它，被拒绝");
  // ② `0.4.0-alpha.1` 必须小于 `0.5.0-0`（放行）。
  assert.equal(compareVersions("0.4.0-alpha.1", "0.5.0-0") < 0, true, "0.4.0-alpha.1 必须小于 0.5.0-0");
});

test("g-647 ②：栈解析只有显式栈与固定默认栈两个来源，默认栈根在仓库 tmp/ 内", () => {
  const defaultDir = profileScopeDir(REFERENCE_HOST_PROFILE);
  assert.ok(isInsideRepo(tmpRoot, defaultDir), `默认栈必须在仓库 tmp/ 内：${defaultDir}`);
  assert.match(defaultDir, /node_modules[\\/]@deepseek-ai$/);
  assert.ok(isInsideRepo(tmpRoot, hostProfilesRoot()));

  // 显式栈优先（不要求该目录已安装：解析只校验形状；预检才校验内容）
  const explicit = track(fakeStack(cleanSpec()));
  const binding = resolveHostProfile(REFERENCE_HOST_PROFILE, { DSH_GRAPH_HOST_STACK_DIR: explicit });
  assert.equal(binding.source, "explicit-env");
  assert.equal(binding.dir, resolve(explicit));

  // 不存在的显式栈 ⇒ 立即报错（不静默回落到默认栈）
  assert.throws(
    () => resolveHostProfile(REFERENCE_HOST_PROFILE, { DSH_GRAPH_HOST_STACK_DIR: join(tmpRoot, "definitely-absent", "node_modules", "@deepseek-ai") }),
    /目录不存在/,
  );
  // 形状不符 ⇒ 立即报错（不静默忽略环境变量）
  assert.throws(
    () => resolveHostProfile(REFERENCE_HOST_PROFILE, { DSH_GRAPH_HOST_STACK_DIR: join(tmpRoot, "not-a-stack") }),
    /node_modules[\\/]@deepseek-ai/,
  );
  // 旧名兼容
  const legacy = resolveHostProfile(REFERENCE_HOST_PROFILE, { G507_HOST_STACK_DIR: explicit });
  assert.equal(legacy.envKey, "G507_HOST_STACK_DIR");
  // 未知 profile ⇒ 判红并列出合法值（g-747：用区间外的 `0.5.0` 作样本；错误信息仍须列出下界）
  assert.throws(() => selectHostProfile("0.5.0", {}), HostProfileError);
  assert.throws(() => selectHostProfile("0.5.0", {}), /0\.3\.0-rc\.4/);
});

test("g-647 ③：预检对缺包/混栈/版本不符/缺工具执行能力都判红，正向栈零问题", () => {
  const good = track(fakeStack(cleanSpec()));
  const ok = preflightHostProfile({ profile: REFERENCE_HOST_PROFILE, dir: good, source: "profile-dir" });
  assert.deepEqual(ok.problems, [], "干净栈必须零问题");
  assert.equal(ok.dsh, REFERENCE_HOST_PROFILE);
  assert.equal(typeof ok.node, "string");
  assert.equal(ok.dir, good);
  assert.equal(ok.toolExecutor, "dsh-tool-executor-native", "cleanSpec 给的是 executor 形状（0.2.x 遗留）；正向栈也要接受 registry 形状");
  // 一行报告必须带上 profile / dsh / node / 栈目录（判据 1 的「记录」）
  const line = describeHostProfile(ok);
  assert.match(line, /"profile":"0\.3\.0-rc\.4"/);
  assert.match(line, /"node":"v\d+\./);
  assert.match(line, /"dir":".*node_modules[\\/]@deepseek-ai"/);
  assert.ok(!line.includes("\n"), "报告必须是单行（evidence 用）");

  // 负向①：缺一个夹具包
  const missing = cleanSpec();
  delete (missing as any)["dsh-subagent"];
  assert.match(
    preflightHostProfile({ profile: REFERENCE_HOST_PROFILE, dir: track(fakeStack(missing)), source: "profile-dir" })
      .problems.join("\n"),
    /缺包：@deepseek-ai\/dsh-subagent/,
  );

  // 负向②：包在但没有构建产物
  assert.match(
    preflightHostProfile({
      profile: REFERENCE_HOST_PROFILE,
      dir: track(fakeStack(cleanSpec(), { skipEntryFor: "dsh-tools" })),
      source: "profile-dir",
    }).problems.join("\n"),
    /缺构建产物：@deepseek-ai\/dsh-tools\/lib\/index\.js/,
  );

  // 负向③：混栈（一个包来自别的发布版本）
  const mixed = cleanSpec();
  mixed["dsh-tools"] = "0.2.3-alpha.3";
  assert.match(
    preflightHostProfile({ profile: REFERENCE_HOST_PROFILE, dir: track(fakeStack(mixed)), source: "profile-dir" })
      .problems.join("\n"),
    /混栈/,
  );

  // 负向④：栈的 dsh 版本与 profile 不符（别的栈冒充该 profile）
  const wrong = cleanSpec("0.4.0-alpha.1");
  assert.match(
    preflightHostProfile({ profile: REFERENCE_HOST_PROFILE, dir: track(fakeStack(wrong)), source: "profile-dir" })
      .problems.join("\n"),
    /栈与 profile 不一致/,
  );

  // 负向⑤：两个工具执行能力包都缺
  const noExecutor = cleanSpec();
  delete (noExecutor as any)["dsh-tool-executor-native"];
  assert.match(
    preflightHostProfile({ profile: REFERENCE_HOST_PROFILE, dir: track(fakeStack(noExecutor)), source: "profile-dir" })
      .problems.join("\n"),
    /缺能力：dsh-tool-executor-native 与 dsh-tool-registry-native/,
  );

  // 负向⑥：alpha.3 形状（只有 registry-native）必须被接受，且报告点名新包
  const registry = cleanSpec("0.2.3-alpha.3");
  delete (registry as any)["dsh-tool-executor-native"];
  registry["dsh-tool-registry-native"] = "0.2.3-alpha.3";
  const registryReport = preflightHostProfile({
    profile: "0.2.3-alpha.3",
    dir: track(fakeStack(registry)),
    source: "profile-dir",
  });
  assert.deepEqual(registryReport.problems, []);
  assert.equal(registryReport.toolExecutor, "dsh-tool-registry-native");
});

test("g-647 ⑤：矩阵默认集合真的包含 g474 真实宿主用例，且额外文件有归类理由", () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "core", "tests", "tier-manifest.json"), "utf8"));
  const topic = manifest.focused?.topics?.hostProfiles;
  assert.ok(topic, "manifest 必须有 focused.hostProfiles");
  // 判据 4 的三个专题文件一个都不能少（评审实测：缺 g474 时「93 例」里根本没有真实宿主 child 工作目录用例）
  for (const file of ["g474-child-reuse.test.ts", "g505-keepalive.test.ts", "g506-care.test.ts", "g506-care-bootstrap.test.ts"]) {
    assert.ok(topic.files.includes(file), `矩阵默认集合必须包含 ${file}`);
  }
  // g474 的真实宿主用例名必须在文件里（防「登记了文件但没有真实宿主用例」的替换）
  const g474 = readFileSync(join(repoRoot, "core", "tests", "g474-child-reuse.test.ts"), "utf8");
  for (const scenario of ["same", "different", "unknown"]) {
    assert.match(g474, new RegExp("g-474 真实宿主 child 工作目录基线：\\$\\{scenario\\}"), `g474 必须有用例 ${scenario}`);
  }
  // 不进默认集合的真实宿主文件不许「消失」——必须在 extraSuites 里有归类理由
  const extra = topic.extraSuites?.files ?? {};
  for (const file of [
    "g507-http-auth-real-host.test.ts",
    "g610-single-active-real-host.test.ts",
    "g612-pause-budget-realhost.test.ts",
    "g618-care-wake-compact.test.ts",
    "g628-real-cold-child.test.ts",
  ]) {
    assert.ok(typeof extra[file] === "string" && extra[file].length > 10, `${file} 必须在 extraSuites 里写明理由`);
  }
  // 默认集合与额外集合不得重叠（否则归类口径自相矛盾）
  for (const file of Object.keys(extra)) assert.ok(!topic.files.includes(file), `${file} 不得同时在默认集合里`);
});

test("g-647 ⑥：全部临时产物的前置是「在仓库 tmp/ 内」，且入口对此 fail-closed", () => {
  const matrix = readFileSync(join(repoRoot, "scripts", "host-matrix.mjs"), "utf8");
  assert.match(matrix, /function preflightTmpdir\(/, "矩阵必须有 TMPDIR 前置自检");
  assert.match(matrix, /TMPDIR-PRECONDITION-FAIL/, "不满足前置时必须 fail-closed 并说明原因");
  assert.match(matrix, /requireInsideRepoTmp/, "前置口径必须是「在仓库 tmp/ 内」（判据 2）");
  // 规范冲突的旧手段必须彻底消失：不得再出现指向仓库外的 TMPDIR 建议或 --tmpdir outside
  assert.ok(!/--tmpdir\s+outside/.test(matrix), "不得保留「TMPDIR 放到仓库外」的开关");
  assert.ok(!/TMPDIR=\/tmp\/g647/.test(matrix), "不得把系统临时目录写进权威命令");
  const verify = readFileSync(join(repoRoot, "scripts", "host-verify.mjs"), "utf8");
  assert.match(verify, /tmpdirPrecondition\(/, "跨树复验入口同样要有 TMPDIR 前置自检");
  assert.match(verify, /requireInsideRepoTmp/, "跨树复验同样要求「在仓库 tmp/ 内」");
  assert.match(verify, /--cwd/, "跨树复验必须能指向目标树");
  assert.match(verify, /目标树未构建/, "目标树未构建时必须拒绝运行（不能测别人的 dist）");
  // g-766：矩阵在 prep 下运行时必须剥掉 prep 导出的显式栈变量，否则每个 profile 都会解析到同一份参考栈
  assert.match(matrix, /delete matrixResolveEnv/, "矩阵解析 profile 前必须清理显式栈环境变量");
  assert.match(matrix, /resolveSharedHostProfile\(profile, matrixResolveEnv\)/, "矩阵必须按 profile 解析各自共享栈");
});

test("g-647 ⑦：文档不得残留已废弃的 TMPDIR 口径（仓库外 / --tmpdir inside）", () => {
  // F2 的根因：实现改了、文档没改，而原守卫只查脚本不查文档 ⇒ 矛盾没被闸门发现。
  const banned = [
    [/TMPDIR\s*在仓库外/, "不得再写「TMPDIR 在仓库外」"],
    [/要求仓库外\s*TMPDIR/, "不得再写「要求仓库外 TMPDIR」"],
    [/--tmpdir\s+(outside|inside)/, "不得再暴露 --tmpdir 开关（临时产物只能在仓库 tmp/ 内）"],
    [/TMPDIR=\/tmp\//, "不得把系统临时目录写进权威命令"],
    [/仓库外（「非工作区」用例组的语义前提）/, "不得把「仓库外」写成前置条件"],
  ];
  for (const doc of ["host-test-environment.md", "test-tiers.md"]) {
    const text = readFileSync(join(repoRoot, "docs", doc), "utf8");
    for (const [re, why] of banned) assert.ok(!re.test(text), `docs/${doc}：${why}`);
    // 正向前置必须写明（防「删干净了但没写对」）
    assert.match(text, /仓库\s*[`]?tmp\/[`]?\s*内/, `docs/${doc}：必须写明临时产物在仓库 tmp/ 内`);
  }
  // 构建链依赖缺口必须在文档里点名（否则读者会复现出 6 例假红）
  const env = readFileSync(join(repoRoot, "docs", "host-test-environment.md"), "utf8");
  assert.match(env, /build-deps/, "环境文档必须给出补齐构建链依赖的命令");
  assert.match(env, /Cannot find module 'esbuild'/, "环境文档必须点名缺 esbuild 的现象");
});

test("g-647 ⑨：DSH_GATE_DISCOVERY=explicit 只认显式根，缺省行为不变（结构 + 行为）", async () => {
  // 该分支此前**无任何测试覆盖**：它决定了平台探针「判定哪份栈」，写错会让矩阵证据不可复现。
  const gate = await import(pathToFileURL(join(repoRoot, "scripts", "win-smoke-test.mjs")).href) as any;
  const repo = join(repoRoot, "tmp", "g647-discovery-fixture");
  const stack = join(repo, "stack", "@deepseek-ai");
  // 形状校验要求根是 @deepseek-ai 目录本身或含它的目录
  mkdirSync(join(stack, "dsh"), { recursive: true });
  // 必须**不继承**外层矩阵/全集注入的 DSH_GATE_* —— 否则本用例会随调用环境变红（守卫必须自洽）。
  const baseEnv: Record<string, string> = { HOME: join(repoRoot, "tmp", "g647-home"), PATH: process.env.PATH ?? "" };
  const explicit = gate.dshRootCandidates({
    repo, env: { ...baseEnv, DSH_GATE_DISCOVERY: "explicit", DSH_GATE_DSH_ROOT: stack },
  });
  assert.deepEqual(explicit.map((p: string) => realpathSync(p)), [realpathSync(stack)], "explicit 只认显式根");
  const defaults = gate.dshRootCandidates({ repo, env: { ...baseEnv, DSH_GATE_DSH_ROOT: "" } });
  assert.ok(defaults.length > 1, "缺省必须保留旧的全枚举行为（否则历史证据不成立）");
  assert.ok(!defaults.every((p: string) => p === stack), "缺省不得退化成「只认显式根」");
  // discoverDshRoots 在 explicit 下也不得追加 npm root -g 等本机状态
  const discovered = gate.discoverDshRoots(repo, [], {
    env: { ...baseEnv, DSH_GATE_DISCOVERY: "explicit", DSH_GATE_DSH_ROOT: stack }, repo,
  });
  assert.ok(discovered.every((p: string) => realpathSync(p) === realpathSync(stack)), "显式模式下不得混入本机安装");
});

test("g-647 ⑧：宿主矩阵与跨树复验的 TMPDIR 前置口径一致（都只要求仓库 tmp/ 内）", () => {
  const matrix = readFileSync(join(repoRoot, "scripts", "host-matrix.mjs"), "utf8");
  const verify = readFileSync(join(repoRoot, "scripts", "host-verify.mjs"), "utf8");
  for (const [name, src] of [["host-matrix.mjs", matrix], ["host-verify.mjs", verify]]) {
    assert.match(src, /requireInsideRepoTmp/, `${name} 必须用「在仓库 tmp/ 内」这一前置`);
    // 祖先链检查只属于「非工作区」用例组，不得进这两个入口（F3：否则 §8 命令永远跑不到测试）
    assert.ok(!/repoTmpAncestorBoard/.test(src), `${name} 不得做祖先链检查（会让真实宿主复验无法运行）`);
  }
});

test("g-647 ④：环境文档与分层文档登记矩阵入口，focused/hostProfiles 只作观测模板", () => {
  const envDoc = readFileSync(join(repoRoot, "docs", "host-test-environment.md"), "utf8");
  for (const needle of [
    "0.3.0-rc.4", "0.4.0-alpha.1", "0.4.0-rc.1",
    "node scripts/host-matrix.mjs", "node scripts/host-profile.mjs install",
    "g-645-att-01", "39bb8b8", "参考栈",
  ]) {
    assert.ok(envDoc.includes(needle), `环境文档必须提到 ${needle}`);
  }
  const tierDoc = readFileSync(join(repoRoot, "docs", "test-tiers.md"), "utf8");
  assert.ok(tierDoc.includes("host-test-environment.md"), "分层文档必须链接真实宿主环境文档");
  assert.ok(tierDoc.includes("node scripts/host-matrix.mjs"), "分层文档必须登记矩阵入口");
  assert.ok(tierDoc.includes("focused/hostProfiles"), "分层文档必须说明观测模板专题");

  const manifest = JSON.parse(readFileSync(join(repoRoot, "core", "tests", "tier-manifest.json"), "utf8"));
  const topic = manifest.focused?.topics?.hostProfiles;
  assert.ok(topic, "manifest 必须有 focused.hostProfiles（矩阵观测模板）");
  assert.ok(Array.isArray(topic.files) && topic.files.length > 0, "模板必须非空（空集合不得判绿）");
  assert.ok(!manifest.tiers?.focused, "focused 不是层级");
  for (const def of Object.values(manifest.tiers ?? {})) {
    if (Array.isArray((def as any).files)) assert.ok(!(def as any).files.includes("hostProfiles"));
  }
  // 模板成员必须存在于磁盘（幽灵项判红由此处独立兜一层）
  for (const file of topic.files) {
    assert.ok(readFileSync(join(repoRoot, "core", "tests", file), "utf8").length > 0, `${file} 必须存在`);
  }
});

/** g-740：在 tmp/ 下建一个假共享栈根：<root>/<profile>/node_modules/@deepseek-ai。 */
function sharedStack(spec: Record<string, string | undefined>, profile = REFERENCE_HOST_PROFILE): string {
  mkdirSync(tmpRoot, { recursive: true });
  const root = mkdtempSync(join(tmpRoot, "g740-shared-"));
  created.push(root);
  const scope = join(root, profile, "node_modules", "@deepseek-ai");
  mkdirSync(scope, { recursive: true });
  for (const [name, version] of Object.entries(spec)) {
    if (version === undefined) continue;
    const pkgDir = join(scope, name);
    mkdirSync(join(pkgDir, "lib"), { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: `@deepseek-ai/${name}`, version }));
    if (name !== "dsh") writeFileSync(join(pkgDir, "lib", "index.js"), "export {};\n");
  }
  return root;
}

test("g-740：共享只读栈按版本固定在主树根 tmp/host-stack，运行入口只认共享栈；缺失给 install-shared", async () => {
  const { sharedHostStackRoot, sharedProfileScopeDir, resolveSharedHostProfile } = await import("./_host-profiles.ts");
  const env = { DSH_GRAPH_SHARED_HOST_STACK_DIR: join(tmpRoot, "g740-shared-shape") };
  assert.equal(resolve(sharedHostStackRoot(env)), resolve(tmpRoot, "g740-shared-shape"));
  assert.match(sharedProfileScopeDir(REFERENCE_HOST_PROFILE, env), /node_modules[\\/]@deepseek-ai$/);

  // 共享栈缺失：resolveSharedHostProfile 不回落本 worktree 私有目录，并给出含版本的 install-shared 命令
  const missingEnv = { DSH_GRAPH_SHARED_HOST_STACK_DIR: join(tmpRoot, "g740-absent-shared") };
  assert.throws(
    () => resolveSharedHostProfile(REFERENCE_HOST_PROFILE, missingEnv),
    (err: any) => /install-shared 0\.3\.0/.test(err.message) && /查找路径/.test(err.message),
  );
  // 共享栈存在干净栈：source=shared-stack
  const sharedRoot = track(sharedStack(cleanSpec()));
  const binding = resolveSharedHostProfile(REFERENCE_HOST_PROFILE, { DSH_GRAPH_SHARED_HOST_STACK_DIR: sharedRoot });
  assert.equal(binding.source, "shared-stack");
  assert.equal(binding.dir, resolve(sharedRoot, REFERENCE_HOST_PROFILE, "node_modules", "@deepseek-ai"));
  // 预检只读：版本不匹配（别的版本的栈冒充该 profile）判红
  assert.match(
    preflightHostProfile({ profile: REFERENCE_HOST_PROFILE, dir: track(fakeStack(cleanSpec("0.4.0-alpha.1"))), source: "shared-stack" }).problems.join("\n"),
    /栈与 profile 不一致/,
  );
  // 脚本结构守卫：矩阵/复验/prep 走 resolveSharedHostProfile，文档给出唯一入口与共享栈位置
  const script = readFileSync(join(repoRoot, "scripts", "host-profile.mjs"), "utf8");
  for (const needle of ["install-shared", "resolveSharedHostProfile", "SHARED-STACK-FAIL", "PRIVATE-ENV-FAIL", "XDG_RUNTIME_DIR", "pnpm_config_store_dir"]) {
    assert.ok(script.includes(needle), `host-profile.mjs 必须包含 ${needle}`);
  }
  for (const name of ["host-matrix.mjs", "host-verify.mjs"]) {
    const src = readFileSync(join(repoRoot, "scripts", name), "utf8");
    assert.match(src, /resolveSharedHostProfile/, `${name} 必须只认共享只读栈`);
  }
  const agents = readFileSync(join(repoRoot, "AGENTS.md"), "utf8");
  assert.ok(agents.includes("node scripts/host-profile.mjs prep"), "AGENTS.md 必须给出唯一入口 prep");
  assert.ok(agents.includes("tmp/host-stack/<profile>/"), "AGENTS.md 必须写明共享栈位置");
  assert.ok(agents.includes("tmp/env/<profile>/"), "AGENTS.md 必须写明私有运行态位置");
  const envDoc = readFileSync(join(repoRoot, "docs", "host-test-environment.md"), "utf8");
  assert.ok(envDoc.includes("install-shared"), "环境文档必须给出共享栈预置命令");
  assert.ok(envDoc.includes("prep --profile"), "环境文档必须给出唯一入口");
});
