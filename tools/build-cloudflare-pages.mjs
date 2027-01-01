import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.resolve(process.argv[2] || '/tmp/gmt-pages-final-20260910');
execFileSync(process.execPath, [path.join(repo, 'tools/render-dashboard-widgets.mjs'), '--check']);
const workerUrl = String(process.env.GMT_WORKER_URL || '').trim().replace(/\/$/, '');

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

function copy(relativePath, destination = relativePath) {
  const source = path.join(repo, relativePath);
  const target = path.join(output, destination);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(source, target, { recursive: true });
}

function copyText(relativePath, destination, transform) {
  const source = path.join(repo, relativePath);
  const target = path.join(output, destination);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let contents = fs.readFileSync(source, 'utf8');
  contents = transform(contents);
  fs.writeFileSync(target, contents);
}

// Keep the original portal routes available for existing bookmarks and also
// publish a flat Pages root so the Cloudflare project works at its root URL.
copy('portal');
// The combined Submitted documents workspace replaces the old stand-alone
// portal timesheet editor. Keep source files for compatibility tests, but do
// not publish the obsolete page or its flat duplicate.
fs.rmSync(path.join(output, 'portal', 'timesheets.html'), { force: true });
for (const directory of ['timesheets', 'jobs', 'tasks', 'tools', 'training', 'audit', 'services', 'process', 'reviews']) copy(directory);
fs.rmSync(path.join(output, 'tools', 'build-cloudflare-pages.mjs'), { force: true });

for (const file of [
  'styles.css', 'portal.css', 'responsive-tables.css', 'responsive-tables.js', 'analytics.js', 'add-logo.js', 'favicon.svg',
  'image.png', 'image.webp', 'lazy-xlsx.js', 'portal-api.js', 'portal.js',
  'script.js', 'notification-preferences.js', 'pay-periods.js', 'timesheet-coverage.js', 'timesheets.js', 'timesheet-clock.js',
  'timesheet-clock-transport.js', 'timesheet-row-policy.js', 'timesheet-input-fix.js',
  'timesheet-mobile-fixes.js', 'timesheet-preflight.js', 'timesheet-status-labels.js',
  // The custom domain serves the public company site at /. Keep its scripts
  // and media in the same Pages bundle as the protected portal.
  'public-announcement-202612.css', 'public-announcement-202612.js', 'public-site.css', 'public-themes.css', 'headline-lines-20261119.css', 'headline-name-larger-20261119.css', 'headline-one-line-20261119.css', 'headline-centred-established-20261119.css', 'headline-centred-gold-20261119.css', 'public-site-mapfix-20260928.js', 'viewport-effects.js'
]) copy(file);
// The dashboard uses a distinct URL to avoid stale edge-cached clock scripts.
copy('timesheet-clock.js', 'timesheet-clock-progressive-20261214.js');
copy('sitemap.xml');
// Public IndexNow ownership verification file.
copy('e7d606f354bb4e84a5319087cc42e829.txt');
copy('robots.txt');
copy('portal/profile.js', 'profile.js');
for (const file of ['account-hub.js', 'account-preferences.js', 'account-signins.js', 'statistics-data.js', 'pay-month-workbook.js']) copy('portal/' + file, file);
copy('assets');
// Preserve the original media in source control while keeping removed photos
// out of the published bundle, including their old direct URLs.
const publishedWebsiteImages = new Set([
  'facebook.svg', 'pump-association.jpeg', 'motor-repair-v2.png', 'pumps-v2.png',
  'retouched/motors-workbench.jpg', 'retouched/motors-shelf.jpg',
  'retouched/blue-motors.jpg', 'retouched/motor-stator.jpg', 'retouched/workshop-building.jpg', 'retouched/pump-workshop.jpg', 'retouched/motor-armature.jpg', 'retouched/assembled-pump.jpg',
  'hero/hero-workshop-Photo-2.jpg', 'hero/hero-workshop-Photo-3.jpg',
  'hero/hero-workshop-Photo-6.jpg', 'hero/hero-workshop-Photo-7.jpg',
  'workshop/stator-rewind.jpg', 'workshop/workshop-signage.jpg',
]);
const websiteAssets = path.join(output, 'assets', 'website');
for (const entry of fs.readdirSync(websiteAssets, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const filename = path.join(entry.parentPath ?? entry.path, entry.name);
  const relative = path.relative(websiteAssets, filename).split(path.sep).join('/');
  if (!publishedWebsiteImages.has(relative)) fs.rmSync(filename);
}
copy('vendor/xlsx-0.20.3.min.js');
copy('vendor/xlsx-0.20.3.LICENSE');
copy('data/calendar/events.json');

const rootTransform = (contents) => contents
  .replaceAll('../portal/auth.js', './auth.js')
  .replaceAll('../portal-api.js', './portal-api.js')
  .replaceAll('../styles.css', './styles.css')
  .replaceAll('../portal.css', './portal.css')
  .replaceAll('../config.js', './config.js')
  .replaceAll('../analytics.js', './analytics.js')
  .replaceAll('../image.webp', './image.webp')
  .replaceAll('../image.png', './image.png')
  .replaceAll('../assets/', './assets/')
  .replaceAll('../timesheets/', './timesheets/')
  .replaceAll('../jobs/', './jobs/')
  .replaceAll('../tools/', './tools/')
  .replaceAll('../tasks/', './tasks/')
  .replaceAll('../calendar/', './portal/submissions')
  .replaceAll('../training/', './training/')
  .replaceAll('../', './');

// The public company homepage owns the Pages root. The protected portal is
// already available at /portal/ from the directory copied above; replacing
// the root with portal/index.html would make every public visitor hit Entra.
copy('index.html', 'index.html');
copy('404.html');
copy('404.css');
copyText('portal/account.html', 'account.html', (contents) => rootTransform(contents).replaceAll('href="submissions.html"', 'href="portal/submissions.html"'));
copyText('portal/history-frame.html', 'history-frame.html', rootTransform);

// These scripts are loaded by the flat history page and need the same root
// relative paths as the bundled HTML.
copy('portal/history-frame.js', 'history-frame.js');
copy('portal/calendar-preview.js', 'calendar-preview.js');
copy('portal/calendar-data.js', 'calendar-data.js');
copy('portal/calendar-actions.js', 'calendar-actions.js');
copy('portal/auth.js', 'auth.js');

// Feature pages live one directory below the flat root. Their auth script is
// kept in /auth.js while their other ../ references already resolve correctly.
for (const file of [
  'timesheets/index.html', 'timesheets/create.html', 'jobs/index.html',
  'tasks/index.html', 'tools/index.html',
  'tools/estimates.html', 'tools/invoices.html', 'tools/stats.html', 'training/index.html'
]) {
  const target = path.join(output, file);
  let contents = fs.readFileSync(target, 'utf8');
  contents = contents.replaceAll('../portal/auth.js', '../auth.js');
  fs.writeFileSync(target, contents);
}

// Give the privacy-hardened tracker a fresh URL so older edge caches cannot
// continue to load the previous version from otherwise current pages.
copy('analytics.js', 'analytics-privacy-20261220.js');
function updateAnalyticsReferences(directory) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, item.name);
    if (item.isDirectory()) updateAnalyticsReferences(target);
    else if (item.isFile() && item.name.endsWith('.html')) {
      const contents = fs.readFileSync(target, 'utf8');
      fs.writeFileSync(target, contents.replace(/analytics\.js(?:\?[^"']*)?/g, 'analytics-privacy-20261220.js'));
    }
  }
}
updateAnalyticsReferences(output);

// Cloudflare's Pages host needs the custom-domain path rules as well as the
// protected Worker origin. The worker URL is injected only at deployment
// time; local builds remain API-disabled by default.
copyText('config.js', 'config.js', (contents) => {
  let result = contents;
  if (workerUrl) {
    result = result.replace(/portalApiEndpoint:\s*"[^"]*"/, `portalApiEndpoint: ${JSON.stringify(workerUrl)}`);
    result = result.replace(/portalHistoryEndpoint:\s*"[^"]*"/, `portalHistoryEndpoint: ${JSON.stringify(workerUrl)}`);
  }
  return result;
});

// The checked-in rules are authoritative; duplicating them here caused live
// headers to drift from the source and broke third-party form receipts.
copy('_headers');
fs.writeFileSync(path.join(output, '_redirects'), '/portal/timesheets /portal/submissions 301\n/portal/timesheets/ /portal/submissions 301\n/portal/timesheets.html /portal/submissions 301\n/timesheets.html /portal/submissions 301\n/calendar /portal/submissions 301\n/calendar/* /portal/submissions 301\n');
console.log(JSON.stringify({ output, workerUrl: workerUrl || null, files: fs.readdirSync(output).length }));
