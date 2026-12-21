import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve,extname} from 'node:path';
const require=createRequire(import.meta.url);
if(!process.env.GMT_MINIFLARE_MODULE || !process.env.GMT_ESBUILD_MODULE) throw new Error('Set GMT_MINIFLARE_MODULE and GMT_ESBUILD_MODULE to installed package paths');
const {Miniflare,convertV4MiniflareOptions}=require(process.env.GMT_MINIFLARE_MODULE);
const {build}=require(process.env.GMT_ESBUILD_MODULE);
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'synthetic-key',alg:'RS256',use:'sig'};
const bundle=await build({entryPoints:['cloudflare-worker/src/index.js'],bundle:true,format:'esm',platform:'browser',write:false,logLevel:'silent'});
// Deny every outbound request except synthetic signing-key and history responses. This
// changes only the emulator's fetch implementation, never the Worker source.
const fakeHistory=[{kind:'tasks',source_record_id:'legacy-visible',employee_upn:'creator@example.test',employee_name:'Creator',title:'Synthetic visible legacy task'},{kind:'tasks',source_record_id:'misleading-id',employee_upn:'creator@example.test',employee_name:'Creator',title:'Synthetic private provider copy',payload:{recordId:'workerd-task'}},{kind:'timesheets',source_record_id:'disguised',employee_upn:'creator@example.test',employee_name:'Creator',title:'Synthetic disguised task',payload:{taskVisibility:'private'}},{kind:'timesheets',source_record_id:'ordinary',employee_upn:'creator@example.test',employee_name:'Creator',title:'Synthetic ordinary timesheet',payload:{note:'Ordinary'}}];
const prefix=`globalThis.fetch=async (request)=>{const url=typeof request==='string'?request:request.url;if(url==='https://login.microsoftonline.com/synthetic-tenant/discovery/v2.0/keys')return new Response(JSON.stringify({keys:[${JSON.stringify(jwk)}]}),{headers:{'content-type':'application/json'}});if(url==='https://history.synthetic.invalid/')return new Response(JSON.stringify({records:${JSON.stringify(fakeHistory)}}),{headers:{'content-type':'application/json'}});throw new Error('Unexpected outbound request');};\n`;
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:prefix+bundle.outputFiles[0].text,compatibilityDate:'2026-09-10',d1Databases:['DB'],r2Buckets:['TASK_ATTACHMENTS'],bindings:{ENTRA_TENANT_ID:'synthetic-tenant',ENTRA_AUDIENCES:'synthetic-audience,https://service.flow.microsoft.com/',HISTORY_UPSTREAM_URL:'https://history.synthetic.invalid/',TASK_STAFF_UPNS:'creator@example.test,assignee@example.test,other@example.test',ADMIN_UPNS:'other@example.test',ENQUIRY_INTAKE_OIDS:'creator',ENQUIRY_INTAKE_MAILBOXES:'intake@example.test',ENQUIRY_INTAKE_AUDIENCES:'synthetic-audience',ENQUIRY_INTAKE_CLIENT_IDS:'flow-client',ENQUIRY_INTAKE_SCOPE:'intake.write',ENQUIRY_TASK_VISIBILITY:'all_staff'}}));
const b64=v=>Buffer.from(typeof v==='string'?v:JSON.stringify(v)).toString('base64url');
async function token(oid,upn,aud='synthetic-audience'){const t=Math.floor(Date.now()/1000);const head=b64({alg:'RS256',kid:'synthetic-key'}),body=b64({tid:'synthetic-tenant',aud,iss:'https://login.microsoftonline.com/synthetic-tenant/v2.0',exp:t+300,oid,preferred_username:upn,name:oid,scp:'intake.write',azp:'flow-client'});const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(`${head}.${body}`));return `${head}.${body}.${Buffer.from(signature).toString('base64url')}`;}
try {
 const db=await mf.getD1Database('DB');
 await db.exec("CREATE TABLE records(record_id TEXT PRIMARY KEY,owner_oid TEXT,owner_upn TEXT,employee_name TEXT,kind TEXT,action TEXT,status TEXT,start_date TEXT,end_date TEXT,record_date TEXT,submitted_at TEXT,updated_at TEXT,issue TEXT,payload_json TEXT); CREATE TABLE record_versions(record_id TEXT,owner_oid TEXT,payload_json TEXT,changed_at TEXT,changed_by_oid TEXT); CREATE TABLE pay_month_start_settings(month_key TEXT,start_date TEXT); CREATE TABLE dispatch_queue(record_id TEXT,status TEXT,queued_at TEXT,updated_at TEXT,attempts INTEGER,next_attempt_at TEXT,last_sent_at TEXT,last_error TEXT)");
 const migration=await readFile('cloudflare-worker/migrations/0057_task_attachments.sql','utf8');
 const statements=migration.split('\n').filter(line=>!/^\s*(--|PRAGMA\b)/i.test(line)).join('\n').split(';').map(s=>s.trim()).filter(Boolean);
 for(const statement of statements)await db.prepare(statement).run();
 const linksMigration=await readFile('cloudflare-worker/migrations/0058_task_record_links.sql','utf8');
 for(const statement of linksMigration.split('\n').filter(line=>!/^\s*(--|PRAGMA\b)/i.test(line)).join('\n').split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(statement).run();
 const queueMigration=await readFile('cloudflare-worker/migrations/0059_enquiry_task_queue.sql','utf8');
 let pendingSql='',inTrigger=false;
 for(const line of queueMigration.split('\n')){
  if(/^\s*(--|PRAGMA\b)/i.test(line)||!line.trim())continue;
  pendingSql+=line+'\n';if(/^\s*CREATE\s+TRIGGER\b/i.test(line))inTrigger=true;
  if((inTrigger&&/^\s*END;\s*$/i.test(line))||(!inTrigger&&/;\s*$/.test(line))){await db.prepare(pendingSql).run();pendingSql='';inTrigger=false;}
 }
 assert.equal(pendingSql.trim(),'');
 const outboxMigration=await readFile('cloudflare-worker/migrations/0061_task_sync_outbox.sql','utf8');
 for(const line of outboxMigration.split('\n')){
  if(/^\s*(--|PRAGMA\b)/i.test(line)||!line.trim())continue;
  pendingSql+=line+'\n';if(/^\s*CREATE\s+TRIGGER\b/i.test(line))inTrigger=true;
  if((inTrigger&&/^\s*END;\s*$/i.test(line))||(!inTrigger&&/;\s*$/.test(line))){await db.prepare(pendingSql).run();pendingSql='';inTrigger=false;}
 }
 assert.equal(pendingSql.trim(),'');

 const creator=await token('creator','creator@example.test'),assignee=await token('assignee','assignee@example.test'),other=await token('other','other@example.test');
 async function call(path,method='GET',bearer='',body){return mf.dispatchFetch('https://example.test'+path,{method,headers:{...(bearer?{authorization:`Bearer ${bearer}`}:{ }),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});}
 assert.equal((await call('/api/health')).status,200);assert.equal((await call('/api/tasks/staff')).status,401);
 const payload={recordId:'workerd-task',kind:'tasks',action:'create_request',status:'Pending approval',payload:{title:'Synthetic task',taskBody:'Synthetic body',taskVisibility:'all_staff',assigneeUpn:'assignee@example.test'}};
 const created=await call('/api/records','POST',creator,payload);assert.equal(created.status,201,await created.text());
 assert.equal((await call('/api/records/workerd-task','GET',creator)).status,200);
 assert.equal((await call('/api/records/workerd-task','GET',assignee)).status,200);
 assert.equal((await call('/api/records/workerd-task','GET',other)).status,200);
 const flowAdmin=await token('other','other@example.test','https://service.flow.microsoft.com/');
 const historyResponse=await call('/api/history?kind=all','GET',flowAdmin);
 assert.equal(historyResponse.status,200);
 const history=await historyResponse.json();
 assert.ok(history.records.some(row=>row.title==='Synthetic visible legacy task'),'the synthetic upstream history was actually read');
 assert.ok(!history.records.some(row=>row.title==='Synthetic private provider copy'),'conflicting nested identifiers cannot expose a private task through history');
 assert.ok(!history.records.some(row=>row.title==='Synthetic disguised task'),'a task privacy marker with a conflicting kind cannot enter history');
 const ownerHistory=await (await call('/api/history?kind=all','GET',await token('creator','creator@example.test','https://service.flow.microsoft.com/'))).json();
 assert.ok(ownerHistory.records.some(row=>row.title==='Synthetic ordinary timesheet'),'ordinary provider timesheets remain available to their owner');
 const progress=await call('/api/tasks/workerd-task/progress','POST',assignee,{progress:'in_progress',expectedProgress:'to_do'});assert.equal(progress.status,200,await progress.text());
 const saved=JSON.parse((await db.prepare('SELECT payload_json FROM records WHERE record_id=?').bind('workerd-task').first()).payload_json);assert.equal(saved.taskProgress,'in_progress');
 const bytes=new TextEncoder().encode('synthetic workerd attachment');
 const sha256=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
 const attachments='/api/tasks/workerd-task/attachments';
 const reserve=await call(attachments,'POST',creator,{fileName:'sample.txt',sizeBytes:bytes.length,sha256});assert.equal(reserve.status,201,await reserve.clone().text());
 const attachment=(await reserve.json()).attachmentId;
 const upload=await mf.dispatchFetch(`https://example.test${attachments}/${attachment}/content`,{method:'PUT',headers:{authorization:`Bearer ${creator}`},body:bytes});assert.equal(upload.status,200,await upload.text());
 let download=await call(`${attachments}/${attachment}/content`,'GET',assignee);assert.equal(download.status,200);assert.equal(await download.text(),'synthetic workerd attachment');
 const reassigned=await call('/api/tasks/workerd-task/assignment','POST',creator,{assigneeUpn:'other@example.test',expectedAssigneeUpn:'assignee@example.test'});assert.equal(reassigned.status,200,await reassigned.text());
 assert.equal((await call('/api/records/workerd-task','GET',assignee)).status,200);
 assert.equal((await call(`${attachments}/${attachment}/content`,'GET',assignee)).status,200);
 download=await call(`${attachments}/${attachment}/content`,'GET',other);assert.equal(download.status,200);assert.equal(await download.text(),'synthetic workerd attachment');

 // Exercise edits and deletions against real D1 trigger accounting and audit writes.
 const editable={...payload,recordId:'workerd-edit-delete',status:'Active'};
 assert.equal((await call('/api/records','POST',creator,editable)).status,201);
 const detail=await (await call('/api/records/workerd-edit-delete','GET',assignee)).json();
 const revision=detail.record.task_revision;
 const edited=await call('/api/records/workerd-edit-delete','PATCH',assignee,{kind:'tasks',action:'update_request',expectedTaskRevision:revision,payload:{title:'Edited in workerd'}});
 assert.equal(edited.status,200,await edited.clone().text());
 assert.equal((await call('/api/records/workerd-edit-delete','PATCH',assignee,{kind:'tasks',action:'update_request',expectedTaskRevision:revision,payload:{title:'Stale edit'}})).status,409);
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM task_sync_outbox WHERE record_id='workerd-edit-delete' AND operation='upsert'").first()).n,2,'creation and edit are queued once each');
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM record_versions WHERE record_id='workerd-edit-delete'").first()).n,1,'only the successful edit is audited');
 const currentDetail=await (await call('/api/records/workerd-edit-delete','GET',assignee)).json();
 const deletion=await call('/api/records/workerd-edit-delete?expectedTaskRevision='+currentDetail.record.task_revision,'DELETE',assignee);
 assert.equal(deletion.status,200,await deletion.clone().text());
 assert.equal((await deletion.json()).sync_status,'pending');
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM task_sync_outbox WHERE record_id='workerd-edit-delete' AND operation='delete'").first()).n,1);
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM record_versions WHERE record_id='workerd-edit-delete'").first()).n,2,'deletion is audited atomically');
 const shared={...payload,recordId:'workerd-shared',payload:{...payload.payload,taskVisibility:'all_staff'}};
 assert.equal((await call('/api/records','POST',creator,shared)).status,201);
 await db.prepare("INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)").bind('private-timesheet','creator','creator@example.test','Creator','timesheets','submission','Submitted','2026-12-01','2026-12-01',JSON.stringify({employeeName:'Creator'})).run();
 const links='/api/tasks/workerd-shared/links';
 assert.equal((await call(links,'POST',creator,{kind:'timesheets',sourceId:'private-timesheet'})).status,201);
 assert.equal((await call(links,'POST',assignee,{kind:'timesheets',sourceId:'private-timesheet'})).status,403);
 const creatorLinks=await (await call(links,'GET',creator)).json(),assigneeLinks=await (await call(links,'GET',assignee)).json();
 assert.equal(creatorLinks.links.length,1);assert.equal(assigneeLinks.links.length,0);assert.equal(assigneeLinks.some_unavailable,true);
 await db.prepare('UPDATE records SET owner_oid=?,owner_upn=? WHERE record_id=?').bind('other','other@example.test','private-timesheet').run();
 const revokedLinks=await (await call(links,'GET',creator)).json();assert.equal(revokedLinks.links.length,0);assert.equal(revokedLinks.some_unavailable,true,'source permission changes are rechecked');
 const enquiry={recordId:'enquiry-workerd-123456',mailbox:'intake@example.test',outlookMessageId:'synthetic-message',action:'website_enquiry',customerName:'Synthetic Customer',customerEmail:'customer@example.test',requestType:'General enquiry',message:'Please inspect synthetic equipment'};
 assert.equal((await call('/api/enquiries/intake','POST',other,enquiry)).status,403,'only configured intake identity may submit');
 const received=await call('/api/enquiries/intake','POST',creator,enquiry);assert.equal(received.status,201,await received.clone().text());
 const replay=await call('/api/enquiries/intake','POST',creator,enquiry);assert.equal(replay.status,200,await replay.clone().text());
 assert.equal((await call('/api/enquiries/intake','POST',creator,{...enquiry,message:'Different content'})).status,409);
 let queue;for(let i=0;i<40;i++){queue=await db.prepare('SELECT state,task_id FROM enquiry_task_queue WHERE enquiry_id=?').bind(enquiry.recordId).first();if(queue?.state==='created')break;await new Promise(resolve=>setTimeout(resolve,25));}
 assert.equal(queue?.state,'created','background intake conversion completes');
 const automatic=JSON.parse((await db.prepare('SELECT payload_json FROM records WHERE record_id=?').bind(queue.task_id).first()).payload_json);
 assert.equal(automatic.priority,'High');assert.equal(automatic.taskVisibility,'all_staff');assert.match(automatic.taskBody,/synthetic equipment/);
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='tasks' AND record_id=?").bind(queue.task_id).first()).n,1);
 // Browser uses real portal-api.js and portal.js; only identity is synthetic.
 const {chromium}=require('playwright');const root=process.cwd();
 const server=createServer((req,res)=>{let path=new URL(req.url,'http://localhost').pathname;if(path.endsWith('/'))path+='index.html';const file=resolve(root,'.'+path);if(!file.startsWith(root+'/')||!existsSync(file))return res.writeHead(404).end();res.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(file)]||'application/octet-stream');res.end(readFileSync(file));});
 await new Promise(resolveListen=>server.listen(0,'127.0.0.1',resolveListen));let browser;
 try {
  const origin=`http://127.0.0.1:${server.address().port}`;
  browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  await page.addInitScript(token=>{localStorage.setItem('gmt.portal.profile.v1',JSON.stringify({name:'Creator',username:'creator@example.test'}));window.GMT_PORTAL_AUTH={acquireToken:async()=>token};},creator);
  await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
  await page.route('**/auth.js?*',route=>route.fulfill({contentType:'application/javascript',body:"document.addEventListener('DOMContentLoaded',()=>document.querySelector('main').hidden=false)"}));
  await page.route('**/config.js',route=>route.fulfill({contentType:'application/javascript',body:"window.GMT_APP_CONFIG={portalApiEndpoint:'https://synthetic-api.invalid',portalApiScopes:['synthetic']};"}));
  await page.route('https://synthetic-api.invalid/**',async route=>{const req=route.request(),url=new URL(req.url()),headers={...req.headers()};delete headers.origin;const options={method:req.method(),headers};if(!['GET','HEAD'].includes(req.method())&&req.postDataBuffer())options.body=req.postDataBuffer();const reply=await mf.dispatchFetch('https://example.test'+url.pathname+url.search,options);await route.fulfill({status:reply.status,headers:{'access-control-allow-origin':origin,'access-control-allow-credentials':'true','content-type':reply.headers.get('content-type')||'application/octet-stream'},body:Buffer.from(await reply.arrayBuffer())});});
  await page.goto(origin+'/tasks/');await page.locator('#task-submit').waitFor({state:'visible'});await page.locator('#task-title').fill('Browser Worker task');await page.locator('#task-body').fill('Real browser and Worker');await page.locator('#task-assignee').selectOption('assignee@example.test');await page.locator('#task-files').setInputFiles({name:'browser.txt',mimeType:'text/plain',buffer:Buffer.from('browser synthetic file')});
  await page.locator('#task-submit').click();await page.locator('#task-form-status').filter({hasText:'Task saved in the portal'}).waitFor();
  const record=(await db.prepare("SELECT record_id,payload_json FROM records WHERE kind='tasks' AND json_extract(payload_json,'$.title')=?").bind('Browser Worker task').first());assert.ok(record);assert.equal(JSON.parse(record.payload_json).taskBody,'Real browser and Worker');
  const attached=await db.prepare("SELECT file_name,status FROM task_attachments WHERE record_id=?").bind(record.record_id).first();assert.equal(attached.file_name,'browser.txt');assert.equal(attached.status,'complete');
  let card=page.locator('#task-board .task-card').filter({hasText:'Browser Worker task'});
  await card.waitFor();
  await card.getByLabel('Task progress').selectOption('in_progress');await card.getByRole('button',{name:'Update progress'}).click();
  card=page.locator('#task-board .task-card').filter({hasText:'Browser Worker task'});await card.getByText('Progress: In progress').waitFor();
  await card.getByText('More task options').click();
  await card.getByLabel('Change assignee').selectOption('other@example.test');await card.getByRole('button',{name:'Update assignee'}).click();
  card=page.locator('#task-board .task-card').filter({hasText:'Browser Worker task'});await card.getByText(/other@example.test/).first().waitFor();
  await db.prepare("INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,record_date,submitted_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind('browser-timesheet','creator','creator@example.test','Creator','timesheets','submission','Submitted','2026-12-02','2026-12-02','2026-12-02',JSON.stringify({employeeName:'Creator'})).run();
  await card.getByLabel('Record type to add').selectOption('timesheets');await card.getByRole('button',{name:'Browse records for task'}).click();
  await card.getByRole('button',{name:/Link Timesheet/}).first().click();await card.getByRole('status').filter({hasText:'Record linked'}).waitFor();
  const linked=await db.prepare('SELECT source_id FROM task_record_links WHERE task_id=?').bind(record.record_id).first();assert.equal(linked.source_id,'browser-timesheet');
  const updated=JSON.parse((await db.prepare('SELECT payload_json FROM records WHERE record_id=?').bind(record.record_id).first()).payload_json);assert.equal(updated.taskProgress,'in_progress');assert.equal(updated.assigneeUpn,'other@example.test');
  assert.equal(await page.locator('#task-enquiry-queue').isHidden(),true,'ordinary staff do not see the enquiry queue');
  await db.prepare("INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)").bind('enquiry-pending-browser','unknown','unknown@example.test','Synthetic','enquiries','customer_enquiry','New','2026-12-02','2026-12-02',JSON.stringify({message:'Private synthetic details'})).run();
  await page.addInitScript(token=>{localStorage.setItem('gmt.portal.profile.v1',JSON.stringify({name:'Manager',username:'other@example.test'}));window.GMT_PORTAL_AUTH={acquireToken:async()=>token};},other);
  await page.reload();
  await page.locator('#task-enquiry-queue-status').filter({hasText:'1 customer enquiry is waiting to become a task.'}).waitFor();
  assert.doesNotMatch(await page.locator('#task-enquiry-queue').textContent(),/Private synthetic details/,'queue monitor does not expose enquiry content');
  await page.getByRole('button',{name:'Retry enquiry conversion'}).click();
  await page.locator('#task-enquiry-queue-status').filter({hasText:'Some enquiries still need attention'}).waitFor();
  const pendingAfterRetry=await db.prepare('SELECT state,attempts FROM enquiry_task_queue WHERE enquiry_id=?').bind('enquiry-pending-browser').first();
  assert.equal(pendingAfterRetry.state,'pending');assert.ok(pendingAfterRetry.attempts>=1,'retry was processed without exposing details');
  assert.equal((await call('/api/enquiries/intake/queue','GET',creator)).status,403,'queue endpoint remains restricted');
  await page.close();
 } finally {if(browser)await browser.close();await new Promise(done=>server.close(done));}
 console.log('Real task page, API client and bundled Worker: synthetic task, attachment, assignment, progress and linked record PASS (local workerd/D1/R2)');
} finally {await mf.dispose();}
