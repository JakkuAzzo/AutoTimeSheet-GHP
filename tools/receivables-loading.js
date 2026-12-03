(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GMTReceivablesLoading = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function formatRetryCountdown(seconds) {
    seconds = Math.max(0, Math.ceil(Number(seconds) || 0));
    var hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60), remaining = seconds % 60;
    return hours + (hours === 1 ? ' hr ' : ' hrs ') + minutes + (minutes === 1 ? ' min ' : ' mins ') + remaining + (remaining === 1 ? ' sec' : ' secs');
  }
  function valid(snapshot) {
    return snapshot && snapshot.complete === true && typeof snapshot.tenant_id === 'string' && !!snapshot.tenant_id && typeof snapshot.tenant_name === 'string' && Number.isFinite(Date.parse(snapshot.saved_at)) && Array.isArray(snapshot.invoices) && snapshot.invoices.every(function (r) { return r && typeof r.invoice_id === 'string' && !!r.invoice_id && (!(r.type === 'ACCREC' && ['AUTHORISED','PAID'].includes(r.status)) || (Number.isFinite(r.amount_due) && Number.isFinite(r.amount_paid) && !!r.currency)); });
  }
  function key(owner) { return 'gmt-receivables-v1:' + owner; }
  function saveSnapshot(storage, owner, snapshot) { if (!storage || !owner || !valid(snapshot)) return false; try { storage.setItem(key(owner), JSON.stringify(snapshot)); return true; } catch (_) { return false; } }
  function loadSnapshot(storage, owner) { if (!storage || !owner) return null; try { var data = JSON.parse(storage.getItem(key(owner)) || 'null'); return valid(data) ? data : null; } catch (_) { return null; } }
  async function fetchWithRetry(request, onRetry, sleep) {
    sleep = sleep || function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
    for (var attempt = 0; ; attempt++) {
      try { return await request(); } catch (error) {
        if (attempt >= 4 || error.status !== 503 || error.message !== 'Xero authorisation is being refreshed. Retry shortly.') throw error;
        onRetry(attempt + 1); await sleep(3000 * (attempt + 1));
      }
    }
  }
  function createPageAccumulator() {
    var seen = new Set(), invoices = [], tenant = null, complete = false;
    function snapshot() { return {invoices:invoices.slice(),tenant:tenant,complete:complete}; }
    function add(result, page) {
      if (complete || !result || !Array.isArray(result.invoices) || !result.pagination || typeof result.pagination.has_more !== 'boolean' || !result.archive || result.archive.source !== 'xero' || !result.tenant || !result.tenant.tenant_id) throw new Error('Invalid Xero page response');
      if (tenant && tenant.tenant_id !== result.tenant.tenant_id) throw new Error('Xero organisation changed during loading');
      var nextSeen = new Set(seen), nextInvoices = [];
      result.invoices.forEach(function (r) {
        if (!r || !r.invoice_id || nextSeen.has(r.invoice_id)) throw new Error('Duplicate or missing invoice ID; refresh and try again');
        nextSeen.add(r.invoice_id);
        if (r.type === 'ACCREC' && ['AUTHORISED','PAID'].includes(r.status)) {
          if (!Number.isFinite(r.amount_due) || !Number.isFinite(r.amount_paid) || !r.currency) throw new Error('An invoice is missing an amount or currency');
          nextInvoices.push(r);
        }
      });
      if (result.pagination.has_more && page >= (Number(result.pagination.page_limit) || 1000)) throw new Error('Invoice page limit reached; totals are incomplete');
      seen = nextSeen; invoices = invoices.concat(nextInvoices); tenant = result.tenant; complete = !result.pagination.has_more;
      return snapshot();
    }
    return {add:add,snapshot:snapshot};
  }
  function createArchiveAccumulator() {
    var seen=new Set(), invoices=[], tenant=null, oldest='', duplicates=0, skipped=0;
    function snapshot() { return {invoices:invoices.slice(),tenant:tenant,oldest:oldest,duplicates:duplicates,skipped:skipped}; }
    function add(result) {
      if (!result || !result.tenant || !result.tenant.tenant_id || !result.archive || result.archive.source !== 'sharepoint' || !result.archive.stored || !Number.isFinite(Date.parse(result.archive.cached_at)) || !Array.isArray(result.invoices) || !result.pagination || typeof result.pagination.has_more !== 'boolean') throw new Error('Invalid archived invoice page');
      if (tenant && tenant.tenant_id !== result.tenant.tenant_id) throw new Error('Archived organisation changed');
      tenant=result.tenant; if (!oldest || Date.parse(result.archive.cached_at)<Date.parse(oldest)) oldest=result.archive.cached_at;
      result.invoices.forEach(function(r) { if (!r || !r.invoice_id) {skipped++;return;} if (seen.has(r.invoice_id)) {duplicates++;return;} seen.add(r.invoice_id); if (r.type === 'ACCREC' && ['AUTHORISED','PAID'].includes(r.status)) { if (!Number.isFinite(r.amount_due) || !Number.isFinite(r.amount_paid) || !r.currency) {skipped++;return;} invoices.push(r); } });
      return snapshot();
    }
    return {add:add,snapshot:snapshot};
  }
  return { formatRetryCountdown:formatRetryCountdown, createArchiveAccumulator:createArchiveAccumulator, saveSnapshot:saveSnapshot, loadSnapshot:loadSnapshot, fetchWithRetry:fetchWithRetry, createPageAccumulator:createPageAccumulator };
}));
