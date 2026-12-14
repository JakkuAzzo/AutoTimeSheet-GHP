import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const productionDatabase='911701fb-bad4-4615-a715-98f92b41144c';
const fail=message=>{throw new Error('Isolation check: '+message);};
export function validateIsolation(m) {
  if (!m || typeof m!=='object') fail('invalid manifest');
  let url;try {url=new URL(m.baseUrl);}catch(_){fail('invalid URL');}
  if(url.protocol!=='https:' || url.username || url.password || url.search || url.hash || url.pathname!=='/')fail('invalid isolated URL');
  if(!/^gmt-activity-isolated-[a-z0-9-]+$/.test(m.workerName || '') || !url.hostname.startsWith(m.workerName+'.') || !url.hostname.endsWith('.workers.dev'))fail('production or non-isolated Worker');
  if(!/^[a-f0-9]{32}$/.test(m.accountId || '') || !/^[a-f0-9-]{36}$/i.test(m.versionId || '') || !/^[a-f0-9-]{36}$/i.test(m.databaseId || '') || m.databaseId.toLowerCase()===productionDatabase || !/^activity-fixture-[a-z0-9-]{4,80}$/.test(m.databaseMarker || '') || !/^[a-f0-9]{40}$/.test(m.candidateSha || ''))fail('invalid or production resource identity');
  if(m.dispatchEnabled!==false || m.providerMode!=='mock')fail('isolated dispatch and provider flags required');
  const keys=['baseUrl','accountId','workerName','versionId','databaseId','databaseMarker','candidateSha','dispatchEnabled','providerMode'];
  if(Object.keys(m).some(k=>!keys.includes(k)) || keys.some(k=>!Object.hasOwn(m,k)))fail('invalid manifest fields');
  return true;
}
export async function runHostedContract(manifest,secret,fetchImpl=fetch) {
  validateIsolation(manifest);
  if(typeof secret!=='string' || secret.length<32)fail('invalid attestation secret');
  const nonce=randomBytes(24).toString('hex');
  const response=await fetchImpl(manifest.baseUrl+'/__activity-test/attest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({nonce}),redirect:'error'});
  if(!response.ok)fail('attestation unavailable');
  const body=await response.json().catch(()=>null),expected={...manifest,nonce};
  if(!body || JSON.stringify(body.proof)!==JSON.stringify(expected) || !/^[a-f0-9]{64}$/.test(body.signature || ''))fail('attestation mismatch');
  const actual=Buffer.from(body.signature,'hex'),digest=createHmac('sha256',secret).update(JSON.stringify(expected)).digest();
  if(actual.length!==digest.length || !timingSafeEqual(actual,digest))fail('attestation signature mismatch');
  // A self-reported fixture result is not hosted end-to-end evidence. Until a
  // synthetic-principal adapter exists this gate performs no business writes.
  throw new Error('Hosted test adapter not configured; no hosted mutations were attempted');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if(!process.env.GMT_ACTIVITY_ISOLATION_MANIFEST)fail('isolated manifest is required');
    const manifest=JSON.parse(await readFile(process.env.GMT_ACTIVITY_ISOLATION_MANIFEST,'utf8'));
    await runHostedContract(manifest,process.env.GMT_ACTIVITY_ATTESTATION_SECRET || '');
  } catch(error) {console.error(error.message);process.exitCode=1;}
}
