import assert from 'node:assert/strict';
import { getProfileSettings, saveProfileSettings } from '../cloudflare-worker/src/index.js';
const rows = new Map();
const env = { DB: { prepare(sql) { return { bind(...args) { return {
  first: async () => rows.get(args[0]) || null,
  run: async () => { if (sql.includes('INSERT INTO profile_settings')) rows.set(args[0], { display_name: args[2], notification_email: args[3], updated_at: args[4], phone: args[5], notification_preferences: args[6] }); return { success: true }; }
}; } }; } } };
const a = { oid: 'a', upn: 'a@example.com', name: 'A' }, b = { oid: 'b', upn: 'b@example.com', name: 'B' };
await saveProfileSettings(env, a, { name: 'Alice', notificationEmail: 'a@personal.example', phone: '+44 123 456' });
assert.equal((await getProfileSettings(env, a)).phone, '+44 123 456');
assert.equal((await getProfileSettings(env, b)).phone, '');
await saveProfileSettings(env, a, { name: 'Alice B' });
assert.equal((await getProfileSettings(env, a)).phone, '+44 123 456');
assert.equal((await getProfileSettings(env, a)).notificationEmail, 'a@personal.example');
await assert.rejects(saveProfileSettings(env, a, { phone: 'not a number' }), /valid phone/);
await saveProfileSettings(env, a, { notificationPreferences: { tasks: false, timesheetCopies: false } });
assert.equal((await getProfileSettings(env, a)).notificationPreferences.tasks, false);
assert.equal((await getProfileSettings(env, a)).notificationPreferences.calendar, true);
await saveProfileSettings(env, a, { name: 'Name again' });
assert.equal((await getProfileSettings(env, a)).notificationPreferences.timesheetCopies, false);
assert.equal((await getProfileSettings(env, b)).notificationPreferences.timesheetCopies, true);
await assert.rejects(saveProfileSettings(env, a, { notificationPreferences: { tasks: 'no' } }), /Invalid notification/);
await saveProfileSettings(env, a, { phone: '' });
assert.equal((await getProfileSettings(env, a)).phone, '');
console.log('Profile phone validation, partial updates and owner isolation: PASS');
