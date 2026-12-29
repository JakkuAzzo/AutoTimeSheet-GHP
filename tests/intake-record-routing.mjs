import assert from 'node:assert/strict';
import test from 'node:test';
import * as routing from '../power-platform/intake-record-routing.mjs';
const { partitionRecordAttachment, routeRecordAttachment } = routing;

const row = (date, extra = {}) => ({ date, employeeName: 'Robin', employeeEmail: 'robin@example.test', submissionId: 'source-one', ...extra });

test('private routing uses the verified directory identity and the date-derived pay month', () => {
  assert.equal(typeof routing.routePrivateRecordAttachment, 'function');
  const identity = { id: '11111111-1111-4111-8111-111111111111', email: 'robin@example.test', displayName: 'Robin' };
  const routed = routing.routePrivateRecordAttachment(row('2026-09-21'), identity);
  assert.equal(routed.workbookPath, '/Submitted Documents/Timesheets/11111111-1111-4111-8111-111111111111/2026-10/GMT Timesheet - Robin - Pay Month 2026-10.xlsx');
  assert.equal(routed.payMonth, '2026-10');
});

test('private routing rejects absent or mismatched directory identities and unsafe names', () => {
  const input = row('2026-09-21');
  assert.throws(() => routing.routePrivateRecordAttachment(input, null), /verified directory identity/i);
  assert.throws(() => routing.routePrivateRecordAttachment(input, { id: 'bad', email: 'robin@example.test', displayName: 'Robin' }), /verified directory identity/i);
  assert.throws(() => routing.routePrivateRecordAttachment(input, { id: '11111111-1111-4111-8111-111111111111', email: 'someone-else@example.test', displayName: 'Robin' }), /identity.*match/i);
  assert.throws(() => routing.routePrivateRecordAttachment(input, { id: '11111111-1111-4111-8111-111111111111', email: 'robin@example.test', displayName: '../unsafe' }), /directory identity/i);
});

test('routes an older array by daily Dates when week start and submission month mislead', () => {
  const routed = routeRecordAttachment([row('2026-08-31', { weekStart: '2026-09-07' }), row('2026-09-01', { weekStart: '2026-09-07' })]);
  assert.equal(routed.payMonth, '2026-09');
  assert.equal(routed.recordId, 'source-one');
  assert.equal(routed.workbookPath, '/Timesheets/2026/09/Robin/GMT Timesheet - Robin - Pay Month 2026-09.xlsx');
});

test('routes a single older row without a declared pay month', () => {
  assert.equal(routeRecordAttachment(row('2026-08-25')).payMonth, '2026-09');
});

test('routes a portal replacement envelope whose rows inherit employee identity', () => {
  const routed = routeRecordAttachment({ mode: 'replace-pay-month', recordId: 'correction-one', employeeName: 'Taylor Example', employeeEmail: 'taylor@example.test', payMonth: '2026-09', rows: [{ date: '2026-09-15' }] });
  assert.equal(routed.mode, 'replace-pay-month');
  assert.equal(routed.recordId, 'correction-one');
  assert.match(routed.workbookPath, /Taylor Example\/GMT Timesheet - Taylor Example - Pay Month 2026-09\.xlsx$/);
});
test('routing preserves version 3 source rates and unknowns exactly',()=>{
  const source={schemaVersion:3,mode:'replace-pay-month',recordId:'correction-one',employeeName:'Robin',employeeEmail:'robin@example.test',payMonth:'2026-10',rows:[{date:'2026-09-21',sourceBasicMinutes:480,sourceOt15Minutes:0,sourceOt20Minutes:null}]};
  const routed=routing.routePrivateRecordAttachment(source,{id:'11111111-1111-4111-8111-111111111111',email:'robin@example.test',displayName:'Robin'});
  assert.deepEqual(JSON.parse(routed.recordJson),source);
});

test('rejects a declared month that disagrees with a dated row', () => {
  assert.throws(() => routeRecordAttachment([row('2026-08-31', { payMonth: '2026-08' })]), /disagrees with Date/);
});

test('splits mixed-cycle originals by Date without inventing August rows', () => {
  const routes = partitionRecordAttachment([row('2026-08-24'), row('2026-07-28'), row('2026-07-29')]);
  assert.deepEqual(routes.map(route => [route.payMonth, route.dates]), [
    ['2026-08', ['2026-07-28', '2026-07-29']],
    ['2026-09', ['2026-08-24']]
  ]);
  assert.equal(JSON.parse(routes[1].recordJson).length, 1);
  assert.throws(() => routeRecordAttachment([row('2026-09-18'), row('2026-09-21')]), /multiple pay months/);
});

test('rejects duplicate dates before choosing any workbook', () => {
  assert.throws(() => routeRecordAttachment([row('2026-09-01'), row('2026-09-01')]), /Duplicate Date/);
});

test('holds generated future and off-roster worked rows for source review', () => {
  assert.throws(() => routeRecordAttachment(row('2026-09-10', { submittedAt: '2026-09-09T16:27:09Z' })), /Future worked Date/);
  assert.throws(() => routeRecordAttachment(row('2026-09-07', { submittedAt: '2026-09-09T16:27:09Z' }), { rosterWeekdays: [2, 3] }), /Off-roster worked Date/);
  assert.equal(routeRecordAttachment(row('2026-09-10', { submittedAt: '2026-09-09T16:27:09Z', absenceReason: 'Holiday' })).payMonth, '2026-09');
});
