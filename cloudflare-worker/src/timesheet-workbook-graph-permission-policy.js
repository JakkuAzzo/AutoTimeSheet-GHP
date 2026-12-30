// Runtime proof for the private-workbook publisher. Direct grants are checked
// by verifyPrivateCandidatePermissionListing; this module also resolves every
// allowed Entra group grant transitively for both the employee and writer.
// Any incomplete or inaccessible membership result fails closed.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256=/^[a-f0-9]{64}$/;
const denied=()=>new Error('Workbook effective access or staging-writer exclusion is not established');

async function digest(value){
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),x=>x.toString(16).padStart(2,'0')).join('');
}
function permissionGroupIds(permissions){
 if(!Array.isArray(permissions)||permissions.length>100)throw denied();
 const ids=new Set();
 for(const permission of permissions){
  for(const grant of [permission?.grantedToV2,permission?.grantedTo,...(permission?.grantedToIdentitiesV2||[]),...(permission?.grantedToIdentities||[])]){
   const id=String(grant?.group?.id||'').toLowerCase();
   if(id){if(!UUID.test(id))throw denied();ids.add(id);}
  }
 }
 if(ids.size>20)throw denied();
 return [...ids].sort();
}

export function createGraphWorkbookPermissionPolicy({directoryRequest,adminGroupId,siteOwnerGroupId,siteOwnerSharePointGroupId,siteOwnerSharePointGroupResourceId,employeeId,employeeUpn,stagingWriterId,stagingWriterUpn,adminUsers=[],verifyWriterEffectiveAccess}={}){
 const configured={adminGroupId:String(adminGroupId||'').toLowerCase(),siteOwnerGroupId:String(siteOwnerGroupId||'').toLowerCase(),
  siteOwnerSharePointGroupId:String(siteOwnerSharePointGroupId||''),siteOwnerSharePointGroupResourceId:String(siteOwnerSharePointGroupResourceId||''),
  employeeId:String(employeeId||'').toLowerCase(),employeeUpn:String(employeeUpn||'').trim().toLowerCase(),
  stagingWriterId:String(stagingWriterId||'').toLowerCase(),stagingWriterUpn:String(stagingWriterUpn||'').trim().toLowerCase()};
 if(typeof directoryRequest!=='function'||![configured.adminGroupId,configured.siteOwnerGroupId,configured.employeeId,configured.stagingWriterId].every(id=>UUID.test(id))||
   !/^\S+@\S+\.\S+$/.test(configured.employeeUpn)||!/^\S+@\S+\.\S+$/.test(configured.stagingWriterUpn)||configured.employeeId===configured.stagingWriterId||
   configured.adminGroupId===configured.siteOwnerGroupId||!Array.isArray(adminUsers)||adminUsers.length>10||
   Boolean(configured.siteOwnerSharePointGroupId)!==Boolean(configured.siteOwnerSharePointGroupResourceId)||
   (configured.siteOwnerSharePointGroupId&&(!/^[1-9][0-9]{0,9}$/.test(configured.siteOwnerSharePointGroupId)||!/^[A-Za-z0-9_-]{10,256}$/.test(configured.siteOwnerSharePointGroupResourceId))))throw denied();

 async function memberships(userId,groups){
  if(!groups.length)return [];
  const response=await directoryRequest(`/users/${encodeURIComponent(userId)}/checkMemberGroups`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({groupIds:groups})});
  if(!response?.ok)throw denied();
  let body;try{body=await response.json();}catch(_){throw denied();}
  if(!Array.isArray(body?.value)||body.value.some(id=>!groups.includes(String(id).toLowerCase())))throw denied();
  return body.value.map(id=>String(id).toLowerCase()).sort();
 }
 function matches(context){
  return context?.adminGroupId?.toLowerCase()===configured.adminGroupId&&context?.siteOwnerGroupId?.toLowerCase()===configured.siteOwnerGroupId&&
   String(context?.siteOwnerSharePointGroupId||'')===configured.siteOwnerSharePointGroupId&&String(context?.siteOwnerSharePointGroupResourceId||'')===configured.siteOwnerSharePointGroupResourceId&&
   context?.employeeId?.toLowerCase()===configured.employeeId&&context?.employeeUpn?.trim().toLowerCase()===configured.employeeUpn&&
   context?.stagingWriterId?.toLowerCase()===configured.stagingWriterId&&
   JSON.stringify((context?.adminUsers||[]).map(user=>[String(user.id).toLowerCase(),String(user.upn).trim().toLowerCase()]).sort())===
   JSON.stringify(adminUsers.map(user=>[String(user.id).toLowerCase(),String(user.upn).trim().toLowerCase()]).sort());
 }
 return {
  ...configured,adminUsers,
  async verifyEffectiveAccess(context){
   if(!matches(context)||!SHA256.test(context.permissionSnapshotHash||''))throw denied();
   const groups=permissionGroupIds(context.permissions);
   const employeeGroups=await memberships(configured.employeeId,groups);
   const direct=context.permissions.some(permission=>[permission?.grantedToV2?.user?.id,permission?.grantedTo?.user?.id,
     ...(permission?.grantedToIdentitiesV2||[]).map(grant=>grant?.user?.id),...(permission?.grantedToIdentities||[]).map(grant=>grant?.user?.id)]
     .some(id=>String(id||'').toLowerCase()===configured.employeeId)&&Array.isArray(permission.roles)&&permission.roles.some(role=>role==='write'));
   if(!direct)throw denied();
   return {verified:true,verificationDigest:await digest(JSON.stringify(['employee-direct-write-v1',context.driveId,context.itemId,
    configured.employeeId,configured.employeeUpn,context.permissionSnapshotHash,employeeGroups]))};
  },
  async verifyStagingWriterExclusion(context){
   if(!matches(context)||!SHA256.test(context.permissionSnapshotHash||''))throw denied();
   const groups=permissionGroupIds(context.permissions);
   const writerGroups=await memberships(configured.stagingWriterId,groups);
   const direct=context.permissions.some(permission=>[permission?.grantedToV2?.user?.id,permission?.grantedTo?.user?.id,
     ...(permission?.grantedToIdentitiesV2||[]).map(grant=>grant?.user?.id),...(permission?.grantedToIdentities||[]).map(grant=>grant?.user?.id)]
     .some(id=>String(id||'').toLowerCase()===configured.stagingWriterId));
   if(direct||writerGroups.length)throw denied();
   // Site administrators can bypass item ACLs. Require an independent trusted
   // provider check; the default remains closed when none is configured.
   if(typeof verifyWriterEffectiveAccess!=='function')throw denied();
   let proof;try{proof=await verifyWriterEffectiveAccess(context);}catch(_){throw denied();}
   if(proof?.verified!==true||!SHA256.test(proof.verificationDigest||''))throw denied();
   return {verified:true,verificationDigest:await digest(JSON.stringify(['writer-exclusion-v2',context.driveId,context.itemId,
    configured.stagingWriterId,configured.stagingWriterUpn,context.permissionSnapshotHash,writerGroups,proof.verificationDigest]))};
  }
 };
}
