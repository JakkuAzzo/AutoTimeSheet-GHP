import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
if (!process.env.GMT_MINIFLARE_MODULE || !process.env.GMT_ESBUILD_MODULE) throw new Error('Set GMT_MINIFLARE_MODULE and GMT_ESBUILD_MODULE');
const { Miniflare, convertV4MiniflareOptions } = require(process.env.GMT_MINIFLARE_MODULE);
const { build } = require(process.env.GMT_ESBUILD_MODULE);
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'cors-test', alg: 'RS256', use: 'sig' };
const bundled = await build({ entryPoints: ['cloudflare-worker/src/index.js'], bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent' });
const prefix = `globalThis.fetch=async input=>{const url=typeof input==='string'?input:input.url;if(url==='https://login.microsoftonline.com/synthetic-tenant/discovery/v2.0/keys')return Response.json({keys:[${JSON.stringify(jwk)}]});throw new Error('External requests disabled')};\n`;
const origin = 'https://portal.example.test';
const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: prefix + bundled.outputFiles[0].text, compatibilityDate: '2026-09-10', d1Databases: ['DB'], r2Buckets: ['TASK_ATTACHMENTS'], bindings: { ENTRA_TENANT_ID: 'synthetic-tenant', ENTRA_AUDIENCES: 'synthetic-audience', TASK_STAFF_UPNS: 'creator@example.test', SUBMISSIONS_ADMIN_UPNS: 'creator@example.test', ALLOWED_ORIGINS: origin, ENQUIRY_INTAKE_OIDS:'creator', ENQUIRY_INTAKE_MAILBOXES:'info@example.test', ENQUIRY_INTAKE_AUDIENCES:'synthetic-audience', ENQUIRY_INTAKE_CLIENT_IDS:'synthetic-client', ENQUIRY_INTAKE_SCOPE:'intake.write', ENQUIRY_TASK_VISIBILITY:'all_staff' } }));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const head = encode({ alg: 'RS256', kid: 'cors-test' });
const body = encode({ tid: 'synthetic-tenant', aud: 'synthetic-audience', iss: 'https://login.microsoftonline.com/synthetic-tenant/v2.0', exp: Math.floor(Date.now() / 1000) + 300, oid: 'creator', preferred_username: 'creator@example.test', name: 'Synthetic Creator', azp:'synthetic-client', scp:'intake.write' });
const token = `${head}.${body}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${head}.${body}`))).toString('base64url')}`;

try {
  const db = await mf.getD1Database('DB');
  await db.exec("CREATE TABLE records(record_id TEXT PRIMARY KEY,owner_oid TEXT,owner_upn TEXT,employee_name TEXT,kind TEXT,action TEXT,status TEXT,start_date TEXT,end_date TEXT,record_date TEXT,submitted_at TEXT,updated_at TEXT,issue TEXT,payload_json TEXT); CREATE TABLE record_versions(record_id TEXT,owner_oid TEXT,payload_json TEXT,changed_at TEXT,changed_by_oid TEXT); CREATE TABLE pay_month_start_settings(month_key TEXT,start_date TEXT); CREATE TABLE dispatch_queue(record_id TEXT,status TEXT,queued_at TEXT,updated_at TEXT,attempts INTEGER,next_attempt_at TEXT,last_sent_at TEXT,last_error TEXT)");
  for (const name of ['0057_task_attachments.sql', '0058_task_record_links.sql', '0059_enquiry_task_queue.sql', '0061_task_sync_outbox.sql']) {
    const migration = await readFile('cloudflare-worker/migrations/' + name, 'utf8');
    let statement = '', trigger = false;
    for (const line of migration.split('\n')) {
      if (/^\s*(--|PRAGMA\b)/i.test(line) || !line.trim()) continue;
      statement += line + '\n';
      if (/^\s*CREATE\s+TRIGGER\b/i.test(line)) trigger = true;
      if ((trigger && /^\s*END;\s*$/i.test(line)) || (!trigger && /;\s*$/.test(line))) { await db.prepare(statement).run(); statement = ''; trigger = false; }
    }
    assert.equal(statement.trim(), '');
  }
  const request = (path, method, requestOrigin, data, contentType) => mf.dispatchFetch('https://api.example.test' + path, { method, headers: { origin: requestOrigin, authorization: `Bearer ${token}`, ...(contentType ? { 'content-type': contentType } : {}) }, ...(data === undefined ? {} : { body: data }) });
  const cors = response => { assert.equal(response.headers.get('access-control-allow-origin'), origin); assert.equal(response.headers.get('access-control-allow-credentials'), 'true'); assert.match(response.headers.get('vary') || '', /origin/i); };
  const enquiryMessage='⚡'.repeat(200000);
  const enquiry={recordId:'enquiry-workerd-long-123456',mailbox:'info@example.test',outlookMessageId:'synthetic-long',action:'website_enquiry',customerName:'Synthetic',customerEmail:'customer@example.test',requestType:'Repair',message:enquiryMessage};
  const intake=()=>request('/api/enquiries/intake','POST',origin,JSON.stringify(enquiry),'application/json');
  const accepted=await intake();assert.equal(accepted.status,201,await accepted.clone().text());
  assert.equal((await intake()).status,200,'runtime intake replay is idempotent');
  const retry=await request('/api/enquiries/intake/queue/retry','POST',origin);
  assert.equal(retry.status,200,await retry.clone().text());
  const conversion=await db.prepare('SELECT q.state,q.task_id,t.payload_json FROM enquiry_task_queue q JOIN records t ON t.record_id=q.task_id WHERE q.enquiry_id=?').bind(enquiry.recordId).first();
  assert.equal(conversion.state,'created');assert.equal(JSON.parse(conversion.payload_json).priority,'High');
  assert.ok(JSON.parse(conversion.payload_json).taskBody.endsWith(enquiryMessage),'D1 task retains the complete source');
  const convertedDetail=await request('/api/records/'+conversion.task_id,'GET',origin);
  assert.equal(convertedDetail.status,200);assert.ok((await convertedDetail.json()).payload.taskBody.endsWith(enquiryMessage));
  for(let i=0;i<51;i++){
    const id=`synthetic-queue-${String(i).padStart(2,'0')}`;
    await db.prepare("INSERT INTO records(record_id,owner_oid,owner_upn,kind,status,payload_json) VALUES (?,?,?,?,?,?)").bind(id,'creator','creator@example.test','enquiries','New','{}').run();
    await db.prepare('UPDATE enquiry_task_queue SET queued_at=?,last_error=? WHERE enquiry_id=?').bind(`0000-${String(i).padStart(2,'0')}`,i===50?'Message exceeds task body limit':null,id).run();
  }
  const queue=await request('/api/enquiries/intake/queue','GET',origin);
  assert.equal(queue.status,200,await queue.clone().text());cors(queue);
  const queueBody=await queue.json();
  assert.equal(queueBody.pending.length,50);assert.equal(queueBody.has_more,true);
  assert.ok(queueBody.pending.every(row=>!row.last_error));
  assert.deepEqual(queueBody.attention,{failed:1,oversized:1},'D1 counts failures outside the sample');
  const preflight = await mf.dispatchFetch('https://api.example.test/api/tasks/cors-task/attachments', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,content-type' } });
  assert.equal(preflight.status, 204); cors(preflight);
  assert.match(preflight.headers.get('access-control-allow-methods'), /PUT/);
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/i);
  const sharePointPreflight = await mf.dispatchFetch('https://api.example.test/api/tasks/link-candidates?kind=timesheets-sharepoint', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization,x-gmt-sharepoint-authorization' } });
  assert.equal(sharePointPreflight.status, 204); cors(sharePointPreflight);
  assert.match(sharePointPreflight.headers.get('access-control-allow-headers'), /x-gmt-sharepoint-authorization/i);
  const blocked = await request('/api/health', 'GET', 'https://untrusted.example.test');
  assert.equal(blocked.status, 403); assert.equal(blocked.headers.get('access-control-allow-origin'), null);
  const longBody = '⚡'.repeat(200000);
  const create = await request('/api/records', 'POST', origin, JSON.stringify({ recordId: 'cors-task', kind: 'tasks', action: 'create_request', status: 'Pending approval', payload: { title: 'Synthetic CORS task', taskVisibility: 'all_staff', taskBody: longBody } }), 'application/json');
  assert.equal(create.status, 201, await create.clone().text()); cors(create);
  await db.prepare("INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .bind('ownerless-task','','creator@example.test','Synthetic','tasks','create_request','Pending approval','2026-12-16','2026-12-16',JSON.stringify({title:'Ownerless synthetic task',taskVisibility:'all_staff'})).run();
  const history = await request('/api/history?kind=tasks', 'GET', origin);
  assert.equal(history.status, 200, await history.clone().text());
  const listed = await history.json();
  assert.ok(listed.records.some(row => row.source_record_id === 'cors-task'), 'the valid task is visible through the real history endpoint');
  const taskPreview = listed.records.find(row => row.source_record_id === 'cors-task');
  assert.equal(taskPreview.task_body.length, 32000); assert.equal(taskPreview.task_body_truncated, true);
  const fullTask = await request('/api/records/cors-task', 'GET', origin);
  assert.equal(fullTask.status, 200); assert.equal((await fullTask.json()).payload.taskBody, longBody);
  assert.ok(!listed.records.some(row => row.source_record_id === 'ownerless-task'), 'a task without a creator stays out of history');
  assert.equal((await request('/api/records/ownerless-task', 'GET', origin)).status, 403, 'the same malformed task is not readable directly');
  const bytes = new TextEncoder().encode('Synthetic CORS attachment');
  const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  const path = '/api/tasks/cors-task/attachments';
  const reserve = await request(path, 'POST', origin, JSON.stringify({ fileName: 'cors.txt', sizeBytes: bytes.length, sha256 }), 'application/json');
  assert.equal(reserve.status, 201, await reserve.clone().text()); cors(reserve);
  const id = (await reserve.json()).attachmentId;
  const upload = await request(`${path}/${id}/content`, 'PUT', origin, bytes, 'application/octet-stream');
  assert.equal(upload.status, 200, await upload.clone().text()); cors(upload);
  const download = await request(`${path}/${id}/content`, 'GET', origin);
  assert.equal(download.status, 200); cors(download); assert.deepEqual(new Uint8Array(await download.arrayBuffer()), bytes);
  const missing = await request('/api/records/missing', 'GET', origin);
  assert.equal(missing.status, 404); cors(missing);
  console.log('Synthetic Worker queue aggregate, CORS, task creation and attachment round trip: PASS');
} finally { await mf.dispose(); }
