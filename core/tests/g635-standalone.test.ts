import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { startService } from '../service/server.ts';
import { goalDetail, transition, setCriteria } from '../ops.ts';
import { makePrivateWorkspace, seedFixtureBoard, rawRequest, snapshotTree, diffTrees } from './fixtures/g623-service.ts';

test('g-635 human credential and MCP credential cannot exchange write or approval authority', async () => {
  const ws = makePrivateWorkspace('g635');
  seedFixtureBoard(ws.graphRoot);
  const svc = await startService({ ...ws, port: 0, allowWrite: true });
  const host = `127.0.0.1:${svc.port}`, origin = `http://${host}`;
  const token = svc.credentials.read();
  const humanToken = readFileSync(join(ws.stateDir, 'web-login/token'), 'utf8').trim();
  const request = (path: string, method = 'GET', body?: any, headers: Record<string,string> = {}) => rawRequest({ port: svc.port, path, method,
    headers: { host, origin, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    assert.notEqual(token, humanToken);
    assert.equal(statSync(join(ws.stateDir, 'web-login/token')).mode & 0o777, 0o600);
    const login = await request('/api/session', 'POST', { token });
    assert.equal(login.status, 200);
    const readCookie = String(login.headers['set-cookie']).split(';')[0];
    assert.equal((await request('/api/dsh-graph', 'GET', undefined, { cookie: readCookie })).status, 200);
    const before = snapshotTree(ws.graphRoot);
    for (const path of ['/api/dsh-graph/create-goal', '/api/dsh-graph/accept', '/api/dsh-graph/resolve-accept']) {
      for (const headers of [{ cookie: readCookie }, { authorization: `Bearer ${token}` }, {}]) {
        const r = await request(path, 'POST', { title: 'injected', goal: 'g-1', token, actor: 'human:web', role: 'human', verdict: 'accept' }, headers);
        assert.ok(r.status === 401 || r.status === 403, `${path} ${r.status}`);
      }
    }
    assert.deepEqual(diffTrees(before, snapshotTree(ws.graphRoot)), []);
    const humanLogin = await request('/api/session', 'POST', { token: humanToken });
    assert.equal(humanLogin.status, 200);
    assert.match(String(humanLogin.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
    const cookie = String(humanLogin.headers['set-cookie']).split(';')[0];
    for (const badOrigin of ['', 'http://evil.invalid', `http://localhost:${svc.port}`]) {
      assert.equal((await request('/api/dsh-graph/create-goal', 'POST', { title: 'bad' }, { cookie, origin: badOrigin })).status, 403);
    }
    const created = await request('/api/dsh-graph/create-goal', 'POST', { title: 'Web created', actor: 'agent:spoof' }, { cookie });
    assert.equal(created.status, 200, created.body);
    const goal = JSON.parse(created.body).goal;
    assert.equal(goalDetail(ws.graphRoot, goal).meta.title, 'Web created');
    const events = readFileSync(join(ws.graphRoot, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x));
    assert.equal(events.find(e => e.goal === goal && e.event === 'goal.created').actor, 'human:web');
    svc.rotateToken();
    assert.equal((await request('/api/dsh-graph', 'GET', undefined, { cookie })).status, 401);
  } finally { await svc.close(); ws.cleanup(); }
});

test('g-635 human Web CRUD and delivery approval reuse core operations', async () => {
  const ws = makePrivateWorkspace('g635-crud'); seedFixtureBoard(ws.graphRoot);
  const svc = await startService({ ...ws, port: 0 });
  const host = `127.0.0.1:${svc.port}`, origin = `http://${host}`;
  const raw = (path: string, method: string, body?: any, cookie = '') => rawRequest({ port: svc.port, path, method,
    headers: { host, origin, cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const login = await raw('/api/session', 'POST', { token: readFileSync(join(ws.stateDir, 'web-login/token'), 'utf8').trim() });
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const post = async (path: string, body: any) => { const r = await raw('/api/dsh-graph'+path, 'POST', body, cookie); assert.equal(r.status, 200, `${path}: ${r.body}`); return JSON.parse(r.body); };
    await post('/create-version', { slug: 'v635', name: 'Standalone' });
    const {goal} = await post('/create-goal', { title: 'Manual goal', version: 'v635' });
    await post('/set-description', { goal, description: 'Edited description' });
    await post('/set-criteria', { goal, items: ['Verified criterion'], force: true });
    await post('/set-goal-tags', { goal, tags: ['web'], force: true });
    await post('/set-goal-budget', { goal, budget_seconds: 600 });
    await post('/rename-goal', { goal, title: 'Renamed manual goal' });
    const shared = await post('/create-shared-card', { title: 'Shared context' });
    await post('/attach-shared-card', { goal, card: shared.card });
    await post('/unreference-shared-card', { goal, card: shared.card });
    await post('/delete-shared-card', { card: shared.card });
    const memory = await post('/memory/add', { text: 'Web memory', kind: 'project' });
    await post('/memory/delete', { id: memory.id });
    await post('/move-goal', { goal, to: 'standalone' });
    await post('/archive', { goal }); await post('/unarchive', { goal });
    await post('/settings', { modules: { memory: true } });
    const detail = goalDetail(ws.graphRoot, goal);
    assert.equal(detail.meta.title, 'Renamed manual goal');
    assert.equal(detail.meta.task_budget_seconds, 600); assert.deepEqual(detail.meta.tags, ['web']);
    // External execution reaches review; only the separately authenticated browser approves delivery.
    setCriteria(ws.graphRoot, goal, ['Verified criterion'], 'human:test');
    transition(ws.graphRoot, goal, 'in_progress', { force: true, actor: 'human:test' });
    transition(ws.graphRoot, goal, 'review', { actor: 'human:test' });
    await post('/accept', { goal });
    assert.equal(goalDetail(ws.graphRoot, goal).meta.status, 'delivered');
    const events = readFileSync(join(ws.graphRoot, 'events.jsonl'), 'utf8').trim().split('\n').map(s=>JSON.parse(s));
    assert.equal(events.findLast(e=>e.goal===goal && e.event==='review.passed').actor, 'human:web');
    assert.equal((await raw('/api/dsh-graph/help/catalog','GET',undefined,cookie)).status,200);
  } finally { await svc.close(); ws.cleanup(); }
});

test('g-635 actual plugin bundle degrades immutable standalone host capabilities without running session hooks', () => {
  let plugin: any;
  const React = { Component: class {}, createElement: (...args: any[]) => args };
  runInNewContext(readFileSync('dist/lib/client.js', 'utf8'), { window: { __ModuleLoader__: { load({factory}: any) {
    plugin = factory((name: string) => { if (name === 'react') return React; if (name === 'react-dom') return {}; throw new Error('optional'); });
  } } }, console });
  plugin.apply({ standalone: true, sessions: null, get: () => undefined, inject: () => {}, slots: { inject: () => {}, register: () => {} } });
  assert.equal(plugin.__test.LiveStrip({ childId: 'missing' }), null);
  assert.equal(plugin.__test.SessionPanel({ childId: 'missing' }), null);
});

test('g-635 same-origin built plugin assets, no secrets, and thin shell', async () => {
  const ws = makePrivateWorkspace('g635-assets');
  seedFixtureBoard(ws.graphRoot);
  const svc = await startService({ ...ws, port: 0 });
  try {
    const request = (path: string) => rawRequest({ port: svc.port, path, headers: { host: `127.0.0.1:${svc.port}` } });
    const page = await request('/');
    assert.match(page.body, /src="\/lib\/client.js"/);
    assert.match(page.body, /src="\/lib\/standalone.js"/);
    assert.ok(!page.body.includes('goal-list'), 'No second board implementation');
    assert.match(String(page.headers['content-security-policy']), /script-src 'self'/);
    const webToken = readFileSync(join(ws.stateDir, 'web-login/token'), 'utf8').trim();
    for (const path of ['/lib/client.js', '/lib/client.css', '/lib/standalone.js', '/api/dsh-graph/diagram/design-philosophy.architecture.html']) {
      const r = await request(path);
      assert.equal(r.status, 200, path);
      assert.ok(!r.body.includes(webToken));
      assert.ok(!r.body.includes(svc.credentials.read()));
    }
    assert.equal((await request('/lib/../token')).status, 404);
    assert.equal((await request('/diagrams/%2e%2e/token')).status, 404);
  } finally { await svc.close(); ws.cleanup(); }
});
