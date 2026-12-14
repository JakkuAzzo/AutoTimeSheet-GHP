import { commitActivityMutation } from './activity-log.js';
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
  if (!row || row.tenant_id!==op.tenant || row.target_id!==op.target || row.action!==op.action || row.request_fingerprint!==op.fingerprint || row.actor_oid!==op.identity.oid || row.actor_upn!==op.identity.upn) throw conflict('Provider operation ID conflict');
  return {claimed:false,state:row.state,phase:row.phase};
}
export async function advanceProviderOperation(db, op, phase) {
  validate(op); if (phase!=='authorised' || op.action!=='send') throw new Error('Invalid provider operation phase');
  const mutation=db.prepare("UPDATE xero_activity_operations SET phase=?,updated_at=? WHERE operation_id=? AND state='pending' AND phase='started'").bind(phase,new Date().toISOString(),op.id);
  await commitActivityMutation(db,mutation,op.identity,{key:`xero-operation:${op.id}:authorised`,type:'xero_invoice_authorised',outcome:'confirmed',targetId:op.target,referenceType:'invoice_id',target:op.target},'Provider operation changed');
}
export async function finishProviderOperation(db, op, state) {
  validate(op); if (!['confirmed','rejected','unresolved','partially_confirmed'].includes(state)) throw new Error('Invalid provider outcome');
  const mutation=db.prepare("UPDATE xero_activity_operations SET state=?,updated_at=? WHERE operation_id=? AND state='pending'").bind(state,new Date().toISOString(),op.id);
  await commitActivityMutation(db,mutation,op.identity,{key:`xero-operation:${op.id}:outcome`,type:`xero_invoice_${op.action}`,outcome:state,targetId:op.target,referenceType:op.target==='new-invoice' ? '' : 'invoice_id',target:op.target==='new-invoice' ? '' : op.target},'Provider operation changed');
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
  if (!claim.claimed) throw Object.assign(conflict(`This operation is ${claim.state}; review its outcome before trying again.`),{operationState:claim.state});
  let phase='started';
  try {
    const result=await perform({authorised:async()=>{await advanceProviderOperation(db,op,'authorised');phase='authorised';}});
    await finishProviderOperation(db,op,'confirmed');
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
export async function listPendingProviderOperations(db, identity, scope='mine') {
  if (!identity?.oid || !identity?.upn) throw Object.assign(new Error('Authentication required'),{status:401});
  if (!['mine','all'].includes(scope)) throw Object.assign(new Error('Invalid activity scope'),{status:400});
  if (scope==='all' && !identity.isAdmin && !identity.canViewAllActivity) throw Object.assign(new Error('Activity is restricted to approved users'),{status:403});
  const result=await db.prepare(`SELECT operation_id,tenant_id,target_id,action,actor_name,actor_upn,state,phase,created_at,updated_at
    FROM xero_activity_operations WHERE state IN ('pending','unresolved','partially_confirmed')
    AND (?='all' OR (actor_oid=? AND actor_upn=?)) ORDER BY created_at DESC LIMIT 100`)
    .bind(scope,identity.oid,identity.upn).all();
  return result.results || [];
}
export async function getPendingProviderOperation(db, id, identity) {
  if (!identity?.oid || !identity?.upn) throw Object.assign(new Error('Authentication required'),{status:401});
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '')) throw Object.assign(new Error('Invalid operation ID'),{status:400});
  const all=Boolean(identity.isAdmin || identity.canViewAllActivity);
  const row=await db.prepare(`SELECT operation_id,tenant_id,target_id,action,actor_name,actor_upn,state,phase,created_at,updated_at
    FROM xero_activity_operations WHERE operation_id=? AND state IN ('pending','unresolved','partially_confirmed')
    AND (?=1 OR (actor_oid=? AND actor_upn=?))`).bind(id,all ? 1 : 0,identity.oid,identity.upn).first();
  if (!row) throw Object.assign(new Error('Operation not found'),{status:404});
  return row;
}
