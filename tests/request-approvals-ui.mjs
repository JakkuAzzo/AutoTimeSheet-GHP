import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ headless: true, ...(existsSync(chromePath) ? { executablePath: chromePath } : {}) });
try {
  for (const scenario of ['employee', 'disabled', 'incomplete', 'unclassified', 'enabled', 'reviewer', 'polling']) {
    const page = await browser.newPage();
    await page.setContent('<section data-request-approval-queue hidden><p data-request-approval-status></p><div data-request-approval-list></div><button data-request-approval-more hidden>More</button><button data-request-approval-refresh>Refresh</button></section>');
    await page.evaluate((scenario) => {
      window.__decisions = [];
      window.__loads = [];
      window.setInterval = fn => { window.__refreshTick = fn; return 1; };
      window.GMTPortalApi = {
        access: async () => ({ isAdmin: ['disabled','enabled','incomplete','unclassified','polling'].includes(scenario), canReviewRequests: scenario === 'reviewer' }),
        requestApprovals: async cursor => {
          window.__loads.push(cursor);
          return { decisionsEnabled: scenario !== 'disabled', nextCursor: cursor ? null : { updatedAt:'2026-01-01', recordId:'calendar-1' },
            requests: [{ recordId: cursor ? 'calendar-2' : 'calendar-1', kind:'calendar', classification: scenario === 'unclassified' ? 'unclassified' : 'time_off', title: cursor ? 'Other leave' : '<Leave>', employeeName: 'Test person', date: '2099-01-01', notes: '<script>bad()</script>', updatedAt: '2026-01-01T00:00:00.000Z', version: 'a'.repeat(64), incomplete: scenario === 'incomplete' }] };
        },
        decideRequest: async (id, body) => { window.__decisions.push({ id, body }); if (window.__decisions.length === 1) throw new Error('Response unavailable'); return { ok:true, status:'Approved', calendarSync:'not-configured' }; }
      };
    }, scenario);
    await page.addScriptTag({ path:fileURLToPath(new URL('../portal/request-approvals.js', import.meta.url)) });
    if (scenario === 'employee') {
      await page.waitForTimeout(20);
      assert.equal(await page.locator('[data-request-approval-queue]').isHidden(), true);
      assert.deepEqual(await page.evaluate(() => window.__loads), []);
    } else {
      await page.locator('[data-request-card]').first().waitFor();
      assert.equal(await page.locator('[data-request-approval-list] script').count(), 0, 'record text is escaped');
      assert.match(await page.locator('[data-request-approval-list]').innerText(), /<Leave>/);
      if (scenario === 'disabled') {
        assert.match(await page.locator('[data-request-approval-status]').innerText(), /not connected/i);
        assert.equal(await page.locator('[data-request-decision]').count(), 0);
      } else if (scenario === 'incomplete') {
        assert.match(await page.locator('[data-request-approval-list]').innerText(), /cannot be fully displayed/i);
        assert.equal(await page.locator('[data-request-decision]').count(), 0);
      } else if (scenario === 'polling') {
        await page.locator('[data-request-note]').first().fill('Unfinished');
        await page.locator('[data-request-note]').first().blur();
        await page.evaluate(() => window.__refreshTick());
        assert.equal(await page.evaluate(() => window.__loads.length), 1, 'automatic refresh does not disrupt an unfinished note');
        await page.locator('[data-request-note]').first().fill('');
        await page.locator('[data-request-note]').first().blur();
        await page.evaluate(() => window.__refreshTick());
        await page.waitForFunction(() => window.__loads.length === 2);
      } else {
        assert.match(await page.locator('[data-request-approval-status]').innerText(), /Outlook calendar publication is not connected/i);
        await page.locator('[data-request-note]').first().fill('Keep this draft');
        await page.locator('[data-request-approval-more]').click();
        assert.equal(await page.locator('[data-request-note]').first().inputValue(), 'Keep this draft', 'loading another page preserves an unfinished note');
        await page.locator('[data-request-approval-refresh]').click();
        await page.waitForFunction(() => window.__loads.length === 3);
        assert.equal(await page.locator('[data-request-note]').first().inputValue(), 'Keep this draft', 'refresh preserves an unfinished note');
        await page.locator('[data-request-note]').first().fill('');
        if (scenario === 'unclassified') {
          await page.locator('[data-request-decision="approve"]').first().click();
          assert.match(await page.locator('[data-request-result]').innerText(), /confirm this is a time-off/i);
          await page.locator('[data-confirm-time-off]').first().check();
        }
        await page.locator('[data-request-decision="reject"]').first().click();
        assert.match(await page.locator('[data-request-result]').innerText(), /reason/i);
        assert.equal(await page.evaluate(() => window.__decisions.length), 0);
        await page.locator('[data-request-decision="approve"]').first().click();
        await page.getByText('Response unavailable').waitFor();
        await page.locator('[data-request-decision="approve"]').first().click();
        await page.getByText(/Decision is final in the portal/).waitFor();
        const decisions = await page.evaluate(() => window.__decisions);
        assert.equal(decisions.length, 2);
        assert.equal(decisions[0].body.requestId, decisions[1].body.requestId, 'an uncertain retry reuses its request ID');
        assert.equal(decisions[0].body.updatedAt, '2026-01-01T00:00:00.000Z');
        assert.equal(decisions[0].body.version, 'a'.repeat(64));
        assert.equal(decisions[0].body.confirmTimeOff, scenario === 'unclassified');
        await page.locator('[data-request-approval-more]').click();
        assert.match(await page.locator('[data-request-approval-list]').innerText(), /Other leave/);
        assert.deepEqual(await page.evaluate(() => window.__loads), [null, { updatedAt:'2026-01-01', recordId:'calendar-1' }, null, null, { updatedAt:'2026-01-01', recordId:'calendar-1' }]);
      }
    }
    await page.close();
  }
  console.log('Dashboard approval queue UI: PASS');
} finally { await browser.close(); }
