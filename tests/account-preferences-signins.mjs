import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const preferencesScript = await readFile(new URL('../notification-preferences.js', import.meta.url), 'utf8');
const signinsScript = await readFile(new URL('../portal/account-signins.js', import.meta.url), 'utf8');
const profile = { oid:'11111111-1111-1111-1111-111111111111', notificationPreferences:{ tasks:false } };
const storage = { getItem:()=>JSON.stringify(profile) };
const prefsContext = { window:{}, localStorage:storage, Promise, setTimeout, clearTimeout, JSON };
vm.runInNewContext(preferencesScript,prefsContext);
const prefs = prefsContext.window.GMTNotificationPreferences;
assert.equal(prefs.allows('Task'),false);
assert.equal(prefs.allows('Calendar'),true);
assert.equal(prefs.kindForRecord({kind:'tasks'}),'Task');
assert.equal(await prefs.personalCopyEmail({enabled:()=>true,getProfile:async()=>({profile:{notificationEmail:'a@example.com',notificationPreferences:{timesheetCopies:false}}})}), '');
assert.equal(await prefs.personalCopyEmail({enabled:()=>true,getProfile:async()=>({profile:{notificationEmail:'a@example.com',notificationPreferences:{timesheetCopies:true}}})}), 'a@example.com');
assert.equal(await prefs.personalCopyEmail({enabled:()=>true,getProfile:async()=>{throw Error('unavailable')}}),'');
function element(){return {textContent:'',children:[],appendChild(x){this.children.push(x)}};}
async function run(token) {
  const status=element(), list=element(); let requested = null;
  const context={Date,Intl,URLSearchParams,Promise,localStorage:storage,document:{getElementById:id=>id==='account-signins-status'?status:list,createElement:element},fetch:async(url,options)=>{ requested={url,options};return {ok:true,json:async()=>({value:[{userId:profile.oid,createdDateTime:'2026-12-21T12:00:00Z',appDisplayName:'Portal',status:{errorCode:0}},{userId:'22222222-2222-2222-2222-222222222222',appDisplayName:'Other'}]})}; }};
  context.window={GMT_PORTAL_PROFILE_READY:Promise.resolve(),GMT_PORTAL_AUTH:{acquireToken:async(scopes,options)=>{assert.equal(scopes[0],'https://graph.microsoft.com/AuditLog.Read.All'); assert.equal(options.optional,true); return token;}}};
  vm.runInNewContext(signinsScript,context);
  await new Promise(resolve=>setTimeout(resolve,20)); return {status,list,requested};
}
const result=await run('mock-token');
assert.equal(result.list.children.length,1);
assert.match(result.list.children[0].textContent,/Portal.*Successful/);
assert.match(decodeURIComponent(result.requested.url),/userId\+eq\+'/);
const missing=await run('');
assert.equal(missing.requested,null);
assert.match(missing.status.textContent,/unavailable/);
console.log('Notification settings and self-only sign-in projection: PASS');
