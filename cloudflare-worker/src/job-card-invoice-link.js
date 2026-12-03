import { getJobCardArchiveRecord } from './job-card-archive.js';

// Only adds a link for an exact, unambiguous invoice number. Existing links
// on the invoice belong to other records and must never be replaced here.
export async function linkArchivedJobCardInvoice(env, recordId, invoiceNumber, identity, lookupInvoice) {
  const number = String(invoiceNumber || '').trim();
  if (!number || number.length > 255) throw Object.assign(new Error('Enter an invoice number of up to 255 characters.'), { status: 400 });
  if (!identity?.oid || !identity?.upn) throw Object.assign(new Error('Authentication required'), { status: 401 });
  const record = await getJobCardArchiveRecord(env, recordId);
  const result = await lookupInvoice(number);
  const matches = (result?.invoices || []).filter((invoice) => String(invoice.invoice_number || '').trim().toLowerCase() === number.toLowerCase() && invoice.invoice_id);
  if (matches.length !== 1 || !result?.tenant?.tenant_id) return { linked: false, reason: matches.length > 1 ? 'ambiguous' : 'not-found' };
  const invoice = matches[0];
  const stamp = new Date().toISOString();
  await env.DB.prepare(`INSERT OR IGNORE INTO xero_invoice_links (tenant_id, invoice_id, record_id, record_kind, linked_by_upn, linked_at)
    VALUES (?, ?, ?, 'job-cards', ?, ?)`).bind(result.tenant.tenant_id, invoice.invoice_id, record.record_id, identity.upn, stamp).run();
  return { linked: true, invoice_number: invoice.invoice_number };
}
