import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';import {readFileSync} from 'node:fs';import {webcrypto} from 'node:crypto';
import worker from '../cloudflare-worker/src/index.js';import {recordActivity} from '../cloudflare-worker/src/activity-log.js';
globalThis.crypto ??= webcrypto;
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);const jwk=await crypto.subtle.exportKey('jwk',pair.publicKey);jwk.kid='activity-access';jwk.use='sig';
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
async function token(oid,upn){const h=encode({alg:'RS256',kid:jwk.kid}),p=encode({tid:'test-tenant',aud:'test-audience',iss:'https://login.microsoftonline.com/test-tenant/v2.0',exp:Math.floor(Date.now()/1000)+3600,oid,preferred_username:upn,name:upn});return h+'.'+p+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(h+'.'+p))).toString('base64url');}
const sql=new DatabaseSync(':memory:');for(const f of ['0011_portal_access_assignments.sql','0024_activity_log.sql','0025_activity_contract.sql','0028_provider_operations.sql','0029_activity_access.sql'])sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/'+f,import.meta.url),'utf8'));
const DB={prepare(query){return {bind(...args){return {async run(){return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}}},async first(){return sql.prepare(query).get(...args)||null},async all(){return {results:sql.prepare(query).all(...args)}}};},async all(){return {results:sql.prepare(query).all()}}};},async batch(stmts){sql.exec('BEGIN');try{const out=[];for(const stmt of stmts)out.push(await stmt.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
const env={DB,ENTRA_TENANT_ID:'test-tenant',ENTRA_AUDIENCES:'test-audience',ALLOWED_ORIGINS:'https://gmt.example',ADMIN_UPNS:'admin@gmt-services.co.uk',XERO_ADMIN_UPNS:'accounts@gmt-services.co.uk'};
const original=globalThis.fetch;globalThis.fetch=async url=>String(url).includes('/discovery/v2.0/keys')?new Response(JSON.stringify({keys:[jwk]})):original(url);
const oidA='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',oidB='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',oidC='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const admin=await token(oidA,'admin@gmt-services.co.uk'),staff=await token(oidB,'staff@gmt-services.co.uk'),accounts=await token(oidC,'accounts@gmt-services.co.uk');
const request=(bearer,path,method='GET',body)=>worker.fetch(new Request('https://gmt.example'+path,{method,headers:{Authorization:'Bearer '+bearer,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env);
try {
 await recordActivity(DB,{oid:oidB,upn:'staff@gmt-services.co.uk',name:'Staff'},'login',{key:'staff-session'});
 await recordActivity(DB,{oid:oidC,upn:'accounts@gmt-services.co.uk',name:'Accounts'},'login',{key:'accounts-session'});
 assert.equal((await request(staff,'/api/activity?scope=mine')).status,200);
 let data=await (await request(staff,'/api/activity?scope=mine')).json();assert.equal(data.entries.length,1);assert.equal(data.entries[0].actor_upn,'staff@gmt-services.co.uk');
 sql.prepare("INSERT INTO xero_activity_operations VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run('op-1','tenant','invoice','send','a'.repeat(64),oidC,'accounts@gmt-services.co.uk','Accounts','unresolved','started','2026-12-14','2026-12-14');
 assert.equal((await request(staff,'/api/activity/operations?scope=all')).status,403);
 assert.equal((await (await request(staff,'/api/activity/operations?scope=mine')).json()).operations.length,0);
 assert.equal((await request(staff,'/api/activity?scope=all')).status,403);assert.equal((await request(accounts,'/api/activity?scope=all')).status,403);
 assert.equal((await request(admin,'/api/activity?scope=all')).status,200);
 assert.equal((await request(staff,'/api/admin/activity')).status,403);
 const assignment={name:'Accounts',upn:'accounts@gmt-services.co.uk',oid:oidC,role:'activity-log',action:'grant'};
 assert.equal((await request(staff,'/api/admin/users','POST',assignment)).status,403);
 assert.equal((await request(admin,'/api/admin/users','POST',assignment)).status,200);
 data=await (await request(accounts,'/api/activity?scope=all')).json();assert.equal(data.entries.length,2);
 assert.equal((await (await request(accounts,'/api/activity/operations?scope=all')).json()).operations.length,1);
 assert.equal(sql.prepare('SELECT count(*) n FROM portal_activity_access_audit').get().n,1);
 assert.equal((await request(admin,'/api/admin/users','POST',{...assignment,action:'revoke'})).status,200);
 assert.equal((await request(accounts,'/api/activity?scope=all')).status,403);
 assert.equal((await request(staff,'/api/activity?scope=invalid')).status,400);
 console.log('personal and shared activity access tests passed');
}finally{globalThis.fetch=original;}
