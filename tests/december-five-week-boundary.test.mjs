import test from 'node:test';
import assert from 'node:assert/strict';
import payPeriods from '../pay-periods.js';

test('the requested January start produces a five-week December and shifts subsequent cycles', () => {
  const periods = payPeriods.createPayPeriods({
    '2026-11': '2026-10-26',
    '2027-01': '2026-12-28'
  });
  const december = periods.periodForMonth('2026-12');
  assert.equal(december.start, '2026-11-23');
  assert.equal(december.payrollFriday, '2026-12-25');
  assert.equal(december.cycleEnd, '2026-12-27');
  assert.equal(periods.payMonthKeyForDate('2026-12-21'), '2026-12');
  assert.equal(periods.payMonthKeyForDate('2026-12-27'), '2026-12');
  assert.equal(periods.payMonthKeyForDate('2026-12-28'), '2027-01');
  assert.equal(periods.periodForMonth('2027-01').cycleEnd, '2027-01-24');
  assert.equal(periods.periodForMonth('2027-02').start, '2027-01-25');
});

import { validatePayMonthCorrection, validateNoFutureWork, normaliseInput } from '../cloudflare-worker/src/index.js';

test('only an authorised submissions manager can enter the approved December fifth week early', (t) => {
  const periods = payPeriods.createPayPeriods([{monthKey:'2026-11',startDate:'2026-10-26'}, {monthKey:'2027-01',startDate:'2026-12-28'}]);
  const onMonday = new Date('2026-12-21T12:00:00Z');
  t.mock.timers.enable({apis:['Date'], now:onMonday.getTime()});
  const manager = {isSubmissionAdmin:true,oid:'manager',upn:'manager@example.test',name:'Manager'};
  const input = {recordId:'gmt-paymonth-2026-12-example',kind:'timesheets',action:'pay_month_correction',employeeEmail:manager.upn,employeeName:manager.name,
    payload:{payMonth:'2026-12',rows:[{date:'2026-12-24',start:'10:00',finish:'18:00',lunchMinutes:30}]}};
  const check = (who, at=onMonday) => validatePayMonthCorrection(input, at, periods, who);
  assert.equal(check(manager),'2026-12');
  assert.doesNotThrow(()=>normaliseInput(input,manager,null,{},periods));
  assert.throws(()=>check({isAdmin:true,isTimesheetViewer:true}), /Future dates/);
  assert.throws(()=>check({}), /Future dates/);
  assert.throws(()=>check(manager,new Date('2026-12-20T12:00:00Z')), /Future dates/);
  assert.throws(()=>validatePayMonthCorrection(input,onMonday,payPeriods.createPayPeriods({}),manager), /selected pay month/);
  assert.throws(()=>validateNoFutureWork('timesheets','submission',input.payload,onMonday), /Future dates/);
  input.payload.rows[0].date='2026-12-26';
  assert.throws(()=>check(manager), /Future dates/);
  assert.throws(()=>normaliseInput(input,manager,null,{},periods), /Future dates/);
});
