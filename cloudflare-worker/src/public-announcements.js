// A local wall time must identify exactly one instant in London. Reject DST gaps
// and repeated times instead of silently choosing an unintended expiry.
export function londonInstant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) throw new Error('Enter a valid London date and time');
  const naive = Date.parse(value + ':00Z');
  if (!Number.isFinite(naive)) throw new Error('Enter a valid London date and time');
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const matches = [0, 60].map(minutes => naive - minutes * 60000).filter(ms => {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}` === value;
  });
  if (matches.length !== 1) throw new Error('This London time is invalid or occurs twice during the clock change; choose another time');
  return new Date(matches[0]).toISOString();
}
export async function currentAnnouncement(db, now = new Date().toISOString()) {
  const row = await db.prepare('SELECT message, starts_at, ends_at, placement FROM public_announcement WHERE id = 1 AND enabled = 1 AND starts_at <= ? AND ends_at > ?').bind(now, now).first();
  return row || null;
}
export async function manageAnnouncement(request, env, identity, readJson) {
  if (!identity?.isAdmin) throw Object.assign(new Error('Announcement management is restricted to portal administrators'), { status: 403 });
  if (request.method === 'GET') return { announcement: await env.DB.prepare('SELECT message, starts_at, ends_at, enabled, version, updated_at, updated_by, placement FROM public_announcement WHERE id = 1').first() };
  const body = await readJson(request);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > 500) throw Object.assign(new Error('Enter an announcement of 1 to 500 characters'), { status: 400 });
  const placement = body.placement ?? 'bottom';
  if (!['bottom', 'top', 'floating'].includes(placement)) throw Object.assign(new Error('Choose a valid banner placement'), {status:400});
  let start, end;
  try { start = londonInstant(body.startsLocal); end = londonInstant(body.endsLocal); } catch (error) { throw Object.assign(error, { status: 400 }); }
  if (end <= start) throw Object.assign(new Error('The end must be after the start'), { status: 400 });
  if (typeof body.enabled !== 'boolean' || !Number.isSafeInteger(body.version) || body.version < 0) throw Object.assign(new Error('Invalid announcement version or status'), { status: 400 });
  const existing = await env.DB.prepare('SELECT version FROM public_announcement WHERE id = 1').first();
  if ((existing?.version || 0) !== body.version) throw Object.assign(new Error('The announcement changed. Refresh before saving.'), { status: 409 });
  const now = new Date().toISOString(), version = body.version + 1, enabled = body.enabled ? 1 : 0;
  // The conditional upsert and audit insert are atomic; a stale writer cannot overwrite.
  const result = await env.DB.batch([
    env.DB.prepare(`INSERT INTO public_announcement (id,message,starts_at,ends_at,enabled,version,updated_at,updated_by,placement) VALUES (1,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET message=excluded.message, starts_at=excluded.starts_at, ends_at=excluded.ends_at, enabled=excluded.enabled, version=excluded.version, updated_at=excluded.updated_at, updated_by=excluded.updated_by, placement=excluded.placement WHERE public_announcement.version = ?`).bind(message, start, end, enabled, version, now, identity.upn, placement, body.version),
    env.DB.prepare(`INSERT INTO public_announcement_audit (id,message,starts_at,ends_at,enabled,version,updated_at,actor_oid,actor_upn,placement) SELECT ?,message,starts_at,ends_at,enabled,version,updated_at,?,?,placement FROM public_announcement WHERE id=1 AND changes() = 1`).bind(crypto.randomUUID(), identity.oid, identity.upn)
  ]);
  if (!result[0]?.meta?.changes) throw Object.assign(new Error('The announcement changed. Refresh before saving.'), { status: 409 });
  return { announcement: await env.DB.prepare('SELECT message, starts_at, ends_at, enabled, version, updated_at, updated_by, placement FROM public_announcement WHERE id = 1').first() };
}
