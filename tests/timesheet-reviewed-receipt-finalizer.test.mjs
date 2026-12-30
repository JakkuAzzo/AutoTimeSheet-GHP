import test from 'node:test';
import assert from 'node:assert/strict';
import {finalizeReviewedWorkbookReceipt,readCompletedReviewedWorkbookReceipt} from '../cloudflare-worker/src/timesheet-reviewed-receipt-finalizer.js';

const binding={attemptId:'11111111-1111-4111-8111-111111111111',subjectOid:'22222222-2222-4222-8222-222222222222',payMonth:'2026-12',generation:'a'.repeat(64),publicationRevision:1,flowRunId:'run-1'};
const json=JSON.stringify({recordId:'record-1',payMonth:binding.payMonth,employeeUpn:'worker@example.test',employeeName:'Employee'});
const source={recordId:'record-1',payMonth:binding.payMonth,generation:binding.generation,publicationRevision:1,sourceBase64:Buffer.from(json).toString('base64')};
const outcome={parentId:'parent',workbookId:'book',eTag:'etag-2',verificationDigest:'b'.repeat(64)};
const item={driveId:'drive',itemId:'book',parentId:'parent',fileName:'GMT Timesheet - Employee - Pay Month 2026-12.xlsx',eTag:'etag-2',size:100};
const env={DB:{},SHAREPOINT_DRIVE_ID:'drive'};
function harness(){
 const calls=[];
 const deps={withProviderFence:async (_pin,work)=>work(),readSource:async()=>{calls.push('source');return {...source};},readOutcome:async()=>{calls.push('outcome');return {...outcome};},
  adapter:{readDestinationMetadata:async()=>{calls.push('metadata');return {...item};},verifyDestinationWorkbook:async value=>{calls.push('readback');assert.equal(value.recordJson,json);return {verified:true,verificationDigest:outcome.verificationDigest};}},
  complete:async (b,e)=>{calls.push('complete');assert.equal(b.sourceBase64,source.sourceBase64);assert.equal(e.verificationDigest,outcome.verificationDigest);return true;}};
 return {deps,calls};
}
const conflict=e=>e?.status===409;
test('independent readback and fresh source precede receipt completion',async()=>{
 const {deps,calls}=harness();
 assert.deepEqual(await finalizeReviewedWorkbookReceipt(env,binding,deps),{completed:true,recordId:'record-1',generation:binding.generation,workbookId:'book'});
 assert.deepEqual(calls,['source','outcome','metadata','readback','source','complete']);
});
test('receipt accepts names that fit the publication filename limit',async()=>{
 for(const length of [121,139,140,181]){
  const name='A'.repeat(length),h=harness();
  const data=JSON.stringify({recordId:'record-1',payMonth:binding.payMonth,employeeUpn:'worker@example.test',employeeName:name});
  const namedSource={...source,sourceBase64:Buffer.from(data).toString('base64')};
  h.deps.readSource=async()=>namedSource;
  h.deps.adapter.readDestinationMetadata=async()=>({...item,fileName:`GMT Timesheet - ${name} - Pay Month ${binding.payMonth}.xlsx`});
  h.deps.adapter.verifyDestinationWorkbook=async value=>{assert.equal(value.recordJson,data);return {verified:true,verificationDigest:outcome.verificationDigest};};
  h.deps.complete=async()=>true;
  if(length<=139)assert.equal((await finalizeReviewedWorkbookReceipt(env,binding,h.deps)).completed,true);
  else await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,h.deps),conflict);
 }
});
test('changed provider identity, version, or readback proof prevents completion',async()=>{
 for(const mutation of [{parentId:'wrong'},{workbookId:'wrong'},{eTag:'changed'},{verificationDigest:'c'.repeat(64)}]){
  const {deps,calls}=harness();deps.readOutcome=async()=>({...outcome,...mutation});
  await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,deps),conflict);assert.ok(!calls.includes('complete'));
 }
});
test('changed source during provider readback prevents completion',async()=>{
 const {deps,calls}=harness();let n=0;deps.readSource=async()=>{calls.push('source');return ++n===1?{...source}:{...source,sourceBase64:'eA=='};};
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,deps),conflict);assert.ok(!calls.includes('complete'));
});
test('readback failure or unsuccessful receipt does not claim completion',async()=>{
 const a=harness();a.deps.adapter.verifyDestinationWorkbook=async()=>({verified:false,verificationDigest:outcome.verificationDigest});
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,a.deps),conflict);assert.ok(!a.calls.includes('complete'));
 const b=harness();b.deps.complete=async()=>false;
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,b.deps),conflict);
});

test('durable outcome must belong to the exact attempt, run and destination reservation',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE timesheet_publication_attempts(attempt_id TEXT,record_id TEXT,subject_oid TEXT,pay_month TEXT,revision INTEGER,generation TEXT);
 CREATE TABLE timesheet_publication_run_bindings(attempt_id TEXT,flow_run_id TEXT);
 CREATE TABLE timesheet_delivery_routes(record_id TEXT,flow_run_id TEXT,generation TEXT,month_folder_id TEXT,workbook_id TEXT);
 CREATE TABLE timesheet_provider_write_reservations(attempt_id TEXT,flow_run_id TEXT,generation TEXT,destination_item_id TEXT);
 CREATE TABLE timesheet_provider_write_outcomes(attempt_id TEXT,published_etag TEXT,verification_digest TEXT);`);
 db.prepare('INSERT INTO timesheet_publication_attempts VALUES(?,?,?,?,?,?)').run(binding.attemptId,source.recordId,binding.subjectOid,binding.payMonth,binding.publicationRevision,binding.generation);
 db.prepare('INSERT INTO timesheet_publication_run_bindings VALUES(?,?)').run(binding.attemptId,binding.flowRunId);
 db.prepare('INSERT INTO timesheet_delivery_routes VALUES(?,?,?,?,?)').run(source.recordId,binding.flowRunId,binding.generation,outcome.parentId,outcome.workbookId);
 db.prepare('INSERT INTO timesheet_provider_write_reservations VALUES(?,?,?,?)').run(binding.attemptId,binding.flowRunId,binding.generation,outcome.workbookId);
 db.prepare('INSERT INTO timesheet_provider_write_outcomes VALUES(?,?,?)').run(binding.attemptId,outcome.eTag,outcome.verificationDigest);
 const d1={prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args)};}};}};
 const h=harness();delete h.deps.readOutcome;
 assert.equal((await finalizeReviewedWorkbookReceipt({DB:d1,SHAREPOINT_DRIVE_ID:'drive'},binding,h.deps)).completed,true);
 db.prepare('UPDATE timesheet_provider_write_reservations SET destination_item_id=?').run('other');
 const blocked=harness();delete blocked.deps.readOutcome;
 await assert.rejects(finalizeReviewedWorkbookReceipt({DB:d1,SHAREPOINT_DRIVE_ID:'drive'},binding,blocked.deps),conflict);
 assert.ok(!blocked.calls.includes('complete'));db.close();
});

test('missing real provider configuration fails closed before receipt completion',async()=>{
 const h=harness();delete h.deps.adapter;
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,h.deps));
 assert.ok(!h.calls.includes('complete'));
});

test('without a provider fence no workbook read or receipt completion occurs',async()=>{
 const h=harness();delete h.deps.withProviderFence;
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,h.deps),conflict);
 assert.ok(!h.calls.includes('metadata'));assert.ok(!h.calls.includes('readback'));assert.ok(!h.calls.includes('complete'));
});

test('a fence adapter cannot fabricate success or suppress a failed readback',async()=>{
 const skipped=harness();
 skipped.deps.withProviderFence=async()=>({completed:true});
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,skipped.deps),conflict);
 assert.ok(!skipped.calls.includes('complete'));

 const swallowed=harness();
 swallowed.deps.adapter.verifyDestinationWorkbook=async()=>({verified:false});
 swallowed.deps.withProviderFence=async (_pin,work)=>{try{await work();}catch(_){}return {completed:true};};
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,swallowed.deps),conflict);
 assert.ok(!swallowed.calls.includes('complete'));
});

test('a fence adapter must return the verified callback result',async()=>{
 const h=harness();
 h.deps.withProviderFence=async (_pin,work)=>{await work();return {completed:true};};
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,h.deps),conflict);
 // The completion can already have committed. Reconcile the attempt before
 // trying again when the wrapper loses or replaces the callback response.
 assert.ok(h.calls.includes('complete'));
});

test('an unawaited fence callback cannot begin completion after the adapter returns',async()=>{
 const h=harness();let release,callback;
 const wait=new Promise(resolve=>{release=resolve;});
 h.deps.adapter.readDestinationMetadata=async()=>{await wait;return {...item};};
 h.deps.withProviderFence=async (_pin,work)=>{
  callback=work().then(()=>null,error=>error);
  return {completed:true};
 };
 await assert.rejects(finalizeReviewedWorkbookReceipt(env,binding,h.deps),conflict);
 release();
 assert.equal((await callback)?.status,409);
 assert.ok(!h.calls.includes('complete'));
});


test('lost-response lookup returns only the exact immutable completed attempt without provider calls',async()=>{
 const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE timesheet_publication_attempts(attempt_id TEXT,record_id TEXT,subject_oid TEXT,pay_month TEXT,revision INTEGER,generation TEXT);
 CREATE TABLE timesheet_publication_run_bindings(attempt_id TEXT,flow_run_id TEXT);
 CREATE TABLE timesheet_provider_write_reservations(attempt_id TEXT,flow_run_id TEXT,generation TEXT,destination_item_id TEXT);
 CREATE TABLE timesheet_provider_write_outcomes(attempt_id TEXT,published_etag TEXT,verification_digest TEXT);
 CREATE TABLE timesheet_direct_receipt_evidence(attempt_id TEXT,record_id TEXT,flow_run_id TEXT,generation TEXT,workbook_id TEXT,published_etag TEXT,verification_digest TEXT);
 CREATE TABLE timesheet_direct_completions(attempt_id TEXT,completed_at TEXT);`);
 db.prepare('INSERT INTO timesheet_publication_attempts VALUES(?,?,?,?,?,?)').run(binding.attemptId,source.recordId,binding.subjectOid,binding.payMonth,binding.publicationRevision,binding.generation);
 db.prepare('INSERT INTO timesheet_publication_run_bindings VALUES(?,?)').run(binding.attemptId,binding.flowRunId);
 db.prepare('INSERT INTO timesheet_provider_write_reservations VALUES(?,?,?,?)').run(binding.attemptId,binding.flowRunId,binding.generation,outcome.workbookId);
 db.prepare('INSERT INTO timesheet_provider_write_outcomes VALUES(?,?,?)').run(binding.attemptId,outcome.eTag,outcome.verificationDigest);
 db.prepare('INSERT INTO timesheet_direct_receipt_evidence VALUES(?,?,?,?,?,?,?)').run(binding.attemptId,source.recordId,binding.flowRunId,binding.generation,outcome.workbookId,outcome.eTag,outcome.verificationDigest);
 db.prepare('INSERT INTO timesheet_direct_completions VALUES(?,?)').run(binding.attemptId,'2026-12-30T18:00:00.000Z');
 const d1={prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args)};}};}};
 const got=await readCompletedReviewedWorkbookReceipt({DB:d1},binding);
 assert.equal(got.status,'completed-historical');assert.equal(got.currentWorkbookVerified,false);assert.equal(got.workbookId,'book');
 assert.equal(await readCompletedReviewedWorkbookReceipt({DB:d1},{...binding,flowRunId:'different'}),null);
 assert.equal(await readCompletedReviewedWorkbookReceipt({DB:d1},{...binding,generation:'c'.repeat(64)}),null);
 db.prepare('UPDATE timesheet_provider_write_outcomes SET published_etag=?').run('changed');
 assert.equal(await readCompletedReviewedWorkbookReceipt({DB:d1},binding),null);db.close();
});
