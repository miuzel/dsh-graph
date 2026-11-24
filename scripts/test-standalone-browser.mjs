// Explicit browser acceptance probe; not a skipped/optional node:test suite.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startService } from '../core/service/server.ts';
import { makePrivateWorkspace, seedFixtureBoard } from '../core/tests/fixtures/g623-service.ts';
mkdirSync('tmp', { recursive: true });
const ws = makePrivateWorkspace('g635-browser');
seedFixtureBoard(ws.graphRoot);
const svc = await startService({ ...ws, port: 0 });
let browser;
const errors = [], foreign = [];
try {
  browser = await chromium.launchPersistentContext(join(ws.base, 'chrome-profile'), {
    executablePath: process.env.CHROME_BIN || undefined, headless: true, args: ['--no-sandbox'], viewport: { width: 1600, height: 1000 },
  });
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', r => { if (!r.url().startsWith(svc.origin) && !r.url().startsWith('data:')) foreign.push(r.url()); });
  page.on('dialog', dialog => dialog.accept());
  await page.goto(svc.origin);
  await page.getByLabel('本地 Web 凭据').fill(readFileSync(join(ws.stateDir, 'web-login/token'), 'utf8').trim());
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.locator('#goal-g-001').waitFor();
  // Prepare an externally executed goal via the actual Web API, then use the actual UI to approve it.
  for (const to of ['in_progress', 'review']) {
    const r = await page.evaluate(async to => { const r = await fetch('/api/dsh-graph/transition', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal: 'g-001', to, force: true }) }); return { status: r.status, body: await r.json() }; }, to);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  await page.reload();
  await page.locator('#goal-g-001').click();
  const accept = page.getByRole('button', { name: '✅ 接受', exact: true });
  await accept.waitFor();
  await accept.click();
  await page.getByText('状态：已交付', { exact: false }).waitFor();
  await page.locator('span').filter({ hasText: /^✕$/ }).first().click();
  await page.getByRole('button', { name: '📖 使用说明', exact: true }).click();
  await page.getByRole('button', { name: 'Graph 设计', exact: true }).click();
  for (const title of ['状态机（lifecycle）', '主链流程（workflow）', '仓库架构（architecture）']) {
    await page.getByRole('button', { name: title, exact: true }).click();
    await page.frameLocator('iframe').locator('body').waitFor();
  }
  assert.deepEqual(foreign, [], 'Browser must not request external resources');
  assert.deepEqual(errors, [], 'No browser runtime/CSP/network console errors');
  console.log('evidence: suite=g635-browser login=PASS review-open=PASS approval=PASS diagrams=3 external=0 errors=0');
} finally {
  await browser?.close(); await svc.close(); ws.cleanup();
}
