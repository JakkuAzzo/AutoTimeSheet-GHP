import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyPrivateParentDestination} from '../cloudflare-worker/src/index.js';

test('parent verification binds configured identities to the exact Graph item',async()=>{
  const admin='11111111-1111-4111-8111-111111111111',owner='22222222-2222-4222-8222-222222222222';
  const env={ENTRA_TENANT_ID:'tenant',SHAREPOINT_GRAPH_CLIENT_ID:'client-parent-test',SHAREPOINT_GRAPH_CLIENT_SECRET:'test',SHAREPOINT_SITE_ID:'site',SHAREPOINT_DRIVE_ID:'drive',
    PRIVATE_TIMESHEET_ADMIN_GROUP_ID:admin,PRIVATE_TIMESHEET_SITE_OWNER_GROUP_ID:owner,
    PRIVATE_TIMESHEET_SHAREPOINT_OWNER_PRINCIPAL_ID:'3',PRIVATE_TIMESHEET_SHAREPOINT_OWNER_RESOURCE_ID:'site_group_resource_3'};
  const grants=[{roles:['write'],grantedToV2:{group:{id:admin}}},{roles:['owner'],grantedToV2:{group:{id:owner}}},
    {roles:['owner'],grantedTo:{user:{displayName:'Site Owners'}},grantedToV2:{siteGroup:{id:'3',displayName:'Site Owners',loginName:'Site Owners'},sharePointGroup:{id:'site_group_resource_3',principalId:'3',title:'Site Owners'}}}];
  let result={value:grants},seen=[],redirected=false;
  const original=globalThis.fetch;
  globalThis.fetch=async(url,init={})=>{
    seen.push([String(url),init.method||'GET',init.redirect]);
    if(String(url).startsWith('https://login.microsoftonline.com/'))return Response.json({access_token:'test',expires_in:3600});
    assert.equal(String(url),'https://graph.microsoft.com/v1.0/sites/site/drives/drive/items/parent/permissions');
    assert.equal(init.redirect,'error');
    if(redirected)return {ok:true,redirected:true,json:async()=>result};
    return Response.json(result);
  };
  try {
    await verifyPrivateParentDestination(env,'parent');
    await assert.rejects(verifyPrivateParentDestination({...env,PRIVATE_TIMESHEET_SHAREPOINT_OWNER_PRINCIPAL_ID:''},'parent'),/could not be verified/);
    await assert.rejects(verifyPrivateParentDestination({...env,PRIVATE_TIMESHEET_SHAREPOINT_OWNER_RESOURCE_ID:'different_group'},'parent'),/could not be verified/);
    result={value:grants,'@odata.nextLink':'next'};
    await assert.rejects(verifyPrivateParentDestination(env,'parent'),/incomplete/);
    result={value:[...grants,{roles:['read'],link:{scope:'organization'}}]};
    await assert.rejects(verifyPrivateParentDestination(env,'parent'),/could not be verified/);
    result={value:grants};redirected=true;
    await assert.rejects(verifyPrivateParentDestination(env,'parent'),/could not be read/);
    assert.equal(seen.filter(x=>x[0].startsWith('https://graph.microsoft.com/')).every(x=>x[1]==='GET'),true);
  } finally {globalThis.fetch=original}
});
