const uuid = /^[0-9a-f-]{36}$/i;
const rid = /^[A-Za-z0-9][A-Za-z0-9_-]{11,119}$/;
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function clean(value, max, label, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > max) fail(400, `${label} ${required ? 'is required and ' : ''}must be no longer than ${max} characters.`);
  return result;
}
function actor(identity) { if (!identity?.oid || !identity?.upn) fail(401, 'A verified GMT account is required.'); }
function requestId(value) { if (!rid.test(String(value || ''))) fail(400, 'A valid request ID is required.'); return value; }
function appointment(row) { return row && {id:row.id, workDate:row.work_date, eta:row.eta, site:row.site, contact:row.contact, jobCard:row.job_card, note:row.note, assignedUpn:row.assigned_upn, createdBy:row.created_by_upn, createdAt:row.created_at, updatedAt:row.updated_at}; }
function attendance(row) { return row && {id:row.id, appointmentId:row.appointment_id, engineerUpn:row.engineer_upn, engineerName:row.engineer_name, action:row.action, time:row.occurred_at, site:row.site, firstName:row.first_name, lastName:row.last_name, role:row.role}; }
async function get(db,id) { return db.prepare('SELECT * FROM offsite_appointments WHERE id = ?').bind(id).first(); }
function dateValid(value) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value); if (!m) return false; const d = new Date(`${value}T12:00:00Z`); return !Number.isNaN(d.valueOf()) && d.toISOString().slice(0,10) === value; }
function duplicate(row, identity, fields, map) {
  if (!row) return null;
  if (row[map.actor] !== identity.oid || Object.entries(fields).some(([key,value]) => row[map[key] || key] !== value)) fail(409, 'This request ID was already used for different details.');
  return row;
}
export async function offsiteAppointmentsEndpoint(request, env, identity, readJson) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/api/offsite-appointments')) return null;
  actor(identity);
  const db = env.DB;
  if (path === '/api/offsite-appointments' && request.method === 'GET') {
    const result = await db.prepare('SELECT * FROM offsite_appointments ORDER BY work_date DESC, eta ASC').all();
    return {status:200, body:{appointments:(result.results || []).map(appointment)}};
  }
  if (path === '/api/offsite-appointments' && request.method === 'POST') {
    const body = await readJson(request); const idempotency = requestId(body.requestId);
    const fields = {work_date:clean(body.workDate,10,'Date',true), eta:clean(body.eta,5,'ETA',true), site:clean(body.site,240,'Location',true), contact:clean(body.contact,240,'Email or phone number',true), job_card:clean(body.jobCard,240,'Job card'), note:clean(body.note,1000,'Note')};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.contact) && !/^[+\d][\d ()+.-]{4,30}$/.test(fields.contact)) fail(400, 'Enter a valid email address or phone number.');
    if (!dateValid(fields.work_date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(fields.eta)) fail(400,'Choose a valid date and ETA.');
    let row = duplicate(await db.prepare('SELECT * FROM offsite_appointments WHERE request_id = ?').bind(idempotency).first(), identity, fields, {actor:'created_by_oid'});
    if (row) return {status:200,body:{appointment:appointment(row),idempotent:true}};
    const id=crypto.randomUUID(), now=new Date().toISOString();
    try { await db.prepare('INSERT INTO offsite_appointments (id,request_id,created_by_oid,created_by_upn,work_date,eta,site,contact,job_card,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,idempotency,identity.oid,identity.upn,fields.work_date,fields.eta,fields.site,fields.contact,fields.job_card,fields.note,now,now).run(); }
    catch (error) { row=duplicate(await db.prepare('SELECT * FROM offsite_appointments WHERE request_id = ?').bind(idempotency).first(),identity,fields,{actor:'created_by_oid'}); if (!row) throw error; return {status:200,body:{appointment:appointment(row),idempotent:true}}; }
    return {status:201,body:{appointment:appointment(await get(db,id))}};
  }
  const match = path.match(/^\/api\/offsite-appointments\/([0-9a-f-]{36})\/(assignment|attendance)$/i);
  if (!match || !uuid.test(match[1]) || request.method !== 'POST') return {status:405,body:{error:'Method not allowed.'}};
  const current=await get(db,match[1]); if (!current) fail(404,'Appointment not found.');
  const body=await readJson(request);
  if (match[2] === 'assignment') {
    const upn=clean(body.engineerUpn,240,'Engineer email',true).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(upn)) fail(400,'Enter the engineer’s signed-in email address.');
    const expected=clean(body.updatedAt,40,'Appointment version',true);
    if (expected !== current.updated_at) fail(409,'This appointment changed. Reopen it and try again.');
    const now=new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString();
    const update=db.prepare('UPDATE offsite_appointments SET assigned_upn = ?, updated_at = ? WHERE id = ? AND updated_at = ?').bind(upn,now,current.id,expected);
    const audit=db.prepare('INSERT INTO offsite_appointment_assignments (id,appointment_id,actor_oid,actor_upn,assigned_upn,created_at) SELECT ?,?,?,?,?,? WHERE changes() > 0').bind(crypto.randomUUID(),current.id,identity.oid,identity.upn,upn,now);
    let result;
    if (db.batch) [result] = await db.batch([update,audit]); else { result=await update.run(); if (Number(result?.meta?.changes)>0) await audit.run(); }
    if (!(Number(result?.meta?.changes)>0)) fail(409,'This appointment changed. Reopen it and try again.');
    return {status:200,body:{appointment:appointment(await get(db,current.id))}};
  }
  const idempotency=requestId(body.requestId);
  const fields={appointment_id:current.id, action:clean(body.action,20,'Action',true), occurred_at:clean(body.time,40,'Time',true), site:clean(body.site,240,'Location',true), first_name:clean(body.firstName,120,'First name',true), last_name:clean(body.lastName,120,'Last name',true), role:clean(body.role,240,'Role',true)};
  if (!['arrival','departure'].includes(fields.action) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(fields.occurred_at) || !Number.isFinite(Date.parse(fields.occurred_at))) fail(400,'Choose a valid arrival or departure and time.');
  let row=duplicate(await db.prepare('SELECT * FROM offsite_appointment_attendance WHERE request_id = ?').bind(idempotency).first(),identity,fields,{actor:'engineer_oid'});
  if (row) return {status:200,body:{attendance:attendance(row),idempotent:true}};
  if (!current.assigned_upn || current.assigned_upn.toLowerCase() !== identity.upn.toLowerCase()) fail(403,'Only the assigned engineer can record attendance.');
  const id=crypto.randomUUID(), now=new Date().toISOString();
  try { await db.prepare('INSERT INTO offsite_appointment_attendance (id,request_id,appointment_id,engineer_oid,engineer_upn,engineer_name,action,occurred_at,site,first_name,last_name,role,created_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM offsite_appointments WHERE id = ? AND lower(assigned_upn) = lower(?))').bind(id,idempotency,current.id,identity.oid,identity.upn,String(identity.name || identity.upn).slice(0,240),fields.action,fields.occurred_at,fields.site,fields.first_name,fields.last_name,fields.role,now,current.id,identity.upn).run(); }
  catch (error) { row=duplicate(await db.prepare('SELECT * FROM offsite_appointment_attendance WHERE request_id = ?').bind(idempotency).first(),identity,fields,{actor:'engineer_oid'}); if (!row) throw error; return {status:200,body:{attendance:attendance(row),idempotent:true}}; }
  row=await db.prepare('SELECT * FROM offsite_appointment_attendance WHERE id = ?').bind(id).first();
  if (!row) fail(409, 'The appointment assignment changed. Refresh and try again.');
  return {status:201,body:{attendance:attendance(row)}};
}
