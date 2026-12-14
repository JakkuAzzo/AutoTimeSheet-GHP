import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
const { chromium } = createRequire(new URL('../package.json', import.meta.url))('playwright');
const auth = readFileSync(new URL('../portal/auth.js', import.meta.url), 'utf8');
const server = createServer((req, res) => {
  if (req.url === '/auth.js') { res.writeHead(200, {'content-type':'text/javascript'}); res.end(auth); return; }
  res.writeHead(200, {'content-type':'text/html'});
  res.end(`<!doctype html><html class="portal-dashboard-document"><head><script>window.GMT_APP_CONFIG={entraSpaAuth:{enabled:true,tenantId:'tenant-1',clientId:'client-1',redirectPath:'/portal/'},timesheetHistoryScopes:[]};window.GMT_PORTAL_CALENDAR_READY=new Promise(()=>{});window.GMT_PORTAL_DASHBOARD_READY=new Promise(()=>{});</script><script defer src="/auth.js"></script></head><body><header><nav class="header-actions"></nav></header><main hidden>Protected dashboard <span>Calendar loading…</span></main></body></html>`);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const chromePath='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser=await chromium.launch({headless:true,...(existsSync(chromePath)?{executablePath:chromePath}:{})});
try {
  const page=await browser.newPage();
  await page.route('https://cdn.jsdelivr.net/npm/@azure/msal-browser@4.25.1/lib/msal-browser.min.js',route=>route.fulfill({contentType:'text/javascript',body:`window.msal={PublicClientApplication:class {async initialize(){} async handleRedirectPromise(){return {account:{homeAccountId:'acct',username:'test@example.com',tenantId:'tenant-1',idTokenClaims:{}},idToken:'token'}} setActiveAccount(){} getActiveAccount(){return null} async acquireTokenSilent(){return {idToken:'token'}}}}`}));
  await page.goto(`http://127.0.0.1:${server.address().port}/portal/`,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.GMT_PORTAL_AUTH && document.documentElement.dataset.gmtAuthenticated==='true',null,{timeout:3000});
  assert.equal(await page.locator('main').isVisible(),true,'authenticated dashboard should open while independent data loads');
  assert.match(await page.locator('main').innerText(),/Calendar loading/);
  const denied=await browser.newPage();
  await denied.route('https://cdn.jsdelivr.net/npm/@azure/msal-browser@4.25.1/lib/msal-browser.min.js',route=>route.fulfill({contentType:'text/javascript',body:`window.msal={PublicClientApplication:class {async initialize(){} async handleRedirectPromise(){return {account:{homeAccountId:'wrong',username:'test@example.com',tenantId:'other-tenant',idTokenClaims:{}},idToken:'token'}} getActiveAccount(){return null}}}` }));
  await denied.goto(`http://127.0.0.1:${server.address().port}/portal/`,{waitUntil:'domcontentloaded'});
  await denied.getByText('This portal is restricted to GMT Microsoft 365 accounts.').waitFor();
  assert.equal(await denied.locator('main').isVisible(),false,'an account from a different tenant must not reveal the dashboard');
  await denied.close();
  console.log('Authenticated dashboard opens while data requests remain pending; tenant gate stays closed: PASS');
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
