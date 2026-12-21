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
  await page.clock.install({ time: new Date('2026-09-21T12:00:00Z') });
  const html = readFileSync(resolve(root, 'portal/submissions.html'), 'utf8').replace(/<script\b[^>]*><\/script>/g, '');
  await page.route('https://gmt.test/**', (route) => route.fulfill({ status: 200, contentType: route.request().url().includes('/portal/submissions?') ? 'text/html' : 'text/css', body: route.request().url().includes('/portal/submissions?') ? html : '' }));
  await page.goto('https://gmt.test/portal/submissions?record=matthew-local&day=2026-09-03');
  await page.locator('main').evaluate((main) => { main.hidden = false; });
  await page.evaluate(({ notice, queue }) => {
    window.GMT_APP_CONFIG = { timesheetFormSubmitEndpoint: 'https://formsubmit.co/example', formSubmitCc: 'acc.gmtelect@outlook.com' };
    window.fetch = async (_url, options) => {
      window.__receipt = { ...Object.fromEntries(options.body.entries()), referrerPolicy: options.referrerPolicy };
      if (notice === 'transport') throw new Error('network unavailable');
      const result = notice === 'string-reject' ? 'false' : notice === 'string-success' ? 'true' : notice !== 'reject';
      return { ok: notice !== 'http', json: async () => notice === 'empty' ? null : ({ success: result }) };
    };
    window.ensureXlsxLoaded = async () => ({
      utils: { book_new: () => ({ SheetNames: [] }), aoa_to_sheet: (matrix) => ({ matrix }), book_append_sheet: (book, _sheet, name) => book.SheetNames.push(name) },
      write: () => new Uint8Array([1, 2, 3]).buffer
    });
    window.GMTPortalApi = {
      enabled: () => true,
      saveRecord: async (record) => { window.__savedCorrection = record; return { ok: true }; },
      queueAttachments: async (recordId, attachments) => { window.__queuedCorrection = { recordId, attachments }; return { queued: queue !== 'skipped', skipped: queue === 'skipped' }; },
      updateRecord: async () => { throw new Error('Original source records must not be overwritten'); },
      history: async () => ({
        meta: { is_admin: true, can_view_all_timesheets: true, editable_pay_months: ['2026-09', '2026-10'], completion: { employees: [
          { employee_name: 'Matthew', employee_upn: 'matthew@gmt-services.co.uk' },
          { employee_name: 'Ainsley', employee_upn: 'ainsley@gmt-services.co.uk' },
          { employee_name: 'Faith', employee_upn: 'faith.b@gmt-services.co.uk' }
        ] } },
        records: [
          { kind: 'timesheets', source_record_id: 'matthew-local', source: 'portal-d1', employee_name: 'Matthew', employee_upn: 'matthew@gmt-services.co.uk', can_edit: true, start_date: '2026-09-07', updated_at: '2026-09-21T12:00:00Z', payload: { rows: [{ date: '2026-09-03', start: '08:00', finish: '18:00', lunchMinutes: 30 }] } },
          { kind: 'timesheets', source_record_id: 'matthew-upstream', source: 'microsoft-365', employee_name: 'Matthew', employee_upn: 'matthew@gmt-services.co.uk', can_edit: false, start_date: '2026-09-07', updated_at: '2026-09-20T12:00:00Z', payload: { rows: [{ date: '2026-08-31', start: '08:00', finish: '17:00', lunchMinutes: 60 }, { date: '2026-09-01', start: '08:00', finish: '17:45', lunchMinutes: 0 }] } },
          { kind: 'timesheets', source_record_id: 'ainsley-local', source: 'portal-d1', employee_name: 'Ainsley', employee_upn: 'ainsley@gmt-services.co.uk', can_edit: true, start_date: '2026-08-24', updated_at: '2026-09-21T11:00:00Z', payload: { rows: [{ date: '2026-08-24', start: '08:00', finish: '17:00', lunchMinutes: 60 }] } },
          { kind: 'timesheets', source_record_id: 'lidia-upstream', source: 'microsoft-365', employee_name: 'Lidia Alemayoh', employee_upn: '', can_edit: false, updated_at: '2026-09-21T13:00:00Z', payload: { rows: [{ date: '2026-09-14', start: '08:00', finish: '18:00', lunchMinutes: 0 }] } },
          { kind: 'timesheets', source_record_id: 'lidia-local', source: 'portal-d1', employee_name: 'Lidia Alemayoh', employee_upn: 'lidiaa.admin@gmt-services.co.uk', can_edit: true, updated_at: '2026-09-21T12:00:00Z', payload: { rows: [{ date: '2026-09-15', start: '08:00', finish: '17:45', lunchMinutes: 30 }] } },
          { kind: 'timesheets', source_record_id: 'empty-demo-1', source: 'microsoft-365', employee_name: 'Canonical employee month workbook replay 2026-09-17-02', can_edit: false, updated_at: '2026-09-17T01:28:17Z', payload: {} },
          { kind: 'timesheets', source_record_id: 'empty-demo-2', source: 'microsoft-365', employee_name: 'ARCHIVE REAL', can_edit: false, updated_at: '2026-09-16T23:37:51Z', payload: {} }
        ]
      })
    };
  }, { notice: process.env.GMT_TEST_NOTICE || 'success', queue: process.env.GMT_TEST_QUEUE || 'queued' });
  await page.addScriptTag({ path: resolve(root, 'pay-periods.js') });
  await page.addScriptTag({ path: resolve(root, 'timesheet-coverage.js') });
  await page.addScriptTag({ path: resolve(root, 'portal/pay-month-workbook.js') });
  await page.addScriptTag({ path: resolve(root, 'portal/submissions.js') });
  await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
  await page.waitForFunction(() => document.querySelectorAll('[data-sheet-index]').length >= 3);
  assert.match(await page.locator('#submissions-preview h2').textContent(), /Matthew/, 'the requested record opens its combined pay-month sheet');
  assert.equal(await page.locator('[data-sheet-row].is-target-day [data-sheet-field="date"]').inputValue(), '2026-09-03');
  assert.equal(await page.locator('[data-sheet-index]').filter({ hasText: 'Lidia Alemayoh' }).count(), 1, 'the name-only source and unique signed-in mailbox share one pay-month sheet');
  assert.match(await page.locator('[data-sheet-index]').filter({ hasText: 'Lidia Alemayoh' }).innerText(), /lidiaa\.admin@gmt-services\.co\.uk/, 'the merged sheet has the employee address needed to save corrections');
  assert.equal(await page.locator('[data-sheet-index]').filter({ hasText: 'Canonical employee month workbook replay' }).count(), 0);
  assert.equal(await page.locator('[data-sheet-index]').filter({ hasText: 'ARCHIVE REAL' }).count(), 0);
  assert.equal(await page.locator('[data-sheet-index]').filter({ hasText: 'Faith' }).count(), 1, 'Accounts can start an empty roster employee sheet');
  await page.locator('[data-sheet-index]').filter({ hasText: 'Ainsley' }).click();
  assert.match(await page.locator('#submissions-preview .timesheet-paper-meta').innerText(), /2026-09/, 'an August-dated source opens its September pay-month editor');
  await page.locator('#submissions-day').fill('');
  await page.locator('#submissions-day').dispatchEvent('change');
  await page.locator('[data-sheet-index]').filter({ hasText: 'Matthew' }).click();
  const periodDetails = await page.locator('#submissions-preview .timesheet-paper-meta').innerText();
  assert.match(periodDetails, /Cycle start: 2026-08-24/);
  assert.match(periodDetails, /Cycle end: 2026-09-20/);
  assert.match(periodDetails, /Payroll Friday: 2026-09-18/);
  const rows = page.locator('[data-pay-month-edit-form] [data-sheet-row]');
  assert.equal(await rows.count(), 3, 'the actual Date column places all Matthew days in the same pay month');
  assert.match(await page.locator('[data-pay-month-coverage]').innerText(), /3 of 20 scheduled days recorded or explained/);
  for (let i = 0; i < 3; i++) assert.equal(await rows.nth(i).locator('[data-sheet-field="start"]').isEnabled(), true, `row ${i} is editable`);
  assert.equal(await page.getByRole('button', { name: /Add day/i }).count(), 1);
  assert.equal(await rows.first().getByRole('button', { name: /Remove day/i }).count(), 1);
  await rows.first().locator('[data-sheet-field="start"]').fill('07:30');
  await rows.nth(1).getByRole('button', { name: /Remove day/i }).click();
  await page.getByRole('button', { name: /Add day/i }).click();
  const added = page.locator('[data-new-row="true"]');
  assert.equal(await added.count(), 1);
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
  assert.equal(correction.employeeEmail, 'matthew@gmt-services.co.uk');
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
  await page.waitForFunction(() => document.querySelector('#submissions-status')?.textContent.includes('Saved in the portal.'));
  const outcome = await page.locator('#submissions-status').innerText();
  if (process.env.GMT_TEST_QUEUE === 'skipped') assert.match(outcome, /not confirmed as queued/);
  else assert.match(outcome, /filing is not yet confirmed/);
  if (process.env.GMT_TEST_NOTICE && !['success', 'string-success'].includes(process.env.GMT_TEST_NOTICE)) {
    assert.match(outcome, /notification could not be confirmed.*check their inbox/i);
    assert.doesNotMatch(outcome, /Email service accepted/);
  } else assert.match(outcome, /Email service accepted.*delivery is not confirmed/i);
  const queued = await page.evaluate(() => window.__queuedCorrection);
  assert.equal(queued.recordId, correction.recordId);
  assert.deepEqual(queued.attachments.map((attachment) => attachment.fieldName).sort(), ['attachment', 'attachment_csv', 'attachment_record']);
  assert.match(Buffer.from(queued.attachments.find((attachment) => attachment.fieldName === 'attachment_csv').contentBase64, 'base64').toString(), /2026-09-02/);
  const filing = JSON.parse(Buffer.from(queued.attachments.find((attachment) => attachment.fieldName === 'attachment_record').contentBase64, 'base64').toString());
  assert.equal(filing.mode, 'replace-pay-month');
  assert.equal(filing.employeeEmail, 'matthew@gmt-services.co.uk');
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
  assert.equal(receipt.gmt_employee_email, 'matthew@gmt-services.co.uk');
  assert.match(receipt._cc, /matthew@gmt-services.co.uk/);
  assert.match(receipt.summary, /2026-08-31: 07:30–17:00, 60 minute break/);
  assert.equal(receipt.referrerPolicy, 'strict-origin-when-cross-origin');
  await page.addScriptTag({ path: resolve(root, 'portal/calendar-data.js') });
  await page.evaluate(async () => {
    const prior = await window.GMTPortalApi.history();
    const saved = window.__savedCorrection;
    const projection = { kind: 'timesheets', action: saved.action, source_record_id: saved.recordId, source: 'portal-d1', employee_name: saved.employeeName, employee_upn: saved.employeeEmail, updated_at: saved.updatedAt, can_edit: true, payload: saved.payload };
    window.GMTPortalApi.history = async () => ({ meta: prior.meta, records: [...prior.records, projection] });
    window.__calendarDates = window.GMTCalendarData.recordsToEvents([...prior.records, projection], { employees: prior.meta.completion.employees })
      .filter((event) => event.title === 'Matthew').map((event) => event.date).sort();
  });
  assert.deepEqual(await page.evaluate(() => window.__calendarDates), ['2026-08-31', '2026-09-02', '2026-09-03']);
  await page.locator('#submissions-refresh').click();
  await page.locator('[data-sheet-index]').filter({ hasText: 'Matthew' }).click();
  assert.equal(await page.locator('[data-pay-month-edit-form] [data-sheet-row]').count(), 3);
} finally {
  await browser.close();
}
