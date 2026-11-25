import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { startService } from '../service/server.ts';
import { openBoard } from '../service/browser.ts';
import { runServeCommand } from '../service/serve.ts';
import { probeWorkspaceWebService } from '../service/stdio-mcp.ts';
import { readBrowserEndpoint, issueBrowserLink } from '../service/bootstrap.ts';
import { makePrivateWorkspace, seedFixtureBoard, rawRequest } from './fixtures/g623-service.ts';

test('g636 readiness fails closed before issuance or browser launch for missing/corrupt/stale/foreign endpoint', async () => {
  const ws = makePrivateWorkspace('g636-readiness'); seedFixtureBoard(ws.graphRoot);
  mkdirSync(ws.stateDir,{recursive:true,mode:0o700});
  const endpoint = join(ws.stateDir, 'browser-endpoint.json'), ticket = join(ws.stateDir, 'browser-ticket.json');
  let launches = 0;
  const spy = mock.method(childProcess, 'spawn', () => { launches++; throw new Error('unexpected browser launch'); });
  syncBuiltinESMExports();
  const reject = async (label: string, expectedRoot?: string) => {
    writeFileSync(ticket, 'unchanged-existing-ticket', {mode:0o600});
    await assert.rejects(openBoard(ws.stateDir, expectedRoot), {code:'E_WEB_NOT_RUNNING'}, label);
    const messages: string[] = [];
    assert.equal(await runServeCommand(['open','--state-dir',ws.stateDir], {out:x=>messages.push(x),err:x=>messages.push(x)}),1,label);
    assert.match(messages.join(''), /E_WEB_NOT_RUNNING/); assert.match(messages.join(''), /服务未运行/);
    assert.match(messages.join(''), /goal-graph mcp/); assert.match(messages.join(''), /goal-graph serve/);
    assert.doesNotMatch(messages.join(''), /ENOENT|token=|PRIVATE_SENTINEL/);
    assert.equal(readFileSync(ticket,'utf8'),'unchanged-existing-ticket',label+' must not issue');
    assert.equal(launches,0,label+' must not launch');
    unlinkSync(ticket);
  };
  try {
    assert.equal(existsSync(endpoint),false); await reject('no endpoint');
    for (const data of ['broken PRIVATE_SENTINEL', 'null', JSON.stringify({origin:'http://evil.invalid/PRIVATE_SENTINEL',instance:'a'.repeat(64),workspace:'b'.repeat(64)})]) {
      writeFileSync(endpoint,data); await reject('corrupt endpoint');
    }
    const svc = await startService({...ws,port:0});
    const own = readBrowserEndpoint(ws.stateDir);
    await svc.close(); await reject('stale endpoint');
    const paths: string[] = [];
    const unrelated = createServer((req,res)=>{paths.push(req.url!);res.writeHead(200,{'content-type':'text/html'});res.end('<html>unrelated service</html>');});
    await new Promise<void>(resolve=>unrelated.listen(0,'127.0.0.1',resolve));
    const port = (unrelated.address() as any).port;
    try {
      assert.equal(await probeWorkspaceWebService(port),true,'legacy liveness alone is insufficient');
      writeFileSync(endpoint,JSON.stringify({...own,origin:`http://127.0.0.1:${port}`}));
      await reject('unrelated service');
      assert.deepEqual(paths.slice(1),['/auth/bootstrap/status','/auth/bootstrap/status']);
    } finally {await new Promise<void>(resolve=>unrelated.close(()=>resolve()));}
    const live = await startService({...ws,port:0});
    try {
      const active = readBrowserEndpoint(ws.stateDir);
      writeFileSync(endpoint,JSON.stringify({...active,instance:[active.instance]})); await reject('malformed typed instance');
      for (const key of ['instance','workspace'] as const) {
        writeFileSync(endpoint,JSON.stringify({...active,[key]:'0'.repeat(64)})); await reject(key+' mismatch');
      }
      writeFileSync(endpoint,JSON.stringify(active));
      writeFileSync(ticket,'unchanged-existing-ticket');
      await assert.rejects(openBoard(ws.stateDir,ws.graphRoot+'-other'),{code:'E_WEB_NOT_RUNNING'});
      assert.equal(readFileSync(ticket,'utf8'),'unchanged-existing-ticket'); assert.equal(launches,0);
      assert.equal(await probeWorkspaceWebService(live.port,500,active),true,'same live workspace and instance accepted');
      assert.throws(()=>issueBrowserLink(ws.stateDir,Date.now(),{...active,instance:'f'.repeat(64)}),{code:'E_WEB_NOT_RUNNING'},'endpoint changed between probe and issue');
      assert.equal(readFileSync(ticket,'utf8'),'unchanged-existing-ticket');
      const r=await rawRequest({port:live.port,path:'/auth/bootstrap/status?token=forbidden',headers:{host:`127.0.0.1:${live.port}`,'x-goal-graph-instance':active.instance,'x-goal-graph-workspace':active.workspace}});
      assert.equal(r.status,401); assert.equal(r.headers['set-cookie'],undefined);
    } finally {await live.close();}
  } finally {spy.mock.restore();syncBuiltinESMExports();ws.cleanup();}
});
