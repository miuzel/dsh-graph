/**
 * g-642 alpha.3 门禁：真实宿主夹具的工具执行器/注册表包探测。
 *
 * 0.2.3-alpha.3 起宿主把 `dsh-tool-executor-native` 改名为 `dsh-tool-registry-native`
 * （ToolExecutor → ToolRegistry 模型）。夹具必须按栈内实际包探测：
 * 旧包存在 → 原路径（rc.5/alpha.2 栈行为不变）；旧包缺失 → registry-native；两者都缺 → fail-closed。
 * 纯夹具层单元测试，不装载真实宿主栈。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveToolExecutorPackage } from "./_g610-real-host.ts";

function fakeStack(packages: string[]): string {
  const base = join(process.cwd(), "tmp", "g642-stack-shape");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "stack-"));
  for (const p of packages) {
    const lib = join(dir, p, "lib");
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, "index.js"), "export {};\n");
  }
  return dir;
}

test("栈形状探测：旧 executor-native 存在时保持原路径", () => {
  const S = fakeStack(["dsh-tool-executor-native", "dsh-tool-registry-native"]);
  assert.equal(resolveToolExecutorPackage(S), "dsh-tool-executor-native");
});

test("栈形状探测：alpha.3 形状（仅 registry-native）回退到新包", () => {
  const S = fakeStack(["dsh-tool-registry-native"]);
  assert.equal(resolveToolExecutorPackage(S), "dsh-tool-registry-native");
});

test("栈形状探测：两者都缺 fail-closed 显式报错", () => {
  const S = fakeStack([]);
  assert.throws(() => resolveToolExecutorPackage(S), /宿主栈缺少工具执行器\/注册表包/);
});
