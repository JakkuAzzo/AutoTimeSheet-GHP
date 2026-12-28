import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { saveRecord, normaliseInput } from '../cloudflare-worker/src/index.js';
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE records(record_id TEXT PRIMARY KEY, owner_oid TEXT, owner_upn TEXT, employee_name TEXT, kind TEXT, action TEXT, status TEXT, start_date TEXT, end_date TEXT, record_date TEXT, submitted_at TEXT, updated_at TEXT, issue TEXT, payload_json TEXT); CREATE TABLE record_versions(record_id TEXT, owner_oid TEXT, payload_json TEXT, changed_at TEXT, changed_by_oid TEXT);`);
const old=JSON.stringify({title:'old',taskVisibility:'all_staff',assigneeUpn:''});
const next=JSON.stringify({title:'old',taskVisibility:'private',assigneeUpn:''});
db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('task-1','creator','creator@example.com','Creator','tasks','create_request','Pending approval','','','','2026-12-01','2026-12-01','',old);
const existing=db.prepare('SELECT * FROM records').get();
const identity={oid:'creator',upn:'creator@example.com',name:'Creator',taskStaffUpns:['creator@example.com']};
const input=normaliseInput({recordId:'task-1',kind:'tasks',action:'update_request',payload:{title:'stale edit'}},identity,existing);
const DB = {
  prepare(sql) {
    return { bind(...args) { return { async run() { const r=db.prepare(sql).run(...args); return {meta:{changes:r.changes}}; } }; } };
  },
  async batch(statements) {
    db.prepare('UPDATE records SET payload_json=? WHERE record_id=?').run(next,'task-1');
    db.exec('BEGIN');
    try { const result=[]; for (const statement of statements) result.push(await statement.run()); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
};
const env={DB};
await assert.rejects(saveRecord(env,input,identity,existing), e=>e.status===409, 'concurrent visibility change must not be overwritten');
assert.equal(JSON.parse(db.prepare('SELECT payload_json FROM records').get().payload_json).taskVisibility,'private');
assert.equal(db.prepare('SELECT count(*) AS n FROM record_versions').get().n,0,'conflicting update does not create an audit snapshot');
console.log('Task visibility race: PASS');
