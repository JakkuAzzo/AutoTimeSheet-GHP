import assert from 'node:assert/strict';
import { normaliseInput, isCurrentPayMonthRecord, canAccessRecord, validatePayMonthCorrection, listRecords } from '../cloudflare-worker/src/index.js';

const env = { STAFF_DIRECTORY_JSON: JSON.stringify([
  { name: 'Casey', upn: 'casey@example.test' },
  { name: 'Robin', upn: 'robin@example.test' }
]) };
const admin = { oid: 'accounts-oid', upn: 'accounts@example.test', name: 'Accounts', isAdmin: true };
const correction = {
  recordId: 'gmt-paymonth-2026-09-casey-gmt-services-co-uk',
  kind: 'timesheets', action: 'pay_month_correction', editMode: true,
  employeeName: 'Casey', employeeEmail: 'casey@example.test',
  payload: { payMonth: '2026-09', rows: [{ date: '2026-09-03', start: '08:00', finish: '18:00', lunchMinutes: 30 }] }
};

const onBehalf = normaliseInput(correction, admin, null, env);
assert.equal(onBehalf.employeeName, 'Casey');
assert.equal(onBehalf.ownerUpn, 'casey@example.test');
assert.equal(onBehalf.ownerOid, 'accounts-oid');
assert.equal(JSON.parse(onBehalf.payloadJson).payMonth, '2026-09');

assert.throws(() => normaliseInput({ ...correction, employeeEmail: 'unknown@example.com' }, admin, null, env), /GMT address|roster/i);
// Former staff can still use an address under the supported company domain.
const historicalAddress = 'historical.fixture@gmt-services.co.uk';
const historical = normaliseInput({ ...correction, employeeName: 'Morgan Sample', employeeEmail: historicalAddress }, admin, null, env);
assert.equal(historical.ownerUpn, historicalAddress);
const robin = normaliseInput(correction, { oid: 'robin-oid', upn: 'robin@example.test', name: 'Robin', isAdmin: false }, null, env);
assert.equal(robin.employeeName, 'Robin');
assert.equal(robin.ownerUpn, 'robin@example.test');

const now = new Date('2026-09-18T12:00:00Z');
assert.equal(isCurrentPayMonthRecord({ kind: 'timesheets', payload_json: JSON.stringify({ payMonth: '2026-09' }) }, 'Europe/London', now), true);
assert.equal(isCurrentPayMonthRecord({ kind: 'timesheets', payload_json: JSON.stringify({ payMonth: '2026-07' }) }, 'Europe/London', now), false);

validatePayMonthCorrection(correction, now);
assert.throws(() => validatePayMonthCorrection({ ...correction, payload: { ...correction.payload, rows: [{ date: '2026-09-22' }] } }, now), /pay month/i);
assert.throws(() => validatePayMonthCorrection({ ...correction, payload: { ...correction.payload, payMonth: '2026-08' } }, now), /current pay month/i);
const stored = { kind: 'timesheets', action: 'pay_month_correction', owner_oid: 'accounts-oid', owner_upn: 'casey@example.test' };
assert.equal(canAccessRecord({ oid: 'casey-oid', upn: 'casey@example.test', isAdmin: false }, stored), false, 'an older editor-owned correction needs ownership review');
assert.equal(canAccessRecord({ oid: 'casey-oid', upn: 'casey@example.test', isAdmin: false }, {...stored,owner_oid:'casey-oid'}), true, 'a correction bound to the employee remains accessible');
assert.equal(canAccessRecord({ oid: 'robin-oid', upn: 'robin@example.test', isAdmin: false }, stored), false);

let historyQuery = null;
const historyEnv = {
  DB: { prepare(sql) { return { bind(...bindings) { if (sql.includes('FROM records r LEFT JOIN dispatch_queue')) historyQuery = { sql, bindings }; return { async all() { return { results: [] }; } }; } }; } }
};
await listRecords(new Request('https://gmt-portal-api.example/api/history?kind=timesheets'), historyEnv, { oid: 'casey-oid', upn: 'casey@example.test', isAdmin: false });
assert.match(historyQuery.sql, /pay_month_correction/);
assert.ok(historyQuery.bindings.includes('casey-oid'));
assert.ok(historyQuery.bindings.includes('casey@example.test'));
assert.equal(historyQuery.bindings.filter((binding) => binding === 'timesheets').length, 1);
