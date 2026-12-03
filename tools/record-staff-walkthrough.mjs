import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, createReadStream, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const mediaDir = resolve(repoRoot, 'training/media');
const selected = process.argv[2] || 'all';
const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');
const mime = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.mp4': 'video/mp4', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
mkdirSync(mediaDir, { recursive: true });

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const rawPath = url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname;
  const filePath = normalize(join(repoRoot, rawPath));
  if (rawPath === '/config.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end('window.GMT_APP_CONFIG = { entraSpaAuth: { enabled: false }, portalApiEndpoint: "", portalApiScopes: [], formSubmitEndpoint: "", fallbackFormSubmitEndpoint: "" };');
    return;
  }
  if (!filePath.startsWith(repoRoot) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, { 'content-type': mime[extname(filePath)] || 'application/octet-stream' });
  createReadStream(filePath).pipe(res);
});

function label(key) {
  return `gmt-training-${key}`;
}

await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true, ...(existsSync(chromePath) ? { executablePath: chromePath } : {}) });

async function record(key, steps) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir: mediaDir, size: { width: 1280, height: 720 } }
  });
  const page = await context.newPage();
  await page.route('**/*', (route) => {
    if (steps.synthetic && new URL(route.request().url()).pathname === '/portal-api.js') {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(resolve(repoRoot, 'tests/fixtures/training-preview-api.js'), 'utf8') });
    }
    if (route.request().method() !== 'GET') return route.abort();
    const url = new URL(route.request().url());
    if (url.origin === baseUrl || (route.request().method() === 'GET' && ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com'].includes(url.hostname))) {
      return route.continue();
    }
    return route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('gmt.portal.profile.v1', JSON.stringify({
      name: 'Demo Employee', username: 'demo.employee@example.invalid'
    }));
  });
  await page.goto(`${baseUrl}${steps.path}`, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    const cursor = document.createElement('div');
    cursor.id = 'gmt-training-cursor';
    cursor.setAttribute('aria-hidden', 'true');
    Object.assign(cursor.style, {
      position: 'fixed', zIndex: '100000', width: '22px', height: '22px', left: '48px', top: '48px',
      border: '3px solid #fff', borderRadius: '50%', background: '#d5b64a', boxShadow: '0 0 0 3px #123c24, 0 5px 12px rgba(0,0,0,.35)',
      pointerEvents: 'none', transition: 'left .55s ease, top .55s ease'
    });
    const caption = document.createElement('aside');
    caption.id = 'gmt-training-caption';
    caption.setAttribute('aria-live', 'polite');
    Object.assign(caption.style, {
      position: 'fixed', zIndex: '99999', right: '26px', bottom: '24px', maxWidth: '500px',
      padding: '16px 20px', background: '#123c24', color: '#fff', border: '2px solid #d5b64a',
      borderRadius: '8px', boxShadow: '0 16px 36px rgba(0,0,0,.35)', fontFamily: 'system-ui, sans-serif'
    });
    const banner = document.createElement('div');
    banner.textContent = 'TRAINING EXAMPLE · SYNTHETIC DATA · NO SUBMISSIONS';
    Object.assign(banner.style, {position:'fixed',zIndex:'100001',left:'16px',top:'12px',padding:'7px 12px',background:'#123c24',color:'#fff',border:'1px solid #d5b64a',borderRadius:'5px',font:'bold 12px system-ui'});
    document.body.append(cursor, caption, banner);
  });

  async function pause(ms = 1800) { await page.waitForTimeout(ms); }
  async function callout(step, title, copy) {
    await page.evaluate(({ step, title, copy }) => {
      document.getElementById('gmt-training-caption').innerHTML = `<div style="font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#f4d86b">${step}</div><div style="font-size:25px;font-weight:800;margin:3px 0 6px">${title}</div><div style="font-size:16px;line-height:1.4">${copy}</div>`;
    }, { step, title, copy });
  }
  async function point(target, note) {
    const locator = typeof target === 'string' ? page.locator(target) : target;
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Cannot point at ${target}`);
    const x = box.x + Math.min(28, box.width / 2);
    const y = box.y + Math.min(24, box.height / 2);
    await page.mouse.move(x, y, { steps: 24 });
    await page.evaluate(({ x, y, note }) => {
      const cursor = document.getElementById('gmt-training-cursor');
      cursor.style.left = `${x - 11}px`;
      cursor.style.top = `${y - 11}px`;
      document.querySelectorAll('[data-gmt-training-focus]').forEach(el => {
        el.style.outline = '';
        el.style.outlineOffset = '';
        el.removeAttribute('data-gmt-training-focus');
      });
      const node = document.elementFromPoint(x, y);
      const focus = node && node.closest('button, input, select, textarea, a, summary, label, section, article');
      if (focus) {
        focus.dataset.gmtTrainingFocus = 'true';
        focus.style.outline = '4px solid #d5b64a';
        focus.style.outlineOffset = '3px';
      }
      if (note) document.getElementById('gmt-training-caption').dataset.point = note;
    }, { x, y, note });
    await pause(1200);
  }
  async function highlight(target, step, title, copy) {
    await callout(step, title, copy);
    await point(target);
    await pause(2600);
  }

  try {
    await steps.run({ page, pause, callout, point, highlight });
    await page.screenshot({ path: join(mediaDir, `${key}.png`) });
    const videoPath = await page.video().path();
    await context.close();
    await run('ffmpeg', ['-y', '-i', videoPath, '-c:v', 'libx264', '-preset', 'slow', '-crf', '25', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(mediaDir, `${label(key)}.mp4`)]);
    if (existsSync(videoPath)) unlinkSync(videoPath);
  } finally {
    if (context.pages().length) await context.close();
  }
}

const demos = {
  'clock-workshop': {
    path: '/portal/', synthetic: true,
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Clock in / clock out', 'Recording work in the workshop', 'Use the In office setting for workshop work. This example does not submit a record.'); await pause(2600);
      await highlight('[name="clock_location_mode"]', 'Step 1', 'Choose In office', 'The In office setting is used for workshop clock records.');
      await page.locator('[name="clock_location_mode"]').selectOption('in_office');
      await highlight('[name="employee_name"]', 'Step 2', 'Check your name', 'Your signed-in profile normally supplies your name and account identity.');
      await highlight('[data-clock-action="clock_in"]', 'Step 3', 'Choose Clock in', 'Select the event you want to record. Lunch start and lunch end are available for breaks.');
      await page.locator('[data-clock-action="clock_out"]').click();
      await highlight('[data-clock-action="clock_out"]', 'Step 4', 'Choose Clock out when leaving', 'Check that the correct event is highlighted.');
      await highlight('[name="clock_date"]', 'Final check', 'Check date and time', 'Review the displayed date and time, then submit the event once. This example leaves submission untouched.'); await pause(1800);
    }
  },
  'clock-offsite': {
    path: '/portal/', synthetic: true,
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Clock in / clock out', 'Recording off-site attendance', 'Use an appointment assigned to you. This example is fictional and does not submit.'); await pause(2600);
      await highlight('[name="clock_location_mode"]', 'Step 1', 'Choose Off-site', 'Off-site attendance is recorded separately from timesheets.');
      await page.locator('[name="clock_location_mode"]').selectOption('off_site');
      await page.waitForSelector('[name="offsite_appointment"] option[value="demo-appointment"]', { state: 'attached' });
      await highlight('[name="offsite_appointment"]', 'Step 2', 'Select your appointment', 'Only appointments assigned to your account appear in this list.');
      await page.locator('[name="offsite_appointment"]').selectOption('demo-appointment');
      await highlight('dialog [name="firstName"]', 'Step 3', 'Enter site staff details', 'Check the time and enter the first name, last name and role of the site contact.');
      await page.locator('dialog [name="firstName"]').fill('Demo'); await page.locator('dialog [name="lastName"]').fill('Contact'); await page.locator('dialog [name="role"]').fill('Site manager');
      await page.locator('dialog button[type="submit"]').click();
      await highlight('[name="clock_location"]', 'Step 4', 'Enter the site or road', 'You can type the location. Using current location shares approximate coordinates with a mapping provider.');
      await page.locator('[name="clock_location"]').fill('Example Road, Croydon');
      await highlight('[data-clock-action="clock_out"]', 'Step 5', 'Choose Arrive or Departure', 'Select the event that matches your visit.');
      await page.locator('[data-clock-action="clock_out"]').click();
      await highlight('[data-clock-submit]', 'Final check', 'Review before submitting', 'The example leaves submission untouched. Confirm the portal response when recording a real visit.'); await pause(1800);
    }
  },
  'stats': {
    path: '/tools/stats.html', synthetic: true,
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Activity statistics', 'Explore recorded activity', 'This walkthrough uses fictional records; your account only sees its authorised history.'); await pause(2600);
      await highlight('.stats-topics', 'Step 1', 'Choose an activity', 'Switch between worked days, hours and other available topics.');
      await highlight('#stats-period', 'Step 2', 'Choose a period', 'Use a pay month, calendar year or all available history.');
      await page.locator('#stats-period').selectOption('all');
      await highlight('#stats-chart', 'Step 3', 'Review the chart', 'Change chart style or view the same data as a table.');
      await page.locator('[data-chart-type="line"]').click();
      await highlight('#stats-activity-details summary', 'Final check', 'Open the detailed records', 'Source gaps can make statistics incomplete; check the underlying history where needed.'); await pause(1800);
    }
  },
  'submissions': {
    path: '/portal/submissions.html', synthetic: true,
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Submitted documents', 'Find your work history', 'This demonstration uses fictional records. Your account only shows documents you are permitted to see.'); await pause(2600);
      await highlight('[data-submission-tab="timesheets"]', 'Step 1', 'Start with timesheets', 'Choose a pay month and select a sheet to see its daily rows.');
      await highlight('#submissions-pay-month', 'Step 2', 'Narrow the list', 'Use the pay month, staff member or day filters available to your account.');
      await highlight('[data-submission-tab="tasks"]', 'Step 3', 'Choose a record type', 'Switch tabs to review the other submissions available to you.');
      await page.locator('[data-submission-tab="tasks"]').click();
      await highlight('#submissions-list', 'Step 4', 'Select a record', 'Choose an item to see its details in the preview.');
      const item = page.locator('#submissions-list button').first(); if (await item.count()) await item.click();
      await highlight('#submissions-preview', 'Final check', 'Review the details', 'Check the record and its status. Available actions depend on your permissions.'); await pause(1800);
    }
  },
  'offsite': {
    path: '/portal/offsite-clock.html', synthetic: true,
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Off-site appointments', 'Book an off-site visit', 'This is an example only. The appointment is not submitted.'); await pause(2600);
      await highlight('[name="workDate"]', 'Step 1', 'Choose the date and ETA', 'Enter the date of the visit and the expected arrival time.');
      await page.locator('[name="workDate"]').fill('2026-12-18'); await page.locator('[name="eta"]').fill('09:30');
      await highlight('[name="site"]', 'Step 2', 'Add the location and contact', 'Provide a site name and a contact email or phone number.');
      await page.locator('[name="site"]').fill('Example Client, Croydon'); await page.locator('[name="contact"]').fill('demo@example.invalid');
      await highlight('[name="jobCard"]', 'Step 3', 'Link a job card if useful', 'Select a job card available to your account, or leave it unlinked.');
      await page.locator('[name="jobCard"]').selectOption('demo-job');
      await highlight('[data-appointment-form] button[type="submit"]', 'Final check', 'Review before submitting', 'After booking, use the shared calendar to assign an engineer. This example does not submit.'); await pause(1800);
    }
  },
  'estimates': {
    path: '/tools/estimates.html', synthetic: true,
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Estimates', 'Prepare a client estimate', 'All names, prices and references in this example are fictional. Nothing is sent.'); await pause(2600);
      await highlight('#estimate-company', 'Step 1', 'Enter the client details', 'Add the contact, company and client email, then give the estimate a clear subject.');
      await page.locator('#estimate-attention').fill('Demo Contact'); await page.locator('#estimate-company').fill('Example Client'); await page.locator('#estimate-client-email').fill('client@example.invalid'); await page.locator('#estimate-reference').fill('Motor inspection and repair');
      await highlight('[data-line="description"]', 'Step 2', 'Add the pricing', 'Enter a description, quantity and unit price for each line.');
      await page.locator('[data-line="description"]').first().fill('Motor inspection'); await page.locator('[data-line="unit"]').first().fill('250');
      await highlight('#estimate-preview', 'Step 3', 'Review the client preview', 'The estimate updates as you type, including the VAT and total.');
      await highlight('#send-estimate', 'Final check', 'Review before sending', 'Check the email, pricing and terms. Sending is left untouched in this demonstration.'); await pause(1800);
    }
  },
  'receivables': {
    path: '/tools/receivables.html', synthetic: true,
    run: async ({ page, pause, highlight, callout }) => {
      await page.waitForSelector('#content:not([hidden])');
      await callout('Receivables', 'Review amounts by due date', 'This example uses fictional invoices and amounts. Check Xero before relying on balances.'); await pause(2600);
      await highlight('#company', 'Step 1', 'Filter the view', 'Filter by company, invoice number, due dates or currency.');
      await highlight('#chart', 'Step 2', 'Explore due months', 'Compare outstanding and paid totals. Select a month to narrow the displayed period.');
      await page.locator('#chart button[data-month]').first().click();
      await highlight('#results', 'Step 3', 'Review the tables', 'The tables show matching invoices and their follow-up information.');
      await highlight('#refresh', 'Final check', 'Refresh when appropriate', 'Refresh from Xero updates the shared snapshot. This demonstration leaves refresh untouched.'); await pause(1800);
    }
  },
  'invoices': {
    path: '/tools/invoices.html', synthetic: true,
    run: async ({ page, pause, highlight, callout }) => {
      await page.waitForSelector('#xero-invoice-main:not([hidden])');
      await callout('Invoices', 'Review the invoice register', 'The organisation and invoices shown here are fictional. Nothing is sent or saved.'); await pause(2600);
      await highlight('#xero-invoice-table', 'Step 1', 'Find an invoice', 'The register shows invoice number, customer, status, dates and amounts.');
      await highlight('#xero-invoice-search', 'Step 2', 'Filter the register', 'Search by customer or invoice number, or use the status and date filters.');
      await page.locator('#xero-invoice-search').fill('DEMO-101');
      await highlight('#xero-invoice-editor', 'Step 3', 'Prepare an invoice', 'Select a customer and add lines. New invoices are saved as drafts in Xero.');
      await page.locator('#xero-contact').selectOption('demo-contact');
      await page.locator('#xero-invoice-lines [data-line="description"]').first().fill('Motor inspection');
      await page.locator('#xero-invoice-lines [data-line="unit"]').first().fill('250');
      await highlight('#xero-invoice-preview', 'Step 4', 'Review the preview', 'Check the customer, lines and total before saving a draft.');
      await highlight('#xero-create-invoice', 'Final check', 'Save only when ready', 'This demonstration leaves all saving and sending actions untouched.'); await pause(1800);
    }
  },
  'portal-profile': {
    path: '/portal/account.html',
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Portal training', 'Sign in with your GMT account', 'Use the GMT Microsoft 365 account issued to you. The portal opens after Microsoft verifies your account.');
      await pause(3200);
      await highlight('#portal-profile-name', 'Step 1', 'Confirm your name', 'Your name is reused in staff portal forms, so you do not have to type it repeatedly.');
      await page.locator('#portal-profile-name').fill('Demo Employee');
      await highlight('#portal-profile-login-email', 'Step 2', 'Check your GMT login email', 'Microsoft supplies this sign-in identity. It is read-only on the account page.');
      await highlight('#portal-profile-email', 'Step 3', 'Add an optional email for copies', 'This address is saved to your GMT app profile and follows your sign-in on other devices. It does not change mailbox forwarding.');
      await page.locator('#portal-profile-email').fill('demo.copy@example.invalid');
      await highlight('#portal-profile-form button[type="submit"]', 'Step 4', 'Save account settings', 'Choose Save account settings when you want to save your changes. This training example does not save or submit anything.');
      await pause(2200);
    }
  },
  'clock-record': {
    path: '/portal/',
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Quick records', 'Use this card for one event now', 'For a full week or a longer period, use Create Timesheet instead. This demonstration does not submit anything.');
      await pause(3000);
      await highlight('[name="employee_name"]', 'Step 1', 'Confirm your name', 'Your portal profile normally pre-fills this field. Check it is correct before you record an event.');
      await page.locator('[name="employee_name"]').fill('Demo Employee');
      await highlight('[data-clock-action="clock_in"]', 'Step 2', 'Choose the event', 'Tap Clock in, Lunch start, Lunch end, Clock out, Absent, or + for a complete day.');
      await page.getByRole('button', { name: 'Lunch start' }).click();
      await highlight('[data-clock-action="lunch_start"]', 'Step 3', 'The selected event is highlighted', 'Check the highlighted button and the title before you continue.');
      await highlight('[name="clock_date"]', 'Step 4', 'Check the date and time', 'The date and current time are set automatically. Change either one only when needed.');
      await page.getByRole('button', { name: 'Absent' }).click();
      await highlight('[name="absence_reason"]', 'Step 5', 'Record an absence for the whole day', 'Choose Absent, then choose Sick, Holiday, Time Off or Other. A time is not needed for an absence.');
      await page.locator('[name="absence_reason"]').selectOption('Sick');
      await page.getByRole('button', { name: 'Fill out a whole day' }).click();
      await highlight('[data-full-day-fields]', 'Step 6', 'Use + to record a full day', 'Enter Start, Lunch start, Lunch end and Finish. The weekly timesheet remains best for several days.');
      await page.locator('[name="day_start"]').fill('08:00');
      await page.locator('[name="day_lunch_start"]').fill('12:00');
      await page.locator('[name="day_lunch_end"]').fill('13:00');
      await page.locator('[name="day_finish"]').fill('17:00');
      await highlight('.clock-note-details', 'Step 7', 'Add a note only when useful', 'Notes give accounts context for an unusual clock record or absence.');
      await page.locator('.clock-note-details summary').click();
      await page.locator('[name="clock_note"]').fill('Training example only.');
      await highlight('[data-clock-submit]', 'Final check', 'Review, then submit once', 'On the live portal, this creates a timesheet-format XLSX and CSV for accounts.');
      await pause(2600);
    }
  },
  'weekly-timesheet': {
    path: '/timesheets/create.html',
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Weekly timesheet', 'Use actual times for each day', 'Your sign-in supplies your name and email. The current pay-month period is set automatically. This is a training example, not payroll history.');
      await pause(2800);
      await highlight('#generate-days-btn', 'Step 1', 'Generate weekday cards', 'The portal prepares the current dated period automatically. Include weekends only when needed.');
      await page.locator('#generate-days-btn').click();
      await page.waitForSelector('#days-container .day-card');
      await pause(1800);
      const firstCard = page.locator('.day-card').first();
      await highlight(firstCard.locator('[data-field="date"]'), 'Step 2', 'Check each date', 'The generated card shows its date. Change it only when you need a different dated entry.');
      await highlight(firstCard.locator('[data-field="start"]'), 'Step 3', 'Enter actual start and finish', 'Replace the sample values with the actual times for this day.');
      await firstCard.locator('[data-field="start"]').fill('08:00');
      await firstCard.locator('[data-field="finish"]').fill('17:00');
      await highlight(firstCard.locator('[data-field="lunchHad"]'), 'Step 4', 'Record the break in minutes', 'Enter the actual break length. The training example uses a sample value only.');
      await firstCard.locator('[data-field="lunchHad"]').fill('60');
      for (let index = 1; index < await page.locator('.day-card').count(); index += 1) {
        await page.locator('.day-card').nth(index).locator('[data-field="lunchHad"]').evaluate((input) => {
          input.value = '60';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      await highlight(firstCard.locator('[data-field="absenceStatus"]'), 'Step 5', 'Mark an absence when needed', 'Choose Sick or Holiday before entering time for that day.');
      await highlight('#summary-output', 'Final check', 'Review the calculated totals', 'Check the daily results and pay-month totals. The training example leaves Submit timesheet untouched.');
      await pause(2600);
    }
  },
  'job-card': {
    path: '/jobs/',
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Job card', 'Create a request accounts can identify', 'Use one clear job reference. Add a photo only when it helps explain the site or work.');
      await pause(2600);
      await highlight('#job-ref', 'Step 1', 'Start with the job reference', 'Use the agreed GMT reference so the email and OneDrive folder can be matched.');
      await page.locator('#job-ref').fill('GMT-DEMO-001');
      await highlight('#job-client', 'Step 2', 'Add the client', 'Enter the customer or company name.');
      await page.locator('#job-client').fill('Example Client');
      await highlight('#job-site', 'Step 3', 'Add site and engineer', 'Include the site address and the assigned engineer where known.');
      await page.locator('#job-site').fill('93-95 Gloucester Rd, Croydon');
      await page.locator('#job-engineer').fill('Demo Employee');
      await page.locator('#job-date').fill('2026-10-20');
      await highlight('#job-image', 'Step 4', 'Attach one useful image if needed', 'The image is attached to the same job-card submission, not emailed separately.');
      await highlight('#job-description', 'Step 5', 'Describe the work clearly', 'Include the request, access notes, risks and useful context.');
      await page.locator('#job-description').fill('Training example only - do not submit.');
      await highlight('#job-card-form button[type="submit"]', 'Final check', 'Submit one complete job card', 'Review the details before sending. Accounts then manages the authoritative status in Microsoft 365.');
      await pause(2400);
    }
  },
  'task-request': {
    path: '/tasks/',
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Task request', 'Request a clear piece of work', 'Tasks remain pending until a licensed accounts user approves the operational record.');
      await pause(2600);
      await highlight('#task-title', 'Step 1', 'Write a concise task title', 'Use a title that makes sense without opening the task.');
      await page.locator('#task-title').fill('Inspect extractor motor at Example Client');
      await highlight('#task-job-ref', 'Step 2', 'Add a job reference when relevant', 'This helps connect task work to the right job card.');
      await page.locator('#task-job-ref').fill('GMT-DEMO-001');
      await highlight('#task-assignee', 'Step 3', 'Assign the responsible person', 'Choose the person expected to complete or manage the work.');
      await page.locator('#task-assignee').fill('Demo Employee');
      await highlight('#task-due', 'Step 4', 'Set due date and priority', 'Use a realistic due date. Use urgent only when the work is genuinely urgent.');
      await page.locator('#task-due').fill('2026-10-23');
      await page.locator('#task-priority').selectOption('High');
      await highlight('#task-form button[type="submit"]', 'Final check', 'Send for approval', 'Review the request before submitting. The board shows approved work by status.');
      await pause(2400);
    }
  },
  'calendar-request': {
    path: '/portal/',
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Calendar request', 'Start from the Dashboard calendar', 'Choose a date and open Request time off. This example uses Training and does not submit anything.');
      await pause(2600);
      async function nextFutureCalendarDate() {
        return page.locator('[data-calendar-day]').evaluateAll((buttons) => {
          const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
          const part = (type) => parts.find((item) => item.type === type)?.value || '';
          const today = `${part('year')}-${part('month')}-${part('day')}`;
          return buttons.map((button) => button.getAttribute('data-calendar-day')).filter((day) => day && day > today).sort()[0] || '';
        });
      }
      let calendarDate = await nextFutureCalendarDate();
      if (!calendarDate) {
        await page.locator('[data-portal-calendar-next]').click();
        calendarDate = await nextFutureCalendarDate();
      }
      if (!calendarDate) throw new Error('No upcoming calendar date is available for the training example.');
      const dayButton = page.locator(`[data-calendar-day="${calendarDate}"]`);
      await highlight(dayButton, 'Step 1', 'Choose an upcoming date', 'The day actions use the date you select on the Dashboard calendar.');
      await dayButton.click();
      await highlight('[data-calendar-action-time-off]', 'Step 2', 'Open Request time off', 'This opens the current dated request form.');
      await page.locator('[data-calendar-action-time-off]').click();
      await highlight('.calendar-request-form [name="title"]', 'Step 3', 'Give the request a clear title', 'Keep the title short and specific so Accounts can review it.');
      await page.locator('.calendar-request-form [name="title"]').fill('Training example only');
      await highlight('.calendar-request-form [name="type"]', 'Step 4', 'Choose the request type', 'Select the closest match, such as Training, Holiday, Sick Day or General.');
      await page.locator('.calendar-request-form [name="type"]').selectOption('Training');
      await highlight('.calendar-request-form [name="notes"]', 'Step 5', 'Add useful context', 'Include the details Accounts needs to review the request.');
      await page.locator('.calendar-request-form [name="notes"]').fill('Synthetic training example only. Do not submit.');
      await highlight('.calendar-request-form button[type="submit"]', 'Final check', 'Review the pending request', 'Requests remain pending until Accounts approves them for Outlook. This training example leaves Submit request untouched.');
      await pause(2400);
    }
  },
  'timesheet-audit': {
    path: '/audit/',
    run: async ({ page, pause, highlight, callout }) => {
      await callout('Timesheet audit', 'Use the checker from weekly entry', 'Open Analyse or upload an existing timesheet, then Open timesheet analysis. This example uses a synthetic training-only file.');
      await pause(2800);
      await highlight('#sourceInput', 'Step 1', 'Choose a source file', 'The checker accepts DOCX, DOCM, XLSX, XLS, CSV, TXT, PDF and ZIP. Convert legacy DOC to DOCX or DOCM first.');
      await page.locator('#sourceInput').setInputFiles({
        name: 'TRAINING-ONLY-DEMO-NOT-PAYROLL.csv',
        mimeType: 'text/csv',
        buffer: readFileSync(resolve(repoRoot, 'tests/fixtures/training-audit-sample.csv'))
      });
      await page.waitForSelector('#sourceList .source-item');
      await highlight('#sourceList .source-item', 'Step 2', 'Confirm the source was added', 'Selecting a file adds it to the list automatically. Check the selected source before calculating.');
      await highlight('#runBtn', 'Step 3', 'Calculate and check sources', 'The result starts with a plain-English decision: no action needed, issues to review, or parse errors.');
      await page.locator('#runBtn').click();
      await page.waitForSelector('#resultsCard:not(.hidden) #statusBanner');
      await pause(1200);
      await highlight('#statusBanner', 'Step 4', 'Read the decision first', 'Use the result and correction cards before opening detailed rows or exports. Source files are not changed.');
      await highlight('#resultSummary', 'Step 5', 'Review the result summary', 'The one-row fixture is synthetic training data, not payroll history.');
      await page.locator('.tab[data-tab="rowsPane"]').click();
      await highlight('#rowsTable tbody tr', 'Step 6', 'Confirm the calculated times', '08:00 to 17:00 minus a 60-minute break calculates as 8 hours basic.');
      await page.locator('.tab[data-tab="exportsPane"]').click();
      await highlight('#submitAuditBtn', 'Final check', 'Leave submission untouched', 'The training example does not download or send anything to Accounts.');
    }
  }
};

try {
  const entries = selected === 'all' ? Object.entries(demos) : [[selected, demos[selected]]];
  if (!entries[0][1]) throw new Error(`Unknown walkthrough: ${selected}. Use one of ${Object.keys(demos).join(', ')}, or all.`);
  for (const [key, steps] of entries) await record(key, steps);
  console.log(JSON.stringify({ mediaDir, created: entries.map(([key]) => ({ video: `${label(key)}.mp4`, poster: `${key}.png` })) }, null, 2));
} finally {
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
