import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// The current schema is the pre-task baseline; estimate_index is maintained
// by its separate migration. All rows and identifiers below are fictional.
const sql = new DatabaseSync(':memory:');
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
sql.exec(read('../cloudflare-worker/schema.sql'));
sql.exec(read('../cloudflare-worker/migrations/0007_estimate_index.sql'));
// The task worktree predates main's 0023; the refreshed candidate's schema
// already includes it. Bring either synthetic baseline to the same state.
if (!sql.prepare('PRAGMA table_info(receivables_cell_records)').all().some(column=>column.name==='updated_at')) {
  const migration = new URL('../cloudflare-worker/migrations/0023_receivables_entry_edits.sql', import.meta.url);
  sql.exec(existsSync(migration) ? readFileSync(migration,'utf8') : execFileSync('git',['show','origin/main:cloudflare-worker/migrations/0023_receivables_entry_edits.sql'],{encoding:'utf8'}));
}
const insert = sql.prepare(`INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json)
  VALUES (?,?,?,?,?,?,?,?,?,?)`);
insert.run('existing-task','creator','creator@example.test','Creator','tasks','create_request','Pending approval','2026-12-01','2026-12-01',JSON.stringify({title:'Existing task'}));
insert.run('existing-enquiry','creator','creator@example.test','Creator','enquiries','customer_enquiry','New','2026-12-01','2026-12-01',JSON.stringify({message:'Existing enquiry'}));
sql.prepare("INSERT INTO estimate_index(canonical_id,source) VALUES (?,?)").run('existing-estimate','app');
sql.prepare("INSERT INTO receivables_cell_records(id,tenant_id,invoice_id,field,message,created_at,created_by,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?)")
  .run('existing-note','synthetic-tenant','invoice','notes','Keep this note','2026-12-01','creator','2026-12-02','editor');
for (const name of ['0057_task_attachments.sql','0058_task_record_links.sql','0059_enquiry_task_queue.sql','0060_task_estimate_refs.sql','0061_task_sync_outbox.sql']) {
  sql.exec(read(`../cloudflare-worker/migrations/${name}`));
}
assert.equal(JSON.parse(sql.prepare('SELECT payload_json FROM records WHERE record_id=?').get('existing-task').payload_json).title,'Existing task');
assert.equal(sql.prepare('SELECT COUNT(*) n FROM task_sync_outbox').get().n,0,'applying migrations does not send historic tasks to Microsoft 365');
assert.equal(JSON.parse(sql.prepare('SELECT payload_json FROM records WHERE record_id=?').get('existing-enquiry').payload_json).message,'Existing enquiry');
assert.equal(sql.prepare('SELECT COUNT(*) n FROM enquiry_task_queue').get().n,0,'historical enquiries are not automatically backfilled');
assert.deepEqual({...sql.prepare('SELECT message,updated_at,updated_by FROM receivables_cell_records WHERE id=?').get('existing-note')},
  {message:'Keep this note',updated_at:'2026-12-02',updated_by:'editor'});
insert.run('new-enquiry','creator','creator@example.test','Creator','enquiries','customer_enquiry','New','2026-12-03','2026-12-03',JSON.stringify({message:'New enquiry'}));
assert.equal(sql.prepare('SELECT state FROM enquiry_task_queue WHERE enquiry_id=?').get('new-enquiry').state,'pending');
sql.prepare('INSERT INTO task_estimate_refs(reference,canonical_id) VALUES (?,?)').run('synthetic-ref','existing-estimate');
assert.equal(sql.prepare('SELECT canonical_id FROM task_estimate_refs WHERE reference=?').get('synthetic-ref').canonical_id,'existing-estimate');
assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(),[]);
sql.close();
console.log('Task migrations preserve existing synthetic data and queue new enquiries: PASS');
