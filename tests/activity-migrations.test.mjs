import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const db=new DatabaseSync(':memory:');
db.exec("CREATE TABLE records(record_id TEXT PRIMARY KEY,payload_json TEXT NOT NULL); INSERT INTO records VALUES('existing','preserve');");
const migration=name=>db.exec(readFileSync(new URL('../cloudflare-worker/migrations/'+name,import.meta.url),'utf8'));
for(const name of ['0024_activity_log.sql','0025_activity_contract.sql','0026_record_activity_revision.sql','0027_receivables_pending_images.sql','0028_provider_operations.sql']) migration(name);
for(const [id,target,state] of [['pending','invoice-pending','pending'],['unresolved','invoice-unresolved','unresolved'],['confirmed','invoice-confirmed','confirmed']]) db.prepare('INSERT INTO xero_activity_operations (operation_id,tenant_id,target_id,action,request_fingerprint,actor_oid,actor_upn,actor_name,state,phase,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id,'fixture-tenant',target,'update','a'.repeat(64),'fixture-oid','fixture@example.test','Fixture',state,'started','2026-12-14T00:00:00.000Z','2026-12-14T00:00:00.000Z');
for(const name of ['0029_activity_access.sql','0030_provider_acknowledgement.sql','0031_activity_query_indexes.sql','0032_provider_review_resolution.sql']) migration(name);
assert.equal(db.prepare('SELECT payload_json FROM records WHERE record_id=?').get('existing').payload_json,'preserve');
assert.equal(db.prepare('SELECT activity_revision FROM records WHERE record_id=?').get('existing').activity_revision,1);
db.prepare('UPDATE records SET payload_json=? WHERE record_id=?').run('changed','existing');
assert.equal(db.prepare('SELECT activity_revision FROM records WHERE record_id=?').get('existing').activity_revision,2);
assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='portal_activity_actor_scope'").get());
assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='xero_activity_active_target'").get());
assert.deepEqual(db.prepare('SELECT operation_id,state,acknowledged,reviewed FROM xero_activity_operations ORDER BY operation_id').all().map(row=>({...row})),[
 {operation_id:'confirmed',state:'confirmed',acknowledged:0,reviewed:0},
 {operation_id:'pending',state:'pending',acknowledged:0,reviewed:0},
 {operation_id:'unresolved',state:'unresolved',acknowledged:0,reviewed:0}
]);
for(const target of ['invoice-confirmed','invoice-pending','invoice-unresolved']) assert.throws(()=>db.prepare("INSERT INTO xero_activity_operations (operation_id,tenant_id,target_id,action,request_fingerprint,actor_oid,actor_upn,actor_name,state,phase,created_at,updated_at) VALUES (?,?,?,'update',?,'fixture-oid','fixture@example.test','Fixture','pending','started',?,?)").run('duplicate-'+target,'fixture-tenant',target,'a'.repeat(64),'2026-12-14T00:00:00.000Z','2026-12-14T00:00:00.000Z'),/UNIQUE constraint/);
const fresh=new DatabaseSync(':memory:');fresh.exec(readFileSync(new URL('../cloudflare-worker/schema.sql',import.meta.url),'utf8'));
for(const table of ['xero_activity_operations','xero_activity_operation_reviews','receivables_pending_images','portal_activity_viewers','portal_activity']) {
 const columns=database=>database.prepare(`PRAGMA table_info(${table})`).all().map(({name,type,notnull,dflt_value,pk})=>({name,type,notnull,dflt_value,pk}));
 assert.deepEqual(columns(fresh),columns(db),`${table} bootstrap schema must match the migration sequence`);
}
console.log('activity forward migration sequence passed');
