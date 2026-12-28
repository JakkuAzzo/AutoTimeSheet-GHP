import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(join(repoRoot, 'package.json'));
const { chromium } = require('playwright');
const mime = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.svg':'image/svg+xml', '.png':'image/png' };

const server = createServer((request, response) => {
  const url = new URL(request.url || '/', 'http://localhost');
  if (url.pathname === '/config.js') {
    response.writeHead(200, { 'content-type':'text/javascript' });
    response.end('window.GMT_APP_CONFIG={portalApiEndpoint:"https://worker.test",portalApiScopes:[],estimateAccountsBcc:"accounts@gmt-services.co.uk"};');
    return;
  }
  if (url.pathname === '/auth.js' || url.pathname === '/portal/auth.js') {
    response.writeHead(200, { 'content-type':'text/javascript' });
    response.end('document.querySelector("main").hidden=false;');
    return;
  }
  if (url.pathname === '/portal-api.js') {
    response.writeHead(200, { 'content-type':'text/javascript' });
    response.end(`window.GMTPortalApi={enabled(){return true}, async taskSharePointTimesheet(id){return {linked_reference_id:location.search.includes('wrong=1')?'sharepoint-item-2':id,record:{kind:'timesheets',action:'submission',employee_name:'Synthetic Engineer',employee_upn:'engineer@example.test',source_record_id:'synthetic-submission',status:'Submitted',record_date:'2026-10-08',payload:{rows:[{date:'2026-10-08',start:'09:00',finish:'17:00'}]}}}}};`);
    return;
  }
  const relative = url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname;
  const filePath = normalize(join(repoRoot, relative.replace(/^\//, '')));
  if (!filePath.startsWith(`${repoRoot}/`) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    response.writeHead(404).end('Not found');
    return;
  }
  response.writeHead(200, { 'content-type':mime[extname(filePath)] || 'application/octet-stream' });
  createReadStream(filePath).pipe(response);
});

await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const browser = await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
try {
 const page=await browser.newPage();page.setDefaultTimeout(5000);
 await page.goto(`http://127.0.0.1:${server.address().port}/portal/submissions.html?linked=sharepoint&record=sharepoint-item-1`);
 await page.locator('#submissions-preview').getByText('Synthetic Engineer').first().waitFor();
 assert.match(await page.locator('#submissions-preview').innerText(),/synthetic-submission/);
 await page.goto(`http://127.0.0.1:${server.address().port}/portal/submissions.html?linked=sharepoint&record=sharepoint-item-1&wrong=1`);
 await page.locator('#submissions-status').getByText(/could not be loaded/i).waitFor();
 assert.doesNotMatch(await page.locator('#submissions-preview').innerText(),/Synthetic Engineer/);
 console.log('Linked SharePoint timesheet browser: PASS');
} finally {await browser.close();await new Promise(r=>server.close(r));}
