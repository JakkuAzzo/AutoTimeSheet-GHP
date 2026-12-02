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
  return { groupInvoices: groupInvoices };
}));
