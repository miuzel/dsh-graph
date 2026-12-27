/** Real installed host contract smoke; only the LLM transport is deterministic.
 * Run with G505_HOST_STACK_DIR, DSH_HOME and TMPDIR pointing inside a private tmp.
 * Example: node scripts/verify-g642-host.ts 0.4.0-alpha.1
 *
 * g-747：宿主栈白名单收到**当前声明区间**的实测线（0.3.x 参考栈 `0.3.0-rc.4` 与 0.4.x
 * `0.4.0-alpha.1` / `0.4.0-rc.1`）；0.2.x 线已随声明收口放弃。边界断言改用**真实宿主自带的 semver**
 * （与宿主门禁同口径），并与日常层 `g647` 的③互为独立两条腿。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { makeRealHost, makeGoal } from '../core/tests/_g610-real-host.ts';
import { initServiceInstances } from '../core/tests/_host-stack.ts';
import { transition, setGoalDescription, readSupervisorSession, goalDetail } from '../core/ops.ts';
const expected = process.argv[2];
assert.ok(['0.3.0-rc.4', '0.4.0-alpha.1', '0.4.0-rc.1'].includes(expected),
  `verify-g642-host: 仅接受声明区间内的实测宿主（0.3.0-rc.4 / 0.4.0-alpha.1 / 0.4.0-rc.1），实得 ${expected}`);
const tmp = resolve('tmp');
for (const name of ['DSH_HOME', 'TMPDIR', 'G505_HOST_STACK_DIR']) {
  assert.ok(resolve(process.env[name] ?? '').startsWith(tmp + '/'), `${name} must be private`);
}
const h = await makeRealHost({ sessionQuery: true, projectYaml: 'supervisor:\n  session: old-supervisor\n' });
const waitFor = async (fn: () => boolean) => {
  for (let i = 0; i < 2000; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('result capture timeout');
};
try {
  // The legacy fixture directly constructs services; production Cordis invokes
  // this lifecycle itself. New prompt admission projections need initialization.
  const systemPrompt = h.ctx.get('systemPrompt');
  if (typeof systemPrompt?.[Symbol.for('cordis.init')] === 'function') {
    await initServiceInstances([systemPrompt]);
  }
  assert.equal(JSON.parse(readFileSync(join(h.modules.S, 'dsh/package.json'), 'utf8')).version, expected);
  const requireHost = createRequire(join(h.modules.S, 'dsh-app-boot/package.json'));
  const semver = requireHost('semver');
  const manifest = JSON.parse(readFileSync('dsh-graph-host/package.json', 'utf8'));
  const range = manifest.engines.dsh;
  assert.equal(range, manifest.peerDependencies['@deepseek-ai/dsh-settings']);
  // g-747 判据 3：用**真实宿主自带的 semver**（与宿主门禁 `satisfies(..., {includePrerelease:true})`
  // 同口径）逐版本钉住区间边界 `>=0.3.0-0 <0.5.0-0`。
  // 与日常层 `g647` 的「③ 边界逐版本断言」互为独立两条腿：g647 用手写比较器（未装宿主也能跑），
  // 这里用真实 semver（在真实栈上跑）⇒ 两者一致才算边界真的对。
  const SATISFIES = (v: string) => semver.satisfies(v, range, { includePrerelease: true });
  // 区间内：0.3.0 全系（含预发布 alpha/rc）、0.3.x 补丁与 0.4.x 全系（含预发布）。
  const INSIDE = ['0.3.0-0', '0.3.0-alpha.1', '0.3.0-rc.4', '0.3.0-rc.5', '0.3.0', '0.3.0+build.1', '0.3.1-alpha.1', '0.3.1', '0.4.0-alpha.1', '0.4.0-rc.1', '0.4.0', '0.4.9', '0.4.9-alpha.1'];
  const OUTSIDE = ['0.2.3-alpha.3', '0.5.0-0', '0.5.0-alpha.1', '0.5.0', '0.5.1-alpha.1'];
  for (const v of INSIDE) assert.ok(SATISFIES(v), `${v} 必须在声明区间内（实得拒绝；range=${range}）`);
  for (const v of OUTSIDE) assert.equal(SATISFIES(v), false, `${v} 必须在声明区间外（实得放行；range=${range}）`);
  // 上界端点自身必须被拒绝（`<` 为开区间）——防止把上界写成 `<=0.5.0-0`。
  assert.equal(SATISFIES('0.5.0-0'), false, '上界 0.5.0-0 自身必须被拒绝');
  // 1.8.1 起下界 0.3.0-0 覆盖 0.3.0 预发布：alpha/rc 直接放行（无需 allow-version）；0.2.x 线仍被拒绝。
  for (const v of ['0.3.0-alpha.1', '0.3.0-rc.4', '0.3.0-rc.5']) assert.equal(SATISFIES(v), true, `${v} 应满足 >=0.3.0-0（真实 semver 语义）`);
  for (const v of ['0.2.3-alpha.3', '0.2.2-rc.5']) assert.equal(SATISFIES(v), false, `${v} 不满足 >=0.3.0-0（0.2.x 已放弃）`);
  // 陷阱钉子：若把上界写成 `<0.5.0`（无 -0），未实测的 `0.5.0-alpha.1` 会被误放行 ⇒ 必须 `<0.5.0-0`。
  assert.equal(semver.satisfies('0.5.0-alpha.1', '>=0.3.0-0 <0.5.0', { includePrerelease: true }), true,
    '0.5.0-alpha.1 在 <0.5.0 下被判满足 ⇒ <0.5.0 是「看似收紧实则放宽」的陷阱，必须用 <0.5.0-0');
  // 同理 `<0.4.0` 会放行 0.4.0-alpha.1。
  assert.equal(semver.satisfies('0.4.0-alpha.1', '>=0.3.0-0 <0.4.0', { includePrerelease: true }), true,
    '0.4.0-alpha.1 在 <0.4.0 下被判满足 ⇒ <0.4.0 同样会误放行未实测的 0.4.0 线');
  const exec = { agent: h.parent, signal: new AbortController().signal };
  const claim = await h.tools.get('graph_claim_supervisor').execute({}, exec);
  assert.equal(readSupervisorSession(h.root), h.parent.id, JSON.stringify(claim));
  const goal = await makeGoal(h, 'g642 real host dispatch', 'task', true);
  setGoalDescription(h.root, goal, 'Verify the existing plugin dispatch and capture contract on the exact installed host with a deterministic LLM adapter; no external credentials.', 'human:gui');
  transition(h.root, goal, 'ready', { actor: 'human:gui' });
  h.ctx.on('agent/error', (info: any) => console.error('agent-error', info.error?.stack ?? info));
  const dispatched = await h.dispatch(goal, 'g642 deterministic provider compatibility check', { provider: 'fake', model: 'fake-model' });
  assert.ok(dispatched.child_id, JSON.stringify(dispatched));
  const attempt = h.attempts(goal).at(-1);
  assert.ok(attempt?.child_id, JSON.stringify(dispatched));
  await waitFor(() => {
    const d = goalDetail(h.root, goal);
    return d.attempts.at(-1)?.result != null && JSON.stringify(d.results).includes('fake-done');
  });
  const d = goalDetail(h.root, goal);
  assert.ok(JSON.stringify(d).includes('fake-done'));
  console.log(JSON.stringify({ host: expected, claim: 'PASS', dispatch: 'PASS', capture: 'PASS', goal, child: attempt.child_id, workspace: h.ws, llm: 'deterministic in-process adapter; not a commercial provider', result: d.attempts.at(-1)?.result }));
} finally { h.fake.releaseAll(); await h.shutdown(); }
