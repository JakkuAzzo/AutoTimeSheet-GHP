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
  var selected = null;
  var training = {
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
    open.textContent = 'Open ' + name;
    open.hidden = false;
    placeholderTitle.textContent = name;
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
