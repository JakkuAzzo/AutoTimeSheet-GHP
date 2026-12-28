import assert from 'node:assert/strict';
import { eligibleSharePointTimesheets, findSharePointTimesheet } from '../cloudflare-worker/src/task-sharepoint-timesheets.js';
const rows=[{kind:'timesheets',source_record_id:'same-source',task_source_id:'sharepoint-item-1',employee_upn:'owner@example.test'}, {kind:'timesheets',source_record_id:'unstable'}, {kind:'timesheets',task_source_id:'sharepoint-item-2'}, {kind:'timesheets',task_source_id:'sharepoint-item-2'}, {kind:'clock',task_source_id:'sharepoint-item-3'}];
assert.deepEqual(eligibleSharePointTimesheets(rows).map(row=>row.task_source_id),['sharepoint-item-1']);
assert.equal(findSharePointTimesheet(rows,'sharepoint-item-1').employee_upn,'owner@example.test');
assert.throws(()=>findSharePointTimesheet(rows,'sharepoint-item-2'),e=>e.status===404,'ambiguous item ID cannot open another record');
assert.throws(()=>findSharePointTimesheet(rows,'unstable'),e=>e.status===404);
console.log('SharePoint task timesheet references: PASS');
