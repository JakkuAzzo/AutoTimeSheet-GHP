import {createHmac, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const productionDatabase='911701fb-bad4-4615-a715-98f92b41144c';
const fail=message=>{throw new Error('Isolation check: '+message);};
export function validateIsolation(m) {
  if (!m || typeof m!=='object') fail('invalid manifest');
  let url;try {url=new URL(m.baseUrl);}catch(_){fail('invalid URL');}
  if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash || url.pathname!=='/')fail('invalid isolated URL');
  if(!/^gmt-activity-isolated-[a-z0-9-]+$/.test(m.workerName || '') || !url.hostname.startsWith(m.workerName+'.') || !url.hostname.endsWith('.workers.dev'))fail('production or non-isolated Worker');
  if(!/^[a-f0-9]{32}$/.test(m.accountId || '') || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(m.versionId || '') || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(m.databaseId || '') || m.databaseId.toLowerCase()===productionDatabase || !/^activity-fixture-[a-z0-9-]{4,80}$/.test(m.databaseMarker || '') || !/^[a-f0-9]{40}$/.test(m.candidateSha || ''))fail('invalid or production resource identity');
  if(m.dispatchEnabled!==false || m.providerMode!=='mock')fail('isolated dispatch and provider flags required');
  const keys=['baseUrl','accountId','workerName','versionId','databaseId','databaseMarker','candidateSha','dispatchEnabled','providerMode'];
  if(Object.keys(m).some(k=>!keys.includes(k)) || keys.some(k=>!Object.hasOwn(m,k)))fail('invalid manifest fields');
  return true;
}
export function validateControlPlane(manifest,control) {
  validateIsolation(manifest);
  if(!control || control.accountId!==manifest.accountId || control.workerName!==manifest.workerName || control.version?.id!==manifest.versionId) fail('control-plane identity mismatch');
  const bindings=control.version.resources?.bindings;
  if(!Array.isArray(bindings) || bindings.some(b=>!['plain_text','secret_text','d1','version_metadata'].includes(b.type))) fail('unexpected Worker binding');
  const databases=bindings.filter(b=>b.type==='d1');
  if(databases.length!==1 || databases[0].name!=='DB' || databases[0].database_id!==manifest.databaseId)fail('D1 binding mismatch');
  const expected={ACTIVITY_TEST_ONLY:'true',DISPATCH_ENABLED:'false',PROVIDER_MODE:'mock',ACTIVITY_TEST_MARKER:manifest.databaseMarker,ACTIVITY_TEST_DATABASE_ID:manifest.databaseId,ACTIVITY_TEST_CANDIDATE_SHA:manifest.candidateSha,ACTIVITY_TEST_WORKER_NAME:manifest.workerName,ACTIVITY_TEST_ACCOUNT_ID:manifest.accountId,ACTIVITY_TEST_BASE:manifest.baseUrl};
  for(const [name,value] of Object.entries(expected)) {const binding=bindings.find(b=>b.name===name);if(!binding || binding.type!=='plain_text' || binding.text!==value)fail('test binding mismatch: '+name);}
  const allowedNames=new Set([...Object.keys(expected),'DB','CF_VERSION_METADATA','ACTIVITY_TEST_SECRET','ACTIVITY_TEST_PRIVATE_JWK']);
  if(bindings.some(b=>!allowedNames.has(b.name)) || new Set(bindings.map(b=>b.name)).size!==bindings.length)fail('unexpected or duplicate Worker binding');
  if(bindings.some(b=>b.name==='ACTIVITY_TEST_LOCAL'))fail('local-only flag on hosted Worker');
  for(const name of ['ACTIVITY_TEST_SECRET','ACTIVITY_TEST_PRIVATE_JWK']) if(!bindings.some(b=>b.name===name && b.type==='secret_text'))fail('test secret binding missing');
  if(!bindings.some(b=>b.name==='CF_VERSION_METADATA' && b.type==='version_metadata'))fail('version metadata binding missing');
  const deployments=Array.isArray(control.deployments) ? [...control.deployments].sort((a,b)=>String(b.created_on).localeCompare(String(a.created_on))) : [];
  const versions=deployments[0]?.versions;
  if(!Array.isArray(versions) || versions.length!==1 || versions[0].version_id!==manifest.versionId || versions[0].percentage!==100)fail('active deployment is not the isolated candidate');
  return true;
}
export async function runHostedContract(manifest,secret,fetchImpl=fetch,control) {
  validateIsolation(manifest);
  validateControlPlane(manifest,control);
  if(typeof secret!=='string' || secret.length<32)fail('invalid attestation secret');
  const nonce=randomBytes(24).toString('hex');
  const response=await fetchImpl(manifest.baseUrl+'/__activity-test/attest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({nonce}),redirect:'error'});
  if(!response.ok)fail('attestation unavailable');
  const body=await response.json().catch(()=>null),expected={baseUrl:manifest.baseUrl,accountId:manifest.accountId,workerName:manifest.workerName,versionId:manifest.versionId,databaseId:manifest.databaseId,databaseMarker:manifest.databaseMarker,candidateSha:manifest.candidateSha,dispatchEnabled:manifest.dispatchEnabled,providerMode:manifest.providerMode,nonce};
  if(!body || JSON.stringify(body.proof)!==JSON.stringify(expected) || !/^[a-f0-9]{64}$/.test(body.signature || ''))fail('attestation mismatch');
  const actual=Buffer.from(body.signature,'hex'),digest=createHmac('sha256',secret).update(JSON.stringify(expected)).digest();
  if(actual.length!==digest.length || !timingSafeEqual(actual,digest))fail('attestation signature mismatch');
  async function token(role) {
    const signature=createHmac('sha256',secret).update(nonce+':'+role).digest('hex');
    const response=await fetchImpl(manifest.baseUrl+'/__activity-test/token',{method:'POST',headers:{'content-type':'application/json','X-GMT-Activity-Version':manifest.versionId},body:JSON.stringify({nonce,role,signature}),redirect:'error'});
    if (!response.ok) fail('synthetic principal unavailable');
    const result=await response.json();if(typeof result.token!=='string' || !result.token) fail('invalid synthetic principal');return result.token;
  }
  const staff=await token('staff'),admin=await token('admin');
  async function call(path,bearer,method='GET',payload) {
    return fetchImpl(manifest.baseUrl+path,{method,headers:{Authorization:'Bearer '+bearer,'content-type':'application/json','X-GMT-Activity-Version':manifest.versionId},...(payload ? {body:JSON.stringify(payload)} : {}),redirect:'error'});
  }
  const before=await call('/api/activity?scope=mine',staff);
  if(before.status!==200)fail('synthetic baseline unavailable');
  const baseline=await before.json();
  if(!Array.isArray(baseline.entries) || baseline.entries.some(e=>!Number.isSafeInteger(e.id) || e.id<1))fail('synthetic baseline invalid');
  const baselineMax=Math.max(0,...baseline.entries.map(e=>e.id));
  const sessionId=randomUUID(), recordId='activity-fixture-'+randomUUID(), noteId=randomUUID();
  for(let attempt=0;attempt<2;attempt++) {const result=await call('/api/activity/session',staff,'POST',{sessionId});if(result.status!==200)fail('session fixture failed');}
  const saved=await call('/api/records',staff,'POST',{recordId,kind:'timesheets',action:'submission',status:'Submitted',payload:{}});
  if(saved.status!==201)fail('timesheet fixture failed');
  const note=await call('/api/xero/receivables/cell-records/activity-test-invoice',staff,'POST',{id:noteId,tenant_id:'activity-test-tenant',field:'notes',title:'Fixture',message:'Synthetic fixture'});
  if(note.status!==201)fail('reconciliation fixture failed');
  const personal=await call('/api/activity?scope=mine',staff), denied=await call('/api/activity?scope=all',staff), shared=await call('/api/activity?scope=all',admin);
  if(personal.status!==200 || denied.status!==403 || shared.status!==200)fail('activity access fixture failed');
  const mine=await personal.json(),all=await shared.json();
  if(!Array.isArray(mine.entries) || !Array.isArray(all.entries)) fail('synthetic activity evidence incomplete');
  const newEntries=mine.entries.filter(e=>Number.isSafeInteger(e.id) && e.id>baselineMax);
  if(newEntries.filter(e=>e.event_type==='login').length!==1 || !newEntries.some(e=>e.event_type==='timesheet_submitted' && e.target_id===recordId) || newEntries.filter(e=>e.event_type==='receivables_entry_added').length!==1 || !all.entries.some(e=>e.target_id===recordId)) fail('synthetic activity evidence incomplete');
  const rollbackId='activity-fixture-rollback-'+randomUUID();
  const rollback=await call('/api/records',staff,'POST',{recordId:rollbackId,kind:'timesheets',action:'submission',status:'Submitted',payload:{}});
  if(rollback.status!==500 || (await call('/api/records/'+encodeURIComponent(rollbackId),staff)).status!==404) fail('hosted rollback fixture failed');
  const operationId=randomUUID(),providerSignature=createHmac('sha256',secret).update(nonce+':provider:'+operationId).digest('hex');
  for(let attempt=0;attempt<2;attempt++) {
    const result=await fetchImpl(manifest.baseUrl+'/__activity-test/provider-uncertain',{method:'POST',headers:{'content-type':'application/json','X-GMT-Activity-Version':manifest.versionId},body:JSON.stringify({nonce,operationId,signature:providerSignature}),redirect:'error'});
    if(!result.ok)fail('provider uncertainty fixture unavailable');
    const evidence=await result.json();if(evidence.state!=='unresolved' || evidence.calls!==1)fail('provider retry was not safely blocked');
  }
  return {ok:true,checks:['session-idempotency','personal-scope','shared-scope','timesheet','reconciliation','rollback','provider-uncertain']};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if(!process.env.GMT_ACTIVITY_ISOLATION_MANIFEST)fail('isolated manifest is required');
    const manifest=JSON.parse(await readFile(process.env.GMT_ACTIVITY_ISOLATION_MANIFEST,'utf8'));
    const cli=process.env.GMT_WRANGLER_BIN;if(!cli)fail('local Wrangler binary is required for control-plane verification');
    const childEnv={...process.env,CLOUDFLARE_ACCOUNT_ID:manifest.accountId};
    delete childEnv.GMT_ACTIVITY_ATTESTATION_SECRET;
    const execute=promisify(execFile),options={env:childEnv,maxBuffer:4_000_000};
    const [versionRaw,deploymentsRaw]=await Promise.all([execute(cli,['versions','view',manifest.versionId,'--name',manifest.workerName,'--json'],options),execute(cli,['deployments','list','--name',manifest.workerName,'--json'],options)]);
    const control={accountId:manifest.accountId,workerName:manifest.workerName,version:JSON.parse(versionRaw.stdout),deployments:JSON.parse(deploymentsRaw.stdout)};
    const result=await runHostedContract(manifest,process.env.GMT_ACTIVITY_ATTESTATION_SECRET || '',fetch,control);
    if (!result.ok) throw new Error('Hosted contract did not pass');
    console.log('Isolated hosted activity contract passed: '+result.checks.join(', '));
  } catch(error) {console.error(error.message);process.exitCode=1;}
}
