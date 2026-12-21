import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../cloudflare-worker/src/index.js';
import { londonInstant, currentAnnouncement, manageAnnouncement } from '../cloudflare-worker/src/public-announcements.js';
function database() {
  const sql = new DatabaseSync(':memory:'); sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0024_public_announcements.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0026_announcement_placement.sql', import.meta.url), 'utf8'));
  return { prepare(query) { let args = []; return { bind(...values) { args = values; return this; }, async first() { return sql.prepare(query).get(...args) || null; }, async run() { const result = sql.prepare(query).run(...args); return { meta: { changes: Number(result.changes) } }; } }; }, async batch(queries) { sql.exec('BEGIN'); try { const result = []; for (const query of queries) result.push(await query.run()); sql.exec('COMMIT'); return result; } catch (e) { sql.exec('ROLLBACK'); throw e; } }, sql };
}
const request = () => new Request('https://example.com/api/admin/announcement', { method: 'POST' });
const input = { message: 'Holiday closure', startsLocal: '2026-12-18T12:00', endsLocal: '2027-01-04T08:00', enabled: true, version: 0 };
test('placement migration preserves existing live banners as sticky footers', () => {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0024_public_announcements.sql', import.meta.url), 'utf8'));
  sql.exec("INSERT INTO public_announcement (id,message,starts_at,ends_at,enabled,version,updated_at,updated_by) VALUES (1,'Holiday','2026-12-20T00:00:00Z','2027-01-04T08:00:00Z',1,1,'2026-12-20T00:00:00Z','admin')");
  sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0026_announcement_placement.sql', import.meta.url), 'utf8'));
  const row=sql.prepare('SELECT message,placement,ends_at FROM public_announcement WHERE id=1').get();
  assert.equal(row.message,'Holiday'); assert.equal(row.placement,'bottom'); assert.equal(row.ends_at,'2027-01-04T08:00:00Z');
});
test('London dates account for BST and reject clock changes', () => {
  assert.equal(londonInstant('2027-01-04T08:00'), '2027-01-04T08:00:00.000Z');
  assert.equal(londonInstant('2027-07-01T08:00'), '2027-07-01T07:00:00.000Z');
  assert.throws(() => londonInstant('2027-03-28T01:30')); assert.throws(() => londonInstant('2027-10-31T01:30'));
});
test('only administrators can publish; expiry, audit, and stale edits work', async () => {
  const DB = database(), env = { DB }, admin = { isAdmin: true, oid: 'id', upn: 'admin@example.com' };
  await assert.rejects(manageAnnouncement(request(), env, {isAdmin:false}, async () => input), {status:403});
  const saved = await manageAnnouncement(request(), env, admin, async () => input); assert.equal(saved.announcement.version, 1); assert.equal(saved.announcement.placement, 'bottom');
  assert.equal((await currentAnnouncement(DB, '2027-01-04T07:59:59.999Z')).message, input.message);
  assert.equal(await currentAnnouncement(DB, '2027-01-04T08:00:00.000Z'), null);
  await assert.rejects(manageAnnouncement(request(), env, admin, async () => input), {status:409});
  assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM public_announcement_audit').get().n, 1);
  await assert.rejects(manageAnnouncement(request(), env, admin, async () => ({...input, version:1, placement:'invalid'})), {status:400});
  const changed = await manageAnnouncement(request(), env, admin, async () => ({...input, version:1, enabled:false, placement:'floating'}));
  assert.equal(changed.announcement.placement, 'floating');
  assert.equal(DB.sql.prepare('SELECT placement FROM public_announcement_audit ORDER BY version DESC LIMIT 1').get().placement, 'floating');
  assert.equal(await currentAnnouncement(DB, '2026-12-20T00:00:00.000Z'), null);
  assert.equal(DB.sql.prepare('SELECT count(*) AS n FROM public_announcement_audit').get().n, 2);
});
test('public route is readable and protected route rejects anonymous requests', async () => {
  const DB = database(), env = { DB, ALLOWED_ORIGINS:'https://gmt-services.co.uk' };
  let response = await worker.fetch(new Request('https://api.example/api/public/announcement', {headers:{Origin:'https://gmt-services.co.uk'}}), env, {});
  assert.equal(response.status,200); assert.equal((await response.json()).announcement,null); assert.equal(response.headers.get('cache-control'),'no-store');
  response = await worker.fetch(new Request('https://api.example/api/admin/announcement'), env, {}); assert.notEqual(response.status,200);
});
