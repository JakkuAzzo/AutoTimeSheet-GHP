// This test writes synthetic records to the dedicated test Worker and D1 database.
// It intentionally cannot target another host. The signing key is supplied locally.
const { createServer } = require('node:http');
const { resolve, extname } = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const assertDownload = path => assert.equal(readFileSync(path, 'utf8'), 'Synthetic browser upload to isolated R2.');
if (process.env.GMT_TASK_HOSTED_SYNTHETIC !== 'yes' || !process.env.GMT_TASK_TEST_KEY) {
  throw new Error('Set GMT_TASK_HOSTED_SYNTHETIC=yes and GMT_TASK_TEST_KEY to the isolated test signing key.');
}
const { chromium } = require('playwright');
const worker = 'https://gmt-tasks-r2-synthetic-20261214.raspy-breeze-e230.workers.dev';
const key = readFileSync(process.env.GMT_TASK_TEST_KEY);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const header = encode({ alg: 'RS256', kid: 'gmt-synthetic-test-key' });
const payload = encode({
  tid: 'gmt-synthetic-tenant', aud: 'gmt-synthetic-audience',
  iss: 'https://login.microsoftonline.com/gmt-synthetic-tenant/v2.0',
  exp: Math.floor(Date.now() / 1000) + 300, oid: 'synthetic-creator',
  preferred_username: 'creator@example.test', name: 'Creator'
});
const token = `${header}.${payload}.${crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), key).toString('base64url')}`;

(async () => {
  const root = process.cwd();
  const title = `Hosted browser synthetic ${Date.now()}`;
  let savedTaskId = '';
  const staffToken=(oid,upn)=>{
    const claims=encode({tid:'gmt-synthetic-tenant',aud:'gmt-synthetic-audience',iss:'https://login.microsoftonline.com/gmt-synthetic-tenant/v2.0',exp:Math.floor(Date.now()/1000)+300,oid,preferred_username:upn,name:oid});
    return `${header}.${claims}.${crypto.sign('RSA-SHA256',Buffer.from(`${header}.${claims}`),key).toString('base64url')}`;
  };
  const assigneeToken=staffToken('synthetic-assignee','assignee@example.test');
  const otherToken=staffToken('synthetic-other','other@example.test');
  const outsiderToken=staffToken('synthetic-outsider','outsider@example.test');
  const server = createServer((req, res) => {
    let path = new URL(req.url, 'http://localhost').pathname;
    if (path.endsWith('/')) path += 'index.html';
    const file = resolve(root, '.' + path);
    if (!file.startsWith(root + '/') || !existsSync(file)) return res.writeHead(404).end();
    res.setHeader('content-type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[extname(file)] || 'application/octet-stream');
    res.end(readFileSync(file));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  let browser;
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true, executablePath: process.env.GMT_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage();
    page.on('requestfailed', request => { if (request.url().includes('synthetic-api.invalid')) console.error('Synthetic API request failed:', request.url(), request.failure()?.errorText); });
    page.setDefaultTimeout(15000);
    await page.addInitScript(value => {
      localStorage.setItem('gmt.portal.profile.v1', JSON.stringify({ name: 'Creator', username: 'creator@example.test' }));
      window.GMT_PORTAL_AUTH = { acquireToken: async () => value };
    }, token);
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await page.route('**/auth.js?*', route => route.fulfill({ contentType: 'application/javascript', body: "document.addEventListener('DOMContentLoaded',()=>document.querySelector('main').hidden=false)" }));
    await page.route(/\/config\.js(?:\?.*)?$/, route => route.fulfill({ contentType: 'application/javascript', body: "window.GMT_APP_CONFIG={portalApiEndpoint:'https://synthetic-api.invalid',portalApiScopes:['synthetic']};" }));
    await page.route('https://synthetic-api.invalid/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === '/api/records' && request.method() === 'POST') savedTaskId = JSON.parse(request.postData()).recordId;
      const headers = { ...request.headers() };
      delete headers.origin;
      const options = { method: request.method(), headers };
      if (!['GET', 'HEAD'].includes(request.method()) && request.postDataBuffer()) options.body = request.postDataBuffer();
      const reply = await fetch(worker + url.pathname + url.search, options);
      await route.fulfill({ status: reply.status, headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'content-type': reply.headers.get('content-type') || 'application/octet-stream' }, body: Buffer.from(await reply.arrayBuffer()) });
    });
    await page.goto(origin + '/tasks/');
    await page.locator('#task-submit').waitFor({ state: 'visible' });
    await page.locator('#task-title').fill(title);
    await page.locator('#task-body').fill('Hosted browser synthetic body');
    await page.locator('#task-assignee').selectOption('assignee@example.test');
    await page.locator('#task-files').setInputFiles({ name:'synthetic-r2.txt', mimeType:'text/plain', buffer:Buffer.from('Synthetic browser upload to isolated R2.') });
    await page.locator('#task-submit').click();
    await page.locator('#task-form-status').filter({ hasText: 'Task saved in the portal' }).waitFor();
    let card = page.locator('#task-board .task-card').filter({ hasText: title });
    await card.waitFor();
    await card.getByRole('button', { name: 'Show attachments' }).click();
    const downloadPromise=page.waitForEvent('download');
    await card.getByRole('button', { name: /Download synthetic-r2.txt/ }).click();
    const download=await downloadPromise;
    assertDownload(await download.path());
    assert.ok(savedTaskId,'the created task has an ID');
    const listResponse=await fetch(`${worker}/api/tasks/${savedTaskId}/attachments`,{headers:{authorization:`Bearer ${token}`}});
    const attachmentId=(await listResponse.json()).attachments[0].attachment_id;
    const attachmentUrl=`${worker}/api/tasks/${savedTaskId}/attachments/${attachmentId}/content`;
    assert.equal((await fetch(attachmentUrl,{headers:{authorization:`Bearer ${assigneeToken}`}})).status,200,'the assignee can download the private attachment');
    assert.equal((await fetch(attachmentUrl,{headers:{authorization:`Bearer ${otherToken}`}})).status,403,'an unrelated administrator cannot download the private attachment');
    await card.getByLabel('Task progress').selectOption('in_progress');
    await card.getByRole('button', { name: 'Update progress' }).click();
    card = page.locator('#task-board .task-card').filter({ hasText: title });
    await card.getByText('Progress: In progress').waitFor();
    await card.getByLabel('Change assignee').selectOption('other@example.test');
    await card.getByRole('button', { name: 'Update assignee' }).click();
    card = page.locator('#task-board .task-card').filter({ hasText: title });
    await card.getByText(/other@example.test/).first().waitFor();
    assert.equal((await fetch(attachmentUrl,{headers:{authorization:`Bearer ${assigneeToken}`}})).status,403,'the former assignee loses attachment access');
    assert.equal((await fetch(attachmentUrl,{headers:{authorization:`Bearer ${otherToken}`}})).status,200,'the new assignee gains attachment access');
    const progressUrl=`${worker}/api/tasks/${savedTaskId}/progress`;
    const changeProgress=(bearer,expected)=>fetch(progressUrl,{method:'POST',headers:{authorization:`Bearer ${bearer}`,'content-type':'application/json'},body:JSON.stringify({progress:'completed',expectedProgress:expected})});
    assert.equal((await changeProgress(assigneeToken,'in_progress')).status,403,'a former assignee cannot update progress');
    assert.equal((await changeProgress(otherToken,'to_do')).status,409,'a stale progress update cannot overwrite the current state');
    const taskAfterRejectedChanges=await (await fetch(worker+'/api/records/'+savedTaskId,{headers:{authorization:`Bearer ${token}`}})).json();
    assert.equal(taskAfterRejectedChanges.payload.taskProgress,'in_progress','rejected changes leave progress unchanged');
    const sharedTaskId='synthetic-shared-'+crypto.randomBytes(8).toString('hex');
    const sharedCreate=await fetch(worker+'/api/records',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({recordId:sharedTaskId,kind:'tasks',action:'create_request',status:'Pending approval',payload:{title:'Synthetic shared task',taskBody:'Shared with staff',taskVisibility:'all_staff',assigneeUpn:''}})});
    assert.equal(sharedCreate.status,201,await sharedCreate.text());
    assert.equal((await fetch(worker+'/api/records/'+sharedTaskId,{headers:{authorization:`Bearer ${assigneeToken}`}})).status,200,'all-staff visibility includes another rostered staff member');
    assert.equal((await fetch(worker+'/api/records/'+sharedTaskId,{headers:{authorization:`Bearer ${outsiderToken}`}})).status,403,'all-staff visibility excludes an authenticated non-staff identity');
    // The dedicated database must contain the synthetic owned timesheet fixture.
    await card.getByLabel('Record type to add').selectOption('timesheets');
    await card.getByRole('button', { name: 'Browse records for task' }).click();
    await card.getByRole('button', { name: /Link Timesheet/ }).first().click();
    await card.getByRole('status').filter({ hasText: 'Record linked' }).waitFor();
    const creatorLinks=await (await fetch(`${worker}/api/tasks/${savedTaskId}/links`,{headers:{authorization:`Bearer ${token}`}})).json();
    assert.ok(creatorLinks.links.some(link=>link.kind==='timesheets'),'creator can see the linked owned timesheet');
    const assigneeLinksResponse=await fetch(`${worker}/api/tasks/${savedTaskId}/links`,{headers:{authorization:`Bearer ${otherToken}`}});
    assert.equal(assigneeLinksResponse.status,200,'the new assignee can read links on the task');
    const assigneeLinks=await assigneeLinksResponse.json();
    assert.equal(assigneeLinks.links.some(link=>link.kind==='timesheets'),false,'task assignment does not grant access to the creator’s timesheet');
    assert.equal(assigneeLinks.some_unavailable,true,'the inaccessible source is reported without exposing its details');
    const enquiryId='enquiry-browser-'+crypto.randomBytes(8).toString('hex');
    const customerName='Synthetic customer '+enquiryId.slice(-8);
    const enquiryTitle='General enquiry — '+customerName;
    const flowPayload=encode({tid:'gmt-synthetic-tenant',aud:'gmt-synthetic-audience',iss:'https://login.microsoftonline.com/gmt-synthetic-tenant/v2.0',exp:Math.floor(Date.now()/1000)+300,oid:'synthetic-creator',preferred_username:'creator@example.test',name:'Creator',azp:'synthetic-flow-client',scp:'intake.write'});
    const flowToken=`${header}.${flowPayload}.${crypto.sign('RSA-SHA256',Buffer.from(`${header}.${flowPayload}`),key).toString('base64url')}`;
    const enquiryResponse=await fetch(worker+'/api/enquiries/intake',{method:'POST',headers:{authorization:`Bearer ${flowToken}`,'content-type':'application/json'},body:JSON.stringify({recordId:enquiryId,mailbox:'intake@example.test',outlookMessageId:'synthetic-'+enquiryId,action:'website_enquiry',customerName,customerEmail:'customer@example.test',requestType:'General enquiry',message:'Synthetic enquiry for dashboard test'})});
    assert.equal(enquiryResponse.status,201,await enquiryResponse.text());
    const enquiryTask='enquiry-task-'+crypto.createHash('sha256').update(enquiryId).digest('hex');
    let enquiryReady=false;
    for(let attempt=0;attempt<20;attempt++) {
      const receipt=await fetch(worker+'/api/records/'+enquiryTask,{headers:{authorization:`Bearer ${token}`}});
      if(receipt.status===200){enquiryReady=true;break;}
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    assert.equal(enquiryReady,true,'hosted queue creates the enquiry task');
    assert.equal((await fetch(worker+'/api/records/'+enquiryTask,{headers:{authorization:`Bearer ${assigneeToken}`}})).status,200,'assigned staff can read the private enquiry task');
    assert.equal((await fetch(worker+'/api/records/'+enquiryTask,{headers:{authorization:`Bearer ${otherToken}`}})).status,403,'unrelated administrators cannot read the private enquiry task');
    const replay=await fetch(worker+'/api/enquiries/intake',{method:'POST',headers:{authorization:`Bearer ${flowToken}`,'content-type':'application/json'},body:JSON.stringify({recordId:enquiryId,mailbox:'intake@example.test',outlookMessageId:'retry-'+enquiryId,action:'website_enquiry',customerName,customerEmail:'customer@example.test',requestType:'General enquiry',message:'Synthetic enquiry for dashboard test'})});
    assert.equal(replay.status,200,'redelivery of the same enquiry is acknowledged as a replay');
    assert.equal((await replay.json()).created,false,'redelivery does not create a new enquiry');
    const directMessage='synthetic-direct-'+crypto.randomBytes(8).toString('hex');
    const directId='enquiry-email-'+crypto.createHash('sha256').update('intake@example.test\n'+directMessage).digest('hex');
    const directPayload={mailbox:'intake@example.test',outlookMessageId:directMessage,action:'email_enquiry',customerName:'Synthetic email customer',customerEmail:'customer@example.test',requestType:'Email enquiry',message:'Synthetic direct email request'};
    const sendDirect=body=>fetch(worker+'/api/enquiries/intake',{method:'POST',headers:{authorization:`Bearer ${flowToken}`,'content-type':'application/json'},body:JSON.stringify(body)});
    const direct=await sendDirect(directPayload);assert.equal(direct.status,201,await direct.clone().text());
    assert.equal((await direct.json()).record_id,directId,'Worker derives the expected stable source ID');
    assert.equal((await sendDirect(directPayload)).status,200,'direct email replay is accepted without a new source');
    assert.equal((await sendDirect({...directPayload,recordId:'enquiry-email-wrong-12345'})).status,400,'direct email ID must match the source');
    const directTask='enquiry-task-'+crypto.createHash('sha256').update(directId).digest('hex');
    let directRecord;
    for(let attempt=0;attempt<20;attempt++){const response=await fetch(worker+'/api/records/'+directTask,{headers:{authorization:`Bearer ${token}`}});if(response.status===200){directRecord=await response.json();break;}await new Promise(resolve=>setTimeout(resolve,250));}
    assert.equal(directRecord?.payload.priority,'High','direct customer email becomes a high-priority task');
    const concurrentMessage='synthetic-concurrent-'+crypto.randomBytes(8).toString('hex');
    const concurrentPayload={...directPayload,outlookMessageId:concurrentMessage};
    const concurrentReplies=await Promise.all([sendDirect(concurrentPayload),sendDirect(concurrentPayload)]);
    assert.deepEqual(concurrentReplies.map(response=>response.status).sort(),[200,201],'simultaneous direct email delivery creates one enquiry');
    const concurrentBodies=await Promise.all(concurrentReplies.map(response=>response.json()));
    assert.equal(concurrentBodies[0].record_id,concurrentBodies[1].record_id,'concurrent deliveries use the same source ID');
    assert.deepEqual(concurrentBodies.map(result=>result.created).sort(),[false,true]);
    const flowHistoryClaims=encode({tid:'gmt-synthetic-tenant',aud:'https://service.flow.microsoft.com/',iss:'https://login.microsoftonline.com/gmt-synthetic-tenant/v2.0',exp:Math.floor(Date.now()/1000)+300,oid:'synthetic-other',preferred_username:'other@example.test',name:'Synthetic administrator'});
    const flowHistoryToken=`${header}.${flowHistoryClaims}.${crypto.sign('RSA-SHA256',Buffer.from(`${header}.${flowHistoryClaims}`),key).toString('base64url')}`;
    const historyResponse=await fetch(worker+'/api/history?kind=all&limit=1000',{headers:{authorization:`Bearer ${flowHistoryToken}`}});
    assert.equal(historyResponse.status,200,'synthetic hosted history request succeeds');
    const history=await historyResponse.json();
    assert.ok(history.records.some(row=>row.title==='Hosted synthetic legacy record'),'hosted Worker consumed the synthetic upstream response');
    assert.ok(!history.records.some(row=>row.title==='Hosted synthetic private copy'),'hosted Worker withheld a provider copy with conflicting task identifiers');
    await page.reload();
    const enquiryTaskCard=page.locator('#task-board .task-card').filter({hasText:enquiryTitle});
    await enquiryTaskCard.waitFor();
    assert.match(await enquiryTaskCard.locator('p.portal-item-meta').first().textContent(), /assignee@example.test/, 'task page shows the configured enquiry handler');
    assert.match(await enquiryTaskCard.textContent(), /Priority:\s*High/, 'task page shows enquiry priority');
    await page.evaluate(()=>{localStorage.setItem('gmt.portal.profile.v1',JSON.stringify({name:'Other',username:'other@example.test'}));document.dispatchEvent(new CustomEvent('gmtportalidentity'));});
    assert.equal(await page.locator('#task-form').isHidden(),true,'task form locks when another account is selected');
    assert.equal(await page.locator('#task-board').innerText(),'','task board clears on account change');
    await page.evaluate(()=>{localStorage.setItem('gmt.portal.profile.v1',JSON.stringify({name:'Creator',username:'creator@example.test'}));document.dispatchEvent(new CustomEvent('gmtportalidentity'));});
    await page.locator('#task-board .task-card').filter({hasText:title}).waitFor();
    await page.goto(origin + '/portal/');
    try { await page.waitForFunction(t => document.querySelector('#portal-task-board')?.textContent.includes(t), title); }
    catch (error) { console.error('Dashboard diagnostic:', await page.locator('#portal-task-board-status').textContent()); throw error; }
    await page.waitForFunction(t => document.querySelector('#portal-notifications')?.textContent.includes(t), title);
    const dashboardCard=page.locator('#portal-task-board .portal-task-card').filter({hasText:title});
    assert.match(await dashboardCard.textContent(), /50% · In progress/);
    assert.match(await dashboardCard.textContent(), /other@example.test/);
    await page.waitForFunction(t => document.querySelector('#portal-task-board')?.textContent.includes(t), enquiryTitle);
    const enquiryCard=page.locator('#portal-task-board .portal-task-card').filter({hasText:enquiryTitle});
    assert.match(await enquiryCard.textContent(), /Priority: High/);
    assert.match(await enquiryCard.textContent(), /assignee@example.test/, 'configured enquiry handler is shown when no display name exists');
    await page.waitForFunction(t => document.querySelector('#portal-notifications')?.textContent.includes(t), enquiryTitle);
    console.log(JSON.stringify({ result: 'PASS', title, enquiryId, checks: ['real page and API client', 'synthetic hosted Worker and D1', 'real R2 upload and download', 'create', 'progress', 'reassignment', 'synthetic timesheet link', 'dashboard task and notification', 'synthetic website and direct-email enquiries at high priority', 'synthetic history privacy'] }));
  } finally {
    if (browser) await browser.close();
    await new Promise(done => server.close(done));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
