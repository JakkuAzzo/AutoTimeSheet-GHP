(function () {
  "use strict";
  var cards = Array.prototype.slice.call(document.querySelectorAll('[data-tool-card]'));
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
    'invoices': 'Find invoices in the register and filter by number, customer, status or dates. To prepare an invoice, select a customer and add lines. Review the preview before saving a draft. Nothing is saved or sent in the example.'
  };
  var selected = null;
  var training = {
    'submissions': 'submissions',
    'offsite': 'offsite',
    'estimates': 'estimates',
    'receivables': 'receivables',
    'invoices': 'invoices',
    'calendar': 'calendar-request',
    'timesheets': 'weekly-timesheet',
    'job-cards': 'job-card',
    'tasks': 'task-request'
  };

  function select(card) {
    if (!card || card.hidden) return;
    selected = card;
    cards.forEach(function (item) {
      item.classList.toggle('is-selected', item === card);
      if (item === card) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    });
    var name = card.querySelector('span').textContent;
    var group = card.closest('[data-tool-group]');
    title.textContent = name;
    description.textContent = card.querySelector('small').textContent;
    category.textContent = group.querySelector('h2').textContent;
    open.href = card.getAttribute('href');
    open.textContent = card.dataset.toolCard === 'offsite' ? 'Open appointment tool' : 'Open ' + name;
    open.hidden = false;
    placeholderTitle.textContent = name;
    var transcriptCopy = transcripts[card.dataset.toolCard];
    transcript.hidden = !transcriptCopy;
    transcript.open = false;
    transcriptText.textContent = transcriptCopy || '';
    video.pause();
    var clip = training[card.dataset.toolCard];
    video.hidden = !clip;
    placeholder.hidden = !!clip;
    if (clip) {
      video.src = '../training/media/gmt-training-' + clip + '.mp4';
      video.poster = '../training/media/' + clip + '.png';
      video.setAttribute('aria-label', name + ' training video');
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
      select(card);
    });
  });
  function sync() {
    if (!selected || selected.hidden) select(cards.find(function (card) { return !card.hidden; }));
    else select(selected);
  }
  document.addEventListener('tools-access-updated', sync);
  sync();
}());
