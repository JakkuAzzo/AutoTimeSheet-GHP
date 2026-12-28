// Task attachment bytes require a private TASK_ATTACHMENTS R2 binding. The
// caller supplies authorization against the current, protected task record.
const MAX_FILE = 20 * 1024 * 1024;
const MAX_TOTAL = 100 * 1024 * 1024;
const MAX_COUNT = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function fail(message, status=400) { throw Object.assign(new Error(message), {status}); }
function response(body,status=200,origin='') { return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store',...(origin?{'access-control-allow-origin':origin,'access-control-allow-credentials':'true','vary':'Origin'}:{})}}); }
function wellFormedFilename(value) {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}
function metadata(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Attachment metadata is required');
  const fileName = typeof input.fileName === 'string' ? input.fileName.trim() : '';
  const sizeBytes = Number(input.sizeBytes);
  const sha256 = typeof input.sha256 === 'string' ? input.sha256.toLowerCase() : '';
  if (!fileName || fileName.length > 220 || fileName === '.' || fileName === '..' || /[\/\\\x00-\x1f\x7f]/.test(fileName) || !wellFormedFilename(fileName)) fail('Invalid attachment filename');
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_FILE) fail('Attachment must be between 1 byte and 20 MiB',413);
  if (!/^[a-f0-9]{64}$/.test(sha256)) fail('A valid attachment SHA-256 is required');
  return {fileName,sizeBytes,sha256};
}
function projection(row) { return {attachment_id:row.attachment_id,file_name:row.file_name,size_bytes:Number(row.size_bytes),uploaded_at:row.completed_at}; }
async function boundedBytes(request, expected) {
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length)!==expected)) fail('Attachment size does not match reservation',409);
  if (!request.body) fail('Attachment content is required');
  const reader=request.body.getReader(), chunks=[]; let total=0;
  while (true) { const {value,done}=await reader.read(); if(done)break; total+=value.byteLength; if(total>expected || total>MAX_FILE) {await reader.cancel();fail('Attachment size exceeds reservation',413)} chunks.push(value); }
  if(total!==expected) fail('Attachment size does not match reservation',409);
  const result=new Uint8Array(total); let pos=0; for(const chunk of chunks){result.set(chunk,pos);pos+=chunk.byteLength;} return result;
}
async function readMetadata(request) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > 8192) fail('Attachment metadata too large', 413);
  if (!request.body) fail('Attachment metadata is required');
  const reader = request.body.getReader(), chunks = []; let total = 0;
  while (true) { const {value, done} = await reader.read(); if (done) break; total += value.byteLength;
    if (total > 8192) { await reader.cancel(); fail('Attachment metadata too large', 413); } chunks.push(value); }
  const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes)); } catch (_) { fail('Invalid attachment metadata'); }
}
function digestHex(buffer){ return Array.from(new Uint8Array(buffer),b=>b.toString(16).padStart(2,'0')).join(''); }
async function find(env,id,attachmentId){
  if(!UUID.test(attachmentId)) fail('Attachment not found',404);
  const row=await env.DB.prepare('SELECT * FROM task_attachments WHERE record_id=? AND attachment_id=?').bind(id,attachmentId).first();
  if(!row) fail('Attachment not found',404);return row;
}
function checkObject(object,row){return object && Number(object.size)===Number(row.size_bytes) && object.checksums?.sha256 && digestHex(object.checksums.sha256)===row.sha256;}

export async function taskAttachmentsEndpoint(request,env,identity,authorizeTask,origin='') {
  const path=new URL(request.url).pathname;
  const match=path.match(/^\/api\/tasks\/([^/]+)\/attachments(?:\/([^/]+)(\/content)?)?$/);
  if(!match)return null;
  const id=decodeURIComponent(match[1]);const attachmentId=match[2]?decodeURIComponent(match[2]):'';
  const content=Boolean(match[3]);
  const write=['POST','PUT','DELETE'].includes(request.method);
  if (!((!attachmentId && ['GET','POST'].includes(request.method)) || (attachmentId && content && ['GET','PUT'].includes(request.method)) || (attachmentId && !content && request.method==='DELETE'))) fail('Method not allowed',405);
  let task=await authorizeTask(id,identity,write);
  if(!env.TASK_ATTACHMENTS) fail('Private task attachment storage is unavailable',503);
  if(!attachmentId && request.method==='GET') {
    const result=await env.DB.prepare("SELECT * FROM task_attachments WHERE record_id=? AND status='complete' ORDER BY completed_at, attachment_id").bind(id).all();
    const pending=await env.DB.prepare("SELECT attachment_id,file_name,size_bytes,actor_oid FROM task_attachments WHERE record_id=? AND status='uploading' AND (actor_oid=? OR ?=1) ORDER BY created_at,attachment_id").bind(id,identity.oid,task.owner_oid===identity.oid?1:0).all();
    const current=await authorizeTask(id,identity,false);
    return response({attachments:(result.results||[]).map(projection),pending:(pending.results||[]).filter(row=>row.actor_oid===identity.oid||current.owner_oid===identity.oid).map(row=>({attachment_id:row.attachment_id,file_name:row.file_name,size_bytes:Number(row.size_bytes),can_cancel:row.actor_oid===identity.oid||current.owner_oid===identity.oid}))},200,origin);
  }
  if(!attachmentId && request.method==='POST') {
    const item=metadata(await readMetadata(request));
    let existing=await env.DB.prepare('SELECT * FROM task_attachments WHERE record_id=? AND file_name=? AND sha256=? AND actor_oid=? AND status IN (\'uploading\',\'complete\')').bind(id,item.fileName,item.sha256,identity.oid).first();
    if(existing) {if(Number(existing.size_bytes)!==item.sizeBytes)fail('Attachment metadata conflicts',409);await authorizeTask(id,identity,true);return response({attachmentId:existing.attachment_id,complete:existing.status==='complete'},200,origin);}
    const aid=crypto.randomUUID(),key=`task-attachments/${aid}`,createdAt=new Date().toISOString();
    await env.DB.prepare(`INSERT OR IGNORE INTO task_attachments (attachment_id,record_id,object_key,file_name,size_bytes,sha256,actor_oid,actor_upn,status,created_at)
      SELECT ?,?,?,?,?,?,?,?,'uploading',? WHERE
      (SELECT COUNT(*) FROM task_attachments WHERE record_id=? AND status IN ('uploading','complete')) < ? AND
      (SELECT COALESCE(SUM(size_bytes),0) FROM task_attachments WHERE record_id=?) + ? <= ? AND
      EXISTS(SELECT 1 FROM records WHERE record_id=? AND kind='tasks' AND status<>'Deleted' AND payload_json IS ?)`)
      .bind(aid,id,key,item.fileName,item.sizeBytes,item.sha256,identity.oid,identity.upn,createdAt,id,MAX_COUNT,id,item.sizeBytes,MAX_TOTAL,id,task.payload_json).run();
    existing=await env.DB.prepare('SELECT * FROM task_attachments WHERE record_id=? AND file_name=? AND sha256=? AND actor_oid=? AND status IN (\'uploading\',\'complete\')').bind(id,item.fileName,item.sha256,identity.oid).first();
    if(!existing)fail('Task changed or attachment quota exceeded',409);
    await authorizeTask(id,identity,true);
    return response({attachmentId:existing.attachment_id,complete:existing.status==='complete'},existing.attachment_id===aid?201:200,origin);
  }
  const row=await find(env,id,attachmentId);
  if (request.method==='DELETE') {
    if (row.actor_oid !== identity.oid && task.owner_oid !== identity.oid) fail('Only the uploader or task creator can cancel this upload',403);
    if (row.status==='cancelled') { await authorizeTask(id,identity,true); return response({ok:true,attachmentId,cancelled:true},200,origin); }
    if (row.status!=='uploading') fail('Only an unfinished upload can be cancelled',409);
    const result=await env.DB.prepare(`UPDATE task_attachments SET status='cancelled' WHERE record_id=? AND attachment_id=? AND status='uploading' AND EXISTS(SELECT 1 FROM records WHERE record_id=? AND kind='tasks' AND status<>'Deleted' AND payload_json IS ?)`)
      .bind(id,attachmentId,id,task.payload_json).run();
    if(Number(result?.meta?.changes||0)!==1) fail('Task or upload changed. Refresh and try again.',409);
    return response({ok:true,attachmentId,cancelled:true},200,origin);
  }
  if(request.method==='GET') {
    if(row.status!=='complete')fail('Attachment is not complete',409);
    const object=await env.TASK_ATTACHMENTS.get(row.object_key);
    await authorizeTask(id,identity,false);
    if(!checkObject(object,row) || !object.body)fail('Attachment content is unavailable or failed verification',503);
    const filename=encodeURIComponent(row.file_name).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
    return new Response(object.body,{status:200,headers:{'content-type':'application/octet-stream','content-length':String(row.size_bytes),'content-disposition':`attachment; filename*=UTF-8''${filename}`,'cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox",...(origin?{'access-control-allow-origin':origin,'access-control-allow-credentials':'true','vary':'Origin'}:{})}});
  }
  if(row.actor_oid!==identity.oid)fail('Upload reservation belongs to another account',403);
  if(row.status==='complete'){await authorizeTask(id,identity,true);return response({ok:true,attachment:projection(row)},200,origin);}
  if(row.status!=='uploading')fail('Upload is no longer active',410);
  const bytes=await boundedBytes(request,Number(row.size_bytes));
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  if(digestHex(digest)!==row.sha256)fail('Attachment checksum does not match reservation',409);
  task=await authorizeTask(id,identity,true);
  const object=await env.TASK_ATTACHMENTS.put(row.object_key,bytes,{onlyIf:new Headers({'If-None-Match':'*'}),sha256:digest});
  if(!checkObject(object||await env.TASK_ATTACHMENTS.head(row.object_key),row))fail('Stored attachment could not be verified',409);
  const at=new Date().toISOString();
  const update=env.DB.prepare(`UPDATE task_attachments SET status='complete',completed_at=? WHERE attachment_id=? AND record_id=? AND actor_oid=? AND status='uploading' AND EXISTS(SELECT 1 FROM records WHERE record_id=? AND kind='tasks' AND status<>'Deleted' AND payload_json IS ?)`)
    .bind(at,attachmentId,id,identity.oid,id,task.payload_json);
  const audit=env.DB.prepare(`INSERT OR IGNORE INTO task_attachment_audit(attachment_id,record_id,actor_oid,action,created_at)
    SELECT attachment_id,record_id,actor_oid,'uploaded',? FROM task_attachments WHERE attachment_id=? AND record_id=? AND status='complete'`).bind(at,attachmentId,id);
  const result=await env.DB.batch([update,audit]);
  if(Number(result?.[0]?.meta?.changes||0)!==1) {
    await authorizeTask(id,identity,true);
    const current=await find(env,id,attachmentId);
    if(current.status!=='complete')fail('Task changed while uploading. Retry after refreshing.',409);
    return response({ok:true,attachment:projection(current)},200,origin);
  }
  await authorizeTask(id,identity,true);
  return response({ok:true,attachment:projection({...row,completed_at:at})},200,origin);
}
