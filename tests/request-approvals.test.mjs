import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import worker from '../cloudflare-worker/src/index.js';

const db = new DatabaseSync(':memory:');
db.exec(await readFile(new URL('../cloudflare-worker/schema.sql', import.meta.url), 'utf8'));
db.exec(await readFile(new URL('../cloudflare-worker/migrations/0025_request_decisions.sql', import.meta.url), 'utf8'));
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
for (let i = 0; i < 52; i++) insert.run('req-' + i, 'employee-oid', 'employee@example.test', 'Employee', i % 2 ? 'tasks' : 'calendar', 'create_request', 'Pending approval', '2099-01-01', '2026-01-01T00:00:00.000Z', `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`, JSON.stringify({ title: `Test ${i}`, notes: 'Synthetic' }));
insert.run('own-request', 'admin-oid', 'admin@example.test', 'Admin', 'calendar', 'create_request', 'Pending approval', '2099-01-01', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '{"title":"Own"}');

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
const env = { DB: d1, ENTRA_TENANT_ID: tenant, ENTRA_AUDIENCES: audience, ADMIN_UPNS: 'admin@example.test', SUBMISSIONS_ADMIN_UPNS: 'accounts@example.test', REQUEST_APPROVER_UPNS: 'reviewer@example.test' };
async function call(who, path, method = 'GET', body) {
  const response = await worker.fetch(new Request('https://portal.example.test' + path, { method, headers: { authorization: 'Bearer ' + tokens[who], ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
  return { status: response.status, body: await response.json() };
}
try {
  assert.equal((await call('employee', '/api/request-approvals')).status, 403);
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
  const taskVersion = '2026-01-01T00:00:01.000Z';
  assert.equal((await call('accounts', '/api/request-approvals/req-1/decision', 'POST', { requestId:'decision-test-0003', decision:'reject', updatedAt:taskVersion, version:byId.get('req-1').version, note:'' })).status, 400);
  assert.equal((await call('accounts', '/api/request-approvals/req-1/decision', 'POST', { requestId:'decision-test-0003', decision:'reject', updatedAt:taskVersion, version:byId.get('req-1').version, note:'Needs clarification' })).body.status, 'Rejected');
  const outcome = await call('employee', '/api/request-approvals/req-1/outcome');
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.outcome.decision, 'reject');
  assert.equal(outcome.body.outcome.note, 'Needs clarification');
  assert.equal((await call('reviewer', '/api/request-approvals/req-1/outcome')).status, 200);
  assert.equal((await call('other', '/api/request-approvals/req-1/outcome')).status, 404, 'unrelated staff cannot read another employee decision');
  assert.equal((await call('accounts', '/api/request-approvals/req-3/decision', 'POST', { requestId:'decision-test-0004', decision:'approve', updatedAt:'2026-01-01T00:00:03.000Z', version:byId.get('req-3').version, note:'' })).body.status, 'To-Do');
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
  insert.run('full-details', 'employee-oid', 'employee@example.test', 'Employee', 'tasks', 'create_request', 'Pending approval', '2099-01-01', timestamp, timestamp, JSON.stringify({ title:'Full task', notes:'x'.repeat(3000), priority:'High', jobReference:'GMT-42' }));
  insert.run('incomplete-details', 'employee-oid', 'employee@example.test', 'Employee', 'calendar', 'create_request', 'Pending approval', '2099-01-01', timestamp, timestamp, JSON.stringify({ title:'x'.repeat(241), date:'2099-01-01' }));
  insert.run('invalid-details', 'employee-oid', 'employee@example.test', 'Employee', 'calendar', 'create_request', 'Pending approval', '2099-01-01', timestamp, timestamp, '{invalid');
  const queue = (await call('admin', '/api/request-approvals')).body.requests;
  const full = queue.find(item => item.recordId === 'full-details');
  assert.equal(full.notes.length, 3000); assert.equal(full.priority, 'High'); assert.equal(full.jobReference, 'GMT-42'); assert.equal(full.incomplete, false);
  for (const id of ['incomplete-details', 'invalid-details']) {
    const item = queue.find(entry => entry.recordId === id);
    assert.equal(item.incomplete, true);
    const result = await call('admin', `/api/request-approvals/${id}/decision`, 'POST', { requestId:`blocked-${id}-0001`, decision:'approve', updatedAt:timestamp, version:item.version, note:'' });
    assert.equal(result.status, 409, 'a request with incomplete displayed details cannot be decided');
  }
  console.log('Protected request approval queue, roles, decisions and audit: PASS');
} finally { globalThis.fetch = oldFetch; db.close(); }
