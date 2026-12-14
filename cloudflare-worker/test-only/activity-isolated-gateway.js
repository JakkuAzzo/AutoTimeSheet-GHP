// Test-only gateway. It is never imported by the production Worker.
import portal from '../src/index.js';
import { executeProviderOperation } from '../src/provider-operations.js';
const forbiddenDatabase='911701fb-bad4-4615-a715-98f92b41144c';
const tenant='activity-test-tenant', audience='activity-test-audience';
let keys;
export async function verifyIsolatedEnvironment(env) {
  if (env.ACTIVITY_TEST_ONLY!=='true' || env.DISPATCH_ENABLED!=='false' || env.PROVIDER_MODE!=='mock' || !/^activity-fixture-[a-z0-9-]{4,80}$/.test(env.ACTIVITY_TEST_MARKER || '') || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(env.ACTIVITY_TEST_DATABASE_ID || '') || env.ACTIVITY_TEST_DATABASE_ID.toLowerCase()===forbiddenDatabase) return false;
  try {const row=await env.DB.prepare('SELECT marker FROM activity_test_marker WHERE marker=?').bind(env.ACTIVITY_TEST_MARKER).first();return row?.marker===env.ACTIVITY_TEST_MARKER;} catch (_) {return false;}
}
function encoded(value) {const bytes=new TextEncoder().encode(JSON.stringify(value));let text='';for(const b of bytes)text+=String.fromCharCode(b);return btoa(text).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
async function keyMaterial(env) {
  if (!keys) keys=(async()=>{const privateJwk=JSON.parse(env.ACTIVITY_TEST_PRIVATE_JWK || '{}');if(privateJwk.kty!=='RSA' || !privateJwk.n || !privateJwk.e || !privateJwk.d)throw new Error('Synthetic signing key unavailable');const privateKey=await crypto.subtle.importKey('jwk',privateJwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);const jwk={kty:'RSA',n:privateJwk.n,e:privateJwk.e,alg:'RS256',kid:'activity-test-key',use:'sig'};return {privateKey,jwk};})();
  return keys;
}
async function signature(secret,value) {const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);const bytes=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(value));return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');}
function same(a,b) {if(typeof a!=='string' || typeof b!=='string' || a.length!==b.length)return false;let difference=0;for(let i=0;i<a.length;i++)difference|=a.charCodeAt(i)^b.charCodeAt(i);return difference===0;}
async function issueToken(role,env) {
  const {privateKey}=await keyMaterial(env);
  const oid=role==='admin' ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const name=role==='admin' ? 'admin@activity.invalid' : 'staff@activity.invalid';
  const header=encoded({alg:'RS256',kid:'activity-test-key'}),payload=encoded({tid:tenant,aud:audience,iss:`https://login.microsoftonline.com/${tenant}/v2.0`,exp:Math.floor(Date.now()/1000)+300,oid,preferred_username:name,name:role});
  const bytes=new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',privateKey,new TextEncoder().encode(`${header}.${payload}`)));let binary='';for(const b of bytes)binary+=String.fromCharCode(b);
  return `${header}.${payload}.${btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`;
}
async function restrictedFetch(input,env) {
  const url=String(input);
  if(url===`https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`)return Response.json({keys:[(await keyMaterial(env)).jwk]});
  throw new Error('External network is disabled in the isolated activity fixture');
}
function portalEnv(env) {return {DB:env.DB,ENTRA_TENANT_ID:tenant,ENTRA_AUDIENCES:audience,ADMIN_UPNS:'admin@activity.invalid',XERO_ADMIN_UPNS:'staff@activity.invalid',STAFF_DIRECTORY_JSON:'[]',DISPATCH_ENABLED:'false',PAY_MONTH_REPLAY_READY:'false'};}
export default {
  async fetch(request,env,ctx) {
    if (!await verifyIsolatedEnvironment(env) || typeof env.ACTIVITY_TEST_SECRET!=='string' || env.ACTIVITY_TEST_SECRET.length<32) return new Response('Fixture unavailable',{status:403});
    const url=new URL(request.url), configured=new URL(env.ACTIVITY_TEST_BASE || 'https://invalid.invalid');
    const localOnly=env.ACTIVITY_TEST_LOCAL==='true' && url.hostname==='127.0.0.1';
    if ((!localOnly && url.host!==configured.host) || !/^gmt-activity-isolated-[a-z0-9-]+$/.test(env.ACTIVITY_TEST_WORKER_NAME || '')) return new Response('Fixture unavailable',{status:403});
    if (url.pathname==='/__activity-test/attest' && request.method==='POST') {
      const body=await request.json().catch(()=>null);if(!/^[0-9a-f]{48}$/.test(body?.nonce || ''))return new Response('Invalid request',{status:400});
      const proof={baseUrl:env.ACTIVITY_TEST_BASE,accountId:env.ACTIVITY_TEST_ACCOUNT_ID,workerName:env.ACTIVITY_TEST_WORKER_NAME,versionId:env.CF_VERSION_METADATA?.id,databaseId:env.ACTIVITY_TEST_DATABASE_ID,databaseMarker:env.ACTIVITY_TEST_MARKER,candidateSha:env.ACTIVITY_TEST_CANDIDATE_SHA,dispatchEnabled:false,providerMode:'mock',nonce:body.nonce};
      return Response.json({proof,signature:await signature(env.ACTIVITY_TEST_SECRET,JSON.stringify(proof))});
    }
    if (!env.CF_VERSION_METADATA?.id || request.headers.get('X-GMT-Activity-Version')!==env.CF_VERSION_METADATA.id) return new Response('Fixture version changed',{status:409});
    if (url.pathname==='/__activity-test/token' && request.method==='POST') {
      const body=await request.json().catch(()=>null);
      if(!/^[0-9a-f]{48}$/.test(body?.nonce || '') || !['staff','admin'].includes(body?.role) || !same(body.signature,await signature(env.ACTIVITY_TEST_SECRET,`${body.nonce}:${body.role}`)))return new Response('Forbidden',{status:403});
      return Response.json({token:await issueToken(body.role,env)});
    }
    if (url.pathname==='/__activity-test/provider-uncertain' && request.method==='POST') {
      const body=await request.json().catch(()=>null);
      if(!/^[0-9a-f]{48}$/.test(body?.nonce || '') || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body?.operationId || '') || !same(body.signature,await signature(env.ACTIVITY_TEST_SECRET,`${body.nonce}:provider:${body.operationId}`)))return new Response('Forbidden',{status:403});
      const identity={oid:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',upn:'staff@activity.invalid',name:'staff'};
      const operation={id:body.operationId,tenant:'activity-test-tenant',action:'update',target:'fixture-'+body.operationId,fingerprint:'a'.repeat(64),identity};
      try {await executeProviderOperation(env.DB,operation,async()=>{await env.DB.prepare('INSERT INTO activity_test_provider_calls (operation_id,calls) VALUES (?,1) ON CONFLICT(operation_id) DO UPDATE SET calls=calls+1').bind(operation.id).run();throw new Error('Synthetic provider response lost');});} catch(error){if(error.status!==409)throw error;}
      const row=await env.DB.prepare('SELECT state FROM xero_activity_operations WHERE operation_id=?').bind(operation.id).first();
      const count=await env.DB.prepare('SELECT calls FROM activity_test_provider_calls WHERE operation_id=?').bind(operation.id).first();
      return Response.json({state:row?.state || '',calls:Number(count?.calls || 0)});
    }
    const validGet=request.method==='GET' && (url.pathname==='/api/activity' || /^\/api\/records\/activity-fixture-rollback-[0-9a-f-]{36}$/i.test(url.pathname));
    const validSession=request.method==='POST' && url.pathname==='/api/activity/session';
    const validRecord=request.method==='POST' && url.pathname==='/api/records';
    const validNote=request.method==='POST' && url.pathname==='/api/xero/receivables/cell-records/activity-test-invoice';
    if(!validGet && !validSession && !validRecord && !validNote)return new Response('Fixture route unavailable',{status:404});
    if(validRecord){const body=await request.clone().json().catch(()=>null);if(!/^activity-fixture-(?:rollback-)?[0-9a-f-]{36}$/i.test(body?.recordId || '') || body.kind!=='timesheets')return new Response('Invalid fixture',{status:400});}
    if(validNote){const body=await request.clone().json().catch(()=>null);if(body?.tenant_id!=='activity-test-tenant' || body?.message!=='Synthetic fixture' || body?.image_data)return new Response('Invalid fixture',{status:400});}
    globalThis.fetch=(input)=>restrictedFetch(input,env);
    return portal.fetch(request,portalEnv(env),ctx);
  }
};
