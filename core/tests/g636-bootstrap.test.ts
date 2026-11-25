import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startService } from '../service/server.ts';
import { issueBrowserLink, BOOTSTRAP_TTL_MS } from '../service/bootstrap.ts';
import { browserCommand } from '../service/browser.ts';
import { ensureWorkspaceWebService } from '../service/stdio-mcp.ts';
import { parseArgs } from '../cli/args.ts';
import { parseServeArgs, runServeCommand, runServe, initService } from '../service/serve.ts';
import { makePrivateWorkspace, seedFixtureBoard, rawRequest } from './fixtures/g623-service.ts';

test('g636 bootstrap consumes once, redirects cleanly, grants only human Web session', async () => {
  const ws = makePrivateWorkspace('g636'); seedFixtureBoard(ws.graphRoot);
  const svc = await startService({ ...ws, port: 0 });
  const host = `127.0.0.1:${svc.port}`, origin = `http://${host}`;
  const req = (path: string, method = 'GET', cookie = '', body?: object) => rawRequest({ port: svc.port, path, method,
    headers: { host, origin, cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const path = (url: string) => { const u = new URL(url); return u.pathname + u.search; };
  const deny = async (p: string, method = 'GET') => { const r = await req(p, method); assert.equal(r.status, 401); assert.equal(r.headers['set-cookie'], undefined); assert.equal(r.headers['cache-control'], 'no-store'); assert.equal(r.headers['referrer-policy'], 'no-referrer'); };
  try {
    let link = issueBrowserLink(ws.stateDir);
    assert.ok(!link.includes(svc.credentials.read()));
    assert.ok(!link.includes(readFileSync(join(ws.stateDir, 'web-login/token'), 'utf8').trim()));
    await deny(path(link).replace(/.$/, 'z'));
    await deny(path(link).slice(0, -1) + (link.endsWith('a') ? 'b' : 'a'));
    await deny(path(link), 'POST');
    await deny(path(link) + '&token=duplicate');
    const results = await Promise.all(Array.from({length: 8}, () => req(path(link))));
    assert.equal(results.filter(r => r.status === 302).length, 1);
    for (const r of results.filter(r => r.status !== 302)) assert.equal(r.headers['set-cookie'], undefined);
    const success = results.find(r => r.status === 302)!;
    assert.equal(success.headers.location, '/');
    assert.equal(success.headers['cache-control'], 'no-store'); assert.equal(success.headers['referrer-policy'], 'no-referrer');
    assert.match(String(success.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
    const cookie = String(success.headers['set-cookie']).split(';')[0];
    assert.equal((await req('/api/session', 'GET', cookie)).status, 200);
    assert.equal(JSON.parse((await req('/api/session', 'GET', cookie)).body).authenticated, true);
    assert.equal((await req('/api/dsh-graph/create-goal', 'POST', cookie, { title: 'bootstrap human' })).status, 200);
    await deny(path(link));
    link = issueBrowserLink(ws.stateDir, Date.now() - BOOTSTRAP_TTL_MS - 1); await deny(path(link));
    for (const secret of [svc.credentials.read(), readFileSync(join(ws.stateDir, 'web-login/token'), 'utf8').trim()]) await deny('/auth/bootstrap?token=' + secret);
    link = issueBrowserLink(ws.stateDir); const token = new URL(link).searchParams.get('token');
    for (const p of ['/api/session', '/api/dsh-graph', '/mcp']) {
      for (const key of ['token', 'access_token', 'api_key', 'api-key', 'authorization', 'TOKEN']) {
        const r = await req(p + '?' + key + '=' + token, p === '/mcp' ? 'POST' : 'GET', cookie);
        assert.equal(r.status, 401, `${p} ${key}`); assert.equal(r.headers['set-cookie'], undefined);
      }
    }
    for (const p of ['/api/session?view=compact', '/api/dsh-graph?view=compact']) assert.equal((await req(p, 'GET', cookie)).status, 200);
    const mcpCookie = await req('/mcp', 'POST', cookie, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(mcpCookie.status, 401, 'human Web cookie never authenticates MCP');
    await svc.close();
    const restarted = await startService({ ...ws, port: 0 });
    try { const u = new URL(link); const r = await rawRequest({port: restarted.port, path: path(link), headers: {host: `127.0.0.1:${restarted.port}`} }); assert.equal(r.status, 401); assert.equal(r.headers['set-cookie'], undefined); }
    finally { await restarted.close(); }
  } finally { await svc.close(); ws.cleanup(); }
});

test('g636 open command launches locally without outputting credentials', async () => {
  const ws = makePrivateWorkspace('g636-command'); seedFixtureBoard(ws.graphRoot);
  const audit: string[] = [];
  const svc = await startService({ ...ws, port: 0, audit: line => audit.push(line) });
  const launcherDir = join(ws.stateDir, 'launchers'); mkdirSync(launcherDir);
  const resultFile = join(launcherDir, 'result');
  const script = `#!/usr/bin/env node\nconst url = process.argv.at(-1); const r = await fetch(url, {redirect:'manual'}); const cookie = r.headers.get('set-cookie'); const clean = new URL(r.headers.get('location'), url); const s = await fetch(new URL('/api/session',clean), {headers:{cookie}}); const {writeFileSync} = await import('node:fs'); writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({status:r.status,clean:clean.href,authenticated:(await s.json()).authenticated}));\n`;
  const probe = join(launcherDir, 'probe.mjs'); writeFileSync(probe, script);
  for (const name of ['cmd.exe', 'open', 'xdg-open']) writeFileSync(join(launcherDir, name), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(probe)} "$@"\n`, {mode: 0o700});
  const oldPath = process.env.PATH; process.env.PATH = launcherDir + ':' + oldPath;
  const output: string[] = [];
  try {
    const exit = await runServeCommand(['open', '--state-dir', ws.stateDir], {out: x => output.push(x), err: x => output.push(x)});
    assert.equal(exit, 0, output.join(''));
    assert.deepEqual(JSON.parse(readFileSync(resultFile, 'utf8')), {status:302,clean:svc.origin+'/',authenticated:true});
    for (const secret of [svc.credentials.read(), readFileSync(join(ws.stateDir, 'web-login/token'),'utf8').trim()]) {
      assert.ok(!output.join('').includes(secret)); assert.ok(!audit.join('').includes(secret));
    }
    assert.ok(!output.join('').includes('/auth/bootstrap?token='));
    await svc.close();
    const args = parseServeArgs(['init', '--root', ws.graphRoot, '--workspace', ws.executionWorkspace, '--state-dir', ws.stateDir]);
    initService(args);
    const serving = await runServe({...args, action:'serve', open:true}, {out:x=>output.push(x),err:x=>output.push(x),signal:new AbortController().signal});
    try {
      assert.equal(serving.exitCode, 0);
      assert.deepEqual(JSON.parse(readFileSync(resultFile,'utf8')), {status:302,clean:serving.service!.origin+'/',authenticated:true});
      assert.ok(!output.join('').includes('/auth/bootstrap?token='));
      assert.ok(!output.join('').includes(serving.service!.credentials.read()));
    } finally { await serving.service?.close(); }
    const auto = await ensureWorkspaceWebService({graphRoot:ws.graphRoot,stateDir:ws.stateDir});
    try {
      assert.equal(await runServeCommand(['open','--root',ws.graphRoot,'--state-dir',ws.stateDir],{out:x=>output.push(x),err:x=>output.push(x)}),0);
      assert.deepEqual(JSON.parse(readFileSync(resultFile,'utf8')), {status:302,clean:auto.runtime.origin+'/',authenticated:true});
    } finally { await auto.stop(); }
  } finally { process.env.PATH = oldPath; await svc.close(); ws.cleanup(); }
});

test('g636 browser platform selection and unified CLI entries', () => {
  const url = 'http://127.0.0.1:12345/auth/bootstrap?token=' + 'a'.repeat(64);
  assert.deepEqual(browserCommand(url, 'linux', false), ['xdg-open', [url]]);
  assert.deepEqual(browserCommand(url, 'darwin', false), ['open', [url]]);
  for (const platform of ['win32', 'linux'] as const) assert.deepEqual(browserCommand(url, platform, true), ['cmd.exe', ['/d', '/c', 'start', '', url]]);
  const a = parseArgs(['open', '--state-dir', '/private']); assert.equal(a.error, null); assert.equal(a.args?.command, 'open');
  assert.equal(parseServeArgs(a.args!.serveArgv!).action, 'open');
  assert.equal(parseServeArgs(['--root', '/board', '--workspace', '/ws', '--open']).open, true);
});
