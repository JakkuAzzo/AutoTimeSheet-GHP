import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createXeroInvoice, sendXeroInvoice, encryptXeroSecret, xeroSettings} from '../cloudflare-worker/src/index.js';
const sql=new DatabaseSync(':memory:');for(const f of ['0002_xero.sql','0006_xero_invoice_management.sql','0016_xero_refresh_locks.sql','0024_activity_log.sql','0025_activity_contract.sql','0028_provider_operations.sql'])sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/'+f,import.meta.url),'utf8'));
sql.exec('CREATE TABLE activity_batch_assertion(value INTEGER NOT NULL CONSTRAINT activity_mutation_changed CHECK(value=1))');
const DB={prepare(query){return {bind(...args){return {async run(){return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}}},async first(){return sql.prepare(query).get(...args)||null},async all(){return {results:sql.prepare(query).all(...args)}}};},async all(){return {results:sql.prepare(query).all()}}};},async batch(stmts){sql.exec('BEGIN');try{const out=[];for(const stmt of stmts)out.push(await stmt.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
const env={DB,ENTRA_TENANT_ID:'fixture',XERO_CLIENT_ID:'client',XERO_CLIENT_SECRET:'secret',XERO_REDIRECT_URI:'https://example.test/callback',XERO_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,9).toString('base64url'),XERO_API_URL:'https://xero.test',XERO_TOKEN_URL:'https://token.xero.test'};
const encrypted=await encryptXeroSecret('token-0',xeroSettings(env));
sql.prepare('INSERT INTO xero_connections (tenant_id,connection_id,tenant_name,tenant_type,scopes,refresh_token_ciphertext,refresh_token_iv,connected_by_oid,connected_by_upn,connected_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('tenant','conn','Test','ORGANISATION','accounting.invoices',encrypted.ciphertext,encrypted.iv,'admin','admin@gmt.test','2026-01-01','2026-01-01');
const identity={oid:'admin',upn:'admin@gmt.test',name:'Admin',isXeroAdmin:true};let tokenCounter=0,createCalls=0,emailCalls=0,authoriseCalls=0;const original=globalThis.fetch;
globalThis.fetch=async (url,init={})=>{url=String(url);if(url===env.XERO_TOKEN_URL)return Response.json({access_token:'access',refresh_token:'token-'+(++tokenCounter),expires_in:1800});if(url==='https://xero.test/api.xro/2.0/Invoices' && init.method==='POST'){const invoice=JSON.parse(init.body).Invoices[0];if(invoice.InvoiceID){authoriseCalls++;return Response.json({Invoices:[{InvoiceID:'invoice-1',Status:'AUTHORISED'}]});}createCalls++;throw new Error('response lost after provider request');}if(url.endsWith('/Invoices/invoice-1/Email')){emailCalls++;throw new Error('email response lost');}if(url.endsWith('/Invoices/invoice-1'))return Response.json({Invoices:[{InvoiceID:'invoice-1',Status:'DRAFT',AmountPaid:0}]});throw new Error('unexpected fixture request');};
const req=body=>new Request('https://gmt.test/api/xero/invoices',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const invoice={contactId:'contact',date:'2026-12-14',lineItems:[{description:'Work',quantity:1,unitAmount:1,accountCode:'200',taxType:'NONE'}]};
const body={tenantId:'tenant',operationId:'11111111-1111-4111-8111-111111111111',invoice,recordIds:[]};
try{
 await assert.rejects(()=>createXeroInvoice(req({...body,operationId:''}),env,identity,''),/invalid/i);assert.equal(createCalls,0);
 await assert.rejects(()=>createXeroInvoice(req(body),env,identity,''),/outcome|review/i);assert.equal(createCalls,1);
 await assert.rejects(()=>createXeroInvoice(req(body),env,identity,''),/outcome|review|progress/i);assert.equal(createCalls,1);
 await assert.rejects(()=>createXeroInvoice(req({...body,invoice:{...invoice,reference:'changed'}}),env,identity,''),/conflict/i);assert.equal(createCalls,1);
 const send={tenantId:'tenant',operationId:'22222222-2222-4222-8222-222222222222'};
 await assert.rejects(()=>sendXeroInvoice(req(send),env,identity,'','invoice-1'),/outcome|review/i);assert.equal(authoriseCalls,1);assert.equal(emailCalls,1);
 const op=sql.prepare('SELECT state,phase FROM xero_activity_operations WHERE operation_id=?').get(send.operationId);assert.equal(op.state,'partially_confirmed');assert.equal(op.phase,'authorised');
 await assert.rejects(()=>sendXeroInvoice(req(send),env,identity,'','invoice-1'),/outcome|review|progress/i);assert.equal(emailCalls,1);
 console.log('Xero mutation route safety tests passed');
} finally {globalThis.fetch=original;}
