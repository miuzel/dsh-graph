/** Real installed host contract smoke; only the LLM transport is deterministic.
 * Run with G505_HOST_STACK_DIR, DSH_HOME and TMPDIR pointing inside a private tmp.
 * Example: node scripts/verify-g642-host.ts 0.2.3-alpha.2
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { makeRealHost, makeGoal } from '../core/tests/_g610-real-host.ts';
import { initServiceInstances } from '../core/tests/_host-stack.ts';
import { transition, setGoalDescription, readSupervisorSession, goalDetail } from '../core/ops.ts';
const expected = process.argv[2];
assert.ok(['0.2.2-rc.5', '0.2.3-alpha.2', '0.2.3-alpha.3'].includes(expected));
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
  for (const v of ['0.2.2-rc.5', '0.2.3-alpha.2', '0.2.3-alpha.3']) assert.ok(semver.satisfies(v, range, { includePrerelease: true }));
  // g-664：上界抬到 `0.3.1-0` 后 `0.2.4-0` 已落在区间内，反例改为区间外的 `0.3.1-0` / `0.3.1`。
  for (const v of ['0.2.2-rc.3', '0.2.2-rc.4', '0.3.1-0', '0.3.1']) assert.equal(semver.satisfies(v, range, { includePrerelease: true }), false);
  // 正向：0.3.0 线必须被放行（F1 修复后实测的宿主），且 `0.2.4-0` 仍是区间内版本。
  for (const v of ['0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0', '0.2.4-0']) assert.ok(semver.satisfies(v, range, { includePrerelease: true }), v);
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
