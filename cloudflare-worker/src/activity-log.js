// This is an operational activity feed, not a tamper-proof audit trail.
const allowed = new Set(['login', 'timesheet_submitted', 'timesheet_updated', 'receivables_entry_added', 'xero_snapshot_refreshed', 'xero_invoice_changed']);
export async function recordActivity(db, identity, type, { key, target = '' } = {}) {
  if (!allowed.has(type) || !key || !identity?.oid || !identity?.upn) throw new Error('Invalid activity event');
  await db.prepare(`INSERT INTO portal_activity
    (event_key, event_type, actor_oid, actor_upn, actor_name, target_reference, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(event_key) DO NOTHING`)
    .bind(String(key).slice(0, 300), type, identity.oid, identity.upn,
      String(identity.name || identity.upn).slice(0, 240), String(target || '').slice(0, 160), new Date().toISOString()).run();
}
export async function listActivity(db, identity, before = '') {
  if (!identity?.isAdmin) throw Object.assign(new Error('Activity is restricted to portal administrators'), { status: 403 });
  if (before && !/^[1-9]\d{0,15}$/.test(before)) throw Object.assign(new Error('Invalid activity cursor'), { status: 400 });
  const result = await db.prepare(`SELECT id, event_type, actor_name, actor_upn, target_reference, occurred_at
    FROM portal_activity WHERE (? = '' OR id < ?) ORDER BY id DESC LIMIT 101`).bind(before, before).all();
  const rows = result.results || [];
  const more = rows.length > 100;
  const entries = rows.slice(0, 100);
  return { entries, next: more ? String(entries[entries.length - 1].id) : null };
}
export async function tryRecordActivity(db, identity, type, options) {
  try { await recordActivity(db, identity, type, options); }
  catch (error) { console.error('Portal activity could not be recorded', type, error?.message || 'storage error'); }
}
