(function () {
  'use strict';
  var date = document.querySelector('[data-widget-date]'), time = document.querySelector('[data-widget-time]');
  var location = document.querySelector('[data-widget-location]'), account = document.querySelector('[data-widget-account]');
  function tick() {
    var now = new Date();
    if (date) { date.dateTime = now.toISOString(); date.textContent = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'full' }).format(now); }
    if (time) { time.dateTime = now.toISOString(); time.textContent = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' }).format(now); }
  }
  tick(); window.setInterval(tick, 60000);
  var workSetting = document.querySelector('[name="clock_location_mode"]');
  function updateSetting() { if (location && workSetting) location.textContent = 'Work setting: ' + (workSetting.value === 'off_site' ? 'Off-site' : 'In office'); }
  if (workSetting) workSetting.addEventListener('change', updateSetting);
  updateSetting();
  Promise.resolve(window.GMT_PORTAL_PROFILE_READY).then(function (profile) {
    if (account && profile) account.textContent = 'Signed in: ' + (profile.name || profile.username || 'GMT staff');
  });
}());
