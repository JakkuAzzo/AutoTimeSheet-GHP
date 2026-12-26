// Directory membership comes from Microsoft Graph, never from client-supplied
// names or addresses. Cache briefly; an incomplete page is never accepted.
const directoryCache = new Map();
function taskRoster(env) {
  const roster = new Set();
  for (const raw of [env.STAFF_DIRECTORY_JSON, env.TASK_STAFF_DIRECTORY_EXTRA_JSON]) {
    if (!raw) continue;
    let entries;
    try { entries = JSON.parse(raw); } catch (_) { throw new Error('Task roster is unavailable'); }
    if (!Array.isArray(entries)) throw new Error('Task roster is unavailable');
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const upn = String(entry.upn || entry.email || entry.employee_upn || '').trim().toLowerCase();
      if (upn && upn.length <= 320) roster.add(upn);
    }
  }
  if (!roster.size) throw new Error('Task roster is unavailable');
  return roster;
}
export async function loadTaskDirectory(env, getToken, fetcher = fetch) {
  const key = `${String(env.ENTRA_TENANT_ID || '').toLowerCase()}:${String(env.SHAREPOINT_GRAPH_CLIENT_ID || '').toLowerCase()}`;
  if (!env.ENTRA_TENANT_ID || !env.SHAREPOINT_GRAPH_CLIENT_ID || typeof getToken !== 'function') throw new Error('Task directory is unavailable');
  const roster = taskRoster(env);
  const eligible = users => users.filter(user => roster.has(user.upn));
  const cached = directoryCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return eligible(cached.users);
  const token = await getToken();
  let next = 'https://graph.microsoft.com/v1.0/users?$select=id,displayName,userPrincipalName,accountEnabled&$top=999';
  const users = [], ids = new Set(), upns = new Set();
  for (let page=0; next && page<20; page++) {
    const parsed = new URL(next);
    if (parsed.origin !== 'https://graph.microsoft.com' || parsed.pathname !== '/v1.0/users') throw new Error('Task directory pagination is invalid');
    const response = await fetcher(parsed.toString(), {headers:{authorization:`Bearer ${token}`,accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error('Task directory is unavailable');
    const body = await response.json();
    if (!Array.isArray(body?.value)) throw new Error('Task directory response is invalid');
    for (const entry of body.value) {
      if (entry?.accountEnabled !== true) continue;
      const oid = typeof entry.id === 'string' ? entry.id.trim().toLowerCase() : '';
      const upn = typeof entry.userPrincipalName === 'string' ? entry.userPrincipalName.trim().toLowerCase() : '';
      const name = typeof entry.displayName === 'string' ? entry.displayName.trim().slice(0,240) : '';
      if (!oid || !upn || upn.length > 320 || ids.has(oid) || upns.has(upn) || users.length >= 10000) throw new Error('Task directory contains invalid identities');
      ids.add(oid); upns.add(upn); users.push({oid,upn,name:name || upn});
    }
    next = body['@odata.nextLink'] || '';
    if (typeof next !== 'string') throw new Error('Task directory pagination is invalid');
  }
  if (next) throw new Error('Task directory is incomplete');
  directoryCache.set(key,{users,expiresAt:Date.now()+60000});
  return eligible(users);
}

export function applyTaskDirectory(identity, users) {
  const user = users.find(entry => entry.oid === String(identity?.oid || '').toLowerCase());
  identity.taskDirectoryVerified = Boolean(user);
  identity.taskUpn = user?.upn || '';
  identity.taskDirectory = users;
  identity.taskStaffUpns = users.map(entry => entry.upn);
  return identity;
}
