import {createHmac, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {join} from 'node:path';import {tmpdir} from 'node:os';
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
// Bytes must come from a fresh build of the exact Git commit and Cloudflare's
// authenticated version-content API respectively, not from Worker variables.
export function verifyDeployedArtifact(manifest,version,candidateBytes) {
  validateIsolation(manifest);
  if(!version || version.id!==manifest.versionId || !Buffer.isBuffer(candidateBytes) || !candidateBytes.length || !Array.isArray(version.modules) || version.modules.length!==1 || version.main_module!=='activity-isolated-gateway.js' || version.modules[0].name!==version.main_module || typeof version.modules[0].content_base64!=='string')fail('deployed artifact provenance unavailable');
  const encoded=version.modules[0].content_base64;
  if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))fail('deployed artifact encoding invalid');
  const remote=Buffer.from(encoded,'base64');
  if(remote.length!==candidateBytes.length || !timingSafeEqual(remote,candidateBytes))fail('deployed artifact differs from candidate build');
  return true;
}
export async function buildCandidateBundle(sha,cli) {
  if(!/^[a-f0-9]{40}$/.test(sha || '') || !cli)fail('invalid candidate build request');
  const dir=await mkdtemp(join(tmpdir(),'gmt-activity-candidate-')),run=promisify(execFile),archive=join(dir,'candidate.tar'),source=join(dir,'source'),out=join(dir,'bundle');
  const env={...process.env};delete env.GMT_ACTIVITY_ATTESTATION_SECRET;delete env.CLOUDFLARE_API_TOKEN;delete env.GMT_ACTIVITY_CLOUDFLARE_READ_TOKEN;
  try {
    let objectType;try {objectType=(await run('git',['cat-file','-t',sha],{env})).stdout.trim();}catch(_){fail('candidate Git commit could not be found');}
    if(objectType!=='commit')fail('candidate Git object is not a commit');
    await run('mkdir',['-p',source],{env});
    try {await run('git',['archive','--format=tar','--output',archive,sha],{env});}catch(_){fail('candidate Git commit could not be archived');}
    await run('tar',['-xf',archive,'-C',source],{env});
    const config=join(source,'activity-test-build.toml');
    await writeFile(config,'name = "gmt-activity-isolated-build"\nmain = "cloudflare-worker/test-only/activity-isolated-gateway.js"\ncompatibility_date = "2026-09-10"\n');
    await run(cli,['deploy','--dry-run','--config',config,'--outdir',out],{cwd:source,env,maxBuffer:2_000_000});
    return await readFile(join(out,'activity-isolated-gateway.js'));
  } finally {await rm(dir,{recursive:true,force:true});}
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
  const staff=await token('staff'),admin=await token('admin'),ordinary=await token('ordinary'),otherxero=await token('otherxero');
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
  const nextOperationId=randomUUID(),claimSignature=createHmac('sha256',secret).update(nonce+':claim:'+operationId+':'+nextOperationId).digest('hex');
  const claim=()=>fetchImpl(manifest.baseUrl+'/__activity-test/provider-claim',{method:'POST',headers:{'content-type':'application/json','X-GMT-Activity-Version':manifest.versionId},body:JSON.stringify({nonce,operationId,nextOperationId,signature:claimSignature}),redirect:'error'});
  if((await claim()).status!==409)fail('uncertain provider target was not locked');
  const reviewPath='/api/activity/operations/'+encodeURIComponent(operationId), reviewBody={decision:'effect_confirmed',note:'Checked the synthetic invoice history'};
  if((await call(reviewPath+'/resolve',ordinary,'POST',reviewBody)).status!==403)fail('provider review authorization failed');
  if((await call(reviewPath+'/resolve',staff,'POST',reviewBody)).status!==200)fail('provider review fixture failed');
  const oldRetry=await fetchImpl(manifest.baseUrl+'/__activity-test/provider-uncertain',{method:'POST',headers:{'content-type':'application/json','X-GMT-Activity-Version':manifest.versionId},body:JSON.stringify({nonce,operationId,signature:providerSignature}),redirect:'error'});
  if(!oldRetry.ok)fail('provider replay evidence unavailable');const oldEvidence=await oldRetry.json();if(oldEvidence.state!=='unresolved' || oldEvidence.calls!==1)fail('reviewed provider operation replayed');
  if((await claim()).status!==200)fail('reviewed provider target did not allow a new claim');
  if((await call(reviewPath+'/review',ordinary)).status!==403 || (await call(reviewPath+'/review',otherxero)).status!==404)fail('provider review read authorization failed');
  const review=await call(reviewPath+'/review',staff);if(review.status!==200 || (await review.json()).note!==reviewBody.note)fail('provider review evidence unavailable');
  const filtered=await call('/api/activity?scope=mine&type=xero_operation_reviewed&actor=staff',staff);
  if(filtered.status!==200)fail('activity filter fixture failed');
  const matching=(await filtered.json()).entries;
  if(!Array.isArray(matching) || !matching.some(e=>e.review_operation_id===operationId) || matching.some(e=>e.event_type!=='xero_operation_reviewed' || !String(e.actor_upn || '').includes('staff')))fail('activity type filter fixture failed');
  const excluded=await call('/api/activity?scope=mine&type=xero_operation_reviewed&actor=ordinary',staff);
  if(excluded.status!==200 || (await excluded.json()).entries?.length!==0)fail('activity actor filter fixture failed');
  const uploadId=randomUUID(),entryId=randomUUID(),uploadSignature=createHmac('sha256',secret).update(nonce+':upload:'+uploadId+':'+entryId).digest('hex');
  const seed=await fetchImpl(manifest.baseUrl+'/__activity-test/pending-image',{method:'POST',headers:{'content-type':'application/json','X-GMT-Activity-Version':manifest.versionId},body:JSON.stringify({nonce,uploadId,entryId,signature:uploadSignature}),redirect:'error'});
  if(!seed.ok)fail('pending image fixture unavailable');
  const imagePath='/api/activity/pending-images/'+encodeURIComponent(uploadId)+'/evidence';
  if((await call(imagePath,ordinary)).status!==403 || (await call(imagePath,otherxero)).status!==404)fail('pending image authorization failed');
  const image=await call(imagePath,staff);if(image.status!==200)fail('pending image evidence unavailable');
  const imageData=await image.json();if(imageData.object!=='present' || imageData.record!=='missing' || JSON.stringify(imageData).includes('CellImages'))fail('pending image evidence invalid');
  return {ok:true,checks:['session-idempotency','personal-scope','shared-scope','timesheet','reconciliation','rollback','provider-uncertain','provider-review','activity-filters','pending-image-evidence']};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if(!process.env.GMT_ACTIVITY_ISOLATION_MANIFEST)fail('isolated manifest is required');
    const manifest=JSON.parse(await readFile(process.env.GMT_ACTIVITY_ISOLATION_MANIFEST,'utf8'));
    validateIsolation(manifest);
    const cli=process.env.GMT_WRANGLER_BIN,readToken=process.env.GMT_ACTIVITY_CLOUDFLARE_READ_TOKEN;
    if(!cli || !readToken)fail('deployed artifact provenance requires Wrangler and an independently scoped Cloudflare read token');
    const candidateBytes=await buildCandidateBundle(manifest.candidateSha,cli);
    const response=await fetch(`https://api.cloudflare.com/client/v4/accounts/${manifest.accountId}/workers/workers/${manifest.workerName}/versions/${manifest.versionId}`,{headers:{Authorization:'Bearer '+readToken,Accept:'application/json'},redirect:'error'});
    if(!response.ok)fail('deployed artifact provenance could not be read from Cloudflare');
    const envelope=await response.json();if(!envelope?.success)fail('deployed artifact provenance request failed');
    verifyDeployedArtifact(manifest,envelope.result,candidateBytes);
    const childEnv={...process.env,CLOUDFLARE_ACCOUNT_ID:manifest.accountId,CLOUDFLARE_API_TOKEN:readToken};
    delete childEnv.GMT_ACTIVITY_ATTESTATION_SECRET;delete childEnv.GMT_ACTIVITY_CLOUDFLARE_READ_TOKEN;
    const execute=promisify(execFile),options={env:childEnv,maxBuffer:4_000_000};
    const [versionRaw,deploymentsRaw]=await Promise.all([execute(cli,['versions','view',manifest.versionId,'--name',manifest.workerName,'--json'],options),execute(cli,['deployments','list','--name',manifest.workerName,'--json'],options)]);
    const control={accountId:manifest.accountId,workerName:manifest.workerName,version:JSON.parse(versionRaw.stdout),deployments:JSON.parse(deploymentsRaw.stdout)};
    const result=await runHostedContract(manifest,process.env.GMT_ACTIVITY_ATTESTATION_SECRET || '',fetch,control);
    if (!result.ok) throw new Error('Hosted contract did not pass');
    console.log('Isolated hosted activity contract passed: '+result.checks.join(', '));
  } catch(error) {console.error(error.message);process.exitCode=1;}
}
