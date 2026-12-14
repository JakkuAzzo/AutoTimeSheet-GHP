import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync,readFileSync} from 'node:fs';
const {chromium}=createRequire(import.meta.url)('playwright');
const html=readFileSync(new URL('../portal/index.html',import.meta.url),'utf8');
const css=readFileSync(new URL('../portal.css',import.meta.url),'utf8');
const markup=html.match(/<main class="app-main portal-dashboard-main"[^>]*>([\s\S]*?)<\/main>/)?.[1];
assert.ok(markup,'dashboard markup exists');
const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser=await chromium.launch({headless:true,...(existsSync(chrome)?{executablePath:chrome}:{})});
try {
 const page=await browser.newPage({viewport:{width:390,height:844}});
 await page.setContent(`<style>${css}</style><main class="app-main portal-dashboard-main">${markup}</main>`);
 await page.addScriptTag({path:new URL('../portal/dashboard-carousel.js',import.meta.url).pathname});
 const slides=page.locator('.portal-dashboard-carousel > section');
 assert.equal(await slides.count(),3);
 assert.deepEqual(await slides.evaluateAll(items=>items.map(item=>item.getAttribute('aria-label'))),['Today','My work','My statistics']);
 assert.equal(await slides.nth(0).isVisible(),true);assert.equal(await slides.nth(1).isHidden(),true);assert.equal(await slides.nth(2).isHidden(),true);
 assert.match(await page.locator('[data-dashboard-slide-status]').innerText(),/Page 1 of 3/);
 await page.locator('input[name="employee_name"]').fill('Retained entry');
 await page.locator('[data-dashboard-next]').click();assert.equal(await slides.nth(1).isVisible(),true);assert.equal(await slides.nth(0).isHidden(),true);
 await page.locator('[data-dashboard-next]').click();assert.equal(await slides.nth(2).isVisible(),true);assert.match(await page.locator('[data-dashboard-slide-status]').innerText(),/Page 3 of 3/);
 await page.locator('[data-dashboard-next]').click();assert.equal(await slides.nth(0).isVisible(),true);assert.equal(await page.locator('input[name="employee_name"]').inputValue(),'Retained entry');
 await page.locator('[data-dashboard-previous]').click();assert.equal(await slides.nth(2).isVisible(),true);
 for(const width of [320,390,768,1024,1440]){await page.setViewportSize({width,height:844});assert.equal(await page.locator('[data-dashboard-next]').isVisible(),true);assert.equal(await slides.nth(2).isVisible(),true);}
 console.log('Dashboard carousel navigation and retained form state: PASS');
} finally {await browser.close();}
