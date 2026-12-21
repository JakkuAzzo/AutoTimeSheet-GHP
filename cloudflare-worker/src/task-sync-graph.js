// Microsoft Lists adapter for the task outbox. It is not wired into the
// production Worker. A deployment must independently verify the list schema,
// permissions, and provider readback before supplying these settings.
const REQUIRED_FIELDS = ['taskId','actionId','title','body','visibility','creatorOid','creatorUpn','assigneeUpn','jobReference','dueDate','priority','progress'];
const OPTIONAL_BODY_FIELDS = ['body2','body3','body4'];
const notSent = message => Object.assign(new Error(message), { notSent: true });
const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SITE_ID = new RegExp(`^[a-z0-9.-]+\\.sharepoint\\.com,${GUID},${GUID}$`, 'i');
const LIST_ID = new RegExp(`^${GUID}$`, 'i');

export function createGraphTaskProvider({ siteId, listId, fieldMap, maxBodyChars, schemaVerified, accessVerified, getToken, fetcher = fetch } = {}) {
  const validateConfig = () => {
    if (schemaVerified !== true || accessVerified !== true || !SITE_ID.test(siteId || '') || !LIST_ID.test(listId || '') || typeof getToken !== 'function' || !Number.isSafeInteger(maxBodyChars) || maxBodyChars < 1) throw notSent('Task provider prerequisites are not verified');
    const configuredParts = OPTIONAL_BODY_FIELDS.filter(key => fieldMap?.[key] !== undefined);
    if (configuredParts.some((key,index) => OPTIONAL_BODY_FIELDS[index] !== key)) throw notSent('Task body schema is incomplete');
    const optionalDisplay = fieldMap?.displayTitle === undefined ? [] : ['displayTitle'];
    const optionalGroup = fieldMap?.group === undefined ? [] : ['group'];
    const names = [...REQUIRED_FIELDS, ...configuredParts, ...optionalDisplay, ...optionalGroup].map(key => fieldMap?.[key]);
    if (names.some(name => typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(name)) || new Set(names).size !== names.length) throw notSent('Task provider schema is incomplete');
  };
  const endpoint = () => `https://graph.microsoft.com/v1.0/sites/${encodeURIComponent(siteId)}/lists/${encodeURIComponent(listId)}/items`;
  let schemaCheckedUntil = 0;
  async function verifySchema() {
    validateConfig();
    if (schemaCheckedUntil > Date.now()) return true;
    const token = await credentials();
    const columnUrl = new URL(endpoint().replace(/\/items$/, '/columns'));
    columnUrl.searchParams.set('$select', 'name,required,indexed,enforceUniqueValues,text,readOnly');
    columnUrl.searchParams.set('$top', '999');
    let next = columnUrl.toString(), pages = 0;
    const columns = new Map();
    while (next) {
      if (++pages > 20) throw new Error('Task provider schema is incomplete');
      const url = new URL(next);
      if (url.origin !== 'https://graph.microsoft.com' || url.pathname !== columnUrl.pathname) throw new Error('Task provider schema pagination is invalid');
      const response = await request(url.toString(), token);
      if (!response.ok) throw new Error('Task provider schema is unavailable');
      const body = await response.json();
      if (!Array.isArray(body?.value)) throw new Error('Task provider schema is invalid');
      for (const column of body.value) {
        if (!column || typeof column.name !== 'string' || columns.has(column.name)) throw new Error('Task provider schema is ambiguous');
        columns.set(column.name,column);
      }
      next = body['@odata.nextLink'] || '';
      if (typeof next !== 'string') throw new Error('Task provider schema pagination is invalid');
    }
    const bodyKeys = ['body',...OPTIONAL_BODY_FIELDS.filter(key => fieldMap[key] !== undefined)];
    const keys = [...REQUIRED_FIELDS,...bodyKeys.slice(1),...(fieldMap.displayTitle === undefined ? [] : ['displayTitle']),...(fieldMap.group === undefined ? [] : ['group'])];
    for (const key of keys) {
      const column = columns.get(fieldMap[key]);
      if (!column?.text || column.readOnly === true) throw new Error('Task provider schema is missing a writable text field');
      if (['title','body','body2','body3','body4','creatorUpn','assigneeUpn'].includes(key) && column.text.allowMultipleLines !== true) throw new Error('Task provider text field cannot hold task data');
      if (bodyKeys.includes(key) && Number.isFinite(Number(column.text.maxLength)) && Number(column.text.maxLength) > 0 && Number(column.text.maxLength) < maxBodyChars) throw new Error('Task provider body field is too small');
    }
    const taskId = columns.get(fieldMap.taskId);
    if (taskId.indexed !== true || taskId.enforceUniqueValues !== true) throw new Error('Task provider identity is not uniquely indexed');
    const builtInTitle = columns.get('Title');
    if (builtInTitle?.required === true && fieldMap.displayTitle !== 'Title') throw new Error('Task provider required title is not mapped');
    schemaCheckedUntil = Date.now()+300000;
    return true;
  }
  async function request(url, token, options = {}) {
    const response = await fetcher(url, { ...options, redirect:'manual', signal:AbortSignal.timeout(15000), headers:{ accept:'application/json', authorization:`Bearer ${token}`, ...(options.headers || {}) } });
    return response;
  }
  async function find(operation, token) {
    const url = new URL(endpoint());
    const quoted = operation.recordId.replaceAll("'", "''");
    url.searchParams.set('$filter', `fields/${fieldMap.taskId} eq '${quoted}'`);
    url.searchParams.set('$expand', 'fields');
    const response = await request(url.toString(), token);
    if (!response.ok) throw new Error('Task provider lookup failed');
    const result = await response.json();
    if (!Array.isArray(result?.value) || result['@odata.nextLink'] || result.value.length > 1) throw new Error('Task provider lookup is incomplete or ambiguous');
    const item = result.value[0] || null;
    if (item && (typeof item.id !== 'string' || !/^[1-9][0-9]*$/.test(item.id) || !item.fields || item.fields[fieldMap.taskId] !== operation.recordId)) throw new Error('Task provider returned an invalid item');
    return item;
  }
  async function providerItemStillExists(itemId, token) {
    if (!/^[1-9][0-9]*$/.test(itemId || '')) throw new Error('Invalid provider task identity');
    const response = await request(endpoint() + '/' + encodeURIComponent(itemId),token);
    if (response.status === 404) return false;
    if (!response.ok) throw new Error('Task provider identity lookup failed');
    return true;
  }
  function expectedFields(operation) {
    const snapshot = operation?.snapshot; const p = snapshot?.payload;
    if (!snapshot || snapshot.recordId !== operation.recordId || !p || typeof p !== 'object' || Array.isArray(p)
      || typeof p.title !== 'string' || !p.title.trim() || typeof p.taskBody !== 'string' && p.taskBody !== undefined
      || !['private','all_staff'].includes(p.taskVisibility)
      || !snapshot.ownerOid || !snapshot.ownerUpn) throw notSent('Task cannot be represented safely in Microsoft 365');
    const bodyKeys = ['body', ...OPTIONAL_BODY_FIELDS.filter(key => fieldMap[key] !== undefined)];
    let remaining = p.taskBody || '';
    const bodyValues = {};
    for (const key of bodyKeys) {
      let end = Math.min(maxBodyChars, remaining.length);
      // Do not split a Unicode surrogate pair between list columns.
      if (end < remaining.length && end > 0 && /[\uD800-\uDBFF]/.test(remaining[end-1]) && /[\uDC00-\uDFFF]/.test(remaining[end])) end--;
      bodyValues[key] = remaining.slice(0,end);
      remaining = remaining.slice(end);
    }
    if (remaining) throw notSent('Task body cannot be represented safely in Microsoft 365');
    let shortTitle = p.title.slice(0,240);
    if (shortTitle.length < p.title.length && /[\uD800-\uDBFF]/.test(shortTitle.at(-1)) && /[\uDC00-\uDFFF]/.test(p.title[shortTitle.length])) shortTitle=shortTitle.slice(0,-1);
    const values = { taskId:operation.recordId, actionId:operation.actionId, title:p.title, ...(fieldMap.displayTitle === undefined ? {} : {displayTitle:shortTitle}), ...bodyValues, visibility:'all_staff',
      creatorOid:snapshot.ownerOid, creatorUpn:snapshot.ownerUpn, assigneeUpn:p.assigneeUpn || '', jobReference:p.jobReference || '',
      dueDate:p.due || snapshot.recordDate || '', priority:p.priority || 'Normal', progress:p.taskProgress || 'to_do',
      ...(fieldMap.group === undefined ? {} : {group:['general','engineer','admin'].includes(p.taskGroup) ? p.taskGroup : 'general'}) };
    if (Object.values(values).some(value => typeof value !== 'string')) throw notSent('Task fields cannot be represented safely');
    return Object.fromEntries([...REQUIRED_FIELDS, ...bodyKeys.slice(1), ...(fieldMap.displayTitle === undefined ? [] : ['displayTitle']), ...(fieldMap.group === undefined ? [] : ['group'])].map(key => [fieldMap[key], values[key]]));
  }
  function fieldsMatch(actualFields, expected) {
    return Object.entries(expected).every(([name,value]) => {
      const actual = actualFields[name];
      if (name === fieldMap.dueDate && value && typeof actual === 'string' && actual.slice(0,10) === value) return true;
      return String(actual ?? '') === String(value ?? '');
    });
  }
  async function credentials() {
    validateConfig();
    const token = await getToken();
    if (typeof token !== 'string' || !token) throw notSent('Task provider sign-in is unavailable');
    return token;
  }
  return {
    preflight: verifySchema,
    async dispatch(operation) {
      let writeStarted = false;
      try {
        const token = await credentials();
        if (!operation || typeof operation.recordId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._|:/-]{0,499}$/.test(operation.recordId) || !/^task-sync-[1-9][0-9]*$/.test(operation.actionId || '') || !['upsert','delete'].includes(operation.operation)) throw notSent('Invalid task operation');
        const fields = operation.operation === 'upsert' ? expectedFields(operation) : null;
        const item = await find(operation, token);
        if (operation.operation === 'delete' && (!operation.providerItemId || !item || item.id !== operation.providerItemId)) throw notSent('Provider task needs reconciliation before deletion');
        if (operation.operation === 'upsert' && ((operation.providerItemId && (!item || item.id !== operation.providerItemId)) || (!operation.providerItemId && item))) throw notSent('Provider task identity needs reconciliation');
        if (item && operation.providerItemId && (!operation.baseline || !fieldsMatch(item.fields, expectedFields(operation.baseline)))) throw notSent('Provider task was changed independently and needs reconciliation');
        let url = endpoint(); let init;
        if (item) {
          const etag = item.eTag || item['@odata.etag'];
          if (typeof etag !== 'string' || !etag) throw notSent('Provider task revision is unavailable');
          url += '/' + encodeURIComponent(item.id) + (operation.operation === 'upsert' ? '/fields' : '');
          init = { method:operation.operation === 'upsert' ? 'PATCH' : 'DELETE', headers:{'if-match':etag} };
          if (fields) { init.headers['content-type']='application/json'; init.body=JSON.stringify(fields); }
        } else {
          init = { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({fields}) };
        }
        writeStarted = true;
        const response = await request(url,token,init);
        if (!response.ok) throw new Error('Task provider write was not confirmed');
      } catch (error) {
        if (!writeStarted && error?.notSent !== true) throw notSent('Task provider could not be reached before writing');
        if (writeStarted) throw new Error('Task provider write outcome requires reconciliation');
        throw error;
      }
    },
    async verify(operation) {
      const token = await credentials();
      const item = await find(operation,token);
      if (operation.operation === 'delete') {
        if (item || !operation.providerItemId || await providerItemStillExists(operation.providerItemId,token)) return null;
        return {confirmed:true,readbackVerified:true,actionId:operation.actionId,recordId:operation.recordId,operation:'delete',providerItemId:operation.providerItemId};
      }
      if (!item) return null;
      const expected = expectedFields(operation);
      if (!fieldsMatch(item.fields,expected)) return null;
      if (operation.providerItemId && item.id !== operation.providerItemId) return null;
      return {confirmed:true,readbackVerified:true,actionId:operation.actionId,recordId:operation.recordId,operation:'upsert',providerItemId:item.id};
    }
  };
}
