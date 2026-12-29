// The merge candidate intentionally excludes the site-bound test adapter.
// Exercise its actual production guard with a fictional private source.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {filePrivateTimesheetOriginal} from '../cloudflare-worker/src/private-timesheet-originals.js';

const context={parentId:'parent',vaultId:'vault',adminGroupId:'11111111-1111-4111-8111-111111111111',siteOwnerGroupId:'22222222-2222-4222-8222-222222222222'};
function fixture(){
  const bytes=new TextEncoder().encode('fictional test only');
  const sourceSha256=createHash('sha256').update(bytes).digest('hex');
  const request={recordId:'sample',employeeOid:'33333333-3333-4333-8333-333333333333',fileName:'source.csv',bytes,sourceSha256};
  const vault={id:'vault',folder:{},parentReference:{id:'parent'}};
  const file={id:'file',name:sourceSha256+'.csv',file:{},size:bytes.length,eTag:'v1',parentReference:{id:'vault'}};
  const groups=[{roles:['owner'],grantedToV2:{group:{id:context.siteOwnerGroupId}}},
    {roles:['write'],grantedToV2:{group:{id:context.adminGroupId}}}];
  const actions=[];
  const io={
    authorize:async()=>({...request,reviewId:'review',recordRevision:1,dates:['2026-10-01']}),
    metadata:async id=>id==='vault'?vault:file,
    permissions:async id=>groups.map(p=>id==='parent'?p:{...p,inheritedFrom:{id:id==='file'?'vault':'parent'}}),
    findChild:async()=>{ actions.push('find');return file; },
    createExclusive:async()=>{actions.push('upload');throw Error('Unexpected upload');},
    read:async()=>bytes,bind:async()=>{actions.push('bind');return true;}
  };
  return {request,io,actions,groups,vault,file};
}
test('matching original is reused, bound once and still needs review',async()=>{
  const {request,io,actions}=fixture();
  const proof=await filePrivateTimesheetOriginal(context,request,io);
  assert.equal(proof.reviewState,'pending');
  assert.equal(proof.sourceSha256,request.sourceSha256);
  assert.deepEqual(actions,['find','find','bind']);
});
for(const [reason,change] of Object.entries({
  'missing owner':f=>f.groups.shift(),
  'sharing link':f=>f.groups[0].link={scope:'anonymous'},
  'unapproved app':f=>f.groups.push({roles:['write'],grantedToV2:{application:{id:'other'}}}),
  'moved vault':f=>f.vault.parentReference.id='other',
  'moved file':f=>f.file.parentReference.id='other',
  'changed bytes':f=>f.io.read=async()=>new Uint8Array(f.request.bytes.length),
  'stale version':f=>f.io.metadata=async id=>id==='vault'?f.vault:{...f.file,eTag:'v2'}
})){
  test('no upload or binding for '+reason,async()=>{
    const f=fixture(); change(f);
    await assert.rejects(filePrivateTimesheetOriginal(context,f.request,f.io));
    assert.ok(f.actions.every(action=>action==='find'));
  });
}
