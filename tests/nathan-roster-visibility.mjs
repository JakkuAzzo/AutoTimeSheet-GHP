import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectRow, staffDirectory } from '../cloudflare-worker/src/index.js';

const config = readFileSync(new URL('../cloudflare-worker/wrangler.toml', import.meta.url), 'utf8');
assert.doesNotMatch(config, /^STAFF_DIRECTORY_JSON\s*=/m, 'the staff roster must stay out of public configuration');
assert.match(config, /\[secrets\][\s\S]*required\s*=\s*\[[^\]]*"STAFF_DIRECTORY_JSON"/, 'the Worker must require a private roster binding');
const staff = {name:'Sample Employee',upn:'staff@example.test',workdays:[1,2,3,4,5]};
const env = { STAFF_DIRECTORY_JSON: JSON.stringify([staff]) };
assert.deepEqual(staffDirectory(env), [staff]);
assert.deepEqual(staffDirectory({}), [], 'missing bindings do not fall back to a public roster');

const record = projectRow({
  record_id: 'staff-paymonth-check', owner_oid: 'employee-oid',
  owner_upn: staff.upn, employee_name: staff.name,
  kind: 'timesheets', action: 'submission', status: 'Submitted',
  start_date: '2026-08-24', end_date: '2026-08-26', record_date: '2026-08-24',
  payload_json: JSON.stringify({ rows: [{ date: '2026-08-24', absence: 'Holiday' }] })
}, true, env);
assert.equal(record.synthetic, false, 'A rostered employee submission must appear in ordinary protected history');
assert.deepEqual(record.schedule_weekdays, [1, 2, 3, 4, 5]);

console.log('Private roster visibility regression passed.');
