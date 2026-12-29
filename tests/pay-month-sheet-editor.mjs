import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });

try {
  const page = await browser.newPage();
  const html = readFileSync(resolve(root, 'portal/submissions.html'), 'utf8').replace(/<script\b[^>]*><\/script>/g, '');
  await page.route('https://gmt.test/**', (route) => route.fulfill({ status: 200, contentType: route.request().url().includes('/portal/submissions?') ? 'text/html' : 'text/css', body: route.request().url().includes('/portal/submissions?') ? html : '' }));
  await page.goto('https://gmt.test/portal/submissions?record=casey-local&day=2026-09-03');
  await page.locator('main').evaluate((main) => { main.hidden = false; });
  await page.evaluate(() => {
    window.GMT_APP_CONFIG = { timesheetFormSubmitEndpoint: 'https://formsubmit.co/example', formSubmitCc: 'review@example.test' };
    window.fetch = async (_url, options) => { window.__receipt = { ...Object.fromEntries(options.body.entries()), referrerPolicy: options.referrerPolicy }; return { ok: true, json: async () => ({ success: true }) }; };
    window.ensureXlsxLoaded = async () => ({
      utils: { book_new: () => ({ SheetNames: [] }), aoa_to_sheet: (matrix) => ({ matrix }), book_append_sheet: (book, _sheet, name) => book.SheetNames.push(name) },
      write: () => new Uint8Array([1, 2, 3]).buffer
    });
    window.GMTPortalApi = {
      enabled: () => true,
      saveRecord: async (record) => { window.__savedCorrection = record; return { ok: true }; },
      queueAttachments: async (recordId, attachments) => { window.__queuedCorrection = { recordId, attachments }; return { queued: true, recordId, providerStatus: 'queued' }; },
      updateRecord: async () => { throw new Error('Original source records must not be overwritten'); },
      history: async () => ({
        meta: { is_admin: true, reviewed_change_notices:window.__managedNotice===true, can_view_all_timesheets: true, timesheet_revision_consistent: true, timesheet_owner_revisions: {'casey@example.test':0}, editable_pay_months: ['2026-09', '2026-10'], completion: { employees: [
          { employee_name: 'Casey', employee_upn: 'casey@example.test' },
          { employee_name: 'Avery', employee_upn: 'avery@example.test' },
          { employee_name: 'Alex', employee_upn: 'alex.b@example.test' }
        ] } },
        records: [
          { kind: 'timesheets', source_record_id: 'casey-local', source: 'portal-d1', employee_name: 'Casey', employee_upn: 'casey@example.test', can_edit: true, start_date: '2026-09-07', updated_at: '2026-09-21T12:00:00Z', payload: { rows: [{ date: '2026-09-03', start: '08:00', finish: '18:00', lunchMinutes: 30 }] } },
          { kind: 'timesheets', source_record_id: 'casey-upstream', source: 'microsoft-365', employee_name: 'Casey', employee_upn: 'casey@example.test', can_edit: false, start_date: '2026-09-07', updated_at: '2026-09-20T12:00:00Z', payload: { rows: [{ date: '2026-08-31', start: '08:00', finish: '17:00', lunchMinutes: 60 }, { date: '2026-09-01', start: '08:00', finish: '17:45', lunchMinutes: 0 }] } },
          { kind: 'timesheets', source_record_id: 'avery-local', source: 'portal-d1', employee_name: 'Avery', employee_upn: 'avery@example.test', can_edit: true, start_date: '2026-08-24', updated_at: '2026-09-21T11:00:00Z', payload: { rows: [{ date: '2026-08-24', start: '08:00', finish: '17:00', lunchMinutes: 60 }] } },
          { kind: 'timesheets', source_record_id: 'morgan-upstream', source: 'microsoft-365', employee_name: 'Morgan Sample', employee_upn: '', can_edit: false, updated_at: '2026-09-21T13:00:00Z', payload: { rows: [{ date: '2026-09-14', start: '08:00', finish: '18:00', lunchMinutes: 0 }] } },
          { kind: 'timesheets', source_record_id: 'morgan-local', source: 'portal-d1', employee_name: 'Morgan Sample', employee_upn: 'morgan.admin@example.test', can_edit: true, updated_at: '2026-09-21T12:00:00Z', payload: { rows: [{ date: '2026-09-15', start: '08:00', finish: '17:45', lunchMinutes: 30 }] } },
          { kind: 'timesheets', source_record_id: 'empty-demo-1', source: 'microsoft-365', employee_name: 'Canonical employee month workbook replay 2026-09-17-02', can_edit: false, updated_at: '2026-09-17T01:28:17Z', payload: {} },
          { kind: 'timesheets', source_record_id: 'empty-demo-2', source: 'microsoft-365', employee_name: 'ARCHIVE REAL', can_edit: false, updated_at: '2026-09-16T23:37:51Z', payload: {} }
        ]
      })
    };
  });
  await page.addScriptTag({ path: resolve(root, 'pay-periods.js') });
  await page.addScriptTag({ path: resolve(root, 'timesheet-coverage.js') });
  await page.addScriptTag({ path: resolve(root, 'portal/pay-month-workbook.js') });
  await page.addScriptTag({ path: resolve(root, 'portal/submissions.js') });
  await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
  await page.waitForFunction(() => document.querySelectorAll('[data-sheet-index]').length >= 3);
  assert.match(await page.locator('#submissions-preview h2').textContent(), /Casey/, 'the requested record opens its combined pay-month sheet');
  assert.equal(await page.locator('[data-sheet-row].is-target-day [data-sheet-field="date"]').inputValue(), '2026-09-03');
  assert.equal(await page.locator('[data-sheet-index]').filter({ hasText: 'Morgan Sample' }).count(), 1, 'the name-only source and unique signed-in mailbox share one pay-month sheet');
  assert.match(await page.locator('[data-sheet-index]').filter({ hasText: 'Morgan Sample' }).innerText(), /morgan\.admin@example\.test/, 'the merged sheet has the employee address needed to save corrections');
  assert.equal(await page.locator('[data-sheet-index]').filter({ hasText: 'Canonical employee month workbook replay' }).count(), 0);
  assert.equal(await page.locator('[data-sheet-index]').filter({ hasText: 'ARCHIVE REAL' }).count(), 0);
  assert.equal(await page.locator('[data-sheet-index]').filter({ hasText: 'Alex' }).count(), 1, 'Accounts can start an empty roster employee sheet');
  await page.locator('[data-sheet-index]').filter({ hasText: 'Avery' }).click();
  assert.match(await page.locator('#submissions-preview .timesheet-paper-meta').innerText(), /Pay month: 2026-09/, 'an August-dated source opens in its September pay-month editor');
  await page.locator('#submissions-day').fill('');
  await page.locator('#submissions-day').dispatchEvent('change');
  await page.locator('[data-sheet-index]').filter({ hasText: 'Casey' }).click();
  const periodDetails = await page.locator('#submissions-preview .timesheet-paper-meta').innerText();
  assert.match(periodDetails, /Cycle start: 2026-08-24/);
  assert.match(periodDetails, /Cycle end: 2026-09-20/);
  assert.match(periodDetails, /Payroll Friday: 2026-09-18/);
  const rows = page.locator('[data-pay-month-edit-form] [data-sheet-row]');
  assert.equal(await rows.count(), 3, 'the actual Date column places all Casey days in the same pay month');
  assert.match(await page.locator('[data-pay-month-coverage]').innerText(), /3 of 20 scheduled days recorded or explained/);
  for (let i = 0; i < 3; i++) assert.equal(await rows.nth(i).locator('[data-sheet-field="start"]').isEnabled(), true, `row ${i} is editable`);
  assert.equal(await page.getByRole('button', { name: /Add day/i }).count(), 1);
  assert.equal(await rows.first().getByRole('button', { name: /Remove day/i }).count(), 1);
  await rows.first().locator('[data-sheet-field="start"]').fill('07:30');
  await rows.nth(1).getByRole('button', { name: /Remove day/i }).click();
  await page.getByRole('button', { name: /Add day/i }).click();
  const added = page.locator('[data-new-row="true"]');
  assert.equal(await added.count(), 1);
  assert.equal(await added.locator('[data-sheet-field="start"]').inputValue(), '09:00', 'a new manual day starts at 9am');
  const newStart = added.locator('[data-sheet-field="start"]');
  const newAbsence = added.locator('[data-sheet-field="absence"]');
  await newAbsence.selectOption('Holiday');
  assert.equal(await newStart.inputValue(), '', 'holiday has no suggested worked start');
  await newAbsence.selectOption('NA');
  assert.equal(await newStart.inputValue(), '09:00');
  await newStart.fill('09:15');
  await newAbsence.selectOption('Holiday');
  assert.equal(await newStart.inputValue(), '09:15', 'preserve an explicitly entered time');
  await newAbsence.selectOption('NA');
  await added.locator('[data-sheet-field="date"]').fill('2026-09-02');
  await added.locator('[data-sheet-field="start"]').fill('08:00');
  await added.locator('[data-sheet-field="finish"]').fill('17:00');
  await added.locator('[data-sheet-field="break"]').fill('120');
  const unpaidRow = rows.nth(2);
  await unpaidRow.locator('[data-sheet-field="absence"]').selectOption('Un-Paid');
  assert.equal(await unpaidRow.locator('.pay-month-row-hours').textContent(), '0h', 'the protected editor preview must zero an unpaid day even when clock times are present');
  await page.getByRole('button', { name: /Save changes/i }).click();
  await page.waitForFunction(() => Boolean(window.__savedCorrection));
  const correction = await page.evaluate(() => window.__savedCorrection);
  assert.equal(correction.employeeEmail, 'casey@example.test');
  assert.equal(correction.action, 'pay_month_correction');
  assert.equal(correction.payload.payMonth, '2026-09');
  assert.deepEqual(correction.payload.deletedDays, ['2026-09-01']);
  assert.deepEqual(correction.payload.rows.map((row) => row.date).sort(), ['2026-08-31', '2026-09-02', '2026-09-03']);
  const correctedUnpaid = correction.payload.rows.find((row) => row.date === '2026-09-03');
  assert.equal(correctedUnpaid.absenceStatus, 'Un-Paid');
  assert.equal(correctedUnpaid.workedMinutes, 0, 'the protected correction record must persist zero worked minutes');
  assert.equal(correctedUnpaid.workedHours, 0, 'the protected correction record must persist zero worked hours');
  assert.equal(correctedUnpaid.basicHours, 0);
  assert.equal(correctedUnpaid.ot15Hours, 0);
  assert.equal(correctedUnpaid.ot20Hours, 0);
  await page.waitForFunction(() => Boolean(window.__queuedCorrection && window.__receipt));
  const queued = await page.evaluate(() => window.__queuedCorrection);
  assert.equal(queued.recordId, correction.recordId);
  assert.deepEqual(queued.attachments.map((attachment) => attachment.fieldName).sort(), ['attachment', 'attachment_csv', 'attachment_record']);
  assert.match(Buffer.from(queued.attachments.find((attachment) => attachment.fieldName === 'attachment_csv').contentBase64, 'base64').toString(), /2026-09-02/);
  const filing = JSON.parse(Buffer.from(queued.attachments.find((attachment) => attachment.fieldName === 'attachment_record').contentBase64, 'base64').toString());
  assert.equal(filing.mode, 'replace-pay-month');
  assert.equal(filing.employeeEmail, 'casey@example.test');
  assert.equal(filing.payMonth, '2026-09');
  assert.equal(filing.cycleStart, '2026-08-24');
  assert.equal(filing.cycleEnd, '2026-09-20');
  assert.equal(filing.payrollFriday, '2026-09-18');
  assert.equal(filing.weekEnd, '2026-09-20', 'weekEnd on the month snapshot denotes the cycle end');
  assert.deepEqual(filing.rows.map((row) => row.date), ['2026-08-31', '2026-09-02', '2026-09-03']);
  assert.deepEqual(filing.deletedDays, ['2026-09-01']);
  assert.equal(filing.rows.find((row) => row.date === '2026-09-02').breakMinutes, 120);
  assert.equal(filing.rows.find((row) => row.date === '2026-09-03').totalMinutes, 0, 'the correction export must carry zero for the unpaid day');
  assert.equal(filing.rows.find((row) => row.date === '2026-09-03').workedHours, 0);
  const receipt = await page.evaluate(() => window.__receipt);
  assert.equal(receipt.gmt_employee_email, 'casey@example.test');
  assert.match(receipt._cc, /casey@example.test/);
  assert.match(receipt.summary, /2026-08-31: 07:30–17:00, 60 minute break/);
  assert.equal(receipt.referrerPolicy, 'strict-origin-when-cross-origin');
  assert.equal(receipt.gmt_edited_at, correction.payload.editedAt);
  await page.waitForFunction(() => document.querySelector('#submissions-status')?.textContent.includes('Inbox delivery is not verified'));
  assert.match(await page.locator('#submissions-status').innerText(), /Saved in the portal.*queued.*Filing is not yet confirmed.*accepted/);
  await page.addScriptTag({ path: resolve(root, 'portal/calendar-data.js') });
  await page.evaluate(async () => {
    const prior = await window.GMTPortalApi.history();
    const saved = window.__savedCorrection;
    const projection = { kind: 'timesheets', action: saved.action, source_record_id: saved.recordId, source: 'portal-d1', employee_name: saved.employeeName, employee_upn: saved.employeeEmail, updated_at: saved.updatedAt, can_edit: true, payload: saved.payload };
    window.GMTPortalApi.history = async () => ({ meta: {...prior.meta,reviewed_change_notices:window.__managedNotice===true}, records: [...prior.records, projection] });
    window.__calendarDates = window.GMTCalendarData.recordsToEvents([...prior.records, projection], { employees: prior.meta.completion.employees })
      .filter((event) => event.title === 'Casey').map((event) => event.date).sort();
  });
  assert.deepEqual(await page.evaluate(() => window.__calendarDates), ['2026-08-31', '2026-09-02', '2026-09-03']);
  await page.locator('#submissions-refresh').click();
  await page.locator('[data-sheet-index]').filter({ hasText: 'Casey' }).click();
  assert.equal(await page.locator('[data-pay-month-edit-form] [data-sheet-row]').count(), 3);
  const held=['queue-error','missing-status','provider-hold','skipped','wrong-record','unknown','review','registered','lost-registration'];
  for (const scenario of ['transport', 'empty', 'invalid-json', 'reject', 'http', 'string-success', ...held]) {
    await page.evaluate(scenario => {
      window.__calls = [];
      window.GMTPortalApi.saveRecord = async input => {
        window.__calls.push('save');
        if((input.noticeProtocol==='reviewed-v1')!==!!window.__managedNotice)throw Error('unexpected notice protocol');
        if(scenario==='registered')return {ok:true,changeNotice:'awaiting-review'};
        if(scenario==='lost-registration')return {ok:true,changeNotice:'unconfirmed'};
        return {ok:true};
      };
      window.GMTPortalApi.queueAttachments = async recordId => {
        window.__calls.push('queue');
        window.__managedNotice=['review','registered','lost-registration'].includes(scenario);
        if (scenario==='queue-error') throw new Error('Queue outcome unknown');
        if (scenario==='missing-status') return {queued:true,recordId};
        if (scenario==='provider-hold') return {queued:true,recordId,providerStatus:'awaiting-provider'};
        if (scenario==='skipped') return {queued:true,recordId,providerStatus:'queued',skipped:true};
        if (scenario==='wrong-record') return {queued:true,recordId:'different',providerStatus:'queued'};
        if (scenario==='unknown') return {queued:true,recordId,providerStatus:'unrecognized'};
        return {queued:true, recordId, providerStatus:scenario === 'review' ? 'awaiting-source-review' : 'queued'};
      };
      window.fetch = async () => {
        window.__calls.push('email');
        if (scenario === 'transport') throw new Error('lost response');
        return {ok:scenario !== 'http', json:async () => {
          if (scenario === 'invalid-json') throw new Error('invalid response');
          return scenario === 'empty' ? null : {success:scenario === 'reject' ? 'false' : 'true'};
        }};
      };
      document.querySelector('#submissions-status').textContent = '';
    }, scenario);
    await rows.first().locator('[data-sheet-field="start"]').fill('07:45');
    await page.getByRole('button', { name: /Save changes/i }).click();
    await page.waitForFunction(() => document.querySelector('#submissions-status')?.textContent.includes('Saved in the portal.'), null, {timeout:5000});
    const outcome = await page.locator('#submissions-status').innerText();
    assert.deepEqual(await page.evaluate(() => window.__calls), held.includes(scenario) ? ['save','queue'] : ['save','queue','email'], scenario);
    if (scenario === 'registered') assert.match(outcome, /No confirmation has been sent/i);
    else if (scenario === 'lost-registration') assert.match(outcome, /Notification setup could not be confirmed/i);
    else if (scenario === 'review') assert.match(outcome, /independent source review.*no confirmation has been sent/i);
    else if (held.includes(scenario)) {
      assert.match(outcome, /No confirmation has been sent/i, scenario);
      assert.doesNotMatch(outcome,/email service accepted|workbook filed/i,scenario);
    }
    else if (scenario === 'string-success') assert.match(outcome, /email service accepted/i);
    else {
      assert.match(outcome, /queued.*Email acceptance is unconfirmed.*check this correction/i, scenario);
      assert.doesNotMatch(outcome, /retry notification|email service accepted/i);
    }
  }
} finally {
  await browser.close();
}
