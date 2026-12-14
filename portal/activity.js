(function () {
  'use strict';
  var list = document.querySelector('[data-activity-list]');
  var status = document.querySelector('[data-activity-status]');
  var more = document.querySelector('[data-activity-more]');
  var cursor = null;
  function describe(row) {
    var who = row.actor_name || row.actor_upn || 'A user';
    switch (row.event_type) {
      case 'login': return who + ' started a portal session';
      case 'timesheet_submitted': return who + ' has submitted a timesheet to the portal';
      case 'timesheet_updated': return who + ' has updated a timesheet in the portal';
      case 'receivables_entry_added': return who + ' has added an entry to ' + (row.target_reference || 'an invoice') + ' via the reconciliation portal';
      case 'xero_invoice_changed': return who + ' has changed a Xero invoice through the portal';
      case 'xero_snapshot_refreshed': return who + ' has refreshed the shared Xero receivables records';
      default: return who + ' performed a portal action';
    }
  }
  async function load(append) {
    status.textContent = 'Loading activity…'; more.disabled = true;
    try {
      var data = await window.GMTPortalApi.request('/api/admin/activity' + (append && cursor ? '?before=' + encodeURIComponent(cursor) : ''));
      if (!data || !Array.isArray(data.entries)) throw new Error('Activity is unavailable');
      if (!append) list.replaceChildren();
      data.entries.forEach(function (row) {
        var item = document.createElement('li');
        var date = new Date(row.occurred_at);
        item.textContent = describe(row) + ' · ' + (Number.isNaN(date.getTime()) ? 'Date unavailable' : new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' }).format(date));
        list.appendChild(item);
      });
      cursor = data.next || null; more.hidden = !cursor;
      status.textContent = list.children.length ? 'Times shown in UK local time.' : 'No activity has been recorded yet.';
    } catch (error) { status.textContent = error.message || 'Activity could not be loaded.'; }
    finally { more.disabled = false; }
  }
  document.querySelector('[data-activity-refresh]').addEventListener('click', function () { load(false); });
  more.addEventListener('click', function () { load(true); });
  load(false);
}());
