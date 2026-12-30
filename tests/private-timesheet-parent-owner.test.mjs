import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyPrivateTimesheetParent,ensurePrivateTimesheetFolder,verifyPrivateTimesheetWorkbook,verifyPrivateCandidatePermissionListing} from '../cloudflare-worker/src/private-timesheet-access.js';
import {verifyPrivateTimesheetOriginal} from '../cloudflare-worker/src/private-timesheet-originals.js';
import {createHash} from 'node:crypto';

const admin='11111111-1111-4111-8111-111111111111',owner='22222222-2222-4222-8222-222222222222';
const context={adminGroupId:admin,siteOwnerGroupId:owner,siteOwnerSharePointGroupId:'3',siteOwnerSharePointGroupResourceId:'site_group_resource_3'};
const adminGrant=()=>({roles:['write'],grantedToV2:{group:{id:admin}}});
const ownerGrant=()=>({roles:['owner'],grantedToV2:{group:{id:owner}}});
const siteOwnerGrant=()=>({roles:['owner'],grantedTo:{user:{displayName:'Site Owners'}},grantedToV2:{siteGroup:{id:'3',displayName:'Site Owners',loginName:'Site Owners'},sharePointGroup:{id:'site_group_resource_3',principalId:'3',title:'Site Owners'}}});
const check=(ctx,entry)=>verifyPrivateTimesheetParent(ctx,[adminGrant(),ownerGrant(),entry]);

test('a pinned SharePoint site-owner entry is accepted alongside the required groups',()=>{
  assert.doesNotThrow(()=>check(context,siteOwnerGrant()));
  assert.throws(()=>check({...context,siteOwnerSharePointGroupId:''},siteOwnerGrant()),/could not be verified/);
  assert.throws(()=>check({...context,siteOwnerSharePointGroupResourceId:'other_resource'},siteOwnerGrant()),/could not be verified/);
});
test('employee folder and workbook accept only the pinned owner entry and retain employee isolation',async()=>{
  const employee='33333333-3333-4333-8333-333333333333',other='44444444-4444-4444-8444-444444444444';
  const userGrant=id=>({roles:['write'],grantedToV2:{user:{id}}});
  let grants=[adminGrant(),ownerGrant(),siteOwnerGrant(),userGrant(employee)];
  const folderContext={...context,employeeId:employee,employeeUpn:'employee@example.test',parentId:'parent'};
  const io={verifyParent:async()=>{},find:async()=>({id:'root',folder:{},parentReference:{id:'parent'}}),wasCreatedByApp:async()=>true,permissions:async()=>grants};
  assert.equal((await ensurePrivateTimesheetFolder(folderContext,io)).id,'root');
  await assert.rejects(ensurePrivateTimesheetFolder({...folderContext,siteOwnerSharePointGroupId:''},io),/could not be verified/);
  grants=[...grants,userGrant(other)];
  await assert.rejects(ensurePrivateTimesheetFolder(folderContext,io),/could not be verified/);
  grants=[adminGrant(),ownerGrant(),siteOwnerGrant(),userGrant(employee)];
  const workbookContext={...folderContext,rootId:'root',payMonth:'2026-12',employeeName:'Employee'};
  const workbookIo={verifyParent:async()=>{},metadata:async()=>({id:'root',folder:{},parentReference:{id:'parent'}}),permissions:async()=>grants,
    findChild:async(parent,name)=>parent==='root'?{id:'month',name:'2026-12',folder:{},parentReference:{id:'root'}}:
      {id:'book',name,file:{mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},parentReference:{id:'month'},eTag:'v1'}};
  assert.equal((await verifyPrivateTimesheetWorkbook(workbookContext,workbookIo)).workbookId,'book');
  grants=[...grants,{roles:['write'],link:{scope:'organization'}}];
  await assert.rejects(verifyPrivateTimesheetWorkbook(workbookContext,workbookIo),/could not be verified/);
});
test('the owner exception fails closed for altered roles, sharing links or extra identities',()=>{
  for(const mutate of [p=>p.roles=['write'],p=>p.link={scope:'organization'},p=>p.grantedToV2.user={id:'other'},
    p=>p.grantedTo.user.id='other',p=>p.grantedToV2.siteGroup.id='4',p=>p.grantedToV2.sharePointGroup.principalId='4',
    p=>p.grantedToV2.siteGroup.extra={id:'other'},p=>p.grantedToIdentitiesV2=[{user:{id:'other'}}]]){
    const entry=siteOwnerGrant();mutate(entry);assert.throws(()=>check(context,entry),/could not be verified/);
  }
  assert.throws(()=>verifyPrivateTimesheetParent(context,[adminGrant(),siteOwnerGrant()]),/could not be verified/);
  assert.throws(()=>verifyPrivateTimesheetParent(context,[ownerGrant(),siteOwnerGrant()]),/could not be verified/);
});
test('workbook readback requires the pinned group plus the original employee and admin grants',()=>{
  const employee='33333333-3333-4333-8333-333333333333',writer='44444444-4444-4444-8444-444444444444';
  const policy={...context,employeeId:employee,employeeUpn:'employee@example.test',stagingWriterId:writer};
  const employeeGrant={roles:['write'],grantedToV2:{user:{id:employee}}};
  const grants=[adminGrant(),ownerGrant(),siteOwnerGrant(),employeeGrant];
  assert.doesNotThrow(()=>verifyPrivateCandidatePermissionListing(policy,grants,{}));
  assert.throws(()=>verifyPrivateCandidatePermissionListing({...policy,siteOwnerSharePointGroupId:''},grants,{}),/could not be verified/);
  assert.throws(()=>verifyPrivateCandidatePermissionListing(policy,[...grants,{roles:['write'],grantedToV2:{user:{id:writer}}}],{}),/could not be verified/);
});
test('private original readback preserves owner and attachment checks',async()=>{
  const bytes=new TextEncoder().encode('source'),hash=createHash('sha256').update(bytes).digest('hex');
  const proof={itemId:'item',vaultId:'vault',sourceSha256:hash,fileName:hash+'.txt',eTag:'v1',reviewState:'pending'};
  const config={...context,parentId:'parent',vaultId:'vault'};
  const item={id:'item',name:proof.fileName,file:{},parentReference:{id:'vault'},eTag:'v1',size:bytes.length};
  let grants=[adminGrant(),ownerGrant(),siteOwnerGrant()];
  const io={permissions:async()=>grants,metadata:async id=>id==='vault'?{id:'vault',folder:{},parentReference:{id:'parent'}}:item,
    findChild:async()=>item,read:async()=>bytes};
  assert.equal((await verifyPrivateTimesheetOriginal(config,proof,io)).sourceSha256,hash);
  grants=[...grants,{roles:['read'],link:{scope:'organization'}}];
  await assert.rejects(verifyPrivateTimesheetOriginal(config,proof,io),/could not be verified/);
});
