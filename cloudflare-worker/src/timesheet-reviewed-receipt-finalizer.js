// Internal orchestration only. A caller must authenticate the flow run before
// invoking this function. It exposes no route and does not initiate a write.
import { readReviewedBoundSource } from './reviewed-bound-source-reader.js';
import { completeDirectReceipt } from './timesheet-direct-receipt-evidence.js';
import { createGraphStagedWorkbookPublicationAdapter } from './timesheet-workbook-graph-publication-adapter.js';
import { createBoundWorkbookPermissionPolicy, createConfiguredSharePointWriterCheck } from './timesheet-bound-workbook-publication.js';
import { graphSharePointDriveRequest, graphSharePointDirectoryRequest } from './index.js';

const ID=/^[A-Za-z0-9!_-]{1,256}$/;
const SHA=/^[0-9a-f]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unavailable=()=>Object.assign(new Error('Reviewed workbook receipt cannot be verified'),{status:409});
const etag=v=>typeof v==='string'&&v.length>0&&v.length<=500&&!/[\x00-\x1f\x7f]/.test(v);
const sameSource=(a,b)=>['recordId','payMonth','generation','publicationRevision','sourceBase64'].every(key=>a?.[key]===b?.[key]);
function decode(value){
 if(typeof value!=='string'||value.length>300000||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw unavailable();
 try{return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(value),c=>c.charCodeAt(0)));}catch(_){throw unavailable();}
}
async function publishedOutcome(env,binding,recordId){
 return env.DB.prepare(`SELECT route.month_folder_id AS parentId, route.workbook_id AS workbookId,
  outcome.published_etag AS eTag, outcome.verification_digest AS verificationDigest
  FROM timesheet_publication_attempts attempt
  JOIN timesheet_publication_run_bindings run ON run.attempt_id=attempt.attempt_id
  JOIN timesheet_delivery_routes route ON route.record_id=attempt.record_id AND route.flow_run_id=run.flow_run_id AND route.generation=attempt.generation
  JOIN timesheet_provider_write_reservations reservation ON reservation.attempt_id=attempt.attempt_id AND reservation.flow_run_id=run.flow_run_id
   AND reservation.generation=attempt.generation AND reservation.destination_item_id=route.workbook_id
  JOIN timesheet_provider_write_outcomes outcome ON outcome.attempt_id=reservation.attempt_id
  WHERE attempt.attempt_id=? AND attempt.record_id=? AND attempt.subject_oid=? AND attempt.pay_month=?
   AND attempt.revision=? AND attempt.generation=? AND run.flow_run_id=?`).bind(
    binding.attemptId.toLowerCase(),recordId,binding.subjectOid.toLowerCase(),binding.payMonth,
    binding.publicationRevision,binding.generation,binding.flowRunId).first();
}
function realAdapter(env,binding,source){
 const driveId=String(env.SHAREPOINT_DRIVE_ID||''),host=String(env.SHAREPOINT_SITE_ID||'').split(',')[0].toLowerCase();
 const directory=(path,init)=>graphSharePointDirectoryRequest(env,path,init);
 const writerCheck=createConfiguredSharePointWriterCheck(env,(drive,path)=>graphSharePointDriveRequest(env,drive,path,{redirect:'error'}),directory);
 const policy=createBoundWorkbookPermissionPolicy(env,binding.subjectOid,source.employeeUpn,directory,writerCheck);
 return createGraphStagedWorkbookPublicationAdapter({siteHost:host,driveId,
  graphRequest:(path,init)=>graphSharePointDriveRequest(env,driveId,path,init),downloadRequest:(url,init)=>fetch(url,init),permissionPolicy:policy});
}
export async function finalizeReviewedWorkbookReceipt(env,binding,deps={}){
 if(!env?.DB||!UUID.test(String(binding?.attemptId||''))||!UUID.test(String(binding?.subjectOid||''))||
  !/^\d{4}-(0[1-9]|1[0-2])$/.test(binding?.payMonth||'')||!SHA.test(binding?.generation||'')||
  !Number.isSafeInteger(binding?.publicationRevision)||binding.publicationRevision<1||
  typeof binding?.flowRunId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/.test(binding.flowRunId))throw unavailable();
 const read=deps.readSource||((value)=>readReviewedBoundSource(env,value));
 const before=await read(binding),recordJson=decode(before?.sourceBase64);let source;
 try{source=JSON.parse(recordJson);}catch(_){throw unavailable();}
 const upn=String(source?.employeeUpn||source?.employeeEmail||'').trim().toLowerCase();
 const name=String(source?.employeeName||'').trim();
 const fileName=`GMT Timesheet - ${name} - Pay Month ${binding.payMonth}.xlsx`;
 if(!before?.recordId||before.generation!==binding.generation||before.payMonth!==binding.payMonth||before.publicationRevision!==binding.publicationRevision||
  source?.recordId!==before.recordId||source?.payMonth!==binding.payMonth||!/^\S+@\S+\.\S+$/.test(upn)||!name||name.length>180||fileName.length>180||/[\\/\x00-\x1f\x7f]/.test(name))throw unavailable();
 const outcome=await (deps.readOutcome||((value,id)=>publishedOutcome(env,value,id)))(binding,before.recordId);
 const driveId=String(env.SHAREPOINT_DRIVE_ID||'');
 if(!ID.test(driveId)||!ID.test(String(outcome?.parentId||''))||!ID.test(String(outcome?.workbookId||''))||!etag(outcome?.eTag)||!SHA.test(outcome?.verificationDigest||''))throw unavailable();
 // Completion requires an independently implemented provider fence that stays
 // effective through the database commit. No production fence is configured.
 // A metadata recheck alone cannot close the provider/database race.
 if(typeof deps.withProviderFence!=='function')throw unavailable();
 let started=false,finished=false,result,closed=false,fencedResult;
 try {
 fencedResult=await deps.withProviderFence({driveId,itemId:outcome.workbookId,eTag:outcome.eTag},async()=>{
 if(started||closed)throw unavailable();
 started=true;
 const adapter=deps.adapter||realAdapter(env,binding,{employeeUpn:upn});
 if(typeof adapter?.readDestinationMetadata!=='function'||typeof adapter?.verifyDestinationWorkbook!=='function')throw unavailable();
 const item=await adapter.readDestinationMetadata({driveId,itemId:outcome.workbookId});
 if(item?.driveId!==driveId||item.itemId!==outcome.workbookId||item.parentId!==outcome.parentId||item.fileName!==fileName||item.eTag!==outcome.eTag||!Number.isSafeInteger(item.size)||item.size<1)throw unavailable();
 const verified=await adapter.verifyDestinationWorkbook({...item,recordJson,generation:binding.generation,publicationRevision:binding.publicationRevision});
 if(verified?.verified!==true||verified.verificationDigest!==outcome.verificationDigest)throw unavailable();
 const after=await read(binding);if(!sameSource(before,after))throw unavailable();
 // An adapter that returned or rejected without awaiting this callback has
 // already released its asserted fence. Never start a database completion
 // after that point. An in-flight database call remains ambiguous and must
 // be reconciled; only a real fence can protect it until it settles.
 if(closed)throw unavailable();
 const evidence={verified:true,attemptId:binding.attemptId,flowRunId:binding.flowRunId,generation:binding.generation,
  workbookId:outcome.workbookId,eTag:outcome.eTag,verificationDigest:outcome.verificationDigest};
 const complete=deps.complete||((value,result)=>completeDirectReceipt(env,value,result));
 if(await complete({...binding,sourceBase64:before.sourceBase64},evidence)!==true)throw unavailable();
 result={completed:true,recordId:before.recordId,generation:binding.generation,workbookId:outcome.workbookId};
 finished=true;
 return result;
 });
 } finally { closed=true; }
 // A broken fence adapter must not manufacture a success response or swallow
 // an error from the verification callback. This is a contract check, not
 // proof that an adapter actually excludes provider writes.
 if(!started||!finished||fencedResult!==result)throw unavailable();
 return result;
}

// Historical, read-only reconciliation. The caller must authenticate and
// authorize the exact run. This does not assert the workbook is still current
// and never releases a queue item or performs another provider write.
export async function readCompletedReviewedWorkbookReceipt(env,binding){
 if(!env?.DB||!UUID.test(String(binding?.attemptId||''))||!UUID.test(String(binding?.subjectOid||''))||
  !/^\d{4}-(0[1-9]|1[0-2])$/.test(binding?.payMonth||'')||!SHA.test(binding?.generation||'')||
  !Number.isSafeInteger(binding?.publicationRevision)||binding.publicationRevision<1||
  typeof binding?.flowRunId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/.test(binding.flowRunId))throw unavailable();
 const row=await env.DB.prepare(`SELECT evidence.record_id AS recordId,evidence.workbook_id AS workbookId,
  evidence.published_etag AS eTag,evidence.verification_digest AS verificationDigest,done.completed_at AS completedAt
  FROM timesheet_direct_completions done
  JOIN timesheet_direct_receipt_evidence evidence ON evidence.attempt_id=done.attempt_id
  JOIN timesheet_publication_attempts attempt ON attempt.attempt_id=evidence.attempt_id AND attempt.record_id=evidence.record_id AND attempt.generation=evidence.generation
  JOIN timesheet_publication_run_bindings run ON run.attempt_id=attempt.attempt_id AND run.flow_run_id=evidence.flow_run_id
  JOIN timesheet_provider_write_reservations reservation ON reservation.attempt_id=attempt.attempt_id AND reservation.flow_run_id=run.flow_run_id
   AND reservation.generation=attempt.generation AND reservation.destination_item_id=evidence.workbook_id
  JOIN timesheet_provider_write_outcomes outcome ON outcome.attempt_id=reservation.attempt_id
   AND outcome.published_etag=evidence.published_etag AND outcome.verification_digest=evidence.verification_digest
  WHERE attempt.attempt_id=? AND attempt.subject_oid=? AND attempt.pay_month=? AND attempt.revision=?
   AND attempt.generation=? AND run.flow_run_id=?`).bind(binding.attemptId.toLowerCase(),binding.subjectOid.toLowerCase(),binding.payMonth,
    binding.publicationRevision,binding.generation,binding.flowRunId).first();
 if(!row)return null;
 if(typeof row.recordId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(row.recordId)||!ID.test(String(row.workbookId||''))||
  !etag(row.eTag)||!SHA.test(row.verificationDigest||'')||typeof row.completedAt!=='string'||
  !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.completedAt)||!Number.isFinite(Date.parse(row.completedAt))||
  new Date(row.completedAt).toISOString()!==row.completedAt)throw unavailable();
 return {status:'completed-historical',recordId:row.recordId,workbookId:row.workbookId,eTag:row.eTag,
  generation:binding.generation,completedAt:row.completedAt,currentWorkbookVerified:false};
}
