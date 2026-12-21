import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE records (
  record_id TEXT PRIMARY KEY, owner_oid TEXT, owner_upn TEXT, employee_name TEXT,
  kind TEXT, action TEXT, status TEXT, start_date TEXT, end_date TEXT, record_date TEXT,
  submitted_at TEXT, updated_at TEXT, issue TEXT, payload_json TEXT, created_at TEXT
);
INSERT INTO records VALUES ('task-a', 'owner', 'owner@example.test', 'Example', 'tasks', 'create_request',
  'Pending approval', NULL, NULL, '2099-01-01', '2026-01-01', 'old-version', '', '{"title":"Keep this"}', '2026-01-01');
INSERT INTO records VALUES ('leave-a', 'owner', 'owner@example.test', 'Example', 'calendar', 'create_request',
  'Pending approval', NULL, NULL, '2099-01-01', '2026-01-01', 'old-version', '', '{}', '2026-01-01');`);
db.exec(readFileSync(new URL('../cloudflare-worker/migrations/0026_task_activation_audit.sql', import.meta.url), 'utf8'));

const update = db.prepare("UPDATE records SET status = 'Active', updated_at = ? WHERE record_id = ? AND status = 'Pending approval' AND updated_at = ?");
assert.equal(update.run('new-version', 'task-a', 'stale-version').changes, 0, 'a concurrent change is not overwritten');
assert.equal(update.run('new-version', 'task-a', 'old-version').changes, 1);
assert.equal(update.run('new-version', 'task-a', 'old-version').changes, 0, 'retries do not change the task again');
const audit = db.prepare('SELECT * FROM task_activation_audit').get();
assert.equal(audit.previous_status, 'Pending approval');
assert.equal(audit.previous_updated_at, 'old-version');
assert.equal(JSON.parse(audit.previous_record_json).payload_json, '{"title":"Keep this"}');
assert.equal(db.prepare('SELECT payload_json FROM records WHERE record_id = ?').get('task-a').payload_json, '{"title":"Keep this"}');
assert.throws(() => db.exec('DELETE FROM task_activation_audit'), /cannot be deleted/);
assert.throws(() => db.exec("UPDATE task_activation_audit SET previous_status = 'changed'"), /immutable/);
assert.equal(db.prepare('SELECT status FROM records WHERE record_id = ?').get('leave-a').status, 'Pending approval');
console.log('Task activation audit: passed');
