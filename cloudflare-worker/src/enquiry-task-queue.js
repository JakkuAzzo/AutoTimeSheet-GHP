import { enquiryTaskDraft } from './enquiry-task-draft.js';

// Only D1 enquiry records created by the authenticated portal path are used.
// A missing audience or staff roster leaves the durable queue untouched.
export function enquiryTaskQueueConfig(env, taskStaffUpns) {
  const audience = env.ENQUIRY_TASK_VISIBILITY;
  const staff = new Set((Array.isArray(taskStaffUpns) ? taskStaffUpns : []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean));
  const assignee = String(env.ENQUIRY_TASK_ASSIGNEE_UPN || '').trim().toLowerCase();
  const configured = !!env.DB && audience === 'all_staff' && staff.size > 0 && (!assignee || staff.has(assignee));
  return { audience, staff, assignee, configured };
}

export async function processEnquiryTaskQueue(env, taskStaffUpns, limit = 25) {
  const { audience, staff, assignee, configured } = enquiryTaskQueueConfig(env, taskStaffUpns);
  if (!configured) return { processed: 0, failed: 0, configured: false };
  const maximum = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 25));
  const pending = await env.DB.prepare(`SELECT q.enquiry_id,r.owner_oid,r.owner_upn,r.employee_name,r.kind,r.status,r.payload_json,r.submitted_at,r.record_date
    FROM enquiry_task_queue q JOIN records r ON r.record_id=q.enquiry_id
    WHERE q.state='pending' ORDER BY COALESCE(q.last_attempt_at,''),q.queued_at,q.enquiry_id LIMIT ?`).bind(maximum).all();
  let processed = 0, failed = 0;
  for (const source of pending.results || []) {
    const at = new Date().toISOString();
    let expectedDraft = null;
    await env.DB.prepare("UPDATE enquiry_task_queue SET attempts=attempts+1,last_attempt_at=? WHERE enquiry_id=? AND state='pending'").bind(at,source.enquiry_id).run();
    try {
      if (source.kind !== 'enquiries' || !source.owner_oid || !staff.has(String(source.owner_upn || '').trim().toLowerCase()) || source.status === 'Deleted') throw new Error('Source unavailable or creator not in task staff directory');
      let data; try { data=JSON.parse(source.payload_json || '{}'); } catch (_) { throw new Error('Source payload invalid'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Source payload invalid');
      const email = typeof (data.customerEmail || data.email) === 'string' ? String(data.customerEmail || data.email).trim().slice(0,320) : '';
      const phone = typeof data.customerPhone === 'string' ? data.customerPhone.trim().slice(0,120) : '';
      const contact = [email && `Email: ${email}`, phone && `Phone: ${phone}`].filter(Boolean).join('\n');
      const booking = data.sourceAction === 'booking_request' ? [data.preferredDate, data.preferredTime, data.duration].filter(x => typeof x === 'string' && x).join(' · ') : '';
      const topic = typeof data.serviceTopic === 'string' ? data.serviceTopic.trim().slice(0,160) : '';
      const message = [contact, topic && `Service: ${topic}`, booking && `Preferred booking: ${booking}`, typeof data.message === 'string' ? data.message.trim() : ''].filter(Boolean).join('\n\n');
      const draft = await enquiryTaskDraft({ sourceRecordId:source.enquiry_id, customerName:data.customerName, requestType:data.requestType, message },audience);
      expectedDraft = draft;
      draft.payload.assigneeUpn = assignee;
      const payload = JSON.stringify(draft.payload);
      const result = await env.DB.batch([
        env.DB.prepare(`INSERT OR IGNORE INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,start_date,end_date,record_date,submitted_at,updated_at,issue,payload_json)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM records r JOIN enquiry_task_queue q ON q.enquiry_id=r.record_id WHERE r.record_id=? AND r.kind='enquiries' AND r.owner_oid=? AND r.owner_upn=? AND r.status=? AND r.payload_json IS ? AND q.state='pending')`)
          .bind(draft.recordId,source.owner_oid,source.owner_upn,source.employee_name,'tasks',draft.action,draft.status,'','',source.record_date || '',source.submitted_at || at,at,'',payload,source.enquiry_id,source.owner_oid,source.owner_upn,source.status,source.payload_json),
        env.DB.prepare(`UPDATE enquiry_task_queue SET state='created',task_id=?,created_at=?,last_error=NULL WHERE enquiry_id=? AND state='pending'
          AND EXISTS(SELECT 1 FROM records r WHERE r.record_id=? AND r.kind='enquiries' AND r.owner_oid=? AND r.owner_upn=? AND r.status=? AND r.payload_json IS ?)
          AND EXISTS(SELECT 1 FROM records t WHERE t.record_id=? AND t.kind='tasks' AND t.owner_oid=? AND t.owner_upn=? AND t.action=? AND t.status=? AND t.payload_json IS ?)`)
          .bind(draft.recordId,at,source.enquiry_id,source.enquiry_id,source.owner_oid,source.owner_upn,source.status,source.payload_json,draft.recordId,source.owner_oid,source.owner_upn,draft.action,draft.status,payload)
      ]);
      if (Number(result?.[1]?.meta?.changes || 0) !== 1) throw new Error('Source changed or task conflict');
      processed++;
    } catch (error) {
      // A competing worker, or this batch with a lost response, may already
      // have committed the deterministic task. Reconcile before reporting a
      // failure; unverifiable or conflicting outcomes remain failures.
      if (expectedDraft) {
        try {
          const completed = await env.DB.prepare(`SELECT q.state,q.task_id FROM enquiry_task_queue q JOIN records t ON t.record_id=q.task_id
            WHERE q.enquiry_id=? AND q.state='created' AND q.task_id=? AND t.kind='tasks' AND t.action=? AND t.owner_oid=? AND t.owner_upn=?`)
            .bind(source.enquiry_id,expectedDraft.recordId,expectedDraft.action,source.owner_oid,source.owner_upn).first();
          if (completed) continue;
        } catch (_) { /* Preserve the failure when verification is unavailable. */ }
      }
      failed++;
      const reason = /(?:too long|exceeds the task body limit)/.test(String(error?.message)) ? 'Message exceeds task body limit' : 'Source unavailable, changed, or task could not be created';
      await env.DB.prepare("UPDATE enquiry_task_queue SET last_error=? WHERE enquiry_id=? AND state='pending'").bind(reason,source.enquiry_id).run();
    }
  }
  return { processed, failed, configured: true };
}
