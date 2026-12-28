import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
};

const server = createServer((request, response) => {
  const url = new URL(request.url || '/', 'http://127.0.0.1');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (_) {
    response.writeHead(400).end('Bad path');
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  const file = resolve(repoRoot, `.${pathname}`);
  if (!file.startsWith(repoRoot + sep) && file !== repoRoot) {
    response.writeHead(403).end('Forbidden');
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end('Not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': mimeTypes[extname(file)] || 'application/octet-stream' });
  response.end(readFileSync(file));
});

await new Promise((resolveListen, rejectListen) => {
  server.once('error', rejectListen);
  server.listen(0, '127.0.0.1', resolveListen);
});

const address = server.address();
const origin = `http://127.0.0.1:${address.port}`;
const apiOrigin = `${origin}/mock-api`;
const browser = await chromium.launch({ headless: true, ...(existsSync(chromePath) ? { executablePath: chromePath } : {}) });
const pages = [];

async function openRoute(path, options = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  pages.push(page);
  let accessCalls = 0;
  const historyKinds = [];
  const historyRequests = [];
  let historyFailuresRemaining = options.historyFailureCount || 0;
  let releaseAccess;
  const accessGate = options.holdAccess ? new Promise((resolveAccess) => { releaseAccess = resolveAccess; }) : null;
  await page.route(`${apiOrigin}/api/access`, async (route) => {
    accessCalls += 1;
    if (options.accessFailure && accessCalls === 1) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic access outage' }) });
      return;
    }
    if (accessGate) await accessGate;
    else if (options.accessDelayMs) await new Promise((resolveDelay) => setTimeout(resolveDelay, options.accessDelayMs));
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(options.access || {}) });
  });
  await page.route(`${apiOrigin}/api/history**`, async (route) => {
    const url = new URL(route.request().url());
    historyKinds.push(url.searchParams.get('kind') || 'all');
    historyRequests.push({ kind: url.searchParams.get('kind') || 'all', limit: url.searchParams.get('limit') });
    if (options.historyFailure || historyFailuresRemaining > 0) {
      if (historyFailuresRemaining > 0) historyFailuresRemaining -= 1;
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic history outage' }) });
      return;
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ records: options.historyRecords || [] }) });
  });
  await page.route('**/config.js**', async (route) => {
    await route.fulfill({
      contentType: 'application/javascript',
      body: `window.GMT_APP_CONFIG = { portalApiEndpoint: ${JSON.stringify(apiOrigin)}, entraSpaAuth: { enabled: false } };`
    });
  });
  await page.goto(`${origin}${path}`, { waitUntil: 'load' });
  await page.waitForFunction(() => {
    const main = document.querySelector('main');
    return main && !main.hidden;
  });
  return { page, accessCalls: () => accessCalls, historyKinds: () => historyKinds.slice(), historyRequests: () => historyRequests.slice(), releaseAccess: () => releaseAccess && releaseAccess() };
}

async function assertInternalLinksResolve(page) {
  const links = await page.locator('a[href]').evaluateAll((anchors) => anchors.map((anchor) => anchor.href));
  for (const href of links) {
    const url = new URL(href);
    if (url.origin !== origin || (url.pathname === new URL(page.url()).pathname && url.hash)) continue;
    const response = await page.request.get(url.href);
    assert.ok(response.status() < 400, `${href} should resolve locally, received ${response.status()}`);
  }
}

try {
  const employee = { isAdmin: false, isHrAdmin: false, isXeroAdmin: false, isOperationsAdmin: false, isJobCardAdmin: false };
  for (const [role, access] of [
    ['employee', employee],
    ['HR', { ...employee, isHrAdmin: true }],
    ['HR and job-card admin', { ...employee, isHrAdmin: true, isJobCardAdmin: true }],
    ['operations admin', { ...employee, isOperationsAdmin: true }],
    ['admin', { ...employee, isAdmin: true }]
  ]) {
    const { page } = await openRoute('/tools/', { access });
    await page.locator('[data-tools-access-status]').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('[data-tool-card="tasks"]').isVisible(), true, `${role} should see Tasks`);
    await page.locator('[data-tool-card="tasks"]').click();
    assert.equal(await page.locator('[data-preview-open]').getAttribute('href'), '../tasks/');
    await page.locator('[data-preview-open]').click();
    await page.waitForURL('**/tasks/');
    await page.locator('#task-form').waitFor({ state: 'visible' });
  }
  const outage = await openRoute('/tools/', { access: employee, accessFailure: true });
  await outage.page.getByRole('alert').waitFor();
  assert.equal(await outage.page.locator('[data-tool-card="tasks"]').isVisible(), true, 'Tasks should remain visible during an access-check outage');
  assert.equal(await outage.page.locator('[data-tool-card="estimates"]').isVisible(), false, 'restricted tools should remain hidden during an access-check outage');
  console.log('Tasks tool navigation across roles and access-check outage: PASS');
} finally {
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
