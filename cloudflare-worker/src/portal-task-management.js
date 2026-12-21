const progressValues = new Set(['to_do', 'in_progress', 'completed']);
const normalized = value => String(value || '').trim().toLowerCase();
const error = (message, status) => Object.assign(new Error(message), { status });

function manager(identity, row) {
  return Boolean(identity?.oid && (identity.isAdmin || identity.isSubmissionAdmin || identity.oid === row.owner_oid ||
    (row.assignee_upn && normalized(identity.upn) === normalized(row.assignee_upn))));
}

async function recordVersion(row) {
  const bytes = new TextEncoder().encode(JSON.stringify([row.record_id, row.owner_oid, row.status, row.updated_at, row.record_date, row.payload_json]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function project(row, identity) {
  let payload = {};
  try { const parsed = JSON.parse(row.payload_json || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed; } catch (_) {}
  return {
    kind: 'tasks', source_record_id: row.record_id, task_title: String(payload.title || 'Untitled task').slice(0, 500),
    job_reference: String(payload.jobReference || '').slice(0, 180), assignee: String(row.assignee_upn ? (row.assignee_name || row.assignee_upn) : (payload.assignee || '')).slice(0, 240),
    assignee_upn: row.assignee_upn, due_date: String(payload.due || row.record_date || '').slice(0, 80),
    priority: String(payload.priority || 'Normal').slice(0, 40), status: row.status, employee_name: row.employee_name,
    submitted_at: row.submitted_at, updated_at: row.task_updated_at || row.updated_at,
    task_progress: row.progress, task_version: row.task_version, task_record_version: await recordVersion(row),
    assigned_to_me: Boolean(row.assignee_upn && normalized(row.assignee_upn) === normalized(identity.upn)),
    can_manage_task: manager(identity, row)
  };
}

export async function portalTaskManagementEndpoint(request, env, identity, readJson, directory) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/portal-tasks')) return null;
  directory = directory.slice();
  if (identity?.upn && !directory.some(person => normalized(person.upn) === normalized(identity.upn))) {
    directory.push({ name: identity.name || identity.upn, upn: normalized(identity.upn) });
  }
  if (url.pathname === '/api/portal-tasks/staff' && request.method === 'GET') {
    const staff = directory.filter(person => person.upn).map(person => ({ name: person.name || person.upn, upn: normalized(person.upn) }));
    if (!staff.length) throw error('The task staff directory is unavailable', 503);
    return { status: 200, body: { staff } };
  }
  const base = `SELECT r.*, m.assignee_upn, m.progress, m.version AS task_version, m.updated_at AS task_updated_at
    FROM records r JOIN portal_task_management m ON m.record_id = r.record_id`;
  if (url.pathname === '/api/portal-tasks' && request.method === 'GET') {
    const after = url.searchParams.get('after') || '';
    if (after.length > 250 || (after && !/^[A-Za-z0-9][A-Za-z0-9._|:/-]*$/.test(after))) throw error('Invalid task cursor', 400);
    const privileged = identity.isAdmin || identity.isSubmissionAdmin || identity.isOperationsAdmin;
    const result = await env.DB.prepare(`${base} WHERE r.kind = 'tasks' AND r.status <> 'Deleted' AND r.record_id > ? AND
      CASE WHEN json_valid(r.payload_json) THEN json_type(r.payload_json, '$.taskVisibility') IS NULL ELSE 1 END AND
      (? = 1 OR r.owner_oid = ? OR (m.assignee_upn <> '' AND lower(m.assignee_upn) = ?))
      ORDER BY r.record_id ASC LIMIT 101`).bind(after, privileged ? 1 : 0, identity.oid, normalized(identity.upn)).all();
    const rows = result.results || [], page = rows.slice(0, 100);
    const names = new Map(directory.map(person => [normalized(person.upn), person.name]));
    const tasks = await Promise.all(page.map(row => project({ ...row, assignee_name: names.get(normalized(row.assignee_upn)) || '' }, identity)));
    return { status: 200, body: { tasks, nextCursor: rows.length > 100 ? page.at(-1).record_id : null } };
  }
  const match = url.pathname.match(/^\/api\/portal-tasks\/([^/]+)\/(progress|assignment|details|delete)$/);
  if (!match || request.method !== 'POST') return { status: 404, body: { error: 'Task route not found' } };
  const recordId = decodeURIComponent(match[1]);
  if (!/^[A-Za-z0-9][A-Za-z0-9._|:/-]{0,249}$/.test(recordId)) throw error('Invalid task ID', 400);
  const row = await env.DB.prepare(`${base} WHERE r.record_id = ? AND r.kind = 'tasks' AND r.status <> 'Deleted'`).bind(recordId).first();
  if (!row || !manager(identity, row)) throw error('Task not found', 404);
  try {
    const payload = JSON.parse(row.payload_json || '{}');
    if (payload && typeof payload === 'object' && Object.hasOwn(payload, 'taskVisibility')) {
      throw error('Refresh Tasks to manage this task', 409);
    }
  } catch (cause) {
    if (cause?.status === 409) throw cause;
    throw error('Task details are unavailable', 409);
  }
  const input = await readJson(request);
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Number.isSafeInteger(input.version) || input.version < 1) throw error('A current task version is required', 400);
  if (match[2] === 'details' || match[2] === 'delete') {
    if (typeof input.recordVersion !== 'string' || input.recordVersion !== await recordVersion(row)) throw error('This task changed. Refresh and try again.', 409);
    let payload;
    try { payload = JSON.parse(row.payload_json); } catch (_) { throw error('Task details are unavailable', 409); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw error('Task details are unavailable', 409);
    if (match[2] === 'details') {
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      const job = typeof input.jobReference === 'string' ? input.jobReference.trim() : '';
      const due = typeof input.due === 'string' ? input.due.trim() : '';
      const priority = String(input.priority || '');
      if (!title || title.length > 500 || job.length > 180 || !['Low','Normal','High','Urgent'].includes(priority) ||
          (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due + 'T00:00:00Z')) || new Date(due + 'T00:00:00Z').toISOString().slice(0,10) !== due))) throw error('Check the task details and due date', 400);
      Object.assign(payload, { title, jobReference: job, due, priority });
    }
    const changedAt = new Date().toISOString();
    const snapshot = JSON.stringify({ employee_name:row.employee_name, kind:row.kind, action:row.action, status:row.status,
      start_date:row.start_date, end_date:row.end_date, record_date:row.record_date, submitted_at:row.submitted_at,
      updated_at:row.updated_at, issue:row.issue, payload:JSON.parse(row.payload_json), payload_json:row.payload_json });
    const update = env.DB.prepare(`UPDATE records SET status = ?, payload_json = ?, record_date = ?, updated_at = ?
      WHERE record_id = ? AND kind = 'tasks' AND status = ? AND payload_json IS ? AND updated_at IS ?
      AND EXISTS (SELECT 1 FROM portal_task_management m WHERE m.record_id = records.record_id AND m.version = ?)`)
      .bind(match[2] === 'delete' ? 'Deleted' : row.status, match[2] === 'delete' ? row.payload_json : JSON.stringify(payload),
        match[2] === 'delete' ? row.record_date : payload.due, changedAt, recordId, row.status, row.payload_json, row.updated_at, input.version);
    const audit = env.DB.prepare(`INSERT INTO record_versions (record_id, owner_oid, payload_json, changed_at, changed_by_oid)
      SELECT ?, ?, ?, ?, ? WHERE changes() = 1`).bind(recordId, row.owner_oid, snapshot, changedAt, identity.oid);
    const version = env.DB.prepare(`UPDATE portal_task_management SET version = version + 1, updated_at = ?, updated_by_oid = ?, updated_by_upn = ?
      WHERE record_id = ? AND version = ? AND changes() = 1`).bind(changedAt, identity.oid, normalized(identity.upn), recordId, input.version);
    const result = await env.DB.batch([update, audit, version]);
    if (result.some(item => Number(item?.meta?.changes || 0) < 1)) throw error('This task changed. Refresh and try again.', 409);
    return { status: 200, body: { ok: true } };
  }
  if (match[2] === 'progress') {
    const progress = String(input.progress || '');
    if (!progressValues.has(progress)) throw error('Choose a valid task progress', 400);
    const changedAt = new Date().toISOString();
    const status = progress === 'completed' ? 'Completed' : progress === 'in_progress' ? 'In progress' : 'Active';
    const snapshot = JSON.stringify({ employee_name:row.employee_name, kind:row.kind, action:row.action, status:row.status,
      start_date:row.start_date, end_date:row.end_date, record_date:row.record_date, submitted_at:row.submitted_at,
      updated_at:row.updated_at, issue:row.issue, payload_json:row.payload_json, payload:(() => { try { return JSON.parse(row.payload_json); } catch (_) { return {}; } })() });
    const update = env.DB.prepare(`UPDATE records SET status = ?, updated_at = ? WHERE record_id = ? AND kind = 'tasks'
      AND status = ? AND payload_json IS ? AND updated_at IS ? AND EXISTS
      (SELECT 1 FROM portal_task_management m WHERE m.record_id = records.record_id AND m.version = ?)`)
      .bind(status, changedAt, recordId, row.status, row.payload_json, row.updated_at, input.version);
    const audit = env.DB.prepare(`INSERT INTO record_versions (record_id, owner_oid, payload_json, changed_at, changed_by_oid)
      SELECT ?, ?, ?, ?, ? WHERE changes() = 1`).bind(recordId, row.owner_oid, snapshot, changedAt, identity.oid);
    const version = env.DB.prepare(`UPDATE portal_task_management SET progress = ?, version = version + 1, updated_at = ?, updated_by_oid = ?, updated_by_upn = ?
      WHERE record_id = ? AND version = ? AND changes() = 1`).bind(progress, changedAt, identity.oid, normalized(identity.upn), recordId, input.version);
    const result = await env.DB.batch([update, audit, version]);
    if (result.some(item => Number(item?.meta?.changes || 0) < 1)) throw error('This task changed. Refresh and try again.', 409);
    return { status: 200, body: { ok: true, version: input.version + 1, progress } };
  }
  let assignee = row.assignee_upn, progress = row.progress;
  assignee = normalized(input.assigneeUpn);
  if (!assignee || !directory.some(person => normalized(person.upn) === assignee)) throw error('Choose an assignee from the staff directory', 400);
  const changedAt = new Date().toISOString();
  const result = await env.DB.prepare(`UPDATE portal_task_management SET assignee_upn = ?, progress = ?, version = version + 1,
    updated_at = ?, updated_by_oid = ?, updated_by_upn = ? WHERE record_id = ? AND version = ?
    AND EXISTS (SELECT 1 FROM records r WHERE r.record_id = portal_task_management.record_id AND r.kind = 'tasks' AND r.status <> 'Deleted'
      AND CASE WHEN json_valid(r.payload_json) THEN json_type(r.payload_json, '$.taskVisibility') IS NULL ELSE 0 END)`)
    .bind(assignee, progress, changedAt, identity.oid, normalized(identity.upn), recordId, input.version).run();
  if (Number(result?.meta?.changes || 0) < 1) throw error('This task changed. Refresh and try again.', 409);
  return { status: 200, body: { ok: true, version: input.version + 1, progress, assigneeUpn: assignee } };
}
