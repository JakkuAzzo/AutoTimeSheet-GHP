(function () {
  'use strict';
  var status = document.getElementById('account-signins-status');
  var list = document.getElementById('account-signins');
  var connect = document.getElementById('account-signins-connect');
  if (!status || !list) return;
  async function load(interactive) {
    await Promise.resolve(window.GMT_PORTAL_PROFILE_READY);
    var profile;
    try { profile = JSON.parse(localStorage.getItem('gmt.portal.profile.v1') || '{}'); } catch (_) { profile = {}; }
    var oid = String(profile.oid || '').toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(oid)) throw new Error('identity');
    var auth = window.GMT_PORTAL_AUTH;
    if (!auth || typeof auth.acquireToken !== 'function') throw new Error('auth');
    var token = await auth.acquireToken(['https://graph.microsoft.com/AuditLog.Read.All'], { optional: !interactive });
    if (!token) {
      if (connect) connect.hidden = false;
      throw new Error('permission');
    }
    if (connect) connect.hidden = true;
    var since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    var params = new URLSearchParams({ '$filter': "userId eq '" + oid + "' and createdDateTime ge " + since, '$top': '10' });
    var response = await fetch('https://graph.microsoft.com/v1.0/auditLogs/signIns?' + params.toString(), { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }, credentials: 'omit', cache: 'no-store' });
    if (!response.ok) throw new Error('graph');
    var body = await response.json();
    if (!body || !Array.isArray(body.value)) throw new Error('graph');
    var events = body.value.filter(function (event) { return String(event.userId || '').toLowerCase() === oid; });
    list.replaceChildren();
    events.forEach(function (event) {
      var item = document.createElement('li');
      var date = new Date(event.createdDateTime);
      var time = Number.isNaN(date.getTime()) ? 'Date unavailable' : new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
      var result = !event.status || typeof event.status.errorCode !== 'number' ? 'Status unavailable' : event.status.errorCode === 0 ? 'Successful' : 'Unsuccessful';
      item.textContent = [time, event.appDisplayName || 'Microsoft sign-in', result].join(' · ');
      list.appendChild(item);
    });
    status.textContent = events.length ? 'Showing up to 10 recent sign-ins from the last 30 days.' : 'No sign-ins returned for this period.';
  }
  function unavailable() { status.textContent = 'Sign-in history is unavailable here. Use Microsoft My Sign-Ins below.'; }
  if (connect) connect.addEventListener('click', async function () {
    connect.disabled = true;
    status.textContent = 'Connecting to Microsoft…';
    try { await load(true); } catch (_) { unavailable(); }
    finally { connect.disabled = false; }
  });
  load(false).catch(unavailable);
}());
