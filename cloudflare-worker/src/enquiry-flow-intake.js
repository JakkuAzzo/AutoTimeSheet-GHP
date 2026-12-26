// Protected receiver for a trusted, delegated Microsoft 365 intake flow. The
// flow must derive enquiry metadata from the actual mailbox message and verify
// its source and classification before sending it here.
import { MAX_ENQUIRY_MESSAGE_CHARS } from './task-body-limits.js';
const csv = value => new Set(String(value || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean));
const fail = (message,status=400) => { throw Object.assign(new Error(message),{status}); };
const field = (value,name,max,required=false) => {
  if (value != null && typeof value !== 'string') fail(`${name} must be text`);
  const result = String(value || '').trim();
  if (result.length > max) fail(`${name} is too long`,413);
  if (required && !result) fail(`${name} is required`);
  return result;
};
export async function ingestFlowEnquiry(request,env,identity,readJson) {
  const actors=csv(env.ENQUIRY_INTAKE_OIDS),mailboxes=csv(env.ENQUIRY_INTAKE_MAILBOXES);
  const audiences=new Set([...csv(env.ENQUIRY_INTAKE_AUDIENCES)].map(value=>value.replace(/\/+$/, ''))),clients=csv(env.ENQUIRY_INTAKE_CLIENT_IDS);
  const requiredScope=String(env.ENQUIRY_INTAKE_SCOPE || '').trim();
  if (!actors.size || !mailboxes.size || !audiences.size || !clients.size || !requiredScope || /\s/.test(requiredScope)) fail('Enquiry flow intake is not configured',503);
  if (!identity?.oid || !actors.has(String(identity.oid).toLowerCase()) || !(identity.taskStaffUpns || []).includes(identity.upn)
      || !audiences.has(String(identity.aud || '').toLowerCase()) || !clients.has(String(identity.clientId || '').toLowerCase())
      || !Array.isArray(identity.scopes) || !identity.scopes.includes(requiredScope)) fail('Enquiry intake is restricted to the configured flow account',403);
  const input=await readJson(request);
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('A valid enquiry is required');
  let recordId=field(input.recordId,'Enquiry ID',180);
  const mailbox=field(input.mailbox,'Mailbox',320,true).toLowerCase();
  if (!mailboxes.has(mailbox)) fail('Source mailbox is not permitted',403);
  const sourceMessageId=field(input.outlookMessageId,'Source message ID',2000,true);
  const action=field(input.action,'Action',40,true);
  if (!['website_enquiry','booking_request','email_enquiry'].includes(action)) fail('Unsupported enquiry action');
  if (action==='email_enquiry') {
    // A trusted flow must use the same immutable Outlook message ID on every
    // delivery. Derive the ID here so the flow does not need a hash connector.
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${mailbox}\n${sourceMessageId}`));
    const expected='enquiry-email-'+Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
    if (recordId && recordId!==expected) fail('Direct email enquiry ID does not match the source message');
    recordId=expected;
  }
  if (!/^enquiry-[a-z0-9-]{8,172}$/i.test(recordId)) fail('A valid enquiry ID is required');
  const name=field(input.customerName,'Customer name',240,true);
  const email=field(input.customerEmail,'Customer email',320,true);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('A valid customer email is required');
  const phone=field(input.customerPhone,'Customer phone',120);
  const requestType=field(input.requestType,'Request type',120,true);
  const serviceTopic=field(input.serviceTopic,'Service topic',160);
  const message=field(input.message,'Message',MAX_ENQUIRY_MESSAGE_CHARS,true);
  const preferredDate=field(input.preferredDate,'Preferred date',10);
  const preferredTime=field(input.preferredTime,'Preferred time',5);
  const duration=field(input.duration,'Duration',60);
  if (action==='booking_request') {
    const date=new Date(preferredDate+'T00:00:00Z');
    const validDate=/^\d{4}-\d{2}-\d{2}$/.test(preferredDate) && !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10)===preferredDate;
    const validTime=/^([01]\d|2[0-3]):[0-5]\d$/.test(preferredTime);
    if (!validDate || !validTime || !['Call','Meeting'].includes(requestType) || !['30 minutes','60 minutes','90 minutes'].includes(duration)) fail('Valid booking details are required');
  }
  const payload={enquiryId:recordId,customerName:name,customerEmail:email,customerPhone:phone,requestType,serviceTopic,message,mailbox,inboxStatus:'Received from Microsoft 365',sourceMessageId,sourceAction:action,preferredDate,preferredTime,duration};
  const {sourceMessageId: ignored, ...stable} = payload;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(stable)));
  const fingerprint=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
  const stamp=new Date().toISOString(), payloadJson=JSON.stringify(payload);
  const result=await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,start_date,end_date,record_date,submitted_at,updated_at,issue,payload_json)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM enquiry_flow_receipts WHERE enquiry_id=?)`)
      .bind(recordId,identity.oid,identity.upn,identity.name || identity.upn,'enquiries','customer_enquiry','New','','','',stamp,stamp,'',payloadJson,recordId),
    env.DB.prepare(`INSERT OR IGNORE INTO enquiry_flow_receipts(enquiry_id,owner_oid,fingerprint,first_message_id,received_at)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM records WHERE record_id=? AND owner_oid=? AND owner_upn=? AND kind='enquiries' AND payload_json IS ?)`)
      .bind(recordId,identity.oid,fingerprint,sourceMessageId,stamp,recordId,identity.oid,identity.upn,payloadJson)
  ]);
  const saved=await env.DB.prepare('SELECT r.kind,r.status,r.owner_oid,r.owner_upn,q.fingerprint,q.owner_oid AS receipt_owner FROM records r LEFT JOIN enquiry_flow_receipts q ON q.enquiry_id=r.record_id WHERE r.record_id = ?').bind(recordId).first();
  if (!saved || saved.kind!=='enquiries' || saved.owner_oid!==identity.oid || saved.owner_upn!==identity.upn || saved.receipt_owner!==identity.oid || saved.status==='Deleted' || saved.fingerprint!==fingerprint) fail('Enquiry ID already exists with different details',409);
  // D1 may include the queue trigger's insert in meta.changes, so a new
  // enquiry can report more than one changed row. A no-op reports zero.
  return {record_id:recordId,created:Number(result?.[0]?.meta?.changes || 0)>0};
}
