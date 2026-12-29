import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQueuedAttachments } from '../cloudflare-worker/src/index.js';

function queued(csv) {
  return { attachments: [
    { fieldName: 'attachment', fileName: 'timesheet.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', contentBase64: Buffer.from('xlsx fixture').toString('base64') },
    { fieldName: 'attachment_csv', fileName: 'timesheet.csv', contentType: 'text/csv', contentBase64: Buffer.from(csv).toString('base64') }
  ] };
}

test('Worker accepts an ordinary CSV but rejects formula-leading attachment fields', () => {
  assert.equal(parseQueuedAttachments(queued('"Date","Notes"\r\n"2026-12-01","ordinary note"')).length, 2);
  for (const value of ['=1+1', '\t=1+1', '＠SUM(1,1)']) {
    assert.throws(() => parseQueuedAttachments(queued(`"Date","Notes"\r\n"2026-12-01","${value}"`)), error => error.status === 400 && /review/i.test(error.message));
  }
});

test('Worker rejects malformed CSV encodings before queueing', () => {
  const body = queued('"Date","Notes"');
  body.attachments[1].contentBase64 = Buffer.from([0x22, 0x44, 0x61, 0x74, 0x65, 0x22, 0xff]).toString('base64');
  assert.throws(() => parseQueuedAttachments(body), error => error.status === 400 && /review/i.test(error.message));
});
