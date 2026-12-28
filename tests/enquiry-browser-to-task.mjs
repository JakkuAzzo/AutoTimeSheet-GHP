import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ingestFlowEnquiry } from '../cloudflare-worker/src/enquiry-flow-intake.js';
import { processEnquiryTaskQueue } from '../cloudflare-worker/src/enquiry-task-queue.js';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const {chromium}=createRequire(import.meta.url)('playwright');
const dbRaw=new DatabaseSync(':memory:');
dbRaw.exec(`CREATE TABLE records(record_id TEXT PRIMARY KEY,owner_oid TEXT,owner_upn TEXT,employee_name TEXT,kind TEXT,action TEXT,status TEXT,start_date TEXT,end_date TEXT,record_date TEXT,submitted_at TEXT,updated_at TEXT,issue TEXT,payload_json TEXT);`);
dbRaw.exec(readFileSync(join(root,'cloudflare-worker/migrations/0059_enquiry_task_queue.sql'),'utf8'));
const db={prepare(query){return {bind(...args){return {async first(){return dbRaw.prepare(query).get(...args)||null},async all(){return {results:dbRaw.prepare(query).all(...args)}},async run(){return {meta:{changes:dbRaw.prepare(query).run(...args).changes}}}}}}},async batch(statements){dbRaw.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());dbRaw.exec('COMMIT');return result}catch(error){dbRaw.exec('ROLLBACK');throw error}}};
const env={DB:db,ENQUIRY_INTAKE_OIDS:'synthetic-oid',ENQUIRY_INTAKE_MAILBOXES:'intake@example.test',ENQUIRY_INTAKE_AUDIENCES:'api-synthetic',ENQUIRY_INTAKE_CLIENT_IDS:'flow-client',ENQUIRY_INTAKE_SCOPE:'intake.write',ENQUIRY_TASK_VISIBILITY:'all_staff'};
const actor={oid:'synthetic-oid',upn:'staff@example.test',name:'Synthetic staff',taskStaffUpns:['staff@example.test'],aud:'api-synthetic',clientId:'flow-client',scopes:['intake.write']};
const endpoint='https://enquiry-test.invalid/submit';
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png'};
const server=createServer((req,res)=>{const path=new URL(req.url,'http://localhost').pathname;const file=normalize(join(root,path.endsWith('/')?`${path}index.html`:path));if(!file.startsWith(root+'/')||!existsSync(file)||!statSync(file).isFile())return res.writeHead(404).end();res.writeHead(200,{'content-type':mime[extname(file)]||'application/octet-stream'}).end(readFileSync(file));});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const origin=`http://127.0.0.1:${server.address().port}`;let browser;
try {
 browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
 for(const type of ['General enquiry','Meeting']) {
  const page=await browser.newPage();let submission;
  await page.route('**/*',async route=>{const req=route.request();if(req.url().startsWith(origin))return route.continue();if(req.url()!==endpoint)return route.abort();
   const body=new Request(endpoint,{method:'POST',headers:{'content-type':req.headers()['content-type']},body:req.postDataBuffer()});const form=await body.formData();
   submission=Object.fromEntries(form.entries());
   // This is a synthetic stand-in for the future trusted mailbox mapping.
   const input={recordId:submission.gmt_record_id,mailbox:'intake@example.test',outlookMessageId:`synthetic-${type}`,action:submission.gmt_action,customerName:submission.gmt_customer_name,customerEmail:submission.gmt_customer_email,customerPhone:submission.gmt_customer_phone,requestType:submission.gmt_request_type,serviceTopic:submission.service_topic,message:submission.gmt_message,preferredDate:submission.preferred_date,preferredTime:submission.preferred_time,duration:submission.duration};
   const receipt=await ingestFlowEnquiry(null,env,actor,async()=>input);assert.equal(receipt.created,true);
   assert.equal((await processEnquiryTaskQueue(env,actor.taskStaffUpns)).processed,1);
   await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true})});
  });
  await page.goto(origin+'/',{waitUntil:'domcontentloaded'});await page.evaluate(url=>{window.GMT_APP_CONFIG.contactFormSubmitEndpoint=url},endpoint);
  await page.locator('a[data-enquire-nav]').first().click();
  await page.locator('#workshop-enquiry-name').fill('Synthetic Customer');await page.locator('#workshop-enquiry-email').fill('customer@example.test');await page.locator('#workshop-enquiry-email-confirmation').fill('customer@example.test');await page.locator('#workshop-enquiry-message').fill('Synthetic equipment fault');
  await page.locator('#workshop-enquiry-request-type').selectOption(type);
  if(type==='Meeting'){await page.locator('#workshop-enquiry-date').fill('2026-12-10');await page.locator('#workshop-enquiry-time').fill('10:30');await page.locator('#workshop-enquiry-duration').selectOption('60 minutes');}
  await page.waitForTimeout(1300);await page.locator('[data-workshop-enquiry-form] button[type="submit"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-workshop-enquiry-status]')?.textContent.includes('got your enquiry'));
  assert.equal(submission.gmt_action,type==='Meeting'?'booking_request':'website_enquiry');assert.equal(submission.gmt_record_id,submission.gmt_enquiry_id);
  const queued=dbRaw.prepare('SELECT state,task_id FROM enquiry_task_queue WHERE enquiry_id=?').get(submission.gmt_record_id);assert.equal(queued.state,'created');
  const task=JSON.parse(dbRaw.prepare('SELECT payload_json FROM records WHERE record_id=?').get(queued.task_id).payload_json);assert.equal(task.priority,'High');assert.match(task.taskBody,/Synthetic equipment fault/);
  if(type==='Meeting')assert.match(task.taskBody,/2026-12-10 · 10:30 · 60 minutes/);
  await page.close();
 }
 console.log('Website general and booking enquiries to high-priority tasks: PASS (synthetic mailbox, local database)');
} finally {if(browser)await browser.close();await new Promise(done=>server.close(done));dbRaw.close();}
