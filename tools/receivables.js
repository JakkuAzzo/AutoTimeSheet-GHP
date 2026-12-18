(function () {
  'use strict';
  var api = window.GMTPortalApi, model = window.GMTReceivables, loading = window.GMTReceivablesLoading;
  var $ = function (id) { return document.getElementById(id); };
  var owner = '', tenantId = '', rows = [], followups = {}, followupsLoaded = false, hasSnapshot = false, isPartial = false, isArchiveFallback = false, retryBlockedUntil = 0, requestInFlight = false, archiveFallbackSupported = false, editing = null, sharedSnapshot = null;
  var chartData = {}, selectedRange = null, dragSide = null, retryNoticeMode = false;
  var reconciliation = {}, reconciliationGeneration = 0;
  var tableExpanded = {outstanding:true, earlyOverdue:true, notYetDue:true, undated:true, verification:true, paid:true}, paidFollowupsVisible = false;
  var hiddenColumns = {outstanding:new Set(), earlyOverdue:new Set(), notYetDue:new Set(), undated:new Set(), verification:new Set(), paid:new Set(['notes','correspondence','followup','nextAction','owner','promised','actions'])};
  var collapsedColumns = {outstanding:new Set(), earlyOverdue:new Set(), notYetDue:new Set(), undated:new Set(), verification:new Set(), paid:new Set()};
  var filterOpen = {outstanding:false, notYetDue:false};
  var shortColumnLabels = {due:'Due', overdue:'Days', stage:'Stage', countdown:'Days', company:'Company', invoice:'Invoice', payment:'Payment', amount:'Amount', notes:'Notes', correspondence:'Contact', followup:'Status', nextAction:'Action', owner:'Owner', promised:'Promise', actions:'Actions'};
  var columnLabels = {due:'Due date', overdue:'Days overdue', stage:'Debtor action stage', countdown:'Days till overdue', company:'Company', invoice:'Invoice', payment:'Payment status', amount:'Amount', notes:'Notes / chasing history', correspondence:'Correspondence / follow-up', followup:'Follow-up status', nextAction:'Next-action date', owner:'Responsible owner', promised:'Promised-payment date', actions:'Actions'};
  var followupColumns = ['notes','correspondence','followup','nextAction','owner','promised','actions'];
  function columnsFor(key) { return ['due'].concat(key === 'outstanding' ? ['overdue','stage'] : key === 'earlyOverdue' ? ['overdue'] : key === 'notYetDue' ? ['countdown'] : [], ['company','invoice','payment','amount'], followupColumns); }
  function columnPicker(key,title) {
    return '<details class="column-picker"><summary aria-label="Choose columns for ' + esc(title) + '">Columns</summary><div class="column-picker-panel"><p>Show columns</p>' + columnsFor(key).map(function (column) { return '<label><input type="checkbox" data-column-toggle="' + column + '" data-column-table="' + key + '"' + (hiddenColumns[key].has(column) ? '' : ' checked') + '> ' + esc(columnLabels[column]) + '</label>'; }).join('') + '</div></details>';
  }
  function applyColumnVisibility(key) {
    var section=$('table-' + key), grid=section && section.querySelector('table');
    if (!grid) return;
    var columns=columnsFor(key), hidden=hiddenColumns[key], collapsed=collapsedColumns[key];
    Array.from(grid.rows).forEach(function (row) {
      if (row.cells.length === 1 && row.cells[0].hasAttribute('colspan')) { row.cells[0].colSpan=columns.length-hidden.size; return; }
      Array.from(row.cells).forEach(function (cell,index) { var column=columns[index], isCollapsed=collapsed.has(column); cell.classList.toggle('column-hidden',hidden.has(column)); cell.classList.toggle('column-collapsed',isCollapsed); if (cell.tagName === 'TH') { var control=cell.querySelector('[data-column-collapse]'); if (control) { control.setAttribute('aria-expanded',String(!isCollapsed)); control.setAttribute('aria-label',(isCollapsed ? 'Expand ' : 'Collapse ') + columnLabels[column] + ' column'); control.textContent=isCollapsed ? '▾' : '▴'; } } else if (isCollapsed) cell.setAttribute('aria-hidden','true'); else cell.removeAttribute('aria-hidden'); });
    });
    var picker=section.closest('.receivable-table').querySelector('.column-picker');
    if (picker) picker.querySelectorAll('[data-column-toggle]').forEach(function(input) { input.checked=!hidden.has(input.dataset.columnToggle); input.disabled=input.checked && columns.length-hidden.size===1; });
    if (key === 'paid') {
      paidFollowupsVisible=followupColumns.every(function (column) { return !hidden.has(column); });
      var toggle=section.closest('.receivable-table').querySelector('[data-paid-columns]');
      if (toggle) { toggle.setAttribute('aria-expanded',String(paidFollowupsVisible)); toggle.setAttribute('aria-label',(paidFollowupsVisible ? 'Hide' : 'Show') + ' Amount paid follow-up columns'); toggle.textContent=(paidFollowupsVisible ? '− Hide' : '+ Show') + ' follow-up columns'; }
    }
    requestAnimationFrame(sizeTableWindows);
  }
  var stageFilter = new Set(), dueFilter = new Set();
  var tableWindowSizes = {outstanding:5,earlyOverdue:5,notYetDue:5,undated:5,verification:5,paid:5}, tablePositions = {};
  var stageLabels = ['Not yet at stage 1','First Reminder','Second Reminder','Urgent Reminder','Fourth Stage Escalation','Post-Call Confirmation','Final Demand','Debt Recovery Notice'];
  var stageRanges = ['0–29 days','30–36 days','37–44 days','45–51 days','52–60 days','61–67 days','68–74 days','75+ days'];
  var cellRecords = [], cellRecordsLoaded = false, cellEditing = null, cellViewing = null;
  var cellLabels = {notes:'Notes / chasing history',correspondence:'Correspondence / follow-up',status:'Follow-up status',next_action_date:'Next-action date',owner:'Responsible owner',promised_payment_date:'Promised-payment date'};
  function londonToday() { return new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()); }
  var today = londonToday();
  function esc(value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function invoiceDisplay(r, paidTable) {
    var number=esc(r.invoice_number || '—'), raw=String(r.url || ''), status=String(r.status || '').trim().toUpperCase();
    var xeroPaid=status==='PAID' || (String(r.payment_status || '').trim().toLowerCase()==='paid' && Number(r.amount_due)<=0);
    if (!paidTable || !xeroPaid || !raw) return number;
    try { var url=new URL(raw); if (url.protocol==='https:' && (url.hostname==='xero.com' || url.hostname.endsWith('.xero.com'))) return '<a href="' + esc(url.href) + '" target="_blank" rel="noopener noreferrer" aria-label="Open reconciled Xero invoice ' + number + '">' + number + ' ↗</a>'; } catch (_) {}
    return number;
  }
  function money(value, currency) { try { return new Intl.NumberFormat('en-GB',{style:'currency',currency:currency}).format(value); } catch (_) { return esc(currency) + ' ' + Number(value).toFixed(2); } }
  function monthLabel(month) { return new Intl.DateTimeFormat('en-GB',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(month + '-01T12:00:00Z')); }
  function periodLabel(from, to, selected) {
    var period=model.visiblePeriod(from,to,selected);
    if (period.start && period.end && period.start > period.end) return 'No months in selected range';
    if (period.start && period.end) return monthLabel(period.start) + (period.start === period.end ? '' : ' – ' + monthLabel(period.end));
    if (period.start) return 'From ' + monthLabel(period.start);
    if (period.end) return 'Until ' + monthLabel(period.end);
    return 'All time';
  }
  function incompleteBadge(id) {
    if (!isPartial) return '';
    return ' <span class="incomplete-help"><button type="button" class="incomplete-trigger" aria-describedby="' + id + '">Incomplete <span aria-hidden="true">ⓘ</span></button><span class="incomplete-tooltip" role="tooltip" id="' + id + '">This view does not include every invoice. Figures may be incomplete or out of date. The SharePoint archive may contain records saved at different times. Check Xero before relying on these totals; the label will clear when a complete refresh succeeds.</span></span>';
  }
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
    if (selectedRange && selectedRange.start !== selectedRange.end) { var custom = new Option('Custom range', '__range__'); custom.disabled = true; $('period').add(custom); $('period').value = '__range__'; }
    else if (!isPartial && old && old !== '__range__' && !monthly.some(function (r) { return r.month === old; })) $('period').value = '';
    var max = model.axisScale(monthly.flatMap(function (r) { return [r.due,r.paid]; }));
    var width = Math.max(0, ($('chart').clientWidth || 600) - 92);
    var every = Math.max(1, Math.ceil(monthly.length / Math.max(2, Math.floor(width / 90))));
    chartData = Object.fromEntries(monthly.map(function (r) { return [r.month,r]; }));
    var chosen = selectedRange;
    $('selection-status').textContent = chosen ? 'Showing ' + monthLabel(chosen.start) + (chosen.start === chosen.end ? '' : ' – ' + monthLabel(chosen.end)) : 'Showing all time';
    $('clear-period').hidden = !chosen;
    if (!monthly.length) { $('cutoff-description').textContent = 'No months are available to show today’s cutoff.'; $('chart').innerHTML = '<p>No dated invoices match the filters.</p>'; return; }
    var selectedMonths = chosen ? monthly.filter(function (r) { return r.month >= chosen.start && r.month <= chosen.end; }) : [];
    var firstSelected = selectedMonths.length && selectedMonths[0].month, lastSelected = selectedMonths.length && selectedMonths[selectedMonths.length - 1].month;
    var ticks = [1, .75, .5, .25, 0].map(function (n) { return '<span>' + money(max*n,$('currency').value) + '</span>'; }).join('');
    var bars = monthly.map(function (r, index) {
      var selected = !!(chosen && r.month >= chosen.start && r.month <= chosen.end), name = monthLabel(r.month);
      var label = name + ': outstanding ' + money(r.due,$('currency').value) + ', paid ' + money(r.paid,$('currency').value);
      var buttons = ['due','paid'].map(function (kind) {
        return '<button type="button" class="' + kind + '" data-month="' + esc(r.month) + '" aria-pressed="' + selected + '" aria-label="' + esc(label) + '" aria-describedby="chart-tooltip"><span class="bar-fill" style="height:' + model.barPercent(r[kind],max) + '%"></span></button>';
      }).join('');
      return '<div class="receivable-month' + (selected ? ' selected' : '') + '">' + buttons + (chosen && r.month === firstSelected ? '<button type="button" class="range-handle range-start" data-range-handle="start" data-handle-month="' + esc(r.month) + '" aria-label="Adjust start month, ' + esc(name) + '" title="Drag to adjust start month"></button>' : '') + (chosen && r.month === lastSelected ? '<button type="button" class="range-handle range-end" data-range-handle="end" data-handle-month="' + esc(r.month) + '" aria-label="Adjust end month, ' + esc(name) + '" title="Drag to adjust end month"></button>' : '') + '<span class="month-label">' + ((index % every === 0 && (index === 0 || index + every / 2 < monthly.length - 1)) || index === monthly.length - 1 ? esc(name) : '') + '</span></div>';
    }).join('');
    var months = monthly.map(function (r) { return r.month; });
    var position = model.dueCutoffPosition(months, today), cutoffDate = new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(today + 'T12:00:00Z'));
    var cutoffText = 'Yellow line — today: ' + cutoffDate + '. Invoices due before today are overdue. The current month can include invoices due on either side of today.';
    if (today.slice(0,7) < months[0]) cutoffText += ' Today is before the displayed months.';
    else if (today.slice(0,7) > months[months.length-1]) cutoffText += ' Today is after the displayed months.';
    else if (!months.includes(today.slice(0,7))) cutoffText += ' There are no matching invoices due this month.';
    $('cutoff-description').textContent = cutoffText;
    $('chart').innerHTML = '<div class="chart-axis" aria-label="Amount axis">' + ticks + '</div><div class="receivable-plot">' + bars + '<span class="due-cutoff-line" style="left:' + (position*100) + '%" aria-hidden="true"></span></div>';
  }

  function cell(invoice, field, existing) {
    var entries = cellRecords.filter(function (r) { return r.invoice_id === invoice && r.field === field; });
    var contents = existing ? '<span class="cell-bubble">' + esc(existing) + '<small>Existing follow-up</small></span>' : '';
    contents += entries.map(function (r) { return '<button type="button" class="cell-bubble" data-cell-entry="' + esc(r.id) + '">' + esc(r.title || r.message || 'Image') + '<small>' + esc(new Date(r.updated_at || r.created_at).toLocaleString('en-GB')) + ' · ' + esc(r.updated_by || r.created_by) + '</small></button>'; }).join('');
    return '<td class="receivable-cell" data-cell-invoice="' + esc(invoice) + '" data-cell-field="' + esc(field) + '"><div class="cell-entries">' + contents + '<button type="button" class="cell-add" data-cell-invoice="' + esc(invoice) + '" data-cell-field="' + esc(field) + '" aria-label="Add ' + esc(cellLabels[field]) + ' for invoice ' + esc(invoice) + '"' + (cellRecordsLoaded ? '' : ' disabled') + '>+ Add entry</button></div></td>';
  }
  function statusCell(invoice, value, key) {
    var choice = model.followupChoice(value), name = 'followup-' + key + '-' + invoice;
    var xeroRecord=rows.find(function (r) { return r.invoice_id===invoice; });
    var xeroPaid=!!xeroRecord && (String(xeroRecord.payment_status || '').trim().toLowerCase()==='paid' || String(xeroRecord.status || '').trim().toUpperCase()==='PAID');
    var mismatch=choice==='Paid' && !xeroPaid;
    var controls = ['Paid','Unpaid','N/A'].map(function (v) { return '<label><input type="radio" name="' + esc(name) + '" data-followup-status="' + esc(invoice) + '" value="' + v + '"' + (choice === v ? ' checked' : '') + (followupsLoaded ? '' : ' disabled') + '> ' + v + '</label>'; }).join('');
    var previous = value && !choice ? '<small>Previous status: ' + esc(value) + '</small>' : '';
    if (key === 'verification') {
      var check = reconciliation[invoice], states = {outstanding:'Xero shows an outstanding balance',unreconciled:'Payment not reconciled in Xero',unknown:'Reconciliation could not be confirmed',checking:'Checking Xero…'};
      previous += '<small class="status-reconciliation-warning">' + esc(check ? (check.message || states[check.state] || 'Reconciliation not checked') : 'Reconciliation not checked') + (check && check.checked_at ? ' · checked ' + esc(new Date(check.checked_at).toLocaleString('en-GB')) : '') + '</small><button type="button" class="secondary" data-check-reconciliation="' + esc(invoice) + '"' + (check && check.state === 'checking' ? ' disabled' : '') + '>Check Xero</button>';
    } else if (mismatch) previous += '<small class="status-reconciliation-warning">Awaiting Xero confirmation.</small>';
    var history = cellRecords.filter(function (r) { return r.invoice_id === invoice && r.field === 'status'; }).map(function (r) { return '<button type="button" class="cell-bubble" data-cell-entry="' + esc(r.id) + '">' + esc(r.title || r.message || 'Image') + '<small>' + esc(new Date(r.created_at).toLocaleString('en-GB')) + ' · ' + esc(r.created_by) + '</small></button>'; }).join('');
    return '<td><fieldset class="followup-status-options" aria-label="Follow-up status for invoice ' + esc(invoice) + '">' + controls + '</fieldset>' + previous + history + '</td>';
  }
  function stageFilters() {
    var choices = stageLabels.map(function (label,index) { if (index === 0) return ''; return '<label><input type="checkbox" data-stage-filter="' + index + '"' + (stageFilter.has(index) ? ' checked' : '') + '> <span class="stage-filter-label"><span class="stage-key stage-' + index + '" aria-hidden="true"></span>' + (index ? 'Stage ' + index + ': ' : '') + esc(label) + ' <small>(' + stageRanges[index] + ')</small></span></label>'; }).join('');
    return '<details class="table-filter" data-filter-menu="outstanding"' + (filterOpen.outstanding ? ' open' : '') + '><summary>Stage filter' + (stageFilter.size ? ' (' + stageFilter.size + ')' : '') + '</summary><div class="table-filter-panel stage-filters"><fieldset><legend>Collections stages</legend><p class="stage-filter-note">Based on days overdue, not actions taken.</p>' + choices + '</fieldset><button type="button" class="secondary" data-clear-stages' + (stageFilter.size ? '' : ' disabled') + '>Clear filter</button></div></details>';
  }
  function dueFilters() {
    var options=[['overdue','Overdue'],['today','Due today'],['week','Due in 1–7 days'],['fortnight','Due in 8–14 days'],['month','Due in 15–30 days'],['later','Due in 31+ days']];
    var choices=options.map(function (choice) { return '<label><input type="checkbox" data-due-filter="' + choice[0] + '"' + (dueFilter.has(choice[0]) ? ' checked' : '') + '> <span class="stage-filter-label">' + choice[1] + '</span></label>'; }).join('');
    return '<details class="table-filter" data-filter-menu="notYetDue"' + (filterOpen.notYetDue ? ' open' : '') + '><summary>Due date filter' + (dueFilter.size ? ' (' + dueFilter.size + ')' : '') + '</summary><div class="table-filter-panel stage-filters"><fieldset><legend>Days until due</legend>' + choices + '</fieldset><button type="button" class="secondary" data-clear-due' + (dueFilter.size ? '' : ' disabled') + '>Clear filter</button></div></details>';
  }
  function table(title, items, amount, key) {
    var total = items.reduce(function (sum,r) { return sum + Math.round(r[amount]*100); },0)/100;
    var isOutstanding = key === 'outstanding', isEarly = key === 'earlyOverdue', isUpcoming = key === 'notYetDue';
    return '<section class="receivable-table"><div class="receivable-table-header"><h2>' + esc(title) + incompleteBadge('incomplete-' + key) + ' · ' + money(total,$('currency').value) + '</h2>' + (key === 'paid' ? '<button type="button" class="secondary paid-columns-toggle" data-paid-columns aria-expanded="' + paidFollowupsVisible + '" aria-controls="table-paid" aria-label="' + (paidFollowupsVisible ? 'Hide' : 'Show') + ' Amount paid follow-up columns">' + (paidFollowupsVisible ? '− Hide' : '+ Show') + ' follow-up columns</button>' : '') + (isOutstanding ? stageFilters() : isUpcoming ? dueFilters() : '') + columnPicker(key,title) + '<button type="button" class="secondary" data-table-toggle="' + key + '" aria-expanded="' + tableExpanded[key] + '" aria-controls="table-' + key + '">' + (tableExpanded[key] ? 'Minimise' : 'Maximise') + '<span class="visually-hidden"> ' + esc(title) + '</span></button></div>' + (isEarly ? '<p class="receivable-stage-explanation">Overdue by fewer than 30 days; collection Stage 1 has not started.</p>' : '') + '<p class="receivable-scroll-hint">Scroll within the table to see more rows and columns.</p><div id="table-' + key + '" class="receivable-table-content"' + (tableExpanded[key] ? '' : ' hidden') + '><div class="receivable-table-area"><div class="table-scroll" data-table-window="' + key + '" tabindex="0" aria-label="Scroll ' + esc(title) + ' table vertically and horizontally"><table class="portal-table receivable-grid" data-table-kind="' + key + '"' + (key === 'paid' ? ' data-followups-visible="' + paidFollowupsVisible + '"' : '') + '><thead><tr>' + columnsFor(key).map(function(column) { return '<th scope="col"><span class="column-heading">' + esc(columnLabels[column]) + '</span><span class="column-short-heading" aria-hidden="true">' + esc(shortColumnLabels[column]) + '</span><button type="button" class="column-collapse-toggle" data-column-collapse="' + column + '" data-column-table="' + key + '" aria-expanded="true" aria-label="Collapse ' + esc(columnLabels[column]) + ' column">▴</button></th>'; }).join('') + '</tr></thead><tbody>' + (items.length ? items.map(function (r) {
      var f = followups[r.invoice_id] || {};
      var stage = (isOutstanding || isEarly) ? model.collectionsStage(r.due_date,today) : null;
      var countdown = isUpcoming ? model.dateCountdown(r.due_date,today) : null;
      var overdueLabel = model.collectionCounter(stage);
      var stageCell = stage ? '<td>' + overdueLabel + '</td>' + (isOutstanding ? '<td><span class="stage-badge stage-' + stage.stage + '">' + (stage.stage ? 'Stage ' + stage.stage + ' · ' : '') + esc(stageLabels[stage.stage]) + '</span></td>' : '') : '';
      var countdownCell = countdown ? '<td>' + (countdown.dueIn > 0 ? 'Due in ' + countdown.dueIn + (countdown.dueIn === 1 ? ' day' : ' days') : countdown.dueIn === 0 ? 'Due today' : Math.abs(countdown.dueIn) + (countdown.dueIn === -1 ? ' day overdue' : ' days overdue')) + '<small class="stage-countdown">' + (countdown.stageIn === 0 ? 'Stage 1 or later' : countdown.stageIn + (countdown.stageIn === 1 ? ' day' : ' days') + ' to stage 1') + '</small></td>' : '';
      return '<tr' + (stage ? ' class="collections-stage-' + stage.stage + '"' : '') + '><td>' + esc(String(r.due_date || '').slice(0,10) || 'Missing') + (r.payment_term_days ? '<small class="stage-countdown">60-day term from invoice date' + (r.xero_due_date ? ' · Xero due ' + esc(String(r.xero_due_date).slice(0,10)) : '') + '</small>' : '') + (r.amount_due > 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(r.due_date || '').slice(0,10)) && String(r.due_date).slice(0,10) < today ? ' · overdue' : '') + '</td>' + stageCell + countdownCell + '<td>' + esc(r.contact_name) + '</td><td>' + invoiceDisplay(r,key==='paid') + '</td><td>' + esc(r.payment_status) + '</td><td>' + money(r[amount],r.currency) + '</td>' + cell(r.invoice_id,'notes',f.notes) + cell(r.invoice_id,'correspondence',f.correspondence) + statusCell(r.invoice_id,f.status,key) + cell(r.invoice_id,'next_action_date',f.next_action_date) + cell(r.invoice_id,'owner',f.owner) + cell(r.invoice_id,'promised_payment_date',f.promised_payment_date) + '<td><button type="button" class="secondary" data-edit="' + esc(r.invoice_id) + '"' + (followupsLoaded ? '' : ' disabled') + '>Edit follow-up</button></td></tr>';
    }).join('') : '<tr><td colspan="' + (isOutstanding ? '14' : isUpcoming ? '13' : key === 'paid' && !paidFollowupsVisible ? '5' : '12') + '">No matching invoices.</td></tr>') + '</tbody></table></div><div class="table-window-footer"><label>Rows visible <select data-window-size="' + key + '" aria-label="Rows visible in ' + esc(title) + '">' + [5,10,20,50].map(function(n) {return '<option value="' + n + '"' + (tableWindowSizes[key] === n ? ' selected' : '') + '>' + n + '</option>';}).join('') + '</select></label><span>' + items.length + (items.length === 1 ? ' invoice' : ' invoices') + '</span></div></div></div></section>';
  }
  function render() {
    if (!hasSnapshot) return;
    today = londonToday();
    Object.keys(reconciliation).forEach(function (id) { var check=reconciliation[id]; if (check.checked_at && Date.now()-Date.parse(check.checked_at)>300000) delete reconciliation[id]; });
    $('partial-notice').hidden = !isPartial;
    $('partial-notice').textContent = isArchiveFallback ? 'Archived invoices are incomplete and may be out of date. Do not rely on these totals until Xero refreshes.' : 'Chart and table totals are incomplete and may change when more invoices are loaded.';
    $('chart-title').innerHTML = 'Amounts by due month · ' + esc(periodLabel($('from').value,$('to').value,null)) + incompleteBadge('incomplete-chart');
    var from = $('from').value, to = $('to').value;
    if (from && to && from > to) { $('chart').innerHTML = ''; $('results').textContent = 'The start month must be before the end month.'; return; }
    var filtered = model.filterInvoices(rows.map(model.applyPaymentTerms),{company:$('company').value,query:$('search').value,from:from,to:to}).filter(function (r) {return r.currency === $('currency').value;});
    chart(filtered);
    var selected = filtered.filter(function (r) { var month = String(r.due_date || '').slice(0,7); return !selectedRange || (month >= selectedRange.start && month <= selectedRange.end); });
    var awaiting = selected.filter(function (r) { return model.needsVerification(r,followups,reconciliation,followupsLoaded); });
    var awaitingIds = new Set(awaiting.map(function (r) { return r.invoice_id; }));
    var dueGroups = model.splitOutstanding(selected.filter(function (r) { return !awaitingIds.has(r.invoice_id); }),today), period = ' · ' + periodLabel(from,to,selectedRange);
    var outstanding = dueGroups.outstanding.filter(function (r) { var stage=model.collectionsStage(r.due_date,today); return !stageFilter.size || (stage && stageFilter.has(stage.stage)); });
    var upcoming = model.dueView(dueGroups,dueFilter,today);
    $('results').querySelectorAll('[data-table-window]').forEach(function (box) { tablePositions[box.dataset.tableWindow] = {top:box.scrollTop,left:box.scrollLeft}; });
    $('results').innerHTML = table('Amount outstanding' + period + (stageFilter.size ? ' · filtered' : ''),outstanding,'amount_due','outstanding') + table('Overdue · before Stage 1' + period,dueGroups.earlyOverdue,'amount_due','earlyOverdue') + (dueFilter.has('overdue') ? '<p>Overdue invoices also appear in the overdue tables above; do not add these totals together.</p>' : '') + table((dueFilter.size ? 'Due' : 'Not yet due') + period + (dueFilter.size ? ' · filtered' : ''),upcoming,'amount_due','notYetDue') + (dueGroups.undated.length ? table('Due date missing or invalid' + period,dueGroups.undated,'amount_due','undated') : '') + '<p>Invoices marked Paid by Accounts stay here until their linked payments are confirmed reconciled in Xero. Use Check Xero to verify each invoice.</p>' + table('Yet to be verified in Xero' + period,awaiting,'amount_due','verification') + table('Amount paid' + period,selected.filter(function (r) {return r.amount_paid > 0 && !awaitingIds.has(r.invoice_id);}),'amount_paid','paid');
    ['outstanding','earlyOverdue','notYetDue','undated','verification','paid'].forEach(applyColumnVisibility);
  }
  function sizeTableWindows() {
    $('results').querySelectorAll('[data-table-window]').forEach(function (box) {
      var table=box.querySelector('table'), rows=table && table.tBodies[0] ? Array.from(table.tBodies[0].rows) : [];
      if (!table || !table.tHead || !box.getClientRects().length) return;
      var count=tableWindowSizes[box.dataset.tableWindow] || 5;
      var height=table.tHead.getBoundingClientRect().height + rows.slice(0,count).reduce(function (n,row) {return n+row.getBoundingClientRect().height;},0) + Math.max(2, box.offsetHeight-box.clientHeight);
      box.style.maxHeight=Math.ceil(height)+'px';
      var position=tablePositions[box.dataset.tableWindow]; if (position) { box.scrollTop=position.top; box.scrollLeft=position.left; }
    });
  }
  async function loadFollowups() {
    followupsLoaded = false; followups = {}; cellRecordsLoaded = false; cellRecords = []; $('followup-status').textContent = 'Loading shared follow-up notes…'; render();
    try {
      var result = await api.receivablesFollowups(tenantId);
      if (!result || result.tenant_id !== tenantId || !Array.isArray(result.followups)) throw new Error('Invalid follow-up response');
      result.followups.forEach(function (f) {followups[f.invoice_id] = f;}); followupsLoaded = true; var records = await api.receivablesCellRecords(tenantId); if (!records || records.tenant_id !== tenantId || !Array.isArray(records.records)) throw new Error('Invalid entry history'); cellRecords = records.records; cellRecordsLoaded = records.version === 2; $('followup-status').textContent = cellRecordsLoaded ? 'Shared follow-up notes loaded.' : 'Entry features are updating. Reload shortly before adding or removing entries.';
    } catch (e) { $('followup-status').textContent = 'Follow-up notes unavailable: ' + (e.message || 'retry refresh'); }
    render();
  }
  function displayShared(snapshot) {
    if (!snapshot || snapshot.complete !== true || !snapshot.tenant_id || !Array.isArray(snapshot.invoices) || !Number.isFinite(Date.parse(snapshot.refreshed_at)) || !Number.isFinite(Date.parse(snapshot.older_paid_as_of))) throw new Error('Shared snapshot is invalid');
    rows = snapshot.invoices; tenantId = snapshot.tenant_id; reconciliation = {}; reconciliationGeneration++; sharedSnapshot = snapshot; hasSnapshot = true; isPartial = false; isArchiveFallback = false;
    var savedAt = new Date(snapshot.refreshed_at).toLocaleString('en-GB');
    var historicalAt = new Date(snapshot.older_paid_as_of).toLocaleString('en-GB');
    $('cache-status').textContent = 'SharePoint snapshot for ' + (snapshot.tenant_name || 'Xero organisation') + ' · recent and older outstanding invoices checked ' + savedAt + ' · older paid history cached as at ' + historicalAt + '. Values can change in Xero.';
    setupFilters(); render();
  }
  async function refreshShared() {
    requestInFlight = true; $('refresh').disabled = true; $('progress').hidden = false;
    $('status').textContent = 'Refreshing the last five years and older outstanding invoices from Xero…';
    try {
      var result = await loading.fetchWithRetry(function () { return api.updateReceivablesSharedCache({mode:'refresh',tenant_id:tenantId}); }, function (attempt) { $('status').textContent = 'Xero is refreshing its authorisation. Retrying (' + attempt + ' of 4)…'; });
      if (!result || !result.snapshot) throw new Error('Shared snapshot refresh returned an invalid response');
      displayShared(result.snapshot); $('status').textContent = 'Xero refresh complete; the shared SharePoint snapshot has been updated.';
      await loadFollowups();
      var pending = rows.filter(function (r) {return model.followupChoice((followups[r.invoice_id] || {}).status)==='Paid';});
      for (var i=0; i<Math.min(pending.length,20); i++) {
        $('status').textContent='Checking Xero payment reconciliation ' + (i+1) + ' of ' + Math.min(pending.length,20) + '…';
        if (!await checkReconciliation(pending[i].invoice_id)) break;
      }
      $('status').textContent = pending.length > 20 ? 'Xero refresh complete. Check the remaining invoices individually.' : 'Xero refresh complete; review any invoices that could not be verified.';
    } catch (error) { rememberRetry(error); $('status').textContent = 'Could not refresh Xero: ' + errorMessage(error, 'Please try again.') + ' The previous shared snapshot is still shown.'; }
    finally { requestInFlight = false; $('progress').hidden = true; updateRefreshAvailability(); }
  }
  function errorMessage(error, fallback) { return error && error.status === 429 ? 'Xero has temporarily rate-limited invoice requests.' : (error.message || fallback); }
  function rememberRetry(error) {
    if (error.status !== 429 || !Number.isInteger(error.retryAfterSeconds) || error.retryAfterSeconds <= 0) return;
    var stored=0; try { stored=Number(localStorage.getItem('gmt-xero-receivables-retry-until')) || 0; } catch (_) {}
    if (stored-Date.now()>86400000) stored=0;
    retryBlockedUntil=Math.max(retryBlockedUntil,stored,Date.now()+Math.min(error.retryAfterSeconds,86400)*1000);
    try { localStorage.setItem('gmt-xero-receivables-retry-until',String(retryBlockedUntil)); } catch (_) {}
  }
  function updateRefreshAvailability() {
    var seconds=Math.ceil((retryBlockedUntil-Date.now())/1000);
    if (seconds <= 0) {
      if (retryBlockedUntil) { $('retry-countdown').hidden=false; $('retry-countdown').textContent='Retry available now (0 hrs 0 mins 0 secs).'; }
      retryBlockedUntil=0; retryNoticeMode=false; $('retry-notice').hidden=false; $('refresh').removeAttribute('aria-expanded'); $('refresh').removeAttribute('aria-controls'); $('refresh').removeAttribute('aria-label'); $('refresh').disabled=requestInFlight; $('refresh').textContent='Refresh from Xero'; return;
    }
    if (!retryNoticeMode) { retryNoticeMode=true; $('retry-notice').hidden=true; }
    var remaining=loading.formatRetryCountdown(seconds);
    $('retry-countdown').hidden=false; $('retry-countdown').textContent='Xero retry available in ' + remaining + '.';
    $('refresh').disabled=false; $('refresh').textContent='Retry in ' + remaining;
    $('refresh').setAttribute('aria-controls','retry-notice'); $('refresh').setAttribute('aria-expanded',String(!$('retry-notice').hidden)); $('refresh').setAttribute('aria-label','Retry in ' + remaining + '; ' + ($('retry-notice').hidden ? 'show' : 'hide') + ' Xero notice');
  }
  async function loadArchivedFallback(reason) {
    if (!archiveFallbackSupported) { $('status').textContent=reason; return false; }
    var archive=loading.createArchiveAccumulator(), first=true, last=null;
    for (var page=1;page<=10;page++) {
      $('status').textContent=reason + ' Loading archived page ' + page + ' of up to 10…';
      var result=await api.xeroReceivablesArchivePage(page,tenantId);
      if (!result || !result.archive || result.archive.missing) break;
      last=archive.add(result); rows=last.invoices; tenantId=last.tenant.tenant_id; hasSnapshot=true; isPartial=true; isArchiveFallback=true;
      $('cache-status').textContent='Partial SharePoint invoice archive · ' + page + ' page' + (page===1 ? '' : 's') + ' loaded · oldest page ' + new Date(last.oldest).toLocaleString('en-GB') + '. Pages may be inconsistent or out of date; totals are incomplete.';
      setupFilters(); render();
      if (first) {first=false; await loadFollowups();}
      if (!result.pagination.has_more) break;
    }
    if (last) $('status').textContent=reason + ' Showing up to 1,000 archived invoices; refresh when Xero permits.';
    else $('status').textContent=reason;
    return !!last;
  }
  async function load() {
    if (retryBlockedUntil > Date.now()) { if (!hasSnapshot) { requestInFlight=true; $('progress').hidden=false; try { if (!await loadArchivedFallback('Xero is rate-limited.')) $('cache-status').textContent='No complete cached snapshot is available yet.'; } catch (_) { $('cache-status').textContent='No complete cached snapshot or readable archive is available.'; } finally {requestInFlight=false; $('progress').hidden=true; updateRefreshAvailability();} } return; }
    $('retry-countdown').hidden=true;
    if (sharedSnapshot) { await refreshShared(); return; }
    requestInFlight = true; $('refresh').disabled = true; $('progress').hidden = false;
    var cachedRows = rows, cachedStatus = $('cache-status').textContent, cachedTenant = tenantId;
    var hadComplete = hasSnapshot && !isPartial, hadArchive = hasSnapshot && isArchiveFallback, cachedFollowups = followups, cachedFollowupsLoaded = followupsLoaded;
    var tracker = loading.createPageAccumulator(), partial = null, proofs = [];
    var run = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function' ? globalThis.crypto.randomUUID() : '';
    try {
      var page = 1, result, started = new Date();
      do {
        $('status').textContent = 'Loading live Xero invoices: ' + (page - 1) + ' pages loaded, requesting page ' + page + '…';
        result = await loading.fetchWithRetry(function () { return api.xeroReceivablesPage(page, '', run); }, function (attempt) { $('status').textContent = 'Xero is refreshing its authorisation. Retrying page ' + page + ' (attempt ' + attempt + ' of 4)…'; });
        partial = tracker.add(result, page);
        if (run && result.cache_proof) proofs.push(result.cache_proof); else run = '';
        if (tenantId !== partial.tenant.tenant_id) { tenantId = partial.tenant.tenant_id; followups = {}; followupsLoaded = false; cellRecords = []; cellRecordsLoaded = false; }
        rows = partial.invoices; hasSnapshot = true; isPartial = !partial.complete; isArchiveFallback = false;
        $('cache-status').textContent = isPartial ? 'Loading in progress: displayed values are incomplete and will change as more invoices arrive.' : '';
        setupFilters(); render();
        if (page === 1 && !followupsLoaded) await loadFollowups();
        page++;
      } while (!partial.complete);
      var snapshot = {complete:true,tenant_id:tenantId,tenant_name:partial.tenant.tenant_name || 'Xero organisation',saved_at:started.toISOString(),invoices:rows};
      loading.saveSnapshot(sessionStorage,owner,snapshot);
      $('cache-status').textContent = 'Xero organisation: ' + snapshot.tenant_name + '. Data retrieved from ' + started.toLocaleString('en-GB') + '.';
      $('status').textContent = 'Live Xero invoices loaded (' + (page-1) + ' pages).'; setupFilters(); render();
      if (run && proofs.length === page-1) {
        try {
          $('status').textContent = 'Saving the complete shared snapshot to SharePoint…';
          var saved = await api.updateReceivablesSharedCache({mode:'baseline',tenant_id:tenantId,pages:proofs});
          if (!saved || !saved.snapshot) throw new Error('Shared snapshot save was not confirmed');
          displayShared(saved.snapshot); $('status').textContent = 'Live invoices loaded and saved to the shared SharePoint snapshot.';
        } catch (cacheError) {
          rememberRetry(cacheError);
          $('status').textContent = 'Live invoices loaded, but the shared snapshot could not be saved: ' + errorMessage(cacheError, 'Please retry.');
          try { var newer = await api.receivablesSharedCache(tenantId); if (newer && newer.snapshot) { displayShared(newer.snapshot); $('status').textContent = 'Another complete shared snapshot is available.'; } } catch (_) {}
        }
      } else $('status').textContent = 'Live invoices loaded, but a shared snapshot could not be created in this browser.';
      await loadFollowups();
    } catch (error) {
      var failureMessage = 'Could not refresh complete receivables: ' + errorMessage(error, 'Please try again.');
      $('status').textContent = failureMessage;
      rememberRetry(error);
      if (hadComplete) {
        rows = cachedRows; tenantId = cachedTenant; followups = cachedFollowups; followupsLoaded = cachedFollowupsLoaded; hasSnapshot = true; isPartial = false;
        $('cache-status').textContent = 'Showing previously loaded data. ' + cachedStatus;
      } else if (hadArchive && !partial) {
        rows=cachedRows; tenantId=cachedTenant; followups=cachedFollowups; followupsLoaded=cachedFollowupsLoaded; hasSnapshot=true; isPartial=true; isArchiveFallback=true; $('cache-status').textContent=cachedStatus;
      } else if (partial) {
        hasSnapshot = true; isPartial = true; $('cache-status').textContent = 'Loading stopped. Displayed values are incomplete; retry to load the full register.';
      } else {
        hasSnapshot = false; isPartial = false; $('cache-status').textContent = 'No complete cached snapshot is available yet.';
        try { await loadArchivedFallback(failureMessage); } catch (archiveError) { if (hasSnapshot) $('status').textContent=failureMessage + ' Archived loading stopped; displayed values are incomplete.'; else $('cache-status').textContent='No complete cached snapshot or readable archive is available.'; }
      }
      if (hasSnapshot) { setupFilters(); render(); }
    } finally { requestInFlight=false; $('progress').hidden = true; updateRefreshAvailability(); }
  }
  window.addEventListener('storage',function(event) { if (event.key === 'gmt-xero-receivables-retry-until') { var until=Number(event.newValue); if (Number.isFinite(until) && until>Date.now() && until-Date.now()<=86400000) { retryBlockedUntil=Math.max(retryBlockedUntil,until); updateRefreshAvailability(); } } });
  setInterval(function () { if (retryBlockedUntil) updateRefreshAvailability(); },1000);
  $('chart').addEventListener('click',function (e) {var button = e.target.closest('[data-month]'); if (button) { var month = button.dataset.month; selectedRange = selectedRange && selectedRange.start === month && selectedRange.end === month ? null : {start:month,end:month}; $('period').value = selectedRange ? month : ''; $('chart-tooltip').hidden = true; render(); }});
  $('clear-period').addEventListener('click', function () { selectedRange = null; $('period').value = ''; $('chart-tooltip').hidden = true; render(); });
  function resizeRange(side, month, focus) { if (!selectedRange || !month) return; selectedRange = model.resizePeriod(selectedRange, side, month); $('period').value = selectedRange.start === selectedRange.end ? selectedRange.start : ''; render(); if (focus) { var handle = $('chart').querySelector('[data-range-handle="' + side + '"]'); if (handle) handle.focus(); } }
  $('chart').addEventListener('pointerdown', function (event) { var handle = event.target.closest('[data-range-handle]'); if (!handle || event.button !== 0) return; event.preventDefault(); dragSide = handle.dataset.rangeHandle; $('chart').setPointerCapture(event.pointerId); $('chart-tooltip').hidden = true; });
  document.addEventListener('pointermove', function (event) { if (!dragSide) return; var plot = $('chart').querySelector('.receivable-plot'), months = Object.keys(chartData); if (!plot || !months.length) return; var box = plot.getBoundingClientRect(); var index = Math.max(0, Math.min(months.length - 1, Math.floor((event.clientX - box.left) / box.width * months.length))); resizeRange(dragSide, months[index], false); });
  document.addEventListener('pointerup', function () { dragSide = null; });
  document.addEventListener('pointercancel', function () { dragSide = null; });
  window.addEventListener('blur', function () { dragSide = null; });
  $('chart').addEventListener('keydown', function (event) { var handle = event.target.closest('[data-range-handle]'); if (!handle || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return; event.preventDefault(); var months = Object.keys(chartData), side = handle.dataset.rangeHandle, index = months.indexOf(handle.dataset.handleMonth); var next = event.key === 'Home' ? 0 : event.key === 'End' ? months.length - 1 : Math.max(0, Math.min(months.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1))); resizeRange(side, months[next], true); });
  function showTooltip(event) {
    var button = event.target.closest('[data-month]');
    if (!button || !chartData[button.dataset.month]) return;
    var item = chartData[button.dataset.month], tip = $('chart-tooltip'), shell = document.querySelector('.chart-shell');
    tip.textContent = monthLabel(item.month) + ' · Outstanding ' + money(item.due,$('currency').value) + ' · Paid ' + money(item.paid,$('currency').value);
    tip.hidden = false;
    var box = button.getBoundingClientRect(), parent = shell.getBoundingClientRect();
    tip.style.left = Math.max(0, Math.min(parent.width - tip.offsetWidth, box.left - parent.left + box.width / 2 - tip.offsetWidth / 2)) + 'px';
    tip.style.top = Math.max(0, box.top - parent.top - tip.offsetHeight - 6) + 'px';
  }
  $('chart').addEventListener('pointerover', showTooltip);
  $('chart').addEventListener('focusin', showTooltip);
  $('chart').addEventListener('pointerout', function (event) { if (!event.relatedTarget || !event.relatedTarget.closest('[data-month]')) $('chart-tooltip').hidden = true; });
  $('chart').addEventListener('focusout', function () { $('chart-tooltip').hidden = true; });
  $('results').addEventListener('toggle',function(e) { var menu=e.target.closest('[data-filter-menu]'); if (menu) filterOpen[menu.dataset.filterMenu]=menu.open; },true);
  $('results').addEventListener('scroll',function (e) { var box=e.target.closest('[data-table-window]'); if (box) tablePositions[box.dataset.tableWindow]={top:box.scrollTop,left:box.scrollLeft}; },true);
  $('results').addEventListener('change',function (e) { var input=e.target.closest('[data-column-toggle]'); if (!input) return; var hidden=hiddenColumns[input.dataset.columnTable]; if (input.checked) hidden.delete(input.dataset.columnToggle); else hidden.add(input.dataset.columnToggle); applyColumnVisibility(input.dataset.columnTable); });
  $('results').addEventListener('change',function (e) { var select=e.target.closest('[data-window-size]'); if (!select) return; tableWindowSizes[select.dataset.windowSize]=Number(select.value); sizeTableWindows(); });
  $('results').addEventListener('change',function (e) { var filter=e.target.closest('[data-due-filter]'); if (!filter) return; filterOpen.notYetDue=true; var bucket=filter.dataset.dueFilter; if (filter.checked) dueFilter.add(bucket); else dueFilter.delete(bucket); render(); var restored=$('results').querySelector('[data-due-filter="' + bucket + '"]'); if (restored) restored.focus(); });
  $('results').addEventListener('change',function (e) { var filter=e.target.closest('[data-stage-filter]'); if (!filter) return; filterOpen.outstanding=true; var stage=Number(filter.dataset.stageFilter); if (filter.checked) stageFilter.add(stage); else stageFilter.delete(stage); render(); var restored=$('results').querySelector('[data-stage-filter="' + stage + '"]'); if (restored) restored.focus(); });
  $('results').addEventListener('change',async function (e) {
    var input=e.target.closest('[data-followup-status]'); if (!input || !followupsLoaded) return;
    var invoice=input.dataset.followupStatus, selected=input.value, previous=followups[invoice] || {}, currentTenant=tenantId;
    Array.from($('results').querySelectorAll('[data-followup-status]')).filter(function (el) { return el.dataset.followupStatus === invoice; }).forEach(function (el) {el.disabled=true;});
    $('followup-status').textContent='Saving follow-up status…';
    try {
      var data={version:Number(previous.version || 0), notes:previous.notes || '', correspondence:previous.correspondence || '', status:selected, next_action_date:previous.next_action_date || '', owner:previous.owner || '', promised_payment_date:previous.promised_payment_date || ''};
      var result=await api.saveReceivablesFollowup(currentTenant,invoice,data);
      if (!result || !result.followup || result.followup.invoice_id !== invoice || result.followup.status !== selected) throw new Error('Save could not be confirmed');
      if (tenantId === currentTenant) { delete reconciliation[invoice]; followups[invoice]=result.followup; $('followup-status').textContent='Follow-up status saved in the portal.'; render(); if (selected === 'Paid') await checkReconciliation(invoice); }
    } catch(error) { if (tenantId === currentTenant) { $('followup-status').textContent=(error.message || 'Could not save follow-up status') + ' Refresh the page before retrying.'; render(); } }
  });
  $('results').addEventListener('click',function (e) {
    var collapse=e.target.closest('[data-column-collapse]');
    if (collapse) { var key=collapse.dataset.columnTable, column=collapse.dataset.columnCollapse, set=collapsedColumns[key]; if (set.has(column)) set.delete(column); else set.add(column); applyColumnVisibility(key); collapse.focus(); return; }
    var checkButton=e.target.closest('[data-check-reconciliation]');
    if (checkButton) { checkReconciliation(checkButton.dataset.checkReconciliation); return; }
    if (e.target.closest('[data-paid-columns]')) { var show=!paidFollowupsVisible; followupColumns.forEach(function(column) { if (show) hiddenColumns.paid.delete(column); else hiddenColumns.paid.add(column); }); if (hiddenColumns.paid.size === columnsFor('paid').length) hiddenColumns.paid.delete('invoice'); applyColumnVisibility('paid'); return; }
    if (e.target.closest('[data-clear-due]')) { filterOpen.notYetDue=true; dueFilter.clear(); render(); var firstDue=$('results').querySelector('[data-due-filter]'); if (firstDue) firstDue.focus(); return; }
    if (e.target.closest('[data-clear-stages]')) { filterOpen.outstanding=true; stageFilter.clear(); render(); var first=$('results').querySelector('[data-stage-filter]'); if (first) first.focus(); return; }
    var entry=e.target.closest('[data-cell-entry]'); if (entry) { showCellDetail(entry.dataset.cellEntry); return; }
    var add = e.target.closest('[data-cell-invoice]'); if (add && cellRecordsLoaded) { cellEditing = {invoice:add.dataset.cellInvoice,field:add.dataset.cellField,id:crypto.randomUUID()}; showCellEditor(null); return; }
    var toggle = e.target.closest('[data-table-toggle]');
    if (toggle) { var key = toggle.dataset.tableToggle; tableExpanded[key] = !tableExpanded[key]; toggle.setAttribute('aria-expanded', String(tableExpanded[key])); toggle.firstChild.nodeValue = tableExpanded[key] ? 'Minimise' : 'Maximise'; $('table-' + key).hidden = !tableExpanded[key]; if (tableExpanded[key]) requestAnimationFrame(sizeTableWindows); return; }
    var button = e.target.closest('[data-edit]'); if (!button || !followupsLoaded) return;
    editing = button.dataset.edit; var item = rows.find(function (r) {return r.invoice_id === editing;}); var f = followups[editing] || {};
    $('followup-invoice').textContent = (item.invoice_number || editing) + ' · ' + (item.contact_name || '');
    ['notes','correspondence','next_action_date','owner','promised_payment_date'].forEach(function (name) {$('followup-form').elements[name].value = f[name] || '';});
    $('followup-form').dataset.version = String(f.version || 0); $('edit-status').textContent = ''; $('followup-dialog').showModal();
  });
  async function checkReconciliation(invoice) {
    var tenant=tenantId, generation=reconciliationGeneration, marker={state:'checking'}; reconciliation[invoice]=marker; render();
    try {
      var result=await api.receivablesReconciliation(tenant,invoice);
      if (!result || result.invoice_id !== invoice || !result.invoice || result.invoice.invoice_id !== invoice || !['outstanding','unknown','unreconciled','reconciled'].includes(result.state) || !Number.isFinite(Date.parse(result.checked_at))) throw new Error('Invalid verification response');
      if (tenantId===tenant && reconciliationGeneration===generation && reconciliation[invoice]===marker && model.followupChoice((followups[invoice] || {}).status)==='Paid') { rows=rows.map(function (r) {return r.invoice_id===invoice ? result.invoice : r;}); reconciliation[invoice]=result; }
      if (tenantId===tenant) render();
      return true;
    } catch (error) { rememberRetry(error); updateRefreshAvailability(); if (tenantId===tenant && reconciliationGeneration===generation && reconciliation[invoice]===marker) reconciliation[invoice]={state:'unknown',message:error && error.status===403 && String(error.message || '').startsWith('Xero payment access is required.') ? error.message : ''}; if (tenantId===tenant) render(); return false; }
  }
  function showCellDetail(id) { var entry=cellRecords.find(function (r) { return r.id===id; }); if (!entry) return; cellViewing=entry; $('cell-detail-heading').textContent=entry.title || cellLabels[entry.field] || 'Entry'; $('cell-detail-meta').textContent=new Date(entry.created_at).toLocaleString('en-GB') + ' · ' + entry.created_by + (entry.updated_at ? ' · Edited ' + new Date(entry.updated_at).toLocaleString('en-GB') + ' by ' + entry.updated_by : ''); $('cell-detail-body').textContent=entry.message || ''; $('cell-detail-image').hidden=!entry.image_type; $('cell-detail-status').textContent=''; $('cell-remove-confirm').hidden=true; $('cell-detail-edit').hidden=!cellRecordsLoaded; $('cell-detail-remove').hidden=!cellRecordsLoaded; $('cell-detail-dialog').showModal(); }
  function showCellEditor(entry) {
    cellEditing=entry ? {id:entry.id,invoice:entry.invoice_id,field:entry.field,editing:true,expectedUpdatedAt:entry.updated_at || ''} : cellEditing;
    var form=$('cell-form'); form.reset(); $('cell-status').textContent='';
    $('cell-title').textContent=(entry ? 'Edit ' : 'Add ') + (cellLabels[cellEditing.field] || 'entry');
    form.elements.title.value=entry ? entry.title || '' : ''; form.elements.message.value=entry ? entry.message || '' : '';
    form.elements.image.closest('label').hidden=!!entry; $('cell-image-kept').hidden=!(entry && entry.image_type);
    var invoice=rows.find(function(r) { return r.invoice_id===cellEditing.invoice; });
    $('cell-invoice').textContent=(invoice && invoice.invoice_number || cellEditing.invoice) + ' · ' + (invoice && invoice.contact_name || '') + (entry ? ' · Original entry by ' + entry.created_by + ' on ' + new Date(entry.created_at).toLocaleString('en-GB') : '');
    form.querySelector('[type=submit]').textContent=entry ? 'Save changes' : 'Save entry'; $('cell-dialog').showModal();
  }
  $('cell-detail-edit').addEventListener('click',function () { if (!cellViewing) return; var entry=cellViewing; $('cell-detail-dialog').close(); showCellEditor(entry); });
  $('cell-detail-image').addEventListener('click',function () { if (cellViewing) showCellImage(cellViewing.id); });
  $('cell-detail-close').addEventListener('click',function () { $('cell-detail-dialog').close(); });
  $('cell-detail-remove').addEventListener('click',function () { $('cell-remove-confirm').hidden=false; $('cell-detail-remove').hidden=true; });
  $('cell-remove-cancel').addEventListener('click',function () { $('cell-remove-confirm').hidden=true; $('cell-detail-remove').hidden=false; });
  $('cell-remove-confirm-button').addEventListener('click',async function () { var button=this, entry=cellViewing; if (!entry) return; button.disabled=true; $('cell-detail-status').textContent='Removing…'; try { var result=await api.removeReceivablesCellRecord(tenantId,entry.id); if (!result || !result.removed) throw new Error('Removal could not be confirmed'); cellRecords=cellRecords.filter(function (r) { return r.id!==entry.id; }); $('cell-detail-dialog').close(); render(); } catch(error) { $('cell-detail-status').textContent=error.message || 'Could not remove entry'; } finally { button.disabled=false; } });
  $('cancel-cell').addEventListener('click',function () { $('cell-dialog').close(); });
  $('close-cell-image').addEventListener('click',function () { $('cell-image-dialog').close(); });
  async function showCellImage(id) { $('cell-image').hidden=true; $('cell-image').removeAttribute('src'); $('cell-image-status').textContent='Loading image…'; $('cell-image-dialog').showModal(); try { var result=await api.receivablesCellImage(tenantId,id); if (!result || !['image/png','image/jpeg','image/webp'].includes(result.image_type) || !result.data) throw new Error('Invalid image response'); $('cell-image').src='data:' + result.image_type + ';base64,' + result.data; $('cell-image').hidden=false; $('cell-image-status').textContent=''; } catch(e) { $('cell-image-status').textContent=e.message || 'Image could not be loaded'; } }
    $('cell-form').addEventListener('submit',async function(e) { e.preventDefault(); var form=e.currentTarget, button=form.querySelector('[type=submit]'), file=form.elements.image.files[0], title=form.elements.title.value.trim(), message=form.elements.message.value.trim(); if (!title && !message && !file) { $('cell-status').textContent='Add a title, body or image.'; return; } if (file && (file.size>2000000 || !['image/png','image/jpeg','image/webp'].includes(file.type))) { $('cell-status').textContent='Choose a PNG, JPEG or WebP image of at most 2 MB.'; return; } button.disabled=true; $('cell-status').textContent=cellEditing.editing ? 'Saving changes…' : 'Saving…'; try { var result; if (cellEditing.editing) { result=await api.updateReceivablesCellRecord(tenantId,cellEditing.id,{title:title,message:message,updated_at:cellEditing.expectedUpdatedAt}); if (!result || !result.record || result.record.id!==cellEditing.id) throw new Error('Save could not be confirmed'); cellRecords=cellRecords.map(function(r) {return r.id===result.record.id ? result.record : r;}); } else { var data=''; if(file) { data=await new Promise(function(resolve,reject) {var reader=new FileReader();reader.onload=function(){resolve(String(reader.result).split(',')[1]);};reader.onerror=function(){reject(new Error('Could not read the image'));};reader.readAsDataURL(file);}); } result=await api.addReceivablesCellRecord(tenantId,cellEditing.invoice,{id:cellEditing.id,field:cellEditing.field,title:title,message:message,image_type:file ? file.type : '',image_data:data}); if (!result || !result.record || result.record.id!==cellEditing.id) throw new Error('Save could not be confirmed'); cellRecords.push(result.record); } $('cell-dialog').close(); render(); } catch(error) { $('cell-status').textContent=(error.message || 'Save failed') + ' Your entry remains here.'; } finally { button.disabled=false; } });
  $('cancel-edit').addEventListener('click',function () {$('followup-dialog').close();});
  $('followup-form').addEventListener('submit',async function (e) {
    e.preventDefault(); var form = e.currentTarget, button = form.querySelector('[type=submit]'), data = {version:Number(form.dataset.version)};
    ['notes','correspondence','next_action_date','owner','promised_payment_date'].forEach(function (name) {data[name] = form.elements[name].value;});
    data.status = (followups[editing] || {}).status || '';
    button.disabled = true; $('edit-status').textContent = 'Saving…';
    try { var result = await api.saveReceivablesFollowup(tenantId,editing,data); if (!result || !result.followup || result.followup.invoice_id !== editing) throw new Error('Save could not be confirmed'); followups[editing] = result.followup; $('followup-dialog').close(); render(); }
    catch (error) { $('edit-status').textContent = (error.message || 'Save failed') + ' Your edits remain here.'; }
    finally {button.disabled = false;}
  });
  ['company','search','from','to','currency','period'].forEach(function (id) {$(id).addEventListener('input',function () {if (id === 'currency') $('currency').dataset.selected = '1'; if (id === 'period') selectedRange = $('period').value ? {start:$('period').value,end:$('period').value} : null; render();});});
  $('refresh').addEventListener('click',function () {
    if (retryBlockedUntil > Date.now()) { $('retry-notice').hidden = !$('retry-notice').hidden; updateRefreshAvailability(); return; }
    if (!requestInFlight) load();
  });
  setInterval(function () { if (londonToday() !== today || Object.values(reconciliation).some(function (r) {return r.checked_at && Date.now()-Date.parse(r.checked_at)>300000;})) render(); }, 60000);
  var resizeTimer; window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 120); });
  (async function () {
    try {
      var access = await api.access(); if (!access || (!access.isAdmin && !access.isXeroAdmin)) throw new Error('Accounts or administrator access is required.');
      owner = access.cacheOwner || ''; try { var savedRetry=Number(localStorage.getItem('gmt-xero-receivables-retry-until')); if (Number.isFinite(savedRetry) && savedRetry>Date.now() && savedRetry-Date.now()<=86400000) retryBlockedUntil=savedRetry; } catch (_) {} updateRefreshAvailability(); $('gate').hidden = true; $('content').hidden = false;
      var local = loading.loadSnapshot(sessionStorage,owner);
      if (local) { rows = local.invoices; tenantId = local.tenant_id; hasSnapshot = true; $('cache-status').textContent = 'Browser snapshot for ' + local.tenant_name + ', retrieved ' + new Date(local.saved_at).toLocaleString('en-GB') + '. Values may be out of date.'; setupFilters(); render(); }
      try {
        var shared = await api.receivablesSharedCache(tenantId);
        archiveFallbackSupported = !!(shared && shared.archive_only_supported === true);
        if (shared && shared.snapshot) { displayShared(shared.snapshot); $('status').textContent = 'Loaded from the shared SharePoint snapshot. Use Refresh from Xero for the latest five-year and older outstanding amounts.'; await loadFollowups(); return; }
      } catch (error) { $('status').textContent = 'SharePoint cache unavailable: ' + (error.message || 'loading Xero instead.'); }
      if (local) await loadFollowups();
      await load();
    } catch (e) { $('gate').textContent = e.message || 'Unable to check Accounts access.'; }
  }());
}());
