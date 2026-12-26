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
  if (url.pathname === '/auth.js') {
    response.writeHead(200, { 'content-type':'text/javascript' });
    response.end('document.querySelector("main").hidden=false;');
    return;
  }
  if (url.pathname === '/portal-api.js') {
    response.writeHead(200, { 'content-type':'text/javascript' });
    response.end(`window.GMTPortalApi={
      enabled(){return true},
      async saveRecord(record){window.__workflowCalls.push({name:"saveRecord",payload:record});return {ok:true,record_id:record.recordId}},
      async updateRecord(recordId,record){window.__workflowCalls.push({name:"updateRecord",recordId,payload:record});return {ok:true}},
      async estimateIndexUpsert(estimate){window.__workflowCalls.push({name:"estimateIndexUpsert",payload:estimate});return {ok:true}},
      async archiveAppEstimate(payload){window.__workflowCalls.push({name:"archiveAppEstimate",payload});return {ok:true,id:"synthetic-archive-message",attachment_id:"synthetic-attachment"}},
      async sendEstimate(payload){window.__workflowCalls.push({name:"sendEstimate",payload});window.__sendStarted=true;return new Promise(resolve=>{window.__resolveSend=()=>resolve({ok:true,status:"Sent to client",sent_at:"2026-10-17T12:00:00.000Z"})})},
      async searchEstimateArchive(filters){window.__filters=filters;return {records:[{id:"message-1",estimate_number:"EST-1",customer:"Client",sent_at:"2026-10-08T12:00:00Z",mailbox:"info@gmt-services.co.uk"}],nextCursor:null}},
      async getEstimateArchiveRecord(id){window.__requested=id;window.__requests=(window.__requests||[]).concat(id);return {message:{id:location.search.includes("wrong=1")?"wrong-id":id,source_kind:"email",subject:"Estimate EST-1",sender_email:"info@gmt-services.co.uk",sent_at:"2026-10-08T12:00:00Z",customer:"Client"},conversation:[{id:"message-1",subject:"Estimate EST-1",sender_email:"info@gmt-services.co.uk",sent_at:"2026-10-08T12:00:00Z",attachments:[]}],attachments:[],associations:[],sourceCopies:[]}},
      async fetchEstimateArchiveContent(){return new Blob(["From: info@gmt-services.co.uk\\r\\nContent-Type: text/plain; charset=UTF-8\\r\\nContent-Transfer-Encoding: quoted-printable\\r\\n\\r\\nHello client, =C3=A9<script>alert(1)</script>"])}
    };`);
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
const browser = await chromium.launch({ headless:true, executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
try {
 const page=await browser.newPage();page.setDefaultTimeout(5000);
 await page.addInitScript(()=>{window.__workflowCalls=[];});
 await page.goto(`http://127.0.0.1:${server.address().port}/tools/estimates.html?archive=message-99#estimate-archive`);
 await page.locator('#estimate-archive-detail').getByText('Estimate EST-1').first().waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__requests),['message-99'],'link loads only exact archive outside first page');
 await page.locator('[data-view-conversation]').click();
 assert.equal(await page.locator('#estimate-conversation-dialog').evaluate(dialog=>dialog.open),true,'conversation opens for directly linked record');
 const unusualId='synthetic:estimate+ref@/雪?x#'+'x'.repeat(180);
 await page.goto(`http://127.0.0.1:${server.address().port}/tools/estimates.html?archive=${encodeURIComponent(unusualId)}`);
 await page.locator('#estimate-archive-detail').getByText('Estimate EST-1').first().waitFor();
 assert.equal(await page.evaluate(()=>window.__requested),unusualId,'long provider archive ID is passed to the protected archive lookup intact');
 await page.goto(`http://127.0.0.1:${server.address().port}/tools/estimates.html?archive=message-99&wrong=1`);
 await page.locator('#estimate-archive-detail').getByText(/could not be verified/i).waitFor();
 assert.equal(await page.locator('#estimate-archive-detail [data-view-conversation]').count(),0);
 console.log('Linked estimate archive browser: PASS');
} finally {await browser.close();await new Promise(r=>server.close(r));}
