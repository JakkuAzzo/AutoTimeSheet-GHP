const choices = ['default','classic','heritage','modern'];
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
function user(identity) { if (!identity?.oid || typeof identity.oid !== 'string') fail(403,'A signed-in staff account is required'); return identity.oid; }
export async function readPersonalDesign(db,identity) {
  const row=await db.prepare('SELECT theme,version,updated_at FROM personal_portal_design WHERE actor_oid=?').bind(user(identity)).first();
  return row || {theme:'default',version:0};
}
export async function savePersonalDesign(db,identity,body) {
  const oid=user(identity);
  if (!choices.includes(body?.theme) || !Number.isSafeInteger(body.version) || body.version<0) fail(400,'Choose a valid personal portal design');
  const now=new Date().toISOString();
  const result=body.version===0
    ? await db.prepare('INSERT INTO personal_portal_design (actor_oid,theme,version,updated_at) VALUES (?,?,1,?) ON CONFLICT(actor_oid) DO NOTHING').bind(oid,body.theme,now).run()
    : await db.prepare('UPDATE personal_portal_design SET theme=?,version=version+1,updated_at=? WHERE actor_oid=? AND version=?').bind(body.theme,now,oid,body.version).run();
  if (!result?.meta?.changes) fail(409,'Your design changed in another session. Reload before saving.');
  return readPersonalDesign(db,identity);
}
