import {queueRecordAttachments} from '../cloudflare-worker/src/index.js';
import workbook from '../portal/pay-month-workbook.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import periods from '../pay-periods.js';
import {registerChangeNotice,changeNoticeStatuses,sendChangeNotice} from '../cloudflare-worker/src/timesheet-change-notice.js';
const admin={oid:'admin',isAdmin:true};
const settings={'2026-11':'2026-10-26','2027-01':'2026-12-28'};
const period=periods.createPayPeriods(settings);
async function fixture(t){
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 db.exec(readFileSync('cloudflare-worker/schema.sql','utf8'));
 db.exec(readFileSync('cloudflare-worker/migrations/0101_timesheet_change_notices.sql','utf8'));
 const env={TIMESHEET_CHANGE_NOTICES_ENABLED:'true',TIMESHEET_CHANGE_NOTICE_ENDPOINT:'https://formsubmit.co/ajax/fictional-target-only',
  DB:{prepare:sql=>({bind:(...args)=>({first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})})})}};
 const payloadJson=JSON.stringify({employeeEmail:'staff@example.test',payMonth:'2026-12',cycleStart:'2026-11-23',cycleEnd:'2026-12-27',payrollFriday:'2026-12-25',rows:[{note:'private note'}]});
 db.prepare("INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json) VALUES ('correction','staff','staff@example.test','Staff','timesheets','pay_month_correction','Submitted','now','now',?)").run(payloadJson);
 const input={recordId:'correction',ownerOid:'staff',ownerUpn:'staff@example.test',payloadJson};
 const ticket=await registerChangeNotice(env,admin,input,0);
 assert.ok(ticket?.id);
 assert.equal(await registerChangeNotice(env,admin,input,0),null);
 assert.equal(await registerChangeNotice(env,admin,input,1),null);
 const hash='a'.repeat(64);
 for(const [month,start] of Object.entries(settings)){
   db.prepare("INSERT INTO pay_month_start_settings VALUES(?,?,'admin','admin@example.test','now')").run(month,start);
 }
 db.exec("INSERT INTO private_timesheet_subjects VALUES('staff@example.test','staff','now')");
 db.exec(`INSERT INTO timesheet_original_filing_intents VALUES('intent','correction','staff','staff@example.test','${hash}','${hash}',1,'["2026-12-23"]','admin','now','later');
 INSERT INTO timesheet_private_original_reviews VALUES('review','intent','correction','staff','staff@example.test',1,'${hash}','${hash}','["2026-12-23"]','folder','file','v1','name.csv','admin','now','rows_match');
 INSERT INTO record_attachments VALUES('correction','attachment_record','file.json','application/json','source',6,'now');
 INSERT INTO dispatch_queue(record_id,status,queued_at,updated_at,next_attempt_at) VALUES('correction','queued','now','now','now');
 INSERT INTO timesheet_queue_source_guards VALUES('correction','staff@example.test',1,'source');
 INSERT INTO timesheet_held_review_evidence VALUES('correction',1,'source','["review"]');`);
 const authorize=()=>db.prepare(`INSERT INTO timesheet_reviewed_queue_authorizations VALUES('auth','correction','${hash}',1,'source',?,'["review"]','[]','[]',?,'2026-11-23','2026-12-27','admin','now')`).run(payloadJson,JSON.stringify(Object.entries(settings)));
 const status=async()=>{const rows=[{recordId:'correction'}];await changeNoticeStatuses(env,rows);return rows[0].changeNotice};
 return {db,env,ticket,authorize,status};
}
test('Accounts can retry an explicit rejection exactly once per displayed attempt',async t=>{
 const {db,env,ticket,authorize,status}=await fixture(t);
 let calls=0;
 const reject=async(url,options)=>{
  calls++;
  assert.equal(options.body.get('_cc'),'staff@example.test');
  assert.equal(options.redirect,'error');
  assert.doesNotMatch(JSON.stringify([...options.body]),/private note|attachment_record/);
  return Response.json({success:'false'});
 };
 assert.equal(await status(),undefined);
 await assert.rejects(sendChangeNotice(env,admin,ticket,period,reject),{status:409});
 authorize();
 assert.equal((await status()).state,'ready');
 const before=db.prepare('SELECT * FROM dispatch_queue').get();
 const sent=await Promise.allSettled([1,2].map(()=>sendChangeNotice(env,admin,ticket,period,reject)));
 assert.equal(sent.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(calls,1);
 assert.equal((await status()).state,'rejected');
 await assert.rejects(sendChangeNotice(env,admin,ticket,period,reject),{status:409});
 const again={id:ticket.id,attempts:1};
 await assert.rejects(sendChangeNotice(env,{oid:'staff'},again,period,reject),{status:403});
 await assert.rejects(sendChangeNotice(env,admin,{...again,to:'other@example.test'},period,reject),{status:409});
 const receipt=await sendChangeNotice(env,admin,again,period,async()=>Response.json({success:'true'}));
 assert.equal(receipt.state,'accepted');
 assert.equal((await status()).id,undefined);
 await assert.rejects(sendChangeNotice(env,admin,{...again,attempts:2},period,reject),{status:409});
 assert.deepEqual(db.prepare('SELECT * FROM dispatch_queue').get(),before);
 assert.equal(db.prepare('SELECT count(*) n FROM timesheet_change_notice_events').get().n,4);
 assert.equal(calls,1);
 db.exec("UPDATE dispatch_queue SET status='sending',attempts=1");
 assert.equal((await status()).state,'accepted');
 assert.equal((await status()).id,undefined);
 assert.throws(()=>db.exec("UPDATE records SET payload_json='{}'"),/handoff_in_progress/);
 db.exec("UPDATE dispatch_queue SET status='completed'");
 db.exec("UPDATE records SET payload_json='{}'");
 assert.equal(await status(),undefined);
});
for(const [label,respond] of Object.entries({timeout:()=>{throw Error('timeout')},empty:()=>new Response(''),
  http:()=>Response.json({success:false},{status:503}),unknown:()=>Response.json({ok:true})})){
 test('unconfirmed acceptance stays locked after '+label,async t=>{
   const {env,ticket,authorize,status}=await fixture(t);authorize();
   const receipt=await sendChangeNotice(env,admin,ticket,period,respond);
   assert.equal(receipt.state,'uncertain');
   assert.equal((await status()).id,undefined);
   await assert.rejects(sendChangeNotice(env,admin,{...ticket,attempts:1},period,respond),{status:409});
 });
}
test('a pay-month change between the initial lookup and the send claim holds the notice',async t=>{
 const {db,env,ticket,authorize,status}=await fixture(t);authorize();
 const prepare=env.DB.prepare;
 let changed=false,calls=0;
 env.DB.prepare=sql=>{
   if(sql.startsWith("UPDATE timesheet_change_notices SET state='sending'")){
     db.exec("UPDATE pay_month_start_settings SET start_date='2026-12-21' WHERE month_key='2027-01'");
     changed=true;
   }
   return prepare(sql);
 };
 await assert.rejects(sendChangeNotice(env,admin,ticket,period,async()=>{calls++;return Response.json({success:true})}),{status:409});
 assert.equal(changed,true);
 assert.equal(calls,0);
 assert.equal(await status(),undefined);
 assert.equal(db.prepare('SELECT attempts FROM timesheet_change_notices').get().attempts,0);
});
test('a lost provider acknowledgement cannot become a second attempt',async t=>{
 const {env,db,ticket,authorize,status}=await fixture(t);authorize();
 db.exec("CREATE TRIGGER fail_ack BEFORE UPDATE ON timesheet_change_notices WHEN NEW.state='accepted' BEGIN SELECT RAISE(ABORT,'simulated storage error'); END");
 await assert.rejects(sendChangeNotice(env,admin,ticket,period,async()=>Response.json({success:true})));
 assert.equal((await status()).state,'sending');
 assert.equal((await status()).id,undefined);
 await assert.rejects(sendChangeNotice(env,admin,ticket,period,async()=>Response.json({success:true})),{status:409});
});
for(const sql of ["UPDATE records SET status='Deleted'", "UPDATE dispatch_queue SET status='uncertain'",
  "UPDATE pay_month_start_settings SET start_date='2026-12-21' WHERE month_key='2027-01'",
  "INSERT INTO timesheet_original_filing_revocations VALUES('intent','admin','later')",
  "INSERT INTO timesheet_ownership_reviews VALUES(1,'correction',1,'"+'b'.repeat(64)+"','staff','admin','receipt','now')",
  "UPDATE record_attachments SET content_base64='changed'",
  "INSERT INTO timesheet_private_original_review_events(review_id,event_type,actor_oid,occurred_at) VALUES('review','revoked','admin','later')"]){
 test('changed record, queue, source or review blocks notification: '+sql.split(' ')[1],async t=>{
  const {db,env,ticket,authorize,status}=await fixture(t);authorize();
  let calls=0;
  const transport=async()=>{calls++;return Response.json({success:true})};
  await assert.rejects(sendChangeNotice(env,admin,ticket,periods.createPayPeriods({'2026-11':'2026-10-26'}),transport),{status:409});
  await assert.rejects(sendChangeNotice({...env,SYNTHETIC_TEST_SERVICE_ENABLED:'true'},admin,ticket,period,transport),{status:403});
  db.exec(sql);
  assert.equal(await status(),undefined);
  await assert.rejects(sendChangeNotice(env,admin,ticket,period,transport),{status:409});
  assert.equal(calls,0);
 });
}

async function manual(t) {
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 db.exec(readFileSync('cloudflare-worker/schema.sql','utf8'));
 const env={TIMESHEET_CHANGE_NOTICES_ENABLED:'true',TIMESHEET_CHANGE_NOTICE_ENDPOINT:'https://formsubmit.co/ajax/fictional-target-only',
  DB:{prepare:sql=>({bind:(...args)=>({first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:db.prepare(sql).run(...args)})})})}};
 env.DB.batch=async statements=>{
   db.exec('BEGIN');
   try{
     const results=[];
     for(const stmt of statements)results.push(await stmt.run());
     db.exec('COMMIT');
     return results;
   }catch(error){db.exec('ROLLBACK');throw error;}
 };
 const editedAt='2026-12-26T12:00:00Z';
 const payloadJson=JSON.stringify({editedAt,employeeEmail:'staff@example.test',payMonth:'2026-12',cycleStart:'2026-11-23',cycleEnd:'2026-12-27',payrollFriday:'2026-12-25',rows:[{date:'2026-12-23',start:'09:15',finish:'17:00',breakMinutes:30,note:'private note'}]});
 db.prepare("INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json) VALUES ('manual','staff','staff@example.test','Staff','timesheets','pay_month_correction','Submitted','now','now',?)").run(payloadJson);
 for(const [month,start] of Object.entries(settings))db.prepare("INSERT INTO pay_month_start_settings VALUES(?,?,'admin','admin@example.test','now')").run(month,start);
 const input={recordId:'manual',ownerOid:'staff',ownerUpn:'staff@example.test',payloadJson};
 const ticket=await registerChangeNotice(env,{oid:'editor'},input,0);
 const record=db.prepare('SELECT * FROM records').get();
 const data=JSON.parse(payloadJson);
 const [entry]=workbook.toWorkbookData({rows:data.rows.map(row=>({row}))},period.periodForMonth(data.payMonth)).dailyEntries;
 const source={recordId:record.record_id,employeeUpn:record.owner_upn,schemaVersion:2,mode:'replace-pay-month',submittedAt:editedAt,
   payMonth:data.payMonth,cycleStart:data.cycleStart,cycleEnd:data.cycleEnd,rows:[{
     recordId:'manual|'+entry.Date,date:entry.Date,startTime:entry.Start,finishTime:entry.Finish,breakMinutes:entry.Break,
     absenceReason:entry.Absence,totalMinutes:entry['Total hours'],workedHours:entry['Total hours']/60,note:entry.Notes,
     changeNote:'Edited by Accounts at '+editedAt
   }]};
 const attachments=[['attachment','file.xlsx','fixture'],['attachment_csv','file.csv','Date,Start'],['attachment_record','file.json',JSON.stringify(source)]]
   .map(([fieldName,fileName,value])=>({fieldName,fileName,contentBase64:Buffer.from(value).toString('base64')}));
 assert.equal((await queueRecordAttachments(env,record,{attachments},null,1)).queued,true);
 const status=async(who=admin)=>{const rows=[{recordId:'manual',status:'queued'}];await changeNoticeStatuses(env,rows,who);return rows[0].changeNotice};
 return {db,env,ticket,status};
}
test('a different Accounts reviewer can confirm a manual source and retry only a rejection',async t=>{
 const {db,env,ticket,status}=await manual(t);
 const info=await status();
 assert.equal(info?.state,'ready');
 assert.match(info.review,/^[a-f0-9]{64}$/);
 const reviewed={...ticket,review:info.review};
 let calls=0;
 const reject=async(url,options)=>{calls++;assert.doesNotMatch(JSON.stringify([...options.body]),/private note|09:15|attachment/);return Response.json({success:false})};
 await assert.rejects(sendChangeNotice(env,admin,ticket,period,reject),{status:409});
 for(const oid of ['editor','staff']){
   assert.equal((await status({oid,isAdmin:true}))?.id,undefined);
   await assert.rejects(sendChangeNotice(env,{oid,isAdmin:true},reviewed,period,reject),{status:409});
 }
 assert.equal(calls,0);
 await Promise.allSettled([1,2].map(()=>sendChangeNotice(env,admin,reviewed,period,reject)));
 assert.equal(calls,1);assert.equal((await status()).state,'rejected');
 const retry={...reviewed,attempts:1,review:(await status()).review};
 await sendChangeNotice(env,admin,retry,period,async()=>Response.json({success:true}));
 assert.equal((await status()).state,'accepted');
 assert.equal((await status()).id,undefined);
 assert.equal(db.prepare('SELECT attempts FROM dispatch_queue').get().attempts,0);
 assert.equal(db.prepare('SELECT count(*) n FROM timesheet_reviewed_queue_authorizations').get().n,0);
});
for (const outcome of ['accepted','rejected']) test('manual '+outcome+' history survives a new clock entry without allowing another send',async t=>{
 const {db,env,ticket,status}=await manual(t);
 await sendChangeNotice(env,admin,{...ticket,review:(await status()).review},period,async()=>Response.json({success:outcome==='accepted'}));
 const previous=await status();
 assert.equal(previous.state,outcome);
 if(outcome==='rejected')assert.ok(previous.review);
 db.exec(`INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json)
   VALUES ('next-clock','staff','staff@example.test','Staff','clock','clock_in','Submitted','later','later','{}')`);
 const history=await status();
 assert.equal(history?.state,outcome);
 assert.equal(history.id,undefined);
 assert.equal(history.review,undefined);
 if(outcome==='rejected'){
   let calls=0;
   await assert.rejects(sendChangeNotice(env,admin,{...ticket,attempts:1,review:previous.review},period,async()=>{calls++}),{status:409});
   assert.equal(calls,0);
 }
 db.exec("UPDATE record_attachments SET content_base64='other' WHERE field_name='attachment_record'");
 assert.equal(await status(),undefined);
});
test('manual email acceptance stays visible after handoff, without another send action',async t=>{
 const {db,env,ticket,status}=await manual(t);
 await sendChangeNotice(env,admin,{...ticket,review:(await status()).review},period,async()=>Response.json({success:true}));
 db.exec("UPDATE dispatch_queue SET status='sent',attempts=1,last_sent_at='later'; UPDATE records SET status='Sent'");
 const result=await status();
 assert.equal(result?.state,'accepted');
 assert.equal(result.id,undefined);
 assert.equal(result.review,undefined);
 db.exec("UPDATE records SET payload_json=json_set(payload_json,'$.rows[0].start','09:30')");
 assert.equal(await status(),undefined);
});
for (const sql of [
 "UPDATE record_attachments SET content_base64='other' WHERE field_name='attachment_record'",
 "UPDATE record_attachments SET content_base64='other' WHERE field_name='attachment_csv'",
 "UPDATE records SET employee_name='Changed'",
 "UPDATE dispatch_queue SET attempts=1",
 "INSERT INTO timesheet_import_source_days VALUES('import','staff','staff@example.test','2026-12-23')",
 "UPDATE pay_month_start_settings SET start_date='2026-12-21' WHERE month_key='2027-01'"
]) test('manual review expires on '+sql,async t=>{
 const {db,env,ticket,status}=await manual(t);
 const review=(await status()).review;
 db.exec(sql);
 let calls=0;
 await assert.rejects(sendChangeNotice(env,admin,{...ticket,review},period,async()=>{calls++;}),{status:409});
 assert.equal(calls,0);
});
