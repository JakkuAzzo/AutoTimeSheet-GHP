import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {mkdtemp,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {spawnSync} from 'node:child_process';
import {validateIsolation, validateControlPlane, runHostedContract, verifyDeployedArtifact} from './activity-hosted-contract.mjs';
const good={baseUrl:'https://gmt-activity-isolated-20261214.raspy-breeze-e230.workers.dev',accountId:'a'.repeat(32),workerName:'gmt-activity-isolated-20261214',versionId:'11111111-1111-4111-8111-111111111111',databaseId:'22222222-2222-4222-8222-222222222222',databaseMarker:'activity-fixture-7f14',candidateSha:'a'.repeat(40),dispatchEnabled:false,providerMode:'mock'};
assert.doesNotThrow(()=>validateIsolation(good));
const temp=await mkdtemp(join(tmpdir(),'gmt-hosted-provenance-')),manifestPath=join(temp,'manifest.json');await writeFile(manifestPath,JSON.stringify(good));
const cliRun=spawnSync(process.execPath,[new URL('./activity-hosted-contract.mjs',import.meta.url).pathname],{env:{...process.env,GMT_ACTIVITY_ISOLATION_MANIFEST:manifestPath,GMT_WRANGLER_BIN:process.execPath,GMT_ACTIVITY_CLOUDFLARE_READ_TOKEN:'',GMT_ACTIVITY_ATTESTATION_SECRET:'test-secret-with-at-least-32-bytes-long'},encoding:'utf8'});
assert.notEqual(cliRun.status,0);assert.match(cliRun.stderr,/deployed artifact provenance/i);
const moduleBytes=Buffer.from('candidate-bundle');const versionArtifact={id:good.versionId,main_module:'activity-isolated-gateway.js',modules:[{name:'activity-isolated-gateway.js',content_base64:moduleBytes.toString('base64')}]};
assert.doesNotThrow(()=>verifyDeployedArtifact(good,versionArtifact,moduleBytes));
assert.throws(()=>verifyDeployedArtifact(good,{...versionArtifact,modules:[{...versionArtifact.modules[0],content_base64:Buffer.from('different').toString('base64')}]},moduleBytes),/artifact/i);
assert.throws(()=>verifyDeployedArtifact(good,{...versionArtifact,modules:[...versionArtifact.modules,{name:'extra.js',content_base64:'YQ=='}]},moduleBytes),/artifact/i);
const control={accountId:good.accountId,workerName:good.workerName,version:{id:good.versionId,resources:{bindings:[{name:'DB',type:'d1',database_id:good.databaseId},{name:'CF_VERSION_METADATA',type:'version_metadata'},...Object.entries({ACTIVITY_TEST_ONLY:'true',DISPATCH_ENABLED:'false',PROVIDER_MODE:'mock',ACTIVITY_TEST_MARKER:good.databaseMarker,ACTIVITY_TEST_DATABASE_ID:good.databaseId,ACTIVITY_TEST_CANDIDATE_SHA:good.candidateSha,ACTIVITY_TEST_WORKER_NAME:good.workerName,ACTIVITY_TEST_ACCOUNT_ID:good.accountId,ACTIVITY_TEST_BASE:good.baseUrl}).map(([name,text])=>({name,type:'plain_text',text})),{name:'ACTIVITY_TEST_SECRET',type:'secret_text'},{name:'ACTIVITY_TEST_PRIVATE_JWK',type:'secret_text'}]}},deployments:[{created_on:'2026-12-14T00:00:00Z',versions:[{version_id:good.versionId,percentage:100}]}]};
assert.doesNotThrow(()=>validateControlPlane(good,control));
assert.throws(()=>validateControlPlane(good,{...control,version:{...control.version,resources:{bindings:[{name:'DB',type:'d1',database_id:'911701fb-bad4-4615-a715-98f92b41144c'}]}}}),/isolat|binding/i);
assert.throws(()=>validateControlPlane(good,{...control,deployments:[{created_on:'2026-12-14T00:00:00Z',versions:[{version_id:good.versionId,percentage:50}]}]}),/deploy|isolat/i);
assert.throws(()=>validateControlPlane(good,{...control,version:{...control.version,resources:{bindings:[...control.version.resources.bindings,{name:'LIVE_ENDPOINT',type:'plain_text',text:'https://live.invalid'}]}}}),/binding/i);

for(const bad of [{...good,baseUrl:'https://gmt-services.co.uk'},{...good,workerName:'gmt-portal-api'},{...good,databaseId:'911701fb-bad4-4615-a715-98f92b41144c'},{...good,dispatchEnabled:true},{...good,providerMode:'xero'},{...good,versionId:''},{...good,versionId:'------------------------------------'},{...good,baseUrl:'https://gmt-portal-api.raspy-breeze-e230.workers.dev'}])assert.throws(()=>validateIsolation(bad),/isolat|production|invalid/i);
let calls=0;await assert.rejects(()=>runHostedContract({...good,dispatchEnabled:true},'test-secret-with-at-least-32-bytes-long',async()=>{calls++;},control),/isolat/i);assert.equal(calls,0);
await assert.rejects(()=>runHostedContract(good,'test-secret-with-at-least-32-bytes-long',async()=>{calls++;return new Response('{}')},control),/attest/i);assert.equal(calls,1);
const events=[],claimedTargets=new Set();let recordId='',noteId='',reviewedOperation='',reviewedNote='',ignoreType=false,ignoreActor=false,exposeReview=false,allowEarlyClaim=false,replayReviewed=false;
const fake=async(url,init)=>{
 calls++;const path=new URL(url).pathname;const body=init.body ? JSON.parse(init.body) : {};
 if(path.endsWith('/__activity-test/attest')){const proof={...good,nonce:body.nonce};const signature=createHmac('sha256','test-secret-with-at-least-32-bytes-long').update(JSON.stringify(proof)).digest('hex');return Response.json({proof,signature});}
 if(path.endsWith('/__activity-test/token'))return Response.json({token:body.role+'-token'});
 const staff=init.headers?.Authorization==='Bearer staff-token';
 if(path==='/api/activity/session'){if(!events.some(e=>e.sessionId===body.sessionId))events.push({id:events.length+1,event_type:'login',sessionId:body.sessionId,actor_upn:'staff@activity.invalid'});return Response.json({ok:true});}
 if(path==='/api/records' && init.method==='POST' && body.recordId.includes('-rollback-'))return Response.json({error:'fixture failure'},{status:500});
 if(path.startsWith('/api/records/activity-fixture-rollback-'))return Response.json({error:'not found'},{status:404});
 if(path==='/__activity-test/provider-uncertain')return Response.json({state:'unresolved',calls:replayReviewed && reviewedOperation===body.operationId && !claimedTargets.has(body.operationId) ? 2 : 1});
 if(path==='/__activity-test/provider-claim'){if(allowEarlyClaim || reviewedOperation===body.operationId){claimedTargets.add(body.operationId);return Response.json({claimed:true});}return Response.json({error:'locked'},{status:409});}
 if(path==='/__activity-test/pending-image')return Response.json({ok:true});
 if(path.match(/^\/api\/activity\/pending-images\/[^/]+\/evidence$/))return init.headers?.Authorization==='Bearer ordinary-token' ? Response.json({error:'forbidden'},{status:403}) : init.headers?.Authorization==='Bearer otherxero-token' ? Response.json({error:'not found'},{status:404}) : Response.json({object:'present',record:'missing'});
 if(path.match(/^\/api\/activity\/operations\/[^/]+\/resolve$/)){if(init.headers?.Authorization==='Bearer ordinary-token')return Response.json({error:'forbidden'},{status:403});reviewedOperation=path.split('/')[4];reviewedNote=body.note;events.push({id:events.length+1,event_type:'xero_operation_reviewed',review_operation_id:reviewedOperation,actor_upn:'staff@activity.invalid'});return Response.json({ok:true});}
 if(path.match(/^\/api\/activity\/operations\/[^/]+\/review$/)){if(!exposeReview && init.headers?.Authorization==='Bearer ordinary-token')return Response.json({error:'forbidden'},{status:403});if(!exposeReview && init.headers?.Authorization==='Bearer otherxero-token')return Response.json({error:'not found'},{status:404});return Response.json({operation_id:reviewedOperation,note:reviewedNote});}
 if(path==='/api/records' && init.method==='POST'){recordId=body.recordId;events.push({id:events.length+1,event_type:'timesheet_submitted',target_id:recordId,actor_upn:'staff@activity.invalid'});return Response.json({ok:true,record_id:recordId},{status:201});}
 if(path.startsWith('/api/xero/receivables/cell-records/')){noteId=body.id;events.push({id:events.length+1,event_type:'receivables_entry_added',actor_upn:'staff@activity.invalid'});return Response.json({record:{id:noteId}},{status:201});}
 if(path==='/api/activity'){const params=new URL(url).searchParams;if(params.get('scope')==='all' && staff)return Response.json({error:'forbidden'},{status:403});const type=params.get('type'),actor=params.get('actor');return Response.json({entries:events.filter(e=>(!type || ignoreType || e.event_type===type) && (!actor || ignoreActor || e.actor_upn?.includes(actor))),next:null});}
 throw new Error('Unexpected fixture route '+path);
};
const hosted=await runHostedContract(good,'test-secret-with-at-least-32-bytes-long',fake,control);
assert.equal(hosted.ok,true);assert.deepEqual(hosted.checks,['session-idempotency','personal-scope','shared-scope','timesheet','reconciliation','rollback','provider-uncertain','provider-review','activity-filters','pending-image-evidence']);
const reordered={providerMode:good.providerMode,dispatchEnabled:good.dispatchEnabled,candidateSha:good.candidateSha,databaseMarker:good.databaseMarker,databaseId:good.databaseId,versionId:good.versionId,workerName:good.workerName,accountId:good.accountId,baseUrl:good.baseUrl};
assert.equal((await runHostedContract(reordered,'test-secret-with-at-least-32-bytes-long',fake,control)).ok,true);
ignoreType=true;await assert.rejects(()=>runHostedContract(good,'test-secret-with-at-least-32-bytes-long',fake,control),/filter/i);ignoreType=false;
ignoreActor=true;await assert.rejects(()=>runHostedContract(good,'test-secret-with-at-least-32-bytes-long',fake,control),/filter/i);ignoreActor=false;
exposeReview=true;await assert.rejects(()=>runHostedContract(good,'test-secret-with-at-least-32-bytes-long',fake,control),/review.*authoriz/i);
exposeReview=false;allowEarlyClaim=true;await assert.rejects(()=>runHostedContract(good,'test-secret-with-at-least-32-bytes-long',fake,control),/lock/i);allowEarlyClaim=false;
replayReviewed=true;await assert.rejects(()=>runHostedContract(good,'test-secret-with-at-least-32-bytes-long',fake,control),/replay/i);
console.log('hosted activity isolation gate tests passed');
