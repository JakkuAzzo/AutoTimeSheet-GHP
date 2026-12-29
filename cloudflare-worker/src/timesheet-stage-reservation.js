import {currentPublicationSourceSql,completePublicationAttachmentsSql} from './timesheet-source-publication-guard.js';

// Internal one-shot reservation. Authentication and a fresh source guard are
// required from the caller before and after this operation and before upload.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID=/^[A-Za-z0-9!_-]{1,256}$/;
const fail=()=>Object.assign(new Error('Staging attempt is stale or needs reconciliation'),{status:409});
export async function reserveStageCopy(env,input){
 const {attemptId,subjectOid,payMonth,publicationRevision,generation,flowRunId,stageFolderId,driveId,reservedAt}=input||{};
 if(!env?.DB||!UUID.test(attemptId||'')||!UUID.test(subjectOid||'')||!/^\d{4}-(0[1-9]|1[0-2])$/.test(payMonth||'')||
  !Number.isSafeInteger(publicationRevision)||publicationRevision<1||!/^[0-9a-f]{64}$/.test(generation||'')||
  typeof flowRunId!=='string'||!flowRunId.trim()||flowRunId.length>240||/[\x00-\x1f\x7f]/.test(flowRunId)||
  !ID.test(stageFolderId||'')||!ID.test(driveId||'')||driveId!==env.SHAREPOINT_DRIVE_ID||stageFolderId!==env.TIMESHEET_WORKBOOK_STAGING_FOLDER_ID||
  typeof reservedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(reservedAt)||!Number.isFinite(Date.parse(reservedAt))||new Date(reservedAt).toISOString()!==reservedAt)throw fail();
 const result=await env.DB.prepare(`INSERT INTO timesheet_stage_copy_reservations
  (attempt_id,flow_run_id,record_id,generation,destination_drive_id,destination_item_id,destination_parent_id,destination_etag,stage_folder_id,reserved_at)
  SELECT a.attempt_id,b.flow_run_id,a.record_id,a.generation,?,r.workbook_id,r.month_folder_id,r.destination_etag,?,?
  FROM timesheet_publication_attempts a JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id
  JOIN timesheet_publication_scopes p ON p.record_id=a.record_id AND p.subject_oid=a.subject_oid AND p.pay_month=a.pay_month AND p.desired_revision=a.revision AND p.generation=a.generation
  JOIN dispatch_queue q ON q.record_id=a.record_id JOIN timesheet_delivery_routes r ON r.record_id=a.record_id AND r.flow_run_id=b.flow_run_id AND r.generation=a.generation
  WHERE a.attempt_id=? AND a.subject_oid=? AND a.pay_month=? AND a.revision=? AND a.generation=? AND b.flow_run_id=?
   AND q.status IN ('sending','sent') AND r.destination_etag IS NOT NULL AND length(r.destination_etag) BETWEEN 1 AND 500
   AND EXISTS(SELECT 1 FROM timesheet_delivery_receipts receipt WHERE receipt.record_id=a.record_id AND receipt.flow_run_id=b.flow_run_id
    AND receipt.run_started_at=r.run_started_at AND receipt.event_type='flow_started' AND json_valid(receipt.evidence_json) AND json_extract(receipt.evidence_json,'$.generation')=a.generation)
   AND r.workbook_id<>? AND r.month_folder_id<>? AND length(r.workbook_id) BETWEEN 1 AND 256 AND length(r.month_folder_id) BETWEEN 1 AND 256
   AND ${currentPublicationSourceSql} AND ${completePublicationAttachmentsSql}
  ON CONFLICT(attempt_id) DO NOTHING RETURNING destination_item_id AS workbookId,destination_parent_id AS parentId,destination_etag AS destinationETag`)
  .bind(driveId,stageFolderId,reservedAt,attemptId,subjectOid,payMonth,publicationRevision,generation,flowRunId,stageFolderId,stageFolderId).first();
 if(!result||!ID.test(result.workbookId||'')||!ID.test(result.parentId||'')||/[\x00-\x1f\x7f]/.test(result.destinationETag||''))throw fail();
 return result;
}
// Internal only: call after independent metadata and byte-for-byte readback.
// A missing or ambiguous receipt never permits another upload attempt.
export async function recordStageCopy(env,input,pin,copy){
 if(!env?.DB||!UUID.test(input?.attemptId||'')||!UUID.test(input?.subjectOid||'')||
  !/^[0-9a-f]{64}$/.test(input?.generation||'')||!Number.isSafeInteger(input?.publicationRevision)||input.publicationRevision<1||
  typeof input?.flowRunId!=='string'||!input.flowRunId.trim()||!ID.test(copy?.itemId||'')||!ID.test(copy?.driveId||'')||!ID.test(copy?.parentId||'')||
  copy.driveId!==env.SHAREPOINT_DRIVE_ID||copy.parentId!==env.TIMESHEET_WORKBOOK_STAGING_FOLDER_ID||
  copy.fileName!==`GMT Candidate - ${input.attemptId}.xlsx`||copy.itemId===pin?.workbookId||
  typeof copy.eTag!=='string'||!copy.eTag||copy.eTag.length>500||/[\x00-\x1f\x7f]/.test(copy.eTag)||!/^[0-9a-f]{64}$/.test(copy.baselineSha256||'')||
  !ID.test(pin?.workbookId||'')||!ID.test(pin?.parentId||'')||typeof pin?.destinationETag!=='string'||!pin.destinationETag)throw fail();
 const result=await env.DB.prepare(`INSERT INTO timesheet_stage_copy_receipts(attempt_id,item_id,item_etag,baseline_sha256,verified_at)
 SELECT s.attempt_id,?,?,?,? FROM timesheet_stage_copy_reservations s
 JOIN timesheet_publication_attempts a ON a.attempt_id=s.attempt_id AND a.record_id=s.record_id AND a.generation=s.generation
 JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id AND b.flow_run_id=s.flow_run_id
 JOIN timesheet_publication_scopes p ON p.record_id=a.record_id AND p.subject_oid=a.subject_oid AND p.pay_month=a.pay_month AND p.desired_revision=a.revision AND p.generation=a.generation
 JOIN dispatch_queue q ON q.record_id=a.record_id JOIN timesheet_delivery_routes r ON r.record_id=a.record_id AND r.flow_run_id=b.flow_run_id AND r.generation=a.generation
 WHERE s.attempt_id=? AND s.flow_run_id=? AND a.subject_oid=? AND a.pay_month=? AND a.revision=? AND a.generation=?
 AND s.destination_drive_id=? AND s.stage_folder_id=? AND s.destination_item_id=? AND s.destination_parent_id=? AND s.destination_etag=?
 AND r.workbook_id=s.destination_item_id AND r.month_folder_id=s.destination_parent_id AND r.destination_etag=s.destination_etag AND q.status IN ('sending','sent')
 AND ${currentPublicationSourceSql} AND ${completePublicationAttachmentsSql}
 ON CONFLICT(attempt_id) DO NOTHING RETURNING item_id`)
 .bind(copy.itemId,copy.eTag,copy.baselineSha256,new Date().toISOString(),input.attemptId,input.flowRunId,input.subjectOid,input.payMonth,input.publicationRevision,input.generation,
 copy.driveId,copy.parentId,pin.workbookId,pin.parentId,pin.destinationETag).first();
 if(result?.item_id!==copy.itemId)throw fail();
}
export async function requireStageCopy(env,input,stage){
 if(!env?.DB||!UUID.test(input?.attemptId||'')||!UUID.test(input?.subjectOid||'')||
  !/^[0-9a-f]{64}$/.test(input?.generation||'')||!Number.isSafeInteger(input?.publicationRevision)||input.publicationRevision<1||
  typeof input?.flowRunId!=='string'||!input.flowRunId.trim()||!ID.test(stage?.itemId||'')||
  stage.driveId!==env.SHAREPOINT_DRIVE_ID||stage.parentId!==env.TIMESHEET_WORKBOOK_STAGING_FOLDER_ID||
  stage.fileName!==`GMT Candidate - ${input.attemptId}.xlsx`||typeof stage.eTag!=='string'||!stage.eTag||stage.eTag.length>500||/[\x00-\x1f\x7f]/.test(stage.eTag))throw fail();
 const result=await env.DB.prepare(`SELECT c.item_id FROM timesheet_stage_copy_receipts c
 JOIN timesheet_stage_copy_reservations s ON s.attempt_id=c.attempt_id
 JOIN timesheet_publication_attempts a ON a.attempt_id=s.attempt_id AND a.record_id=s.record_id AND a.generation=s.generation
 JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id AND b.flow_run_id=s.flow_run_id
 JOIN timesheet_publication_scopes p ON p.record_id=a.record_id AND p.subject_oid=a.subject_oid AND p.pay_month=a.pay_month AND p.desired_revision=a.revision AND p.generation=a.generation
 JOIN dispatch_queue q ON q.record_id=a.record_id JOIN timesheet_delivery_routes r ON r.record_id=a.record_id AND r.flow_run_id=b.flow_run_id AND r.generation=a.generation
 WHERE s.attempt_id=? AND s.flow_run_id=? AND a.subject_oid=? AND a.pay_month=? AND a.revision=? AND a.generation=?
 AND s.destination_drive_id=? AND s.stage_folder_id=? AND c.item_id=? AND r.workbook_id=s.destination_item_id
 AND r.month_folder_id=s.destination_parent_id AND r.destination_etag=s.destination_etag AND q.status IN ('sending','sent')`)
 .bind(input.attemptId,input.flowRunId,input.subjectOid,input.payMonth,input.publicationRevision,input.generation,stage.driveId,stage.parentId,stage.itemId).first();
 if(result?.item_id!==stage.itemId)throw fail();
}

// This reservation is intentionally non-reusable, even if the provider call
// was never observed to finish. An operator must reconcile ambiguous attempts.
export async function reserveProviderWrite(env,input,stage,pin){
 await requireStageCopy(env,input,stage);
 if(!ID.test(pin?.workbookId||'')||!ID.test(pin?.parentId||'')||typeof pin?.destinationETag!=='string'||
  !pin.destinationETag||pin.destinationETag.length>500||/[\x00-\x1f\x7f]/.test(pin.destinationETag))throw fail();
 const row=await env.DB.prepare(`INSERT INTO timesheet_provider_write_reservations
  (attempt_id,flow_run_id,generation,stage_item_id,stage_etag,destination_item_id,destination_etag,reserved_at)
  SELECT a.attempt_id,b.flow_run_id,a.generation,c.item_id,?,r.workbook_id,r.destination_etag,?
  FROM timesheet_publication_attempts a JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id
  JOIN timesheet_publication_scopes p ON p.record_id=a.record_id AND p.subject_oid=a.subject_oid AND p.pay_month=a.pay_month AND p.desired_revision=a.revision AND p.generation=a.generation
  JOIN timesheet_stage_copy_reservations s ON s.attempt_id=a.attempt_id AND s.flow_run_id=b.flow_run_id AND s.generation=a.generation
  JOIN timesheet_stage_copy_receipts c ON c.attempt_id=s.attempt_id
  JOIN dispatch_queue q ON q.record_id=a.record_id
  JOIN timesheet_delivery_routes r ON r.record_id=a.record_id AND r.flow_run_id=b.flow_run_id AND r.generation=a.generation
  WHERE a.attempt_id=? AND a.subject_oid=? AND a.pay_month=? AND a.revision=? AND a.generation=? AND b.flow_run_id=?
   AND c.item_id=? AND s.destination_drive_id=? AND s.stage_folder_id=?
   AND s.destination_item_id=? AND s.destination_parent_id=? AND s.destination_etag=?
   AND r.workbook_id=s.destination_item_id AND r.month_folder_id=s.destination_parent_id AND r.destination_etag=s.destination_etag
   AND q.status IN ('sending','sent')
   AND ${currentPublicationSourceSql} AND ${completePublicationAttachmentsSql}
   AND NOT EXISTS (SELECT 1 FROM timesheet_provider_write_reservations prior
    JOIN timesheet_stage_copy_reservations prior_stage ON prior_stage.attempt_id=prior.attempt_id
    WHERE prior_stage.destination_drive_id=s.destination_drive_id AND prior.destination_item_id=s.destination_item_id
     AND NOT EXISTS (SELECT 1 FROM timesheet_provider_write_outcomes done WHERE done.attempt_id=prior.attempt_id))
  ON CONFLICT DO NOTHING RETURNING attempt_id`)
  .bind(stage.eTag,new Date().toISOString(),input.attemptId,input.subjectOid,input.payMonth,input.publicationRevision,input.generation,input.flowRunId,
   stage.itemId,stage.driveId,stage.parentId,pin.workbookId,pin.parentId,pin.destinationETag).first();
 if(row?.attempt_id!==input.attemptId)throw fail();
}

// Internal only. Call after checked-in bytes and permissions were independently
// read back and the current source, subject and route were checked again.
export async function recordProviderWriteOutcome(env,input,stage,pin,outcome){
 if(!env?.DB||!UUID.test(input?.attemptId||'')||!ID.test(pin?.workbookId||'')||
  typeof outcome?.eTag!=='string'||!outcome.eTag||outcome.eTag.length>500||/[\x00-\x1f\x7f]/.test(outcome.eTag)||
  !/^[0-9a-f]{64}$/.test(outcome?.verificationDigest||''))throw fail();
 const row=await env.DB.prepare(`INSERT INTO timesheet_provider_write_outcomes(attempt_id,published_etag,verification_digest,verified_at)
 SELECT w.attempt_id,?,?,? FROM timesheet_provider_write_reservations w
 JOIN timesheet_stage_copy_reservations s ON s.attempt_id=w.attempt_id
 JOIN timesheet_publication_attempts a ON a.attempt_id=w.attempt_id AND a.generation=w.generation
 JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id AND b.flow_run_id=w.flow_run_id
 JOIN timesheet_publication_scopes p ON p.record_id=a.record_id AND p.subject_oid=a.subject_oid AND p.pay_month=a.pay_month AND p.desired_revision=a.revision AND p.generation=a.generation
 JOIN dispatch_queue q ON q.record_id=a.record_id
 JOIN timesheet_delivery_routes r ON r.record_id=a.record_id AND r.flow_run_id=b.flow_run_id AND r.generation=a.generation
 WHERE w.attempt_id=? AND w.flow_run_id=? AND a.subject_oid=? AND a.pay_month=? AND a.revision=? AND a.generation=?
  AND w.stage_item_id=? AND w.stage_etag=? AND s.destination_drive_id=? AND s.stage_folder_id=?
  AND w.destination_item_id=? AND w.destination_etag=? AND s.destination_parent_id=?
  AND r.workbook_id=w.destination_item_id AND r.month_folder_id=s.destination_parent_id AND r.destination_etag=w.destination_etag
  AND q.status IN ('sending','sent')
  AND ${currentPublicationSourceSql} AND ${completePublicationAttachmentsSql}
 ON CONFLICT DO NOTHING RETURNING attempt_id`)
 .bind(outcome.eTag,outcome.verificationDigest,new Date().toISOString(),input.attemptId,input.flowRunId,input.subjectOid,input.payMonth,input.publicationRevision,input.generation,
  stage.itemId,stage.eTag,stage.driveId,stage.parentId,pin.workbookId,pin.destinationETag,pin.parentId).first();
 if(row?.attempt_id!==input.attemptId)throw fail();
}
