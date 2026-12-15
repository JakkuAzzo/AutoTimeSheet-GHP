import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {encryptXeroSecret,receivablesReconciliationEndpoint,xeroSettings} from '../cloudflare-worker/src/index.js';

const sql=new DatabaseSync(':memory:');
for (const file of ['0002_xero.sql','0016_xero_refresh_locks.sql','0018_receivables_followup.sql']) sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/'+file,import.meta.url),'utf8'));
const db={prepare(statement){return {bind(...args){const stmt=sql.prepare(statement);return {async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}}}},async all(){return {results:sql.prepare(statement).all()}}}},async batch(statements){sql.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');return out}catch(e){sql.exec('ROLLBACK');throw e}}};
const env={DB:db,ENTRA_TENANT_ID:'test',XERO_CLIENT_ID:'client',XERO_CLIENT_SECRET:'secret',XERO_REDIRECT_URI:'https://example.test/callback',XERO_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,9).toString('base64url'),XERO_API_URL:'https://xero.test',XERO_TOKEN_URL:'https://token.xero.test'};
const encrypted=await encryptXeroSecret('refresh',xeroSettings(env));
sql.prepare('INSERT INTO xero_connections (tenant_id,connection_id,tenant_name,tenant_type,scopes,refresh_token_ciphertext,refresh_token_iv,connected_by_oid,connected_by_upn,connected_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('tenant-1','connection-1','Test','ORGANISATION','accounting.transactions.read',encrypted.ciphertext,encrypted.iv,'owner','accounts@example.test','2026-01-01','2026-01-01');
const id='11111111-1111-4111-8111-111111111111', paymentId='22222222-2222-4222-8222-222222222222';
sql.prepare('INSERT INTO receivables_followups (tenant_id,invoice_id,status,updated_at,updated_by) VALUES (?,?,?,?,?)').run('tenant-1',id,'Paid','2026-01-01','accounts');
const invoice={InvoiceID:id,InvoiceNumber:'INV-1',Type:'ACCREC',Status:'PAID',AmountDue:0,AmountPaid:100,Total:100,Payments:[{PaymentID:paymentId}]};
let payment={PaymentID:paymentId,Invoice:{InvoiceID:id},Status:'AUTHORISED',Amount:100,IsReconciled:true};
let fail=false; const calls=[], original=globalThis.fetch;
globalThis.fetch=async (url,options={})=>{calls.push({url:String(url),method:options.method||'GET'});if(String(url)===env.XERO_TOKEN_URL)return Response.json({access_token:'access',refresh_token:'rotated',expires_in:1800});if(String(url).endsWith('/Invoices/'+id))return Response.json({Invoices:[invoice]});if(String(url).endsWith('/Payments/'+paymentId))return fail ? new Response('',{status:429}) : Response.json({Payments:[payment]});throw new Error('Unexpected request');};
const request=new Request('https://example.test/api/xero/receivables/reconciliation/'+id+'?tenantId=tenant-1');
const identity={isXeroAdmin:true,upn:'accounts@example.test'};
try {
  const result=await (await receivablesReconciliationEndpoint(request,env,identity,id,'')).json();
  assert.equal(result.state,'reconciled'); assert.equal(result.invoice.invoice_id,id); assert.ok(result.checked_at);
  sql.prepare('UPDATE xero_connections SET scopes=? WHERE tenant_id=?').run('accounting.invoices','tenant-1');
  await assert.rejects(()=>receivablesReconciliationEndpoint(request,env,identity,id,''),e=>e.status===403 && e.message.startsWith('Xero payment access is required.'));
  sql.prepare('UPDATE xero_connections SET scopes=? WHERE tenant_id=?').run('accounting.payments.read','tenant-1');
  payment={...payment,IsReconciled:false}; assert.equal((await (await receivablesReconciliationEndpoint(request,env,identity,id,'')).json()).state,'unreconciled');
  fail=true; await assert.rejects(()=>receivablesReconciliationEndpoint(request,env,identity,id,''),e=>e.status===429);
  assert.ok(calls.filter(c=>c.url.startsWith('https://xero.test/')).every(c=>c.method==='GET'));
  const before=calls.length; await assert.rejects(()=>receivablesReconciliationEndpoint(request,env,{isXeroAdmin:false},id,''),e=>e.status===403); assert.equal(calls.length,before);
  sql.prepare('UPDATE receivables_followups SET status=? WHERE invoice_id=?').run('Unpaid',id);
  await assert.rejects(()=>receivablesReconciliationEndpoint(request,env,identity,id,''),e=>e.status===404); assert.equal(calls.length,before);
  console.log('Receivables reconciliation endpoint fixture passed');
} finally {globalThis.fetch=original;}
