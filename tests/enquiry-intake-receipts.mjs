import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { ingestFlowEnquiry } from '../cloudflare-worker/src/enquiry-flow-intake.js';
import { processEnquiryTaskQueue } from '../cloudflare-worker/src/enquiry-task-queue.js';

const sql = new DatabaseSync(':memory:');
sql.exec(`CREATE TABLE records(record_id TEXT PRIMARY KEY,owner_oid TEXT,owner_upn TEXT,employee_name TEXT,kind TEXT,action TEXT,status TEXT,start_date TEXT,end_date TEXT,record_date TEXT,submitted_at TEXT,updated_at TEXT,issue TEXT,payload_json TEXT)`);
sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0059_enquiry_task_queue.sql', import.meta.url), 'utf8'));
const db = {
  prepare(query) { return { bind(...args) { return {
    async first() { return sql.prepare(query).get(...args) || null; },
    async all() { return { results: sql.prepare(query).all(...args) }; },
    async run() { return { meta: { changes: sql.prepare(query).run(...args).changes } }; }
  }; } }; },
  async batch(statements) {
    sql.exec('BEGIN');
    try { const result = []; for (const statement of statements) { result.push(await statement.run()); if (this.failAfterFirst && result.length === 1) { this.failAfterFirst = false; throw new Error('Synthetic intake transaction failure'); } } sql.exec('COMMIT'); return result; }
    catch (error) { sql.exec('ROLLBACK'); throw error; }
  }
};
const env = { DB: db, ENQUIRY_INTAKE_OIDS: 'flow-user', ENQUIRY_INTAKE_MAILBOXES: 'intake@example.test', ENQUIRY_INTAKE_AUDIENCES: 'api-synthetic', ENQUIRY_INTAKE_CLIENT_IDS: 'flow-client', ENQUIRY_INTAKE_SCOPE: 'intake.write', ENQUIRY_TASK_VISIBILITY: 'all_staff' };
const identity = { oid: 'flow-user', upn: 'staff@example.test', taskStaffUpns: ['staff@example.test'], aud: 'api-synthetic', clientId: 'flow-client', scopes: ['intake.write'] };
const enquiry = { recordId: 'enquiry-example-001', mailbox: 'intake@example.test', outlookMessageId: 'synthetic-message-1', action: 'website_enquiry', customerName: 'Example', customerEmail: 'customer@example.test', requestType: 'Repair', message: 'Please call.' };
const ingest = input => ingestFlowEnquiry(null, env, identity, async () => input);
const interrupted={...enquiry,recordId:'enquiry-interrupted-001',outlookMessageId:'interrupted-message'};
db.failAfterFirst=true;
await assert.rejects(ingest(interrupted),/Synthetic intake transaction failure/);
assert.equal(sql.prepare('SELECT count(*) n FROM records WHERE record_id=?').get(interrupted.recordId).n,0,'an interrupted transaction leaves no source');
assert.equal(sql.prepare('SELECT count(*) n FROM enquiry_task_queue WHERE enquiry_id=?').get(interrupted.recordId).n,0,'an interrupted transaction leaves no misleading queue entry');
assert.equal(sql.prepare('SELECT count(*) n FROM enquiry_flow_receipts WHERE enquiry_id=?').get(interrupted.recordId).n,0,'an interrupted transaction leaves no receipt');
assert.equal((await ingest(interrupted)).created,true,'the original source can be retried after the outage');
assert.equal((await ingest(interrupted)).created,false,'a repeated successful retry is acknowledged without duplication');
assert.equal((await processEnquiryTaskQueue(env,identity.taskStaffUpns)).processed,1);
assert.equal(sql.prepare('SELECT count(*) n FROM records WHERE kind=?').get('tasks').n,1,'the recovered source produces one task');
sql.prepare('DELETE FROM enquiry_task_queue WHERE enquiry_id=?').run(interrupted.recordId);
sql.prepare('DELETE FROM enquiry_flow_receipts WHERE enquiry_id=?').run(interrupted.recordId);
sql.prepare("DELETE FROM records WHERE kind='tasks'").run();
sql.prepare('DELETE FROM records WHERE record_id=?').run(interrupted.recordId);
assert.equal((await ingest(enquiry)).created, true);
assert.equal((await ingest({ ...enquiry, outlookMessageId: 'synthetic-message-2' })).created, false, 'same website enquiry with another delivery ID is a replay');
env.ENQUIRY_INTAKE_MAILBOXES += ',copy@example.test';
await assert.rejects(ingest({ ...enquiry, mailbox: 'copy@example.test', outlookMessageId: 'copy-message' }), error => error.status === 409, 'a copied delivery to a different allowed mailbox is a conflict, not an independent task');
assert.equal(JSON.parse(sql.prepare('SELECT payload_json FROM records WHERE record_id=?').get(enquiry.recordId).payload_json).mailbox, 'intake@example.test', 'the first mailbox source remains intact');
await assert.rejects(ingest({ ...enquiry, message: 'Different request.' }), error => error.status === 409, 'conflicting content is rejected');
assert.equal(JSON.parse(sql.prepare('SELECT payload_json FROM records WHERE record_id=?').get(enquiry.recordId).payload_json).message, 'Please call.', 'conflict does not overwrite the source');
assert.equal((await processEnquiryTaskQueue(env, identity.taskStaffUpns)).processed, 1);
await ingest(enquiry);
await processEnquiryTaskQueue(env, identity.taskStaffUpns);
const tasks = sql.prepare("SELECT payload_json FROM records WHERE kind='tasks'").all();
assert.equal(tasks.length, 1, 'replay and conflict produce one task');
assert.equal(JSON.parse(tasks[0].payload_json).priority, 'High');
assert.equal(sql.prepare('SELECT count(*) AS n FROM enquiry_flow_receipts').get().n, 1);
const maximum={...enquiry,recordId:'enquiry-maximum-001',outlookMessageId:'synthetic-maximum',action:'booking_request',customerEmail:'a'.repeat(307)+'@example.test',customerPhone:'1'.repeat(120),requestType:'Call',serviceTopic:'s'.repeat(160),preferredDate:'2026-12-16',preferredTime:'12:30',duration:'90 minutes',message:'x'.repeat(200000)};
assert.equal((await ingest(maximum)).created,true,'the receiver accepts a maximum-size valid enquiry');
assert.equal((await processEnquiryTaskQueue(env,identity.taskStaffUpns)).processed,1);
assert.equal((await ingest(maximum)).created,false,'maximum-size replay does not duplicate intake');
await assert.rejects(ingest({...maximum,message:'y'.repeat(200000)}),error=>error.status===409,'changed maximum-size replay is rejected');
const converted=sql.prepare("SELECT t.payload_json FROM enquiry_task_queue q JOIN records t ON t.record_id=q.task_id WHERE q.enquiry_id=?").get(maximum.recordId);
const body=JSON.parse(converted.payload_json).taskBody;
assert.ok(body.endsWith(maximum.message),'automatic task keeps the complete accepted message');
assert.ok(body.length<=202000,'contact and booking details fit alongside the message');
await assert.rejects(ingest({...maximum,recordId:'enquiry-too-long-001',message:'x'.repeat(200001)}),error=>error.status===413,'oversized intake is rejected instead of silently truncated');
sql.close();
console.log('Enquiry intake receipts: PASS');
