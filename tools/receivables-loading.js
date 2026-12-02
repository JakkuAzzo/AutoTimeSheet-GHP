(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GMTReceivablesLoading = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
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
  return { saveSnapshot:saveSnapshot, loadSnapshot:loadSnapshot, fetchWithRetry:fetchWithRetry };
}));
