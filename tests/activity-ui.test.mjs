import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync,readFileSync } from 'node:fs';
const {chromium}=createRequire(import.meta.url)('playwright');const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser=await chromium.launch({headless:true,...(existsSync(chrome)?{executablePath:chrome}:{})});
try {
 const page=await browser.newPage();
 await page.setContent('<label data-activity-scope-control hidden>Show<select data-activity-scope><option value="mine">My activity</option><option value="all">Everyone</option></select></label><p data-activity-status></p><ol data-activity-list></ol><p data-activity-operation-status></p><ul data-activity-operations></ul><section data-pending-images hidden><p data-pending-images-status></p><ul data-pending-images-list></ul></section><button data-activity-refresh>Refresh</button><button data-activity-more hidden>More</button>');
 await page.evaluate(()=>{window.calls=[];window.GMTPortalApi={access:async()=>({canViewAllActivity:true,isXeroAdmin:true}),request:async path=>{window.calls.push(path);if(path.includes('/pending-images'))return {images:[{upload_id:'upload-id',entry_id:'entry-id',created_at:'2026-12-14T12:00:00Z'}]};if(path.endsWith('/evidence'))return {invoice_id:'invoice-1',status:'AUTHORISED',sent_to_contact:true,explanation:'Current status is not proof of cause.'};if(path.includes('/operations'))return {operations:[{operation_id:'123',state:'partially_confirmed',phase:'authorised',action:'send',actor_name:'Accounts',target_id:'invoice-1'}]};if(path.includes('before='))return {entries:[{event_type:'xero_snapshot_refreshed',actor_name:'Accounts',occurred_at:'2026-12-14T12:00:00Z'}],next:null};return {entries:[{event_type:'receivables_entry_added',actor_name:'<img src=x onerror=alert(1)>',target_reference:'SI-123',reference_type:'invoice_number',occurred_at:'2026-12-14T12:00:00Z'}],next:'12'};}};});
 await page.addScriptTag({content:readFileSync(new URL('../portal/activity.js',import.meta.url),'utf8')});
 await page.waitForFunction(()=>document.querySelectorAll('[data-activity-list] li').length===1);
 assert.equal(await page.locator('[data-activity-scope-control]').isVisible(),true);
 assert.equal(await page.locator('[data-activity-scope]').inputValue(),'mine');
 assert.ok(await page.evaluate(()=>window.calls.some(path=>path.includes('scope=mine'))));
 assert.match(await page.locator('[data-activity-list]').innerText(),/SI-123/);assert.equal(await page.locator('[data-activity-list] img').count(),0);
 assert.match(await page.locator('[data-activity-operations]').innerText(),/review/i);
 await page.waitForFunction(()=>document.querySelector('[data-pending-images-list]').textContent.includes('entry-id'),null,{timeout:1000});
 assert.equal(await page.locator('[data-pending-images]').isVisible(),true);
 await page.locator('[data-activity-operations] button').click({timeout:1000});await page.waitForFunction(()=>document.querySelector('[data-activity-operation-status]').textContent.includes('AUTHORISED'));
 assert.match(await page.locator('[data-activity-operation-status]').innerText(),/not proof/i);
 await page.locator('[data-activity-more]').click();await page.waitForFunction(()=>document.querySelectorAll('[data-activity-list] li').length===2);
 assert.match(await page.locator('[data-activity-list]').innerText(),/refreshed the shared Xero/);assert.equal(await page.locator('[data-activity-more]').isHidden(),true);
 await page.selectOption('[data-activity-scope]','all');await page.waitForFunction(()=>window.calls.some(path=>path.includes('scope=all')));
 await page.evaluate(()=>{window.GMTPortalApi.request=async()=>{throw new Error('Activity unavailable');};});await page.locator('[data-activity-refresh]').click();await page.waitForFunction(()=>document.querySelector('[data-activity-status]').textContent.includes('unavailable'));
 console.log('activity UI tests passed');
} finally {await browser.close();}
