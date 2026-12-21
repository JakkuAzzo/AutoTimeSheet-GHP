import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ headless: true, ...(existsSync(chromePath) ? { executablePath: chromePath } : {}) });
try {
  for (const role of ['admin', 'accounts', 'reviewer', 'employee']) {
    const page = await browser.newPage();
    await page.setContent('<p id="portal-notification-status"></p><div id="portal-notifications"></div>');
    await page.evaluate((role) => {
      const ordinary = Array.from({ length: 10 }, (_, i) => ({ kind: 'enquiries', customer_name: 'Recent ' + i, status: 'Submitted', updated_at: '2026-12-' + String(i + 1).padStart(2, '0') }));
      const requests = [
        { kind: 'calendar', source_record_id: 'leave-1', event_title: 'Leave request', employee_name: 'Holiday Tester', status: 'Pending approval', updated_at: '2025-01-01' },
        { kind: 'tasks', source_record_id: 'task-1', task_title: 'Task review', employee_name: 'Task Tester', status: 'Pending approval', updated_at: '2025-01-02' },
        { kind: 'calendar', source_record_id: 'leave-2', event_title: 'Approved leave', employee_name: 'Holiday Tester', status: 'Approved', updated_at: '2026-12-31' }
      ];
      window.GMTPortalApi = {
        enabled: () => true,
        access: async () => ({ isAdmin: role === 'admin', canManageSubmissions: role === 'accounts', canReviewRequests: role === 'reviewer' }),
        history: async () => ({ records: ordinary.concat(requests) }),
        requestOutcome: async () => ({ outcome: { decision:'approve', note:'<reviewed>', occurredAt:'2026-12-31T10:00:00Z' } })
      };
    }, role);
    await page.addScriptTag({ path: fileURLToPath(new URL('../portal/dashboard-updates.js', import.meta.url)) });
    await page.evaluate(() => window.GMT_PORTAL_DASHBOARD_READY);
    const content = await page.locator('#portal-notifications').innerText();
    if (role === 'employee') {
      assert.doesNotMatch(content, /Leave request|Task review/);
      assert.match(await page.locator('#portal-notification-status').innerText(), /most recent/);
    } else {
      assert.match(content, /Leave request[\s\S]*Holiday Tester/);
      assert.doesNotMatch(content, /Task review/, 'tasks are not prioritised as approval requests');
      assert.match(await page.locator('#portal-notification-status').innerText(), /pending requests first/);
      await page.locator('[data-notification-index="0"]').click();
      assert.equal(await page.locator('.portal-notification-dialog[open]').count(), 1);
      await page.locator('[data-notification-close]').click();
    }
    await page.locator('.portal-notification-bubble').filter({ hasText:'Approved leave' }).click();
    await page.locator('[data-notification-outcome]').getByText(/Approved · <reviewed>/).waitFor();
    assert.equal(await page.locator('[data-notification-outcome] script').count(), 0);
    await page.close();
  }
  console.log('Dashboard pending request notification priority: PASS');
} finally {
  await browser.close();
}
