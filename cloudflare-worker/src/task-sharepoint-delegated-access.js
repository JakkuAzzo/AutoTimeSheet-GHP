// Microsoft Graph validates the delegated token; the returned /me ID must
// match the signed-in portal user before checking any SharePoint item.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM = /^[1-9]\d{0,19}$/;
function unavailable() { throw Object.assign(new Error('SharePoint item access could not be verified'), { status: 503 }); }
function denied() { throw Object.assign(new Error('SharePoint item is unavailable to this account'), { status: 403 }); }

export async function createDelegatedSharePointVerifier({ token, viewerOid, siteId, listId, fetchGraph = fetch }) {
  if (typeof token !== 'string' || !token || token.length > 16384 || /[\r\n]/.test(token)) unavailable();
  if (!UUID.test(String(viewerOid || '')) || !UUID.test(String(listId || ''))) unavailable();
  // Graph site IDs may be hostname,site-collection-guid,web-guid. Restrict
  // their shape so input can never alter the fixed Graph origin or path.
  const site = String(siteId || '');
  if (!/^[a-z0-9.-]+,[0-9a-f-]{36},[0-9a-f-]{36}$/i.test(site)) unavailable();
  const parts = site.split(',');
  if (!UUID.test(parts[1]) || !UUID.test(parts[2])) unavailable();
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  let me;
  try { me = await fetchGraph('https://graph.microsoft.com/v1.0/me?$select=id', { headers, redirect: 'manual' }); } catch (_) { unavailable(); }
  if (me.status === 401 || me.status === 403) denied();
  if (!me.ok) unavailable();
  let user;
  try { user = await me.json(); } catch (_) { unavailable(); }
  if (!UUID.test(String(user?.id || '')) || String(user.id).toLowerCase() !== String(viewerOid).toLowerCase()) denied();
  return async itemId => {
    if (!ITEM.test(String(itemId || ''))) unavailable();
    const url = `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(site)}/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}?$select=id`;
    let item;
    try { item = await fetchGraph(url, { headers, redirect: 'manual' }); } catch (_) { unavailable(); }
    if ([401, 403, 404].includes(item.status)) denied();
    if (!item.ok) unavailable();
    let data;
    try { data = await item.json(); } catch (_) { unavailable(); }
    if (String(data?.id || '') !== String(itemId)) unavailable();
    return true;
  };
}

export async function verifyDelegatedSharePointItem({ itemId, ...config }) {
  if (!ITEM.test(String(itemId || ''))) unavailable();
  const verify = await createDelegatedSharePointVerifier(config);
  return verify(itemId);
}
