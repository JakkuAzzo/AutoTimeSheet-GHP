const assert = require('node:assert/strict');
const { groupInvoices } = require('../tools/receivables-model.js');
const rows = [
 {type:'ACCREC',status:'AUTHORISED',due_date:'2026-12-01',amount_due:60,amount_paid:40,currency:'GBP'},
 {type:'ACCREC',status:'PAID',due_date:'2026-12-02',amount_due:0,amount_paid:100,currency:'GBP'},
 {type:'ACCPAY',status:'AUTHORISED',due_date:'2026-12-01',amount_due:500,amount_paid:0,currency:'GBP'},
 {type:'ACCREC',status:'AUTHORISED',due_date:'2027-01-05',amount_due:25,amount_paid:0,currency:'USD'}
];
const grouped = groupInvoices(rows, '2026-12-02');
assert.equal(grouped[0].key, 'overdue');
assert.equal(grouped[0].totals.GBP.due, 60);
assert.equal(grouped[0].totals.GBP.paid, 40);
assert.equal(grouped[1].key, '2026-12');
assert.equal(grouped[1].totals.GBP.paid, 100);
assert.equal(grouped[2].key, '2027-01');
assert.equal(grouped[2].totals.USD.due, 25);
console.log('receivables calculations passed');
assert.equal(groupInvoices([{type:'ACCREC',status:'VOIDED',due_date:'2026-12-01',amount_due:10,amount_paid:0,currency:'GBP'}], '2026-12-02').length, 0);
assert.equal(groupInvoices([{type:'ACCREC',status:'AUTHORISED',due_date:'',amount_due:10,amount_paid:0,currency:'GBP'}], '2026-12-02')[0].key, 'undated');
