import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync,readFileSync } from 'node:fs';
const {chromium}=createRequire(new URL('../package.json',import.meta.url))('playwright');
const auth=readFileSync(new URL('../portal/auth.js',import.meta.url),'utf8');
const server=createServer((req,res)=>{if(req.url==='/auth.js'){res.setHeader('content-type','text/javascript');res.end(auth);return;}res.end(`<!doctype html><html><head><script>window.GMT_APP_CONFIG={entraSpaAuth:{enabled:true,tenantId:'tenant-1',clientId:'client-1',redirectPath:'/portal/'},portalApiEndpoint:'https://api.example.test',portalApiScopes:['openid'],timesheetHistoryScopes:[]};</script></head><body><header></header><main hidden>Portal</main><script defer src='/auth.js'></script></body></html>`);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';const browser=await chromium.launch({headless:true,...(existsSync(chrome)?{executablePath:chrome}:{})});
try {
 const page=await browser.newPage();let calls=[];let fail=true;
 await page.addInitScript(()=>{if(!sessionStorage.getItem('init')){sessionStorage.setItem('init','1');sessionStorage.setItem('gmt.portal.pendingLoginActivity','8b9ea300-5f46-4c7b-9d02-819cc2e76d81');}});
 await page.route('https://cdn.jsdelivr.net/npm/@azure/msal-browser@4.25.1/lib/msal-browser.min.js',route=>route.fulfill({contentType:'text/javascript',body:`window.msal={PublicClientApplication:class{async initialize(){} async handleRedirectPromise(){if(sessionStorage.getItem('loaded')) return null;sessionStorage.setItem('loaded','1');return {account:this.account(),idToken:'id-token'}} account(){return {homeAccountId:'acct',username:'staff@gmt.test',name:'Staff',tenantId:'tenant-1',idTokenClaims:{name:'Staff'}}} getActiveAccount(){return this.account()} setActiveAccount(){} async loginRedirect(){} acquireTokenSilent(){return Promise.resolve({idToken:'id-token'})} getTokenCache(){return {removeAccount:async()=>{}}}}};`}));
 await page.route('https://api.example.test/**',async route=>{if(route.request().url().endsWith('/api/activity/session')){calls.push(route.request().postDataJSON());await route.fulfill({status:fail?503:200,contentType:'application/json',body:'{}'});} else await route.fulfill({status:200,contentType:'application/json',body:'{}'});});
 await page.goto(`http://127.0.0.1:${server.address().port}/portal/`,{waitUntil:'networkidle'});assert.equal(calls.length,1);
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('gmt.portal.pendingLoginActivity')), '8b9ea300-5f46-4c7b-9d02-819cc2e76d81');
 fail=false;await page.reload({waitUntil:'networkidle'});assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.equal(await page.evaluate(()=>sessionStorage.getItem('gmt.portal.pendingLoginActivity')),null);
 await page.reload({waitUntil:'networkidle'});assert.equal(calls.length,2);
 // An outstanding session for a different account must never be reassigned.
 await page.evaluate(()=>{sessionStorage.setItem('gmt.portal.pendingLoginActivity','8b9ea300-5f46-4c7b-9d02-819cc2e76d82');sessionStorage.setItem('gmt.portal.confirmedLoginActivity','8b9ea300-5f46-4c7b-9d02-819cc2e76d82:other-account');sessionStorage.removeItem('loaded');});
 await page.reload({waitUntil:'networkidle'});assert.equal(calls.length,2);
 console.log('activity session browser tests passed');
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
