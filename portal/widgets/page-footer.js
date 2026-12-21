(function () {
  'use strict';
  function start() {
    var main=document.querySelector('main'); if(!main) return;
    var footer=document.createElement('footer'); footer.className='gmt-page-footer';
    footer.innerHTML='<a href="/tools/">Tools</a><div class="gmt-page-footer-info"><time data-date></time><time data-time></time><span>Work setting: not set</span><span data-account>Signed in: GMT staff</span></div><a href="/training/">Training videos</a>';
    main.append(footer);
    function tick(){var now=new Date();footer.querySelector('[data-date]').textContent=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',dateStyle:'full'}).format(now);footer.querySelector('[data-time]').textContent=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit'}).format(now);}
    tick();window.setInterval(tick,60000);
    Promise.resolve(window.GMT_PORTAL_PROFILE_READY).then(function(profile){if(profile) footer.querySelector('[data-account]').textContent='Signed in: '+(profile.name||profile.username||'GMT staff');}).catch(function(){});
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start,{once:true});else start();
}());
