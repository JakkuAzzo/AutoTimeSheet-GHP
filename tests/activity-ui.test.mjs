import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({headless:true, ...(existsSync(chromePath) ? {executablePath:chromePath} : {})});
try {
  const page = await browser.newPage();
  await page.setContent('<p data-activity-status></p><ol data-activity-list></ol><button data-activity-refresh>Refresh</button><button data-activity-more hidden>More</button>');
  await page.evaluate(() => {
    window.GMTPortalApi = {request: async path => path.includes('before=')
      ? {entries:[{event_type:'xero_snapshot_refreshed', actor_name:'Accounts', occurred_at:'2026-12-14T12:00:00Z'}],next:null}
      : {entries:[{event_type:'receivables_entry_added', actor_name:'<img src=x onerror=alert(1)>',target_reference:'SI-123',occurred_at:'2026-12-14T12:00:00Z'}],next:'12'}};
  });
  await page.addScriptTag({content:readFileSync(new URL('../portal/activity.js',import.meta.url),'utf8')});
  await page.waitForFunction(() => document.querySelectorAll('[data-activity-list] li').length === 1);
  assert.match(await page.locator('[data-activity-list]').innerText(),/SI-123/);
  assert.equal(await page.locator('[data-activity-list] img').count(),0);
  await page.locator('[data-activity-more]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-activity-list] li').length === 2);
  assert.match(await page.locator('[data-activity-list]').innerText(),/refreshed the shared Xero/);
  assert.equal(await page.locator('[data-activity-more]').isHidden(),true);
  await page.evaluate(() => { window.GMTPortalApi.request = async () => {throw new Error('Activity is restricted to portal administrators');}; });
  await page.locator('[data-activity-refresh]').click();
  await page.waitForFunction(() => document.querySelector('[data-activity-status]').textContent.includes('restricted'));
  console.log('activity UI tests passed');
} finally { await browser.close(); }
