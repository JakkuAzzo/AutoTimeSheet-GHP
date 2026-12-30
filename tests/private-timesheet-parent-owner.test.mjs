import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyPrivateTimesheetParent} from '../cloudflare-worker/src/private-timesheet-access.js';

const admin='11111111-1111-4111-8111-111111111111',owner='22222222-2222-4222-8222-222222222222';
const context={adminGroupId:admin,siteOwnerGroupId:owner,siteOwnerSharePointGroupId:'3',siteOwnerSharePointGroupResourceId:'site_group_resource_3'};
const adminGrant=()=>({roles:['write'],grantedToV2:{group:{id:admin}}});
const ownerGrant=()=>({roles:['owner'],grantedToV2:{group:{id:owner}}});
const siteOwnerGrant=()=>({roles:['owner'],grantedTo:{user:{displayName:'Site Owners'}},grantedToV2:{siteGroup:{id:'3',displayName:'Site Owners',loginName:'Site Owners'},sharePointGroup:{id:'site_group_resource_3',principalId:'3',title:'Site Owners'}}});
const check=(ctx,entry)=>verifyPrivateTimesheetParent(ctx,[adminGrant(),ownerGrant(),entry]);

test('a pinned SharePoint site-owner entry is accepted alongside the required groups',()=>{
  assert.doesNotThrow(()=>check(context,siteOwnerGrant()));
  assert.throws(()=>check({...context,siteOwnerSharePointGroupId:''},siteOwnerGrant()),/could not be verified/);
  assert.throws(()=>check({...context,siteOwnerSharePointGroupResourceId:'other_resource'},siteOwnerGrant()),/could not be verified/);
});
test('the owner exception fails closed for altered roles, sharing links or extra identities',()=>{
  for(const mutate of [p=>p.roles=['write'],p=>p.link={scope:'organization'},p=>p.grantedToV2.user={id:'other'},
    p=>p.grantedTo.user.id='other',p=>p.grantedToV2.siteGroup.id='4',p=>p.grantedToV2.sharePointGroup.principalId='4',
    p=>p.grantedToV2.siteGroup.extra={id:'other'},p=>p.grantedToIdentitiesV2=[{user:{id:'other'}}]]){
    const entry=siteOwnerGrant();mutate(entry);assert.throws(()=>check(context,entry),/could not be verified/);
  }
  assert.throws(()=>verifyPrivateTimesheetParent(context,[adminGrant(),siteOwnerGrant()]),/could not be verified/);
  assert.throws(()=>verifyPrivateTimesheetParent(context,[ownerGrant(),siteOwnerGrant()]),/could not be verified/);
});
