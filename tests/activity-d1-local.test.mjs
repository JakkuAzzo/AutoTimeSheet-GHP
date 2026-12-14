import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
const cli=process.env.GMT_WRANGLER_BIN;
if(!cli) throw new Error('GMT_WRANGLER_BIN must point to a local Wrangler binary');
const dir=await mkdtemp(join(tmpdir(),'gmt-activity-local-d1-'));
await copyFile(new URL('../cloudflare-worker/src/activity-log.js',import.meta.url),join(dir,'activity-log.mjs'));
await copyFile(new URL('../cloudflare-worker/src/activity-log.js',import.meta.url),join(dir,'activity-log.js'));
await copyFile(new URL('../cloudflare-worker/src/provider-operations.js',import.meta.url),join(dir,'provider-operations.js'));
await writeFile(join(dir,'wrangler.toml'),`name = "gmt-activity-local-fixture"\nmain = "worker.mjs"\ncompatibility_date = "2026-09-10"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "local-activity-fixture"\ndatabase_id = "22222222-2222-4222-8222-222222222222"\n[vars]\nDISPATCH_ENABLED = "false"\n`);
await writeFile(join(dir,'worker.mjs'),`import {commitActivityMutation} from './activity-log.mjs';
import {claimProviderOperation,finishProviderOperation,acknowledgeProviderOperation,resolveProviderOperation} from './provider-operations.js';
export default {async fetch(request,env){try{
 const db=env.DB;
 for(const q of ["CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,value TEXT NOT NULL)","CREATE TABLE IF NOT EXISTS activity_batch_assertion(value INTEGER NOT NULL CONSTRAINT activity_mutation_changed CHECK(value=1))","CREATE TABLE IF NOT EXISTS portal_activity(id INTEGER PRIMARY KEY AUTOINCREMENT,event_key TEXT UNIQUE,event_type TEXT,actor_oid TEXT,actor_upn TEXT,actor_name TEXT,target_reference TEXT,occurred_at TEXT,subject_oid TEXT,subject_upn TEXT,target_id TEXT,reference_type TEXT,outcome TEXT,event_fingerprint TEXT)","CREATE TRIGGER IF NOT EXISTS portal_activity_key_conflict BEFORE INSERT ON portal_activity WHEN EXISTS(SELECT 1 FROM portal_activity WHERE event_key=NEW.event_key AND event_fingerprint<>NEW.event_fingerprint) BEGIN SELECT RAISE(ABORT,'Activity event key conflict'); END"])await db.prepare(q).run();
 await db.prepare("INSERT INTO records VALUES ('one',1,'before')").run();
 const actor={oid:'test',upn:'test@example.test',isXeroAdmin:true};
 const mutation=db.prepare("UPDATE records SET value='after',revision=revision+1 WHERE id='one' AND revision=1").bind();
 await commitActivityMutation(db,mutation,actor,{key:'one:2',type:'timesheet_updated'},'conflict');
 let conflict=false;try{await commitActivityMutation(db,db.prepare("UPDATE records SET value='stale' WHERE id='one' AND revision=1").bind(),actor,{key:'one:stale',type:'timesheet_updated'},'conflict');}catch(e){conflict=e.status===409;}
 await db.prepare("CREATE TRIGGER fail_event BEFORE INSERT ON portal_activity BEGIN SELECT RAISE(ABORT,'failure'); END").run();
 let rolledBack=false;try{await commitActivityMutation(db,db.prepare("UPDATE records SET value='bad' WHERE id='one' AND revision=2").bind(),actor,{key:'one:bad',type:'timesheet_updated'},'conflict');}catch(e){rolledBack=true;}
 const row=await db.prepare("SELECT value,revision FROM records WHERE id='one'").first(), count=await db.prepare('SELECT count(*) AS n FROM portal_activity').first();
 await db.prepare('DROP TRIGGER fail_event').run();
 await db.prepare("CREATE TABLE xero_activity_operations(operation_id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,target_id TEXT NOT NULL,action TEXT NOT NULL,request_fingerprint TEXT NOT NULL,actor_oid TEXT NOT NULL,actor_upn TEXT NOT NULL,actor_name TEXT NOT NULL,state TEXT NOT NULL,phase TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,acknowledged INTEGER NOT NULL DEFAULT 0,result_invoice_id TEXT NOT NULL DEFAULT '',result_invoice_number TEXT NOT NULL DEFAULT '',reviewed INTEGER NOT NULL DEFAULT 0)").run();
 await db.prepare("CREATE UNIQUE INDEX xero_activity_active_target ON xero_activity_operations(tenant_id,target_id) WHERE state='pending' OR (state IN ('unresolved','partially_confirmed') AND reviewed=0) OR (state='confirmed' AND acknowledged=0)").run();
 await db.prepare("CREATE TABLE xero_activity_operation_reviews(operation_id TEXT PRIMARY KEY,reviewer_oid TEXT NOT NULL,reviewer_upn TEXT NOT NULL,decision TEXT NOT NULL,note TEXT NOT NULL,reviewed_at TEXT NOT NULL)").run();
 const op={id:'11111111-1111-4111-8111-111111111111',tenant:'tenant',action:'create',target:'new-invoice',fingerprint:'a'.repeat(64),identity:actor};
 await claimProviderOperation(db,op);await finishProviderOperation(db,op,'confirmed',{invoiceId:'invoice-1',invoiceNumber:'SI-1'});
 const sameRetry=await claimProviderOperation(db,op);
 let confirmedBarrier=false;try{await claimProviderOperation(db,{...op,id:'22222222-2222-4222-8222-222222222222'});}catch(e){confirmedBarrier=e.status===409;}
 await acknowledgeProviderOperation(db,op.id,actor);
 const next=await claimProviderOperation(db,{...op,id:'22222222-2222-4222-8222-222222222222'});
 await finishProviderOperation(db,{...op,id:'22222222-2222-4222-8222-222222222222'},'unresolved');
 await db.prepare("CREATE TRIGGER fail_review BEFORE INSERT ON xero_activity_operation_reviews BEGIN SELECT RAISE(ABORT,'review failure'); END").run();
 let reviewRolledBack=false;try{await resolveProviderOperation(db,'22222222-2222-4222-8222-222222222222',actor,{decision:'effect_confirmed',note:'Checked the invoice in Xero'});}catch(e){const state=await db.prepare("SELECT reviewed FROM xero_activity_operations WHERE operation_id='22222222-2222-4222-8222-222222222222'").first();reviewRolledBack=state.reviewed===0;}
 await db.prepare('DROP TRIGGER fail_review').run();
 await resolveProviderOperation(db,'22222222-2222-4222-8222-222222222222',actor,{decision:'effect_confirmed',note:'Checked the invoice in Xero'});
 const reviewed=await db.prepare("SELECT decision FROM xero_activity_operation_reviews WHERE operation_id='22222222-2222-4222-8222-222222222222'").first();
 const afterReview=await claimProviderOperation(db,{...op,id:'33333333-3333-4333-8333-333333333333'});
 return Response.json({conflict,rolledBack,row,count:count.n,confirmedBarrier,acknowledgedRelease:next.claimed,sameRetry:sameRetry.claimed===false && sameRetry.state==='confirmed',reviewed:reviewed?.decision,reviewRelease:afterReview.claimed,reviewRolledBack});
}catch(e){return Response.json({error:e.message},{status:500});}}};`);
const sock=createServer();await new Promise(resolve=>sock.listen(0,'127.0.0.1',resolve));const port=sock.address().port;await new Promise(resolve=>sock.close(resolve));
const child=spawn(cli,['dev','--local','--config',join(dir,'wrangler.toml'),'--persist-to',join(dir,'state'),'--ip','127.0.0.1','--port',String(port)],{cwd:dir,stdio:'ignore',env:{...process.env,NO_COLOR:'1'}});
try {
 let response;for(let attempt=0;attempt<80;attempt++){try{response=await fetch(`http://127.0.0.1:${port}/`);break;}catch(_){await new Promise(resolve=>setTimeout(resolve,250));}}
 if(!response)throw new Error('Local D1 fixture did not start');const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.conflict,true);assert.equal(body.rolledBack,true);assert.equal(body.row.value,'after');assert.equal(body.row.revision,2);assert.equal(body.count,1);assert.equal(body.confirmedBarrier,true);assert.equal(body.acknowledgedRelease,true);assert.equal(body.sameRetry,true);assert.equal(body.reviewed,'effect_confirmed');assert.equal(body.reviewRelease,true);assert.equal(body.reviewRolledBack,true);
 console.log('local Wrangler D1 transaction fixture passed');
}finally{child.kill('SIGTERM');}
