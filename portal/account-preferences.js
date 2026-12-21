(function () {
  'use strict';
  var form = document.getElementById('account-preferences');
  if (!form) return;
  var fields = document.getElementById('account-preferences-fields');
  var status = document.getElementById('account-preferences-status');
  var keys = ['timesheetCopies', 'tasks', 'calendar', 'jobCards', 'estimates', 'enquiries', 'invoices', 'timesheetChanges'];
  function cache(preferences) {
    try {
      var profile = JSON.parse(localStorage.getItem('gmt.portal.profile.v1') || '{}');
      profile.notificationPreferences = preferences;
      localStorage.setItem('gmt.portal.profile.v1', JSON.stringify(profile));
    } catch (_) {}
  }
  Promise.resolve(window.GMT_PORTAL_PROFILE_READY).then(async function () {
    var result = await window.GMTPortalApi.getProfile();
    if (!result || !result.profile || !result.profile.notificationPreferences) throw new Error();
    var preferences = result.profile.notificationPreferences;
    keys.forEach(function (key) { form.elements[key].checked = preferences[key] !== false; });
    cache(preferences); fields.disabled = false; status.textContent = '';
  }).catch(function () { status.textContent = 'Preferences could not be loaded. Please refresh and try again.'; });
  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (fields.disabled) return;
    var preferences = {}; keys.forEach(function (key) { preferences[key] = form.elements[key].checked; });
    fields.disabled = true; status.textContent = 'Saving preferences…';
    try {
      var result = await window.GMTPortalApi.saveProfile({ notificationPreferences: preferences });
      if (!result || !result.profile || !result.profile.notificationPreferences) throw new Error();
      cache(result.profile.notificationPreferences);
      status.textContent = 'Notification preferences saved.';
      document.dispatchEvent(new CustomEvent('gmtnotificationpreferences'));
    } catch (_) { status.textContent = 'Preferences could not be saved. Please try again.'; }
    finally { fields.disabled = false; }
  });
}());
