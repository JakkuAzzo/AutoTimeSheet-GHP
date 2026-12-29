// SharePoint effective-access provider. Publication uses this only when the
// separate, explicitly configured provider is available; all checks fail closed.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const denied=()=>new Error('SharePoint effective access is not established');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const upn=value=>typeof value==='string'&&/^[a-z0-9._%+\-]+@[a-z0-9.\-]+$/i.test(value)&&value.length<=254;
function mask(value){
 if((typeof value!=='string'&&typeof value!=='number')||!/^(0|[1-9][0-9]{0,9})$/.test(String(value)))throw denied();
 const n=Number(value);if(!Number.isSafeInteger(n)||n>0xffffffff)throw denied();return n;
}
function itemMatches(item,input){
 const a=item?.sharepointIds,b=input.sharepointIds;
 return item?.id===input.itemId&&item?.eTag===input.eTag&&item?.parentReference?.driveId===input.driveId&&
  a&&['siteId','webId','tenantId','listId','listItemId','siteUrl'].every(key=>same(a[key],b[key]));
}
// request is an authenticated, site-scoped transport supplied by the caller.
// Never follow redirects carrying its credentials to another origin.
export function createSharePointEffectivePermissionsReader(siteUrl,request){
 let base;try{base=new URL(siteUrl);}catch(_){throw denied();}
 if(base.protocol!=='https:'||!base.hostname.endsWith('.sharepoint.com')||base.username||base.password||base.search||base.hash||typeof request!=='function')throw denied();
 const canonical=base.href.replace(/\/$/,'');
 return async(target,userPrincipalName)=>{
  if(!same(target?.siteUrl?.replace(/\/$/,''),canonical)||!UUID.test(String(target?.listId||''))||
   !/^[1-9][0-9]{0,9}$/.test(String(target?.listItemId||''))||!upn(userPrincipalName))throw denied();
  const url=new URL(`${canonical}/_api/web/lists(guid'${target.listId}')/items(${target.listItemId})/getUserEffectivePermissions(@u)`);
  url.searchParams.set('@u',`'i:0#.f|membership|${userPrincipalName}'`);
  const response=await request(url.href,{method:'GET',redirect:'error',headers:{accept:'application/json;odata=nometadata'}});
  if(!response?.ok||response.status!==200||response.redirected)throw denied();
  let data;try{data=await response.json();}catch(_){throw denied();}
  const value=data?.d?.GetUserEffectivePermissions??data?.GetUserEffectivePermissions??data;
  mask(value?.High);mask(value?.Low);
  return {High:String(value.High),Low:String(value.Low)};
 };
}
// Only internal provider code may supply these callbacks. All identities and
// the selected workbook are revalidated by verifyWriterEffectivePermissions.
export function createSharePointWriterExclusionCheck({site,accounts,writerUpn,stagingItemId,metadata,user,effectivePermissions}={}){
 if(!site||!UUID.test(String(accounts?.id||''))||!upn(accounts?.userPrincipalName)||!upn(writerUpn)||!/^[A-Za-z0-9!_-]{1,256}$/.test(String(stagingItemId||''))||typeof metadata!=='function'||typeof user!=='function'||typeof effectivePermissions!=='function')throw denied();
 return async context=>{
  if(!context?.driveId||!context?.itemId||!context?.eTag||!UUID.test(String(context.stagingWriterId||''))||
    !UUID.test(String(context.employeeId||''))||!upn(context.employeeUpn))throw denied();
  const initial=await metadata(context.driveId,context.itemId);
  if(initial?.id!==context.itemId||initial?.eTag!==context.eTag||initial?.parentReference?.driveId!==context.driveId||!initial?.sharepointIds)throw denied();
  return verifyWriterEffectivePermissions({accounts,driveId:context.driveId,itemId:context.itemId,eTag:context.eTag,site,stageItemId:stagingItemId,
   sharepointIds:initial.sharepointIds,writer:{id:context.stagingWriterId,userPrincipalName:writerUpn},
   employee:{id:context.employeeId,userPrincipalName:context.employeeUpn}},{metadata,user,effectivePermissions});
 };
}
export async function verifyWriterEffectivePermissions(input,io){
 const {site,sharepointIds:ids,writer,employee,accounts}=input||{};
 const principals=[writer,employee,accounts];
 if(principals.some(p=>!UUID.test(String(p?.id||''))||!upn(p?.userPrincipalName))||
    new Set(principals.map(p=>p.id.toLowerCase())).size!==3||
    new Set(principals.map(p=>p.userPrincipalName.toLowerCase())).size!==3)throw denied();
 if(!site||!ids||![site.siteId,site.webId,site.tenantId,ids.listId].every(x=>UUID.test(String(x||'')))||
  !['siteId','webId','tenantId','siteUrl'].every(key=>same(site[key],ids[key]))||!/^([1-9][0-9]{0,9})$/.test(String(ids.listItemId||''))||
  !input.driveId||!input.itemId||!input.eTag||!/^[A-Za-z0-9!_-]{1,256}$/.test(String(input.stageItemId||''))||input.stageItemId===input.itemId||
  typeof io?.metadata!=='function'||typeof io?.user!=='function'||typeof io?.effectivePermissions!=='function')throw denied();
 let url;try{url=new URL(site.siteUrl);}catch(_){throw denied();}
 if(url.protocol!=='https:'||!url.hostname.endsWith('.sharepoint.com')||url.username||url.password||url.search||url.hash)throw denied();
 const before=await io.metadata(input.driveId,input.itemId);if(!itemMatches(before,input))throw denied();
 const stage=await io.metadata(input.driveId,input.stageItemId),stageIds=stage?.sharepointIds;
 if(stage?.id!==input.stageItemId||stage?.parentReference?.driveId!==input.driveId||!stage?.folder||stage?.file||stage?.remoteItem||
  typeof stage?.eTag!=='string'||!stage.eTag||!UUID.test(String(stageIds?.listId||''))||!/^([1-9][0-9]{0,9})$/.test(String(stageIds?.listItemId||''))||
  !['siteId','webId','tenantId','siteUrl'].every(key=>same(site[key],stageIds[key])))throw denied();
 for(const expected of principals){const actual=await io.user(expected.id);if(!same(actual?.id,expected.id)||!same(actual?.userPrincipalName,expected.userPrincipalName))throw denied();}
 const target={siteUrl:site.siteUrl,listId:ids.listId,listItemId:ids.listItemId};
 const excluded=await io.effectivePermissions(target,writer.userPrincipalName);
 const employeeAccess=await io.effectivePermissions(target,employee.userPrincipalName);
 const accountsAccess=await io.effectivePermissions(target,accounts.userPrincipalName);
 const stageTarget={siteUrl:site.siteUrl,listId:stageIds.listId,listItemId:stageIds.listItemId};
 const stageAccess=await io.effectivePermissions(stageTarget,writer.userPrincipalName);
 if(mask(excluded?.High)!==0||mask(excluded?.Low)!==0)throw denied();
 // SharePoint ViewListItems and EditListItems are both needed on the exact item.
 const rights=[employeeAccess,accountsAccess,stageAccess].map(access=>[mask(access?.High),mask(access?.Low)]);
 if(rights.some(([,low])=>(low&5)!==5))throw denied();
 const after=await io.metadata(input.driveId,input.itemId);if(!itemMatches(after,input))throw denied();
 const stageAfter=await io.metadata(input.driveId,input.stageItemId);
 if(!itemMatches(stageAfter,{driveId:input.driveId,itemId:input.stageItemId,eTag:stage.eTag,sharepointIds:stageIds})||!stageAfter?.folder||stageAfter?.file||stageAfter?.remoteItem)throw denied();
 const evidence=JSON.stringify(['sharepoint-effective-v3',input.driveId,input.itemId,input.eTag,ids.siteId,ids.webId,ids.tenantId,ids.listId,ids.listItemId,ids.siteUrl,input.stageItemId,stage.eTag,stageIds.listId,stageIds.listItemId,principals.map(p=>[p.id,p.userPrincipalName]),rights]);
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(evidence));
 return {verified:true,verificationDigest:Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')};
}
