// Operational activity, not an independent or tamper-proof audit trail.
const outcomes = {
  login: ['confirmed'], timesheet_submitted: ['confirmed'], timesheet_updated: ['confirmed'],
  receivables_entry_added: ['confirmed'], receivables_entry_updated: ['confirmed'],
  receivables_entry_removed: ['confirmed'], receivables_followup_updated: ['confirmed'],
  xero_snapshot_refreshed: ['confirmed'], xero_invoice_changed: ['confirmed'],
  provider_operation: ['confirmed','rejected','unresolved','partially_confirmed'],
  xero_invoice_create: ['confirmed','rejected','unresolved','partially_confirmed'],
  xero_invoice_update: ['confirmed','rejected','unresolved','partially_confirmed'],
  xero_invoice_send: ['confirmed','rejected','unresolved','partially_confirmed'],
  xero_invoice_delete: ['confirmed','rejected','unresolved','partially_confirmed'],
  xero_invoice_authorised: ['confirmed']
};
const eventFields = new Set(['key','type','outcome','target','targetId','referenceType','subjectOid','subjectUpn']);
function field(value, max, required = false) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error('Invalid activity event');
  return value.trim();
}
export function activityStatement(db, identity, event) {
  if (!identity || !event || typeof event !== 'object' || Array.isArray(event) || Object.keys(event).some(k => !eventFields.has(k))) throw new Error('Invalid activity event');
  const oid=field(identity.oid,160,true), upn=field(identity.upn,320,true).toLowerCase();
  const name=field(identity.name || upn,240,true), key=field(event.key,300,true), type=field(event.type,80,true);
  const outcome=field(event.outcome || 'confirmed',40,true);
  if (!outcomes[type]?.includes(outcome)) throw new Error('Invalid activity event');
  const target=field(event.target,160), targetId=field(event.targetId,180), referenceType=field(event.referenceType,40);
  if (referenceType && !['invoice_number','invoice_id','record_id'].includes(referenceType)) throw new Error('Invalid activity event');
  const subjectOid=field(event.subjectOid,160), subjectUpn=field(event.subjectUpn,320).toLowerCase();
  const fingerprint=JSON.stringify([type,outcome,oid,upn,subjectOid,subjectUpn,targetId,target,referenceType]);
  return db.prepare(`INSERT INTO portal_activity
    (event_key,event_type,actor_oid,actor_upn,actor_name,target_reference,occurred_at,subject_oid,subject_upn,target_id,reference_type,outcome,event_fingerprint)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event_key) DO NOTHING`)
    .bind(key,type,oid,upn,name,target,new Date().toISOString(),subjectOid,subjectUpn,targetId,referenceType,outcome,fingerprint);
}
export async function recordActivity(db, identity, type, { key, target = '' } = {}) {
  await activityStatement(db,identity,{key,type,target,outcome:'confirmed'}).run();
}
export async function listActivity(db, identity, before = '', scope = 'all') {
  if (!identity?.oid || !identity?.upn) throw Object.assign(new Error('Authentication required'), {status:401});
  if (!['all','mine'].includes(scope)) throw Object.assign(new Error('Invalid activity scope'),{status:400});
  if (scope === 'all' && !identity.isAdmin && !identity.canViewAllActivity) throw Object.assign(new Error('Activity is restricted to approved users'), {status:403});
  if (before && !/^[1-9]\d{0,15}$/.test(before)) throw Object.assign(new Error('Invalid activity cursor'), {status:400});
  const query=`SELECT id,event_type,actor_name,actor_upn,target_reference,target_id,reference_type,outcome,occurred_at
    FROM portal_activity WHERE (? = '' OR id < ?) AND (? = 'all' OR (actor_oid = ? AND actor_upn = ?)) ORDER BY id DESC LIMIT 101`;
  const result=await db.prepare(query).bind(before,before,scope,identity.oid,identity.upn.toLowerCase()).all();
  const rows=result.results || [], entries=rows.slice(0,100);
  return {entries,next:rows.length>100 ? String(entries[entries.length-1].id) : null};
}
export async function tryRecordActivity(db, identity, type, options) {
  try { await recordActivity(db, identity, type, options); }
  catch (error) { console.error('Portal activity could not be recorded', type, error?.message || 'storage error'); }
}

// The assertion is inside the batch: D1 otherwise commits zero-row CAS writes.
export async function commitActivityMutation(db, mutation, identity, event, conflictMessage, additional = []) {
  if (!identity?.oid || !identity?.upn) throw new Error('Activity identity is required');
  try {
    await db.batch([mutation,db.prepare('INSERT INTO activity_batch_assertion(value) VALUES(changes())').bind(),
      db.prepare('DELETE FROM activity_batch_assertion').bind(),activityStatement(db,identity,event),...additional]);
  } catch (error) {
    if (String(error?.message || '').includes('CHECK constraint failed: activity_mutation_changed')) throw Object.assign(new Error(conflictMessage),{status:409});
    throw error;
  }
}
