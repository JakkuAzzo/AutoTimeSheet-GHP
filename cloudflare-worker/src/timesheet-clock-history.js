// Convert complete, unambiguous clock events into daily evidence. Incomplete
// days stay blocked until a person resolves them; no break is inferred.
export function rollupClockHistory(events, invalid) {
  if (!Array.isArray(events) || events.length > 1000 || typeof invalid !== 'function') throw new TypeError('Invalid clock history input');
  const days = new Map();
  const recordIds = new Set();
  const fields = {clock_in:'startTime', lunch_start:'lunchStart', lunch_end:'lunchEnd', clock_out:'finishTime'};
  for (const {record, payload} of events) {
    const id = String(record?.record_id || '');
    if (!id || recordIds.has(id) || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw invalid();
    recordIds.add(id);
    const field = fields[record.action];
    const date = String(payload.date || payload.recordDate || '');
    const time = String(payload.time || '');
    const nestedDate = String(payload.row?.Date || payload.row?.date || date);
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date+'T00:00:00Z') : null;
    if (!field || !parsed || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0,10)!==date || record.record_date !== date || nestedDate !== date ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw invalid();
    const day = days.get(date) || {date, times:{}, updated:0, evidence:[]};
    if (day.times[field] !== undefined) throw invalid();
    day.times[field] = time;
    // Retain each event's full source for later review. The daily row alone
    // cannot represent notes, locations, or other evidence in the payload.
    day.evidence.push({recordId:id, action:record.action, payload:structuredClone(payload)});
    const updated = Date.parse(String(record.updated_at || record.submitted_at || ''));
    day.updated = Math.max(day.updated, Number.isFinite(updated) ? updated : 0);
    days.set(date, day);
  }
  return [...days.values()].map(({date,times,updated,evidence}) => {
    const {startTime, lunchStart, lunchEnd, finishTime} = times;
    if (!startTime || !finishTime || !lunchStart || !lunchEnd ||
        !(startTime <= lunchStart && lunchStart < lunchEnd && lunchEnd <= finishTime)) throw invalid();
    const minutes = value => Number(value.slice(0,2))*60 + Number(value.slice(3));
    return {row:{date,startTime,finishTime,lunchHad:true,lunchMinutes:minutes(lunchEnd)-minutes(lunchStart)}, updated, evidence};
  });
}

// A comparison of these three values is only a review aid. It cannot certify
// that other information, including rates and notes, agrees between sources.
export function compareClockTimes(clockRow, otherRow) {
  if (!clockRow || !otherRow || clockRow.date !== otherRow.date) return 'unknown';
  const start = otherRow.startTime ?? otherRow.start;
  const finish = otherRow.finishTime ?? otherRow.finish;
  const rawBreak = otherRow.lunchMinutes ?? otherRow.breakMinutes;
  if (typeof start !== 'string' || typeof finish !== 'string' ||
      (typeof rawBreak !== 'number' && !(typeof rawBreak === 'string' && /^\d+$/.test(rawBreak)))) return 'unknown';
  return start === clockRow.startTime && finish === clockRow.finishTime && Number(rawBreak) === clockRow.lunchMinutes
    ? 'same-times' : 'different-times';
}

// Review-only projection. It retains every source event and never selects or
// authorises a delivery row. Ownership must match before any data is returned.
export function reviewClockHistory(records, subject, period) {
  const invalid = () => Object.assign(new Error('Clock history needs review.'), {status:409});
  const oid = String(subject?.oid || '').trim().toLowerCase();
  const upn = String(subject?.upn || '').trim().toLowerCase();
  if (!oid || !upn || !Array.isArray(records) || records.length > 1000 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(period?.start || '') ||
      !/^\d{4}-\d{2}-\d{2}$/.test(period?.cycleEnd || '') || period.start > period.cycleEnd) throw invalid();
  const grouped = new Map(), ids = new Set();
  for (const record of records) {
    const id=String(record?.record_id || '');
    if (!id || ids.has(id) || record.kind !== 'clock' || record.status === 'Deleted' ||
        String(record.owner_oid || '').toLowerCase() !== oid || String(record.owner_upn || '').toLowerCase() !== upn) throw invalid();
    ids.add(id);
    let payload; try { payload=JSON.parse(record.payload_json); } catch { throw invalid(); }
    const date=String(record.record_date || '');
    const parsed=/^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date+'T00:00:00Z') : null;
    if (!parsed || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0,10)!==date ||
        !payload || typeof payload !== 'object' || Array.isArray(payload) ||
        String(payload.date || payload.recordDate || '')!==date || String(payload.row?.Date || payload.row?.date || date)!==date) throw invalid();
    if(date < period.start || date > period.cycleEnd) continue;
    const values=grouped.get(date) || [];
    values.push({record,payload}); grouped.set(date,values);
  }
  return [...grouped.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([date,events])=>{
    const counts=new Map();
    for(const {record} of events) counts.set(record.action,(counts.get(record.action)||0)+1);
    let status='complete', candidate=null;
    if ([...counts.values()].some(count=>count>1)) status='conflicting-events';
    else {
      try { candidate=rollupClockHistory(events,invalid)[0]; }
      catch { status='needs-review'; }
    }
    return {date,status,candidate:status==='complete'?candidate:null,
      events:events.map(({record,payload})=>({recordId:record.record_id,action:record.action,payload:structuredClone(payload)}))};
  });
}
