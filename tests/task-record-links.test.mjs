import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { taskRecordLinksEndpoint } from '../cloudflare-worker/src/task-record-links.js';
const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON; CREATE TABLE records(record_id TEXT PRIMARY KEY,owner_oid TEXT,kind TEXT,status TEXT,payload_json TEXT);');
db.exec(readFileSync(new URL('../cloudflare-worker/migrations/0058_task_record_links.sql',import.meta.url),'utf8'));
db.prepare('INSERT INTO records VALUES (?,?,?,?,?)').run('task-1','owner','tasks','Pending approval','{"taskVisibility":"all_staff"}');
const d1={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){const r=db.prepare(sql).run(...args);return {meta:{changes:r.changes}}}}}}}};
const env={DB:d1};const owner={oid:'owner',upn:'owner@example.test'};const staff={oid:'staff',upn:'staff@example.test'};let allowed=true;
async function authorize(taskId,identity,write){const row=await d1.prepare('SELECT * FROM records WHERE record_id=?').bind(taskId).first();if(!row||row.kind!=='tasks')throw Object.assign(new Error('not found'),{status:404});if(!['owner','staff'].includes(identity.oid)||(identity.oid==='staff'&&JSON.parse(row.payload_json).taskVisibility==='private'))throw Object.assign(new Error('forbidden'),{status:403});return row;}
async function resolveSource(identity,ref){if(ref.sourceId==='missing')throw Object.assign(new Error('missing'),{status:404});if(ref.kind==='timesheets'&&(identity.oid!=='owner'||!allowed))throw Object.assign(new Error('forbidden'),{status:403});if(ref.kind==='invoices'&&identity.oid!=='owner')throw Object.assign(new Error('forbidden'),{status:403});return {label:`${ref.kind} synthetic`,href:`/portal/submissions.html?record=${encodeURIComponent(ref.sourceId)}`};}
async function call(identity,method,body){const request=new Request('https://example.test/api/tasks/task-1/links',{method,...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});return taskRecordLinksEndpoint(request,env,identity,authorize,resolveSource,async r=>r.json());}
const reference={kind:'timesheets',sourceId:'timesheet-1'};
assert.equal((await call(owner,'POST',reference)).status,201);
assert.equal((await call(owner,'POST',reference)).status,200,'identical link is idempotent');
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_record_links').get().n,1);
assert.equal((await (await call(owner,'GET')).json()).links[0].label,'timesheets synthetic');
const hidden=await (await call(staff,'GET')).json();assert.deepEqual(hidden.links,[],'task access cannot widen source access');assert.equal(hidden.some_unavailable,true);
await assert.rejects(call(staff,'POST',reference),e=>e.status===403);
allowed=false;assert.deepEqual((await (await call(owner,'GET')).json()).links,[],'revoked source access hides existing link');allowed=true;
await assert.rejects(call(owner,'POST',{kind:'timesheets',sourceId:'missing'}),e=>e.status===404);
await assert.rejects(call(owner,'POST',{kind:'invoices',sourceId:'https://evil.test',tenantId:'tenant'}),e=>e.status===400,'arbitrary URLs cannot become links');
await assert.rejects(call({oid:'outside'},'GET'),e=>e.status===403);
const evilRequest=new Request('https://example.test/api/tasks/task-1/links',{method:'POST',body:JSON.stringify({kind:'job-cards',sourceId:'job-evil'})});
await assert.rejects(taskRecordLinksEndpoint(evilRequest,env,owner,authorize,async()=>({label:'bad',href:'//evil.example'}),async r=>r.json()),e=>e.status===503,'external href cannot be returned');
const changedRead=new Request('https://example.test/api/tasks/task-1/links');
await assert.rejects(taskRecordLinksEndpoint(changedRead,env,staff,authorize,async()=>{db.prepare('UPDATE records SET payload_json=? WHERE record_id=?').run('{"taskVisibility":"private"}','task-1');return {label:'source',href:'/portal/'};},async r=>r.json()),e=>e.status===403,'visibility is rechecked after a slow source lookup');
db.prepare('UPDATE records SET payload_json=? WHERE record_id=?').run('{"taskVisibility":"all_staff"}','task-1');
const before=db.prepare('SELECT COUNT(*) AS n FROM task_record_links').get().n;
async function raceSource(identity,ref){db.prepare('UPDATE records SET payload_json=? WHERE record_id=?').run('{"taskVisibility":"private"}','task-1');return {label:'late',href:'/portal/'};}
const raceRequest=new Request('https://example.test/api/tasks/task-1/links',{method:'POST',body:JSON.stringify({kind:'job-cards',sourceId:'job-1'})});
await assert.rejects(taskRecordLinksEndpoint(raceRequest,env,owner,authorize,raceSource,async r=>r.json()),e=>e.status===409,'task changes during source lookup conflict');
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_record_links').get().n,before);
db.prepare('UPDATE records SET payload_json=? WHERE record_id=?').run('{"taskVisibility":"all_staff"}','task-1');
for(let i=0;i<19;i++) assert.equal((await call(owner,'POST',{kind:'job-cards',sourceId:`job-${i}`})).status,201);
await assert.rejects(call(owner,'POST',{kind:'job-cards',sourceId:'job-overflow'}),e=>e.status===409,'task link count is bounded');
assert.equal((await call(owner,'POST',reference)).status,200,'existing link remains idempotent at the limit');
console.log('Task record links: PASS');db.close();
