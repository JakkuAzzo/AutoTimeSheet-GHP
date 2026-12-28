import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { processEnquiryTaskQueue } from '../cloudflare-worker/src/enquiry-task-queue.js';
import { taskAttachmentsEndpoint } from '../cloudflare-worker/src/task-attachments.js';

if (!process.env.GMT_SCHEMA_SNAPSHOT || !process.env.GMT_SCHEMA_VIEWS || !process.env.GMT_MINIFLARE_MODULE) throw new Error('Supply schema, view and Miniflare paths');
const {Miniflare,convertV4MiniflareOptions}=createRequire(import.meta.url)(process.env.GMT_MINIFLARE_MODULE);
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-09-10',d1Databases:['DB'],r2Buckets:['TASK_ATTACHMENTS']}));
try {
  const db=await mf.getD1Database('DB');
  const schema=[...JSON.parse(readFileSync(process.env.GMT_SCHEMA_SNAPSHOT,'utf8')),...JSON.parse(readFileSync(process.env.GMT_SCHEMA_VIEWS,'utf8'))];
  const generated=new Set(['sqlite_sequence','job_card_archive_fts_config','job_card_archive_fts_content','job_card_archive_fts_data','job_card_archive_fts_docsize','job_card_archive_fts_idx']);
  for (const object of schema) if(!generated.has(object.name) && !object.name.startsWith('_cf_')) {
    try { await db.prepare(object.sql).run(); } catch (error) { throw new Error(`Could not create ${object.type} ${object.name}: ${error.message}`); }
  }
  const old={id:'old-enquiry',kind:'enquiries',action:'customer_enquiry',status:'New',payload:{message:'Historical synthetic enquiry'}};
  async function insert(record) { await db.prepare('INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(record.id,'creator','creator@example.test','Synthetic Creator',record.kind,record.action,record.status,'2026-12-14','2026-12-14',JSON.stringify(record.payload)).run(); }
  await insert(old);
  for(const name of ['0057_task_attachments.sql','0058_task_record_links.sql','0059_enquiry_task_queue.sql','0060_task_estimate_refs.sql']) {
    const source=readFileSync(new URL('../cloudflare-worker/migrations/'+name,import.meta.url),'utf8');let statement='',trigger=false;
    for(const line of source.split('\n')) {
      if(/^\s*(--|PRAGMA\b)/i.test(line)||!line.trim())continue;
      statement+=line+'\n';if(/^\s*CREATE\s+TRIGGER\b/i.test(line))trigger=true;
      if((trigger&&/^\s*END;\s*$/i.test(line))||(!trigger&&/;\s*$/.test(line))) {await db.prepare(statement).run();statement='';trigger=false;}
    }
    assert.equal(statement.trim(),'');
  }
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM enquiry_task_queue').first()).n,0,'old enquiries remain untouched');
  await insert({id:'synthetic-task',kind:'tasks',action:'create_request',status:'Pending approval',payload:{title:'Synthetic task',taskVisibility:'private',assigneeUpn:'worker@example.test'}});
  const env={DB:db,TASK_ATTACHMENTS:await mf.getR2Bucket('TASK_ATTACHMENTS')};
  const identity={oid:'creator',upn:'creator@example.test'};
  const authorize=async id=>db.prepare('SELECT * FROM records WHERE record_id=?').bind(id).first();
  const bytes=new TextEncoder().encode('synthetic attachment');
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
  const base='https://example.test/api/tasks/synthetic-task/attachments';
  const reservation=await taskAttachmentsEndpoint(new Request(base,{method:'POST',body:JSON.stringify({fileName:'sample.txt',sizeBytes:bytes.length,sha256:digest})}),env,identity,authorize);
  assert.equal(reservation.status,201);
  const id=(await reservation.json()).attachmentId;
  const upload=await taskAttachmentsEndpoint(new Request(`${base}/${id}/content`,{method:'PUT',body:bytes}),env,identity,authorize);
  assert.equal(upload.status,200);
  const download=await taskAttachmentsEndpoint(new Request(`${base}/${id}/content`),env,identity,authorize);
  assert.equal(await download.text(),'synthetic attachment');
  await insert({id:'new-enquiry',kind:'enquiries',action:'customer_enquiry',status:'New',payload:{customerName:'Synthetic',message:'Please call'}});
  const result=await processEnquiryTaskQueue({DB:db,ENQUIRY_TASK_VISIBILITY:'all_staff'},['creator@example.test']);
  assert.equal(result.processed,1);
  const task=await db.prepare('SELECT r.payload_json FROM enquiry_task_queue q JOIN records r ON r.record_id=q.task_id WHERE q.enquiry_id=?').bind('new-enquiry').first();
  assert.equal(JSON.parse(task.payload_json).priority,'High');
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
  console.log('D1 emulator with production schema snapshot: task insert and enquiry conversion PASS');
} finally { await mf.dispose(); }
