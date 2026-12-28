import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import worker, { normaliseInput, staffDirectory } from '../cloudflare-worker/src/index.js';

const db = new DatabaseSync(':memory:');
db.exec(await readFile(new URL('../cloudflare-worker/schema.sql', import.meta.url), 'utf8'));
db.exec(await readFile(new URL('../cloudflare-worker/migrations/0012_pay_month_start_settings.sql', import.meta.url), 'utf8'));
db.exec(await readFile(new URL('../cloudflare-worker/migrations/0025_request_decisions.sql', import.meta.url), 'utf8'));
db.exec(await readFile(new URL('../cloudflare-worker/migrations/0032_portal_task_management.sql', import.meta.url), 'utf8'));
db.exec(await readFile(new URL('../cloudflare-worker/migrations/0061_task_sync_outbox.sql', import.meta.url), 'utf8'));
const d1 = {
  beforeBatch: null,
  prepare(sql) {
    const make = (args = []) => ({ sql, args, bind(...values) { return make(values); },
      first() { return db.prepare(sql).get(...args) || null; },
      all() { return { results: db.prepare(sql).all(...args) }; },
      run() { return { meta: db.prepare(sql).run(...args) }; } });
    return make();
  },
  async batch(statements) {
    if (this.beforeBatch) { const callback = this.beforeBatch; this.beforeBatch = null; callback(); }
    db.exec('BEGIN');
    try { const results = statements.map(s => ({ meta: db.prepare(s.sql).run(...s.args) })); db.exec('COMMIT'); return results; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
};
const insert = db.prepare(`INSERT INTO records (record_id,owner_oid,owner_upn,employee_name,kind,action,status,record_date,submitted_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
for (let i = 0; i < 52; i++) insert.run('req-' + i, 'employee-oid', 'employee@example.test', 'Employee', 'calendar', 'create_request', 'Pending approval', '2099-01-01', '2026-01-01T00:00:00.000Z', `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`, JSON.stringify({ title: `Test ${i}`, notes: 'Synthetic', ...(i === 1 ? {} : { requestCategory:'time_off' }) }));
insert.run('own-request', 'admin-oid', 'admin@example.test', 'Admin', 'calendar', 'create_request', 'Pending approval', '2099-01-01', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '{"title":"Own","requestCategory":"time_off"}');

const tenant = 'approval-test-tenant', audience = 'approval-test-audience';
const signing = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', signing.publicKey); jwk.kid = 'approval-test-key';
const b64 = value => Buffer.from(value).toString('base64url');
async function token(upn, oid) {
  const header = b64(JSON.stringify({ alg: 'RS256', kid: jwk.kid }));
  const claims = b64(JSON.stringify({ tid: tenant, aud: audience, iss: `https://login.microsoftonline.com/${tenant}/v2.0`, exp: Math.floor(Date.now() / 1000) + 300, oid, preferred_username: upn }));
  const input = `${header}.${claims}`;
  return `${input}.${b64(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signing.privateKey, new TextEncoder().encode(input))))}`;
}
const tokens = { admin: await token('admin@example.test', 'admin-oid'), accounts: await token('accounts@example.test', 'accounts-oid'), reviewer: await token('reviewer@example.test', 'reviewer-oid'), employee: await token('employee@example.test', 'employee-oid'), other: await token('other@example.test', 'other-oid') };
const oldFetch = globalThis.fetch;
globalThis.fetch = async url => String(url).includes('/discovery/v2.0/keys') ? new Response(JSON.stringify({ keys: [jwk] })) : oldFetch(url);
const env = { DB: d1, ENTRA_TENANT_ID: tenant, ENTRA_AUDIENCES: audience, ADMIN_UPNS: 'admin@example.test', SUBMISSIONS_ADMIN_UPNS: 'accounts@example.test', REQUEST_APPROVER_UPNS: 'reviewer@example.test', TASK_STAFF_UPNS:'employee@example.test,other@example.test' };
env.STAFF_DIRECTORY_JSON = JSON.stringify([{name:'Employee',upn:'employee@example.test'}, {name:'Other',upn:'other@example.test'}]);
env.TASK_STAFF_DIRECTORY_EXTRA_JSON = JSON.stringify([{name:'Reviewer',upn:'reviewer@example.test'}, {name:'Duplicate',upn:'OTHER@example.test'}]);
async function call(who, path, method = 'GET', body) {
  const response = await worker.fetch(new Request('https://portal.example.test' + path, { method, headers: { authorization: 'Bearer ' + tokens[who], ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
  return { status: response.status, body: await response.json() };
}
try {
  const taskStaff = (await call('employee', '/api/portal-tasks/staff')).body.staff;
  assert.deepEqual(taskStaff.map(person => person.upn).sort(), ['employee@example.test','other@example.test','reviewer@example.test'], 'task-only staff are selectable and duplicates are removed');
  assert.equal(staffDirectory(env).some(person => person.upn === 'reviewer@example.test'), false, 'task-only additions do not alter attendance roster');
  assert.equal((await call('employee', '/api/request-approvals')).status, 403);
  const existing = { record_id:'existing-calendar', kind:'calendar', owner_oid:'employee-oid', owner_upn:'employee@example.test', payload_json:'{"requestCategory":"time_off"}' };
  const edited = normaliseInput({ recordId:'existing-calendar', kind:'calendar', action:'update_request', payload:{title:'Edited',date:'2099-01-01'} }, {oid:'employee-oid',upn:'employee@example.test'}, existing);
  assert.equal(JSON.parse(edited.payloadJson).requestCategory, 'time_off', 'older edit clients cannot erase the category');
  assert.throws(() => normaliseInput({ recordId:'existing-calendar', kind:'calendar', action:'update_request', payload:{title:'Edited',date:'2099-01-01',requestCategory:'calendar_event'} }, {oid:'employee-oid',upn:'employee@example.test'}, existing), error => error.status === 409);
  assert.equal((await call('reviewer', '/api/access')).body.canReviewRequests, true);
  assert.equal((await call('reviewer', '/api/access')).body.canManageSubmissions, false);
  assert.equal((await call('reviewer', '/api/request-approvals')).status, 200);
  assert.equal((await call('reviewer', '/api/records/req-0')).status, 403, 'queue access does not grant full submission access');
  const first = await call('accounts', '/api/request-approvals');
  assert.equal(first.status, 200); assert.equal(first.body.requests.length, 50); assert.ok(first.body.nextCursor); assert.equal(first.body.decisionsEnabled, false);
  const cursor = new URLSearchParams({ after: first.body.nextCursor.updatedAt, afterId: first.body.nextCursor.recordId });
  db.prepare('UPDATE records SET status = ? WHERE record_id = ?').run('Approved', 'req-0');
  const second = await call('admin', '/api/request-approvals?' + cursor);
  db.prepare('UPDATE records SET status = ? WHERE record_id = ?').run('Pending approval', 'req-0');
  assert.equal(second.body.requests.length, 3);
  assert.equal(second.body.nextCursor, null);
  assert.equal((await call('admin', '/api/request-approvals?after=2026-01-01')).status, 400);
  const byId = new Map(first.body.requests.concat(second.body.requests).map(item => [item.recordId, item]));
  const id = 'req-0', version = '2026-01-01T00:00:00.000Z';
  const data = { requestId: 'decision-test-0001', decision: 'approve', updatedAt: version, version: byId.get(id).version, note: '' };
  assert.equal((await call('admin', `/api/request-approvals/${id}/decision`, 'POST', data)).status, 503, 'authority must be explicitly enabled');
  assert.equal(db.prepare('SELECT status FROM records WHERE record_id=?').get(id).status, 'Pending approval');
  env.REQUEST_APPROVAL_AUTHORITY = 'portal';
  assert.equal((await call('employee', `/api/request-approvals/${id}/decision`, 'POST', data)).status, 403);
  assert.equal((await call('admin', '/api/request-approvals/own-request/decision', 'POST', { ...data, requestId:'decision-own-0001', updatedAt:'2026-02-01T00:00:00.000Z', version:byId.get('own-request').version })).status, 403);
  assert.equal((await call('admin', `/api/request-approvals/${id}/decision`, 'POST', { ...data, updatedAt:'stale' })).status, 409);
  const approved = await call('admin', `/api/request-approvals/${id}/decision`, 'POST', data);
  assert.equal(approved.status, 200); assert.equal(approved.body.status, 'Approved'); assert.equal(approved.body.calendarSync, 'not-configured');
  assert.equal((await call('admin', `/api/request-approvals/${id}/decision`, 'POST', data)).body.idempotent, true);
  assert.equal((await call('admin', `/api/request-approvals/${id}/decision`, 'POST', { ...data, note:'changed' })).status, 409);
  assert.equal((await call('accounts', `/api/request-approvals/${id}/decision`, 'POST', { ...data, requestId:'decision-test-0002' })).status, 409);
  assert.equal(db.prepare('SELECT count(*) n FROM request_decision_audit').get().n, 1);
  assert.throws(() => db.exec('DELETE FROM request_decision_audit'), /immutable|cannot be deleted/i);
  const legacyVersion = '2026-01-01T00:00:01.000Z';
  const legacyDecision = { requestId:'decision-test-0003', decision:'reject', updatedAt:legacyVersion, version:byId.get('req-1').version, note:'Needs clarification' };
  assert.equal(byId.get('req-1').classification, 'unclassified');
  assert.equal((await call('accounts', '/api/request-approvals/req-1/decision', 'POST', legacyDecision)).status, 400, 'older requests need explicit time-off confirmation');
  assert.equal((await call('accounts', '/api/request-approvals/req-1/decision', 'POST', { ...legacyDecision, confirmTimeOff:true })).body.status, 'Rejected');
  assert.equal(db.prepare('SELECT classification FROM request_decision_audit WHERE record_id=?').get('req-1').classification, 'legacy_confirmed');
  assert.equal((await call('accounts', '/api/request-approvals/req-1/decision', 'POST', legacyDecision)).status, 409, 'retries must retain the legacy confirmation');
  const outcome = await call('employee', '/api/request-approvals/req-1/outcome');
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.outcome.decision, 'reject');
  assert.equal(outcome.body.outcome.note, 'Needs clarification');
  assert.equal((await call('reviewer', '/api/request-approvals/req-1/outcome')).status, 200);
  assert.equal((await call('other', '/api/request-approvals/req-1/outcome')).status, 404, 'unrelated staff cannot read another employee decision');
  assert.equal((await call('accounts', '/api/request-approvals/req-3/decision', 'POST', { requestId:'decision-test-0004', decision:'approve', updatedAt:'2026-01-01T00:00:03.000Z', version:byId.get('req-3').version, note:'' })).body.status, 'Approved');
  d1.beforeBatch = () => db.prepare('UPDATE records SET updated_at = ? WHERE record_id = ?').run('2026-01-02T00:00:00.000Z', 'req-4');
  assert.equal((await call('admin', '/api/request-approvals/req-4/decision', 'POST', { requestId:'decision-race-0001', decision:'approve', updatedAt:'2026-01-01T00:00:04.000Z', version:byId.get('req-4').version, note:'' })).status, 409, 'a concurrent edit wins over an old decision');
  assert.equal(db.prepare('SELECT status FROM records WHERE record_id=?').get('req-4').status, 'Pending approval');
  assert.equal(db.prepare('SELECT count(*) n FROM request_decision_audit WHERE event_id=?').get('decision-race-0001').n, 0);
  db.prepare('UPDATE records SET payload_json = ? WHERE record_id = ?').run('{"title":"Changed with same timestamp"}', 'req-5');
  assert.equal((await call('admin', '/api/request-approvals/req-5/decision', 'POST', { requestId:'decision-stale-0001', decision:'approve', updatedAt:'2026-01-01T00:00:05.000Z', version:byId.get('req-5').version, note:'' })).status, 409, 'changed contents cannot be decided using an unchanged timestamp');
  d1.beforeBatch = () => db.prepare('UPDATE records SET payload_json = ? WHERE record_id = ?').run('{"title":"Concurrent change"}', 'req-6');
  assert.equal((await call('admin', '/api/request-approvals/req-6/decision', 'POST', { requestId:'decision-race-0002', decision:'approve', updatedAt:'2026-01-01T00:00:06.000Z', version:byId.get('req-6').version, note:'' })).status, 409, 'an in-flight content edit wins even when the timestamp is unchanged');
  assert.equal(db.prepare('SELECT status FROM records WHERE record_id=?').get('req-6').status, 'Pending approval');
  const timestamp = '2025-01-01T00:00:00.000Z';
  insert.run('full-details', 'employee-oid', 'employee@example.test', 'Employee', 'calendar', 'create_request', 'Pending approval', '2099-01-01', timestamp, timestamp, JSON.stringify({ title:'Full request', notes:'x'.repeat(3000), requestCategory:'time_off' }));
  insert.run('incomplete-details', 'employee-oid', 'employee@example.test', 'Employee', 'calendar', 'create_request', 'Pending approval', '2099-01-01', timestamp, timestamp, JSON.stringify({ title:'x'.repeat(241), date:'2099-01-01', requestCategory:'time_off' }));
  insert.run('invalid-details', 'employee-oid', 'employee@example.test', 'Employee', 'calendar', 'create_request', 'Pending approval', '2099-01-01', timestamp, timestamp, '{invalid');
  insert.run('ordinary-calendar', 'employee-oid', 'employee@example.test', 'Employee', 'calendar', 'create_request', 'Pending approval', '2099-01-01', timestamp, timestamp, JSON.stringify({ title:'Site visit', date:'2099-01-01', requestCategory:'calendar_event' }));
  insert.run('ordinary-task', 'employee-oid', 'employee@example.test', 'Employee', 'tasks', 'create_request', 'Pending approval', '2099-01-01', timestamp, timestamp, JSON.stringify({ title:'Task', requestCategory:'time_off' }));
  const queue = (await call('admin', '/api/request-approvals')).body.requests;
  const full = queue.find(item => item.recordId === 'full-details');
  assert.equal(full.notes.length, 3000); assert.equal(full.incomplete, false);
  assert.equal(queue.some(item => item.recordId === 'ordinary-calendar' || item.recordId === 'ordinary-task'), false);
  assert.equal((await call('admin', '/api/request-approvals/ordinary-task/decision', 'POST', { ...data, requestId:'task-blocked-0001' })).status, 404, 'tasks cannot be approved through this endpoint');
  const ordinary = db.prepare('SELECT * FROM records WHERE record_id=?').get('ordinary-calendar');
  const ordinaryVersion = createHash('sha256').update(JSON.stringify([ordinary.record_id, ordinary.kind, ordinary.action, ordinary.status, ordinary.updated_at, ordinary.owner_oid, ordinary.owner_upn, ordinary.employee_name, ordinary.record_date || '', ordinary.payload_json])).digest('hex');
  assert.equal((await call('admin', '/api/request-approvals/ordinary-calendar/decision', 'POST', { requestId:'ordinary-event-blocked-01', decision:'approve', updatedAt:timestamp, version:ordinaryVersion, note:'', confirmTimeOff:true })).status, 404, 'an explicitly non-time-off event cannot be decided even with confirmation');
  for (const id of ['incomplete-details', 'invalid-details']) {
    const item = queue.find(entry => entry.recordId === id);
    assert.equal(item.incomplete, true);
    const result = await call('admin', `/api/request-approvals/${id}/decision`, 'POST', { requestId:`blocked-${id}-0001`, decision:'approve', updatedAt:timestamp, version:item.version, note:'' });
    assert.equal(result.status, 409, 'a request with incomplete displayed details cannot be decided');
  }
  const created = await call('employee', '/api/records', 'POST', { recordId:'roundtrip-time-off', kind:'calendar', action:'create_request', status:'Pending approval', recordDate:'2099-01-01', payload:{ title:'Roundtrip', date:'2099-01-01', requestCategory:'time_off' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(JSON.parse(db.prepare('SELECT payload_json FROM records WHERE record_id=?').get('roundtrip-time-off').payload_json).requestCategory, 'time_off');
  const oldClientEdit = await call('employee', '/api/records/roundtrip-time-off', 'PATCH', { kind:'calendar', action:'update_request', status:'Pending approval', recordDate:'2099-01-01', payload:{ title:'Roundtrip edited', date:'2099-01-01' } });
  assert.equal(oldClientEdit.status, 200);
  assert.equal(JSON.parse(db.prepare('SELECT payload_json FROM records WHERE record_id=?').get('roundtrip-time-off').payload_json).requestCategory, 'time_off', 'category persists through a real old-client PATCH');
  assert.equal((await call('employee', '/api/records', 'POST', { recordId:'forged-approval', kind:'calendar', action:'create_request', status:'Approved', payload:{ title:'Forged', date:'2099-01-01', requestCategory:'time_off' } })).status, 403);
  for (const [id, status] of [['task-new-client', 'Active'], ['task-cached-client', 'Pending approval']]) {
    const task = await call('employee', '/api/records', 'POST', { recordId:id, kind:'tasks', action:'create_request', status, payload:{ title:'Synthetic task', status } });
    assert.equal(task.status, 201, JSON.stringify(task.body));
    const row = db.prepare('SELECT status, payload_json FROM records WHERE record_id=?').get(id);
    assert.equal(row.status, 'Active');
    assert.equal(JSON.parse(row.payload_json).status, 'Active');
    assert.equal((await call('other', '/api/records/' + id)).status, 200, 'staff can view active tasks');
    assert.equal((await call('other', '/api/records/' + id, 'PATCH', {kind:'tasks',action:'update_request',payload:{title:'Unauthorised change'}})).status,403,'viewing a task does not grant edit access');
    assert.equal((await call('employee', '/api/records/' + id, 'PATCH', { kind:'tasks', action:'update_request', status:'Pending approval', payload:{ title:'Synthetic task' } })).status, 403, 'an active task cannot be put back into approval');
  }
  insert.run('task-assigned-test', 'employee-oid', 'employee@example.test', 'Employee', 'tasks', 'create_request', 'Active', '2099-01-01', timestamp, timestamp, JSON.stringify({title:'Assigned task',assigneeUpn:'other@example.test',assignee:'Other'}));
  const mine = await call('other', '/api/portal-tasks');
  const task = mine.body.tasks.find(item => item.source_record_id === 'task-assigned-test');
  const accountsTask = (await call('accounts', '/api/portal-tasks')).body.tasks.find(item => item.source_record_id === 'task-assigned-test');
  assert.equal(accountsTask.can_manage_task, false, 'submission review alone does not grant task editing');
  assert.equal((await call('accounts', '/api/portal-tasks/task-assigned-test/progress', 'POST', {version:task.task_version,progress:'completed'})).status,404);
  assert.equal(task.assigned_to_me, true); assert.equal(task.can_manage_task, true);
  assert.equal((await call('reviewer', '/api/portal-tasks')).body.tasks.some(item => item.source_record_id === 'task-assigned-test'), false, 'unrelated staff cannot see an assigned task');
  assert.equal((await call('reviewer', '/api/portal-tasks/task-assigned-test/progress', 'POST', { version:task.task_version, progress:'completed' })).status, 404);
  assert.equal((await call('other', '/api/portal-tasks/task-assigned-test/progress', 'POST', { version:task.task_version, progress:'in_progress' })).status, 200);
  assert.equal(db.prepare('SELECT status FROM records WHERE record_id=?').get('task-assigned-test').status, 'In progress');
  assert.equal((await call('other', '/api/portal-tasks/task-assigned-test/progress', 'POST', { version:task.task_version, progress:'completed' })).status, 409, 'stale progress changes are rejected');
  assert.equal((await call('employee', '/api/portal-tasks/task-assigned-test/assignment', 'POST', { version:task.task_version + 1, assigneeUpn:'' })).status, 400, 'assignment cannot be cleared to reveal a stale free-text name');
  assert.equal(db.prepare('SELECT assignee_upn FROM portal_task_management WHERE record_id=?').get('task-assigned-test').assignee_upn, 'other@example.test');
  assert.equal((await call('employee', '/api/portal-tasks/task-assigned-test/assignment', 'POST', { version:task.task_version + 1, assigneeUpn:'reviewer@example.test' })).status, 200);
  assert.equal((await call('other', '/api/portal-tasks')).body.tasks.some(item => item.source_record_id === 'task-assigned-test'), false, 'reassignment immediately revokes the former assignee');
  assert.equal((await call('reviewer', '/api/portal-tasks/task-assigned-test/progress', 'POST', { version:task.task_version + 2, progress:'completed' })).status, 200);
  assert.equal(db.prepare('SELECT status FROM records WHERE record_id=?').get('task-assigned-test').status, 'Completed');
  assert.equal(db.prepare('SELECT count(*) n FROM portal_task_management_audit WHERE record_id=?').get('task-assigned-test').n, 3);
  assert.throws(() => db.exec('DELETE FROM portal_task_management_audit'), /cannot be deleted/);
  let changed = (await call('reviewer', '/api/portal-tasks')).body.tasks.find(item => item.source_record_id === 'task-assigned-test');
  const details = { version:changed.task_version, recordVersion:changed.task_record_version, title:'Changed task', jobReference:'REF', due:'2099-01-01', priority:'High' };
  assert.equal((await call('reviewer', '/api/portal-tasks/task-assigned-test/details', 'POST', { ...details, recordVersion:'stale' })).status, 409);
  assert.equal((await call('reviewer', '/api/portal-tasks/task-assigned-test/details', 'POST', details)).status, 200);
  assert.equal(JSON.parse(db.prepare('SELECT payload_json FROM records WHERE record_id=?').get('task-assigned-test').payload_json).title, 'Changed task');
  changed = (await call('reviewer', '/api/portal-tasks')).body.tasks.find(item => item.source_record_id === 'task-assigned-test');
  assert.equal((await call('reviewer', '/api/portal-tasks/task-assigned-test/delete', 'POST', { version:changed.task_version, recordVersion:changed.task_record_version })).status, 200);
  assert.equal(db.prepare('SELECT status FROM records WHERE record_id=?').get('task-assigned-test').status, 'Deleted', 'delete is recoverable and leaves the underlying record');
  assert.equal(db.prepare('SELECT count(*) n FROM record_versions WHERE record_id=?').get('task-assigned-test').n, 4, 'progress, details and deletion retain prior versions');
  assert.equal((await call('employee', '/api/records', 'POST', { recordId:'forged-task-assignee', kind:'tasks', action:'create_request', status:'Active', payload:{ title:'Bad assignee', assigneeUpn:'outsider@example.test' } })).status, 400);
  const legacyTask = 'task-preexisting-assignment';
  insert.run(legacyTask, 'employee-oid', 'employee@example.test', 'Employee', 'tasks', 'create_request', 'Active', '2099-01-01', timestamp, timestamp, '{"title":"Existing task","assignee":"Other"}');
  assert.equal((await call('other', '/api/portal-tasks')).body.tasks.some(item => item.source_record_id === legacyTask), false, 'a free-text name does not grant task access');
  db.prepare(`UPDATE portal_task_management SET assignee_upn=?, version=version+1, updated_at=?, updated_by_oid=?, updated_by_upn=? WHERE record_id=? AND version=1 AND assignee_upn=''`).run('other@example.test', timestamp, 'system-user-confirmed', 'system', legacyTask);
  assert.equal((await call('other', '/api/portal-tasks')).body.tasks.some(item => item.source_record_id === legacyTask), true, 'a verified legacy assignment grants access');
  assert.equal(db.prepare('SELECT payload_json FROM records WHERE record_id=?').get(legacyTask).payload_json, '{"title":"Existing task","assignee":"Other"}', 'mapping preserves the original record');
  for (let i=0;i<105;i++) insert.run('page-owned-'+String(i).padStart(3,'0'), 'employee-oid', 'employee@example.test', 'Employee', 'tasks', 'create_request', 'Active', '2099-01-01', timestamp, timestamp, '{"title":"Own task"}');
  for (let i=0;i<105;i++) insert.run('page-private-'+String(i).padStart(3,'0'), 'other-oid', 'other@example.test', 'Other', 'tasks', 'create_request', 'Active', '2099-01-01', timestamp, timestamp, '{"title":"Private task"}');
  const paged = await call('employee', '/api/portal-tasks');
  assert.equal(paged.body.tasks.length, 100); assert.ok(paged.body.nextCursor);
  const remainder = await call('employee', '/api/portal-tasks?after='+encodeURIComponent(paged.body.nextCursor));
  assert.ok(remainder.body.tasks.length > 0);
  assert.equal(paged.body.tasks.concat(remainder.body.tasks).some(item => item.task_title === 'Private task'), false, 'access filtering happens before pagination');
  console.log('Protected request approval queue, roles, decisions and audit: PASS');
} finally { globalThis.fetch = oldFetch; db.close(); }
