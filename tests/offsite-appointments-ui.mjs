import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {resolve,extname,join,sep} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const {chromium,firefox,webkit}=createRequire(new URL('../package.json',import.meta.url))('playwright');
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'};
const server=createServer((req,res)=>{let pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname); if(pathname.endsWith('/')) pathname+='index.html'; const path=resolve(join(root,pathname.replace(/^\/+/,''))); if(!path.startsWith(root+sep)||!existsSync(path)){res.writeHead(404).end();return;} res.writeHead(200,{'content-type':mime[extname(path)]||'application/octet-stream'}); res.end(readFileSync(path));});
await new Promise(r=>server.listen(0,'127.0.0.1',r)); const origin=`http://127.0.0.1:${server.address().port}`;
const appointment={id:'a7db8c00-b434-4dd9-a318-0592d73f5633',site:'Test Road',workDate:new Date().toISOString().slice(0,10),eta:'10:00',contact:'01234',updatedAt:'2026-12-03T12:00:00.000Z',assignedUpn:'engineer@example.test'};
const shim=`window.GMTPortalApi={enabled:()=>true, offsiteAppointments:async()=>({appointments:window.__appointments}), createOffsiteAppointment:async b=>{window.__booking=b;return {appointment:b}}, assignOffsiteAppointment:async (id,b)=>{sessionStorage.setItem('assignment',JSON.stringify(b));return {appointment:{...window.__appointments[0],assignedUpn:b.engineerUpn}}}, recordOffsiteAttendance:async (id,b)=>{window.__attendance=b;return {attendance:b}}, history:async()=>({records:[{source_record_id:'job-123',job_ref:'EC123'}]}), access:async()=>({}), payMonthStarts:async()=>({})};`;
let browser;
try {
 for (const [browserName, engine] of [['chromium',chromium],['firefox',firefox],['webkit',webkit]]) {
 const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'; browser=await engine.launch({headless:true, ...(browserName === 'chromium' && existsSync(chrome) ? {executablePath:chrome} : {})}); const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/London'});
 await context.addInitScript((data)=>{window.__appointments=[data]; localStorage.setItem('gmt.portal.profile.v1',JSON.stringify({username:'engineer@example.test',name:'Engineer'}));},appointment);
 await context.route('**/portal-api.js*',route=>route.fulfill({status:200,contentType:'text/javascript',body:shim}));
 await context.route('**/config.js*',route=>route.fulfill({status:200,contentType:'text/javascript',body:'window.GMT_APP_CONFIG={entraSpaAuth:{enabled:false}};'}));
 const page=await context.newPage();
 await page.goto(`${origin}/portal/offsite-clock.html`,{waitUntil:'load'}); await page.evaluate(()=>document.querySelector('main').hidden=false);
 await page.locator('[name=workDate]').fill('2099-01-02'); await page.locator('[name=eta]').fill('09:30'); await page.locator('[name=site]').fill('New Road'); await page.locator('[name=contact]').fill('555123');
 await page.waitForFunction(()=>document.querySelector('[name=jobCard]').options.length>1); await page.locator('[name=jobCard]').selectOption('job-123');
 await page.getByRole('button',{name:'Submit Off-Site Appointment'}).click(); await page.waitForFunction(()=>window.__booking);
 assert.equal((await page.evaluate(()=>window.__booking)).jobCard,'job-123'); assert.equal(await page.getByRole('link',{name:'Open shared calendar to assign an engineer'}).getAttribute('href'),'index.html#portal-calendar-title'); assert.equal(await page.locator('[name=end]').count(),0); assert.match(await page.locator('[data-appointment-list]').innerText(),/Test Road/);
 await page.goto(`${origin}/portal/`,{waitUntil:'load'}); await page.evaluate(()=>document.querySelector('main').hidden=false);
 await page.locator('[name=clock_location_mode]').selectOption('off_site'); await page.waitForFunction(()=>document.querySelector('[name=offsite_appointment]').options.length>1);
 await page.locator('[name=offsite_appointment]').selectOption(appointment.id); const dialog=page.locator('dialog[open]'); await dialog.locator('[name=firstName]').fill('Sam'); await dialog.locator('[name=lastName]').fill('Smith'); await dialog.locator('[name=role]').fill('Manager'); await dialog.getByRole('button',{name:'Save',exact:true}).click();
 await page.locator('[name=clock_location]').fill('Test Road'); await page.getByRole('button',{name:'Submit Off-Site Arrival'}).click(); await page.waitForFunction(()=>window.__attendance);
 const data=await page.evaluate(()=>window.__attendance); assert.equal(data.action,'arrival'); assert.equal(data.firstName,'Sam'); assert.equal(data.site,'Test Road'); assert.equal(data.engineerUpn,undefined);
 await page.locator('[name=offsite_appointment]').selectOption(appointment.id); const departureDialog=page.locator('dialog[open]');
 await departureDialog.locator('[name=firstName]').fill('Sam'); await departureDialog.locator('[name=lastName]').fill('Smith'); await departureDialog.locator('[name=role]').fill('Manager'); await departureDialog.getByRole('button',{name:'Save',exact:true}).click();
 await page.getByRole('button',{name:'Departure',exact:true}).click(); await page.locator('[name=clock_location]').fill('Test Road');
 await page.evaluate(()=>window.__attendance=null); await page.getByRole('button',{name:'Submit Off-Site Departure'}).click(); await page.waitForFunction(()=>window.__attendance);
 assert.equal((await page.evaluate(()=>window.__attendance)).action,'departure');
 await page.locator('[data-calendar-record-kind="Off-site appointment"]').first().click();
 const assignment=page.locator('dialog[open]'); await assignment.locator('[name=engineer]').fill('new@example.test'); await assignment.getByRole('button',{name:'Save assignment'}).click(); await page.waitForFunction(()=>sessionStorage.getItem('assignment'));
 assert.equal(JSON.parse(await page.evaluate(()=>sessionStorage.getItem('assignment'))).engineerUpn,'new@example.test'); await page.waitForFunction(()=>document.querySelector('[data-calendar-record-kind="Off-site appointment"]')?.getAttribute('data-calendar-preview')?.includes('new@example.test'));
 console.log(`offsite appointment browser flow (${browserName}): ok`); await context.close(); await browser.close(); browser=null;
 }
} finally {if(browser) await browser.close(); await new Promise(r=>server.close(r));}
