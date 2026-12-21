function fail(status, message) { throw Object.assign(new Error(message), { status }); }
const pending = new Set(['pending approval', 'submitted', 'saved']);
function allowed(identity) { return Boolean(identity?.oid && identity?.upn && (identity.canReviewRequests || identity.isAdmin || identity.isSubmissionAdmin)); }
function clean(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
function object(value) { try { const parsed = JSON.parse(value || '{}'); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; } catch (_) { return {}; } }
async function versionFor(row) {
  const input = JSON.stringify([row.record_id, row.kind, row.action, row.status, row.updated_at, row.owner_oid, row.owner_upn, row.employee_name, row.record_date || '', row.payload_json]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function view(row) {
  const payload = object(row.payload_json);
  return { recordId: row.record_id, kind: row.kind, status: row.status, updatedAt: row.updated_at,
    version: await versionFor(row),
    submittedAt: row.submitted_at, ownerOid: row.owner_oid, ownerUpn: row.owner_upn, employeeName: row.employee_name,
    title: clean(payload.title || payload.eventTitle, 160) || (row.kind === 'calendar' ? 'Calendar request' : 'Task request'),
    date: clean(payload.date || payload.due || row.record_date, 40), type: clean(payload.type, 100),
    notes: clean(payload.notes || payload.description, 2000), assignee: clean(payload.assignee, 240) };
}

export async function requestApprovalsEndpoint(request, env, identity, readJson) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/request-approvals')) return null;
  if (!allowed(identity)) fail(403, 'Request approvals are restricted to Accounts and administrators.');
  const enabled = String(env.REQUEST_APPROVAL_AUTHORITY || '').trim().toLowerCase() === 'portal';
  if (url.pathname === '/api/request-approvals' && request.method === 'GET') {
    const rawOffset = url.searchParams.get('offset') || '0';
    if (!/^\d{1,6}$/.test(rawOffset)) fail(400, 'Invalid request queue offset.');
    const offset = Number(rawOffset);
    const result = await env.DB.prepare(`SELECT record_id,kind,action,status,updated_at,submitted_at,owner_oid,owner_upn,employee_name,record_date,payload_json
      FROM records WHERE kind IN ('calendar','tasks') AND action IN ('create_request','update_request') AND lower(trim(status)) IN ('pending approval','submitted','saved')
      ORDER BY updated_at ASC, record_id ASC LIMIT 51 OFFSET ?`).bind(offset).all();
    const rows = result.results || [];
    return { status: 200, body: { requests: await Promise.all(rows.slice(0, 50).map(view)), nextOffset: rows.length > 50 ? offset + 50 : null,
      decisionsEnabled: enabled, calendarSync: 'not-configured' } };
  }
  const match = url.pathname.match(/^\/api\/request-approvals\/([^/]+)\/decision$/);
  if (!match || request.method !== 'POST') return { status: 405, body: { error: 'Method not allowed.' } };
  if (!enabled) fail(503, 'Portal approval authority has not been configured.');
  let recordId;
  try { recordId = decodeURIComponent(match[1]); } catch (_) { fail(400, 'Invalid request ID.'); }
  if (!recordId || recordId.length > 180) fail(400, 'Invalid request ID.');
  const body = await readJson(request);
  const eventId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
  const decision = typeof body.decision === 'string' ? body.decision.trim() : '';
  const updatedAt = typeof body.updatedAt === 'string' ? body.updatedAt.trim() : '';
  const version = typeof body.version === 'string' ? body.version.trim() : '';
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!/^[A-Za-z0-9_-]{12,120}$/.test(eventId) || !['approve', 'reject'].includes(decision) || !updatedAt || updatedAt.length > 80 || !/^[a-f0-9]{64}$/.test(version) || note.length > 1000 || (decision === 'reject' && !note)) fail(400, 'Enter a valid decision and a reason when rejecting.');
  const previous = await env.DB.prepare('SELECT * FROM request_decision_audit WHERE event_id = ?').bind(eventId).first();
  function sameEvent(event) { return event && event.record_id === recordId && event.actor_oid === identity.oid && event.actor_upn === identity.upn && event.decision === decision && event.expected_updated_at === updatedAt && event.expected_version === version && event.note === note; }
  if (previous) {
    if (!sameEvent(previous)) fail(409, 'This decision request ID was already used for different details.');
    return { status: 200, body: { ok: true, idempotent: true, status: previous.resulting_status, calendarSync: 'not-configured' } };
  }
  const row = await env.DB.prepare('SELECT * FROM records WHERE record_id = ?').bind(recordId).first();
  if (!row || !['calendar', 'tasks'].includes(row.kind) || !['create_request', 'update_request'].includes(row.action)) fail(404, 'Request not found.');
  if (row.owner_oid === identity.oid || String(row.owner_upn || '').toLowerCase() === identity.upn.toLowerCase()) fail(403, 'You cannot approve or reject your own request.');
  if (!pending.has(String(row.status || '').trim().toLowerCase()) || row.updated_at !== updatedAt || await versionFor(row) !== version) fail(409, 'The request changed. Refresh the queue before deciding.');
  const next = decision === 'reject' ? 'Rejected' : (row.kind === 'tasks' ? 'To-Do' : 'Approved');
  const now = new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1 || 0)).toISOString();
  const update = env.DB.prepare(`UPDATE records SET status = ?, updated_at = ? WHERE record_id = ? AND status = ? AND updated_at = ?
    AND kind = ? AND action = ? AND owner_oid = ? AND owner_upn = ? AND employee_name = ? AND COALESCE(record_date, '') = ? AND payload_json = ?`)
    .bind(next, now, recordId, row.status, updatedAt, row.kind, row.action, row.owner_oid, row.owner_upn, row.employee_name, row.record_date || '', row.payload_json);
  const audit = env.DB.prepare(`INSERT INTO request_decision_audit (event_id,record_id,actor_oid,actor_upn,decision,previous_status,resulting_status,expected_updated_at,expected_version,note,snapshot_json,occurred_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE changes() = 1`)
    .bind(eventId, recordId, identity.oid, identity.upn, decision, row.status, next, updatedAt, version, note, JSON.stringify(await view(row)), now);
  try {
    const results = await env.DB.batch([update, audit]);
    if (Number(results?.[0]?.meta?.changes) !== 1) {
      const raced = await env.DB.prepare('SELECT * FROM request_decision_audit WHERE event_id = ?').bind(eventId).first();
      if (sameEvent(raced)) return { status: 200, body: { ok: true, idempotent: true, status: raced.resulting_status, calendarSync: 'not-configured' } };
      fail(409, 'The request changed. Refresh the queue before deciding.');
    }
  } catch (error) {
    if (error.status) throw error;
    const raced = await env.DB.prepare('SELECT * FROM request_decision_audit WHERE event_id = ?').bind(eventId).first();
    if (sameEvent(raced)) return { status: 200, body: { ok: true, idempotent: true, status: raced.resulting_status, calendarSync: 'not-configured' } };
    if (raced) fail(409, 'This decision request ID was already used for different details.');
    throw error;
  }
  return { status: 200, body: { ok: true, status: next, calendarSync: 'not-configured' } };
}
