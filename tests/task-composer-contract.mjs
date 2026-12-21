import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectRow, normaliseInput } from '../cloudflare-worker/src/index.js';

const page = readFileSync(new URL('../tasks/index.html', import.meta.url), 'utf8');
assert.match(page, /id="task-body"/);
assert.match(page, /id="task-preview"/);
assert.match(page, /id="task-group"/);
assert.match(page, /task-composer/);
const input = normaliseInput({recordId: 'task-test', kind: 'tasks', action: 'create_request', payload: {title: 'Check motor', taskBody: 'Inspect the bearings', taskGroup:'engineer', taskVisibility:'private', assigneeUpn:'assignee@example.test'}}, {oid: 'test-oid', upn: 'test@example.com', name: 'Test', taskStaffUpns:['assignee@example.test']});
assert.equal(JSON.parse(input.payloadJson).taskBody, 'Inspect the bearings');
assert.equal(JSON.parse(input.payloadJson).taskGroup, 'engineer');
const projected = projectRow({ kind: 'tasks', record_id: 'task-test', payload_json: JSON.stringify({title: 'Check motor', taskBody: 'Inspect the bearings', taskGroup:'engineer', taskVisibility:'private', assigneeUpn:'assignee@example.test'}) });
assert.equal(projected.task_body, 'Inspect the bearings');
assert.equal(projected.task_group, 'engineer');
assert.equal(projected.task_visibility, 'all_staff');
assert.equal(projected.assignee_upn, 'assignee@example.test');
console.log('Task composer contract: PASS');
