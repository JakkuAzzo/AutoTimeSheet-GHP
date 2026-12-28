import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { taskRecordLinksEndpoint } from '../cloudflare-worker/src/task-record-links.js';
import { resolveTaskLinkedSource, xeroAccountingRequest } from '../cloudflare-worker/src/index.js';
import { createTaskInvoiceLookup } from '../cloudflare-worker/src/task-invoice-lookup.js';

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE records(record_id TEXT PRIMARY KEY, owner_oid TEXT, kind TEXT, status TEXT, payload_json TEXT)');
db.exec(readFileSync(new URL('../cloudflare-worker/migrations/0058_task_record_links.sql', import.meta.url), 'utf8'));
db.prepare('INSERT INTO records VALUES (?,?,?,?,?)').run('task-1','owner','tasks','Submitted','{}');
const insert=db.prepare('INSERT INTO task_record_links(link_id,task_id,source_kind,source_id,tenant_id,linked_by_oid,linked_at) VALUES(?,?,?,?,?,?,?)');
for(let i=0;i<20;i++) insert.run(`link-${i}`,'task-1','invoices',`invoice-${i}`,'tenant-1','owner',String(i).padStart(2,'0'));
const env={DB:{prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}}}}}}}};
const admin={oid:'owner',upn:'owner@example.test',isXeroAdmin:true};
const staff={oid:'assignee',upn:'assignee@example.test'};
let refreshes=0, invoiceCalls=[], mode='ok', authorizations=0, revoke=false;
const refresh=async()=>{refreshes++;if(mode==='refresh-fails')throw new Error('synthetic refresh failure');return {accessToken:'synthetic-token'}};
const getInvoice=async(config,tenant,id,options)=>{
  const connection={tenant_id:tenant};
  const body=await xeroAccountingRequest(config,connection,`/Invoices/${id}`,{...options,fetchImpl:async(url,init)=>{
    invoiceCalls.push({url,auth:init.headers.Authorization,tenant:init.headers['xero-tenant-id']});
    if(mode==='one-fails' && id==='invoice-7')return new Response('unavailable',{status:503});
    return Response.json({Invoices:[{InvoiceID:id,InvoiceNumber:`INV-${id}`} ]});
  }});
  return {connection,invoice:body.Invoices[0]};
};
async function run(identity){
  const lookup=createTaskInvoiceLookup(getInvoice,refresh);
  return taskRecordLinksEndpoint(new Request('https://example.test/api/tasks/task-1/links'),env,identity,
    async()=>{authorizations++;if(revoke&&authorizations%2===0)throw Object.assign(new Error('revoked'),{status:403});return {owner_oid:'owner',status:'Submitted',payload_json:'{}'}},
    (actor,ref)=>resolveTaskLinkedSource(env,actor,ref,lookup),r=>r.json());
}
let response=await run(admin), body=await response.json();
assert.equal(body.links.length,20);assert.equal(body.some_unavailable,false);assert.equal(refreshes,1);assert.equal(invoiceCalls.length,20);
assert.ok(invoiceCalls.every(c=>c.auth==='Bearer synthetic-token'&&c.tenant==='tenant-1'));
assert.deepEqual(new Set(body.links.map(l=>l.href)),new Set(Array.from({length:20},(_,i)=>`/tools/invoices.html?invoice=invoice-${i}&tenant=tenant-1`)));
mode='one-fails';invoiceCalls=[];body=await (await run(admin)).json();
assert.equal(body.links.length,19);assert.equal(body.some_unavailable,true);assert.equal(refreshes,2);assert.equal(invoiceCalls.length,20);
assert.ok(!body.links.some(l=>l.href.includes('invoice=invoice-7&')));
mode='refresh-fails';invoiceCalls=[];body=await (await run(admin)).json();
assert.deepEqual(body.links,[]);assert.equal(body.some_unavailable,true);assert.equal(refreshes,3);assert.equal(invoiceCalls.length,0);
mode='ok';invoiceCalls=[];body=await (await run(staff)).json();
assert.deepEqual(body.links,[]);assert.equal(body.some_unavailable,true);assert.equal(refreshes,3);assert.equal(invoiceCalls.length,0);
authorizations=0;revoke=true;await assert.rejects(run(admin),e=>e.status===403,'task access must be rechecked after provider calls');
db.close();
console.log('Multiple task invoice links: PASS');
