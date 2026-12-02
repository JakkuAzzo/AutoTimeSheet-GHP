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
  function togglePeriod(current, selected) { return current === selected ? '' : selected; }
  function resizePeriod(range, side, month) { return side === 'start' ? {start:month > range.end ? range.end : month,end:range.end} : {start:range.start,end:month < range.start ? range.start : month}; }
  return { resizePeriod:resizePeriod, groupInvoices: groupInvoices, filterInvoices: filterInvoices, monthlyTotals: monthlyTotals, axisScale:axisScale, barPercent:barPercent, togglePeriod:togglePeriod };
}));
