import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { processEnquiryTaskQueue } from '../cloudflare-worker/src/enquiry-task-queue.js';

// Opt-in schema-only snapshot from an authorised read. This creates an empty
// in-memory database; no customer rows or provider connections are used.
if (!process.env.GMT_SCHEMA_SNAPSHOT || !process.env.GMT_SCHEMA_VIEWS) throw new Error('Supply schema and view snapshots');
const objects = [...JSON.parse(readFileSync(process.env.GMT_SCHEMA_SNAPSHOT,'utf8')), ...JSON.parse(readFileSync(process.env.GMT_SCHEMA_VIEWS,'utf8'))];
const internal = new Set(['sqlite_sequence','job_card_archive_fts_config','job_card_archive_fts_content','job_card_archive_fts_data','job_card_archive_fts_docsize','job_card_archive_fts_idx']);
const sql = new DatabaseSync(':memory:');
for (const object of objects) if (!internal.has(object.name)) sql.exec(object.sql);
const db = { prepare(query) { return { bind(...args) { return {
  async all() { return {results:sql.prepare(query).all(...args)}; },
  async first() { return sql.prepare(query).get(...args) || null; },
  async run() { return {meta:{changes:sql.prepare(query).run(...args).changes}}; }
}; } }; }, async batch(statements) {
  sql.exec('BEGIN'); try { const results=[]; for (const statement of statements) results.push(await statement.run()); sql.exec('COMMIT'); return results; }
  catch(error) { sql.exec('ROLLBACK'); throw error; }
} };
const insert=sql.prepare('INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)');
const add=(id,kind,payload)=>insert.run(id,'creator','creator@example.test','Synthetic Creator',kind,kind==='tasks'?'create_request':'customer_enquiry',kind==='tasks'?'Pending approval':'New','2026-12-14','2026-12-14',JSON.stringify(payload));
add('old-enquiry','enquiries',{message:'Synthetic historical enquiry'});
for (const name of ['0057_task_attachments.sql','0058_task_record_links.sql','0059_enquiry_task_queue.sql','0060_task_estimate_refs.sql']) sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/'+name,import.meta.url),'utf8'));
assert.equal(sql.prepare('SELECT count(*) n FROM enquiry_task_queue').get().n,0,'migration does not backfill old enquiries');
const trackedTables=['timesheet_owner_revisions','timesheet_review_record_revisions','timesheet_publication_attempts','timesheet_publication_candidates','timesheet_publication_completions'];
const counts=()=>trackedTables.map(table=>sql.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n);
const before=counts();
add('synthetic-task','tasks',{title:'Synthetic task',taskVisibility:'private',assigneeUpn:'worker@example.test',taskProgress:'to_do'});
sql.prepare('UPDATE records SET payload_json=? WHERE record_id=?').run(JSON.stringify({title:'Synthetic task',taskVisibility:'private',assigneeUpn:'worker@example.test',taskProgress:'in_progress'}),'synthetic-task');
add('new-enquiry','enquiries',{customerName:'Synthetic',customerEmail:'synthetic@example.test',message:'Please call'});
assert.equal((await processEnquiryTaskQueue({DB:db,ENQUIRY_TASK_VISIBILITY:'all_staff'},['creator@example.test'])).processed,1);
const task=sql.prepare("SELECT r.payload_json FROM enquiry_task_queue q JOIN records r ON r.record_id=q.task_id WHERE q.enquiry_id='new-enquiry'").get();
assert.equal(JSON.parse(task.payload_json).priority,'High');
assert.deepEqual(counts(),before,'task and enquiry operations do not create timesheet workflow records in this empty synthetic database');
assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(),[]);
sql.close();
console.log('Production schema snapshot: task operations and enquiry conversion PASS (empty synthetic data)');
