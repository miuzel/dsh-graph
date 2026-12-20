// core/tests/g732-file-open-sidebar.test.ts
//
// g-732：元数据文件「打开」改用 DSH 内置右侧栏文件预览（sidebarRight.openResource +
// dsh-resource://file/session/<sessionId>/<encoded absolute path>），并补齐版本详情
// version.md 的打开/复制路径。
//
// 覆盖：
//   A. 资源地址规范：中文、空格、反斜杠、Windows 盘符、会话 id 编码；
//   B. openInSidebar 真实实现：成功打开（destination=sidebar）、会话回退、宿主不支持/
//      无类型认领/文件缺失/不可读/非法路径时的可理解失败（不抛异常、不调用外部打开）；
//   C. 源码接线：四个入口（goal/card/settings/version.md）都走 openInSidebar 且不再
//      调用 openHostPath/session.openWorkspacePath/host.openPath；版本弹窗用后端 versionFile；
//   D. zh/en 文案对称（含 en 无 CJK）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

import {
  normalizeSidebarFilePath,
  isAbsoluteSidebarFilePath,
  sidebarFileAddress,
} from "../../dsh-graph-host/lib/client/file-address.js";

const repoRoot = join(import.meta.dirname, "../..");
const clientDir = join(repoRoot, "dsh-graph-host/lib/client");
const readClient = (name: string) => readFileSync(join(clientDir, name), "utf8");

// ── A. 资源地址规范 ────────────────────────────────────────────────────────

test("g-732 判据3：sidebarFileAddress 按 DSH 规范编码绝对路径（保留盘符、分段编码）", () => {
  assert.equal(
    sidebarFileAddress("s1", "/home/me/.dsh-graph/versions/v1.6.0/goals/g-732/goal.md"),
    "dsh-resource://file/session/s1//home/me/.dsh-graph/versions/v1.6.0/goals/g-732/goal.md",
  );
  // 中文 + 空格：逐段 encodeURIComponent，空格为 %20（不是 +）
  assert.equal(
    sidebarFileAddress("s1", "/home/me/我的 文档/goal 文件.md"),
    "dsh-resource://file/session/s1//home/me/%E6%88%91%E7%9A%84%20%E6%96%87%E6%A1%A3/goal%20%E6%96%87%E4%BB%B6.md",
  );
  // 反斜杠归一化为 `/`，Windows 盘符 `:` 保持字面量
  assert.equal(
    sidebarFileAddress("s1", "C:\\Users\\me\\我的 文档\\goal.md"),
    "dsh-resource://file/session/s1/C:/Users/me/%E6%88%91%E7%9A%84%20%E6%96%87%E6%A1%A3/goal.md",
  );
  // 前导 ./ 丢弃；会话 id 同样分段编码
  assert.equal(
    sidebarFileAddress("s 1/2", "./a b/c#d?e.md"),
    "dsh-resource://file/session/s%201%2F2/a%20b/c%23d%3Fe.md",
  );
  // 等价路径（正斜杠 vs 反斜杠）得到同一地址
  assert.equal(
    sidebarFileAddress("s1", "C:\\x\\y.md"),
    sidebarFileAddress("s1", "C:/x/y.md"),
  );
  // 空输入返回 null
  assert.equal(sidebarFileAddress("", "/a.md"), null);
  assert.equal(sidebarFileAddress("s1", ""), null);
});

test("g-732 判据3：路径归一化与绝对路径判定", () => {
  assert.equal(normalizeSidebarFilePath("C:\\a\\b.md"), "C:/a/b.md");
  assert.equal(normalizeSidebarFilePath("./a/./b.md"), "a/./b.md");
  assert.equal(isAbsoluteSidebarFilePath("/home/a.md"), true);
  assert.equal(isAbsoluteSidebarFilePath("C:\\a\\b.md"), true);
  assert.equal(isAbsoluteSidebarFilePath("C:/a/b.md"), true);
  assert.equal(isAbsoluteSidebarFilePath("\\\\server\\share\\a.md"), true);
  assert.equal(isAbsoluteSidebarFilePath("relative/a.md"), false);
  assert.equal(isAbsoluteSidebarFilePath(""), false);
});

// ── B. openInSidebar 真实实现（从 helpers.js 抽取同一份源码） ───────────────

function loadOpenInSidebar() {
  const helpers = readClient("helpers.js");
  const start = helpers.indexOf("// >>>G732-SIDE-OPEN-START>>>");
  const end = helpers.indexOf("// <<<G732-SIDE-OPEN-END>>>");
  assert.ok(start > 0 && end > start, "helpers.js 含 G732 右侧栏打开实现段");
  const block = helpers.slice(start, end);
  const sandbox: any = {
    dgT: (key: string) => key,
    sidebarFileAddress,
    isAbsoluteSidebarFilePath,
    normalizeSidebarFilePath,
    optionalService: (ctx: any, name: string) => {
      try {
        return ctx?.get?.(name) ?? null;
      } catch {
        return null;
      }
    },
    optionalServicePath: (ctx: any, name: string) => {
      try {
        return ctx?.get?.(name) ?? null;
      } catch {
        return null;
      }
    },
    appCtx: null,
    viewedSessionId: null,
  };
  vm.runInNewContext(
    `(function () {\n${block}\nthis.__g732 = { openInSidebar };\n})()`,
    sandbox,
  );
  return { openInSidebar: sandbox.__g732.openInSidebar as (path: any, opts?: any) => Promise<any>, sandbox };
}

function makeHarness(services: Record<string, any>) {
  const { openInSidebar, sandbox } = loadOpenInSidebar();
  const calls: Array<{ address: string; options: any }> = [];
  if (services.sidebarRight) {
    services.sidebarRight.openResource = (address: string, options: any) => {
      calls.push({ address, options });
    };
  }
  sandbox.appCtx = { get: (name: string) => services[name] };
  sandbox.viewedSessionId = "viewedSessionId" in services ? services.viewedSessionId : "sess-view";
  return { openInSidebar, calls, sandbox, services };
}

test("g-732 判据1/3：成功改走 sidebarRight.openResource，返回 opened 且不触达外部打开", async () => {
  const services: Record<string, any> = { sidebarRight: {} };
  const h = makeHarness(services);
  const path = "/home/me/我的 文件/goal.md";
  const r = await h.openInSidebar(path, { sessionId: "sess-explicit" });
  assert.equal(r.opened, true, "右侧栏打开成功");
  assert.equal(h.calls.length, 1, "恰好调用一次 openResource");
  assert.equal(h.calls[0].address, sidebarFileAddress("sess-explicit", path));
  assert.equal(h.calls[0].options.destination, "sidebar", "固定在右侧栏停靠区打开");
  // 没有任何外部打开服务可用/被调用：夹具里 remote/connection 均缺失仍成功
  assert.equal(services["remote.session"], undefined);
  assert.equal(services.connection, undefined);
});

test("g-732 判据1：未显式传 sessionId 时回退当前视图会话", async () => {
  const h = makeHarness({ sidebarRight: {}, viewedSessionId: "sess-view" });
  const r = await h.openInSidebar("/a/b.md");
  assert.equal(r.opened, true);
  assert.equal(h.calls[0].address, "dsh-resource://file/session/sess-view//a/b.md");
});

test("g-732 判据4：宿主无 sidebarRight（精简 profile/旧宿主）给出明确提示且不抛", async () => {
  const h = makeHarness({});
  const r = await h.openInSidebar("/a/b.md");
  assert.equal(r.opened, false);
  assert.equal(r.error, "tab.openUnsupported");
  assert.equal(h.calls.length, 0);
});

test("g-732 判据4：无类型认领（未装 documentpreview）被映射为不支持提示", async () => {
  const services: Record<string, any> = {
    sidebarRight: {
      openResource() {
        throw new Error('sidebarRight: no registered tab type claims "dsh-resource://file/session/s1//a.md"');
      },
    },
  };
  const h = makeHarness(services);
  // 覆写为抛错实现
  services.sidebarRight.openResource = () => {
    throw new Error('sidebarRight: no registered tab type claims "dsh-resource://file/session/s1//a.md"');
  };
  const r = await h.openInSidebar("/a/b.md");
  assert.equal(r.opened, false);
  assert.equal(r.error, "tab.openUnsupported");
});

test("g-732 判据4：openResource 无屏上会话映射为明确提示，其它异常保留原因", async () => {
  const services: Record<string, any> = { sidebarRight: {} };
  const h = makeHarness(services);
  services.sidebarRight.openResource = () => {
    throw new Error("sidebarRight: no session surface is mounted");
  };
  const noSurface = await h.openInSidebar("/a/b.md");
  assert.equal(noSurface.opened, false);
  assert.equal(noSurface.error, "tab.openNoSession");

  services.sidebarRight.openResource = () => {
    throw new Error("unexpected sidebarRight failure");
  };
  const other = await h.openInSidebar("/a/b.md");
  assert.equal(other.opened, false);
  assert.match(other.error, /unexpected sidebarRight failure/);
});

test("g-732 判据4：无法确定会话 / 非法相对路径给明确提示", async () => {
  const h1 = makeHarness({ sidebarRight: {}, viewedSessionId: null });
  h1.sandbox.viewedSessionId = null;
  const noSession = await h1.openInSidebar("/a/b.md");
  assert.equal(noSession.opened, false);
  assert.equal(noSession.error, "tab.openNoSession");

  const h2 = makeHarness({ sidebarRight: {} });
  const relative = await h2.openInSidebar("relative/b.md");
  assert.equal(relative.opened, false);
  assert.equal(relative.error, "tab.openInvalidPath");
  assert.equal(h2.calls.length, 0, "非法路径不得调用 openResource");
});

test("g-732 判据4：文件缺失/不可读时预检失败给出提示且不打开空白预览", async () => {
  const mk = (statResult: any, readResult?: any) => {
    const services: Record<string, any> = {
      sidebarRight: {},
      remote: {
        workspaceFiles: {
          stat: async () => statResult,
          read: async () => readResult ?? { ok: true, value: { text: "" } },
        },
      },
    };
    return makeHarness(services);
  };
  const missing = mk({ ok: false, error: { code: "workspace-file/not-found", message: "missing" } });
  const r1 = await missing.openInSidebar("/a/missing.md");
  assert.equal(r1.opened, false);
  assert.equal(r1.error, "tab.openFileMissing");
  assert.equal(missing.calls.length, 0, "缺失文件不得调用 openResource");

  const unreadable = mk({ ok: true, value: {} }, { ok: false, error: { code: "gateway/internal", message: "EACCES" } });
  const r2 = await unreadable.openInSidebar("/a/locked.md");
  assert.equal(r2.opened, false);
  assert.equal(r2.error, "tab.openFileUnreadable");
  assert.equal(unreadable.calls.length, 0);

  const ok = mk({ ok: true, value: {} }, { ok: true, value: { text: "" } });
  const r3 = await ok.openInSidebar("/a/ok.md");
  assert.equal(r3.opened, true);
  assert.equal(ok.calls.length, 1);
});

test("g-732 判据4：预检服务不可用时降级跳过（不阻断右侧栏打开）", async () => {
  // remote.workspaceFiles.stat 抛错：预检增强项失败，仍交由 openResource 判定
  const services: Record<string, any> = {
    sidebarRight: {},
    remote: { workspaceFiles: { stat: async () => { throw new Error("transport down"); } } },
  };
  const h = makeHarness(services);
  const r = await h.openInSidebar("/a/ok.md");
  assert.equal(r.opened, true);
  assert.equal(h.calls.length, 1);
});

test("g-732 判据4：remote.workspaceFiles 也支持点分服务读取口径", async () => {
  const services: Record<string, any> = {
    sidebarRight: {},
    "remote.workspaceFiles": {
      stat: async () => ({ ok: false, error: { code: "workspace-file/not-found" } }),
    },
  };
  const h = makeHarness(services);
  const r = await h.openInSidebar("/a/missing.md");
  assert.equal(r.opened, false);
  assert.equal(r.error, "tab.openFileMissing");
  assert.equal(h.calls.length, 0);
});

// ── C. 源码接线 ────────────────────────────────────────────────────────────

test("g-732 判据1/2/5：goal/card/settings 三入口都走 openInSidebar 且复制路径保留", () => {
  const goal = readClient("goal-modal.js");
  const card = readClient("card-drawer.js");
  const settings = readClient("settings-modal.js");
  for (const [name, src, pathExpr] of [
    ["goal-modal.js", goal, "d.goalFile"],
    ["card-drawer.js", card, "card.cardFile"],
    ["settings-modal.js", settings, "configFile"],
  ] as const) {
    assert.match(
      src,
      new RegExp(`openInSidebar\\(${pathExpr.replace(/\./g, "\\.")}, \\{ sessionId: props\\.sessionId \\}\\)`),
      `${name}: 打开入口走右侧栏文件预览并传当前会话`,
    );
    assert.match(src, new RegExp(`copyText\\(${pathExpr.replace(/\./g, "\\.")}\\)`), `${name}: 复制路径保留`);
    assert.match(src, /dgT\("tab\.sidebarOpened"\)/, `${name}: 成功提示走侧边栏文案`);
    assert.doesNotMatch(src, /\bopenHostPath\s*\(/, `${name}: 不得再调用系统外部程序打开`);
  }
  for (const mod of ["goal-modal.js", "card-drawer.js", "settings-modal.js", "kanban.js", "helpers.js"]) {
    const src = readClient(mod);
    assert.doesNotMatch(src, /\bopenWorkspacePath\s*\(/, `${mod}: 不得调用 session.openWorkspacePath`);
    assert.doesNotMatch(src, /host\s*\??\.\s*openPath\s*\(/, `${mod}: 不得调用 host.openPath`);
  }
});

test("g-732 判据3：版本详情弹窗新增 version.md 打开与复制，路径来自后端 versionFile", () => {
  const kanban = readClient("kanban.js");
  assert.match(kanban, /versionDetailData\?\.versionFile/, "版本弹窗消费后端 versionFile");
  assert.match(kanban, /openInSidebar\(target, \{ sessionId: props\?\.sessionId \}\)/, "version.md 打开走右侧栏");
  assert.match(kanban, /copyText\(versionDetailData\?\.versionFile\)/, "version.md 复制路径可用");
  assert.match(kanban, /dgT\("versionDetail\.openVersionFile"\)/, "打开按钮文案");
  assert.match(kanban, /dgT\("versionDetail\.copyVersionPath"\)/, "复制按钮文案");
  // 会话透传给三个弹窗
  assert.match(kanban, /sessionId: props\?\.sessionId \?\? null/, "弹窗接收当前视图会话");
  // 后端 versionDetail 字段
  const lane = readFileSync(join(repoRoot, "core/version-lane.ts"), "utf8");
  assert.match(lane, /versionFile: resolve\(root, "versions", slug, "version\.md"\)/, "versionDetail 补出真实绝对路径");
});

test("g-732 判据5：新增文案 zh/en 对称且 en 无 CJK", () => {
  const i18nSrc = readClient("i18n.js");
  const sandbox: any = {};
  vm.runInNewContext(i18nSrc + "; this.zh = zh; this.en = en;", sandbox);
  const zh = sandbox.zh;
  const en = sandbox.en;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), "zh/en 字典键必须完全对称");
  const keys = [
    "tab.sidebarOpened",
    "tab.openUnsupported",
    "tab.openNoSession",
    "tab.openInvalidPath",
    "tab.openFileMissing",
    "tab.openFileUnreadable",
    "versionDetail.openVersionFile",
    "versionDetail.copyVersionPath",
  ];
  for (const key of keys) {
    assert.equal(typeof zh[key], "string", `zh 缺 ${key}`);
    assert.ok(zh[key].length > 0, `zh ${key} 非空`);
    assert.equal(typeof en[key], "string", `en 缺 ${key}`);
    assert.ok(en[key].length > 0, `en ${key} 非空`);
    assert.doesNotMatch(en[key], /[\u3400-\u9fff]/, `en ${key} 不得含中文`);
  }
});
