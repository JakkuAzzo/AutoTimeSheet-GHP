import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import worker from '../cloudflare-worker/src/index.js';

test('preserve shared dispatch settings and explicitly hold private delivery', () => {
  const config = readFileSync(new URL('../cloudflare-worker/wrangler.toml', import.meta.url), 'utf8');
  assert.doesNotMatch(config,/^\s*DISPATCH_ENABLED\s*=/m);
  for (const key of ['PRIVATE_TIMESHEET_DESTINATION_VERIFIED', 'TIMESHEET_PRIVATE_ROUTE_RESOLVER_ENABLED',
    'TIMESHEET_WORKBOOK_PROVISIONING_ENABLED', 'PAY_MONTH_REPLAY_READY']) {
    const settings = config.split(/\r?\n/).filter(line => line.trimStart().startsWith(key + ' '));
    assert.deepEqual(settings, [key + ' = "false"']);
  }
});

for (const key of ['SYNTHETIC_RATE_TEST_MODE', 'SYNTHETIC_TEST_SERVICE_ENABLED', 'SYNTHETIC_TEST_QUEUE_ENABLED',
  'SYNTHETIC_TEST_BOUND_HANDOFF_ENABLED', 'SYNTHETIC_REVIEWED_ORIGINALS_ENABLED']) {
  test(`review build rejects ${key} before handling requests or scheduled work`, async () => {
    const env = { [key]: 'true' };
    const ctx = { waitUntil() { assert.fail('unexpected background work'); } };
    const response = await worker.fetch(new Request('https://example.test/api/access'), env, ctx);
    assert.equal(response.status, 503);
    await assert.rejects(worker.scheduled({scheduledTime:Date.now()}, env, ctx), {status:503});
  });
}

test('the route setting alone cannot activate the review build', async () => {
  const key = 'fixture-only-'.repeat(4);
  const env = {
    DB: { prepare() { assert.fail('a held route must not query employee records'); } },
    TIMESHEET_PRIVATE_ROUTE_RESOLVER_ENABLED: 'true',
    TIMESHEET_DELIVERY_CALLBACK_KEY: key
  };
  const response = await worker.fetch(new Request('https://example.test/api/integrations/private-timesheet-route', {
    method: 'POST',
    headers: {'Content-Type':'application/json', 'X-GMT-Delivery-Key':key},
    body: JSON.stringify({recordId:'fictional-record', generation:'a'.repeat(64), flowRunId:'fictional-run', runStartedAt:'2026-12-28T00:00:00Z'})
  }), env, {});
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /employeeFolderId|workbookId|destinationFileName/);
});

test('scheduled dispatch skips a full batch of private holds and processes a weekly record once', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('../cloudflare-worker/schema.sql', import.meta.url), 'utf8'));
  const insert = db.prepare(`INSERT INTO records(record_id,owner_oid,owner_upn,employee_name,kind,action,status,
    submitted_at,updated_at,payload_json) VALUES (?, 'casey','casey@example.test','Casey','timesheets',?,
    'Submitted','2026-09-01','2026-09-01','{"weekStart":"2026-09-07"}')`);
  const queue = db.prepare(`INSERT INTO dispatch_queue(record_id,status,queued_at,updated_at,next_attempt_at)
    VALUES (?,'queued',?,'2026-09-01','2026-09-01')`);
  for(let i=0;i<25;i++) {
    insert.run('held-'+i,'pay_month_correction');
    queue.run('held-'+i,'2026-09-01');
  }
  insert.run('weekly','correction');
  queue.run('weekly','2026-09-02');
  for (const field of ['attachment','attachment_csv','attachment_record']) {
    db.prepare("INSERT INTO record_attachments VALUES ('weekly',?,?,'text/plain','e30=',2,'2026-09-01')").run(field,field+'.txt');
  }
  const DB = {prepare(sql) {
    const stmt=db.prepare(sql);
    let args=[];
    return {
      bind(...values){args=values;return this;},
      all(){return {results:stmt.all(...args)};},
      run(){return {meta:stmt.run(...args)};}
    };
  }};
  const sent=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://example.test');
    sent.push(options.body.get('gmt_record_id'));
    return Response.json({success:true});
  });
  async function tick(enabled) {
    const pending=[];
    const env={DB, DISPATCH_ENABLED:enabled, PAY_MONTH_REPLAY_READY:'false',FORM_SUBMIT_TIMESHEET_ENDPOINT:'https://example.test'};
    await worker.scheduled({scheduledTime:Date.parse('2026-09-11T17:00:00Z')},env,{waitUntil:p=>pending.push(p)});
    await Promise.all(pending);
  }
  await tick(undefined);
  await tick('false');
  assert.deepEqual(sent,[]);
  await tick('true');
  await tick('true');
  assert.deepEqual(sent,['weekly']);
  assert.equal(db.prepare("SELECT count(*) n FROM dispatch_queue WHERE status='queued' AND attempts=0 AND last_sent_at IS NULL").get().n,25);
  assert.equal(db.prepare("SELECT status FROM dispatch_queue WHERE record_id='weekly'").get().status,'sent');
});
