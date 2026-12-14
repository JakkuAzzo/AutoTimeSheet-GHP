import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { recordActivity, listActivity, tryRecordActivity } from '../cloudflare-worker/src/activity-log.js';
const sqlite = new DatabaseSync(':memory:');
for (const file of ['0024_activity_log.sql','0025_activity_contract.sql']) sqlite.exec(readFileSync(new URL('../cloudflare-worker/migrations/' + file, import.meta.url), 'utf8'));
const db = {prepare(sql) { return {bind(...args) { const statement = sqlite.prepare(sql); return {
  async run() { return statement.run(...args); }, async all() { return {results:statement.all(...args)}; }
}; }}; }};
const user = {oid:'user-1',upn:'staff@example.test',name:'Staff Member'};
await recordActivity(db, user, 'login', {key:'login:one'});
await recordActivity(db, user, 'login', {key:'login:one'});
await recordActivity(db, user, 'receivables_entry_added', {key:'note:one',target:'SI-123'});
await assert.rejects(() => listActivity(db, user), e => e.status === 403);
await assert.rejects(() => listActivity(db, {...user,isAdmin:true}, 'nope'), e => e.status === 400);
const admin = {...user,isAdmin:true};
let result = await listActivity(db, admin);
assert.equal(result.entries.length,2);
assert.equal(result.entries[0].target_reference,'SI-123');
assert.equal(result.entries[1].actor_name,'Staff Member');
assert.ok(Number.isFinite(Date.parse(result.entries[0].occurred_at)));
assert.equal(result.next,null);
for (let i=0;i<102;i++) await recordActivity(db,user,'timesheet_submitted',{key:'sheet:'+i});
result=await listActivity(db,admin);
assert.equal(result.entries.length,100); assert.ok(result.next);
const next=await listActivity(db,admin,result.next);
assert.equal(next.entries.length,4); assert.equal(next.next,null);
assert.ok(next.entries.every(e=>e.id<Number(result.next)));
await assert.rejects(()=>recordActivity(db,user,'made_up',{key:'x'}),/Invalid/);
const original = console.error; console.error = () => {};
try { await tryRecordActivity({prepare(){throw new Error('offline');}},user,'login',{key:'unavailable'}); } finally { console.error=original; }
console.log('activity log tests passed');
