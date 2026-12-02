import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const [page, ui, api] = await Promise.all([
  readFile(resolve(root, 'tools/invoices.html'), 'utf8'),
  readFile(resolve(root, 'tools/invoices.js'), 'utf8'),
  readFile(resolve(root, 'portal-api.js'), 'utf8')
]);

assert.match(page, /Refresh from Xero/);
assert.match(page, /invoice-register-state\.js/);
assert.match(page, /id="xero-invoice-provenance"/);
assert.match(ui, /registerState\.summarizePages\(pages\)/);
assert.match(ui, /Complete live Xero register/);
assert.match(ui, /pagination.page_limit/);
assert.match(ui, /pagination.has_more/);
assert.match(ui, /await loadInvoices\(false, revision\)/);
assert.match(ui, /await loadInvoices\(true, revision\)/);
assert.match(ui, /registerState.validatePage/);
assert.match(ui, /Showing the previous complete register/);
assert.match(ui, /api.xeroStatus\(false\)/);
assert.match(api, /function xeroInvoices\(tenantId, limit, page, status, refresh\)/);
console.log('Xero SharePoint cache UI contract: PASS');
