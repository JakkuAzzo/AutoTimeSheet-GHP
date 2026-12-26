import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const store=()=>{const values=new Map();return {getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)}};
const element=()=>({style:{removeProperty(){}},classList:{contains:()=>false},setAttribute(){},removeAttribute(){},hasAttribute:()=>false,appendChild(){},addEventListener(){},remove(){},isConnected:false});
let result={idToken:'identity-only'};
const account={homeAccountId:'synthetic',username:'person@example.test',tenantId:'tenant',idTokenClaims:{}};
class PublicClientApplication {
  async initialize(){} async handleRedirectPromise(){return {account,idToken:'initial-id'}}
  setActiveAccount(){} async acquireTokenSilent(){return result}
}
const document={querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>null,createElement:element,body:element(),head:{appendChild(script){script.onload()}},documentElement:{dataset:{},classList:{contains:()=>false}},dispatchEvent(){}};
const sessionStorage=store(),localStorage=store();
const window={GMT_APP_CONFIG:{entraSpaAuth:{enabled:true,tenantId:'tenant',clientId:'client',redirectPath:'/portal/'}},msal:{PublicClientApplication},location:{origin:'https://example.test',pathname:'/tasks/',search:'',hash:'',href:'https://example.test/tasks/'},addEventListener(){},requestAnimationFrame:fn=>fn()};
for (const file of ['../auth.js','../portal/auth.js']) {
  result={idToken:'identity-only'};
  vm.runInNewContext(readFileSync(new URL(file,import.meta.url),'utf8'),{window,document,sessionStorage,localStorage,URL,URLSearchParams,Promise,CustomEvent:class{}});
  const auth=await window.GMT_PORTAL_AUTH_READY;
  assert.equal(await auth.acquireToken(['openid','profile']),'identity-only',`${file}: OIDC may use an ID token`);
  assert.equal(await auth.acquireToken(['https://graph.microsoft.com/Sites.Read.All']),'',`${file}: Graph must not receive an ID token`);
  assert.equal(await auth.acquireToken(['https://service.flow.microsoft.com/user_impersonation']),'',`${file}: Flow must not receive an ID token`);
  result={accessToken:'resource-access',idToken:'identity-only'};
  assert.equal(await auth.acquireToken(['https://graph.microsoft.com/Sites.Read.All']),'resource-access');
}
console.log('Resource token isolation: PASS');
