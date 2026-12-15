// A paid invoice is not proof that its bank transactions have been reconciled.
// Fail closed when the invoice or any linked payment is incomplete or ambiguous.
export function classifyInvoiceReconciliation(invoice, payments) {
  if (!invoice || invoice.Type !== 'ACCREC' || !Number.isFinite(Number(invoice.AmountDue)) || invoice.AmountDue == null) return 'unknown';
  if (Number(invoice.AmountDue) > 0) return 'outstanding';
  if (invoice.Status !== 'PAID' || !Array.isArray(invoice.Payments) || !invoice.Payments.length || !Array.isArray(payments) || payments.length !== invoice.Payments.length) return 'unknown';
  const expected = invoice.Payments.map(p => p?.PaymentID);
  if (expected.some(id => typeof id !== 'string' || !id) || new Set(expected).size !== expected.length) return 'unknown';
  const seen = new Set();
  for (const payment of payments) {
    if (!payment || !expected.includes(payment.PaymentID) || seen.has(payment.PaymentID) || payment.Invoice?.InvoiceID !== invoice.InvoiceID || payment.Status !== 'AUTHORISED' || typeof payment.IsReconciled !== 'boolean') return 'unknown';
    seen.add(payment.PaymentID);
  }
  if (Number(invoice.AmountCredited || 0) !== 0 || (invoice.CreditNotes || []).length || (invoice.Prepayments || []).length || (invoice.Overpayments || []).length) return 'unknown';
  const paid = Number(invoice.AmountPaid), total = Number(invoice.Total);
  const amount = payments.reduce((sum, p) => sum + Number(p.Amount), 0);
  if (![paid, total, amount].every(Number.isFinite) || Math.abs(amount-paid) > 0.005 || Math.abs(paid-total) > 0.005) return 'unknown';
  return payments.every(p => p.IsReconciled) ? 'reconciled' : 'unreconciled';
}

export async function readInvoiceReconciliation(invoiceId, read) {
  const data = await read(`/Invoices/${encodeURIComponent(invoiceId)}`);
  const invoice = data?.Invoices?.[0];
  if (!invoice || invoice.InvoiceID !== invoiceId) throw Object.assign(new Error('Invoice could not be verified'), {status:503});
  let payments = [];
  if (invoice.AmountDue != null && Number(invoice.AmountDue) <= 0 && Array.isArray(invoice.Payments) && invoice.Payments.length && invoice.Payments.length <= 20) {
    for (const item of invoice.Payments) {
      if (!/^[0-9a-f-]{36}$/i.test(item?.PaymentID || '')) { payments = []; break; }
      const result = await read(`/Payments/${encodeURIComponent(item.PaymentID)}`);
      if (!Array.isArray(result?.Payments) || result.Payments.length !== 1) { payments = []; break; }
      payments.push(result.Payments[0]);
    }
  }
  return {invoice, state:classifyInvoiceReconciliation(invoice,payments)};
}
