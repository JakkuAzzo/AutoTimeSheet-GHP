import { getJobCardArchiveRecord } from './job-card-archive.js';

// Add exactly one association; never replace other cards on the invoice.
async function addInvoiceLink(env, record, invoiceNumber, identity, lookupInvoice) {
  const number = String(invoiceNumber || '').trim();
  if (!number || number.length > 255) throw Object.assign(new Error('Enter an invoice number of up to 255 characters.'), { status: 400 });
  if (!identity?.oid || !identity?.upn) throw Object.assign(new Error('Authentication required'), { status: 401 });
  const result = await lookupInvoice(number);
  const matches = (result?.invoices || []).filter((invoice) => String(invoice.invoice_number || '').trim().toLowerCase() === number.toLowerCase() && invoice.invoice_id);
  if (matches.length !== 1 || !result?.tenant?.tenant_id) return { linked: false, reason: matches.length > 1 ? 'ambiguous' : 'not-found' };
  const invoice = matches[0];
  await env.DB.prepare(`INSERT OR IGNORE INTO xero_invoice_links (tenant_id, invoice_id, record_id, record_kind, linked_by_upn, linked_at)
    VALUES (?, ?, ?, 'job-cards', ?, ?)`).bind(result.tenant.tenant_id, invoice.invoice_id, record.record_id, identity.upn, new Date().toISOString()).run();
  return { linked: true, invoice_number: invoice.invoice_number };
}

export async function linkArchivedJobCardInvoice(env, recordId, invoiceNumber, identity, lookupInvoice) {
  const record = await getJobCardArchiveRecord(env, recordId);
  let saved = {};
  try { saved = JSON.parse(record.confirmed_json || '{}'); } catch (_) {}
  if (String(saved.invoiceNumber || '').trim() !== String(invoiceNumber || '').trim()) throw Object.assign(new Error('Save the invoice number on this card before linking it.'), { status: 409 });
  return addInvoiceLink(env, record, invoiceNumber, identity, lookupInvoice);
}

export async function linkSubmittedJobCardInvoice(env, recordId, invoiceNumber, identity, lookupInvoice) {
  const record = await env.DB.prepare('SELECT record_id, kind, action, status FROM records WHERE record_id = ?').bind(recordId).first();
  if (!record || record.kind !== 'job-cards' || record.action === 'archive_import' || record.status === 'Deleted') throw Object.assign(new Error('Submitted job card not found.'), { status: 404 });
  return addInvoiceLink(env, record, invoiceNumber, identity, lookupInvoice);
}
