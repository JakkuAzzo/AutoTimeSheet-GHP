import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const calendarSource = fs.readFileSync(new URL('../portal/calendar-data.js', import.meta.url), 'utf8');
const calendarContext = { window: {} };
vm.runInNewContext(calendarSource, calendarContext, { filename: 'portal/calendar-data.js' });
const calendar = calendarContext.window.GMTCalendarData;
const source = fs.readFileSync(new URL('../portal/submissions.js', import.meta.url), 'utf8');

function element(id, attributes = {}) {
  return {
    id, value: '', hidden: false, disabled: false, textContent: '', innerHTML: '', attributes,
    listeners: {}, classList: { toggle() {}, add() {}, remove() {} }, dataset: {},
    addEventListener(name, callback) { this.listeners[name] = callback; },
    getAttribute(name) { return this.attributes[name] || null; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    querySelectorAll() { return []; }, querySelector() { return null; },
    insertAdjacentHTML() {}
  };
}

const ids = [
  'submissions-status', 'submissions-list', 'submissions-preview', 'submissions-filter',
  'submissions-pay-month', 'submissions-day', 'pay-month-list-title', 'pay-month-list-count',
  'submissions-employee-filter', 'submissions-employee', 'submissions-refresh',
  'submissions-delivery-trigger', 'submissions-delivery-dialog', 'submissions-delivery-details',
  'download-all-sheets', 'download-all-sheets-status'
];
const elements = Object.fromEntries(ids.map((id) => [id, element(id)]));
const tabs = ['all', 'timesheets', 'calendar', 'enquiries', 'job-cards', 'estimates', 'tasks'].map((value) => element('tab-' + value, { 'data-submission-tab': value }));
const kicker = element('pay-month-kicker');
let domReady;
const employee = { employee_name: 'Michelle Reid', employee_upn: 'MichelleR.admin@gmt-services.co.uk' };
const roster = [
  { employee_name: 'Michelle Reid', employee_upn: 'micheller.admin@gmt-services.co.uk' },
  { employee_name: 'Alex Smith', employee_upn: 'alex.one@gmt-services.co.uk' },
  { employee_name: 'Alex Smith', employee_upn: 'alex.two@gmt-services.co.uk' }
];
const records = [
  { employee_name: 'Michelle Reid', employee_upn: 'micheller.admin@gmt-services.co.uk', kind: 'timesheets', action: 'submission', status: 'Queued for Accounts', record_date: '2026-10-13', source_record_id: 'timesheet-week', updated_at: '2026-10-13T16:09:00Z', payload: { rows: [{ Date: '2026-10-13', Start: '08:45', Finish: '17:00', 'Lunch start': '14:00', 'Lunch end': '14:30', Break: 30, 'Worked hours': 7.75 }] } },
  { ...employee, kind: 'clock', action: 'clock_in', status: 'Submitted', record_date: '2026-10-13', source_record_id: 'clock-in', updated_at: '2026-10-13T08:45:00Z', payload: { row: { Date: '2026-10-13', Start: '08:45' } } },
  { ...employee, kind: 'clock', action: 'lunch_start', status: 'Submitted', record_date: '2026-10-13', source_record_id: 'lunch-start', updated_at: '2026-10-13T14:00:00Z', payload: { row: { Date: '2026-10-13', 'Lunch start': '14:00' } } },
  { ...employee, kind: 'clock', action: 'lunch_end', status: 'Submitted', record_date: '2026-10-13', source_record_id: 'lunch-end', updated_at: '2026-10-13T14:30:00Z', payload: { row: { Date: '2026-10-13', 'Lunch end': '14:30' } } },
  { ...employee, kind: 'clock', action: 'clock_out', status: 'Submitted', record_date: '2026-10-13', source_record_id: 'clock-out', updated_at: '2026-10-13T17:00:00Z', payload: { row: { Date: '2026-10-13', Finish: '17:00' } } },
  { ...employee, kind: 'calendar', action: 'calendar_request', status: 'Pending approval', record_date: '2026-10-13', source_record_id: 'calendar-request', updated_at: '2026-10-13T17:10:00Z', payload: { rows: [{ date: '2026-10-13' }] } },
  { ...employee, kind: 'timesheets', action: 'submission', status: 'Submitted', start_date: '2026-10-13', end_date: '2026-11-02', source_record_id: 'timesheet-cross-month', updated_at: '2026-11-02T17:10:00Z', payload: { rows: [{ Date: '2026-10-13' }, { Date: '2026-11-02' }] } },
  { ...employee, kind: 'enquiries', action: 'customer_enquiry', status: 'New', record_date: '2026-10-13', source_record_id: 'enquiry-source', customer_name: 'Customer', payload: { rows: [{ date: '2026-10-13' }] } },
  { ...employee, kind: 'job-cards', action: 'job_card', status: 'Submitted', record_date: '2026-10-13', source_record_id: 'job-card-source', payload: { rows: [{ date: '2026-10-13' }] } },
  { ...employee, kind: 'estimates', action: 'estimate', status: 'Submitted', record_date: '2026-10-13', source_record_id: 'estimate-source', payload: { rows: [{ date: '2026-10-13' }] } },
  { ...employee, kind: 'tasks', action: 'task', status: 'Open', record_date: '2026-10-13', source_record_id: 'task-source', payload: { rows: [{ date: '2026-10-13' }] } },
  { employee_name: 'Michelle Reid', kind: 'clock', action: 'clock_in', status: 'Submitted', record_date: '2026-10-14', source_record_id: 'clock-name-only', payload: { row: { Date: '2026-10-14', Start: '08:45' } } },
  { employee_name: 'Alex Smith', kind: 'clock', action: 'clock_in', status: 'Submitted', record_date: '2026-10-15', source_record_id: 'clock-ambiguous-name', payload: { row: { Date: '2026-10-15', Start: '08:45' } } }
];
const context = {
  URLSearchParams,
  window: {
    location: { search: '?linked=1&tab=all&record=estimate-source' },
    GMTCalendarData: calendar,
    GMTPayPeriods: { payMonthKeyForDate(date) { return String(date).slice(0, 7); } },
    GMTPortalApi: { enabled() { return true; }, async history() { throw new Error('Link must use the protected record endpoint'); }, async getRecord(id) { assert.equal(id, 'estimate-source'); return {record:records.find(item => item.source_record_id===id)}; } }
  },
  document: {
    getElementById(id) { return elements[id] || null; },
    querySelectorAll(selector) { return selector === '[data-submission-tab]' ? tabs : []; },
    querySelector(selector) { return selector === '[data-pay-month-list-kicker]' ? kicker : null; },
    addEventListener(name, callback) { if (name === 'DOMContentLoaded') domReady = callback; }
  }
};

vm.runInNewContext(source, context, { filename: 'portal/submissions.js' });
await domReady();
assert.match(elements['submissions-preview'].innerHTML, /Source record ID:<\/strong> estimate-source/, 'linked source preview selects exactly the requested record');
assert.match(elements['submissions-status'].textContent, /linked record/i);
context.window.location.search = '?linked=1&tab=all&record=timesheet-week';
context.window.GMTPortalApi.getRecord = async id => ({record:records.find(item => item.source_record_id === id)});
vm.runInNewContext(source, context, { filename: 'portal/submissions.js' });
await domReady();
assert.match(elements['submissions-preview'].innerHTML, /Source record ID:<\/strong> timesheet-week/, 'timesheet link selects its source record');
context.window.location.search = '?linked=sharepoint&record=sharepoint-item-1';
context.window.GMTPortalApi.taskSharePointTimesheet = async id => ({linked_reference_id:id,record:records.find(item => item.source_record_id === 'timesheet-week')});
vm.runInNewContext(source, context, { filename: 'portal/submissions.js' });
await domReady();
assert.match(elements['submissions-preview'].innerHTML, /Source record ID:<\/strong> timesheet-week/, 'Microsoft 365 linked source opens directly');
context.window.location.search = '?linked=1&tab=all&record=missing';
context.window.GMTPortalApi.getRecord = async () => { throw new Error('Access denied'); };
vm.runInNewContext(source, context, { filename: 'portal/submissions.js' });
await domReady();
assert.match(elements['submissions-status'].textContent, /could not be loaded/);
assert.doesNotMatch(elements['submissions-preview'].innerHTML, /timesheet-week|estimate-source/, 'an unavailable link never displays a different source record');
const notice = element('submissions-admin-timesheet-notice');
notice.children = [];
notice.appendChild = child => notice.children.push(child);
elements[notice.id] = notice;
context.URL = URL;
context.window.location = {search:'?tab=timesheets',href:'https://example.test/portal/submissions.html?tab=timesheets'};
context.document.createElement = () => element('link');
context.document.createTextNode = text => ({textContent:text});
context.window.GMTPortalApi.history = async () => ({records:[records[0]],meta:{is_admin:true,upstream:'flow-permission-not-configured'}});
vm.runInNewContext(source, context, { filename: 'portal/submissions.js' });
await domReady();
assert.equal(notice.hidden,false,'Accounts can see a missing permission even with local timesheets');
const connectLink=notice.children.find(child=>child.href);
assert.equal(new URL(connectLink.href).searchParams.get('connect-history'),'1');
assert.equal(new URL(connectLink.href).searchParams.get('tab'),'timesheets');
assert.match(connectLink.textContent,/Connect Microsoft 365 history/);
notice.children=[];
context.window.GMTPortalApi.history = async () => ({records:[records[0]],meta:{is_admin:false,is_submission_admin:true,upstream:'flow-permission-not-configured'}});
vm.runInNewContext(source, context, { filename: 'portal/submissions.js' });
await domReady();
assert.equal(notice.hidden,false,'submission managers can connect their own history');
assert.ok(notice.children.some(child=>child.href));
notice.children=[];
context.window.GMTPortalApi.history = async () => ({records:[records[0]],meta:{is_admin:false,upstream:'flow-permission-not-configured'}});
vm.runInNewContext(source, context, { filename: 'portal/submissions.js' });
await domReady();
assert.equal(notice.hidden,true,'ordinary staff do not see the Accounts connection notice');
assert.equal(notice.children.length,0);
console.log('Linked submissions: PASS');
