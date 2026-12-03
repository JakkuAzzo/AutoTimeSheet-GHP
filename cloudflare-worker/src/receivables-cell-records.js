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
  const result = await db.prepare('SELECT id, invoice_id, field, title, message, image_type, created_at, created_by FROM receivables_cell_records WHERE tenant_id=? AND deleted_at IS NULL ORDER BY created_at, id').bind(tenant).all();
  return result.results || [];
}
export async function addCellRecord(db, record) {
  validateCellRecord(record);
  const created = new Date().toISOString();
  await db.prepare('INSERT INTO receivables_cell_records (id,tenant_id,invoice_id,field,title,message,image_path,image_type,image_hash,created_at,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(record.id,record.tenant,record.invoice,record.field,(record.title || '').trim(),record.message.trim(),record.imagePath || '',record.imageType || '',record.imageHash || '',created,record.actor).run();
  return {id:record.id,invoice_id:record.invoice,field:record.field,title:(record.title || '').trim(),message:record.message.trim(),image_type:record.imageType || '',created_at:created,created_by:record.actor};
}

export async function removeCellRecord(db, tenant, id, actor) {
  if (!tenant || !actor || !/^[0-9a-f-]{36}$/i.test(id || '')) throw invalid('Invalid record');
  const result = await db.prepare('UPDATE receivables_cell_records SET deleted_at=?, deleted_by=? WHERE tenant_id=? AND id=? AND deleted_at IS NULL').bind(new Date().toISOString(),actor,tenant,id).run();
  if (Number(result?.meta?.changes || 0)!==1) throw Object.assign(new Error('Entry not found or already removed'),{status:404});
}
