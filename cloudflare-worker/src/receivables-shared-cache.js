import { commitActivityMutation } from './activity-log.js';
// Pure reconciliation: published snapshots must not lose records when Xero
// moves invoices between the recent, old-open, paid and voided sets.
export function fiveYearCutoff(value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) throw new Error('Invalid refresh time');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d).map(p=>[p.type,p.value]));
  const y = Number(parts.year) - 5, month = Number(parts.month) - 1, day = Number(parts.day);
  const maxDay = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, month, Math.min(day, maxDay))).toISOString().slice(0,10);
}
function dateOf(row) { const value = String(row?.date || '').slice(0,10), date = new Date(value + 'T00:00:00Z'); if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== value) throw new Error('Invoice is missing a valid invoice date'); return value; }
function eligible(row) { return row.type === 'ACCREC' && ['AUTHORISED','PAID'].includes(row.status); }
function validate(row) {
  if (!row || typeof row.invoice_id !== 'string' || !row.invoice_id) throw new Error('Invoice ID missing');
  dateOf(row);
  if (eligible(row) && (!Number.isFinite(row.amount_due) || !Number.isFinite(row.amount_paid) || !row.currency)) throw new Error('Invoice amounts are incomplete');
}
export function validateSnapshotRows(rows) {
  if (!Array.isArray(rows)) throw new Error('Shared snapshot rows are invalid');
  const seen = new Set();
  for (const row of rows) { validate(row); if (!eligible(row) || seen.has(row.invoice_id)) throw new Error('Shared snapshot contains invalid or duplicate invoices'); seen.add(row.invoice_id); }
  return true;
}
export function missingInvoiceIds(baseline, recent, olderOpen, cutoff) {
  const present = new Set([...recent,...olderOpen].map(r=>r.invoice_id));
  return baseline.filter(r => (dateOf(r) >= cutoff || r.status === 'AUTHORISED') && !present.has(r.invoice_id)).map(r=>r.invoice_id);
}
export function reconcileInvoices({baseline,recent,olderOpen,resolved,cutoff}) {
  if (!Array.isArray(baseline) || !Array.isArray(recent) || !Array.isArray(olderOpen) || !Array.isArray(resolved) || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) throw new Error('Invalid reconciliation inputs');
  const old = new Map(), live = new Map();
  for (const row of baseline) { validate(row); if (old.has(row.invoice_id)) throw new Error('Duplicate baseline invoice'); old.set(row.invoice_id,row); }
  for (const row of [...recent,...olderOpen,...resolved]) { validate(row); if (live.has(row.invoice_id)) throw new Error('Duplicate live invoice'); live.set(row.invoice_id,row); }
  const unresolved = missingInvoiceIds(baseline,recent,olderOpen,cutoff).filter(id=>!live.has(id));
  if (unresolved.length) throw new Error('Previously tracked invoices unresolved');
  const result = new Map();
  for (const row of baseline) if (dateOf(row) < cutoff && eligible(row) && row.status === 'PAID') result.set(row.invoice_id,row);
  for (const row of live.values()) { if (eligible(row)) result.set(row.invoice_id,row); else result.delete(row.invoice_id); }
  return [...result.values()].sort((a,b)=>a.invoice_id.localeCompare(b.invoice_id));
}
export function assertStableSnapshots(first,second) {
  function canonical(rows) {
    const seen = new Set();
    return rows.map(row=>{ if (!row?.invoice_id || seen.has(row.invoice_id)) throw new Error('Duplicate or missing invoice ID'); seen.add(row.invoice_id); return row; }).sort((a,b)=>a.invoice_id.localeCompare(b.invoice_id));
  }
  if (JSON.stringify(canonical(first)) !== JSON.stringify(canonical(second))) throw new Error('Xero invoices changed during the consistency check; previous snapshot preserved');
}
export async function checkBaselineFromXero(expected,fetchPage,maxCalls=35) {
  let page=1, all=[], result, count=null;
  do {
    if (page>maxCalls) throw new Error('Xero baseline needs more pages than the safe limit; snapshot was not saved');
    result=await fetchPage(page++);
    if (!result || !Array.isArray(result.invoices) || typeof result.has_more !== 'boolean') throw new Error('Invalid Xero consistency page');
    if (Number.isInteger(result.page_count)) { if (count !== null && count !== result.page_count) throw new Error('Xero page count changed during consistency check'); count = result.page_count; }
    all.push(...result.invoices);
  } while (result.has_more);
  const seen = new Set();
  for (const row of all) { if (!row?.invoice_id || seen.has(row.invoice_id)) throw new Error('Duplicate or missing invoice ID'); seen.add(row.invoice_id); }
  assertStableSnapshots(expected,all.filter(eligible));
}
export async function refreshFromXero({baseline,cutoff,fetchPage,maxCalls=35}) {
  let calls = 0;
  async function get(scope,page,ids) {
    if (++calls > maxCalls) throw new Error('Xero refresh needs more pages than the safe limit; the previous snapshot was preserved');
    const result = await fetchPage(scope,page,ids);
    if (!result || !Array.isArray(result.invoices) || typeof result.has_more !== 'boolean') throw new Error('Invalid Xero refresh page');
    return result;
  }
  async function walk(scope) {
    let page=1, batch, all=[], count=null;
    do { batch=await get(scope,page++); if (Number.isInteger(batch.page_count)) { if (count !== null && count !== batch.page_count) throw new Error('Xero page count changed during refresh'); count = batch.page_count; } all.push(...batch.invoices); } while(batch.has_more);
    return all;
  }
  const recent = await walk('recent');
  const olderOpen = await walk('older_open');
  const recentCheck = await walk('recent');
  const olderOpenCheck = await walk('older_open');
  assertStableSnapshots(recent,recentCheck);
  assertStableSnapshots(olderOpen,olderOpenCheck);
  if (recent.some(r=>r.type !== 'ACCREC' || dateOf(r) < cutoff)) throw new Error('Xero returned an invoice outside the recent refresh range');
  if (olderOpen.some(r=>r.type !== 'ACCREC' || dateOf(r) >= cutoff || r.status !== 'AUTHORISED')) throw new Error('Xero returned an invoice outside the older outstanding range');
  const missing = missingInvoiceIds(baseline,recent,olderOpen,cutoff);
  async function resolveMissing() {
    const resolved = [];
    for (let offset=0;offset<missing.length;offset+=100) {
      const requested = missing.slice(offset,offset+100);
      const batch = await get('ids',1,requested);
      if (batch.invoices.some(r=>!requested.includes(r.invoice_id))) throw new Error('Xero returned an unexpected invoice');
      if (batch.has_more) throw new Error('Invoice ID lookup was incomplete');
      resolved.push(...batch.invoices);
    }
    return resolved;
  }
  const resolved = await resolveMissing();
  assertStableSnapshots(resolved,await resolveMissing());
  return reconcileInvoices({baseline,recent,olderOpen,resolved,cutoff});
}
function canonicalPage(p) { return {run:p.run,tenant_id:p.tenant_id,page:p.page,has_more:p.has_more,invoices:p.invoices,captured_at:p.captured_at}; }
function encode64(bytes) { let str=''; for(const b of bytes) str+=String.fromCharCode(b); return btoa(str).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
export async function signPage(keyBytes,page) {
  const key = await crypto.subtle.importKey('raw',keyBytes,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signature = await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(JSON.stringify(canonicalPage(page))));
  return encode64(new Uint8Array(signature));
}
export async function verifyPages(keyBytes,pages,tenantId) {
  if (!Array.isArray(pages) || !pages.length || pages.length > 1000) throw new Error('Invalid snapshot pages');
  const seen=new Set(), result=[], run=pages[0].run, latest=Date.now();
  if (!/^[0-9a-f-]{36}$/i.test(run || '')) throw new Error('Invalid snapshot run');
  for (let i=0;i<pages.length;i++) {
    const page=pages[i];
    if (page.tenant_id!==tenantId || page.run!==run) throw new Error('Snapshot tenant or run mismatch');
    if (page.page!==i+1 || page.has_more !== (i<pages.length-1) || !Array.isArray(page.invoices)) throw new Error('Incomplete snapshot pages');
    const captured=Date.parse(page.captured_at); if (!Number.isFinite(captured) || captured > latest+60000 || latest-captured>86400000) throw new Error('Snapshot page expired');
    const expected=await signPage(keyBytes,page); if (typeof page.signature !== 'string' || page.signature.length!==expected.length) throw new Error('Invalid page signature');
    let diff=0; for(let j=0;j<expected.length;j++) diff |= expected.charCodeAt(j)^page.signature.charCodeAt(j); if(diff) throw new Error('Invalid page signature');
    for(const row of page.invoices) { if (!row || !row.invoice_id || seen.has(row.invoice_id)) throw new Error('Duplicate or missing invoice ID'); seen.add(row.invoice_id); if (eligible(row)) {validate(row);result.push(row);} }
  }
  return result;
}
export async function publishPointer(db,tenant,path,refreshedAt,contentHash,expectedVersion,identity) {
  const mutation = expectedVersion === 0
    ? await db.prepare('INSERT INTO receivables_cache_snapshots (tenant_id, snapshot_path, refreshed_at, content_hash, version) VALUES (?, ?, ?, ?, 1) ON CONFLICT(tenant_id) DO NOTHING').bind(tenant,path,refreshedAt,contentHash)
    : await db.prepare('UPDATE receivables_cache_snapshots SET snapshot_path=?, refreshed_at=?, content_hash=?, version=version+1 WHERE tenant_id=? AND version=?').bind(path,refreshedAt,contentHash,tenant,expectedVersion);
  await commitActivityMutation(db,mutation,identity,{key:`xero-snapshot:${tenant}:${expectedVersion+1}`,type:'xero_snapshot_refreshed',outcome:'confirmed'},'The shared snapshot changed during refresh; reload it and try again');
  return expectedVersion+1;
}
