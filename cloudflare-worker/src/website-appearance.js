import {readPersonalDesign} from './personal-portal-design.js';
const widgets = ['record-day', 'my-work', 'statistics', 'shared-calendar'];
const themes = ['classic', 'heritage', 'modern'];
const widgetStyles = ['default', 'soft', 'outlined'];
export const pageGroups = Object.freeze({
  submissions: ['submissions-intro', 'submissions-records'],
  submissionsPanels: ['submissions-list-panel', 'submissions-preview-panel'],
  timesheets: ['timesheets-entry', 'timesheets-submissions'],
  weekly: ['weekly-intro', 'weekly-form'],
  weeklyPanels: ['weekly-employee', 'weekly-days', 'weekly-totals'],
  jobs: ['jobs-intro', 'jobs-editor', 'jobs-history'],
  jobsPanels: ['jobs-form', 'jobs-preview'],
  tasks: ['tasks-intro', 'tasks-request', 'tasks-board'],
  tools: ['tools-time', 'tools-workshop', 'tools-accounts'],
  training: ['training-intro', 'training-videos'],
  public: ['public-reviews', 'public-services', 'public-gallery', 'public-contact']
});
const pageDefaults = () => Object.fromEntries(Object.values(pageGroups).flatMap(group => group.map((id, position) => [id, {heading:'', style:'default', width:100, minHeight:0, position}])));
export const defaultAppearance = Object.freeze({ theme: 'classic', widgets: Object.fromEntries(widgets.map((id, index) => [id, { heading:'', style:'default', width: 100, minHeight: 200, position: index }])), pages:pageDefaults() });
function fail(message) { throw Object.assign(new Error(message), { status: 400 }); }
export function normalizeAppearance(input, {allowMissingPages = false} = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !themes.includes(input.theme) || !input.widgets || typeof input.widgets !== 'object') fail('Choose a valid appearance and widget settings');
  if (Object.keys(input.widgets).sort().join(',') !== [...widgets].sort().join(',')) fail('All dashboard widgets must be configured');
  const result = {theme: input.theme, widgets: {}, pages:{}};
  for (const id of widgets) {
    const item = input.widgets[id];
    if (!item || typeof item !== 'object' || typeof item.heading !== 'string' || item.heading.length > 70 || /[\r\n]/.test(item.heading)) fail('Widget headings must be a single line of at most 70 characters');
    if (!Number.isInteger(item.width) || item.width < 50 || item.width > 100 || !Number.isInteger(item.minHeight) || item.minHeight < 200 || item.minHeight > 1200 || !Number.isInteger(item.position) || item.position < 0 || item.position > 3) fail('Widget width, minimum height or position is outside the supported range');
    if (!widgetStyles.includes(item.style ?? 'default')) fail('Choose a valid widget style');
    result.widgets[id] = {heading:item.heading.trim(), style:item.style ?? 'default', width:item.width, minHeight:item.minHeight, position:item.position};
  }
  if (new Set(widgets.map(id=>result.widgets[id].position)).size !== widgets.length) fail('Give every widget a different position');
  if (![0, 3].includes(result.widgets['shared-calendar'].position)) fail('The shared calendar must be before or after the tabbed card');
  // Older locally saved drafts may not yet have page settings.
  const providedPages = input.pages === undefined ? pageDefaults() : input.pages;
  const expected = Object.values(pageGroups).flat();
  if (!providedPages || typeof providedPages !== 'object' || Array.isArray(providedPages) || Object.keys(providedPages).some(id=>!expected.includes(id))) fail('Invalid page widgets');
  if (!allowMissingPages && Object.keys(providedPages).sort().join(',') !== [...expected].sort().join(',')) fail('All page widgets must be configured');
  const pages = allowMissingPages ? {...pageDefaults(), ...providedPages} : providedPages;
  for (const group of Object.values(pageGroups)) {
    for (const id of group) {
      const item = pages[id];
      if (!item || typeof item.heading !== 'string' || item.heading.length > 70 || /[\r\n]/.test(item.heading)) fail('Widget headings must be a single line of at most 70 characters');
      if (!Number.isInteger(item.width) || item.width < 50 || item.width > 100 || !Number.isInteger(item.minHeight) || item.minHeight < 0 || item.minHeight > 1200 || !Number.isInteger(item.position) || item.position < 0 || item.position >= group.length) fail('Page widget dimensions or position are outside the supported range');
      if (!widgetStyles.includes(item.style ?? 'default')) fail('Choose a valid widget style');
      result.pages[id] = {heading:item.heading.trim(), style:item.style ?? 'default', width:item.width, minHeight:item.minHeight, position:item.position};
    }
    if (new Set(group.map(id=>result.pages[id].position)).size !== group.length) fail('Give each widget on a page a different position');
  }
  return result;
}
export async function readAppearance(db) {
  const row = await db.prepare('SELECT settings,version,updated_at,updated_by FROM website_appearance WHERE id=1').first();
  if (!row) return {settings: defaultAppearance, version:0};
  return {settings: normalizeAppearance(JSON.parse(row.settings), {allowMissingPages:true}), version:row.version, updated_at:row.updated_at, updated_by:row.updated_by};
}
export async function readAudienceAppearance(db, audience) {
  if (!['admins','engineers'].includes(audience)) fail('Choose a valid appearance audience');
  const row=await db.prepare('SELECT settings,version,updated_at,updated_by,enabled FROM website_appearance_audiences WHERE audience=?').bind(audience).first();
  if (!row || !row.enabled) return {settings:(await readAppearance(db)).settings, version:row?.version || 0, inherited:true, updated_at:row?.updated_at, updated_by:row?.updated_by};
  return {settings:normalizeAppearance(JSON.parse(row.settings),{allowMissingPages:true}),version:row.version,updated_at:row.updated_at,updated_by:row.updated_by,inherited:false};
}
export async function effectiveAppearance(db, identity) {
  return identity?.isAdmin ? readAudienceAppearance(db,'admins') : identity?.isEngineer ? readAudienceAppearance(db,'engineers') : readAppearance(db);
}
export async function effectivePersonalAppearance(db, identity) {
  const settings = (await effectiveAppearance(db, identity)).settings;
  const personal = await readPersonalDesign(db, identity);
  return {...settings, theme: personal.theme === 'default' ? settings.theme : personal.theme};
}
export async function manageAppearance(request, env, identity, readJson) {
  if (!identity?.isAdmin) throw Object.assign(new Error('Website appearance is restricted to portal administrators'), {status:403});
  const requestedAudience=new URL(request.url).searchParams.get('audience') || 'all';
  if (!['all','admins','engineers'].includes(requestedAudience) || (requestedAudience === 'engineers' && !String(env.ENGINEER_GROUP_IDS || '').split(',').some(id => id.trim()))) fail('Choose a configured appearance audience');
  if (request.method === 'GET') return requestedAudience==='all' ? readAppearance(env.DB) : readAudienceAppearance(env.DB,requestedAudience);
  const body = await readJson(request);
  if (!Number.isSafeInteger(body.version) || body.version < 0) fail('Invalid version');
  if (body.inherit === true) {
    if (requestedAudience === 'all') fail('Only an audience override can be reset to the shared design');
    const current = await readAudienceAppearance(env.DB, requestedAudience);
    if (current.version !== body.version) throw Object.assign(new Error('Appearance changed. Reload before saving.'), {status:409});
    if (current.inherited) throw Object.assign(new Error('This audience already uses the shared design.'), {status:409});
    const now = new Date().toISOString();
    const results = await env.DB.batch([
      env.DB.prepare('UPDATE website_appearance_audiences SET enabled=0,version=version+1,updated_at=?,updated_by=? WHERE audience=? AND enabled=1 AND version=?').bind(now,identity.upn,requestedAudience,body.version),
      env.DB.prepare("INSERT INTO website_appearance_audience_audit (id,audience,settings,version,updated_at,actor_oid,actor_upn,action) SELECT ?,audience,settings,version,updated_at,?,?,'inherit' FROM website_appearance_audiences WHERE audience=? AND changes()=1").bind(crypto.randomUUID(),identity.oid,identity.upn,requestedAudience)
    ]);
    if (!results[0]?.meta?.changes) throw Object.assign(new Error('Appearance changed. Reload before saving.'), {status:409});
    return readAudienceAppearance(env.DB,requestedAudience);
  }
  const settings = normalizeAppearance(body.settings), current = requestedAudience==='all' ? await readAppearance(env.DB) : await readAudienceAppearance(env.DB,requestedAudience);
  if (current.version !== body.version) throw Object.assign(new Error('Appearance changed. Reload before saving.'), {status:409});
  const now = new Date().toISOString(), version = body.version + 1, serialized = JSON.stringify(settings);
  if (requestedAudience !== 'all') {
    const results=await env.DB.batch([
      env.DB.prepare(`INSERT INTO website_appearance_audiences (audience,settings,version,updated_at,updated_by,enabled) VALUES (?,?,?,?,?,1) ON CONFLICT(audience) DO UPDATE SET settings=excluded.settings,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by,enabled=1 WHERE website_appearance_audiences.version=?`).bind(requestedAudience,serialized,version,now,identity.upn,body.version),
      env.DB.prepare(`INSERT INTO website_appearance_audience_audit (id,audience,settings,version,updated_at,actor_oid,actor_upn) SELECT ?,audience,settings,version,updated_at,?,? FROM website_appearance_audiences WHERE audience=? AND changes()=1`).bind(crypto.randomUUID(),identity.oid,identity.upn,requestedAudience)
    ]);
    if (!results[0]?.meta?.changes) throw Object.assign(new Error('Appearance changed. Reload before saving.'),{status:409});
    return readAudienceAppearance(env.DB,requestedAudience);
  }
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO website_appearance (id,settings,version,updated_at,updated_by) VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by WHERE website_appearance.version=?`).bind(serialized,version,now,identity.upn,body.version),
    env.DB.prepare(`INSERT INTO website_appearance_audit (id,settings,version,updated_at,actor_oid,actor_upn) SELECT ?,settings,version,updated_at,?,? FROM website_appearance WHERE id=1 AND changes()=1`).bind(crypto.randomUUID(),identity.oid,identity.upn)
  ]);
  if (!results[0]?.meta?.changes) throw Object.assign(new Error('Appearance changed. Reload before saving.'), {status:409});
  return readAppearance(env.DB);
}
