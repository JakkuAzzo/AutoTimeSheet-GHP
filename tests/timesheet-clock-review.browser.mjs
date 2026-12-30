import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../package.json',import.meta.url));
const {chromium}=require('playwright');
const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser=await chromium.launch({headless:true,...(existsSync(chrome)?{executablePath:chrome}:{})});
try {
  const page=await browser.newPage();
  await page.setContent('<div id="ownership-review" hidden></div>');
  await page.evaluate(()=>{
    const oid='11111111-1111-4111-8111-111111111111',upn='worker@example.test',digest='a'.repeat(64);
    window.GMTPortalApi={access:async()=>({canReviewTimesheetOwnership:true}),request:async(path)=>{
      if(path.includes('/local-history'))return {scope:'other-local-records-only',payMonth:'2026-12',rows:[],conflicts:[],
        clockHistory:[{date:'2026-12-14',status:'conflicting-events',events:[{recordId:'clock-one',action:'clock_in',time:'08:00',note:'<img src=x onerror=alert(1)>'},{recordId:'clock-two',action:'clock_in',time:'10:00',note:''}]}],
        queuedComparison:{status:'compared',dates:[{date:'2026-12-14',status:'needs-review',fields:[],local:null,queued:null}]}};
      if(path.includes('timesheet-review-subject'))return {oid,upn,name:'Employee',accountEnabled:true};
      return {record:{record_id:'month-1',action:'pay_month_correction',updated_at:'2026-12-20T12:00:00Z'},payloadSha256:digest,revision:1,reviewEventId:1,activeReview:{subjectOid:oid,payloadSha256:digest},deliveryStatus:'queued'};
    }};
  });
  await page.addScriptTag({content:readFileSync(new URL('../portal/timesheet-ownership-review.js',import.meta.url),'utf8')});
  await page.locator('[data-open]').click();
  const entry={record_id:'month-1',confirmed_employee_upn:'worker@example.test',current_directory_object_id:'11111111-1111-4111-8111-111111111111',payload_sha256:'a'.repeat(64),stored_updated_at:'2026-12-20T12:00:00Z',version_scope:'current_payload_only',status:'reviewed_not_applied'};
  await page.locator('[data-file]').setInputFiles({name:'review.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({entries:[entry]}))});
  await page.locator('[data-check]').click();
  await page.getByRole('button',{name:'View other local history'}).click();
  await page.getByText('2026-12-14 · Conflicting events need review').waitFor();
  const visible=await page.locator('[data-results]').innerText();
  assert.match(visible,/clock-one · clock_in · 08:00/);
  assert.match(visible,/clock-two · clock_in · 10:00/);
  assert.match(visible,/Source disagreement needs review/);
  assert.match(visible,/<img src=x onerror=alert\(1\)>/);
  assert.equal(await page.locator('[data-results] img').count(),0);
  assert.doesNotMatch(visible,/returned dates and compared fields agree/i);
  console.log('Clock review displays conflicts safely and does not claim agreement: PASS');
} finally { await browser.close(); }
