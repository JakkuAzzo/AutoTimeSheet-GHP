import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { adminDispatchQueued, dispatchForm, dispatchQueued, parseQueuedAttachments, shouldDispatchNow } from '../cloudflare-worker/src/index.js';
import { syntheticQueueCapability } from '../cloudflare-worker/src/synthetic-queue-capability.js';

const enabled = { DISPATCH_ENABLED: 'true', DISPATCH_WEEKDAY: 'Friday', DISPATCH_HOUR: '18', DISPATCH_TIMEZONE: 'Europe/London' };
const ready = {PAY_MONTH_REPLAY_READY:'true',PRIVATE_TIMESHEET_DESTINATION_VERIFIED:'true',TIMESHEET_PRIVATE_ROUTE_RESOLVER_ENABLED:'true',TIMESHEET_WORKBOOK_PROVISIONING_ENABLED:'true',TIMESHEET_DELIVERY_CALLBACK_KEY:'synthetic-test-key-with-at-least-thirty-two-characters'};
assert.equal(shouldDispatchNow(new Date('2026-09-11T17:00:00Z'), enabled), true, '18:00 BST is the configured Friday window');
assert.equal(shouldDispatchNow(new Date('2026-01-09T18:00:00Z'), enabled), true, '18:00 GMT is the configured Friday window');
assert.equal(shouldDispatchNow(new Date('2026-09-12T17:00:00Z'), enabled), false, 'Saturday is outside the configured window');
assert.equal(shouldDispatchNow(new Date('2026-09-11T17:00:00Z'), { ...enabled, DISPATCH_ENABLED: 'false' }), false, 'disabled dispatch never runs');

const base64 = (value) => Buffer.from(value).toString('base64');
const attachments = parseQueuedAttachments({
  attachments: [
    { fieldName: 'attachment_record', fileName: 'GMT Timesheet Record - Queue Tester - 2026-09-07.json', contentType: 'application/json', contentBase64: base64('{}') },
    { fieldName: 'attachment', fileName: 'GMT Timesheet - Queue Tester - 2026-09-07.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', contentBase64: base64('xlsx') },
    { fieldName: 'attachment_csv', fileName: 'GMT Timesheet - Queue Tester - 2026-09-07.csv', contentType: 'text/csv', contentBase64: base64('Date,Hours\n2026-09-07,8') },
    { fieldName: 'attachment_calendar_sync', fileName: 'GMT Calendar Sync - Queue Tester - 2026-09-07.json', contentType: 'application/json', contentBase64: base64('{}') }
  ]
});
assert.equal(attachments.length, 4);

const record = {
  record_id: 'timesheet-queue-tester-2026-09-07',
  employee_name: 'Queue Tester',
  owner_upn: 'queue.tester@gmt-services.co.uk',
  start_date: '2026-09-07',
  end_date: '2026-09-13',
  submitted_at: '2026-09-13T12:00:00.000Z',
  payload_json: JSON.stringify({
    employeeName: 'Queue Tester',
    employeeEmail: 'queue.tester@gmt-services.co.uk',
    employeeUpn: 'queue.tester@gmt-services.co.uk',
    weekStart: '2026-09-07',
    weekEnd: '2026-09-13',
    totals: { workedActual: 480, basic: 480, ot15: 0, ot20: 0 },
    calendarSync: { calendarName: 'GMT Operational Calendar', submittedAt: '2026-09-13T12:00:00.000Z', events: [] }
  })
};
const form = dispatchForm(record, attachments);
assert.equal(form.get('gmt_record_id'), record.record_id);
assert.equal(form.get('gmt_action'), 'correction');
assert.equal(form.get('gmt_workbook_key'), 'timesheet-queue-tester-gmt-services-co-uk-2026-09');
assert.equal(form.get('gmt_pay_month'), '2026-09');
assert.equal(form.get('gmt_cycle_start'), '2026-08-24');
assert.equal(form.get('gmt_cycle_end'), '2026-09-20');
assert.equal(form.get('gmt_payroll_friday'), '2026-09-18');
assert.equal(form.get('attachment').name, 'GMT Timesheet - Queue Tester - 2026-09-07.xlsx');
assert.equal(form.get('attachment_csv').name, 'GMT Timesheet - Queue Tester - 2026-09-07.csv');

const crossCalendarMonth = { ...record, start_date: '2026-08-24', end_date: '2026-09-18', payload_json: JSON.stringify({ ...JSON.parse(record.payload_json), weekStart: '2026-08-24', weekEnd: '2026-09-18', payMonth: '2026-09' }) };
const crossMonthForm = dispatchForm(crossCalendarMonth, attachments);
assert.equal(crossMonthForm.get('gmt_pay_month'), '2026-09', 'the payroll month is explicit even when the first day is in August');
assert.equal(crossMonthForm.get('gmt_workbook_key'), 'timesheet-queue-tester-gmt-services-co-uk-2026-09');
assert.equal(crossMonthForm.get('gmt_month'), '09');

const spoofedRecord = { ...record, payload_json: JSON.stringify({ ...JSON.parse(record.payload_json), employeeEmail: 'other@example.invalid', employeeUpn: 'other@example.invalid' }) };
const spoofedForm = dispatchForm(spoofedRecord, attachments);
assert.equal(spoofedForm.get('email'), 'queue.tester@gmt-services.co.uk', 'real dispatch recipient is bound to the verified owner');
assert.equal(spoofedForm.get('gmt_employee_upn'), 'queue.tester@gmt-services.co.uk', 'real workbook identity is bound to the verified owner');

function mockDb(queueRows, attachmentRows) {
  const calls = [];
  const readAll = (sql, args = []) => {
    calls.push({ method: 'all', sql, args });
    if (/FROM dispatch_queue/i.test(sql)) return { results: queueRows };
    if (/FROM record_attachments/i.test(sql)) return { results: attachmentRows };
    if (/FROM pay_month_start_settings/i.test(sql)) return { results: [] };
    return { results: [] };
  };
  return {
    calls,
    prepare(sql) {
      return {
        // D1 supports read methods on the prepared statement itself when a
        // query has no placeholders. The Worker loads pay-period settings
        // this way before it binds the dispatch queue query.
        async all() { return readAll(sql); },
        async first() { calls.push({ method: 'first', sql, args: [] }); return null; },
        async run() { calls.push({ method: 'run', sql, args: [] }); return { meta: { changes: 1 } }; },
        bind(...args) {
          return {
            async all() { return readAll(sql, args); },
            async first() { calls.push({ method: 'first', sql, args }); return /FROM timesheet_owner_revisions/i.test(sql) ? {revision:1,review_count:0,review_event:0,identity_conflicts:0,imported_source_count:0} : /SELECT content_base64 FROM record_attachments/i.test(sql) ? attachmentRows.find(item=>item.field_name==='attachment_record') || null : null; },
            async run() { calls.push({ method: 'run', sql, args }); return { meta: { changes: 1 } }; }
          };
        }
      };
    },
    async batch(statements) { calls.push({ method: 'batch', count: statements.length }); return statements.map(() => ({ meta: { changes: 1 } })); }
  };
}

const db = mockDb([{ ...record, dispatch_status: 'queued', attempts: 0, next_attempt_at: '2026-09-11T17:00:00.000Z' }], attachments.map((item) => ({
  field_name: item.fieldName,
  file_name: item.fileName,
  content_type: item.contentType,
  content_base64: item.contentBase64,
  size_bytes: item.sizeBytes
})));
let sentForm = null;
const sent = await dispatchQueued({ ...enabled, FORM_SUBMIT_TIMESHEET_ENDPOINT: 'https://formsubmit.co/example', DB: db }, {
  now: '2026-09-11T17:00:00.000Z',
  fetchImpl: async (_url, options) => {
    sentForm = options.body;
    return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
  }
});
assert.equal(sent.sent, 1);
assert.equal(sent.failed, 0);
assert.equal(sentForm.get('gmt_record_id'), record.record_id);
assert.ok(db.calls.some((call) => call.method === 'run' && /status = 'sent'/i.test(call.sql)), 'successful dispatch is marked sent');

const retryRow = { ...record, dispatch_status: 'queued', attempts: 0, next_attempt_at: '2026-09-11T17:00:00.000Z' };
const retryDb = mockDb([retryRow], attachments.map((item) => ({
  field_name: item.fieldName,
  file_name: item.fileName,
  content_type: item.contentType,
  content_base64: item.contentBase64,
  size_bytes: item.sizeBytes
})));
const attemptedForms = [];
const firstAttempt = await dispatchQueued({ ...enabled, FORM_SUBMIT_TIMESHEET_ENDPOINT: 'https://formsubmit.co/example', DB: retryDb }, {
  now: '2026-09-11T17:00:00.000Z',
  fetchImpl: async (_url, options) => {
    attemptedForms.push(options.body);
    return { ok: false, status: 503, text: async () => '' };
  }
});
assert.equal(firstAttempt.failed, 1);
const retryUpdate = retryDb.calls.find((call) => call.method === 'run' && /status = 'failed'/i.test(call.sql));
assert.equal(retryUpdate.args[1], '2026-09-11T17:05:00.000Z', 'a transient delivery failure receives a five-minute retry time');
retryRow.dispatch_status = 'failed';
retryRow.attempts = 1;
retryRow.next_attempt_at = retryUpdate.args[1];
const retried = await dispatchQueued({ ...enabled, FORM_SUBMIT_TIMESHEET_ENDPOINT: 'https://formsubmit.co/example', DB: retryDb }, {
  now: retryRow.next_attempt_at,
  fetchImpl: async (_url, options) => {
    attemptedForms.push(options.body);
    return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
  }
});
assert.equal(retried.sent, 1, 'a due failed correction can be retried');
assert.equal(attemptedForms.length, 2);
assert.equal(attemptedForms[0].get('gmt_record_id'), record.record_id);
assert.equal(attemptedForms[1].get('gmt_record_id'), record.record_id, 'retry keeps the same idempotency record ID');
assert.equal(attemptedForms[0].get('gmt_attachment_manifest'), attemptedForms[1].get('gmt_attachment_manifest'));
assert.deepEqual([...attemptedForms[1].getAll('attachment')].map((file) => file.name), ['GMT Timesheet - Queue Tester - 2026-09-07.xlsx']);

const incompletePayMonth = { ...record, owner_oid:'fictional-owner', payload_json:JSON.stringify({...JSON.parse(record.payload_json),payMonth:'2026-09'}), action: 'pay_month_correction', record_id: 'gmt-paymonth-2026-09-queue-tester' };
const heldDb = mockDb([{ ...incompletePayMonth, dispatch_status: 'queued', attempts: 0, next_attempt_at: '2026-09-11T17:00:00.000Z' }], []);
let heldRequests = 0;
const held = await dispatchQueued({ ...enabled, FORM_SUBMIT_TIMESHEET_ENDPOINT: 'https://formsubmit.co/example', DB: heldDb }, {
  now: '2026-09-11T17:00:00.000Z',
  fetchImpl: async () => { heldRequests += 1; throw new Error('Uncertified workbook route must not dispatch'); }
});
assert.equal(held.status, 'awaiting-provider');
assert.equal(held.deferred, 1);
assert.equal(heldRequests, 0);
assert.equal(heldDb.calls.some((call) => call.method === 'run'), false, 'provider gate leaves the queue unchanged');
const privateHeld=await dispatchQueued({...enabled,PAY_MONTH_REPLAY_READY:'true',PRIVATE_TIMESHEET_DESTINATION_VERIFIED:'false',FORM_SUBMIT_TIMESHEET_ENDPOINT:'https://formsubmit.co/example',DB:mockDb([{...incompletePayMonth,dispatch_status:'queued',attempts:0,next_attempt_at:'2026-09-11T17:00:00.000Z'}],[])},{now:'2026-09-11T17:00:00.000Z',fetchImpl:async()=>{throw new Error('Private folder is unverified')}});assert.equal(privateHeld.status,'awaiting-provider');assert.equal(privateHeld.deferred,1);
const routeHeldDb=mockDb([{...incompletePayMonth,dispatch_status:'queued',attempts:0,next_attempt_at:'2026-09-11T17:00:00.000Z'}],attachments.map(item=>({field_name:item.fieldName,file_name:item.fileName,content_type:item.contentType,content_base64:item.contentBase64,size_bytes:item.sizeBytes})));
let routeHeldRequests=0;
const routeHeld=await dispatchQueued({...enabled,PAY_MONTH_REPLAY_READY:'true',PRIVATE_TIMESHEET_DESTINATION_VERIFIED:'true',FORM_SUBMIT_TIMESHEET_ENDPOINT:'https://example.test',DB:routeHeldDb},{now:'2026-09-11T17:00:00.000Z',privateDestinationCheck:async()=>({id:'folder'}),fetchImpl:async()=>{routeHeldRequests++;return new Response('{"success":true}',{status:200})}});
assert.equal(routeHeld.status,'awaiting-provider','delivery remains held while the private resolver and receipt service are not configured');
assert.equal(routeHeldRequests,0);
const privateDeniedDb=mockDb([{...incompletePayMonth,dispatch_status:'queued',attempts:0,next_attempt_at:'2026-09-11T17:00:00.000Z'}],[]);let privateDeniedRequests=0;const privateDenied=await dispatchQueued({...enabled,...ready,FORM_SUBMIT_TIMESHEET_ENDPOINT:'https://example.test',DB:privateDeniedDb},{now:'2026-09-11T17:00:00.000Z',fixtureDispatchCapability:syntheticQueueCapability,privateDestinationCheck:async()=>{throw new Error('Unexpected permissions')},fetchImpl:async()=>{privateDeniedRequests++;}});assert.equal(privateDenied.deferred,1);assert.equal(privateDeniedRequests,0);assert.equal(privateDeniedDb.calls.some(call=>call.method==='run'),false);

const incompleteDb = mockDb([{ ...incompletePayMonth, dispatch_status: 'queued', attempts: 0, next_attempt_at: '2026-09-11T17:00:00.000Z' }], attachments.filter((item) => item.fieldName === 'attachment' || item.fieldName === 'attachment_csv').map((item) => ({
  field_name: item.fieldName, file_name: item.fileName, content_type: item.contentType, content_base64: item.contentBase64, size_bytes: item.sizeBytes
})));
let incompleteRequests = 0;
const incompleteResult = await dispatchQueued({ ...enabled, ...ready, FORM_SUBMIT_TIMESHEET_ENDPOINT: 'https://example.test', DB: incompleteDb }, {
  now: '2026-09-11T17:00:00.000Z',
  fixtureDispatchCapability:syntheticQueueCapability,
  privateDestinationCheck: async () => ({id:'private-test-folder'}),
  fetchImpl: async () => { incompleteRequests += 1; throw new Error('Incomplete correction must not be sent'); }
});
assert.equal(incompleteResult.deferred, 1);
assert.equal(incompleteRequests, 0, 'a two-file pay-month correction must not be delivered as if it could update Excel');
assert.equal(incompleteResult.records[0].status, 'awaiting-source-review');

const editedAt='2026-09-11T16:00:00.000Z', date='2026-09-07';
const generationSource=JSON.stringify({schemaVersion:2,mode:'replace-pay-month',recordId:incompletePayMonth.record_id,employeeUpn:record.owner_upn,payMonth:'2026-09',submittedAt:editedAt,cycleStart:'2026-08-24',cycleEnd:'2026-09-20',deletedDays:[],rows:[{recordId:`${incompletePayMonth.record_id}|${date}`,date,startTime:'09:00',finishTime:'12:00',breakMinutes:0,absenceReason:'NA',totalMinutes:180,workedHours:3,note:'',changeNote:`Edited by Queue Tester at ${editedAt}`}]});
const generationRecord={...incompletePayMonth,payload_json:JSON.stringify({...JSON.parse(incompletePayMonth.payload_json),editedAt,editedBy:'Queue Tester',rows:[{date,start:'09:00',finish:'12:00',breakMinutes:0}],deletedDays:[]})};
const generationDb = mockDb([{ ...generationRecord, dispatch_status: 'queued', attempts: 0, next_attempt_at: '2026-09-11T17:00:00.000Z' }], attachments.map((item) => ({
  field_name: item.fieldName, file_name: item.fileName, content_type: item.contentType, content_base64: item.fieldName==='attachment_record'?base64(generationSource):item.contentBase64, size_bytes: item.fieldName==='attachment_record'?Buffer.byteLength(generationSource):item.sizeBytes
})));
let generatedForm;
const generationDispatch = await dispatchQueued({ ...enabled, ...ready, FORM_SUBMIT_TIMESHEET_ENDPOINT:'https://example.test', DB:generationDb }, {
  now:'2026-09-11T17:00:00.000Z', fixtureDispatchCapability:syntheticQueueCapability, privateDestinationCheck:async()=>({id:'private-test-folder'}),
  fetchImpl:async (_url, options)=>{ generatedForm=options.body; return new Response('{"success":true}', {status:200}); }
});
assert.equal(generationDispatch.sent, 1, JSON.stringify({generationDispatch, calls:generationDb.calls.filter(c=>c.sql).map(c=>c.sql.slice(0,90))}));
assert.equal(generatedForm.get('gmt_delivery_generation'), createHash('sha256').update(generationSource).digest('hex'), 'delivery carries the digest of the exact JSON attachment');
assert.equal(generatedForm.get('attachment_record').name, `GMT Timesheet Record - generation-${createHash('sha256').update(generationSource).digest('hex')}.json`, 'the receiving flow can obtain the generation from the dated JSON attachment name');
assert.equal(await generatedForm.get('attachment_record').text(), generationSource, 'renaming never changes the protected source bytes');

const dryRun = await dispatchQueued({ ...enabled, FORM_SUBMIT_TIMESHEET_ENDPOINT: 'https://formsubmit.co/example', DB: mockDb([{ ...record, dispatch_status: 'queued', attempts: 0, next_attempt_at: '2026-09-11T17:00:00.000Z' }], []) }, {
  now: '2026-09-11T17:00:00.000Z',
  dryRun: true
});
assert.equal(dryRun.dryRun, true);
assert.deepEqual(dryRun.records, [{ recordId: record.record_id, status: 'dry-run' }]);

const adminDb = mockDb([{ ...record, dispatch_status: 'queued', attempts: 0, next_attempt_at: '2026-09-11T17:00:00.000Z' }], []);
const adminEnv = { ...enabled, FORM_SUBMIT_TIMESHEET_ENDPOINT: 'https://formsubmit.co/example', DB: adminDb };
await assert.rejects(
  () => adminDispatchQueued(adminEnv, { isAdmin: false }, { dryRun: true, now: '2026-09-11T17:00:00.000Z' }),
  (error) => error.status === 403,
  'employees must not be able to dispatch another employee correction'
);
assert.equal(adminDb.calls.length, 0, 'denied dispatch must not inspect the queue');
const adminDryRun = await adminDispatchQueued(adminEnv, { isAdmin: true }, { dryRun: true, now: '2026-09-11T17:00:00.000Z' });
assert.deepEqual(adminDryRun.records, [{ recordId: record.record_id, status: 'dry-run' }]);
assert.equal(adminDb.calls.some((call) => call.method === 'run'), false, 'preview must not mutate the queue');

const secondRecord = { ...record, record_id: 'timesheet-queue-tester-2026-09-08' };
const limitedDb = mockDb([
  { ...record, dispatch_status: 'queued', attempts: 0 },
  { ...secondRecord, dispatch_status: 'queued', attempts: 0 }
], attachments.map((item) => ({ field_name: item.fieldName, file_name: item.fileName, content_type: item.contentType, content_base64: item.contentBase64, size_bytes: item.sizeBytes })));
let limitedRequests = 0;
const rateLimited = await dispatchQueued({ ...enabled, FORM_SUBMIT_TIMESHEET_ENDPOINT: 'https://formsubmit.co/example', DB: limitedDb }, {
  now: '2026-09-11T17:00:00.000Z',
  fetchImpl: async () => {
    limitedRequests += 1;
    return { ok: false, status: 429, headers: { get: () => '1800' }, text: async () => '' };
  }
});
assert.equal(rateLimited.status, 'rate-limited');
assert.equal(rateLimited.failed, 1);
assert.equal(rateLimited.deferred, 1);
assert.equal(limitedRequests, 1, 'one provider rate limit must stop the batch');
assert.ok(limitedDb.calls.some((call) => call.method === 'run' && call.args.includes(secondRecord.record_id) && call.args.includes('2026-09-11T17:30:00.000Z')), 'the untouched record is deferred without a send attempt');

console.log('PASS: correction queue validates attachments, preserves record IDs, dispatches the FormSubmit envelope, and supports a no-send dry run.');
