import assert from 'node:assert/strict';
import {listRecords} from '../cloudflare-worker/src/index.js';
const rows=[
 {record_id:'own-record',owner_oid:'user-oid',owner_upn:'old@gmt.test',employee_name:'User',kind:'estimates',action:'create',status:'Submitted',submitted_at:'2026-12-14T10:00:00Z',updated_at:'2026-12-14T10:00:00Z',payload_json:'{}'},
 {record_id:'other-record',owner_oid:'other-oid',owner_upn:'new@gmt.test',employee_name:'Other',kind:'job-cards',action:'create',status:'Submitted',submitted_at:'2026-12-14T09:00:00Z',updated_at:'2026-12-14T09:00:00Z',payload_json:'{}'}
];
const DB={prepare(){return {bind(){return {async all(){return {results:rows}}}}}}};
const identity={oid:'user-oid',upn:'new@gmt.test',isAdmin:false};
const result=await listRecords(new Request('https://gmt.example/api/history?kind=all'),{DB,STAFF_DIRECTORY_JSON:'[]'},identity);
assert.equal(result.records.find(r=>r.source_record_id==='own-record').viewer_is_owner,true);
assert.equal(result.records.find(r=>r.source_record_id==='other-record').viewer_is_owner,false);
assert.equal(result.records.some(r=>Object.hasOwn(r,'owner_oid')),false,'ownership marker must not expose object IDs');
console.log('history ownership projection tests passed');
