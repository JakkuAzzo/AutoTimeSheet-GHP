(function () {
  'use strict';
  var api = window.GMTPortalApi, model = window.GMTReceivables, loading = window.GMTReceivablesLoading;
  var $ = function (id) { return document.getElementById(id); };
  var owner = '', tenantId = '', rows = [], followups = {}, followupsLoaded = false, hasSnapshot = false, isPartial = false, editing = null;
  var today = new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  function esc(value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function money(value, currency) { try { return new Intl.NumberFormat('en-GB',{style:'currency',currency:currency}).format(value); } catch (_) { return esc(currency) + ' ' + Number(value).toFixed(2); } }
  function monthLabel(month) { return new Intl.DateTimeFormat('en-GB',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(month + '-01T12:00:00Z')); }
  function options(id, values, allLabel) {
    var node = $(id), previous = node.value;
    node.replaceChildren();
    if (allLabel) node.add(new Option(allLabel, ''));
    values.forEach(function (v) { node.add(new Option(v.label || v, v.value || v)); });
    if (previous && isPartial && !Array.from(node.options).some(function (o) { return o.value === previous; })) node.add(new Option(previous, previous));
    if (Array.from(node.options).some(function (o) { return o.value === previous; })) node.value = previous;
  }
  function setupFilters() {
    options('company', Array.from(new Set(rows.map(function (r) { return r.contact_name; }).filter(Boolean))).sort(), 'All companies');
    options('currency', Array.from(new Set(rows.map(function (r) { return r.currency; }).filter(Boolean))).sort(), null);
    if (Array.from($('currency').options).some(function (o) { return o.value === 'GBP'; }) && !$('currency').dataset.selected) $('currency').value = 'GBP';
  }
  function chart(items) {
    var monthly = model.monthlyTotals(items, $('currency').value), old = $('period').value;
    options('period', monthly.map(function (r) { return {value:r.month,label:monthLabel(r.month)}; }), 'All months');
    if (!isPartial && old && !monthly.some(function (r) { return r.month === old; })) $('period').value = '';
    var max = Math.max.apply(null, [1].concat(monthly.map(function (r) { return Math.max(r.due,r.paid); })));
    var every = Math.max(1, Math.ceil(monthly.length / Math.max(2, Math.floor(($('chart').clientWidth || 600) / 90))));
    $('chart').innerHTML = monthly.length ? monthly.map(function (r, index) {
      return '<div class="receivable-month"><button type="button" class="due" data-month="' + esc(r.month) + '" style="height:' + Math.max(4,Math.round(r.due/max*100)) + '%" aria-label="' + esc(monthLabel(r.month) + ' outstanding ' + money(r.due,$('currency').value)) + '" title="Outstanding ' + money(r.due,$('currency').value) + '"></button><button type="button" class="paid" data-month="' + esc(r.month) + '" style="height:' + Math.max(4,Math.round(r.paid/max*100)) + '%" aria-label="' + esc(monthLabel(r.month) + ' paid ' + money(r.paid,$('currency').value)) + '" title="Paid ' + money(r.paid,$('currency').value) + '"></button><span>' + ((index % every === 0 && (index === 0 || index + every / 2 < monthly.length - 1)) || index === monthly.length - 1 ? esc(monthLabel(r.month)) : '') + '</span></div>';
    }).join('') : '<p>No dated invoices match the filters.</p>';
  }
  function table(title, items, amount) {
    var total = items.reduce(function (sum,r) { return sum + Math.round(r[amount]*100); },0)/100;
    return '<section class="receivable-table"><h2>' + esc(title) + ' · ' + money(total,$('currency').value) + '</h2><div class="table-scroll"><table class="portal-table"><thead><tr><th>Due date</th><th>Company</th><th>Invoice</th><th>Reference</th><th>Payment status</th><th>Amount</th><th>Notes / chasing history</th><th>Correspondence / follow-up</th><th>Follow-up status</th><th>Next-action date</th><th>Responsible owner</th><th>Promised-payment date</th><th>Actions</th></tr></thead><tbody>' + (items.length ? items.map(function (r) {
      var f = followups[r.invoice_id] || {};
      return '<tr><td>' + esc(String(r.due_date || '').slice(0,10) || 'Missing') + (r.amount_due > 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(r.due_date || '').slice(0,10)) && String(r.due_date).slice(0,10) < today ? ' · overdue' : '') + '</td><td>' + esc(r.contact_name) + '</td><td>' + esc(r.invoice_number) + '</td><td>' + esc(r.reference) + '</td><td>' + esc(r.payment_status) + '</td><td>' + money(r[amount],r.currency) + '</td><td>' + esc(f.notes) + '</td><td>' + esc(f.correspondence) + '</td><td>' + esc(f.status) + '</td><td>' + esc(f.next_action_date) + '</td><td>' + esc(f.owner) + '</td><td>' + esc(f.promised_payment_date) + '</td><td><button type="button" class="secondary" data-edit="' + esc(r.invoice_id) + '"' + (followupsLoaded ? '' : ' disabled') + '>Edit follow-up</button></td></tr>';
    }).join('') : '<tr><td colspan="13">No matching invoices.</td></tr>') + '</tbody></table></div></section>';
  }
  function render() {
    if (!hasSnapshot) return;
    $('partial-notice').hidden = !isPartial;
    $('chart-title').textContent = isPartial ? 'Amounts by due month (incomplete)' : 'Amounts by due month';
    var from = $('from').value, to = $('to').value;
    if (from && to && from > to) { $('chart').innerHTML = ''; $('results').textContent = 'The start month must be before the end month.'; return; }
    var filtered = model.filterInvoices(rows,{company:$('company').value,query:$('search').value,from:from,to:to}).filter(function (r) {return r.currency === $('currency').value;});
    chart(filtered);
    var period = $('period').value;
    var selected = filtered.filter(function (r) { return !period || String(r.due_date || '').slice(0,7) === period; });
    $('results').innerHTML = table(isPartial ? 'Amount outstanding (incomplete)' : 'Amount outstanding',selected.filter(function (r) {return r.amount_due > 0;}),'amount_due') + table(isPartial ? 'Amount paid (incomplete)' : 'Amount paid',selected.filter(function (r) {return r.amount_paid > 0;}),'amount_paid');
  }
  async function loadFollowups() {
    followupsLoaded = false; followups = {}; $('followup-status').textContent = 'Loading shared follow-up notes…'; render();
    try {
      var result = await api.receivablesFollowups(tenantId);
      if (!result || result.tenant_id !== tenantId || !Array.isArray(result.followups)) throw new Error('Invalid follow-up response');
      result.followups.forEach(function (f) {followups[f.invoice_id] = f;}); followupsLoaded = true; $('followup-status').textContent = 'Shared follow-up notes loaded.';
    } catch (e) { $('followup-status').textContent = 'Follow-up notes unavailable: ' + (e.message || 'retry refresh'); }
    render();
  }
  async function load() {
    $('refresh').disabled = true; $('progress').hidden = false;
    var cachedRows = rows, cachedStatus = $('cache-status').textContent, cachedTenant = tenantId;
    var hadComplete = hasSnapshot && !isPartial, cachedFollowups = followups, cachedFollowupsLoaded = followupsLoaded;
    var tracker = loading.createPageAccumulator(), partial = null;
    try {
      var page = 1, result, started = new Date();
      do {
        $('status').textContent = 'Loading live Xero invoices: ' + (page - 1) + ' pages loaded, requesting page ' + page + '…';
        result = await loading.fetchWithRetry(function () { return api.xeroReceivablesPage(page); }, function (attempt) { $('status').textContent = 'Xero is refreshing its authorisation. Retrying page ' + page + ' (attempt ' + attempt + ' of 4)…'; });
        partial = tracker.add(result, page);
        if (tenantId !== partial.tenant.tenant_id) { tenantId = partial.tenant.tenant_id; followups = {}; followupsLoaded = false; }
        rows = partial.invoices; hasSnapshot = true; isPartial = !partial.complete;
        $('cache-status').textContent = isPartial ? 'Loading in progress: displayed values are incomplete and will change as more invoices arrive.' : '';
        setupFilters(); render();
        if (page === 1 && !followupsLoaded) await loadFollowups();
        page++;
      } while (!partial.complete);
      var snapshot = {complete:true,tenant_id:tenantId,tenant_name:partial.tenant.tenant_name || 'Xero organisation',saved_at:started.toISOString(),invoices:rows};
      var saved = loading.saveSnapshot(sessionStorage,owner,snapshot);
      $('cache-status').textContent = 'Xero organisation: ' + snapshot.tenant_name + '. Data retrieved from ' + started.toLocaleString('en-GB') + '.' + (saved ? ' Available in this browser tab for this session.' : ' Browser session cache unavailable.');
      $('status').textContent = 'Live Xero invoices loaded (' + (page-1) + ' pages).'; setupFilters(); render(); await loadFollowups();
    } catch (error) {
      $('status').textContent = 'Could not refresh complete receivables: ' + (error.message || 'Please try again.');
      if (hadComplete) {
        rows = cachedRows; tenantId = cachedTenant; followups = cachedFollowups; followupsLoaded = cachedFollowupsLoaded; hasSnapshot = true; isPartial = false;
        $('cache-status').textContent = 'Showing previously loaded data. ' + cachedStatus;
      } else if (partial) {
        hasSnapshot = true; isPartial = true; $('cache-status').textContent = 'Loading stopped. Displayed values are incomplete; retry to load the full register.';
      } else {
        hasSnapshot = false; isPartial = false; $('cache-status').textContent = 'No complete cached snapshot is available yet.';
      }
      if (hasSnapshot) { setupFilters(); render(); }
    } finally { $('progress').hidden = true; $('refresh').disabled = false; }
  }
  $('chart').addEventListener('click',function (e) {var button = e.target.closest('[data-month]'); if (button) { $('period').value = button.dataset.month; render(); }});
  $('results').addEventListener('click',function (e) {
    var button = e.target.closest('[data-edit]'); if (!button || !followupsLoaded) return;
    editing = button.dataset.edit; var item = rows.find(function (r) {return r.invoice_id === editing;}); var f = followups[editing] || {};
    $('followup-invoice').textContent = (item.invoice_number || editing) + ' · ' + (item.contact_name || '');
    ['notes','correspondence','status','next_action_date','owner','promised_payment_date'].forEach(function (name) {$('followup-form').elements[name].value = f[name] || '';});
    $('followup-form').dataset.version = String(f.version || 0); $('edit-status').textContent = ''; $('followup-dialog').showModal();
  });
  $('cancel-edit').addEventListener('click',function () {$('followup-dialog').close();});
  $('followup-form').addEventListener('submit',async function (e) {
    e.preventDefault(); var form = e.currentTarget, button = form.querySelector('[type=submit]'), data = {version:Number(form.dataset.version)};
    ['notes','correspondence','status','next_action_date','owner','promised_payment_date'].forEach(function (name) {data[name] = form.elements[name].value;});
    button.disabled = true; $('edit-status').textContent = 'Saving…';
    try { var result = await api.saveReceivablesFollowup(tenantId,editing,data); if (!result || !result.followup || result.followup.invoice_id !== editing) throw new Error('Save could not be confirmed'); followups[editing] = result.followup; $('followup-dialog').close(); render(); }
    catch (error) { $('edit-status').textContent = (error.message || 'Save failed') + ' Your edits remain here.'; }
    finally {button.disabled = false;}
  });
  ['company','search','from','to','currency','period'].forEach(function (id) {$(id).addEventListener('input',function () {if (id === 'currency') $('currency').dataset.selected = '1'; render();});});
  $('refresh').addEventListener('click',load);
  var resizeTimer; window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 120); });
  (async function () {try {var access = await api.access(); if (!access || (!access.isAdmin && !access.isXeroAdmin)) throw new Error('Accounts or administrator access is required.'); owner = access.cacheOwner || ''; $('gate').hidden = true; $('content').hidden = false; var snapshot = loading.loadSnapshot(sessionStorage,owner); if (snapshot) {rows = snapshot.invoices; tenantId = snapshot.tenant_id; hasSnapshot = true; $('cache-status').textContent = 'Cached snapshot for ' + snapshot.tenant_name + ', retrieved from ' + new Date(snapshot.saved_at).toLocaleString('en-GB') + '. Values may be out of date.'; setupFilters(); render(); await loadFollowups();} await load();} catch (e) {$('gate').textContent = e.message || 'Unable to check Accounts access.';}}());
}());
