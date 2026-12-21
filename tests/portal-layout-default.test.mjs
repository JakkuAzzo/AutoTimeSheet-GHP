import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('regular staff pages keep the earlier layout and redesigned pages remain separate previews', () => {
  const dashboard = read('portal/index.html');
  assert.match(dashboard, /class="app-header portal-header"/);
  assert.match(dashboard, /dashboard-carousel\.js/);
  assert.doesNotMatch(dashboard, /gmt-dashboard-tab-widget/);
  assert.match(dashboard, /Website and portal manager/);
  const preview = read('portal/design-preview.html');
  assert.match(preview, /gmt-dashboard-tab-widget/);
  assert.match(preview, /<main class="app-main portal-dashboard-main" hidden>/);
  const manager = read('portal/announcements.html');
  for (const page of ['design-preview.html', 'submissions-design-preview.html', '../timesheets/design-preview.html', '../timesheets/create-design-preview.html', '../jobs/design-preview.html', '../tasks/design-preview.html', '../tools/design-preview.html', '../training/design-preview.html']) {
    assert.ok(manager.includes(`data-design-page="${page}"`), page);
    assert.ok(read(page.startsWith('../') ? page.slice(3) : `portal/${page}`).includes('<main'), page);
  }
  assert.match(read('tools/index.html'), /Website and portal manager/);
  assert.match(read('portal/design-chooser.js'), /setButton\.disabled=button\.dataset\.designPage !== '\.\.\/'/);
  assert.doesNotMatch(read('portal/account.html'), /src="personal-design\.js/);
});
