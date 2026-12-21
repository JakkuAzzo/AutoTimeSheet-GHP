import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker, {tokenIdentity} from '../cloudflare-worker/src/index.js';
import { defaultAppearance, manageAppearance, normalizeAppearance, readAppearance, readAudienceAppearance, effectiveAppearance, effectivePersonalAppearance } from '../cloudflare-worker/src/website-appearance.js';

function database() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0025_website_appearance.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0027_appearance_audiences.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0029_appearance_inheritance.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0030_personal_portal_design.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0031_appearance_engineers.sql', import.meta.url), 'utf8'));
  return { sql, prepare(query) { let args=[]; return { bind(...values) { args=values; return this; }, async first() { return sql.prepare(query).get(...args) || null; }, async run() { return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}}; } }; }, async batch(queries) { sql.exec('BEGIN'); try { const result=[]; for (const query of queries) result.push(await query.run()); sql.exec('COMMIT'); return result; } catch (error) { sql.exec('ROLLBACK'); throw error; } } };
}
const admin = {isAdmin:true,oid:'example-id',upn:'admin@example.com'};
const request = () => new Request('https://example.com/api/admin/appearance', {method:'POST'});
test('appearance rejects unsafe and impossible layout settings', () => {
  const settings=structuredClone(defaultAppearance);
  settings.widgets['record-day'].width=101; assert.throws(()=>normalizeAppearance(settings), {status:400});
  settings.widgets['record-day'].width=100; settings.widgets['shared-calendar'].position=1; settings.widgets['my-work'].position=3;
  assert.throws(()=>normalizeAppearance(settings), {status:400});
  settings.widgets['shared-calendar'].position=3; settings.widgets['my-work'].position=1; settings.theme='url(evil)';
  assert.throws(()=>normalizeAppearance(settings), {status:400});
  settings.theme='classic'; settings.pages['tasks-board'].position=0;
  assert.throws(()=>normalizeAppearance(settings), {status:400});
});
test('only admins save settings and stale edits do not overwrite or create audit entries', async () => {
  const DB=database(), env={DB}, input={version:0,settings:structuredClone(defaultAppearance)};
  await assert.rejects(manageAppearance(request(),env,{isAdmin:false},async()=>input),{status:403});
  const saved=await manageAppearance(request(),env,admin,async()=>input); assert.equal(saved.version,1);
  await assert.rejects(manageAppearance(request(),env,admin,async()=>input),{status:409});
  assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM website_appearance_audit').get().n,1);
});
test('existing settings gain defaults for new widgets without losing saved choices', async () => {
  const DB=database(), prior=structuredClone(defaultAppearance);
  prior.pages['tasks-intro'].heading='Saved heading';
  for(const id of ['weekly-employee','weekly-days','weekly-totals','jobs-form','jobs-preview','submissions-list-panel','submissions-preview-panel']) delete prior.pages[id];
  DB.sql.prepare('INSERT INTO website_appearance (id,settings,version,updated_at,updated_by) VALUES (1,?,1,?,?)').run(JSON.stringify(prior),'2026-12-21T00:00:00Z','admin@example.com');
  const result=await readAppearance(DB); assert.equal(result.settings.pages['tasks-intro'].heading,'Saved heading');
  assert.equal(result.settings.pages['jobs-preview'].position,1); assert.equal(result.settings.pages['weekly-days'].position,1);
  assert.throws(()=>normalizeAppearance(prior),{status:400});
});
test('public endpoint returns only theme and anonymous protected requests fail', async () => {
  const DB=database(), env={DB, ALLOWED_ORIGINS:'https://gmt-services.co.uk'};
  const input={version:0,settings:structuredClone(defaultAppearance)};
  input.settings.pages['tasks-intro'].heading='Staff-only example'; input.settings.pages['public-services'].heading='Public example';
  await manageAppearance(request(),env,admin,async()=>input);
  let response=await worker.fetch(new Request('https://api.example/api/public/appearance',{headers:{Origin:'https://gmt-services.co.uk'}}),env,{});
  assert.equal(response.status,200); const publicSettings=await response.json(); assert.equal(publicSettings.theme,'classic'); assert.deepEqual(Object.keys(publicSettings.pages).sort(),['public-contact','public-gallery','public-reviews','public-services']); assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(publicSettings.pages['public-services'].heading,'Public example'); assert.equal(JSON.stringify(publicSettings).includes('Staff-only example'),false);
  response=await worker.fetch(new Request('https://api.example/api/appearance'),env,{}); assert.notEqual(response.status,200);
  response=await worker.fetch(new Request('https://api.example/api/admin/appearance'),env,{}); assert.notEqual(response.status,200);
});

test('admin override uses verified role and never changes public or shared appearance', async () => {
  const DB=database(), env={DB};
  const shared=structuredClone(defaultAppearance); shared.theme='heritage';
  await manageAppearance(request(),env,admin,async()=>({version:0,settings:shared}));
  assert.equal((await readAudienceAppearance(DB,'admins')).inherited,true);
  assert.equal((await effectiveAppearance(DB,{isAdmin:true})).settings.theme,'heritage');
  const override=structuredClone(shared); override.theme='modern'; override.pages['public-services'].heading='Not public';
  const scoped=new Request('https://example.com/api/admin/appearance?audience=admins',{method:'POST'});
  await assert.rejects(manageAppearance(scoped,env,{isAdmin:false},async()=>({version:0,settings:override})),{status:403});
  const saved=await manageAppearance(scoped,env,admin,async()=>({version:0,settings:override}));
  assert.equal(saved.version,1); assert.equal(saved.inherited,false);
  assert.equal((await effectiveAppearance(DB,{isAdmin:true})).settings.theme,'modern');
  assert.equal((await effectiveAppearance(DB,{isAdmin:false})).settings.theme,'heritage');
  assert.equal((await readAppearance(DB)).settings.pages['public-services'].heading,'');
  await assert.rejects(manageAppearance(scoped,env,admin,async()=>({version:0,settings:override})),{status:409});
  await assert.rejects(manageAppearance(new Request('https://example.com/api/admin/appearance?audience=engineers',{method:'POST'}),env,admin,async()=>({version:0,settings:override})),{status:400});
  assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM website_appearance_audience_audit').get().n,1);
});

test('reverting admin override follows shared updates and rejects stale saves', async () => {
  const DB=database(),env={DB}, scoped=new Request('https://example.com/api/admin/appearance?audience=admins',{method:'POST'});
  const shared=structuredClone(defaultAppearance), override=structuredClone(defaultAppearance); override.theme='modern';
  await manageAppearance(request(),env,admin,async()=>({version:0,settings:shared}));
  await manageAppearance(scoped,env,admin,async()=>({version:0,settings:override}));
  const inherited=await manageAppearance(scoped,env,admin,async()=>({version:1,inherit:true}));
  assert.equal(inherited.inherited,true); assert.equal(inherited.version,2);
  await assert.rejects(manageAppearance(scoped,env,admin,async()=>({version:1,settings:override})),{status:409});
  shared.theme='heritage'; await manageAppearance(request(),env,admin,async()=>({version:1,settings:shared}));
  assert.equal((await effectiveAppearance(DB,admin)).settings.theme,'heritage');
  const restored=await manageAppearance(scoped,env,admin,async()=>({version:2,settings:override}));
  assert.equal(restored.inherited,false); assert.equal(restored.version,3);
  assert.deepEqual(DB.sql.prepare('SELECT action FROM website_appearance_audience_audit ORDER BY rowid').all().map(r=>r.action),['save','inherit','save']);
  await assert.rejects(manageAppearance(request(),env,admin,async()=>({version:2,inherit:true})),{status:400});
});

test('personal theme overrides only the signed-in staff appearance, never the public or other users', async () => {
 const DB=database(),env={DB}, staff={oid:'staff'},other={oid:'other'};
 const shared=structuredClone(defaultAppearance); shared.theme='heritage';
 await manageAppearance(request(),env,admin,async()=>({version:0,settings:shared}));
 DB.sql.prepare('INSERT INTO personal_portal_design (actor_oid,theme,version,updated_at) VALUES (?,?,?,?)').run('staff','modern',1,'2026-12-21');
 assert.equal((await effectivePersonalAppearance(DB,staff)).theme,'modern');
 assert.equal((await effectivePersonalAppearance(DB,other)).theme,'heritage');
 assert.equal((await readAppearance(DB)).settings.theme,'heritage');
 const response=await worker.fetch(new Request('https://api.example/api/public/appearance'),env,{});
 assert.equal((await response.json()).theme,'heritage');
});


test('engineer appearance uses verified group claims and does not alter public or other staff', async () => {
  const DB=database(), env={DB, ENGINEER_GROUP_IDS:'engineer-group', ENTRA_TENANT_ID:'tenant', ENTRA_AUDIENCES:'app'};
  const claims={tid:'tenant',aud:'app',iss:'https://login.microsoftonline.com/tenant/v2.0',exp:Math.floor(Date.now()/1000)+300,oid:'person',preferred_username:'person@example.com'};
  const engineer=tokenIdentity({...claims,groups:['engineer-group']},env), staff=tokenIdentity(claims,env);
  assert.equal(engineer.isEngineer,true); assert.equal(staff.isEngineer,false);
  assert.equal(tokenIdentity({...claims,groups:['other-group']},env).isEngineer,false);
  const shared=structuredClone(defaultAppearance); shared.theme='heritage';
  await manageAppearance(request(),env,admin,async()=>({version:0,settings:shared}));
  const override=structuredClone(shared); override.theme='modern';
  const scoped=new Request('https://example.com/api/admin/appearance?audience=engineers',{method:'POST'});
  await manageAppearance(scoped,env,admin,async()=>({version:0,settings:override}));
  assert.equal((await effectiveAppearance(DB,engineer)).settings.theme,'modern');
  assert.equal((await effectiveAppearance(DB,staff)).settings.theme,'heritage');
  assert.equal((await readAppearance(DB)).settings.theme,'heritage');
  assert.equal((await effectiveAppearance(DB,{...engineer,isAdmin:true})).settings.theme,'heritage');
  await manageAppearance(scoped,env,admin,async()=>({version:1,inherit:true}));
  assert.equal((await effectiveAppearance(DB,engineer)).settings.theme,'heritage');
  await assert.rejects(manageAppearance(scoped,env,admin,async()=>({version:1,settings:override})),{status:409});
});

test('engineer migration preserves existing admin settings and versions', () => {
  const sql=new DatabaseSync(':memory:');
  for(const file of ['0027_appearance_audiences.sql','0029_appearance_inheritance.sql']) sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/'+file,import.meta.url),'utf8'));
  sql.prepare('INSERT INTO website_appearance_audiences VALUES (?,?,?,?,?,?)').run('admins','{}',7,'time','admin',0);
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0031_appearance_engineers.sql',import.meta.url),'utf8'));
  const row=sql.prepare('SELECT version,enabled FROM website_appearance_audiences WHERE audience=?').get('admins');
  assert.equal(row.version,7); assert.equal(row.enabled,0);
});
