import assert from 'node:assert/strict';
import { normaliseUpstreamRecord, projectRow, staffDirectory } from '../cloudflare-worker/src/index.js';

// Keep the roster test independent of tenant-specific production config.
const env = { STAFF_DIRECTORY_JSON: JSON.stringify([
  { name: 'Fictional Staff A', upn: 'staff-a@example.test', workdays: [2, 3] },
  { name: 'Fictional Staff B', upn: 'staff-b@example.test', workdays: [1, 4, 5] }
]) };
const directory = staffDirectory(env);
assert.deepEqual(directory.find((entry) => entry.upn === 'staff-a@example.test')?.workdays, [2, 3]);
assert.deepEqual(directory.find((entry) => entry.upn === 'staff-b@example.test')?.workdays, [1, 4, 5]);
assert.equal(directory.some((entry) => entry.upn === 'staff-phantom@example.test'), false, 'phantom roster identity is removed');

const microsoft = normaliseUpstreamRecord({
  EmployeeName: 'Fictional Staff A', EmployeeEmail: 'staff-a@example.test',
  Title: '[GMT][TIMESHEET][SUBMISSION] Fictional Staff A | Week 2026-09-07',
  payload: { rows: [
    { date: '2026-09-07', start: '08:00', finish: '17:00' },
    { date: '2026-09-08', start: '09:30', finish: '17:40', lunchMinutes: 30 }
  ] }
}, { isAdmin: true, name: 'Reviewer', upn: 'reviewer@example.test' }, env);
assert.equal(microsoft.synthetic, false);
assert.equal(microsoft.employee_upn, 'staff-a@example.test');
assert.deepEqual(microsoft.schedule_weekdays, [2, 3]);
assert.equal(microsoft.payload.rows[0].scheduled, false);
assert.equal(microsoft.payload.rows[1].scheduled, true);

const local = projectRow({
  record_id: 'fictional-real', owner_oid: 'owner', owner_upn: 'staff-a@example.test',
  employee_name: 'Fictional Staff A', kind: 'timesheets', action: 'submission', status: 'Submitted',
  start_date: '2026-09-14', end_date: '2026-09-18', record_date: '2026-09-15', payload_json: JSON.stringify({ rows: [{ date: '2026-09-15', start: '09:05', finish: '17:30' }] })
}, true, env);
assert.equal(local.synthetic, false);
assert.deepEqual(local.schedule_weekdays, [2, 3]);

console.log('Fictional roster identity checks passed.');
