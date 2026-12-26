import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source = await readFile(new URL('../tools/invoices.js', import.meta.url), 'utf8');
const start = source.indexOf('  async function openLinkedInvoice(');
const end = source.indexOf('  async function loadStatus()', start);
assert.ok(start >= 0 && end > start, 'linked invoice handler is present');
const calls = [];
const context = { URLSearchParams, window: {location:{search:'?invoice=invoice-42&tenant=tenant-b'}},
  connectionList:()=>[{tenant_id:'tenant-a'},{tenant_id:'tenant-b'}], tenantId:'',
  renderConnections(){ calls.push(['render',context.tenantId]); },
  async refreshTenantData(){ calls.push(['refresh',context.tenantId]); },
  selectedTenant(){return context.tenantId;}, async openInvoice(id,tenant){calls.push(['open',id,tenant]);},
  editorStatus:{textContent:''} };
vm.runInNewContext(source.slice(start,end)+'\nthis.openLinkedInvoice=openLinkedInvoice;',context);
await context.openLinkedInvoice();
assert.deepEqual(calls,[['render','tenant-b'],['refresh','tenant-b'],['open','invoice-42','tenant-b']]);
calls.length=0;context.window.location.search='?invoice=invoice-42&tenant=unknown';
await context.openLinkedInvoice();
assert.deepEqual(calls,[],'an unrecognized tenant does not load any invoice');
assert.match(context.editorStatus.textContent,/unavailable/i);
calls.length=0;context.window.location.search='?invoice=invoice-42&tenant=tenant-b';
context.refreshTenantData=async()=>{context.tenantId='tenant-a';};
await context.openLinkedInvoice();
assert.equal(calls.some(call=>call[0]==='open'),false,'tenant change during refresh does not open a different organisation');
console.log('Linked invoice selection: PASS');
