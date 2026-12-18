(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GMTReceivables = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function groupInvoices(rows, today) {
    var groups = {};
    rows.forEach(function (row) {
      if (row.type !== 'ACCREC' || !['AUTHORISED', 'PAID'].includes(row.status)) return;
      var date = String(row.due_date || '').slice(0, 10);
      var valid = /^\d{4}-\d{2}-\d{2}$/.test(date);
      var key = !valid ? 'undated' : date < today && Number(row.amount_due) > 0 ? 'overdue' : date.slice(0, 7);
      var group = groups[key] || (groups[key] = { key: key, rows: [], totals: {} });
      var currency = row.currency || 'Unknown';
      var total = group.totals[currency] || (group.totals[currency] = { due: 0, paid: 0 });
      total.due += Math.round(Number(row.amount_due) * 100);
      total.paid += Math.round(Number(row.amount_paid) * 100);
      group.rows.push(row);
    });
    return Object.values(groups).sort(function (a, b) { return (a.key === 'overdue' ? '' : a.key === 'undated' ? 'zz' : a.key).localeCompare(b.key === 'overdue' ? '' : b.key === 'undated' ? 'zz' : b.key); }).map(function (group) {
      Object.values(group.totals).forEach(function (total) { total.due /= 100; total.paid /= 100; });
      group.rows.sort(function (a, b) { return String(a.due_date).localeCompare(String(b.due_date)); });
      return group;
    });
  }
  function filterInvoices(rows, filters) {
    filters = filters || {};
    return rows.filter(function (r) {
      var month = String(r.due_date || '').slice(0, 7);
      var query = String(filters.query || '').trim().toLowerCase();
      return (!filters.company || r.contact_name === filters.company) && (!query || String(r.invoice_number || '').toLowerCase().includes(query)) && (!filters.from || month >= filters.from) && (!filters.to || month <= filters.to);
    });
  }
  function monthlyTotals(rows, currency) {
    var groups = {};
    rows.forEach(function (r) {
      var month = String(r.due_date || '').slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month) || r.currency !== currency) return;
      var group = groups[month] || (groups[month] = {month:month, due:0, paid:0});
      group.due += Math.round(r.amount_due * 100); group.paid += Math.round(r.amount_paid * 100);
    });
    return Object.values(groups).sort(function (a,b) { return a.month.localeCompare(b.month); }).map(function (g) { g.due /= 100; g.paid /= 100; return g; });
  }
  function axisScale(values) {
    var max = Math.max.apply(null, [0].concat(values.filter(function (n) { return Number.isFinite(n) && n > 0; })));
    if (!max) return 1;
    var raw = max / 5, magnitude = Math.pow(10, Math.floor(Math.log10(raw))), normalized = raw / magnitude;
    var step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10) * magnitude;
    return Math.ceil(max / step) * step;
  }
  function barPercent(value, max) { return max > 0 ? Math.max(0, Math.min(100, Number(value) / max * 100)) : 0; }
  function visiblePeriod(from, to, selected) {
    var start = from || '', end = to || '';
    if (selected) { if (!start || selected.start > start) start = selected.start; if (!end || selected.end < end) end = selected.end; }
    return {start:start,end:end};
  }
  function togglePeriod(current, selected) { return current === selected ? '' : selected; }
  function resizePeriod(range, side, month) { return side === 'start' ? {start:month > range.end ? range.end : month,end:range.end} : {start:range.start,end:month < range.start ? range.start : month}; }
  function followupChoice(value) { var key=String(value || '').trim().toLowerCase(); return key === 'paid' ? 'Paid' : key === 'unpaid' ? 'Unpaid' : key === 'n/a' ? 'N/A' : ''; }
  function applyPaymentTerms(row) {
    var name=String(row.contact_name || '').trim().toLowerCase();
    if (!['elis merton', 'elis uk', 'elis dartford', 'elis northern gateway', 'artic building services ltd'].includes(name)) return row;
    var issued=String(row.date || '').slice(0,10), date=new Date(issued+'T00:00:00Z');
    var valid=/^\d{4}-\d{2}-\d{2}$/.test(issued) && Number.isFinite(date.getTime()) && date.toISOString().slice(0,10)===issued;
    if (valid) date.setUTCDate(date.getUTCDate()+60);
    return Object.assign({},row,{xero_due_date:row.due_date, due_date:valid ? date.toISOString().slice(0,10) : '', payment_term_days:60});
  }
  function collectionsStage(dueDate, today) {
    var due=String(dueDate || '').slice(0,10), date=new Date(due + 'T00:00:00Z'), now=new Date(today + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==due || !Number.isFinite(now.getTime())) return null;
    var days=Math.floor((now.getTime()-date.getTime())/86400000); if (days<0) return null;
    var stage=days<30 ? 0 : days<37 ? 1 : days<45 ? 2 : days<52 ? 3 : days<61 ? 4 : days<68 ? 5 : days<75 ? 6 : 7;
    var stageStart=[0,30,37,45,52,61,68,75][stage];
    return {days:days,daysInStage:stage===0 ? days : days-stageStart,stage:stage};
  }
  function collectionCounter(stage) {
    if (!stage) return '';
    if (stage.days === 0) return 'Due today · 0 days';
    return stage.days + (stage.days === 1 ? ' day overdue' : ' days overdue');
  }
  function dateCountdown(dueDate, today) {
    var due=String(dueDate || '').slice(0,10), date=new Date(due+'T00:00:00Z'), now=new Date(today+'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==due || !Number.isFinite(now.getTime())) return null;
    var days=Math.floor((date.getTime()-now.getTime())/86400000);
    return {dueIn:days,stageIn:Math.max(0,days+30)};
  }
  function dueBucket(dueDate, today) {
    var countdown=dateCountdown(dueDate,today); if (!countdown) return null;
    var days=countdown.dueIn; return days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 7 ? 'week' : days <= 14 ? 'fortnight' : days <= 30 ? 'month' : 'later';
  }
  function splitOutstanding(rows, today) {
    var groups = {outstanding:[], earlyOverdue:[], notYetDue:[], undated:[]};
    rows.forEach(function (r) {
      // Payment state comes from Xero, never from the internal follow-up label.
      // Only a Xero-confirmed paid invoice (or its fully-paid projection) leaves
      // the unpaid tables. The Accounts follow-up label is deliberately ignored.
      var xeroPaid = String(r.status || '').trim().toUpperCase() === 'PAID' || (String(r.payment_status || '').trim().toLowerCase() === 'paid' && Number(r.amount_due) <= 0);
      if (xeroPaid || !(Number(r.amount_due) > 0)) return;
      var date = String(r.due_date || '').slice(0,10);
      var parsed = new Date(date + 'T00:00:00Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== date) groups.undated.push(r);
      else if (dateCountdown(date,today).stageIn === 0) groups.outstanding.push(r);
      else if (date < today) groups.earlyOverdue.push(r);
      else groups.notYetDue.push(r);
    });
    return groups;
  }
  function dueView(groups, filters, today) {
    if (!filters.size) return groups.notYetDue;
    return groups.outstanding.concat(groups.earlyOverdue, groups.notYetDue).filter(function (row) {
      return filters.has(dueBucket(row.due_date, today));
    });
  }
  function needsVerification(row, followups, checks, loaded) {
    if (!loaded || followupChoice((followups[row.invoice_id] || {}).status) !== 'Paid') return false;
    return !checks[row.invoice_id] || checks[row.invoice_id].state !== 'reconciled';
  }
  function dueCutoffPosition(months, today) {
    if (!months.length) return null;
    var month = today.slice(0,7), index = months.indexOf(month);
    if (index >= 0) {
      var year = Number(month.slice(0,4)), monthNumber = Number(month.slice(5,7));
      var days = new Date(Date.UTC(year,monthNumber,0)).getUTCDate();
      return (index + (Number(today.slice(8,10)) - 1) / days) / months.length;
    }
    var next = months.findIndex(function (m) { return m > month; });
    return (next < 0 ? months.length : next) / months.length;
  }
  return { applyPaymentTerms:applyPaymentTerms, needsVerification:needsVerification, dueBucket:dueBucket, dueView:dueView, visiblePeriod:visiblePeriod, dateCountdown:dateCountdown, collectionsStage:collectionsStage, collectionCounter:collectionCounter, followupChoice:followupChoice, splitOutstanding:splitOutstanding, dueCutoffPosition:dueCutoffPosition, resizePeriod:resizePeriod, groupInvoices: groupInvoices, filterInvoices: filterInvoices, monthlyTotals: monthlyTotals, axisScale:axisScale, barPercent:barPercent, togglePeriod:togglePeriod };
}));
