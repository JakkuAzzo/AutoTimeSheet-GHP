// This test writes synthetic records to the dedicated test Worker and D1 database.
// It intentionally cannot target another host. The signing key is supplied locally.
const { createServer } = require('node:http');
const { resolve, extname } = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const crypto = require('node:crypto');
if (process.env.GMT_TASK_HOSTED_SYNTHETIC !== 'yes' || !process.env.GMT_TASK_TEST_KEY) {
  throw new Error('Set GMT_TASK_HOSTED_SYNTHETIC=yes and GMT_TASK_TEST_KEY to the isolated test signing key.');
}
const { chromium } = require('playwright');
const worker = 'https://gmt-tasks-synthetic-20261210.raspy-breeze-e230.workers.dev';
const key = readFileSync(process.env.GMT_TASK_TEST_KEY);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const header = encode({ alg: 'RS256', kid: 'gmt-synthetic-test-key' });
const payload = encode({
  tid: 'gmt-synthetic-tenant', aud: 'gmt-synthetic-audience',
  iss: 'https://login.microsoftonline.com/gmt-synthetic-tenant/v2.0',
  exp: Math.floor(Date.now() / 1000) + 300, oid: 'synthetic-creator',
  preferred_username: 'creator@example.test', name: 'Creator'
});
const token = `${header}.${payload}.${crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), key).toString('base64url')}`;

(async () => {
  const root = process.cwd();
  const title = `Hosted browser synthetic ${Date.now()}`;
  const server = createServer((req, res) => {
    let path = new URL(req.url, 'http://localhost').pathname;
    if (path.endsWith('/')) path += 'index.html';
    const file = resolve(root, '.' + path);
    if (!file.startsWith(root + '/') || !existsSync(file)) return res.writeHead(404).end();
    res.setHeader('content-type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(file)] || 'application/octet-stream');
    res.end(readFileSync(file));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  let browser;
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true, executablePath: process.env.GMT_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    await page.addInitScript(value => {
      localStorage.setItem('gmt.portal.profile.v1', JSON.stringify({ name: 'Creator', username: 'creator@example.test' }));
      window.GMT_PORTAL_AUTH = { acquireToken: async () => value };
    }, token);
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await page.route('**/auth.js?*', route => route.fulfill({ contentType: 'application/javascript', body: "document.addEventListener('DOMContentLoaded',()=>document.querySelector('main').hidden=false)" }));
    await page.route('**/config.js', route => route.fulfill({ contentType: 'application/javascript', body: "window.GMT_APP_CONFIG={portalApiEndpoint:'https://synthetic-api.invalid',portalApiScopes:['synthetic']};" }));
    await page.route('https://synthetic-api.invalid/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const headers = { ...request.headers() };
      delete headers.origin;
      const options = { method: request.method(), headers };
      if (!['GET', 'HEAD'].includes(request.method()) && request.postDataBuffer()) options.body = request.postDataBuffer();
      const reply = await fetch(worker + url.pathname + url.search, options);
      await route.fulfill({ status: reply.status, headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'content-type': reply.headers.get('content-type') || 'application/octet-stream' }, body: Buffer.from(await reply.arrayBuffer()) });
    });
    await page.goto(origin + '/tasks/');
    await page.locator('#task-submit').waitFor({ state: 'visible' });
    await page.locator('#task-title').fill(title);
    await page.locator('#task-body').fill('Hosted browser synthetic body');
    await page.locator('#task-assignee').selectOption('assignee@example.test');
    await page.locator('#task-submit').click();
    await page.locator('#task-form-status').filter({ hasText: 'Task saved in the portal' }).waitFor();
    let card = page.locator('#task-board .task-card').filter({ hasText: title });
    await card.waitFor();
    await card.getByLabel('Task progress').selectOption('in_progress');
    await card.getByRole('button', { name: 'Update progress' }).click();
    card = page.locator('#task-board .task-card').filter({ hasText: title });
    await card.getByText('Progress: In progress').waitFor();
    await card.getByLabel('Change assignee').selectOption('other@example.test');
    await card.getByRole('button', { name: 'Update assignee' }).click();
    card = page.locator('#task-board .task-card').filter({ hasText: title });
    await card.getByText(/other@example.test/).first().waitFor();
    // The dedicated database must contain the synthetic owned timesheet fixture.
    await card.getByLabel('Record type to add').selectOption('timesheets');
    await card.getByRole('button', { name: 'Browse records for task' }).click();
    await card.getByRole('button', { name: /Link Timesheet/ }).first().click();
    await card.getByRole('status').filter({ hasText: 'Record linked' }).waitFor();
    console.log(JSON.stringify({ result: 'PASS', title, checks: ['real page and API client', 'synthetic hosted Worker and D1', 'create', 'progress', 'reassignment', 'synthetic timesheet link'] }));
  } finally {
    if (browser) await browser.close();
    await new Promise(done => server.close(done));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
