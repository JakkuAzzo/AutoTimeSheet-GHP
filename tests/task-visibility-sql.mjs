import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { taskVisibilityPredicate, sharedTaskScopePredicate } from '../cloudflare-worker/src/task-visibility.js';
const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE records (record_id TEXT, kind TEXT, owner_oid TEXT, payload_json TEXT)');
const insert = db.prepare('INSERT INTO records VALUES (?, ?, ?, ?)');
insert.run('private', 'tasks', 'creator', JSON.stringify({taskVisibility:'private',assigneeUpn:'worker@example.com'}));
insert.run('shared', 'tasks', 'creator', JSON.stringify({taskVisibility:'all_staff',assigneeUpn:'worker@example.com'}));
insert.run('ownerless-shared', 'tasks', '', JSON.stringify({taskVisibility:'all_staff',assigneeUpn:'worker@example.com'}));
insert.run('ownerless-private', 'tasks', '', JSON.stringify({taskVisibility:'private',assigneeUpn:'worker@example.com'}));
insert.run('null-owner-shared', 'tasks', null, JSON.stringify({taskVisibility:'all_staff',assigneeUpn:'worker@example.com'}));
insert.run('unknown', 'tasks', 'creator', JSON.stringify({taskVisibility:'invalid'}));
insert.run('broken', 'tasks', 'creator', '{bad json');
insert.run('array', 'tasks', 'creator', '[]');
insert.run('null', 'tasks', 'creator', 'null');
insert.run('legacy', 'tasks', 'creator', '{}');
insert.run('other', 'timesheets', 'creator', '{}');
function rows(identity, roster) {
  const p = taskVisibilityPredicate(identity, roster);
  return db.prepare(`SELECT record_id FROM records r WHERE ${p.sql} ORDER BY record_id`).all(...p.bindings).map(row => row.record_id);
}
assert.deepEqual(rows({oid:'creator',upn:'creator@example.com'}, []), ['legacy','other','private','shared']);
assert.deepEqual(rows({oid:'worker',upn:'worker@example.com'}, ['worker@example.com']), ['legacy','other','private','shared']);
assert.deepEqual(rows({oid:'other',upn:'other@example.com',isAdmin:true}, ['other@example.com']), ['legacy','other','private','shared']);
assert.deepEqual(rows({oid:'outside',upn:'outside@example.com',isAdmin:true}, []), ['legacy','other','private','shared']);
assert.deepEqual(rows(null, []), ['legacy','other']);
assert.deepEqual(rows({oid:"x' OR 1=1 --",upn:'outside@example.com'}, []), ['legacy','other'], 'identity values remain parameters');
assert.deepEqual(rows({oid:'creator',upn:''}, []), ['legacy','other'], 'incomplete identity cannot read a new task');
const limited = taskVisibilityPredicate({oid:'other',upn:'other@example.com'}, ['other@example.com']);
assert.deepEqual(db.prepare(`SELECT record_id FROM records r WHERE ${limited.sql} ORDER BY record_id LIMIT 1 OFFSET 2`).all(...limited.bindings).map(row => row.record_id), ['private'], 'filtering happens before pagination');
function scopedRows(identity, roster) {
  const scope = sharedTaskScopePredicate(identity, roster);
  const filter = taskVisibilityPredicate(identity, roster);
  return db.prepare(`SELECT record_id FROM records r WHERE (r.owner_oid = ? OR ${scope.sql}) AND ${filter.sql} ORDER BY record_id`).all(identity.oid, ...scope.bindings, ...filter.bindings).map(row => row.record_id);
}
assert.deepEqual(scopedRows({oid:'worker',upn:'worker@example.com'}, ['worker@example.com']), ['private','shared']);
assert.deepEqual(scopedRows({oid:'other',upn:'other@example.com'}, ['other@example.com']), ['private','shared']);
assert.deepEqual(scopedRows({oid:'outside',upn:'outside@example.com'}, []), []);
assert.deepEqual(scopedRows({oid:'admin',upn:'admin@example.com',isAdmin:true}, []), ['private','shared'], 'full admins can retrieve valid private tasks before pagination');
console.log('Task visibility SQL: PASS');
