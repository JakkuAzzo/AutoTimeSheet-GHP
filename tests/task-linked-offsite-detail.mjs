import assert from 'node:assert/strict';
import { offsiteClockEndpoint } from '../cloudflare-worker/src/offsite-clock.js';
const id='f3660f98-77ac-4c62-9c1d-7e6c0714c790';
const base={owner_oid:'owner',owner_upn:'owner@example.test',employee_name:'Owner',work_date:'2026-01-01',site:'Synthetic site',status:'awaiting_approval',entry_id:id,booking_id:id,planned_start:'10:00',planned_end:'11:00',clock_in_at:'2026-01-01T10:00:00Z'};
let row={...base};
const env={DB:{prepare(){return {bind(value){assert.equal(value,id);return {async first(){return row;}}}}}}};
const owner={oid:'owner',upn:'owner@example.test'};
const manager={oid:'manager',upn:'manager@example.test',canReviewOffsite:true};
const stranger={oid:'other',upn:'other@example.test'};
const readJson=async()=>({});
for (const [path,key] of [['offsite-clock','entry'],['offsite-bookings','booking']]) {
 const req=new Request(`https://example.test/api/${path}/${id}`);
 const own=await offsiteClockEndpoint(req,env,owner,readJson);assert.equal(own.status,200);assert.equal(own.body[key].site,'Synthetic site');
 assert.equal((await offsiteClockEndpoint(req,env,manager,readJson)).status,200,'manager sees pending item');
 await assert.rejects(offsiteClockEndpoint(req,env,stranger,readJson),e=>e.status===404,'other staff cannot access source');
 row={...base,status:'approved'};
 await assert.rejects(offsiteClockEndpoint(req,env,manager,readJson),e=>e.status===404,'manager cannot read another completed item');
 assert.equal((await offsiteClockEndpoint(req,env,owner,readJson)).status,200,'owner retains access');
 row=null;await assert.rejects(offsiteClockEndpoint(req,env,owner,readJson),e=>e.status===404);row={...base};
}
console.log('Linked off-site detail policy: PASS');
