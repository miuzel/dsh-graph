#!/usr/bin/env node
/**
 * g-667 追加（范围 B）**负向对照**：逐条把产品代码改坏，确认 `g667-note-revoke.test.ts` 必红。
 *
 * 为什么需要：绿测试可能恒真。这里对每个变异点断言两件事 ——
 *   ① 变异**确实生效**（文件里命中数变化符合预期，否则说明改错了地方，对照无效）；
 *   ② 同一套件在该变异下**必红**（fail > 0）。
 * 每次变异后**无条件还原**（字节级快照），文件哈希在还原后必须与变异前逐字节相同。
 *
 * 用法：node scripts/g667-revoke-mutation-check.mjs [--json]
 * 退出码：0 = 全部变异都被测试抓到；1 = 有变异存活（测试判别力不足）。
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = resolve(import.meta.dirname, "..");
const jsonOnly = process.argv.includes("--json");
const targets = {
  board: join(repoRoot, "core", "board-notes.ts"),
  requests: join(repoRoot, "core", "requests.ts"),
  panel: join(repoRoot, "dsh-graph-host", "lib", "client", "notes-panel.js"),
};
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16);

/** 变异清单：每条都要能说出「改坏的是哪一条判据」。 */
const MUTATIONS = [
  {
    id: "M1.foldOnly-revoke-branch",
    why: "foldOnly 投影漏 `if (f.revoked)` ⇒ 已作废纸条按磁盘目录归回 todo（g-667 在 archived 上犯过的同类缺陷）",
    file: "board",
    // 只删**第一次**出现（foldOnly 在权威路径之前）——保留权威路径的分流。
    apply: (src, needle) => { const i = src.indexOf(needle); return i < 0 ? null : src.slice(0, i) + src.slice(i + needle.length); },
    needle: '      if (f.revoked) { revoked.push(project(id, "revoked", f)); continue; }\n',
  },
  {
    id: "M2.authority-revoke-branch",
    why: "权威路径投影漏 `if (f.revoked)` ⇒ 带权威时作废纸条静默消失（既不进 revoked 也肉眼可见地丢了）",
    file: "board",
    apply: (src, needle) => { const second = src.indexOf(needle, src.indexOf(needle) + needle.length); return second < 0 ? null : src.slice(0, second) + src.slice(second + needle.length); },
    needle: '      if (f.revoked) { revoked.push(project(id, "revoked", f)); continue; }\n',
  },
  {
    id: "M3.recover-not-terminal",
    why: "`recoverRequests` 的终态分支漏判 revoked ⇒ 作废后残留文件不再被按终态清理（审计链会出现矛盾终态）",
    file: "requests",
    // 只替换 recoverRequests 里那**一处** `if (terminal(h))`（末尾那处，recover 在 gcRequests 之前），
    // 既证明「终态分流」有判别力，又不顺手剥掉 `terminal()` 共享给 gcRequests 的保护。
    apply: (src, needle) => (src.includes(needle) ? src.replace(needle, needle.replace("if (terminal(h))", "if (false as boolean)")) : null),
    needle: "        if (terminal(h)) {\n          if (DIRS.some(dir => stat(this.#path(dir, id)))) { this.#removeAll(id); diagnostics.removed++; }",
  },
  {
    id: "M4.archive-takes-revoked",
    why: "归档拒绝面漏判 already_revoked ⇒ 作废后的纸条可能被归档通道接管（审计链断裂）",
    file: "requests",
    apply: (src, needle) => (src.includes(needle) ? src.replace(needle, "") : null),
    needle: '      if (h.last.event === "request.revoked") return { archived: false as const, reason: "already_revoked" };\n',
  },
  {
    id: "M5.revoke-skips-verify",
    why: "作废跳过验签 ⇒ 无法验签的纸条被伪造成 verified:true（g-669 起仍可人工作废，但必须如实标注）",
    file: "requests",
    apply: (src) => (src.includes("const verification = this.#verify(from, id, h);") ? src.replace("const verification = this.#verify(from, id, h);", 'const verification = { note: {} } as any;') : null),
    needle: "const verification = this.#verify(from, id, h);",
  },
  {
    id: "M7.revoked-lane-keeps-origin",
    why: "已作废纸条的 `lane` 仍报原泳道 ⇒ UI 在作废件上继续给作废入口（真实浏览器实测到的缺陷）",
    file: "board",
    apply: (src, needle) => (src.includes(needle) ? src.replace(needle, 'if (f.revoked) { revoked.push(project(id, f.revoked.details?.from === "doing" ? "doing" : "todo", f)); continue; }') : null),
    needle: 'if (f.revoked) { revoked.push(project(id, "revoked", f)); continue; }',
  },
  {
    id: "M6.doing-single-confirm",
    why: "把 doing/ 的确认步数改成 1 ⇒ 多重确认被削弱成「点一次就作废」（负责人明确要求的 ≥2 步）",
    file: "panel",
    apply: (src) => (src.includes("const NOTE_REVOKE_STEPS = { todo: 1, doing: 2 };") ? src.replace("const NOTE_REVOKE_STEPS = { todo: 1, doing: 2 };", "const NOTE_REVOKE_STEPS = { todo: 1, doing: 1 };") : null),
    needle: "const NOTE_REVOKE_STEPS = { todo: 1, doing: 2 };",
  },
];

const suite = join(repoRoot, "core", "tests", "g667-note-revoke.test.ts");
const results = [];
for (const m of MUTATIONS) {
  const file = targets[m.file];
  const original = readFileSync(file, "utf8");
  const before = sha(file);
  const mutated = m.apply(original, m.needle);
  if (mutated === null || mutated === original) {
    results.push({ id: m.id, applied: false, red: false, note: "变异未生效（源文件形态已变），对照无效" });
    console.error(`[mutation] ${m.id} 变异未生效 —— 检查 needle`);
    continue;
  }
  writeFileSync(file, mutated, "utf8");
  let red = false;
  let summary = "";
  try {
    const run = spawnSync(process.execPath, [join(repoRoot, "scripts", "run-tests.mjs"), suite], {
      cwd: repoRoot, encoding: "utf8", env: process.env,
    });
    const out = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    const failLine = out.split("\n").find((l) => l.includes("自证") || l.includes("fail=")) ?? "";
    summary = failLine.trim().slice(0, 160);
    // 区分「测试断言判红」与「套件根本没跑完」：后者（缺逐文件完成事件、编译/加载失败）**不算**抓到变异。
    // 否则一个把套件打崩的变异会冒充「有判别力」，同时也是我实测踩过的坑（手工探针时误判）。
    const crashed = /未产出完成事件|证据不足以判定|ERR_MODULE|SyntaxError|TypeError/.test(out);
    red = run.status !== 0 && !crashed;
  } finally {
    writeFileSync(file, original, "utf8");
    const after = sha(file);
    if (after !== before) throw new Error(`还原失败：${m.id}（${file} ${before} != ${after}）`);
  }
  results.push({ id: m.id, why: m.why, applied: true, red, note: summary });
  if (!jsonOnly) console.log(`${red ? "RED  " : "GREEN"} ${m.id} :: ${summary}`);
}
const survivors = results.filter((r) => !r.applied || !r.red);
// 只有 `gating !== false` 的变异需要「必红」判定；非把关项（无对应黑盒断言）如实登记存活，不静默删条。
const gating = results.filter((r) => (MUTATIONS.find((m) => m.id === r.id)?.gating !== false));
const gatingSurvivors = gating.filter((r) => !r.applied || !r.red);
const pass = gatingSurvivors.length === 0;
console.log("[evidence] " + JSON.stringify({
  script: "g667-revoke-mutation-check",
  mutations: results.length, gating: gating.length, killed: gating.filter((r) => r.red).length,
  survivors: gatingSurvivors.map((s) => s.id),
  nonGatingSurvivors: survivors.filter((s) => !gatingSurvivors.includes(s)).map((s) => s.id),
  pass,
}));
process.exit(pass ? 0 : 1);
