import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';

const wrangler = process.env.GMT_LOCAL_WRANGLER;
if (!wrangler || !existsSync(wrangler)) throw new Error('Set GMT_LOCAL_WRANGLER to an installed Wrangler JS executable.');
const dir = await mkdtemp(join(tmpdir(), 'gmt-request-approvals-workerd-'));
const env = { ...process.env, CI:'1', WRANGLER_SEND_METRICS:'false', XDG_CONFIG_HOME:join(dir, 'config'), XDG_CACHE_HOME:join(dir, 'cache') };
let processHandle;
let logs = '';
try {
  await copyFile(new URL('../cloudflare-worker/src/request-approvals.js', import.meta.url), join(dir, 'request-approvals.mjs'));
  await copyFile(new URL('../cloudflare-worker/src/portal-task-management.js', import.meta.url), join(dir, 'portal-task-management.mjs'));
  await copyFile(new URL('../cloudflare-worker/schema.sql', import.meta.url), join(dir, 'schema.sql'));
  await copyFile(new URL('../cloudflare-worker/migrations/0025_request_decisions.sql', import.meta.url), join(dir, 'migration.sql'));
  await copyFile(new URL('../cloudflare-worker/migrations/0032_portal_task_management.sql', import.meta.url), join(dir, 'task-migration.sql'));
  await writeFile(join(dir, 'legacy.sql'), `INSERT INTO records (record_id,owner_oid,owner_upn,employee_name,kind,action,status,record_date,submitted_at,updated_at,payload_json) VALUES ('synthetic-previous', 'employee', 'employee@example.test', 'Employee', 'tasks', 'create_request', 'Completed', '2099-01-01', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{"title":"Previously created","assignee":"Legacy Name"}');`);
  await writeFile(join(dir, 'wrangler.toml'), `name = "gmt-synthetic-approval-test"\nmain = "worker.mjs"\ncompatibility_date = "2026-09-10"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "synthetic-db"\ndatabase_id = "00000000-0000-0000-0000-000000000001"\n`);
  await writeFile(join(dir, 'worker.mjs'), `import {requestApprovalsEndpoint} from './request-approvals.mjs';
    import {portalTaskManagementEndpoint} from './portal-task-management.mjs';
    export default {async fetch(request, env) {
      const path = new URL(request.url).pathname;
      if (path === '/__seed') {
        for (const id of ['synthetic-1','synthetic-2','synthetic-3']) await env.DB.prepare("INSERT INTO records (record_id,owner_oid,owner_upn,employee_name,kind,action,status,record_date,submitted_at,updated_at,payload_json) VALUES (?, 'owner', 'owner@example.test', 'Example', 'calendar', 'create_request', 'Pending approval', '2099-01-01', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{\\"title\\":\\"Synthetic\\",\\"date\\":\\"2099-01-01\\",\\"requestCategory\\":\\"time_off\\"}')").bind(id).run();
        await env.DB.prepare("INSERT INTO records (record_id,owner_oid,owner_upn,employee_name,kind,action,status,record_date,submitted_at,updated_at,payload_json) VALUES ('synthetic-legacy', 'owner', 'owner@example.test', 'Example', 'calendar', 'create_request', 'Pending approval', '2099-01-01', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{\\"title\\":\\"Legacy\\",\\"date\\":\\"2099-01-01\\"}')").run();
        await env.DB.prepare("INSERT INTO records (record_id,owner_oid,owner_upn,employee_name,kind,action,status,record_date,submitted_at,updated_at,payload_json) VALUES ('synthetic-task', 'owner', 'owner@example.test', 'Example', 'tasks', 'create_request', 'Pending approval', '2099-01-01', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{\\"title\\":\\"Task\\",\\"requestCategory\\":\\"time_off\\"}')").run();
        await env.DB.prepare("INSERT INTO records (record_id,owner_oid,owner_upn,employee_name,kind,action,status,record_date,submitted_at,updated_at,payload_json) VALUES ('synthetic-managed', 'owner', 'owner@example.test', 'Example', 'tasks', 'create_request', 'Active', '2099-01-01', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '{\\"title\\":\\"Managed\\",\\"assigneeUpn\\":\\"employee@example.test\\"}')").run();
        return Response.json({ok:true});
      }
      if (path === '/__audit') return Response.json(await env.DB.prepare('SELECT event_id,record_id,classification FROM request_decision_audit ORDER BY event_id').all());
      if (path === '/__task-audit') return Response.json({ row:await env.DB.prepare("SELECT status FROM records WHERE record_id='synthetic-managed'").first(), audits:await env.DB.prepare("SELECT count(*) AS n FROM portal_task_management_audit WHERE record_id='synthetic-managed'").first(), versions:await env.DB.prepare("SELECT count(*) AS n FROM record_versions WHERE record_id='synthetic-managed'").first() });
      const identity = request.headers.get('x-test-actor') === 'employee' ? {oid:'employee',upn:'employee@example.test'} : {oid:'manager',upn:'manager@example.test',isAdmin:true};
      try { const result = path.startsWith('/api/portal-tasks') ? await portalTaskManagementEndpoint(request, env, identity, r=>r.json(), [{name:'Employee',upn:'employee@example.test'},{name:'Owner',upn:'owner@example.test'}]) : await requestApprovalsEndpoint(request, {...env, REQUEST_APPROVAL_AUTHORITY:'portal'}, identity, r => r.json()); return Response.json(result.body, {status:result.status}); }
      catch (error) { return Response.json({error:error.message}, {status:error.status || 500}); }
    }};`);
  const common = ['--local', '--persist-to', join(dir, 'persist'), '--config', join(dir, 'wrangler.toml')];
  for (const file of ['schema.sql', 'migration.sql', 'legacy.sql', 'task-migration.sql']) {
    const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'synthetic-db', ...common, '--file', join(dir, file)], { cwd:dir, env, encoding:'utf8', timeout:30000 });
    if (result.status !== 0) throw new Error(`Local D1 setup failed: ${result.stderr || result.stdout}`);
  }
  const listener = createServer();
  await new Promise(res => listener.listen(0, '127.0.0.1', res));
  const port = listener.address().port;
  await new Promise(res => listener.close(res));
  processHandle = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', join(dir, 'persist'), '--config', join(dir, 'wrangler.toml')], { cwd:dir, env, stdio:['ignore','pipe','pipe'] });
  processHandle.stdout.on('data', chunk => { logs += chunk.toString(); });
  processHandle.stderr.on('data', chunk => { logs += chunk.toString(); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30000;
  while (true) {
    if (processHandle.exitCode !== null) throw new Error(`Local Worker exited: ${logs}`);
    try { const response = await fetch(base + '/__seed'); if (response.ok) break; } catch (_) {}
    if (Date.now() >= deadline) throw new Error(`Local Worker did not start: ${logs}`);
    await new Promise(res => setTimeout(res, 250));
  }
  const queueResponse = await fetch(base + '/api/request-approvals');
  const queue = await queueResponse.json();
  assert.equal(queueResponse.status, 200);
  const item = queue.requests.find(row => row.recordId === 'synthetic-1');
  assert.ok(item && !item.incomplete);
  assert.equal(queue.requests.some(row => row.recordId === 'synthetic-task'), false);
  const decide = (id, requestId) => {
    const target = queue.requests.find(row => row.recordId === id);
    return fetch(base + `/api/request-approvals/${id}/decision`, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ requestId, decision:'approve', updatedAt:target.updatedAt, version:target.version, note:'' }) });
  };
  const first = await decide('synthetic-1', 'synthetic-decision-0001');
  assert.equal(first.status, 200);
  const retry = await decide('synthetic-1', 'synthetic-decision-0001');
  assert.equal(retry.status, 200); assert.equal((await retry.json()).idempotent, true);
  const concurrent = await Promise.all([decide('synthetic-2', 'synthetic-decision-0002'), decide('synthetic-2', 'synthetic-decision-0003')]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  const legacy = queue.requests.find(row => row.recordId === 'synthetic-legacy');
  const legacyBody = { requestId:'synthetic-legacy-decision', decision:'approve', updatedAt:legacy.updatedAt, version:legacy.version, note:'' };
  const sendLegacy = body => fetch(base + '/api/request-approvals/synthetic-legacy/decision', { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(body) });
  assert.equal((await sendLegacy(legacyBody)).status, 400);
  assert.equal((await sendLegacy({ ...legacyBody, confirmTimeOff:true })).status, 200);
  const audit = await (await fetch(base + '/__audit')).json();
  assert.equal(audit.results.length, 3);
  assert.equal(audit.results.filter(row => row.record_id === 'synthetic-2').length, 1);
  assert.equal(audit.results.find(row => row.record_id === 'synthetic-legacy').classification, 'legacy_confirmed');
  const denied = await fetch(base + '/api/request-approvals', { headers:{ 'x-test-actor':'employee' } });
  assert.equal(denied.status, 403);
  const employeeHeaders = { 'x-test-actor':'employee', 'content-type':'application/json' };
  const initialTasks = await (await fetch(base + '/api/portal-tasks', {headers:employeeHeaders})).json();
  const previous = initialTasks.tasks.find(item => item.source_record_id === 'synthetic-previous');
  assert.equal(previous.task_title, 'Previously created'); assert.equal(previous.task_progress, 'completed'); assert.equal(previous.assignee_upn, '', 'free-text names are not silently assigned');
  const managed = initialTasks.tasks.find(item => item.source_record_id === 'synthetic-managed');
  assert.ok(managed?.assigned_to_me && managed.can_manage_task);
  const progress = body => fetch(base + '/api/portal-tasks/synthetic-managed/progress', { method:'POST', headers:employeeHeaders, body:JSON.stringify(body) });
  const raced = await Promise.all([progress({version:managed.task_version,progress:'in_progress'}),progress({version:managed.task_version,progress:'completed'})]);
  assert.deepEqual(raced.map(response=>response.status).sort(), [200,409]);
  const currentTask = (await (await fetch(base + '/api/portal-tasks', {headers:employeeHeaders})).json()).tasks.find(item=>item.source_record_id==='synthetic-managed');
  assert.equal(currentTask.task_version, managed.task_version + 1);
  const edit = await fetch(base + '/api/portal-tasks/synthetic-managed/details', {method:'POST',headers:employeeHeaders,body:JSON.stringify({version:currentTask.task_version,recordVersion:currentTask.task_record_version,title:'Edited synthetic',jobReference:'Test',due:'2099-01-01',priority:'Normal'})});
  assert.equal(edit.status, 200, await edit.text());
  const editedTask = (await (await fetch(base + '/api/portal-tasks', {headers:employeeHeaders})).json()).tasks.find(item=>item.source_record_id==='synthetic-managed');
  assert.equal(editedTask.task_title, 'Edited synthetic');
  const emptyAssignee = await fetch(base + '/api/portal-tasks/synthetic-managed/assignment', {method:'POST',headers:employeeHeaders,body:JSON.stringify({version:editedTask.task_version,assigneeUpn:''})});
  assert.equal(emptyAssignee.status, 400);
  const assign = await fetch(base + '/api/portal-tasks/synthetic-managed/assignment', {method:'POST',headers:employeeHeaders,body:JSON.stringify({version:editedTask.task_version,assigneeUpn:'owner@example.test'})});
  assert.equal(assign.status, 200, await assign.text());
  assert.equal((await (await fetch(base + '/api/portal-tasks', {headers:employeeHeaders})).json()).tasks.some(item=>item.source_record_id==='synthetic-managed'), false);
  const managerTask = (await (await fetch(base + '/api/portal-tasks')).json()).tasks.find(item=>item.source_record_id==='synthetic-managed');
  const remove = await fetch(base + '/api/portal-tasks/synthetic-managed/delete', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({version:managerTask.task_version,recordVersion:managerTask.task_record_version})});
  assert.equal(remove.status, 200, await remove.text());
  const taskAudit = await (await fetch(base + '/__task-audit')).json();
  assert.equal(taskAudit.row.status, 'Deleted'); assert.equal(taskAudit.audits.n, 4); assert.equal(taskAudit.versions.n, 3);
  console.log('Local workerd D1 request decision transaction and audit: PASS');
} finally {
  if (processHandle && processHandle.exitCode === null) {
    processHandle.kill('SIGTERM');
    await Promise.race([new Promise(res => processHandle.once('exit', res)), new Promise(res => setTimeout(res, 3000))]);
    if (processHandle.exitCode === null) processHandle.kill('SIGKILL');
  }
  await rm(dir, { recursive:true, force:true });
}
