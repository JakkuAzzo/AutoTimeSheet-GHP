const KINDS = new Set(['job-cards','job-cards-archive','estimates','estimates-archive','estimates-index','timesheets','timesheets-sharepoint','invoices','offsite-appointments','offsite-clock','offsite-bookings']);
const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._|:/-]{0,179}$/;
const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$/;
function fail(message,status=400){throw Object.assign(new Error(message),{status});}
function json(body,status,origin){return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'private, no-store',...(origin?{'access-control-allow-origin':origin,'access-control-allow-credentials':'true',vary:'Origin'}:{})}});}
function reference(input){
  if(!input||typeof input!=='object'||Array.isArray(input))fail('A source record is required');
  const kind=typeof input.kind==='string'?input.kind:'';
  const sourceId=typeof input.sourceId==='string'?input.sourceId.trim():'';
  const tenantId=typeof input.tenantId==='string'?input.tenantId.trim():'';
  // Archive IDs are provider-defined and may be up to 220 characters with
  // punctuation or Unicode. They are looked up as database keys and encoded
  // into a fixed local archive URL, never used as a destination URL.
  const validSource = kind==='estimates-index' ? /^idx-[a-f0-9]{64}$/.test(sourceId)
    : kind==='estimates-archive' ? !!sourceId && sourceId.length <= 220 && !/[\x00-\x1f\x7f]/.test(sourceId)
    : SOURCE_ID.test(sourceId) && !sourceId.includes('://');
  if(!KINDS.has(kind)||!validSource)fail('Invalid source record');
  if(kind==='invoices' ? !TENANT_ID.test(tenantId) : Boolean(tenantId))fail('Invalid source organisation');
  return {kind,sourceId,tenantId};
}
function safeDescriptor(result){
  if(!result||typeof result.label!=='string'||!result.label.trim()||result.label.length>500||typeof result.href!=='string'||!result.href.startsWith('/')||result.href.startsWith('//')||/[\x00-\x1f\\]/.test(result.href))fail('Source record could not be resolved',503);
  return {label:result.label,href:result.href};
}
export async function taskRecordLinksEndpoint(request,env,identity,authorizeTask,resolveSource,readJson,origin=''){
  const match=new URL(request.url).pathname.match(/^\/api\/tasks\/([^/]+)\/links$/);
  if(!match)return null;
  if(!['GET','POST'].includes(request.method))fail('Method not allowed',405);
  const taskId=decodeURIComponent(match[1]);
  const task=await authorizeTask(taskId,identity,request.method==='POST');
  if(request.method==='GET'){
    const found=await env.DB.prepare('SELECT link_id,source_kind,source_id,tenant_id FROM task_record_links WHERE task_id=? ORDER BY linked_at,link_id').bind(taskId).all();
    let someUnavailable=false;
    const resolved=await Promise.all((found.results||[]).map(async row=>{
      try {const descriptor=safeDescriptor(await resolveSource(identity,{kind:row.source_kind,sourceId:row.source_id,tenantId:row.tenant_id}));return {link_id:row.link_id,kind:row.source_kind,...descriptor};}
      catch(_){someUnavailable=true;return null;}
    }));
    // Enquiry tasks carry a protected source reference. Resolve it for each
    // viewer, never treating access to the task as access to the enquiry.
    let sourceId = '';
    try { const payload=JSON.parse(task.payload_json || '{}'); sourceId=typeof payload.sourceEnquiryId==='string' ? payload.sourceEnquiryId : ''; } catch (_) {}
    if (SOURCE_ID.test(sourceId) && !sourceId.includes('://')) {
      try { const descriptor=safeDescriptor(await resolveSource(identity,{kind:'enquiries',sourceId,tenantId:''})); resolved.push({link_id:'source-enquiry',kind:'enquiries',...descriptor}); }
      catch (_) { someUnavailable=true; }
    }
    await authorizeTask(taskId,identity,false);
    return json({links:resolved.filter(Boolean),some_unavailable:someUnavailable},200,origin);
  }
  const ref=reference(await readJson(request));
  safeDescriptor(await resolveSource(identity,ref));
  const latest=await authorizeTask(taskId,identity,true);
  if(latest.owner_oid!==task.owner_oid||latest.status!==task.status||latest.payload_json!==task.payload_json)fail('Task changed while linking. Refresh and try again.',409);
  const linkId=crypto.randomUUID(),at=new Date().toISOString();
  await env.DB.prepare(`INSERT OR IGNORE INTO task_record_links(link_id,task_id,source_kind,source_id,tenant_id,linked_by_oid,linked_at)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM task_record_links WHERE task_id=?) < 20
    AND EXISTS(SELECT 1 FROM records WHERE record_id=? AND kind='tasks' AND status<>'Deleted' AND owner_oid=? AND payload_json IS ?)`)
    .bind(linkId,taskId,ref.kind,ref.sourceId,ref.tenantId,identity.oid,at,taskId,taskId,task.owner_oid,task.payload_json).run();
  const saved=await env.DB.prepare('SELECT link_id FROM task_record_links WHERE task_id=? AND source_kind=? AND source_id=? AND tenant_id=?').bind(taskId,ref.kind,ref.sourceId,ref.tenantId).first();
  if(!saved)fail('Task changed or link limit reached',409);
  await authorizeTask(taskId,identity,true);
  return json({ok:true,link_id:saved.link_id,created:saved.link_id===linkId},saved.link_id===linkId?201:200,origin);
}
