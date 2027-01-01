(function () {
  'use strict';
  var kinds = { 'Task': 'tasks', 'Calendar': 'calendar', 'Job card': 'jobCards', 'Estimate': 'estimates', 'Enquiry': 'enquiries', 'Invoice': 'invoices', 'Timesheet change': 'timesheetChanges' };
  function read() {
    try { return JSON.parse(localStorage.getItem('gmt.portal.profile.v1') || '{}').notificationPreferences || {}; }
    catch (_) { return {}; }
  }
  function allows(kind) { var key = kinds[kind]; return !key || read()[key] !== false; }
  function kindForRecord(record) {
    var p = record && record.payload;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (_) { p = {}; } }
    p = p && typeof p === 'object' ? p : {};
    if (p.editNotification) return 'Timesheet change';
    var kind = String(record && (record.kind || record.action || record.category) || '').toLowerCase();
    if (/enquir|inquir|contact/.test(kind)) return 'Enquiry';
    if (/task/.test(kind)) return 'Task';
    if (/calendar|event|leave/.test(kind)) return 'Calendar';
    if (/job/.test(kind)) return 'Job card';
    if (/estimate|quote/.test(kind)) return 'Estimate';
    if (/invoice/.test(kind)) return 'Invoice';
    if (/clock|break/.test(kind)) return 'Clock / break';
    return 'Timesheet';
  }
  async function personalCopyEmail(api) {
    try {
      if (!api || !api.enabled() || typeof api.getProfile !== 'function') return '';
      var timer;
      var result;
      try { result = await Promise.race([api.getProfile(), new Promise(function (resolve) { timer = setTimeout(function () { resolve(null); }, 5000); })]); }
      finally { clearTimeout(timer); }
      var profile = result && result.profile;
      if (!profile || !profile.notificationPreferences || profile.notificationPreferences.timesheetCopies !== true) return '';
      return String(profile.notificationEmail || '').trim();
    } catch (_) { return ''; }
  }
  window.GMTNotificationPreferences = { read: read, allows: allows, kindForRecord: kindForRecord, personalCopyEmail: personalCopyEmail };
}());
