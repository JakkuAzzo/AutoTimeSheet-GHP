import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

for(const key of ['GMT_LIVE_BUNDLE','GMT_SCHEMA_SNAPSHOT','GMT_SCHEMA_VIEWS','GMT_MINIFLARE_MODULE','GMT_ESBUILD_MODULE']) if(!process.env[key]) throw new Error(`Missing ${key}`);
const require=createRequire(import.meta.url);
const {Miniflare,convertV4MiniflareOptions}=require(process.env.GMT_MINIFLARE_MODULE);
const {build}=require(process.env.GMT_ESBUILD_MODULE);
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'baseline-test',alg:'RS256',use:'sig'};
const prefix=`globalThis.fetch=async input=>{const url=typeof input==='string'?input:input.url;if(url==='https://login.microsoftonline.com/synthetic-tenant/discovery/v2.0/keys')return Response.json({keys:[${JSON.stringify(jwk)}]});throw new Error('External requests disabled in baseline comparison')};\n`;
const candidate=(await build({entryPoints:['cloudflare-worker/src/index.js'],bundle:true,format:'esm',platform:'browser',write:false,logLevel:'silent'})).outputFiles[0].text;
const versions=[readFileSync(process.env.GMT_LIVE_BUNDLE,'utf8'),candidate];
const schema=[...JSON.parse(readFileSync(process.env.GMT_SCHEMA_SNAPSHOT,'utf8')),...JSON.parse(readFileSync(process.env.GMT_SCHEMA_VIEWS,'utf8'))];
const generated=new Set(['sqlite_sequence','job_card_archive_fts_config','job_card_archive_fts_content','job_card_archive_fts_data','job_card_archive_fts_docsize','job_card_archive_fts_idx']);
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
async function token(oid,upn){const h=encode({alg:'RS256',kid:'baseline-test'}),p=encode({tid:'synthetic-tenant',aud:'synthetic-audience',iss:'https://login.microsoftonline.com/synthetic-tenant/v2.0',exp:Math.floor(Date.now()/1000)+300,oid,preferred_username:upn,name:'Synthetic'});return `${h}.${p}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(`${h}.${p}`))).toString('base64url')}`;}
const owner=await token('owner','owner@example.test'),staff=await token('staff','staff@example.test');
const runs=[];
for(const code of versions){
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:prefix+code,compatibilityDate:'2026-09-10',d1Databases:['DB'],bindings:{ENTRA_TENANT_ID:'synthetic-tenant',ENTRA_AUDIENCES:'synthetic-audience',TASK_STAFF_UPNS:'owner@example.test,staff@example.test',STAFF_DIRECTORY_JSON:'[]'}}));
 try {
  const db=await mf.getD1Database('DB');for(const object of schema)if(!generated.has(object.name)&&!object.name.startsWith('_cf_'))await db.prepare(object.sql).run();
  for(const name of ['0057_task_attachments.sql','0058_task_record_links.sql','0059_enquiry_task_queue.sql','0060_task_estimate_refs.sql']){let statement='',trigger=false;for(const line of readFileSync(new URL('../cloudflare-worker/migrations/'+name,import.meta.url),'utf8').split('\n')){if(/^\s*(--|PRAGMA\b)/i.test(line)||!line.trim())continue;statement+=line+'\n';if(/^\s*CREATE\s+TRIGGER\b/i.test(line))trigger=true;if((trigger&&/^\s*END;\s*$/i.test(line))||(!trigger&&/;\s*$/.test(line))){await db.prepare(statement).run();statement='';trigger=false;}}assert.equal(statement.trim(),'');}
  const add=async(id,kind,payload)=>db.prepare('INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,submitted_at,updated_at,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(id,'owner','owner@example.test','Synthetic Owner',kind,kind==='job-cards'?'submission':'submission','Submitted','2026-12-14','2026-12-14',JSON.stringify(payload)).run();
  await add('synthetic-job','job-cards',{jobReference:'SYNTHETIC-001',description:'Fictional job'});await add('synthetic-sheet','timesheets',{employeeName:'Synthetic Owner'});
  async function get(path,bearer){const response=await mf.dispatchFetch('https://example.test'+path,{headers:{authorization:`Bearer ${bearer}`}});return {status:response.status,body:await response.json()};}
  const ownerJob=await get('/api/records/synthetic-job',owner),staffJob=await get('/api/records/synthetic-job',staff),staffSheet=await get('/api/records/synthetic-sheet',staff),history=await get('/api/history?kind=job-cards',staff);
  runs.push({ownerJob:ownerJob.status,staffJob:staffJob.status,staffSheet:staffSheet.status,jobReference:ownerJob.body.payload?.jobReference,historyStatus:history.status,historyIds:history.body.records?.map(row=>row.source_record_id).sort()});
 } finally {await mf.dispose();}
}
assert.deepEqual(runs[1],runs[0],'candidate preserves observed baseline job-card sharing and timesheet privacy');
assert.equal(runs[0].ownerJob,200);assert.equal(runs[0].staffJob,403);assert.equal(runs[0].staffSheet,403);assert.deepEqual(runs[0].historyIds,['synthetic-job']);
console.log('Deployed Worker and candidate agree on synthetic job-card access and timesheet privacy: PASS');
