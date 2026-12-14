import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {encryptXeroSecret,listXeroInvoices,sharedReceivablesEndpoint,xeroSettings} from '../cloudflare-worker/src/index.js';
const sql=new DatabaseSync(':memory:');
for(const filename of ['0002_xero.sql','0016_xero_refresh_locks.sql','0019_receivables_cache_snapshots.sql','0024_activity_log.sql','0025_activity_contract.sql']) sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/'+filename,import.meta.url),'utf8'));
const db={prepare(statement){return {bind(...args){const stmt=sql.prepare(statement);return {async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}}}},async all(){return {results:sql.prepare(statement).all()}}}},async batch(statements){sql.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');return out}catch(e){sql.exec('ROLLBACK');throw e}}};
sql.exec('CREATE TABLE activity_batch_assertion(value INTEGER NOT NULL CONSTRAINT activity_mutation_changed CHECK(value=1))');
const env={DB:db,ENTRA_TENANT_ID:'cache-test',XERO_CLIENT_ID:'client',XERO_CLIENT_SECRET:'secret',XERO_REDIRECT_URI:'https://example.test/callback',XERO_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,9).toString('base64url'),XERO_API_URL:'https://xero.test',XERO_TOKEN_URL:'https://token.xero.test',SHAREPOINT_GRAPH_CLIENT_ID:'graph',SHAREPOINT_GRAPH_CLIENT_SECRET:'secret',SHAREPOINT_SITE_ID:'testsite',SHAREPOINT_DRIVE_ID:'testdrive'};
const encrypted=await encryptXeroSecret('first-refresh',xeroSettings(env));
sql.prepare('INSERT INTO xero_connections (tenant_id,connection_id,tenant_name,tenant_type,scopes,refresh_token_ciphertext,refresh_token_iv,connected_by_oid,connected_by_upn,connected_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('tenant-1','connection-1','Test Org','ORGANISATION','accounting.invoices',encrypted.ciphertext,encrypted.iv,'owner','accounts@example.test','2026-01-01','2026-01-01');
const oldId='11111111-1111-4111-8111-111111111111', recentId='22222222-2222-4222-8222-222222222222';
const old={InvoiceID:oldId,InvoiceNumber:'OLD',Type:'ACCREC',Status:'AUTHORISED',DateString:'2020-01-01',DueDateString:'2020-02-01',AmountDue:100,AmountPaid:0,CurrencyCode:'GBP'};
const recent={InvoiceID:recentId,InvoiceNumber:'NEW',Type:'ACCREC',Status:'AUTHORISED',DateString:'2025-01-01',DueDateString:'2025-02-01',AmountDue:50,AmountPaid:50,CurrencyCode:'GBP'};
const files=new Map(),calls=[]; let scenario='baseline', failure=false, failWrite=false, throttle=false, refreshCounter=0;
const originalFetch=globalThis.fetch;
globalThis.fetch=async (input,init={})=>{
 const u=String(input); calls.push(u);
 if(u===env.XERO_TOKEN_URL) return Response.json({access_token:'access',refresh_token:'rotate-'+(++refreshCounter),expires_in:1800});
 if(u.includes('login.microsoftonline.com') && u.includes('/oauth2/v2.0/token')) return Response.json({access_token:'graph-token',expires_in:3600});
 if(u.startsWith('https://xero.test/api.xro/2.0/Invoices?')) {
   const params=new URL(u).searchParams, where=params.get('where')||'';
   if(throttle) return new Response('',{status:429,headers:{'retry-after':'87'}});
   if(failure && where.includes('Date<')) return new Response('temporary',{status:503});
   if(scenario==='large') return Response.json({Invoices:Number(params.get('page'))===1 ? Array.from({length:500},(_,i)=>({...recent,InvoiceID:'invoice-'+i})) : []});
   if(scenario==='baseline') return Response.json({Invoices:[old,recent]});
   if(params.has('IDs')) return Response.json({Invoices:[{...old,Status:'PAID',AmountDue:0,AmountPaid:100}],pagination:{page:1,pageSize:100,pageCount:1,itemCount:1}});
   if(where.includes('Date<')) return Response.json({Invoices:[],pagination:{page:1,pageSize:500,pageCount:0,itemCount:0}});
   return Response.json({Invoices:[{...recent,AmountDue:20,AmountPaid:80}],pagination:{page:1,pageSize:500,pageCount:1,itemCount:1}});
 }
 if(u.startsWith('https://graph.microsoft.com/')) {
   if(u.endsWith(':/content')) {if(init.method==='PUT'){if(failWrite) return new Response('',{status:503});files.set(u,init.body);return Response.json({id:'snapshot'});} return files.has(u)?new Response(files.get(u),{status:200}):new Response('',{status:404});}
   return Response.json({id:'folder',folder:{}});
 }
 throw new Error('Unexpected fixture request: '+u);
};
const identity={isXeroAdmin:true,oid:'accounts-test',upn:'accounts@example.test',name:'Accounts'}, origin='https://example.test';
const request=(method,body)=>new Request('https://example.test/api/xero/receivables/shared-cache?tenantId=tenant-1',{method,headers:{'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
try {
 const noCache=await sharedReceivablesEndpoint(request('GET'),env,identity,origin); assert.equal((await noCache.json()).snapshot,null);
 const run='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 scenario='large'; const full=await listXeroInvoices(env,'tenant-1',{limit:500,page:1,live:true,cacheRun:run}); assert.equal(full.pagination.has_more,true); const end=await listXeroInvoices(env,'tenant-1',{limit:500,page:2,live:true,cacheRun:run}); assert.equal(end.pagination.has_more,false); assert.equal(end.invoices.length,0); scenario='baseline';
 const page=await listXeroInvoices(env,'tenant-1',{limit:500,page:1,live:true,cacheRun:run}); assert.ok(page.cache_proof); assert.equal(page.page_size,500); assert.ok(calls.some(u=>u.includes('pageSize=500') && u.includes('summaryOnly=true')));
 const beforeTamper=sql.prepare('SELECT COUNT(*) AS n FROM receivables_cache_snapshots').get().n;
 await assert.rejects(()=>sharedReceivablesEndpoint(request('POST',{mode:'baseline',tenant_id:'tenant-1',pages:[{...page.cache_proof,invoices:[]}]}),env,identity,origin),/signature/i);
 assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM receivables_cache_snapshots').get().n,beforeTamper);
 const saved=await sharedReceivablesEndpoint(request('POST',{mode:'baseline',tenant_id:'tenant-1',pages:[page.cache_proof]}),env,identity,origin); assert.equal((await saved.json()).version,1);
 const cache=await sharedReceivablesEndpoint(request('GET'),env,identity,origin); assert.equal((await cache.json()).snapshot.invoices.length,2);
 const [savedUrl,savedData]=[...files.entries()][0]; files.set(savedUrl,savedData.replace('OLD','ALTERED'));
 await assert.rejects(()=>sharedReceivablesEndpoint(request('GET'),env,identity,origin),/integrity/i); files.set(savedUrl,savedData);
 scenario='refresh'; const refreshed=await sharedReceivablesEndpoint(request('POST',{mode:'refresh',tenant_id:'tenant-1'}),env,identity,origin); const body=await refreshed.json();
 assert.equal(body.version,2); assert.equal(body.snapshot.invoices.find(r=>r.invoice_id===oldId).status,'PAID'); assert.equal(body.snapshot.invoices.find(r=>r.invoice_id===recentId).amount_due,20);
 assert.ok(calls.some(u=>u.includes('IDs=')));
 assert.ok(calls.some(u=>u.includes('Invoices?') && (new URL(u).searchParams.get('where') || '').includes('Date>=')));
 assert.ok(calls.some(u=>u.includes('Invoices?') && (new URL(u).searchParams.get('where') || '').includes('Date<'))); const before=sql.prepare('SELECT snapshot_path,version FROM receivables_cache_snapshots').get(); failure=true;
 await assert.rejects(()=>sharedReceivablesEndpoint(request('POST',{mode:'refresh',tenant_id:'tenant-1'}),env,identity,origin));
 assert.deepEqual(sql.prepare('SELECT snapshot_path,version FROM receivables_cache_snapshots').get(),before);
 failure=false; throttle=true; await assert.rejects(()=>sharedReceivablesEndpoint(request('POST',{mode:'refresh',tenant_id:'tenant-1'}),env,identity,origin), e=>e.status===429 && e.retryAfter===87); assert.deepEqual(sql.prepare('SELECT snapshot_path,version FROM receivables_cache_snapshots').get(),before); throttle=false; failWrite=true; await assert.rejects(()=>sharedReceivablesEndpoint(request('POST',{mode:'refresh',tenant_id:'tenant-1'}),env,identity,origin),/could not be saved/i);
 assert.deepEqual(sql.prepare('SELECT snapshot_path,version FROM receivables_cache_snapshots').get(),before);
 await assert.rejects(()=>sharedReceivablesEndpoint(request('GET'),env,{isXeroAdmin:false},origin), e=>e.status===403);
 console.log('Shared receivables end-to-end fixture passed');
} finally {globalThis.fetch=originalFetch;}
