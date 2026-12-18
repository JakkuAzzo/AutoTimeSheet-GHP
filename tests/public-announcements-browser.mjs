import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '38457', '--bind', '127.0.0.1'], {stdio:'ignore'});
const browser = await chromium.launch({headless:true});
try {
  for (const width of [320, 1280]) {
    const page = await browser.newPage({ viewport:{ width, height: 720 } });
    await page.route('**/api/public/announcement', route => route.fulfill({json:{announcement:{message:'Holiday opening hours: GMT closes at midday on Thursday 24 December 2026 and reopens at 8:00 am on Monday 4 January 2027.',ends_at:'2027-01-04T08:00:00.000Z'}},headers:{'access-control-allow-origin':'*'}}));
    await page.clock.install({time:new Date('2026-12-18T12:00:00Z')});
    await page.goto('http://127.0.0.1:38457/', {waitUntil:'domcontentloaded'});
    const banner = page.locator('.public-announcement'); await banner.waitFor();
    assert.match(await banner.innerText(), /reopens at 8:00 am on Monday 4 January 2027/);
    const box = await banner.boundingBox(); assert(box.x >= 0 && box.x + box.width <= width && box.height < 220);
    const control = page.locator('.public-next-section-control');
    if (await control.isVisible()) {
      const navBox = await control.boundingBox();
      assert(navBox.y + navBox.height <= box.y, 'announcement must not cover section navigation');
      const target = await page.evaluate(({x, y}) => document.elementFromPoint(x, y)?.closest('.public-next-section-control') !== null, {x: navBox.x + navBox.width / 2, y: navBox.y + navBox.height / 2});
      assert(target, 'section navigation remains clickable');
    }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    assert((await banner.boundingBox()).y >= 0);
    await page.clock.setFixedTime(new Date('2027-01-04T08:00:00Z'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(100);
    assert.equal(await banner.count(),0);
    await page.close();
  }
  console.log('Announcement browser layout and expiry: PASS');
} finally { await browser.close(); server.kill(); }
