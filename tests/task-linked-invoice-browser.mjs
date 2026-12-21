import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {resolve,extname,join,sep} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const {chromium,firefox,webkit}=createRequire(new URL('../package.json',import.meta.url))('playwright');
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'};
const server=createServer((req,res)=>{let pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname); if(pathname.endsWith('/')) pathname+='index.html'; const path=resolve(join(root,pathname.replace(/^\/+/,''))); if(!path.startsWith(root+sep)||!existsSync(path)){res.writeHead(404).end();return;} res.writeHead(200,{'content-type':mime[extname(path)]||'application/octet-stream'}); res.end(readFileSync(path));});
await new Promise(r=>server.listen(0,'127.0.0.1',r)); const origin=`http://127.0.0.1:${server.address().port}`;
const shim = `window.__calls=[];window.GMTPortalApi={
 xeroStatus:async()=>({configured:true,connections:[{tenant_id:'tenant-a',tenant_name:'A'},{tenant_id:'tenant-b',tenant_name:'B'}]}),
 xeroInvoices:async tenant=>({tenant:{tenant_id:tenant},invoices:[],pagination:{has_more:false},archive:{source:'sharepoint'}}),
 xeroReceivablesPage:async(page,tenant)=>({tenant:{tenant_id:tenant},invoices:[],pagination:{has_more:false},archive:{source:'xero'}}),
 xeroInvoice:async(id,tenant)=>{window.__calls.push({id,tenant});return {invoice:{invoice_id:id,invoice_number:'INV-42',status:'DRAFT',total:12},line_items:[],links:[],policy:{canEdit:false}};}
};`;
let browser;
try {
 const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
 browser=await chromium.launch({headless:true,...(existsSync(chrome)?{executablePath:chrome}:{})});
 const context=await browser.newContext();
 // Keep this synthetic browser test independent of analytics and remote services.
 await context.route('**/*',route=>route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
 await context.route('**/portal-api.js*',route=>route.fulfill({status:200,contentType:'text/javascript',body:shim}));
 await context.route('**/auth.js*',route=>route.fulfill({status:200,contentType:'text/javascript',body:''}));
 const page=await context.newPage();page.setDefaultTimeout(5000);
 await page.goto(`${origin}/tools/invoices.html?invoice=invoice-42&tenant=tenant-b`,{waitUntil:'load'});
 await page.locator('#xero-invoice-editor-status').getByText(/Editing INV-42/).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__calls),[{id:'invoice-42',tenant:'tenant-b'}]);
 assert.equal(await page.locator('#xero-number').inputValue(),'INV-42');
 await page.goto(`${origin}/tools/invoices.html?invoice=invoice-42&tenant=unknown`,{waitUntil:'load'});
 await page.locator('#xero-invoice-editor-status').getByText(/unavailable/).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__calls),[]);
 console.log('Linked invoice browser: PASS');await context.close();
} finally {if(browser) await browser.close();await new Promise(r=>server.close(r));}
