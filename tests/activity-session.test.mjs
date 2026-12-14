import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import worker from '../cloudflare-worker/src/index.js';
globalThis.crypto ??= webcrypto;
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk=await crypto.subtle.exportKey('jwk',pair.publicKey);jwk.kid='activity-session';jwk.use='sig';
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
async function token(oid,upn){const head=encode({alg:'RS256',kid:jwk.kid});const body=encode({tid:'test-tenant',aud:'test-audience',iss:'https://login.microsoftonline.com/test-tenant/v2.0',exp:Math.floor(Date.now()/1000)+3600,oid,preferred_username:upn,name:oid});const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(head+'.'+body));return head+'.'+body+'.'+Buffer.from(signature).toString('base64url');}
const sql=new DatabaseSync(':memory:');for(const f of ['0024_activity_log.sql','0025_activity_contract.sql'])sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/'+f,import.meta.url),'utf8'));
sql.exec('CREATE TABLE portal_access_assignments(owner_oid TEXT, owner_upn TEXT, role TEXT)');
const DB={prepare(query){return {bind(...args){return {async run(){const r=sql.prepare(query).run(...args);return {meta:{changes:Number(r.changes)}};},async all(){return {results:sql.prepare(query).all(...args)};}};}};}};
const env={DB,ENTRA_TENANT_ID:'test-tenant',ENTRA_AUDIENCES:'test-audience',ALLOWED_ORIGINS:'https://gmt.example'};
const prior=globalThis.fetch;globalThis.fetch=async url=>String(url).includes('/discovery/v2.0/keys')?new Response(JSON.stringify({keys:[jwk]})):prior(url);
const id='8b9ea300-5f46-4c7b-9d02-819cc2e76d81',alice=await token('alice','alice@gmt.test'),bob=await token('bob','bob@gmt.test');
const send=(bearer,body)=>worker.fetch(new Request('https://gmt.example/api/activity/session',{method:'POST',headers:{...(bearer?{Authorization:'Bearer '+bearer}:{}),'content-type':'application/json'},body:JSON.stringify(body)}),env);
try {
 assert.equal((await send('',{sessionId:id})).status,401);
 assert.equal((await send('invalid',{sessionId:id})).status,401);
 assert.equal((await send(alice,{sessionId:'wrong'})).status,400);
 assert.equal((await send(alice,{sessionId:id,actor_oid:'bob'})).status,400);
 assert.equal((await send(alice,{sessionId:id})).status,200);assert.equal((await send(alice,{sessionId:id})).status,200);
 assert.equal((await send(bob,{sessionId:id})).status,200);
 const rows=sql.prepare('SELECT actor_oid,actor_upn,event_type FROM portal_activity ORDER BY id').all();
 assert.deepEqual(rows.map(x=>({...x})),[{actor_oid:'alice',actor_upn:'alice@gmt.test',event_type:'login'},{actor_oid:'bob',actor_upn:'bob@gmt.test',event_type:'login'}]);
 sql.exec("CREATE TRIGGER reject_session BEFORE INSERT ON portal_activity BEGIN SELECT RAISE(ABORT,'unavailable'); END");
 assert.equal((await send(alice,{sessionId:'8b9ea300-5f46-4c7b-9d02-819cc2e76d82'})).status,500);
 console.log('activity session API tests passed');
} finally {globalThis.fetch=prior;}
