import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = readFileSync(join(import.meta.dirname, '../../dsh-graph-host/lib/client/plugin.js'), 'utf8');
const helper = source.match(/function isStandalone\(\) \{[\s\S]*?\n    \}/)?.[0];
assert.ok(helper, 'test must use the real shared helper');
const detect = new Function('appCtx', `${helper}; return isStandalone();`);

test('g642 standalone marker never reads uninjected Cordis service properties', () => {
  let reads = 0;
  const strictContext = new Proxy({}, {
    get(_target, key) { reads++; throw new Error(`cannot get property ${String(key)} without inject`); },
  });
  assert.equal(detect(strictContext), false);
  assert.equal(reads, 0, 'even a guarded unknown property read must not occur');
  // The precise previous implementation must be rejected by this same proxy.
  assert.throws(() => new Function('appCtx', 'return appCtx?.standalone === true;')(strictContext), /without inject/);
});

test('g642 only an explicit own true data marker enables standalone semantics', () => {
  for (const ctx of [null, undefined, {}, { standalone: false }, { standalone: 'true' }, Object.create({ standalone: true })]) {
    assert.equal(detect(ctx), false);
  }
  assert.equal(detect({ standalone: true }), true, 'real plain standalone shim remains supported');
  let getterCalls = 0;
  assert.equal(detect({ get standalone() { getterCalls++; throw new Error('not a data marker'); } }), false);
  assert.equal(getterCalls, 0);
});

test('g642 unrelated reflection errors are not silently swallowed', () => {
  const broken = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('reflection failed'); } });
  assert.throws(() => detect(broken), /reflection failed/);
  assert.match(source, /function resolveWorkspaceOfSession\(sessionId\) \{\s*if \(isStandalone\(\)\)/);
});
