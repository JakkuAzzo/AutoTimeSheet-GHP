import { commitActivityMutation } from './activity-log.js';
const fields = new Set(['notes','correspondence','status','next_action_date','owner','promised_payment_date']);
const invalid = message => Object.assign(new Error(message), {status:400});
export function validateCellRecord({tenant,invoice,field,message,actor,id,imagePath='',imageType='',title=''}) {
  if (!tenant || !invoice || invoice.length > 160 || !actor || !/^[0-9a-f-]{36}$/i.test(id || '')) throw invalid('Invalid invoice or record');
  if (!fields.has(field)) throw invalid('Invalid field');
  if (typeof title !== 'string' || title.length > 200) throw invalid('Title must be no longer than 200 characters');
  if (typeof message !== 'string' || message.length > 4000) throw invalid('Text must be no longer than 4000 characters');
  if (!title.trim() && !message.trim() && !imagePath) throw invalid('Add text or image');
  if (imagePath && !['image/png','image/jpeg','image/webp'].includes(imageType)) throw invalid('Unsupported image type');
}
export async function listCellRecords(db, tenant) {
  const result = await db.prepare('SELECT id, invoice_id, field, title, message, image_type, created_at, created_by, updated_at, updated_by FROM receivables_cell_records WHERE tenant_id=? AND deleted_at IS NULL ORDER BY created_at, id').bind(tenant).all();
  return result.results || [];
}
export async function addCellRecord(db, record) {
  validateCellRecord(record);
  const created = new Date().toISOString();
  const mutation=db.prepare('INSERT INTO receivables_cell_records (id,tenant_id,invoice_id,field,title,message,image_path,image_type,image_hash,created_at,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(record.id,record.tenant,record.invoice,record.field,(record.title || '').trim(),record.message.trim(),record.imagePath || '',record.imageType || '',record.imageHash || '',created,record.actor);
  const additional=[];
  if (record.imagePath) {
    if (!record.pendingImageId) throw new Error('Pending image identity is required');
    additional.push(db.prepare('DELETE FROM receivables_pending_images WHERE upload_id=? AND entry_id=? AND tenant_id=? AND image_path=? AND actor_oid=?').bind(record.pendingImageId,record.id,record.tenant,record.imagePath,record.identity?.oid || ''));
    additional.push(db.prepare('INSERT INTO activity_batch_assertion(value) VALUES(changes())').bind());
    additional.push(db.prepare('DELETE FROM activity_batch_assertion').bind());
  }
  await commitActivityMutation(db,mutation,record.identity,{key:`receivables:add:${record.id}`,type:'receivables_entry_added',target:record.reference || record.invoice,targetId:record.invoice,referenceType:record.referenceType || 'invoice_id'},'Entry already exists or image upload is untracked',additional);
  return {id:record.id,invoice_id:record.invoice,field:record.field,title:(record.title || '').trim(),message:record.message.trim(),image_type:record.imageType || '',created_at:created,created_by:record.actor};
}

export async function updateCellRecord(db, {tenant,id,title,message,actor,expectedUpdatedAt='',identity,reference='',referenceType=''}) {
  if (!tenant || !actor || !/^[0-9a-f-]{36}$/i.test(id || '')) throw invalid('Invalid record');
  if (typeof title !== 'string' || title.length > 200) throw invalid('Title must be no longer than 200 characters');
  if (typeof message !== 'string' || message.length > 4000) throw invalid('Text must be no longer than 4000 characters');
  const existing = await db.prepare('SELECT id,invoice_id,field,title,message,image_type,created_at,created_by,updated_at,updated_by,image_path FROM receivables_cell_records WHERE tenant_id=? AND id=? AND deleted_at IS NULL').bind(tenant,id).first();
  if (!existing) throw Object.assign(new Error('Entry not found or already removed'),{status:404});
  if (!title.trim() && !message.trim() && !existing.image_path) throw invalid('Add a title, body or image');
  if (String(existing.updated_at || '') !== String(expectedUpdatedAt || '')) throw Object.assign(new Error('This entry changed since it was opened. Reload it before saving.'),{status:409});
  const previous=Date.parse(expectedUpdatedAt || '');
  const updatedAt = new Date(Math.max(Date.now(),Number.isFinite(previous) ? previous+1 : 0)).toISOString();
  const mutation=db.prepare("UPDATE receivables_cell_records SET title=?, message=?, updated_at=?, updated_by=? WHERE tenant_id=? AND id=? AND deleted_at IS NULL AND COALESCE(updated_at,'')=?").bind(title.trim(),message.trim(),updatedAt,actor,tenant,id,String(expectedUpdatedAt || ''));
  await commitActivityMutation(db,mutation,identity,{key:`receivables:edit:${id}:${expectedUpdatedAt || 'initial'}`,type:'receivables_entry_updated',target:reference || existing.invoice_id,targetId:existing.invoice_id,referenceType:referenceType || 'invoice_id'},'This entry changed since it was opened. Reload it before saving.');
  return {id,invoice_id:existing.invoice_id,field:existing.field,title:title.trim(),message:message.trim(),image_type:existing.image_type,created_at:existing.created_at,created_by:existing.created_by,updated_at:updatedAt,updated_by:actor};
}

export async function removeCellRecord(db, tenant, id, actor, {identity,reference='',referenceType=''} = {}) {
  if (!tenant || !actor || !/^[0-9a-f-]{36}$/i.test(id || '')) throw invalid('Invalid record');
  const existing=await db.prepare('SELECT invoice_id FROM receivables_cell_records WHERE tenant_id=? AND id=? AND deleted_at IS NULL').bind(tenant,id).first();
  if (!existing) throw Object.assign(new Error('Entry not found or already removed'),{status:404});
  const mutation=db.prepare('UPDATE receivables_cell_records SET deleted_at=?, deleted_by=? WHERE tenant_id=? AND id=? AND deleted_at IS NULL').bind(new Date().toISOString(),actor,tenant,id);
  try { await commitActivityMutation(db,mutation,identity,{key:`receivables:remove:${id}`,type:'receivables_entry_removed',target:reference || existing.invoice_id,targetId:existing.invoice_id,referenceType:referenceType || 'invoice_id'},'Entry not found or already removed'); }
  catch(error) { if(error.status===409) error.status=404; throw error; }
}
