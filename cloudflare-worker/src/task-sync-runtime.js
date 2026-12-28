import { MAX_TASK_BODY_CHARS } from './task-body-limits.js';
import { createGraphTaskProvider } from './task-sync-graph.js';
import { dispatchNextTaskSync, reconcileTaskSync } from './task-sync-engine.js';

// Fail closed until the named list schema and the application's effective
// access have been independently checked in the target environment.
export function taskSyncProvider(env, getToken, fetcher) {
  if (env?.TASK_SYNC_ENABLED !== 'true' || env.TASK_SYNC_SCHEMA_VERIFIED !== 'true' || env.TASK_SYNC_ACCESS_VERIFIED !== 'true' || !env.ENTRA_TENANT_ID || !env.SHAREPOINT_GRAPH_CLIENT_ID || !env.SHAREPOINT_GRAPH_CLIENT_SECRET || !env.SHAREPOINT_SITE_ID || !env.SHAREPOINT_DRIVE_ID) return null;
  let fieldMap;
  try { fieldMap = JSON.parse(env.TASK_SYNC_FIELD_MAP_JSON || ''); } catch (_) { return null; }
  if (!fieldMap || typeof fieldMap !== 'object' || Array.isArray(fieldMap)) return null;
  const maxBodyChars = Number(env.TASK_SYNC_MAX_BODY_CHARS);
  const guid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  if (!new RegExp(`^[a-z0-9.-]+\\.sharepoint\\.com,${guid},${guid}$`, 'i').test(env.TASK_SYNC_SITE_ID || '') ||
      !new RegExp(`^${guid}$`, 'i').test(env.TASK_SYNC_LIST_ID || '') || !Number.isSafeInteger(maxBodyChars) || maxBodyChars < 1 || typeof getToken !== 'function') return null;
  const required = ['taskId','actionId','title','body','visibility','creatorOid','creatorUpn','assigneeUpn','jobReference','dueDate','priority','progress'];
  const optional = ['body2','body3','body4'].filter(key => fieldMap[key] !== undefined);
  if (optional.some((key,index) => ['body2','body3','body4'][index] !== key)) return null;
  // Allow for a surrogate pair at each boundary and cover every body the
  // portal accepts without truncation or provider-side failure.
  if (maxBodyChars > 60000 || maxBodyChars * (optional.length + 1) - optional.length < MAX_TASK_BODY_CHARS) return null;
  const names = [...required,...optional,...(fieldMap.displayTitle === undefined ? [] : ['displayTitle']),...(fieldMap.group === undefined ? [] : ['group'])].map(key => fieldMap[key]);
  if (names.some(name => typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(name)) || new Set(names).size !== names.length) return null;
  return createGraphTaskProvider({
    siteId: env.TASK_SYNC_SITE_ID,
    listId: env.TASK_SYNC_LIST_ID,
    fieldMap,
    maxBodyChars,
    schemaVerified: true,
    accessVerified: true,
    getToken,
    ...(fetcher ? {fetcher} : {})
  });
}

export async function drainTaskSync(db, provider, limit = 10) {
  if (!db || !provider) return {configured:false, processed:0};
  // Check the live schema before claiming a queued operation. An outage or
  // incompatible schema must not convert a pending operation into a failure.
  if (typeof provider.preflight === 'function') await provider.preflight();
  const bound = Math.min(25, Math.max(1, Number.isSafeInteger(limit) ? limit : 10));
  const outcomes = [];
  for (let i=0; i<bound; i++) {
    const result = await dispatchNextTaskSync(db, provider);
    if (result.state === 'idle') break;
    outcomes.push(result);
  }
  return {configured:true, processed:outcomes.length, outcomes};
}

export async function taskSyncSummary(db) {
  const totals = await db.prepare('SELECT state, COUNT(*) AS count FROM task_sync_outbox GROUP BY state').all();
  const counts = {pending:0,dispatching:0,unknown:0,failed:0,confirmed:0};
  for (const item of totals.results || []) if (Object.hasOwn(counts,item.state)) counts[item.state] = Number(item.count || 0);
  return counts;
}

export async function reconcileTaskSyncOperation(db, provider, id) {
  if (!provider) throw Object.assign(new Error('Task synchronization is not configured'), {status:503});
  if (!Number.isSafeInteger(id) || id < 1) throw Object.assign(new Error('A valid task operation is required'), {status:400});
  if (typeof provider.preflight === 'function') await provider.preflight();
  return reconcileTaskSync(db, provider, id);
}

export async function retryFailedTaskSync(db, id) {
  if (!Number.isSafeInteger(id) || id < 1) throw Object.assign(new Error('A valid task operation is required'), {status:400});
  // Only operations proven not to have reached Microsoft 365 are failed.
  // Unknown and interrupted operations must be reconciled, never replayed.
  const result = await db.prepare("UPDATE task_sync_outbox SET state='pending',last_error='',updated_at=? WHERE id=? AND state='failed'").bind(new Date().toISOString(),id).run();
  return {id,requeued:Number(result?.meta?.changes || 0) === 1};
}
