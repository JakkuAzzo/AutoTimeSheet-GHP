import { commitActivityMutation, parseActivityCursor } from './activity-log.js';
const conflict = message => Object.assign(new Error(message), {status:409});
function validate(op) {
  if (!op || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(op.id || '') ||
      !['create','update','send','delete'].includes(op.action) || !/^[a-f0-9]{64}$/.test(op.fingerprint || '') ||
      !op.tenant || String(op.tenant).length>160 || !op.target || String(op.target).length>180 || !op.identity?.oid || !op.identity?.upn) throw Object.assign(new Error('Invalid provider operation'),{status:400});
}
export async function claimProviderOperation(db, op) {
  validate(op);
  const timestamp=new Date().toISOString();
  try {
    const result=await db.prepare(`INSERT INTO xero_activity_operations (operation_id,tenant_id,target_id,action,request_fingerprint,actor_oid,actor_upn,actor_name,state,phase,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?, 'pending','started',?,?) ON CONFLICT(operation_id) DO NOTHING`)
      .bind(op.id,op.tenant,op.target,op.action,op.fingerprint,op.identity.oid,op.identity.upn,op.identity.name || op.identity.upn,timestamp,timestamp).run();
    if (Number(result?.meta?.changes || 0)===1) return {claimed:true,state:'pending',phase:'started'};
  } catch(error) {
    if (/UNIQUE constraint failed/i.test(String(error?.message || ''))) throw conflict('An operation for this invoice is in progress or unresolved. Review it before trying again.');
    throw error;
  }
  const row=await db.prepare('SELECT * FROM xero_activity_operations WHERE operation_id=?').bind(op.id).first();
  if (!row || row.tenant_id!==op.tenant || row.target_id!==op.target || row.action!==op.action || row.request_fingerprint!==op.fingerprint || row.actor_oid.toLowerCase()!==op.identity.oid.toLowerCase()) throw conflict('Provider operation ID conflict');
  return {claimed:false,state:row.state,phase:row.phase,...(row.state==='confirmed' ? {acknowledged:row.acknowledged===1} : {}),...(row.reviewed===1 ? {reviewed:true} : {})};
}
export async function advanceProviderOperation(db, op, phase) {
  validate(op); if (phase!=='authorised' || op.action!=='send') throw new Error('Invalid provider operation phase');
  const mutation=db.prepare("UPDATE xero_activity_operations SET phase=?,updated_at=? WHERE operation_id=? AND state='pending' AND phase='started'").bind(phase,new Date().toISOString(),op.id);
  await commitActivityMutation(db,mutation,op.identity,{key:`xero-operation:${op.id}:authorised`,type:'xero_invoice_authorised',outcome:'confirmed',targetId:op.target,referenceType:'invoice_id',target:op.target},'Provider operation changed');
}
export async function finishProviderOperation(db, op, state, details={}) {
  validate(op); if (!['confirmed','rejected','unresolved','partially_confirmed'].includes(state)) throw new Error('Invalid provider outcome');
  const invoiceId=typeof details.invoiceId==='string' ? details.invoiceId : '';
  const number=typeof details.invoiceNumber==='string' && details.invoiceNumber.length<=160 ? details.invoiceNumber : '';
  if (invoiceId.length>180 || (invoiceId && op.target!=='new-invoice' && invoiceId!==op.target) || (state==='confirmed' && op.action==='create' && !invoiceId)) throw new Error('Invalid confirmed invoice reference');
  const target=invoiceId || (op.target==='new-invoice' ? '' : op.target);
  const mutation=db.prepare("UPDATE xero_activity_operations SET state=?,updated_at=?,result_invoice_id=?,result_invoice_number=? WHERE operation_id=? AND state='pending'").bind(state,new Date().toISOString(),invoiceId,number,op.id);
  await commitActivityMutation(db,mutation,op.identity,{key:`xero-operation:${op.id}:outcome`,type:`xero_invoice_${op.action}`,outcome:state,targetId:target,referenceType:number ? 'invoice_number' : target ? 'invoice_id' : '',target:number || target},'Provider operation changed');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
export async function providerFingerprint(value) {
  const data=new TextEncoder().encode(JSON.stringify(canonical(value)));
  const digest=await crypto.subtle.digest('SHA-256',data);
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function executeProviderOperation(db, op, perform) {
  const claim=await claimProviderOperation(db,op);
  if (!claim.claimed) throw Object.assign(conflict(claim.reviewed ? 'This operation was reviewed. Start a new action only after checking the finding.' : `This operation is ${claim.state}; review its outcome before trying again.`),{operationState:claim.state,operationAcknowledged:claim.acknowledged===true,operationReviewed:claim.reviewed===true});
  let phase='started';
  try {
    const result=await perform({authorised:async()=>{await advanceProviderOperation(db,op,'authorised');phase='authorised';}});
    let details={};
    if (result && typeof result.clone==='function') {
      const body=await result.clone().json();
      details={invoiceId:body?.invoice?.invoice_id || '',invoiceNumber:body?.invoice?.invoice_number || ''};
      if (!details.invoiceId) throw new Error('Xero did not return a confirmed invoice reference');
    }
    await finishProviderOperation(db,op,'confirmed',details);
    return result;
  } catch (error) {
    const state=phase==='authorised' ? 'partially_confirmed' : error?.code==='XERO_CONFIRMED_VALIDATION' ? 'rejected' : 'unresolved';
    let persisted=false;
    try { await finishProviderOperation(db,op,state); persisted=true; }
    catch (_) { /* The durable pending operation blocks replay even if logging is unavailable. */ }
    if (state==='rejected' && persisted) throw Object.assign(new Error('Xero rejected the invoice request. Check its details before trying again.'),{status:422,operationState:'rejected'});
    throw Object.assign(new Error('The Xero operation outcome needs review before another attempt.'),{status:409});
  }
}
export async function listPendingProviderOperations(db, identity, scope='mine', before='') {
  if (!identity?.oid || !identity?.upn) throw Object.assign(new Error('Authentication required'),{status:401});
  if (!['mine','all'].includes(scope)) throw Object.assign(new Error('Invalid activity scope'),{status:400});
  if (scope==='all' && !identity.isAdmin && !identity.canViewAllActivity) throw Object.assign(new Error('Activity is restricted to approved users'),{status:403});
  const cursor=parseActivityCursor(before);
  const clauses=["(state='pending' OR (state IN ('unresolved','partially_confirmed') AND reviewed=0) OR (state='confirmed' AND acknowledged=0))"],bindings=[];
  if (scope==='mine') {clauses.push('actor_oid=? COLLATE NOCASE');bindings.push(identity.oid);}
  if (cursor.timestamp) {clauses.push('(created_at<? OR (created_at=? AND operation_id<?))');bindings.push(cursor.timestamp,cursor.timestamp,cursor.id);}
  const result=await db.prepare(`SELECT operation_id,tenant_id,target_id,action,actor_oid,actor_name,actor_upn,state,phase,acknowledged,result_invoice_id,result_invoice_number,created_at,updated_at
    FROM xero_activity_operations WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC,operation_id DESC LIMIT 101`).bind(...bindings).all();
  const rows=result.results || [], page=rows.slice(0,100),last=page[page.length-1];
  const operations=page.map(({actor_oid,...row})=>({...row,can_acknowledge:row.state==='confirmed' && actor_oid.toLowerCase()===identity.oid.toLowerCase()}));
  return {operations,next:rows.length>100 ? last.created_at+'|'+last.operation_id : null};
}
export async function getPendingProviderOperation(db, id, identity) {
  if (!identity?.oid || !identity?.upn) throw Object.assign(new Error('Authentication required'),{status:401});
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '')) throw Object.assign(new Error('Invalid operation ID'),{status:400});
  const all=Boolean(identity.isAdmin || identity.canViewAllActivity);
  const row=await db.prepare(`SELECT operation_id,tenant_id,target_id,action,actor_oid,actor_name,actor_upn,state,phase,acknowledged,result_invoice_id,result_invoice_number,created_at,updated_at
    FROM xero_activity_operations WHERE operation_id=? AND (state='pending' OR (state IN ('unresolved','partially_confirmed') AND reviewed=0) OR (state='confirmed' AND acknowledged=0))
    AND (?=1 OR actor_oid=? COLLATE NOCASE)`).bind(id,all ? 1 : 0,identity.oid).first();
  if (!row) throw Object.assign(new Error('Operation not found'),{status:404});
  return row;
}

export async function acknowledgeProviderOperation(db, id, identity) {
  const operation=await getPendingProviderOperation(db,id,identity);
  if (operation.actor_oid.toLowerCase()!==identity.oid.toLowerCase()) throw Object.assign(new Error('Only the person who started the operation can acknowledge it'),{status:403});
  if (operation.state!=='confirmed') throw conflict('Only a confirmed operation can be acknowledged');
  const invoiceId=operation.result_invoice_id || (operation.target_id==='new-invoice' ? '' : operation.target_id);
  if (!invoiceId) throw conflict('The confirmed invoice must be identified before acknowledgement');
  const mutation=db.prepare("UPDATE xero_activity_operations SET acknowledged=1,updated_at=? WHERE operation_id=? AND state='confirmed' AND acknowledged=0").bind(new Date().toISOString(),id);
  await commitActivityMutation(db,mutation,identity,{key:`xero-operation:${id}:acknowledged`,type:'xero_operation_acknowledged',outcome:'confirmed',targetId:invoiceId,target:operation.result_invoice_number || invoiceId,referenceType:operation.result_invoice_number ? 'invoice_number' : 'invoice_id'},'Operation changed while being acknowledged');
}

export async function resolveProviderOperation(db,id,identity,review) {
  if (!identity?.isXeroAdmin) throw Object.assign(new Error('Xero access is required'),{status:403});
  if (!review || !['effect_confirmed','no_effect_confirmed','unknown_risk_accepted'].includes(review.decision) || typeof review.note!=='string' || review.note.trim().length<20 || review.note.trim().length>1000 || Object.keys(review).some(key=>!['decision','note'].includes(key))) throw Object.assign(new Error('Record your finding and the evidence reviewed'),{status:400});
  const operation=await getPendingProviderOperation(db,id,identity);
  if (!['unresolved','partially_confirmed'].includes(operation.state)) throw conflict('Only an uncertain, completed operation can be reviewed');
  const timestamp=new Date().toISOString();
  const mutation=db.prepare("UPDATE xero_activity_operations SET reviewed=1,updated_at=? WHERE operation_id=? AND state IN ('unresolved','partially_confirmed') AND reviewed=0").bind(timestamp,id);
  const recorded=db.prepare('INSERT INTO xero_activity_operation_reviews (operation_id,reviewer_oid,reviewer_upn,decision,note,reviewed_at) VALUES (?,?,?,?,?,?)').bind(id,identity.oid,identity.upn,review.decision,review.note.trim(),timestamp);
  const invoiceId=operation.result_invoice_id || (operation.target_id==='new-invoice' ? '' : operation.target_id);
  await commitActivityMutation(db,mutation,identity,{key:`xero-operation:${id}:reviewed`,type:'xero_operation_reviewed',outcome:review.decision,targetId:invoiceId,target:operation.result_invoice_number || invoiceId,referenceType:operation.result_invoice_number ? 'invoice_number' : invoiceId ? 'invoice_id' : ''},'Operation changed while being reviewed',[recorded]);
}

export async function getProviderOperationReview(db,id,identity) {
  if (!identity?.isXeroAdmin) throw Object.assign(new Error('Xero access is required'),{status:403});
  if (!identity.oid || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '')) throw Object.assign(new Error('Invalid operation ID'),{status:400});
  const row=await db.prepare(`SELECT r.operation_id,r.reviewer_oid,r.reviewer_upn,r.decision,r.note,r.reviewed_at,o.actor_oid
    FROM xero_activity_operation_reviews r JOIN xero_activity_operations o ON o.operation_id=r.operation_id WHERE r.operation_id=?`).bind(id).first();
  const oid=identity.oid.toLowerCase();
  if (!row || (!identity.isAdmin && !identity.canViewAllActivity && row.actor_oid.toLowerCase()!==oid && row.reviewer_oid.toLowerCase()!==oid)) throw Object.assign(new Error('Review not found'),{status:404});
  const {actor_oid,reviewer_oid,...visible}=row;return visible;
}
