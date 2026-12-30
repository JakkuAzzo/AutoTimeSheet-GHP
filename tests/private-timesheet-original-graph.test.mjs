import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPrivateOriginalGraphIo} from '../cloudflare-worker/src/private-timesheet-original-graph.js';

test('private original metadata and permissions reject redirected Graph responses',async()=>{
  let redirected=false,requests=[];
  const io=createPrivateOriginalGraphIo({siteHost:'example.sharepoint.com',graphRequest:async(path,init)=>{
    requests.push({path,redirect:init.redirect});
    if(redirected)return {ok:true,redirected:true,json:async()=>({value:[]})};
    return path.endsWith('/permissions')?Response.json({value:[]}):Response.json({id:'item'});
  },uploadRequest:async()=>{throw new Error('Unexpected upload')}});
  assert.equal((await io.metadata('item')).id,'item');
  assert.deepEqual(await io.permissions('item'),[]);
  assert.deepEqual(requests.map(item=>item.redirect),['error','error']);
  redirected=true;
  await assert.rejects(io.metadata('item'),/unavailable/);
  await assert.rejects(io.permissions('item'),/unavailable/);
});
test('content redirects are handled explicitly and restricted to the configured site host',async()=>{
  const graphRequest=async(_path,init)=>{
    assert.equal(init.redirect,'manual');
    return new Response(null,{status:302,headers:{location:'https://other.sharepoint.com/source'}});
  };
  const io=createPrivateOriginalGraphIo({siteHost:'example.sharepoint.com',graphRequest,uploadRequest:async()=>{throw new Error('Unexpected read')}});
  await assert.rejects(io.read('item'),/address is invalid/);
});
