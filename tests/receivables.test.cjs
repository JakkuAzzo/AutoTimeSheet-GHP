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

const cutoff = require('../tools/receivables-model.js').dueCutoffPosition;
assert.equal(cutoff(['2026-11','2026-12','2027-01'],'2026-12-01'), 1/3);
assert.equal(cutoff(['2026-11','2026-12','2027-01'],'2026-12-16'), (1+15/31)/3);
assert.equal(cutoff(['2026-11','2027-01'],'2026-12-16'), .5);
assert.equal(cutoff(['2027-01','2027-02'],'2026-12-16'), 0);
assert.equal(cutoff(['2025-01','2025-02'],'2026-12-16'), 1);
assert.equal(cutoff([],'2026-12-16'), null);
assert.equal(cutoff(['2024-02'],'2024-02-29'),28/29);

const splitOutstanding = require('../tools/receivables-model.js').splitOutstanding;
const groupedDue = splitOutstanding([
  {invoice_id:'stage1',due_date:'2026-11-03',amount_due:15},
  {invoice_id:'before',due_date:'2026-12-02',amount_due:10},
  {invoice_id:'today',due_date:'2026-12-03',amount_due:20},
  {invoice_id:'later',due_date:'2026-12-04',amount_due:30},
  {invoice_id:'missing',due_date:'',amount_due:40},
  {invoice_id:'invalid',due_date:'2026-02-30',amount_due:50},
  {invoice_id:'paid',due_date:'2026-12-02',amount_due:0,status:'PAID',payment_status:'Paid'},
  {invoice_id:'paid-status-with-stale-balance',due_date:'2026-12-02',amount_due:5,status:'PAID',payment_status:'Paid'},
  {invoice_id:'fully-paid-projection',due_date:'2026-12-02',amount_due:0,status:'AUTHORISED',payment_status:'Paid'},
  {invoice_id:'part-paid',due_date:'2026-12-02',amount_due:5,status:'AUTHORISED',payment_status:'Part-paid'},
  {invoice_id:'internal-paid-label-only',due_date:'2026-12-02',amount_due:7,status:'AUTHORISED',payment_status:'Unpaid',followup_status:'Paid'}
], '2026-12-03');
assert.deepEqual(groupedDue.outstanding.map(x=>x.invoice_id), ['stage1']);
assert.deepEqual(groupedDue.earlyOverdue.map(x=>x.invoice_id), ['before','part-paid','internal-paid-label-only']);
assert.deepEqual(groupedDue.notYetDue.map(x=>x.invoice_id), ['today','later']);
assert.deepEqual(groupedDue.undated.map(x=>x.invoice_id), ['missing','invalid']);
const dueView = require('../tools/receivables-model.js').dueView;
assert.deepEqual(dueView(groupedDue,new Set(),'2026-12-03').map(x=>x.invoice_id), ['today','later']);
assert.deepEqual(dueView(groupedDue,new Set(['overdue','today']),'2026-12-03').map(x=>x.invoice_id), ['stage1','before','part-paid','internal-paid-label-only','today']);

const applyPaymentTerms = require('../tools/receivables-model.js').applyPaymentTerms;
const artic = {invoice_id:'artic',contact_name:'Artic Building Services Ltd',date:'2026-11-10',due_date:'2026-12-10',amount_due:100};
const adjustedArtic=applyPaymentTerms(artic);
assert.equal(adjustedArtic.due_date,'2027-01-09');
assert.equal(adjustedArtic.xero_due_date,'2026-12-10');
assert.equal(artic.due_date,'2026-12-10','source invoice must not be mutated');
assert.equal(splitOutstanding([adjustedArtic],'2026-12-17').notYetDue[0].invoice_id,'artic');
assert.equal(applyPaymentTerms({contact_name:'Elis Merton',date:'2026-10-01',due_date:'2026-10-31'}).due_date,'2026-11-30');
assert.equal(applyPaymentTerms({contact_name:'ELIS UK',date:'2026-10-01',due_date:'2026-10-31'}).due_date,'2026-11-30');
for (const name of ['Elis Dartford','Elis Northern Gateway']) assert.equal(applyPaymentTerms({contact_name:name,date:'2026-10-01',due_date:'2026-10-31'}).due_date,'2026-11-30');
const artic33016 = applyPaymentTerms({contact_name:'Artic Building Services Ltd',date:'2026-10-08',due_date:'2026-11-07',amount_due:360});
assert.equal(artic33016.due_date,'2026-12-07');
assert.equal(require('../tools/receivables-model.js').collectionsStage(artic33016.due_date,'2026-12-16').days,9);
assert.equal(applyPaymentTerms({contact_name:'Elis Merton',date:'2026-02-30',due_date:'2026-03-30'}).due_date,'','missing or invalid invoice dates require review');
assert.equal(applyPaymentTerms({contact_name:'Another company',date:'2026-11-10',due_date:'2026-12-10'}).due_date,'2026-12-10');

const followupChoice = require('../tools/receivables-model.js').followupChoice;
const needsVerification = require('../tools/receivables-model.js').needsVerification;
const rowForVerification={invoice_id:'i',amount_due:0,amount_paid:100};
assert.equal(needsVerification(rowForVerification,{i:{status:'Paid'}},{},true),true);
for (const state of ['outstanding','unreconciled','unknown','checking']) assert.equal(needsVerification(rowForVerification,{i:{status:'Paid'}},{i:{state}},true),true);
assert.equal(needsVerification(rowForVerification,{i:{status:'Paid'}},{i:{state:'reconciled'}},true),false);
assert.equal(needsVerification(rowForVerification,{i:{status:'Unpaid'}},{},true),false);
assert.equal(needsVerification(rowForVerification,{i:{status:'Paid'}},{},false),false);
assert.equal(followupChoice('Paid'),'Paid');
assert.equal(followupChoice('unpaid'),'Unpaid');
assert.equal(followupChoice('N/A'),'N/A');
assert.equal(followupChoice('Chasing'),'');

const collectionsStage = require('../tools/receivables-model.js').collectionsStage;
for (const [days,stage] of [[0,0],[29,0],[30,1],[36,1],[37,2],[44,2],[45,3],[51,3],[52,4],[60,4],[61,5],[67,5],[68,6],[74,6],[75,7],[90,7],[140,7]]) {
  const now = new Date('2026-12-03T00:00:00Z'); now.setUTCDate(now.getUTCDate()-days);
  const result = collectionsStage(now.toISOString().slice(0,10),'2026-12-03');
  assert.equal(result.days,days); assert.equal(result.stage,stage);
  assert.equal(result.daysInStage, stage===0 ? days : days-[0,30,37,45,52,61,68,75][stage]);
}
assert.equal(collectionsStage('2026-10-28','2026-12-03').daysInStage,6,'stage age remains available separately');
const collectionCounter = require('../tools/receivables-model.js').collectionCounter;
assert.equal(collectionCounter(collectionsStage('2026-10-28','2026-12-03')),'36 days overdue');
assert.equal(collectionCounter(collectionsStage('2026-10-19','2026-12-03')),'45 days overdue');
assert.equal(collectionCounter(collectionsStage('2026-08-30','2026-12-17')),'109 days overdue','the counter must use the due date, including for invoice INV-32885');
assert.equal(collectionsStage('2026-08-30','2026-12-17').stage,7);
assert.equal(collectionCounter(collectionsStage('2026-12-02','2026-12-03')),'1 day overdue');
assert.equal(collectionCounter(collectionsStage('2026-12-03','2026-12-03')),'Due today · 0 days');
assert.equal(collectionsStage('2026-12-04','2026-12-03'),null);
assert.equal(collectionsStage('2026-02-30','2026-12-03'),null);

const dateCountdown=require('../tools/receivables-model.js').dateCountdown;
assert.deepEqual(dateCountdown('2026-12-05','2026-12-03'),{dueIn:2,stageIn:32});
assert.deepEqual(dateCountdown('2026-12-03','2026-12-03'),{dueIn:0,stageIn:30});
assert.deepEqual(dateCountdown('2026-11-08','2026-12-03'),{dueIn:-25,stageIn:5});
assert.deepEqual(require('../tools/receivables-model.js').visiblePeriod('', '', null), {start:'', end:''});
assert.deepEqual(require('../tools/receivables-model.js').visiblePeriod('2025-01', '2025-12', {start:'2025-03',end:'2026-01'}), {start:'2025-03',end:'2025-12'});
assert.deepEqual(require('../tools/receivables-model.js').visiblePeriod('', '', {start:'2026-02',end:'2026-02'}), {start:'2026-02',end:'2026-02'});
const dueBucket = require('../tools/receivables-model.js').dueBucket;
assert.equal(dueBucket('2026-12-02','2026-12-03'), 'overdue');
assert.equal(dueBucket('2026-12-03','2026-12-03'), 'today');
assert.equal(dueBucket('2026-12-10','2026-12-03'), 'week');
assert.equal(dueBucket('2026-12-11','2026-12-03'), 'fortnight');
assert.equal(dueBucket('2026-12-17','2026-12-03'), 'fortnight');
assert.equal(dueBucket('2026-12-18','2026-12-03'), 'month');
assert.equal(dueBucket('2027-01-02','2026-12-03'), 'month');
assert.equal(dueBucket('2027-01-03','2026-12-03'), 'later');
assert.equal(dueBucket('invalid','2026-12-03'), null);
