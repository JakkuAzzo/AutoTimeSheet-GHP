import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { chromium } = createRequire(new URL('../package.json', import.meta.url))('playwright');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://local.test').pathname;
  const allowed = { '/tasks/':'tasks/index.html', '/tasks/design-preview.html':'tasks/design-preview.html', '/portal-api.js':'portal-api.js', '/portal.js':'portal.js', '/styles.css':'styles.css', '/portal.css':'portal.css' };
  if (path === '/config.js') { response.writeHead(200, {'content-type':'text/javascript'}); response.end('window.GMT_APP_CONFIG={portalApiEndpoint:"https://synthetic.example.test",portalApiScopes:[]};'); return; }
  if (allowed[path]) { response.writeHead(200, {'content-type':path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html'}); response.end(readFileSync(resolve(root, allowed[path]))); return; }
  if (path.endsWith('.js')) { response.writeHead(200, {'content-type':'text/javascript'}); response.end(''); return; }
  response.writeHead(404); response.end();
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({headless:true, ...(existsSync(chrome)?{executablePath:chrome}:{})});
try {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  await page.addInitScript(() => {
    localStorage.setItem('gmt.portal.profile.v1', JSON.stringify({name:'Example',username:'example@example.test'}));
    window.__calls = [];
    window.__tasks = [
      {kind:'tasks',source_record_id:'task-example',task_title:'Inspect pump',job_reference:'JOB',assignee:'Example',assignee_upn:'example@example.test',due_date:'2099-01-01',priority:'Normal',status:'Active',task_progress:'to_do',task_version:1,task_record_version:'original',can_manage_task:true},
      {kind:'tasks',source_record_id:'task-readonly',task_title:'<Other task>',assignee:'Other',priority:'Normal',status:'Active',task_progress:'to_do',task_version:1,task_record_version:'original',can_manage_task:false}
    ];
    HTMLFormElement.prototype.submit = function () {};
    window.fetch = async (input, options = {}) => {
      const url = new URL(input, location.href), method = options.method || 'GET';
      if (url.origin !== 'https://synthetic.example.test') throw new Error('Unexpected network request');
      const body = options.body ? JSON.parse(options.body) : null;
      window.__calls.push({path:url.pathname,method,body});
      let result = {};
      if (url.pathname === '/api/portal-tasks/staff') result = {staff:[{name:'Example',upn:'example@example.test'},{name:'Other',upn:'other@example.test'}]};
      else if (url.pathname === '/api/portal-tasks') result = {tasks:window.__tasks,nextCursor:null};
      else if (url.pathname === '/api/records') result = {ok:true,record_id:body.recordId};
      else if (url.pathname.startsWith('/api/portal-tasks/task-example/')) {
        const task = window.__tasks.find(item=>item.source_record_id==='task-example');
        if (!task || body.version !== task.task_version) return new Response(JSON.stringify({error:'This task changed. Refresh and try again.'}),{status:409});
        if (url.pathname.endsWith('/progress')) task.task_progress = body.progress;
        if (url.pathname.endsWith('/assignment')) { task.assignee_upn = body.assigneeUpn; task.assignee = body.assigneeUpn === 'other@example.test' ? 'Other' : 'Example'; }
        if (url.pathname.endsWith('/details')) { task.task_title = body.title; task.job_reference = body.jobReference; task.due_date = body.due; task.priority = body.priority; }
        if (url.pathname.endsWith('/delete')) window.__tasks = window.__tasks.filter(item=>item!==task);
        task.task_version++; task.task_record_version = 'version-' + task.task_version;
        result = {ok:true};
      } else throw new Error('Unexpected API path ' + url.pathname);
      return new Response(JSON.stringify(result),{status:200,headers:{'content-type':'application/json'}});
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/tasks/`,{waitUntil:'load'});
  await page.locator('main').evaluate(element=>{element.hidden=false;});
  const card = page.locator('.task-card').filter({hasText:'Inspect pump'});
  await card.waitFor();
  assert.notEqual(await card.locator('[data-task-assignment] option[value=""]').getAttribute('disabled'), null, 'a task cannot be cleared to a misleading legacy name');
  await page.locator('#task-assignee').waitFor({state:'visible'});
  await page.waitForFunction(()=>!document.querySelector('#task-assignee').disabled);
  assert.equal(await page.locator('.task-card').filter({hasText:'<Other task>'}).locator('button').count(),0);
  assert.equal(await page.locator('#task-board script').count(),0);
  await card.locator('[data-task-progress]').selectOption('in_progress');
  await card.getByRole('button',{name:'Save progress'}).click();
  await page.getByText('Task change saved.').waitFor();
  assert.equal((await page.evaluate(()=>window.__calls.find(item=>item.path.endsWith('/progress')))).body.progress,'in_progress');
  await card.locator('[data-task-assignment]').selectOption('other@example.test');
  await card.getByRole('button',{name:'Save assignee'}).click();
  await page.waitForFunction(()=>window.__calls.some(item=>item.path.endsWith('/assignment')));
  await card.locator('summary').click();
  await card.locator('[data-task-edit-title]').fill('Changed pump');
  await card.getByRole('button',{name:'Save details'}).click();
  const changed = page.locator('.task-card').filter({hasText:'Changed pump'});
  await changed.waitFor();
  page.once('dialog', dialog=>dialog.accept());
  await changed.locator('summary').click();
  await changed.getByRole('button',{name:'Delete task'}).click();
  await changed.waitFor({state:'detached'});
  await page.locator('#task-title').fill('New task');
  await page.locator('#task-assignee').selectOption('other@example.test');
  await page.getByRole('button',{name:'Create task'}).click();
  await page.waitForFunction(()=>window.__calls.some(item=>item.path==='/api/records' && item.method==='POST'));
  const create = await page.evaluate(()=>window.__calls.find(item=>item.path==='/api/records' && item.method==='POST'));
  assert.equal(create.body.status,'Active'); assert.equal(create.body.payload.assigneeUpn,'other@example.test');
  await page.goto(`http://127.0.0.1:${server.address().port}/tasks/design-preview.html`,{waitUntil:'load'});
  await page.locator('main').evaluate(element=>{element.hidden=false;});
  await page.waitForFunction(()=>!document.querySelector('#task-assignee').disabled);
  await page.locator('.task-card').filter({hasText:'Inspect pump'}).getByRole('button',{name:'Save progress'}).waitFor();
  await page.setContent('<div data-tool-group><a data-tool-card="tasks" hidden aria-hidden="true">Tasks</a><a data-tool-card="job-cards" hidden>Jobs</a></div><p data-tools-access-status></p>');
  await page.evaluate(()=>{window.GMTPortalApi={access:async()=>({isHrAdmin:true})};});
  await page.addScriptTag({path:resolve(root,'tools/access-ui.js')});
  await page.locator('[data-tool-card="tasks"]').waitFor({state:'visible'});
  assert.equal(await page.locator('[data-tool-card="job-cards"]').isVisible(),false,'task access does not expose other restricted tools');
  await page.setContent('<div id="portal-task-board"></div><p id="portal-task-board-status"></p>');
  await page.evaluate(()=>{window.GMTPortalApi={enabled:()=>true,portalTasks:async()=>({tasks:[{kind:'tasks',task_title:'Assigned dashboard task',task_progress:'in_progress',status:'In progress',priority:'Normal'}]}),history:async()=>({records:[]}),access:async()=>({})};});
  await page.addScriptTag({path:resolve(root,'portal/dashboard-updates.js')});
  await page.getByText('Assigned dashboard task').waitFor();
  assert.match(await page.locator('#portal-task-board').innerText(), /50% · In progress/);
  console.log('Task page: assignment, progress, edit, deletion and creation PASS');
} finally { await browser.close(); await new Promise(done=>server.close(done)); }
