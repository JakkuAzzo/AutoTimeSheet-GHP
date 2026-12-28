import assert from 'node:assert/strict';
import {createTaskInvoiceLookup} from '../cloudflare-worker/src/task-invoice-lookup.js';
import {xeroAccountingRequest} from '../cloudflare-worker/src/index.js';

const refreshes=[],requests=[];
const env={};
const refresh=async(_env,connection)=>{refreshes.push(connection.tenant_id);return {accessToken:`token-${connection.tenant_id}`};};
const getInvoice=async(config,tenantId,invoiceId,options)=>{
  const connection={tenant_id:tenantId};
  const body=await xeroAccountingRequest(config,connection,`/Invoices/${invoiceId}`,{...options,fetchImpl:async(url,init)=>{
    requests.push({url,headers:init.headers});
    return Response.json({Invoices:[{InvoiceID:invoiceId}]});
  }});
  return {connection,invoice:body.Invoices[0]};
};
const lookup=createTaskInvoiceLookup(getInvoice,refresh);
const found=await Promise.all(Array.from({length:20},(_,i)=>lookup(env,'tenant-a',`invoice-${i}`)));
assert.equal(found.length,20);assert.deepEqual(refreshes,['tenant-a']);assert.equal(requests.length,20);
assert.ok(requests.every(r=>r.headers['xero-tenant-id']==='tenant-a' && r.headers.Authorization==='Bearer token-tenant-a'));
await lookup(env,'tenant-b','invoice-b');assert.deepEqual(refreshes,['tenant-a','tenant-b']);
await createTaskInvoiceLookup(getInvoice,refresh)(env,'tenant-a','new-request');
assert.deepEqual(refreshes,['tenant-a','tenant-b','tenant-a'],'a new request performs a new refresh');
let attempts=0;
const failed=createTaskInvoiceLookup(getInvoice,async()=>{attempts++;throw new Error('refresh unavailable');});
const failures=await Promise.allSettled([failed(env,'tenant-a','one'),failed(env,'tenant-a','two')]);
assert.ok(failures.every(result=>result.status==='rejected'));assert.equal(attempts,1);
console.log('Task invoice token coalescing: PASS');
