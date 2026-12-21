(function () {
  'use strict';
  var ids = ['record-day','my-work','statistics','shared-calendar'];
  var targets = ['dashboard-panel-today','dashboard-panel-work','dashboard-panel-statistics','portal-calendar-title'];
  var headingSelectors = ['#portal-updates-title','#portal-work-title','#portal-statistics-title','#portal-calendar-title'];
  if (!window.GMTPortalApi || !window.GMTPortalApi.enabled()) return;
  function apply(settings) {
    if (!settings || !settings.widgets) return; document.documentElement.dataset.gmtTheme=settings.theme;
    ids.forEach(function (id,i) {
      var widget=settings.widgets[id], node=document.getElementById(targets[i]), title=document.querySelector(headingSelectors[i]);
      if (!widget || !node) return;
      var target=id==='shared-calendar' ? node.closest('.portal-calendar-preview') : node;
      if (!target) return;
      if (['default','soft','outlined'].indexOf(widget.style)>=0) target.dataset.gmtWidgetStyle=widget.style;
      target.style.setProperty('--widget-width', widget.width + '%'); target.style.setProperty('--widget-min-height',widget.minHeight+'px');
      if (title) { if (!Object.prototype.hasOwnProperty.call(title.dataset, 'gmtDefaultHeading')) title.dataset.gmtDefaultHeading=title.textContent; title.textContent=widget.heading || title.dataset.gmtDefaultHeading; }
      var tab=document.querySelector('[aria-controls="'+targets[i]+'"]');
      if (tab) { if (!Object.prototype.hasOwnProperty.call(tab.dataset, 'gmtDefaultHeading')) tab.dataset.gmtDefaultHeading=tab.textContent; tab.textContent=widget.heading || tab.dataset.gmtDefaultHeading; }
    });
    var tablist=document.querySelector('.gmt-widget-tabs');
    function whenFocusLeaves(container, update) {
      if (container.contains(document.activeElement)) {
        container.addEventListener('focusout', function () { window.setTimeout(function () { whenFocusLeaves(container, update); }, 0); }, {once:true});
      } else update();
    }
    if (tablist) whenFocusLeaves(tablist, function () {
      ids.slice(0,3).sort(function(a,b){ return settings.widgets[a].position-settings.widgets[b].position; }).forEach(function(id){
        var index=ids.indexOf(id), tab=tablist.querySelector('[aria-controls="'+targets[index]+'"]');
        if (tab) tablist.appendChild(tab);
      });
    });
    var calendar=document.querySelector('.portal-dashboard-grid'), card=document.querySelector('.gmt-dashboard-tab-widget');
    if (calendar && card && calendar.parentNode === card.parentNode) {
      var parent=card.parentNode, calendarFirst=settings.widgets['shared-calendar'].position < Math.min(settings.widgets['record-day'].position,settings.widgets['my-work'].position,settings.widgets.statistics.position);
      whenFocusLeaves(parent, function () {
        if (calendarFirst) parent.insertBefore(calendar, card);
        else parent.insertBefore(card, calendar);
      });
    }
  }
  if (window.parent && window.parent !== window) window.addEventListener('gmt-preview-appearance', function (event) { apply(event.detail); });
  window.GMTPortalApi.appearance().then(function (result) { if (result) apply(result.settings); }).catch(function () { /* Existing default appearance remains usable. */ }).finally(function () { if (typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event('gmt-appearance-ready'));  });
}());
