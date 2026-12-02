(function () {
  'use strict';
  var api = window.GMTPortalApi, model = window.GMTReceivables, loading = window.GMTReceivablesLoading;
  var $ = function (id) { return document.getElementById(id); };
  var owner = "", hasSnapshot = false, rows = [], today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  function esc(value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function money(value, currency) { try { return new Intl.NumberFormat('en-GB', {style:'currency',currency:currency}).format(value); } catch (_) { return esc(currency) + ' ' + Number(value).toFixed(2); } }
  function title(key) {
    if (key === 'overdue') return 'Overdue';
    if (key === 'undated') return 'Missing due date';
    var d = new Date(key + '-01T12:00:00Z');
    var name = new Intl.DateTimeFormat('en-GB', { month:'long', year:'numeric', timeZone:'UTC' }).format(d);
    var delta = (Number(key.slice(0,4)) - Number(today.slice(0,4))) * 12 + Number(key.slice(5,7)) - Number(today.slice(5,7));
    return (delta === 0 ? 'Due this month — ' : delta === 1 ? 'Due next month — ' : delta === 2 ? 'Due the following month — ' : 'Due — ') + name;
  }
  function render() {
    if (!hasSnapshot) return;
    var search = $('search').value.trim().toLowerCase(), from = $('from').value, months = Number($('months').value);
    var filtered = rows.filter(function (r) {
      var date = String(r.due_date || '').slice(0,10);
      var overdue = date < today && Number(r.amount_due) > 0;
      var delta = (Number(date.slice(0,4)) - Number(today.slice(0,4))) * 12 + Number(date.slice(5,7)) - Number(today.slice(5,7));
      return (!search || (String(r.contact_name || '') + ' ' + String(r.invoice_number || '') + ' ' + String(r.reference || '')).toLowerCase().includes(search)) && (!overdue || !from || date >= from) && (overdue || !Number.isFinite(delta) || delta < months);
    });
    var groups = model.groupInvoices(filtered, today);
    $('results').innerHTML = groups.length ? groups.map(function (g) {
      var totals = Object.keys(g.totals).map(function (c) { return '<strong>' + esc(c) + ': outstanding ' + money(g.totals[c].due,c) + ' · paid ' + money(g.totals[c].paid,c) + '</strong>'; }).join(' &nbsp; ');
      return '<section><h3>' + esc(title(g.key)) + '</h3><p>' + totals + '</p><div class="table-scroll"><table class="portal-table"><thead><tr><th>Due date</th><th>Customer</th><th>Invoice</th><th>Reference</th><th>Status</th><th>Outstanding</th><th>Paid</th></tr></thead><tbody>' + g.rows.map(function (r) { return '<tr><td>' + esc(String(r.due_date || '').slice(0,10) || 'Missing') + '</td><td>' + esc(r.contact_name) + '</td><td>' + esc(r.invoice_number) + '</td><td>' + esc(r.reference) + '</td><td>' + esc(r.payment_status) + '</td><td>' + money(r.amount_due,r.currency) + '</td><td>' + money(r.amount_paid,r.currency) + '</td></tr>'; }).join('') + '</tbody></table></div></section>';
    }).join('') : '<p>No invoices match the selected view.</p>';
  }
  async function load() {
    $('refresh').disabled = true; $('progress').hidden = false;
    var nextRows = [], cachedRows = rows, cachedStatus = $('cache-status').textContent;
    try {
      var page = 1, result, seen = new Set(), started = new Date(), tenant = null;
      do {
        $('status').textContent = 'Loading live Xero invoices: ' + (page - 1) + ' pages loaded, requesting page ' + page + '…';
        result = await loading.fetchWithRetry(function () { return api.xeroReceivablesPage(page); }, function (attempt) { $('status').textContent = 'Xero is refreshing its authorisation. Retrying page ' + page + ' (attempt ' + attempt + ' of 4)…'; });
        if (!result || !Array.isArray(result.invoices) || !result.pagination || !result.archive || result.archive.source !== 'xero' || !result.tenant || !result.tenant.tenant_id) throw new Error('Invalid Xero page response');
        if (tenant && tenant.tenant_id !== result.tenant.tenant_id) throw new Error('Xero organisation changed during loading');
        tenant = result.tenant;
        result.invoices.forEach(function (r) {
          if (!r.invoice_id || seen.has(r.invoice_id)) throw new Error('Duplicate or missing invoice ID; refresh and try again');
          seen.add(r.invoice_id);
          if (r.type === 'ACCREC' && ['AUTHORISED','PAID'].includes(r.status) && (r.amount_due == null || r.amount_paid == null || !Number.isFinite(r.amount_due) || !Number.isFinite(r.amount_paid) || !r.currency)) throw new Error('An invoice is missing an amount or currency');
          if (r.type === 'ACCREC' && ['AUTHORISED','PAID'].includes(r.status)) nextRows.push(r);
        });
        if (result.pagination.has_more && page >= result.pagination.page_limit) throw new Error('Invoice page limit reached; totals are incomplete');
        page++;
      } while (result.pagination.has_more);
      rows = nextRows; hasSnapshot = true;
      var snapshot = { complete:true, tenant_id:tenant.tenant_id, tenant_name:tenant.tenant_name || 'Xero organisation', saved_at:started.toISOString(), invoices:rows };
      var saved = loading.saveSnapshot(sessionStorage, owner, snapshot);
      $('cache-status').textContent = 'Xero organisation: ' + snapshot.tenant_name + '. Data retrieved from ' + started.toLocaleString('en-GB') + '.' + (saved ? ' Available in this browser tab for this session.' : ' Browser session cache unavailable.');
      $('status').textContent = 'Live Xero invoices loaded (' + (page - 1) + ' pages). Totals reflect the selected filters.';
      render();
    } catch (error) {
      rows = cachedRows;
      $('status').textContent = 'Could not refresh complete receivables: ' + (error.message || 'Please try again.');
      $('cache-status').textContent = cachedStatus ? 'Showing previously loaded data. ' + cachedStatus : 'No complete cached snapshot is available yet.';
      if (cachedStatus) render(); else $('results').innerHTML = '';
    } finally { $('progress').hidden = true; $('refresh').disabled = false; }
  }
  ['months','from','search'].forEach(function (id) { $(id).addEventListener('input', render); });
  $('refresh').addEventListener('click', load);
  (async function () { try { var access = await api.access(); if (!access.isAdmin && !access.isXeroAdmin) throw new Error('Accounts or administrator access is required.'); owner = access.cacheOwner || ''; $('gate').hidden = true; $('content').hidden = false; var snapshot = loading.loadSnapshot(sessionStorage, owner); if (snapshot) { rows = snapshot.invoices; hasSnapshot = true; $('cache-status').textContent = 'Cached snapshot for ' + snapshot.tenant_name + ', retrieved from ' + new Date(snapshot.saved_at).toLocaleString('en-GB') + '. Values may be out of date.'; render(); } await load(); } catch (e) { $('gate').textContent = e.message || 'Unable to check Accounts access.'; } }());
}());
