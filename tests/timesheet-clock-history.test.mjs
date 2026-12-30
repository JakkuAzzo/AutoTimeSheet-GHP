import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rollupClockHistory,compareClockTimes,reviewClockHistory} from '../cloudflare-worker/src/timesheet-clock-history.js';
import {reviewPayMonthAlternatives,selectTrustedPayMonthHistory} from '../cloudflare-worker/src/index.js';

const invalid = () => new Error('review required');
const event = (action,time,date='2026-12-17') => ({
  record:{record_id:action+'-'+date,action,record_date:date,updated_at:'2026-12-17T18:00:00Z'},
  payload:{date,time,row:{Date:date}}
});
test('source notes and identities are retained without sharing mutable references', () => {
  const events=complete(); events[0].payload.note='Source note';
  const result=rollupClockHistory(events,invalid);
  events[0].payload.note='Changed later';
  assert.equal(result[0].evidence[0].payload.note,'Source note');
  assert.equal(result[0].evidence[0].recordId,'clock_in-2026-12-17');
  assert.throws(()=>rollupClockHistory([...complete(),complete()[0]],invalid),/review required/);
});
test('time comparison preserves disagreements and reports missing values as unknown', () => {
  const row=rollupClockHistory(complete(),invalid)[0].row;
  assert.equal(compareClockTimes(row,{date:row.date,startTime:'10:00',finishTime:'17:00',lunchMinutes:30}),'same-times');
  assert.equal(compareClockTimes(row,{date:row.date,startTime:'08:00',finishTime:'17:00',lunchMinutes:30}),'different-times');
  assert.equal(compareClockTimes(row,{date:row.date,startTime:'10:00',finishTime:'17:00'}),'unknown');
});
test('review reports each day and retains all events without authorising delivery', () => {
  const subject={oid:'owner-1',upn:'owner@example.test'};
  const makeRecord=({record,payload})=>({...record,kind:'clock',status:'Submitted',owner_oid:subject.oid,owner_upn:subject.upn,payload_json:JSON.stringify(payload)});
  const first=complete().map(makeRecord);
  const incomplete=makeRecord(event('clock_in','09:00','2026-12-18'));
  const conflict=[makeRecord(event('clock_in','08:00','2026-12-19')),makeRecord(event('clock_in','10:00','2026-12-19'))];
  conflict[1].record_id+='-second';
  const result=reviewClockHistory([...first,incomplete,...conflict],subject,{start:'2026-12-01',cycleEnd:'2026-12-27'});
  assert.deepEqual(result.map(day=>day.status),['complete','needs-review','conflicting-events']);
  assert.equal(result[2].events.length,2);
  assert.equal(result[1].candidate,null);
  assert.equal(result[2].candidate,null);
  assert.throws(()=>reviewClockHistory([...first,{...incomplete,owner_oid:'other'}],subject,{start:'2026-12-01',cycleEnd:'2026-12-27'}),/review/);
});
test('review projection exposes clock events without selecting them for delivery', () => {
  const subject={oid:'owner-1',upn:'owner@example.test'}, period={start:'2026-12-01',cycleEnd:'2026-12-27'};
  const events=complete().map(({record,payload})=>({...record,kind:'clock',status:'Submitted',owner_oid:subject.oid,owner_upn:subject.upn,payload_json:JSON.stringify(payload)}));
  const result=reviewPayMonthAlternatives(events,subject,period);
  assert.deepEqual(result.rows,[]);
  assert.equal(result.clockHistory[0].status,'complete');
  assert.equal(result.clockHistory[0].events.length,4);
  assert.throws(()=>selectTrustedPayMonthHistory(events,subject,period),/needs review/i);
  assert.throws(()=>reviewPayMonthAlternatives([{...events[0],owner_upn:'other@example.test'}],subject,period),/needs review/i);
});
test('duplicate dates outside the requested pay cycle do not hide in-cycle records', () => {
  const subject={oid:'owner-1',upn:'owner@example.test'},period={start:'2026-11-23',cycleEnd:'2026-12-27'};
  const row=date=>({date,startTime:'10:00',finishTime:'17:00',lunchMinutes:30});
  const record=rows=>({record_id:'weekly-1',owner_oid:subject.oid,owner_upn:subject.upn,kind:'timesheets',action:'submission',status:'Submitted',payload_json:JSON.stringify({rows})});
  const history=selectTrustedPayMonthHistory([record([row('2026-08-28'),row('2026-08-28'),row('2026-12-14')])],subject,period);
  assert.deepEqual(history.map(item=>item.date),['2026-12-14']);
  assert.throws(()=>selectTrustedPayMonthHistory([record([row('2026-12-14'),row('2026-12-14')])],subject,period),/needs review/i);
  assert.throws(()=>selectTrustedPayMonthHistory([record([row('not-a-date'),row('2026-12-14')])],subject,period),/needs review/i);
});
const complete = () => [event('clock_in','10:00'),event('lunch_start','13:00'),event('lunch_end','13:30'),event('clock_out','17:00')];

test('a complete day preserves work times and calculates the recorded break', () => {
  const result=rollupClockHistory(complete(),invalid);
  assert.deepEqual(result[0].row,{date:'2026-12-17',startTime:'10:00',finishTime:'17:00',lunchHad:true,lunchMinutes:30});
});
test('incomplete days and repeated clock actions need review', () => {
  assert.throws(()=>rollupClockHistory(complete().slice(0,3),invalid),/review required/);
  assert.throws(()=>rollupClockHistory([complete()[0],...complete()],invalid),/review required/);
});
test('invalid dates, inconsistent dates, and out-of-order times need review', () => {
  const mismatch=complete(); mismatch[0].payload.row.Date='2026-12-18';
  assert.throws(()=>rollupClockHistory(mismatch,invalid),/review required/);
  assert.throws(()=>rollupClockHistory([event('clock_in','10:00','2026-02-30')],invalid),/review required/);
  const bad=complete(); bad[1].payload.time='18:00';
  assert.throws(()=>rollupClockHistory(bad,invalid),/review required/);
});
