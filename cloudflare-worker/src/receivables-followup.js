import { commitActivityMutation } from './activity-log.js';
const fields = {notes:4000, correspondence:4000, status:200, next_action_date:10, owner:320, promised_payment_date:10};
function invalid(message) { return Object.assign(new Error(message), {status:400}); }
function dateValue(value) {
  if (!value) return '';
  const date = new Date(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== value) throw invalid('Enter a valid date');
  return value;
}
export async function listFollowups(db, tenantId) {
  const result = await db.prepare('SELECT invoice_id, notes, correspondence, status, next_action_date, owner, promised_payment_date, version, updated_at, updated_by FROM receivables_followups WHERE tenant_id = ? ORDER BY invoice_id').bind(tenantId).all();
  return result.results || [];
}
export async function saveFollowup(db, tenantId, invoiceId, input, actor, {identity,reference='',referenceType=''} = {}) {
  if (!tenantId || !invoiceId || invoiceId.length > 160 || !Number.isInteger(input?.version) || input.version < 0) throw invalid('Invalid invoice or version');
  const values = {};
  for (const [field, limit] of Object.entries(fields)) {
    const value = input[field] == null ? '' : input[field];
    if (typeof value !== 'string' || value.length > limit) throw invalid('Invalid ' + field);
    values[field] = field.endsWith('_date') ? dateValue(value) : value.trim();
  }
  const timestamp = new Date().toISOString();
  const args = [values.notes,values.correspondence,values.status,values.next_action_date,values.owner,values.promised_payment_date,timestamp,actor];
  const mutation = input.version === 0
    ? await db.prepare('INSERT INTO receivables_followups (notes, correspondence, status, next_action_date, owner, promised_payment_date, updated_at, updated_by, tenant_id, invoice_id, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT(tenant_id, invoice_id) DO NOTHING').bind(...args,tenantId,invoiceId)
    : await db.prepare('UPDATE receivables_followups SET notes=?, correspondence=?, status=?, next_action_date=?, owner=?, promised_payment_date=?, updated_at=?, updated_by=?, version=version+1 WHERE tenant_id=? AND invoice_id=? AND version=?').bind(...args,tenantId,invoiceId,input.version);
  await commitActivityMutation(db,mutation,identity,{key:`receivables:followup:${tenantId}:${invoiceId}:${input.version+1}`,type:'receivables_followup_updated',target:reference || invoiceId,targetId:invoiceId,referenceType:referenceType || 'invoice_id'},'This follow-up was changed by someone else. Reload before saving.');
  return {...values,invoice_id:invoiceId,version:input.version+1,updated_at:timestamp,updated_by:actor};
}
