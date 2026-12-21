(function () {
  'use strict';
  var root = document.querySelector('.gmt-dashboard-tab-widget');
  if (!root) return;
  var tabs = Array.from(root.querySelectorAll('[role="tab"]'));
  var panels = tabs.map(function (tab) { return document.getElementById(tab.getAttribute('aria-controls')); });
  if (tabs.length !== 3 || panels.some(function (panel) { return !panel; })) return;
  function show(index, focus) {
    tabs.forEach(function (tab, i) { var active = i === index; tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1; panels[i].hidden = !active; });
    if (focus) tabs[index].focus();
  }
  tabs.forEach(function (tab, i) {
    tab.addEventListener('click', function () { show(i, false); });
    tab.addEventListener('keydown', function (event) {
      var ordered = Array.from(root.querySelectorAll('[role="tab"]'));
      var current = ordered.indexOf(tab);
      var index = event.key === 'ArrowRight' ? (current + 1) % ordered.length : event.key === 'ArrowLeft' ? (current + ordered.length - 1) % ordered.length : event.key === 'Home' ? 0 : event.key === 'End' ? ordered.length - 1 : -1;
      if (index >= 0) { event.preventDefault(); show(tabs.indexOf(ordered[index]), true); }
    });
  });
  show(0, false);
}());
