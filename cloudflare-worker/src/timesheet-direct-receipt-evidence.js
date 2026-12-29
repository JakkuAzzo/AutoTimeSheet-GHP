// Internal only. The caller must authenticate the run, revalidate the private
// originals, and independently read the published workbook immediately before
// calling. Recording evidence does not complete or release the queue.
import {currentPublicationSourceSql,completePublicationAttachmentsSql} from './timesheet-source-publication-guard.js';

const conflict=()=>Object.assign(new Error('Direct receipt evidence is stale or incomplete'),{status:409});
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

export async function recordDirectReceiptEvidence(env,binding,verified){
 if(!env?.DB||!uuid(binding?.attemptId)||!uuid(binding?.subjectOid)||!digest(binding?.generation)||
    !Number.isSafeInteger(binding?.publicationRevision)||binding.publicationRevision<1||
    typeof binding?.payMonth!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(binding.payMonth)||
    typeof binding?.flowRunId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/.test(binding.flowRunId)||
    typeof binding?.sourceBase64!=='string'||verified?.verified!==true||verified.attemptId!==binding.attemptId||
    verified.flowRunId!==binding.flowRunId||verified.generation!==binding.generation||
    typeof verified.workbookId!=='string'||!/^[A-Za-z0-9!_-]{1,256}$/.test(verified.workbookId)||
    typeof verified.eTag!=='string'||!verified.eTag||verified.eTag.length>500||/[\x00-\x1f\x7f]/.test(verified.eTag)||!digest(verified.verificationDigest))throw conflict();
 let source;try{source=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(binding.sourceBase64),c=>c.charCodeAt(0))))}catch(_){throw conflict();}
 if(![2,3].includes(source?.schemaVersion))throw conflict();
 const rowCheck=source.schemaVersion===3?'source-row-v2':'source-row-v1',at=new Date().toISOString();
 const from=`FROM timesheet_publication_scopes p
 JOIN dispatch_queue q ON q.record_id=p.record_id
 JOIN timesheet_publication_attempts a ON a.record_id=p.record_id AND a.subject_oid=p.subject_oid AND a.pay_month=p.pay_month AND a.revision=p.desired_revision AND a.generation=p.generation
 JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id
 JOIN timesheet_delivery_routes route ON route.record_id=a.record_id AND route.flow_run_id=b.flow_run_id AND route.generation=a.generation
 JOIN timesheet_provider_write_reservations w ON w.attempt_id=a.attempt_id AND w.flow_run_id=b.flow_run_id AND w.generation=a.generation AND w.destination_item_id=route.workbook_id
 JOIN timesheet_provider_write_outcomes o ON o.attempt_id=w.attempt_id
 WHERE a.attempt_id=? AND p.subject_oid=? AND p.pay_month=? AND p.desired_revision=? AND p.generation=? AND b.flow_run_id=? AND p.source_base64=?
 AND q.status='sending' AND route.workbook_id=? AND o.published_etag=? AND o.verification_digest=?
 AND EXISTS(SELECT 1 FROM timesheet_delivery_receipts started WHERE started.record_id=p.record_id AND started.flow_run_id=b.flow_run_id AND started.run_started_at=route.run_started_at AND started.event_type='flow_started' AND json_extract(started.evidence_json,'$.generation')=p.generation)
 AND EXISTS(SELECT 1 FROM timesheet_delivery_receipts v WHERE v.record_id=p.record_id AND v.flow_run_id=b.flow_run_id AND v.run_started_at=route.run_started_at AND v.event_type='workbook_verified' AND json_extract(v.evidence_json,'$.generation')=p.generation AND json_extract(v.evidence_json,'$.sourceRowVerification')=?)
 AND EXISTS(SELECT 1 FROM timesheet_delivery_receipts done WHERE done.record_id=p.record_id AND done.flow_run_id=b.flow_run_id AND done.run_started_at=route.run_started_at AND done.event_type='flow_completed' AND json_extract(done.evidence_json,'$.generation')=p.generation)
 AND ${currentPublicationSourceSql} AND ${completePublicationAttachmentsSql}`;
 const values=[binding.attemptId.toLowerCase(),binding.subjectOid.toLowerCase(),binding.payMonth,binding.publicationRevision,binding.generation,binding.flowRunId,binding.sourceBase64,verified.workbookId,verified.eTag,verified.verificationDigest,rowCheck];
 await env.DB.prepare(`INSERT INTO timesheet_direct_receipt_evidence(attempt_id,record_id,flow_run_id,generation,workbook_id,published_etag,verification_digest,recorded_at)
 SELECT a.attempt_id,p.record_id,b.flow_run_id,p.generation,route.workbook_id,o.published_etag,o.verification_digest,? ${from} ON CONFLICT(attempt_id) DO NOTHING`).bind(at,...values).run();
 const matched=await env.DB.prepare(`SELECT 1 AS ok ${from} AND EXISTS(SELECT 1 FROM timesheet_direct_receipt_evidence e WHERE e.attempt_id=a.attempt_id AND e.record_id=p.record_id AND e.flow_run_id=b.flow_run_id AND e.generation=p.generation AND e.workbook_id=route.workbook_id AND e.published_etag=o.published_etag AND e.verification_digest=o.verification_digest)`).bind(...values).first();
 if(!matched?.ok)throw conflict();
 return true;
}

// Internal only: the authenticated caller must obtain a fresh, independent
// workbook readback and revalidate private originals before invoking this.
// The insert and queue transition occur in one SQLite statement/trigger.
export async function completeDirectReceipt(env,binding,verified){
 if(!env?.DB||!uuid(binding?.attemptId)||!uuid(binding?.subjectOid)||!digest(binding?.generation)||
    !Number.isSafeInteger(binding?.publicationRevision)||binding.publicationRevision<1||typeof binding?.payMonth!=='string'||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(binding.payMonth)||typeof binding?.flowRunId!=='string'||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/.test(binding.flowRunId)||typeof binding?.sourceBase64!=='string'||
    verified?.verified!==true||verified.attemptId!==binding.attemptId||verified.flowRunId!==binding.flowRunId||
    verified.generation!==binding.generation||typeof verified.workbookId!=='string'||!/^[A-Za-z0-9!_-]{1,256}$/.test(verified.workbookId)||
    typeof verified.eTag!=='string'||!verified.eTag||verified.eTag.length>500||/[\x00-\x1f\x7f]/.test(verified.eTag)||!digest(verified.verificationDigest))throw conflict();
 const keys=[binding.attemptId.toLowerCase(),binding.subjectOid.toLowerCase(),binding.payMonth,binding.publicationRevision,binding.generation,binding.flowRunId,binding.sourceBase64,verified.workbookId,verified.eTag,verified.verificationDigest];
 const existing=async()=>env.DB.prepare(`SELECT 1 AS ok FROM timesheet_direct_completions done
  JOIN timesheet_direct_receipt_evidence e ON e.attempt_id=done.attempt_id
  JOIN timesheet_publication_attempts a ON a.attempt_id=e.attempt_id
  JOIN timesheet_publication_scopes p ON p.record_id=a.record_id AND p.subject_oid=a.subject_oid AND p.pay_month=a.pay_month AND p.desired_revision=a.revision AND p.generation=a.generation
  JOIN dispatch_queue q ON q.record_id=p.record_id
  WHERE a.attempt_id=? AND p.subject_oid=? AND p.pay_month=? AND p.desired_revision=? AND p.generation=? AND e.flow_run_id=? AND p.source_base64=?
   AND e.workbook_id=? AND e.published_etag=? AND e.verification_digest=? AND q.status='completed' AND q.last_sent_at IS NULL`).bind(...keys).first();
 if((await existing())?.ok)return true;
 await recordDirectReceiptEvidence(env,binding,verified);
 const result=await env.DB.prepare(`INSERT INTO timesheet_direct_completions(attempt_id,completed_at)
  SELECT a.attempt_id,? FROM timesheet_publication_scopes p
  JOIN timesheet_publication_attempts a ON a.record_id=p.record_id AND a.subject_oid=p.subject_oid AND a.pay_month=p.pay_month AND a.revision=p.desired_revision AND a.generation=p.generation
  JOIN timesheet_direct_receipt_evidence e ON e.attempt_id=a.attempt_id
  JOIN dispatch_queue q ON q.record_id=p.record_id
  WHERE a.attempt_id=? AND p.subject_oid=? AND p.pay_month=? AND p.desired_revision=? AND p.generation=? AND e.flow_run_id=? AND p.source_base64=?
   AND e.workbook_id=? AND e.published_etag=? AND e.verification_digest=? AND q.status='sending' AND q.last_sent_at IS NULL
   AND ${currentPublicationSourceSql} AND ${completePublicationAttachmentsSql}
  ON CONFLICT(attempt_id) DO NOTHING`).bind(new Date().toISOString(),...keys).run();
 if(Number(result?.meta?.changes)===1||(await existing())?.ok)return true;
 throw conflict();
}
