import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import policy from '../legacy-static-file-policy.js';

test('legacy static guard blocks SQLite databases and journal variants after URL decoding', () => {
  for (const pathname of ['/timesheet.db', '/TIMESHEET.DB', '/timesheet.db-wal', '/timesheet.db-shm', '/timesheet.db-journal', '/archive/data.sqlite', '/data.sqlite3', '/nested%2Ftimesheet.db', '/timesheet%252edb', '/nested%252ftimesheet%252esqlite3', '/file%25252edb-wal']) {
    assert.equal(policy.isPrivateDatabasePath(pathname), true, pathname);
  }
  for (const pathname of ['/timesheets/create.html', '/portal/index.html', '/assets/timesheet.db.txt']) {
    assert.equal(policy.isPrivateDatabasePath(pathname), false, pathname);
  }
  assert.equal(policy.isPrivateDatabasePath('/timesheet%2.db'), true);
});

test('static middleware blocks an on-disk database while serving public files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gmt-static-policy-'));
  const app = express();
  writeFileSync(join(root, 'timesheet.db'), 'private database bytes');
  writeFileSync(join(root, 'public.txt'), 'public page bytes');
  app.use(policy.rejectPrivateDatabaseFiles);
  app.use(express.static(root));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const address = server.address();
    const hidden = await fetch(`http://127.0.0.1:${address.port}/timesheet.db`);
    const hiddenEncoded = await fetch(`http://127.0.0.1:${address.port}/timesheet%252edb`);
    const visible = await fetch(`http://127.0.0.1:${address.port}/public.txt`);
    assert.equal(hidden.status, 404);
    assert.equal(hiddenEncoded.status, 404);
    assert.equal(visible.status, 200);
    assert.equal(await visible.text(), 'public page bytes');
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
