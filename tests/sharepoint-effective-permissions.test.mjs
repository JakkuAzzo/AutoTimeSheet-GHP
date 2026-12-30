import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyWriterEffectivePermissions,createSharePointEffectivePermissionsReader,createSharePointWriterExclusionCheck} from '../cloudflare-worker/src/sharepoint-effective-permissions.js';
import {createGraphWorkbookPermissionPolicy} from '../cloudflare-worker/src/timesheet-workbook-graph-permission-policy.js';
import {createConfiguredSharePointWriterCheck} from '../cloudflare-worker/src/timesheet-bound-workbook-publication.js';

const site={siteId:'11111111-1111-4111-8111-111111111111',webId:'22222222-2222-4222-8222-222222222222',tenantId:'33333333-3333-4333-8333-333333333333',siteUrl:'https://example.sharepoint.com/sites/private'};
const ids={listId:'44444444-4444-4444-8444-444444444444',listItemId:'12',...site};
const book={id:'book',eTag:'etag',parentReference:{driveId:'drive'},sharepointIds:ids};
const stage={id:'stage',eTag:'stage-etag',parentReference:{driveId:'drive'},folder:{},sharepointIds:{...ids,listItemId:'13'}};
const writer={id:'55555555-5555-4555-8555-555555555555',userPrincipalName:'writer@example.test'};
const employee={id:'66666666-6666-4666-8666-666666666666',userPrincipalName:'employee@example.test'};
const accounts={id:'99999999-9999-4999-8999-999999999999',userPrincipalName:'accounts@example.test'};
const input={accounts,driveId:'drive',itemId:'book',eTag:'etag',site,sharepointIds:ids,writer,employee,stageItemId:'stage'};
function io(overrides={}) { return {metadata:async(_drive,item)=>item==='stage'?stage:book,user:async id=>id===writer.id?writer:id===accounts.id?accounts:employee,
 effectivePermissions:async(item,upn)=>item.listItemId==='13'?{High:'0',Low:'5'}:upn===writer.userPrincipalName?{High:'0',Low:'0'}:{High:'0',Low:'5'},...overrides}; }

test('verifies the staging writer and edit rights for both employee and Accounts',async()=>{
 const proof=await verifyWriterEffectivePermissions(input,io());
 assert.equal(proof.verified,true); assert.match(proof.verificationDigest,/^[a-f0-9]{64}$/);
});
test('rejects missing, mismatched or read-only Accounts and employee access on this workbook',async()=>{
 for(const who of [employee,accounts]){
  for(const low of ['0','1','4']){
   const permissions=io().effectivePermissions;
   await assert.rejects(verifyWriterEffectivePermissions(input,io({effectivePermissions:async(item,name)=>
    item.listItemId===ids.listItemId&&name===who.userPrincipalName?{High:'0',Low:low}:permissions(item,name)})));
  }
 }
 for(const principal of [undefined,employee,writer,{...accounts,userPrincipalName:employee.userPrincipalName},
  {...accounts,userPrincipalName:'wrong@example.test'}]){
  await assert.rejects(verifyWriterEffectivePermissions({...input,accounts:principal},io()));
 }
 const first=await verifyWriterEffectivePermissions(input,io());
 const changed=await verifyWriterEffectivePermissions(input,io({effectivePermissions:async(item,name)=>
  name===accounts.userPrincipalName?{High:'0',Low:'7'}:io().effectivePermissions(item,name)}));
 assert.notEqual(first.verificationDigest,changed.verificationDigest);
});
test('rejects access, unknown identities and ineffective positive control',async()=>{
 await assert.rejects(()=>verifyWriterEffectivePermissions(input,io({effectivePermissions:async()=>({High:'0',Low:'1'})})));
 await assert.rejects(()=>verifyWriterEffectivePermissions(input,io({effectivePermissions:async()=>({High:'0',Low:'0'})})));
 await assert.rejects(()=>verifyWriterEffectivePermissions(input,io({effectivePermissions:async(item,upn)=>item.listItemId==='13'?{High:'0',Low:'0'}:upn===writer.userPrincipalName?{High:'0',Low:'0'}:{High:'0',Low:'1'}})));
 await assert.rejects(()=>verifyWriterEffectivePermissions(input,io({user:async()=>({...writer,userPrincipalName:'other@example.test'})})));
});
test('rejects mismatched or changing workbook metadata and malformed permission masks',async()=>{
 await assert.rejects(()=>verifyWriterEffectivePermissions(input,io({metadata:async()=>({...book,sharepointIds:{...ids,listItemId:'13'}})})));
 let count=0; await assert.rejects(()=>verifyWriterEffectivePermissions(input,io({metadata:async()=>++count===1?book:{...book,eTag:'changed'}})));
 await assert.rejects(()=>verifyWriterEffectivePermissions(input,io({effectivePermissions:async()=>({High:'-1',Low:'0'})})));
});
test('reads only the configured SharePoint item and refuses redirects or provider errors',async()=>{
 const calls=[];
 const read=createSharePointEffectivePermissionsReader(site.siteUrl,async(url,options)=>{
  calls.push({url,options});return {ok:true,status:200,redirected:false,json:async()=>({High:'0',Low:'0'})};
 });
 assert.deepEqual(await read({siteUrl:site.siteUrl,listId:ids.listId,listItemId:'12'},writer.userPrincipalName),{High:'0',Low:'0'});
 const url=new URL(calls[0].url);assert.equal(url.origin,'https://example.sharepoint.com');
 assert.match(url.pathname,/lists\(guid'44444444-4444-4444-8444-444444444444'\)\/items\(12\)\/getUserEffectivePermissions\(@u\)$/);
 assert.equal(url.searchParams.get('@u'),"'i:0#.f|membership|writer@example.test'");
 assert.equal(calls[0].options.method,'GET');assert.equal(calls[0].options.redirect,'error');
 await assert.rejects(()=>read({siteUrl:'https://elsewhere.sharepoint.com',listId:ids.listId,listItemId:'12'},writer.userPrincipalName));
 const broken=createSharePointEffectivePermissionsReader(site.siteUrl,async()=>({ok:false,status:403}));
 await assert.rejects(()=>broken({siteUrl:site.siteUrl,listId:ids.listId,listItemId:'12'},writer.userPrincipalName));
});
test('combines provider readback with graph ACL checks for the exact item and version',async()=>{
 const admin='77777777-7777-4777-8777-777777777777',owner='88888888-8888-4888-8888-888888888888';
 const reader=io().effectivePermissions;
 const check=createSharePointWriterExclusionCheck({site,accounts,writerUpn:writer.userPrincipalName,stagingItemId:'stage',metadata:io().metadata,user:io().user,effectivePermissions:reader});
 const policy=createGraphWorkbookPermissionPolicy({adminGroupId:admin,siteOwnerGroupId:owner,employeeId:employee.id,employeeUpn:employee.userPrincipalName,
  stagingWriterId:writer.id,stagingWriterUpn:writer.userPrincipalName,directoryRequest:async()=>({ok:true,json:async()=>({value:[]})}),verifyWriterEffectiveAccess:check});
 const context={driveId:'drive',itemId:'book',eTag:'etag',adminGroupId:admin,siteOwnerGroupId:owner,employeeId:employee.id,
  employeeUpn:employee.userPrincipalName,stagingWriterId:writer.id,adminUsers:[],permissionSnapshotHash:'a'.repeat(64),
  permissions:[{roles:['write'],grantedToV2:{user:{id:employee.id}}}]};
 assert.equal((await policy.verifyStagingWriterExclusion(context)).verified,true);
 await assert.rejects(()=>policy.verifyStagingWriterExclusion({...context,eTag:'other'}));
});
test('pinned site-owner identity cannot bypass independent writer exclusion',async()=>{
 const admin='77777777-7777-4777-8777-777777777777',owner='88888888-8888-4888-8888-888888888888';
 const settings={adminGroupId:admin,siteOwnerGroupId:owner,siteOwnerSharePointGroupId:'3',siteOwnerSharePointGroupResourceId:'site_group_resource_3',
  employeeId:employee.id,employeeUpn:employee.userPrincipalName,stagingWriterId:writer.id,stagingWriterUpn:writer.userPrincipalName,
  directoryRequest:async()=>({ok:true,json:async()=>({value:[]})})};
 const policy=createGraphWorkbookPermissionPolicy(settings);
 const context={...settings,driveId:'drive',itemId:'book',adminUsers:[],permissionSnapshotHash:'a'.repeat(64),
  permissions:[{roles:['write'],grantedToV2:{user:{id:employee.id}}}]};
 assert.equal((await policy.verifyEffectiveAccess(context)).verified,true);
 await assert.rejects(()=>policy.verifyStagingWriterExclusion(context));
 await assert.rejects(()=>policy.verifyEffectiveAccess({...context,siteOwnerSharePointGroupId:'4'}));
 assert.throws(()=>createGraphWorkbookPermissionPolicy({...settings,siteOwnerSharePointGroupResourceId:''}));
});
test('configured provider fails closed with partial settings or wrong SharePoint host',()=>{
 const graph=async()=>{},directory=async()=>{};
 assert.equal(createConfiguredSharePointWriterCheck({},graph,directory),undefined);
 assert.throws(()=>createConfiguredSharePointWriterCheck({SHAREPOINT_EFFECTIVE_ACCESS_SITE_URL:site.siteUrl},graph,directory));
 const env={PRIVATE_TIMESHEET_ACCOUNTS_OID:accounts.id,PRIVATE_TIMESHEET_ACCOUNTS_UPN:accounts.userPrincipalName,ENTRA_TENANT_ID:site.tenantId,SHAREPOINT_GRAPH_CLIENT_ID:writer.id,SHAREPOINT_EFFECTIVE_ACCESS_CLIENT_ID:employee.id,
  SHAREPOINT_SITE_ID:`other.sharepoint.com,${site.siteId},${site.webId}`,
  SHAREPOINT_EFFECTIVE_ACCESS_SITE_URL:site.siteUrl,SHAREPOINT_EFFECTIVE_ACCESS_PRIVATE_KEY:'YQ==',SHAREPOINT_EFFECTIVE_ACCESS_CERTIFICATE:'YQ==',
  TIMESHEET_WORKBOOK_STAGING_WRITER_UPN:writer.userPrincipalName,TIMESHEET_WORKBOOK_STAGING_FOLDER_ID:'stage'};
 assert.throws(()=>createConfiguredSharePointWriterCheck(env,graph,directory));
});
test('configured provider composes Graph identity, pinned metadata and authenticated SharePoint checks',async()=>{
 const keys=await crypto.subtle.generateKey({name:'RSA-PSS',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 const env={PRIVATE_TIMESHEET_ACCOUNTS_OID:accounts.id,PRIVATE_TIMESHEET_ACCOUNTS_UPN:accounts.userPrincipalName,ENTRA_TENANT_ID:site.tenantId,SHAREPOINT_GRAPH_CLIENT_ID:writer.id,SHAREPOINT_EFFECTIVE_ACCESS_CLIENT_ID:employee.id,
  SHAREPOINT_SITE_ID:`example.sharepoint.com,${site.siteId},${site.webId}`,
  SHAREPOINT_EFFECTIVE_ACCESS_SITE_URL:site.siteUrl,
  SHAREPOINT_EFFECTIVE_ACCESS_PRIVATE_KEY:Buffer.from(await crypto.subtle.exportKey('pkcs8',keys.privateKey)).toString('base64'),
  SHAREPOINT_EFFECTIVE_ACCESS_CERTIFICATE:Buffer.from('test-certificate').toString('base64'),TIMESHEET_WORKBOOK_STAGING_WRITER_UPN:writer.userPrincipalName,TIMESHEET_WORKBOOK_STAGING_FOLDER_ID:'stage'};
 const graph=async(drive,path)=>{assert.equal(drive,'drive');assert.match(path,/sharepointIds/);return {ok:true,json:async()=>path.includes('/items/stage')?stage:book};};
 const directory=async(path)=>({ok:true,json:async()=>path.includes(writer.id)?writer:path.includes(accounts.id)?accounts:employee});
 const request=async(url)=>url.startsWith('https://login.microsoftonline.com/')?{ok:true,status:200,json:async()=>({access_token:'fake',token_type:'Bearer'})}:
  {ok:true,status:200,json:async()=>({High:'0',Low:new URL(url).pathname.includes('/items(13)')?'5':new URL(url).searchParams.get('@u').includes('writer@')?'0':'5'})};
 const check=createConfiguredSharePointWriterCheck(env,graph,directory,request);
 const proof=await check({driveId:'drive',itemId:'book',eTag:'etag',stagingWriterId:writer.id,employeeId:employee.id,employeeUpn:employee.userPrincipalName});
 assert.equal(proof.verified,true);
 assert.throws(()=>createConfiguredSharePointWriterCheck({...env,SHAREPOINT_EFFECTIVE_ACCESS_CLIENT_ID:env.SHAREPOINT_GRAPH_CLIENT_ID},graph,directory,request));
});
