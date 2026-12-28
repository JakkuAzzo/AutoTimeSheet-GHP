import assert from 'node:assert/strict';
import { verifyDelegatedSharePointItem } from '../cloudflare-worker/src/task-sharepoint-delegated-access.js';

const oid='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const site='example.sharepoint.com,bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb,cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const list='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const config={token:'synthetic-token',viewerOid:oid,siteId:site,listId:list,itemId:'123'};
function graph(me, item, calls=[]) {
  return async (url,options) => {
    calls.push({url,options});
    return calls.length===1 ? me : item;
  };
}
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const calls=[];
assert.equal(await verifyDelegatedSharePointItem({...config,fetchGraph:graph(json({id:oid}),json({id:'123'}),calls)}),true);
assert.equal(calls.length,2);
assert.equal(calls[0].url,'https://graph.microsoft.com/v1.0/me?$select=id');
assert.ok(calls[1].url.startsWith('https://graph.microsoft.com/v1.0/sites/'));
assert.ok(calls.every(call=>call.options.redirect==='manual' && call.options.headers.authorization==='Bearer synthetic-token'));
const wrongUserCalls=[];
await assert.rejects(verifyDelegatedSharePointItem({...config,fetchGraph:graph(json({id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'}),json({id:'123'}),wrongUserCalls)}),e=>e.status===403);
assert.equal(wrongUserCalls.length,1,'another Graph user cannot cause an item lookup');
for(const status of [401,403,404]) await assert.rejects(verifyDelegatedSharePointItem({...config,fetchGraph:graph(json({id:oid}),json({},status))}),e=>e.status===403);
await assert.rejects(verifyDelegatedSharePointItem({...config,fetchGraph:graph(json({id:oid}),json({id:'124'}))}),e=>e.status===503);
await assert.rejects(verifyDelegatedSharePointItem({...config,fetchGraph:graph(json({id:oid}),new Response('',{status:302,headers:{location:'https://evil.example'}}))}),e=>e.status===503);
await assert.rejects(verifyDelegatedSharePointItem({...config,siteId:'evil.example/path',fetchGraph:async()=>{throw new Error('must not call');}}),e=>e.status===503);
await assert.rejects(verifyDelegatedSharePointItem({...config,itemId:'../123',fetchGraph:async()=>{throw new Error('must not call');}}),e=>e.status===503);
await assert.rejects(verifyDelegatedSharePointItem({...config,token:'a\nb',fetchGraph:async()=>{throw new Error('must not call');}}),e=>e.status===503);
await assert.rejects(verifyDelegatedSharePointItem({...config,fetchGraph:async()=>{throw new Error('network');}}),e=>e.status===503);
console.log('Delegated SharePoint item access: PASS');
