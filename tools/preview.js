(function () {
  "use strict";
  var cards = Array.prototype.slice.call(document.querySelectorAll('[data-tool-card]'));
  var preview = document.querySelector('[data-preview]');
  var layout = document.querySelector('.tools-layout');
  var mobile = window.matchMedia('(max-width: 700px)');
  var mobileOpened = false;
  var title = document.querySelector('[data-preview-title]');
  var description = document.querySelector('[data-preview-description]');
  var category = document.querySelector('[data-preview-category]');
  var open = document.querySelector('[data-preview-open]');
  var video = document.querySelector('[data-preview-video]');
  var placeholder = document.querySelector('[data-preview-placeholder]');
  var placeholderTitle = document.querySelector('[data-preview-placeholder-title]');
  var transcript = document.querySelector('[data-preview-transcript]');
  var transcriptText = document.querySelector('[data-preview-transcript-text]');
  var transcripts = {
    'submissions': 'Choose a pay month, staff member or day to narrow the list. Switch record type tabs, select an item and review its details and status. Actions depend on your permissions.',
    'offsite': 'Enter the visit date and estimated arrival time, location and contact. Optionally link a job card. Review before submitting; assign an engineer from the shared calendar. The example is not submitted.',
    'estimates': 'Enter the client contact, company, email and subject. Add line descriptions, quantities and unit prices. Review the client preview, VAT, total and terms before sending. Nothing is sent in the example.',
    'receivables': 'Filter by company, invoice number, due dates or currency. Use the chart to compare paid and outstanding amounts by due month and select a period. Review the matching tables and follow-up information. Check Xero before relying on balances.',
    'tasks': 'Enter the task details, choose an assignee and task group, then save. Staff can see shared tasks; the creator, assignee or an administrator can edit, delete or update progress.',
    'invoices': 'Find invoices in the register and filter by number, customer, status or dates. To prepare an invoice, select a customer and add lines. Review the preview before saving a draft. Nothing is saved or sent in the example.'
  };
  transcripts['stats'] = 'Choose a topic and period to explore your authorised recorded activity. Switch chart views or open the table and detailed records. History gaps can make totals incomplete.';
  var clockTranscripts = {
    'clock-workshop': 'Choose In office for workshop work. Check your name, select Clock in or Clock out, and check the date and time before submitting. Use the lunch buttons when recording breaks. The example does not submit.',
    'clock-offsite': 'Choose Off-site and select an appointment assigned to you. Enter the site staff details and save them, then enter the road or site name. Choose Arrive or Departure and review before submitting. Off-site attendance is separate from timesheets. The example does not submit.'
  };
  var clockOptions = document.querySelector('[data-clock-video-options]');
  var clockButtons = Array.prototype.slice.call(document.querySelectorAll('[data-clock-video]'));
  var selected = null;
  var training = {
    'clock': 'clock-workshop',
    'stats': 'stats',
    'submissions': 'submissions',
    'offsite': 'offsite',
    'estimates': 'estimates',
    'receivables': 'receivables',
    'invoices': 'invoices',
    'calendar': 'calendar-request',
    'timesheets': 'weekly-timesheet',
    'job-cards': 'job-card',
    'tasks': 'task-guide'
  };

  function showClockVideo(clip) {
    if (!selected || selected.dataset.toolCard !== 'clock' || !clockTranscripts[clip]) return;
    video.pause();
    video.src = '../training/media/gmt-training-' + clip + '.mp4';
    video.poster = '../training/media/' + clip + '.png';
    video.setAttribute('aria-label', (clip === 'clock-workshop' ? 'In workshop' : 'Off-site') + ' clock training video');
    clockButtons.forEach(function (button) { button.setAttribute('aria-pressed', String(button.dataset.clockVideo === clip)); });
    transcript.hidden = false;
    transcript.open = false;
    transcriptText.textContent = clockTranscripts[clip];
  }
  clockButtons.forEach(function (button) { button.addEventListener('click', function () { showClockVideo(button.dataset.clockVideo); }); });
  function placePreview() {
    var inline = mobile.matches;
    var showInline = inline && mobileOpened && selected && !selected.hidden;
    preview.hidden = inline && !showInline;
    if (showInline) {
      if (selected.nextElementSibling !== preview) selected.insertAdjacentElement('afterend', preview);
    } else if (preview.parentElement !== layout) {
      layout.appendChild(preview);
    }
    cards.forEach(function (item) {
      var active = item === selected && (!inline || showInline);
      item.classList.toggle('is-selected', active);
      if (active) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
      if (inline) {
        item.setAttribute('aria-controls', 'tool-preview');
        item.setAttribute('aria-expanded', String(active));
      } else {
        item.removeAttribute('aria-controls');
        item.removeAttribute('aria-expanded');
      }
    });
  }
  function select(card) {
    if (!card || card.hidden) return;
    selected = card;
    placePreview();
    var name = card.querySelector('span').textContent;
    var group = card.closest('[data-tool-group]');
    title.textContent = name;
    description.textContent = card.querySelector('small').textContent;
    category.textContent = group.querySelector('h2').textContent;
    open.href = card.getAttribute('href');
    open.textContent = card.dataset.toolCard === 'offsite' ? 'Open appointment tool' : 'Open ' + name;
    open.hidden = false;
    placeholderTitle.textContent = name;
    clockOptions.hidden = card.dataset.toolCard !== 'clock';
    var transcriptCopy = transcripts[card.dataset.toolCard];
    transcript.hidden = !transcriptCopy;
    transcript.open = false;
    transcript.querySelector('summary').textContent = card.dataset.toolCard === 'tasks' ? 'Read task guide' : 'Read video transcript';
    transcriptText.textContent = transcriptCopy || '';
    video.pause();
    var clip = training[card.dataset.toolCard];
    video.hidden = !clip;
    placeholder.hidden = !!clip;
    if (clip) {
      video.src = '../training/media/gmt-training-' + clip + '.mp4';
      video.poster = '../training/media/' + clip + '.png';
      video.setAttribute('aria-label', name + ' training video');
      if (card.dataset.toolCard === 'clock') showClockVideo('clock-workshop');
    } else {
      video.removeAttribute('src');
      video.removeAttribute('poster');
      video.load();
    }
  }
  cards.forEach(function (card) {
    card.addEventListener('click', function (event) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (mobile.matches) mobileOpened = true;
      select(card);
    });
  });
  function sync() {
    if (!selected || selected.hidden) select(cards.find(function (card) { return !card.hidden; }));
    else select(selected);
  }
  if (mobile.addEventListener) mobile.addEventListener('change', placePreview);
  else mobile.addListener(placePreview);
  document.addEventListener('tools-access-updated', sync);
  sync();
}());
