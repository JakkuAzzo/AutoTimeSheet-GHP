// Publishes a private pay-month workbook only for the exact source generation,
// employee identity, attempt-specific staging item and immutable route bound to
// the authenticated receiving run. Provider writes use the checkout fence.
import { graphSharePointDriveRequest, graphSharePointDirectoryRequest } from './index.js';
import { createGraphStagedWorkbookPublicationAdapter } from './timesheet-workbook-graph-publication-adapter.js';
import { createGraphWorkbookPermissionPolicy } from './timesheet-workbook-graph-permission-policy.js';
import { publishStagedWorkbook } from './timesheet-staged-workbook-publication.js';
import { requireStageCopy, reserveProviderWrite, recordProviderWriteOutcome } from './timesheet-stage-reservation.js';
import { parsePrivateTimesheetAdminUsers } from './private-timesheet-access.js';
import { createSharePointAppOnlyTransport } from './sharepoint-app-only-transport.js';
import { createSharePointEffectivePermissionsReader,createSharePointWriterExclusionCheck } from './sharepoint-effective-permissions.js';

const ID=/^[A-Za-z0-9!_-]{1,256}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL=/^\S+@\S+\.\S+$/;
const conflict=()=>Object.assign(new Error('Bound workbook publication is stale or unavailable'),{status:409});
const unavailable=()=>Object.assign(new Error('Bound workbook publication is unavailable'),{status:503});
const uncertain=()=>Object.assign(new Error('Published workbook requires reconciliation'),{status:503,publicationUncertain:true});
const validETag=value=>typeof value==='string'&&value.length>0&&value.length<=500&&!/[\x00-\x1f\x7f]/.test(value);

function decode(encoded){
 if(typeof encoded!=='string'||encoded.length>300000||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw conflict();
 try{return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)));}catch(_){throw conflict();}
}

function validStage(env,binding,stage){
 if(!stage||typeof stage!=='object'||Array.isArray(stage)||Object.keys(stage).sort().join(',')!=='driveId,eTag,fileName,itemId,parentId'||
   ![stage.driveId,stage.itemId,stage.parentId].every(value=>ID.test(String(value||'')))||!validETag(stage.eTag)||
   typeof stage.fileName!=='string'||stage.fileName.length>180||/[\\/\x00-\x1f]/.test(stage.fileName))throw conflict();
 const driveId=String(env.SHAREPOINT_DRIVE_ID||''),folderId=String(env.TIMESHEET_WORKBOOK_STAGING_FOLDER_ID||'');
 if(!ID.test(driveId)||!ID.test(folderId)||stage.driveId!==driveId||stage.parentId!==folderId||
   stage.fileName!==`GMT Candidate - ${binding.attemptId}.xlsx`)throw unavailable();
 return {driveId,folderId};
}

function sourceSnapshot(value,binding){
 if(!value||typeof value!=='object'||value.recordId==null||value.payMonth!==binding.payMonth||value.generation!==binding.generation||
   !Number.isSafeInteger(value.publicationRevision)||value.publicationRevision!==binding.publicationRevision||typeof value.sourceBase64!=='string')throw conflict();
 const recordJson=decode(value.sourceBase64);let source;
 try{source=JSON.parse(recordJson);}catch(_){throw conflict();}
 const employeeName=String(source?.employeeName||'').trim(),employeeUpn=String(source?.employeeUpn||source?.employeeEmail||'').trim().toLowerCase();
 if(source?.recordId!==value.recordId||source?.payMonth!==value.payMonth||!employeeName||employeeName.length>180||!EMAIL.test(employeeUpn))throw conflict();
 return {...value,recordId:String(value.recordId),recordJson,source,employeeName,employeeUpn};
}

function sameSource(a,b){return a.recordId===b.recordId&&a.payMonth===b.payMonth&&a.generation===b.generation&&
 a.publicationRevision===b.publicationRevision&&a.sourceBase64===b.sourceBase64;}
function routeSnapshot(route,source,binding){
 if(!route||route.generation!==binding.generation||typeof route.run_started_at!=='string'||!route.run_started_at||
   !ID.test(String(route.employee_folder_id||''))||!ID.test(String(route.month_folder_id||''))||
   !ID.test(String(route.workbook_id||''))||!validETag(route.destination_etag))throw conflict();
 return route;
}
function sameRoute(a,b){return a.generation===b.generation&&a.run_started_at===b.run_started_at&&
 a.employee_folder_id===b.employee_folder_id&&a.month_folder_id===b.month_folder_id&&
 a.workbook_id===b.workbook_id&&a.destination_etag===b.destination_etag;}

// Opt-in configuration is complete or it is rejected. Missing configuration
// preserves the existing fail-closed policy and performs no provider access.
export function createConfiguredSharePointWriterCheck(env,graphRequest,directoryRequest,fetchImpl=fetch){
 const values=[env.SHAREPOINT_EFFECTIVE_ACCESS_SITE_URL,env.SHAREPOINT_EFFECTIVE_ACCESS_CLIENT_ID,env.SHAREPOINT_EFFECTIVE_ACCESS_PRIVATE_KEY,env.SHAREPOINT_EFFECTIVE_ACCESS_CERTIFICATE];
 if(values.every(value=>!value))return undefined;
 if(values.some(value=>!value)||typeof graphRequest!=='function'||typeof directoryRequest!=='function')throw unavailable();
 const [host,siteId,webId,...extra]=String(env.SHAREPOINT_SITE_ID||'').split(',');
 const tenantId=String(env.SHAREPOINT_GRAPH_TENANT_ID||env.ENTRA_TENANT_ID||'');let siteUrl;
 try{siteUrl=new URL(env.SHAREPOINT_EFFECTIVE_ACCESS_SITE_URL);}catch(_){throw unavailable();}
 if(extra.length||!UUID.test(siteId||'')||!UUID.test(webId||'')||!UUID.test(tenantId)||!UUID.test(String(env.SHAREPOINT_GRAPH_CLIENT_ID||''))||
   !UUID.test(String(env.SHAREPOINT_EFFECTIVE_ACCESS_CLIENT_ID||''))||String(env.SHAREPOINT_GRAPH_CLIENT_ID).toLowerCase()===String(env.SHAREPOINT_EFFECTIVE_ACCESS_CLIENT_ID).toLowerCase()||siteUrl.hostname.toLowerCase()!==String(host||'').toLowerCase()||
   siteUrl.protocol!=='https:'||siteUrl.port||siteUrl.username||siteUrl.password||siteUrl.search||siteUrl.hash)throw unavailable();
 const site={siteId,webId,tenantId,siteUrl:siteUrl.href.replace(/\/$/,'')};
 const transport=createSharePointAppOnlyTransport({tenantId,clientId:env.SHAREPOINT_EFFECTIVE_ACCESS_CLIENT_ID,siteUrl:site.siteUrl,
  privateKeyPkcs8Base64:env.SHAREPOINT_EFFECTIVE_ACCESS_PRIVATE_KEY,certificateDerBase64:env.SHAREPOINT_EFFECTIVE_ACCESS_CERTIFICATE},fetchImpl);
 return createSharePointWriterExclusionCheck({site,writerUpn:env.TIMESHEET_WORKBOOK_STAGING_WRITER_UPN,stagingItemId:env.TIMESHEET_WORKBOOK_STAGING_FOLDER_ID,
  accounts:{id:env.PRIVATE_TIMESHEET_ACCOUNTS_OID,userPrincipalName:env.PRIVATE_TIMESHEET_ACCOUNTS_UPN},
  metadata:async(drive,item)=>{const response=await graphRequest(drive,`/items/${encodeURIComponent(item)}?$select=id,eTag,parentReference,sharepointIds,folder,file,remoteItem`);
   if(!response?.ok||response.redirected)throw unavailable();return response.json();},
  user:async id=>{const response=await directoryRequest(`/users/${encodeURIComponent(id)}?$select=id,userPrincipalName`,{method:'GET'});
   if(!response?.ok||response.redirected)throw unavailable();return response.json();},
  effectivePermissions:createSharePointEffectivePermissionsReader(site.siteUrl,transport)});
}

export function createBoundWorkbookPermissionPolicy(env,employeeId,employeeUpn,directoryRequest,verifyWriterEffectiveAccess){
 return createGraphWorkbookPermissionPolicy({directoryRequest,
  adminGroupId:env.PRIVATE_TIMESHEET_ADMIN_GROUP_ID,siteOwnerGroupId:env.PRIVATE_TIMESHEET_SITE_OWNER_GROUP_ID,
  siteOwnerSharePointGroupId:env.PRIVATE_TIMESHEET_SHAREPOINT_OWNER_PRINCIPAL_ID,siteOwnerSharePointGroupResourceId:env.PRIVATE_TIMESHEET_SHAREPOINT_OWNER_RESOURCE_ID,
  employeeId,employeeUpn,verifyWriterEffectiveAccess,stagingWriterId:env.TIMESHEET_WORKBOOK_STAGING_WRITER_OID,
  stagingWriterUpn:env.TIMESHEET_WORKBOOK_STAGING_WRITER_UPN,
  adminUsers:parsePrivateTimesheetAdminUsers(env.PRIVATE_TIMESHEET_ADMIN_USERS_JSON)});
}

export async function publishBoundWorkbook(env,binding,stage,io={}){
 if(!env||!binding||!UUID.test(String(binding.attemptId||''))||!UUID.test(String(binding.subjectOid||''))||
   typeof binding.flowRunId!=='string'||!binding.flowRunId.trim()||binding.flowRunId.length>240||/[\x00-\x1f\x7f]/.test(binding.flowRunId)||
   !DIGEST.test(binding.generation||'')||!/^\d{4}-(0[1-9]|1[0-2])$/.test(binding.payMonth||'')||
   !Number.isSafeInteger(binding.publicationRevision)||binding.publicationRevision<1||typeof io.readSource!=='function'||
   typeof io.readRoute!=='function'||typeof io.readSubject!=='function')throw conflict();

 // Reject caller-controlled provider locations before any source or provider
 // access. The source flow may create only this exact attempt-named candidate.
 const {driveId}=validStage(env,binding,stage);
 await (io.requireStageCopy||((value,candidate)=>requireStageCopy(env,value,candidate)))(binding,stage);
 const before=sourceSnapshot(await io.readSource(binding),binding);
 const subject=await io.readSubject(binding.subjectOid);
 if(String(subject?.employee_oid||subject?.subject_oid||'').toLowerCase()!==String(binding.subjectOid).toLowerCase())throw conflict();
 if(subject?.employee_upn&&String(subject.employee_upn).trim().toLowerCase()!==before.employeeUpn)throw conflict();
 const route=routeSnapshot(await io.readRoute(before.recordId,binding),before,binding);

 const siteHost=String(env.SHAREPOINT_SITE_ID||'').split(',')[0].toLowerCase();
 const directoryRequest=(path,init)=>graphSharePointDirectoryRequest(env,path,init);
 const permissionPolicy=io.permissionPolicy||(io.adapter?undefined:createBoundWorkbookPermissionPolicy(env,binding.subjectOid,before.employeeUpn,
  directoryRequest,createConfiguredSharePointWriterCheck(env,(drive,path)=>graphSharePointDriveRequest(env,drive,path,{redirect:'error'}),directoryRequest)));
 const adapter=io.adapter||createGraphStagedWorkbookPublicationAdapter({siteHost,driveId,
  graphRequest:(path,init)=>graphSharePointDriveRequest(env,driveId,path,init),
  downloadRequest:io.downloadRequest||((url,init)=>fetch(url,init)),permissionPolicy:io.isolatedPolicy?{...permissionPolicy,...io.isolatedPolicy}:permissionPolicy});

 const ensureStillBound=async()=>{
  const after=sourceSnapshot(await io.readSource(binding),binding),finalSubject=await io.readSubject(binding.subjectOid),finalRoute=routeSnapshot(await io.readRoute(before.recordId,binding),before,binding);
  if(!sameSource(before,after)||String(finalSubject?.employee_oid||finalSubject?.subject_oid||'').toLowerCase()!==String(binding.subjectOid).toLowerCase()||
    (finalSubject?.employee_upn&&String(finalSubject.employee_upn).trim().toLowerCase()!==before.employeeUpn)||!sameRoute(route,finalRoute))throw conflict();
 };

 const published=await publishStagedWorkbook({siteHost,sourceBase64:before.sourceBase64,generation:before.generation,publicationRevision:binding.publicationRevision,stage,
  destination:{driveId,itemId:route.workbook_id,parentId:route.month_folder_id,
   fileName:io.destinationFileName?.(route,before)||`GMT Timesheet - ${before.employeeName} - Pay Month ${before.payMonth}.xlsx`,
   verificationFileName:`GMT Timesheet - ${before.employeeName} - Pay Month ${before.payMonth}.xlsx`,expectedETag:route.destination_etag},
  readStagedCandidate:adapter.readStagedCandidate,readDestinationMetadata:adapter.readDestinationMetadata,
  verifyBaselinePreservation:adapter.verifyBaselinePreservation,
  // This is called during checked-out candidate verification, before check-in,
  // and again for the published readback. A failed check holds the checkout.
  verifyDestinationWorkbook:async value=>{
   const verified=await adapter.verifyDestinationWorkbook(value);
   await ensureStillBound();
   return verified;
  },
  publishCheckedOutWorkbook:async value=>{
   if(io.isolatedPolicy){
    if(typeof adapter.verifyDestinationAccess!=='function')throw unavailable();
    await adapter.verifyDestinationAccess({driveId,itemId:route.workbook_id,parentId:route.month_folder_id,
     fileName:io.destinationFileName(route,before),eTag:route.destination_etag,generation:before.generation,recordJson:before.recordJson});
   }
   // Preflight performs provider reads and can take time. Recheck the bound
   // source and route before consuming the one-shot reservation or checkout.
   await ensureStillBound();
   await (io.reserveProviderWrite||((request,candidate,pin)=>reserveProviderWrite(env,request,candidate,pin)))(binding,stage,
    {workbookId:route.workbook_id,parentId:route.month_folder_id,destinationETag:route.destination_etag});
   // Reservation is one-shot. If the source changes while it is recorded,
   // stop before checkout and leave the consumed reservation for reconciliation.
   try{await ensureStillBound();}catch(_){throw uncertain();}
   return adapter.publishCheckedOutWorkbook(value);
  }});

 // The provider write and check-in have already completed. A failed or stale
 // post-write check is an ambiguous publication, not a pre-write rejection.
 try {
  await ensureStillBound();
  await (io.recordProviderWriteOutcome||((request,candidate,pin,outcome)=>recordProviderWriteOutcome(env,request,candidate,pin,outcome)))(binding,stage,
   {workbookId:route.workbook_id,parentId:route.month_folder_id,destinationETag:route.destination_etag},published);
 } catch (_) { throw uncertain(); }
 return {published:true,attemptId:binding.attemptId,flowRunId:binding.flowRunId,generation:published.generation,
  workbookId:published.itemId,eTag:published.eTag,verificationDigest:published.verificationDigest};
}
