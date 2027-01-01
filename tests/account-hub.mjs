import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source = await readFile(new URL('../portal/account-hub.js', import.meta.url), 'utf8');
function element() { return { textContent: '', children: [], appendChild(child) { this.children.push(child); }, replaceChildren() { this.children = []; }, href: '', className: '' }; }
const nodes = Object.fromEntries(['account-stats-status','account-stats','account-tasks-status','account-tasks','account-updates-status','account-updates','account-activity-status','account-activity'].map(id => [id, element()]));
const records = [
 {kind:'job-cards', owner_oid:'mine', status:'Submitted', updated_at:'2026-12-21', source_record_id:'one'},
 {kind:'job-cards', owner_oid:'other', employee_upn:'me@example.com', status:'PRIVATE', updated_at:'2026-12-22', source_record_id:'two'},
 {kind:'job-cards', employee_upn:'me@example.com', status:'Legacy', updated_at:'2026-12-20', source_record_id:'three'}
];
const context = { console, Intl, Date, Promise, location:{pathname:'/portal/account.html'}, localStorage: {getItem: () => JSON.stringify({oid:'mine',username:'me@example.com'})}, document: {getElementById: id => nodes[id], createElement: element, createTextNode: text => ({textContent:text}), addEventListener: () => {}} };
context.window = {GMT_PORTAL_PROFILE_READY:Promise.resolve(), GMTPayPeriods:{ready:Promise.resolve(),payMonthKeyForDate:()=>'2026-12'}, GMTStatistics:{calculate:(r, options)=>{ assert.equal(r.length,2); assert.ok(r.every(record => record.status !== 'PRIVATE')); assert.equal(options.admin,false); return {values:{'worked-days':1,'worked-hours':60,'holiday-days':0,'estimates-written':0,'job-cards-raised':1,'tasks-completed':0}}; },formatMinutes:()=> '1h'}, GMTPortalApi:{enabled:()=>true,history:async(kind)=>kind === 'tasks' ? {records:[{assigned_to_me:true,task_title:'My task',status:'Active'},{assigned_to_me:false,task_title:'Private task'}]} : {records}}};
vm.runInNewContext(source, context);
await new Promise(resolve=>setTimeout(resolve,20));
assert.equal(nodes['account-activity'].children.length, 2);
assert.equal(nodes['account-updates'].children.length, 2);
assert.equal(nodes['account-tasks'].children.length, 1);
assert.equal(nodes['account-tasks'].children[0].children[0].textContent, 'My task');
assert.equal(nodes['account-stats'].children.length, 6);
assert.match(nodes['account-stats-status'].textContent, /2026-12/);
console.log('Account hub filters personal records and assigned tasks: PASS');
