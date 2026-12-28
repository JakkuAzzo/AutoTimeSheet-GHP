import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { canAccessRecord, canReadHistoryRecord, canViewRecord, listRecords, normaliseUpstreamRecord } from '../cloudflare-worker/src/index.js';
const roster = ['creator@example.com','assignee@example.com','staff@example.com','manager@example.com'];
const identity = (oid, upn, extra = {}) => ({oid,upn,name:oid,taskStaffUpns:roster,...extra});
const creator=identity('creator','creator@example.com');
const assignee=identity('assignee','assignee@example.com');
const staff=identity('staff','staff@example.com');
const manager=identity('manager','manager@example.com',{isAdmin:true,isSubmissionAdmin:true});
const outside=identity('outside','outside@example.com');
const operations=identity('operations','staff@example.com',{isOperationsAdmin:true});
const hr=identity('hr','staff@example.com',{isHrAdmin:true});
const jobAdmin=identity('job-admin','staff@example.com',{isJobCardAdmin:true});
const viewer=identity('viewer','staff@example.com',{isTimesheetViewer:true});
const privateTask = {kind:'tasks', owner_oid:'creator', owner_upn:creator.upn, payload_json:JSON.stringify({title:'Private',taskVisibility:'private',assigneeUpn:assignee.upn})};
for (const payload_json of [null, '{broken', 'null', '[]']) {
  assert.equal(canAccessRecord(manager,{kind:'tasks',owner_oid:'creator',payload_json}),false,'malformed task payload must fail closed on detail reads');
}
const sharedTask = {...privateTask,payload_json:JSON.stringify({title:'Shared',taskVisibility:'all_staff',assigneeUpn:assignee.upn})};
for (const read of [canAccessRecord,canReadHistoryRecord,canViewRecord]) {
  assert.equal(read(creator,privateTask),true,`${read.name}: creator`);
  assert.equal(read(assignee,privateTask),true,`${read.name}: assignee`);
  assert.equal(read(manager,privateTask),true,`${read.name}: full administrator can access private tasks`);
  assert.equal(read(staff,privateTask),true,`${read.name}: other staff`);
  assert.equal(read(staff,sharedTask),true,`${read.name}: staff shared access`);
  assert.equal(read(outside,sharedTask),false,`${read.name}: tenant outsiders are excluded`);
}
const upstreamPrivate = normaliseUpstreamRecord({ kind:'tasks', employee_upn:'creator@example.com', employee_name:'Creator', source_record_id:'private', payload: {taskVisibility:'private', assigneeUpn:'assignee@example.com'} }, manager, {STAFF_DIRECTORY_JSON:'[]'});
assert.ok(upstreamPrivate, 'upstream task is mapped');
assert.equal(canReadHistoryRecord(manager,upstreamPrivate), false, 'upstream mapping cannot discard privacy metadata and grant manager access');
const upstreamDirectVisibility = normaliseUpstreamRecord({ kind:'tasks', employee_upn:'creator@example.com', employee_name:'Creator', 'Task ID':'private-task', taskVisibility:'private', payload:{title:'Sensitive',note:'unrelated'} }, manager, {STAFF_DIRECTORY_JSON:'[]'});
assert.equal(upstreamDirectVisibility.source_record_id,'private-task','provider task ID is preserved for local shadow checks');
assert.equal(canReadHistoryRecord(manager,upstreamDirectVisibility),false,'unrelated provider payload cannot overwrite a direct privacy marker');
for (const marker of ['', null, false]) {
 const unknownAudience=normaliseUpstreamRecord({kind:'tasks',employee_upn:'creator@example.com',employee_name:'Creator',source_record_id:'ambiguous',taskVisibility:marker},manager,{STAFF_DIRECTORY_JSON:'[]'});
 assert.equal(canReadHistoryRecord(manager,unknownAudience),false,'an explicitly invalid provider visibility fails closed');
}
const nestedSnake=normaliseUpstreamRecord({kind:'tasks',employee_upn:'creator@example.com',employee_name:'Creator',source_record_id:'snake-private',payload:{task_visibility:'private'}},manager,{STAFF_DIRECTORY_JSON:'[]'});
assert.equal(canReadHistoryRecord(manager,nestedSnake),false,'nested alternate visibility keys do not become legacy access');
for (const key of ['Visibility','Task Visibility','Task_x0020_Visibility']) {
 const row=normaliseUpstreamRecord({kind:'tasks',employee_upn:'creator@example.com',employee_name:'Creator',source_record_id:'provider-private',[key]:'private'},manager,{STAFF_DIRECTORY_JSON:'[]'});
 assert.equal(canReadHistoryRecord(manager,row),false,`${key} privacy marker must fail closed`);
}
const conflicting=normaliseUpstreamRecord({kind:'tasks',employee_upn:'creator@example.com',employee_name:'Creator',source_record_id:'conflict',Visibility:'private',payload:{taskVisibility:'all_staff'}},manager,{STAFF_DIRECTORY_JSON:'[]'});
assert.equal(canReadHistoryRecord(staff,conflicting),false,'conflicting provider visibility markers fail closed');
const layeredVisibility=normaliseUpstreamRecord({kind:'tasks',employee_upn:'creator@example.com',employee_name:'Creator',source_record_id:'layered',taskVisibility:'all_staff',fields:{taskVisibility:'private'}},manager,{STAFF_DIRECTORY_JSON:'[]'});
assert.equal(canReadHistoryRecord(staff,layeredVisibility),false,'conflicting nested privacy metadata fails closed');
assert.equal(layeredVisibility.payload.taskVisibility,null,'conflicting nested visibility is retained as invalid');
const layeredIds=normaliseUpstreamRecord({kind:'tasks',employee_upn:'creator@example.com',employee_name:'Creator',source_record_id:'other',fields:{source_record_id:'private-task'}},manager,{STAFF_DIRECTORY_JSON:'[]'});
assert.equal(canReadHistoryRecord(manager,layeredIds),false,'conflicting nested task identifiers fail closed');
const upstreamUnidentified = normaliseUpstreamRecord({kind:'tasks',Id:'42',employee_upn:'creator@example.com',employee_name:'Creator',title:'Unidentified upstream copy'},manager,{STAFF_DIRECTORY_JSON:'[]'});
assert.equal(canReadHistoryRecord(manager,upstreamUnidentified),false,'upstream tasks without a stable task ID fail closed');
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`CREATE TABLE records (record_id TEXT PRIMARY KEY, owner_oid TEXT, owner_upn TEXT, employee_name TEXT, kind TEXT, action TEXT, status TEXT, start_date TEXT, end_date TEXT, record_date TEXT, submitted_at TEXT, updated_at TEXT, issue TEXT, payload_json TEXT);
CREATE TABLE dispatch_queue(record_id TEXT,status TEXT,attempts INTEGER,queued_at TEXT,last_sent_at TEXT,last_error TEXT);`);
const insert=sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
function put(id,task,time) { insert.run(id,task.owner_oid,task.owner_upn,'Creator','tasks','create_request','Pending approval','','','','2026-12-01',time,'',task.payload_json); }
put('private',privateTask,'2026-12-03T12:00:00Z'); put('shared',sharedTask,'2026-12-03T11:00:00Z');
const env={DB:{prepare(sql){return {bind(...args){return {async all(){return {results:sqlite.prepare(sql).all(...args)}}}}}}},STAFF_DIRECTORY_JSON:'[]'};
for (const [user,expected] of [[creator,['private','shared']],[assignee,['private','shared']],[staff,['private','shared']],[manager,['private','shared']],[operations,['private','shared']],[hr,['private','shared']],[jobAdmin,['private','shared']],[viewer,['private','shared']],[outside,[]]]) {
 for (const kind of ['tasks','all']) {
  const result=await listRecords(new Request(`https://example.test/api/history?kind=${kind}&limit=1`),env,user);
  const ids=result.records.map(row=>row.source_record_id);
  for (const record of result.records) {
    assert.equal(record.assigned_to_me, user.oid === 'assignee', `${user.oid} personal assignment`);
    assert.equal(record.can_update_progress, user.oid === 'creator' || user.oid === 'assignee' || user.isAdmin === true, `${user.oid} progress capability`);
    assert.equal(record.can_update_assignment, user.oid === 'creator' || user.oid === 'assignee' || user.isAdmin === true, `${user.oid} assignment capability`);
  }
  if(result.meta.history_pagination.has_more) {
   const second=await listRecords(new Request(`https://example.test/api/history?kind=${kind}&limit=1&offset=1`),env,user);
   ids.push(...second.records.map(row=>row.source_record_id));
  }
  assert.deepEqual(ids,expected,`${user.oid} ${kind} history must apply visibility before pagination`);
 }
}
sqlite.prepare("UPDATE records SET updated_at='2099-01-01' WHERE record_id='shared'").run();
const orderedCursorPage=await listRecords(new Request('https://example.test/api/history?kind=tasks&task_order=created&limit=2'),env,creator);
assert.deepEqual(orderedCursorPage.records.map(row=>row.source_record_id),['private','shared'],'cursor page retains creation order even when an older task was updated later');
const firstCursorPage=await listRecords(new Request('https://example.test/api/history?kind=tasks&task_order=created&limit=1'),env,creator);
assert.deepEqual(firstCursorPage.records.map(row=>row.source_record_id),['private']);
const cursor=firstCursorPage.meta.history_pagination.next_task_cursor;
assert.ok(Array.isArray(cursor),'task history returns a creation-order cursor');
sqlite.prepare("UPDATE records SET status='Deleted' WHERE record_id='private'").run();
sqlite.prepare("UPDATE records SET updated_at='2099-01-01' WHERE record_id='shared'").run();
const secondCursorPage=await listRecords(new Request(`https://example.test/api/history?kind=tasks&task_order=created&limit=1&task_after=${encodeURIComponent(JSON.stringify(cursor))}`),env,creator);
assert.deepEqual(secondCursorPage.records.map(row=>row.source_record_id),['shared'],'deletion and updates before the cursor do not skip the next task');
await assert.rejects(listRecords(new Request('https://example.test/api/history?kind=tasks&task_order=created&task_after=invalid'),env,creator),error=>error.status===400);
console.log('Task visibility integration: PASS');
