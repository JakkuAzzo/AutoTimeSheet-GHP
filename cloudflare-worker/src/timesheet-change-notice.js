import {queuedAttachmentGuard} from './timesheet-queue-attachment-guard.js';
// A correction notice never re-saves the record or dispatches the workbook.
const conflict=()=>Object.assign(new Error('Refresh the correction before checking its notice.'),{status:409});
const denied=()=>Object.assign(new Error('Notification access is restricted.'),{status:403});
const now=()=>new Date().toISOString();
const validEmail=value=>typeof value==='string' && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value) && value.length<=254;
export function noticeEnabled(env){
  return env.TIMESHEET_CHANGE_NOTICES_ENABLED==='true' && !env.SYNTHETIC_RATE_TEST_MODE && env.SYNTHETIC_TEST_SERVICE_ENABLED!=='true';
}
function destination(env){
  const endpoint=env.TIMESHEET_CHANGE_NOTICE_ENDPOINT;
  if(typeof endpoint!=='string'||!/^https:\/\/formsubmit\.co\/ajax\/[a-zA-Z0-9_-]{16,128}$/.test(endpoint))return null;
  const copy=env.TIMESHEET_CHANGE_NOTICE_CC||'';
  if(copy&&!validEmail(copy))return null;
  return {endpoint,copy};
}

// Only a new save can opt in. The reviewed queue is staged without editing
// the underlying record. Later changes invalidate the send authority.
export async function registerChangeNotice(env,identity,input,baseOwnerRevision){
  if(!noticeEnabled(env)||!identity?.oid||!Number.isSafeInteger(baseOwnerRevision)||baseOwnerRevision<0)return null;
  const id=crypto.randomUUID();
  const result=await env.DB.prepare(`INSERT INTO timesheet_change_notices
    (notice_id,record_id,owner_revision,record_revision,editor_oid,manual_fingerprint,state,updated_at)
    SELECT ?,r.record_id,o.revision,v.revision,?,?,'ready',?
    FROM records r JOIN timesheet_owner_revisions o ON o.owner_upn=lower(r.owner_upn)
    JOIN timesheet_review_record_revisions v ON v.record_id=r.record_id
    WHERE r.record_id=? AND r.owner_oid=? AND lower(r.owner_upn)=lower(?) AND r.payload_json=?
      AND o.revision=? AND r.kind='timesheets' AND r.action='pay_month_correction' AND r.status='Submitted'
    ON CONFLICT(record_id,record_revision) DO NOTHING`)
    .bind(id,identity.oid,await manualFingerprint(input),now(),input.recordId,input.ownerOid,input.ownerUpn,input.payloadJson,baseOwnerRevision+1).run();
  return Number(result?.meta?.changes)>0?{id,attempts:0}:null;
}

const current=`FROM timesheet_change_notices n
 JOIN records r ON r.record_id=n.record_id AND r.kind='timesheets' AND r.action='pay_month_correction'
 JOIN timesheet_review_record_revisions v ON v.record_id=r.record_id AND v.revision=n.record_revision
 JOIN timesheet_owner_revisions o ON o.owner_upn=lower(r.owner_upn) AND o.revision=n.owner_revision
 JOIN dispatch_queue q ON q.record_id=r.record_id AND q.status='queued' AND q.attempts=0 AND q.last_sent_at IS NULL
 JOIN timesheet_queue_source_guards g ON g.record_id=r.record_id AND g.owner_upn=o.owner_upn AND g.owner_revision=o.revision
 JOIN record_attachments a ON a.record_id=r.record_id AND a.field_name='attachment_record' AND a.content_base64=g.source_base64
 JOIN timesheet_reviewed_queue_authorizations auth ON auth.record_id=r.record_id AND auth.owner_revision=o.revision
  AND auth.payload_json=r.payload_json AND auth.source_base64=g.source_base64
  AND auth.cycle_start=json_extract(r.payload_json,'$.cycleStart') AND auth.cycle_end=json_extract(r.payload_json,'$.cycleEnd')
  AND auth.period_settings_json=(SELECT json_group_array(json_array(month_key,start_date))
    FROM (SELECT month_key,start_date FROM pay_month_start_settings ORDER BY month_key))
 JOIN private_timesheet_subjects subject ON lower(subject.employee_oid)=lower(r.owner_oid) AND lower(subject.employee_upn)=o.owner_upn
 JOIN timesheet_held_review_evidence h ON h.record_id=r.record_id AND h.owner_revision=o.revision
  AND h.source_base64=g.source_base64 AND h.review_ids_json=auth.review_ids_json
 WHERE r.status='Submitted' AND json_array_length(auth.review_ids_json)>0
 AND NOT EXISTS (SELECT 1 FROM timesheet_ownership_reviews pending LEFT JOIN records origin ON origin.record_id=pending.record_id
   WHERE lower(pending.subject_oid)=lower(r.owner_oid) OR lower(origin.owner_upn)=o.owner_upn)
 AND NOT EXISTS (SELECT 1 FROM json_each(auth.review_ids_json) entry WHERE NOT EXISTS
  (SELECT 1 FROM timesheet_private_original_reviews verified WHERE verified.review_id=entry.value
   AND verified.record_id=r.record_id AND verified.owner_revision=o.revision AND verified.owner_upn=o.owner_upn
   AND verified.employee_oid=r.owner_oid AND verified.decision='rows_match'
   AND NOT EXISTS(SELECT 1 FROM timesheet_original_filing_revocations revoked WHERE revoked.intent_id=verified.intent_id)
   AND NOT EXISTS(SELECT 1 FROM timesheet_private_original_review_events event
     WHERE event.review_id=verified.review_id AND event.event_type='revoked')))
 AND NOT EXISTS(SELECT 1 FROM timesheet_delivery_routes route WHERE route.record_id=r.record_id)`;

// A manual save has no uploaded original. Only the single normal transition
// from Submitted to Queued may follow its opt-in. Never use this proof to
// authorise workbook delivery, a prior rejection from a browser, or an import.
const manualCurrent=`FROM timesheet_change_notices n
 JOIN records r ON r.record_id=n.record_id AND r.kind='timesheets' AND r.action='pay_month_correction'
 JOIN timesheet_review_record_revisions v ON v.record_id=r.record_id AND v.revision=n.record_revision+1
 JOIN timesheet_owner_revisions o ON o.owner_upn=lower(r.owner_upn) AND o.revision=n.owner_revision+1
 JOIN dispatch_queue q ON q.record_id=r.record_id AND q.status='queued' AND q.attempts=0 AND q.last_sent_at IS NULL
 JOIN timesheet_queue_source_guards g ON g.record_id=r.record_id AND g.owner_upn=o.owner_upn AND g.owner_revision=o.revision
 JOIN record_attachments a ON a.record_id=r.record_id AND a.field_name='attachment_record' AND a.content_base64=g.source_base64
 WHERE n.manual_fingerprint IS NOT NULL AND r.status='Queued for Accounts'
 AND ${queuedAttachmentGuard('r.record_id')}
 AND NOT EXISTS(SELECT 1 FROM timesheet_import_source_holds h WHERE h.record_id=r.record_id)
 AND NOT EXISTS(SELECT 1 FROM timesheet_import_source_days h WHERE
  (lower(h.owner_oid)=lower(r.owner_oid) OR lower(h.owner_upn)=o.owner_upn OR (h.owner_oid='' AND h.owner_upn=''))
  AND (h.source_day='*' OR h.source_day BETWEEN json_extract(r.payload_json,'$.cycleStart') AND json_extract(r.payload_json,'$.cycleEnd')))
 AND NOT EXISTS(SELECT 1 FROM timesheet_ownership_reviews pending LEFT JOIN records origin ON origin.record_id=pending.record_id
   WHERE lower(pending.subject_oid)=lower(r.owner_oid) OR lower(origin.owner_upn)=o.owner_upn)
 AND NOT EXISTS(SELECT 1 FROM timesheet_original_filing_intents i WHERE i.record_id=r.record_id)
 AND NOT EXISTS(SELECT 1 FROM timesheet_delivery_routes d WHERE d.record_id=r.record_id)
 AND NOT EXISTS(SELECT 1 FROM timesheet_reviewed_queue_authorizations p WHERE p.record_id=r.record_id)
 AND NOT EXISTS(SELECT 1 FROM timesheet_held_review_evidence e WHERE e.record_id=r.record_id)
 AND NOT EXISTS(SELECT 1 FROM records other WHERE other.kind IN ('timesheets','clock') AND other.status<>'Deleted'
   AND ((lower(other.owner_oid)=lower(r.owner_oid) AND lower(other.owner_upn)<>o.owner_upn)
    OR (lower(other.owner_upn)=o.owner_upn AND lower(other.owner_oid)<>lower(r.owner_oid))))`;
const calendar=`(SELECT json_group_array(json_array(month_key,start_date))
  FROM (SELECT month_key,start_date FROM pay_month_start_settings ORDER BY month_key))`;
const manualSelect=`SELECT n.notice_id,n.record_id,n.state,n.attempts,n.updated_at,n.editor_oid,
 n.manual_fingerprint,r.owner_upn,r.owner_oid,r.payload_json,g.source_base64,${calendar} AS settings ${manualCurrent}`;

async function fingerprint(parts){
  const bytes=new TextEncoder().encode(JSON.stringify(parts));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
}
async function manualFingerprint(input){
  const data=JSON.parse(input.payloadJson);
  const rows=data.rows,deleted=data.deletedDays??[];
  if(!Array.isArray(rows)||!Array.isArray(deleted)||(!rows.length&&!deleted.length)||data.testMode||data.importSourceId||
     rows.some(row=>!row||row.sourceEvidence||row.importSourceId||!row.date))return null;
  return fingerprint([input.ownerOid,input.ownerUpn.toLowerCase(),input.payloadJson]);
}
async function reviewFor(row,identity){
  if(!identity?.isAdmin||!identity.oid||[row.owner_oid,row.editor_oid].some(id=>id.toLowerCase()===identity.oid.toLowerCase()))return null;
  if(row.manual_fingerprint!==await manualFingerprint({ownerOid:row.owner_oid,ownerUpn:row.owner_upn,payloadJson:row.payload_json}))return null;
  return fingerprint([row.notice_id,row.attempts,identity.oid,row.manual_fingerprint,row.source_base64,row.settings]);
}

export async function changeNoticeStatuses(env,records,identity){
  if(!noticeEnabled(env)||!records.length)return;
  const ids=records.map(r=>r.recordId);
  // A workbook attempt can advance the record counters. Preserve a confirmed
  // or unresolved outcome only for that exact authorized snapshot, without
  // re-enabling a send after the queue advances.
  const result=await env.DB.prepare(`WITH requested AS (SELECT value id FROM json_each(?)),
    eligible AS (SELECT n.notice_id ${current} AND n.record_id IN (SELECT id FROM requested))
    SELECT n.record_id,n.state,n.notice_id,n.attempts,n.updated_at,
      CASE WHEN eligible.notice_id IS NULL THEN 0 ELSE 1 END AS eligible
    FROM timesheet_change_notices n JOIN records r ON r.record_id=n.record_id
    LEFT JOIN eligible ON n.notice_id=eligible.notice_id
    WHERE n.record_id IN (SELECT id FROM requested) AND
    (eligible.notice_id IS NOT NULL OR (n.attempts>0 AND r.status<>'Deleted' AND EXISTS(
      SELECT 1 FROM timesheet_reviewed_queue_authorizations proof
      JOIN record_attachments a ON a.record_id=proof.record_id AND a.field_name='attachment_record'
      WHERE proof.record_id=n.record_id AND proof.owner_revision=n.owner_revision
        AND proof.payload_json=r.payload_json AND proof.source_base64=a.content_base64
        AND lower(r.owner_upn)=lower(json_extract(proof.payload_json,'$.employeeEmail'))
    ))) ORDER BY n.record_revision`).bind(JSON.stringify(ids)).all();
  const byId=new Map(result.results.map(row=>[row.record_id,row]));
  // Limit each response to the queue page. Source bytes never leave the Worker.
  if(identity?.isAdmin){
    // Handoff or a later clock entry can advance the owner revision even
    // before workbook dispatch. Keep exact-source history read-only here.
    // Only the current-generation checks below may authorize a send.
    const history=await env.DB.prepare(`SELECT n.record_id,n.state,n.attempts,n.updated_at,
      n.manual_fingerprint,r.owner_oid,r.owner_upn,r.payload_json
      FROM timesheet_change_notices n JOIN records r ON r.record_id=n.record_id
      JOIN dispatch_queue q ON q.record_id=r.record_id
      JOIN timesheet_queue_source_guards g ON g.record_id=n.record_id
        AND g.owner_upn=lower(r.owner_upn) AND g.owner_revision=n.owner_revision+1
      JOIN record_attachments a ON a.record_id=g.record_id AND a.field_name='attachment_record'
        AND a.content_base64=g.source_base64
      WHERE n.manual_fingerprint IS NOT NULL AND n.attempts>0 AND r.status<>'Deleted'
        AND r.kind='timesheets' AND r.action='pay_month_correction'
        AND n.record_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all();
    for(const row of history.results){
      if(byId.has(row.record_id))continue;
      if(row.manual_fingerprint===await manualFingerprint({ownerOid:row.owner_oid,ownerUpn:row.owner_upn,payloadJson:row.payload_json}))
        byId.set(row.record_id,{...row,eligible:0});
    }
    const manual=await env.DB.prepare(`${manualSelect} AND n.record_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all();
    for(const row of manual.results){
      const review=await reviewFor(row,identity);
      byId.set(row.record_id,{...row,manual:true,eligible:review?1:0,review});
    }
  }
  for(const record of records){
    const row=byId.get(record.recordId);
    if(!row)continue;
    const available=row.eligible===1&&!!destination(env)&&!record.workbookWriteHold&&['ready','rejected'].includes(row.state);
    record.changeNotice={state:row.state,attempts:row.attempts,updatedAt:row.updated_at,
      ...(row.manual?{manual:true}:{}),...(available?{id:row.notice_id,...(row.manual?{review:row.review}:{})}:{})};
  }
}

export async function sendChangeNotice(env,identity,body,periods,transport=fetch){
  if(!noticeEnabled(env)||!identity?.oid||!identity.isAdmin)throw denied();
  const manual=Object.hasOwn(body??{},'review');
  if(manual&&(typeof body.review!=='string'||!/^[0-9a-f]{64}$/.test(body.review)))throw conflict();
  if(!body||typeof body.id!=='string'||!/^[a-f0-9-]{36}$/.test(body.id)||
    !Number.isSafeInteger(body.attempts)||body.attempts<0||Object.keys(body).some(k=>!['id','attempts','review'].includes(k)))throw conflict();
  const retry=body.attempts>0;
  const dest=destination(env);
  if(!dest)throw Object.assign(new Error('Correction email service is not configured.'),{status:503});
  const select=manual?manualSelect:`SELECT n.editor_oid,r.owner_upn,r.payload_json ${current}`;
  const row=await env.DB.prepare(`${select}
    AND n.notice_id=? AND n.state=? AND n.attempts=?`).bind(body.id,retry?'rejected':'ready',body.attempts).first();
  if(!row||(manual&&await reviewFor(row,identity)!==body.review))throw conflict();
  const data=JSON.parse(row.payload_json),month=data.payMonth;
  const period=/^\d{4}-\d{2}$/.test(month||'')&&periods.periodForMonth(month);
  if(!period||period.start!==data.cycleStart||period.cycleEnd!==data.cycleEnd||
    period.payrollFriday!==data.payrollFriday||!validEmail(row.owner_upn)||data.testMode||
    data.employeeEmail?.toLowerCase()!==row.owner_upn.toLowerCase())throw conflict();
  // The provider receives a minimal receipt, never the source file or its rows.
  const form=new FormData();
  form.set('_subject','[GMT][TIMESHEET][UPDATE] Pay month '+month);
  form.set('_cc',[...new Set([row.owner_upn,dest.copy].filter(Boolean).map(v=>v.toLowerCase()))].join(','));
  form.set('_captcha','false');
  form.set('notice_reference',body.id);
  form.set('message','A timesheet correction was saved for '+month+'. Sign in to the GMT Staff Portal to review it. Workbook filing is reported separately.');
  const authority=manual?`${manualCurrent} AND n.manual_fingerprint=? AND g.source_base64=? AND ${calendar}=?`:current;
  const bindings=manual?[row.manual_fingerprint,row.source_base64,row.settings]:[];
  const claim=await env.DB.prepare(`UPDATE timesheet_change_notices SET state='sending',attempts=attempts+1,
    updated_at=?,last_actor_oid=? WHERE notice_id=? AND attempts=? AND state=?
    AND notice_id IN (SELECT n.notice_id ${authority} AND n.notice_id=?)`)
    .bind(now(),identity.oid,body.id,body.attempts,retry?'rejected':'ready',...bindings,body.id).run();
  if(!(Number(claim?.meta?.changes)>0))throw conflict();
  // A crash, timeout or malformed reply must leave the notice locked.
  let state='uncertain';
  try{
    const response=await transport(dest.endpoint,{method:'POST',body:form,redirect:'error',
      headers:{accept:'application/json'},signal:AbortSignal.timeout(12000)});
    if(response.ok&&!response.redirected){
      const reply=await response.json();
      if(reply?.success===true||reply?.success==='true')state='accepted';
      else if(reply?.success===false||reply?.success==='false')state='rejected';
    }
  }catch{}
  const update=await env.DB.prepare(`UPDATE timesheet_change_notices SET state=?,updated_at=?
    WHERE notice_id=? AND attempts=? AND state='sending' AND last_actor_oid=?`)
    .bind(state,now(),body.id,body.attempts+1,identity.oid).run();
  if(!(Number(update?.meta?.changes)>0))throw conflict();
  return {state,attempts:body.attempts+1};
}
