(function () {
  'use strict';
  var groups = [
    ['submissions-intro','submissions-records'], ['submissions-list-panel','submissions-preview-panel'],
    ['timesheets-entry','timesheets-submissions'], ['weekly-intro','weekly-form'], ['weekly-employee','weekly-days','weekly-totals'],
    ['jobs-intro','jobs-editor','jobs-history'], ['jobs-form','jobs-preview'], ['tasks-intro','tasks-request','tasks-board'],
    ['tools-time','tools-workshop','tools-accounts'], ['training-intro','training-videos'],
    ['public-reviews','public-services','public-gallery','public-contact']
  ];
  var themes=['classic','heritage','modern'];
  function apply(settings) {
    if (!settings || themes.indexOf(settings.theme)<0) return;
    document.documentElement.dataset.gmtTheme=settings.theme;
    var pages=settings.pages || {};
    groups.forEach(function(group) {
      var items=group.map(function(id) { return {id:id, node:document.querySelector('[data-gmt-widget="'+id+'"]'), setting:pages[id]}; });
      if (items.some(function(item){return !item.node || !item.setting;})) return;
      if (items.some(function(item){return item.node.parentNode !== items[0].node.parentNode;})) return;
      if (items.some(function(item){return !Number.isInteger(item.setting.position) || !Number.isInteger(item.setting.width) || !Number.isInteger(item.setting.minHeight);})) return;
      items.forEach(function(item) {
        var setting=item.setting, heading=item.node.querySelector('h2, h3') || item.node.querySelector('span');
        if (heading && typeof setting.heading==='string') { if (!Object.prototype.hasOwnProperty.call(heading.dataset, 'gmtDefaultHeading')) heading.dataset.gmtDefaultHeading=heading.textContent; heading.textContent=setting.heading || heading.dataset.gmtDefaultHeading; }
        if (['default','soft','outlined'].indexOf(setting.style)>=0) item.node.dataset.gmtWidgetStyle=setting.style;
        item.node.style.setProperty('--gmt-widget-width', Math.max(50,Math.min(100,setting.width))+'%');
        item.node.style.setProperty('--gmt-widget-height', Math.max(0,Math.min(1200,setting.minHeight))+'px');
      });
      items.sort(function(a,b){return a.setting.position-b.setting.position;});
      var parent=items[0].node.parentNode;
      function reorder() {
        var current=Array.from(parent.children).filter(function(node){return items.some(function(item){return item.node===node;});});
        if (current.every(function(node,index){return node===items[index].node;})) return;
        // Do not move a form while someone is typing in it; apply after focus leaves the group.
        if (items.some(function(item){return item.node.contains && item.node.contains(document.activeElement);})) {
          parent.addEventListener('focusout',function(){window.setTimeout(reorder,0);},{once:true}); return;
        }
        // Swap only registered sibling regions, preserving unregistered content and listeners.
        var slots=current.map(function(node){var anchor=document.createComment('widget slot');node.before(anchor);return anchor;});
        slots.forEach(function(slot,index){slot.before(items[index].node); slot.remove();});
      }
      reorder();
    });
  }
  if (window.parent && window.parent !== window) window.addEventListener('gmt-preview-appearance', function (event) { apply(event.detail); });
  async function start() {
    try {
      var isPublic=!!document.querySelector('.site-header');
      if (isPublic) {
        var endpoint=String(window.GMT_APP_CONFIG?.portalApiEndpoint || '').replace(/\/+$/, '');
        if (!endpoint) return;
        var response=await fetch(endpoint+'/api/public/appearance',{cache:'no-store',credentials:'omit'});
        if (response.ok) apply(await response.json());
      } else if (window.GMTPortalApi && window.GMTPortalApi.enabled()) {
        var result=await window.GMTPortalApi.appearance(); if(result) apply(result.settings);
      }
    } catch (_) { /* Keep the default layout if settings cannot be loaded. */ }
    finally { if (typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event('gmt-appearance-ready'));  }
  }
  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',start,{once:true}); else start();
}());
