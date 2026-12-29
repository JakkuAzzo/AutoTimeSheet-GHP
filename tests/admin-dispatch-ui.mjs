import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ headless: true, ...(existsSync(chromePath) ? { executablePath: chromePath } : {}) });

try {
  const page = await browser.newPage({ acceptDownloads: true });
  await page.setContent('<main><p id="submissions-status"></p><button id="submissions-refresh"></button><button id="submissions-delivery-trigger" hidden>Correction delivery status</button><dialog id="submissions-delivery-dialog"><button type="button" data-delivery-close>Close</button><div id="submissions-delivery-details"></div></dialog><select id="submissions-pay-month"><option value=""></option></select><div id="submissions-employee-filter"><select id="submissions-employee"><option value=""></option></select></div><div id="pay-month-list-title"></div><div id="pay-month-list-count"></div><p data-pay-month-list-kicker></p><div id="submissions-list"></div><button data-download-sheet-group="engineer" hidden>Download Engineer.zip</button><button data-download-sheet-group="accounts" hidden>Download Accounts.zip</button><button data-download-sheet-group="contractor" hidden>Download Contractor.zip</button><span id="download-team-sheets-status"></span><article id="submissions-preview"></article></main>');
  await page.addStyleTag({ path: resolve(root, 'portal.css') });
  await page.evaluate(() => {
    window.testAdmin = false;
    window.dispatchCalls = 0;
    window.statusCalls = 0;
    window.historyCalls = 0;
    window.GMTPortalApi = {
      enabled: () => true,
      history: async () => {
        window.historyCalls += 1;
        return { records: [
          { record_id: 'waiting', kind: 'timesheets', employee_name: 'Michelle', employee_upn: 'michelle@gmt-services.co.uk', record_date: '2026-09-07', payload: { rows: [{ date: '2026-09-07', start: '08:00', finish: '17:00', breakMinutes: 0 }] }, dispatch: { status: 'queued', attempts: 0, queued_at: '2026-09-28T10:00:00Z', error: '' } },
          { record_id: 'failed', kind: 'timesheets', employee_name: 'Simon', employee_upn: 'simon@gmt-services.co.uk', record_date: '2026-09-08', payload: { rows: [{ date: '2026-09-08', start: '08:00', finish: '17:00', breakMinutes: 0 }] }, dispatch: { status: 'failed', attempts: 2, queued_at: '2026-09-28T09:00:00Z', error: 'Workbook route not certified' } },
          { record_id: 'sent', kind: 'timesheets', employee_name: 'Ainsley', employee_upn: 'ainsley@gmt-services.co.uk', record_date: '2026-09-09', payload: { rows: [{ date: '2026-09-09', start: '08:00', finish: '17:00', breakMinutes: 0 }] }, dispatch: { status: 'sent', attempts: 1, sent_at: '2026-09-28T08:00:00Z', error: '' } },
          { record_id: 'contractor', kind: 'timesheets', employee_name: 'Djamel', employee_upn: 'djamel@gmt-contractors.example', record_date: '2026-09-10', payload: { rows: [{ date: '2026-09-10', start: '08:00', finish: '17:00', breakMinutes: 0 }] }, dispatch: { status: 'sent', attempts: 1, sent_at: '2026-09-28T07:00:00Z', error: '' } }
        ], meta: { is_admin: window.testAdmin, editable_pay_months: window.GMTPayPeriods.editablePayMonthKeys((function () { var parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()); var part = function (type) { return parts.find(function (entry) { return entry.type === type; }).value; }; return part('year') + '-' + part('month') + '-' + part('day'); })()) } };
      },
      correctionQueueStatus: async () => {
        window.statusCalls += 1;
        return {
          providerStatus: window.queueProviderStatus || 'awaiting-workbook-route',
          counts: { queued: 1, sending: 0, failed: 1, sent: 1, skipped: 0, uncertain: 1 },
          records: [
            { recordId: 'gmt-correction-michelle-20260907', employeeName: 'Michelle', date: '2026-09-07', status: 'queued', attempts: 0 },
            { recordId: 'gmt-correction-simon-20260908', employeeName: 'Simon', date: '2026-09-08', status: 'failed', attempts: 2, error: 'Workbook route not certified' },
            { employeeName: 'Test Sender', date: '2026-09-09', status: 'sent', attempts: 1 },
            { recordId: 'synthetic-uncertain', employeeName: 'Test Employee', date: '2026-09-10', status: 'uncertain', attempts: 1, workbookWriteHold: true, error: 'Email handoff outcome is uncertain; reconcile before retrying.',deliveryReceipt:{flowRunId:'fixture-run',runStartedAt:'2026-09-10T10:00:00Z',workbookId:'fixture-workbook',generation:'a'.repeat(64),events:{}} }
          ]
        };
      },
      dispatchCorrections: async () => {
        window.dispatchCalls += 1;
        return window.dispatchCalls === 1
          ? { sent: 3, failed: 0, skipped: 0 }
          : { status: 'rate-limited', failed: 1, deferred: 2, retryAt: '2026-09-27T16:30:00.000Z' };
      }
    };
  });
  await page.addScriptTag({ path: resolve(root, 'pay-periods.js') });
  await page.addScriptTag({ path: resolve(root, 'portal/pay-month-workbook.js') });
  await page.addScriptTag({ path: resolve(root, 'portal/zip-store.js') });
  await page.evaluate(() => {
    window.XLSX = {
      utils: {
        book_new: () => ({ entries: [] }),
        aoa_to_sheet: matrix => ({ matrix }),
        book_append_sheet: (workbook, sheet, name) => workbook.entries.push({ name, matrix: sheet.matrix }),
        encode_cell: cell => String.fromCharCode(65 + cell.c) + (cell.r + 1)
      },
      write: workbook => new TextEncoder().encode(JSON.stringify(workbook.entries))
    };
    window.ensureXlsxLoaded = async () => window.XLSX;
  });
  await page.addScriptTag({ path: resolve(root, 'portal/submissions.js') });
  await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
  await page.waitForFunction(() => document.querySelector('#submissions-status').textContent.includes('4 authorised records loaded'));
  assert.equal(await page.locator('#submissions-delivery-trigger').isVisible(), false, 'staff cannot see Accounts queue status');
  await page.evaluate(() => { window.testAdmin = true; });
  await page.locator('#submissions-refresh').click();
  await page.waitForFunction(() => document.querySelector('#submissions-delivery-trigger').hidden === false);
  assert.equal(await page.locator('#submissions-delivery-trigger').isVisible(), true);
  assert.match(await page.locator('#submissions-delivery-trigger').innerText(), /1 queued.*1 failed/i);
  assert.equal(await page.locator('#submissions-pay-month option[value="2026-09"]').innerText(), 'September 2026');
  const monthLabels = await page.locator('#submissions-pay-month option').evaluateAll(options => options.map(option => ({ key: option.value, label: option.textContent })));
  const currentKey = await page.evaluate(() => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const part = type => parts.find(entry => entry.type === type).value;
    return window.GMTPayPeriods.payMonthKeyForDate(`${part('year')}-${part('month')}-${part('day')}`);
  });
  const currentLabel = monthLabels.find(option => option.key === currentKey);
  assert.ok(currentLabel && currentLabel.label.startsWith('Current - '), 'the actual active pay month is marked current');
  const previousKey = await page.evaluate(key => window.GMTPayPeriods.previousPayMonthKey(key), currentKey);
  const previousLabel = monthLabels.find(option => option.key === previousKey);
  assert.ok(previousLabel && !previousLabel.label.startsWith('Current - '), 'the previous pay month is not marked current');
  await page.locator('#submissions-delivery-trigger').click();
  await page.waitForFunction(() => window.statusCalls === 1);
  assert.equal(await page.locator('#submissions-delivery-dialog').isVisible(), true);
  assert.match(await page.locator('#submissions-delivery-trigger').innerText(), /1 needs review/i, 'Accounts sees uncertain handoffs in the status indicator');
  const uncertain = page.locator('.submissions-delivery-item').filter({hasText:'Test Employee'});
  assert.match(await uncertain.innerText(), /Needs review/);
  assert.match(await uncertain.innerText(), /reconcile before retrying/i);
  assert.match(await uncertain.innerText(), /Timesheet edits are on hold while this workbook delivery finishes or is reviewed/i);
  assert.match(await uncertain.innerText(), /Run ID:\s*fixture-run/);
  assert.match(await uncertain.innerText(), /Workbook ID:\s*fixture-workbook/);
  assert.match(await uncertain.innerText(), /Source generation:\s*a{64}/);
  assert.match(await page.locator('#submissions-delivery-details').innerText(), /Michelle/);
  assert.match(await page.locator('#submissions-delivery-details').innerText(), /Simon/);
  assert.match(await page.locator('#submissions-delivery-details').innerText(), /gmt-correction-simon-20260908/, 'Accounts can reconcile each queue state to its exact source record ID');
  assert.match(await page.locator('#submissions-delivery-details').innerText(), /Source record ID unavailable; this item cannot be reconciled/, 'a queue item without an authoritative ID is clearly held from reconciliation');
  assert.match(await page.locator('#submissions-delivery-details').innerText(), /Workbook route not certified/);
  assert.match(await page.locator('#submissions-delivery-details').innerText(), /Email acceptance is shown separately from the Power Automate and workbook receipts below/i);
  assert.equal(await page.evaluate(() => window.dispatchCalls), 0, 'opening status never retries or sends corrections');
  assert.equal(await page.evaluate(() => window.statusCalls), 1, 'opening the status dialog makes one read-only status request');
  await page.locator('[data-delivery-close]').click();
  assert.equal(await page.locator('#submissions-delivery-dialog').isVisible(), false);
  await page.evaluate(() => { window.queueProviderStatus='awaiting-source-review'; });
  await page.locator('#submissions-delivery-trigger').click();
  await page.waitForFunction(() => window.statusCalls === 2);
  assert.match(await page.locator('#submissions-delivery-details').innerText(), /held until their source records have been reviewed/i);
  await page.locator('[data-delivery-close]').click();
  await page.evaluate(()=>{
    window.noticeCalls=[];
    const id='11111111-1111-4111-8111-111111111111';
    window.GMTPortalApi.sendCorrectionNotice=async (noticeId,attempts)=>{
      window.noticeCalls.push([noticeId,attempts]);
      return {state:'accepted'};
    };
    window.GMTPortalApi.correctionQueueStatus=async()=>({
      providerStatus:'awaiting-source-review',counts:{queued:3},
      records:[
        {recordId:'sample-a',employeeName:'Employee A',status:'queued',changeNotice:window.noticeCalls.length?
          {state:'accepted',attempts:2}:{state:'rejected',attempts:1,id}},
        {recordId:'sample-b',employeeName:'Employee B',status:'queued',changeNotice:{state:'uncertain',attempts:1,id}},
        {recordId:'sample-c',employeeName:'Employee C',status:'queued',action:'pay_month_correction'}
      ]
    });
  });
  await page.locator('#submissions-delivery-trigger').click();
  const noticeButton=page.getByRole('button',{name:'Retry notification'});
  await noticeButton.waitFor();
  assert.equal(await page.locator('[data-notice-id]').count(),1);
  assert.deepEqual(await page.evaluate(()=>window.noticeCalls),[]);
  await noticeButton.evaluate(el=>{el.click();el.click()});
  await page.waitForFunction(()=>document.querySelector('#submissions-delivery-details')?.textContent.includes('Inbox delivery is unverified.'));
  assert.deepEqual(await page.evaluate(()=>window.noticeCalls),[['11111111-1111-4111-8111-111111111111',1]]);
  assert.equal(await page.locator('[data-notice-id]').count(),0);
  assert.equal(await page.evaluate(()=>window.dispatchCalls),0);
  await page.locator('[data-delivery-close]').click();
  await page.evaluate(()=>{
    window.manualCalls=[];
    window.GMTPortalApi.sendCorrectionNotice=async (...args)=>{
      window.manualCalls.push(args);
      return {state:'accepted'};
    };
    window.GMTPortalApi.correctionQueueStatus=async()=>({
      providerStatus:'awaiting-source-review',counts:{queued:2,sent:1},
      records:[
        {recordId:'manual',employeeName:'Manual sample',status:'queued',changeNotice:window.manualCalls.length?
          {state:'accepted',attempts:1}:{manual:true,state:'ready',attempts:0,id:'22222222-2222-4222-8222-222222222222',review:'c'.repeat(64)}},
        {recordId:'same-editor',employeeName:'Other sample',status:'queued',changeNotice:{manual:true,state:'ready',attempts:0}},
        {recordId:'sent',employeeName:'Handoff sample',status:'sent',action:'pay_month_correction'}
      ]
    });
  });
  await page.locator('#submissions-delivery-trigger').click();
  await page.waitForFunction(()=>document.querySelector('#submissions-delivery-details')?.textContent.includes('Manual sample'),null,{timeout:3000});
  assert.match(await page.locator('.submissions-delivery-item').filter({hasText:'Handoff sample'}).innerText(),/Workbook handoff accepted/);
  const manualButton=page.locator('[data-notice-id]');
  assert.equal(await manualButton.count(),1);
  assert.equal(await manualButton.isDisabled(),true);
  await page.locator('[data-manual-review]').check();
  assert.equal(await manualButton.isEnabled(),true);
  await manualButton.evaluate(el=>{el.click();el.click()});
  await page.waitForFunction(()=>window.manualCalls.length===1);
  assert.deepEqual(await page.evaluate(()=>window.manualCalls),[['22222222-2222-4222-8222-222222222222',0,'c'.repeat(64)]]);
  assert.equal(await page.evaluate(()=>window.dispatchCalls),0);
  await page.locator('[data-delivery-close]').click();
  for (const [group, expectedNames] of [['engineer', ['Simon', 'Ainsley']], ['accounts', ['Michelle']], ['contractor', ['Djamel']]]) {
    const downloadPromise = page.waitForEvent('download');
    await page.locator('[data-download-sheet-group="' + group + '"]').click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), group[0].toUpperCase() + group.slice(1) + '.zip');
    const folder = mkdtempSync(join(tmpdir(), 'gmt-' + group + '-sheets-ui-'));
    try {
      const archivePath = join(folder, download.suggestedFilename());
      await download.saveAs(archivePath);
      const listing = execFileSync('unzip', ['-Z1', archivePath], { encoding: 'utf8' }).trim().split('\n');
      assert.equal(listing.length, expectedNames.length, 'the ZIP contains only authorised sheets for its team');
      for (const name of expectedNames) assert.ok(listing.some(fileName => fileName.includes(name)));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}

console.log('PASS: correction status is Accounts-only and read-only, pay-month labels are clear, and authorised sheets download in separate team ZIPs.');
