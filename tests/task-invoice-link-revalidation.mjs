import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { taskRecordLinksEndpoint } from '../cloudflare-worker/src/task-record-links.js';
import { resolveTaskLinkedSource } from '../cloudflare-worker/src/index.js';

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE records(record_id TEXT PRIMARY KEY, owner_oid TEXT, kind TEXT, status TEXT, payload_json TEXT);`);
db.exec(readFileSync(new URL('../cloudflare-worker/migrations/0058_task_record_links.sql', import.meta.url), 'utf8'));
db.prepare('INSERT INTO records VALUES (?,?,?,?,?)').run('task-1', 'owner', 'tasks', 'Submitted', '{}');
const env = { DB: { prepare(sql) { return { bind(...args) { return {
  async first() { return db.prepare(sql).get(...args) || null; },
  async all() { return { results: db.prepare(sql).all(...args) }; },
  async run() { return { meta: { changes: db.prepare(sql).run(...args).changes } }; }
}; } }; } } };
const accounts = { oid: 'owner', upn: 'owner@example.test', isXeroAdmin: true };
const assignee = { oid: 'assignee', upn: 'assignee@example.test' };
let providerMode = 'available', lookups = 0;
async function lookup(_env, tenantId, invoiceId) {
  lookups++;
  if (providerMode === 'offline') throw Object.assign(new Error('Provider unavailable'), { status: 503 });
  return { connection: { tenant_id: providerMode === 'wrong-tenant' ? 'another-tenant' : tenantId },
    invoice: { InvoiceID: providerMode === 'wrong-invoice' ? 'another-invoice' : invoiceId, InvoiceNumber: 'INV-SYNTHETIC' } };
}
async function authorize(taskId, identity) {
  assert.equal(taskId, 'task-1');
  assert.ok(['owner', 'assignee'].includes(identity.oid));
  return env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(taskId).first();
}
async function call(identity, method, body) {
  const request = new Request('https://example.test/api/tasks/task-1/links', { method,
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  return taskRecordLinksEndpoint(request, env, identity, authorize,
    (actor, ref) => resolveTaskLinkedSource(env, actor, ref, lookup), request => request.json());
}
const reference = { kind: 'invoices', sourceId: 'invoice-1', tenantId: 'tenant-1' };
assert.equal((await call(accounts, 'POST', reference)).status, 201);
let result = await (await call(accounts, 'GET')).json();
assert.match(result.links[0].label, /INV-SYNTHETIC/);
assert.match(result.links[0].href, /invoice=invoice-1&tenant=tenant-1/);
const beforeDenied = lookups;
result = await (await call(assignee, 'GET')).json();
assert.deepEqual(result.links, []);
assert.equal(result.some_unavailable, true);
assert.equal(lookups, beforeDenied, 'non-Accounts viewer must not call Xero');
await assert.rejects(call(assignee, 'POST', reference), error => error.status === 403);
for (const mode of ['wrong-tenant', 'wrong-invoice', 'offline']) {
  providerMode = mode;
  result = await (await call(accounts, 'GET')).json();
  assert.deepEqual(result.links, [], `${mode} must hide the saved descriptor`);
  assert.equal(result.some_unavailable, true);
  await assert.rejects(call(accounts, 'POST', reference), error => error.status === (mode === 'offline' ? 503 : 404));
}
providerMode = 'available';
assert.equal((await call(accounts, 'POST', reference)).status, 200, 'recovery preserves the existing link');
assert.equal((await (await call(accounts, 'GET')).json()).links.length, 1);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_record_links').get().n, 1);
db.close();
console.log('Task invoice link revalidation: PASS');
