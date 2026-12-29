import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import worker from '../cloudflare-worker/src/index.js';

test('the review configuration holds delivery and provisioning', () => {
  const config = readFileSync(new URL('../cloudflare-worker/wrangler.toml', import.meta.url), 'utf8');
  for (const key of ['PRIVATE_TIMESHEET_DESTINATION_VERIFIED', 'TIMESHEET_PRIVATE_ROUTE_RESOLVER_ENABLED',
    'TIMESHEET_WORKBOOK_PROVISIONING_ENABLED', 'DISPATCH_ENABLED']) {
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
