import { MAX_TASK_BODY_CHARS } from './task-body-limits.js';
// Maps a trusted, already-ingested enquiry to a draft only. No provider call,
// persistence, retry or access-control decision is performed here.
export async function enquiryTaskDraft(enquiry, visibility) {
  const sourceId = typeof enquiry?.sourceRecordId === 'string' ? enquiry.sourceRecordId.trim() : '';
  if (!sourceId || sourceId.length > 500) throw new Error('A valid enquiry source ID is required');
  if (visibility !== 'all_staff') throw new Error('Enquiry tasks must be visible to all staff');
  const message = typeof enquiry.message === 'string' ? enquiry.message.trim() : '';
  if (message.length > MAX_TASK_BODY_CHARS) throw new Error('Enquiry message exceeds the task body limit');
  const taskBody = message;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sourceId));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const bounded = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
  const customer = bounded(enquiry.customerName, 160);
  const type = bounded(enquiry.requestType, 120) || 'Customer enquiry';
  return {
    recordId: `enquiry-task-${hash}`,
    kind: 'tasks',
    action: 'create_request',
    status: 'Active',
    payload: {
      title: `${type}${customer ? ` — ${customer}` : ''}`,
      taskBody,
      sourceEnquiryId: sourceId,
      priority: 'High',
      taskVisibility: visibility,
      assigneeUpn: ''
    }
  };
}
