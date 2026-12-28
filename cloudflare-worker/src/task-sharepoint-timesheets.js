// Only identities already filtered by the protected SharePoint history reader
// may be passed here. Ambiguous and synthetic IDs cannot be linked.
export function eligibleSharePointTimesheets(rows) {
  const candidates=(Array.isArray(rows)?rows:[]).filter(row=>row?.kind==='timesheets' && typeof row.task_source_id==='string' && /^sharepoint-item-[1-9]\d{0,19}$/.test(row.task_source_id));
  const counts=new Map(); for (const row of candidates) counts.set(row.task_source_id,(counts.get(row.task_source_id)||0)+1);
  return candidates.filter(row=>counts.get(row.task_source_id)===1);
}
export function findSharePointTimesheet(rows,id) {
  const row=eligibleSharePointTimesheets(rows).find(item=>item.task_source_id===id);
  if (!row) throw Object.assign(new Error('Timesheet not found or unavailable'),{status:404});
  return row;
}
