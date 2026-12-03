const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { existsSync } = require('node:fs');
(async () => {
 const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
 const browser = await chromium.launch({headless:true, ...(existsSync(chrome) ? {executablePath:chrome} : {})});
 try {
  const page = await browser.newPage();
  const html = fs.readFileSync('tools/index.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<link\b[^>]*>/g,'');
  await page.setContent(html);
  await page.addStyleTag({path:'tools/tools-preview.css'});
  await page.evaluate(() => { document.querySelector('main').hidden=false; window.GMTPortalApi={access:async()=>({isAdmin:true})}; });
  await page.addScriptTag({path:'tools/access-ui.js'});
  await page.addScriptTag({path:'tools/preview.js'});
  await page.waitForSelector('[data-tool-card="estimates"]:not([hidden])');
  await page.locator('[data-tool-card="estimates"]').click();
  assert.equal(await page.locator('[data-preview-title]').textContent(),'Estimates');
  assert.equal(await page.locator('[data-preview-open]').getAttribute('href'),'estimates.html');
  for (const key of ['submissions','offsite','estimates','receivables','invoices']) {
    await page.locator(`[data-tool-card="${key}"]`).click();
    assert.ok((await page.locator('[data-preview-video]').getAttribute('src')).includes(`gmt-training-${key}.mp4`));
    assert.equal(await page.locator('[data-preview-transcript]').isVisible(), true);
  }
  await page.locator('[data-tool-card="offsite"]').click();
  assert.equal(await page.locator('[data-preview-title]').textContent(), 'Make an Off-Site Appointment');
  assert.equal(await page.locator('[data-preview-open]').textContent(), 'Open appointment tool');
  assert.equal(await page.locator('[data-preview-open]').getAttribute('href'), '../portal/offsite-clock.html');
  await page.locator('[data-tool-card="calendar"]').click();
  assert.equal(await page.locator('[data-preview-title]').textContent(),'Calendar');
  assert.ok((await page.locator('[data-preview-video]').getAttribute('src')).includes('gmt-training-calendar-request.mp4'));
  const hr = await browser.newPage();
  await hr.setContent(html);
  await hr.addStyleTag({path:'tools/tools-preview.css'});
  await hr.evaluate(() => { document.querySelector('main').hidden=false; window.GMTPortalApi={access:async()=>({isHrAdmin:true})}; });
  await hr.addScriptTag({path:'tools/access-ui.js'});
  await hr.addScriptTag({path:'tools/preview.js'});
  await hr.waitForFunction(() => document.querySelector('[data-tools-access-status]').hidden);
  assert.equal(await hr.locator('[data-tool-card="job-cards"]').isHidden(), true);
  assert.equal(await hr.locator('[data-tool-card="estimates"]').isHidden(), true);
  assert.equal(await hr.locator('[data-tool-group]').nth(1).isHidden(), true);
  assert.match(await hr.locator('[data-preview-description]').textContent(), /shared schedule/i);
  const failed = await browser.newPage();
  await failed.setContent(html);
  await failed.addStyleTag({path:'tools/tools-preview.css'});
  await failed.evaluate(() => { document.querySelector('main').hidden=false; window.GMTPortalApi={access:async()=>{throw Error('offline')}}; });
  await failed.addScriptTag({path:'tools/access-ui.js'});
  await failed.addScriptTag({path:'tools/preview.js'});
  await failed.waitForSelector('[data-tools-access-retry]:not([hidden])');
  assert.equal(await failed.locator('[data-tool-card="estimates"]').isHidden(), true);
  assert.equal(await failed.locator('[data-preview-title]').textContent(), 'Calendar');
  console.log('Tools preview selection, destination, training, role filtering and access failure passed');
 } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
