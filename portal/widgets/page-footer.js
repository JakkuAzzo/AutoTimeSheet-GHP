(function () {
  'use strict';
  function start() {
    var main=document.querySelector('main'); if(!main) return;
    var footer=document.createElement('footer'); footer.className='gmt-page-footer';
    var page=window.location.pathname;
    var left=page.indexOf('/tools/')===0 ? {href:'/portal/',label:'Dashboard'} : {href:'/tools/',label:'Tools'};
    var right=page.indexOf('/training/')===0 ? {href:'/portal/',label:'Dashboard'} : {href:'/training/',label:'Training videos'};
    footer.innerHTML='<a data-footer-left></a><div class="gmt-page-footer-info"><time data-date></time><time data-time></time><span>Work setting: not set</span><span data-account>Signed in: GMT staff</span></div><a data-footer-right></a>';
    footer.querySelector('[data-footer-left]').href=left.href; footer.querySelector('[data-footer-left]').textContent=left.label;
    footer.querySelector('[data-footer-right]').href=right.href; footer.querySelector('[data-footer-right]').textContent=right.label;
    main.append(footer);
    function tick(){var now=new Date();footer.querySelector('[data-date]').textContent=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',dateStyle:'full'}).format(now);footer.querySelector('[data-time]').textContent=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit'}).format(now);}
    tick();window.setInterval(tick,60000);
    Promise.resolve(window.GMT_PORTAL_PROFILE_READY).then(function(profile){if(profile) footer.querySelector('[data-account]').textContent='Signed in: '+(profile.name||profile.username||'GMT staff');}).catch(function(){});
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start,{once:true});else start();
}());
