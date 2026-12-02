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
const {filterInvoices, monthlyTotals} = require('../tools/receivables-model.js');
const invoiceRows = [
 {invoice_id:'a',contact_name:'Acme',invoice_number:'A1',due_date:'2026-12-01',amount_due:60,amount_paid:40,currency:'GBP'},
 {invoice_id:'b',contact_name:'Acme',invoice_number:'A2',due_date:'2026-12-30',amount_due:0,amount_paid:100,currency:'GBP'},
 {invoice_id:'c',contact_name:'Other',invoice_number:'B1',due_date:'2027-01-05',amount_due:25,amount_paid:0,currency:'USD'}
];
assert.deepEqual(monthlyTotals(invoiceRows, 'GBP').map(x=>[x.month,x.due,x.paid]), [['2026-12',60,140]]);
assert.deepEqual(filterInvoices(invoiceRows,{company:'Acme',query:'a1',from:'2026-12',to:'2026-12'}).map(x=>x.invoice_id), ['a']);
assert.deepEqual(filterInvoices(invoiceRows,{from:'2027-01'}).map(x=>x.invoice_id), ['c']);
const { axisScale, barPercent, togglePeriod } = require('../tools/receivables-model.js');
assert.equal(axisScale([100,25]),100);
assert.equal(axisScale([101]),125);
assert.equal(axisScale([0]),1);
assert.equal(barPercent(25,100),25);
assert.equal(barPercent(0,100),0);
assert.equal(togglePeriod('2026-12','2026-12'),'');
assert.equal(togglePeriod('2026-12','2027-01'),'2027-01');

assert.deepEqual(require('../tools/receivables-model.js').resizePeriod({start:'2024-02',end:'2024-04'}, 'start', '2024-01'), {start:'2024-01',end:'2024-04'});
assert.deepEqual(require('../tools/receivables-model.js').resizePeriod({start:'2024-02',end:'2024-04'}, 'end', '2024-03'), {start:'2024-02',end:'2024-03'});
assert.deepEqual(require('../tools/receivables-model.js').resizePeriod({start:'2024-02',end:'2024-04'}, 'start', '2024-05'), {start:'2024-04',end:'2024-04'});
