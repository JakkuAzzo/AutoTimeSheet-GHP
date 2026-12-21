import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const file = resolve(root, 'portal/design-preview.html');
let html = readFileSync(file, 'utf8');
for (const name of ['record-day', 'my-work', 'statistics', 'shared-calendar']) {
  const start = `<!-- widget:${name}:start -->`, end = `<!-- widget:${name}:end -->`;
  const a = html.indexOf(start), b = html.indexOf(end);
  if (a < 0 || b < a || html.indexOf(start, a + 1) !== -1) throw new Error(`Invalid widget marker: ${name}`);
  const fragment = readFileSync(resolve(root, `portal/widgets/${name}.html`), 'utf8').trim();
  html = html.slice(0, a + start.length) + '\n' + fragment + '\n' + html.slice(b);
}
if (process.argv.includes('--check')) {
  if (html !== readFileSync(file, 'utf8')) throw new Error('Dashboard widgets are out of sync; run node tools/render-dashboard-widgets.mjs');
} else writeFileSync(file, html);
