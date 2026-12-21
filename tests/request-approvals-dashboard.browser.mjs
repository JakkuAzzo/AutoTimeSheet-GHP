import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://local.test').pathname;
  const allowed = { '/portal/': 'portal/index.html', '/portal-api.js': 'portal-api.js', '/portal/request-approvals.js': 'portal/request-approvals.js', '/portal/widgets/dashboard-tabs.js':'portal/widgets/dashboard-tabs.js', '/portal.css': 'portal.css', '/styles.css': 'styles.css' };
  if (path === '/config.js') { response.writeHead(200, { 'content-type':'text/javascript' }); response.end('window.GMT_APP_CONFIG={portalApiEndpoint:"https://synthetic.example.test",portalApiScopes:[]};'); return; }
  if (allowed[path]) { response.writeHead(200, { 'content-type': path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' }); response.end(readFileSync(resolve(root, allowed[path]))); return; }
  if (path.endsWith('.js')) { response.writeHead(200, { 'content-type':'text/javascript' }); response.end(''); return; }
  response.writeHead(404); response.end();
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const browser = await chromium.launch({ headless:true, ...(existsSync(chrome) ? { executablePath:chrome } : {}) });
try {
  const page = await browser.newPage({ viewport:{ width:390, height:844 } });
  await page.addInitScript(() => {
    window.__requests = [];
    window.fetch = async (url, options = {}) => {
      const parsed = new URL(url, location.href);
      if (parsed.origin !== 'https://synthetic.example.test') throw new Error('Unexpected network request');
      window.__requests.push({ path:parsed.pathname, method:options.method, body:options.body ? JSON.parse(options.body) : null });
      let result;
      if (parsed.pathname === '/api/access') result = { canReviewRequests:true };
      else if (parsed.pathname === '/api/request-approvals') result = { decisionsEnabled:true, nextCursor:null, requests:[{ recordId:'calendar-test', kind:'calendar', classification:'time_off', title:'Synthetic holiday', employeeName:'Example employee', date:'2099-01-01', updatedAt:'2026-01-01T00:00:00.000Z', version:'b'.repeat(64) }] };
      else if (parsed.pathname === '/api/request-approvals/calendar-test/decision') result = { ok:true, status:'Approved', calendarSync:'not-configured' };
      else throw new Error('Unexpected API path');
      return new Response(JSON.stringify(result), { status:200, headers:{ 'content-type':'application/json' } });
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/portal/`, { waitUntil:'load' });
  await page.locator('main').evaluate(element => { element.hidden = false; });
  await page.getByRole('tab', {name:'My work'}).click();
  await page.locator('[data-request-card]').waitFor();
  assert.match(await page.locator('[data-request-approval-list]').innerText(), /Synthetic holiday/);
  assert.match(await page.locator('[data-request-approval-status]').innerText(), /Outlook calendar publication is not connected/i);
  await page.locator('[data-request-note]').fill('Reviewed');
  await page.locator('[data-request-decision="approve"]').click();
  await page.getByText(/Decision is final in the portal/).waitFor();
  const decision = await page.evaluate(() => window.__requests.find(item => item.method === 'POST'));
  assert.equal(decision.path, '/api/request-approvals/calendar-test/decision');
  assert.equal(decision.body.decision, 'approve');
  assert.equal(decision.body.note, 'Reviewed');
  assert.equal(decision.body.version, 'b'.repeat(64));
  console.log('Dashboard page and protected approval API client: PASS');
} finally { await browser.close(); await new Promise(resolveClose => server.close(resolveClose)); }
