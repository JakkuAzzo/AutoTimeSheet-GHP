import {createRequire} from 'node:module';import {readFile} from 'node:fs/promises';import {fileURLToPath} from 'node:url';import {resolve} from 'node:path';import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const packagePath=process.env.GMT_MINIFLARE_MODULE;
if(!packagePath) throw new Error('Set GMT_MINIFLARE_MODULE to an installed Miniflare package path');
const {Miniflare,convertV4MiniflareOptions}=require(packagePath);
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const {taskAttachmentsEndpoint}=await import('../cloudflare-worker/src/task-attachments.js');
const {processEnquiryTaskQueue}=await import('../cloudflare-worker/src/enquiry-task-queue.js');
const {ingestFlowEnquiry}=await import('../cloudflare-worker/src/enquiry-flow-intake.js');
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-09-10',d1Databases:['DB'],r2Buckets:['TASK_ATTACHMENTS']}));
try {const db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('TASK_ATTACHMENTS');
 await db.exec("CREATE TABLE records(record_id TEXT PRIMARY KEY,owner_oid TEXT,owner_upn TEXT,employee_name TEXT,kind TEXT,action TEXT,status TEXT,start_date TEXT,end_date TEXT,record_date TEXT,submitted_at TEXT,updated_at TEXT,issue TEXT,payload_json TEXT); CREATE TABLE estimate_index(canonical_id TEXT PRIMARY KEY); CREATE TABLE record_versions(record_id TEXT, owner_oid TEXT,payload_json TEXT,changed_at TEXT,changed_by_oid TEXT)");
 for(const name of ['0057_task_attachments.sql','0058_task_record_links.sql','0059_enquiry_task_queue.sql','0060_task_estimate_refs.sql']) {
  const file=await readFile(root+'/cloudflare-worker/migrations/'+name,'utf8');let statement='',inTrigger=false;
  for(const line of file.split('\n')) {
    if(/^\s*(--|PRAGMA\b)/i.test(line) || !line.trim()) continue;
    statement+=line+'\n';if(/^\s*CREATE\s+TRIGGER\b/i.test(line)) inTrigger=true;
    if((inTrigger && /^\s*END;\s*$/i.test(line)) || (!inTrigger && /;\s*$/.test(line))) {await db.prepare(statement).run();statement='';inTrigger=false;}
  }
  if(statement.trim()) throw new Error('Incomplete migration: '+name);
 }
 await db.prepare("INSERT INTO records(record_id,owner_oid,owner_upn,kind,status,payload_json) VALUES (?,?,?,?,?,?)").bind('enquiry-1','creator','creator@example.test','enquiries','New',JSON.stringify({customerName:'Synthetic Customer',message:'Please contact me'})).run();
 assert.equal((await db.prepare('SELECT state FROM enquiry_task_queue WHERE enquiry_id=?').bind('enquiry-1').first()).state,'pending','enquiry insertion queues work atomically');
 const enquiryEnv={DB:db,ENQUIRY_TASK_VISIBILITY:'all_staff'};
 assert.deepEqual(await processEnquiryTaskQueue({DB:db},['creator@example.test']),{processed:0,failed:0,configured:false});
 assert.equal((await db.prepare('SELECT state FROM enquiry_task_queue WHERE enquiry_id=?').bind('enquiry-1').first()).state,'pending');
 assert.deepEqual(await processEnquiryTaskQueue(enquiryEnv,['other@example.test']),{processed:0,failed:1,configured:true});
 assert.equal((await db.prepare('SELECT state FROM enquiry_task_queue WHERE enquiry_id=?').bind('enquiry-1').first()).state,'pending','unauthorized creator remains queued for retry');
 assert.deepEqual(await processEnquiryTaskQueue(enquiryEnv,['creator@example.test']),{processed:1,failed:0,configured:true});
 const queued=await db.prepare('SELECT state,task_id FROM enquiry_task_queue WHERE enquiry_id=?').bind('enquiry-1').first();
 assert.equal(queued.state,'created');
 const created=await db.prepare('SELECT owner_oid,kind,payload_json FROM records WHERE record_id=?').bind(queued.task_id).first();
 assert.equal(created.owner_oid,'creator');assert.equal(created.kind,'tasks');
 const task=JSON.parse(created.payload_json);assert.equal(task.priority,'High');assert.equal(task.taskVisibility,'all_staff');assert.equal(task.taskBody,'Please contact me');
 assert.deepEqual(await processEnquiryTaskQueue(enquiryEnv,['creator@example.test']),{processed:0,failed:0,configured:true});
 assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='tasks'").first()).count,1,'replay does not duplicate tasks');
 const intakeEnv={...enquiryEnv,ENQUIRY_INTAKE_OIDS:'creator',ENQUIRY_INTAKE_MAILBOXES:'intake@example.test',ENQUIRY_INTAKE_AUDIENCES:'api-synthetic',ENQUIRY_INTAKE_CLIENT_IDS:'flow-client',ENQUIRY_INTAKE_SCOPE:'intake.write'};
 const actor={oid:'creator',upn:'creator@example.test',taskStaffUpns:['creator@example.test'],aud:'api-synthetic',clientId:'flow-client',scopes:['intake.write']};
 const submission={recordId:'enquiry-synthetic-12345',mailbox:'intake@example.test',outlookMessageId:'synthetic-mail-1',action:'website_enquiry',customerName:'Synthetic Customer',customerEmail:'customer@example.test',requestType:'General enquiry',message:'Synthetic intake message'};
 const ingest=(input,who=actor)=>ingestFlowEnquiry(null,intakeEnv,who,async()=>input);
 assert.deepEqual(await ingest(submission),{record_id:submission.recordId,created:true});
 assert.deepEqual(await ingest({...submission,outlookMessageId:'synthetic-mail-2'}),{record_id:submission.recordId,created:false},'mailbox redelivery is idempotent');
 await assert.rejects(ingest({...submission,message:'Changed message'}),error=>error.status===409);
 await assert.rejects(ingest({...submission,recordId:'enquiry-synthetic-98765'},{...actor,oid:'not-allowed'}),error=>error.status===403);
 assert.deepEqual(await processEnquiryTaskQueue(enquiryEnv,['creator@example.test']),{processed:1,failed:0,configured:true});
 const received=await db.prepare('SELECT task_id,state FROM enquiry_task_queue WHERE enquiry_id=?').bind(submission.recordId).first();
 const receivedTask=JSON.parse((await db.prepare('SELECT payload_json FROM records WHERE record_id=?').bind(received.task_id).first()).payload_json);
 assert.equal(received.state,'created');assert.equal(receivedTask.priority,'High');assert.match(receivedTask.taskBody,/Synthetic intake message/);
 const emailHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('intake@example.test\nsynthetic-direct-mail'))),byte=>byte.toString(16).padStart(2,'0')).join('');
 const directEmail={...submission,recordId:'enquiry-email-'+emailHash,outlookMessageId:'synthetic-direct-mail',action:'email_enquiry',requestType:'Email enquiry',message:'Synthetic direct customer enquiry'};
 await assert.rejects(ingest({...directEmail,recordId:'enquiry-email-wrong-12345'}),error=>error.status===400,'a direct email cannot use an arbitrary source ID');
 assert.deepEqual(await ingest({...directEmail,recordId:undefined}),{record_id:directEmail.recordId,created:true},'Worker derives a deterministic ID for a flow without a hash connector');
 assert.deepEqual(await ingest(directEmail),{record_id:directEmail.recordId,created:false},'direct email redelivery is idempotent');
 await assert.rejects(ingest({...directEmail,message:'Different content'}),error=>error.status===409,'changed content cannot replace an accepted enquiry');
 await assert.rejects(ingest({...directEmail,outlookMessageId:'different-message'}),error=>error.status===400,'the message identity is bound to the deterministic ID');
 assert.deepEqual(await processEnquiryTaskQueue(enquiryEnv,['creator@example.test']),{processed:1,failed:0,configured:true});
 const emailQueue=await db.prepare('SELECT task_id,state FROM enquiry_task_queue WHERE enquiry_id=?').bind(directEmail.recordId).first();
 const emailTask=JSON.parse((await db.prepare('SELECT payload_json FROM records WHERE record_id=?').bind(emailQueue.task_id).first()).payload_json);
 assert.equal(emailQueue.state,'created');assert.equal(emailTask.priority,'High');assert.match(emailTask.taskBody,/Synthetic direct customer enquiry/);
 await db.prepare('INSERT INTO estimate_index(canonical_id) VALUES (?)').bind('synthetic-estimate').run();
 await db.prepare('INSERT INTO task_estimate_refs(reference,canonical_id) VALUES (?,?)').bind('synthetic-reference','synthetic-estimate').run();
 assert.equal((await db.prepare('SELECT canonical_id FROM task_estimate_refs WHERE reference=?').bind('synthetic-reference').first()).canonical_id,'synthetic-estimate');
 const payload=JSON.stringify({taskVisibility:'private',assigneeUpn:'worker@example.test'});
 await db.prepare("INSERT INTO records(record_id,owner_oid,kind,status,payload_json) VALUES (?,?,?,?,?)").bind('task-1','creator','tasks','Pending approval',payload).run();
 const env={DB:db,TASK_ATTACHMENTS:bucket},identity={oid:'creator',upn:'creator@example.test'};
 async function auth(id,actor){const row=await db.prepare('SELECT * FROM records WHERE record_id=?').bind(id).first();if(!row||row.owner_oid!==actor.oid)throw Object.assign(new Error('forbidden'),{status:403});return row;}
 async function call(path,method,body){const req=new Request('https://example.test'+path,{method,...(body?{body}: {})});return taskAttachmentsEndpoint(req,env,identity,auth);}
 const bytes=new TextEncoder().encode('synthetic attachment');const sha=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
 const res=await call('/api/tasks/task-1/attachments','POST',JSON.stringify({fileName:'sample.txt',sizeBytes:bytes.length,sha256:sha}));const reservation=await res.json();assert.equal(res.status,201);
 const uploaded=await call(`/api/tasks/task-1/attachments/${reservation.attachmentId}/content`,'PUT',bytes);assert.equal(uploaded.status,200);
 const downloaded=await call(`/api/tasks/task-1/attachments/${reservation.attachmentId}/content`,'GET');assert.equal(await downloaded.text(),'synthetic attachment');
 const versions=await db.batch([db.prepare('UPDATE records SET payload_json=? WHERE record_id=?').bind('{}','task-1'),db.prepare('INSERT INTO record_versions SELECT ?,?,?,?,? WHERE changes()=1').bind('task-1','creator',payload,'now','creator')]);assert.deepEqual(versions.map(x=>x.meta.changes),[1,1]);
 const conflict=await db.batch([db.prepare('UPDATE records SET payload_json=? WHERE record_id=? AND payload_json=?').bind('stale','task-1','incorrect'),db.prepare('INSERT INTO record_versions SELECT ?,?,?,?,? WHERE changes()=1').bind('task-1','creator','bad','now','creator')]);assert.deepEqual(conflict.map(x=>x.meta.changes),[0,0]);
 await db.prepare("CREATE TRIGGER reject_audit BEFORE INSERT ON record_versions BEGIN SELECT RAISE(ABORT,'synthetic'); END").run();
 await assert.rejects(db.batch([db.prepare('UPDATE records SET payload_json=? WHERE record_id=?').bind('must-rollback','task-1'),db.prepare('INSERT INTO record_versions SELECT ?,?,?,?,? WHERE changes()=1').bind('task-1','creator','old','now','creator')]));
 assert.equal((await db.prepare('SELECT payload_json FROM records WHERE record_id=?').bind('task-1').first()).payload_json,'{}');
 console.log('Miniflare intake, enquiry conversion, D1 migrations, attachment lifecycle, and atomic audit: PASS');
} finally {await mf.dispose();}
